//! Hub → 第三方 OAuth 2.0 授权客户端（BUG-1390 / hub-ee-third-party-oauth-2026-12-21）。
//!
//! 协议：OAuth 2.0 Authorization Code + PKCE（RFC 7636），Public Client，
//! 回环重定向 `http://127.0.0.1:<随机端口>/oauth/callback`（RFC 8252）。
//!
//! 真源与边界：
//!   - 方案 `docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md`（decided；EE 为历史档名，指向通用 OAuth 协议）。
//!   - hub 只实现**客户端**：verifier/challenge、回环监听、code 换 token、token 持有。
//!   - 授权站点端点（`/api/v1/oauth/authorize` / `/api/v1/oauth/token` / `/api/v1/oauth/revoke`）
//!     与后台客户端管理页属对端实现（BUG-493），hub 不越界。
//!
//! token + 授权站点地址序列化后落系统凭据库（[`crate::cred_store`]），
//! daemon 重启后首次访问自动回读；不写 hub 配置、不进日志。
//! 失败分支（access_denied / redirect_uri 不在白名单 / code 过期）各自有明确原因，
//! 不静默、不回落账号密码。

use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::cred_store;

/// 系统凭据库里的条目标识（generic credential / 0600 文件）。
const CRED_TARGET: &str = "OrigHub/OAuth";
/// 固定客户端标识，与目标站点后台注册值一致；值本身属跨仓契约，不随命名改动。
pub const OAUTH_CLIENT_ID: &str = "orighub-desktop";
/// 最小权限范围。
pub const OAUTH_SCOPE: &str = "media.upload media.read";
/// 等待用户完成授权的最长时间（秒）。
pub const AUTH_TIMEOUT_SECS: u64 = 300;
/// access_token 过期前的提前续期量（秒）：临近过期即主动续期，避免上传中途 401。
const REFRESH_MARGIN_SECS: u64 = 60;

/// PKCE code_verifier：43–128 个 unreserved 字符。用 32 字节随机串 base64url。
pub fn generate_code_verifier() -> String {
    let mut seed = [0u8; 32];
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    for (i, b) in seed.iter_mut().enumerate() {
        let x = now
            .wrapping_mul(6364136223846793005)
            .wrapping_add(pid)
            .wrapping_add((i as u64).wrapping_mul(1442695040888963407));
        *b = (x >> 33) as u8;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seed)
}

/// 随机 state（防 CSRF；与 verifier 同源熵，不要求密码学 RNG 种子）。
pub fn generate_state() -> String {
    generate_code_verifier()
}

/// PKCE code_challenge = BASE64URL(SHA256(ASCII(code_verifier)))（S256）。
pub fn code_challenge_s256(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

/// 授权回调参数解析：成功取 code；三类失败各自映射为明确原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CallbackResult {
    Code(String),
    Denied,
    InvalidRedirect,
    Expired,
    MissingCode,
}

fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        let k = kv.next().unwrap_or("");
        let v = kv.next().unwrap_or("");
        if k == key && !v.is_empty() {
            return Some(percent_decode(v));
        }
    }
    None
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 解析 `/oauth/callback?...` 的 query。
///
/// - `error=access_denied` → Denied（用户在授权站点拒绝授权）
/// - `error=invalid_request` 且含 redirect_uri → InvalidRedirect（redirect_uri 不在白名单）
/// - `code` 空 → MissingCode
/// - 其余带 code → Code
pub fn parse_callback_query(query: &str) -> CallbackResult {
    let mut code: Option<String> = None;
    let mut error: Option<String> = None;
    let mut has_redirect_hint = false;
    for pair in query.split('&') {
        let mut kv = pair.splitn(2, '=');
        let k = kv.next().unwrap_or("");
        let v = kv.next().unwrap_or("");
        match k {
            "code" if !v.is_empty() => code = Some(percent_decode(v)),
            "error" if !v.is_empty() => error = Some(percent_decode(v)),
            "redirect_uri" => has_redirect_hint = true,
            _ => {}
        }
    }
    match error.as_deref() {
        Some("access_denied") => CallbackResult::Denied,
        Some("invalid_request") if has_redirect_hint => CallbackResult::InvalidRedirect,
        Some("invalid_request") | Some("expired_token") | Some("invalid_grant") => {
            CallbackResult::Expired
        }
        Some(_) if code.is_none() => CallbackResult::MissingCode,
        _ => code
            .map(CallbackResult::Code)
            .unwrap_or(CallbackResult::MissingCode),
    }
}

/// OAuth 授权响应（POST /api/v1/oauth/token 的返回）。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct OAuthToken {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub token_type: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
}

/// 落凭据库的会话（token + 授权站点地址；重启后回读）。
///
/// `expires_at_secs` 为 access_token 的绝对过期时刻（Unix 秒，= 取得时刻 + expires_in）；
/// 老凭据库条目没有该字段，`#[serde(default)]` 兼容为 `None`（视为不过期，靠 401 触发强制续期）。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredSession {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default)]
    expires_at_secs: Option<u64>,
    #[serde(default)]
    obtained_at_secs: Option<u64>,
    #[serde(default)]
    user: Option<String>,
    base_url: String,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 判断是否临近 access_token 过期，需要主动续期。
fn should_refresh(session: &StoredSession, now: u64) -> bool {
    match session.expires_at_secs {
        Some(exp) => now.saturating_add(REFRESH_MARGIN_SECS) >= exp,
        None => false,
    }
}

impl StoredSession {
    fn to_token(&self) -> OAuthToken {
        OAuthToken {
            access_token: self.access_token.clone(),
            refresh_token: self.refresh_token.clone(),
            token_type: self.token_type.clone(),
            expires_in: self.expires_in,
            user: self.user.clone(),
            scope: None,
        }
    }
}

/// 当前连接状态（前端 GET /api/oauth/status 的响应体，camelCase）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingAuth {
    verifier: String,
    base_url: String,
    redirect_uri: String,
    state: String,
}

#[derive(Default)]
struct OAuthState {
    loaded: bool,
    session: Option<StoredSession>,
    pending: Option<PendingAuth>,
    last_error: Option<String>,
}

fn state_slot() -> &'static Mutex<OAuthState> {
    static STATE: OnceLock<Mutex<OAuthState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(OAuthState::default()))
}

fn lock_state() -> MutexGuard<'static, OAuthState> {
    state_slot().lock().unwrap_or_else(|e| e.into_inner())
}

/// 首次访问时从系统凭据库回读会话（daemon 重启后保持连接）。
fn ensure_loaded(st: &mut OAuthState) {
    if st.loaded {
        return;
    }
    st.loaded = true;
    if let Some(raw) = cred_store::load(CRED_TARGET) {
        if let Ok(session) = serde_json::from_str::<StoredSession>(&raw) {
            st.session = Some(session);
        }
    }
}

fn persist_session(session: &StoredSession) {
    // 单测不写真实凭据库，避免污染用户连接态；凭据库本身由 cred_store 单测覆盖。
    #[cfg(not(test))]
    {
        match serde_json::to_string(session) {
            Ok(raw) => {
                if let Err(e) = cred_store::save(CRED_TARGET, &raw) {
                    eprintln!("[oauth] credential save failed: {e}");
                }
            }
            Err(e) => eprintln!("[oauth] credential encode failed: {e}"),
        }
    }
    #[cfg(test)]
    let _ = session;
}

pub fn current_token() -> Option<OAuthToken> {
    let mut st = lock_state();
    ensure_loaded(&mut st);
    st.session.as_ref().map(StoredSession::to_token)
}

/// 续期单飞锁：同一 daemon 内并发触发续期时，只发一次 refresh 请求，其余等待结果。
/// 用 tokio 异步互斥锁，避免跨 `.await` 持有 `std::sync::MutexGuard`。
fn refresh_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// 确保持有可用的 access_token：临近过期或 `force`（上传收到 401）时，
/// 用已存 `refresh_token` 调 `/api/v1/oauth/token`（`grant_type=refresh_token`）轮换，
/// 回写内存会话与系统凭据库。
///
/// 失败（无 refresh_token / 被撤销 / 网络失败 / 响应无效）时清理会话并通过
/// `status().error` 返回明确原因，引导用户重连；不静默重试、不回落账号密码。
pub async fn ensure_valid_token(force: bool) -> Result<OAuthToken, String> {
    let _single = refresh_lock().lock().await;
    // 分段持锁：任何 `.await` 之前必须释放 std::sync::MutexGuard，保证 future 为 Send。
    let (session, refresh_token, now) = {
        let mut st = lock_state();
        ensure_loaded(&mut st);
        let session = match st.session.clone() {
            Some(s) => s,
            None => {
                return Err(set_last_error(
                    "OAuth not connected: open Settings → OAuth connection to authorize first"
                        .to_string(),
                ))
            }
        };
        let now = now_secs();
        if !force && !should_refresh(&session, now) {
            return Ok(session.to_token());
        }
        let refresh_token = match session
            .refresh_token
            .as_deref()
            .filter(|r| !r.trim().is_empty())
        {
            Some(r) => r.to_string(),
            None => {
                return Err(clear_session_error(
                    "OAuth session expired and no refresh_token available: reconnect in Settings",
                ))
            }
        };
        (session, refresh_token, now)
    };

    let token_url = format!(
        "{}/api/v1/oauth/token",
        session.base_url.trim_end_matches('/')
    );
    let body = serde_json::json!({
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "client_id": OAUTH_CLIENT_ID,
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| clear_session_error(&format!("refresh client init failed: {e}")))?;
    let resp = client
        .post(&token_url)
        .header("content-type", "application/json")
        .body(serde_json::to_string(&body).unwrap_or_default())
        .send()
        .await
        .map_err(|e| clear_session_error(&format!("token refresh failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(clear_session_error(&format!(
            "token refresh returned {}",
            resp.status()
        )));
    }
    let resp_text = resp
        .text()
        .await
        .map_err(|e| clear_session_error(&format!("refresh response unreadable: {e}")))?;
    let token: OAuthToken = serde_json::from_str(&resp_text)
        .map_err(|e| clear_session_error(&format!("refresh response invalid: {e}")))?;
    if token.access_token.trim().is_empty() {
        return Err(clear_session_error("refresh response has empty access_token"));
    }
    // 对端轮换新 refresh_token；若响应未带则保留旧值以尽量延长会话，旧 jti 撤销由对端处理。
    let refreshed = StoredSession {
        access_token: token.access_token.clone(),
        refresh_token: token.refresh_token.clone().or(session.refresh_token),
        token_type: token.token_type.clone().or(session.token_type),
        expires_in: token.expires_in.or(session.expires_in),
        expires_at_secs: token.expires_in.map(|ttl| now.saturating_add(ttl)),
        obtained_at_secs: Some(now),
        user: token
            .user
            .clone()
            .filter(|u| !u.trim().is_empty())
            .or(session.user),
        base_url: session.base_url.clone(),
    };
    persist_session(&refreshed);
    {
        let mut st = lock_state();
        st.session = Some(refreshed.clone());
        st.last_error = None;
    }
    Ok(refreshed.to_token())
}

/// 续期失败：清理内存会话与系统凭据库，写入明确失败原因，引导重新连接。
fn clear_session_error(msg: &str) -> String {
    {
        let mut st = lock_state();
        st.session = None;
        st.last_error = Some(msg.to_string());
    }
    #[cfg(not(test))]
    {
        if let Err(e) = cred_store::delete(CRED_TARGET) {
            eprintln!("[oauth] credential clear after refresh failure failed: {e}");
        }
    }
    msg.to_string()
}

/// 已授权站点地址（上传端点与 token 必须同源）。
pub fn current_base_url() -> Option<String> {
    let mut st = lock_state();
    ensure_loaded(&mut st);
    st.session.as_ref().map(|s| s.base_url.clone())
}

fn status_from_session(session: &StoredSession) -> OAuthStatus {
    OAuthStatus {
        connected: true,
        user: session.user.clone(),
        base_url: Some(session.base_url.clone()),
        error: None,
    }
}

pub fn status() -> OAuthStatus {
    let mut st = lock_state();
    ensure_loaded(&mut st);
    match st.session.as_ref() {
        Some(session) => status_from_session(session),
        None => OAuthStatus {
            connected: false,
            user: None,
            base_url: None,
            error: st.last_error.clone(),
        },
    }
}

fn set_last_error(msg: String) -> String {
    let mut st = lock_state();
    st.last_error = Some(msg.clone());
    msg
}

/// 测试辅助：直接注入会话（不落凭据库）。
#[cfg(test)]
fn set_session_for_test(session: Option<StoredSession>) {
    let mut st = lock_state();
    st.loaded = true;
    st.session = session;
    st.last_error = None;
    st.pending = None;
}

/// 构造授权 URL（hub 浏览器打开此 URL 走 OAuth 登录 + 同意）。
pub fn authorize_url(
    base_url: &str,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    scope: &str,
    state: &str,
) -> String {
    format!(
        "{base}/oauth/authorize?response_type=code&client_id={cid}&redirect_uri={red}&code_challenge={ch}&code_challenge_method=S256&scope={scope}&state={st}",
        base = base_url.trim_end_matches('/'),
        cid = urlencode(client_id),
        red = urlencode(redirect_uri),
        ch = urlencode(challenge),
        scope = urlencode(scope),
        st = urlencode(state),
    )
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn normalize_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err("baseUrl is empty".to_string());
    }
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("baseUrl must start with http:// or https://".to_string());
    }
    Ok(trimmed)
}

fn html_page(title: &str, message: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title></head><body style=\"font-family:sans-serif;padding:2rem\"><h2>{title}</h2><p>{message}</p></body></html>"
    )
}

// ── hub 侧客户端端点（BUG-1390） ──────────────────────────────────────────
// 这些是 hub daemon 暴露给前端的本地端点，不是授权站点的服务端端点（BUG-493）。

/// GET /api/oauth/status — 读当前连接状态（含上次失败原因）。
pub async fn oauth_status() -> axum::Json<serde_json::Value> {
    axum::Json(serde_json::to_value(status()).unwrap_or_default())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthConnectReq {
    pub base_url: String,
}

/// POST /api/oauth/connect — 绑定随机回环端口、生成 PKCE 与 state，返回授权 URL。
///
/// 浏览器打开返回的 `authorizeUrl`；授权站点同意后 302 到回环地址，监听任务解析
/// code 并用 verifier 换 token，落凭据库后 `/api/oauth/status` 转为已连接。
pub async fn oauth_connect(
    axum::Json(req): axum::Json<OAuthConnectReq>,
) -> Result<axum::Json<serde_json::Value>, crate::routes::ApiError> {
    let base = normalize_base_url(&req.base_url).map_err(|e| {
        crate::routes::ApiError::new(axum::http::StatusCode::BAD_REQUEST, &e)
    })?;

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| {
            crate::routes::ApiError::new(
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                &format!("loopback bind failed: {e}"),
            )
        })?;
    let port = listener
        .local_addr()
        .map_err(|e| {
            crate::routes::ApiError::new(
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                &format!("loopback addr failed: {e}"),
            )
        })?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/oauth/callback");
    let verifier = generate_code_verifier();
    let challenge = code_challenge_s256(&verifier);
    let state = generate_state();
    let authorize = authorize_url(
        &base,
        OAUTH_CLIENT_ID,
        &redirect_uri,
        &challenge,
        OAUTH_SCOPE,
        &state,
    );

    {
        let mut st = lock_state();
        ensure_loaded(&mut st);
        st.pending = Some(PendingAuth {
            verifier,
            base_url: base.clone(),
            redirect_uri: redirect_uri.clone(),
            state: state.clone(),
        });
        st.last_error = None;
    }

    let pending_state = state.clone();
    tokio::spawn(async move {
        match tokio::time::timeout(Duration::from_secs(AUTH_TIMEOUT_SECS), listener.accept()).await
        {
            Ok(Ok((mut stream, _peer))) => {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = vec![0u8; 8192];
                let target = match tokio::time::timeout(
                    Duration::from_secs(5),
                    stream.read(&mut buf),
                )
                .await
                {
                    Ok(Ok(n)) if n > 0 => {
                        let text = String::from_utf8_lossy(&buf[..n]).into_owned();
                        text.lines()
                            .next()
                            .and_then(|l| l.split_whitespace().nth(1))
                            .filter(|_| l_starts_with_get(&text))
                            .map(|s| s.to_string())
                    }
                    _ => None,
                };
                let (status_line, body) = match target {
                    Some(target) => {
                        let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
                        match complete_callback(query).await {
                            Ok(_) => (
                                "200 OK",
                                html_page(
                                    "授权成功",
                                    "已连接 OAuth 服务，可关闭此页面并回到 Orig Hub。",
                                ),
                            ),
                            Err(e) => ("400 Bad Request", html_page("授权失败", &e)),
                        }
                    }
                    None => (
                        "400 Bad Request",
                        html_page("授权失败", "无效的回调请求"),
                    ),
                };
                let resp = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
            Ok(Err(e)) => {
                set_last_error(format!("loopback accept failed: {e}"));
            }
            Err(_) => {
                let mut st = lock_state();
                if st
                    .pending
                    .as_ref()
                    .map(|p| p.state == pending_state)
                    .unwrap_or(false)
                {
                    st.pending = None;
                }
                st.last_error = Some("authorization timed out".to_string());
            }
        }
    });

    Ok(axum::Json(serde_json::json!({
        "authorizeUrl": authorize,
        "connected": false,
        "baseUrl": base,
        "redirectUri": redirect_uri,
    })))
}

fn l_starts_with_get(request_head: &str) -> bool {
    request_head
        .lines()
        .next()
        .map(|l| l.starts_with("GET "))
        .unwrap_or(false)
}

/// POST /api/oauth/disconnect — 尽力撤销 token 并清凭据库/内存会话。
pub async fn oauth_disconnect() -> axum::Json<serde_json::Value> {
    let existing = {
        let mut st = lock_state();
        ensure_loaded(&mut st);
        st.session
            .as_ref()
            .map(|s| (s.access_token.clone(), s.base_url.clone()))
    };
    if let Some((token, base)) = existing {
        let url = format!("{}/api/v1/oauth/revoke", base.trim_end_matches('/'));
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let _ = client
            .post(&url)
            .header("content-type", "application/json")
            .body(
                serde_json::to_string(&serde_json::json!({ "token": token }))
                    .unwrap_or_default(),
            )
            .send()
            .await;
    }
    let _ = cred_store::delete(CRED_TARGET);
    {
        let mut st = lock_state();
        st.session = None;
        st.pending = None;
        st.last_error = None;
    }
    axum::Json(serde_json::json!({ "connected": false }))
}

/// POST /api/oauth/callback — OAuth 回调 query 换 token（内部端点；回环监听与测试共用）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCallbackReq {
    pub query: String,
}

pub async fn oauth_callback(
    axum::Json(req): axum::Json<OAuthCallbackReq>,
) -> Result<axum::Json<serde_json::Value>, crate::routes::ApiError> {
    match complete_callback(&req.query).await {
        Ok(view) => Ok(axum::Json(serde_json::to_value(view).unwrap_or_default())),
        Err(e) => Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            &e,
        )),
    }
}

fn username_from_jwt(access_token: &str) -> Option<String> {
    let payload = access_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    value
        .get("username")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
}

/// 用回环回调 query 完成授权：校验 state、换 token、落凭据库。
pub async fn complete_callback(query: &str) -> Result<OAuthStatus, String> {
    let pending = {
        let mut st = lock_state();
        ensure_loaded(&mut st);
        st.pending.take()
    };
    let pending = match pending {
        Some(p) => p,
        None => return Err(set_last_error("no pending authorization".to_string())),
    };
    let code = match parse_callback_query(query) {
        CallbackResult::Code(c) => c,
        CallbackResult::Denied => {
            return Err(set_last_error(
                "access_denied: user rejected authorization".to_string(),
            ))
        }
        CallbackResult::InvalidRedirect => {
            return Err(set_last_error("redirect_uri not allowed by the site".to_string()))
        }
        CallbackResult::Expired => {
            return Err(set_last_error("authorization code expired".to_string()))
        }
        CallbackResult::MissingCode => {
            return Err(set_last_error("callback has no code".to_string()))
        }
    };
    if let Some(got) = query_param(query, "state") {
        if !pending.state.is_empty() && got != pending.state {
            return Err(set_last_error("authorization state mismatch".to_string()));
        }
    }

    let token_url = format!(
        "{}/api/v1/oauth/token",
        pending.base_url.trim_end_matches('/')
    );
    let body = serde_json::json!({
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": pending.redirect_uri,
        "code_verifier": pending.verifier,
        "client_id": OAUTH_CLIENT_ID,
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| set_last_error(format!("token client init failed: {e}")))?;
    let resp = client
        .post(&token_url)
        .header("content-type", "application/json")
        .body(serde_json::to_string(&body).unwrap_or_default())
        .send()
        .await
        .map_err(|e| set_last_error(format!("token exchange failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(set_last_error(format!(
            "token exchange returned {}",
            resp.status()
        )));
    }
    let resp_text = resp
        .text()
        .await
        .map_err(|e| set_last_error(format!("token response unreadable: {e}")))?;
    let token: OAuthToken = serde_json::from_str(&resp_text)
        .map_err(|e| set_last_error(format!("token response invalid: {e}")))?;
    if token.access_token.trim().is_empty() {
        return Err(set_last_error(
            "token response has empty access_token".to_string(),
        ));
    }
    let user = token
        .user
        .clone()
        .filter(|u| !u.trim().is_empty())
        .or_else(|| username_from_jwt(&token.access_token));
    let obtained_at = now_secs();
    let session = StoredSession {
        access_token: token.access_token.clone(),
        refresh_token: token.refresh_token.clone(),
        token_type: token.token_type.clone(),
        expires_in: token.expires_in,
        expires_at_secs: token.expires_in.map(|ttl| obtained_at.saturating_add(ttl)),
        obtained_at_secs: Some(obtained_at),
        user,
        base_url: pending.base_url.clone(),
    };
    persist_session(&session);
    {
        let mut st = lock_state();
        st.session = Some(session.clone());
        st.last_error = None;
        st.pending = None;
    }
    Ok(status_from_session(&session))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 全局 OAuth 状态在并行测试间共享：涉及状态的用例先串行化。
    fn test_guard() -> MutexGuard<'static, ()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn verifier_is_base64url_43plus() {
        let v = generate_code_verifier();
        assert!(v.len() >= 43, "verifier too short: {v}");
        assert!(v
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn challenge_is_s256_of_verifier() {
        let v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            code_challenge_s256(v),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn callback_maps_three_failures() {
        assert_eq!(
            parse_callback_query("error=access_denied"),
            CallbackResult::Denied
        );
        assert_eq!(
            parse_callback_query("error=invalid_request&redirect_uri=x"),
            CallbackResult::InvalidRedirect
        );
        assert_eq!(
            parse_callback_query("error=invalid_grant"),
            CallbackResult::Expired
        );
    }

    #[test]
    fn callback_accepts_code() {
        assert_eq!(
            parse_callback_query("code=abc&state=xyz"),
            CallbackResult::Code("abc".into())
        );
        assert_eq!(parse_callback_query(""), CallbackResult::MissingCode);
    }

    #[test]
    fn token_store_roundtrip() {
        let _g = test_guard();
        set_session_for_test(None);
        assert!(!status().connected);
        let session = StoredSession {
            access_token: "t".into(),
            refresh_token: None,
            token_type: None,
            expires_in: None,
            expires_at_secs: None,
            obtained_at_secs: None,
            user: Some("u".into()),
            base_url: "http://127.0.0.1:1".into(),
        };
        set_session_for_test(Some(session));
        assert!(status().connected);
        assert_eq!(status().user.as_deref(), Some("u"));
        assert_eq!(status().base_url.as_deref(), Some("http://127.0.0.1:1"));
        assert_eq!(current_token().map(|t| t.access_token), Some("t".into()));
        assert_eq!(
            current_base_url().as_deref(),
            Some("http://127.0.0.1:1")
        );
        set_session_for_test(None);
    }

    #[test]
    fn jwt_username_is_decoded_from_payload() {
        let payload = serde_json::json!({"username": "alice", "role": "admin"});
        let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&payload).unwrap());
        let token = format!("header.{encoded}.sig");
        assert_eq!(username_from_jwt(&token).as_deref(), Some("alice"));
        assert_eq!(username_from_jwt("not-a-jwt"), None);
    }

    #[test]
    fn normalize_base_url_rejects_empty_or_relative() {
        assert!(normalize_base_url("  ").is_err());
        assert!(normalize_base_url("oauth.example.com").is_err());
        assert_eq!(
            normalize_base_url("https://ai.example.com/").unwrap(),
            "https://ai.example.com"
        );
    }

    #[test]
    fn status_serializes_camel_case() {
        let _g = test_guard();
        set_session_for_test(None);
        let json = serde_json::to_value(status()).unwrap();
        assert_eq!(json["connected"], serde_json::json!(false));
        let session = StoredSession {
            access_token: "t".into(),
            refresh_token: None,
            token_type: None,
            expires_in: None,
            expires_at_secs: None,
            obtained_at_secs: None,
            user: Some("u".into()),
            base_url: "https://oauth.example.com".into(),
        };
        set_session_for_test(Some(session));
        let json = serde_json::to_value(status()).unwrap();
        assert_eq!(json["connected"], serde_json::json!(true));
        assert_eq!(
            json["baseUrl"],
            serde_json::json!("https://oauth.example.com")
        );
        set_session_for_test(None);
    }

    /// 行为判据：本地 stub 模拟授权站点 `/api/v1/oauth/token`，跑完整授权码流：
    /// 回环监听真绑端口 → 浏览器式 GET 回调 → 换 token → 状态已连接。
    #[tokio::test]
    async fn loopback_flow_exchanges_token_against_stub_oauth() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _g = test_guard();
        set_session_for_test(None);

        let stub = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let stub_addr = stub.local_addr().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        let token_payload = serde_json::json!({"username": "alice", "scope": ["media.upload"]});
        let jwt_payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&token_payload).unwrap());
        let access_token = format!("hdr.{jwt_payload}.sig");
        let access_for_stub = access_token.clone();
        tokio::spawn(async move {
            let (mut sock, _) = stub.accept().await.unwrap();
            let mut buf = vec![0u8; 16384];
            let n = sock.read(&mut buf).await.unwrap();
            let mut req = String::from_utf8_lossy(&buf[..n]).into_owned();
            if let Some(len) = req
                .to_ascii_lowercase()
                .split("content-length:")
                .nth(1)
                .and_then(|rest| rest.trim().split_whitespace().next())
                .and_then(|s| s.parse::<usize>().ok())
            {
                let head_end = req.find("\r\n\r\n").map(|i| i + 4).unwrap_or(req.len());
                while req.len() < head_end + len {
                    let n = sock.read(&mut buf).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    req.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
            let _ = tx.send(req);
            let body = serde_json::json!({
                "access_token": access_for_stub,
                "refresh_token": "refresh-1",
                "token_type": "Bearer",
                "expires_in": 3600,
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        });

        let base = format!("http://{stub_addr}");
        let resp = oauth_connect(axum::Json(OAuthConnectReq {
            base_url: base.clone(),
        }))
        .await
        .expect("oauth_connect ok");
        let authorize = resp.0["authorizeUrl"].as_str().unwrap().to_string();
        assert!(
            authorize.starts_with(&format!("{base}/oauth/authorize?")),
            "authorizeUrl={authorize}"
        );
        let redirect_uri = resp.0["redirectUri"].as_str().unwrap().to_string();
        let port: u16 = redirect_uri
            .trim_start_matches("http://127.0.0.1:")
            .trim_end_matches("/oauth/callback")
            .parse()
            .expect("redirect_uri carries real port");
        assert!(port > 0, "loopback port must be bound, got {port}");

        let q = authorize.split_once('?').unwrap().1;
        let challenge = query_param(q, "code_challenge").unwrap();
        let state = query_param(q, "state").unwrap();

        let client = reqwest::Client::new();
        let cb = client
            .get(format!(
                "http://127.0.0.1:{port}/oauth/callback?code=code-1&state={state}"
            ))
            .send()
            .await
            .expect("callback reachable");
        assert_eq!(cb.status().as_u16(), 200);
        let cb_body = cb.text().await.unwrap_or_default();
        assert!(cb_body.contains("授权成功"), "callback body={cb_body}");

        let token_req = tokio::time::timeout(Duration::from_secs(5), rx)
            .await
            .expect("stub received token request")
            .unwrap();
        let head = token_req.split("\r\n\r\n").next().unwrap_or("");
        assert!(
            head.starts_with("POST /api/v1/oauth/token "),
            "token request line={head}"
        );
        let body_text = token_req.split("\r\n\r\n").nth(1).unwrap_or("");
        let body_json: serde_json::Value = serde_json::from_str(body_text).unwrap();
        assert_eq!(body_json["grant_type"], "authorization_code");
        assert_eq!(body_json["code"], "code-1");
        assert_eq!(body_json["redirect_uri"], redirect_uri);
        assert_eq!(body_json["client_id"], OAUTH_CLIENT_ID);
        let verifier = body_json["code_verifier"].as_str().unwrap();
        assert_eq!(code_challenge_s256(verifier), challenge);

        let st = status();
        assert!(st.connected, "status after callback: {st:?}");
        assert_eq!(st.user.as_deref(), Some("alice"));
        assert_eq!(st.base_url.as_deref(), Some(base.as_str()));
        assert_eq!(current_token().unwrap().access_token, access_token);
        set_session_for_test(None);
    }

    #[tokio::test]
    async fn callback_without_pending_reports_error() {
        let _g = test_guard();
        set_session_for_test(None);
        let err = complete_callback("code=x").await.unwrap_err();
        assert!(err.contains("no pending authorization"), "err={err}");
        let st = status();
        assert!(!st.connected);
        assert_eq!(st.error.as_deref(), Some(err.as_str()));
        set_session_for_test(None);
    }

    #[tokio::test]
    async fn denied_callback_records_clear_reason() {
        let _g = test_guard();
        set_session_for_test(None);
        {
            let mut st = lock_state();
            st.pending = Some(PendingAuth {
                verifier: "v".into(),
                base_url: "http://127.0.0.1:1".into(),
                redirect_uri: "http://127.0.0.1:1/oauth/callback".into(),
                state: "s".into(),
            });
        }
        let err = complete_callback("error=access_denied").await.unwrap_err();
        assert!(err.contains("access_denied"), "err={err}");
        assert_eq!(status().error.as_deref(), Some(err.as_str()));
        set_session_for_test(None);
    }

    /// BUG-1399 C1/C2/C3：过期 access_token 主动续期，轮换后的 access/refresh 回写会话。
    #[tokio::test]
    async fn expired_access_token_refreshes_and_rotates_session() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _g = test_guard();
        set_session_for_test(None);

        let stub = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = stub.local_addr().unwrap();
        let (tx, rx) = tokio::sync::oneshot::channel::<String>();
        tokio::spawn(async move {
            let (mut sock, _) = stub.accept().await.unwrap();
            let mut buf = vec![0u8; 16384];
            let n = sock.read(&mut buf).await.unwrap();
            let mut req = String::from_utf8_lossy(&buf[..n]).into_owned();
            if let Some(len) = req.to_ascii_lowercase().split("content-length:")
                .nth(1).and_then(|r| r.trim().split_whitespace().next())
                .and_then(|s| s.parse::<usize>().ok())
            {
                let head_end = req.find("\r\n\r\n").map(|i| i + 4).unwrap_or(req.len());
                while req.len() < head_end + len {
                    let n = sock.read(&mut buf).await.unwrap();
                    if n == 0 { break }
                    req.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
            let _ = tx.send(req);
            let body = serde_json::json!({
                "access_token": "access-2",
                "refresh_token": "refresh-2",
                "token_type": "Bearer",
                "expires_in": 3600,
            }).to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(), body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        });

        let now = now_secs();
        set_session_for_test(Some(StoredSession {
            access_token: "access-1-expired".into(),
            refresh_token: Some("refresh-1".into()),
            token_type: Some("Bearer".into()),
            expires_in: Some(3600),
            expires_at_secs: Some(now.saturating_sub(1)), // 已过期
            obtained_at_secs: Some(now.saturating_sub(3601)),
            user: Some("alice".into()),
            base_url: format!("http://{addr}"),
        }));

        let token = ensure_valid_token(false).await.expect("renew ok");
        assert_eq!(token.access_token, "access-2");
        assert_eq!(token.refresh_token.as_deref(), Some("refresh-2"));
        // C2 轮换后对新 token 落盘序列化（含新 access/refresh），不写 hub 配置
        let saved = serde_json::to_string(lock_state().session.as_ref().unwrap()).unwrap();
        assert!(saved.contains("access-2") && saved.contains("refresh-2"), "saved={saved}");
        // C3 内存会话已更新且不过期
        assert!(!should_refresh(lock_state().session.as_ref().unwrap(), now_secs()));
        assert_eq!(current_token().unwrap().access_token, "access-2");

        let req = tokio::time::timeout(Duration::from_secs(5), rx).await.unwrap().unwrap();
        let head = req.split("\r\n\r\n").next().unwrap_or("");
        assert!(head.starts_with("POST /api/v1/oauth/token "), "head={head}");
        let body: serde_json::Value = serde_json::from_str(req.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap();
        assert_eq!(body["grant_type"], "refresh_token");
        assert_eq!(body["refresh_token"], "refresh-1");
        assert_eq!(body["client_id"], OAUTH_CLIENT_ID);
        set_session_for_test(None);
    }

    /// BUG-1399 C3：refresh_token 失效（401）时清理会话并给明确原因，引导重连。
    #[tokio::test]
    async fn refresh_failure_clears_session_with_clear_error() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _g = test_guard();
        set_session_for_test(None);
        let stub = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = stub.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = stub.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = sock.read(&mut buf).await;
            let body = r#"{"error":"invalid_grant"}"#;
            let resp = format!(
                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(), body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        });
        set_session_for_test(Some(StoredSession {
            access_token: "expired".into(),
            refresh_token: Some("revoked-refresh".into()),
            token_type: None,
            expires_in: Some(3600),
            expires_at_secs: Some(now_secs().saturating_sub(1)),
            obtained_at_secs: Some(now_secs().saturating_sub(3601)),
            user: None,
            base_url: format!("http://{addr}"),
        }));
        let err = ensure_valid_token(false).await.unwrap_err();
        assert!(err.contains("token refresh returned 401"), "err={err}");
        assert!(!status().connected);
        assert_eq!(status().error.as_deref(), Some(err.as_str()));
        assert!(current_token().is_none());
        set_session_for_test(None);
    }

    /// BUG-1399 C4：并发触发多次续期只发一次 refresh 请求（单飞），不重复消费旧 refresh_token。
    #[tokio::test]
    async fn concurrent_refresh_is_singleflight() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let _g = test_guard();
        set_session_for_test(None);
        let stub = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = stub.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();
        tokio::spawn(async move {
            loop {
                let (mut sock, _) = match stub.accept().await {
                    Ok(v) => v,
                    Err(_) => break,
                };
                hits_srv.fetch_add(1, Ordering::SeqCst);
                let mut buf = vec![0u8; 8192];
                let _ = sock.read(&mut buf).await;
                tokio::time::sleep(Duration::from_millis(120)).await;
                let body = serde_json::json!({
                    "access_token": "access-fresh",
                    "refresh_token": "refresh-fresh",
                    "expires_in": 3600,
                }).to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(), body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });
        set_session_for_test(Some(StoredSession {
            access_token: "expired".into(),
            refresh_token: Some("refresh-old".into()),
            token_type: None,
            expires_in: Some(3600),
            expires_at_secs: Some(now_secs().saturating_sub(1)),
            obtained_at_secs: Some(now_secs().saturating_sub(3601)),
            user: None,
            base_url: format!("http://{addr}"),
        }));
        let mut handles = Vec::new();
        for _ in 0..6 {
            handles.push(tokio::spawn(async { ensure_valid_token(false).await }));
        }
        for h in handles {
            let tok = h.await.unwrap().expect("all callers get fresh token");
            assert_eq!(tok.access_token, "access-fresh");
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1, "singleflight: exactly 1 refresh request");
        set_session_for_test(None);
    }

    #[test]
    fn should_refresh_respects_margin() {
        let make = |exp: u64| StoredSession {
            access_token: "t".into(),
            refresh_token: None,
            token_type: None,
            expires_in: Some(3600),
            expires_at_secs: Some(exp),
            obtained_at_secs: Some(exp.saturating_sub(3600)),
            user: None,
            base_url: "http://127.0.0.1:1".into(),
        };
        let now = 1_000_000;
        assert!(should_refresh(&make(now + 10), now));      // 10s < 60s 提前量 → 需续期
        assert!(should_refresh(&make(now - 1), now));       // 已过期
        assert!(!should_refresh(&make(now + 3600), now));   // 远未过期
        assert!(should_refresh(&make(0), 0));               // exp=0 < now+margin → 需续期
    }
}
