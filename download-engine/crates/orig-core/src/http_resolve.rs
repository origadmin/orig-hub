//! 共享 HTTP 下载策略原语（BUG-991）。
//!
//! 单一真源，供 `orig-daemon`（resolver，`resolve_url`）与 `orig-media`（installer，
//! 受管组件下载）复用。两者跨 crate 跨进程（daemon :19786 / installer 跑在
//! orig-tg :19787），故落 `orig-core` 这一共同依赖。
//!
//! 设计文档 `aria2-backend-and-cdn-accel-2026-11-14.md` §7.4 把此件称作「orig-net」，
//! 那是概念误用——`orig-net` 是网卡枚举 / 多网卡分流 crate，与此处 HTTP 策略无关，
//! 故不混入 `orig-net`，独立成 `http_resolve` 模块。
//!
//! 铁律（§7.2 约束 1/3）：复用的是「传输策略层」——候选派生 + 测速 + 回退直连 +
//! 代理 + 超时 + 重试退避——不是 `Source`/`Task` 引擎模型。installer 复用此件
//! **不等于**任务进下载队列。任何探测失败都回退直连，绝不阻断下载（BUG-806 牙齿）。

use std::time::Duration;

use reqwest::Client;

/// 镜像 / 加速源配置（最小可注入结构，便于单测与跨进程各自读同一份 toml 段调用）。
#[derive(Clone, Debug, Default)]
pub struct MirrorSource {
    pub enabled: bool,
    pub mirror_prefixes: Vec<String>,
}

impl MirrorSource {
    pub fn new(enabled: bool, mirror_prefixes: Vec<String>) -> Self {
        Self {
            enabled,
            mirror_prefixes,
        }
    }
}

/// 候选源派生（纯函数，便于单测）：仅对 GitHub 系直链改写为 `<prefix>/<原直链>`。
///
/// 对齐 FluxDown `github-accel` 的 prefix 形态；其余 host 不派生候选（保守，
/// 避免把任意直链误送进加速源造成内容错乱）。
pub fn derive_candidates(src: &MirrorSource, url: &str) -> Vec<String> {
    if !src.enabled || src.mirror_prefixes.is_empty() {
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
    src.mirror_prefixes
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
    client: &Client,
    candidates: &[String],
    timeout_ms: u64,
) -> Option<String> {
    let timeout = Duration::from_millis(timeout_ms.max(200));
    let mut best: Option<(u128, String)> = None;
    for c in candidates {
        let start = std::time::Instant::now();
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

/// 构建带代理 / 超时的 HTTP 客户端（installer 与 resolver 共用）。
///
/// 代理优先级：`proxy` 显式参数 > `ORIG_DOWNLOAD_PROXY` env > 系统代理 env
/// （HTTPS_PROXY / ALL_PROXY / SOCKS_PROXY 由 reqwest 默认读取）。socks5 / http 皆支持。
pub fn build_http_client(
    proxy: Option<&str>,
    timeout: Duration,
) -> Result<Client, String> {
    let mut b = Client::builder().timeout(timeout);
    let explicit = proxy
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("ORIG_DOWNLOAD_PROXY")
                .ok()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
        });
    if let Some(p) = explicit {
        b = b
            .proxy(reqwest::Proxy::all(&p).map_err(|e| format!("代理配置错误：{e}"))?);
    }
    b.build().map_err(|e| format!("HTTP 客户端构建失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn src_with(prefixes: Vec<String>) -> MirrorSource {
        MirrorSource::new(true, prefixes)
    }

    /// 仅 GitHub 系 host 派生候选；非目标 host / 关闭 ⇒ 空。
    #[test]
    fn derive_only_for_github_hosts_and_respects_enabled() {
        let src = src_with(vec!["http://m/fast".to_string()]);
        assert_eq!(
            derive_candidates(&src, "https://github.com/o/r/releases/x.zip").len(),
            1
        );
        assert!(derive_candidates(&src, "https://example.com/x.zip").is_empty());

        let off = MirrorSource::new(false, vec!["http://m/fast".to_string()]);
        assert!(derive_candidates(&off, "https://github.com/o/r/x.zip").is_empty());

        let empty = MirrorSource::new(true, vec![]);
        assert!(derive_candidates(&empty, "https://github.com/o/r/x.zip").is_empty());
    }

    /// 候选改写形态：`<prefix 去尾斜杠>/<原直链>`。
    #[test]
    fn derive_keeps_original_url_as_path() {
        let src = src_with(vec!["http://m/fast/".to_string()]);
        let got = derive_candidates(&src, "https://github.com/o/r/x.zip");
        assert_eq!(got, vec!["http://m/fast/https://github.com/o/r/x.zip"]);
    }

    /// 全候选不可达 ⇒ 返回 None（调用方据此回退直连，不阻断下载）。
    #[tokio::test]
    async fn falls_back_when_all_candidates_fail() {
        let client = Client::new();
        let dead = vec!["http://127.0.0.1:1/https://github.com/x".to_string()];
        assert!(
            probe_candidates(&client, &dead, 1000).await.is_none(),
            "全候选失败必须回退直连（BUG-806 牙齿）"
        );
    }

    /// 无候选 ⇒ 直接 None（无需探测）。
    #[tokio::test]
    async fn no_candidates_is_none() {
        let client = Client::new();
        assert!(probe_candidates(&client, &[], 1000).await.is_none());
    }
}
