//! Orig Hub — Tauri v2 桌面外壳。
//!
//! 职责：
//! - 拉起/管理 orig-daemon sidecar（Rust 下载内核，HTTP REST + SSE on 9876）
//! - 单实例锁 + 系统托盘
//! - 向前端暴露 daemon 状态查询命令

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

/// 侧边进程名（与 tauri.conf.json externalBin 对应）。
const DAEMON_BIN: &str = "orig-daemon";
/// daemon **起始**监听端口（不是"一定在这个端口"）。
///
/// 19786（原 9876）：9876 常被 Windows 划进动态保留区，bind 恒 `WSAEACCES`(10013)，
/// daemon 起不来 → 整个 APP 没有后端，而现象看着像「TG 不显示 / 数据没了」（BUG-178）。
/// daemon 自己会在 bind 失败时顺延，并把实际端口写进端点文件 / 经 `/api/config` 下发；
/// 这里只作为扫描起点与兜底。
const DAEMON_PORT: u16 = 19786;
/// 决策路径的**近场**扫描窗口（BUG-707）。
///
/// 背景：daemon 侧顺延上限是 64（`PORT_SCAN_LIMIT`，与这里同序），但**壳不该线性扫满**。
///
/// 实测（2026-11-02 21:47 trace + 本机复测）：`TcpStream::connect_timeout(300ms)`
/// 打到**没人监听**的环回端口时**不会立刻 RST**，而是把超时等满 ——
/// 独立探针跑 64 个端口：`alive=[19786,19787] slow_probes=62 total=19111ms avg=298ms`。
/// 也就是说「确认 daemon 不在」这件事，旧实现要花 19~20.5 秒，然后才开始 spawn。
///
/// 取 2 的理由：真源是 daemon 自己写的端点文件，漂移超出近场的实例会由端点文件告诉壳；
/// 2 × 300ms = 最坏 600ms，与「20s 白等」不是一个量级。
const PORT_SCAN_NEAR: u16 = 2;

struct DaemonState {
    /// 由本外壳拉起的 daemon 的 **pid**（复用已运行实例时为 None）。
    ///
    /// 2026-11-02 起不再是 `CommandChild`：daemon 改成**常驻**（壳用 `DETACHED_PROCESS`
    /// 独立拉起、退出时**不**连带杀死）。`CommandChild` 属于 `tauri-plugin-shell`，
    /// 该插件在 `RunEvent::Exit` 会杀掉自己登记过的所有子进程 —— 持有它就等于
    /// 「常驻」永远做不到；而且它不接受 Windows 的 creation flags，无法 detach。
    /// 现在只记 pid：`stop_daemon` 要杀时按 pid 杀，判「是否本壳托管」也只看它有没有值。
    pid: Mutex<Option<u32>>,
    /// `ensure_daemon` 的 check→spawn 串行化闸门（BUG-487）。
    ///
    /// 为什么必须有（2026-10-28 实测）：前端有**两条**并发入口会调 `ensure_daemon`
    /// —— `MainLayout` 的 `ensureDaemonReady()` 与 `ensureLibraryBackend()` 里的
    /// `ensureDaemon()`。旧实现把 `child` 锁留到 spawn **之后**才拿，于是两个调用
    /// 同时读到「没有活着的 daemon」→ 各 spawn 一个。trace 里的证据是同一毫秒两行
    /// `[ensure_daemon] spawning daemon`：
    ///
    /// ```text
    /// [1793178283718] [ensure_daemon] port=19787 alive=false busy=false owner=None
    /// [1793178283718] [ensure_daemon] port=19787 alive=false busy=false owner=None
    /// [1793178283719] [ensure_daemon] spawning daemon
    /// [1793178283719] [ensure_daemon] spawning daemon
    /// ```
    ///
    /// 后果不是「多一个进程」这么轻：第一个绑到 19786，第二个 `bind_with_fallback`
    /// 顺延**抢走 19787**（orig-tg 的端口），于是真 daemon 的 `tg_is_running_on`
    /// 看到端口有人监听 → 判定 orig-tg「已在运行」→ **永不 spawn orig-tg** →
    /// `/api/media/*` 全 404、链路巡检拿到 `unparsable body`。用户看到的就是
    /// 「文件管理 404 / Failed to fetch」。锁必须在**判定之前**拿，整段串行。
    spawn: Mutex<()>,
    /// 保活看门狗的暂停截止时刻（BUG-1037）。
    ///
    /// 用户显式 `stop_daemon` / `restart_daemon` 时设一个短暂停窗口：这段时间内
    /// watchdog 不动作，避免「用户刚停就被自动拉起」这种与显式意图对着干的情况。
    /// 崩溃（非显式动作）不受此影响，照常保活。
    watchdog_pause_until: Mutex<Option<Instant>>,
}

/// 保活巡检间隔（BUG-1037）。5s：够快（用户无感窗口 <15s），又不会把 5s 一次
/// 的 `/health` 变成噪音。
const WATCHDOG_POLL: Duration = Duration::from_secs(5);
/// 连续失败阈值：3 次 × 5s ≈ 15s 持续不可达才判定「真的挂了」。
///
/// 为什么不是 1 次：daemon 重启 / 端口漂移 / 杀软扫描时会有秒级空洞，1 次失败
/// 就拉起会与显式重启打架（roadmap §5 缺口 2 的教训）。必须「连续」失败才动。
const WATCHDOG_FAIL_THRESHOLD: u32 = 3;
/// 显式停止后的暂停窗口（BUG-1037）：给 30s，覆盖重启耗时 + 一点缓冲。
const WATCHDOG_PAUSE_AFTER_EXPLICIT: Duration = Duration::from_secs(30);

/// daemon 端点文件（daemon 把自己实际监听地址写在这里）。
///
/// 为什么不以常量端口为准（BUG-178）：端口可能顺延，壳若继续认 9876 就会连到一个
/// 不存在（或属于别人）的服务上。写文件是唯一真源，扫端口只是它缺失时的兜底。
fn daemon_endpoint_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("daemon.endpoint"))
}

/// 读端点文件里的端口。
fn read_daemon_endpoint(app: &tauri::AppHandle) -> Option<u16> {
    let text = std::fs::read_to_string(daemon_endpoint_path(app)?).ok()?;
    text.rsplit(':').next()?.trim().parse::<u16>().ok()
}

/// BUG-654：进程启动基准点 —— 所有启动阶段的耗时都相对它。
///
/// 为什么必须有：`run() entered` 与 `setup complete` 各自是孤立时间戳，
/// 而 `ensure_daemon` 的 probe 行没有相对基准 ⇒ 排查「APP 打开到后端可用要多久」
/// 时只能手算 epoch 差（2026-10-31 排查 22s 空洞就是这么算的）。现在每一行
/// 启动相关 trace 都自带 `+Xms`。
fn run_t0() -> std::time::Instant {
    static T0: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    *T0.get_or_init(std::time::Instant::now)
}
fn since_run_ms() -> u128 {
    run_t0().elapsed().as_millis()
}

/// 桌面壳运行期 trace：**写文件**而不是只 eprintln。
///
/// release 构建带 `windows_subsystem = "windows"`（GUI 子系统、无控制台），
/// stderr 写入会被丢弃 —— 于是 daemon 生命周期这类关键事件在 release 下**完全不可见**，
/// 只能靠猜（2026-10-20 排查「APP 打开有问题」时踩到：stderr 空不代表没执行）。
/// 文件位置：`%TEMP%/orighub-shell-trace.log`（append，失败静默 —— trace 不能影响主流程）。
fn shell_trace(msg: &str) {
    eprintln!("{msg}");
    use std::io::Write;
    let path = std::env::temp_dir().join("orighub-shell-trace.log");
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let _ = writeln!(f, "[{stamp}] {msg}");
    }
}

/// BUG-1260：仅「HTTP 200 + status=ok」**不足以**证明这是 orig-daemon。
/// orig-tg 的 `/health` 也回 `{"status":"ok"}`；旧实现据此把 19787 上的 TG 误判为
/// daemon，先杀 TG 再拉起新 daemon，用户看到的就是「启动卡在等待下载引擎就绪」。
/// 身份判据取 daemon 独有的 `version` / `build` / `startedAt`（老 daemon 无这些字段
/// ⇒ 判为不可用并由同版本壳重新拉起，不拿 TG 冒充）。
fn health_identifies_daemon(v: &serde_json::Value) -> bool {
    v.get("status").and_then(|x| x.as_str()) == Some("ok")
        && v.get("version").and_then(|x| x.as_str()).is_some()
        && v.get("build").and_then(|x| x.as_str()).is_some()
        && v.get("startedAt").and_then(|x| x.as_u64()).is_some()
}

/// 检查指定端口上的 daemon 是否真正可用：GET /health 200 且 JSON 带 daemon 身份。
fn daemon_alive_on(port: u16) -> bool {
    let Ok(body) = http_get_body("/health", port) else {
        return false;
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body.trim()) else {
        return false;
    };
    health_identifies_daemon(&v)
}

/// 端口上是否有人监听（connect 探测，不含健康检查）。
fn port_busy(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(300),
    )
    .is_ok()
}

/// 解析 daemon 实际端口：端点文件优先（真源），否则在**近场**窗口里找一个活着的。
///
/// ★ BUG-707：这里原来扫 `PORT_SCAN_LIMIT`（64）个端口，每个 `connect_timeout(300ms)`。
/// daemon **没跑**时这是纯亏：64 × 321ms ≈ 20.5s 全花在「确认它不在」上，
/// 之后才 spawn —— trace 实证 `early ensure_daemon kicked at +1470ms` 到
/// `[ensure_daemon] port=19786 alive=false` 之间空了 20557ms，正好对上。
///
/// 现在只在端点文件指向的端口 + 近场 `PORT_SCAN_NEAR` 个里找：
/// - 活着的实例几乎总在端点文件里（daemon 绑定成功就写）；
/// - 端点文件缺失/过期时，近场 4 个覆盖实战见过的顺延；
/// - 再找不到就返回「期望端口」，交给 spawn 去拉 —— **不再为「确认不在」付 20 秒**。
fn resolve_daemon_port(app: &tauri::AppHandle) -> u16 {
    let started = std::time::Instant::now();
    let endpoint = read_daemon_endpoint(app);
    if let Some(p) = endpoint {
        if daemon_alive_on(p) {
            return p;
        }
    }
    for offset in 0..PORT_SCAN_NEAR {
        let p = DAEMON_PORT.saturating_add(offset);
        if p == 0 {
            break;
        }
        // 端点文件已经探过这个端口了，不重复付一次超时。
        if Some(p) == endpoint {
            continue;
        }
        if daemon_alive_on(p) {
            return p;
        }
    }
    // 没有活着的：以端点文件（可能是上一次的）或起始端口作为"将要监听"的期望值。
    let expect = endpoint.unwrap_or(DAEMON_PORT);
    shell_trace(&format!(
        "[resolve_daemon_port] nothing alive, expect={expect} (probed {}ms)",
        started.elapsed().as_millis()
    ));
    expect
}

/// 等端口真正释放（kill 之后）。
fn wait_port_free(port: u16) {
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while std::time::Instant::now() < deadline {
        if !port_busy(port) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// 最小 HTTP GET，返回**响应体**（去掉状态行与响应头）。
///
/// 为什么另写一个而不是复用 `daemon_alive_on`：后者只读 512 字节判状态码，
/// 拿不到 `/health` 的 JSON 体；而「正在跑的是哪一版引擎」这个判据全在体里
/// （`build` / `startedAt`，2026-11-02 常驻引擎后必需）。
fn http_get_body(path: &str, port: u16) -> Result<String, String> {
    let mut stream = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(300),
    )
    .map_err(|e| format!("connect daemon: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(1500)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_millis(800)))
        .map_err(|e| e.to_string())?;
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream
        .write_all(req.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut out = String::new();
    stream.read_to_string(&mut out).map_err(|e| e.to_string())?;
    if !(out.starts_with("HTTP/1.1 200") || out.starts_with("HTTP/1.0 200")) {
        return Err(format!(
            "unexpected status: {}",
            out.lines().next().unwrap_or("")
        ));
    }
    Ok(match out.split_once("\r\n\r\n") {
        Some((_, body)) => body.to_string(),
        None => String::new(),
    })
}

/// `/health` 里能说明「这是哪一版引擎」的字段（全可选：老引擎一个都不回）。
#[derive(Debug, Default)]
struct DaemonIdentity {
    version: Option<String>,
    build: Option<String>,
    started_at: Option<u64>,
}

/// 读引擎身份。拿不到（连不上 / 体不是 JSON / 老引擎）返回 `None` —— 判据降级为
/// 「不可判定」，绝不据此杀进程。
fn daemon_identity(port: u16) -> Option<DaemonIdentity> {
    let body = http_get_body("/health", port).ok()?;
    let v: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    Some(DaemonIdentity {
        version: v
            .get("version")
            .and_then(|x| x.as_str())
            .map(str::to_string),
        build: v.get("build").and_then(|x| x.as_str()).map(str::to_string),
        started_at: v.get("startedAt").and_then(|x| x.as_u64()),
    })
}

/// BUG-1260：spawn 后的就绪判据必须是「**这次拉起的新进程**在听」，不能是端口上
/// 恰好还有一个旧 daemon。端点文件会在旧进程退出后滞后，旧 health 200 会让壳
/// 把旧实例当成新实例并带着过期 startedAt 进入 stale 替换死循环。
fn daemon_started_after_spawn(started_at: Option<u64>, spawned_at_ms: u64) -> bool {
    started_at
        .map(|t| t.saturating_add(1000) >= spawned_at_ms)
        .unwrap_or(false)
}

fn daemon_ready_on(port: u16, spawned_at_ms: u64) -> bool {
    if !daemon_alive_on(port) {
        return false;
    }
    daemon_started_after_spawn(
        daemon_identity(port).and_then(|i| i.started_at),
        spawned_at_ms,
    )
}

/// 本外壳自己的构建标识（`build.rs` 注入；取不到 git 时为 `unknown`）。
const SHELL_BUILD_COMMIT: &str = match option_env!("ORIG_BUILD_COMMIT") {
    Some(v) => v,
    None => "unknown",
};

/// daemon 可执行文件在磁盘上的位置。
///
/// 顺序：**主程序同目录**优先 —— Tauri 的 `externalBin` 在安装包里就落在主程序旁边
/// （本仓 `bin/` 手工分发目录也是同布局），`tauri dev` 则拷到 `target/debug/`，
/// 三种情形都命中这一条。资源目录作兜底，两者都没有就只能报错（绝不猜路径：
/// 猜错会拉起另一个目录里的旧 daemon，正是要消灭的现象）。
fn daemon_exe_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let file = if cfg!(windows) {
        format!("{DAEMON_BIN}.exe")
    } else {
        DAEMON_BIN.to_string()
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(&file);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join(&file);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// 文件的修改时刻（unix ms）。用来判「磁盘上的 exe 比正在跑的进程新」。
fn file_mtime_ms(path: &std::path::Path) -> Option<u64> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    t.duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// 按 pid 强杀（Windows: taskkill /F；其他: kill -9）。
fn kill_pid(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .arg("-9")
            .arg(pid.to_string())
            .output();
    }
}

/// daemon 的控制台输出落点（append）。
///
/// 为什么要它：detach 之后子进程**没有控制台**，`[daemon][boot] +Xms` 这类启动
/// 阶段 trace 会被直接丢弃 —— 常驻场景下「它到底有没有起来、卡在哪一步」就无从查。
/// 落到 `app_data_dir()/daemon.console.log`，与 daemon 自己的业务日志分开（那份归
/// `ORIG_LOG_DIR`，滚动策略不同）。
fn daemon_console_log(app: &tauri::AppHandle) -> Option<std::fs::File> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("daemon.console.log"))
        .ok()
}

/// `DETACHED_PROCESS`：子进程不继承控制台。
/// `CREATE_NEW_PROCESS_GROUP`：不接收父进程控制台的 Ctrl+C / Ctrl+Break。
/// `CREATE_BREAKAWAY_FROM_JOB`：连 job object 一起脱离（见下方 `spawn_detached`）。
#[cfg(windows)]
const DETACHED_PROCESS: u32 = 0x0000_0008;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 以「壳退出也不带走」的方式 spawn。
///
/// ★ 为什么必须带 `CREATE_BREAKAWAY_FROM_JOB`：`DETACHED_PROCESS` **只脱离控制台，
/// 不脱离 job object**。若外壳运行在一个 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 job
/// 里（从某些宿主/沙箱启动时就是），job 一关，子进程照样被连带杀掉 —— 那「常驻」
/// 就是假象。job 不允许 breakaway 时 `spawn` 会返回 `ERROR_ACCESS_DENIED(5)`，
/// 这时去掉该标志重试一次（此时至少控制台与进程组已脱离，父进程正常退出仍能存活）。
#[cfg(windows)]
fn spawn_detached(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(
        DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB,
    );
    match cmd.spawn() {
        Ok(c) => Ok(c),
        Err(e) if e.raw_os_error() == Some(5) => {
            cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
            cmd.spawn()
        }
        Err(e) => Err(e),
    }
}

#[cfg(not(windows))]
fn spawn_detached(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    cmd.spawn()
}

/// 最小 HTTP POST（JSON 空体）：用于通知 daemon 重启它托管的 orig-tg。
///
/// 不引入 HTTP 客户端依赖：这里只需要一次本机回环调用。
fn http_post(path: &str, port: u16) -> Result<String, String> {
    let mut stream = TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(500),
    )
    .map_err(|e| format!("connect daemon: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(3000)))
        .map_err(|e| e.to_string())?;
    let body = "{}";
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| e.to_string())?;
    let mut out = String::new();
    stream.read_to_string(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

/// daemon 侧 TG 数据目录（BUG-094）。
///
/// daemon 的 `tg_data_dir()` 在未设 `ORIG_TG_DATA` 时回落 `%LOCALAPPDATA%\OrigHub`，
/// 与桌面壳真实会话目录 `app_data_dir()/tg` 分裂 —— 冷启动必然读不到已授权会话。
/// 这里把 `app_data_dir()` 注入给 daemon，让两边共用同一份会话与凭据。
///
/// **拼接口径（务必与 `orig-daemon::state::tg_data_dir()` 对齐）**：`tg_data_dir()`
/// 内部还会再 `join("tg/session.session")`，所以这里注入的是**父目录**
/// （`app_data_dir()`），**不是** `tg` 目录本身 —— 传成 `.../tg` 会拼出
/// `.../tg/tg/session.session`，那就是第三份分裂的会话。
fn daemon_tg_data_dir(app: &tauri::AppHandle) -> Option<String> {
    // BUG-1216：必须与 daemon 侧 `state::tg_data_dir()` 的候选规则一致，否则
    // 壳注入的 ORIG_TG_DATA/CWD 会指向另一份目录（实测 Tauri `app_data_dir()` 在
    // Windows 是 `%LOCALAPPDATA%\com.origadmin.orighub`，而 daemon 真源在
    // `%APPDATA%\com.origadmin.orighub`），配置与缓存再次分裂。
    // 规则：先看真正含库数据的目录（`tg/store.db` 存在），没有则沿用壳的 app_data_dir。
    let app_dir = app.path().app_data_dir().ok()?;
    let roaming = std::env::var_os("APPDATA")
        .map(|a| std::path::PathBuf::from(a).join("com.origadmin.orighub"));
    let chosen = roaming
        .filter(|d| d.join("tg").join("store.db").exists())
        .unwrap_or(app_dir);
    let s = chosen.to_string_lossy().trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// 以**常驻**方式拉起 daemon（阻塞直到端口就绪或超时），返回实际端口。
///
/// 与旧实现的差别只有一处，但决定性质：不再用 `tauri-plugin-shell` 的 sidecar，
/// 而是 `std::process::Command` + `DETACHED_PROCESS`。插件会在壳退出时杀掉自己登记
/// 过的子进程，那样「常驻」无从谈起；`CommandChild` 也不接受 Windows creation flags。
///
/// 端口仍由 daemon 自己写进端点文件，壳不猜。
///
/// ★ BUG-448：就绪等待的时限必须**大于 daemon 侧最长的启动阻塞**，否则「等得不够」
/// 会被读成「起不来」。原值是 5s，而 daemon 曾把 TG 插件拉起（上限
/// `TG_START_WAIT_TIMEOUT = 30s`，`state.rs:56`）挡在 `axum::serve` 之前 ⇒ 5 < 30，
/// 每次必然误判超时。daemon 侧已把插件移出就绪路径（`main.rs`），这里同时把
/// 时限提到 35s 作为**兜底**（防的是将来又有人在启动路径上加了慢动作）。
///
/// ★ 超时**必须杀掉刚拉起的进程**：detach 之后它不再受壳约束，留在那儿会稍后自己
/// bind 成功、变成一个壳不认识的 daemon；下次再拉起就是两个 daemon 抢同一端口，
/// 后起者走 `bind_with_fallback` 的 `panic!`（`main.rs:46`）——用户看到「一开就死」。
const DAEMON_READY_TIMEOUT: Duration = Duration::from_secs(35);

fn spawn_daemon_detached(app: &tauri::AppHandle) -> Result<(u32, u16), String> {
    let exe = daemon_exe_path(app).ok_or_else(|| {
        format!("找不到 {DAEMON_BIN}（既不在主程序同目录，也不在资源目录）—— 安装不完整")
    })?;
    // no-console-ok: 常驻引擎必须 DETACHED_PROCESS（而非 CREATE_NO_WINDOW），
    // 标志在 `spawn_detached()` 里统一设置 —— 那里同时处理 job breakaway 被拒的重试。
    let mut cmd = std::process::Command::new(&exe);
    // BUG-094：把壳侧的 TG 数据目录（父目录）交给 daemon，避免它自猜目录。
    // BUG-1216：同时把 daemon 的 CWD 固定到这份数据根。daemon 侧 Config::load/save
    // 用相对文件名 `download-engine.toml`，media thumb 缓存用 `db_path.parent()`；
    // CWD 若继承桌面壳（= 发布目录 bin/），两者都会写进 bin/ 并在每次运行时重建。
    // 固定 CWD 到数据根后，相对路径产物统一落数据根，bin/ 只保留程序本体。
    if let Some(dir) = daemon_tg_data_dir(app) {
        cmd.env("ORIG_TG_DATA", &dir);
        let data_root = std::path::PathBuf::from(&dir);
        if let Err(e) = std::fs::create_dir_all(&data_root) {
            shell_trace(&format!(
                "[spawn_daemon] cannot create data root {}: {e}; leaving CWD unchanged",
                data_root.display()
            ));
        } else {
            // `Command::current_dir` returns `&mut Command`, not a Result — call it
            // directly. The data root was just created above, so the path is valid.
            cmd.current_dir(&data_root);
        }
    }
    cmd.stdin(std::process::Stdio::null());
    // 控制台输出落文件：detach 后没有控制台，`[daemon][boot] +Xms` 会被丢掉。
    match daemon_console_log(app) {
        Some(f) => {
            let err = f.try_clone().ok();
            cmd.stdout(std::process::Stdio::from(f));
            match err {
                Some(f2) => cmd.stderr(std::process::Stdio::from(f2)),
                None => cmd.stderr(std::process::Stdio::null()),
            };
        }
        None => {
            cmd.stdout(std::process::Stdio::null());
            cmd.stderr(std::process::Stdio::null());
        }
    }
    // BUG-1260：记下「本次 spawn」的墙钟，就绪判据必须要求 health.startedAt 不早于它，
    // 防止把端口上残留的旧 daemon 当成刚拉起的新实例（典型表现：stale 替换死循环）。
    let spawned_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mut child =
        spawn_detached(&mut cmd).map_err(|e| format!("spawn {} failed: {e}", exe.display()))?;
    let pid = child.id();
    shell_trace(&format!(
        "[spawn_daemon] detached pid={pid} exe={}",
        exe.display()
    ));

    // 等待就绪：端点文件里的端口优先，其次扫起始段。
    let started = std::time::Instant::now();
    let deadline = started + DAEMON_READY_TIMEOUT;
    // 进度留痕的节流：每 500ms 一行，既能看到「等了多久」，又不会把日志刷满。
    let mut last_note = 0u64;
    loop {
        if let Some(p) = read_daemon_endpoint(app) {
            if daemon_ready_on(p, spawned_at_ms) {
                shell_trace(&format!(
                    "[spawn_daemon] ready on {p} after {}ms",
                    started.elapsed().as_millis()
                ));
                // 句柄在这里离开作用域：`std::process::Child` 的 Drop **不杀进程**
                // （Windows 上也不会留僵尸），正是常驻要的语义 —— 壳只留 pid。
                return Ok((pid, p));
            }
        }
        // ★ BUG-707：这里也只探近场。原来每轮扫 64 个端口 × 300ms ≈ 20s/轮，
        // 而每轮末尾才 sleep 100ms ⇒ 「等它就绪」的循环自己比 daemon 还慢
        // （首次安装没有端点文件时尤其明显）。端点文件一出现就命中，近场只是兜底。
        for offset in 0..PORT_SCAN_NEAR {
            let p = DAEMON_PORT.saturating_add(offset);
            if p == 0 {
                break;
            }
            if daemon_ready_on(p, spawned_at_ms) {
                shell_trace(&format!(
                    "[spawn_daemon] ready on {p} after {}ms",
                    started.elapsed().as_millis()
                ));
                return Ok((pid, p));
            }
        }
        // 提前失败：进程已经退出就别把 35s 等满（旧实现没有这条，失败一律表现为超时）。
        if let Ok(Some(status)) = child.try_wait() {
            shell_trace(&format!(
                "[spawn_daemon] pid={pid} exited early: {status} after {}ms",
                started.elapsed().as_millis()
            ));
            return Err(format!(
                "引擎进程启动后立即退出（{status}）；详见 app_data_dir/daemon.console.log"
            ));
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
        let elapsed_ms = started.elapsed().as_millis() as u64;
        if elapsed_ms >= last_note + 500 {
            last_note = elapsed_ms;
            shell_trace(&format!(
                "[spawn_daemon] waiting for daemon… {elapsed_ms}ms"
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    // ★ 超时：先杀再报。不杀 = 留下一个「壳不认识但还活着」的常驻 daemon。
    kill_pid(pid);
    shell_trace(&format!(
        "[spawn_daemon] timeout after {}ms, killed pid={pid}",
        started.elapsed().as_millis()
    ));
    Err(format!(
        "daemon did not become ready within {}s (child killed)",
        DAEMON_READY_TIMEOUT.as_secs()
    ))
}

/// 组装「引擎现状」报告：存活 / 端口 / 托管 + **身份** + **新旧判据**。
///
/// 为什么要有后两项（2026-11-02 常驻引擎）：daemon 一旦常驻，APP 复用的是
/// **已经在跑的那一份**。它可能是上一版编的、可能早于磁盘上的 exe —— 此时界面
/// 按新契约调用只会得到一堆看不懂的错误，而界面上没有任何东西提示「引擎是旧的」。
/// 于是把三件事一次说清：
/// - `build` / `shellBuild` / `buildMatch`：**引擎 exe 烙印** vs **壳 exe 烙印**是不是
///   同一份提交（任一侧 `unknown` ⇒ `buildMatch=null`「不可判定」，不当成不一致）。
///   BUG-802：两处 `build.rs` 各自在编译期烙 HEAD，`cp`/`sync-sidecars.sh` 不会改写二进制
///   内部字符串；烙印相等**推不出**契约一致，不相等也**推不出**契约不一致，且 dev 栈的
///   UI 是 vite 实时源码，不是壳 exe 里的打包资源。契约一致性由前端
///   `src/api/daemon.ts::contractProbe()` 逐端点对账，不在这里判定；
/// - `exeMtime` / `startedAt` / `stale`：进程启动时刻是否早于 exe 的修改时刻
///   —— 早于就说明磁盘上已经换成新编译的二进制，而正在跑的还是旧的。
///   这条判据与 git 无关，未提交的本地重编译也能抓到；
/// - `pid`：壳自己拉起的那一份（复用别人的实例时为 null）。
fn daemon_report(
    app: &tauri::AppHandle,
    port: u16,
    alive: bool,
    pid: Option<u32>,
) -> serde_json::Value {
    let id = if alive { daemon_identity(port) } else { None };
    let exe = daemon_exe_path(app);
    let exe_mtime = exe.as_deref().and_then(file_mtime_ms);
    let started_at = id.as_ref().and_then(|i| i.started_at).filter(|v| *v > 0);
    let build = id.as_ref().and_then(|i| i.build.clone());
    let build_match = match (build.as_deref(), SHELL_BUILD_COMMIT) {
        (Some(a), b) if a != "unknown" && b != "unknown" => Some(a == b),
        _ => None,
    };
    // 允许 1s 抖动：exe 的 mtime 与进程启动时刻由不同来源给出。
    let stale = match (started_at, exe_mtime) {
        (Some(started), Some(mtime)) => Some(started + 1000 < mtime),
        _ => None,
    };
    if stale == Some(true) {
        shell_trace(&format!(
            "[daemon_report] stale engine on {port}: startedAt={started_at:?} exeMtime={exe_mtime:?}"
        ));
    }
    serde_json::json!({
        "alive": alive,
        "port": port,
        "managed": pid.is_some(),
        "pid": pid,
        "version": id.as_ref().and_then(|i| i.version.clone()),
        "build": build,
        "startedAt": started_at,
        "shellBuild": SHELL_BUILD_COMMIT,
        "buildMatch": build_match,
        "exePath": exe.map(|p| p.to_string_lossy().to_string()),
        "exeMtime": exe_mtime,
        "stale": stale,
    })
}

/**
 * BUG-1237：启动期是否必须换掉当前 daemon（不复用旧实例）。
 *
 * 三态 owner 纪律不变：判不出（`None`）时**不杀**——`/health` 200 说明是本项目的
 * daemon，误杀健康实例会打断 dev 栈与上一次 APP 会话（代价不对称）。
 * 只有当端口 owner 确知是本项目的 daemon（`Some(true)`/`Some(false)` 都算确知）
 * **且** exe 比进程启动时刻新（stale=true，bin 更新过但旧进程仍在跑）才替换。
 * 旧实现没有这道否决 ⇒ 复用旧实例 ~15 分钟后失联，watchdog 弹「意外中断已恢复」。
 */
fn should_replace_stale(owner: Option<bool>, stale: Option<bool>) -> bool {
    owner.is_some() && stale == Some(true)
}

/// 前端查询：daemon 是否存活 + **实际**端口 + 身份（见 `daemon_report`）。
#[tauri::command]
fn daemon_status(app: tauri::AppHandle, state: tauri::State<'_, DaemonState>) -> serde_json::Value {
    let port = resolve_daemon_port(&app);
    let alive = daemon_alive_on(port);
    let pid = *state.pid.lock().unwrap();
    daemon_report(&app, port, alive, pid)
}

/// 前端命令：确保 daemon 运行（幂等）。
/// 若端口被占用但 /health 不可用（进程活着但 handler 坏了），
/// 先杀掉旧实例再拉起新实例，避免前端 Failed to fetch。
///
/// ★ BUG-448：`#[tauri::command(async)]` 不是装饰 —— 不加它，本函数在**主线程**执行，
/// 而它内部有 `spawn_daemon` 的就绪等待循环（`thread::sleep` × N 次 + 64 端口扫描）
/// 与 `netstat`/`tasklist` 进程 spawn。实测一次失败路径就冻结窗口 **5 秒**（旧时限），
/// 用户体感是「一开就死」。加上之后阻塞工作跑在运行时线程池，UI 照常响应。
#[tauri::command(async)]
fn ensure_daemon(
    app: tauri::AppHandle,
    state: tauri::State<'_, DaemonState>,
) -> Result<serde_json::Value, String> {
    /*
     * ★ BUG-487：闸门必须在**判定之前**拿住，覆盖整个 check→spawn 区间。
     *
     * 拿在 spawn 之后（旧写法只锁 `child` 赋值那一行）等于没锁：两个并发调用会
     * 各自走完判定、各自 spawn，第二个 daemon 顺延端口时抢走 orig-tg 的 19787，
     * 详见 `DaemonState::spawn` 的文档与 trace 证据。
     *
     * 这里用 `std::sync::Mutex` 阻塞是安全的：本命令是 `#[tauri::command(async)]`，
     * 跑在运行时线程池而非主线程（见 BUG-448 注释），阻塞不会冻结窗口；且临界区
     * 内的等待最长就是 `spawn_daemon` 的就绪等待，与串行化收益相比代价可接受。
     * 后到的调用拿到锁时第一个已经 spawn 完，`resolve_daemon_port` 会读到活着的
     * 实例并直接 `already-running` 复用 —— 正是幂等该有的行为。
     */
    let _spawn_guard = state.spawn.lock().unwrap_or_else(|e| e.into_inner());
    // 端口以 daemon 自己写下的为准（可能顺延），不是常量。
    let port = resolve_daemon_port(&app);
    let alive = daemon_alive_on(port);
    let busy = port_busy(port);
    let owner = if alive {
        port_owner_is_daemon_on(port)
    } else {
        None
    };
    // BUG-1237：身份必须在**复用决策之前**取一次（旧实现只在复用分支内取，
    // 导致 stale 判定拿不到、无法参与决策）。「同一决策读两个时刻」会漂移，
    // 故这里只读一次，match 分支与 later 的返回值共用。
    let report = daemon_report(&app, port, alive, *state.pid.lock().unwrap());
    let stale = report.get("stale").and_then(|v| v.as_bool());
    shell_trace(&format!(
        "[ensure_daemon] port={port} alive={alive} busy={busy} owner={owner:?} stale={stale:?} (+{}ms after run)",
        since_run_ms()
    ));
    let mut need_kill = false;
    if alive {
        // 仅当该端口上的监听进程**确知**不是本外壳的 orig-daemon 时才杀。
        // `None`（判定不出）按「复用」处理：`/health` 已经 200，说明是本项目的
        // daemon；误杀健康实例会把 dev 栈/上一次 APP 的会话一起打断（实测事故，
        // 见 `port_owner_is_daemon_on` 文档），代价不对称。
        // 注意用上面算好的 `owner`，不再二次探测 —— 二次探测会让「同一决策读两个时刻」。
        match owner {
            Some(true) | None => {
                // BUG-1237：owner 确知且 exe 比进程新 ⇒ 旧代码实例，必须同端口替换，
                // 不能复用（复用会在 ~15 分钟后失联，watchdog 误报「意外中断已恢复」）。
                // owner=None 仍复用（判不出不杀，三态纪律不变）。
                if should_replace_stale(owner, stale) {
                    shell_trace(&format!(
                        "[ensure_daemon] stale engine on {port}, will replace (owner={owner:?})"
                    ));
                    need_kill = true;
                } else {
                    shell_trace(&format!("[ensure_daemon] reusing daemon on {port}"));
                    // 复用是常驻的**常态**（这正是它省下的东西：不重开、不重载库）。
                    // 但复用必须带上「这一份是不是旧的」，否则新旧冲突没有任何线索。
                    let mut v = report;
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert("started".into(), serde_json::Value::Bool(false));
                        obj.insert(
                            "reason".into(),
                            serde_json::Value::String("already-running".into()),
                        );
                    }
                    return Ok(v);
                }
            }
            Some(false) => {
                shell_trace(&format!(
                    "[ensure_daemon] alive but owner is not {DAEMON_BIN}, will kill stale"
                ));
                need_kill = true;
            }
        }
    } else if busy {
        // 端口被占但 health 不可用 → 杀掉占用者（无论是否由本外壳托管）
        shell_trace(&format!(
            "[ensure_daemon] port {port} busy but unhealthy, will kill owner"
        ));
        need_kill = true;
    }
    if need_kill {
        shell_trace(&format!("[ensure_daemon] killing port owner on {port}"));
        kill_port_owner(port);
        // 无论是否释放都继续尝试拉起；若没杀掉则 spawn 会失败报错
        wait_port_free(port);
        *state.pid.lock().unwrap() = None;
    }
    shell_trace("[ensure_daemon] spawning daemon");
    let (pid, actual) = spawn_daemon_detached(&app)?;
    shell_trace(&format!(
        "[ensure_daemon] daemon spawned ok on {actual} pid={pid}"
    ));
    *state.pid.lock().unwrap() = Some(pid);
    // BUG-1237：stale 替换是受控重启，kill→spawn 窗口内旧实例刚死、新实例未就绪，
    // watchdog 会连续 3 次探活失败误判为真崩溃并弹 toast。与 restart_daemon 同一
    // 纪律：受控重启后暂停 watchdog 30s。
    if should_replace_stale(owner, stale) {
        *state
            .watchdog_pause_until
            .lock()
            .unwrap_or_else(|e| e.into_inner()) =
            Some(Instant::now() + WATCHDOG_PAUSE_AFTER_EXPLICIT);
        shell_trace("[ensure_daemon] stale-replace: watchdog paused 30s");
    }
    let mut v = daemon_report(&app, actual, true, Some(pid));
    if let Some(obj) = v.as_object_mut() {
        obj.insert("started".into(), serde_json::Value::Bool(true));
    }
    Ok(v)
}

/// 保活看门狗（BUG-1037）：APP 存活期间持续确保 daemon 可用。
///
/// 为什么必须有（用户 2026-11-16 裁定）：「保活是 APP 的基础，不能应用开着好好地，
/// 但是服务挂了」。此前 daemon 常驻但**无运行期监管**——崩了壳不知道、前端每个请求
/// `Failed to fetch`，用户只能重开 APP。本看门狗补上这一环。
///
/// 幂等退让（对齐 roadmap §5 缺口 2 的警示，绝不复犯误杀）：
/// 1. 只探活、不直接杀/起：连续 `WATCHDOG_FAIL_THRESHOLD` 次 `/health` 不通才动作；
/// 2. 恢复走 `ensure_daemon`（复用 spawn 锁 + 健康判定 + 已活就复用），不自己 spawn，
///    因此不会起第二份、不会误杀健康实例、不与显式重启打架；
/// 3. 显式 stop/restart 会设 `watchdog_pause_until`，暂停窗口内不动作（尊重用户意图）；
/// 4. 只在壳进程存活期间运行——线程随壳退出而终止，daemon 本身仍按 BUG-671 常驻。
/// 保活恢复决策（纯函数，便于单测钉死判据）。
///
/// 仅在「未被显式暂停」且「连续失败达到阈值」时才允许恢复。两者缺一不可：
/// - 暂停窗口内不许动（尊重显式 stop/restart）；
/// - 连续失败不足阈值不许动（抗抖动，避免与 daemon 自己重启打架）。
fn watchdog_should_recover(consecutive_failures: u32, paused: bool) -> bool {
    !paused && consecutive_failures >= WATCHDOG_FAIL_THRESHOLD
}

fn spawn_daemon_watchdog(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        shell_trace("[watchdog] started (interval=5s threshold=3)");
        let mut consecutive_failures: u32 = 0;
        loop {
            std::thread::sleep(WATCHDOG_POLL);
            let st = app.state::<DaemonState>();

            // 显式动作后的暂停窗口：不和用户意图对着干。
            let paused = {
                let until = st
                    .watchdog_pause_until
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                match *until {
                    Some(t) if Instant::now() < t => true,
                    _ => false,
                }
            };
            if paused {
                if consecutive_failures > 0 {
                    shell_trace("[watchdog] paused after explicit stop/restart, reset failures");
                    consecutive_failures = 0;
                }
                continue;
            }

            let port = resolve_daemon_port(&app);
            if daemon_alive_on(port) {
                if consecutive_failures > 0 {
                    shell_trace("[watchdog] daemon healthy again, reset failures");
                    consecutive_failures = 0;
                }
                continue;
            }

            consecutive_failures = consecutive_failures.saturating_add(1);
            shell_trace(&format!(
                "[watchdog] daemon NOT alive on {port} ({consecutive_failures}/{WATCHDOG_FAIL_THRESHOLD})"
            ));
            if !watchdog_should_recover(consecutive_failures, paused) {
                continue;
            }

            // 连续失败达阈值且未被暂停：走 ensure_daemon 统一恢复（幂等 + spawn 锁 + 健康判定）。
            shell_trace("[watchdog] threshold reached, recovering via ensure_daemon");
            match ensure_daemon(app.clone(), st) {
                Ok(v) => {
                    shell_trace(&format!("[watchdog] recovery OK: {v}"));
                    // BUG-1237：只有**真拉起新实例**（started:true）才算「意外中断后恢复」；
                    // 若 ensure_daemon 只复用了现有实例（started:false，如启动期 stale
                    // 受控换实例但 watchdog 恰好跑到），不得弹 toast 误导用户。
                    if v.get("started").and_then(|x| x.as_bool()) == Some(true) {
                        let _ = app.emit(
                            "daemon-watchdog-recovered",
                            serde_json::json!({
                                "at": std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .map(|d| d.as_millis())
                                    .unwrap_or(0),
                                "reason": "consecutive health-check failures",
                            }),
                        );
                    }
                }
                Err(e) => {
                    shell_trace(&format!("[watchdog] recovery FAILED: {e}"));
                }
            }
            // 无论成败都重置计数：失败了不连续骚扰（下一轮再从头累计），
            // 成功了更是清零。避免 daemon 真起不来时每 5s 狂拉一次。
            consecutive_failures = 0;
        }
    });
}

/// 前端探针：把消息写进壳侧 trace（`%TEMP%/orighub-shell-trace.log`）。
///
/// 存在理由：release 的 GUI 子系统丢弃 stderr，webview 内的 JS 报错也不外溢，
/// 「窗口在、进程活、界面白」这类问题在壳侧无法观测。前端在关键节点（入口脚本
/// 第一行、React 挂载后）调用它，壳就能知道 JS 到底跑到哪一步。
#[tauri::command]
fn shell_probe(msg: String) {
    shell_trace(&format!("[front] {msg}"));
}

/// 前端命令：用系统默认程序打开一个路径（文件夹 → 资源管理器；文件 → 默认程序）。
///
/// ★ BUG-489：**取代 `@tauri-apps/plugin-opener` 的 `openPath`**。
///
/// 原实现（设置页「打开日志目录 / 打开库根」、导出完成后的「打开目录」、文件清单里
/// 双击受管成品、TG 已下载项）一律直接调插件的 `openPath`，而插件在 **IPC 层**会做
/// ACL scope 校验（`scope.rs::is_path_allowed`）：
///
/// ```text
/// fs_scope.is_allowed(path) && allowed.iter().any(|e| e.matches_path_program(with))
/// ```
///
/// `capabilities/default.json` 里的 `opener:allow-open-path` 只声明「允许这条命令」，
/// **没有配任何 allow scope** ⇒ `allowed` 是空表 ⇒ 前半段恒为 false ⇒ 每次调用都
/// 返回 `Not allowed to open path <path>`（`error.rs::ForbiddenPath`）。
/// 用户看到的现象就是「点了没反应，旁边冒一句读不懂的英文」。
///
/// 为什么不去 capability 里补 scope：库根是用户在设置里选的**任意盘符路径**
/// （本机实测在 D:），编译期无法用 `$APPDATA/**` 这类变量表达；只剩 `**` 这种
/// 通配可写，那等于把 scope 这道门整个拆掉，而且换不来更好的错误文案 ——
/// 下次再有人点错地方，用户照样只看到一句 Not allowed。
///
/// 所以改成自家命令，把边界放在**能力**上而不是**路径**上：
///   - 不接受 `with` 程序参数 ⇒ 无法借它启动任意可执行文件（插件那条路可以）；
///   - 路径必须存在，否则直接说「路径不存在：<path>」，而不是含糊的 Not allowed；
///   - 任何失败都带原路径 + 底层 OS 原因，用户能照着去查。
#[tauri::command]
fn open_path_trusted(path: String) -> Result<(), String> {
    let raw = path.trim();
    if raw.is_empty() {
        return Err("没有可打开的路径（目标为空）".into());
    }
    let p = std::path::Path::new(raw);
    // 存在性先判：`open_path` 内部虽然也会 metadata()，但报出来的是 OS 原话
    // （英文/系统语言）+ 无路径上下文，用户仍然不知道该看哪里。
    if !p.exists() {
        return Err(format!("路径不存在或不可访问：{raw}"));
    }
    tauri_plugin_opener::open_path(p, None::<&str>)
        .map_err(|e| format!("无法用系统默认程序打开 {raw}：{e}"))
}

/// 返回指定端口上的监听进程是否确为本外壳对应的 orig-daemon（按可执行文件名判断）。
///
/// **三态**：`Some(true)` = 是 daemon；`Some(false)` = 查到了、但不是；
/// `None` = **查不出**（取不到 pid，或系统工具不可用）。
///
/// 为什么必须三态（2026-10-20「APP 打开有问题」的根因修复）：
/// 旧实现用 `wmic` 取进程路径 —— wmic 自 Windows 11 22H2 起被微软弃用、默认不装，
/// 调用失败时旧实现返回 `false`，于是 `ensure_daemon` 把**健康的 daemon 判成
/// 「owner mismatch」并直接杀掉**。实测：打开 APP ⇒ dev 栈正在用的 daemon（19786）
/// 被 kill ⇒ 新 daemon 漂到 19787 ⇒ 端点文件被改写 ⇒ **APP 与 dev 同时不可用**
/// （用户报的「APP 打开有问题 / dev 挂」是同一根因的两个面）。
///
/// 现在改 `tasklist`（系统自带、无弃用风险），并把「查不出」与「不是」分开：
/// 查不出 ⇒ 交给调用方按「不杀」处理（`/health` 已 200，误杀代价远大于复用）。
fn port_owner_is_daemon_on(port: u16) -> Option<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        let pid = Command::new("netstat")
            .args(["-ano", "-p", "tcp"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW：避免 GUI 主进程 spawn 控制台命令弹 Terminal 窗
            .output()
            .ok()
            .and_then(|o| {
                let text = String::from_utf8_lossy(&o.stdout);
                text.lines()
                    .find(|l| l.contains("LISTENING") && l.contains(&format!(":{port}")))
                    .and_then(|l| l.split_whitespace().last())
                    .and_then(|s| s.parse::<u32>().ok())
            })?;
        // tasklist /FO CSV /NH：首列即映像名（"orig-daemon.exe"）。
        // 中文 Windows 的输出含 GBK 字节 ⇒ lossy 转换，避免整段丢弃。
        let out = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .creation_flags(0x0800_0000)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let first = text
            .lines()
            .next()?
            .split(',')
            .next()?
            .trim()
            .trim_matches('"')
            .to_string();
        // 「没有运行的任务匹配指定标准」等本地化提示行不是映像名 ⇒ 判定不了。
        if first.is_empty() || !first.to_lowercase().ends_with(".exe") {
            return None;
        }
        let stem = std::path::Path::new(&first)
            .file_stem()?
            .to_string_lossy()
            .to_string();
        Some(stem.eq_ignore_ascii_case(DAEMON_BIN))
    }
    #[cfg(not(windows))]
    {
        use std::process::Command;
        let out = Command::new("lsof")
            .args(["-ti", &format!("tcp:{port}")])
            .output()
            .ok()?;
        let pid = String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()?
            .trim()
            .parse::<u32>()
            .ok()?;
        let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
        Some(comm.trim().eq_ignore_ascii_case(DAEMON_BIN))
    }
}

/// 杀掉占用指定端口的进程（Windows: taskkill /PID，其他: kill）。
fn kill_port_owner(port: u16) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        let out = Command::new("netstat")
            .args(["-ano", "-p", "tcp"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
        if let Ok(out) = out {
            // 中文 Windows 的 netstat 输出含 GBK 字节，用 lossy 转换避免整段丢弃
            let text = String::from_utf8_lossy(&out.stdout);
            let mut pids = std::collections::HashSet::new();
            for line in text.lines() {
                // 找 LISTENING 且本地端口匹配的行
                if line.contains("LISTENING") && line.contains(&format!(":{port}")) {
                    if let Some(pid) = line.split_whitespace().last() {
                        if let Ok(pid) = pid.parse::<u32>() {
                            pids.insert(pid);
                        }
                    }
                }
            }
            for pid in pids {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/F"])
                    .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                    .output();
            }
        }
    }
    #[cfg(not(windows))]
    {
        use std::process::Command;
        let out = Command::new("lsof")
            .args(["-ti", &format!("tcp:{port}")])
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if let Ok(pid) = line.trim().parse::<u32>() {
                    let _ = Command::new("kill").arg("-9").arg(pid.to_string()).output();
                }
            }
        }
    }
}

/// 前端命令：强制停止由本外壳管理的 daemon（未托管的不动）。
///
/// 常驻之后这条命令的语义收窄了：它只杀**本次运行由本壳拉起**的那一份。
/// 「把别人拉起的常驻引擎也停掉」是另一件事，走 `restart_daemon`（用户显式动作）。
#[tauri::command]
fn stop_daemon(state: tauri::State<'_, DaemonState>) -> Result<(), String> {
    let pid = state.pid.lock().unwrap().take();
    if let Some(pid) = pid {
        kill_pid(pid);
        shell_trace(&format!("[stop_daemon] killed pid={pid}"));
    }
    // BUG-1037：显式停止后暂停看门狗，避免刚停就被自动拉起（尊重用户意图）。
    *state
        .watchdog_pause_until
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + WATCHDOG_PAUSE_AFTER_EXPLICIT);
    shell_trace("[stop_daemon] watchdog paused for 30s");
    Ok(())
}

/// 前端命令：**重启引擎**（常驻引擎的显式出口）。
///
/// 为什么必须有（2026-11-02 常驻化）：引擎常驻后，「换一份引擎」不再是「重开 APP」的
/// 副作用 —— 壳退出不再带走 daemon，于是用户没有任何办法让新编译/新部署的引擎生效。
/// 这条命令就是那个出口：停掉当前监听者 → 用磁盘上的 exe 重新拉起 → 回报新身份。
///
/// 边界：这里杀的是**端口占用者**，不管它是谁拉起的（本壳 / 上一次的 APP / 手工起的）。
/// 这是用户按下按钮时的明确意图，与 `ensure_daemon` 的保守策略（判不出就不杀）不同 ——
/// 后者是自动路径，误杀代价不对称；前者是显式动作，不动才叫没做事。
#[tauri::command(async)]
fn restart_daemon(
    app: tauri::AppHandle,
    state: tauri::State<'_, DaemonState>,
) -> Result<serde_json::Value, String> {
    let _guard = state.spawn.lock().unwrap_or_else(|e| e.into_inner());
    let port = resolve_daemon_port(&app);
    if port_busy(port) {
        shell_trace(&format!("[restart_daemon] killing port owner on {port}"));
        kill_port_owner(port);
        wait_port_free(port);
    }
    *state.pid.lock().unwrap() = None;
    let (pid, actual) = spawn_daemon_detached(&app)?;
    *state.pid.lock().unwrap() = Some(pid);
    // BUG-1037：显式重启同样暂停看门狗，避免重启窗口内 daemon 短暂不可达时
    // watchdog 误判为崩溃又拉一次（虽然 spawn 锁会挡住重复 spawn，但语义上更干净）。
    *state
        .watchdog_pause_until
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + WATCHDOG_PAUSE_AFTER_EXPLICIT);
    shell_trace(&format!(
        "[restart_daemon] restarted on {actual} pid={pid}; watchdog paused 30s"
    ));
    Ok(daemon_report(&app, actual, true, Some(pid)))
}

/// BUG-1113：读取主窗置顶态。浏览器调试模式没有 Tauri 宿主，命令不会被调用。
#[tauri::command]
fn window_always_on_top(app: tauri::AppHandle) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.is_always_on_top().map_err(|e| e.to_string())
}

/// BUG-1113：切换主窗置顶态，回读真实结果而不是只回报「请求已发」。
#[tauri::command]
fn set_window_always_on_top(app: tauri::AppHandle, on_top: bool) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.set_always_on_top(on_top).map_err(|e| e.to_string())?;
    win.is_always_on_top().map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// orig-tg sidecar（Telegram REST 服务，9877）：与 daemon 同模式由外壳托管。
// 凭证存 appDataDir/tg/config.json（APP 内配置一次，无需手动环境变量）；
// session/store/下载目录固定在 appDataDir/tg/ 下。
// ---------------------------------------------------------------------------

/// orig-tg 启动配置（APP 数据目录内，UI 配置一次）。
#[derive(serde::Serialize, serde::Deserialize)]
struct TgLaunchConfig {
    api_id: String,
    api_hash: String,
    #[serde(default = "default_tg_proxy")]
    proxy: String,
}

fn default_tg_proxy() -> String {
    "socks5://127.0.0.1:7897".into()
}

fn tg_config_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("tg")
        .join("config.json"))
}

/// 读取配置；文件不存在返回 None（= 未配置，前端出配置表单）。
///
/// 桌面壳自 BUG-178 起不再自己拉起/杀死 orig-tg（进程生命周期归 daemon），
/// setup 阶段暂时没有调用点；保留它是配置读写的另一半（写侧 `write_tg_config`），
/// 免得下次要读时又去重拼一遍路径口径。
#[allow(dead_code)]
fn read_tg_config(app: &tauri::AppHandle) -> Result<Option<TgLaunchConfig>, String> {
    let path = tg_config_path(app)?;
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| e.to_string())
}

fn write_tg_config(app: &tauri::AppHandle, cfg: &TgLaunchConfig) -> Result<(), String> {
    let path = tg_config_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// 前端命令：保存 Telegram 凭证（api_id / api_hash / 代理）。
///
/// **桌面壳不再自己拉起或杀死 orig-tg**（BUG-178）：进程生命周期归 daemon 独占 ——
/// 两个主人会互相 kill（壳的 `kill_port_owner` 曾直接杀掉 daemon 拉起的实例），
/// 而「谁去重启它」也就成了留给用户点的按钮，那是把系统的失职外包给用户。
///
/// 这里只做两件事：写 `tg/config.json`，然后请 daemon 重启它托管的实例
/// （凭证只在 orig-tg **启动时**读取，不重启等于改了个寂寞）。daemon 不在跑时
/// 只写文件 —— 它下次启动自然会带上新凭证。
#[tauri::command]
fn tg_save_config(
    app: tauri::AppHandle,
    api_id: String,
    api_hash: String,
    proxy: String,
) -> Result<serde_json::Value, String> {
    if api_id.trim().is_empty() || api_hash.trim().is_empty() {
        return Err("api_id / api_hash is empty".into());
    }
    write_tg_config(
        &app,
        &TgLaunchConfig {
            api_id: api_id.trim().into(),
            api_hash: api_hash.trim().into(),
            proxy: if proxy.trim().is_empty() {
                default_tg_proxy()
            } else {
                proxy.trim().into()
            },
        },
    )?;
    let port = resolve_daemon_port(&app);
    if !daemon_alive_on(port) {
        return Ok(
            serde_json::json!({ "saved": true, "restarted": false, "reason": "daemon-not-running" }),
        );
    }
    match http_post("/api/tg/restart", port) {
        Ok(resp) => {
            let status = resp.lines().next().unwrap_or("").trim().to_string();
            // 409 = 插件未启用：凭证已存，启用开关时会带上。
            Ok(serde_json::json!({ "saved": true, "restarted": true, "daemon": status }))
        }
        Err(e) => Ok(serde_json::json!({ "saved": true, "restarted": false, "reason": e })),
    }
}

/// 壳层日志目录（**持久、可找、可交付**）。
///
/// `%TEMP%` 里的 trace 会被清理工具/重启丢掉，也没有「日志目录」这种入口语义。
/// 这里与引擎日志同址：`%APPDATA%\com.origadmin.orighub\logs`（daemon 的
/// app_data_dir 就是它），于是「引擎日志 + 壳层日志 + 前端面包屑」在一处可查。
fn shell_log_dir() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("APPDATA")?;
    let dir = std::path::PathBuf::from(base)
        .join("com.origadmin.orighub")
        .join("logs");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// 追加若干行到指定目录下的文件（可注入目录，便于单测不碰真实日志）。
fn append_lines_in(dir: &std::path::Path, file: &str, lines: &[String]) {
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(file))
    {
        for line in lines {
            let _ = writeln!(f, "{line}");
        }
    }
}

/// 追加若干行到日志目录下的指定文件（尽力而为：日志失败绝不打断主流程）。
fn append_log_lines(file: &str, lines: &[String]) {
    if let Some(dir) = shell_log_dir() {
        append_lines_in(&dir, file, lines);
    }
}

/// 前端面包屑落盘（BUG-627）。
///
/// 前端把 `lib/appTrace.ts` 的环形缓冲按批送来 —— 崩溃现场的最后若干条动作
/// （播放哪一集、seek 到哪、卡在哪个事件）由此进文件。命令名刻意与日志同义，
/// 便于 `grep append_client_log` 找到唯一写入口。
#[tauri::command]
fn append_client_log(lines: Vec<String>) -> Result<String, String> {
    if lines.is_empty() {
        return Ok("empty".into());
    }
    append_log_lines("shell-client.log", &lines);
    Ok(format!("{} lines", lines.len()))
}

/// 装崩溃留痕（BUG-627）：panic 钩子 + 修复前「什么都不留」的取证背景。
///
/// 用户 2026-10-31 报「APP 播放视频时崩溃」，查遍 CrashDumps / Windows 应用日志 /
/// 引擎日志**零痕迹**：release 是 GUI 子系统（stderr 被丢弃），panic 也被
/// `windows_subsystem` 一起吞掉，于是「崩了」这件事在机器上不可证明。
/// 钩子把 panic 消息 + 位置 + 精简回溯写进 `logs/shell-panic.log`，并在控制台
/// （dev）保留原始钩子的输出，不改变 dev 体验。
fn install_crash_hooks() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".into());
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string panic payload>".into()
        };
        let bt = std::backtrace::Backtrace::force_capture();
        let lines = vec![
            format!("[{stamp}] PANIC at {location}: {msg}"),
            format!("[{stamp}] backtrace:\n{bt}"),
        ];
        append_log_lines("shell-panic.log", &lines);
        shell_trace(&format!("[shell] PANIC at {location}: {msg}"));
        prev(info);
    }));
}

/// 桌面壳入口：装托盘、起 daemon、注册命令。
///
/// TG 配置读写提成独立函数（`read_tg_config` / `write_tg_config` / `tg_save_config`），
/// 好让 `setup` 阶段也能直接调用（BUG-094）。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    run_t0();
    // BUG-446：release 壳「打开即无响应、WebView2 进程从未创建」在壳侧**完全不可观测**
    // （GUI 子系统丢弃 stderr，挂起时连一行日志都没有）。这两条 trace 是**判定边界**：
    //   有 `run() entered` 但**没有** `setup hook entered` ⇒ 主线程卡在
    //   `WebViewWindowBuilder::build()` 的 webview 创建里（tauri 2.11.5 在 setup
    //   **之前**创建配置窗口，见 `tauri::app::setup`）—— 即 WebView2 环境初始化，
    //   与本文件后续的 setup/托盘代码无关；反之则卡在启动更早的阶段。
    shell_trace("[shell] run() entered; building tauri app (windows are created before setup)");
    // BUG-627：先装崩溃钩子再建窗口 —— WebView2 环境初始化 panic 也要能被写下来。
    install_crash_hooks();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_single_instance::init(|app, _args, _cwd| {
                // 二次启动：聚焦已有主窗口
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }),
        )
        .manage(DaemonState {
            pid: Mutex::new(None),
            spawn: Mutex::new(()),
            watchdog_pause_until: Mutex::new(None),
        })
        .setup(|app| {
            // BUG-446：能走到这里 = webview 已创建成功（tauri 先建窗口再跑 setup）。
            // 连它都没打印 ⇒ 挂起点在 WebView2 环境初始化，不在下面的托盘/命令注册。
            shell_trace(&format!(
                "[shell] setup hook entered (webview created) (+{}ms; webview creation took this long) ; app_local_data_dir={:?}",
                since_run_ms(),
                app.path().app_local_data_dir().ok()
            ));
            // 系统托盘：显示主窗 / 退出
            use tauri::menu::{Menu, MenuItem};
            let show = MenuItem::with_id(app, "show", "显示 Orig Hub", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let _tray = tauri::tray::TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;
            let _ = _tray;
            shell_trace(&format!(
                "[shell] setup complete (tray built) (+{}ms)",
                since_run_ms()
            ));
            // ★ BUG-654（2026-10-31）：后端就绪不得等前端挂载。trace 实证 daemon 唯一的
            // 触发点是前端 `MainLayout` 挂载后的 `ensureDaemonReady()` ⇒ daemon 启动时间
            // = webview 冷启动时间（本机实测 20s+），daemon 本体其实 306ms 就绪。
            // 修复：setup（托盘建完）就拉起 daemon，与 webview 加载**并行**；前端调用
            // 保留为幂等兜底（`ensure_daemon` 复用语义不变，BUG-487 闸门天然串行化两者）。
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    shell_trace(&format!(
                        "[shell] early ensure_daemon kicked at +{}ms (parallel to webview load)",
                        since_run_ms()
                    ));
                    let st = handle.state::<DaemonState>();
                    match ensure_daemon(handle.clone(), st) {
                        Ok(v) => shell_trace(&format!(
                            "[shell] early ensure_daemon done at +{}ms: {v}",
                            since_run_ms()
                        )),
                        Err(e) => shell_trace(&format!(
                            "[shell] early ensure_daemon FAILED at +{}ms: {e}",
                            since_run_ms()
                        )),
                    }
                });
            }

            // BUG-1037：常驻看门狗，APP 存活期持续保活 daemon（用户裁定「保活是 APP 的基础」）。
            // 与 early ensure_daemon 并行启动：后者负责首发拉起，watchdog 负责运行期自愈。
            // watchdog 首轮要等 WATCHDOG_POLL（5s），天然不与冷启动抢 spawn 锁。
            spawn_daemon_watchdog(app.handle().clone());
            shell_trace(&format!(
                "[shell] daemon watchdog spawned at +{}ms",
                since_run_ms()
            ));

            Ok(())
        })
        .on_window_event(|app, event| {
            // BUG-452（2026-10-27 用户截图）：作为下载工具，点 X / 标题栏关闭应「最小化到托盘」，
            // 下载继续、托盘常驻、daemon 不杀。原实现缺 CloseRequested 处理 ⇒ 关最后窗口即
            // app.exit、托盘销毁、daemon 变孤儿（见 roadmap T-1「关窗不退出」）。
            //
            // 处理：拦截关闭、改 hide —— 进程不退出，前端与 daemon sidecar 继续存活。
            // 真正退出只走托盘「退出」菜单（app.exit(0) ⇒ RunEvent::ExitRequested，
            // 由 tauri-plugin-shell 的退出处理器杀掉托管的 sidecar）。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
                shell_trace(
                    "[on_window_event] CloseRequested → prevent_close + hide (tray resident, downloads continue)",
                );
            }
        })
        .invoke_handler(tauri::generate_handler![
            daemon_status,
            ensure_daemon,
            stop_daemon,
            restart_daemon,
            window_always_on_top,
            set_window_always_on_top,
            tg_save_config,
            shell_probe,
            open_path_trusted,
            append_client_log
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // BUG-627：退出必须留痕。原实现 `.run(ctx)` 在 EventLoop 结束后直接返回，
    // 「正常退出 / 托盘退出 / 崩溃前退出」在日志上完全一样 —— 崩因无从判断。
    app.run(|_handle, event| match event {
        tauri::RunEvent::ExitRequested { code, .. } => {
            shell_trace(&format!("[shell] ExitRequested code={code:?}"));
        }
        tauri::RunEvent::Exit => {
            shell_trace("[shell] event loop exit (process about to end)");
            append_log_lines(
                "shell-exit.log",
                &[format!(
                    "[{}] clean exit",
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0)
                )],
            );
        }
        tauri::RunEvent::WindowEvent { label, event, .. } => {
            if let tauri::WindowEvent::Destroyed = event {
                shell_trace(&format!("[shell] window destroyed: {label}"));
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod watchdog_tests {
    use super::*;

    /// BUG-1037 判据：连续失败达到阈值才恢复；不足阈值不动。
    #[test]
    fn recover_only_after_consecutive_threshold() {
        for n in 0..WATCHDOG_FAIL_THRESHOLD {
            assert!(
                !watchdog_should_recover(n, false),
                "连续失败 {n} 次未达阈值 {WATCHDOG_FAIL_THRESHOLD}，不得恢复（抗抖动）"
            );
        }
        assert!(
            watchdog_should_recover(WATCHDOG_FAIL_THRESHOLD, false),
            "连续失败达到阈值、且未被暂停，必须恢复"
        );
        assert!(
            watchdog_should_recover(WATCHDOG_FAIL_THRESHOLD + 2, false),
            "超过阈值仍须恢复"
        );
    }

    /// BUG-1237 判据：只有 owner 确知 + stale 才替换；判不出（None）不杀是铁律。
    #[test]
    fn stale_replacement_only_when_owner_known() {
        assert!(
            should_replace_stale(Some(true), Some(true)),
            "确知本项目 daemon 且 exe 更新 ⇒ 必须替换"
        );
        assert!(
            should_replace_stale(Some(false), Some(true)),
            "确知非本项目 daemon 且 exe 更新 ⇒ 也必须替换"
        );
        assert!(
            !should_replace_stale(None, Some(true)),
            "判不出 owner ⇒ 不杀（三态纪律）"
        );
        assert!(
            !should_replace_stale(Some(true), None),
            "stale 判不出 ⇒ 不杀"
        );
        assert!(
            !should_replace_stale(Some(true), Some(false)),
            "非 stale 健康实例 ⇒ 复用，不误杀"
        );
    }

    /// 反向证伪：显式 stop/restart 的暂停窗口内，即便连续失败也不许恢复
    /// （否则与用户意图对着干）。这条若不成立 = 会误拉起刚被用户停掉的服务。
    #[test]
    fn paused_never_recovers_even_at_threshold() {
        assert!(
            !watchdog_should_recover(WATCHDOG_FAIL_THRESHOLD, true),
            "暂停窗口内不得恢复（反向证伪：改成 true 即 FAIL）"
        );
        assert!(
            !watchdog_should_recover(WATCHDOG_FAIL_THRESHOLD + 10, true),
            "暂停窗口内、失败再多也不得恢复"
        );
    }

    /// BUG-1260 牙齿：orig-tg 的 `{"status":"ok"}` 不得冒充 daemon。
    #[test]
    fn tg_health_must_not_count_as_daemon() {
        let tg = serde_json::json!({ "status": "ok" });
        let daemon = serde_json::json!({
            "status": "ok", "version": "0.1.0", "build": "abc", "startedAt": 1796312837000u64
        });
        assert!(
            !health_identifies_daemon(&tg),
            "orig-tg 只有 status=ok，不得判为 daemon"
        );
        assert!(
            health_identifies_daemon(&daemon),
            "daemon 身份三字段齐全必须判活"
        );
        let mut no_build = daemon.clone();
        no_build.as_object_mut().unwrap().remove("build");
        assert!(
            !health_identifies_daemon(&no_build),
            "缺 build 不得冒充 daemon"
        );
    }

    /// BUG-1260 牙齿：旧 daemon 的 startedAt 早于本次 spawn ⇒ 不算就绪。
    #[test]
    fn old_daemon_must_not_satisfy_new_spawn() {
        let spawned = 1796312837000u64;
        assert!(daemon_started_after_spawn(Some(spawned + 50), spawned));
        assert!(!daemon_started_after_spawn(Some(spawned - 5000), spawned));
        assert!(!daemon_started_after_spawn(None, spawned));
    }
}

#[cfg(test)]
mod crash_trace_tests {
    use super::*;

    /// BUG-627 判据 1 的机器可核部分：日志行必须真的落盘、而且是**追加**（不能覆盖
    /// 上一次崩溃的记录 —— 覆盖等于没有留痕）。
    #[test]
    fn append_lines_in_appends_and_creates() {
        let dir = std::env::temp_dir().join(format!("orighub-trace-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        append_lines_in(&dir, "shell-client.log", &["first".to_string()]);
        append_lines_in(&dir, "shell-client.log", &["second".to_string()]);
        let body = std::fs::read_to_string(dir.join("shell-client.log")).expect("read back");
        assert_eq!(body, "first\nsecond\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
