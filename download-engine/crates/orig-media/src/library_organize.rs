//! 媒体库整理（BUG-1120）—— 库内数据治理：多剧集合并 / 单一标题 / 集顺序 / 图片归属。
//!
//! 与 [`crate::organize`]（发布层整理：把 blob 铺到用户目录，BUG-311/469）**无关**，
//! 不要拿那边的语义冒充本需求。本模块只改索引行（`media_series` / `media_episode` /
//! `media_episode_source` / `media_episode_image`），**绝不碰 `media_item` 与字节**。
//!
//! ## 不变量
//!
//! - preview 只读；apply 在**同一事务**内重算计划并校验 `planHash`（TOCTOU ⇒ 409）。
//! - 标题只有 `confirmTitle=true && targetTitle.trim()` 非空才写（BUG-1114 铁律）。
//! - 排序三态写回 `media_episode.season/episode_no`，用负临时槽绕开
//!   `UNIQUE(series_id, season, episode_no, episode_part)`。
//! - 剧集主图显式选择写 `media_series.cover_item_id`（不是 `media_episode.poster_item_id`）。
//! - before 快照与 apply 同事务落 `media_organize_snapshot`，只供人工恢复，不做一键 undo。

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::blob::hex_encode;
use crate::store::Store;

// ── wire 契约（camelCase） ────────────────────────────────────────────────

/// 请求体。preview 忽略 `planHash`；apply 必带且与重算值一致，否则 409。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOrganizeReq {
    pub series_ids: Vec<i64>,
    pub target_series_id: i64,
    #[serde(default)]
    pub target_title: Option<String>,
    #[serde(default)]
    pub confirm_title: bool,
    pub sort_mode: String,
    #[serde(default)]
    pub order: Vec<OrganizeOrderItem>,
    /// 剧集主图的显式选择 → 写 `media_series.cover_item_id`。
    #[serde(default)]
    pub cover_item_id: Option<i64>,
    #[serde(default)]
    pub plan_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeOrderItem {
    pub item_id: i64,
    pub season: i64,
    #[serde(rename = "episodeNo")]
    pub episode_no: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOrganizeReport {
    pub plan_hash: String,
    pub target: OrganizeTarget,
    pub sources: Vec<OrganizeSource>,
    pub episodes: Vec<OrganizeEpisode>,
    pub images: Vec<OrganizeImage>,
    pub conflicts: Vec<OrganizeConflict>,
    pub summary: OrganizeSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapshot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged_added: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged_skipped: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeTarget {
    pub series_id: i64,
    pub title_before: String,
    pub title_after: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeSource {
    pub series_id: i64,
    pub title: String,
    pub episode_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeEpisode {
    pub item_id: i64,
    pub title: String,
    pub kind: String,
    pub series_id: i64,
    pub series_title: String,
    pub content_hash: Option<String>,
    pub file_path: Option<String>,
    pub source: String,
    pub item_ref: String,
    pub before_season: i64,
    pub before_episode_no: i64,
    pub after_season: Option<i64>,
    pub after_episode_no: Option<i64>,
    /// `primary` / `merged-source` / `merged-image`
    pub role: String,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeImage {
    pub item_id: i64,
    pub owner_item_id: i64,
    pub before_season: i64,
    pub before_episode_no: i64,
    pub after_season: Option<i64>,
    pub after_episode_no: Option<i64>,
    /// `attached`(分集挂图) / `cover`(剧集主图)
    pub kind: String,
    pub moved: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeConflict {
    /// `same-hash` / `same-episode-no` / `no-bytes`
    pub kind: String,
    pub content_hash: Option<String>,
    pub file_path: Option<String>,
    pub source: Option<String>,
    pub item_ref: Option<String>,
    pub item_ids: Vec<i64>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeSummary {
    pub series_before: usize,
    pub series_after: usize,
    pub item_count: usize,
    pub episode_count_before: usize,
    pub episode_count_after: usize,
    pub conflict_count: usize,
    pub title_before: String,
    pub title_after: String,
    pub cover_item_id_before: Option<i64>,
    pub cover_item_id_after: Option<i64>,
}

// ── 错误 ─────────────────────────────────────────────────────────────────

#[derive(Debug)]
pub enum OrganizeError {
    /// 422：请求非法（标题双条件、manual order、主图 id…）。
    Validation(String),
    /// 409：planHash 不一致（TOCTOU）。
    Conflict(String),
    /// 404：参与剧集不存在。
    NotFound(String),
    /// 500：落库失败（原样回传，不吞异常）。
    Internal(String),
}

impl OrganizeError {
    pub fn status(&self) -> u16 {
        match self {
            Self::Validation(_) => 422,
            Self::Conflict(_) => 409,
            Self::NotFound(_) => 404,
            Self::Internal(_) => 500,
        }
    }
    pub fn message(&self) -> &str {
        match self {
            Self::Validation(m) | Self::Conflict(m) | Self::NotFound(m) | Self::Internal(m) => m,
        }
    }
}

impl From<libsql::Error> for OrganizeError {
    fn from(e: libsql::Error) -> Self {
        Self::Internal(e.to_string())
    }
}

// ── 内部计划 ─────────────────────────────────────────────────────────────

#[derive(Clone)]
struct SrcEp {
    item_id: i64,
    series_id: i64,
    series_title: String,
    season: i64,
    episode_no: i64,
    episode_no_end: Option<i64>,
    title: String,
    kind: String,
    hash: Option<String>,
    file_path: Option<String>,
    source: String,
    item_ref: String,
}

#[derive(Clone)]
struct SrcImage {
    item_id: i64,
    owner_item_id: i64,
    season: i64,
    episode_no: i64,
    kind: String,
}

struct OrganizePlan {
    report: LibraryOrganizeReport,
    /// item_id → 最终 (season, episode_no)。只含合并后仍作主条目的分集。
    final_slots: HashMap<i64, (i64, i64)>,
    source_ids: Vec<i64>,
    before_json: serde_json::Value,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn normalize_hash(h: Option<&str>) -> Option<String> {
    h.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn has_bytes(p: Option<&str>) -> bool {
    p.map(str::trim).is_some_and(|s| !s.is_empty())
}

/// 请求规范化 + 前置校验（不读库的部分）。两个入口共用，保证 preview/apply 同一口径。
fn validate(req: &LibraryOrganizeReq) -> Result<Vec<i64>, OrganizeError> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for &id in &req.series_ids {
        if seen.insert(id) {
            ids.push(id);
        }
    }
    if ids.len() < 2 {
        return Err(OrganizeError::Validation(
            "seriesIds 至少需要 2 部互不相同的剧集".into(),
        ));
    }
    if !ids.contains(&req.target_series_id) {
        return Err(OrganizeError::Validation(
            "targetSeriesId 必须是 seriesIds 中的一部".into(),
        ));
    }
    if !matches!(req.sort_mode.as_str(), "episode" | "source" | "manual") {
        return Err(OrganizeError::Validation(
            "sortMode 必须是 episode / source / manual 之一".into(),
        ));
    }
    if req.confirm_title
        && req
            .target_title
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .is_empty()
    {
        return Err(OrganizeError::Validation(
            "confirmTitle=true 时必须给出非空 targetTitle".into(),
        ));
    }
    Ok(ids)
}

/// 读库 + 计算计划（**只读**，不写任何行）。apply 在事务内调用它实现重算。
async fn prepare(store: &Store, req: &LibraryOrganizeReq) -> Result<OrganizePlan, OrganizeError> {
    let ids = validate(req)?;

    // 剧集行：目标及全部 sources 都必须存在（任一缺失 → 404，整体不执行）。
    let mut series_rows: HashMap<i64, (String, Option<i64>, String)> = HashMap::new();
    for &id in &ids {
        let row = store
            .row_opt(
                "SELECT title, cover_item_id, kind FROM media_series WHERE id = ?1",
                libsql::params![id],
            )
            .await?
            .ok_or_else(|| OrganizeError::NotFound(format!("series {id} not found")))?;
        series_rows.insert(
            id,
            (
                row.get::<String>(0)?,
                row.get::<Option<i64>>(1)?,
                row.get::<String>(2)?,
            ),
        );
    }
    let (title_before, cover_before, _) = series_rows
        .get(&req.target_series_id)
        .cloned()
        .expect("validated above");
    let title_after = if req.confirm_title {
        req.target_title.as_deref().map(str::trim).unwrap_or(&title_before).to_string()
    } else {
        title_before.clone()
    };

    // 参与条目（按目标优先、sources 按传入顺序）。
    let mut ordered: Vec<i64> = vec![req.target_series_id];
    for &id in &ids {
        if id != req.target_series_id {
            ordered.push(id);
        }
    }

    let mut episodes: Vec<SrcEp> = Vec::new();
    for &sid in &ordered {
        let (ref stitle, _, _) = series_rows[&sid];
        let stmt = store
            .conn
            .prepare(
                "SELECT e.item_id, e.season, e.episode_no, e.episode_no_end,
                        COALESCE(i.title, ''), COALESCE(i.kind, ''), i.content_hash,
                        i.file_path, COALESCE(i.source, ''), COALESCE(i.ref, '')
                   FROM media_episode e
                   LEFT JOIN media_item i ON i.id = e.item_id
                  WHERE e.series_id = ?1
                  ORDER BY e.season ASC, e.episode_no ASC, e.id ASC",
            )
            .await?;
        let mut rows = stmt.query(libsql::params![sid]).await?;
        while let Some(r) = rows.next().await? {
            episodes.push(SrcEp {
                item_id: r.get(0)?,
                series_id: sid,
                series_title: stitle.clone(),
                season: r.get(1)?,
                episode_no: r.get(2)?,
                episode_no_end: r.get(3)?,
                title: r.get(4)?,
                kind: r.get(5)?,
                hash: r.get(6)?,
                file_path: r.get(7)?,
                source: r.get(8)?,
                item_ref: r.get(9)?,
            });
        }
    }

    // 分集挂图：跟随原分集迁移（合并逻辑负责搬行，这里只读出 before 映射）。
    let mut images: Vec<SrcImage> = Vec::new();
    for &sid in &ordered {
        let stmt = store
            .conn
            .prepare(
                "SELECT im.item_id, e.item_id, e.season, e.episode_no, COALESCE(i.kind, '')
                   FROM media_episode_image im
                   JOIN media_episode e ON e.id = im.episode_id
                   LEFT JOIN media_item i ON i.id = im.item_id
                  WHERE e.series_id = ?1
                  ORDER BY im.sort_no ASC, im.item_id ASC",
            )
            .await?;
        let mut rows = stmt.query(libsql::params![sid]).await?;
        while let Some(r) = rows.next().await? {
            images.push(SrcImage {
                item_id: r.get(0)?,
                owner_item_id: r.get(1)?,
                season: r.get(2)?,
                episode_no: r.get(3)?,
                kind: r.get(4)?,
            });
        }
    }

    // 主图显式选择必须是「参与条目」id（合并后 album 内任意条目都能指向其 poster）。
    let participating: HashSet<i64> = episodes.iter().map(|e| e.item_id).collect();
    if let Some(cid) = req.cover_item_id {
        if !participating.contains(&cid) {
            return Err(OrganizeError::Validation(format!(
                "coverItemId {cid} 不是参与整理剧集中的条目"
            )));
        }
    }

    // ── 同一性判定：hash 优先、同集号兜底，与 merge_one_source_in_tx 逐字同口径 ──
    // 合集（episode_no_end > episode_no）不参与归并，永远是独立分集。
    #[derive(Clone)]
    struct Survivor {
        item_id: i64,
        season: i64,
        episode_no: i64,
        multi: bool,
    }
    let mut survivors: Vec<Survivor> = Vec::new();
    let mut secondary: HashMap<i64, &'static str> = HashMap::new(); // item_id → role
    let mut conflicts: Vec<OrganizeConflict> = Vec::new();
    let mut claimed: HashSet<i64> = HashSet::new();

    for ep in &episodes {
        if claimed.contains(&ep.item_id) {
            continue;
        }
        let multi = ep.episode_no_end.is_some_and(|e| e > ep.episode_no);
        let h = normalize_hash(ep.hash.as_deref());
        let mut merged_as: Option<&'static str> = None;
        if !multi {
            if let Some(h) = h.as_deref() {
                if let Some(dst) = survivors.iter().find(|s| {
                    !s.multi
                        && s.season == ep.season
                        && s.item_id != ep.item_id
                        && survivors_hash_match(s.item_id, &episodes, ep.season, h)
                }) {
                    merged_as =
                        Some(if ep.kind == "video" { "merged-source" } else { "merged-image" });
                    conflicts.push(OrganizeConflict {
                        kind: "same-hash".into(),
                        content_hash: Some(h.to_string()),
                        file_path: ep.file_path.clone(),
                        source: Some(ep.source.clone()),
                        item_ref: Some(ep.item_ref.clone()),
                        item_ids: vec![dst.item_id, ep.item_id],
                        detail: format!("S{}E{} 与同季已有条目内容 hash 相同，归并为多源/挂图，不占新集号", ep.season, ep.episode_no),
                    });
                }
            }
            if merged_as.is_none() {
                if let Some(dst) = survivors
                    .iter()
                    .find(|s| !s.multi && s.season == ep.season && s.episode_no == ep.episode_no)
                {
                    merged_as = Some(if ep.kind == "video" { "merged-source" } else { "merged-image" });
                    conflicts.push(OrganizeConflict {
                        kind: "same-episode-no".into(),
                        content_hash: h.clone(),
                        file_path: ep.file_path.clone(),
                        source: Some(ep.source.clone()),
                        item_ref: Some(ep.item_ref.clone()),
                        item_ids: vec![dst.item_id, ep.item_id],
                        detail: format!("S{}E{} 集号冲突：按 BUG-702「1 并入 1」，本条归并为该集多源/挂图", ep.season, ep.episode_no),
                    });
                }
            }
        }
        if let Some(role) = merged_as {
            secondary.insert(ep.item_id, role);
            claimed.insert(ep.item_id);
        } else {
            survivors.push(Survivor {
                item_id: ep.item_id,
                season: ep.season,
                episode_no: ep.episode_no,
                multi,
            });
        }
    }

    // 「有文件」才算健康；无字节如实列出，不自动删也不假装可播。
    for ep in &episodes {
        if ep.kind == "video" && !has_bytes(ep.file_path.as_deref()) {
            conflicts.push(OrganizeConflict {
                kind: "no-bytes".into(),
                content_hash: normalize_hash(ep.hash.as_deref()),
                file_path: ep.file_path.clone(),
                source: Some(ep.source.clone()),
                item_ref: Some(ep.item_ref.clone()),
                item_ids: vec![ep.item_id],
                detail: format!("S{}E{} 视频没有本地字节，整理不会为其造文件", ep.season, ep.episode_no),
            });
        }
    }

    // ── 最终槽位（三态）──
    let mut final_slots: HashMap<i64, (i64, i64)> = HashMap::new();
    match req.sort_mode.as_str() {
        "episode" => {
            for s in &survivors {
                final_slots.insert(s.item_id, (s.season, s.episode_no));
            }
        }
        "source" => {
            for (i, s) in survivors.iter().enumerate() {
                final_slots.insert(s.item_id, (1, (i as i64) + 1));
            }
        }
        "manual" => {
            let mut by_item: HashMap<i64, &OrganizeOrderItem> = HashMap::new();
            for o in &req.order {
                if by_item.insert(o.item_id, o).is_some() {
                    return Err(OrganizeError::Validation(format!(
                        "order 中条目 {} 重复", o.item_id
                    )));
                }
            }
            for s in &survivors {
                let o = by_item.get(&s.item_id).ok_or_else(|| {
                    OrganizeError::Validation(format!(
                        "manual 排序的 order 未覆盖条目 {}", s.item_id
                    ))
                })?;
                if o.season < 1 || o.episode_no < 1 {
                    return Err(OrganizeError::Validation(
                        "manual 排序的 season / episodeNo 必须 ≥ 1".into(),
                    ));
                }
                final_slots.insert(s.item_id, (o.season, o.episode_no));
            }
            let mut slots: HashSet<(i64, i64)> = HashSet::new();
            for (item, slot) in &final_slots {
                if !slots.insert(*slot) {
                    return Err(OrganizeError::Validation(format!(
                        "manual 排序中条目 {item} 与其他条目撞槽 S{}E{}",
                        slot.0, slot.1
                    )));
                }
            }
        }
        _ => unreachable!("validated above"),
    }

    // ── 组装预览报告 ──
    let mut report_episodes: Vec<OrganizeEpisode> = Vec::new();
    for ep in &episodes {
        let slot = final_slots.get(&ep.item_id).copied();
        let role = secondary
            .get(&ep.item_id)
            .copied()
            .unwrap_or("primary")
            .to_string();
        let conflict = conflicts
            .iter()
            .any(|c| c.item_ids.contains(&ep.item_id) && c.kind != "no-bytes");
        report_episodes.push(OrganizeEpisode {
            item_id: ep.item_id,
            title: ep.title.clone(),
            kind: ep.kind.clone(),
            series_id: ep.series_id,
            series_title: ep.series_title.clone(),
            content_hash: normalize_hash(ep.hash.as_deref()),
            file_path: ep.file_path.clone(),
            source: ep.source.clone(),
            item_ref: ep.item_ref.clone(),
            before_season: ep.season,
            before_episode_no: ep.episode_no,
            after_season: slot.map(|s| s.0),
            after_episode_no: slot.map(|s| s.1),
            role,
            conflict,
        });
    }
    let mut slot_of_item: HashMap<i64, (i64, i64)> = HashMap::new();
    for ep in &episodes {
        if let Some(s) = final_slots.get(&ep.item_id) {
            slot_of_item.insert(ep.item_id, *s);
        }
    }
    let report_images: Vec<OrganizeImage> = images
        .iter()
        .map(|im| {
            let after = slot_of_item.get(&im.owner_item_id).copied();
            OrganizeImage {
                item_id: im.item_id,
                owner_item_id: im.owner_item_id,
                before_season: im.season,
                before_episode_no: im.episode_no,
                after_season: after.map(|s| s.0),
                after_episode_no: after.map(|s| s.1),
                kind: "attached".into(),
                moved: after.is_some_and(|a| a != (im.season, im.episode_no)),
            }
        })
        .collect();

    let sources: Vec<OrganizeSource> = ordered
        .iter()
        .filter(|&&sid| sid != req.target_series_id)
        .map(|&sid| OrganizeSource {
            series_id: sid,
            title: series_rows[&sid].0.clone(),
            episode_count: episodes.iter().filter(|e| e.series_id == sid).count(),
        })
        .collect();

    let summary = OrganizeSummary {
        series_before: ids.len(),
        series_after: 1,
        item_count: episodes.iter().map(|e| e.item_id).collect::<HashSet<_>>().len(),
        episode_count_before: episodes.len(),
        episode_count_after: survivors.len(),
        conflict_count: conflicts.len(),
        title_before: title_before.clone(),
        title_after: title_after.clone(),
        cover_item_id_before: cover_before,
        cover_item_id_after: req.cover_item_id.or(cover_before),
    };

    let before_json = serde_json::json!({
        "title": title_before,
        "coverItemId": cover_before,
        "series": ordered.iter().map(|&sid| serde_json::json!({
            "id": sid,
            "title": series_rows[&sid].0,
            "kind": series_rows[&sid].2,
        })).collect::<Vec<_>>(),
        "episodes": episodes.iter().map(|e| serde_json::json!({
            "itemId": e.item_id, "seriesId": e.series_id,
            "season": e.season, "episodeNo": e.episode_no,
            "contentHash": e.hash, "filePath": e.file_path,
            "source": e.source, "ref": e.item_ref,
        })).collect::<Vec<_>>(),
        "images": images.iter().map(|im| serde_json::json!({
            "itemId": im.item_id, "ownerItemId": im.owner_item_id,
            "season": im.season, "episodeNo": im.episode_no,
        })).collect::<Vec<_>>(),
        "sources": sources,
    });

    // planHash：只取规范化请求 + 读到的 before 事实 + 最终槽位；apply 重算必然一致。
    // 标题 before 进哈希 ⇒ preview 后有人改了标题，apply 会被 409 拦下。
    let mut hash_order: Vec<&OrganizeOrderItem> = req.order.iter().collect();
    hash_order.sort_by_key(|o| (o.item_id, o.season, o.episode_no));
    let mut slots: Vec<(i64, i64, i64)> = final_slots
        .iter()
        .map(|(i, s)| (*i, s.0, s.1))
        .collect();
    slots.sort();
    let canonical = serde_json::json!({
        "seriesIds": ids,
        "targetSeriesId": req.target_series_id,
        "titleBefore": title_before,
        "titleAfter": title_after,
        "confirmTitle": req.confirm_title,
        "sortMode": req.sort_mode,
        "order": hash_order,
        "coverItemId": req.cover_item_id,
        "coverBefore": cover_before,
        "episodes": episodes.iter().map(|e| serde_json::json!({
            "itemId": e.item_id, "seriesId": e.series_id,
            "season": e.season, "episodeNo": e.episode_no,
            "hash": e.hash, "path": e.file_path,
        })).collect::<Vec<_>>(),
        "slots": slots,
    });
    let plan_hash = hex_encode(&Sha256::digest(canonical.to_string().as_bytes()));

    Ok(OrganizePlan {
        report: LibraryOrganizeReport {
            plan_hash,
            target: OrganizeTarget {
                series_id: req.target_series_id,
                title_before,
                title_after,
            },
            sources,
            episodes: report_episodes,
            images: report_images,
            conflicts,
            summary,
            snapshot_id: None,
            merged_added: None,
            merged_skipped: None,
        },
        final_slots,
        source_ids: ordered
            .into_iter()
            .filter(|id| *id != req.target_series_id)
            .collect(),
        before_json,
    })
}

/// 同一 hash 判定辅助：条目 `item_id` 在给定季里是否落着 `hash`。
fn survivors_hash_match(item_id: i64, all: &[SrcEp], season: i64, hash: &str) -> bool {
    all.iter()
        .any(|e| e.item_id == item_id && e.season == season && normalize_hash(e.hash.as_deref()).as_deref() == Some(hash))
}

// ── 三个入口 ─────────────────────────────────────────────────────────────

/// preview：只读，忽略 `planHash`。
pub async fn preview(store: &Store, req: &LibraryOrganizeReq) -> Result<LibraryOrganizeReport, OrganizeError> {
    Ok(prepare(store, req).await?.report)
}

/// apply：单事务重算 → 校验 hash → 快照 → 标题 → 合并 → 重排 → 主图 → COMMIT。
pub async fn apply(store: &Store, req: &LibraryOrganizeReq) -> Result<LibraryOrganizeReport, OrganizeError> {
    let plan_hash = req.plan_hash.clone().ok_or_else(|| {
        OrganizeError::Validation("apply 必须携带 preview 返回的 planHash".into())
    })?;

    store.conn.execute("BEGIN IMMEDIATE", ()).await?;
    let outcome: Result<(LibraryOrganizeReport, usize, usize), OrganizeError> = async {
        // ① 事务内重算（TOCTOU 防护）—— 计划里读到的 before 事实与 preview 必须一致。
        let plan = prepare(store, req).await?;
        if plan.report.plan_hash != plan_hash {
            return Err(OrganizeError::Conflict(
                "planHash 与当前库状态不一致，请重新预览后确认".into(),
            ));
        }

        // ② before 快照与 apply 同事务（失败随 ROLLBACK 一起消失，不留半截）。
        let snapshot_id = format!("org-{}-{}", now_ms(), &uuid::Uuid::new_v4().to_string()[..8]);
        let payload = serde_json::json!({
            "id": snapshot_id,
            "createdAt": now_ms(),
            "planHash": plan_hash,
            "request": req,
            "before": plan.before_json,
        });
        store
            .conn
            .execute(
                "INSERT INTO media_organize_snapshot (id, created_at, plan_hash, payload)
                 VALUES (?1, ?2, ?3, ?4)",
                libsql::params![snapshot_id.clone(), now_ms(), plan_hash, payload.to_string()],
            )
            .await?;

        // ③ 标题：只有显式确认才写（BUG-1114）。confirmTitle=false 时一行 UPDATE 都不发。
        if req.confirm_title {
            let t = req.target_title.as_deref().map(str::trim).unwrap_or_default();
            store
                .conn
                .execute(
                    "UPDATE media_series SET title = ?1, updated_at = ?2 WHERE id = ?3",
                    libsql::params![t, now_ms(), req.target_series_id],
                )
                .await?;
        }

        // ④ 逐源合并：复用单源事务内核心，**绝不**循环调用会自行 BEGIN/COMMIT 的 HTTP 或公开端点。
        let mut merged_added = 0usize;
        let mut merged_skipped = 0usize;
        for &sid in &plan.source_ids {
            if !store.series_exists(sid).await? {
                return Err(OrganizeError::NotFound(format!(
                    "merge source series {sid} not found"
                )));
            }
            let rep = store.merge_one_source_in_tx(req.target_series_id, sid).await?;
            merged_added += rep.added.max(0) as usize;
            merged_skipped += rep.skipped.len();
        }

        // ⑤ 重排：先全部挪到负临时槽，再写最终槽，绕开
        //    UNIQUE(series_id, season, episode_no, episode_part)（换槽/交换不能撞位）。
        let target_eps: Vec<(i64, i64)> = {
            let stmt = store
                .conn
                .prepare("SELECT id, item_id FROM media_episode WHERE series_id = ?1 ORDER BY id")
                .await?;
            let mut rows = stmt.query(libsql::params![req.target_series_id]).await?;
            let mut v = Vec::new();
            while let Some(r) = rows.next().await? {
                v.push((r.get::<i64>(0)?, r.get::<i64>(1)?));
            }
            v
        };
        for (ep_id, _) in &target_eps {
            store
                .conn
                .execute(
                    "UPDATE media_episode SET season = -1, episode_no = ?1 WHERE id = ?2",
                    libsql::params![-(*ep_id), ep_id],
                )
                .await?;
        }
        for (ep_id, item_id) in &target_eps {
            let (season, no) = plan.final_slots.get(item_id).ok_or_else(|| {
                OrganizeError::Internal(format!(
                    "合并后条目 {item_id} 不在整理计划中，拒绝写半截槽位"
                ))
            })?;
            store
                .conn
                .execute(
                    "UPDATE media_episode SET season = ?1, episode_no = ?2 WHERE id = ?3",
                    libsql::params![season, no, ep_id],
                )
                .await?;
        }

        // ⑥ 剧集主图（非分集 poster_item_id）：显式选择才写，且只认参与条目。
        if let Some(cid) = req.cover_item_id {
            store
                .conn
                .execute(
                    "UPDATE media_series SET cover_item_id = ?1, updated_at = ?2 WHERE id = ?3",
                    libsql::params![cid, now_ms(), req.target_series_id],
                )
                .await?;
        }

        let mut report = plan.report;
        report.snapshot_id = Some(snapshot_id);
        report.merged_added = Some(merged_added);
        report.merged_skipped = Some(merged_skipped);
        Ok((report, merged_added, merged_skipped))
    }
    .await;

    match outcome {
        Ok((report, _, _)) => {
            store.conn.execute("COMMIT", ()).await?;
            Ok(report)
        }
        Err(e) => {
            let _ = store.conn.execute("ROLLBACK", ()).await;
            Err(e)
        }
    }
}

/// 只读快照查询（供人工恢复；不做一键 undo）。
pub async fn snapshot(store: &Store, id: &str) -> Result<serde_json::Value, OrganizeError> {
    let row = store
        .row_opt("SELECT payload FROM media_organize_snapshot WHERE id = ?1", libsql::params![id])
        .await?
        .ok_or_else(|| OrganizeError::NotFound(format!("snapshot {id} not found")))?;
    let text: String = row.get(0)?;
    serde_json::from_str(&text)
        .map_err(|e| OrganizeError::Internal(format!("snapshot {id} 损坏: {e}")))
}

// ── 单测（不依赖真栈）────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> LibraryOrganizeReq {
        LibraryOrganizeReq {
            series_ids: vec![1, 2],
            target_series_id: 1,
            target_title: None,
            confirm_title: false,
            sort_mode: "episode".into(),
            order: vec![],
            cover_item_id: None,
            plan_hash: None,
        }
    }

    #[test]
    fn title_requires_both_confirm_and_nonempty_text() {
        let mut r = req();
        r.confirm_title = true;
        assert!(validate(&r).is_err(), "confirmTitle=true 却没给标题必须 422");
        r.target_title = Some("  ".into());
        assert!(validate(&r).is_err(), "空白标题必须 422");
        r.target_title = Some(" 整理后  ".into());
        assert!(validate(&r).is_ok());
    }

    #[test]
    fn series_ids_need_two_distinct_and_explicit_target() {
        let mut r = req();
        r.series_ids = vec![1, 1];
        assert!(validate(&r).is_err());
        r.series_ids = vec![1, 2];
        r.target_series_id = 9;
        assert!(validate(&r).is_err(), "目标必须显式属于参与剧集");
    }

    #[test]
    fn sort_mode_is_three_valued() {
        let mut r = req();
        for m in ["episode", "source", "manual"] {
            r.sort_mode = m.into();
            assert!(validate(&r).is_ok());
        }
        r.sort_mode = "random".into();
        assert!(validate(&r).is_err());
    }

    #[test]
    fn plan_hash_is_sha256_hex_of_canonical_input() {
        let payload = serde_json::json!({"a": 1});
        let h = hex_encode(&Sha256::digest(payload.to_string().as_bytes()));
        assert_eq!(h.len(), 64);
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }
}
