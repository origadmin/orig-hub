//! 下载前 URL 改写（resolver 扩展点，BUG-806）。
//!
//! 设计：下载管线在 `probe_url` 之前调用 [`resolve_url`]。它**默认关闭**；
//! 开启时对候选加速源做小范围 `Range` 探测、挑最快且支持断点的改写直链，
//! 命中进程内 LRU（断点续传不换源）。**任何探测失败都回退直连，绝不阻断下载**
//! （BUG-806 验收判据：全候选失败时下载仍走直连成功）。
//!
//! 扩展点：`provides=["resolver"]` 的插件（BUG-801/808 注册表）已被数据模型识别；
//! 首个交付以内置等价能力为主，不为单个插件引入 JS 运行时。daemon 侧改写逻辑
//! 保持纯 Rust，插件只作「候选源清单/优先级」的来源扩展，不改写执行路径。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::config::ResConfig;
use crate::state::AppState;

/// 进程内 LRU 缓存：url -> 已选直链 + 过期时间（断点续传不换源）。
struct CacheEntry {
    url: String,
    expires: Instant,
}

/// 改写缓存：TTL 过期即失效，超过容量时淘汰最早插入项（容量小，FIFO 足够）。
pub struct ResolverCache {
    map: Mutex<HashMap<String, CacheEntry>>,
    ttl: Duration,
    capacity: usize,
}

impl ResolverCache {
    pub fn new(ttl_secs: u64, capacity: usize) -> Self {
        Self {
            map: Mutex::new(HashMap::new()),
            ttl: Duration::from_secs(ttl_secs),
            capacity,
        }
    }

    /// 命中且未过期返回已选直链；否则 None。
    pub fn get(&self, key: &str) -> Option<String> {
        let mut map = self.map.lock().unwrap();
        if let Some(e) = map.get(key) {
            if e.expires.elapsed() < self.ttl {
                return Some(e.url.clone());
            }
            map.remove(key);
        }
        None
    }

    /// 写入（超容量先淘汰最早插入项）。
    pub fn put(&self, key: &str, url: String) {
        let mut map = self.map.lock().unwrap();
        if map.len() >= self.capacity && map.keys().next().map_or(false, |k| k != key) {
            if let Some(k) = map.keys().next().cloned() {
                map.remove(&k);
            }
        }
        map.insert(
            key.to_string(),
            CacheEntry {
                url,
                expires: Instant::now() + self.ttl,
            },
        );
    }
}

/// 候选源派生（纯函数，便于单测）：仅对 GitHub 系直链改写为 `<prefix>/<原直链>`。
///
/// 对齐 FluxDown `github-accel` 的 prefix 形态；其余 host 不派生候选（保守，
/// 避免把任意直链误送进加速源造成内容错乱）。
pub fn derive_candidates(cfg: &ResConfig, url: &str) -> Vec<String> {
    if !cfg.enabled || cfg.mirror_prefixes.is_empty() {
        return Vec::new();
    }
    let lower = url.to_lowercase();
    let is_target = lower.contains("github.com")
        || lower.contains("raw.githubusercontent.com")
        || lower.contains("githubusercontent.com")
        || lower.contains("objects.githubusercontent.com");
    if !is_target {
        return Vec::new();
    }
    cfg.mirror_prefixes
        .iter()
        .map(|p| format!("{}/{}", p.trim_end_matches('/'), url))
        .collect()
}

/// 候选源测速（纯函数，便于单测）：对每个候选发 `Range: bytes=0-1023` 探测，
/// 挑「最快且支持断点（Accept-Ranges: bytes 或 Content-Range）」的改写直链。
///
/// 任一候选连接失败 / 超时 / 非 2xx / 不支持断点 → 跳过。全部失败返回 None
/// （调用方据此走原直连）。这是 BUG-806 的「不阻断下载」牙齿所在。
pub async fn probe_candidates(
    client: &reqwest::Client,
    candidates: &[String],
    timeout_ms: u64,
) -> Option<String> {
    let timeout = Duration::from_millis(timeout_ms.max(200));
    let mut best: Option<(u128, String)> = None;
    for c in candidates {
        let start = Instant::now();
        let resp = client
            .get(c)
            .header("Range", "bytes=0-1023")
            .timeout(timeout)
            .send()
            .await;
        let elapsed = start.elapsed().as_millis();
        let Ok(resp) = resp else {
            continue; // 连接/超时失败：跳过该候选
        };
        if !resp.status().is_success() {
            continue;
        }
        let supports_range = resp
            .headers()
            .get("accept-ranges")
            .map(|v| v.to_str().unwrap_or("").to_ascii_lowercase().contains("bytes"))
            .unwrap_or(false)
            || resp.headers().get("content-range").is_some();
        if !supports_range {
            continue; // 不支持断点：改写会破坏断点续传，拒收
        }
        match &best {
            Some((best_ms, _)) if *best_ms <= elapsed => {}
            _ => best = Some((elapsed, c.clone())),
        }
    }
    best.map(|(_, u)| u)
}

/// 下载前改写直链（BUG-806 入口）。
///
/// - 禁用 → None（调用方走原直连，零行为变更）。
/// - 缓存命中 → 直接返回已选直链（断点续传不换源）。
/// - 否则派生候选 → 测速挑最快 → 命中写缓存；全败 → None（回退直连）。
pub async fn resolve_url(st: &AppState, url: &str) -> Option<String> {
    if !st.cfg().resolver.enabled {
        return None;
    }
    if let Some(cached) = st.resolver_cache.get(url) {
        return Some(cached);
    }
    let candidates = derive_candidates(&st.cfg().resolver, url);
    if candidates.is_empty() {
        return None;
    }
    // 先取出标量再 await，避免 RwLock 读守卫跨 await（否则 future 不 Send，tokio::spawn 拒收）。
    let probe_timeout_ms = st.cfg().resolver.probe_timeout_ms;
    let chosen = probe_candidates(&st.http, &candidates, probe_timeout_ms).await;
    match chosen {
        Some(u) => {
            st.resolver_cache.put(url, u.clone());
            Some(u)
        }
        None => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 本地镜像服务器：
    /// - `/fast/*`：200 + `Accept-Ranges: bytes`（有效加速源）
    /// - `/slow/*`：200 但**无** Accept-Ranges（应被拒收，避免破坏断点续传）
    /// - 不可达端口：连接失败（应回退直连）
    async fn spawn_mirror() -> u16 {
        use axum::http::{header, StatusCode};
        use axum::routing::get;
        use axum::Router;

        let app = Router::new()
            .route(
                "/fast/*rest",
                get(|| async {
                    (
                        StatusCode::OK,
                        [
                            (header::ACCEPT_RANGES, "bytes".to_string()),
                            (header::CONTENT_LENGTH, "1".to_string()),
                        ],
                        "x",
                    )
                }),
            )
            .route(
                "/slow/*rest",
                get(|| async { (StatusCode::OK, "x") }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        port
    }

    fn cfg_with(port: u16, enabled: bool) -> ResConfig {
        ResConfig {
            enabled,
            probe_timeout_ms: 2000,
            // 测试镜像服务器把有效源挂在 `/fast` 路由下，故前缀带该段（与生产
            // `ghfast.top/<直链>` 形态同构：镜像根 + 原直链作为路径）。
            mirror_prefixes: vec![format!("http://127.0.0.1:{port}/fast")],
        }
    }

    #[tokio::test]
    async fn derive_only_for_github_hosts() {
        let cfg = cfg_with(1, true);
        assert!(derive_candidates(&cfg, "https://github.com/o/r/releases/x.zip").len() == 1);
        assert!(derive_candidates(&cfg, "https://example.com/x.zip").is_empty());
    }

    #[tokio::test]
    async fn picks_fast_mirror() {
        let port = spawn_mirror().await;
        let cfg = cfg_with(port, true);
        let target = "https://github.com/owner/repo/releases/download/v1/file.zip";
        let candidates = derive_candidates(&cfg, target);
        assert_eq!(candidates.len(), 1);
        let client = reqwest::Client::new();
        let chosen = probe_candidates(&client, &candidates, 2000).await;
        assert!(chosen.is_some(), "有效加速源必须被选中");
        assert!(
            chosen.unwrap().contains(&format!("127.0.0.1:{port}/fast")),
            "改写直链应指向带 accept-ranges 的镜像"
        );
    }

    #[tokio::test]
    async fn rejects_mirror_without_range_support() {
        let port = spawn_mirror().await;
        let client = reqwest::Client::new();
        // 候选指向 /slow（200 但不支持断点）→ 必须拒收
        let bad = vec![format!("http://127.0.0.1:{port}/slow/https://github.com/x")];
        let none = probe_candidates(&client, &bad, 2000).await;
        assert!(
            none.is_none(),
            "不支持断点的镜像必须被拒收，避免改写后破坏断点续传"
        );
    }

    #[tokio::test]
    async fn falls_back_when_all_candidates_fail() {
        // 候选指向一个不可达端口 → 全败 → 返回 None（调用方走原直连，不阻断下载）
        let client = reqwest::Client::new();
        let dead = vec!["http://127.0.0.1:1/https://github.com/x".to_string()];
        let none = probe_candidates(&client, &dead, 1000).await;
        assert!(none.is_none(), "全候选失败必须回退直连（BUG-806 牙齿）");
    }
}
