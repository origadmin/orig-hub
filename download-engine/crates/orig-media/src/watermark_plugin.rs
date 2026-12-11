//! 水印检测插件的 HTTP provider —— daemon 与 orig-tg 共用唯一实现（BL9）。
//!
//! 为什么放在 orig-media：入库前探测（`orig-tg` 的 `/api/tg/monitor/probe`）与
//! 入库后检测（`orig-daemon` 的 `/api/media/items/:id/watermark/detect`）必须走
//! **同一 OCR 插件、同一 DTO、同一错误口径**。此前只有 daemon 注入了 provider，
//! orig-tg 的 AppState 里 `watermark_detector=None`，探测一律回
//! `watermark-ocr-engine-unavailable`，界面于是显示「OCR 未读出文字」——即使
//! 插件和模型都正常、同一帧直连插件能读出 `黄豆魔改短剧`。
//!
//! 选择插件只看 `provides = ["watermark-detect"]`，绝不按插件名分支；每次检测
//! 现读注册表，让装/卸/启停立即生效。注册表唯一真源是 `<data_root>/plugins/plugins.toml`。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use async_trait::async_trait;
use serde::Deserialize;

use crate::state::{WatermarkDetectProvider, WatermarkDetectRequest, WatermarkOcrHit};

/// 插件超时上界，与 daemon 插件管理器的同一常量口径。
pub const MAX_PLUGIN_TIMEOUT_MS: u64 = 900_000;

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct RegistryDoc {
    #[serde(default)]
    plugins: Vec<RegistryEntry>,
}

#[derive(Debug, Deserialize)]
struct RegistryEntry {
    #[serde(default)]
    id: String,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    provides: Vec<String>,
    service: Option<Service>,
}

#[derive(Debug, Deserialize)]
struct Service {
    base_url: String,
    #[serde(default = "default_timeout")]
    timeout_ms: u64,
}

fn default_timeout() -> u64 {
    5_000
}

/// 服务基址只接受本机回环明文 HTTP，且不得带路径/查询/片段/userinfo。
pub fn validate_service_base_url(raw: &str) -> Result<String, String> {
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("service.base_url is empty".to_string())
    }
    let Some(rest) = s.strip_prefix("http://") else {
        return Err(format!(
            "service.base_url must be plain http on loopback (got `{s}`): https/other schemes are not proxied"
        ))
    };
    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return Err(format!("service.base_url must be host[:port] only (got `{s}`)"))
    }
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };
    if !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        return Err(format!(
            "service.base_url must target loopback (got `{host}`): non-local hosts are not proxied"
        ))
    }
    if let Some(p) = port {
        match p.parse::<u16>() {
            Ok(0) | Err(_) => return Err(format!("service.base_url port must be 1-65535 (got `{p}`)")),
            Ok(_) => {}
        }
    }
    Ok(s.to_string())
}

fn num(v: Option<&serde_json::Value>) -> Option<i64> {
    v.and_then(|x| x.as_i64().or_else(|| x.as_u64().and_then(|n| i64::try_from(n).ok())))
}

/// `data_root` 是含 `plugins/` 子目录的数据根（daemon 的 `tg_data_dir()`，
/// orig-tg 的 `ORIG_TG_DATA` 或从 `db_path` 推出的同一目录）。
pub struct HttpPluginWatermarkDetector {
    data_root: PathBuf,
}

impl HttpPluginWatermarkDetector {
    pub fn new(data_root: PathBuf) -> Self {
        Self { data_root }
    }

    pub fn registry_path(&self) -> PathBuf {
        self.data_root.join("plugins").join("plugins.toml")
    }

    fn endpoint(&self) -> Result<(String, Duration), String> {
        let path = self.registry_path();
        let text = match std::fs::read_to_string(&path) {
            Ok(v) => v,
            // 冷启动没有注册表是常态（空表），与「文件坏了」不是一回事。
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err("no enabled plugin provides watermark-detect (registry absent)".to_string())
            }
            Err(e) => return Err(format!("plugin registry unreadable: {e}")),
        };
        let doc: RegistryDoc = toml::from_str(&text)
            .map_err(|e| format!("plugin registry unreadable: {e}"))?;
        let entry = doc
            .plugins
            .iter()
            .find(|e| e.enabled && e.provides.iter().any(|p| p == "watermark-detect"))
            .ok_or_else(|| "no enabled plugin provides watermark-detect".to_string())?;
        let svc = entry.service.as_ref().ok_or_else(|| {
            format!("plugin {} declares watermark-detect but has no [service] base_url", entry.id)
        })?;
        let base = validate_service_base_url(&svc.base_url)
            .map_err(|e| format!("invalid plugin service config ({}): {e}", entry.id))?;
        let timeout = Duration::from_millis(svc.timeout_ms.clamp(1_000, MAX_PLUGIN_TIMEOUT_MS));
        Ok((base, timeout))
    }
}

#[async_trait]
impl WatermarkDetectProvider for HttpPluginWatermarkDetector {
    async fn detect(&self, req: WatermarkDetectRequest) -> Result<Vec<WatermarkOcrHit>, String> {
        let (base, timeout) = self.endpoint()?;
        let client = CLIENT.get_or_init(|| {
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
            // 插件用 HTTP 200 + `ok:false` 表达「跑了但失败」，根因全在 `error` 里。
            let detail = payload
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("no error detail");
            return Err(format!("watermark plugin response must carry ok=true: {detail}"))
        }
        let hits = payload
            .get("hits")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "watermark plugin response missing hits[]".to_string())?;
        let mut out = Vec::new();
        for hit in hits {
            let Some(text) = hit.get("text").and_then(|v| v.as_str()) else { continue };
            let Some(frame_index) = num(hit.get("frameIndex")).and_then(|n| u32::try_from(n).ok()) else { continue };
            let Some(bbox_x) = num(hit.get("bboxX")) else { continue };
            let Some(bbox_y) = num(hit.get("bboxY")) else { continue };
            let Some(bbox_w) = num(hit.get("bboxW")) else { continue };
            let Some(bbox_h) = num(hit.get("bboxH")) else { continue };
            out.push(WatermarkOcrHit {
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

/// 从 TG 库路径推出含 `plugins/` 的数据根：`<root>/tg/store.db` → `<root>`。
/// 纯函数、不读 env（调用方若显式设置了 `ORIG_TG_DATA`，直接传那个目录即可），
/// 与 daemon 的 `tg_data_dir()` 同口径。
pub fn data_root_from_db_path(db_path: &Path) -> PathBuf {
    let parent = db_path.parent().unwrap_or_else(|| Path::new("."));
    if parent.file_name().map(|n| n == "tg").unwrap_or(false) {
        parent.parent().unwrap_or(parent).to_path_buf()
    } else {
        parent.to_path_buf()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_accepts_loopback_and_rejects_remote() {
        assert_eq!(validate_service_base_url("http://127.0.0.1:19832/").unwrap(), "http://127.0.0.1:19832");
        assert_eq!(validate_service_base_url("http://localhost:19832").unwrap(), "http://localhost:19832");
        assert!(validate_service_base_url("https://127.0.0.1:19832").is_err());
        assert!(validate_service_base_url("http://192.168.1.2:19832").is_err());
        assert!(validate_service_base_url("http://127.0.0.1:19832/watermark").is_err());
        assert!(validate_service_base_url("http://127.0.0.1:0").is_err());
    }

    #[test]
    fn data_root_from_db_path_strips_tg_subdir_bl9() {
        let prev = std::env::var_os("ORIG_TG_DATA");
        // 本函数刻意不读 env：显式数据根由调用方传参，测试不受宿主环境影响。
        std::env::remove_var("ORIG_TG_DATA");
        assert_eq!(
            data_root_from_db_path(Path::new("D:/data/tg/store.db")),
            PathBuf::from("D:/data")
        );
        assert_eq!(
            data_root_from_db_path(Path::new("D:/data/store.db")),
            PathBuf::from("D:/data")
        );
        if let Some(v) = prev {
            std::env::set_var("ORIG_TG_DATA", v);
        }
    }
}
