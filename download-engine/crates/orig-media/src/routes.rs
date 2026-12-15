//! HTTP 路由：orig-tg 对外契约（REST）。与 orig-daemon 的 9876 端口独立。
//!
//! 端点：
//!   GET  /health                     -> {status:ok}
//!   GET  /api/tg/session             -> SessionView（登录阶段）
//!   POST /api/tg/start               -> 发起登录（发送验证码）
//!        body: {"phone":"+86..."}
//!   POST /api/tg/code                -> 提交验证码/2FA 密码
//!        body: {"code":...} / {"password":...}
//!   GET  /api/tg/dialogs             -> [Channel] 订阅频道枚举（未登录返回 401）
//!   GET  /api/tg/messages/:chat_id?limit=100 -> [MediaItem] 频道媒体历史（未登录返回 401）

use serde::Serialize;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use libsql::params;
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncReadExt;
use tokio_stream::wrappers::ReceiverStream;

use crate::login::{ClientError, DownloadOutcome, LoginPhase, MediaRange};
use crate::monitor;
use crate::state::{AppState, Availability, WatermarkDetectRequest, WatermarkOcrHit};
use crate::ffmpeg_caps::{
    describe, describe_with_errors, probe_ffmpeg, probe_gpus, FfmpegConfig, GpuProbe, HwAccel,
    ProbeOutcome,
};
use crate::store::{CacheTask, StoredQuery};


/// 内嵌独立网页调试界面（GET /）：登录 / 枚举 / 拉史 / 下载一页完成。
pub async fn debug_page() -> impl IntoResponse {
    axum::response::Html(DEBUG_PAGE)
}

pub async fn health() -> impl IntoResponse {
    Json(json!({"status": "ok"}))
}

/// BUG-1169 / BUG-1170：媒体库写完后必须告诉前端「详情缓存失效，重读」。
///
/// BUG-1077 已为转码挂源建了 `media-changed` SSE 通道，但重归走的
/// `move-to-slot` / `episodes/:id/images` 从不广播 ⇒ 用户在写之前打开过剧集详情时，
/// `loadSeriesDetail` 的会话缓存仍返回旧分集列表，刚落位的 EP7 就「丢失」了
/// （DB 里其实已经在）。两个端点复用同一条通道，不新增私有事件名。
fn emit_media_changed(st: &AppState, payload: serde_json::Value) {
    if let Some(tx) = &st.media_events {
        // 订阅者全断开时 send 返回 Err，写已经成功，不能因此把请求判失败。
        let _ = tx.send(orig_core::protocol::SseEvent::MediaChanged(payload));
    }
}

/// BUG-1170：重试耗尽后仍被写锁挡住，给稳定 code + 可操作文案，不把 SQLite 内部串
/// 直出给用户。其它错误保持原路径（不掩盖 409/422/数据问题）。
fn media_write_error(st: &AppState, tag: &str, e: &libsql::Error) -> ApiError {
    let s = e.to_string().to_lowercase();
    if s.contains("locked") || s.contains("busy") {
        st.push_log(&format!("[{tag}] 503 media-write-busy: {e}"));
        ApiError::with_code(
            StatusCode::SERVICE_UNAVAILABLE,
            "media-write-busy",
            "媒体库正在写入，请稍后重试本次操作",
        )
    } else {
        st.push_log(&format!("[{tag}] 500: {e}"));
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())
    }
}

pub async fn session(State(st): State<Arc<AppState>>) -> impl IntoResponse {
    let view = st.client.view().await;
    // 可用性与登录阶段**正交**：`available=false` 是「TG 不可用（含原因）」，
    // 绝不是「未登录」。二者混同正是 BUG-023 的界面现象（故障被读成登录态丢失）。
    Json(json!({
        "phase": view.phase,
        "phone": view.phone,
        "user_id": view.user_id,
        "available": st.availability.is_ready(),
        "reason": st.availability.reason(),
        // BUG-178：凭证是否已配置。
        //
        // 缺这个字段时，「没配凭证」与「Telegram 连不上」被压成同一个
        // `available=false`，前端只能一律渲染「Telegram 不可用」—— 于是**待用户完成的
        // 动作**（去设置页填 api_id/api_hash、登录）被说成了故障，而设置页同时显示
        // 「Telegram 插件：运行中」，两处自相矛盾。有了它，前端才能把二者分开：
        // 未配置 → 引导配置；已配置连不上 → 如实报链路故障 + 由 daemon 自愈。
        "api_configured": st.config.api_id.is_some() && st.config.api_hash.is_some(),
    }))
}

/// GET /api/tg/logs?lines=N — 最近 N 条诊断日志（新→旧）。
#[derive(Deserialize)]
pub struct LogsQuery {
    #[serde(default = "default_logs_lines")]
    lines: usize,
}

fn default_logs_lines() -> usize {
    50
}

pub async fn logs(State(st): State<Arc<AppState>>, Query(q): Query<LogsQuery>) -> impl IntoResponse {
    Json(st.logs.recent(q.lines))
}

/// GET /api/tg/diag — 运行诊断快照（端口/可用性/代理/会话阶段/是否有 API 凭证）。
///
/// `available` + `unavailable_reason` 取代了旧的 `api_mode` 字符串：后者是纯展示标签，
/// 没有任何代码据它分支，故障因此对系统其余部分不可见（BUG-023）。
pub async fn diag(State(st): State<Arc<AppState>>) -> impl IntoResponse {
    let view = st.client.view().await;
    // 存量撞名（BUG-104）：本端点是**手动**触发的诊断快照（AccountsPanel 按钮），
    // 不在任何轮询路径上，故这里的 DB 读不构成轮询压力。
    let collisions = st.store.duplicate_file_paths(20).await.unwrap_or_default();
    // BUG-106：链路活性必须参与健康判定。此前 `health` 恒为 "ok"、只读本地状态，
    // 于是 sender runner 死后「全部接口报绿、实际全残」—— 用户只能在点了某个真发
    // 请求的功能时才撞见裸露的 400。链路断了就如实报 degraded。
    let link_alive = st.client.link_alive();
    let health = if link_alive { "ok" } else { "degraded" };
    let tp = transfer_path_json(st.config.proxy.as_deref(), st.config.proxy_source.as_deref());
    Json(json!({
        "health": health,
        // 与 `health` 同源但更直白，便于调用方直接判真假而不用比对字符串。
        "link_alive": link_alive,
        "port": st.config.port,
        "available": st.availability.is_ready(),
        "mode": st.availability.label(),
        "unavailable_reason": st.availability.reason(),
        // 合成数据必须自报家门，避免被当成真实数据（仅 `--features mock` 构建可能为 true）。
        "mock": st.mock,
        "api_configured": st.config.api_id.is_some() && st.config.api_hash.is_some(),
        // BUG-920：口径与任务行三件套完全一致（同一个 `transfer_path_json`），
        // 避免「诊断页说代理 A、任务行说代理 B」的分裂。
        //
        // `proxy` 保留键名是为了不破坏既有调用方，但**值已脱敏**：抛掉 `user:pass@`。
        // 这串会出现在界面上、被截图、被贴到对话里 —— 凭据不该跟着走；而
        // `scheme://host:port` 足够认出是哪台代理，判定力一点没少。
        "proxy": match tp["proxyEndpoint"].as_str() {
            Some(e) => json!(e),
            None => serde_json::Value::Null,
        },
        "proxy_mode": tp["proxyMode"].clone(),
        "proxy_source": tp["proxySource"].clone(),
        "proxy_endpoint": tp["proxyEndpoint"].clone(),
        "session_phase": view.phase,
        "log_lines": st.logs.len(),
        "file_path_collisions": collisions,
    }))
}

#[derive(Deserialize)]
pub struct StartReq {
    phone: String,
}

pub async fn start(
    State(st): State<Arc<AppState>>,
    Json(req): Json<StartReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 统一契约：所有 TG 端点在动作前先判可用性，故障一律 503 + 原因（不靠底层调用失败兜底）。
    ensure_available(&st)?;
    st.push_log(format!("/start phone={}", req.phone));
    let phase = match st.client.start(&req.phone).await {
        Ok(ph) => ph,
        Err(e) => {
            st.push_log(format!("/start FAILED phone={}: {e}", req.phone));
            return Err(e.into());
        }
    };
    st.push_log(format!("/start ok phone={} -> {phase:?}", req.phone));
    Ok(Json(json!({"phase": phase, "phone": req.phone})))
}

#[derive(Deserialize)]
pub struct CodeReq {
    #[serde(rename = "phone")]
    phone: String,
    #[serde(rename = "code")]
    code: Option<String>,
    #[serde(rename = "password")]
    password: Option<String>,
}

pub async fn code(
    State(st): State<Arc<AppState>>,
    Json(req): Json<CodeReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 必须先查可用性：不可用时 `view()` 返回哨兵 `Anonymous`，若直接往下走会命中
    // 下面的 `Anonymous => Authorized` 分支，**什么都没做却回「已授权」**，
    // 前端据此把账号标记成已绑定 —— 一个凭空的登录态（可用性验收 S1/S2 实测发现）。
    ensure_available(&st)?;
    let view = st.client.view().await;
    let phase = match view.phase {
        LoginPhase::PasswordRequired => match req.password.as_deref() {
            Some(p) => {
                st.push_log("/code submit 2fa password");
                match st.client.submit_password(&req.phone, p).await {
                    Ok(ph) => ph,
                    Err(e) => {
                        st.push_log(format!("/code 2fa FAILED: {e}"));
                        return Err(e.into());
                    }
                }
            }
            None => {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "two-step verification: password required",
                ))
            }
        },
        LoginPhase::CodeRequired => match req.code.as_deref() {
            Some(c) => {
                st.push_log("/code submit code");
                match st.client.submit_code(&req.phone, c).await {
                    Ok(ph) => ph,
                    Err(e) => {
                        st.push_log(format!("/code FAILED code: {e}"));
                        return Err(e.into());
                    }
                }
            }
            None => {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "code required"))
            }
        },
        // 已授权时重复提交验证码：沿用既有幂等语义，视为成功。
        LoginPhase::Authorized => LoginPhase::Authorized,
        // 未登录却提交验证码：这是调用流程错误，绝不能当成成功。
        // （原实现与 Authorized 合并成一支直接返回 Authorized，构成伪造登录态。）
        LoginPhase::Anonymous => {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "no pending login: request a code first",
            ))
        }
    };
    st.push_log(format!("/code ok -> {phase:?}"));
    if phase == LoginPhase::PasswordRequired {
        return Ok(Json(json!({"phase": phase, "next": "submit password"})));
    }
    Ok(Json(json!({"phase": phase})))
}

fn default_dialog_limit() -> u32 {
    50
}

#[derive(Deserialize)]
pub struct DialogsQuery {
    #[serde(default = "default_dialog_limit")]
    limit: u32,
    #[serde(default)]
    offset: i64,
    #[serde(default)]
    refresh: u32,
}

/// GET /api/tg/dialogs?limit=&offset=&refresh= — 缓存优先分页 + 后台全量扫描。
///
/// v0.4.0 语义（修复假增量 BUG-013）：
/// - **永远先读 SQLite 缓存**分页返回，HTTP 请求不被 Telegram 枚举阻塞（本地真列表）；
/// - 缓存为空（首启）或 `refresh=1` 时，后台 spawn 一次**全量** `client.dialogs()`
///   逐条 upsert；扫描期间 `scanning=true`，前端轮询直到翻为 false；
/// - 返回 `{items,total,hasMore,scanning}`。refresh 不清缓存（旧数据先顶着，避免闪烁）。
///
/// BUG-179：客户端不可用（离线模式 / MTProto 断开）**不再拒绝服务本地缓存**。
/// `dialog_cache` 本身就是历史已授权会话的落库结果 —— 「连不上 Telegram」
/// 是链路状态，不是「本地没有数据」；旧逻辑把两者压成同一个 503，
/// 用户在调试模式下看着 516 条本地频道缓存却什么都拿不到。
/// 客户端不可用时：跳过鉴权与实时 folder 修正、不触发扫描，纯服务缓存；
/// 缓存也为空时才如实报 503（附可用性原因，可行动）。
pub async fn dialogs(State(st): State<Arc<AppState>>, Query(q): Query<DialogsQuery>) -> Result<impl IntoResponse, ApiError> {
    let client_ready = st.availability.is_ready();
    let mut total = st
        .store
        .count_dialogs()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    if !client_ready {
        if total == 0 {
            // 本地没有可服务的缓存、客户端又不可用：如实报原因，绝不伪装成空列表。
            let reason = st
                .availability
                .reason()
                .unwrap_or("telegram client unavailable");
            return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, reason));
        }
    } else {
        ensure_authorized(&st).await?;
        // 首启无缓存，或显式刷新：触发后台全量扫描（内部自行去重，不会并发重复跑）。
        if total == 0 || q.refresh != 0 {
            spawn_dialog_scan(st.clone());
        }
    }

    let mut items = st
        .store
        .read_dialogs(q.offset.max(0), q.limit.clamp(1, 200))
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // folder 实时修正（BUG-017）：dialog_cache.folder 覆盖不全（历史扫描缺列），
    // 以 TG 实时 DialogFilter 的 channel_ids 映射为准覆盖；读取失败时静默保留旧值。
    // 客户端不可用时 `folders()` 自然 Err → 走既有降级路径，本地 folder 原样返回。
    if let Ok(folders) = st.client.folders().await {
        let mut map: std::collections::HashMap<i64, &str> = std::collections::HashMap::new();
        for f in folders.iter() {
            for id in f.channel_ids.iter() {
                map.insert(*id, f.title.as_str());
            }
        }
        for it in items.iter_mut() {
            if let Some(title) = map.get(&it.id) {
                it.folder = Some((*title).to_string());
            }
        }
    }
    if client_ready {
        total = st
            .store
            .count_dialogs()
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    }
    let has_more = total > q.offset.max(0) + (q.limit.clamp(1, 200)) as i64;
    Ok(Json(json!({
        "items": items,
        "total": total,
        "hasMore": has_more,
        "scanning": st.is_scanning(),
    })))
}

/// 触发一次后台全量会话扫描（幂等去重：已在扫描时直接忽略）。
///
/// 全量枚举后逐条 upsert 到 `dialog_cache`；同时 grammers 实现会在枚举时
/// 填充 PeerRef 内存缓存，加速后续媒体/消息请求。
pub fn spawn_dialog_scan(st: Arc<AppState>) {
    use std::sync::atomic::Ordering;
    // compare_exchange：false -> true 才启动，杜绝并发重复全量枚举。
    if st
        .dialog_scanning
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    st.push_log("dialog scan: background full scan started");
    tokio::spawn(async move {
        let outcome = async {
            let channels = st
                .client
                .dialogs()
                .await
                .map_err(|e| e.to_string())?;
            let n = channels.len();
            for ch in &channels {
                st.store
                    .upsert_dialog(ch)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            Ok::<_, String>(n)
        }
        .await;
        st.dialog_scanning.store(false, Ordering::SeqCst);
        match outcome {
            Ok(n) => st.push_log(format!("dialog scan: done, cached {n} dialogs")),
            Err(e) => st.push_log(format!("dialog scan: FAILED: {e}")),
        }
    });
}

/// `Cache-Control` for a full-size photo proxied on demand from Telegram (BUG-117)。
///
/// `private`（不是 `public`）：这些是**登录用户自己的**媒体，共享缓存不得留存。
/// 值与缩略图端点（`thumb`）一致，但语义不同 —— 缩略图是海报，本条是「查看原图」。
const PHOTO_PROXY_CACHE_CONTROL: &str = "private, max-age=86400";

/// 由传输域的 [`MediaStream`] 构造 HTTP 响应。
///
/// 在线流（`GET /api/tg/file/...`）与 BUG-117 的全尺寸原图代理**共用此实现**，
/// 使 Range / 206 / `Content-Range` 契约只定义一次。`range` 必须是**同一个**
/// 传给 `Client::media` 的值：206 分支据此决定是否回 `Content-Range`。
/// BUG-114：把远程（grammers 直透）字节流按**与本地投递同一套**速率策略节流。
///
/// 原实现 `Body::from_stream(stream.body)` 是零背压直透：服务端以链路极限灌数据，
/// 解码器只按「码率 × 倍速」消费，Chromium 读满 buffer 即 abort 再重取同一区域
/// （BUG-033 实测 2x 下 137 请求 / 63x 冗余）。本地路径早已有节流（`serve_local_file`），
/// 在线路径漏了 —— 这里补上，速率口径完全复用 `delivery_bps`（含 BUG-199 的环回豁免
/// 与 `ORIG_TG_DELIVERY_BPS` 覆盖），不另立一套阈值。
///
/// 上游的有界预读由 `grammers::media` 的定长 channel 提供（容量 4/2），慢消费者
/// 会把反压传回 MTProto 读取循环。
fn throttle_remote_body(
    body: std::pin::Pin<Box<dyn futures::Stream<Item = Result<Vec<u8>, std::io::Error>> + Send>>,
    total: Option<u64>,
) -> axum::body::Body {
    use futures::StreamExt as _;
    let bps = delivery_bps(total.unwrap_or(0), None);
    if bps <= 0.0 {
        return axum::body::Body::from_stream(body);
    }
    let burst_secs = std::env::var("ORIG_TG_DELIVERY_BURST_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .unwrap_or(DELIVERY_BURST_SECS);
    let started = std::time::Instant::now();
    let throttled = futures::stream::unfold((body, 0u64), move |(mut src, sent)| async move {
        let chunk = src.next().await?;
        let mut sent = sent;
        if let Ok(bytes) = &chunk {
            sent += bytes.len() as u64;
            let lag = delivery_due_secs(sent, bps, burst_secs) - started.elapsed().as_secs_f64();
            if lag > 0.0 {
                tokio::time::sleep(std::time::Duration::from_secs_f64(lag)).await;
            }
        }
        Some((chunk, (src, sent)))
    });
    axum::body::Body::from_stream(throttled)
}

fn media_stream_response(
    stream: crate::login::MediaStream,
    range: Option<MediaRange>,
    cache_control: &'static str,
) -> Response {
    // BUG-114：远程流必须与本地投递同速（不再零背压直透）。
    let mut res = Response::new(throttle_remote_body(stream.body, stream.total_size));
    let ct = HeaderValue::from_str(&stream.content_type)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    res.headers_mut().insert(header::CONTENT_TYPE, ct);
    res.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));

    match range {
        // 206 Partial Content：带 Content-Range + Content-Length。
        Some(_) => {
            let total_str = stream
                .total_size
                .map_or_else(|| "*".to_string(), |t| t.to_string());
            let cr = format!("bytes {}-{}/{}", stream.start, stream.end, total_str);
            if let Ok(v) = HeaderValue::from_str(&cr) {
                res.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            let len_str = (stream.end - stream.start + 1).to_string();
            if let Ok(v) = HeaderValue::from_str(&len_str) {
                res.headers_mut().insert(header::CONTENT_LENGTH, v);
            }
            *res.status_mut() = StatusCode::PARTIAL_CONTENT;
        }
        // 200 整段：已知总长时给 Content-Length。
        None => {
            if let Some(total) = stream.total_size {
                if let Ok(v) = HeaderValue::from_str(&total.to_string()) {
                    res.headers_mut().insert(header::CONTENT_LENGTH, v);
                }
            }
        }
    }
    res
}

/// 416 Range Not Satisfiable：`Content-Range: bytes */total`（total 未知时 `*`）。
fn media_range_not_satisfiable(total: Option<u64>, cache_control: &'static str) -> Response {
    let total_str = total.map_or_else(|| "*".to_string(), |t| t.to_string());
    let mut res = Response::new(axum::body::Body::empty());
    if let Ok(v) = HeaderValue::from_str(&format!("bytes */{total_str}")) {
        res.headers_mut().insert(header::CONTENT_RANGE, v);
    }
    res.headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    *res.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
    res
}

/// GET /api/tg/file/:chat_id/:message_id — 媒体在线流（原始字节，不转 JSON）。
///
/// 照片返回 `image/jpeg`，文档按其 mime-type 返回 content-type；供前端
/// `<img src>` / `<video src>` 在线预览/点播。`cache-control: no-store` 不过度缓存。
///
/// 支持 HTTP Range：视频/文档按区间局部拉取并用 206 Partial Content 返回
/// （Content-Range / Accept-Ranges: bytes / Content-Length），播放器只取当前播放段，
/// 从而显著降低 Telegram 拉取带宽。无 Range 时整段 200 返回。
pub async fn media_file(
    State(st): State<Arc<AppState>>,
    Path((chat_id, message_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    ensure_authorized(&st).await?;
    let range = parse_range(headers.get(header::RANGE))?;

    match st.client.media(chat_id, message_id, range).await {
        Ok(stream) => Ok(media_stream_response(stream, range, "no-store")),
        // 区间不可满足 → 416，Content-Range: bytes */total。
        Err(ClientError::UnsatisfiableRange(total)) => {
            Ok(media_range_not_satisfiable(total, "no-store"))
        }
        Err(e) => Err(e.into()),
    }
}

/// 解析 `Range: bytes=...` 请求头。返回需局部拉取的区间；无法解析/多段/非 bytes 单位
/// 一律视为无 Range（整段 200 返回，符合 HTTP 语义）。
fn parse_range(value: Option<&HeaderValue>) -> Result<Option<MediaRange>, ApiError> {
    let Some(v) = value else { return Ok(None) };
    let Ok(text) = v.to_str() else {
        return Ok(None);
    };
    let text = text.trim();
    if !text.starts_with("bytes=") {
        return Ok(None); // 非 bytes 单位或其它 Range 形式：忽略
    }
    let spec = text["bytes=".len()..].trim();
    if spec.contains(',') {
        return Ok(None); // 多段 Range 不支持：回退整段 200
    }
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return Ok(None);
    };
    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() && end_s.is_empty() {
        return Ok(None);
    }

    // bytes=-N（末尾 N 字节）
    if start_s.is_empty() {
        let Ok(tail) = end_s.parse::<u64>() else {
            return Ok(None);
        };
        if tail == 0 {
            return Ok(None);
        }
        return Ok(Some(MediaRange::Tail(tail)));
    }

    let Ok(start) = start_s.parse::<u64>() else { return Ok(None) };

    // bytes=start-（开放）
    if end_s.is_empty() {
        return Ok(Some(MediaRange::Open(start)));
    }

    // bytes=start-end（闭区间）
    let Ok(end) = end_s.parse::<u64>() else { return Ok(None) };
    if end < start {
        return Ok(Some(MediaRange::Closed(start, start))); // 规范：退化，客户端会处理
    }
    Ok(Some(MediaRange::Closed(start, end)))
}

/// 仅取 `Range` 头的起始字节偏移（B 路径用：判断 `.part` 已落盘足够字节即可 206 服务）。
/// 解析失败/非 `bytes=` 单位/尾部计数（`bytes=-N`）一律返回 None（交由直播流处理）。
#[allow(dead_code)]
fn range_start_only(rstr: &str) -> Option<u64> {
    let text = rstr.trim();
    if !text.starts_with("bytes=") {
        return None;
    }
    let spec = text["bytes=".len()..].trim();
    let (start_s, _) = spec.split_once('-')?;
    let start_s = start_s.trim();
    if start_s.is_empty() {
        return None; // bytes=-N（末尾计数）不在本辅助范围内
    }
    start_s.parse::<u64>().ok()
}

/// GET /api/tg/folders — 用户自定义分组（DialogFilter）。
///
/// **失败降级而非裸抛 400（BUG-106）**：原实现 `st.client.folders().await?` 会把
/// grammers 传输层原文（`request error: dropped (cancelled)`）直接变成 400 响应体，
/// 前端只能原样弹给用户。而**同一个失败**在 `dialogs` handler 里是
/// `if let Ok(folders) = ...` 被容忍的 —— 同一依赖两种容错策略，本身就是缺陷。
///
/// 这里统一为「降级 + 留痕」：**响应体仍是数组**（前端 `listTgFolders(): Promise<TgFolder[]>`，
/// 改形状会直接破坏解析），失败时返回空数组 —— 左栏退化为只显示「未分组」，
/// 而不是把传输层原文弹给用户。原因必须记进 `/api/tg/logs`（**绝不静默吞错**），
/// 链路活性另由 `GET /api/tg/diag` 的 `link_alive` 如实暴露。
pub async fn folders(State(st): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    match st.client.folders().await {
        Ok(folders) => Ok(Json(folders)),
        Err(e) => {
            let reason = e.to_string();
            // 链路已断时给出可行动的说明，而不是让上层去猜传输层原文。
            let hint = if st.client.link_alive() {
                "folders request failed"
            } else {
                "MTProto link is down (sender runner exited); restart orig-tg to recover"
            };
            st.push_log(&format!("/api/tg/folders: degraded to [] -> {reason} ({hint})"));
            Ok(Json(vec![]))
        }
    }
}

#[derive(Deserialize)]
pub struct MsgQuery {
    #[serde(default = "default_limit")]
    limit: u32,
    /// 历史游标（exclusive）：只返回 message_id < beforeId 的媒体；缺省从最新开始。
    #[serde(rename = "beforeId", default)]
    before_id: Option<i64>,
}

fn default_limit() -> u32 {
    30
}

/// `GET /api/tg/link?url=...` 的入参（BUG-544-B）。
#[derive(Deserialize)]
pub struct LinkQuery {
    /// 原始 `t.me` 链接（前端从消息正文里提取出来，原样传，不预解析）。
    url: String,
}

/// GET /api/tg/link?url=<t.me 链接> — 解析被引用的帖子（BUG-544-B）。
///
/// 返回 `{"preview": {...}}` 或 `{"preview": null}`：
/// **解不出不是错误**（私有频道 / 已删除 / 无权限 / 不是帖子链接），前端据此降级为纯链接。
/// 只有「链路本身挂了」才 503 —— 与 `messages` 同一分诊口径（BUG-106）。
pub async fn link_preview(
    State(st): State<Arc<AppState>>,
    Query(q): Query<LinkQuery>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    match st.client.link_preview(&q.url).await {
        Ok(p) => Ok(Json(json!({ "preview": p }))),
        Err(e) => {
            let reason = e.to_string();
            let hint = if st.client.link_alive() {
                "link preview failed"
            } else {
                "MTProto link is down; restart orig-tg to recover"
            };
            st.push_log(&format!("/api/tg/link?url={}: failed -> {reason}", q.url));
            Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("{hint}: {reason}"),
            ))
        }
    }
}

pub async fn messages(
    State(st): State<Arc<AppState>>,
    Path(chat_id): Path<i64>,
    Query(q): Query<MsgQuery>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    let limit = q.limit.clamp(1, 100);
    // BUG-106：不再把传输层原文裸抛成 400。
    //
    // **这里刻意不降级成空列表** —— 「这个频道没有消息」和「这次没取到消息」是两回事，
    // 返回 `items: []` 会让用户以为频道是空的（把失败伪装成成功）。故如实返回 503，
    // 并把「链路已断 → 重启 orig-tg 可恢复」作为可行动提示一并返回。
    match st.client.messages(chat_id, limit, q.before_id).await {
        Ok(items) => {
            // 拉满一页则可能还有更早历史；不足一页说明已到顶。
            let has_more = items.len() as u32 >= limit;
            Ok(Json(json!({"items": items, "hasMore": has_more})))
        }
        Err(e) => {
            let reason = e.to_string();
            let hint = if st.client.link_alive() {
                "messages request failed"
            } else {
                "MTProto link is down; restart orig-tg to recover"
            };
            st.push_log(&format!(
                "/api/tg/messages/{chat_id}: failed -> {reason} ({hint})"
            ));
            Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("{hint}: {reason}"),
            ))
        }
    }
}

/// GET /api/tg/message/:chat_id/:message_id — 定点取单条媒体消息（BUG-646）。
///
/// 与 `/api/tg/messages/:chat_id` 的分工：
/// - `messages` = **历史浏览**（从新到旧、可翻页），用于面板 feed；
/// - `message`  = **定位**（按 id 直取一条），用于「在 TG 中查看」这类跳转。
///
/// 三种结果必须**互相可辨**，不能都压成 404：
///   200 `{item}` —— 拿到了（可能在本地库里没有，但 Telegram 上有）；
///   404 `{code:"not_found"}` —— 这个 id 不存在（多半已删除）；
///   503 —— 取不到（链路断/超时），是可重试的故障，不是「没有这条」。
pub async fn message_by_id(
    State(st): State<Arc<AppState>>,
    Path((chat_id, message_id)): Path<(i64, i64)>,
) -> Result<Response, ApiError> {
    ensure_authorized(&st).await?;
    match st.client.message_by_id(chat_id, message_id).await {
        Ok(Some(item)) => Ok(Json(json!({"item": item})).into_response()),
        Ok(None) => {
            st.push_log(&format!(
                "/api/tg/message/{chat_id}/{message_id}: not found (deleted or non-media)"
            ));
            Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "message not found: deleted, out of range, or not a media message",
            ))
        }
        Err(e) => {
            let reason = e.to_string();
            let hint = if st.client.link_alive() {
                "single message request failed"
            } else {
                "MTProto link is down; restart orig-tg to recover"
            };
            st.push_log(&format!(
                "/api/tg/message/{chat_id}/{message_id}: failed -> {reason} ({hint})"
            ));
            Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("{hint}: {reason}"),
            ))
        }
    }
}

/// GET /api/tg/thumb/:chat_id/:message_id — 轻量缩略图（image/jpeg 字节流）。
///
/// 列表海报专用：优先返回 TL 内嵌 Cached 缩略图（零网络往返），无内嵌时下载 <=480px
/// 的小尺寸。无可用缩略图返回 404，前端自行降级占位。短缓存 1 天。
pub async fn thumb(
    State(st): State<Arc<AppState>>,
    Path((chat_id, message_id)): Path<(i64, i64)>,
) -> Result<Response, ApiError> {
    ensure_authorized(&st).await?;
    // BUG-106：缩略图是列表海报专用，**取不到就该让前端降级占位（404）**，
    // 而不是把传输层原文裸抛成 400。
    //
    // 链路一断，一页几十张缩略图会刷出几十个 `400 dropped (cancelled)`，
    // 用户看到的是「整个 TG 功能 400」，实际只是图片暂时取不到 ——
    // 错误被放大成与真实影响完全不成比例的样子。故统一按 404（无缩略图）处理，
    // 但**必须留痕**：链路状态另由 `/api/tg/diag.link_alive` 如实暴露。
    let t = match st.client.thumb(chat_id, message_id).await {
        Ok(Some(t)) => t,
        Ok(None) => {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "thumbnail not available"));
        }
        Err(e) => {
            let reason = e.to_string();
            let hint = if st.client.link_alive() {
                "thumbnail request failed"
            } else {
                "MTProto link is down; restart orig-tg to recover"
            };
            // 高频路径：节流留痕（同一分钟最多一条），避免日志被冲垮掩盖真病因。
            st.push_log_throttled(
                "thumb",
                60,
                format!("/api/tg/thumb/{chat_id}/{message_id}: degraded -> {reason} ({hint})"),
            );
            return Err(ApiError::new(StatusCode::NOT_FOUND, "thumbnail not available"));
        }
    };
    let mut res = Response::new(axum::body::Body::from(t.bytes));
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&t.content_type)
            .unwrap_or_else(|_| HeaderValue::from_static("image/jpeg")),
    );
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    Ok(res)
}

#[derive(Deserialize)]
pub struct DownloadReq {
    #[serde(rename = "dir")]
    dir: Option<String>,
}

/// GET /api/tg/local/:chat_id/:message_id — 播放已缓存到本地的文件（支持 Range）。
///
/// 读取 `media_message.file_path`（download 成功时记录的绝对路径）直接流式回本地字节，
/// 不回源 Telegram。未缓存/文件被移动时返回 404，前端降级在线流。
pub async fn local_file(
    State(st): State<Arc<AppState>>,
    Path((chat_id, message_id)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let db_err = |e: libsql::Error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());

    let Some(msg) = st.store.get_message(chat_id, message_id).await.map_err(db_err)? else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "message not stored"));
    };
    let Some(path) = msg.file_path.clone() else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "file not cached"));
    };
    // 契约与媒体库条目投递完全一致（见 serve_local_file）：
    // Range / ETag / Last-Modified / MIME 判定只有一处实现，避免「已缓存播放」退化。
    // P2：存在性判定以解析后的绝对路径为准（相对 = 库根相对）。
    // BUG-323：解析后必须落在**下载路径**之内 —— 下载路径是所有权限的限制路径，
    // 存量里按旧库根写死的绝对路径正落在这道闸门外，一律 403（不静默服务）。
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let path = crate::cache::resolve_managed_path(&download_root, &lib_root, &path)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::FORBIDDEN,
                "cached file path is outside the managed download root (BUG-323)",
            )
        })?
        .to_string_lossy()
        .into_owned();
    if !std::path::Path::new(&path).exists() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "cached file missing"));
    }
    serve_local_file(&path, msg.media_type.as_deref(), msg.duration, &headers, None).await
}

/// 下载目录当前生效值（= 受管根 / 权限边界，BUG-323）。
///
/// 与 [`crate::store::Store::download_root`] **同源**：env `ORIG_TG_DOWNLOAD_DIR`
/// > app_setting `download_dir` > 平台默认下载目录（`~` 展开在那一侧统一做，
/// BUG-071）。此处不再自己拼第三条链 —— 下载路径是全部文件的唯一容器，
/// 只允许一处解析（此前它读 `st.config.download_dir`，与 store 侧各算一套）。
pub async fn effective_download_dir(st: &AppState) -> String {
    // 出参形态统一 `/`（2026-10-22）：这个值会被写进 `GET /api/tg/config`
    // 的 `downloadDir`，前端拿它与 `libraryDir`、受管根同屏比较。
    orig_core::paths::to_wire(&st.store.download_root().await)
}

#[derive(Deserialize)]
pub struct ConfigUpdateReq {
    #[serde(rename = "downloadDir", default)]
    download_dir: Option<String>,
    /// **已废（BUG-323）**：库根不再是独立配置项，收到即 422（见 [`put_config`]）。
    /// 保留该字段只为把「旧调用方仍在写库根」变成一条**明确错误**，
    /// 而不是收下后静默无效（静默无效正是「改了像没改」的来源）。
    #[serde(rename = "libraryDir", default)]
    library_dir: Option<String>,
}

/// GET /api/tg/config — 运行时配置快照（下载路径、派生的库根）。
pub async fn get_config(State(st): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    let download_dir = effective_download_dir(&st).await;
    let library_root = st.store.library_root().await;
    Ok(Json(json!({
        "downloadDir": download_dir,
        "libraryDir": orig_core::paths::to_wire(&library_root),
    })))
}

/// `GET /api/tools` — 组件运行时设置 + 能力探测快照（BUG-579 ELT-T06，S-F2）。
///
/// 一次返回：ffmpeg 设置（S-F1 schema 的读链结果）、解析来源（§3.4.1 四态）、
/// 探测快照（可用后端 / 硬编编码器）与**实际生效**配置摘要（EL-P5：与命令行一致）。
/// 探测每次现跑（上限 2×5s，设置页可接受）——缓存服务于转码热路径，这里要的是
/// 「此刻如实」，不是吞吐。
pub async fn tools_payload(st: &AppState) -> serde_json::Value {
    let ff = read_ffmpeg_settings(&st.store).await;
    let ytdlp = read_ytdlp_settings(&st.store).await;
    let tool = resolve_ffmpeg_tool_from(ff.manual_path.as_deref(), &st.store.data_dir());
    let (cfg, snap) = match &tool {
        Some(t) => {
            let path = std::path::PathBuf::from(&t.path);
            build_ffmpeg_config(&path, &ff).await
        }
        None => {
            let cfg = FfmpegConfig::software();
            let snap = FfmpegToolsSnapshot {
                probe_ok: false,
                probe_errors: vec!["ffmpeg 可执行文件未找到（三档来源皆未命中）".to_string()],
                hwaccels: vec![],
                hw_encoders: vec![],
                encoders: vec![],
                effective: describe(&cfg),
                active_hwaccel: None,
                active_device: None,
                active_hw_encoder: None,
            };
            (cfg, snap)
        }
    };
    let _ = cfg; // effective 已入 snapshot；cfg 留给未来命令行级断言
    // BUG-754：插件页要显示「已找到 vX.Y」，而 `probe` 只回答能力（硬解/编码器），
    // 不含版本。版本单独一次 `ffmpeg -version`，按可执行文件路径缓存（BUG-750 同一条
    // 理由：不许每次请求都 spawn）。未解析到可执行文件时如实为 null。
    let version = match &tool {
        Some(t) => crate::transcode::ffmpeg_version(std::path::Path::new(&t.path)).await,
        None => None,
    };
    // BUG-562：yt-dlp 探测（与 ffmpeg 同款「此刻如实」口径，设置页可接受现跑）。
    let ytdlp_resolved = resolve_ytdlp_tool_from(ytdlp.path.as_deref(), &st.store.data_dir());
    let ytdlp_ver = match &ytdlp_resolved {
        Some(t) => ytdlp_version(std::path::Path::new(&t.path)).await,
        None => None,
    };
    json!({
        "ffmpeg": {
            "enabled": ff.enabled,
            "hwaccel": ff.hwaccel,
            "hwaccel_device": ff.hwaccel_device,
            "hwencode": ff.hwencode,
            "hwencode_mode": if ff.hwencode { "on" } else if ff.hwencode_auto { "auto" } else { "off" },
            "proxy_max_bytes": ff.proxy_max_bytes,
            "manual_path": ff.manual_path,
            "resolved": tool,
            "version": version,
            "probe": {
                "probe_ok": snap.probe_ok,
                "probe_errors": snap.probe_errors,
                "hwaccels": snap.hwaccels,
                "hw_encoders": snap.hw_encoders,
                "encoders": snap.encoders,
                "effective": snap.effective,
                "active_hwaccel": snap.active_hwaccel,
                "active_device": snap.active_device,
                "active_hw_encoder": snap.active_hw_encoder,
            },
        },
        "ytdlp": {
            "enabled": ytdlp.enabled,
            "path": ytdlp.path,
            // BUG-562：状态卡「已就绪 vX.Y / 未安装」的真源 —— resolved = 三档解析
            // 链结果（含 manual_fallback 标记），version = `yt-dlp --version` 实测。
            // 未安装 ⇒ resolved/version 双 null，前端如实显示「未安装」，不显示可用。
            "manual_path": ytdlp.path,
            "resolved": ytdlp_resolved,
            "version": ytdlp_ver,
        },
    })
}

pub async fn get_tools(
    State(st): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(tools_payload(&st).await))
}

/// `PUT /api/tools/ffmpeg` — 写 ffmpeg 设置 + 失效重探（BUG-579 ELT-T06，S-F2）。
///
/// 只接受**声明的键**（未知键 422）；`hwaccel` 必须是 `off` / `auto` / 合法后端名
/// （§1.7 契约闸同型：非法一律 422）。写库成功后 bump epoch ⇒ 下一次转码按新设置
/// 执行，**不要求重启进程**（EL-P5）。
pub async fn put_ffmpeg_settings(
    State(st): State<Arc<AppState>>,
    Json(body): Json<serde_json::Map<String, serde_json::Value>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    const ALLOWED: [&str; 6] = [
        "enabled",
        "path",
        "hwaccel",
        "hwaccel_device",
        "hwencode",
        "proxy_max_bytes",
    ];
    for k in body.keys() {
        if !ALLOWED.contains(&k.as_str()) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("unknown ffmpeg setting: {k}"),
            ));
        }
    }
    for (key, value) in &body {
        match key.as_str() {
            "enabled" => {
                let v = value.as_bool().ok_or_else(|| {
                    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "enabled must be boolean")
                })?;
                st.store.set_setting("ffmpeg.enabled", if v { "1" } else { "0" }).await
            }
            "path" => {
                let v = match value {
                    serde_json::Value::Null => String::new(),
                    serde_json::Value::String(s) => s.trim().to_string(),
                    _ => {
                        return Err(ApiError::new(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "path must be a string or null",
                        ))
                    }
                };
                st.store.set_setting("ffmpeg.path", &v).await
            }
            "hwaccel" => {
                let v = value.as_str().ok_or_else(|| {
                    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "hwaccel must be a string")
                })?;
                let t = v.trim();
                let valid = t == "off" || t == "auto" || HwAccel::from_name(t).is_some();
                if !valid {
                    return Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        &format!("invalid hwaccel: {t} (off | auto | <probed backend>)"),
                    ));
                }
                st.store.set_setting("ffmpeg.hwaccel", t).await
            }
            "hwaccel_device" => {
                let v = match value {
                    serde_json::Value::Null => String::new(),
                    serde_json::Value::String(s) => s.trim().to_string(),
                    _ => {
                        return Err(ApiError::new(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "hwaccel_device must be a string or null",
                        ))
                    }
                };
                st.store.set_setting("ffmpeg.hwaccel_device", &v).await
            }
            "hwencode" => {
                // BUG-714：三态 —— `true`/`1` 显式开，`false`/`0` 显式关，
                // `"auto"` 回到「本机有实测可用硬编就用」。
                let stored: &str = match &value {
                    serde_json::Value::Bool(v) => {
                        if *v {
                            "1"
                        } else {
                            "0"
                        }
                    }
                    serde_json::Value::String(s) if s.trim() == "auto" => "auto",
                    _ => {
                        return Err(ApiError::new(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "hwencode must be boolean or \"auto\"",
                        ))
                    }
                };
                st.store.set_setting("ffmpeg.hwencode", stored).await
            }
            "proxy_max_bytes" => {
                let v = value.as_u64().ok_or_else(|| {
                    ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "proxy_max_bytes must be a positive integer",
                    )
                })?;
                if v < 1024 * 1024 {
                    return Err(ApiError::new(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "proxy_max_bytes must be >= 1 MiB",
                    ));
                }
                st.store
                    .set_setting("ffmpeg.proxy_max_bytes", &v.to_string())
                    .await
            }
            _ => unreachable!("allowed keys checked above"),
        }
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    }
    if !body.is_empty() {
        bump_ffmpeg_epoch();
    }
    Ok(Json(tools_payload(&st).await))
}

/// `PUT /api/tools/ytdlp` — 写 yt-dlp 设置（BUG-579 ELT-T06，§3.4.3）。
///
/// 只做**登记 + 配置**：yt-dlp 尚未接入下载流程（ELT-T08 未开工），这里改的是
/// 未来接入时要读的持久化设置，不产生任何下载行为。
pub async fn put_ytdlp_settings(
    State(st): State<Arc<AppState>>,
    Json(body): Json<serde_json::Map<String, serde_json::Value>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    for k in body.keys() {
        if !matches!(k.as_str(), "enabled" | "path") {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("unknown ytdlp setting: {k}"),
            ));
        }
    }
    for (key, value) in &body {
        match key.as_str() {
            "enabled" => {
                let v = value.as_bool().ok_or_else(|| {
                    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "enabled must be boolean")
                })?;
                st.store.set_setting("ytdlp.enabled", if v { "1" } else { "0" }).await
            }
            "path" => {
                let v = match value {
                    serde_json::Value::Null => String::new(),
                    serde_json::Value::String(s) => s.trim().to_string(),
                    _ => {
                        return Err(ApiError::new(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "path must be a string or null",
                        ))
                    }
                };
                st.store.set_setting("ytdlp.path", &v).await
            }
            _ => unreachable!("allowed keys checked above"),
        }
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    }
    let ytdlp = read_ytdlp_settings(&st.store).await;
    Ok(Json(json!({
        "ytdlp": { "enabled": ytdlp.enabled, "path": ytdlp.path }
    })))
}

// ─────────── BUG-562（ELT-T08）：fetcher 调用点 ───────────
//
// 约定的位置（勿另起一套）：`engine-lock-thread-ffmpeg-2026-10-13.md` §3.4.3
// （ytdlp.enabled / ytdlp.path 三档）；`plugin-system-roadmap` M-P2（binary 型
// 第二个用例，与 ffmpeg 共用注册 / 探测 / 调用面）。
//
// 运行纪律（plugin-system-roadmap S2，对 binary 型同样适用）：**fail-closed** ——
// 解析失败直接报错并保留原因，绝不回退成「把页面当文件下载」；字节进度仍由
// 引擎报（§1.6 pull/push 单一通道，yt-dlp 自己的输出不作为进度真源）。

const YTDLP_EXE: &str = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
/// PyInstaller onefile 启动 ~2.3s + 提取器联网解析；90s 覆盖慢源。
const YTDLP_RESOLVE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// yt-dlp 提取结果（daemon 阶段 B 消费；camelCase wire）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpExtracted {
    /// 解析出的**直链** —— 交给现有引擎下载，引擎内核不改。
    pub url: String,
    /// yt-dlp 嗅探的文件名（含扩展名）；用户显式指定的文件名优先于此。
    pub filename: Option<String>,
    /// extractor 名（留痕：哪个站点插件解出来的）。
    pub extractor: Option<String>,
}

/// 提取失败两态：`Unsupported` = 「这不是 yt-dlp 语义里的页面」（普通直链，
/// 引擎原生流处理 ⇒ 不适用）；`Failed` = 「是该处理的但失败了」⇒ fail-closed。
enum YtdlpResolveFail {
    Unsupported,
    Failed(String),
}

/// yt-dlp 三档解析链（manual > 托管/就近 > 系统 PATH），与 ffmpeg 同一套
/// `resolve_tool_from_with_source`；manual 无效顺延并带 `manual_fallback` 标记
/// （静默回退 = 「配了没生效」高发形态，状态卡必须可见）。
fn resolve_ytdlp_tool_from(
    manual: Option<&str>,
    tg_data_dir: &std::path::Path,
) -> Option<ResolvedToolInfo> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(std::path::Path::to_path_buf));
    let app_bin = app_bin_dir(
        std::env::var("LOCALAPPDATA").ok().as_deref(),
        std::env::var("USERPROFILE").ok().as_deref(),
    );
    let path_var = std::env::var("PATH").ok();
    if let Some(m) = manual.map(str::trim).filter(|m| !m.is_empty()) {
        let p = orig_core::paths::expand_tilde(m);
        if p.is_file() {
            return Some(ResolvedToolInfo {
                path: p.to_string_lossy().into_owned(),
                source: "manual",
                manual_fallback: false,
            });
        }
        return resolve_tool_from_with_source(
            YTDLP_EXE,
            None,
            exe_dir.as_deref(),
            tg_data_dir,
            app_bin.as_deref(),
            path_var.as_deref(),
        )
        .map(|(path, source)| ResolvedToolInfo {
            path: path.to_string_lossy().into_owned(),
            source: source.as_str(),
            manual_fallback: true,
        });
    }
    resolve_tool_from_with_source(
        YTDLP_EXE,
        None,
        exe_dir.as_deref(),
        tg_data_dir,
        app_bin.as_deref(),
        path_var.as_deref(),
    )
    .map(|(path, source)| ResolvedToolInfo {
        path: path.to_string_lossy().into_owned(),
        source: source.as_str(),
        manual_fallback: false,
    })
}

/// `yt-dlp --version` 首行（毫秒级、不联网——§3.4.3 探测约定）。
/// 按可执行文件路径缓存（同 `ffmpeg_version` / BUG-750：不许每次请求都 spawn）。
pub async fn ytdlp_version(exe: &std::path::Path) -> Option<String> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let key = exe.to_string_lossy().into_owned();
    if let Some(hit) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return hit.clone();
    }
    let mut cmd = orig_core::proc::hidden_tokio_command(exe);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let version = match tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            text.lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
        }
        _ => None,
    };
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, version.clone());
    version
}

/// 跑一次 `yt-dlp --dump-json --no-playlist` 把页面 URL 解析成直链。
///
/// `-f "b[protocol^=http]/b"`：选**单文件**最佳格式且优先 http(s) 直链 ——
/// 合并型（video+audio 分开下）拿不到单一直链，明确排除。
async fn run_ytdlp_dump_json(
    exe: &std::path::Path,
    url: &str,
) -> Result<YtdlpExtracted, YtdlpResolveFail> {
    let mut cmd = orig_core::proc::hidden_tokio_command(exe);
    cmd.args([
        "--dump-json",
        "--no-playlist",
        "--no-warnings",
        "-f",
        "b[protocol^=http]/b",
    ])
    .arg(url)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let out = tokio::time::timeout(YTDLP_RESOLVE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| YtdlpResolveFail::Failed("yt-dlp extract timed out (90s)".to_string()))?
        .map_err(|e| YtdlpResolveFail::Failed(format!("yt-dlp spawn: {e}")))?;
    if !out.status.success() {
        // yt-dlp 的 ERROR 落在 stderr 末行；「Unsupported URL」= 普通 http 直链
        // （引擎原生流处理），不是失败 —— 两态分流是 fail-closed 的边界。
        let raw = String::from_utf8_lossy(&out.stderr);
        let last = raw
            .lines()
            .rev()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("");
        if last.contains("Unsupported URL") {
            return Err(YtdlpResolveFail::Unsupported);
        }
        return Err(YtdlpResolveFail::Failed(
            if last.is_empty() {
                "yt-dlp exited with error".to_string()
            } else {
                last.to_string()
            },
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let v: serde_json::Value = serde_json::from_str(stdout.trim())
        .map_err(|e| YtdlpResolveFail::Failed(format!("yt-dlp output is not valid json: {e}")))?;
    let direct = v
        .get("url")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| YtdlpResolveFail::Failed("yt-dlp output has no direct url".to_string()))?;
    let filename = v
        .get("_filename")
        .and_then(|x| x.as_str())
        .map(str::to_string)
        .or_else(|| v.get("title").and_then(|x| x.as_str()).map(str::to_string));
    let extractor = v
        .get("extractor_key")
        .or_else(|| v.get("extractor"))
        .and_then(|x| x.as_str())
        .map(str::to_string);
    Ok(YtdlpExtracted {
        url: direct,
        filename,
        extractor,
    })
}

#[derive(Debug, Deserialize)]
pub struct YtdlpResolveReq {
    pub url: String,
}

/// `POST /api/tools/ytdlp/resolve` — 页面 URL → 直链（BUG-562 判据 2/3/4）。
///
/// 响应语义（daemon 阶段 B 按状态分流）：
/// - `200`：解析成功 `{url, filename, extractor}`；
/// - `409 {"error":"ytdlp-disabled"}`：组件未启用 ⇒ **不适用**，走引擎原生直链流；
/// - `409 {"error":"ytdlp-unavailable"}`：三档解析链都未命中（未安装）⇒ 同样不适用；
/// - `409 {"error":"ytdlp-unsupported"}`：`Unsupported URL`（普通直链）⇒ 不适用；
/// - `422`：已启用、二进制在，但提取失败 ⇒ **fail-closed**：daemon 必须把任务翻成
///   error 并保留原因，绝不回退成「把页面当文件下载」。
pub async fn post_ytdlp_resolve(
    State(st): State<Arc<AppState>>,
    Json(req): Json<YtdlpResolveReq>,
) -> Result<impl IntoResponse, ApiError> {
    let url = req.url.trim().to_string();
    if url.is_empty() {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "url is empty"));
    }
    let settings = read_ytdlp_settings(&st.store).await;
    if !settings.enabled {
        return Err(ApiError::new(StatusCode::CONFLICT, "ytdlp-disabled"));
    }
    let tool = resolve_ytdlp_tool_from(settings.path.as_deref(), &st.store.data_dir());
    let Some(t) = tool else {
        return Err(ApiError::new(StatusCode::CONFLICT, "ytdlp-unavailable"));
    };
    let extracted = match run_ytdlp_dump_json(std::path::Path::new(&t.path), &url).await {
        Ok(v) => v,
        Err(YtdlpResolveFail::Unsupported) => {
            return Err(ApiError::new(StatusCode::CONFLICT, "ytdlp-unsupported"));
        }
        Err(YtdlpResolveFail::Failed(reason)) => {
            return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &reason));
        }
    };
    st.push_log(&format!(
        "/api/tools/ytdlp/resolve: extractor={:?} direct_url_len={}",
        extracted.extractor.as_deref().unwrap_or("?"),
        extracted.url.len()
    ));
    Ok(Json(json!(extracted)))
}

/// GET /api/tools/:id/install — 轮询受管安装态（BUG-581）。
pub async fn get_tool_install(
    Path(id): Path<String>,
) -> Json<serde_json::Value> {
    Json(crate::installer::install_status_json(&id))
}

/// POST /api/tools/:id/install — 触发受管安装（BUG-581）。
///
/// 落点 = 解析链第 4 位 `app_bin_dir()`；已在下载/解压/自检中则复用当前态（不双启）。
/// 代理与 TG 链路同一份真源（`Config::proxy`，daemon 经 `ORIG_TG_PROXY` 注入）。
pub async fn start_tool_install(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Json<serde_json::Value> {
    Json(crate::installer::start_install(&id, st.config.proxy.clone()).await)
}

/// PUT /api/tg/config — 更新运行时配置，持久化到 app_setting。
///
/// **BUG-323（用户 2026-10-16 裁定）**：库根跟随下载路径（= `<downloadDir>/library`），
/// 故 `libraryDir` **不可单独设置** —— 收到一律 422 并直出正确做法（改 `downloadDir`）。
/// 让「库根脱离下载路径」在接口层不可表达，而不是接受后悄悄忽略。
pub async fn put_config(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ConfigUpdateReq>,
) -> Result<impl IntoResponse, ApiError> {
    if req.library_dir.is_some() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "libraryDir is derived from the download directory (<downloadDir>/library) \
             and cannot be set independently; set downloadDir instead (BUG-323)",
        ));
    }
    let Some(raw_dir) = &req.download_dir else {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "nothing to update: provide downloadDir",
        ));
    };
    let dir = raw_dir.trim().to_string();
    if dir.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "downloadDir is empty",
        ));
    }
    // Expand a user-typed leading `~` *before* creating the directory and
    // persisting it, otherwise Windows would materialise `<CWD>/~/...` (BUG-071).
    // BUG-323 复报（2026-10-19）：再收敛分隔符字面（`D:\\x`/`D:/x`/`D://x` → 同一形态）
    // —— 活栈实测 `D://OrigDown` 能一直存进配置，全靠两侧都没有归一化。
    let dir = orig_core::paths::normalize_dir(
        &orig_core::paths::expand_tilde(&dir).to_string_lossy(),
    );
    // 预创建校验：目录不可创建（权限/非法字符）时拒绝保存。
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &format!("create dir: {e}")))?;
    st.store
        .set_setting("download_dir", &dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // BUG-323 复报（2026-10-19）：下载根变更 ⇒ 存量迁移（旧根字节搬进新根 + DB
    // 绝对路径改写），否则「改了路径、库里文件整片失联」= 用户口中的「选择完全无效」。
    // 失败**不阻断保存**（daemon 侧已落库，回滚会让用户看到「保存失败」却查不出
    // 所以然），但必须留痕：回执/原因进响应，原因进日志；下次启动自动重试。
    let (migration, migration_error) = match st.store.migrate_root_change().await {
        Ok(m) => (m, None),
        Err(e) => {
            tracing::warn!(target: "orig_tg::store", "root change migration failed: {e}");
            (None, Some(e))
        }
    };
    // 库根随之派生（无需另写一步，这正是「跟下载走」的意义）。
    let library_root = st.store.library_root().await;
    Ok(Json(json!({
        "downloadDir": dir,
        "libraryDir": orig_core::paths::to_wire(&library_root),
        "migration": migration,
        "migration_error": migration_error,
    })))
}

/// GET /api/fs/roots — 受管根集合（管理多根）。下载根恒为 `locked` + 默认 `primary`。
pub async fn list_managed_roots(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let roots = st.store.managed_roots().await;
    Ok(Json(json!({ "roots": roots })))
}

#[derive(Deserialize)]
pub struct ManagedRootReq {
    path: String,
}

/// POST /api/fs/roots — 新增受管根（去重；下载根除外）。
pub async fn add_managed_root(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ManagedRootReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .add_managed_root(std::path::Path::new(&req.path))
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    let roots = st.store.managed_roots().await;
    Ok(Json(json!({ "roots": roots })))
}

/// DELETE /api/fs/roots — 删除受管根（locked/下载根 不可删）。
pub async fn remove_managed_root(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ManagedRootReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .remove_managed_root(std::path::Path::new(&req.path))
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    let roots = st.store.managed_roots().await;
    Ok(Json(json!({ "roots": roots })))
}

/// POST /api/fs/roots/primary — 切换主根（只改管理视图默认选中，不动下载落点）。
pub async fn set_primary_managed_root(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ManagedRootReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_primary_root(std::path::Path::new(&req.path))
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    let roots = st.store.managed_roots().await;
    Ok(Json(json!({ "roots": roots })))
}

#[derive(Deserialize)]
pub struct FsListQuery {
    path: String,
}

/// GET /api/fs/list?path=<absolute dir> — 在任一受管根内列目录（并集闸门）。
pub async fn list_fs_dir(
    State(st): State<Arc<AppState>>,
    Query(q): Query<FsListQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let roots = st.store.managed_roots().await;
    let root_paths: Vec<PathBuf> = roots.iter().map(|r| PathBuf::from(&r.path)).collect();
    let Some(abs) = crate::cache::resolve_managed_path_union(&root_paths, &q.path) else {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "path is outside any managed root",
        ));
    };
    if !abs.is_dir() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "not a directory"));
    }
    let mut entries = Vec::new();
    let mut rd = tokio::fs::read_dir(&abs)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    while let Some(e) = rd
        .next_entry()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
    {
        let ft = e
            .file_type()
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        let meta = e.metadata().await.ok();
        entries.push(json!({
            "name": e.file_name().to_string_lossy(),
            "isDir": ft.is_dir(),
            "size": meta.as_ref().map(|m| m.len()).unwrap_or(0),
            "modified": meta
                .and_then(|m| m.modified().ok())
                .map(|t| t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)),
        }));
    }
    Ok(Json(json!({ "path": orig_core::paths::to_wire(&abs), "entries": entries })))
}

pub async fn download(
    State(st): State<Arc<AppState>>,
    Path((chat_id, message_id)): Path<(i64, i64)>,
    Json(req): Json<DownloadReq>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    let dir = resolve_cache_dir(&st, req.dir).await?;
    // 幂等（BUG-024）：已缓存且文件仍在 → 直接回既有路径，不重新拉流。
    // 此前无脑重下，导致「继续」把已完成的条目从头下载一遍。
    if let Some(path) = cached_path(&st, chat_id, message_id).await {
        return Ok(Json(json!({
            "messageId": message_id,
            "path": path,
            "bytes": 0,
            "cached": true,
        })));
    }
    let (outcome, _) = cache_one(&st, chat_id, message_id, &dir).await?;
    Ok(Json(json!({
        "messageId": outcome.message_id,
        "path": outcome.path,
        "bytes": outcome.bytes,
        "cached": false,
    })))
}

// ---- 缓存任务：服务端持有任务态，与 HTTP 请求解耦 ----

/// 解析落盘目录（BUG-323：**下载路径是唯一容器与权限边界**）。
///
/// 基准 = [`crate::store::Store::download_root`]（env > app_setting > 平台默认）。
/// 此前这里是**第三条链**（`req.dir` > app_setting > `Config.download_dir`）：
/// 同一个「下载路径」有多个真源，且 `req.dir` 可指向任意位置 ⇒ 字节能落到下载路径之外。
///
/// 请求级 `dir` 现在只是**下载路径之内**的子目录选择（绝对按原义、相对按下载根
/// join）；越界一律 **403** —— 界外不允许出现任何引擎写的字节。
pub async fn resolve_cache_dir(st: &AppState, req_dir: Option<String>) -> Result<String, ApiError> {
    let root = st.store.download_root().await;
    let Some(raw) = req_dir.filter(|s| !s.trim().is_empty()) else {
        return Ok(orig_core::paths::to_wire(&root));
    };
    let raw = orig_core::paths::expand_tilde(raw.trim());
    let p = if raw.is_absolute() { raw } else { root.join(raw) };
    if !crate::cache::path_within(&root, &p) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            &format!(
                "dir escapes the download directory ({}): pick a path inside it (BUG-323)",
                root.display()
            ),
        ));
    }
    Ok(orig_core::paths::to_wire(&crate::cache::lexical_normalize(&p)))
}

/// 已缓存且落盘文件仍在时的路径（幂等跳过依据）。
///
/// 双条件缺一不可：文件被手动删除/移动后不应再算「已缓存」，否则「继续」会跳过
/// 一条实际缺失的条目，用户点播放才发现没有。
pub async fn cached_path(st: &AppState, chat_id: i64, message_id: i64) -> Option<String> {
    let msg = st.store.get_message(chat_id, message_id).await.ok().flatten()?;
    if !msg.downloaded {
        return None;
    }
    let p = msg.file_path.clone()?;
    // P2 起个别路径可能是库根相对的：存在性判定必须先解析再 stat。
    let p = orig_core::paths::to_wire(&crate::cache::resolve_item_path(
        &st.store.library_root().await,
        &p,
    ));
    if tokio::fs::metadata(&p).await.is_ok() {
        Some(p)
    } else {
        None
    }
}

/// 下载单条并回填缓存状态（消息元数据 upsert + 标记已缓存），**不做 media_item 入库**。
///
/// byte-ownership P1（设计 I1「事实先登记」）：缓存任务的条目登记已前移到字节之前
/// （T0，见 `run_one_cache_task` 与 `IngestCtx`），任务路径只负责取字节；落盘成功后
/// 由调用方用 `backfill_item_bytes` 专用语句回填 `file_path`（不走 COALESCE upsert）。
/// 单条下载端点（`/api/tg/download`）仍走 [`cache_one`] 的「下载即入库」旧契约。
///
/// `task_id`（BUG-181）：Some 时把条目内字节进度挂到该任务（`cache_dl_begin/end`），
/// 任务端点序列化时注入 `itemBytes`/`itemBytesTotal`；单条端点传 None 不报。
/// 单条目下载限额的运行时解析（BUG-271，照 `resolve_cache_dir` 先例）。
///
/// 链：DB `app_setting` > config(env) > 类型默认。**「请求」档不适用**：
/// 限额在缓存 worker 内解析，没有 HTTP 请求上下文（`resolve_cache_dir` 的请求档
/// 来自入队请求的 `dir` 参数，这里没有对应入参）——这是一处如实登记的口径收窄。
///
/// 两个键都按秒解析，墙钟允许小数（测试夹具用亚秒档，生产为整档）。
/// 解析失败回退 config，绝不 panic；钳位防止 0/负值把看门狗变相关掉：
/// 墙钟 ∈ [0.1s, 24h]，空闲 ∈ [5s, 24h]（空闲 <5s 等于「治死」档失效）。
pub async fn download_limits(st: &AppState) -> crate::login::DownloadLimits {
    const MAX_SECS: f64 = 24.0 * 3600.0;
    let wall = setting_secs(st, "download_item_max_secs", st.config.download_item_max_secs as f64)
        .await
        .clamp(0.1, MAX_SECS);
    let idle = setting_secs(st, "download_idle_max_secs", st.config.download_idle_secs as f64)
        .await
        .clamp(5.0, MAX_SECS);
    crate::login::DownloadLimits {
        idle: std::time::Duration::from_secs_f64(idle),
        wall: std::time::Duration::from_secs_f64(wall),
    }
}

/// `app_setting` 里的秒数（允许小数）；缺键/空/解析失败一律回退 `fallback`。
pub async fn setting_secs(st: &AppState, key: &str, fallback: f64) -> f64 {
    match st.store.get_setting(key).await {
        Ok(Some(v)) if !v.trim().is_empty() => v.trim().parse::<f64>().unwrap_or(fallback),
        _ => fallback,
    }
}

/// 脱敏后的代理端点（`scheme://host:port`，**剥掉** `user:pass@`）。
///
/// 为什么要脱敏而不是原样输出：这串会进日志、进界面、进用户贴给别人的截图；
/// 代理凭据一旦跟着走，就是随截图外泄。而「哪个 host:port」才是用户真正要认的东西，
/// 凭据对判定毫无帮助 —— 所以要留的留、要剥的剥。
fn mask_proxy_endpoint(proxy: Option<&str>) -> Option<String> {
    let raw = proxy.map(str::trim).filter(|s| !s.is_empty())?;
    Some(match raw.split_once("://") {
        Some((scheme, rest)) => {
            let host = rest.rsplit('@').next().unwrap_or(rest);
            format!("{scheme}://{host}")
        }
        None => raw.rsplit('@').next().unwrap_or(raw).to_string(),
    })
}

/// 代理路径的可读标签：`direct` 或 `proxy <scheme://host:port>`（**脱敏**）。
///
/// ★ BUG-920：用户看到「下载超时」时第一个要问的是「走的是直连还是代理」。
/// 此前这个信息只存在于配置里，错误串里一个字都没有 ⇒ 只能靠猜。
fn transfer_path_label(proxy: Option<&str>) -> String {
    match mask_proxy_endpoint(proxy) {
        None => "direct".to_string(),
        Some(e) => format!("proxy {e}"),
    }
}

/// 任务行下发的通道三件套（BUG-920 的出口条件：`proxy_mode` / `proxy_source`）。
///
/// 三者的分工，缺一条用户就还得再问一遍：
/// - `proxyMode`（= `proxy_mode`）：`direct` / `proxy` —— **走没走代理**，这是一个二值结论；
/// - `proxySource`（= `proxy_source`）：这个值**来自哪一份配置** —— 两份代理配置并存
///   （`download-engine.toml [proxy]` 与壳侧 `tg/config.json`），只报「有代理」等于没答；
/// - `proxyEndpoint`：脱敏后的 `scheme://host:port` —— 认得出是哪台、哪个端口。
///
/// 语义边界（必须写清，否则又是一处歧义）：这是**当前进程生效的通道**（进程级常量），
/// 不是「这个任务当初那次尝试用的通道」。历史尝试的通道在失败原因串的 `path=` 里，
/// 那是**那一刻**的读数。两者不混用：改配置后老任务行的三件套会跟着变，这是有意的
/// （它回答的是「现在再下会走什么」），而错误串里的 `path=` 永不改。
fn transfer_path_json(proxy: Option<&str>, proxy_source: Option<&str>) -> serde_json::Value {
    let endpoint = mask_proxy_endpoint(proxy);
    let mode = if endpoint.is_some() { "proxy" } else { "direct" };
    // 有值但标签缺失 ⇒ `unknown`。绝不猜成某一份配置：猜错比不报更坏。
    let source = if endpoint.is_none() {
        "none"
    } else {
        proxy_source
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
    };
    json!({
        "proxyMode": mode,
        "proxySource": source,
        "proxyEndpoint": match endpoint {
            Some(e) => json!(e),
            None => serde_json::Value::Null,
        },
    })
}

/// 「为什么超时」的四个可判定读数（BUG-920）。
///
/// 原病：错误串只有 `download too slow: 39596.6s spent across attempts`——
/// **试了几次**（1 次还是 300 次）、**一个字节都没下来还是下了大半卡住**、
/// **走直连还是代理**，三样全没有。而这三样的处置方向完全不同：
/// 试 1 次就超 ⇒ 墙钟/带宽；秒失败几百次 ⇒ 消息不可下或凭据问题；
/// 0 字节 ⇒ 通道不通；下了 90% ⇒ 尾部卡流。
///
/// 没有这些读数，用户唯一能做的就是反复点「重试」——正是「同类问题反复复报」的成因。
fn too_slow_diag(
    path: &str,
    attempts: i64,
    bytes: u64,
    total: u64,
    last_progress_ms: u64,
) -> String {
    // 「从未推进」与「刚刚推进过」必须可区分（同 BUG-221 的 `last_ms == 0` 口径）。
    let progress = if last_progress_ms == 0 {
        "last_progress=never".to_string()
    } else {
        let age = (now_ms().max(0) - last_progress_ms as i64).max(0) as f64 / 1000.0;
        format!("last_progress={age:.1}s ago")
    };
    let total_txt = if total == 0 {
        "?".to_string()
    } else {
        total.to_string()
    };
    format!(
        "attempts={attempts}, bytes={bytes}/{total_txt}, {progress}, path={path}"
    )
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub async fn cache_one_bytes(
    st: &AppState,
    task_id: Option<i64>,
    chat_id: i64,
    message_id: i64,
    dir: &str,
) -> Result<DownloadOutcome, ApiError> {
    // 条目内字节进度（BUG-181）：begin 清零并绑定任务；end 在成败两路都解绑，
    // 保证「任务已切条目」后不会把旧字节报给新条目。
    if let Some(id) = task_id {
        st.cache_dl_begin(id);
    }
    // BUG-271：墙钟（治「慢」）围绕**整个条目**下载计时——与 grammers 流循环内的
    // 空闲看门狗（治「死」，chunk 间判定）并存不合并。「每 89s 来一小块」的流
    // 空闲永不触发，这里必触发。超墙钟走 [`Client::download_limited`] 携带的同一
    // 限额结构，墙钟计时放在路由层：限额从 app_setting 运行时解析（见上），
    // 且超时取消与 BUG-257 的取消语义同构——future 被 drop，`.part` 随之清理。
    //
    // BUG-276：传给 `timeout` 的必须是**剩余额度**，不是每次尝试都重新拿满的一整档。
    // `started`（`Instant`）只能量到「这一次尝试」，而它是**进程本地**时钟 ⇒ 进程一退，
    // 已烧掉的时间随之蒸发；`main.rs` 的重启恢复又把任务重新入队、重新起一次尝试
    // ⇒ 旧实现下**每重启一次就白送一整个 `wall` 窗口**（实测 3.6h 内重启 16 次
    // ⇒ 30min 死线从未到期，同一条目占住队首 21h）。
    // 现在已烧掉的墙钟从库里读（`cache_task_item_wall`），**跨进程存活、重启不清零**。
    let limits = download_limits(st).await;
    // 单条下载端点（`task_id = None`）没有任务载体 ⇒ 退回「每次尝试一整档」的原语义。
    let burned = match task_id {
        None => std::time::Duration::ZERO,
        Some(id) => {
            let ms = st.store.item_wall_elapsed_ms(id, message_id).await.unwrap_or(0);
            std::time::Duration::from_millis(ms.max(0) as u64)
        }
    };
    if burned >= limits.wall {
        if task_id.is_some() {
            st.cache_dl_end();
            // BUG-910：收尾悬挂的在途尝试——把 (now - started_at) 并入累计并清掉时间戳，
            // 避免崩溃/取消后 started_at 永挂导致该项每次都「下载还没开始就 too slow」。
            let _ = st.store.end_item_wall_attempt(task_id.unwrap(), message_id).await;
        }
        // 累计已经超 ⇒ 连新尝试都不开：再开一次只是再烧一遍（缺陷原形的形态）。
        // 原因串与「no bytes for 90s」逐字可区分（BUG-271 判据 4 同款纪律）。
        //
        // ★ BUG-920：末尾必须带上**归因读数**（试了几次 / 下了多少字节 / 多久没推进 /
        // 走的什么通道），否则「太慢」只是一句无法证伪的断言，用户只能反复点重试。
        let (attempts, _) = match task_id {
            Some(id) => st.store.item_wall_stats(id, message_id).await.unwrap_or((0, 0)),
            None => (0, 0),
        };
        let (bytes, total, last_ms) = st.cache_dl.load_with_at();
        let diag = too_slow_diag(
            &transfer_path_label(st.config.proxy.as_deref()),
            attempts,
            bytes,
            total,
            last_ms,
        );
        let reason = format!(
            "download too slow: {:.1}s spent across attempts for chat {chat_id} msg {message_id} \
             ({diag}); cumulative wall-clock limit {}s exceeded, aborted to keep the cache queue moving",
            burned.as_secs_f64(),
            limits.wall.as_secs()
        );
        st.push_log(&format!(
            "cache_one({chat_id},{message_id}): too slow -> {reason}"
        ));
        return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, &reason));
    }
    let remaining = limits.wall - burned;
    // 落「本次尝试起点」（幂等：已有在途起点就不覆盖）——崩在途中的那一次正是靠它继续计数。
    if let Some(id) = task_id {
        let _ = st.store.begin_item_wall_attempt(id, message_id).await;
    }
    let started = std::time::Instant::now();
    let download = st.client.download_limited(
        chat_id,
        message_id,
        dir,
        Some(&st.cache_dl),
        &limits,
    );
    let outcome = match tokio::time::timeout(remaining, download).await {
        Ok(Ok(o)) => Ok(o),
        Ok(Err(e)) => {
            let reason = e.to_string();
            let hint = if st.client.link_alive() {
                "download failed"
            } else {
                "MTProto link is down; restart orig-tg to recover"
            };
            Err((
                format!("cache_one({chat_id},{message_id}): failed -> {reason} ({hint})"),
                ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    &format!("{hint}: {reason}"),
                ),
            ))
        }
        Err(_elapsed) => {
            // 超墙钟：**原因串必须与「no bytes for 90s」逐字可区分**（BUG-271 判据 4）。
            // 刻意避开分类链路里网络类的全部签名词（connect/network/timeout/dropped/
            // stalled），否则会被 `tg.reasonNetwork` 吃掉——BUG-257 点 3 同款坑。
            // 该条目由调用方（`run_one_cache_task` 的失败隔离）记入汇总并继续跑
            // 剩余条目，不弃单。
            //
            // BUG-276：报数带上**之前尝试已烧掉的**部分——用户看到的应该是
            // 「这条一共耗了多久」，而不是「最后一次尝试耗了多久」。
            //
            // ★ BUG-920：同第一处超时分支，末尾带归因读数（这次真跑过，所以
            // `bytes` 是「本次尝试收到多少」，与「一次都没跑」有明确区分）。
            let (attempts, _) = match task_id {
                Some(id) => st.store.item_wall_stats(id, message_id).await.unwrap_or((0, 0)),
                None => (0, 0),
            };
            let (bytes, total, last_ms) = st.cache_dl.load_with_at();
            let diag = too_slow_diag(
                &transfer_path_label(st.config.proxy.as_deref()),
                attempts,
                bytes,
                total,
                last_ms,
            );
            let reason = format!(
                "download too slow: {:.1}s for chat {chat_id} msg {message_id} ({diag}); \
                 wall-clock limit {}s exceeded, aborted to keep the cache queue moving",
                (burned + started.elapsed()).as_secs_f64(),
                limits.wall.as_secs()
            );
            Err((
                format!("cache_one({chat_id},{message_id}): too slow -> {reason}"),
                ApiError::new(StatusCode::SERVICE_UNAVAILABLE, &reason),
            ))
        }
    };
    // 成败两路都要把这次尝试烧掉的墙钟并进累计：被掐断与报错同样真的耗了时间。
    if task_id.is_some() {
        st.cache_dl_end();
    }
    if let Some(id) = task_id {
        let _ = st.store.end_item_wall_attempt(id, message_id).await;
    }
    let outcome = match outcome {
        Ok(o) => o,
        Err((line, err)) => {
            st.push_log(&line);
            return Err(err);
        }
    };
    // 缓存状态入库（BUG-016 根因：此前从未标记，列表永远显示未缓存）。
    // 元数据回填（D1 根因）：mark_downloaded 的兜底 upsert 只写 downloaded/file_path，
    // 未监控频道的行缺 type/mime/size/date/duration/group_id → 缓存库显 📄、聚合失效。
    // 先取 TG 消息元数据 upsert（保留 file_path/downloaded/created_at），再标记已下载；
    // 元数据取不到（消息被删/peer 解析失败）时退化为仅标记。入库失败不影响下载结果返回。
    let meta = st.client.message_meta(chat_id, message_id).await.ok().flatten();
    if let Some(m) = &meta {
        let _ = st
            .store
            .upsert_message(
                chat_id,
                message_id,
                m.caption.as_deref(),
                m.mime_type.as_deref(),
                m.size,
                m.media_type.as_deref(),
                m.date,
                m.duration,
                m.group_id,

                m.file_name.as_deref(),
            )
            .await;
        // BUG-113：分辨率单独点写（只补空），供条目登记时透传。
        let _ = st
            .store
            .set_message_dims(chat_id, message_id, m.width, m.height)
            .await;
    }
    let _ = st
        .store
        .mark_downloaded(chat_id, message_id, Some(&outcome.path))
        .await;
    Ok(outcome)
}

/// 下载单条并入库（同步端点旧契约）：字节 + 缓存状态回填 + media_item 登记。
/// 缓存任务不走这里——登记已前移（`IngestCtx`），这里只剩单条下载端点在用。
pub async fn cache_one(
    st: &AppState,
    chat_id: i64,
    message_id: i64,
    dir: &str,
) -> Result<(DownloadOutcome, Option<i64>), ApiError> {
    let outcome = cache_one_bytes(st, None, chat_id, message_id, dir).await?;
    let id = import_cached_file(st, chat_id, message_id, &outcome.path, None).await;
    Ok((outcome, id))
}

/// 缓存即入库（媒体管理主视图）：把已落盘的缓存文件登记进 media_item。
///
/// ref 约定与 import_media_items 一致：source="tg"、ref="<chat_id>:<message_id>"
/// （按 (source,ref) 幂等，重复导入不产生副本）。title 取 caption，缺省退化为落盘
/// 文件名；kind 由扩展名分类，mime 前缀兜底；元数据缺失时从落盘文件兜底，
/// 保证任何已落盘缓存都可入库。返回条目 id；入库失败记日志返回 None
/// （不影响调用方的缓存结果）。
pub async fn import_cached_file(
    st: &AppState,
    chat_id: i64,
    message_id: i64,
    path: &str,
    // BUG-436 补强（用户 2026-10-26「以文字筛选默认为主」，2026-11-19 复报重定）：
    // 筛选入库时用户显式给的标题是最高真源；caption / 组 caption 只在没有显式标题时
    // 才接手。非筛选入库路径传 None。
    title_hint: Option<&str>,
) -> Option<i64> {
    let meta = st
        .client
        .message_meta(chat_id, message_id)
        .await
        .ok()
        .flatten();
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
    // 标题只取 caption 的**首行**（`split_caption`），不再把整段文案塞进标题 ——
    // 此前卡片/列表里显示的是「标题+正文」的一大坨，播放页更是看不出剧名。
    // 正文同时落到 `description`：条目必须和剧集一样有「介绍位」，
    // 否则切出来的正文无处可去，只能又回流进标题。
    let (mut caption_title, caption_desc) = meta
        .as_ref()
        .and_then(|m| m.caption.as_deref())
        .map(split_caption)
        .unwrap_or((None, None));
    // BUG-436（用户 2026-10-26）：「筛选入库时，因为包含多组数据，视频标题应该以
    // 文字筛选默认为主，当前缺少标题名称，变成了未命名视频。」
    //
    // 2026-11-19 复报把「以文字筛选默认为主」重新钉死为**最高优先级**，不再只是
    // caption 缺失后的兜底：用户从筛选 / 弹窗显式给的标题一旦存在，自身 caption、
    // 组内 caption 与文件名都不得覆盖。此前把组 caption / 文件名排在 `title_hint`
    // 前面，导致给定标题后整组视频仍以视频文件名入库（用户称这是上千视频错名的根源）。
    //
    // 没有显式标题时，仍按 BUG-571 让组内 caption 逐条落地（整组只挂在一条消息上，
    // 其余成员 caption 为空），避免 N-1 条落成空标题。
    // 没有显式标题时，才按 BUG-571 让组内 caption 逐条落地（整组只挂在一条消息上，
    // 其余成员 caption 为空），避免 N-1 条落成空标题。
    let explicit_hint = title_hint.and_then(|hint| {
        let hint = clean_title(hint);
        (!hint.trim().is_empty()).then_some(hint)
    });
    if explicit_hint.is_none() {
        if caption_title.as_deref().map(|t| t.trim().is_empty()).unwrap_or(true) {
            if let Some(gid) = meta.as_ref().and_then(|m| m.group_id) {
                if let Ok(Some(group_cap)) = st.store.group_caption(chat_id, gid).await {
                    caption_title = split_caption(&group_cap).0;
                }
            }
        }
    }
    // BUG-154：无 caption（或首行为空）时**不再把落盘文件名当标题**。
    //
    // 此前是 `caption_title.unwrap_or(file_name)`：TG 落盘名是 `photo--xxx` 之类的
    // 合成串（非用户可读），它被当成 title 存库后，条目卡片显示的就是这个内部名；
    // 而前端 `isRawFileName` 又把它判掉 → 兜底成 `#<itemId>`，用户看到的就是
    // 「临时标题」。标题缺失应当**如实表达为缺失**（空串），让展示层知道
    // 「这条没有标题」，而不是把内部文件名伪装成标题。
    //
    // 空串是刻意的：`upsert_media_item` 的 `ON CONFLICT` 用
    // `COALESCE(NULLIF(excluded.title, ''), media_item.title)` —— 重新缓存一条
    // 早期已落文件名的旧行时，空串不会覆盖它，也不会把「没有标题」写成非空假值。
    //
    // BUG-342：条目标题与下载面板行标题**同源同规则**过 `clean_title` 白名单
    // （emoji/书括号/URL 不上库卡片）；空串纪律不变——清后为空 = 没有标题。
    let title = explicit_hint
        .or_else(|| caption_title.as_deref().map(clean_title))
        .unwrap_or_default();
    let description = caption_desc;
    let kind = crate::media::classify_ext(&ext)
        .map(str::to_string)
        .unwrap_or_else(|| {
            let mime = meta.as_ref().and_then(|m| m.mime_type.as_deref());
            match mime {
                Some(m) if m.starts_with("video/") => "video".to_string(),
                // 规范 kind 是 `photo`（与扩展名分类一致）；曾写成 `image`，
                // 与 stats/筛选用的 `photo` 键错位，图片会被静默漏进「其他」。
                Some(m) if m.starts_with("image/") => "photo".to_string(),
                Some(m) if m.starts_with("audio/") => "audio".to_string(),
                _ => "file".to_string(),
            }
        });
    let size = meta
        .as_ref()
        .and_then(|m| m.size)
        .or_else(|| std::fs::metadata(path).ok().map(|x| x.len() as i64));
    let duration = meta.as_ref().and_then(|m| m.duration);
    match st
        .store
        .upsert_media_item(
            "tg",
            &format!("{chat_id}:{message_id}"),
            &title,
            &kind,
            Some(path),
            size,
            duration,
            description.as_deref(),
        )
        .await
    {
        Ok(id) => Some(id),
        Err(e) => {
            st.push_log(&format!("cache ingest failed for {chat_id}:{message_id}: {e}"));
            None
        }
    }
}

/// BUG-1051：入队时逐行指定的落位（集号 + 切分子号）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LandingRow {
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(rename = "episodeNo")]
    pub episode_no: i64,
    #[serde(rename = "episodePart", default)]
    pub episode_part: i64,
    /// 1 视频 + `13-14` 推断出的合集终点；切分子号行不带该值。
    #[serde(rename = "hintEnd", default)]
    pub hint_end: Option<i64>,
    #[serde(default)]
    pub manual: bool,
}

/// BUG-1051：图片挂载目标。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PhotoTargets {
    /// 无目标集时图片归这部剧（seriesId 仍沿旧字段用于剧级归档键）。
    #[serde(
        rename = "seriesId",
        default,
        deserialize_with = "crate::store::deserialize_group_id_opt"
    )]
    pub series_id: Option<i64>,
    #[serde(rename = "episodeIds", default)]
    pub episode_ids: Vec<i64>,
    #[serde(rename = "messageIds", default)]
    pub message_ids: Vec<i64>,
}

/// BUG-1051：显式编号/图片目标计划（落 `cache_task.ingest_plan`，worker 侧还原）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct IngestPlan {
    #[serde(rename = "landingRows", default)]
    landing_rows: Vec<LandingRow>,
    #[serde(rename = "photoTargets", default)]
    photo_targets: Option<PhotoTargets>,
    #[serde(rename = "explicitNumbering", default)]
    explicit_numbering: bool,
}

#[derive(Deserialize)]
pub struct EnqueueCacheReq {
    #[serde(rename = "chatId")]
    pub chat_id: i64,
    /// 待缓存消息号（有序）：整组=组内全部，单条=1 项。
    #[serde(rename = "messageIds")]
    pub message_ids: Vec<i64>,
    /// 相册分组 id（整组缓存时传，用于同组去重）。
    ///
    /// BUG-345：收 string 也收 number——串界修复后前端发字符串（group_id
    /// ~1.4e16 > JS 2^53，number 过界即丢精度），陈旧标签页发的 number 照收。
    #[serde(
        rename = "groupId",
        default,
        deserialize_with = "crate::store::deserialize_group_id_opt"
    )]
    pub group_id: Option<i64>,
    #[serde(rename = "dir", default)]
    pub dir: Option<String>,
    /// BUG-436 补强（用户 2026-10-26「以文字筛选默认为主」）：筛选入库时用户打的
    /// 筛选/规则文字，作为标题最终兜底。引擎在 caption / 组内共用 caption 都拿不到时
    /// 用它。可空（非筛选入库路径不传）。
    #[serde(rename = "titleHint", default)]
    pub title_hint: Option<String>,
    /// BUG-438：**归档轴**的稳定幂等键。只有「文字筛选」入库会填
    /// （`tg:filter:{filter_id}`）；其余入库路径一律不传 ⇒ 键沿既定口径算
    /// （组内 caption / 条目标题，BUG-292 / BUG-378）。
    #[serde(rename = "seriesKey", default)]
    pub series_key: Option<String>,
    /// BUG-438：命中新建时才用的**剧名**（键已命中既有剧集时不写，故用户改名不被回滚）。
    #[serde(rename = "seriesHint", default)]
    pub series_hint: Option<String>,
    /// BUG-595：入库弹窗里「归入已有剧集」选中的剧集 id。
    ///
    /// 为什么不直接传 `seriesKey`：键是内部判据（`source_key`，含 `item:<N>` 这类
    /// 便利序列标识），不该进前端契约。前端只认剧集 id，由引擎换一次键。
    /// 该剧集**没有键**（手动创建）时不再拒绝：BUG-1374 起按 id 钉住目标
    /// （`series-id:<id>`），worker 直接命中该剧集 —— 媒体库里存在的剧集都必须能入库。
    /// id 不存在返回 404，不静默按 caption 另建一部（「选了却新建一个」是 BUG-595 要消灭的形态）。
    #[serde(rename = "seriesId", default)]
    pub series_id: Option<i64>,
    /// BUG-766：入库**编号方式**（用户在弹窗三选一）。
    /// `append`（缺省）/ `from_start`（从 1 起顺序落位，撞已占集号并入主源/次源）/
    /// `custom`（从 `numberingStart` 起顺序落位，撞上同样并入）。
    /// 乱序/倒置由前端顺序区解决：**messageIds 的传入顺序 = 落位顺序**。
    #[serde(rename = "numberingMode", default)]
    pub numbering_mode: Option<String>,
    /// BUG-766：`custom` 的起始集号（≥1）。
    #[serde(rename = "numberingStart", default)]
    pub numbering_start: Option<i64>,
    /// BUG-766：目标季号（「第二季」场景；缺省 1 = 现状）。
    #[serde(rename = "seasonNo", default)]
    pub season_no: Option<i64>,
    /// BUG-883：入库弹窗里选定的**批级内容类型**（正片 / PV / PT / 花絮 / 预告 /
    /// 特典 / 其它）。这是内容类型的产生点：随入队请求一次下发，由入队登记协程
    /// 写到这批 `media_item.content_type`。缺省 = 后端列默认 `main`（兼容自动归档
    /// 与旧调用方）。导入目录与条目事后编辑都不产生这个字段。
    #[serde(rename = "contentType", default)]
    pub content_type: Option<String>,
    /// BUG-902-B：每行单独指定的集号覆盖（`{ "messageId": episodeNo }`）。
    /// 仅当弹窗里某行被手动改过才非空；后端在顺序递推基础上对命中的消息号改落该集。
    #[serde(rename = "episodeOverrides", default)]
    pub episode_overrides: Option<std::collections::HashMap<String, i64>>,
    /// BUG-903 R1：引擎内部转发时的任务键（`g:{chat}:{first}` / `b:{chat}:{first}`）。
    /// 只有 daemon 的 recache proxy 会传（缺口计算在 daemon，下载入队转发本进程）；
    /// 前端不许传 —— 接受域仅 `g:` / `b:` 前缀（组/批键空间），`m:`（单条）等一律 422，
    /// 防止外部指定键与既有键空间相撞后吞掉别的任务。缺省 None = 沿用下方既有推导。
    #[serde(rename = "taskKey", default)]
    pub task_key: Option<String>,
    /// BUG-1051：逐行落位（含切分子号 episodePart），兼容旧 `episodeOverrides`。
    #[serde(rename = "landingRows", default)]
    pub landing_rows: Vec<LandingRow>,
    /// BUG-1051：图片目标（无目标集时用 seriesId 入剧）。
    #[serde(rename = "photoTargets", default)]
    pub photo_targets: Option<PhotoTargets>,
    /// BUG-1051：显式编号 ⇒ 禁止按 hash 合并删集。
    #[serde(rename = "explicitNumbering", default)]
    pub explicit_numbering: bool,
    /// BUG-1370：探测识别出的脏水印，按**源**（messageId）下发到媒体库条目。
    ///
    /// 只含 verdict=2 的源，值恒为 2；键是 messageId 字符串。
    /// 与 BUG-1352 D1（不替人标正常）/ BUG-1362 W4（不拦入库）正交：
    /// 只做「把识别到的脏标到源上」，不改勾选、不弹确认、不写集级字段。
    #[serde(rename = "watermarkVerdicts", default)]
    pub watermark_verdicts: std::collections::HashMap<String, i64>,
}

/// POST /api/tg/cache/tasks — 入队缓存任务（幂等：同 key 已有活跃任务则直接复用）。
///
/// 关键结构：任务在此落库并交给后台 worker，**与本次 HTTP 请求解耦**。浏览器刷新、
/// 切频道、关标签页都不再中断缓存；前端重进后读任务表即可恢复「缓存中 n/N」。
pub async fn enqueue_cache_task(
    State(st): State<Arc<AppState>>,
    Json(req): Json<EnqueueCacheReq>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    Ok(Json(enqueue_cache_task_core(st, req).await?))
}

/// BUG-1374：手动创建剧集（`source_key IS NULL`）的归档目标保留键前缀。
///
/// 手动剧集没有归档轴 `source_key`，但它有稳定主键 id；用户显式选中它时，把目标钉成
/// `series-id:<id>` 写进 `cache_task.series_key`。worker `ensure_series` 见前缀即按 id
/// 直接命中既有剧集（不改标题、不参与 caption 推导与同名去重）；剧集已删则阻断，
/// 绝不按 caption 另建一部同名剧（BUG-595「选了却新建一个」的底线不变）。
///
/// 前缀取 `series-id:` 而非 `item:`/`tg:`：`item:<N>` 是 D18 便利序列键，
/// `tg:*` 是 caption 推导键空间，互不相交。
pub(crate) const PINNED_SERIES_ID_PREFIX: &str = "series-id:";

fn pinned_series_key(sid: i64) -> String {
    format!("{PINNED_SERIES_ID_PREFIX}{sid}")
}

fn parse_pinned_series_key(key: &str) -> Option<i64> {
    key.strip_prefix(PINNED_SERIES_ID_PREFIX)
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|sid| *sid > 0)
}

/// BUG-545：手动入队与监控自动归档**共用**同一套去重 + 起 worker 流程。
///
/// 抽成 core 是为了让 `monitor::run_sync_pass` 在「自动归档」时直接复用，
/// 而不是另写一份去重（否则每轮同步都会对已入库内容重下，违反 BUG-308）。
/// 内部不鉴权——自动归档是引擎内部受信任调用，复用路径但跳过 HTTP 鉴权。
pub(crate) async fn enqueue_cache_task_core(
    st: Arc<AppState>,
    mut req: EnqueueCacheReq,
) -> Result<serde_json::Value, ApiError> {
    if req.message_ids.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "messageIds is empty"));
    }
    // BUG-883 / BUG-1283：整批先校验内容类型，非法/已禁用值直接 422。与
    // `import_media_items` / PATCH 共用同一把尺子（表 `media_content_type.enabled`），
    // 不允许「任务已入队、类型却写不进去」的半截状态，也不静默兜底成 main。
    validate_ingest_content_type_store(&st, req.content_type.as_deref()).await?;
    /*
     * ★ BUG-918（用户 2026-11-11 复报「批量入库图片只下第一张」）：
     * **给了 `groupId` 就是整组任务**（`item_key` 也随之变成 `g:`），此时只带组里一条
     * 消息是自相矛盾的 —— 相册里其余 N-1 张永远不会被下。
     *
     * 活库证据：`cache_task` 里 5 条 `item_key = g:*` 的任务 `items` 只有 1 条消息，
     * 而 `media_message.group_id` 显示同组有 2 / 4 / 7 条 —— 正是「点一个相册只下一张」。
     *
     * 组内成员**只有引擎的消息库知道**（调用方手里的 `unitMessageIds` 是兜底猜的，
     * 兜底分支一旦漏就永久漏），所以补齐必须发生在这里：让「`g:` 任务只含一条」这个
     * 错误状态不可表达。本地还没同步过该组（查询为空）时按原样入队，不凭空造消息号。
     */
    if let Some(gid) = req.group_id {
        if let Ok(members) = st.store.group_message_ids(req.chat_id, gid).await {
            if members.len() > req.message_ids.len() {
                let before = req.message_ids.len();
                let mut merged: Vec<i64> =
                    req.message_ids.iter().copied().chain(members).collect();
                merged.sort_unstable();
                merged.dedup();
                if merged.len() > before {
                    st.push_log(&format!(
                        "enqueue({},{}): group {} is a whole-group task -> expanded {before} to {} \
                         message(s) (BUG-918)",
                        req.chat_id,
                        req.message_ids.first().copied().unwrap_or(0),
                        gid,
                        merged.len()
                    ));
                    req.message_ids = merged;
                }
            }
        }
    }
    // BUG-595：`seriesId` → 归档键，**必须在建任务之前**解析。
    // 解析失败就直接 422/404：否则任务会按 caption 另建一部剧，用户看到的是
    // 「我明明选了『X』，结果多出一部同名剧集」——比报错难查得多。
    let mut filing_key = req
        .series_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let filing_hint = req
        .series_hint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if filing_key.is_none() {
        if let Some(sid) = req.series_id {
            match st.store.series_filing_key(sid).await {
                Ok(Some(Some(k))) if !k.trim().is_empty() => filing_key = Some(k),
                // BUG-1374：手动创建剧集（`source_key IS NULL`）同样是合法归档目标。
                // 它没有归档轴键，但主键 id 就是稳定身份 ⇒ 用保留键 `series-id:<id>`
                // 钉住目标，worker 按 id 直接命中，不再 422 拒绝（用户裁定：媒体库里
                // 存在的剧集都必须能入库）。
                Ok(Some(_)) => filing_key = Some(pinned_series_key(sid)),
                Ok(None) => {
                    return Err(ApiError::new(
                        StatusCode::NOT_FOUND,
                        &format!("series {sid} not found"),
                    ))
                }
                Err(e) => {
                    return Err(ApiError::new(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &e.to_string(),
                    ))
                }
            }
        }
    }
    let dir = resolve_cache_dir(&st, req.dir).await?;
    // BUG-308（D22-A②）：去重窗口从「活跃任务」扩到**历史认领**。
    //
    // 无活跃任务覆盖时先查该批消息是否已登记入库（`media_item` source+ref）：
    //   ① 全部已登记且字节在盘 ⇒ 整批已入库 ⇒ 拦下（零字节重下、零新 `cache_task` 行）；
    //   ② 全部已登记但部分字节已失 ⇒ **复用原入库记录**（复位重跑补字节，不新建索引行）；
    //   ③ 部分/全部未登记 ⇒ 走常规入队（worker 对已有条目幂等跳过，只补缺的）。
    //
    // 旧实现只在 `enqueue_cache_task` 内部查**活跃**任务（queued/running），任务终态后
    // 同一批消息可被再次入队 ⇒ 重复下载字节 + 第二条入库索引（用户口径：入库 = TG
    // 插件下载的索引，见 BUG-308）。
    let active = st
        .store
        .active_cache_task_covering(req.chat_id, &req.message_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if active.is_none() {
        let claims = st
            .store
            .claimed_messages(req.chat_id, &req.message_ids)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        let all_claimed = !claims.is_empty() && claims.iter().all(|(_, exists, _)| *exists);
        if all_claimed {
            let bytes_all = claims.iter().all(|(_, _, has)| *has);
            /*
             * BUG-1162：第二季 7 集入库后数据完全丢失。
             *
             * 旧判据只看「已登记 + 字节在盘」就 `alreadyIngested` 早退，完全不看
             * 本次请求指定的**目标季/目标集**。用户把这 7 条（字节已在盘、甚至已落
             * 第一季或者是散片）提交到第二季时，早退吞掉 seasonNo，worker 从不跑，
             * 目标季零分集 ⇒ 用户看到「入库完了，数据没了」。
             *
             * 现在：只要本次带**显式落位意图**（seasonNo>1 / 显式编号 / 逐行落位），
             * 就必须额外确认「这批已全部落在目标剧集的目标季」才允许早退；否则放行
             * 入队，让 worker 幂等复用 item、只补槽位（不重下字节、不改标题）。
             * 不带意图的重复提交维持原短路语义（BUG-308 去重不受影响）。
             */
            let explicit_landing = req.season_no.unwrap_or(1) > 1
                || req.explicit_numbering
                || matches!(
                    req.numbering_mode.as_deref(),
                    Some("fromStart") | Some("custom")
                )
                || !req.landing_rows.is_empty();
            let already_filed = if explicit_landing {
                st.store
                    .all_claimed_filed_in_season(
                        req.chat_id,
                        &req.message_ids,
                        req.series_id,
                        req.season_no.filter(|s| *s >= 1).unwrap_or(1),
                    )
                    .await
                    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
            } else {
                true
            };
            if bytes_all && already_filed {
                // BUG-1076：这批消息已登记入库且字节在盘，但下载域（cache_task）可能
                // 从未有过索引行（历史短路 / 显式删）⇒ 媒体库有、下载/缓存两页全无，
                // 三态脱离。补建一条终态 done 的归档行（幂等，已有则不动），并刷新快照
                // 让 /api/downloads 与缓存列表立即可见。只补索引、不重下字节。
                let archived = st
                    .store
                    .ensure_ingested_archive_task(req.chat_id, &req.message_ids)
                    .await
                    .map_err(|e| {
                        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())
                    })?;
                if archived.is_some() {
                    st.refresh_cache_tasks().await;
                }
                // BUG-1080/BUG-1079：早退分支此前完全绕过 `apply_ingest_content_type`，
                // 导致用户在弹窗选定 PT/花絮/片段后，命中「已入库」短路时类型被静默丢弃
                // （真栈 1327 条全 main 即此因）。这里在短路返回前补写批级内容类型，
                // 使「重新选中已入库条目再提交」成为可修正错误元数据的合法路径：
                // 零字节重下、零新任务行，只按本次选择覆写 content_type。
                apply_ingest_content_type(
                    &st,
                    req.chat_id,
                    &req.message_ids,
                    req.content_type.as_deref(),
                )
                .await;
                return Ok(json!({
                    "alreadyIngested": true,
                    "chatId": req.chat_id,
                    "messageIds": req.message_ids,
                }));
            }
            // 只补**字节已失**的那几条所在的最近任务（不是「任意覆盖」），避免复位到
            // 一个不含缺字节条目的任务上白跑。
            let missing: Vec<i64> = claims
                .iter()
                .filter(|(_, _, has)| !*has)
                .map(|(m, _, _)| *m)
                .collect();
            if let Some(task) = st
                .store
                .requeue_task_covering(req.chat_id, &missing)
                .await
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
            {
                st.refresh_cache_tasks().await;
                // BUG-1080：复用旧任务补字节的早退分支同样绕过类型写入。补写后再起
                // worker，避免「重下+重新入库」后类型仍停在 main。
                apply_ingest_content_type(
                    &st,
                    req.chat_id,
                    &req.message_ids,
                    req.content_type.as_deref(),
                )
                .await;
                spawn_cache_task(st.clone(), task.id);
                return Ok(json!(task));
            }
        }
    }
    // 去重键：整组按 (chat, group)，单条按 (chat, message)。
    // BUG-903 R1：引擎内部转发（daemon 的 recache proxy）显式携带任务键
    // （`g:`/`b:` 前缀），否则沿用下方既有推导 —— 键空间不许外部越界指定。
    let item_key = match req.task_key.as_deref() {
        Some(k) if k.starts_with("g:") || k.starts_with("b:") => k.to_string(),
        Some(k) => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!(
                    "taskKey is engine-internal and must start with 'g:' or 'b:' (got {k:?})"
                ),
            ))
        }
        None => match req.group_id {
            Some(g) => format!("g:{}:{}", req.chat_id, g),
            None => format!("m:{}:{}", req.chat_id, req.message_ids[0]),
        },
    };
    let Some((task, created)) = st
        .store
        .enqueue_cache_task(req.chat_id, req.group_id, &item_key, &req.message_ids, &dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
    else {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "enqueue cache task failed",
        ));
    };
    // 只有本次真正新建才起 worker；复用活跃任务时 worker 已在跑（重复起会双跑同组）。
    st.refresh_cache_tasks().await;
    if created {
        // BUG-436 补强：新任务才写标题兜底（筛选文字）。复用既有任务不覆盖其 hint。
        if let Some(hint) = req.title_hint.as_deref().filter(|h| !h.trim().is_empty()) {
            let _ = st.store.set_cache_task_title_hint(task.id, hint).await;
        }
        // BUG-438：新任务才钉归档轴。同为「只有新建才写」：复用活跃任务时这批消息
        // 并入的是**原来那条任务**的家，不该被第二个筛选词抢走（否则同一部内容会被
        // 两个 key 拉扯，正是 BUG-292 裂剧的形态）。
        // BUG-595/596：名与键分离 —— 只要带了**剧名**就写，键可有可无。
        // 键留空 ⇒ worker 按 caption 推导身份（一部作品一个剧集）；
        // 名只用于新建那一刻的标题，之后用户改名不被回滚（BUG-152）。
        // BUG-1374：键或名任一非空都要落库 —— 手动剧集按 id 钉住时即使调用方没给
        // 剧名（seriesHint），目标键也不能丢；只给名（新建候选）时键留空、语义不变。
        if filing_key.is_some() || filing_hint.is_some() {
            let hint = filing_hint.clone().unwrap_or_default();
            let _ = st
                .store
                .set_cache_task_series_filing(task.id, filing_key.as_deref(), &hint)
                .await;
        }
        // BUG-766：新任务才钉**编号方案**（编号方式 / 起始集号 / 目标季）。
        // 同为「只有新建才写」：复用活跃任务时不覆盖其方案。前端不传 = append + 季 1
        // （与既有行为逐字一致）。
        {
            let mode = req.numbering_mode.as_deref().map(str::trim).filter(|s| !s.is_empty());
            let mode = match mode {
                Some("fromStart") => "from_start",
                Some("custom") => "custom",
                _ => "append",
            };
            let start = match (mode, req.numbering_start) {
                ("custom", Some(n)) if n >= 1 => Some(n),
                _ => None,
            };
            let season = req.season_no.filter(|s| *s >= 1).unwrap_or(1);
            if mode != "append" || season != 1 {
                let _ = st
                    .store
                    .set_cache_task_numbering(task.id, mode, start, season)
                    .await;
            }
        }
        // BUG-902-B：每行单独指定的集号覆盖（仅当非空才写，避免无谓 UPDATE）。
        if let Some(map) = &req.episode_overrides {
            if !map.is_empty() {
                if let Ok(json) = serde_json::to_string(map) {
                    let _ = st
                        .store
                        .set_cache_task_episode_overrides(task.id, Some(&json))
                        .await;
                }
            }
        }
        // BUG-1051：显式编号 / 逐行落位 / 图片目标计划（整包落一列，worker 侧还原）。
        // 只写新建任务：复用既有任务不覆盖其计划。
        if !req.landing_rows.is_empty() || req.photo_targets.is_some() || req.explicit_numbering {
            let plan = IngestPlan {
                landing_rows: req.landing_rows.clone(),
                photo_targets: req.photo_targets.clone(),
                explicit_numbering: req.explicit_numbering,
            };
            if let Ok(json) = serde_json::to_string(&plan) {
                let _ = st
                    .store
                    .set_cache_task_ingest_plan(task.id, Some(&json))
                    .await;
            }
        }
        spawn_cache_task(st.clone(), task.id);
    }
    // BUG-1146 根因修复（2026-11-24 用户裁定）：T0 条目登记必须在入队响应**返回之前**
    // 同步完成，使「入队成功 ⇒ 条目已在库」成为流程不变量（docs/MEDIA-DESIGN.md §2.2
    // 「入队即登记条目，任何时刻都可查，杜绝缓存了没入库」）。
    //
    // 旧实现把 register_enqueued_items 整段放进 tokio::spawn 且 `let _ =` 吞错，
    // 入队响应先返回 ⇒ 进程中断 / 协程未跑 / 登记失败被吞时，任务在、字节在盘、条目不在。
    // 之前的「ingest_intent + 启动自愈」只是事后补洞，不保证入队当刻的事实，已废止。
    //
    // register_media_item_t0 是纯 DB 操作（get_message / item_id_by_ref / upsert），
    // 无 MTProto 网络依赖，可以同步；耗时的是 ensure_message_rows（抓元数据），留后台。
    // 登记失败 ⇒ 直接返回错误，绝不允许「半截成功」（P1b：失败不回滚事实，但登记
    // 本身失败必须让调用方知道，否则又是不可观测的丢失）。
    for msg_id in &req.message_ids {
        let registered = register_media_item_t0(
            &st,
            req.chat_id,
            *msg_id,
            false,
            None,
            None,
            req.title_hint.as_deref(),
        )
        .await;
        let (item_id, _kind) = match registered {
            Some(v) => v,
            None => {
                return Err(ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    &format!(
                        "T0 registration failed for tg:{}:{} — refuse to report ingest success without the item fact",
                        req.chat_id, msg_id
                    ),
                ));
            }
        };
        // BUG-1373：探测识别出的水印判定按**源**写入 media_item.watermark_verdict。
        // 只写确定态：1（官方：全白）/ 2（污染：含黑）；0/非法/缺失一律不写（保持未标注）。
        // 键是 messageId 字符串，写入目标是刚登记的**该源条目**（不是剧集/集）。
        // 复用 PATCH 同一个 update_media_item 内核（含三态校验），不造第二条写路径。
        // 标示失败不阻断入库（与 W4「不被水印拦截」一致）：如实记日志，不谎报成功也不回滚。
        if let Some(verdict) = ingest_source_verdict(&req.watermark_verdicts, *msg_id) {
            let patch = crate::media::ItemPatch {
                watermark_verdict: Some(verdict),
                ..Default::default()
            };
            match st.store.update_media_item(item_id, &patch).await {
                Ok(true) => st.push_log(&format!(
                    "BUG-1373: tg:{}:{} (item {}) marked watermark_verdict={verdict} from probe at T0",
                    req.chat_id, msg_id, item_id
                )),
                Ok(false) => st.push_log(&format!(
                    "BUG-1373 WARN: item {item_id} disappeared before watermark mark (tg:{}:{msg_id})",
                    req.chat_id
                )),
                Err(e) => st.push_log(&format!(
                    "BUG-1373 WARN: failed to mark watermark_verdict={verdict} on item {item_id} (tg:{}:{msg_id}): {e}",
                    req.chat_id
                )),
            }
        }
    }
    // 耗时部分留后台：元数据（BUG-246）+ 组 caption 补强（BUG-281/571）+ 批级类型（BUG-883）。
    // 这些只 enrich 已存在的条目，不决定条目是否存在；失败不阻断（条目已在库）。
    {
        let st_bg = st.clone();
        let chat_id = req.chat_id;
        let msg_ids = req.message_ids.clone();
        let title_hint = req.title_hint.clone();
        let content_type = req.content_type.clone();
        tokio::spawn(async move {
            enrich_enqueued_items(&st_bg, chat_id, &msg_ids, title_hint.as_deref()).await;
            apply_ingest_content_type(&st_bg, chat_id, &msg_ids, content_type.as_deref()).await;
        });
    }
    Ok(json!(task))
}

/// BUG-181：任务 JSON 注入条目内字节进度（仅 `running` 且字节归属当前任务时）。
///
/// `total == 0`（条目刚起步、总量未可知）不注入，前端按「无字节进度」渲染，
/// 避免 `0/0` 这类空洞分母出现。
/// 任务行标题（BUG-232 v2）：**入库内容的 caption**，数据源是消息同步时已落库的
/// `media_message`——不是媒体库条目（v1 的错误修法：按 by-ref 反查成品，只覆盖已入库的任务，
/// 且把服务端一次 SQL 变成客户端逐行补数据）。
/// 单任务端点的标题来源：按频道现查（**不在 5s 轮询路径上**，与
/// [`crate::state::AppState::cache_task_titles_snapshot`] 的批量快照是两条路）。
///
/// 返回值包一层 `Option` 只为与 `cache_task_title` 的入参类型对齐 —— 这条路是
/// 现查的，命中的行都真有标题，包 `Some`；没查到的频道不进表（键不存在）。
/// 它**不参与**增量合并，所以不需要 `None`（「解析过但无标题」）这个状态。
pub async fn cache_task_titles(
    st: &AppState,
    tasks: &[CacheTask],
) -> std::collections::HashMap<(i64, i64), Option<crate::store::MsgTitleSources>> {
    let mut chans: Vec<i64> = tasks.iter().map(|t| t.chat_id).collect();
    chans.sort_unstable();
    chans.dedup();
    st.store
        .message_captions_for_channels(&chans)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|(k, v)| (k, Some(v)))
        .collect()
}

/// 取任务的标题（BUG-280 两遍选取 + BUG-342 清洗）：**先**扫全组找第一条有非空
/// caption 的消息；全组都无 caption 才退回 file_name（BUG-220 兜底，不得退回频道名）。
/// 两者皆无 ⇒ None（前端退回 `频道名 #<msg>` 链）。
///
/// 为什么不是 first-match：相册组的 caption 常只挂在**靠后**的一条消息上
/// （实测组 3373-3380：3373-3377 只有 file_name，3378 才是真 caption），
/// 而靠前消息的 file_name（`manifest.mp4`）会在 first-match 里抢在它前面 ——
/// 用户看到的就是「队列标题是个无意义的文件名」。caption 与 file_name 分两遍
/// 选取后，「有 caption」才真正优先于「有文件名」。
///
/// 返回 **owned** String：标题要过 `clean_title` 白名单（BUG-342）——下载面板
/// 行标题直接给用户看，emoji/书括号/URL 不得原样上榜。
fn cache_task_title(
    t: &CacheTask,
    titles: &std::collections::HashMap<(i64, i64), Option<crate::store::MsgTitleSources>>,
) -> Option<String> {
    // 第一遍：caption 优先（按 message_ids 序的第一条非空 caption）。
    // `Option<Option<..>>` 压平：外层 = 键在不在（解析过没有），内层 = 有没有标题来源。
    let caption = t
        .message_ids
        .iter()
        .filter_map(|m| titles.get(&(t.chat_id, *m)))
        .flatten()
        .find_map(|s| non_empty(&s.caption))
        .map(clean_title)
        .filter(|s| !s.is_empty());
    caption.or_else(|| {
        // 第二遍：全组无 caption（或清洗后为空）才回退 file_name（BUG-220：
        // 文件名就是内容名，回退到它才是「显示内容」而非退回裸频道名）。
        t.message_ids
            .iter()
            .filter_map(|m| titles.get(&(t.chat_id, *m)))
            .flatten()
            .find_map(|s| non_empty(&s.file_name))
            .map(clean_title)
            .filter(|s| !s.is_empty())
    })
}

/// 非空（trim 后）才认——空串等价于「没有这个来源」。
fn non_empty(s: &str) -> Option<&str> {
    (!s.trim().is_empty()).then_some(s)
}

/// 标题清洗（BUG-342，用户 2026-10-20 裁定「特殊符号、书括号这些异常字符，都应该过滤掉」）。
///
/// 活库实证的污染形态（`media_message.caption` 首行抽样）：
/// ```text
/// 🌟🔥《飘飘欲仙 富二代征服校园母狗》EP7 原档无二次水印 连载中 ⭐⭐⭐
/// ❗️❗️❗️❗️《多啦B梦大冒险》 EP1-8
/// 📱 \u{a0} 《岳母交换计划》 第2集
/// ⚡️ 【阳光合租屋：暧昧同居】 新剧首更 ⚡️ #黄果短剧 #阳光合租屋 #AI短剧
/// 📱新剧首更 【王校长的淫乱契约】第1-5集 #ai短剧 #魔改短剧 #网红魔改
/// Ai商城https://t.me/Aishangchengbot
/// ```
///
/// 规则（确定性白名单，不逐 case 打补丁）：
///   ① URL 删除（`://` 处截断保留前缀词；`t.me/…` 直连词整词删）——促销/引流行
///      **不是标题的一部分**，只删符号会把 URL 剩成一串裸字母数字；
///   ② 字符白名单：字母数字（含 CJK / 西里尔）、`-.,!?'"&+()`、`，。！？、；：·`；
///      其余一律删——emoji、变体选择符、`《》【》「」『』`（用户点名的书括号）、
///      `…`、`*`、`_`、全角括号、NBSP 等装饰字符全在这一类；
///   ③ 空白折叠为单空格 + trim。
///
/// **`#标签` 的文字保留、只删 `#` 字符**：这批频道的 caption 用 hashtag 做剧名/
/// 演员标注（`#《快门沦陷》EP5` 的剧名就在 hashtag 里，BUG-152 的真实链同款），
/// 整词删会把标题本身删没；删字符后 `#《快门沦陷》` ⇒ `快门沦陷`。
///
/// **不清洗 `normalized_series_name` 的输出**：那是剧集**身份键**的一部分
/// （`episodic_group_key` = `tg:named:{chat}:{name}`），在里面清洗会让存量剧集
/// 键失配 ⇒ 同一部剧裂成两部。显示侧清洗只发生在不参与身份的标题落点
/// （本函数的两个调用方：下载面板行标题、媒体库条目标题）。
///
/// 清空 ≠ 报错：全符号标题清后为空 = 如实表达「没有标题」（BUG-154 纪律），
/// 由调用方的回退链（文件名 → 频道名）接手。
/// **条目标题的唯一推导器**（BUG-571）：所有写入路径（`register_media_item_t0` /
/// `strengthen_registered_item` / `import_cached_file`）一律调它，各自不再自写链条。
///
/// 优先级（强 → 弱；用户显式事实优先，自动推导事实垫底）：
///
///   ① **显式 `title_hint`**（筛选词 / 入库弹窗标题）—— 用户已经给定的名字，
///      2026-11-19 用户复报（BUG-436）裁定为最高真源：任何 caption / 文件名都不得覆盖；
///   ② 本条自己的 caption 首行 —— 它自己的原文。**若它与组标题同形**，
///      说明这条带的是组文案（相册 caption 只挂在其中一条上）⇒ 跳过（BUG-624）；
///   ③ **组内 caption 首行** —— 组数据是**组内每条视频的内容数据**
///      （用户 2026-10-30 裁定：「组数据 -> 视频1,2 -> 包含组数据信息 ->
///      1,显示组数据信息,2,显示组数据信息。虽然数据一样,但是绝对禁止丢失」）。
///      此前这一档被砍掉，N 条里只有挂 caption 那条有标题（详见 BUG-571）；
///   ④ **条目自身文件名**（去扩展名）—— 无人给显式标题时，才是「哪一集」的可读
///      一手线索（BUG-624：文件名 `…第1集…` 可区分同一组 caption 下的 10 集）；
///   ⑤ 照片可读兜底 `{频道} · 图片 #{msg_id}`（BUG-049/362，由调用方给好）；
///   ⑥ 空串 —— 如实表达「没有标题」（BUG-154 纪律：绝不拿内部合成文件名伪装）。
///
/// 文件名只作为来源事实保留在 `media_message.file_name`，不得覆盖显式标题。
/// 2026-11-19 之前把 ②/③/④ 排在 `title_hint` 前面，导致筛选入库给定标题后整组
/// 视频仍以文件名入库（用户原话「这是之前导致大量甚至大部分视频错误的根源」）。
///
/// ⑤ 与 ⑥ 的「伪装」不冲突：④ 用的是**落盘真实文件名**（用户自己在 TG 上发的
/// 那条文件的名字），不是内部合成 id；BUG-154 禁的是拿 `tg-12345.mp4` 这类
/// 程序生成名冒充标题。
///
/// 为什么保留 ②/③/④：显式 `title_hint` 缺席时，它们仍要按 BUG-571 / BUG-624
/// 的判据逐条落地，不能因为没有显式标题就把整组落成同一个名字或空串。
pub(crate) fn file_name_title(file_name: &str) -> Option<String> {
    let t = file_name.trim();
    if t.is_empty() {
        return None;
    }
    let stem = match t.rfind('.') {
        // 只有「点后是 ≤5 位的字母数字」才当扩展名：`第1.5集` 这类不能被腰斩。
        Some(i) if t.len() - i <= 6 => &t[..i],
        _ => t,
    };
    let s = stem.replace('_', " ").trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub(crate) fn item_title_from_facts(
    own_caption_title: Option<String>,
    own_file_name: Option<&str>,
    group_title: Option<&str>,
    title_hint: Option<&str>,
    photo_fallback: Option<String>,
) -> String {
    let cleaned = |s: &str| {
        let c = clean_title(s);
        if c.trim().is_empty() {
            None
        } else {
            Some(c)
        }
    };
    let group_clean = group_title.and_then(cleaned);
    // ① 显式标题（BUG-436，2026-11-19 复报裁定）：用户已经给定，任何自动事实都不得覆盖。
    //    clean_title 之后为空视同没给，继续按 ②–⑥ 派生（不编造）。
    if let Some(t) = title_hint.and_then(cleaned) {
        return t;
    }
    // ② 本条自己的 caption 首行。
    //
    // BUG-624 补丁：若它与**组标题**同形，说明这条消息带的就是组文案（相册的
    // caption 只挂在其中一条上，内容却是整组的）⇒ 不能当「自身标题」用，
    // 否则这一条与其它条仍然同标题，且会盖掉下面更可区分的文件名。
    if let Some(t) = own_caption_title.as_deref().and_then(cleaned) {
        let is_group_text = group_clean.as_deref() == Some(t.as_str());
        if !is_group_text {
            return t;
        }
    }
    // ③ 组内 caption 首行（BUG-571：组数据必须逐条落地，不许丢失）。
    if let Some(t) = group_clean {
        return t;
    }
    // ④ 条目自身文件名 —— 无显式标题 / caption 时才是可读兜底（BUG-624）。
    if let Some(t) = own_file_name.and_then(file_name_title).and_then(|s| cleaned(&s)) {
        return t;
    }
    // ⑤ 图片可读兜底；⑥ 空串由调用方 photo_fallback.unwrap_or_default() 给出。
    photo_fallback.unwrap_or_default()
}

/// **组内 caption 的整份文案**：`(首行标题, 其余正文)`。
///
/// BUG-571 之前，调用方都写成 `.map(split_caption).and_then(|(_title, body)| body)`
/// —— 正文字段留下、**首行标题当场解构丢弃**，于是组数据只在剧集层留了一份。提取成
/// 单一函数后被要求一次拿全两份，丢一半这件事在数据流上就不可表达。
///
/// BUG-378：来源以 `media_message` 的**权威组**为准（任务行 items 只是入队快照，
/// 单条任务不含组内带 caption 的那条 ⇒ 按它取会漏），取不到才退化为按消息集合
/// 取第一条 caption —— 与 [`IngestCtx::ensure_series`] 同一来源，保证**剧集标题与
/// 条目标题同源**（否则同一部剧里会出现两套名字）。
pub(crate) async fn group_caption_parts(
    st: &std::sync::Arc<AppState>,
    chat_id: i64,
    msg_ids: &[i64],
) -> (Option<String>, Option<String>) {
    let anchor = msg_ids.first().copied().unwrap_or(0);
    let cap = if anchor != 0 {
        st.store
            .tg_group_facts(chat_id, anchor)
            .await
            .ok()
            .and_then(|(_group, cap)| cap)
    } else {
        None
    };
    let cap = cap.or(st
        .store
        .first_caption(chat_id, msg_ids)
        .await
        .ok()
        .flatten());
    match cap {
        Some(c) => {
            let (title, body) = crate::media::split_caption(&c);
            (title, body)
        }
        None => (None, None),
    }
}

pub(crate) fn clean_title(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for tok in raw.split_whitespace() {
        // ① URL：从 scheme **起点**截断（保留 `Ai商城https://…` 里的 `Ai商城`）；
        //    `t.me/` 直连词（无 scheme）整词删。
        let cut = ["https://", "http://"]
            .iter()
            .filter_map(|s| tok.find(s))
            .min();
        let tok = match cut {
            Some(i) => &tok[..i],
            None => tok,
        };
        if tok.is_empty() || tok.contains("t.me/") {
            continue;
        }
        // ② 字符白名单过滤
        let mut kept = String::with_capacity(tok.len());
        for ch in tok.chars() {
            if ch.is_alphanumeric()
                || matches!(
                    ch,
                    '-' | '.' | ',' | '!' | '?' | '\'' | '"' | '&' | '+' | '(' | ')'
                )
                || matches!(ch, '，' | '。' | '！' | '？' | '、' | '；' | '：' | '·')
            {
                kept.push(ch);
            }
        }
        // ③ 拼回（空白已由 split_whitespace 归一）
        if !kept.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&kept);
        }
    }
    out
}

/// 标题自愈（BUG-220 + BUG-246 合流根因）：队列读到**无标题**任务 ⇒ 后台补登记其消息
/// 元数据，下一轮轮询即可拿到 caption。
///
/// 为什么需要：入队时的登记是一次性 `spawn`（`ensure_message_rows` 逐条 MTProto，可失败、
/// 可被连接抢占），**失败后无任何重试** ⇒ 该任务标题永久空 ⇒ 前端退回频道名（用户看到
/// 「又是频道名不是内容」）。这里在**读路径**上补一个自愈闸：读到空就补登记。
///
/// 自限性：`ensure_message_rows` 对**已有行**直接跳过，所以
/// ① 真正缺行（登记失败）会被补上、之后不再重复打 MTProto；
/// ② 消息**本身无 caption**（行存在但 caption 空）不会被反复重取——那类没有标题可造，
///    由前端回退链如实呈现，不属于本自愈能解决的。
static TITLE_SELFHEAL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// BUG-220：标题回填的**尝试次数上限**（按 (chat,msg) 计）。
///
/// 判据改成「有行但无标题」后，真正既无 caption 也无 file_name 的消息每轮都会被
/// 重取；面板在开着时 1s 轮询 ⇒ 不封顶就是持续 MTProto 压力。封顶 3 次后不再打扰：
/// 补到了就自然退出（`message_has_title` 命中），补不到就不再来。
static TITLE_BACKFILL_ATTEMPTS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<(i64, i64), u8>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));
const MAX_TITLE_BACKFILL_ATTEMPTS: u8 = 3;

fn spawn_title_selfheal(
    st: &Arc<AppState>,
    tasks: &[CacheTask],
    titles: &std::collections::HashMap<(i64, i64), Option<crate::store::MsgTitleSources>>,
) {
    use std::collections::HashMap;
    use std::sync::atomic::Ordering;
    // 无标题任务的消息，按 chat 分组。
    let mut by_chat: HashMap<i64, Vec<i64>> = HashMap::new();
    for t in tasks {
        if cache_task_title(t, titles).is_none() {
            by_chat
                .entry(t.chat_id)
                .or_default()
                .extend(t.message_ids.iter().copied());
        }
    }
    if by_chat.is_empty() {
        return;
    }
    // 同一时刻只跑一轮自愈（面板会轮询，避免每轮都拉起）。
    if TITLE_SELFHEAL.swap(true, Ordering::SeqCst) {
        return;
    }
    let st2 = st.clone();
    tokio::spawn(async move {
        for (chat, msgs) in by_chat {
            backfill_message_titles(&st2, chat, &msgs).await;
        }
        TITLE_SELFHEAL.store(false, Ordering::SeqCst);
    });
}

fn task_with_progress(st: &AppState, t: &CacheTask, title: Option<&str>) -> serde_json::Value {
    let mut v = serde_json::to_value(t).unwrap_or(serde_json::Value::Null);
    let tp = transfer_path_json(st.config.proxy.as_deref(), st.config.proxy_source.as_deref());
    if v.is_object() {
        // ★ BUG-920：任务行必须自带「走没走代理 / 代理来自哪份配置 / 哪台哪端口」。
        // 否则用户面对一条超时任务时唯一能问的就是「是不是没走代理」，而此前
        // 任务行（`/api/tg/cache/tasks`、`/tasks/all`、单任务）**一个字都没有**——
        // 这就是「反复提及代理」一直无法闭环的机制性原因。纯内存读，不碰 SQLite。
        v["proxyMode"] = tp["proxyMode"].clone();
        v["proxySource"] = tp["proxySource"].clone();
        v["proxyEndpoint"] = tp["proxyEndpoint"].clone();
        // 标题随任务一起下发（BUG-232 v2）：行标题 = 入库内容，频道只是元数据。
        if let Some(ti) = title {
            v["title"] = json!(ti);
        }
        if t.status == "running" {
            if let Some((bytes, total)) = st.cache_dl_progress(t.id) {
                if total > 0 {
                    v["itemBytes"] = json!(bytes);
                    v["itemBytesTotal"] = json!(total);
                }
            }
            // BUG-221：字节心跳。与上面的 `itemBytes` 是**两件事**：
            // - `itemBytes` 是「条目内进度条」用的读数，要求总量已知（total > 0）才给，
            //   否则 0/0 的分母没有意义；
            // - `progressBytes` 是「有没有在推进」的读数，**总量未知也要如实下发**
            //   （真实场景里 total 常在开流后若干 chunk 才可知），否则「未知总量」会
            //   退化成「无数据」，界面又回到「0/1 恒 0%」的老样子。
            //   总量未知时 `progressBytesTotal` 显式为 null：前端据此显示
            //   「已下载 X MB」而不是拿 0 当分母假造百分比。
            // `progressAt` 是字节最后一次推进的墙钟（ms epoch），只在真的推进过
            // （`last_ms > 0`）时才给 —— 它是前端区分「在下载 / 卡死」的唯一依据。
            // 全部走内存快照，不碰 SQLite（本端点是 1s 轮询的高频读路径）。
            if let Some((bytes, total, at_ms)) = st.cache_dl_progress_at(t.id) {
                if bytes > 0 {
                    v["progressBytes"] = json!(bytes);
                    v["progressBytesTotal"] = if total > 0 {
                        json!(total)
                    } else {
                        serde_json::Value::Null
                    };
                    if at_ms > 0 {
                        v["progressAt"] = json!(at_ms);
                    }
                }
            }
        }
    }
    v
}

/// GET /api/tg/cache/tasks — 返回**当前唯一**任务（设计裁定：不论多少缓存在排队，
/// 这个端点只呈现**一个**进度）。选取顺序：running → 最老 queued → 最近一条已结束
/// （供前端收尾展示与失败提示）；队列为空且无历史时 `task: null`。
///
/// `queued`（BUG-181）：排队任务的**覆盖摘要**（id/chat/groupId/messageIds/total，
/// 不带进度——单飞呈现不变）。此前排队任务在该端点完全不可见：用户入队第二组时
/// 前端下 1 拍就被 running 任务覆盖回「未缓存」，呈现为「无法添加」。现在入队
/// 即有「排队中」反馈，仍是同一请求、同一事实源，不新增派生轮询。
///
/// **读路径 O(1)**：服务内存快照，不碰 SQLite。快照由每个 DB 写点同步刷新，
/// 与 worker 的写永远一致（见 `AppState::refresh_cache_tasks`）。
/// 这是前端 1s 轮询的高频端点——读走内存是流畅度的底线。
/// 任务端点响应体（`list_cache_tasks` 的内核，测试直接驱动）。
pub async fn cache_tasks_payload(st: &AppState) -> serde_json::Value {
    let tasks = st.cache_tasks_snapshot().await;
    // 单飞模型下快照里至多一个 running（+ 若干 queued）；按端点契约选出一个呈现。
    let task = tasks
        .iter()
        .find(|t| t.status == "running")
        .or_else(|| tasks.iter().find(|t| t.status == "queued"))
        .or_else(|| tasks.first())
        .cloned();
    let queued: Vec<serde_json::Value> = tasks
        .iter()
        .filter(|t| t.status == "queued")
        .take(20)
        .map(|t| {
            json!({
                "id": t.id,
                "chatId": t.chat_id,
                // BUG-345：group_id > JS 2^53 ⇒ 串界下发（number 过界即丢精度，
                // 活库 62/70 个组键任务曾被污染）。None 序列化为 null。
                "groupId": t.group_id.map(|g| g.to_string()),
                "messageIds": t.message_ids,
                "total": t.total,
            })
        })
        .collect();
    json!({
        // 标题**不在这里**取（BUG-232 v2）：这是 1s 轮询端点，读路径契约是
        // 「服务内存快照，不碰 SQLite」——为了标题加一次 DB 查询会把流畅度底线换掉。
        // 需要标题的是缓存管理面板（/tasks/all）与单任务端点，两者各自带出。
        "task": task.as_ref().map(|t| task_with_progress(st, t, None)),
        "queued": queued,
    })
}

pub async fn list_cache_tasks(State(st): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    Ok(Json(cache_tasks_payload(&st).await))
}

/// GET /api/tg/cache/tasks/all — 全量任务列表 + 各状态计数（缓存管理面板）。
/// 活跃优先、新→旧，上限 500；counts 覆盖全部状态（未出现为 0）。
// BUG-085：移除无用的全表 count。daemon 侧的 `TgTasksPayload`
// （download-engine/crates/orig-daemon/src/activity.rs:157-161）只反序列化 `tasks`，
// 从不读取 `counts`——原 `count_cache_tasks()` 的结果每次 5s 轮询都被丢弃，纯属白跑一条
// 全表 count。这里直接砍掉 counts 字段与其查询，保留 tasks 本身即可。
//
// BUG-375：**读路径改走内存快照，零 DB**。
//
// 旧实现每次请求打三条 SQL（`list_cache_tasks(500)` + 逐频道标题 + 清单摘要聚合），
// 而 `st.store` 与下载 worker **共用同一条 libsql 连接** —— worker 持写事务时读只能
// 排队等锁。实测同一请求 3.18s / 0.03s / **13.70s**（无写竞争时三条合计仅 36ms），
// daemon 出向客户端总超时 4s ⇒ 大量请求被切成 `request orig-tg: error sending
// request for url`，用户侧即「TG 入库任务暂时无法读取 / 进度完全不动 / 卡顿」。
//
// 同文件的 `/api/tg/cache/tasks`（单任务端点）早已读 `cache_tasks` 快照、注释写明
// 「读路径 O(1)：服务内存快照，不碰 SQLite —— 这是前端 1s 轮询的高频端点，读走内存
// 是流畅度的底线」。本端点同在轮询路径上（daemon 每 5s 拉一次），却没有享受同等待遇
// —— **快的那条的成果没有辐射到慢的那条**，这就是缺陷本身。
//
// 现在三个快照（tasks / 标题来源 / 清单摘要）都由「唯一写者」在每次 DB 变更后经
// `refresh_cache_tasks` 同步重建，读方 clone `Arc` 即返回：零 DB、零锁竞争。
/// 内核：纯读快照，不碰 `st.store`（测试直接驱动，用「有牙」的判据证明不走库）。
pub async fn all_cache_tasks_payload(st: &Arc<AppState>) -> serde_json::Value {
    let tasks = st.cache_tasks_snapshot().await;
    let titles = st.cache_task_titles_snapshot().await;
    let summaries = st.cache_task_summaries_snapshot().await;
    // 无标题 ⇒ 后台自愈补登记，下轮轮询即拿到 caption（别再退回频道名）。
    spawn_title_selfheal(st, &tasks, &titles);
    let out: Vec<serde_json::Value> = tasks
        .iter()
        .map(|t| {
            let mut v = task_with_progress(st.as_ref(), t, cache_task_title(t, &titles).as_deref());
            if let Some(s) = summaries.get(&t.id) {
                if v.is_object() {
                    v["manifest"] = json!(s);
                }
            }
            v
        })
        .collect();
    json!({ "tasks": out })
}

pub async fn list_all_cache_tasks(State(st): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    Ok(Json(all_cache_tasks_payload(&st).await))
}

/// GET /api/tg/cache/tasks/:id — 读取单个任务（轮询用，避免每次拉全量列表）。
pub async fn cache_task_by_id(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    match st.store.get_cache_task(id).await {
        Ok(Some(t)) => {
            let titles = cache_task_titles(&st, std::slice::from_ref(&t)).await;
            Ok(Json(task_with_progress(&st, &t, cache_task_title(&t, &titles).as_deref())))
        }
        Ok(None) => Err(ApiError::new(StatusCode::NOT_FOUND, "cache task not found")),
        Err(e) => Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())),
    }
}

/// GET /api/tg/cache/tasks/:id/items — 任务级组清单（D22-A② / BUG-296）。
///
/// 返回**序号全集**（取自 `cache_task.items`，即客户端扫描 TG 的真值）+ 每条状态
/// （`slotted` 已编入 / `registered_unslotted` 已登记未编入 / `missing` 无条目）
/// + `imageCount` + `gap`（真缺口 = 未编入数 − 挂图数）。
///
/// **派生读**：数据源全是既有表，不新建业务表、不写库。`404` = 任务不存在。
pub async fn cache_task_items(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    match st.store.task_group_manifest(id).await {
        Ok(Some(m)) => Ok(Json(json!(m))),
        Ok(None) => Err(ApiError::new(StatusCode::NOT_FOUND, "cache task not found")),
        Err(e) => Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())),
    }
}

/// BUG-279：`GET /api/tg/cache/tasks/by-item` 的查询参数。
/// - 单条：`chatId` + `messageId` → 返回 `{ task }`；
/// - 批量：`refs=<chat:msg>,<chat:msg>,…` → 返回 `{ tasks: { "<chat:msg>": task|null } }`。
/// 批量用于媒体库剧集详情一次覆盖全部分集，**避免逐集 N+1 请求**（BUG-241 判据：
/// 请求数不得随条目数线性增长）。
#[derive(Debug, Deserialize)]
pub struct CacheTaskByItemQuery {
    #[serde(rename = "chatId")]
    chat_id: Option<i64>,
    #[serde(rename = "messageId")]
    message_id: Option<i64>,
    refs: Option<String>,
}

/// GET /api/tg/cache/tasks/by-item — 按条目查其缓存任务态（BUG-279）。
///
/// 媒体库未缓存条目据此展示「排队中 / 正在下 / 上次失败（原因）/ 被取消 /
/// 已完成但无字节」。单条 `task: null` / 批量 `tasks[ref]=null` 表示这条视频
/// **从未入队 / 记录已删**——与「失败 / 取消」语义严格区分（后者都有任务记录）。
/// 端点只读、不新建表。批量模式（`refs`）让剧集详情**一次请求**拿全部分集，
/// 杜绝逐集 N+1（对齐 BUG-241 Priority 2 的批量化思路）。复用 `task_with_progress`。
pub async fn cache_task_by_item(
    State(st): State<Arc<AppState>>,
    Query(q): Query<CacheTaskByItemQuery>,
) -> Result<impl IntoResponse, ApiError> {
    // 批量模式
    if let Some(refs) = q.refs.as_deref() {
        let mut map = serde_json::Map::new();
        for r in refs.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let key = r.to_string();
            let v = match parse_tg_ref_coords(&key) {
                Some((c, m)) => match st.store.cache_task_for_item(c, m).await {
                    Ok(Some(t)) => {
                        let titles = cache_task_titles(&st, std::slice::from_ref(&t)).await;
                        serde_json::to_value(task_with_progress(
                            &st,
                            &t,
                            cache_task_title(&t, &titles).as_deref(),
                        ))
                        .unwrap_or(serde_json::Value::Null)
                    }
                    Ok(None) => serde_json::Value::Null,
                    Err(e) => {
                        return Err(ApiError::new(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            &e.to_string(),
                        ))
                    }
                },
                None => serde_json::Value::Null,
            };
            map.insert(key, v);
        }
        return Ok(Json(json!({ "tasks": map })));
    }
    // 单条模式
    let (chat_id, message_id) = match (q.chat_id, q.message_id) {
        (Some(c), Some(m)) => (c, m),
        _ => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "chatId+messageId or refs required",
            ))
        }
    };
    match st.store.cache_task_for_item(chat_id, message_id).await {
        Ok(Some(t)) => {
            let titles = cache_task_titles(&st, std::slice::from_ref(&t)).await;
            Ok(Json(json!({ "task": task_with_progress(&st, &t, cache_task_title(&t, &titles).as_deref()) })))
        }
        Ok(None) => Ok(Json(json!({ "task": null }))),
        Err(e) => Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())),
    }
}

/// DELETE /api/tg/cache/tasks/:id — 取消缓存任务（worker 在下一条目间隙退出）。
///
/// BUG-249：状态迁移走 `cache::cancel_task_kernel` —— 批量取消端点
/// （`POST /api/cache/tasks/cancel` + body `{"ids":[...]}`）调的是同一个内核，单条/批量**同一真源**。
pub async fn cancel_cache_task_route(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    if !crate::cache::cancel_task_kernel(&st, id).await? {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "no active cache task with this id",
        ));
    }
    Ok(Json(json!({ "ok": true })))
}

/// 启动后台缓存 worker：**全局单飞**——同一时刻至多一个 worker 协程在跑，
/// 跑完当前任务后按 FIFO 接续最老的 `queued` 任务，直到队列清空。
///
/// 设计裁定（用户）：不论多少缓存在排队，`task` 端点只呈现**一个**当前任务；
/// 与之配套，执行侧也必须是单飞——否则多 worker 并发写进度会把「1s 一次」
/// 的节拍打碎成「1s 多次状态变化」。
///
/// 幂等跳过语义：已缓存条目（DB 标记 + 文件确实存在）直接计为完成，
/// **「继续」因此是真正的续跑剩余条目，而不是从头重下**。
pub fn spawn_cache_task(st: Arc<AppState>, task_id: i64) {
    // 单飞门禁：已有 worker 在跑时，新任务保持 `queued`，由在跑 worker 收尾时接续。
    if !st.claim_cache_worker() {
        return;
    }
    tokio::spawn(async move {
        // 单飞守卫：协程任何出口（含 panic）都释放门禁，杜绝「删在途下载 → worker panic
        // → 门禁焊死 → 队列永久空转」的死锁（BUG-1005）。
        let _guard = crate::state::CacheWorkerGuard { owner: st.clone() };
        let mut current = task_id;
        loop {
            run_one_cache_task(&st, current).await;
            // 当前任务到达终态（done/failed/cancelled）——接续队列里最老的 queued。
            match st.store.next_queued_task().await {
                Ok(Some(next)) => current = next.id,
                _ => break,
            }
        }
    });
}

/// 消息元数据登记的唯一真源：为本组消息**补写缺失的** `media_message` 行（幂等）。
///
/// **为什么要在入队时也登记一次（BUG-246）**：任务标题链
/// （`cache_task_titles` → `message_captions_for_channels`）的事实源是
/// `media_message` 表；而该行历史上只在 worker **启动任务时**由
/// `IngestCtx::prepare()` 补写。排队任务根本不启动 worker ⇒ 行整条缺失 ⇒
/// 标题恒 None ⇒ 前端退回裸频道名（实测：83 条任务里 `queued` 12/12 无 title，
/// 库中逐消息查全是「缺行」——既不是 caption 为空，也不是 ID 形态不符）。
///
/// 与 BUG-170 的裁定同向：**元数据登记是瞬间的，耗时的只有字节**。所以在入队这条
/// 快路径上顺手登记掉元数据，字节仍交给 worker 慢慢搬。
///
/// 只补缺失：`get_message` 已命中的消息直接跳过，避免每次入队都打一轮 MTProto。
/// 容错语义与 `prepare()` 完全一致——单行失败跳过、不返回错误：元数据只影响标题，
/// 绝不能反过来阻断入队或字节入库。
pub async fn ensure_message_rows(st: &Arc<AppState>, chat_id: i64, msg_ids: &[i64]) {
    for msg_id in msg_ids {
        if matches!(st.store.get_message(chat_id, *msg_id).await, Ok(Some(_))) {
            continue;
        }
        if let Ok(Some(m)) = st.client.message_meta(chat_id, *msg_id).await {
            let _ = st
                .store
                .upsert_message(
                    chat_id,
                    *msg_id,
                    m.caption.as_deref(),
                    m.mime_type.as_deref(),
                    m.size,
                    m.media_type.as_deref(),
                    m.date,
                    m.duration,
                    m.group_id,

                    m.file_name.as_deref(),
                )
                .await;
        }
    }
}

/// BUG-220：**标题回填**（与上面的登记是**两件事**，判据不同）。
///
/// 登记 `ensure_message_rows` 的判据是「行是否存在」——只要行在就跳过（BUG-246 的语义，
/// 不能改：改了会让增量登记反复打 MTProto）。但标题要的判据是「**有没有标题来源**」：
/// 一条 caption 为空、file_name 也还没补的行，对登记而言「已完成」，对标题而言「仍缺」。
///
/// 所以这里单列一个只管标题的补齐：缺标题就重取一次元数据（把 file_name 补上），
/// 按 (chat,msg) 最多 `MAX_TITLE_BACKFILL_ATTEMPTS` 次——补到即止（`message_has_title`
/// 命中），补不到就永久放弃，绝不每轮轮询都去打扰 MTProto。
pub async fn backfill_message_titles(st: &Arc<AppState>, chat_id: i64, msg_ids: &[i64]) {
    // 本轮回合**真正写库**的引用（BUG-375）：自愈补回的标题必须让快照重新解析，
    // 否则增量合并的快照里这些引用早已是「解析过、无标题」，补回来的 caption
    // 会被永久挡在快照外 —— 界面看不到，`spawn_title_selfheal` 也不再触发
    // （它只扫无标题任务，而那时标题已经在库里了）。
    let mut wrote: Vec<(i64, i64)> = Vec::new();
    for msg_id in msg_ids {
        if matches!(st.store.message_has_title(chat_id, *msg_id).await, Ok(true)) {
            continue;
        }
        {
            let mut m = TITLE_BACKFILL_ATTEMPTS.lock().unwrap_or_else(|e| e.into_inner());
            let n = m.entry((chat_id, *msg_id)).or_insert(0);
            if *n >= MAX_TITLE_BACKFILL_ATTEMPTS {
                continue;
            }
            *n += 1;
        }
        if let Ok(Some(meta)) = st.client.message_meta(chat_id, *msg_id).await {
            let ok = st
                .store
                .upsert_message(
                    chat_id,
                    *msg_id,
                    meta.caption.as_deref(),
                    meta.mime_type.as_deref(),
                    meta.size,
                    meta.media_type.as_deref(),
                    meta.date,
                    meta.duration,
                    meta.group_id,
                    meta.file_name.as_deref(),
                )
                .await;
            if ok.is_ok() {
                wrote.push((chat_id, *msg_id));
            }
        }
    }
    if !wrote.is_empty() {
        // 不是「打回未解析」而是**当场重新解析并写回快照**（BUG-375）：只移除键会让
        // 标题在下一次写点前一直不可见，而自愈又因「库里已有标题」不再触发 ⇒ 永久看不到。
        st.resolve_cache_task_titles(&wrote).await;
    }
}

// ---- 缓存任务的元数据登记（byte-ownership P1：事实先登记，设计 I1） ----

/// 消息元数据 → 规范 kind（T0 登记与组预扫共用的同一把尺子）。
///
/// `media_type` 由 grammers 从 mime 派生（`video/*` → "video" 等，见
/// `grammers::classify_media`），两列同源；v0.4.0 迁移前的历史行 `media_type`
/// 为 NULL → 回退 mime 前缀，再不行按 `file`。与旧实现入库的 mime 兜底链一致。
/// 扩展名分类在字节落盘后由 `backfill_item_bytes` 校正——T0 时还没有文件可判。
fn meta_kind(media_type: Option<&str>, mime_type: Option<&str>) -> String {
    match media_type {
        Some("photo") | Some("video") | Some("audio") => media_type.unwrap().to_string(),
        _ => match mime_type {
            Some(m) if m.starts_with("video/") => "video".to_string(),
            Some(m) if m.starts_with("image/") => "photo".to_string(),
            Some(m) if m.starts_with("audio/") => "audio".to_string(),
            _ => "file".to_string(),
        },
    }
}

/// BUG-1204：一次入库任务的判型计划。
///
/// 真源次序必须是 **已登记条目的 `media_item.kind` → `media_message` 元数据**。
/// 多选入库时同一任务常有「有的已入库、有的还没入库」：元数据是 TG 侧快照，
/// 与落库事实不一致时若仍拿它判型，真视频会被踢出 `slot_msgs`、真照片会被
/// 当成宿主视频，最终照片挂不上宿主、落成游离 item（用户看到的「脱离选中
/// 剧集 / 多出一部剧」）。未登记的条目没有落库事实，才退回元数据。
async fn task_kind_plan(
    st: &Arc<AppState>,
    chat_id: i64,
    msg_ids: &[i64],
) -> HashMap<i64, String> {
    let refs: Vec<String> = msg_ids
        .iter()
        .map(|m| format!("{chat_id}:{m}"))
        .collect();
    let stored = st
        .store
        .item_kinds_by_refs("tg", &refs)
        .await
        .unwrap_or_default();
    let mut out = HashMap::new();
    for msg_id in msg_ids {
        let ref_key = format!("{chat_id}:{msg_id}");
        if let Some((_, kind)) = stored.get(&ref_key).filter(|(_, k)| !k.trim().is_empty()) {
            out.insert(*msg_id, kind.clone());
            continue;
        }
        if let Ok(Some(m)) = st.store.get_message(chat_id, *msg_id).await {
            out.insert(
                *msg_id,
                meta_kind(m.media_type.as_deref(), m.mime_type.as_deref()),
            );
        }
    }
    out
}

/// 落盘路径的扩展名（无扩展名为空串）——`classify_ext` 的入参。
fn path_ext(path: &str) -> String {
    std::path::Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string()
}

/// **T0 事实登记的唯一真源**：`media_item` 行（`file_path=NULL` 待回填），
/// 返回 `(item_id, 库中 kind)`。
///
/// 登记 **= 事实先到**，`file_path=NULL` 是它的核心语义（字节未落、信息先在）：
/// 用户点「加入媒体库」的瞬间条目就该存在于媒体库，而不是等 worker 把字节搬完。
/// BUG-248 之前本函数只挂在 [`IngestCtx::register_item`] 上，而它的调用点只有
/// worker 逐条路径 ⇒ 排队期间条目在媒体库里**根本不存在**（顺序倒置）。提取成与
/// `IngestCtx` 无关的自由函数后，入队时刻（没有该剧集/槽位上下文）也能直接复用
/// 同一份登记逻辑——AGENTS.md §2 单一真源，禁止两处各写一份。
///
/// 已存在（按 `source`+`ref`）时**不新建第二行**，而是走 [`strengthen_registered_item`]
/// 用**更强的事实补强**它：T0 那一刻可能还没有 `media_message` 行（RT 慢/值尚未拉取），
/// 登记只能用「空」事实（kind=file、标题空），元数据到位后必须能把这两种事实修回来，
/// 否则「先登记」换来的就是一个永远认不出的空卡片（BUG-220 同类的认不出）。
///
/// kind 以**库中值**为准：重复登记（重试/幂等重跑）的旧条目保留既有 kind——
/// 与旧实现 `item_kinds` 取数同源；新建条目写入 T0 判定的 kind（字节未落，
/// 无扩展名可判）。登记失败返回 `None`（不阻断调用方——**登记是加速，不是字节的前提**）。
///
/// BUG-281：`group_desc` = 组级 caption 的**正文**（`split_caption(first_caption(...)).1`，
/// 与 [`IngestCtx::ensure_series`] 同一来源）。相册组的 caption 在 TG 上通常只挂在
/// **一条**消息上（实测组 3373-3380 只有 3378 有），该消息自己的 caption 没有正文时
/// （无 caption / 单行 caption / 行未到位），分集介绍继承组级正文 —— 否则 79% 的
/// 分集介绍全空。
///
/// BUG-571：`group_title` = 同一份组级 caption 的**首行**。此前只有正文继承、标题
/// 被解构丢弃，N 条视频里 N-1 条只剩筛选词/空标题 ⇒ 用户分不清哪一集。组数据是组内
/// 每条视频的内容数据（用户 2026-10-30 裁定：数据重复也必须逐条保留），`group_title`
/// 与 `group_desc` 必须**成对传递**（同源于 [`group_caption_parts`]）。
pub async fn register_media_item_t0(
    st: &Arc<AppState>,
    chat_id: i64,
    msg_id: i64,
    photo_rule: bool,
    group_title: Option<&str>,
    group_desc: Option<&str>,
    // BUG-436 补强：筛选入库时用户显式给的标题，作为最高真源
    // （仅筛选入库传入；非筛选入库路径传 None）。
    title_hint: Option<&str>,
) -> Option<(i64, String)> {
    let ref_key = format!("{}:{}", chat_id, msg_id);
    let row = st.store.get_message(chat_id, msg_id).await.ok().flatten();
    let kind = match &row {
        Some(m) => meta_kind(m.media_type.as_deref(), m.mime_type.as_deref()),
        None => "file".to_string(),
    };
    let id = match st.store.item_id_by_ref("tg", &ref_key).await {
        Ok(Some(id)) => {
            // 已在库：只做补强（同一事实的更完整版本），不再开口重新 upsert。
            strengthen_registered_item(
                st, id, &row, kind.as_str(), msg_id, photo_rule, group_title, group_desc, title_hint,
            )
            .await;
            id
        }
        _ => {
            // 新登记：file_path=NULL 是 T0 的核心语义（字节未落，事实先在）。
            // 标题只取 caption 首行（split_caption），其余进 description——
            // 与剧集、与旧 import_cached_file/import_photo_item 同一把尺子。
            let (title, desc) = row
                .as_ref()
                .and_then(|m| m.caption.as_deref())
                .map(crate::media::split_caption)
                .unwrap_or((None, None));
            // BUG-281：自己的 caption 没有正文时，继承组级 caption 正文
            // （相册组只有一条消息带 caption）。
            let desc = desc.or_else(|| group_desc.map(str::to_string));
            // 标题的唯一推导（BUG-436 2026-11-19 重定 + BUG-571）：显式筛选词 →
            // 自身 caption 首行 → 组内 caption 首行 → 文件名 → 照片兜底 → 空串。
            // 组级标题与组级正文**成对继承**，缺一半就是「剧集有内容、视频没头」的根源。
            let photo_fallback = if photo_rule {
                let base = channel_title(st, chat_id)
                    .await
                    .unwrap_or_else(|| format!("TG {chat_id}"));
                Some(format!("{base} · 图片 #{msg_id}"))
            } else {
                None
            };
            let own_file_name = row.as_ref().and_then(|m| m.file_name.as_deref());
            let title =
                item_title_from_facts(title, own_file_name, group_title, title_hint, photo_fallback);
            match st
                .store
                .upsert_media_item(
                    "tg",
                    &ref_key,
                    &title,
                    &kind,
                    None,
                    row.as_ref().and_then(|m| m.size),
                    row.as_ref().and_then(|m| m.duration),
                    desc.as_deref(),
                )
                .await
            {
                Ok(id) => id,
                Err(e) => {
                    st.push_log(&format!("cache ingest failed for {ref_key}: {e}"));
                    return None;
                }
            }
        }
    };
    let kind = st
        .store
        .item_kinds(&[id])
        .await
        .ok()
        .and_then(|m| m.get(&id).cloned())
        .unwrap_or(kind);
    // BUG-297：定位写进**条目自己**（`media_item.album_group`）。组 id 在入库路径上一直
    // 齐全（入队请求、任务上下文、剧集键都用了），却从不落到条目 —— 于是条目只能说
    // 「我是 <chat>:<msg>」，说不出「我属于哪个相册」。取消息侧的权威组（BUG-378）：
    // T0 时元数据行可能还没到 ⇒ 取不到就**不覆盖**（`set_item_album_group` 对 None 是
    // no-op），步骤 ③ 的补强会再写一次。
    //
    // 只读 `group_id` 一列（不是 `tg_group_facts`）：后者会带出整组 caption，
    // 而本函数在入队路径上**逐条**调用，用它会变成 O(N²) 次查询。
    if let Ok(Some(group)) = st.store.message_group_id(chat_id, msg_id).await {
        let _ = st.store.set_item_album_group(id, Some(group)).await;
    }
    // BUG-113：画面尺寸同理 —— 元数据在消息行上（同步时抓自 DocumentAttributeVideo），
    // 条目侧只是透传。取不到就不写（`set_item_dims` 对双 None 是 no-op）。
    if let Ok(Some((w, h))) = st.store.message_dims(chat_id, msg_id).await {
        let _ = st.store.set_item_dims(id, w, h).await;
    }
    Some((id, kind))
}

/// 用**更强的事实**补强一条已登记的条目（只在「更强」时动手）。
///
/// 为什么需要它：BUG-248 的登记被推到入队时刻，而那一刻 `media_message` 行可能还没到
///（RT 受 MTProto 影响，实测同一条消息在下载争用下 27s 后才落行）。先登记是契约，
/// 于是首版用到的事实可能是空的：kind 只能判成 `file`、标题只能是空串。元数据到位后
/// 必须补回来——否则「先入信息」换来的就是一张永远认不出的卡。
///
/// 保守规则（宁可少写，不可改写用户的事实）：
///   - 标题：只有**现有标题为空/纯空白**时才写入（用户改过的、参照 BUG-049 生成的
///     兜底标题一律不动）；拿不到 caption 就不写（BUG-154：不拿内部文件名伪装）；
///   - kind：只做**单向升级**（`file` → `video`/`photo`/`audio`），不降级。字节落盘后
///     由 `backfill_item_bytes` 按扩展名再校正一次，这里不与它抢判；
///   - 介绍/时长/尺寸：结构性缺失（NULL）才补，已有值不动。
///
/// BUG-281：`group_desc` = 组级 caption 正文（同 [`register_media_item_t0`] 的来源）。
/// 该消息自己的 caption 没有正文、且条目介绍位仍为 NULL/空白时，用组级正文补位
/// （fill-empty guard）：用户写过的介绍不覆盖；有自有正文时走既有 own-caption 写法
/// （本条不改其行为）。组级补填**单独**就能触发一次写入——监控同步会预填
/// `media_message` 行，入队时条目已带完整 kind/时长，只有介绍位是空的。
///
/// BUG-571：`group_title` = 同一份组级 caption 的首行，与正文**成对传递**。空标题 =
/// 「这条还没有任何更强的事实」，正是它可以被填补的唯一窗口（已有标题一律不动）。
pub async fn strengthen_registered_item(
    st: &Arc<AppState>,
    id: i64,
    row: &Option<crate::store::StoredMessage>,
    derived_kind: &str,
    msg_id: i64,
    photo_rule: bool,
    group_title: Option<&str>,
    group_desc: Option<&str>,
    // BUG-436：筛选入库时用户打的筛选词，标题链条的一档（见 [`item_title_from_facts`]）。
    title_hint: Option<&str>,
) {
    let Some(msg) = row.as_ref() else {
        // 元数据仍未到位：此刻没有任何更强的事实，什么都不写（下一次登记会再来）。
        return;
    };
    let Some(existing) = st.store.get_media_item(id).await.ok().flatten() else {
        return;
    };
    let existing_blank = existing.title.trim().is_empty();
    let (title, desc) = msg
        .caption
        .as_deref()
        .map(crate::media::split_caption)
        .unwrap_or((None, None));
    // 标题：走**唯一推导器**（BUG-571），与 T0 登记完全同一条链；
    // 「只有现有标题为空时才写」的保守纪律不变（用户的事实不可改写）。
    let patch_title = if existing_blank {
        let photo_fallback = if photo_rule {
            let base = channel_title(st, msg.channel_id)
                .await
                .unwrap_or_else(|| format!("TG {}", msg.channel_id));
            Some(format!("{base} · 图片 #{msg_id}"))
        } else {
            None
        };
        let t = item_title_from_facts(
            title,
            msg.file_name.as_deref(),
            group_title,
            title_hint,
            photo_fallback,
        );
        if t.trim().is_empty() {
            None
        } else {
            Some(t)
        }
    } else {
        None
    };
    // kind 只单向升级：`file` 是从「没有元数据」推出来的占位，被更有信息量的判定替换
    // 才叫补强；反过来把已明确的 kind 降级成一无所知的 `file` 是破坏。
    let patch_kind = match (existing.kind.as_str(), derived_kind) {
        ("file", k) if k != "file" => Some(k.to_string()),
        _ => None,
    };
    let patch_duration = msg.duration.filter(|_| existing.duration.is_none());
    // BUG-281：组级介绍补填（fill-empty guard）——自己的 caption 没有正文、
    // 且介绍位仍为空（NULL/空白）时才继承组级正文；非空即用户的事实，不覆盖。
    let existing_desc_blank = existing
        .description
        .as_deref()
        .is_none_or(|d| d.trim().is_empty());
    let group_fill: Option<Option<String>> = if desc.is_some() {
        // 有自有正文：走既有 own-caption 写法，不重复补（两者同源时值也相同）。
        None
    } else if existing_desc_blank {
        group_desc
            .map(str::to_string)
            .filter(|d| !d.trim().is_empty())
            .map(Some)
    } else {
        None
    };
    // 早退条件：既有三件套**原样**（own-caption 介绍的写入时机因此不变），
    // 外加组级补填——它必须能单独触发一次写入（见函数文档的监控预填行场景）。
    if patch_title.is_none()
        && patch_kind.is_none()
        && patch_duration.is_none()
        && group_fill.is_none()
    {
        return;
    }
    let patch = crate::media::ItemPatch {
        title: patch_title,
        description: desc.map(Some).or(group_fill),
        poster: None,
        duration: patch_duration,
        width: None,
        height: None,
        kind: patch_kind,
        content_type: None,
        has_watermark: None,
        watermark_verdict: None,
    };
    if let Err(e) = st.store.update_media_item(id, &patch).await {
        st.push_log(&format!("cache ingest strengthen #{id} failed: {e}"));
    }
}

/// BUG-883 / BUG-1283（方案 D）：入库内容类型校验。
///
/// **运行时真源是 `media_content_type.enabled`**，不是编译期常量：`allowed` 由调用方
/// 从表里查出（`Store::enabled_content_type_codes`），禁用的类型在**任务入队之前**就
/// 422，不产生「任务已入队、类型却写不进去」的半截状态。
pub fn validate_ingest_content_type_with(
    content_type: Option<&str>,
    allowed: &[String],
) -> Result<(), ApiError> {
    if let Some(ct) = content_type {
        if !allowed.iter().any(|x| x == ct) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!(
                    "contentType must be an enabled type from /api/media/content-types (got: {ct})"
                ),
            ));
        }
    }
    Ok(())
}

/// 内置基线校验（仅用于单测与迁移种子自检）；写路径一律走
/// [`validate_ingest_content_type_with`] + 表查询。
pub fn validate_ingest_content_type(content_type: Option<&str>) -> Result<(), ApiError> {
    let builtin: Vec<String> = crate::media::ITEM_CONTENT_TYPES
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    validate_ingest_content_type_with(content_type, &builtin)
}

/// 从真源取启用 code 后校验，供写路径复用（一条查询、零 N+1）。
pub async fn validate_ingest_content_type_store(
    st: &Arc<AppState>,
    content_type: Option<&str>,
) -> Result<(), ApiError> {
    let allowed = st
        .store
        .enabled_content_type_codes()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    validate_ingest_content_type_with(content_type, &allowed)
}

/// BUG-883：把入库弹窗选定的批级内容类型写到该批条目。
///
/// 由入队登记协程在 `register_enqueued_items` **之后**调用：T0 先把 `media_item`
/// 建出来（file_path=NULL 的事实行），再按 `(source=tg, ref=chat:msg)` 回写类型。
/// 两步串在同一协程里，没有客户端可见的竞态窗口；复用 `update_media_item` 的
/// 既有 PATCH 写路径，其余字段由 existing 兜底，不会被这一步覆盖。
pub async fn apply_ingest_content_type(
    st: &Arc<AppState>,
    chat_id: i64,
    msg_ids: &[i64],
    content_type: Option<&str>,
) {
    if let Some(ct) = content_type {
        for msg_id in msg_ids {
            let ref_key = format!("{chat_id}:{msg_id}");
            match st.store.item_id_by_ref("tg", &ref_key).await {
                Ok(Some(id)) => {
                    if let Err(e) = st
                        .store
                        .update_media_item(
                            id,
                            &crate::media::ItemPatch {
                                content_type: Some(ct.to_string()),
                                ..Default::default()
                            },
                        )
                        .await
                    {
                        st.push_log(&format!("cache ingest content type for #{id} failed: {e}"));
                    }
                }
                Ok(None) => {
                    st.push_log(&format!("cache ingest content type: no item for {ref_key}"))
                }
                Err(e) => st.push_log(&format!(
                    "cache ingest content type lookup {ref_key} failed: {e}"
                )),
            }
        }
    }
}

/// BUG-248：入队时刻的登记 —— 「信息已在、字节未到」在这里落地。
///
/// 三步**串在同一个协程**里，顺序是刻意的：
///
///   ① **先登记**（此刻有什么事实就用什么，可能只有 ref）：不等 MTProto —— 用户点
///      「加入媒体库」的瞬间条目就该在媒体库里，排队期间看得见是本条的全部要义；
///   ② 补 `media_message` 行（BUG-246 的同一件事，慢路径，MTProto RT）；
///   ③ 再登记一次：①建的条目此时被 [`strengthen_registered_item`] 用真标题/kind 补强，
///      **不必等 worker 轮到这条任务**（队列可能要排几十分钟）；组级 caption 的正文
///      也在这一步分发给组内各分集（BUG-281：相册组的 caption 只挂在一条消息上）。
///
/// 剧集槽位**不在这里登记**——入队时刻没有剧集/归属上下文（那份目标池来自全组预扫
/// [`IngestCtx::prepare`]），槽位仍由 worker 处理时建立。
///
/// 容错与 BUG-246 一致（**登记失败不阻断入队**）：登记只影响「先在」，字节搬运由
/// worker 负责；把一次 DB 故障变成「加入媒体库失败」比不做更糟。
pub async fn register_enqueued_items(
    st: &Arc<AppState>,
    chat_id: i64,
    msg_ids: &[i64],
    // BUG-436 补强：筛选入库时用户打的筛选词，贯穿到 T0 登记与补强。
    title_hint: Option<&str>,
) {
    // ① T0 事实登记：快路径，不为元数据行等待。此刻 `media_message` 行一般还没落
    // （监控同步 / worker 才会补），组级 caption 取不到 ⇒ 传 None，留给 ③ 补。
    for msg_id in msg_ids {
        register_media_item_t0(st, chat_id, *msg_id, false, None, None, title_hint).await;
    }
    // ② 元数据登记（BUG-246 的唯一真源，幂等、缺黄豆几百毫秒到几十秒都可能）。
    ensure_message_rows(st, chat_id, msg_ids).await;
    // BUG-281/571：组级 caption（同一份，与 `IngestCtx::ensure_series` 同源）
    // —— 相册组的 caption 通常只挂在一条消息上，**首行标题与正文都必须分发给组内
    // 每条视频**：组数据是组内每条视频自己的内容数据（用户 2026-10-30 裁定：
    // 虽然数据一样，绝对禁止丢失）。此前这里只取正文（`.and_then(|(_title, body)|
    // body)`），标题当场被解构丢弃 ⇒ N 条里只有 1 条有标题。
    let (group_title, group_desc) = group_caption_parts(st, chat_id, msg_ids).await;
    // ③ 元数据到位后补强既有条目（标题 / kind / 时长 / 组级介绍）。
    for msg_id in msg_ids {
        let photo_rule = matches!(
            st.store.get_message(chat_id, *msg_id).await,
            Ok(Some(m)) if m.media_type.as_deref() == Some("photo")
        );
        register_media_item_t0(
            st,
            chat_id,
            *msg_id,
            photo_rule,
            group_title.as_deref(),
            group_desc.as_deref(),
            title_hint,
        )
        .await;
    }
}

/// BUG-1146：只做元数据补强（原 `register_enqueued_items` 的第 ②③ 步），**不建条目**。
///
/// 条目本身已由入队 handler 在响应前同步 `register_media_item_t0` 建成（T0 不变量）；
/// 这里只 enrich：抓 TG 元数据行 + 组 caption + 按真实 kind/标题补强既有条目。
/// 耗时（可能走 MTProto）故留后台，失败不阻断——条目已在库，补强可重试。
pub async fn enrich_enqueued_items(
    st: &Arc<AppState>,
    chat_id: i64,
    msg_ids: &[i64],
    title_hint: Option<&str>,
) {
    // ② 元数据登记（BUG-246 的唯一真源，幂等、缺黄豆几百毫秒到几十秒都可能）。
    ensure_message_rows(st, chat_id, msg_ids).await;
    let (group_title, group_desc) = group_caption_parts(st, chat_id, msg_ids).await;
    // ③ 元数据到位后补强既有条目（标题 / kind / 时长 / 组级介绍）。
    for msg_id in msg_ids {
        let photo_rule = matches!(
            st.store.get_message(chat_id, *msg_id).await,
            Ok(Some(m)) if m.media_type.as_deref() == Some("photo")
        );
        register_media_item_t0(
            st,
            chat_id,
            *msg_id,
            photo_rule,
            group_title.as_deref(),
            group_desc.as_deref(),
            title_hint,
        )
        .await;
    }
}

/// 逐任务登记上下文（metadata-first ingest 的状态机）。
///
/// 职责：把旧实现「任务末尾一次性 `append_episodes_ranged` + 照片归属」的**最终
/// 库状态**逐消息就地复现（等价性论证）：
///   - 非照片条目：T0 即建剧集槽位。`append_episodes_ranged` 的占用快照/去重/
///     墓碑每次调用都从库中重读，`next` 游标等价演进——**同序**下逐条追加与
///     整批追加产生相同落位，故逐条登记 ≡ 任务末批量登记。
///     实际只有 **video** 能落位（BUG-044 触发器只放 video；file/audio 留作库内内容）。
///   - 混编组照片（BUG-168）：挂到「组内它之前最近的**非照片**条目」所在集，
///     组首照片归首个非照片条目那一集（旧实现同一规则，目标池同为 media_pairs
///     = 非照片条目，不限于 video）。目标由全组消息预扫确定；目标条目登记槽位
///     的瞬间即挂（`add_episode_image` insert-or-ignore，幂等）。
///   - photo-only 组（组内无 video）：照片**不成集**（BUG-044 回归修复，2026-10-15
///     用户裁定「图片与视频混用集是基础逻辑错误」）—— 只完成 T0 登记，留在库内内容位。
pub struct IngestCtx {
    task_id: i64,
    chat_id: i64,
    /// 全组消息号（first_caption / 剧集幂等键用）。
    task_msgs: Vec<i64>,
    task_group: Option<i64>,
    created_at: i64,
    /// 组内非照片消息号（预扫）——混编组照片的归属目标全集。
    slot_msgs: Vec<i64>,
    /// 组内是否含 video（预扫）——区分混编组与 photo-only 组。
    has_video: bool,
    /// BUG-1204：消息号 → 判型（落库 `media_item.kind` 优先，元数据兜底）。
    /// worker 主循环与预扫共用同一份，杜绝「预扫按元数据、登记按落库」的分裂。
    kinds: HashMap<i64, String>,
    /// 已登记槽位的非照片条目：message_id → item_id。
    registered: HashMap<i64, i64>,
    /// 照片挂起表：(目标消息号, photo_msg, photo_item)，目标登记槽位时即挂。
    pending: Vec<(i64, i64, i64)>,
    /// (message_id, item_id) 登记序——标签归档用（与旧 `ingested` 同义同序）。
    ingested: Vec<(i64, i64)>,
    series: Option<i64>,
    /// 刚 create 的剧集：首条挂不上要按旧语义回滚空壳（旧 create+append 的 n==0 分支）。
    series_fresh: bool,
    /// 剧集建立失败/回滚后不再重试（旧实现整批只尝试一次，逐条路径等价为一次）。
    series_blocked: bool,
    /// BUG-281/571：组级 caption 的 (首行标题, 正文)（`prepare` 时取一次，与
    /// `ensure_series` 同源）—— 组内每条视频拿同一份：**标题与正文成对继承**。
    /// 此前只有正文分发、标题被丢弃 ⇒ N 条里只有挂 caption 那条有标题。
    group_title: Option<String>,
    group_desc: Option<String>,
    /// BUG-436 补强：筛选入库时用户显式给的标题，T0 登记与 worker 路径的最高真源。
    title_hint: Option<String>,
    /// BUG-595/596：用户**为剧集起的名字**（入库弹窗里选/新建的那个标题）。
    ///
    /// 只当**标题**用，绝不参与算键 —— 键恒由 caption 推导（`episodic_group_key`）。
    /// 上一版把「键」和「名」绑在一个 `series_key` 上，于是筛选入库一条规则命中三部作品
    /// 就把它们并成了一部（series 959 实证 23 集）。
    series_hint: Option<String>,
    /// BUG-595 复报（2026-11-03）：任务上的**归档轴键** —— 用户在弹窗里「归入已有剧集」
    /// 选中的那部剧的 `source_key`（`seriesId` 经 `series_filing_key` 换来的，入队侧已钉）。
    /// `ensure_series` 优先按它反查命中既有剧集；空/未命中才回退 caption 推导。
    /// 为什么必须有：第二季的 caption 是《…第二季》（甚至来自另一频道），推导键与
    /// 既有剧必不等 ⇒「选了 958 却新建 1017，两条标题一模一样」（任务 246 实证）。
    series_key: Option<String>,
    /// BUG-766：入库**编号方式**（用户显式选择）。
    /// - `Append`：现状 —— caption 集号区间优先，无则 MAX+1 连续；
    /// - `FromStart`：从 1 起按**传入顺序**顺序落位（撞已占集号 ⇒ 并入那一集的主源/次源）；
    /// - `Custom(i64)`：从 N 起同上。乱序/倒置由前端顺序区解决（messageIds 传入序 = 落位序）。
    numbering: IngestNumbering,
    /// BUG-766：目标季号（缺省 1）。分集落位与占用判定都用它。
    season_no: i64,
    /// BUG-766：`from_start`/`custom` 的递增计数（本任务内第几条非照片槽位）。
    slot_seq: i64,
    /// BUG-902-B：每行单独指定的集号覆盖（message_id → episode_no），由 `prepare` 从任务列解析。
    /// 非空时，`append_slot` 对该消息号改落指定集，覆盖顺序递推。
    episode_overrides: HashMap<i64, i64>,
    /// BUG-1051：每行切分子号（message_id → episode_part）。
    episode_parts: HashMap<i64, i64>,
    /// BUG-1051：单视频显式推断的合集终点（message_id → episode_no_end）。
    episode_ends: HashMap<i64, i64>,
    /// BUG-1051：图片目标（episodeIds 命中写集级挂图，否则有 seriesId 写剧级）。
    photo_targets: Option<PhotoTargets>,
}

/// BUG-766：编号方式（`IngestCtx` 内部表示；任务列存字符串）。
#[derive(Clone, Copy, PartialEq)]
pub enum IngestNumbering {
    Append,
    FromStart,
    Custom(i64),
}

impl IngestCtx {
    /// 任务开始时的预扫：确保组内每条消息的 tg_message 行就位（caption 离线可读
    /// ——剧集标题取 `first_caption` 依赖它；未监控频道此前要等下载后才补行，
    /// 登记前移后必须在 T0 之前就位），再按 [`task_kind_plan`] 圈出归属目标池与
    /// has_video。**判型真源是落库 `media_item.kind`**（BUG-1204）：多选入库里
    /// 已入库条目的事实不能被 TG 元数据快照推翻。判型失败的消息不进目标池，
    /// 但已在 `kinds` 中的条目仍由主循环正常登记。
    async fn prepare(st: &Arc<AppState>, task: &CacheTask) -> Self {
    // 元数据登记走唯一真源（BUG-246）：入队时通常已补过行，这里重跑是幂等的
    // 安全网——历史任务、入队时登记失败的消息、以及升级前入队的任务都靠它兜底。
    ensure_message_rows(st, task.chat_id, &task.message_ids).await;
    // BUG-281/571：组级 caption 只取一次、两份都要（与 `ensure_series` 同一来源）——
    // 相册组的 caption 通常只挂一条消息，标题与正文**都分发给组内每条视频**。
    // BUG-378：来源以 `media_message` 的**权威组**为准 —— 任务行 items 只是
    // 当时入队的消息集合（单条任务不含组内有 caption 的那条），按 items 找会漏。
    let (group_title, group_desc) = group_caption_parts(st, task.chat_id, &task.message_ids).await;
    let kinds = task_kind_plan(st, task.chat_id, &task.message_ids).await;
        let mut slot_msgs = Vec::new();
        let mut has_video = false;
        // BUG-554：`prepare` 同样按 `task.message_ids` 正序扫，构造 `slot_msgs` 与
        // 类型判定；组内相对顺序不得倒序（与 worker 主循环的 `preserve_group_order` 同不变量）。
        // BUG-1204：判型取自 `kinds`（落库优先），不再逐条重读 `media_message`。
        for msg_id in &task.message_ids {
            let Some(kind) = kinds.get(msg_id) else {
                continue;
            };
            if kind != "photo" {
                slot_msgs.push(*msg_id);
            }
            has_video |= kind == "video";
        }
        // BUG-1051：还原显式编号计划（landingRows / photoTargets / explicitNumbering）。
        // landingRows 优先于旧 episodeOverrides，二者同时存在时以逐行落位为准。
        let plan: IngestPlan = task
            .ingest_plan
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        let mut plan_overrides: HashMap<i64, i64> = HashMap::new();
        let mut episode_parts: HashMap<i64, i64> = HashMap::new();
        let mut episode_ends: HashMap<i64, i64> = HashMap::new();
        for row in &plan.landing_rows {
            plan_overrides.insert(row.message_id, row.episode_no);
            if row.episode_part != 0 {
                episode_parts.insert(row.message_id, row.episode_part);
            }
            if let Some(end) = row.hint_end {
                if end > row.episode_no {
                    episode_ends.insert(row.message_id, end);
                }
            }
        }
        let photo_targets = plan.photo_targets.clone();
        Self {
            task_id: task.id,
            chat_id: task.chat_id,
            task_msgs: task.message_ids.clone(),
            task_group: task.group_id,
            created_at: task.created_at,
            slot_msgs,
            has_video,
            kinds,
            registered: HashMap::new(),
            pending: Vec::new(),
            ingested: Vec::new(),
            series: None,
            series_fresh: false,
            series_blocked: false,
            group_title,
            group_desc,
            title_hint: task.title_hint.clone(),
            series_hint: task.series_hint.clone(),
            series_key: task.series_key.clone(),
            numbering: match (task.ingest_numbering.as_deref(), task.ingest_start_no) {
                (Some("from_start"), _) => IngestNumbering::FromStart,
                (Some("custom"), Some(n)) if n >= 1 => IngestNumbering::Custom(n),
                _ => IngestNumbering::Append,
            },
            season_no: task.ingest_season.filter(|s| *s >= 1).unwrap_or(1),
            slot_seq: 0,
            // BUG-902-B：解析每行集号覆盖（JSON `{"messageId": epNo}` → message_id → episode_no）。
            // BUG-1051：landingRows 优先；旧 episodeOverrides 仍然兼容。
            episode_overrides: if !plan_overrides.is_empty() {
                plan_overrides
            } else {
                task.ingest_episode_overrides
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<std::collections::HashMap<String, i64>>(s).ok())
                    .map(|m| {
                        m.into_iter()
                            .filter_map(|(k, v)| k.parse::<i64>().ok().map(|k| (k, v)))
                            .collect()
                    })
                    .unwrap_or_default()
            },
            episode_parts,
            episode_ends,
            photo_targets,
        }
    }

    /// T0 事实登记：`media_item` 行（`file_path=NULL` 待回填），返回 (item_id, 库中 kind)。
    ///
    /// 逻辑本体在上方的 [`register_media_item_t0`] —— 它是登记的唯一真源，入队时刻
    /// （BUG-248）与本 worker 路径共用同一份实现，语义不变：**含 `item_id_by_ref`
    /// 复用、失败只记日志、返回 `(item_id, 库中 kind)`**。这里的 `&self` 只提供
    /// `chat_id`（剧集上下文在 `register_slot`，与条目登记无关）与 `group_desc`
    /// （BUG-281：组级 caption 正文，`prepare` 时取一次）。
    async fn register_item(
        &self,
        st: &Arc<AppState>,
        msg_id: i64,
        photo_rule: bool,
    ) -> Option<(i64, String)> {
        register_media_item_t0(
            st,
            self.chat_id,
            msg_id,
            photo_rule,
            self.group_title.as_deref(),
            self.group_desc.as_deref(),
            self.title_hint.as_deref(),
        )
        .await
    }

    /// T0 槽位登记：**只有视频编入剧集**；混编组照片挂目标集图片位；
    /// photo-only 组照片不成集（BUG-044 回归修复）。每次登记都幂等
    /// （`append_episodes_ranged` 跳过已收录条目、墓碑照拦；挂图 insert-or-ignore）。
    async fn register_slot(&mut self, st: &Arc<AppState>, msg_id: i64, item_id: i64, kind: &str) {
        self.ingested.push((msg_id, item_id));
        if kind == "photo" {
            self.register_photo_slot(st, msg_id, item_id).await;
            return;
        }
        // BUG-044 回归修复（2026-10-15 用户裁定）：分集只能是视频。第 4 轮曾把
        // 分集放宽到 `video | photo`（「剧集是通用归档容器」），结果是图片与视频
        // 混用「集」—— 实测生产库 50 条真实照片分集、31 个纯图剧集。file/audio
        // 同样不成集（触发器只放 video），它们作为库内内容条目可检索。
        if kind != "video" {
            return;
        }
        // 非照片：一槽一位（混编/纯视频组同规则，旧 media_pairs 同义）。
        let range = self.caption_range(st, msg_id).await;
        self.append_slot(st, msg_id, item_id, range).await;
        // 目标就是我：挂起照片此刻落位（旧实现在任务末尾按消息序统一挂，
        // 每集内 `add_episode_image` 的 sort_no 演进与此一致）。
        let due: Vec<(i64, i64)> = self
            .pending
            .iter()
            .filter(|(vm, _, _)| *vm == msg_id)
            .map(|(_, pm, pi)| (*pm, *pi))
            .collect();
        if !due.is_empty() {
            if let Some(sid) = self.series {
                for (pm, pi) in due {
                    self.attach_photo(st, sid, item_id, pm, pi).await;
                }
            }
            self.pending.retain(|(vm, _, _)| *vm != msg_id);
        }
        self.registered.insert(msg_id, item_id);
    }

    /// 混编组照片归属（BUG-168 语义，与旧实现逐字节同规则）：
    /// 组内消息序中它之前最近的**非照片**条目所在集；之前没有 → 组首照片，
    /// 归首个非照片条目那一集（旧实现的 max-then-min 回退）。目标已登记就当场挂，
    /// 否则入挂起表等目标登记（处理顺序即消息顺序，逐条处理时归属都能就地判定）。
    ///
    /// **photo-only 组不成集**（BUG-044 回归修复，2026-10-15）：组内无视频时照片
    /// 只完成 T0 登记（`media_item` 行，标题/介绍/标签照常），不占集号 ——
    /// 「图片与视频混用集」正是第 4 轮「照片各自成集」的直接后果。
    async fn register_photo_slot(&mut self, st: &Arc<AppState>, msg_id: i64, item_id: i64) {
        // BUG-1064：photoTargets 退役。图片只归属同组宿主视频，不再走独立剧 / 集目标；
        // 旧任务里残留的 photoTargets 只保留反序列化兼容，不参与挂载决策。
        if self.photo_targets.is_some() {
            st.push_log(&format!(
                "cache task {}: legacy photoTargets ignored; photo {msg_id} follows host video",
                self.task_id
            ));
        }
        if !self.has_video {
            st.push_log(&format!(
                "cache task {}: photo {msg_id} has no target episode/series; kept in library only",
                self.task_id
            ));
            return;
        }
        let target = self
            .slot_msgs
            .iter()
            .copied()
            .filter(|m| *m < msg_id)
            .max()
            .or_else(|| self.slot_msgs.iter().copied().min());
        let Some(target_msg) = target else {
            // 组内没有任何非照片条目：不可能走到（has_video ⇒ slot_msgs 非空）。
            // 防御性兜底同样**不成集**（BUG-044）：照片留在库内内容位，不占集号。
            return;
        };
        match self.registered.get(&target_msg) {
            Some(&target_item) => {
                if let Some(sid) = self.series {
                    self.attach_photo(st, sid, target_item, msg_id, item_id)
                        .await;
                }
            }
            None => self.pending.push((target_msg, msg_id, item_id)),
        }
    }

    async fn attach_photo(
        &self,
        st: &Arc<AppState>,
        sid: i64,
        target_item: i64,
        photo_msg: i64,
        photo_item: i64,
    ) {
        match st.store.episode_id_of_item(sid, target_item).await {
            Ok(Some(eid)) => {
                if let Err(e) = st.store.add_episode_image(eid, photo_item).await {
                    st.push_log(&format!("attach photo {photo_msg} to episode {eid}: {e}"));
                }
            }
            Ok(None) => {}
            Err(e) => st.push_log(&format!("find episode for item {target_item}: {e}")),
        }
    }

    /// caption 集号区间（BUG-039）：解析不出交给顺序编号。旧 `ranged_items`
    /// 的单条版——同一条 `parse_episode_range`，区间与已占槽位冲突时由
    /// `append_episodes_ranged` 自动回退，不会覆盖既有编排。
    async fn caption_range(&self, st: &Arc<AppState>, msg_id: i64) -> Option<(i64, i64)> {
        match st.store.get_message(self.chat_id, msg_id).await {
            Ok(Some(m)) => m
                .caption
                .as_deref()
                .and_then(crate::media::parse_episode_range)
                // BUG-867：caption 无集号时回退 file_name —— 前端顺序区的集号提示取
                // `caption || filePath`（`parseEpisodeHint`），后端只看 caption 会与 UI
                // 相悖（文件名带 EP05 时 UI 显示 EP5、落位却走尾部追加）。
                .or_else(|| {
                    m.file_name
                        .as_deref()
                        .and_then(crate::media::parse_episode_range)
                })
                // BUG-205：单集优先。caption 解析出的「合集终点」一律丢弃，只保留起点作为单集集号；
                // 「合集（多集）」只能由用户在编辑面板里手动设置，自动入库绝不生成范围。
                .map(|(s, _e)| (s, s)),
            _ => None,
        }
    }

    /// 单条槽位追加。
    ///
    /// - `Append`（现状/缺省）：自动路径内核 `append_episodes_ranged`，season=1 与旧实现相同；
    ///   caption 集号区间（BUG-039）优先。
    /// - `FromStart` / `Custom`（BUG-766，用户显式编号）：**传入顺序 = 集号顺序**——
    ///   本任务第 i 条非照片槽位 → 集号 `start + i - 1`；该集号**已有主条目** ⇒
    ///   按当前逻辑**并入那一集**（挂备用源，BUG-039/292/297：主条目唯一，其余降级
    ///   为备用源）——不新开一集、不报错、不动已有内容（用户原话「不存在覆盖…
    ///   并入主或者次源」）。caption 集号在此模式下**忽略**（用户显式编排优先）。
    async fn append_slot(
        &mut self,
        st: &Arc<AppState>,
        msg_id: i64,
        item_id: i64,
        range: Option<(i64, i64)>,
    ) {
        let Some(sid) = self.ensure_series(st).await else {
            return;
        };
        let fresh = self.series_fresh;
        // BUG-902-B：每行单独指定的集号覆盖优先于顺序递推。
        let override_no = self.episode_overrides.get(&msg_id).copied();
        // BUG-1051：切分子号（0 = 未切分，沿用旧四参路径）。
        let part = self.episode_parts.get(&msg_id).copied().unwrap_or(0);
        // BUG-1051：单视频「13-14」显式推断的合集终点（切分行为 None）。
        let end = self.episode_ends.get(&msg_id).copied();
        // BUG-766：显式编号路径 —— 顺序落位 + 撞号并入。
        // BUG-902-B：带每行覆盖时也走此路径（override 优先于顺序递推）。
        if self.numbering != IngestNumbering::Append || override_no.is_some() {
            self.slot_seq += 1;
            let no = match (override_no, self.numbering) {
                (Some(o), _) => o,
                (None, IngestNumbering::FromStart) => self.slot_seq,
                (None, IngestNumbering::Custom(start)) => start + self.slot_seq - 1,
                (None, IngestNumbering::Append) => unreachable!("guarded above"),
            };
            let season = self.season_no;
            let found = if part != 0 {
                st.store.episode_id_of_no_part(sid, season, no, part).await
            } else {
                st.store.episode_id_of_no(sid, season, no).await
            };
            match found {
                Ok(Some(ep_id)) => {
                    // 槽位已有主条目 ⇒ 并入（备用源）。幂等：已是备用源则不动。
                    match st.store.attach_episode_source(ep_id, item_id).await {
                        Ok(_) => {
                            // BUG-1350：并入即写路径，收尾按 verdict/height 重算一次；
                            // 显式锁主由底层短路，日志如实报出是否切主。
                            let picked = st
                                .store
                                .auto_pick_primary(ep_id)
                                .await
                                .unwrap_or(false);
                            st.push_log(&format!(
                                "cache task {}: item {item_id} merged into S{season}E{no} (episode {ep_id}, primaryPicked={picked})",
                                self.task_id
                            ));
                            self.series_fresh = false;
                        }
                        Err(e) => {
                            st.push_log(&format!(
                                "cache task {}: merge into S{season}E{no}: {e}",
                                self.task_id
                            ));
                        }
                    }
                }
                Ok(None) => {
                    let add_res = if part != 0 || end.is_some() {
                        st.store
                            .add_episode_with_part_ranged(sid, item_id, season, no, part, end)
                            .await
                    } else {
                        st.store
                            .add_episode_ranged(sid, item_id, season, no, None)
                            .await
                    };
                    match add_res {
                        Ok(_) => {
                            if fresh {
                                st.push_log(&format!(
                                    "cache task {}: series {sid} S{season}E{no}P{part} registered (numbering)",
                                    self.task_id
                                ));
                            }
                            self.series_fresh = false;
                        }
                        Err(e) => {
                            st.push_log(&format!(
                                "cache task {}: add episode S{season}E{no}P{part}: {e}",
                                self.task_id
                            ));
                            if fresh {
                                self.rollback_series(st, sid, &e.to_string()).await;
                            }
                        }
                    }
                }
                Err(e) => {
                    st.push_log(&format!(
                        "cache task {}: find episode S{season}E{no}: {e}",
                        self.task_id
                    ));
                }
            }
            return;
        }
        match st
            .store
            .append_episodes_ranged(sid, self.season_no, &[(item_id, range)])
            .await
        {
            Ok(0) if fresh => {
                // BUG-957（用户 2026-11-13「视频拆分后视频不见了」实证链 C）：
                // `Ok(0)` 有两种完全不同的含义，旧实现一律当「归档失败」处理——
                // 任务 155（东京牛头人 EP1-10 重试）的第一个条目 EP1 已被既有剧集
                // 认领（`claimed_item_ids`）⇒ Ok(0) ⇒ 回滚刚建的空壳剧 + **封锁重建**，
                // `series_blocked` 让本任务**后续 9 条全新视频永不落位**（字节在盘、
                // 剧集视图失明）。区分两种含义：
                // - 条目已被任一剧集认领 / 已被本剧墓碑 ⇒ 合法跳过：不回滚、不封锁，
                //   保持 fresh 让后续条目继续落位（整批全跳过时由 finish() 收尾回滚）；
                // - 其余（真写失败 / 被拒绝）⇒ 维持既有回滚语义。
                let claimed = st
                    .store
                    .claimed_item_ids(std::slice::from_ref(&item_id))
                    .await
                    .unwrap_or_default();
                let removed = st.store.removed_item_ids(sid).await.unwrap_or_default();
                if claimed.contains(&item_id) || removed.contains(&item_id) {
                    st.push_log(&format!(
                        "cache task {}: item {item_id} already claimed/tombstoned; keep fresh series {sid} open for remaining items (BUG-957)",
                        self.task_id
                    ));
                    // series_fresh 保持 true：后续条目继续落位。
                } else {
                    self.rollback_series(st, sid, "0 episodes attached").await;
                }
            }
            // Ok(0) 非新建 = 已在季内（重复登记/墓碑），幂等，与旧批量去重同义。
            Ok(_) => {
                if fresh {
                    st.push_log(&format!(
                        "cache task {}: series {sid} registered (metadata-first)",
                        self.task_id
                    ));
                }
                self.series_fresh = false;
            }
            Err(e) => {
                st.push_log(&format!("cache task {}: append episodes: {e}", self.task_id));
                if fresh {
                    self.rollback_series(st, sid, &e.to_string()).await;
                }
            }
        }
    }

    /// 幂等建立/复用任务剧集：标题（caption → 规范化，BUG-152）、幂等键
    ///（相册 group_id 优先）、kind=series 全部与旧实现同源。
    async fn ensure_series(&mut self, st: &Arc<AppState>) -> Option<i64> {
        if let Some(sid) = self.series {
            return Some(sid);
        }
        if self.series_blocked {
            return None;
        }
        // BUG-1374：用户显式选中的手动创建剧集（无 source_key）按 id 钉在
        // `series_key = series-id:<id>`。存在即直接使用（不改标题、不参与 caption
        // 推导/同名去重）；已删/非法则阻断，绝不回退 caption 另建一部同名剧。
        if let Some(filing) = self
            .series_key
            .as_deref()
            .map(str::trim)
            .filter(|s| s.starts_with(PINNED_SERIES_ID_PREFIX))
        {
            let Some(sid) = parse_pinned_series_key(filing) else {
                st.push_log(&format!(
                    "cache task {}: invalid pinned series key {filing:?}; refuse to create a replacement (BUG-1374)",
                    self.task_id
                ));
                self.series_blocked = true;
                return None;
            };
            return match st.store.series_filing_key(sid).await {
                Ok(Some(_)) => {
                    self.series = Some(sid);
                    self.series_fresh = false;
                    Some(sid)
                }
                Ok(None) => {
                    st.push_log(&format!(
                        "cache task {}: pinned series {sid} no longer exists; refuse to create a replacement (BUG-1374)",
                        self.task_id
                    ));
                    self.series_blocked = true;
                    None
                }
                Err(e) => {
                    st.push_log(&format!(
                        "cache task {}: pinned series {sid} lookup failed: {e} (BUG-1374)",
                        self.task_id
                    ));
                    self.series_blocked = true;
                    None
                }
            };
        }
        // BUG-595 复报（2026-11-03）：任务钉了**归档轴键**（用户「归入已有剧集」选中）
        // ⇒ 优先按它反查，命中即用那一部 —— 标题、归属都以既有剧为准，不再碰（BUG-152）。
        // 之前只入队侧钉键、worker 从不读：第二季 caption 是《…第二季》（键必不同，
        // 且常来自另一频道）⇒ 推导键反查 miss ⇒ 静默新建同标题剧（任务 246 带 958 的键
        // 却新建 1017，两条标题逐字节相同）。未命中（剧集可能已被删）才回退下方 caption 推导。
        if let Some(filing) = self
            .series_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            match st.store.find_series_by_source_key(filing).await {
                Ok(Some(sid)) => {
                    self.series = Some(sid);
                    self.series_fresh = false;
                    return Some(sid);
                }
                Ok(None) => {
                    // BUG-475 同判据：归档键指向的剧被用户显式删过 ⇒ 绝不借 caption 推导
                    // 另建一部（那等于换了身份把刚删的剧建回来）。
                    if st
                        .store
                        .is_series_removed(filing)
                        .await
                        .unwrap_or(false)
                    {
                        st.push_log(&format!(
                            "cache task {}: filing series {filing} was explicitly removed by \
                             user; skip auto-rebuild (BUG-475)",
                            self.task_id
                        ));
                        self.series_blocked = true;
                        return None;
                    }
                    st.push_log(&format!(
                        "cache task {}: filing key {filing} matches no series; \
                         fall back to caption-derived key (BUG-595)",
                        self.task_id
                    ));
                }
                Err(e) => {
                    st.push_log(&format!(
                        "cache task {}: find series by filing key: {e} (BUG-595)",
                        self.task_id
                    ));
                }
            }
        }
        // 剧集标题与介绍来自**组内 caption**：首行标题、其余介绍（split_caption）。
        // BUG-378：来源以 `media_message` 的**权威组**为准 —— 任务行 items 只是
        // 当时入队的消息集合（单条任务不含组内有 caption 的那条），按 items 找
        // 会漏；漏了 name 就空，键退化成 `tg:group:{…}`，与整组任务的
        // `tg:named:{剧名}` 裂成两部（生产：《时停手表》266/486，EP3 丢失）。
        // 与BUG-571 同一份组级 caption：取一次、标题与正文都拿，和条目标题同源。
        let (title, desc) = group_caption_parts(st, self.chat_id, &self.task_msgs).await;
        // BUG-152：剧集名由 caption 的**规范化剧集名**（去集号）决定；无 caption
        //（或首行为空）才回退「频道名 · 日期」；剥完为空同样回退（空标题不可辨识）。
        let norm = title.as_deref().map(normalized_series_name).unwrap_or_default();
        // BUG-595/596：用户在入库弹窗里起的名字优先当**标题**，但它**不参与算键**
        // （下面 `episodic_group_key` 仍用 caption 的 `norm`）。这条分离是本档的核心：
        // 键是身份（改名不动它），名是展示（可随时改）。
        let hint = self
            .series_hint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let title = match hint {
            Some(h) => h.to_string(),
            None if norm.trim().is_empty() => {
                let base = channel_title(st, self.chat_id)
                    .await
                    .unwrap_or_else(|| format!("TG {}", self.chat_id));
                format!("{base} · {}", ymd_str(self.created_at as u64))
            }
            None => norm.clone(),
        };
        // D22-A①（BUG-292）：幂等键统一为**规范化剧名**，相册 `group_id` 只作退化兜底。
        // 旧实现按 `task.group_id` 有无二选一 —— 同一部剧分批缓存两次入库键不等，
        // 于是裂成两部（实测生产库 3→5 对）。
        // BUG-378：退化兜底的 group 分量同样以 `media_message` 权威组为先 ——
        // 任务行 `task_group` 是入队快照，可能与消息事实不一致（实测 108≠109）。
        let anchor = self.task_msgs.first().copied().unwrap_or(0);
        let authoritative_group = if anchor != 0 {
            st.store
                .tg_group_facts(self.chat_id, anchor)
                .await
                .ok()
                .and_then(|(group, _cap)| group)
        } else {
            None
        };
        let key = episodic_group_key(
            self.chat_id,
            &norm,
            authoritative_group.or(self.task_group),
            self.task_msgs.first().copied().unwrap_or(0),
        );
        match st.store.find_series_by_source_key(&key).await {
            Ok(Some(sid)) => {
                // BUG-152：追加批次**不静默覆盖**已有标题；留痕便于诊断候选与现状差异。
                if let Ok(Some(cur)) = st.store.get_series(sid).await {
                    // BUG-283（增量回填）：只有当**现有标题仍是占位形态**且本次能算出真名时
                    // 才回填 —— 真实剧名（含用户手改）不是占位形态，天然不被覆盖。
                    if crate::media::is_placeholder_series_title(&cur.series.title)
                        && !norm.trim().is_empty()
                        && !crate::media::is_placeholder_series_title(&norm)
                    {
                        let patch = crate::media::SeriesPatch {
                            title: Some(norm.clone()),
                            ..Default::default()
                        };
                        match st.store.update_series(sid, &patch).await {
                            Ok(true) => st.push_log(&format!(
                                "cache task {}: series {sid} title recomputed from placeholder to {norm:?} (BUG-283)",
                                self.task_id
                            )),
                            Ok(false) => {}
                            Err(e) => st.push_log(&format!(
                                "cache task {}: series {sid} placeholder title repair failed: {e}",
                                self.task_id
                            )),
                        }
                    } else if cur.series.title != title {
                        tracing::debug!(
                            "BUG-152 series {sid} title kept as {:?}; batch candidate {:?} ignored \
                             (source_key={key})",
                            cur.series.title,
                            title
                        );
                    }
                }
                self.series = Some(sid);
                self.series_fresh = false;
                Some(sid)
            }
            Ok(None) => {
                // BUG-475：用户显式删过这部剧（按 source_key 封禁）⇒ 绝不重建。
                // 否则 monitor 重启（立即 tick）重跑缓存任务会把刚删的剧集重新建回来
                //（「删了又回来，像病毒」）。底层 media_item 保留未归档态，用户想恢复
                // 可手动重新归档。
                if st
                    .store
                    .is_series_removed(&key)
                    .await
                    .unwrap_or(false)
                {
                    st.push_log(&format!(
                        "cache task {}: series {key} was explicitly removed by user; \
                         skip auto-rebuild (BUG-475)",
                        self.task_id
                    ));
                    self.series_blocked = true;
                    return None;
                }
                // BUG-1121（2026-11-20）：同一内容被多个频道各自入库时，`key` 含 chat_id
                // ⇒ 每频道各建一条同名剧实体（实测"沉默的羔羊" X4）。按规范化剧名反查
                // 已有自动剧并复用，阻止再建第 N 条；手工剧（source_key NULL）与显式归档键
                // 分支（上方 filing）都不受影响，"允许同名不同内容"由用户手工剧承载。
                // 查重键用 `norm`（去集号、身份语义），不用展示 title。
                let norm_key = if norm.trim().is_empty() { title.trim() } else { norm.trim() };
                if !norm_key.is_empty() {
                    match st.store.find_series_by_canonical_title(norm_key).await {
                        Ok(Some(existing)) => {
                            // BUG-475：命中剧若被用户显式删过，不得借查重复活。
                            if let Ok(Some(Some(filing))) = st.store.series_filing_key(existing).await {
                                if st.store.is_series_removed(&filing).await.unwrap_or(false) {
                                    st.push_log(&format!(
                                        "cache task {}: canonical-title match {existing} ({norm_key}) \
                                         was explicitly removed; skip auto-rebuild (BUG-1121/BUG-475)",
                                        self.task_id
                                    ));
                                    self.series_blocked = true;
                                    return None;
                                }
                            }
                            st.push_log(&format!(
                                "cache task {}: cross-channel dedup reused series {existing} \
                                 for canonical title {norm_key:?} (BUG-1121)",
                                self.task_id
                            ));
                            self.series = Some(existing);
                            self.series_fresh = false;
                            return Some(existing);
                        }
                        Ok(None) => {}
                        Err(e) => st.push_log(&format!(
                            "cache task {}: canonical-title dedup lookup failed: {e} (BUG-1121)",
                            self.task_id
                        )),
                    }
                }
                // kind 恒为 `series`：剧集是任意内容的编排容器（含图片浏览位）。
                match st
                    .store
                    .create_series(&title, desc.as_deref(), "series", None, Some(&key))
                    .await
                {
                    Ok(sid) => {
                        self.series = Some(sid);
                        self.series_fresh = true;
                        Some(sid)
                    }
                    Err(e) => {
                        st.push_log(&format!("cache task {}: create series: {e}", self.task_id));
                        self.series_blocked = true;
                        None
                    }
                }
            }
            Err(e) => {
                st.push_log(&format!("cache task {}: find series: {e}", self.task_id));
                self.series_blocked = true;
                None
            }
        }
    }

    /// 回滚刚建的空壳剧集：**低层** `delete_series`（不碰墓碑，BUG-126）——
    /// 删的是刚重建出来的空壳，用户的「已摘除」记录必须留下（旧实现同款注释）。
    async fn rollback_series(&mut self, st: &Arc<AppState>, sid: i64, why: &str) {
        st.push_log(&format!(
            "cache task {}: series {sid} rolled back ({why})",
            self.task_id
        ));
        if let Err(e) = st.store.delete_series(sid).await {
            st.push_log(&format!(
                "cache task {}: rollback series {sid} failed: {e}",
                self.task_id
            ));
        }
        self.series = None;
        self.series_fresh = false;
        self.series_blocked = true;
    }

    /// 任务收尾：残留挂起照片如实留痕。只有目标条目 T0 登记失败才会走到这里
    ///（正常路径目标先于照片登记并即时落位）；重试任务的登记幂等会补齐归属。
    ///
    /// BUG-957：整批条目都被「已认领/墓碑」跳过时，fresh 剧集一条都没挂上——
    /// 留空壳正是回滚要防的形态；收尾在这里补一次既有语义的回滚
    /// （append_slot 的跳过分支刻意不回滚，就是为了不影响后续条目落位）。
    async fn finish(&mut self, st: &Arc<AppState>) {
        // BUG-957：整批条目都被「已认领/墓碑」跳过 ⇒ fresh 剧集一条都没挂上，
        // 收尾在这里补既有语义的回滚（append_slot 的跳过分支刻意不回滚，
        // 就是为了不影响后续条目落位）。
        if self.series_fresh {
            if let Some(sid) = self.series {
                self.rollback_series(st, sid, "0 episodes attached (all items claimed/skipped)")
                    .await;
            }
        }
        for (vm, pm, _) in &self.pending {
            st.push_log(&format!(
                "cache task {}: photo {pm} pending on unregistered target {vm} (retry will re-attach)",
                self.task_id
            ));
        }
    }
}

/// 跑单个任务直到终态（done / failed / cancelled）。
/// 单次自动归档的标签数上限（防个别刷屏消息带来成百上千标签）。
const MAX_AUTO_TAGS: usize = 20;

/// 条目级失败的**任务级汇总**（BUG-257 方向 3）。
///
/// `cache_task.error` 是任务级字段，而失败是条目级事件。汇总必须能直接回答用户的
/// 问题「**哪几条**失败了」：`N/M item(s) failed: chat:msg 短原因; …`。
///
/// 两个封顶是刻意的：
/// - **每条原因截 80 字符**——足够辨认「no bytes for 90s」「media not found」这类信号，
///   又不至于把 20 条失败撑成几千字节（error 列要进任务 JSON，随 1s 轮询下发）；
/// - **至多列 10 条**，其余以计数交代——完整逐条原因在 RingLog（`push_log`），那里
///   才是日志的家；error 列是给前端一行展示的，不是日志的替身。
///
/// 前缀 `N/M item(s) failed:` 同时是**前端识别标记**：`CacheManagerDialog` 见到它
/// 就原样展示（它本身就是答案），否则才走 `describeTgFailure` 的折叠——别改这个
/// 前缀的形状，改了前端就退回「通用文案吃掉具体诊断」的老毛病（BUG-257 点 3）。
fn summarize_item_failures(chat_id: i64, total: i64, failures: &[(i64, String)]) -> String {
    const MAX_LISTED: usize = 10;
    const MAX_REASON_CHARS: usize = 80;
    let mut parts: Vec<String> = failures
        .iter()
        .take(MAX_LISTED)
        .map(|(msg, reason)| {
            let mut r = reason.trim().to_string();
            if r.chars().count() > MAX_REASON_CHARS {
                r = r.chars().take(MAX_REASON_CHARS).collect::<String>() + "…";
            }
            format!("{chat_id}:{msg} {r}")
        })
        .collect();
    if failures.len() > MAX_LISTED {
        parts.push(format!("… and {} more (see /api/tg/logs)", failures.len() - MAX_LISTED));
    }
    format!(
        "{}/{} item(s) failed: {}",
        failures.len(),
        total,
        parts.join("; ")
    )
}

pub async fn run_one_cache_task(st: &Arc<AppState>, task_id: i64) {
    let Ok(Some(task)) = st.store.get_cache_task(task_id).await else {
        return;
    };
    let _ = st.store.mark_cache_task_running(task_id).await;
    st.refresh_cache_tasks().await;
    st.push_log(format!(
        "cache task {task_id}: start {} item(s) chat={}",
        task.total, task.chat_id
    ));
    let dir = effective_download_dir(st).await;
    let mut done: i64 = 0;

    // ── byte-ownership P1（设计 I1「事实先登记」）─────────────────────────────
    // 登记从「任务终态一次性 append_episodes_ranged」前移到「逐消息取字节之前」：
    // 任务开始处理某条消息时，先建立 media_item 行（file_path=NULL 待回填）与
    // 剧集槽位（T0，瞬间），再取字节；落盘成功后用 `backfill_item_bytes` 专用
    // 语句回填（不走 COALESCE upsert——MEDIA-DESIGN C3：那会粘住旧路径）。
    // 下载失败 → 条目保留缺字节、任务 failed，登记不撤销（重试只重做字节）。
    // 这正是「缓存→不见了→完成→出现」闪烁的根治：条目自 T0 起持续可见。
    let mut ing = IngestCtx::prepare(st, &task).await;
    // BUG-257（裁定 2026-10-10，方向 3）：条目级失败**不终止任务**。用户原话：
    // 「单条失败……不应该影响其他的」。因此逐条记录失败、继续跑完剩余条目，
    // 循环结束再按「是否有失败」落一次终态（见循环后的 summarize）。
    let mut failures: Vec<(i64, String)> = Vec::new();
    // BUG-257：条目之间的取消判据从「读 DB」改为「认令牌」。两者都在，但令牌是
    // **可达在途 IO** 的那个（见下方 `select!`），必须让两处读**同一个**判据 ——
    // 否则会出现「在途被取消了、下一条目却又按 DB 判成活跃」的自相矛盾。
    let cancel = st.cache_cancel(task_id);
    // BUG-554：组内相对顺序必须 = `task.message_ids` 顺序（即来源 / 时间升序）。
    // 这里**严格按 message_ids 正序消费**，不得 reverse / 倒序；分集编号（slot_seq）
    // 与「下一集」推进方向都依赖这一不变量。`preserve_group_order` 即本不变量。
    for msg_id in task.message_ids.iter().copied() {
        if cancel.is_set() || !st.store.is_cache_task_active(task_id).await.unwrap_or(false) {
            st.push_log(format!(
                "cache task {task_id}: cancelled at {done}/{}",
                task.total
            ));
            // 事实不回滚：已登记条目保留；未落位的挂起照片留给下次任务补齐。
            ing.finish(st).await;
            st.clear_cache_cancel(task_id);
            return;
        }
        let _ = st
            .store
            .update_cache_task_progress(task_id, done, Some(msg_id))
            .await;
        st.refresh_cache_tasks().await;
        // caption 单独取（P2 归仓文件命名 titleSlug 用）；预扫已保证行就位，
        // 缺行才 RPC 兜底。判型不再在这里重读 media_type（BUG-1204）：
        // 与预扫共用 `ing.kinds`，避免「预扫按元数据、登记按落库」的分裂。
        let tg_caption = match st.store.get_message(task.chat_id, msg_id).await {
            Ok(Some(m)) => m.caption,
            _ => st
                .client
                .message_meta(task.chat_id, msg_id)
                .await
                .ok()
                .flatten()
                .and_then(|m| m.caption),
        };
        let photo_rule = ing.kinds.get(&msg_id).map(String::as_str) == Some("photo");

        if let Some(path) = cached_path(st, task.chat_id, msg_id).await {
            // 已缓存：字节在盘上。条目可能已入库，仍要进剧集（避免整组里缺这几集）；
            // 查不到 ref = 已落盘但从未入库（历史缓存/换库后丢失）——T0 登记在此补上。
            let registered = ing.register_item(st, msg_id, false).await;
            // BUG-706：缓存已存在的条目也要落 file_uid，供后续判重 / 离线重跑。
            let fu = st.client.message_file_uid(task.chat_id, msg_id).await.ok().flatten();
            if let Some((item, _)) = &registered {
                let _ = st.store.set_item_file_uid(*item, fu.as_deref()).await;
            }
            if let Some((item, kind)) = &registered {
                ing.register_slot(st, msg_id, *item, kind).await;
            }
            if let Some((item, _)) = &registered {
                let ext = path_ext(&path);
                let _ = st
                    .store
                    .backfill_item_bytes(*item, &path, crate::media::classify_ext(&ext))
                    .await;
            }
            done += 1;
            let _ = st.store.update_cache_task_progress(task_id, done, None).await;
            st.refresh_cache_tasks().await;
            continue;
        }
        // BUG-352：**图片与视频同等下载**。此前这里有一条「BUG-049 图片不缓存」的
        // 短路：photo 只做 T0 登记、跳到 `continue`，字节永不落盘（日志
        // `registered to library (no cache by rule)`）。那条规则在入口上无任何可选
        // 表达——筛选面板勾选的是**整组**（组内图片与视频同样被勾上、同样计入
        // messageIds），界面承诺「选中的 = 要下载的」（BUG-327），引擎却静默跳过其中
        // 一类，且用户没有任何入口能说「我要/不要图片」。
        // 图片是内容不是浏览点（媒体库唯一内容仓、本地文件夹可读）：字节照下，
        // T0 登记照做，`photo_rule` 只保留它原本的另一半职责——无标题时的
        // 「TG 图片 #<msg>」兜底标题。图片仍**不成剧集**（BUG-044，未动）。
        let registered = ing.register_item(st, msg_id, photo_rule).await;
        if let Some((item, kind)) = &registered {
            ing.register_slot(st, msg_id, *item, kind).await;
        }
        // BUG-257：取消**可达在途条目**。此前这里只有一个 `.await`，取消只在下一条目
        // 之前生效 ⇒ 用户按了取消，正在下这一条仍要等满 90s 空闲看门狗才停
        //（判据 1）。现在把整个下载 future 与取消令牌竞速：取消置位 ⇒ 本 await 立即
        // 返回，`.part` 随 future drop 清理（`PartFile` 的 Drop 语义），队列前进。
        //
        // `biased` 且取消分支排第一：取消与下载完成同时就绪时**优先判取消**——
        // 都已经到终态了，再把这一条计成 done 只会让用户看到「取消了却还在涨进度」。
        // BUG-706：下载前按 TG 文件唯一 id 判重。同一份文件被转发 / 重复入库（如频道 → 收藏）
        // 在引擎看来是两条无关消息 ⇒ 此前每条都重新拉字节（实测同一张图被完整下载 18 遍）。
        // 这里查「同 file_uid 且字节已归仓」的既有条目：命中则跳过网络拉取，直接复用其 blob
        // （只加引用计数），任务记为「已复用」；命中但字节已失（file_path 为空）不生效，仍下载。
        let file_uid = st.client.message_file_uid(task.chat_id, msg_id).await.ok().flatten();
        if let Some(item) = registered.as_ref().map(|t| t.0) {
            // BUG-706：把 file_uid 落到新条目（无论是否复用），供后续判重与离线重跑。
            let _ = st.store.set_item_file_uid(item, file_uid.as_deref()).await;
        }
        if let Some(uid) = &file_uid {
            if let Ok(Some((existing_item, existing_path, existing_hash, existing_size))) =
                st.store.find_item_by_file_uid_with_bytes(uid).await
            {
                // 命中且确有内容指纹：新条目直接指向已存在的 blob（refcount 只增），省一次网络拉取。
                if let (Some(item), Some(h)) = (
                    registered.as_ref().map(|t| t.0),
                    existing_hash.filter(|s| !s.is_empty()),
                ) {
                    let _ = st
                        .store
                        .backfill_item_bytes_with_blob(
                            item,
                            &existing_path,
                            None,
                            &h,
                            existing_size.unwrap_or(0),
                        )
                        .await;
                    let _ = st
                        .store
                        .mark_downloaded(task.chat_id, msg_id, Some(&existing_path))
                        .await;
                }
                st.push_log(&format!(
                    "cache task {task_id}: msg {msg_id} reused existing blob (file_uid={uid}, existing_item={existing_item})"
                ));
                done += 1;
                let _ = st
                    .store
                    .update_cache_task_progress(task_id, done, None)
                    .await;
                st.refresh_cache_tasks().await;
                // BUG-706：跳过本次网络拉取（已达「不重复下载」目标）。
                continue;
            }
        }
        let cancel = st.cache_cancel(task_id);
        let download = cache_one_bytes(st, Some(task_id), task.chat_id, msg_id, &dir);
        tokio::pin!(download);
        let outcome = tokio::select! {
            biased;
            _ = cancel.wait() => {
                st.push_log(format!(
                    "cache task {task_id}: cancelled during item {msg_id} at {done}/{} \
                     (in-flight transfer aborted)",
                    task.total
                ));
                // 事实不回滚：已登记条目保留（含缺字节的当前条目）。
                // **不调 finish_cache_task**：`cancel_cache_task` 已置 `cancelled`，
                // 再写一次终态只会把「用户取消」说成别的状态。
                ing.finish(st).await;
                st.clear_cache_cancel(task_id);
                return;
            }
            res = &mut download => res,
        };
        match outcome {
            Ok(outcome) => {
                match &registered {
                    Some((item, _)) => {
                        // D24-A（BUG-309）：字节已由 `download` 落到**内容寻址** blob
                        // （`<download_dir>/.blobs/ab/cd/<hash>`）—— 归仓即完成，**不再**
                        // 搬进 `<库根>/<频道>/`（搬走会破坏内容寻址与引用计数）。
                        // `file_path` 记**绝对** blob 路径：`resolve_item_path` 对绝对路径
                        // 原样返回；且它落在下载目录内 ⇒ 进得了清理工作集（按 refcount 回收）。
                        // `kind` 保持 T0 登记值（blob 无扩展名，`classify_ext("")` 会误判成
                        // `file` ⇒ 投递 MIME 退化，故**不**按路径重判）。
                        if let Some(hash) = outcome.content_hash.as_deref() {
                            let _ = st
                                .store
                                .mark_downloaded(task.chat_id, msg_id, Some(&outcome.path))
                                .await;
                            let size = std::fs::metadata(&outcome.path)
                                .map(|m| m.len() as i64)
                                .unwrap_or(outcome.bytes as i64);
                            let _ = st
                                .store
                                .backfill_item_bytes_with_blob(
                                    *item,
                                    &outcome.path,
                                    None,
                                    hash,
                                    size,
                                )
                                .await;
                        } else {
                            // 降级：调用点未给 hash（mock / 旧客户端）—— 退回旧平铺归仓。
                            let housed = crate::cache::house_downloaded_bytes(
                                st,
                                task.chat_id,
                                msg_id,
                                &outcome.path,
                                tg_caption.as_deref(),
                            )
                            .await;
                            let _ = st
                                .store
                                .mark_downloaded(
                                    task.chat_id,
                                    msg_id,
                                    Some(&housed.absolute_path),
                                )
                                .await;
                            let ext = path_ext(&housed.absolute_path);
                            let _ = st
                                .store
                                .backfill_item_bytes(
                                    *item,
                                    &housed.item_path,
                                    crate::media::classify_ext(&ext),
                                )
                                .await;
                            // BUG-420：**平铺路径同样要留 hash**。此前只有内容寻址落盘
                            // 才写 `content_hash`，走这条降级路的条目永远没有 hash ⇒
                            // 下次启动要再回填一遍，且归并判据对它们恒不成立。
                            // 字节不在 `.blobs` 下，故走 `set_item_content_hash`
                            // （只写内容身份，不 acquire blob 引用计数）。
                            let hp = std::path::PathBuf::from(&housed.absolute_path);
                            if let Ok(h) =
                                tokio::task::spawn_blocking(move || crate::blob::hash_file(&hp))
                                    .await
                                    .unwrap_or_else(|e| {
                                        Err(std::io::Error::new(std::io::ErrorKind::Other, format!("join: {e}")))
                                    })
                            {
                                let _ = st.store.set_item_content_hash(*item, &h).await;
                            }
                        }
                        // BUG-596 P2：hash 是**字节落盘之后**才知道的 —— 入库那一刻
                        // （metadata-first）只能按消息身份占位，所以「同一份内容被两个相册
                        // 各发一遍」那时判不出来。这里字节与 hash 都齐了，重判一次：
                        // 命中同剧集内已有同内容的一集 ⇒ 本条目降为备用源、原集号回收并重排。
                        // BUG-1051：显式编号任务**绝不**走破坏性合并（DELETE 原集 + 集号 -1）。
                        // 下载完成回调同样从任务列还原计划，故无需额外状态传递。
                        let explicit = task
                            .ingest_plan
                            .as_deref()
                            .and_then(|s| serde_json::from_str::<IngestPlan>(s).ok())
                            .is_some_and(|p| p.explicit_numbering);
                        if explicit {
                            // 哈希相同只挂备源、不改集号；哈希不同不静默并入。
                            match st.store.attach_same_hash_as_source_only(*item).await {
                                Ok(Some(ep)) => st.push_log(format!(
                                    "cache task {task_id}: item {msg_id} explicit numbering; \
                                     same hash -> alternate source on episode {ep} (no renumber)"
                                )),
                                Ok(None) => {}
                                Err(e) => st.push_log(format!(
                                    "cache task {task_id}: item {msg_id} explicit hash attach failed \
                                     (non-fatal): {e}"
                                )),
                            }
                        } else {
                            // BUG-596 P2：全自动旧路径保持现状。
                            match st.store.merge_duplicate_episode_by_hash(*item).await {
                                Ok(Some(ep)) => st.push_log(format!(
                                    "cache task {task_id}: item {msg_id} merged into episode {ep} \
                                     (same content hash, kept as alternate source)"
                                )),
                                Ok(None) => {}
                                Err(e) => st.push_log(format!(
                                    "cache task {task_id}: item {msg_id} hash merge failed \
                                     (non-fatal): {e}"
                                )),
                            }
                        }
                    }
                    None => {
                        // T0 登记失败（DB 故障）——退回旧「下载即入库」兜底一次。
                        import_cached_file(st, task.chat_id, msg_id, &outcome.path, task.title_hint.as_deref()).await;
                    }
                }
                done += 1;
                let _ = st.store.update_cache_task_progress(task_id, done, None).await;
                st.refresh_cache_tasks().await;
            }
            Err(e) => {
                // BUG-257（方向 3）：**记录、继续**。此前这里直接
                // `finish_cache_task("failed")` + `return` —— 条目级事件被升级成任务级
                // 终止，实测 9 条任务第 2 条卡死 ⇒ 剩下 7 条从未尝试（done=2/9 且整条
                // failed）。现在失败只属于这一条：记日志（完整原因在 RingLog）、
                // 记入汇总、`continue` 下一条。**不得**在循环内落终态。
                let reason = e.message().to_string();
                st.push_log(format!(
                    "cache task {task_id}: item {msg_id} failed: {reason} \
                     (continuing with remaining items)"
                ));
                failures.push((msg_id, reason));
                continue;
            }
        }
    }
    // 终态**只在这里落一次**（裁定方向 3）：全成 → done；有失败 → failed + 汇总。
    // 状态语义不变（仍是既有六态，不新增值，RETRYABLE_STATES / BUG-249 契约不动）；
    // 变的是 error 的**内容**：从「第一条失败的原因」换成「哪几条失败了」——
    // 任务级字段终于装下了条目级的事实。取消是例外：令牌触发路径已在循环内提前
    // 返回（终态 `cancelled` 已由 cancel_cache_task 写好），走不到这里。
    let failed = !failures.is_empty();
    let summary = failed.then(|| summarize_item_failures(task.chat_id, task.total, &failures));
    let _ = st
        .store
        .finish_cache_task(
            task_id,
            if failed { "failed" } else { "done" },
            summary.as_deref(),
        )
        .await;
    st.refresh_cache_tasks().await;
    if failed {
        st.push_log(format!(
            "cache task {task_id}: finished with {} failure(s): {}",
            failures.len(),
            summary.as_deref().unwrap_or_default()
        ));
    }
    ing.finish(st).await;
    // 终态即注销令牌：否则 token 表随任务数单调增长（队列可达几十条 × 进程生命周期）。
    st.clear_cache_cancel(task_id);
    let item_ids: Vec<i64> = ing.ingested.iter().map(|(_, id)| *id).collect();

    // ③b：组内 caption 的 `#标签` 收集（BUG-045：与成剧**解耦** —— 任何缓存任务
    // 都收集，不再只限 ≥2 条的组）。跨消息去重、带上限；归档目标见下方分支。
    let tags = st
        .store
        .collect_hash_tags(task.chat_id, &task.message_ids, MAX_AUTO_TAGS)
        .await
        .unwrap_or_default();

    // 剧集是**通用归档容器**（第 4 轮裁定）：单条视频、单张图片同样成剧；图片是
    // 剧集的**浏览位内容**；「播放时不许出现图片」由 `media_episode_source` 只收
    // video 的触发器结构性保证。
    //
    // byte-ownership P1：成剧/槽位/照片归属已随逐消息登记**前移**到 T0（见
    // `IngestCtx::append_slot` / `register_photo_slot` / `ensure_series`）——语义与
    // 旧「任务末尾一次性 append_episodes_ranged + 统一挂图」的最终库状态等价：
    // BUG-168 混编组照片归它之前最近的非照片条目所在集（组首归首个）、photo-only
    // 组照片各自成集、caption 集号区间照旧生效；条目 kind 逐条以库中值为准。
    // 已有历史数据不做回填。

    // 标签归档：剧集与条目**同时**归档（union 语义，不清空手工标签、不产生重复关联）。
    //
    // 此前是「有剧集→只写剧集，没剧集→只写条目」的二选一，于是条目卡片永远显示 0 个
    // 标签（用户看到的就是「标签被省略」）；改为两处都写，任一层视图都能看到标签。
    if !tags.is_empty() {
        if let Some(sid) = ing.series {
            match st.store.add_series_tags_by_name(sid, &tags).await {
                Ok(n) => st.push_log(&format!(
                    "cache task {task_id}: archived {n} new tag(s) to series {sid}"
                )),
                Err(e) => st.push_log(&format!("cache task {task_id}: archive tags: {e}")),
            }
        }
        let mut archived = 0usize;
        for iid in &item_ids {
            archived += st
                .store
                .add_item_tags_by_name(*iid, &tags)
                .await
                .unwrap_or(0);
        }
        if archived > 0 {
            st.push_log(&format!(
                "cache task {task_id}: archived {archived} new tag(s) onto {} item(s)",
                item_ids.len()
            ));
        }
    }
    st.refresh_cache_tasks().await;
    st.push_log(format!("cache task {task_id}: done {done}/{}", task.total));
}

/// Unix 秒 → `YYYY-MM-DD`（东八区）。
///
/// 不引 chrono：用 Howard Hinnant 的民用历算法（ERA/DOE/YOE 展开），纯整数运算，
/// 常数时间且无时区数据库依赖。固定 +8h 偏移即可满足「同频道多组缓存标题可区分」的需求。
fn ymd_str(secs: u64) -> String {
    const DAY: i64 = 86_400;
    let local = secs as i64 + 8 * 3600;
    let days = local.div_euclid(DAY);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097); // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let y = if m <= 2 { yoe + era * 400 + 1 } else { yoe + era * 400 };
    format!("{y:04}-{m:02}-{d:02}")
}

/// 频道标题（剧集命名用）：取不到返回 None。
pub async fn channel_title(st: &AppState, chat_id: i64) -> Option<String> {
    let chs = st.store.list_channels().await.ok()?;
    chs.into_iter()
        .find(|c| c.channel_id == chat_id)
        .map(|c| c.title)
        .filter(|t| !t.trim().is_empty())
}

// ---- 频道监控（本地库增删查 + 手动触发同步） ----

/// GET /api/tg/monitor/channels — 列出被监控频道。
pub async fn list_monitor_channels(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let chs = st
        .store
        .list_channels()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(chs))
}

#[derive(Deserialize)]
pub struct BackfillReq {
    #[serde(rename = "channelId")]
    channel_id: i64,
    /// 目标日期 `YYYY-MM-DD`（按 **UTC** 当日 00:00 解释，见 `monitor::parse_date_utc`）。
    ///
    /// 契约只收日期不收时间戳：用户说的是「回溯到几月几号」，多出来的时分秒
    /// 对他没有意义，却会让前后端各算一套时区。日期 → 秒的换算只在服务端做一次。
    #[serde(rename = "untilDate")]
    until_date: String,
}

/// POST /api/tg/monitor/backfill — 开始（或改期）某监控频道的历史回溯。
///
/// 只**登记目标**并立刻翻一页；剩下的由后台 tick 慢慢翻（每轮一页）。
/// 长跑的理由见 `monitor::BACKFILL_LIMIT`：一次打完会触发 Telegram flood-wait。
pub async fn start_monitor_backfill(
    State(st): State<Arc<AppState>>,
    Json(req): Json<BackfillReq>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    let until = crate::monitor::parse_date_utc(&req.until_date).ok_or_else(|| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "untilDate must be an existing date in YYYY-MM-DD (UTC)",
        )
    })?;
    // 频道必须真的在被监控：给未监控频道回溯 = 把用户没要的数据塞进库。
    if st
        .store
        .get_channel(req.channel_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .is_none()
    {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "channel is not monitored",
        ));
    }
    st.store
        .set_backfill(req.channel_id, until)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // 立刻翻一页：被单飞挡下**不是失败**（另一路正在跑，下一 tick 接着翻），
    // 所以 `kicked` 只作为回执信息，不改变成功语义。
    let kicked = matches!(
        crate::monitor::backfill_once(&st).await,
        Ok(crate::monitor::BackfillOutcome::Ran { .. })
    );
    st.push_log(format!(
        "/monitor backfill channel {} until {until} (kicked={kicked})",
        req.channel_id
    ));
    Ok(Json(json!({
        "ok": true,
        "channelId": req.channel_id,
        "backfillUntil": until,
        "kicked": kicked,
    })))
}

/// DELETE /api/tg/monitor/backfill/:id — 取消该频道的回溯（已入库的保留）。
///
/// 「取消」只停翻页，**不回滚**已经进来的历史消息：那些消息本来就属于
/// 「已入库范围」，删掉会让用户已经看到的内容凭空消失。
pub async fn cancel_monitor_backfill(
    State(st): State<Arc<AppState>>,
    Path(channel_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    st.store
        .clear_backfill(channel_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor backfill cancel channel {channel_id}"));
    Ok(Json(json!({ "ok": true, "channelId": channel_id })))
}

#[derive(Deserialize)]
pub struct AddMonitorReq {
    #[serde(rename = "channelId")]
    channel_id: i64,
    title: String,
    #[serde(default)]
    username: Option<String>,
}

/// POST /api/tg/monitor/channels — 添加频道到监控（幂等）。
pub async fn add_monitor_channel(
    State(st): State<Arc<AppState>>,
    Json(req): Json<AddMonitorReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .add_channel(req.channel_id, &req.title, req.username.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor add channel {} {}", req.channel_id, req.title));
    Ok(Json(json!({"ok": true})))
}

/// DELETE /api/tg/monitor/channels/:id — 移除监控频道（保留已入库消息）。
pub async fn remove_monitor_channel(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .remove_channel(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor remove channel {id}"));
    Ok(Json(json!({"ok": true})))
}

/// PATCH /api/tg/monitor/channels/:id — 设置某监控频道的「自动归档」目标（BUG-545）。
///
/// 根逻辑修正：自动归档不是 UI 挑目录，而是监控同步直接驱动既有入库路径。
/// `ingestTarget = 0` 表示仅监控不归档；非 0 表示开启自动归档（落媒体库，
/// 由 `run_sync_pass` 对每个新出现的媒体调用 `enqueue_cache_task_core`）。
#[derive(Deserialize)]
pub struct SetMonitorIngestTargetReq {
    #[serde(rename = "ingestTarget")]
    ingest_target: i64,
}

pub async fn set_monitor_ingest_target(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<SetMonitorIngestTargetReq>,
) -> Result<impl IntoResponse, ApiError> {
    ensure_authorized(&st).await?;
    st.store
        .set_monitor_ingest_target(id, req.ingest_target)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!(
        "/monitor set auto-archive channel {id} -> {}",
        req.ingest_target
    ));
    Ok(Json(json!({ "channelId": id, "ingestTarget": req.ingest_target })))
}

#[derive(Deserialize)]
pub struct SetMonitorPausedReq {
    #[serde(default)]
    paused: bool,
}

/// POST /api/tg/monitor/channels/:id/pause — 暂停/恢复某监控频道（BUG-1251 ③）。
///
/// 与 DELETE 分开：暂停只退出同步/回溯集，订阅关系、已入库消息与游标都保留。
/// 恢复后从原游标继续，不把暂停期间错过的消息算成「本轮新增」以外的东西。
pub async fn set_monitor_paused(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<SetMonitorPausedReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_monitor_paused(id, req.paused)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!(
        "/monitor pause channel {id} -> {}",
        if req.paused { "paused" } else { "resumed" }
    ));
    Ok(Json(json!({ "channelId": id, "paused": req.paused })))
}

#[derive(Deserialize)]
pub struct MonitorMsgQuery {
    #[serde(rename = "channelId")]
    channel_id: i64,
    #[serde(default = "default_limit")]
    limit: u32,
    /// 历史游标（exclusive）：只返回 message_id < beforeId；缺省取最新一页。
    #[serde(rename = "beforeId", default)]
    before_id: Option<i64>,
    /// 监控内容查找：caption 子串（非空时只查本地已同步消息，不触发网络回补）。
    #[serde(default)]
    q: Option<String>,
    /// BUG-099：精确标签过滤（大小写不敏感）。`#A` 不会误命中 `#AB` 或正文里的 `A`。
    #[serde(default)]
    tag: Option<String>,
}

#[derive(Deserialize)]
pub struct MonitorSearchQuery {
    /// 监控内容查找关键词（caption 子串，必填；空串返回空集而非全量）。
    q: String,
    #[serde(default = "default_limit")]
    limit: u32,
}

/// GET /api/tg/monitor/search?q=.. — **全局**监控内容查找（跨全部监控频道）。
///
/// 与 `monitor_messages?q=`（单频道内查找）的定位不同：这是「从所有监控频道中
/// 筛出需要的内容」的入口——JOIN `monitored_channel` 限定范围并带出频道标题，
/// 按消息时间新→旧混排，前端按频道分组展示。同样只查本地已同步消息（查询语义，
/// 不做网络回补；未同步到的历史段落不保证命中）。
pub async fn monitor_search(
    State(st): State<Arc<AppState>>,
    Query(q): Query<MonitorSearchQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let sq = q.q.trim();
    let items = if sq.is_empty() {
        Vec::new()
    } else {
        st.store
            .search_monitored_messages(sq, q.limit.clamp(1, 200))
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
    };
    Ok(Json(json!({ "items": items })))
}

/// POST /api/tg/monitor/channels/:id/read — 标记该频道已读（未读计数归零）。
///
/// 「点开」在语义上是**用户看过了这个频道**，所以游标推到当前最大 message_id。
/// 与「移除监控」分开：已读不改监控关系，也不动已入库消息。
pub async fn mark_monitor_channel_read(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .mark_channel_read(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

/// POST /api/tg/monitor/stat-reset — 「从此重新统计」：全部监控频道统计起点推到最新。
///
/// BUG-1292（用户 2026-12-07 裁定 A）：`newCount` 原来只有「点开归零」一个复位动作，
/// 长期不点开就单调累计（实测 4 万余），界面只能靠显示封顶 `9999+` 掩盖。
/// 本端点给一个**显式**动作：把各频道起点设到该频道库内最新一条消息的日期，
/// 历史欠账一次性销掉，之后只反映真正的新活动。
///
/// 与 `POST /channels/:id/read` 分开：那个是「我看过这个频道了」（每频道、随点随清），
/// 这个是「从现在起重新数」（全量、显式）。两者取交，互不替代。
pub async fn reset_monitor_stat_origin(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let channels = st
        .store
        .reset_channel_stat_origin()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor stat-reset channels={channels}"));
    Ok(Json(json!({ "ok": true, "channels": channels })))
}

#[derive(Deserialize)]
pub struct AddMonitorFilterReq {
    /// 显示名（= 这条虚拟监控的名字）；缺省用关键词本身。
    #[serde(default)]
    label: Option<String>,
    /// 匹配关键词（子串，大小写不敏感；匹配 caption 或 file_name）。
    keyword: String,
}

/// `POST /api/tg/monitor/filters/:id/done` 的请求体（BUG-649）。
#[derive(Deserialize)]
pub struct SetFilterDoneReq {
    /// true = 这部片子更新完了；false = 重新开始（第二季来了）。
    done: bool,
}

/// GET /api/tg/monitor/filters — 文字筛选规则列表（含各规则命中条数）。
pub async fn list_monitor_filters(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let items = st
        .store
        .list_filters()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({ "items": items })))
}

/// POST /api/tg/monitor/filters — 新建一条筛选规则（同关键词幂等）。
pub async fn add_monitor_filter(
    State(st): State<Arc<AppState>>,
    Json(req): Json<AddMonitorFilterReq>,
) -> Result<impl IntoResponse, ApiError> {
    let keyword = req.keyword.trim();
    if keyword.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "keyword is empty"));
    }
    let label = req
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(keyword);
    let id = st
        .store
        .add_filter(label, keyword)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor filter add {id} {keyword:?}"));
    Ok(Json(json!({"ok": true, "id": id})))
}

/// PATCH /api/tg/monitor/filters/:id — 改规则的显示名 / 关键词（BUG-705）。
///
/// 用户 2026-11-02：「收集规则 标题错了,无法编辑修改,无法修复了.」
/// 此前只能删了重建，而删除会连命中历史、已读游标、完成态一起丢掉。
///
/// PATCH 语义：**只传要改的字段**，没传的保持原值（不是整体替换 —— 否则「只改标题」
/// 会顺手把关键词清空）。关键词被别的规则占用时 409 并报出占用者 id，绝不静默合并。
#[derive(Deserialize)]
pub struct UpdateMonitorFilterReq {
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    keyword: Option<String>,
}

pub async fn update_monitor_filter(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<UpdateMonitorFilterReq>,
) -> Result<impl IntoResponse, ApiError> {
    let outcome = st
        .store
        .update_filter(id, req.label.as_deref(), req.keyword.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    match outcome {
        crate::store::FilterUpdate::Updated { keyword_changed } => {
            st.push_log(format!("/monitor filter update {id} keyword_changed={keyword_changed}"));
            Ok(Json(json!({
                "ok": true,
                "id": id,
                "keywordChanged": keyword_changed,
            })))
        }
        crate::store::FilterUpdate::NotFound => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            &format!("filter {id} not found"),
        )),
        crate::store::FilterUpdate::KeywordTaken(other) => Err(ApiError::new(
            StatusCode::CONFLICT,
            &format!("keyword already used by filter {other}"),
        )),
        crate::store::FilterUpdate::Empty => Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "label and keyword must not be empty",
        )),
    }
}

/// DELETE /api/tg/monitor/filters/:id — 删除筛选规则（不动已入库消息）。
pub async fn remove_monitor_filter(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .remove_filter(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor filter remove {id}"));
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct FilterMsgQuery {
    #[serde(default = "default_limit")]
    limit: u32,
    /// 复合游标（BUG-330 / TGM-05）：上一页最后一行的
    /// `(COALESCE(msg_date, created_at), channel_id, message_id)`。
    /// 三个都必须传才算一个完整游标——缺任何一个按无游标（第一页）处理，
    /// 宁可回到第一页也不半截游标翻出重复页。
    /// 查询参数名是 camelCase（前端 `tg.ts` 的 URLSearchParams 与兄弟结构体
    /// `MonitorMsgQuery` 同一约定）——必须显式 `rename`，serde 默认只认下划线
    /// 字段名；漏 rename 的后果是游标被静默丢弃、每页都拉回第一页。
    #[serde(rename = "beforeDate", default)]
    before_date: Option<i64>,
    #[serde(rename = "beforeChannelId", default)]
    before_channel_id: Option<i64>,
    #[serde(rename = "beforeMessageId", default)]
    before_message_id: Option<i64>,
    /// BUG-1280：只看已入库（登记态，与字节态正交）。缺省 false = 全部命中。
    #[serde(rename = "onlyRegistered", default)]
    only_registered: bool,
}

/// GET /api/tg/monitor/filters/:id/messages — 某条筛选规则的命中列表（新→旧）。
///
/// 只查本地已同步消息（查询语义，不做网络回补）。命中项带 `channelTitle` 供前端
/// 显示来源；入库时前端按 `channelId` 分组调 `POST /api/tg/cache/tasks`（该端点
/// 一次只接受一个 chatId，跨频道批量必须拆开——这不是本端点要解决的问题）。
pub async fn monitor_filter_messages(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(q): Query<FilterMsgQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let cursor = match (q.before_date, q.before_channel_id, q.before_message_id) {
        (Some(d), Some(c), Some(m)) => Some((d, c, m)),
        _ => None,
    };
    let items = st
        .store
        .filter_messages_inner(id, q.limit, cursor, q.only_registered)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({ "items": items })))
}

/// POST /api/tg/monitor/filters/:id/done — 标记「这部片子更新完了」/「重新开始」（BUG-649）。
///
/// 请求体 `{"done": true|false}`。语义见 `Store::set_filter_done`：
/// 完成 = 命中封口（不再收新）但**不删规则、不删历史命中**；第二季来了置回 false。
pub async fn mark_monitor_filter_done(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<SetFilterDoneReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_filter_done(id, req.done)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor filter done {id} -> {}", req.done));
    Ok(Json(json!({"ok": true, "done": req.done})))
}

/// POST /api/tg/monitor/filters/:id/read — 「点开某条规则」：已读游标推到当前时刻，
/// 「+N 新命中」归零（BUG-330 / TGM-06）。与频道侧 `POST /monitor/channels/:id/read` 同构。
pub async fn mark_monitor_filter_read(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .mark_filter_read(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    st.push_log(format!("/monitor filter read {id}"));
    Ok(Json(json!({"ok": true})))
}

/// GET /api/tg/monitor/messages?channelId=..&limit=..&beforeId=.. — 监控频道媒体（新→旧）。
///
/// v0.4.0 语义（本地真列表 + 在线回补，BUG-013/015）：
/// 1. 永远先查本地库（监控列表不受网络波动影响，秒开）；
/// 2. 本地不足一页时，按 `beforeId`（无则从最新）向 Telegram 回补一页**纯媒体**入库，
///    再重查本地；回补失败不致命——返回本地已有数据并记录日志；
/// 3. 返回 `{items, hasMore}`：未触发回补（本地已满页）保守为 true；
///    回补拉满一页为 true，拉空/不足为 false（到顶）。
pub async fn monitor_messages(
    State(st): State<Arc<AppState>>,
    Query(q): Query<MonitorMsgQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let limit = q.limit.clamp(1, 100);
    let channel_id = q.channel_id;
    let anchor = q.before_id;

    let db_err = |e: libsql::Error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());

    let tag = q.tag.as_deref().map(str::trim).filter(|s| !s.is_empty());

    // 查询语义（关键词查找 / 标签筛选）**只查本地**，不做网络回补。
    //
    // BUG-863：标签筛选此前走的是「浏览语义」——过滤结果几乎不可能凑满一页，于是
    // 每次都跌进下面的回补分支，为一次筛选付一趟 Telegram 往返并顺手把 30–100 条
    // 消息写库（实测 1.2–10.6s）。筛选的答案在本地库里就有：标签列表本身就是从
    // 已加载消息的 caption 里点出来的，`#A` 能点必然本地有 `#A`。
    // `hasMore` 由扫描器如实给出（是否扫到本地尽头），不再用「凑满一页」去猜。
    if let Some(sq) = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let page = st
            .store
            .search_messages(channel_id, sq, anchor, limit, tag)
            .await
            .map_err(db_err)?;
        return Ok(Json(json!({ "items": page.items, "hasMore": !page.exhausted })));
    }
    if tag.is_some() {
        let page = st
            .store
            .list_messages(channel_id, anchor, limit, tag)
            .await
            .map_err(db_err)?;
        return Ok(Json(json!({ "items": page.items, "hasMore": !page.exhausted })));
    }

    // 浏览语义：本地不足一页 ⇒ 向 Telegram 回补一页纯媒体，再重查本地。
    let mut items = st
        .store
        .list_messages(channel_id, anchor, limit, None)
        .await
        .map_err(db_err)?
        .items;

    // 本地已满页：不请求网络（监控列表永远可读），hasMore 保守 true 留给下次滚动验证。
    let mut has_more = true;
    if items.len() < limit as usize {
        // 回补锚点：显式 beforeId 优先；否则用本地最旧一条的 id 继续往更早翻
        //（本地若有历史残留，避免只围绕最新拉取造成空洞）。
        let fetch_anchor = anchor.or_else(|| items.last().map(|m| m.message_id));
        match st.client.messages(channel_id, limit, fetch_anchor).await {
            Ok(fetched) => {
                let got = fetched.len();
                for it in &fetched {
                    st.store
                        .upsert_message(
                            channel_id,
                            it.id,
                            it.caption.as_deref(),
                            it.mime_type.as_deref(),
                            it.size,
                            it.media_type.as_deref(),
                            it.date,
                            it.duration,
                            it.group_id,

                            it.file_name.as_deref(),
                        )
                        .await
                        .map_err(db_err)?;
                }
                // 回补后用同一游标重查本地，得到统一口径的一页。
                items = st
                    .store
                    .list_messages(channel_id, anchor, limit, None)
                    .await
                    .map_err(db_err)?
                    .items;
                has_more = got >= limit as usize;
            }
            Err(e) => {
                // 离线/未授权/网络错误：不把本地列表打成 502，降级返回本地数据。
                st.push_log(format!(
                    "monitor/messages channel={channel_id} fallback local-only: {e}"
                ));
                has_more = false;
            }
        }
    }

    Ok(Json(json!({"items": items, "hasMore": has_more})))
}

/// POST /api/tg/monitor/sync — 手动触发一轮增量同步（调试/即时入库）。
///
/// **单飞（BUG-102）**：响应为 `{"started": bool, "added": u64}`。
/// `started === false` 表示**已有一轮同步在跑、本次被单飞挡下**（未发起任何
/// Telegram RPC）——此时 `added` 恒为 0。调用方据此区分「我触发的」与「被合并的」，
/// 而不是把「被挡下」误读成「同步了但没新内容」。
pub async fn monitor_sync(State(st): State<Arc<AppState>>) -> Result<impl IntoResponse, ApiError> {
    match monitor::sync_once(&st).await {
        Ok(outcome) => Ok(Json(json!({
            "started": outcome.started(),
            "added": match outcome {
                monitor::SyncOutcome::Ran { added } => added,
                monitor::SyncOutcome::Skipped => 0,
            },
        }))),
        Err(e) => Err(ApiError::new(StatusCode::BAD_GATEWAY, &e)),
    }
}

#[derive(Deserialize)]
pub struct StoredMsgQuery {
    /// 关键词：匹配 caption / 频道标题 / 落盘路径。
    #[serde(default)]
    q: Option<String>,
    /// 媒体类型过滤（photo/video/audio/file）。
    #[serde(rename = "type", default)]
    media_type: Option<String>,
    /// `1` 时仅返回已缓存（downloaded = 1）；其余返回全部。
    #[serde(default)]
    downloaded: Option<u8>,
    /// 历史游标（exclusive）：只返回 message_id < beforeId。
    #[serde(rename = "beforeId", default)]
    before_id: Option<i64>,
    #[serde(default = "default_limit")]
    limit: u32,
    /// BUG-099：精确标签过滤（大小写不敏感）。`#A` 不会误命中 `#AB` 或正文里的 `A`。
    #[serde(default)]
    tag: Option<String>,
    /// BUG-099：频道 id 子集（逗号分隔）。传 1 个 = 频道内筛选，多个 = 任意子集，
    /// 不传 = 全部监控频道。与 `tag` 正交。
    #[serde(rename = "channelIds", default)]
    channel_ids: Option<String>,
}

/// GET /api/tg/stored?q=&type=&downloaded=1&beforeId=&limit= — 缓存库跨频道聚合视图（新→旧）。
///
/// 聚合全部监控频道已入库媒体（含未缓存行，供展示「缓存中/已缓存」状态与检索），
/// LEFT JOIN 监控频道补频道标题；频道取消监控后历史行仍可见（channelTitle 为 null）。
pub async fn stored(
    State(st): State<Arc<AppState>>,
    Query(q): Query<StoredMsgQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let limit = q.limit.clamp(1, 200);
    // BUG-099：channelIds 解析（逗号分隔的 i64 列表）
    let channel_ids = q
        .channel_ids
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| {
            s.split(',')
                .filter_map(|p| p.trim().parse::<i64>().ok())
                .collect::<Vec<_>>()
        })
        .filter(|v: &Vec<i64>| !v.is_empty());
    let query = StoredQuery {
        downloaded_only: q.downloaded == Some(1),
        media_type: q.media_type.filter(|s| !s.is_empty()),
        q: q.q,
        before_id: q.before_id,
        limit,
        tag: q.tag.as_ref().filter(|s| !s.trim().is_empty()).cloned(),
        channel_ids,
    };
    let items = st
        .store
        .list_stored(&query)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // 拉满一页则可能还有更早历史；不足一页说明已到顶。
    let has_more = items.len() as u32 >= limit;
    Ok(Json(json!({"items": items, "hasMore": has_more})))
}

/// DELETE /api/tg/stored/:channel_id/:message_id — 清除该消息的本地缓存
/// （删字节 + `file_path` 置空 + 复位 downloaded；**媒体库条目保留**，可重新缓存）。
///
/// 修 BUG-051：此前顺带把媒体库条目一起删了——「清缓存」与「删条目」两个语义混在
/// 一条链上，正是清理链分裂的根源。现在：清缓存只动字节，删条目走
/// `DELETE /api/media/items/:id`（连字节一起删）。
pub async fn clear_stored(
    State(st): State<Arc<AppState>>,
    Path((channel_id, message_id)): Path<(i64, i64)>,
) -> Result<impl IntoResponse, ApiError> {
    let removed = st
        .store
        .clear_downloaded(channel_id, message_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // 同步把媒体库条目的字节置空（保留行）——避免悬空 file_path 指向已删文件。
    if removed {
        if let Ok(Some(item_id)) = st
            .store
            .item_id_by_ref("tg", &format!("{channel_id}:{message_id}"))
            .await
        {
            // BUG-442：清缓存必须回收**条目自己的**那份字节。存量条目的
            // `media_item.file_path` 与 `media_message.file_path` 可能指向**不同落点**
            // （BUG-421 只改写了条目侧），只按消息侧删 ⇒ 条目侧文件残留、DB 却已置空，
            // 且再没有任何行指向它。与 `delete_media_item` 同一纪律：先按库根解析成
            // 绝对路径、确认 `is_file()` 才动手，refcount 归零才回收（共享留给别人）。
            let item = st.store.get_media_item(item_id).await.ok().flatten();
            let orphan = st.store.clear_item_bytes(item_id).await.ok().flatten();
            if let Some(p) = item.and_then(|i| i.file_path) {
                let lib_root = st.store.library_root().await;
                let absolute = crate::cache::resolve_item_path(&lib_root, &p);
                if absolute.is_file() && orphan.unwrap_or(true) {
                    if let Err(e) = std::fs::remove_file(&absolute) {
                        let msg = format!(
                            "clear_stored({channel_id},{message_id}): remove_file {} failed: {e}; \
                             entry bytes left behind (BUG-442)",
                            absolute.display()
                        );
                        tracing::warn!("{msg}");
                        st.push_log(&format!("WARN {msg}"));
                    }
                }
            }
        }
    }
    st.push_log(&format!("/api/tg/stored/{channel_id}/{message_id} cleared={removed}"));
    Ok(Json(json!({"ok": true, "removed": removed})))
}

/// GET /api/tg/downloaded/:chat_id — 该频道已缓存清单：messageId → 落盘路径。
///
/// 这份清单直接决定前端 `local ? tgLocalFileUrl : tgFileUrl`（`TgPanel.tsx` 播放器取源），
/// 所以「在清单里」= 对外承诺「这个文件能本地播」。故 BUG-105 修在这里：
/// **承诺之前先 stat 磁盘**，DB 的 `downloaded` 标志位只说明「曾经下过」。
///
/// 三态处置：
/// - `Present` → 正常给出路径（本地播放）；
/// - `Missing` → 从清单剔除（本次即回落在线流，不会 404）+ 复位 DB 状态，
///   让「缓存 / 重新缓存」入口自然出现（这正是修复的核心目标，不是可选项）；
/// - `Unknown` → 从清单剔除（不承诺本地播）但**不动 DB**，且记一条日志。
///
/// 性能：本端点原本就是一次 DB 读，新增的只有 stat（文件系统，非 DB），
/// 没有把额外 DB 读带进轮询路径。复位写入只在**确认缺失**时发生，
/// 且复位后该行不再进入 `list_downloaded`，故一次收敛、不会每轮重复写。
pub async fn downloaded_map(
    State(st): State<Arc<AppState>>,
    Path(chat_id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let rows = st
        .store
        .list_downloaded(chat_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let mut map = serde_json::Map::new();
    let mut missing: Vec<i64> = Vec::new();
    let mut unknown = 0usize;
    for (id, path) in rows {
        // P2：库内规范形式（相对 = 库根相对）先解析再探测，口径与投递侧一致。
        let absolute = crate::cache::resolve_item_path(&st.store.library_root().await, &path)
            .to_string_lossy()
            .into_owned();
        match crate::cache::probe_cached_bytes(&absolute).await {
            crate::cache::BytesPresence::Present => {
                map.insert(id.to_string(), serde_json::Value::String(path));
            }
            crate::cache::BytesPresence::Missing => {
                missing.push(id);
            }
            crate::cache::BytesPresence::Unknown => {
                unknown += 1;
            }
        }
    }
    if unknown > 0 {
        st.push_log(format!(
            "downloaded_map channel={chat_id}: {unknown} cached path(s) unstatable; \
             treated as not-local WITHOUT resetting db state"
        ));
    }
    if !missing.is_empty() {
        let mut reset = 0usize;
        for id in &missing {
            // `clear_downloaded`：置空 file_path + 复位 downloaded（文件已不在，unlink 静默）。
            // 复位后前端所有派生自该标志的 UI（已缓存徽标、播放入口）一并返回未缓存态。
            if st.store.clear_downloaded(chat_id, *id).await.unwrap_or(false) {
                reset += 1;
            }
        }
        if reset > 0 {
            st.push_log(format!(
                "downloaded_map channel={chat_id}: {reset} cached row(s) reset to not-downloaded: \
                 bytes missing on disk"
            ));
        }
    }
    Ok(Json(json!({ "downloaded": map })))
}

/// 骨架阶段的登录态守卫：仅内存占位客户端已授权时放行。
/// 可用性前置检查：TG 不可用时返回 503 + 原因。
fn ensure_available(st: &AppState) -> Result<(), ApiError> {
    if let Availability::Unavailable(reason) = &st.availability {
        return Err(ApiError::unavailable(reason));
    }
    Ok(())
}

/// 授权前置检查。
///
/// **先查可用性，再查登录阶段**：TG 不可用时必须返回 503 + 原因，而不是 401「先登录」。
/// 顺序反了就会把「服务故障」伪装成「未登录」—— 这正是 BUG-023 里最误导人的一步：
/// 用户看到的是「登录没了、发不出验证码」，于是去重登，而真实原因是连不上 TG。
pub async fn ensure_authorized(st: &AppState) -> Result<(), ApiError> {
    ensure_available(st)?;
    let view = st.client.view().await;
    if view.phase != LoginPhase::Authorized {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "not authorized: login first",
        ));
    }
    Ok(())
}

// ---- 错误映射 ----

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    message: String,
    /// BUG-1128：稳定机器可读错误码。业务前置条件失败（4xx）必须带它，
    /// 前端据此在 toast 显示可检索 code + trace id；None 时响应体不输出该字段，
    /// 既有全部 `ApiError::new` 构造点零影响。
    code: Option<String>,
}

impl ApiError {
    pub(crate) fn new(status: StatusCode, message: &str) -> Self {
        Self {
            status,
            message: message.to_string(),
            code: None,
        }
    }

    /// BUG-1127/1128：用户可修正的业务错误（4xx）带稳定 code。
    /// code 只放英文短标识（如 `item-not-in-any-episode`），不放 DB 内部文案。
    pub(crate) fn with_code(status: StatusCode, code: &str, message: &str) -> Self {
        Self {
            status,
            message: message.to_string(),
            code: Some(code.to_string()),
        }
    }

    /// 错误文本（后台缓存任务据此把失败原因落库，供前端展示而非静默）。
    fn message(&self) -> &str {
        &self.message
    }

    /// TG 依赖不可用（503）：请求本身合法，是上游依赖不可用。
    /// 与 401「未登录」严格区分，避免故障被读成登录问题（BUG-023）。
    fn unavailable(reason: &str) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, reason)
    }
}

impl From<ClientError> for ApiError {
    fn from(e: ClientError) -> Self {
        let (status, msg) = match &e {
            ClientError::NotInitialized => (StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
            // TG 不可用：显式 503 + 原因（此前会退化为假客户端的 200/假数据）。
            ClientError::Unavailable(_) => (StatusCode::SERVICE_UNAVAILABLE, e.to_string()),
            ClientError::InvalidCode | ClientError::InvalidPassword => {
                (StatusCode::UNAUTHORIZED, e.to_string())
            }
            ClientError::MediaNotFound => (StatusCode::NOT_FOUND, e.to_string()),
            // BUG-1199：三类「实时 TG 不可取」各自带机器 token 的 404。
            // 保留 typed 串（不是压回 media not found）⇒ 前端可据 token 分型并标
            // 「TG 已不可取」，而不是笼统未知错误。
            ClientError::TgPeerUnavailable
            | ClientError::TgMessageUnavailable
            | ClientError::TgNonMedia => (StatusCode::NOT_FOUND, e.to_string()),
            ClientError::UnsatisfiableRange(_) => {
                (StatusCode::RANGE_NOT_SATISFIABLE, e.to_string())
            }
            ClientError::MissingPhone | ClientError::Other(_) => {
                (StatusCode::BAD_REQUEST, e.to_string())
            }
            ClientError::Network(_) => (StatusCode::BAD_GATEWAY, e.to_string()),
        };
        Self::new(status, &msg)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // BUG-1128：有稳定 code 时一并输出，供前端 toast 显示可检索标识。
        // 无 code 的既有错误保持 `{"error": ...}` 形状，100+ 调用方零影响。
        let body = match self.code {
            Some(code) => json!({"error": self.message, "code": code}),
            None => json!({"error": self.message}),
        };
        (self.status, Json(body)).into_response()
    }
}

// ═════════════════════ 媒体资料库（内容 / 剧集 / 标签）═════════════════════
// 与 TG 流水（/api/tg/*）职责分离：这里是用户可增删改的**资料库**。

use crate::media::{
    classify_ext, is_valid_series_kind, scan_dir, split_caption, BundleError, EpisodeEdit,
    EpisodeMove, ItemPatch, ItemQuery, SeriesPatch, SERIES_KINDS,
};

/// `GET /api/media/items?kind=&q=&tagId=&seriesId=&unassigned=&hasBytes=&sort=&limit=&offset=`
#[derive(Deserialize)]
pub struct MediaItemsQuery {
    kind: Option<String>,
    /// ②c：内容类型过滤（空串 = 不过滤）；与 `count_media_items` 逐字同谓词。
    #[serde(rename = "contentType")]
    content_type: Option<String>,
    /// BUG-1085：水印判定过滤（0 未标 / 1 原厂优质 / 2 第三方脏）。
    #[serde(rename = "watermarkVerdict")]
    watermark_verdict: Option<i64>,
    q: Option<String>,
    #[serde(rename = "tagId")]
    tag_id: Option<i64>,
    #[serde(rename = "seriesId")]
    series_id: Option<i64>,
    unassigned: Option<bool>,
    /// BUG-304 / D18：只列已落盘条目（成品列表不列无字节）。缺省 false = 不过滤。
    #[serde(rename = "hasBytes")]
    has_bytes: Option<bool>,
    sort: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

pub async fn list_media_items(
    State(st): State<Arc<AppState>>,
    Query(q): Query<MediaItemsQuery>,
) -> Result<impl IntoResponse, ApiError> {
    if let Some(v) = q.watermark_verdict {
        if !crate::media::is_valid_watermark_verdict(v) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "watermarkVerdict must be one of: 0 (unknown), 1 (original), 2 (dirty)",
            ));
        }
    }
    let query = ItemQuery {
        kind: q.kind.filter(|s| !s.is_empty()),
        // 管理面按 `kind` 精确过滤；「其他」这个合并口径只属于访客站（BUG-1029）。
        other_kinds: false,
        content_type: q.content_type.filter(|s| !s.is_empty()),
        watermark_verdict: q.watermark_verdict,
        q: q.q.filter(|s| !s.is_empty()),
        tag_id: q.tag_id,
        series_id: q.series_id,
        unassigned: q.unassigned.unwrap_or(false),
        has_bytes: q.has_bytes.unwrap_or(false),
        sort: q.sort,
        limit: q.limit.unwrap_or(60),
        offset: q.offset.unwrap_or(0),
    };
    let items = st
        .store
        .list_media_items(&query)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let total = st
        .store
        .count_media_items(&query)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": items, "total": total})))
}

/// `GET /api/media/stats` — 资料库概览计数。
pub async fn media_stats(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let s = st
        .store
        .library_stats()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!(s)))
}

/// `GET /api/media/hashes` — 内容 hash 覆盖率体检（BUG-420）。
///
/// 三档互斥：`hashed`（有 hash）/ `missing`（有 `file_path` 但无 hash，含路径悬空）/
/// `noFilePath`（从未下载）。用户看到的「596 条里只有 47 条有 hash」就是这个口径。
pub async fn media_hash_coverage(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let (hashed, missing, no_file_path) = st
        .store
        .content_hash_coverage()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({
        "hashed": hashed,
        "missing": missing,
        "noFilePath": no_file_path,
        "total": hashed + missing + no_file_path,
    })))
}

/// `POST /api/media/hashes/backfill` body `{"ids":[1,2,3],"limit":N}`
/// — 给存量条目补内容 hash（BUG-420/549/929）。
///
/// BUG-929：这是写操作，参数唯一真源是 JSON body；`?limit=N&ids=1,2,3` 仅是
/// **显式 deprecated 兼容别名**（存量脚本/CLI），不得作为前端或规格里的规范形态。
/// `ids` 支持数组与逗号串两种 wire 形态（由 `cache::write_params` 统一折叠）。
///
/// **幂等**：扫描集是 `content_hash IS NULL`，补过的自然出集，重复调用只做零事。
/// 只补 hash 不搬字节、不碰 `media_blob` 引用计数（详见 `hash_backfill` 模块文档）。
pub async fn media_hash_backfill(
    State(st): State<Arc<AppState>>,
    query: Option<Query<HashMap<String, String>>>,
    body: Option<Json<serde_json::Value>>,
) -> Result<impl IntoResponse, ApiError> {
    let p = crate::cache::write_params(body, query);
    let ids: Vec<i64> = p
        .get("ids")
        .map(String::as_str)
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .collect();
    let limit = p
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let rep = if ids.is_empty() {
        crate::hash_backfill::backfill_content_hashes(&st, limit).await
    } else {
        crate::hash_backfill::backfill_ids(&st, &ids).await
    };
    Ok(Json(json!(rep)))
}

/// `POST /api/media/blobs/house-local` body `{"ids":[1,2,3]}`
/// — BUG-1160 存量迁移：把本地条目的字节搬进 `.blobs/ab/cd/<hash>`，
/// `file_path` 改为 blob 绝对路径并建 `media_blob` 引用计数。
///
/// **幂等**：`file_path` 已在 `.blobs` 内、或字节已存在（同 hash）时跳过搬运，
/// 只补引用计数；逐条返回 `{id, before, after, hash, size, status}`，
/// 失败项 `status:"error"` 带原因、不影响其余条目。与 `import_media_items`
/// 共用 [`house_local_item_bytes`] —— 新入库与存量迁移只有一条归仓逻辑。
pub async fn media_house_local_blobs(
    State(st): State<Arc<AppState>>,
    body: Option<Json<serde_json::Value>>,
) -> Result<impl IntoResponse, ApiError> {
    let p = crate::cache::write_params(body, None::<Query<HashMap<String, String>>>);
    let ids: Vec<i64> = p
        .get("ids")
        .map(String::as_str)
        .unwrap_or_default()
        .split(',')
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .collect();
    let mut results = Vec::new();
    for id in ids {
        let item = match st.store.get_media_item(id).await {
            Ok(Some(it)) => it,
            Ok(None) => {
                results.push(json!({"id": id, "status": "not-found"}));
                continue;
            }
            Err(e) => {
                results.push(json!({"id": id, "status": "error", "reason": e.to_string()}));
                continue;
            }
        };
        let before = item.file_path.clone().unwrap_or_default();
        let hash = item.content_hash.as_deref();
        if before.trim().is_empty() {
            results.push(json!({"id": id, "status": "no-bytes", "before": before}));
            continue;
        }
        match house_local_item_bytes(&st, id, &before, hash).await {
            Ok((h, after, size)) => {
                results.push(json!({
                    "id": id, "status": "housed", "before": before,
                    "after": after, "hash": h, "size": size,
                }));
            }
            Err(e) => {
                results.push(json!({
                    "id": id, "status": "error", "before": before, "reason": e.to_string(),
                }));
            }
        }
    }
    st.push_log(&format!(
        "/api/media/blobs/house-local: processed {} item(s)",
        results.len()
    ));
    Ok(Json(json!({"items": results, "count": results.len()})))
}

/// GET /api/media/export/preview?seriesIds=1,2,3 — 导出完备性校验（byte-ownership P5，只读）。
///
/// 逐剧集列出导出阻断项（缺字节/缺简介/缺图/零字节）；`seriesIds` 缺省 = 全库。
/// **一动词一端点**：这里是只读 preview，真正的导出动作属 P6 另端点 —— 校验
/// 不产生任何写副作用，可随意重复调用。
#[derive(Deserialize)]
pub struct ExportPreviewQuery {
    /// 逗号分隔的剧集 id；缺省/空 = 全库。
    #[serde(rename = "seriesIds", default)]
    series_ids: Option<String>,
}

pub async fn export_preview(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ExportPreviewQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let ids: Option<Vec<i64>> = match q.series_ids.as_deref() {
        None | Some("") => None,
        Some(raw) => Some(
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| {
                    s.parse::<i64>().map_err(|_| {
                        ApiError::new(StatusCode::BAD_REQUEST, &format!("invalid seriesId: {s}"))
                    })
                })
                .collect::<Result<Vec<_>, _>>()?,
        ),
    };
    let series = st
        .store
        .export_readiness(ids.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let mut by_kind: std::collections::BTreeMap<String, u64> = Default::default();
    let mut issues_total: u64 = 0;
    for s in &series {
        for i in &s.issues {
            *by_kind.entry(i.kind.to_string()).or_default() += 1;
            issues_total += 1;
        }
    }
    let series_ready = series.iter().filter(|s| s.issues.is_empty()).count();
    st.push_log(&format!(
        "/api/media/export/preview: {} series, {} issue(s) (ready {}/{})",
        series.len(),
        issues_total,
        series_ready,
        series.len()
    ));
    Ok(Json(json!({
        "series": series,
        "summary": {
            "seriesTotal": series.len(),
            "seriesReady": series_ready,
            "issuesTotal": issues_total,
            "byKind": by_kind,
        }
    })))
}

#[derive(Deserialize)]
pub struct ExportMediaReq {
    /// 缺省 = 全库（与 preview 契约一致）。
    #[serde(rename = "seriesIds", default)]
    series_ids: Option<Vec<i64>>,
    /// 导出包落盘目录（必须为空或不存在，避免覆盖用户数据）。
    #[serde(rename = "targetDir")]
    target_dir: String,
}

/// POST /api/media/export — EE 导出本体（byte-ownership P6）。
///
/// - 先走 `export_bundle` 内的完备性闸口：任何 issue 存在 → 422 + issue 清单
///   （前端据此把对话框复位到「补全问题」视图）。
/// - 目标目录非空 → 400；DB/IO/JSON 错误 → 500 并留痕。
/// - 导出是**复制**不是移动，库内字节保持不动。
pub async fn export_media(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ExportMediaReq>,
) -> Result<Response, ApiError> {
    if req.target_dir.trim().is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "targetDir is empty"));
    }
    let target = std::path::PathBuf::from(&req.target_dir);
    match st.store.export_bundle(req.series_ids.as_deref(), &target).await {
        Ok(r) => Ok(Json(json!(r)).into_response()),
        Err(BundleError::NotReady(reports)) => {
            // 不复用 ApiError：需要把 issue 清单一并回传，让前端复位到补全视图。
            let body = json!({
                "error": "export not ready: some series have missing bytes/description/image",
                "issues": reports,
            });
            Ok((StatusCode::UNPROCESSABLE_ENTITY, Json(body)).into_response())
        }
        Err(BundleError::BadTarget(m)) => {
            Err(ApiError::new(StatusCode::BAD_REQUEST, &m))
        }
        Err(other) => {
            st.push_log(&format!("/api/media/export failed: {other}"));
            Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &other.to_string()))
        }
    }
}

/// `POST /api/media/organize/preview` — 批量整理**预览**（D24-A / BUG-311，只读）。
///
/// 逐条渲染模板 → 目标路径（旧路径→新路径、冲突、非法字符清洗）→ 返回全表 diff。
/// **不碰磁盘**（除 `metadata` 探测），可随意重复调用。
pub async fn organize_preview(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::organize::OrganizeRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::organize::plan(&st.store, &req)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, &e))?;
    st.push_log(&format!(
        "/api/media/organize/preview: {} item(s), template={:?}",
        report.rows.len(),
        req.template
    ));
    Ok(Json(json!(report)))
}

/// `POST /api/media/organize/apply` — 批量整理**执行**（D24-A / BUG-311）。
///
/// 按 `preview` 的同一份计划落盘：同卷硬链接 / 跨卷副本；目标已就位则跳过（幂等）；
/// 重名加序号（不覆盖）。产物登记为「外部发布路径」。
pub async fn organize_apply(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::organize::OrganizeRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::organize::apply(&st.store, &req)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, &e))?;
    st.push_log(&format!(
        "/api/media/organize/apply: {} written, {} failed of {}",
        report.summary.written, report.summary.failed, report.summary.total
    ));
    Ok(Json(json!(report)))
}

/// `GET /api/media/organize/presets` — 整理模板预设（前端下拉用）。
pub async fn organize_presets() -> impl IntoResponse {
    Json(json!({ "presets": crate::organize::preset_templates() }))
}

/// `POST /api/media/organize/series/preview` — **剧集级**整理预览（BUG-469，只读）。
///
/// 以一部剧为单位、按资产类型分派（视频 / 图片 / 文字各自子模板）；
/// 预览行带 `assetType` 供前端分组。不碰磁盘（除 metadata 探测）。
pub async fn organize_series_preview(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::organize::SeriesOrganizeRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::organize::plan_series(&st.store, &req)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, &e))?;
    st.push_log(&format!(
        "/api/media/organize/series/preview: series={} rows={} (video/img/text)",
        req.series_id,
        report.rows.len()
    ));
    Ok(Json(json!(report)))
}

/// `POST /api/media/organize/series/apply` — **剧集级**整理执行（BUG-469）。
///
/// link/copy 行走条目级同一套红线（不改 blob / 幂等 / 同名加序号）；
/// 文字组落 `metadata.json`（派生数据，内容一致 ⇒ skip，不一致 ⇒ 覆盖）。
pub async fn organize_series_apply(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::organize::SeriesOrganizeRequest>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::organize::apply_series(&st.store, &req)
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, &e))?;
    st.push_log(&format!(
        "/api/media/organize/series/apply: series={} written={} failed={}",
        req.series_id, report.summary.written, report.summary.failed
    ));
    Ok(Json(json!(report)))
}

// ── BUG-1120：媒体库整理（库内数据治理，与上面发布层 organize 严格区分）──

fn library_organize_err(e: crate::library_organize::OrganizeError) -> ApiError {
    let status = StatusCode::from_u16(e.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    ApiError::new(status, e.message())
}

/// `POST /api/media/library/organize/preview` —— **只读**预览，忽略 `planHash`。
pub async fn library_organize_preview(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::library_organize::LibraryOrganizeReq>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::library_organize::preview(&st.store, &req)
        .await
        .map_err(library_organize_err)?;
    st.push_log(&format!(
        "/api/media/library/organize/preview: {} series, {} episode(s), hash={}",
        report.summary.series_before, report.summary.episode_count_before, report.plan_hash
    ));
    Ok(Json(json!(report)))
}

/// `POST /api/media/library/organize/apply` —— 单事务执行；planHash 不一致 ⇒ 409。
pub async fn library_organize_apply(
    State(st): State<Arc<AppState>>,
    Json(req): Json<crate::library_organize::LibraryOrganizeReq>,
) -> Result<impl IntoResponse, ApiError> {
    let report = crate::library_organize::apply(&st.store, &req)
        .await
        .map_err(library_organize_err)?;
    st.push_log(&format!(
        "/api/media/library/organize/apply: source={} → target={}, added={}, skipped={}, snapshot={}",
        report.summary.series_before - 1,
        report.target.series_id,
        report.merged_added.unwrap_or_default(),
        report.merged_skipped.unwrap_or_default(),
        report.snapshot_id.clone().unwrap_or_default()
    ));
    Ok(Json(json!(report)))
}

/// `GET /api/media/library/organize/snapshot/:id` —— 只读恢复记录（不做一键 undo）。
pub async fn library_organize_snapshot(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    let payload = crate::library_organize::snapshot(&st.store, &id)
        .await
        .map_err(library_organize_err)?;
    Ok(Json(payload))
}

/// BUG-1160：把本地字节归仓到 `<download_root>/.blobs/ab/cd/<hash>` —— 新入库与
/// 存量迁移**共用**这一处，杜绝两条存储范式。
///
/// 与 D24-A 的 TG 归仓同款：先算/复用内容 hash，把源字节 copy 到 blob（跨卷安全、
/// 同 hash 已存在则不覆盖），再用 `backfill_item_bytes_with_blob` 一次事务写
/// `file_path` + `content_hash` + blob 引用计数。任何一步失败都**保留原路径**，
/// 由调用方决定是否退回只记 hash（BUG-420 旧语义）。
///
/// 返回 `(hash, blob路径字符串, 字节数)`；`file_path` 已是 blob 内路径时跳过搬运、
/// 只补引用计数（幂等）。
async fn house_local_item_bytes(
    st: &Arc<AppState>,
    id: i64,
    src_path: &str,
    hash: Option<&str>,
) -> std::io::Result<(String, String, i64)> {
    let pb = std::path::PathBuf::from(src_path);
    let already = crate::blob::is_blob_path(&pb);
    let pb_for_hash = pb.clone();
    let h = match hash {
        Some(h) if h.len() >= 4 => h.to_string(),
        _ => tokio::task::spawn_blocking(move || crate::blob::hash_file(&pb_for_hash))
            .await
            .map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::Other, format!("join: {e}"))
            })??,
    };
    let download_root = st.store.download_root().await;
    let blob = crate::blob::blob_path(&download_root, &h);
    let (src, dst, root) = (pb, blob.clone(), download_root.clone());
    let size = tokio::task::spawn_blocking(move || -> std::io::Result<i64> {
        if !already && !dst.exists() {
            if let Some(parent) = dst.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let tmp = crate::blob::tmp_path(&root);
            std::fs::copy(&src, &tmp)?;
            // rename 失败（跨卷/占用）时 tmp 留在 _tmp 区，被 BUG-846 策略管理，
            // 不影响源字节；下次归仓重试会再算一份 tmp。
            std::fs::rename(&tmp, &dst)?;
        }
        Ok(std::fs::metadata(&dst).map(|m| m.len() as i64).unwrap_or(0))
    })
    .await
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("join: {e}")))??;
    let blob_str = orig_core::paths::to_wire(&blob);
    // 一次事务：release 旧 hash → acquire 新 hash → 写 file_path/hash/cache_status。
    let _ = st
        .store
        .backfill_item_bytes_with_blob(id, &blob_str, None, &h, size)
        .await;
    Ok((h, blob_str, size))
}

/// 导入请求体：批量条目（本地路径或 TG 引用）。
#[derive(Deserialize)]
pub struct ImportReq {
    items: Vec<ImportItem>,
}
#[derive(Deserialize)]
pub struct ImportItem {
    /// 绝对路径（本地导入）。
    path: Option<String>,
    /// TG 引用：`"<chat_id>:<message_id>"`。
    #[serde(rename = "ref")]
    tg_ref: Option<String>,
    /// source：local（默认）/ tg。
    source: Option<String>,
    title: Option<String>,
    /// 介绍（缺省时由 title/caption 切分推导 —— 见 `import_media_items`）。
    description: Option<String>,
    kind: Option<String>,
    /// ②c：该条目的内容类型（批量导入时由前端下拉给出该批默认值）。
    /// camelCase 手动映射 —— 本结构没有 `rename_all`，`contentType` 不会自动落到 snake_case 字段。
    #[serde(rename = "contentType")]
    content_type: Option<String>,
    size: Option<i64>,
    duration: Option<i64>,
}

/// `POST /api/media/items` — 批量导入（按 source+ref 幂等，重复导入不产生副本）。
pub async fn import_media_items(
    State(st): State<Arc<AppState>>,
    Json(body): Json<ImportReq>,
) -> Result<impl IntoResponse, ApiError> {
    // ②c / BUG-1283：整批先校验，非法或**已禁用**类型直接 422 —— 不允许「前几条入库
    // 成功、后几条写脏值」的半截状态，也不静默兜底。真源是表 enabled，与 PATCH / 入库同尺。
    {
        let allowed = st
            .store
            .enabled_content_type_codes()
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        for it in &body.items {
            validate_ingest_content_type_with(it.content_type.as_deref(), &allowed)?;
        }
    }
    let mut ids = Vec::new();
    for it in body.items {
        let source = it.source.clone().unwrap_or_else(|| "local".to_string());
        let (ref_key, path, title, kind, size) = if source == "tg" {
            let r = match it.tg_ref.clone() {
                Some(r) => r,
                None => continue,
            };
            // BUG-154：TG 引用 `"<chat_id>:<message_id>"` 是**内部标识**，不是标题。
            // 调用方没给 title 时此前落的就是它 → 展示层看到 `#<itemId>` 式的兜底。
            // 改为空串：真正的标题由下方「以流水 caption 为准」的服务端切分产出；
            // caption 也空则如实为空（与 `import_cached_file` 同一裁定）。
            (
                r.clone(),
                None,
                it.title.clone().unwrap_or_default(),
                it.kind.clone().unwrap_or_else(|| "file".to_string()),
                it.size,
            )
        } else {
            let p = match it.path.clone() {
                Some(p) => p,
                None => continue,
            };
            let name = std::path::Path::new(&p)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            let ext = std::path::Path::new(&p)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            let kind = it
                .kind
                .clone()
                .or_else(|| classify_ext(&ext).map(str::to_string))
                .unwrap_or_else(|| "file".to_string());
            let size = it.size.or_else(|| std::fs::metadata(&p).ok().map(|m| m.len() as i64));
            (p.clone(), Some(p), it.title.clone().unwrap_or(name), kind, size)
        };
        // 文本切分**在服务端收口**：TG 条目以流水里的原始 caption 为准（服务端是唯一真相源），
        // 调用方传来的 title 只作兜底。此前是让调用方自己决定 —— 侧栏「加入媒体库」
        // 直接把整段 caption 当 title 传进来，条目于是只有一坨原文、没有介绍位。
        // 现在任何入口都产出「标题 + 介绍」两栏，规则只此一处。
        let (title, description) = {
            let derived = if source == "tg" {
                match parse_tg_ref(&ref_key) {
                    Some((chat, msg)) => st.store.first_caption(chat, &[msg]).await.ok().flatten(),
                    None => None,
                }
            } else {
                None
            };
            let text = derived.unwrap_or(title);
            let (t, d) = split_caption(&text);
            (t.unwrap_or(text), it.description.clone().or(d))
        };
        let id = st
            .store
            .upsert_media_item(
                &source,
                &ref_key,
                &title,
                &kind,
                path.as_deref(),
                size,
                it.duration,
                description.as_deref(),
            )
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        // BUG-420 + BUG-1160：本地导入的条目**当场**算内容 hash 并把字节**归仓到
        // `<download_root>/.blobs/ab/cd/<hash>`。旧实现只写 content_hash、不搬字节，
        // `file_path` 仍指调用方给的绝对路径（实测 stream-ingest 的 30 条指向插件
        // output 目录，`.blobs` 里 30/30 全缺）——形成 `.blobs/hash` 之外的第二条
        // 运行存储路径，违反统一存储铁律。归仓与 TG 路径同款：
        // `backfill_item_bytes_with_blob` 一次事务写 file_path + content_hash +
        // blob 引用计数；搬运用 copy 后再改路径，任何一步失败都保留原路径（可重试）。
        if source != "tg" {
            if let Some(p) = path.as_deref() {
                if let Err(e) = house_local_item_bytes(&st, id, p, None).await {
                    // 归仓失败（源读不到/磁盘错误）→ 退化为 BUG-420 旧语义：只算
                    // content_hash、保留原 file_path，供下次回填/人工排查，不阻断导入。
                    let pb = std::path::PathBuf::from(p);
                    if let Ok(h) = tokio::task::spawn_blocking(move || crate::blob::hash_file(&pb))
                        .await
                        .unwrap_or_else(|join| {
                            Err(std::io::Error::new(
                                std::io::ErrorKind::Other,
                                format!("join: {join}"),
                            ))
                        })
                    {
                        let _ = st.store.set_item_content_hash(id, &h).await;
                    }
                    st.push_log(&format!(
                        "/api/media/items: BUG-1160 house item {id} failed ({e}), kept original path"
                    ));
                }
            }
        }
        // ②c：入库即落内容类型（不写则 DEFAULT 'main'）。走既有 PATCH 写路径，
        // 其余字段由 `update_media_item` 用 existing 兜底，不会被这步覆盖。
        if let Some(ct) = it.content_type.clone() {
            let _ = st
                .store
                .update_media_item(
                    id,
                    &crate::media::ItemPatch {
                        content_type: Some(ct),
                        ..Default::default()
                    },
                )
                .await;
        }
        ids.push(id);
    }
    st.push_log(&format!("/api/media/items imported {} item(s)", ids.len()));
    // BUG-304 / D18（用户 2026-10-14 拍板）：导入即成剧 —— 一次导入就是一个
    // 单集剧集（用户口径「视频 = 剧集」的直接翻译）。此前导入路径只
    // `upsert_media_item`，local 条目永远拿不到剧集归属（实测 58 条全有字节、
    // 全无剧），只能等下次进程启动时的自愈补——那期间它们又是「未归档」。
    // 幂等键与启动自愈同一把（`item:{id}` / tg 组键），重复导入不裂剧集。
    // 失败不阻断导入响应（与 BUG-246「登记失败不阻断入队」同口径）。
    match st.store.file_items_into_series(&ids).await {
        Ok((created, attached)) => {
            st.push_log(&format!(
                "/api/media/items: BUG-304 auto-filed {attached} item(s) into {created} new series"
            ));
        }
        Err(e) => {
            st.push_log(&format!(
                "/api/media/items: BUG-304 auto-file failed (non-fatal): {e}"
            ));
        }
    }
    Ok(Json(json!({"ids": ids, "count": ids.len()})))
}

#[derive(Deserialize)]
pub struct ByRefQuery {
    source: String,
    #[serde(rename = "ref")]
    ref_key: String,
}

/// BUG-241 Priority 2：批量 by-ref 的查询参数（`refs` = 逗号分隔的 `chat:msg` 列表）。
#[derive(Deserialize)]
pub struct ByRefsQuery {
    source: String,
    refs: String,
    /// 2026-12-11：附带水印标识摘要（new/black/white/middle），供 TG 行显示徽标。
    #[serde(default, rename = "withWatermark")]
    with_watermark: bool,
}

/// `GET /api/media/items/by-ref?source=tg&ref=<chat>:<msg>` — 按 (source,ref) 查条目。
/// BUG-049：前端据此判断图片是否已入库（已入库显「已入库」，否则给「加入媒体库」）。
pub async fn media_item_by_ref(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ByRefQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let id = st
        .store
        .item_id_by_ref(&q.source, &q.ref_key)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({ "id": id })))
}

/// `GET /api/media/items/by-refs?source=tg&refs=<r1>,<r2>,…` — 批量按 (source,ref) 查条目。
///
/// BUG-241 Priority 2：TG 面板此前对每张未见过的图片各发一次 `by-ref`（逐条 N+1，
/// 实测首屏 54 次）；此端点**一个请求**覆盖全部 ref，返回 `{ ids: { ref: id } }`
/// （未入库的 ref 不出现）。前端据此消除 N+1。
///
/// BUG-1165：响应增返 `kinds: { ref: media_item.kind }`。重归按 kind 分流必须用
/// **落库真源**，不能用 TG 消息 type —— 消息标 video 而落库是 photo 的历史错配
/// 会把 photo 送进 video-only 槽位触发 422。`ids` 保留不动，老前端无感。
pub async fn media_item_by_refs(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ByRefsQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let refs: Vec<String> = q
        .refs
        .split(',')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    let rows = st
        .store
        .item_kinds_by_refs(&q.source, &refs)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let mut ids = serde_json::Map::new();
    let mut kinds = serde_json::Map::new();
    for (r, (id, kind)) in &rows {
        ids.insert(r.clone(), json!(id));
        kinds.insert(r.clone(), json!(kind));
    }
    // 2026-12-11 终局裁定 #39/#40：TG 入库行水印标记**只有一个真源** =
    // `media_item.watermark_verdict`（0 未标注 / 1 正常 / 2 脏水印）。
    // 名单（黑/白/中间）是配置，不是标记；new/黑/白/中间分类徽标全部撤销。
    // 一个请求带出全部 refs 的 verdict，避免前端 N+1。未入库的 ref 不出现（不误报正常）。
    let mut watermarks = serde_json::Map::new();
    if q.with_watermark && !rows.is_empty() {
        for (r, (id, _kind)) in &rows {
            let mut vr = st
                .store
                .conn
                .query(
                    "SELECT watermark_verdict FROM media_item WHERE id = ?1",
                    params![id],
                )
                .await
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
            let verdict = match vr.next().await {
                Ok(Some(row)) => row.get::<i64>(0).unwrap_or(crate::media::WATERMARK_VERDICT_UNKNOWN),
                _ => crate::media::WATERMARK_VERDICT_UNKNOWN,
            };
            watermarks.insert(r.clone(), json!({ "verdict": verdict }));
        }
    }
    Ok(Json(json!({ "ids": ids, "kinds": kinds, "watermarks": watermarks })))
}

/// `GET /api/media/items/:id`
pub async fn get_media_item(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    match item {
        Some(i) => Ok(Json(json!(i))),
        None => Err(ApiError::new(StatusCode::NOT_FOUND, "media item not found")),
    }
}

/// `PATCH /api/media/items/:id` — 改标题/封面/时长/尺寸/类型。
pub async fn patch_media_item(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<ItemPatch>,
) -> Result<impl IntoResponse, ApiError> {
    // 空标题显式拒绝（422），而不是静默当作「不改」：标题是条目主标识，客户端发空值
    // 一定是 bug，报出来才能被发现。数据侧另有一道防线（store 不会把空写成空串）。
    if let Some(t) = body.title.as_deref() {
        if t.trim().is_empty() {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "title must not be empty",
            ));
        }
    }
    // ②c / BUG-1283：内容类型强校验，真源改为表 `media_content_type.enabled`。
    // **只在本次确实改 content_type 时校验** —— 存量禁用类型的条目改标题等字段仍允许
    // （「禁用只拦新写入、存量永远可读」的用户裁定），不让脏值进列。
    if let Some(ct) = body.content_type.as_deref() {
        let allowed = st
            .store
            .enabled_content_type_codes()
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        validate_ingest_content_type_with(Some(ct), &allowed)?;
    }
    // BUG-1085：三态判定强校验，非法值不得进列（「未知/原厂/脏」以外不可表达）。
    if let Some(v) = body.watermark_verdict {
        if !crate::media::is_valid_watermark_verdict(v) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "watermarkVerdict must be one of: 0 (unknown), 1 (original), 2 (dirty)",
            ));
        }
    }
    let ok = st
        .store
        .update_media_item(id, &body)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "media item not found"));
    }
    // BUG-1350：verdict / height 是选主输入；变更后只重算引用该条目的集。
    // 人工标记本身绝不写主位之外的状态，locked 集由底层短路。
    let mut body_out = json!({"ok": true});
    if body.watermark_verdict.is_some() || body.height.is_some() {
        let picked = st
            .store
            .auto_pick_primary_for_item(id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        body_out["primaryPicked"] = json!(picked);
    }
    Ok(Json(body_out))
}

/// `DELETE /api/media/items/:id` — 从资料库移除（唯一清理链：**连字节一起删**）。
///
/// 只删**下载目录内**的字节（缓存自己产出的）；导入/扫描进来的外部文件不在下载
/// 目录内，永不删除——那些是用户自己的文件，不是缓存。
/// 修 BUG-051：此前只复位 TG 标记、不删文件，留下孤儿文件。
/// 修 BUG-135：两处失败**不再被 `let _ =` 吞掉**——BUG-109 已裁定「必须如实报错」，
/// 同仓 `cache::reset_tg_flag` 就是按这条规则写的，本函数此前与它自相矛盾：
/// - 清 TG `downloaded` 失败 → **中止**删除并 500。它失败会让条目被下次同步「复活」，
///   删除等于没删；「删了又回来」这个错误状态不允许存在，宁可报错也不能假装成功。
/// - 删字节失败 → **不中止**（用户意图优先；残留字节有兜底回收通道
///   `POST /api/cache/clear` + body `{"scope":"orphan"}`），但必须 warn 留痕（含路径与 io::Error）
///   并在响应里如实带 `bytesRemoved:false` / `bytesError`。
/// 修 BUG-162：**先判标记、再删字节**。清 TG `downloaded` 标记是**第一个**可能中止的
/// 检查点，必须排在任何破坏性动作（`remove_file`）之前——否则一旦标记清不掉，函数
/// 返回 500 时字节已被删，而 500 文案却自称 `nothing was deleted`（自相矛盾，且中止点
/// 落在破坏性动作之后）。顺序对调后，500 分支下**盘上一个字节未删、DB 行也原封不动**，
/// 文案与事实一致。
/// 返回具体 `Json<Value>`（非 `impl IntoResponse`）：BUG-1087 的受控摘除端点要复用
/// 本函数并读取 `bytesRemoved` / `bytesError` 如实回传，抽象返回类型无法取字段。
pub async fn delete_media_item(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(delete_media_item_core(&st, id).await?))
}

/// BUG-1195：**唯一**的「删条目连字节」执行链内核，供单条删除与「删剧集连源」共用。
///
/// 禁止在剧集删除里复制一份等价 SQL —— 那会让 BUG-051/135/162 的纪律（先清 TG 标记、
/// 引用计数归零才 unlink、失败如实上报）出现第二份会漂移的实现。
pub(crate) async fn delete_media_item_core(
    st: &Arc<AppState>,
    id: i64,
) -> Result<serde_json::Value, ApiError> {
    // 先取出来：既用于「删字节 + 清 TG 缓存副本」，也用于**如实回报删了几条**。
    let existing = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // 字节面默认「没有要删的字节 / 字节已不在」：条目无路径、外部文件（永不删）
    // 都落在这一档，只有**真的删失败**才翻成 false。
    let mut bytes_removed = true;
    let mut bytes_error: Option<String> = None;
    if let Some(item) = &existing {
        // BUG-162：**先判标记、再删字节**。清 TG `downloaded` 标记是第一个可能中止的
        // 检查点，必须排在 `remove_file` 之前 —— 否则标记清不掉时，函数在字节已删之后
        // 才返回 500，与文案 `nothing was deleted` 自相矛盾（中止点在破坏性动作之后）。
        //
        // 双向联动（TG 来源条目）：删媒体库条目 → 同步清 TG 缓存副本。
        // 否则下次缓存 upsert（按 source+ref 幂等）会把条目"复活"，看起来像删不掉。
        // 复用 `cache::reset_tg_flag`（唯一实现，清字节那条链也用它）：**失败即中止**，
        // 与本文件此前吞掉失败的做法相反——留一个清不掉的 `downloaded` 标记，
        // 等于把「删了又回来」这个 bug 固化成数据。
        if !crate::cache::reset_tg_flag(st, &item.source, &item.ref_key).await {
            return Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!(
                    "cannot delete media item {id}: the tg downloaded flag could not be cleared \
                     (see server log), so the entry would reappear on the next sync; \
                     nothing was deleted"
                ),
            ));
        }
        // 标记已清除，才轮到破坏性动作：删**下载目录或库根内**的字节（外部文件永不删）。
        // P2 归仓字节在库根下（`file_path` 是库根相对路径），同样属本系统产出——
        // 删条目是唯一能带走它们的链（`cache/clear` 按 I3 对库根字节让路），漏掉
        // 这里就会留下无任何回收通道的孤儿。
        //
        // D24-A（BUG-309）：删条目 = **引用计数必减一次**（条目本身消失），字节则
        // 「删最后一个引用才回收」。`clear_item_bytes` 同处完成 release + 置空并回传
        // 是否归零；`Some(false)`（仍有其他条目共享）⇒ 字节必须留下，否则共享方变死链。
        let orphan = st
            .store
            .clear_item_bytes(id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        if let Some(p) = item.file_path.as_deref() {
            let dir = crate::cache::download_dir(st).await;
            let lib_root = st.store.library_root().await;
            let absolute = crate::cache::resolve_item_path(&lib_root, p);
            let absolute_str = absolute.to_string_lossy().into_owned();
            let owned = crate::cache::inside_dir(&dir, &absolute_str)
                || crate::cache::inside_dir(&lib_root, &absolute_str);
            // 无 hash（存量未纳入）或归零 ⇒ 可回收；仍有共享引用 ⇒ 留给别人。
            if owned && orphan.unwrap_or(true) {
                if let Err(e) = std::fs::remove_file(&absolute) {
                    // BUG-1375：NotFound = 字节本来就不在盘上，删除目标已达成（幂等）。
                    // 旧实现把 os error 2 也记成 bytesError ⇒ 用户看到「删除失败：系统
                    // 找不到指定的文件」，而来源其实已经摘除。只有真实 IO 错误才上报。
                    if e.kind() != std::io::ErrorKind::NotFound {
                        bytes_removed = false;
                        bytes_error = Some(e.to_string());
                        let msg = format!(
                            "delete_media_item: remove_file failed for {absolute_str} (item {id}): {e}; \
                             entry deleted anyway, bytes left behind \
                             (reclaim via POST /api/cache/clear with JSON body scope=orphan)"
                        );
                        tracing::warn!("{msg}");
                        st.push_log(&format!("WARN {msg}"));
                    }
                }
            }
        }
    }
    st.store
        .delete_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // `removed:0` = 这条本来就不存在（**幂等删除**，不报 404）。必须如实区分：
    // 一个恒真的 `{"ok": true}` 会让调用方无法判断「删掉了」还是「本来就没有」。
    let mut body = json!({
        "ok": true,
        "removed": if existing.is_some() { 1 } else { 0 },
        "bytesRemoved": bytes_removed,
    });
    // 只在真的删失败时带上原因：成功路径不带空字段，调用方无需判空串。
    if let Some(e) = bytes_error {
        body["bytesError"] = json!(e);
    }
    Ok(body)
}

/// 解析 TG 引用 `"<chat_id>:<message_id>"`（缓存即入库的 ref 约定）。
pub(crate) fn parse_tg_ref(r: &str) -> Option<(i64, i64)> {
    let (a, b) = r.split_once(':')?;
    Some((a.parse().ok()?, b.parse().ok()?))
}

/// 从 caption 的**标题行**里定位代表集号的那一段（BUG-152：剧集名 = 标题行去掉它）。
///
/// 返回 `Some((start, end))` = 集号段在 `title` 里的字节区间；无集号信号返回 `None`。
/// 调用方按 `[..start]` + `[end..]` 拼出剧名（见 [`normalized_series_name`]）。
///
/// 与 [`crate::media::parse_episode_range`] 共用同一套集号语法，但目的不同：那边只要
/// `(start, end)` 数字，这边要的是**可被剥掉的原文区间**。
///
/// 两步：
/// 1. **找锚点**（`#` / `EP` / `第`）：从左往右扫，命中锚点后吃掉紧跟的数字/连接符。
///    锚点是必需的 —— 剧名本身常含数字（`1990-2020 经典回顾`），没有锚点就无从区分
///    「集号」与「剧名里的数字」，宁可返回 `None` 也不误剥。
/// 2. **吃掉尾随噪声**：真实频道的 caption 惯例是「集号 + 推广文案」
///    （`… EP2 原档 内群抢先更新 连载中 ⭐⭐⭐`）。集号后面跟的往往不是剧名的一部分，
///    而是频道自带的宣传语与装饰符号，故一路吞到**下一个可能是剧名的片段**为止。
///
/// 已知取舍：第 2 步会吞掉集号之后的正文。这是刻意的 —— 集号是**归属信号**，它之后
/// 的文本属于「这一集」，而非「这部剧名」；保留它会让剧名随集数变化，重新引入
/// 本轮要修的非确定性。
fn episode_span(title: &str) -> Option<(usize, usize)> {
    let t = title.trim_end();
    // 锚点扫描：`EP`（大小写不敏感）/ `#` / `第` / 裸 `集`。
    for (idx, c) in t.char_indices() {
        let anchor_len = if c == '第' {
            c.len_utf8()
        } else if c == '#' {
            // BUG-156 交互：`#12` 是「行内孤立的 # 数字」集号标记
            // （同 `media::parse_episode_range` 形态 D），但 `#剧名` 的剧名**本身可以以
            // 数字开头**（`#18岁太奶奶驾到重整家族荣耀`）。两者的前缀在字面上完全一样，
            // 唯一的分界是**数字之后**：集号标记的数字是**独立 token**
            // （后面是空白/行尾），剧名的数字后面**紧跟文字**。
            // 因此这里要求 `#` 后的数字段必须被空白或行尾收尾；否则它不是集号锚点。
            if !hash_digits_are_standalone(t, idx) {
                continue;
            }
            c.len_utf8()
        } else if starts_with_ep(&t[idx..]) && ep_anchor_ok(t, idx) {
            // `EP` 是两字节前缀，锚点从 `idx + 2` 起算。
            2
        } else {
            continue;
        };
        let num_start = idx + anchor_len;
        // 锚点与数字之间允许空白：`EP 03` / `第 3-4 集`。
        let num_start = num_start + t[num_start..].len() - t[num_start..].trim_start().len();
        // 集号数字段：数字 + 连接符（含区间 `01-02`）。
        let digits_end = num_start
            + t[num_start..]
                .char_indices()
                .take_while(|(_, c)| is_ep_number_char(*c))
                .last()
                .map(|(i, c)| i + c.len_utf8())
                .unwrap_or(0);
        let has_digit = t[num_start..digits_end].chars().any(|c| c.is_ascii_digit());
        if !has_digit {
            continue;
        }
        return Some((idx, digits_end));
    }
    // 无 `EP`/`#`/`第` 锚点：再认一次「纯数字 + 集」的写法（`10-20集合集`、`1-2集`）。
    // 单独放在锚点扫描之后，是为了让带锚点的写法（信息更明确）优先。
    bare_episode_span(t)
}

/// `t` 中位置 `idx`（一个 `#`）之后是否跟着「**独立数字 token**」——即 `#12` 形态的
/// 集号标记（BUG-156 交互修正）。
///
/// - `#12` / `#12 后续` → 数字后是空白或行尾 → **是**集号标记；
/// - `#18岁太奶奶…` / `#《异世界男妓》` → 数字后紧跟文字（或根本没有数字）→ **不是**，
///   它是 `#剧名`，`#` 必须留给标题。
///
/// 与 [`crate::media::parse_episode_range`] 形态 D 同规矩（那里也是「行内孤立的 `#` 数字」）。
fn hash_digits_are_standalone(t: &str, idx: usize) -> bool {
    let after = &t[idx + 1..];
    let digits: usize = after
        .char_indices()
        .take_while(|(_, c)| c.is_ascii_digit())
        .last()
        .map(|(i, c)| i + c.len_utf8())
        .unwrap_or(0);
    if digits == 0 {
        return false;
    }
    // 数字之后必须是空白或行尾才算独立 token。
    match after[digits..].chars().next() {
        None => true,
        Some(c) => c.is_whitespace() || c.is_ascii_punctuation(),
    }
}

/// `10-20集合集` / `1-2集` 这类**没有显式锚点**的写法：数字段后紧跟 `集`。
///
/// 之所以敢认「裸数字 + 集」：`集` 字本身就出现在数字右侧，是强信号；
/// 而 `1990-2020 经典回顾` 这类剧名里的数字后面**没有** `集`，不会命中。
fn bare_episode_span(t: &str) -> Option<(usize, usize)> {
    for (i, c) in t.char_indices() {
        if !c.is_ascii_digit() {
            continue;
        }
        // 数字段起点：前一个字符不能是字母数字（避免切进 `2020` 的中间）。
        if t[..i]
            .chars()
            .next_back()
            .map(|p| p.is_alphanumeric())
            .unwrap_or(false)
        {
            continue;
        }
        let digits_end = i
            + t[i..]
                .char_indices()
                .take_while(|(_, c)| is_ep_number_char(*c))
                .last()
                .map(|(j, c)| j + c.len_utf8())
                .unwrap_or(0);
        // 数字段之后可带空白，然后必须是 `集`。
        let after = &t[digits_end..];
        let ws = after.len() - after.trim_start().len();
        if after[ws..].starts_with('集') {
            return Some((i, digits_end));
        }
    }
    None
}

/// `s` 是否以 `EP`/`ep`/`Ep` 开头，且其前一步（由调用方的锚点扫描保证）不是字母数字。
/// 调用方在 `t.char_indices()` 里逐字符扫描，故这里只需认「以 EP 打头」；
/// `XEP2` 之类会把锚点落在 `E` 上，需要再挡一层「前一字符非字母数字」（`C#` 式误判防护）。
fn starts_with_ep(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].eq_ignore_ascii_case(&b'e') && b[1].eq_ignore_ascii_case(&b'p')
}

/// 位置 `idx` 处的 `EP` 锚点是否可信：前一个字符不能是字母数字
/// （`XEP2`、`работа.ep2` 之类是剧名/单词的一部分，不是独立集号标记）。
fn ep_anchor_ok(t: &str, idx: usize) -> bool {
    match t[..idx].chars().next_back() {
        Some(c) => !c.is_alphanumeric(),
        None => true,
    }
}

/// 集号数字段允许的字符：数字与区间连接符。
fn is_ep_number_char(c: char) -> bool {
    c.is_ascii_digit() || matches!(c, '-' | '~' | '～' | '—')
}

/// 剧集名规范化（BUG-152）：标题行去掉代表集号的那一段。
///
/// **剧名 = 集号之前的全部内容** —— 这是 Telegram 频道 caption 的稳定惯例
/// （`剧名 EP2 推广文案`）。集号之后的文字属于「这一集」的推销语/状态标注
/// （`原档`、`内群抢先更新`、`连载中`、`集合集`），不是剧名的一部分；一旦保留，
/// 剧名就会随集数变化，重新引入本轮要修的非确定性。因此这里**丢弃集号之后的一切**。
///
/// 若整个标题行都是集号（剥完为空），回退为原文的 trim 版本 —— 调用方
/// （`run_one_cache_task`）对空结果另有「频道名 · 日期」兜底，这里不做第二个兜底。
///
/// `pub(crate)`：BUG-156 的防再发要求断言打在**生产调用链**
/// `normalized_series_name(split_caption(cap).0)` 上，测试在 `media.rs` 侧。
pub(crate) fn normalized_series_name(title_line: &str) -> String {
    match episode_span(title_line) {
        Some((start, _end)) => {
            let name = title_line[..start].trim();
            if name.is_empty() {
                // 形如 `EP01` / `第5集`：整行就是集号 —— 交给调用方兜底。
                String::new()
            } else {
                name.to_string()
            }
        }
        None => title_line.trim().to_string(),
    }
}

/// D22-A①（BUG-292/296/297）：episodic 组的**唯一幂等键**。
///
/// 首选**规范化剧名**（`tg:named:{chat}:{name}`）——同一部剧分批缓存（EP1-5 今天、
/// EP6-10 下周）只要剧名一致就落同一部，不再因「本次任务有没有带 `group_id`」而分裂。
/// 旧实现按 `task.group_id` 有无二选一（`tg:group:` / `tg:msgs:`），两次入库键不等 ⇒
/// 同一相册裂成两部（实测生产库 3→5 对，见 BUG-292）。
///
/// 剧名不可得（无 caption，或 caption 整行就是集号）时依次退化：相册 `group_id` →
/// 首条消息号。**退化路径不是主路径**：它只保证「没有剧名的相册」仍能归组，不参与
/// 正常追剧场景。
///
/// **不禁止同名**：键含 `chat_id`，跨频道同名各自成剧、同频道同名幂等同一部；
/// 误并（同频道同名实为两部）走人工「拆剧」，不做自动冲突弹窗（D22-A⑥）。
pub(crate) fn episodic_group_key(
    chat_id: i64,
    normalized_name: &str,
    group_id: Option<i64>,
    first_msg: i64,
) -> String {
    let name = normalized_name.trim();
    if !name.is_empty() {
        format!("tg:named:{chat_id}:{name}")
    } else if let Some(g) = group_id {
        format!("tg:group:{chat_id}:{g}")
    } else {
        format!("tg:msgs:{chat_id}:{first_msg}")
    }
}

#[derive(Deserialize)]
pub struct TagSetReq {
    #[serde(rename = "tagIds", default)]
    tag_ids: Vec<i64>,
}

pub async fn set_media_item_tags(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<TagSetReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_item_tags(id, &body.tag_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

/// BUG-1254（WM4）：来源行功能标记入口需要回读该 item 已挂的 tag。
/// 纯读 `media_item_tag`，与写端点同源；item 不存在返回空集合（不假装失败）。
pub async fn get_media_item_tags(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let tag_ids = st
        .store
        .get_item_tag_ids(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({ "tagIds": tag_ids })))
}

/// 单次响应体上限（8 MiB）：超出则只回一段 206，浏览器会继续发后续 Range。
/// 客户端显式闭区间 `bytes=S-E` 的单次回包上限（安全阀）。
const MAX_CHUNK: u64 = 64 * 1024 * 1024;

/// open-ended（`bytes=S-`，播放主路径）的单次回包块大小。
///
/// 取值经过 A/B 实测（`verify_shots/diag_raw_wire.cjs`，缓存禁用、关前后端同条件）：
/// `EOF` / `8MiB` / `32MiB` 三档在**请求数**与**线上冗余**上无显著差异
/// （18/28/20 次；6.2x/5.8x/6.4x 冗余），前端 `preload` 改成 `metadata` 同样无变化。
/// 那 6x 冗余来自 Chromium 对「快源 + 大文件 + 可拖」的固有投机预读
/// （双读线程各自预取 ~10MiB 后再自行 `ERR_ABORTED`，`loadstart=1` 证明与前端重建元素无关），
/// **不是服务端 Range 语义的缺陷**，因此不再为它调参。
///
/// 取 32MiB 不变的理由只有两条，与上面那组数字无关：
///   1. 响应有界 —— 拖一次进度条不会吐出 244MiB 的单体响应；
///   2. 如实 `Content-Range` 让浏览器把区间写进媒体缓存（配合 ETag 复用已取字节）。
const OPEN_CHUNK: u64 = 32 * 1024 * 1024;

/// 解析 `Range: bytes=start-end`（仅取首段，忽略多段）。
/// 解析 `bytes=` 区间，返回 `(start, end, open_ended)`。
/// `open_ended` 表示客户端请求的是 `bytes=S-`（到结尾），播放主路径即此形态。
fn media_parse_range(hdr: Option<&str>, total: u64) -> Option<(u64, u64, bool)> {
    let h = hdr?;
    let v = h.strip_prefix("bytes=")?;
    let first = v.split(',').next()?.trim();
    let mut parts = first.splitn(2, '-');
    let s = parts.next()?.trim();
    let e = parts.next()?.trim();
    if s.is_empty() {
        // `bytes=-N`：最后 N 字节
        let n: u64 = e.parse().ok()?;
        if n == 0 || n > total {
            return None;
        }
        Some((total - n, total - 1, false))
    } else {
        let start: u64 = s.parse().ok()?;
        if start >= total {
            return None;
        }
        let (end, open) = if e.is_empty() {
            (total - 1, true)
        } else {
            let e: u64 = e.parse().ok()?;
            (e.min(total - 1), false)
        };
        if end < start {
            return None;
        }
        Some((start, end, open))
    }
}

/// 内容域给出的**附件定位**（attachment locator）：这条内容的字节现在在哪。
///
/// 这是 BUG-117 的模块边界收口点。内容域（`media.rs` / 库行）只回答「字节在哪」，
/// **不负责取字节**，因此它不需要认识 grammers 类型、也不 import 传输域 —— 铁律
/// 「内容域不 import grammers 类型」得以保持。取字节是**路由层**的职责，由它调
/// 传输域代理。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RawLocator {
    /// 已落盘：库内规范路径（相对 = 库根相对），路由层解析后本地投递。
    LocalPath(String),
    /// 未落盘但来源是 Telegram：路由层凭坐标向传输域取**原图**。
    ///
    /// 只对 photo 给出：图片不落盘是产品既定行为（BUG-115/121 拍板「照片不下载」，
    /// 故 `file_path` 为空对图片是**常态**而非异常），此时原图只能在线取。
    TelegramPhoto {
        /// 传输域坐标：会话 id。
        chat_id: i64,
        /// 传输域坐标：消息 id。
        message_id: i64,
    },
    /// 既无本地字节，也无可回源来源：只能如实报「无字节」。
    Unavailable,
}

/// 解析一条库行的原图字节定位。**纯函数**：不碰传输域、不做 IO。
///
/// 判据只有一条：本地有字节就本地读；没有且来源是 TG 图片，就回源取原图。
/// 绝不因为「取不到原图」就退给缩略图 —— 那正是 BUG-117 的缺陷本体
/// （缩略图不是原图，静默顶替等于「查看原图」这条路根本不存在）。
fn resolve_raw_locator(
    item: &crate::media::MediaItem,
) -> RawLocator {
    if let Some(p) = item.file_path.clone().filter(|s| !s.trim().is_empty()) {
        return RawLocator::LocalPath(p);
    }
    // 只有 TG 来源能回源；本地/其它来源缺字节就是真缺，如实报缺。
    if item.source == "tg" && item.kind == "photo" {
        if let Some((chat_id, message_id)) = parse_tg_ref_coords(&item.ref_key) {
            return RawLocator::TelegramPhoto {
                chat_id,
                message_id,
            };
        }
    }
    RawLocator::Unavailable
}

/// `GET /api/media/items/:id/raw` — 按 id 流式读取原图字节，支持 HTTP Range（拖动进度必需）。
///
/// 两条投递路径共用同一套 Range / ETag / MIME 契约：
///
/// 1. **已落盘** → `serve_local_file`（与 TG 已缓存投递同一实现）；
/// 2. **未落盘的 TG 图片** → 向传输域取**原图**在线流（BUG-117）。
///
/// BUG-117 的两处修正，都落在这条分支上：
/// - **画质**：改取原图（`Client::media` → `Media::Photo`），不再取缩略图
///   （`Client::thumb`）。此前「查看原图」拿到的是 Telegram 缩略图。
/// - **越界**：缩略图代理从内容域**上移到路由层**（本函数），内容域只经
///   [`resolve_raw_locator`] 返回定位，不再直接调用传输域。
///
/// 原图取不到时**如实报错**并留痕，绝不静默给一张缩略图充数。
#[derive(Deserialize)]
pub struct ThumbQuery {
    /// 目标宽度（像素）；高度按比例。缺省 320，夹在 48..=1024。
    w: Option<u32>,
}

/// 缩略图响应头（与 `/raw` 的差异：这里允许浏览器缓存一天，因为它是**派生字节**，
/// 原图不变则缩略图不变）。
fn thumb_response(bytes: Vec<u8>) -> Response {
    let mut res = Response::new(axum::body::Body::from(bytes));
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    res
}

// ---- BUG-657B：进度条位置帧雪碧图（悬停看帧选位，替代「±10s 盲猜」） ----

/// 雪碧图清单（`GET /api/media/items/:id/sprite` 的响应体）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SpriteManifest {
    ready: bool,
    /// 雪碧图图片地址（`?ver=<content_key>` 供浏览器缓存键）。
    image: String,
    /// 采样间隔（秒）：`fps=1/interval`，第 n 格对应内容时间 `n*interval`。
    interval: i64,
    /// 网格：固定 10 列，行数 = ceil(count/10)。
    cols: u32,
    rows: u32,
    count: u32,
    tile_w: u32,
    tile_h: u32,
    duration: i64,
}

// ---- BUG-1230：水印候选时间判据（纯计算，判据脚本直读常量） ----
// 判据由用户 2026-12-02 定死：水印=长时间存在、字幕=短期出现；
// 原厂/第三方 100% 人工判，机器不写 verdict（规格 §6.1）。

/// 持续秒阈值：一簇文字首末命中至少跨多少秒才算「长时间存在」（A 裁定保留）。
pub const WATERMARK_T_MIN_SEC: i64 = 30;
/// 覆盖率阈值：仅作 DB 证据列兼容保留，**不再是准入条件**。
/// 2026-12-11 A 裁定：OCR 对角落艺术字的逐帧命中率天然低（实测 5/100），
/// 用 coverage>=0.6 会把真水印全滤掉 ⇒ 链路不可用。改用「命中帧数 + 时间跨度」。
pub const WATERMARK_C_MIN: f64 = 0.6;
/// 归并后一簇至少命中多少帧才准入（替代 coverage>=0.6）。
pub const WATERMARK_MIN_HITS: usize = 2;
/// OCR 最小文字长度：滤掉噪点单字。
pub const WATERMARK_MIN_TEXT_LEN: usize = 2;

/// 一簇跨格命中的时间证据。纯值对象，便于单测与静态判据读取。
#[derive(Debug, Clone, PartialEq)]
pub struct WatermarkSpan {
    pub first_t: i64,
    pub last_t: i64,
    pub span_sec: i64,
    /// DB 证据列兼容保留；不参与准入。
    pub coverage: f64,
    /// 归并后命中帧数，参与准入（A 裁定）。
    pub frame_count: usize,
}

/// 时间判据（规格 §6.1）：`firstT=min(index)*interval`、`lastT=max(index)*interval`、
/// `spanSec=lastT-firstT`、`coverage=命中格数/count`；入选需同时满足
/// `spanSec>=T_min && coverage>=C_min`。短期字幕/片尾滚动字 span 短、coverage 低 ⇒ 排除。
///
/// 纯函数：不读文件、不 spawn ffmpeg、不碰 DB（I2）。OCR 文字长度过滤在调用方做。
pub fn watermark_span(frame_indices: &[u32], interval: i64, count: u32) -> Option<WatermarkSpan> {
    if frame_indices.is_empty() || count == 0 || interval <= 0 {
        return None
    }
    let first = *frame_indices.iter().min()?;
    let last = *frame_indices.iter().max()?;
    let first_t = (first as i64) * interval;
    let last_t = (last as i64) * interval;
    Some(WatermarkSpan {
        first_t,
        last_t,
        span_sec: last_t - first_t,
        coverage: frame_indices.len() as f64 / count as f64,
        frame_count: frame_indices.len(),
    })
}

/// 候选是否入选：最小文字长度 + 归并后命中帧数 + 首末跨度（A 裁定，2026-12-11）。
/// coverage 不再参与准入：OCR 对角落艺术字逐帧命中率低，但水印在画面上持续存在，
/// 「命中≥2 帧且跨≥30s」才是「长时间存在」的正确代理。机器到此为止，不判原厂/第三方。
pub fn watermark_candidate_admits(span: &WatermarkSpan, text: &str) -> bool {
    let text_len = text.trim().chars().count();
    text_len >= WATERMARK_MIN_TEXT_LEN
        && span.frame_count >= WATERMARK_MIN_HITS
        && span.span_sec >= WATERMARK_T_MIN_SEC
}

/// OCR 文字归一化：ASCII 大小写折叠 + 去标点/空白，只留字母数字与 CJK。
/// 纯函数，供变体归并使用（判据可脱离 OCR 单测）。
pub fn watermark_text_key(text: &str) -> Vec<char> {
    text.chars()
        .filter(|c| c.is_ascii_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c))
        .map(|c| if c.is_ascii_uppercase() { c.to_ascii_lowercase() } else { c })
        .collect()
}

/// 最长公共子序列长度（纯函数）。两串变体判断的核心度量。
fn lcs_len(a: &[char], b: &[char]) -> usize {
    let mut prev = vec![0usize; b.len() + 1];
    for ca in a {
        let mut cur = vec![0usize; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            cur[j + 1] = if ca == cb { prev[j] + 1 } else { prev[j + 1].max(cur[j]) };
        }
        prev = cur;
    }
    prev[b.len()]
}

/// 同一水印的 OCR 变体判定：归一化后 LCS / 较长串 >= 0.5 视为同一文字。
/// 实测可归并 yeguodj.com↔yeguodpcom↔yeguodj.、野栗短剧↔野栗天茸剧；
/// 不同水印（HUANGHUO.TV vs yeguodj.com）LCS 比例远低于阈值，不会误并。
pub fn watermark_text_similar(a: &str, b: &str) -> bool {
    let ka = watermark_text_key(a);
    let kb = watermark_text_key(b);
    if ka.is_empty() || kb.is_empty() {
        return false
    }
    let longest = ka.len().max(kb.len());
    lcs_len(&ka, &kb) as f64 / longest as f64 >= 0.5
}

/// 每条目雪碧图的进程内生成锁（悬停首请求可能同时到达，避免并发起 ffmpeg 风暴）。
static SPRITE_LOCKS: std::sync::LazyLock<
    tokio::sync::Mutex<std::collections::HashMap<i64, std::sync::Arc<tokio::sync::Mutex<()>>>>,
> = std::sync::LazyLock::new(|| tokio::sync::Mutex::new(std::collections::HashMap::new()));

/// 雪碧图目录：`<download_root>/.orighub/sprites`（与 proxies 同级，同为可再生产物）。
pub async fn sprite_dir(st: &AppState) -> std::path::PathBuf {
    let pd = st.store.proxy_dir().await;
    pd.parent()
        .map(|p| p.join("sprites"))
        .unwrap_or_else(|| pd.join("../sprites"))
}

// ---- BUG-1302：媒体库预览图质量配置（唯一真源） ----

/// 媒体库预览图生成参数。默认值 BL8：768 / 4 / 88 / 4。
///
/// 为什么把长边从 BUG-1301 的 384 提到 768：水印检测插件读的是同一张雪碧图的格，
/// 384×216 格里水印字高只有 ~12px，PP-OCRv5 的 rec 固定输入高 48px，要把 12px
/// 拉到 48px 等于凭空造细节，实测 `黄豆魔改短剧` → `简豆隔改短期`。768×432 格
/// （ffmpeg q4 真产物）实测读回 `黄豆魔改短剧` + `hddj30.com`。256/384/512/768
/// 四个档位本来就是设置允许值，768 是其中唯一满足 OCR 的最小档。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaPreviewSettings {
    pub tile_long: u32,
    pub sprite_quality: u8,
    pub poster_quality: u8,
    pub interval_min_secs: i64,
    pub ffmpeg_enabled: bool,
    pub ffmpeg_available: bool,
}

impl Default for MediaPreviewSettings {
    fn default() -> Self {
        Self {
            tile_long: 768,
            sprite_quality: 4,
            poster_quality: 88,
            interval_min_secs: 4,
            ffmpeg_enabled: true,
            ffmpeg_available: true,
        }
    }
}

impl MediaPreviewSettings {
    pub fn configurable(&self) -> bool {
        self.ffmpeg_enabled && self.ffmpeg_available
    }

    pub fn as_json(&self) -> serde_json::Value {
        serde_json::json!({
            "ffmpegEnabled": self.ffmpeg_enabled,
            "ffmpegAvailable": self.ffmpeg_available,
            "configurable": self.configurable(),
            "tileLong": self.tile_long,
            "spriteQuality": self.sprite_quality,
            "posterQuality": self.poster_quality,
            "intervalMinSecs": self.interval_min_secs,
        })
    }
}

/// 产物版本基线。BUG-1301 的 v4 是基线；BUG-1302 把四项参数拼进文件键，
/// 配置一改旧 jpg/json/poster.done 立即不再命中，不需要手动清缓存。
pub const SPRITE_BASE_REV: &str = "v4";

pub fn sprite_rev_of(s: &MediaPreviewSettings) -> String {
    format!(
        "{}-{}-{}-{}-{}",
        SPRITE_BASE_REV, s.tile_long, s.sprite_quality, s.poster_quality, s.interval_min_secs
    )
}

fn parse_u32_setting(raw: Option<String>, default: u32) -> u32 {
    raw.and_then(|v| v.trim().parse::<u32>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(default)
}

fn parse_u8_setting(raw: Option<String>, default: u8) -> u8 {
    raw.and_then(|v| v.trim().parse::<u8>().ok())
        .unwrap_or(default)
}

/// 读配置真源：app_setting > BUG-1301 默认值；ffmpeg 状态来自同一解析链。
pub async fn read_media_preview_settings(st: &AppState) -> MediaPreviewSettings {
    let ff = read_ffmpeg_settings(&st.store).await;
    let ffmpeg_available =
        resolve_ffmpeg_tool_from(ff.manual_path.as_deref(), &st.store.data_dir()).is_some();
    MediaPreviewSettings {
        tile_long: parse_u32_setting(
            st.store.get_setting("media.preview.tile_long").await.ok().flatten(),
            768,
        ),
        sprite_quality: parse_u8_setting(
            st.store.get_setting("media.preview.sprite_quality").await.ok().flatten(),
            4,
        ),
        poster_quality: parse_u8_setting(
            st.store.get_setting("media.preview.poster_quality").await.ok().flatten(),
            88,
        ),
        interval_min_secs: st
            .store
            .get_setting("media.preview.interval_min_secs")
            .await
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<i64>().ok())
            .filter(|v| (2..=30).contains(v))
            .unwrap_or(4),
        ffmpeg_enabled: ff.enabled,
        ffmpeg_available,
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaPreviewSettingsPatch {
    tile_long: Option<u32>,
    sprite_quality: Option<u8>,
    poster_quality: Option<u8>,
    interval_min_secs: Option<i64>,
}

/// 纯校验：配置范围错一律 422，不静默夹到合法值（否则界面显示与生效值分裂）。
pub fn normalize_media_preview_patch(
    patch: MediaPreviewSettingsPatch,
) -> Result<Vec<(&'static str, String)>, String> {
    let mut out = Vec::new();
    if let Some(v) = patch.tile_long {
        if !matches!(v, 256 | 384 | 512 | 768) {
            return Err("tileLong must be 256 | 384 | 512 | 768".to_string());
        }
        out.push(("media.preview.tile_long", v.to_string()));
    }
    if let Some(v) = patch.sprite_quality {
        if !(2..=6).contains(&v) {
            return Err("spriteQuality must be 2..=6".to_string());
        }
        out.push(("media.preview.sprite_quality", v.to_string()));
    }
    if let Some(v) = patch.poster_quality {
        if !matches!(v, 75 | 88 | 92 | 95) {
            return Err("posterQuality must be 75 | 88 | 92 | 95".to_string());
        }
        out.push(("media.preview.poster_quality", v.to_string()));
    }
    if let Some(v) = patch.interval_min_secs {
        if !(2..=30).contains(&v) {
            return Err("intervalMinSecs must be 2..=30".to_string());
        }
        out.push(("media.preview.interval_min_secs", v.to_string()));
    }
    Ok(out)
}

/// GET /api/media/preview/settings —— 配置 + ffmpeg gate，一次返回。
pub async fn get_media_preview_settings(
    State(st): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(read_media_preview_settings(&st).await.as_json()))
}

/// PUT /api/media/preview/settings —— 只在 ffmpeg 启用且可解析时接受。
pub async fn put_media_preview_settings(
    State(st): State<Arc<AppState>>,
    Json(patch): Json<MediaPreviewSettingsPatch>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let current = read_media_preview_settings(&st).await;
    if !current.configurable() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            preview_gate_reason(&current).unwrap_or("ffmpeg not ready"),
        ));
    }
    let entries = normalize_media_preview_patch(patch)
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    for (key, value) in entries {
        st.store
            .set_setting(key, &value)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    }
    Ok(Json(read_media_preview_settings(&st).await.as_json()))
}

/// 雪碧图单格尺寸：**长边按配置，宽高比随源**（取偶数，JPEG 网格对齐）。
///
/// BUG-784：旧实现把 tile 写死 160×90，竖版素材被横向拉伸 3.16 倍。
/// BUG-1301：长边默认 384；BUG-1302 允许 256/384/512/768，配置参与产物版本键。
fn sprite_tile_dims(w: i64, h: i64, long: u32) -> Option<(u32, u32)> {
    let long = if long > 0 { long as f64 } else { 384.0 };
    if w <= 0 || h <= 0 {
        return None;
    }
    let (tw, th) = if w >= h {
        (long, (long * h as f64 / w as f64).round())
    } else {
        ((long * w as f64 / h as f64).round(), long)
    };
    let even = |v: f64| -> u32 {
        let n = (v.round() as u32).max(2);
        if n % 2 == 1 { n - 1 } else { n }
    };
    Some((even(tw.max(2.0)), even(th.max(2.0))))
}

/// 雪碧图产物命名 —— **唯一实现**（生成端 `ensure_sprite_manifest` 与读取端
/// `media_item_sprite_jpg` 必须同解析，否则清单是新版、图片还是旧版：
/// 用户看到「改了没生效」而接口全 200）。
///
/// BUG-784：`v2` 是滤镜修复；BUG-1301：`v4` 是 384px 单格；BUG-1302：
/// `v4-<tile>-<q>-<poster-q>-<interval>` 让质量配置变化也自动失效旧产物。
fn sprite_files(
    dir: &std::path::Path,
    key: &str,
    rev: &str,
) -> (std::path::PathBuf, std::path::PathBuf) {
    (
        dir.join(format!("{key}.{rev}.jpg")),
        dir.join(format!("{key}.{rev}.json")),
    )
}

/// 浏览图「已落库」标记：与雪碧图同内容键 + 同配置版本键，换源/改配置自然失效。
fn sprite_poster_marker(dir: &std::path::Path, key: &str, rev: &str) -> std::path::PathBuf {
    dir.join(format!("{key}.{rev}.poster.done"))
}

/// BUG-1303 后不再参与落库；只为存量测试保留同口径对照。
#[cfg(test)]
fn sprite_poster_tile_index(count: u32) -> u32 {
    count / 2
}

/// M7：浏览图 JPEG 的**唯一编码出口**。
///
/// `crop_imm(&DynamicImage).to_image()` 产出的是 `RgbaImage`，而 JPEG 编码器不接受 alpha
/// —— 直接 `write_to(Jpeg)` 会报 `The encoder or decoder for Jpeg does not support the
/// color type Rgba8`。这里先把每个像素按 alpha 合成到白底再转 `Rgb8`：透明区域出白图，
/// 不做 `to_rgb8()` 丢弃 alpha（那样透明像素会变黑）。
fn encode_poster_jpeg(tile: &image::RgbaImage, quality: u8) -> Result<Vec<u8>, String> {
    let (w, h) = tile.dimensions();
    let mut rgb = image::RgbImage::new(w, h);
    for (dst, src) in rgb.pixels_mut().zip(tile.pixels()) {
        let a = src[3] as f32 / 255.0;
        let inv = 1.0 - a;
        *dst = image::Rgb([
            (src[0] as f32 * a + 255.0 * inv).round() as u8,
            (src[1] as f32 * a + 255.0 * inv).round() as u8,
            (src[2] as f32 * a + 255.0 * inv).round() as u8,
        ]);
    }
    let mut out = Vec::new();
    // BUG-1301 显式质量；BUG-1302 由媒体库配置决定，默认仍是 88。
    // 这里与 `/sprite/frame/N` 共用同一出口，浏览图与换图帧同一口径。
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
        .encode(&rgb, w, h, image::ColorType::Rgb8.into())
        .map_err(|e| format!("encode browse poster: {e}"))?;
    Ok(out)
}

/// BUG-1206：雪碧图（换图用）的**磁盘事实**，与浏览图状态互不遮蔽。
/// 只认清单 + jpg，不认 poster/标记；已落盘就必须在面板里可见可用。
async fn sprite_disk_ready(st: &AppState, item: &crate::media::MediaItem) -> bool {
    let dir = sprite_dir(st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), item.id);
    let settings = read_media_preview_settings(st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, json) = sprite_files(&dir, &key, &rev);
    tokio::fs::read_to_string(&json)
        .await
        .ok()
        .and_then(|t| serde_json::from_str::<SpriteManifest>(&t).ok())
        .is_some()
        && tokio::fs::metadata(&jpg).await.is_ok()
}

/// 纯读产物判据：只认磁盘清单 + jpg + 浏览图完成标记，不触发任何生成。
async fn sprite_artifacts_ready(st: &AppState, item: &crate::media::MediaItem) -> (bool, bool) {
    let dir = sprite_dir(st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), item.id);
    let settings = read_media_preview_settings(st).await;
    let rev = sprite_rev_of(&settings);
    let marker = sprite_poster_marker(&dir, &key, &rev);
    let sprite_ready = sprite_disk_ready(st, item).await;
    let poster_ready = tokio::fs::metadata(&marker).await.is_ok()
        && item.poster.as_deref().is_some_and(|p| !p.trim().is_empty());
    (sprite_ready, poster_ready)
}

/// BUG-1206：产物事实优先于「整批操作成败」。
/// 雪碧图已在盘、浏览图未落库 ⇒ `sprite_only`，不能退化成 `missing` 或纯 `failed`。
fn sprite_status_of(sprite_ready: bool, poster_ready: bool) -> &'static str {
    match (sprite_ready, poster_ready) {
        (true, true) => "ready",
        (true, false) => "sprite_only",
        (false, true) => "poster_only",
        _ => "missing",
    }
}

/// BUG-1206：生成出错但雪碧图已落盘时，保留错误原文、状态降为可行动的 `sprite_only`。
fn sprite_generate_status(err: &str, has_sprite: bool) -> (&'static str, String) {
    let (status, reason) = classify_sprite_error(err);
    if has_sprite && matches!(status, "failed" | "exhausted" | "throttled") {
        ("sprite_only", reason)
    } else {
        (status, reason)
    }
}

/// BUG-1206：一次只读取回两种产物事实，供生成结果/状态端点共用同一把尺子。
async fn sprite_artifact_facts(st: &AppState, id: i64) -> (bool, Option<String>) {
    let Some(item) = st.store.get_media_item(id).await.ok().flatten() else {
        return (false, None);
    };
    let has_sprite = sprite_disk_ready(st, &item).await;
    let poster = item
        .poster
        .filter(|p| !p.trim().is_empty());
    (has_sprite, poster)
}

// ---- BUG-1302 M4：浏览图优先 + 雪碧图随后（唯一编排真源） ----

/// 一次图片生成的最终事实。status 与 `sprite_status_of()` 同一口径；
/// `poster_only` 必须保留 sprite 失败原文，不能把已经落库的浏览图报成 missing。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewArtifacts {
    pub status: &'static str,
    pub reason: Option<String>,
    pub poster: Option<String>,
    pub sprite: Option<SpriteManifest>,
}

/// 时间轴目标帧：与 `ensure_sprite_manifest()` 的 interval/count 计算同式，
/// 取 `floor(count/2)` 格对应的秒数。`count=1` 时取 0s，绝不超过时长。
pub fn preview_target_secs(duration: i64, interval_min_secs: i64) -> i64 {
    if duration <= 0 {
        return 0;
    }
    let interval = ((duration + 99) / 100).max(interval_min_secs.max(1));
    let count = ((duration + interval - 1) / interval).max(1) as u32;
    ((count / 2) as i64 * interval)
        .min(duration.saturating_sub(1).max(0))
}

/// 与雪碧图共用同一 ffprobe → scale/pad 口径，禁止第二套变形逻辑。
async fn probe_preview_tile_dims(
    st: &AppState,
    src: &std::path::Path,
    settings: &MediaPreviewSettings,
) -> (u32, u32) {
    let probed = match resolve_ffprobe_path(&st.store.data_dir()) {
        Some(fpp) => ffprobe_format(&fpp, src).await,
        None => None,
    };
    probed
        .as_ref()
        .and_then(|v| {
            sprite_tile_dims(
                v.get("width").and_then(|x| x.as_i64()).unwrap_or(0),
                v.get("height").and_then(|x| x.as_i64()).unwrap_or(0),
                settings.tile_long,
            )
        })
        .unwrap_or((settings.tile_long, (settings.tile_long / 2).max(2)))
}

/// 浏览图落库唯一出口（BUG-1303）：只由单帧直出写入；雪碧图阶段永不写 `media_item.poster`。
async fn persist_preview_poster(
    st: &AppState,
    id: i64,
    key: &str,
    rev: &str,
    encoded: &[u8],
) -> Result<(), String> {
    let dir = sprite_dir(st).await;
    let marker = sprite_poster_marker(&dir, key, rev);
    let poster = format!(
        "data:image/jpeg;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, encoded)
    );
    let patch = crate::media::ItemPatch {
        poster: Some(Some(poster)),
        ..Default::default()
    };
    let updated = st
        .store
        .update_media_item(id, &patch)
        .await
        .map_err(|e| format!("persist browse poster: {e}"))?;
    if !updated {
        return Err("persist browse poster: media item not found".to_string());
    }
    tokio::fs::write(&marker, format!("{key}\n{}", now_epoch_secs()))
        .await
        .map_err(|e| format!("write poster marker: {e}"))?;
    emit_media_changed(st, json!({"type": "preview-poster", "itemId": id}));
    Ok(())
}

/// M4 第一段：直接从时间轴取一张目标帧落浏览图。
/// `Ok(false)` = 非视频 / 无字节 / 无时长，不是失败；`Err` 保留可行动原文。
async fn ensure_browse_poster_first(
    st: &AppState,
    id: i64,
    settings: &MediaPreviewSettings,
) -> Result<bool, String> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "media item not found".to_string())?;
    if item.kind != "video" {
        return Ok(false);
    }
    let duration = match item.duration {
        Some(d) if d > 0 => d,
        _ => return Ok(false),
    };
    let dir = sprite_dir(st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let rev = sprite_rev_of(settings);
    let marker = sprite_poster_marker(&dir, &key, &rev);
    if tokio::fs::metadata(&marker).await.is_ok()
        && item.poster.as_deref().is_some_and(|p| !p.trim().is_empty())
    {
        return Ok(true);
    }

    let RawLocator::LocalPath(p) = resolve_raw_locator(&item) else {
        return Ok(false);
    };
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let src = crate::cache::resolve_managed_path(&download_root, &lib_root, &p)
        .ok_or_else(|| "media file path is outside the managed download root".to_string())?;

    let ff_set = read_ffmpeg_settings(&st.store).await;
    if !ff_set.enabled {
        return Err("ffmpeg disabled (Settings -> Plugins -> FFmpeg)".to_string());
    }
    let ff_tool = resolve_ffmpeg_tool_from(ff_set.manual_path.as_deref(), &st.store.data_dir())
        .ok_or_else(|| "ffmpeg not available".to_string())?;

    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("create sprite dir: {e}"))?;
    let (tw, th) = probe_preview_tile_dims(st, &src, settings).await;
    let target = preview_target_secs(duration, settings.interval_min_secs).to_string();
    let vf = format!(
        "scale={tw}:{th}:force_original_aspect_ratio=decrease,\
         pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:color=black"
    );
    let part = dir.join(format!("{key}.{rev}.poster.{}.png", uuid::Uuid::new_v4()));
    let mut command = orig_core::proc::hidden_tokio_command(&ff_tool.path);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "2",
        "-filter_threads",
        "1",
        "-i",
        &src.to_string_lossy(),
        // 输出侧 -ss：按内容时间定位，不用关键帧近似；背景任务可接受解码成本。
        "-ss",
        target.as_str(),
        "-frames:v",
        "1",
        "-vf",
        &vf,
        "-f",
        "image2",
        "-y",
    ]);
    command.arg(&part);
    let _permit = transcode_slots().acquire().await.ok();
    let out = command
        .output()
        .await
        .map_err(|e| format!("spawn ffmpeg poster: {e}"))?;
    if !out.status.success() || !part.exists() {
        let _ = tokio::fs::remove_file(&part).await;
        let reason = String::from_utf8_lossy(&out.stderr)
            .chars()
            .take(200)
            .collect::<String>();
        return Err(format!("ffmpeg poster frame failed: {reason}"));
    }
    let png = tokio::fs::read(&part)
        .await
        .map_err(|e| format!("read poster frame: {e}"))?;
    let _ = tokio::fs::remove_file(&part).await;
    let quality = settings.poster_quality;
    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let img = image::load_from_memory(&png)
            .map_err(|e| format!("decode poster frame: {e}"))?;
        encode_poster_jpeg(&img.to_rgba8(), quality)
    })
    .await
    .map_err(|e| format!("poster task failed: {e}"))??;
    persist_preview_poster(st, id, &key, &rev, &encoded).await?;
    Ok(true)
}

/// M4/M6 唯一编排真源：先单帧浏览图，再走既有 `ensure_sprite_manifest()` 生成时间轴。
/// 第一段失败不吞第二段，但第二段永远不回写浏览图；两段都失败时按磁盘事实返回。
pub async fn ensure_preview_artifacts(
    st: &AppState,
    id: i64,
) -> Result<PreviewArtifacts, String> {
    let settings = read_media_preview_settings(st).await;
    let (poster_done, poster_err) = match ensure_browse_poster_first(st, id, &settings).await {
        Ok(done) => (done, None),
        Err(e) => (false, Some(e)),
    };
    let (sprite, sprite_err) = match ensure_sprite_manifest(st, id).await {
        Ok(m) => (m, None),
        Err(e) => (None, Some(e)),
    };
    let (sprite_ready, poster) = sprite_artifact_facts(st, id).await;
    let status = if !poster_done
        && sprite.is_none()
        && !sprite_ready
        && poster.as_deref().is_none_or(str::is_empty)
    {
        "not_applicable"
    } else {
        sprite_status_of(sprite_ready, poster.as_deref().is_some_and(|p| !p.is_empty()))
    };
    let reason = if status == "missing" {
        poster_err.or(sprite_err)
    } else {
        sprite_err.or(poster_err)
    };
    Ok(PreviewArtifacts {
        status,
        reason,
        poster,
        sprite,
    })
}

/// 取（必要时生成）条目雪碧图。`Ok(None)` = 条目不具备生成条件（无字节/无时长/无 ffmpeg）。
pub async fn ensure_sprite_manifest(
    st: &AppState,
    id: i64,
) -> Result<Option<SpriteManifest>, String> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "media item not found".to_string())?;
    if item.kind != "video" {
        return Ok(None);
    }
    let duration = match item.duration {
        Some(d) if d > 0 => d,
        _ => return Ok(None),
    };
    let RawLocator::LocalPath(p) = resolve_raw_locator(&item) else {
        return Ok(None);
    };
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let src = crate::cache::resolve_managed_path(&download_root, &lib_root, &p)
        .ok_or_else(|| "media file path is outside the managed download root".to_string())?;

    let dir = sprite_dir(st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(st).await;
    let rev = sprite_rev_of(&settings);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("create sprite dir: {e}"))?;
    // BUG-784/1301/1302：产物带版本后缀，内容键或质量配置变化即失效旧产物。
    let (jpg, json) = sprite_files(&dir, &key, &rev);

    // 已生成：只返回换图清单（BUG-1303）。浏览图由编排第一阶段单帧直出补齐，
    // 这里不读雪碧图、不写 media_item.poster；文件坏了由 404/读失败暴露。
    if let Ok(text) = tokio::fs::read_to_string(&json).await {
        if let Ok(m) = serde_json::from_str::<SpriteManifest>(&text) {
            if tokio::fs::metadata(&jpg).await.is_ok() {
                return Ok(Some(m));
            }
        }
    }

    // 生成锁：同一 item 并发请求只起一次 ffmpeg
    let lock = {
        let mut map = SPRITE_LOCKS.lock().await;
        map.entry(id).or_default().clone()
    };
    let _guard = lock.lock().await;
    // 双检（等锁期间别人可能已生成）；仍只返回换图清单，不回写浏览图。
    if let Ok(text) = tokio::fs::read_to_string(&json).await {
        if let Ok(m) = serde_json::from_str::<SpriteManifest>(&text) {
            if tokio::fs::metadata(&jpg).await.is_ok() {
                return Ok(Some(m));
            }
        }
    }

    // BUG-780：负缓存——解不动的源（BUG-122 的 MPEG-TS 误命名 .mp4）每次请求都裸 spawn
    // ffmpeg 必败，记失败并按退避挡住，否则后台 ffmpeg 无限堆积。退避期内 / 终态项直接返回
    // Err，不再裸 spawn；`next_at <= now` 才落入下方重试。
    let sprite_fail = dir.join(format!("{key}.{rev}{SPRITE_FAIL_SUFFIX}"));
    let now = now_epoch_secs();
    if let Ok(text) = tokio::fs::read_to_string(&sprite_fail).await {
        if let Ok(rec) = serde_json::from_str::<SpriteFailure>(&text) {
            if rec.exhausted {
                return Err(format!(
                    "sprite generation exhausted after {} attempts: {}",
                    rec.attempts, rec.reason
                ));
            }
            if rec.next_at > now {
                return Err(format!(
                    "sprite generation throttled until {}: {}",
                    rec.next_at, rec.reason
                ));
            }
        }
    }

    let ff_set = read_ffmpeg_settings(&st.store).await;
    if !ff_set.enabled {
        return Err("ffmpeg disabled (Settings -> Plugins -> FFmpeg)".to_string());
    }
    let ff_tool = resolve_ffmpeg_tool_from(ff_set.manual_path.as_deref(), &st.store.data_dir())
        .ok_or_else(|| "ffmpeg not available".to_string())?;

    // 采样间隔：≤100 格（10×10），下限来自媒体库设置（默认 4s）。
    let interval: i64 = ((duration + 99) / 100).max(settings.interval_min_secs);
    let count: u32 = ((duration + interval - 1) / interval).max(1) as u32;
    let cols: u32 = 10;
    let rows: u32 = count.div_ceil(cols);

    // ★ BUG-784：单格尺寸**按素材方向推出**，不再写死常量（旧值 160×90）。
    // BUG-1301：长边按素材方向推出 —— 竖版（1152×2048）⇒ 216×384，横版（1920×1080）⇒ 384×216：
    // 格子里画面占满，不拉伸也不留无用的黑边（用户：「这是纵向视频」，预览却按 16:9 呈现）。
    // BL8：默认档由 384 提到 768（横版 ⇒ 768×432）；同一张格也是水印 OCR 的输入，
    // 384×216 的水印字高不足以让 PP-OCRv5 的 48px rec 认出中文（实测读成 `简豆隔改短期`）。
    // ffprobe 是可依赖（BUG-573）；缺失/失败时退回 16:9 常量，并由下面的
    // decrease + pad 兜底 —— **降级也绝不允许变形**。
    // BUG-1302 M4：与浏览图单帧共用同一 ffprobe → scale/pad 推导，禁止第二套变形逻辑。
    let (tile_w, tile_h) = probe_preview_tile_dims(st, &src, &settings).await;

    // 落 `.part` 再 rename：并发/中途死掉都不留半张图冒充成品
    let part = dir.join(format!("{key}.{}.part", uuid::Uuid::new_v4()));
    let sprite_quality = settings.sprite_quality.to_string();
    let mut command = orig_core::proc::hidden_tokio_command(&ff_tool.path);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        // BUG-780：抽帧同样是「解码整片」，默认线程数按核数开到顶。这里只留 2 路，
        // 因为它是后台任务，慢一点没人察觉，但抢核会直接让用户正在看的画面卡。
        "-threads",
        "2",
        "-filter_threads",
        "1",
        "-i",
        &src.to_string_lossy(),
        // BUG-784：**不许强制拉伸**（旧 `scale=160:90` 把竖版横向放大 3.16 倍）。
        // `force_original_aspect_ratio=decrease` + `pad` 是 orig-cms-ee 已落地的解法
        // （`internal/features/media/ffmpeg/sprite.go`）：宽高比由源决定时不产生任何
        // 缩放畸变；与源不一致（旋转元数据 / 探针缺失）时居中留黑边，也不拉伸。
        "-vf",
        &format!(
            "fps=1/{interval},\
             scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease,\
             pad={tile_w}:{tile_h}:(ow-iw)/2:(oh-ih)/2:color=black,\
             tile={cols}x{cols}"
        ),
        "-frames:v",
        "1",
        "-q:v",
        // BUG-1301 默认 4；BUG-1302 由媒体库设置决定，值越小越清晰。
        sprite_quality.as_str(),
        // 输出落 `.part`（并发安全），ffmpeg 无法从该扩展名推断封装 ⇒ 显式给 image2
        "-f",
        "image2",
        "-y",
    ]);
    command.arg(&part);
    // BUG-780：所有 ffmpeg 派发过同一全局闸门，避免雪碧图无上限 spawn。
    let _permit = transcode_slots().acquire().await.ok();
    let out = command.output().await.map_err(|e| format!("spawn ffmpeg: {e}"))?;
    if !out.status.success() || !part.exists() {
        let _ = tokio::fs::remove_file(&part).await;
        let reason = String::from_utf8_lossy(&out.stderr)
            .chars()
            .take(200)
            .collect::<String>();
        // BUG-780：写负缓存，按退避阶梯挡住后续重复 spawn（解不动的源不再反复 spawn）。
        let prev = tokio::fs::read_to_string(&sprite_fail)
            .await
            .ok()
            .and_then(|t| serde_json::from_str::<SpriteFailure>(&t).ok());
        let attempts = prev.as_ref().map(|p| p.attempts).unwrap_or(0) + 1;
        let exhausted = attempts >= SPRITE_MAX_AUTO_ATTEMPTS;
        let idx = (attempts.max(1) as usize - 1).min(SPRITE_BACKOFF_SECS.len() - 1);
        let rec = SpriteFailure {
            attempts,
            next_at: if exhausted {
                0
            } else {
                now_epoch_secs() + SPRITE_BACKOFF_SECS[idx]
            },
            reason: reason.clone(),
            exhausted,
        };
        if let Ok(body) = serde_json::to_string(&rec) {
            let _ = tokio::fs::write(&sprite_fail, body).await;
        }
        return Err(format!("ffmpeg sprite failed: {reason}"));
    }
    tokio::fs::rename(&part, &jpg)
        .await
        .map_err(|e| format!("persist sprite: {e}"))?;

    let manifest = SpriteManifest {
        ready: true,
        image: format!("/api/media/items/{id}/sprite.jpg"),
        interval,
        cols,
        rows,
        count,
        tile_w,
        tile_h,
        duration,
    };
    tokio::fs::write(&json, serde_json::to_string(&manifest).unwrap_or_default())
        .await
        .map_err(|e| format!("write sprite manifest: {e}"))?;
    // BUG-1303：雪碧图生成完成只代表换图产物可用；浏览图由编排第一段负责。
    Ok(Some(manifest))
}

/// GET /api/media/items/:id/sprite —— 进度条悬停预览的**位置帧雪碧图清单**。
///
/// BUG-657B：前跳/后跳 ±10s 是盲猜，选段/选点的地基是「看到那个位置的画面」。
/// 服务端用内置 ffmpeg 每隔 interval 秒抽一帧（长边 384，宽高比随源）拼成 10×10 网格图并落盘缓存；
/// 前端进度条悬停时按 `时间 → (行, 列)` 取格显示。可再生产物，删除零风险。
pub async fn media_item_sprite(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<SpriteManifest>, ApiError> {
    match ensure_sprite_manifest(&st, id).await {
        Ok(Some(m)) => Ok(Json(m)),
        Ok(None) => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "sprite not applicable (no local bytes / no duration / not a video)",
        )),
        Err(e) => Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, &e)),
    }
}

/// GET /api/media/items/:id/sprite/meta —— 纯读雪碧图清单（BUG-1201 M5）。
///
/// 与 `/sprite` 同形状，但**任何情况下都不触发生成**：换图器候选只能走这里，
/// 否则一百多个候选同时打开就等于隐式 ffmpeg 风暴。
pub async fn media_item_sprite_meta(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<SpriteManifest>, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let dir = sprite_dir(&st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(&st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, json) = sprite_files(&dir, &key, &rev);
    let text = tokio::fs::read_to_string(&json)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite not generated yet"))?;
    let manifest = serde_json::from_str::<SpriteManifest>(&text)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite manifest invalid"))?;
    if tokio::fs::metadata(&jpg).await.is_err() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "sprite image not generated yet",
        ));
    }
    Ok(Json(manifest))
}

/// GET /api/media/items/:id/sprite.jpg —— 雪碧图图片本体（清单生成后才有）。
pub async fn media_item_sprite_jpg(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let dir = sprite_dir(&st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(&st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, _) = sprite_files(&dir, &key, &rev);
    let bytes = tokio::fs::read(&jpg)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite not generated yet"))?;
    let mut res = Response::new(axum::body::Body::from(bytes));
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok(res)
}

/// GET /api/media/items/:id/sprite/frame/:index —— 纯读雪碧图的第 N 格（BUG-1215 L2）。
///
/// 为什么需要：`poster_item_id` 只能表达「这个视频条目」，用户要的却是
/// 「这一集视频的第 N 帧」。本端点把 manifest 的格子裁成独立 JPEG，
/// 前端写入 `posterFrameIndex` 后主图直接指向这里。
///
/// **纯读**：只读已落盘的 manifest + jpg，不调用 `ensure_sprite_manifest()`、
/// 不 spawn ffmpeg（规格 §1「不做什么」）。未生成 ⇒ 404，由调用方引导用户显式生成。
pub async fn media_item_sprite_frame(
    State(st): State<Arc<AppState>>,
    Path((id, index)): Path<(i64, u32)>,
) -> Result<Response, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let dir = sprite_dir(&st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(&st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, json) = sprite_files(&dir, &key, &rev);
    let text = tokio::fs::read_to_string(&json)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite not generated yet"))?;
    let manifest: SpriteManifest = serde_json::from_str(&text)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite manifest invalid"))?;
    if index >= manifest.count {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            &format!("frame index out of range (count={})", manifest.count),
        ));
    }
    let bytes = tokio::fs::read(&jpg)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite image not generated yet"))?;
    let poster_quality = settings.poster_quality;
    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("decode sprite for frame: {e}"))?;
        let x0 = (index % manifest.cols) * manifest.tile_w;
        let y0 = (index / manifest.cols) * manifest.tile_h;
        let x = x0.min(img.width().saturating_sub(1));
        let y = y0.min(img.height().saturating_sub(1));
        let w = manifest.tile_w.min(img.width() - x);
        let h = manifest.tile_h.min(img.height() - y);
        if w == 0 || h == 0 {
            return Err("sprite tile has zero size".to_string());
        }
        let tile = image::imageops::crop_imm(&img, x, y, w, h).to_image();
        // 与 persist_browse_poster 同一个编码出口（BUG-1205：Rgba8 不能直接写 JPEG）。
        encode_poster_jpeg(&tile, poster_quality)
    })
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let mut res = Response::new(axum::body::Body::from(encoded));
    res.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok(res)
}

// ---- BUG-1230：水印候选端点（候选表只存证据；原厂/第三方裁定权 100% 在人） ----

/// 候选「忽略」态。与 `media_item.watermark_verdict` 的三态**正交**：
/// 0/1/2 是人工裁定（未裁定/原厂/第三方脏），3 只表示「这条候选不必再看」，
/// 不写回媒体条目、也不参与筛选谓词（规格 §2/§4.2）。
const WATERMARK_CANDIDATE_IGNORED: i64 = 3;

/// 候选行 → JSON 视图。时间/覆盖字段来自入库时的聚类证据，这里只读不改。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkCandidateView {
    pub id: i64,
    pub item_id: i64,
    pub text: String,
    pub bbox_x: i64,
    pub bbox_y: i64,
    pub bbox_w: i64,
    pub bbox_h: i64,
    pub first_t: i64,
    pub last_t: i64,
    pub span_sec: i64,
    pub coverage: f64,
    pub frame_indices: Vec<u32>,
    pub verdict: i64,
    pub decided_by: Option<String>,
    pub decided_at: Option<i64>,
    pub created_at: i64,
    /// BUG-1250：候选文字是否命中黑名单（查询时实时派生，不落库）。
    /// 2026-12-11 兼容字段：等价于 `list_state == "black"`。
    pub blacklisted: bool,
    /// 命中的名单项原文（未命中为 null）。
    pub matched_text: Option<String>,
    /// 2026-12-11 三态派生：`new`=未登记（新水印需提示）/ black / white / middle。
    /// 只标识，不写 verdict（BL2 不变）。
    pub list_state: String,
    /// BUG-1377：ocr=机器候选；manual=人工补录/纠正。可信度只作证据展示，不写 verdict。
    pub source: String,
    pub confidence: f64,
    /// BUG-1377：纠正前原文；自然识别候选为 null。
    pub original_text: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WatermarkCandidatesQuery {
    /// 是否连「已忽略」候选一起返回。默认否，避免用户每次都重看忽略项。
    #[serde(default, rename = "includeIgnored")]
    include_ignored: bool,
}

/// 与 `/sprite/meta` 完全同口径的**纯读**：只读已落盘 manifest + jpg，
/// 不调用 `ensure_sprite_manifest()`、不 spawn ffmpeg（BUG-1230 I2 / BUG-1201 M5）。
async fn read_sprite_manifest_pure(st: &Arc<AppState>, id: i64) -> Result<SpriteManifest, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let dir = sprite_dir(st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, json) = sprite_files(&dir, &key, &rev);
    let text = tokio::fs::read_to_string(&json)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite not generated yet"))?;
    let manifest = serde_json::from_str::<SpriteManifest>(&text)
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "sprite manifest invalid"))?;
    if tokio::fs::metadata(&jpg).await.is_err() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "sprite image not generated yet",
        ));
    }
    Ok(manifest)
}

fn watermark_candidate_from_row(
    row: &libsql::Row,
    list: &[(i64, String, String)],
) -> Result<WatermarkCandidateView, ApiError> {
    let raw = row
        .get::<String>(11)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("frame_indices: {e}")))?;
    let frame_indices = serde_json::from_str::<Vec<u32>>(&raw).map_err(|e| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("candidate frame_indices invalid: {e}"),
        )
    })?;
    // BUG-1250 / 2026-12-11：候选文字归一化后包含任一名单项即命中（候选 ⊇ 名单项）。
    // 命中态取名单项的 state（black/white/middle）；无命中 = new（新水印，需提示）。
    // 只派生标识，绝不写 verdict（裁定权在人，BL2）。
    let text: String = row.get(2).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let folded_text = blacklist_fold(&text);
    let hit = list.iter().find(|(_, b, _)| {
        let bf = blacklist_fold(b);
        !bf.is_empty() && folded_text.contains(&bf)
    });
    let (list_state, matched_text) = match hit {
        Some((_, original, state)) => (crate::media::watermark_list_state_or_black(state).to_string(), Some(original.clone())),
        None => ("new".to_string(), None),
    };
    let blacklisted = list_state == "black";
    Ok(WatermarkCandidateView {
        blacklisted,
        matched_text,
        list_state,
        id: row.get(0).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        item_id: row.get(1).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        text: row.get(2).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        bbox_x: row.get(3).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        bbox_y: row.get(4).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        bbox_w: row.get(5).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        bbox_h: row.get(6).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        first_t: row.get(7).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        last_t: row.get(8).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        span_sec: row.get(9).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        coverage: row.get(10).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        frame_indices,
        verdict: row.get(12).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        decided_by: row.get(13).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        decided_at: row.get(14).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        created_at: row.get(15).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        source: row.get(16).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        confidence: row.get(17).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        original_text: row.get(18).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
    })
}

/// GET /api/media/items/:id/watermark/candidates —— 纯读候选列表，按持续秒倒序。
/// 只查候选表，绝不参与 `GET /api/media/items?watermarkVerdict=` 筛选谓词（I3）。
pub async fn media_watermark_candidates(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(q): Query<WatermarkCandidatesQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    st.store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let mut rows = st
        .store
        .conn
        .query(
            "SELECT id, item_id, text, bbox_x, bbox_y, bbox_w, bbox_h,
                    first_t, last_t, span_sec, coverage, frame_indices,
                    verdict, decided_by, decided_at, created_at,
                    source, confidence, original_text
               FROM media_watermark_candidate
              WHERE item_id = ?1 AND (?2 = 1 OR verdict <> ?3)
              ORDER BY (source = 'manual') DESC, span_sec DESC, first_t DESC, id DESC",
            params![id, i64::from(q.include_ignored), WATERMARK_CANDIDATE_IGNORED],
        )
        .await
        .map_err(|e| media_write_error(&st, "watermark-candidates-read", &e))?;
    // BUG-1250 / 2026-12-11：名单实时派生标识——查询时读一次，历史候选立即反映
    // 增/删/改态，不落候选表。三元组含 state，决定 new/black/white/middle。
    let blacklist: Vec<(i64, String, String)> = st
        .store
        .list_watermark_blacklist()
        .await
        .map_err(|e| media_write_error(&st, "watermark-blacklist-read", &e))?
        .into_iter()
        .map(|b| (b.id, b.text, b.state))
        .collect();
    let mut candidates = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| media_write_error(&st, "watermark-candidates-row", &e))?
    {
        candidates.push(watermark_candidate_from_row(&row, &blacklist)?);
    }
    Ok(Json(json!({
        "ok": true,
        "itemId": id,
        "candidates": candidates,
    })))
}

/* ---------- BUG-1310：TG 入库前媒体预检（T1 有界探测 + T2 跨时间抽样） ---------- */

type TgProbeKey = (i64, i64, u64);

static TG_PROBE_RESULTS: std::sync::OnceLock<
    std::sync::Mutex<HashMap<TgProbeKey, serde_json::Value>>,
> = std::sync::OnceLock::new();
static TG_PROBE_CANCEL: std::sync::OnceLock<
    std::sync::Mutex<HashMap<(i64, i64), tokio::sync::watch::Sender<bool>>>,
> = std::sync::OnceLock::new();

#[derive(Debug, Deserialize)]
pub struct TgMediaProbeReq {
    #[serde(rename = "chatId")]
    pub chat_id: i64,
    #[serde(rename = "messageId")]
    pub message_id: i64,
    #[serde(default, rename = "budgetBytes")]
    pub budget_bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct TgMediaProbeCancelReq {
    #[serde(rename = "chatId")]
    pub chat_id: i64,
    #[serde(rename = "messageId")]
    pub message_id: i64,
}

struct TgProbeTemp(std::path::PathBuf);

impl Drop for TgProbeTemp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_probe_temp(tag: &str, bytes: &[u8]) -> Result<TgProbeTemp, String> {
    let path = std::env::temp_dir().join(format!(
        "orig-hub-tg-probe-{}-{}-{}.bin",
        tag,
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&path, bytes).map_err(|e| format!("临时探测文件写入失败：{e}"))?;
    Ok(TgProbeTemp(path))
}

async fn fetch_probe_range(
    st: &Arc<AppState>,
    chat_id: i64,
    message_id: i64,
    range: MediaRange,
    cap: u64,
) -> Result<(Vec<u8>, Option<u64>), String> {
    use futures::StreamExt;
    let stream = tokio::time::timeout(
        std::time::Duration::from_secs(40),
        st.client.media(chat_id, message_id, Some(range)),
    )
    .await
    .map_err(|_| "TG 区间拉取超时".to_string())?
    .map_err(|e| e.to_string())?;
    let total_size = stream.total_size;
    let mut body = stream.body;
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| format!("TG 区间读取失败：{e}"))?;
        let remain = cap.saturating_sub(bytes.len() as u64);
        if remain == 0 {
            break;
        }
        let take = (chunk.len() as u64).min(remain) as usize;
        bytes.extend_from_slice(&chunk[..take]);
        if take < chunk.len() {
            break;
        }
    }
    Ok((bytes, total_size))
}

/// BUG-1319：按 MP4 盒子结构定位 `moov`。
///
/// 实测（2026-12-09，264MB / 258s 的 TG 视频）：头部 1MB 只有 `ftyp`+`mdat`，
/// 尾部 256KB 落在 `mdat` 中段，ffprobe 对两者都返回 `format=null`。
/// 只拉固定窗口在「moov 在文件尾」的常规 TG 上传上必然失败，必须按盒子长度
/// **精确补拉整个 moov**，再交给 ffprobe。
fn mp4_box_at(buf: &[u8], at: usize) -> Option<(u64, [u8; 4])> {
    if at + 8 > buf.len() {
        return None;
    }
    let size32 = u32::from_be_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]);
    let mut kind = [0u8; 4];
    kind.copy_from_slice(&buf[at + 4..at + 8]);
    let size = if size32 == 1 {
        if at + 16 > buf.len() {
            return None;
        }
        let mut b = [0u8; 8];
        b.copy_from_slice(&buf[at + 8..at + 16]);
        u64::from_be_bytes(b)
    } else if size32 == 0 {
        (buf.len() - at) as u64
    } else {
        size32 as u64
    };
    if size < 8 {
        return None;
    }
    Some((size, kind))
}

/// 在缓冲区里找 `moov` 盒子，返回 `(文件内绝对偏移, 盒子总长)`。
/// `base` 是该缓冲区首字节在文件中的偏移。
fn find_moov_in(buf: &[u8], base: u64, total: u64) -> Option<(u64, u64)> {
    let mut at = 0usize;
    while let Some((size, kind)) = mp4_box_at(buf, at) {
        if &kind == b"moov" {
            let off = base + at as u64;
            let limit = if total > 0 { total } else { u64::MAX };
            if off.saturating_add(size) <= limit {
                return Some((off, size));
            }
            return None;
        }
        let step = size as usize;
        if step == 0 || at + step <= at {
            break;
        }
        at += step;
    }
    // 尾部窗口可能从某个盒子中间开始，上面的顺序遍历会立刻失配；
    // 退化为按签名回溯（盒子头紧邻 `moov` 四字符之前）。从后往前找，
    // 并且必须落在文件范围内 —— 裸 mdat 数据里偶然出现 `moov` 四字符时，
    // 旧写法会用垃圾长度伪造出一个「moov」，反而把真 moov 挡掉。
    if buf.len() >= 8 {
        let limit = if total > 0 { total } else { u64::MAX };
        let mut i = buf.len() - 8;
        loop {
            if &buf[i + 4..i + 8] == b"moov" {
                if let Some((size, kind)) = mp4_box_at(buf, i) {
                    let off = base + i as u64;
                    if &kind == b"moov" && size >= 8 && off.saturating_add(size) <= limit {
                        return Some((off, size));
                    }
                }
            }
            if i == 0 {
                break;
            }
            i -= 1;
        }
    }
    None
}

/// 稀疏探测文件：长度按真实文件大小，只在给定偏移处写入已知片段（头部 / `moov` /
/// 目标关键帧），其余是空洞。ffprobe 读 moov 即可给出容器/编码/码率/分辨率，
/// ffmpeg 也能按索引 seek 到已写入的关键帧，不必下载媒体体。
fn build_sparse_probe(total: u64, parts: &[(u64, &[u8])]) -> Result<TgProbeTemp, String> {
    use std::io::{Seek, SeekFrom, Write};
    let path = std::env::temp_dir().join(format!(
        "orig-hub-tg-probe-sparse-{}-{}.bin",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&path)
        .map_err(|e| format!("稀疏探测文件创建失败：{e}"))?;
    f.set_len(total)
        .map_err(|e| format!("稀疏探测文件定长失败：{e}"))?;
    for (offset, bytes) in parts {
        f.seek(SeekFrom::Start(*offset))
            .and_then(|_| f.write_all(bytes))
            .map_err(|e| format!("稀疏探测文件写入 {offset} 失败：{e}"))?;
    }
    f.flush().map_err(|e| format!("稀疏探测文件落盘失败：{e}"))?;
    Ok(TgProbeTemp(path))
}

fn probe_unknown_frame(offset_pct: u64, reason: &str) -> serde_json::Value {
    json!({
        "offsetPct": offset_pct,
        "status": "unknown",
        "reason": reason,
        "dataUrl": null,
    })
}

/// BUG-1316：从「含容器头的字节」解一帧。实测 MP4 中段裸字节段
/// `moov atom not found`、ffmpeg 必失败；头部字节带 ftyp/moov 可解出首帧。
async fn probe_decode_frame(ffmpeg: &std::path::Path, bytes_path: &std::path::Path) -> Option<String> {
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        orig_core::proc::hidden_tokio_command(ffmpeg)
            .args([
                "-hide_banner", "-loglevel", "error", "-nostdin",
                "-probesize", "262144", "-analyzeduration", "1000000", "-i",
            ])
            .arg(bytes_path)
            .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-"])
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    use base64::Engine;
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&out.stdout)
    ))
}

/// BUG-1319：在稀疏探测文件上按索引 seek 到指定时间点解一帧。
/// `-ss` 必须在 `-i` 之前（输入侧 seek，走 moov 索引直接跳到关键帧），
/// 否则 ffmpeg 会从头逐帧解码，稀疏文件的空洞会把它拖死。
async fn probe_decode_frame_at(
    ffmpeg: &std::path::Path,
    path: &std::path::Path,
    secs: &str,
) -> Option<String> {
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        orig_core::proc::hidden_tokio_command(ffmpeg)
            .args([
                "-hide_banner", "-loglevel", "error", "-nostdin", "-ss", secs, "-i",
            ])
            .arg(path)
            .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-"])
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    // 稀疏文件里关键帧之后的样本是空洞，解码器读过去必然报
    // `Invalid NAL unit size` 并以非 0 退出 —— 但首帧已经产出。
    // 判据是「有没有像素」，不是退出码：有 JPEG 就算成功。
    if out.stdout.is_empty() {
        return None;
    }
    use base64::Engine;
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&out.stdout)
    ))
}

fn probe_cancelled_result(reason: &str) -> serde_json::Value {
    let frames = [10u64, 30, 50, 70, 90]
        .iter()
        .map((|pct| probe_unknown_frame(*pct, reason)))
        .collect::<Vec<_>>();
    json!({
        "status": "unknown",
        "reason": reason,
        "format": null,
        "cached": false,
        "cancelled": true,
        "frames": frames,
        "watermark": probe_mark_verdict_at(&[], &[], false, "probe-cancelled"),
    })
}

/// 探测帧 OCR → 行级标记真源（BUG-1373，2026-12-15 用户裁定：黑=污染、白=官方、未知=未定）。
///
/// 组合推导（`list_states` = 每条已准入识别文字在 `watermark_blacklist` 里的态）：
///   - OCR 不可用/无帧 → 0 未标注（绝不冒充官方）
///   - 任一条命中黑名单 → 2 污染视频（黑+白 也判污染）
///   - 非空且全部命中白名单 → 1 官方视频
///   - 其余（白+未知 / 仅未知 / 中间态 / 无识别文字）→ 0 未定
/// 纯函数：不读库、不碰插件、不写 verdict 真源，判据可脱离 OCR 单测。
pub fn probe_mark_verdict(list_states: &[&str], ocr_ok: bool) -> i64 {
    if !ocr_ok {
        return crate::media::WATERMARK_VERDICT_UNKNOWN
    }
    if list_states.iter().any(|s| *s == "black") {
        return crate::media::WATERMARK_VERDICT_DIRTY
    }
    if !list_states.is_empty() && list_states.iter().all(|s| *s == "white") {
        return crate::media::WATERMARK_VERDICT_ORIGINAL
    }
    crate::media::WATERMARK_VERDICT_UNKNOWN
}

/// BUG-1373：入队载荷里某个**源**（messageId）在入库那一刻要写入的水印判定。
///
/// 只接受确定态：1（官方：全白）/ 2（污染：含黑）；0/非法/缺失一律不写（保持未标注）。
/// 纯函数：只读映射，不碰 DB / 名单 / OCR。BUG-1362 W4：不拦入库。
pub fn ingest_source_verdict(
    verdicts: &std::collections::HashMap<String, i64>,
    msg_id: i64,
) -> Option<i64> {
    match verdicts.get(&msg_id.to_string()).copied() {
        Some(v)
            if v == crate::media::WATERMARK_VERDICT_ORIGINAL
                || v == crate::media::WATERMARK_VERDICT_DIRTY =>
        {
            Some(v)
        }
        _ => None,
    }
}

/// 把探测抽出的 JPEG 帧（dataUrl）拼成一张内存雪碧图，直接送 watermark-detect 插件 OCR。
/// 入库前/入库后走同一插件、同一归并/准入、同一 verdict 真源（用户 #38「两处都要」）。
///
/// - 名单空也能识别：这里完全不读 `watermark_blacklist`（用户 #39「配置名单不是一条」）。
/// - OCR 不可用 / 一帧都没解出 ⇒ verdict=0 未标注，绝不冒充「正常」（BL2/WM6 不变）。
/// - 单条视频与相册组走同一路径：调用方只喂该单元的探测帧，不按 isAlbum 分支。
async fn probe_frames_watermark_mark(
    st: &Arc<AppState>,
    frames: &[serde_json::Value],
    duration_secs: Option<i64>,
) -> serde_json::Value {
    use base64::Engine;
    let detector = match st.watermark_detector.as_ref() {
        Some(d) => d,
        None => return probe_mark_verdict_at(&[], &[], false, "watermark-ocr-engine-unavailable"),
    };
    // dataUrl → JPEG 字节 → 统一缩放到同一格尺寸（探测帧分辨率本就一致；防御性归一化）。
    let mut tiles: Vec<image::RgbImage> = Vec::with_capacity(frames.len());
    for f in frames {
        let Some(url) = f.get("dataUrl").and_then(|v| v.as_str()) else { continue };
        let Some(b64) = url.strip_prefix("data:image/jpeg;base64,") else { continue };
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) else { continue };
        let Ok(img) = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg) else { continue };
        tiles.push(img.to_rgb8());
    }
    if tiles.is_empty() {
        return probe_mark_verdict_at(&[], &[], false, "no-decodable-probe-frames")
    }
    let tw = tiles.iter().map(|t| t.width()).max().unwrap_or(0);
    let th = tiles.iter().map(|t| t.height()).max().unwrap_or(0);
    if tw == 0 || th == 0 {
        return probe_mark_verdict_at(&[], &[], false, "probe-frame-zero-size")
    }
    let cols = tiles.len() as u32;
    let mut sprite = image::RgbImage::new(tw * cols, th);
    for (i, tile) in tiles.iter().enumerate() {
        let norm = image::imageops::resize(tile, tw, th, image::imageops::FilterType::Lanczos3);
        image::imageops::overlay(&mut sprite, &norm, (i as u64 * tw as u64) as i64, 0);
    }
    let tmp = std::env::temp_dir().join(format!(
        "orig-hub-probe-wm-{}-{}.png",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    if sprite.save(&tmp).is_err() {
        return probe_mark_verdict_at(&[], &[], false, "probe-sprite-write-failed")
    }
    // 五帧等距抽自 10/30/50/70/90% ⇒ 相邻帧间隔 = 时长 * 20%。
    // 这样 span_sec 与时间轴同口径，复用候选准入的 T_min=30s 判据。
    let interval = duration_secs
        .map(|d| (d as f64 * 0.2).round() as i64)
        .filter(|v| *v > 0)
        .unwrap_or(WATERMARK_T_MIN_SEC);
    let req = WatermarkDetectRequest {
        item_id: 0, // 入库前无 item，探测纯只读
        sprite_path: tmp.to_string_lossy().into_owned(),
        interval,
        cols,
        rows: 1,
        count: cols,
        tile_w: tw,
        tile_h: th,
        frame_indices: (0..cols).collect(),
    };
    let result = match detector.detect(req).await {
        Ok(hits) => {
            let clusters = cluster_watermark_hits(hits, cols, tw, th);
            let mut admitted: Vec<String> = Vec::new();
            for cluster in &clusters {
                let Some(span) = watermark_span(&cluster.frame_indices, interval, cols) else { continue };
                if watermark_candidate_admits(&span, &cluster.text) {
                    admitted.push(cluster.text.clone());
                }
            }
            // BUG-1373：先查每条识别文字的名单态，再按组合规则推导视频 verdict
            // （黑=污染 / 全白=官方 / 白+未知或仅未知=未定）。名单是判定的输入，不是门禁。
            let states = probe_list_states_for_texts(st, &admitted).await;
            let state_names: Vec<&str> = states
                .iter()
                .filter_map(|v| v.get("state").and_then(|x| x.as_str()))
                .collect();
            let mut payload = probe_mark_verdict_at(&admitted, &state_names, true, "");
            if let serde_json::Value::Object(ref mut m) = payload {
                m.insert("listStates".to_string(), json!(states));
            }
            payload
        }
        Err(e) => {
            probe_mark_verdict_at(&[], &[], false, &format!("watermark-detect-plugin-failed: {e}"))
        }
    };
    let _ = std::fs::remove_file(&tmp);
    result
}

/// 2026-12-11：为每条 OCR 识别出的水印文字查名单态（未登记=new / black / white / middle）。
/// 纯查询、零副作用：只读 `watermark_blacklist`，不写 verdict、不改候选、不拦截入库。
/// 名单态是给人快速确认的**可视化选择**，与 verdict 标记正交（BL5/BL2）。
/// 匹配口径复用候选派生的 `blacklist_fold`（候选 ⊇ 名单项），黑 > 中间 > 白 取代表态。
async fn probe_list_states_for_texts(
    st: &Arc<AppState>,
    texts: &[String],
) -> Vec<serde_json::Value> {
    if texts.is_empty() {
        return Vec::new()
    }
    let list = match st.store.list_watermark_blacklist().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    texts
        .iter()
        .map(|text| {
            let folded = blacklist_fold(text);
            let mut state = "new".to_string();
            let mut matched: Option<String> = None;
            // black > middle > white：命中多条时取最强态。
            for want in ["black", "middle", "white"] {
                let hit = list.iter().find(|b| {
                    let bf = blacklist_fold(&b.text);
                    !bf.is_empty() && folded.contains(&bf)
                        && crate::media::watermark_list_state_or_black(&b.state) == want
                });
                if let Some(b) = hit {
                    state = want.to_string();
                    matched = Some(b.text.clone());
                    break
                }
            }
            json!({ "text": text, "state": state, "matchedText": matched })
        })
        .collect()
}

/// verdict 标记的完整下发结构（verdict 真源 + 证据文字 + 原因）。
fn probe_mark_verdict_at(
    texts: &[String],
    list_states: &[&str],
    ocr_ok: bool,
    reason: &str,
) -> serde_json::Value {
    json!({
        "verdict": probe_mark_verdict(list_states, ocr_ok),
        "texts": texts,
        "reason": if reason.is_empty() { serde_json::Value::Null } else { json!(reason) },
        "ocrOk": ocr_ok,
    })
}

async fn probe_tg_media_inner(
    st: &Arc<AppState>,
    req: &TgMediaProbeReq,
    budgetBytes: u64,
    sample_bytes: u64,
    offsets: &[u64],
    cancel: tokio::sync::watch::Receiver<bool>,
    head_range: MediaRange,
) -> Result<serde_json::Value, String> {
    if *cancel.borrow() {
        return Ok(probe_cancelled_result("用户取消探测"));
    }
    let db_total = st
        .store
        .get_message(req.chat_id, req.message_id)
        .await
        .map_err(|e| format!("读取消息元数据失败：{e}"))?
        .and_then(|m| m.size)
        .map(|v| v.max(0) as u64)
        .filter(|v| *v > 0);
    // 冷启动第一次取流可能整段超时（TG 刚连上）。失败重试一次，别把冷启动抖动
    // 直接报成「TG 区间拉取超时」让用户以为插件坏了。
    let mut head_try = fetch_probe_range(st, req.chat_id, req.message_id, head_range, budgetBytes).await;
    if head_try.is_err() {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        head_try = fetch_probe_range(st, req.chat_id, req.message_id, head_range, budgetBytes).await;
    }
    let (head, stream_total) = head_try?;
    if head.is_empty() {
        return Err("TG 前段区间没有返回字节".to_string());
    }
    let total = db_total.or(stream_total).or(Some(head.len() as u64));
    if *cancel.borrow() {
        return Ok(probe_cancelled_result("用户取消探测"));
    }

    // BUG-1319：MP4 的 moov 常在文件尾，且尾部窗口未必刚好落在盒子边界上。
    // 先按盒子结构定位 moov，再按它自己的长度精确补拉，最后用稀疏文件交给 ffprobe。
    let mut tail = fetch_probe_range(st, req.chat_id, req.message_id, MediaRange::Tail(1048576), 1048576)
        .await
        .ok()
        .filter(|(b, _)| !b.is_empty());
    let total_for_index = total.unwrap_or(0);
    let mut moov_tmp: Option<TgProbeTemp> = None;
    let mut moov_owned: Option<(u64, Vec<u8>)> = None;
    let mut sparse_err: Option<String> = None;
    let mut moov_seen: Option<(u64, u64)> = find_moov_in(&head, 0, total_for_index.max(head.len() as u64));
    // 冷启动时 TG 客户端刚连上，尾部区间可能拿到残缺字节（实测刚重启后第一次
    // 预检会「定位不到 moov」）。定位失败重取一次，别把冷启动抖动报成「格式不可解析」。
    let mut attempt = 0;
    while moov_seen.is_none() && attempt < 2 {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            tail = fetch_probe_range(
                st,
                req.chat_id,
                req.message_id,
                MediaRange::Tail(1048576),
                1048576,
            )
            .await
            .ok()
            .filter(|(b, _)| !b.is_empty());
        }
        if let Some((tail_bytes, _)) = tail.as_ref() {
            let tail_base = total_for_index.saturating_sub(tail_bytes.len() as u64);
            moov_seen = find_moov_in(tail_bytes, tail_base, total_for_index);
        }
        attempt += 1;
    }
    if let Some((moov_off, moov_size)) = moov_seen {
        // moov 可能不在已取到的窗口里（头部窗口外、尾部窗口前），按需补拉；
        // 上限 4MB —— 超出说明索引异常，退回裸窗口探测并如实报原因。
        let in_head = moov_off + moov_size <= head.len() as u64;
        let in_tail = tail.as_ref().is_some_and(|(b, _)| {
            let base = total_for_index.saturating_sub(b.len() as u64);
            moov_off >= base && moov_off + moov_size <= base + b.len() as u64
        });
        let moov_bytes: Option<Vec<u8>> = if in_head {
            Some(head[moov_off as usize..(moov_off + moov_size) as usize].to_vec())
        } else if in_tail {
            tail.as_ref().map(|(b, _)| {
                let base = total_for_index.saturating_sub(b.len() as u64);
                let s = (moov_off - base) as usize;
                b[s..s + moov_size as usize].to_vec()
            })
        } else if moov_size <= 4 * 1024 * 1024 && total_for_index > 0 {
            fetch_probe_range(
                st,
                req.chat_id,
                req.message_id,
                MediaRange::Closed(moov_off, moov_off + moov_size - 1),
                moov_size,
            )
            .await
            .ok()
            .map(|(b, _)| b)
            .filter(|b| b.len() as u64 == moov_size)
        } else {
            None
        };
        // 内容校验：真 moov 必有 mvhd 头盒；只有签名像 moov 的裸数据一律拒收，
        // 免得把 ffprobe 指向一个伪造盒子后拿不到格式。
        if let Some(bytes) = moov_bytes.filter(|b| b.windows(4).any(|w| w == b"mvhd")) {
            if total_for_index > 0 {
                match build_sparse_probe(total_for_index, &[(0, &head), (moov_off, &bytes)]) {
                    Ok(t) => moov_tmp = Some(t),
                    Err(e) => {
                        tracing::warn!(target: "orig_tg::probe", "sparse probe build failed: {e}");
                        sparse_err = Some(e);
                    }
                }
            } else {
                // 总长未知：退化为 ftyp+moov 顺序拼接，ffprobe 仍能给出编码/分辨率。
                let mut joined = head.clone();
                joined.extend_from_slice(&bytes);
                moov_tmp = write_probe_temp("ftypmoov", &joined).ok();
            }
            if total_for_index > 0 {
                moov_owned = Some((moov_off, bytes));
            }
        }
    }
    let head_tmp = write_probe_temp("head", &head)?;
    let mut reasons: Vec<String> = Vec::new();
    let tail_tmp = tail
        .as_ref()
        .and_then(|(b, _)| write_probe_temp("tail", b).ok());
    let format = match resolve_ffprobe_path(&st.store.data_dir()) {
        None => {
            reasons.push("ffprobe 不可用".to_string());
            None
        }
        Some(ffprobe) => {
            let from_sparse = match moov_tmp.as_ref() {
                Some(t) => {
                    let first = ffprobe_format(&ffprobe, &t.0).await;
                    if first.is_some() {
                        first
                    } else {
                        // 刚写入的 264MB 稀疏文件首次被安全软件扫描时会拖慢 ffprobe，
                        // 冷启动实测首探返回空。重试一次，别把扫描抖动报成「格式不可解析」。
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        ffprobe_format(&ffprobe, &t.0).await
                    }
                }
                None => None,
            };
            if from_sparse.is_some() {
                from_sparse
            } else {
                let from_head = ffprobe_format(&ffprobe, &head_tmp.0).await;
                if from_head.is_some() {
                    from_head
                } else if let Some(t) = tail_tmp.as_ref() {
                    let from_tail = ffprobe_format(&ffprobe, &t.0).await;
                    if from_tail.is_none() {
                        reasons.push("按 moov 定位与头部/尾部窗口都解不出视频格式".to_string());
                    }
                    from_tail
                } else {
                    reasons.push("前段区间无法解析出视频格式，且尾部区间未取到".to_string());
                    None
                }
            }
        }
    };
    drop(moov_tmp);

    let ffmpeg = resolve_ffmpeg_executable(st).await.ok();
    // BUG-1319：有 moov 索引时按关键帧精确取帧。裸字节切片对「moov 在文件尾」的
    // 常规 TG 上传必然解不出（实测 264MB 文件 5 帧全 unknown），索引取帧才是
    // 「不入库也能看画质/水印」的可行路径。
    let video_index = moov_owned
        .as_ref()
        .and_then(|(_, b)| crate::mp4index::parse_video_index(b));
    let mut frames: Vec<serde_json::Value> = Vec::with_capacity(offsets.len());
    for pct in offsets.iter() {
        if *cancel.borrow() {
            return Ok(probe_cancelled_result("用户取消探测"));
        }
        if let (Some(idx), Some((moov_off, moov_bytes)), Some(ff), Some(total)) = (
            video_index.as_ref(),
            moov_owned.as_ref(),
            ffmpeg.as_ref(),
            total.filter(|v| *v > 0),
        ) {
            let target_ms = idx.duration_ms().saturating_mul(*pct) / 100;
            if let Some(kf) = idx.keyframe_at_or_before(target_ms) {
                let range = MediaRange::Closed(kf.offset, kf.offset + kf.size as u64 - 1);
                if let Ok((bytes, _)) = fetch_probe_range(
                    st,
                    req.chat_id,
                    req.message_id,
                    range,
                    kf.size as u64,
                )
                .await
                {
                    if bytes.len() == kf.size as usize {
                        if let Ok(tmp) = build_sparse_probe(
                            total,
                            &[(0, &head), (*moov_off, moov_bytes), (kf.offset, &bytes)],
                        ) {
                            let secs = format!("{:.3}", kf.time_ms as f64 / 1000.0);
                            if let Some(data) = probe_decode_frame_at(ff, &tmp.0, &secs).await {
                                frames.push(json!({
                                    "offsetPct": *pct,
                                    "status": "ok",
                                    "reason": format!(
                                        "关键帧 {:.1}s（按 moov 索引定位，非整片下载）",
                                        kf.time_ms as f64 / 1000.0
                                    ),
                                    "dataUrl": data,
                                }));
                                continue;
                            }
                        }
                    }
                }
            }
        }
        if *cancel.borrow() {
            return Ok(probe_cancelled_result("用户取消探测"));
        }
        let Some(total) = total.filter(|v| *v > 0) else {
            frames.push(probe_unknown_frame(*pct, "总大小未知，无法按时间位置抽样"));
            continue;
        };
        let Some(ffmpeg) = ffmpeg.as_ref() else {
            frames.push(probe_unknown_frame(*pct, "ffmpeg 不可用，未抽帧"));
            continue;
        };
        let start = total.saturating_mul(*pct) / 100;
        let start = start.min(total.saturating_sub(1));
        let len = sample_bytes.min(total.saturating_sub(start));
        if len == 0 {
            frames.push(probe_unknown_frame(*pct, "抽样区间为空"));
            continue;
        }
        let range = MediaRange::Closed(start, start.saturating_add(len).saturating_sub(1));
        let got = fetch_probe_range(st, req.chat_id, req.message_id, range, sample_bytes).await;
        let got = match got {
            Ok((bytes, _)) if !bytes.is_empty() => bytes,
            Ok(_) => {
                frames.push(probe_unknown_frame(*pct, "该区间没有返回字节"));
                continue;
            }
            Err(e) => {
                frames.push(probe_unknown_frame(*pct, &e));
                continue;
            }
        };
        let tmp = match write_probe_temp("frame", &got) {
            Ok(tmp) => tmp,
            Err(e) => {
                frames.push(probe_unknown_frame(*pct, &e));
                continue;
            }
        };
        let out = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            orig_core::proc::hidden_tokio_command(ffmpeg)
                .args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-probesize",
                    "262144",
                    "-analyzeduration",
                    "1000000",
                    "-i",
                ])
                .arg(&tmp.0)
                .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-"])
                .output(),
        )
        .await;
        let frame = match out {
            Ok(Ok(o)) if o.status.success() && !o.stdout.is_empty() => {
                use base64::Engine;
                let encoded = base64::engine::general_purpose::STANDARD.encode(&o.stdout);
                json!({
                    "offsetPct": *pct,
                    "status": "ok",
                    "reason": null,
                    "dataUrl": format!("data:image/jpeg;base64,{encoded}"),
                })
            }
            Ok(Ok(_)) => probe_unknown_frame(*pct, "跨时间裸字节无容器头（moov），无法独立解帧；该文件需完整下载后才能看该时间点"),
            Ok(Err(e)) => probe_unknown_frame(*pct, &format!("ffmpeg 调用失败：{e}")),
            Err(_) => probe_unknown_frame(*pct, "抽帧超时"),
        };
        frames.push(frame);
        drop(tmp);
    }

    let status = if format.is_some() { "ok" } else { "unknown" };
    let reason = if reasons.is_empty() {
        serde_json::Value::Null
    } else {
        json!(reasons.join("；"))
    };
    // 入库前 OCR：把抽样帧送插件识别，产出与入库后同一真源的 verdict 标记。
    // 单条视频与相册组共用本函数（按单元取 target），不按 isAlbum 分支。
    let duration_secs = format
        .as_ref()
        .and_then(|f| f.get("durationSecs"))
        .and_then(|v| v.as_i64());
    let watermark = probe_frames_watermark_mark(st, &frames, duration_secs).await;
    Ok(json!({
        "status": status,
        "reason": reason,
        "format": format,
        "cached": false,
        "cancelled": false,
        "frames": frames,
        "watermark": watermark,
        // 诊断字段：不参与判定，只让「为什么没拿到 moov/索引」在响应里可见，
        // 免得每次都要靠猜。total=None 说明总长未知，moov=None 说明没定位到盒子。
        "diag": {
            "total": total,
            "headLen": head.len() as u64,
            "tailLen": tail.as_ref().map(|(b, _)| b.len() as u64),
            "moov": moov_seen,
            "sparseErr": sparse_err,
            "indexSamples": video_index.as_ref().map(|i| i.samples.len() as u64),
        },
    }))
}

/// BUG-1310 / T1+T2：入库前有界探测。只读 TG 字节与本地元数据，绝不写 cache_task / media_item。
#[allow(non_snake_case)]
pub async fn probe_tg_media(
    State(st): State<Arc<AppState>>,
    Json(req): Json<TgMediaProbeReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    ensure_authorized(&st).await?;
    const DEFAULT_BUDGET: u64 = 1024 * 1024;
    const MAX_BUDGET: u64 = 4 * 1024 * 1024;
    const SAMPLE_BYTES: u64 = 256 * 1024;
    const OFFSETS: [u64; 5] = [10, 30, 50, 70, 90];
    let budgetBytes = req.budget_bytes.unwrap_or(DEFAULT_BUDGET).clamp(1, MAX_BUDGET);
    let head_range = MediaRange::Closed(0, budgetBytes - 1);
    let key: TgProbeKey = (req.chat_id, req.message_id, budgetBytes);
    let results = TG_PROBE_RESULTS.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    if let Some(cached) = results.lock().ok().and_then(|m| m.get(&key).cloned()) {
        let mut cached = cached;
        cached["cached"] = json!(true);
        return Ok(Json(cached));
    }
    let cancel_key = (req.chat_id, req.message_id);
    let (tx, rx) = tokio::sync::watch::channel(false);
    {
        let inflight = TG_PROBE_CANCEL.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
        if let Ok(mut m) = inflight.lock() {
            m.insert(cancel_key, tx);
        }
    }
    let mut value = match probe_tg_media_inner(&st, &req, budgetBytes, SAMPLE_BYTES, &OFFSETS, rx, head_range).await {
        Ok(v) => v,
        Err(e) => json!({
            "status": "unknown",
            "reason": e,
            "format": null,
            "cached": false,
            "cancelled": false,
            "frames": OFFSETS.iter().map(|pct| probe_unknown_frame(*pct, "探测未完成")).collect::<Vec<_>>(),
            "watermark": probe_mark_verdict_at(&[], &[], false, "probe-incomplete"),
        }),
    };
    value["cached"] = json!(false);
    // BUG-1319：失败结果不进缓存。旧实现把「区间拉取超时 / tg_non_media」也按
    // (chat,msg,budget) 永久缓存，进程内重试永远返回同一条 unknown，用户点第二次
    // 也修不好；只有真正拿到格式的结果才可复用。
    if value["status"] == json!("ok") {
        if let Ok(mut m) = results.lock() {
            m.insert(key, value.clone());
        }
    }
    if let Some(inflight) = TG_PROBE_CANCEL.get() {
        if let Ok(mut m) = inflight.lock() {
            m.remove(&cancel_key);
        }
    }
    Ok(Json(value))
}

/// BUG-1310 / T1：取消在途探测。取消不是「无水印」，结果统一回到 unknown。
pub async fn probe_tg_media_cancel(
    State(_st): State<Arc<AppState>>,
    Json(req): Json<TgMediaProbeCancelReq>,
) -> Json<serde_json::Value> {
    let key = (req.chat_id, req.message_id);
    let signalled = TG_PROBE_CANCEL
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|mut m| m.remove(&key))
        .map(|tx| tx.send(true).is_ok())
        .unwrap_or(false);
    Json(json!({
        "chatId": req.chat_id,
        "messageId": req.message_id,
        "cancelled": signalled,
    }))
}

/// POST /api/media/items/:id/watermark/detect —— 检测入口。
///
/// WM8 路线 A：纯读雪碧图 → 调已启用的 `watermark-detect` 插件做逐格 OCR →
/// 宿主按「文字 + 位置」聚类并落候选。机器不判原厂/第三方、不写 item 判定（I1）；
/// 没有插件时保留稳定 503，绝不静默出空候选（I4）。
pub async fn detect_media_watermark_candidates(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let manifest = read_sprite_manifest_pure(&st, id).await?;
    let detector = st.watermark_detector.as_ref().ok_or_else(|| {
        ApiError::with_code(
            StatusCode::SERVICE_UNAVAILABLE,
            "watermark-ocr-engine-unavailable",
            &format!(
                "未配置水印检测插件：雪碧图时间轴可读（{} 格），但不静默返回空候选",
                manifest.count
            ),
        )
    })?;

    let dir = sprite_dir(&st).await;
    let key = proxy_content_key(item.content_hash.as_deref(), id);
    let settings = read_media_preview_settings(&st).await;
    let rev = sprite_rev_of(&settings);
    let (jpg, _) = sprite_files(&dir, &key, &rev);
    let frame_indices: Vec<u32> = (0..manifest.count).collect();
    let req = WatermarkDetectRequest {
        item_id: id,
        sprite_path: jpg.to_string_lossy().into_owned(),
        interval: manifest.interval,
        cols: manifest.cols,
        rows: manifest.rows,
        count: manifest.count,
        tile_w: manifest.tile_w,
        tile_h: manifest.tile_h,
        frame_indices: frame_indices.clone(),
    };
    let hits = detector.detect(req).await.map_err(|e| {
        st.push_log(&format!("[watermark-detect] plugin failed: {e}"));
        ApiError::with_code(
            StatusCode::BAD_GATEWAY,
            "watermark-detect-plugin-failed",
            &e,
        )
    })?;

    let clusters = cluster_watermark_hits(hits, manifest.cols, manifest.tile_w, manifest.tile_h);
    st.store
        .conn
        .execute("BEGIN IMMEDIATE", ())
        .await
        .map_err(|e| media_write_error(&st, "watermark-detect-begin", &e))?;
    let result: Result<usize, ApiError> = async {
        let mut stored = 0usize;
        for cluster in &clusters {
            let Some(span) = watermark_span(&cluster.frame_indices, manifest.interval, manifest.count)
            else {
                continue
            };
            if !watermark_candidate_admits(&span, &cluster.text) {
                continue
            }
            upsert_watermark_candidate(&st, id, cluster, &span).await?;
            stored += 1;
        }
        Ok(stored)
    }
    .await;
    match result {
        Ok(stored) => match st.store.conn.execute("COMMIT", ()).await {
            Ok(_) => Ok(Json(json!({
                "ok": true,
                "itemId": id,
                "hits": clusters.len(),
                "candidates": stored,
            }))),
            Err(e) => {
                let _ = st.store.conn.execute("ROLLBACK", ()).await;
                Err(media_write_error(&st, "watermark-detect-commit", &e))
            }
        },
        Err(e) => {
            let _ = st.store.conn.execute("ROLLBACK", ()).await;
            Err(e)
        }
    }
}

/// 一簇 OCR 命中：文字 + 量化位置相同即归同簇，跨格出现的时间由宿主算。
#[derive(Debug, Clone)]
struct WatermarkHitCluster {
    text: String,
    bbox_x: i64,
    bbox_y: i64,
    bbox_w: i64,
    bbox_h: i64,
    frame_indices: Vec<u32>,
}

fn quantize_bbox(v: i64) -> i64 {
    (v / 8) * 8
}

fn cluster_watermark_hits(
    hits: Vec<WatermarkOcrHit>,
    cols: u32,
    tile_w: u32,
    tile_h: u32,
) -> Vec<WatermarkHitCluster> {
    let mut out: Vec<WatermarkHitCluster> = Vec::new();
    let cols = cols.max(1);
    for hit in hits {
        let text = hit.text.trim().to_string();
        if text.chars().count() < WATERMARK_MIN_TEXT_LEN {
            continue
        }
        // 插件回的是「雪碧图绝对坐标」；同一水印在每格里位置相同，绝对坐标却随格偏移。
        // 聚类前必须减掉格原点，否则每个时间帧各自成一簇，持续水印永远不满足 span/coverage。
        let dx = i64::from(hit.frame_index % cols) * i64::from(tile_w);
        let dy = i64::from(hit.frame_index / cols) * i64::from(tile_h);
        let (x, y, w, h) = (
            quantize_bbox(hit.bbox_x.saturating_sub(dx)),
            quantize_bbox(hit.bbox_y.saturating_sub(dy)),
            quantize_bbox(hit.bbox_w),
            quantize_bbox(hit.bbox_h),
        );
        // 归并同一水印的 OCR 变体：文字相似即同簇，不再要求 bbox 精确相等
        // （实测 yeguodj.com/yeguodpcom/野栗短剧 的格内 bbox 各不相同）。
        // 这样归并后簇才有多帧证据，span_sec 与 frame_count 才够准入。
        if let Some(cluster) = out.iter_mut().find(|c| watermark_text_similar(&c.text, &text)) {
            if !cluster.frame_indices.contains(&hit.frame_index) {
                cluster.frame_indices.push(hit.frame_index);
            }
        } else {
            out.push(WatermarkHitCluster {
                text,
                bbox_x: x,
                bbox_y: y,
                bbox_w: w,
                bbox_h: h,
                frame_indices: vec![hit.frame_index],
            });
        }
    }
    for cluster in &mut out {
        cluster.frame_indices.sort_unstable();
    }
    out
}

async fn upsert_watermark_candidate(
    st: &Arc<AppState>,
    item_id: i64,
    cluster: &WatermarkHitCluster,
    span: &WatermarkSpan,
) -> Result<(), ApiError> {
    let frames = serde_json::to_string(&cluster.frame_indices).map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("frame_indices: {e}"))
    })?;
    let existing = st
        .store
        .row_opt(
            "SELECT id FROM media_watermark_candidate
              WHERE item_id = ?1 AND text = ?2 AND bbox_x = ?3 AND bbox_y = ?4
                AND bbox_w = ?5 AND bbox_h = ?6 AND verdict <> ?7",
            params![
                item_id,
                cluster.text.clone(),
                cluster.bbox_x,
                cluster.bbox_y,
                cluster.bbox_w,
                cluster.bbox_h,
                WATERMARK_CANDIDATE_IGNORED,
            ],
        )
        .await
        .map_err(|e| media_write_error(st, "watermark-candidate-find", &e))?;
    if let Some(row) = existing {
        let cid = row
            .get::<i64>(0)
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        st.store
            .conn
            .execute(
                "UPDATE media_watermark_candidate
                    SET first_t = ?1, last_t = ?2, span_sec = ?3, coverage = ?4, frame_indices = ?5
                  WHERE id = ?6",
                params![span.first_t, span.last_t, span.span_sec, span.coverage, frames, cid],
            )
            .await
            .map_err(|e| media_write_error(st, "watermark-candidate-update", &e))?;
    } else {
        st.store
            .conn
            .execute(
                "INSERT INTO media_watermark_candidate
                    (item_id, text, bbox_x, bbox_y, bbox_w, bbox_h,
                     first_t, last_t, span_sec, coverage, frame_indices, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    item_id,
                    cluster.text.clone(),
                    cluster.bbox_x,
                    cluster.bbox_y,
                    cluster.bbox_w,
                    cluster.bbox_h,
                    span.first_t,
                    span.last_t,
                    span.span_sec,
                    span.coverage,
                    frames,
                    now_ms(),
                ],
            )
            .await
            .map_err(|e| media_write_error(st, "watermark-candidate-insert", &e))?;
    }
    Ok(())
}

// ---- BUG-1377：候选证据人工补录/纠正。只写候选表，verdict 真源仍由人工裁定端点写。 ----

/// 人工文字：裁剪首尾空白；纯空白/纯标点不形成证据。
fn normalize_manual_candidate_text(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() || !text.chars().any(|c| c.is_alphanumeric()) {
        return None;
    }
    Some(text.to_string())
}

/// 人工可信度：0–100 的有限数；NaN/Infinity 一律拒绝。
fn normalize_manual_confidence(value: f64) -> Option<f64> {
    if !value.is_finite() || value < 0.0 || value > 100.0 {
        return None;
    }
    Some(value)
}

/// 按 `blacklist_fold` 归一化判重；调用方传入同一条目未忽略的 (id, text)。
fn duplicate_manual_candidate_id(rows: &[(i64, String)], text: &str, except: Option<i64>) -> Option<i64> {
    let folded = blacklist_fold(text);
    if folded.is_empty() {
        return None;
    }
    rows.iter()
        .find(|(id, candidate)| Some(*id) != except && blacklist_fold(candidate) == folded)
        .map(|(id, _)| *id)
}

async fn find_duplicate_watermark_candidate(
    st: &Arc<AppState>,
    item_id: i64,
    text: &str,
    except: Option<i64>,
) -> Result<Option<i64>, ApiError> {
    let mut rows = st
        .store
        .conn
        .query(
            "SELECT id, text FROM media_watermark_candidate
              WHERE item_id = ?1 AND verdict <> ?2",
            params![item_id, WATERMARK_CANDIDATE_IGNORED],
        )
        .await
        .map_err(|e| media_write_error(st, "watermark-candidate-dedupe", &e))?;
    let mut all = Vec::new();
    while let Some(row) = rows
        .next()
        .await
        .map_err(|e| media_write_error(st, "watermark-candidate-dedupe-row", &e))?
    {
        all.push((
            row.get::<i64>(0)
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
            row.get::<String>(1)
                .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?,
        ));
    }
    Ok(duplicate_manual_candidate_id(&all, text, except))
}

#[derive(Debug, Deserialize)]
pub struct ManualWatermarkCandidateReq {
    pub text: String,
    pub confidence: f64,
}

/// POST /api/media/items/:id/watermark/candidates/manual —— 人工补录漏检文字。
///
/// 只写候选表：不存在则插入 `source='manual'`，存在则按归一化文字幂等更新可信度。
/// 绝不写 `media_item.watermark_verdict`（BL2/WM6：判定权 100% 在人）。
pub async fn add_manual_watermark_candidate(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<ManualWatermarkCandidateReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let text = normalize_manual_candidate_text(&body.text).ok_or_else(|| {
        ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "watermark text must contain visible characters")
    })?;
    let confidence = normalize_manual_confidence(body.confidence).ok_or_else(|| {
        ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "confidence must be a finite number in 0..100")
    })?;
    st.store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let duplicate = find_duplicate_watermark_candidate(&st, id, &text, None).await?;

    st.store
        .conn
        .execute("BEGIN IMMEDIATE", ())
        .await
        .map_err(|e| media_write_error(&st, "watermark-manual-begin", &e))?;
    let result: Result<serde_json::Value, ApiError> = async {
        let candidate_id = if let Some(cid) = duplicate {
            st.store
                .conn
                .execute(
                    "UPDATE media_watermark_candidate
                        SET source = 'manual', confidence = ?1
                      WHERE id = ?2 AND item_id = ?3",
                    params![confidence, cid, id],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-manual-update", &e))?;
            cid
        } else {
            st.store
                .conn
                .execute(
                    "INSERT INTO media_watermark_candidate
                        (item_id, text, bbox_x, bbox_y, bbox_w, bbox_h,
                         first_t, last_t, span_sec, coverage, frame_indices,
                         verdict, source, confidence, created_at)
                     VALUES (?1, ?2, 0, 0, 0, 0, 0, 0, 0, 0, '[]', 0, 'manual', ?3, ?4)",
                    params![id, text, confidence, now_ms()],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-manual-insert", &e))?;
            st.store
                .conn
                .query("SELECT last_insert_rowid()", ())
                .await
                .map_err(|e| media_write_error(&st, "watermark-manual-rowid", &e))?
                .next()
                .await
                .map_err(|e| media_write_error(&st, "watermark-manual-rowid-row", &e))?
                .and_then(|r| r.get::<i64>(0).ok())
                .unwrap_or_default()
        };
        Ok(json!({
            "ok": true,
            "itemId": id,
            "candidateId": candidate_id,
            "itemVerdictWritten": false,
        }))
    }
    .await;
    match result {
        Ok(payload) => match st.store.conn.execute("COMMIT", ()).await {
            Ok(_) => {
                emit_media_changed(
                    &st,
                    json!({"itemId": id, "reason": "watermark-candidate-manual-added"}),
                );
                Ok(Json(payload))
            }
            Err(e) => {
                let _ = st.store.conn.execute("ROLLBACK", ()).await;
                Err(media_write_error(&st, "watermark-manual-commit", &e))
            }
        },
        Err(e) => {
            let _ = st.store.conn.execute("ROLLBACK", ()).await;
            Err(e)
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct WatermarkCandidatePatch {
    /// 可选证据字段：只改候选文字/可信度，不触碰 item verdict。
    pub text: Option<String>,
    pub confidence: Option<f64>,
    /// 0 未裁定 / 1 原厂 / 2 第三方脏。忽略走 DELETE，不在这里混语义。
    pub verdict: Option<i64>,
}

/// PATCH /api/media/items/:id/watermark/candidates/:cid —— 证据纠正与人工裁定入口。
///
/// `{text, confidence}` 只改候选证据，不写媒体判定（BUG-1377）；`{verdict}` 仍走原事务，
/// 候选表与 `media_item.watermark_verdict` 同事务写。三类字段可单独或组合提交。
pub async fn decide_media_watermark_candidate(
    State(st): State<Arc<AppState>>,
    Path((id, cid)): Path<(i64, i64)>,
    Json(body): Json<WatermarkCandidatePatch>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.text.is_none() && body.confidence.is_none() && body.verdict.is_none() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "supply at least one of text, confidence or verdict",
        ));
    }
    let text = match body.text.as_deref() {
        Some(raw) => Some(normalize_manual_candidate_text(raw).ok_or_else(|| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "watermark text must contain visible characters",
            )
        })?),
        None => None,
    };
    let confidence = match body.confidence {
        Some(value) => Some(normalize_manual_confidence(value).ok_or_else(|| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "confidence must be a finite number in 0..100",
            )
        })?),
        None => None,
    };
    if let Some(verdict) = body.verdict {
        if !crate::media::is_valid_watermark_verdict(verdict) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "verdict must be one of: 0 (unknown), 1 (original), 2 (dirty); use DELETE to ignore",
            ));
        }
    }
    st.store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let found = st
        .store
        .row_opt(
            "SELECT text, source, confidence, original_text
               FROM media_watermark_candidate
              WHERE id = ?1 AND item_id = ?2",
            params![cid, id],
        )
        .await
        .map_err(|e| media_write_error(&st, "watermark-candidate-find", &e))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "watermark candidate not found"))?;
    let old_text = found
        .get::<String>(0)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let _old_source = found
        .get::<String>(1)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let old_confidence = found
        .get::<f64>(2)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let old_original = found
        .get::<Option<String>>(3)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    let duplicate = match text.as_ref() {
        Some(next) if blacklist_fold(next) != blacklist_fold(&old_text) => {
            find_duplicate_watermark_candidate(&st, id, next, Some(cid)).await?
        }
        _ => None,
    };
    let target_cid = duplicate.unwrap_or(cid);
    let now = now_ms();
    let decided_by: Option<String> = match body.verdict {
        Some(0) | None => None,
        Some(_) => Some("manual".to_string()),
    };
    let decided_at: Option<i64> = match body.verdict {
        Some(0) | None => None,
        Some(_) => Some(now),
    };

    st.store
        .conn
        .execute("BEGIN IMMEDIATE", ())
        .await
        .map_err(|e| media_write_error(&st, "watermark-decide-begin", &e))?;
    let result: Result<serde_json::Value, ApiError> = async {
        if let Some(existing) = duplicate {
            let original = old_original.clone().unwrap_or_else(|| old_text.clone());
            st.store
                .conn
                .execute(
                    "UPDATE media_watermark_candidate
                        SET source = 'manual', confidence = COALESCE(?1, confidence),
                            original_text = COALESCE(original_text, ?2)
                      WHERE id = ?3 AND item_id = ?4",
                    params![confidence, original, existing, id],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-candidate-merge", &e))?;
            st.store
                .conn
                .execute(
                    "DELETE FROM media_watermark_candidate WHERE id = ?1 AND item_id = ?2",
                    params![cid, id],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-candidate-merge-remove", &e))?;
        } else if text.is_some() || confidence.is_some() {
            let next_text = text.clone().unwrap_or_else(|| old_text.clone());
            let next_confidence = confidence.unwrap_or(old_confidence);
            let stored_original = if text.is_some()
                && blacklist_fold(&next_text) != blacklist_fold(&old_text)
            {
                Some(old_original.clone().unwrap_or_else(|| old_text.clone()))
            } else {
                old_original.clone()
            };
            st.store
                .conn
                .execute(
                    "UPDATE media_watermark_candidate
                        SET text = ?1, confidence = ?2, source = 'manual', original_text = ?3
                      WHERE id = ?4 AND item_id = ?5",
                    params![next_text, next_confidence, stored_original, cid, id],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-candidate-correct", &e))?;
        }
        if body.verdict.is_some() {
            let verdict = body.verdict.unwrap_or_default();
            st.store
                .conn
                .execute(
                    "UPDATE media_watermark_candidate
                        SET verdict = ?1, decided_by = ?2, decided_at = ?3
                      WHERE id = ?4 AND item_id = ?5",
                    params![verdict, decided_by, decided_at, target_cid, id],
                )
                .await
                .map_err(|e| media_write_error(&st, "watermark-candidate-decide", &e))?;
            // 与 PATCH /api/media/items/:id 同一个更新内核（含三态校验后的值、同一连接）。
            let patch = ItemPatch {
                watermark_verdict: Some(verdict),
                ..Default::default()
            };
            let ok = st
                .store
                .update_media_item(id, &patch)
                .await
                .map_err(|e| media_write_error(&st, "watermark-item-verdict", &e))?;
            if !ok {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "media item not found"));
            }
        }
        Ok(json!({
            "ok": true,
            "itemId": id,
            "candidateId": target_cid,
            "verdict": body.verdict,
            "itemVerdictWritten": body.verdict.is_some(),
        }))
    }
    .await;

    match result {
        Ok(payload) => match st.store.conn.execute("COMMIT", ()).await {
            Ok(_) => {
                emit_media_changed(
                    &st,
                    json!({"itemId": id, "reason": "watermark-candidate-corrected"}),
                );
                Ok(Json(payload))
            }
            Err(e) => {
                let _ = st.store.conn.execute("ROLLBACK", ()).await;
                Err(media_write_error(&st, "watermark-decide-commit", &e))
            }
        },
        Err(e) => {
            let _ = st.store.conn.execute("ROLLBACK", ()).await;
            Err(e)
        }
    }
}

/// DELETE /api/media/items/:id/watermark/candidates/:cid —— 忽略候选（verdict=3）。
///
/// 忽略只改候选表的「不必再看」标记，**不写 `media_item.watermark_verdict`**，
/// 也就不影响媒体库筛选结果；证据仍留存，`?includeIgnored=true` 可查回。
pub async fn ignore_media_watermark_candidate(
    State(st): State<Arc<AppState>>,
    Path((id, cid)): Path<(i64, i64)>,
) -> Result<Json<serde_json::Value>, ApiError> {
    st.store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let found = st
        .store
        .row_opt(
            "SELECT 1 FROM media_watermark_candidate WHERE id = ?1 AND item_id = ?2",
            params![cid, id],
        )
        .await
        .map_err(|e| media_write_error(&st, "watermark-candidate-find", &e))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "watermark candidate not found"))?;
    let _ = found;
    st.store
        .conn
        .execute(
            "UPDATE media_watermark_candidate
                SET verdict = ?1, decided_by = NULL, decided_at = NULL
              WHERE id = ?2 AND item_id = ?3",
            params![WATERMARK_CANDIDATE_IGNORED, cid, id],
        )
        .await
        .map_err(|e| media_write_error(&st, "watermark-candidate-ignore", &e))?;
    Ok(Json(json!({
        "ok": true,
        "itemId": id,
        "candidateId": cid,
        "ignored": true,
        "itemVerdictWritten": false,
    })))
}

// ---- BUG-1201：显式「生成浏览图」批量端点（唯一生成真源仍是 ensure_sprite_manifest） ----

/// 请求体：`item_ids` 去重保序，长度 1..=200。
#[derive(Debug, serde::Deserialize)]
pub struct SpriteGenerateRequest {
    item_ids: Vec<i64>,
}

/// 单条结果。`status` 的枚举与含义是本模块唯一口径（feature-preview-frames.md §6.1）。
#[derive(Debug, serde::Serialize)]
pub struct SpriteGenerateResult {
    item_id: i64,
    status: &'static str,
    reason: Option<String>,
    /// BUG-1201 M5：ready 时同批返回已落库的浏览图，前端直接展示，不再二次请求。
    poster: Option<String>,
    /// BUG-1206：换图用雪碧图是否已在盘；与 poster 成败独立。
    has_sprite: bool,
    /// BUG-1206：卡片用浏览图是否已写入 `media_item.poster`。
    has_poster: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct SpriteGenerateResponse {
    results: Vec<SpriteGenerateResult>,
}

/// 批量互斥：两次点击不重复跑同一批；同键并发仍由 `SPRITE_LOCKS` 单飞兜底。
static SPRITE_BATCH_LOCK: std::sync::LazyLock<tokio::sync::Mutex<()>> =
    std::sync::LazyLock::new(|| tokio::sync::Mutex::new(()));

/// 请求 id 去重保序（纯函数，便于单测钉住「同键不重复生成」）。
fn dedup_sprite_ids(ids: Vec<i64>) -> Vec<i64> {
    let mut seen = std::collections::HashSet::new();
    ids.into_iter().filter(|id| seen.insert(*id)).collect()
}

/// 把生成错误分成可行动的状态，并保留原文（不折叠成「生成失败」）。
fn classify_sprite_error(err: &str) -> (&'static str, String) {
    let lower = err.to_ascii_lowercase();
    let status = if lower.contains("exhausted after") {
        "exhausted"
    } else if lower.contains("throttled until") {
        "throttled"
    } else if lower.contains("ffmpeg disabled") {
        "disabled"
    } else if lower.contains("ffmpeg not available") {
        "no_ffmpeg"
    } else if lower.contains("media item not found") {
        "not_found"
    } else {
        "failed"
    };
    (status, err.to_string())
}

/// POST /api/media/items/sprite/generate —— 用户在媒体库详情显式触发生成。
///
/// 逐条串行调用 `ensure_preview_artifacts()`：同一编排真源内部先落浏览图，再走
/// `ensure_sprite_manifest()` 生成时间轴；两段都过 `transcode_slots()` 闸门
/// （BUG-780 / BUG-997），播放会话外才调用（BUG-1044 A）。单条失败不影响整批。
pub async fn generate_sprite_batch(
    State(st): State<Arc<AppState>>,
    Json(req): Json<SpriteGenerateRequest>,
) -> Result<Json<SpriteGenerateResponse>, ApiError> {
    if req.item_ids.is_empty() || req.item_ids.len() > 200 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "item_ids must contain 1..=200 ids",
        ));
    }
    let ids = dedup_sprite_ids(req.item_ids);

    let _batch_guard = SPRITE_BATCH_LOCK.lock().await;
    let mut results = Vec::with_capacity(ids.len());
    for id in ids {
        // BUG-1302 M4：显式生成也走唯一编排真源 —— 浏览图先落库，时间轴随后。
        let (status, reason, generated_poster) = match ensure_preview_artifacts(&st, id).await {
            Ok(out) => (out.status, out.reason, out.poster),
            Err(e) => {
                let (has_sprite, stored) = sprite_artifact_facts(&st, id).await;
                let (s, r) = sprite_generate_status(&e, has_sprite);
                (s, Some(r), stored)
            }
        };
        // BUG-1206：产物事实在返回前统一回读一次。ffmpeg 失败但旧雪碧图仍在盘，
        // 或浏览图编码失败但 media_item.poster 已存在，都必须原样交给面板显示。
        let (has_sprite, stored_poster) = sprite_artifact_facts(&st, id).await;
        let poster = generated_poster.or(stored_poster);
        let has_poster = poster.as_ref().is_some_and(|p| !p.trim().is_empty());
        results.push(SpriteGenerateResult {
            item_id: id,
            status,
            reason,
            poster,
            has_sprite,
            has_poster,
        });
    }
    Ok(Json(SpriteGenerateResponse { results }))
}

/// GET /api/media/items/sprite/status?ids=1,2,3 —— 纯读批量生成状态（BUG-1201 M5）。
///
/// 只查 SQLite + 磁盘标记，绝不调用 `ensure_sprite_manifest()` / spawn ffmpeg / 写 DB。
/// 面板再次打开靠它回填「哪些已经生成」，不再从空 state 开始。
#[derive(Debug, serde::Deserialize)]
pub struct SpriteStatusQuery {
    ids: String,
}

#[derive(Debug, serde::Serialize)]
pub struct SpriteStatusItem {
    item_id: i64,
    status: &'static str,
    reason: Option<String>,
    poster: Option<String>,
    /// BUG-1206：换图用雪碧图是否已在盘的只读事实。
    has_sprite: bool,
    has_poster: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct SpriteStatusResponse {
    items: Vec<SpriteStatusItem>,
}

pub async fn sprite_status_batch(
    State(st): State<Arc<AppState>>,
    Query(q): Query<SpriteStatusQuery>,
) -> Result<Json<SpriteStatusResponse>, ApiError> {
    let parsed = q
        .ids
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.parse::<i64>()
                .map_err(|_| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "ids must be integers"))
        })
        .collect::<Result<Vec<i64>, ApiError>>()?;
    if parsed.is_empty() || parsed.len() > 200 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ids must contain 1..=200 integers",
        ));
    }
    let ids = dedup_sprite_ids(parsed);
    let mut items = Vec::with_capacity(ids.len());
    for id in ids {
        let item = match st.store.get_media_item(id).await {
            Ok(Some(item)) => item,
            Ok(None) => {
                items.push(SpriteStatusItem {
                    item_id: id,
                    status: "not_found",
                    reason: Some("media item not found".to_string()),
                    poster: None,
                    has_sprite: false,
                    has_poster: false,
                });
                continue;
            }
            Err(e) => {
                items.push(SpriteStatusItem {
                    item_id: id,
                    status: "failed",
                    reason: Some(e.to_string()),
                    poster: None,
                    has_sprite: false,
                    has_poster: false,
                });
                continue;
            }
        };
        if item.kind != "video" || item.duration.unwrap_or(0) <= 0 {
            items.push(SpriteStatusItem {
                item_id: id,
                status: "not_applicable",
                reason: None,
                poster: None,
                has_sprite: false,
                has_poster: false,
            });
            continue;
        }
        let (sprite_ready, poster_ready) = sprite_artifacts_ready(&st, &item).await;
        let poster = item.poster.clone().filter(|p| !p.trim().is_empty());
        let status = sprite_status_of(sprite_ready, poster_ready);
        let reason = if sprite_ready && !poster_ready {
            Some("browse poster not persisted yet".to_string())
        } else if !sprite_ready {
            Some("sprite not generated yet".to_string())
        } else {
            None
        };
        items.push(SpriteStatusItem {
            item_id: id,
            status,
            reason,
            has_sprite: sprite_ready,
            has_poster: poster.is_some(),
            poster,
        });
    }
    Ok(Json(SpriteStatusResponse { items }))
}

// ---- BUG-1302 M5：图片生成后台任务（进程内队列，重启即清空） ----

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewJobRequest {
    #[serde(alias = "item_ids")]
    item_ids: Vec<i64>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewJobSnapshot {
    id: String,
    kind: &'static str,
    total: usize,
    completed: usize,
    current_item: Option<i64>,
    status: &'static str,
    reason: Option<String>,
    started_at: u64,
    ended_at: Option<u64>,
    cancel_requested: bool,
}

#[derive(Debug)]
struct PreviewJobState {
    snapshot: PreviewJobSnapshot,
    cancel_requested: bool,
}

static PREVIEW_JOBS: std::sync::LazyLock<
    tokio::sync::Mutex<std::collections::HashMap<String, PreviewJobState>>,
> = std::sync::LazyLock::new(|| tokio::sync::Mutex::new(std::collections::HashMap::new()));

fn preview_gate_reason(settings: &MediaPreviewSettings) -> Option<&'static str> {
    if !settings.ffmpeg_enabled {
        Some("ffmpeg 组件已停用（设置 → 插件 → ffmpeg）")
    } else if !settings.ffmpeg_available {
        Some("ffmpeg 可执行文件不可用（设置 → 插件 → ffmpeg 检查路径）")
    } else {
        None
    }
}

/// POST /api/media/preview/jobs —— 创建逐条串行的图片生成后台任务。
/// 取消只停止后续条目，当前已落盘产物保留（决策档 M4 / M5）。
pub async fn create_preview_job(
    State(st): State<Arc<AppState>>,
    Json(req): Json<PreviewJobRequest>,
) -> Result<Json<PreviewJobSnapshot>, ApiError> {
    if req.item_ids.is_empty() || req.item_ids.len() > 200 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "itemIds must contain 1..=200 ids",
        ));
    }
    let settings = read_media_preview_settings(&st).await;
    if let Some(reason) = preview_gate_reason(&settings) {
        return Err(ApiError::new(StatusCode::CONFLICT, reason));
    }
    let ids = dedup_sprite_ids(req.item_ids);
    let id = uuid::Uuid::new_v4().to_string();
    let snapshot = PreviewJobSnapshot {
        id: id.clone(),
        kind: "media-images",
        total: ids.len(),
        completed: 0,
        current_item: None,
        status: "queued",
        reason: None,
        started_at: now_epoch_secs(),
        ended_at: None,
        cancel_requested: false,
    };
    {
        let mut jobs = PREVIEW_JOBS.lock().await;
        jobs.insert(
            id.clone(),
            PreviewJobState {
                snapshot: snapshot.clone(),
                cancel_requested: false,
            },
        );
    }

    let jobs = &*PREVIEW_JOBS;
    let st_run = st.clone();
    let job_id = id.clone();
    tokio::spawn(async move {
        {
            let mut map = jobs.lock().await;
            if let Some(job) = map.get_mut(&job_id) {
                job.snapshot.status = "running";
            }
        }
        let mut first_error: Option<String> = None;
        for item_id in ids {
            let cancel_now = {
                let mut map = jobs.lock().await;
                let Some(job) = map.get_mut(&job_id) else { break };
                if job.cancel_requested {
                    job.snapshot.status = "cancelled";
                    job.snapshot.ended_at = Some(now_epoch_secs());
                    true
                } else {
                    job.snapshot.current_item = Some(item_id);
                    false
                }
            };
            if cancel_now {
                break;
            }
            let result = ensure_preview_artifacts(&st_run, item_id).await;
            if let Err(e) = &result {
                if first_error.is_none() {
                    first_error = Some(e.clone());
                }
            }
            {
                let mut map = jobs.lock().await;
                if let Some(job) = map.get_mut(&job_id) {
                    job.snapshot.completed += 1;
                    if let Err(e) = result {
                        job.snapshot.reason = Some(e);
                    }
                }
            }
        }
        let mut map = jobs.lock().await;
        if let Some(job) = map.get_mut(&job_id) {
            job.snapshot.current_item = None;
            job.snapshot.ended_at = Some(now_epoch_secs());
            job.snapshot.status = if job.cancel_requested {
                "cancelled"
            } else if first_error.is_some() {
                "failed"
            } else {
                "done"
            };
            job.snapshot.reason = first_error;
        }
    });
    Ok(Json(snapshot))
}

/// GET /api/media/preview/jobs —— 只读快照，不触发生成。
pub async fn list_preview_jobs() -> Result<Json<Vec<PreviewJobSnapshot>>, ApiError> {
    let mut items: Vec<PreviewJobSnapshot> = PREVIEW_JOBS
        .lock()
        .await
        .values()
        .map(|j| j.snapshot.clone())
        .collect();
    items.sort_by_key(|j| j.started_at);
    Ok(Json(items))
}

/// POST /api/media/preview/jobs/:id/cancel —— 只请求停止后续条目。
pub async fn cancel_preview_job(
    Path(id): Path<String>,
) -> Result<Json<PreviewJobSnapshot>, ApiError> {
    let mut jobs = PREVIEW_JOBS.lock().await;
    let Some(job) = jobs.get_mut(&id) else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "preview job not found"));
    };
    job.cancel_requested = true;
    job.snapshot.cancel_requested = true;
    if matches!(job.snapshot.status, "queued" | "running") {
        // running 保留到当前条目结束，避免 UI 误以为 ffmpeg 已经停了；
        // queued 没有在跑的 ffmpeg，可以立即结算。
        if job.snapshot.status == "queued" {
            job.snapshot.status = "cancelled";
            job.snapshot.ended_at = Some(now_epoch_secs());
        }
    }
    Ok(Json(job.snapshot.clone()))
}

/// GET /api/media/items/:id/thumb?w=320 —— 网格/封面用的**真缩略图**。
///
/// 为什么必须有这个端点：媒体库照片网格此前直接拿 `/raw`（**原图**，MB 级）当缩略图。
/// 一屏 50 格就是几百 MB 挤在同一个源的 6 条连接上，滚动态整页发卡 —— 这是「请求爆炸」
/// 里比 TG 缩略图更重的一档。本端点把单格字节压到 20–40KB，并**落盘缓存**，
/// 第二次浏览近乎零成本。
///
/// 语义边界（都是刻意为之，别顺手改）：
/// - **只服务 `kind == "photo"`**：视频封面由前端抽帧，不走这里。
/// - 未落盘的照片**不在这里回源**（那会把网格变成远端取图队列）⇒ 404，前端回落 `/raw`。
/// - 解不动（HEIC 等）⇒ 404 回落，**不让「没有缩略图」变成「图没了」**。
/// - `/raw` 与 `/stream` 的语义不受影响：它们仍投递原图/原流（BUG-117）。
pub async fn media_item_thumb(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(q): Query<ThumbQuery>,
) -> Result<Response, ApiError> {
    let w = q.w.unwrap_or(320).clamp(48, 1024);
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    if item.kind != "photo" {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "thumbnail endpoint only applies to photos",
        ));
    }
    let RawLocator::LocalPath(p) = resolve_raw_locator(&item) else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "photo has no local bytes (grid falls back to /raw)",
        ));
    };
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let path = crate::cache::resolve_managed_path(&download_root, &lib_root, &p).ok_or_else(|| {
        ApiError::new(
            StatusCode::FORBIDDEN,
            "media file path is outside the managed download root (BUG-323)",
        )
    })?;

    // 落盘缓存：同一 (条目, 宽度) 只解码一次。目录与 TG 缩略图缓存同级。
    let cache_path = st
        .config
        .db_path
        .parent()
        .map(|d| d.join("thumb-cache").join(format!("media_{id}_{w}.jpg")));
    if let Some(cp) = &cache_path {
        if let Ok(bytes) = std::fs::read(cp) {
            return Ok(thumb_response(bytes));
        }
    }

    // 解码 + 缩放放阻塞线程池：单张 4MP JPEG 解码约几十毫秒，不能占着 async runtime
    // 影响 TG 控制面（`/api/tg/*` 全在同一个 runtime 上）。
    let src = path.to_path_buf();
    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let data = std::fs::read(&src).map_err(|e| format!("read failed: {e}"))?;
        let img = image::load_from_memory(&data).map_err(|e| format!("decode failed: {e}"))?;
        let thumb = img.thumbnail(w, u32::MAX);
        let mut out = Vec::new();
        thumb
            .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Jpeg)
            .map_err(|e| format!("encode failed: {e}"))?;
        Ok(out)
    })
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("thumb task failed: {e}")))?
    .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, &e))?;

    if let Some(cp) = &cache_path {
        if let Some(dir) = cp.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(cp, &encoded);
    }
    Ok(thumb_response(encoded))
}

pub async fn media_item_raw(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;

    match resolve_raw_locator(&item) {
        // P2：file_path 是库内规范形式（相对 = 库根相对），投递前先解析。
        // BUG-323：解析后必须落在下载路径之内（下载路径是所有权限的限制路径）。
        RawLocator::LocalPath(p) => {
            let lib_root = st.store.library_root().await;
            let download_root = st.store.download_root().await;
            let p = crate::cache::resolve_managed_path(&download_root, &lib_root, &p)
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::FORBIDDEN,
                        "media file path is outside the managed download root (BUG-323)",
                    )
                })?
                .to_string_lossy()
                .into_owned();
            // BUG-443：ETag 的内容身份取条目 hash（主键单行读）；无 hash 时
            // `serve_local_file` 退回「大小 + 创建时间」，两者都与 mtime 解耦。
            let content_hash = st.store.item_content_hash(item.id).await.ok().flatten();
            serve_local_file(
                &p,
                Some(item.kind.as_str()),
                item.duration,
                &headers,
                content_hash.as_deref(),
            )
            .await
        }
        // 未落盘 → 路由层调传输域代理**原图**（不是缩略图）。
        RawLocator::TelegramPhoto {
            chat_id,
            message_id,
        } => {
            // 与在线流端点共用解析：Range 语义只有一处定义。
            let range = parse_range(headers.get(header::RANGE))?;
            match st.client.media(chat_id, message_id, range).await {
                Ok(stream) => Ok(media_stream_response(
                    stream,
                    range,
                    PHOTO_PROXY_CACHE_CONTROL,
                )),
                Err(ClientError::UnsatisfiableRange(total)) => Ok(media_range_not_satisfiable(
                    total,
                    PHOTO_PROXY_CACHE_CONTROL,
                )),
                Err(e) => {
                    // 取不到原图就如实报「无字节」，并留痕（不静默、不缩略图顶替）。
                    // 链路已断时给出可行动说明，避免把上游故障读成「图片不存在」。
                    let reason = e.to_string();
                    let hint = if st.client.link_alive() {
                        "full-size photo unavailable from telegram"
                    } else {
                        "MTProto link is down; restart orig-tg to recover"
                    };
                    st.push_log_throttled(
                        "raw_photo",
                        60,
                        format!(
                            "/api/media/items/{id}/raw: no local bytes for photo {chat_id}:{message_id} \
                             -> {reason} ({hint})"
                        ),
                    );
                    Err(ApiError::new(
                        StatusCode::NOT_FOUND,
                        &format!("photo has no local bytes and its full-size source is unavailable: {reason}"),
                    ))
                }
            }
        }
        // 无字节且不可回源：显式提示，不静默降级。
        RawLocator::Unavailable => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "item has no local file",
        )),
    }
}

// ---- 兼容流（BUG-208）：浏览器解不动的编码（实测整类 HEVC）按需转码 ----

/// Transcode variant: None is the legacy compatibility proxy; Some is a speed FRC variant.
///
/// BUG-590：相等性只由 `content_key`（内容身份，见 [`proxy_content_key`]）与档位决定；
/// `item_id` 仅用于日志、**不参与**相等性 —— 否则同一内容 hash 的多个来源会各自占坑，
/// 两个 ffmpeg 并发写同一个 `.part`。
#[derive(Clone, Debug)]
pub struct TranscodeKey {
    /// 仅日志展示。
    item_id: i64,
    content_key: String,
    speed_hundredths: Option<u16>,
}

impl PartialEq for TranscodeKey {
    fn eq(&self, other: &Self) -> bool {
        self.content_key == other.content_key
            && self.speed_hundredths == other.speed_hundredths
    }
}
impl Eq for TranscodeKey {}
impl std::hash::Hash for TranscodeKey {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.content_key.hash(state);
        self.speed_hundredths.hash(state);
    }
}

pub type TranscodeDone = tokio::sync::watch::Receiver<bool>;
static TRANSCODE_INFLIGHT: std::sync::OnceLock<
    std::sync::Mutex<HashMap<TranscodeKey, TranscodeDone>>,
> = std::sync::OnceLock::new();

fn transcode_inflight() -> &'static std::sync::Mutex<HashMap<TranscodeKey, TranscodeDone>> {
    TRANSCODE_INFLIGHT.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// 单飞表的**占坑守卫**（BUG-288）：`Drop` 即出表。
///
/// 修复前，出表只发生在 `transcode_pump` 里的 `finish()` 闭包中；于是存在两条
/// 「条目进了表、却永无 pump 为它 `finish`」的窗口：
///
/// 1. **spawn 前取消**（BUG-288 取证补充二「路径 A」）：`insert` 之后、
///    `tokio::spawn(pump)` 之前还有 `.part` metadata / `serve_local_file` /
///    `ffmpeg_config()` 三个 await，客户端断开 ⇒ hyper 丢弃 handler future ⇒
///    条目永久残留（实测：≈0.01 s 恒 503、ffmpeg 进程数 0，只能重启进程才解）。
/// 2. **pump 自身异常终止**：future 被 drop 或 panic ⇒ `finish` 永不执行。
///
/// 本守卫把「出表」上移为**作用域语义**：它在 `insert` 的**同一处**诞生，之后
/// 任何出口（正常 spawn、Range 早退、handler 被取消、panic）都必然出表。
/// 所有权随后随 pump future 一起 move，于是上述两条窗口一并兜住。
pub struct TranscodeSlot {
    key: TranscodeKey,
    /// 尚未出表。`finish()` 走正常收尾时置 `false`，`Drop` 便不再重复 remove。
    armed: bool,
}

impl TranscodeSlot {
    fn new(key: TranscodeKey) -> Self {
        Self { key, armed: true }
    }

    /// 显式出表（正常收尾）：之后 `Drop` 不再动表。幂等。
    fn disarm(&mut self) {
        if self.armed {
            self.armed = false;
            Self::remove(&self.key);
        }
    }

    fn remove(key: &TranscodeKey) {
        // 持锁区内只有 `HashMap::remove`——无 await、无 IO、不 panic（BUG-288
        // 取证补充二「结论 1」）。这里用 `if let Ok` 而非 `expect`：万一别处真把
        // 互斥锁毒化，宁可不出表，也不要让每个 handler / 每次收尾都 panic
        // （毒化后全站 500 远比一次泄漏严重）。
        if let Ok(mut m) = transcode_inflight().lock() {
            m.remove(key);
        }
    }
}

impl Drop for TranscodeSlot {
    fn drop(&mut self) {
        if self.armed {
            self.armed = false;
            Self::remove(&self.key);
        }
    }
}

/// 单飞角色：抢到坑 = 冷启动（带出表守卫）；没抢到 = 挂在 watch 上等。
pub enum Role {
    /// `(发送端, 出表守卫)`。守卫为 `None` ⇒ 锚点 live-only 流（BUG-226：没占过坑，
    /// 绝不能把可能属于别人的同键条目顶掉）。
    Start(tokio::sync::watch::Sender<bool>, Option<TranscodeSlot>),
    Wait(TranscodeDone),
}

/// 单飞占坑（BUG-288）。
///
/// 抢到 ⇒ `Role::Start`，且**守卫与 insert 同一处诞生**，故「insert 之后、spawn
/// 之前」这段窗口的任何出口都会出表；没抢到 ⇒ `Role::Wait`。
fn acquire_transcode_role(key: TranscodeKey) -> Role {
    // BUG-293/L1：**毒化不得 panic**。原为 `.expect("transcode map poisoned")`，而
    // `std::sync::Mutex` 在持锁线程 panic 后永久毒化 ⇒ 此后**每一次** `/stream` 请求
    // 都在这里 panic（全站播放永久失败，只能重启）。与本文件 `TITLE_BACKFILL_ATTEMPTS`
    // 同策略：取回内部值继续用，不让一次 panic 变成全局不可用。
    let mut m = transcode_inflight().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(rx) = m.get(&key) {
        return Role::Wait(rx.clone());
    }
    let (tx, rx) = tokio::sync::watch::channel(false);
    m.insert(key.clone(), rx);
    Role::Start(tx, Some(TranscodeSlot::new(key)))
}

/// 孤儿键接管（BUG-288）：**覆盖**已有条目并重新占坑。
///
/// 与 `acquire_transcode_role` 的差别是允许覆盖——被覆盖的那个条目已经被判定为
/// 孤儿（watch 发送端已死、代理未产出），若只 remove 不 insert，该键会在「无人
/// 认领」的状态下被后续请求再次撞上；必须**当场重新占坑**才能既恢复该变体、
/// 又保持单飞（后续请求仍走 `Wait`，不会各起一条 ffmpeg）。
fn reclaim_transcode_slot(
    key: TranscodeKey,
) -> (tokio::sync::watch::Sender<bool>, Option<TranscodeSlot>) {
    let (tx, rx) = tokio::sync::watch::channel(false);
    if let Ok(mut m) = transcode_inflight().lock() {
        m.insert(key.clone(), rx);
    }
    (tx, Some(TranscodeSlot::new(key)))
}

/// 挂在 watch 上等一次在途转码（BUG-288）。
///
/// 返回 `(proxy_ready, orphan)`：
/// - `proxy_ready`：`final_p` 已落盘 ⇒ 调用方直接 serve 代理；
/// - `orphan`：代理**未**落盘**且** watch 发送端已关闭 ⇒ 表里的这个键已经没有
///   任何 pump 会为它 `finish`（即路径 A 的孤儿条目）。调用方据此回收该键并
///   重新起转码，而不是把该变体永久钉死在 503。
///
/// 修复前这里只判「有没有文件」：无文件即 503，且从不删条目 ⇒ 孤儿键既出不去、
/// 也没人能再 Start，只能重启进程。
/// 单飞等待的**四种终局**（BUG-851）。
///
/// 旧实现只有「就绪 / 孤儿」二元，且最长阻塞 **600 s**：点开一集正在后台预烤的
/// 内容时，播放器就一直挂到烘焙结束（实测 302 s 源 ≈2–3 分钟黑屏），而此时磁盘上
/// 的 `.part` 早已能按 200/206 静态投递、实时流也能 200–500 ms 出首帧。
pub enum TranscodeWait {
    /// 正式代理已落盘 ⇒ 静态投递（可 seek）。
    Proxy,
    /// 烘焙在途但 `.part` 已有字节 ⇒ 立刻投递增长中的 `.part`，不等整片。
    Part,
    /// 单飞坑仍被活的 pump 占着，但一个字节都还没有 ⇒ 调用方自己起一路 live-only 流。
    InFlight,
    /// 坑里没有 pump 会 `finish`（handler 被取消 / pump panic）⇒ 回收重转。
    Orphan,
}

/// 等待预算：**只等到「这条连接能立刻开始投递」为止**，绝不等整片烘焙。
///
/// 取值依据（本机 live，2026-11-06）：ffmpeg 首片产出 200–500 ms、`.part` 落盘紧随；
/// 1.2 s 足以覆盖「烘焙正要改名成代理」的收尾窗口，又把最坏黑屏压到秒级。
pub const PLAY_WAIT_BUDGET: std::time::Duration = std::time::Duration::from_millis(1200);

/// 前台冷播**等后台转码槽**的上限（BUG-851 第二段）。
///
/// 转码槽只有 `核数/8` 夹在 1..=2 个；后台自愈/预烤占满时，前台若无限 `acquire().await`
/// 就是「响应头立刻 200、之后零字节、日志无 spawn」的永久黑屏（实测 25 s 仍未出字节）。
/// 800 ms 只用来覆盖「烘焙刚好要收尾、槽马上归还」的窗口；超过即降级 live-only
/// （不落盘、不占后台槽），后台烘焙不受影响，烤好后下次请求自然走 `.part`。
pub const FRONT_SLOT_BUDGET: std::time::Duration = std::time::Duration::from_millis(800);

/// `.part` 可投递性的轮询间隔：一次 `metadata` 而已，比 watch 更早发现首片落盘。
const PART_POLL_INTERVAL: std::time::Duration = std::time::Duration::from_millis(120);

/// 等到「能立刻投递」为止，返回四种终局之一（见 [`TranscodeWait`]）。
///
/// `budget` 是**最多阻塞时长**：期间轮询代理 / `.part` 是否可投递、pump 是否消失。
pub async fn wait_for_transcode(
    rx: &mut TranscodeDone,
    final_p: &std::path::Path,
    part_p: &std::path::Path,
    budget: std::time::Duration,
) -> TranscodeWait {
    let deadline = tokio::time::Instant::now() + budget;
    let mut pump_alive = true;
    loop {
        if tokio::fs::metadata(final_p).await.is_ok() {
            return TranscodeWait::Proxy;
        }
        if let Ok(meta) = tokio::fs::metadata(part_p).await {
            if meta.len() > 0 {
                return TranscodeWait::Part;
            }
        }
        if !pump_alive {
            return TranscodeWait::Orphan;
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return TranscodeWait::InFlight;
        }
        let tick = deadline.min(now + PART_POLL_INTERVAL);
        tokio::select! {
            changed = rx.changed() => {
                if changed.is_err() {
                    // 发送端已关闭：pump 从未启动 / 已被 drop / 已 panic。
                    pump_alive = false;
                }
            }
            _ = tokio::time::sleep_until(tick) => {}
        }
    }
}

/// Only accept declared player rates; never interpolate arbitrary input into FFmpeg filters.
fn parse_stream_speed(speed: Option<&str>) -> Result<Option<u16>, ApiError> {
    match speed {
        None | Some("1") => Ok(None),
        Some("0.5") => Ok(Some(50)),
        Some("0.75") => Ok(Some(75)),
        Some("1.25") => Ok(Some(125)),
        Some("1.5") => Ok(Some(150)),
        Some("2") => Ok(Some(200)),
        Some("3") => Ok(Some(300)),
        Some("4") => Ok(Some(400)),
        Some(_) => Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "unsupported stream speed; use one of 0.5, 0.75, 1.25, 1.5, 2, 3, 4",
        )),
    }
}

fn speed_value(speed_hundredths: u16) -> f64 {
    f64::from(speed_hundredths) / 100.0
}

/// Parse the optional `t` query param: a start anchor in **source-content**
/// seconds (BUG-226).
///
/// `Some(t)` asks the server to start the transcode at `t` instead of 0:00, so a
/// cold-cache deep-position entry plays instantly instead of waiting for the
/// transcode to chew through everything before the anchor. Values below 0.25s
/// are canonicalized to `None` (an anchor at 0 *is* the canonical proxy's
/// timeline; there is no reason to fork behaviour for it). The anchor is clamped
/// into the source so ffmpeg always has something to encode.
fn parse_stream_start(
    query: &HashMap<String, String>,
    src_duration: Option<i64>,
) -> Result<Option<f64>, ApiError> {
    let Some(raw) = query.get("t") else {
        return Ok(None);
    };
    let t: f64 = raw.trim().parse().map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid stream anchor; t must be seconds",
        )
    })?;
    if !t.is_finite() || t < 0.0 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid stream anchor; t must be a non-negative number of seconds",
        ));
    }
    if t < 0.25 {
        return Ok(None);
    }
    if let Some(d) = src_duration {
        if d > 0 {
            let cap = (d as f64 - 0.5).max(0.0);
            if t > cap {
                return Ok(Some(cap));
            }
        }
    }
    Ok(Some(t))
}

fn transformed_duration(duration_secs: Option<i64>, speed_hundredths: Option<u16>) -> Option<i64> {
    match (duration_secs, speed_hundredths) {
        (Some(duration), Some(speed)) if duration > 0 => {
            Some(((duration as f64 / speed_value(speed)).round() as i64).max(1))
        }
        (duration, _) => duration,
    }
}

/// H.264 编码档位（BUG: 高倍速实时转码 veryfast 跟不上 → 直播流被播放器反超而卡死）。
/// ≥3x 退让画质保“跟得上实时”：ultrafast + 更高 crf + 更低 fps。
///
/// **BUG-289 修正（2026-10-13，实测）**：`fps` **不得取 24**。
/// 24 fps 在 60 Hz 显示上不是整数倍刷新（60/24=2.5）⇒ 每帧交替占 2 或 3 个刷新周期
/// （3:2 pulldown）⇒ **规则性顿挫**。实测 4x 冷直播：`presented=24fps`、
/// 帧间隔 p50 = **49.8 ms**（=3 刷新）、`gt50 = 168` —— 即约 1/3 的帧多占一个刷新周期，
/// 肉眼就是「一顿一顿」。改为 **30**（60 与 120 的公约数 ⇒ 每帧恰好 2/4 个刷新周期）后
/// 帧间隔应回到 ~33.3 ms 且 `gt50`≈0。
///
/// **为何降 fps 并不换来性能**：输出时间轴被 `setpts/速度` 压缩，总输出帧数 =
/// `时长/速度 × fps`。4x@30fps 的总帧数只有 1x@30fps 的 1/4 ⇒ 高倍速的**编码负载更低**
/// （解码帧数不随速度变），故「≥3x 降 fps 保实时」的前提不成立；24 fps 纯属白白引入抖动。
#[derive(Clone, Copy)]
pub struct EncodeProfile {
    preset: &'static str,
    crf: u8,
    fps: u16,
}

fn encode_profile(speed_hundredths: u16) -> EncodeProfile {
    if speed_hundredths >= 300 {
        // BUG-289：30（而非 24）—— 60 Hz/120 Hz 的公约数，避免 3:2 pulldown 抖动。
        EncodeProfile { preset: "ultrafast", crf: 28, fps: 30 }
    } else {
        EncodeProfile { preset: "veryfast", crf: 23, fps: 30 }
    }
}

/// 无倍速（兼容代理，BUG-208）所用档位。
///
/// 必须与 pump 中 `speed_hundredths = None` 时的历史默认值**逐字一致**
/// （`veryfast` / `crf 23` / `fpsmax 30`）——抽成常量是为了让「文件名里写的指纹」
/// 与「pump 真正下给 ffmpeg 的参数」同源，不再两处各写一份魔数。
const COMPAT_ENCODE_PROFILE: EncodeProfile = EncodeProfile {
    preset: "veryfast",
    crf: 23,
    fps: 30,
};

fn encode_profile_for(speed_hundredths: Option<u16>) -> EncodeProfile {
    speed_hundredths
        .map(encode_profile)
        .unwrap_or(COMPAT_ENCODE_PROFILE)
}

/// 编码档位指纹（BUG-291）。
///
/// 把档位的实质参数（`preset` / `crf` / `fps`）折叠成一个**确定性**、文件系统安全
/// 的短标记。必须确定性：不得用 `DefaultHasher` 之类运行期不稳定的哈希，否则同一
/// 档位两次请求会算出不同名字 ⇒ 每次都重转，「秒开」就没了。
fn encode_profile_fingerprint(p: EncodeProfile) -> String {
    format!("{}-crf{}-{}fps", p.preset, p.crf, p.fps)
}

/// 代理与单飞的**内容身份键**（BUG-590）：有 `content_hash` ⇒ 直接用 hash ——
/// 同一内容的多个来源（同 hash 挂源、重缓存副本等）共享同一份转码产物与同一个
/// 单飞坑，谁转过谁都秒开；无 hash ⇒ 回退条目 id。
pub(crate) fn proxy_content_key(content_hash: Option<&str>, item_id: i64) -> String {
    match content_hash.map(str::trim) {
        Some(h) if !h.is_empty() => h.to_string(),
        _ => item_id.to_string(),
    }
}

/// 代理变体文件名（BUG-291）：**带档位指纹**。
///
/// 旧命名只有 `(item_id, speed)`，改了 `encode_profile` 之后文件名不变 ⇒
/// 命中判据（`metadata(final_p)` 只判存在）会永久沿用旧档位产出的陈旧代理
/// （BUG-289 实测某 4x 代理仍是旧档 30 fps）。把指纹折进名字后，档位一改 ⇒
/// 名字变 ⇒ 旧代理自然失效、不可能再被命中。
///
/// `speed_hundredths = None`（兼容代理）同样带指纹：它的档位由
/// `COMPAT_ENCODE_PROFILE` 定义，改了也应失效重建。
fn proxy_variant_for(
    content_key: &str,
    speed_hundredths: Option<u16>,
    profile: EncodeProfile,
) -> String {
    let fp = encode_profile_fingerprint(profile);
    match speed_hundredths {
        Some(speed) => format!("{content_key}-speed-{speed}-{fp}.mp4"),
        None => format!("{content_key}-{fp}.mp4"),
    }
}

/// 当前档位下的代理变体文件名（BUG-291）。
///
/// BUG-783 起 `pub(crate)`：剧集详情要用**同一个**变体名判断「这一集能不能直放」，
/// 自己拼文件名会在档位变更后与播放链路错开（清单说就绪、实际命中不了）。
pub(crate) fn proxy_variant(content_key: &str, speed_hundredths: Option<u16>) -> String {
    proxy_variant_for(content_key, speed_hundredths, encode_profile_for(speed_hundredths))
}

fn speed_video_filter(speed_hundredths: u16, fps: u16) -> String {
    format!("setpts=(PTS-STARTPTS)/{:.2},fps={}", speed_value(speed_hundredths), fps)
}

/// Keep every atempo stage in FFmpeg's supported [0.5, 2.0] range.
fn atempo_filter(speed_hundredths: u16) -> String {
    let mut remaining = speed_value(speed_hundredths);
    let mut filters = Vec::new();
    while remaining > 2.0 {
        filters.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    while remaining < 0.5 {
        filters.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    filters.push(format!("atempo={remaining:.2}"));
    format!("asetpts=PTS-STARTPTS,{}", filters.join(","))
}

fn stream_mode_header(speed_hundredths: Option<u16>, fallback: &'static str) -> HeaderValue {
    match speed_hundredths {
        Some(speed) => HeaderValue::from_str(&format!("decimate={}", speed_value(speed)))
            .unwrap_or_else(|_| HeaderValue::from_static(fallback)),
        None => HeaderValue::from_static(fallback),
    }
}

// ─────────── 转码失败留痕与自愈（BUG-637 / BUG-653） ───────────
//
// 病根（BUG-637）：转码泵失败只写一行 `tracing::warn` 就把 `.part` 删掉。前端只知道
// 「播不动」，服务端日志事后也翻不到（日志会滚动），于是同一集每次点都重试同一段坏路径、
// 每次都失败 —— 用户描述为「一直无法缓存，后续一直出问题」，却没有任何状态可看。
//
// 病根（BUG-653）：那个状态**只是显示**。失败标记没有重试时间、没有次数，也没有任何
// 后台循环去消费它；唯一的修复入口「重建缓存」跑的还是同一条 ffmpeg 命令 ⇒ 一次失败
// 就把这条内容钉死。用户原话：「转码失败的视频一直就失败了,永远不会修复」。
//
// 落点选**代理目录里的标记文件**而不是数据库：
//   · 与代理同生命周期、同目录，清理代理时天然一起清；
//   · 不需要 schema 迁移（本轮不改库）；
//   · `probe=1` 一次 `stat` 就能答「这条内容上次转失败了吗」，不查表不加锁。
const PROXY_FAIL_SUFFIX: &str = ".failed.json";

/// 雪碧图生成失败负缓存后缀（与转码失败标记同目录、互不干扰）。BUG-780：解不动的源
/// （BUG-122 的 MPEG-TS 误命名 .mp4）每次请求都裸 spawn ffmpeg 必败，必须记失败并按
/// 退避挡住，否则后台 ffmpeg 无限堆积导致系统崩溃。
const SPRITE_FAIL_SUFFIX: &str = ".sprite.failed.json";

/// 雪碧图失败退避阶梯（秒），与转码阶梯同源思路：失败越久越久等。
const SPRITE_BACKOFF_SECS: [u64; 5] = [60, 300, 900, 3600, 21600];
const SPRITE_MAX_AUTO_ATTEMPTS: u32 = 5;

#[derive(serde::Serialize, serde::Deserialize, Default)]
pub struct SpriteFailure {
    attempts: u32,
    next_at: u64,
    reason: String,
    exhausted: bool,
}

/// 自动重试的退避阶梯（秒）：1m → 5m → 15m → 1h → 6h（封顶）。
///
/// 为什么封顶而不是放弃：转码失败的绝大多数成因是**瞬时**的（多任务抢占 CPU、
/// 磁盘抖动、客户端断流把 ffmpeg 顶死触发 30s 无出流判定），一次失败不代表这条
/// 内容永远转不了；但「永不放弃」又会让真的转不了的文件每 60s 烧一次 CPU。
const RETRY_BACKOFF_SECS: [u64; 5] = [60, 300, 900, 3600, 21600];

/// 陈旧 `.part` 的判定阈值：活着的转码每秒钟都在写，30 分钟没有 mtime 变化 = 没人写。
const STALE_PART_SECS: u64 = 1800;

/// 一条转码失败记录（落 `<content_key>.failed.json`）。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct TranscodeFailure {
    /// 首次失败时间（epoch 秒）。
    #[serde(default)]
    at: u64,
    /// 最后一次失败原因（ffmpeg stderr 尾部，拿不到才退化到退出码）。
    #[serde(default)]
    reason: String,
    /// 连续失败次数。成功即整份标记被删，所以它只增不减直到成功。
    #[serde(default)]
    attempts: u32,
    /// 下一次自动重试时间（epoch 秒）。0 = 老格式（没有这个字段）⇒ 视为立即到期。
    #[serde(default, rename = "nextAt")]
    next_at: u64,
    /// 关联条目（自愈循环靠它反查源文件）。旧标记没有 ⇒ 跳过，不猜。
    #[serde(default, rename = "itemId")]
    item_id: i64,
    /// 自动重试**已用尽**（BUG-710）。
    ///
    /// 为什么必须落盘这个布尔：`attempts` 只增不减，退避下标又被夹在最后一档
    /// （`RETRY_BACKOFF_SECS[4] = 6h`），于是「第 60 次失败」和「第 6 次失败」在数据上
    /// 长得一模一样 —— 自愈循环永远认为「还没到上限」，用户看到的就是
    /// 「第 5 次 · 02:08 自动重试」一路往后滚，永不停止。
    ///
    /// 置 true 后自愈循环**跳过**该条（`next_at` 同时归零表示「不再自动排期」）；
    /// 只有用户手动「立即重试 / 重建缓存」才会清回 false。
    #[serde(default)]
    exhausted: bool,
}

/// 自动重试上限（BUG-710）：连续失败到这个次数就停下等人看。
///
/// 与退避阶梯的长度对齐（5 档：60s / 5m / 15m / 1h / 6h）—— 走完全部阶梯仍失败，
/// 说明不是瞬时抖动（抢占、磁盘抖动），再重试只是把「没人管」伪装成「在努力」。
const MAX_AUTO_ATTEMPTS: u32 = 5;

fn proxy_fail_path(proxy_dir: &std::path::Path, content_key: &str) -> std::path::PathBuf {
    proxy_dir.join(format!("{content_key}{PROXY_FAIL_SUFFIX}"))
}

fn now_epoch_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 第 `attempts` 次失败之后等多久再试（`attempts` 从 1 起算）。
fn retry_delay_secs(attempts: u32) -> u64 {
    let idx = (attempts.max(1) as usize - 1).min(RETRY_BACKOFF_SECS.len() - 1);
    RETRY_BACKOFF_SECS[idx]
}

/// 记下一条失败（尽力而为：写不下去也绝不打断转码主流程）。
///
/// 写之前先读旧记录：`attempts` 必须累加，否则退避永远停在第一档（每秒重试一次）。
pub async fn record_transcode_failure(
    proxy_dir: &std::path::Path,
    content_key: &str,
    item_id: i64,
    reason: &str,
) {
    let prev = read_failure_record(proxy_dir, content_key).await;
    let attempts = prev.as_ref().map(|p| p.attempts).unwrap_or(0) + 1;
    // 只留最后一行 + 300 字符：ffmpeg 的 stderr 常常是「一大段 banner + 真正的错」。
    let tail: String = reason
        .lines()
        .filter(|l| !l.trim().is_empty())
        .last()
        .unwrap_or(reason)
        .trim()
        .chars()
        .take(300)
        .collect();
    let now = now_epoch_secs();
    // BUG-710：走完全部退避阶梯仍失败 ⇒ 停止自动重试（终态）。
    // `next_at` 同时归零：0 在扫描侧表示「立即到期」，所以扫描必须先看 `exhausted`，
    // 否则这里的归零会被读成「马上再来一次」——那正是要修的那个无限循环。
    let exhausted = attempts >= MAX_AUTO_ATTEMPTS;
    let payload = TranscodeFailure {
        at: prev.map(|p| p.at).filter(|v| *v > 0).unwrap_or(now),
        reason: tail,
        attempts,
        next_at: if exhausted {
            0
        } else {
            now + retry_delay_secs(attempts)
        },
        item_id,
        exhausted,
    };
    if let Ok(body) = serde_json::to_string(&payload) {
        let _ = tokio::fs::write(proxy_fail_path(proxy_dir, content_key), body).await;
    }
}

pub async fn clear_transcode_failure(proxy_dir: &std::path::Path, content_key: &str) {
    let _ = tokio::fs::remove_file(proxy_fail_path(proxy_dir, content_key)).await;
}

/// 读一条失败记录。兼容只有 `{at, reason}` 的老标记（缺省字段用 Default 补）。
pub async fn read_failure_record(
    proxy_dir: &std::path::Path,
    content_key: &str,
) -> Option<TranscodeFailure> {
    let body = tokio::fs::read_to_string(proxy_fail_path(proxy_dir, content_key))
        .await
        .ok()?;
    match serde_json::from_str::<TranscodeFailure>(&body) {
        Ok(mut r) => {
            if r.reason.is_empty() {
                r.reason = body.trim().chars().take(300).collect();
            }
            Some(r)
        }
        // 非 JSON（早期直接写一句纯文本）也算一条失败，按老语义兜住。
        Err(_) => Some(TranscodeFailure {
            at: 0,
            reason: body.trim().chars().take(300).collect(),
            attempts: 1,
            next_at: 0,
            item_id: 0,
            exhausted: false,
        }),
    }
}

/// ffmpeg 可执行文件名（平台差异只在这一个常量）。
const FFMPEG_EXE: &str = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
/// ffprobe 同装于 ffmpeg 旁（BUG-573：视频格式采集；**可选**依赖，缺失走降级契约）。
const FFPROBE_EXE: &str = if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" };

/// 工具解析链（BUG-208 六候选，BUG-573 起与 ffprobe 共享）：
///   1. env 显式指定（`ORIG_FFMPEG_PATH` / `ORIG_FFPROBE_PATH`，最高优先）；
///   2. sidecar 同目录（打包布局）；
///   3. `<TG 数据目录>/bin/`；
///   4. `<应用 bin 目录>`（`%LocalAppData%\OrigHub\bin`，dev 与生产通吃的安装位）；
///   5. `<TG 数据目录>/../bin/`（生产布局 `%LocalAppData%\OrigHub\{tg,bin}`）；
///   6. `PATH`。
/// 找不到返回 None——调用方决定语义：stream 501（可行动指引），format 降级
/// `{"available":false}`（BUG-573：插件形态，ffprobe 是可选依赖）。
fn resolve_tool_path(
    exe: &str,
    explicit_env: &str,
    tg_data_dir: &std::path::Path,
) -> Option<PathBuf> {
    resolve_tool_path_with_source(exe, explicit_env, tg_data_dir).map(|(p, _)| p)
}

/// 与 [`resolve_tool_path`] 同一条六候选链，但保留命中来源（BUG-1250 诊断）。
fn resolve_tool_path_with_source(
    exe: &str,
    explicit_env: &str,
    tg_data_dir: &std::path::Path,
) -> Option<(PathBuf, ToolSource)> {
    let explicit = std::env::var(explicit_env).ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(std::path::Path::to_path_buf));
    // BUG-572：`%LocalAppData%\OrigHub\bin` 是 dev 与生产通吃的安装位，但它
    // **不是**从注册表来的标准用户 env——服务账户、计划任务、被裁剪的沙箱 shell
    // （实证：本机 dev 栈由缺 `LOCALAPPDATA` 的进程树拉起 ⇒ 候选 4 全灭 ⇒ 501）
    // 都可能没有它。安装位相对 `USERPROFILE` 是确定性的（`<USERPROFILE>\AppData\Local`），
    // 所以 env 缺失时按 USERPROFILE 推导，不让「装了 ffmpeg 却找不到」这种状态可表达。
    let app_bin = app_bin_dir(
        std::env::var("LOCALAPPDATA").ok().as_deref(),
        std::env::var("USERPROFILE").ok().as_deref(),
    );
    let path_var = std::env::var("PATH").ok();
    resolve_tool_from_with_source(
        exe,
        explicit.as_deref(),
        exe_dir.as_deref(),
        tg_data_dir,
        app_bin.as_deref(),
        path_var.as_deref(),
    )
}

/// ffprobe 解析（BUG-573）：与 ffmpeg 同一条六候选链、同一个安装位。
fn resolve_ffprobe_path(tg_data_dir: &std::path::Path) -> Option<PathBuf> {
    resolve_ffprobe_path_with_source(tg_data_dir).map(|(p, _)| p)
}

/// 同 [`resolve_ffprobe_path`]，但保留 ToolSource 供 format 失败诊断。
fn resolve_ffprobe_path_with_source(
    tg_data_dir: &std::path::Path,
) -> Option<(PathBuf, ToolSource)> {
    resolve_tool_path_with_source(FFPROBE_EXE, "ORIG_FFPROBE_PATH", tg_data_dir)
}

/// 应用 bin 目录推导（BUG-572）：`LOCALAPPDATA` 优先；缺失时按
/// `<USERPROFILE>\AppData\Local` 确定性推导。两者皆缺返回 None。
pub(crate) fn app_bin_dir(
    local_appdata: Option<&str>,
    userprofile: Option<&str>,
) -> Option<std::path::PathBuf> {
    let base = match (local_appdata, userprofile) {
        (Some(l), _) => std::path::PathBuf::from(l),
        (None, Some(u)) => std::path::Path::new(u).join("AppData").join("Local"),
        (None, None) => return None,
    };
    Some(base.join("OrigHub").join("bin"))
}

/// 纯函数版解析链（便于单测）：不读 env、不做副作用，只 stat 文件。
fn resolve_tool_from(
    exe: &str,
    explicit: Option<&str>,
    exe_dir: Option<&std::path::Path>,
    tg_data_dir: &std::path::Path,
    app_bin: Option<&std::path::Path>,
    path_var: Option<&str>,
) -> Option<PathBuf> {
    resolve_tool_from_with_source(exe, explicit, exe_dir, tg_data_dir, app_bin, path_var)
        .map(|(p, _)| p)
}

/// 工具命中的**来源档**（§3.4.1：manual > managed > system）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolSource {
    /// 手动指定（env / app_setting `ffmpeg.path` 命中且文件存在）。
    Manual,
    /// 托管安装位（sidecar 同目录 / `<数据目录>/bin` / 应用 bin）。
    Managed,
    /// 系统 PATH。
    System,
}

impl ToolSource {
    fn as_str(self) -> &'static str {
        match self {
            ToolSource::Manual => "manual",
            ToolSource::Managed => "managed",
            ToolSource::System => "system",
        }
    }
}

/// [`resolve_tool_from`] 的带来源版：`explicit` 命中 = Manual，六候选安装位 = Managed，
/// PATH = System。BUG-579（ELT-T05）起 ffmpeg 解析需要如实上报来源。
fn resolve_tool_from_with_source(
    exe: &str,
    explicit: Option<&str>,
    exe_dir: Option<&std::path::Path>,
    tg_data_dir: &std::path::Path,
    app_bin: Option<&std::path::Path>,
    path_var: Option<&str>,
) -> Option<(PathBuf, ToolSource)> {
    if let Some(v) = explicit {
        let p = orig_core::paths::expand_tilde(v.trim());
        if p.is_file() {
            return Some((p, ToolSource::Manual));
        }
    }
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Some(d) = exe_dir {
        cands.push(d.join(exe));
    }
    cands.push(tg_data_dir.join("bin").join(exe));
    if let Some(ab) = app_bin {
        cands.push(ab.join(exe));
    }
    if let Some(parent) = tg_data_dir.parent() {
        cands.push(parent.join("bin").join(exe));
    }
    for p in cands {
        if p.is_file() {
            return Some((p, ToolSource::Managed));
        }
    }
    if let Some(pv) = path_var {
        for dir in std::env::split_paths(pv) {
            let p = dir.join(exe);
            if p.is_file() {
                return Some((p, ToolSource::System));
            }
        }
    }
    None
}

/// ffmpeg 名字进链的薄包装（保留旧名：解析链单测仍以它为名；生产路径已改走
/// `resolve_ffmpeg_tool_from` 的带来源链，BUG-579）。
#[cfg_attr(not(test), allow(dead_code))]
fn resolve_ffmpeg_from(
    explicit: Option<&str>,
    exe_dir: Option<&std::path::Path>,
    tg_data_dir: &std::path::Path,
    app_bin: Option<&std::path::Path>,
    path_var: Option<&str>,
) -> Option<PathBuf> {
    resolve_tool_from(
        FFMPEG_EXE,
        explicit,
        exe_dir,
        tg_data_dir,
        app_bin,
        path_var,
    )
}

/// BUG-573：从 ffprobe 的 `-show_format -show_streams` JSON 里抽**紧凑格式摘要**。
/// 纯函数（单测钉真实输出形态）：只留人看得懂且 UI 直出的字段，音轨/字幕流丢弃。
/// 没有 video 流（纯音频/图片）返回 None——调用方按「探测无果」降级，不落缓存。
fn extract_format(probe: &serde_json::Value) -> Option<serde_json::Value> {
    let streams = probe.get("streams")?.as_array()?;
    let v = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|c| c.as_str()) == Some("video"))?;
    // BUG-982：音频轨与位深同样决定「本机能不能直解」（mp4 里装 AC3、10bit HEVC
    // 都是解不动但视频编码看起来正常的组合）。缺它们，信息弹窗只能报一半事实。
    let a = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|c| c.as_str()) == Some("audio"));
    let fmt = probe.get("format")?;
    // `format_name` 是逗号串（如 `mov,mp4,m4a,3gp,3g2,mj2`），取首个短名；
    // matroska/webm 特例成用户认识的容器名。
    let raw_container = fmt
        .get("format_name")
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let container = match raw_container {
        "matroska,webm" => "mkv/webm".to_string(),
        _ => raw_container
            .split(',')
            .next()
            .unwrap_or(raw_container)
            .trim()
            .to_string(),
    };
    let codec = v
        .get("codec_name")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let width = v.get("width").and_then(|x| x.as_i64());
    let height = v.get("height").and_then(|x| x.as_i64());
    let duration_secs = fmt
        .get("duration")
        .and_then(|x| x.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .map(|d| d.round() as i64);
    let size_bytes = fmt
        .get("size")
        .and_then(|x| x.as_str())
        .and_then(|s| s.parse::<u64>().ok());
    let bitrate = fmt
        .get("bit_rate")
        .and_then(|x| x.as_str())
        .and_then(|s| s.parse::<u64>().ok());
    if container.is_empty() && codec.is_empty() {
        return None;
    }
    let audio_codec = a
        .and_then(|s| s.get("codec_name"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let audio_channels = a.and_then(|s| s.get("channels")).and_then(|x| x.as_i64());
    let pix_fmt = v
        .get("pix_fmt")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let profile = v
        .get("profile")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    Some(json!({
        "schema": FORMAT_SCHEMA,
        "container": container,
        "codec": codec,
        "profile": profile,
        "pixFmt": pix_fmt,
        "bitDepth": bit_depth_from(
            &pix_fmt,
            &profile,
            v.get("bits_per_raw_sample")
                .and_then(|x| x.as_str())
                .and_then(|s| s.trim().parse::<i64>().ok()),
        ),
        "audioCodec": audio_codec,
        "audioChannels": audio_channels,
        "width": width,
        "height": height,
        "durationSecs": duration_secs,
        "sizeBytes": size_bytes,
        "bitrate": bitrate,
    }))
}

/// 摘要版本。**加字段必须递增**：缓存里存的是整份 JSON，不会自己长出新键 ——
/// 旧版本缓存读到就重探，否则老条目永远没有音频编码/位深（BUG-982）。
const FORMAT_SCHEMA: i64 = 2;

/// 由 ffprobe 的 `bits_per_raw_sample` / `pix_fmt` 判位深。
///
/// `nv12` / `p010le` 这类名字里的数字**不是位深**（NV12 是 8bit 的 4:2:0），
/// 所以不能取「尾部数字」—— 只认明确的后缀（`10le`/`12be`/`16le`…），
/// 并按 `bits_per_raw_sample` 优先。都没有就按 8（H.264 的绝大多数）。
fn bit_depth_from(pix_fmt: &str, profile: &str, bits_per_raw: Option<i64>) -> i64 {
    if let Some(b) = bits_per_raw {
        if (8..=16).contains(&b) {
            return b;
        }
    }
    let lower = pix_fmt.to_ascii_lowercase();
    for (suffix, depth) in [
        ("16le", 16),
        ("16be", 16),
        ("14le", 14),
        ("14be", 14),
        ("12le", 12),
        ("12be", 12),
        ("10le", 10),
        ("10be", 10),
    ] {
        if lower.ends_with(suffix) {
            return depth;
        }
    }
    if profile.to_ascii_lowercase().contains("10") {
        return 10;
    }
    8
}

/// BUG-573：跑一次 ffprobe（10s 超时），成功返回格式摘要 JSON。
pub async fn ffprobe_format(ffprobe: &std::path::Path, file: &std::path::Path) -> Option<serde_json::Value> {
    let out = match tokio::time::timeout(
        std::time::Duration::from_secs(10),
        orig_core::proc::hidden_tokio_command(ffprobe)
            .args(["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"])
            .arg(file)
            .output(),
    )
    .await
    {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            tracing::warn!(
                target: "orig_media::format",
                "ffprobe spawn failed file={} ffprobe={} error={}",
                file.display(),
                ffprobe.display(),
                e
            );
            return None;
        }
        Err(_) => {
            tracing::warn!(
                target: "orig_media::format",
                "ffprobe timeout file={} ffprobe={}",
                file.display(),
                ffprobe.display()
            );
            return None;
        }
    };
    if !out.status.success() || out.stdout.is_empty() {
        tracing::warn!(
            target: "orig_media::format",
            "ffprobe failed file={} ffprobe={} status={:?} stdout_bytes={} stderr={}",
            file.display(),
            ffprobe.display(),
            out.status.code(),
            out.stdout.len(),
            String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()
        );
        return None;
    }
    let probe: serde_json::Value = match serde_json::from_slice(&out.stdout) {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(
                target: "orig_media::format",
                "ffprobe json parse failed file={} ffprobe={} stdout_bytes={} error={}",
                file.display(),
                ffprobe.display(),
                out.stdout.len(),
                e
            );
            return None;
        }
    };
    let got = extract_format(&probe);
    if got.is_none() {
        tracing::warn!(target: "orig_media::format", "ffprobe produced no format for {}", file.display());
    }
    got
}

/// `GET /api/media/items/:id/format` — 视频格式摘要（BUG-573，可选依赖契约）。
///
/// 降级铁律：ffprobe 是**可选**依赖（orig-tg 是插件形态），缺它**不是错误**——
/// 一律 200 + `{"available":false, ...}`，前端静默隐藏；缓存只存成功采集，
/// 不可用不落库（装上 ffprobe 后下一次请求即得真数据）。
pub async fn media_item_format(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    // 命中缓存直接回（缓存里就是摘要本体，不含 available 包装）。
    if let Ok(Some(cached)) = st.store.get_item_format_json(id).await {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&cached) {
            // BUG-982：旧 schema 的缓存缺音频编码/位深 —— 当作没采集过，落到下面重探覆盖。
            let schema = v.get("schema").and_then(|x| x.as_i64()).unwrap_or(0);
            if schema >= FORMAT_SCHEMA {
                // BUG-1070：存量条目的 format_json 早就有 durationSecs，却从没落列；
                // 详情信息行读的是 media_item.duration，所以「能播但时长是 —」。
                // 命中缓存也补一次（只补空），不必等下一次 ffprobe 重探。
                if item.duration.is_none() {
                    if let Some(secs) = v.get("durationSecs").and_then(|x| x.as_i64()) {
                        if secs > 0 {
                            let _ = st.store.backfill_item_duration(id, secs).await;
                        }
                    }
                }
                // BUG-1047：把可播性布尔随 format 一起下发 —— 播放端只读这一个真源，
                // 不再各自跑黑名单 / 运行时试错切源。
                let direct_playable = crate::media::derive_direct_playable(Some(&cached));
                return Ok(Json(json!({
                    "available": true,
                    "format": v,
                    "directPlayable": direct_playable,
                })).into_response());
            }
        }
    }
    let unavailable = |reason: &str| json!({ "available": false, "reason": reason });
    let Some(p) = item.file_path.clone() else {
        return Ok(Json(unavailable("no local file")).into_response());
    };
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let Some(src) = crate::cache::resolve_managed_path(&download_root, &lib_root, &p) else {
        return Ok(Json(unavailable("path outside managed root")).into_response());
    };
    if tokio::fs::metadata(&src).await.is_err() {
        return Ok(Json(unavailable("source file missing")).into_response());
    }
    let Some((ffprobe, ffprobe_source)) = resolve_ffprobe_path_with_source(&st.store.data_dir()) else {
        return Ok(Json(unavailable("ffprobe not available")).into_response());
    };
    match ffprobe_format(&ffprobe, &src).await {
        Some(fmt) => {
            tracing::info!(
                target: "orig_media::format",
                "format probe ok item={} ffprobe={} source={}",
                id,
                ffprobe.display(),
                ffprobe_source.as_str()
            );
            let body = fmt.to_string();
            // BUG-1047：先派生可播性布尔（同一份 format 摘要），再落库 + 下发。
            let direct_playable = crate::media::derive_direct_playable(Some(&body));
            let _ = st.store.set_item_format_json(id, &body).await;
            // 顺手回填空缺的宽高（只补空，不覆盖入库元数据）。
            if let (Some(w), Some(h)) = (
                fmt.get("width").and_then(|x| x.as_i64()),
                fmt.get("height").and_then(|x| x.as_i64()),
            ) {
                let _ = st.store.backfill_item_dims(id, w, h).await;
            }
            // BUG-1070：时长同样只写进 format_json 会让信息行恒显「—」，
            // 顺手落列（只补空、正数才算数）。
            if let Some(secs) = fmt.get("durationSecs").and_then(|x| x.as_i64()) {
                if secs > 0 {
                    let _ = st.store.backfill_item_duration(id, secs).await;
                }
            }
            Ok(Json(json!({
                "available": true,
                "format": fmt,
                "directPlayable": direct_playable,
            })).into_response())
        }
        None => {
            tracing::warn!(
                target: "orig_media::format",
                "format probe failed item={} file={} ffprobe={} source={}",
                id,
                src.display(),
                ffprobe.display(),
                ffprobe_source.as_str()
            );
            Ok(Json(unavailable("probe failed")).into_response())
        }
    }
}

/// §2.5.7 + §3.4.2（design engine-lock-thread-ffmpeg）：ffmpeg 能力配置进程级缓存。
///
/// `OnceCell` 无法失效（EL-P5：改设置必须重启 = 不可接受）⇒ **epoch + 缓存值**：
/// 设置写入成功后 `FFMPEG_EPOCH.fetch_add(1)`，下一次读取按新 epoch 重探，
/// **不要求重启进程**。`FfmpegConfig` 已带 `hw_encoder`（hwencode 开关的生效载体）。
static FFMPEG_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static FFMPEG_SNAPSHOT: tokio::sync::RwLock<Option<(u64, FfmpegConfig, FfmpegToolsSnapshot)>> =
    tokio::sync::RwLock::const_new(None);

/// 设置写入成功后调用（S-F2）：下一次重探按新设置执行，**无需重启进程**。
fn bump_ffmpeg_epoch() {
    FFMPEG_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

/// ffmpeg 组件**运行时设置**（S-F1 schema，design engine-lock-thread-ffmpeg §3.3）。
///
/// 链：**env > app_setting(`ffmpeg.*`) > 默认**（S-F1 既定优先级，不新增档位）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FfmpegRuntimeSettings {
    /// `ffmpeg.enabled`（默认 **true**；false ⇒ 不做兼容流，代理命中不受影响，EL-P7）。
    enabled: bool,
    /// 手动路径（env `ORIG_FFMPEG_PATH` 优先于 app_setting `ffmpeg.path`；空 = 走解析链）。
    manual_path: Option<String>,
    /// `ffmpeg.hwaccel`：`off` / `auto`（默认）/ 显式后端名。
    hwaccel: String,
    /// `ffmpeg.hwaccel_device`（多显卡显式指定；空 = 用探测推荐）。
    hwaccel_device: Option<String>,
    /// `ffmpeg.hwencode` 显式开关（`1` 开 / `0` 关）。
    ///
    /// 与 `hwencode_auto` 共同表达三态：显式开、显式关、**未设置自动**
    /// （2026-11-06 P0：默认软编让代理烤制按分钟计，硬编可用却全程没被尝试）。
    hwencode: bool,
    /// `ffmpeg.hwencode` 未设置 ⇒ 自动：只要本机有**实测跑得通**的 H.264 硬编就用。
    ///
    /// 默认值的语义变更不是"多给一个开关"，而是把「能快却慢」这件事修掉：
    /// 用户从不需要知道硬件编码器叫什么，他要的是点开就播。
    hwencode_auto: bool,
    /// 代理缓存磁盘预算（env `ORIG_TG_PROXY_MAX_BYTES` > app_setting > 默认 2 GiB）。
    proxy_max_bytes: u64,
}

/// yt-dlp 组件设置（§3.4.3；本轮只做登记 + 探测 + 配置，**未接入下载流程**）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct YtdlpRuntimeSettings {
    /// `ytdlp.enabled`（默认 **false**：当前没有任何调用点，默认开就是假开关）。
    enabled: bool,
    /// `ytdlp.path`（手动覆盖；空 = 走三档解析链）。
    path: Option<String>,
}

fn setting_trimmed(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 逐键读设置（S-F1 链：env > app_setting > 默认）。
pub async fn read_ffmpeg_settings(store: &crate::store::Store) -> FfmpegRuntimeSettings {
    let enabled_raw = store.get_setting("ffmpeg.enabled").await.ok().flatten();
    let enabled = match enabled_raw.as_deref().map(str::trim) {
        Some("0") | Some("false") | Some("off") => false,
        Some("1") | Some("true") | Some("on") => true,
        _ => true, // 缺键 / 空 / 解析失败 = 默认开（EL-P6：硬解默认开启）
    };
    let manual_path = match std::env::var("ORIG_FFMPEG_PATH") {
        Ok(v) if !v.trim().is_empty() => Some(v.trim().to_string()),
        _ => setting_trimmed(store.get_setting("ffmpeg.path").await.ok().flatten()),
    };
    let hwaccel = match std::env::var("ORIG_TG_HWACCEL") {
        Ok(v) if !v.trim().is_empty() => Some(v.trim().to_string()),
        _ => setting_trimmed(store.get_setting("ffmpeg.hwaccel").await.ok().flatten()),
    }
    .unwrap_or_else(|| "auto".to_string());
    let hwaccel_device = setting_trimmed(
        store.get_setting("ffmpeg.hwaccel_device").await.ok().flatten(),
    );
    let hwencode_raw = store.get_setting("ffmpeg.hwencode").await.ok().flatten();
    // 三态：`1`/`true`/`on` 显式开；`0`/`false`/`off` 显式关；
    // 缺键 / 空 / `auto` ⇒ **自动**（本机有实测可用的 H.264 硬编就用）。
    let (hwencode, hwencode_auto) = match hwencode_raw.as_deref().map(str::trim) {
        Some("1") | Some("true") | Some("on") => (true, false),
        Some("0") | Some("false") | Some("off") => (false, false),
        _ => (false, true),
    };
    let proxy_max_bytes = match std::env::var("ORIG_TG_PROXY_MAX_BYTES") {
        Ok(v) => v.trim().parse::<u64>().ok(),
        _ => None,
    };
    let proxy_max_bytes = match proxy_max_bytes {
        Some(v) => Some(v),
        None => store
            .get_setting("ffmpeg.proxy_max_bytes")
            .await
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u64>().ok()),
    }
    // BUG-819：默认 2 GiB → 20 GiB。单集代理 100-400 MiB，一部剧的工作集轻松
    // 超过 2 GiB ⇒ 预算内必然互相挤压、逐出刚烤好的又重烤（生产日志实锤 82%
    // spawn 浪费）。20 GiB ≈ 50-100 集，典型剧全集可驻留；仍可 env/app_setting 覆盖。
    .unwrap_or(20 * 1024 * 1024 * 1024);
    FfmpegRuntimeSettings {
        enabled,
        manual_path,
        hwaccel,
        hwaccel_device,
        hwencode,
        hwencode_auto,
        proxy_max_bytes,
    }
}

pub async fn read_ytdlp_settings(store: &crate::store::Store) -> YtdlpRuntimeSettings {
    let enabled_raw = store.get_setting("ytdlp.enabled").await.ok().flatten();
    let enabled = matches!(
        enabled_raw.as_deref().map(str::trim),
        Some("1") | Some("true") | Some("on")
    );
    let path = setting_trimmed(store.get_setting("ytdlp.path").await.ok().flatten());
    YtdlpRuntimeSettings { enabled, path }
}

/// ffmpeg 带来源解析结果（§3.4.1 四态，`manual_fallback` **必须可见**）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct ResolvedToolInfo {
    path: String,
    /// manual / managed / system（§3.4.1）。
    source: &'static str,
    /// **手动路径无效已回退** —— 静默回退 = 「配了没生效」高发形态，禁止。
    manual_fallback: bool,
}

/// 格式转换插件（BUG-754）用的 ffmpeg 解析：**与播放共用同一条解析链**，
/// 不另写第二份（否则「设置里改的路径播放生效、转码不生效」这类分裂必定发生）。
///
/// 与播放侧的差别只有一处语义：这里返回 `Result`，因为插件必须**告知为什么不能用**
/// —— 「组件被停用」和「可执行文件找不到」是两种不同的处置，合成一句就是误导。
pub(crate) async fn resolve_ffmpeg_executable(
    st: &AppState,
) -> Result<std::path::PathBuf, String> {
    let ff = read_ffmpeg_settings(&st.store).await;
    if !ff.enabled {
        return Err("ffmpeg 组件已停用（设置 → 插件 → ffmpeg 打开）".to_string());
    }
    let tool = resolve_ffmpeg_tool_from(ff.manual_path.as_deref(), &st.store.data_dir())
        .ok_or_else(|| {
            "ffmpeg 未找到（装到 %LOCALAPPDATA%\\OrigHub\\bin 或在设置里指定路径）".to_string()
        })?;
    Ok(std::path::PathBuf::from(tool.path))
}

fn resolve_ffmpeg_tool_from(
    manual: Option<&str>,
    tg_data_dir: &std::path::Path,
) -> Option<ResolvedToolInfo> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(std::path::Path::to_path_buf));
    let app_bin = app_bin_dir(
        std::env::var("LOCALAPPDATA").ok().as_deref(),
        std::env::var("USERPROFILE").ok().as_deref(),
    );
    let path_var = std::env::var("PATH").ok();
    if let Some(m) = manual.map(str::trim).filter(|m| !m.is_empty()) {
        let p = orig_core::paths::expand_tilde(m);
        if p.is_file() {
            return Some(ResolvedToolInfo {
                path: p.to_string_lossy().into_owned(),
                source: "manual",
                manual_fallback: false,
            });
        }
        // manual_fallback：手动路径无效 ⇒ 继续链，但**标记必须带回**（UI 显式警示）。
        return resolve_tool_from_with_source(
            FFMPEG_EXE,
            None,
            exe_dir.as_deref(),
            tg_data_dir,
            app_bin.as_deref(),
            path_var.as_deref(),
        )
        .map(|(path, source)| ResolvedToolInfo {
            path: path.to_string_lossy().into_owned(),
            source: source.as_str(),
            manual_fallback: true,
        });
    }
    resolve_tool_from_with_source(
        FFMPEG_EXE,
        None,
        exe_dir.as_deref(),
        tg_data_dir,
        app_bin.as_deref(),
        path_var.as_deref(),
    )
    .map(|(path, source)| ResolvedToolInfo {
        path: path.to_string_lossy().into_owned(),
        source: source.as_str(),
        manual_fallback: false,
    })
}

/// /api/tools 的能力快照（设置 + 探测 + **实际生效**配置一体，S-F2）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct FfmpegToolsSnapshot {
    /// 探测是否成功（失败 ⇒ 软解 + `probe_errors` 说明）。
    probe_ok: bool,
    probe_errors: Vec<String>,
    /// 可用硬解后端（UI 下拉由此生成——探测不到的后端不出现，§6.2 自决）。
    hwaccels: Vec<String>,
    /// 探测到的 H.264 硬件编码器（`hwencode` 开关的生效前提）。
    hw_encoders: Vec<String>,
    /// ffmpeg `-encoders` 实际支持的**全部视频编码器**（转码白名单与之一取交集，
    /// 才能避免出现「界面列出但本地 ffmpeg 没有」导致运行时才报错的编码器）。
    encoders: Vec<String>,
    /// **实际生效**配置的一行摘要（与 ffmpeg 命令行一致，EL-P5）。
    effective: String,
    active_hwaccel: Option<String>,
    active_device: Option<String>,
    active_hw_encoder: Option<String>,
}

/// BUG-866：ffmpeg 能力探测的 single-flight。
///
/// 重启后首批并发请求（界面同时拉 `/api/tools` 与播放页解析配置）会**各跑一遍**
/// `ffmpeg -hwaccels` + `-encoders` + `nvidia-smi`/WMI —— 每次 3–8s，实测客户端
/// 在并发窗口内直接拿到 HTTP 000。这里把**同时在飞的探测**合并为一次：后来者
/// 等同一个 watch 通道，不重复 spawn。
///
/// 刻意**不做跨请求缓存**：`/api/tools` 的语义是「此刻如实」（装好组件/换驱动
/// 必须立刻可见）。合并的只是并发，不是时间。
///
/// 探测方若异常退出（panic/取消）没写结果 ⇒ 等待者退回自己跑一次，不会挂死。
async fn probe_shared(ffmpeg: &std::path::Path) -> (ProbeOutcome, GpuProbe) {
    type Payload = (ProbeOutcome, GpuProbe);
    type Slots =
        tokio::sync::Mutex<std::collections::HashMap<std::path::PathBuf, tokio::sync::watch::Receiver<Option<Payload>>>>;
    static INFLIGHT: std::sync::OnceLock<Slots> = std::sync::OnceLock::new();
    let slots = INFLIGHT.get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()));

    // 已有在飞探测 ⇒ 订阅它的结果，绝不重复 spawn。
    let waiter = {
        let guard = slots.lock().await;
        guard.get(ffmpeg).map(|rx| rx.clone())
    };
    if let Some(mut rx) = waiter {
        loop {
            if let Some(v) = rx.borrow().clone() {
                return v;
            }
            if rx.changed().await.is_err() {
                break; // 探测方没了结果也没写 ⇒ 自己补一次
            }
        }
        return (probe_ffmpeg(ffmpeg).await, probe_gpus().await);
    }

    let (tx, rx) = tokio::sync::watch::channel(None);
    slots.lock().await.insert(ffmpeg.to_path_buf(), rx);
    let out = probe_ffmpeg(ffmpeg).await;
    // gpus 只在 probe 成功时才有意义（失败时 recommend 已退化到软解，不必多花 1 次 WMI）。
    let gpus = if out.ok() { probe_gpus().await } else { GpuProbe::default() };
    let _ = tx.send(Some((out.clone(), gpus.clone())));
    slots.lock().await.remove(ffmpeg);
    (out, gpus)
}
pub async fn build_ffmpeg_config(
    ffmpeg: &std::path::Path,
    s: &FfmpegRuntimeSettings,
) -> (FfmpegConfig, FfmpegToolsSnapshot) {
    if !s.enabled {
        let cfg = FfmpegConfig::software();
        let snap = FfmpegToolsSnapshot {
            probe_ok: false,
            probe_errors: vec!["ffmpeg 组件已停用（ffmpeg.enabled=false）".to_string()],
            hwaccels: vec![],
            hw_encoders: vec![],
            encoders: vec![],
            effective: describe(&cfg),
            active_hwaccel: None,
            active_device: None,
            active_hw_encoder: None,
        };
        return (cfg, snap);
    }
    // BUG-866：并发首批请求共用一次探测（single-flight），不再各 spawn 一套。
    let (probe, gpus) = probe_shared(ffmpeg).await;
    let (mut cfg, probe_ok, mut probe_errors, hwaccels, hw_encoders, all_encoders) = if probe.ok() {
        let caps = crate::ffmpeg_caps::caps_from_probe(&probe, &gpus);
        let encoders: Vec<String> = caps
            .encoders
            .iter()
            .filter(|e| {
                matches!(
                    e.as_str(),
                    "h264_nvenc" | "h264_qsv" | "h264_amf" | "h264_mf"
                )
            })
            .cloned()
            .collect();
        (
            crate::ffmpeg_caps::recommend(&caps),
            true,
            vec![],
            caps.hwaccels,
            encoders,
            caps.encoders.clone(),
        )
    } else {
        tracing::warn!(
            target: "orig_tg::transcode",
            "ffmpeg caps probe failed ({:?}); falling back to software decode",
            probe.errors
        );
        (
            FfmpegConfig::software(),
            false,
            probe.errors.clone(),
            vec![],
            vec![],
            vec![],
        )
    };
    if probe_ok {
        // 显式后端（S-F1）：探测不到的后端**不生效** ⇒ 软解 + warn（describe 如实反映）。
        if s.hwaccel != "auto" {
            match crate::ffmpeg_caps::HwAccel::from_name(&s.hwaccel) {
                Some(h) if hwaccels.iter().any(|a| a == h.as_str()) => {
                    cfg.hwaccel = Some(h);
                    cfg.device = s.hwaccel_device.clone();
                }
                _ => {
                    tracing::warn!(
                        target: "orig_tg::transcode",
                        "ffmpeg.hwaccel={:?} 未在探测结果中（可用 {:?}）；回退软解",
                        s.hwaccel,
                        hwaccels
                    );
                    cfg = FfmpegConfig::software();
                }
            }
        }
        // 硬编（S-F1）：默认关；开了但没探测到编码器 ⇒ 保持软编（绝不硬塞不存在的编码器）。
        // BUG-714：**探测到 ≠ 能用** —— 选中后必须真跑一帧，跑不起来就回退 libx264
        // 并把原因记进 `probe_errors`（`/api/tools` 直出），不许让「编码器打不开」
        // 变成「所有视频都放不了」。
        if s.hwencode || s.hwencode_auto {
            // BUG-714：**逐个真跑一帧**，第一个跑通的生效。
            //
            // 旧实现只挑「探测到的第一个」就下判决：本机 `h264_nvenc` 出现在
            // `-encoders` 里但驱动只到 NVENC 12.2（要 13.1）⇒ 第一次实测失败即
            // 回退 libx264，而同一台机器的 `h264_qsv` 实测可用却**从未被尝试**。
            // 结果：全程软编，一集 300 s / 200 MB 的代理要烤 2–3 分钟
            // （用户侧「待转码 >1 分钟」）。候选遍历把这台机器应有的硬编拿回来。
            let candidates: Vec<&str> = ["h264_nvenc", "h264_qsv", "h264_amf", "h264_mf"]
                .into_iter()
                .filter(|e| hw_encoders.iter().any(|p| p == e))
                .collect();
            if candidates.is_empty() {
                tracing::warn!(
                    target: "orig_tg::transcode",
                    "ffmpeg.hwencode={} 但未探测到 H.264 硬件编码器；保持 libx264",
                    if s.hwencode { "on" } else { "auto" }
                );
            }
            for enc in candidates {
                match hw_encoder_works(ffmpeg, enc).await {
                    Ok(()) => {
                        cfg.hw_encode = true;
                        cfg.hw_encoder = Some(enc.to_string());
                        break;
                    }
                    Err(reason) => {
                        tracing::warn!(
                            target: "orig_tg::transcode",
                            "ffmpeg.hwencode={} 但 {enc} 实测不可用（{reason}）⇒ 试下一个候选",
                            if s.hwencode { "on" } else { "auto" }
                        );
                        probe_errors.push(format!("{enc} 实测不可用（{reason}）⇒ 已跳过"));
                    }
                }
            }
        }
        // BUG-864：解/编必须**同厂商栈**。上面两个分支各自独立求值、互不校验，于是
        // 本机拼出「cuda 解 + qsv 编」：帧在 CUDA 设备上，QSV 拿不到该 surface，
        // 只能反复 GPU→CPU 下载再上传。实测同一源：跨栈首字节 4266 ms / 8 s 产出 34 KB，
        // 而软解软编 203 ms / 4.58 MB —— 不是「慢一点」，是「几乎不出货」。
        // 跨栈时整体回落软件栈，并把原因直出到 `/api/tools`。
        if let Some(reason) = cfg.reconcile_vendor_stack() {
            tracing::warn!(target: "orig_tg::transcode", "{reason}");
            // 放在**最前**：`describe_with_errors` 只取首条原因，而这条是最终裁决
            // （前面那些是逐候选的尝试记录）。否则界面上读成「本机未探测到可用硬解后端」，
            // 把「探测到了但被判定跨栈不可用」说成「没有」，又是一次「取不到 ≠ 没有」。
            probe_errors.insert(0, reason);
        }
    }
    // 带原因：软解时 `describe` 只有一句「本机未探测到可用硬解后端」，会把
    // 「探测到了但被判跨栈不可用」（BUG-864）说成「没有」。首条原因现为最终裁决。
    // 先算好再 move（`probe_errors` 接下来要整体交给结构体）。
    let effective = describe_with_errors(&cfg, &probe_errors);
    let snapshot = FfmpegToolsSnapshot {
        probe_ok,
        probe_errors,
        hwaccels,
        hw_encoders,
        encoders: all_encoders,
        effective,
        active_hwaccel: cfg.hwaccel.as_ref().map(|h| h.as_str().to_string()),
        active_device: cfg.device.clone(),
        active_hw_encoder: cfg.hw_encoder.clone(),
    };
    (cfg, snapshot)
}

/// BUG-714：**「列在 `-encoders` 里」≠「这台机器能用」**。
///
/// 实测（2026-11-02，本机）：`h264_nvenc` 出现在 `ffmpeg -encoders` 输出里，
/// 但驱动只到 NVENC API 12.2 而该 ffmpeg 要求 13.1 ⇒ **每一次**转码都在开编码器时失败：
///
/// ```text
/// [h264_nvenc] Driver does not support the required nvenc API version. Required: 13.1 Found: 12.2
/// [out#0/mp4] Nothing was written into output file, because at least one of its streams received no packets.
/// ```
///
/// 结果：`/stream` 返回 200 却**一个字节都没有**，播放器等 12 秒零帧后报「浏览器无法解码」——
/// 把**服务端编码器选择错误**说成**浏览器解码能力不足**（用户 2026-11-02 报的正是这句假话）。
///
/// 判据只能是**真跑一帧**：合成 0.2 秒画面编码 1 帧到 `-f null`，进程退出码为 0 才算可用。
pub async fn hw_encoder_works(ffmpeg: &std::path::Path, enc: &str) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=128x72:d=0.2",
        "-frames:v",
        "1",
        "-c:v",
        enc,
        "-f",
        "null",
        "-",
    ]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.output().await {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => {
            let raw = String::from_utf8_lossy(&out.stderr);
            let msg = raw
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .take(2)
                .collect::<Vec<_>>()
                .join(" | ");
            Err(if msg.is_empty() {
                format!("exit {}", out.status)
            } else {
                msg
            })
        }
        Err(e) => Err(format!("spawn failed: {e}")),
    }
}

/// BUG-757：批量转码解码侧输入参数（`-hwaccel …`，落在 `-i` 之前）。
///
/// 作业覆写 `off` ⇒ 空（纯软解）；`inherit` ⇒ 与播放泵同一真源：设置页
/// `ffmpeg.hwaccel` 的生效配置（停用 / `off` / 解析不到 ffmpeg 同样落空 ——
/// 设置语义优先，绝不硬塞探测不到的后端）。
pub(crate) async fn transcode_hwaccel_input_args(
    st: &AppState,
    hw_decode: &str,
) -> Vec<String> {
    if hw_decode == crate::transcode::HW_DECODE_OFF {
        return Vec::new();
    }
    let s = read_ffmpeg_settings(&st.store).await;
    if !s.enabled || s.hwaccel == "off" {
        return Vec::new();
    }
    match resolve_ffmpeg_executable(st).await {
        Ok(ffmpeg) => ffmpeg_config(&ffmpeg, &s).await.input_args(),
        Err(_) => Vec::new(),
    }
}

/// 解析当前 ffmpeg 的能力配置（epoch 缓存 + 软件兜底）。
pub async fn ffmpeg_config(ffmpeg: &std::path::Path, s: &FfmpegRuntimeSettings) -> FfmpegConfig {
    if !s.enabled || s.hwaccel == "off" {
        // off / 停用：软解是**设置语义**，直接返回（与缓存无关，命令行恒等现状）。
        return FfmpegConfig::software();
    }
    let e = FFMPEG_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
    {
        let guard = FFMPEG_SNAPSHOT.read().await;
        if let Some((ce, cfg, _)) = guard.as_ref() {
            if *ce == e {
                // BUG-866：命中缓存 ⇒ 播放路径不付探测时间。这条日志是「首帧是否
                // 还被探测拖慢」的唯一直接判据（冷起 4505ms 时它是缺失的）。
                tracing::debug!(target: "orig_tg::transcode", "ffmpeg config cache hit (epoch {e})");
                return cfg.clone();
            }
        }
    }
    let (cfg, snap) = build_ffmpeg_config(ffmpeg, s).await;
    tracing::info!(target: "orig_tg::transcode", "ffmpeg config resolved: {}", snap.effective);
    // BUG-866：**探测失败不写缓存**。启动预热与 daemon 启动负载（monitor/hash backfill）
    // 重叠时，`ffmpeg -encoders`（数万行输出，PROBE_TIMEOUT=5s）会超时 ⇒ 实测
    // `warm-up finished in 5232ms` 且结论变成「本机未探测到可用硬解后端」。若把这次
    // 失败写进 epoch 缓存，整个进程生命周期都在用假结论（直到 epoch 变化）。
    // 失败不缓存 ⇒ 下一个请求重探；成功（含「确实没有硬解」的空 hwaccels）照常缓存。
    if snap.probe_ok {
        *FFMPEG_SNAPSHOT.write().await = Some((e, cfg.clone(), snap));
    } else {
        tracing::warn!(
            target: "orig_tg::transcode",
            "ffmpeg probe failed this round; not caching (next request will retry): {:?}",
            snap.probe_errors
        );
    }
    cfg
}

/// BUG-866：**启动即预热** ffmpeg 能力探测。
///
/// 实测（item 2182，冷条目）：首帧 4505ms，其中 4.5s 全部来自一次同步探测
/// （`-hwaccels` + `-encoders` + `nvidia-smi` + WMI）。探测发生在**用户点播放那一
/// 刻**，就是「首次进入卡」的直接成因 —— 与转码本身无关。
///
/// 这里在服务起来后立刻跑一次（后台、失败无害），把 `FFMPEG_SNAPSHOT` 的 epoch
/// 缓存填上；预热未完成时，首个播放请求会挂同一个 single-flight（`probe_shared`），
/// 不会重复 spawn。**不落盘**：进程重启时 ffmpeg/驱动可能已变，落盘缓存需要额外的
/// 失效判据，预热已足够消除可观延迟。
pub async fn warm_ffmpeg_config(st: &AppState) {
    let ff = read_ffmpeg_settings(&st.store).await;
    if !ff.enabled {
        tracing::info!(target: "orig_tg::transcode", "ffmpeg probe warm-up skipped: ffmpeg disabled");
        return;
    }
    let Some(tool) = resolve_ffmpeg_tool_from(ff.manual_path.as_deref(), &st.store.data_dir())
    else {
        tracing::warn!(target: "orig_tg::transcode", "ffmpeg probe warm-up skipped: ffmpeg binary not resolved");
        return;
    };
    let path = std::path::PathBuf::from(&tool.path);
    let started = std::time::Instant::now();
    // 直接走 `build_ffmpeg_config` 拿完整快照：预热是唯一能确认「探测到底看到了
    // 什么」的时机（播放路径只看到最终 cfg）。`probe_ok=false` 表示命令失败/超时，
    // 与「命令成功但确实没有硬解」是两件事，必须分开记录。
    let (cfg, snap) = build_ffmpeg_config(&path, &ff).await;
    tracing::info!(
        target: "orig_tg::transcode",
        "ffmpeg probe warm-up finished in {}ms path={} probe_ok={} hwaccels={:?} errors={:?} effective={}",
        started.elapsed().as_millis(),
        path.display(),
        snap.probe_ok,
        snap.hwaccels,
        snap.probe_errors,
        snap.effective
    );
    if snap.probe_ok {
        let e = FFMPEG_EPOCH.load(std::sync::atomic::Ordering::Relaxed);
        *FFMPEG_SNAPSHOT.write().await = Some((e, cfg, snap));
    }
}

/// `GET /api/media/items/:id/stream[?speed=S]` — H.264 compatibility/FRC stream (BUG-208/223).
///
/// 背景：库内重量级条目（>8Mbps 共 9 条）实测整类 HEVC，Chromium 只认硬件 HEVC
/// 而本机没有 → 0 帧解码 + `preload=auto` 的 abort-and-re-request 风暴
/// （BUG-207 仪表化证据：20s 97–137 请求、GB 级无效 IO）。本地播放器能播是因为
/// 自带软件解码；**任何投递算法都变不出解码能力**，唯一结构性出路是转成
/// 浏览器必解的 H.264（兼容性碾压：全平台硬解）。
///
/// 行为：
///   0. **探针**（`?probe=1`，BUG-226）→ 只答 `{"ready":bool,"duration":s}`，
///      不占坑、不起 ffmpeg——前端换档前据此决定直连代理还是带 `t` 锚点。
///   1. **代理命中**（`<id>-<档位指纹>.mp4` 或 `<id>-speed-<百分之一倍速>-<档位指纹>.mp4`
///      已存在）→ 直接
///      `serve_local_file`（Range / ETag / MIME / 背压一处定义，不重造）；FRC 响应头标记 `decimate=S`。
///   2. **同一变体转码在途** → 挂在 watch 上等完成再服务代理（单飞），不同速度有独立缓存/任务键。
///   3. **冷启动** → spawn ffmpeg 实时转 **fMP4**（`frag_keyframe+empty_moov`，
///      浏览器无需等整片转完即可开播），stdout 一边泵给响应、一边 tee 落 `.part`，
///      成功后原子改名成正式代理；客户端断开 → 杀 ffmpeg + 清 `.part`。
///      头 `x-orig-stream: live`。
///   4. **锚点起转**（`?t=<源内容秒>`，BUG-226）→ `-ss t` 从指定位置起转的
///      **live-only** 流：字节与正式代理（从 0:00 起）不同源，不落盘、不改名、
///      不进单飞表；冷缓存下深位换档/续播用它免去「转码从 0 追上来」的等待。
///
/// 失败语义：ffmpeg 不存在 → 501；转码中途失败 → 流提前终止（浏览器走 onError
/// → 致命遮罩），`.part` 清除不留垃圾。代理目录在 TG 数据目录下（**不进库**：
/// 派生缓存混进唯一内容仓会破坏「1 份存档」的计数语义）。
pub async fn media_item_stream(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let speed_hundredths = parse_stream_speed(query.get("speed").map(String::as_str))?;
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    // BUG-844：播放事实由真实取流请求打点（不是前端自报）⇒ 播放中预留 1 槽。
    // 探针与显式 bake 都不是播放，绝不能把「看了一眼状态」当成「正在放」。
    let is_probe = query.get("probe").map(String::as_str) == Some("1");
    let is_bake = query.get("bake").map(String::as_str) == Some("1");
    if !is_probe && !is_bake {
        mark_playback(id);
    }
    // 与 /raw 相同的路径闸门（cache::resolve_managed_path：绝对原样 / 相对 join
    // 库根，且**必须落在下载路径之内**，BUG-323）。
    let src = match item.file_path.clone() {
        Some(p) => {
            let lib_root = st.store.library_root().await;
            let download_root = st.store.download_root().await;
            crate::cache::resolve_managed_path(&download_root, &lib_root, &p).ok_or_else(|| {
                ApiError::new(
                    StatusCode::FORBIDDEN,
                    "media file path is outside the managed download root (BUG-323)",
                )
            })?
        }
        None => return Err(ApiError::new(StatusCode::NOT_FOUND, "item has no local file")),
    };
    if tokio::fs::metadata(&src).await.is_err() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "source file missing"));
    }
    // BUG-323：代理目录 = `<下载路径>/.orighub/proxies`（派生，随下载路径走），
    // 首次使用时就地创建（旧位置曾由启动流程预建，搬迁后不再有那一步）。
    let proxy_dir = st.store.proxy_dir().await;
    if let Err(e) = tokio::fs::create_dir_all(&proxy_dir).await {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("create proxy dir {}: {e}", proxy_dir.display()),
        ));
    }
    // BUG-590：键挂**内容身份** —— 同 hash 多源共享产物与单飞（谁转过谁都秒开）。
    let content_key = proxy_content_key(item.content_hash.as_deref(), id);
    let key = TranscodeKey { item_id: id, content_key: content_key.clone(), speed_hundredths };
    // BUG-291：变体名带编码档位指纹，档位变更 ⇒ 旧代理不再可能被命中。
    let variant = proxy_variant(&content_key, speed_hundredths);
    let final_p = proxy_dir.join(&variant);
    let part_p = proxy_dir.join(format!("{variant}.part"));
    let stream_duration = transformed_duration(item.duration, speed_hundredths);

    // 0) 探针（BUG-226）：只回答「该变体的代理是否已就绪 + 源内容时长」，
    //    **绝不**占单飞坑、**绝不** spawn ffmpeg——否则一次探测就会把「冷缓存的
    //    正式代理转码」从天而降地启动。前端换档前用它决定：代理就绪 → 直接换
    //    src（Range 可拖）；冷缓存 → 带 `t` 从当前内容位置起转，免去转码从 0:00
    //    追上来的分钟级等待。
    if is_probe {
        let ready = tokio::fs::metadata(&final_p).await.is_ok();
        // 流模式：代理已落盘 = proxy（静态投递，平滑）；`.part` 在增长 = part（正在生成）；
        // 两者皆无 = none（播放将走实时冷转码，可能卡顿——debug 叠层据此告警）。
        let mode = if ready {
            "proxy"
        } else if tokio::fs::metadata(&part_p).await.is_ok() {
            "part"
        } else {
            "none"
        };
        // BUG-637：连同「上次转码失败过吗」一起答 —— 详情页据此把那一条标红
        // 并给「重建缓存」入口，而不是让用户反复点一个必然失败的播放键。
        // BUG-653：再带上「第几次失败 / 下次自动重试什么时候」——
        // 只在界面写「转码失败」等于告诉用户「这条死了」，而它其实在自愈队列里。
        let failure = read_failure_record(&proxy_dir, &content_key).await;
        return Ok(Json(json!({
            "ready": ready,
            "duration": item.duration,
            "mode": mode,
            "failed": failure.is_some(),
            "error": failure.as_ref().map(|f| f.reason.clone()),
            "attempts": failure.as_ref().map(|f| f.attempts).unwrap_or(0),
            "retryAt": failure.as_ref().map(|f| f.next_at).unwrap_or(0),
            // BUG-710：自动重试用尽（终态）⇒ 界面显示「已停止自动重试」+ 手动入口，
            // 不再显示一个永远在滚的「N 分钟后自动重试」。
            "exhausted": failure.as_ref().map(|f| f.exhausted).unwrap_or(false),
            // BUG-844：预烤是否被预算闸 / 工具缺失拒绝，界面必须能直接读到，
            // 不能把「没烤」画成「正在生成缓存」。
            "bakeStatus": last_bake_status(id),
            "bakePriority": bake_priority(id),
            // BUG-838：下发真实文件路径（不编造）：正在读取的代理/缓存文件 + 源字节路径。
            // mode=proxy → 成品代理；mode=part → 在途 .part；none → null（前端如实显示无）。
            "sourcePath": src.display().to_string(),
            "proxyPath": if ready {
                serde_json::Value::String(final_p.display().to_string())
            } else if mode == "part" {
                serde_json::Value::String(part_p.display().to_string())
            } else {
                serde_json::Value::Null
            },
        }))
        .into_response());
    }

    // 0.5) 后台预烤（BUG-580）：代理已就绪直接返回 ready；否则触发一次 persist 转码
    // （落盘、不向本连接推流），立即返回 202。与播放**共用单飞表**：播放若在烤制中
    // 点开始，会 Role::Wait 直到落盘后取静态代理，不再经历实时冷转码卡顿。
    //
    // BUG-653：实现搬进 `start_compat_bake` —— 自愈循环必须与这里**同一份**代码，
    // 否则「手动能烤、自动烤不出来」这种漂移迟早发生。
    if is_bake {
        // ★ 2026-11-10 预烤链路下线（BUG-866 第二轮 A 案，用户裁定）：
        // 「直投是默认，ffmpeg 是兜底」——新集首播直接放源文件，不等任何 ffmpeg 产物，
        // 也不为「以后可能要看」而提前占盘。按需转码只在源**解不动**时发生（下面的
        // live 冷流分支），预烤这条「提前烤」的路整体撤除。
        //
        // 这里给显式 410 而不是静默忽略：旧前端 / 外部脚本若还在调，必须立刻看到
        // 「这条路没了」，而不是收到一个像成功一样的 `{"status":"baking"}`。
        return Err(ApiError::new(
            StatusCode::GONE,
            "bake is retired: playback direct-plays the source; ffmpeg runs only when the source cannot be decoded",
        ));
    }

    let start_secs = parse_stream_start(&query, item.duration)?;

    // 1) 代理命中：完整文件走既有投递契约。
    if tokio::fs::metadata(&final_p).await.is_ok() {
        // 命中即「最近使用」：刷新 mtime，使 LRU 预算（enforce_proxy_budget）
        // 优先淘汰久未播放的代理，而非正在看 / 刚看过的。
        let _ = std::fs::OpenOptions::new()
            .write(true)
            .open(&final_p)
            .and_then(|f| f.set_modified(std::time::SystemTime::now()));
        let mut res = serve_local_file(
            final_p.to_string_lossy().as_ref(),
            Some("video"),
            stream_duration,
            &headers,
            None,
        )
        .await?;
        res.headers_mut()
            .insert("x-orig-stream", stream_mode_header(speed_hundredths, "proxy"));
        return Ok(res);
    }

    // ★ BUG-1044 A（2026-11-17 用户拍板）：播放会话内 ffmpeg 恒 0。
    // 完整代理与已落盘的 `.part` 是「用户已显式生成过可播放副本」的产物，仍可直投；
    // 没有任何产物时不再 spawn live ffmpeg，也不再为深位 / 倍速 / 雪碧图派生新转码。
    // 用户要播放这类条目，必须显式点「生成可播放副本」走 transcode jobs；产物落盘后回放 0 ffmpeg。
    if let Ok(meta) = tokio::fs::metadata(&part_p).await {
        if meta.len() > 0 {
            tracing::info!(target: "orig_tg::transcode", "item {id}: serving existing .part (BUG-1044 playback zero-ffmpeg)");
            let mut res = serve_local_file(
                part_p.to_string_lossy().as_ref(),
                Some("video"),
                None,
                &headers,
                None,
            )
            .await?;
            res.headers_mut()
                .insert("x-orig-stream", stream_mode_header(speed_hundredths, "part"));
            return Ok(res);
        }
    }
    {
        let mut res = Response::new(axum::body::Body::from(
            "no playable copy is available; generate a playable copy explicitly before playback (BUG-1044)",
        ));
        *res.status_mut() = StatusCode::GONE;
        res.headers_mut().insert(
            "x-orig-stream",
            HeaderValue::from_static("unavailable"),
        );
        return Ok(res);
    }

    /*
     * ★ BUG-1047 A（2026-11-18）明确：以下至函数末尾为**不可达的退役代码**。
     * 上面的无条件 410（BUG-1044 A「播放期零 ffmpeg」）已把 live spawn 全部挡死：
     * ffmpeg 设置检查、TranscodeWait 四分支、`tokio::spawn(transcode_pump)` 永不会执行。
     * 判据真源已迁到 `derive_direct_playable`（BUG-1047 A），`proxies/` 目录无活写入者。
     * 保留仅为降低删除风险；**不得据本段注释恢复任何播放期转码语义**。
     */

    // ffmpeg 不存在应在占坑**之前**判定——否则 501 早退会把在途表弄脏（占坑无 pump）。
    // BUG-278：探测落点必须是**真实数据目录本体**（`data_dir()`），而非派生的
    // `proxy_dir`（`<数据目录>/proxies`）——否则 `<数据目录>/bin` 这一受支持落点会
    // 退化成 `<数据目录>/proxies/bin`（恒空）。
    // BUG-579（ELT-T05）：设置链 env > app_setting > 默认。停用 ⇒ 不做兼容流，
    // 但**代理命中不受影响**（上方分支已返回，EL-P7：可直解内容仍可播放）。
    let ff_set = read_ffmpeg_settings(&st.store).await;
    if !ff_set.enabled {
        return Err(ApiError::new(
            StatusCode::NOT_IMPLEMENTED,
            "ffmpeg disabled (Settings -> Plugins -> FFmpeg); proxy-hit playback is unaffected",
        ));
    }
    let ff_tool = resolve_ffmpeg_tool_from(ff_set.manual_path.as_deref(), &st.store.data_dir())
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_IMPLEMENTED,
                "ffmpeg not available; install it (set ORIG_FFMPEG_PATH, or place ffmpeg.exe at %LocalAppData%\\OrigHub\\bin\\ffmpeg.exe) to enable compatibility streams",
            )
        })?;
    if ff_tool.manual_fallback {
        // §3.4.1：manual_fallback **必须可见**——静默回退 = 「配了没生效」高发形态。
        tracing::warn!(
            target: "orig_tg::transcode",
            "ffmpeg manual path invalid ({}); fell back to {} ({})",
            ff_set.manual_path.as_deref().unwrap_or(""),
            ff_tool.source,
            ff_tool.path
        );
    }
    let ffmpeg = PathBuf::from(&ff_tool.path);

    // 2)/3) 单飞占坑：抢到 = 冷启动；没抢到 = 在途等待。
    //
    // BUG-226：带 `t` 锚点的请求**不进单飞表**——锚点流是 live-only（不落盘、
    // 不改名、不可被后续请求命中），每次请求各起一条；若与正式代理转码共用
    // 一个键，锚点流的 finish 会把别人的占坑顶掉。
    let registered = start_secs.is_none();
    let role = if !registered {
        let (tx, _rx) = tokio::sync::watch::channel(false);
        Role::Start(tx, None)
    } else {
        acquire_transcode_role(key.clone())
    };

    // BUG-288：**先**做孤儿自愈判定。`Role::Wait` 要么直接返回响应 / 503，要么把
    // 「无 pump 认领的孤儿条目」降级为冷启动（重新占坑）⇒ 此后恒为 Start。
    //
    // BUG-851：等待态再细分——有 `.part` 就投递 `.part`；一个字节都没有（烘焙还在
    // 排队抢槽）就自己起一路 live-only 流。**绝不**把播放挂到烘焙结束上。
    let (tx, slot, live_only) = match role {
        Role::Wait(mut rx) => {
            match wait_for_transcode(&mut rx, &final_p, &part_p, PLAY_WAIT_BUDGET).await {
                TranscodeWait::Proxy => {
                    // 命中即「最近使用」：与上面的代理命中分支同一套 LRU 语义。
                    let _ = std::fs::OpenOptions::new()
                        .write(true)
                        .open(&final_p)
                        .and_then(|f| f.set_modified(std::time::SystemTime::now()));
                    let mut res = serve_local_file(
                        final_p.to_string_lossy().as_ref(),
                        Some("video"),
                        stream_duration,
                        &headers,
                        None,
                    )
                    .await?;
                    res.headers_mut()
                        .insert("x-orig-stream", stream_mode_header(speed_hundredths, "proxy"));
                    return Ok(res);
                }
                TranscodeWait::Part => {
                    // 烘焙在途，但 `.part` 已可 seek ⇒ 立刻静态投递增长中的文件。
                    // 这条分支既不起 ffmpeg，也不排烘焙的队（BUG-851）。
                    tracing::info!(
                        target: "orig_tg::transcode",
                        "item {id}: serving growing .part instead of waiting for the bake to finish"
                    );
                    let mut res = serve_local_file(
                        part_p.to_string_lossy().as_ref(),
                        Some("video"),
                        None,
                        &headers,
                        None,
                    )
                    .await?;
                    res.headers_mut()
                        .insert("x-orig-stream", stream_mode_header(speed_hundredths, "part"));
                    return Ok(res);
                }
                TranscodeWait::InFlight => {
                    // 烘焙占着单飞坑却还没产出字节（典型：后台池 2 槽都满了，它在排队）。
                    // 让它继续排队，本连接改走 live-only：不落盘、不进单飞表 ⇒
                    // 既不和烘焙抢 `.part`，也不会被后到的请求误当在途。
                    tracing::info!(
                        target: "orig_tg::transcode",
                        "item {id}: bake in flight with no bytes yet; playing a live-only stream instead of queueing behind it"
                    );
                    let (tx, _rx) = tokio::sync::watch::channel(false);
                    (tx, None, true)
                }
                TranscodeWait::Orphan => {
                    // 孤儿条目：表里有键、却没有任何 pump 会为它 `finish`
                    // （BUG-288 取证补充二「路径 A」：handler 在 insert 之后、spawn 之前被
                    // 取消）。出表 + **当场重新占坑** ⇒ 该变体立刻可恢复，且后续请求仍走
                    // Wait（单飞不破，不会各起一条 ffmpeg）。
                    tracing::warn!(
                        target: "orig_tg::transcode",
                        "item {}: orphaned transcode slot (no live pump); reclaiming and restarting",
                        id
                    );
                    let (tx, slot) = reclaim_transcode_slot(key.clone());
                    (tx, slot, false)
                }
            }
        }
        Role::Start(tx, slot) => (tx, slot, false),
    };

    {
        // B：可寻址化——若客户端带 Range 且同键转码的 `.part` 已落盘足够字节，
        // 直接从增长中的 `.part` 回 206（serve_local_file 按当前实际长度给 Content-Range），
        // 浏览器缺多少再要多少。这样 4x 暂停后再播不必等整片转完、也不必重新起直播流。
        //
        // BUG-288：这条分支只发响应、**不会** spawn pump，所以修复前它会留下一个
        // 无 pump 认领的孤儿条目（与「路径 A」同源的变体）。现在守卫 `slot` 随
        // `return` 一起 drop ⇒ 出表，不会污染单飞表。
        if registered {
            // BUG-229 复报修复：冷转码首屏也走可 seek 的 `.part` 投递，不再把直播首转的
            // `empty_moov` fMP4（moov 永不在流内、无 `Content-Length`、无 `Accept-Ranges`）
            // 直接喂浏览器——浏览器拿不到时长 / 索引 ⇒ 无法建轴 ⇒ 反复 `buffer→abort→重取`
            // （实测 116 请求 + 第 3 个 `.mov/QuickTime` 直接挂死，每个连接在单飞表上卡成
            // `Role::Wait` 直到代理就绪）。
            //
            // 现改为：`.part` 已落盘任何字节即视为可 seek 的代理预览——
            //   · 带 Range 且起点落在 `.part` 内 → 206（既有 BUG-401 回跳语义）；
            //   · 无 Range（首屏）→ 200 + 当前 `.part` 长度（`Content-Length` / `Accept-Ranges`
            //     / `ETag` 齐备），浏览器按播放进度再发 Range 取增量，不再风暴。
            // `.part` 只增不减，按快照长度回 200/206 必能足额交付（读时文件已 ≥ 快照长度）。
            // 0 字节（首转尚未落盘第一片）才退回 live 管道，此时仅一个连接、不构成风暴。
            if let Ok(meta) = tokio::fs::metadata(&part_p).await {
                let part_len = meta.len();
                if part_len > 0 {
                    let serve_from_part = match headers
                        .get(header::RANGE)
                        .and_then(|v| v.to_str().ok())
                    {
                        Some(rstr) => media_parse_range(Some(rstr), part_len)
                            .map(|(start, _, _)| start < part_len)
                            .unwrap_or(false),
                        None => true, // 首屏：直接 200
                    };
                    if serve_from_part {
                        let mut res = serve_local_file(
                            part_p.to_string_lossy().as_ref(),
                            Some("video"),
                            None,
                            &headers,
                            None,
                        )
                        .await?;
                        res.headers_mut().insert(
                            "x-orig-stream",
                            stream_mode_header(speed_hundredths, "part"),
                        );
                        return Ok(res);
                    }
                }
            }
        }
        let (resp_tx, resp_rx) =
            tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(32);
        let cfg = ffmpeg_config(&ffmpeg, &ff_set).await;
        // BUG-288：守卫的所有权**随 pump future 一起 move** ⇒ pump 被 drop / panic
        // 也必然出表（原先只有 pump 走到 `finish()` 才出表）。
        tokio::spawn(transcode_pump(
            ffmpeg,
            src,
            part_p,
            final_p,
            key,
            speed_hundredths,
            start_secs,
            slot,
            tx,
            resp_tx,
            true,
            // BUG-851：`live_only` = 这条连接只在等字节，不承担落盘责任（烘焙那边
            // 已经在写同一个 `.part`）。两个 pump 共写一个 `.part` 会互相截断+抢改名，
            // 所以持久化语义必须显式传，不能再从 `start_secs` 隐式推导。
            !live_only && start_secs.is_none(),
            cfg,
            ff_set.proxy_max_bytes,
        ));
        let body = axum::body::Body::from_stream(ReceiverStream::new(resp_rx));
        let mut res = Response::new(body);
        res.headers_mut()
            .insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
        // BUG-401：live 首转是 chunked 流式（无总长、不可断点），**不能**真正服务
        // Range。如实不声明 accept-ranges（旧实现撒谎声明，导致浏览器做出错误 seek
        // 决策：回跳时另发 Range 请求却拿不到 206，被迫重新拉整条直播流）。已完成
        // 代理与增长中 `.part` 走 serve_local_file，自带正确的 accept-ranges / ETag /
        // Cache-Control；closed range 回跳命中 `.part` 的 206 后即不再回源。
        res.headers_mut()
            .insert("x-orig-stream", stream_mode_header(speed_hundredths, "live"));
        Ok(res)
    }
}

/// 兼容流转码泵（BUG-208）：ffmpeg stdout →（响应通道 + `.part` 落盘）双写。
///
/// 成功（exit 0 且客户端未中途断开）→ `.part` 原子改名成正式代理；
/// 客户端断开 / 转码失败 → 清 `.part` 不留垃圾。出口统一：出表 + 唤醒等待者。
///
/// BUG-226：`start_secs = Some(t)` 时是**锚点 live-only 流**——`-ss t` 从指定
/// 内容位置起转，字节流与正式代理（从 0:00 起）不是同一份字节，因此**不落盘、
/// 不改名、不进单飞表**（`slot = None`，finish 不得出别人的坑），客户端
/// 断开即杀 ffmpeg。
///
/// BUG-288：`slot` 是单飞表的**出表守卫**，所有权随本 future 一起 move：
/// panic / 任务被 drop 时 `Drop` 也会出表，不再依赖「必须走到 `finish()`」。
/// BUG-290：FRC（断开后继续补完）转码的并发闸门。
///
/// 「断开后继续转码」是 BUG-230 秒开体验的一部分，不取消；但原先**没有任何上限**：
/// 用户在转码窗口内依次点几个倍速 = 同时起 N 路 ffmpeg（实测峰值 5–6 路、聚合 >10 核），
/// 把正在播的那一路也拖慢。这里给**补完型**转码加一个有界队列 —— 超限不是拒绝，
/// 而是排队（拿到许可才 spawn ffmpeg，最终仍会转完落盘）。
///
/// 前台锚点流（`start_secs` 带值、`persist = false`）**同样过闸门**（BUG-780）：此前不过闸
/// 门导致每次 seek/换速都裸 spawn 一路 ffmpeg、无上限，叠加 BUG-122 解不动源反复触发 →
/// 后台 ffmpeg 无限堆积、系统崩溃。现在所有 ffmpeg 派发共享同一上限，锚点流仍会拿到槽位
/// （只是必要时在补完型任务后排队），但绝不会突破并发上限。
///
/// 后台（预烤 / 自愈 / 雪碧图）并发上限：**可用核数 / 6，夹在 1..=3**。
/// 播放中由 `capacity_for` 再预留 1 槽 ⇒ 常态 2 路后台（BUG-844）。
///
/// BUG-780 复发（2026-11-04，用户：「播放视频时 ffmpeg 异常调用，占用爆炸系统崩溃」，
/// 截图 4 个 ffmpeg.exe 各 900MB–1GB）暴露了上一版修复的两个缺口：
///
/// 1. **上限 4 本身太大**。本机实测（1080×1920 源，`-hwaccel cuda` + libx264
///    veryfast）单路 ffmpeg = **937MB RSS / 116 线程**（见
///    `verify_shots/bug780-regress/measure.ps1`）。4 路并发 = 3.7GB + 464 线程，
///    20 逻辑核的桌面机直接被压垮 —— 「有上限」不等于「上限安全」。
/// 2. **前台与后台共用一个槽池**。用户点开一集时，后台自愈（每 tick 2 条）+
///    详情页预烤 + 播放冷转码会同时抢同一组槽位，谁先谁后完全看运气：
///    要么后台被饿死，要么播放排队黑屏。
///
/// 因此拆成两个池：后台池（本函数）与前台直播池（`live_slots`，1..=2）。
///
/// 2026-11-07：后台池从 2 提到 3。背景预烤是「下一集等待久」的唯一可调杠杆——
/// 本机无可用硬件编码器（h264_qsv 编码 `device failed -17`、nvenc 驱动 560.94<610 不可用，
/// QSV 解码做烤制又帧 0 即 `Invalid argument`），单次 HEVC→H.264 软件烤制恒在 ~2.17x
/// 实时（5 分钟集约 138s）。2 路并发下 5 集窗口要 ~7 分钟填满，用户连播/翻集节奏一快
/// 就落到冷转码 → 长等待。提到 3 路把窗口填满快 1.5 倍，下一集更早烤完。
/// 安全性：每路已受 `transcode_threads_per_job()` 6 线程上限（BUG-853）+ ~500MB RSS 约束，
/// 3 路 = 18 线程 / ~1.5GB，远轻于 BUG-780 当时「4 路 × 116 线程 / 937MB」的崩溃场景，
/// 前台 `live_slots` 独立不受影响。
fn transcode_concurrency_limit() -> usize {
    if let Some(v) = std::env::var("ORIG_TG_TRANSCODE_CONCURRENCY")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
    {
        return v.max(1);
    }
    // BUG-780 复报（2026-11-09 归零全量单测实测 20 核取到 3，断言 ≤2 失败）：
    // 上界必须钉死 2，不能随核数放宽到 3 —— 后台转码是「不抢前台画面」的资源闸门，
    // 契约见 `routes::tests::bug780_transcode_limits_are_bounded`。
    //
    // BUG-997（2026-11-14 用户实测「后台 3 个 ffmpeg 一出现就卡了」）：上界进一步收到 1。
    // 上方 2026-11-07「后台池从 2 提到 3」的注释与 clamp(1,2) 的实现本就漂移，此处一并勘误：
    // 现行真值一直 ≤2，不是 3。播放侧总量 = 后台池 + live 池（见 live_concurrency_limit），
    // 两者各 1 ⇒ 恒 ≤2，规格见 `docs/design/specs/feature-transcode-budget.md §6`。
    // 代价是下一集代理窗口填满变慢；取舍理由与 env 调回方式见该规格 §6.5。
    // 单测 `bug780_transcode_limits_are_bounded` 断言 ≤2，收到 1 仍满足。
    std::thread::available_parallelism()
        .map(|n| (n.get() / 6).clamp(1, 1))
        .unwrap_or(1)
}

/// 前台（锚点直播流）并发上限：**上限 2** —— 一路正在放，一路是用户刚 seek 出去的新流。
///
/// 为什么前台独立成池：锚点流是**用户正盯着的那一块画面**，它排队 = 黑屏转圈，
/// 这是用户绝对不接受的状态；而后台预烤晚几十秒没人能察觉。两者抢同一组槽位，
/// 必然周期性出现「后台把前台挤掉」。
///
/// 为什么还是要有上限（而不是回到「锚点流不设限」的旧实现）：每次 seek / 换速都会
/// 新起一路 ffmpeg，前端 abort 后旧进程靠 `kill_on_drop` 回收，中间必然有重叠窗口；
/// 无上限时窗口叠加 = 进程爆炸（BUG-780 首次报告的原因）。
///
/// BUG-997（2026-11-14 用户实测「后台 3 个 ffmpeg 一出现就卡了」）：从 2 收到 1。
/// 旧实现用 2 路覆盖「旧流正在退出、新流已经起来」的重叠窗口；收到 1 后该窗口需等
/// 旧流 `kill_on_drop` 回收。这是按用户判据做的显式取舍（宁可 seek 等一下，不让 3 路并存），
/// 调回用 `ORIG_TG_LIVE_CONCURRENCY=2`；取舍与验收见
/// `docs/design/specs/feature-transcode-budget.md §6.5 / §7`。
/// 播放侧总量 = 后台池 1 + 本池 1 ⇒ 恒 ≤2。
fn live_concurrency_limit() -> usize {
    if let Some(v) = std::env::var("ORIG_TG_LIVE_CONCURRENCY")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
    {
        return v.max(1);
    }
    1
}

/// 单路 ffmpeg 允许用的线程数：**可用核数 / 3，夹在 2..=6**。
///
/// 不设这个值时 libx264 默认 `threads=auto`（≈ 1.5 × 核数）并叠加滤镜线程
/// （默认 = 核数），本机实测单路 116 线程 —— 多开几路就把调度器打爆。
/// 实测同源同档（1080×1920 / veryfast / crf23）：
///
/// | 配置 | RSS | 线程 |
/// |---|---|---|
/// | 默认 | 937MB | 116 |
/// | `-threads 4 -filter_threads 1` | 451MB | 35 |
/// | `-threads 2 -filter_threads 1` | 414MB | 33 |
///
/// **下界必须是 6，不能是 4（BUG-853 实测，2026-11-07）**：
/// 上一版按「4 线程已接近并行上限收益」取 4，但那句话从未测过吞吐，只测了内存/线程数。
/// 实测同一 1080p30 源（HEVC 10.4 Mbps → H.264 veryfast/crf23，`-filter_threads 1`，
/// 每次 15 s 片段，重复两轮数值完全一致）：
///
/// | `-threads` | 实时倍率 |
/// |---|---|
/// | 4 | **1.43x** |
/// | 5 | 1.26x |
/// | 6 | **2.17x** |
/// | 8 | 2.16x |
/// | 10 | 2.53x |
///
/// 4 线程的 1.43x 意味着「待缓存条目」的首播流只比 1.0x 实时快 43%：后台自愈烘焙
/// 或第二个直播流一并起，编码立刻掉到 1.0x 以下 ⇒ 播放器缓冲永远长不起来 ⇒ 卡顿。
/// x264 在 6 线程才跨过并行模式的分界（4/5 线程是同一档、6 起跳到另一档，见上表），
/// 2.17x 才是能兜住抖动的余量。内存代价约 +11%（451MB → ~500MB），
/// 并发池（后台 ≤3 + 前台 2；播放中后台降到 2）⇒ 最坏 4–5 × 6 = 24–30 线程，
/// 仍远低于默认值的 116；预留槽由 `capacity_for` 保证播放时不会叠到 5 路。
pub(crate) fn transcode_threads_per_job() -> usize {
    if let Some(v) = std::env::var("ORIG_TG_TRANSCODE_THREADS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
    {
        return v.max(1);
    }
    std::thread::available_parallelism()
        .map(|n| (n.get() / 3).clamp(2, 6))
        .unwrap_or(2)
}

static TRANSCODE_SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();
static LIVE_SLOTS: std::sync::OnceLock<tokio::sync::Semaphore> = std::sync::OnceLock::new();

fn transcode_slots() -> &'static tokio::sync::Semaphore {
    TRANSCODE_SLOTS.get_or_init(|| tokio::sync::Semaphore::new(transcode_concurrency_limit()))
}

fn live_slots() -> &'static tokio::sync::Semaphore {
    LIVE_SLOTS.get_or_init(|| tokio::sync::Semaphore::new(live_concurrency_limit()))
}

// ─────────── 播放窗口 / 预烤优先级闸门（BUG-844） ───────────
//
// 病根（2026-11-07 实读）：「烤什么、谁先烤、留几路」这三类决策散在前端 5 个
// `bakeMediaItem()` 调用点；前端看不到槽位、`proxy_max_bytes` 预算、在途 `.part`、
// 前台播放，只能拍 `PREBAKE_WINDOW = 8` 这种参数。引擎侧只有一个 FIFO 信号量：
// 8 个窗口请求里前 3 个占槽，跳看目标落到队尾（2–3 批 ≈ 4–7 分钟）。
//
// 用户 2026-11-07 裁定：「播 1 预 2，最后一个槽预留给性能提速」+「核心逻辑放 Rust」。
// 于是引擎成为唯一真源：
//   · 前端一次声明「焦点 + 序列」，引擎按窗口算优先级、按播放态定并发度；
//   · 播放事实由 `/stream` 请求本身打点（不是前端自报），播放中预留 1 槽；
//   · 等待中的任务每轮**重新**按当前窗口算优先级 ⇒ 跳看立即插队，无需重发 bake；
//   · `?probe=1` 回带 `bakeStatus` ⇒ 「预算拒绝」与「正在烤」在界面上可分。
// 理由不是「Rust 比 JS 快」——ffmpeg 本来就是原生进程；理由是所有调度状态只在引擎里。

/// 播放打点有效期。超时即视为空闲，后台恢复全部槽位（关掉播放器不必显式通知）。
const PLAYING_TTL: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// 等待中的 bake 重算优先级的周期（兼作 `Notify` 丢唤醒的兜底）。
const BAKE_REEVAL_MS: u64 = 250;
/// 一次声明最多登记的序列长度，防止整部剧（>100 集）把等待队列撑成轮询风暴。
const PLAYBACK_SEQUENCE_MAX: usize = 32;
/// 一次声明实际起烤的窗口（焦点前一集起算）。序列可以长，但同时挂着的
/// 单飞任务 / 预算扫描不应该跟着整部剧线性增长；队列外的集在切集时由新声明补上。
const PLAYBACK_BAKE_WINDOW: usize = 8;
/// 终态拒绝：这类状态在下次声明时允许重新起烤（例如预算腾出 / ffmpeg 装好了）。
const BAKE_REFUSALS: [&str; 6] = [
    "budget", "disabled", "no_ffmpeg", "no_file", "no_item", "error",
];

#[derive(Default)]
struct PlaybackWindowState {
    focus: Option<i64>,
    sequence: Vec<i64>,
    playing_item: Option<i64>,
    last_play_at: Option<std::time::Instant>,
    generation: u64,
}

#[derive(Default)]
struct BakeQueue {
    next_seq: u64,
    waiting: Vec<(u64, i64)>,
    active: usize,
}

static PLAYBACK_WINDOW: std::sync::OnceLock<std::sync::RwLock<PlaybackWindowState>> =
    std::sync::OnceLock::new();
static BAKE_GATE: std::sync::OnceLock<(std::sync::Mutex<BakeQueue>, tokio::sync::Notify)> =
    std::sync::OnceLock::new();
static LAST_BAKE_STATUS: std::sync::OnceLock<
    std::sync::Mutex<std::collections::HashMap<i64, &'static str>>,
> = std::sync::OnceLock::new();

fn playback_window() -> &'static std::sync::RwLock<PlaybackWindowState> {
    PLAYBACK_WINDOW.get_or_init(|| std::sync::RwLock::new(PlaybackWindowState::default()))
}

fn bake_gate() -> &'static (std::sync::Mutex<BakeQueue>, tokio::sync::Notify) {
    BAKE_GATE.get_or_init(|| {
        (
            std::sync::Mutex::new(BakeQueue::default()),
            tokio::sync::Notify::new(),
        )
    })
}

fn bake_status_map(
) -> &'static std::sync::Mutex<std::collections::HashMap<i64, &'static str>> {
    LAST_BAKE_STATUS
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn record_bake_status(id: i64, status: &'static str) {
    bake_status_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, status);
}

fn last_bake_status(id: i64) -> Option<&'static str> {
    bake_status_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .copied()
}

fn playback_active(state: &PlaybackWindowState) -> bool {
    state
        .last_play_at
        .map(|t| t.elapsed() < PLAYING_TTL)
        .unwrap_or(false)
}

/// 优先级：0 = 正在播 / 焦点集；1 = 焦点前后各一集；2 = 窗口内；3 = 窗口外（自愈 / 显式补烤）。
/// **纯函数**，可被单元测试钉死；生产路径 `bake_priority` 只是把全局状态喂进来。
fn priority_for(state: &PlaybackWindowState, item: i64) -> u8 {
    if playback_active(state) && state.playing_item == Some(item) {
        return 0;
    }
    if state.focus == Some(item) {
        return 0;
    }
    if let Some(pos) = state.sequence.iter().position(|x| *x == item) {
        let focus_pos = state
            .focus
            .and_then(|f| state.sequence.iter().position(|x| *x == f))
            .unwrap_or(0);
        return if pos.abs_diff(focus_pos) <= 1 { 1 } else { 2 };
    }
    3
}

fn bake_priority(item: i64) -> u8 {
    let w = playback_window().read().unwrap_or_else(|e| e.into_inner());
    priority_for(&w, item)
}

/// 空闲用满全部槽；播放中留 1 槽给前台冷转码 / seek（用户 2026-11-07 裁定）。
/// 再与「信号量当前可用数」取小 ⇒ 前台临时占槽时后台不会超额排队。
/// 单核机器 `limit = 1` 无法再预留，下界钳到 1（宁可少一路后台，也不能让播放没槽）。
/// **纯函数**，测试可注入 limit / playing / available_permits。
fn capacity_for(limit: usize, playing: bool, available_permits: usize) -> usize {
    limit
        .saturating_sub(usize::from(playing))
        .max(1)
        .min(available_permits)
}

/// 策略层并发度（不含瞬时可用槽），供状态端点如实呈现「播放中预留了几路」。
fn declared_capacity(limit: usize, playing: bool) -> usize {
    capacity_for(limit, playing, limit)
}

fn bake_capacity() -> usize {
    let playing = {
        let w = playback_window().read().unwrap_or_else(|e| e.into_inner());
        playback_active(&w)
    };
    capacity_for(
        transcode_concurrency_limit(),
        playing,
        transcode_slots().available_permits(),
    )
}

/// 声明播放窗口：更新焦点 / 序列并唤醒等待者重算优先级，返回新代号与登记后的序列。
pub fn declare_playback_window(focus: Option<i64>, sequence: Vec<i64>) -> (u64, Vec<i64>) {
    let (generation, kept) = {
        let mut w = playback_window().write().unwrap_or_else(|e| e.into_inner());
        w.generation += 1;
        w.focus = focus;
        w.sequence = sequence.into_iter().take(PLAYBACK_SEQUENCE_MAX).collect();
        (w.generation, w.sequence.clone())
    };
    bake_admission_notify();
    (generation, kept)
}

/// 播放事实由 `/stream` 自己打点；`?probe=1` / `?bake=1` 不算播放。
pub fn mark_playback(item_id: i64) {
    {
        let mut w = playback_window().write().unwrap_or_else(|e| e.into_inner());
        w.playing_item = Some(item_id);
        w.last_play_at = Some(std::time::Instant::now());
        // 直接播放一个尚未声明过窗口的条目时，它自己就是焦点。
        if w.focus.is_none() {
            w.focus = Some(item_id);
        }
    }
    bake_admission_notify();
}

fn bake_admission_notify() {
    bake_gate().1.notify_waiters();
}

fn bake_queue_snapshot() -> (usize, Vec<(i64, u8)>) {
    let (q, _) = bake_gate();
    let g = q.lock().unwrap_or_else(|e| e.into_inner());
    let mut ranked: Vec<(u64, i64, u8)> = g
        .waiting
        .iter()
        .map(|(seq, id)| (*seq, *id, bake_priority(*id)))
        .collect();
    ranked.sort_by_key(|(seq, _, prio)| (*prio, *seq));
    (
        g.active,
        ranked
            .into_iter()
            .map(|(_, id, prio)| (id, prio))
            .collect(),
    )
}

/// 闸门守卫：`Drop` 时归还一个「后台已准入」名额并唤醒等待者。
struct BakeAdmissionGuard;

impl Drop for BakeAdmissionGuard {
    fn drop(&mut self) {
        let (q, notify) = bake_gate();
        {
            let mut g = q.lock().unwrap_or_else(|e| e.into_inner());
            g.active = g.active.saturating_sub(1);
        }
        notify.notify_waiters();
    }
}

/// 后台预烤的唯一准入点。**前台（`deliver=true`）永不调用**：
/// BUG-851 已裁定「播放绝不排队等后台烘焙」。
///
/// 每轮按当前窗口重新排序 ⇒ 用户跳到第 N 集时，已在队列里的那个任务
/// 会立刻从队尾变成队首，前端不需要重发任何 bake 请求。
async fn background_bake_admission(item_id: i64) -> BakeAdmissionGuard {
    let (q, notify) = bake_gate();
    let seq = {
        let mut g = q.lock().unwrap_or_else(|e| e.into_inner());
        g.next_seq = g.next_seq.wrapping_add(1);
        let seq = g.next_seq;
        g.waiting.push((seq, item_id));
        seq
    };
    notify.notify_waiters();
    loop {
        let admitted = {
            let mut g = q.lock().unwrap_or_else(|e| e.into_inner());
            let take = bake_capacity().saturating_sub(g.active);
            if take == 0 {
                false
            } else {
                let mut ranked: Vec<(u64, i64, u8)> = g
                    .waiting
                    .iter()
                    .map(|(s, id)| (*s, *id, bake_priority(*id)))
                    .collect();
                ranked.sort_by_key(|(s, _, p)| (*p, *s));
                let eligible: std::collections::HashSet<u64> =
                    ranked.iter().take(take).map(|(s, _, _)| *s).collect();
                if eligible.contains(&seq) {
                    g.waiting.retain(|(s, _)| *s != seq);
                    g.active += 1;
                    true
                } else {
                    false
                }
            }
        };
        if admitted {
            return BakeAdmissionGuard;
        }
        // 双重唤醒：槽位归还 / 窗口变化立即重排；250ms 兜底覆盖 Notify 丢唤醒。
        tokio::select! {
            _ = notify.notified() => {}
            _ = tokio::time::sleep(std::time::Duration::from_millis(BAKE_REEVAL_MS)) => {}
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct PlaybackWindowReq {
    #[serde(default)]
    focus: Option<i64>,
    #[serde(default)]
    items: Vec<i64>,
}

/// `GET /api/media/playback-window` —— 引擎调度态（验收 / 诊断唯一读口，只读）。
pub async fn get_playback_window() -> Response {
    let (active, queue) = bake_queue_snapshot();
    let w = playback_window().read().unwrap_or_else(|e| e.into_inner());
    let playing = playback_active(&w);
    let limit = transcode_concurrency_limit();
    Json(json!({
        "generation": w.generation,
        "focus": w.focus,
        "sequence": w.sequence,
        "playingItem": w.playing_item,
        "playing": playing,
        "limit": limit,
        "capacity": declared_capacity(limit, playing),
        "available": transcode_slots().available_permits(),
        "active": active,
        "waiting": queue.iter()
            .map(|(id, p)| json!({ "id": id, "priority": p }))
            .collect::<Vec<_>>(),
    }))
    .into_response()
}

/// `POST /api/media/playback-window` —— 前端唯一的一次声明，取代 N 处逐个 `?bake=1`。
///
/// 返回逐条 `status`：预算拒绝 / ffmpeg 不可用 / 无文件都不再被 `void` 吞掉。
/// 幂等性由 `start_compat_bake` 保证（成品早退 + 单飞表），重复声明不会重复 spawn。
pub async fn set_playback_window(
    State(st): State<Arc<AppState>>,
    Json(req): Json<PlaybackWindowReq>,
) -> Result<Response, ApiError> {
    let items: Vec<i64> = {
        let mut seen = std::collections::HashSet::new();
        req.items
            .into_iter()
            .filter(|id| *id > 0 && seen.insert(*id))
            .take(PLAYBACK_SEQUENCE_MAX)
            .collect()
    };
    if items.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "items must not be empty",
        ));
    }
    let focus = req.focus;
    let (generation, sequence) = declare_playback_window(focus, items);
    // 起烤窗口 = 焦点前一集（快速回切）+ 后继 7 集；序列本身仍完整登记，
    // 所以跳看时队列里的任务能被重新排序，而不是被丢掉。
    let focus_pos = focus
        .and_then(|f| sequence.iter().position(|x| *x == f))
        .unwrap_or(0);
    let from = focus_pos.saturating_sub(1);
    let bake_ids: Vec<i64> = sequence
        .iter()
        .copied()
        .skip(from)
        .take(PLAYBACK_BAKE_WINDOW)
        .collect();
    let mut states = Vec::with_capacity(bake_ids.len());
    for id in &bake_ids {
        let status = start_compat_bake(&st, *id, None).await;
        states.push(json!({ "id": id, "status": status, "priority": bake_priority(*id) }));
        tokio::task::yield_now().await;
    }
    let playing = {
        let w = playback_window().read().unwrap_or_else(|e| e.into_inner());
        playback_active(&w)
    };
    let limit = transcode_concurrency_limit();
    let refused = states
        .iter()
        .filter(|s| BAKE_REFUSALS.contains(&s["status"].as_str().unwrap_or("")))
        .count();
    Ok(Json(json!({
        "generation": generation,
        "focus": req.focus,
        "capacity": declared_capacity(limit, playing),
        "reserved": usize::from(playing && limit > 1),
        "refused": refused,
        "items": states,
    }))
    .into_response())
}

#[cfg(test)]
mod playback_window_tests {
    use super::*;

    fn window(focus: Option<i64>, sequence: &[i64], playing: Option<i64>) -> PlaybackWindowState {
        PlaybackWindowState {
            focus,
            sequence: sequence.to_vec(),
            playing_item: playing,
            last_play_at: playing.map(|_| std::time::Instant::now()),
            generation: 1,
        }
    }

    #[test]
    fn priority_follows_the_current_window_not_the_request_order() {
        let seq = [101, 102, 103, 104, 105];
        let w = window(Some(101), &seq, None);
        assert_eq!(priority_for(&w, 101), 0, "焦点集必须最先");
        assert_eq!(priority_for(&w, 102), 1, "下一集次之");
        assert_eq!(priority_for(&w, 103), 2, "窗口内其余");
        assert_eq!(priority_for(&w, 999), 3, "窗口外（自愈）最低");

        // 跳看：只换焦点，队列里既有的 104 立刻插队。
        let jumped = window(Some(104), &seq, None);
        assert_eq!(priority_for(&jumped, 104), 0);
        assert_eq!(priority_for(&jumped, 103), 1);
        assert_eq!(priority_for(&jumped, 101), 2);
    }

    #[test]
    fn playing_reserves_one_slot_without_starving_background() {
        assert_eq!(capacity_for(3, false, 3), 3, "空闲 3 路全开");
        assert_eq!(capacity_for(3, true, 3), 2, "播放中只跑 2 路，留 1 槽");
        assert_eq!(capacity_for(3, true, 1), 1, "前台占槽时不得超额排队");
        assert_eq!(capacity_for(1, true, 1), 1, "单核不能被预留饿死");
        assert_eq!(declared_capacity(3, true), 2);
    }

    #[tokio::test]
    async fn urgent_item_jumps_the_queue_when_a_slot_frees() {
        // 槽位容量是机器相关的（BUG-780 上界钳 2 / 单核钳 1，见 transcode_concurrency_limit），
        // 必须按**实际容量**铺满，不能硬编码 3 —— 否则 limit<3 的机器上第三个 blocker
        // 永远等不到准入，测试本体挂死（2026-11-09 归零全量单测实证）。
        let capacity = bake_capacity();
        assert!(capacity >= 1, "capacity_for 下界钳 1");
        let mut blockers: Vec<BakeAdmissionGuard> = Vec::with_capacity(capacity);
        for i in 0..capacity {
            blockers.push(background_bake_admission(8001 + i as i64).await);
        }
        let (gen, seq) = declare_playback_window(Some(9004), vec![9001, 9002, 9003, 9004]);
        assert!(gen > 0);
        assert_eq!(seq.len(), 4);

        let (tx, mut rx) = tokio::sync::mpsc::channel::<i64>(8);
        let (release_tx, _release_rx) = tokio::sync::broadcast::channel::<()>(1);
        let mut handles = Vec::new();
        for id in [9001i64, 9002, 9003, 9004] {
            let tx = tx.clone();
            let mut rel = release_tx.subscribe();
            handles.push(tokio::spawn(async move {
                let _guard = background_bake_admission(id).await;
                let _ = tx.send(id).await;
                let _ = rel.recv().await;
            }));
        }
        drop(tx);
        // 等四个任务都进队列，再检查引擎算出的排队顺序。
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        let (_active, queue) = bake_queue_snapshot();
        assert!(!queue.is_empty(), "四个后台任务应在闸门等待");
        assert_eq!(queue[0].0, 9004, "焦点集必须排在队首，而不是先到的 9001");
        assert_eq!(queue[0].1, 0);

        // 只释放**一个**槽位，其余仍被占住：下一个被放行的必须唯一。
        drop(blockers.remove(0));
        let next = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .expect("槽位释放后必须有任务获准")
            .expect("通道不应提前关闭");
        assert_eq!(next, 9004, "跳看目标必须插队，不能等前面的 9001/9002/9003");

        let _ = release_tx.send(());
        for h in handles {
            let _ = h.await;
        }
        // 同一条用例里再验 HTTP 契约：全局播放窗口是进程级状态，两个 tokio 用例
        // 并行跑会互相污染（`mark_playback` 会把容量从 3 降到 2，令上面的断言漂移）。
        declaration_endpoint_facts().await;
    }

    /// 由唯一的 tokio 用例串行调用，避免全局状态并发污染。
    async fn declaration_endpoint_facts() {
        let mut cfg = crate::config::Config::default();
        cfg.download_dir = std::env::temp_dir().join(format!(
            "orig-hub-bug844-{}",
            std::process::id()
        ));
        let st = Arc::new(AppState::new(
            Arc::new(crate::unavailable::UnavailableClient::new("test")),
            cfg,
            Availability::Unavailable("test".to_string()),
            false,
            crate::store::Store::open(":memory:")
                .await
                .expect("in-memory store must open"),
        ));
        // 不存在的条目不会碰真实媒体库。2026-11-11 同步 BUG-866 第二轮 A 案
        // （用户裁定「直投是默认，ffmpeg 是兜底」）：`start_compat_bake` 已单点熄灭，
        // `BAKE_RETIRED` 让三个入口一律返回 "retired"，因此声明端点逐条状态是
        // retired 而非旧判据的 no_item；去重 / priority / refused / reserved 契约不变。
        let req = PlaybackWindowReq { focus: Some(42), items: vec![41, 42, 43, 41] };
        let res = set_playback_window(State(st), Json(req))
            .await
            .expect("declaration must succeed");
        assert_eq!(res.status(), StatusCode::OK);
        let body = axum::body::to_bytes(res.into_body(), 1 << 20)
            .await
            .expect("body must be readable");
        let v: serde_json::Value = serde_json::from_slice(&body).expect("valid json");
        assert_eq!(v["focus"], 42);
        assert_eq!(v["items"].as_array().map(|a| a.len()), Some(3), "重复 id 必须去重");
        assert_eq!(v["items"][0]["priority"], 1, "41 是焦点前一集");
        assert_eq!(v["items"][1]["priority"], 0, "42 是焦点");
        assert_eq!(v["items"][1]["status"], "retired", "拒绝态必须如实回传（BUG-866 预烤已下线）");
        // 单点熄灭必须覆盖窗口内每一条，而不是只改了焦点那条；判据绑在 BAKE_RETIRED
        // 这道闸上 —— 将来恢复预烤（常量改 false）本用例会红，提醒同步验收判据。
        assert_eq!(
            v["items"]
                .as_array()
                .map(|a| a.iter().all(|x| x["status"] == "retired")),
            Some(true),
            "单点熄灭必须覆盖声明窗口内每一条"
        );
        // `refused` 只统计 BAKE_REFUSALS（budget/disabled/no_ffmpeg/no_file/no_item/error）。
        // retired 不在其中是对的：它不是「可重试的拒绝」，而是整条预烤链路已下线，
        // 故恒 0。旧断言 =3 是预烤下线前的语义，不能靠把 retired 塞进拒绝表来凑绿。
        assert_eq!(v["refused"], 0, "预烤下线后不存在可重试的拒绝态");
        assert_eq!(v["reserved"], 0, "未打点播放时不预留槽");

        mark_playback(42);
        let status = get_playback_window().await;
        let body = axum::body::to_bytes(status.into_body(), 1 << 20)
            .await
            .expect("status body must be readable");
        let s: serde_json::Value = serde_json::from_slice(&body).expect("valid json");
        assert_eq!(s["playing"], true);
        assert_eq!(s["playingItem"], 42);
        assert_eq!(
            s["capacity"],
            declared_capacity(transcode_concurrency_limit(), true) as u64
        );
    }
}

// ─────────── 转码自愈（BUG-653） ───────────
//
// 病根：转码失败只留一个标记 + 一颗红点，没有任何循环去消费它。用户原话
// 「转码失败的视频一直就失败了,永远不会修复」——「重建缓存」跑的是同一条
// ffmpeg 命令，对瞬时失败（多任务抢占、磁盘抖动、30s 无出流判定）等于没修。
//
// 这里的契约：
//   · 失败记录自带 `nextAt`（退避阶梯见 `RETRY_BACKOFF_SECS`），到期才重试；
//   · 重试走 `start_compat_bake`（与 `?bake=1` 同一份代码，行为不可能漂移）；
//   · 重试**不依赖界面**：进程活着就在跑，用户不需要打开那一集；
//   · 顺带清扫陈旧 `.part` —— 死掉的 `.part` 会让 `?probe=1` 永远报「正在生成」。
/// 每个 tick 最多重试几条。低优先：自愈不该抢用户正在看的那一集的 CPU。
const MAX_REPAIRS_PER_TICK: usize = 2;

/// 预烤链路是否已下线（BUG-866 第二轮 A 案，2026-11-10 用户裁定）。
///
/// 为什么用常量而不是删代码：`?bake=1`、播放窗口声明、自愈循环三个入口共用
/// `start_compat_bake` 与 `transcode_repair_tick`，删实现会把 `.part` 清扫与失败标记
/// 的老数据处理一起带走。收敛成一道闸，语义是「不烤」，不是「不知道」。
/// 恢复预烤时改 false 即可，行为与下线前逐字一致。
pub(crate) const BAKE_RETIRED: bool = true;

fn repair_enabled() -> bool {
    std::env::var("ORIG_TG_TRANSCODE_REPAIR").map(|v| v != "0").unwrap_or(true)
}

fn repair_tick_secs() -> u64 {
    std::env::var("ORIG_TG_REPAIR_TICK_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|v| *v >= 1)
        .unwrap_or(60)
}

/// 触发一次「兼容代理」烤制（落盘、不推流），返回状态串 —— 与 `?bake=1` 的
/// `{"status": ...}` 同源。**手动预烤、播放窗口声明与自愈循环必须共用这一个入口。**
///
/// BUG-844：状态串同时留痕，`?probe=1` 据此把「预算拒绝 / ffmpeg 不可用」与
/// 「正在烤」区分开，界面不再把「预烤没发生」画成「正在生成缓存」。
///
/// ★ 2026-11-10 下线（BUG-866 第二轮 A 案，用户裁定「直投是默认，ffmpeg 是兜底」）：
/// 本函数现在是**单点熄灭**——三个入口（`?bake=1` / 播放窗口声明 / 自愈循环）都过它，
/// 所以在这里返回 `"retired"` 就能保证播放路径与后台都再也拉不起一路 ffmpeg。
/// 实现体按「只减不增」保留：真要恢复预烤，只需去掉 `BAKE_RETIRED` 这一道闸，
/// 不必重写调度；平时它连 `record_bake_status` 都不写（不给界面制造假状态）。
pub(crate) async fn start_compat_bake(
    st: &Arc<AppState>,
    id: i64,
    speed_hundredths: Option<u16>,
) -> &'static str {
    if BAKE_RETIRED {
        return "retired";
    }
    let status = start_compat_bake_inner(st, id, speed_hundredths).await;
    record_bake_status(id, status);
    status
}

async fn start_compat_bake_inner(
    st: &Arc<AppState>,
    id: i64,
    speed_hundredths: Option<u16>,
) -> &'static str {
    let item = match st.store.get_media_item(id).await {
        Ok(Some(i)) => i,
        Ok(None) => return "no_item",
        Err(_) => return "error",
    };
    let lib_root = st.store.library_root().await;
    let download_root = st.store.download_root().await;
    let src = match item
        .file_path
        .clone()
        .and_then(|p| crate::cache::resolve_managed_path(&download_root, &lib_root, &p))
    {
        Some(p) => p,
        None => return "no_file",
    };
    if tokio::fs::metadata(&src).await.is_err() {
        return "no_file";
    }
    let proxy_dir = st.store.proxy_dir().await;
    if tokio::fs::create_dir_all(&proxy_dir).await.is_err() {
        return "error";
    }
    let content_key = proxy_content_key(item.content_hash.as_deref(), id);
    let key = TranscodeKey {
        item_id: id,
        content_key: content_key.clone(),
        speed_hundredths,
    };
    let variant = proxy_variant(&content_key, speed_hundredths);
    let final_p = proxy_dir.join(&variant);
    let part_p = proxy_dir.join(format!("{variant}.part"));
    if tokio::fs::metadata(&final_p).await.is_ok() {
        return "ready";
    }
    // ffmpeg 停用 / 找不到 ⇒ 不 spawn：这种情况下每次重试都必然失败，
    // 只会把 attempts 推高、把「失败」做成噪声。
    let ff_set = read_ffmpeg_settings(&st.store).await;
    if !ff_set.enabled {
        return "disabled";
    }
    let ff_tool = match resolve_ffmpeg_tool_from(ff_set.manual_path.as_deref(), &st.store.data_dir()) {
        Some(t) => t,
        None => return "no_ffmpeg",
    };
    let ffmpeg = PathBuf::from(&ff_tool.path);
    let cfg = ffmpeg_config(&ffmpeg, &ff_set).await;
    // BUG-847 准入闸：成品 + 在途已占满预算 ⇒ 不再开新的落盘烤制。
    // 返回 `budget` 而不是空转 spawn 一个「写完就被逐」的进程。
    if !proxy_budget_allows_bake(Some(&proxy_dir), ff_set.proxy_max_bytes).await {
        tracing::warn!(
            target: "orig_tg::transcode",
            "item {id}: bake refused, proxy budget exhausted (max {} bytes)",
            ff_set.proxy_max_bytes
        );
        return "budget";
    }
    // 占单飞坑：已被别人（播放 / 另一次烤）认领 ⇒ 直接返回 baking，不重复 spawn。
    match acquire_transcode_role(key.clone()) {
        Role::Wait(_) => "baking",
        Role::Start(tx, slot) => {
            // 丢弃响应接收端：pump 仍 persist 落盘，但字节不推给任何连接。
            let (resp_tx, _resp_rx) =
                tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(32);
            tokio::spawn(transcode_pump(
                ffmpeg,
                src,
                part_p,
                final_p,
                key,
                speed_hundredths,
                None,
                slot,
                tx,
                resp_tx,
                false,
                // 预烤的唯一职责就是把 `.part` 写成正式代理。
                true,
                cfg,
                ff_set.proxy_max_bytes,
            ));
            "baking"
        }
    }
}

/// 清扫陈旧 `.part`：活着的转码每秒钟都在写盘，30 分钟没有 mtime 变化 = 没人写。
///
/// 为什么必须清：`?probe=1` 只要看到 `.part` 就报 `mode:"part"`，界面读成
/// 「正在生成缓存」—— 一个崩溃后残留的 `.part` 会让那一集**永远**显示在生成中。
pub async fn sweep_stale_parts(proxy_dir: &std::path::Path) -> usize {
    let mut swept = 0usize;
    let Ok(mut rd) = tokio::fs::read_dir(proxy_dir).await else {
        return 0;
    };
    while let Ok(Some(ent)) = rd.next_entry().await {
        let name = ent.file_name().to_string_lossy().to_string();
        if !name.ends_with(".part") {
            continue;
        }
        let age = match ent.metadata().await {
            Ok(m) => m
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .map(|d| d.as_secs())
                .unwrap_or(0),
            Err(_) => continue,
        };
        if age > STALE_PART_SECS && tokio::fs::remove_file(ent.path()).await.is_ok() {
            swept += 1;
            tracing::info!(
                target: "orig_tg::transcode",
                "swept stale .part {} (age {}s)",
                name,
                age
            );
        }
    }
    swept
}

/// 只推后重试时间、不累加 attempts（用于「这条内容现在根本没法重试」：源文件不在）。
pub async fn defer_failure(
    proxy_dir: &std::path::Path,
    content_key: &str,
    mut rec: TranscodeFailure,
    reason: &str,
) {
    rec.reason = reason.chars().take(300).collect();
    rec.next_at = now_epoch_secs() + RETRY_BACKOFF_SECS[RETRY_BACKOFF_SECS.len() - 1];
    if let Ok(body) = serde_json::to_string(&rec) {
        let _ = tokio::fs::write(proxy_fail_path(proxy_dir, content_key), body).await;
    }
}

/// 一轮自愈：清扫陈旧 `.part` + 消费到期的失败标记。返回（重试数, 清扫数）。
pub async fn transcode_repair_tick(st: &Arc<AppState>) -> (usize, usize) {
    let proxy_dir = st.store.proxy_dir().await;
    let swept = sweep_stale_parts(&proxy_dir).await;
    // ★ 预烤下线（BUG-866 第二轮）：失败标记的重试同样停掉 —— 它唯一的产物是
    // 「再起一路 ffmpeg 烤代理」，而代理已不在播放路径上。`.part` 清扫保留（那是清理
    // 陈旧残留，不是烧烤）。
    if BAKE_RETIRED {
        return (0, swept);
    }
    if !repair_enabled() {
        return (0, swept);
    }
    // ffmpeg 停用 ⇒ 一次都不试（每次必然失败，纯噪声）。
    if !read_ffmpeg_settings(&st.store).await.enabled {
        return (0, swept);
    }
    let now = now_epoch_secs();
    let mut due: Vec<(String, TranscodeFailure)> = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&proxy_dir).await {
        while let Ok(Some(ent)) = rd.next_entry().await {
            let name = ent.file_name().to_string_lossy().to_string();
            let Some(key) = name.strip_suffix(PROXY_FAIL_SUFFIX) else {
                continue;
            };
            if let Some(rec) = read_failure_record(&proxy_dir, key).await {
                // BUG-710：自动重试用尽的条目**不再进自动队列**（终态，等用户处理）。
                if rec.exhausted {
                    continue;
                }
                // `nextAt == 0` = BUG-637 时代的老标记（没有这个字段）⇒ 视为到期。
                if rec.next_at == 0 || rec.next_at <= now {
                    due.push((key.to_string(), rec));
                }
            }
        }
    }
    due.sort_by_key(|(_, r)| r.next_at);
    due.truncate(MAX_REPAIRS_PER_TICK);
    let mut retried = 0usize;
    for (key, rec) in due {
        if rec.item_id <= 0 {
            // 老标记没有 itemId，无从反查源文件 —— 不猜，留给下一次播放覆盖。
            continue;
        }
        match st.store.get_media_item(rec.item_id).await {
            Ok(Some(item)) => {
                // 条目内容可能已经换了（换源 / 换文件）⇒ 旧标记作废，不要拿它去烤新内容。
                let cur_key = proxy_content_key(item.content_hash.as_deref(), rec.item_id);
                if cur_key != key {
                    let _ = tokio::fs::remove_file(proxy_fail_path(&proxy_dir, &key)).await;
                    continue;
                }
                match start_compat_bake(st, rec.item_id, None).await {
                    "baking" | "ready" => retried += 1,
                    "no_file" => {
                        defer_failure(
                            &proxy_dir,
                            &key,
                            rec,
                            "源文件不存在（需要重新缓存/重新下载）",
                        )
                        .await;
                    }
                    // disabled / no_ffmpeg 已在上面拦过；error 留给下一 tick。
                    _ => {}
                }
            }
            // 条目被删 ⇒ 标记也一并作废。
            _ => {
                let _ = tokio::fs::remove_file(proxy_fail_path(&proxy_dir, &key)).await;
            }
        }
    }
    (retried, swept)
}

/// 启动自愈循环（BUG-653）。进程活着就一直在跑 —— 这是「失败不再是终态」的兑现。
pub fn spawn_transcode_repair_loop(st: Arc<AppState>) {
    if !repair_enabled() {
        eprintln!("[tg] transcode self-repair disabled (ORIG_TG_TRANSCODE_REPAIR=0)");
        return;
    }
    let every = repair_tick_secs();
    tokio::spawn(async move {
        // 让启动期的库迁移 / 登录扫描先跑完，别和它们抢 IO。
        tokio::time::sleep(std::time::Duration::from_secs(every.min(5))).await;
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(every));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            let (retried, swept) = transcode_repair_tick(&st).await;
            if retried > 0 || swept > 0 {
                tracing::info!(
                    target: "orig_tg::transcode",
                    "self-repair tick: {retried} retried, {swept} stale .part swept"
                );
            }
        }
    });
}

/// `GET /api/media/transcode/failures` —— 全部失败清单（含原因 / 次数 / 下次重试）。
pub async fn list_transcode_failures(
    State(st): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let proxy_dir = st.store.proxy_dir().await;
    let mut out: Vec<serde_json::Value> = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&proxy_dir).await {
        while let Ok(Some(ent)) = rd.next_entry().await {
            let name = ent.file_name().to_string_lossy().to_string();
            let Some(key) = name.strip_suffix(PROXY_FAIL_SUFFIX) else {
                continue;
            };
            if let Some(rec) = read_failure_record(&proxy_dir, key).await {
                out.push(serde_json::json!({
                    "contentKey": key,
                    "itemId": rec.item_id,
                    "at": rec.at,
                    "reason": rec.reason,
                    "attempts": rec.attempts,
                    "nextAt": rec.next_at,
                    "exhausted": rec.exhausted,
                }));
            }
        }
    }
    out.sort_by_key(|v| v.get("nextAt").and_then(|x| x.as_u64()).unwrap_or(0));
    Ok(Json(serde_json::json!({
        "items": out,
        "repairEnabled": repair_enabled(),
        "tickSecs": repair_tick_secs(),
    })))
}

/// `POST /api/media/transcode/repair` —— 立即重试全部（把 nextAt 归零后跑一轮）。
///
/// 与自愈循环同一个函数；返回本轮实际重试数与清扫数，界面无需猜。
pub async fn repair_transcode_failures(
    State(st): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let proxy_dir = st.store.proxy_dir().await;
    let mut forced = 0usize;
    if let Ok(mut rd) = tokio::fs::read_dir(&proxy_dir).await {
        while let Ok(Some(ent)) = rd.next_entry().await {
            let name = ent.file_name().to_string_lossy().to_string();
            let Some(key) = name.strip_suffix(PROXY_FAIL_SUFFIX) else {
                continue;
            };
            if let Some(mut rec) = read_failure_record(&proxy_dir, key).await {
                rec.next_at = 0;
                // BUG-710：这是**用户主动**点「立即重试全部」，必须同时解除终态，
                // 否则用尽自动重试的条目点多少次都不会动（按钮变成假的）。
                rec.exhausted = false;
                if let Ok(body) = serde_json::to_string(&rec) {
                    if tokio::fs::write(proxy_fail_path(&proxy_dir, key), body)
                        .await
                        .is_ok()
                    {
                        forced += 1;
                    }
                }
            }
        }
    }
    let (retried, swept) = transcode_repair_tick(&st).await;
    Ok(Json(serde_json::json!({
        "forced": forced,
        "retried": retried,
        "swept": swept,
    })))
}

/// `GET /api/media/transcode/jobs` — 格式转换任务列表（前端轮询）。
/// BUG-759/P0：真源 = store.db（持久化，重启存活）；进度镜像取内存 slots。
pub async fn list_transcode_jobs(State(st): State<Arc<AppState>>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "jobs": crate::transcode::list(&st).await }))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTranscodeJobReq {
    item_id: i64,
    params: crate::transcode::TranscodeParams,
}

/// `POST /api/media/transcode/jobs` — 建任务**入队**（BUG-754；BUG-759/P0 起
/// 不再立即起跑，queued 由调度器按并发上限兑现）。
///
/// 拒绝一律 **422 + 原因**（参数非法 / 源不是视频 / ffmpeg 未就绪）：
/// 这是「用户点开始前就该知道的事」，不是服务器故障，不能报 500。
pub async fn create_transcode_job(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateTranscodeJobReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let job = crate::transcode::enqueue(st.clone(), body.item_id, body.params)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    st.push_log(&format!(
        "/api/media/transcode/jobs queued #{} for item {}",
        job.id, job.item_id
    ));
    Ok(Json(serde_json::json!({ "job": job })))
}

/// `POST /api/media/transcode/jobs/:id/cancel` — 取消（queued 直接终态；
/// running 杀进程，半成品由监视任务删除）。
pub async fn cancel_transcode_job(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let job = crate::transcode::cancel(&st, id)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    Ok(Json(serde_json::json!({ "job": job })))
}

/// `DELETE /api/media/transcode/jobs/:id` — 清掉已结束任务（运行中拒绝：先取消）。
pub async fn delete_transcode_job(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    crate::transcode::delete(&st, id)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    Ok(Json(serde_json::json!({ "deleted": id })))
}

/// `POST /api/media/transcode/jobs/:id/retry` — 失败/取消任务重新入队（BUG-759/P0）。
pub async fn retry_transcode_job(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let job = crate::transcode::retry(st.clone(), id)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    Ok(Json(serde_json::json!({ "job": job })))
}

/// `POST /api/media/transcode/jobs/clear-finished` — 清空全部已结束任务（BUG-759/P0）。
pub async fn clear_finished_transcode_jobs(
    State(st): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let n = crate::transcode::clear_finished(&st)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    Ok(Json(serde_json::json!({ "deleted": n })))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCollectionJobReq {
    /// 要打包进单文件 `.ohc` 的源条目 id 列表（≥1，均为视频）。
    item_ids: Vec<i64>,
    /// 切片参数（模式 B）。缺省取 keyframe 预设（段长≤10s、零转码）。
    #[serde(default)]
    slice: crate::transcode::SliceParams,
    /// 可选模式 A 压缩参数：打包前先重编码（省空间）；缺省 None = 直接切片（零转码）。
    #[serde(default)]
    compress: Option<crate::transcode::TranscodeParams>,
}

/// `POST /api/media/transcode/collection` — 多源打包为单文件 `.ohc`（模式 B 流畅度轴，BUG-851）。
///
/// 拒绝一律 **422 + 原因**（源为空 / 含非视频 / 文件缺失 / 切片参数非法 / ffmpeg 未就绪）。
pub async fn create_collection_job(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateCollectionJobReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let job = crate::transcode::enqueue_collection(st.clone(), body.item_ids, body.slice, body.compress)
        .await
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &e))?;
    st.push_log(&format!(
        "/api/media/transcode/collection queued #{} ({} sources)",
        job.id,
        job.item_ids.len()
    ));
    Ok(Json(serde_json::json!({ "job": job })))
}

/// `GET /api/media/collection/:id/meta` — 读 `.ohc` 头部索引（各段 byte-range + 编码/尺寸/时长），
/// 前端据此对单文件 `.ohc` 做逐段 byte-range 播放（禁 MSE/HLS）。`:id` 为转码作业 id。
pub async fn get_collection_meta(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let job = crate::transcode::get(&st, id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "job not found"))?;
    let out = std::path::Path::new(&job.output_path);
    if !out.is_file() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "collection file not found (job may still be running or failed)",
        ));
    }
    let idx = crate::och::read_ohc_index(out)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let segments = idx
        .segments
        .iter()
        .map(|s| {
            serde_json::json!({
                "offset": s.offset,
                "length": s.length,
                "durationMs": s.duration_ms,
                "videoCodec": crate::och::video_codec_name(s.video_codec),
                "audioCodec": crate::och::audio_codec_name(s.audio_codec),
                "width": s.width,
                "height": s.height,
                "title": s.title,
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(serde_json::json!({
        "jobId": job.id,
        "newItemId": job.new_item_id,
        "path": job.output_path,
        "version": idx.version,
        "flags": idx.flags,
        "segments": segments,
    })))
}

/// `GET /api/media/collection/:id/segment/:n` — 单段自包含 mp4 直出（BUG-851 §4）。
///
/// `.ohc` 是自定义容器，`<video>` 不能直接解；本端点把第 `n` 段作为独立、自包含的
/// mp4 流直出（复用 raw Range 契约，禁 MSE/HLS），前端逐段 byte-range 拼出整部播放。
/// 契约真源：`serve_local_subrange` 仅服务 `[base, base+total)` 坐标空间，ETag/MIME/
/// 背压与常规文件一致，故 segment 是「文件内的子文件」。
pub async fn get_collection_segment(
    State(st): State<Arc<AppState>>,
    Path((id, n)): Path<(i64, i64)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let job = crate::transcode::get(&st, id)
        .await
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "job not found"))?;
    if job.kind != "collection" {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "job is not a collection",
        ));
    }
    if job.status != "done" {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "collection not ready: job status is not 'done'",
        ));
    }
    let out = std::path::Path::new(&job.output_path);
    if !out.is_file() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "collection file missing",
        ));
    }
    let idx = crate::och::read_ohc_index(out)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e))?;
    let seg = idx
        .segments
        .get(n as usize)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "segment index out of range"))?;
    let seg_len = seg.length;
    serve_local_subrange(
        &job.output_path,
        seg.offset,
        seg_len,
        Some("video"),
        Some((seg.duration_ms as i64).max(0) / 1000),
        &headers,
        None,
    )
    .await
}

// ===== `.ohc` 合集容器 =====
// BUG-1196 / M12/M13：写入格式已是 `crate::ohc` 的 schema=3 自包含二进制容器
// （64 B 头 + 80 B/集记录 + 完整可播 payload），唯一字节真源见 docs/standards/ohc-format.md。
// schema=2 JSON 虚拟索引只作兼容读：首字节 0x7B 走旧解析，不写回、不静默升级。
// 与旧 OHC1 二进制容器（`crate::och` / `/api/media/collection/:id/...`）共存、互不替换。
// 播放链路：前端 `GET /ohc/meta` 取 items[] → 每集 `GET /ohc/segment/:id/:n`
// 由后端按容器内 `[base, base+total)` 复用 `serve_local_subrange` 206 直投（ffmpeg=0）。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOhcReq {
    /// 合集标题（M12：不写进 schema=3 文件，仅为兼容既有请求形状接受）。
    #[serde(rename = "title")]
    _title: String,
    /// 集序 = 播放序；每项指向一个已有 media_item。
    #[serde(default)]
    items: Vec<OhcItemInput>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OhcItemInput {
    item_id: i64,
    #[serde(default)]
    season: Option<i64>,
    #[serde(default)]
    episode: Option<i64>,
    /// 可选：该集在 file 内的起始字节（默认 0）。
    #[serde(default)]
    base: Option<u64>,
    /// 可选：该集可播字节长度（默认 = 文件剩余字节）。
    #[serde(default)]
    total: Option<u64>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct OhcManifestItem {
    id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    season: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    episode: Option<i64>,
    /// 库内条目路径（media_item.file_path 原值），读取时经 `cache::resolve_item_path` 解析。
    file: String,
    base: u64,
    total: u64,
    seekable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    codec: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    playable: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    segments: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct OhcManifest {
    schema: u8,
    title: String,
    created_at: String,
    items: Vec<OhcManifestItem>,
}

/// BUG-1196：合集 id 只能用于 `.ohc/<id>.ohc`，禁止 `..` 与路径分隔符穿越。
fn validate_ohc_id(id: &str) -> Result<(), ApiError> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if ok {
        Ok(())
    } else {
        Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid ohc id",
        ))
    }
}

async fn read_ohc_bytes(
    st: &Arc<AppState>,
    id: &str,
) -> Result<(std::path::PathBuf, Vec<u8>), ApiError> {
    validate_ohc_id(id)?;
    let path = st
        .store
        .download_root()
        .await
        .join(".ohc")
        .join(format!("{id}.ohc"));
    let raw = tokio::fs::read(&path)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "ohc not found"))?;
    Ok((path, raw))
}

/// schema=3 的 `/ohc/meta` 响应构造：只放技术字段，禁止业务元数据（M12 / F14）。
fn ohc_meta_json_schema3(id: &str, c: &crate::ohc::OhcContainer) -> serde_json::Value {
    let items: Vec<serde_json::Value> = c
        .items
        .iter()
        .enumerate()
        .map(|(i, it)| {
            let playable = match it.playable {
                1 => serde_json::Value::Bool(true),
                2 => serde_json::Value::Bool(false),
                _ => serde_json::Value::Null,
            };
            serde_json::json!({
                "id": format!("ep-{}", i + 1),
                "season": if it.season >= 0 { serde_json::Value::Number(it.season.into()) } else { serde_json::Value::Null },
                "episode": if it.episode_no >= 0 { serde_json::Value::Number(it.episode_no.into()) } else { serde_json::Value::Null },
                "episodePart": it.episode_part,
                "base": it.base,
                "total": it.total,
                "seekable": it.seekable == 1,
                "playable": playable,
                "audioRisk": it.audio_risk,
                "containerFormat": it.container_format,
                "videoCodec": it.video_codec,
                "audioCodec": it.audio_codec,
                "durationMs": it.duration_ms,
                "width": it.width,
                "height": it.height,
                "bitrateKbps": it.bitrate_kbps,
            })
        })
        .collect();
    serde_json::json!({ "id": id, "schema": 3, "items": items })
}

fn ohc_container(v: &str) -> u8 {
    let raw = v.trim().to_ascii_lowercase();
    // ffprobe 的 format_name 是逗号串（mov,mp4,m4a…），取首短名；mkv/webm 特例保留。
    let head = if raw.starts_with("matroska") {
        raw.as_str()
    } else {
        raw.split(',').next().unwrap_or("").trim()
    };
    match head {
        "mov" | "mp4" | "m4v" => 1,
        "webm" => 2,
        "mkv" | "mkv/webm" | "matroska" | "matroska,webm" => 3,
        "mpegts" | "m2ts" | "ts" => 4,
        "" => 0,
        _ => 9,
    }
}

fn ohc_video_codec(v: &str) -> u8 {
    let s = v.trim().to_ascii_lowercase();
    if s.is_empty() {
        return 0;
    }
    if s.starts_with("h264") || s.starts_with("avc") {
        1
    } else if s.starts_with("hevc") || s.starts_with("h265") || s.starts_with("hev1") || s.starts_with("hvc1") {
        2
    } else if s.starts_with("vp9") || s.starts_with("vp09") {
        3
    } else if s.starts_with("av1") {
        4
    } else if s.starts_with("mpeg4") {
        5
    } else if s.starts_with("mpeg2video") {
        6
    } else if s.starts_with("prores") {
        7
    } else if s.starts_with("ffv1") {
        8
    } else {
        9
    }
}

fn ohc_audio_codec(v: Option<&str>) -> u8 {
    match v.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "" => 0,
        "aac" => 1,
        "mp3" => 2,
        "flac" => 3,
        "opus" => 4,
        "ac3" => 5,
        "eac3" => 6,
        "dts" => 7,
        "none" => 8,
        _ => 9,
    }
}

fn ohc_audio_risk(v: Option<&str>) -> u8 {
    match v.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "" => 0,
        "ac3" | "eac3" => 2,
        "dts" => 3,
        _ => 1,
    }
}

fn ohc_video_profile(v: &str) -> u8 {
    let s = v.trim().to_ascii_lowercase();
    if s.contains("baseline") {
        1
    } else if s.contains("main10") {
        6
    } else if s.contains("high10") {
        4
    } else if s.contains("main") {
        if s.contains("av1") { 7 } else { 2 }
    } else if s.contains("high") {
        if s.contains("av1") { 8 } else { 3 }
    } else {
        0
    }
}

fn ohc_pixel_format(v: &str) -> u8 {
    match v.trim().to_ascii_lowercase().as_str() {
        "yuv420p" => 1,
        "yuv420p10le" | "yuv420p10be" => 2,
        "yuv422p" => 3,
        "yuv444p" => 4,
        "" => 0,
        _ => 9,
    }
}

/// MP4 的 `moov` 在 `mdat` 之前才允许标 seekable=1；其余一律 0（未探测），
/// 禁止把「没检查」写成「可定位」（BUG-1196 / ohc-format §5.7）。
fn ohc_seekable(payload: &[u8], container: u8) -> u8 {
    if container != 1 {
        return 0;
    }
    let head = &payload[..payload.len().min(1024 * 1024)];
    let moov = head.windows(4).position(|w| w == b"moov");
    let mdat = head.windows(4).position(|w| w == b"mdat");
    match (moov, mdat) {
        (Some(m), None) => {
            if m + 4 <= head.len() {
                1
            } else {
                0
            }
        }
        (Some(m), Some(d)) if m < d => 1,
        _ => 0,
    }
}

/// `POST /api/media/ohc` — 由已有 media_item 列表生成 schema=3 自包含 `.ohc`。
///
/// 文件内只写完整可播 payload 与技术字段；`title` 仅用于兼容请求形状，不进文件。
/// 拒绝一律 422 + 原因（空列表 / 无文件条目 / 文件缺失 / 字节层校验失败）。
pub async fn create_ohc(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateOhcReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if body.items.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "ohc requires at least one item",
        ));
    }
    let lib_root = st.store.library_root().await;
    let ohc_dir = st.store.download_root().await.join(".ohc");
    tokio::fs::create_dir_all(&ohc_dir)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    let ffprobe_opt = resolve_ffprobe_path(&st.store.data_dir());
    let mut byte_items: Vec<crate::ohc::OhcItem> = Vec::with_capacity(body.items.len());
    // BUG-1208：并行记录 (item_id, episode_index)，文件写成功后登记归属。
    let mut membership: Vec<(i64, u32)> = Vec::with_capacity(body.items.len());
    for inp in &body.items {
        let it = st
            .store
            .get_media_item(inp.item_id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::NOT_FOUND,
                    &format!("item {} not found", inp.item_id),
                )
            })?;
        let fp = it
            .file_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    &format!("item {} has no file_path", inp.item_id),
                )
            })?;
        let abs = crate::cache::resolve_item_path(&lib_root, fp);
        let all = tokio::fs::read(&abs).await.map_err(|e| {
            ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("item {} file unreadable: {e}", inp.item_id),
            )
        })?;
        let base = inp.base.unwrap_or(0) as usize;
        let total = inp.total.unwrap_or((all.len().saturating_sub(base)) as u64) as usize;
        if base > all.len() || total == 0 || base + total > all.len() {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("item {} base/total out of range", inp.item_id),
            ));
        }
        let payload = all[base..base + total].to_vec();

        // 技术字段唯一真源：库内 format_json 缓存；缺席时现场 ffprobe（可选依赖）。
        let cached = st.store.get_item_format_json(inp.item_id).await.ok().flatten();
        let probed = if cached.is_none() {
            match ffprobe_opt.as_deref() {
                Some(p) => ffprobe_format(p, &abs).await,
                None => None,
            }
        } else {
            None
        };
        let fmt_value = cached
            .as_deref()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
            .or(probed);
        let fmt = fmt_value.as_ref();
        let get_str = |key: &str| -> &str {
            fmt.and_then(|v| v.get(key))
                .and_then(|x| x.as_str())
                .unwrap_or("")
        };
        let container = ohc_container(get_str("container"));
        let audio = fmt
            .and_then(|v| v.get("audioCodec"))
            .and_then(|x| x.as_str());
        let duration_ms = fmt
            .and_then(|v| v.get("durationSecs"))
            .and_then(|x| x.as_i64())
            .unwrap_or_else(|| it.duration.unwrap_or(0))
            .max(0) as u64
            * 1000;
        let fmt_string = fmt.map(|v| v.to_string());
        let playable = match fmt_string.as_deref() {
            Some(s) => match crate::media::derive_direct_playable(Some(s)) {
                Some(true) => 1,
                Some(false) => 2,
                None => 0,
            },
            None => 0,
        };
        let mut row = crate::ohc::OhcItem {
            episode_index: byte_items.len() as u32,
            season: inp.season.unwrap_or(-1) as i16,
            episode_no: inp.episode.unwrap_or(-1) as i16,
            episode_part: 0,
            container_format: container,
            video_codec: ohc_video_codec(get_str("codec")),
            audio_codec: ohc_audio_codec(audio),
            video_profile: ohc_video_profile(get_str("profile")),
            pixel_format: ohc_pixel_format(get_str("pixFmt")),
            bit_depth: fmt
                .and_then(|v| v.get("bitDepth"))
                .and_then(|x| x.as_i64())
                .unwrap_or(0) as u8,
            channels: fmt
                .and_then(|v| v.get("audioChannels"))
                .and_then(|x| x.as_i64())
                .unwrap_or(0) as u8,
            base: 0,
            total: 0,
            duration_ms,
            size_bytes: total as u64,
            width: fmt
                .and_then(|v| v.get("width"))
                .and_then(|x| x.as_i64())
                .unwrap_or(it.width.unwrap_or(0) as i64)
                .max(0) as u16,
            height: fmt
                .and_then(|v| v.get("height"))
                .and_then(|x| x.as_i64())
                .unwrap_or(0)
                .max(0) as u16,
            sample_rate_hz: 0,
            bitrate_kbps: fmt
                .and_then(|v| v.get("bitrate"))
                .and_then(|x| x.as_i64())
                .unwrap_or(0)
                .max(0) as u32
                / 1000,
            playable,
            seekable: ohc_seekable(&payload, container),
            audio_risk: ohc_audio_risk(audio),
            payload_hash: 0,
            payload,
        };
        // ffprobe 摘要当前不含采样率；有值时才写，绝不猜。
        if let Some(sr) = fmt
            .and_then(|v| v.get("sampleRate"))
            .and_then(|x| x.as_i64())
        {
            row.sample_rate_hz = sr.max(0) as u32;
        }
        // BUG-1208：记录归属（episode_index = 该源在合集内的集序，与 row 一致）。
        membership.push((inp.item_id, row.episode_index));
        byte_items.push(row);
    }

    let bytes = crate::ohc::build_ohc_bytes(&byte_items)
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.as_str()))?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = ohc_dir.join(format!("{id}.ohc"));
    let tmp = ohc_dir.join(format!("{id}.ohc.tmp"));
    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    tokio::fs::rename(&tmp, &path)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // BUG-1208：文件已落盘，登记每个源条目的归属事实（详情/列表标记的判据）。
    // 归属登记失败如实报错——不允许「文件存在但详情页查不到归属」的静默态。
    for (item_id, episode_index) in &membership {
        st.store
            .record_ohc_membership(*item_id, &id, *episode_index as i64)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    }
    Ok(Json(serde_json::json!({ "id": id, "path": path.to_string_lossy() })))
}

/// `GET /ohc/meta?id=<id>` — 首字节分流：0x7B 走 schema=2 兼容读，magic 走 schema=3。
/// schema=3 只返回技术字段，不返回 title/source/note/file（BUG-1196 / M12）。
pub async fn get_ohc_meta(
    State(st): State<Arc<AppState>>,
    axum::extract::Query(q): axum::extract::Query<OhcMetaQuery>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let (_path, raw) = read_ohc_bytes(&st, &q.id).await?;
    if raw.first() == Some(&0x7B) {
        let manifest = read_ohc_manifest(&st, &q.id).await?;
        return Ok(Json(serde_json::json!({
            "id": q.id,
            "schema": manifest.schema,
            "title": manifest.title,
            "createdAt": manifest.created_at,
            "items": manifest.items,
        })));
    }
    let c = crate::ohc::parse_ohc_bytes(&raw)
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.as_str()))?;
    Ok(Json(ohc_meta_json_schema3(&q.id, &c)))
}

/// `GET /ohc/segment/:id/:n` — 第 n 集 206 Range 直投（复用 `serve_local_subrange`）。
/// schema=3 目标恒为 `.ohc` 自身；schema=2 兼容读才解析外部 `file`。
pub async fn get_ohc_segment(
    State(st): State<Arc<AppState>>,
    axum::extract::Path((id, n)): axum::extract::Path<(String, usize)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let (path, raw) = read_ohc_bytes(&st, &id).await?;
    let path_str = path.to_string_lossy().to_string();
    if raw.first() != Some(&0x7B) {
        let c = crate::ohc::parse_ohc_bytes(&raw)
            .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e.as_str()))?;
        let it = c
            .items
            .get(n)
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "segment index out of range"))?;
        return serve_local_subrange(
            &path_str,
            it.base,
            it.total,
            Some("video"),
            None,
            &headers,
            None,
        )
        .await;
    }
    let manifest = read_ohc_manifest(&st, &id).await?;
    let item = manifest
        .items
        .get(n)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "segment index out of range"))?;
    let lib_root = st.store.library_root().await;
    let abs = crate::cache::resolve_item_path(&lib_root, &item.file);
    let legacy_str = abs.to_str().unwrap_or(item.file.as_str());
    serve_local_subrange(
        legacy_str,
        item.base,
        item.total,
        Some("video"),
        None,
        &headers,
        None,
    )
    .await
}

#[derive(serde::Deserialize)]
pub struct OhcMetaQuery {
    id: String,
}

async fn read_ohc_manifest(st: &Arc<AppState>, id: &str) -> Result<OhcManifest, ApiError> {
    validate_ohc_id(id)?;
    let ohc_dir = st.store.download_root().await.join(".ohc");
    let path = ohc_dir.join(format!("{id}.ohc"));
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "ohc not found"))?;
    let m: OhcManifest = serde_json::from_str(&raw)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if m.schema != 2 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "unsupported ohc schema (expected 2)",
        ));
    }
    Ok(m)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchTranscodeQueueReq {
    /// `"auto"`（默认：NVENC 命中 → 硬件 2 并行 + 软件 1）或 `1..=4`（全局限量）。
    concurrency: serde_json::Value,
}

/// `GET /api/media/transcode/queue` — 队列并发配置读取（BUG-756 徽标真源）。
///
/// 读端点只读：不触发调度、不改设置。`concurrency` 是设置原值（`auto` 或 `1..=4`），
/// `hwLimit`/`swLimit` 是当前生效的资源类上限（auto 时由 NVENC 探测推测）。
pub async fn get_transcode_queue(State(st): State<Arc<AppState>>) -> Json<serde_json::Value> {
    let c = crate::transcode::queue_config(&st).await;
    Json(serde_json::json!({
        "concurrency": c.concurrency,
        "hwLimit": c.hw_limit,
        "swLimit": c.sw_limit,
    }))
}

/// `PATCH /api/media/transcode/queue` — 队列并发配置（BUG-759/P0，裁定③）。
pub async fn patch_transcode_queue(
    State(st): State<Arc<AppState>>,
    Json(body): Json<PatchTranscodeQueueReq>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let v = &body.concurrency;
    let value = if v == "auto" || v.as_str() == Some("auto") {
        "auto".to_string()
    } else if let Some(n) = v.as_u64() {
        if !(1..=4).contains(&n) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "concurrency must be \"auto\" or 1..=4",
            ));
        }
        n.to_string()
    } else {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "concurrency must be \"auto\" or 1..=4",
        ));
    };
    st.store
        .set_setting(crate::transcode::SET_CONCURRENCY, &value)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("persist: {e}")))?;
    st.push_log(&format!("/api/media/transcode/queue concurrency={value}"));
    Ok(Json(serde_json::json!({ "concurrency": value })))
}

#[allow(clippy::too_many_arguments)]
/// `POST /api/media/items/:id/cache-status`（BUG-837）：播放路径的状态持久化落点。
///
/// 「视频整段放完仍显示未缓存」的根因是播放完成与任何写入**零联动**（媒体表压根
/// 没有持久状态列）。本端点把播放事实写进 `media_item.cache_status`（派生链的
/// 第 5 个真源）：body `{ "status": "played" }`（整段播放完成）或 `"cached"`
/// （字节完整在盘）。非法值 422 —— 一动词一端点，自由文本不进状态列。
pub async fn set_item_cache_status_route(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let status = body
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("played");
    if !matches!(status, "played" | "cached") {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "cache status must be 'played' or 'cached'",
        ));
    }
    st.store
        .set_item_cache_status(id, status)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(serde_json::json!({ "id": id, "cacheStatus": status })))
}

/// `POST /api/media/items/:id/stream/reset`（BUG-637）：**重建缓存**。
///
/// 语义只有一件事：把这条内容的转码产物清干净，让下一次播放从零开始。
///   · 删 `<content_key>*` 的代理与 `.part`（同一内容多源共享 key ⇒ 一起清）；
///   · 删失败标记 —— 否则标记还在，详情页会继续显示「转码失败」；
///   · 不触发转码本身：什么时候烤由播放/详情页决定（动词单一，不夹带副作用）。
///
/// 幂等：没有产物可删时返回 `cleared: 0`，不报错（重复点「重建」不应变成 500）。
pub async fn media_item_stream_reset(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, ApiError> {
    let item = st
        .store
        .get_media_item(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "media item not found"))?;
    let proxy_dir = st.store.proxy_dir().await;
    let content_key = proxy_content_key(item.content_hash.as_deref(), id);
    let mut cleared = 0usize;
    if let Ok(mut rd) = tokio::fs::read_dir(&proxy_dir).await {
        while let Ok(Some(ent)) = rd.next_entry().await {
            let name = ent.file_name().to_string_lossy().to_string();
            // 只认**同一 key 的产物**：名字形如 `<key>-<fp>.mp4` / `<key>-speed-<n>-<fp>.mp4`
            // / `<key>.failed.json`。分隔符必须跟着，避免 key 恰为另一个 key 的前缀时误删。
            let rest = name.strip_prefix(content_key.as_str());
            let same_key = matches!(rest, Some(r) if r.starts_with('-') || r.starts_with('.'));
            if !same_key {
                continue;
            }
            if tokio::fs::remove_file(ent.path()).await.is_ok() {
                cleared += 1;
            }
        }
    }
    clear_transcode_failure(&proxy_dir, &content_key).await;
    tracing::info!(target: "orig_tg::transcode", "item {id}: proxy reset by user ({cleared} artifact(s))");
    Ok(Json(
        serde_json::json!({ "cleared": cleared, "contentKey": content_key }),
    ))
}

pub async fn transcode_pump(
    ffmpeg: PathBuf,
    src: PathBuf,
    part_p: PathBuf,
    final_p: PathBuf,
    key: TranscodeKey,
    speed_hundredths: Option<u16>,
    start_secs: Option<f64>,
    mut slot: Option<TranscodeSlot>,
    done_tx: tokio::sync::watch::Sender<bool>,
    resp_tx: tokio::sync::mpsc::Sender<Result<axum::body::Bytes, std::io::Error>>,
    // `true` = 把字节同时投递给客户端（播放冷转码）；`false` = 仅落盘（后台预烤
    // BUG-580：无客户端消费，绝不能把 `resp_tx` 发送失败当 `client_gone` 处理）。
    deliver: bool,
    // BUG-851：是否把产物写成正式代理（`.part` → rename）。此前由 `start_secs.is_none()`
    // 隐式推导，导致「锚点流」是唯一的 live-only 形态；播放为了不等烘焙而起的
    // live-only 流同样 `start_secs = None`，会去抢同一个 `.part` ⇒ 必须显式区分。
    //
    // `mut`：拿不到后台槽时前台会**降级为 live-only**（见下方闸门），降级必须让
    // 本函数内所有 `persist` 判断同步为假（不写 `.part`、不做 rename）。
    mut persist: bool,
    cfg: FfmpegConfig,
    // 代理缓存磁盘预算（BUG-579 ELT-T05：原为 env 专供，现随设置链快照注入）。
    proxy_max_bytes: u64,
) {
    let id = key.item_id;
    // BUG-637：失败留痕的落点与身份（同一条内容多源共享 key ⇒ 标记也共享）。
    let content_key = key.content_key.clone();
    let fail_dir = part_p.parent().map(|p| p.to_path_buf());
    // BUG-844：后台预烤先过引擎侧优先级闸门；**前台播放（deliver=true）绝不排队**。
    // 守卫活到函数结束，且声明在 `_transcode_permit` 之前 ⇒ Drop 逆序先归还 permit
    // 再归还名额，不会出现「名额已还、槽还占着」的超额准入。
    let _bake_admission: Option<BakeAdmissionGuard> = if !deliver {
        Some(background_bake_admission(id).await)
    } else {
        None
    };
    // BUG-780：所有 ffmpeg 派发（含锚点直播流 persist=false）都必须过并发闸门，
    // 且**前台直播流与后台预烤分池**（见 `live_slots` / `transcode_slots` 的文档）。
    // permit 活到函数结束，任何 return/drop 都归还；放在 create_dir_all / spawn 之前。
    //
    // BUG-851（第二段）：**前台播放绝不排队等后台烘焙**。
    // `transcode_concurrency_limit()` = 核数/8 夹在 1..=2 ⇒ 本机 20 逻辑核也只有 2 槽。
    // 后台自愈/预烤占满这 2 槽时，`acquire().await` 会**无限期挂住**：实测第三个冷条目
    // 请求拿到 200 + `x-orig-stream: live` 响应头（41ms），随后 25 s 零字节、日志里连
    // `ffmpeg spawned` 都没有 —— 用户侧就是「点开一集永远黑屏」，且完全不可诊断。
    // 现在前台最多等 [`FRONT_SLOT_BUDGET`]（覆盖烘焙刚要收尾的窗口），超时改走
    // live-only：不落盘、不占后台槽，后台那两条继续烤，烤好后下次请求自然走 `.part`。
    let _transcode_permit: Option<tokio::sync::SemaphorePermit<'static>> = if !persist {
        live_slots().acquire().await.ok()
    } else {
        match tokio::time::timeout(FRONT_SLOT_BUDGET, transcode_slots().acquire()).await {
            Ok(Ok(p)) => Some(p),
            _ => {
                if deliver {
                    tracing::warn!(
                        target: "orig_tg::transcode",
                        "item {id}: all {} transcode slots are held by background bakes; \
                         playing a live-only stream instead of queueing behind them (BUG-851)",
                        transcode_concurrency_limit()
                    );
                    persist = false;
                    live_slots().acquire().await.ok()
                } else {
                    // 后台烘焙本来就没有人在等，可以无限排队。
                    transcode_slots().acquire().await.ok()
                }
            }
        }
    };
    let mut finish = |completed: bool| {
        // BUG-288：出表交给守卫（`disarm` = 显式出表，之后 `Drop` 不再重复 remove）。
        // 守卫为 `None` ⇒ 锚点流没占过坑，绝不能把（可能属于别人的）同键条目顶掉。
        if let Some(slot) = slot.as_mut() {
            slot.disarm();
        }
        // 唤醒等待者（drop done_tx 兜底：panic 路径也会关闭 watch）。
        let _ = done_tx.send(completed);
    };

    // BUG-780：排队等 permit 期间客户端可能已经走了（连点 seek / 关掉播放页）。
    // 此时拿到 permit 立刻 spawn 等于白开一路 ffmpeg —— 先问投递通道是否已关。
    // 只对 `deliver=true`（冷转码推流）生效：`deliver=false`（后台预烤）的接收端
    // 在 spawn 前就被主动丢弃，`is_closed()` 恒为 true，不能当断连判据。
    if deliver && resp_tx.is_closed() {
        tracing::info!(target: "orig_tg::transcode", "item {id}: client gone while queued, skip spawn");
        finish(false);
        return;
    }

    if let Some(parent) = part_p.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            tracing::error!(target: "orig_tg::transcode", "item {id}: create proxy dir failed: {e}");
            // BUG-653：这类失败此前**连标记都不写**（只 finish 就返回）⇒ 界面上完全
            // 不可见，重试也无从谈起。写不了标记是磁盘本身有问题，尽力而为。
            if let Some(dir) = fail_dir.as_deref() {
                record_transcode_failure(
                    dir,
                    &content_key,
                    id,
                    &format!("create proxy dir failed: {e}"),
                )
                .await;
            }
            finish(false);
            return;
        }
    }

    // BUG-716：硬解/硬编失败必须**回落软解重试一次**（§2.5.4 硬约束 —— `FfmpegConfig::fallback`
    // 此前只有定义与单测、零生产调用点）。重试在**同一响应内**进行（等待者还挂在 watch 上，
    // 重试成功 ⇒ 用户无感）；且只在**尚未向客户端投出任何字节**时发生 —— 已经开播的流不能
    // 中途换参数，只能如实报错（C2）。只回落一次，不软硬交替（C4）。
    let mut cfg_cur = cfg;
    let mut fallback_left = true;
    let completed = loop {
        let out = transcode_run_once(
            &ffmpeg,
            &src,
            &part_p,
            &final_p,
            &key,
            speed_hundredths,
            start_secs,
            deliver,
            // BUG-851：落盘责任由**上层**决定（前台降级时已置 false），不能再由
            // run_once 拿 `start_secs.is_none()` 自己推 —— 两者会打架：日志写着
            // 「live-only」却仍在写 `.part`，与后台烘焙共写同一文件。
            persist,
            &cfg_cur,
            proxy_max_bytes,
            &resp_tx,
        )
        .await;
        // hw_failed 已在 is_hw_failure 内部确认「确有硬解/硬编配置」，
        // 此处不再叠加 is_software()（它只看 hwaccel，会漏掉纯硬编配置）。
        // BUG-865：`delivered_any` 现在是「实质媒体字节已投出」，仅发过 init segment
        // （801B `moov`）不再阻断回落 —— 否则同一集的成败取决于失败与 init 的毫秒级先后。
        let can_fallback = out.hw_failed && !out.delivered_any && fallback_left;
        if can_fallback {
            fallback_left = false;
            // C3：回落必须留痕（日志）；成功路径随后由 run_once 撤销失败标记，
            // 用户侧表现为「重试成功、正常出流」。
            tracing::warn!(
                target: "orig_tg::transcode",
                "item {id}: hardware transcode failed before any media byte was delivered (an fMP4 init segment may already have been sent, BUG-865); retrying once with software fallback"
            );
            cfg_cur = cfg_cur.fallback();
            continue;
        }
        if out.hw_failed && !fallback_left {
            // C3：软解重试也失败 ⇒ 失败标记的 reason 覆盖为明确注明「已回落软解
            // 重试仍失败」的条目（attempts 同步累加，退避阶梯继续按真实次数走）。
            if let Some(dir) = fail_dir.as_deref() {
                record_transcode_failure(
                    dir,
                    &content_key,
                    id,
                    &format!(
                        "software fallback retry also failed after hardware attempt (item {id})"
                    ),
                )
                .await;
            }
        }
        break out.completed;
    };
    finish(completed);
}

/// 一次转码尝试的产出（BUG-716：提取自 `transcode_pump` 执行段，便于外层按判据回落重试）。
pub struct TranscodeRunOutcome {
    completed: bool,
    /// 本次尝试是否已把任何字节投递给客户端（C2：投过字节就不能再回落重试）。
    delivered_any: bool,
    /// 失败原因指向硬解/硬编（C1：只有这类失败才值得回落软解）。
    hw_failed: bool,
}

/// BUG-865：判定「已向客户端投出实质媒体」的字节下限。
///
/// fMP4 的 init segment（`moov`）实测 801B，不含任何帧；只有累计到这个量级才
/// 可能含帧。与 `mdat` 检测互为兜底 —— 大关键帧走字节量，小分片走 box 标记。
const MEDIA_DELIVERY_MIN_BYTES: usize = 4 * 1024;

/// BUG-865：是否已可判定「客户端真的开播了」。
///
/// 取「`mdat` 已出现」或「累计字节达下限」二者之一 —— 任一成立即不可回落。
fn counts_as_delivered(delivered_bytes: usize, mdat_seen: bool) -> bool {
    mdat_seen || delivered_bytes >= MEDIA_DELIVERY_MIN_BYTES
}

/// 当前块（含与上一块末尾 3 字节的边界）里是否出现 fMP4 的 `mdat` box。
fn chunk_has_mdat(prev_tail: &[u8; 3], chunk: &[u8]) -> bool {
    const PAT: &[u8] = b"mdat";
    if chunk.windows(4).any(|w| w == PAT) {
        return true;
    }
    // 跨块：`mdat` 最多跨 3 字节边界 ⇒ 只需 tail 的 3 字节 + 本块前 3 字节。
    let mut joined = [0u8; 6];
    joined[..3].copy_from_slice(prev_tail);
    let n = chunk.len().min(3);
    joined[3..3 + n].copy_from_slice(&chunk[..n]);
    joined[..3 + n].windows(4).any(|w| w == PAT)
}

/// 记住本块末尾 3 字节，供下一块做跨边界 `mdat` 匹配。
fn note_tail(tail: &mut [u8; 3], chunk: &[u8]) {
    if chunk.len() >= 3 {
        tail.copy_from_slice(&chunk[chunk.len() - 3..]);
    } else {
        tail.copy_within(chunk.len().., 0);
        tail[3 - chunk.len()..].copy_from_slice(chunk);
    }
}

/// stderr 尾部是否指向硬解/硬编失败（C1）。
///
/// 注意不能用 `FfmpegConfig::is_software()` 作前置：它只看 `hwaccel`，
/// 「软解 + 硬编（如 nvenc）」的配置会被误判成软 ⇒ 硬编失败永不回落
/// （BUG-716 单测抓到的正是这个错配）。这里以「既无硬解也无硬编」为软。
fn is_hw_failure(cfg: &FfmpegConfig, reason: &str) -> bool {
    if cfg.hwaccel.is_none() && cfg.hw_encoder.is_none() {
        return false;
    }
    const NEEDLES: [&str; 12] = [
        "hwaccel",
        "nvenc",
        "nvidia",
        "qsv",
        "amf",
        "vaapi",
        "d3d11va",
        "dxva2",
        "cuvid",
        "videotoolbox",
        "opening encoder",
        "initializing output stream",
    ];
    let low = reason.to_ascii_lowercase();
    NEEDLES.iter().any(|n| low.contains(n))
}

#[allow(clippy::too_many_arguments)]
/// BUG-820：播放侧活动 ffmpeg 注册表 —— `/stream` 每一路 spawn 的进程在此留痕
/// （item / pid / 烤制还是实时 / 锚点 / 倍速 / 线程预算 / 起始时刻），
/// `GET /api/media/transcode/active` 读出。回答用户反复要的「后台转码在转哪个、
/// 有几路、在干什么」—— 此前这些进程不进任何表，唯一痕迹是日志行。
///
/// 注销是 RAII：`ActiveFfmpegGuard` 随 `transcode_run_once` 的任何退出路径
/// （自然 EOF / 僵死中止 / live-only 断连收杀 / spawn 后异常）drop 即 retain 移除，
/// 不依赖每个 return 点手动清理。
#[derive(Clone, serde::Serialize)]
pub struct ActiveFfmpegJob {
    pid: u32,
    item_id: i64,
    /// true = persist 烤制（落盘代理，断连续写）；false = live-only（锚点/实时流，断连即杀）
    persist: bool,
    anchor_secs: Option<f64>,
    speed_hundredths: Option<u16>,
    threads: usize,
    started_at: i64,
    /// BUG-838：本路 ffmpeg 正在读写的产物文件（persist=成品代理；live-only=`.part`）。
    /// `GET /api/media/transcode/active` 随快照下发，状态底栏「正在播放的文件」直接取用；
    /// 前端只透传不编造路径。
    file: Option<String>,
}

fn active_ffmpeg_slots() -> &'static std::sync::Mutex<Vec<ActiveFfmpegJob>> {
    static S: std::sync::OnceLock<std::sync::Mutex<Vec<ActiveFfmpegJob>>> = std::sync::OnceLock::new();
    S.get_or_init(|| std::sync::Mutex::new(Vec::new()))
}

fn unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn active_ffmpeg_register(job: ActiveFfmpegJob) -> ActiveFfmpegGuard {
    active_ffmpeg_slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(job.clone());
    ActiveFfmpegGuard(job.pid)
}

pub struct ActiveFfmpegGuard(u32);

impl Drop for ActiveFfmpegGuard {
    fn drop(&mut self) {
        active_ffmpeg_slots()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|j| j.pid != self.0);
    }
}

/// BUG-820：`GET /api/media/transcode/active` —— 播放侧活动 ffmpeg 快照（只读实时表）。
/// 与 `/transcode/jobs`（格式转换插件队列，落库持久）不同源：这是进程注册表。
pub async fn get_transcode_active() -> Json<serde_json::Value> {
    let jobs = active_ffmpeg_slots()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Json(json!({ "jobs": jobs, "count": jobs.len() }))
}

/// BUG-847：`GET /api/media/proxy/budget` —— 代理磁盘预算盘面（只读）。
///
/// **成品与在途分开报**：界面「缓存占用」与 `?probe=1` 的「正在生成」必须来自同一
/// 处，否则又会出现「界面说满了、引擎说还能烤」。`verdict` 直接回答现在能不能再开
/// 一次落盘烤制（`ok` / `evict` 逐旧后再说 / `deny` 在途已占满）。
pub async fn get_proxy_budget(State(st): State<Arc<AppState>>) -> Json<serde_json::Value> {
    let dir = st.store.proxy_dir().await;
    let max = read_ffmpeg_settings(&st.store).await.proxy_max_bytes;
    let scan_dir = dir.clone();
    let usage = tokio::task::spawn_blocking(move || scan_proxy_usage(&scan_dir, max))
        .await
        .unwrap_or(ProxyUsage {
            finished_bytes: 0,
            finished_files: 0,
            inflight_disk_bytes: 0,
            inflight_files: 0,
            evictable_bytes: 0,
            max_bytes: max,
        });
    let live = proxy_inflight_bytes();
    let inflight = usage.inflight_disk_bytes.max(live);
    let verdict = budget_verdict(usage.finished_bytes, inflight, usage.max_bytes);
    let used_pct = if usage.max_bytes == 0 {
        0.0
    } else {
        (usage.total_bytes() as f64) * 100.0 / (usage.max_bytes as f64)
    };
    Json(json!({
        "max_bytes": usage.max_bytes,
        "finished_bytes": usage.finished_bytes,
        "finished_files": usage.finished_files,
        "inflight_disk_bytes": usage.inflight_disk_bytes,
        "inflight_files": usage.inflight_files,
        "inflight_live_bytes": live,
        "evictable_bytes": usage.evictable_bytes,
        "total_bytes": usage.total_bytes(),
        "used_pct": used_pct,
        "verdict": match verdict {
            BudgetVerdict::Ok => "ok",
            BudgetVerdict::EvictThenBake => "evict",
            BudgetVerdict::Deny => "deny",
        },
    }))
}

pub async fn transcode_run_once(
    ffmpeg: &std::path::Path,
    src: &std::path::Path,
    part_p: &std::path::Path,
    final_p: &std::path::Path,
    key: &TranscodeKey,
    speed_hundredths: Option<u16>,
    start_secs: Option<f64>,
    deliver: bool,
    // 是否把产物写成正式代理。**由调用方显式给定**（BUG-851）：前台因「后台槽占满」
    // 降级时上层已置 false，若这里再用 `start_secs.is_none()` 推导，就会一边声称
    // live-only、一边继续写 `.part`，与后台烘焙同写一个文件（截断 + 抢 rename）。
    persist: bool,
    cfg: &FfmpegConfig,
    proxy_max_bytes: u64,
    resp_tx: &tokio::sync::mpsc::Sender<Result<axum::body::Bytes, std::io::Error>>,
) -> TranscodeRunOutcome {
    let id = key.item_id;
    let mut persist = persist;
    let content_key = key.content_key.clone();
    let fail_dir = part_p.parent().map(|p| p.to_path_buf());
    // BUG-847 准入闸：成品 + 在途已占满预算 ⇒ 本次**不落盘**，退化为 live-only。
    // 播放照常出流，被约束的只有 `.part` 写入 —— 这正是「一下就没有缓存空间」的
    // 直接成因：旧实现只数成品，在途写多少都不设上限。
    if persist && !proxy_budget_allows_bake(fail_dir.as_deref(), proxy_max_bytes).await {
        tracing::warn!(
            target: "orig_tg::transcode",
            "item {id}: proxy budget exhausted (finished + in-flight >= {} bytes); degrading to live-only, no .part",
            proxy_max_bytes
        );
        persist = false;
    }
    // BUG-780：单路线程预算（见 `transcode_threads_per_job`）。
    let job_threads = transcode_threads_per_job();
    // BUG-716（C2）：是否已向客户端投出**实质媒体字节** —— 投过 ⇒ 本次响应不能再回落重试。
    //
    // BUG-865：判据曾是「投出任意字节」，但 fMP4 的 init segment（`moov`，实测 801B）
    // 不含任何帧，硬解若在吐出 init 之后立刻失败，就会把「已投出 init」算成「已开播」
    // ⇒ 拒绝回落软解 ⇒ 客户端拿到一条永远没有画面的流；同一集换个时序（失败早于
    // init）又能自动重试成功。行为取决于毫秒级时序 = 不确定。
    // 现判据：累计 >= `MEDIA_DELIVERY_MIN_BYTES` **或** 已见到 `mdat` box（真正的
    // 媒体样本），才算「已开播」。仅发过 init 仍允许回落重试（重发 init 由客户端
    // 自行重置，代价远小于永久黑屏）。
    let mut delivered_bytes: usize = 0;
    let mut mdat_seen = false;
    let mut delivered_tail = [0u8; 3];
    let mut delivered_any = false;

    let mut command = tokio::process::Command::new(ffmpeg);
    // BUG-226：`-ss` 必须放在 `-i` **之前**（输入侧快 seek）；输出时间轴由
    // `setpts=PTS-STARTPTS` 归零，从锚点起算。
    if let Some(t) = start_secs {
        tracing::info!(target: "orig_tg::transcode", "item {id}: anchored live stream from {t:.3}s (not persisted)");
        command.arg("-ss").arg(format!("{t:.3}"));
    }
    // §2.5.7：输入侧硬件加速参数（软件解码时为空 `Vec`，逐字兼容现状）。
    // 必须放在 `-i` **之前**，否则 ffmpeg 拒绝。
    command.args(cfg.input_args());
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        // BUG-780：`-filter_threads` 是**全局**选项（必须在第一个 `-i` 之前）。
        // `-threads` 是**流**选项，必须在输出侧（见下面 `-c:v` 之前）—— 放错位置
        // 只限到解码线程，编码器照样按核数开到底（实测：放输入侧 59 线程/900MB，
        // 放输出侧 35 线程/451MB）。
        "-filter_threads",
        "1",
        "-i",
        &src.to_string_lossy(),
        // 首条视频轨 + 首条音轨（无音轨不报错）；字幕/封面轨一律丢弃
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        // BUG-780：**单路编码线程上限**（不写时 libx264 按核数开到底，本机实测
        // 116 线程 / 937MB / 路，多路并发直接把系统压垮）。
        "-threads",
        &job_threads.to_string(),
    ]);
    // BUG-291：档位只在一处定义（`encode_profile_for`），代理文件名与下给 ffmpeg
    // 的 `-preset/-crf/-fpsmax` 同源，杜绝「文件名说一套、编码做一套」。
    let profile = encode_profile_for(speed_hundredths);
    let preset = profile.preset;
    let crf = profile.crf.to_string();
    let fpsmax = profile.fps.to_string();
    if let Some(speed) = speed_hundredths {
        // Retimestamp then sample CFR N fps; supports fractional speed, VFR and any source fps.
        //
        // BUG-223：**不传 `-r`**。`fps=N` 滤镜已把输出重采样为 CFR N，
        // 而下面无条件带的 `-fpsmax N` 与 `-r` 在同一条流上互斥
        // （ffmpeg: "Only one of -fpsmax and -r can be set for a stream."），
        // 两者同时出现会让 ffmpeg **拒绝打开输出文件** → 整条 FRC 流 0 字节，
        // 浏览器端表现为「切了倍速就再也出不了画面」。高倍速（≥3x）改用更低 fps
        // （见 `encode_profile`）以换取实时余量。
        let fps = profile.fps;
        command
            .arg("-vf")
            .arg(speed_video_filter(speed, fps))
            .arg("-af")
            .arg(atempo_filter(speed));
    }
    // 编码器（BUG-579 ELT-T05）：默认 libx264（§2.5.4 ② 现状行为）；
    // `ffmpeg.hwencode=on` 且探测到 H.264 硬编编码器时按后端给最小安全参数
    // （探测不到 ⇒ 保持软编——build_ffmpeg_config 已保证，绝不硬塞不存在的编码器）。
    match cfg.hw_encoder.as_deref() {
        Some("h264_nvenc") => {
            command.args(["-c:v", "h264_nvenc", "-preset", "p4", "-cq", crf.as_str(), "-b:v", "0"]);
        }
        Some("h264_qsv") => {
            command.args(["-c:v", "h264_qsv", "-global_quality", crf.as_str()]);
        }
        Some("h264_mf") => {
            command.args(["-c:v", "h264_mf"]);
        }
        Some("h264_amf") => {
            command.args(["-c:v", "h264_amf", "-quality", "balanced"]);
        }
        _ => {
            command.args(["-c:v", "libx264", "-preset", preset, "-crf", crf.as_str()]);
        }
    }
    command.args([
        "-pix_fmt",
        "yuv420p",
        // 兼容代理与 FRC 变体均限制输出视频最高 fps（与滤镜 fps 对齐）。
        "-fpsmax",
        fpsmax.as_str(),
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        // fMP4：空 moov 前置 → 浏览器不等整片转完即可开播
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-f",
        "mp4",
        "pipe:1",
    ]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // 响应通道断开时 drop child 会自动杀进程（kill_on_drop）
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW：sidecar 无控制台，防止每次转码弹黑窗
        command.creation_flags(0x0800_0000);
    }
    let mut child = match command.spawn() {
        Ok(c) => {
            // BUG-780：spawn 必须留痕（pid / 线程预算 / 前台还是后台 / 是否锚点）。
            // 用户报「ffmpeg 原因不明地爆炸」时，第一现场只能是这行日志。
            tracing::info!(
                target: "orig_tg::transcode",
                "item {id}: ffmpeg spawned pid={:?} threads={job_threads} persist={persist} anchor={:?}",
                c.id(),
                start_secs
            );
            c
        }
        Err(e) => {
            tracing::error!(target: "orig_tg::transcode", "item {id}: spawn ffmpeg failed: {e}");
            if let Some(dir) = fail_dir.as_deref() {
                record_transcode_failure(dir, &content_key, id, &format!("spawn ffmpeg failed: {e}"))
                    .await;
            }
            return TranscodeRunOutcome { completed: false, delivered_any, hw_failed: false };
        }
    };
    // 孤儿治理（BUG-812）：每路 ffmpeg 纳入独立收容 Job，返回 `JobGuard` 持有句柄。
    // 播放泵断连 / 任务结束时 Guard 随本函数作用域 drop ⇒ 关句柄回收；APP 退出同理。
    let _guard = orig_core::proc::attach_to_containment_job(&child);
    // BUG-820：spawn 成功即登记活动表 —— 本函数任何退出路径 drop 即注销（RAII）。
    let _active_ffmpeg_guard = child.id().map(|pid| {
        active_ffmpeg_register(ActiveFfmpegJob {
            pid,
            item_id: id,
            persist,
            anchor_secs: start_secs,
            speed_hundredths,
            threads: job_threads,
            started_at: unix_secs(),
            // BUG-838：persist=成品代理 final_p；live-only=在途 part_p。
            file: Some(if persist {
                final_p.display().to_string()
            } else {
                part_p.display().to_string()
            }),
        })
    });

    let mut stdout = child.stdout.take().expect("stdout was piped");
    // stderr 必须持续排干（管道写满会卡死 ffmpeg）。
    //
    // BUG-653：这里原来只把 stderr 写进 `tracing::warn` —— 日志会滚动，落在失败标记里的
    // 只有 `ffmpeg exited: exit status: 1`，等于「失败了但不知道为什么」。真正的错在
    // stderr 尾部（例如 `Invalid data found` / `Could not find codec`），所以把尾部
    // 缓进一个共享槽，进程非正常退出时把它写进失败记录。
    let stderr_tail: std::sync::Arc<std::sync::Mutex<String>> =
        std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let stderr_task = child.stderr.take().map(|stderr| {
        let sink = stderr_tail.clone();
        tokio::spawn(async move {
            let mut s = stderr;
            let mut buf = Vec::new();
            // 有界读取：stderr 只需要最后的错误摘要
            let _ = tokio::io::AsyncReadExt::take(&mut s, 8 * 1024)
                .read_to_end(&mut buf)
                .await;
            let msg = String::from_utf8_lossy(&buf);
            if let Ok(mut slot) = sink.lock() {
                *slot = msg.trim().to_string();
            }
            if !msg.trim().is_empty() {
                tracing::warn!(target: "orig_tg::transcode", "ffmpeg stderr: {}", msg.trim());
            }
        })
    });
    // `.part` 只为可缓存的正式代理而写；锚点 live-only 流不落盘。
    let mut file = if persist {
        match tokio::fs::File::create(&part_p).await {
            Ok(f) => Some(f),
            Err(e) => {
                tracing::error!(target: "orig_tg::transcode", "item {id}: create .part failed: {e}");
                // BUG-653：同上 —— 此前这类失败在界面上不存在。
                if let Some(dir) = fail_dir.as_deref() {
                    record_transcode_failure(
                        dir,
                        &content_key,
                        id,
                        &format!("create .part failed: {e}"),
                    )
                    .await;
                }
                return TranscodeRunOutcome { completed: false, delivered_any, hw_failed: false };
            }
        }
    } else {
        None
    };

    let mut buf = vec![0u8; 256 * 1024];
    let mut client_gone = false;
    // BUG-864 取证仪表：spawn → 首个 stdout 块的耗时。此前只有「spawn 了」和「consumer gone」
    // 两条日志，中间这 5–6 秒完全无痕，导致「首帧慢」只能在客户端侧猜。
    let spawn_at = std::time::Instant::now();
    let mut announced_first_chunk = false;
    // BUG-847：在途字节记账（RAII，任何退出路径都会扣回）+ 写入期预算检查游标。
    let mut inflight = InflightGuard::new();
    let mut written: u64 = 0;
    let mut next_budget_check: u64 = BUDGET_CHECK_STEP;
    let mut budget_exceeded = false;
    // C：单飞防饿死（**BUG-293 修正**）。原实现把「无进展」判定挂在**循环顶部**，而循环体
    // 会阻塞在 `stdout.read()` / `resp_tx.send()` 里 ⇒ 守卫**永远轮不到执行**：实测客户端停读后
    // ffmpeg 被反压顶到 **0% CPU**、`.part` 冻结 50 s 仍未触发（阈值 30 s），该 `(item, speed)`
    // 变体从此**永久卡死**，后续请求挂到 `wait_for_transcode` 的 600 s 才 503。
    // 现改为给**两处阻塞点各自加时限**，使「整轮无进展」必被检出：
    //   · `stdout.read` 超时 ⇒ ffmpeg 僵死（被反压顶住）⇒ 杀进程 + 清 `.part` + 出坑。
    //     不再依赖 `ever_read`：**从未产出任何字节**的僵死同样要清。
    //   · `resp_tx.send` 超时 ⇒ 客户端不再消费（停读 / 暂停）⇒ 判 `client_gone`：
    //     FRC 变体**继续**把 `.part` 写完落盘（保住可 seek 的代理），live-only（1x / 锚点）收尾。
    let stall_limit = std::time::Duration::from_secs(30);
    loop {
        let read = match tokio::time::timeout(stall_limit, stdout.read(&mut buf)).await {
            Ok(r) => r,
            Err(_) => {
                tracing::warn!(target: "orig_tg::transcode", "item {id}: no ffmpeg output for {:.1}s; aborting wedged transcode", stall_limit.as_secs_f32());
                let _ = child.kill().await;
                let _ = child.wait().await;
                if persist {
                    let _ = tokio::fs::remove_file(&part_p).await;
                }
                if let Some(dir) = fail_dir.as_deref() {
                    record_transcode_failure(
                        dir,
                        &content_key,
                        id,
                        &format!("ffmpeg produced no output for {:.0}s", stall_limit.as_secs_f32()),
                    )
                    .await;
                }
                // BUG-716：僵死中止不算硬解失败（可能是源/反压问题），如实返回；
                // 是否投递过字节如实带出（曾投过则外层不会回落重试）。
                return TranscodeRunOutcome {
                    completed: false,
                    delivered_any,
                    hw_failed: false,
                };
            }
        };
        match read {
            Ok(0) => break,
            Ok(n) => {
                if !announced_first_chunk {
                    announced_first_chunk = true;
                    tracing::info!(
                        target: "orig_tg::transcode",
                        "item {id}: first ffmpeg chunk {n}B after {}ms since spawn (deliver={deliver} persist={persist} start={start_secs:?})",
                        spawn_at.elapsed().as_millis()
                    );
                }
                use tokio::io::AsyncWriteExt;
                if let Some(file) = file.as_mut() {
                    if file.write_all(&buf[..n]).await.is_err() {
                        // 落盘失败不影响直播给客户端（例如磁盘满时至少本次能看完）
                        tracing::warn!(target: "orig_tg::transcode", "item {id}: write .part failed; proxy will be skipped");
                    } else if persist {
                        inflight.charge(n);
                        written = written.saturating_add(n as u64);
                        // BUG-847：写入期预算检查 —— 在途超预算即刻中止本路烤制，
                        // 不留「写满整片才发现超」的空转（旧实现只在 rename 后清算）。
                        if written >= next_budget_check {
                            next_budget_check = written.saturating_add(BUDGET_CHECK_STEP);
                            let live = proxy_inflight_bytes();
                            if live > proxy_max_bytes {
                                tracing::warn!(
                                    target: "orig_tg::transcode",
                                    "item {id}: in-flight proxy bytes {live} exceed budget {}; aborting this bake",
                                    proxy_max_bytes
                                );
                                budget_exceeded = true;
                                break;
                            }
                        }
                    }
                }
                if deliver && !client_gone {
                    // BUG-293：投递也必须有界 —— 客户端停读时不得让泵永久阻塞
                    // （否则泵停 ⇒ 不再排空 ffmpeg stdout ⇒ ffmpeg 被反压顶死）。
                    let sent = tokio::time::timeout(
                        stall_limit,
                        resp_tx.send(Ok(axum::body::Bytes::copy_from_slice(&buf[..n]))),
                    )
                    .await;
                    match sent {
                        // BUG-716（C2）/BUG-865：投递成功 ⇒ 记账；只有「实质媒体字节」
                        // 才算已开播（见 `delivered_any` 声明处）。
                        Ok(Ok(())) => {
                            delivered_bytes = delivered_bytes.saturating_add(n);
                            if !mdat_seen {
                                mdat_seen = chunk_has_mdat(&delivered_tail, &buf[..n]);
                                note_tail(&mut delivered_tail, &buf[..n]);
                            }
                            delivered_any = counts_as_delivered(delivered_bytes, mdat_seen);
                        }
                        _ => {
                        // BUG-819（2026-11-05，对 persist 烤制**接替** BUG-799 的
                        // 「无消费者 ⇒ 杀」裁定；live-only 锚点流维持原裁定）：
                        // 消费者断开 ⇒ persist 烤制**继续写完 .part**，仅停止投递。
                        // 接替原因（生产日志实锤）：BUG-799 的杀 + 播放器对直播流的
                        // 反复 abort/重开 Range 连接，让每一次烤制都从零重启且 .part
                        // 被删——单会话 144 次 persist spawn 只有 31 个代理产出，
                        // item 2065 重烤 50 次、2046 重烤 42 次、0 次完成 ⇒
                        // 「ffmpeg 启动了无数个、没有一个能播放、待优化永远卡着」。
                        // BUG-799 担心的堆积不可能复现：persist 泵被 TRANSCODE_SLOTS
                        // 并发闸（1-2）+ 单飞表（每键唯一）双重有界，且断连后的新
                        // 请求改由增长中的 .part 服务（serve_from_part）。
                        client_gone = true;
                        if !persist {
                            break;
                        }
                        tracing::info!(
                            target: "orig_tg::transcode",
                            "item {id}: consumer gone; persist bake keeps writing .part to completion"
                        );
                        }
                    }
                }
            }
            Err(e) => {
                tracing::error!(target: "orig_tg::transcode", "item {id}: read ffmpeg stdout failed: {e}");
                break;
            }
        }
    }

    // BUG-847：写入期预算硬中止 —— 杀进程、删半成品、**不记转码失败**
    // （这是主动取消，记失败会把这条内容永久钉成「转码失败」= 假警报）。
    if budget_exceeded {
        tracing::info!(
            target: "orig_tg::transcode",
            "item {id}: bake cancelled by proxy budget after {written} bytes; discarding .part"
        );
        let _ = child.kill().await;
        let _ = child.wait().await;
        if persist {
            let _ = tokio::fs::remove_file(&part_p).await;
        }
        return TranscodeRunOutcome { completed: false, delivered_any, hw_failed: false };
    }
    // 字节已全部写完：从「在途」转为「成品」（下方 rename 成功才算成品），先把账做平，
    // 免得后续 `enforce_proxy_budget` 把同一批字节既算在途又算成品。
    inflight.release();

    let mut completed = false;
    // BUG-799/BUG-819：只有 **live-only（persist=false）** 在断连时就地收杀——
    // 锚点流与连接同生共死，没有落盘价值。persist 烤制在循环内已改为断连续写
    // （见投递分支注释），走到这里意味着 ffmpeg 自然 EOF，走下方正常收尾改名。
    if client_gone && !persist {
        // BUG-819：这条路径此前完全静默（kill 无日志）——「后台 ffmpeg 不知道在
        // 干什么」的直接原因之一。现在留痕：谁被取消、.part 清理与否。
        tracing::info!(
            target: "orig_tg::transcode",
            "item {id}: live-only stream cancelled by consumer disconnect; discarding .part"
        );
        let _ = child.kill().await;
        let _ = child.wait().await;
        if persist {
            let _ = tokio::fs::remove_file(part_p).await;
        }
        // BUG-799：主动取消不是转码失败，也不回落重试。
        return TranscodeRunOutcome { completed: false, delivered_any, hw_failed: false };
    }
    drop(stdout); // 关闭管道让 ffmpeg 收到 EOF、自然退出
    match child.wait().await {
            Ok(s) if s.success() => {
                if let Some(dir) = fail_dir.as_deref() {
                    // 成功即撤销失败标记：旧标记若不撤，一次偶发失败会把这条内容
                    // 永久钉在「转码失败」，比没有标记更糟（那是假警报）。
                    clear_transcode_failure(dir, &content_key).await;
                }
                if persist && tokio::fs::rename(part_p, final_p).await.is_ok() {
                    completed = true;
                    tracing::info!(target: "orig_tg::transcode", "item {id}: proxy ready at {}", final_p.display());
                    // 落盘后立刻清算代理缓存磁盘预算（在 blocking 线程跑，不拖慢收尾）。
                    if let Some(dir) = final_p.parent().map(|p| p.to_path_buf()) {
                        let live_inflight = proxy_inflight_bytes();
                        let _ = tokio::task::spawn_blocking(move || {
                            enforce_proxy_budget(&dir, id, proxy_max_bytes, live_inflight)
                        })
                        .await;
                    }
                }
                TranscodeRunOutcome { completed, delivered_any, hw_failed: false }
            }
            Ok(s) => {
                tracing::warn!(target: "orig_tg::transcode", "item {id}: transcode failed: {s}");
                if persist {
                    let _ = tokio::fs::remove_file(&part_p).await;
                }
                // BUG-653：等 stderr 排干（进程已退出，最多再等 500ms），把真正的错
                // 取出来 —— 只记退出码等于「失败了但不知道原因」。
                if let Some(t) = stderr_task {
                    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), t).await;
                }
                let tail = stderr_tail
                    .lock()
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                let reason = if tail.is_empty() {
                    format!("ffmpeg exited: {s}")
                } else {
                    format!("ffmpeg exited: {s} :: {tail}")
                };
                if let Some(dir) = fail_dir.as_deref() {
                    record_transcode_failure(dir, &content_key, id, &reason).await;
                }
                TranscodeRunOutcome {
                    completed: false,
                    delivered_any,
                    hw_failed: is_hw_failure(cfg, &reason),
                }
            }
            Err(e) => {
                tracing::error!(target: "orig_tg::transcode", "item {id}: wait ffmpeg failed: {e}");
                if persist {
                    let _ = tokio::fs::remove_file(part_p).await;
                }
                if let Some(dir) = fail_dir.as_deref() {
                    record_transcode_failure(dir, &content_key, id, &format!("wait ffmpeg failed: {e}"))
                        .await;
                }
                TranscodeRunOutcome { completed: false, delivered_any, hw_failed: false }
            }
        }
}

/// 在途代理字节：本进程所有正在写 `.part` 的烤制之和（BUG-847）。
///
/// 预算此前只数成品 `*.mp4`，在途 `.part` 完全无界 —— 生产日志里 144 次 ffmpeg
/// spawn 只落下 31 个成品时，磁盘上堆的正是这些没人清算的在途字节。
static PROXY_INFLIGHT_BYTES: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// 在途字节当前读数（只读，供端点与准入闸使用）。
pub(crate) fn proxy_inflight_bytes() -> u64 {
    PROXY_INFLIGHT_BYTES.load(std::sync::atomic::Ordering::Relaxed)
}

/// RAII 在途计数器：泵的**任一**退出方式（EOF / 断连被杀 / 停滞超时 / panic）
/// 都会把自己记入的字节扣回，杜绝「崩一次就把预算永久钉死」。
pub struct InflightGuard {
    charged: u64,
}

impl InflightGuard {
    fn new() -> Self {
        Self { charged: 0 }
    }

    /// 记入刚写进 `.part` 的字节数。
    fn charge(&mut self, n: usize) {
        if n == 0 {
            return;
        }
        let n = n as u64;
        self.charged = self.charged.saturating_add(n);
        PROXY_INFLIGHT_BYTES.fetch_add(n, std::sync::atomic::Ordering::Relaxed);
    }

    /// 字节已改名成正式代理（不再是在途），提前把账做平，别让 drop 再扣一次。
    fn release(&mut self) {
        if self.charged > 0 {
            PROXY_INFLIGHT_BYTES.fetch_sub(self.charged, std::sync::atomic::Ordering::Relaxed);
            self.charged = 0;
        }
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        self.release();
    }
}

/// 最短驻留：新代理 15 分钟内不逐。
///
/// 生产日志实锤（2026-11-05，BUG-819）：默认 2 GiB 下逐出的 33 个代理里 19 个
/// 随后被重烤（重烤又触发逐出）⇒ 无限打转（177 次 spawn / 31 个产出 / 82% 浪费）。
/// 15 分钟内的新代理删掉=保证重烤，预算暂时超额是有界的（受并发闸 1-2 限制），
/// 远比 thrash 便宜。
const EVICT_MIN_AGE: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// 写入期预算检查步长（BUG-847）：每写这么多字节复查一次在途总量。
///
/// 过密会把每 chunk 都变成一次原子读+比较（收益递减），过疏则超预算后还要空转
/// 一大段。8 MiB ≈ 一部 400 MiB 代理的 1/50，够快也够细。
const BUDGET_CHECK_STEP: u64 = 8 * 1024 * 1024;

/// 代理目录盘面快照（BUG-847）：成品与在途**分开数**。
///
/// `.part` 只统计、永不逐出 —— 删掉等于打断正在生成的代理（那正是 BUG-819 的
/// thrash 成因）。`evictable_bytes` 只数超过最短驻留守卫的成品，供准入闸判断
/// 「逐旧能不能腾出空间」，避免逐了又被重烤。
pub struct ProxyUsage {
    pub finished_bytes: u64,
    pub finished_files: usize,
    pub inflight_disk_bytes: u64,
    pub inflight_files: usize,
    pub evictable_bytes: u64,
    pub max_bytes: u64,
}

impl ProxyUsage {
    pub fn total_bytes(&self) -> u64 {
        self.finished_bytes.saturating_add(self.inflight_disk_bytes)
    }
}

/// 扫描代理目录（同步 IO，调用方负责放到 blocking 线程）。
pub(crate) fn scan_proxy_usage(dir: &std::path::Path, max_bytes: u64) -> ProxyUsage {
    let mut usage = ProxyUsage {
        finished_bytes: 0,
        finished_files: 0,
        inflight_disk_bytes: 0,
        inflight_files: 0,
        evictable_bytes: 0,
        max_bytes,
    };
    let read = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return usage,
    };
    for ent in read.flatten() {
        let p = ent.path();
        let ext = p.extension().and_then(|e| e.to_str());
        let Ok(meta) = ent.metadata() else { continue };
        let sz = meta.len();
        match ext {
            Some("mp4") => {
                usage.finished_bytes = usage.finished_bytes.saturating_add(sz);
                usage.finished_files += 1;
                let mt = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                if mt.elapsed().unwrap_or(std::time::Duration::ZERO) >= EVICT_MIN_AGE {
                    usage.evictable_bytes = usage.evictable_bytes.saturating_add(sz);
                }
            }
            Some("part") => {
                usage.inflight_disk_bytes = usage.inflight_disk_bytes.saturating_add(sz);
                usage.inflight_files += 1;
            }
            _ => {}
        }
    }
    usage
}

/// 准入裁决（BUG-847）：只回答「能不能再开一次落盘烤制」。
///
/// 成品占大头 ⇒ 先逐旧成品再烤；在途占大头 ⇒ **拒绝** —— 再开只会把在途堆得更高，
/// 正是用户看到的「一下就没有缓存空间了」。
#[derive(Debug, PartialEq, Eq)]
pub enum BudgetVerdict {
    /// 预算内，直接烤。
    Ok,
    /// 超预算但成品可回收：逐出后重判。
    EvictThenBake,
    /// 在途已占满：拒绝新的落盘烤制（播放仍可走 live-only）。
    Deny,
}

pub(crate) fn budget_verdict(finished: u64, inflight: u64, max: u64) -> BudgetVerdict {
    if finished.saturating_add(inflight) <= max {
        return BudgetVerdict::Ok;
    }
    // 成品本身已是超预算主因 ⇒ 逐旧有意义；否则（在途占大头）逐成品也腾不出来。
    if finished > max / 2 {
        BudgetVerdict::EvictThenBake
    } else {
        BudgetVerdict::Deny
    }
}

/// 准入闸：能否为 `dir` 再开一次落盘烤制。
///
/// 返回 `false` 时调用方必须**降级为 live-only**（照常给客户端出流，只是不落
/// `.part`）—— 播放体验不受预算约束，被约束的只有磁盘写入。
pub async fn proxy_budget_allows_bake(dir: Option<&std::path::Path>, max: u64) -> bool {
    let Some(dir) = dir else { return true };
    let dir = dir.to_path_buf();
    let scan_dir = dir.clone();
    let usage = match tokio::task::spawn_blocking(move || scan_proxy_usage(&scan_dir, max)).await {
        Ok(u) => u,
        // 扫不到目录（首次运行 / 权限）不阻塞播放。
        Err(_) => return true,
    };
    // 在途取「磁盘上的 .part」与「本进程实时计数」的较大者：前者含崩溃残留，
    // 后者含尚未 flush 的刚写入字节。
    let inflight = usage.inflight_disk_bytes.max(proxy_inflight_bytes());
    match budget_verdict(usage.finished_bytes, inflight, max) {
        BudgetVerdict::Ok => true,
        BudgetVerdict::Deny => false,
        BudgetVerdict::EvictThenBake => {
            let evict_dir = dir.clone();
            let _ = tokio::task::spawn_blocking(move || {
                enforce_proxy_budget(&evict_dir, 0, max, proxy_inflight_bytes())
            })
            .await;
            let after = scan_proxy_usage(&dir, max);
            budget_verdict(
                after.finished_bytes,
                after.inflight_disk_bytes.max(proxy_inflight_bytes()),
                max,
            ) == BudgetVerdict::Ok
        }
    }
}

/// 代理缓存磁盘预算（LRU 淘汰）。
///
/// 每次转码完成、正式代理改名落盘后调用一次，也在准入闸判定「逐旧能否腾出空间」
/// 时调用：扫描 `proxy_dir` 下所有已完成 `*.mp4`，若**成品 + 在途**超
/// `ORIG_TG_PROXY_MAX_BYTES`（默认 20 GiB，BUG-819：单集代理 100-400 MiB，一部剧
/// 的工作集轻松超过旧默认 2 GiB ⇒ 预算内必然互相挤压），按**文件修改时间升序**
/// （最旧先淘汰）删除成品代理，直到成品降到「阈值 90% 减去在途」以下
/// （留余量，避免下一次完成又立刻触发）。
///
/// **BUG-847 口径修正**：旧实现只数成品、且只在 rename 成功后跑一次 ⇒ 在途
/// `.part` 完全不受预算约束。现在：
///   * 触发判定把在途计入（`total = finished + inflight`）；
///   * 回收目标只针对成品（`goal = max * 0.9 - inflight`），`.part` 永不动；
///   * 成品已小于目标（超的都是在途）时直接返回 —— 逐了也白逐；
///   * 写入期的硬中止由泵侧 `BUDGET_CHECK_STEP` 负责，不在这里。
///
/// 被 serve 命中的代理已在读取前 `set_modified` 刷新 mtime，故「正在看 / 刚看过」
/// 的代理不会优先被淘汰。
fn enforce_proxy_budget(proxy_dir: &std::path::Path, id: i64, max: u64, inflight_bytes: u64) {
    // 预算真源 = 设置链（env > app_setting > 默认），由调用方注入。
    let mut files: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut finished: u64 = 0;
    let read = match std::fs::read_dir(proxy_dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    for ent in read.flatten() {
        let p = ent.path();
        // 只清算正式代理 `*.mp4`；跳过 `.part`（在途转码）与无扩展名文件。
        if p.extension().and_then(|e| e.to_str()) != Some("mp4") {
            continue;
        }
        if let Ok(meta) = ent.metadata() {
            let sz = meta.len();
            finished = finished.saturating_add(sz);
            let mt = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            files.push((p, sz, mt));
        }
    }
    let total = finished.saturating_add(inflight_bytes);
    if total <= max {
        return;
    }
    // 回收目标：成品必须缩到「阈值 90% - 在途」，剩下的空间留给在途写完。
    let goal = (max * 9 / 10).saturating_sub(inflight_bytes);
    if finished <= goal {
        // 成品已经够小，超的全是在途 —— 逐成品腾不出空间，交给泵侧硬中止。
        return;
    }
    // 最旧（修改时间最早）在前优先淘汰。
    files.sort_by_key(|a| a.2);
    let evict_pass = |files: &[(std::path::PathBuf, u64, std::time::SystemTime)],
                      min_age: Option<std::time::Duration>,
                      id: i64,
                      finished: u64,
                      goal: u64|
     -> u64 {
        let mut freed: u64 = 0;
        for (p, sz, mt) in files {
            if finished.saturating_sub(freed) <= goal {
                break;
            }
            if let Some(age) = min_age {
                let age_of = mt.elapsed().unwrap_or(std::time::Duration::ZERO);
                if age_of < age {
                    continue;
                }
                if std::fs::remove_file(p).is_ok() {
                    tracing::info!(
                        target: "orig_tg::proxy",
                        "item {id}: evicted proxy {} ({} bytes, age {:.0} min) to stay under budget",
                        p.display(),
                        sz,
                        age_of.as_secs_f32() / 60.0
                    );
                    freed = freed.saturating_add(*sz);
                }
            } else if std::fs::remove_file(p).is_ok() {
                tracing::warn!(
                    target: "orig_tg::proxy",
                    "item {id}: emergency-evicted proxy {} ({} bytes, min-age guard bypassed)",
                    p.display(),
                    sz
                );
                freed = freed.saturating_add(*sz);
            }
        }
        freed
    };
    // 第一轮：带最短驻留守卫。
    let freed = evict_pass(&files, Some(EVICT_MIN_AGE), id, finished, goal);
    // 第二轮（紧急）：守卫后仍超 2×预算才无守卫逐出——防磁盘无界，正常不会走到。
    if total.saturating_sub(freed) > max.saturating_mul(2) {
        tracing::warn!(
            target: "orig_tg::proxy",
            "item {id}: proxy cache exceeds 2x budget even after min-age guard; emergency eviction"
        );
        let _ = evict_pass(&files, None, id, finished.saturating_sub(freed), goal);
    }
}

/// 投递节流是否仅针对非环回（真实远端）场景的开关。
///
/// orig-tg 由 `config.bind` 默认固定为 `127.0.0.1`（仅本机）。环回口带宽免费、
/// 冗余重取命中页缓存无害，故投递默认**不限速**（见 `delivery_bps` 与 BUG-199）。
/// 仅在显式把 bind 设成非环回地址（向 LAN / 远端共享）时，才需要 BUG-033 的
/// 抑风暴限速。该开关由 `main` 在解析 `config.bind` 后写入，未配置时按「环回」处理。
use std::sync::OnceLock;
static DELIVERY_LOOPBACK_ONLY: OnceLock<bool> = OnceLock::new();

/// 由 `main` 在解析 `config.bind` 后调用：记录是否仅环回监听。
///
/// 必须是 `pub`：`main.rs` 是**独立的二进制 crate**，`pub(crate)` 对它不可见
/// （`routes` 属 lib crate）。
pub fn configure_delivery_loopback_only(v: bool) {
    let _ = DELIVERY_LOOPBACK_ONLY.set(v);
}

/// 是否仅环回监听。未配置时按「是」处理——宁可本地不限速，也不在本地误节流。
fn delivery_loopback_only() -> bool {
    *DELIVERY_LOOPBACK_ONLY.get().unwrap_or(&true)
}

/// 投递背压：允许的播放倍率余量（目标速率 = 码率 × 本系数）。
const DELIVERY_BUDGET_FACTOR: f64 = 6.0;
/// `duration` 未知时的兜底速率上限（字节/秒）。
const DELIVERY_FALLBACK_BPS: f64 = 16.0 * 1024.0 * 1024.0;
/// 初始突发信用（秒）：每个响应开头允许「不计入节流」的时间额度。
///
/// 线性速率曲线的「应有耗时」是从 0 开始爬升的，于是**每个请求的第一个块**都要先
/// 等服务 `chunk / bps` 秒才发出（`CHUNK = 1 MiB` ⇒ 在真实码率下为 135–1000 ms）。
/// 每次拖进度条、以及 Chromium 的 abort-and-re-request 循环都会重付一次这笔
/// time-to-first-byte 代价——这正是「播放浏览卡顿异常严重」的主因。
/// 用**秒**而非字节做信用，可随码率自动缩放（等价于把速率曲线整体右移本秒数），
/// 稳态速率仍为 `bps`，因此 BUG-033 实测的抑风暴结论不变。
const DELIVERY_BURST_SECS: f64 = 4.0;

/// 本批发送后「应有」的耗时（秒）。等价于把线性速率曲线整体右移 `burst_secs`：
/// 开头 `burst_secs` 秒对应的字节立即可发（消除每请求重启的 TTFB 代价），
/// 之后稳态速率仍是 `bps`（BUG-033 实测的抑风暴结论不变）。
///
/// 纯函数：不读 env、不做 IO，便于单测。`bps <= 0` 时由调用方卫兵拦截。
fn delivery_due_secs(sent_bytes: u64, bps: f64, burst_secs: f64) -> f64 {
    (sent_bytes as f64 / bps - burst_secs).max(0.0)
}

/// 目标投递速率（字节/秒）。返回 `0.0` 表示不限速。
///
/// **默认不限速（BUG-199）**：orig-tg 由 `config.bind` 固定为 `127.0.0.1`（仅本机），
/// 投递走环回口，带宽免费；Chromium 对同一大文件的 abort-and-re-request 重取命中
/// 页缓存本就无害。此前对**每一次**投递做全局节流（`bitrate×6`、4s 突发后按速率曲线
/// 右移），会放慢合法投递、诱发「连接太慢 → 中断重取」循环，正是
/// 「本地播放器流畅、经 WEB 卡顿」「HLS 流畅、当前不流畅」的根因。
/// 故环回口直接返回 `0.0`，使 WEB 投递与本地播放器同速。
///
/// **何时仍需限速（BUG-033，保留）**：仅当 bind 非环回（向 LAN / 远端共享）时，
/// 冗余重取才真实占用上行带宽。此时走下方计算分支——以下为 BUG-033 的原始结论，
/// 切勿仅凭直觉削弱：
/// 本地千兆下服务端能以数百 MB/s 把字节灌给解码器，而解码器 1x 只消费「码率」、
/// 2x 消费 2×码率。Chromium 读够当前 buffer 即 abort 连接、另起请求重取同一区域，
/// 表现为「同一块数据请求无数遍」：实测 2x 播放 10s 内 **137 个请求 / 792 MiB
/// （冗余 63x，白传 70%+）**，在 WebView2 里就是界面卡死。
/// 唯一有效的杠杆是**发送速率**：限到 6 MiB/s 后传输量 290 MiB → 19.6 MiB、
/// 冗余 29x → **1.97x**。对照实验（Python Range 实现、块大小 1/4/8/32MiB/EOF、
/// `preload` 三档、缓存开关）均无法替代速率杠杆。
///
/// 返回的稳态速率 `bps` 开头 TTFB 代价由 `delivery_due_secs` 的**初始突发信用**
/// （见 `DELIVERY_BURST_SECS`）单独消除，二者正交。
///
/// 可用 `ORIG_TG_DELIVERY_BPS` 覆盖（0 = 关闭限速，便于 A/B，无需重编）：
/// 非 0 值时**无视环回判定**直接启用限速，供真实远端场景手动开启 BUG-033 抑风暴。
fn delivery_bps(total: u64, duration_secs: Option<i64>) -> f64 {
    // 显式覆盖优先：非 0 值无视环回判定直接启用限速（真实远端场景）。
    if let Ok(v) = std::env::var("ORIG_TG_DELIVERY_BPS") {
        return v.trim().parse::<f64>().unwrap_or(0.0);
    }
    // 环回口（仅本机）带宽免费：跳过节流，使 WEB 投递与本地播放器同速（BUG-199）。
    if delivery_loopback_only() {
        return 0.0;
    }
    // 以下为 BUG-033 抑风暴速率（仅非环回场景到达）：
    match duration_secs.filter(|d| *d > 0) {
        Some(d) => {
            let bitrate = total as f64 / d as f64; // 字节/秒
            (bitrate * DELIVERY_BUDGET_FACTOR).max(1024.0 * 1024.0)
        }
        None => DELIVERY_FALLBACK_BPS,
    }
}

/// 按扩展名给一个尽量准确的 Content-Type（图片尤其重要，否则 <img> 不渲染）。
/// 本地文件投递（播放主路径的唯一实现，BUG-031）。
///
/// `/api/media/items/:id/raw`（媒体库条目）与 `/api/tg/local/:chat/:msg`（TG 已缓存）
/// 共用本函数——两条路径都直接喂 `<video>`，契约必须完全一致，否则「已缓存播放」
/// 会在其中一条上退化（此前 local 只有 512KiB 分块、无 validator、MIME 取 DB 值）。
///
/// 契约：
///   - 无 Range → 200 + 完整文件（**绝不只给前 N MiB**：那会让浏览器误判文件长度，
///     duration/seek 全错并触发请求风暴）
///   - `bytes=S-`（播放主路径）→ 206 + 32MiB 块（见 `OPEN_CHUNK`）+ 如实 Content-Range
///   - `bytes=S-E`（闭区间）→ 206 + 尊重请求（安全阀 64MiB，Content-Range 如实）
///   - 恒带 ETag / Last-Modified：Chromium 媒体缓存据此复用已取字节，缺了就会重复下载
///   - MIME 按扩展名优先（DB 里的 mime 可能是空或过时），未知再按 kind 兜底
pub async fn serve_local_file(
    path: &str,
    kind: Option<&str>,
    duration_secs: Option<i64>,
    headers: &HeaderMap,
    // BUG-443：内容身份（`media_item.content_hash`）。ETag 必须由它派生，
    // 不能由 mtime 派生 —— 见下面 etag 处的注释。
    content_identity: Option<&str>,
) -> Result<Response, ApiError> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let meta = tokio::fs::metadata(path).await.map_err(|e| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            &format!("file unreadable: {e} ({path})"),
        )
    })?;
    let total = meta.len();
    if total == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "empty file"));
    }

    let mime = match mime_of_ext_opt(path) {
        Some(m) => m,
        None => match kind.unwrap_or("") {
            "photo" => "image/jpeg".to_string(),
            "audio" => "audio/mpeg".to_string(),
            "video" => "video/mp4".to_string(),
            _ => "application/octet-stream".to_string(),
        },
    };

    let range_hdr = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let (status, start, end) = match media_parse_range(range_hdr.as_deref(), total) {
        Some((s, e, open)) => {
            let e = if open {
                (s + OPEN_CHUNK - 1).min(total - 1)
            } else {
                e.min(s + MAX_CHUNK - 1).min(total - 1)
            };
            (StatusCode::PARTIAL_CONTENT, s, e)
        }
        None if range_hdr.is_some() => {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{total}"))],
            )
                .into_response());
        }
        None => (StatusCode::OK, 0, total.saturating_sub(1)),
    };
    let len = end - start + 1;

    let mut f = tokio::fs::File::open(path).await.map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("open failed: {e}"))
    })?;
    f.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("seek failed: {e}"))
    })?;
    const CHUNK: usize = 1024 * 1024;
    // 背压：按「码率 × 余量」节流，避免客户端读够即断、反复重取（见 delivery_bps）。
    let bps = delivery_bps(total, duration_secs);
    // 初始突发信用（秒）：与 delivery_bps 覆盖 `ORIG_TG_DELIVERY_BPS` 的写法一致，
    // 可用 `ORIG_TG_DELIVERY_BURST_SECS` 覆盖（解析失败/未设则用默认常量）。
    let burst_secs = std::env::var("ORIG_TG_DELIVERY_BURST_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .unwrap_or(DELIVERY_BURST_SECS);
    let started = std::time::Instant::now();
    let body = futures::stream::unfold((f, len, 0u64), move |(mut f, mut remain, sent)| async move {
        if remain == 0 {
            return None;
        }
        let want = (remain as usize).min(CHUNK);
        let mut buf = vec![0u8; want];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                remain -= n as u64;
                let sent_next = sent + n as u64;
                if bps > 0.0 {
                    // 已发送字节数「应有」的耗时减去真实耗时 = 本批还需再等多久。
                    // `delivery_due_secs` 把速率曲线整体右移 `burst_secs`：每个响应开头
                    // 的 `burst_secs` 对应字节不再等待，消除每请求重启的 TTFB 代价
                    // （BUG-033 的节流仍在：稳态速率仍为 bps）。客户端断开时整个 stream
                    // 被 drop，这里的 sleep 随之中断，不会泄漏。
                    let due = delivery_due_secs(sent_next, bps, burst_secs);
                    let lag = due - started.elapsed().as_secs_f64();
                    if lag > 0.0 {
                        tokio::time::sleep(std::time::Duration::from_secs_f64(lag)).await;
                    }
                }
                Some((Ok::<_, std::io::Error>(buf), (f, remain, sent_next)))
            }
            Err(e) => Some((Err(e), (f, 0, sent))),
        }
    });

    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // BUG-443：ETag **不得**由 mtime 派生。命中代理/LRU 的投递路径会主动
    // `set_modified(now)` 刷新 mtime（上面两处 `set_modified`），mtime 一变 ETag 就变，
    // Chromium 的媒体字节缓存随之整体作废 ⇒ 已取 Range 全部重下（播放卡顿 + 出网放大）；
    // 库根跨盘迁移同理。改为：内容 hash 优先；无 hash 退回「大小 + 创建时间」——
    // 创建时间不随 `set_modified` / `rename` 改变，能穿过 LRU 触摸与迁移，
    // 而大小变化仍能反映内容变化。
    let created_secs = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = match content_identity.map(str::trim).filter(|h| !h.is_empty()) {
        Some(hash) => format!("\"{:x}-{}\"", total, hash),
        None => format!("\"{:x}-{:x}\"", total, created_secs),
    };

    let mut res = axum::response::Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::ETAG, etag)
        .header(header::LAST_MODIFIED, http_date(mtime_secs))
        .header(header::CACHE_CONTROL, "public, max-age=31536000");
    if status == StatusCode::PARTIAL_CONTENT {
        res = res.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total}"),
        );
    }
    res.body(axum::body::Body::from_stream(body))
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))
}

/// 与 [`serve_local_file`] 同一套 Range / ETag / MIME / 背压契约，但把**坐标空间**
/// 限定在文件的 `[base, base+total)` 子区间（如 `.ohc` 容器里的单段）。客户端 Range
/// 相对子区间偏移，响应 `Content-Range: bytes <seg_start>-<seg_end>/<total>`。
/// 复用 `serve_local_file` 的背压/ETag 逻辑，仅把 seek 起点从 `start` 改为 `base + start`。
async fn serve_local_subrange(
    path: &str,
    base: u64,
    total: u64,
    kind: Option<&str>,
    duration_secs: Option<i64>,
    headers: &HeaderMap,
    content_identity: Option<&str>,
) -> Result<Response, ApiError> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let meta = tokio::fs::metadata(path).await.map_err(|e| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            &format!("file unreadable: {e} ({path})"),
        )
    })?;

    let mime = match mime_of_ext_opt(path) {
        Some(m) => m,
        None => match kind.unwrap_or("") {
            "photo" => "image/jpeg".to_string(),
            "audio" => "audio/mpeg".to_string(),
            "video" => "video/mp4".to_string(),
            _ => "application/octet-stream".to_string(),
        },
    };

    let range_hdr = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let (status, start, end) = match media_parse_range(range_hdr.as_deref(), total) {
        Some((s, e, open)) => {
            let e = if open {
                (s + OPEN_CHUNK - 1).min(total - 1)
            } else {
                e.min(s + MAX_CHUNK - 1).min(total - 1)
            };
            (StatusCode::PARTIAL_CONTENT, s, e)
        }
        None if range_hdr.is_some() => {
            return Ok((
                StatusCode::RANGE_NOT_SATISFIABLE,
                [(header::CONTENT_RANGE, format!("bytes */{total}"))],
            )
                .into_response());
        }
        None => (StatusCode::OK, 0, total.saturating_sub(1)),
    };
    let len = end - start + 1;

    let mut f = tokio::fs::File::open(path).await.map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("open failed: {e}"))
    })?;
    f.seek(std::io::SeekFrom::Start(base + start)).await.map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("seek failed: {e}"))
    })?;
    const CHUNK: usize = 1024 * 1024;
    let bps = delivery_bps(total, duration_secs);
    let burst_secs = std::env::var("ORIG_TG_DELIVERY_BURST_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .unwrap_or(DELIVERY_BURST_SECS);
    let started = std::time::Instant::now();
    let body = futures::stream::unfold((f, len, 0u64), move |(mut f, mut remain, sent)| async move {
        if remain == 0 {
            return None;
        }
        let want = (remain as usize).min(CHUNK);
        let mut buf = vec![0u8; want];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                remain -= n as u64;
                let sent_next = sent + n as u64;
                if bps > 0.0 {
                    let due = delivery_due_secs(sent_next, bps, burst_secs);
                    let lag = due - started.elapsed().as_secs_f64();
                    if lag > 0.0 {
                        tokio::time::sleep(std::time::Duration::from_secs_f64(lag)).await;
                    }
                }
                Some((Ok::<_, std::io::Error>(buf), (f, remain, sent_next)))
            }
            Err(e) => Some((Err(e), (f, 0, sent))),
        }
    });

    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let created_secs = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = match content_identity.map(str::trim).filter(|h| !h.is_empty()) {
        Some(hash) => format!("\"{:x}-{}\"", total, hash),
        None => format!("\"{:x}-{:x}\"", total, created_secs),
    };

    let mut res = axum::response::Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::ETAG, etag)
        .header(header::LAST_MODIFIED, http_date(mtime_secs))
        .header(header::CACHE_CONTROL, "public, max-age=31536000");
    if status == StatusCode::PARTIAL_CONTENT {
        res = res.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total}"),
        );
    }
    res.body(axum::body::Body::from_stream(body))
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))
}

/// Unix 秒 → RFC 1123 日期（`Last-Modified`），不引入日期库依赖。
fn http_date(secs: u64) -> String {
    const DAY: u64 = 86400;
    let days = (secs / DAY) as i64;
    let rem = secs % DAY;
    let (h, mi, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // days since 1970-01-01 → 公历年月日（Howard Hinnant civil_from_days 算法）
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    const WD: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MO: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let wd = ((days % 7) + 11) % 7; // 1970-01-01 = Thursday
    format!(
        "{}, {:02} {} {} {:02}:{:02}:{:02} GMT",
        WD[wd as usize],
        d,
        MO[(m - 1) as usize],
        y,
        h,
        mi,
        s
    )
}

/// 按扩展名判定 MIME，未知返回 `None`（供投递端点使用：未知则按 kind 兜底，
/// **不设 `image/jpeg` 之类兜底值**——那会把 `.mov` 视频误标成静态图，
/// 浏览器据此走 `<img>` 解码路径而拒播）。
fn mime_of_ext_opt(path: &str) -> Option<String> {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    Some(
        match ext.as_str() {
            "png" => "image/png",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            "avif" => "image/avif",
            "heic" => "image/heic",
            "jpg" | "jpeg" => "image/jpeg",
            "webm" => "video/webm",
            "mkv" => "video/x-matroska",
            "mov" => "video/quicktime",
            "mp4" | "m4v" => "video/mp4",
            "ts" => "video/mp2t",
            "avi" => "video/x-msvideo",
            "wmv" => "video/x-ms-wmv",
            "flv" => "video/x-flv",
            "mpg" | "mpeg" => "video/mpeg",
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "wav" => "audio/wav",
            "flac" => "audio/flac",
            "ogg" => "audio/ogg",
            _ => return None,
        }
        .to_string(),
    )
}

// ---- 剧集 ----

/// `GET /api/media/series`
/// `GET /api/media/series` 查询参数：`tagId` 可选，用于按标签筛剧集
/// （TG 自动归档的 `#标签` 落到剧集上，故筛剧集才有意义）；
/// `favorite=1` 只返回收藏的剧集（BUG-613「媒体库收藏」筛选入口）。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSeriesQuery {
    tag_id: Option<i64>,
    favorite: Option<i64>,
}

pub async fn list_media_series(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ListSeriesQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let list = st
        .store
        .list_series_filtered(q.tag_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // BUG-307 临时修复：剧集墙只显示「真实群集」，隐藏 D18 自动「单视频=S1E1」便利序列。
    //
    // 标记：`source_key LIKE 'item:%'`（D18 在 `media.rs` 为每个本地 item 自动建序列时写入）。
    // 这些是数据层便利记录，**不是**用户/插件建立的群集，混在剧集墙里让用户误以为
    // 「非 TG 数据进了剧集」（用户 2026-10-14 截图证据：`scene_*`/`portrait_*`/
    // `banner_*`/`sample_*`/`movie` 全是 `D:\test_videos\...` 下的本地文件，被建成了
    // 160 个 D18 自动序列）。
    //
    // 为什么不在 `list_series_filtered` 的 SQL WHERE 里过滤：那个函数同时被
    // `get_series(id)`（按 id 查单条，`media.rs:2085`）复用，SQL 过滤会顺带让 D18
    // 自动序列的详情页打不开。Post-filter 只影响剧集**列表**端点。
    //
    // 正确做法是给 `media_series` 加 `is_auto_series` 布尔列 + 迁移（性能好、逻辑清晰），
    // 但用户明确「当前先进行简单的错误修复,整体需要重新架构设计」，架构重设计时再换。
    let mut list: Vec<_> = list
        .into_iter()
        .filter(|s| s.source_key.as_deref().map_or(true, |k| !k.starts_with("item:")))
        .collect();
    // BUG-613：`favorite=1` 只留收藏（post-filter 与 BUG-307 同理，不动共享 SQL）。
    if q.favorite == Some(1) {
        list.retain(|s| s.favorite);
    }
    Ok(Json(json!({"items": list})))
}

/// 新建剧集请求体。
#[derive(Deserialize)]
pub struct CreateSeriesReq {
    title: String,
    description: Option<String>,
    /// 类型；缺省 = `series`。枚举外的值一律 422（BUG-258：脏类型不得进列）。
    kind: Option<String>,
    year: Option<i64>,
}

/// `POST /api/media/series`
pub async fn create_media_series(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateSeriesReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 类型枚举在**路由层**就 422，而不是等 store 报错后回 500：调用方（前端表单、
    // 脚本）需要知道「这个值非法」，而不是「服务端炸了」。store 侧另有一道
    // 断言（`create_series` 校验 `is_valid_series_kind`），拦住绕过路由的写路径。
    let kind = body.kind.as_deref().unwrap_or("series");
    if !is_valid_series_kind(kind) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("invalid series kind {kind:?}: expected one of {SERIES_KINDS:?}"),
        ));
    }
    let id = st
        .store
        .create_series(
            &body.title,
            body.description.as_deref(),
            kind,
            body.year,
            None, // 用户手动创建：不参与 TG 幂等去重
        )
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"id": id})))
}

/// `GET /api/media/series/:id` — 详情（含分集）。
pub async fn get_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let d = st
        .store
        .get_series(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    match d {
        Some(d) => Ok(Json(json!(d))),
        None => Err(ApiError::new(StatusCode::NOT_FOUND, "series not found")),
    }
}

/// `PATCH /api/media/series/:id`
///
/// BUG-258：类型枚举在路由层 422。`kind` 曾是「任何字符串都照收」的字段，
/// 而前端 `kindLabel()` 会把未知值原样透出 —— 于是 `PATCH {"kind":"garbage"}`
/// 能把一个界面无法解释的徽标写进列。**非法状态必须不可表达**。
pub async fn patch_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<SeriesPatch>,
) -> Result<impl IntoResponse, ApiError> {
    if let Some(kind) = body.kind.as_deref() {
        if !is_valid_series_kind(kind) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("invalid series kind {kind:?}: expected one of {SERIES_KINDS:?}"),
            ));
        }
    }
    /*
     * BUG-713：封面条目**在路由层先判**，不合法就 422 并说清是哪一条 ——
     * 之前这类校验只在 store 里，失败被统一包成 500，用户只看到
     * 「500 Internal Server Error: API misuse: ...」，分不清是自己选错了还是服务坏了。
     */
    if let Some(Some(item_id)) = body.cover_item_id {
        let allowed = st
            .store
            .cover_item_allowed(id, item_id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        if !allowed {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!(
                    "cover item {item_id} is neither an episode of series {id} nor an existing photo/video item"
                ),
            ));
        }
    }
    let ok = st
        .store
        .update_series(id, &body)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "series not found"));
    }
    Ok(Json(json!({"ok": true})))
}

/// BUG-1195：`DELETE /api/media/series/:id` 的可选请求体。
///
/// `deleteSource` 缺省 **false** —— 旧调用方（无请求体）行为逐字不变。
/// camelCase 与 media 端点其余出参一致。
#[derive(Debug, Deserialize, Default)]
pub struct DeleteSeriesReq {
    #[serde(rename = "deleteSource", default)]
    pub delete_source: bool,
}

/// `DELETE /api/media/series/:id` — 删剧集（默认内容条目保留，仅解除归属）。
///
/// 走**用户显式**删剧入口（BUG-126）：连带清掉这部剧的墓碑（按 `series_id` 与按
/// `source_key` 两种形态）。不能用低层 `delete_series` —— 那条是自动成剧回滚用的，
/// 清了墓碑会让「用户摘除」的记录被回滚抹掉，下次同步复活。
///
/// BUG-1195：勾选 `deleteSource` 时，先对这部剧每个分集条目调用**唯一**清理链
/// [`delete_media_item_core`]（清 TG 标记 → 引用计数归零才 unlink → 删条目），
/// 全部完成后再删剧集。硬失败（如 TG 标记清不掉）直接 500 且不删剧集；字节删除
/// 失败不中止但如实带 `bytesErrors`，绝不显示「全部成功」。
pub async fn delete_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    body: Option<Json<DeleteSeriesReq>>,
) -> Result<impl IntoResponse, ApiError> {
    let delete_source = body.map(|b| b.0.delete_source).unwrap_or(false);
    let mut items_removed = 0i64;
    let mut bytes_removed = 0i64;
    let mut bytes_errors: Vec<serde_json::Value> = Vec::new();
    if delete_source {
        let ids = st
            .store
            .series_episode_item_ids(id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        let mut seen = std::collections::HashSet::new();
        for iid in ids {
            if !seen.insert(iid) {
                continue;
            }
            let res = delete_media_item_core(&st, iid).await?;
            if res.get("removed").and_then(|v| v.as_i64()).unwrap_or(0) > 0 {
                items_removed += 1;
            }
            if res.get("bytesRemoved").and_then(|v| v.as_bool()).unwrap_or(false) {
                bytes_removed += 1;
            }
            if let Some(e) = res.get("bytesError") {
                bytes_errors.push(json!({"itemId": iid, "error": e}));
            }
        }
    }
    st.store
        .delete_series_explicit(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({
        "ok": true,
        "deleteSource": delete_source,
        "itemsRemoved": items_removed,
        "bytesRemoved": bytes_removed,
        "bytesErrors": bytes_errors,
    })))
}

pub async fn set_media_series_tags(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<TagSetReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_series_tags(id, &body.tag_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

/// 添加单集请求体。
///
/// 没有 `title`：分集的标题就是它指向条目的标题（改标题请走
/// `PATCH /api/media/episodes/:id` 或 `PATCH /api/media/items/:id`，
/// 两者写的是同一个字段）。收一个用不上的 title 字段等于「说了能改名，其实没改」。
#[derive(Deserialize)]
pub struct EpisodeReq {
    #[serde(rename = "itemId")]
    item_id: i64,
    season: Option<i64>,
    #[serde(rename = "episodeNo")]
    episode_no: Option<i64>,
    /// BUG-129：**显式**覆盖意图。缺省即「不覆盖」。
    ///
    /// 这个端点是**按槽位写入**（`episodeNo` 缺省 1 = S1E1），而底层
    /// `add_episode` 带 `ON CONFLICT ... DO UPDATE` —— 槽位被占时它会**静默顶掉**
    /// 原条目：不报错、不提示，被顶掉者的去向从返回值里看不出来（实测 `389` 顶掉 `390`）。
    /// 于是「覆盖」这个**破坏性**动作必须由调用方显式表达：没说不覆盖，就不许覆盖。
    overwrite: Option<bool>,
}

/// `POST /api/media/series/:id/episodes`
///
/// BUG-129：按槽位写入，**槽位已被占用且未传 `overwrite: true` 时返回 409**，
/// 并在错误信息里告知占用者（`itemId`）—— 由调用方决定是换槽、换条目，还是显式覆盖。
/// 此前是直接覆盖，用户只会发现「我的一集不见了」，且无从归因。
pub async fn add_media_episode(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 剧集分集只能是视频（BUG-044：图片是浏览点，不参与编集；触发器是硬门，
    // 这里给可读的 422）。图片请走「挂图」（`media_episode_image`）。
    let kinds = st
        .store
        .item_kinds(std::slice::from_ref(&body.item_id))
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if kinds
        .get(&body.item_id)
        .map(|k| k != "video")
        .unwrap_or(true)
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "only video items can be episodes",
        ));
    }
    let season = body.season.unwrap_or(1);
    let episode_no = body.episode_no.unwrap_or(1);
    // BUG-129：写之前先问槽位。**必须查在写之前** —— 若先写后判，「原条目仍在」
    // 就不成立了（BUG-129 判据 2 专门盯这条：「先删后报错」也能骗过只断言 409 的测试）。
    let occupant = st
        .store
        .episode_slot_occupant(id, season, episode_no)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if let Some(occ) = occupant {
        // 「指向的就是同一条目」不算冲突：那是无副作用的幂等重放（调用方重试同一次请求），
        // 报 409 反而会逼调用方去开 `overwrite` —— 而那正是本条要拦的危险动作。
        if !body.overwrite.unwrap_or(false) && occ.item_id != body.item_id {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                &format!(
                    "S{season}E{episode_no} is already occupied by item {}; \
                     pass \"overwrite\": true to replace it, or choose another episodeNo",
                    occ.item_id
                ),
            ));
        }
    }
    let eid = st
        .store
        .add_episode(id, body.item_id, season, episode_no)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"id": eid})))
}

/// 批量追加请求体：按数组顺序编为连续集号。
#[derive(Deserialize)]
pub struct AppendEpisodesReq {
    #[serde(rename = "itemIds")]
    item_ids: Vec<i64>,
    season: Option<i64>,
}

/// `POST /api/media/series/:id/episodes/append`
pub async fn append_media_episodes(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<AppendEpisodesReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 剧集分集只能是视频（BUG-044）。混入的图片等不合法条目显式 422（附明细），不静默过滤。
    let kinds = st
        .store
        .item_kinds(&body.item_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    let rejected: Vec<i64> = body
        .item_ids
        .iter()
        .filter(|id| {
            kinds
                .get(*id)
                .map(|k| k != "video")
                .unwrap_or(true)
        })
        .copied()
        .collect();
    if !rejected.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("only video items can be episodes, rejected: {rejected:?}"),
        ));
    }
    let n = st
        .store
        .append_episodes(id, body.season.unwrap_or(1), &body.item_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"added": n})))
}

/// 整理请求体（BUG-704）：`apply=false` 只预览，`true` 才真写。
#[derive(Deserialize)]
pub struct NormalizeSeriesReq {
    #[serde(default)]
    apply: bool,
}

/// `POST /api/media/dedupe` — 全库「重复内容」清理（BUG-703）。
///
/// 用户 2026-11-02：「内容第二次依然重新下载……反复进行过度下载缓存」，
/// 补正后又划清边界：下载前算不出 hash 属正常，**下载后要能去重、要能清冗余**。
///
/// `apply=false` 只算计划（界面先给用户看「会删哪些」），`true` 才真写。
pub async fn dedupe_media_content(
    State(st): State<Arc<AppState>>,
    Json(req): Json<DedupeReq>,
) -> Result<impl IntoResponse, ApiError> {
    let report = st
        .store
        .dedupe_content(req.apply)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if req.apply {
        st.push_log(format!(
            "/api/media/dedupe: 移除冗余 {} 条（解挂 {} 处），跨集同内容 {} 组（只报告）",
            report.removed_items,
            report.removed_links,
            report.cross.len()
        ));
    }
    Ok(Json(serde_json::to_value(&report).unwrap_or_default()))
}

/// 清理请求体：`{ "apply": false }` 预览 / `true` 真写。
#[derive(Deserialize)]
pub struct DedupeReq {
    #[serde(default)]
    apply: bool,
}

/// `POST /api/media/series/:id/normalize` — 剧集「整理」（BUG-704）。
///
/// 两件事：① 集标题统一为 `<剧名> EPnn`；② 路径异常只报告。
///
/// BUG-729：原先还有「把 `origin_episode_no` 指向已有集号的错编集并回去」—— 用户
/// 2026-11-03 判定那是**事实错误**（没有任何数据源说那些集是错的），整条规则已删除。
/// 报告里的 `merged` 恒为空数组（字段保留只为接口契约）。
///
/// 用户 2026-11-02：「管理的基础需求就是文件归类、管理」—— 这是基础动作，不是可选项。
/// 预览与真写是**两个请求**：界面先拿计划给用户看，确认后再 `apply: true`。
pub async fn normalize_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(req): Json<NormalizeSeriesReq>,
) -> Result<impl IntoResponse, ApiError> {
    let report = st
        .store
        .normalize_series(id, req.apply)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if req.apply {
        st.push_log(format!(
            "/api/media/series/{id}/normalize: 改标题 {} 条，路径异常 {} 条",
            report.titles.len(),
            report.paths.len()
        ));
    }
    Ok(Json(serde_json::to_value(&report).unwrap_or_default()))
}

/// 换主图候选查询参数（BUG-730 / BUG-1059 滚动分页）。
#[derive(Deserialize)]
pub struct CoverCandidateQuery {
    limit: Option<i64>,
    /// BUG-1059：从该行号开始取（`added_at DESC, id DESC` 稳定序）——
    /// 前端换图器触底逐批加载，不再一次拉全量把 daemon 拖死。缺省 0。
    offset: Option<i64>,
}

/// `GET /api/media/series/:id/cover-candidates` — 换主图「其他图片」层的候选（BUG-730）。
///
/// 只出图、只出**能显示**的图，并带上归属（哪部剧用过它）。`limit` 是查询上限，
/// 过滤掉无字节的条目后可能少于它 —— 如实返回，不拿空白卡凑数。
pub async fn list_cover_candidates(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Query(q): Query<CoverCandidateQuery>,
) -> Result<impl IntoResponse, ApiError> {
    let items = st
        .store
        .cover_pick_candidates(id, q.limit.unwrap_or(300), q.offset.unwrap_or(0))
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(serde_json::json!({ "items": items })))
}

/// 合并请求体：把源剧集的**全部分集**并入路径上的剧集。
///
/// 二选一（BUG-186 扩展）：
///   - `{ "sourceId": 12 }`            —— 既有单源形态（剧集内页入口在用）；
///   - `{ "sourceIds": [12, 13, 14] }` —— 新增多源形态（剧集墙多选合并）。
///
/// 只给 `sourceId` 等价于 `sourceIds: [sourceId]`（**既有行为逐字不变**）；
/// 两者都不给 → 400；两者都给 → **以 `sourceIds` 为准**（不静默丢弃，日志如实反映）。
#[derive(Deserialize)]
pub struct MergeSeriesReq {
    #[serde(rename = "sourceId")]
    source_id: Option<i64>,
    #[serde(rename = "sourceIds")]
    source_ids: Option<Vec<i64>>,
}

/// `POST /api/media/series/:id/merge` — 合并剧集（BUG-037 / BUG-186）。
///
/// 把源剧集的分集整体搬入 `:id` 的末尾（各季续编集号）并**删除源剧集**，
/// 全程单事务。刻意的语义边界：**不做任何内容级去重** —— 文件名相同而内容不同、
/// 同一内容多源导入、`1-2` 与 `1,2` 并存、每批都带的预告，一律原样保留；
/// 只有「同一条目（item_id）已在目标同季」才跳过，且跳过明细随响应回传，
/// 不让「少搬了东西」被静默掩盖。
///
/// BUG-186：支持**一次事务合并多个源**（`sourceIds`）。多个源要么全部成功、要么整体
/// 回滚 —— 任一源失败（不存在 / 等于目标 / SQL 出错）都不留「并了一半」的状态。
pub async fn merge_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<MergeSeriesReq>,
) -> Result<impl IntoResponse, ApiError> {
    // ── 解析请求体为「去重后的源 id 列表」──
    //
    // 契约：`sourceId` 与 `sourceIds` 二选一；都给则以 `sourceIds` 为准。
    let both_given = body.source_id.is_some() && body.source_ids.is_some();
    let mut sources: Vec<i64> = match (body.source_id, body.source_ids) {
        (_, Some(ids)) => ids,
        (Some(single), None) => vec![single],
        (None, None) => {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "sourceId 或 sourceIds 必须提供其一",
            ));
        }
    };
    // 去重（保序）：重复 id 只合并一次。
    {
        let mut seen = std::collections::HashSet::new();
        sources.retain(|s| seen.insert(*s));
    }
    if sources.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "sourceIds 不能为空"));
    }

    // 源不得等于目标（自合并会删掉目标自身）。顺序与既有单源路径一致：先判自合并。
    if sources.iter().any(|s| *s == id) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "sourceId 不能与目标剧集相同",
        ));
    }
    // 目标存在性。
    let target_ok = st
        .store
        .series_exists(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !target_ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "target series not found"));
    }
    // 每个源都必须存在（任一缺失 → 404，批量整体不执行）。
    for &src in &sources {
        let ok = st
            .store
            .series_exists(src)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        if !ok {
            return Err(ApiError::new(StatusCode::NOT_FOUND, "source series not found"));
        }
    }

    // 单源走既有路径（可观察行为逐字不变）；多源走**同一事务**的批量路径。
    let rep = if sources.len() == 1 {
        st.store.merge_series(id, sources[0]).await
    } else {
        st.store.merge_series_batch(id, &sources).await
    }
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    if sources.len() == 1 && !both_given {
        // 既有形态：日志逐字不变。
        st.push_log(&format!(
            "/api/media/series/{id}/merge: 并入 {} 集，跳过 {} 集（源 {} 已删除）",
            rep.added,
            rep.skipped.len(),
            sources[0]
        ));
    } else {
        let note = if both_given {
            "（sourceId 被忽略，以 sourceIds 为准）"
        } else {
            ""
        };
        st.push_log(&format!(
            "/api/media/series/{id}/merge: 并入 {} 集，跳过 {} 集（源 {:?} 已删除）{note}",
            rep.added,
            rep.skipped.len(),
            sources
        ));
    }
    Ok(Json(json!({
        "added": rep.added,
        "mergedSameEpisode": rep.merged_same_episode,
        "sourcesAttached": rep.sources_attached,
        "skippedCount": rep.skipped.len(),
        "skipped": rep.skipped,
    })))
}

/// `GET /api/media/series/:id/manifest` — 剧集级组清单（D22-A② / BUG-296）。
///
/// 剧集详情的「缺集灰条」与「已登记未编入」列表都由它派生：序号全集 = 覆盖该剧已认领
/// 消息的缓存任务 `items` 的并集；`gap` = 未编入数 − 挂图数（**先减图片**，图集是设计）。
/// 剧集不存在 → 404（与 `GET /api/media/series/:id` 同一语义）。
pub async fn get_series_manifest(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let ok = st
        .store
        .series_exists(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "series not found"));
    }
    let m = st
        .store
        .series_group_manifest(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!(m)))
}

/// `POST /api/media/series/:id/split` 的请求体（D22-A⑥ 人工拆剧 / BUG-771 切片 C）。
#[derive(Debug, Deserialize)]
pub struct SplitSeriesReq {
    /// 要拆出的条目 id（`media_item.id`）。空 ⇒ 400。
    #[serde(rename = "itemIds", default)]
    item_ids: Vec<i64>,
    /// 新剧集标题；缺省 = `原剧名 · 拆分`。仅在未给 `targetSeriesId` 时生效。
    #[serde(default)]
    title: Option<String>,
    /// BUG-771 切片 C：拆到**已有剧集**的 id（不新建剧集）。缺省 = 新建剧集。
    #[serde(rename = "targetSeriesId", default)]
    target_series_id: Option<i64>,
    /// 目标剧集内的**起始集号**（从该号起顺延落位）；缺省 = 1。需配合 `targetSeriesId`。
    #[serde(rename = "targetEpisodeNo", default)]
    target_episode_no: Option<i64>,
}

/// `POST /api/media/series/:id/split` — 人工**拆剧**（D22-A⑥）。
///
/// 把给定条目移入一个**新建的手工剧集**（`source_key = NULL`），源剧集保留其余分集，
/// 并对搬走的条目在源剧集记「已摘除」墓碑（自动路径不得再编回，BUG-126）。
/// 语义与理由见 [`crate::media::Store::split_series`]。
pub async fn split_media_series(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<SplitSeriesReq>,
) -> Result<impl IntoResponse, ApiError> {
    if body.item_ids.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "itemIds must not be empty",
        ));
    }
    // 去重（保序）：重复 id 只搬一次。
    let mut item_ids = body.item_ids.clone();
    {
        let mut seen = std::collections::HashSet::new();
        item_ids.retain(|i| seen.insert(*i));
    }
    let rep = st
        .store
        .split_series(
            id,
            &item_ids,
            body.title.as_deref(),
            body.target_series_id,
            body.target_episode_no,
        )
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    match rep {
        Some(rep) => {
            st.push_log(&format!(
                "/api/media/series/{id}/split: 拆出 {} 集到新剧集 {}",
                rep.moved, rep.new_series_id
            ));
            Ok(Json(json!(rep)))
        }
        // 源剧集不存在 / 给定条目一个都不在源里：两者都是 no-op，语义上等价于 404。
        None => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "series not found or none of itemIds belong to it",
        )),
    }
}

/// `POST /api/media/item/:itemId/move-to-slot` — BUG-771 切片 B：源级移动到指定集。
///
/// 把 `itemId`（作为某集主条目或备用来源）移动到 `targetSeriesId` 的
/// `(targetSeason, targetEpisodeNo)` 槽位。语义见 [`crate::media::Store::move_item_to_slot`]。
pub async fn move_item_to_slot_handler(
    State(st): State<Arc<AppState>>,
    Path(item_id): Path<i64>,
    Json(body): Json<MoveItemToSlotReq>,
) -> Result<impl IntoResponse, ApiError> {
    /*
     * BUG-1164：分集槽位只收 video（DB 触发器 `trg_media_episode_video_only_*`）。
     * 重归会把整组同源项（视频 / 图片 / 内容）逐个送进来，其中 photo 必然撞
     * 触发器 `episode item must be an existing video item`，旧实现把这条 SQLite
     * 内部串归进 `other => 500`，用户看到裸 500 且无从定位是哪一条。
     *
     * 与 `add_media_episode`（BUG-044）同一口径：**在写事务之前**按 kind 判，
     * 非 video 明确 422 + 稳定 code + itemId；图片的正确目的地是挂图
     * `POST /api/media/episodes/:id/images`（由调用方分流），不是分集槽位。
     * 这一层是业务前置校验，不能只靠触发器 —— 触发器只保证「不写坏数据」，
     * 保证不了「给用户可操作的错误」。
     */
    let kinds = st
        .store
        .item_kinds(std::slice::from_ref(&item_id))
        .await
        .map_err(|e| media_write_error(&st, "move-to-slot-kind", &e))?;
    if kinds.get(&item_id).map(|k| k != "video").unwrap_or(true) {
        let kind = kinds.get(&item_id).map(String::as_str).unwrap_or("missing");
        st.push_log(&format!(
            "[move-to-slot] 422 not-video item={item_id} kind={kind} \
             targetSeries={} season={} ep={}",
            body.target_series_id,
            body.target_season.unwrap_or(1),
            body.target_episode_no
        ));
        return Err(ApiError::with_code(
            StatusCode::UNPROCESSABLE_ENTITY,
            "item-not-video",
            &format!(
                "item {item_id} is {kind}, not a video; episode slots accept video only. Attach photos via /api/media/episodes/:id/images"
            ),
        ));
    }
    let target_season = body.target_season.unwrap_or(1);
    let rep = st
        .store
        .move_item_to_slot(
            item_id,
            body.target_series_id,
            target_season,
            body.target_episode_no,
        )
        .await
        .map_err(|e| {
            // BUG-1127：「条目不在任何分集槽位」是**业务前置条件失败**（散片/孤儿条目
            // 从无归属，UI 误把它当成可改槽位的已归属条目），不是服务端故障。
            // 旧实现一律 500 + 把 DB 内部文案 `API misuse: ...` 直接外抛，且零日志。
            // 现在：409 + 稳定 code + 用户可读中文，并落 daemon 日志（BUG-1128）。
            let is_orphan = matches!(&e, libsql::Error::Misuse(m) if m.contains("item not in any episode"));
            if is_orphan {
                let msg = format!(
                    "item {item_id} 尚未归入任何剧集分集，不能改槽位；请先用入库把它加入剧集"
                );
                st.push_log(&format!(
                    "[move-to-slot] 409 item-not-in-any-episode item={item_id} \
                     targetSeries={} season={target_season} ep={}",
                    body.target_series_id, body.target_episode_no
                ));
                return ApiError::with_code(
                    StatusCode::CONFLICT,
                    "item-not-in-any-episode",
                    &msg,
                );
            }
            match e {
                libsql::Error::Misuse(m) => {
                    st.push_log(&format!(
                        "[move-to-slot] 409 misuse item={item_id}: {m}"
                    ));
                    ApiError::with_code(StatusCode::CONFLICT, "move-slot-conflict", &m)
                }
                other => media_write_error(&st, "move-to-slot", &other),
            }
        })?;
    st.push_log(&format!(
        "[move-to-slot] 200 item={item_id} targetSeries={} season={target_season} ep={}",
        body.target_series_id, body.target_episode_no
    ));
    // BUG-1169：写成功即广播。detail/列表缓存收到后失效重读，用户立刻看到新槽位。
    emit_media_changed(
        &st,
        json!({
            "action": "move-to-slot",
            "itemId": item_id,
            "seriesId": body.target_series_id,
            "season": target_season,
            "episodeNo": body.target_episode_no,
            "episodeId": rep.target_episode_id,
        }),
    );
    Ok(Json(json!(rep)))
}

/// `POST /api/media/item/:itemId/move-to-slot` 的请求体。
#[derive(Debug, Deserialize)]
pub struct MoveItemToSlotReq {
    #[serde(rename = "targetSeriesId")]
    target_series_id: i64,
    #[serde(rename = "targetSeason", default)]
    target_season: Option<i64>,
    #[serde(rename = "targetEpisodeNo")]
    target_episode_no: i64,
}

/// BUG-903 R1 缺口批次：一个 chat 的待缓存消息号（升序、去重）。
#[derive(Debug, Clone)]
pub struct GapBatch {
    pub chat_id: i64,
    pub message_ids: Vec<i64>,
}

/// **按组清单真缺口**计算（D22-A② / BUG-296；BUG-903 R1 抽出为纯库函数）。
///
/// 与 BUG-261 的 `recache-missing` 的分工：后者只收**已存在但无字节**的分集（从分集自身
/// 的来源 ref 出发）；本函数收**组清单里未编入的序号**（含「连条目都没有」的 `missing`
/// 与「已登记未编入」的 `registered_unslotted`）—— 它们的共同点是**在媒体库里没有分集**，
/// 只有 `(chat, msg)` 坐标，故必须从组清单反推。
///
/// **挂图必须排除**：图片按 BUG-049 不落盘、作为集级挂图存在（组清单里落
/// `registered_unslotted`），它们不是缺口。按 `gap` 的口径（未编入 − 挂图）出批。
///
/// 只读媒体库、零 TG 依赖 —— 宿主（daemon）用它算缺口，再把下载入队转发给
/// orig-tg 既有 `POST /api/tg/cache/tasks`（daemon 无 MTProto，D2-B 有意，BUG-805）。
/// 返回 `None` = 剧集不存在。
pub async fn compute_series_gaps(
    store: &crate::store::Store,
    id: i64,
) -> Result<Option<Vec<GapBatch>>, libsql::Error> {
    if !store.series_exists(id).await? {
        return Ok(None);
    }
    let m = store.series_group_manifest(id).await?;
    // BUG-1276：真缺口判定**唯一真源**已收敛到 manifest 的 `gap_msg_ids`
    // （`derive_gap_msg_ids`：非 slotted 且非挂图）。补缓存缺口与前端组缺口明细
    // 共用这一个集合，杜绝两处各算一遍造成的口径漂移。
    if m.gap_msg_ids.is_empty() {
        return Ok(Some(Vec::new()));
    }
    Ok(Some(vec![GapBatch {
        chat_id: m.chat_id,
        message_ids: m.gap_msg_ids,
    }]))
}

// ---- BUG-261：剧集级「补缺」（缓存与来源绑定） ----

/// 缺失集没有任何可缓存来源时的 skip 原因（固定英文短串；界面原样透出，不翻译）。
const NO_RECACHEABLE_REF_REASON: &str = "no recacheable source ref (tg ref missing)";

/// 解析 TG ref `"chat:msg"` 为 `(chat_id, message_id)` 坐标。
///
/// ref 是**内部标识**（`import_media_items` 的 `"<chat_id>:<message_id>"`）；
/// 非 `数字:数字` 形态（老数据 / 脏数据）返回 None —— 调用方按「不可缓存」跳过，
/// 绝不让一个坏 ref 阻断整批入队。
fn parse_tg_ref_coords(ref_key: &str) -> Option<(i64, i64)> {
    let (chat, msg) = ref_key.trim().rsplit_once(':')?;
    let chat_id = chat.trim().parse::<i64>().ok()?;
    let message_id = msg.trim().parse::<i64>().ok()?;
    Some((chat_id, message_id))
}

/// 分集的「可缓存来源」ref：主源 tg 且 ref 非空优先，其次任一 tg 备用源。
///
/// 与 `EpisodeView::has_recacheable_source` 的判据**同一口径**（不含 has_bytes）——
/// 「缓存逻辑与来源绑定」意味着判据对象是**这一集的可用来源集合**，
/// 而不是当前主源（主源 local + 备用源 tg 的集同样可缓存，BUG-261 现象 3）。
fn episode_recache_ref(ep: &crate::media::EpisodeView) -> Option<&str> {
    if ep.source.as_deref() == Some("tg") {
        if let Some(r) = ep.ref_key.as_deref().filter(|s| !s.trim().is_empty()) {
            return Some(r);
        }
    }
    ep.sources
        .iter()
        .find(|s| {
            s.source.as_deref() == Some("tg")
                && s.ref_key.as_deref().is_some_and(|r| !r.trim().is_empty())
        })
        .and_then(|s| s.ref_key.as_deref())
}

/// 剧集级「补缺」的**缺口计算**（BUG-261；BUG-903 R1 抽出为纯库函数）。
///
/// 收集这部剧里 `has_bytes != Present` 的分集，解析各自**可缓存来源**的 ref
/// （`episode_recache_ref`：主源 tg 优先，其次任一 tg 备用源），按 chat 聚组。
/// 返回 `(batches, skipped)`：
///
/// - `batches`：按 chat 聚的组（同 chat 的多集合并为**一个**任务）；
/// - `skipped`：ref 非 tg / 缺失的缺失集，**必须**带原因 ——「不得静默」是
///   BUG-261 修复后判据 4 的硬要求，静默跳过等于把「缺来源」伪装成「已处理」。
///
/// 任务键用 `b:` 前缀（batch），与单条 `m:` / 相册 `g:` 的键空间互不相交：
/// 同一批次重复点击命中活跃任务直接复用（幂等），且**不会**与单条任务的键相撞
/// —— store 的活跃任务复用按 item_key 整体命中，键相撞会把同组其余消息吞掉。
/// 只读媒体库、零 TG 依赖（BUG-903 R1：宿主 daemon 算缺口，入队转发 orig-tg）。
/// 返回 `None` = 剧集不存在。
pub async fn compute_series_missing(
    store: &crate::store::Store,
    id: i64,
) -> Result<Option<(Vec<GapBatch>, Vec<serde_json::Value>)>, libsql::Error> {
    let Some(d) = store.get_series(id).await? else {
        return Ok(None);
    };

    // ── 收集缺失集的可缓存坐标（主源 tg 优先，其次备用源）──
    let mut by_chat: std::collections::BTreeMap<i64, Vec<i64>> = std::collections::BTreeMap::new();
    let mut skipped: Vec<serde_json::Value> = Vec::new();
    for ep in &d.episodes {
        if ep.has_bytes {
            continue; // 有字节的集不在「补缺」范围
        }
        match episode_recache_ref(ep).and_then(parse_tg_ref_coords) {
            Some((chat_id, message_id)) => {
                by_chat.entry(chat_id).or_default().push(message_id);
            }
            None => skipped.push(json!({
                "itemId": ep.item_id,
                "reason": NO_RECACHEABLE_REF_REASON,
            })),
        }
    }
    Ok(Some((
        by_chat
            .into_iter()
            .map(|(chat_id, mut message_ids)| {
                message_ids.sort_unstable();
                message_ids.dedup();
                GapBatch { chat_id, message_ids }
            })
            .collect(),
        skipped,
    )))
}

/// `PATCH /api/media/episodes/:id` — 改单集标题 / 介绍 / 集号 / 季号。
///
/// 集号允许任意值（2、3…不必从 1 连续）。
///
/// **手工改集号撞号 ⇒ 409，不对调**（BUG-720，用户 2026-11-02 第 5 条）：
/// 「8(X) 已知存在, 修改为 1(正确号)」时旧实现回「保存后两集将对调」并真的换了位置
/// —— 用户判定「这部分逻辑完全错误，当成正确逻辑处理」。改号只该动**这一条**；
/// 目标槽被占就是冲突，把「谁占着」告诉用户，由他决定先改哪一条。
/// 对调只保留给**显式移动**（上移 / 下移，见 `move_media_episode`）。
pub async fn patch_media_episode(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeEdit>,
) -> Result<impl IntoResponse, ApiError> {
    // 集号/季号是位置，必须 >= 1：0 与负数会被哨兵机制误当作空闲槽，
    // 在入口挡掉比在 SQL 层留下隐患可靠。
    if matches!(body.episode_no, Some(n) if n < 1) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "episodeNo must be >= 1",
        ));
    }
    if matches!(body.season, Some(n) if n < 1) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "season must be >= 1",
        ));
    }
    let ok = st.store.update_episode(id, &body).await.map_err(|e| match e {
        // 撞号是**用户可修正的输入冲突**，不是服务端故障 ⇒ 409，并把
        // 「哪个号被哪一条占着」原样带回（消息由 `place_episode_in_slot` 生成）。
        libsql::Error::Misuse(m) => ApiError::new(StatusCode::CONFLICT, &m),
        other => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &other.to_string()),
    })?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "episode not found"));
    }
    Ok(Json(json!({"ok": true})))
}

/// `POST /api/media/episodes/:id/move` — 剧集内换位（`{"dir":"up"|"down"}`）。
///
/// 只与**同季相邻**的一集交换槽位：集号可以跳号，整季重排会把用户编好的号抹平。
/// 已在边界（没有相邻分集）返回 `moved: false`，让界面能如实提示而不是假装成功。
pub async fn move_media_episode(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeMove>,
) -> Result<impl IntoResponse, ApiError> {
    let moved = st
        .store
        .move_episode(id, body.dir == "up")
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true, "moved": moved})))
}

// ── 备用来源（BUG-039 冲突1：同一集有多个缓存来源）─────────────────────────

#[derive(Deserialize)]
pub struct EpisodeSourceReq {
    #[serde(rename = "itemId")]
    item_id: i64,
}

/// `POST /api/media/episodes/:id/sources` — 挂条目为该集备用源（幂等）。
pub async fn attach_episode_source(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeSourceReq>,
) -> Result<impl IntoResponse, ApiError> {
    let attached = st
        .store
        .attach_episode_source(id, body.item_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    // BUG-1350：挂源是写路径，收尾按 verdict/height 重算一次；人工锁定集由底层短路。
    let primary_picked = st
        .store
        .auto_pick_primary(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({
        "ok": true,
        "attached": attached,
        "primaryPicked": primary_picked,
    })))
}

/// `POST /api/media/episodes/:id/sources/primary` — 主备切换（item 必须已是备用源）。
pub async fn switch_episode_source(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeSourceReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .switch_episode_source(id, body.item_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

/// `DELETE /api/media/episodes/:id/sources/:item_id?deleteLocal=1` — 摘除备用源。
///
/// BUG-1087：默认只摘关联、内容保留（既有语义不变，`deleteLocal` 带 default）。
/// 勾了 `deleteLocal` 时受控删除本地字节 + 条目：先确认该 item **只被这一集引用**，
/// 否则 422 拒绝（删掉仍挂在别集的条目会制造死链 —— D24-A 引用纪律）。
/// 引用归零后复用 `delete_media_item` 的完整链（清 TG 标记 → 删字节 → 删条目），
/// 不新写第二套删字节逻辑。
#[derive(Deserialize)]
pub struct DetachSourceReq {
    /// BUG-1317：不能让 axum 把 query 直接反序列化成 `bool` —— serde_urlencoded
    /// 只收 `true`/`false`，前端按端点契约发的 `deleteLocal=1` 会在 handler 之前
    /// 被 400 拒绝（422/业务校验根本没机会跑，本地内容永远删不掉）。
    /// 先收成字符串，由 `parse_delete_local` 统一解析并给出 422。
    #[serde(default, rename = "deleteLocal")]
    pub delete_local: Option<String>,
}

/// BUG-1317：`deleteLocal` 的 wire 契约。0/1/true/false 都接受（大小写和空白容忍），
/// 缺省 false；非法值与空串 422（不是 axum 的 400，业务错误必须可检索）。
fn parse_delete_local(raw: Option<&str>) -> Result<bool, ApiError> {
    let Some(raw) = raw else { return Ok(false) };
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(true),
        "0" | "false" => Ok(false),
        _ => Err(ApiError::with_code(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid-delete-local",
            &format!("invalid deleteLocal: {raw}"),
        )),
    }
}

pub async fn detach_episode_source(
    State(st): State<Arc<AppState>>,
    Path((id, item_id)): Path<(i64, i64)>,
    Query(req): Query<DetachSourceReq>,
) -> Result<impl IntoResponse, ApiError> {
    // BUG-1317：query 解析必须先于任何业务分支；非法值 422，不再让 axum 抢跑 400。
    let delete_local = parse_delete_local(req.delete_local.as_deref())?;
    if delete_local {
        let refs = st
            .store
            .item_episode_ref_count(item_id)
            .await
            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
        if refs == 0 {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("item {item_id} is not attached to any episode; nothing to detach locally"),
            ));
        }
        if refs > 1 {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!(
                    "item {item_id} is still referenced by {refs} episodes; \
                     refusing to delete local bytes (would leave dead links)"
                ),
            ));
        }
    }

    st.store
        .detach_episode_source(id, item_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;

    let mut body = json!({"ok": true, "localDeleted": delete_local});
    if delete_local {
        // 引用已归零：复用 delete_media_item 的全部纪律（先清 TG 标记，再删字节，
        // 删失败如实带 bytesError），不在此处复制第二份逻辑。
        let deleted = delete_media_item(State(st.clone()), Path(item_id)).await?;
        if let Some(v) = deleted.0.get("bytesRemoved") {
            body["bytesRemoved"] = v.clone();
        }
        if let Some(v) = deleted.0.get("bytesError") {
            body["bytesError"] = v.clone();
        }
    }
    Ok(Json(body))
}

// ── 集级图片挂载（BUG-168）─────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct EpisodeImagesReq {
    #[serde(rename = "itemIds")]
    item_ids: Vec<i64>,
}

/// `POST /api/media/episodes/:id/images` — 挂图（**replace-all** 语义，BUG-168）。
/// 按 `itemIds` 数组顺序重写该集的图片位；集不存在 → 404，
/// 混入非 photo 条目 → 422（附明细，不静默过滤）。
pub async fn attach_episode_images(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<EpisodeImagesReq>,
) -> Result<impl IntoResponse, ApiError> {
    let exists = st
        .store
        .row_opt("SELECT 1 FROM media_episode WHERE id = ?1", params![id])
        .await
        .map_err(|e| media_write_error(&st, "attach-images-exists", &e))?;
    if exists.is_none() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "episode not found"));
    }
    let kinds = st
        .store
        .item_kinds(&body.item_ids)
        .await
        .map_err(|e| media_write_error(&st, "attach-images-kind", &e))?;
    let rejected: Vec<i64> = body
        .item_ids
        .iter()
        .filter(|id| kinds.get(*id).map(|k| k != "photo").unwrap_or(true))
        .copied()
        .collect();
    if !rejected.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("only photo items can be attached as episode images, rejected: {rejected:?}"),
        ));
    }
    let attached = st
        .store
        .attach_episode_images(id, &body.item_ids)
        .await
        .map_err(|e| media_write_error(&st, "attach-images", &e))?;
    // BUG-1169：挂图改变了该集的主图/详情，广播让详情缓存失效重读。
    emit_media_changed(
        &st,
        json!({"action": "attach-images", "episodeId": id, "attached": attached}),
    );
    Ok(Json(json!({"ok": true, "attached": attached})))
}

/// `DELETE /api/media/episodes/:id/images/:item_id` — 摘除一张挂图（幂等，BUG-168）。
/// 未挂过也 200（`removed:0` 如实回报，不伪装失败也不伪装成功）。
pub async fn detach_episode_image(
    State(st): State<Arc<AppState>>,
    Path((id, item_id)): Path<(i64, i64)>,
) -> Result<impl IntoResponse, ApiError> {
    let removed = st
        .store
        .detach_episode_image(id, item_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(
        json!({"ok": true, "removed": if removed { 1 } else { 0 }}),
    ))
}

// ── 集的统一挂载读模型（D1=B 第一步）──────────────────────────────────────

/// `GET /api/media/episodes/:id/bindings` — 集的**统一挂载读模型**（纯只读）。
///
/// 把主条目 / 备用源 / 挂图收敛成一个有序列表，每项带 `role`
/// （`main` | `alternate` | `image`；`segment` 为片段占位，本步不产出行）。
/// UNION 现有三张表，**不搬迁任何行、不碰任何写路径**。
/// 集不存在 → 404（与 `attach_episode_images` 同一口径，不静默返回空列表）。
pub async fn list_episode_bindings(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let exists = st
        .store
        .row_opt("SELECT 1 FROM media_episode WHERE id = ?1", params![id])
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if exists.is_none() {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "episode not found"));
    }
    let items = st
        .store
        .list_episode_bindings(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": items})))
}

/// `DELETE /api/media/episodes/:id` — 从剧集中移除单集（内容保留）。
pub async fn delete_media_episode(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .remove_episode(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

// ---- 内容类型（BUG-1283 / 方案 D）----

/// 自定义 code 白名单：小写字母/数字/下划线/连字符，1–32 字符。
/// 落库值会出现在 URL 与 JSON 里，禁止空格/斜杠/中文等需要转义的字符。
fn valid_content_type_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 32
        && code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// `GET /api/media/content-types` — 含禁用项（设置页要能重新启用）。
pub async fn list_content_types(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let items = st
        .store
        .content_types()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": items})))
}

#[derive(Deserialize)]
pub struct CreateContentTypeReq {
    code: String,
    label: String,
    #[serde(default = "content_type_playable_default")]
    playable: bool,
    #[serde(default)]
    sort: i64,
}

fn content_type_playable_default() -> bool {
    true
}

/// `POST /api/media/content-types` — 新增自定义类型（内置 code 冲突 409）。
pub async fn create_content_type(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateContentTypeReq>,
) -> Result<impl IntoResponse, ApiError> {
    let code = body.code.trim().to_lowercase();
    if !valid_content_type_code(&code) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "contentType code must be 1-32 chars of [a-z0-9_-]",
        ));
    }
    let label = body.label.trim();
    if label.is_empty() || label.chars().count() > 32 {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "contentType label must be 1-32 chars",
        ));
    }
    if st
        .store
        .content_types()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .iter()
        .any(|x| x.code == code)
    {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "contentType code already exists",
        ));
    }
    st.store
        .create_content_type(&code, label, body.playable, body.sort)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"code": code})))
}

#[derive(Deserialize, Default)]
pub struct UpdateContentTypeReq {
    label: Option<String>,
    playable: Option<bool>,
    sort: Option<i64>,
    enabled: Option<bool>,
}

/// `PATCH /api/media/content-types/:code` — 内置项也允许改 label/playable/sort/enabled。
pub async fn patch_content_type(
    State(st): State<Arc<AppState>>,
    Path(code): Path<String>,
    Json(body): Json<UpdateContentTypeReq>,
) -> Result<impl IntoResponse, ApiError> {
    if let Some(label) = body.label.as_deref() {
        let label = label.trim();
        if label.is_empty() || label.chars().count() > 32 {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "contentType label must be 1-32 chars",
            ));
        }
    }
    let ok = st
        .store
        .update_content_type(
            &code,
            body.label.as_deref(),
            body.playable,
            body.sort,
            body.enabled,
        )
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "contentType not found"));
    }
    Ok(Json(json!({"ok": true})))
}

/// `DELETE /api/media/content-types/:code` — 内置项拒绝删除（只禁用），
/// 自定义项删除时把存量回填到 `other`。
pub async fn delete_content_type(
    State(st): State<Arc<AppState>>,
    Path(code): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    match st
        .store
        .delete_content_type(&code)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
    {
        crate::media::ContentTypeDeleteResult::Deleted => Ok(Json(json!({"ok": true}))),
        crate::media::ContentTypeDeleteResult::NotFound => {
            Err(ApiError::new(StatusCode::NOT_FOUND, "contentType not found"))
        }
        crate::media::ContentTypeDeleteResult::Builtin => Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "builtin contentType can only be disabled, not deleted",
        )),
    }
}

// ---- 标签 ----

/// `GET /api/media/tags`
pub async fn list_media_tags(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let list = st
        .store
        .list_tags()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": list})))
}

#[derive(Deserialize)]
pub struct CreateTagReq {
    name: String,
    color: Option<String>,
}

/// `POST /api/media/tags` — 重名幂等返回既有 id。
pub async fn create_media_tag(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateTagReq>,
) -> Result<impl IntoResponse, ApiError> {
    if body.name.trim().is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "tag name required"));
    }
    if body.name.trim().chars().count() > crate::media::MAX_TAG_CHARS {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            &format!("tag name exceeds {} chars", crate::media::MAX_TAG_CHARS),
        ));
    }
    let id = st
        .store
        .create_tag(body.name.trim(), body.color.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize)]
pub struct UpdateTagReq {
    name: Option<String>,
    color: Option<String>,
}

/// `PATCH /api/media/tags/:id`
pub async fn patch_media_tag(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateTagReq>,
) -> Result<impl IntoResponse, ApiError> {
    if let Some(n) = body.name.as_deref() {
        if n.trim().chars().count() > crate::media::MAX_TAG_CHARS {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                &format!("tag name exceeds {} chars", crate::media::MAX_TAG_CHARS),
            ));
        }
    }
    let ok = st
        .store
        .update_tag(id, body.name.as_deref(), body.color.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    if !ok {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "tag not found"));
    }
    Ok(Json(json!({"ok": true})))
}

/// `DELETE /api/media/tags/:id`
pub async fn delete_media_tag(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .delete_tag(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

// ---- BUG-1250 水印黑名单标识（与标记/标签零共享；命中只做标识，不写 verdict）----

/// 归一化黑名单匹配：去首尾空白 + ASCII 大小写折叠（与 store 落库口径一致）。
fn blacklist_fold(s: &str) -> String {
    s.trim()
        .chars()
        .map(|c| if c.is_ascii_uppercase() { c.to_ascii_lowercase() } else { c })
        .collect()
}

/// `GET /api/media/watermark-blacklist`
pub async fn list_watermark_blacklist(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let list = st
        .store
        .list_watermark_blacklist()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": list})))
}

#[derive(Deserialize)]
pub struct CreateBlacklistReq {
    text: String,
    /// 三态：black / white / middle；缺省按 black（兼容旧调用方）。
    #[serde(default = "default_list_state")]
    state: String,
}

fn default_list_state() -> String {
    "black".to_string()
}

/// `POST /api/media/watermark-blacklist` — 重名幂等并更新态；空白/纯标点拒绝 422。
pub async fn create_watermark_blacklist(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateBlacklistReq>,
) -> Result<impl IntoResponse, ApiError> {
    let cleaned = body.text.trim();
    if cleaned.is_empty() || cleaned.chars().all(|c| !c.is_alphanumeric()) {
        return Err(ApiError::with_code(
            StatusCode::UNPROCESSABLE_ENTITY,
            "empty-blacklist",
            "watermark list text must contain a letter or digit",
        ));
    }
    let id = st
        .store
        .create_watermark_blacklist(cleaned, &body.state)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize)]
pub struct PatchBlacklistReq {
    state: String,
}

/// `PATCH /api/media/watermark-blacklist/:id` — 只改三态，不识别、不写 verdict。
pub async fn patch_watermark_blacklist(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<PatchBlacklistReq>,
) -> Result<impl IntoResponse, ApiError> {
    let changed = st
        .store
        .set_watermark_list_state(id, &body.state)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": changed, "state": crate::media::watermark_list_state_or_black(&body.state)})))
}

/// `DELETE /api/media/watermark-blacklist/:id`
pub async fn delete_watermark_blacklist(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .delete_watermark_blacklist(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

// ---- 自定义标记（BUG-1274 / WM10：与标签零共享）----

/// `GET /api/media/marks`
pub async fn list_media_marks(
    State(st): State<Arc<AppState>>,
) -> Result<impl IntoResponse, ApiError> {
    let list = st
        .store
        .list_marks()
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"items": list})))
}

#[derive(Deserialize)]
pub struct CreateMarkReq {
    name: String,
    color: Option<String>,
}

/// `POST /api/media/marks` — 重名幂等返回既有 id。
pub async fn create_media_mark(
    State(st): State<Arc<AppState>>,
    Json(body): Json<CreateMarkReq>,
) -> Result<impl IntoResponse, ApiError> {
    if body.name.trim().is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "mark name required"));
    }
    if body.name.trim().chars().count() > crate::media::MAX_MARK_CHARS {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            &format!("mark name exceeds {} chars", crate::media::MAX_MARK_CHARS),
        ));
    }
    let id = st
        .store
        .create_mark(body.name.trim(), body.color.as_deref())
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"id": id})))
}

/// `DELETE /api/media/marks/:id`
pub async fn delete_media_mark(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .delete_mark(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct MarkSetReq {
    #[serde(rename = "markIds", default)]
    mark_ids: Vec<i64>,
}

/// `PUT /api/media/items/:id/marks`
pub async fn set_media_item_marks(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
    Json(body): Json<MarkSetReq>,
) -> Result<impl IntoResponse, ApiError> {
    st.store
        .set_item_marks(id, &body.mark_ids)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({"ok": true})))
}

/// `GET /api/media/items/:id/marks` — 纯读，item 不存在返回空集合。
pub async fn get_media_item_marks(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<impl IntoResponse, ApiError> {
    let mark_ids = st
        .store
        .get_item_mark_ids(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;
    Ok(Json(json!({ "markIds": mark_ids })))
}

// ---- 本地目录扫描 ----

#[derive(Deserialize)]
pub struct ScanReq {
    path: String,
    max: Option<usize>,
}

/// `POST /api/media/scan` — 递归扫描本地目录，返回可识别媒体（供导入前预览）。
pub async fn scan_media_dir(
    State(st): State<Arc<AppState>>,
    Json(body): Json<ScanReq>,
) -> Result<impl IntoResponse, ApiError> {
    // 去掉结尾多余分隔符：`D:\test_videos\` / `D:/test_videos/` 这类用户输入
    // 在 Windows 上会被判定为非目录，先归一化再校验。
    let trimmed = body.path.trim();
    let cleaned = trimmed.trim_end_matches(|c| c == '\\' || c == '/');
    let root = std::path::PathBuf::from(if cleaned.is_empty() { trimmed } else { cleaned });
    if !root.is_dir() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            &format!("not a directory: {}", body.path),
        ));
    }
    let found = scan_dir(&root, body.max.unwrap_or(5000)).map_err(|e| {
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &format!("scan failed: {e}"))
    })?;
    st.push_log(&format!(
        "/api/media/scan {} -> {} file(s)",
        body.path,
        found.len()
    ));
    Ok(Json(json!({"items": found, "count": found.len()})))
}

// ---- 内嵌独立网页调试界面 ----

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-1317：`?deleteLocal=1` 必须进业务分支，不再被 axum 的裸 bool 400 拦在 handler 外。
    #[test]
    fn parse_delete_local_accepts_numeric_booleans_bug1317() {
        assert_eq!(parse_delete_local(None).unwrap(), false);
        assert_eq!(parse_delete_local(Some("1")).unwrap(), true);
        assert_eq!(parse_delete_local(Some("true")).unwrap(), true);
        assert_eq!(parse_delete_local(Some(" TRUE ")).unwrap(), true);
        assert_eq!(parse_delete_local(Some("0")).unwrap(), false);
        assert_eq!(parse_delete_local(Some("false")).unwrap(), false);
        for bad in ["2", "yes", ""] {
            let e = parse_delete_local(Some(bad)).unwrap_err();
            assert_eq!(e.status, StatusCode::UNPROCESSABLE_ENTITY, "bad={bad}");
        }
    }

    /// BUG-1317 端到端：`deleteLocal=1` 必须真的摘除备用源并删掉本地字节/条目，
    /// 不能只在 query 解析层「没报 400」。装回裸 bool 时此用例连编译前契约都不成立。
    #[tokio::test]
    async fn detach_source_delete_local_numeric_string_removes_bytes_bug1317() {
        let dir = scratch_dir("detach_delete_local_1");
        let st = state_in_download_dir(&dir).await;

        let series = st.store.create_series("S", None, "series", None, None).await.unwrap();
        let main = st.store.upsert_media_item("local", "main", "m.mp4", "video", None, None, None, None).await.unwrap();
        let ep = st.store.add_episode_ranged(series, main, 1, 1, None).await.unwrap();

        let file = dir.join("alt.mp4");
        std::fs::write(&file, vec![7u8; 321]).unwrap();
        let alt = st.store.upsert_media_item(
            "local", "alt", "a.mp4", "video",
            Some(&file.to_string_lossy()), Some(321), None, None,
        ).await.unwrap();
        st.store.attach_episode_source(ep, alt).await.unwrap();
        assert_eq!(st.store.item_episode_ref_count(alt).await.unwrap(), 1);

        let result = detach_episode_source(
            State(st.clone()),
            Path((ep, alt)),
            Query(DetachSourceReq { delete_local: Some("1".to_string()) }),
        ).await;
        assert!(result.is_ok(), "deleteLocal=1 必须被接受而不是 400");

        assert!(!file.exists(), "备用源本地字节必须真的被删");
        assert!(st.store.get_media_item(alt).await.unwrap().is_none(), "条目必须真的被删");
        assert_eq!(st.store.item_episode_ref_count(alt).await.unwrap(), 0);
        assert!(st.store.get_media_item(main).await.unwrap().is_some(), "主源不受影响");
    }
    /// BUG-339：进程级 env 与**真实墙钟**都会跨并行测试互相干扰。凡以真实
    /// `sleep` / `Instant` 作断言阈值、且阈值在秒级的用例共用这一把锁，避免全量并行时
    /// CPU/磁盘争用把 400ms 掐断拉长、烧穿 2s 累计墙钟 ⇒ 时序用例假红。
    /// 不纳入：`cancel_aborts_an_in_flight_download_in_seconds_not_ninety` 的阈值是
    /// 10s/20s（宽松），且它会持锁约 10s，纳入反而把全量测试拖成串行长尾。
    /// 锁只作用于测试，不触碰任何产品代码。
    static TIMING_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// BUG-1201：批量生成必须保序去重，否则同键会被重复提交（即使服务端单飞，
    /// 前端也会拿到重复结果行）。
    #[test]
    fn sprite_batch_dedups_ids_keeping_order_bug1201() {
        assert_eq!(
            super::dedup_sprite_ids(vec![9, 3, 9, 1, 3, 7]),
            vec![9, 3, 1, 7]
        );
        assert!(super::dedup_sprite_ids(vec![]).is_empty());
    }

    /// BUG-1201 M5：浏览图完成标记必须随内容键失效；取帧与换图候选同口径。
    #[test]
    fn sprite_poster_storage_contract_bug1201() {
        let dir = std::path::PathBuf::from("sprites");
        let rev = super::sprite_rev_of(&super::MediaPreviewSettings::default());
        assert_eq!(
            super::sprite_poster_marker(&dir, "hash-abc", &rev),
            dir.join("hash-abc.v4-768-4-88-4.poster.done")
        );
        assert_eq!(super::sprite_poster_tile_index(1), 0);
        assert_eq!(super::sprite_poster_tile_index(10), 5);
        assert_eq!(super::sprite_poster_tile_index(11), 5);
    }

    /// BUG-1301 + BUG-1302 + BL8：默认 768 / q:v 4 / JPEG 88 / rev v4；
    /// 四项参数已配置化并参与版本键，改配置必须换文件名。
    /// BL8 把长边从 384 提到 768：384 格的水印字高不足以让 PP-OCRv5 认出中文。
    #[test]
    fn sprite_clarity_contract_bug1301_and_bug1302() {
        let src = include_str!("routes.rs");
        assert!(src.contains("tile_long: 768,"), "default tile long edge must be 768 (BL8)");
        assert!(src.contains("sprite_quality: 4,"), "default mjpeg quality must be 4");
        assert!(src.contains("poster_quality: 88,"), "default poster JPEG quality must be 88");
        assert!(src.contains("pub const SPRITE_BASE_REV: &str = \"v4\""), "rev base must invalidate v3 files");
        assert!(
            src.contains("JpegEncoder::new_with_quality(&mut out, quality)"),
            "poster JPEG quality must come from settings"
        );
        assert!(
            src.contains("sprite_quality.as_str()"),
            "ffmpeg mjpeg quality must come from settings"
        );

        let mut cfg = super::MediaPreviewSettings::default();
        let base = super::sprite_rev_of(&cfg);
        cfg.tile_long = 512;
        cfg.poster_quality = 95;
        assert_ne!(base, super::sprite_rev_of(&cfg));
        assert!(super::sprite_rev_of(&cfg).starts_with("v4-512-4-95-4"));
    }

    /// BUG-1302 M2：配置范围必须严格校验，不能静默夹值（界面显示与生效值分裂）。
    #[test]
    fn media_preview_patch_ranges_and_keys_bug1302() {
        let ok = super::normalize_media_preview_patch(super::MediaPreviewSettingsPatch {
            tile_long: Some(512),
            sprite_quality: Some(3),
            poster_quality: Some(95),
            interval_min_secs: Some(6),
        })
        .expect("valid patch");
        assert_eq!(
            ok,
            vec![
                ("media.preview.tile_long", "512".to_string()),
                ("media.preview.sprite_quality", "3".to_string()),
                ("media.preview.poster_quality", "95".to_string()),
                ("media.preview.interval_min_secs", "6".to_string()),
            ]
        );
        for bad in [
            super::MediaPreviewSettingsPatch { tile_long: Some(400), sprite_quality: None, poster_quality: None, interval_min_secs: None },
            super::MediaPreviewSettingsPatch { tile_long: None, sprite_quality: Some(1), poster_quality: None, interval_min_secs: None },
            super::MediaPreviewSettingsPatch { tile_long: None, sprite_quality: None, poster_quality: Some(80), interval_min_secs: None },
            super::MediaPreviewSettingsPatch { tile_long: None, sprite_quality: None, poster_quality: None, interval_min_secs: Some(31) },
        ] {
            assert!(super::normalize_media_preview_patch(bad).is_err());
        }
        let empty = super::normalize_media_preview_patch(super::MediaPreviewSettingsPatch {
            tile_long: None, sprite_quality: None, poster_quality: None, interval_min_secs: None,
        })
        .expect("empty patch is a no-op, not an error");
        assert!(empty.is_empty());
    }

    /// BUG-1302 M2：ffmpeg 未启用 / 不可解析时配置与任务必须被 409 挡住。
    #[test]
    fn media_preview_gate_reason_bug1302() {
        let mut cfg = super::MediaPreviewSettings::default();
        assert_eq!(super::preview_gate_reason(&cfg), None);
        cfg.ffmpeg_enabled = false;
        assert!(super::preview_gate_reason(&cfg).is_some_and(|r| r.contains("已停用")));
        cfg.ffmpeg_enabled = true;
        cfg.ffmpeg_available = false;
        assert!(super::preview_gate_reason(&cfg).is_some_and(|r| r.contains("不可用")));
    }

    /// BUG-1302 M4：目标帧与雪碧图 floor(count/2) 同口径，且永不越过时长。
    #[test]
    fn preview_target_secs_matches_sprite_middle_tile_bug1302() {
        assert_eq!(super::preview_target_secs(100, 4), 48);
        assert_eq!(super::preview_target_secs(10, 4), 4);
        assert_eq!(super::preview_target_secs(1, 4), 0);
        assert_eq!(super::preview_target_secs(1000, 4), 500);
        assert_eq!(super::preview_target_secs(0, 4), 0);
    }

    /// BUG-1206：两种产物事实不能被单一状态吞掉。反向证伪：把只读状态改回
    /// `sprite_ready && poster_ready ? ready : missing` 时本用例必败。
    #[test]
    fn sprite_status_keeps_saved_sprite_visible_bug1206() {
        assert_eq!(super::sprite_status_of(true, true), "ready");
        assert_eq!(super::sprite_status_of(true, false), "sprite_only");
        assert_eq!(super::sprite_status_of(false, true), "poster_only");
        assert_eq!(super::sprite_status_of(false, false), "missing");
    }

    /// BUG-1206：浏览图编码失败但雪碧图已落盘 ⇒ 可行动状态 + 原文保留。
    #[test]
    fn sprite_generate_status_keeps_reason_with_saved_sprite_bug1206() {
        let err = "encode browse poster: The encoder or decoder for Jpeg does not support the color type Rgba8";
        let (status, reason) = super::sprite_generate_status(err, true);
        assert_eq!(status, "sprite_only");
        assert_eq!(reason, err);
        let (status, reason) = super::sprite_generate_status(err, false);
        assert_eq!(status, "failed");
        assert_eq!(reason, err);
    }

    /// BUG-1205：Rgba8 裁片必须经唯一出口按 alpha 合成白底后编码 JPEG。
    /// 反向证伪：把 `encode_poster_jpeg` 换成直接 `write_to(Jpeg)` 必败。
    #[test]
    fn poster_jpeg_encoder_flattens_alpha_bug1205() {
        let mut tile = image::RgbaImage::new(2, 1);
        tile.put_pixel(0, 0, image::Rgba([10, 20, 30, 255]));
        tile.put_pixel(1, 0, image::Rgba([200, 100, 50, 0]));
        let bytes = super::encode_poster_jpeg(&tile, 88).expect("Rgba8 must encode via RGB8");
        let decoded = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg)
            .expect("encoded bytes must be JPEG")
            .to_rgb8();
        let close = |a: u8, b: u8| (a as i32 - b as i32).abs() <= 4;
        let opaque = decoded.get_pixel(0, 0).0;
        let transparent = decoded.get_pixel(1, 0).0;
        assert!(close(opaque[0], 10) && close(opaque[1], 20) && close(opaque[2], 30));
        // JPEG 有色度抽样，白底紧邻彩色像素会有几十以内偏差；白底判据取 >=240，
        // 足以区分「合成白底」与旧 `to_rgb8()` 直接丢弃 alpha 的 [200,100,50]。
        assert!(transparent.iter().all(|&v| v >= 240),
            "alpha=0 must flatten toward white: opaque={opaque:?} transparent={transparent:?}");
    }

    /// BUG-1201：失败分型不能折叠成「生成失败」，原文要原样带回去给用户。
    #[test]
    fn sprite_batch_error_types_keep_reason_bug1201() {
        let cases = [
            ("sprite generation exhausted after 5 attempts: decode", "exhausted"),
            ("sprite generation throttled until 1234: decode", "throttled"),
            ("ffmpeg disabled (Settings -> Plugins -> FFmpeg)", "disabled"),
            ("ffmpeg not available", "no_ffmpeg"),
            ("media item not found", "not_found"),
            ("ffmpeg sprite failed: bad stream", "failed"),
        ];
        for (err, want) in cases {
            let (status, reason) = super::classify_sprite_error(err);
            assert_eq!(status, want, "classify {err}");
            assert_eq!(reason, err, "reason must be verbatim");
        }
    }

    use super::delete_media_item;
    use super::MAX_AUTO_ATTEMPTS;
    use super::download_limits;
    use super::delivery_due_secs;
    use super::all_cache_tasks_payload;
    use super::cache_tasks_payload;
    use super::clean_title;
    use super::item_title_from_facts;
    use super::import_cached_file;
    use super::create_media_series;
    use super::list_all_cache_tasks;
    use super::list_episode_bindings;
    use super::merge_media_series;
    use super::normalized_series_name;
    use super::parse_stream_speed;
    use super::parse_stream_start;
    use super::encode_profile_for;
    use super::proxy_variant;
    use super::proxy_variant_for;
    use super::proxy_content_key;
    use super::EncodeProfile;
    use super::acquire_transcode_role;
    use super::reclaim_transcode_slot;
    use super::transcode_inflight;
    use super::wait_for_transcode;
    use super::Role;
    use super::TranscodeKey;
    use super::patch_media_series;
    use super::resolve_ffmpeg_from;
    use super::speed_video_filter;
    use super::atempo_filter;
    use super::transformed_duration;
    use super::serve_local_file;
    use super::MergeSeriesReq;
    // BUG-129：409 判据要直接调 handler（状态码与错误信息都只在 handler 层可见）。
    use super::add_media_episode;
    use super::EpisodeReq;
    use super::defer_failure;
    use super::read_failure_record;
    use super::record_transcode_failure;
    use super::retry_delay_secs;
    use super::RETRY_BACKOFF_SECS;

    // ── BUG-714：`ffmpeg.hwencode` 必须是三态，缺键 = auto ────────────────
    //
    // 缺陷形态：缺键被读成「关」⇒ 本机 `h264_qsv` 实测可用却全程 libx264 软编，
    // 一集 300 s / 200 MB 的代理烤 2–3 分钟（用户侧「待转码 >1 分钟」）。
    //
    // 反向证伪：把缺键分支改回 `(false, false)` ⇒ 第一条断言变红。
    #[tokio::test]
    async fn bug714_hwencode_is_tri_state_with_auto_default() {
        let store = crate::store::Store::open(":memory:")
            .await
            .expect("in-memory store must open");
        let s = super::read_ffmpeg_settings(&store).await;
        assert!(
            !s.hwencode && s.hwencode_auto,
            "缺键必须落 auto（有实测可用的硬编就用），实测 on={} auto={}",
            s.hwencode,
            s.hwencode_auto
        );
        let cases: [(&str, bool, bool); 6] = [
            ("1", true, false),
            ("true", true, false),
            ("0", false, false),
            ("off", false, false),
            ("auto", false, true),
            ("", false, true),
        ];
        for (raw, want_on, want_auto) in cases {
            store.set_setting("ffmpeg.hwencode", raw).await.unwrap();
            let s = super::read_ffmpeg_settings(&store).await;
            assert_eq!(
                (s.hwencode, s.hwencode_auto),
                (want_on, want_auto),
                "raw={raw:?}"
            );
        }
    }

    // ── BUG-653：转码失败必须自带重试计划 ────────────────────────────────
    //
    // 缺陷形态是「失败标记只有 {at, reason}」⇒ 没有任何消费方可重试。
    //
    // 反向证伪：把 `retry_delay_secs` 改成恒返回 60 ⇒ 第一条断言变红；
    // 把 `record_transcode_failure` 里的 `attempts` 改成恒 1 ⇒ 第二条断言变红
    // （退避会永远停在第一档，等于每 60s 重烤一次、永不上台阶）。
    #[test]
    fn bug653_retry_ladder_is_monotonic_and_capped() {
        let ladder: Vec<u64> = (1u32..=7).map(retry_delay_secs).collect();
        assert_eq!(ladder[0], RETRY_BACKOFF_SECS[0], "首次失败必须先等最短一档");
        assert!(
            ladder.windows(2).all(|w| w[0] <= w[1]),
            "退避必须单调不减，实测 {ladder:?}"
        );
        assert_eq!(
            *ladder.last().unwrap(),
            RETRY_BACKOFF_SECS[RETRY_BACKOFF_SECS.len() - 1],
            "超过阶梯长度必须封顶，不能无限增长"
        );
        assert!(ladder[1] > ladder[0], "第二档必须比第一档长，否则等于没有退避");
    }

    // ── BUG-710：自动重试必须有终态 ──────────────────────────────────────
    //
    // 缺陷形态：`retry_delay_secs` 把下标夹在最后一档 ⇒ 第 6 次、第 60 次失败都排
    // 「6 小时后」，自愈循环永远认为还没到上限 ⇒ 界面一路显示「第 N 次 · HH:MM 自动重试」。
    //
    // 反向证伪：把 `record_transcode_failure` 里的 `exhausted` 改回恒 `false`
    // ⇒ 第一条断言变红（用尽后仍在排队）；把扫描侧的 `if rec.exhausted { continue; }`
    // 删掉 ⇒ 用尽条目会重新进自动队列 ⇒ 第三条断言变红。
    #[tokio::test]
    async fn bug710_auto_retry_stops_after_max_attempts() {
        let dir = std::env::temp_dir().join(format!(
            "orighub-bug710-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let key = "capkey";

        // 前 MAX-1 次：正常排期，未用尽。
        for _ in 1..MAX_AUTO_ATTEMPTS {
            record_transcode_failure(&dir, key, 7, "boom").await;
            let rec = read_failure_record(&dir, key).await.unwrap();
            assert!(!rec.exhausted, "还没到上限就不该是终态");
            assert!(rec.next_at > 0, "未用尽必须排下一次");
        }

        // 第 MAX 次：进入终态。
        record_transcode_failure(&dir, key, 7, "boom").await;
        let rec = read_failure_record(&dir, key).await.unwrap();
        assert_eq!(rec.attempts, MAX_AUTO_ATTEMPTS);
        assert!(rec.exhausted, "走完全部退避阶梯必须停下，不能无限重试");
        assert_eq!(rec.next_at, 0, "终态不再排期");

        // 再失败一次也仍然是终态（不会因为又跑了一次就复活）。
        record_transcode_failure(&dir, key, 7, "boom").await;
        let again = read_failure_record(&dir, key).await.unwrap();
        assert!(again.exhausted, "终态只能由用户手动解除");
        assert_eq!(again.next_at, 0);

        // 原因必须留住（C2：界面要直出 ffmpeg 的第一条有效错误）。
        assert_eq!(again.reason, "boom");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn bug653_failure_record_accumulates_attempts_and_pushes_next_at() {
        let dir = std::env::temp_dir().join(format!(
            "orighub-bug653-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let key = "testkey";

        record_transcode_failure(&dir, key, 42, "first\nboom line").await;
        let first = read_failure_record(&dir, key).await.expect("必须能读回");
        assert_eq!(first.attempts, 1);
        assert_eq!(first.item_id, 42, "自愈循环全靠这个字段反查源文件");
        assert_eq!(first.reason, "boom line", "只留最后一行非空 stderr");
        assert!(first.next_at > first.at, "必须排下一次重试");

        record_transcode_failure(&dir, key, 42, "second").await;
        let second = read_failure_record(&dir, key).await.expect("必须能读回");
        assert_eq!(second.attempts, 2, "重复失败必须累加次数，否则永远停在第一档");
        assert!(
            second.next_at > first.next_at,
            "第 2 次必须比第 1 次排得更远（{} vs {}）",
            second.next_at,
            first.next_at
        );
        assert_eq!(second.at, first.at, "首次失败时间不该被后来的失败覆盖");

        // 源文件不在时只推后、不累加（否则「没源可烤」会把 attempts 冲到上限）。
        defer_failure(&dir, key, second.clone(), "源文件不存在").await;
        let deferred = read_failure_record(&dir, key).await.unwrap();
        assert_eq!(deferred.attempts, second.attempts, "defer 不得累加次数");
        assert!(deferred.next_at > second.next_at);

        // BUG-637 时代的老标记（只有 at/reason）必须仍能读出来，否则存量失败没人管。
        std::fs::write(
            dir.join(format!("{key}2.failed.json")),
            r#"{"at":1700000000,"reason":"legacy"}"#,
        )
        .unwrap();
        let legacy = read_failure_record(&dir, "testkey2").await.expect("老格式必须兼容");
        assert_eq!(legacy.reason, "legacy");
        assert_eq!(legacy.item_id, 0, "老标记没有 itemId，自愈循环据此跳过而不是瞎猜");

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── BUG-291：代理文件名必须带编码档位指纹 ─────────────────────────────

    /// 判据 1（BUG-291）：**改编码档位 ⇒ 代理必失效**。
    ///
    /// 缺陷形态是「文件名只有 `(item_id, speed)`，命中判据只 `metadata()` 判存在」，
    /// 于是旧档位产出的代理会被永久沿用（BUG-289 实测某 4x 代理仍是旧档 30 fps）。
    /// 本测试锁住的是**可命中路径本身**：只要当前档位算出的名字与「旧档位 / 修复前
    /// 旧命名」算出的名字不同，陈旧代理就**不可能**再被 `:4285` 的 `metadata()` 命中，
    /// 也就必然重建。
    ///
    /// 反向证伪：把 `proxy_variant_for` 的函数体退回无指纹版本（签名不变）⇒
    /// 下面第 ① 条断言立刻变红（`673-speed-400.mp4` 会被重新命中）。
    #[test]
    fn bug291_encode_profile_change_invalidates_stale_proxy() {
        const ID: i64 = 673;
        // BUG-291/BUG-289：「旧档位」= ≥3x 曾按 **24 fps** 编码（BUG-289 修复后现行档位为 30 fps）。
        // 注意：这个值必须与 `encode_profile(400)` 至少差一个字段，否则下面的 `assert_ne!`
        // 会因为「新旧档位撞名」而变红——这正是指纹机制该拦住的情形。
        let stale_profile = EncodeProfile {
            preset: "ultrafast",
            crf: 28,
            fps: 24,
        };
        let current_4x = proxy_variant(&ID.to_string(), Some(400));

        // ① 修复前的旧命名（磁盘上真实存在的陈旧代理就是这个名字）绝不能被再命中。
        assert_ne!(
            current_4x,
            format!("{ID}-speed-400.mp4"),
            "BUG-291 回归：4x 代理名退化成无指纹的旧命名，陈旧代理会被 metadata() 命中沿用"
        );
        // ② 旧档位（30 fps）算出的名字 ≠ 现行档位名 ⇒ 改档位即失效重建。
        assert_ne!(
            current_4x,
            proxy_variant_for(&ID.to_string(), Some(400), stale_profile),
            "BUG-291 回归：改了 fps 之后代理名不变，旧档代理仍会被命中"
        );
        // ③ crf 变了名字也要变（指纹必须覆盖 crf，不只是 fps）。
        assert_ne!(
            current_4x,
            proxy_variant_for(
                &ID.to_string(),
                Some(400),
                EncodeProfile {
                    preset: "ultrafast",
                    crf: 20,
                    fps: 24
                }
            ),
            "BUG-291 回归：指纹未覆盖 crf"
        );
        // ④ preset 变了名字也要变。
        assert_ne!(
            current_4x,
            proxy_variant_for(
                &ID.to_string(),
                Some(400),
                EncodeProfile {
                    preset: "veryfast",
                    crf: 28,
                    fps: 24
                }
            ),
            "BUG-291 回归：指纹未覆盖 preset"
        );
        // ⑤ 形状断言：指纹必须落在倍速之后、扩展名之前，不得改变既有命名骨架。
        assert!(
            current_4x.starts_with(&format!("{ID}-speed-400-")) && current_4x.ends_with(".mp4"),
            "代理名形状应为 `<id>-speed-<n>-<指纹>.mp4`，实际：{current_4x}"
        );
        // ⑥ 不回归秒开：指纹必须**确定性**（同参数两次调用同名），否则每次都重转。
        assert_eq!(current_4x, proxy_variant(&ID.to_string(), Some(400)));
        // ⑦ 不推翻 BUG-226：不同变体（1x 兼容代理 / 各倍速）仍各自独立成文件。
        let compat = proxy_variant(&ID.to_string(), None);
        assert_ne!(compat, current_4x);
        assert_ne!(compat, proxy_variant(&ID.to_string(), Some(200)));
        assert_ne!(proxy_variant(&ID.to_string(), Some(200)), proxy_variant(&ID.to_string(), Some(300)));
        // ⑧ 兼容代理同样带指纹（其档位由 COMPAT_ENCODE_PROFILE 定义）。
        assert_ne!(compat, format!("{ID}.mp4"));
        assert_eq!(compat, proxy_variant_for(&ID.to_string(), None, encode_profile_for(None)));
    }

    // ── BUG-590：代理与单飞挂在内容身份上（同 hash 多源共享） ─────────────

    /// 同一内容 hash 的多个来源必须共享：① 同一代理变体文件名（谁转过谁都秒开）；
    /// ② 同一个单飞坑（否则两个 ffmpeg 并发写同一个 `.part`）。无 hash 回退条目 id。
    #[test]
    fn bug590_same_content_hash_shares_variant_and_slot_key() {
        let hash = "a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8";
        // ① 同 hash ⇒ 同内容键 ⇒ 同一代理文件名。
        let a = proxy_content_key(Some(hash), 111);
        let b = proxy_content_key(Some(hash), 222);
        assert_eq!(a, b, "同 hash 多源必须共享同一份代理文件");
        assert_eq!(
            proxy_variant(&a, Some(200)),
            proxy_variant(&b, Some(200)),
            "同 hash 两源的变体名必须一致"
        );
        // ② 无 hash ⇒ 回退条目 id，不同条目互不共享。
        assert_ne!(proxy_content_key(None, 111), proxy_content_key(None, 222));
        // ③ 不同内容 hash 不得串味。
        assert_ne!(a, proxy_content_key(Some(&hash.replace('a', "b")), 111));
        // ④ 单飞键相等性只看 (content_key, speed)：同 hash 不同 item_id 仍视为
        //    同一次转码；item_id 差异与不同档位各自的表现如下。
        let ka = TranscodeKey { item_id: 111, content_key: a, speed_hundredths: Some(200) };
        let kb = TranscodeKey { item_id: 222, content_key: b, speed_hundredths: Some(200) };
        assert_eq!(
            ka, kb,
            "同 hash 两源必须共享单飞坑（否则双 ffmpeg 并发写同一个 .part）"
        );
        assert_ne!(
            ka,
            TranscodeKey {
                item_id: 111,
                content_key: ka.content_key.clone(),
                speed_hundredths: None
            },
            "不同档位仍是不同变体"
        );
    }

    // ── BUG-288：单飞表条目泄漏（孤儿条目永久 503） ───────────────────────

    /// 判据 7（BUG-288 取证补充二「路径 A」）：**在 insert 之后、spawn 之前注入取消**
    /// ⇒ 单飞表不得留下无 pump 认领的条目，且该键必须能被**重新** `Start`。
    ///
    /// 修复前的形态：条目进了表、`tx` 随被丢弃的 handler future 一起 drop ⇒
    /// 此后每个请求进 `Role::Wait` 都瞬间 `changed()=Err` → 无代理 → **瞬间 503**，
    /// 且永不出表（唯一出表口是 pump 的 `finish()`，而这里根本没有 pump），
    /// 只能重启 orig-tg 才解。
    ///
    /// 注入方式是**真的取消一个持有守卫的 future**（`tokio::spawn` + `abort()`），
    /// 而不是「手动调一次 remove」——后者会把自己要证的东西当成前提。
    #[tokio::test]
    async fn bug288_cancellation_between_insert_and_spawn_leaves_no_orphan_slot() {
        let key = TranscodeKey {
            item_id: 991_288,
            content_key: "991288".to_string(),
            speed_hundredths: Some(400),
        };
        // 本测试独占这个 key：先清场，收尾也清场（表是进程级 static）。
        transcode_inflight().lock().expect("poisoned").remove(&key);

        // ① 占坑：与 handler 走同一个 `acquire_transcode_role`（不是测试内重写的副本）。
        let (tx, slot) = match acquire_transcode_role(key.clone()) {
            Role::Start(tx, slot) => (tx, slot.expect("抢到坑必带出表守卫")),
            Role::Wait(_) => panic!("首个请求必须抢到坑（Start），而不是 Wait"),
        };
        assert!(
            transcode_inflight().lock().expect("poisoned").contains_key(&key),
            "占坑后该键必须在表内——这正是「insert 之后、spawn 之前」的窗口"
        );

        // ② 注入取消：handler future 持有守卫，并在 `ffmpeg_config().await` 处
        //    被客户端断开 ⇒ hyper 丢弃 future ⇒ 守卫 `Drop`。
        let handler = tokio::spawn(async move {
            let _slot = slot;
            let _tx = tx;
            std::future::pending::<()>().await;
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        handler.abort();
        let _ = handler.await; // 等 future 真正被 drop（守卫 Drop 生效）

        // ③ 修复前：键残留 ⇒ 后续请求进 Wait ⇒ 瞬间 503、永不自愈。
        //    修复后：守卫已出表 ⇒ 该键可以被**重新** Start（不再 503）。
        assert!(
            !transcode_inflight()
                .lock()
                .expect("poisoned")
                .contains_key(&key),
            "BUG-288 回归：handler 被取消后单飞表仍残留该键（无 pump 认领 ⇒ 该变体永久 503）"
        );
        match acquire_transcode_role(key.clone()) {
            Role::Start(_, Some(_)) => {}
            Role::Start(_, None) => panic!("重新抢到的坑必须带出表守卫"),
            Role::Wait(_) => panic!("BUG-288 回归：取消之后该键仍被视为在途 ⇒ 请求会拿到 503"),
        }

        transcode_inflight().lock().expect("poisoned").remove(&key);
    }

    /// 判据 1（BUG-288）：等待方必须能**区分**「真·在途」与「孤儿」，
    /// 只把孤儿交给自愈路径——否则要么泄漏照旧，要么在 pump 还在跑时重复起 ffmpeg。
    ///
    /// BUG-851 起再加两档：`.part` 已有字节 ⇒ `Part`（立刻投递），
    /// 在途但零字节 ⇒ `InFlight`（调用方自己起 live-only 流，不再 503 / 不再等整片）。
    #[tokio::test]
    async fn bug288_wait_distinguishes_orphan_from_live_transcode() {
        use super::{wait_for_transcode, TranscodeWait};
        let dir = std::env::temp_dir().join(format!("orig-tg-bug288-{}", std::process::id()));
        let _ = tokio::fs::create_dir_all(&dir).await;
        let final_p = dir.join("991288-speed-400-ultrafast-crf28-30fps.mp4");
        let part_p = dir.join("991288-speed-400-ultrafast-crf28-30fps.mp4.part");
        let _ = tokio::fs::remove_file(&final_p).await;
        let _ = tokio::fs::remove_file(&part_p).await;
        let budget = std::time::Duration::from_millis(300);

        // ① 孤儿形态：pump 从未启动（发送端已 drop）+ 代理未落盘 + `.part` 不存在。
        let (tx, mut rx) = tokio::sync::watch::channel(false);
        drop(tx);
        assert!(
            matches!(
                wait_for_transcode(&mut rx, &final_p, &part_p, budget).await,
                TranscodeWait::Orphan
            ),
            "BUG-288 回归：发送端已死 + 无代理 ⇒ 必须判定为孤儿（进而回收重转）"
        );

        // ② pump 仍活着但一个字节都没有：**不是**孤儿（不得重复起落盘转码），
        //    也不是「等到整片烤完」——返回 InFlight 让调用方自己起 live-only 流。
        let (tx2, mut rx2) = tokio::sync::watch::channel(false);
        assert!(
            matches!(
                wait_for_transcode(&mut rx2, &final_p, &part_p, budget).await,
                TranscodeWait::InFlight
            ),
            "发送端仍活着 ⇒ 不是孤儿；且必须在预算内返回，不得阻塞到烘焙结束"
        );
        drop(tx2);

        // ③ 烘焙在途、`.part` 已有字节 ⇒ 立刻可投递（BUG-851 的核心诉求）。
        let _ = tokio::fs::write(&part_p, b"partial-bytes").await;
        let (tx3, mut rx3) = tokio::sync::watch::channel(false);
        assert!(
            matches!(
                wait_for_transcode(&mut rx3, &final_p, &part_p, budget).await,
                TranscodeWait::Part
            ),
            "`.part` 已有字节时必须报 Part（静态投递即可开播），不得继续等整片"
        );
        drop(tx3);

        // ④ 完成且代理已落盘 ⇒ 就绪可 serve（自愈的终态）。
        let _ = tokio::fs::write(&final_p, b"fake-proxy-bytes").await;
        let (tx4, mut rx4) = tokio::sync::watch::channel(false);
        assert!(
            matches!(
                wait_for_transcode(&mut rx4, &final_p, &part_p, budget).await,
                TranscodeWait::Proxy
            ),
            "代理落盘后必须报告 Proxy（否则等待方不会去 serve）"
        );
        drop(tx4);

        let _ = tokio::fs::remove_file(&final_p).await;
        let _ = tokio::fs::remove_file(&part_p).await;
    }

    /// BUG-851 判据（防回归的牙）：等待**必须在预算内**收口，且 `.part` 一出现就
    /// 立刻返回 Part —— 旧实现 `timeout(600s, rx.changed())` 在这里会挂满 600 秒。
    #[tokio::test]
    async fn bug851_wait_returns_part_within_budget_instead_of_waiting_for_bake() {
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use super::{wait_for_transcode, TranscodeWait};
        let dir = std::env::temp_dir().join(format!("orig-tg-bug858-{}", std::process::id()));
        let _ = tokio::fs::create_dir_all(&dir).await;
        let final_p = dir.join("991858-veryfast-crf23-30fps.mp4");
        let part_p = dir.join("991858-veryfast-crf23-30fps.mp4.part");
        let _ = tokio::fs::remove_file(&final_p).await;
        let _ = tokio::fs::remove_file(&part_p).await;

        // 模拟烘焙：`.part` 在 150 ms 后才出现第一片字节，代理永不落盘。
        let part_writer = part_p.clone();
        let baker = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            let _ = tokio::fs::write(&part_writer, b"first-fragment").await;
        });
        let (tx, mut rx) = tokio::sync::watch::channel(false);
        let t0 = std::time::Instant::now();
        let outcome = wait_for_transcode(
            &mut rx,
            &final_p,
            &part_p,
            std::time::Duration::from_millis(1200),
        )
        .await;
        let elapsed = t0.elapsed();
        drop(tx);
        let _ = baker.await;

        assert!(
            matches!(outcome, TranscodeWait::Part),
            "BUG-851 回归：`.part` 已有字节却没返回 Part（播放会继续等烘焙结束）"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(1000),
            "BUG-851 回归：等待耗时 {elapsed:?} —— `.part` 可投递时必须立刻收口，不得等整片烘焙"
        );

        let _ = tokio::fs::remove_file(&part_p).await;
    }

    /// BUG-716（C1）：回落判定只认「硬解/硬编配置 + stderr 指向硬件/编码器」。
    /// 反向证伪：软解配置恒不回落；源损坏（Invalid data）不回落（软解也解不了，
    /// 不许把一次回落浪费在必败重试上）。
    #[test]
    fn bug716_hw_failure_detection_matches_c1() {
        use crate::ffmpeg_caps::{FfmpegConfig, HwAccel};
        // 软解配置：任何失败都不算 hw 失败。
        assert!(!crate::routes::is_hw_failure(
            &FfmpegConfig::software(),
            "Error initializing output stream 0:0 -- Error while opening encoder"
        ));
        // 硬编配置（nvenc 探测命中）+ 编码器初始化失败 ⇒ 必须回落。
        let hw_enc = FfmpegConfig {
            hwaccel: None,
            device: None,
            hw_encode: true,
            hw_encoder: Some("h264_nvenc".to_string()),
        };
        assert!(crate::routes::is_hw_failure(
            &hw_enc,
            "Error initializing output stream 0:0 -- Error while opening encoder for output stream #0:0"
        ));
        assert!(crate::routes::is_hw_failure(&hw_enc, "Cannot load libnvidia-encode.so.1"));
        // 硬解配置 + 解码侧硬件错误 ⇒ 必须回落。
        let hw_dec = FfmpegConfig {
            hwaccel: Some(HwAccel::D3d11va),
            device: None,
            hw_encode: false,
            hw_encoder: None,
        };
        assert!(crate::routes::is_hw_failure(&hw_dec, "Failed to create d3d11va device"));
        // 硬件配置但错误与硬件无关（源损坏）⇒ 不回落（C1 反向证伪）。
        assert!(!crate::routes::is_hw_failure(
            &hw_enc,
            "Invalid data found when processing input"
        ));
    }

    /// BUG-865：只有 init segment（`moov`、实测 801B）时**不得**算作「已开播」，
    /// 否则硬解在 init 之后失败就拒绝回落软解 ⇒ 同一集有时能自动重试、有时永久黑屏。
    /// 牙：把 `counts_as_delivered` 改回 `bytes > 0` ⇒ 第 1 条断言变红；
    /// 把 `chunk_has_mdat` 的跨边界分支删掉 ⇒ 第 4 条断言变红。
    #[test]
    fn bug865_init_segment_only_is_not_delivered() {
        // 1) 纯 init segment：801B 的 moov，无任何帧。
        let mut init = Vec::with_capacity(801);
        init.extend_from_slice(b"\0\0\0\x18ftypisom\0\0\x02\0isomiso2");
        init.extend_from_slice(b"\0\0\0\x08moov");
        init.resize(801, 0);
        assert_eq!(init.len(), 801);
        assert!(!crate::routes::chunk_has_mdat(&[0u8; 3], &init));
        assert!(
            !crate::routes::counts_as_delivered(init.len(), false),
            "BUG-865：只发过 init segment 就判定已开播 ⇒ 硬解失败后不再回落，用户永久黑屏"
        );

        // 2) 累计到下限 ⇒ 必含帧（或足够可疑），判已开播。
        assert!(crate::routes::counts_as_delivered(
            crate::routes::MEDIA_DELIVERY_MIN_BYTES,
            false
        ));
        assert!(!crate::routes::counts_as_delivered(
            crate::routes::MEDIA_DELIVERY_MIN_BYTES - 1,
            false
        ));

        // 3) 少量字节但已见 `mdat` ⇒ 真有媒体样本。
        assert!(crate::routes::chunk_has_mdat(&[0u8; 3], b"...mdat...."));
        assert!(crate::routes::counts_as_delivered(12, true));

        // 4) 跨块：`mdat` 被切在两块边界上（tail 末 2 + 本块前 2）。旧实现只看单块会漏。
        let mut tail = [0u8; 3];
        crate::routes::note_tail(&mut tail, b"xxxxmd");
        assert_eq!(&tail, b"xmd");
        assert!(
            crate::routes::chunk_has_mdat(&tail, b"at\0\0\0\x01"),
            "BUG-865：跨块边界的 mdat 漏检 ⇒ 已投出媒体却仍回落，同一响应重发 init"
        );
        // 反向：不构成 mdat 的边界不得误命中。
        assert!(!crate::routes::chunk_has_mdat(&tail, b"zzzz"));
    }

    /// BUG-866：并发首批探测必须合并成一次 spawn。
    ///
    /// 牙：把 `probe_shared` 里的 `INFLIGHT` 注册删掉（直接每次 `probe_ffmpeg`）
    /// ⇒ 4 个并发变成 8 次 spawn，断言变红。
    #[tokio::test]
    async fn bug866_concurrent_probes_share_one_spawn() {
        let dir = std::env::temp_dir().join(format!("orig_probe866_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create tmp dir");
        let counter = dir.join("spawns.txt");
        let exe = dir.join("fake_probe.cmd");
        // 每次被调用追加一行；慢 2s 保证 4 个并发都在 in-flight 窗口内到达；
        // 退出码 1 ⇒ probe 记 errors ⇒ 跳过 GPU 探测（测试恒定快，不碰 WMI）。
        let script = format!(
            "@echo off\r\necho x>>\"{}\"\r\nping -n 3 127.0.0.1 >nul\r\nexit /b 1\r\n",
            counter.display()
        );
        std::fs::write(&exe, script).expect("write fake probe");

        let mut tasks = Vec::new();
        for _ in 0..4 {
            let p = exe.clone();
            tasks.push(tokio::spawn(async move { crate::routes::probe_shared(&p).await }));
        }
        for t in tasks {
            let _ = t.await;
        }

        let calls = std::fs::read_to_string(&counter)
            .unwrap_or_default()
            .lines()
            .count();
        // 一次探测 = hwaccels + encoders 两条命令 = 2 次 spawn。
        assert_eq!(
            calls, 2,
            "BUG-866：4 个并发探测应合并为 1 次（2 次 spawn），实际 {calls} 次 —— 后来者没有复用 in-flight"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 判据 3（BUG-288）：孤儿键被回收后**必须重新占坑** —— 只 remove 不 insert 会让
    /// 该键处于无人认领状态，后续请求各起一条 ffmpeg，单飞就被打破了。
    #[tokio::test]
    async fn bug288_reclaim_of_orphan_slot_keeps_single_flight() {
        let key = TranscodeKey {
            item_id: 992_288,
            content_key: "992288".to_string(),
            speed_hundredths: Some(200),
        };
        transcode_inflight().lock().expect("poisoned").remove(&key);

        // 人为制造 BUG-288 现场：条目在表内，但它的发送端已死（无任何 pump 认领）。
        let (dead_tx, dead_rx) = tokio::sync::watch::channel(false);
        transcode_inflight()
            .lock()
            .expect("poisoned")
            .insert(key.clone(), dead_rx);
        drop(dead_tx);
        assert!(
            matches!(acquire_transcode_role(key.clone()), Role::Wait(_)),
            "孤儿条目在被回收前确实会让请求走 Wait —— 这正是恒 503 的来源"
        );

        // 回收：出表 + **重新**占坑（handler 在判定孤儿后走的就是这一步）。
        let (_tx, slot) = reclaim_transcode_slot(key.clone());
        assert!(slot.is_some(), "回收后必须持有出表守卫");
        assert!(
            transcode_inflight().lock().expect("poisoned").contains_key(&key),
            "BUG-288 回归：回收后表里没有该键 ⇒ 后续请求会各起一条 ffmpeg（单飞被打破）"
        );
        assert!(
            matches!(acquire_transcode_role(key.clone()), Role::Wait(_)),
            "BUG-288 回归：回收后该键没被占住 ⇒ 并发请求会各起一条 ffmpeg"
        );

        drop(slot);
        transcode_inflight().lock().expect("poisoned").remove(&key);
    }

    // ── BUG-257：取消可达在途 IO（判据 1） ────────────────────────────────

    /// 一个 `download()` **永远挂住**的客户端：精确复现「卡住的条目」。
    ///
    /// 它刻意**不**自己超时：真实卡死时能救场的只有 90s 空闲看门狗，而那正是本测试
    /// 要证明**不必再等**的东西。用它当夹具，「取消是否可达在途」就是被测命题本身，
    /// 而不是对某个 mock 行为的间接断言。
    struct HangingClient {
        /// 被`download()` 进入的次数（用来确认「确实卡在下载里」而不是提前退出）。
        entered: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl crate::login::Client for HangingClient {
        async fn start(&self, _: &str) -> Result<crate::login::LoginPhase, crate::login::ClientError> {
            Err(crate::login::ClientError::NotInitialized)
        }
        async fn submit_code(
            &self,
            _: &str,
            _: &str,
        ) -> Result<crate::login::LoginPhase, crate::login::ClientError> {
            Err(crate::login::ClientError::NotInitialized)
        }
        async fn submit_password(
            &self,
            _: &str,
            _: &str,
        ) -> Result<crate::login::LoginPhase, crate::login::ClientError> {
            Err(crate::login::ClientError::NotInitialized)
        }
        async fn view(&self) -> crate::login::SessionView {
            crate::login::SessionView {
                phase: crate::login::LoginPhase::Anonymous,
                phone: None,
                user_id: None,
            }
        }
        async fn dialogs(&self) -> Result<Vec<crate::login::Channel>, crate::login::ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<crate::login::Folder>, crate::login::ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _: i64,
            _: u32,
            _: Option<i64>,
        ) -> Result<Vec<crate::login::MediaItem>, crate::login::ClientError> {
            Ok(Vec::new())
        }
        async fn thumb(
            &self,
            _: i64,
            _: i64,
        ) -> Result<Option<crate::login::Thumbnail>, crate::login::ClientError> {
            Ok(None)
        }
        async fn media(
            &self,
            _: i64,
            _: i64,
            _: Option<crate::login::MediaRange>,
        ) -> Result<crate::login::MediaStream, crate::login::ClientError> {
            Err(crate::login::ClientError::MediaNotFound)
        }
        /// 永不返回：模拟「TCP 半死、range 流next() 永不返回」。
        async fn download(
            &self,
            _: i64,
            _: i64,
            _: &str,
            _: Option<&crate::login::DownloadProgress>,
        ) -> Result<crate::login::DownloadOutcome, crate::login::ClientError> {
            self.entered
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            // 永久挂起：只有取消（或进程结束）能解开，正是要修的那个形态。
            std::future::pending::<()>().await;
            unreachable!("pending() 永不返回")
        }
        async fn message_meta(
            &self,
            _: i64,
            _: i64,
        ) -> Result<Option<crate::login::MediaItem>, crate::login::ClientError> {
            Ok(None)
        }
    }

    /// 判据 1（BUG-257）：对**卡在条目内**的任务发出取消，必须在**秒级**退出，
    /// 而**不是**等满 90s 空闲看门狗；且任务**不得**被写成 `done`/`failed`。
    ///
    /// 三条断言分别锁住用户能感知到的三件事：
    /// ① 生效上限（秒级，不是 90s）；② 终态是 `cancelled`（用户取消，不是被判定失败）；
    /// ③ 确实卡在下载里（否则本测试可能只是「提前退出」的假阳性）。
    #[tokio::test]
    async fn cancel_aborts_an_in_flight_download_in_seconds_not_ninety() {
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let entered = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let st = std::sync::Arc::new(crate::state::AppState::new(
            std::sync::Arc::new(HangingClient { entered: entered.clone() }),
            crate::config::Config::default(),
            crate::state::Availability::Ready,
            false,
            crate::store::Store::open(":memory:").await.expect("store"),
        ));

        // 入队一条真实会走下载路径的任务（媒体类型非 photo ⇒ 不走「图片不缓存」分支）。
        st.store
            .upsert_message(-1001, 55, Some("hangs"), Some("video/mp4"), Some(9_000), Some("video".into()), Some(0), None, None, None)
            .await
            .unwrap();
        let (task, created) = st
            .store
            .enqueue_cache_task(-1001, None, "m:-1001:55", &[55], &std::env::temp_dir().to_string_lossy())
            .await
            .unwrap()
            .unwrap();
        assert!(created);

        let worker = tokio::spawn({
            let st = st.clone();
            async move { run_one_cache_task(&st, task.id).await }
        });

        // 等worker 真的卡进download()（而不是还没起步就退出了）。
        let deadline = Instant::now() + Duration::from_secs(10);
        while entered.load(Ordering::SeqCst) == 0 && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(
            entered.load(Ordering::SeqCst),
            1,
            "夹具前提：worker 必须已卡在 download() 里"
        );

        // 取消 → 计时。
        let t0 = Instant::now();
        assert!(crate::cache::cancel_task_kernel(&st, task.id).await.expect("cancel must succeed"));
        tokio::time::timeout(Duration::from_secs(20), worker)
            .await
            .expect("BUG-257：取消必须在 20s 内让在途传输退出（旧行为要等满 90s 看门狗）")
            .expect("worker task must not panic");
        let elapsed = t0.elapsed();
        assert!(
            elapsed < Duration::from_secs(10),
            "取消生效上限实测 {elapsed:?}，超过 10s 就不是「可达在途」"
        );

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(
            t.status, "cancelled",
            "取消后的终态必须是 cancelled —— 被判定成 done/failed 都是谎报"
        );
        assert!(
            st.logs
                .recent(50)
                .iter()
                .any(|l| l.contains("in-flight transfer aborted")),
            "在途中止必须留痕，否则无法与「压根没跑」区分"
        );
        println!("BUG-257 判据 1 实测：取消在途生效耗时 {elapsed:?}（旧行为需等满 90s 看门狗）");
    }

    /// **反向证伪**（BUG-257 判据 7）：把在途 `select!` 换回「只查DB」的旧语义，
    /// 判据 1 必须重新 FAIL——否则它测的就不是「取消可达在途 IO」，而是别的什么东西。
    ///
    /// 这条断言的价值恰恰在它**会失败**：它锁住的是「判据 1 仍然有效」。若将来有人
    /// 顺手把 `select!` 简化回`cache_one_bytes(..).await`（看起来完全等价、因为
    /// 循环顶部仍在查活跃性），本测试会立刻红给你看，而不是让BUG-257 悄悄复活。
    ///
    /// 复现旧行为的方式：直接调`download()` 并**只**等它自己结束——永不返回的夹具
    /// 于是只能靠 20s 超时兜住，与「90s 看门狗」同构。
    #[tokio::test]
    async fn falsification_without_select_the_download_only_ends_by_timeout() {
        use std::sync::atomic::Ordering;
        use std::time::Duration;

        let entered = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let client = HangingClient { entered: entered.clone() };

        // 旧路径：`download()` 直接 await，**没有任何取消信号**参与竞速。
        let hung = tokio::time::timeout(
            Duration::from_secs(20),
            client.download(-1001, 55, ".", None),
        )
        .await;

        assert_eq!(entered.load(Ordering::SeqCst), 1, "夹具必须已进入 download()");
        assert!(
            hung.is_err(),
            "无 select! 时在途下载只能靠外部超时结束 —— 这正是 BUG-257 修掉的那条路径；\
             若本行失败，说明夹具不再复现「卡住」，判据 1 就失去了对照"
        );
    }

    #[test]
    fn stream_speed_profiles_are_whitelisted_and_build_cfr_filters() {
        assert!(matches!(parse_stream_speed(None), Ok(None)));
        assert!(matches!(parse_stream_speed(Some("1")), Ok(None)));
        assert!(matches!(parse_stream_speed(Some("0.5")), Ok(Some(50))));
        assert!(matches!(parse_stream_speed(Some("0.75")), Ok(Some(75))));
        assert!(matches!(parse_stream_speed(Some("1.25")), Ok(Some(125))));
        assert!(matches!(parse_stream_speed(Some("2")), Ok(Some(200))));
        assert!(parse_stream_speed(Some("2.5")).is_err());
        assert!(parse_stream_speed(Some("2;evil")).is_err());

        assert_eq!(transformed_duration(Some(120), Some(50)), Some(240));
        assert_eq!(transformed_duration(Some(120), Some(200)), Some(60));
        assert_eq!(transformed_duration(Some(120), None), Some(120));
        assert_eq!(speed_video_filter(50, 30), "setpts=(PTS-STARTPTS)/0.50,fps=30");
        assert_eq!(speed_video_filter(200, 30), "setpts=(PTS-STARTPTS)/2.00,fps=30");
        assert_eq!(atempo_filter(50), "asetpts=PTS-STARTPTS,atempo=0.50");
        assert_eq!(atempo_filter(200), "asetpts=PTS-STARTPTS,atempo=2.00");
        assert_eq!(atempo_filter(300), "asetpts=PTS-STARTPTS,atempo=2.0,atempo=1.50");
        assert_eq!(atempo_filter(400), "asetpts=PTS-STARTPTS,atempo=2.0,atempo=2.00");
    }

    /// BUG-208：ffmpeg 解析链的优先级与落空语义。
    /// 显式路径（存在才认）→ 数据目录自有 bin → 数据目录兄弟 bin → PATH → None。
    #[test]
    fn resolve_ffmpeg_prefers_explicit_then_data_dir_bins() {
        let base =
            std::env::temp_dir().join(format!("orig_ffmpeg_probe_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);

        // 1) 数据目录自有 bin 命中（显式路径不存在时落到这里）
        let data1 = base.join("tg1");
        let bin1 = data1.join("bin");
        std::fs::create_dir_all(&bin1).unwrap();
        let fake = bin1.join(super::FFMPEG_EXE);
        std::fs::write(&fake, b"stub").unwrap();
        let hit =
            resolve_ffmpeg_from(Some("Z:/definitely/missing/ffmpeg"), None, &data1, None, None);
        assert_eq!(hit.as_deref(), Some(fake.as_path()));

        // 2) 自有 bin 缺失 → 应用 bin 目录（%LocalAppData%\OrigHub\bin，dev/生产通吃）命中
        let data2 = base.join("tg2");
        std::fs::create_dir_all(&data2).unwrap();
        let app_bin = base.join("OrigHub-bin");
        std::fs::create_dir_all(&app_bin).unwrap();
        let app_exe = app_bin.join(super::FFMPEG_EXE);
        std::fs::write(&app_exe, b"stub").unwrap();
        let hit2 = resolve_ffmpeg_from(None, None, &data2, Some(&app_bin), None);
        assert_eq!(hit2.as_deref(), Some(app_exe.as_path()));

        // 3) 应用 bin 也缺 → 兄弟 bin（生产布局 <data>/../bin）命中
        let data3 = base.join("tg3");
        std::fs::create_dir_all(&data3).unwrap();
        let sibling_bin = base.join("bin");
        std::fs::create_dir_all(&sibling_bin).unwrap();
        let sibling = sibling_bin.join(super::FFMPEG_EXE);
        std::fs::write(&sibling, b"stub").unwrap();
        let hit3 = resolve_ffmpeg_from(None, None, &data3, None, None);
        assert_eq!(hit3.as_deref(), Some(sibling.as_path()));

        // 4) 全部落空 → None（不假装能转码，501 留给调用方）。
        //    注意：data4 必须挂在**隔离的父目录**下——上面的 base/bin 已存在，
        //    会作为「兄弟 bin」被命中（这正是解析链的正确行为）。
        let root2 = base.join("iso");
        let data4 = root2.join("tg4");
        std::fs::create_dir_all(&data4).unwrap();
        assert_eq!(resolve_ffmpeg_from(None, None, &data4, None, None), None);

        // 5) PATH 候选兜底
        let hit5 = resolve_ffmpeg_from(
            None,
            None,
            &data4,
            None,
            Some(sibling_bin.to_str().unwrap()),
        );
        assert_eq!(hit5.as_deref(), Some(sibling.as_path()));

        let _ = std::fs::remove_dir_all(&base);
    }

    /// BUG-572：应用 bin 目录的推导不依赖单一 env——`LOCALAPPDATA` 缺失时按
    /// `<USERPROFILE>\AppData\Local` 确定性推导；两者皆缺才返回 None。
    #[test]
    fn app_bin_dir_falls_back_to_userprofile() {
        use super::app_bin_dir;
        // 1) LOCALAPPDATA 在 → 直接用
        let a = app_bin_dir(Some("C:/lc"), Some("C:/Users/x")).unwrap();
        assert_eq!(a, std::path::Path::new("C:/lc").join("OrigHub").join("bin"));
        // 2) LOCALAPPDATA 缺 → USERPROFILE 推导（本机 dev 栈实证的缺失形态）
        let b = app_bin_dir(None, Some("C:/Users/x")).unwrap();
        assert_eq!(
            b,
            std::path::Path::new("C:/Users/x")
                .join("AppData")
                .join("Local")
                .join("OrigHub")
                .join("bin")
        );
        // 3) 双缺 → None（此时才轮到 501 的可行动指引）
        assert_eq!(app_bin_dir(None, None), None);
    }

    use super::sprite_tile_dims;

    /// BUG-780 复发：三个资源闸门的取值范围就是这次修复的全部内容，钉死它们。
    ///
    /// 牙齿：旧实现 `transcode_concurrency_limit()` 的夹取区间是 `1..=4`，
    /// 在本机（20 逻辑核）实测取到 4 ⇒ C1 必 FAIL；旧实现没有单路线程预算这回事，
    /// C2 由「返回 2..=4」承担 —— 一旦有人把 `-threads` 删掉，C2 仍会过，
    /// 所以真正的牙齿在黑盒进程计数验收（`accept_ffmpeg_concurrency_cap_bug780.cjs`）。
    #[test]
    fn bug780_transcode_limits_are_bounded() {
        let bg = super::transcode_concurrency_limit();
        assert!((1..=2).contains(&bg), "后台并发上限必须 ≤2，实测 {bg}");

        // BUG-997（2026-11-14 裁定，见 docs/design/specs/feature-transcode-budget.md
        // §6.5 / §7）：播放侧总量收到恒 ≤2 ⇒ 后台池 1 + 前台 live 池 1。
        // 装回旧值 2 即代表旧裁定复活，本断言必须判红（反向证伪）。
        let live = super::live_concurrency_limit();
        assert_eq!(live, 1, "前台直播并发上限固定 1（BUG-997：后台 1 + 前台 1 恒 ≤2）");

        let threads = super::transcode_threads_per_job();
        assert!(
            (2..=6).contains(&threads),
            "单路线程预算必须在 2..=6，实测 {threads}"
        );
        // BUG-853：**实时余量的下界**。1080p30 veryfast/crf23 实测 4 线程 1.43x、
        // 6 线程 2.17x（x264 的并行模式分界在 6）；4 线程的余量兜不住并发抖动 ⇒
        // 「待缓存条目依然卡顿」。本机（≥18 逻辑核）必须拿到 6，退成 4 即必 FAIL。
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        if cores >= 18 && std::env::var("ORIG_TG_TRANSCODE_THREADS").is_err() {
            assert!(
                threads >= 6,
                "BUG-853：{cores} 逻辑核的单路线程预算不得低于 6（4 线程只有 1.43x 实时），实测 {threads}"
            );
        }
    }

    /// BUG-784 + BUG-1301：单格尺寸随源宽高比 —— 竖版 5:9 落到 216×384，
    /// 横版 16:9 落到 384×216，方形 384×384；不可用输入返回 None（调用方退
    /// 16:9 常量 + decrease/pad 兜底）。这条单测同时钉住「不常量」与「长边 384」，
    /// 改回旧 160 或写死常量都必 FAIL。
    #[test]
    fn sprite_tile_dims_follow_source_aspect() {
        assert_eq!(sprite_tile_dims(1152, 2048, 384), Some((216, 384)));
        assert_eq!(sprite_tile_dims(1920, 1080, 384), Some((384, 216)));
        assert_eq!(sprite_tile_dims(1000, 1000, 384), Some((384, 384)));
        assert_eq!(sprite_tile_dims(0, 1080, 384), None);
        assert_eq!(sprite_tile_dims(1920, -1, 384), None);
        // BUG-1302：长边来自配置，512 必须真正改变产物尺寸（不是只改版本字符串）。
        assert_eq!(sprite_tile_dims(1920, 1080, 512), Some((512, 288)));
        // 长边恒为配置值，且不会出现 0/奇数
        for (w, h) in [(1080, 1920), (3840, 2160), (720, 1280), (4, 3)] {
            let (tw, th) = sprite_tile_dims(w, h, 384).expect("dims");
            assert_eq!(tw.max(th), 384, "{w}x{h} => {tw}x{th}");
            assert_eq!(tw % 2, 0);
            assert_eq!(th % 2, 0);
        }
    }

    /// BUG-573：`extract_format` 钉 ffprobe 真实输出形态——字符串化数字
    /// （duration/size/bit_rate 都是 str）、逗号串容器名、多流里挑 video。
    #[test]
    fn extract_format_parses_real_ffprobe_shape() {
        use super::extract_format;
        let probe = json!({
            "streams": [
                { "codec_type": "audio", "codec_name": "ac3", "channels": 6 },
                { "codec_type": "video", "codec_name": "hevc", "profile": "Main 10",
                  "pix_fmt": "yuv420p10le", "width": 1920, "height": 1080 }
            ],
            "format": {
                "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
                "duration": "304.133000",
                "size": "230555725",
                "bit_rate": "6066629"
            }
        });
        let f = extract_format(&probe).expect("video 流存在必须抽得出");
        assert_eq!(f["container"], "mov");
        assert_eq!(f["codec"], "hevc");
        assert_eq!(f["width"], 1920);
        assert_eq!(f["height"], 1080);
        assert_eq!(f["durationSecs"], 304);
        assert_eq!(f["sizeBytes"], 230555725u64);
        assert_eq!(f["bitrate"], 6066629u64);
        // BUG-982：音频编码与位深是「本机能不能直解」的另一半事实，必须一并抽出。
        assert_eq!(f["audioCodec"], "ac3");
        assert_eq!(f["audioChannels"], 6);
        assert_eq!(f["pixFmt"], "yuv420p10le");
        assert_eq!(f["bitDepth"], 10);
        assert_eq!(f["profile"], "Main 10");
        assert_eq!(f["schema"], 2);

        // matroska 容器名归并成用户认识的写法（BUG-122 的 TS/MKV 误命名据此可见）。
        let mkv = json!({
            "streams": [{ "codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720 }],
            "format": { "format_name": "matroska,webm", "duration": "61.5", "size": "1", "bit_rate": "1" }
        });
        assert_eq!(extract_format(&mkv).unwrap()["container"], "mkv/webm");

        // 纯音频/无 video 流 → None（不落缓存，UI 静默隐藏）。
        let audio_only = json!({
            "streams": [{ "codec_type": "audio", "codec_name": "mp3" }],
            "format": { "format_name": "mp3", "duration": "10", "size": "1", "bit_rate": "1" }
        });
        assert_eq!(extract_format(&audio_only), None);

        // 无音轨 = 有声音这件事不成立，字段必须是 null 而不是空串（UI 要能区分
        // 「没有音轨」与「没采集到」）。
        let no_audio = json!({
            "streams": [{ "codec_type": "video", "codec_name": "h264", "pix_fmt": "yuv420p",
                          "width": 1280, "height": 720 }],
            "format": { "format_name": "mp4", "duration": "10", "size": "1", "bit_rate": "1" }
        });
        let na = extract_format(&no_audio).unwrap();
        assert!(na["audioCodec"].is_null(), "无音轨必须 null：{na}");
        assert_eq!(na["bitDepth"], 8);
    }

    /// BUG-982：位深只认明确的后缀，不能取「尾部数字」——
    /// `nv12` 的 12 是色度格式，判成 12bit 会让「本机解不了」的判断凭空多出一类。
    #[test]
    fn bit_depth_ignores_names_that_merely_contain_digits() {
        use super::bit_depth_from;
        assert_eq!(bit_depth_from("yuv420p", "", None), 8);
        assert_eq!(bit_depth_from("yuvj420p", "", None), 8);
        assert_eq!(bit_depth_from("nv12", "", None), 8);
        assert_eq!(bit_depth_from("rgb24", "", None), 8);
        assert_eq!(bit_depth_from("yuv420p10le", "", None), 10);
        assert_eq!(bit_depth_from("p010le", "", None), 10);
        assert_eq!(bit_depth_from("yuv422p12le", "", None), 12);
        assert_eq!(bit_depth_from("yuv444p16be", "", None), 16);
        // `bits_per_raw_sample` 优先于名字（ffprobe 对高位深内容会给它）。
        assert_eq!(bit_depth_from("", "", Some(10)), 10);
        assert_eq!(bit_depth_from("yuv420p10le", "", Some(8)), 8);
        // pix_fmt 缺失时用 profile 旁证（"Main 10"），都没有就按 8。
        assert_eq!(bit_depth_from("", "Main 10", None), 10);
        assert_eq!(bit_depth_from("", "", None), 8);
    }

    use serde_json::json;

    use std::sync::Arc;

    use axum::extract::{Path, State};
    use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
    use axum::response::IntoResponse;
    use axum::Json;

    use crate::config::Config;
    use crate::media::SeriesPatch;
    use crate::state::{AppState, Availability};
    use crate::store::Store;

    /// BUG-152 判据 2：剧集名必须**不含集号**，且剧名本身必须完整留下。
    #[test]
    fn normalized_series_name_strips_the_episode_token() {
        // 集号在行尾
        assert_eq!(normalized_series_name("某剧 EP01"), "某剧");
        assert_eq!(normalized_series_name("某剧 EP01-02"), "某剧");
        assert_eq!(normalized_series_name("某剧 EP01-02 集合集"), "某剧");
        assert_eq!(normalized_series_name("某剧 第5集"), "某剧");
        assert_eq!(normalized_series_name("某剧 第3~4集"), "某剧");
        assert_eq!(normalized_series_name("某剧 第 3-4 集"), "某剧");
        assert_eq!(normalized_series_name("某剧 10-20集合集"), "某剧");
        assert_eq!(normalized_series_name("某剧 #12"), "某剧");
        // 无集号信号 → 原样保留
        assert_eq!(normalized_series_name("某剧"), "某剧");
        assert_eq!(normalized_series_name(""), "");
        // 剧名里的数字**不得**被误剥（无集号锚点）
        assert_eq!(normalized_series_name("1990-2020 经典回顾"), "1990-2020 经典回顾");
        assert_eq!(normalized_series_name("2019"), "2019");
        // 括号型标签式剧名（真实 caption 常见写法）不应被当成集号
        assert_eq!(normalized_series_name("#《异世界男妓》"), "#《异世界男妓》");
        // 锚点前是字母数字 → 不是集号（`XEP2` 的 ep 属剧名）
        assert_eq!(normalized_series_name("SEP2"), "SEP2");
    }

    /// BUG-152 现实场景：真实频道的 caption 惯例是「剧名 + 集号 + 推广文案 + 装饰」。
    /// 集号可能因此落在**行中**——剧名仍必须剥干净（这是端到端复现里发现的缺口）。
    #[test]
    fn normalized_series_name_handles_mid_line_episode_with_promo_tail() {
        assert_eq!(
            normalized_series_name("🌟🔥🔥《网调我的冰山妈妈》 EP2 原档 内群抢先更新 连载中 ⭐⭐⭐"),
            "🌟🔥🔥《网调我的冰山妈妈》"
        );
        assert_eq!(
            normalized_series_name("😀😀😀 #《艳母献身记》 EP1"),
            "😀😀😀 #《艳母献身记》"
        );
        assert_eq!(
            normalized_series_name("📱 《遥控器：操控全城女神》 第1-9集"),
            "📱 《遥控器：操控全城女神》"
        );
    }

    /// BUG-342：标题清洗——输入全部取自**活库 caption 首行抽样**（不是臆造用例）。
    ///
    /// 用户裁定原话：「下载中可以看到特殊符号,书括号这些异常字符,都应该过滤掉」。
    /// 判据双向：① 活数据形态必须清成无符号形态；② 正常标题（数字剧名、ASCII
    /// 标点、集号区间）不得被误伤——清洗是白名单过滤，不是「删一切非中文」。
    #[test]
    fn clean_title_strips_symbols_on_live_caption_shapes() {
        // emoji + 书括号 + 尾部星级 + 促销尾缀
        assert_eq!(
            clean_title("🌟🔥《飘飘欲仙 富二代征服校园母狗》EP7 原档无二次水印 连载中 ⭐⭐⭐"),
            "飘飘欲仙 富二代征服校园母狗EP7 原档无二次水印 连载中"
        );
        assert_eq!(clean_title("❗️❗️❗️❗️《多啦B梦大冒险》 EP1-8"), "多啦B梦大冒险 EP1-8");
        // NBSP（`\u{a0}`）+ 手机 emoji + 书名号
        assert_eq!(
            clean_title("📱 \u{a0} 《岳母交换计划》 第2集"),
            "岳母交换计划 第2集"
        );
        // 【】方括号 + hashtag 只删 `#` 字符（tag 文字是标题内容，见函数文档①）
        assert_eq!(
            clean_title(
                "⚡️ 【阳光合租屋：暧昧同居】 新剧首更  ⚡️ #黄果短剧 #阳光合租屋 #AI短剧 #成人短剧 #暧昧同居"
            ),
            "阳光合租屋：暧昧同居 新剧首更 黄果短剧 阳光合租屋 AI短剧 成人短剧 暧昧同居"
        );
        // hashtag 本身就是剧名（BUG-152 真实链同款形态）：文字必须留下
        assert_eq!(clean_title("😀😀😀😀😀😀😀😀  #《快门沦陷》 EP5-6"), "快门沦陷 EP5-6");
        assert_eq!(
            clean_title("📱新剧首更 【王校长的淫乱契约】第1-5集  #ai短剧  #魔改短剧 #网红魔改 #王校长的淫乱契约"),
            "新剧首更 王校长的淫乱契约第1-5集 ai短剧 魔改短剧 网红魔改 王校长的淫乱契约"
        );
        // URL 整删（含无 scheme 的 t.me 直连词），前缀词保留
        assert_eq!(clean_title("Ai商城https://t.me/Aishangchengbot"), "Ai商城");
        assert_eq!(clean_title("https://t.me/foo bar"), "bar");
        assert_eq!(clean_title("promo t.me/joinchat/abc end"), "promo end");
        // 正常标题零误伤：数字剧名、集号区间、ASCII 标点、扩展名
        assert_eq!(clean_title("普通标题 第1集"), "普通标题 第1集");
        assert_eq!(clean_title("1990-2020 经典回顾"), "1990-2020 经典回顾");
        assert_eq!(clean_title("妻善3.mp4"), "妻善3.mp4");
        assert_eq!(clean_title("EP01-02 (全集)"), "EP01-02 (全集)");
        // 全符号 ⇒ 空 = 如实「没有标题」（BUG-154 纪律，交回退链接手）
        assert_eq!(clean_title("🌟🌟🌟"), "");
        assert_eq!(clean_title("《》"), "");
        assert_eq!(clean_title("   "), "");
        assert_eq!(clean_title(""), "");
    }

    /// 交付约束的**直接**判据：不论批次怎么切，规范化剧集名都一致 ——
    /// 这是「多批次入库 title == 一次性全批入库 title」的单测版本。
    #[test]
    fn normalized_series_title_is_batch_independent() {
        // 同一部剧的四条 caption（真实写法：剧名 + 集号 + 标签）
        let captions = [
            "异世界男妓-瓦尔哈拉神枪馆 EP01 #短剧",
            "异世界男妓-瓦尔哈拉神枪馆 EP02 #短剧",
            "异世界男妓-瓦尔哈拉神枪馆 EP03-04 集合集 #短剧",
            "异世界男妓-瓦尔哈拉神枪馆 #短剧",
        ];
        let normalize = |cap: &str| {
            let (title, _) = crate::media::split_caption(cap);
            normalized_series_name(&title.unwrap_or_default())
        };
        // 一次性全批：取第一条（等价于 routes 里 first_caption → 规范化）
        let all_at_once = normalize(captions[0]);
        // 任意单条分批：结果必须与全批一致
        for cap in captions {
            assert_eq!(
                normalize(cap), all_at_once,
                "batch split must not change the series title (caption={cap:?})"
            );
        }
        assert_eq!(all_at_once, "异世界男妓-瓦尔哈拉神枪馆");
    }

    // ---- BUG-162：破坏性动作前必须先判 TG 标记；500 分支下字节必须一字节未删 ----

    /// 构造一个「下载目录」指向独立临时目录的 `AppState`（仅本组用例使用）。
    async fn state_in_download_dir(dir: &std::path::Path) -> Arc<AppState> {
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        let st = Arc::new(AppState::new(
            Arc::new(crate::unavailable::UnavailableClient::new("test")),
            cfg,
            Availability::Unavailable("test".to_string()),
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, dir).await;
        st
    }

    /// 每次调用都给出唯一临时目录（进程内并发用例互不串扰）。
    fn scratch_dir(tag: &str) -> std::path::PathBuf {
        // 2026-10-19：夹具必须在**非禁用盘**（`store::fixture_base`）：下载根解析到
        // C: 会被改道到真实内容根 `D:\OrigDown`，「钉下载根」会静默指向用户真实
        // 内容目录 —— 媒资清理类用例会在真实文件上动手。落点跟着工作区 target/tmp 走。
        let d = crate::store::fixture_base(tag);
        std::fs::create_dir_all(&d).expect("scratch dir must be creatable");
        d
    }

    /// BUG-323：把 `dir` 钉成**下载根**（受管根 / 权限边界）。
    ///
    /// 下载路径的真源在 `Store`（`app_setting download_dir`），不再是
    /// `Config.download_dir` —— 后者在 BUG-323 之后只剩「启动期提示」作用。
    /// 夹具**只允许落在非禁用盘的测试夹具根**上：库根已跟随下载根，夹具若不钉，
    /// 默认档会落到用户真实的 `~/Downloads`（媒资清理类用例一旦跑起来就会动那里
    /// 的文件）；而钉在 C: 上又会被禁用盘规则改道到真实内容根 `D:\OrigDown`。
    async fn pin_download_dir(st: &AppState, dir: &std::path::Path) {
        assert!(
            dir.starts_with(crate::store::fixture_root()),
            "夹具只允许把下载根钉在非禁用盘的测试夹具根上，收到 {dir:?}"
        );
        st.store
            .set_setting("download_dir", dir.to_string_lossy().as_ref())
            .await
            .expect("pin download root");
    }

    /// BUG-162 判据：TG 标记清除失败时，接口必须在**动手删字节之前**中止 ——
    /// 三态实测：HTTP 500、条目仍在、且**盘上字节仍在**（一字节未删）。
    ///
    /// 构造「标记清除失败」：`source=tg` 且 `ref` 不可解析 —— `reset_tg_flag` 直接返回
    /// false（与 QA 复现方式一致）。缺陷原形下顺序相反，字节会先被删掉再返回 500。
    #[tokio::test]
    async fn delete_media_item_aborts_before_deleting_bytes_when_tg_flag_cannot_clear() {
        let dir = scratch_dir("del_tg_flag_fail");
        let st = state_in_download_dir(&dir).await;

        let f = dir.join("stale.mp4");
        std::fs::write(&f, vec![0u8; 777]).expect("seed bytes");
        let file_path = f.to_string_lossy().into_owned();
        let id = st
            .store
            .upsert_media_item(
                "tg",
                "not-a-valid-tg-ref",
                "t",
                "video",
                Some(&file_path),
                Some(777),
                None,
                None,
            )
            .await
            .expect("insert item");

        let result = delete_media_item(State(st.clone()), Path(id)).await;
        let err = match result {
            Ok(_) => panic!("标记清不掉必须报错，不得假装成功"),
            Err(e) => e,
        };
        assert_eq!(
            err.status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "标记清除失败必须如实 500"
        );
        assert!(
            f.exists(),
            "BUG-162：500 分支下字节必须仍在盘上（缺陷原形是把字节删了再 500）"
        );
        assert_eq!(
            std::fs::metadata(&f).expect("stat bytes").len(),
            777,
            "字节数必须与失败前一致"
        );
        assert!(
            st.store.get_media_item(id).await.unwrap().is_some(),
            "条目必须仍在（`nothing was deleted` 必须为真）"
        );
    }

    /// 反向回归：正常删除路径仍然**真的删掉字节**（别把「先判标记」写成「永不删字节」）。
    #[tokio::test]
    async fn delete_media_item_still_removes_bytes_for_a_deletable_source() {
        let dir = scratch_dir("del_ok");
        let st = state_in_download_dir(&dir).await;

        let f = dir.join("gone.mp4");
        std::fs::write(&f, vec![0u8; 128]).expect("seed bytes");
        let file_path = f.to_string_lossy().into_owned();
        // 非 tg 来源：`reset_tg_flag` 直接放行 —— 验证字节删除这一半仍然工作。
        let id = st
            .store
            .upsert_media_item(
                "local",
                "x",
                "t",
                "video",
                Some(&file_path),
                Some(128),
                None,
                None,
            )
            .await
            .expect("insert item");

        let result = delete_media_item(State(st.clone()), Path(id)).await;
        assert!(result.is_ok(), "非 tg 来源的删除不应报错");
        assert!(!f.exists(), "正常删除必须真的把字节删掉");
        assert!(
            st.store.get_media_item(id).await.unwrap().is_none(),
            "条目必须从库里移除"
        );
    }

    /// BUG-1375：本地字节已不在盘上时摘除来源是**幂等成功**，不得报 bytesError。
    /// 反向证伪：旧实现把 NotFound 也当失败，本用例必红（响应带 bytesError）。
    #[tokio::test]
    async fn bug1375_missing_bytes_are_idempotent_success() {
        let dir = scratch_dir("bug1375_notfound");
        let st = state_in_download_dir(&dir).await;
        let missing = dir.join("already-gone.mp4");
        debug_assert!(!missing.exists());
        let file_path = missing.to_string_lossy().into_owned();
        let id = st
            .store
            .upsert_media_item(
                "local",
                "bug1375-missing",
                "t",
                "video",
                Some(&file_path),
                Some(128),
                None,
                None,
            )
            .await
            .expect("insert item");

        let body = super::delete_media_item_core(&st, id)
            .await
            .expect("字节不在盘上仍应成功摘除来源");
        assert_eq!(body["bytesRemoved"], json!(true));
        assert!(
            body.get("bytesError").is_none(),
            "NotFound = 删除已达成，不得给用户「删除失败 os error 2」"
        );
        assert!(
            st.store.get_media_item(id).await.unwrap().is_none(),
            "来源必须真的摘除"
        );
    }

    /// BUG-1375 边界：真实 IO 错误（路径是目录）仍必须如实报 bytesError。
    #[tokio::test]
    async fn bug1375_real_io_error_still_reports_bytes_error() {
        let dir = scratch_dir("bug1375_ioerr");
        let st = state_in_download_dir(&dir).await;
        let target = dir.join("directory-not-a-file.mp4");
        std::fs::create_dir_all(&target).expect("seed directory");
        let file_path = target.to_string_lossy().into_owned();
        let id = st
            .store
            .upsert_media_item(
                "local",
                "bug1375-ioerr",
                "t",
                "video",
                Some(&file_path),
                Some(128),
                None,
                None,
            )
            .await
            .expect("insert item");

        let body = super::delete_media_item_core(&st, id)
            .await
            .expect("删除条目本身仍应成功（字节错误不中止）");
        assert_eq!(body["bytesRemoved"], json!(false));
        assert!(
            body.get("bytesError").is_some(),
            "非 NotFound 的真实 IO 错误必须保留 bytesError"
        );
    }

    /// BUG-714：自检函数本身必须**如实返回失败** —— 二进制不存在 ⇒ `Err`。
    /// （防的是「自检恒 Ok」这种更隐蔽的形态：那样等于没检。）
    #[tokio::test]
    async fn hw_encoder_self_test_reports_failure_for_a_missing_binary() {
        let err = super::hw_encoder_works(
            std::path::Path::new("no_such_ffmpeg_for_bug714.exe"),
            "h264_nvenc",
        )
        .await
        .expect_err("不存在的 ffmpeg 必须返回 Err");
        assert!(
            err.contains("spawn failed"),
            "失败原因要能定位（实际：{err}）"
        );
    }

    /// BUG-713：封面候选来自三层（本剧每集图 / 其他剧集 / 管理路径），后两层选来的
    /// **图片条目天然不在本剧分集里** —— 旧校验按「必须是本剧分集」拒收，于是用户
    /// 每换一次图就吃一个 500（实测：`cover item 2057 is not an episode of series 967`）。
    ///
    /// 判据三条：
    /// ① 本剧分集条目 ⇒ 通过（BUG-537 原语义）；
    /// ② **任意存在的图片条目** ⇒ 通过（图片当封面就是封面的语义）；
    /// ③ 不存在的 id / **非图非视频**（audio/file）⇒ 422（不是 500），且列值原封不动。
    ///
    /// BUG-960 A（2026-11-16 用户拍板）：他人剧的**视频**条目现在必须通过 —— 「选视频 =
    /// 取它的帧作封面」，`cover_kind` 派生列自动变 video，前端据此抽帧。旧断言「视频必须
    /// 被拒」由本次裁定 supersede，已改为通过。
    #[tokio::test]
    async fn patch_series_accepts_photo_covers_from_other_sources_and_422s_on_dirty_ids() {
        let dir = scratch_dir("cover_713");
        let st = state_in_download_dir(&dir).await;
        let sid = st
            .store
            .create_series("换图剧", None, "series", None, None)
            .await
            .unwrap();
        let ep_item = st
            .store
            .upsert_media_item("local", "ep1", "第一集", "video", None, None, None, None)
            .await
            .unwrap();
        st.store.add_episode(sid, ep_item, 1, 1).await.unwrap();
        // 另一部剧里的图（＝「其他剧集 / 管理路径」层选来的那种）
        let other_photo = st
            .store
            .upsert_media_item("local", "p1", "别处的图", "photo", None, None, None, None)
            .await
            .unwrap();
        let other_video = st
            .store
            .upsert_media_item("local", "v9", "别处的视频", "video", None, None, None, None)
            .await
            .unwrap();

        let patch = |v: serde_json::Value| -> SeriesPatch {
            serde_json::from_value(v).expect("body deserializes")
        };

        // ② 外部图片：必须成功
        patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch(json!({ "coverItemId": other_photo }))),
        )
        .await
        .expect("外部图片条目必须能当封面（BUG-709 的三层候选都落在这一条上）");
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.cover_item_id,
            Some(other_photo),
            "外部图片必须真的写进 cover_item_id"
        );

        // ③ 不存在的 id ⇒ 422（可枚举的非法输入不该报成 500）
        let err = patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch(json!({ "coverItemId": 999_999 }))),
        )
        .await
        .err()
        .expect("不存在的条目必须被拒绝");
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);

        // ③ BUG-960 A：他人剧的视频条目 ⇒ 通过（取帧作封面，cover_kind 自动变 video）
        patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch(json!({ "coverItemId": other_video }))),
        )
        .await
        .expect("他人剧的视频条目必须能作封面（BUG-960 方案 A：取帧作封面）");
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.cover_item_id,
            Some(other_video),
            "视频封面必须真的写进 cover_item_id"
        );

        // ③b 非图非视频（audio）⇒ 422，且列值原封不动（拒收分支仍有牙）。
        let other_audio = st
            .store
            .upsert_media_item("local", "a1", "别处的音频", "audio", None, None, None, None)
            .await
            .unwrap();
        let err = patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch(json!({ "coverItemId": other_audio }))),
        )
        .await
        .err()
        .expect("audio 不得当封面");
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.cover_item_id,
            Some(other_video),
            "被拒后列值必须原封不动（不得部分写入）"
        );

        // ① 本剧分集条目仍然通过（老行为不变）
        patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch(json!({ "coverItemId": ep_item }))),
        )
        .await
        .expect("本剧分集条目必须仍然能当封面");
    }

    /// BUG-258：`PATCH /api/media/series/:id` 收到非法 `kind` 必须 **422**。
    ///
    /// 缺陷原形：路由把 `SeriesPatch` 原样交给 store，而 `kind` 是「任何字符串都
    /// 照收」的字段 ⇒ `{"kind":"garbage"}` 成功写入，界面上的 `kindLabel()` 又把
    /// 未知值原样透出，于是出现一个用户看得见、却没有任何语义的徽标。
    /// **非法状态必须不可表达。**
    #[tokio::test]
    async fn patch_series_rejects_a_kind_outside_the_enum_with_422() {
        let dir = scratch_dir("kind_422");
        let st = state_in_download_dir(&dir).await;
        let sid = st
            .store
            .create_series("合法剧", None, "series", None, None)
            .await
            .unwrap();

        // 逐个非法值都必须 422（大小写敏感、空串、以及「看起来像」的近邻词）。
        for bad in ["garbage", "", "Album", "SERIES", "series ", "album2"] {
            let body: SeriesPatch = serde_json::from_value(json!({ "kind": bad }))
                .unwrap_or_else(|e| panic!("body must deserialize so the 422 comes from validation: {e}"));
            let res = patch_media_series(State(st.clone()), Path(sid), Json(body)).await;
            let err = match res {
                Ok(_) => panic!("kind={bad:?} 必须被拒绝，却返回成功"),
                Err(e) => e,
            };
            assert_eq!(
                err.status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "kind={bad:?} 必须 422（可枚举的非法值不该报成 500）"
            );
            // 422 之后列值必须原封不动。
            assert_eq!(
                st.store.get_series(sid).await.unwrap().unwrap().series.kind,
                "series",
                "kind={bad:?} 被拒后不得部分写入"
            );
        }

        // 三个合法值都必须 200（别把枚举写死成只认一个）。
        for good in crate::media::SERIES_KINDS {
            let body: SeriesPatch =
                serde_json::from_value(json!({ "kind": good })).expect("legal kind deserializes");
            let res = patch_media_series(State(st.clone()), Path(sid), Json(body)).await;
            assert!(res.is_ok(), "kind={good:?} 必须被接受");
            assert_eq!(
                st.store.get_series(sid).await.unwrap().unwrap().series.kind,
                good,
                "kind={good:?} 必须真的写进列"
            );
        }
    }

    /// BUG-258：`POST /api/media/series` 同样拒绝非法 `kind`（建剧集也是写路径）。
    #[tokio::test]
    async fn create_series_rejects_a_kind_outside_the_enum_with_422() {
        let dir = scratch_dir("kind_422_create");
        let st = state_in_download_dir(&dir).await;
        let res = create_media_series(
            State(st.clone()),
            Json(super::CreateSeriesReq {
                title: "坏剧".to_string(),
                description: None,
                kind: Some("garbage".to_string()),
                year: None,
            }),
        )
        .await;
        let err = match res {
            Ok(_) => panic!("非法 kind 必须被拒绝，却返回成功"),
            Err(e) => e,
        };
        assert_eq!(err.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            st.store.list_series().await.unwrap().is_empty(),
            "被拒的建剧请求不得留下任何行"
        );
    }

    /// BUG-258 判据 3 + 判据 4（HTTP 层）：`{"year": null}` 清空年份，
    /// 而**缺省该键**保持原值。
    ///
    /// 这是前端唯一的通道（`SeriesEditPanel` 的保存），因此必须在端点这一层
    /// 证明三态成立 —— 只在 store 层证明不足以说明真实调用链可用。
    #[tokio::test]
    async fn patch_series_year_clears_on_explicit_null_and_keeps_when_absent() {
        let dir = scratch_dir("year_three_state");
        let st = state_in_download_dir(&dir).await;
        let sid = st
            .store
            .create_series("年份剧", None, "series", Some(2024), None)
            .await
            .unwrap();

        let patch_json = |v: serde_json::Value| -> SeriesPatch {
            serde_json::from_value(v).expect("body deserializes")
        };

        // ① 设值 → 2024 保持。
        let res = patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch_json(json!({ "year": 2024 }))),
        )
        .await;
        assert!(res.is_ok());
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.year,
            Some(2024)
        );

        // ② 缺省 year 键（只改标题）→ 年份不得被写坏（判据 4）。
        let res = patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch_json(json!({ "title": "只改标题" }))),
        )
        .await;
        assert!(res.is_ok());
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.year,
            Some(2024),
            "BUG-258 判据 4：缺省 year 键必须是不改"
        );

        // ③ 显式 null → 清空为 NULL（判据 3）。缺陷原形下这里是 200 但值不变。
        let res = patch_media_series(
            State(st.clone()),
            Path(sid),
            Json(patch_json(json!({ "year": null }))),
        )
        .await;
        assert!(res.is_ok(), "清空年份必须是成功而不是报错");
        assert_eq!(
            st.store.get_series(sid).await.unwrap().unwrap().series.year,
            None,
            "BUG-258 判据 3：PATCH {{\"year\": null}} 必须把年份清成 NULL"
        );
    }

    // ---- TTFB：初始突发信用（每响应以「秒」为额度，随码率自动缩放）----

    /// 纯数学：burst 信用把速率曲线整体右移，稳态斜率仍是 `1 / bps`。
    #[test]
    fn delivery_due_secs_matches_burst_then_ramps() {
        // 首 1 MiB 落在 4s 信用内 → 「应有耗时」为 0（立即可发）。
        assert_eq!(delivery_due_secs(1024 * 1024, 1048576.0, 4.0), 0.0);
        // 8 MiB：应有耗时 8s − 4s 信用 = 4s。
        assert_eq!(delivery_due_secs(8 * 1024 * 1024, 1048576.0, 4.0), 4.0);
        // 0 字节 → 0。
        assert_eq!(delivery_due_secs(0, 1048576.0, 4.0), 0.0);
    }

    /// 验牙测试：带 burst 信用时，第一个块必须**立即**到达（TTFB 不再是 chunk/bps）。
    ///
    /// 4 MiB 文件 + `duration=500` ⇒ 速率被 1 MiB/s 下限钉住；`CHUNK = 1 MiB`，
    /// 旧实现首块要等 `1MiB / 1MiB/s ≈ 1000 ms`，本用例会因此 FAIL。
    /// BUG-226：`t` 锚点解析——缺省/近零归一为 None（走正式代理时间轴）。
    #[test]
    fn parse_stream_start_ignores_absent_and_near_zero() {
        let mut q: HashMap<String, String> = HashMap::new();
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), None);
        q.insert("t".into(), "0".into());
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), None);
        q.insert("t".into(), "0.1".into());
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), None);
    }

    /// BUG-226：合法正锚点原样通过；前后空白容忍。
    #[test]
    fn parse_stream_start_accepts_positive_anchor() {
        let mut q: HashMap<String, String> = HashMap::new();
        q.insert("t".into(), "30".into());
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), Some(30.0));
        q.insert("t".into(), " 12.5 ".into());
        assert_eq!(parse_stream_start(&q, None).unwrap(), Some(12.5));
    }

    /// BUG-226：垃圾与负数必须 400，绝不把任意字符串带进 ffmpeg 命令行。
    #[test]
    fn parse_stream_start_rejects_garbage_and_negative() {
        let mut q: HashMap<String, String> = HashMap::new();
        q.insert("t".into(), "abc".into());
        assert!(parse_stream_start(&q, None).is_err());
        q.insert("t".into(), "-1".into());
        assert!(parse_stream_start(&q, None).is_err());
        q.insert("t".into(), "NaN".into());
        assert!(parse_stream_start(&q, None).is_err());
    }

    /// BUG-226：锚点被钳进源内（至少给 ffmpeg 留 0.5s 可转）；未知时长不设上限。
    #[test]
    fn parse_stream_start_clamps_to_source_tail() {
        let mut q: HashMap<String, String> = HashMap::new();
        q.insert("t".into(), "49.9".into());
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), Some(49.5));
        q.insert("t".into(), "1000".into());
        assert_eq!(parse_stream_start(&q, Some(50)).unwrap(), Some(49.5));
        q.insert("t".into(), "1000".into());
        assert_eq!(parse_stream_start(&q, None).unwrap(), Some(1000.0));
    }

    #[tokio::test]
    async fn serve_local_file_first_byte_is_immediate() {
        use futures::StreamExt;
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 排除外部 env 干扰：清掉 bps / burst 覆盖，走纯默认路径。
        std::env::remove_var("ORIG_TG_DELIVERY_BPS");
        std::env::remove_var("ORIG_TG_DELIVERY_BURST_SECS");

        let dir = scratch_dir("first_byte");
        let f = dir.join("sample.mp4");
        std::fs::write(&f, vec![0u8; 4 * 1024 * 1024]).expect("seed 4 MiB");
        let path = f.to_string_lossy().into_owned();

        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, HeaderValue::from_static("bytes=0-"));

        // 从发起到取回第一块 = 完整 time-to-first-byte。
        let t0 = std::time::Instant::now();
        let resp = match serve_local_file(&path, Some("video"), Some(500), &headers, None).await {
            Ok(r) => r,
            Err(e) => panic!("serve must succeed, got {}: {}", e.status, e.message()),
        };
        let mut stream = resp.into_body().into_data_stream();
        let first = stream.next().await.expect("must yield a first chunk");
        let elapsed = t0.elapsed();
        assert!(first.is_ok(), "first chunk must be Ok");
        assert!(
            elapsed < std::time::Duration::from_millis(150),
            "首块必须立即到达（burst 信用生效）；实际耗时 {elapsed:?}"
        );
    }

    /// 反向回归：burst 信用不得把稳态节流关掉（BUG-033 节流路径本身仍须生效）。
    ///
    /// BUG-199 之后默认不限速（环回口带宽免费），故本用例**显式开启**限速：
    /// 设 `ORIG_TG_DELIVERY_BPS=1048576`（1 MiB/s）且 `ORIG_TG_DELIVERY_BURST_SECS=0`，
    /// 4 MiB 读完整体必须 >= 3.0 s（理论上 ~4 s）。守住「环境变量启用节流时 pacing 仍在」。
    #[tokio::test]
    async fn serve_local_file_still_throttles() {
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("ORIG_TG_DELIVERY_BPS", "1048576");
        std::env::set_var("ORIG_TG_DELIVERY_BURST_SECS", "0");

        let dir = scratch_dir("throttle");
        let f = dir.join("sample.mp4");
        std::fs::write(&f, vec![0u8; 4 * 1024 * 1024]).expect("seed 4 MiB");
        let path = f.to_string_lossy().into_owned();

        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, HeaderValue::from_static("bytes=0-"));

        let t0 = std::time::Instant::now();
        let resp = match serve_local_file(&path, Some("video"), Some(500), &headers, None).await {
            Ok(r) => r,
            Err(e) => panic!("serve must succeed, got {}: {}", e.status, e.message()),
        };
        let body = axum::body::to_bytes(resp.into_body(), 16 * 1024 * 1024)
            .await
            .expect("body must be fully readable");
        let elapsed = t0.elapsed();
        // 无论断言结果如何都先清 env —— 它是进程级，会污染其他用例。
        std::env::remove_var("ORIG_TG_DELIVERY_BURST_SECS");

        assert_eq!(body.len(), 4 * 1024 * 1024, "必须读完整体");
        assert!(
            elapsed >= std::time::Duration::from_secs(3),
            "burst=0 时稳态节流必须仍在（4 MiB @ 1 MiB/s ⇒ ~4s）；实际耗时 {elapsed:?}"
        );
        // 无论断言结果如何都先清 env —— 它是进程级，会污染其他用例。
        std::env::remove_var("ORIG_TG_DELIVERY_BPS");
        std::env::remove_var("ORIG_TG_DELIVERY_BURST_SECS");
    }

    /// BUG-199 反向回归：环回口默认**不限速**。
    ///
    /// 不加任何 env 覆盖时，4 MiB 文件必须远快于节流（< 1 s 读完），
    /// 确保本地 WEB 投递与本地播放器同速、不再卡顿。
    #[tokio::test]
    async fn serve_local_file_unthrottled_by_default() {
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 排除外部 env 干扰：清掉 bps / burst 覆盖，走纯默认路径。
        std::env::remove_var("ORIG_TG_DELIVERY_BPS");
        std::env::remove_var("ORIG_TG_DELIVERY_BURST_SECS");

        let dir = scratch_dir("unthrottled");
        let f = dir.join("sample.mp4");
        std::fs::write(&f, vec![0u8; 4 * 1024 * 1024]).expect("seed 4 MiB");
        let path = f.to_string_lossy().into_owned();

        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, HeaderValue::from_static("bytes=0-"));

        let t0 = std::time::Instant::now();
        let resp = match serve_local_file(&path, Some("video"), Some(500), &headers, None).await {
            Ok(r) => r,
            Err(e) => panic!("serve must succeed, got {}: {}", e.status, e.message()),
        };
        let body = axum::body::to_bytes(resp.into_body(), 16 * 1024 * 1024)
            .await
            .expect("body must be fully readable");
        let elapsed = t0.elapsed();

        assert_eq!(body.len(), 4 * 1024 * 1024, "必须读完整体");
        assert!(
            elapsed < std::time::Duration::from_secs(1),
            "环回口默认必须不限速（4 MiB 应远小于 1s 读完）；实际耗时 {elapsed:?}"
        );
    }

    // ---- D1=B 第一步：集的统一挂载读模型（路由层契约）----

    /// `GET /api/media/episodes/:id/bindings` 的**路由层**契约。
    ///
    /// 为什么不能只靠 `media.rs` 的单测（BUG-156）：那只证明「读模型算得对」，
    /// 证不了「路由挂得上、404 分得清、JSON 键名对」。这三件事只有路由层看得见：
    ///   1. **路由表能建起来** —— axum 对冲突/重复路由在建表时即 panic；
    ///   2. **集不存在 → 404** —— 不得静默返回空列表（那会让前端把「集没了」
    ///      误读成「这集没挂任何东西」）；
    ///   3. **JSON 键名契约** —— `itemId`/`role`/`seq`/`ref`，前端按它取数；
    ///      `ref` 键必须**存在**（可为 null），否则前端 `?.` 链会静默变 undefined。
    #[tokio::test]
    async fn episode_bindings_route_contract() {
        use crate::unavailable::UnavailableClient;

        let store = Store::open(":memory:")
            .await
            .expect("in-memory store must open");
        let st = Arc::new(AppState::new(
            Arc::new(UnavailableClient::new("test: link down")),
            Config::default(),
            Availability::Unavailable("test".to_string()),
            false,
            store,
        ));

        // ① 本 handler 可挂载（冲突/重复注册会在这里 panic，而不是等到运行时）。
        // BUG-805 / D2-B：全量注册表迁到宿主 crate orig-daemon::routes::media_router，
        // 这里不维护第二份路由表。
        let _: axum::Router = axum::Router::new()
            .route("/api/media/episodes/:id/bindings", axum::routing::get(super::list_episode_bindings))
            .with_state(st.clone());

        // ② 集不存在 ⇒ 404
        match list_episode_bindings(State(st.clone()), Path(999_999_i64)).await {
            Ok(_) => panic!("不存在的集必须 404，不得静默返回空列表"),
            Err(e) => assert_eq!(e.status, StatusCode::NOT_FOUND, "集不存在必须是 404"),
        }

        // ③ 存在的集 ⇒ 200 + 键名契约
        let sid = st
            .store
            .create_series("剧", None, "series", None, None)
            .await
            .unwrap();
        let vid = st
            .store
            .upsert_media_item("tg", "v:1", "主版本", "video", None, None, None, None)
            .await
            .unwrap();
        let ep = st.store.add_episode(sid, vid, 1, 1).await.unwrap();

        let resp = match list_episode_bindings(State(st.clone()), Path(ep)).await {
            Ok(r) => r.into_response(),
            Err(e) => panic!("存在的集必须 200，实得 {}: {}", e.status, e.message()),
        };
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1 << 20)
            .await
            .expect("body must be readable");
        let v: serde_json::Value = serde_json::from_slice(&body).expect("must be JSON");
        let item = &v["items"][0];
        assert_eq!(item["role"], "main", "单来源集的第一项必须是 main");
        assert_eq!(item["itemId"], vid, "键名必须是 itemId（camelCase 契约）");
        assert_eq!(item["seq"], 0);
        assert_eq!(item["title"], "主版本");
        assert!(
            item.get("ref").is_some(),
            "`ref` 键必须存在（可为 null），否则前端取键会静默变 undefined"
        );
        assert_eq!(
            v["items"].as_array().map(|a| a.len()),
            Some(1),
            "只有主条目时**恰好** 1 项 —— 界面不该据此画出两个「来源」"
        );
    }

    // ---- byte-ownership P1：登记前移（metadata-first ingest） ----

    use super::run_one_cache_task;
    use super::backfill_message_titles;

    use std::collections::HashMap;

    use crate::login::{
        Channel, Client, ClientError, DownloadOutcome, Folder, LoginPhase,
        MediaItem as TgMedia, MediaRange, MediaStream, SessionView, Thumbnail,
    };
    use crate::media::ItemQuery;
    use crate::store::CacheTask;

    const CACHE_FIXTURE_CHAT: i64 = 424242;
    const CACHE_FIXTURE_GROUP: i64 = 9001;

    /// 测试夹具客户端：固定消息元数据 + 可注入的下载失败（P1 单测用）。
    struct CacheFixtureClient {
        chat_id: i64,
        msgs: HashMap<i64, TgMedia>,
        /// 下载必失败的消息号（模拟字节获取失败）。
        fail_downloads: Vec<i64>,
        /// BUG-257：true = 每个消息只**第一次**尝试失败（瞬时故障模型），重试放行。
        /// false（默认，既有测试语义）= 列表内的消息**每次**都失败。
        fail_first_attempt_only: bool,
        /// download() 调用计数（按消息号）——重试幂等判据的观测点：
        /// 已成功条目在 retry 后**不得**再次下载（BUG-257 方向 3 实测要求）。
        download_calls: Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    }

    fn fixture_msg(
        id: i64,
        media_type: &str,
        mime: &str,
        caption: Option<&str>,
        group: Option<i64>,
    ) -> TgMedia {
        TgMedia {
            id,
            caption: caption.map(str::to_string),
            mime_type: Some(mime.to_string()),
            size: Some(4096),
            media_type: Some(media_type.to_string()),
            file_name: None,
            date: Some(1_700_000_000 + id),
            duration: if media_type == "video" { Some(12) } else { None },
            // BUG-113：视频 1080p、照片 1280x960 —— 质量判据的夹具基线。
            width: Some(if media_type == "video" { 1920 } else { 1280 }),
            height: Some(if media_type == "video" { 1080 } else { 960 }),
            group_id: group,
            has_media: true,
        }
    }

    fn mixed_group_msgs() -> Vec<TgMedia> {
        vec![
            fixture_msg(1, "video", "video/mp4", Some("某剧 EP01 #tag"), Some(CACHE_FIXTURE_GROUP)),
            fixture_msg(2, "photo", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
            fixture_msg(3, "video", "video/mp4", Some("某剧 EP02"), Some(CACHE_FIXTURE_GROUP)),
            fixture_msg(4, "photo", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
        ]
    }

    #[async_trait::async_trait]
    impl Client for CacheFixtureClient {
        async fn start(&self, _phone: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::CodeRequired)
        }
        async fn submit_code(&self, _p: &str, _c: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::Authorized)
        }
        async fn submit_password(&self, _p: &str, _w: &str) -> Result<LoginPhase, ClientError> {
            Err(ClientError::Other("no 2FA in fixture client".into()))
        }
        async fn view(&self) -> SessionView {
            SessionView { phase: LoginPhase::Authorized, phone: None, user_id: None }
        }
        async fn dialogs(&self) -> Result<Vec<Channel>, ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<Folder>, ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _chat_id: i64,
            _limit: u32,
            _before_id: Option<i64>,
        ) -> Result<Vec<TgMedia>, ClientError> {
            Ok(Vec::new())
        }
        async fn thumb(
            &self,
            _chat_id: i64,
            _message_id: i64,
        ) -> Result<Option<Thumbnail>, ClientError> {
            Ok(None)
        }
        async fn media(
            &self,
            _chat_id: i64,
            _message_id: i64,
            _range: Option<MediaRange>,
        ) -> Result<MediaStream, ClientError> {
            Err(ClientError::MediaNotFound)
        }
        async fn download(
            &self,
            chat_id: i64,
            message_id: i64,
            dir: &str,
            _progress: Option<&crate::login::DownloadProgress>,
        ) -> Result<DownloadOutcome, ClientError> {
            // 计数先行：无论成败，「这条被下载过几次」都是幂等判据的原始事实。
            {
                let mut g = self
                    .download_calls
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *g.entry(message_id).or_insert(0) += 1;
                let attempts = *g.get(&message_id).unwrap_or(&0);
                let injected = self.fail_downloads.contains(&message_id);
                let must_fail =
                    injected && (!self.fail_first_attempt_only || attempts == 1);
                if must_fail {
                    return Err(ClientError::Other("injected download failure".into()));
                }
            }
            let path = std::path::Path::new(dir).join(format!("fixture-{chat_id}-{message_id}.mp4"));
            // BUG-596 P2：每条消息的夹具字节必须**不同** —— 真实世界里两个视频不可能
            // 是同一份内容。此前所有消息都写 `fixture-bytes`，于是它们的 `content_hash`
            // 完全相同，按内容身份归并（一集多源）会把两条不同消息并成一集，
            // 让「新旧实现结构等价」这类断言失去意义。长度仍是 13（`bytes` 判据不变）。
            let payload = format!("fixture-{message_id:05}");
            std::fs::write(&path, payload.as_bytes())
                .map_err(|e| ClientError::Other(format!("write: {e}")))?;
            Ok(DownloadOutcome {
                message_id,
                path: path.to_string_lossy().into_owned(),
                bytes: 13,
                content_hash: None,
                dedup: false,
            })
        }
        async fn message_meta(
            &self,
            chat_id: i64,
            message_id: i64,
        ) -> Result<Option<TgMedia>, ClientError> {
            if chat_id != self.chat_id {
                return Ok(None);
            }
            Ok(self.msgs.get(&message_id).cloned())
        }
    }

    async fn cache_fixture_state(
        dir: &std::path::Path,
        fail: Vec<i64>,
        msgs: Vec<TgMedia>,
    ) -> Arc<AppState> {
        cache_fixture_state_counted(dir, fail, msgs, false).await.0
    }

    /// 同 [`cache_fixture_state`]，但把 download() 调用计数交给调用方，
    /// 并可选「瞬时故障」模型（每消息只第一次失败）——BUG-257 方向 3 的
    /// 重试幂等判据要用它**实测**「已成功条目不得重新下载」。
    async fn cache_fixture_state_counted(
        dir: &std::path::Path,
        fail: Vec<i64>,
        msgs: Vec<TgMedia>,
        fail_first_attempt_only: bool,
    ) -> (Arc<AppState>, Arc<std::sync::Mutex<HashMap<i64, usize>>>) {
        let mut by_id = HashMap::new();
        for m in msgs {
            by_id.insert(m.id, m);
        }
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        let calls = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let st = Arc::new(AppState::new(
            Arc::new(CacheFixtureClient {
                chat_id: CACHE_FIXTURE_CHAT,
                msgs: by_id,
                fail_downloads: fail,
                fail_first_attempt_only,
                download_calls: calls.clone(),
            }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, dir).await;
        (st, calls)
    }

    /// 同 [`cache_fixture_state`]，但允许指定**代理配置**（BUG-920 需要它：
    /// 代理是进程级配置，只能在建 `AppState` 时注入，事后改 `st.config` 不可行）。
    async fn cache_fixture_state_with_proxy(
        dir: &std::path::Path,
        proxy: Option<&str>,
        proxy_source: Option<&str>,
    ) -> Arc<AppState> {
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        cfg.proxy = proxy.map(str::to_string);
        cfg.proxy_source = proxy_source.map(str::to_string);
        let st = Arc::new(AppState::new(
            Arc::new(CacheFixtureClient {
                chat_id: CACHE_FIXTURE_CHAT,
                msgs: HashMap::new(),
                fail_downloads: vec![],
                fail_first_attempt_only: false,
                download_calls: Arc::new(std::sync::Mutex::new(HashMap::new())),
            }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, dir).await;
        st
    }

    async fn enqueue_fixture_task(st: &AppState, ids: &[i64], group: Option<i64>) -> CacheTask {
        let key = match group {
            Some(g) => format!("g:{CACHE_FIXTURE_CHAT}:{g}"),
            None => format!("m:{CACHE_FIXTURE_CHAT}:{}", ids[0]),
        };
        st.store
            .enqueue_cache_task(
                CACHE_FIXTURE_CHAT,
                group,
                &key,
                ids,
                &st.config.download_dir.to_string_lossy(),
            )
            .await
            .expect("enqueue must succeed")
            .expect("task must be created")
            .0
    }

    // ── BUG-271：慢流（墙钟上限）夹具与判据 ───────────────────────────────

    /// 「每 interval 来 1 chunk、共 chunks 块」的慢流客户端（BUG-271 判据 1）。
    ///
    /// 间隔刻意**远小于**空闲看门狗（90s）⇒ 空闲档对它**永不触发**——这正是
    /// 「慢」与「死」的分界：旧代码（无墙钟）会正常完成下载（只是慢），
    /// 新代码在墙钟内判失败。生产里的「每 89s 来 1 chunk」被等比缩到测试尺度
    /// （每 120ms 来 1 chunk），语义不变：chunk 间隔 ≪ 空闲阈值、总量 ≫ 墙钟。
    struct TrickleClient {
        chat_id: i64,
        msgs: HashMap<i64, TgMedia>,
        /// 走慢流的消息号；其余消息瞬时完成（与 CacheFixtureClient 同款落盘）。
        trickle: Vec<i64>,
        chunk_interval: std::time::Duration,
        chunks: usize,
        download_calls: Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    }

    #[async_trait::async_trait]
    impl Client for TrickleClient {
        async fn start(&self, _phone: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::CodeRequired)
        }
        async fn submit_code(&self, _p: &str, _c: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::Authorized)
        }
        async fn submit_password(&self, _p: &str, _w: &str) -> Result<LoginPhase, ClientError> {
            Err(ClientError::Other("no 2FA in trickle fixture".into()))
        }
        async fn view(&self) -> SessionView {
            SessionView { phase: LoginPhase::Authorized, phone: None, user_id: None }
        }
        async fn dialogs(&self) -> Result<Vec<Channel>, ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<Folder>, ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _c: i64,
            _l: u32,
            _b: Option<i64>,
        ) -> Result<Vec<TgMedia>, ClientError> {
            Ok(Vec::new())
        }
        async fn thumb(&self, _: i64, _: i64) -> Result<Option<Thumbnail>, ClientError> {
            Ok(None)
        }
        async fn media(
            &self,
            _: i64,
            _: i64,
            _: Option<MediaRange>,
        ) -> Result<MediaStream, ClientError> {
            Err(ClientError::MediaNotFound)
        }
        /// 慢流：逐 chunk 落盘、chunk 间睡 `chunk_interval`（**远小于**空闲阈值）。
        /// 被墙钟掐断时本 future 被 drop——与生产流被 drop 同构，残余半截文件
        /// 留在落盘目录（DB 无 downloaded 标志 ⇒ `cached_path` 不会误判已缓存）。
        async fn download(
            &self,
            chat_id: i64,
            message_id: i64,
            dir: &str,
            _progress: Option<&crate::login::DownloadProgress>,
        ) -> Result<DownloadOutcome, ClientError> {
            {
                let mut g = self.download_calls.lock().unwrap_or_else(|e| e.into_inner());
                *g.entry(message_id).or_insert(0) += 1;
            }
            let path = std::path::Path::new(dir).join(format!("trickle-{chat_id}-{message_id}.mp4"));
            if !self.trickle.contains(&message_id) {
                std::fs::write(&path, b"fast-bytes")
                    .map_err(|e| ClientError::Other(format!("write: {e}")))?;
                return Ok(DownloadOutcome {
                    message_id,
                    path: path.to_string_lossy().into_owned(),
                    bytes: 10,
                    content_hash: None,
                    dedup: false,
                });
            }
            let mut f = std::fs::File::create(&path)
                .map_err(|e| ClientError::Other(format!("create: {e}")))?;
            let mut total = 0u64;
            for i in 0..self.chunks {
                tokio::time::sleep(self.chunk_interval).await;
                use std::io::Write;
                f.write_all(format!("chunk-{i};").as_bytes())
                    .map_err(|e| ClientError::Other(format!("write: {e}")))?;
                total += 8;
            }
            Ok(DownloadOutcome {
                message_id,
                path: path.to_string_lossy().into_owned(),
                bytes: total,
                content_hash: None,
                dedup: false,
            })
        }
        async fn message_meta(
            &self,
            chat_id: i64,
            message_id: i64,
        ) -> Result<Option<TgMedia>, ClientError> {
            if chat_id != self.chat_id {
                return Ok(None);
            }
            Ok(self.msgs.get(&message_id).cloned())
        }
    }

    /// 慢流夹具状态（同 `cache_fixture_state` 的构造纪律）。
    async fn trickle_fixture_state(
        dir: &std::path::Path,
        trickle: Vec<i64>,
        interval: std::time::Duration,
        chunks: usize,
        msgs: Vec<TgMedia>,
    ) -> (
        Arc<AppState>,
        Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    ) {
        trickle_fixture_state_in(
            dir,
            ":memory:",
            trickle,
            interval,
            chunks,
            msgs,
            Arc::new(std::sync::Mutex::new(HashMap::new())),
        )
        .await
    }

    /// 同 [`trickle_fixture_state`]，但**库位置与调用计数器由调用方给定**。
    ///
    /// BUG-276 用它模拟「重启」：每次重启都 `Store::open` **同一个文件库**并构造
    /// 全新 `AppState`（新进程 ⇒ 新的 `Instant` 时基），唯一跨重启存活的东西只有
    /// 那个 db 文件 —— 若累计墙钟落在进程里，本用例必 FAIL。
    /// 计数器共享则是为了观测「第 N 次尝试到底有没有真的发起下载」。
    #[allow(clippy::too_many_arguments)]
    async fn trickle_fixture_state_in(
        dir: &std::path::Path,
        db: &str,
        trickle: Vec<i64>,
        interval: std::time::Duration,
        chunks: usize,
        msgs: Vec<TgMedia>,
        calls: Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    ) -> (
        Arc<AppState>,
        Arc<std::sync::Mutex<HashMap<i64, usize>>>,
    ) {
        let mut by_id = HashMap::new();
        for m in msgs {
            by_id.insert(m.id, m);
        }
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        let st = Arc::new(AppState::new(
            Arc::new(TrickleClient {
                chat_id: CACHE_FIXTURE_CHAT,
                msgs: by_id,
                trickle,
                chunk_interval: interval,
                chunks,
                download_calls: calls.clone(),
            }),
            cfg,
            Availability::Ready,
            false,
            Store::open(db).await.expect("store must open"),
        ));
        pin_download_dir(&st, dir).await;
        (st, calls)
    }

    fn trickle_msgs() -> Vec<TgMedia> {
        vec![
            fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), None),
            fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), None),
            fixture_msg(3, "video", "video/mp4", Some("某剧 EP03"), None),
        ]
    }

    async fn count_series(s: &Store) -> i64 {
        s.row_opt("SELECT COUNT(*) FROM media_series", ())
            .await
            .unwrap()
            .map(|r| r.get::<i64>(0).unwrap())
            .unwrap_or(0)
    }

    // ── BUG-957：Ok(0) 的两种语义必须分流（旧实现把「条目已在别处」也当归档失败）──

    /// 把 ref `tg:424242:<msg>` 的条目预先挂进一个既有剧集（模拟 task 155 场景：
    /// 旧任务重试时 EP1 的条目早已被既有剧认领）。
    async fn preclaim_item_in_series(s: &Store, msg_id: i64, title: &str) -> i64 {
        let item = s
            .upsert_media_item("tg", &format!("424242:{msg_id}"), title, "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s.create_series("既有剧", None, "series", None, None).await.unwrap();
        s.add_episode_ranged(sid, item, 1, 1, None).await.unwrap();
        sid
    }

    /// BUG-957 判据 1（部分跳过）：整批的首条已被别的剧集认领 ⇒ 合法跳过，
    /// **不得**回滚新建剧集 + 封锁重建——否则后续全部条目永不落位
    /// （task 155 实证：EP1 已在 327 ⇒ 9 条新 EP 字节在盘、剧集视图失明）。
    #[tokio::test]
    async fn bug957_first_item_claimed_elsewhere_must_not_block_the_rest() {
        let dir = scratch_dir("bug957_partial_claim");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), Some(7)),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), Some(7)),
                fixture_msg(3, "video", "video/mp4", Some("某剧 EP03"), Some(7)),
            ],
        )
        .await;
        // msg 1 的条目预先挂进既有剧（与 task 155 的 EP1/1442 同构）。
        preclaim_item_in_series(&st.store, 1, "某剧 EP01").await;
        let task = enqueue_fixture_task(&st, &[1, 2, 3], Some(7)).await;

        run_one_cache_task(&st, task.id).await;

        // msg 2/3 必须落位成新剧的两集（旧实现：series_blocked ⇒ 0 集）。
        let item2 = st.store.item_id_by_ref("tg", "424242:2").await.unwrap().expect("item2 registered");
        let item3 = st.store.item_id_by_ref("tg", "424242:3").await.unwrap().expect("item3 registered");
        let ep2 = st
            .store
            .claimed_item_ids(&[item2])
            .await
            .unwrap()
            .contains(&item2);
        let ep3 = st
            .store
            .claimed_item_ids(&[item3])
            .await
            .unwrap()
            .contains(&item3);
        assert!(ep2 && ep3, "后续条目必须落位（装回旧实现 series_blocked ⇒ 全部失明必红）");
        // 空壳剧集不得残留：落位后 fresh 翻 false，无回滚；全库剧集数 = 既有剧 + 新剧。
        assert_eq!(count_series(&st.store).await, 2, "恰好既有剧 + 新剧两部，无空壳");
    }

    /// BUG-957 判据 2（整批跳过）：全部条目都已被认领 ⇒ 收尾回滚空壳，
    /// 不留 0 分集的幽灵剧（与「归档失败」同终态，但不许把跳过当失败）。
    #[tokio::test]
    async fn bug957_all_items_claimed_rolls_back_empty_fresh_series_at_finish() {
        let dir = scratch_dir("bug957_all_claimed");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), Some(7)),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), Some(7)),
            ],
        )
        .await;
        preclaim_item_in_series(&st.store, 1, "某剧 EP01").await;
        preclaim_item_in_series(&st.store, 2, "某剧 EP02").await;
        let baseline = count_series(&st.store).await;
        let task = enqueue_fixture_task(&st, &[1, 2], Some(7)).await;

        run_one_cache_task(&st, task.id).await;

        let after = count_series(&st.store).await;
        assert_eq!(after, baseline, "整批被认领 ⇒ 新建空壳必须在收尾回滚，不得残留");
        // 既有认领不受影响（幂等跳过，不报错）。
        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(t.status, "done", "整批跳过是合法终态，不是失败");
    }

    /// BUG-271 判据 1：慢流（chunk 间隔 ≪ 空闲阈值）在**墙钟内**判失败，且**不弃单**。
    ///
    /// 「每 89s 来 1 chunk」在生产不可测（30min 档要等半小时），按语义等比缩小：
    /// 每 120ms 来 1 chunk（≪ 90s 空闲 ⇒ 空闲档永不触发，证明这确实是「慢」不是
    /// 「死」）、共 6 块 ≈ 0.72s（≫ 墙钟 0.4s，经 `download_item_max_secs` 设置注入）。
    /// 期望：条目 2 被墙钟判失败、条目 1/3 照常处理（done=2）、汇总只列条目 2、
    /// 原因串为「too slow」而非「no bytes for」——两种病两种话。
    #[tokio::test]
    async fn trickle_stream_hits_the_wall_clock_without_abandoning_the_rest() {
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = scratch_dir("bug271_trickle_wall");
        let (st, calls) =
            trickle_fixture_state(&dir, vec![2], std::time::Duration::from_millis(120), 6, trickle_msgs())
                .await;
        // 墙钟经 app_setting 注入（判据 3：改设置即生效，无需重编译）。
        st.store.set_setting("download_item_max_secs", "0.4").await.unwrap();
        let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;

        let t0 = std::time::Instant::now();
        run_one_cache_task(&st, task.id).await;
        let elapsed = t0.elapsed();

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(t.status, "failed", "超墙钟条目须判失败（失败隔离通道）");
        assert_eq!(
            t.done, 2,
            "条目 2 超墙钟 ⇒ done 停在 2；若为 3 说明墙钟没起作用（判据 1 FAIL）"
        );
        assert!(
            elapsed < std::time::Duration::from_secs(10),
            "慢流必须在墙钟内被掐断（实测 {elapsed:?}），而不是等它自己下完/等满空闲阈值"
        );
        // 条目 2 确实启动过（夹具前提），但没跑完（若跑完 done 会是 3）。
        assert_eq!(calls.lock().unwrap_or_else(|e| e.into_inner()).get(&2).copied(), Some(1));

        // 不弃单：失败条目**之后**的条目照常入库。
        let id3 = st
            .store
            .item_id_by_ref("tg", "424242:3")
            .await
            .unwrap()
            .expect("条目 3 必须被处理（不弃单）");
        assert!(st.store.get_media_item(id3).await.unwrap().unwrap().file_path.is_some());

        // 原因串：与「no bytes for 90s」逐字可区分（判据 4 的引擎侧）。
        let err = t.error.expect("failed 任务须带汇总");
        assert!(err.starts_with("1/3 item(s) failed:"), "{err}");
        assert!(err.contains("424242:2"), "{err}");
        assert!(!err.contains("424242:1") && !err.contains("424242:3"), "{err}");
        assert!(
            err.contains("download too slow"),
            "超墙钟原因必须是「too slow」语义: {err}"
        );
        assert!(
            !err.contains("no bytes for") && !err.contains("download stalled"),
            "「慢」不得被说成「死」——空闲看门狗的原因串不许出现在这里: {err}"
        );
    }

    /// BUG-271 判据 2（反向证伪）：**墙钟够不着时**，同一条慢流会正常下完 ⇒ 任务
    /// `done`。这就是判据 1 在「去掉墙钟分支」后的形态——若有人删掉超时分支，
    /// 判据 1 的测试会退化成本测试的结果（done=3）而 FAIL，证明它测的确实是墙钟。
    ///
    /// 同时反证另一件事：全程 0.72s ≪ 90s 空闲阈值 ⇒ **空闲看门狗从未触发**，
    /// 「慢」不由「死」的判定捕获——两档缺一不可。
    #[tokio::test]
    async fn falsification_without_a_reachable_wall_the_trickle_completes_normally() {
        let dir = scratch_dir("bug271_trickle_no_wall");
        let (st, _calls) = trickle_fixture_state(
            &dir,
            vec![2],
            std::time::Duration::from_millis(120),
            6,
            trickle_msgs(),
        )
        .await;
        // 不设小墙钟：默认 30min（1800s）远超慢流总耗时 0.72s ⇒ 墙钟判据够不着。
        let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;
        run_one_cache_task(&st, task.id).await;

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(
            t.status, "done",
            "无（可及的）墙钟时慢流必须正常完成——空闲档不治「慢」"
        );
        assert_eq!(t.done, 3, "三条全部下完");
        assert!(t.error.is_none(), "done 任务不得残留原因");
    }

    /// BUG-271 判据 3：阈值链 app_setting > config(env) > 默认，改设置**无需重编译**；
    /// 解析失败回退、钳位防 0 值变相关掉看门狗。
    #[tokio::test]
    async fn download_limits_resolve_through_the_setting_chain() {
        let dir = scratch_dir("bug271_limits_chain");
        let (st, _calls) = trickle_fixture_state(&dir, vec![], std::time::Duration::from_millis(1), 1, vec![])
            .await;

        // 默认档：config 默认 == 类型默认（墙钟 30min、空闲 90s）。
        let d = download_limits(&st).await;
        assert_eq!(d.wall, std::time::Duration::from_secs(30 * 60));
        assert_eq!(d.idle, std::time::Duration::from_secs(90));

        // app_setting 覆盖 config（墙钟允许小数——测试与精细调节用）。
        st.store.set_setting("download_item_max_secs", "12.5").await.unwrap();
        st.store.set_setting("download_idle_max_secs", "300").await.unwrap();
        let d = download_limits(&st).await;
        assert_eq!(d.wall, std::time::Duration::from_secs_f64(12.5));
        assert_eq!(d.idle, std::time::Duration::from_secs(300));

        // 解析失败回退 config（绝不 panic、绝不静默取 0）。
        st.store.set_setting("download_item_max_secs", "abc").await.unwrap();
        assert_eq!(
            download_limits(&st).await.wall,
            std::time::Duration::from_secs(30 * 60)
        );

        // 钳位：0/负值不得把看门狗变相关掉（空闲 <5s 即「治死」档失效）。
        st.store.set_setting("download_item_max_secs", "0").await.unwrap();
        st.store.set_setting("download_idle_max_secs", "1").await.unwrap();
        let d = download_limits(&st).await;
        assert!(d.wall.as_secs_f64() >= 0.1, "墙钟钳位下限 0.1s");
        assert!(d.idle.as_secs_f64() >= 5.0, "空闲钳位下限 5s");
    }

    /// BUG-276：**重启不清零** —— 条目级墙钟必须是「累计值」而不是「每次尝试重新计」。
    ///
    /// 生产形态的等比缩小：生产里「3.6h 重启 16 次 ⇒ 30min 死线永不到期」；
    /// 这里是「墙钟 2s，每次尝试在 400ms 处被掐断」。两条硬约束：
    ///
    /// 1. **单次尝试够不着墙钟**：慢流一次跑完只要 1200ms（< 2000ms）⇒
    ///    只要计时被重置，任何一次不被打断的尝试都能下完 —— 反向证伪的支点。
    /// 2. **累计必须跨重启增长**：四次被掐断的尝试累计 ≈ 1.8s ⇒
    ///    最后一次只剩约 200ms 额度，跑不完 1200ms ⇒ 判失败。
    ///
    /// 四次运行 = 首次尝试 + **3 次「重启」**；每次重启都 `Store::open` 同一个
    /// **文件库**并构造全新 `AppState`（新进程 ⇒ 新的 `Instant` 时基），
    /// 唯一跨重启存活的只有那个 db 文件。掐断前先等条目 2 的下载**真的起跑**
    /// （夹具在 `download` 入口计数），否则机器一忙，掐断会落在启动开销上 ——
    /// 测的就不再是「尝试」了。
    ///
    /// **反向证伪**：把 `cache_one_bytes` 的计时改回 `timeout(limits.wall, download)`
    /// （= 每次尝试拿满一整档）⇒ 每次尝试只烧 400ms 就被掐断、累计永不达标
    /// ⇒ 最后一次重新起一次完整下载、1200ms 后正常完成 ⇒ `status` 为 `done`、
    /// `done` 为 3 ⇒ 下面两条断言必 FAIL。
    #[tokio::test]
    async fn wall_clock_accumulates_across_restarts_instead_of_resetting() {
        let _guard = TIMING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = scratch_dir("bug276_wall_accum");
        // 库必须是**文件库**（跨「重启」共享状态），但落在 `%TEMP%`：D: 上
        // `Store::open` 实测 ~4s（该盘 fsync 慢），而本用例的墙钟判据是「跨重启
        // 累计」—— 启动开销本身就会把 2.0s 阈值烧过，随后三次重启根本跑不完
        // （2026-10-19 实测：boot1 打开库耗时 1.18s，条目在第二次重启前就已
        // 因累计超时被判失败）。夹具 DB 不是内容（媒体字节），不适用 C 盘禁用
        // 规则 —— 被禁的是下载根/库根这类**内容**落点，本用例的 `dir` 仍钉在
        // 非禁用盘上（见 `scratch_dir`）。
        let db_dir = std::env::temp_dir().join(format!("orig_routes_bug276_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&db_dir);
        std::fs::create_dir_all(&db_dir).unwrap();
        let db = db_dir.join("bug276.db").to_string_lossy().into_owned();
        let calls = Arc::new(std::sync::Mutex::new(HashMap::new()));
        // 墙钟 2s；慢流 240ms × 5 块 = 1200ms 跑完（**<** 墙钟 ⇒ 不被打断就一定下得完，
        // 这是反向证伪的支点）；每次尝试掐断在 400ms（≪ 1200ms ⇒ 单次够不着墙钟）。
        const SLICE: std::time::Duration = std::time::Duration::from_millis(400);
        const CHUNK: std::time::Duration = std::time::Duration::from_millis(240);
        const CHUNKS: usize = 5;

        /// 一次「进程启动」：全新 AppState（新 `Instant` 时基）+ 同一个文件库。
        async fn trickle_boot(
            dir: &std::path::Path,
            db: &str,
            calls: &Arc<std::sync::Mutex<HashMap<i64, usize>>>,
        ) -> Arc<AppState> {
            trickle_fixture_state_in(
                dir,
                db,
                vec![2],
                CHUNK,
                CHUNKS,
                trickle_msgs(),
                calls.clone(),
            )
            .await
            .0
        }

        // ① 入队 + 首次尝试：等条目 2 的下载**真的起跑**，再烧 `SLICE`，然后把整个
        //    future drop（= 进程被杀，传输中断）。
        let task_id = {
            let st = trickle_boot(&dir, &db, &calls).await;
            // 墙钟经 app_setting 注入（判据 4：阈值链 `app_setting > env > 默认` 不变）。
            st.store.set_setting("download_item_max_secs", "2.0").await.unwrap();
            let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;
            let fut = run_one_cache_task(&st, task.id);
            tokio::pin!(fut);
            // 先等起跑：机器忙时启动开销可能吃掉整个 SLICE，掐断就会落空。
            let started = loop {
                let seen = calls
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&2)
                    .copied()
                    .unwrap_or(0);
                if seen >= 1
                    || !st.store.is_cache_task_active(task.id).await.unwrap_or(false)
                {
                    break seen >= 1;
                }
                tokio::select! {
                    _ = &mut fut => break false,
                    _ = tokio::time::sleep(std::time::Duration::from_millis(5)) => {}
                }
            };
            assert!(started, "首次尝试必须真的发起过下载");
            tokio::time::sleep(SLICE).await;
            drop(fut);
            task.id
        };

        // ② 三次「重启」：每轮都掐断在 `SLICE` ⇒ 累计单调增长。
        //    每轮先等本次尝试起跑，再读累计：只要任务还在队里，累计就必须**比上一轮
        //    更大** —— 这是「重启没有把计时清零」的直接证据。
        let mut prev: i64 = 0;
        let mut restarts: usize = 0;
        for i in 0..3 {
            let attempt = i + 2;
            let st = trickle_boot(&dir, &db, &calls).await;
            let fut = run_one_cache_task(&st, task_id);
            tokio::pin!(fut);
            let started = loop {
                let seen = calls
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&2)
                    .copied()
                    .unwrap_or(0);
                if seen >= attempt
                    || !st.store.is_cache_task_active(task_id).await.unwrap_or(false)
                {
                    break seen >= attempt;
                }
                tokio::select! {
                    _ = &mut fut => break false,
                    _ = tokio::time::sleep(std::time::Duration::from_millis(5)) => {}
                }
            };
            restarts += 1;
            if started {
                tokio::time::sleep(SLICE).await;
            }
            drop(fut);
            if !started {
                // 累计已在上一轮达标 ⇒ 条目已判失败；终态随即回收累计（读回 0）
                // ⇒ 单调性无从比较，收尾即可。
                break;
            }
            // 只在任务仍在队里时比较：一旦离队，`finish_cache_task` 已回收累计。
            if st.store.is_cache_task_active(task_id).await.unwrap_or(false) {
                let burned = st.store.item_wall_elapsed_ms(task_id, 2).await.unwrap_or(0);
                assert!(
                    burned > prev,
                    "第 {} 次重启后累计墙钟必须比上一轮更大（上一轮 {prev}ms，本轮 {burned}ms）\
                     —— 若被清零就退回了 BUG-276 的缺陷原形",
                    i + 1
                );
                prev = burned;
            }
        }
        assert!(restarts >= 3, "本用例必须重启 ≥3 次（实测 {restarts}）");
        assert!(
            prev >= 300,
            "跨重启累计必须已显著增长（实测 {prev}ms）—— 若为 0 说明计时又落回进程内"
        );

        // ③ 最后一次「重启」后不再打断：跑到终态。
        //    累计 ≈ 1.8s ⇒ 只剩约 200ms 额度，跑不完 1200ms 的慢流 ⇒ 判失败。
        let st = trickle_boot(&dir, &db, &calls).await;
        let t0 = std::time::Instant::now();
        run_one_cache_task(&st, task_id).await;
        let elapsed = t0.elapsed();

        let t = st.store.get_cache_task(task_id).await.unwrap().unwrap();
        assert_eq!(
            t.status, "failed",
            "累计超墙钟的条目必须判失败（走 BUG-271 失败隔离通道）"
        );
        assert_eq!(
            t.done, 2,
            "条目 2 累计超墙钟 ⇒ done 停在 2；若为 3 说明墙钟被重启清零了（判据 1 FAIL）"
        );
        assert!(
            elapsed < std::time::Duration::from_secs(5),
            "最后一次运行只应烧掉剩余额度（实测 {elapsed:?}）"
        );
        // 原因串：与「no bytes for 90s」逐字可区分（BUG-271 判据 4 的引擎侧）。
        let err = t.error.expect("failed 任务须带汇总");
        assert!(err.starts_with("1/3 item(s) failed:"), "{err}");
        assert!(err.contains("424242:2"), "{err}");
        assert!(!err.contains("424242:1") && !err.contains("424242:3"), "{err}");
        assert!(err.contains("download too slow"), "{err}");
        assert!(
            !err.contains("no bytes for") && !err.contains("download stalled"),
            "「慢」不得被说成「死」: {err}"
        );
        // 不弃单：失败条目**之后**的条目照常入库。
        let id3 = st
            .store
            .item_id_by_ref("tg", "424242:3")
            .await
            .unwrap()
            .expect("条目 3 必须被处理（不弃单）");
        assert!(st.store.get_media_item(id3).await.unwrap().unwrap().file_path.is_some());
        // 夹具前提：条目 2 确实被反复重试过（每次「重启」都真的重新发起了下载）。
        let attempts = calls.lock().unwrap_or_else(|e| e.into_inner()).get(&2).copied().unwrap_or(0);
        assert!(
            attempts >= 2,
            "条目 2 必须被多次重试（实测 {attempts} 次）—— 否则本用例没有在测重启路径"
        );
    }

    /// BUG-181 判据 a：任务 1 在跑时入队任务 2，`/api/tg/cache/tasks` 必须同时给出
    /// running 的 `task` 与排队任务的 `queued` 覆盖摘要——入队即有反馈，不再无声消失。
    #[tokio::test]
    async fn queued_task_is_visible_in_tasks_endpoint() {
        let dir = scratch_dir("bug181_queued_visible");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("EP01"), None),
                fixture_msg(2, "video", "video/mp4", Some("EP02"), None),
                fixture_msg(3, "video", "video/mp4", Some("EP03"), None),
            ],
        )
        .await;
        let task_a = enqueue_fixture_task(&st, &[1, 2], None).await;
        let _task_b = enqueue_fixture_task(&st, &[3], None).await;
        // 任务 A 置 running（模拟 worker 在跑），快照刷新。
        let _ = st.store.mark_cache_task_running(task_a.id).await;
        st.refresh_cache_tasks().await;

        let resp = cache_tasks_payload(&st).await;
        let task = resp.get("task").cloned().expect("task field present");
        assert_eq!(
            task.get("id").and_then(|v| v.as_i64()),
            Some(task_a.id),
            "呈现的任务必须是 running 的任务 A"
        );
        let queued = resp
            .get("queued")
            .and_then(|v| v.as_array())
            .expect("queued array present");
        assert!(
            queued
                .iter()
                .any(|q| q.get("messageIds").and_then(|m| m.as_array())
                    .map(|m| m.contains(&json!(3)))
                    .unwrap_or(false)),
            "排队任务 B（msg 3）必须出现在 queued 覆盖摘要里，实际: {queued:?}"
        );
    }

    /// BUG-181 判据 b：running 任务的条目内字节进度注入 `itemBytes`/`itemBytesTotal`；
    /// 条目结束（end 解绑）后不再注入——旧字节不得错配给新状态。
    #[tokio::test]
    async fn item_byte_progress_is_injected_only_while_owned() {
        let dir = scratch_dir("bug181_progress");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(1, "video", "video/mp4", Some("EP01"), None)],
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1], None).await;
        let _ = st.store.mark_cache_task_running(task.id).await;
        st.refresh_cache_tasks().await;

        // 模拟 worker 下载中：绑定任务 + 字节 40/100。
        st.cache_dl_begin(task.id);
        st.cache_dl.set_total(100);
        st.cache_dl.add_bytes(40);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert_eq!(
            task_json.get("itemBytes").and_then(|v| v.as_u64()),
            Some(40),
            "条目内字节必须注入"
        );
        assert_eq!(
            task_json.get("itemBytesTotal").and_then(|v| v.as_u64()),
            Some(100),
            "条目内总量必须注入"
        );

        // 解绑后（条目结束）：不再注入。
        st.cache_dl_end();
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert!(
            task_json.get("itemBytes").is_none(),
            "解绑后不得再注入 itemBytes"
        );
    }

    /// BUG-221 判据 a：running 且字节已推进 ⇒ 注入**具体**的 `progressAt`（ms epoch）
    /// 与 `progressBytes`/`progressBytesTotal`。
    ///
    /// 「具体」是关键：`progressAt` 若退化成 0/缺失，前端就只剩 `updated_at`
    /// （只在消息边界写）可看 —— 大文件下载数分钟期间它不动，用户只能判定「卡死」。
    #[tokio::test]
    async fn progress_heartbeat_is_injected_while_bytes_advance() {
        let dir = scratch_dir("bug221_heartbeat");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(1, "video", "video/mp4", Some("EP01"), None)],
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1], None).await;
        let _ = st.store.mark_cache_task_running(task.id).await;
        st.refresh_cache_tasks().await;

        // 起步（未收字节）：**不得**注入 —— 没起步不等于卡住，此时报心跳是假信号。
        st.cache_dl_begin(task.id);
        st.cache_dl.set_total(200);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert!(
            task_json.get("progressAt").is_none(),
            "一个字节都还没推进时不得注入心跳（否则「未起步」会被当成「刚动过」）"
        );
        assert!(
            task_json.get("progressBytes").is_none(),
            "零字节时不得注入 progressBytes"
        );

        // 真正推进：注入具体毫秒值（不是 0，不是缺失）。
        st.cache_dl.add_bytes(80);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        let at = task_json
            .get("progressAt")
            .and_then(|v| v.as_u64())
            .expect("running 且有字节推进时必须注入 progressAt");
        assert!(
            at > 1_600_000_000_000,
            "progressAt 必须是具体的 ms epoch 值，实际: {at}"
        );
        assert_eq!(
            task_json.get("progressBytes").and_then(|v| v.as_u64()),
            Some(80),
            "已收字节必须如实下发"
        );
        assert_eq!(
            task_json.get("progressBytesTotal").and_then(|v| v.as_u64()),
            Some(200),
            "总量已知时必须下发，供前端算百分比"
        );

        // 再次推进：心跳必须跟着往前走（「恢复推进」在服务端是可观测的）。
        let before = at;
        std::thread::sleep(std::time::Duration::from_millis(5));
        st.cache_dl.add_bytes(40);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        let after = task_json
            .get("progressAt")
            .and_then(|v| v.as_u64())
            .expect("继续推进后仍须有心跳");
        assert!(
            after >= before,
            "心跳必须单调前移：before={before} after={after}"
        );
        assert_eq!(
            task_json.get("progressBytes").and_then(|v| v.as_u64()),
            Some(120),
            "字节必须累加下发"
        );

        // 解绑（条目结束/切走）：心跳不得再归属本任务。
        st.cache_dl_end();
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert!(
            task_json.get("progressAt").is_none(),
            "解绑后不得再注入 progressAt（旧心跳不得错配）"
        );
    }

    /// BUG-221 判据 b：总量未知（total == 0）时**仍要**下发已收字节，
    /// `progressBytesTotal` 显式为 `null` —— 「未知总量」不得退化成「无数据」。
    #[tokio::test]
    async fn progress_bytes_survive_unknown_total() {
        let dir = scratch_dir("bug221_unknown_total");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(1, "video", "video/mp4", Some("EP01"), None)],
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1], None).await;
        let _ = st.store.mark_cache_task_running(task.id).await;
        st.refresh_cache_tasks().await;

        st.cache_dl_begin(task.id);
        // 不 set_total：模拟「开流了但服务端还没拿到 Content-Length」。
        st.cache_dl.add_bytes(4096);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert_eq!(
            task_json.get("progressBytes").and_then(|v| v.as_u64()),
            Some(4096),
            "总量未知也必须如实下发已收字节"
        );
        assert!(
            task_json
                .get("progressBytesTotal")
                .map(|v| v.is_null())
                .unwrap_or(false),
            "总量未知时 progressBytesTotal 必须是显式的 null，实际: {:?}",
            task_json.get("progressBytesTotal")
        );
        assert!(
            task_json.get("itemBytes").is_none(),
            "总量未知时仍不注入 itemBytes（0/0 的分母没有意义）"
        );
    }

    /// BUG-221 判据 c：非 running 的任务**不**注入心跳。
    ///
    /// 排队任务挂着旧条目的字节是错配的常见形态：心跳一旦越界，前端会对一个
    /// 还没开工的任务报「已 N 秒无进展」。
    #[tokio::test]
    async fn progress_heartbeat_is_not_injected_for_queued_task() {
        let dir = scratch_dir("bug221_queued");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(1, "video", "video/mp4", Some("EP01"), None)],
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1], None).await;
        // 故意**不**置 running：任务仍是 queued。
        st.refresh_cache_tasks().await;
        assert_eq!(
            st.cache_tasks_snapshot().await.first().map(|t| t.status.clone()),
            Some("queued".to_string()),
            "前置：任务须处于 queued"
        );

        st.cache_dl_begin(task.id);
        st.cache_dl.set_total(100);
        st.cache_dl.add_bytes(50);
        let resp = cache_tasks_payload(&st).await;
        let task_json = resp.get("task").cloned().expect("task field present");
        assert!(
            task_json.get("progressAt").is_none(),
            "排队任务不得注入心跳"
        );
        assert!(
            task_json.get("progressBytes").is_none(),
            "排队任务不得注入字节进度"
        );
    }

    /// 分集结构快照：(episode_no, episode_no_end, 条目 ref, kind, has_bytes, 挂图 refs)。
    async fn episode_snapshot(
        st: &AppState,
        sid: i64,
    ) -> Vec<(i64, Option<i64>, String, String, bool, Vec<String>)> {
        let detail = st.store.get_series(sid).await.unwrap().unwrap();
        let mut out = Vec::new();
        for e in detail.episodes {
            let item = st.store.get_media_item(e.item_id).await.unwrap().unwrap();
            let mut image_refs = Vec::new();
            for im in &e.images {
                let it = st.store.get_media_item(im.item_id).await.unwrap().unwrap();
                image_refs.push(it.ref_key);
            }
            out.push((
                e.episode_no,
                e.episode_no_end,
                item.ref_key,
                e.kind.unwrap_or_default(),
                e.has_bytes,
                image_refs,
            ));
        }
        out
    }

    /// BUG-257 方向 3（裁定 2026-10-10）：**一条条目失败不得终止整个任务**。
    ///
    /// 旧行为：`Err` 分支立刻 `finish_cache_task("failed")` + `return` —— 9 条任务
    /// 第 2 条卡死 ⇒ 剩下 7 条**从未尝试**（实测 done=2/9 且整条 failed）。
    /// 判据：3 条任务、第 2 条失败 ⇒ 终态 `failed`、`done=2`、**条目 3 仍被处理**
    /// （在库、有字节），汇总 error 列出且只列出失败条目。
    #[tokio::test]
    async fn item_failure_is_isolated_and_remaining_items_still_process() {
        let dir = scratch_dir("bug257_isolate");
        let (st, _calls) = cache_fixture_state_counted(
            &dir,
            vec![2],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), None),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), None),
                fixture_msg(3, "video", "video/mp4", Some("某剧 EP03"), None),
            ],
            false,
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;
        run_one_cache_task(&st, task.id).await;

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(
            t.status, "failed",
            "有失败 ⇒ 任务 failed（部分失败 = failed 的既有状态语义，不新增状态值）"
        );
        assert_eq!(
            t.done, 2,
            "条目 1/3 必须处理完 —— 旧实现会在第 2 条处整体终止，done 停在 1"
        );

        // 核心判据：失败条目**之后**的条目不再被放弃。
        let id3 = st
            .store
            .item_id_by_ref("tg", "424242:3")
            .await
            .unwrap()
            .expect("条目 3 必须被处理（旧实现在条目 2 处 return，它从未被尝试）");
        let it3 = st.store.get_media_item(id3).await.unwrap().unwrap();
        assert!(it3.file_path.is_some(), "条目 3 必须有字节");

        // 汇总 error：列出且**只列出**失败条目（这就是「哪几条失败了」的答案）。
        let err = t.error.expect("failed 任务必须带汇总原因");
        assert!(
            err.starts_with("1/3 item(s) failed:"),
            "汇总前缀须是 N/M item(s) failed:（前端据此原样展示）: {err}"
        );
        assert!(err.contains("424242:2"), "汇总须列出失败条目: {err}");
        assert!(
            !err.contains("424242:1") && !err.contains("424242:3"),
            "汇总不得把成功条目也列进去: {err}"
        );
        assert!(
            err.contains("injected download failure"),
            "汇总须带短原因: {err}"
        );
    }

    /// BUG-257 方向 3 的**关键另一半**：重试幂等必须实测，不能凭「代码读起来像」。
    ///
    /// 对失败任务走真实 retry 路径（`retry_cache_task` 复位 → worker 重跑）：
    /// - 已成功条目（1/3）**不得再次下载**——`cached_path()`（DB 标志 且 文件存在）
    ///   直接跳过，download 计数不涨；
    /// - 只有失败条目（2）重新走下载；
    /// - `media_item` 不产生重复行（T0 登记按 ref 幂等）。
    #[tokio::test]
    async fn retry_reruns_only_the_failed_items_and_never_duplicates_rows() {
        let dir = scratch_dir("bug257_retry_idempotent");
        let (st, calls) = cache_fixture_state_counted(
            &dir,
            vec![2],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), None),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), None),
                fixture_msg(3, "video", "video/mp4", Some("某剧 EP03"), None),
            ],
            false,
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;
        run_one_cache_task(&st, task.id).await;

        // 基线：首轮下载计数 = 每条各一次；登记各一行。
        let refs: Vec<String> = (1..=3).map(|m| format!("{CACHE_FIXTURE_CHAT}:{m}")).collect();
        let ids_before = {
            let mut v = Vec::new();
            for r in &refs {
                v.push(
                    st.store
                        .item_id_by_ref("tg", r)
                        .await
                        .unwrap()
                        .unwrap_or_default(),
                );
            }
            v
        };
        assert_eq!(
            calls.lock().unwrap_or_else(|e| e.into_inner()).get(&1).copied(),
            Some(1),
            "前置：条目 1 首轮恰好下载一次"
        );

        // 真实 retry 路径的 store 步骤（与 retry_task_kernel 同一语句）：
        // status→queued、done→0、error→NULL。worker 随后重跑同一条任务。
        let retried = st
            .store
            .retry_cache_task(task.id)
            .await
            .unwrap()
            .expect("failed 任务必须可 retry");
        assert_eq!(retried.status, "queued");
        run_one_cache_task(&st, task.id).await;

        let g = calls.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(
            (g.get(&1).copied(), g.get(&3).copied()),
            (Some(1), Some(1)),
            "已成功条目在 retry 后**不得**重新下载 —— 这是「重试不重复下载」的硬判据"
        );
        assert_eq!(
            g.get(&2).copied(),
            Some(2),
            "只有失败条目重新走下载（恰好再试一次，不是 N 次）"
        );
        drop(g);

        for (r, before) in refs.iter().zip(&ids_before) {
            assert_eq!(
                count_rows(&st, r).await,
                1,
                "条目 {r} 在重试后仍只能有一行 —— 重复登记 = 重复卡片"
            );
            let now = st.store.item_id_by_ref("tg", r).await.unwrap().unwrap();
            assert_eq!(now, *before, "重试必须命中同一行（upsert 幂等），不得新建");
        }

        // 条目 2 仍失败（永久故障模型）⇒ 终态仍是 failed，但 done 仍是 2 且
        // 汇总只含条目 2 —— 重试没有把任务变得更糟。
        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(t.status, "failed");
        assert_eq!(t.done, 2);
        let err = t.error.unwrap_or_default();
        assert!(err.contains("424242:2") && !err.contains("424242:1"), "{err}");
    }

    /// 瞬时故障模型：重试后失败条目**恢复成功** ⇒ 任务到 `done`，且成功条目
    /// **依旧零重下**。这半边证明「重试」是真实的出路，而不是永远 failed 的死循环。
    #[tokio::test]
    async fn transient_failure_completes_on_retry_without_redownloading_successes() {
        let dir = scratch_dir("bug257_retry_transient");
        let (st, calls) = cache_fixture_state_counted(
            &dir,
            vec![2],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), None),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), None),
                fixture_msg(3, "video", "video/mp4", Some("某剧 EP03"), None),
            ],
            true, // 第 2 条只第一次失败：模拟「网络抖了一下」
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1, 2, 3], None).await;
        run_one_cache_task(&st, task.id).await;
        assert_eq!(
            st.store.get_cache_task(task.id).await.unwrap().unwrap().status,
            "failed",
            "前置：首轮因条目 2 失败"
        );

        st.store.retry_cache_task(task.id).await.unwrap().unwrap();
        run_one_cache_task(&st, task.id).await;

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(t.status, "done", "瞬时故障清除后，重试必须让任务走到 done");
        assert_eq!(t.done, 3, "三条全部就位");
        assert!(t.error.is_none(), "done 任务不得残留失败原因");

        let g = calls.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(
            (g.get(&1).copied(), g.get(&3).copied()),
            (Some(1), Some(1)),
            "恢复重试同样不得重下已成功条目"
        );
        assert_eq!(g.get(&2).copied(), Some(2), "只有条目 2 被重下");
    }

    /// P1 判据 a：字节获取失败 → 条目**已登记**（file_path=NULL、槽位仍在）、
    /// 任务 failed——登记不回滚（设计 §2 Tf / I1；重试只重做字节）。
    #[tokio::test]
    async fn cache_task_failure_keeps_registered_item_without_bytes() {
        let dir = scratch_dir("p1_fail");
        let st = cache_fixture_state(
            &dir,
            vec![2],
            vec![
                fixture_msg(1, "video", "video/mp4", Some("某剧 EP01"), None),
                fixture_msg(2, "video", "video/mp4", Some("某剧 EP02"), None),
            ],
        )
        .await;
        let task = enqueue_fixture_task(&st, &[1, 2], None).await;
        run_one_cache_task(&st, task.id).await;

        let t = st.store.get_cache_task(task.id).await.unwrap().unwrap();
        assert_eq!(t.status, "failed", "字节失败任务必须如实 failed");

        // 条目 1（成功）：字节已回填。
        let id1 = st
            .store
            .item_id_by_ref("tg", "424242:1")
            .await
            .unwrap()
            .expect("item 1 must be registered");
        let it1 = st.store.get_media_item(id1).await.unwrap().unwrap();
        assert_eq!(it1.kind, "video");
        assert!(it1.file_path.is_some(), "成功条目必须已回填 file_path");

        // 条目 2（失败）：T0 已登记、保留、缺字节。
        let id2 = st
            .store
            .item_id_by_ref("tg", "424242:2")
            .await
            .unwrap()
            .expect("failed item must stay registered (no rollback)");
        let it2 = st.store.get_media_item(id2).await.unwrap().unwrap();
        assert_eq!(it2.kind, "video");
        assert!(it2.file_path.is_none(), "失败条目不得回填 file_path");

        // 槽位在 T0 即建立（先于字节）：两条分集都在。
        let series = st.store.list_series().await.unwrap();
        assert_eq!(series.len(), 1, "同一任务的两条视频必须同剧");
        let detail = st.store.get_series(series[0].id).await.unwrap().unwrap();
        let eps: Vec<(i64, i64)> = detail.episodes.iter().map(|e| (e.episode_no, e.item_id)).collect();
        assert_eq!(eps, vec![(1, id1), (2, id2)], "T0 槽位失败不回滚");
    }

    /// P1 判据 b：混编组逐条登记后的最终库状态与旧实现**等价**（同 item/episode
    /// 结构）。对照组用旧实现语义直接驱动 store（消息 upsert + 带路径 upsert +
    /// 一次性 ranged append + 末尾统一挂图），逐结构比对。
    ///
    /// 夹具 [视频1, 照片2, 视频3, 照片4]（同 group）：照片2 是组首 → 归首个视频
    /// （EP01 那集）；照片4 归它之前最近的视频（EP02 那集）——BUG-168 语义。
    #[tokio::test]
    async fn mixed_group_incremental_registration_equals_legacy_batch() {
        let msgs = mixed_group_msgs();

        // ── 新实现：逐条登记（T0 → 字节 → 回填）──
        let dir_new = scratch_dir("p1_equiv_new");
        let st_new = cache_fixture_state(&dir_new, vec![], msgs.clone()).await;
        let t = enqueue_fixture_task(&st_new, &[1, 2, 3, 4], Some(CACHE_FIXTURE_GROUP)).await;
        run_one_cache_task(&st_new, t.id).await;

        // ── 旧实现（重构前 run_one_cache_task 尾段）逐字复刻，store 直驱 ──
        let dir_old = scratch_dir("p1_equiv_old");
        let st_old = cache_fixture_state(&dir_old, vec![], msgs.clone()).await;
        let sid_old = {
            let store = &st_old.store;
            let chat = CACHE_FIXTURE_CHAT;
            // 旧 cache_one / import_photo_item：先补消息行（caption 等元数据）。
            for m in &msgs {
                let _ = store
                    .upsert_message(
                        chat,
                        m.id,
                        m.caption.as_deref(),
                        m.mime_type.as_deref(),
                        m.size,
                        m.media_type.as_deref(),
                        m.date,
                        m.duration,
                        m.group_id,

                        m.file_name.as_deref(),
                    )
                    .await;
            }
            let mut ingested: Vec<(i64, i64)> = Vec::new();
            for m in &msgs {
                let ref_key = format!("{chat}:{}", m.id);
                let id = if m.media_type.as_deref() == Some("photo") {
                    store
                        .upsert_media_item(
                            "tg",
                            &ref_key,
                            &format!("TG 图片 #{}", m.id),
                            "photo",
                            None,
                            m.size,
                            None,
                            None,
                        )
                        .await
                        .unwrap()
                } else {
                    let path = dir_old.join(format!("fixture-{chat}-{}.mp4", m.id));
                    // 旧实现里路径来自真实下载落盘；对照组同样写出夹具文件，
                    // 让 has_bytes 的磁盘探测与新旧两侧同一真值。
                    // 字节内容与 `CacheFixtureClient::download` 逐字一致（BUG-596 P2）。
                    std::fs::write(&path, format!("fixture-{:05}", m.id))
                        .expect("fixture file must write");
                    let (title, desc) = crate::media::split_caption(m.caption.as_deref().unwrap_or(""));
                    store
                        .upsert_media_item(
                            "tg",
                            &ref_key,
                            &title.unwrap_or_default(),
                            "video",
                            Some(&path.to_string_lossy()),
                            m.size,
                            m.duration,
                            desc.as_deref(),
                        )
                        .await
                        .unwrap()
                };
                ingested.push((m.id, id));
            }
            // 旧尾段：kind 批量取回 → 混编判定 → media_pairs（非照片）→ ranged append。
            let ids: Vec<i64> = ingested.iter().map(|(_, id)| *id).collect();
            let kinds = store.item_kinds(&ids).await.unwrap();
            let photo_pairs: Vec<(i64, i64)> = ingested
                .iter()
                .filter(|(_, id)| kinds.get(id).map(|k| k == "photo").unwrap_or(false))
                .copied()
                .collect();
            let has_video = kinds.values().any(|k| k == "video");
            assert!(has_video && !photo_pairs.is_empty(), "夹具必须是混编组");
            let media_pairs: Vec<(i64, i64)> = ingested
                .iter()
                .filter(|(_, id)| kinds.get(id).map(|k| k != "photo").unwrap_or(true))
                .copied()
                .collect();
            // 旧标题链：first_caption → split_caption → normalized_series_name。
            let cap = store.first_caption(chat, &[1, 2, 3, 4]).await.unwrap().unwrap();
            let (t0, d0) = crate::media::split_caption(&cap);
            let title = normalized_series_name(&t0.unwrap());
            let sid = store
                .create_series(&title, d0.as_deref(), "series", None, Some("tg:group:424242:9001"))
                .await
                .unwrap();
            // 旧 ranged_items：caption 集号区间。
            let mut items = Vec::new();
            for (mid, iid) in &media_pairs {
                let range = store
                    .get_message(chat, *mid)
                    .await
                    .unwrap()
                    .unwrap()
                    .caption
                    .as_deref()
                    .and_then(crate::media::parse_episode_range)
                    // BUG-205：丢弃 caption 解析出的合集终点，单集优先（多集仅手动编辑）
                    .map(|(s, _e)| (s, s));
                items.push((*iid, range));
            }
            store.append_episodes_ranged(sid, 1, &items).await.unwrap();
            // 旧挂图：向前最近的非照片条目，组首归首个。
            for (mid, item) in &photo_pairs {
                let target_msg = media_pairs
                    .iter()
                    .map(|(m, _)| *m)
                    .filter(|m| *m < *mid)
                    .max()
                    .or_else(|| media_pairs.iter().map(|(m, _)| *m).min())
                    .unwrap();
                let target_item = media_pairs.iter().find(|(m, _)| *m == target_msg).unwrap().1;
                let eid = store.episode_id_of_item(sid, target_item).await.unwrap().unwrap();
                store.add_episode_image(eid, *item).await.unwrap();
            }
            sid
        };

        // ── 逐结构比对 ──
        let s_new = st_new.store.list_series().await.unwrap();
        let s_old = st_old.store.list_series().await.unwrap();
        assert_eq!(s_new.len(), 1, "新实现必须恰好一部剧");
        assert_eq!(s_old.len(), 1);
        assert_eq!(s_new[0].title, s_old[0].title, "剧集标题必须等价");
        assert_eq!(s_new[0].kind, s_old[0].kind);
        let d_new = st_new.store.get_series(s_new[0].id).await.unwrap().unwrap();
        let d_old = st_old.store.get_series(sid_old).await.unwrap().unwrap();
        assert_eq!(d_new.episodes.len(), d_old.episodes.len(), "分集数必须等价");
        for (en, eo) in d_new.episodes.iter().zip(d_old.episodes.iter()) {
            assert_eq!(en.episode_no, eo.episode_no, "集号必须等价");
            assert_eq!(en.episode_no_end, eo.episode_no_end, "合集终点必须等价");
            let rn = st_new.store.get_media_item(en.item_id).await.unwrap().unwrap();
            let ro = st_old.store.get_media_item(eo.item_id).await.unwrap().unwrap();
            assert_eq!(rn.ref_key, ro.ref_key, "同槽位必须是同一条 TG 消息");
            assert_eq!(rn.kind, ro.kind, "条目 kind 必须等价");
            assert_eq!(rn.file_path.is_some(), ro.file_path.is_some(), "字节态必须等价");
            assert_eq!(en.has_bytes, eo.has_bytes);
            // 挂图（浏览位）逐一比对。
            let inew = st_new.store.list_episode_images(en.id).await.unwrap();
            let iold = st_old.store.list_episode_images(eo.id).await.unwrap();
            let mut refs_new = Vec::new();
            for m in &inew {
                refs_new.push(st_new.store.get_media_item(m.item_id).await.unwrap().unwrap().ref_key);
            }
            let mut refs_old = Vec::new();
            for m in &iold {
                refs_old.push(st_old.store.get_media_item(m.item_id).await.unwrap().unwrap().ref_key);
            }
            assert_eq!(refs_new, refs_old, "集 {} 的挂图必须等价", en.episode_no);
        }
    }

    /// P1 判据 c：幂等重跑不产生重复条目/重复剧集/重复分集/重复挂图，
    /// 且库状态与首次运行完全一致（同 ref 复用、append 跳过、挂图 insert-or-ignore）。
    #[tokio::test]
    async fn cache_task_rerun_is_idempotent() {
        let msgs = mixed_group_msgs();
        let dir = scratch_dir("p1_rerun");
        let st = cache_fixture_state(&dir, vec![], msgs).await;
        let t1 = enqueue_fixture_task(&st, &[1, 2, 3, 4], Some(CACHE_FIXTURE_GROUP)).await;
        run_one_cache_task(&st, t1.id).await;

        let series = st.store.list_series().await.unwrap();
        assert_eq!(series.len(), 1);
        let sid = series[0].id;
        let first = episode_snapshot(&st, sid).await;

        // 重跑：同组再次入队（首个任务已终态 → 新任务行），文件已缓存走幂等跳过。
        let t2 = enqueue_fixture_task(&st, &[1, 2, 3, 4], Some(CACHE_FIXTURE_GROUP)).await;
        run_one_cache_task(&st, t2.id).await;
        let t2s = st.store.get_cache_task(t2.id).await.unwrap().unwrap();
        assert_eq!(t2s.status, "done", "重跑必须成功（幂等跳过）");

        let items = st
            .store
            .list_media_items(&ItemQuery::default())
            .await
            .unwrap();
        assert_eq!(items.len(), 4, "重跑不得新增条目");
        let series2 = st.store.list_series().await.unwrap();
        assert_eq!(series2.len(), 1, "重跑不得建第二部剧");
        assert_eq!(series2[0].id, sid);
        let second = episode_snapshot(&st, sid).await;
        assert_eq!(first, second, "重跑后的库状态必须与首次运行完全一致");
    }

    // ---- BUG-186：剧集合并路由层契约（多源批量 / 单源兼容）----

    /// 构造一个仅用于合并路由用例的 `AppState`（内存库）。
    async fn merge_fixture_state() -> Arc<AppState> {
        use crate::unavailable::UnavailableClient;
        Arc::new(AppState::new(
            Arc::new(UnavailableClient::new("test: merge route")),
            Config::default(),
            Availability::Unavailable("test".to_string()),
            false,
            Store::open(":memory:")
                .await
                .expect("in-memory store must open"),
        ))
    }

    /// 调用 `merge_media_series` 并解构为 `(状态码, JSON)`。
    ///
    /// `ApiError` 未实现 `Debug`，`Ok` 侧是 `impl IntoResponse`（同样无 `Debug`），
    /// 故不能用 `unwrap` / `expect_err`，这里手写解构。
    async fn merge_call(
        st: Arc<AppState>,
        target: i64,
        req: MergeSeriesReq,
    ) -> Result<(StatusCode, serde_json::Value), (StatusCode, String)> {
        match merge_media_series(State(st), Path(target), Json(req)).await {
            Ok(resp) => {
                let resp = resp.into_response();
                let status = resp.status();
                let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20)
                    .await
                    .expect("body must be readable");
                let v: serde_json::Value =
                    serde_json::from_slice(&bytes).expect("body must be JSON");
                Ok((status, v))
            }
            Err(e) => Err((e.status, e.message().to_string())),
        }
    }

    /// 既有单源形态 `{ "sourceId": N }` 必须继续可用（剧集内页入口在用），
    /// 且响应体形状不变（`added` / `skippedCount` / `skipped`）。
    #[tokio::test]
    async fn merge_route_legacy_source_id_still_works() {
        let st = merge_fixture_state().await;
        // BUG-805 / D2-B：全量注册表归宿主；这里只验本 handler 可挂载。
        let _: axum::Router = axum::Router::new()
            .route("/api/media/series/:id/merge", axum::routing::post(super::merge_media_series))
            .with_state(st.clone());

        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let src = st.store.create_series("S", None, "series", None, None).await.unwrap();
        let item = st
            .store
            .upsert_media_item("tg", "s:1", "s1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(src, item, 1, 1).await.unwrap();

        let (status, v) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: Some(src), source_ids: None },
        )
        .await
        .expect("单源形态必须继续可用");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["added"], 1, "应并入 1 集");
        assert_eq!(v["skippedCount"], 0, "响应体形状不变");
        assert!(v.get("skipped").is_some(), "`skipped` 键必须存在");
        assert!(st.store.get_series(src).await.unwrap().is_none(), "源应被删除");
    }

    /// 新增多源形态 `{ "sourceIds": [...] }`：3 个源一次事务并入目标。
    #[tokio::test]
    async fn merge_route_batch_merges_multiple_sources() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let mut sources = Vec::new();
        for si in 0..3 {
            let s = st
                .store
                .create_series(&format!("S{si}"), None, "series", None, None)
                .await
                .unwrap();
            let item = st
                .store
                .upsert_media_item("tg", &format!("s{si}:1"), "x", "video", None, None, None, None)
                .await
                .unwrap();
            // 集号**互不重叠**：本用例只验证「批量搬移 + 删源」，同集归并由
            // `merge_series_merges_same_slot_into_multi_source_bug407` 单独守
            // （BUG-407 起同槽会归并为多源，不再续编，两者是不同的断言面）。
            let _ = st.store.add_episode(s, item, 1, si as i64 + 1).await.unwrap();
            sources.push(s);
        }

        let (status, v) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: Some(sources.clone()) },
        )
        .await
        .expect("多源形态必须可用");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["added"], 3, "3 个源各 1 集 → 搬入 3 集");
        assert_eq!(v["skippedCount"], 0);
        assert_eq!(v["mergedSameEpisode"], 0, "集号不重叠 ⇒ 无同集归并");
        assert_eq!(v["sourcesAttached"], 0);

        for s in &sources {
            assert!(
                st.store.get_series(*s).await.unwrap().is_none(),
                "源 {s} 应被删除"
            );
        }
        let after = st.store.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 3, "目标应有三条分集");
    }

    /// 路由层回滚：`sourceIds` 里混一个不存在的 id → 404，且源与目标都保持原样。
    #[tokio::test]
    async fn merge_route_batch_rolls_back_on_missing_source() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let s1 = st.store.create_series("S1", None, "series", None, None).await.unwrap();
        let i1 = st
            .store
            .upsert_media_item("tg", "a:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(s1, i1, 1, 1).await.unwrap();

        let s1_before = st.store.get_series(s1).await.unwrap().unwrap().episodes.len();
        let target_before = st.store.get_series(target).await.unwrap().unwrap().episodes.len();
        assert_eq!(s1_before, 1);
        assert_eq!(target_before, 0);

        let (status, _msg) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: Some(vec![s1, 999_999]) },
        )
        .await
        .expect_err("含不存在的源必须 404");
        assert_eq!(status, StatusCode::NOT_FOUND);

        // 无副作用：源与目标分集数都保持原样。
        assert_eq!(
            st.store.get_series(s1).await.unwrap().unwrap().episodes.len(),
            s1_before,
            "源 S1 必须保持原样（整体回滚）"
        );
        assert_eq!(
            st.store.get_series(target).await.unwrap().unwrap().episodes.len(),
            target_before,
            "目标必须保持原样（整体回滚）"
        );
    }

    /// 自合并（源含目标）→ 400 且无副作用；既有单源自合并形态同样 400。
    #[tokio::test]
    async fn merge_route_rejects_self_merge() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let s1 = st.store.create_series("S1", None, "series", None, None).await.unwrap();

        // 多源形态含目标 → 400。
        let (status, _m) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: Some(vec![s1, target]) },
        )
        .await
        .expect_err("源含目标必须 400");
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // 既有单源形态：sourceId == 目标 → 400（逐字保留旧行为）。
        let (status2, _m2) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: Some(target), source_ids: None },
        )
        .await
        .expect_err("单源自合并必须 400");
        assert_eq!(status2, StatusCode::BAD_REQUEST);

        assert!(st.store.get_series(target).await.unwrap().is_some(), "目标必须仍在");
        assert!(st.store.get_series(s1).await.unwrap().is_some(), "源必须仍在");
    }

    /// 两者都不给 → 400；空数组 → 400。
    #[tokio::test]
    async fn merge_route_rejects_missing_or_empty_body() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();

        let (e1, _) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: None },
        )
        .await
        .expect_err("两者都不给必须 400");
        assert_eq!(e1, StatusCode::BAD_REQUEST);

        let (e2, _) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: Some(vec![]) },
        )
        .await
        .expect_err("空数组必须 400");
        assert_eq!(e2, StatusCode::BAD_REQUEST);
    }

    /// 两者都给 → 以 `sourceIds` 为准（不静默丢弃）。
    #[tokio::test]
    async fn merge_route_prefers_source_ids_when_both_given() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let a = st.store.create_series("A", None, "series", None, None).await.unwrap();
        let b = st.store.create_series("B", None, "series", None, None).await.unwrap();
        let ia = st
            .store
            .upsert_media_item("tg", "a:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let ib = st
            .store
            .upsert_media_item("tg", "b:1", "b", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(a, ia, 1, 1).await.unwrap();
        let _ = st.store.add_episode(b, ib, 1, 1).await.unwrap();

        // sourceId=A 与 sourceIds=[B] 同时给 → 只并 B，A 不受影响。
        let (status, v) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: Some(a), source_ids: Some(vec![b]) },
        )
        .await
        .expect("两者都给应成功");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["added"], 1, "只应并入 sourceIds 指定的 B");
        assert!(st.store.get_series(b).await.unwrap().is_none(), "B 应被删除");
        assert!(
            st.store.get_series(a).await.unwrap().is_some(),
            "A 必须未被合并（sourceId 被忽略）"
        );
    }

    /// `sourceIds` 去重：重复 id 只合并一次，不报错、不重复搬。
    #[tokio::test]
    async fn merge_route_dedupes_repeated_source_ids() {
        let st = merge_fixture_state().await;
        let target = st.store.create_series("T", None, "series", None, None).await.unwrap();
        let a = st.store.create_series("A", None, "series", None, None).await.unwrap();
        let ia = st
            .store
            .upsert_media_item("tg", "a:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(a, ia, 1, 1).await.unwrap();

        let (status, v) = merge_call(
            st.clone(),
            target,
            MergeSeriesReq { source_id: None, source_ids: Some(vec![a, a, a]) },
        )
        .await
        .expect("重复 id 应被去重而非报错");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(v["added"], 1, "去重后只搬 1 集");
        assert!(st.store.get_series(a).await.unwrap().is_none(), "源应被删除");
    }

    // ---- BUG-117：原图必须是真原图，且内容域不越界调传输域 ----

    use super::{media_item_raw, resolve_raw_locator, RawLocator};

    /// 原图 vs 缩略图的**可区分**字节：判据要能证明「给的是原图，不是缩略图」。
    const FULL_SIZE_BYTES: &[u8] = b"FULL-SIZE-ORIGINAL-JPEG-BYTES";
    const THUMB_BYTES: &[u8] = b"thumb";

    /// BUG-117 夹具：`media()`（原图）与 `thumb()`（缩略图）给**可区分**的字节，
    /// 并分别计数 —— 判据因此能证明「走的是原图通道，且绝不碰缩略图通道」。
    struct PhotoSourceClient {
        full_size: Vec<u8>,
        /// `media()` 返回 Err 时的模拟失败（用于「取不到原图必须如实报错」）。
        media_fails: bool,
        media_calls: Arc<std::sync::Mutex<Vec<(i64, i64)>>>,
        thumb_calls: Arc<std::sync::Mutex<Vec<(i64, i64)>>>,
    }

    #[async_trait::async_trait]
    impl Client for PhotoSourceClient {
        async fn start(&self, _phone: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::CodeRequired)
        }
        async fn submit_code(&self, _p: &str, _c: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::Authorized)
        }
        async fn submit_password(&self, _p: &str, _w: &str) -> Result<LoginPhase, ClientError> {
            Err(ClientError::Other("no 2FA in BUG-117 fixture".into()))
        }
        async fn view(&self) -> SessionView {
            SessionView {
                phase: LoginPhase::Authorized,
                phone: None,
                user_id: None,
            }
        }
        async fn dialogs(&self) -> Result<Vec<Channel>, ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<Folder>, ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _chat_id: i64,
            _limit: u32,
            _before_id: Option<i64>,
        ) -> Result<Vec<TgMedia>, ClientError> {
            Ok(Vec::new())
        }
        /// 缩略图通道：**只**用于列表海报。原图路径一旦碰它，判据即失败。
        async fn thumb(
            &self,
            chat_id: i64,
            message_id: i64,
        ) -> Result<Option<Thumbnail>, ClientError> {
            self.thumb_calls
                .lock()
                .unwrap()
                .push((chat_id, message_id));
            Ok(Some(Thumbnail {
                content_type: "image/jpeg".to_string(),
                bytes: THUMB_BYTES.to_vec(),
            }))
        }
        /// 原图通道：整段字节（夹具不实现区间，Range 判据另行用纯函数覆盖）。
        async fn media(
            &self,
            chat_id: i64,
            message_id: i64,
            _range: Option<MediaRange>,
        ) -> Result<MediaStream, ClientError> {
            self.media_calls.lock().unwrap().push((chat_id, message_id));
            if self.media_fails {
                return Err(ClientError::MediaNotFound);
            }
            let n = self.full_size.len() as u64;
            // 先把字节移出`self`：`MediaStream.body`要求`'static`流，
            // 不能让async块借用`&self`。
            let bytes = self.full_size.clone();
            Ok(MediaStream {
                content_type: "image/jpeg".to_string(),
                total_size: Some(n),
                start: 0,
                end: n.saturating_sub(1),
                body: Box::pin(futures::stream::once(async move { Ok(bytes) })),
            })
        }
        async fn download(
            &self,
            _chat_id: i64,
            _message_id: i64,
            _dir: &str,
            _progress: Option<&crate::login::DownloadProgress>,
        ) -> Result<DownloadOutcome, ClientError> {
            Err(ClientError::Other("BUG-117 fixture: unused".into()))
        }
        async fn message_meta(
            &self,
            _chat_id: i64,
            _message_id: i64,
        ) -> Result<Option<TgMedia>, ClientError> {
            Ok(None)
        }
    }

    /// BUG-117 夹具状态：内存库 + 上述客户端；返回状态与两侧调用计数。
    #[allow(clippy::type_complexity)]
    async fn photo_source_state(
        media_fails: bool,
    ) -> (Arc<AppState>, Arc<std::sync::Mutex<Vec<(i64, i64)>>>, Arc<std::sync::Mutex<Vec<(i64, i64)>>>) {
        let media_calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let thumb_calls = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut cfg = Config::default();
        let dir = scratch_dir("bug117_photo_source");
        cfg.download_dir = dir.clone();
        let st = Arc::new(AppState::new(
            Arc::new(PhotoSourceClient {
                full_size: FULL_SIZE_BYTES.to_vec(),
                media_fails,
                media_calls: media_calls.clone(),
                thumb_calls: thumb_calls.clone(),
            }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, &dir).await;
        (st, media_calls, thumb_calls)
    }

    /// 调用 `media_item_raw` 并把响应体收成字节（`Ok` 侧 `Response` 无 `Debug`，
    /// 故手写解构，同 `merge_call` / `recache_missing_call`）。
    async fn raw_call(
        st: Arc<AppState>,
        id: i64,
        headers: HeaderMap,
    ) -> Result<(StatusCode, axum::body::Bytes), (StatusCode, String)> {
        match media_item_raw(State(st), Path(id), headers).await {
            Ok(resp) => {
                let status = resp.status();
                let bytes = axum::body::to_bytes(resp.into_body(), 16 * 1024 * 1024)
                    .await
                    .expect("body must be readable");
                Ok((status, bytes))
            }
            Err(e) => Err((e.status, e.message().to_string())),
        }
    }

    /// **BUG-117 主判据**：未落盘的 TG 图片，`/raw` 必须返回**原图**字节，
    /// 且**绝不**返回缩略图字节。
    ///
    /// 这条直接钉住缺陷本体：修复前该分支调 `client.thumb()`，拿到的是
    /// `THUMB_BYTES`；修复后走 `client.media()`，必须是 `FULL_SIZE_BYTES`。
    #[tokio::test]
    async fn media_item_raw_returns_full_size_not_thumbnail_bug117() {
        let (st, media_calls, thumb_calls) = photo_source_state(false).await;
        let id = st
            .store
            .upsert_media_item(
                "tg",
                "424242:71",
                "photo",
                "photo",
                None, // file_path 为空 = 图片不落盘（BUG-115/121 拍板的常态）
                None,
                None,
                None,
            )
            .await
            .unwrap();

        let (status, body) = raw_call(st.clone(), id, HeaderMap::new())
            .await
            .expect("未落盘图片必须仍能取到原图，而不是 404");

        assert_eq!(status, StatusCode::OK, "回源原图应 200");
        assert_eq!(
            body.as_ref(),
            FULL_SIZE_BYTES,
            "BUG-117：`/raw` 必须给**原图**字节，绝不能是缩略图字节"
        );
        assert_ne!(
            body.as_ref(),
            THUMB_BYTES,
            "BUG-117：缩略图不得顶替原图（「查看原图」这条路必须真的存在）"
        );
        // 分层判据：走的是原图通道，且缩略图通道一次都没被碰。
        assert_eq!(
            *media_calls.lock().unwrap(),
            vec![(424242, 71)],
            "必须向传输域取原图，且坐标取自 ref_key"
        );
        assert!(
            thumb_calls.lock().unwrap().is_empty(),
            "BUG-117：原图路径不得再调用缩略图通道"
        );
    }

    /// 反向判据：原图取不到时**如实报错**，不静默给缩略图充数（缺陷修复方向 3）。
    #[tokio::test]
    async fn media_item_raw_reports_error_instead_of_thumbnail_bug117() {
        let (st, _media_calls, thumb_calls) = photo_source_state(true).await;
        let id = st
            .store
            .upsert_media_item("tg", "424242:72", "photo", "photo", None, None, None, None)
            .await
            .unwrap();

        let (status, msg) = raw_call(st.clone(), id, HeaderMap::new())
            .await
            .expect_err("原图取不到必须报错，而不是退给缩略图");
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(
            msg.contains("no local bytes"),
            "错误须如实说明「本地无字节且原图不可得」，实际：{msg}"
        );
        assert!(
            thumb_calls.lock().unwrap().is_empty(),
            "失败路径同样不得回退到缩略图"
        );
    }

    /// 已落盘条目仍走本地投递，**不回源**（回归护栏：修 BUG-117 不能把
    /// 「有本地字节」也改成在线取）。
    #[tokio::test]
    async fn media_item_raw_prefers_local_bytes_over_network_bug117() {
        let (st, media_calls, thumb_calls) = photo_source_state(false).await;
        // 已落盘条目必须落在**下载路径之内**（BUG-323：下载路径是所有权限的限制
        // 路径）—— 界外路径如今一律 403，夹具若另起一个临时目录就会撞上闸门。
        let dir = st.config.download_dir.clone();
        let f = dir.join("photo.jpg");
        std::fs::write(&f, b"LOCAL-FILE-BYTES").expect("seed local file");
        let id = st
            .store
            .upsert_media_item(
                "tg",
                "424242:73",
                "photo",
                "photo",
                Some(&f.to_string_lossy()),
                None,
                None,
                None,
            )
            .await
            .unwrap();

        let (status, body) = raw_call(st.clone(), id, HeaderMap::new())
            .await
            .expect("已落盘条目必须可读");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body.as_ref(), b"LOCAL-FILE-BYTES", "有本地字节就必须读本地");
        assert!(
            media_calls.lock().unwrap().is_empty() && thumb_calls.lock().unwrap().is_empty(),
            "已落盘时不得回源（原图与缩略图都不该被调用）"
        );
    }

    /// 定位判据（纯函数层，模块边界的直接钉子）：内容域只回答「字节在哪」。
    ///
    /// `resolve_raw_locator` 必须是**纯**的：它只读库行，不碰传输域 —— 这正是
    /// 「内容域不越界调传输域」在代码层的落点。
    #[test]
    fn resolve_raw_locator_localizes_bytes_without_transport_bug117() {
        let mut item = crate::media::MediaItem {
            id: 1,
            source: "tg".to_string(),
            ref_key: "424242:71".to_string(),
            title: "t".to_string(),
            source_title: None,
            description: None,
            kind: "photo".to_string(),
            file_path: Some("photos/a.jpg".to_string()),
            absolute_path: None,
            poster: None,
            size: None,
            duration: None,
            width: None,
            height: None,
            added_at: 0,
            tags: Vec::new(),
            series_id: None,
            series_title: None,
            series_season: None,
            series_episode_no: None,
            series_episode_no_end: None,
            series_episode_count: None,
            content_hash: None,
            // ②c / BUG-845：夹具显式带三列，与 `media_item_from_row` 同口径。
            content_type: "main".into(),
            cache_status: "cached".into(),
            has_watermark: false,
            watermark_verdict: crate::media::WATERMARK_VERDICT_UNKNOWN,
            // BUG-1043：夹具显式带投递形态三列。
            delivery_state: crate::media::derive_delivery_status(true, false).0.into(),
            transcode_state: crate::media::derive_delivery_status(true, false).1.into(),
            needs_transcode: crate::media::derive_delivery_status(true, false).2,
            bytes_presence: crate::cache::BytesPresence::Present,
            packed_ohc_ids: Vec::new(), // BUG-1208：夹具与出口同口径
        };
        // 有本地字节 → 本地。
        assert_eq!(
            resolve_raw_locator(&item),
            RawLocator::LocalPath("photos/a.jpg".to_string())
        );
        // 空白 file_path 视为无字节（不得被当成有效路径去开文件）。
        item.file_path = Some("   ".to_string());
        assert_eq!(
            resolve_raw_locator(&item),
            RawLocator::TelegramPhoto {
                chat_id: 424242,
                message_id: 71
            }
        );
        // TG 图片无字节 → 回源原图坐标。
        item.file_path = None;
        assert_eq!(
            resolve_raw_locator(&item),
            RawLocator::TelegramPhoto {
                chat_id: 424242,
                message_id: 71
            }
        );
        // 非图片不提供回源：视频的在线流有自己的端点，这里只如实报缺。
        item.kind = "video".to_string();
        assert_eq!(resolve_raw_locator(&item), RawLocator::Unavailable);
        item.kind = "photo".to_string();
        // 非 TG 来源不回源（本地库条目没有传输域坐标）。
        item.source = "local".to_string();
        assert_eq!(resolve_raw_locator(&item), RawLocator::Unavailable);
        item.source = "tg".to_string();
        // 脏 ref（如 BUG-261 判据 4 的 "not-a-ref"）不得被当成坐标。
        item.ref_key = "not-a-ref".to_string();
        assert_eq!(resolve_raw_locator(&item), RawLocator::Unavailable);
    }

    // ---- BUG-261：剧集级「补缺」端点（POST /api/media/series/:id/recache-missing）----

    use super::{compute_series_gaps, compute_series_missing, parse_tg_ref_coords};

    /// 纯解析：`"chat:msg"` → 坐标；脏形态一律 None（路由侧据此进 skipped）。
    #[test]
    fn parse_tg_ref_coords_accepts_only_numeric_pairs() {
        assert_eq!(parse_tg_ref_coords("424242:71"), Some((424242, 71)));
        assert_eq!(parse_tg_ref_coords("-1001:55"), Some((-1001, 55)));
        assert_eq!(parse_tg_ref_coords(" -1002 : 77 "), Some((-1002, 77)));
        assert_eq!(parse_tg_ref_coords("not-a-ref"), None, "无冒号");
        assert_eq!(parse_tg_ref_coords("abc:1"), None, "chat 非数字");
        assert_eq!(parse_tg_ref_coords("100:"), None, "msg 非数字");
        assert_eq!(parse_tg_ref_coords(""), None, "空 ref");
    }

    /// 构造一个「已授权」的补缺路由夹具（`ensure_authorized` 要求 Available+Authorized）。
    async fn recache_missing_fixture_state() -> Arc<AppState> {
        let mut cfg = Config::default();
        cfg.download_dir = scratch_dir("bug261_recache_missing");
        Arc::new(AppState::new(
            Arc::new(CacheFixtureClient {
                chat_id: CACHE_FIXTURE_CHAT,
                msgs: HashMap::new(),
                fail_downloads: Vec::new(),
                fail_first_attempt_only: false,
                download_calls: Arc::new(std::sync::Mutex::new(HashMap::new())),
            }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:")
                .await
                .expect("in-memory store must open"),
        ))
    }

    /// 判据主体（BUG-903 R1 改判缺口计算）：2 集缺字节、tg ref 同 chat ⇒ 缺口 **1 组**
    /// （一个任务该含 2 条消息）。入队与下载已转发 orig-tg（daemon 无 MTProto），
    /// 本 crate 只保证「算出的缺口 = 应入队的内容」，batch 即入队契约。
    #[tokio::test]
    async fn recache_missing_groups_missing_episodes_by_chat_bug261() {
        let st = recache_missing_fixture_state().await;
        let sid = st
            .store
            .create_series("补缺夹具", None, "series", None, None)
            .await
            .unwrap();
        let i1 = st
            .store
            .upsert_media_item("tg", "424242:71", "ep1", "video", None, None, None, None)
            .await
            .unwrap();
        let i2 = st
            .store
            .upsert_media_item("tg", "424242:72", "ep2", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(sid, i1, 1, 1).await.unwrap();
        let _ = st.store.add_episode(sid, i2, 1, 2).await.unwrap();

        let (batches, skipped) = compute_series_missing(&st.store, sid)
            .await
            .expect("store must not fail")
            .expect("series must exist");
        assert_eq!(batches.len(), 1, "同 chat 聚成 1 组");
        assert_eq!(batches[0].chat_id, 424242);
        assert_eq!(batches[0].message_ids, vec![71, 72], "组内消息按序齐全");
        assert!(skipped.is_empty(), "没有该跳过的集");
    }

    /// 404 语义（BUG-903 R1）：剧集不存在时两个缺口计算都返回 `None`，
    /// 宿主（daemon proxy）据此回 404，而不是空批假成功。
    #[tokio::test]
    async fn compute_gaps_return_none_for_absent_series() {
        let st = recache_missing_fixture_state().await;
        assert!(compute_series_missing(&st.store, 999_999).await.unwrap().is_none());
        assert!(compute_series_gaps(&st.store, 999_999).await.unwrap().is_none());
    }

    /// D22-A②（BUG-296）：**按组清单真缺口** —— 收「连条目都没有 / 已登记未编入」
    /// 的序号（`missing` + `registered_unslotted`），**排除挂图**。
    ///
    /// 反向证伪：把 `image_msgs` 过滤去掉 ⇒ 图（74）被当缺口，batch 从 [72,73] 变
    /// [72,73,74] ⇒ FAIL。这正是 BUG-296 §复报补充的红线：不先减挂图会把
    /// 「1 视频 + 9 图」错报成丢 9 集。
    #[tokio::test]
    async fn recache_gap_enqueues_unslotted_but_not_images_bug296() {
        let st = recache_missing_fixture_state().await;
        assert!(st.claim_cache_worker(), "门禁初始必须空闲");
        let chat = 424242i64;
        let key = format!("tg:named:{chat}:某剧");
        // 序号全集 = 71,72,73,74（由**同组键**任务的 items 给出；D22-A①）。
        st.store
            .conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, created_at, updated_at)
                 VALUES (?1, NULL, ?2, ?3, 4, 4, 'done', 0, 0)",
                libsql::params![chat, key.clone(), serde_json::to_string(&[71, 72, 73, 74]).unwrap()],
            )
            .await
            .unwrap();
        let sid = st
            .store
            .create_series("某剧", None, "series", None, Some(&key))
            .await
            .unwrap();
        // 71 已编入（有槽位）。
        let i1 = st
            .store
            .upsert_media_item("tg", &format!("{chat}:71"), "ep1", "video", None, None, None, None)
            .await
            .unwrap();
        st.store.add_episode(sid, i1, 1, 1).await.unwrap();
        // 72 已登记未编入（视频）—— 应入队。
        st.store
            .upsert_media_item("tg", &format!("{chat}:72"), "ep2", "video", None, None, None, None)
            .await
            .unwrap();
        // 73 无条目 —— 应入队。
        // 74 是**挂图**（有 item 行 + media_episode_image 行、无槽位）—— 不得入队。
        let img = st
            .store
            .upsert_media_item("tg", &format!("{chat}:74"), "p", "photo", None, None, None, None)
            .await
            .unwrap();
        let ep_id = st
            .store
            .get_series(sid)
            .await
            .unwrap()
            .unwrap()
            .episodes[0]
            .id;
        st.store
            .conn
            .execute(
                "INSERT INTO media_episode_image (episode_id, item_id, sort_no, created_at) \
                 VALUES (?1, ?2, 0, 0)",
                libsql::params![ep_id, img],
            )
            .await
            .unwrap();

        let batches = compute_series_gaps(&st.store, sid)
            .await
            .expect("store must not fail")
            .expect("series must exist");
        assert_eq!(batches.len(), 1, "同 chat 聚成 1 组");
        assert_eq!(
            batches[0].message_ids,
            vec![72, 73],
            "缺口 = 72（已登记未编入）+ 73（无条目），挂图 74 不算"
        );
    }

    /// 判据 4 的服务端半边：route 缺失（local 主源 / 脏 ref）的缺失集**必须**进
    /// skipped 并带原因，不得静默；此时不产生任何任务。
    #[tokio::test]
    async fn recache_missing_reports_skipped_without_route_bug261() {
        let st = recache_missing_fixture_state().await;
        assert!(st.claim_cache_worker());
        let sid = st
            .store
            .create_series("无路夹具", None, "series", None, None)
            .await
            .unwrap();
        let local = st
            .store
            .upsert_media_item("local", "C:/local/v.mp4", "ep1", "video", None, None, None, None)
            .await
            .unwrap();
        let dirty = st
            .store
            .upsert_media_item("tg", "not-a-ref", "ep2", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = st.store.add_episode(sid, local, 1, 1).await.unwrap();
        let _ = st.store.add_episode(sid, dirty, 1, 2).await.unwrap();

        let (batches, skipped) = compute_series_missing(&st.store, sid)
            .await
            .expect("store must not fail")
            .expect("series must exist");
        assert!(batches.is_empty(), "无任何可缓存坐标 ⇒ 0 组");
        assert_eq!(skipped.len(), 2, "两条缺失集都要如实报缺");
        let ids: Vec<i64> = skipped
            .iter()
            .map(|x| x["itemId"].as_i64().expect("itemId"))
            .collect();
        assert!(ids.contains(&local) && ids.contains(&dirty), "ids={ids:?}");
        for s in &skipped {
            assert_eq!(
                s["reason"].as_str(),
                Some(super::NO_RECACHEABLE_REF_REASON),
                "每条 skipped 都必须带原因（不得静默）"
            );
        }
    }

    /// 全部有字节 ⇒ 0 入队 0 跳过（补缺是「补缺」，不重复搬运已有字节）。
    #[tokio::test]
    async fn recache_missing_is_noop_when_all_episodes_have_bytes_bug261() {
        let st = recache_missing_fixture_state().await;
        assert!(st.claim_cache_worker());
        let dir = scratch_dir("bug261_recache_missing_bytes");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("ep1.mp4");
        std::fs::write(&file, b"real bytes").unwrap();
        let sid = st
            .store
            .create_series("齐装夹具", None, "series", None, None)
            .await
            .unwrap();
        let item = st
            .store
            .upsert_media_item(
                "tg",
                "424242:81",
                "ep1",
                "video",
                Some(&file.to_string_lossy()),
                None,
                None,
                None,
            )
            .await
            .unwrap();
        let _ = st.store.add_episode(sid, item, 1, 1).await.unwrap();

        let (batches, skipped) = compute_series_missing(&st.store, sid)
            .await
            .expect("store must not fail")
            .expect("series must exist");
        assert!(batches.is_empty(), "全有字节 ⇒ 0 组");
        assert!(skipped.is_empty());
    }

    /// 不存在的剧集 → 缺口计算返回 `None`（宿主 proxy 据此回 404，
    /// 与 `GET /api/media/series/:id` 同一语义；BUG-903 R1）。
    #[tokio::test]
    async fn recache_missing_404_for_unknown_series_bug261() {
        let st = recache_missing_fixture_state().await;
        let r = compute_series_missing(&st.store, 987_654_321)
            .await
            .expect("store must not fail");
        assert!(r.is_none(), "unknown series must be None, got {r:?}");
    }

    // ---- BUG-248：入队即登记条目（「先入信息、再入字节」） ----

    use super::{
        cache_task_title, cache_task_titles, enqueue_cache_task, ensure_message_rows,
        register_enqueued_items, register_media_item_t0, strengthen_registered_item,
        EnqueueCacheReq,
    };

    /// 元数据**迟到**的客户端：`message_meta` 先睡 `delay_ms` 再给真值。
    ///
    /// 它复刻的是运行时实测到的病态（BUG-248 A/B 首轮）：MTProto 与下载争用时，
    /// 同一条消息的元数据要 **27s** 后才落 `media_message` 行。任何「等元数据齐了再登记」
    /// 的实现都会在这段窗口里让媒体库空着 —— 也就是用户投诉的原样。
    struct SlowMetaClient {
        meta: std::collections::HashMap<i64, TgMedia>,
        delay_ms: u64,
    }

    #[async_trait::async_trait]
    impl Client for SlowMetaClient {
        async fn start(&self, _phone: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::CodeRequired)
        }
        async fn submit_code(&self, _p: &str, _c: &str) -> Result<LoginPhase, ClientError> {
            Ok(LoginPhase::Authorized)
        }
        async fn submit_password(&self, _p: &str, _w: &str) -> Result<LoginPhase, ClientError> {
            Err(ClientError::Other("no 2FA in BUG-248 fixture".into()))
        }
        async fn view(&self) -> SessionView {
            SessionView { phase: LoginPhase::Authorized, phone: None, user_id: None }
        }
        async fn dialogs(&self) -> Result<Vec<Channel>, ClientError> {
            Ok(Vec::new())
        }
        async fn folders(&self) -> Result<Vec<Folder>, ClientError> {
            Ok(Vec::new())
        }
        async fn messages(
            &self,
            _chat_id: i64,
            _limit: u32,
            _before_id: Option<i64>,
        ) -> Result<Vec<TgMedia>, ClientError> {
            Ok(Vec::new())
        }
        async fn thumb(
            &self,
            _chat_id: i64,
            _message_id: i64,
        ) -> Result<Option<Thumbnail>, ClientError> {
            Ok(None)
        }
        async fn media(
            &self,
            _chat_id: i64,
            _message_id: i64,
            _range: Option<MediaRange>,
        ) -> Result<MediaStream, ClientError> {
            Err(ClientError::MediaNotFound)
        }
        async fn download(
            &self,
            _chat_id: i64,
            _message_id: i64,
            _dir: &str,
            _progress: Option<&crate::login::DownloadProgress>,
        ) -> Result<DownloadOutcome, ClientError> {
            Err(ClientError::Other("BUG-248 fixture: no bytes".into()))
        }
        async fn message_meta(
            &self,
            _chat_id: i64,
            message_id: i64,
        ) -> Result<Option<TgMedia>, ClientError> {
            tokio::time::sleep(std::time::Duration::from_millis(self.delay_ms)).await;
            Ok(self.meta.get(&message_id).cloned())
        }
    }

    /// BUG-1146 根因判据（逻辑正确性，非事后补丁）：**入队响应返回的瞬间，条目必须已在库**。
    ///
    /// 这里用 SlowMetaClient 让元数据迟到 1200ms：元数据（ensure_message_rows）走后台，
    /// 唯有时同步的 T0 登记能让 `item_id_by_ref` 在 `enqueue_call` 返回后立即命中。
    /// 不做任何 sleep / 轮询 —— 一旦把 T0 登记退回 `tokio::spawn` 后台，本断言立即 FAIL
    /// （这就是反向证伪：旧实现必然红）。
    #[tokio::test]
    async fn enqueue_response_guarantees_item_fact_before_return_bug1146() {
        let dir = scratch_dir("bug1146_sync_t0");
        let mut by_id = std::collections::HashMap::new();
        by_id.insert(
            77,
            fixture_msg(77, "video", "video/mp4", Some("同步登记的一集\n说明"), None),
        );
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        let st = Arc::new(AppState::new(
            Arc::new(SlowMetaClient { meta: by_id, delay_ms: 1200 }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, &dir).await;
        assert!(st.claim_cache_worker(), "门禁初始必须空闲");

        let (status, _task) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![77],
                group_id: None,
                dir: None,
                title_hint: Some("同步登记标题".to_string()),
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                landing_rows: Vec::new(),
                photo_targets: None,
                explicit_numbering: false,
                watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect("入队成功");
        assert_eq!(status, StatusCode::OK);

        // 关键断言：响应已返回、零等待，条目必须可查。后台元数据还没到（延迟 1200ms）。
        let ref_key = format!("{CACHE_FIXTURE_CHAT}:77");
        let id = st
            .store
            .item_id_by_ref("tg", &ref_key)
            .await
            .expect("查询不得报错")
            .expect("BUG-1146: 入队响应返回时条目必须已在库，不得等后台协程");
        let item = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(item.file_path, None, "T0 登记时字节未落 ⇒ file_path=NULL");
        assert_eq!(item.title, "同步登记标题", "筛选词作为 T0 标题最高真源（不等元数据）");
    }

    /// BUG-248 判据（运行时病态的回归）：**元数据迟到也不许拖住登记**。
    ///
    /// 登记必须在入队那一刻就发生（条目先到），标题/kind 等元数据到位后被**补强**，
    /// 而且这条路径不依赖 worker —— 队列可能要排几十分钟。
    #[tokio::test]
    async fn enqueue_registers_the_item_even_when_metadata_arrives_late() {
        let dir = scratch_dir("bug248_late_metadata");
        let mut by_id = std::collections::HashMap::new();
        by_id.insert(
            41,
            fixture_msg(41, "video", "video/mp4", Some("迟到的标题\n说明"), None),
        );
        let mut cfg = Config::default();
        cfg.download_dir = dir.to_path_buf();
        let st = Arc::new(AppState::new(
            Arc::new(SlowMetaClient { meta: by_id, delay_ms: 1200 }),
            cfg,
            Availability::Ready,
            false,
            Store::open(":memory:").await.expect("in-memory store must open"),
        ));
        pin_download_dir(&st, &dir).await;
        assert!(st.claim_cache_worker(), "门禁初始必须空闲");

        let (status, task) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![41],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                    task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("元数据迟到不得阻断入队");
        assert_eq!(status, StatusCode::OK);
        let task_id = task["id"].as_i64().expect("task id");

        // ① 元数据还没回来，条目就必须已经在（短板事实：kind=file、标题空）。
        let ref_key = format!("{CACHE_FIXTURE_CHAT}:41");
        let id = wait_item_id(&st, &ref_key).await;
        let early = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(early.file_path, None, "T0 登记字节未落");
        assert_eq!(
            early.kind, "file",
            "元数据未到时只能判成 file（无常可言；后续一次ாக upgrade）"
        );
        assert!(
            early.title.trim().is_empty(),
            "拿不到 caption 就必须是空标题（BUG-154：不拿内部文件名伪装），实得 {early_title:?}",
            early_title = early.title
        );
        assert_eq!(
            st.store.get_cache_task(task_id).await.unwrap().unwrap().status,
            "queued",
            "登记这一步不等字节、不动任务状态"
        );

        // ② 元数据回库后（不等 worker）：标题/kind 被补强，且不产生第二行。
        wait_title(&st, id, "迟到的标题").await;
        let late = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(late.title, "迟到的标题", "标题必须被补强");
        assert_eq!(late.kind, "video", "kind 必须升级（file → video）");
        assert_eq!(late.description.as_deref(), Some("说明"));
        assert_eq!(late.duration, Some(12), "缺失的时长同样补齐");
        assert_eq!(late.file_path, None, "补强不碰字节");
        assert_eq!(count_rows(&st, &ref_key).await, 1, "补强不得产生第二行");
        assert_eq!(
            st.store.get_cache_task(task_id).await.unwrap().unwrap().status,
            "queued",
            "任务始终 queued（worker 没起）"
        );

        // ③ 已有的强事实不被改写：用户改过标题后再登记一次，标题保持用户值。
        let _ = st
            .store
            .update_media_item(
                id,
                &crate::media::ItemPatch {
                    title: Some("用户改过的标题".to_string()),
                    description: None,
                    poster: None,
                    duration: None,
                    width: None,
                    height: None,
                    kind: None,
                    content_type: None,
                    has_watermark: None,
                    watermark_verdict: None,
                },
            )
            .await
            .unwrap();
        register_enqueued_items(&st, CACHE_FIXTURE_CHAT, &[41], None).await;
        let kept = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(kept.title, "用户改过的标题", "补强不许覆盖用户已改的标题");
    }

    /// 轮询等待某条目被补强到目标标题（后台协程异步进行）。
    async fn wait_title(st: &AppState, id: i64, want: &str) {
        for _ in 0..200 {
            if let Ok(Some(it)) = st.store.get_media_item(id).await {
                if it.title == want {
                    return;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("BUG-248: 条目 {id} 的标题应在 10s 内被补强为 {want:?}");
    }

    /// BUG-248 判据 1：**任务仍在 `queued`** 时条目必须已在媒体库里可查，
    /// 且字节未到（`file_path` 为 NULL）。缺陷原形下这一步要等 worker 轮到才开始，
    /// 排队期间 `item_id_by_ref` 恒为 None。
    #[tokio::test]
    async fn enqueue_registers_media_items_while_the_task_is_still_queued() {
        let dir = scratch_dir("bug248_enqueue_register");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(11, "video", "video/mp4", Some("先登记的一集 标题行\n说明行"), None),
                fixture_msg(12, "photo", "image/jpeg", None, None),
            ],
        )
        .await;
        // 占住单飞门禁：新任务不会被 worker 拉起 ⇒ 真实复现「排队期间」。
        // worker 一旦启动就会自己去登记条目，那样本用例什么也证明不了。
        assert!(st.claim_cache_worker(), "门禁初始必须空闲");

        let (status, task) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![11, 12],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("入队不得因登记失败而报错");
        assert_eq!(status, StatusCode::OK);
        let task_id = task["id"].as_i64().expect("task id");
        assert_eq!(
            task["status"].as_str(),
            Some("queued"),
            "新入队任务此刻必须是 queued"
        );

        // 登记在后台协程里跑（同一 spawn：条目 → BUG-246 元数据 → 补强），轮询等它落地。
        let video_ref = format!("{CACHE_FIXTURE_CHAT}:11");
        let photo_ref = format!("{CACHE_FIXTURE_CHAT}:12");
        let video_id = wait_item_id(&st, &video_ref).await;
        let photo_id = wait_item_id(&st, &photo_ref).await;

        // 任务**仍然是 queued**（worker 没动过它）—— 这正是本条要的前时态。
        let live = st.store.get_cache_task(task_id).await.unwrap().unwrap();
        assert_eq!(live.status, "queued", "登记期间任务必须保持排队态");

        // 元数据到位前后都是同一条目（补强不是新建），故先把「字节未到」钉死。
        let seed = st.store.get_media_item(video_id).await.unwrap().unwrap();
        assert_eq!(seed.file_path, None, "T0 登记字节未落 ⇒ file_path 必须是 NULL");

        // 元数据（同一协程的第 ② 步）到位后被补强为与 worker 同一把尺子的 kind/标题。
        wait_title(&st, video_id, "先登记的一集 标题行").await;
        let video = st.store.get_media_item(video_id).await.unwrap().unwrap();
        assert_eq!(video.file_path, None, "补强不碰字节");
        assert_eq!(video.kind, "video", "kind 与 worker 同一把尺子（meta_kind）");
        assert_eq!(video.title, "先登记的一集 标题行", "标题取 caption 首行");
        assert_eq!(video.description.as_deref(), Some("说明行"));

        // BUG-362：无 caption 的照片兜底标题 = `{频道名} · 图片 #{msg_id}`。
        // 夹具没有为 424242 建监控频道 ⇒ `channel_title` 取不到 ⇒ 退回 `TG {chat_id}`
        // （与剧集命名同一把尺子）。旧口径 `TG 图片 #12` 已废：它在媒体库列表里
        // 与 `NanaZip_xxx.zip` / 真 caption 并排，五种题命名方式互相不可辨。
        //
        // BUG-571 **重定序**：本批入组的 caption（“先登记的一集 标题行”）是这条内容
        // 的原文，**强于**任何合成兜底 ⇒ 照片也先拿组数据；`{频道} · 图片 #{msg}` 退回
        // 到「整批连一条 caption 都没有」时的最后兜底（不是常用形态了）。
        wait_title(&st, photo_id, "先登记的一集 标题行").await;
        let photo = st.store.get_media_item(photo_id).await.unwrap().unwrap();
        assert_eq!(photo.file_path, None);
        assert_eq!(photo.kind, "photo");
        assert_eq!(
            photo.title, "先登记的一集 标题行",
            "组内 caption 优先于照片合成兜底标题（BUG-571）"
        );

        // 剧集槽位不在入队时刻登记（没有剧集上下文），worker 处理时才建。
        assert_eq!(
            video.series_id, None,
            "入队只登记事实，槽位归 worker（本用例 worker 未启动）"
        );
}

    /// BUG-362：无 caption 的照片兜底标题必须带**频道名**。
    ///
    /// 用户 2026-10-21 原话：「样式混乱 "NanaZip_7.0.1843.0_Binaries.zip" 在第一行.
    /// TG弹窗标题在第二行」—— 媒体库列表里他要看的是**这条内容来自哪个 TG 会话**，
    /// 而旧兜底 `TG 图片 #{msg_id}` 只说了「这是 TG 的一张图」，会话名被抹成编号。
    ///
    /// 判据（反向证伪）：把频道名换成另一个值，标题必须跟着变 —— 证明频道名真的
    /// 进了标题，而不是碰巧等于某个常量。
    #[tokio::test]
    async fn photo_fallback_title_names_the_channel_bug362() {
        let dir = scratch_dir("bug362_photo_title_channel");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(31, "photo", "image/jpeg", None, None)],
        )
        .await;
        assert!(st.claim_cache_worker(), "占住单飞门禁：只测登记，不跑 worker");

        st.store
            .add_channel(CACHE_FIXTURE_CHAT, "每日沙雕墙", Some("woshadiao"))
            .await
            .expect("夹具频道必须可建");

        let (status, _task) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![31],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("入队不得因登记失败而报错");
        assert_eq!(status, StatusCode::OK);

        let ref_key = format!("{CACHE_FIXTURE_CHAT}:31");
        let id = wait_item_id(&st, &ref_key).await;
        // BUG-1146 两阶段架构：T0 只建条目（photo_rule=false），频道名兜底标题由
        // 后台 enrich_enqueued_items 抓到 media_message 行后补强（同 BUG-248 写法）。
        // 原实现在此立即读标题，抢在补强之前 ⇒ 空串假红；等补强才是正确判据。
        wait_title(&st, id, "每日沙雕墙 · 图片 #31").await;
        let item = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(
            item.title, "每日沙雕墙 · 图片 #31",
            "兜底标题必须带频道名（BUG-362）：取不到才退 TG {{chat_id}}"
        );
        assert_ne!(
            item.title, "TG 424242 · 图片 #31",
            "反向证伪：频道名在场时不得退化成 chat_id"
        );

        // 频道名变化 ⇒ 标题里的频道名必须跟着变（证明它真的来自频道表）。
        st.store
            .add_channel(CACHE_FIXTURE_CHAT, "另一个频道", None)
            .await
            .expect("改标题必须幂等");
        // 已坐实的标题不被改写（保守规则：只补空标题），故这里只证**新登记**走新名。
        let dir2 = scratch_dir("bug362_photo_title_channel_renamed");
        let st2 = cache_fixture_state(
            &dir2,
            vec![],
            vec![fixture_msg(41, "photo", "image/jpeg", None, None)],
        )
        .await;
        st2.store
            .add_channel(CACHE_FIXTURE_CHAT, "另一个频道", None)
            .await
            .expect("夹具频道必须可建");
        let (status2, _t2) = enqueue_call(
            st2.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![41],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("入队不得因登记失败而报错");
        assert_eq!(status2, StatusCode::OK);
        let id2 = wait_item_id(&st2, &format!("{CACHE_FIXTURE_CHAT}:41")).await;
        // 同上：频道名兜底标题在后台补强阶段写入，等补强再断言（两阶段架构）。
        wait_title(&st2, id2, "另一个频道 · 图片 #41").await;
        let item2 = st2.store.get_media_item(id2).await.unwrap().unwrap();
        assert_eq!(
            item2.title, "另一个频道 · 图片 #41",
            "频道名必须真的进标题（换名即换题）"
        );
}

    /// BUG-248 判据 2：重复入队 / 已存在条目**不产生第二行**（幂等）。
    /// 元数据标题缺失的行**不**在此伪造：`EnsureItemRows` 跳过无元数据的消息，
    /// 交给 worker 补齐后登记（避免空标题被首次登记坐实）。
    #[tokio::test]
    async fn repeated_enqueue_never_creates_a_second_media_item() {
        let dir = scratch_dir("bug248_enqueue_idempotent");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(21, "video", "video/mp4", Some("幂等条目"), None)],
        )
        .await;
        assert!(st.claim_cache_worker());

        let first = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![21],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("首次入队必须成功");
        let first_id = first.1["id"].as_i64().unwrap();
        let ref_key = format!("{CACHE_FIXTURE_CHAT}:21");
        let item = wait_item_id(&st, &ref_key).await;

        // 第二次入队：同 key ⇒ 复用活跃任务，登记协程再跑一遍。
        for _ in 0..3 {
            let (_, again) = enqueue_call(
                st.clone(),
                EnqueueCacheReq {
                    episode_overrides: None,
                    chat_id: CACHE_FIXTURE_CHAT,
                    message_ids: vec![21],
                    group_id: None,
                    dir: None,
                    title_hint: None,
                    series_key: None,
                    series_hint: None,
                    series_id: None,
                    numbering_mode: None,
                    numbering_start: None,
                    season_no: None,
                    content_type: None,
                                        task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                    },
            )
            .await
            .expect("重复入队必须成功");
            assert_eq!(
                again["id"].as_i64(),
                Some(first_id),
                "同 key 入队必须复用同一任务"
            );
}
        // 直接再打一次登记内核（幂等性的最低层 Likewise 由 `item_id_by_ref` 命中保证）。
        let again_id = register_media_item_t0(&st, CACHE_FIXTURE_CHAT, 21, false, None, None, None)
            .await
            .expect("重复登记必须返回既有条目")
            .0;

        assert_eq!(again_id, item, "重复登记必须回到同一个 item id");

        // 入队时刻的批量入口同样幂等（每条消息走一次内核）。
        register_enqueued_items(&st, CACHE_FIXTURE_CHAT, &[21], None).await;
        assert_eq!(count_rows(&st, &ref_key).await, 1, "条目只能有一行");
}

    /// BUG-436 复报：标题派生器的单一真源判据 —— 显式标题压过所有自动事实。
    #[test]
    fn item_title_from_facts_prefers_explicit_hint() {
        let got = item_title_from_facts(
            Some("自身 caption EP1".to_string()),
            Some("琼明神女录 第13集.mp4"),
            Some("琼明神女录 第13-14集"),
            Some("时停手表"),
            None,
        );
        assert_eq!(got, clean_title("时停手表"), "显式标题不得被 caption / 文件名 / 组标题覆盖");

        // 无显式标题时恢复 BUG-571 / BUG-624 的既有优先级：自身 caption → 组 → 文件名。
        let own = item_title_from_facts(
            Some("自身 caption EP1".to_string()),
            Some("文件名.mp4"),
            Some("组标题 EP1-10"),
            None,
            None,
        );
        assert_eq!(own, "自身 caption EP1", "无显式标题时自身 caption 仍最高");
        let group = item_title_from_facts(None, Some("文件名.mp4"), Some("组标题 EP1-10"), None, None);
        assert_eq!(group, "组标题 EP1-10", "无显式标题时组 caption 不得丢");
        let file = item_title_from_facts(None, Some("第13集.mp4"), None, None, None);
        assert_eq!(file, "第13集", "无其它标题时文件名作可读兜底");
    }

    /// BUG-436 复报（用户 2026-11-19「入库明确标题(从筛选)…以视频名称作为了标题」）：
    /// 显式 `title_hint` 是最高真源，自身 caption / 组 caption / 文件名都不得覆盖；
    /// 无显式标题时仍按 BUG-571 / BUG-624 逐条落地，既无标题源 ⇒ 空串（BUG-154）。
    #[tokio::test]
    async fn register_t0_prefers_explicit_title_hint() {
        let dir = scratch_dir("bug436_title_hint");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        let chat = CACHE_FIXTURE_CHAT;

        // 视频、无 caption、无组 caption ⇒ 标题取显式筛选词。
        st.store
            .upsert_message(
                chat, 5001, None, Some("video/mp4"), Some(4096), Some("video"),
                Some(1_700_000_000), Some(12), None, None,
            )
            .await
            .unwrap();
        let (id, _kind) = register_media_item_t0(&st, chat, 5001, false, None, None, Some("时停手表"))
            .await
            .expect("无 caption 视频也必须登记成功");
        let item = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(
            item.title,
            clean_title("时停手表"),
            "显式筛选词必须成为标题（BUG-436 复报）"
        );

        // 有 caption / 组 caption 也必须让位给显式标题（2026-11-19 重定）。
        st.store
            .upsert_message(
                chat, 5002, Some("真实剧名 EP1\n正文"), Some("video/mp4"), Some(4096), Some("video"),
                Some(1_700_000_001), Some(12), None, None,
            )
            .await
            .unwrap();
        let (id2, _) = register_media_item_t0(&st, chat, 5002, false, None, Some("组内标题 EP1-10"), Some("时停手表"))
            .await
            .unwrap();
        let item2 = st.store.get_media_item(id2).await.unwrap().unwrap();
        assert_eq!(item2.title, clean_title("时停手表"), "显式标题不得被 caption 覆盖");

        // 文件名同样不得压过显式标题：这是本轮用户报「以视频名称作为标题」的直接复现。
        st.store
            .upsert_message(
                chat, 5005, None, Some("video/mp4"), Some(4096), Some("video"),
                Some(1_700_000_005), Some(12), None, Some("琼明神女录 第13集.mp4"),
            )
            .await
            .unwrap();
        let (id5, _) = register_media_item_t0(&st, chat, 5005, false, None, None, Some("时停手表"))
            .await
            .unwrap();
        let item5 = st.store.get_media_item(id5).await.unwrap().unwrap();
        assert_eq!(item5.title, clean_title("时停手表"), "显式标题不得被视频文件名覆盖");

        // BUG-571：没有显式标题、无自己的 caption 但有**组内 caption** ⇒ 组数据逐条落地。
        st.store
            .upsert_message(
                chat, 5004, None, Some("video/mp4"), Some(4096), Some("video"),
                Some(1_700_000_003), Some(12), Some(9001), None,
            )
            .await
            .unwrap();
        let (id4, _) = register_media_item_t0(&st, chat, 5004, false, Some("组内标题 EP1-10"), None, None)
            .await
            .unwrap();
        let item4 = st.store.get_media_item(id4).await.unwrap().unwrap();
        assert_eq!(
            item4.title,
            clean_title("组内标题 EP1-10"),
            "无显式标题时组内 caption 必须逐条落地（BUG-571）"
        );

        // 无 caption 且无筛选词 ⇒ 落空标题（如实表达未命名，BUG-154）。
        st.store
            .upsert_message(
                chat, 5003, None, Some("video/mp4"), Some(4096), Some("video"),
                Some(1_700_000_002), Some(12), None, None,
            )
            .await
            .unwrap();
        let (id3, _) = register_media_item_t0(&st, chat, 5003, false, None, None, None)
            .await
            .unwrap();
        let item3 = st.store.get_media_item(id3).await.unwrap().unwrap();
        assert!(
            item3.title.trim().is_empty(),
            "无 caption 无筛选词 ⇒ 空标题（如实表达未命名）"
        );
    }

    /// BUG-436 复报：显式 `title_hint` 是最高真源；没有显式标题时，组内 caption
    /// 仍按 BUG-571 逐条落地（组内通常只有一条消息带 caption）。
    #[tokio::test]
    async fn import_cached_file_prefers_explicit_title_hint() {
        let dir = scratch_dir("bug436_import_hint_a");
        let chat = CACHE_FIXTURE_CHAT;
        let gid = 7777i64;
        let target = fixture_msg(6001, "video", "video/mp4", None, Some(gid));
        let st = cache_fixture_state(&dir, vec![], vec![target]).await;
        // 同组另一条带 caption（落在 store，供 group_caption 读取）。
        st.store
            .upsert_message(
                chat, 6002, Some("组内共有标题\n正文"), Some("video/mp4"), Some(4096), Some("video"),
                Some(1), Some(12), Some(gid), None,
            )
            .await
            .unwrap();

        // ① 有组内 caption：显式标题仍然最高，不得被组数据覆盖。
        let id = import_cached_file(&*st, chat, 6001, "ignored.mp4", Some("时停手表"))
            .await
            .expect("import must succeed");
        let item = st.store.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(
            item.title, clean_title("时停手表"),
            "显式标题必须优先于组内 caption（BUG-436 复报）"
        );

        // ② 无筛选词：回落到组内 caption，保住 BUG-571 的逐条落地。
        let dir2 = scratch_dir("bug436_import_hint_b");
        let target2 = fixture_msg(6003, "video", "video/mp4", None, Some(gid));
        let st2 = cache_fixture_state(&dir2, vec![], vec![target2]).await;
        st2.store
            .upsert_message(
                chat, 6004, Some("组内共有标题\n正文"), Some("video/mp4"), Some(4096), Some("video"),
                Some(1), Some(12), Some(gid), None,
            )
            .await
            .unwrap();
        let id2 = import_cached_file(&*st2, chat, 6003, "ignored2.mp4", None)
            .await
            .expect("import must succeed");
        let item2 = st2.store.get_media_item(id2).await.unwrap().unwrap();
        assert_eq!(item2.title, "组内共有标题", "无筛选词时回落组内 caption");
    }

    /// BUG-1146 根因判据 2：登记失败**必须让入队失败**（不允许半截成功）。
    ///
    /// 旧语义（BUG-248「不阻断入队」）正是「入队成功但条目不存在」的成因，已推翻。
    /// 失败用真实 DB 层故障注入（BEFORE INSERT 触发器 RAISE(ABORT)），覆盖同一条 SQL
    /// 与同一条错误返回路径。反向证伪：把 handler 的 `return Err` 改回忽略 ⇒ 本断言 FAIL。
    #[tokio::test]
    async fn enqueue_rejects_item_registration_failure_bug1146() {
        let dir = scratch_dir("bug1146_enqueue_failure");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(31, "video", "video/mp4", Some("登记会失败"), None)],
        )
        .await;
        assert!(st.claim_cache_worker());
        st.store
            .conn
            .execute(
                "CREATE TRIGGER bug248_block_insert BEFORE INSERT ON media_item
                 BEGIN SELECT RAISE(ABORT, 'bug-248 injected registration failure'); END",
                (),
            )
            .await
            .unwrap();

        // 内核层：故障必须表现为 `None`（无可奉告），不得 panic / 不得谎报成功。
        assert_eq!(
            register_media_item_t0(&st, CACHE_FIXTURE_CHAT, 31, false, None, None, None).await,
            None,
            "登记失败必须返回 None（调用方据此拒绝入队）"
        );

        // 端点层：入队必须拒绝（5xx），且不得留下「成功但无条目」的假任务。
        let result = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![31],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                landing_rows: Vec::new(),
                photo_targets: None,
                explicit_numbering: false,
                watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await;
        let err = result.expect_err("BUG-1146: 登记失败时入队必须报错，不得半截成功");
        assert_eq!(err.0, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(
            err.1.contains("T0 registration failed"),
            "错误必须说清是 T0 登记失败，而非笼统 500: {}",
            err.1
        );
        assert_eq!(
            st.store
                .item_id_by_ref("tg", &format!("{CACHE_FIXTURE_CHAT}:31"))
                .await
                .unwrap(),
            None,
            "登记失败 ⇒ 条目确实没建成（不得假装登记成功）"
        );
    }

    // ── BUG-280：队列标题 = caption 优先（两遍选取），file_name 只兜底 ──────────

    /// BUG-280 判据 1（**可证伪**）：组内**靠前**消息只有 file_name（`manifest.mp4`）、
    /// **靠后**消息带多行 caption ⇒ 任务标题 = 靠后那条 caption 的**首行**。
    ///
    /// 复刻实测任务 176（组 3373-3380）的形状：3374 只有 `manifest.mp4`，
    /// 3378 才是真 caption。反向证伪：把选取改回 first-match（旧
    /// `COALESCE(caption, file_name)` 语义）⇒ 首命中停在 `manifest.mp4`
    /// ⇒ 本断言 FAIL（用户原病的原样）。
    #[tokio::test]
    async fn task_title_prefers_later_caption_over_earlier_file_name_bug280() {
        let dir = scratch_dir("bug280_title_caption_first");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                81,
                None,
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("manifest.mp4"),
            )
            .await
            .unwrap();
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                82,
                None,
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("manifest (2).mp4"),
            )
            .await
            .unwrap();
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                83,
                Some("🌟《温柔的妈妈被我弄哭了》EP1-8 频道连载中\n剧情介绍：她披着最乖巧温顺的皮。"),
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("温柔妈妈被我弄哭了6.mp4"),
            )
            .await
            .unwrap();
        let task = enqueue_fixture_task(&st, &[81, 82, 83], Some(CACHE_FIXTURE_GROUP)).await;
        let titles = cache_task_titles(&st, std::slice::from_ref(&task)).await;
        assert_eq!(
            cache_task_title(&task, &titles).as_deref(),
            // BUG-342：期望值随清洗规则更新（emoji/《》删除）；「靠后真 caption
            // 赢过靠前 file_name」的 BUG-280 判据本身不变。
            Some("温柔的妈妈被我弄哭了EP1-8 频道连载中"),
            "靠后的真 caption 必须赢过靠前的 file_name，且只取首行（不得是 manifest.mp4）"
        );
    }

    /// BUG-280 判据 2：全组无 caption ⇒ 标题 = 第一个 file_name
    /// （BUG-220 兜底不得推翻 —— 不回退裸频道名）。
    #[tokio::test]
    async fn task_title_falls_back_to_first_file_name_bug280() {
        let dir = scratch_dir("bug280_title_file_name_fallback");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                84,
                None,
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("妻善3.mp4"),
            )
            .await
            .unwrap();
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                85,
                None,
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("妻善4.mp4"),
            )
            .await
            .unwrap();
        let task = enqueue_fixture_task(&st, &[84, 85], Some(CACHE_FIXTURE_GROUP)).await;
        let titles = cache_task_titles(&st, std::slice::from_ref(&task)).await;
        assert_eq!(
            cache_task_title(&task, &titles).as_deref(),
            Some("妻善3.mp4"),
            "全组无 caption 时必须回退第一个 file_name（BUG-220）"
        );
    }

    /// BUG-280 判据 3：caption 与 file_name 皆空 ⇒ `None`
    /// （前端据此退回 `频道名 #<msg>`，不得出现空串或裸 `#`）。
    #[tokio::test]
    async fn task_title_is_none_when_neither_caption_nor_file_name_bug280() {
        let dir = scratch_dir("bug280_title_none");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        // 行存在但两个来源都空（WHERE 谓词把它挡在标题表外）。
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                86,
                None,
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                None,
            )
            .await
            .unwrap();
        // 另一条连行都没有（登记尚未发生的排队任务）。
        let task = enqueue_fixture_task(&st, &[86, 87], Some(CACHE_FIXTURE_GROUP)).await;
        let titles = cache_task_titles(&st, std::slice::from_ref(&task)).await;
        assert_eq!(
            cache_task_title(&task, &titles).as_deref(),
            None,
            "两者皆空必须是 None（前端回退链的触发条件）"
        );
    }

    // ── BUG-375：`/api/tg/cache/tasks/all` 读路径必须零 DB（毫秒级） ──────────

    /// BUG-375 判据 1（**有牙**）：`all_cache_tasks_payload` 只读内存快照，
    /// 不碰 `st.store`。
    ///
    /// 为什么这条判据能证伪：入队后**故意不调 `refresh_cache_tasks`** ——
    /// 此刻 DB 里明明有 1 条任务，而快照是空的。若实现仍走库（旧行为），
    /// payload 会返回 1 条；只有读快照才返回 0 条。⇒ 把实现改回查库，本断言立刻 FAIL。
    ///
    /// 背景（实测）：旧实现每次请求打三条 SQL，而 `st.store` 与下载 worker 共用同一条
    /// libsql 连接，worker 持写事务时读只能排队等锁 —— 同一请求实测 3.18s / 0.03s /
    /// **13.70s**（无写竞争时三条合计仅 36ms）。daemon 出向客户端总超时 4s ⇒ 大量
    /// 请求被切成 `request orig-tg: error sending request for url`，用户侧即
    /// 「TG 入库任务暂时无法读取 / 进度完全不动 / 卡顿」。
    #[tokio::test]
    async fn all_cache_tasks_payload_reads_snapshot_not_store_bug375() {
        let dir = scratch_dir("bug375_all_tasks_snapshot");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                201,
                Some("BUG-375 快照标题"),
                Some("video/mp4"),
                Some(1),
                Some("video"),
                Some(1),
                None,
                None,
                Some("bug375.mp4"),
            )
            .await
            .unwrap();
        let task = enqueue_fixture_task(&st, &[201], Some(CACHE_FIXTURE_GROUP)).await;

        // 此刻 DB 有 1 条任务，但快照尚未刷新。
        let before = all_cache_tasks_payload(&st).await;
        assert_eq!(
            before["tasks"].as_array().map(Vec::len),
            Some(0),
            "未刷新快照时必须返回 0 条 —— 走库就会返回 DB 里那 1 条（旧行为）"
        );

        // 写者刷新后，同一次读必须拿到全部三类数据（任务 + 标题 + 清单摘要）。
        st.refresh_cache_tasks().await;
        let after = all_cache_tasks_payload(&st).await;
        let arr = after["tasks"].as_array().expect("tasks must be an array");
        assert_eq!(arr.len(), 1, "刷新后快照必须含刚入队的任务");
        assert_eq!(arr[0]["id"].as_i64(), Some(task.id));
        assert_eq!(
            arr[0]["title"].as_str(),
            Some("BUG-375 快照标题"),
            "标题也必须来自快照（不再按频道逐条查库）"
        );
        assert!(
            arr[0].get("manifest").is_some(),
            "组清单摘要同样必须来自快照"
        );
    }

    /// BUG-375 判据 2：快照条数上限与端点契约一致（500），
    /// 不能被某个更小的常量悄悄砍掉 —— 那会让界面无故少显示任务。
    #[test]
    fn snapshot_limit_matches_the_endpoint_contract_bug375() {
        assert_eq!(
            crate::state::CACHE_TASK_SNAPSHOT_LIMIT, 500,
            "快照上限必须等于 /tasks/all 的契约上限 500"
        );
    }

    /// BUG-375 判据 3（**规模实测**）：用户的要求是「获取当前进度是毫秒级需求」。
    /// 在 ≈ 真实量级（400 任务 / 4000 条带标题消息）上分别量写路径与读路径，
    /// 把数字打进测试输出 —— 「毫秒级」在这里是**断言**，不是形容词。
    ///
    /// 阈值取**宽松上界**而非贴线值：CI 机器抖动不该让这条无故变红，但旧实现
    /// （读路径逐条查库、与写事务抢同一条 libsql 连接）在同一数据量下实测
    /// 3.18s，宽松上界依然把它拦在门外 —— 这条判据有牙。
    ///
    /// 库用 `:memory:`：本条要测的是「读路径碰不碰库」，磁盘快慢只会污染数字，
    /// 内存库把变量消掉。（墙钟类用例仍须落文件 DB，见 MEMORY.md。）
    #[tokio::test]
    async fn all_cache_tasks_payload_is_millisecond_scale_bug375() {
        const TASKS: i64 = 400;
        const PER_TASK: i64 = 10;
        let dir = scratch_dir("bug375_latency_scale");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;

        // 先铺消息（标题来源）再入队任务 —— 与真实「扫描到消息 → 用户选条目入库」同序。
        for t in 0..TASKS {
            let mut ids = Vec::new();
            for m in 0..PER_TASK {
                let mid = t * PER_TASK + m + 1;
                st.store
                    .upsert_message(
                        CACHE_FIXTURE_CHAT,
                        mid,
                        Some(&format!("BUG-375 标题 {t}/{m}")),
                        Some("video/mp4"),
                        Some(1024),
                        Some("video"),
                        Some(1_700_000_000 + mid),
                        None,
                        None,
                        Some(&format!("bug375_{t}_{m}.mp4")),
                    )
                    .await
                    .unwrap();
                ids.push(mid);
            }
            st.store
                .enqueue_cache_task(
                    CACHE_FIXTURE_CHAT,
                    None,
                    &format!("m:{CACHE_FIXTURE_CHAT}:{}", ids[0]),
                    &ids,
                    &st.config.download_dir.to_string_lossy(),
                )
                .await
                .expect("enqueue must succeed")
                .expect("task must be created");
        }

        // ── 写路径：逐条 SQL 计时，再测整体刷新 ──
        // 分解是必须的：`refresh_cache_tasks` 现在是三条 SQL，其中
        // `task_manifest_summaries` 是**本次新搬到写路径**的（原先它在读路径上，
        // 由 `/tasks/all` 每次请求各跑一遍）。不分解就说不清「写点到底新增了多少」，
        // 而写点多付出的每一毫秒都压在用户点击后的响应和墙钟类用例的阈值上。
        let q0 = std::time::Instant::now();
        let tasks = st
            .store
            .list_cache_tasks(crate::state::CACHE_TASK_SNAPSHOT_LIMIT)
            .await
            .unwrap();
        let list_ms = q0.elapsed().as_secs_f64() * 1000.0;

        let refs: Vec<(i64, i64)> = tasks
            .iter()
            .flat_map(|t| t.message_ids.iter().map(move |m| (t.chat_id, *m)))
            .collect();
        let q1 = std::time::Instant::now();
        let _titles = st.store.message_captions_for_refs(&refs).await.unwrap();
        let titles_ms = q1.elapsed().as_secs_f64() * 1000.0;

        let q2 = std::time::Instant::now();
        let _sums = st.store.task_manifest_summaries().await.unwrap();
        let manifest_ms = q2.elapsed().as_secs_f64() * 1000.0;

        let w0 = std::time::Instant::now();
        st.refresh_cache_tasks().await;
        let write_ms = w0.elapsed().as_secs_f64() * 1000.0;

        // ── 稳态刷新（下载循环内「每完成一条目」那一次的真实形态）──
        // 第一次刷新后所有引用都已解析，之后没有新引用 ⇒ 标题一条 SQL 都不该打。
        let mut steady = Vec::new();
        for _ in 0..5 {
            let s0 = std::time::Instant::now();
            st.refresh_cache_tasks().await;
            steady.push(s0.elapsed().as_secs_f64() * 1000.0);
        }
        steady.sort_by(|a, b| a.partial_cmp(b).expect("samples must be finite"));
        let steady_ms = steady[steady.len() / 2];

        // ── 对照组：把全部引用打回「未解析」后再刷一次 ──
        // **判据必须负载无关**：322 个用例并行跑时这台机器上任何绝对时间都会涨
        // 2～3 倍（实测稳态 11.8ms → 32.6ms），拿绝对阈值当判据就是拿 CI 抖动
        // 当功能缺陷。所以这里用**同一份代码、同一时刻**的两次测量互相比：
        // 稳态那次没有新引用（标题零 SQL），对照组把引用全部置回未解析
        // （标题必须真的去查）。两者相差的就是标题查询本身。
        // 把「只查未解析引用」改回全量重查 ⇒ 两次做完全一样的活 ⇒ 比值趋近 1，
        // 判据立刻红。机器快慢只同比例放大两边，不动比值。
        let all_refs: Vec<(i64, i64)> = tasks
            .iter()
            .flat_map(|t| t.message_ids.iter().map(move |m| (t.chat_id, *m)))
            .collect();
        st.invalidate_cache_task_titles(&all_refs).await;
        let c0 = std::time::Instant::now();
        st.refresh_cache_tasks().await;
        let requery_ms = c0.elapsed().as_secs_f64() * 1000.0;
        // 复原：对照组已把引用全部标回未解析，之后的读路径测量要回到稳态。
        st.refresh_cache_tasks().await;

        // ── 读路径：一次完整 payload（零 DB）──
        // 跑 5 次取中位数：单次调度抖动会把数字讲错，而中位数对一条离群值不敏感。
        // 全部任务都带标题 ⇒ `spawn_title_selfheal` 直接返回，不会有后台自愈
        // 在读路径计时期间抢连接污染读数。
        let mut samples = Vec::new();
        let mut n = 0usize;
        for _ in 0..5 {
            let r0 = std::time::Instant::now();
            let v = all_cache_tasks_payload(&st).await;
            samples.push(r0.elapsed().as_secs_f64() * 1000.0);
            n = v["tasks"].as_array().map(Vec::len).unwrap_or(0);
        }
        samples.sort_by(|a, b| a.partial_cmp(b).expect("samples must be finite"));
        let median_ms = samples[samples.len() / 2];

        println!(
            "BUG-375 规模实测：{TASKS} 任务 / {msgs} 条带标题消息（{profile} 构建）\n  \
             写路径 list_cache_tasks({limit})      = {list_ms:>8.2} ms\n  \
             写路径 message_captions_for_refs   = {titles_ms:>8.2} ms\n  \
             写路径 task_manifest_summaries     = {manifest_ms:>8.2} ms\n  \
             写路径 refresh_cache_tasks（首刷） = {write_ms:>8.2} ms\n  \
             写路径 refresh_cache_tasks（稳态） = {steady_ms:>8.2} ms ← 下载循环内每条目一次\n  \
             写路径 refresh_cache_tasks（对照） = {requery_ms:>8.2} ms ← 引用全部置回未解析\n  \
             读路径 all_cache_tasks_payload     = {median_ms:>8.2} ms（中位数，5 次：{all}）",
            profile = if cfg!(debug_assertions) { "debug" } else { "release" },
            msgs = TASKS * PER_TASK,
            limit = crate::state::CACHE_TASK_SNAPSHOT_LIMIT,
            all = samples
                .iter()
                .map(|v| format!("{v:.2}"))
                .collect::<Vec<_>>()
                .join(", "),
        );

        assert_eq!(n, TASKS as usize, "快照必须含全部任务（上限 500 未被触发）");
        assert!(
            write_ms < 500.0,
            "写路径在 {TASKS} 任务量级必须 < 500ms，实测 {write_ms:.2}ms —— \
             这条守的是「别把开销转嫁给写点」（墙钟类用例的时序阈值在写路径上）"
        );
        // 以下绝对上界都取**很宽的值**：322 个用例并行时机器负载能让任何耗时涨
        // 2～3 倍（实测：读 19.7→52.3ms、稳态 11.8→32.6ms）。拿贴线阈值当判据，
        // 红的是 CI 抖动而不是功能缺陷。所以绝对界只负责「数量级没崩」，
        // 真正的牙齿在下面两条**比值**判据和 `all_cache_tasks_payload_reads_snapshot_not_store_bug375`
        // （那条直接证明读路径不碰库，与机器快慢无关）。
        assert!(
            median_ms < 250.0,
            "读路径不得退回到百毫秒级（实测 {median_ms:.2}ms）—— 旧实现等锁时实测 3.18s"
        );
        // 分解出来的单条 SQL 也各有上界：任一条失控都会顺着写路径
        // 打到用户点击后的响应上（`run_one_cache_task` 一个任务生命周期要刷 6 次）。
        assert!(
            manifest_ms < 300.0,
            "task_manifest_summaries 必须 < 300ms，实测 {manifest_ms:.2}ms —— \
             它是本次新搬到写路径的聚合查询（json_each join 全任务）"
        );
        assert!(
            titles_ms < 200.0,
            "message_captions_for_refs 必须 < 200ms，实测 {titles_ms:.2}ms —— \
             按需查询（只取任务实际引用的消息）是把它从 34ms/次 全频道扫描降下来的前提"
        );
        // ★ 比值判据（**负载无关**）：稳态刷新 vs 「引用全部置回未解析」的对照刷新。
        // 稳态那次没有新引用 ⇒ 标题零 SQL；对照组必须真的去查。两者只差标题查询，
        // 所以稳态必须明显更便宜。改回全量重查 ⇒ 两次做一样的活 ⇒ 比值趋近 1 ⇒ 红。
        // 机器快慢同比例放大两边，不动比值 —— 这就是它比绝对阈值可靠的原因。
        assert!(
            requery_ms > steady_ms * 1.5,
            "稳态刷新必须明显便宜于「全部重新查标题」的对照：\
             稳态 {steady_ms:.2}ms vs 对照 {requery_ms:.2}ms。\
             若这条红，说明「只查未解析引用」被改回了全量重查 —— \
             下载循环内每完成一条目就要多付一次标题查询（400 引用实测 45ms）"
        );
    }

    /// BUG-375 判据 4（**有牙**）：标题自愈补回的 caption 必须能进快照。
    ///
    /// 「只查未解析引用」省掉了稳态下的标题查询，代价是：一条消息第一次被解析成
    /// 「无标题」后，之后从 Telegram 补回来的 caption 不会自己出现。
    /// 这条路只有 `backfill_message_titles` 末尾那次重新解析接着 —— 漏了它，
    /// 自愈就白做：界面看不到标题，而 `spawn_title_selfheal` 也不会再触发
    /// （它只扫无标题任务，而那时标题已经在库里了）。
    ///
    /// 本测试**走真实自愈路径**（直接调 `backfill_message_titles`，夹具客户端的
    /// `message_meta` 返回预置 caption），且**刻意不调 `refresh_cache_tasks`** ——
    /// 生产里 `/tasks/all` 之后同样没有任何东西会刷（写点可能几小时不来），
    /// 所以「补回的标题要可见」不能依赖刷新。在测试里补一次 refresh、或只把引用
    /// 打回未解析，都会把「生产代码漏了这一步」放过去 ⇒ 牙齿就没了。
    ///
    /// 证伪方式：把 `backfill_message_titles` 末尾的 `resolve_cache_task_titles`
    /// 改回「只 remove 键」（本方法的第一版正是如此），最后一条断言立刻红。
    #[tokio::test]
    async fn selfhealed_title_reaches_the_snapshot_bug375() {
        let dir = scratch_dir("bug375_selfheal_invalidate");
        // 夹具客户端**有**这条消息的 caption（自愈要从这里补），但库里先放一行
        // 不带任何标题来源的数据 —— 正是「登记过、标题还缺」的现场。
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![fixture_msg(
                777,
                "video",
                "video/mp4",
                Some("自愈补回的标题"),
                None,
            )],
        )
        .await;
        st.store
            .upsert_message(
                CACHE_FIXTURE_CHAT,
                777,
                None,
                Some("video/mp4"),
                Some(1024),
                Some("video"),
                Some(1_700_000_000),
                None,
                None,
                None,
            )
            .await
            .unwrap();
        let _task = enqueue_fixture_task(&st, &[777], None).await;

        st.refresh_cache_tasks().await;
        let v1 = all_cache_tasks_payload(&st).await;
        assert!(
            v1["tasks"][0]["title"].is_null(),
            "无标题来源时不得伪造标题（BUG-154）"
        );
        // 此刻快照里该引用已被解析为「无标题」——正是增量合并要跳过的状态。
        assert!(
            st.cache_task_titles_snapshot()
                .await
                .get(&(CACHE_FIXTURE_CHAT, 777))
                .is_some_and(|v| v.is_none()),
            "首刷后引用必须被标记为「解析过、无标题」，否则稳态优化不成立"
        );

        // 自愈：走真实路径（`backfill_message_titles` 内部从客户端取 caption 写库）。
        backfill_message_titles(&st, CACHE_FIXTURE_CHAT, &[777]).await;

        // **不调 refresh_cache_tasks**：生产里 `/tasks/all` 之后同样没人会刷。
        let v2 = all_cache_tasks_payload(&st).await;
        assert_eq!(
            v2["tasks"][0]["title"].as_str(),
            Some("自愈补回的标题"),
            "自愈补回的标题必须**不依赖刷新**就进入快照 —— \
             只把引用打回未解析的话，它要等到下一次写点才可见，\
             而自愈又因「库里已有标题」不再触发 ⇒ 永久看不到"
        );
    }

    // ── BUG-281：相册组的分集介绍继承组级 caption 正文 ───────────────────────

    /// BUG-281 判据 1（**可证伪**）：组里只有一条消息带多行 caption ⇒ 入库后
    /// **每个分集**的介绍等于组级正文、标题等于组级首行（BUG-571：组数据逐条落地）。
    ///
    /// 反向证伪：把 `register_enqueued_items` 传给 ③ 的 `group_title` / `group_desc`
    /// 改回 None（移除继承）⇒ 非所有者的标题与介绍回到 NULL ⇒ 本断言 FAIL。
    /// （移除继承）⇒ 非所有者的介绍回到 NULL ⇒ 本断言 FAIL（实测 118/149 的原病）。
    #[tokio::test]
    async fn enqueue_group_inherits_caption_body_for_every_episode_bug281() {
        let dir = scratch_dir("bug281_group_inherit");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(91, "video", "video/mp4", None, Some(CACHE_FIXTURE_GROUP)),
                fixture_msg(
                    92,
                    "video",
                    "video/mp4",
                    Some("组剧标题\n组级介绍：她披着最乖巧温顺的皮。"),
                    Some(CACHE_FIXTURE_GROUP),
                ),
                fixture_msg(93, "video", "video/mp4", None, Some(CACHE_FIXTURE_GROUP)),
            ],
        )
        .await;
        register_enqueued_items(&st, CACHE_FIXTURE_CHAT, &[91, 92, 93], None).await;

        let body = "组级介绍：她披着最乖巧温顺的皮。";
        for msg in [91, 92, 93] {
            let id = st
                .store
                .item_id_by_ref("tg", &format!("{CACHE_FIXTURE_CHAT}:{msg}"))
                .await
                .unwrap()
                .unwrap_or_else(|| panic!("msg {msg} 的条目必须已登记"));
            let it = st.store.get_media_item(id).await.unwrap().unwrap();
            assert_eq!(
                it.description.as_deref(),
                Some(body),
                "msg {msg} 的介绍必须是组级正文（BUG-281：组内共享，实测原病下只有 92 有）"
            );
            assert_eq!(it.kind, "video", "msg {msg} 的 kind 必须被补强");
        }
        // BUG-154 的**适用边界**（BUG-571 更正）：它禁的是拿**内部合成文件名**
        // （`photo--xxx`）伪装标题；组内 caption 是用户原文，必须逐条落地。
        // 于是无自己 caption 的 91/93 也拿到组 caption 首行 —— 同一组数据，
        // 重复不等于冗余（用户 2026-10-30 裁定）。
        for msg in [91, 92, 93] {
            let id = st
                .store
                .item_id_by_ref("tg", &format!("{CACHE_FIXTURE_CHAT}:{msg}"))
                .await
                .unwrap()
                .unwrap();
            let it = st.store.get_media_item(id).await.unwrap().unwrap();
            assert_eq!(
                it.title, "组剧标题",
                "msg {msg} 的标题必须是组 caption 首行（BUG-571：N 条都得一份）"
            );
        }
        // caption 所有者：标题取自己 caption 的首行（与本组数据同源，值一致）。
        let owner = st
            .store
            .item_id_by_ref("tg", &format!("{CACHE_FIXTURE_CHAT}:92"))
            .await
            .unwrap()
            .unwrap();
        let owner = st.store.get_media_item(owner).await.unwrap().unwrap();
        assert_eq!(owner.title, "组剧标题", "caption 所有者保留自己的标题");
    }

    /// ★ BUG-918（用户 2026-11-11 复报「批量入库图片只下第一张」）：
    /// **`groupId` 一给，任务就是整组**；调用方只带组里一条时，引擎必须自己补齐成员。
    ///
    /// 为什么补在引擎而不是前端：组内成员只有引擎的消息库（`media_message.group_id`）
    /// 知道；前端兜底分支（`[item.messageId]` + `groupId`）永远存在，补在前端就永远会漏。
    /// 活库实证 5 条 `item_key = g:*` 的任务 `items` 只有 1 条，而组内有 2/4/7 条。
    ///
    /// 牙口两条：① 补齐到组内全量；② **没给 `groupId` 时不得扩**（单条语义不能被改）。
    #[tokio::test]
    async fn enqueue_group_task_expands_to_every_album_member_bug918() {
        let dir = scratch_dir("bug918_group_expand");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(301, "image", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
                fixture_msg(302, "image", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
                fixture_msg(303, "image", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
                fixture_msg(304, "image", "image/jpeg", None, Some(CACHE_FIXTURE_GROUP)),
            ],
        )
        .await;

        // 组内成员的真源是**引擎自己的消息库**（`media_message.group_id`），
        // 不是 mock client 的返回值 —— 所以夹具必须把这几条写进库。
        for msg in [301i64, 302, 303, 304] {
            st.store
                .upsert_message(
                    CACHE_FIXTURE_CHAT,
                    msg,
                    None,
                    Some("image/jpeg"),
                    Some(4096),
                    Some("image"),
                    Some(1_700_000_000 + msg),
                    None,
                    Some(CACHE_FIXTURE_GROUP),
                    Some(&format!("img{msg}.jpg")),
                )
                .await
                .expect("seed media_message");
        }

        // ① 整组任务：只带第一条 + groupId ⇒ 必须补成 4 条
        let (status, task) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![301],
                group_id: Some(CACHE_FIXTURE_GROUP),
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect("整组入队必须成功");
        assert_eq!(status, StatusCode::OK);
        let ids: Vec<i64> = task["messageIds"]
            .as_array()
            .expect("messageIds 必须是数组")
            .iter()
            .filter_map(|v| v.as_i64())
            .collect();
        assert_eq!(
            ids,
            vec![301, 302, 303, 304],
            "BUG-918：组任务必须补齐组内全部成员（原病下只有 301 ⇒ 相册只下一张）"
        );
        assert_eq!(
            task["total"].as_i64(),
            Some(4),
            "BUG-918：总条数必须按补齐后的成员数算"
        );

        // ② 单条任务（无 groupId）不得被扩：同一批消息按单条入队仍是 1 条
        let dir2 = scratch_dir("bug918_single_no_expand");
        let st2 = cache_fixture_state(
            &dir2,
            vec![],
            vec![
                fixture_msg(401, "image", "image/jpeg", None, Some(77)),
                fixture_msg(402, "image", "image/jpeg", None, Some(77)),
            ],
        )
        .await;
        for msg in [401i64, 402] {
            st2.store
                .upsert_message(
                    CACHE_FIXTURE_CHAT,
                    msg,
                    None,
                    Some("image/jpeg"),
                    Some(4096),
                    Some("image"),
                    Some(1_700_000_000 + msg),
                    None,
                    Some(77),
                    Some(&format!("img{msg}.jpg")),
                )
                .await
                .expect("seed media_message");
        }
        let (status2, single) = enqueue_call(
            st2,
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: CACHE_FIXTURE_CHAT,
                message_ids: vec![401],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect("单条入队必须成功");
        assert_eq!(status2, StatusCode::OK);
        let ids2: Vec<i64> = single["messageIds"]
            .as_array()
            .expect("messageIds 必须是数组")
            .iter()
            .filter_map(|v| v.as_i64())
            .collect();
        assert_eq!(
            ids2,
            vec![401],
            "BUG-918 反向：没有 groupId 就不是整组语义，不得擅自扩成 2 条"
        );
    }

    // ── BUG-920：失败原因必须带「可判定读数」，且代理凭据不得随错误外泄 ──────

    /// ★ BUG-920 牙口一：`path=` 必须能区分直连与代理，但**不得带凭据**。
    ///
    /// 原病：失败原因只有 `39596.6s spent across attempts`，用户没法知道走的是
    /// 直连还是代理；而代理凭据（`user:pass@`）一旦跟着错误串进日志/截图就是外泄。
    /// 所以「可读」与「不泄密」必须同时成立——只有一边就是没修。
    #[test]
    fn bug920_transfer_path_label_never_leaks_credentials() {
        // 未配置 / 空串 / 全空白 ⇒ 直连（不是「unknown」，直连是可以下的结论）
        assert_eq!(super::transfer_path_label(None), "direct");
        assert_eq!(super::transfer_path_label(Some("")), "direct");
        assert_eq!(super::transfer_path_label(Some("   ")), "direct");

        // 带凭据的代理：保留 scheme + host，剥掉 user:pass@
        let socks = super::transfer_path_label(Some("socks5://alice:s3cr3t@127.0.0.1:1080"));
        assert_eq!(
            socks, "proxy socks5://127.0.0.1:1080",
            "代理地址必须可读，但凭据必须被剥掉；实测 {socks}"
        );
        assert!(
            !socks.contains('@') && !socks.contains("s3cr3t") && !socks.contains("alice"),
            "BUG-920：错误串会进日志/界面/截图，代理凭据绝不能跟着走；实测 {socks}"
        );

        // 只有用户名没有密码，一样要剥
        let http = super::transfer_path_label(Some("http://bob@proxy.local:8080"));
        assert_eq!(http, "proxy http://proxy.local:8080", "实测 {http}");

        // 无 scheme 的裸 host:port 也是合法配置，不得因为解析不出 scheme 就丢成直连
        let bare = super::transfer_path_label(Some("127.0.0.1:7890"));
        assert_eq!(bare, "proxy 127.0.0.1:7890", "实测 {bare}");
    }

    /// ★ BUG-920 牙口二：四样读数一个都不能少，且「从未推进」与「刚刚推进」可区分。
    ///
    /// 为什么逐项断言而不是只断言含有 `attempts`：这四样各自对应完全不同的处置方向
    /// （试 1 次就超 = 墙钟/带宽；秒失败几百次 = 消息不可下或凭据错；0 字节 = 通道不通；
    /// 下了 90% 卡住 = 尾部卡流）。少一样，用户就少一条能自己排查的线索。
    #[test]
    fn bug920_too_slow_diag_carries_all_four_readings() {
        let never = super::too_slow_diag("direct", 7, 0, 0, 0);
        assert!(never.contains("attempts=7"), "必须报尝试次数；实测 {never}");
        assert!(
            never.contains("bytes=0/?"),
            "总量未知时必须写 `?` 而不是伪造成 0；实测 {never}"
        );
        assert!(
            never.contains("last_progress=never"),
            "`last_ms == 0` 是「一次都没推进过」，不能写成一个时间；实测 {never}"
        );
        assert!(never.contains("path=direct"), "必须报通道；实测 {never}");
        // 反向：`across attempts` 里的次数从此有据可查（原病正是这句没有次数）
        assert!(
            !never.contains("bytes=0/0"),
            "总量 0 不得渲染成「下到 0/0」，那会被读成「已经下完」；实测 {never}"
        );

        // 有总量 + 刚推进过 ⇒ 必须给出「多少秒前」，而不是 never
        let now = super::now_ms().max(0) as u64;
        let moving = super::too_slow_diag("proxy socks5://127.0.0.1:1080", 2, 900, 1000, now);
        assert!(
            moving.contains("bytes=900/1000"),
            "字节进度必须落地；实测 {moving}"
        );
        assert!(
            moving.contains("last_progress=") && !moving.contains("last_progress=never"),
            "刚推进过就不能说 never；实测 {moving}"
        );
        assert!(
            moving.contains("path=proxy socks5://127.0.0.1:1080"),
            "代理路径必须写进读数；实测 {moving}"
        );

        // 未来时间戳（时钟回拨）不得渲染成负数秒
        let skew = super::too_slow_diag("direct", 1, 0, 0, now.saturating_add(60_000));
        assert!(
            !skew.contains("last_progress=-"),
            "时钟回拨不得渲染成负秒；实测 {skew}"
        );
    }

    /// ★ BUG-920 牙口三：`attempts` 只数**真的开过的尝试**，幂等重入不虚增。
    ///
    /// 若把 +1 写在每条 UPDATE 上，同一次在途尝试被 begin 多少次就加多少次
    /// ⇒「试了 3 次」和「被 begin 了 30 次」分不出来，读数反而骗人。
    #[tokio::test]
    async fn bug920_attempts_counts_real_attempts_only() {
        let store = crate::store::Store::open(":memory:")
            .await
            .expect("in-memory store must open");
        let (task, msg) = (7i64, 11i64);

        // 一次都没开过 ⇒ 0 / 0（不能造出「试过 1 次」）
        assert_eq!(store.item_wall_stats(task, msg).await.unwrap().0, 0);

        // 第一次 begin ⇒ 1；同一在途尝试重复 begin ⇒ 仍 1
        store.begin_item_wall_attempt(task, msg).await.unwrap();
        assert_eq!(store.item_wall_stats(task, msg).await.unwrap().0, 1);
        store.begin_item_wall_attempt(task, msg).await.unwrap();
        store.begin_item_wall_attempt(task, msg).await.unwrap();
        assert_eq!(
            store.item_wall_stats(task, msg).await.unwrap().0,
            1,
            "BUG-920：同一次在途尝试被重复 begin 不得虚增次数"
        );

        // 结束这次、再开下一次 ⇒ 2（换了一条真实尝试）
        store.end_item_wall_attempt(task, msg).await.unwrap();
        store.begin_item_wall_attempt(task, msg).await.unwrap();
        assert_eq!(
            store.item_wall_stats(task, msg).await.unwrap().0,
            2,
            "BUG-920：结束后再开才是第二次尝试"
        );

        // 未知行不 panic：返回 0/0 让调用方写 `attempts=0` 而不是崩掉
        assert_eq!(store.item_wall_stats(999, 999).await.unwrap(), (0, 0));
    }

    /// ★ BUG-920 牙口四：任务行三件套（`proxyMode` / `proxySource` / `proxyEndpoint`）
    /// 必须同时成立，且**直连时不留下来源标签**。
    ///
    /// 用户原话「仍然不明确 TG 下载是否通过代理，下载弹出中没有任何状态标记」——
    /// 所以 `mode` 必须是**结论**（direct/proxy），不是「未配置」这种要用户再翻译一遍的措辞。
    /// `source` 的价值在于两份代理配置并存时能指出谁胜出；直连时它必须说 `none`，
    /// 而不是留空或继承上一次的标签（否则界面会出现「直连 · 来源=config.json」的矛盾）。
    #[test]
    fn bug920_task_row_carries_proxy_trio() {
        // ① 直连：mode 是结论，endpoint 为 null，source 说 none
        let d = super::transfer_path_json(None, None);
        assert_eq!(d["proxyMode"], "direct", "直连必须是明确结论；实测 {d}");
        assert!(d["proxyEndpoint"].is_null(), "直连没有端点，必须 null；实测 {d}");
        assert_eq!(d["proxySource"], "none", "直连的来源是 none；实测 {d}");

        // 空白值等同未配置（不能因为存了空格就报「有代理」）
        let blank = super::transfer_path_json(Some("   "), Some("download-engine.toml [proxy].url"));
        assert_eq!(blank["proxyMode"], "direct", "空白代理值必须按直连处理；实测 {blank}");
        assert_eq!(blank["proxySource"], "none", "空白值的标签也必须归 none；实测 {blank}");

        // ② 有代理：mode=proxy，source 原样透传，endpoint 脱敏
        let p = super::transfer_path_json(
            Some("socks5://alice:s3cr3t@127.0.0.1:7897"),
            Some("download-engine.toml [proxy].url"),
        );
        assert_eq!(p["proxyMode"], "proxy", "实测 {p}");
        assert_eq!(
            p["proxySource"], "download-engine.toml [proxy].url",
            "来源标签必须原样透传（它就是「哪份配置胜出」的答案）；实测 {p}"
        );
        assert_eq!(
            p["proxyEndpoint"], "socks5://127.0.0.1:7897",
            "端点必须可认（scheme+host+port）但剥掉凭据；实测 {p}"
        );
        let text = p.to_string();
        assert!(
            !text.contains('@') && !text.contains("s3cr3t") && !text.contains("alice"),
            "BUG-920：任务行会进界面/截图，代理凭据绝不可出现；实测 {text}"
        );

        // ③ 有值但标签缺失 ⇒ unknown（不猜成某一份配置：猜错比不报更坏）
        let u = super::transfer_path_json(Some("127.0.0.1:7890"), Some("  "));
        assert_eq!(u["proxyMode"], "proxy", "实测 {u}");
        assert_eq!(u["proxySource"], "unknown", "标签缺失必须如实说 unknown；实测 {u}");
        assert_eq!(u["proxyEndpoint"], "127.0.0.1:7890", "无 scheme 的裸地址要保留；实测 {u}");
    }

    /// ★ BUG-920 牙口五：**行级别**端到端 —— `cache_tasks_payload` 出来的任务行
    /// 必须真的带上三件套（证明注入点在序列化器里，而不是只存在于一个没人调用的 helper）。
    ///
    /// 这条是「helper 测绿了但界面还是看不到」的专门防线：BUG-920 的原始病态就是
    /// 「代理信息只存在于配置里，任务行一个字都没有」，只测 helper 无法排除这层。
    #[tokio::test]
    async fn bug920_task_row_really_carries_proxy_trio_through_payload() {
        // ① 有代理：mode=proxy / source 透传 / endpoint 脱敏（凭据不得出现）
        let dir = scratch_dir("bug920_row_proxy");
        let st = cache_fixture_state_with_proxy(
            &dir,
            Some("socks5://bob:hunter2@127.0.0.1:7897"),
            Some("download-engine.toml [proxy].url"),
        )
        .await;
        enqueue_fixture_task(&st, &[501], None).await;
        // `cache_tasks_payload` 读的是**内存快照**（1s 轮询端点不许碰 SQLite），
        // 所以入队后必须显式刷新一次，否则拿到的 task 是 null（与产品行为无关）。
        st.refresh_cache_tasks().await;
        let p = super::cache_tasks_payload(&st).await;
        let row = &p["task"];
        assert_eq!(row["proxyMode"], "proxy", "任务行必须给结论；实测 {row}");
        assert_eq!(
            row["proxySource"], "download-engine.toml [proxy].url",
            "任务行必须给出「代理来自哪份配置」；实测 {row}"
        );
        assert_eq!(
            row["proxyEndpoint"], "socks5://127.0.0.1:7897",
            "端点要可认（scheme+host+port）但剥掉凭据；实测 {row}"
        );
        let dumped = p.to_string();
        assert!(
            !dumped.contains("hunter2") && !dumped.contains('@'),
            "BUG-920：整个 payload（含 queued/其它字段）都不得带出代理凭据；实测 {dumped}"
        );

        // ② 直连：mode=direct / source=none / endpoint=null（不留任何伪造标签）
        let dir2 = scratch_dir("bug920_row_direct");
        let st2 = cache_fixture_state_with_proxy(&dir2, None, None).await;
        enqueue_fixture_task(&st2, &[601], None).await;
        st2.refresh_cache_tasks().await;
        let p2 = super::cache_tasks_payload(&st2).await;
        assert_eq!(p2["task"]["proxyMode"], "direct", "实测 {}", p2["task"]);
        assert_eq!(p2["task"]["proxySource"], "none", "实测 {}", p2["task"]);
        assert!(
            p2["task"]["proxyEndpoint"].is_null(),
            "直连时端点必须 null，不能留空串让前端两边都要判；实测 {}",
            p2["task"]
        );
    }

    /// BUG-281 判据 2：`strengthen_registered_item` 的组级介绍补填 =
    /// **fill-empty guard**（BUG-054 三态契约）。
    ///
    /// 三态各钉一条：空介绍位补组级正文 / 用户写过的介绍不动 /
    /// 显式清空过的介绍不被 own-caption 路径写回。
    #[tokio::test]
    async fn strengthen_fills_group_desc_only_into_empty_slot_bug281() {
        let dir = scratch_dir("bug281_strengthen_guard");
        let st = cache_fixture_state(
            &dir,
            vec![],
            vec![
                fixture_msg(101, "video", "video/mp4", None, None),
                fixture_msg(102, "video", "video/mp4", Some("自有标题\n自有正文"), None),
                fixture_msg(103, "video", "video/mp4", None, None),
            ],
        )
        .await;
        ensure_message_rows(&st, CACHE_FIXTURE_CHAT, &[101, 102, 103]).await;
        let group = "组级介绍正文";

        // ① 空介绍位（T0 形态：元数据未到位时建的 kind=file、无时长）⇒ 补组级正文。
        let id_empty = st
            .store
            .upsert_media_item(
                "tg",
                &format!("{CACHE_FIXTURE_CHAT}:101"),
                "",
                "file",
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap();
        let row101 = st.store.get_message(CACHE_FIXTURE_CHAT, 101).await.unwrap();
        strengthen_registered_item(&st, id_empty, &row101, "video", 101, false, None, Some(group), None).await;
        assert_eq!(
            st.store
                .get_media_item(id_empty)
                .await
                .unwrap()
                .unwrap()
                .description
                .as_deref(),
            Some(group),
            "空介绍位必须补上组级正文"
        );

        // ② 用户写过的介绍 ⇒ 不动（fill-empty guard）。
        let id_user = st
            .store
            .upsert_media_item(
                "tg",
                &format!("{CACHE_FIXTURE_CHAT}:103"),
                "用户标题",
                "video",
                None,
                None,
                Some(12),
                Some("用户写的介绍"),
            )
            .await
            .unwrap();
        let row103 = st.store.get_message(CACHE_FIXTURE_CHAT, 103).await.unwrap();
        strengthen_registered_item(&st, id_user, &row103, "video", 103, false, None, Some(group), None).await;
        assert_eq!(
            st.store
                .get_media_item(id_user)
                .await
                .unwrap()
                .unwrap()
                .description
                .as_deref(),
            Some("用户写的介绍"),
            "用户写过的介绍不得被组级正文覆盖"
        );

        // ③ 显式清空过的介绍（BUG-054 三态：NULL = 合法意图）⇒ own-caption 路径
        //    保持既有写法（早退不写），清空不被复活。
        let id_cleared = st
            .store
            .upsert_media_item(
                "tg",
                &format!("{CACHE_FIXTURE_CHAT}:102"),
                "自有标题",
                "video",
                None,
                None,
                Some(12),
                None,
            )
            .await
            .unwrap();
        st.store
            .update_media_item(
                id_cleared,
                &crate::media::ItemPatch {
                    description: Some(None),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let row102 = st.store.get_message(CACHE_FIXTURE_CHAT, 102).await.unwrap();
        strengthen_registered_item(&st, id_cleared, &row102, "video", 102, false, None, Some(group), None)
            .await;
        assert!(
            st.store
                .get_media_item(id_cleared)
                .await
                .unwrap()
                .unwrap()
                .description
                .is_none(),
            "显式清空的介绍不得被 strengthen 写回（既有 own-caption 行为原样保留）"
        );
    }

    /// BUG-345：入队请求的 `groupId` 收 **string**（串界修复后的前端形状）也收
    /// **number**（陈旧标签页）——两个形状必须解到同一个 i64。group_id 量级
    /// ~1.4e16 > JS 2^53，只收 number 的旧契约正是活库 62/70 个组键任务被
    /// 舍入污染的上游。
    #[test]
    fn enqueue_group_id_accepts_string_and_number() {
        let from_str: EnqueueCacheReq = serde_json::from_str(
            r#"{"chatId":-1004493170102,"messageIds":[4728],"groupId":"14315949991671397"}"#,
        )
        .expect("string groupId must deserialize");
        assert_eq!(
            from_str.group_id,
            Some(14315949991671397),
            "字符串形态必须精确落到 i64（number 形态在这里就已经丢精度了）"
        );
        let from_num: EnqueueCacheReq = serde_json::from_str(
            r#"{"chatId":-1004493170102,"messageIds":[4728],"groupId":14315949991671396}"#,
        )
        .expect("number groupId must still deserialize");
        assert_eq!(from_num.group_id, Some(14315949991671396));
        let missing: EnqueueCacheReq =
            serde_json::from_str(r#"{"chatId":-1004493170102,"messageIds":[4728]}"#)
                .expect("missing groupId must default");
        assert_eq!(missing.group_id, None);
    }

    /// 调用入队端点并解构为 `(状态码, 任务 JSON)`。
    async fn enqueue_call(
        st: Arc<AppState>,
        req: EnqueueCacheReq,
    ) -> Result<(StatusCode, serde_json::Value), (StatusCode, String)> {
        match enqueue_cache_task(State(st), Json(req)).await {
            Ok(resp) => {
                let resp = resp.into_response();
                let status = resp.status();
                let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20)
                    .await
                    .expect("body must be readable");
                let v: serde_json::Value =
                    serde_json::from_slice(&bytes).expect("body must be JSON");
                Ok((status, v))
            }
            Err(e) => Err((e.status, e.message().to_string())),
        }
    }

    /// 轮询等待某个 `ref` 的条目落地（后台登记协程是异步的）。
    async fn wait_item_id(st: &AppState, ref_key: &str) -> i64 {
        for _ in 0..200 {
            if let Ok(Some(id)) = st.store.item_id_by_ref("tg", ref_key).await {
                return id;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("BUG-248: 入队后最多 5s 内条目必须出现在媒体库（ref={ref_key}）");
    }

    /// 等待某条日志**新增**（失败路径必须留痕，不能静默吞掉）。
    ///
    /// `baseline` 是入队之前的命中条数：等到它增加，才证明**后台那次登记真的跑过**
    /// ——否则用例会被更早一次同名日志蒙混过关。
    async fn wait_log(st: &AppState, needle: &str, baseline: usize) {
        for _ in 0..200 {
            if log_count(st, needle) > baseline {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("BUG-248: 登记失败必须留痕（期待日志含 {needle}）");
    }

    /// 环形日志里含 `needle` 的条数。
    fn log_count(st: &AppState, needle: &str) -> usize {
        st.logs.recent(200).iter().filter(|l| l.contains(needle)).count()
    }

    /// 某个 `ref` 的条目行数（幂等判据）。
    async fn count_rows(st: &AppState, ref_key: &str) -> i64 {
        let mut rows = st
            .store
            .conn
            .query(
                "SELECT COUNT(*) FROM media_item WHERE source = 'tg' AND ref = ?1",
                libsql::params![ref_key.to_string()],
            )
            .await
            .expect("count must run");
        let row = rows.next().await.expect("count row").expect("count row exists");
        row.get(0).expect("count column")
    }

    // ── BUG-129：`addEpisode` 按槽位静默覆盖 ─────────────────────────────
    //
    // 判据（`docs/bugs/BUG-129.md` 方案 B）：槽位已被占用且未传 `overwrite` 时
    // 返回 **409**，且**原条目仍在**。
    //
    // 「原条目仍在」是本测试的**重点**，不是「返回了 409」：先删后报错、或报错前
    // 先动过原条目，都能骗过只断言状态码的测试。所以每条 409 之后都重新读库，
    // 断言槽位仍指向原条目、原行 id 未变、行数未变。

    /// BUG-129 判据：`POST /api/media/series/:id/episodes` 在槽位被占用且
    /// **未传 `overwrite`** 时必须 409，且**原条目仍在**（顶掉 `390` 那个现场的回归）。
    #[tokio::test]
    async fn add_episode_occupied_slot_conflicts_and_keeps_original_bug129() {
        use crate::unavailable::UnavailableClient;

        let store = Store::open(":memory:").await.expect("store");
        let st = Arc::new(AppState::new(
            Arc::new(UnavailableClient::new("test: link down")),
            Config::default(),
            Availability::Unavailable("test".to_string()),
            false,
            store,
        ));
        let sid = st
            .store
            .create_series("剧", None, "series", None, None)
            .await
            .unwrap();
        // 复刻 BUG-129 现场：390 已占住 S1E1，389 随后带着默认 episodeNo(=1) 进来。
        let original = st
            .store
            .upsert_media_item("tg", "v:390", "原条目", "video", None, None, None, None)
            .await
            .unwrap();
        let newcomer = st
            .store
            .upsert_media_item("tg", "v:389", "新条目", "video", None, None, None, None)
            .await
            .unwrap();
        // 第三个独立条目：D22-A④ 起 `media_episode UNIQUE(item_id)` 规定一个条目全局只属
        // 一集，⑤ 的「另一季另一个槽」必须换一条目，否则会撞 item 唯一键而非槽位键。
        let another = st
            .store
            .upsert_media_item("tg", "v:388", "第三条目", "video", None, None, None, None)
            .await
            .unwrap();
        st.store.add_episode(sid, original, 1, 1).await.unwrap();
        let before = st.store.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(before.item_id, original, "前置：S1E1 先归原条目 390");

        // ① 默认槽位 + 未传 overwrite ⇒ 409，且错误信息要告知占用者
        let err = match add_media_episode(
            State(st.clone()),
            Path(sid),
            Json(EpisodeReq {
                item_id: newcomer,
                season: None,
                episode_no: None,
                overwrite: None,
            }),
        )
        .await
        {
            Ok(_) => panic!("BUG-129: 槽位被占用且未传 overwrite 时不得静默覆盖"),
            Err(e) => e,
        };
        assert_eq!(
            err.status,
            StatusCode::CONFLICT,
            "BUG-129 判据：槽位被占用且未传 overwrite 必须是 409"
        );
        assert!(
            err.message().contains(&original.to_string()),
            "409 必须告知占用者是谁（期望含 itemId {original}），实得：{}",
            err.message()
        );

        // ② 判据核心：**原条目仍在**，且原行 id 未变（不是删旧建新）
        let after = st.store.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(
            after.item_id, original,
            "BUG-129 判据：原条目仍在 —— 409 不得伴随任何写入"
        );
        assert_eq!(after.episode_id, before.episode_id, "原行 id 不得改变");
        assert_eq!(
            count_episode_rows(&st, sid).await,
            1,
            "BUG-129 判据：槽位行数不变（顶掉 ≠ 删旧建新）"
        );

        // ③ 显式 `overwrite: true` ⇒ 放行，且**真的**覆盖（否则修复等于把端点焊死）
        let ok = add_media_episode(
            State(st.clone()),
            Path(sid),
            Json(EpisodeReq {
                item_id: newcomer,
                season: None,
                episode_no: None,
                overwrite: Some(true),
            }),
        )
        .await
        .expect("BUG-129: 显式 overwrite 必须放行 —— 修复不能把按槽位写入整个禁掉");
        let resp = ok.into_response();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1 << 20)
            .await
            .expect("body must be readable");
        let v: serde_json::Value = serde_json::from_slice(&body).expect("must be JSON");
        assert!(v["id"].is_i64(), "响应契约仍是 {{\"id\": <episodeId>}}");
        let overwritten = st.store.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(overwritten.item_id, newcomer, "显式覆盖必须生效");
        assert_eq!(overwritten.episode_id, before.episode_id, "覆盖落在同一行（upsert）");

        // ④ 空槽不受影响：BUG-129 的闸只拦「已占用」，不得把正常加入一起拦掉
        //
        // 用 `original`（被 ③ 顶下、此刻**无归属**）而非 `newcomer`：D22-A④ 起
        // `media_episode UNIQUE(item_id)` 规定一个条目全局只属一集，`newcomer` 已在 S1E1。
        let fresh = add_media_episode(
            State(st.clone()),
            Path(sid),
            Json(EpisodeReq {
                item_id: original,
                season: None,
                episode_no: Some(9), // 空槽
                overwrite: None,
            }),
        )
        .await
        .expect("BUG-129: 空槽必须照常写入 —— 闸只拦已占用槽位");
        assert_eq!(fresh.into_response().status(), StatusCode::OK);

        // ⑤ 季参与键：S2E1 是另一个槽，即使 S1E1 被占也不该报冲突。
        //    换用 `another`（独立条目）—— `original` 此刻已归 S1E9，见上条注释。
        let _ = add_media_episode(
            State(st.clone()),
            Path(sid),
            Json(EpisodeReq {
                item_id: another,
                season: Some(2),
                episode_no: Some(1),
                overwrite: None,
            }),
        )
        .await
        .expect("BUG-129: S2E1 未被占用，不得被 S1E1 的占用误判成冲突");
    }

    /// 某剧集某季的分集行数（BUG-129 判据用：顶掉 ≠ 删旧建新）。
    async fn count_episode_rows(st: &AppState, series_id: i64) -> i64 {
        let mut rows = st
            .store
            .conn
            .query(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND season = 1",
                libsql::params![series_id],
            )
            .await
            .expect("count must run");
        let row = rows.next().await.expect("count row").expect("count row exists");
        row.get(0).expect("count column")
    }

    // ── BUG-085：全量端点不再跑那条被丢弃的全表 count ─────────────────────
    //
    // 判据（docs/bugs/BUG-085.md）：`/api/tg/cache/tasks/all` 历史上在返回 `tasks` 之外还会
    // 多算一份 `counts`，而 daemon 侧 `TgTasksPayload`（orig-daemon/src/activity.rs:157-161）
    // 从不反序列化 `counts`——等于每次 5s 轮询白跑一条全表 count。修复把 `counts` 字段连同
    // `count_cache_tasks()` 调用一起砍掉。本测试锁住修复成果：返回体**必须**含 `tasks`、
    // **必须不**含 `counts`（即那条无用查询已消失）。

    /// BUG-085 判据：`list_all_cache_tasks` 的响应必须含 `tasks` 且**不含** `counts`。
    #[tokio::test]
    async fn list_all_cache_tasks_omits_discarded_counts_bug085() {
        let st = crate::state::AppState::new(
            std::sync::Arc::new(crate::unavailable::UnavailableClient::new("bug085")),
            crate::config::Config::default(),
            crate::state::Availability::Unavailable("bug085".to_string()),
            false,
            crate::store::Store::open(":memory:").await.expect("store"),
        );
        let st = std::sync::Arc::new(st);

        // 放一条任务行，证明 `tasks` 仍正常返回（不是把整个接口删了）。
        st.store
            .upsert_message(-1001, 55, Some("t"), Some("video/mp4"), Some(9_000), Some("video".into()), Some(0), None, None, None)
            .await
            .unwrap();
        st.store
            .enqueue_cache_task(-1001, None, "m:-1001:55", &[55], &std::env::temp_dir().to_string_lossy())
            .await
            .unwrap();
        // BUG-375：本端点已改读内存快照 ⇒ 入队后必须由「写者」刷一次，
        // 否则读到的是空快照（这正是新契约：读零 DB，写在写点刷）。
        st.refresh_cache_tasks().await;

        let resp = list_all_cache_tasks(State(st.clone()))
            .await
            .expect("list_all_cache_tasks 必须成功")
            .into_response();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1 << 20)
            .await
            .expect("body must be readable");
        let v: serde_json::Value = serde_json::from_slice(&body).expect("must be JSON");

        assert!(v.get("tasks").is_some(), "BUG-085: 响应必须仍含 tasks 字段");
        assert!(
            v["tasks"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
            "BUG-085: tasks 应有刚入队的任务"
        );
        assert!(
            v.get("counts").is_none(),
            "BUG-085: 被 daemon 丢弃的 counts 字段必须消失（否则仍白跑全表 count）"
        );
    }

    // ── BUG-595 复报（2026-11-03）：归档键钉在任务上，worker 成剧必须优先按它反查 ──
    //
    // 缺陷形态：入队侧把「归入已有剧集」选中的 `source_key` 钉到 `cache_task.series_key`，
    // 但 `IngestCtx::ensure_series` 只按 caption 推导键（`episodic_group_key`）反查，
    // 从不读任务上的归档键 ⇒ 第二季入库（caption 是《…第二季》、常来自另一频道）
    // 推导键必不等于既有剧的键 ⇒「选了 958 却新建 1017，两条标题逐字节相同」（任务 246 实证）。
    //
    // 反向证伪：把 `ensure_series` 开头的 filing-key 分支删掉 ⇒ 第一条断言变红
    //（返回的是新建剧集的 id，不是既有剧的 id）。
    fn cache_task_fixture(
        id: i64,
        chat: i64,
        msg: i64,
        series_key: Option<String>,
    ) -> crate::store::CacheTask {
        crate::store::CacheTask {
            ingest_episode_overrides: None,
            id,
            chat_id: chat,
            group_id: None,
            item_key: format!("m:{chat}:{msg}"),
            message_ids: vec![msg],
            total: 1,
            done: 0,
            status: "running".into(),
            current_id: None,
            error: None,
            created_at: 0,
            updated_at: 0,
            priority: 0,
            title_hint: None,
            series_key,
            series_hint: Some("第二季入场提示".into()),
            ingest_numbering: None,
            ingest_start_no: None,
            ingest_season: Some(2),
            ingest_plan: None,
        }
    }

    #[tokio::test]
    async fn bug595_filing_key_pins_worker_series_selection() {
        let st = std::sync::Arc::new(crate::state::AppState::new(
            std::sync::Arc::new(crate::unavailable::UnavailableClient::new("bug595")),
            crate::config::Config::default(),
            crate::state::Availability::Unavailable("bug595".to_string()),
            false,
            crate::store::Store::open(":memory:").await.expect("store"),
        ));

        // 既有剧集（用户在弹窗里选中的那部；source_key 是它的稳定身份）。
        let existing = st
            .store
            .create_series("有五个姐姐的我", None, "series", None, Some("tg:named:777:某剧"))
            .await
            .expect("seed series");

        // 任务钉了归档键（入队侧 `set_cache_task_series_filing` 的产物）。
        let task = cache_task_fixture(1, 777, 5, Some("tg:named:777:某剧".into()));
        let mut ing = super::IngestCtx::prepare(&st, &task).await;
        let sid = ing.ensure_series(&st).await.expect("series must resolve");
        assert_eq!(
            sid, existing,
            "BUG-595 复报: 归档键必须命中既有剧集，绝不允许按 caption 另建一部同标题剧"
        );

        // 归档键未命中（剧集已被删且无墓碑）⇒ 回退 caption 推导：行为不变（新建）。
        let task2 = cache_task_fixture(2, 777, 6, Some("tg:named:777:不存在的键".into()));
        let mut ing2 = super::IngestCtx::prepare(&st, &task2).await;
        let sid2 = ing2
            .ensure_series(&st)
            .await
            .expect("fallback must still resolve");
        assert_ne!(sid2, existing, "回退路径不得复用别人的剧集");
    }

    /// BUG-1374：手动创建剧集（`source_key IS NULL`）必须可作为缓存入库目标。
    ///
    /// 反向证伪：旧实现入队对手动剧集 422、worker 只按 source_key 反查 ⇒ 本用例必红。
    #[tokio::test]
    async fn bug1374_manual_series_is_valid_filing_target() {
        let dir = scratch_dir("bug1374_manual_series");
        let mut cfg = crate::config::Config::default();
        cfg.download_dir = dir.to_path_buf();
        let st = std::sync::Arc::new(crate::state::AppState::new(
            std::sync::Arc::new(SlowMetaClient {
                meta: std::collections::HashMap::new(),
                delay_ms: 0,
            }),
            cfg,
            crate::state::Availability::Ready,
            false,
            crate::store::Store::open(":memory:").await.expect("store"),
        ));
        pin_download_dir(&st, &dir).await;
        assert!(st.claim_cache_worker(), "门禁初始必须空闲");

        let manual = st
            .store
            .create_series("手动创建的剧", None, "series", None, None)
            .await
            .expect("manual series");
        assert_eq!(
            st.store.series_filing_key(manual).await.unwrap(),
            Some(None),
            "前提：手动剧集没有 source_key"
        );

        // ① 入队：选中的就是这部手动剧集 —— 必须成功（旧实现这里 422）。
        let (status, task_json) = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: 137401,
                message_ids: vec![1],
                group_id: None,
                dir: None,
                title_hint: Some("手动创建的剧".into()),
                series_key: None,
                series_hint: Some("手动创建的剧".into()),
                series_id: Some(manual),
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                landing_rows: Vec::new(),
                photo_targets: None,
                explicit_numbering: false,
                watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect("BUG-1374：手动剧集不得被 422 拒绝");
        assert_eq!(status, StatusCode::OK);
        let task_id = task_json["id"].as_i64().expect("task id");
        let task = st
            .store
            .get_cache_task(task_id)
            .await
            .unwrap()
            .expect("task row");
        assert_eq!(
            task.series_key.as_deref(),
            Some(format!("series-id:{manual}").as_str()),
            "手动剧集必须按 id 钉住目标，不能留空让 worker 按 caption 另建"
        );

        // ② worker：按 id 命中既有手动剧集（不新建同名剧）。
        let mut ing = super::IngestCtx::prepare(&st, &task).await;
        let sid = ing
            .ensure_series(&st)
            .await
            .expect("manual series must resolve by pinned id");
        assert_eq!(sid, manual, "必须归入用户选中的那部手动剧集");

        // ③ 边界：目标在入队后被删 ⇒ 阻断，不按 caption 另建一部同名剧。
        let manual2 = st
            .store
            .create_series("将被删除的手动剧", None, "series", None, None)
            .await
            .unwrap();
        let task2 = cache_task_fixture(2, 137402, 2, Some(format!("series-id:{manual2}")));
        st.store.delete_series(manual2).await.expect("delete target");
        let before = st.store.list_series().await.unwrap().len();
        let mut ing2 = super::IngestCtx::prepare(&st, &task2).await;
        assert!(
            ing2.ensure_series(&st).await.is_none(),
            "已删目标必须阻断，不得回退 caption 新建"
        );
        let after = st.store.list_series().await.unwrap().len();
        assert_eq!(before, after, "阻断后不得新建任何剧集");

        // ④ 失败：不存在的 seriesId 仍在入队侧 404，不静默另建。
        let err = enqueue_call(
            st.clone(),
            EnqueueCacheReq {
                episode_overrides: None,
                chat_id: 137403,
                message_ids: vec![3],
                group_id: None,
                dir: None,
                title_hint: Some("不存在".into()),
                series_key: None,
                series_hint: Some("不存在".into()),
                series_id: Some(999_999),
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: None,
                task_key: None,
                landing_rows: Vec::new(),
                photo_targets: None,
                explicit_numbering: false,
                watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect_err("不存在的剧集 id 必须拒绝");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
    }

    // ── BUG-1204：多选入库里「有的已入库、有的没入库」，判型真源必须是落库 kind ──
    //
    // 缺陷形态：真库 task 457/455 里真视频的 `media_message.media_type=photo`，
    // 真照片的 `media_message.media_type=video`（与 `media_item.kind` 相反）。
    // 旧 `prepare` 逐条读 `meta_kind`：真视频被踢出 `slot_msgs`，真照片被当宿主；
    // 主循环虽按落库 kind 登记，照片却挂不上宿主 ⇒ 游离 item / 媒体库多出剧集。
    // 反向证伪：把 `task_kind_plan` 改回「只读 media_message」，下面两条用例必红。
    fn bug1204_task(id: i64, chat: i64, msgs: Vec<i64>) -> crate::store::CacheTask {
        crate::store::CacheTask {
            ingest_episode_overrides: None,
            id,
            chat_id: chat,
            group_id: None,
            item_key: format!("m:{chat}:bug1204"),
            message_ids: msgs.clone(),
            total: msgs.len() as i64,
            done: 0,
            status: "running".into(),
            current_id: None,
            error: None,
            created_at: 0,
            updated_at: 0,
            priority: 0,
            title_hint: None,
            series_key: None,
            series_hint: None,
            ingest_numbering: None,
            ingest_start_no: None,
            ingest_season: None,
            ingest_plan: None,
        }
    }

    async fn bug1204_state() -> std::sync::Arc<crate::state::AppState> {
        std::sync::Arc::new(crate::state::AppState::new(
            std::sync::Arc::new(crate::unavailable::UnavailableClient::new("bug1204")),
            crate::config::Config::default(),
            crate::state::Availability::Unavailable("bug1204".to_string()),
            false,
            crate::store::Store::open(":memory:")
                .await
                .expect("bug1204 store"),
        ))
    }

    async fn bug1204_seed(
        st: &std::sync::Arc<crate::state::AppState>,
        chat: i64,
        msg: i64,
        media_type: &str,
        mime: &str,
        stored_kind: Option<&str>,
    ) -> i64 {
        st.store
            .upsert_message(
                chat,
                msg,
                None,
                Some(mime),
                None,
                Some(media_type),
                None,
                None,
                None,
                None,
            )
            .await
            .expect("seed message");
        match stored_kind {
            Some(k) => st
                .store
                .upsert_media_item(
                    "tg",
                    &format!("{chat}:{msg}"),
                    "seed",
                    k,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .expect("seed item"),
            None => 0,
        }
    }

    #[tokio::test]
    async fn bug1204_prepare_prefers_stored_kind_over_message_metadata() {
        let st = bug1204_state().await;
        let chat = 120401;
        // 已入库：元数据与落库相反；未入库：只能退回元数据。
        bug1204_seed(&st, chat, 1, "photo", "image/jpeg", Some("video")).await;
        bug1204_seed(&st, chat, 2, "video", "video/mp4", Some("photo")).await;
        bug1204_seed(&st, chat, 3, "video", "video/mp4", None).await;
        bug1204_seed(&st, chat, 4, "photo", "image/jpeg", None).await;

        let task = bug1204_task(1, chat, vec![1, 2, 3, 4]);
        let ing = super::IngestCtx::prepare(&st, &task).await;

        assert_eq!(
            ing.slot_msgs,
            vec![1, 3],
            "落库 video(1) + 未入库 video(3) 才是目标池；元数据 photo(2) 不得顶掉落库 photo"
        );
        assert!(ing.has_video, "落库 video 必须让混编组成立");
        assert_eq!(ing.kinds.get(&1).map(String::as_str), Some("video"));
        assert_eq!(ing.kinds.get(&2).map(String::as_str), Some("photo"));
        assert_eq!(ing.kinds.get(&3).map(String::as_str), Some("video"));
    }

    #[tokio::test]
    async fn bug1204_multi_ingest_photo_follows_selected_series_episode() {
        let st = bug1204_state().await;
        let chat = 120402;
        // 真库 task 455/457 形态：宿主视频的 TG 元数据写成 photo，
        // 照片的 TG 元数据写成 video；落库 kind 才是事实。
        let video_item = bug1204_seed(&st, chat, 11, "photo", "image/jpeg", Some("video")).await;
        let photo_item = bug1204_seed(&st, chat, 12, "video", "video/mp4", Some("photo")).await;
        let sid = st
            .store
            .create_series(
                "BUG-1204 选中剧集",
                None,
                "series",
                None,
                Some("tg:named:bug1204:selected"),
            )
            .await
            .expect("seed series");
        let ep = st
            .store
            .add_episode_ranged(sid, video_item, 1, 6, None)
            .await
            .expect("seed episode");

        let task = bug1204_task(2, chat, vec![11, 12]);
        let mut ing = super::IngestCtx::prepare(&st, &task).await;
        ing.series = Some(sid);
        ing.registered.insert(11, video_item);
        ing.register_slot(&st, 12, photo_item, "photo").await;

        assert_eq!(ing.slot_msgs, vec![11], "宿主必须是落库 video");
        let images = st
            .store
            .list_episode_images(ep)
            .await
            .expect("episode images");
        assert!(
            images.iter().any(|i| i.item_id == photo_item),
            "照片必须挂到选中剧集的宿主分集，不得落成游离 item"
        );
    }

    /// BUG-883：内容类型是**入库动作**的选择项，必须一次贯穿到 `media_item.content_type`。
    /// 牙齿：装回「不写类型」的旧实现必须回读到缺省 `main`，证明回读判据不是恒绿。
    #[tokio::test]
    async fn bug883_ingest_content_type_reaches_media_item() {
        use axum::http::StatusCode;
        let dir = scratch_dir("bug883_content_type");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        let chat = CACHE_FIXTURE_CHAT;

        // ① 枚举校验：全合法值放行、非法值 422、缺省放行。
        for ct in crate::media::ITEM_CONTENT_TYPES {
            assert!(
                super::validate_ingest_content_type(Some(ct)).is_ok(),
                "{ct} 必须是合法入库类型"
            );
        }
        assert_eq!(
            super::validate_ingest_content_type(Some("bogus"))
                .unwrap_err()
                .status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "非法类型必须 422，不静默兜底成 main"
        );
        assert!(super::validate_ingest_content_type(None).is_ok());

        // ② 真实走一次入队（选 PV），回读落库值。
        let msg = 8831;
        let (status, _) = enqueue_call(
            st.clone(),
            super::EnqueueCacheReq {
                episode_overrides: None,
                chat_id: chat,
                message_ids: vec![msg],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: Some("pv".to_string()),
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect("带 PV 的入库请求必须成功");
        assert_eq!(status, StatusCode::OK);
        let id = wait_item_id(&st, &format!("{chat}:{msg}")).await;
        let mut got = String::new();
        for _ in 0..200 {
            if let Some(item) = st.store.get_media_item(id).await.unwrap() {
                got = item.content_type.clone();
                if got == "pv" {
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert_eq!(got, "pv", "入库选 PV ⇒ 落库 content_type 必须是 pv");

        // ③ 反向证伪：旧实现不写类型（apply 传 None）⇒ 回读必须保持缺省 main。
        let msg2 = 8832;
        let (id2, _) = super::register_media_item_t0(&st, chat, msg2, false, None, None, None)
            .await
            .expect("反向夹具必须登记成功");
        super::apply_ingest_content_type(&st, chat, &[msg2], None).await;
        let item2 = st.store.get_media_item(id2).await.unwrap().unwrap();
        assert_eq!(
            item2.content_type, "main",
            "旧实现不写类型时必须保持 main，否则 ② 的回读断言是恒绿"
        );

        // ④ 非法值必须在入队前被拒，且不留条目。
        let err = enqueue_call(
            st.clone(),
            super::EnqueueCacheReq {
                episode_overrides: None,
                chat_id: chat,
                message_ids: vec![8833],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: Some("bogus".to_string()),
                                task_key: None,
                    landing_rows: Vec::new(),
                    photo_targets: None,
                    explicit_numbering: false,
                    watermark_verdicts: std::collections::HashMap::new(),
                },
        )
        .await
        .expect_err("非法类型必须被拒");
        assert_eq!(err.0, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(
            st.store
                .item_id_by_ref("tg", &format!("{chat}:8833"))
                .await
                .unwrap()
                .is_none(),
            "被拒的入库不得产生条目"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-1283（方案 D）：内容类型真源在表，不在编译期常量。
    /// 反向证伪：把校验改回 `ITEM_CONTENT_TYPES`、或把特典设成可播放 ⇒ 本测试必红。
    #[tokio::test]
    async fn bug1283_content_type_table_is_runtime_source_of_truth() {
        use axum::http::StatusCode;
        let dir = scratch_dir("bug1283_content_types");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;

        // ① 种子 7 项；特典默认不可直放（用户 2026-12-05 裁定）。
        let all = st.store.content_types().await.expect("content types");
        assert_eq!(all.len(), 7, "种子必须恰好 7 项内置类型");
        let special = all.iter().find(|x| x.code == "special").expect("special");
        assert!(special.builtin && !special.playable, "特典默认只源浏览");
        assert!(all.iter().all(|x| x.builtin && x.enabled), "内置默认全启用");

        // ② 禁用后写路径 422：真源是表，不是常量。
        assert!(super::validate_ingest_content_type_store(&st, Some("special"))
            .await
            .is_ok());
        st.store
            .update_content_type("special", None, None, None, Some(false))
            .await
            .unwrap();
        let err = super::validate_ingest_content_type_store(&st, Some("special"))
            .await
            .unwrap_err();
        assert_eq!(
            err.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "禁用类型不得写入"
        );
        assert!(
            st.store
                .enabled_content_type_codes()
                .await
                .unwrap()
                .iter()
                .all(|c| c != "special")
        );
        // 存量仍可读：playable 与 enabled 正交。
        assert_eq!(
            st.store.content_type_playable("special").await.unwrap(),
            Some(false)
        );

        // ③ 内置只禁用不删。
        assert_eq!(
            st.store.delete_content_type("main").await.unwrap(),
            crate::media::ContentTypeDeleteResult::Builtin
        );
        assert!(st
            .store
            .content_types()
            .await
            .unwrap()
            .iter()
            .any(|x| x.code == "main"));

        // ④ 自定义可删 + 存量回填 other（番外 = 设置页加一行，零代码）。
        st.store
            .create_content_type("spinoff", "番外", true, 7)
            .await
            .unwrap();
        let item = st
            .store
            .upsert_media_item("tg", "b1283:1", "番外", "video", None, None, None, None)
            .await
            .unwrap();
        st.store
            .conn
            .execute(
                "UPDATE media_item SET content_type='spinoff' WHERE id=?1",
                libsql::params![item],
            )
            .await
            .unwrap();
        assert_eq!(
            st.store.content_type_playable("spinoff").await.unwrap(),
            Some(true)
        );
        assert_eq!(
            st.store.delete_content_type("spinoff").await.unwrap(),
            crate::media::ContentTypeDeleteResult::Deleted
        );
        let got = st.store.get_media_item(item).await.unwrap().unwrap();
        assert_eq!(got.content_type, "other", "删除类型后存量必须回填 other");
        assert_eq!(
            st.store.content_type_playable("spinoff").await.unwrap(),
            None
        );

        // ⑤ 未知 code 按不可直放处理（不得把脏值当可播放）。
        assert_eq!(st.store.content_type_playable("bogus").await.unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-1079/BUG-1080：已入库条目重复提交（`alreadyIngested` 早退分支）时，
    /// 本次选定的 `contentType` 必须覆写落库；且不得新建任务行、不得重下字节。
    ///
    /// 复现用户诉求：一条视频此前被错误写成 main，用户重新选中并选 PT ⇒ 命中
    /// 「已入库」短路 ⇒ 类型应被修正为 pt（此前两个早退分支绕过写入，类型丢失）。
    /// 牙齿：把早退分支的 apply_ingest_content_type 去掉 ⇒ 回读仍是 main ⇒ 本测试必红。
    #[tokio::test]
    async fn bug1079_already_ingested_short_circuit_writes_content_type() {
        let dir = scratch_dir("bug1079_reingest_content_type");
        let st = cache_fixture_state(&dir, vec![], vec![]).await;
        let chat = CACHE_FIXTURE_CHAT;
        let msg = 10791_i64;
        let ref_key = format!("{chat}:{msg}");

        // ① 造一个「已入库且有字节」的条目（claimed_messages 判定 exists+has_bytes）。
        let id = super::register_media_item_t0(&st, chat, msg, false, None, None, None)
            .await
            .expect("T0 登记必须成功")
            .0;
        let fake = dir.join("already.mp4");
        std::fs::write(&fake, b"fake-bytes").unwrap();
        st.store
            .backfill_item_bytes(id, fake.to_str().unwrap(), Some("video"))
            .await
            .expect("回填字节路径必须成功");
        // 初始状态：错误的 main（历史遗留）
        let before = st.store.get_media_item(id).await.unwrap().unwrap().content_type;
        assert_eq!(before, "main", "夹具初始必须是错误的 main");

        // ② 重复入队选 pt ⇒ 命中 alreadyIngested 早退分支。
        let (status, body) = enqueue_call(
            st.clone(),
            super::EnqueueCacheReq {
                episode_overrides: None,
                chat_id: chat,
                message_ids: vec![msg],
                group_id: None,
                dir: None,
                title_hint: None,
                series_key: None,
                series_hint: None,
                series_id: None,
                numbering_mode: None,
                numbering_start: None,
                season_no: None,
                content_type: Some("pt".to_string()),
                task_key: None,
                landing_rows: Vec::new(),
                photo_targets: None,
                explicit_numbering: false,
                watermark_verdicts: std::collections::HashMap::new(),
            },
        )
        .await
        .expect("重复入队必须成功");
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body.get("alreadyIngested").and_then(|v| v.as_bool()), Some(true),
            "已登记且有字节 ⇒ 必须命中 alreadyIngested 短路");

        // ③ 回读：类型被修正为 pt（这是早退分支补写的直接证据）。
        for _ in 0..200 {
            if let Some(item) = st.store.get_media_item(id).await.unwrap() {
                if item.content_type == "pt" {
                    break;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        let after = st.store.get_media_item(id).await.unwrap().unwrap().content_type;
        assert_eq!(after, "pt", "已入库短路必须按本次选择覆写 content_type（BUG-1080）");

        // ④ 零字节重下、零新任务行：条目 id 不变。
        let id2 = st.store.item_id_by_ref("tg", &ref_key).await.unwrap().unwrap();
        assert_eq!(id2, id, "短路不得新建条目（字节未重下）");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

// 内联单页（无外部资源）：浏览器打开 http://127.0.0.1:9877 即可完成
// 登录 / 枚举订阅 / 拉史 / 下载 的全流程调试。
const DEBUG_PAGE: &str = r#"
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>orig-tg 调试控制台</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .sub { color: #888; margin-bottom: 18px; }
  section { border: 1px solid #ddd; border-radius: 8px; padding: 16px; margin-bottom: 20px; }
  section > h2 { font-size: 14px; margin: 0 0 12px; }
  label { display: block; margin-bottom: 8px; }
  input, button { font: inherit; padding: 6px 10px; border-radius: 6px; border: 1px solid #ccc; }
  input { width: 260px; }
  button { cursor: pointer; background: #226fd9; color: #fff; border-color: #226fd9; margin-left: 8px; }
  button.ghost { background: transparent; color: inherit; }
  #status { font-weight: 600; }
  .row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  pre { background: rgba(127,127,127,.12); border-radius: 6px; padding: 10px; overflow: auto; max-height: 320px; }
  .msg { background: rgba(127,127,127,.08); border-radius: 6px; padding: 8px 10px; }
  .msg + .msg { margin-top: 6px; }
  #log { color: #888; font-size: 12px; margin-bottom: 12px; white-space: pre-wrap; }
</style>
</head>
<body>
  <h1>orig-tg 调试控制台</h1>
  <div class="sub">Telegram 频道内容整理 · 独立 sidecar 服务 · REST + 内嵌调试页</div>
  <div id="log"></div>
  <div class="row"><span id="status">——</span><button class="ghost" onclick="refresh()">刷新</button></div>

  <section>
    <h2>登录</h2>
    <div class="row">
      <input id="phone" placeholder="+86 139…" autocomplete="off">
      <button onclick="doStart()">发送验证码</button>
    </div>
    <div class="row" id="codeRow" style="display:none">
      <input id="code" placeholder="验证码" autocomplete="off">
      <button onclick="doCode()">提交验证码</button>
    </div>
    <div class="row" id="pwdRow" style="display:none">
      <input id="password" type="password" placeholder="两步验证密码" autocomplete="off">
      <button onclick="doPassword()">提交密码</button>
    </div>
  </section>

  <section>
    <h2>订阅频道</h2>
    <div class="row"><button onclick="loadDialogs()">枚举订阅频道</button></div>
    <pre id="dialogs">未加载</pre>
  </section>

  <section>
    <h2>频道媒体历史</h2>
    <div class="row">
      <input id="chatId" placeholder="频道 id (Dialogs 中第一列)" autocomplete="off">
      <button onclick="loadMessages()">拉取媒体历史</button>
      <label style="margin:0">条数 <input id="limit" value="50" style="width:70px"></label>
    </div>
    <pre id="messages">未加载</pre>
  </section>

  <section>
    <h2>下载</h2>
    <div class="row">
      <input id="dlChat" placeholder="频道 id" autocomplete="off">
      <input id="dlMsg" placeholder="消息 id" autocomplete="off">
      <input id="dlDir" placeholder="落地目录(留空用默认)" autocomplete="off" style="width:220px">
      <button onclick="doDownload()">下载到本地</button>
    </div>
    <pre id="result">——</pre>
  </section>

<script>
const $ = (s) => document.querySelector(s);
const api = async (path, opts) => {
  log('> ' + path);
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => null);
  log('< ' + r.status + ' ' + (data ? JSON.stringify(data) : r.statusText));
  if (!r.ok) throw new Error((data && data.error) || r.statusText);
  return data;
};
const log = (t) => {
  const d = new Date().toTimeString().slice(0, 8);
  const el = $('#log');
  el.textContent = (el.textContent ? el.textContent + '\n' : '') + d + '  ' + t;
};

async function refresh() {
  try { const v = await api('/api/tg/session'); $('#status').textContent = '会话: ' + v.phase; }
  catch (e) { $('#status').textContent = e.message; }
}
async function doStart() {
  const phone = $('#phone').value.trim();
  await api('/api/tg/start', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ phone }) });
  $('#codeRow').style.display = 'block';
  await refresh();
}
async function doCode() {
  const phone = $('#phone').value.trim(), code = $('#code').value.trim();
  try {
    const r = await api('/api/tg/code', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ phone, code }) });
    if (r.phase === 'PasswordRequired') { $('#pwdRow').style.display = 'block'; }
  } catch (e) { alert(e.message); }
  await refresh();
}
async function doPassword() {
  const phone = $('#phone').value.trim(), password = $('#password').value;
  try { await api('/api/tg/code', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ phone, password }) }); }
  catch (e) { alert(e.message); }
  await refresh();
}
async function loadDialogs() {
  const d = await api('/api/tg/dialogs');
  $('#dialogs').textContent = JSON.stringify(d, null, 2);
}
async function loadMessages() {
  const id = $('#chatId').value.trim(), limit = $('#limit').value.trim() || '50';
  const m = await api('/api/tg/messages/' + id + '?limit=' + limit);
  $('#messages').textContent = JSON.stringify(m, null, 2);
}
async function doDownload() {
  const chat = $('#dlChat').value.trim(), msg = $('#dlMsg').value.trim();
  const dir = $('#dlDir').value.trim();
  const body = dir ? JSON.stringify({ dir }) : '{}';
  const r = await api('/api/tg/download/' + chat + '/' + msg, { method: 'POST', headers: {'Content-Type':'application/json'}, body });
  $('#result').textContent = JSON.stringify(r, null, 2);
}
refresh();
</script>
</body>
</html>
"#;
/// BUG-847 的预算裁决与盘面分类单测（纯函数 + 临时目录，不触网、不启服务）。
#[cfg(test)]
mod proxy_budget_tests {
    use super::budget_verdict;
    use super::scan_proxy_usage;
    use super::BudgetVerdict;

    #[test]
    fn verdict_prefers_eviction_when_finished_dominates() {
        // 预算 100：成品 70 + 在途 40 ⇒ 成品占大头，逐旧有意义。
        assert_eq!(budget_verdict(70, 40, 100), BudgetVerdict::EvictThenBake);
        // 成品 30 + 在途 80 ⇒ 在途占大头，再开只会把在途堆得更高。
        assert_eq!(budget_verdict(30, 80, 100), BudgetVerdict::Deny);
        // 刚好压线不算超。
        assert_eq!(budget_verdict(60, 40, 100), BudgetVerdict::Ok);
        // 回归守卫：**在途单独超预算**（旧实现只数成品 ⇒ 这里曾经恒 Ok）。
        assert_eq!(budget_verdict(0, 101, 100), BudgetVerdict::Deny);
        // 成品为 0 且正好压线 ⇒ Ok（不是 Deny，避免把正常状态判成不可烤）。
        assert_eq!(budget_verdict(0, 100, 100), BudgetVerdict::Ok);
    }

    #[test]
    fn scan_separates_finished_from_inflight() {
        let dir = std::env::temp_dir().join(format!("orig847-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.mp4"), vec![0u8; 300]).unwrap();
        std::fs::write(dir.join("b.mp4.part"), vec![0u8; 500]).unwrap();
        std::fs::write(dir.join("c.txt"), vec![0u8; 7]).unwrap();
        let u = scan_proxy_usage(&dir, 1024);
        assert_eq!(u.finished_bytes, 300, "成品只数 *.mp4");
        assert_eq!(u.finished_files, 1);
        assert_eq!(u.inflight_disk_bytes, 500, ".part 必须计入在途");
        assert_eq!(u.inflight_files, 1);
        assert_eq!(u.total_bytes(), 800);
        // 刚写出的成品落在 15 分钟守卫内 ⇒ 可逐出字节为 0（不是 300）。
        assert_eq!(u.evictable_bytes, 0, "新手护期内不得算作可回收");
        let _ = std::fs::remove_dir_all(&dir);
    }

}

#[cfg(test)]
mod ohc_route_tests {
    use super::*;

    #[test]
    fn ohc_id_rejects_traversal_and_accepts_uuid_shape() {
        assert!(validate_ohc_id("9c3a863c-3c9d-4ea6-a4c2-bb13ea47c6f0").is_ok());
        assert!(validate_ohc_id("abc_def-123").is_ok());
        for bad in ["../secret", "a/b", "..", "", "a b", "a\\b"] {
            assert!(validate_ohc_id(bad).is_err(), "id 必须拒绝 {bad:?}");
        }
    }

    #[test]
    fn schema3_meta_never_exposes_business_fields() {
        let mut a = crate::ohc::OhcItem::default();
        a.payload = b"clip-a".to_vec();
        a.season = 1;
        a.episode_no = 6;
        a.playable = 1;
        a.seekable = 1;
        let bytes = crate::ohc::build_ohc_bytes(&[a]).unwrap();
        let c = crate::ohc::parse_ohc_bytes(&bytes).unwrap();
        let meta = ohc_meta_json_schema3("test-id", &c);
        let obj = meta.as_object().unwrap();
        for key in ["title", "source", "note", "file", "createdAt", "created_at"] {
            assert!(!obj.contains_key(key), "schema=3 meta 不得返回 {key}");
        }
        assert_eq!(obj.get("schema"), Some(&serde_json::json!(3)));
        let item = meta["items"][0].as_object().unwrap();
        for key in ["title", "source", "note", "file"] {
            assert!(!item.contains_key(key), "schema=3 item 不得返回 {key}");
        }
        assert_eq!(item.get("episode"), Some(&serde_json::json!(6)));
        assert_eq!(item.get("playable"), Some(&serde_json::json!(true)));
    }

    #[test]
    fn schema3_record_mappers_do_not_guess() {
        assert_eq!(ohc_container(""), 0);
        assert_eq!(ohc_container("mov,mp4,m4a"), 1);
        assert_eq!(ohc_container("matroska,webm"), 3);
        assert_eq!(ohc_video_codec("h264"), 1);
        assert_eq!(ohc_video_codec("hev1"), 2);
        assert_eq!(ohc_video_codec("av1"), 4);
        assert_eq!(ohc_video_codec("mpeg4"), 5);
        assert_eq!(ohc_audio_codec(None), 0);
        assert_eq!(ohc_audio_codec(Some("dts")), 7);
        assert_eq!(ohc_audio_risk(Some("ac3")), 2);
        assert_eq!(ohc_audio_risk(Some("dts")), 3);
        assert_eq!(ohc_audio_risk(None), 0);
        assert_eq!(ohc_seekable(b"xxmoovxxmdatxx", 1), 1);
        assert_eq!(ohc_seekable(b"xxmdatxxmoovxx", 1), 0);
        assert_eq!(ohc_seekable(b"xxmoovxxmdatxx", 2), 0);
    }
}

// ---- BUG-1230：水印候选时间判据单测 ----
#[cfg(test)]
mod watermark_candidate_tests {
    use super::*;

    /// BUG-1373：按源判定只写确定态 1/2；0/非法/缺失一律不写（保持未标注）。
    #[test]
    fn ingest_source_verdict_writes_only_determinate_bug1373() {
        use std::collections::HashMap;
        let mut m = HashMap::new();
        m.insert("11".to_string(), 2);
        m.insert("12".to_string(), 1);
        m.insert("13".to_string(), 0);
        m.insert("14".to_string(), 3);
        assert_eq!(ingest_source_verdict(&m, 11), Some(2));
        assert_eq!(ingest_source_verdict(&m, 12), Some(1));
        assert_eq!(ingest_source_verdict(&m, 13), None);
        assert_eq!(ingest_source_verdict(&m, 14), None);
        assert_eq!(ingest_source_verdict(&m, 99), None); // 未探测的源不写
        let empty: HashMap<String, i64> = HashMap::new();
        assert_eq!(ingest_source_verdict(&empty, 11), None);
    }

    #[test]
    fn probe_mark_verdict_combines_list_states_bug1373() {
        use crate::media::{
            WATERMARK_VERDICT_DIRTY, WATERMARK_VERDICT_ORIGINAL, WATERMARK_VERDICT_UNKNOWN,
        };
        // OCR 不可用/无帧 ⇒ 未标注(0)，绝不冒充官方。
        assert_eq!(probe_mark_verdict(&[], false), WATERMARK_VERDICT_UNKNOWN);
        assert_eq!(probe_mark_verdict(&["white"], false), WATERMARK_VERDICT_UNKNOWN);
        // 全白（非空且全部白名单）⇒ 官方(1)。
        assert_eq!(probe_mark_verdict(&["white"], true), WATERMARK_VERDICT_ORIGINAL);
        assert_eq!(
            probe_mark_verdict(&["white", "white"], true),
            WATERMARK_VERDICT_ORIGINAL
        );
        // 有黑（含黑+白）⇒ 污染(2)。
        assert_eq!(probe_mark_verdict(&["black"], true), WATERMARK_VERDICT_DIRTY);
        assert_eq!(
            probe_mark_verdict(&["black", "white"], true),
            WATERMARK_VERDICT_DIRTY
        );
        // 白+未知 / 仅未知 / 中间态 / 无识别文字 ⇒ 未定(0)。
        assert_eq!(
            probe_mark_verdict(&["white", "new"], true),
            WATERMARK_VERDICT_UNKNOWN
        );
        assert_eq!(probe_mark_verdict(&["new"], true), WATERMARK_VERDICT_UNKNOWN);
        assert_eq!(
            probe_mark_verdict(&["white", "middle"], true),
            WATERMARK_VERDICT_UNKNOWN
        );
        assert_eq!(probe_mark_verdict(&[], true), WATERMARK_VERDICT_UNKNOWN);
    }

    #[test]
    fn span_from_indices_uses_manifest_interval() {
        // 第 0 格 t=0、第 9 格 t=90（interval=10）。
        let span = watermark_span(&[0, 1, 2, 9], 10, 10).unwrap();
        assert_eq!(span.first_t, 0);
        assert_eq!(span.last_t, 90);
        assert_eq!(span.span_sec, 90);
        assert!((span.coverage - 0.4).abs() < 1e-9);
    }

    #[test]
    fn long_lasting_watermark_is_admitted() {
        let all: Vec<u32> = (0..10).collect();
        let span = watermark_span(&all, 10, 10).unwrap();
        assert_eq!(span.span_sec, 90);
        assert!((span.coverage - 1.0).abs() < 1e-9);
        assert!(watermark_candidate_admits(&span, "第三方水印"));
    }

    #[test]
    fn short_subtitle_is_excluded_by_low_coverage() {
        // 片尾滚动字只在第 5 格出现：span=0、coverage=0.1 ⇒ 排除。
        let span = watermark_span(&[5], 10, 10).unwrap();
        assert_eq!(span.span_sec, 0);
        assert!(!watermark_candidate_admits(&span, "字幕文字"));
    }

    #[test]
    fn sparse_long_text_is_admitted_by_span_and_hits_a() {
        // A 裁定：跨 90s 且命中 4 帧（>=2）⇒ 准入，不再看 coverage 0.4。
        let span = watermark_span(&[0, 1, 2, 9], 10, 10).unwrap();
        assert!(watermark_candidate_admits(&span, "稀疏文字"));
    }

    #[test]
    fn two_hits_over_span_admit_a() {
        // 真实样本：5 帧命中跨 920s ⇒ 准入；两帧跨 30s 是边界。
        let span = watermark_span(&[0, 26, 29, 90, 92], 10, 100).unwrap();
        assert_eq!(span.frame_count, 5);
        assert_eq!(span.span_sec, 920);
        assert!(watermark_candidate_admits(&span, "yeguodj.com"));
        let edge = watermark_span(&[0, 3], 10, 100).unwrap();
        assert_eq!(edge.span_sec, 30);
        assert!(watermark_candidate_admits(&edge, "水印"));
    }

    #[test]
    fn single_frame_subtitle_is_excluded_by_hits_a() {
        // 单帧字幕：命中 1 帧 < MIN_HITS ⇒ 排除（即使文字很长）。
        let span = watermark_span(&[5], 10, 10).unwrap();
        assert_eq!(span.frame_count, 1);
        assert!(!watermark_candidate_admits(&span, "字幕文字"));
    }

    #[test]
    fn ocr_text_variants_merge_into_one_cluster_a() {
        // 同一水印的 OCR 变体必须归并，否则各自成单帧簇永远准不进。
        assert!(watermark_text_similar("yeguodj.com", "yeguodpcom"));
        assert!(watermark_text_similar("yeguodj.com", "yeguodj."));
        assert!(watermark_text_similar("野栗短剧", "野栗天茸剧"));
        // 不同水印不得误并。
        assert!(!watermark_text_similar("HUANGHUO.TV", "yeguodj.com"));
        assert!(!watermark_text_similar("野栗短剧", "HUANGHUO.TV"));
    }

    #[test]
    fn one_char_noise_is_excluded() {
        let all: Vec<u32> = (0..10).collect();
        let span = watermark_span(&all, 10, 10).unwrap();
        assert!(!watermark_candidate_admits(&span, "字"));
    }

    #[test]
    fn invalid_inputs_yield_no_span() {
        assert!(watermark_span(&[], 10, 10).is_none());
        assert!(watermark_span(&[0], 10, 0).is_none());
        assert!(watermark_span(&[0], 0, 10).is_none());
    }

    /// BUG-1377：人工文字裁剪后必须是可见证据，纯空白/纯标点不得落库。
    #[test]
    fn normalize_manual_candidate_text_keeps_visible_text_only_bug1377() {
        assert_eq!(
            normalize_manual_candidate_text("  xunse.org  ").as_deref(),
            Some("xunse.org")
        );
        assert_eq!(normalize_manual_candidate_text("   "), None);
        assert_eq!(normalize_manual_candidate_text("...!!!"), None);
        assert_eq!(normalize_manual_candidate_text("黄豆短剧").as_deref(), Some("黄豆短剧"));
    }

    /// BUG-1377：0–100 有限数才可作为人工可信度；越界/NaN/Infinity 一律拒收。
    #[test]
    fn normalize_manual_confidence_rejects_invalid_numbers_bug1377() {
        assert_eq!(normalize_manual_confidence(0.0), Some(0.0));
        assert_eq!(normalize_manual_confidence(95.5), Some(95.5));
        assert_eq!(normalize_manual_confidence(100.0), Some(100.0));
        assert_eq!(normalize_manual_confidence(-0.1), None);
        assert_eq!(normalize_manual_confidence(100.1), None);
        assert_eq!(normalize_manual_confidence(f64::NAN), None);
        assert_eq!(normalize_manual_confidence(f64::INFINITY), None);
    }

    /// BUG-1377：归一化判重必须排除自身，且大小写折叠后命中同一候选。
    #[test]
    fn duplicate_manual_candidate_folds_text_and_skips_self_bug1377() {
        let rows = vec![
            (1_i64, "XUNSE.ORG".to_string()),
            (2_i64, "hddj33.com".to_string()),
        ];
        assert_eq!(duplicate_manual_candidate_id(&rows, " xunse.org ", None), Some(1));
        assert_eq!(duplicate_manual_candidate_id(&rows, "xunse.org", Some(1)), None);
        assert_eq!(duplicate_manual_candidate_id(&rows, "hddj41.com", None), None);
        assert_eq!(duplicate_manual_candidate_id(&rows, "   ", None), None);
    }

    fn hit_at(frame: u32, text: &str, x: i64, y: i64) -> WatermarkOcrHit {
        WatermarkOcrHit {
            frame_index: frame,
            text: text.to_string(),
            bbox_x: x,
            bbox_y: y,
            bbox_w: 73,
            bbox_h: 15,
            confidence: Some(0.9),
        }
    }

    fn hit(frame: u32, text: &str) -> WatermarkOcrHit {
        hit_at(frame, text, 9, 193 + i64::from(frame) * 216)
    }

    #[test]
    fn ocr_hits_cluster_by_text_and_quantized_position() {
        let clusters = cluster_watermark_hits(
            vec![
                hit(0, "site.example"),
                hit(2, "site.example"),
                hit(2, "site.example"),
                hit(4, "site.example"),
            ],
            1,
            384,
            216,
        );
        assert_eq!(clusters.len(), 1);
        assert_eq!(clusters[0].frame_indices, vec![0, 2, 4]);
        assert_eq!(clusters[0].bbox_x, 8);
        assert_eq!(clusters[0].bbox_y, 192);
        let span = watermark_span(&clusters[0].frame_indices, 15, 5).unwrap();
        assert!(watermark_candidate_admits(&span, &clusters[0].text));
    }

    #[test]
    fn ocr_cluster_filters_short_text() {
        let clusters = cluster_watermark_hits(vec![hit(0, "A"), hit(1, "B")], 1, 384, 216);
        assert!(clusters.is_empty());
    }

    #[test]
    fn ocr_hits_cluster_across_sprite_tile_origins() {
        let hits = (0..8)
            .map(|f| {
                let (col, row) = (f % 4, f / 4);
                hit_at(f, "site.example", 12 + i64::from(col) * 384, 30 + i64::from(row) * 216)
            })
            .collect();
        let clusters = cluster_watermark_hits(hits, 4, 384, 216);
        assert_eq!(clusters.len(), 1);
        assert_eq!(clusters[0].frame_indices, vec![0, 1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(clusters[0].bbox_x, 8);
        assert_eq!(clusters[0].bbox_y, 24);
    }
}
