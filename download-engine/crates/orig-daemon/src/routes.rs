//! HTTP 路由：对齐 orig-hub `internal/core/api.go` + `api_test.go` 的真实 REST 契约。
//!
//! 端点：
//!   GET  /health                        -> {"status","version","build","startedAt"} (token 配置后也需鉴权)
//!   GET  /api/downloads                 -> [DownloadStatus]
//!   POST /api/downloads                 -> {"id":"..."}              (201)
//!        body: {"url","output_path"?,"filename"?,"mirrors"?,"headers"?}
//!   GET  /api/downloads/:id             -> DownloadStatus            (404 若不存在)
//!   POST /api/downloads/:id             -> body {"action":"pause|resume|cancel|retry|prefer|unprefer"}（BUG-929）
//!   DELETE /api/downloads/:id           -> {"status":"deleted","id":"..."}
//!   GET  /api/events                    -> SSE 实时进度（REST+SSE 设计；原 Go 端由 Wails 轮询，此处补充）
//!   GET  /api/activity                  -> 传输中聚合视图（只读，见 `activity.rs`）
//!   GET  /api/files                     -> {roots, files:[FileFact]}（受管下载根成品，BUG-299 M2-T00a）
//!   DELETE /api/files                   -> body {"path":"<abs>"}（受管根边界守卫；404 不存在 / 403 根外）
//!   GET  /api/fs/dirs?path=...          -> {path, parent, entries, roots}（只读目录浏览，BUG-323 缺陷③）
//!
//! 下载流程：parse_url → probe(取总大小) → create_sources(一组 Source) →
//! 用 `BlockMap` + `Task` 调度（见 `orig_core::engine`）。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State, Json};
use axum::http::{StatusCode, header::AUTHORIZATION};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures::StreamExt;
use serde::Deserialize;
use serde_json;
use tokio_stream::wrappers::BroadcastStream;
use uuid::Uuid;

use orig_core::engine::Task;
use orig_core::protocol::{DownloadConfig, Metadata, ParsedUrl, Protocol, SseEvent};
use crate::activity::{self, ActivityQuery, ActivitySnapshot};
use crate::config::{resolve_output, resolve_output_classified};
use crate::fsbrowse;
use crate::files;
use crate::state::{log_dir, AppState, DownloadTask};
use crate::status::DownloadStatus;
use crate::task_store::{
    EngineTaskRecord, ST_CANCELLED, ST_COMPLETED, ST_DOWNLOADING, ST_ERROR, ST_INTERRUPTED,
    ST_PAUSED, ST_RESOLVING,
};

// ---- 请求结构 ----

/// BUG-1327：新建任务前的目标路径预检请求。
/// 用与 `add` 相同的落点解析规则，回答「目标是否已存在、将落到哪、若不覆盖会改成什么」。
#[derive(Deserialize, Clone)]
pub struct ProbePathReq {
    pub filename: String,
    #[serde(default)]
    pub output_path: Option<String>,
    #[serde(default)]
    pub classify: Option<bool>,
}

#[derive(Deserialize, Clone)]
pub struct AddReq {
    pub url: String,
    #[serde(default)]
    pub output_path: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub mirrors: Vec<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    /// 多网卡分流配置（可选）：{"primary_weight":1,"secondaries":{"网卡名":2}}
    #[serde(default)]
    pub interfaces: Option<orig_net::InterfaceSpec>,
    /// 自动分类（R3）：true=强制开启 / false=强制关闭 / None=用配置默认。
    #[serde(default)]
    pub classify: Option<bool>,
    /// 覆盖下载：目标文件已存在时先删除再重新下载（默认 false）。
    #[serde(default)]
    pub overwrite: bool,
    /// 本次下载的代理配置（可选）：缺省用 daemon 配置 [proxy] 段；
    /// 传 {mode:"direct"} 强制直连，{mode:"custom",url:"http://..."} 指定代理。
    #[serde(default)]
    pub proxy: Option<orig_core::protocol::ProxyConfig>,
    /// 加速源覆盖（BUG-992）：单任务对全局加速开关的覆盖。
    /// `None`=跟随全局、`Some(true)`=强制开（即便全局关）、`Some(false)`=强制关。
    #[serde(default)]
    pub accel: Option<bool>,
    /// 加速源子集（BUG-992）：非 `None` 时把加速前缀限定到所选 id 列表
    /// （多选 = **限定候选集**，不是并发 N 路）。id 即 `/api/config/resolver`
    /// 的 `sources[].id`（= 前缀本身）。
    #[serde(default)]
    pub accel_sources: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub struct ActionReq {
    pub action: String,
}

/// 把弹窗选中的加速源 id 存成 JSON 串（SQLite 列无数组类型，保持单值）。
fn accel_sources_json(sources: Option<&[String]>) -> Option<String> {
    sources.map(|v| serde_json::to_string(v).unwrap_or_else(|_| "[]".to_string()))
}

/// 读回加速源 id；坏 JSON 当「未限定」，不让一条脏记录把重试整个堵死。
fn accel_sources_from_json(raw: Option<&str>) -> Option<Vec<String>> {
    raw.and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
}

/// 通用能力消费 + CDN 改写：候选源由 `capabilities("resolver")` 收集，
/// 执行路径仍是纯 Rust；任何探测失败返回 `base` 原串（BUG-806 回退牙齿）。
async fn resolve_task_url(
    st: &Arc<AppState>,
    base: &str,
    accel: Option<bool>,
    accel_sources: Option<&[String]>,
) -> String {
    let resolver_root = crate::state::tg_data_dir().join("plugins");
    let registry = crate::plugins::PluginRegistry::open(&resolver_root);
    let contributions = registry.capabilities("resolver");
    let plugin_sources: Vec<serde_json::Value> = contributions
        .iter()
        .map(|c| c.data.clone())
        .collect();
    let plugin_prefixes: Vec<String> = plugin_sources
        .iter()
        .flat_map(|c| {
            c.get("sources")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
                .filter_map(|s| s.get("prefix").and_then(|v| v.as_str()).map(str::to_string))
        })
        .collect();
    let cfg_resolver = st.cfg().resolver.clone();
    let selected_prefixes = resolve_accel_prefixes(
        accel_sources,
        &cfg_resolver.mirror_prefixes,
        &plugin_sources,
    );
    let effective = crate::resolver::effective_mirror_source(
        &cfg_resolver,
        accel,
        selected_prefixes.as_deref(),
        &plugin_prefixes,
    );
    crate::resolver::resolve_url(st, base, &effective)
        .await
        .unwrap_or_else(|| base.to_string())
}

/// 重试时的 URL 语义：从**用户原始 URL**派生 CDN 候选；探测失败落到
/// yt-dlp 直连（不是上次那条可能已过期的 CDN URL）。老记录没有 source_url，
/// 保持原 `url` 不动，避免给存量任务凭空造一个镜像套镜像的候选。
fn retry_url_candidates(rec: &EngineTaskRecord) -> Option<(String, String)> {
    let source = rec.source_url.as_deref()?;
    let fallback = rec.direct_url.as_deref().unwrap_or(&rec.url);
    Some((source.to_string(), fallback.to_string()))
}

// ---- 鉴权中间件（对齐 Go 的 ServeHTTP：Bearer token；配置后所有路由含 /health 均须鉴权） ----

async fn auth_middleware(
    State(state): State<Arc<AppState>>,
    req: axum::extract::Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let token = state.cfg().token.clone();
    if let Some(token) = token {
        let header_ok = req
            .headers()
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|a| a.strip_prefix("Bearer "))
            .map(|t| t == token)
            .unwrap_or(false);
        // 浏览器 EventSource 无法带自定义头，SSE 经 `?token=` 透传鉴权。
        let query_ok = query_token_matches(req.uri().query(), &token);
        if !header_ok && !query_ok {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }
    Ok(next.run(req).await)
}

/// 从查询串中匹配 `?token=<secret>`（仅用于 SSE 等不能带 Authorization 头的场景）。
fn query_token_matches(query: Option<&str>, token: &str) -> bool {
    let Some(q) = query else { return false };
    for pair in q.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == "token" && v == token {
            return true;
        }
    }
    false
}

// ---- 路由处理 ----

/// 本二进制的提交标识（`build.rs` 注入；取不到 git 时为 `unknown`）。
const BUILD_COMMIT: &str = match option_env!("ORIG_BUILD_COMMIT") {
    Some(v) => v,
    None => "unknown",
};

/// 进程启动时刻（wall clock，unix ms）。由 `main()` 在最早的时机写入。
///
/// 用途：壳拿「这个时刻」与「daemon.exe 的 mtime」比较 —— **exe 比进程新**就说明
/// 磁盘上已经换成新编译的二进制，而正在跑的还是旧的（常驻场景下必然发生）。
/// 这条判据与 git 无关，未提交的本地重编译也能抓到。
pub static STARTED_AT_MS: OnceLock<u64> = OnceLock::new();

/// 记录进程启动时刻（幂等；重复调用只保留第一次）。
pub fn mark_started() {
    STARTED_AT_MS.get_or_init(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    });
}

/// `GET /health` —— 存活 + **身份**。
///
/// 原先只回 `{"status":"ok"}`，于是壳只能判断「活着」，判断不了「活的是不是我要的
/// 那一版」（2026-11-02 常驻引擎后暴露：旧进程会被无限复用，界面与引擎契约不一致
/// 时没有任何可诊断的线索）。现在带三个字段：
/// - `version`：`CARGO_PKG_VERSION`
/// - `build`：提交号（`unknown` = 不可判定）
/// - `startedAt`：进程启动时刻，供壳与 exe mtime 比较
///
/// **保持向后兼容**：老壳只读 `status`，多出的字段不影响它；新壳读不到这些字段
/// 时按「不可判定」处理，不阻断。
async fn health() -> impl IntoResponse {
    axum::Json(serde_json::json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "build": BUILD_COMMIT,
        "startedAt": STARTED_AT_MS.get().copied().unwrap_or(0),
    }))
}

/// `GET /api/media/library/status` —— daemon 自有媒体库状态（BUG-805，D2-A → D2-B）。
///
/// 这是**诊断端点**，不是资料库消费端点。D2-A 阶段它用一组恒 false 的哨兵防止
/// 「提前宣布切流完成」；D2-B 之后 `/api/media/*` 已由 daemon 注册、前端基址已切
/// `daemonBase()`，那些常量就成了**假红**。现在 `serving` / `trafficOwner` 由
/// `state.media_state` 这一**可证伪的注册事实**决定，`migrated` / `schemaComplete`
/// 由库自身结构决定；两者都不许靠常量冒充。
///
/// 前端基址是否真打到 daemon，不由本端点自证：由构建产物、静态门禁与 S2
/// 「kill orig-tg 后 `GET /api/media/series` 仍 200」共同守。本端点只报注册权。
///
/// 可用性契约（用户 2026-11-06 裁定）：库没打开就如实 503 + 原因，
/// 绝不回一个「看起来可用」的空状态。
async fn media_library_status(State(state): State<Arc<AppState>>) -> Response {
    let Some(store) = state.media_store.as_ref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({
                "opened": false,
                "migrated": false,
                "cutover": false,
                "serving": false,
                "schemaComplete": false,
                "trafficOwner": "none",
                "reason": "media store not opened; /api/media/* not registered on daemon",
            })),
        )
            .into_response();
    };
    match store.status(state.media_state.is_some()).await {
        Ok(s) => axum::Json(serde_json::json!({
            "opened": s.opened,
            "migrated": s.migrated,
            "cutover": s.cutover,
            "serving": s.serving,
            "schemaComplete": s.schema_complete,
            "dbPath": s.db_path,
            "tables": s.tables,
            "missingTables": s.missing_tables,
            "totalRows": s.total_rows,
            "trafficOwner": s.traffic_owner,
        }))
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({
                "opened": true,
                "cutover": false,
                "serving": false,
                "trafficOwner": "none",
                "error": e.to_string(),
            })),
        )
            .into_response(),
    }
}

/// 同名文件自动重命名的候选：`name (1).ext` / `name (2).ext` … 直到磁盘上不存在。
///
/// 只在「原路径**已存在**」时调用（见 [`add`] 的完整度检测分支）；语义是「给冲突文件
/// 找一个空位」，**不**判断原路径本身是否存在。无扩展名时退化为 `name (1)`。
/// 抽成独立函数是为了可测（T08⑤ 回归夹具：同名 `(1)`），逻辑与内联版逐字一致。
async fn next_free_path(output: &std::path::Path) -> std::path::PathBuf {
    let parent = output.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = output
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "download".to_string());
    let ext = output
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut idx = 1;
    loop {
        let candidate = if ext.is_empty() {
            parent.join(format!("{stem} ({idx})"))
        } else {
            parent.join(format!("{stem} ({idx}).{ext}"))
        };
        if tokio::fs::metadata(&candidate).await.is_err() {
            break candidate;
        }
        idx += 1;
    }
}

/// 跑一个任务，并在结束时把**终态**写进持久化层（BUG-319）。
///
/// `POST /api/downloads/:id/retry` — 终态/中断行的重试（BUG-322）。
///
/// **来源无关是本端点的设计前提**：它不认识任何一个协议，只从记录里取出 `url`，
/// 交给 `probe_url` 由 Registry 按 scheme 找到协议 —— 新增协议（未来的第 N 个
/// 来源）注册进 Registry 即自动获得重试能力，本端点零改动。它是 download 侧
/// 的动作，与 TG 侧的 `/api/cache/tasks/:id/retry` 同构（各侧自持命名空间）。
///
/// 与 `POST .../:id` + body `{"action":"pause|resume|cancel"}` 分开的理由不是命名洁癖：
/// pause/resume/cancel 作用于**内存里的活体句柄**（句柄没了就没得做），retry
/// 作用于**记录**（句柄没了才轮到它）。操作对象不同，404 的语义也不同（前者
/// 「没有活体」、后者「没有记录」），混进同一个 `action` 会让调用方分不清
/// 自己拿到的 404 是哪一种。
async fn retry_one(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    // 还在内存里 ⇒ 它有句柄、能被 pause/resume，重试是重复入队，不做。
    if st.tasks.lock().await.contains_key(&id) {
        return (
            StatusCode::CONFLICT,
            axum::Json(serde_json::json!({"error": "task is live", "id": id})),
        )
            .into_response();
    }
    let rec = match &st.task_store {
        Some(store) => store.get(&id).await,
        None => None,
    };
    let rec = match rec {
        Some(r) => r,
        None => {
            return (
                StatusCode::NOT_FOUND,
                axum::Json(serde_json::json!({"error": "no such record", "id": id})),
            )
                .into_response()
        }
    };
    // 只接受「停在那儿了」的行。completed 不重试：落盘路径不重命名（见
    // `requeue` 的注释），重试一个已完成的文件只会覆盖它自己，那是噪音不是能力。
    if !matches!(
        rec.status.as_str(),
        crate::task_store::ST_INTERRUPTED
            | crate::task_store::ST_ERROR
            | crate::task_store::ST_CANCELLED
    ) {
        return (
            StatusCode::CONFLICT,
            axum::Json(serde_json::json!({"error": "not retryable", "status": rec.status})),
        )
            .into_response();
    }
    // BUG-1221：目标状态与清旧错误交给 requeue 一次落库；这里不再二次写
    // downloading（旧写法会覆盖任务刚写入的失败终态，留下没活体的假「下载中」）。
    if let Err(e) = requeue(&st, &rec, crate::task_store::ST_DOWNLOADING, true).await {
        return (
            StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({"error": "retry failed", "detail": e})),
        )
            .into_response();
    }
    // `resume: false` 不是冗余：引擎无真续传（每次 offset 0 起），必须让调用方
    // 知道「重试 = 整任务重跑」，否则 UI 会把这个词渲染成「从断点继续」。
    (
        StatusCode::OK,
        axum::Json(serde_json::json!({"status": "retrying", "id": id, "resume": false})),
    )
        .into_response()
}

/// BUG-1325：`POST /api/downloads/:id/redownload` — 重新下载。
///
/// 与 retry_one 正交：retry 复活同一任务并靠长度/身份票续传；redownload 明确
/// **作废旧字节与身份票**，同 URL 从头重下，供损坏文件（如 WinRust.exe）恢复。
/// 只作用于记录（无活体句柄）；活体行拒绝，避免与在途 IO 竞争同一个 output。
async fn redownload_one(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    if st.tasks.lock().await.contains_key(&id) {
        return (
            StatusCode::CONFLICT,
            axum::Json(serde_json::json!({"error": "task is live; cancel first", "id": id})),
        )
            .into_response();
    }
    let rec = match &st.task_store {
        Some(store) => store.get(&id).await,
        None => None,
    };
    let rec = match rec {
        Some(r) => r,
        None => {
            return (
                StatusCode::NOT_FOUND,
                axum::Json(serde_json::json!({"error": "no such record", "id": id})),
            )
                .into_response()
        }
    };
    // 终态行可重下；downloading/queued/paused/resolving 无活体句柄属异常态，
    // 不在这儿偷偷复活（那些各有自己的语义），只接受明确的终态。
    if !matches!(
        rec.status.as_str(),
        crate::task_store::ST_COMPLETED
            | crate::task_store::ST_INTERRUPTED
            | crate::task_store::ST_ERROR
            | crate::task_store::ST_CANCELLED
    ) {
        return (
            StatusCode::CONFLICT,
            axum::Json(serde_json::json!({"error": "not redownloadable", "status": rec.status})),
        )
            .into_response();
    }
    let output = std::path::PathBuf::from(&rec.output);
    // 显式作废：删落盘旧字节 + 清续传身份票（路径规则只在 core 的
    // resume_ticket_path 一处）。清票与删文件失败都不静默吞 —— 旧字节还在
    // 却假装从头下，会重现 BUG-1323 的污染。
    if output.exists() {
        if let Err(e) = tokio::fs::remove_file(&output).await {
            return (
                StatusCode::BAD_GATEWAY,
                axum::Json(serde_json::json!({"error": "remove old file failed", "detail": e.to_string()})),
            )
                .into_response();
        }
    }
    orig_core::engine::clear_resume_ticket(&output).await;
    // BUG-1345：字节归零，但 total 必须保留原值作为探测失败的回退。
    // 旧实现把 total 清零 ⇒ probe 失败时 requeue 用 `rec.total=0` 构造任务 ⇒
    // `block_map.all_done()` 对空块集恒 true ⇒ 立刻 Completed ⇒
    // 空文件算出 SHA-256 e3b0c442… 被当成「已校验」，即用户看到的 0K「已完成」。
    // 新任务仍会 probe 覆盖 total；保留旧值只影响「探测不到」的降级路径。
    let mut clean = rec.clone();
    clean.downloaded = 0;
    clean.error = None;
    clean.content_hash = None;
    if let Some(store) = &st.task_store {
        store.upsert(&clean).await;
    }
    if let Err(e) = requeue(&st, &clean, crate::task_store::ST_DOWNLOADING, true).await {
        return (
            StatusCode::BAD_GATEWAY,
            axum::Json(serde_json::json!({"error": "redownload failed", "detail": e})),
        )
            .into_response();
    }
    (
        StatusCode::OK,
        axum::Json(serde_json::json!({"status": "redownloading", "id": id, "resume": false})),
    )
        .into_response()
}

/// `POST /api/downloads` 与启动恢复共用这一段：两条入队路径的终态处理只能是
/// 同一份，否则「新建的任务记了、恢复的任务没记」又会变成一类分叉。
fn spawn_task(st: &Arc<AppState>, id: String, task: Arc<Task>) {
    let st_run = st.clone();
    let id_run = id.clone();
    tokio::spawn(async move {
        /* BUG-1222：进度哨兵。
         * 旧实现只在终态写库，活体期间库里那行永远是 `downloaded=0 / total=0`
         * 且带着上次的 error；daemon 一重启就「退回 0 字节 + 旧错误」，
         * 用户看到的就是状态乱跳。这里每 2s 只在**字节真增长**时写一次：
         *   - 状态 downloading、error=None（活跃错误由内存句柄持有，不往库里灌旧错）；
         *   - 同步 bump `DownloadTask.updated_at`（API 时间戳与排序真源）。
         * 暂停/取消、字节未增长、句柄已被重试替换 ⇒ 一律不写，不造「还在动」的假象。
         * 哨兵在 `task.run()` 返回后先 abort + await，避免与终态落库竞态。 */
        let st_w = st_run.clone();
        let id_w = id_run.clone();
        let task_w = task.clone();
        let watcher = tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(2));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tick.tick().await;
                let prog = task_w.progress().await;
                if prog.total == 0 || prog.downloaded == 0 {
                    continue;
                }
                let rec = {
                    let tasks = st_w.tasks.lock().await;
                    let dt = match tasks.get(&id_w) {
                        Some(dt) if Arc::ptr_eq(&dt.task, &task_w) => dt,
                        _ => break, // 重试换了句柄 / 用户删除：旧哨兵必须退场
                    };
                    if task_w.control.paused.load(Ordering::SeqCst)
                        || task_w.control.cancel.is_cancelled()
                        || prog.downloaded <= dt.progress_bytes.load(Ordering::Relaxed)
                    {
                        continue;
                    }
                    let now = now_secs();
                    dt.updated_at.store(now, Ordering::Relaxed);
                    dt.progress_bytes.store(prog.downloaded, Ordering::Relaxed);
                    AppState::record_of(
                        dt,
                        ST_DOWNLOADING,
                        prog.total,
                        prog.downloaded,
                        now,
                        None,
                        None,
                    )
                };
                st_w.persist(&rec).await;
            }
        });
        let res = task.run().await;
        watcher.abort();
        let _ = watcher.await;
        if let Err(ref e) = res {
            eprintln!("[download] task {id_run} error: {e}");
            st_run
                .events
                .send(SseEvent::Error {
                    id: id_run.clone(),
                    message: e.to_string(),
                })
                .ok();
            if let Some(dt) = st_run.tasks.lock().await.get(&id_run) {
                *dt.error.lock().await = Some(e.to_string());
            }
        } else {
            eprintln!("[download] task {id_run} completed");
        }
        // 终态落库：取消/失败/完成的行都必须留下 —— 它们是**结果**，
        // 重启后凭空消失就是用户所说的「数据丢失」。
        // 取消与错误分开：取消是用户意图，错误是故障；混成一个状态就等于
        // 把「我取消的」渲染成「下载失败了」。
        let (status, err) = match res {
            Ok(()) => (ST_COMPLETED, None),
            Err(ref e) => {
                if task.control.cancel.is_cancelled() {
                    (ST_CANCELLED, Some(e.to_string()))
                } else {
                    (ST_ERROR, Some(e.to_string()))
                }
            }
        };
        // 认**身份**不认 id：重试是复用同一个 id 建一个新任务（见 `requeue`），
        // 于是旧任务的临终写入若按 id 落库，就会把新任务正在跑的状态改写成
        // 「已取消」—— 用户刚点了重试，界面却又变回已取消（实测序列：
        // downloading 被随后的 cancelled 覆盖）。
        // 同理，用户删除后内存里已没有该 id ⇒ 也要跳过（不许删了又复活）。
        let is_mine = {
            let tasks = st_run.tasks.lock().await;
            match tasks.get(&id_run) {
                Some(dt) => Arc::ptr_eq(&dt.task, &task),
                None => false,
            }
        };
        if !is_mine {
            return;
        }
        let prog = task.progress().await;
        let terminal = {
            let tasks = st_run.tasks.lock().await;
            tasks
                .get(&id_run)
                .map(|t| {
                    // BUG-711：只有「完成」才有指纹；其它终态留 None（未校验）。
                    let hash = if status == ST_COMPLETED {
                        prog.hash_sha256.clone()
                    } else {
                        None
                    };
                    AppState::record_of(
                        t,
                        status,
                        prog.total,
                        prog.downloaded,
                        now_secs(),
                        err.clone(),
                        hash,
                    )
                })
        };
        if let Some(r) = terminal {
            st_run.persist(&r).await;
            // 终态让出内存句柄。活体句柄只在「还能控制它」时才有意义 ——
            // 留着它 ⇒ 该行永远被判定为 live ⇒ 重试端点恒 409（「它还活着」），
            // 而实际上它已经跑完了；同时又挡住库里那条记录的读取（内存优先）。
            // 记录已落库，视图从库里读，两面的行为保持一致。
            st_run.tasks.lock().await.remove(&id_run);
        }
    });
}

/// 由「已探测的 URL + 落盘路径」构造一个可运行的引擎 Task。
///
/// 抽出来是为了让**两条路径共用同一段构造**：
/// - `POST /api/downloads`（用户新加一条）；
/// - BUG-319 的启动恢复（用库里存下来的 url/output 重建被中断的任务）。
///
/// 两条路径共用构造，就不可能出现「新建的任务能跑、恢复的任务跑不起来」
/// 这种双份实现分叉 —— 那正是「已入队但一直 0 字节」类假象的温床。
async fn build_task(
    st: &Arc<AppState>,
    proto: &Arc<dyn Protocol>,
    parsed: &ParsedUrl,
    meta: &Metadata,
    output: &std::path::Path,
    id: &str,
    cfg: &DownloadConfig,
) -> Result<Arc<Task>, String> {
    let sources = proto
        .create_sources(parsed, cfg)
        .await
        .map_err(|e| format!("create sources: {e}"))?;
    Ok(Task::new(
        id.to_string(),
        output.to_path_buf(),
        meta.total_size,
        cfg.block_size,
        sources,
        st.events.clone(),
        proto.name().to_string(),
        cfg.max_concurrency,
        meta.supports_range,
        parsed.raw.clone(),
    ))
}

/// 把（解析 + 探测）的结果取出，供新建与恢复共用。
async fn probe_url(
    st: &Arc<AppState>,
    url: &str,
    proxy: Option<&orig_core::protocol::ProxyConfig>,
) -> Result<(Arc<dyn Protocol>, ParsedUrl, Metadata), String> {
    let scheme = url.split("://").next().unwrap_or("").to_string();
    let proto = st
        .registry
        .find_by_scheme(&scheme)
        .ok_or_else(|| format!("unsupported scheme: {scheme}"))?;
    let parsed = proto.parse_url(url).await.map_err(|e| format!("parse url: {e}"))?;
    let meta = proto
        .probe(&parsed, proxy)
        .await
        .map_err(|e| format!("probe failed: {e}"))?;
    Ok((proto, parsed, meta))
}

/// BUG-319 启动恢复：把上次进程留下的未完成下载**重新入队**。
///
/// 顺序不能变：
/// 1. 先把库里「还在跑」的行改写成 `interrupted` —— 此刻确实没有任何 worker 在跑，
///    不改写就等于对外宣称它在下载（与「已开启但未连接」同型的假象）；
/// 2. 逐条用库里的 url/output 重新探测、重建 Task 并跑起来。重建走的是
///    `probe_url` / `build_task`，与新建路径**同一段代码** ⇒ 恢复出来的任务和
///    新建的任务物理上是同一种对象，不存在「恢复的跑不动」这种分叉；
/// 3. 重建失败的（源站已失效 / 网络不通 / scheme 不支持）**留在库里**，
///    状态保持 `interrupted` —— 记录不丢，也不假装还能跑。用户看得见它、可以重试。
///
/// 为什么不无条件重试到成功：源站失效是**外部事实**，重试一百次也不会变好，
/// 而把失败藏起来（假装还在下载）才是真正的数据丢失。
pub async fn recover_engine_tasks(st: &Arc<AppState>) {
    let Some(store) = st.task_store.clone() else {
        return;
    };
    let pending = store.take_over_unfinished().await;
    if pending.is_empty() {
        return;
    }
    eprintln!(
        "[recover] {} engine task(s) left by the previous process; re-enqueuing",
        pending.len()
    );
    for rec in pending {
        // 恢复是被动行为：保留用户离开时的状态与中断原因（clear_error=false）。
        match requeue(st, &rec, &rec.status, false).await {
            Ok(()) => eprintln!("[recover] re-enqueued {} ({})", rec.id, rec.filename),
            Err(e) => eprintln!("[recover] {} stays interrupted: {e}", rec.id),
        }
    }
}

/// 用一条持久化记录重建任务并入队（保留原 id，界面行标识不变）。
///
/// BUG-1221：目标状态由**调用方**传入并在此一次落库 —— 恢复路径保持离开时的
/// 状态（interrupted/paused，连带保留中断原因），重试路径翻 `downloading` 且
/// 清掉旧 `error`。旧实现先由本函数写回 `rec.status`、再由 `retry_one` 二次写
/// `downloading`，两者与任务终态形成三向竞态；「绿标（下载中）+ 红色错误」并存
/// 就是旧 error 字段没被清的直接结果。
///
/// `clear_error` 只对重试为真：恢复是被动行为，中断原因必须留给用户看；
/// 重试是用户显式要求「这次重来」，旧错误必须随新尝试一起消失。
async fn requeue(
    st: &Arc<AppState>,
    rec: &EngineTaskRecord,
    target_status: &str,
    clear_error: bool,
) -> Result<(), String> {
    let output = PathBuf::from(&rec.output);
    if let Some(parent) = output.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("create dir: {e}"))?;
    }
    // BUG-935：折叠「跟随全局」后的实际下载代理（url 为空 = 用全局地址）。
    let proxy = Some(st.cfg().effective_proxy());
    // CDN 语义必须随记录复活：用原始 URL 重新派生候选（不复用上次写回的 CDN
    // 直链），探测失败落 yt-dlp 直连。老记录无 source_url ⇒ 原样用 rec.url。
    let execution_url = match retry_url_candidates(rec) {
        Some((source, fallback)) => {
            let chosen = resolve_task_url(
                st,
                &source,
                rec.accel,
                accel_sources_from_json(rec.accel_sources.as_deref()).as_deref(),
            )
            .await;
            if chosen == source { fallback } else { chosen }
        }
        None => rec.url.clone(),
    };
    // BUG-1221：探测失败**不阻断重试**。记录里已有 URL / 落盘路径 / 并发数，
    // `probe` 只贡献 total_size 与 supports_range 两个元数据；源站暂时不通
    // （GitHub release 20s 读超时）不该把「重试」变成一次必失败的 502。
    // 与 BUG-806/992 的口径一致：任何探测失败回退原直连，绝不阻断下载。
    // 只有 scheme 本身不支持才是真错——那不是网络抖动，重来多少次都不会变。
    let (proto, parsed, meta) = match probe_url(st, &execution_url, proxy.as_ref()).await {
        Ok(ok) => ok,
        Err(e) => {
            let scheme = execution_url.split("://").next().unwrap_or("").to_string();
            let proto = st
                .registry
                .find_by_scheme(&scheme)
                .ok_or_else(|| format!("unsupported scheme: {scheme}"))?;
            let parsed = proto
                .parse_url(&execution_url)
                .await
                .map_err(|pe| format!("parse url: {pe}"))?;
            let meta = Metadata {
                total_size: rec.total,
                supports_range: false,
                supports_resume: false,
                filename: None,
            };
            eprintln!(
                "[requeue] {} probe failed ({e}); continue with conservative metadata",
                rec.id
            );
            (proto, parsed, meta)
        }
    };
    // 恢复时用记录里存下来的并发数（用户设过的），其余按探测结果重建。
    // 落盘路径**不重新分类、不重命名**：上次已经落到那儿了，再走一遍
    // 「name (1).ext」等于把一次中断变成两份文件。
    let cfg = DownloadConfig {
        destination: output.parent().map(PathBuf::from),
        block_size: 1 << 20,
        max_concurrency: rec.max_concurrency.max(1),
        // 镜像/网卡绑定是**请求级**的增强项，恢复时没有来源（库里不存），
        // 按缺省处理 —— 宁可少一路镜像，也不能凭空造一个用户没要求过的源。
        mirrors: Vec::new(),
        interfaces: None,
        supports_range: Some(meta.supports_range),
        proxy,
    };
    let task = build_task(st, &proto, &parsed, &meta, &output, &rec.id, &cfg).await?;
    // 用户**暂停过**的任务，重启后仍然是暂停的 —— 暂停是用户意图，
    // 进程消失不是「用户改了主意」。替他继续下载等于代做决定，
    // 而他最有理由暂停的时候（带宽被占、磁盘要留空间）恰恰是重启之后。
    // 于是：重建出来的 Task 先置暂停，再进 run —— 用户点继续才真的继续。
    if rec.status == ST_PAUSED {
        task.control.paused.store(true, Ordering::SeqCst);
    }
    let dt = DownloadTask {
        task: task.clone(),
        url: execution_url.clone(),
        source_url: rec.source_url.clone(),
        direct_url: rec.direct_url.clone(),
        accel: rec.accel,
        accel_sources: rec.accel_sources.clone(),
        filename: rec.filename.clone(),
        output,
        added_at: rec.added_at,
        // BUG-1222：活体时间从记录恢复（不倒退到 added_at），字节哨兵从 0 起，
        // 让第一个 tick 必然把真实进度写回库，覆盖旧记录里的 0/0 + 陈旧 error。
        updated_at: Arc::new(AtomicI64::new(rec.updated_at)),
        progress_bytes: Arc::new(AtomicU64::new(0)),
        max_concurrency: rec.max_concurrency,
        category: rec.category.clone(),
        error: tokio::sync::Mutex::new(None),
    };
    // BUG-1221：状态与 error 一次落库，且必须在 spawn 之前 ——
    // 否则任务跑完（尤其秒级失败）时终态写入与这里的状态回写会互相覆盖。
    let mut persisted = rec.clone();
    persisted.url = execution_url;
    persisted.status = target_status.to_string();
    if clear_error {
        persisted.error = None;
    }
    persisted.updated_at = now_secs();
    st.persist(&persisted).await;
    // BUG-1221：**先插句柄再 spawn**。旧顺序下快速失败的任务在收尾时
    // `is_mine` 查不到自己的句柄直接 return，终态永不落库、句柄还残留，
    // 于是下一次重试恒 409「task is live」—— 表现为「重试了但什么都没变」。
    st.tasks.lock().await.insert(rec.id.clone(), dt);
    spawn_task(st, rec.id.clone(), task);
    Ok(())
}

/// tg 侧 yt-dlp 提取结果（BUG-562；与 `orig_media::routes::YtdlpExtracted` wire 同形）。
#[derive(Debug, serde::Deserialize)]
struct YtdlpExtracted {
    url: String,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    extractor: Option<String>,
}

/// BUG-562：经 tg 舱调 yt-dlp 提取器（设置 + 三档解析链 + 子进程都在 tg，
/// daemon 不另造一套进程管理 —— plugin-system-roadmap M-P2 约定）。
///
/// - `Ok(Some)` = 解析成功（换直链 + 嗅探文件名）；
/// - `Ok(None)` = **不适用**：未启用 / 未安装 / `Unsupported URL`（普通直链），
///   或 tg 离线 / 旧二进制无此路由 ⇒ 走引擎原生直链流，行为与今天一致；
/// - `Err(reason)` = 已启用但解析失败 ⇒ **fail-closed**（调用方翻 error 留行可重试，
///   绝不回退成「把页面当文件下载」，plugin-system-roadmap S2 运行纪律）。
async fn ytdlp_resolve_via_tg(
    st: &AppState,
    url: &str,
) -> Result<Option<YtdlpExtracted>, String> {
    let base = format!("http://127.0.0.1:{}", st.tg_port_state());
    // 提取器在 tg 侧最多跑 90s；请求自身 95s，外层再兜 100s 防连接悬挂。
    let fut = reqwest::Client::new()
        .post(format!("{base}/api/tools/ytdlp/resolve"))
        // reqwest 不启用 json feature（workspace feature 统一纪律）——手写 body。
        .header("content-type", "application/json")
        .body(serde_json::json!({ "url": url }).to_string())
        .timeout(std::time::Duration::from_secs(95))
        .send();
    let resp = match tokio::time::timeout(std::time::Duration::from_secs(100), fut).await {
        Ok(Ok(r)) => r,
        _ => return Ok(None),
    };
    match resp.status() {
        reqwest::StatusCode::OK => {
            let body = resp
                .text()
                .await
                .map_err(|e| format!("read resolve body: {e}"))?;
            classify_ytdlp_resolve_response(200, &body)
        }
        // 409 = disabled / unavailable / unsupported（tg 侧契约）⇒ 不适用。
        reqwest::StatusCode::CONFLICT => {
            let body = resp.text().await.unwrap_or_default();
            classify_ytdlp_resolve_response(409, &body)
        }
        s => {
            let body = resp.text().await.unwrap_or_default();
            classify_ytdlp_resolve_response(s.as_u16(), &body)
        }
    }
}

/// BUG-562：把 tg 侧 resolve 响应折成三态（**纯函数**，拆出来只为可测）：
/// 200 → `Ok(Some)`（换直链）；409 → `Ok(None)`（不适用，原生流照旧）；
/// 其余 → `Err(原因)`（fail-closed，任务翻 error 留行可重试）。
fn classify_ytdlp_resolve_response(
    status: u16,
    body: &str,
) -> Result<Option<YtdlpExtracted>, String> {
    match status {
        200 => serde_json::from_str::<YtdlpExtracted>(body)
            .map(Some)
            .map_err(|e| format!("resolve body is not valid json: {e}")),
        409 => Ok(None),
        _ => {
            let reason = serde_json::from_str::<serde_json::Value>(body)
                .ok()
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
                .unwrap_or_else(|| format!("HTTP {status}"));
            /* BUG-1222：超时与外层 100s 超时（上面直接 `Ok(None)`）是同一类
             * 「解析器没能及时回答」，不是「这个 URL 解析失败」。直接文件链接
             * （WinRust.exe 这类 GitHub release）被 20s 读超时拖成 error，
             * 用户只能反复重试 —— 实测该任务库里就留着这条 yt-dlp timeout。
             * 这里只对超时放行到原生直连；422 年龄门、格式错误等仍 fail-closed。 */
            if is_resolver_timeout(&reason) {
                Ok(None)
            } else {
                Err(reason)
            }
        }
    }
}

/// 纯判定：解析服务给出的失败原因是否为「超时」（BUG-1222）。
/// 与 `ytdlp_resolve_via_tg` 外层的 100s 超时同一处置：回退原生直连。
fn is_resolver_timeout(reason: &str) -> bool {
    let lower = reason.to_ascii_lowercase();
    lower.contains("timed out") || lower.contains("timeout")
}

/// BUG-1327：`POST /api/downloads/probe-path` — 新建任务前的目标路径预检。
///
/// 与 `add` **共用同一套落点解析**（`resolve_output[_classified]`）和改名规则
/// （`next_free_path`），因此这里说「会改成 name (1).ext」，实际落盘就是它 ——
/// 不存在两套算法各算各的。纯读文件系统，不建目录、不落库、无副作用。
async fn probe_path(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ProbePathReq>,
) -> axum::Json<serde_json::Value> {
    if req.filename.trim().is_empty() {
        return axum::Json(serde_json::json!({"error": "filename is required"}));
    }
    let output = {
        let cfg_guard = st.cfg();
        let classify_on = req.classify.unwrap_or(cfg_guard.classify.enabled);
        if req.output_path.as_deref().is_some_and(|s| !s.is_empty()) {
            // 用户显式指定目录 ⇒ 与 add 一致：不分类。
            resolve_output(req.output_path.as_deref(), &cfg_guard, &req.filename)
        } else if classify_on {
            resolve_output_classified(None, &cfg_guard, &req.filename, true)
        } else {
            resolve_output(None, &cfg_guard, &req.filename)
        }
    };
    let exists = output.is_file();
    let suggested = if exists {
        Some(orig_core::paths::to_wire(&next_free_path(&output).await))
    } else {
        None
    };
    axum::Json(serde_json::json!({
        "exists": exists,
        "resolved": orig_core::paths::to_wire(&output),
        "suggested": suggested,
    }))
}

async fn add(
    State(st): State<Arc<AppState>>,
    Json(req): Json<AddReq>,
) -> (StatusCode, axum::Json<serde_json::Value>) {
    if req.url.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            axum::Json(serde_json::json!({"error": "url is required"})),
        );
    }

    // BUG-567 两阶段添加。**阶段 A（同步、零网络 IO）**：先落一条 `resolving`
    // 占位记录并立即 201 —— 行立刻出现在列表（「先加入数据」），URL 解析与
    // 探测（真实文件名、总大小）全部移到**阶段 B** 后台跑，完成后更新下载信息。
    // 此前是同步探测：慢源站让弹窗卡几十秒，探测失败连记录都不留（任务凭空消失）。
    let id = Uuid::new_v4().to_string();
    // 临时文件名：用户指定 > URL 路径末段（剥 query/fragment）> <id>.bin。
    // 它只是占位 —— 阶段 B 会按探测结果定真实文件名并重算落盘路径。
    let temp_filename = req
        .filename
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(|| url_tail_filename(&req.url))
        .unwrap_or_else(|| format!("{id}.bin"));

    // 三层目录解析 + 分类（R3）用临时名先算一份：占位行也要有落盘路径与分类标签
    // （前端「全部文件」按分类筛选）。阶段 B 拿到真实文件名后重算并覆盖。
    let category: Option<String>;
    // BUG-672 判据 C4：落点**只在任务创建时解析一次**，之后与配置解耦。
    // 由此「改下载目录」对在途任务是无效的（它们继续写原目录）——这不是遗漏，
    // 是设计：每块/每秒重算路径会让同一个文件被撕到两个根下。
    // 想让在途任务换根 = 取消后重新入队，不是改配置。
    let output = {
        let cfg_guard = st.cfg();
        category = Some(cfg_guard.classify.classify(&temp_filename));
        let classify_on = req.classify.unwrap_or(cfg_guard.classify.enabled);
        if classify_on {
            resolve_output_classified(
                req.output_path.as_deref(),
                &cfg_guard,
                &temp_filename,
                classify_on,
            )
        } else {
            resolve_output(req.output_path.as_deref(), &cfg_guard, &temp_filename)
        }
    };
    // **不建目录**：临时名推断的分类子目录可能是错的，阶段 B 定稿后再建。

    let added_at = now_secs();
    // 手工构造占位记录（没有 DownloadTask 可借 `record_of`）：total/downloaded
    // 皆 0、error=None —— 这正是「解析中」的真相，不撒谎。
    let placeholder = EngineTaskRecord {
        id: id.clone(),
        url: req.url.clone(),
        filename: temp_filename.clone(),
        output: orig_core::paths::to_wire(&output),
        added_at,
        updated_at: added_at,
        max_concurrency: st.cfg().max_connections,
        category: category.clone(),
        status: ST_RESOLVING.to_string(),
        downloaded: 0,
        total: 0,
        error: None,
        content_hash: None,
        source_url: Some(req.url.clone()),
        direct_url: None,
        accel: req.accel,
        accel_sources: accel_sources_json(req.accel_sources.as_deref()),
    };
    // BUG-319 登记与传输分离：登记先落库（行可见），传输等阶段 B。
    st.persist(&placeholder).await;

    // **阶段 B（后台）**：probe → 定真实文件名 → 重算落盘路径 → 完整度检测 →
    // build_task → 入内存表 → 跑。每个长 await 后查 `record_exists`：
    // 用户已删/撤销就干净退出，不许复活（与 `spawn_task` 的 is_mine 守卫同理）。
    let st_b = st.clone();
    let id_b = id.clone();
    tokio::spawn(async move {
        let proxy = req
            .proxy
            .clone()
            // BUG-935：同 requeue，下载侧实际地址要把「跟随全局」折叠掉。
            .or_else(|| Some(st_b.cfg().effective_proxy()));
        // BUG-562：fetcher 插件调用点 —— 页面 URL（YouTube / B 站 / 播客…）先交
        // yt-dlp 解析成直链再进引擎（判据 2）。tg 侧响应语义见 `ytdlp_resolve_via_tg`：
        // 200 换直链；409 不适用 ⇒ 原生直链流；422 已启用但失败 ⇒ **fail-closed**
        // （判据 3：翻 error 留行可重试，绝不回退成「把页面当文件下载」）。
        // 进度真源不变：字节进度仍由引擎报（判据 4，§1.6 单一通道）。
        let mut source_url = req.url.clone();
        let mut ytdlp_filename: Option<String> = None;
        match ytdlp_resolve_via_tg(&st_b, &req.url).await {
            Ok(Some(ext)) => {
                source_url = ext.url;
                ytdlp_filename = ext.filename;
            }
            Ok(None) => {}
            Err(reason) => {
                if let Some(store) = &st_b.task_store {
                    if let Some(mut r) = store.get(&id_b).await {
                        r.status = ST_ERROR.to_string();
                        r.error = Some(format!("yt-dlp: {reason}"));
                        r.updated_at = now_secs();
                        st_b.persist(&r).await;
                    }
                }
                return;
            }
        }
        // CDN 候选必须从**用户原始 URL**派生：yt-dlp 会把 GitHub release 换成
        // 带签名的 release-assets 直链，CDN 前缀代理不了那条长 URL。先试原 URL，
        // 没命中再试解析后的直链（覆盖「页面 URL → GitHub 直链」的场景）。
        // 任何探测失败回退 `source_url`，绝不阻断下载（BUG-806）。
        let mut download_url = resolve_task_url(
            &st_b,
            &req.url,
            req.accel,
            req.accel_sources.as_deref(),
        )
        .await;
        if download_url == req.url && source_url != req.url {
            download_url = resolve_task_url(
                &st_b,
                &source_url,
                req.accel,
                req.accel_sources.as_deref(),
            )
            .await;
        }
        let (proto, parsed, meta) = match probe_url(&st_b, &download_url, proxy.as_ref()).await {
            Ok(v) => v,
            Err(e) => {
                // 探测失败：占位行翻 `error`（带原因），**留在列表里可重试** ——
                // retry → requeue → probe_url 本就重新解析，天然闭环。
                // 不删行：任务凭空消失才是数据丢失（BUG-567 现象 2）。
                if let Some(store) = &st_b.task_store {
                    if let Some(mut r) = store.get(&id_b).await {
                        r.status = ST_ERROR.to_string();
                        r.error = Some(e);
                        r.updated_at = now_secs();
                        st_b.persist(&r).await;
                    }
                }
                return;
            }
        };
        // 探测窗口内被用户删除/撤销 ⇒ 干净退出。
        if !st_b.record_exists(&id_b).await {
            return;
        }

        // 真实文件名优先级（BUG-001）：用户指定 → yt-dlp 嗅探（BUG-562：页面 URL
        // 的 tail 是 `watch` 这类无意义段，直链嗅探失败时它兜不住）→
        // 嗅探(Content-Disposition) → URL 路径末段 → 占位临时名。
        let temp_name =
            placeholder_filename_of(&st_b, &id_b).await.unwrap_or_else(|| format!("{id_b}.bin"));
        let filename = req
            .filename
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| ytdlp_filename.clone().filter(|s| !s.trim().is_empty()))
            .or_else(|| meta.filename.clone().filter(|s| !s.is_empty()))
            .or_else(|| url_tail_filename(&source_url))
            .unwrap_or(temp_name);

        // 用真实文件名重算落盘路径与分类（覆盖阶段 A 的临时推断）。
        let (mut output, mut cfg, category) = {
            let cfg_guard = st_b.cfg();
            // 始终按设置 classify_rules 推导分类名（不依赖 enabled：enabled 仅控制
            // 是否落子目录，分类标签恒打，供前端「全部文件」按分类筛选）。
            let category = cfg_guard.classify.classify(&filename);
            let classify_on = req.classify.unwrap_or(cfg_guard.classify.enabled);
            let output = if classify_on {
                resolve_output_classified(
                    req.output_path.as_deref(),
                    &cfg_guard,
                    &filename,
                    classify_on,
                )
            } else {
                resolve_output(req.output_path.as_deref(), &cfg_guard, &filename)
            };
            let cfg = DownloadConfig {
                destination: output.parent().map(PathBuf::from),
                block_size: 1 << 20,
                max_concurrency: cfg_guard.max_connections,
                mirrors: req.mirrors.clone(),
                interfaces: req.interfaces.clone(),
                supports_range: Some(meta.supports_range),
                proxy: proxy.clone(),
            };
            (output, cfg, Some(category))
        };
        if let Some(parent) = output.parent() {
            if let Err(e) = tokio::fs::create_dir_all(parent).await {
                // 建目录失败同样翻 error 留行（可重试），不许任务无声蒸发。
                if let Some(store) = &st_b.task_store {
                    if let Some(mut r) = store.get(&id_b).await {
                        r.status = ST_ERROR.to_string();
                        r.error = Some(format!("create dir: {e}"));
                        r.updated_at = now_secs();
                        st_b.persist(&r).await;
                    }
                }
                return;
            }
        }

        // 完整度检测：目标文件已存在且大小等于探测到的总大小 → 处理重复下载。
        // （引擎的断点续传会把已有长度标记为已完成，若 len >= total 会“秒完成”且无校验，
        //   用户无法判断文件是否完整，这里拦截处理。）
        // overwrite=true → 删除旧文件重新下载；否则 → 自动重命名（name (1).ext）继续下载。
        let mut renamed = false;
        if meta.total_size > 0 {
            if let Ok(md) = tokio::fs::metadata(&output).await {
                if md.is_file() && md.len() == meta.total_size {
                    if req.overwrite {
                        if let Err(e) = tokio::fs::remove_file(&output).await {
                            if let Some(store) = &st_b.task_store {
                                if let Some(mut r) = store.get(&id_b).await {
                                    r.status = ST_ERROR.to_string();
                                    r.error = Some(format!("删除旧文件失败: {e}"));
                                    r.updated_at = now_secs();
                                    st_b.persist(&r).await;
                                }
                            }
                            return;
                        }
                    } else {
                        // 自动重命名：name (1).ext / name (2).ext … 直到不冲突
                        let new_output = next_free_path(&output).await;
                        eprintln!(
                            "[download] file exists, auto-rename {} -> {}",
                            output.display(),
                            new_output.display()
                        );
                        output = new_output;
                        cfg.destination = output.parent().map(PathBuf::from);
                        renamed = true;
                    }
                }
            }
        }

        let task = match build_task(&st_b, &proto, &parsed, &meta, &output, &id_b, &cfg).await {
            Ok(t) => t,
            Err(e) => {
                if let Some(store) = &st_b.task_store {
                    if let Some(mut r) = store.get(&id_b).await {
                        r.status = ST_ERROR.to_string();
                        r.error = Some(format!("create task: {e}"));
                        r.updated_at = now_secs();
                        st_b.persist(&r).await;
                    }
                }
                return;
            }
        };
        // 构造窗口内被删除 ⇒ 不入内存表、不跑（记录已不在，复活就是假数据）。
        if !st_b.record_exists(&id_b).await {
            return;
        }

        // 改写后的直链由下面整条 upsert 一次写入；原始 URL / 直连 / 加速选择
        // 随 dt 一起持久化，供 retry 重新派生 CDN（单一写点，无旁路覆盖）。
        let dt = DownloadTask {
            task: task.clone(),
            url: download_url.clone(),
            source_url: Some(req.url.clone()),
            direct_url: Some(source_url.clone()),
            accel: req.accel,
            accel_sources: accel_sources_json(req.accel_sources.as_deref()),
            filename: if renamed { output.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| filename.clone()) } else { filename.clone() },
            output: output.clone(),
            added_at,
            // BUG-1222：活体时间真源；哨兵从 0 起，首个 tick 即把实际字节写回库。
            updated_at: Arc::new(AtomicI64::new(added_at)),
            progress_bytes: Arc::new(AtomicU64::new(0)),
            max_concurrency: cfg.max_concurrency,
            category,
            error: tokio::sync::Mutex::new(None),
        };
        // 占位 → 下载中：整条 upsert（filename/output/total 都是本阶段定稿的新值，
        // `set_status` 只改状态不碰这些）。record_of 借 `&dt`，须在 dt 移进内存表
        // **之前**构造。
        let rec = AppState::record_of(&dt, ST_DOWNLOADING, meta.total_size, 0, added_at, None, None);
        // 后台运行；终态由 `spawn_task` 落库（与启动恢复共用同一段终态处理）。
        spawn_task(&st_b, id_b.clone(), task.clone());
        st_b.tasks.lock().await.insert(id_b.clone(), dt);
        st_b.persist(&rec).await;
    });

    (
        StatusCode::CREATED,
        axum::Json(serde_json::json!({"id": id, "filename": temp_filename})),
    )
}

/// URL 路径末段当文件名（阶段 A 无 parse 可用，手工剥 query/fragment）。
fn url_tail_filename(url: &str) -> Option<String> {
    let path = url.split(['?', '#']).next()?;
    let seg = path.rsplit('/').next()?.trim();
    if seg.is_empty() {
        None
    } else {
        Some(seg.to_string())
    }
}

/// 占位记录里存着的临时文件名（阶段 B 真实名推导的最后兜底）。
async fn placeholder_filename_of(st: &Arc<AppState>, id: &str) -> Option<String> {
    let store = st.task_store.as_ref()?;
    let rec = store.get(id).await?;
    Some(rec.filename).filter(|s| !s.is_empty())
}

/// `GET /api/downloads/:id` — 单行。内存里没有的行也要能查到（它在库里）。
async fn get_one(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    let rows = crate::activity::engine_rows(&st).await;
    let hit = rows.into_iter().find(|x| x.id == id);
    match hit {
        None => StatusCode::NOT_FOUND.into_response(),
        Some(r) => {
            let detail = match &r.live {
                Some(t) => Some(t.progress().await),
                None => None,
            };
            axum::Json(DownloadStatus::from_row(&r, detail.as_ref(), now_secs())).into_response()
        }
    }
}

async fn action(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
    // BUG-929：写操作参数唯一真源是 JSON body `{"action":"..."}`；
    // `?action=` 仅作为**显式 deprecated 兼容别名**保留给存量脚本/CLI。
    query: Option<Query<ActionReq>>,
    body: Option<Json<ActionReq>>,
) -> Result<axum::Json<serde_json::Value>, CtrlErr> {
    let req = body
        .map(|b| b.0)
        .or_else(|| query.map(|q| q.0))
        .ok_or_else(|| {
            ctrl_err(
                StatusCode::BAD_REQUEST,
                "missing action: send JSON body {\"action\":\"...\"}",
                serde_json::json!({"id": id}),
            )
        })?;
    do_action(&st, &id, &req.action).await.map(axum::Json)
}

/// BUG-773：批量动作的**统一意图入口** —— `POST /api/downloads/bulk` + body `{"action":"pause|resume"}`。
///
/// 用户裁定（2026-11-04）：「下载部分tg,统一接口调用->后端底层处理差分逻辑.
/// 前端无意图渲染操作.」——批量动作的 targets 挑选、来源判别、能力判别、逐条
/// 循环全部在 daemon 这一处完成；前端只发**一次**意图调用并如实渲染聚合结果。
///
/// 语义：
/// - `pause`：引擎侧全部 `downloading | queued` 行暂停；TG 入库行（cache_task 无
///   暂停语义，暂停≠取消，不得静默替换）⇒ 如实 `skipped` + 原因；
/// - `resume`：引擎侧全部 `paused` 行恢复；TG 行同理 skipped；
/// - 其余 action 不接受（单行动作不作批量）。
///
/// 快照与实际行之间存在 TOCTOU 窗口（行可能在快照后终态）——单行 `do_action`
/// 自身的 404 语义照常生效，聚合结果按行如实回报，不为凑数而谎报成功。
async fn bulk_action(
    State(st): State<Arc<AppState>>,
    // BUG-929：同 `action`，body 唯一真源，`?action=` 为 deprecated 兼容别名。
    query: Option<Query<ActionReq>>,
    body: Option<Json<ActionReq>>,
) -> Result<axum::Json<serde_json::Value>, CtrlErr> {
    let req = body
        .map(|b| b.0)
        .or_else(|| query.map(|q| q.0))
        .ok_or_else(|| {
            ctrl_err(
                StatusCode::BAD_REQUEST,
                "missing action: send JSON body {\"action\":\"pause|resume\"}",
                serde_json::json!({}),
            )
        })?;
    let act = req.action.as_str();
    if !matches!(act, "pause" | "resume") {
        return Err(ctrl_err(
            StatusCode::BAD_REQUEST,
            "bulk supports only pause|resume",
            serde_json::json!({"action": act}),
        ));
    }
    let snap = crate::activity::collect(&st, crate::activity::Scope::All).await;
    let mut acted: Vec<String> = Vec::new();
    let mut skipped: Vec<serde_json::Value> = Vec::new();
    for row in &snap.tasks {
        let eligible = match act {
            "pause" => matches!(row.status.as_str(), "downloading" | "queued"),
            _ => row.status == "paused",
        };
        if !eligible {
            continue;
        }
        if row.control.side == crate::activity::ControlSide::Tg {
            // cache_task 无暂停语义：如实跳过（前端 toast 说明），绝不静默换成 cancel。
            skipped.push(serde_json::json!({
                "id": row.id, "kind": "cache",
                "reason": "tg ingest task has no pause capability",
            }));
            continue;
        }
        match do_action(&st, &row.id, act).await {
            Ok(_) => acted.push(row.id.clone()),
            // CtrlErr = (StatusCode, Json<Value>)：把失败正文原样带给调用方（如实回报）。
            Err(e) => skipped.push(serde_json::json!({
                "id": row.id, "kind": "download",
                "reason": e.1 .0,
            })),
        }
    }
    Ok(axum::Json(serde_json::json!({
        "action": act,
        "acted": acted,
        "skipped": skipped,
    })))
}

/// `action` 与 `bulk_action` 共用的单行内核（BUG-773 抽出：批量与单行的
/// 副作用必须逐字一致，不许两份实现漂移）。
async fn do_action(
    st: &Arc<AppState>,
    id: &str,
    action: &str,
) -> Result<serde_json::Value, CtrlErr> {
    let q = ActionReq { action: action.to_string() };
    // 副作用在锁内、落库在锁外：持着任务表的锁去 await DB 会把整张表堵在后面。
    // 返回值是（响应里的动作标签，库里的状态）—— 两者刻意不同名：
    // 「resumed」是给调用方的人话，「downloading」是库内状态机的字面量。
    // BUG-392：统一状态变更 —— `tg:<id>` 行由服务端代理到 orig-tg，
    // UI 只认这一个入口（不再直连 orig-tg，避免端口顺延后动作对空端口发）。
    let id = id.to_string();
    if let Some(tg_id) = id.strip_prefix("tg:") {
        return tg_control(st, tg_id, &q.action).await;
    }
    // BUG-567：resolving 占位行**没有活体句柄**（后台还在解析）⇒ 走不到下面的
    // 内存表分支，原来直接 404 —— 用户撤销一个还没开始的添加被拒。
    // 语义是「撤销」：删占位记录（forget），后台探测完发现记录不在就干净退出
    // （record_exists 守卫），不会复活。仅 cancel；pause/resume 对无句柄行仍 404。
    if q.action == "cancel" && !st.tasks.lock().await.contains_key(&id) {
        if let Some(store) = &st.task_store {
            if let Some(r) = store.get(&id).await {
                if r.status == ST_RESOLVING {
                    st.forget(&id).await;
                    return Ok(
                        serde_json::json!({"status": "cancelled", "id": id}),
                    );
                }
                // BUG-976：停住的行（`error` / `interrupted`）没有活体句柄，此前 cancel
                // 直接 404「no such task」—— 用户选中它们要求取消就必然失败。语义是
                // 「放弃」：推库状态到 `cancelled`（记录保留、仍可 retry，删除仍是唯一
                // 让记录消失的路径），不碰任何在途 IO（本来就没有）。
                if r.status == ST_ERROR || r.status == ST_INTERRUPTED {
                    st.set_task_status(&id, ST_CANCELLED).await;
                    return Ok(
                        serde_json::json!({"status": "cancelled", "id": id}),
                    );
                }
            }
        }
    }
    let (label, next_status) = {
        let tasks = st.tasks.lock().await;
        let dt = tasks.get(&id).ok_or_else(|| {
            ctrl_err(
                StatusCode::NOT_FOUND,
                "no such task",
                serde_json::json!({"id": id}),
            )
        })?;
        match q.action.as_str() {
            "pause" => {
                dt.task.control.paused.store(true, Ordering::SeqCst);
                dt.task
                    .events
                    .send(SseEvent::Paused { id: id.clone() })
                    .ok();
                ("paused", ST_PAUSED)
            }
            "resume" => {
                dt.task.control.paused.store(false, Ordering::SeqCst);
                dt.task.control.resume.notify_waiters();
                dt.task
                    .events
                    .send(SseEvent::Resumed { id: id.clone() })
                    .ok();
                ("resumed", ST_DOWNLOADING)
            }
            "cancel" => {
                dt.task.control.cancel.cancel();
                dt.task
                    .events
                    .send(SseEvent::Deleted { id: id.clone() })
                    .ok();
                ("cancelled", ST_CANCELLED)
            }
            _ => {
                return Err(ctrl_err(
                    StatusCode::BAD_REQUEST,
                    "unknown action",
                    serde_json::json!({"id": id, "action": q.action}),
                ))
            }
        }
    };
    // BUG-319：状态迁移落库。取消的行**不删** —— 它是用户做过的事，
    // 重启后还在列表里，与「失败」区分开。
    st.set_task_status(&id, next_status).await;
    Ok(serde_json::json!({"status": label, "id": id}))
}

async fn delete_one(
    State(st): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<axum::Json<serde_json::Value>, CtrlErr> {
    // 终态行已让出内存句柄（见 `spawn_task` 收尾）⇒ 必须「内存 + 库」两处都查，
    // 只查内存会让终态行删不掉 —— 而它恰恰是用户最想清掉的那一行。
    // BUG-392：统一状态变更（删除同属状态变更，走同一入口）。
    if let Some(tg_id) = id.strip_prefix("tg:") {
        return tg_control(&st, tg_id, "delete").await.map(axum::Json);
    }
    let dt = st.tasks.lock().await.remove(&id);
    if dt.is_none() && !st.record_exists(&id).await {
        return Err(ctrl_err(
            StatusCode::NOT_FOUND,
            "no such task",
            serde_json::json!({"id": id}),
        ));
    }
    // 顺序：**先删记录，再取消**。反了的话，正在跑的任务被取消后由后台收尾
    // 落一条终态记录回来 —— 用户刚删掉的行又复活了。
    // BUG-319：删除是**唯一**让记录消失的路径，且只由用户的显式删除触发。
    // 取消（action=cancel）不删记录 —— 它是结果，要留在列表里。
    st.forget(&id).await;
    if let Some(dt) = dt {
        dt.task.control.cancel.cancel();
        dt.task
            .events
            .send(SseEvent::Deleted { id: id.clone() })
            .ok();
    }
    Ok(axum::Json(serde_json::json!({"status": "deleted", "id": id})))
}

async fn events(
    State(st): State<Arc<AppState>>,
) -> Sse<impl futures::Stream<Item = Result<Event, std::convert::Infallible>>> {
    /*
     * 订阅建立后**立刻补一条 `activity`**（「订阅即对齐」，BUG-505 建立，
     * BUG-520 / M-P0 升级为**全量差分载荷** `data-refresh.md` §4.3）。
     *
     * 广播是「变化才发」，所以一个刚连上的订阅者要等到世界再变一次才知道该拉
     * —— 冷启动时窗口可能空着几分钟（没有任何任务在动）。补这一条让消费方
     * 一连上就**完成对齐**：`rows` = 全部行、`sources` = 完整健康。
     *
     * 这与「变化事件」的区别只在载荷大小，**形状完全一致** —— 消费方不需要
     * 分两种解析路径（同一段合并代码即可）。
     */
    let hello_state = st.clone();
    let hello = futures::stream::once(async move {
        let snap = crate::activity::collect(&hello_state, crate::activity::Scope::All).await;
        let rev = hello_state.activity_rev.load(std::sync::atomic::Ordering::SeqCst);
        let payload = serde_json::to_value(crate::activity::full_delta(rev, snap))
            .unwrap_or(serde_json::Value::Null);
        Ok::<Event, std::convert::Infallible>(
            Event::default().event("activity").data(payload.to_string()),
        )
    });
    let rx = st.events.subscribe();
    let live = BroadcastStream::new(rx).filter_map(|r| async move {
        match r {
            Ok(ev) => Some(Ok(Event::default().event(ev.name()).data(ev.data_json()))),
            Err(_) => None,
        }
    });
    Sse::new(hello.chain(live)).keep_alive(axum::response::sse::KeepAlive::default())
}

/// GET /api/activity — 传输中**只读**聚合视图（BUG-077 方案 (a)）。
///
/// 把本进程内存里的普通下载任务，与 orig-tg（9877）的缓存任务合并成统一 `TaskView`。
/// 语义与端点边界（改动前必读 `activity.rs` 顶部五条铁律）：
/// - **只读**：不写任何一侧的存储；
/// - **控制分流**：写操作仍走 `/api/downloads/:id` 与 `/api/cache/*`，这里只给
///   `control`（归属侧 + 原生 id）与 `actions`（真实具备的动词）；
/// - **不给统一删除**，对 TG 侧**不给暂停/继续**（无真续传，那会是假能力）；
/// - **恒 200**：9877 不可达时降级为「该来源不可用」，普通下载任务照常返回。
///
/// 复用现有 `/api/events` 广播做刷新触发 —— **不新建 SSE 通道**（架构裁定）；
/// 该通道只承载下载侧事件，TG 侧由前端按轮询周期一并拉回。
async fn activity(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ActivityQuery>,
) -> axum::Json<ActivitySnapshot> {
    axum::Json(activity::collect(&st, q.scope()).await)
}

/// BUG-392：**统一列表端点** —— 全来源（插件/TG 入库 + 原生引擎 + BT）一个列表。
///
/// 此前 `/api/downloads` 只回引擎原生面（于是它长期只挂着 1 条 mock 夹具，被读成
/// 「数据只有一条」），统一聚合面却是另一个端点 `/api/activity`；UI 只认后者，
/// 两个 endpoint 各说一半。用户共识：下载只有**一个列表接口**。
/// 原引擎原生列表端点 `/api/downloads/native` 已于 **BUG-466 删除**（它是统一改造时
/// 自造的分裂端点）；引擎原生细节字段（`destPath`/`url`/`connections`…）改为**并入
/// 本统一列表**的 download 行 —— 单一端点即完整真源，UI 不再有第二个列表端点可调。
async fn list_unified(
    State(st): State<Arc<AppState>>,
    Query(q): Query<ActivityQuery>,
) -> axum::Json<ActivitySnapshot> {
    // BUG-564：缺省 scope=all —— 唯一列表接口的语义就是「进入即全量」。
    axum::Json(activity::collect(&st, q.list_scope()).await)
}

/// BUG-392：**统一状态变更接口**的 TG 侧代理。
///
/// 共识是「一个列表接口 + 一个状态变更接口」。此前 TG 入库行的取消/重试/优先下载
/// 由前端**直连 orig-tg**（`/api/tg/cache/tasks/...`），UI 同时认两个域 ——
/// orig-tg 重启顺延端口后前端手里是旧端口，动作全失败而列表照常显示。
/// 现在由 daemon 服务端分流：端口真源只有 `st.tg_port_state()` 一处（BUG-318）。
///
/// **不造假**：TG 无断点续传 ⇒ pause/resume 一律 422（activity.rs 五铁律④）。
/// 控制类端点的错误形态：**带响应体**（BUG-546）。
///
/// 原来统一用裸 `StatusCode`，于是 `tg_control` 把上游的 404/409 折叠成 502 且没有
/// 任何说明 —— 用户只看到「502 Bad Gateway」+ 一条编码过的 URL，既不知道是哪个任务、
/// 也不知道是「任务不存在」还是「服务挂了」。
type CtrlErr = (StatusCode, axum::Json<serde_json::Value>);

fn ctrl_err(code: StatusCode, error: &str, extra: serde_json::Value) -> CtrlErr {
    let mut body = serde_json::json!({"error": error});
    if let (Some(obj), Some(src)) = (body.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            obj.insert(k.clone(), v.clone());
        }
    }
    (code, axum::Json(body))
}

async fn tg_control(
    st: &AppState,
    id: &str,
    action: &str,
) -> Result<serde_json::Value, CtrlErr> {
    let base = format!("http://127.0.0.1:{}", st.tg_port_state());
    // BUG-569：**一律打新路由组 `/api/cache/*`**（`orig-tg/src/cache.rs::router`，
    // record 面的唯一真源）。旧别名 `/api/tg/cache/*` 缺 `tasks/:id/retry` —— 走它
    // 就是恒 404（用户实测 TG 任务走 `/api/downloads/tg:234` 重试时 404 的根因）。
    // 唯一例外是 `tasks/all`（全量快照），它只在旧别名里存在，见 `activity.rs`。
    let (method, url, body) = tg_control_req(&base, id, action).map_err(|(code, msg, extra)| {
        let mut payload = serde_json::json!({"id": format!("tg:{id}"), "action": action});
        if let Some(x) = extra {
            payload["extra"] = x;
        }
        ctrl_err(code, msg, payload)
    })?;
    let mut req = match method {
        "DELETE" => st.http.delete(&url),
        _ => st.http.post(&url),
    };
    if let Some(b) = body {
        // reqwest 未开 `json` feature：手写 content-type + body，语义等价。
        req = req
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(b.to_string());
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            // 只有「连不上 orig-tg」才是 502，且原因要写清楚是哪一侧坏了。
            return Err(ctrl_err(
                StatusCode::BAD_GATEWAY,
                "orig-tg unreachable",
                serde_json::json!({"id": format!("tg:{id}"), "detail": e.to_string()}),
            ));
        }
    };
    let status = resp.status();
    if !status.is_success() {
        // BUG-546：**透传上游状态码**（404 没有这个任务 / 409 不可重试 / 422 语义不支持），
        // 并把上游 body 原样带出（是 JSON 就展开，不是就放 detail 字符串）。
        // 折叠成 502 会把「这个任务不存在」伪装成「服务挂了」——两者用户的处置完全不同。
        let code = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let raw = resp.text().await.unwrap_or_default();
        let detail = serde_json::from_str::<serde_json::Value>(&raw)
            .unwrap_or_else(|_| serde_json::Value::String(raw));
        return Err(ctrl_err(
            code,
            "orig-tg rejected the action",
            serde_json::json!({
                "id": format!("tg:{id}"),
                "action": action,
                "upstreamStatus": status.as_u16(),
                "detail": detail,
            }),
        ));
    }
    Ok(serde_json::json!({"id": format!("tg:{id}"), "action": action}))
}

/// `tg_control` 的**纯映射**（无 IO，可单测）：动作 → (method, url, body)。
///
/// BUG-585：`cancel` 与 `delete` **必须**是两个端点——
/// - cancel → `POST /api/cache/tasks/cancel` + body `{"ids":[id]}`（`cancel_task_kernel`，
///   BUG-249/257 单飞真源：停传输、记录保留、可重试）；BUG-929 起 `ids` 不再挂 query；
/// - delete → `DELETE /api/cache/tasks/:id`（`delete_task`，唯一合法删记录路径）。
/// BUG-569 迁移新路由组时把两者错并成一个 DELETE——「取消」实为删记录，
/// 取消后任务连同重试入口一起消失（无法再开）。
fn tg_control_req(
    base: &str,
    id: &str,
    action: &str,
) -> Result<(&'static str, String, Option<serde_json::Value>), (StatusCode, &'static str, Option<serde_json::Value>)>
{
    match action {
        "cancel" => Ok((
            "POST",
            format!("{base}/api/cache/tasks/cancel"),
            // BUG-929：写参数入 body；daemon 转发也不再自己拼 `?ids=`。
            Some(serde_json::json!({"ids": [id]})),
        )),
        "delete" => Ok(("DELETE", format!("{base}/api/cache/tasks/{id}"), None)),
        "retry" => Ok((
            "POST",
            format!("{base}/api/cache/tasks/{id}/retry"),
            None,
        )),
        // 优先下载（BUG-277）：置顶数值由 orig-tg 算，前端只给意图。
        "prefer" => Ok((
            "POST",
            format!("{base}/api/cache/tasks/{id}/priority"),
            Some(serde_json::json!({"top": true})),
        )),
        "unprefer" => Ok((
            "POST",
            format!("{base}/api/cache/tasks/{id}/priority"),
            Some(serde_json::json!({"priority": 0})),
        )),
        "pause" | "resume" => Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            "tg tasks have no resume; retry restarts the task",
            None,
        )),
        _ => Err((StatusCode::BAD_REQUEST, "unknown action", None)),
    }
}

/// BUG-876：代理出参的**唯一真源**。`GET /api/config`、`PUT /api/config/proxy`、
/// `GET /api/config/defaults` 三处共用，禁止各自拼一份（拼出来必然漂移）。
///
/// `tg_env = None` 只用于「引擎默认值」：默认值不得掺入本机 `tg/config.json`，
/// 否则「重置本区」会把这台机器当前的代理值当成出厂默认写回去。
///
/// `tgEffective` / `tgSource` 是 daemon 用 [`crate::state::resolve_tg_env`] **算出来**
/// 的下一次 spawn 会注入的值，不是「用户填了什么」——两者分开，界面才能如实回答
/// 「配了」和「实际走的是哪份」这两个不同的问题。
/// 代理面板的插件通道**唯一来源**：注册表里声明 `proxy_support != none` 的插件。
/// 动态生成，不在任何 handler / 前端组件里枚举插件 id（M11 判据 1）。
fn proxy_plugin_entries() -> Vec<crate::plugins::RegistryEntry> {
    let root = crate::state::tg_data_dir().join("plugins");
    crate::plugins::PluginRegistry::open(&root)
        .entries()
        .to_vec()
}

/// 每个已注册且支持代理的插件一条通道视图（M10：用户要能在代理面板看到「在线流入库」）。
/// `mode`/`url` 是用户选择，`effective`/`source` 是 daemon 算出的真实注入值，
/// 两者分开才能如实回答「配了什么」与「实际走哪份」（BUG-920 同纪律）。
fn plugin_proxies_out(
    cfg: &crate::config::Config,
    entries: &[crate::plugins::RegistryEntry],
) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for e in entries
        .iter()
        .filter(|e| e.manifest.proxy_support != crate::plugins::ProxySupport::None)
    {
        let id = e.manifest.id.as_str();
        map.insert(
            e.manifest.id.clone(),
            serde_json::json!({
                "label": e.manifest.label,
                "support": e.manifest.proxy_support,
                "mode": cfg.plugin_mode_out(id).as_str(),
                "url": cfg.plugin_url_out(id),
                "effective": cfg.effective_plugin_url(id),
                "source": cfg.effective_plugin_source(id),
            }),
        );
    }
    serde_json::Value::Object(map)
}

fn proxy_out(
    cfg: &crate::config::Config,
    tg_env: Option<&crate::state::TgLaunchEnv>,
    plugin_entries: Option<&[crate::plugins::RegistryEntry]>,
) -> serde_json::Value {
    serde_json::json!({
        // BUG-935 第五次裁定：顶层 Global ⇄ Independent 互斥排他。
        // 全局模式下档位是**派生值**，channelsEditable=false 让界面无法表达
        // 「各插件单独配置」；独立模式下档位才是可编辑的用户选择。
        "strategy": cfg.proxy_strategy.as_str(),
        "globalEnabled": cfg.global_enabled,
        "channelsEditable": cfg.channels_editable(),
        "proxyUrl": cfg.proxy_url,
        "downloadMode": cfg.download_mode_out().as_str(),
        "downloadUrl": cfg.download_proxy.url,
        "tgMode": cfg.tg_mode_out().as_str(),
        "tgUrl": cfg.tg_proxy.url,
        // BUG-948：HTTP(S) 出口通道显式分卡。
        "httpMode": cfg.http_mode_out().as_str(),
        "httpUrl": cfg.http_proxy.url,
        // 实际生效值由引擎算，前端不得自己从输入框推导。
        "downloadEffective": cfg.effective_download_url(),
        "tgEffective": tg_env.and_then(|e| e.proxy.clone()),
        "tgSource": tg_env.and_then(|e| e.proxy_source.clone()),
        // BUG-948：HTTP(S) 出口实际生效地址（独立模式按本通道三档；全局模式由总开关派生）。
        "httpEffective": cfg.effective_http_url(),
        // BUG-907 / M11：插件代理通道按注册表动态生成（空 map = 没有插件声明代理）。
        "pluginProxies": plugin_entries
            .map(|es| plugin_proxies_out(cfg, es))
            .unwrap_or_else(|| serde_json::json!({})),
    })
}

/// GET /api/config — 当前 daemon 配置（供设置页初始化）。
///
/// **出参纪律（BUG-357）**：所有**路径**字段一律走 [`dir_out`] —— 同一响应里曾同时出现
/// `D:/OrigDown`、`D:\OrigDown`、`C:\Users\…` 三种斜杠形态，而前端要拿它们做「是否
/// 同一目录」的比较与展示 ⇒ 必然误判（用户原话「返回的路径混乱错误」）。
async fn get_config(State(st): State<Arc<AppState>>) -> axum::Json<serde_json::Value> {
    // 先把配置读成一个**不含 guard 的快照**：`plugins_snapshot` 要 await（探活子进程），
    // 而 `RwLockReadGuard` 跨 await 会让整个 future 变成 !Send ⇒ axum 直接报
    // `Handler` 未实现（实测踩过，报错完全看不出根因是 guard）。
    let proxy_plugin_entries = proxy_plugin_entries();
    let (
        download_dir,
        library_root,
        effective_root,
        manual_root,
        max_connections,
        classify_enabled,
        classify_rules,
        proxy,
        cors_origins,
        tg_credential_source,
    ) = {
        let cfg = st.cfg();
        let map = cfg.classify.merged_map();
        let mut sorted: Vec<(String, String)> = map.into_iter().collect();
        sorted.sort();
        let rules: serde_json::Map<String, serde_json::Value> = sorted
            .into_iter()
            .map(|(k, v)| (k, serde_json::Value::String(v)))
            .collect();
        (
            cfg.download_dir.as_deref().map(dir_out),
            dir_out(&crate::config::library_root(&cfg)),
            dir_out(&crate::config::effective_download_root(&cfg)),
            dir_out(&crate::config::manual_download_root(&cfg)),
            cfg.max_connections,
            cfg.classify.enabled,
            rules,
            // BUG-876：TG 的有效代理与来源一律由 resolve_tg_env 算，不在响应里
            // 另写一套「大概是这样」的推断。
            // BUG-1095：同一份解析结果同时供代理与凭证出参，禁止两处各算一遍漂移。
            proxy_out(
                &cfg,
                Some(&crate::state::resolve_tg_env(&cfg, &crate::state::tg_data_dir())),
                Some(&proxy_plugin_entries),
            ),
            cfg.cors_origins.clone(),
            {
                let env = crate::state::resolve_tg_env(&cfg, &crate::state::tg_data_dir());
                // 只回来源与掩码 —— 完整 api_hash 绝不进 HTTP 响应（BUG-1095 判据 4）。
                serde_json::json!({
                    "source": env.credential_source.as_deref().unwrap_or("none"),
                    "apiIdMasked": env.api_id_mask,
                    "apiHashMasked": env.api_hash_mask,
                    "updatedAt": env.credential_updated_at,
                })
            },
        )
    };
    let plugins = plugins_snapshot(&st).await;
    // BUG-856：注册表读/解析失败必须随配置一起下发 —— 否则前端只能看到
    // 「已装插件列表为空」，把「读不出来」误读成「没装」（BUG-176 同族）。
    let registry_error = plugins_registry_error();
    let logs_dir = log_dir();
    axum::Json(serde_json::json!({
        // daemon 实际监听端口（可能与配置端口不同：保留区顺延，BUG-178）。
        // 前端与桌面壳一律读它，不得各自硬编码 9876。
        "port": st.port,
        "download_dir": download_dir,
        // BUG-323（用户 2026-10-16 裁定）：库根 = `<生效下载路径>/.orighub/library`，
        // **派生值**（2026-10-21「内部文件不入治理」把它挪进引擎工作区，下载根顶层
        // 只留用户内容）。
        // 键名由 `library_dir` 改为 `library_root` —— 值语义变了（不再是可配项），
        // 沿用旧键名会让调用方以为它还能被写回去。
        "library_root": library_root,
        // 生效下载路径（= 受管根 / 权限边界）：配置值或平台默认。前端「当前生效」
        // 直出它，不自己拼（拼出来必然与引擎漂移）。
        "effective_download_root": effective_root,
        // BUG-323：手动下载**未配置** `download_dir` 时的实际默认根
        // （= 名义默认过禁用盘规则后的值：`~/Downloads` 在 C: 上 ⇒ D:/OrigDown）。
        // 前端用它作占位，不自己拼路径。
        "manual_download_root": manual_root,
        // **名义**系统默认下载目录（Windows = SHGetKnownFolderPath(FOLDERID_Downloads)，
        // 如 C:/Users/<user>/Downloads）—— 仅名义值：用户 2026-10-19 裁定
        // 「~/Downloads是默认设置,但是不使用,改用加载配置的D盘设置」，实际落点看
        // `manual_download_root` / `effective_download_root`（两者都会把 C: 改道到 D:）。
        // 保留下发只为让前端能显示「默认是什么」，不得直接当写点。
        "default_download_dir": dir_out(&orig_core::paths::default_download_dir()),
        "max_connections": max_connections,
        "classify_enabled": classify_enabled,
        "classify_rules": classify_rules,
        "proxy": proxy,
        // BUG-1065：用户可增删的 CORS 源 + 只读内置基线；前端只编辑前者。
        "cors_origins": cors_origins,
        "default_cors_origins": crate::config::DEFAULT_CORS_ORIGINS,
        // 插件清单（BUG-358）：契约里**不得**再出现 `tg_enabled` 这类把插件名写死的键
        // （用户原话：「"tg_enabled"这些都是什么？毫无共通性…我把TG改成BB，这个还能用吗？」）。
        // 前端按 `id` 取自己那一份，不认识就跳过 ⇒ 换插件不需要改前端。
        "plugins": plugins,
        // BUG-1095：TG 凭证来源与掩码（单一真源，前端设置页/工作台共用）。
        // 只含 source + 掩码 + 更新时间，绝无完整 api_hash。
        "tgCredentialSource": tg_credential_source,
        // BUG-856：`null` = 正常（含尚未创建注册表）；非空 = 读/解析失败的原因。
        "registryError": registry_error,
        // 调试日志（BUG-243）：把**路径**下发给设置-关于页，用户出错时能直接去查，
        // 不必先问「日志在哪」。目录与文件同源（`state::log_dir()`），前端不拼路径。
        // orig-tg.log = 子进程完整 stdout/stderr（启动失败原因就在里面）；
        // errors.log  = daemon 记录的核心错误（append-only）。
        "logs": {
            "dir": dir_out(&logs_dir),
            "orig_tg": dir_out(&logs_dir.join("orig-tg.log")),
            "errors": dir_out(&logs_dir.join("errors.log")),
        },
    }))
}

#[derive(Deserialize)]
pub struct CorsUpdateReq {
    /// 用户源整表替换；内置默认源不在此列。
    pub origins: Vec<String>,
}

/// PUT /api/config/cors — 增加 / 删除 WEB 访问源（BUG-1065）。
///
/// 先校验并持久化到 clone，再替换运行态；持久化失败时内存保持原值。
/// CORS 层从 `AppState.cfg()` 每次请求求值，因此本端点写完立即生效，无需重启。
async fn put_config_cors(
    State(st): State<Arc<AppState>>,
    Json(req): Json<CorsUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    let mut origins: Vec<String> = Vec::new();
    for raw in req.origins {
        let normalized = crate::config::normalize_origin(&raw).ok_or_else(|| {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("invalid CORS origin: {raw}"),
            )
        })?;
        if !origins.contains(&normalized) {
            origins.push(normalized);
        }
    }
    {
        let mut candidate = st.cfg().clone();
        candidate.cors_origins = origins.clone();
        candidate.save_cors_origins("download-engine.toml").map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("persist CORS origins: {e}"),
            )
        })?;
        st.cfg_mut().cors_origins = origins.clone();
    }
    st.notify_config_changed("cors_origins");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "cors_origins": origins,
        "default_cors_origins": crate::config::DEFAULT_CORS_ORIGINS,
    })))
}

/// 路径字段的统一出参形态（BUG-357）。
///
/// 正向斜杠 + 折叠重复分隔符。**只作用于下发的字符串**，不改内部语义：
/// 边界判定/落点仍用 `PathBuf`，但凡是"给外面看/给外面比"的路径，形态必须唯一 ——
/// `D:\OrigDown` 与 `D:/OrigDown` 是同一个目录，前端按字符串比较却会判成两个。
///
/// 2026-10-22：实现收敛到 [`orig_core::paths::to_wire`]（同一个规则只能有一份）。
/// 保留本函数只是为了让调用点读起来仍是「出参形态」，逻辑不再重复。
fn dir_out(p: &std::path::Path) -> String {
    orig_core::paths::to_wire(p)
}

/// `GET /api/config/resolver` 的出参构造（纯函数，便于单测）。
///
/// 只读暴露 resolver/加速点配置：开关 + 探测超时 + 内置镜像前缀，并以 `sources`
/// 形态暴露给前端（BUG-992 弹窗选择块）与 installer（短超时探测，失败回退直连）。
/// 本端点**不带写操作**——开关/前缀的配置走既有 toml，这里只读数。
///
/// `sources[].from` 当前只有 `builtin`（内置镜像清单）；插件供给源（BUG-991 ② 后续）
/// 接入后追加 `from: "plugin"` 条目，前端零硬编码、按条目渲染。
pub fn resolver_config_value(cfg: &crate::config::ResConfig) -> serde_json::Value {
    let sources: Vec<serde_json::Value> = cfg
        .mirror_prefixes
        .iter()
        .map(|p| {
            serde_json::json!({
                "id": p,
                "label": p,
                "prefix": p,
                "from": "builtin",
                "healthy": null,
                "reason": null,
            })
        })
        .collect();
    serde_json::json!({
        "enabled": cfg.enabled,
        "probe_timeout_ms": cfg.probe_timeout_ms,
        "mirror_prefixes": cfg.mirror_prefixes,
        "sources": sources,
    })
}

/// 把插件贡献的 resolver sources 合并进配置出参（BUG-1134 S2a）。
/// 纯函数：内置源在前、插件源在后；每条插件源打 `from:"plugin"` + `pluginId`，
/// 前端据此渲染徽标（`AddDownloadDialog.tsx:395-399`）。无贡献时**逐字段不变**，
/// 保证「没装插件 = 现在的样子」（设计原则 P3）。
pub fn merge_plugin_sources(
    mut base: serde_json::Value,
    contributions: &[crate::plugins::CapabilityContribution],
) -> serde_json::Value {
    if contributions.is_empty() {
        return base;
    }
    let Some(sources) = base.get_mut("sources").and_then(|v| v.as_array_mut()) else {
        return base;
    };
    for c in contributions {
        let Some(items) = c.data.get("sources").and_then(|v| v.as_array()) else {
            continue;
        };
        for item in items {
            let mut s = item.clone();
            if let Some(obj) = s.as_object_mut() {
                obj.insert("from".into(), serde_json::Value::String("plugin".into()));
                obj.insert(
                    "pluginId".into(),
                    serde_json::Value::String(c.plugin_id.clone()),
                );
                // 插件源默认健康态未知，由前端探测后回填。
                obj.insert("healthy".into(), serde_json::Value::Null);
                obj.insert("reason".into(), serde_json::Value::Null);
            }
            sources.push(s);
        }
    }
    base
}

/// 把弹窗选中的 source id 列表解析成真实加速 prefix（BUG-1134 S2b）。
///
/// - 内置源 id == prefix，直接保留。
/// - 插件源 id 形如 `<plugin-id>:<short-id>`：从该插件的 resolver 贡献里
///   按 `sources[].id` 找到对应 `prefix`。
/// - 解析不到的 id 丢弃（不猜、不阻断）；最终交给 `effective_mirror_source` 限定候选。
pub fn resolve_accel_prefixes(
    selected_ids: Option<&[String]>,
    builtin_prefixes: &[String],
    plugin_sources: &[serde_json::Value],
) -> Option<Vec<String>> {
    // None = 弹窗未限定子集 ⇒ 返回 None 让下游保留全量（不可返回空数组，
    // 否则 effective_mirror_source 的 retain 会清空候选）。
    let ids = selected_ids?;
    let mut out = Vec::new();
    for id in ids {
        // 内置源：id 就是 prefix 本身
        if builtin_prefixes.contains(id) {
            out.push(id.clone());
            continue;
        }
        // 插件源：id 是 `<plugin-id>:<short>`，在贡献里按 id 精确匹配取 prefix
        let found = plugin_sources.iter().find_map(|c| {
            c.get("sources")?.as_array()?.iter().find_map(|s| {
                (s.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
                    .then(|| s.get("prefix").and_then(|v| v.as_str()).map(str::to_string))
                    .flatten()
            })
        });
        if let Some(prefix) = found {
            out.push(prefix);
        }
        // 解析不到的 id 直接丢弃，不猜、不阻断
    }
    Some(out)
}

/// GET /api/config/resolver — 只读加速点/能力端点（BUG-991 ② / BUG-1134 S2a）。
///
/// 不加写操作：配置走 toml。installer 与前端只读这里，installer 探测失败即回退直连，
/// 绝不阻断装工具（BUG-806 牙齿）。S2a 起追加已启用插件的 resolver 贡献。
async fn get_config_resolver(
    State(st): State<Arc<AppState>>,
) -> axum::Json<serde_json::Value> {
    let cfg = st.cfg().resolver.clone();
    let base = resolver_config_value(&cfg);
    let root = crate::state::tg_data_dir().join("plugins");
    let reg = crate::plugins::PluginRegistry::open(&root);
    let contributions = reg.capabilities("resolver");
    axum::Json(merge_plugin_sources(base, &contributions))
}

/// 插件注册表 —— **契约的唯一声明点**（BUG-358）。
///
/// 用户 2026-10-21 裁定：「最初定义就是以共通插件化来做…我把TG改成BB，这个还能用吗？
/// 插件是要即插即用的，当前设计实现完全错误」。
///
/// 加一个插件 = 这里加一行 + 实现它的监督器（spawn/探活/重启）。**前端与
/// `/api/config` 契约都不需要改** —— 它们只认 `id`，不认 `tg`。
struct PluginSpec {
    /// 稳定标识（前端按它取；**不得**出现在 `/api/config` 的顶层键里）。
    id: &'static str,
    /// 展示名（界面文案的唯一来源，前端不再自己写「Telegram」）。
    label: &'static str,
    /// 运行形态（`interfaces.md` §1.7）：`service` = 长驻服务（spawn+探活自愈）、
    /// `binary` = 按任务调用的单体二进制（无端口、无启停子进程、进程即终）。
    kind: &'static str,
    /// 数据供给声明（`interfaces.md` §1.6）：`provides ⊆ {tasks, health, control}`。
    /// binary 型现阶段不供数据面（ffmpeg 转码事件走 push 属 M-P2 任务），空集。
    provides: &'static [&'static str],
    /// 插件代理出口支持度（BUG-907）。驱动设置页 per-plugin 代理开关的显隐与强制态。
    proxy_support: crate::plugins::ProxySupport,
}

const PLUGIN_TG: &str = "tg";

const PLUGINS: &[PluginSpec] = &[
    PluginSpec {
        id: PLUGIN_TG,
        label: "Telegram",
        kind: "service",
        provides: &["tasks", "health", "control"],
        proxy_support: crate::plugins::ProxySupport::Optional,
    },
    // BUG-238（用户 2026-10-29 裁定 ffmpeg 插件最高优先级）：binary 型首批两插件。
    // 注册即对前端可见（设置-关于从注册表渲染，不再逐个手写）；ffmpeg 转码
    // 能力本身在 orig-tg 既有链路上，这里先落「身份 + 探测 + 呈现」。
    PluginSpec {
        id: "ffmpeg",
        label: "FFmpeg",
        kind: "binary",
        provides: &[],
        // BUG-907：ffmpeg 是本地转码，不通过代理出口 ⇒ none ⇒ UI 隐藏代理开关。
        proxy_support: crate::plugins::ProxySupport::None,
    },
    PluginSpec {
        id: "ytdlp",
        label: "yt-dlp",
        kind: "binary",
        provides: &[],
        proxy_support: crate::plugins::ProxySupport::Optional,
    },
];

// ---- binary 型插件探测（BUG-238 M-P2 设置面） ----

/// binary 插件（ffmpeg / yt-dlp）的探测结果。 camelCase：前端契约边界。
#[derive(Debug, Clone, serde::Serialize)]
struct BinaryToolStatus {
    installed: bool,
    /// 解析来源（BUG-237 §3.4.1 三档来源，手动 > 托管 > 系统 PATH）：
    /// `manual` = env 显式指定 / `managed` = 应用内 bin / `path` = 系统 PATH。
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'static str>,
    /// `<bin> --version` 首行（ffmpeg 用 `-version`）；探测失败缺省。
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    /// 探测失败的原因（BUG-652）：spawn 错误 / 退出码 / stderr 首行。
    ///
    /// 为什么必须回报：旧实现把失败吞成 `version: null`，设置页只能显示一个
    /// 「插件错误」——用户截图里那个 Windows 弹窗（`yt-dlp.exe 0xc0000142`）
    /// 与界面上的红字之间**没有任何可追的线索**，只能靠猜。
    ///
    /// JSON 键必须是 `probeError`：前端的 `DaemonPlugin.probeError` 与
    /// 「服务崩溃」的 `lastError` 是两个概念（二进制探针失败 ≠ 服务挂了），
    /// 键名混用会让「插件错误」和「服务未运行」在界面上重新长成同一句话。
    #[serde(rename = "probeError", skip_serializing_if = "Option::is_none")]
    probe_error: Option<String>,
}

/// 应用内 bin 目录（BUG-572 同款推导）：`%LOCALAPPDATA%\OrigHub\bin`，
/// 缺失时按 `%USERPROFILE%\AppData\Local` 确定性推导。
fn app_bin_dir() -> Option<std::path::PathBuf> {
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        if !l.trim().is_empty() {
            return Some(
                std::path::PathBuf::from(l)
                    .join("OrigHub")
                    .join("bin"),
            );
        }
    }
    std::env::var("USERPROFILE").ok().and_then(|u| {
        let u = u.trim().to_string();
        (!u.is_empty())
            .then(|| {
                std::path::PathBuf::from(u)
                    .join("AppData")
                    .join("Local")
                    .join("OrigHub")
                    .join("bin")
            })
    })
}

/// 纯函数解析链（便于单测，不读 env 无副作用）：explicit(手动) → managed(应用内 bin) →
/// path(系统 PATH 逐目录)。返回 `(路径, 来源档)`。
fn resolve_binary_tool_from(
    exe: &str,
    explicit: Option<&str>,
    app_bin: Option<&std::path::Path>,
    path_var: Option<&str>,
) -> Option<(std::path::PathBuf, &'static str)> {
    // ① 手动：env 指定路径必须真实存在才算，否则顺延下一档（不让配置指错路把
    //    「PATH 里明明有」的兜底吞掉）。
    if let Some(v) = explicit {
        let p = orig_core::paths::expand_tilde(v.trim());
        if p.is_file() {
            return Some((p, "manual"));
        }
    }
    // ② 托管：应用内 bin（安装器/托管安装的落点）。
    if let Some(d) = app_bin {
        let p = d.join(exe);
        if p.is_file() {
            return Some((p, "managed"));
        }
    }
    // ③ 系统 PATH：逐目录 stat（不做 CreateProcess 探测，stat 已足够且无副作用）。
    if let Some(path_var) = path_var {
        for dir in path_var.split(';') {
            if dir.trim().is_empty() {
                continue;
            }
            let p = std::path::Path::new(dir).join(exe);
            if p.is_file() {
                return Some((p, "path"));
            }
        }
    }
    None
}

/// 版本探测：`ffmpeg/ffprobe` 用 `-version`，其余（yt-dlp 等）用 `--version`。
///
/// BUG-652（2026-10-31）：旧实现 3s 超时 + 每 60s 重跑一次子进程。
/// 实测 `yt-dlp.exe --version` 稳定要 **2.3s**（PyInstaller onefile 每次启动都要
/// 把 23MB 解包到 `%TEMP%`），3s 预算在磁盘/杀软抖动时必然超时 ⇒ `version: null`
/// ⇒ 设置页「插件错误」；而超时的子进程仍在解包，紧接着的下一次启动会撞上
/// 半初始化的运行环境，Windows 弹出 `yt-dlp.exe - 0xc0000142`（DLL 初始化失败）。
/// 现在：① 超时 20s（足够冷启动）；② 结果按「二进制文件的 mtime+size」**持久记忆**，
/// 文件没换就再也不 spawn（频率从每 60s 一次降到每次换二进制一次）；
/// ③ 失败原因逐字回报，不再吞成 null。
async fn binary_tool_version(p: &std::path::Path, exe: &str) -> Result<String, String> {
    let arg = if exe.starts_with("ffmpeg") || exe.starts_with("ffprobe") {
        "-version"
    } else {
        "--version"
    };
    let out = match tokio::time::timeout(
        Duration::from_secs(20),
        // BUG-660：必须走 `hidden_tokio_command` —— daemon 是 GUI 子系统（无控制台），
        // 直接 spawn 控制台程序会让 Windows 新建一个控制台会话（Win11 = 新 Terminal
        // 标签，标题就是 yt-dlp.exe 的路径）。这里曾是「一堆标签」的直接来源。
        orig_core::proc::hidden_tokio_command(p).arg(arg).output(),
    )
    .await
    {
        Err(_) => return Err("timeout after 20s".to_string()),
        Ok(Err(e)) => return Err(format!("spawn failed: {e}")),
        Ok(Ok(o)) => o,
    };
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let line = text.lines().next().unwrap_or("").trim().to_string();
    if !line.is_empty() {
        return Ok(line);
    }
    // stdout 空 ⇒ 必须报**为什么**（退出码 + stderr 首行）。
    // 0xc0000142 这类 Windows 初始化失败会以巨大的负退出码出现，宁可原样抛。
    let err_line = String::from_utf8_lossy(&out.stderr)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    Err(match (out.status.code(), err_line.is_empty()) {
        (Some(c), true) => format!("exited with code {c}, empty stdout"),
        (Some(c), false) => format!("exited with code {c}: {err_line}"),
        (None, true) => "terminated by signal, empty stdout".to_string(),
        (None, false) => format!("terminated by signal: {err_line}"),
    })
}

/// 探测 + 30s TTL 缓存（`/api/config` 是高频端点，子进程探测不能每次都跑）。
/// 失败结果同样缓存：未安装是稳定事实，逐请求重探纯属浪费。
static BINARY_STATUS_CACHE: OnceLock<RwLock<Option<(Instant, std::collections::HashMap<&'static str, BinaryToolStatus>)>>> =
    OnceLock::new();

/// 是否已有一次后台刷新在跑（防重入，见 [`spawn_binary_status_refresh`]）。
static BINARY_STATUS_REFRESHING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// 缓存 TTL：过期后**不阻塞请求**，返回旧值并另起后台刷新（见 [`binary_plugin_statuses`]）。
const BINARY_STATUS_TTL: Duration = Duration::from_secs(60);

/// 版本探测结果的**跨 TTL 记忆**（BUG-652）：键 = (路径, mtime 纳秒, 字节数)。
///
/// 为什么 TTL 之外还要这一层：`yt-dlp.exe` 是 PyInstaller onefile，每次启动都要
/// 解包 23MB（实测 2.3s）。旧实现只要 TTL 过期就重新 spawn —— 每天几百次解包，
/// 换来的信息却一个字都没变。二进制文件本身没换（mtime+size 相同）时，版本
/// 不可能变，直接复用上次结论（含失败结论），一次 spawn 都不打。
static BINARY_VERSION_MEMO: OnceLock<RwLock<std::collections::HashMap<String, (Option<String>, Option<String>)>>> =
    OnceLock::new();

/// 取 (路径, mtime, size) 指纹；拿不到 stat 时回退成只用路径（宁可多 spawn 一次）。
fn binary_fingerprint(p: &std::path::Path) -> String {
    let meta = std::fs::metadata(p).ok();
    let mtime = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let len = meta.map(|m| m.len()).unwrap_or(0);
    format!("{}|{}|{}", p.to_string_lossy(), mtime, len)
}

/// 带记忆的版本探测：命中即返回，未命中才 spawn 一次（超时 20s）。
async fn binary_tool_version_cached(
    p: &std::path::Path,
    exe: &str,
) -> (Option<String>, Option<String>) {
    let key = binary_fingerprint(p);
    let slot = BINARY_VERSION_MEMO.get_or_init(|| RwLock::new(std::collections::HashMap::new()));
    if let Some(hit) = slot
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return hit;
    }
    let (version, last_error) = match binary_tool_version(p, exe).await {
        Ok(v) => (Some(v), None),
        Err(e) => (None, Some(e)),
    };
    slot.write()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (version.clone(), last_error.clone()));
    (version, last_error)
}

/// 真正跑子进程的那一段（ffmpeg `-version` / yt-dlp `--version`）。
async fn compute_binary_statuses() -> std::collections::HashMap<&'static str, BinaryToolStatus> {
    let mut map = std::collections::HashMap::new();
    for spec in PLUGINS.iter().filter(|s| s.kind == "binary") {
        let (exe, env_var) = match spec.id {
            "ffmpeg" => ("ffmpeg.exe", "ORIG_FFMPEG_PATH"),
            // yt-dlp 官方发布名 yt-dlp.exe；兼容 .exe 缺省的 POSIX 形态。
            "ytdlp" => ("yt-dlp.exe", "ORIG_YTDLP_PATH"),
            _ => continue,
        };
        let resolved = resolve_binary_tool_from(
            exe,
            std::env::var(env_var).ok().as_deref(),
            app_bin_dir().as_deref(),
            std::env::var("PATH").ok().as_deref(),
        );
        let status = match resolved {
            Some((p, tier)) => {
                let (version, last_error) = binary_tool_version_cached(&p, exe).await;
                BinaryToolStatus {
                    installed: true,
                    source: Some(tier),
                    version,
                    path: Some(p.to_string_lossy().into_owned()),
                    probe_error: last_error,
                }
            }
            None => BinaryToolStatus {
                installed: false,
                source: None,
                version: None,
                path: None,
                probe_error: None,
            },
        };
        map.insert(spec.id, status);
    }
    map
}

/// 后台刷新一次缓存（正在刷新时直接返回，不排队）。
fn spawn_binary_status_refresh() {
    if BINARY_STATUS_REFRESHING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        let map = compute_binary_statuses().await;
        let slot = BINARY_STATUS_CACHE.get_or_init(|| RwLock::new(None));
        // 静态锁也可能被 poison：本文件本轮已把此类 unwrap 全部改成容忍（BUG-614）。
        *slot.write().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), map));
        BINARY_STATUS_REFRESHING.store(false, Ordering::SeqCst);
    });
}

/// 探测结果查询（stale-while-revalidate）。
///
/// BUG-626（2026-10-31 实测）：旧实现「TTL 到了就在请求路径上重算」——
/// `ffmpeg -version` + `yt-dlp --version` 两个子进程把 `/api/config` 拖到
/// **每 30 秒一次 ~4 秒**（实测 4.045s，其余请求 2ms）。前端 `getConfig` 带 1s
/// 冷却、SSE 重连也要读它，于是每次尖峰都把请求堆在连接池里 —— 这就是
/// 「配置/事件双请求爆炸」里被漏掉的那一半。现在过期只返回旧值并后台刷新，
/// 请求路径上永不跑子进程（**首次**调用除外：那时没有旧值可用）。
async fn binary_plugin_statuses() -> std::collections::HashMap<&'static str, BinaryToolStatus> {
    let slot = BINARY_STATUS_CACHE.get_or_init(|| RwLock::new(None));
    let cached = {
        let g = slot.read().unwrap_or_else(|e| e.into_inner());
        g.as_ref()
            .map(|(at, map)| (map.clone(), at.elapsed() >= BINARY_STATUS_TTL))
    };
    if let Some((map, stale)) = cached {
        if stale {
            spawn_binary_status_refresh();
        }
        return map;
    }
    // 首次：没有旧值可返回，同步算一次（进程启动后第一次 `/api/config`）。
    let map = compute_binary_statuses().await;
    *slot.write().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), map.clone()));
    map
}

/// 插件运行态快照（`/api/config` 与启停/重启端点的**同一份**出参）。
///
/// 字段名用 camelCase：这是给前端消费的契约，与其它 HTTP 边界一致（BUG 族：
/// snake/camel 混用会让参数被静默忽略）。`health` 只有实现了链路巡检的插件才有。
/// 插件注册表的读/解析失败原因（BUG-856）。`None` = 正常或文件尚未创建。
fn plugins_registry_error() -> Option<String> {
    let root = crate::state::tg_data_dir().join("plugins");
    crate::plugins::PluginRegistry::open(&root)
        .load_error()
        .map(|e| e.to_string())
}

async fn plugins_snapshot(st: &Arc<AppState>) -> Vec<serde_json::Value> {
    // binary 型探测整体一次（带 30s 缓存），循环里只查表。
    let binaries = binary_plugin_statuses().await;
    let mut out = Vec::with_capacity(PLUGINS.len());
    for spec in PLUGINS {
        // 监督器按 id 分派：目前只有 TG 一家实现了 spawn/探活/自愈。
        // 新增插件时在这里加一条分支（前端无感），而不是在契约里加 `bb_enabled`。
        //
        // 读配置必须在**独立语句块**里取完：`RwLockReadGuard` 跨 await 会让 future
        // 变成 !Send（axum 只报「Handler 未实现」，看不出根因）。
        let enabled = if spec.id == PLUGIN_TG {
            let v = st.cfg().tg_enabled;
            v
        } else if spec.kind == "binary" {
            // binary 型无用户启停语义（§1.7）：`enabled` 如实 = 「可用」= 已安装。
            binaries.get(spec.id).map(|s| s.installed).unwrap_or(false)
        } else {
            false
        };
        let mut entry = serde_json::json!({
            "id": spec.id,
            "label": spec.label,
            "kind": spec.kind,
            "provides": spec.provides,
            "enabled": enabled,
            "proxySupport": spec.proxy_support,
        });
        if spec.kind == "binary" {
            // binary 型：无端口、无启停子进程（§1.7）—— 不发 port/running，
            // 发安装事实（来源档/版本/路径），设置页据此渲染。
            if let Some(s) = binaries.get(spec.id) {
                entry["installed"] = serde_json::json!(s.installed);
                entry["source"] = serde_json::json!(s.source);
                entry["version"] = serde_json::json!(s.version);
                entry["path"] = serde_json::json!(s.path);
                // BUG-652：探测失败的原因必须**跟着条目一起发出去**。
                // 上面这四个字段是照抄 struct 的，`probe_error` 漏在这个 list 之外时，
                // 界面永远拿不到原因 —— 又是一个「结构里有、接口上没有」的假修复，
                // 所以 `verify_bug652_binary_probe.cjs` 直接对着 HTTP 响应断言，不看 struct。
                if let Some(reason) = s.probe_error.as_deref() {
                    entry["probeError"] = serde_json::json!(reason);
                }
            }
        } else {
            let (running, port, last_error, health) = if spec.id == PLUGIN_TG {
                (
                    st.tg_is_running().await,
                    st.tg_port_state(),
                    st.tg_last_error(),
                    Some(st.tg_link_status()),
                )
            } else {
                (false, 0u16, None, None)
            };
            entry["running"] = serde_json::json!(running);
            entry["port"] = serde_json::json!(port);
            entry["lastError"] = serde_json::json!(last_error);
            if let Some(h) = health {
                // BUG-351：链路健康 + 自愈历史（`restarts`/`lastRestartAt` 让界面能如实说
                // 「最近重启过 N 次」，而不是在几百 ms 的重启窗口里恒绿）。
                entry["health"] = serde_json::json!({
                    "linkDown": h["link_down"],
                    "downStreak": h["down_streak"],
                    "confirmsRequired": h["confirms_required"],
                    "restarts": h["restarts"],
                    "lastRestartAt": h["last_restart_at"],
                    "reason": h["reason"],
                });
            }
        }
        out.push(entry);
    }
    // BUG-808：注册表（plugins.toml，不扫盘）里的第三方插件并入下发列表，前端统一渲染。
    let reg_root = crate::state::tg_data_dir().join("plugins");
    let reg = crate::plugins::PluginRegistry::open(&reg_root);
    for e in reg.entries() {
        let mut entry = serde_json::json!({
            "id": e.manifest.id,
            "label": e.manifest.label,
            "kind": e.manifest.kind,
            "provides": e.manifest.provides,
            "enabled": e.enabled,
            "registry": true,
            "installed": true,
            "proxySupport": e.manifest.proxy_support,
        });
        // BUG-848 §3.4：`ui` 存在 = 该插件自带声明式页面 ⇒ 侧栏自动出现一项，
        // 前端按 `plugin:<id>` 渲染，新增插件前端零改动（不再逐插件加分支）。
        if let Some(ui) = e.manifest.ui.as_deref() {
            entry["ui"] = serde_json::json!(ui);
        }
        // BUG-855：`hasService` = 该插件声明了数据服务地址。界面据此区分
        // 「插件没提供数据服务」（501，插件的事）与「提供了但连不上」（502，运行时的事）。
        entry["hasService"] = serde_json::json!(e.manifest.service.is_some());
        // BUG-1218 P0：注册表 service 插件和内置 TG 一样要暴露运行态与失败原因。
        // 否则端口冲突刷进日志、界面却只显示「已启用」，用户根本无法判断死活。
        if e.manifest.kind == "service" {
            let running = {
                let mut children = st.plugin_children.lock().await;
                children
                    .get_mut(&e.manifest.id)
                    .map(|c| c.try_wait().ok().flatten().is_none())
                    .unwrap_or(false)
            };
            let port = e
                .manifest
                .service
                .as_ref()
                .and_then(|s| crate::state::AppState::service_port(&s.base_url))
                .unwrap_or(0);
            entry["running"] = serde_json::json!(running);
            entry["port"] = serde_json::json!(port);
            entry["lastError"] = serde_json::json!(st.registry_last_error(&e.manifest.id));
        }
        out.push(entry);
    }
    out
}

/// 可安装插件目录（构建期常量）：hub 管理列表 → 2 个插件的 GitHub Release .ohplug 直链。
///
/// 这些是**插件分发地址**（运行期数据），不是任何业务站点域名；脱敏约束针对的是
/// 被分析站点的域名/品牌，与插件自身的分发源无关。
const PLUGIN_CATALOG: &[(&str, &str, &str, &str, &str)] = &[
    (
        "cdn-accel", "CDN 加速", "0.1.0", "GitHub CDN 加速候选源插件",
        "https://github.com/origadmin/orig-hub-plugin-cdn-accel/releases/download/v0.1.0/cdn-accel.ohplug",
    ),
    (
        "stream-ingest", "在线流入库", "0.2.1", "网页 HLS 流切片转视频并入库为 ohc 合集（代理由 hub 注入；浏览页为视频展览卡片墙）",
        "https://github.com/origadmin/orig-hub-plugin-stream-ingest/releases/download/v0.2.1/stream-ingest.ohplug",
    ),
];

/// `POST /api/plugins/install-from-url` 请求体：URL 必须精确命中 PLUGIN_CATALOG。
#[derive(Deserialize)]
struct InstallFromUrlReq {
    url: String,
    #[serde(default)]
    sha256: Option<String>,
}

/// POST /api/plugins/install-from-url — 从「可安装目录」的官方直链下载并安装（M3）。
///
/// 安全：URL **精确匹配** PLUGIN_CATALOG（`github.com/origadmin/...` 固定直链），
/// 不接受任意 URL —— 避免把 daemon 变成任意 URL 下载器（SSRF / 恶意包面）。
/// 下载后复用 `PluginRegistry::install` 的本地包契约（整包路径 + 可选 sha256）。
async fn post_plugin_install_from_url(
    State(st): State<Arc<AppState>>,
    Json(req): Json<InstallFromUrlReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    if !PLUGIN_CATALOG.iter().any(|(_, _, _, _, u)| *u == req.url) {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, "url is not in plugin catalog".to_string()));
    }
    // BUG-1097：代理真源只能是 daemon 配置。默认 reqwest 客户端会继承进程 env
    // （GUI 启动的 daemon 拿到了会话 HTTPS_PROXY=127.0.0.1:7001，但该代理 CONNECT 502），
    // 于是「hub 里没开代理」仍被 env 偷偷代理，GitHub 直链安装必挂。
    // 这里显式二选一：配了就用统一 HTTP 通道，没配就 no_proxy() 直连，绝不读 env。
    let proxy_url = st.cfg().effective_http_url();
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .connect_timeout(std::time::Duration::from_secs(10));
    builder = match proxy_url {
        Some(u) => {
            // socks5h = 远端 DNS，与 verify_proxy() 同一口径（socks5 本地解析会拿到污染 IP）。
            let url = u
                .replace("socks5://", "socks5h://")
                .replace("socks://", "socks5h://");
            match reqwest::Proxy::all(&url) {
                Ok(p) => builder.proxy(p),
                Err(e) => {
                    return Err((StatusCode::BAD_GATEWAY, format!("invalid plugin download proxy: {e}")))
                }
            }
        }
        None => builder.no_proxy(),
    };
    let client = builder
        .build()
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("build plugin download client: {e}")))?;
    let bytes = client
        .get(&req.url)
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("download plugin: {e}")))?
        .error_for_status()
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("download plugin: {e}")))?
        .bytes()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("read plugin bytes: {e}")))?;

    // 临时文件落系统 temp，扩展名 .ohplug；安装后删除。
    let tmp = std::env::temp_dir().join(format!("orig-plugin-{}.ohplug", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, &bytes).map_err(|e| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("write temp plugin: {e}"))
    })?;

    let result = {
        let _guard = PLUGIN_OP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::state::tg_data_dir().join("plugins");
        let mut reg = crate::plugins::PluginRegistry::open(&root);
        reg.install(&tmp, req.sha256.as_deref()).map(
            |r| r.manifest.id,
        )
    };
    let _ = std::fs::remove_file(&tmp);

    let plugin_id = result.map_err(|e| {
        (StatusCode::from_u16(e.code).unwrap_or(StatusCode::BAD_REQUEST), e.message)
    })?;
    // M6/F6：装上即可用——拉起 service + 置 enabled=true。失败原因带回响应，
    // 不让「装完是死条目」伪装成安装成功（包仍落盘，用户可在设置页启用重试）。
    let (activated, activate_error) = match st.activate_registry_plugin(&plugin_id).await {
        Ok(()) => (true, None),
        Err(e) => {
            crate::state::daemon_log(&format!("activate plugin {plugin_id} after install failed: {e}"));
            (false, Some(e))
        }
    };
    st.notify_config_changed("plugin_install");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "plugin": plugin_id,
        "activated": activated,
        "activateError": activate_error,
        "plugins": plugins_snapshot(&st).await,
    })))
}

/// GET /api/plugins/catalog — APP 设置页「可安装插件」列表。
/// 每项带 `installed`（当前是否已装同名插件），供前端区分「安装/已安装/更新」。
async fn get_plugin_catalog(State(st): State<Arc<AppState>>) -> axum::Json<serde_json::Value> {
    let root = crate::state::AppState::plugins_root();
    let reg = crate::plugins::PluginRegistry::open(&root);
    let items: Vec<serde_json::Value> = PLUGIN_CATALOG.iter().map(|(id, label, ver, desc, url)| {
        serde_json::json!({
            "id": id,
            "label": label,
            "version": ver,
            "desc": desc,
            "url": url,
            "installed": reg.find(id).is_some(),
        })
    }).collect();
    let _ = &st; // 保留 State 形态，未来可按 st 派生安装态缓存
    axum::Json(serde_json::json!({ "items": items }))
}

#[derive(Deserialize)]
pub struct ClassifyUpdateReq {
    pub enabled: bool,
    /// 扩展名（小写，无点）→ 分类目录名；完整覆盖用户自定义部分。
    pub rules: HashMap<String, String>,
}

/// PUT /api/config/download — 保存下载目录（运行时生效 + 持久化到 download-engine.toml）。
/// body: `{"dir": "D:/Videos"}`；`dir` 空/缺省 = 回到平台默认目录（`default_download_dir`）。
///
/// BUG-234：此前 `download_dir` 只有 GET（`/api/config`），设置页保存只写 localStorage，
/// 用户改了目录下载照旧 —— 分类/代理/TG 都有「运行时生效 + 持久化」端点，唯它漏掉。
///
/// **BUG-323**：下载路径是全部文件的唯一容器（库根 = 其下 `library`），因此保存后
/// **立即把生效路径下发给 orig-tg**（`PUT /api/tg/config`），不依赖「改完重启引擎」。
/// TG 不可用时**不静默**：把原因带回响应（`tg_error`）并写日志，但本次保存不回滚
/// （daemon 侧已落库，回滚会让用户看到「保存失败」却查不出所以然）。
///
/// **BUG-672（作用域，别再写错）**：本端点**不停止任何任务**。
/// - 在途任务的落点在其入队时就已解析（见 `create_task` 里的 `resolve_output`），
///   改配置对它们无效 —— 它们继续写原目录直到完成；
/// - 真正会「中断」的是 orig-tg 收到新根后的**全量搬库**（`migrate_root_change`），
///   耗时与库大小成正比。
/// 因此界面文案只能写「影响之后的下载 + 库内已有文件会迁移」，不许写「会停止当前任务」。
async fn put_config_download(
    State(st): State<Arc<AppState>>,
    Json(req): Json<DownloadUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    let dir = req
        .dir
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        // BUG-323 复报（2026-10-19）：`~` 展开后收敛分隔符字面再入库。
        // 活栈实测：无归一化时 `D:\\OrigDown` 一路存成 `D://OrigDown`，
        // 界面（`D:\OrigDown`）与引擎（`D://OrigDown`）从此各说各话。
        .map(|d| {
            orig_core::paths::normalize_dir(
                &orig_core::paths::expand_tilde(&d).to_string_lossy(),
            )
        });
    {
        let mut cfg = st.cfg_mut();
        cfg.download_dir = dir.map(std::path::PathBuf::from);
        // 持久化（读锁已释放）
        cfg.save_download_dir("download-engine.toml")
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("persist download config: {e}"),
                )
            })?;
    }
    let (eff, lib) = {
        let cfg = st.cfg();
        (
            crate::config::effective_download_root(&cfg),
            crate::config::library_root(&cfg),
        )
    };
    let (tg_synced, tg_error) = sync_tg_download_dir(&st, &eff).await;
    // BUG-985：持久化成功即广播配置变更 —— 前端凭事件作废缓存并重读，
    // 不再靠 30s 轮询 `/api/config` 发现变化。
    st.notify_config_changed("download_dir");
    let cfg = st.cfg();
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "download_dir": cfg.download_dir.as_ref().map(|p| dir_out(p)),
        "default_download_dir": dir_out(&orig_core::paths::default_download_dir()),
        // 生效路径与派生的库根：前端据此刷新「当前生效」与库根展示，不自己拼。
        "effective_download_root": dir_out(&eff),
        "library_root": dir_out(&lib),
        "tg_synced": tg_synced,
        "tg_error": tg_error,
    })))
}

/// 把生效下载路径下发给 orig-tg（`PUT /api/tg/config {downloadDir}`）。
///
/// 返回 `(synced, error)`。失败**不静默**（BUG-167：用户主动操作的失败必须可见）：
/// 原因同时进响应与 daemon 日志；成功则记账，避免巡检重复推送。
/// 下载路径未同步时 TG 的库根/落点会停在旧值（`sync_download_root_if_needed` 会在
/// 下一轮巡检自动重试）。
async fn sync_tg_download_dir(st: &AppState, dir: &std::path::Path) -> (bool, Option<String>) {
    let want = dir.to_string_lossy().into_owned();
    match st.push_tg_download_root(&want).await {
        Ok(()) => {
            *st.tg_synced_download_root.lock().await = Some(want);
            (true, None)
        }
        Err(e) => {
            eprintln!("[warn] {e}");
            (false, Some(e))
        }
    }
}

#[derive(Deserialize)]
pub struct DownloadUpdateReq {
    /// 目标下载目录；空串/缺省 = 清除设置，回退平台默认。
    #[serde(default)]
    pub dir: Option<String>,
}

#[derive(Deserialize)]
pub struct LibraryUpdateReq {
    /// 已废字段：仅为把「旧调用方仍在写库根」解析出来并给出 422（而不是 400/静默无效）。
    #[serde(default)]
    #[allow(dead_code)]
    pub dir: Option<String>,
}

/// PUT /api/config/library — **已废（BUG-323，用户 2026-10-16 裁定）**：库根不可独立配置。
///
/// 库根是 `<生效下载路径>/library` 的**派生值**（用户：「库根跟下载走，所有文件不允许
/// 脱离下载路径，下载路径是所有权限的限制路径」）。因此本端点恒 422 并直出正确做法
/// （改 `PUT /api/config/download`）—— 让「库根脱离下载路径」在接口层不可表达，
/// 而不是收下后写进 toml 变成第二个根。
///
/// 历史：D23-A⑥ 曾让设置页「库根目录」同时写 daemon 与 TG，两边共用一个可配根；
/// 这正是「两个根」的来源，已整条撤回。
async fn put_config_library(
    State(_st): State<Arc<AppState>>,
    Json(_req): Json<LibraryUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    Err((
        StatusCode::UNPROCESSABLE_ENTITY,
        "library_dir is derived from the download directory \
         (<download_dir>/.orighub/library) and cannot be set independently; \
         set the download directory instead (BUG-323)"
            .to_string(),
    ))
}

/// PUT /api/config/classify — 保存自动分类规则（运行时生效 + 持久化到 download-engine.toml）。
/// body: {"enabled": bool, "rules": {"mp4": "Videos", ...}}
/// rules 为完整覆盖：先合并内置默认，再应用用户覆盖（未提供的扩展名回退默认分类）。
async fn put_config_classify(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ClassifyUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    // BUG-1216：三层模型 —— 前端回传的是完整合并表，配置层只落用户差异。
    // 与内置默认相同的项不写进 download-engine.toml（默认支持属于内置）。
    let user_map = crate::config::ClassifyConfig::user_diff(&req.rules);
    {
        let mut cfg = st.cfg_mut();
        cfg.classify.map = user_map;
        cfg.classify.enabled = req.enabled;
        // 持久化（读锁已释放）：只写差异项
        cfg.save_classify_map(&cfg.classify.map).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("persist classify config: {e}"),
            )
        })?;
    }
    // 回包仍是合成全量（内置 + 用户差异），前端展示不变。
    let merged = st.cfg().classify.merged_map();
    // BUG-985：配置写成功即广播，前端据事件重读（不再轮询 config）。
    st.notify_config_changed("classify");
    let mut sorted: Vec<(String, String)> = merged.into_iter().collect();
    sorted.sort();
    let rules: serde_json::Map<String, serde_json::Value> = sorted
        .into_iter()
        .map(|(k, v)| (k, serde_json::Value::String(v)))
        .collect();
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "classify_enabled": st.cfg().classify.enabled,
        "classify_rules": rules,
    })))
}

/// PUT /api/config/connections — 保存并发连接数（运行时生效 + 持久化）。
///
/// BUG-599：并发数此前**没有任何写入口** —— 设置页的「保存」只把它写进 localStorage，
/// 引擎永远读不到（用户看到的就是「保存了没反应」）。改成即时项后需要这条端点。
/// body: {"max_connections": 8}
#[derive(Deserialize)]
pub struct ConnectionsUpdateReq {
    pub max_connections: u32,
}

async fn put_config_connections(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ConnectionsUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    // 与设置页 Stepper 的 min/max 逐字对齐：越界直接 400，不静默截断
    //（静默改值会让界面显示 128、引擎跑 64）。
    if req.max_connections == 0 || req.max_connections > 64 {
        return Err((
            StatusCode::BAD_REQUEST,
            format!(
                "max_connections out of range (1..=64): {}",
                req.max_connections
            ),
        ));
    }
    {
        let mut cfg = st.cfg_mut();
        cfg.max_connections = req.max_connections;
        cfg.save_max_connections("download-engine.toml").map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("persist connections config: {e}"),
            )
        })?;
    }
    // BUG-985：配置写成功即广播（前端据事件重读，不再轮询 config）。
    st.notify_config_changed("connections");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "max_connections": st.cfg().max_connections,
    })))
}

/// GET /api/config/defaults — **引擎**侧的配置默认值（BUG-599 判据 5）。
///
/// 设置页的「重置本区」必须取这里的值，不得用前端常量：前端硬编码 `8` 而引擎默认
/// 改成别的数时，重置后两边立刻分叉（此前 `SettingsPanel` 的 `BUILTIN_CLASSIFY`
/// 就靠注释「必须与 daemon 完全对齐」人肉维持）。
async fn get_config_defaults() -> axum::Json<serde_json::Value> {
    let defaults = crate::config::ClassifyConfig::defaults();
    let mut sorted: Vec<(String, String)> = defaults.into_iter().collect();
    sorted.sort();
    let rules: serde_json::Map<String, serde_json::Value> = sorted
        .into_iter()
        .map(|(k, v)| (k, serde_json::Value::String(v)))
        .collect();
    let cfg = crate::config::Config::default();
    axum::Json(serde_json::json!({
        "max_connections": cfg.max_connections,
        "classify_enabled": cfg.classify.enabled,
        "classify_rules": rules,
        // BUG-876：默认值同样走 proxy_out（tg_env=None 表示不掺本机文件），
        // 「重置本区」因此会把 TG 档位一并重置回 inherit。
        "proxy": proxy_out(&cfg, None, None),
    }))
}

/// PUT /api/config/proxy — 保存代理配置（持久化 + **真生效**，BUG-876）。
///
/// body: `{"strategy":"global|independent","globalEnabled":bool,"proxyUrl":"...","downloadMode":"direct|global|custom","downloadUrl":"...","tgMode":"direct|global|custom","tgUrl":"..."}`
///
/// BUG-935 第五次裁定：`strategy` 是**顶层互斥真源**。`global` 模式下只认
/// `globalEnabled` 与唯一一份 `proxyUrl`：两条通道被强制统一接管，请求里携带任何
/// per-channel 字段一律 400（禁止各插件单独配置）。只有 `independent` 模式才允许
/// 每条通道各选 `direct`（不走）/ `global`（沿用这一份）/ `custom`（本通道独立地址，罕见）。
/// 空串 = 显式清空；`null`/缺省 = 不改。
#[derive(Deserialize)]
pub struct ProxyUpdateReq {
    /// 顶层模式。
    #[serde(default, rename = "strategy", alias = "proxy_strategy")]
    pub strategy: Option<String>,
    /// 全局模式总开关。
    #[serde(default, rename = "globalEnabled", alias = "global_enabled")]
    pub global_enabled: Option<bool>,
    /// 统一代理地址（全应用唯一一份）。
    #[serde(default, rename = "proxyUrl", alias = "proxy_url")]
    pub proxy_url: Option<String>,
    /// 下载与插件通道档位（仅 independent 可写）。
    #[serde(default, rename = "downloadMode", alias = "download_mode")]
    pub download_mode: Option<String>,
    /// 下载通道独立地址（仅 `custom` 生效）。
    #[serde(default, rename = "downloadUrl", alias = "download_url")]
    pub download_url: Option<String>,
    /// Telegram 通道档位（仅 independent 可写）。
    #[serde(default, rename = "tgMode", alias = "tg_mode")]
    pub tg_mode: Option<String>,
    /// Telegram 通道独立地址（仅 `custom` 生效）。
    #[serde(default, rename = "tgUrl", alias = "tg_url")]
    pub tg_url: Option<String>,
    /// HTTP(S) 出口通道档位（仅 independent 可写，BUG-948）。
    #[serde(default, rename = "httpMode", alias = "http_mode")]
    pub http_mode: Option<String>,
    /// HTTP(S) 出口通道独立地址（仅 `custom` 生效，BUG-948）。
    #[serde(default, rename = "httpUrl", alias = "http_url")]
    pub http_url: Option<String>,
    /// per-plugin 代理通道（BUG-907 / M11）：键 = 插件 id，按注册表动态校验。
    /// 全局模式携带非空 map 一律 400；`null`/缺省 = 不改。
    #[serde(default, rename = "pluginProxies", alias = "plugin_proxies")]
    pub plugin_proxies: Option<HashMap<String, PluginProxyUpdateReq>>,
}

/// 单个插件代理通道的写入值。与三条固定通道同语义：空串 = 显式清空；缺省 = 不改。
#[derive(Deserialize)]
pub struct PluginProxyUpdateReq {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// BUG-876：保存后**有界等待**回读 `/api/tg/diag`，拿运行中的 orig-tg 实际
/// `proxy_mode` / `proxy_source` 与刚算出的注入值比对。
///
/// 这是「配置代理有没有丝毫改动」的唯一可接受判据：只比较配置文件、或只看
/// `save_proxy` 返回值，都证明不了运行进程换了通道。失败返回 None（如实说探测不到），
/// 不把「没读到」伪装成「一致」。
async fn tg_diag_readback(st: &AppState) -> Option<serde_json::Value> {
    let url = format!("http://127.0.0.1:{}/api/tg/diag", st.tg_port_state());
    // BUG-1101：orig-tg 重启后要重新加载配置，3 秒窗口太短会把「还在启动」
    // 误报成「回读不一致」。放宽到 8 秒；单次 1.2 秒避免一次卡死吃满窗口。
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Ok(resp) = st
            .http
            .get(&url)
            .timeout(Duration::from_millis(1200))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                        return Some(v);
                    }
                }
            }
        }
        if Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn put_config_proxy(
    State(st): State<Arc<AppState>>,
    Json(req): Json<ProxyUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    use crate::config::{ProxyChannelConfig, ProxyChannelMode, ProxyStrategy};
    // 注册表是插件代理通道的唯一来源；校验、赋值、重启、回读共用同一份快照。
    let plugin_entries = proxy_plugin_entries();
    // 三份地址语义统一："" = 显式清空；Some(非空白) = 设值；None / null = 不改。
    let norm = |v: Option<String>| -> Option<Option<String>> {
        v.map(|u| {
            let t = u.trim().to_string();
            if t.is_empty() { None } else { Some(t) }
        })
    };
    let next_unified_req = norm(req.proxy_url);
    let next_dl_url_req = norm(req.download_url);
    let next_tg_url_req = norm(req.tg_url);
    let next_http_url_req = norm(req.http_url);
    let next_dl_mode_req = req
        .download_mode
        .as_deref()
        .map(ProxyChannelMode::parse);
    let next_tg_mode_req = req.tg_mode.as_deref().map(ProxyChannelMode::parse);
    let next_http_mode_req = req.http_mode.as_deref().map(ProxyChannelMode::parse);
    let next_strategy_req = req.strategy.as_deref().map(ProxyStrategy::parse);

    let data_dir = crate::state::tg_data_dir();
    // 在**同一个写锁**里算出保存前后的有效注入值，再持久化。分两处读配置会
    // 出现「比的是旧值、写的是新值」，那样 changed 判据本身就是假的。
    let (before, after, snapshot, before_plugin_effective) = {
        let mut cfg = st.cfg_mut();
        // 保存前的插件有效值快照：后面据此判断哪些在跑的插件需要重启才真生效。
        let mut before_plugin_effective: HashMap<String, Option<String>> = HashMap::new();
        for e in &plugin_entries {
            before_plugin_effective
                .insert(e.manifest.id.clone(), cfg.effective_plugin_url(&e.manifest.id));
        }
        // BUG-876 真栈 C10/C11d：非法请求必须在**任何字段赋值之前**被拒绝。
        // 校验与赋值同处一个写锁，避免另开一次读带来并发竞态；拒绝路径零副作用。
        let next_strategy = next_strategy_req.unwrap_or(cfg.proxy_strategy);
        let next_enabled = req.global_enabled.unwrap_or(cfg.global_enabled);
        let next_dl_mode = next_dl_mode_req.unwrap_or(cfg.download_proxy.mode);
        let next_tg_mode = next_tg_mode_req.unwrap_or(cfg.tg_proxy.mode);
        let next_unified = match &next_unified_req {
            Some(v) => v.clone(),
            None => cfg.proxy_url.clone(),
        };
        let next_dl_url = match &next_dl_url_req {
            Some(v) => v.clone(),
            None => cfg.download_proxy.url.clone(),
        };
        let next_tg_url = match &next_tg_url_req {
            Some(v) => v.clone(),
            None => cfg.tg_proxy.url.clone(),
        };
        let next_http_mode = next_http_mode_req.unwrap_or(cfg.http_proxy.mode);
        let next_http_url = match &next_http_url_req {
            Some(v) => v.clone(),
            None => cfg.http_proxy.url.clone(),
        };

        // BUG-907 / M11：插件代理通道只能给「已注册且声明支持代理」的插件配。
        // 这是「注册支持」的服务端含义——没注册就不存在通道，不能靠手填 id 造出来。
        let mut next_plugin_updates: Vec<(String, ProxyChannelConfig)> = Vec::new();
        if let Some(pmap) = &req.plugin_proxies {
            for (pid, upd) in pmap {
                let Some(entry) = plugin_entries.iter().find(|e| e.manifest.id == *pid) else {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("plugin {pid} is not registered; proxy is registration-based"),
                    ));
                };
                if entry.manifest.proxy_support == crate::plugins::ProxySupport::None {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("plugin {pid} does not declare proxy support"),
                    ));
                }
                let cur = cfg.plugin_proxies.get(pid).cloned().unwrap_or(ProxyChannelConfig {
                    mode: ProxyChannelMode::Global, // 缺省跟随全局
                    url: None,
                });
                let mode = upd.mode.as_deref().map(ProxyChannelMode::parse).unwrap_or(cur.mode);
                let url = match &upd.url {
                    Some(v) => norm(Some(v.clone())).unwrap_or(None),
                    None => cur.url.clone(),
                };
                next_plugin_updates.push((pid.clone(), ProxyChannelConfig { mode, url }));
            }
        }

        // 「全局就是禁止各个插件单独配置」：全局模式下显式携带任何通道字段
        // 都属于非法请求，直接 400，绝不悄悄忽略或让它在切回独立态时冒出来。
        if next_strategy == ProxyStrategy::Global
            && (next_dl_mode_req.is_some()
                || next_tg_mode_req.is_some()
                || next_http_mode_req.is_some()
                || next_dl_url_req.is_some()
                || next_tg_url_req.is_some()
                || next_http_url_req.is_some()
                || req
                    .plugin_proxies
                    .as_ref()
                    .map(|m| !m.is_empty())
                    .unwrap_or(false))
        {
            return Err((
                StatusCode::BAD_REQUEST,
                "per-channel proxy settings are disabled in global mode".into(),
            ));
        }
        // 全局模式开代理却没填那唯一一份地址 ⇒ 不可表达。
        if next_strategy == ProxyStrategy::Global && next_enabled && next_unified.is_none() {
            return Err((
                StatusCode::BAD_REQUEST,
                "unified proxy address required when global proxy is enabled".into(),
            ));
        }
        if next_strategy == ProxyStrategy::Independent {
            // 独立模式：通道要沿用统一地址就必须有那一份地址；
            // 要独立设置就必须有本通道地址。绝不「空了悄悄回落另一份」。
            if (next_dl_mode == ProxyChannelMode::Global
                || next_tg_mode == ProxyChannelMode::Global
                || next_http_mode == ProxyChannelMode::Global)
                && next_unified.is_none()
            {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "unified proxy address required when a channel inherits it".into(),
                ));
            }
            if next_dl_mode == ProxyChannelMode::Custom && next_dl_url.is_none() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "custom download proxy requires downloadUrl".into(),
                ));
            }
            if next_tg_mode == ProxyChannelMode::Custom && next_tg_url.is_none() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "custom TG proxy requires tgUrl".into(),
                ));
            }
            if next_http_mode == ProxyChannelMode::Custom && next_http_url.is_none() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "custom HTTP proxy requires httpUrl".into(),
                ));
            }
            // 插件通道与三条固定通道同一套判据，不说「插件特殊不用填」。
            for (pid, ch) in &next_plugin_updates {
                if ch.mode == ProxyChannelMode::Global && next_unified.is_none() {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("unified proxy address required when plugin {pid} inherits it"),
                    ));
                }
                if ch.mode == ProxyChannelMode::Custom && ch.url.is_none() {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("custom proxy for plugin {pid} requires its own url"),
                    ));
                }
            }
        }
        let before = crate::state::resolve_tg_env(&cfg, &data_dir);
        cfg.proxy_strategy = next_strategy;
        cfg.global_enabled = next_enabled;
        cfg.proxy_url = next_unified;
        cfg.download_proxy.mode = next_dl_mode;
        cfg.download_proxy.url = next_dl_url;
        cfg.tg_proxy.mode = next_tg_mode;
        cfg.tg_proxy.url = next_tg_url;
        cfg.http_proxy.mode = next_http_mode;
        cfg.http_proxy.url = next_http_url;
        for (pid, ch) in next_plugin_updates {
            cfg.plugin_proxies.insert(pid, ch);
        }
        let after = crate::state::resolve_tg_env(&cfg, &data_dir);
        cfg.save_proxy("download-engine.toml")
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("persist proxy config: {e}")))?;
        (before, after, cfg.clone(), before_plugin_effective)
    };

    let changed = before.proxy != after.proxy || before.proxy_source != after.proxy_source;
    // BUG-985：代理是 `/api/config` 的一部分，写成功即广播（含「没变化也写了一次」——
    // 事件只表达「配置可能变了」，前端重读一次由缓存/等值短路兜底，成本一次 3ms 的 GET）。
    st.notify_config_changed("proxy");
    let running_before = st.tg_is_running().await;
    let mut restarted = false;
    let mut apply_error: Option<String> = None;
    if changed && snapshot.tg_enabled && running_before {
        // ORIG_TG_PROXY 只在 orig-tg 启动时读（orig-media::config::Config::load），
        // 光改 toml 对在跑的进程毫无作用 —— 必须走既有唯一重启入口 tg_restart()。
        match st.tg_restart().await {
            Ok(_) => restarted = true,
            Err(e) => apply_error = Some(format!("orig-tg restart failed: {e}")),
        }
    }

    // 生效回读：running_before 时无论是否重启都读一次，如实回答「当前跑的是不是这份配置」。
    let diag = if running_before && apply_error.is_none() {
        tg_diag_readback(&st).await
    } else {
        None
    };
    let expected_mode = if after.proxy.is_some() { "proxy" } else { "direct" };
    // 直连时 orig-tg 收不到 ORIG_TG_PROXY_SOURCE，transfer_path_json 会报 "none"。
    let expected_source = after
        .proxy_source
        .clone()
        .unwrap_or_else(|| "none".to_string());
    let (running_mode, running_source, applied) = match &diag {
        Some(d) => {
            let rm = d["proxy_mode"].as_str().unwrap_or("unknown").to_string();
            let rs = d["proxy_source"].as_str().unwrap_or("unknown").to_string();
            let ok = rm == expected_mode && rs == expected_source;
            (Some(rm), Some(rs), ok)
        }
        None => (None, None, false),
    };

    // M11 判据 5：ORIG_PLUGIN_PROXY 只在 spawn 时读，光改 toml 对在跑的插件毫无作用。
    // 有效值变化的、已启用的 service 插件一律走唯一重启入口；没变化的如实标 changed=false。
    let mut plugin_apply: Vec<serde_json::Value> = Vec::new();
    let mut plugin_apply_error: Option<String> = None;
    for e in &plugin_entries {
        if !e.enabled
            || e.manifest.kind != "service"
            || e.manifest.proxy_support == crate::plugins::ProxySupport::None
        {
            continue;
        }
        let id = e.manifest.id.as_str();
        let before_url = before_plugin_effective.get(id).cloned().unwrap_or(None);
        let after_url = snapshot.effective_plugin_url(id);
        let was_changed = before_url != after_url;
        let mut item = serde_json::json!({
            "id": id,
            "label": e.manifest.label,
            "changed": was_changed,
            "effective": after_url,
            "restarted": false,
            "applyError": null,
        });
        if was_changed {
            let outcome: Result<(), String> = async {
                let service = e
                    .manifest
                    .service
                    .as_ref()
                    .ok_or_else(|| "no [service] declaration".to_string())?;
                let cmd = e.manifest.entry.as_ref().ok_or_else(|| "no entry".to_string())?;
                st.registry_plugin_restart(id, cmd, &service.base_url, e.manifest.proxy_support)
                    .await
                    .map(|_| ())
                    .map_err(|x| x.to_string())
            }
            .await;
            match outcome {
                Ok(_) => item["restarted"] = serde_json::json!(true),
                Err(err) => {
                    item["applyError"] = serde_json::json!(err);
                    plugin_apply_error = Some(format!("plugin {id} restart failed: {err}"));
                }
            }
        }
        plugin_apply.push(item);
    }

    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "proxy": proxy_out(&snapshot, Some(&after), Some(&plugin_entries)),
        "plugins": {
            "applied": plugin_apply_error.is_none(),
            "applyError": plugin_apply_error,
            "channels": plugin_apply,
        },
        "tg": {
            "effective": after.proxy,
            "source": after.proxy_source,
            "changed": changed,
            "runningBefore": running_before,
            "restarted": restarted,
            // 仅当 orig-tg 在跑且回读一致时才为 true；没跑 = 下次启动生效，不谎报。
            "applied": applied,
            "expectedMode": expected_mode,
            "expectedSource": expected_source,
            "runningMode": running_mode,
            "runningSource": running_source,
            "applyError": apply_error,
        },
    })))
}

/// POST /api/proxy/verify — 验证代理连通性（HTTP(S)/SOCKS5 均可）。
/// 通过给定代理对 `api.telegram.org` 发起 TLS 连接，返回是否可达与耗时。
/// body: {"mode": "direct"|"system"|"custom", "url": "http://..."|"socks5://..."}
#[derive(Deserialize)]
pub struct ProxyVerifyReq {
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub url: Option<String>,
}

async fn post_proxy_verify(
    Json(req): Json<ProxyVerifyReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    let mode = match req.mode.as_str() {
        "system" => orig_core::protocol::ProxyMode::System,
        "custom" => orig_core::protocol::ProxyMode::Custom,
        _ => orig_core::protocol::ProxyMode::Direct,
    };
    let proxy = orig_core::protocol::ProxyConfig {
        mode,
        url: req.url.filter(|u| !u.is_empty()),
    };

    let target = "https://api.telegram.org";
    let started = std::time::Instant::now();
    let result = verify_proxy(&proxy, target).await;
    let latency_ms = started.elapsed().as_millis() as u64;

    match result {
        Ok(status) => Ok(axum::Json(serde_json::json!({
            "ok": true,
            "latency_ms": latency_ms,
            "status": status.as_u16(),
            "target": target,
        }))),
        Err(e) => Err((StatusCode::BAD_GATEWAY, format!("proxy unreachable: {e}"))),
    }
}

/// 通过指定代理对 `target` 发起一次 HTTPS 探测请求，返回响应状态码。
async fn verify_proxy(
    proxy: &orig_core::protocol::ProxyConfig,
    target: &str,
) -> Result<reqwest::StatusCode, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .connect_timeout(std::time::Duration::from_secs(8))
        // 纯连通性探测：仅关心代理能否把流量送达目标，不校验证书/吊销，
        // 否则 schannel 的吊销检查会误判可用代理为不可达。
        .danger_accept_invalid_certs(true)
        .use_rustls_tls();
    builder = match proxy.mode {
        orig_core::protocol::ProxyMode::Direct => builder.no_proxy(),
        orig_core::protocol::ProxyMode::System => builder,
        orig_core::protocol::ProxyMode::Custom => match &proxy.url {
            Some(u) => {
                // socks5h = 远端 DNS（经代理解析域名）；socks5 本地解析会拿到被污染的 IP，
                // 导致真实可达代理被判不可达（curl --socks5-hostname 同理）。
                let probe_url = u
                    .replace("socks5://", "socks5h://")
                    .replace("socks://", "socks5h://");
                match reqwest::Proxy::all(&probe_url) {
                    Ok(p) => builder.proxy(p),
                    Err(e) => return Err(format!("invalid proxy url {u:?}: {e}")),
                }
            }
            None => builder.no_proxy(),
        },
    };
    let client = builder.build().map_err(|e| e.to_string())?;
    let resp = client.get(target).send().await.map_err(|e| e.to_string())?;
    Ok(resp.status())
}

/// 插件启停请求体（与插件无关：所有插件都是「开/关」两个动作）。
#[derive(Deserialize)]
pub struct TgUpdateReq {
    pub enabled: bool,
}

/// PUT /api/plugins/:id/enabled — 启停一个可选插件（运行时生效 + 持久化）。
/// body: {"enabled": bool}
///
/// BUG-358：契约里不再出现 `tg` —— 前端只认 `id`（见 [`PLUGINS`]）。旧路径
/// `PUT /api/config/tg` 保留为别名（桌面壳与旧版前端仍在调，不做破坏性移除）。
async fn put_plugin_enabled(
    State(st): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(req): Json<TgUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    // 分支一：编译期静态插件（TG 等）。保留原逻辑兼容旧路径 /api/config/tg。
    if let Some(spec) = PLUGINS.iter().find(|p| p.id == id) {
        if spec.kind != "service" {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("plugin {id} is not start/stop-able (kind != service)"),
            ));
        }
        if req.enabled {
            {
                let mut cfg = st.cfg_mut();
                cfg.tg_enabled = true;
                cfg.save_tg("download-engine.toml").map_err(|e| {
                    (StatusCode::INTERNAL_SERVER_ERROR, format!("persist plugin config: {e}"))
                })?;
            }
            st.tg_start().await.map_err(|e| {
                (StatusCode::INTERNAL_SERVER_ERROR, format!("start {id}: {e}"))
            })?;
        } else {
            {
                let mut cfg = st.cfg_mut();
                cfg.tg_enabled = false;
                cfg.save_tg("download-engine.toml").map_err(|e| {
                    (StatusCode::INTERNAL_SERVER_ERROR, format!("persist plugin config: {e}"))
                })?;
            }
            st.tg_stop().await;
        }
    } else {
        // 分支二：注册表插件（.ohplug 安装）。走通用进程管理 + 持久化 enabled。
        // 装上即可用的关键：不再被 PLUGINS 白名单 404（插件修复判据 F3）。
        let root = crate::state::AppState::plugins_root();
        let mut reg = crate::plugins::PluginRegistry::open(&root);
        let entry = reg.find(&id).cloned().ok_or_else(|| {
            (StatusCode::NOT_FOUND, format!("unknown plugin id: {id}"))
        })?;
        if entry.manifest.kind != "service" {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("plugin {id} is not start/stop-able (kind != service)"),
            ));
        }
        if req.enabled {
            let service = entry.manifest.service.as_ref().ok_or_else(|| {
                (StatusCode::UNPROCESSABLE_ENTITY, format!("plugin {id} has no [service] declaration"))
            })?;
            let entry_cmd = entry.manifest.entry.clone().ok_or_else(|| {
                (StatusCode::UNPROCESSABLE_ENTITY, format!("plugin {id} has no entry"))
            })?;
            st.registry_plugin_start(
                &id,
                &entry_cmd,
                &service.base_url,
                entry.manifest.proxy_support,
            )
            .await
            .map_err(|e| {
                (StatusCode::INTERNAL_SERVER_ERROR, format!("start {id}: {e}"))
            })?;
        } else {
            st.registry_plugin_stop(&id).await;
        }
        reg.set_enabled(&id, req.enabled).map_err(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("persist plugin enabled: {}", e.message))
        })?;
    }
    // BUG-985：插件启停写注册表 / download-engine.toml ⇒ 广播，前端凭事件重读。
    st.notify_config_changed("plugin_enabled");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "plugins": plugins_snapshot(&st).await,
    })))
}

/// POST /api/plugins/:id/restart — 重启一个插件（**daemon 是唯一执行者**）。
///
/// 为什么单独开一个端点（BUG-178）：orig-tg 只在启动时连一次 Telegram，凭证补齐 /
/// 网络修好后**必须重启**才生效。以前这个动作散在桌面壳 `ensure_tg` 与前端
/// 「重试连接」两处，TG 进程因此有两个主人、互相 kill。现在只有这一个入口：
/// 凭证保存 / 链路恢复 / 用户点「重新连接」都归一到这里，由 daemon 独占执行。
async fn post_plugin_restart(
    State(st): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    if let Some(spec) = PLUGINS.iter().find(|p| p.id == id) {
        // 静态插件：保留原逻辑（TG 唯一监督器）。
        if spec.kind != "service" {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("plugin {id} is not restart-able (kind != service)"),
            ));
        }
        let enabled = st.cfg().tg_enabled;
        if !enabled {
            return Err((
                StatusCode::CONFLICT,
                format!("plugin {id} is disabled; enable it before restarting"),
            ));
        }
        st.tg_restart().await.map_err(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("restart {id}: {e}"))
        })?;
    } else {
        // 注册表插件：按 manifest.entry 通用重启。
        let root = crate::state::AppState::plugins_root();
        let reg = crate::plugins::PluginRegistry::open(&root);
        let entry = reg.find(&id).cloned().ok_or_else(|| {
            (StatusCode::NOT_FOUND, format!("unknown plugin id: {id}"))
        })?;
        if entry.manifest.kind != "service" {
            return Err((
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("plugin {id} is not restart-able (kind != service)"),
            ));
        }
        if !entry.enabled {
            return Err((
                StatusCode::CONFLICT,
                format!("plugin {id} is disabled; enable it before restarting"),
            ));
        }
        let service = entry.manifest.service.as_ref().ok_or_else(|| {
            (StatusCode::UNPROCESSABLE_ENTITY, format!("plugin {id} has no [service] declaration"))
        })?;
        let entry_cmd = entry.manifest.entry.clone().ok_or_else(|| {
            (StatusCode::UNPROCESSABLE_ENTITY, format!("plugin {id} has no entry"))
        })?;
        st.registry_plugin_restart(
            &id,
            &entry_cmd,
            &service.base_url,
            entry.manifest.proxy_support,
        )
        .await
        .map_err(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("restart {id}: {e}"))
        })?;
    }
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "plugins": plugins_snapshot(&st).await,
    })))
}

/// 旧路径别名：`PUT /api/config/tg` → [`put_plugin_enabled`]（id 固定 `tg`）。
///
/// 保留原因：桌面壳与旧版前端仍调它；破坏性移除会让「壳能起、界面报错」。
/// 新代码一律走 `/api/plugins/:id/enabled`。
async fn put_config_tg(
    State(st): State<Arc<AppState>>,
    Json(req): Json<TgUpdateReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    put_plugin_enabled(State(st), axum::extract::Path(PLUGIN_TG.to_string()), Json(req)).await
}

/// 旧路径别名：`POST /api/tg/restart` → [`post_plugin_restart`]（id 固定 `tg`）。
async fn post_tg_restart(
    State(st): State<Arc<AppState>>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    post_plugin_restart(State(st), axum::extract::Path(PLUGIN_TG.to_string())).await
}

/// 插件安装/卸载的全局临界区：低频管理操作串行化，避免注册表写竞态。
static PLUGIN_OP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `POST /api/plugins/install` 的请求体（BUG-808 / BUG-801 裁定③）。
#[derive(Deserialize)]
struct InstallReq {
    /// 本地 `.ohplug` 包的绝对路径；远程 URL 由 daemon 直接拒收。
    path: String,
    /// 可选整包 sha256；非空则必须匹配，否则 422。
    #[serde(default)]
    sha256: Option<String>,
}

/// POST /api/plugins/install — 本地安装一个 `.ohplug` 包（BUG-808 / 裁定 B）。
///
/// 只接受本地路径（远程默认禁）；整包 sha256 校验；解压到 `<数据目录>/plugins/<id>/`；
/// 追加注册表且默认 `enabled=false`；已存在则幂等重装。详见 [`crate::plugins`]。
async fn post_plugin_install(
    State(st): State<Arc<AppState>>,
    Json(req): Json<InstallReq>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    // 锁只保护同步的文件操作；`plugins_snapshot` 是 await，必须放在锁作用域之外，
    // 否则 `std::sync::MutexGuard` 跨 await 破坏 Future 的 `Send`（不满足 `Handler`）。
    let plugin_id = {
        let _guard = PLUGIN_OP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::state::tg_data_dir().join("plugins");
        let mut reg = crate::plugins::PluginRegistry::open(&root);
        reg.install(std::path::Path::new(&req.path), req.sha256.as_deref())
            .map_err(|e| {
                (
                    StatusCode::from_u16(e.code).unwrap_or(StatusCode::BAD_REQUEST),
                    e.message,
                )
            })?
            .manifest
            .id
    };
    // M6/F6：装上即可用——本地安装与目录安装同构，装完拉起 + 启用。
    let (activated, activate_error) = match st.activate_registry_plugin(&plugin_id).await {
        Ok(()) => (true, None),
        Err(e) => {
            crate::state::daemon_log(&format!("activate plugin {plugin_id} after local install failed: {e}"));
            (false, Some(e))
        }
    };
    // BUG-985：注册表变了 ⇒ `/api/config` 的 `plugins[]` 变了，广播通知（前端不再轮询）。
    st.notify_config_changed("plugin_install");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "plugin": plugin_id,
        "activated": activated,
        "activateError": activate_error,
        "plugins": plugins_snapshot(&st).await,
    })))
}

/// GET /api/plugins/:id/ui — 该插件声明的**声明式前端模板**（BUG-848 §3.3）。
///
/// 宿主只按 JSON 渲染，不执行任何插件代码：模板里能表达的只有「布局 + 白名单组件 +
/// 指向 `/api/plugin/<id>/*` 的请求」，超纲一律 422。`ui` 缺失 ⇒ 404（该插件没有页面，
/// 不是「坏掉了」）；插件被停用 ⇒ 409（停用的插件不该还能被渲染出来）。
async fn get_plugin_ui(
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::extract::Query(q): axum::extract::Query<PluginUiQuery>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    let root = crate::state::tg_data_dir().join("plugins");
    let reg = crate::plugins::PluginRegistry::open(&root);
    // BUG-856：注册表读/解析失败时**不许**回 404（那是在说「没这个插件」，结论是错的）。
    if let Some(err) = reg.load_error() {
        return Err((StatusCode::INTERNAL_SERVER_ERROR, err.to_string()));
    }
    let entry = reg
        .find(&id)
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("plugin not registered: {id}")))?;
    let main_ui = entry.manifest.ui.clone().ok_or_else(|| {
        (
            StatusCode::NOT_FOUND,
            format!("plugin declares no declarative ui: {id}"),
        )
    })?;
    if !entry.enabled {
        return Err((
            StatusCode::CONFLICT,
            format!("plugin is disabled: {id}"),
        ));
    }

    // M8/F9 声明式多 UI 页：约定探测 `ui/config.json`。它是**约定**而非扫盘——
    // 只探测这一个固定相对路径（主 ui 已由 manifest 声明），不放宽为枚举整个目录。
    // 存在且是合法 UI 模板才列入 pages（主页面永远在）。
    const CONFIG_UI: &str = "ui/config.json";
    let has_config = root.join(&id).join(CONFIG_UI).is_file()
        && crate::plugins::read_ui_template(&root, &id, CONFIG_UI).is_ok();
    let pages: Vec<serde_json::Value> = {
        let mut p = vec![serde_json::json!({"id": "main", "label": "浏览", "default": true})];
        if has_config {
            p.push(serde_json::json!({"id": "config", "label": "配置", "default": false}));
        }
        // BUG-1142：附加页由 manifest 的 `[[ui_page]]` 声明，不扫盘、不逐插件分支。
        // 声明了却读不到时**仍列出**并让打开时如实报错 —— 「取不到」≠「没有」（BUG-176）。
        for decl in entry.manifest.ui_pages.iter().filter(|d| {
            !d.id.is_empty() && d.id != "main" && d.id != "config"
        }) {
            p.push(serde_json::json!({
                "id": decl.id,
                "label": decl.label,
                "default": false,
                "tab": decl.tab,
            }));
        }
        p
    };

    // page 必须是已声明页；未知一律 422（不静默回退到主页，
    // 否则「配置页坏了」会被显示成浏览页 —— 「取不到」≠「没有」，BUG-176 教训）。
    let rel = match q.page.as_deref() {
        None | Some("main") => main_ui,
        Some("config") if has_config => CONFIG_UI.to_string(),
        Some(other) => {
            let Some(decl) = entry.manifest.ui_pages.iter().find(|d| d.id == other) else {
                return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("unknown ui page: {other}")))
            };
            // 防止下钻页路径穿出插件目录：用与主页同一个净化函数。
            crate::plugins::read_ui_template(&root, &id, &decl.path)
                .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.message))?;
            decl.path.clone()
        }
    };
    let template = crate::plugins::read_ui_template(&root, &id, &rel).map_err(|e| {
        (
            StatusCode::from_u16(e.code).unwrap_or(StatusCode::BAD_REQUEST),
            e.message,
        )
    })?;
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "id": id,
        "ui": rel,
        "pages": pages,
        "template": template,
    })))
}

/// `GET /api/plugins/:id/ui?page=` 的查询参数。
#[derive(Deserialize)]
struct PluginUiQuery {
    /// `main`（缺省）= manifest 声明的主页；`config` = 约定的 ui/config.json 配置页。
    page: Option<String>,
}

/// BUG-1385 G7：插件配置是**通用宿主能力**，不按插件 id 分叉。
/// 配置文件落在 `<plugins_root>/<id>/config.json`，与插件自己的目录同生共死。
async fn plugin_config_path(id: &str) -> Result<PathBuf, (StatusCode, String)> {
    let root = AppState::plugins_root();
    let reg = crate::plugins::PluginRegistry::open(&root);
    if let Some(err) = reg.load_error() {
        return Err((StatusCode::INTERNAL_SERVER_ERROR, err.to_string()));
    }
    if reg.find(id).is_none() {
        return Err((StatusCode::NOT_FOUND, format!("plugin not registered: {id}")));
    }
    Ok(root.join(id).join("config.json"))
}

/// GET /api/plugins/:id/config — 读插件配置；未配置返回 `{}`，坏文件直出原因（不伪装空配置）。
async fn get_plugin_config(
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    let path = plugin_config_path(&id).await?;
    if !path.is_file() {
        return Ok(axum::Json(serde_json::json!({})));
    }
    let text = std::fs::read_to_string(&path).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("read plugin config {}: {e}", path.display()),
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("parse plugin config {}: {e}", path.display()),
        )
    })?;
    if !value.is_object() {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("plugin config {} must be a JSON object", path.display()),
        ));
    }
    Ok(axum::Json(value))
}

/// PUT /api/plugins/:id/config — 写插件配置。原子替换，避免半截 JSON 被下次读取撞见。
async fn put_plugin_config(
    axum::extract::Path(id): axum::extract::Path<String>,
    axum::Json(body): axum::Json<serde_json::Value>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    if !body.is_object() {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, "plugin config must be a JSON object".to_string()));
    }
    let raw = serde_json::to_vec_pretty(&body).map_err(|e| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("serialize plugin config: {e}"))
    })?;
    if raw.len() > 1024 * 1024 {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "plugin config exceeds 1 MiB".to_string()));
    }
    let path = plugin_config_path(&id).await?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("create plugin config dir: {e}"))
        })?;
    }
    let tmp = path.with_file_name("config.json.tmp");
    std::fs::write(&tmp, &raw).map_err(|e| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("write plugin config tmp: {e}"))
    })?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("commit plugin config: {e}"))
    })?;
    Ok(axum::Json(body))
}

/// 插件代理的请求体上限（BUG-855）。
///
/// 插件页的数据请求只该传筛选条件 / 表单字段，不该传文件字节；给个明确上限
/// 比「静默收下 200MB 再转发」安全，超限直接 413 带原因。
const PLUGIN_PROXY_MAX_BODY: usize = 8 * 1024 * 1024;

/// 插件代理共用的 HTTP 客户端（超时逐请求设置，客户端本身复用连接池）。
fn plugin_proxy_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            // 不跟随重定向：插件声明的服务就在本机，跳转只会把请求带出回环。
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

/// ANY `/api/plugin/:id/*rest` — 把插件页声明的数据请求**转发给插件自带服务**（BUG-855）。
///
/// 这是设计契约里那条一直被悬空的路由：§3.3 规定 `dataSource.path` / `actions[].path`
/// 只能落在 `/api/plugin/<id>/`，但 daemon 侧此前一条都没实现，于是插件页能渲染、
/// 数据永远 404。转发目标由插件 `plugin.toml` 的 `[service] base_url` 声明
/// （只允许回环，见 [`crate::plugins::validate_service_base_url`]）。
///
/// 失败一律**直出原因**，绝不伪装成空数据：
/// - 注册表读不出来 ⇒ 500（不是在说「没这插件」）
/// - 未注册 ⇒ 404；已停用 ⇒ 409
/// - 没声明 `[service]` ⇒ 501（宿主答不了这条路径，原因是插件没提供数据服务）
/// - 连不上 / 超时 ⇒ 502 / 504，带目标地址与系统错误
async fn any_plugin_data(
    axum::extract::Path((id, rest)): axum::extract::Path<(String, String)>,
    req: axum::extract::Request,
) -> Result<Response, (StatusCode, String)> {
    let root = crate::state::tg_data_dir().join("plugins");
    let reg = crate::plugins::PluginRegistry::open(&root);
    if let Some(err) = reg.load_error() {
        return Err((StatusCode::INTERNAL_SERVER_ERROR, err.to_string()));
    }
    let entry = reg
        .find(&id)
        .ok_or_else(|| (StatusCode::NOT_FOUND, format!("plugin not registered: {id}")))?;
    if !entry.enabled {
        return Err((StatusCode::CONFLICT, format!("plugin is disabled: {id}")));
    }
    let svc = entry.manifest.service.as_ref().ok_or_else(|| {
        (
            StatusCode::NOT_IMPLEMENTED,
            format!(
                "plugin declares no data service: {id} \
                 (plugin.toml has no [service] base_url) — the host cannot answer `{rest}`"
            ),
        )
    })?;
    let base = crate::plugins::validate_service_base_url(&svc.base_url).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("invalid plugin service config ({id}): {e}"),
        )
    })?;
    let timeout = Duration::from_millis(
        svc.timeout_ms
            .clamp(1, crate::plugins::MAX_PLUGIN_TIMEOUT_MS),
    );

    let method = match reqwest::Method::from_bytes(req.method().as_str().as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            return Err((
                StatusCode::METHOD_NOT_ALLOWED,
                format!("unsupported method for plugin proxy: {}", req.method()),
            ))
        }
    };
    let mut target = format!("{}/{}", base, rest.trim_start_matches('/'));
    if let Some(q) = req.uri().query() {
        target.push('?');
        target.push_str(q);
    }
    let ctype = req
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    // BUG-1385 G8：媒体预览需要 Range 透传；有 Range 的请求是流式媒体，
    // 不设整请求总超时（否则长片播放到 30s 会被代理掐断），仍受插件服务自身超时约束。
    let range = req
        .headers()
        .get(axum::http::header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let body = axum::body::to_bytes(req.into_body(), PLUGIN_PROXY_MAX_BODY)
        .await
        .map_err(|e| {
            (
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("plugin proxy body exceeds {PLUGIN_PROXY_MAX_BODY} bytes: {e}"),
            )
        })?;

    let mut rb = plugin_proxy_client().request(method, &target);
    if range.is_none() {
        rb = rb.timeout(timeout);
    }
    if let Some(r) = range {
        rb = rb.header(reqwest::header::RANGE, r);
    }
    if let Some(ct) = ctype {
        rb = rb.header(reqwest::header::CONTENT_TYPE, ct);
    }
    if !body.is_empty() {
        rb = rb.body(body.to_vec());
    }
    // 超时与连不上分开报：前者是插件太慢（504），后者是插件没起（502）。
    let resp = rb.send().await.map_err(|e| {
        if e.is_timeout() {
            (
                StatusCode::GATEWAY_TIMEOUT,
                format!(
                    "plugin service timed out after {}ms at {base}: {e}",
                    timeout.as_millis()
                ),
            )
        } else {
            (
                StatusCode::BAD_GATEWAY,
                format!("plugin service unreachable at {base}: {e}"),
            )
        }
    })?;
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let resp_ctype = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    // BUG-1385 G8：转发 Range 相关响应头，并流式回传响应体（不把整段视频读进内存）。
    let pass_headers = [
        reqwest::header::CONTENT_RANGE,
        reqwest::header::ACCEPT_RANGES,
        reqwest::header::CONTENT_LENGTH,
        reqwest::header::CACHE_CONTROL,
        reqwest::header::CONTENT_DISPOSITION,
    ];
    let mut out = Response::builder().status(status);
    if let Some(ct) = resp_ctype {
        out = out.header(axum::http::header::CONTENT_TYPE, ct);
    }
    for h in pass_headers {
        if let Some(v) = resp.headers().get(&h).and_then(|v| v.to_str().ok()) {
            out = out.header(h.as_str(), v);
        }
    }
    let stream = resp.bytes_stream().map(|chunk| {
        chunk.map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))
    });
    out.body(axum::body::Body::from_stream(stream)).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("build plugin proxy response: {e}"),
        )
    })
}

/// DELETE /api/plugins/:id — 卸载一个已装插件（目录 + 注册表双清）。
async fn delete_plugin(
    State(st): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<axum::Json<serde_json::Value>, (StatusCode, String)> {
    // BUG-1134 S0：卸载前必须先停进程。旧实现只清目录+注册表，
    // service 型插件的子进程会变成孤儿（registry_plugin_stop 是 async，
    // 必须放在 PLUGIN_OP_LOCK 这个 std mutex 的守卫之前，不能跨 await 持锁）。
    st.registry_plugin_stop(&id).await;
    {
        let _guard = PLUGIN_OP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = crate::state::tg_data_dir().join("plugins");
        let mut reg = crate::plugins::PluginRegistry::open(&root);
        reg.uninstall(&id).map_err(|e| {
            (
                StatusCode::from_u16(e.code).unwrap_or(StatusCode::BAD_REQUEST),
                e.message,
            )
        })?;
    }
    // BUG-1100：与安装路径对称广播。侧栏导航等订阅者据此重算可见插件，
    // 不再依赖页面本地缓存的「已安装」状态。
    st.notify_config_changed("plugin_uninstall");
    Ok(axum::Json(serde_json::json!({
        "ok": true,
        "plugins": plugins_snapshot(&st).await,
    })))
}

/// `/api/interfaces` 结果缓存（BUG-092）。
///
/// `orig_net::list_all_adapters()` 走 Windows `GetAdaptersAddresses`，实测单次约 1s；
/// 而该端点由「新建下载弹窗一打开」触发 → 弹窗开合肉眼可见卡顿。网卡清单极少变化，
/// 故按 TTL 缓存。TTL 到期后由**命中的那次请求**重算一次 —— 不预刷新、不建后台任务，
/// 不把它变成高频刷新端点（AGENTS.md §5）。
const INTERFACES_TTL: Duration = Duration::from_secs(30);

static INTERFACES_CACHE: OnceLock<RwLock<Option<(Instant, serde_json::Value)>>> = OnceLock::new();

fn interfaces_cache_slot() -> &'static RwLock<Option<(Instant, serde_json::Value)>> {
    INTERFACES_CACHE.get_or_init(|| RwLock::new(None))
}

/// 读缓存：命中且未过期则返回值，否则 None。
fn interfaces_cache_get() -> Option<serde_json::Value> {
    let slot = INTERFACES_CACHE.get()?;
    let guard = slot.read().ok()?;
    let (at, value) = guard.as_ref()?;
    if at.elapsed() < INTERFACES_TTL {
        Some(value.clone())
    } else {
        None
    }
}

fn interfaces_cache_put(value: serde_json::Value) {
    let slot = interfaces_cache_slot();
    if let Ok(mut g) = slot.write() {
        *g = Some((Instant::now(), value));
    }
}

/// 手动失效：配置变更 / 网卡增删后调用，下一次请求立即重算。
/// （`GET /api/interfaces?refresh=1` 走的就是这条路径。）
pub fn invalidate_interfaces_cache() {
    let slot = interfaces_cache_slot();
    if let Ok(mut g) = slot.write() {
        *g = None;
    }
}

#[derive(Deserialize)]
struct InterfacesQuery {
    /// 传任意值（除 `0`/`false`）即强制跳过缓存重算一次 —— 手动失效的 HTTP 出口。
    refresh: Option<String>,
}

impl InterfacesQuery {
    fn wants_refresh(&self) -> bool {
        !matches!(self.refresh.as_deref(), None | Some("0") | Some("false"))
    }
}

/// GET /api/interfaces — 枚举本机网卡（供 UI 多网卡配置页展示）。
///
/// 返回**全部适配器**（含断开/无 IP 的物理网卡，附 `connected` 标记）；
/// 主网卡 always enabled；虚拟网卡（Hyper-V/WSL/隧道等）标记 is_virtual 由前端折叠。
/// 前端据此渲染：主网卡（固定）+ 可用附属网卡（可选开关）+ 未连接网卡（禁用）。
async fn list_interfaces(Query(q): Query<InterfacesQuery>) -> axum::Json<serde_json::Value> {
    if q.wants_refresh() {
        invalidate_interfaces_cache();
    } else if let Some(hit) = interfaces_cache_get() {
        return axum::Json(hit);
    }
    // 枚举网卡是同步阻塞调用（Windows GetAdaptersAddresses，实测 ~1s），
    // 丢到阻塞池执行，避免占住 async worker 线程拖慢其它端点。
    let value = tokio::task::spawn_blocking(compute_interfaces)
        .await
        .unwrap_or_else(|_| compute_interfaces());
    interfaces_cache_put(value.clone());
    axum::Json(value)
}

/// 计算网卡清单（**未缓存**，约 1s；只应由 `list_interfaces` 在缓存未命中时调用）。
fn compute_interfaces() -> serde_json::Value {
    // 全部适配器（Windows: GetAdaptersAddresses；其它平台退化为 up 网卡）
    let all = orig_net::list_all_adapters().unwrap_or_default();
    // 默认池（主网卡）用于判断 enabled
    let pool = orig_net::InterfacePool::resolve(None)
        .unwrap_or_else(|_| orig_net::InterfacePool::default());
    let primary_name = pool.primary.name.clone();
    let enabled_names: std::collections::HashSet<String> = pool
        .members()
        .iter()
        .map(|m| m.name.clone())
        .collect();

    let mut primary_out: Option<serde_json::Value> = None;
    let mut secondaries: Vec<serde_json::Value> = Vec::new();
    for nic in all {
        let connected = nic.ip.is_some() && nic.is_up;
        let entry = serde_json::json!({
            "name": nic.name,
            "description": nic.description,
            "ip": nic.ip.map(|i| i.to_string()),
            "is_default": nic.is_default,
            "connected": connected,
            "is_virtual": nic.is_virtual,
            "enabled": connected && (nic.is_default || enabled_names.contains(&nic.name)),
            "weight": if nic.is_default || enabled_names.contains(&nic.name) {
                pool.members().iter().find(|m| m.name == nic.name).map(|m| m.weight).unwrap_or(1)
            } else {
                1
            },
        });
        if nic.is_default || nic.name == primary_name {
            primary_out = Some(entry);
        } else {
            secondaries.push(entry);
        }
    }
    serde_json::json!({
        "primary": primary_out.unwrap_or_else(|| serde_json::json!({
            "name": pool.primary.name,
            "ip": pool.primary.ip.to_string(),
            "is_default": true,
            "connected": true,
            "is_virtual": false,
            "enabled": true,
            "weight": pool.primary.weight,
        })),
        "secondaries": secondaries,
    })
}


// ---- BUG-903 R1：recache-* proxy —— 缺口计算留在 daemon（纯库操作，零 TG 依赖），
// 下载入队转发 orig-tg 既有 `POST /api/tg/cache/tasks`。daemon 无 MTProto 是 D2-B 的
// 有意设计（BUG-805），旧实现直接注册 `orig_media::routes::recache_series_{gap,missing}`
// 被 `ensure_authorized` 恒 503「no MTProto client in daemon」= 结构性故障（BUG-903）；
// 能力与路由宿主错配正是 BUG-803 的镜像，本 proxy 是归位落地。

type ProxyErr = (StatusCode, axum::Json<serde_json::Value>);

fn proxy_err(code: StatusCode, error: &str) -> ProxyErr {
    (code, axum::Json(serde_json::json!({ "error": error })))
}

/// BUG-1310：daemon 侧的 TG 预检代理。端口真源仍是 `st.tg_port_state()`（BUG-318），
/// 不在 daemon 内另起一套探测逻辑；空体由 axum 的 `Json` 提取器回 422，证明路由已注册。
async fn forward_tg_probe(st: &AppState, suffix: &str, body: serde_json::Value) -> Response {
    let url = format!("http://127.0.0.1:{}{}", st.tg_port_state(), suffix);
    // BUG-1316：预检走专用长超时客户端（120s），不能复用 4s 的 st.http —— 冷消息
    // 跨 5 段拉字节 + ffmpeg 抽帧必然 >4s，超时会被误报成 tg 不可达。
    let resp = match st
        .probe_http
        .post(&url)
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(e) => {
            // BUG-1316：连接失败与响应超时必须分型。原先一律写「unreachable」，
            // 把「tg 活着但预检慢」误报成「tg 挂了」，用户据此重启 app 也修不好。
            let detail = if e.is_timeout() {
                format!("orig-tg 预检超时（120s）at {url}: {e}")
            } else {
                format!("orig-tg unreachable at {url}: {e}")
            };
            return proxy_err(StatusCode::BAD_GATEWAY, &detail).into_response()
        }
    };
    let status = StatusCode::from_u16(resp.status().as_u16())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let text = resp.text().await.unwrap_or_default();
    let value = serde_json::from_str::<serde_json::Value>(&text)
        .unwrap_or_else(|_| serde_json::json!({ "raw": text }));
    (status, axum::Json(value)).into_response()
}

async fn tg_probe_proxy(
    State(st): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    forward_tg_probe(&st, "/api/tg/monitor/probe", body).await
}

async fn tg_probe_cancel_proxy(
    State(st): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    forward_tg_probe(&st, "/api/tg/monitor/probe/cancel", body).await
}

/// 转发一批入队请求到 orig-tg（端口真源 `st.tg_port_state()`，BUG-318）。
/// 任务键经 `taskKey` 显式携带（`g:`/`b:` 前缀由 orig-tg 侧校验，BUG-903 R1）；
/// 失败必须带原因直出（BUG-546），不把上游 401/422/503 折叠成裸 502。
async fn forward_cache_enqueue(
    st: &AppState,
    chat_id: i64,
    message_ids: &[i64],
    task_key: &str,
) -> Result<serde_json::Value, ProxyErr> {
    let url = format!("http://127.0.0.1:{}/api/tg/cache/tasks", st.tg_port_state());
    // reqwest 未开 `json` feature（与 tg_control 同一手写 content-type 先例）。
    let body = serde_json::json!({
        "chatId": chat_id,
        "messageIds": message_ids,
        "taskKey": task_key,
    });
    let resp = st
        .http
        .post(&url)
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| {
            proxy_err(
                StatusCode::BAD_GATEWAY,
                &format!("orig-tg unreachable at {url}: {e}"),
            )
        })?;
    let status = resp.status();
    let bytes = resp.bytes().await.map_err(|e| {
        proxy_err(StatusCode::BAD_GATEWAY, &format!("orig-tg response unreadable: {e}"))
    })?;
    let v: serde_json::Value =
        serde_json::from_slice(&bytes).unwrap_or(serde_json::json!({}));
    if !status.is_success() {
        // 上游错误原样透传（401 未登录 / 422 契约 / 503 不可用），body 带上游原因。
        return Err((
            status,
            axum::Json(serde_json::json!({
                "error": "orig-tg enqueue rejected",
                "upstream": v,
            })),
        ));
    }
    Ok(v)
}

/// 转发全部缺口批次并汇总。`alreadyIngested` 的批没有建任务，不计入 enqueued/groups。
async fn forward_gap_batches(
    st: &AppState,
    batches: &[orig_media::routes::GapBatch],
    key_prefix: &str,
) -> Result<(usize, usize), ProxyErr> {
    let mut enqueued = 0usize;
    let mut groups = 0usize;
    for b in batches {
        let first = b.message_ids[0];
        let task_key = format!("{key_prefix}:{}:{}", b.chat_id, first);
        let v = forward_cache_enqueue(st, b.chat_id, &b.message_ids, &task_key).await?;
        if v.get("alreadyIngested").is_none() {
            enqueued += b.message_ids.len();
            groups += 1;
        }
    }
    Ok((enqueued, groups))
}

/// T0 登记照旧在 daemon：媒体库 = daemon 持有的 media_library.db（BUG-805/D2-B），
/// 缺口补下的消息必须登记进**新库**，否则「按组清单」看不到补进来的内容。
fn spawn_register_enqueued(
    media: Arc<orig_media::state::AppState>,
    batches: Vec<orig_media::routes::GapBatch>,
) {
    tokio::spawn(async move {
        for b in batches {
            orig_media::routes::register_enqueued_items(&media, b.chat_id, &b.message_ids, None)
                .await;
        }
    });
}

/// `POST /api/media/series/:id/recache-gap`（D22-A② / BUG-296；BUG-903 R1 proxy）。
async fn recache_gap_proxy(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<axum::response::Response, ProxyErr> {
    let media = st.media_state.clone().ok_or_else(|| {
        proxy_err(StatusCode::SERVICE_UNAVAILABLE, "media store unavailable in daemon")
    })?;
    let batches = orig_media::routes::compute_series_gaps(&media.store, id)
        .await
        .map_err(|e| proxy_err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
        .ok_or_else(|| proxy_err(StatusCode::NOT_FOUND, "series not found"))?;
    let (enqueued, groups) = forward_gap_batches(&st, &batches, "g").await?;
    if groups > 0 {
        spawn_register_enqueued(media.clone(), batches.clone());
    }
    Ok(axum::Json(serde_json::json!({
        "enqueued": enqueued,
        "groups": groups,
    }))
    .into_response())
}

/// `POST /api/media/series/:id/recache-missing`（BUG-261；BUG-903 R1 proxy）。
async fn recache_missing_proxy(
    State(st): State<Arc<AppState>>,
    Path(id): Path<i64>,
) -> Result<axum::response::Response, ProxyErr> {
    let media = st.media_state.clone().ok_or_else(|| {
        proxy_err(StatusCode::SERVICE_UNAVAILABLE, "media store unavailable in daemon")
    })?;
    let (batches, skipped) =
        orig_media::routes::compute_series_missing(&media.store, id)
            .await
            .map_err(|e| proxy_err(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?
            .ok_or_else(|| proxy_err(StatusCode::NOT_FOUND, "series not found"))?;
    let (enqueued, groups) = forward_gap_batches(&st, &batches, "b").await?;
    if groups > 0 {
        spawn_register_enqueued(media.clone(), batches.clone());
    }
    Ok(axum::Json(serde_json::json!({
        "enqueued": enqueued,
        "groups": groups,
        "skipped": skipped,
    }))
    .into_response())
}

/// BUG-805 / D2-B：`/api/media/*` 的**唯一注册表**在 daemon。
///
/// handler 实体来自共享 crate `orig-media::routes`（不依赖 orig-tg 进程）。
/// 媒体库不可用时（`state.media_state == None`）整个子路由不挂载，
/// 端点直接 404，而不是挂上去再返回 503 假装存在。
fn media_router(state: Arc<orig_media::state::AppState>) -> axum::Router {
    axum::Router::new()
        .route("/api/media/stats", get(orig_media::routes::media_stats))
        .route(
            "/api/media/items",
            get(orig_media::routes::list_media_items).post(orig_media::routes::import_media_items),
        )
        .route(
            "/api/media/items/:id",
            get(orig_media::routes::get_media_item).patch(orig_media::routes::patch_media_item).delete(orig_media::routes::delete_media_item),
        )
        .route("/api/media/items/:id/tags", get(orig_media::routes::get_media_item_tags).put(orig_media::routes::set_media_item_tags))
        // BUG-1274（WM10）：自定义标记挂载（与 tags 零共享，独立表）。
        .route(
            "/api/media/items/:id/marks",
            get(orig_media::routes::get_media_item_marks).put(orig_media::routes::set_media_item_marks),
        )
        .route("/api/media/items/:id/raw", get(orig_media::routes::media_item_raw))
        // 网格/封面用的**真缩略图**（`?w=`）：原图当缩略图是媒体库卡顿的根因。
        .route("/api/media/items/:id/thumb", get(orig_media::routes::media_item_thumb))
        // BUG-657B：进度条位置帧雪碧图（悬停看帧选位）
        .route("/api/media/items/:id/sprite", get(orig_media::routes::media_item_sprite))
        .route("/api/media/items/:id/sprite/meta", get(orig_media::routes::media_item_sprite_meta))
        .route("/api/media/items/:id/sprite/frame/:index", get(orig_media::routes::media_item_sprite_frame))
        .route("/api/media/items/:id/sprite.jpg", get(orig_media::routes::media_item_sprite_jpg))
        // BUG-1230：水印候选——候选表只存证据，原厂/第三方裁定权 100% 在人。
        .route("/api/media/items/:id/watermark/candidates", get(orig_media::routes::media_watermark_candidates))
        // BUG-1377：人工补录漏检文字；只写候选表，不写 item verdict。
        .route(
            "/api/media/items/:id/watermark/candidates/manual",
            axum::routing::post(orig_media::routes::add_manual_watermark_candidate),
        )
        .route("/api/media/items/:id/watermark/detect", axum::routing::post(orig_media::routes::detect_media_watermark_candidates))
        .route(
            "/api/media/items/:id/watermark/candidates/:cid",
            axum::routing::patch(orig_media::routes::decide_media_watermark_candidate)
                .delete(orig_media::routes::ignore_media_watermark_candidate),
        )
        // BUG-1201：媒体库详情的显式「生成浏览图」批量端点；唯一生成真源仍在 orig-media。
        .route(
            "/api/media/items/sprite/generate",
            axum::routing::post(orig_media::routes::generate_sprite_batch),
        )
        // BUG-1201 M5：面板再次打开的纯读回填端点（不触发生成、不写 DB）。
        .route(
            "/api/media/items/sprite/status",
            get(orig_media::routes::sprite_status_batch),
        )
        // BUG-1302 M2/M5：媒体预览质量配置 + 图片生成后台任务（进程内队列）。
        .route(
            "/api/media/preview/settings",
            get(orig_media::routes::get_media_preview_settings)
                .put(orig_media::routes::put_media_preview_settings),
        )
        .route(
            "/api/media/preview/jobs",
            get(orig_media::routes::list_preview_jobs)
                .post(orig_media::routes::create_preview_job),
        )
        .route(
            "/api/media/preview/jobs/:id/cancel",
            axum::routing::post(orig_media::routes::cancel_preview_job),
        )
        // BUG-208：浏览器无硬件 HEVC 时的兼容流（按需实时转码 H.264 + 代理缓存）。
        .route("/api/media/items/:id/stream", get(orig_media::routes::media_item_stream))
        // BUG-844：预烤调度的唯一真源在引擎。前端一次声明「焦点 + 序列」，
        // 优先级 / 并发 / 预留槽 / 预算状态全由这里决定；GET 是只读诊断口。
        //
        // ★ 2026-11-10 已下线（BUG-866 第二轮 A 案：直投是默认，播放路径不许等 ffmpeg）。
        // 端点不再注册 ⇒ 404；引擎侧 `BAKE_RETIRED` 同时把内部入口全部熄灭，
        // 旧前端/脚本即便拿到旧地址也烤不动任何东西。
        // BUG-637：「重建缓存」动词 —— 删掉这条内容的所有代理产物（含 `.part`）与
        // 失败标记，让下一次播放从零开始转（而不是接着在坏产物/坏标记上重试）。
        .route(
            "/api/media/items/:id/stream/reset",
            axum::routing::post(orig_media::routes::media_item_stream_reset),
        )
        // BUG-837：播放完成的状态持久化落点（`media_item.cache_status` 第 5 真源）。
        .route(
            "/api/media/items/:id/cache-status",
            axum::routing::post(orig_media::routes::set_item_cache_status_route),
        )
        // BUG-653：转码失败不再是终态 —— 清单可读、可立即重试（自愈循环的显式入口）。
        .route(
            "/api/media/transcode/failures",
            get(orig_media::routes::list_transcode_failures),
        )
        .route(
            "/api/media/transcode/repair",
            axum::routing::post(orig_media::routes::repair_transcode_failures),
        )
        /*
         * BUG-754：格式转换插件（原视频转成目标格式，产物 = 新条目）。
         *
         * 与上面的 `/transcode/failures|repair` **不是同一件事**：那两条是「播放代理
         * 转码失败的自愈」，属播放链路；这里是把整片转成另一个文件，属插件能力。
         * 路径同族是历史原因（都叫 transcode），语义以 `/jobs` 这一段区分。
         */
        .route(
            "/api/media/transcode/jobs",
            get(orig_media::routes::list_transcode_jobs).post(orig_media::routes::create_transcode_job),
        )
        // BUG-759/P0：清空已结束任务（字面量段，与 `:id` 不冲突，matchit 静态优先）。
        .route(
            "/api/media/transcode/jobs/clear-finished",
            axum::routing::post(orig_media::routes::clear_finished_transcode_jobs),
        )
        .route(
            "/api/media/transcode/jobs/:id",
            axum::routing::delete(orig_media::routes::delete_transcode_job),
        )
        .route(
            "/api/media/transcode/jobs/:id/cancel",
            axum::routing::post(orig_media::routes::cancel_transcode_job),
        )
        .route(
            "/api/media/transcode/jobs/:id/retry",
            axum::routing::post(orig_media::routes::retry_transcode_job),
        )
        .route(
            "/api/media/transcode/queue",
            axum::routing::get(orig_media::routes::get_transcode_queue).patch(orig_media::routes::patch_transcode_queue),
        )
        // BUG-851：模式 B 合集打包（多短视频当单文件 .ohc 播放）。
        .route(
            "/api/media/transcode/collection",
            axum::routing::post(orig_media::routes::create_collection_job),
        )
        .route(
            "/api/media/collection/:id/meta",
            axum::routing::get(orig_media::routes::get_collection_meta),
        )
        .route(
            "/api/media/collection/:id/segment/:n",
            axum::routing::get(orig_media::routes::get_collection_segment),
        )
        // `.ohc` 虚拟索引（schema=2，零字节复制）：A′ 直出播放链路。
        // 与 OHC1 二进制容器端点共存、互不替换。
        .route(
            "/api/media/ohc",
            axum::routing::post(orig_media::routes::create_ohc),
        )
        .route(
            "/ohc/meta",
            axum::routing::get(orig_media::routes::get_ohc_meta),
        )
        .route(
            "/ohc/segment/:id/:n",
            axum::routing::get(orig_media::routes::get_ohc_segment),
        )
        // BUG-820：播放侧活动 ffmpeg 实时注册表（正在转哪个 / live 还是烤制 / 几路）。
        // 与 `/jobs`（格式转换队列，落库持久）不同源：这是进程注册表，只读。
        .route("/api/media/transcode/active", get(orig_media::routes::get_transcode_active))
        .route("/api/media/proxy/budget", get(orig_media::routes::get_proxy_budget))
        .route("/api/media/items/:id/format", get(orig_media::routes::media_item_format))
        .route("/api/media/items/by-ref", get(orig_media::routes::media_item_by_ref))
        .route("/api/media/items/by-refs", get(orig_media::routes::media_item_by_refs))
        .route("/api/media/export/preview", get(orig_media::routes::export_preview))
        .route("/api/media/export", axum::routing::post(orig_media::routes::export_media))
        // BUG-1379 / G6：P6 导出目录 → studio 逐片上传（BUG-1390：读 OAuth 授权 token）。
        .route("/api/media/studio/upload", axum::routing::post(orig_media::studio_upload::studio_upload))
        // BUG-1390：OAuth 第三方授权客户端端点（hub 侧，非对端授权服务）。
        .route("/api/oauth/status", get(orig_media::oauth_client::oauth_status))
        .route("/api/oauth/connect", axum::routing::post(orig_media::oauth_client::oauth_connect))
        .route("/api/oauth/callback", axum::routing::post(orig_media::oauth_client::oauth_callback))
        .route("/api/oauth/disconnect", axum::routing::post(orig_media::oauth_client::oauth_disconnect))
        // D24-A（BUG-311）：批量整理（mp3tag 式）—— 预览全表 diff 与执行分两端点。
        // 「一动词一端点」：preview 只读、可随意重复调用；apply 才落盘。
        .route(
            "/api/media/organize/preview",
            axum::routing::post(orig_media::routes::organize_preview),
        )
        .route(
            "/api/media/organize/apply",
            axum::routing::post(orig_media::routes::organize_apply),
        )
        .route("/api/media/organize/presets", get(orig_media::routes::organize_presets))
        // BUG-469：剧集级整理 —— 以一部剧为单位、按资产类型（视频/图片/文字）分派目录。
        .route(
            "/api/media/organize/series/preview",
            axum::routing::post(orig_media::routes::organize_series_preview),
        )
        .route(
            "/api/media/organize/series/apply",
            axum::routing::post(orig_media::routes::organize_series_apply),
        )
        // BUG-1120：媒体库整理（库内数据治理，与发布层 organize 严格区分）。
        // preview 只读；apply 单事务 + planHash 校验 + before 快照；snapshot 只读恢复记录。
        .route(
            "/api/media/library/organize/preview",
            axum::routing::post(orig_media::routes::library_organize_preview),
        )
        .route(
            "/api/media/library/organize/apply",
            axum::routing::post(orig_media::routes::library_organize_apply),
        )
        .route(
            "/api/media/library/organize/snapshot/:id",
            axum::routing::get(orig_media::routes::library_organize_snapshot),
        )
        .route(
            "/api/media/series",
            get(orig_media::routes::list_media_series).post(orig_media::routes::create_media_series),
        )
        .route(
            "/api/media/series/:id",
            get(orig_media::routes::get_media_series)
                .patch(orig_media::routes::patch_media_series)
                .delete(orig_media::routes::delete_media_series),
        )
        .route(
            "/api/media/series/:id/tags",
            axum::routing::put(orig_media::routes::set_media_series_tags),
        )
        .route(
            "/api/media/series/:id/episodes",
            axum::routing::post(orig_media::routes::add_media_episode),
        )
        .route(
            "/api/media/series/:id/episodes/append",
            axum::routing::post(orig_media::routes::append_media_episodes),
        )
        .route(
            "/api/media/series/:id/merge",
            axum::routing::post(orig_media::routes::merge_media_series),
        )
        // BUG-261：剧集级「补缺」——一次请求把这部剧所有无字节分集的可缓存来源
        // 入队（本仓规约：批量操作禁止前端循环调单条；判据 2 要求 10 集缺 ⇒ 1 个请求）。
        // BUG-704：剧集「整理」——归并错编的集、统一集标题、报告路径异常。
        // `apply=false` 是预览（dry-run），`true` 才真写；两步都要，禁止一键直接改库。
        .route(
            "/api/media/series/:id/normalize",
            axum::routing::post(orig_media::routes::normalize_media_series),
        )
        // BUG-703：全库「重复内容」清理 —— 同集多份同内容 / 纯孤儿条目可清，
        // 跨集同内容只报告（`media_episode.item_id` 全表 UNIQUE，同一份内容进两部剧
        // 必须两条，删了等于删集）。同样两段式：`apply=false` 预览。
        .route("/api/media/dedupe", axum::routing::post(orig_media::routes::dedupe_media_content))
        // BUG-903 R1：recache-missing / recache-gap **不再**直接注册 orig-media handler
        //（daemon 无 MTProto，`ensure_authorized` 在此恒 503 = 结构性故障）；改由
        // 主 router 的 `recache_missing_proxy` / `recache_gap_proxy` 承载（缺口计算
        // 读本进程 media_library.db，入队转发 orig-tg）。
        // D22-A②（BUG-296）：剧集级组清单 —— 序号全集 + 每条状态 + 真缺口（先减挂图）。
        // 剧集详情的「缺集灰条」与「已登记未编入」列表都由它派生。
        .route(
            "/api/media/series/:id/manifest",
            get(orig_media::routes::get_series_manifest),
        )
        // BUG-730：换主图「其他图片」层的候选 —— 只出**图**（photo），带上「这张图在
        // 别处属于哪部剧」，并排除本剧自己用过的、以及没有字节的（后者永远点不动）。
        // 不能复用 `/api/media/items?kind=photo`：那里 `seriesId` 只从 `media_episode`
        // 派生，图片的 `seriesId` 恒为 NULL ⇒ 前端「不是本剧」的过滤形同虚设。
        .route(
            "/api/media/series/:id/cover-candidates",
            get(orig_media::routes::list_cover_candidates),
        )
        // D22-A⑥：人工**拆剧** —— 把同一部剧里被误并进来的条目移到新剧集。
        // 组键统一后「同频道同名幂等同一部」，误并的出口只有这一个（不做自动冲突弹窗）。
        .route(
            "/api/media/series/:id/split",
            axum::routing::post(orig_media::routes::split_media_series),
        )
        // BUG-771 切片 B：把某个条目（主条目或备用来源）移动到指定剧集的指定槽位。
        .route(
            "/api/media/item/:itemId/move-to-slot",
            axum::routing::post(orig_media::routes::move_item_to_slot_handler),
        )
        .route(
            "/api/media/episodes/:id",
            axum::routing::patch(orig_media::routes::patch_media_episode).delete(orig_media::routes::delete_media_episode),
        )
        .route(
            "/api/media/episodes/:id/move",
            axum::routing::post(orig_media::routes::move_media_episode),
        )
        // 备用来源（BUG-039 冲突1）：同一集多缓存来源 —— 挂载 / 切主 / 摘除。
        .route(
            "/api/media/episodes/:id/sources",
            axum::routing::post(orig_media::routes::attach_episode_source),
        )
        .route(
            "/api/media/episodes/:id/sources/primary",
            axum::routing::post(orig_media::routes::switch_episode_source),
        )
        .route(
            "/api/media/episodes/:id/sources/:item_id",
            axum::routing::delete(orig_media::routes::detach_episode_source),
        )
        // 集级图片挂载（BUG-168）：一集可挂多张图（replace-all），一图也可挂多集。
        .route(
            "/api/media/episodes/:id/images",
            axum::routing::post(orig_media::routes::attach_episode_images),
        )
        .route(
            "/api/media/episodes/:id/images/:item_id",
            axum::routing::delete(orig_media::routes::detach_episode_image),
        )
        // 集的统一挂载读模型（D1=B 第一步）：主条目 / 备用源 / 挂图收敛成一个有序列表。
        .route(
            "/api/media/episodes/:id/bindings",
            get(orig_media::routes::list_episode_bindings),
        )
        // BUG-1283（方案 D）：内容类型可管理列表。写路径校验、前端下拉、播放判据
        // 三处的唯一真源；内置项禁删、自定义项删时存量回填 other。
        .route(
            "/api/media/content-types",
            get(orig_media::routes::list_content_types)
                .post(orig_media::routes::create_content_type),
        )
        .route(
            "/api/media/content-types/:code",
            axum::routing::patch(orig_media::routes::patch_content_type)
                .delete(orig_media::routes::delete_content_type),
        )
        .route("/api/media/tags", get(orig_media::routes::list_media_tags).post(orig_media::routes::create_media_tag))
        .route(
            "/api/media/tags/:id",
            axum::routing::patch(orig_media::routes::patch_media_tag).delete(orig_media::routes::delete_media_tag),
        )
        // BUG-1274（WM10）：标记项定义（独立表，不复用 media_tag）。
        .route(
            "/api/media/marks",
            get(orig_media::routes::list_media_marks).post(orig_media::routes::create_media_mark),
        )
        .route(
            "/api/media/marks/:id",
            axum::routing::delete(orig_media::routes::delete_media_mark),
        )
        // BUG-1250 黑名单标识：全局水印文字规则（与标记/标签零共享）。
        .route(
            "/api/media/watermark-blacklist",
            get(orig_media::routes::list_watermark_blacklist)
                .post(orig_media::routes::create_watermark_blacklist),
        )
        .route(
            "/api/media/watermark-blacklist/:id",
            axum::routing::delete(orig_media::routes::delete_watermark_blacklist)
                .patch(orig_media::routes::patch_watermark_blacklist),
        )
        .route("/api/media/scan", axum::routing::post(orig_media::routes::scan_media_dir))
        // BUG-420：内容 hash 覆盖率体检 + 存量回填（`hash_file` 的生产入口）。
        .route("/api/media/hashes", get(orig_media::routes::media_hash_coverage))
        .route(
            "/api/media/hashes/backfill",
            axum::routing::post(orig_media::routes::media_hash_backfill),
        )
        // BUG-1160：本地条目字节归仓 .blobs/ab/cd/<hash>（新入库 + 存量迁移同一逻辑）
        .route(
            "/api/media/blobs/house-local",
            axum::routing::post(orig_media::routes::media_house_local_blobs),
        )
        // M2 缓存模块独立路由组（BUG-051 §0：缓存不再挂在 TG 端）
        .with_state(state)
}

/// 构造路由树（含鉴权中间件）。
pub fn router(state: Arc<AppState>) -> axum::Router {
    let core = axum::Router::new()
        .route("/health", get(health))
        // BUG-392：GET 是**统一列表**（全来源）；POST（新增任务）语义不变。
        .route("/api/downloads", get(list_unified).post(add))
        // BUG-1327：新建任务前目标路径预检（纯读，复用 add 的落点/改名规则）。
        .route("/api/downloads/probe-path", axum::routing::post(probe_path))
        .route(
            "/api/downloads/:id",
            get(get_one).post(action).delete(delete_one),
        )
        // BUG-773：批量动作统一意图入口（全来源，后端差分处置，前端零意图逻辑）。
        .route("/api/downloads/bulk", axum::routing::post(bulk_action))
        // BUG-322：重试与 pause/resume/cancel 操作对象不同（记录 vs 活体句柄），
        // 故独立成动词端点，不塞进 body `action`。
        .route("/api/downloads/:id/retry", axum::routing::post(retry_one))
        // BUG-1325：重新下载 —— 作废旧字节与身份票、同 URL 从头重下（与 retry 正交）。
        .route("/api/downloads/:id/redownload", axum::routing::post(redownload_one))
        .route("/api/events", get(events))
        .route("/api/activity", get(activity))
        // BUG-299 M2-T00a：受管下载根成品事实（文件域「全部文件」的 downloads 一侧）。
        // GET 枚举 / DELETE 删除（受管根边界守卫，见 files.rs）。
        .route("/api/files", get(files::list_files).delete(files::delete_file))
        // BUG-323 缺陷③：WEB（网页调试模式）没有系统原生目录对话框 ⇒ 设置页
        // 「浏览…」在浏览器里是死的。补一个只读目录浏览端点，让挑目录这条通路
        // 与桌面壳同源（详见 fsbrowse.rs 头部注释）。
        .route("/api/fs/dirs", get(fsbrowse::list_dirs))
        .route("/api/interfaces", get(list_interfaces))
        .route("/api/config", get(get_config))
        // BUG-1310：预检代理只做服务端转发；能力真源仍在 orig-tg，避免 daemon 缺 MTProto 客户端。
        .route("/api/tg/monitor/probe", axum::routing::post(tg_probe_proxy))
        .route("/api/tg/monitor/probe/cancel", axum::routing::post(tg_probe_cancel_proxy))
        // BUG-1065：WEB 访问源（CORS）用户白名单的整表替换入口。
        .route("/api/config/cors", axum::routing::put(put_config_cors))
        // BUG-805 / D2-A：daemon 自有媒体库状态。诊断端点，**不承接**前端媒体流量
        // （mediaBase 仍指向 orig-tg，直到下一批切流）。
        .route("/api/media/library/status", get(media_library_status))
        .route("/api/config/classify", axum::routing::put(put_config_classify))
        .route("/api/config/proxy", axum::routing::put(put_config_proxy))
        // BUG-234：download_dir 此前只读（GET /api/config），设置页改了也不生效 ——
        // 补上与 classify/proxy/tg 同语义的「运行时生效 + 持久化」端点。
        .route("/api/config/download", axum::routing::put(put_config_download))
        // BUG-599：并发数即时项的唯一写入口 + 「重置本区」要用的引擎默认值。
        .route(
            "/api/config/connections",
            axum::routing::put(put_config_connections),
        )
        .route("/api/config/defaults", axum::routing::get(get_config_defaults))
        // BUG-991 ②：只读加速点/能力端点（installer 探测 + 前端选择块共用，失败回退直连）。
        .route("/api/config/resolver", axum::routing::get(get_config_resolver))
        // D23-A⑥：设置页「库根目录」同步写 daemon（与 TG 共用同一受管根）。
        .route("/api/config/library", axum::routing::put(put_config_library))
        .route("/api/proxy/verify", axum::routing::post(post_proxy_verify))
        // BUG-358：插件启停/重启走**插件无关**的路径（前端只认 id）。
        .route("/api/plugins/:id/enabled", axum::routing::put(put_plugin_enabled))
        // BUG-848 §3.3：插件声明式页面模板（宿主 TemplateRenderer 消费）。
        .route("/api/plugins/:id/ui", axum::routing::get(get_plugin_ui))
        // BUG-1385 G7：通用插件配置读写（config.schema 的持久化落点）。
        .route("/api/plugins/:id/config", axum::routing::get(get_plugin_config).put(put_plugin_config))
        // BUG-855：插件页的数据请求转发到插件自带服务（目标由 plugin.toml [service] 声明）。
        .route(
            "/api/plugin/:id/*rest",
            axum::routing::any(any_plugin_data),
        )
        .route("/api/plugins/:id/restart", axum::routing::post(post_plugin_restart))
        // BUG-808：本地 `.ohplug` 安装/卸载（只接受本地包路径，远程默认禁）。
        .route("/api/plugins/install", axum::routing::post(post_plugin_install))
        // 可安装插件目录（APP 设置页点击安装的数据源）。
        .route("/api/plugins/catalog", axum::routing::get(get_plugin_catalog))
        .route("/api/plugins/install-from-url", axum::routing::post(post_plugin_install_from_url))
        .route("/api/plugins/:id", axum::routing::delete(delete_plugin))
        // 旧路径别名（桌面壳仍在调）：内部转调上面两个处理器，语义完全一致。
        .route("/api/config/tg", axum::routing::put(put_config_tg))
        .route("/api/tg/restart", axum::routing::post(post_tg_restart))
        // BUG-903 R1：recache-gap / recache-missing 由 **proxy** 承载 —— 挂主 router
        // 才能同时拿到 `media_state`（缺口计算）与 `tg_port_state()`（转发 orig-tg）；
        // media_router 只吃 media_state，挂不了转发。前端 URL 不变（mediaBase 19786）。
        .route(
            "/api/media/series/:id/recache-gap",
            axum::routing::post(recache_gap_proxy),
        )
        .route(
            "/api/media/series/:id/recache-missing",
            axum::routing::post(recache_missing_proxy),
        )
        // M5 局域网只读共享的**管理面**（feature-share.md §4.1）。
        // 必须挂在主 router 的链上、且位于 auth_middleware 之内：只读面另有独立
        // listener，只绑用户显式选的网卡；管理面永远只走环回 + 主 token。
        // 这里不单独 with_state， merger 与 core 同为 Router<Arc<AppState>>。
        .merge(crate::share::management_routes(axum::Router::new()))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        .with_state(state.clone());

    // 媒体库子路由用**另一个** state 类型，先各自 with_state 成 Router<()> 再合并。
    match state.media_state.as_ref() {
        Some(ms) => core.merge(media_router(ms.clone())),
        None => core,
    }
}

/// 当前 Unix 秒（`pub(crate)`：`activity.rs` 的时间戳同源，避免两套时钟口径）。
pub(crate) fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-991 ②：只读加速点端点出参结构——enabled / probe_timeout_ms /
    /// mirror_prefixes / sources（每前缀一条 builtin 源）。
    #[test]
    fn resolver_config_value_shape_bug991() {
        let cfg = crate::config::ResConfig {
            enabled: true,
            probe_timeout_ms: 2000,
            mirror_prefixes: vec!["http://m1/fast".to_string()],
        };
        let v = resolver_config_value(&cfg);
        assert_eq!(v["enabled"], true);
        assert_eq!(v["probe_timeout_ms"], 2000);
        assert_eq!(v["mirror_prefixes"][0], "http://m1/fast");
        let sources = v["sources"].as_array().expect("sources 必须是数组");
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0]["from"], "builtin");
        assert_eq!(sources[0]["prefix"], "http://m1/fast");
        assert!(sources[0]["healthy"].is_null());
    }

    /// BUG-1134 S2a：插件源合并——无贡献逐字段不变（P3），有贡献追加并标 from:'plugin'。
    #[test]
    fn merge_plugin_sources_adds_plugin_entries_bug1134() {
        let base = serde_json::json!({
            "enabled": true,
            "probe_timeout_ms": 2000,
            "sources": [{"id":"builtin-1","prefix":"http://m","from":"builtin","healthy":null,"reason":null}]
        });
        // 无贡献 → 完全不变
        let unchanged = merge_plugin_sources(base.clone(), &[]);
        assert_eq!(unchanged, base);
        // 一个插件贡献 resolver
        let c = crate::plugins::CapabilityContribution {
            plugin_id: "cdn-accel".into(),
            data: serde_json::json!({
                "version": 1,
                "sources": [{
                    "id":"cdn-accel:ghfast",
                    "prefix":"https://ghfast.top",
                    "label":"ghfast.top",
                    "pluginId":"cdn-accel"
                }]
            }),
        };
        let merged = merge_plugin_sources(base, &[c]);
        let sources = merged["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 2, "内置 1 + 插件 1");
        assert_eq!(sources[0]["from"], "builtin", "内置源在前");
        assert_eq!(sources[1]["from"], "plugin", "插件源在后且标记");
        assert_eq!(sources[1]["pluginId"], "cdn-accel");
        assert_eq!(sources[1]["id"], "cdn-accel:ghfast");
    }

    /// BUG-1134 S2b：source id → prefix 解析（内置 id=prefix、插件 id 带命名空间、未选=None）。
    #[test]
    fn resolve_accel_prefixes_bug1134() {
        let builtin = vec!["https://m1/fast".to_string()];
        let plugin = vec![serde_json::json!({
            "id":"cdn-accel",
            "sources":[{"id":"cdn-accel:ghfast","prefix":"https://ghfast.top","pluginId":"cdn-accel"}]
        })];
        // 未选 → None（不可返回空数组，否则候选被清空）
        assert!(resolve_accel_prefixes(None, &builtin, &plugin).is_none());
        // 内置 + 插件混选
        let ids = vec!["https://m1/fast".to_string(), "cdn-accel:ghfast".to_string(), "unknown".to_string()];
        let got = resolve_accel_prefixes(Some(&ids), &builtin, &plugin).unwrap();
        assert_eq!(got, vec!["https://m1/fast", "https://ghfast.top"], "按 id 解析，未知丢弃");
    }

    /// BUG-1134 S2 端到端（无运行栈）：真实 registry 目录 → capabilities('resolver')
    /// → resolver 合并 → 弹窗选中 id → prefix 解析 → effective_mirror_source。
    #[test]
    fn cdn_plugin_full_chain_bug1134() {
        let nano = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("ohplug_e2e_{}_{}", std::process::id(), nano));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cdn-accel/capabilities")).unwrap();
        std::fs::write(dir.join("cdn-accel/capabilities/resolver.json"),
            r#"{"version":1,"sources":[{"id":"ghfast","label":"ghfast.top","prefix":"https://ghfast.top"}]}"#).unwrap();
        std::fs::write(dir.join("plugins.toml"), r#"
[[plugins]]
id = "cdn-accel"
label = "CDN"
version = "1"
kind = "library"
provides = ["resolver"]
enabled = true
installed_at = 1
"#).unwrap();

        // ① 能力发现：插件贡献 resolver
        let reg = crate::plugins::PluginRegistry::open(&dir);
        let caps = reg.capabilities("resolver");
        assert_eq!(caps.len(), 1, "装了启用插件 → 有 resolver 贡献");

        // ② 端点合并：sources 出现 from:'plugin'
        let cfg = crate::config::ResConfig {
            enabled: true,
            probe_timeout_ms: 2000,
            mirror_prefixes: vec!["https://builtin.mirror".to_string()],
        };
        let merged = merge_plugin_sources(resolver_config_value(&cfg), &caps);
        let sources = merged["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 2, "内置 1 + 插件 1 ⇒ 弹窗展示不同");
        let plugin_src = sources.iter().find(|s| s["from"] == "plugin").unwrap();
        let plugin_src_id = plugin_src["id"].as_str().unwrap().to_string();
        assert_eq!(plugin_src_id, "cdn-accel:ghfast");

        // ③ 弹窗选中插件源 → 解析成真实 prefix
        let plugin_values: Vec<serde_json::Value> = caps.iter().map(|c| c.data.clone()).collect();
        let selected = resolve_accel_prefixes(
            Some(&[plugin_src_id.clone()]),
            &cfg.mirror_prefixes,
            &plugin_values,
        ).unwrap();
        assert_eq!(selected, vec!["https://ghfast.top"], "插件 source id → 真实 prefix");

        // ④ 最终候选集 = 插件 prefix（弹窗限定后只剩它）
        let all_plugin_prefixes: Vec<String> = selected.clone();
        let eff = crate::resolver::effective_mirror_source(
            &cfg, None, Some(&selected), &all_plugin_prefixes);
        assert_eq!(eff.mirror_prefixes, vec!["https://ghfast.top"], "下载走插件源");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-562 判据 2：解析成功（200）必须换直链 + 带嗅探文件名。
    #[test]
    fn ytdlp_response_ok_yields_direct_link_bug562() {
        let body = r#"{"url":"https://media.example/video.mp4","filename":"Some Video.mp4","extractor":"Youtube"}"#;
        let ext = classify_ytdlp_resolve_response(200, body).expect("200 must classify as Ok(Some)");
        let ext = ext.expect("200 must yield Some");
        assert_eq!(ext.url, "https://media.example/video.mp4");
        assert_eq!(ext.filename.as_deref(), Some("Some Video.mp4"));
        assert_eq!(ext.extractor.as_deref(), Some("Youtube"));
    }

    /// BUG-562 判据 3（fail-closed 边界）：409（未启用/未安装/Unsupported URL）
    /// = **不适用** ⇒ `Ok(None)`，原生直链流照旧 —— 绝不把「没装」当「失败」。
    #[test]
    fn ytdlp_response_conflict_is_not_applicable_bug562() {
        for body in [
            r#"{"error":"ytdlp-disabled"}"#,
            r#"{"error":"ytdlp-unavailable"}"#,
            r#"{"error":"ytdlp-unsupported"}"#,
            "",
        ] {
            assert!(
                classify_ytdlp_resolve_response(409, body)
                    .expect("409 must be Ok")
                    .is_none(),
                "409 body={body:?} must classify as not applicable"
            );
        }
    }

    /// BUG-562 判据 3：422（已启用但解析失败）必须携带原因上抛 ——
    /// daemon 把它写进任务 error 留行可重试，**绝不回退成「把页面当文件下载」**。
    #[test]
    fn ytdlp_response_extract_failure_keeps_reason_bug562() {
        let err = classify_ytdlp_resolve_response(
            422,
            r#"{"error":"yt-dlp extract failed: sign in to confirm your age"}"#,
        )
        .expect_err("422 must be fail-closed");
        assert!(
            err.contains("sign in to confirm your age"),
            "reason must be preserved, got: {err}"
        );
        // 非 200/409 且无 error 字段 ⇒ 至少带状态码，不留空因。
        assert_eq!(
            classify_ytdlp_resolve_response(500, "").expect_err("500 must fail"),
            "HTTP 500"
        );
        // 200 但 body 不是契约形状 ⇒ 也按失败处理（不静默吞）。
        assert!(classify_ytdlp_resolve_response(200, "not json").is_err());
    }

    /// BUG-1222 判据：解析服务读超时 = 不适用（回退原生直连），而不是任务失败。
    /// 用真实报错串（WinRust.exe 那条任务的库记录原文）做样本。
    #[test]
    fn resolver_read_timeout_falls_back_bug1222() {
        let body = r#"{"error":"yt-dlp: ERROR: [generic] WinRust: Unable to download webpage: HTTPSConnectionPool(host='github.com', port=443): Read timed out. (read timeout=20.0)"}"#;
        assert!(
            classify_ytdlp_resolve_response(500, body)
                .expect("timeout must not be fatal")
                .is_none(),
            "read timeout must fall back to native direct download"
        );
        // 非超时的解析失败仍 fail-closed（BUG-562 边界不破）。
        assert!(classify_ytdlp_resolve_response(
            422,
            r#"{"error":"yt-dlp extract failed: sign in to confirm your age"}"#
        )
        .is_err());
        assert_eq!(
            classify_ytdlp_resolve_response(500, "").expect_err("500 must fail"),
            "HTTP 500"
        );
    }
    use super::next_free_path;
    use std::path::{Path, PathBuf};

    // ---- BUG-585：tg 动作映射，cancel ≠ delete ----

    #[test]
    fn tg_cancel_and_delete_are_distinct_endpoints() {
        let base = "http://127.0.0.1:19787";
        let (m_c, u_c, b_c) = super::tg_control_req(base, "42", "cancel").unwrap();
        let (m_d, u_d, _) = super::tg_control_req(base, "42", "delete").unwrap();
        // 取消必须打批量取消内核（记录保留、可重试），删除才删记录。
        assert_eq!(m_c, "POST");
        assert_eq!(u_c, "http://127.0.0.1:19787/api/cache/tasks/cancel");
        // BUG-929：ids 必须进 body，URL 不得再带 query。
        assert!(!u_c.contains('?'), "写操作 URL 禁止 query");
        assert_eq!(
            b_c.as_ref().and_then(|v| v["ids"][0].as_str()),
            Some("42"),
            "取消的 ids 必须由 body 携带"
        );
        assert_eq!(m_d, "DELETE");
        assert_eq!(u_d, "http://127.0.0.1:19787/api/cache/tasks/42");
        assert_ne!((m_c, u_c.as_str()), (m_d, u_d.as_str()));
    }

    #[test]
    fn tg_unknown_and_pause_actions_are_rejected() {
        for a in ["pause", "resume", "nope"] {
            assert!(
                super::tg_control_req("http://x", "1", a).is_err(),
                "action {a} must not proxy"
            );
        }
    }

    // ---- BUG-238 M-P2：binary 插件解析链（三档来源，纯函数） ----

    fn touch(dir: &Path, name: &str) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, b"x").unwrap();
        p
    }

    #[test]
    fn binary_tool_manual_tier_wins_and_requires_existing_file() {
        let d = tmp_dir("bin-manual");
        let real = touch(&d, "ffmpeg.exe");
        // 手动档指向存在的文件 ⇒ 命中 manual。
        let got = super::resolve_binary_tool_from(
            "ffmpeg.exe",
            Some(real.to_str().unwrap()),
            None,
            None,
        );
        assert_eq!(got.unwrap().1, "manual");
        // 手动档指向**不存在**的文件 ⇒ 不得吞掉后续档位（顺延）。
        let got = super::resolve_binary_tool_from(
            "ffmpeg.exe",
            Some("Z:/no/such/ffmpeg.exe"),
            None,
            None,
        );
        assert!(got.is_none());
    }

    #[test]
    fn binary_tool_managed_before_path() {
        let d = tmp_dir("bin-managed");
        let p = touch(&d, "yt-dlp.exe");
        let path_dirs = format!("{};C:\\Windows", d.to_str().unwrap());
        // 托管档（应用内 bin）先于 PATH 命中。
        let got = super::resolve_binary_tool_from(
            "yt-dlp.exe",
            None,
            Some(&d),
            Some(&path_dirs),
        )
        .unwrap();
        assert_eq!(got.0, p);
        assert_eq!(got.1, "managed");
        // 无托管位时 PATH 命中。
        let got = super::resolve_binary_tool_from(
            "yt-dlp.exe",
            None,
            None,
            Some(&path_dirs),
        )
        .unwrap();
        assert_eq!(got.0, p);
        assert_eq!(got.1, "path");
    }

    #[test]
    fn binary_tool_all_tiers_miss_is_none() {
        let got =
            super::resolve_binary_tool_from("yt-dlp.exe", None, None, Some("C:\\definitely\\no"));
        assert!(got.is_none());
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("orig-daemon-routes-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// T08⑤ 回归夹具：同名文件得到 `name (1).ext`，再冲突则 `name (2).ext`。
    #[tokio::test]
    async fn next_free_path_appends_numeric_suffix() {
        let dir = tmp_dir("suffix");
        let orig = dir.join("a.mp4");
        std::fs::write(&orig, b"x").unwrap();

        let p1 = next_free_path(&orig).await;
        assert_eq!(p1, dir.join("a (1).mp4"));
        // 占用 (1) 后应跳到 (2)。
        std::fs::write(&p1, b"x").unwrap();
        let p2 = next_free_path(&orig).await;
        assert_eq!(p2, dir.join("a (2).mp4"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 无扩展名：后缀接在文件名后（`name (1)`），不带多余点。
    #[tokio::test]
    async fn next_free_path_handles_extensionless() {
        let dir = tmp_dir("noext");
        let orig = dir.join("plain");
        std::fs::write(&orig, b"x").unwrap();

        let p = next_free_path(&orig).await;
        assert_eq!(p, dir.join("plain (1)"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 多点文件名只按**最后一段**当扩展名（`a.b.tar.gz` → `a.b.tar (1).gz`）。
    #[tokio::test]
    async fn next_free_path_splits_on_last_extension() {
        let dir = tmp_dir("multi");
        let orig = dir.join("a.b.tar.gz");
        std::fs::write(&orig, b"x").unwrap();

        let p = next_free_path(&orig).await;
        assert_eq!(p, dir.join("a.b.tar (1).gz"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 候选落在原文件**同一父目录**（不得改变目录）。
    #[tokio::test]
    async fn next_free_path_stays_in_same_dir() {
        let dir = tmp_dir("samedir");
        let orig = dir.join("c.mkv");
        std::fs::write(&orig, b"x").unwrap();

        let p = next_free_path(&orig).await;
        assert_eq!(p.parent(), Some(Path::new(dir.to_str().unwrap())));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 加速源选择必须能原样进出库，不能因为重试变成「跟随全局」。
    #[test]
    fn accel_sources_json_roundtrip_keeps_selection() {
        let selected = vec!["https://ghfast.top".to_string()];
        let encoded = accel_sources_json(Some(&selected)).expect("must encode");
        assert_eq!(accel_sources_from_json(Some(&encoded)), Some(selected));
        assert_eq!(accel_sources_from_json(Some("not json")), None);
        assert_eq!(accel_sources_from_json(None), None);
    }

    /// 重试必须从原始 URL 派生 CDN，失败回 yt-dlp 直连而不是上次写回的 CDN 直链。
    #[test]
    fn retry_url_candidates_use_source_and_direct_fallback() {
        let mut rec = crate::task_store::EngineTaskRecord {
            id: "r1".into(),
            url: "https://ghfast.top/https://github.com/o/r/x.zip".into(),
            filename: "x.zip".into(),
            output: "C:/tmp/x.zip".into(),
            added_at: 1,
            updated_at: 2,
            max_concurrency: 4,
            category: None,
            status: crate::task_store::ST_ERROR.into(),
            downloaded: 0,
            total: 10,
            error: None,
            content_hash: None,
            source_url: Some("https://github.com/o/r/x.zip".into()),
            direct_url: Some("https://release-assets.githubusercontent.com/signed".into()),
            accel: Some(true),
            accel_sources: accel_sources_json(Some(&["https://ghfast.top".into()])),
        };
        let (source, fallback) = retry_url_candidates(&rec).expect("new row has source");
        assert_eq!(source, "https://github.com/o/r/x.zip");
        assert_eq!(fallback, "https://release-assets.githubusercontent.com/signed");

        // 老记录没有 source_url：保持原 URL，禁止凭空再造镜像套镜像。
        rec.source_url = None;
        assert!(retry_url_candidates(&rec).is_none());
    }
}











