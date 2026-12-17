//! 守护进程共享状态。

use std::collections::HashMap;
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use orig_core::engine::Task;
use orig_core::protocol::SseEvent;
use orig_core::registry::Registry;
use tokio::process::Child;
use tokio::sync::{broadcast, Mutex};

use crate::config::{Config, ProxyChannelMode, ProxyStrategy};
use crate::task_store::{EngineTaskRecord, TaskStore};

/// orig-tg 监听端口。**唯一真源**：拉起子进程时注入、聚合层拉取时引用，
/// 两处必须同源，否则「启在 9877、拉 9876」这类分叉又会重新长出来。
///
/// 默认 19787（原 9877）：9877 落在 Windows 动态保留区时**没有任何监听者但 bind
/// 恒失败**（`WSAEACCES` 10013），服务永远起不来且原因看着像「进程自杀」（BUG-178）。
/// 仍可被子进程同名 env `ORIG_TG_PORT` 覆盖；且真起不来时 daemon 会顺延选端口，
/// 并把实际端口经 `/api/config` 下发 —— 前端不得再各自硬编码。
pub const TG_PORT: u16 = 19787;

/// 端口顺延扫描上限（避开保留区时的候选个数）。
const PORT_SCAN_LIMIT: u16 = 64;

/// 端口探测超时。无人监听时 connect 立即 ECONNREFUSED，这里的超时只是兜底
/// （防火墙静默丢包等极端情况不该挂住 `/api/config`）。
const PORT_PROBE_TIMEOUT: Duration = Duration::from_millis(500);

/// `tg_stop` 后等待子进程真正退出的上限（BUG-106）。
///
/// 目的是让 OS 释放 9877，避免紧接着的 `tg_start` 误判「端口有人」而跳过拉起。
/// kill 后正常退出是毫秒级；这里给足余量，超时也不阻塞调用方。
const TG_STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(5);

/// 拉起后等待子进程**真正开始监听**的上限。
///
/// 为什么必须等（BUG-177）：`spawn()` 成功 ≠ 服务可用。实测本机 orig-tg 起来后
/// 立刻 `bind 127.0.0.1:9877 failed: os error 10013`（端口落在 Windows 保留区内）
/// 就退了 —— 而旧实现 `spawn()` 一返回就 `Ok(true)`，于是 `/api/config` 报
/// `tg_enabled=true` 而进程列表里根本没有 orig-tg：**「已开启但未连接」这个不该
/// 存在的状态就是这么来的**。等不到监听者就如实报错。
///
/// ⚠️ 这个窗口**必须覆盖 orig-tg 的冷启动**（BUG-227 / BUG-1336）。启动顺序现为
/// 「先 bind HTTP（~9ms）→ 再连 MTProto → 再 `Store::open` 跑 schema migrations」。
/// 由于 daemon 用「TCP 能否连上端口」判活（先 bind 后立刻可见），MTProto 已不占窗口；
/// 但 `Store::open` 的 migrations 在大库上是**启动关键路径**：实测 59 MB / 4459 items
/// 的库 `schema migrations done` 在 +23203 ms、`store opened` 在 +23671 ms（BUG-1336）。
/// 30 s 只留 ~6 s 余量，库再大一点或安全软件扫描时 migrations 越窗 ⇒ daemon 把进程
/// 判死并 kill，下一轮与残留进程抢 SQLite 写锁 ⇒ `Store::open` 真失败 exit 5，
/// 而后 `restart` 500。120 s 覆盖 migrations + 抖动；真正的失败仍快速失败：
/// 子进程退出即刻中止（见下方循环），不会因窗口变大而拖慢失败反馈。
const TG_START_WAIT_TIMEOUT: Duration = Duration::from_secs(120);

/// TG 托管巡检周期：daemon 是 orig-tg 的**唯一所有者**，开启却没在服务是 daemon
/// 的失职，必须自愈而不是等用户去点开关。
const TG_SUPERVISE_INTERVAL: Duration = Duration::from_secs(15);

/// BUG-1218 P0：注册表插件巡检周期与自愈冷却。
///
/// 注册表插件此前只有启动恢复，没有 watchdog；孤儿占端口时重复 spawn 刷
/// EADDRINUSE。这里只做两件事：进程退出后重启，失败按 30s 冷却，避免坏插件
/// 每 5s 刷一次日志。端口已被占用时不 spawn（见 `registry_plugin_start`）。
const REGISTRY_SUPERVISE_INTERVAL: Duration = Duration::from_secs(5);
const REGISTRY_RESTART_COOLDOWN: Duration = Duration::from_secs(30);
const REGISTRY_PORT_PROBE_TIMEOUT: Duration = Duration::from_millis(200);

/// BUG-505：活动快照探测间隔（**全应用唯一的轮询点**）。
///
/// 2s 的取舍：进度条要跟手（人眼可辨的停顿阈值约 2-3s），而一次快照只是
/// 读本进程任务表 + 一次到 orig-tg 的本地 HTTP，代价远低于前端原先 5 处
/// 不同节奏的定时器之和。变化才广播 —— 稳态（没有任何任务）时这条循环
/// 只产生空转，不产生任何网络事件。
const ACTIVITY_WATCH_INTERVAL: Duration = Duration::from_millis(2000);

/// 两次真正 spawn 之间的最小间隔：避免二进制缺失等**永久失败**下每 15s 起一个
/// 立刻就死的进程（进程风暴）。探测本身是廉价的本机 connect，不受此限制。
const TG_SPAWN_COOLDOWN: Duration = Duration::from_secs(60);

/// 两次「因链路断而重启」之间的最小间隔（BUG-178）。
///
/// 比 spawn 冷却长得多：MTProto 可能因网络抖动、Telegram 限流而短暂不可用，
/// 每 15s 重启一次只会把服务打得更不可用。5 分钟给足「网络自己恢复」的窗口，
/// 又远短于「用户手动重启应用」的平均耗时 —— 这正是要做自动化的理由。
const TG_LINK_RESTART_COOLDOWN: Duration = Duration::from_secs(300);

/// 判定「链路真断了」需要的**连续**巡检轮数（BUG-351）。
///
/// 为什么必须连续：`/api/tg/session` 的 `available` 是 orig-tg 自己维护的瞬时可用
/// 性 —— MTProto 抖动（代理重连 / bad salt / Telegram 限流）都会让它短暂 false。
/// 一次 false 就 `tg_restart()`（杀进程 + 重 spawn）是最重的处置：会话重建、
/// 缓存队列 re-queue（`cache queue resumed after restart`）、用户看到「TG 莫名挂了」。
/// 实测该判据在真机上造成 477 次重启（每 5 分钟一次，冷却只限速不改判据）。
/// 连续 3 轮 × 15s = 覆盖约 45s 的持续不可用窗口，抖动期不再重启，真断仍自愈。
const TG_LINK_DOWN_CONFIRMS: u32 = 3;

/// BUG-1311：子进程 stderr 的诊断落点。与 stdout 的 `orig-tg.log` 分开，避免
/// `[fatal]` 行被正常启动日志淹没；每轮 attempt 截断，读取尾部有界。
const TG_STDERR_DIAG_FILE: &str = "orig-tg.stderr.log";
const TG_STDERR_TAIL_BYTES: usize = 16 * 1024;

/// orig-tg 监听端口。
///
/// 默认 [`TG_PORT`]；可被 `ORIG_TG_PORT` 覆盖 —— 与注入子进程的同名 env **同源**
/// （见 [`AppState::tg_start_on`]），于是「迁移端口」只需一处 env，不会又长出
/// 「启在 A 端口、拉 B 端口」的分叉。
pub fn tg_port() -> u16 {
    std::env::var("ORIG_TG_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(TG_PORT)
}

/// 探测 127.0.0.1:{port} 是否已有监听者。
///
/// 为什么需要它（BUG-091）：orig-tg 可能由**别的发起方**拉起 —— 上一轮 daemon 遗留、
/// 手动启动、开机自启 —— 此时本进程手里没有它的 `Child` 句柄，只查句柄会得出
/// 「没在跑」，于是再 spawn 一个：要么 9877 bind 失败，要么跑出双进程。
/// 端口连得上就说明已有一个实例在服务，判为「已在运行」。
pub async fn tg_port_has_listener(port: u16) -> bool {
    // 目标是本机回环，`TcpStream::connect` 不走系统代理（不像 reqwest 会继承 HTTP_PROXY）。
    match tokio::time::timeout(
        PORT_PROBE_TIMEOUT,
        tokio::net::TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    {
        Ok(Ok(_stream)) => true,
        // 连不上（ECONNREFUSED）或超时 —— 都当作没有监听者。
        Ok(Err(_)) | Err(_) => false,
    }
}

/// 该端口在本机是否**可以绑定**（不只是「现在没人监听」）。
///
/// 为什么必须真 bind 一次（BUG-178 的物理根因）：Windows 的 Hyper-V / WSL 会预留
/// 一段动态端口区间（`netsh int ipv4 show excludedportrange tcp` 可见），落在区间内的
/// 端口**没有任何监听者，但 bind 一律 `WSAEACCES`（10013）**。于是
/// `tg_port_has_listener` 返回 false（看着空着），daemon 判定「可以拉起」，spawn 出的
/// orig-tg 立刻 `bind failed: os error 10013` 退出 —— 服务永远起不来，而现象看着像
/// 「进程自杀」。判据必须是「能不能绑」，不是「有没有人占」。
pub async fn port_bindable(port: u16) -> bool {
    match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => {
            drop(l);
            true
        }
        Err(_) => false,
    }
}

/// 从 `start` 起找第一个**可绑定**端口（最多扫 [`PORT_SCAN_LIMIT`] 个）。
///
/// 找不到返回 None：宁可如实报「本机没有可用端口」，也不要拿一个注定失败的端口
/// 去 spawn —— 那正是「已开启但永远不在线」的由来。
pub async fn select_bindable_port(start: u16) -> Option<u16> {
    for offset in 0..PORT_SCAN_LIMIT {
        let p = start.saturating_add(offset);
        if p == 0 {
            break;
        }
        if port_bindable(p).await {
            return Some(p);
        }
    }
    None
}

/// daemon **自身** HTTP 端口顺延选择：跳过 orig-tg 的端口（BUG-487）。
///
/// 为什么不能用 [`select_bindable_port`] 直接给 daemon 自己选端口（2026-10-28 实测
/// 事故链）：桌面壳并发起了两个 daemon，第二个 bind 19786 失败后从 19786 向上扫，
/// **19787 恰好空着**（orig-tg 还没起来）→ 被它绑走。于是：
///
/// 1. 真 daemon 的 [`AppState::tg_start_on`] 调 `tg_is_running_on(19787)`，看到端口
///    有人监听 ⇒ 判「orig-tg 已在运行」⇒ **永不 spawn orig-tg**；
/// 2. 前端把 `plugins[].port` 当真源去取 `/api/media/*` ⇒ 打到那个**假 orig-tg**
///    （其实是 daemon）⇒ 全部 404；
/// 3. 链路巡检 `tg_link_probe` 拿到 daemon 的 JSON ⇒ `unparsable body`。
///
/// 用户看到的三个症状（文件管理 404 / 链路断重启 / Failed to fetch）是同一根因。
///
/// **不变量**：daemon 永不监听 orig-tg 的端口。daemon 与 tg 永远是**两个进程**，
/// 同端口只可能是配置写错；此时宁可把 daemon 挪到下一个可绑端口（`/api/config`
/// 会把实际端口如实下发，壳与前端都读真源），也不能让「配错」变成「静默顶掉 tg」。
pub async fn select_daemon_port(start: u16) -> Option<u16> {
    select_daemon_port_avoiding(start, tg_port()).await
}

/// [`select_daemon_port`] 的**纯函数**内核（保留位显式传入）。
///
/// 拆出来只为可测：`tg_port()` 读 `ORIG_TG_PORT` env，测试里改 env 会与并行用例
/// 互相踩（本模块已有同类用例），故判据核心不读 env，测试直接喂保留位。
pub async fn select_daemon_port_avoiding(start: u16, reserved: u16) -> Option<u16> {
    for offset in 0..PORT_SCAN_LIMIT {
        let p = start.saturating_add(offset);
        if p == 0 {
            break;
        }
        // 保留位（orig-tg 的端口）一律不绑，见上方不变量。
        if p == reserved {
            continue;
        }
        if port_bindable(p).await {
            return Some(p);
        }
    }
    None
}

/// daemon 端点文件：把**实际**监听地址写给桌面壳。
///
/// 为什么需要它（BUG-178）：daemon 端口可能顺延（保留区），壳与前端都不得再猜
/// 9876。写文件是唯一真源，壳读它；`/api/config` 的 `port` 是同一真源的 HTTP 面。
///
/// 可被 `ORIG_DAEMON_ENDPOINT_FILE` 覆盖：dev 栈与 release 壳共用同一数据根时，
/// 两者的端点文件若同名就会互相覆盖 —— 后写的一方把对方的端口顶掉，于是壳连到
/// dev 的实例（或反之）。分离文件名是「共用库、互不影响」的必要条件。
pub fn daemon_endpoint_file() -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_DAEMON_ENDPOINT_FILE") {
        let p = p.trim();
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    tg_data_dir().join("daemon.endpoint")
}

/// 写出 daemon 实际端点（`127.0.0.1:<port>`）。失败只记日志：它是壳的加速器，
/// 不是 daemon 自身可用的前提（壳会退化成端口扫描）。
pub fn write_daemon_endpoint(port: u16) {
    let path = daemon_endpoint_file();
    if let Some(parent) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            eprintln!("[daemon] cannot create {}: {e}", parent.display());
            return;
        }
    }
    if let Err(e) = std::fs::write(&path, format!("127.0.0.1:{port}")) {
        eprintln!("[daemon] cannot write {}: {e}", path.display());
    }
}

/// 构造出向 HTTP 客户端（聚合层读 orig-tg 用）。
///
/// 两点必须如此：
/// - `no_proxy()`：目标是本机 127.0.0.1。reqwest 默认继承系统/环境代理，
///   一旦 `HTTP_PROXY` 生效，本机端口会被绕去远端代理而永远连不上 ——
///   那会把「TG 侧不可用」变成**假故障**（正是 BUG-077 风险 4 的反面）。
/// - 短超时：9877 挂掉时 `/api/activity` 必须快速降级，不能挂住调用方。
fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// BUG-1316：入库前预检专用的长超时客户端。绝不能复用 `build_http_client()` 的 4s ——
/// 预检要跨 5 段拉 TG 字节 + ffmpeg 抽帧，实测冷消息 3.5–10+ 秒；4s 一过，
/// daemon 就把「响应超时」误报成「orig-tg unreachable」（tg 活着，实测直连 200）。
/// 只给 probe / probe-cancel 两条路由用；其他短调用仍走 4s 快降级。
/// 常量可单测（reqwest::Client 不暴露 timeout getter）。
pub(crate) const SHORT_HTTP_TIMEOUT_SECS: u64 = 4;
pub(crate) const PROBE_HTTP_TIMEOUT_SECS: u64 = 120;
fn build_probe_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(PROBE_HTTP_TIMEOUT_SECS))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// 单个任务在 daemon 侧的元数据（引擎 Task 不含 url/filename/时间等展示字段）。
pub struct DownloadTask {
    pub task: Arc<Task>,
    pub url: String,
    /// 用户提交的原始 URL；CDN 候选必须从它派生（yt-dlp 后的签名直链代理不了）。
    pub source_url: Option<String>,
    /// yt-dlp 后的直连；resolver 探测失败时的稳定回退。
    pub direct_url: Option<String>,
    /// 建任务时的加速覆盖与选中源；重试必须沿用同一语义。
    pub accel: Option<bool>,
    pub accel_sources: Option<String>,
    pub filename: String,
    pub output: PathBuf,
    pub added_at: i64,
    ///
    /// BUG-1222：内存活体任务的「最近一次观察到进度变化」时点。
    /// 旧实现在 `activity.rs` 里直接拿 `added_at` 当 `updated_at`，于是跑了 8 小时
    /// 的下载行时间戳仍停在加入那一刻，排序把它当最旧、速度读数也被摊薄成 `—`。
    /// 这里只记**真实观测**：`spawn_task` 的进度哨兵看到字节数增长才 bump，
    /// 停滞/暂停一律不 bump —— 不造「还在动」的假象。
    pub updated_at: Arc<AtomicI64>,
    /// 最近一次已落库的字节数；只增不减，用于哨兵判断「是否真的有新增」。
    pub progress_bytes: Arc<AtomicU64>,
    pub max_concurrency: u32,
    /// 自动分类名（按设置 classify_rules 推导）；供状态接口随任务透传。
    pub category: Option<String>,
    /// 运行期错误（完成后若有错则写入，供状态接口暴露）。
    pub error: Mutex<Option<String>>,
}

pub struct AppState {
    /// daemon 实际监听端口（可能与配置不同：保留区顺延，见 `main::bind_with_fallback`）。
    ///
    /// 桌面壳与前端一律以这里为准（`GET /api/config` 的 `port` + 端点文件），
    /// 不得再各自硬编码 9876。
    pub port: u16,
    pub registry: Registry,
    /// 进行中的任务：id -> DownloadTask（Arc 共享，控制句柄在 Task 内）。
    ///
    /// ⚠️ 这是一个**进程内**的表：它只服务于正在跑的任务，不是记录真源。
    /// BUG-319 之前它就是唯一数据源，于是进程一没，下载行全丢。
    /// 现在记录真源是 [`Self::task_store`]（SQLite）；本表只装「本进程手里有
    /// 控制句柄的那些」，两者由 `activity::download_views` 合并后再对外。
    pub tasks: Mutex<HashMap<String, DownloadTask>>,
    /// 引擎任务持久化（BUG-319）。
    ///
    /// `None` = 库打不开（磁盘满 / 目录只读）—— 下载照样能跑，只是记录会丢。
    /// 持久化是可用性增强，不是服务前提，绝不因此阻断启动。
    pub task_store: Option<Arc<TaskStore>>,
    /// daemon **自有**媒体库（BUG-805 / D2-A）。
    ///
    /// 与 `TaskStore` 一样是可选降级项：库打不开不让内核起不来。
    /// 但它的存在本身是结构判据 —— 媒体表从此有了一条不经过 `orig-tg` 进程的连接。
    /// `None` = 未打开；此时 `/api/media/library/status` 必须如实报 `opened=false`。
    pub media_store: Option<Arc<orig_media::own_store::MediaStore>>,
    /// BUG-805 / D2-B：daemon 自己装配的媒体 handler state。
    /// `None` = 媒体库不可用，此时 `/api/media/*` 不注册，绝不假绿。
    pub media_state: Option<Arc<orig_media::state::AppState>>,
    pub events: broadcast::Sender<SseEvent>,
    /// daemon 配置（RwLock：设置页可运行时更新自动分类规则）。
    pub config: RwLock<Config>,
    /// 配置变更提交号（BUG-985）：每次写配置成功 +1，随 `config` 事件下发。
    ///
    /// 它只服务两件事：验收脚本核对「一次写入 = 一次事件」，以及诊断面判断事件是否
    /// 成对。**不**作为前端判断「要不要重读」的依据（那个判据是「有没有收到事件」）。
    pub config_rev: AtomicU64,
    /// orig-tg 子进程句柄（TG 可选插件）。None = 未启动 / 已退出。
    pub tg_child: Mutex<Option<Child>>,
    /// 注册表插件（`.ohplug` 安装）的子进程句柄：plugin id → Child。
    ///
    /// daemon 是每个注册表插件进程的**唯一主人**（沿用 TG 单主人纪律）：
    /// 启停/重启只经 `PUT/POST /api/plugins/:id/*`，前端/壳只请求不 spawn。
    /// key 为插件 id；None 条目不保留（stop 即移除）。
    pub plugin_children: Mutex<HashMap<String, Child>>,
    /// BUG-1218 P0：注册表插件最近一次拉起/自愈失败原因（plugin id → 原因）。
    /// 与 `tg_last_error` 分开：二进制探测失败、内置 TG 失败、注册表插件失败是三件事，
    /// 混在一个字段里会让设置页把 A 的原因挂到 B 上。
    pub registry_last_error: RwLock<HashMap<String, String>>,
    /// BUG-1218 P0：注册表插件自愈冷却锚点（plugin id → 上次实际重启尝试）。
    pub registry_last_restart: Mutex<HashMap<String, tokio::time::Instant>>,
    /// TG 最近一次拉起/自愈失败的原因（BUG-177）。
    ///
    /// 入口级门控是「服务可用才显示 TG」，于是 TG 不可用时侧栏**没有** TG 入口；
    /// 若不把原因摆在设置页，用户只会以为「功能没了」。成功拉起后清空。
    pub tg_last_error: RwLock<Option<String>>,
    /// 上一次真正 spawn 的时刻（巡检退避用，见 `TG_SPAWN_COOLDOWN`）。
    pub tg_last_spawn: Mutex<Option<tokio::time::Instant>>,
    /// 上一次因链路断而重启的时刻（巡检退避用，见 `TG_LINK_RESTART_COOLDOWN`）。
    pub tg_last_restart: Mutex<Option<tokio::time::Instant>>,
    /// 连续判定「链路不可用」的轮数（BUG-351：达到 `TG_LINK_DOWN_CONFIRMS` 才重启）。
    pub tg_link_down_streak: AtomicU32,
    /// 自本进程启动以来，因链路断而重启 orig-tg 的次数（**对外可见**，BUG-351）。
    ///
    /// 界面此前只能看到瞬时 `tg_running`，于是「系统每 5 分钟自杀重启一次」在关于页
    /// 完全不可见 —— 用户看到的是「TG 莫名挂了」与「两个状态都是好的」并存。
    pub tg_link_restarts: AtomicU64,
    /// 最近一次因链路断而重启的**墙钟**（epoch 秒，供界面显示「最近重启时间」）。
    pub tg_last_link_restart_at: RwLock<Option<i64>>,
    /// 最近一次判定链路不可用时的原因（orig-tg 的 `unavailable_reason`；
    /// HTTP 探不到时记为 `session probe failed`）。
    pub tg_last_link_down_reason: RwLock<Option<String>>,
    /// 下载前 URL 改写缓存（BUG-806 resolver 扩展点：断点续传不换源）。
    pub resolver_cache: crate::resolver::ResolverCache,
    /// 当前为 orig-tg 选定的端口（起点 `tg_port()`，不可绑定时顺延）。
    ///
    /// 为什么要在 state 里存（BUG-178）：端口不再是一个常量 —— 本机可能把默认端口
    /// 划进保留区，daemon 必须自己换一个，并把它作为**唯一真源**下发给前端。
    /// 存常量就等于让前端继续猜，猜错就是「服务在 19788、前端拉 19787」。
    pub tg_port: RwLock<u16>,
    /// 出向 HTTP 客户端（`/api/activity` 聚合层拉 orig-tg 用；见 `build_http_client`）。
    pub http: reqwest::Client,
    /// BUG-1316：入库前预检专用长超时客户端（120s），仅 probe 代理使用；
    /// 与 `http` 的 4s 快降级分离，避免超时被误报成 tg 不可达。
    pub probe_http: reqwest::Client,
    /// **上一次已成功同步给 orig-tg 的下载路径**（BUG-323）。
    ///
    /// 下载路径是整个引擎的唯一根（库根 = 其下 `library`），orig-tg 必须跟随。
    /// 记「上次成功的值」是为了：值未变一个 HTTP 都不发；发失败就不记账 ⇒
    /// 下一轮巡检自动重试（不依赖用户点任何按钮）。
    pub tg_synced_download_root: Mutex<Option<String>>,
    /// 活动快照的**版本号**（BUG-520 / M-P0）：每次差分广播前 +1。
    ///
    /// 为什么需要它：消费方要能判断「重连窗口里错过的那些事件」有没有缺口。
    /// 首版策略是 hello 恒全量（§4.3），`rev` 仍照发 —— 有了它才有条件把
    /// 「重连必全量」演进成「rev 连续即免对齐」，不必再改协议。
    pub activity_rev: AtomicU64,
    /// 上一拍的**逐行指纹**（`id -> 行指纹`），差分广播的唯一对照物。
    ///
    /// 之前只有一枚整份指纹（`activity::fingerprint`），相等即不发 —— 它回答
    /// 「变了没有」，回答不了「哪些行变成什么」，于是前端只能回拉全量（BUG-520 病根）。
    pub activity_rows: Mutex<HashMap<String, u64>>,
    /// 上一拍的来源健康指纹（§0.6：健康与任务分离，各自判变）。
    pub activity_sources_fp: AtomicU64,
    /// M5 局域网只读共享（规格 `docs/design/specs/feature-share.md`）。
    /// 管理面挂主 router，只读面由它自己持有独立 listener 的生命周期；
    /// 默认关闭，`main()` 启动时按持久化配置调 `share.restore()`。
    pub share: Arc<crate::share::ShareState>,
}

impl AppState {
    /// 读配置 guard（**poison 容忍**，BUG-614）。
    ///
    /// 为什么需要它：`config` 是 `std::sync::RwLock`。任何一次在持锁期间 panic 的
    /// 写路径（任务状态写库、活动流写入等）都会把锁标记为 poisoned，之后所有
    /// `.read().unwrap()` 的 handler **立刻 panic** —— axum 只会表现为
    /// 「连接 5ms 内被零字节关闭」，客户端看到的是 `curl (52) empty reply`，
    /// `/health` 却照常 200（它不读这把锁）。这就是「界面一半活一半死」的机制。
    ///
    /// poison 只说明「上一次持锁时有人崩了」，不代表数据不可读（`Config` 是普通
    /// 结构体，不存在跨字段不变量）。继续用旧值服务，远好过整族端点一起 500。
    pub fn cfg(&self) -> std::sync::RwLockReadGuard<'_, Config> {
        self.config.read().unwrap_or_else(|e| {
            eprintln!("[daemon] config read lock poisoned; recovering (BUG-614)");
            e.into_inner()
        })
    }

    /// 写配置 guard（poison 容忍，见 [`Self::cfg`]）。
    pub fn cfg_mut(&self) -> std::sync::RwLockWriteGuard<'_, Config> {
        self.config.write().unwrap_or_else(|e| {
            eprintln!("[daemon] config write lock poisoned; recovering (BUG-614)");
            e.into_inner()
        })
    }

    /// 广播「配置已变更」（BUG-985）。
    ///
    /// 这是 `/api/config` 从「被轮询」转成「事件驱动」的唯一开关：所有写入口在
    /// **持久化成功之后**调它一次，前端收到即作废缓存并重读。没有接收者时 `send`
    /// 返回 `Err`（无人订阅），属正常态，不记日志也不吞别的错误。
    ///
    /// 递增的 `rev` 让验收脚本能核对「一次写入 = 一次事件」，也让诊断面能看出
    /// 事件是否成对（写入两次却只收到一次 = 丢事件）。
    pub fn notify_config_changed(&self, reason: &str) {
        let rev = self
            .config_rev
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        let _ = self.events.send(SseEvent::ConfigChanged(
            serde_json::json!({ "reason": reason, "rev": rev }),
        ));
    }

    pub fn new(
        port: u16,
        registry: Registry,
        events: broadcast::Sender<SseEvent>,
        config: Config,
        task_store: Option<Arc<TaskStore>>,
    ) -> Self {
        Self {
            port,
            registry,
            tasks: Mutex::new(HashMap::new()),
            task_store,
            media_store: None,
            media_state: None,
            events,
            config: RwLock::new(config),
            config_rev: AtomicU64::new(0),
            tg_child: Mutex::new(None),
            plugin_children: Mutex::new(HashMap::new()),
            registry_last_error: RwLock::new(HashMap::new()),
            registry_last_restart: Mutex::new(HashMap::new()),
            tg_last_error: RwLock::new(None),
            tg_last_spawn: Mutex::new(None),
            tg_last_restart: Mutex::new(None),
            tg_link_down_streak: AtomicU32::new(0),
            tg_link_restarts: AtomicU64::new(0),
            tg_last_link_restart_at: RwLock::new(None),
            tg_last_link_down_reason: RwLock::new(None),
            tg_port: RwLock::new(tg_port()),
            http: build_http_client(),
            probe_http: build_probe_client(),
            resolver_cache: crate::resolver::ResolverCache::new(3600, 2048),
            tg_synced_download_root: Mutex::new(None),
            activity_rev: AtomicU64::new(0),
            activity_rows: Mutex::new(HashMap::new()),
            // 0 = 「还没算过任何一拍」的哨兵：与「健康恰好哈希为 0」的碰撞概率 2^-64，
            // 且首拍一定广播（`last_sources_fp == 0` 时视作未初始化），故不影响正确性。
            activity_sources_fp: AtomicU64::new(0),
            share: Arc::new(crate::share::ShareState::new()),
        }
    }

    /// 挂接 daemon 自有媒体库（BUG-805 / D2-A）。
    ///
    /// 用 builder 而不是给 `new` 加参数：`new` 有 3 处调用（含 2 处单测），
    /// 加参数会把无关夹具一起拖进改动面。`None` 是合法降级态，端点会如实报。
    pub fn with_media_store(mut self, store: Option<Arc<orig_media::own_store::MediaStore>>) -> Self {
        self.media_store = store;
        self
    }

    /// 挂接媒体 handler state（BUG-805 / D2-B）。builder 形态，不动 `new` 的 3 处调用。
    pub fn with_media_state(mut self, state: Option<Arc<orig_media::state::AppState>>) -> Self {
        self.media_state = state;
        self
    }

    /// 当前为 orig-tg 选定的端口（唯一真源，随 `/api/config` 下发）。
    pub fn tg_port_state(&self) -> u16 {
        *self.tg_port.read().unwrap()
    }

    /// 把下载路径推给 orig-tg（`PUT /api/tg/config {downloadDir}`），幂等。
    ///
    /// 下载路径是全部文件的唯一容器，orig-tg 的下载落点与库根都由它派生
    /// （BUG-323）—— 因此这条推送是「单一根」的落地动作，不是可选优化。
    pub async fn push_tg_download_root(&self, dir: &str) -> Result<(), String> {
        let url = format!("http://127.0.0.1:{}/api/tg/config", self.tg_port_state());
        let body = serde_json::json!({ "downloadDir": dir }).to_string();
        match self
            .http
            .put(&url)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => Ok(()),
            Ok(resp) => {
                let code = resp.status();
                let text = resp.text().await.unwrap_or_default();
                Err(format!(
                    "orig-tg rejected download dir update: {code} {}",
                    text.trim()
                ))
            }
            Err(e) => Err(format!("orig-tg unreachable while syncing download dir: {e}")),
        }
    }

    /// 需要时同步下载路径（值未变则零请求）。
    ///
    /// 供巡检调用：TG 起来了 / 用户改了目录 / 上次推送失败 —— 三种情况都会在下一轮
    /// 巡检里自然收敛。失败原因写日志，不静默。
    pub async fn sync_download_root_if_needed(&self) {
        let eff = {
            let cfg = self.cfg();
            crate::config::effective_download_root(&cfg)
        };
        let want = eff.to_string_lossy().into_owned();
        {
            let last = self.tg_synced_download_root.lock().await;
            if last.as_deref() == Some(want.as_str()) {
                return;
            }
        }
        match self.push_tg_download_root(&want).await {
            Ok(()) => {
                *self.tg_synced_download_root.lock().await = Some(want);
            }
            Err(e) => {
                // 不记账 ⇒ 下一轮重试；同时留痕（用户可查 errors.log）。
                let msg = format!("[warn] sync download root to orig-tg failed: {e}");
                eprintln!("{msg}");
                append_error_log(&msg);
            }
        }
    }

    /// 写一条记录进持久化层（BUG-319）。
    ///
    /// 没有库（打开失败）时**静默跳过**：记录丢失的后果轻于服务不可用，
    /// 与 `open_log_file` 的「日志不能让主流程失败」同一口径。
    pub async fn persist(&self, r: &EngineTaskRecord) {
        if let Some(s) = &self.task_store {
            s.upsert(r).await;
        }
    }

    /// 只改一条记录的状态（不碰字节数，见 `TaskStore::set_status`）。
    pub async fn set_task_status(&self, id: &str, status: &str) {
        if let Some(s) = &self.task_store {
            s.set_status(id, status).await;
        }
    }

    /// 库里有没有这条记录。
    ///
    /// 终态行已让出内存句柄（见 `spawn_task` 收尾），只查内存会把终态行判成
    /// 「不存在」⇒ 它删不掉 —— 而终态行恰恰是用户最想清掉的那一行。
    pub async fn record_exists(&self, id: &str) -> bool {
        match &self.task_store {
            Some(s) => s.get(id).await.is_some(),
            None => false,
        }
    }

    /// 删掉一条记录（用户显式删除任务时）。
    pub async fn forget(&self, id: &str) {
        if let Some(s) = &self.task_store {
            s.remove(id).await;
        }
    }

    /// 由内存任务 + 调用方给定的读数构造一条持久化记录。
    ///
    /// 状态与字节数由调用方传入，本函数不猜：内存的 `progress()` 是瞬时快照，
    /// 而写库只在**状态迁移**与**终态**发生 —— 混在一起就会变成每轮询写一次。
    pub fn record_of(
        dt: &DownloadTask,
        status: &str,
        total: u64,
        downloaded: u64,
        updated_at: i64,
        error: Option<String>,
        // BUG-711：完成时引擎算出的 sha256。只有终态才有值 —— 传 None 表示「未校验」。
        content_hash: Option<String>,
    ) -> EngineTaskRecord {
        EngineTaskRecord {
            id: dt.task.id.clone(),
            url: dt.url.clone(),
            source_url: dt.source_url.clone(),
            direct_url: dt.direct_url.clone(),
            accel: dt.accel,
            accel_sources: dt.accel_sources.clone(),
            filename: dt.filename.clone(),
            // 同 activity.rs：出参形态统一 `/`。
            output: orig_core::paths::to_wire(&dt.output),
            added_at: dt.added_at,
            updated_at,
            max_concurrency: dt.max_concurrency,
            category: dt.category.clone(),
            status: status.to_string(),
            downloaded,
            total,
            error,
            content_hash,
        }
    }

    /// 为 orig-tg 选定端口：起点可用就沿用，不可用则顺延到第一个可绑定的（BUG-178）。
    ///
    /// 只在**拉起前**调用：探测是真 bind，不该混进读路径（`/api/config` 每调一次就
    /// bind 一次，既慢又会与子进程抢端口）。选定结果记进 `tg_port`。
    async fn tg_reselect_port(&self) -> u16 {
        let cur = self.tg_port_state();
        if port_bindable(cur).await {
            return cur;
        }
        // BUG-228：端口不可绑定但**有监听者**时不要立刻迁 —— 先问占用者「你是不是
        // 一个健康的 orig-tg」。外部实例（上一轮 daemon 遗留 / 手动启动）在正常服务时
        // 也占着端口，旧实现把它当成「本机端口不可用」而迁移，与巡检叠加成端口漂移
        // 风暴（P1→P2→P3 每 60s 一次，前端播放 URL 指到死端口）。
        // 健康 ⇒ 复用（对齐 BUG-091「别的发起方拉起也算在服务」的语义）；
        // 不响应/非本服务 ⇒ 才迁移。
        if tg_port_has_listener(cur).await {
            if self.tg_health_ok_on(cur).await {
                daemon_log(&format!(
                    "orig-tg port {cur} is served by a healthy instance; keeping it instead of migrating (BUG-228)"
                ));
                return cur;
            }
            daemon_log(&format!(
                "orig-tg port {cur} has a listener that does not answer /health; treating it as unusable (BUG-228)"
            ));
        }
        match select_bindable_port(tg_port()).await {
            Some(next) => {
                daemon_log(&format!(
                    "orig-tg port {cur} is not bindable (reserved/in use, no listener); migrating to {next} (BUG-228)"
                ));
                *self.tg_port.write().unwrap() = next;
                next
            }
            // 一个都绑不上：如实留下起点，让 `tg_start_on` 去报真实错误。
            None => cur,
        }
    }

    /// 指定端口上的 orig-tg 是否**健康**（`GET /health` 2xx）。
    ///
    /// BUG-228：`tg_reselect_port` 迁移前的判据。只看「有没有监听者」会把
    /// 「别人在正常服务」和「端口被一个僵尸连接占着」混为一谈 —— 前者必须复用，
    /// 后者必须迁移。本函数把两者分开。超时短（800ms）：这是启动/巡检路径上的探测，
    /// 不能因为一个沉默的监听者把重启拖住。
    async fn tg_health_ok_on(&self, port: u16) -> bool {
        match self
            .http
            .get(format!("http://127.0.0.1:{port}/health"))
            .timeout(Duration::from_millis(800))
            .send()
            .await
        {
            Ok(r) => r.status().is_success(),
            Err(_) => false,
        }
    }

    /// **本进程自己拉起**的 orig-tg 是否存活（句柄存在且未退出）；已退出自动清理句柄。
    async fn tg_managed_alive(&self) -> bool {
        let mut g = self.tg_child.lock().await;
        match g.as_mut() {
            Some(c) => {
                if c.try_wait().ok().flatten().is_some() {
                    *g = None;
                    false
                } else {
                    true
                }
            }
            None => false,
        }
    }

    /// orig-tg 是否存活：**先**看本进程托管的子进程句柄（主路径），**再**探端口
    /// —— 后者覆盖「由别的发起方拉起、本进程没有句柄」的情形（BUG-091）。
    ///
    /// 两条路径的语义差别要清楚：托管路径是「我拉的孩子还在」，端口路径是
    /// 「这个端口上已经有人在服务」。后者为真时我们拿不到它的句柄，也就不能 kill
    /// （`tg_stop` 对外部实例无能为力，这是既有行为，不在本次修复范围）。
    pub async fn tg_is_running_on(&self, port: u16) -> bool {
        if self.tg_managed_alive().await {
            return true;
        }
        tg_port_has_listener(port).await
    }

    /// orig-tg 是否存活（端口取当前选定端口 [`Self::tg_port_state`]）。
    pub async fn tg_is_running(&self) -> bool {
        self.tg_is_running_on(self.tg_port_state()).await
    }

    /// 读取 TG 失败原因（只读，不清空）。
    ///
    /// 不做「读后即清」：`/api/config` 是被多处轮询的读端点（init / 设置页 / 开关回写），
    /// 读一次就清会让先到的轮询把后到的展示吃掉 —— 那正是「故障偶发不可见」。
    /// 清空的时机只有两个：拉起成功、或用户主动关闭 TG（见 [`Self::tg_start_on`] /
    /// [`Self::tg_stop`]）。
    pub fn tg_last_error(&self) -> Option<String> {
        self.tg_last_error.read().unwrap().clone()
    }

    /// 清空 TG 失败原因（拉起成功 / 主动关闭时调用）。
    fn clear_tg_last_error(&self) {
        *self.tg_last_error.write().unwrap() = None;
    }

    /// 记一次 TG 失败原因（只记录，不吞错：错误本身仍会向上传递给调用方）。
    ///
    /// 同时落 `logs/errors.log`（BUG-243）：内存里的 `tg_last_error` 会被下一次成功
    /// 拉起清空，重启后更是全无 —— 而「偶发故障」恰恰只在事后才有人来查。
    fn set_tg_last_error(&self, msg: impl Into<String>) {
        let msg = msg.into();
        append_error_log(&msg);
        *self.tg_last_error.write().unwrap() = Some(msg);
    }

    /// 注册表插件最近一次失败原因（只读，不清空）。
    pub fn registry_last_error(&self, id: &str) -> Option<String> {
        self.registry_last_error.read().unwrap().get(id).cloned()
    }

    /// 记一次注册表插件失败原因。只记录，错误本身仍向上传递。
    pub fn set_registry_last_error(&self, id: &str, msg: impl Into<String>) {
        let msg = format!("plugin {id}: {}", msg.into());
        append_error_log(&msg);
        self.registry_last_error
            .write()
            .unwrap()
            .insert(id.to_string(), msg);
    }

    /// 拉起成功/外部实例已存活/主动关闭时清掉失败原因。
    pub fn clear_registry_last_error(&self, id: &str) {
        self.registry_last_error.write().unwrap().remove(id);
    }

    /// 拉起 orig-tg 子进程（幂等）：注入代理与凭据（解析规则见 [`resolve_tg_env`]，
    /// custom 代理优先，其次 config.json，都没有则不设 env = 直连）。返回是否处于运行态。
    ///
    /// 端口已被占用（不论是不是本进程拉起的）时**不 spawn**，直接返回 true。
    pub async fn tg_start_on(&self, port: u16) -> std::io::Result<bool> {
        if self.tg_is_running_on(port).await {
            return Ok(true);
        }
        let cfg = self.cfg().clone();

        // 二进制缺失是**永久失败**：先拦截，给出可行动的明确信息，而不是 spawn 后才拿到
        // 一句笼统的 "exited without listening"（那会把「文件不存在」伪装成「进程自杀」）。
        let bin = tg_binary_path();
        if !bin.exists() {
            // 记一次「尝试时间」（BUG-244）：`TG_SPAWN_COOLDOWN` 的判定读的就是这个时刻，
            // 而它原来只在 `cmd.spawn()` **成功之后**才写 —— 于是走这条早退路径时冷却永远
            // 不生效，巡检每 15s 重试一次，注释里承诺的「永久失败不该每 15s 起一个进程」
            // 落空，表现是错误日志每 15s 追加一行。冷却必须覆盖**所有**失败路径。
            *self.tg_last_spawn.lock().await = Some(tokio::time::Instant::now());
            let msg = format!(
                "orig-tg binary not found at {}; the desktop app may need to be rebuilt/redeployed",
                bin.display()
            );
            self.set_tg_last_error(&msg);
            return Err(std::io::Error::new(std::io::ErrorKind::NotFound, msg));
        }

        // BUG-660：统一走无窗口拉起。orig-tg 自身是 GUI 子系统（本不需要窗口），
        // 但规则要绝对 —— 「按子进程类型判断要不要给标志」正是上一轮 4 处漏网的成因。
        let mut cmd = orig_core::proc::hidden_tokio_command(&bin);
        // 端口由入参决定（起点 `TG_PORT`=19787，不可绑定时 `tg_reselect_port` 顺延）。
        // 凭据显式注入（不依赖父进程环境继承），保证 Tauri/开机重启后 real 模式仍生效；
        // `[tg]` 段为空时回退同目录 `tg/config.json`（BUG-094）。
        // 注意：orig-tg 只读 `ORIG_TG_PORT`（见 orig-tg/src/config.rs::load），
        // 注入 `PORT` 是错名、会被忽略；仅因 orig-tg 默认端口恰为 9877 才未暴露。
        cmd.env("ORIG_TG_PORT", port.to_string());
        cmd.kill_on_drop(true);
        // 会话与监控库必须落到稳定数据目录，免得 orig-tg 用 CWD 相对的默认路径，
        // 每次启动 CWD 变化就新生成会话 → 反复登录。目录在注入前先确保存在。
        let data_dir = tg_data_dir();
        if let Err(e) = std::fs::create_dir_all(&data_dir) {
            return Err(e);
        }
        // BUG-1311：失败诊断里的路径必须与本次真正注入子进程的路径**逐字节同源**。
        // 旧实现失败时重新算一遍路径（或干脆不算），于是 `exit 5` 用户完全不知道
        // 是哪一个库、哪个会话、哪个端口失败。
        let db_path = tg_db_path(&data_dir);
        let session_path = tg_session_path(&data_dir);
        cmd.env("ORIG_TG_SESSION", &session_path);
        cmd.env("ORIG_TG_DB", &db_path);
        // 凭据/代理：`download-engine.toml` 的 `[tg]`/`[proxy]` 段优先；缺失时回退
        // 同数据目录下的 `tg/config.json`（桌面壳写凭据的地方）—— 见 `resolve_tg_env`。
        let inject = resolve_tg_env(&cfg, &data_dir);
        if let Some(url) = &inject.proxy {
            cmd.env("ORIG_TG_PROXY", url);
            // BUG-920：来源标签与值同时注入（同生同灭）—— 只注入值会让 orig-tg
            // 只能报「有代理」，无法回答「走的哪份配置」。
            if let Some(src) = &inject.proxy_source {
                cmd.env("ORIG_TG_PROXY_SOURCE", src);
            }
        }
        if let Some(id) = &inject.api_id {
            cmd.env("ORIG_TG_API_ID", id);
        }
        if let Some(h) = &inject.api_hash {
            cmd.env("ORIG_TG_API_HASH", h);
        }
        if inject.api_id.is_none() || inject.api_hash.is_none() {
            // 只记「没拿到」，绝不打印任何字段值（凭据永不入日志）。
            eprintln!("[tg] no MTProto credentials resolved; orig-tg will start without api_id/api_hash");
        }
        // 子进程输出落文件（BUG-243）：此前是**继承 daemon 的 stdio**，而 daemon 由
        // `dev_services.py` / 桌面壳以 DEVNULL 启动 ⇒ orig-tg 的启动失败原因当场就丢了，
        // 只剩 daemon 一句笼统的 `tg_last_error`（用户于是只能看到「未能启动」而看不到
        // 为什么）。固定写到 `logs/orig-tg.log`，与关于页给出的路径同源。
        // 打不开就退回继承 stdio —— 日志不能阻断服务启动。
        match open_log_file("orig-tg.log") {
            Some(f) => {
                cmd.stdout(std::process::Stdio::from(f));
            }
            None => {}
        }
        // BUG-1311：stderr 必须单独留档。原来与 stdout 共用 `orig-tg.log`，而
        // `[fatal] open store ... failed` 在 Store::open 失败时是唯一能定位
        // 路径/锁/权限的现场；stderr 指向空句柄会让这条线永久消失。
        match open_tg_stderr_diag() {
            Some(f) => {
                cmd.stderr(std::process::Stdio::from(f));
            }
            None => {
                cmd.stderr(std::process::Stdio::null());
            }
        }
        let child = cmd.spawn()?;
        // BUG-654：spawn→listening 耗时。TG「慢」必须能量化：是进程起得慢，
        // 还是被 daemon 自身的启动顺延拖晚，一目了然。
        let spawn_t = std::time::Instant::now();
        *self.tg_child.lock().await = Some(child);
        *self.tg_last_spawn.lock().await = Some(tokio::time::Instant::now());

        // BUG-177：`spawn()` 成功 ≠ 服务可用。等它真的开始监听，等到才算数。
        // 起不来（端口被占用 / 落在系统保留区 / 二进制缺陷）就**如实报错**并把原因
        // 记进 `tg_last_error` —— 绝不留一个「已开启但未连接」的幽灵状态。
        let deadline = tokio::time::Instant::now() + TG_START_WAIT_TIMEOUT;
        // 保留子进程退出码：区分「崩了（有退出码）」与「超时未监听（无退出码）」。
        let mut exit_status: Option<std::process::ExitStatus> = None;
        loop {
            if tg_port_has_listener(port).await {
                self.clear_tg_last_error();
                eprintln!(
                    "[tg][boot] orig-tg listening on 127.0.0.1:{port} after {}ms (spawn→listen)",
                    spawn_t.elapsed().as_millis()
                );
                daemon_log(&format!("orig-tg started and listening on 127.0.0.1:{port}"));
                return Ok(true);
            }
            // 直接探子进程退出状态（保留退出码），不再经由 `tg_managed_alive` 丢弃它。
            let exited = {
                let mut g = self.tg_child.lock().await;
                match g.as_mut() {
                    Some(c) => match c.try_wait() {
                        Ok(Some(status)) => {
                            *g = None;
                            exit_status = Some(status);
                            true
                        }
                        _ => false,
                    },
                    None => true,
                }
            };
            if exited {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        // 走到这里 = 拉起来了但没有服务。回收句柄，避免下一次 `tg_is_running_on`
        // 因句柄存在而误判（句柄存在 → 直接 return true 而不探端口）。
        let mut g = self.tg_child.lock().await;
        if let Some(c) = g.as_mut() {
            let _ = c.kill().await;
            let _ = tokio::time::timeout(TG_STOP_WAIT_TIMEOUT, c.wait()).await;
        }
        *g = None;
        // BUG-1311：失败原因分三档，但三档都必须带齐「本次真正注入了什么」与
        // 「子进程 stderr 现场」。旧实现只报 exit status，用户/AI 无法判断是
        // 库路径错、锁冲突、权限不足还是外部进程被环境阻断。
        //  1) 二进制缺失 -> 已在上面拦截；
        //  2) 进程起了但退出 -> 退出码 + 注入路径 + stderr；
        //  3) 端口绑不上 / 超时 -> 同样带注入路径 + stderr。
        let stderr_tail = read_tg_stderr_tail();
        // BUG-1336：诊断里的路径是给**人**读的对外出口，必须走 to_wire() 统一成 `/`。
        // 此前用 Path::display()：data_dir 经 normalize_dir_path 归一成 `\`，而 join 的
        // 字面量 "media/media_library.db" 是 `/`，拼出 `...orighub\media/media_library.db`
        // 两种分隔符混用，用户据此判定「连路径这种基础信息都有问题」，误导排障。
        // Windows 所有文件 API 都接受 `/`，to_wire 不改变注入子进程的 PathBuf 本身。
        let launch = format!(
            "launch=[ORIG_TG_DB={}, ORIG_TG_SESSION={}, ORIG_TG_PORT={}]",
            orig_core::paths::to_wire(&db_path),
            orig_core::paths::to_wire(&session_path),
            port
        );
        let msg = if let Some(status) = exit_status {
            format!(
                "orig-tg ({}) exited without listening on 127.0.0.1:{} (exit status: {:?}); {}; stderr={}",
                bin.display(),
                port,
                status.code(),
                launch,
                stderr_tail
            )
        } else if port_bindable(port).await {
            format!(
                "orig-tg ({}) started but did not begin listening on 127.0.0.1:{} within {}s; {}; stderr={}",
                bin.display(),
                port,
                TG_START_WAIT_TIMEOUT.as_secs(),
                launch,
                stderr_tail
            )
        } else {
            format!(
                "port 127.0.0.1:{port} is not bindable on this host (reserved by the OS or already in use); \
                 daemon will pick another port on the next attempt; {launch}; stderr={stderr_tail}"
            )
        };
        self.set_tg_last_error(&msg);
        Err(std::io::Error::new(std::io::ErrorKind::Other, msg))
    }

    /// 拉起 orig-tg 子进程（端口在拉起前重新选定，见 [`Self::tg_reselect_port`]）。
    pub async fn tg_start(&self) -> std::io::Result<bool> {
        // BUG-228：迁移后的端口只有 spawn **成功**才算数。原实现先改 `tg_port` 再
        // spawn，失败也不回滚 ⇒ `/api/config` 指向一个从未监听过的端口（前端把播放
        // URL 指过去就是死链），下一轮巡检又从这里重新选，形成漂移。
        let prev = self.tg_port_state();
        let port = self.tg_reselect_port().await;
        let res = self.tg_start_on(port).await;
        if res.is_err() && port != prev {
            *self.tg_port.write().unwrap() = prev;
            daemon_log(&format!(
                "orig-tg failed to listen on migrated port {port}; rolled tg_port back to {prev} (BUG-228)"
            ));
        }
        res
    }

    /// 重启 orig-tg（**唯一执行者语义**：凭证变更 / 链路恢复都走这里）。
    ///
    /// 为什么要有它（BUG-178）：orig-tg 只在启动时连一次 Telegram，凭证补齐或网络
    /// 修好后必须重启才能生效。以前这个动作散在两处 —— 桌面壳 `ensure_tg`
    /// （`kill_port_owner` 硬杀 9877）与前端「重试连接」按钮 —— 于是 TG 进程有
    /// **两个主人**，互相杀。现在只留这一个入口：先停托管实例，再按当前选定端口拉起。
    pub async fn tg_restart(&self) -> std::io::Result<bool> {
        self.tg_stop().await;
        self.tg_start().await
    }

    /// BUG-505 建立、**BUG-520 / M-P0 改造**（契约 `docs/standards/data-refresh.md`）：
    /// 全应用唯一的活动观测点。原来只做「算快照 → 指纹不等就广播一条空信号」，
    /// 前端收到空信号只能回拉全量（活动期每 2s 一轮 58KB，M-P0 判据差 350×）。
    ///
    /// 现在做三件事：
    /// 1. **无订阅者直接跳过**（§0.9）：连 `collect` 都不做 —— 空转不广播只保护了
    ///    带宽，没保护 CPU（每拍一次读任务表 + 一次到 orig-tg 的本地往返）。
    /// 2. **逐行 diff**：`id -> 行指纹` 对照上一拍，产出「哪些行变成什么」。
    /// 3. **差分随事件下发**（`ActivityDelta`），前端按行合并，零额外请求。
    ///
    /// 为什么快照取 `Scope::All` 而不是 `Active`：广播出去的行要能和 UI 的列表
    /// （`?scope=all`）对齐。用 `Active` 时「一条任务刚结束」会表现为**从快照消失**
    /// ⇒ 被算进 `removed` ⇒ 前端把刚下完的行删掉（用户看到「下完就消失了」）。
    /// 取 `All` 后，同一件事表现为**该行状态变更（`done`）**，语义正确。
    pub async fn activity_watch(self: &Arc<Self>) {
        loop {
            tokio::time::sleep(ACTIVITY_WATCH_INTERVAL).await;

            // §0.9：没人订阅就不算（这一条让 24h 空转从 43200 次白算变成 0）。
            if self.events.receiver_count() == 0 {
                continue;
            }

            let snap = crate::activity::collect(self, crate::activity::Scope::All).await;

            let (rows, removed, next) = {
                let prev = self.activity_rows.lock().await;
                crate::activity::diff_snapshot(&prev, &snap)
            };
            let src_fp = crate::activity::sources_fingerprint(&snap.sources);
            let sources_changed =
                self.activity_sources_fp.load(Ordering::Relaxed) != src_fp;

            if rows.is_empty() && removed.is_empty() && !sources_changed {
                continue;
            }

            *self.activity_rows.lock().await = next;
            self.activity_sources_fp.store(src_fp, Ordering::Relaxed);

            let rev = self.activity_rev.fetch_add(1, Ordering::SeqCst) + 1;
            let delta = crate::activity::ActivityDelta {
                rev,
                rows,
                removed,
                // §0.6：健康只在翻转时携带；没变就整个字段缺省，消费方零动作。
                sources: if sources_changed {
                    Some(snap.sources.clone())
                } else {
                    None
                },
            };
            let payload = serde_json::to_value(&delta).unwrap_or(serde_json::Value::Null);
            let _ = self.events.send(SseEvent::ActivityChanged(payload));
        }
    }

    /// TG 托管巡检（BUG-177）：daemon 是 orig-tg 的**唯一所有者**，
    /// 「开关开着但服务不在」是 daemon 的失职，必须自愈，而不是留给用户去点开关。
    ///
    /// 频率与退避：`TG_SUPERVISE_INTERVAL` 只做廉价的本机 connect 探测；
    /// 真正 spawn 受 `TG_SPAWN_COOLDOWN` 限制 —— 二进制缺失这类**永久失败**
    /// 不该变成每 15s 拉起一个立刻就死的进程。
    pub async fn tg_supervise(self: &Arc<Self>) {
        let mut holding = false;
        loop {
            tokio::time::sleep(TG_SUPERVISE_INTERVAL).await;

            // ---- 重部署握手（AI 触发；非自治）----
            // 收到 request：停 orig-tg，写 stopped（AI 可安全构建），进入 hold（抑制自愈）。
            if redeploy_signal_exists(REDEPLOY_REQ) {
                remove_redeploy_signal(REDEPLOY_REQ);
                daemon_log("redeploy request received — stopping orig-tg for build");
                eprintln!("[daemon] redeploy request — stopping orig-tg");
                self.tg_stop().await;
                write_redeploy_signal(REDEPLOY_STOPPED);
                daemon_log("orig-tg stopped; safe to build (write orighub-redeploy-built when done)");
                eprintln!("[daemon] orig-tg stopped; safe to build now (write orighub-redeploy-built when done)");
                holding = true;
                continue;
            }
            // 收到 built：重启 orig-tg（拾取新二进制），写 done，退出 hold。
            if holding && redeploy_signal_exists(REDEPLOY_BUILT) {
                remove_redeploy_signal(REDEPLOY_BUILT);
                daemon_log("redeploy built received — restarting orig-tg with new binary");
                eprintln!("[daemon] redeploy built — restarting orig-tg");
                match self.tg_restart().await {
                    Ok(true) => {
                        daemon_log("orig-tg restarted after redeploy");
                        eprintln!("[daemon] orig-tg restarted after redeploy");
                    }
                    Ok(false) => {}
                    Err(e) => {
                        daemon_log(&format!("failed to restart orig-tg after redeploy: {e}"));
                        eprintln!("[daemon] failed to restart orig-tg after redeploy: {e}");
                    }
                }
                write_redeploy_signal(REDEPLOY_DONE);
                holding = false;
                continue;
            }
            // hold 期间不自愈，避免与构建抢进程（exe 被锁会 os error 5）。
            if holding {
                continue;
            }

            let enabled = self.cfg().tg_enabled;
            if !enabled {
                continue;
            }
            // 进程不在 → 拉起（短冷却）。
            if !self.tg_is_running().await {
                let can_spawn = {
                    let last = self.tg_last_spawn.lock().await;
                    match *last {
                        Some(t) => t.elapsed() >= TG_SPAWN_COOLDOWN,
                        None => true,
                    }
                };
                if !can_spawn {
                    continue;
                }
                match self.tg_start().await {
                    Ok(true) => {
                        daemon_log("orig-tg recovered (was down)");
                        eprintln!("[tg] supervise: orig-tg recovered");
                    }
                    Ok(false) => {}
                    Err(e) => eprintln!("[tg] supervise: failed to start orig-tg: {e}"),
                }
                continue;
            }
            // 进程在，但**链路断了** → 连续确认后才重启（长冷却）。
            //
            // 为什么必须由 daemon 做（BUG-178）：orig-tg 只在启动时连一次 Telegram，
            // 连不上就永远停在不可用态。以前这个动作是界面上的「重试连接」按钮 +
            // 桌面壳 `ensure_tg` 两条手动路径 —— 用户修好网络还得替系统点一下，
            // 那是把 daemon 的失职外包给用户。现在巡检自己收尾。
            //
            // 为什么必须**连续确认**（BUG-351）：一次瞬时 false 就重启是最重的处置
            // （会话重建 + 缓存队列 re-queue + 用户可见中断）；抖动期按 5 分钟冷却
            // 反复重启，实测 477 次。真断 = 连续 3 轮（约 45s）持续不可用。
            match self.tg_link_probe().await {
                Ok(()) => {
                    self.tg_link_down_streak.store(0, Ordering::SeqCst);
                    *self.tg_last_link_down_reason.write().unwrap() = None;
                    // BUG-323：TG 健康时顺手对齐下载路径。值未变 ⇒ 零请求；
                    // 上次推送失败（TG 刚回来）/ 用户刚改过目录 ⇒ 这里自然补上，
                    // 不需要用户点任何按钮。
                    self.sync_download_root_if_needed().await;
                    continue;
                }
                Err(reason) => {
                    let streak = self.tg_link_down_streak.fetch_add(1, Ordering::SeqCst) + 1;
                    *self.tg_last_link_down_reason.write().unwrap() = Some(reason.clone());
                    if !link_down_confirmed(streak) {
                        eprintln!(
                            "[tg] supervise: link down ({streak}/{TG_LINK_DOWN_CONFIRMS}) — waiting for confirmation: {reason}"
                        );
                        continue;
                    }
                    let can_restart = {
                        let last = self.tg_last_restart.lock().await;
                        match *last {
                            Some(t) => t.elapsed() >= TG_LINK_RESTART_COOLDOWN,
                            None => true,
                        }
                    };
                    if !can_restart {
                        continue;
                    }
                    eprintln!("[tg] supervise: telegram link is down, restarting orig-tg");
                    daemon_log("telegram link is down — restarting orig-tg");
                    *self.tg_last_restart.lock().await = Some(tokio::time::Instant::now());
                    match self.tg_restart().await {
                        Ok(true) => eprintln!("[tg] supervise: orig-tg restarted"),
                        Ok(false) => {}
                        Err(e) => eprintln!("[tg] supervise: failed to restart orig-tg: {e}"),
                    }
                    // 重启即处置完成：计数 + 记墙钟 + 重新从 0 累积（下次仍需连续确认）。
                    self.tg_link_down_streak.store(0, Ordering::SeqCst);
                    self.tg_link_restarts.fetch_add(1, Ordering::SeqCst);
                    *self.tg_last_link_restart_at.write().unwrap() =
                        Some(chrono_like_epoch_secs());
                }
            }
        }
    }

    /// 链路健康快照（**对外可见**，BUG-351）：`/api/config` 的 `tg_link` 字段。
    ///
    /// 「系统每 5 分钟重启一次 TG」此前在界面上完全不可见：`/api/config` 只有瞬时
    /// `tg_running`（重启窗口只有几百 ms），`tg_last_error` 又只记 spawn 失败。
    /// 没有这个字段，关于页就永远是两个绿点，与用户看到的「TG 莫名挂了」矛盾。
    pub fn tg_link_status(&self) -> serde_json::Value {
        let streak = self.tg_link_down_streak.load(Ordering::SeqCst);
        serde_json::json!({
            "link_down": streak > 0,
            "down_streak": streak,
            "confirms_required": TG_LINK_DOWN_CONFIRMS,
            "restarts": self.tg_link_restarts.load(Ordering::SeqCst),
            "last_restart_at": *self.tg_last_link_restart_at.read().unwrap(),
            "reason": self.tg_last_link_down_reason.read().unwrap().clone(),
        })
    }

    /// Telegram 链路是否健康（进程在跑时的**第二层**巡检，BUG-178）。
    ///
    /// 判据分三种，混淆它们就会误重启：
    ///   - `available=true` → 健康；
    ///   - 不可用但**没配凭证** → 也算健康（那是待用户去配置的**待办**，重启一百次也修不好，
    ///     重启只会让配置页刚填完就被顶掉）；
    ///   - 不可用且已配凭证 → 真断了，需要重启才能重连。
    /// HTTP 本身失败（进程在但已半死）同样按「要重启」处理。
    ///
    /// 返回 `Err(reason)` = 链路不可用且**值得重启**；`Ok(())` = 健康（含「没配凭证」
    /// 这种待办态 —— 重启一百次也修不好，还会把刚填完凭证的实例顶掉）。
    /// 原因随结果带出（BUG-351）：界面要能回答「为什么最近重启过」。
    async fn tg_link_probe(&self) -> Result<(), String> {
        let port = self.tg_port_state();
        let url = format!("http://127.0.0.1:{port}/api/tg/session");
        let resp = match self.http.get(&url).send().await {
            Ok(r) => r,
            // BUG-487：带出探测端口 —— 只有 `session probe failed: <e>` 时分不清
            // 是 orig-tg 没起、还是打到了别的服务/别的端口（端口顺延后最常见）。
            Err(e) => return Err(format!("session probe failed: {e} (port {port})")),
        };
        // 状态码要在 `text()`（消费 resp）之前取，否则拿不到。
        let status = resp.status();
        // 走 `text()` + `serde_json`：daemon 不依赖 reqwest 的 `json` feature。
        let Ok(body) = resp.text().await else {
            return Err(format!(
                "session probe failed: unreadable body (port {port}, HTTP {status})"
            ));
        };
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) else {
            // BUG-487：只报「unparsable body」无法判断根因。带出**端口 + HTTP 状态 +
            // 响应体片段** —— 典型病症是探测打到了 daemon 自己（返回 HTML/404），
            // 或服务半死返回非 JSON。用户原话：「针对错误如何调试仍然一头雾水」。
            let excerpt: String = body.chars().take(120).collect();
            return Err(format!(
                "session probe failed: unparsable body (port {port}, HTTP {status}, body: {excerpt:?})"
            ));
        };
        if tg_link_healthy_from(&v) {
            return Ok(());
        }
        Err(
            v.get("reason")
                .and_then(|x| x.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("telegram link unavailable")
                .to_string(),
        )
    }

    /// 终止 orig-tg 子进程并清空句柄（幂等）。
    ///
    /// 只能终止**本进程托管的**那个（`tg_child`）；对端口探测发现的外部实例无能为力，
    /// 调用方（`PUT /api/config/tg`）据此回 `tg_running=false` 时需注意这一前提。
    pub async fn tg_stop(&self) {
        let mut g = self.tg_child.lock().await;
        if let Some(c) = g.as_mut() {
            let _ = c.kill().await;
            // BUG-106：kill 之后**必须等它真正退出**，否则端口还没释放。
            //
            // 后续 `tg_start_on` 先探端口：`tg_port_has_listener(9877)` 若撞上这个
            // 「已 kill 但仍持端口」的将死进程，就会返回 true → **提前 return 且不拉起**
            // → `PUT /api/config/tg {enabled:true}` 回 `tg_running:true`，
            // 而进程列表里根本没有 orig-tg。实测该竞态让 TG 永久下线且无法通过开关恢复。
            //
            // `wait()` 同时回收僵尸进程句柄；超时不阻塞调用方（端口最终仍会释放）。
            let _ = tokio::time::timeout(TG_STOP_WAIT_TIMEOUT, c.wait()).await;
        }
        *g = None;
        // 主动关闭 = 用户意图，先前的失败原因不再相关（否则关掉再开还挂着旧错）。
        self.clear_tg_last_error();
        daemon_log("orig-tg stopped");
    }

    // ---- 注册表插件（.ohplug）通用进程管理 ----
    //
    // daemon 是每个注册表 service 插件进程的唯一主人（与 TG 同纪律）：
    // 启停/重启只经 `PUT/POST /api/plugins/:id/*`，前端只请求不 spawn。

    /// 注册表插件根目录：`<data>/plugins/<id>/`。与 routes.rs 的 reg_root 同源。
    pub fn plugins_root() -> PathBuf {
        tg_data_dir().join("plugins")
    }

    /// 插件数据目录：`<data>/plugins/<id>/data`（ORIG_PLUGIN_DATA_DIR 注入子进程）。
    pub fn plugin_data_dir(id: &str) -> PathBuf {
        Self::plugins_root().join(id).join("data")
    }

    /// 从 `service.base_url`（http://127.0.0.1:PORT）取端口；失败回 None。
    pub fn service_port(base_url: &str) -> Option<u16> {
        let rest = base_url.strip_prefix("http://")?;
        let authority = rest.split('/').next()?;
        let port = authority.rsplit_once(':')?.1;
        port.parse::<u16>().ok()
    }

    /// BUG-1218 P0：回环端口是否已有监听者。
    ///
    /// 用 connect 而不是 bind：前者判「服务已经在跑」（可能是外部实例/孤儿），
    /// 后者会把「端口被占」误判成可抢占。注册表插件只认回环地址，所以 socket
    /// 目标固定 127.0.0.1，不拿 manifest 里的 host 拼外部地址（防 SSRF）。
    fn registry_port_listening(port: u16) -> bool {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        TcpStream::connect_timeout(&addr, REGISTRY_PORT_PROBE_TIMEOUT).is_ok()
    }

    /// 解析 `manifest.entry`（形如 `node server.js`）为 (program, args)。
    /// 只用空白切分，不经 shell —— 避免把插件清单变成命令注入面。
    fn parse_entry(entry: &str) -> Option<(String, Vec<String>)> {
        let mut it = entry.trim().split_whitespace();
        let prog = it.next()?.to_string();
        if prog.is_empty() { return None; }
        Some((prog, it.map(|s| s.to_string()).collect()))
    }

    /// 把 `entry` 的 prog 解析成真正可执行的路径。
    ///
    /// Windows `CreateProcess` 对**无路径**的 exe 名只在系统 PATH 与 daemon.exe 同目录找，
    /// **不查 current_dir**。注册表插件的 exe 就在 `<data>/plugins/<id>/` 下
    /// （如 watermark-detect 的 `entry = "orig-watermark-detect.exe"`），直接 spawn
    /// 必然 `program not found`，用户双击 app 走自动拉起时插件永远起不来。
    /// 规则：prog 无路径分隔符（相对名）且插件目录下有同名文件 ⇒ 用绝对路径；
    /// 否则原样返回（`node server.js` 的 node 在 PATH，`./x` / `C:\x` 已有路径）。
    fn resolve_plugin_program(prog: &str, plugin_dir: &std::path::Path) -> String {
        let has_sep = prog.contains(std::path::MAIN_SEPARATOR)
            || prog.contains('/')
            || prog.contains('\\');
        if !has_sep {
            let candidate = plugin_dir.join(prog);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned()
            }
        }
        prog.to_string()
    }

    /// 拉起一个注册表 service 插件。已托管且仍存活则直接返回 Ok(true)。
    ///
    /// `id` / `entry` / `base_url` / `proxy_support` 由 handler 从注册表读后传入
    /// （注册表按需 open，不持有）。`proxy_support` 决定**是否注入出网代理**：
    /// `none` 的插件（ffmpeg/cdn-accel 之类本地能力）绝不注入，避免把「声明」
    /// 变成误配；`optional`/`required` 的插件按 daemon 统一策略解析有效值后注入
    /// `ORIG_PLUGIN_PROXY` + `ORIG_PLUGIN_PROXY_SOURCE`（BUG-907 / M11）。
    pub async fn registry_plugin_start(
        &self,
        id: &str,
        entry: &str,
        base_url: &str,
        proxy_support: crate::plugins::ProxySupport,
    ) -> std::io::Result<bool> {
        let mut children = self.plugin_children.lock().await;
        if let Some(c) = children.get_mut(id) {
            if c.try_wait()?.is_none() {
                return Ok(true); // 已在跑
            }
            children.remove(id); // 已退出，回收句柄后重拉
        }

        // BUG-1218 P0：孤儿进程/外部实例占端口时 daemon 内存里没有 Child，
        // 旧实现仍 spawn ⇒ EADDRINUSE 刷屏。端口已有监听者就认定服务在跑，
        // 不重复拉起；不尝试 kill 别人拥有的进程（单主人纪律）。
        if let Some(port) = Self::service_port(base_url) {
            if Self::registry_port_listening(port) {
                self.clear_registry_last_error(id);
                daemon_log(&format!(
                    "registry plugin {id} skipped: service port {port} already listening"
                ));
                return Ok(true);
            }
        }

        let (prog, args) = Self::parse_entry(entry)
            .ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    format!("invalid plugin entry: {entry}"),
                )
            })
            .map_err(|e| {
                self.set_registry_last_error(id, e.to_string());
                e
            })?;
        let plugin_dir = Self::plugins_root().join(id);
        let data_dir = Self::plugin_data_dir(id);
        std::fs::create_dir_all(&data_dir)?;

        // 无路径相对 exe（如 orig-watermark-detect.exe）在 Windows 上不会从
        // current_dir 找到，必须解析成插件目录下的绝对路径；node 等 PATH 命令原样。
        let raw_prog = prog.clone();
        let prog = Self::resolve_plugin_program(&prog, &plugin_dir);
        if prog != raw_prog {
            daemon_log(&format!(
                "registry plugin {id} program resolved: {raw_prog} -> {prog}"
            ));
        }
        let mut cmd = orig_core::proc::hidden_tokio_command(&prog);
        cmd.args(&args);
        cmd.current_dir(&plugin_dir);
        cmd.env("ORIG_PLUGIN_DATA_DIR", &data_dir);
        cmd.env("ORIG_PLUGIN_ID", id);
        // BUG-1385 G7：插件可读自己的通用配置（config.json），宿主零逐插件分支。
        cmd.env("ORIG_PLUGIN_DIR", &plugin_dir);
        if let Some(port) = Self::service_port(base_url) {
            cmd.env("ORIG_PLUGIN_PORT", port.to_string());
        }
        // BUG-907 / M11：代理值只在 daemon 侧持有，插件清单只有「支持度」声明。
        // 解析与生效回读共用 config 的同一组函数，禁止在这里另算一套（BUG-876 纪律）。
        // 读配置必须在短语句块内完成并释放 guard，避免 RwLockReadGuard 跨 await/持有到 spawn。
        if proxy_support != crate::plugins::ProxySupport::None {
            let (proxy, source) = {
                let cfg = self.cfg();
                (cfg.effective_plugin_url(id), cfg.effective_plugin_source(id))
            };
            if let Some(url) = proxy {
                cmd.env("ORIG_PLUGIN_PROXY", url);
                if let Some(src) = source {
                    cmd.env("ORIG_PLUGIN_PROXY_SOURCE", src);
                }
            }
            // 直连时**不注入**：让插件能区分「没配」与「配了但值为空」，
            // 也让验收能读子进程环境判红（F13）。
        }
        cmd.kill_on_drop(true);
        if let Some(f) = open_log_file(&format!("plugin-{id}.log")) {
            if let Ok(f2) = f.try_clone() {
                cmd.stdout(std::process::Stdio::from(f));
                cmd.stderr(std::process::Stdio::from(f2));
            } else {
                cmd.stdout(std::process::Stdio::from(f));
            }
        }
        let child = cmd.spawn().map_err(|e| {
            self.set_registry_last_error(id, format!("spawn failed: {e}"));
            e
        })?;
        children.insert(id.to_string(), child);
        self.clear_registry_last_error(id);
        daemon_log(&format!("registry plugin {id} started"));
        Ok(true)
    }

    /// 停止一个注册表插件进程（kill + wait + 移除句柄）。未托管 = no-op。
    pub async fn registry_plugin_stop(&self, id: &str) {
        let mut children = self.plugin_children.lock().await;
        if let Some(mut c) = children.remove(id) {
            let _ = c.kill().await;
            let _ = tokio::time::timeout(TG_STOP_WAIT_TIMEOUT, c.wait()).await;
            daemon_log(&format!("registry plugin {id} stopped"));
        }
    }

    /// 重启 = 停后按新清单拉起。
    pub async fn registry_plugin_restart(
        &self,
        id: &str,
        entry: &str,
        base_url: &str,
        proxy_support: crate::plugins::ProxySupport,
    ) -> std::io::Result<bool> {
        self.registry_plugin_stop(id).await;
        self.registry_plugin_start(id, entry, base_url, proxy_support).await
    }

    /// 安装即启用（M6/F6）：把一个刚装好的注册表 service 插件拉起并置 enabled=true。
    ///
    /// 为什么放在 state 而不是 handler：两条安装路径（本地 install / install-from-url）
    /// 和 daemon 启动恢复都要它，单一实现避免三处漂移。返回 `Ok(())` = 已启用并在跑；
    /// `Err(原因)` = 包已落盘但没起来（如 node 不在 PATH），原因必须直达用户响应，
    /// 不许把「装完是死条目」伪装成安装成功。
    ///
    /// library/binary 型没有 service 进程：只置 enabled，不 spawn（它们本就不跑子进程）。
    pub async fn activate_registry_plugin(&self, id: &str) -> Result<(), String> {
        let root = Self::plugins_root();
        let mut reg = crate::plugins::PluginRegistry::open(&root);
        let entry = reg
            .find(id)
            .cloned()
            .ok_or_else(|| format!("plugin not registered: {id}"))?;

        if entry.manifest.kind == "service" {
            let service = entry.manifest.service.as_ref().ok_or_else(|| {
                format!("plugin {id} declares kind=service but has no [service] block")
            })?;
            let cmd = entry.manifest.entry.clone().ok_or_else(|| {
                format!("plugin {id} declares kind=service but has no entry")
            })?;
            self.registry_plugin_start(
                id,
                &cmd,
                &service.base_url,
                entry.manifest.proxy_support,
            )
            .await
            .map_err(|e| format!("start {id}: {e}"))?;
        }
        reg.set_enabled(id, true)
            .map_err(|e| format!("persist plugin enabled: {}", e.message))?;
        daemon_log(&format!("registry plugin {id} activated"));
        Ok(())
    }

    /// daemon 启动恢复（M6/F8）：按注册表 enabled 重新拉起所有 service 插件。
    ///
    /// 核心服务可用性不受影响：单个插件恢复失败只记日志，不 panic、不阻断 listen。
    /// 已停用（enabled=false）的不拉起——那是用户显式意图。
    pub async fn restore_registry_plugins(&self) {
        let root = Self::plugins_root();
        let reg = crate::plugins::PluginRegistry::open(&root);
        if let Some(err) = reg.load_error() {
            daemon_log(&format!("registry load error, skip plugin restore: {err}"));
            return;
        }
        for entry in reg.entries() {
            if !entry.enabled || entry.manifest.kind != "service" {
                continue;
            }
            let Some(service) = entry.manifest.service.as_ref() else {
                daemon_log(&format!("registry plugin {} enabled but has no [service], skip", entry.manifest.id));
                continue;
            };
            let Some(cmd) = entry.manifest.entry.clone() else {
                daemon_log(&format!("registry plugin {} enabled but has no entry, skip", entry.manifest.id));
                continue;
            };
            match self
                .registry_plugin_start(
                    &entry.manifest.id,
                    &cmd,
                    &service.base_url,
                    entry.manifest.proxy_support,
                )
                .await
            {
                Ok(_) => daemon_log(&format!("registry plugin {} restored on daemon start", entry.manifest.id)),
                Err(e) => daemon_log(&format!("restore registry plugin {} failed: {e}", entry.manifest.id)),
            }
        }
    }

    /// BUG-1218 P0：注册表插件 watchdog（通用，不认插件 id）。
    ///
    /// 只做两件事：发现已托管子进程退出后回收句柄并重启；重启失败按 30s 冷却。
    /// 端口被占时 [`Self::registry_plugin_start`] 会直接返回 Ok(true) 且不 spawn，
    /// 所以孤儿占端口不会再刷 EADDRINUSE。
    pub async fn registry_plugin_watchdog(&self) {
        loop {
            tokio::time::sleep(REGISTRY_SUPERVISE_INTERVAL).await;
            let exited = {
                let mut children = self.plugin_children.lock().await;
                let mut gone = Vec::new();
                for (id, child) in children.iter_mut() {
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            daemon_log(&format!(
                                "registry plugin {id} exited ({status}); watchdog will restart"
                            ));
                            gone.push(id.clone());
                        }
                        Ok(None) => {}
                        Err(e) => {
                            daemon_log(&format!("registry plugin {id} try_wait failed: {e}"));
                            gone.push(id.clone());
                        }
                    }
                }
                for id in &gone {
                    children.remove(id);
                }
                gone
            };
            if exited.is_empty() {
                continue;
            }

            let reg = crate::plugins::PluginRegistry::open(&Self::plugins_root());
            for id in exited {
                let now = tokio::time::Instant::now();
                {
                    let mut last = self.registry_last_restart.lock().await;
                    if let Some(prev) = last.get(&id) {
                        if now.duration_since(*prev) < REGISTRY_RESTART_COOLDOWN {
                            continue;
                        }
                    }
                    last.insert(id.clone(), now);
                }
                let Some(entry) = reg.find(&id) else { continue };
                if !entry.enabled || entry.manifest.kind != "service" {
                    continue;
                }
                let (Some(service), Some(cmd)) =
                    (entry.manifest.service.as_ref(), entry.manifest.entry.as_ref())
                else {
                    continue;
                };
                self.set_registry_last_error(&id, "process exited; watchdog restart attempted");
                if let Err(e) = self
                    .registry_plugin_start(
                        &id,
                        cmd,
                        &service.base_url,
                        entry.manifest.proxy_support,
                    )
                    .await
                {
                    daemon_log(&format!("registry plugin {id} watchdog restart failed: {e}"));
                }
            }
        }
    }
}

/// 由 `/api/tg/session` 的响应判定链路是否健康（纯函数，便于单测）。
///
/// 三种情况必须分开，混淆就会误重启（BUG-178）：
///   - `available=true` → 健康；
///   - 不可用但**没配凭证** → 健康（待用户去配置的**待办**；重启一百次也修不好，
///     还会把刚填完凭证、正要走登录流程的实例顶掉）；
///   - 不可用且已配凭证 → 真断了，必须重启才可能重连。
/// 连续 down 轮数是否达到「真断了」的阈值（纯函数，便于单测；BUG-351）。
///
/// 判据是 `streak >= TG_LINK_DOWN_CONFIRMS`：**达到**阈值即确认（第 3 轮就重启），
/// 不是「超过」—— 冷却已经在限速，再拖一轮只会让真故障的自愈更晚。
fn link_down_confirmed(streak: u32) -> bool {
    streak >= TG_LINK_DOWN_CONFIRMS
}

/// 当前墙钟（epoch 秒）。
///
/// daemon 不引 chrono（构建面越小越好），一个 `SystemTime` 换算足够：这个值的唯一
/// 用途是给界面显示「最近一次重启是什么时候」（BUG-351）。
fn chrono_like_epoch_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn tg_link_healthy_from(v: &serde_json::Value) -> bool {
    if v.get("available").and_then(|x| x.as_bool()).unwrap_or(false) {
        return true;
    }
    let configured = v
        .get("api_configured")
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    !configured
}

/// 拉起 orig-tg 时要注入的三个可选环境变量。
///
/// 抽成纯结构（不碰子进程）是为了让 BUG-094 的回退分支可被单测覆盖：
/// 拉起子进程需要真实二进制，不该进测试。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TgLaunchEnv {
    /// `ORIG_TG_API_ID`。None = 不注入。
    pub api_id: Option<String>,
    /// `ORIG_TG_API_HASH`。None = 不注入。
    pub api_hash: Option<String>,
    /// `ORIG_TG_PROXY`。None = 不注入（直连）。
    pub proxy: Option<String>,
    /// `ORIG_TG_PROXY_SOURCE`：**代理值是从哪一份配置读来的**（BUG-920）。
    ///
    /// 为什么必须由 daemon 传：orig-tg 只收到一个 URL，它无法反推这个 URL 是
    /// `download-engine.toml [proxy]` 给的，还是壳侧 `tg/config.json` 给的。
    /// 而用户问的恰好是「我的下载到底走的哪份配置的代理」——两份配置并存时，
    /// 只报「有代理」等于没回答。None = 与 `proxy` 同为 None（直连）。
    pub proxy_source: Option<String>,
    /// BUG-1095：`api_id`/`api_hash` 的**来源**（`user` / `build` / `bundled` / `none`）。
    /// 与取值在同一个分支产生，禁止「值来自 A、标签写 B」。只用于出参展示，
    /// 绝不把完整 hash 带进响应。
    pub credential_source: Option<String>,
    /// BUG-1095：掩码（只留末几位），供设置页显示「当前用的是哪一把」，不回显密钥。
    pub api_id_mask: Option<String>,
    pub api_hash_mask: Option<String>,
    /// BUG-1095：用户凭据文件的修改时刻（RFC3339 UTC）；非 user 来源为 None。
    pub credential_updated_at: Option<String>,
}

/// `<数据目录>/tg/config.json` 里的可选凭据（桌面壳 `tg_save_config` 写出的那份）。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct TgFileCredentials {
    /// MTProto api_id（JSON 里可能是数字也可能是字符串，两种都收）。
    pub api_id: Option<String>,
    /// MTProto api_hash。
    pub api_hash: Option<String>,
    /// 出向代理 URL（如 `socks5://127.0.0.1:7897`）。
    pub proxy: Option<String>,
}

/// 取 JSON 标量为非空字符串：字符串与数字都收，其余类型/空串一律当缺失。
fn json_scalar_string(value: &serde_json::Value) -> Option<String> {
    let s = match value {
        serde_json::Value::String(s) => s.trim().to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        _ => return None,
    };
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// 尽力读取 `<data_dir>/tg/config.json` 的凭据。
///
/// **任何**失败（文件不存在 / 不可读 / JSON 非法 / 顶层不是对象 / 字段缺失）都返回
/// 全 `None`，绝不 panic —— 凭据缺失是可选插件的合法常态，不能因此让 daemon 起不来。
/// 敏感字段只在此函数内流转，不入日志、不入错误、不入响应。
pub fn load_tg_file_credentials(data_dir: &Path) -> TgFileCredentials {
    let path = data_dir.join("tg/config.json");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return TgFileCredentials::default();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return TgFileCredentials::default();
    };
    let Some(obj) = value.as_object() else {
        return TgFileCredentials::default();
    };
    TgFileCredentials {
        api_id: obj.get("api_id").and_then(json_scalar_string),
        api_hash: obj.get("api_hash").and_then(json_scalar_string),
        proxy: obj.get("proxy").and_then(json_scalar_string),
    }
}

/// 掩码：只露末 `keep` 位，前面固定四颗星 —— 不回传长度与完整值（BUG-1095）。
fn mask_tail(s: &str, keep: usize) -> String {
    let chars: Vec<char> = s.trim().chars().collect();
    if chars.len() <= keep {
        return "****".to_string();
    }
    let tail: String = chars[chars.len() - keep..].iter().collect();
    format!("****{tail}")
}

/// epoch 秒 → RFC3339 UTC（`updatedAt` 用；无 chrono 依赖，手算公历）。
fn rfc3339_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// 解析本次拉起 orig-tg 要注入的凭据与代理。
///
/// 凭据优先级（BUG-1095 用户裁定 A）：
///   用户 `<data_dir>/tg/config.json` 〉编译期 `option_env!(ORIG_TG_API_ID/HASH)` 〉
///   随包 `download-engine.toml [tg]` 〉未配置。
/// 内部版即使 TOML/编译期预置了密钥，用户仍能在 config.json 覆盖（旧实现反过来，
/// 正是「内部版想替换也替换不了」的结构性缺口）。
///
/// 代理优先级（BUG-935 第五次裁定：**顶层全局 ⇄ 独立互斥**）：
///   - `Global`：总开关开 ⇒ TG 与下载一起注入 `[proxy].url`；关 ⇒ 统一直连。
///     **禁止各通道单独配置**，`cfg.tg_proxy` 在全局模式下完全不参与取值；
///   - `Independent`：才按 TG 通道三档 —— `Direct` 不注入 / `Global` 注入
///     `[proxy].url` / `Custom` 注入 `[proxy].tg_url`。
///
/// `tg/config.json` 的 proxy 已退役（第四真源），此处绝不回落该文件。
///
/// 来源标签与取值在**同一个 match 分支**里产生（BUG-920）：分两处判会出现
/// 「值来自 A、标签写着 B」的错配，那比不报更坏；值为 None 时标签必须同为 None。
/// 纯函数（除了一次尽力而为的**凭据**读取），不产生副作用、不打印内容。
/// BUG-1095：凭据优先级解析的**纯函数**（build 值由调用方注入，便于单测覆盖编译期来源）。
///
/// 返回值里的 mask 只露末几位；`api_hash` 完整值绝不进这里之外的出参。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TgCredentialView {
    pub api_id: Option<String>,
    pub api_hash: Option<String>,
    pub source: &'static str,
    pub api_id_masked: Option<String>,
    pub api_hash_masked: Option<String>,
    pub updated_at: Option<String>,
}

pub(crate) fn resolve_tg_credential_priority(
    file: &TgFileCredentials,
    build_id: Option<String>,
    build_hash: Option<String>,
    cfg: &Config,
    data_dir: &Path,
) -> TgCredentialView {
    let non_empty = |v: &Option<String>| -> Option<String> {
        v.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    // 取值与来源标签在同一分支产生（BUG-920 同纪律）：分两处判必然漂移。
    let (api_id, from_id) = if let Some(v) = non_empty(&file.api_id) {
        (Some(v), "user")
    } else if let Some(v) = build_id {
        (Some(v), "build")
    } else if let Some(v) = non_empty(&cfg.tg_api_id) {
        (Some(v), "bundled")
    } else {
        (None, "none")
    };
    let (api_hash, from_hash) = if let Some(v) = non_empty(&file.api_hash) {
        (Some(v), "user")
    } else if let Some(v) = build_hash {
        (Some(v), "build")
    } else if let Some(v) = non_empty(&cfg.tg_api_hash) {
        (Some(v), "bundled")
    } else {
        (None, "none")
    };
    // 单一来源标签 = 两者中优先级更高者；混源（user id + build hash）按 user 报，
    // 因为它确实是「用户已覆盖」的状态。
    let rank = |s: &str| match s {
        "user" => 3,
        "build" => 2,
        "bundled" => 1,
        _ => 0,
    };
    let source = if rank(from_id) >= rank(from_hash) { from_id } else { from_hash };
    let (api_id_masked, api_hash_masked, updated_at) = if source == "none" {
        (None, None, None)
    } else {
        (
            api_id.as_deref().map(|s| mask_tail(s, 3)),
            api_hash.as_deref().map(|s| mask_tail(s, 4)),
            if source == "user" {
                std::fs::metadata(data_dir.join("tg/config.json"))
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| rfc3339_utc(d.as_secs()))
            } else {
                None
            },
        )
    };
    TgCredentialView { api_id, api_hash, source, api_id_masked, api_hash_masked, updated_at }
}

pub fn resolve_tg_env(cfg: &Config, data_dir: &Path) -> TgLaunchEnv {
    let file = load_tg_file_credentials(data_dir);
    let non_empty = |v: &Option<String>| -> Option<String> {
        v.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    // 编译期注入（内部版 CI）：option_env! 在构建期展开，公开版为 None。
    // BUG-1095：rerun-if-env-changed 已在 build.rs 声明，改 env 必重编。
    let cred = resolve_tg_credential_priority(
        &file,
        option_env!("ORIG_TG_API_ID").map(str::to_string),
        option_env!("ORIG_TG_API_HASH").map(str::to_string),
        cfg,
        data_dir,
    );
    let (proxy, proxy_source): (Option<String>, Option<&'static str>) = match cfg.proxy_strategy {
        ProxyStrategy::Global => {
            if cfg.global_enabled {
                match non_empty(&cfg.proxy_url) {
                    Some(u) => (Some(u), Some("download-engine.toml [proxy].url")),
                    None => (None, None),
                }
            } else {
                (None, None)
            }
        }
        ProxyStrategy::Independent => match cfg.tg_proxy.mode {
            ProxyChannelMode::Direct => (None, None),
            ProxyChannelMode::Global => match non_empty(&cfg.proxy_url) {
                Some(u) => (Some(u), Some("download-engine.toml [proxy].url")),
                None => (None, None),
            },
            ProxyChannelMode::Custom => match non_empty(&cfg.tg_proxy.url) {
                Some(u) => (Some(u), Some("download-engine.toml [proxy].tg_url")),
                None => (None, None),
            },
        },
    };
    TgLaunchEnv {
        api_id: cred.api_id,
        api_hash: cred.api_hash,
        proxy,
        proxy_source: proxy_source.map(str::to_string),
        // 未配置时不造来源标签（与 `TgLaunchEnv::default()` 同语义；前端缺省即 none）。
        credential_source: (cred.source != "none").then(|| cred.source.to_string()),
        api_id_mask: cred.api_id_masked,
        api_hash_mask: cred.api_hash_masked,
        credential_updated_at: cred.updated_at,
    }
}

/// 定位稳定数据目录：桌面壳的真实数据在 `%APPDATA%\com.origadmin.orighub`（Tauri `app_data_dir()`），
/// 引擎旧默认回落 `%LOCALAPPDATA%\OrigHub` 只是个**空壳库**（store.db ~0.5MB，无真实条目）。
/// 若默认回落到空壳库，会出现「布局渲染正常、媒体库数据为空/异常」——正是用户报告的
/// 「静态布局通过、实际没有修复」。故未设 `ORIG_TG_DATA` 时**优先选真正含库数据**的目录，
/// 保证任何启动路径（桌面壳 / 调试 / 直接跑二进制）都落到同一份真实数据，落实「调试=生产同源」。
pub fn tg_data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("ORIG_TG_DATA") {
        if !d.is_empty() {
            // BUG-336：原样 `PathBuf::from(d)` 会把用户给的 `D:/Verify/TG` 带进来，
            // 之后 `log_dir().join("logs")` 就拼出 `D:/Verify/TG\logs`（同一串里两种
            // 分隔符）。在**唯一入口**归一，全进程下游都只有一种形态。
            return orig_core::paths::normalize_dir_path(Path::new(d.trim()));
        }
    }
    if cfg!(windows) {
        // 候选目录：桌面壳真实目录优先于旧默认空壳库；最终选**含库数据**的那个。
        let candidates: Vec<PathBuf> = vec![
            std::env::var("APPDATA").ok().map(|a| PathBuf::from(a).join("com.origadmin.orighub")),
            std::env::var("LOCALAPPDATA").ok().map(|l| PathBuf::from(l).join("OrigHub")),
        ]
        .into_iter()
        .flatten()
        .collect();
        for c in &candidates {
            if c.join("tg").join("store.db").exists() {
                return c.clone();
            }
        }
        // 都没有真实数据：保持旧默认（首次冷启动在此建库，行为不变）
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.is_empty() {
                return PathBuf::from(local).join("OrigHub");
            }
        }
    } else if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("orighub");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            return PathBuf::from(home).join(".local/share/orighub");
        }
    }
    if let Ok(prof) = std::env::var("USERPROFILE") {
        if !prof.is_empty() {
            return PathBuf::from(prof).join(".local/share/orighub");
        }
    }
    // 兜底：相对路径也能用，但上游 daemon 侧一般已有稳定目录。
    PathBuf::from(".orighub")
}

/// 调试日志根目录（**单一路径真源**，BUG-243）：`<数据目录>/logs`。
///
/// 与 `tg_data_dir()` 同源 ⇒ 调试/生产/壳三方看到的是同一个目录，用户按
/// 设置-关于里给出的路径就能直接翻到日志，不需要问「日志在哪」。
///
/// 可被 `ORIG_LOG_DIR` 覆盖：dev 与 release 共用数据根时，若日志也同目录，
/// 两边的 `orig-tg.log` 会交错追加 —— 文件不会损坏（追加写），但排障时无法分辨
/// 某一行是谁写的，会把 release 的失败读成 dev 的、或反之。
pub fn log_dir() -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_LOG_DIR") {
        let p = p.trim();
        if !p.is_empty() {
            // BUG-336：同上，覆盖值也必须归一（否则 `ORIG_LOG_DIR=D:/x` 会把混用
            // 分隔符一路带到「关于」页的日志路径串）。
            return orig_core::paths::normalize_dir_path(Path::new(p));
        }
    }
    tg_data_dir().join("logs")
}

/// MTProto 会话文件路径（默认 `<数据目录>/tg/session.session`）。
///
/// **可被 `ORIG_TG_SESSION` 覆盖，且外部值优先。** 覆盖能力是「共用媒体库、
/// 互不影响」的硬前提：会话文件没有文件锁，两个 orig-tg 同时写入会损坏它；
/// 即便不损坏，同一 auth key 双连接也会被 Telegram 服务端互踢。因此 dev 栈必须
/// 用独立的会话文件（独立登录一次），不能与 release 共用。
///
/// 注意方向：这里是**读**外部 env 再**写**给子进程。此前是无条件覆盖，等于把
/// 外部配置静默丢弃 —— 那种实现下「设了 env 也不生效」，排查时极易误判成
/// 「env 没传进去」。
fn tg_session_path(data_dir: &Path) -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_TG_SESSION") {
        let p = p.trim();
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    data_dir.join("tg/session.session")
}

/// 注入给 orig-tg 的库路径（默认 `<数据目录>/media/media_library.db`）。
///
/// BUG-807 批次 2 / D2-C：D2-B 把媒体主数据迁进 daemon 自有库并把旧库媒体行清零，
/// 但 `/api/tg/cache/tasks` 的注册面、缓存任务消费者与 `AppState.store` 仍留在
/// `<data>/tg/store.db`。同一次「筛选入库」读 daemon 新库、写 orig-tg 旧库 ⇒
/// `series_filing_key(1021)` 查不到行 ⇒ 404 `series 1021 not found`。
/// 分项判据（旧库清零 / 新库 4459 行）全绿而组合功能不可用，正是
/// `docs/standards/dev.md §8` 第 5 条禁止的「归属与注册权不同迁」假绿。
///
/// 因此默认值必须与 `orig_media::own_store::db_file()` 指向**同一个库文件**：
/// daemon 与 orig-tg 各自持有连接（WAL + busy_timeout 已在 `Store::open` 设置），
/// 入库任务写的 `media_item` / `media_blob` 与媒体库读的 `media_series` 才能真正同库。
/// `ORIG_TG_DB` 显式覆盖保留给隔离验收实例（它们刻意不碰 daemon 自有库）。
///
/// 门禁：`python scripts/check_single_media_store.py`（静态 + 实测 + `--teeth` 验牙）。
fn tg_db_path(data_dir: &Path) -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_TG_DB") {
        let p = p.trim();
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    data_dir.join("media/media_library.db")
}

/// 单个日志文件的滚动上限（8 MiB，只留一代 `.1`）。
///
/// 为什么不无限追加：诊断价值集中在**最近一段**，而无限增长会持续吃用户磁盘 ——
/// 与「日志不得影响整体下载/播放」这条硬约束相悖。
const LOG_FILE_CAP_BYTES: u64 = 8 * 1024 * 1024;

/// 以追加方式打开 `logs/<name>`；超过上限先把现有文件滚成 `<name>.1`（只留一代）。
///
/// 打开失败一律返回 `None`：**日志永远不能让主流程失败**（磁盘满、目录只读都不能
/// 阻断下载/播放）。调用方把 `None` 当作「这次没记上」即可，不向上传播错误。
pub(crate) fn open_log_file(name: &str) -> Option<std::fs::File> {
    let dir = log_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    let path = dir.join(name);
    if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) > LOG_FILE_CAP_BYTES {
        let rolled = dir.join(format!("{name}.1"));
        let _ = std::fs::remove_file(&rolled);
        let _ = std::fs::rename(&path, &rolled);
    }
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .ok()
}

/// BUG-1311：为本轮子进程 attempt 打开独立的 stderr 诊断文件（截断写）。
///
/// 日志打不开不能阻断服务启动，调用方拿到 `None` 后会把 stderr 指向空设备，
/// 并在失败消息里如实写 `stderr=<unavailable>`。
fn open_tg_stderr_diag() -> Option<std::fs::File> {
    let dir = log_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(dir.join(TG_STDERR_DIAG_FILE))
        .ok()
}

/// BUG-1311：读取最近一次 attempt 的 stderr 尾部，优先返回 `[fatal]` 行。
///
/// 有界读取（16 KiB）防止异常子进程把 `lastError` 撑爆；空 stderr 是**一等状态**，
/// 必须显式写 `<empty>`，不能省略字段让人误以为「没错误发生」。
fn read_tg_stderr_tail() -> String {
    let bytes = match std::fs::read(log_dir().join(TG_STDERR_DIAG_FILE)) {
        Ok(v) => v,
        Err(_) => return "<unavailable>".to_string(),
    };
    if bytes.is_empty() {
        return "<empty>".to_string();
    }
    let start = bytes.len().saturating_sub(TG_STDERR_TAIL_BYTES);
    let text = String::from_utf8_lossy(&bytes[start..]);
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.is_empty() {
        return "<empty>".to_string();
    }
    let picked = lines
        .iter()
        .rev()
        .find(|l| l.contains("[fatal]"))
        .copied()
        .map(|l| l.to_string())
        .unwrap_or_else(|| {
            lines
                .iter()
                .rev()
                .take(3)
                .copied()
                .collect::<Vec<_>>()
                .join(" | ")
        });
    let mut out: String = picked.chars().take(800).collect();
    // 凭据永不进 lastError：即使第三方库把 env 原样打到 stderr 也要遮掉。
    for marker in ["ORIG_TG_API_ID=", "ORIG_TG_API_HASH=", "ORIG_TG_PROXY="] {
        if let Some(at) = out.find(marker) {
            let rest = &out[at + marker.len()..];
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            out.replace_range(at + marker.len()..at + marker.len() + end, "<redacted>");
        }
    }
    if out.trim().is_empty() { "<empty>".to_string() } else { out }
}

/// 守护进程自身生命周期日志（追加到 `logs/orig-daemon.log`）。
///
/// daemon 是 `windows_subsystem`，无控制台，所有「启动 / 子进程重启 / 停止 / 重部署」
/// 提示必须落文件才能被用户或 AI 读到 —— 对应「启动内容要有明确提示」「服务提示被杀」。
/// 失败（磁盘满等）静默返回，**绝不影响主流程**。
pub(crate) fn daemon_log(msg: &str) {
    if let Some(mut f) = open_log_file("orig-daemon.log") {
        let _ = f.write_all(format!("[orig-daemon] {msg}\n").as_bytes());
    }
}

/// 重部署握手信号（与 `scripts/dev_services.py` 约定同一临时目录）。
///
/// 协议（全由 AI 经 dev_services 触发，**非自治**）：
///   - `orighub-redeploy-request`  AI 写 → daemon 停 orig-tg、写 `…-stopped`（可安全构建）、进入 hold；
///   - `orighub-redeploy-built`    AI 写（构建后）→ daemon 重启 orig-tg（拾取新二进制）、写 `…-done`、退出 hold；
///   - hold 期间 daemon **抑制**对 orig-tg 的自愈，避免与 cargo build 抢进程（exe 被锁会 os error 5）。
///
/// daemon 自身（不是子进程）的二进制更新仍需「杀 daemon → 重建 → 用户重启」，
/// 对应「启动服务→开发 kill→服务提示被杀→用户再启动」。
const REDEPLOY_REQ: &str = "orighub-redeploy-request";
const REDEPLOY_BUILT: &str = "orighub-redeploy-built";
const REDEPLOY_STOPPED: &str = "orighub-redeploy-stopped";
const REDEPLOY_DONE: &str = "orighub-redeploy-done";

fn redeploy_signal_path(name: &str) -> PathBuf {
    std::env::temp_dir().join(name)
}
fn redeploy_signal_exists(name: &str) -> bool {
    redeploy_signal_path(name).exists()
}
fn write_redeploy_signal(name: &str) {
    let _ = std::fs::write(redeploy_signal_path(name), b"");
}
fn remove_redeploy_signal(name: &str) {
    let _ = std::fs::remove_file(redeploy_signal_path(name));
}

/// 启动时清理遗留的重部署握手信号，避免上次 AI 崩溃留下的 `request` 让新 daemon 一开机就停 tg。
pub(crate) fn clear_stale_redeploy_signals() {
    for n in [REDEPLOY_REQ, REDEPLOY_BUILT, REDEPLOY_STOPPED, REDEPLOY_DONE] {
        remove_redeploy_signal(n);
    }
}

/// 把 Unix 秒格式化为 `YYYY-MM-DDTHH:MM:SSZ`（UTC）。
///
/// 不引日期库：本 crate 只需一个诊断时间戳，`civil_from_days`（Howard Hinnant
/// 的日历算法）十几行就够，不值得为日志加一个 chrono 依赖。
pub(crate) fn fmt_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mth = if mp < 10 { mp + 3 } else { mp - 9 };
    if mth <= 2 {
        y += 1;
    }
    format!("{y:04}-{mth:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

/// 当前 Unix 秒（本地小工具，避免与 `routes::now_secs` 形成跨模块耦合）。
fn epoch_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 记录一条**核心错误**到 `logs/errors.log`（append-only，超限滚动一代）。
///
/// 「核心错误」= 用户可感知且事后需要排查的失败（服务拉不起来、链路断、端点拒绝），
/// **不是逐请求流水** —— 逐请求写盘会把日志变成 IO 热点，违背「不影响下载/播放性能」。
/// 因此本函数只在失败路径上被调用（当前唯一入口是 `set_tg_last_error`）。
pub(crate) fn append_error_log(msg: &str) {
    use std::io::Write;
    if let Some(mut f) = open_log_file("errors.log") {
        let _ = writeln!(f, "{} {}", fmt_utc(epoch_secs()), msg);
    }
}

/// 定位 orig-tg 可执行文件：`ORIG_TG_PATH` 优先，其次当前 exe 同目录，最后回退裸名。
pub fn tg_binary_path() -> PathBuf {
    if let Ok(p) = std::env::var("ORIG_TG_PATH") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let name = if cfg!(windows) { "orig-tg.exe" } else { "orig-tg" };
            return dir.join(name);
        }
    }
    PathBuf::from("orig-tg")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-1316：预检专用客户端必须与 4s 短客户端分离，长超时>=60s。
    /// 装回共用 4s 客户端（或把 probe 超时调回 4s）必红。
    #[test]
    fn probe_http_has_long_timeout_bug1316() {
        assert_eq!(SHORT_HTTP_TIMEOUT_SECS, 4, "short calls must stay fast-fail");
        assert!(
            PROBE_HTTP_TIMEOUT_SECS >= 60,
            "probe timeout {PROBE_HTTP_TIMEOUT_SECS}s too short for 5-range sampling"
        );
        assert_ne!(
            SHORT_HTTP_TIMEOUT_SECS, PROBE_HTTP_TIMEOUT_SECS,
            "probe must not reuse the short client's timeout"
        );
        // AppState 必须同时持有两个独立客户端字段（删任一必红）。
        let st = test_state();
        let _short: &reqwest::Client = &st.http;
        let _probe: &reqwest::Client = &st.probe_http;
    }

    /// 构造一份最小 AppState（无托管子进程、默认配置）。
    fn test_state() -> AppState {
        let (tx, _rx) = tokio::sync::broadcast::channel(8);
        AppState::new(0, Registry::new(), tx, Config::default(), None)
    }

    /// 借内核分配一个**当前空闲**的端口号（bind 后立刻释放）。
    async fn free_port() -> u16 {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        l.local_addr().unwrap().port()
    }

    #[test]
    fn registry_service_port_parses_loopback_base_url() {
        assert_eq!(AppState::service_port("http://127.0.0.1:19831"), Some(19831));
        assert_eq!(AppState::service_port("http://127.0.0.1:19831/api"), Some(19831));
        assert_eq!(AppState::service_port("https://127.0.0.1:19831"), None);
    }

    #[test]
    fn registry_port_listening_detects_live_listener() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(
            AppState::registry_port_listening(port),
            "live loopback listener must be detected before spawn"
        );
    }

    /// entry program 解析：无路径相对 exe 且插件目录有同名文件 ⇒ 绝对路径；
    /// 已有路径分隔符（./x、C:\x）或 PATH 命令（node，目录无同名）⇒ 原样返回。
    /// 反向：把解析换成恒等函数 / 去掉 is_file 判定必红（P4）。
    #[test]
    fn resolve_plugin_program_relative_exe() {
        let root = std::env::temp_dir().join(format!(
            "orig-hub-entry-resolve-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let plugin_dir = root.join("watermark-detect");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&plugin_dir).unwrap();
        let exe = plugin_dir.join("orig-watermark-detect.exe");
        std::fs::write(&exe, b"stub").unwrap();

        // 1) 无路径相对名 + 插件目录有同名文件 ⇒ 插件目录下绝对路径。
        let resolved =
            AppState::resolve_plugin_program("orig-watermark-detect.exe", &plugin_dir);
        assert_eq!(
            std::path::Path::new(&resolved),
            exe.as_path(),
            "bare exe must resolve to plugin dir absolute path"
        );

        // 2) 已有路径分隔符 ⇒ 原样返回，不误伤 ./x / C:\x。
        let with_sep = "C:\\tools\\orig-watermark-detect.exe";
        assert_eq!(
            AppState::resolve_plugin_program(with_sep, &plugin_dir),
            with_sep,
            "program with separator must be returned verbatim"
        );

        // 3) PATH 命令且插件目录无同名文件 ⇒ 原样返回（node 在 PATH）。
        assert_eq!(
            AppState::resolve_plugin_program("node", &plugin_dir),
            "node",
            "PATH command without local file must be returned verbatim"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn registry_last_error_roundtrip() {
        let st = test_state();
        assert_eq!(st.registry_last_error("tg-ref"), None);
        st.set_registry_last_error("tg-ref", "spawn failed: x");
        let err = st.registry_last_error("tg-ref").unwrap();
        assert!(err.contains("tg-ref") && err.contains("spawn failed"));
        st.clear_registry_last_error("tg-ref");
        assert_eq!(st.registry_last_error("tg-ref"), None);
    }

    #[test]
    fn tg_data_dir_is_absolute_and_creatable() {
        // 注入可控的稳定目录，避免读写真实用户目录。
        let probe = std::env::temp_dir().join(format!("orighub-test-{}", std::process::id()));
        std::env::set_var("ORIG_TG_DATA", &probe);

        let dir = tg_data_dir();
        // 校验返回绝对路径且命中所注入的目录。
        assert!(dir.is_absolute(), "tg_data_dir() must be absolute");

        // 父目录可创建。
        let child = dir.join("tg/session.session");
        let parent = child.parent().unwrap();
        std::fs::create_dir_all(parent).unwrap();
        assert!(parent.is_dir(), "parent dir must be creatable");

        let _ = std::fs::remove_dir_all(&probe);
        std::env::remove_var("ORIG_TG_DATA");
    }

    /// 默认（无 `ORIG_TG_DATA`）必须落到**真正含库数据**的目录，
    /// 而不是盲目回落到空壳 `%LOCALAPPDATA%\OrigHub`。这是「静态布局通过、实际没修复」
    /// 的根因修复的回归护栏：引擎旧默认回落到空壳库，媒体库布局渲染正常但数据为空/异常。
    #[test]
    #[cfg(windows)]
    fn tg_data_dir_prefers_dir_with_data() {
        let base = std::env::temp_dir().join(format!("orighub-pref-{}-{}", std::process::id(), "x"));
        let real = base.join("appdata").join("com.origadmin.orighub");
        let legacy = base.join("local").join("OrigHub");
        std::fs::create_dir_all(real.join("tg")).unwrap();
        std::fs::create_dir_all(legacy.join("tg")).unwrap();
        // 仅 real 含 store.db → 应被优先选中，legacy 即使存在也不该被选中
        std::fs::write(real.join("tg").join("store.db"), b"x").unwrap();

        let prev_orig = std::env::var("ORIG_TG_DATA").ok();
        let prev_app = std::env::var("APPDATA").ok();
        let prev_local = std::env::var("LOCALAPPDATA").ok();
        std::env::remove_var("ORIG_TG_DATA");
        std::env::set_var("APPDATA", base.join("appdata"));
        std::env::set_var("LOCALAPPDATA", base.join("local"));

        let dir = tg_data_dir();

        if let Some(v) = prev_orig {
            std::env::set_var("ORIG_TG_DATA", v);
        } else {
            std::env::remove_var("ORIG_TG_DATA");
        }
        if let Some(v) = prev_app {
            std::env::set_var("APPDATA", v);
        } else {
            std::env::remove_var("APPDATA");
        }
        if let Some(v) = prev_local {
            std::env::set_var("LOCALAPPDATA", v);
        } else {
            std::env::remove_var("LOCALAPPDATA");
        }

        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(
            dir, real,
            "default resolution must prefer the dir that holds store.db, not the empty legacy dir"
        );
    }

    #[tokio::test]
    async fn port_probe_detects_listener() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(
            tg_port_has_listener(port).await,
            "端口上有监听者时应探测为真"
        );
    }

    #[tokio::test]
    async fn port_probe_reports_false_when_idle() {
        let port = free_port().await; // 已释放，无人监听
        assert!(
            !tg_port_has_listener(port).await,
            "空闲端口不应被判为有监听者（否则会误判成 TG 已启动）"
        );
    }

    /// BUG-178：选端口必须**真能绑**，不能只看「有没有人监听」。
    ///
    /// 有牙：把起点端口占住，若实现直接返回起点（旧行为），返回值就是被占端口 → FAIL。
    #[tokio::test]
    async fn select_bindable_port_skips_occupied_port() {
        let taken = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = taken.local_addr().unwrap().port();

        let picked = select_bindable_port(port).await.expect("应当能找到可绑定端口");
        assert_ne!(
            picked, port,
            "起点端口被占用时必须顺延（修前恒返回起点 → 子进程 bind 失败）"
        );
        assert!(
            port_bindable(picked).await,
            "选出的端口必须真的可绑定：{picked}"
        );
    }

    /// BUG-487：daemon 顺延端口**不得**落到 orig-tg 的保留位上。
    ///
    /// 有牙：起点被占 ⇒ 旧行为是「起点+1」；本用例把保留位设成起点+1，若实现不跳过
    /// 保留位，`picked` 就会等于 `reserved` ⇒ FAIL。这正是 2026-10-28 的事故形态
    /// （第二个 daemon 抢走 19787 ⇒ orig-tg 永不 spawn ⇒ `/api/media/*` 全 404）。
    #[tokio::test]
    async fn select_daemon_port_skips_reserved_tg_port() {
        let taken = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let start = taken.local_addr().unwrap().port();
        if start >= 65530 {
            return; // 贴着端口上界，无法构造「起点+1 是保留位」的场景
        }
        let reserved = start + 1;

        let picked = select_daemon_port_avoiding(start, reserved)
            .await
            .expect("应当能找到可绑定端口");
        assert_ne!(picked, start, "起点被占用时必须顺延");
        assert_ne!(
            picked, reserved,
            "顺延不得占用 orig-tg 的保留端口（否则 tg 永远起不来、媒体端点全 404）"
        );
        assert!(
            port_bindable(picked).await,
            "选出的端口必须真的可绑定：{picked}"
        );
    }

    /// BUG-178：拉起前重选端口要落地到 state（`/api/config` 的 `tg_port` 读它）。
    ///
    /// 有牙：起点被占时若 `tg_reselect_port` 不换端口，`tg_port_state()` 仍是被占端口。
    #[tokio::test]
    async fn reselect_port_moves_off_unbindable_start() {
        let taken = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = taken.local_addr().unwrap().port();
        // 起点从被占端口开始（`tg_port()` 读该 env）。
        std::env::set_var("ORIG_TG_PORT", port.to_string());

        let st = test_state();
        assert_eq!(st.tg_port_state(), port, "前置条件：初始端口取 env 起点");
        let picked = st.tg_reselect_port().await;
        assert_ne!(picked, port, "起点不可绑定时必须顺延");
        assert_eq!(st.tg_port_state(), picked, "选定结果必须落进 state（真源）");

        std::env::remove_var("ORIG_TG_PORT");
    }

    /// BUG-178：链路巡检的判据必须把「没配凭证」与「真断了」分开。
    ///
    /// 有牙：若实现只看 `available`，第一种（未配置）也会被判成不健康 → 用户每 5 分钟
    /// 被重启一次，配置页刚填的凭证永远走不完登录。
    #[test]
    fn link_health_distinguishes_missing_credentials_from_real_outage() {
        let unconfigured = serde_json::json!({"available": false, "api_configured": false});
        assert!(
            tg_link_healthy_from(&unconfigured),
            "未配置凭证是待办不是故障：不该触发自动重启"
        );
        let down = serde_json::json!({"available": false, "api_configured": true});
        assert!(
            !tg_link_healthy_from(&down),
            "已配凭证却连不上 = 真故障，必须重启才可能恢复"
        );
        let ok = serde_json::json!({"available": true, "api_configured": true});
        assert!(tg_link_healthy_from(&ok), "可用时不该重启");
    }

    /// BUG-351：链路 down 必须**连续确认**才重启 —— 一次瞬时 false 就杀进程是
    /// 最重的处置（会话重建 + 缓存队列 re-queue + 用户可见中断）。
    ///
    /// 有牙：若判据退回「一次 down 即重启」（`streak >= 1`），第 1/2 轮的断言立刻转红，
    /// 正是真机 477 次重启风暴的成因。
    #[test]
    fn link_down_requires_consecutive_confirmations() {
        assert!(
            !link_down_confirmed(0),
            "健康（streak=0）不该重启"
        );
        assert!(
            !link_down_confirmed(1),
            "第 1 轮 down 只可能是抖动：不该重启（BUG-351 的根因）"
        );
        assert!(
            !link_down_confirmed(TG_LINK_DOWN_CONFIRMS - 1),
            "未达阈值前一律继续确认"
        );
        assert!(
            link_down_confirmed(TG_LINK_DOWN_CONFIRMS),
            "达到阈值（持续约 45s 不可用）= 真断了，必须自愈"
        );
        assert!(link_down_confirmed(TG_LINK_DOWN_CONFIRMS + 5), "超过阈值同样确认");
    }

    /// BUG-351：链路重启必须**对外可见** —— 界面此前只有瞬时 `tg_running`，
    /// 于是「系统每 5 分钟重启一次」在关于页完全看不到。
    #[test]
    fn link_status_exposes_restart_history() {
        let st = test_state();
        let fresh = st.tg_link_status();
        assert_eq!(fresh["restarts"], 0, "刚启动：零重启");
        assert_eq!(fresh["link_down"], false, "刚启动：未判不可用");
        assert_eq!(
            fresh["confirms_required"], TG_LINK_DOWN_CONFIRMS,
            "阈值必须随状态下发，界面才能解释「为什么还没重启」"
        );

        // 模拟巡检：连续 2 轮 down（未达阈值）→ link_down=true 但仍未重启。
        st.tg_link_down_streak.store(2, Ordering::SeqCst);
        *st.tg_last_link_down_reason.write().unwrap() = Some("telegram link unavailable".into());
        let mid = st.tg_link_status();
        assert_eq!(mid["link_down"], true, "down 必须如实下发（不是等重启了才说）");
        assert_eq!(mid["down_streak"], 2);
        assert_eq!(mid["restarts"], 0, "未达阈值 ⇒ 还没重启过");

        // 处置完成：计一次重启 + 记墙钟 + 重新从 0 累积。
        st.tg_link_down_streak.store(0, Ordering::SeqCst);
        st.tg_link_restarts.fetch_add(1, Ordering::SeqCst);
        *st.tg_last_link_restart_at.write().unwrap() = Some(chrono_like_epoch_secs());
        let after = st.tg_link_status();
        assert_eq!(after["restarts"], 1, "重启次数必须累计并下发");
        assert!(after["last_restart_at"].as_i64().unwrap_or(0) > 0, "最近重启时间必须下发");
        assert_eq!(after["link_down"], false, "重启后重新累积 ⇒ 不再报 down");
    }

    /// BUG-091 的实测矛盾态：9877 确实在跑（外部/遗留实例），但本进程没有子进程句柄，
    /// `/api/config` 于是回 `tg_running=false` —— 用户点「启动 TG」会 spawn 出第二个。
    #[tokio::test]
    async fn start_skips_spawn_when_port_occupied_without_child_handle() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let st = test_state();
        assert!(
            st.tg_child.lock().await.is_none(),
            "前置条件：没有托管子进程句柄"
        );

        // 端口被占用 → 应判为「已在运行」……
        assert!(
            st.tg_is_running_on(port).await,
            "端口有监听者时必须判为运行中（修前只查句柄 → false）"
        );

        // ……且不得 spawn 第二个进程。
        assert_eq!(
            st.tg_start_on(port).await.unwrap(),
            true,
            "端口已占用时 tg_start 应返回 true 而不报错"
        );
        assert!(
            st.tg_child.lock().await.is_none(),
            "端口已占用时绝不能再 spawn 子进程（双进程 / bind 失败的根因）"
        );
    }

    /// BUG-094：造一个临时数据目录 + `tg/config.json`（假凭据），断言解析结果被采纳。
    #[test]
    fn tg_credentials_fall_back_to_config_json() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-tgcred-{}", std::process::id()));
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();
        std::fs::write(
            tg.join("config.json"),
            r#"{"api_id":123456,"api_hash":"deadbeef","proxy":"socks5://127.0.0.1:7897"}"#,
        )
        .unwrap();

        // `download-engine.toml` 无 [tg] 段（Config::default() 即该形态）。
        let env = resolve_tg_env(&Config::default(), &dir);
        assert_eq!(env.api_id.as_deref(), Some("123456"), "api_id 应从 config.json 回退取得");
        assert_eq!(env.api_hash.as_deref(), Some("deadbeef"), "api_hash 应从 config.json 回退取得");
        // BUG-935：`tg/config.json` 的 **proxy** 已退役 —— 它是第四份真源，且让
        // 「下载直连、TG 走代理」无法表达。**凭据**仍可回退，**代理**不再回退。
        assert_eq!(
            env.proxy.as_deref(),
            None,
            "config.json 的 proxy 不得再被回退采纳（第四真源必须退役）"
        );
        assert_eq!(env.proxy_source.as_deref(), None, "直连时不得留下来源标签");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-094：凭据文件缺失 / 非法时**不得 panic**，按「无凭据」继续。
    #[test]
    fn tg_credentials_missing_or_invalid_is_empty() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-tgcred-miss-{}", std::process::id()));
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();

        // 1) 文件不存在
        let env = resolve_tg_env(&Config::default(), &dir);
        assert_eq!(env, TgLaunchEnv::default(), "文件缺失时不得 panic，应为全 None");

        // 2) JSON 非法
        std::fs::write(tg.join("config.json"), "{not-json").unwrap();
        let env = resolve_tg_env(&Config::default(), &dir);
        assert_eq!(env, TgLaunchEnv::default(), "JSON 非法时不得 panic，应为全 None");

        // 3) 字段缺失（合法 JSON 但没有凭据字段）
        std::fs::write(tg.join("config.json"), r#"{"other":1}"#).unwrap();
        let env = resolve_tg_env(&Config::default(), &dir);
        assert_eq!(env, TgLaunchEnv::default(), "字段缺失时不得 panic，应为全 None");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-1095 反向守卫：用户 `config.json` 必须**压过**随包 `[tg]`（旧实现反过来，
    /// 内部版想替换也替换不了）。代理仍由 TOML 决定，互不串味。
    #[test]
    fn user_config_wins_over_bundled_toml_bug1095() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-tgcred-cfg-{}", std::process::id()));
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();
        std::fs::write(
            tg.join("config.json"),
            r#"{"api_id":123456,"api_hash":"deadbeef","proxy":"socks5://127.0.0.1:7897"}"#,
        )
        .unwrap();

        let mut cfg = Config::default();
        cfg.tg_api_id = Some("999".into());
        cfg.tg_api_hash = Some("fff".into());
        // 独立模式下 TG 选「沿用统一地址」才注入；统一地址压过已退役的 config.json。
        cfg.proxy_strategy = ProxyStrategy::Independent;
        cfg.proxy_url = Some("http://127.0.0.1:8080".into());
        cfg.tg_proxy.mode = crate::config::ProxyChannelMode::Global;

        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.api_id.as_deref(), Some("123456"), "用户 config.json 必须压过随包 TOML");
        assert_eq!(env.api_hash.as_deref(), Some("deadbeef"));
        assert_eq!(env.credential_source.as_deref(), Some("user"));
        assert_eq!(env.proxy.as_deref(), Some("http://127.0.0.1:8080"), "代理优先级不受影响");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-1095：四档优先级与来源标签逐档可证伪。build 值由纯函数注入，
    /// 覆盖 option_env! 在真构建里无法运行时改写的盲区。
    #[test]
    fn credential_priority_user_build_bundled_none_bug1095() {
        use crate::state::{resolve_tg_credential_priority, TgFileCredentials};
        let dir = std::env::temp_dir().join(format!("orig-daemon-tgprio-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = Config::default();
        cfg.tg_api_id = Some("bundled-id".into());
        cfg.tg_api_hash = Some("bundledhash0123456789".into());
        let build = (Some("build-id".to_string()), Some("buildhash0123456789ab".to_string()));

        // ① 四档皆空 ⇒ none，掩码全空
        let v = resolve_tg_credential_priority(
            &TgFileCredentials::default(), None, None, &Config::default(), &dir);
        assert_eq!(v.source, "none");
        assert_eq!(v.api_id, None);
        assert_eq!(v.api_hash_masked, None);

        // ② 仅随包 TOML ⇒ bundled
        let v = resolve_tg_credential_priority(
            &TgFileCredentials::default(), None, None, &cfg, &dir);
        assert_eq!(v.source, "bundled");
        assert_eq!(v.api_id.as_deref(), Some("bundled-id"));

        // ③ 编译期预置压过随包 TOML ⇒ build
        let v = resolve_tg_credential_priority(
            &TgFileCredentials::default(), build.0.clone(), build.1.clone(), &cfg, &dir);
        assert_eq!(v.source, "build");
        assert_eq!(v.api_id.as_deref(), Some("build-id"));
        assert_eq!(v.api_hash.as_deref(), Some("buildhash0123456789ab"));

        // ④ 用户输入压过编译期与 TOML ⇒ user，且带 file mtime
        let user = TgFileCredentials {
            api_id: Some("111".into()),
            api_hash: Some("0123456789abcdef0123456789abcdef".into()),
            proxy: None,
        };
        let v = resolve_tg_credential_priority(&user, build.0.clone(), build.1.clone(), &cfg, &dir);
        assert_eq!(v.source, "user");
        assert_eq!(v.api_id.as_deref(), Some("111"));
        assert_eq!(v.api_hash.as_deref(), Some("0123456789abcdef0123456789abcdef"));

        // ⑤ 掩码只露末 3/4 位，完整 hash / 短 id 不回显
        assert_eq!(v.api_id_masked.as_deref(), Some("****"), "短 id 只回全掩码");
        assert_eq!(v.api_hash_masked.as_deref(), Some("****cdef"));
        assert!(!v.api_hash_masked.unwrap().contains("0123"), "掩码泄露了完整 hash 前缀");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ BUG-920：代理**来源标签**必须与取值同源产生，且直连时不得凭空造标签。
    /// 三档下：Direct ⇒ none；Global ⇒ `[proxy].url`；Custom ⇒ `[proxy].tg_url`。
    #[test]
    fn proxy_source_label_matches_where_the_value_came_from_bug920() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-proxysrc-{}", std::process::id()));
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();
        std::fs::write(
            tg.join("config.json"),
            r#"{"proxy":"socks5://127.0.0.1:7897"}"#,
        )
        .unwrap();

        // ① 缺省 = 两个通道都直连（不得回落退役的 config.json）。
        let env = resolve_tg_env(&Config::default(), &dir);
        assert_eq!(env.proxy.as_deref(), None);
        assert_eq!(env.proxy_source.as_deref(), None, "缺省必须直连，不得回落 config.json");

        // ② 独立模式下 TG 沿用统一地址 ⇒ 标签指向 `[proxy].url`。
        let mut cfg = Config::default();
        cfg.proxy_strategy = ProxyStrategy::Independent;
        cfg.proxy_url = Some("http://127.0.0.1:8080".into());
        cfg.tg_proxy.mode = crate::config::ProxyChannelMode::Global;
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(
            env.proxy_source.as_deref(),
            Some("download-engine.toml [proxy].url"),
            "沿用统一地址时标签必须指向 [proxy].url"
        );

        // ③ TG 独立设置 ⇒ 标签指向专属字段，绝不指向统一地址。
        cfg.tg_proxy.mode = crate::config::ProxyChannelMode::Custom;
        cfg.tg_proxy.url = Some("socks5://127.0.0.1:1080".into());
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("socks5://127.0.0.1:1080"));
        assert_eq!(
            env.proxy_source.as_deref(),
            Some("download-engine.toml [proxy].tg_url"),
            "独立地址时标签指向 tg_url（指向统一地址就是错报）"
        );

        // ④ 直连 ⇒ 值与标签同时消失，即使统一地址和专属地址都还在。
        cfg.tg_proxy.mode = crate::config::ProxyChannelMode::Direct;
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None);
        assert_eq!(env.proxy_source, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ BUG-876：TG 三档必须真的改变**注入给 orig-tg 的值**，不得回落 config.json。
    #[test]
    fn tg_proxy_modes_actually_change_the_injected_value_bug876() {
        use crate::config::ProxyChannelMode;

        let dir = std::env::temp_dir().join(format!("orig-daemon-tgproxy-mode-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();
        std::fs::write(
            tg.join("config.json"),
            r#"{"proxy":"socks5://127.0.0.1:7897"}"#,
        )
        .unwrap();

        let mut cfg = Config::default();
        cfg.proxy_strategy = ProxyStrategy::Independent;
        cfg.proxy_url = Some("http://127.0.0.1:8080".into());

        // ① Custom + 专属地址 ⇒ 注入 tg_url，标签指向专属字段。
        cfg.tg_proxy.mode = ProxyChannelMode::Custom;
        cfg.tg_proxy.url = Some("socks5://127.0.0.1:1080".into());
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("socks5://127.0.0.1:1080"));
        assert_eq!(env.proxy_source.as_deref(), Some("download-engine.toml [proxy].tg_url"));

        // ② Global ⇒ 注入统一地址，专属地址被完全忽略。
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(env.proxy_source.as_deref(), Some("download-engine.toml [proxy].url"));

        // ③ Direct：即便两个地址都在，也必须彻底不注入。
        cfg.tg_proxy.mode = ProxyChannelMode::Direct;
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None, "强制直连不得注入任何地址");
        assert_eq!(env.proxy_source, None, "直连不得留下来源标签");

        // ④ Custom 但地址为空 ⇒ 直连（错误状态不可表达，不注入空代理）。
        cfg.tg_proxy.mode = ProxyChannelMode::Custom;
        cfg.tg_proxy.url = Some("   ".into());
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None, "custom 空地址必须直连");

        // ⑤ Global 但统一地址为空 ⇒ 直连，绝不回落到专属地址或 config.json。
        cfg.proxy_url = None;
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        cfg.tg_proxy.url = Some("socks5://127.0.0.1:1080".into());
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None, "统一地址缺失时 Global 不得回落任何别的来源");
        assert_eq!(env.proxy_source, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ BUG-935 第五次裁定：**顶层 Global ⇄ Independent 互斥排他**。
    /// Global 下一个总开关同时控制两条通道、禁止各通道单独配置；Independent 下
    /// 每通道三档才生效，「TG 有代理才能下、普通下载不走」只需填一次地址。
    ///
    /// 牙口：把 global_enabled 漏在 resolve_tg_env 之外、让 per-channel 在全局模式
    /// 下生效、或把「沿用统一地址」实现成「独立地址空了悄悄回落」，都会在这里 FAIL。
    #[test]
    fn global_and_independent_are_mutually_exclusive_bug935() {
        use crate::config::ProxyChannelMode;

        let dir = std::env::temp_dir().join(format!("orig-daemon-proxy-me-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let tg = dir.join("tg");
        std::fs::create_dir_all(&tg).unwrap();
        std::fs::write(
            tg.join("config.json"),
            r#"{"proxy":"socks5://127.0.0.1:9999"}"#,
        )
        .unwrap();

        let mut cfg = Config::default();
        cfg.proxy_url = Some("http://unified:1080".into());

        // ① 缺省 = Global 且总开关关 ⇒ 两条通道统一直连；per-channel 就算选了
        //    global/custom 也不得生效（「全局就是禁止各个插件单独配置」）。
        assert_eq!(cfg.proxy_strategy, ProxyStrategy::Global);
        assert!(!cfg.channels_editable());
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        cfg.download_proxy.mode = ProxyChannelMode::Custom;
        cfg.download_proxy.url = Some("http://rogue:1080".into());
        assert_eq!(cfg.effective_download_url(), None);
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None);

        // ② 总开关开 ⇒ 两条通道统一走唯一一份地址，per-channel 仍被忽略。
        cfg.global_enabled = true;
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://unified:1080"));
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("http://unified:1080"));
        assert_eq!(env.proxy_source.as_deref(), Some("download-engine.toml [proxy].url"));

        // ③ 切到 Independent ⇒ 通道档位立刻生效，地址还是那一份。
        cfg.proxy_strategy = ProxyStrategy::Independent;
        assert!(cfg.channels_editable());
        cfg.download_proxy.mode = ProxyChannelMode::Direct;
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        assert_eq!(cfg.effective_download_url(), None);
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("http://unified:1080"));
        assert_eq!(cfg.effective_proxy().mode, orig_core::protocol::ProxyMode::Direct);

        // ④ 下载侧独立设置：只读自己的地址，不再读统一地址；TG 不受影响。
        cfg.download_proxy.mode = ProxyChannelMode::Custom;
        cfg.download_proxy.url = Some("http://dl-only:1080".into());
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://dl-only:1080"));
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy.as_deref(), Some("http://unified:1080"), "TG 仍走统一地址");

        // ⑤ Custom 空地址 ⇒ 直连；统一地址清空后 TG 也不得读退役的 config.json。
        cfg.download_proxy.url = None;
        assert_eq!(cfg.effective_download_url(), None, "custom 空地址不得回落统一地址");
        cfg.proxy_url = None;
        let env = resolve_tg_env(&cfg, &dir);
        assert_eq!(env.proxy, None);
        assert_eq!(env.proxy_source, None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 反向守卫：端口空闲 + 无句柄时才允许走 spawn 路径。
    /// 这里不真 spawn（那样依赖 orig-tg 二进制是否存在），只断言探测为「未运行」。
    #[tokio::test]
    async fn not_running_when_idle_port_and_no_child() {
        let port = free_port().await;
        let st = test_state();
        assert!(
            !st.tg_is_running_on(port).await,
            "端口空闲且无托管句柄时应判为未运行（放行 spawn）"
        );
    }
}
