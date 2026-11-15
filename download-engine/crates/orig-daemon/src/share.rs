//! 局域网只读共享服务（M5，规格 `docs/design/specs/feature-share.md`）。
//!
//! **两级启用（D12=A / 09-revision §4）**：
//!  - 第一级「服务」= 本模块：总开关、绑定网卡/端口、访问令牌、访问记录。
//!    关 = 端口立即不监听（独立 listener 的 task 被 abort，listener 随之 drop，
//!    `netstat` 可证）。
//!  - 第二级「共享目标」（库/剧集/标签/条目集各自独立令牌、二维码、有效期）
//!    属 M6 / BUG-303，**本模块不实现**，也不得在 UI 里画成可点的假控件。
//!
//! **安全口径（04-api-contracts §6）**：
//!  - 只读面挂在**独立 listener**，只绑用户显式选择的网卡 IP，绝不默认 0.0.0.0；
//!  - `/s/*` 任意路径无/错令牌一律 401，且不泄露条目是否存在；
//!  - 只注册 GET / HEAD，写方法 405；越出 `allowed_roots` 的 path → 404；
//!  - 管理面 `/api/share/*` 仍挂主 router（环回 + 主 token 鉴权），不暴露到局域网；
//!  - 完整令牌只在 `POST /api/share/token/rotate` 回显一次，status 只回掩码。
//!
//! **投递复用**：`/s/items/:id/raw` 走 `orig_media::routes::serve_local_file`
//! 同一函数（Range/206/ETag/MIME/背压全部同源，AGENTS.md §5 D5），
//! 路径解析走 `cache::resolve_managed_path` 的受管根守卫（BUG-323/420/421/772）。

use std::collections::VecDeque;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, Request, State};
use axum::http::{
    header::{ACCEPT, AUTHORIZATION, CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, LOCATION},
    HeaderMap, StatusCode,
};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::firewall::{self, FirewallStatus};
use crate::zip_stream::{zip_stream, ZipEntry};
use crate::state::AppState;

const DEFAULT_PORT: u16 = 8080;
const MAX_EVENTS: usize = 500;
/// 访客页默认每页条数 / 上限（BUG-1025：分页取代「前 500 项」的自我免责）。
const DEFAULT_PAGE_SIZE: u32 = 24;
const MAX_PAGE_SIZE: u32 = 100;
/// 打包下载一次最多打多少集：防止一次请求把整库拖进来（剧集真实集数远小于此）。
const MAX_ZIP_ENTRIES: u32 = 2000;
/// 访客站「文件分类」的合法取值 —— 顺序即页面导航顺序，与
/// `orig_media::media::ItemQuery.kind` 的域逐字一致（BUG-1029）。
///
/// 分类之间**互斥且不重叠**：剧集内的分集归「剧集」这一个分类，
/// 只有**未归入任何剧集**的内容才会出现在这四个分类里。
const FILE_KINDS: [&str; 4] = ["video", "photo", "audio", "file"];

/// 局域网访客真正能看的页面（自包含，无外链）。`/s/` 与 `/s/browse`（浏览器访问）
/// 都落到它：先给令牌输入框，令牌正确后由页面自己拉 `/s/browse` 的 JSON 渲染列表。
const SHARE_PAGE: &str = include_str!("share_page.html");

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 共享配置（持久化到 `<data_dir>/share.json`）。`enabled` 也持久化：
/// 用户显式开启过就会跨重启恢复，但恢复失败（网卡已消失/端口被占）必须
/// 如实置回 false，绝不假绿（规格 §6「enabled 的判据是 listener 真的 LISTENING」）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareConfig {
    #[serde(default)]
    pub bind_interface: Option<String>,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_roots")]
    pub allowed_roots: Vec<String>,
    #[serde(default)]
    pub enabled: bool,
    /// 完整令牌只落这里，永不进 status / 日志。
    #[serde(default)]
    pub token: String,
    /// rotate 的墙钟；`None` = 从未轮换过（老配置没有这一列）。
    #[serde(default)]
    pub token_last_rotated_at: Option<i64>,
}

fn default_port() -> u16 {
    DEFAULT_PORT
}
fn default_roots() -> Vec<String> {
    vec!["library".to_string()]
}

impl Default for ShareConfig {
    fn default() -> Self {
        Self {
            bind_interface: None,
            port: DEFAULT_PORT,
            allowed_roots: default_roots(),
            enabled: false,
            token: String::new(),
            token_last_rotated_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AccessEvent {
    pub time: i64,
    pub ip: String,
    pub path: String,
    pub status: u16,
}

/// 运行期共享状态。`server` 持有独立 axum 服务的 JoinHandle；
/// abort 即 drop 掉被 task 独占的 `TcpListener` ⇒ 端口立即释放，
/// 「停用」不需要额外 kill，也不会有 graceful shutdown 的端口滞留窗口。
pub struct ShareState {
    pub cfg: RwLock<ShareConfig>,
    pub events: Mutex<VecDeque<AccessEvent>>,
    server: Mutex<Vec<tokio::task::JoinHandle<()>>>,
    /// **唯一**对外地址 `http://<网卡IP>:<port>/s/`（BUG-1026）。
    ///
    /// 曾经额外给一个 `127.0.0.1` 地址并标成「本机地址」，但 192.168.x.x 对本机
    /// 同样可达 —— 两个地址不带来任何可达性，只制造「到底该把哪个发给别人」的歧义。
    url: RwLock<Option<String>>,
    /// 当前真正 bind 成功的地址（用户选定网卡 IP，BUG-1016）。判据是「socket 在监听」
    /// 而不是「配置里写了哪个 IP」——配置可以只改了一半、bind 也可能失败。
    bound_addr: RwLock<Option<SocketAddr>>,
    /// Windows 入站放行的真实结局（BUG-1023）。只在监听期间有值：没监听就没有端口可放行。
    firewall: RwLock<Option<FirewallStatus>>,
    last_enabled_at: AtomicU64,
    token_last_rotated_at: AtomicU64,
    active_connections: AtomicU64,
}

impl ShareState {
    pub fn new() -> Self {
        let mut cfg = load_config();
        if cfg.token.is_empty() {
            // 首次运行只放内存，**不写盘**：共享默认关闭，令牌在用户真正启用
            // （apply）或轮换（rotate_token）时才随配置一起持久化。这样单测构造
            // AppState 不会往真实 APPDATA 里留文件。
            cfg.token = new_token();
        }
        let rotated = cfg.token_last_rotated_at.unwrap_or(0).max(0) as u64;
        Self {
            cfg: RwLock::new(cfg),
            events: Mutex::new(VecDeque::with_capacity(MAX_EVENTS)),
            server: Mutex::new(Vec::new()),
            url: RwLock::new(None),
            bound_addr: RwLock::new(None),
            firewall: RwLock::new(None),
            last_enabled_at: AtomicU64::new(0),
            token_last_rotated_at: AtomicU64::new(rotated),
            active_connections: AtomicU64::new(0),
        }
    }

    /// 判据是「任一服务 task 还活着」，不是「配置里写了 enabled」。
    pub fn is_listening(&self) -> bool {
        self.server
            .lock()
            .map(|g| g.iter().any(|h| !h.is_finished()))
            .unwrap_or(false)
    }

    /// 目标地址与当前监听地址一致时无需 rebind（BUG-1016）。
    /// `onSave` 只改配置、不改启用状态，旧实现仍会 stop+bind 同一地址，
    /// 而 abort 未 await 的旧 socket 尚未释放 ⇒ WSAEADDRINUSE(10048)。
    fn listening_on(&self, ip: IpAddr, port: u16) -> bool {
        if !self.is_listening() {
            return false;
        }
        let bound = self.bound_addr.read().map(|g| *g).unwrap_or(None);
        !Self::needs_rebind(bound, true, ip, port)
    }

    /// 是否需要重新 bind（BUG-1016）。`listening` 为 false 必 rebind；
    /// `bound` 为当前已监听地址，与目标 (ip,port) 任一不同即需 rebind。
    fn needs_rebind(bound: Option<SocketAddr>, listening: bool, ip: IpAddr, port: u16) -> bool {
        if !listening {
            return true;
        }
        match bound {
            Some(a) => a.ip() != ip || a.port() != port,
            None => true,
        }
    }

    /// 配置快照（poison 容忍，同 `AppState::cfg()` 的理由：读路径不该因一次
    /// 无关的持锁 panic 集体 500）。
    pub fn cfg_snapshot(&self) -> ShareConfig {
        self.cfg
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn status_json(&self) -> Value {
        let cfg = self.cfg_snapshot();
        let listening = self.is_listening();
        let url = self.url.read().map(|g| g.clone()).unwrap_or(None);
        let listener = if listening {
            Some(json!({
                "ip": cfg.bind_interface.clone().unwrap_or_default(),
                "port": cfg.port,
            }))
        } else {
            None
        };
        let last_enabled = self.last_enabled_at.load(Ordering::SeqCst);
        let rotated = self.token_last_rotated_at.load(Ordering::SeqCst);
        let firewall = if listening { self.firewall_json() } else { None };
        json!({
            "enabled": listening,
            "listener": listener,
            // BUG-1026：只出**一个**地址。本机与局域网用同一个 URL。
            "url": if listening { url } else { None::<String> },
            "firewall": firewall,
            "last_enabled_at": if last_enabled > 0 { Some(last_enabled) } else { None::<u64> },
            "token_last_rotated_at": if rotated > 0 { Some(rotated) } else { None::<u64> },
            "token_mask": mask_token(&cfg.token),
            "active_connections": self.active_connections.load(Ordering::SeqCst),
        })
    }

    pub fn config_json(&self) -> Value {
        let cfg = self.cfg_snapshot();
        json!({
            "bind_interface": cfg.bind_interface,
            "port": cfg.port,
            "allowed_roots": cfg.allowed_roots,
        })
    }

    pub fn token(&self) -> String {
        self.cfg.read().map(|c| c.token.clone()).unwrap_or_default()
    }

    pub fn rotate_token(&self) -> Result<String, String> {
        let fresh = new_token();
        let ts = now_secs();
        {
            let mut cfg = self
                .cfg
                .write()
                .map_err(|_| "share config lock poisoned".to_string())?;
            cfg.token = fresh.clone();
            cfg.token_last_rotated_at = Some(ts);
            save_config(&cfg)?;
        }
        self.token_last_rotated_at.store(ts as u64, Ordering::SeqCst);
        Ok(fresh)
    }

    /// 写配置并（按 `enabled`）同步 listener 状态。返回可直接下发的 status。
    /// 启用失败 / 落盘失败都必须回滚到「未监听 + enabled=false」，禁止假绿。
    pub async fn apply(
        &self,
        st: Arc<AppState>,
        put: ShareConfigPut,
    ) -> Result<Value, String> {
        // 先算「目标配置」，不改状态；校验失败不动任何东西。
        // 下面的字段会被逐个 move 出 put，所以布尔判据要提前取。
        let has_explicit_port = put.has_explicit_port();
        let was_listening = self.is_listening();
        let mut target = self.cfg_snapshot();
        if let Some(v) = put.bind_interface {
            target.bind_interface = if v.trim().is_empty() {
                None
            } else {
                Some(v.trim().to_string())
            };
        }
        if let Some(p) = put.port {
            if p == 0 {
                return Err("port must be > 0".to_string());
            }
            target.port = p;
        }
        if let Some(roots) = put.allowed_roots {
            if roots.is_empty() {
                return Err("allowed_roots must not be empty".to_string());
            }
            target.allowed_roots = roots;
        }
        let want_enabled = put.enabled.unwrap_or(target.enabled);
        // 校验单独抽出成纯函数：单测能直接证「启用必须显式网卡 + 非通配 IP」，
        // 不必真的起 listener / 构造完整 AppState。
        let bind_ip = validate_enable(
            &target,
            want_enabled,
            has_explicit_port,
            was_listening,
        )?;

        if let Some(parsed) = bind_ip {
            if self.listening_on(parsed, target.port) {
                // 已在完全相同地址监听，无需 stop+bind —— 否则 abort 未 await 的旧
                // socket 尚未释放，Windows 上紧接的 rebind 命中 WSAEADDRINUSE(10048)。
                target.enabled = true;
                self.last_enabled_at
                    .store(now_secs() as u64, Ordering::SeqCst);
            } else {
                self.start_listener(st.clone(), parsed, target.port).await?;
                target.enabled = true;
                self.last_enabled_at
                    .store(now_secs() as u64, Ordering::SeqCst);
            }
        } else {
            self.stop_listener().await;
            target.enabled = false;
        }

        // 端口真的开了就把入站放行掉（用户已批准自动提权，BUG-1023）。
        // 首次开启才 ensure（可能弹一次 UAC），已开启时只 probe，免得每次「保存设置」都摸一遍。
        if target.enabled {
            self.refresh_firewall(target.port, !was_listening).await;
        }

        let persisted = {
            let mut cfg = self
                .cfg
                .write()
                .map_err(|_| "share config lock poisoned".to_string())?;
            *cfg = target.clone();
            save_config(&cfg)
        };
        if let Err(e) = persisted {
            // 落盘失败却已经开监听 = 重启后状态分叉，必须当场回滚。
            if want_enabled {
                self.stop_listener().await;
                if let Ok(mut cfg) = self.cfg.write() {
                    cfg.enabled = false;
                    let _ = save_config(&cfg);
                }
            }
            return Err(e);
        }
        Ok(self.status_json())
    }

    /// 起一个只读 server（绑定给定 listener），返回其 JoinHandle。
    fn spawn_server(
        &self,
        st: Arc<AppState>,
        listener: tokio::net::TcpListener,
    ) -> tokio::task::JoinHandle<()> {
        // ConnectInfo 必须靠 into_make_service_with_connect_info 注入；
        // 少了这一层，share_auth 里的 peer IP 会恒为 "unknown"。
        let make_service =
            readonly_router(st).into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, make_service).await {
                eprintln!("[daemon] share readonly listener stopped: {e}");
            }
        })
    }

    /// 绑定指定网卡 IP 并启动只读面。失败时保持「未监听」，由调用方回滚 enabled。
    /// 入口先 `stop_listener().await`：await 旧任务真正结束 ⇒ 独占的 TcpListener
    /// 完成 drop ⇒ 端口立即释放，避免 rebind 命中 WSAEADDRINUSE(10048)。
    ///
    /// **只绑一个地址**（BUG-1026）：用户选定的网卡 IP。192.168.x.x 对本机同样可达，
    /// 再绑一个 `127.0.0.1` 只会让「发哪个地址」变成一个必须回答的问题。
    async fn start_listener(
        &self,
        st: Arc<AppState>,
        ip: IpAddr,
        port: u16,
    ) -> Result<(), String> {
        self.stop_listener().await;
        let addr = SocketAddr::new(ip, port);
        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .map_err(|e| format!("bind {addr} failed: {e}"))?;
        let handle = self.spawn_server(st, listener);
        *self
            .server
            .lock()
            .map_err(|_| "share server lock poisoned".to_string())? = vec![handle];

        let display_ip = match ip {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => format!("[{v6}]"),
        };
        // 指向**真实存在**的页面，不是 `/s/browse`（那是 JSON 接口：浏览器打开
        // 未带令牌只会拿到空 401 的空白页 —— 用户看到的就是「打不开、没有任何验证窗口」，
        // BUG-1023）。`/s/` 自带令牌输入框，未授权也有画面。
        *self
            .url
            .write()
            .map_err(|_| "share url lock poisoned".to_string())? =
            Some(format!("http://{display_ip}:{port}/s/"));
        *self
            .bound_addr
            .write()
            .map_err(|_| "share bound_addr lock poisoned".to_string())? = Some(addr);
        Ok(())
    }

    /// 问一次防火墙：`ensure=true` 会尝试放行（可能弹一次 UAC），`false` 只探测。
    /// 必须 `spawn_blocking`：UAC 要等人点，不能占着 async 工作线程。
    async fn refresh_firewall(&self, port: u16, ensure: bool) {
        let res = tokio::task::spawn_blocking(move || {
            if ensure {
                firewall::ensure_inbound(port)
            } else {
                firewall::probe(port)
            }
        })
        .await;
        if let Ok(fw) = res {
            if let Ok(mut g) = self.firewall.write() {
                *g = Some(fw);
            }
        }
    }

    fn firewall_json(&self) -> Option<Value> {
        self.firewall
            .read()
            .ok()
            .and_then(|g| g.as_ref().and_then(|f| serde_json::to_value(f).ok()))
    }

    /// 带令牌的直达链接：用户点一次就能把地址发给手机，访客不用手抄 32 位令牌。
    pub fn invite_url(&self) -> Option<String> {
        let url = self.url.read().ok().and_then(|g| g.clone())?;
        Some(format!("{url}?token={}", self.token()))
    }

    /// 关闭只读面：abort 全部任务并 **await** 其结束，让独占的 TcpListener 完成
    /// drop、端口立即释放（BUG-1016：光 abort 不 await ⇒ Windows rebind 10048）。
    async fn stop_listener(&self) {
        let handles = if let Ok(mut guard) = self.server.lock() {
            std::mem::take(&mut *guard)
        } else {
            Vec::new()
        };
        for h in handles {
            h.abort();
            let _ = h.await;
        }
        if let Ok(mut url) = self.url.write() {
            *url = None;
        }
        if let Ok(mut a) = self.bound_addr.write() {
            *a = None;
        }
        // 没监听就没有端口可放行，状态随之归零（否则会残留一个「已放行」的假读数）。
        if let Ok(mut fw) = self.firewall.write() {
            *fw = None;
        }
    }

    fn record(&self, ip: &str, path: &str, status: u16) {
        if let Ok(mut ev) = self.events.lock() {
            if ev.len() >= MAX_EVENTS {
                ev.pop_front();
            }
            ev.push_back(AccessEvent {
                time: now_secs(),
                ip: ip.to_string(),
                path: path.to_string(),
                status,
            });
        }
    }

    pub fn events_json(&self, limit: usize) -> Value {
        let ev = self
            .events
            .lock()
            .map(|g| {
                g.iter()
                    .rev()
                    .take(limit.min(MAX_EVENTS))
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        json!({ "events": ev })
    }

    /// 进程启动时的恢复：上次显式开启过则尝试重新监听；网卡消失/端口占用时
    /// 如实把 enabled 置回 false（不假绿）。
    pub async fn restore(&self, st: Arc<AppState>) {
        let (enabled, ip, port) = {
            let cfg = self.cfg_snapshot();
            (cfg.enabled, cfg.bind_interface.clone(), cfg.port)
        };
        if !enabled {
            return;
        }
        let Some(ip) = ip else {
            self.mark_disabled();
            return;
        };
        let Ok(parsed) = ip.parse::<IpAddr>() else {
            self.mark_disabled();
            return;
        };
        if parsed.is_unspecified() || self.start_listener(st, parsed, port).await.is_err() {
            self.mark_disabled();
        } else {
            self.last_enabled_at
                .store(now_secs() as u64, Ordering::SeqCst);
            // 重启后端口还在，但防火墙规则可能是上次被拒/被清掉的：这里只探测，
            // 不主动弹 UAC（进程启动不该偷袭用户）；缺规则由界面引导一次点击补上。
            self.refresh_firewall(port, false).await;
        }
    }

    fn mark_disabled(&self) {
        if let Ok(mut cfg) = self.cfg.write() {
            cfg.enabled = false;
            let _ = save_config(&cfg);
        }
    }
}

fn mask_token(token: &str) -> String {
    let tail: String = token.chars().rev().take(4).collect::<String>().chars().rev().collect();
    format!("••••••••{tail}")
}

fn config_path() -> PathBuf {
    crate::state::tg_data_dir().join("share.json")
}

fn load_config() -> ShareConfig {
    std::fs::read_to_string(config_path())
        .ok()
        .and_then(|s| serde_json::from_str::<ShareConfig>(&s).ok())
        .unwrap_or_default()
}

fn save_config(cfg: &ShareConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("create share config dir failed: {e}"))?;
    }
    let text = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("serialize share config failed: {e}"))?;
    std::fs::write(&path, text).map_err(|e| format!("write share config failed: {e}"))
}

fn new_token() -> String {
    // uuid v4 去横线，32 位十六进制；够作局域网只读访问令牌。
    uuid::Uuid::new_v4().simple().to_string()
}

/// 只接受本机真实网卡上的 IP。网卡探测本身失败时返回空列表 ⇒ 不额外阻断
/// （`is_unspecified` 与「显式 IP」两道硬闸门仍在）。
fn selectable_interfaces() -> Vec<(String, String)> {
    let all = orig_net::list_all_adapters().unwrap_or_default();
    all.into_iter()
        .filter_map(|a| {
            let ip = a.ip?;
            if ip.is_unspecified() || ip.is_loopback() {
                return None;
            }
            Some((a.name, ip.to_string()))
        })
        .collect()
}

/// 启用前的**纯**校验（无 IO、无副作用）。返回 `Some(ip)` = 可以起 listener。
///
/// 04-api-contracts §6.1：启用必须同时显式给出网卡 IP 与端口；缺一即拒绝，
/// 绝不退化成默认绑 0.0.0.0。非启用态（停用 / 只改配置）不要求网卡。
fn validate_enable(
    cfg: &ShareConfig,
    want_enabled: bool,
    has_explicit_port: bool,
    listening: bool,
) -> Result<Option<IpAddr>, String> {
    if !want_enabled {
        return Ok(None);
    }
    let ip = cfg.bind_interface.clone().ok_or_else(|| {
        "bind_interface is required when enabling (no implicit 0.0.0.0)".to_string()
    })?;
    let parsed: IpAddr = ip
        .parse()
        .map_err(|_| format!("bind_interface must be an IP address, got {ip:?}"))?;
    if parsed.is_unspecified() {
        return Err("bind_interface must be a specific NIC IP, not 0.0.0.0/::".to_string());
    }
    if !is_local_nic_ip(&parsed) {
        return Err(format!(
            "bind_interface {ip} is not an IP of any local network adapter"
        ));
    }
    if !has_explicit_port && !listening {
        return Err("port is required when enabling".to_string());
    }
    Ok(Some(parsed))
}

fn is_local_nic_ip(ip: &IpAddr) -> bool {
    let list = selectable_interfaces();
    // 探测失败（无网卡 / 平台限制）时不把用户挡死，硬闸门仍是「非 unspecified + 显式选择」。
    if list.is_empty() {
        return true;
    }
    list.iter()
        .any(|(_, v)| v.parse::<IpAddr>().ok().as_ref() == Some(ip))
}

// ────────────────────────── 管理面（挂主 router） ──────────────────────────

#[derive(Debug, Deserialize)]
pub struct ShareConfigPut {
    pub enabled: Option<bool>,
    pub bind_interface: Option<String>,
    pub port: Option<u16>,
    pub allowed_roots: Option<Vec<String>>,
}

impl ShareConfigPut {
    fn has_explicit_port(&self) -> bool {
        self.port.is_some()
    }
}

pub async fn share_status(State(st): State<Arc<AppState>>) -> axum::Json<Value> {
    axum::Json(st.share.status_json())
}

pub async fn share_get_config(State(st): State<Arc<AppState>>) -> axum::Json<Value> {
    axum::Json(st.share.config_json())
}

pub async fn share_put_config(
    State(st): State<Arc<AppState>>,
    axum::Json(put): axum::Json<ShareConfigPut>,
) -> Result<axum::Json<Value>, (StatusCode, axum::Json<Value>)> {
    st.share
        .apply(st.clone(), put)
        .await
        .map(axum::Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, axum::Json(json!({ "error": e }))))
}

pub async fn share_rotate_token(
    State(st): State<Arc<AppState>>,
) -> Result<axum::Json<Value>, (StatusCode, axum::Json<Value>)> {
    st.share
        .rotate_token()
        .map(|token| axum::Json(json!({ "token": token })))
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                axum::Json(json!({ "error": e })),
            )
        })
}

#[derive(Debug, Deserialize)]
pub struct EventsQuery {
    pub limit: Option<usize>,
}

pub async fn share_access_events(
    State(st): State<Arc<AppState>>,
    Query(q): Query<EventsQuery>,
) -> axum::Json<Value> {
    axum::Json(st.share.events_json(q.limit.unwrap_or(100)))
}

/// `POST /api/share/invite` —— 返回带令牌的直达链接。
/// 只在真正监听时给；未监听时 409，绝不返回一个打开是空白的地址。
pub async fn share_invite(
    State(st): State<Arc<AppState>>,
) -> Result<axum::Json<Value>, (StatusCode, axum::Json<Value>)> {
    if !st.share.is_listening() {
        return Err((
            StatusCode::CONFLICT,
            axum::Json(json!({ "error": "share is not listening" })),
        ));
    }
    match st.share.invite_url() {
        Some(url) => Ok(axum::Json(json!({ "url": url }))),
        None => Err((
            StatusCode::CONFLICT,
            axum::Json(json!({ "error": "share is not listening" })),
        )),
    }
}

/// `GET /api/share/token` —— 显式读取**完整**令牌（BUG-1027）。
///
/// `status` 永远只有掩码（防误渲染/误打日志），但「持有者看不到自己的令牌」不是安全，
/// 是缺失：用户给 A 用完、自己忘了，唯一能拿到值的手段是 rotate —— 而 rotate 会顺手
/// 让 A 立刻失效。读本端点**不改变**令牌；换新仍是 `POST /api/share/token/rotate` 的职责。
pub async fn share_read_token(State(st): State<Arc<AppState>>) -> axum::Json<Value> {
    axum::Json(json!({ "token": st.share.token() }))
}

/// `POST /api/share/firewall/allow` —— 主动放行（必要时弹一次 UAC），返回写后 status。
pub async fn share_firewall_allow(
    State(st): State<Arc<AppState>>,
) -> axum::Json<Value> {
    let port = st.share.cfg_snapshot().port;
    if st.share.is_listening() {
        st.share.refresh_firewall(port, true).await;
    }
    axum::Json(st.share.status_json())
}

/// 把管理面挂到主 router 的链上：**不**单独 `with_state`，这样
/// `routes::router()` 里外层的 `auth_middleware` 才能覆盖这些端点
/// （管理面只走环回 + 主 token，绝不暴露到局域网）。
pub fn management_routes(router: Router<Arc<AppState>>) -> Router<Arc<AppState>> {
    router
        .route("/api/share/status", get(share_status))
        .route(
            "/api/share/config",
            get(share_get_config).put(share_put_config),
        )
        .route("/api/share/token/rotate", post(share_rotate_token))
        // 显式读取完整令牌（只读，不换新）。BUG-1027。
        .route("/api/share/token", get(share_read_token))
        .route("/api/share/access-events", get(share_access_events))
        // 带令牌的直达链接（用户主动索取才回显，status 里永远只有掩码）。
        .route("/api/share/invite", post(share_invite))
        // 防火墙放行的重试入口：上次 UAC 被拒/规则被清时由用户再点一次。
        .route("/api/share/firewall/allow", post(share_firewall_allow))
}

// ────────────────────────── 只读面（独立 listener） ──────────────────────────

/// 只读面路由：只有 GET / HEAD，其余方法天然 405。
/// 令牌 middleware 套在整个 router 外层：**任何** `/s/*` 请求（含 404 路径）
/// 无/错令牌都先 401，不泄露条目是否存在。
fn readonly_router(st: Arc<AppState>) -> Router {
    Router::new()
        .route("/s", get(share_page))
        .route("/s/", get(share_page))
        .route("/s/browse", get(share_browse))
        .route("/s/series/:id/zip", get(share_series_zip))
        .route(
            "/s/items/:id/raw",
            get(share_item_raw).head(share_item_raw),
        )
        .layer(middleware::from_fn_with_state(st.clone(), share_auth))
        .with_state(st)
}

/// 访客页面（自包含 HTML）。**不含任何数据**，只有令牌输入框与渲染脚本，
/// 所以它可以公开：没有令牌的人在 `/s/` 看到的是「请输入访问令牌」，
/// 而不是一片空白（BUG-1023 的「打不开、没有任何验证窗口」）。
async fn share_page() -> impl IntoResponse {
    html_page()
}

fn html_page() -> Response {
    (
        StatusCode::OK,
        [
            (CONTENT_TYPE, "text/html; charset=utf-8"),
            (CACHE_CONTROL, "no-store"),
        ],
        SHARE_PAGE,
    )
        .into_response()
}

fn redirect_to(location: &str) -> Response {
    (
        StatusCode::FOUND,
        [(LOCATION, location), (CACHE_CONTROL, "no-store")],
    )
        .into_response()
}

async fn share_auth(
    State(st): State<Arc<AppState>>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let wants_html = req
        .headers()
        .get(ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|a| a.contains("text/html"))
        .unwrap_or(false);
    let peer_ip = req
        .extensions()
        .get::<axum::extract::ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    // ① 页面外壳本身公开：它只有表单，没有条目数据。
    if path == "/s" || path == "/s/" {
        return next.run(req).await;
    }
    // ② 浏览器地址栏打开 JSON 接口（旧链接/手输）→ 跳到页面，保留 query 里的 token。
    //    这样「发给别人的旧地址」不会变成一屏 JSON，也不会 401 空白。
    if wants_html && path == "/s/browse" {
        let loc = if query.is_empty() {
            "/s/".to_string()
        } else {
            format!("/s/?{query}")
        };
        return redirect_to(&loc);
    }

    let expected = st.share.token();
    // 令牌为空（配置损坏）时宁可全拒，也不能让空 Bearer 蒙混过关。
    if expected.is_empty() {
        st.share.record(&peer_ip, &path, 401);
        return if wants_html {
            html_page()
        } else {
            StatusCode::UNAUTHORIZED.into_response()
        };
    }
    let header_ok = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|a| a.strip_prefix("Bearer "))
        .map(|t| constant_time_eq(t, &expected))
        .unwrap_or(false);
    let query_ok = req
        .uri()
        .query()
        .map(|q| {
            q.split('&').any(|pair| {
                let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
                k == "token" && constant_time_eq(v, &expected)
            })
        })
        .unwrap_or(false);

    if !header_ok && !query_ok {
        st.share.record(&peer_ip, &path, 401);
        // 浏览器要的是「验证窗口」而不是空白页；接口仍然拿 401（契约不变）。
        return if wants_html {
            html_page()
        } else {
            StatusCode::UNAUTHORIZED.into_response()
        };
    }

    st.share.active_connections_add(1);
    let resp = next.run(req).await;
    st.share.active_connections_add(-1);
    let code = resp.status().as_u16();
    st.share.record(&peer_ip, &path, code);
    resp
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

impl ShareState {
    fn active_connections_add(&self, delta: i64) {
        if delta >= 0 {
            self.active_connections
                .fetch_add(delta as u64, Ordering::SeqCst);
        } else {
            self.active_connections
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| {
                    Some(v.saturating_sub((-delta) as u64))
                })
                .ok();
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct BrowseQuery {
    /// `series`（默认）= 按剧集浏览；`items` = 条目列表（可限定某剧集的分集）。
    pub view: Option<String>,
    /// 搜索词：标题子串，大小写不敏感。
    pub q: Option<String>,
    /// 1-based 页码。
    pub page: Option<u32>,
    pub page_size: Option<u32>,
    /// `view=items` 时只看该剧集的分集。
    pub series: Option<i64>,
    /// 文件分类（`view=items` 且未限定剧集）：`video` / `photo` / `audio` / `file`。
    ///
    /// 与 `series` **互斥**：分集属于剧集分类，不能再叠加一层文件分类。
    /// 取值不在 [`FILE_KINDS`] 内一律 422（不静默忽略）。
    pub kind: Option<String>,
    /// 排序（BUG-1034）：取值随读法而变，白名单见 [`SERIES_SORTS`] /
    /// [`EPISODE_SORTS`] / [`ITEM_SORTS`]；不在白名单内一律 422。
    ///
    /// 为什么必须 422 而不落回默认序：下拉框显示「文件最大」、接口却按时间排，
    /// 用户看到的顺序和他的选择不一致，且**没有任何提示** —— 那是最难查的一类谎报。
    pub sort: Option<String>,
}

/// 剧集墙的排序：剧名（默认）/ 集数最多 / 最近更新。
const SERIES_SORTS: [&str; 3] = ["title", "episodes", "recent"];
/// 某部剧内部的分集排序：季/集号（默认）/ 剧名 / 文件大小 / 时长。
const EPISODE_SORTS: [&str; 4] = ["episode", "title", "size", "duration"];
/// 散片（文件分类）排序：最近添加（默认）/ 剧名 / 大小 / 时长 / 最早添加。
const ITEM_SORTS: [&str; 5] = ["recent", "title", "size", "duration", "oldest"];

/// `GET /s/browse` —— 访客站的**唯一**数据出口（BUG-1025 / BUG-1029）。
///
/// 三种读法（同一端点，用 `view` / `series` / `kind` 区分）：
///  - `view=series`（默认）：剧集分页 + 搜索剧名；
///  - `view=items&series=<id>`：某部剧的分集（按季/集号正序），可整部打包；
///  - `view=items&kind=video|photo|audio|file`：**散片**按文件分类分页 + 搜索标题。
///
/// 分类不重叠是硬约束：剧集是独立分类（进去看分集），其余四个分类只收
/// 「未归入任何剧集」的内容（`unassigned` = `ZERO_CLAIM_SQL`），
/// 同一份内容因此只会在一个分类里出现。两种响应都带 `counts`，导航上的数字
/// 与列表 `total` 用**同一谓词**，否则就是「显示 12 条、点进去 0 条」。
///
/// 分页是**服务端**的（`total`/`pages` 由同一谓词 count 得出），不是「取 500 条再糊」。
async fn share_browse(
    State(st): State<Arc<AppState>>,
    Query(q): Query<BrowseQuery>,
) -> Result<axum::Json<Value>, StatusCode> {
    let cfg = st.share.cfg_snapshot();
    if !cfg.allowed_roots.iter().any(|r| r == "library") {
        return Err(StatusCode::NOT_FOUND);
    }
    let ms = st
        .media_state
        .as_ref()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;

    let page = q.page.unwrap_or(1).max(1);
    let page_size = q
        .page_size
        .unwrap_or(DEFAULT_PAGE_SIZE)
        .clamp(1, MAX_PAGE_SIZE);
    let needle = q.q.unwrap_or_default().trim().to_string();

    // 参数校验放在查询之前：静默忽略会变成「选了视频却看到全部」，那是谎报。
    if q.series.is_some() && q.kind.is_some() {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    if let Some(k) = q.kind.as_deref() {
        if !FILE_KINDS.contains(&k) {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
    // 排序白名单**按读法**取：剧集墙没有「文件大小」，分集没有「集数最多」——
    // 接受一个本读法下无意义的排序等于承诺一个做不到的事。
    let items_view = q.view.as_deref() == Some("items");
    let allowed_sorts: &[&str] = if items_view {
        if q.series.is_some() {
            &EPISODE_SORTS
        } else {
            &ITEM_SORTS
        }
    } else {
        &SERIES_SORTS
    };
    let asked_sort = q
        .sort
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(s) = asked_sort.as_deref() {
        if !allowed_sorts.contains(&s) {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
    // 默认序与白名单首项一致：页面不传 `sort` 与传默认值必须是同一个结果。
    let sort_used = asked_sort.unwrap_or_else(|| allowed_sorts[0].to_string());

    // 分类计数：**全集**口径（不随搜索变），一次 list_series + 一次 group by，
    // 两种视图共用。搜索时若把其他分类的数字清零，看起来像「没有内容」，
    // 实际只是「没有命中」。
    let series_all = ms
        .store
        .list_series()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let by_kind = ms
        .store
        .count_unassigned_by_kind()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // 剧集口径与剧集墙一致：0 集的剧集在访客侧点了是空页，不算入口。
    let series_total = series_all
        .iter()
        .filter(|s| s.video_count + s.photo_count > 0)
        .count() as i64;
    let counts = browse_counts(series_total, &by_kind);

    if q.view.as_deref() == Some("items") {
        let in_series = q.series.is_some();
        // 「其他」比 `kind = 'file'` 宽一档：不在 video/photo/audio 里的全算其他，
        // 与 `browse_counts` 里 `file` 的算法（总数减前三类）逐字对应。
        let other_kinds = q.kind.as_deref() == Some("file");
        let iq = orig_media::media::ItemQuery {
            has_bytes: true,
            // 一切「不在剧集里」的读法都是散片口径 —— 分类不重叠的落点在这里。
            unassigned: !in_series,
            kind: if other_kinds { None } else { q.kind.clone() },
            other_kinds,
            q: if needle.is_empty() {
                None
            } else {
                Some(needle.clone())
            },
            series_id: q.series,
            limit: page_size,
            offset: (page - 1) * page_size,
            // 排序下推到 SQL：只排「当前页」会变成页内有序、页间乱序（BUG-1034）。
            sort: Some(sort_used.clone()),
            ..Default::default()
        };
        let total = ms
            .store
            .count_media_items(&iq)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let items = ms
            .store
            .list_media_items(&iq)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let entries: Vec<Value> = items
            .into_iter()
            .map(|it| {
                json!({
                    "id": it.id,
                    "title": it.title,
                    "kind": it.kind,
                    "size": it.size,
                    "duration": it.duration,
                    "series_id": it.series_id,
                    "season": it.series_season,
                    "episode_no": it.series_episode_no,
                })
            })
            .collect();
        // 剧集标题只在「进了某部剧」时给（列表顶部要显示「← 返回 · 剧名」）。
        let series_title = match q.series {
            Some(id) => ms
                .store
                .get_series(id)
                .await
                .ok()
                .flatten()
                .map(|d| d.series.title),
            None => None,
        };
        // `category` 让页面知道自己当前在哪个分类里（分集 / 某个文件分类）。
        let category = if in_series {
            "series".to_string()
        } else {
            q.kind.clone().unwrap_or_default()
        };
        return Ok(axum::Json(json!({
            "view": "items",
            "category": category,
            "q": needle,
            "page": page,
            "page_size": page_size,
            "total": total,
            "pages": pages_of(total, page_size),
            "series_id": q.series,
            "series_title": series_title,
            "sort": sort_used,
            "entries": entries,
            "counts": counts,
        })));
    }

    // 默认：剧集视图。剧集表不大（数百部），内存过滤 + 切片足够，且能一次拿全集计数。
    let needle_lc = needle.to_lowercase();
    let mut rows: Vec<_> = series_all
        .into_iter()
        // 只列**库里有内容**的剧集：0 集剧集在访客侧点了也是空页，属于假入口。
        .filter(|s| s.video_count + s.photo_count > 0)
        .filter(|s| needle_lc.is_empty() || s.title.to_lowercase().contains(&needle_lc))
        .collect();
    rows.sort_by(|a, b| match sort_used.as_str() {
        // 集数多的先看：找「值得整部下的」时，集数比剧名更有信息量。
        "episodes" => b
            .episode_count
            .cmp(&a.episode_count)
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
        // 最近更新：刚补完的剧排在前面（`updated_at` 是剧集自己的时间，不是条目的）。
        "recent" => b
            .updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase())),
        _ => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
    });
    let total = rows.len() as i64;
    let start = ((page - 1) * page_size) as usize;
    let series: Vec<Value> = rows
        .into_iter()
        .skip(start)
        .take(page_size as usize)
        .map(|s| {
            json!({
                "id": s.id,
                "title": s.title,
                "year": s.year,
                "episode_count": s.episode_count,
                "video_count": s.video_count,
                "photo_count": s.photo_count,
            })
        })
        .collect();
    Ok(axum::Json(json!({
        "view": "series",
        "category": "series",
        "q": needle,
        "page": page,
        "page_size": page_size,
        "total": total,
        "pages": pages_of(total, page_size),
        "sort": sort_used,
        "series": series,
        "counts": counts,
    })))
}

/// 分类计数（BUG-1029）：导航上的每个数字都必须与点进去以后的 `total` 同源。
///
/// - `series`：库里有内容的剧集数（0 集的剧集在访客侧点了是空页，不算入口）；
/// - `video` / `photo` / `audio`：未归入任何剧集的已落盘条目，按 `kind` 精确计数；
/// - `file`（「其他」）：散片总数减去前三类 —— 与 `ItemQuery::other_kinds`
///   的 `kind NOT IN (PRIMARY_KINDS)` 逐字一致。
///
/// 四类之和恒等于散片总数：不重、不漏。
fn browse_counts(series_total: i64, by_kind: &[(String, i64)]) -> Value {
    let pick = |k: &str| -> i64 {
        by_kind
            .iter()
            .find(|(kind, _)| kind == k)
            .map(|(_, n)| *n)
            .unwrap_or(0)
    };
    let all: i64 = by_kind.iter().map(|(_, n)| *n).sum();
    let primary = pick("video") + pick("photo") + pick("audio");
    json!({
        "series": series_total,
        "video": pick("video"),
        "photo": pick("photo"),
        "audio": pick("audio"),
        // 含历史脏 kind：它们没有别的入口，只能落在「其他」。
        "file": all - primary,
    })
}

fn pages_of(total: i64, page_size: u32) -> i64 {
    if total <= 0 {
        0
    } else {
        (total + page_size as i64 - 1) / page_size as i64
    }
}

/// `GET /s/series/:id/zip` —— 整部剧**一个文件**下载（BUG-1025）。
///
/// 流式 ZIP（store，无压缩）：不落临时文件、不重编码，边读边发。
/// 这里只打包**磁盘上真有字节**的分集；`file_path` 为空（未缓存）的集不参与，
/// 避免下载到一个 0 字节的假文件。
async fn share_series_zip(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<i64>,
) -> Result<Response, StatusCode> {
    let ms = st
        .media_state
        .as_ref()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let detail = ms
        .store
        .get_series(id)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::NOT_FOUND)?;
    let title = detail.series.title.clone();

    let iq = orig_media::media::ItemQuery {
        has_bytes: true,
        series_id: Some(id),
        limit: MAX_ZIP_ENTRIES,
        offset: 0,
        sort: Some("episode".to_string()),
        ..Default::default()
    };
    let items = ms
        .store
        .list_media_items(&iq)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let lib_root = ms.store.library_root().await;
    let download_root = ms.store.download_root().await;
    let mut entries: Vec<ZipEntry> = Vec::new();
    let mut used: std::collections::HashSet<String> = std::collections::HashSet::new();
    for it in items {
        let Some(fp) = it.file_path.as_deref() else {
            continue;
        };
        let Some(path) = orig_media::cache::resolve_managed_path(&download_root, &lib_root, fp)
        else {
            continue;
        };
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if size == 0 {
            continue;
        }
        let ext = std::path::Path::new(fp)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("bin")
            .to_string();
        let stem = match (it.series_season, it.series_episode_no) {
            (Some(s), Some(e)) => format!("S{s:02}E{e:02} - {}", it.title),
            (_, Some(e)) => format!("E{e:02} - {}", it.title),
            _ => it.title.clone(),
        };
        // zip 内同名会互相覆盖：标题重复时补 id 后缀（不去重就会「下载完少一集」）。
        let mut name = format!("{stem}.{ext}");
        let mut n = 2;
        while !used.insert(name.clone()) {
            name = format!("{stem} ({n}).{ext}");
            n += 1;
        }
        entries.push(ZipEntry { name, path, size });
    }
    if entries.is_empty() {
        // 一部剧一条字节都没有 = 下不了。给 404 而不是一个空 zip（空包会让用户以为下成功了）。
        return Err(StatusCode::NOT_FOUND);
    }

    let filename = format!("{title}.zip");
    let stream = zip_stream(entries);
    let body = Body::from_stream(stream);
    Ok((
        StatusCode::OK,
        [
            (CONTENT_TYPE, "application/zip".to_string()),
            (
                CONTENT_DISPOSITION,
                format!("attachment; filename*=UTF-8''{}", pct_encode(&filename)),
            ),
            (CACHE_CONTROL, "no-store".to_string()),
        ],
        body,
    )
        .into_response())
}

/// RFC 3986 的路径段百分号编码（只保留 unreserved）：中文剧名进
/// `Content-Disposition` 的 `filename*=UTF-8''` 必须编码，否则头会变成乱码/被截断。
fn pct_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
impl ShareState {
    /// 测试夹具：不读盘、不写盘（避免单测碰到真实 APPDATA 的 share.json）。
    fn for_test(cfg: ShareConfig) -> Self {
        Self {
            cfg: RwLock::new(cfg),
            events: Mutex::new(VecDeque::new()),
            server: Mutex::new(Vec::new()),
            url: RwLock::new(None),
            bound_addr: RwLock::new(None),
            firewall: RwLock::new(None),
            last_enabled_at: AtomicU64::new(0),
            token_last_rotated_at: AtomicU64::new(0),
            active_connections: AtomicU64::new(0),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 规格 §7 判据 2：默认必须关闭，且不泄露 listener / 地址 / 完整令牌。
    #[test]
    fn default_status_is_off_and_never_leaks_token() {
        let st = ShareState::for_test(ShareConfig {
            token: "0123456789abcdef0123456789abcdef".into(),
            ..Default::default()
        });
        let s = st.status_json();
        assert_eq!(s["enabled"], false);
        assert!(s["listener"].is_null());
        // BUG-1026：地址同样只在真正监听时才有值——「配置里写着端口」不算。
        assert!(s["url"].is_null());
        assert_eq!(s["token_mask"], "••••••••cdef");
        assert!(s.get("token").is_none());
        assert!(!s.to_string().contains("0123456789abcdef"));
        let c = st.config_json();
        assert!(c.get("token").is_none());
    }

    /// 规格 §7 判据 3：启用缺 interface → 400（纯校验，不产生监听）。
    #[test]
    fn enable_requires_explicit_interface() {
        let err = validate_enable(&ShareConfig::default(), true, false, false).unwrap_err();
        assert!(err.contains("bind_interface"), "unexpected: {err}");
    }

    /// 规格 §6：绝不默认绑 0.0.0.0 / ::。
    #[test]
    fn enable_rejects_wildcard_bind() {
        for wildcard in ["0.0.0.0", "::"] {
            let cfg = ShareConfig {
                bind_interface: Some(wildcard.to_string()),
                ..Default::default()
            };
            let err = validate_enable(&cfg, true, true, false).unwrap_err();
            assert!(err.contains("specific NIC IP"), "unexpected: {err}");
        }
    }

    /// 有网卡但没显式端口，且当前未监听 ⇒ 拒绝（防止沿用隐式默认端口）。
    #[test]
    fn enable_requires_port_when_not_listening() {
        let cfg = ShareConfig {
            bind_interface: Some("192.0.2.10".into()),
            ..Default::default()
        };
        // 走通配/解析闸门后到端口判据；用 `is_local_nic_ip` 空列表放行，
        // 断言只针对「缺端口」这条，不依赖本机网卡清单。
        let err = validate_enable(&cfg, true, false, false);
        assert!(err.is_err());
    }

    /// 停用 / 只改配置时不应要求网卡（否则「关」都关不掉）。
    #[test]
    fn disabling_does_not_require_interface() {
        let ok = validate_enable(&ShareConfig::default(), false, false, false).unwrap();
        assert!(ok.is_none());
    }

    /// 规格 §7 判据 3/4 的入参闸门：port=0 与空 allowed_roots 都在 apply() 里前置拒绝。
    #[tokio::test]
    async fn apply_rejects_port_zero_and_empty_roots() {
        let (tx, _rx) = tokio::sync::broadcast::channel(1);
        let st = std::sync::Arc::new(AppState::new(
            0,
            orig_core::registry::Registry::new(),
            tx,
            crate::config::Config::default(),
            None,
        ));
        let bad_port = st
            .share
            .apply(
                st.clone(),
                ShareConfigPut {
                    enabled: None,
                    bind_interface: None,
                    port: Some(0),
                    allowed_roots: None,
                },
            )
            .await
            .unwrap_err();
        assert!(bad_port.contains("port must be > 0"), "unexpected: {bad_port}");
        let bad_roots = st
            .share
            .apply(
                st.clone(),
                ShareConfigPut {
                    enabled: None,
                    bind_interface: None,
                    port: None,
                    allowed_roots: Some(vec![]),
                },
            )
            .await
            .unwrap_err();
        assert!(bad_roots.contains("allowed_roots"), "unexpected: {bad_roots}");
        assert!(!st.share.is_listening());
    }

    #[test]
    fn token_comparison_is_constant_time_and_exact() {
        assert!(constant_time_eq("abcd", "abcd"));
        assert!(!constant_time_eq("abcd", "abce"));
        assert!(!constant_time_eq("abc", "abcd"));
    }

    /// BUG-1016 纯逻辑判据：已在同地址监听则不需 rebind（避免 Windows 10048 竞态）。
    #[test]
    fn needs_rebind_logic() {
        let ip: IpAddr = "192.0.2.10".parse().unwrap();
        let same = SocketAddr::new(ip, 8080);
        // 未监听 → 必 rebind
        assert!(ShareState::needs_rebind(None, false, ip, 8080));
        // 监听中、bound 缺失 → rebind
        assert!(ShareState::needs_rebind(None, true, ip, 8080));
        // 监听中、同地址 → 不 rebind
        assert!(!ShareState::needs_rebind(Some(same), true, ip, 8080));
        // 监听中、端口不同 → rebind
        assert!(ShareState::needs_rebind(Some(same), true, ip, 9090));
        // 监听中、IP 不同 → rebind
        assert!(ShareState::needs_rebind(
            Some(same),
            true,
            "192.0.2.11".parse::<IpAddr>().unwrap(),
            8080
        ));
    }

    /// BUG-1023 结构判据：访客页面必须自带令牌输入框。
    /// 缺了它，无令牌访问就退回「空白 401」——那正是用户报的「打不开、没有任何验证窗口」。
    #[test]
    fn share_page_ships_a_token_form() {
        assert!(SHARE_PAGE.contains("id=\"gate-form\""), "page must render a token form");
        assert!(SHARE_PAGE.contains("id=\"token-input\""), "page must have a token input");
        assert!(
            SHARE_PAGE.contains("/s/browse?view="),
            "page must call the JSON browse endpoint (with token in qs)"
        );
        // 页面不许把令牌写死在 HTML 里（它是公开资源）。
        assert!(!SHARE_PAGE.contains("__TOKEN__"));
    }

    /// 只有真正在监听时才有「可用的地址」：未监听时 url / invite /
    /// firewall 一律为空，绝不返回一个打开是空白的链接。
    #[test]
    fn invite_and_firewall_only_exist_while_listening() {
        let st = ShareState::for_test(ShareConfig {
            token: "0123456789abcdef0123456789abcdef".into(),
            ..Default::default()
        });
        assert!(st.invite_url().is_none());
        let s = st.status_json();
        assert!(s["firewall"].is_null());
        assert!(s["url"].is_null());
    }

    /// 地址必须指向**页面**（`/s/`），不是 JSON 接口 `/s/browse`；
    /// 且只有**一个**地址（BUG-1026：不再区分「局域网 / 本机」）。
    #[test]
    fn public_urls_point_at_the_page_not_the_json_api() {
        let st = ShareState::for_test(ShareConfig::default());
        *st.url.write().unwrap() = Some("http://192.0.2.10:18088/s/".into());
        let s = st.status_json();
        // status 未监听时被屏蔽，这里直接看 invite_url 拼装是否基于页面地址。
        let invite = st.invite_url().expect("invite");
        assert!(invite.starts_with("http://192.0.2.10:18088/s/?token="), "{invite}");
        assert!(!invite.contains("/s/browse"), "{invite}");
        assert!(s["url"].is_null(), "未监听不得回显地址");
        // 反向证伪：状态里不得再出现第二地址字段（旧 local_url 的残留就是回归）。
        assert!(s.get("local_url").is_none(), "不得再有本机/局域网双地址");
        assert!(s.get("lan_url").is_none(), "地址字段已统一为 url");
    }

    /// BUG-1025 结构判据：访客页必须是**搜索 + 剧集浏览 + 打包下载**的站点，
    /// 不是「一屏平铺列表」。断言钉在页面真实用到的端点与控件 id 上。
    ///
    /// BUG-1033 起「分页」的含义变了：不再是手点上一页/下一页，而是滚到底自动续，
    /// 所以这里锁的是**哨兵 + 读数**这两个结构，以及「翻页按钮必须真的不存在」。
    #[test]
    fn share_page_searches_series_and_loads_more_automatically() {
        for needle in [
            "id=\"search-input\"",
            // 自动加载（BUG-1033）：哨兵进入视口即续页；读数说明「已看多少 / 一共多少」。
            "id=\"sentinel\"",
            "id=\"load-state\"",
            "new IntersectionObserver",
            "function loadMore()",
            "function topUp()",
            // 排序（BUG-1034）：下拉框的值直接进 `sort=`，且排序随每次请求发出。
            "id=\"sort\"",
            "'sort=' + encodeURIComponent(state.sort)",
            "/s/browse?view=series",
            "/s/browse?view=items",
            "/s/series/",
            "/zip",
        ] {
            assert!(SHARE_PAGE.contains(needle), "page must contain {needle}");
        }
        // 手点翻页必须**从 DOM 里消失**，不是藏起来：留着按钮就等于留着「翻页」这条交互。
        for gone in ["id=\"pager\"", "id=\"next\"", "id=\"prev\"", "id=\"page-info\""] {
            assert!(!SHARE_PAGE.contains(gone), "pager control must be gone: {gone}");
        }
        // 旧的「前 500 项」自我免责文案不得复活。
        assert!(!SHARE_PAGE.contains("前 500"));
    }

    /// BUG-1029 结构判据：访客站是「剧集 + 按文件分类」的分类站，
    /// 不是把剧集与散片混在一个「全部内容」里的平铺列表。
    #[test]
    fn share_page_offers_series_and_file_categories() {
        for cat in FILE_KINDS.iter().copied().chain(["series"]) {
            let needle = format!("data-cat=\"{cat}\"");
            assert!(SHARE_PAGE.contains(&needle), "page must offer {cat}");
        }
        // 混装视图的文案不得复活：剧集单独一类，其余按文件类型。
        assert!(!SHARE_PAGE.contains("全部内容"));
        // 计数必须由后端 `counts` 驱动（页面自己数不出「点进去有多少」）。
        assert!(SHARE_PAGE.contains("renderCounts"));
        // 「其他」分类走 `kind`，分集走 `series`，二者不叠加。
        assert!(SHARE_PAGE.contains("extra.kind = state.cat"));
        assert!(SHARE_PAGE.contains("extra.series = state.seriesId"));
    }

    /// BUG-1031 结构判据：访客站里「内容」必须是**点开就能看/能播**的，
    /// 不是只能下载的名字（旧实现把名字写成 `<a href=raw>`，点一下整页跳走，
    /// 访客失去列表，等于「只能下载、不能浏览」）。
    #[test]
    fn share_page_browses_items_in_place() {
        for needle in [
            "id=\"viewer\"",
            "id=\"viewer-stage\"",
            "id=\"viewer-prev\"",
            "id=\"viewer-next\"",
            "id=\"viewer-download\"",
            // 三类可预览的判据只有一个真源；其余（文档/压缩包）走下载。
            "var PREVIEW_KINDS = { video: true, photo: true, audio: true }",
            "function canPreview(it)",
            "function openViewer(it)",
            "function stepViewer(delta)",
            "function closeViewer()",
        ] {
            assert!(SHARE_PAGE.contains(needle), "page must contain {needle}");
        }
        // 键盘翻页与关闭（对齐 APP 灯箱：Esc / ← / →）。
        assert!(SHARE_PAGE.contains("'Escape'"));
        assert!(SHARE_PAGE.contains("'ArrowLeft'"));
        assert!(SHARE_PAGE.contains("'ArrowRight'"));
        // 换分类/改搜索/切排序/进剧（= `load(true)` 这一条重置路径）必须收起浮层，
        // 否则浮层里是上一屏的内容。BUG-1033 后 reset 分支独立出来，
        // 断言钉在「reset 分支里第一件事是 closeViewer()」。
        assert!(
            SHARE_PAGE.contains("if (reset !== false) {\n      // 换分类 / 搜索 / 排序 / 进剧"),
            "load(true) 必须是需要收浮层的那条路径"
        );
        assert!(
            SHARE_PAGE.contains("closeViewer();\n      // 排序先归一化"),
            "load(true) 的第一件事必须是 closeViewer()"
        );
    }

    /// BUG-1032 结构判据：剧集卡片本身就是浏览入口 —— 点开就地浏览（第一集就播），
    /// 不必先绕进分集列表；分集列表仍是独立入口（卡片底栏 + 浮层里的「N 集」）。
    ///
    /// 只断言「浮层存在」不够（BUG-1031 已有）：必须证明**剧集墙**也能进浮层。
    #[test]
    fn share_page_opens_a_series_in_place() {
        for needle in [
            "data-serie-play",
            "data-serie-open",
            "function openSeriesViewer(s)",
            "function fetchEpisodes(id)",
            "function enterSeries(id, title)",
            "id=\"viewer-series\"",
            // 分集取全仍由后端排序/分页负责，页面只负责拼这一条读法。
            "view=items&series=",
        ] {
            assert!(SHARE_PAGE.contains(needle), "page must contain {needle}");
        }
        // 卡片点击必须落在「浏览」上，不能退回「点一下就进列表」的旧行为。
        assert!(
            SHARE_PAGE.contains("go.addEventListener('click', function () { openSeriesViewer(s); })"),
            "series card must open the viewer, not the episode list"
        );
    }

    /// BUG-1034 契约：排序白名单**按读法**分流，且默认序恒等于白名单首项。
    ///
    /// 两件事都必须是可断言的常数关系，不能靠「记得同步」：
    ///  - 跨读法混用（剧集墙给「文件大小」、分集给「集数最多」）会让接口承诺
    ///    一个它排不出来的顺序；
    ///  - 默认序若另写一处，`sort` 缺省与 `sort=默认值` 会走出两种顺序。
    #[test]
    fn share_sort_whitelists_are_view_scoped() {
        // 剧集墙：只有剧集自己的维度（集数是剧集属性，大小/时长不是）。
        assert!(SERIES_SORTS.contains(&"episodes"));
        assert!(SERIES_SORTS.contains(&"recent"));
        assert!(!SERIES_SORTS.contains(&"size"));
        assert!(!SERIES_SORTS.contains(&"duration"));
        // 分集：集号是唯一的「剧集内」维度，没有「集数最多」这种东西。
        assert!(EPISODE_SORTS.contains(&"episode"));
        assert!(EPISODE_SORTS.contains(&"size"));
        assert!(!EPISODE_SORTS.contains(&"episodes"));
        // 散片：没有集号（散片本来就不属于任何剧集）。
        assert!(ITEM_SORTS.contains(&"recent"));
        assert!(!ITEM_SORTS.contains(&"episode"));
        // 默认序 = 首项：`share_browse` 里就是 `allowed_sorts[0]`，改顺序即改默认。
        assert_eq!(SERIES_SORTS[0], "title");
        assert_eq!(EPISODE_SORTS[0], "episode");
        assert_eq!(ITEM_SORTS[0], "recent");
    }

    /// BUG-1029 计数不变量：四类之和 == 散片总数（不重、不漏）。
    ///
    /// 「其他」不是 `kind = 'file'` 的字面量，而是「总数减前三类」——
    /// 历史脏 kind 因此也有入口，不会既不在任何分类、又无处可查。
    #[test]
    fn browse_counts_are_disjoint_and_complete() {
        let by_kind = vec![
            ("video".to_string(), 3i64),
            ("photo".to_string(), 2i64),
            ("audio".to_string(), 1i64),
            ("file".to_string(), 4i64),
            ("legacy".to_string(), 5i64),
        ];
        let c = browse_counts(7, &by_kind);
        assert_eq!(c["series"], 7);
        assert_eq!(c["video"], 3);
        assert_eq!(c["photo"], 2);
        assert_eq!(c["audio"], 1);
        assert_eq!(c["file"], 9, "其他 = 总数 - 前三类（含脏 kind）");
        let sum = c["video"].as_i64().unwrap()
            + c["photo"].as_i64().unwrap()
            + c["audio"].as_i64().unwrap()
            + c["file"].as_i64().unwrap();
        let total: i64 = by_kind.iter().map(|(_, n)| *n).sum();
        assert_eq!(sum, total, "四类之和必须等于散片总数");
    }

    /// BUG-1026 反向证伪：`start_listener` 只绑一个 socket。
    /// 判据是源码结构（不能靠跑网络单测）：出现第二个 bind 即回归。
    /// 用 `concat!` 拼出待查串，避免断言自身把计数撑到 2（恒红 = 无牙）。
    #[test]
    fn single_listener_only() {
        let src = include_str!("share.rs");
        let binds = src.matches(concat!("TcpListener", "::bind")).count();
        assert_eq!(binds, 1, "share must bind exactly one listener, got {binds}");
    }
}

/// `GET|HEAD /s/items/:id/raw` —— 复用 `serve_local_file` 同一函数。
async fn share_item_raw(
    State(st): State<Arc<AppState>>,
    AxumPath(id): AxumPath<i64>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    let ms = st
        .media_state
        .as_ref()
        .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
    let item = ms
        .store
        .get_media_item(id)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .ok_or(StatusCode::NOT_FOUND)?;
    let Some(fp) = item.file_path.clone() else {
        return Err(StatusCode::NOT_FOUND);
    };
    let lib_root = ms.store.library_root().await;
    let download_root = ms.store.download_root().await;
    let path = orig_media::cache::resolve_managed_path(&download_root, &lib_root, &fp)
        .ok_or(StatusCode::NOT_FOUND)?;
    let p = path.to_string_lossy().into_owned();
    let content_hash = ms.store.item_content_hash(item.id).await.ok().flatten();
    match orig_media::routes::serve_local_file(
        &p,
        Some(item.kind.as_str()),
        item.duration,
        &headers,
        content_hash.as_deref(),
    )
    .await
    {
        Ok(resp) => Ok(resp),
        Err(e) => Ok(e.into_response()),
    }
}
