//! Hub → Studio 批量上传：上传计划纯决策（BUG-1379 / S1）。
//!
//! 需求来自 EE 侧（BUG-1379 正文 + EE 交接稿 28fbf2c7 §3/§4），studio 侧零改动。
//! 本模块只做**纯决策**：把 P6 导出目录（manifest + 每剧 content.json）映射成逐视频
//! 上传会话计划，不碰网络（登录 / parts / complete 属 G6）、不写 DB、不改字节归属。
//!
//! ## 不变量
//!
//! - 每个 `episode.video` → 一个会话计划；无 video 的 episode 跳过。
//! - `filename` = 视频相对路径末段；`title/description` = episode 同名；
//!   `content_type` 按扩展名（mp4 → `video/mp4`）。
//! - `sha256` 对视频原始字节流式算（`sha256_file`），G6 complete 时传；
//!   去重由 studio 按 sha256 + user 命中，hub 不造去重。
//! - 视频文件缺失 → 进 `failures`，不静默吞。
//! - `part_count = ceil(file_size / chunk_size)`；`chunk_size` 由 initiate 下发，
//!   **不在此硬编码 5MB**。
//!
//! 判据：`download-engine/verify/verify_bug1379_studio_upload_plan.py`。

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

// ── P6 导出产物的 wire 结构（orighub-export/1，camelCase） ──────────────────

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExportManifestSeries {
    pub id: i64,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub kind: String,
    /// 剧集目录名（如 `series-967`）。
    #[serde(default)]
    pub directory: String,
    /// content.json 相对路径（如 `series-967/content.json`）。
    #[serde(default)]
    pub content_path: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExportManifest {
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub series_count: usize,
    #[serde(default)]
    pub series: Vec<ExportManifestSeries>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExportEpisode {
    #[serde(default)]
    pub episode_id: i64,
    #[serde(default)]
    pub episode_no: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// 视频文件在剧集目录内的相对路径（如 `S1E1-title.mp4`）。
    #[serde(default)]
    pub video: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ExportContent {
    #[serde(default)]
    pub series_id: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub episodes: Vec<ExportEpisode>,
}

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

/// 从 P6 导出目录生成上传计划。纯决策：不读盘（摘要经 `digest_of` 注入）、不写 DB。
///
/// - `export_dir`：P6 导出根目录（含 manifest.json）。
/// - `manifest`：已解析的 manifest。
/// - `contents`：`content_path`（相对路径）→ 已解析的 content.json。
/// - `chunk_size`：studio initiate 下发的分片字节数（>0 才能保证 part_count 有意义）。
/// - `digest_of`：给定视频绝对路径返回 `(file_size, sha256)`；`None` = 文件缺失 → failures。
pub fn build_upload_plan(
    export_dir: &Path,
    manifest: &ExportManifest,
    contents: &BTreeMap<String, ExportContent>,
    chunk_size: u64,
    digest_of: &DigestOf,
) -> UploadPlan {
    let mut plan = UploadPlan::default();
    if chunk_size == 0 {
        // 非法的 chunk_size 不能静默产出 part_count=0 的计划：整批进失败列表。
        for s in &manifest.series {
            let Some(content) = contents.get(&s.content_path) else {
                plan.failures.push(UploadFailure {
                    series_id: s.id,
                    episode_id: 0,
                    local_path: to_wire(&export_dir.join(&s.content_path)),
                    reason: "content.json missing".into(),
                });
                continue
            };
            for ep in &content.episodes {
                if ep.video.trim().is_empty() {
                    continue
                }
                plan.failures.push(UploadFailure {
                    series_id: s.id,
                    episode_id: ep.episode_id,
                    local_path: to_wire(&export_dir.join(&s.directory).join(ep.video.trim())),
                    reason: "invalid chunk_size: 0".into(),
                })
            }
        }
        return plan
    }
    for s in &manifest.series {
        // 该剧的 content.json 缺失：整剧视频无法枚举，记一条失败（series 级）。
        let Some(content) = contents.get(&s.content_path) else {
            plan.failures.push(UploadFailure {
                series_id: s.id,
                episode_id: 0,
                local_path: to_wire(&export_dir.join(&s.content_path)),
                reason: "content.json missing".into(),
            });
            continue
        };
        for ep in &content.episodes {
            let video = ep.video.trim();
            if video.is_empty() {
                continue // 无 video 的 episode 跳过
            }
            let local = export_dir.join(&s.directory).join(video);
            let wire_path = to_wire(&local);
            let Some((file_size, sha256)) = digest_of(&local) else {
                plan.failures.push(UploadFailure {
                    series_id: s.id,
                    episode_id: ep.episode_id,
                    local_path: wire_path,
                    reason: "video file missing or unreadable".into(),
                });
                continue
            };
            let filename = Path::new(video)
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| video.to_string());
            let title = ep
                .title
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{} {}", s.title, ep.episode_no));
            plan.items.push(UploadPlanItem {
                series_id: s.id,
                episode_id: ep.episode_id,
                local_path: wire_path,
                filename,
                title,
                description: ep.description.clone(),
                content_type: content_type_for(&local),
                file_size,
                expected_sha256: sha256,
                part_count: part_count(file_size, chunk_size),
            })
        }
    }
    plan
}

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

/// 对视频原始字节流式算 SHA-256（G6 编排时注入 `build_upload_plan`）。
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

fn to_wire(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> ExportManifest {
        ExportManifest {
            schema: "orighub-export/1".into(),
            series_count: 1,
            series: vec![ExportManifestSeries {
                id: 967,
                title: "测试剧".into(),
                description: None,
                kind: "series".into(),
                directory: "series-967".into(),
                content_path: "series-967/content.json".into(),
            }],
        }
    }
    fn content() -> ExportContent {
        ExportContent {
            series_id: 967,
            title: "测试剧".into(),
            description: None,
            episodes: vec![
                ExportEpisode {
                    episode_id: 1,
                    episode_no: "1".into(),
                    title: Some("第一集".into()),
                    description: Some("_desc".into()),
                    video: "S1E1.mp4".into(),
                },
                ExportEpisode {
                    episode_id: 2,
                    episode_no: "2".into(),
                    title: None,
                    description: None,
                    video: String::new(), // 无 video → 跳过
                },
                ExportEpisode {
                    episode_id: 3,
                    episode_no: "3".into(),
                    title: Some("第三集".into()),
                    description: None,
                    video: "S1E3.mkv".into(),
                },
            ],
        }
    }

    #[test]
    fn build_upload_plan_maps_fields_and_skips_missing() {
        let mut contents = BTreeMap::new();
        contents.insert("series-967/content.json".to_string(), content());
        let digest = |p: &Path| -> Option<(u64, String)> {
            if p.ends_with("S1E1.mp4") {
                Some((1024, "aa".into()))
            } else if p.ends_with("S1E3.mkv") {
                Some((2048, "bb".into()))
            } else {
                None
            }
        };
        let plan = build_upload_plan(Path::new("D:/export"), &manifest(), &contents, 512, &digest);
        assert_eq!(plan.items.len(), 2, "两集有 video；无 video 的跳过");
        assert_eq!(plan.items[0].filename, "S1E1.mp4");
        assert_eq!(plan.items[0].title, "第一集");
        assert_eq!(plan.items[0].description.as_deref(), Some("_desc"));
        assert_eq!(plan.items[0].content_type, "video/mp4");
        assert_eq!(plan.items[0].expected_sha256, "aa");
        assert_eq!(plan.items[0].part_count, 2, "1024/512=2");
        assert_eq!(plan.items[1].content_type, "video/x-matroska");
        assert!(plan.failures.is_empty());
    }

    #[test]
    fn build_upload_plan_missing_file_goes_to_failures() {
        let mut contents = BTreeMap::new();
        contents.insert("series-967/content.json".to_string(), content());
        let digest = |_p: &Path| -> Option<(u64, String)> { None };
        let plan = build_upload_plan(Path::new("D:/export"), &manifest(), &contents, 512, &digest);
        assert!(plan.items.is_empty());
        assert_eq!(plan.failures.len(), 2, "两个有 video 但文件缺失 → 失败列表");
        assert!(plan.failures[0].reason.contains("missing"));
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
    fn empty_episodes_give_empty_plan() {
        let mut contents = BTreeMap::new();
        contents.insert("series-967/content.json".to_string(), ExportContent {
            episodes: vec![], ..content()
        });
        let plan = build_upload_plan(Path::new("D:/export"), &manifest(), &contents, 512,
            &|_p: &Path| Some((1, "x".into())));
        assert!(plan.items.is_empty() && plan.failures.is_empty());
    }

    #[test]
    fn zero_chunk_size_fails_whole_batch_without_planning() {
        let mut contents = BTreeMap::new();
        contents.insert("series-967/content.json".to_string(), content());
        let plan = build_upload_plan(Path::new("D:/export"), &manifest(), &contents, 0,
            &|_p: &Path| Some((1, "x".into())));
        assert!(plan.items.is_empty(), "chunk_size=0 不产出计划");
        assert_eq!(plan.failures.len(), 2, "两个有 video 的集都进失败列表");
        assert!(plan.failures.iter().all(|f| f.reason.contains("invalid chunk_size")));
    }

    #[test]
    fn missing_content_is_a_failure_not_a_silent_skip() {
        let plan = build_upload_plan(Path::new("D:/export"), &manifest(), &BTreeMap::new(), 512,
            &|_p: &Path| Some((1, "x".into())));
        assert!(plan.items.is_empty());
        assert_eq!(plan.failures.len(), 1);
        assert!(plan.failures[0].reason.contains("content.json missing"));
        assert_eq!(plan.failures[0].local_path, "D:/export/series-967/content.json");
    }
}
