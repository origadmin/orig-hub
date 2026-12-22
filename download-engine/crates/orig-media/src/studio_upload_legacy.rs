//! 历史归档（**仅 `#[cfg(test)]`**）：BUG-1379 的 P6 导出目录 → 上传计划纯决策。
//!
//! BUG-1401（2026-12-23 用户裁定方向 A）已把生产上传链路改为从媒体库原始字节直取，
//! 不再依赖 `export_dir` / `manifest.json` / `content.json`。本模块只保留已被取代的
//! 纯决策函数与其单测，供 `download-engine/verify/verify_bug1379_studio_upload_plan.py`
//! 回归校验「分片边界随 initiate 下发 / 缺文件进失败列表」等仍适用的不变量；
//! 生产构建不包含本模块。

use std::collections::BTreeMap;
use std::path::Path;

use crate::studio_upload::{
    content_type_for, part_count, to_wire, UploadFailure, UploadPlan, UploadPlanItem, DigestOf,
};

// ── P6 导出产物的 wire 结构（orighub-export/1，camelCase，历史归档） ─────────

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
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

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub struct ExportManifest {
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub series_count: usize,
    #[serde(default)]
    pub series: Vec<ExportManifestSeries>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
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

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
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

/// 从 P6 导出目录生成上传计划（BUG-1379 归档，生产链路已不使用）。纯决策。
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
