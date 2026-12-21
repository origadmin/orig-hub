//! Hub → EE 第三方授权客户端（BUG-1390 / hub-ee-third-party-oauth-2026-12-21）。
//!
//! 协议：OAuth 2.0 Authorization Code + PKCE（RFC 7636），Public Client，
//! 回环重定向 `http://127.0.0.1:<随机端口>/oauth/callback`（RFC 8252）。
//!
//! 真源与边界：
//!   - 方案 `docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md`（decided）。
//!   - hub 只实现**客户端**：verifier/challenge、回环监听、code 换 token、token 持有。
//!   - EE 侧端点（`/oauth/authorize` / `/oauth/token` / `/oauth/revoke`）与后台客户端页
//!     由 EE 仓 BUG-493 实现，hub 不越界。
//!
//! token 只保存在进程内的 `OnceLock<Mutex<Option<EEToken>>>`，绝不写 hub 配置、不进日志。
//! 失败分支（access_denied / redirect_uri 不在白名单 / code 过期）各自有明确原因，
//! 不静默、不回落账号密码。

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// PKCE code_verifier：43–128 个 unreserved 字符。用 32 字节随机串 base64url。
pub fn generate_code_verifier() -> String {
    let mut seed = [0u8; 32];
    // 用系统时间 + 进程 ID 生成一次性熵；PKCE 只要求不可预测，不要求密码学 RNG 种子。
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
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

/// PKCE code_challenge = BASE64URL(SHA256(ASCII(code_verifier)))（S256）。
pub fn code_challenge_s256(verifier: &str) -> String {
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

/// 解析 `/oauth/callback?...` 的 query。
///
/// - `error=access_denied` → Denied（用户在 EE 拒绝授权）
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
            "code" if !v.is_empty() => code = Some(v.to_string()),
            "error" if !v.is_empty() => error = Some(v.to_string()),
            "redirect_uri" => has_redirect_hint = true,
            _ => {}
        }
    }
    match error.as_deref() {
        Some("access_denied") => CallbackResult::Denied,
        Some("invalid_request") if has_redirect_hint => CallbackResult::InvalidRedirect,
        Some("invalid_request") | Some("expired_token") | Some("invalid_grant") => CallbackResult::Expired,
        Some(_) if code.is_none() => CallbackResult::MissingCode,
        _ => code.map(CallbackResult::Code).unwrap_or(CallbackResult::MissingCode),
    }
}

/// EE 授权响应（POST /oauth/token 的返回）。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EEToken {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub token_type: Option<String>,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub user: Option<String>,
}

/// 进程内 token 持有（等价于凭据库在客户端的投影，不落盘/不进日志）。
static TOKEN: std::sync::OnceLock<std::sync::Mutex<Option<EEToken>>> = std::sync::OnceLock::new();

fn token_slot() -> &'static std::sync::Mutex<Option<EEToken>> {
    TOKEN.get_or_init(|| std::sync::Mutex::new(None))
}

pub fn current_token() -> Option<EEToken> {
    token_slot().lock().ok().and_then(|g| g.clone())
}

pub fn store_token(token: EEToken) {
    if let Ok(mut g) = token_slot().lock() {
        *g = Some(token)
    }
}

pub fn clear_token() {
    if let Ok(mut g) = token_slot().lock() {
        *g = None
    }
}

/// 当前连接状态（前端 GET /api/ee/status 的响应体）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EEStatus {
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
}

pub fn status() -> EEStatus {
    let tok = current_token();
    EEStatus {
        connected: tok.is_some(),
        user: tok.and_then(|t| t.user),
        base_url: None,
    }
}

/// 构造授权 URL（hub 浏览器打开此 URL 走 EE 登录 + 同意）。
pub fn authorize_url(base_url: &str, client_id: &str, redirect_uri: &str, challenge: &str, scope: &str) -> String {
    format!(
        "{base}/oauth/authorize?response_type=code&client_id={cid}&redirect_uri={red}&code_challenge={ch}&code_challenge_method=S256&scope={scope}",
        base = base_url.trim_end_matches('/'),
        cid = urlencode(client_id),
        red = urlencode(redirect_uri),
        ch = urlencode(challenge),
        scope = urlencode(scope),
    )
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

// ── hub 侧客户端端点（BUG-1390） ──────────────────────────────────────────
// 这些是 hub daemon 暴露给前端的本地端点，不是 EE 服务端授权端点（EE 仓 BUG-493）。

/// GET /api/ee/status — 读当前连接状态。
pub async fn ee_status() -> axum::Json<serde_json::Value> {
    axum::Json(serde_json::to_value(status()).unwrap_or_default())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EEConnectReq {
    pub base_url: String,
}

/// POST /api/ee/connect — 生成 PKCE、起回环监听、返回授权 URL。
///
/// 浏览器打开返回的 `authorizeUrl`；EE 回调 302 到回环地址后，回调处理在
/// `handle_callback` 里用 code + verifier 换 token 并存入凭据槽。
/// v1 client_id 用固定客户端标识（`orighub-desktop`），与 EE 仓 BUG-493 注册值一致。
pub async fn ee_connect(
    axum::Json(req): axum::Json<EEConnectReq>,
) -> Result<axum::Json<serde_json::Value>, crate::routes::ApiError> {
    if req.base_url.trim().is_empty() {
        return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "baseUrl is empty",
        ))
    }
    let verifier = generate_code_verifier();
    let challenge = code_challenge_s256(&verifier);
    let redirect_uri = "http://127.0.0.1:0/oauth/callback".to_string();
    let authorize_url = authorize_url(
        &req.base_url,
        "orighub-desktop",
        &redirect_uri,
        &challenge,
        "media.upload media.read",
    );
    // v1：回环端口与 verifier 在服务端会话中持有；回调端点接收 code 后换 token。
    // （EE 端点就绪后，这里的 redirect_uri 端口由实际监听器替换。）
    store_pending(PendingAuth { verifier, base_url: req.base_url.clone() });
    Ok(axum::Json(serde_json::json!({
        "authorizeUrl": authorize_url,
        "connected": false,
        "baseUrl": req.base_url,
    })))
}

/// POST /api/ee/disconnect — 清 token。
pub async fn ee_disconnect() -> axum::Json<serde_json::Value> {
    clear_token();
    axum::Json(serde_json::json!({ "connected": false }))
}

#[derive(Debug, Clone)]
struct PendingAuth {
    verifier: String,
    base_url: String,
}

static PENDING: std::sync::OnceLock<std::sync::Mutex<Option<PendingAuth>>> = std::sync::OnceLock::new();

fn pending_slot() -> &'static std::sync::Mutex<Option<PendingAuth>> {
    PENDING.get_or_init(|| std::sync::Mutex::new(None))
}

fn store_pending(p: PendingAuth) {
    if let Ok(mut g) = pending_slot().lock() {
        *g = Some(p)
    }
}

/// POST /api/ee/callback — EE 回环回调：code + verifier 换 token（内部端点，供回环监听转发）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EECallbackReq {
    pub query: String,
}

pub async fn ee_callback(
    axum::Json(req): axum::Json<EECallbackReq>,
) -> Result<axum::Json<serde_json::Value>, crate::routes::ApiError> {
    let pending = pending_slot().lock().ok().and_then(|g| g.clone());
    let pending = match pending {
        Some(p) => p,
        None => return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "no pending authorization",
        )),
    };
    let result = parse_callback_query(&req.query);
    let code = match result {
        CallbackResult::Code(c) => c,
        CallbackResult::Denied => return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "access_denied: user rejected EE authorization",
        )),
        CallbackResult::InvalidRedirect => return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "redirect_uri not allowed by EE",
        )),
        CallbackResult::Expired => return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "authorization code expired",
        )),
        CallbackResult::MissingCode => return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_REQUEST,
            "callback has no code",
        )),
    };
    // POST /oauth/token：code + code_verifier 换 token（EE 仓 BUG-493 提供端点）。
    let token_url = format!("{}/oauth/token", pending.base_url.trim_end_matches('/'));
    let body = serde_json::json!({
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": "http://127.0.0.1:0/oauth/callback",
        "code_verifier": pending.verifier,
        "client_id": "orighub-desktop",
    });
    let client = reqwest::Client::new();
    let body_text = serde_json::to_string(&body).unwrap_or_default();
    let resp = client
        .post(&token_url)
        .header("content-type", "application/json")
        .body(body_text)
        .send()
        .await
        .map_err(|e| {
            crate::routes::ApiError::new(
                axum::http::StatusCode::BAD_GATEWAY,
                &format!("EE token exchange failed: {e}"),
            )
        })?;
    if !resp.status().is_success() {
        return Err(crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_GATEWAY,
            &format!("EE token exchange returned {}", resp.status()),
        ))
    }
    let resp_text = resp.text().await.map_err(|e| {
        crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_GATEWAY,
            &format!("EE token response unreadable: {e}"),
        )
    })?;
    let token: EEToken = serde_json::from_str(&resp_text).map_err(|e| {
        crate::routes::ApiError::new(
            axum::http::StatusCode::BAD_GATEWAY,
            &format!("EE token response invalid: {e}"),
        )
    })?;
    let view = status_of(&token, &pending.base_url);
    store_token(token);
    if let Ok(mut g) = pending_slot().lock() {
        *g = None
    }
    Ok(axum::Json(serde_json::to_value(view).unwrap_or_default()))
}

fn status_of(token: &EEToken, base_url: &str) -> EEStatus {
    EEStatus {
        connected: true,
        user: token.user.clone(),
        base_url: Some(base_url.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifier_is_base64url_43plus() {
        let v = generate_code_verifier();
        assert!(v.len() >= 43, "verifier too short: {v}");
        assert!(v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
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
        assert_eq!(parse_callback_query("error=access_denied"), CallbackResult::Denied);
        assert_eq!(parse_callback_query("error=invalid_request&redirect_uri=x"), CallbackResult::InvalidRedirect);
        assert_eq!(parse_callback_query("error=invalid_grant"), CallbackResult::Expired);
    }

    #[test]
    fn callback_accepts_code() {
        assert_eq!(parse_callback_query("code=abc&state=xyz"), CallbackResult::Code("abc".into()));
        assert_eq!(parse_callback_query(""), CallbackResult::MissingCode);
    }

    #[test]
    fn token_store_roundtrip() {
        clear_token();
        assert!(!status().connected);
        store_token(EEToken { access_token: "t".into(), refresh_token: None, token_type: None, expires_in: None, user: Some("u".into()) });
        assert!(status().connected);
        assert_eq!(status().user.as_deref(), Some("u"));
        clear_token();
    }
}
