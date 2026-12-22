//! Hub → OAuth 服务批量上传（BUG-1379 / BUG-1390 / BUG-1399 / BUG-1401）。
//!
//! BUG-1401（2026-12-23 用户裁定方向 A）：上传**直连媒体库原始字节**，
//! 按 `series_ids` / `episode_ids` 查 `media_series JOIN media_episode JOIN media_item`
//! 取 `media_item.file_path`，经 [`crate::cache::resolve_item_path`] 解析绝对路径，
//! 零复制、无导出中转依赖。导出退为独立「导出到本地」功能。
//!
//! ## 不变量
//!
//! - 每个库内视频行 → 一个会话计划；缺字节 → 进 `failures`，不静默吞、不中断整批。
//! - `filename` = `file_path` 末段；`title` = `media_item.title` 或回落「剧名 + 集号」；
//!   `content_type` 按扩展名（mp4 → `video/mp4`）。
//! - `sha256` 对视频原始字节流式算（`sha256_file`），complete 时传；去重由对端按
//!   sha256 + user 命中，hub 不造去重。
//! - `part_count = ceil(file_size / chunk_size)`；`chunk_size` 由 initiate 下发，
//!   **不在此硬编码 5MB**。
//! - 鉴权走 OAuth `Bearer` token（`ensure_valid_token` 续期，BUG-1399），不收账号密码。
//!
//! 判据：`scripts/verify_bug1401_upload_decoupling.py`。

use std::io;
use std::path::Path;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

// ── 上传计划（纯派生，不写 DB） ────────────────────────────────────────────

/// 一个视频文件 → 一个 studio 上传会话计划。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPlanItem {
    /// 剧集 id（溯源，不是 studio 字段）。
    pub series_id: i64,
    pub episode_id: i64,
    /// 视频文件绝对路径（wire 用 `/`）。
    pub local_path: String,
    /// studio `filename`：视频相对路径末段。
    pub filename: String,
    /// studio `title`：episode title，缺失时回落剧名 + 集号。
    pub title: String,
    /// studio `description`：episode description。
    pub description: Option<String>,
    /// studio `content_type`：按扩展名推导。
    pub content_type: String,
    /// 文件大小（字节），studio initiate `file_size`。
    pub file_size: u64,
    /// 整个源文件 SHA-256 hex（complete 传，studio 去重命中）。
    pub expected_sha256: String,
    /// 按 initiate 下发的 chunk_size 算出的分片数。
    pub part_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFailure {
    pub series_id: i64,
    pub episode_id: i64,
    pub local_path: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UploadPlan {
    pub items: Vec<UploadPlanItem>,
    pub failures: Vec<UploadFailure>,
}

/// 注入的「文件摘要」结果：`(file_size, sha256_hex)`。
/// 纯函数不碰 IO；G6 传 `sha256_file` 的包装，判据传假值。
pub type DigestOf = dyn Fn(&Path) -> Option<(u64, String)>;

/// 分片数 = ceil(file_size / chunk_size)。chunk_size 由 studio 下发，不硬编码。
pub fn part_count(file_size: u64, chunk_size: u64) -> u32 {
    if chunk_size == 0 {
        return 0
    }
    let n = file_size / chunk_size + u64::from(file_size % chunk_size != 0);
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// 按扩展名推导 studio `content_type`。未知扩展名回落 `application/octet-stream`。
pub fn content_type_for(path: &Path) -> String {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "m4v" => "video/x-m4v",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// 对视频原始字节流式算 SHA-256（G6 编排时注入 `build_upload_plan_from_library`）。
pub fn sha256_file(path: &Path) -> io::Result<(u64, String)> {
    use io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let hex = bytes_hex(&hasher.finalize());
    Ok((total, hex))
}

fn bytes_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn to_wire(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    s
}

// ── G6 daemon 端点：媒体库直取 → 真上传（BUG-1401） ────────────────────────

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioUploadReq {
    pub base_url: String,
    /// BUG-1401：按剧/分集从媒体库直取字节，不再传导出目录字段。
    #[serde(default)]
    pub series_ids: Vec<i64>,
    #[serde(default)]
    pub episode_ids: Vec<i64>,
    // BUG-1390：账号密码字段已移除。登录态来自设置 → OAuth 授权分区建立的 token
    // （crate::oauth_client::ensure_valid_token()），不再由请求体传入。
}

/// BUG-1401：媒体库直取的一行（剧/集/条目 + 库内相对路径）。
#[derive(Debug, Clone)]
pub struct LibraryVideoRow {
    pub series_id: i64,
    pub series_title: String,
    pub series_description: Option<String>,
    pub episode_id: i64,
    pub episode_no: i64,
    pub episode_title: Option<String>,
    pub file_path: String,
    pub item_description: Option<String>,
}

/// BUG-1401：按 series_ids / episode_ids 从媒体库查视频行（两者空 = 全库；都给同时过滤）。
/// 直读 `st.store.conn`（`pub(crate)`，与 `media.rs::export_bundle` 同法），只取
/// `media_item.file_path` 非空的行；标题/简介权威源为 `media_item`（BUG-848 后
/// `media_episode.title` 恒 NULL），路径由 `resolve_item_path` 解析，不复制字节。
async fn library_video_rows(
    st: &crate::state::AppState,
    series_ids: &[i64],
    episode_ids: &[i64],
) -> Result<Vec<LibraryVideoRow>, String> {
    let mut sql = String::from(
        "SELECT s.id, s.title, s.description, e.id, e.episode_no, i.title, i.file_path, i.description
           FROM media_series s
           JOIN media_episode e ON e.series_id = s.id
           JOIN media_item i ON i.id = e.item_id
          WHERE i.file_path IS NOT NULL AND i.file_path <> ''",
    );
    let mut vals: Vec<i64> = Vec::new();
    if !series_ids.is_empty() {
        let ph = series_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND s.id IN ({ph})"));
        vals.extend_from_slice(series_ids);
    }
    if !episode_ids.is_empty() {
        let ph = episode_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        sql.push_str(&format!(" AND e.id IN ({ph})"));
        vals.extend_from_slice(episode_ids);
    }
    sql.push_str(" ORDER BY s.id ASC, e.season ASC, e.episode_no ASC, e.id ASC");
    let stmt = st.store.conn.prepare(&sql).await.map_err(|e| format!("query prepare failed: {e}"))?;
    let mut rows = stmt.query(vals).await.map_err(|e| format!("query failed: {e}"))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().await.map_err(|e| format!("row read failed: {e}"))? {
        out.push(LibraryVideoRow {
            series_id: row.get::<i64>(0).map_err(|e| format!("row decode failed: {e}"))?,
            series_title: row.get::<String>(1).map_err(|e| format!("row decode failed: {e}"))?,
            series_description: row.get::<Option<String>>(2).map_err(|e| format!("row decode failed: {e}"))?,
            episode_id: row.get::<i64>(3).map_err(|e| format!("row decode failed: {e}"))?,
            episode_no: row.get::<i64>(4).map_err(|e| format!("row decode failed: {e}"))?,
            episode_title: row.get::<Option<String>>(5).map_err(|e| format!("row decode failed: {e}"))?,
            file_path: row.get::<String>(6).map_err(|e| format!("row decode failed: {e}"))?,
            item_description: row.get::<Option<String>>(7).map_err(|e| format!("row decode failed: {e}"))?,
        });
    }
    Ok(out)
}

/// BUG-1401：把媒体库行映射成上传计划（纯映射，摘要经 digest_of 注入）。
/// 视频绝对路径 = `resolve_item_path(lib_root, file_path)`；缺字节进 failures。
pub fn build_upload_plan_from_library(
    lib_root: &Path,
    rows: &[LibraryVideoRow],
    chunk_size: u64,
    digest_of: &DigestOf,
) -> UploadPlan {
    let mut plan = UploadPlan::default();
    if chunk_size == 0 {
        for r in rows {
            plan.failures.push(UploadFailure {
                series_id: r.series_id,
                episode_id: r.episode_id,
                local_path: to_wire(&crate::cache::resolve_item_path(lib_root, &r.file_path)),
                reason: "invalid chunk_size: 0".into(),
            });
        }
        return plan
    }
    for r in rows {
        let local = crate::cache::resolve_item_path(lib_root, &r.file_path);
        let wire_path = to_wire(&local);
        let Some((file_size, sha256)) = digest_of(&local) else {
            plan.failures.push(UploadFailure {
                series_id: r.series_id,
                episode_id: r.episode_id,
                local_path: wire_path,
                reason: "video file missing or unreadable".into(),
            });
            continue
        };
        let filename = Path::new(&r.file_path)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| r.file_path.clone());
        let title = r.episode_title.as_deref().map(str::trim)
            .filter(|t| !t.is_empty()).map(str::to_string)
            .unwrap_or_else(|| format!("{} {}", r.series_title, r.episode_no));
        plan.items.push(UploadPlanItem {
            series_id: r.series_id,
            episode_id: r.episode_id,
            local_path: wire_path,
            filename,
            title,
            description: r.item_description.clone().or_else(|| r.series_description.clone()),
            content_type: content_type_for(&local),
            file_size,
            expected_sha256: sha256,
            part_count: part_count(file_size, chunk_size),
        });
    }
    plan
}

/// `POST /api/media/studio/upload`：同步跑完整批并返回逐文件结果。
///
/// 凭据只在这次请求的内存里，不写配置、不进日志；`progress` 用 noop，
/// 文件终态结果整批回传，任务视图由前端依据 `UploadRunResult` 呈现。
pub async fn studio_upload(
    axum::extract::State(st): axum::extract::State<std::sync::Arc<crate::state::AppState>>,
    axum::Json(req): axum::Json<StudioUploadReq>,
) -> Result<axum::response::Response, crate::routes::ApiError> {
    use axum::response::IntoResponse;

    // BUG-1390：登录态来自 OAuth 授权分区建立的 token，不再由请求体收账号密码。
    // BUG-1399：先续期（临近过期自动轮换 refresh_token），避免 1 小时后 access_token 过期 401。
    let token = match crate::oauth_client::ensure_valid_token(false).await {
        Ok(t) => t.access_token,
        Err(e) => {
            return Err(crate::routes::ApiError::new(
                axum::http::StatusCode::UNAUTHORIZED,
                &format!("Content site not connected or authorization expired: {e}"),
            ))
        }
    };
    // BUG-1401：库内直取原始字节，零复制、无导出中转清单依赖。
    let lib_root = st.store.library_root().await;
    let rows = library_video_rows(&st, &req.series_ids, &req.episode_ids)
        .await
        .map_err(|e| crate::routes::ApiError::new(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            &format!("library query failed: {e}"),
        ))?;
    let plan = build_upload_plan_from_library(&lib_root, &rows, 1, &|p: &Path| sha256_file(p).ok());
    // BUG-1390：token 与站点地址必须同源 —— 以已授权会话的 base_url 为准，
    // 未授权时才回落请求体地址（此分支随后仍会因无 token 返回 401）。
    let base_url = crate::oauth_client::current_base_url().unwrap_or(req.base_url);
    let auth = StudioAuth {
        base_url,
        username: String::new(),
        password: String::new(),
    };
    let noop = |_: &UploadRunItem| {};
    let result = run_upload(&reqwest::Client::new(), &auth, &token, &plan, &noop).await;
    Ok(axum::Json(result).into_response())
}

// ── G6：登录 / 逐片 / complete 编排（BUG-1379） ────────────────────────────

/// 凭据按请求传入，不写 hub 主配置、不落代码。
#[derive(Debug, Clone)]
pub struct StudioAuth {
    pub base_url: String,
    pub username: String,
    pub password: String,
}

/// 单片完成事实：`etag` 必须收齐，complete 时要原样回传。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct UploadPartDone {
    pub part_number: u32,
    pub etag: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadRunItem {
    pub series_id: i64,
    pub episode_id: i64,
    pub filename: String,
    pub status: String,
    pub parts_done: u32,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UploadRunResult {
    pub items: Vec<UploadRunItem>,
    pub failures: Vec<UploadFailure>,
}

pub fn signin_body(username: &str, password: &str) -> String {
    json!({"username": username, "password": password}).to_string()
}

pub fn initiate_body(item: &UploadPlanItem) -> String {
    json!({
        "filename": item.filename,
        "file_size": item.file_size,
        "content_type": item.content_type,
        "title": item.title,
        "description": item.description,
        "category_id": 0,
        "channel_id": "",
        "thumbnail": "",
        "tags": [],
    })
    .to_string()
}

pub fn part_body(upload_id: &str, part_number: u32, data_b64: &str) -> String {
    json!({"upload_id": upload_id, "part_number": part_number, "data": data_b64}).to_string()
}

pub fn complete_body(upload_id: &str, parts: &[UploadPartDone], expected_sha256: &str) -> String {
    json!({"upload_id": upload_id, "parts": parts, "sha256": expected_sha256}).to_string()
}

fn val_str<'a>(v: &'a Value, snake: &str, camel: &str) -> Option<&'a str> {
    v.get(snake)
        .or_else(|| v.get(camel))
        .and_then(Value::as_str)
}

fn val_u64(v: &Value, snake: &str, camel: &str) -> Option<u64> {
    v.get(snake)
        .or_else(|| v.get(camel))
        .and_then(Value::as_u64)
}

pub fn parse_signin_token(body: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("invalid signin response: {e}"))?;
    val_str(&v, "access_token", "accessToken")
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "signin response has no access_token".to_string())
}

/// 返回 `(upload_id, chunk_size)`；chunk_size 只认 studio 下发值。
pub fn parse_initiate(body: &str) -> Result<(String, u64), String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("invalid initiate response: {e}"))?;
    let id = val_str(&v, "upload_id", "uploadId")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "initiate response has no upload_id".to_string())?;
    let chunk = val_u64(&v, "chunk_size", "chunkSize")
        .ok_or_else(|| "initiate response has no chunk_size".to_string())?;
    Ok((id.to_string(), chunk))
}

pub fn parse_part(body: &str) -> Result<UploadPartDone, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("invalid part response: {e}"))?;
    let etag = val_str(&v, "etag", "etag")
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "part response has no etag".to_string())?;
    let size = val_u64(&v, "size", "size").unwrap_or(0);
    Ok(UploadPartDone { part_number: 0, etag: etag.to_string(), size })
}

async fn post_json(
    client: &reqwest::Client,
    url: &str,
    auth_header: Option<&str>,
    body: String,
) -> Result<String, String> {
    let mut req = client
        .post(url)
        .header("content-type", "application/json")
        .body(body);
    if let Some(h) = auth_header {
        req = req.header("authorization", h);
    }
    let resp = req.send().await.map_err(|e| format!("studio request failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("studio response read failed: {e}"))?;
    if !status.is_success() {
        let brief: String = text.chars().take(240).collect();
        return Err(format!("studio HTTP {status}: {brief}"))
    }
    Ok(text)
}

/// BUG-1399：上传请求收到 401（access_token 在批次中途过期）时，强制续期一次并重试。
/// 仅在生产上传路径使用；`post_json` 本身保持纯粹，供 BUG-1379 兼容单测复用。
async fn post_upload_json(
    client: &reqwest::Client,
    url: &str,
    token: &mut String,
    body: String,
) -> Result<String, String> {
    let header = format!("Bearer {token}");
    match post_json(client, url, Some(&header), body.clone()).await {
        Err(e) if e.contains("401") => {
            let fresh = crate::oauth_client::ensure_valid_token(true)
                .await
                .map_err(|re| format!("{e}; token refresh failed: {re}"))?;
            *token = fresh.access_token;
            let retry = format!("Bearer {token}");
            post_json(client, url, Some(&retry), body).await
        }
        other => other,
    }
}

/// 把 G4 计划真跑成 studio 上传（BUG-1390：用 OAuth 授权分区建立的 token）。
/// 单文件失败进结果，不中断整批；`progress` 只在文件终态回调。
pub async fn run_upload(
    client: &reqwest::Client,
    auth: &StudioAuth,
    token: &str,
    plan: &UploadPlan,
    progress: &(dyn Fn(&UploadRunItem) + Send + Sync),
) -> UploadRunResult {
    use tokio::io::AsyncReadExt;

    let mut result = UploadRunResult { failures: plan.failures.clone(), ..Default::default() };
    let base = auth.base_url.trim().trim_end_matches('/').to_string();
    // 无 token 属前置失败：整批不发起，明确原因（生产路径 studio_upload 已先返回 401）。
    if token.trim().is_empty() {
        result.failures.push(UploadFailure {
            series_id: 0,
            episode_id: 0,
            local_path: base,
            reason: "Access token missing: connect a content site in Settings first".to_string(),
        });
        return result
    }
    // Bearer token 只在内存里，整批复用；来自 OAuth 授权，不在此处收账号密码。
    // BUG-1399：批次中途收到 401 时强制续期并更新此 token，后续分片用新 token。
    let mut auth_token = token.to_string();

    for item in &plan.items {
        let mut run_item = UploadRunItem {
            series_id: item.series_id,
            episode_id: item.episode_id,
            filename: item.filename.clone(),
            status: "failed".to_string(),
            parts_done: 0,
            error: None,
        };
        let init_url = format!("{base}/api/v1/uploads/multipart");
        let init_text = match post_upload_json(client, &init_url, &mut auth_token, initiate_body(item)).await {
            Ok(t) => t,
            Err(e) => {
                run_item.error = Some(e);
                result.items.push(run_item.clone());
                progress(&run_item);
                continue
            }
        };
        let (upload_id, chunk_size) = match parse_initiate(&init_text) {
            Ok(v) if v.1 > 0 => v,
            Ok(_) => {
                run_item.error = Some("studio chunk_size is 0".into());
                result.items.push(run_item.clone());
                progress(&run_item);
                continue
            }
            Err(e) => {
                run_item.error = Some(e);
                result.items.push(run_item.clone());
                progress(&run_item);
                continue
            }
        };
        let mut file = match tokio::fs::File::open(&item.local_path).await {
            Ok(f) => f,
            Err(e) => {
                run_item.error = Some(format!("open video failed: {e}"));
                result.items.push(run_item.clone());
                progress(&run_item);
                continue
            }
        };
        // 分片边界只认 initiate 下发的 chunk_size，hub 不硬编码 5MB。
        let mut buf = vec![0u8; chunk_size as usize];
        let mut parts: Vec<UploadPartDone> = Vec::new();
        loop {
            let n = match file.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => {
                    run_item.error = Some(format!("read video failed: {e}"));
                    break
                }
            };
            let part_number = parts.len() as u32 + 1;
            let data_b64 = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
            let url = format!("{base}/api/v1/uploads/{upload_id}/parts/{part_number}");
            let part_text = match post_upload_json(
                client,
                &url,
                &mut auth_token,
                part_body(&upload_id, part_number, &data_b64),
            )
            .await
            {
                Ok(t) => t,
                Err(e) => {
                    run_item.error = Some(e);
                    break
                }
            };
            match parse_part(&part_text) {
                Ok(mut done) => {
                    done.part_number = part_number;
                    parts.push(done);
                }
                Err(e) => {
                    run_item.error = Some(e);
                    break
                }
            }
        }
        run_item.parts_done = parts.len() as u32;
        if run_item.error.is_none() {
            let url = format!("{base}/api/v1/uploads/{upload_id}/complete");
            // sha256 必须是整个源文件的原始字节摘要（G4 已算好），不是文件名 hash。
            let body = complete_body(&upload_id, &parts, &item.expected_sha256);
            match post_upload_json(client, &url, &mut auth_token, body).await {
                Ok(_) => run_item.status = "done".to_string(),
                Err(e) => run_item.error = Some(e),
            }
        }
        result.items.push(run_item.clone());
        progress(&run_item);
    }
    result
}

/// 兼容 wrapper（BUG-1390 / deprecated）：账号密码直传已经废弃，仅保留给存量
/// BUG-1379 单测与编排判据使用，生产路径 `studio_upload()` 一律走
/// `run_upload_with_token()`（读 OAuth 授权 token）。一个版本后移除。
#[deprecated(note = "BUG-1390: use run_upload with OAuth-authorized token")]
pub async fn run_upload_legacy(
    client: &reqwest::Client,
    auth: &StudioAuth,
    plan: &UploadPlan,
    progress: &(dyn Fn(&UploadRunItem) + Send + Sync),
) -> UploadRunResult {
    let mut result = UploadRunResult { failures: plan.failures.clone(), ..Default::default() };
    let base = auth.base_url.trim().trim_end_matches('/').to_string();
    let signin_url = format!("{base}/api/v1/auth/signin");
    let signin_text = match post_json(client, &signin_url, None, signin_body(&auth.username, &auth.password)).await {
        Ok(t) => t,
        Err(e) => {
            result.failures.push(UploadFailure {
                series_id: 0, episode_id: 0, local_path: base,
                reason: format!("signin failed: {e}"),
            });
            return result
        }
    };
    let token = match parse_signin_token(&signin_text) {
        Ok(t) => t,
        Err(e) => {
            result.failures.push(UploadFailure {
                series_id: 0, episode_id: 0, local_path: base, reason: e,
            });
            return result
        }
    };
    run_upload(client, auth, &token, plan, progress).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library_rows() -> Vec<LibraryVideoRow> {
        vec![
            LibraryVideoRow {
                series_id: 967,
                series_title: "测试剧".into(),
                series_description: Some("剧简介".into()),
                episode_id: 1201,
                episode_no: 1,
                episode_title: Some("第一集".into()),
                file_path: "chat-x/1-vid.mp4".into(),
                item_description: Some("_desc".into()),
            },
            LibraryVideoRow {
                series_id: 967,
                series_title: "测试剧".into(),
                series_description: Some("剧简介".into()),
                episode_id: 1202,
                episode_no: 2,
                episode_title: None,
                file_path: "chat-x/2-vid.mkv".into(),
                item_description: None,
            },
        ]
    }

    #[test]
    fn build_upload_plan_from_library_maps_rows_and_zero_copy() {
        let lib_root = Path::new("D:/OrigHubLib");
        let digest = |p: &Path| -> Option<(u64, String)> {
            let s = to_wire(p);
            if s.ends_with("1-vid.mp4") {
                Some((1024, "aa".into()))
            } else if s.ends_with("2-vid.mkv") {
                Some((2048, "bb".into()))
            } else {
                None
            }
        };
        let plan = build_upload_plan_from_library(lib_root, &library_rows(), 512, &digest);
        assert_eq!(plan.items.len(), 2);
        assert_eq!(plan.items[0].local_path, "D:/OrigHubLib/chat-x/1-vid.mp4",
                   "路径须经 resolve_item_path 解析，零复制");
        assert_eq!(plan.items[0].filename, "1-vid.mp4");
        assert_eq!(plan.items[0].title, "第一集");
        assert_eq!(plan.items[0].description.as_deref(), Some("_desc"));
        assert_eq!(plan.items[0].content_type, "video/mp4");
        assert_eq!(plan.items[0].expected_sha256, "aa");
        assert_eq!(plan.items[0].part_count, 2, "1024/512=2");
        assert_eq!(plan.items[1].title, "测试剧 2", "无 item title 回落剧名+集号");
        assert_eq!(plan.items[1].description.as_deref(), Some("剧简介"), "缺 item 描述回落剧描述");
        assert_eq!(plan.items[1].content_type, "video/x-matroska");
        assert!(plan.failures.is_empty());
    }

    #[test]
    fn build_upload_plan_from_library_missing_bytes_go_to_failures() {
        let digest = |_p: &Path| -> Option<(u64, String)> { None };
        let plan = build_upload_plan_from_library(Path::new("D:/OrigHubLib"), &library_rows(), 512, &digest);
        assert!(plan.items.is_empty());
        assert_eq!(plan.failures.len(), 2, "缺字节逐条进失败列表，不静默吞");
        assert_eq!(plan.failures[0].series_id, 967);
        assert_eq!(plan.failures[0].episode_id, 1201);
        assert!(plan.failures[0].reason.contains("missing"));
    }

    #[test]
    fn build_upload_plan_from_library_absolute_path_stays_absolute() {
        let rows = vec![LibraryVideoRow {
            file_path: "D:/Legacy/absolute.mp4".into(),
            ..library_rows().remove(0)
        }];
        let digest = |p: &Path| -> Option<(u64, String)> { Some((10, "x".into())) };
        let plan = build_upload_plan_from_library(Path::new("D:/OrigHubLib"), &rows, 512, &digest);
        assert_eq!(plan.items[0].local_path, "D:/Legacy/absolute.mp4",
                   "绝对路径经 resolve_item_path 恒等");
    }

    #[test]
    fn chunk_size_drives_part_count_not_hardcoded() {
        assert_eq!(part_count(1024, 512), 2);
        assert_eq!(part_count(1025, 512), 3, "余数进一片");
        assert_eq!(part_count(100, 512), 1);
        assert_eq!(part_count(0, 512), 0);
        // 同一文件在不同 chunk_size 下分片数不同 → 没有硬编码 5MB。
        assert_ne!(part_count(10 * 1024 * 1024, 5 * 1024 * 1024),
                   part_count(10 * 1024 * 1024, 1024 * 1024));
    }

    #[test]
    fn request_bodies_and_parsers_follow_studio_contract() {
        let item = UploadPlanItem {
            series_id: 1,
            episode_id: 2,
            local_path: "D:/e/S1E1.mp4".into(),
            filename: "S1E1.mp4".into(),
            title: "第一集".into(),
            description: Some("desc".into()),
            content_type: "video/mp4".into(),
            file_size: 10,
            expected_sha256: "aa".into(),
            part_count: 2,
        };
        let signin = signin_body("u", "p");
        assert!(signin.contains("\"username\":\"u\"") && signin.contains("\"password\":\"p\""));
        let init = initiate_body(&item);
        assert!(init.contains("\"file_size\":10") && init.contains("\"title\":\"第一集\""));
        assert!(init.contains("\"category_id\":0") && init.contains("\"channel_id\":\"\""));
        let part = part_body("up1", 1, "YWJj");
        assert!(part.contains("\"part_number\":1") && part.contains("\"data\":\"YWJj\""));
        let parts = vec![UploadPartDone { part_number: 1, etag: "e1".into(), size: 4 }];
        let complete = complete_body("up1", &parts, "aa");
        assert!(complete.contains("\"etag\":\"e1\"") && complete.contains("\"sha256\":\"aa\""));

        assert_eq!(parse_signin_token("{\"access_token\":\"tok\"}").unwrap(), "tok");
        assert!(parse_signin_token("{}").is_err());
        let (id, chunk) = parse_initiate("{\"upload_id\":\"u1\",\"chunk_size\":7}").unwrap();
        assert_eq!(id, "u1");
        assert_eq!(chunk, 7);
        assert!(parse_initiate("{\"upload_id\":\"u1\"}").is_err());
        let done = parse_part("{\"etag\":\"e9\",\"size\":3}").unwrap();
        assert_eq!((done.etag.as_str(), done.size), ("e9", 3));
        assert!(parse_part("{\"size\":3}").is_err());
    }

    #[tokio::test]
    async fn run_upload_streams_by_server_chunk_and_collects_etags() {
        use std::sync::{Arc, Mutex};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let recorded: Arc<Mutex<Vec<(String, String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = recorded.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let header_end = loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 { return }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break i + 4
                    }
                };
                let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
                let len = head
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") { v.trim().parse::<usize>().ok() } else { None }
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + len {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 { break }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body = String::from_utf8_lossy(&buf[header_end..header_end + len]).into_owned();
                let line = head.lines().next().unwrap_or("");
                let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
                let auth = head
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        k.eq_ignore_ascii_case("authorization").then(|| v.trim().to_string())
                    })
                    .unwrap_or_default();
                seen.lock().unwrap().push((path.clone(), auth, body));
                let resp = if path == "/api/v1/auth/signin" {
                    r#"{"access_token":"tok"}"#
                } else if path == "/api/v1/uploads/multipart" {
                    // chunk_size=4：6 字节源片必须切成 2 片（非硬编码 5MB）。
                    r#"{"upload_id":"u1","total_parts":2,"chunk_size":4}"#
                } else if path.contains("/parts/1") {
                    r#"{"etag":"e1","size":4}"#
                } else if path.contains("/parts/2") {
                    r#"{"etag":"e2","size":2}"#
                } else {
                    r#"{"media":{"id":9}}"#
                };
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp.len(), resp
                );
                let _ = sock.write_all(reply.as_bytes()).await;
            }
        });

        let video = std::env::temp_dir().join(format!("orig-studio-upload-{}.bin", std::process::id()));
        std::fs::write(&video, b"abcdef").unwrap();
        let plan = UploadPlan {
            items: vec![UploadPlanItem {
                series_id: 1,
                episode_id: 2,
                local_path: video.to_string_lossy().into_owned(),
                filename: "S1E1.mp4".into(),
                title: "第一集".into(),
                description: None,
                content_type: "video/mp4".into(),
                file_size: 6,
                expected_sha256: "deadbeef".into(),
                part_count: 0,
            }],
            failures: Vec::new(),
        };
        let auth = StudioAuth {
            base_url: format!("http://127.0.0.1:{port}"),
            username: "u".into(),
            password: "p".into(),
        };
        let progressed = Arc::new(Mutex::new(Vec::new()));
        let sink = progressed.clone();
        let result = run_upload_legacy(&reqwest::Client::new(), &auth, &plan, &move |it: &UploadRunItem| {
            sink.lock().unwrap().push(it.clone());
        })
        .await;
        let _ = std::fs::remove_file(&video);

        assert_eq!(result.items.len(), 1);
        assert_eq!(result.items[0].status, "done", "error={:?}", result.items[0].error);
        assert_eq!(result.items[0].parts_done, 2, "chunk_size=4 ⇒ 6 字节切 2 片");
        assert_eq!(progressed.lock().unwrap().len(), 1);

        let seen = recorded.lock().unwrap();
        assert_eq!(seen.len(), 5, "signin + initiate + 2 parts + complete");
        assert!(seen[0].2.contains("\"username\":\"u\""));
        assert!(seen[1..].iter().all(|(_, a, _)| a == "Bearer tok"));
        let part1: Value = serde_json::from_str(&seen[2].2).unwrap();
        let part2: Value = serde_json::from_str(&seen[3].2).unwrap();
        assert_eq!(part1["data"], "YWJjZA=="); // base64("abcd")
        assert_eq!(part2["data"], "ZWY="); // base64("ef")
        let complete = &seen[4].2;
        assert!(complete.contains("\"etag\":\"e1\"") && complete.contains("\"etag\":\"e2\""));
        assert!(complete.contains("\"sha256\":\"deadbeef\""));
    }
}
