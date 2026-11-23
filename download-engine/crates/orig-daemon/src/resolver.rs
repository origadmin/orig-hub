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
//!
//! 候选派生 / 测速 / 客户端构建已抽到 `orig_core::http_resolve`（BUG-991），
//! 与 installer 共用单一真源。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use orig_core::http_resolve::{derive_candidates, probe_candidates, MirrorSource};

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

/// 把 daemon 的 `ResConfig` 投影为共享 `MirrorSource`（BUG-991：跨进程各自读同一份配置）。
fn mirror_source_of(cfg: &ResConfig) -> MirrorSource {
    MirrorSource::new(cfg.enabled, cfg.mirror_prefixes.clone())
}

/// 单任务加速源（BUG-992 / BUG-1134 S2b）：把全局 `ResConfig` 与弹窗的覆盖字段
/// 折叠成真正生效的 `MirrorSource`。
///
/// - `accel`：`None` = 跟随全局、`Some(true)` = 强制开（即便全局关）、`Some(false)` = 强制关。
/// - `accel_sources`：非 `None` 时把前缀限定到所选子集（多选 = **限定候选集**，非并发 N 路）。
/// - `plugin_prefixes`：已启用插件贡献的加速前缀（BUG-1134 S2b）。加入候选池，
///   使弹窗选中的插件源 id 能被解析成真实 prefix。
///
/// 兼容：无插件时 `plugin_prefixes` 为空，行为与 BUG-992 完全一致（原则 P3）。
pub fn effective_mirror_source(
    global: &ResConfig,
    accel: Option<bool>,
    accel_sources: Option<&[String]>,
    plugin_prefixes: &[String],
) -> MirrorSource {
    let enabled = match accel {
        Some(v) => v,
        None => global.enabled,
    };
    let mut all = global.mirror_prefixes.clone();
    for p in plugin_prefixes {
        if !all.contains(p) {
            all.push(p.clone());
        }
    }
    let mut prefixes = all;
    if let Some(subset) = accel_sources {
        // BUG-1134 S2b：subset 里是 source id。内置源 id == prefix；插件源 id 是
        // `<plugin>:<short>`，其 prefix 由调用方在 plugin_prefixes 中给出。
        // 这里用「id 命中 或 该 id 对应的 prefix 在池中」双条件——调用方传入的
        // subset 已经过 id→prefix 解析（见 routes.rs::resolve_accel_prefixes），
        // 故这里直接按最终 prefix 集合保留。
        prefixes.retain(|p| subset.contains(p));
    }
    MirrorSource::new(enabled, prefixes)
}

/// 下载前改写直链（BUG-806 入口）。
///
/// - `mirrors` 不生效（关闭 / 空）→ None（调用方走原直连，零行为变更）。
/// - 缓存命中 → 直接返回已选直链（断点续传不换源）。
/// - 否则派生候选 → 测速挑最快 → 命中写缓存；全败 → None（回退直连）。
pub async fn resolve_url(st: &AppState, url: &str, mirrors: &MirrorSource) -> Option<String> {
    if !mirrors.enabled || mirrors.mirror_prefixes.is_empty() {
        return None;
    }
    if let Some(cached) = st.resolver_cache.get(url) {
        return Some(cached);
    }
    let candidates = derive_candidates(mirrors, url);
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

    fn src_with(port: u16, enabled: bool) -> MirrorSource {
        MirrorSource::new(
            enabled,
            // 测试镜像服务器把有效源挂在 `/fast` 路由下，故前缀带该段（与生产
            // `ghfast.top/<直链>` 形态同构：镜像根 + 原直链作为路径）。
            vec![format!("http://127.0.0.1:{port}/fast")],
        )
    }

    #[tokio::test]
    async fn derive_only_for_github_hosts() {
        let src = src_with(1, true);
        assert!(derive_candidates(&src, "https://github.com/o/r/releases/x.zip").len() == 1);
        assert!(derive_candidates(&src, "https://example.com/x.zip").is_empty());
    }

    #[tokio::test]
    async fn picks_fast_mirror() {
        let port = spawn_mirror().await;
        let src = src_with(port, true);
        let target = "https://github.com/owner/repo/releases/download/v1/file.zip";
        let candidates = derive_candidates(&src, target);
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

    /// BUG-992：单任务覆盖折叠。
    #[test]
    fn effective_mirror_source_folds_override() {
        let global = ResConfig {
            enabled: true,
            probe_timeout_ms: 1500,
            mirror_prefixes: vec!["a".to_string(), "b".to_string(), "c".to_string()],
        };
        // 跟随全局：沿用全局 enabled + 全部前缀
        let follow = effective_mirror_source(&global, None, None, &[]);
        assert!(follow.enabled);
        assert_eq!(follow.mirror_prefixes.len(), 3);
        // 强制关：即便全局开也关闭
        let off = effective_mirror_source(&global, Some(false), None, &[]);
        assert!(!off.enabled);
        // 强制开：即便全局关也开启
        let on = effective_mirror_source(
            &ResConfig { enabled: false, ..global.clone() },
            Some(true),
            None,
            &[],
        );
        assert!(on.enabled);
        // 限定候选集：只保留所选子集（多选=限定，非并发）
        let subset = effective_mirror_source(&global, None, Some(&["a".to_string(), "c".to_string()]), &[]);
        assert_eq!(subset.mirror_prefixes, vec!["a".to_string(), "c".to_string()]);
        // BUG-1134 S2b：插件前缀加入候选池
        let with_plugin = effective_mirror_source(&global, None, None, &["https://cdn.example".to_string()]);
        assert_eq!(with_plugin.mirror_prefixes.len(), 4, "插件前缀并入");
    }
}
