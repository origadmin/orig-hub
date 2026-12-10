#![windows_subsystem = "windows"]

//! orig-daemon —— orig-hub 下载内核的 Rust sidecar（HTTP REST + SSE）。
//!
//! 对齐 orig-hub `internal/core/api.go` 的真实契约，复刻 Go 守护进程行为；
//! 下载内核用 orig-core（BlockMap + Source 调度），HTTP 源走 reqwest。

mod activity;
mod config;
mod files;
mod firewall;
mod fsbrowse;
mod routes;
mod state;
mod status;
mod task_store;
mod plugins;
mod resolver;
mod share;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::Router;
use orig_core::registry::Registry;
use orig_protocol_http::HttpProtocol;
use orig_protocol_virtual::VirtualProtocol;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::config::Config;
use crate::state::{select_daemon_port, write_daemon_endpoint, AppState};

/// BUG-1250 / WM8：把插件注册表实现成 orig-media 可消费的水印检测能力。
///
/// 选择插件只看 `provides`，绝不按插件名分支；每次检测现读注册表，让装/卸/启停立即生效。
struct PluginWatermarkDetector;

static WATERMARK_PLUGIN_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn watermark_num(v: Option<&serde_json::Value>) -> Option<i64> {
    v.and_then(|x| x.as_i64().or_else(|| x.as_u64().and_then(|n| i64::try_from(n).ok())))
}

#[async_trait::async_trait]
impl orig_media::state::WatermarkDetectProvider for PluginWatermarkDetector {
    async fn detect(
        &self,
        req: orig_media::state::WatermarkDetectRequest,
    ) -> Result<Vec<orig_media::state::WatermarkOcrHit>, String> {
        let root = crate::state::tg_data_dir().join("plugins");
        let reg = crate::plugins::PluginRegistry::open(&root);
        if let Some(err) = reg.load_error() {
            return Err(format!("plugin registry unreadable: {err}"))
        }
        let entry = reg
            .entries()
            .iter()
            .find(|e| {
                e.enabled
                    && e.manifest
                        .provides
                        .iter()
                        .any(|p| p == "watermark-detect")
            })
            .ok_or_else(|| "no enabled plugin provides watermark-detect".to_string())?;
        let svc = entry.manifest.service.as_ref().ok_or_else(|| {
            format!(
                "plugin {} declares watermark-detect but has no [service] base_url",
                entry.manifest.id
            )
        })?;
        let base = crate::plugins::validate_service_base_url(&svc.base_url)
            .map_err(|e| format!("invalid plugin service config ({}): {e}", entry.manifest.id))?;
        let timeout = Duration::from_millis(
            svc.timeout_ms
                .clamp(1_000, crate::plugins::MAX_PLUGIN_TIMEOUT_MS),
        );
        let client = WATERMARK_PLUGIN_CLIENT.get_or_init(|| {
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        });
        let body = serde_json::to_string(&req)
            .map_err(|e| format!("serialize watermark detect request: {e}"))?;
        let resp = client
            .post(format!("{base}/watermark/detect"))
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body)
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    format!("watermark plugin timed out after {}ms at {base}", timeout.as_millis())
                } else {
                    format!("watermark plugin unreachable at {base}: {e}")
                }
            })?;
        let status = resp.status();
        let bytes = resp.bytes().await.map_err(|e| {
            format!("watermark plugin response body unreadable (HTTP {status}): {e}")
        })?;
        let payload: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| {
            format!("watermark plugin returned non-JSON response (HTTP {status}): {e}")
        })?;
        if !status.is_success() {
            return Err(format!(
                "watermark plugin HTTP {status}: {}",
                payload.get("error").and_then(|v| v.as_str()).unwrap_or("no error detail")
            ))
        }
        if payload.get("ok") != Some(&serde_json::Value::Bool(true)) {
            /* BUG-1340：插件用 HTTP 200 + `ok:false` 表达「我跑了但失败」，
               真正的根因（tesseract 语言包路径、缺可执行体、雪碧图不存在…）全在
               `error` 里。旧实现只回一句「must carry ok=true」，等于把根因丢掉，
               排查必须先绕过宿主直连插件才知道原因。这里把插件正文带出去。 */
            let detail = payload
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("no error detail");
            return Err(format!(
                "watermark plugin response must carry ok=true: {detail}"
            ))
        }
        let hits = payload
            .get("hits")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "watermark plugin response missing hits[]".to_string())?;
        let mut out = Vec::new();
        for hit in hits {
            let Some(text) = hit.get("text").and_then(|v| v.as_str()) else { continue };
            let Some(frame_index) = watermark_num(hit.get("frameIndex")).and_then(|n| u32::try_from(n).ok()) else { continue };
            let Some(bbox_x) = watermark_num(hit.get("bboxX")) else { continue };
            let Some(bbox_y) = watermark_num(hit.get("bboxY")) else { continue };
            let Some(bbox_w) = watermark_num(hit.get("bboxW")) else { continue };
            let Some(bbox_h) = watermark_num(hit.get("bboxH")) else { continue };
            out.push(orig_media::state::WatermarkOcrHit {
                frame_index,
                text: text.to_string(),
                bbox_x,
                bbox_y,
                bbox_w,
                bbox_h,
                confidence: hit.get("confidence").and_then(|v| v.as_f64()),
            });
        }
        Ok(out)
    }
}

/// 探测 `host:port` 上是否已经有一个 **orig-daemon** 在应答（BUG-614 / 616 根因层）。
///
/// 返回 `Some((health_ok, config_ok))`；端口上**没有任何 HTTP 应答**时返回 `None`
/// —— 那是被别的程序占用，顺延是合理行为（BUG-178 的原始场景）。
///
/// 为什么要探测两次：`/health` 是不读共享状态的轻端点，僵尸实例照样 200；
/// 真正判「还能不能干活」的是读配置快照的 `/api/config`。两者拆开才能区分
/// 「健康的同类实例」与「占着端口的僵尸」。
async fn probe_existing_daemon(host: &str, port: u16) -> Option<(bool, bool)> {
    async fn get(host: &str, port: u16, path: &str) -> Option<String> {
        let mut s = tokio::time::timeout(
            Duration::from_millis(1500),
            tokio::net::TcpStream::connect((host, port)),
        )
        .await
        .ok()?
        .ok()?;
        let req = format!("GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await.ok()?;
        let mut buf = Vec::new();
        let _ = tokio::time::timeout(Duration::from_millis(2000), s.read_to_end(&mut buf)).await;
        if buf.is_empty() {
            None
        } else {
            Some(String::from_utf8_lossy(&buf).into_owned())
        }
    }
    let health = get(host, port, "/health").await?;
    let health_ok = health.starts_with("HTTP/1.1 200") && health.contains("\"ok\"");
    let config_ok = match get(host, port, "/api/config").await {
        Some(c) => c.starts_with("HTTP/1.1 200"),
        None => false,
    };
    Some((health_ok, config_ok))
}

/// 绑定监听端口：首选配置端口，**绑不上就顺延**（BUG-178）。
///
/// 为什么不能 `bind(addr).unwrap()`：本机 9876 可能落在 Windows 动态保留区
/// （`netsh int ipv4 show excludedportrange tcp`），bind 恒 `WSAEACCES` 10013。
/// 旧实现直接 panic 退出 → daemon 起不来 → 整个 APP 没有后端；而用户看到的是
/// 「TG 不显示 / 数据没了」，根因被埋在 panic 里。顺延后把实际端口写进端点文件
/// 并经 `/api/config` 下发，壳与前端都读真源。
///
/// ★ BUG-487：顺延**不得**侵占 orig-tg 的端口。首选端口先过一次保留位判定 ——
/// 若配置把 daemon 端口写成 orig-tg 的端口（19787），直接走扫描而不是 bind 成功，
/// 否则 orig-tg 永远起不来，而现象是「文件管理 404」。详见
/// `state::select_daemon_port` 的事故链说明。
///
/// ★ BUG-616（2026-10-31 实测坐实）：顺延**不得**发生在「占位者是另一个
/// orig-daemon」的情形。日志实证同一台机器上叠了 6 代 daemon：
/// ```
/// [daemon] bind 127.0.0.1:19786 failed (os error 10048); scanning for a bindable port
/// orig-daemon listening on http://127.0.0.1:19788 (configured 19786 was unavailable)
/// ```
/// 旧实例仍占 19786、新实例静默漂到 19788，而桌面壳/前端钉的是 19786 ⇒
/// 前端连到「还在但已不能干活」的旧实例，`/api/config` 5ms 零字节断连、
/// 整个应用一半活一半死（用户看到的「双请求爆炸 + 数据全无」）。
/// 现在：占位者是 orig-daemon 时**拒绝漂移**，直接退出 —— 宁可如实报
/// 「已有实例在跑」，也不要在另一个端口上假装自己起来了。
async fn bind_with_fallback(host: &str, preferred: u16) -> (tokio::net::TcpListener, u16) {
    let reserved_by_tg = preferred == crate::state::tg_port();
    if reserved_by_tg {
        eprintln!(
            "[daemon] preferred port {preferred} is reserved for orig-tg; scanning for another port"
        );
    } else {
        match tokio::net::TcpListener::bind((host, preferred)).await {
            Ok(l) => return (l, preferred),
            Err(e) => {
                eprintln!(
                    "[daemon] bind {host}:{preferred} failed ({e}); scanning for a bindable port"
                );
                // BUG-616：占位者是 orig-daemon ⇒ 拒绝漂移（理由见函数头注释）。
                if let Some((health_ok, config_ok)) = probe_existing_daemon(host, preferred).await {
                    if health_ok && config_ok {
                        eprintln!(
                            "[daemon] another orig-daemon is already serving on {host}:{preferred}; \
                             this instance exits instead of drifting to another port (BUG-616). \
                             已有实例在服务，无需再起一个。"
                        );
                    } else {
                        eprintln!(
                            "[daemon] port {host}:{preferred} is held by an orig-daemon that answers \
                             /health but NOT /api/config (stale/poisoned instance, BUG-614). \
                             Refusing to drift: the shell and the UI both point at {preferred}, \
                             so a second instance on another port would only hide the failure. \
                             Stop the stale instance first (dev_services.py --stop)."
                        );
                    }
                    // BUG-586：退出前留痕（此前这条路径只有 stderr，不进 daemon 日志文件）。
                    daemon_exit_logged(
                        "another orig-daemon owns the preferred port; refusing to drift (BUG-616/614)",
                    );
                    std::process::exit(0);
                }
            }
        }
    }
    match select_daemon_port(preferred).await {
        Some(p) => match tokio::net::TcpListener::bind((host, p)).await {
            Ok(l) => (l, p),
            Err(e) => panic!("bind {host}:{p} failed after scan: {e}"),
        },
        None => panic!("no bindable port found starting from {preferred}"),
    }
}

/// 是否绑定到非回环地址（对外暴露）。`0.0.0.0`/具体网卡 IP 都算。
fn is_non_loopback(host: &str) -> bool {
    host != "127.0.0.1" && host != "localhost" && host != "::1" && host != "0:0:0:0:0:0:0:1"
}

/// 构造 CORS 层：内置桌面/本机源始终放行；用户源（BUG-1065）从共享配置快照
/// 每次请求求值，界面 PUT 后立即生效，不要求重启。始终放行 `content-type` 与 `authorization`。
fn build_cors(st: &std::sync::Arc<crate::state::AppState>) -> tower_http::cors::CorsLayer {
    // 方法白名单只从 `orig_media::cors_methods()` 取 —— 本处此前手写列表漏了 PATCH，
    // 浏览器预检被拒 ⇒ 前端把 PATCH 报成「服务不可达」（BUG-869）。不要再抄一份。
    let base = tower_http::cors::CorsLayer::new()
        .allow_methods(orig_media::cors_methods())
        .allow_headers([
            axum::http::header::HeaderName::from_static("content-type"),
            axum::http::header::HeaderName::from_static("authorization"),
        ])
        .max_age(std::time::Duration::from_secs(3600));
    let allow_state = st.clone();
    base.allow_origin(tower_http::cors::AllowOrigin::predicate(
        move |origin, _parts| {
            let got = origin.to_str().unwrap_or("");
            if crate::config::DEFAULT_CORS_ORIGINS.contains(&got) {
                return true;
            }
            allow_state.cfg().cors_origins.iter().any(|o| o == got)
        },
    ))
}

/// BUG-586：每个进程终止路径都必须先落一行带原因的退出日志（daemon 日志文件 +
/// stderr）再退出。BUG-586 的形态正是「daemon/orig-tg 双双下线、零日志、零留痕」，
/// 事后只能靠猜；「无日志消失」不是可接受状态。
fn daemon_exit_logged(reason: &str) {
    crate::state::daemon_log(&format!("daemon exiting: {reason}"));
    eprintln!("[orig-daemon] exiting: {reason}");
}

#[tokio::main]
async fn main() {
    // BUG-654：启动阶段耗时。每一行都相对进程起点，用户/复核者不必再手算 epoch 差
    // （2026-10-31 排查「APP 开了 22s 后端才起」时只能靠 shell trace 的裸毫秒互减）。
    let t0 = std::time::Instant::now();
    let stage = |name: &str| eprintln!("[daemon][boot] +{:>6}ms {name}", t0.elapsed().as_millis());
    stage("process start");

    // 2026-11-02：把启动时刻记进 `/health.startedAt`。壳用它和 daemon.exe 的 mtime
    // 比较，判断「正在跑的是不是磁盘上那一版」——常驻引擎的必备判据。
    routes::mark_started();

    tracing_subscriber::fmt::init();

    // BUG-1216 (self-defence): Config::load/save and the media thumb cache resolve
    // relative paths against CWD. The desktop shell now pins CWD to the data root,
    // but direct/legacy launches may still inherit bin/ as CWD. Re-anchor here to
    // `tg_data_dir()` — the single source of truth — so artifacts can never land
    // in the release directory regardless of who spawned us.
    let data_root = crate::state::tg_data_dir();
    if let Err(e) = std::env::set_current_dir(&data_root) {
        eprintln!("[daemon] cannot set CWD to data root {}: {e}; relative artifacts may land elsewhere",
            data_root.display());
    }
    stage("cwd anchored to data root");

    let config = Config::load();
    stage("config loaded");

    // 绑定到非回环地址（容器/远程部署常见）时，若未配置 token 仅告警不阻断：
    // 本地 docker / 私网部署通常不需要鉴权，强制 token 反而阻碍启动。
    // 若要公网暴露，请设置 SURGE_TOKEN（或 ORIG_DAEMON_TOKEN）。
    if is_non_loopback(&config.host) && config.token.is_none() {
        eprintln!(
            "[daemon] WARNING: binding {} without a token; anyone on the network can manage \
             downloads. Set SURGE_TOKEN to require Bearer auth.",
            config.host
        );
    }

    let registry = Registry::new();
    // 虚拟协议（默认，零网络自检）+ 真实 HTTP 协议（reqwest Range 下载）。
    registry.register(Arc::new(VirtualProtocol::new()));
    registry.register(Arc::new(HttpProtocol::new()));

    let (events_tx, _rx) = tokio::sync::broadcast::channel(1024);
    // 先定端口再建 state：端口是 state 的字段，`/api/config` 与端点文件都从它取，
    // 不允许出现「配置文件写 9876、实际监听 9878」的两套真源。
    let (listener, port) = bind_with_fallback(&config.host, config.port).await;
    stage(&format!("bound 127.0.0.1:{port}"));
    eprintln!(
        "orig-daemon listening on http://127.0.0.1:{port}{}",
        if port == config.port {
            String::new()
        } else {
            format!(" (configured {} was unavailable)", config.port)
        }
    );
    write_daemon_endpoint(port);
    // BUG-319：引擎任务的记录真源。打开失败只降级（下载照跑、记录会丢），
    // 绝不阻断启动 —— 与「日志不影响主流程」同一口径。
    let store = crate::task_store::TaskStore::open(&crate::state::tg_data_dir()).await;
    if store.is_none() {
        eprintln!(
            "[daemon] engine task store unavailable; download records will NOT survive a restart"
        );
    }
    stage("engine task store opened"); // BUG-1217 P0：state built 分段计时
    // BUG-805 / D2-A + D2-B：daemon 打开**自己的**媒体库
    // （`<data_dir>/media/media_library.db`），不再与 TG 插件共用
    // `<data_dir>/tg/store.db` 连接；`/api/media/*` 的注册权也已归 daemon。
    // 一次性快照迁移在停机窗口里由独立二进制 `orig-media-migrate` 显式执行，
    // 启动流程**绝不**调用 `orig_media::transfer::snapshot_into`（不可逆数据动作
    // 不允许隐式触发）。库打不开只降级，绝不阻断内核启动
    // （与 TaskStore 同一容错口径）。
    let data_dir = crate::state::tg_data_dir();
    let media_store = match orig_media::own_store::MediaStore::open(&data_dir).await {
        Ok(s) => {
            eprintln!(
                "[daemon] media store opened at {} (BUG-805 / D2-B: daemon-owned library, /api/media/* served here)",
                s.db_path().display()
            );
            Some(Arc::new(s))
        }
        Err(e) => {
            eprintln!("[daemon] media store unavailable: {e}; media routes not registered");
            None
        }
    };
    stage("daemon media store opened"); // BUG-1217 P0
    // BUG-805 / D2-B：daemon 自己装配媒体 handler 的 state。
    //
    // 关键点：这里**没有** MTProto 客户端 —— 用诚实空对象 + `Availability::Unavailable`，
    // 媒体库读端点（stats / series / items…）只吃 `st.store`，不检查 TG 可用性，
    // 所以 TG 插件进程死亡不会让资料库失明。TG 来源导入仍由 orig-tg 负责。
    // 库文件与 `MediaStore` 用的是同一个 `<data_dir>/media/media_library.db`。
    let media_state = match orig_media::store::Store::open(
        orig_media::own_store::db_file(&data_dir),
    )
    .await
    {
        Ok(s) => Some(Arc::new(
            orig_media::state::AppState::new(
                Arc::new(orig_media::unavailable::UnavailableClient::new(
                    "media library is served by orig-daemon; TG source import lives in orig-tg",
                )),
                // BUG-1216: the embedded media Config must carry the SAME absolute
                // db path as the Store above. `Config::default()` uses the relative
                // `./tg_store.db`, and `media_item_thumb` derives its cache dir from
                // `db_path.parent()/thumb-cache` — with CWD=bin that recreated
                // `bin/thumb-cache` on every thumbnail request. Absolute here keeps
                // the cache under `<data_dir>/media/thumb-cache`.
                {
                    let mut media_cfg = orig_media::config::Config::default();
                    media_cfg.db_path = orig_media::own_store::db_file(&data_dir);
                    media_cfg
                },
                orig_media::state::Availability::Unavailable(
                    "no MTProto client in daemon; media library itself is available".to_string(),
                ),
                false,
                s,
            )
            // BUG-1250 / WM8：水印检测能力来自插件注册表，orig-media 不反向依赖 daemon。
            .with_watermark_detector(Arc::new(PluginWatermarkDetector))
            // BUG-1077：把 daemon 的 SSE 广播口注入 media_state，转码完成挂源后
            // 广播 MediaChanged，前端据此失效视频详情的会话缓存并即时重读。
            .with_media_events(events_tx.clone()),
        )),
        Err(e) => {
            eprintln!("[daemon] media handler state unavailable: {e}; media routes not registered");
            None
        }
    };
    stage("media handler state built"); // BUG-1217 P0（内含 BUG-304/309 对账）
    // BUG-805 / D2-B：转码任务的消费者必须跟**注册它的宿主**在同一个进程。
    // `/api/media/transcode/*` 已归 daemon，若只有 orig-tg 在旧库上跑调度器，
    // 前端提交到 daemon 的任务会写进新库 `transcode_job` 然后永久排队 ——
    // 「提交成功却永不执行」是最典型的假绿。这里用 daemon 自己的 media_state
    // 启动常驻 worker 与自愈循环，二者都指向 `media/media_library.db`。
    let media_tasks = media_state.clone();
    let state = Arc::new(
        AppState::new(
            port,
            registry,
            events_tx,
            config.clone(),
            store.map(Arc::new),
        )
        .with_media_store(media_store)
        .with_media_state(media_state),
    );

    // M5 共享：上次显式开启过就按持久化配置恢复独立 listener。网卡已消失 / 端口被占
    // 时 restore() 会如实把 enabled 置回 false（feature-share.md §6，不假绿）。
    // 放在所有其它 spawn 之前：它只 bind 一次，失败也不影响下载内核可用性。
    state.share.restore(state.clone()).await;
    stage("share listener restored"); // BUG-1217 P0

    // M6/F8（装上即可用）：daemon 重启后按注册表 enabled 恢复 service 插件进程。
    // 核心服务可用性不受单个插件影响——恢复失败只记日志，不阻断 listen。
    // 放在 axum::serve 之前，保证 APP 一连上 /api/config 时插件已在拉起队列中。
    state.restore_registry_plugins().await;
    stage("registry plugins restore queued"); // BUG-1217 P0
    // BUG-1218 P0：注册表插件运行期 watchdog。restore 只覆盖启动瞬间；
    // 进程退出后的自愈与限频重启由这条常驻任务负责，通用、不认插件 id。
    {
        let st = state.clone();
        tokio::spawn(async move { st.registry_plugin_watchdog().await; });
    }

    if let Some(ms) = media_tasks {
        orig_media::transcode::init_scheduler(ms.clone()).await;
        orig_media::routes::spawn_transcode_repair_loop(ms);
        eprintln!("[daemon] media transcode scheduler + repair loop started on daemon-owned store");
    }
    stage("transcode scheduler started"); // BUG-1217 P0

    // TG 可选插件：按配置拉起 orig-tg 子进程（注入主配置代理）。
    //
    // ★ BUG-448：**必须 spawn，不能 await。** `tg_start()` 内部会等 orig-tg 真的开始
    // 监听，上限 `TG_START_WAIT_TIMEOUT = 30s`（state.rs:56）。原先它挡在 `axum::serve`
    // 之前 ⇒ 端口已 bind 但**不应答 `/health`**，最长 30 秒；而桌面壳只等 5 秒
    // （`lib.rs::spawn_daemon`）⇒ 每次都判超时、丢弃子进程句柄（不 kill）⇒ 孤儿 daemon
    // 与新实例抢端口，后起者 `panic!` 退出。用户侧看到的就是「一开就死 / 卡很久才活」。
    //
    // 纪律：**核心服务（下载内核）的可用性不得由可选插件（TG）的可用性决定。**
    // `/health` 回答的是「内核在不在」，与「Telegram 连没连上」无关。
    // 插件拉起失败不影响内核：原因进 `tg_last_error`（设置页可见），由下方 `tg_supervise`
    // 巡检自愈 —— 后者本来就是这条腿的长期负责人。
    if config.tg_enabled {
        let st = state.clone();
        tokio::spawn(async move {
            match st.tg_start().await {
                Ok(_) => eprintln!("orig-tg plugin started"),
                // BUG-177：拉起失败必须**留痕**（原因已进 `tg_last_error`，设置页可见）。
                Err(e) => eprintln!("failed to start orig-tg plugin: {e}"),
            }
        });
    }
    // TG 托管巡检：daemon 是 orig-tg 的唯一所有者，开启却没在服务要自愈。
    // 与上面这一次性拉起互补 —— 后者覆盖启动瞬间，前者覆盖运行期崩溃/退出。
    {
        let st = state.clone();
        tokio::spawn(async move { st.tg_supervise().await });
    }
    // BUG-505：活动快照探测与广播（**唯一轮询点**，替代前端 5 处定时器）。
    {
        let st = state.clone();
        tokio::spawn(async move { st.activity_watch().await });
    }

    // BUG-319 启动恢复：把上次进程留下的未完成行重新入队；入队失败的行以
    // 「已中断」的真相留在列表里（记录不丢、也不假装还在跑）。
    //
    // 走 spawn 而非直接 await：恢复要对每个 URL 做一次探测（网络往返），
    // 卡在启动路径上会让整个 daemon 的就绪时间被源站响应时间决定。
    {
        let st = state.clone();
        tokio::spawn(async move { routes::recover_engine_tasks(&st).await });
    }

    // BUG-866：启动即预热 ffmpeg 能力探测。
    //
    // 播放流走**本进程**（19786）：冷条目实测首帧 4505ms，其中 4.5s 全是一次同步
    // 探测（`-hwaccels`/`-encoders`/`nvidia-smi`/WMI），发生在用户点播放那一刻。
    // `ffmpeg_config` 的 epoch 缓存是**本进程内**静态 ⇒ 预热必须在 daemon 侧做；
    // 放 orig-tg（19787，只有 `/api/tools`）等于没做。
    {
        // `media_state` 才是 daemon 侧服务 `/api/media/*` 的那个 state（`None` = 媒体库
        // 不可用，此时不预热；播放端点本身也没注册）。
        if let Some(ms) = state.media_state.clone() {
            tokio::spawn(async move {
                // 延后 3s：预热本身是 4–5s 的 ffmpeg 探测，与 daemon 启动期的
                // monitor 首扫 / hash backfill 撞在一起会超过 `PROBE_TIMEOUT`(5s)
                // ⇒ 实测预热结论会退化成「本机未探测到可用硬解」（假结论）。
                // 用户点播放通常也在这之后，3s 足够把缓存备好。
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                orig_media::routes::warm_ffmpeg_config(ms.as_ref()).await;
            });
        }
    }

    // CORS：桌面端用内置白名单；远程/容器部署经 ORIG_CORS_ORIGINS 显式放行管理端源。
    // 注意：`router` 消费 `Arc<AppState>`，这里传 clone，保留 `state` 给下方优雅停机闭包。
    let app: Router = routes::router(state.clone()).layer(build_cors(&state));
    stage("state built; serving /health from here");

    // 生命周期提示（daemon 是 windows_subsystem，无控制台 —— 落文件 + 控制台双写）：
    // 明确告诉用户「启动了什么、归谁管、怎么停、怎么更新」，对应「启动内容要有明确提示」。
    let pid = std::process::id();
    let banner = format!(
        "[orig-daemon] pid={pid} listening on http://127.0.0.1:{port} \
         | TG plugin auto-managed (orig-tg child is auto-restarted if it exits) \
         | shutdown: kill this process (orig-tg child stops with it) \
         | update orig-tg: write redeploy signals via dev_services.py (do NOT kill this process)"
    );
    eprintln!("{banner}");
    crate::state::daemon_log(&format!(
        "daemon started pid={pid} listening on 127.0.0.1:{port}; TG plugin auto-managed; \
         for updates write redeploy signals (see dev_services.py); to stop, kill this process"
    ));
    // 启动即清理上次可能遗留的握手信号，避免 AI 崩溃导致一开机就停 tg 卡死。
    crate::state::clear_stale_redeploy_signals();

    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
        eprintln!("[orig-daemon] shutdown signal received — stopping orig-tg child and exiting");
        crate::state::daemon_log("daemon shutting down — stopping orig-tg child");
        state.tg_stop().await;
    };
    tokio::select! {
        _ = axum::serve(listener, app) => {
            // BUG-586：HTTP 服务意外返回（正常应常驻到 Ctrl+C）——留痕再退出。
            daemon_exit_logged("axum::serve returned unexpectedly — HTTP server stopped");
        }
        _ = shutdown => {
            daemon_exit_logged("shutdown signal (Ctrl+C) — stopping orig-tg child and exiting");
        }
    }
}
