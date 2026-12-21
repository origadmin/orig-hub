//! 媒体资料库（Media Library）——用户可管理的**内容目录**层。
//!
//! 与 `media_message`（TG 同步下来的原始消息流水）职责分离：
//!   - `media_message`：流水账，随频道同步自动增删，用户不直接编辑。
//!   - 本模块：资料库，用户显式导入/整理的内容（本地文件 + TG 条目），
//!     支持 **剧集（series/episode）**、**标签（tag）**、**图片管理**。
//!
//! 表结构见 `migrate()`。所有写入均通过 `Store`（同一 SQLite 连接）完成。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use libsql::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use futures::stream::StreamExt;

use crate::cache::{probe_cached_bytes, BytesPresence};
/// `Store` 在本模块里被 `impl Store` 大规模复用，同时作为公开 API 的类型
/// 出现在若干 `pub` 签名里（`organize::plan(&Store, …)`）—— 用 `pub use` 让它
/// 也跟着公开，否则外部模块拿到的是「私有导入」。
pub use crate::store::Store;

/// 磁盘真值统计的**条目上限**（BUG-133）。
///
/// 每次 `library_stats()` 都要stat，故必须有界：超大库（十万级条目）下
/// 一次全stat 会让「进面板」变成一次 IO 风暴。超出部分不统计，
/// 并由 `disk_bytes_truncated` **如实上报**，界面标注「已截断」。
const DISK_SCAN_LIMIT: usize = 20_000;

/// 磁盘真值统计的**并发 stat 上限**。
///
/// 无界 `join_all` 会同时打出成千上万个 metadata 请求，把运行时线程池打满
/// 并连带拖慢同进程的其它 IO（播放/缓存都共用它）。32 足以让stat 流水化，
/// 又不至于挤占运行时。
const DISK_SCAN_CONCURRENCY: usize = 32;

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// BUG-1350：同集择优的干净度档位。真源只有 `media_item.watermark_verdict`，
/// 机器不写 verdict；`0 未标` 独立居中，绝不并入干净档，脏版永不淘汰。
pub const CLEAN_TIER_CLEAN: u8 = 0;
pub const CLEAN_TIER_UNKNOWN: u8 = 1;
pub const CLEAN_TIER_DIRTY: u8 = 2;

pub fn clean_source_tier(verdict: i64) -> u8 {
    match verdict {
        1 => CLEAN_TIER_CLEAN,
        2 => CLEAN_TIER_DIRTY,
        _ => CLEAN_TIER_UNKNOWN,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CleanSourceCandidate {
    pub item_id: i64,
    pub verdict: i64,
    pub height: i64,
    pub created_at: i64,
    /// BUG-1393：`media_item.content_type != 'main'`（pt/pv/trailer/special/... 附带内容）。
    /// 正片（false）必须严格优先于附带内容（true）：API 按主条目报 contentType，
    /// 前端 `mainEps` 过滤掉非 main ⇒ 附带内容占主位等于正片集消失（BUG-1172/1393）。
    pub is_extra: bool,
}

/// 正片优先 → 档位升序 → 同档高度降序；created_at / item_id 只做确定性兜底，
/// 不参与「是否更优」判定（相等不切）。
fn clean_source_key(c: &CleanSourceCandidate) -> (u8, u8, i64, i64, i64) {
    (c.is_extra as u8, clean_source_tier(c.verdict), -c.height.max(0), c.created_at, c.item_id)
}

pub fn choose_clean_primary(candidates: &[CleanSourceCandidate]) -> Option<i64> {
    candidates.iter().min_by_key(|c| clean_source_key(c)).map(|c| c.item_id)
}

/// 只有严格更优才切主：正片压过附带内容；同为同类时档位更小（更干净），
/// 或同档 `height` 更高；相等一律不切。
pub fn clean_source_strictly_better(a: &CleanSourceCandidate, b: &CleanSourceCandidate) -> bool {
    if a.is_extra != b.is_extra {
        return !a.is_extra;
    }
    let (ta, tb) = (clean_source_tier(a.verdict), clean_source_tier(b.verdict));
    ta < tb || (ta == tb && a.height.max(0) > b.height.max(0))
}

/// 自动选主：locked=1 整体短路；只在写路径调用；旧主留成备用源（留痕可撤销），
/// 脏版只是排后面，绝不从这里删除。
pub async fn auto_pick_primary_on(conn: &Connection, episode_id: i64) -> libsql::Result<bool> {
    let locked: i64 = match conn
        .query(
            "SELECT COALESCE(primary_locked, 0) FROM media_episode WHERE id = ?1",
            params![episode_id],
        )
        .await?
        .next()
        .await?
    {
        Some(r) => r.get(0)?,
        None => return Ok(false),
    };
    if locked == 1 {
        return Ok(false)
    }

    let stmt = conn
        .prepare(
            "SELECT s.item_id, COALESCE(i.watermark_verdict, 0), COALESCE(i.height, 0), s.created_at,
                    CASE WHEN COALESCE(i.content_type, 'main') != 'main' THEN 1 ELSE 0 END
               FROM (
                 SELECT item_id, 0 AS created_at FROM media_episode WHERE id = ?1
                 UNION ALL
                 SELECT item_id, created_at FROM media_episode_source WHERE episode_id = ?1
               ) s
               JOIN media_item i ON i.id = s.item_id",
        )
        .await?;
    let mut rows = stmt.query(params![episode_id]).await?;
    let mut candidates = Vec::new();
    while let Some(r) = rows.next().await? {
        candidates.push(CleanSourceCandidate {
            item_id: r.get(0)?,
            verdict: r.get(1)?,
            height: r.get(2)?,
            created_at: r.get(3)?,
            is_extra: r.get::<i64>(4)? != 0,
        });
    }
    let current_id: i64 = match conn
        .query(
            "SELECT item_id FROM media_episode WHERE id = ?1",
            params![episode_id],
        )
        .await?
        .next()
        .await?
    {
        Some(r) => r.get(0)?,
        None => return Ok(false),
    };
    let best = candidates
        .iter()
        .find(|c| Some(c.item_id) == choose_clean_primary(&candidates))
        .copied();
    let current = candidates.iter().find(|c| c.item_id == current_id).copied()
        .unwrap_or(CleanSourceCandidate { item_id: current_id, verdict: 0, height: 0, created_at: 0, is_extra: false });
    let Some(best) = best else { return Ok(false) };
    if best.item_id == current_id || !clean_source_strictly_better(&best, &current) {
        return Ok(false)
    }

    conn.execute("BEGIN IMMEDIATE", ()).await?;
    let res = async {
        // 删新主的备用行 → 清旧主在别处的残留挂位 → 旧主转备用 → 主位换新。
        conn.execute(
            "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
            params![episode_id, best.item_id],
        ).await?;
        conn.execute(
            "DELETE FROM media_episode_source WHERE item_id = ?1",
            params![current_id],
        ).await?;
        conn.execute(
            "INSERT INTO media_episode_source (episode_id, item_id, created_at) VALUES (?1, ?2, ?3)",
            params![episode_id, current_id, now_secs()],
        ).await?;
        conn.execute(
            "UPDATE media_episode SET item_id = ?2 WHERE id = ?1",
            params![episode_id, best.item_id],
        ).await?;
        Ok::<(), libsql::Error>(())
    }.await;
    match res {
        Ok(()) => match conn.execute("COMMIT", ()).await {
            Ok(_) => Ok(true),
            Err(e) => { let _ = conn.execute("ROLLBACK", ()).await; Err(e) }
        },
        Err(e) => { let _ = conn.execute("ROLLBACK", ()).await; Err(e) }
    }
}

impl Store {
    /// BUG-1350：写路径重算入口。读路径、列表、对比区一律不许调用。
    pub async fn auto_pick_primary(&self, episode_id: i64) -> libsql::Result<bool> {
        auto_pick_primary_on(&self.conn, episode_id).await
    }

    /// 条目作为主源或备用源出现过的集（verdict/height 变更后的重算范围）。
    pub async fn episode_ids_using_item(&self, item_id: i64) -> libsql::Result<Vec<i64>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT id FROM media_episode WHERE item_id = ?1
                 UNION
                 SELECT episode_id FROM media_episode_source WHERE item_id = ?1",
            )
            .await?;
        let mut rows = stmt.query(params![item_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get(0)?);
        }
        Ok(out)
    }

    /// 标脏 / 改分辨率后，只重算真正引用该条目的集；locked 集由底层短路。
    pub async fn auto_pick_primary_for_item(&self, item_id: i64) -> libsql::Result<usize> {
        let mut picked = 0;
        for ep in self.episode_ids_using_item(item_id).await? {
            if self.auto_pick_primary(ep).await? {
                picked += 1;
            }
        }
        Ok(picked)
    }
}

/// BUG-1124 根源避免：**跨频道剧集实体去重键**（与 `episodic_group_key` 分离）。
///
/// `source_key` 含 `chat_id`，同一内容被 N 个频道入库就建 N 条实体（实测
/// 「有五个姐姐的我」11 条 / 「沉默的羔羊」4 条）。展示标题的变体
/// （emoji / `#话题` / `《》【】` / 营销词 / 集号后缀）让"按标题精确相等"也堵不住。
///
/// 本函数把同一内容的不同 caption 变体收敛到一个可比较的键，判据：
/// 1. 剥**营销/状态词**（连载中 / 原档 / 内群 / 在线观看 / ai短剧 …）—— 它们随每次
///    转发变化，不属于内容身份；
/// 2. 剥**集号段**（第N集 / 第N-M集 / EPN / 第N-M集合集）—— 同一剧不同集必须同键；
/// 3. **保留季号**并规范成 `sN`——第一季与第二季是不同内容，绝不自动并（用户规则
///    「不是说不允许多个同名」的边界）；
/// 4. 只留中文/字母/数字——emoji、括号、话题 `#`、空白、标点全部丢弃。
///
/// 只用标准库字符操作（无 regex 依赖）；调用方须先过 BUG-475 墓碑复核。
pub(crate) fn dedup_series_key(title: &str) -> String {
    const PROMO: &[&str] = &[
        "新剧首更", "抢先更新", "完整剧集", "连载中", "无二次水印", "内群", "原档",
        "首更", "完整版", "高清版", "未删减", "持续更新", "每日更新", "在线观看",
        "野果短剧", "无水原档", "无水", "全系列", "完整剧", "连载", "更新",
        "ai成人短剧", "ai短剧", "成人短剧", "短剧", "成人", "ai短",
    ];
    let mut s = title.trim().to_lowercase();
    for p in PROMO {
        s = s.replace(p, "");
    }
    let chars: Vec<char> = s.chars().collect();
    let mut out: Vec<char> = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        // 集号：第N集 / 第N-M集 / 第N-M集合集 —— 整段丢弃
        if chars[i] == '第' && matches!(chars.get(i + 1), Some(c) if c.is_ascii_digit()) {
            let mut j = i + 1;
            while matches!(chars.get(j), Some(c) if c.is_ascii_digit() || *c == '-') {
                j += 1;
            }
            if matches!(chars.get(j), Some('集') | Some('话')) {
                i = j + 1;
                continue;
            }
        }
        // 集号：EPN / EPN-M / EN（大小写已在 lower 后）；只认数字段，避免剥掉普通单词。
        if chars[i] == 'e' {
            let mut j = i + 1;
            if matches!(chars.get(j), Some('p')) {
                j += 1;
            }
            if matches!(chars.get(j), Some(c) if c.is_ascii_digit()) {
                while matches!(chars.get(j), Some(c) if c.is_ascii_digit() || *c == '-') {
                    j += 1;
                }
                i = j;
                continue;
            }
        }
        // `#话题标签`：整段剥（剧名常在正文与话题里各出现一次，不剥会拼成两遍）。
        // `#数字` 是集号形态（BUG-156），上面已单独处理；这里只处理 `#` 后非数字。
        if chars[i] == '#' && !matches!(chars.get(i + 1), Some(c) if c.is_ascii_digit()) {
            i += 1;
            while matches!(chars.get(i), Some(c) if !c.is_whitespace()) {
                i += 1;
            }
            continue;
        }
        // 季号：第N季 / 第<中文数字>季 —— 规范成 sN，保留内容身份
        if chars[i] == '第' {
            if let Some((digit_end, n)) = season_digit_at(&chars, i + 1) {
                if matches!(chars.get(digit_end), Some('季')) {
                    out.extend(format!("s{n}").chars());
                    i = digit_end + 1;
                    continue;
                }
            }
        }
        if chars[i].is_alphanumeric() {
            out.push(chars[i]);
        }
        i += 1;
    }
    out.into_iter().collect()
}

/// 解析 `第` 之后的季号数字：阿拉伯数字或中文数字，返回 `(结束下标, 数字值)`。
fn season_digit_at(chars: &[char], start: usize) -> Option<(usize, u32)> {
    if matches!(chars.get(start), Some(c) if c.is_ascii_digit()) {
        let mut j = start;
        let mut n: u32 = 0;
        while matches!(chars.get(j), Some(c) if c.is_ascii_digit()) {
            n = n.saturating_mul(10).saturating_add(chars[j].to_digit(10)?);
            j += 1;
        }
        return Some((j, n));
    }
    let cn = |c: char| -> Option<u32> {
        match c {
            '一' => Some(1), '二' => Some(2), '三' => Some(3), '四' => Some(4),
            '五' => Some(5), '六' => Some(6), '七' => Some(7), '八' => Some(8),
            '九' => Some(9), '十' => Some(10), _ => None,
        }
    };
    let n = cn(*chars.get(start)?)?;
    Some((start + 1, n))
}

// ────────────────────────────── DDL ──────────────────────────────

/// 文案切分回填的**一次性**标记键（`app_setting`）。
const ITEM_TEXT_SPLIT_MIG: &str = "mig.item_text_split_v1";

/// 分集文案并入条目的一次性迁移标记（见 [`collapse_episode_text`]）。
const EPISODE_TEXT_MIG: &str = "mig.episode_text_to_item_v1";

/// 「有分集就把 kind 打成 series」这条历史脏徽标纠正的**一次性**标记（`app_setting`）。
///
/// **为什么必须是一次性**（BUG-258）：那条 UPDATE 的原意是纠正 BUG-044 之前
/// 自动成剧写下的混编 `collection/album` 脏徽标，但它本该带的护栏
/// 「且全部分集都是 video/photo」早已恒真 —— 同一份 `migrate()` 建的
/// `trg_media_episode_video_only_*` 触发器已经保证分集只能是 `video`。
/// 于是它的实际语义退化成「**任何有分集的剧集，每次启动都被改回 series**」，
/// 用户的类型选择当场保存成功、重启后被静默撤销（实测真库 45/45 全是 `series`）。
///
/// 护栏既然恒真，就只剩两种选择：删掉（丢掉真实修过的脏徽标）或收成一次性
/// （保留对存量库的纠正，且**只**纠正一次）。这里选后者 —— 与
/// [`ITEM_TEXT_SPLIT_MIG`] / [`EPISODE_TEXT_MIG`] 同一套 `app_setting` 机制。
const SERIES_KIND_NORMALIZE_MIG: &str = "mig.series_kind_normalize_v1";

/// 「title 存了落盘原始文件名」存量行的**一次性**回填标记（`app_setting`，BUG-256）。
const RAW_TITLE_BACKFILL_MIG: &str = "mig.raw_title_backfill_v1";
/// 一次性回填标记：被崩解的组级标题追回（BUG-571）。
const GROUP_TITLE_RESTORE_MIG: &str = "mig.group_title_restore_v1";
/// 一次性回填标记 v2：按 ingest 优先级重放命名规则（BUG-571 活体对拍后补）。
const GROUP_TITLE_RESTORE_MIG_V2: &str = "mig.group_title_restore_v2";
/// 一次性回填标记 v3：同 v2 重放，但收敛到 `clean_title` **精确形态**
/// （用户 2026-10-30 拍板：标题统一净化样式，不再保留《》/⭐ 等装饰原貌）。
const GROUP_TITLE_RESTORE_MIG_V3: &str = "mig.group_title_restore_v3";

/// 一次性回填标记 v4：**组内标题逐字重复**的条目改用自身文件名（BUG-624）。
///
/// 与 v1~v3 的区别：那三版都往「组 caption 首行」收敛（组数据逐条落地），
/// 但组 caption 若只有范围（`妈妈我爱你 EP1-10`）就会把 10 集写成同一标题。
/// v4 在 v3 之后跑，只修「重复」的部分。
const GROUP_TITLE_SPLIT_MIG: &str = "mig.group_title_split_v4";

/// 分集介绍继承剧集介绍的**一次性**回填标记（`app_setting`，BUG-281）。
///
/// 与 [`ITEM_TEXT_SPLIT_MIG`] / [`RAW_TITLE_BACKFILL_MIG`] 同一套机制：存量库
/// 修一次即收口，此后用户的显式清空（BUG-054 三态）不被反复复活。
const EPISODE_DESC_INHERIT_MIG: &str = "mig.episode_desc_inherit_v1";

/// `album_group` 存量回填的一次性标记（`app_setting`，M4）。
///
/// 没有这个标记时，旧 SQL 每次启动都把 `media_item.ref` 拼成字符串，
/// 再对 127266 行 `media_message` 做两次相关全表扫；库副本实测空转 17139.7ms。
/// 首次迁移可慢，warm 启动必须靠这个标记跳过。
const ALBUM_GROUP_BACKFILL_MIG: &str = "mig.album_group_backfill_v1";

/// 迁移子阶段的预算（毫秒）。只用于 SLOW 可观测信号，不改控制流。
const BOOT_STAGE_BUDGETS: &[(&str, u64)] = &[
    ("core_ddl", 200),
    ("album_group_backfill", 200),
    ("dims_backfill", 200),
    ("legacy_alter_chain", 200),
    ("media_migrate_rebuild", 200),
    ("marker_backfills", 200),
];

fn boot_stage_budget_ms(stage: &str) -> u64 {
    BOOT_STAGE_BUDGETS
        .iter()
        .find(|(name, _)| *name == stage)
        .map(|(_, ms)| *ms)
        .unwrap_or(200)
}

/// 打一个迁移子阶段。SLOW 只留痕，不吞掉成功启动。
fn boot_migrate_stage(stage: &str, started: Instant, detail: String) -> u64 {
    let actual_ms = started.elapsed().as_millis() as u64;
    let budget_ms = boot_stage_budget_ms(stage);
    eprintln!(
        "[store][boot][stage] stage={stage} elapsed_ms={actual_ms} budget_ms={budget_ms} baseline=migrate {detail}"
    );
    if actual_ms > budget_ms {
        eprintln!(
            "[store][boot][SLOW] stage={stage} actual_ms={actual_ms} budget_ms={budget_ms} baseline=migrate"
        );
    }
    actual_ms
}

/// `media_series.kind` 的**合法取值全集**。
///
/// 前端下拉（`SeriesEditPanel` 的 `KINDS`）与后端校验共用这一份定义，
/// 避免「界面给得出、接口收不了」的漂移。
pub const SERIES_KINDS: [&str; 3] = ["series", "collection", "album"];

/// `kind` 是否是合法枚举值（大小写敏感 —— 列值与前端 `KINDS` 逐字对应）。
pub fn is_valid_series_kind(kind: &str) -> bool {
    SERIES_KINDS.contains(&kind)
}

/// 求某条 TG 引用（`"<chat_id>:<message_id>"`）在流水表里的原始 caption。
///
/// 回填优先用它而不是 `title`：流水里的 caption 是最全的原文，
/// 而 `title` 只是当年某次写入的产物（可能已被截断）。
async fn caption_of_ref(conn: &Connection, ref_key: &str) -> libsql::Result<Option<String>> {
    let Some((chat, msg)) = ref_key.split_once(':') else {
        return Ok(None);
    };
    let (Ok(chat_id), Ok(message_id)) = (chat.trim().parse::<i64>(), msg.trim().parse::<i64>())
    else {
        return Ok(None);
    };
    let stmt = conn
        .prepare("SELECT caption FROM media_message WHERE channel_id = ?1 AND message_id = ?2")
        .await?;
    let mut rows = stmt.query(params![chat_id, message_id]).await?;
    match rows.next().await? {
        Some(r) => {
            let c: Option<String> = r.get(0)?;
            Ok(c.filter(|c| !c.trim().is_empty()))
        }
        None => Ok(None),
    }
}

/// 一次性回填：把历史上塞进 `title` 的整段 caption 切成「标题 + 介绍」。
///
/// **为什么必须回填**：写入路径（`routes::import_cached_file` / `import_photo_item`）
/// 已经改用 [`split_caption`]，但那只救新数据。老行的 `title` 是整段原文
/// （标题行 + 正文 + 标签行），用户在媒体库与播放页看到的还是那一大坨 ——
/// 而同一条消息自动成剧后的剧集详情页却标题干净、介绍完整，正是
/// 「剧集正确、视频错误」的来源。数据不修，代码修得再对也看不见。
///
/// **规则**（保守，宁少动不多动）：
/// - 标题：**只重切 `title` 里含换行的行**（那是整段原文的结构特征）；
///   已经切干净的行保留原值，用户手改过的标题不会被覆盖；
/// - 介绍：**只补空位**，已有值一律不动（用户可能编辑或刻意清空过）；
/// - 原文优先取 `media_message.caption`，缺失时退化为用 `title` 自身切分。
///
/// **一次性的理由**：「补空位」这一半若每次启动都跑，用户**主动清空**的介绍
/// 会被重新填回来 —— 那就成了无法表达的「我不要这段介绍」。故用标记键收口。
async fn backfill_item_text(conn: &Connection) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![ITEM_TEXT_SPLIT_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok(0);
    }

    let candidates = {
        let stmt = conn
            .prepare(
                "SELECT id, source, ref, title, description FROM media_item
                  WHERE instr(title, char(10)) > 0 OR description IS NULL",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out: Vec<(i64, String, String, String, Option<String>)> = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));
        }
        out
    };

    let mut fixed = 0usize;
    for (id, source, ref_key, cur_title, cur_desc) in candidates {
        let blob = cur_title.contains('\n');
        let text = if source == "tg" {
            caption_of_ref(conn, &ref_key)
                .await?
                .unwrap_or_else(|| cur_title.clone())
        } else {
            cur_title.clone()
        };
        let (t, d) = split_caption(&text);
        let next_title = if blob {
            // 首行为空（split_caption 返回 None）时保留原值，绝不写空标题。
            t.unwrap_or_else(|| cur_title.clone())
        } else {
            cur_title.clone()
        };
        let next_desc = match cur_desc.clone().filter(|s| !s.trim().is_empty()) {
            Some(v) => Some(v),
            None => d,
        };
        if next_title == cur_title && next_desc == cur_desc {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET title = ?1, description = ?2 WHERE id = ?3",
            params![next_title, next_desc, id],
        )
        .await?;
        fixed += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![ITEM_TEXT_SPLIT_MIG],
    )
    .await?;
    Ok(fixed)
}

/// 一次性迁移：把分集行上的内容文案搬回条目，并腾空死列。
///
/// 背景：`media_episode` 曾有 `title` / `description` 两列，与 `media_item` 的同名列
/// 承载同一份文案，且由不同路径写入（编辑面板写分集、卡片编辑写条目、归档各写一份）。
/// 于是「剧集里的视频」和「媒体库里的同一个视频」可以显示不同名字、介绍一边有一边空。
/// 现在分集只表示**位置**，内容文案唯一归属条目，因此：
///
///   1. 条目介绍为空、分集有 → **填充进条目**（用户报的「介绍没填充进视频」正是这一格）；
///   2. 清空 `media_episode.title` / `description` —— 让「第二份副本」在数据上不可表达，
///      否则以后任何一次误读都会把分歧重新引回来。
///
/// 两列都有值时**以条目为准**（条目才是内容），并把分歧条数回报出来供日志留痕。
/// 用标记键收口：这是一次性搬运，不能每次启动都跑（否则用户清空过的介绍会被重新填回）。
async fn collapse_episode_text(conn: &Connection) -> libsql::Result<(usize, usize)> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![EPISODE_TEXT_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok((0, 0));
    }

    // 1) 条目介绍为空、分集有 → 搬运。
    //    只搬介绍：标题这一列在条目上是 NOT NULL（永远有值），而分集上的标题一直只是
    //    条目标题的快照（合并路径写的就是 `item_title.or(ep_title)`、其它路径一律不写），
    //    所以「分集标题优先」没有依据，条目才是内容的名字。
    let filled = conn
        .execute(
            "UPDATE media_item SET
               description = (SELECT e.description FROM media_episode e
                               WHERE e.item_id = media_item.id
                                 AND COALESCE(e.description, '') <> '' LIMIT 1)
             WHERE COALESCE(description, '') = ''
               AND EXISTS (SELECT 1 FROM media_episode e
                            WHERE e.item_id = media_item.id
                              AND COALESCE(e.description, '') <> '')",
            (),
        )
        .await?;

    // 2) 两列都有值且不等 → 条目胜出，如实计数（留痕，不静默）。
    let diverged = {
        let stmt = conn
            .prepare(
                "SELECT COUNT(*) FROM media_episode e JOIN media_item i ON i.id = e.item_id
                  WHERE COALESCE(e.description, '') <> '' AND COALESCE(i.description, '') <> ''
                    AND e.description <> i.description",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        match rows.next().await? {
            Some(r) => r.get::<i64>(0)? as usize,
            None => 0,
        }
    };

    // 3) 腾空死列：此后没有任何读写路径会碰它们。
    conn.execute("UPDATE media_episode SET title = NULL, description = NULL", ())
        .await?;

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![EPISODE_TEXT_MIG],
    )
    .await?;
    Ok((filled as usize, diverged))
}

/// **一次性**归一历史脏徽标：把「有分集」的剧集类型纠正为 `'series'`（BUG-044 残留）。
///
/// 返回被纠正的行数（首次启动通常 > 0，之后恒为 0）。
///
/// ## 为什么是「一次性」而不是每次启动都跑
///
/// 这条 UPDATE 自 BUG-044 起就挂在 `migrate()` 里，而 `migrate()` 由
/// `Store::open` **无条件**调用。它的护栏「且全部分集都是 video」在
/// BUG-044（2026-10-15 回归修复后）已经**恒真** —— 同一份 `migrate()`
/// 建的 `trg_media_episode_video_only_ins/_upd` 触发器
/// （`media.rs` 的 `BUG-044 规则级不变量`）保证任何分集条目必属 `video`。
/// 于是实际语义退化为：
///
/// > **任何有分集的剧集，每次启动都被强制改成 `'series'`。**
///
/// 用户在编辑面板把类型改成「合集 / 图集」，保存当场成功，重启后变回「剧集」，
/// 没有任何提示（BUG-258 实测真库 `kind` 45/45 全是 `series`）。三个下拉选项里
/// 有两个**永远不可达** —— 这正是用户报的「类型…其中一个是空的」。
///
/// 它当年确实修过真实的脏徽标（老自动成剧把相册整组编成剧集却标成「相集」），
/// **不建议直接删掉**：那会让存量库的历史脏徽标永远留在界面上。故用
/// [`SERIES_KIND_NORMALIZE_MIG`] 收口 —— 对存量库纠正一次（那正是它该做的），
/// 此后用户的每一次选择都被尊重。
///
/// 守卫语义不变（`kind IS NOT 'series'` + 有分集 + 分集全 video/photo），
/// 所以**无分集**剧集与混入非法分集（已被上面删掉）的剧集都不受影响。
///
/// 返回 0 表示「本次未纠正任何行」——既可能是标记已存在（第二次及以后的启动），
/// 也可能库里本来就干净。调用方不得据此区分这两种情况。
async fn normalize_series_kind_once(conn: &Connection) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![SERIES_KIND_NORMALIZE_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok(0);
    }

    // 守卫与原语句逐字一致：只是从「每次启动」变成「只此一次」。
    let fixed = conn
        .execute(
            "UPDATE media_series SET kind = 'series'
              WHERE kind IS NOT 'series'
                AND EXISTS (SELECT 1 FROM media_episode e WHERE e.series_id = media_series.id)
                AND NOT EXISTS (
                    SELECT 1 FROM media_episode e JOIN media_item i ON i.id = e.item_id
                     WHERE e.series_id = media_series.id AND i.kind NOT IN ('video','photo'))",
            (),
        )
        .await?;

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![SERIES_KIND_NORMALIZE_MIG],
    )
    .await?;
    Ok(fixed as usize)
}

/// 判定 `title` 是否为下载器落盘的原始文件名形态（BUG-256）。
///
/// 与前端 `isRawFileName`（`tauri-shell/src/lib/tgmedia.ts:60`，`/^[a-z]+--\d+_\d+/i`）
/// 同规则的 Rust 侧等价实现。手写而不用 `regex` crate：只此一处使用，
/// 为它引一整个依赖不值得。
fn is_raw_file_title(title: &str) -> bool {
    let t = title.trim();
    let Some((head, rest)) = t.split_once("--") else {
        return false;
    };
    // 头段：非空、全 ASCII 字母（`[a-z]+`，大小写不敏感）。
    if head.is_empty() || !head.bytes().all(|b| b.is_ascii_alphabetic()) {
        return false;
    }
    // 尾段：`\d+_\d+` 前缀（`\d` 与 JS 正则一致，仅 ASCII 数字）。
    let bytes = rest.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i >= bytes.len() || bytes[i] != b'_' {
        return false;
    }
    i += 1;
    i < bytes.len() && bytes[i].is_ascii_digit()
}

/// 一次性回填（BUG-256）：把**存量**「title = 落盘原始文件名」的 TG 条目纠正为
/// `media_message.caption` 的首行，返回实际回填的条数。
///
/// ## 为什么必须是回填，而不是改写入逻辑
///
/// BUG-154 之前，`import_cached_file` 在无 caption 时拿落盘文件名当标题写库
/// （`doc--<chat>_<msg>` 这类）；而 [`upsert_media_item`] 写的是
/// `title = COALESCE(NULLIF(excluded.title,''), media_item.title)` ——
/// **空串永远不覆盖旧值**。所以这些存量行改写入逻辑救不回来（重新缓存也不会被
/// 修正），只能一次性回填，或在展示层兜底。这里做前者，展示层兜底（前端
/// `isRawFileName` 守卫）同时存在，两道防线互不依赖。
///
/// ## 规则（保守，宁少动不多动）
///
/// - 只动 `source='tg'` 且 `title` 命中 [`is_raw_file_title`] 的行，其余一律不碰；
/// - 新标题取 `media_message.caption` **首行**（trim 后非空才写，绝不写空标题）；
/// - caption 缺失/为空的行**如实跳过**（不可恢复），不计入回填数；
///   受影响 id 由 BUG-256 文档登记的取数 SQL 交代，不静默、不编造。
///
/// ## 为什么是一次性
///
/// 回填后行不再命中原始文件名形态，重跑天然幂等；但「命中且 caption 恰好非空」
/// 的窗口是开放的（理论上未来还可能写入这种行），而写入路径已由 BUG-154 修正
/// 为「无 caption ⇒ title 取空串」，不该再产生脏行 —— 用标记键收口，
/// 语义与 [`ITEM_TEXT_SPLIT_MIG`] 一致：迁移只负责**存量**。
async fn backfill_raw_file_titles(conn: &Connection) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![RAW_TITLE_BACKFILL_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok(0);
    }

    // 粗筛缩小扫描面（LIKE 里 `-` 是字面量），精确判定在 Rust 侧做。
    let candidates = {
        let stmt = conn
            .prepare(
                "SELECT id, ref, title FROM media_item
                  WHERE source = 'tg' AND title LIKE '%--%'",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out: Vec<(i64, String, String)> = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?));
        }
        out
    };

    let mut fixed = 0usize;
    for (id, ref_key, title) in candidates {
        if !is_raw_file_title(&title) {
            continue;
        }
        let Some(text) = caption_of_ref(conn, &ref_key).await? else {
            continue; // 流水里没有原文：不可恢复，如实跳过（不计入回填数）
        };
        // 首行、trim；空行不写 —— 宁留原始文件名（展示层有守卫兜底）也不写空标题。
        let first = text.lines().next().map(str::trim).unwrap_or("");
        if first.is_empty() {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET title = ?1 WHERE id = ?2",
            params![first, id],
        )
        .await?;
        fixed += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![RAW_TITLE_BACKFILL_MIG],
    )
    .await?;
    Ok(fixed)
}

/// 一次性回填（BUG-281）：**自己的 caption 没有正文**的分集，继承所属剧集的介绍
/// （`media_series.description`）。
///
/// ## 为什么必须回填
///
/// BUG-281 之前 `routes::register_media_item_t0` 只取「该消息自己的 caption」，
/// 而相册组的 caption 在 TG 上通常只挂在**一条**消息上（实测组 3373-3380 只有
/// 3378 有）⇒ 实测 149 个分集里 118 个介绍全空，只有带 caption 的那条有，
/// 剧集级介绍却几乎总有值。写入路径的修复（组级正文分发）只救新数据，
/// 存量行必须回填 —— 与 [`backfill_item_text`] 同一条理由。
///
/// ## 规则（保守，宁少动不多动）
///
/// - 只动 `source='tg'` 且**是分集**（JOIN `media_episode`）、介绍为 NULL/空白的条目；
/// - 来源 = 所属剧集的 `media_series.description`（trim 后非空才填，绝不写空介绍）；
/// - 已有介绍的条目一律不动（用户编辑过的值不被覆盖 —— BUG-054 三态契约）。
///   ⚠ 已知边界：「用户显式清空」与「从未设置」在 DB 里都塌缩成 NULL，无持久区分信号，
///   故**这一次**回填会把历史清空行一并补上；标记键保证的是**此后**每一次清空都被尊重
///   （重跑不再发生）。若要「清空永不被填回」需 schema 外新信号，见 BUG-281 档。
///
/// ## 为什么是一次性
///
/// 「补空位」若每次启动都跑，用户**主动清空**的介绍会被重新填回 ——
/// 「我不要这段介绍」就成了无法表达的意图。故用 [`EPISODE_DESC_INHERIT_MIG`]
/// 标记键收口：存量库修一次，此后每一次清空都被尊重（与既有测试
/// `backfill_runs_once_so_cleared_description_stays_cleared` 同一契约）。
///
/// ## 返回值
///
/// `(回填条数, 每剧集回填数)`：每一条回填都追得到来源剧集（BUG-281 判据 5
/// 禁止不可追溯的回填），调用方原样记入启动日志。
async fn backfill_episode_desc_inherit(conn: &Connection) -> libsql::Result<(usize, Vec<(i64, usize)>)> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![EPISODE_DESC_INHERIT_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok((0, Vec::new()));
    }

    let candidates = {
        let stmt = conn
            .prepare(
                "SELECT i.id, s.id, s.description
                   FROM media_item i
                   JOIN media_episode e ON e.item_id = i.id
                   JOIN media_series s ON s.id = e.series_id
                  WHERE i.source = 'tg'
                    AND (i.description IS NULL OR TRIM(i.description) = '')
                    AND s.description IS NOT NULL AND TRIM(s.description) <> ''",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out: Vec<(i64, i64, String)> = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?));
        }
        out
    };

    let mut filled = 0usize;
    // 同一条目理论上可出现在多个剧集里（`media_episode` 不强制 item_id 唯一）——
    // 按条目去重、首条来源胜出，避免一次回填被重复计数/重复写入。
    let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();
    let mut per_series: std::collections::BTreeMap<i64, usize> = std::collections::BTreeMap::new();
    for (item_id, series_id, desc) in candidates {
        if !seen.insert(item_id) {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET description = ?1 WHERE id = ?2",
            params![desc, item_id],
        )
        .await?;
        filled += 1;
        *per_series.entry(series_id).or_insert(0) += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![EPISODE_DESC_INHERIT_MIG],
    )
    .await?;
    Ok((filled, per_series.into_iter().collect()))
}

/// 一次性回填（BUG-571）：把被压成「筛选词 / 剧名额」的条目标题，从**组内 caption
/// 首行**追回。
///
/// ## 为什么必须回填
///
/// BUG-571 之前，写入路径把组内 caption 的首行解构丢弃（只留正文），组内 N-1 条
/// 视频的标题落到下一档兜底：筛选入库 ⇒ 筛选词（全组同一个词），非筛选 ⇒ 空标题。
/// 实测生产库：剧集 968《妈妈我爱你》10 条里 9 条标题是筛选词「妈妈我爱你」，
/// 真正的组数据「妈妈我爱你 EP1-10」只在第 1 条。写入路径改了只救新数据，
/// 存量「之前的视频相当于全挂」必须回填 —— 与 [`backfill_item_text`] 同一条理由。
///
/// ## 判据（只在现有标题是**更弱的事实**时动手）
///
/// 组 caption 首行 `G` 是更强的原始事实，现有标题 `cur` 若与它构成下列任一关系，
/// 说明它是被崩解出来的派生品 ⇒ 用 `G` 覆盖：
///
/// - `cur` 为空/纯空白；
/// - `loose(cur)` 是 `loose(G)` 的**真前缀**（筛选词通常是剧名，用户敲的就是开头几个字）；
/// - `loose(cur)` == `loose(normalized_series_name(G))`（被剥成纯粹的剧名额）。
///
/// `loose` = 去掉一切非字母数字字符并折叠空白（去 `《》·⭐` 等装饰，只留内容骨架），
/// 否则同一份原文的两个形态（如 `《为母则淫》` 与 `为母则淫`）比不出来。
///
/// ## 边界
///
/// 用户**手改过**的标题若恰好也是组首行的弱派生，会被这一次改写回去 —— 概率极低
/// 且可肉眼复核；标记键收口保证这不是每次启动都在发生的行为，
/// 而「跑过一次之后」用户改的名字不会再被追回（与 BUG-281 回填同一契约）。
async fn restore_group_titles(conn: &Connection) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn
        .prepare("SELECT 1 FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![GROUP_TITLE_RESTORE_MIG]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok(0);
    }

    // ① 组 → 组内 caption（同一组可能多条非空，取消息号最小的那条，确定性）。
    let mut caps: std::collections::HashMap<(i64, i64), String> = std::collections::HashMap::new();
    {
        let stmt = conn
            .prepare(
                "SELECT channel_id, group_id, caption FROM media_message
                  WHERE group_id IS NOT NULL AND COALESCE(TRIM(caption), '') <> ''
                  ORDER BY message_id",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            let chat: i64 = r.get(0)?;
            let group: i64 = r.get(1)?;
            let cap: String = r.get(2)?;
            caps.entry((chat, group)).or_insert(cap);
        }
    }
    if caps.is_empty() {
        conn.execute(
            "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
            params![GROUP_TITLE_RESTORE_MIG],
        )
        .await?;
        return Ok(0);
    }

    // ② 每条 TG 条目 → 它所属组的 caption 首行。
    let candidates = {
        let stmt = conn
            .prepare(
                "SELECT i.id, i.title, m.channel_id, m.group_id
                   FROM media_item i
                   JOIN media_message m
                     ON (CAST(m.channel_id AS TEXT) || ':' || CAST(m.message_id AS TEXT)) = i.ref
                  WHERE i.source = 'tg' AND m.group_id IS NOT NULL",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out: Vec<(i64, String, i64, i64)> = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?));
        }
        out
    };

    let mut restored = 0usize;
    for (id, cur, chat, group) in candidates {
        let Some(cap) = caps.get(&(chat, group)) else {
            continue;
        };
        let Some(first_line) = split_caption(cap).0 else {
            continue;
        };
        let target = crate::routes::clean_title(&first_line);
        if target.trim().is_empty() {
            continue;
        }
        let g = loose_text(&target);
        let c = loose_text(&cur);
        let weaker = c.is_empty()
            // 真前缀：`妈妈我爱你` ⊂ `妈妈我爱你 EP1-10`（筛选词 / 被剥剩的剧名）
            || (!c.is_empty() && c != g && g.starts_with(&c))
            // 剥号后与剧名额同形：`《为母则淫》…` ⇒ `为母则淫`
            || (!c.is_empty() && c == loose_text(&crate::routes::normalized_series_name(&first_line)));
        if !weaker {
            continue;
        }
        if cur == target {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET title = ?1 WHERE id = ?2",
            params![target, id],
        )
        .await?;
        restored += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![GROUP_TITLE_RESTORE_MIG],
    )
    .await?;
    Ok(restored)
}

/// BUG-571 v2：**重放 ingest 命名规则**（[`crate::routes::item_title_from_facts`]
/// 的优先级），不再发明启发式。
///
/// v1 的「weaker」判据只追回被压短的标题，活体对拍（`verify_bug571_group_titles.py`，
/// 3/7 通过）揭出三类漏网：
///   ① `TG 图片 #N` / 文件名兜底标题在组有 caption 时不算「弱」——ingest 里组
///      caption 排在两者之前，迁移却不敢动它们（`9月16日(9)` 这类文件名残留）；
///   ② 组首行整行是 emoji/标签时 `clean_title` 产出空，v1 当场 `continue`，成员
///      标题维持兜底值；
///   ③ 自身 caption 与组 caption 的优先级没有分开（ingest 是 own > group）。
///
/// v2 对每条成员**重算**今天的 ingest 应得标题：own caption 首行 → 组 caption
/// 首行（组内首个非空，按 `message_id` 定序）→ 保留现值（`title_hint` /
/// `photo_fallback` 的原始输入已不可重建）。现值与目标同串或宽松同形
/// （只差空白/标点形态）则跳过，避免无信息增益的写放大。
///
/// 一次性语义与 v1 相同：标记键收口，跑过之后用户的改名不再被追回。
async fn restore_group_titles_v2(conn: &Connection) -> libsql::Result<usize> {
    restore_group_titles_replay(conn, GROUP_TITLE_RESTORE_MIG_V2, false).await
}

/// v3（用户 2026-10-30 拍板「需要统一净化样式」）：与 v2 同一条重放，但**去掉
/// 宽松同形跳过**——`《为母则淫》 第1-2集 … ⭐⭐⭐` 这类装饰原貌在宽松比较下
/// 与清洗目标「信息相同」而存活，样式却与新入库条目（恒为 `clean_title` 形态）
/// 不一致。v3 把有来源的成员标题一律收敛到精确清洗形态。
async fn restore_group_titles_v3(conn: &Connection) -> libsql::Result<usize> {
    restore_group_titles_replay(conn, GROUP_TITLE_RESTORE_MIG_V3, true).await
}

/// v4（BUG-624）：**组内标题逐字重复**的条目改用自己的文件名。
///
/// 实证（用户 2026-10-31 第 9 条）：剧集「妈妈我爱你」10 集的 caption 全是
/// `妈妈我爱你 EP1-10`（组数据，只有范围没有集号），v2/v3 按「组 caption 首行」
/// 回填 ⇒ 10 条标题逐字相同，界面上无法区分是哪一集。文件名却是条目自身的事实
/// （`2048真实故事改编 - 妈妈我爱你 第1集 - AI短剧.mp4` … `第10集`）。
///
/// 只动「同组内标题逐字重复」的行：
/// - 用户手工改过的、或本来就能区分的标题不碰（那是人的事实）；
/// - 生成的新标题若与组内已有标题撞车，也跳过（绝不制造新的重复）。
///
/// 一次性语义与前几版相同：`app_setting` 标记收口，跑过之后用户的改名不再被追回。
async fn split_duplicate_group_titles(conn: &Connection) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    {
        let stmt = conn.prepare("SELECT 1 FROM app_setting WHERE key = ?1").await?;
        let mut rows = stmt.query(params![GROUP_TITLE_SPLIT_MIG]).await?;
        let already = rows.next().await?.is_some();
        drop(rows);
        if already {
            return Ok(0);
        }
    }

    // (chat, group, title) → 出现次数。>1 就是「组标题被逐条复制」的形态。
    let mut seen: std::collections::HashMap<(i64, i64, String), usize> = Default::default();
    // 候选行：(item_id, 当前 title, chat, group, file_name)
    let mut candidates: Vec<(i64, String, i64, i64, String)> = Vec::new();
    {
        let stmt = conn
            .prepare(
                "SELECT i.id, i.title, m.channel_id, m.group_id, m.file_name
                   FROM media_item i
                   JOIN media_message m
                     ON (CAST(m.channel_id AS TEXT) || ':' || CAST(m.message_id AS TEXT)) = i.ref
                  WHERE i.source = 'tg'
                    AND m.group_id IS NOT NULL
                    AND COALESCE(TRIM(m.file_name), '') <> ''",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let title: String = r.get(1)?;
            let chat: i64 = r.get(2)?;
            let group: i64 = r.get(3)?;
            let file_name: String = r.get(4)?;
            *seen.entry((chat, group, title.clone())).or_insert(0) += 1;
            candidates.push((id, title, chat, group, file_name));
        }
    }

    let mut restored = 0usize;
    // 已用新标题登记，防止两条生成出同一个名字。
    let mut used: std::collections::HashSet<(i64, i64, String)> = Default::default();
    for (id, title, chat, group, file_name) in candidates {
        if seen.get(&(chat, group, title.clone())).copied().unwrap_or(0) < 2 {
            continue; // 本就能区分，不碰
        }
        let Some(raw) = crate::routes::file_name_title(&file_name) else {
            continue;
        };
        let target = crate::routes::clean_title(&raw);
        if target.trim().is_empty() || target == title {
            continue;
        }
        let key = (chat, group, target.clone());
        // 新名字与组内**别人的现有标题**或**已生成的新标题**撞车 ⇒ 跳过。
        if seen.contains_key(&key) || !used.insert(key) {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET title = ?1 WHERE id = ?2",
            params![target, id],
        )
        .await?;
        restored += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![GROUP_TITLE_SPLIT_MIG],
    )
    .await?;
    Ok(restored)
}

/// v2/v3 共用内核：按 ingest 优先级重放条目标题。
///
/// `enforce_exact`：v2 = false（宽松同形跳过，最小写放大）；v3 = true（精确收敛，
/// 统一净化样式）。仅跳过与目标**逐字节相同**的行。
async fn restore_group_titles_replay(
    conn: &Connection,
    marker: &str,
    enforce_exact: bool,
) -> libsql::Result<usize> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    )
    .await?;
    let stmt = conn.prepare("SELECT 1 FROM app_setting WHERE key = ?1").await?;
    let mut rows = stmt.query(params![marker]).await?;
    let already = rows.next().await?.is_some();
    drop(rows);
    if already {
        return Ok(0);
    }

    // 组 → 组内首个非空 caption（按 message_id 定序，确定性）。
    let mut caps: std::collections::HashMap<(i64, i64), String> = Default::default();
    {
        let stmt = conn
            .prepare(
                "SELECT channel_id, group_id, caption FROM media_message
                  WHERE group_id IS NOT NULL AND COALESCE(TRIM(caption), '') <> ''
                  ORDER BY message_id",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            let chat: i64 = r.get(0)?;
            let group: i64 = r.get(1)?;
            let cap: String = r.get(2)?;
            caps.entry((chat, group)).or_insert(cap);
        }
    }

    let candidates = {
        let stmt = conn
            .prepare(
                "SELECT i.id, i.title, m.channel_id, m.group_id, m.caption
                   FROM media_item i
                   JOIN media_message m
                     ON (CAST(m.channel_id AS TEXT) || ':' || CAST(m.message_id AS TEXT)) = i.ref
                  WHERE i.source = 'tg' AND m.group_id IS NOT NULL",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out: Vec<(i64, String, i64, i64, Option<String>)> = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));
        }
        out
    };

    let mut restored = 0usize;
    for (id, cur, chat, group, own) in candidates {
        // ingest 优先级：own caption → group caption。
        let src = own
            .filter(|c| !c.trim().is_empty())
            .or_else(|| caps.get(&(chat, group)).cloned());
        let Some(cap) = src else {
            continue;
        };
        let Some(first_line) = split_caption(&cap).0 else {
            continue;
        };
        let target = crate::routes::clean_title(&first_line);
        if target.trim().is_empty() || cur == target {
            continue;
        }
        if !enforce_exact && loose_text(&cur) == loose_text(&target) {
            continue;
        }
        conn.execute(
            "UPDATE media_item SET title = ?1 WHERE id = ?2",
            params![target, id],
        )
        .await?;
        restored += 1;
    }

    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![marker],
    )
    .await?;
    Ok(restored)
}

/// 内容骨架比较用的「宽松形态」：只留字母数字（含 CJK），折叠空白并小写。
///
/// 同一份组数据在库里可能已经是两种形态（`《为母则淫》` / `为母则淫`、`妈妈我爱你
/// EP1-10` / `妈妈我爱你`），逐字节比判不出「后者是前者的派生」。
fn loose_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch.is_alphanumeric() {
            out.extend(ch.to_lowercase());
        } else if ch.is_whitespace() {
            out.push(' ');
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// BUG-292/297（D22-A④）：`media_episode` 的 `UNIQUE(item_id)` 上线前，先收敛存量**双认领**。
///
/// 同一 `media_item` 被两条 `media_episode` 同时认领（实测生产库 3→5 对重复剧集）时，
/// 直接加唯一索引会失败。收敛规则（确定性、不丢条目、不删用户数据）：
///
/// - **主认领** = `series_id` 最小、其次 `episode_no` 最小、再次 `id` 最小的那一条；
/// - 其余认领：条目是 `video` ⇒ 降级为**备用源** `media_episode_source`（同槽多源，
///   BUG-284 语义，`INSERT OR IGNORE` 幂等）；否则（`photo`）⇒ 直接删除该认领
///   （图片是浏览位，走 `media_episode_image`，不需要独立槽位）；
/// - 因收敛而**清空**的剧集（0 分集且 0 挂图、且是自动剧集 `source_key IS NOT NULL`）
///   ⇒ 删除（双挂收敛为单挂 —— BUG-292 的「重复剧集 → 0」）；**手工剧集不动**
///   （`source_key IS NULL` 的用户自建剧集即便暂时空着也不删）。
///
/// **幂等**：加索引后不可能再有重复，重复跑是空操作（`dup_ids` 为空即早退）。
/// BUG-113：把 `media_message.width/height` 回填到 `media_item`（只补空，幂等）。
///
/// 为什么是「逐条点查」而不是一条 `UPDATE ... SET x = (SELECT ...)`：
/// 后者在 libsql 上**静默匹配 0 行**（同一表达式写成 JOIN 能命中 34 行）——
/// 迁移「跑成功但什么都没做」比报错更难发现，实测栽过一次。逐条点查慢一点，
/// 但每一步都有可观测的计数，回填条数会写进启动日志。
///
/// 身份是 `ref = "<channel>:<message>"`（`media_item.ref` 的既定形状，channel 为负数，
/// 故从右切 `:` 解析）。解析不出来 / 消息没有尺寸 ⇒ 跳过，不算失败。
async fn backfill_item_dims_from_messages(conn: &Connection) -> libsql::Result<u64> {
    let pending = {
        let stmt = conn
            .prepare(
                "SELECT id, ref FROM media_item
                  WHERE source = 'tg' AND (width IS NULL OR height IS NULL)",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut v: Vec<(i64, String)> = Vec::new();
        while let Some(r) = rows.next().await? {
            v.push((r.get(0)?, r.get(1)?));
        }
        v
    };
    if pending.is_empty() {
        return Ok(0);
    }
    let dims_stmt = conn
        .prepare(
            "SELECT width, height FROM media_message
              WHERE channel_id = ?1 AND message_id = ?2",
        )
        .await?;
    let mut filled = 0u64;
    for (id, ref_key) in pending {
        let Some((ch, msg)) = ref_key.rsplit_once(':') else {
            continue;
        };
        let (Ok(ch_id), Ok(msg_id)) = (ch.parse::<i64>(), msg.parse::<i64>()) else {
            continue;
        };
        let mut rows = dims_stmt.query(params![ch_id, msg_id]).await?;
        let Some(r) = rows.next().await? else {
            continue;
        };
        let w: Option<i64> = r.get(0)?;
        let h: Option<i64> = r.get(1)?;
        if w.is_none() && h.is_none() {
            continue;
        }
        conn.execute(
            "UPDATE media_item
                SET width  = COALESCE(width, ?2),
                    height = COALESCE(height, ?3)
              WHERE id = ?1",
            params![id, w, h],
        )
        .await?;
        filled += 1;
    }
    Ok(filled)
}

async fn converge_duplicate_episode_claims(conn: &Connection) -> libsql::Result<(usize, usize)> {
    let dup_ids: Vec<i64> = {
        let stmt = conn
            .prepare("SELECT item_id FROM media_episode GROUP BY item_id HAVING COUNT(*) > 1")
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut v = Vec::new();
        while let Some(r) = rows.next().await? {
            v.push(r.get(0)?);
        }
        v
    };
    if dup_ids.is_empty() {
        return Ok((0, 0));
    }
    let mut touched: std::collections::HashSet<i64> = std::collections::HashSet::new();
    let mut converged = 0usize;
    for item_id in &dup_ids {
        let rows: Vec<(i64, i64)> = {
            let stmt = conn
                .prepare(
                    "SELECT id, series_id FROM media_episode \
                     WHERE item_id = ?1 ORDER BY series_id ASC, episode_no ASC, id ASC",
                )
                .await?;
            let mut rs = stmt.query(params![*item_id]).await?;
            let mut v = Vec::new();
            while let Some(r) = rs.next().await? {
                v.push((r.get::<i64>(0)?, r.get::<i64>(1)?));
            }
            v
        };
        let Some((keep_ep, _keep_series)) = rows.first().copied() else {
            continue;
        };
        let kind: Option<String> = {
            let stmt = conn
                .prepare("SELECT kind FROM media_item WHERE id = ?1")
                .await?;
            let mut rs = stmt.query(params![*item_id]).await?;
            match rs.next().await? {
                Some(r) => r.get::<Option<String>>(0)?,
                None => None,
            }
        };
        for (ep_id, series_id) in rows.iter().skip(1) {
            if kind.as_deref() == Some("video") {
                // 同槽多源：主认领那一集保留该条目为**备用源**（BUG-284 语义）。
                conn.execute(
                    // BUG-113：双认领收敛时，若被丢弃的分集认领的**就是**保留分集的
                    // 同一个条目，降级出来的会是一条「自己挂自己」的备用源 ——
                    // 那不是备用来源，是这个缺陷本身。门禁写在 SQL 里，
                    // 让「主条目出现在自己的备用源里」在结构上不可表达。
                    "INSERT OR IGNORE INTO media_episode_source (episode_id, item_id, created_at) \
                     SELECT ?1, ?2, ?3 \
                      WHERE ?2 <> (SELECT item_id FROM media_episode WHERE id = ?1)",
                    params![keep_ep, *item_id, now_secs()],
                )
                .await?;
            }
            conn.execute("DELETE FROM media_episode WHERE id = ?1", params![*ep_id])
                .await?;
            touched.insert(*series_id);
            converged += 1;
        }
    }
    let mut pruned = 0usize;
    for sid in touched {
        let remaining: i64 = {
            let stmt = conn
                .prepare(
                    "SELECT (SELECT COUNT(*) FROM media_episode WHERE series_id = ?1) \
                          + (SELECT COUNT(*) FROM media_episode_image i \
                              JOIN media_episode e ON e.id = i.episode_id \
                             WHERE e.series_id = ?1)",
                )
                .await?;
            let mut rs = stmt.query(params![sid]).await?;
            match rs.next().await? {
                Some(r) => r.get::<i64>(0)?,
                None => 0,
            }
        };
        if remaining != 0 {
            continue;
        }
        let source_key: Option<String> = {
            let stmt = conn
                .prepare("SELECT source_key FROM media_series WHERE id = ?1")
                .await?;
            let mut rs = stmt.query(params![sid]).await?;
            match rs.next().await? {
                Some(r) => r.get::<Option<String>>(0)?,
                None => None,
            }
        };
        // 只有**自动**剧集（有 source_key）才剪枝；用户手工建的剧集不动。
        if source_key.is_some() {
            conn.execute(
                "DELETE FROM media_series_tag WHERE series_id = ?1",
                params![sid],
            )
            .await?;
            conn.execute("DELETE FROM media_series WHERE id = ?1", params![sid])
                .await?;
            pruned += 1;
        }
    }
    Ok((converged, pruned))
}

/// 表是否存在。
///
/// `pragma_table_info` 对**不存在的表**返回空集（不报错），因此它同时充当存在性探针；
/// 比查 `sqlite_master` 少一次拼 SQL 的机会。`name` 一律是代码里的字面量，不接受外部输入。
async fn table_exists(conn: &Connection, name: &str) -> libsql::Result<bool> {
    let stmt = conn
        .prepare(&format!(
            "SELECT 1 FROM pragma_table_info('{name}') LIMIT 1"
        ))
        .await?;
    let mut rows = stmt.query(()).await?;
    let hit = rows.next().await?.is_some();
    drop(rows);
    Ok(hit)
}

/// 把「同剧同季同集号」的多余分集行**收敛**成一行（BUG-720 第三次复报）。
///
/// 用户 2026-11-03 的裁定是这套模型的底线：「**第一集是唯一的**，多源、多视频、多多多
/// 全是允许的……**2 个第一集选集是绝对禁止的**」。所以「一集多源」**不是**「同号多行」——
/// 一集恒一行，多出来的内容挂在这一行下面（`media_episode_source` / `media_episode_image`）。
///
/// 多余行的**内容不丢**，按类型并进保留行：
///   - 视频 → 该集的备用源（播放时可在「来源」里切换）；
///   - 图片 / 未知类型 → 该集的挂图（浏览位，永不进播放序列）。
/// 它们自己挂的备用源与挂图也改归属到保留行（`UPDATE OR IGNORE`：目标已有同一 `item_id`
/// 的留在原地，随后随多余行一起删）。
///
/// 保留哪一行：`MIN(id)` = 最早那条 —— 与 [`Store::episode_slot_occupant`] 与
/// [`Store::add_episode_ranged`] 的「这一槽的主行」逐字一致。三处必须同一口径，否则
/// 「查出来是谁」与「实际留下的是谁」各说各话。
///
/// 返回被收敛掉的行数（0 = 本来就没有重复槽位，幂等）。
async fn converge_duplicate_slots(conn: &Connection) -> libsql::Result<usize> {
    let groups: Vec<(i64, i64, i64, i64)> = {
        let stmt = conn
            .prepare(
                "SELECT series_id, season, episode_no, MIN(id)
                   FROM media_episode
                  GROUP BY series_id, season, episode_no
                 HAVING COUNT(*) > 1
                  ORDER BY series_id ASC, season ASC, episode_no ASC",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut v = Vec::new();
        while let Some(r) = rows.next().await? {
            v.push((
                r.get::<i64>(0)?,
                r.get::<i64>(1)?,
                r.get::<i64>(2)?,
                r.get::<i64>(3)?,
            ));
        }
        drop(rows);
        v
    };
    if groups.is_empty() {
        return Ok(0);
    }
    // 备用源 / 挂图表在**很旧**的库上可能还不存在（它们在本函数之后才建）⇒ 先探存在性。
    // 不存在就只删多余行 —— 那时也没有内容可搬，不是「静默丢数据」。
    let has_src = table_exists(conn, "media_episode_source").await?;
    let has_img = table_exists(conn, "media_episode_image").await?;
    // BUG-753：跳过区间按来源表存；本函数在**很旧**的库上也可能先于建表执行 ⇒ 先探存在性。
    let has_skip_tbl = table_exists(conn, "media_episode_skip_segment").await?;
    // `poster_item_id` 是后补列，老库上可能没有 ⇒ 有才读、有才搬。
    let has_poster = {
        let stmt = conn
            .prepare("SELECT 1 FROM pragma_table_info('media_episode') WHERE name = 'poster_item_id' LIMIT 1")
            .await?;
        let mut rows = stmt.query(()).await?;
        let hit = rows.next().await?.is_some();
        drop(rows);
        hit
    };
    let dup_sql = format!(
        "SELECT id, item_id, {} FROM media_episode
          WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3 AND id <> ?4
          ORDER BY id ASC",
        if has_poster { "poster_item_id" } else { "NULL" },
    );
    let mut removed = 0usize;
    for (series_id, season, no, keep) in groups {
        let dups: Vec<(i64, i64, Option<i64>)> = {
            let stmt = conn.prepare(&dup_sql).await?;
            let mut rows = stmt.query(params![series_id, season, no, keep]).await?;
            let mut v = Vec::new();
            while let Some(r) = rows.next().await? {
                v.push((
                    r.get::<i64>(0)?,
                    r.get::<i64>(1)?,
                    r.get::<Option<i64>>(2)?,
                ));
            }
            drop(rows);
            v
        };
        for (dup, dup_item, dup_poster) in dups {
            // ① 多余行自己的主内容并进保留行。
            let kind: Option<String> = {
                let stmt = conn
                    .prepare("SELECT kind FROM media_item WHERE id = ?1")
                    .await?;
                let mut rows = stmt.query(params![dup_item]).await?;
                let k = match rows.next().await? {
                    Some(r) => r.get::<Option<String>>(0)?,
                    None => None,
                };
                drop(rows);
                k
            };
            if has_src && kind.as_deref() == Some("video") {
                // 门禁同 BUG-113：主条目**不得**出现在自己的备用源里 —— 那不是「备用来源」，
                // 就是同一份内容被数了两次。
                conn.execute(
                    "INSERT OR IGNORE INTO media_episode_source (episode_id, item_id, created_at)
                     SELECT ?1, ?2, ?3
                      WHERE ?2 <> (SELECT item_id FROM media_episode WHERE id = ?1)",
                    params![keep, dup_item, now_secs()],
                )
                .await?;
            } else if has_img {
                conn.execute(
                    "INSERT OR IGNORE INTO media_episode_image
                         (episode_id, item_id, sort_no, created_at)
                     VALUES (?1, ?2,
                             (SELECT COALESCE(MAX(sort_no), -1) + 1
                                FROM media_episode_image WHERE episode_id = ?1),
                             ?3)",
                    params![keep, dup_item, now_secs()],
                )
                .await?;
            }
            // ② 多余行挂着的备用源 / 挂图改归属（同一 `item_id` 全表 UNIQUE，只能改不能插副本）。
            if has_src {
                conn.execute(
                    "UPDATE OR IGNORE media_episode_source SET episode_id = ?1 WHERE episode_id = ?2",
                    params![keep, dup],
                )
                .await?;
                conn.execute(
                    "DELETE FROM media_episode_source WHERE episode_id = ?1",
                    params![dup],
                )
                .await?;
            }
            if has_img {
                conn.execute(
                    "UPDATE OR IGNORE media_episode_image SET episode_id = ?1 WHERE episode_id = ?2",
                    params![keep, dup],
                )
                .await?;
                conn.execute(
                    "DELETE FROM media_episode_image WHERE episode_id = ?1",
                    params![dup],
                )
                .await?;
            }
            // ③ 用户设过的跳过段 / 集级主图：保留行空着就接过来 ——
            //    收敛不能把用户配置静默抹掉（保留行已有值时以保留行为准）。
            //
            //    BUG-753：区间按来源存，「保留行已有该来源的区间」即视为已有值 ——
            //    只搬保留行**还没有的**来源，避免两组区间叠加成误跳。
            if has_skip_tbl {
                conn.execute(
                    "INSERT OR IGNORE INTO media_episode_skip_segment
                         (episode_id, item_id, start_sec, end_sec)
                     SELECT ?1, item_id, start_sec, end_sec
                       FROM media_episode_skip_segment
                      WHERE episode_id = ?2
                        AND item_id NOT IN (SELECT item_id
                                              FROM media_episode_skip_segment
                                             WHERE episode_id = ?1)",
                    params![keep, dup],
                )
                .await?;
                conn.execute(
                    "DELETE FROM media_episode_skip_segment WHERE episode_id = ?1",
                    params![dup],
                )
                .await?;
            }
            if has_poster {
                if let Some(v) = dup_poster {
                    conn.execute(
                        "UPDATE media_episode SET poster_item_id = ?2
                          WHERE id = ?1 AND poster_item_id IS NULL",
                        params![keep, v],
                    )
                    .await?;
                }
            }
            // ④ 多余行退场。
            conn.execute("DELETE FROM media_episode WHERE id = ?1", params![dup])
                .await?;
            removed += 1;
        }
    }
    Ok(removed)
}

async fn mig_flag_done(conn: &Connection, key: &str) -> libsql::Result<bool> {
    let stmt = conn
        .prepare("SELECT value FROM app_setting WHERE key = ?1")
        .await?;
    let mut rows = stmt.query(params![key]).await?;
    let done = rows.next().await?.is_some();
    drop(rows);
    drop(stmt);
    Ok(done)
}

async fn mark_mig_flag_done(conn: &Connection, key: &str) -> libsql::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')",
        params![key],
    )
    .await?;
    Ok(())
}

/// 存量 `media_item.album_group` 回填：一次性标记 + 索引友好的两步映射。
///
/// 返回 `(skipped, changed)`：`skipped=true` 表示标记已存在、warm 启动整段跳过。
/// 保持「只填空、不覆盖」；没有匹配流水时不赋值，也不把 `NULL` 误当 0。
async fn backfill_item_album_group_once(conn: &Connection) -> libsql::Result<(bool, u64)> {
    if mig_flag_done(conn, ALBUM_GROUP_BACKFILL_MIG).await? {
        return Ok((true, 0))
    }

    let pending: Vec<(i64, String)> = {
        let stmt = conn
            .prepare("SELECT id, ref FROM media_item WHERE source = 'tg' AND album_group IS NULL")
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get(0)?, r.get(1)?));
        }
        out
    };
    if pending.is_empty() {
        mark_mig_flag_done(conn, ALBUM_GROUP_BACKFILL_MIG).await?;
        return Ok((false, 0))
    }

    // 一次扫描流水建 `ref -> group_id`，不让 `||` 拼接表达式废掉主键索引。
    // 同一 ref 多行时保留先出现者，与原 SQL 的 `LIMIT 1`（无 ORDER BY）语义一致。
    let mut ref_groups: HashMap<String, i64> = HashMap::new();
    {
        let stmt = conn
            .prepare(
                "SELECT channel_id, message_id, group_id FROM media_message
                  WHERE group_id IS NOT NULL",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            let channel_id: i64 = r.get(0)?;
            let message_id: i64 = r.get(1)?;
            let group_id: i64 = r.get(2)?;
            ref_groups
                .entry(format!("{channel_id}:{message_id}"))
                .or_insert(group_id);
        }
    }

    conn.execute("BEGIN IMMEDIATE", ()).await?;
    let result: libsql::Result<u64> = async {
        let mut changed = 0u64;
        for (id, item_ref) in pending {
            if let Some(&group_id) = ref_groups.get(&item_ref) {
                changed += conn
                    .execute(
                        "UPDATE media_item SET album_group = ?2
                          WHERE id = ?1 AND album_group IS NULL",
                        params![id, group_id],
                    )
                    .await? as u64;
            }
        }
        Ok(changed)
    }
    .await;
    match result {
        Ok(changed) => {
            conn.execute("COMMIT", ()).await?;
            mark_mig_flag_done(conn, ALBUM_GROUP_BACKFILL_MIG).await?;
            Ok((false, changed))
        }
        Err(e) => {
            let _ = conn.execute("ROLLBACK", ()).await;
            Err(e)
        }
    }
}

/// 建表（幂等）。与 TG 流水表同库，表名统一 `media_*` 前缀但语义独立。
pub async fn migrate(conn: &Connection) -> libsql::Result<()> {
    // BUG-805 / D2-A：媒体库表定义的**唯一真源**已迁到 `orig-media` crate。
    // 逐字搬运，行为不变（含 media_episode 的 UNIQUE(series_id, season, episode_no)）。
    // 后续增量迁移链（BUG-720 重建表 / ALTER 补列 / 触发器）仍留在本函数，
    // 下一批连同 `/api/media/*` 路由一起收口。
    let t_stage = Instant::now();
    crate::schema::migrate(conn).await?;
    boot_migrate_stage("core_ddl", t_stage, String::new());
    let t_stage = Instant::now();
    // ── BUG-1051：分集切分子号 episode_part + 唯一键四元组 ──
    //
    // 紧跟建表批、在任何其它迁移的探测语句之前：重建要 DROP 旧表，libsql 上同连接
    // 残留未释放的语句会让 DROP 报 `database table is locked`（BUG-720 同款教训）。
    // ① 按 BUG-032 铁律补列（pragma 探测 + ALTER）：默认 0 ⇒ 存量集号语义逐字不变。
    // ② 检测表级唯一索引的列；不是四元组就重建（SQLite 无 DROP CONSTRAINT）。
    {
        let has_part = conn
            .prepare("SELECT 1 FROM pragma_table_info('media_episode') WHERE name = 'episode_part'")
            .await?
            .query(())
            .await?
            .next()
            .await?
            .is_some();
        if !has_part {
            conn.execute(
                "ALTER TABLE media_episode ADD COLUMN episode_part INTEGER NOT NULL DEFAULT 0",
                (),
            )
            .await?;
        }
        let part_unique = {
            let stmt = conn
                .prepare(
                    "SELECT name FROM pragma_index_list('media_episode') \
                      WHERE \"unique\" = 1 AND origin = 'u' LIMIT 1",
                )
                .await?;
            let mut rows = stmt.query(()).await?;
            let name: Option<String> = match rows.next().await? {
                Some(r) => Some(r.get(0)?),
                None => None,
            };
            drop(rows);
            drop(stmt);
            match name {
                None => false,
                Some(name) => {
                    let stmt = conn
                        .prepare(&format!("SELECT name FROM pragma_index_info('{name}')"))
                        .await?;
                    let mut rows = stmt.query(()).await?;
                    let mut cols = Vec::new();
                    while let Some(r) = rows.next().await? {
                        cols.push(r.get::<String>(0)?);
                    }
                    drop(rows);
                    drop(stmt);
                    cols == ["series_id", "season", "episode_no", "episode_part"]
                }
            }
        };
        if !part_unique {
            // 被拆过约束的旧库可能还有重复槽位：先按 BUG-720 同一口径收敛，
            // 否则带四元组 UNIQUE 的新表装不下重复行。
            let _merged = converge_duplicate_slots(conn).await?;
            let mut cols: Vec<String> = Vec::new();
            {
                let stmt = conn
                    .prepare("SELECT name FROM pragma_table_info('media_episode')")
                    .await?;
                let mut rows = stmt.query(()).await?;
                while let Some(r) = rows.next().await? {
                    cols.push(r.get::<String>(0)?);
                }
                drop(rows);
                drop(stmt);
            }
            let list = cols.join(", ");
            conn.execute("BEGIN IMMEDIATE", ()).await?;
            let rebuilt: libsql::Result<()> = async {
                conn.execute(
                    "CREATE TABLE media_episode_part_new (
                        id         INTEGER PRIMARY KEY AUTOINCREMENT,
                        series_id  INTEGER NOT NULL,
                        item_id    INTEGER NOT NULL,
                        season     INTEGER NOT NULL DEFAULT 1,
                        episode_no INTEGER NOT NULL DEFAULT 1,
                        episode_part INTEGER NOT NULL DEFAULT 0,
                        title      TEXT,
                        description TEXT,
                        origin_series_title TEXT,
                        origin_episode_no INTEGER,
                        episode_no_end INTEGER,
                        skip_segments TEXT,
                        poster_item_id INTEGER,
                        UNIQUE(series_id, season, episode_no, episode_part)
                    )",
                    (),
                )
                .await?;
                conn.execute(
                    &format!(
                        "INSERT INTO media_episode_part_new ({list}) SELECT {list} FROM media_episode"
                    ),
                    (),
                )
                .await?;
                // DROP 不触发 AFTER DELETE ⇒ 挂图 / 备用源行 id 不变、原地保留。
                conn.execute("DROP TABLE media_episode", ()).await?;
                conn.execute(
                    "ALTER TABLE media_episode_part_new RENAME TO media_episode",
                    (),
                )
                .await?;
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_media_episode_series ON media_episode(series_id)",
                    (),
                )
                .await?;
                Ok(())
            }
            .await;
            match rebuilt {
                Ok(()) => conn.execute("COMMIT", ()).await?,
                Err(e) => {
                    let _ = conn.execute("ROLLBACK", ()).await;
                    return Err(e);
                }
            };
        }
    }
    // ── BUG-720（第三次复报）：把「同季集号唯一」表级约束**补回来** ──
    //
    // 上一版（用户 2026-11-03 第一次复报后）把这条约束**拆掉**，让同号多行并存 ——
    // 结果选集列表里出现两个「第一集」。用户当场推翻：「**第一集是唯一的**，多源、多视频、
    // 多多多全是允许的……**2 个第一集选集是绝对禁止的**」。
    //
    // 也就是说：上一版把「多源」实现成了「多行」，方向错了。「一集多源」的正确形态是
    // **同一行下面的备用源**（`media_episode_source`）与挂图（`media_episode_image`）；
    // 选集行本身恒唯一。于是本轮要做两件事，顺序不能反：
    //
    //   ① 把上一版写进去的重复槽位**收敛**掉（[`converge_duplicate_slots`]）——
    //      带 UNIQUE 的新表装不下重复行，直接拷贝会撞约束；
    //   ② 重建表并**补回** `UNIQUE(series_id, season, episode_no)`。
    //
    // 触发条件：`pragma_index_list` 里找不到表级唯一索引（`origin = 'u'`）。新库上建表语句
    // 自带约束 ⇒ 恒真跳过；只有被上一版拆过的库会走进来，收敛一次后永久幂等。
    //
    // SQLite 的表级 `UNIQUE` 是**隐式索引**，没有 `DROP CONSTRAINT` ⇒ 只能按官方建议重建表。
    // 重建必须发生在**本函数后面的触发器/索引创建之前**（那些对象随 DROP 一起消失，
    // 后面几段会用 `CREATE ... IF NOT EXISTS` 在新表上重建它们）。
    //
    // ⚠️ 列序在旧库上 = 建表顺序 + 历次 ALTER 的追加顺序，**不同库不一致**
    // （新库 `skip_segments` 紧跟 `title`，老库它排在 `poster_item_id` 之前），
    // 所以只能按**列名**拷贝，绝不能 `INSERT INTO new SELECT * FROM old`。
    //
    // ⚠️ `id` 必须原样拷贝：`media_episode_image.episode_id` /
    // `media_episode_source.episode_id` 都是按 id 指的（无外键），换 id 等于把挂图与备用源全丢。
    let slot_unique = {
        let stmt = conn
            .prepare(
                "SELECT 1 FROM pragma_index_list('media_episode')
                  WHERE \"unique\" = 1 AND origin = 'u' LIMIT 1",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let hit = rows.next().await?.is_some();
        drop(rows);
        hit
    };
    if !slot_unique {
        // ① 先收敛重复槽位（必须在重建之前：带 UNIQUE 的新表装不下重复行）。
        let merged = converge_duplicate_slots(conn).await?;
        if merged > 0 {
            eprintln!(
                "[media] BUG-720: merged {merged} duplicate episode slot row(s) into one per slot"
            );
        }
        // ⚠️ 两个探测语句必须**先 drop 干净**再动 DDL：libsql 上「同一连接里还有
        // 未释放的语句/游标」时 `DROP TABLE` 会报 `database table is locked`（实测）。
        let mut cols: Vec<String> = Vec::new();
        {
            let stmt = conn
                .prepare("SELECT name FROM pragma_table_info('media_episode')")
                .await?;
            let mut rows = stmt.query(()).await?;
            while let Some(r) = rows.next().await? {
                cols.push(r.get::<String>(0)?);
            }
            drop(rows);
        }
        let list = cols.join(", ");
        conn.execute("BEGIN IMMEDIATE", ()).await?;
        let rebuilt: libsql::Result<()> = async {
            // ② 新表**带**唯一约束 —— 这才是「一集一行」的结构保证。
            conn.execute(
                "CREATE TABLE media_episode_new (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    series_id  INTEGER NOT NULL,
                    item_id    INTEGER NOT NULL,
                    season     INTEGER NOT NULL DEFAULT 1,
                    episode_no INTEGER NOT NULL DEFAULT 1,
                    title      TEXT,
                    description TEXT,
                    origin_series_title TEXT,
                    origin_episode_no INTEGER,
                    episode_no_end INTEGER,
                    skip_segments TEXT,
                    poster_item_id INTEGER,
                    -- 一集恒一行（用户 2026-11-03：「2 个第一集选集是绝对禁止的」）
                    UNIQUE(series_id, season, episode_no)
                )",
                (),
            )
            .await?;
            conn.execute(
                &format!("INSERT INTO media_episode_new ({list}) SELECT {list} FROM media_episode"),
                (),
            )
            .await?;
            // DROP 不会触发 `AFTER DELETE` 触发器 ⇒ 挂图 / 备用源行原地保留，id 不变。
            conn.execute("DROP TABLE media_episode", ()).await?;
            conn.execute("ALTER TABLE media_episode_new RENAME TO media_episode", ())
                .await?;
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_media_episode_series ON media_episode(series_id)",
                (),
            )
            .await?;
            Ok(())
        }
        .await;
        match rebuilt {
            Ok(()) => {
                conn.execute("COMMIT", ()).await?;
            }
            Err(e) => {
                let _ = conn.execute("ROLLBACK", ()).await;
                return Err(e);
            }
        }
    }
    boot_migrate_stage("media_migrate_rebuild", t_stage, String::new());
    let t_stage = Instant::now();
    // 旧库兼容：media_item 补 content_hash 列（D24-A / BUG-309）。
    //
    // **必须**走 pragma 探查 + ALTER，不得写进上面的 CREATE —— 旧库里 media_item 已存在，
    // CREATE 被跳过，新列永远补不上（BUG-032 铁律）。content_hash 是 refcount 的键，
    // 也是「位置层由内容算出」的唯一输入。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'content_hash'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN content_hash TEXT", ())
            .await?;
    }
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_item_hash ON media_item(content_hash)",
        (),
    )
    .await?;
    // 旧库兼容：media_series 补 cover_item_id 列（BUG-537）。
    //
    // 为什么必须有这一列：剧集主图（封面）一直**无法切换** —— `SeriesView.cover_item_id`
    // 是 SQL 里现算的派生值（photo 优先、回退首集），结构体注释写着「显式设置优先」，
    // 但库里**根本没有这个列**，`PATCH /series/:id` 也没有对应字段 ⇒ 那条规则从未生效过。
    // 补列 + 补写入口，才是「能切换」的最小闭环。
    //
    // 与 content_hash 同一纪律：`CREATE TABLE IF NOT EXISTS` 对旧库被跳过，
    // 新列只能靠 pragma 探查 + ALTER 补（BUG-032 铁律）。
    let probe_cover = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_series') WHERE name = 'cover_item_id'")
        .await?;
    let cover_exists = probe_cover.query(()).await?.next().await?.is_some();
    if !cover_exists {
        conn.execute("ALTER TABLE media_series ADD COLUMN cover_item_id INTEGER", ())
            .await?;
    }
    // 旧库兼容：media_series 补 cover_frame_index 列（BUG-1300）。
    //
    // 语义与 `media_episode.poster_frame_index` 同构：NULL = 未指定帧（沿用既有
    // sprite.jpg 回退，老数据零影响）；非 NULL = 用户从雪碧图里选中的那一格
    // （0-based）。没有这一列，换封面时帧号无处可写，渲染层只能展示整张雪碧图
    // 或异步另抽一帧 —— 就是用户报的「换的图根本不是选择图」。
    let probe_cover_frame = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_series') WHERE name = 'cover_frame_index'")
        .await?;
    let cover_frame_exists = probe_cover_frame.query(()).await?.next().await?.is_some();
    if !cover_frame_exists {
        conn.execute("ALTER TABLE media_series ADD COLUMN cover_frame_index INTEGER", ())
            .await?;
    }
    // 旧库兼容：media_episode 补 poster_item_id 列（BUG-709）。
    //
    // 为什么必须有这一列：用户要的「每一集各自的主图」在数据模型里**根本不存在** ——
    // 只有剧集级的 `media_series.cover_item_id`，而 `EpisodeView.poster` 是**抽帧缓存路径**，
    // 不是「用户选了哪张图」。于是「给第 7 集换主图」这件事无处可写，界面只能把整部剧的
    // 封面改掉（甚至把「集」本身当成一张候选图，见截图 S1E1…S1E8 全黑框）。
    //
    // 语义与 `cover_item_id` 同构：`NULL` = 未设置（走自动推导：有挂图取挂图、无挂图取
    // raw 原始帧）；有值 = 用户显式选定的那张图。
    let probe_ep_poster = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_episode') WHERE name = 'poster_item_id'")
        .await?;
    let ep_poster_exists = probe_ep_poster.query(()).await?.next().await?.is_some();
    if !ep_poster_exists {
        conn.execute("ALTER TABLE media_episode ADD COLUMN poster_item_id INTEGER", ())
            .await?;
    }
    // 旧库兼容：media_episode 补 poster_frame_index 列（BUG-1215 L2）。
    //
    // 为什么需要：`poster_item_id` 的粒度是**条目**，用户选中一个视频条目后，
    // 该集主图恒等于「这个视频的中间帧」（`SpriteThumb` 固定取 `count/2`）。
    // 用户原话「帧图无法选择」正是这一层的缺口 —— 他要的是从这一集视频里
    // **挑某一帧**作主图，而数据模型里没有「第几帧」的位置可写。
    //
    // 语义：`NULL` = 不指定帧（沿用中间帧，与既有行为逐字一致，老数据零影响）；
    // 非空 = 用户选定的帧序号（0-based，对应雪碧图 manifest 的格子顺序）。
    // 只在 `poster_item_id` 指向视频条目时有意义；指向图片时该列被忽略。
    let probe_ep_frame = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_episode') WHERE name = 'poster_frame_index'")
        .await?;
    let ep_frame_exists = probe_ep_frame.query(()).await?.next().await?.is_some();
    if !ep_frame_exists {
        conn.execute("ALTER TABLE media_episode ADD COLUMN poster_frame_index INTEGER", ())
            .await?;
    }
    // 旧库兼容：media_item 补 album_group 列（BUG-297）。
    //
    // 条目的「定位」有三段：来源坐标（`ref`，必填）、相册组、剧集槽位。组信息一直
    // 只存在流水表 `media_message.group_id` 里，条目侧**没有位置可写** ⇒ 一旦挂靠
    // 没发生，条目就永远说不出自己属于哪个相册（实测 tg 条目零挂靠 96/438）。
    // 这里补上列并做一次**只填空值**的回填（幂等），新数据由登记路径写入。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'album_group'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN album_group INTEGER", ())
            .await?;
    }
    // 旧库兼容：media_item 补 format_json 列（BUG-573）。
    //
    // ffprobe 采集结果的唯一缓存位（容器/编码/分辨率/时长/码率的紧凑 JSON）。
    // 与 content_hash 同一纪律：pragma 探查 + ALTER（BUG-032 铁律）——
    // CREATE TABLE IF NOT EXISTS 对旧库被跳过，新列塞进建表批永远补不上。
    // 只缓存成功采集；不可用不落库（装上 ffprobe 后下次请求即得真数据）。
    let probe_fmt = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'format_json'")
        .await?;
    let fmt_exists = probe_fmt.query(()).await?.next().await?.is_some();
    if !fmt_exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN format_json TEXT", ())
            .await?;
    }
    boot_migrate_stage("legacy_alter_chain", t_stage, String::new());
    let t_stage = Instant::now();
    let (album_skipped, album_changed) = match backfill_item_album_group_once(conn).await {
        Ok(result) => result,
        Err(e) => {
            eprintln!("[media] album_group backfill failed (non-fatal): {e}");
            (false, 0)
        }
    };
    boot_migrate_stage(
        "album_group_backfill",
        t_stage,
        format!(
            "skipped={} changed={}",
            if album_skipped { 1 } else { 0 },
            album_changed
        ),
    );
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_item_album_group ON media_item(album_group)",
        (),
    )
    .await?;
    let t_stage = Instant::now();
    // 旧库兼容：media_item 补 source_title 列（D24-A / BUG-310）。
    //
    // `source_title` 是**只读的来源事实字段**：记录这条内容**第一次**被写下的名字
    // （caption 首行 / 来源原文），此后无论用户在剧集编排层怎么改名，它都不动。
    // 显名规则「用户自定义集名 ＞ 剧名+集号 ＞ 来源原文」里的「来源原文」就是它 ——
    // 没有这个不可变基准，「这条标题是用户改的还是系统写的」在数据上不可表达，
    // 三处各写各的（BUG-310 的根因）就会永远复发。
    //
    // **必须**走 pragma 探查 + ALTER（BUG-032 铁律）：旧库 media_item 已存在，
    // 写进上面的 CREATE 会被整批跳过，新列永远补不上。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'source_title'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN source_title TEXT", ())
            .await?;
        // 一次性回填：把现有 `title` 当作来源原文（最接近的历史事实）。只填 NULL ——
        // 已写过 source_title 的行（含空串，表示「来源确实无题」）一律不碰，保证幂等。
        conn.execute(
            "UPDATE media_item SET source_title = title WHERE source_title IS NULL",
            (),
        )
        .await?;
    }
    // 旧库兼容：media_item 补 content_type 列（2026-11-06 用户需求②c：入库 PV/PT/花絮/预告/特典 内容分类）。
    //
    // 与 source_title 同一纪律：pragma 探查 + ALTER（BUG-032 铁律）。NOT NULL + 默认值 'main'
    // 保证存量行不报约束错；新数据由整理向导 / PATCH 写入。枚举值 = main/pv/pt/omake/trailer/special/other。
    let probe_ct = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'content_type'")
        .await?;
    let ct_exists = probe_ct.query(()).await?.next().await?.is_some();
    if !ct_exists {
        conn.execute(
            "ALTER TABLE media_item ADD COLUMN content_type TEXT NOT NULL DEFAULT 'main'",
            (),
        )
        .await?;
    }
    // 旧库兼容：media_item 补 cache_status 列（BUG-845：缓存状态机后端一处派生）。
    //
    // **派生列、不长期存储真源**：真源是 `cache_task.status`（活跃队列快照）与 `file_path`（字节存在）。
    // 本列只是「读路径一处派生后落盘」的缓存，避免每次列表都 LEFT JOIN cache_task。
    // 写入由下面 ITEM_SELECT 的派生子查询 + 状态变更时回填。
    // pragma 探查 + ALTER（BUG-032 铁律）。
    let probe_cs = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'cache_status'")
        .await?;
    let cs_exists = probe_cs.query(()).await?.next().await?.is_some();
    if !cs_exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN cache_status TEXT", ())
            .await?;
    }
    // 旧库兼容：media_item 补 has_watermark 列（2026-11-06 新需求：入库冲突对比维度之一）。
    //
    // 0 = 未标记（默认）；1 = 带水印。ffprobe 难直接判水印，先作人工标记位 + 可选引擎启发式回填。
    // pragma 探查 + ALTER（BUG-032 铁律）。
    let probe_hw = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'has_watermark'")
        .await?;
    let hw_exists = probe_hw.query(()).await?.next().await?.is_some();
    if !hw_exists {
        conn.execute(
            "ALTER TABLE media_item ADD COLUMN has_watermark INTEGER NOT NULL DEFAULT 0",
            (),
        )
        .await?;
    }
    // BUG-1085：水印判定三态（0 未标 / 1 仅原厂=优质 / 2 第三方脏水印）。
    // 与 `has_watermark`（「带不带」）正交；旧库一律从「未标」起步，禁止把存量
    // 自动判成优质。pragma 探查 + ALTER（BUG-032 铁律）。
    let probe_wv = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'watermark_verdict'")
        .await?;
    let wv_exists = probe_wv.query(()).await?.next().await?.is_some();
    if !wv_exists {
        conn.execute(
            "ALTER TABLE media_item ADD COLUMN watermark_verdict INTEGER NOT NULL DEFAULT 0",
            (),
        )
        .await?;
    }
    // 旧库兼容：media_item 补 file_uid 列（BUG-706：下载前判重用）。
    //
    // 与既有 ALTER 同纪律：pragma 探查 + ALTER（BUG-032 铁律）。`file_uid` 是 TG 文件
    // 唯一 id（`document.id()` / `photo.id()`），跨转发 / 跨会话不变，是「同一份上传对象」
    // 的凭据——引擎此前丢弃它，导致同一文件被转发到收藏后当作两条无关消息重复下载
    // （实测同一张图被完整下载 18 遍）。索引加速「同 file_uid 且字节在盘」的判重查询。
    // 存量条目 file_uid 为空属正常（无法回溯补，要重新拉消息元数据）；新数据由登记路径写入。
    let probe_fu = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'file_uid'")
        .await?;
    let fu_exists = probe_fu.query(()).await?.next().await?.is_some();
    if !fu_exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN file_uid TEXT", ())
            .await?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_media_item_file_uid ON media_item(file_uid)",
            (),
        )
        .await?;
    }
    // 旧库兼容：media_item 补 cache_status 列（BUG-837：播放完成的状态写入落点）。
    //
    // 与上方同纪律：pragma 探查 + ALTER（BUG-032 铁律）。BUG-837 的形态是「视频整段
    // 放完仍显示未缓存」——「已缓存/未缓存」此前是从 4 个异构源**现算**的派生值，
    // 而 `media_item` 压根没有持久状态列，播放完成与任何写入零联动。存量条目
    // cache_status 为 NULL = 从未持久化过（如实显示「待处理」，不冒充已缓存）。
    let probe_cs = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'cache_status'")
        .await?;
    let cs_exists = probe_cs.query(()).await?.next().await?.is_some();
    if !cs_exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN cache_status TEXT", ())
            .await?;
    }
    // 旧库兼容：media_episode 补 description 列（SQLite 的 ADD COLUMN 不支持 IF NOT EXISTS，
    // 用 pragma_table_info 判断列是否存在，避免重复 ALTER 报错）。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_episode') WHERE name = 'description'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_episode ADD COLUMN description TEXT", ())
            .await?;
    }
    // 旧库兼容：media_series 补 source_key 列（TG 自动成剧的幂等来源键）。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_series') WHERE name = 'source_key'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_series ADD COLUMN source_key TEXT", ())
            .await?;
    }
    // BUG-613：media_series 补 favorite 列（0/1；收藏 = 用户标记，不是派生量）。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_series') WHERE name = 'favorite'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute(
            "ALTER TABLE media_series ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0",
            (),
        )
        .await?;
    }
    /*
     * BUG-496：旧库补「分段播放窗口」两列（前跳 / 后跳秒数）到 **media_episode**。
     *
     * 这两列在 BUG-490 错放到了 `media_series`（剧集级），BUG-496 裁定它们属于
     * 单集（每集的头尾裁剪不同）：定义权归单集，播放器只执行。这里：
     *   1. 给 `media_episode` 补这两列（新库已在 CREATE TABLE 里，旧库走此 ALTER）；
     *   2. 把 490 旧库中 `media_series` 上的值**下推**到该系列的所有分集；
     *   3. 删除 `media_series` 上残留的两列（用 pragma 探测护住「从未建过该列」的旧库）。
     *
     * 与上面同一条纪律：SQLite 的 ADD COLUMN 不支持 IF NOT EXISTS，用
     * `pragma_table_info` 探测，避免重复 ALTER 报错（旧库 + 新代码首次启动）。
     */
    /*
     * BUG-490 / BUG-657A：跳过窗口从「media_series 级单窗口」演进到「media_episode 级多段」。
     * 迁移分两段顺序执行：
     *   (a) BUG-490 旧库：`media_series` 上曾错放 skip_start_sec/skip_end_sec 两列，需下推到
     *       该系列每一集。仅当 media_series 确实带这两列时才进入（pragma 护住新版空库）。
     *   (b) BUG-657A：把 media_episode 上的单窗口两列（含 490 下推来的）合并进
     *       `skip_segments` JSON 列，随后 DROP 这两列，完成「单窗口 → 多段」全量切换、杜绝双源。
     */
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_series') WHERE name = 'skip_start_sec'")
        .await?;
    let series_has_skip = probe.query(()).await?.next().await?.is_some();
    if series_has_skip {
        // 确保 media_episode 带这两列（老库 CREATE 可能已有，防御性补列）。
        for col in ["skip_start_sec", "skip_end_sec"] {
            let p = conn
                .prepare(&format!(
                    "SELECT 1 FROM pragma_table_info('media_episode') WHERE name = '{col}'"
                ))
                .await?;
            if !p.query(()).await?.next().await?.is_some() {
                conn.execute(&format!("ALTER TABLE media_episode ADD COLUMN {col} INTEGER"), ())
                    .await?;
            }
        }
        // 数据下推：490 旧库中 `media_series` 上已设的跳过窗口，原样继承给该系列每一集。
        // 仅针对「系列级确有设置」的行；从未设置过的系列一律不动。
        conn.execute(
            "UPDATE media_episode
                SET skip_start_sec = (
                        SELECT s.skip_start_sec FROM media_series s
                         WHERE s.id = media_episode.series_id),
                    skip_end_sec = (
                        SELECT s.skip_end_sec FROM media_series s
                         WHERE s.id = media_episode.series_id)
              WHERE series_id IN (
                        SELECT id FROM media_series
                         WHERE skip_start_sec IS NOT NULL OR skip_end_sec IS NOT NULL)",
            (),
        )
        .await?;
        // 删除 media_series 上残留的两列。
        for col in ["skip_start_sec", "skip_end_sec"] {
            conn.execute(&format!("ALTER TABLE media_series DROP COLUMN {col}"), ())
                .await?;
        }
    }
    // ── 跳过区间按**播放来源**归属（BUG-753 根治）──
    //
    // 缺陷原形：`media_episode.skip_segments` 是**集级单列**，而一集可以有多个来源
    // （不同文件、不同时长）。同一段不播区间被套到另一个来源上，跳过的就是**正确内容**，
    // 且界面完全无感（区间只显示在集上，看不出它属于哪个来源）。
    //
    // 语义：一行 = 「某集的某个播放来源的一个不播区间」。
    // 主键 `(episode_id, item_id, start_sec)` 天然去重：同来源同起点的段只可能有一条
    // （归一化后段不重叠）。`item_id` 不加 UNIQUE —— 同一来源只属于一集，但这里按集分键，
    // 保持与 `media_episode_source` 不同的纪律是有意的：那是「归属唯一」，这是「区间集合」。
    //
    // ⚠️ 必须建在**迁移之前**：下面的迁移段会直接写这张表（旧库首次升级就是这条路径）。
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media_episode_skip_segment (
            episode_id INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            start_sec  INTEGER NOT NULL,
            end_sec    INTEGER NOT NULL,
            PRIMARY KEY (episode_id, item_id, start_sec)
        )",
        (),
    )
    .await?;
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_media_episode_skip_ep
             ON media_episode_skip_segment(episode_id)",
        (),
    )
    .await?;

    // ── BUG-753：跳过区间从「集级单列」迁到「按播放来源」表 ──
    //
    // 三级历史：①旧单窗口两列（`skip_start_sec`/`skip_end_sec`，语义是**播放**窗口）
    // → ②BUG-657A 集级 JSON（`media_episode.skip_segments`，不播区间）
    // → ③本轮 `media_episode_skip_segment`（`episode_id + item_id` 双键）。
    //
    // 为什么必须迁到 ③：区间作用于**文件**（每个来源时长不同）。挂在集上时，A 来源的
    // 区间会套到 B 来源上 —— 跳过的是 B 里**正确的内容**，且界面完全看不出。
    // 用户 2026-11-03 裁定「没有妥协，只有最佳方案」⇒ 不做 per-episode 折中。
    //
    // 迁完立刻 DROP 旧列（与 BUG-657A 同一纪律）：留着旧列就会有第二个写入路径，
    // 迟早再次分裂成「改了这边、那边还在跳」的双源。
    //
    // 语义换算不可省：旧播放窗口 [s,e] = 只放中段 ⇒ 不播区间 [{0,s}, {e,∞}]。
    // 直接当不播区间写进去会把语义取反（BUG-657A 已踩过一次，此处显式保留该注释）。
    if column_exists(conn, "media_episode", "skip_start_sec").await? {
        let mut rows = conn
            .query(
                "SELECT id, item_id, skip_start_sec, skip_end_sec FROM media_episode
                  WHERE skip_start_sec IS NOT NULL OR skip_end_sec IS NOT NULL",
                (),
            )
            .await?;
        let mut to_write: Vec<(i64, i64, Vec<SkipSegment>)> = Vec::new();
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let item: i64 = r.get(1)?;
            let start: i64 = r.get(2)?;
            let end: Option<i64> = r.get(3)?;
            let mut gaps: Vec<SkipSegment> = Vec::new();
            if start > 0 {
                gaps.push(SkipSegment { start: 0, end: start });
            }
            if let Some(e) = end {
                if e > start {
                    gaps.push(SkipSegment { start: e, end: i64::MAX });
                }
            }
            if !gaps.is_empty() {
                to_write.push((id, item, gaps));
            }
        }
        drop(rows);
        for (ep, item, segs) in to_write {
            for s in segs {
                conn.execute(
                    "INSERT OR IGNORE INTO media_episode_skip_segment
                         (episode_id, item_id, start_sec, end_sec)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![ep, item, s.start, s.end],
                )
                .await?;
            }
        }
        for col in ["skip_start_sec", "skip_end_sec"] {
            conn.execute(&format!("ALTER TABLE media_episode DROP COLUMN {col}"), ())
                .await?;
        }
    }
    // 集级 JSON 列 → 按来源表（归属**主条目**，即当时唯一可知的播放来源），随后 DROP 列。
    // `INSERT OR IGNORE` 而非覆盖写：若上一段（单窗口）刚迁过同一来源，以后者为准。
    if column_exists(conn, "media_episode", "skip_segments").await? {
        let mut rows = conn
            .query(
                "SELECT id, item_id, skip_segments FROM media_episode
                  WHERE skip_segments IS NOT NULL AND skip_segments <> ''",
                (),
            )
            .await?;
        let mut to_write: Vec<(i64, i64, Vec<SkipSegment>)> = Vec::new();
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let item: i64 = r.get(1)?;
            let json: String = r.get(2)?;
            if let Ok(segs) = serde_json::from_str::<Vec<SkipSegment>>(&json) {
                if !segs.is_empty() {
                    to_write.push((id, item, segs));
                }
            }
        }
        drop(rows);
        for (ep, item, segs) in to_write {
            for s in segs {
                conn.execute(
                    "INSERT OR IGNORE INTO media_episode_skip_segment
                         (episode_id, item_id, start_sec, end_sec)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![ep, item, s.start, s.end],
                )
                .await?;
            }
        }
        conn.execute("ALTER TABLE media_episode DROP COLUMN skip_segments", ())
            .await?;
    }
    // 孤儿清理（一次性，幂等）：触发器只管将来，这条管过去。
    conn.execute(
        "DELETE FROM media_episode_skip_segment
          WHERE episode_id NOT IN (SELECT id FROM media_episode)",
        (),
    )
    .await?;

    // 幂等来源键的唯一索引（BUG-031）：TG 自动成剧用 `tg:group:{chat}:{group_id}` 去重。
    // 独立列而非塞进 description —— description 是用户可见的介绍字段，
    // 内部标记写进去会在剧集详情页直接显示出来。
    //
    // 必须在 `ALTER TABLE ... ADD COLUMN source_key` **之后**执行：旧库的 media_series
    // 没有该列，若把这条语句留在上面的 `execute_batch` 里，整批会在「旧库 + 新代码」
    // 首次启动时因为 `no such column: source_key` 报错 —— 而 `Store::open` 失败会让
    // 调用方回落到空库，表现得像「用户数据全没了」。建表批里只允许出现新旧库都存在的列。
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_series_source_key
             ON media_series(source_key) WHERE source_key IS NOT NULL",
        (),
    )
    .await?;
    // BUG-475：剧集级删除封禁（用户显式删剧后，禁止自动路径按 source_key 重建）。
    // 与 `media_episode_removed`（分集摘除墓碑）同一哲学：**用户显式删除 > 系统自动重建**。
    // 没有这条，用户删掉一个 TG 自动成剧后，monitor 重启（立即 tick）重跑缓存任务 /
    // `reconcile_unfiled_items` 会按 `source_key` 把剧集重新建回来 —— 即「删了又回来，像病毒」。
    // 表只存 key + 删除时刻；带来源键的剧集被删即记一行，自动成剧路径（见 `ensure_series` /
    // `file_items_into_series`）查到即放弃重建。手工剧集（source_key = NULL）本就无重建路径，
    // 不需要也不写这条。
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media_series_removed (
             source_key TEXT PRIMARY KEY,
             removed_at  INTEGER NOT NULL
         )",
        (),
    )
    .await?;
    // 旧库兼容：media_episode 补**合并溯源**列（BUG-037）。
    //
    // 为什么存标题快照而不是来源剧集 id：合并会把源剧集**删除**，id 立刻悬空，
    // 前端就再也显示不出「这条原来是哪部剧的」。原始集号同理 —— 合并要重编集号
    // （位置必须在该季唯一有序），若不留下原号，用户就分不清搬过来的 `1-2` 与
    // 本地原有的 `1,2` 谁是谁。
    for (col, ty) in [
        ("origin_series_title", "TEXT"),
        ("origin_episode_no", "INTEGER"),
        // 合集范围（BUG-039）：一个文件含多集（如「1-2集合集」）时，
        // 记录占用区间的终点；NULL = 单集。槽位身份仍是起点 episode_no。
        ("episode_no_end", "INTEGER"),
        // BUG-1350：用户显式指定主版本后自动选主整体短路；quality_label 只展示不参与选主。
        // 只走 migrate 的 ALTER，不进建表批（旧库→新代码必须可迁移）。
        ("primary_locked", "INTEGER NOT NULL DEFAULT 0"),
        ("quality_label", "TEXT"),
    ] {
        let probe = conn
            .prepare(&format!(
                "SELECT 1 FROM pragma_table_info('media_episode') WHERE name = '{col}'"
            ))
            .await?;
        let exists = probe.query(()).await?.next().await?.is_some();
        if !exists {
            conn.execute(
                &format!("ALTER TABLE media_episode ADD COLUMN {col} {ty}"),
                (),
            )
            .await?;
        }
    }
    // ── BUG-1051：分集切分子号 episode_part + 唯一键四元组（迁移主体见下方） ──
    //
    // 为什么必须有：剧集侧一直有 title + description 两栏（详情页能读出剧名与简介），
    // 条目侧却只有 title。于是 caption 的正文无处安放，只能被塞进 title 里，
    // 表现就是「剧集正确、视频错误」：同一条消息，剧集详情页标题干净、介绍完整，
    // 点开视频却是一整段原文（标题 + 正文 + 标签行）。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('media_item') WHERE name = 'description'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute("ALTER TABLE media_item ADD COLUMN description TEXT", ())
            .await?;
    }
    // 一次性回填历史行（见 `backfill_item_text`）。必须在补列**之后**。
    backfill_item_text(conn).await?;

    // BUG-256：存量「title = 落盘原始文件名」的行，写入逻辑改了也救不回
    // （COALESCE 让空串永不覆盖），只能一次性回填（源：media_message.caption 首行）。
    // 必须在 `backfill_item_text` **之后**：先让「整段原文」行被切成干净标题，
    // 避免同一行被两条迁移先后改写。
    let raw_fixed = backfill_raw_file_titles(conn).await?;
    if raw_fixed > 0 {
        eprintln!(
            "[media] raw file-name titles backfilled from caption first line (one-time): {raw_fixed} row(s)"
        );
    }

    // 分集行上的内容文案搬进条目、死列腾空（见 `collapse_episode_text`）。
    // 必须在 `backfill_item_text` **之后**：先让条目的介绍位就位（含从 caption 切出来的），
    // 再处理「条目仍为空而分集有」的那一格，否则会互相覆盖。
    let (filled, diverged) = collapse_episode_text(conn).await?;
    if filled > 0 || diverged > 0 {
        eprintln!(
            "[media] episode text collapsed into items: filled={filled} item_wins={diverged}"
        );
    }
    // BUG-281：分集继承剧集介绍（相册组的 caption 只挂在一条消息上，其余分集
    // 介绍全空）。必须在 `collapse_episode_text` **之后**：先处理「条目为空而
    // 分集有」的搬运，再按「剧集有介绍」补剩下的空位，两条迁移互不覆盖。
    // 每条回填都追得到来源剧集（返回值带 per-series 计数），日志原样留痕。
    let (desc_filled, desc_series) = backfill_episode_desc_inherit(conn).await?;
    if desc_filled > 0 {
        eprintln!(
            "[media] episode descriptions inherited from series (one-time): \
             {desc_filled} episode(s) across {} series; per-series filled: {:?}",
            desc_series.len(),
            desc_series
        );
    }
    // BUG-571：组内 caption 的**首行**回填（标题曾被压成筛选词/剧名额，导致 N-1 条视频
    // 与第 1 条同名、用户分不清哪一集）。必须在 `backfill_episode_desc_inherit`
    // **之后**：先让结构/介绍位稳定，再动标题（两条迁移互不覆盖）。
    let title_restored = restore_group_titles(conn).await?;
    if title_restored > 0 {
        eprintln!(
            "[media] item titles restored from group caption first line (one-time, BUG-571): \
             {title_restored} item(s)"
        );
    }
    // v2：重放 ingest 优先级（own caption → group caption），追回 v1 启发式漏网
    // 的兜底标题（活体对拍 3/7 后补，BUG-571）。
    let title_restored_v2 = restore_group_titles_v2(conn).await?;
    if title_restored_v2 > 0 {
        eprintln!(
            "[media] item titles re-derived via ingest precedence (one-time, BUG-571 v2): \
             {title_restored_v2} item(s)"
        );
    }
    // v3：收敛到 clean_title 精确形态，统一净化样式（用户 2026-10-30 拍板，BUG-571）。
    let title_restored_v3 = restore_group_titles_v3(conn).await?;
    if title_restored_v3 > 0 {
        eprintln!(
            "[media] item titles normalized to cleaned form (one-time, BUG-571 v3): \
             {title_restored_v3} item(s)"
        );
    }
    // v4：组内标题逐字重复 ⇒ 改用条目自身文件名（BUG-624）。必须排在 v3 之后：
    // v1~v3 会把标题收敛到组 caption 首行，v4 只修「收敛后仍重复」的那部分。
    let title_split = split_duplicate_group_titles(conn).await?;
    if title_split > 0 {
        eprintln!(
            "[media] duplicated group titles replaced by per-item file names (one-time, BUG-624): \
             {title_split} item(s)"
        );
    }
    // 同槽多来源（BUG-039）：同一 (season, episode_no) 槽位的主条目之外的
    // 备用来源。item_id 全表唯一（同一内容只会是某一集的来源，不会同时挂两集）。
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media_episode_source (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            episode_id INTEGER NOT NULL,
            item_id    INTEGER NOT NULL UNIQUE,
            created_at INTEGER NOT NULL,
            UNIQUE(episode_id, item_id)
        )",
        (),
    )
    .await?;

    // （`media_episode_skip_segment` 的建表不在此处：它必须早于 BUG-753 的迁移段，
    //  故建在迁移之前，见上文。）

    // ── 集级图片挂载（BUG-168）──
    //
    // 一集可挂 1..n 张图，同一张图也可挂到多集（主键 (episode_id, item_id) 去重，
    // `sort_no` 保住前端给的顺序）。与 `media_episode_source`（播放来源，只认 video）
    // 语义正交：这里挂的是**浏览位**图片，永远不进播放序列。
    //
    // libsql 本地后端不强制外键，级联清理用触发器表达（与 `trg_media_episode_cleanup_sources`
    // 同一纪律：⚠️ 先 DROP 再 CREATE，避免旧触发器定义残留）。
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS media_episode_image (
            episode_id INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            sort_no    INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (episode_id, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_episode_image_item ON media_episode_image(item_id);
        DROP TRIGGER IF EXISTS trg_media_episode_image_cleanup_episode;
        CREATE TRIGGER trg_media_episode_image_cleanup_episode
            AFTER DELETE ON media_episode
            FOR EACH ROW
            BEGIN
                DELETE FROM media_episode_image WHERE episode_id = OLD.id;
            END;
        DROP TRIGGER IF EXISTS trg_media_episode_image_cleanup_item;
        CREATE TRIGGER trg_media_episode_image_cleanup_item
            AFTER DELETE ON media_item
            FOR EACH ROW
            BEGIN
                DELETE FROM media_episode_image WHERE item_id = OLD.id;
            END;
        "#,
    )
    .await?;
    // 数据层兜底：只有 photo 条目能挂进图片位（路由层会先给可读的 422，这里拦住
    // 一切绕过路由的写路径——与 BUG-044 的触发器守门同一思路）。
    conn.execute_batch(
        r#"
        DROP TRIGGER IF EXISTS trg_media_episode_image_photo_only_ins;
        CREATE TRIGGER trg_media_episode_image_photo_only_ins
            BEFORE INSERT ON media_episode_image
            FOR EACH ROW
            WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'photo'
            BEGIN
                SELECT RAISE(ABORT, 'episode image must be a photo item');
            END;
        "#,
    )
    .await?;

    // ── 剧级图片挂载（BUG-1051）──
    //
    // 「图片不选目标集时入剧但不入集」：没有 episode 目标、但指定了剧的图片挂这里。
    // 与集级挂图语义正交：series 级图片不进任何分集、不进播放序列。
    // libsql 本地后端不强制外键，级联清理照旧用触发器表达（先 DROP 再 CREATE）。
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS media_series_image (
            series_id  INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            sort_no    INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER,
            PRIMARY KEY (series_id, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_series_image_item ON media_series_image(item_id);
        DROP TRIGGER IF EXISTS trg_media_series_image_cleanup_series;
        CREATE TRIGGER trg_media_series_image_cleanup_series
            AFTER DELETE ON media_series
            FOR EACH ROW
            BEGIN
                DELETE FROM media_series_image WHERE series_id = OLD.id;
            END;
        DROP TRIGGER IF EXISTS trg_media_series_image_cleanup_item;
        CREATE TRIGGER trg_media_series_image_cleanup_item
            AFTER DELETE ON media_item
            FOR EACH ROW
            BEGIN
                DELETE FROM media_series_image WHERE item_id = OLD.id;
            END;
        DROP TRIGGER IF EXISTS trg_media_series_image_photo_only_ins;
        CREATE TRIGGER trg_media_series_image_photo_only_ins
            BEFORE INSERT ON media_series_image
            FOR EACH ROW
            WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'photo'
            BEGIN
                SELECT RAISE(ABORT, 'series image must be a photo item');
            END;
        "#,
    )
    .await?;

    // ── BUG-044 规则级不变量：剧集分集与备用源**只能是视频** ──
    //
    // 「图片是浏览点，与视频无关」——播放一个视频永远不能播到一张图片。
    // 该不变量不能靠调用方逐个守（自动成剧、手动添加、合并、将来任何新写路径
    // 都会漏），而是用**触发器**在数据层表达：任何写路径试图把非视频条目挂成
    // 分集 / 备用源，数据库直接拒绝。条目不存在（kind 查不到 = NULL）同样拒绝：
    // 挂一个未知条目当分集与挂一张图片当分集是同一类错误状态。
    //
    // 先清历史脏数据（旧版本自动成剧曾把整组 TG 相册连同图片一起编成剧集；
    // 2026-10-15 回归修复：第 4 轮「照片各自成集」又产生了 50 条照片分集），
    // 失去全部分集的剧集随之删除（纯图组从来不该是「剧集」）。
    // **字节与条目不受影响**：只摘 `media_episode` 行，`media_item`（含 file_path）
    // 原样保留 —— 照片回到「库内内容」位，可检索、可浏览，只是不再占用集号。
    let mut affected_series: Vec<i64> = Vec::new();
    {
        let stmt = conn
            .prepare(
                "SELECT DISTINCT series_id FROM media_episode
                  WHERE item_id IN (SELECT id FROM media_item WHERE kind IS NOT 'video')",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            affected_series.push(r.get(0)?);
        }
    }
    conn.execute(
        "DELETE FROM media_episode
          WHERE item_id IN (SELECT id FROM media_item WHERE kind IS NOT 'video')",
        (),
    )
    .await?;
    // 播放源**只认 video**：图片永远不能成为某个分集的播放源。
    conn.execute(
        "DELETE FROM media_episode_source
          WHERE item_id IN (SELECT id FROM media_item WHERE kind IS NOT 'video')",
        (),
    )
    .await?;
    for sid in affected_series {
        let empty = conn
            .prepare("SELECT COUNT(*) FROM media_episode WHERE series_id = ?1")
            .await?
            .query(params![sid])
            .await?
            .next()
            .await?
            .map(|r| r.get::<i64>(0).map(|n| n == 0))
            .transpose()?
            .unwrap_or(true);
        if empty {
            conn.execute("DELETE FROM media_series_tag WHERE series_id = ?1", params![sid])
                .await?;
            conn.execute("DELETE FROM media_series WHERE id = ?1", params![sid])
                .await?;
        }
    }
    // kind 必须反映实际构成（BUG-044 残留：只摘图片分集不重算 kind，幸存的
    // 混编 collection/album 分集已全视频，徽标却仍是「相集」——展示与事实脱节）。
    //
    // BUG-258：这条纠正是**一次性**的（见 [`normalize_series_kind_once`]）。
    // 此前它每次启动都跑，而它的护栏「分集全是 video/photo」早已恒真 ——
    // 结果不是「纠正错误徽标」，而是「抹掉用户刚选的类型」：三个选项里
    // `collection/album` 永远不可达，用户保存成功、重启后被静默改回。
    // 现在存量库仍被纠正一次，此后类型选择被尊重。
    let kind_fixed = normalize_series_kind_once(conn).await?;
    if kind_fixed > 0 {
        eprintln!("[media] series kind normalized to 'series' (one-time): {kind_fixed} row(s)");
    }
    // 剧集分集**只能是视频**（BUG-044 用户裁定，最高优先级）：
    //   「图片是浏览点，与视频完全无关。播放一个视频永远不能播到一张图片。
    //     剧集分集与备用源只能是视频；图片不参与成剧、不参与编集、不参与集号排序。」
    //
    // ⚠️ 2026-10-15 回归修复：第 4 轮曾以「剧集是通用归档容器」为由把分集放宽到
    // `video | photo`，用户随即裁定那是**基础逻辑错误** —— 下载的图片与视频混用
    // 「集」。实测生产库：50 条真实照片分集、31 个纯图剧集（photo-only 组每张照片
    // 各自成集）。故触发器回到 video-only，并新增一次性启动修复摘除历史照片分集
    // （见 [`detach_non_video_episodes_once`]）。
    //
    // 图片的归属只有两处，都不占集号：
    //   - 混编组（组内有视频）：挂到它之前最近的视频所在集的**图片位**
    //     （`media_episode_image`，触发器 `*_photo_only_*` 已锁死只能挂 photo）；
    //   - photo-only 组：只完成 T0 登记（`media_item` 行），作为库内内容可检索。
    //
    // **唯一剩下的硬门是播放源**：`media_episode_source` 只接受 video ——
    // 「播放视频时播放到图片」这个错误从此在结构上不可表达，而不是靠展示层自觉。
    //
    // ⚠️ 退役的旧触发器必须**显式 DROP**：`CREATE TRIGGER IF NOT EXISTS` 只防「重复创建」，
    // 不会让**另一个名字**的旧触发器失效。第 4 轮新增的 `*_media_only_*`（放行 photo）
    // 与 BUG-044 最初的 `*_video_only_*` 是两套名字，收敛只能靠 DROP，不能靠重建。
    conn.execute_batch(
        r#"
        DROP TRIGGER IF EXISTS trg_media_episode_video_only_ins;
        DROP TRIGGER IF EXISTS trg_media_episode_video_only_upd;
        DROP TRIGGER IF EXISTS trg_media_episode_media_only_ins;
        DROP TRIGGER IF EXISTS trg_media_episode_media_only_upd;
        -- BUG-190：旧版守卫引用了会被 DROP/RENAME 的 media_episode 表，
        -- SQLite 在 ALTER TABLE RENAME 时会重解析全部触发器并报错；显式退役，
        -- 换成只依赖 media_item 自身列的不可变守卫（同名重建也防陈旧定义）。
        DROP TRIGGER IF EXISTS trg_media_item_kind_mount_guard_upd;
        DROP TRIGGER IF EXISTS trg_media_item_kind_immutable_upd;
        "#,
    )
    .await?;
    for trigger_sql in [
        // 条件必须**显式判 NULL**：`kind` 为 NULL 有两种成因（条目不存在 / kind 列为空），
        // 而 `NULL NOT IN (...)` 求值为 NULL 而非真 —— 只写 NOT IN 会让「不存在的条目」
        // 堂而皇之成为分集（悬空外键）。两种成因都不合法，故 OR 并列。
        "CREATE TRIGGER IF NOT EXISTS trg_media_episode_video_only_ins
             BEFORE INSERT ON media_episode
             FOR EACH ROW
             WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NULL
                  OR (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'video'
             BEGIN
                 SELECT RAISE(ABORT, 'episode item must be an existing video item');
             END",
        "CREATE TRIGGER IF NOT EXISTS trg_media_episode_video_only_upd
             BEFORE UPDATE OF item_id ON media_episode
             FOR EACH ROW
             WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NULL
                  OR (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'video'
             BEGIN
                 SELECT RAISE(ABORT, 'episode item must be an existing video item');
             END",
        "CREATE TRIGGER IF NOT EXISTS trg_media_episode_source_video_only_ins
             BEFORE INSERT ON media_episode_source
             FOR EACH ROW
             WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'video'
             BEGIN
                 SELECT RAISE(ABORT, 'episode source item must be a video item');
             END",
        "CREATE TRIGGER IF NOT EXISTS trg_media_episode_source_video_only_upd
             BEFORE UPDATE OF item_id ON media_episode_source
             FOR EACH ROW
             WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NOT 'video'
             BEGIN
                 SELECT RAISE(ABORT, 'episode source item must be a video item');
             END",
        // ── BUG-190：`kind` 的 UPDATE 侧不变量（一条覆盖三条生产写路径）──
        //
        // `upsert_media_item` 的 `kind = excluded.kind`、`backfill_item_bytes` 的
        // `COALESCE(?3, kind)`、`patch.kind` 的 `kind = ?6` 是三条**写路径**；
        // 任何一条路径改写已登记条目的 kind，都能让「一个 P 同时挂在
        // media_episode_image 与 media_episode_source」成为现实。逐条给写路径打补丁
        // 必然漏（将来第四条路径又漏），故把规则放在数据层：有了真 kind 就不得再变
        // —— 错误状态在结构上不可表达。
        //
        // 两条例外是**登记语义本身**（BUG-248 回归测试实证）：
        //   · OLD.kind IS NULL：T0 登记时元数据未到，补强必须能写第一个 kind；
        //   · OLD.kind = 'file'：'file' 是「没有元数据」推出来的占位，元数据到位后
        //     `strengthen_registered_item` 的单向升级（'file' → 'video' 等）是合法
        //     补强，不是 BUG-190 要拦的「注册后再改写」；反方向的降级由 Rust 侧
        //     `patch_kind` 的单向规则挡住，触发器只拦真 kind 之间的改写。
        "CREATE TRIGGER IF NOT EXISTS trg_media_item_kind_immutable_upd
             BEFORE UPDATE OF kind ON media_item
             FOR EACH ROW
             WHEN NEW.kind IS NOT OLD.kind AND OLD.kind IS NOT NULL AND OLD.kind IS NOT 'file'
             BEGIN
                 SELECT RAISE(ABORT, 'BUG-190: media_item.kind is immutable after registration');
             END",
    ] {
        conn.execute(trigger_sql,()).await?;
    }

    // ── BUG-124 规则级不变量：删分集必须同时清掉它挂的备用源行 ──
    //
    // 缺陷原形：三个删除入口（`remove_episode` / `delete_series` / `delete_media_item`）
    // 只 `DELETE FROM media_episode`，从不碰 `media_episode_source`。而该表 `item_id`
    // 是**全表 UNIQUE**，孤儿行仍占着那个名额 —— 此后把该条目挂到**任何**分集都会
    // `UNIQUE constraint failed: media_episode_source.item_id`（报错，不是静默失败）；
    // 该表无外键级联、跨进程重启仍残留，条目被永久锁死，用户无法自愈。
    //
    // 为什么用触发器，而不是在三个入口各补一句 DELETE（BUG-110 的教训）：「逐点打补丁」
    // 意味着下一条新写路径必然又漏。触发器一处生效，覆盖全部现有入口与**将来任何新增入口**。
    // 这与上面 BUG-044 用触发器守「备用源只能是视频」是同一思路。
    //
    // ⚠️ 退役触发器必须**显式 DROP**：`CREATE TRIGGER IF NOT EXISTS` 只防「重复创建」，
    // 既不会让**另一个名字**的旧触发器失效，也不会在触发器**定义变更**时刷新它。BUG-044
    // 已踩过这个坑（旧触发器留在已升级的库上，全新库单测测不出来，表现为「剧集建成却 0 分集」）。
    // 故沿用该处写法：先 DROP 再 CREATE，确保已升级库上跑的一定是当前定义。
    conn.execute_batch("DROP TRIGGER IF EXISTS trg_media_episode_cleanup_sources;")
        .await?;
    // 触发器语句**单独 execute，不放进建表批**（BUG-032：批里只允许新旧库都存在的对象）。
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS trg_media_episode_cleanup_sources
             AFTER DELETE ON media_episode
             FOR EACH ROW
             BEGIN
                 DELETE FROM media_episode_source WHERE episode_id = OLD.id;
                 -- BUG-753：跳过区间按来源存在，随分集一起清 —— 否则同一 episode_id
                 -- 被复用时，旧区间会「复活」并跳到新内容上（静默、不可察觉）。
                 DELETE FROM media_episode_skip_segment WHERE episode_id = OLD.id;
             END",
        (),
    )
    .await?;
    // 清理历史孤儿行（一次全量）。**必须放在触发器创建之后**：触发器只对创建**之后**的
    // DELETE 生效，无法追溯清理「建触发器之前」已产生的孤儿行 —— 包括本次迁移早段的启动
    // 修复（删非法分集）以及历史版本留下的残留。故触发器管将来，这条 DELETE 管过去。
    // 判据与验收一致：`episode_id` 在 `media_episode` 里已找不到的备用源行。
    conn.execute(
        "DELETE FROM media_episode_source
          WHERE episode_id NOT IN (SELECT id FROM media_episode)",
        (),
    )
    .await?;

    boot_migrate_stage("marker_backfills", t_stage, String::new());
    let t_stage = Instant::now();
    // ── BUG-113 ①：条目尺寸回填（一次性，幂等）──
    //
    // `media_item.width/height` 列存在但**从未被写**（活库 715/715 为 NULL）。
    // TG 侧的事实一直在 `media_message`（同步时已抓 DocumentAttributeVideo.w/h），
    // 缺的是「消息 → 条目」这一段。这里按 `ref = "<channel>:<message>"` 一次性补齐，
    // 只写 NULL 行 —— 幂等，不覆盖后续更准的值。
    //
    // ⚠️ 刻意**不用** `UPDATE ... SET x = (SELECT ... WHERE ... = i.ref)` 那种相关子查询：
    // 实测在 libsql 上它静默匹配 0 行（同一表达式写成 JOIN 能命中 34 行），
    // 迁移「执行成功但什么也没做」是最难发现的一类空转。改成 Rust 侧显式两步：
    // 先取待补行，再逐条点查（本地 sqlite，715 行 <100ms，启动时一次）。
    let dims_filled = backfill_item_dims_from_messages(conn).await?;
    boot_migrate_stage("dims_backfill", t_stage, format!("filled={dims_filled}"));
    if dims_filled > 0 {
        eprintln!("[media] BUG-113: backfilled item dimensions for {dims_filled} row(s)");
    }

    // ── BUG-113 ②：清理「自己挂自己」的备用源行（一次性，幂等）──
    //
    // 缺陷原形：`media_episode_source` 的语义是「同一集的**其他**来源」，
    // 但活库 12/12 行都是 `s.item_id = e.item_id`（自挂）。来源是
    // `converge_duplicate_episode_claims`：它把「被合并掉的重复认领」降级为备用源，
    // 而当两条分集认领的是**同一个条目**时，降级出来的就是主条目自己。
    //
    // 后果不只是「多一行」：前端按 sources 渲染「N 源」，于是同一集显示
    // 「主版本」+「主版本（备用）」，且给用户一个「切为主版本」按钮 —— 目标就是
    // 当前主版本，点了没反应（`switch_episode_source` 见 primary == item_id 直接返回）。
    conn.execute(
        "DELETE FROM media_episode_source
          WHERE EXISTS (SELECT 1 FROM media_episode e
                         WHERE e.id = media_episode_source.episode_id
                           AND e.item_id = media_episode_source.item_id)",
        (),
    )
    .await?;

    // ── BUG-292/297（D22-A④）：条目**只能被一条分集认领** ──
    //
    // 缺陷原形：`media_episode` 只有 `UNIQUE(series_id, season, episode_no)`，没有
    // `UNIQUE(item_id)` ⇒ 同一个 `media_item` 可同时被两部剧的分集认领（实测生产库
    // 3→5 对重复剧集、12 条双认领条目）。直接加唯一索引会在存量重复上失败，故
    // **先收敛再加约束**（AGENTS §D7：schema 变更必须配「旧库→新代码」迁移）。
    let (converged, pruned) = converge_duplicate_episode_claims(conn).await?;
    if converged > 0 || pruned > 0 {
        eprintln!(
            "[media] duplicate episode claims converged (one-time): \
             {converged} claim(s) dropped, {pruned} empty auto series pruned"
        );
    }
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_media_episode_item_unique \
             ON media_episode(item_id)",
        (),
    )
    .await?;

    // ── BUG-126 规则级不变量：用户摘除的内容不得被**自动路径**重新编回 ──
    //
    // 缺陷原形（BUG-112 取证实测）：`append_episodes_ranged` 只按**当前** `media_episode`
    // 行去重，`remove_episode` 也不留任何「已摘除」记录 —— 于是同一 TG 组下一次重新缓存
    // （自动成剧）会把用户刚摘掉的条目**原样编回**，表现为「删了又回来」。
    //
    // 修法：摘除分集时写一条墓碑 `(series_id, item_id)`，自动路径追加时跳过命中墓碑的
    // 候选条目；用户**显式**再加（`add_episode` / `append_episodes` /
    // `attach_episode_source` / `merge_series`）清掉墓碑 —— 用户意图高于系统惯例，
    // 否则误删后再也加不回来，等于把 bug 修成另一个 bug。
    //
    // 身份取「内容」`(series_id, item_id)` 而非「槽位」`(series_id, season, episode_no)`：
    // `remove_episode` 会重排该季后续集号，槽位在删掉中间一集后整体位移，拿它做墓碑会出现
    // 「删了 E1 却把 E2 的位置也封掉」这类怪事；内容身份跨重编号稳定。
    //
    // ── 跨剪枝存活（BUG-126 追加）──
    // `prune_empty_series` 会在剧集 0 分集时**删掉剧集行**，触发器随之清墓碑；若该剧是 TG
    // 自动成剧（有 `source_key`），下次同组同步会按 `source_key` 重建剧集（**新 id**），
    // 旧墓碑 `(旧 series_id, item_id)` 不再匹配 → 条目复活。用户场景**真实命中**：一个只有
    // 1~2 张图的组，把图**全部**移除 → 剧集被剪枝 → 下次同步图全回来。
    //
    // 修法：墓碑额外**快照**该剧当时的 `source_key`。它是「TG 自动成剧的幂等来源键」
    // （`media_series.source_key`，带 `WHERE source_key IS NOT NULL` 唯一索引，且有
    // `find_series_by_source_key` 反查）—— 重建后 **id 变、key 不变**，故 key 是稳定身份。
    // 匹配条件：`series_id = ?` **或** `(source_key IS NOT NULL AND source_key = ?)`。
    // 手工建的剧集没有来源键（key = NULL），第二个条件恒假，仍只靠 series_id。
    //
    // 表**单独** `CREATE TABLE IF NOT EXISTS`，不进上面的建表批（BUG-032：批里只允许出现
    // 新旧库都存在的对象；新表虽然安全，但保持与 `media_episode_source` 同一写法更好审）。
    conn.execute(
        "CREATE TABLE IF NOT EXISTS media_episode_removed (
            series_id  INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            removed_at INTEGER NOT NULL,
            source_key TEXT,
            PRIMARY KEY (series_id, item_id)
        )",
        (),
    )
    .await?;
    // 旧库补列（BUG-032 纪律）：**单独** `pragma_table_info` 探测 + `ALTER TABLE ADD COLUMN`，
    // 绝不把新列塞进任何批、也不让批里出现引用它的语句 —— 否则旧库首次启动会整批失败，
    // `Store::open` 回落空库，表现得像「用户数据全没了」。
    let probe = conn
        .prepare(
            "SELECT 1 FROM pragma_table_info('media_episode_removed') WHERE name = 'source_key'",
        )
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute(
            "ALTER TABLE media_episode_removed ADD COLUMN source_key TEXT",
            (),
        )
        .await?;
    }
    // 剧集被删时连带清墓碑，否则行会泄漏。用触发器而非逐入口补 DELETE（BUG-110/124 教训）：
    // 删 `media_series` 的入口有三个 —— `delete_series`、`prune_empty_series`、以及本函数
    // 早段的空剧集清理 —— 将来还会更多，逐点打补丁必漏。
    //
    // ⚠️ **只清 `source_key IS NULL` 的墓碑**：手工剧集（无来源键）没有任何路径会重建它
    // （自动成剧的 `find_series_by_source_key` 只按非空 key 反查），清掉是安全的；而
    // **带来源键的墓碑必须活过剧集删除** —— 否则上面的跨剪枝识别白做，自动路径重建后
    // 立刻复活。带键墓碑的最终清理走**用户显式**路径 `delete_series_explicit`。
    //
    // ⚠️ 关联条件只用**同名字段** `series_id = OLD.id`。`media_series.id` 与 `media_episode.id`
    // 都是小整数自增，跨表借位关联（如 `episode_id = OLD.id`）会在小整数区间**偶然命中**
    // 别的表的行 —— 那不是「几乎不会发生」，是「迟早会」。故此处刻意不做任何跨表关联。
    //
    // ⚠️ 与 BUG-044 / BUG-124 同一纪律：先 DROP 再 CREATE。`CREATE TRIGGER IF NOT EXISTS`
    // 只防重复创建，**不会**在触发器定义变更时刷新已升级库上的旧定义。
    conn.execute_batch("DROP TRIGGER IF EXISTS trg_media_series_cleanup_removed;")
        .await?;
    conn.execute(
        "CREATE TRIGGER IF NOT EXISTS trg_media_series_cleanup_removed
             AFTER DELETE ON media_series
             FOR EACH ROW
             BEGIN
                 DELETE FROM media_episode_removed
                  WHERE series_id = OLD.id AND source_key IS NULL;
             END",
        (),
    )
    .await?;
    Ok(())
}

// ────────────────────────────── 视图类型 ──────────────────────────────

/// 标签引用（挂在内容或剧集上的轻量结构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagRef {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
}

/// 标签 + 使用计数（标签云/侧栏用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagView {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
    pub item_count: i64,
    pub series_count: i64,
}

/// 标记 + 挂载计数（标记列表用）。
///
/// BUG-1274（WM10）：标记是独立功能，与 [`TagView`] / `media_tag` **零共享**。
/// 只承载「标记项定义 + 有多少 item 挂了它」，不参与标签云/侧栏。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkView {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
    pub item_count: i64,
}

/// 水印名单项视图（`watermark_blacklist` 表）。
/// 2026-12-11 从纯黑名单扩为三态：black=标黑 / white=白 / middle=中间态。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlacklistView {
    pub id: i64,
    pub text: String,
    pub state: String,
    pub created_at: i64,
}

/// 名单条目的合法状态；非法值一律按 black 处理（不静默建第四态）。
pub fn watermark_list_state_or_black(raw: &str) -> &'static str {
    match raw.trim() {
        "white" => "white",
        "middle" => "middle",
        _ => "black",
    }
}

/// 一条「已落盘字节」的引用：清理链的最小工作单元（条目 id + 归属 + 路径）。
///
/// 只描述字节，不描述剧集/分集——缓存模块不得认剧集（MEDIA-DESIGN §0）。
#[derive(Debug, Clone)]
pub struct CachedBytes {
    pub id: i64,
    /// 来源域：`tg` / `local` …
    pub source: String,
    pub ref_key: String,
    pub file_path: String,
}

/// 缓存工作集的**带标题**视图——清理预览要让人认得出「删的是哪几条」，
/// 只给 id 的清单等于让用户盲选（与「待拍板只给编号」同一类错误）。
#[derive(Debug, Clone, Serialize)]
pub struct CachedBytesDetail {
    pub id: i64,
    pub title: String,
    pub source: String,
    pub ref_key: String,
    pub file_path: String,
    /// 内容 hash（D24-A / BUG-309）：清理链据此做引用计数 release，归零才真删字节。
    /// 序列化时省略（它是清理内部量，不是前端展示字段）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
}

/// 内容条目（资料库行）。`poster` 为前端生成的 data-uri 缩略图。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: i64,
    pub source: String,
    #[serde(rename = "ref")]
    pub ref_key: String,
    pub title: String,
    /// **只读来源事实**（D24-A / BUG-310）：这条内容**第一次**被写下的名字
    /// （caption 首行 / 来源原文）。用户改名只写 `title`，本字段永不随改名而变 ——
    /// 显名规则「用户自定义集名 ＞ 剧名+集号 ＞ 来源原文」里的「来源原文」即它。
    /// `None` = 来源确实无题（如无 caption 的 TG 视频）。
    #[serde(rename = "sourceTitle", skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    /// 介绍（caption 首行之外的部分）。与剧集 `description` **同源同切法** ——
    /// 同一条 TG 消息自动成剧时，剧集与条目必须给出同一份「标题 + 介绍」，
    /// 否则用户在剧集详情页看到正确的名与简介、点开同一条视频却只有一整坨 caption
    /// （「剧集正确、视频错误」）。
    pub description: Option<String>,
    pub kind: String,
    pub file_path: Option<String>,
    /// 库根解析后的绝对路径（byte-ownership P2）。`file_path` 是**库内规范形式**
    ///（归仓成功 = 库根相对路径；降级/外部 = 原样绝对路径），前端展示与导出
    /// 需要的是文件真实位置 —— 由 `attach_bytes_presence` 在出口统一解析填充
    ///（`file_path` 为 None 时本字段同样缺席）。
    #[serde(rename = "absolutePath", skip_serializing_if = "Option::is_none")]
    pub absolute_path: Option<String>,
    pub poster: Option<String>,
    pub size: Option<i64>,
    pub duration: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub added_at: i64,
    pub tags: Vec<TagRef>,
    pub series_id: Option<i64>,
    pub series_title: Option<String>,
    /// 该条目在所属剧集里的槽位（季 / 集号 / 合集终点）—— D24-A / BUG-310 显名规则
    /// 「剧名+集号」需要集号才能拼出「剧名 S1E3」。条目未入剧时全为 `None`。
    /// 与 `series_title` 同源（同一条 `media_episode` 行，按 season/episode_no 取首条）。
    #[serde(rename = "seriesSeason", skip_serializing_if = "Option::is_none")]
    pub series_season: Option<i64>,
    #[serde(rename = "seriesEpisodeNo", skip_serializing_if = "Option::is_none")]
    pub series_episode_no: Option<i64>,
    #[serde(rename = "seriesEpisodeNoEnd", skip_serializing_if = "Option::is_none")]
    pub series_episode_no_end: Option<i64>,
    /// 所属剧集的分集总数 —— 「单集用剧名」判定（`== 1` 时显名只用剧名，不拼集号）。
    /// 条目未入剧时为 `None`。
    #[serde(rename = "seriesEpisodeCount", skip_serializing_if = "Option::is_none")]
    pub series_episode_count: Option<i64>,
    /// 内容指纹（D24-A / BUG-309 入库；BUG-590 起流端点用它当代理与单飞的
    /// 内容身份键 —— 同 hash 多源共享转码产物）。未算时序列化省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    /// 内容类型（2026-11-06 ②c）：正片/PV/PT/花絮/预告/特典/其他。
    /// 枚举值 = main/pv/pt/omake/trailer/special/other；缺省 'main'。
    /// 与后端强校验一致（PATCH 非枚举值 422），非法状态不可表达。
    pub content_type: String,
    /// 缓存状态（BUG-845 读路径一处派生）：uncached（无字节）/ cached（已落盘可本地播）。
    /// 完整 5 态（含 queued/caching/failed 的实时任务态）由缓存写路径回填，属后续增量。
    pub cache_status: String,
    /// BUG-1043：投递态（`raw`/`proxy`/`unavailable`；手动转码诊断另有 `part`/`live`）。
    /// 与 `cache_status`（字节态）正交，禁止把非 `proxy` 重新包装成播放门控（BUG-979/980）。
    pub delivery_state: String,
    /// BUG-1043：转码态（`none`/`running`/`done`/`failed`）。
    pub transcode_state: String,
    /// BUG-1043：是否需 ffmpeg 才能播，派生判据、不参与门控。
    pub needs_transcode: bool,
    /// 是否带水印（2026-11-06 新需求：入库冲突对比维度之一）。0 = 未标记；1 = 带水印。
    /// ffprobe 难直接判水印，先作人工标记位 + 可选引擎启发式回填。
    pub has_watermark: bool,
    /// BUG-1085：水印判定三态（0 未标 / 1 仅原厂=优质 / 2 第三方脏水印）。
    /// 与 `has_watermark` 正交：前者答「带不带」，本字段答「带的是哪一种」。
    pub watermark_verdict: i64,
    /// 磁盘字节真值（BUG-132）：**唯一**的「这条内容现在能不能本地播」判据。
    ///
    /// 为什么不能沿用 `file_path IS NOT NULL`：那是数据库里的**承诺**不是字节本身 ——
    /// 文件被外部删除 / 下载写成 0 字节时它照样说「有」。前端曾因此落到
    /// `Boolean(item.filePath)` 兜底，与分集视图的 `hasBytes` 形成两套判据。
    /// 现在条目与分集都改由 `probe_cached_bytes()` 探测，且**保留三态**不压成布尔
    /// （`Unknown` = stat 失败但并非不存在，既不声称可播也不复位状态）。
    pub bytes_presence: BytesPresence,
    /// BUG-1208：该源条目已被打包进的 OHC 合集 id 列表（schema=3 文件 uuid）。
    /// 判据取 `media_ohc_membership` 落库事实，非文件大小/类型等替身。
    /// `skip_serializing_if` 保证无归属/老库出口零字段、零视觉回归。
    #[serde(rename = "packedOhcIds", skip_serializing_if = "Vec::is_empty")]
    pub packed_ohc_ids: Vec<String>,
}

/// 剧集列表项（含分集数，卡片墙用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesView {
    pub id: i64,
    pub title: String,
    pub description: Option<String>,
    pub kind: String,
    /// 剧集封面：显式设置优先，否则取首集封面（`cover_item_id` 对应条目的 `poster`）。
    pub poster: Option<String>,
    /// 首集内容 id：封面缺失时前端可回退到该条目的原图（图片类无需生成缩略）。
    pub cover_item_id: Option<i64>,
    /// 首集内容类型：前端据此决定能否直接把该条目当图片用
    /// （video 不能塞进 `<img src>`，需先抽帧）。
    pub cover_kind: Option<String>,
    /// BUG-1300：视频封面取雪碧图的第几格（0-based，NULL = 未指定）。
    /// 与 `cover_item_id` 成对写入、成对渲染，保证「选中帧 = 落库帧 = 渲染帧」。
    pub cover_frame_index: Option<i64>,
    pub year: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
    pub episode_count: i64,
    pub season_count: i64,
    /// 剧集内的**内容构成**（BUG-250）：主页剧集卡必须能体现「有没有视频 / 有没有图片」——
    /// 用户看列表时无法点进每一部去确认，0 也要如实显示（不是省略）。
    pub video_count: i64,
    pub photo_count: i64,
    /// `cover_item_id` 那一条**是否已有字节**（BUG-250）。
    ///
    /// false ⇒ 前端**不得**对它抽帧：`/api/media/items/:id/raw` 对无字节条目必然失败
    /// （video 实测 404），抽帧只会在控制台刷错误。photo 封面不受此限——图片字节
    /// 由 raw 端点现场代理 TG 缩略图（BUG-049），那正是它唯一的图源。
    pub cover_has_bytes: bool,
    /// 该剧集**是否至少有一个分集条目已落盘**（BUG-304 / D18）。
    ///
    /// 与 `cover_has_bytes` 的区别是判据的**主体**：后者只看封面那一条，
    /// 于是「封面是张没缓存的图、正片全在」的剧集会被标成「未缓存」——
    /// 与真实可播性不等价（用户报的「视频里居然存在未缓存」正是这条）。
    /// 本字段回答的是「这部剧里有没有东西」，成品列表据此过滤。
    ///
    /// 谓词同样是 `file_path IS NOT NULL`（缓存承诺），理由见 `ItemQuery::has_bytes`。
    pub has_bytes: bool,
    /// 序列来源标识（BUG-307 临时修复，HTTP 端点 `list_media_series` 据此 post-filter）。
    ///
    /// - `Some("item:<N>")` = D18 自动「单视频=S1E1」便利序列（数据层概念，**不是**群集）
    /// - `Some("tg:group:<chat>:<msg>")` = TG 群组归档的剧集
    /// - `None` = 用户手动建的群集
    ///
    /// `#[serde(skip)]` —— 不下发到前端：内部判据字段，架构重设计（用户 2026-10-14 明确
    /// 「整体需要重新架构设计，当前先进行简单的错误修复」）时可能改名/换字段，不进 API 契约。
    #[serde(skip)]
    pub source_key: Option<String>,
    /// BUG-595：**可归档键** —— 前端「归入已有剧集」时回传给引擎，由引擎据此把
    /// 这一批内容追加进该剧集（而不是按 caption 另建一部）。
    ///
    /// 与 `source_key` 是同一个值，但**导出**：`source_key` 是内部判据（含
    /// `item:<N>` 这类便利序列标识，架构调整时可能改名/换字段），不能进 API 契约；
    /// 前端要的只是「这个 id 能不能被归档」这一件事。
    /// 为 `None` ⇒ 该剧集不是 TG 入库创建的（手动建的没有键），不可归入。
    #[serde(rename = "filingKey", skip_serializing_if = "Option::is_none")]
    pub filing_key: Option<String>,
    /// BUG-613：用户收藏标记（详情五角星 / 媒体库「收藏」筛选的数据源）。
    /// 用户标记不是派生量：不随观看/缓存状态变化，只有显式设置会改它。
    pub favorite: bool,
    pub tags: Vec<TagRef>,
}

/// BUG-657A：单条不播区间（内容绝对秒）。`start`/`end` 均内容绝对秒，`end > start`。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SkipSegment {
    pub start: i64,
    pub end: i64,
}

impl SkipSegment {
    /// 归一化（D2=合并重叠/相邻）：过滤 `end<=start`，按 `start` 升序，合并重叠与相邻
    /// 区间，钳制到 `[0, duration]`（`duration` 缺失时用 `i64::MAX` 即不钳上界）。
    pub fn normalize(mut segs: Vec<SkipSegment>, duration: Option<i64>) -> Vec<SkipSegment> {
        let dur = duration.unwrap_or(i64::MAX);
        segs.retain(|s| s.end > s.start);
        for s in &mut segs {
            s.start = s.start.max(0).min(dur);
            s.end = s.end.max(0).min(dur);
        }
        segs.retain(|s| s.end > s.start);
        segs.sort_by_key(|s| s.start);
        let mut merged: Vec<SkipSegment> = Vec::new();
        for s in segs {
            if let Some(last) = merged.last_mut() {
                if s.start <= last.end {
                    last.end = last.end.max(s.end);
                    continue;
                }
            }
            merged.push(s);
        }
        merged
    }
}

/// 合集宽度：单集 = 1；合集 = 终点 - 起点 + 1（终点必须大于起点才算合集）。
fn epi_width(no: i64, end: Option<i64>) -> i64 {
    end.filter(|e| *e > no).map(|e| e - no + 1).unwrap_or(1)
}

/// 该表是否有某列（旧库兼容判据；`pragma_table_info` 参数不可绑定，故拼表名）。
async fn column_exists(conn: &libsql::Connection, table: &str, column: &str) -> libsql::Result<bool> {
    let stmt = conn
        .prepare(&format!(
            "SELECT 1 FROM pragma_table_info('{table}') WHERE name = ?1 LIMIT 1"
        ))
        .await?;
    let mut rows = stmt.query(params![column]).await?;
    let hit = rows.next().await?.is_some();
    drop(rows);
    Ok(hit)
}

/// 读某来源的不播区间（按 start 升序）。无行 = 该来源全集可播。
async fn load_skip_segments(
    conn: &libsql::Connection,
    episode_id: i64,
    item_id: i64,
) -> libsql::Result<Vec<SkipSegment>> {
    let stmt = conn
        .prepare(
            "SELECT start_sec, end_sec FROM media_episode_skip_segment
              WHERE episode_id = ?1 AND item_id = ?2 ORDER BY start_sec ASC",
        )
        .await?;
    let mut rows = stmt.query(params![episode_id, item_id]).await?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().await? {
        out.push(SkipSegment {
            start: r.get(0)?,
            end: r.get(1)?,
        });
    }
    Ok(out)
}

/// 覆盖写某来源的不播区间（先删后插，同事务由调用方保证）。
async fn replace_skip_segments(
    conn: &libsql::Connection,
    episode_id: i64,
    item_id: i64,
    segs: &[SkipSegment],
) -> libsql::Result<()> {
    conn.execute(
        "DELETE FROM media_episode_skip_segment WHERE episode_id = ?1 AND item_id = ?2",
        params![episode_id, item_id],
    )
    .await?;
    for s in segs {
        conn.execute(
            "INSERT OR IGNORE INTO media_episode_skip_segment
                 (episode_id, item_id, start_sec, end_sec)
             VALUES (?1, ?2, ?3, ?4)",
            params![episode_id, item_id, s.start, s.end],
        )
        .await?;
    }
    Ok(())
}

/// 某一**播放来源**的跳过区间（BUG-753）。
///
/// 不播区间归**播放源（条目）**所有，不归「集」：同一集的每个来源是不同文件、
/// 时长不同。把区间挂在集上，A 来源的区间会在 B 来源上误跳过（内容缺失且界面无感）。
/// `item_id` 是 `media_item` 的 id —— 主源 = `media_episode.item_id`，
/// 备用源 = `media_episode_source.item_id`。
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceSkipSegments {
    pub item_id: i64,
    /// 该来源的不播区间（内容绝对秒，升序、不重叠、end>start）。
    /// 空数组不会下发（`skip_segments_by_source` 只含**有区间**的来源）。
    pub skip_segments: Vec<SkipSegment>,
}

/// 分集（剧集详情页用，内联条目摘要避免二次请求）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeView {
    pub id: i64,
    pub item_id: i64,
    pub season: i64,
    pub episode_no: i64,
    /// BUG-1051：同一集号下的切分子号（0 = 未切分）。camelCase 出口 `episodePart`。
    pub episode_part: i64,
    /// 内容标题 —— **取自条目**（`media_item.title`），不是分集自己的字段。
    ///
    /// 分集是「内容在剧集里的位置」（槽位），标题与介绍属于**内容**。
    /// 曾经的 `media_episode.title` / `media_episode.description` 两列是同一份
    /// 文案的第二份副本，两个写入路径各写一份 —— 于是同一个视频在剧集里叫旧名、
    /// 在媒体库里叫新名，介绍一边有一边空（用户报的「剧集和视频天差地远」）。
    /// 列还在（老库兼容），但**没有任何读写路径再碰它**。
    pub title: Option<String>,
    /// 抽帧缓存路径（**不是**用户选择，只是「有没有现成缩略图」）。
    pub poster: Option<String>,
    /// ★ BUG-709 用户显式选定的这一集主图条目 id。
    ///
    /// `None` = 未设置 ⇒ 走自动推导：本集有挂图取第一张，否则取本集视频的 raw 原始帧。
    /// 与 `poster` 的区别是**定义权**：`poster` 是引擎算的缓存，这个是用户定的。
    pub poster_item_id: Option<i64>,
    /// BUG-960 A：`poster_item_id` 指向条目的内容类型（派生列，非存储）。前端据此决定
    /// 右栏主图渲染走 `/raw`（photo）还是抽帧（video），避免把视频本体塞 `<img>` 出黑块。
    pub poster_item_kind: Option<String>,
    /// ★ BUG-1215 L2：用户选定的**帧序号**（0-based，对应雪碧图 manifest 格子顺序）。
    ///
    /// `None` = 不指定帧 ⇒ 沿用中间帧（与既有行为逐字一致）。
    /// 只在 `poster_item_id` 指向视频条目时有意义；指向图片时忽略本字段。
    /// 有了它，「从这一集视频里挑某一帧作主图」才在数据模型里可表达。
    pub poster_frame_index: Option<i64>,
    pub duration: Option<i64>,
    pub kind: Option<String>,
    /// ★ BUG-783：这一集**此刻就能直放**吗 —— 转码代理（faststart 静态文件）是否已落盘。
    ///
    /// 为什么不复用 `has_bytes`：源文件在盘 ≠ 浏览器放得动。实测（2026-11-04）
    /// `3320-media.mp4` 的 `moov` 在文件**尾部**（未 faststart），浏览器必须几乎
    /// 整段下载完才出第一帧；真正秒开的是引擎产出的 H.264 代理（`-movflags +faststart`）。
    /// 用户裁定「只有可以直接流畅播放的这才叫已缓存」，所以列表的「已缓存」取本字段，
    /// 不取字节存在性。
    ///
    /// 非视频（图片/音频）不经过代理链路 ⇒ 恒 `true`，不会把它们误标成「待优化」。
    pub stream_ready: bool,
    /// 内容介绍 —— 同样取自条目（`media_item.description`）。
    pub description: Option<String>,
    /// ★ BUG-753 多段跳过：**按播放来源**分组的不播区间（内容绝对秒，升序、不重叠、end>start）。
    ///
    /// 只包含**有区间**的来源；某来源不在列表里即「该来源全集可播」。
    /// 存储真源 = `media_episode_skip_segment` 表（`episode_id + item_id` 双键）。
    /// 旧 BUG-657A 的集级单列 `media_episode.skip_segments` 已迁移并按来源拆开后删除
    /// （per-episode 单值会在同集其它来源上误跳过，见 BUG-753 根因）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skip_segments_by_source: Vec<SourceSkipSegments>,
    /// 合并溯源：来源剧集标题快照（源剧集已删除，故存快照而非 id）。None = 不是合并来的。
    pub origin_series_title: Option<String>,
    /// 合并溯源：并入目标前的原始集号。None = 不是合并来的。
    pub origin_episode_no: Option<i64>,
    /// 条目来源（local / tg）。同一内容从多个源进来时，用户靠它与 ref 分辨哪个该删。
    pub source: Option<String>,
    /// 条目来源标识（本地路径 / TG ref）。与 `source` 配对，是分辨「同名不同内容」
    /// 与「同内容多源」的唯一依据 —— 标题与文件名都不可靠。
    #[serde(rename = "ref")]
    pub ref_key: Option<String>,
    /// 合集范围（BUG-039）：该条目占用槽位的终点；NULL = 单集（如 1-2 集合集 → 1, end=2）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode_no_end: Option<i64>,
    /// 同槽备用来源（BUG-039 冲突1）：同一集的其他缓存来源；主条目不在其中，切换即主备互换。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<SourceRef>,
    /// 这一集**当前有没有字节**（BUG-080）：`media_item.file_path IS NOT NULL`。
    ///
    /// 清缓存只删字节、留条目（清字节后条目回到「仅入库」态），条目仍会出现在剧集里 ——
    /// 没有这个布尔，前端无从分辨「有内容、点开能播」与「只剩记录、点了 404」，
    /// 于是清完缓存的分集在外观上与被伪装成可播的正常内容完全一致。
    /// **不新增列**：事实态已经由 `file_path` 表达，这里只是把它读出来。
    pub has_bytes: bool,
    /// 集级挂图（BUG-168）：一集可挂 1..n 张图，同一张图也可挂到多集。
    /// 与 `sources`（播放来源，只认 video）语义正交 —— 这里是**浏览位**，不进播放序列。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<EpisodeImageMeta>,
    /// 这一集**是否还有可重取/可切的 TG 来源**（BUG-261 下发步）：
    ///
    /// 主条目 `source == 'tg'` 且 ref 非空 ⇒ true（集无字节也能凭 ref 重取）；
    /// 主条目不可重取但任一备用源是带 ref 的 TG 条目 ⇒ 同样 true（可切换）。
    /// 两者皆无 ⇒ false（本地条目无 ref，缓存引擎端点只吃 `chatId + messageIds`）。
    ///
    /// **判据刻意不含 `has_bytes`**：有字节的 TG 条目同样 true —— 那正是
    /// 「有更好版本能切换」的前置信号。纯读模型推导，不新增任何列。
    pub has_recacheable_source: bool,
    /// 主版本画面宽（`media_item.width`；缺失 None）—— BUG-113：主版本也要能显示质量，
    /// 否则「切不切」没有可比对象。
    pub width: Option<i64>,
    /// 主版本画面高（`media_item.height`）。
    pub height: Option<i64>,
    /// 主版本字节数（`media_item.size`）。
    pub size: Option<i64>,
    /// 主版本码率 kbps（`size`/`duration` 派生）。
    pub bitrate_kbps: Option<i64>,
    /// 主版本库内相对路径（`media_item.file_path`；未落盘为 None）—— BUG-549。
    #[serde(rename = "filePath", skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    /// BUG-1208：该集主条目已被打包进的 OHC 合集 id 列表（归属表事实出口）。
    /// 由 `get_series` 出口按 item_id 批量附，非逐集查询、非 size/contentType 替身。
    #[serde(rename = "packedOhcIds", skip_serializing_if = "Vec::is_empty")]
    pub packed_ohc_ids: Vec<String>,
    /// 主版本内容指纹（`media_item.content_hash`；未算为 None）—— BUG-528。
    ///
    /// 与 `SourceRef::content_hash` 同一列同一语义：来源行（主 + 备）都要能回答
    /// 「这是哪份内容」。视频没有标题，标题属于剧集，不能拿来标识来源。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    /// 主版本是否带水印（2026-11-06 新需求：入库冲突对比维度之一）。0 = 未标记；1 = 带水印。
    /// 与 `MediaItem::has_watermark` 同一列同一语义；主版本也要能回答「带不带水印」，
    /// 否则并排对比时主版本缺这一维，用户无法判断「哪个更优」。
    pub has_watermark: bool,
    /// BUG-1085：主版本水印判定（同 `MediaItem::watermark_verdict` 三态）。
    pub watermark_verdict: i64,
    /// 内容类型（②c）：从主版本 `media_item.content_type` 投影，剧集详情按它分桶。
    /// 分集只表示槽位，不复制该列；老库缺省 'main'。
    #[serde(rename = "contentType")]
    pub content_type: String,
    /// 缓存状态单一真源（BUG-845）：与 `MediaItem::cache_status` 同调
    /// `derive_cache_status()`，前端状态灯与状态栏只读本字段。
    #[serde(rename = "cacheStatus")]
    pub cache_status: String,
    /// BUG-1043：投递态 / 转码态 / 是否需转码；与缓存字节态正交，不参与门控。
    #[serde(rename = "deliveryState", default)]
    pub delivery_state: String,
    #[serde(rename = "transcodeState", default)]
    pub transcode_state: String,
    #[serde(rename = "needsTranscode", default)]
    pub needs_transcode: bool,
    /// BUG-1056：浏览器能否**原生直解**这一集主条目的底层格式 —— `derive_direct_playable()`
    /// 从 `media_item.format_json` 一处派生的单一真源，前端状态灯据此点亮「不可播放」档。
    /// `None` = 未探测（`format_json` 缺席/解析失败）——「没有信息」≠「解不动」，UI 不据此判死。
    /// 与 `MediaItemView.direct_playable` / `/format` 端点同判据，绝不各自跑黑名单。
    #[serde(rename = "directPlayable", default)]
    pub direct_playable: Option<bool>,
    /// 该集主条目**自己的相册批次键**（`media_item.album_group`；NULL = 无批次信息）。
    ///
    /// BUG-060 ③：前端要靠它把「同批发布的图片」认到**这个视频**头上 ——
    /// 图片的 `albumGroup` 与本字段相等 ⇒ 归属本集。没有这一列，图片只能按
    /// 挂载行分组（挂错了也看不出来），也无法区分「批次缺失」与「批次为空」。
    /// 与 `media_item_source` 无关的纯读列，不新增任何表。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_group: Option<i64>,
}

/// 集级挂图元数据（BUG-168）：`media_episode_image` join `media_item` 的读视图。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeImageMeta {
    /// 图片条目 id（前端据此拼 raw/缩略地址，与图片条目卡同一 resolver）。
    pub item_id: i64,
    /// 原文件落盘路径（`media_item.file_path`；TG 图片按规则不落盘时为 None）。
    pub path: Option<String>,
    /// 缩略/封面位（`media_item.poster`）。
    pub poster: Option<String>,
    /// 磁盘字节真值（`media_item.size`；未落盘为 None）。
    pub bytes: Option<i64>,
    /// 该图**自己的相册批次键**（`media_item.album_group`；NULL = 无批次信息）。
    ///
    /// BUG-060 ③：图册分组键。同批发布的图（含同批视频）共享同一个 `group_id`，
    /// 故「与哪个视频同批」是数据里已有的事实，不必猜挂载顺序。
    /// 注意与**挂载归属**（`media_episode_image.episode_id`）是两个正交事实：
    /// 挂载说「这张图现在挂在哪一集」，批次说「它与谁一起发布」。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_group: Option<i64>,
}

/// 来源质量的三元组 `(像素数, 码率 kbps, 字节数)`（BUG-113）。
///
/// 「哪个源更清晰」必须**可解释**，不能凭先后：像素数（分辨率）是第一判据，
/// 同分辨率比码率（`size * 8 / duration`，时长缺失时退化为 0），再比原始字节。
/// 三者都缺 ⇒ `(0,0,0)`，与其他「同样什么都没记」的源并列 —— 不猜。
///
/// **不新增列**：`media_item` 已有 `width/height/size/duration`，质量是它们的
/// 派生量。存成列会立刻多出第二个真源（列里写 1080p、条目改成 720p 时谁对？）。
pub type SourceQuality = (i64, i64, i64);

/// 把 TG 来源 ref（`<chat_id>:<message_id>`）拆成两个可下发的数字（BUG-549）。
///
/// 前端「跳到该消息」需要 (chatId, messageId)，而 `ref` 是给缓存引擎用的字符串。
/// 让前端自己 `split(':')` 等于把格式约定复制一份到另一门语言 —— 这里拆好再下发，
/// 格式变化只需改这一处。本地路径（`D:/x`、`/home/x`）parse 失败 ⇒ `(None, None)`。
fn parse_tg_ref(ref_key: Option<&str>) -> (Option<i64>, Option<i64>) {
    let Some(raw) = ref_key else {
        return (None, None);
    };
    let mut parts = raw.splitn(2, ':');
    match (parts.next(), parts.next()) {
        (Some(chat), Some(msg)) => match (chat.parse::<i64>(), msg.parse::<i64>()) {
            (Ok(c), Ok(m)) => (Some(c), Some(m)),
            _ => (None, None),
        },
        _ => (None, None),
    }
}

fn source_quality(
    width: Option<i64>,
    height: Option<i64>,
    size: Option<i64>,
    duration: Option<i64>,
) -> (i64, i64, i64) {
    let pixels = match (width, height) {
        (Some(w), Some(h)) => w.max(0).saturating_mul(h.max(0)),
        _ => 0,
    };
    let kbps = match (size, duration) {
        (Some(s), Some(d)) if d > 0 => (s.max(0).saturating_mul(8) / d) / 1000,
        _ => 0,
    };
    (pixels, kbps, size.unwrap_or(0).max(0))
}

/// 码率（kbps），与 [`source_quality`] 同一算式 —— 展示用，故单独给一个可空值
/// （质量三元组里的 0 无法区分「0 码率」与「没数据」，界面不该显示后者）。
pub fn bitrate_kbps(size: Option<i64>, duration: Option<i64>) -> Option<i64> {
    match (size, duration) {
        (Some(s), Some(d)) if d > 0 && s > 0 => Some((s * 8 / d) / 1000),
        _ => None,
    }
}

/// BUG-1259：展示用的文件大小由「库字段 → 落盘字节」单一回退链得出。
///
/// `media_item.size` 是下载完成那一刻写入的快照；存量行可能为空，但文件仍在盘上。
/// 详情出口若只读快照，用户就会看到「720p 12:41」却没有大小/码率，正是用户报的
/// 「文件大小展示丢失」。这里只在快照缺失（null / 非正）时 stat 已解析的绝对路径，
/// 拿到的字节数只用于展示和派生码率，不回写 DB、不改变字节真值判据。
pub async fn effective_item_size(
    lib_root: &Path,
    file_path: Option<&str>,
    db_size: Option<i64>,
) -> Option<i64> {
    if let Some(s) = db_size {
        if s > 0 {
            return Some(s);
        }
    }
    let p = file_path?.trim();
    if p.is_empty() {
        return db_size.filter(|s| *s > 0);
    }
    let abs = crate::cache::resolve_item_path(lib_root, p);
    match tokio::fs::metadata(&abs).await {
        Ok(m) if m.is_file() => Some(m.len() as i64),
        _ => db_size.filter(|s| *s > 0),
    }
}

/// 备用来源引用（剧集详情里展示「N 源」并支持切换主源）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub item_id: i64,
    pub title: Option<String>,
    pub kind: Option<String>,
    /// 条目来源（local / tg）。BUG-261：只有 TG 来源能被缓存引擎重取
    ///（`POST /api/tg/cache/tasks` 吃 `chatId + messageIds`，即 ref），
    /// 壳侧据此分辨「这个备用源能不能点缓存」。
    pub source: Option<String>,
    /// 来源标识（TG `chat:msg` ref / 本地路径）。与 `source` 配对，是按来源
    /// 下发缓存任务的唯一坐标 —— 标题不可靠。序列化为 `ref`。
    #[serde(rename = "ref")]
    pub ref_key: Option<String>,
    /// 字节大小（`media_item.size`；未落盘为 None）。
    pub size: Option<i64>,
    /// 时长秒（`media_item.duration`；缺失为 None）。
    pub duration: Option<i64>,
    /// 该备用源**当前有没有字节**：与分集主条目同源 —— 读出 `file_path` 后
    /// 走 [`crate::cache::probe_cached_bytes`]，`Present` 才算有（三态压成布尔，
    /// `Unknown` 按「不声称有」处理）。
    pub has_bytes: bool,
    /// 画面宽（`media_item.width`；缺失为 None）—— BUG-113 质量展示用。
    pub width: Option<i64>,
    /// 画面高（`media_item.height`；缺失为 None）—— BUG-113 质量展示用。
    pub height: Option<i64>,
    /// 码率 kbps（`size` 与 `duration` 派生，非新列）—— BUG-113 质量展示用。
    pub bitrate_kbps: Option<i64>,
    /// 内容指纹（`media_item.content_hash`；未算为 None）—— BUG-528。
    ///
    /// 来源行靠它辨识「这是哪份内容」。视频**没有标题**：标题属于剧集（槽位），
    /// 拿 `title` 标识来源既与剧集标题混淆、也答不出「两个源是否同一份内容」。
    /// hash 的语义真源是 BUG-420/421（内容身份，与字节存在哪解耦）。
    pub content_hash: Option<String>,
    /// 是否带水印（2026-11-06 新需求：入库冲突对比维度之一）。0 = 未标记；1 = 带水印。
    /// 与 `MediaItem::has_watermark` 同一列同一语义：来源行也要能回答「这个源有没有水印」，
    /// 否则界面并排对比时主版本有、备用源缺，用户没法判断「哪个更优」。
    pub has_watermark: bool,
    /// BUG-1085：该来源水印判定（同 `MediaItem::watermark_verdict` 三态）。
    pub watermark_verdict: i64,
    /// 库内相对路径（`media_item.file_path`；未落盘为 None）—— BUG-549。
    ///
    /// 用户 2026-10-29：「文件信息缺失，无法确认文件位置」。此前来源行只有 hash 与画质，
    /// 答不出「这个文件在哪」；`file_path` 一直在库里，只是没下发。
    /// 出口一律 `/`（`to_wire`），与全仓路径口径一致。
    #[serde(rename = "filePath", skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    /// 该来源所属会话标题（TG 源：`dialog_cache.title`；本地源为 None）—— BUG-549。
    ///
    /// 用户要「同一 hash 的文件来源可能不一样，可能不同频道被入库了」——
    /// 没有频道名时，两个来源在界面上只是两行 hash，无法判断它们来自哪里。
    #[serde(rename = "chatTitle", skip_serializing_if = "Option::is_none")]
    pub chat_title: Option<String>,
    /// TG 会话 id（从 `ref` 解析；本地源为 None）—— 供「跳到该消息」直接用，不必前端拆串。
    #[serde(rename = "chatId", skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<i64>,
    /// TG 消息号（从 `ref` 解析）。
    #[serde(rename = "messageId", skip_serializing_if = "Option::is_none")]
    pub message_id: Option<i64>,
    /// 在「主版本 + 全部备用源」里**画质最高**（BUG-113 缺口 3）。
    ///
    /// 判据是 [`source_quality`] 三元组与全组最大值的相等比较 —— 并列时**都**为 true
    /// （不制造假的唯一优胜者）。主版本最高时所有源都是 false：界面据此提示
    /// 「有更高画质的源可切换」，而不是靠列表顺序暗示「第一个更好」。
    pub is_best: bool,
}

/// BUG-129：某槽位当前的**占用者**（`None` = 空槽）。
///
/// 存在的意义：槽位写入（[`Store::add_episode`] → `add_episode_ranged`）**不留任何痕迹** ——
/// 同槽已有行时它**直接改那一行指向的条目**，不报错、不提示，被顶掉者的去向从返回值里
/// 看不出来。调用方要「不覆盖就得先知道有没有人占着」，只能自己问一句。
///
/// 与那次写入的判定键**逐字对齐**（`(series_id, season, episode_no)`）：只看这三个字段，
/// 因此合集（`episode_no_end`，BUG-039）展开占用的中间号**不算**占用 ——
/// 那不是写入会撞到的键，判定口径必须与真正会发生覆盖的那次写入一致，
/// 否则就会出现「报 409 但其实没覆盖」或「覆盖了却不报」的错位。
///
/// BUG-720（复报） 起同槽允许多行（一集多源），本结构给的是 `MIN(id)` 那一行 ——
/// 与 `add_episode_ranged` 覆盖时选的行同一口径。
#[derive(Debug, Clone, Copy)]
pub struct EpisodeSlotOccupant {
    /// 被占用槽位所在的那行 `media_episode.id`。
    pub episode_id: i64,
    /// 该槽位当前指向的条目。
    pub item_id: i64,
}

/// 集级「挂载」统一读模型的一项（D1=B 第一步：统一读模型）。
///
/// 把「一集 ↔ 多文件」的多种角色（主条目 / 备用源 / 挂图 / 片段）收敛成**一个**结构，
/// 每项自带 `role`。前端从此只认这一个列表，不必再知道「角色 = 哪张表」——
/// 即把「读模型 N 路 UNION」这条债务从**前端**收回**后端一处**。
///
/// **本结构只是读视图**：不引入新表、不搬迁任何行（见 `list_episode_bindings`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeBinding {
    /// 被挂载的条目 id（前端据此拼 raw/缩略地址）。
    pub item_id: i64,
    /// 角色：`main`（主条目）/ `alternate`（备用源）/ `image`（挂图）/
    /// `segment`（片段，表尚未落地 —— **枚举先占位**，第二步落地时前端无需再改）。
    pub role: String,
    /// 角色内排序位：`main`/`alternate` 恒 0；`image` = `sort_no`；`segment` = 播放序。
    pub seq: i64,
    /// 条目标题（取自 `media_item`）。
    pub title: Option<String>,
    /// 条目类型（`video` / `photo`）。
    pub kind: Option<String>,
    /// 条目来源（`local` / `tg`）。
    pub source: Option<String>,
    /// 条目来源标识（本地路径 / TG `chat:msg`）。
    ///
    /// **内部标识**：供诊断与「复制坐标」这类**显式动作**使用，
    /// **不得常驻界面**（BUG-148：实现约束 ≠ 产品信息）。
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    /// 缩略/封面位（`media_item.poster`）。
    pub poster: Option<String>,
    /// 时长秒（`media_item.duration`；图片为 None）。
    pub duration: Option<i64>,
}

/// 剧集详情 = 元数据 + 分集列表。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesDetail {
    #[serde(flatten)]
    pub series: SeriesView,
    pub episodes: Vec<EpisodeView>,
    /// 剧集图册（BUG-060 ③）：按**归属**分组后的全部挂图。
    ///
    /// 归属是派生量（设计 §4 ②）：不落关系表，查询期按 `album_group` 派生 ——
    /// 剧集合并/条目删除时天然跟随，不需要额外维护一致性。
    /// 与 `episodes[].images` 是**同一批行的两种视图**（后者按集、前者按批次），
    /// 故总量必须相等（去重后），前端只消费本字段。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub album: Vec<AlbumGroupView>,
    /// BUG-1051：入剧但未入集的图片（剧级挂图 `media_series_image`）。
    /// camelCase 出口 `unassignedImages`（结构体 rename_all）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unassigned_images: Vec<EpisodeImageMeta>,
}

/// 图册分组（BUG-060 ③）。`kind` 三态即归属三规则：
///
/// - `episode`：本剧存在**同批视频** ⇒ 这几张图归属于那个视频（`owner_*` 非空）；
/// - `batch`：有批次但本剧无同批视频（纯图相册）⇒ 归属「该批次」本身；
/// - `ungrouped`：无批次信息 ⇒ 单独一组、恒在最后，**不并进任何视频**。
///
/// 为什么 `ungrouped` 不塞给某个视频：那是在编造归属。批次缺失的图既可能属于
/// 这一集、也可能原本属于另一批；一旦挂到某个视频名下，用户再也无从发现
/// 「这几张图没有同批信息」这件事。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumGroupView {
    /// 稳定 key：`g:<albumGroup>` / `ungrouped`（前端 key 与探针定位共用）
    pub key: String,
    /// `episode` / `batch` / `ungrouped`
    pub kind: String,
    /// 批次键（`ungrouped` 恒 None）
    pub album_group: Option<i64>,
    /// 归属集 id（`episode` 时非空）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_episode_id: Option<i64>,
    /// **挂载**集 id：这批图实际挂在哪一集上（可能为空 = 无处可挂）。
    ///
    /// 与 `owner_episode_id` 语义**正交**，不可互相替代：
    /// - `owner` = 「与谁一起发布」（来自批次 + 同批视频），用于**判定归属**；
    /// - `holder` = 「现在挂在哪一集」（`media_episode_image` 的事实），用于**区分同名批次**
    ///   —— 一部剧里可能有两批都无同批视频，组头若都写「同批图片」就分不清是哪一批。
    /// 用 holder 冒充 owner 会造出反向的错误归属（纯图批次被算给挂它的那一集）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub holder_episode_id: Option<i64>,
    /// 归属集标题（可能为空 —— 标题归条目，条目可能没标题）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_title: Option<String>,
    pub images: Vec<EpisodeImageMeta>,
}

/// 按归属把全剧挂图分组（BUG-060 ③，设计 §4 ② 的落地）。
///
/// 三条不变量（每条都有单测钉住）：
/// 1. **守恒** —— 各组图片数之和 == 全剧挂图去重后的条数：一张不丢、一张不重
///    （同一张图可挂多集，故按 `item_id` 去重；重复挂载不产生第二个缩略图）。
/// 2. **组序稳定** —— 按首次出现排序，「未分组」恒在最后；顺序一跳，用户每次
///    刷新看到的分组位置都会变。
/// 3. **归属可解释** —— `episode` 组的 `owner_episode_id` 必须指向本剧里
///    `album_group` 相同的那个视频集；`ungrouped` 组绝不带 owner。
fn album_groups(episodes: &[EpisodeView]) -> Vec<AlbumGroupView> {
    use std::collections::{HashMap, HashSet};

    // 批次 → 归属视频集（同批次的第一条非图片集，按剧集顺序）
    let mut owners: HashMap<i64, (i64, Option<String>)> = HashMap::new();
    for e in episodes {
        let Some(g) = e.album_group else { continue };
        if e.kind.as_deref() == Some("photo") {
            continue;
        }
        owners.entry(g).or_insert((e.id, e.title.clone()));
    }

    let mut groups: Vec<AlbumGroupView> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut seen: HashSet<i64> = HashSet::new();
    for e in episodes {
        for img in &e.images {
            if !seen.insert(img.item_id) {
                continue;
            }
            let (key, kind) = match img.album_group {
                Some(g) => (
                    format!("g:{g}"),
                    if owners.contains_key(&g) { "episode" } else { "batch" },
                ),
                None => ("ungrouped".to_string(), "ungrouped"),
            };
            if let Some(&i) = index.get(&key) {
                groups[i].images.push(img.clone());
                continue;
            }
            let owner = img.album_group.and_then(|g| owners.get(&g).cloned());
            index.insert(key.clone(), groups.len());
            groups.push(AlbumGroupView {
                key,
                kind: kind.to_string(),
                album_group: img.album_group,
                owner_episode_id: owner.as_ref().map(|o| o.0),
                owner_title: owner.and_then(|o| o.1),
                // 首次出现的这一行就带着「挂在哪一集」的事实 —— 组内各图可能挂在多集，
                // 取首次出现的那一集作代表（组头只是定位符，不是归属判定）。
                holder_episode_id: Some(e.id),
                images: vec![img.clone()],
            });
        }
    }

    // 「未分组」恒末尾：stably 分区，其余保持首次出现序。
    let (mut rest, ungrouped): (Vec<AlbumGroupView>, Vec<AlbumGroupView>) =
        groups.into_iter().partition(|g| g.kind != "ungrouped");
    rest.extend(ungrouped);
    rest
}

/// BUG-283：标题是否仍是「… · YYYY-MM-DD」占位形态（入库时拿不到 caption 的兜底名）。
///
/// 形态判定（而非「等于某频道名」）：频道名可能变、也可能缺失（退化成
/// `TG <chat_id>`），但**兜底名的形状**恒定 —— `{base} · {ymd}`（见
/// `routes::ymd_str`）。重算/回填只碰这种标题，真实剧名（含用户手改的）一律不匹配。
pub(crate) fn is_placeholder_series_title(title: &str) -> bool {
    let Some((_base, tail)) = title.trim().rsplit_once(" · ") else {
        return false;
    };
    let b = tail.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..].iter().all(|c| c.is_ascii_digit())
}

/// BUG-294：逐条缓存态（派生，非状态机值）。见 [`ManifestEntry::cache_state`]。
fn entry_cache_state(
    has_bytes: bool,
    media_type: Option<&str>,
    started_at: Option<i64>,
) -> &'static str {
    if has_bytes {
        "on_disk"
    } else if media_type == Some("photo") {
        // BUG-049 裁定：图片不落盘。把它算成「缺口」会让每一次补档都试图重下图片。
        "photo_no_bytes"
    } else if started_at.is_some() {
        "in_flight"
    } else {
        "never_attempted"
    }
}

/// 组清单里单条消息的状态（D22-A② / BUG-296，**只读派生**）。
///
/// 三值互斥，覆盖 BUG-296 的五态口径：
/// - `slotted`（已编入剧集）—— 有 `media_episode` 行；
/// - `registered_unslotted`（已登记未编入）—— 有 `media_item` 行但无槽位；
/// - `missing`（无条目）—— 连 `media_item` 行都没有。
///
/// 「无字节」不是独立状态而是 `has_bytes` 标志（可与任一态并存）；
/// 「从未入队」在**组清单**（序号全集取自任务 `items`）里不适用 —— 全集本身
/// 就来自某次入队，故任务级清单不产生该态（剧集级清单同理，见
/// [`Store::series_group_manifest`]）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestEntry {
    #[serde(rename = "messageId")]
    pub message_id: i64,
    /// `slotted` | `registered_unslotted` | `missing`。
    pub state: &'static str,
    /// BUG-294：**条目级缓存态**（与 `state` 正交：`state` 说「编到哪儿」，
    /// 本字段说「字节/尝试到哪一步」）：
    /// `on_disk`（字节在盘）/ `photo_no_bytes`（图片按 BUG-049 规则不落盘）/
    /// `in_flight`（本任务为它落了尝试起点 `cache_task_item_wall.started_at`）/
    /// `never_attempted`（零记录 —— 用户说的「丢失状态」）。
    ///
    /// 全部**派生**自既有真源（字节 stat + `cache_task_item_wall`），不新建表、
    /// 不新增状态机值；`done` 计数不再需要被反推成「哪几条成了」。
    #[serde(rename = "cacheState")]
    pub cache_state: &'static str,
    /// 字节是否真的在盘（`probe_cached_bytes`，与分集/条目视图同一套真值，BUG-132）。
    #[serde(rename = "hasBytes")]
    pub has_bytes: bool,
    #[serde(rename = "episodeId", skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season: Option<i64>,
    #[serde(rename = "episodeNo", skip_serializing_if = "Option::is_none")]
    pub episode_no: Option<i64>,
    /// BUG-315（信息补齐）：文件名（`media_message.file_name`），无则为 `None`。
    #[serde(rename = "fileName", skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// BUG-315（信息补齐）：消息文案（`media_message.caption`），无则为 `None`。
    #[serde(rename = "caption", skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    /// BUG-315（信息补齐）：字节数（`media_message.size`），无字节时为 `None`（前端显示「—」）。
    #[serde(rename = "size", skip_serializing_if = "Option::is_none")]
    pub size: Option<i64>,
    /// BUG-315（信息补齐）：消息时间（Unix 秒，`media_message.msg_date`）。
    #[serde(rename = "msgDate", skip_serializing_if = "Option::is_none")]
    pub msg_date: Option<i64>,
    /// BUG-315（信息补齐）：媒体类型（video/photo/...，`media_message.media_type`）。
    #[serde(rename = "mediaType", skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    /// BUG-315（信息补齐）：时长（秒，视频/音频，`media_message.duration`）。
    #[serde(rename = "duration", skip_serializing_if = "Option::is_none")]
    pub duration: Option<i64>,
    /// BUG-315（状态补齐）：逐条传输态——在途尝试起始时间戳（Unix 毫秒）。
    /// `Some` = 该条目当前正在传；`None` = 当前无在途尝试。`task_id` 为 `None` 时恒 `None`。
    #[serde(rename = "startedAt", skip_serializing_if = "Option::is_none")]
    pub started_at: Option<i64>,
    /// BUG-315（状态补齐）：已结束尝试累计烧掉的墙钟（毫秒，`cache_task_item_wall.accum_ms`）。
    #[serde(rename = "accumMs", skip_serializing_if = "Option::is_none")]
    pub accum_ms: Option<i64>,
}

/// 组清单（D22-A② / BUG-296）：**序号全集 + 每条状态 + 缺口**。
///
/// **派生读，不新建业务表**（决策 D22-A②）。序号全集取 `cache_task.items`
/// —— 那是客户端扫描 TG 后发来的消息 id 数组，本身即 TG 侧真值的一部分
/// （BUG-296 勘误：**不可**用 `media_message` 计数反推「相册有几条」）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupManifest {
    #[serde(rename = "chatId")]
    pub chat_id: i64,
    /// 参与合成的任务 id（剧集级可能由多批缓存合成，如 EP1-5 + EP6-10）。
    #[serde(rename = "taskIds")]
    pub task_ids: Vec<i64>,
    /// 序号全集大小。
    pub total: usize,
    pub slotted: usize,
    #[serde(rename = "registeredUnslotted")]
    pub registered_unslotted: usize,
    pub missing: usize,
    /// 该组在剧集内的**挂图**数（`media_episode_image`）—— 图片按 BUG-049 不落盘、
    /// 作为集级挂图存在，故它们天然没有槽位。
    #[serde(rename = "imageCount")]
    pub image_count: usize,
    /// **真缺口** = 未编入数 − 挂图数（先减图片：图集是**设计**，不是丢失）。
    ///
    /// BUG-296 §复报补充的红线：不先减 `media_episode_image` 会把「10 视频 + 9 图」
    /// 这类**设计形态**错报成「丢了 9 集」——两个方向都会错。
    pub gap: usize,
    /// **真缺口序号**（BUG-1276）：`state != slotted` 且**不在挂图消息集合**里的
    /// `messageId`，与 [`crate::routes::compute_series_gaps`] 同一判定。
    ///
    /// 前端组缺口明细**只列这里的序号**，条数恒等于 `gap`。挂图按 BUG-049 不落盘、
    /// 是集级设计不是丢失，在 manifest 里也落 `registered_unslotted`，若前端直接
    /// `filter(state != slotted)` 会把「1 视频 + 51 图」的 55 条全当缺失，与文案
    /// 「缺 4 条」自相矛盾。判定真源是 `media_episode_image` 关联，不是 mediaType。
    #[serde(rename = "gapMsgIds")]
    pub gap_msg_ids: Vec<i64>,
    pub entries: Vec<ManifestEntry>,
}

/// 组清单**摘要**（无逐条明细、无字节探测）：任务列表轮询路径用。
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSummary {
    pub total: usize,
    pub slotted: usize,
    #[serde(rename = "registeredUnslotted")]
    pub registered_unslotted: usize,
    pub missing: usize,
}

/// 由逐条状态合成组清单 —— 缺口判定**只在这一处**（两个调用方各算一遍必然漂移）。
fn manifest_from(
    chat_id: i64,
    task_ids: Vec<i64>,
    entries: Vec<ManifestEntry>,
    image_count: usize,
    gap_msg_ids: Vec<i64>,
) -> GroupManifest {
    let total = entries.len();
    let slotted = entries.iter().filter(|e| e.state == "slotted").count();
    let missing = entries.iter().filter(|e| e.state == "missing").count();
    let registered_unslotted = total - slotted - missing;
    let unslotted = total - slotted;
    GroupManifest {
        chat_id,
        task_ids,
        total,
        slotted,
        registered_unslotted,
        missing,
        image_count,
        // 先减挂图：图集是设计，不是丢失（BUG-296 §复报补充 红线）。
        gap: unslotted.saturating_sub(image_count),
        gap_msg_ids,
        entries,
    }
}

/// 真缺口序号 = 未编入（`state != slotted`）且**不是挂图消息**（BUG-1276）。
///
/// 与 [`crate::routes::compute_series_gaps`] 的「补缓存缺口」同一判定：挂图按 BUG-049
/// 不落盘、是集级挂图设计，在 manifest 里也落 `registered_unslotted`，但**不是缺口**。
/// 判定真源是 `media_episode_image` 关联（`image_msg_ids`），不是 mediaType 猜测。
/// 前端组缺口明细只列这里返回的序号，条数恒等于 `manifest.gap`。
pub(crate) fn derive_gap_msg_ids(entries: &[ManifestEntry], image_msg_ids: &[i64]) -> Vec<i64> {
    let images: std::collections::HashSet<i64> = image_msg_ids.iter().copied().collect();
    let mut out: Vec<i64> = entries
        .iter()
        .filter(|e| e.state != "slotted" && !images.contains(&e.message_id))
        .map(|e| e.message_id)
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// 从剧集组键（`media_series.source_key`）里解出 `chat_id`。
///
/// 键由 [`crate::routes::episodic_group_key`] 生成，形如
/// `tg:named:{chat}:{name}` / `tg:group:{chat}:{g}` / `tg:msgs:{chat}:{msg}`。
/// 剧集级清单在「已认领条目为空」时靠它兜出 chat —— 否则逐条状态会拿 `chat=0`
/// 去查 `media_item`，把整组错报成「无条目」。
fn chat_from_group_key(key: &str) -> Option<i64> {
    let mut parts = key.split(':');
    let scheme = parts.next()?; // tg
    if scheme != "tg" {
        return None;
    }
    let _kind = parts.next()?; // named | group | msgs
    parts.next()?.parse::<i64>().ok()
}

/// 导出完备性单类问题（byte-ownership P5）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportIssue {
    pub episode_id: i64,
    /// 展示形集号（"S1E3"；合集区间只给起始槽位）。
    pub episode_no: String,
    /// `bytes`（缺字节/文件不存在）| `description`（缺简介）| `image`（缺图）| `empty`（零字节文件）
    pub kind: &'static str,
    pub detail: String,
}

/// 单部剧集的导出完备性报告：`issues` 为空 = 可导出。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesExportReport {
    pub series_id: i64,
    pub title: String,
    pub issues: Vec<ExportIssue>,
}

/// 合并时被跳过的分集明细。
///
/// **必须回传**：跳过是合并里唯一「少搬了东西」的地方，静默吞掉会让用户以为
/// 全搬完了。带上条目标题，用户才能判断「跳掉的这条我是不是真的不需要」。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeSkipped {
    pub item_id: i64,
    /// 条目标题（缺失时回退到分集标题）。
    pub title: Option<String>,
    pub season: i64,
    /// 该条目在**源剧集**里的原始集号。
    pub episode_no: i64,
}

/// 剧集合并结果。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeReport {
    /// 实际搬移的分集数。
    pub added: i64,
    /// 因「同季已有同一条目」而跳过的分集（同一份数据记录，非内容判定）。
    pub skipped: Vec<MergeSkipped>,
    /// 归并为「同一集」的条目数（BUG-407 / BUG-408）：这些条目**没有**占新集号，
    /// 而是降为目标对应分集的备用源（视频）或挂图（图片）。视频那部分同时计入
    /// [`Self::sources_attached`]，本字段是两者之和。
    #[serde(default)]
    pub merged_same_episode: i64,
    /// 挂在目标分集上作为备用来源的**视频**条目数（BUG-056 起保留的公共字段；
    /// BUG-407 之后不再恒为 0 —— 同集归并会真的写入 `media_episode_source`）。
    #[serde(default)]
    pub sources_attached: i64,
}

/// 一部剧「整理」的结果（BUG-704）。
///
/// `apply=false` 时是**计划**（dry-run）：列表就是「将会改什么」，一行不写库。
/// 连点两次，第二次必须全部为空（幂等）。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizeReport {
    /// 本次是「真写」还是「只算计划」。
    pub applied: bool,
    /// **恒为空数组**（BUG-729：归并规则整条删除，见 [`Store::normalize_series`]）。
    /// 字段保留只为接口契约 —— 删掉会让老前端解析失败。
    pub merged: Vec<NormalizeMerge>,
    /// 集标题统一为 `<剧名> EPnn`。
    pub titles: Vec<NormalizeTitle>,
    /// BUG-747：集号重排计划 —— 按「标题/文件名解析出的真实集号」重排后顺序编号。
    /// 只改 `media_episode` 的槽位号，**不动字节、不删条目**（非破坏性）。
    pub renumber: Vec<NormalizeRenumber>,
    /// 路径异常（**只报告，不搬字节** —— 搬字节必须单独一步，见 BUG-421）。
    pub paths: Vec<NormalizePath>,
}

/// 一条集号重排（BUG-747）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizeRenumber {
    #[serde(rename = "episodeId")]
    pub episode_id: i64,
    pub before: i64,
    pub after: i64,
}

/// 一条「归并」计划（BUG-729 起**不再产生**，仅为接口契约保留，见 [`NormalizeReport::merged`]）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizeMerge {
    #[serde(rename = "fromEpisodeNo")]
    pub from_episode_no: i64,
    #[serde(rename = "intoEpisodeNo")]
    pub into_episode_no: i64,
    #[serde(rename = "itemId")]
    pub item_id: i64,
}

/// 一条标题改动。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizeTitle {
    #[serde(rename = "episodeNo")]
    pub episode_no: i64,
    pub before: String,
    pub after: String,
}

/// 一条路径异常。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizePath {
    #[serde(rename = "episodeNo")]
    pub episode_no: i64,
    /// `missing` 没有文件 / `absolute` 非库内规范形式 / `ok`。
    pub status: String,
}

/// 换主图「其他图片」层的一条候选（BUG-730，见 [`Store::cover_pick_candidates`]）。
///
/// **它是一张图，不是一集**：`owner*` 只是「这张图在别处被谁用过」，用来让用户认出
/// 它来自哪部剧；散图（没挂到任何分集）三个字段全 `null`。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverPickCandidate {
    pub item_id: i64,
    /// 图片条目自己的标题（只作悬浮提示，**不当卡片主文案** —— 它常是消息正文或
    /// 集名，直接显示就会被读成「其他集」，正是 BUG-730 的观感来源）。
    pub title: String,
    /// BUG-960 方案 A：候选项的内容类型（`photo` / `video`）。前端据此决定缩略图
    /// —— photo 走 `/thumb` 原图，video 走 `/sprite.jpg` 中间帧（视频本体塞 `<img>`
    /// 只会得到黑块且不可点）。落封面时统一存条目 id，`cover_kind` 派生列自动变 `video`。
    pub kind: String,
    pub owner_series_id: Option<i64>,
    pub owner_series_title: Option<String>,
    pub owner_episode_no: Option<i64>,
}

/// 一次「重复内容清理」的计划 / 结果（BUG-703）。
///
/// 用户 2026-11-02：「**图片获取后应该能拿到数据了吧？这时候 hash 一直去重逻辑处理有没有？
/// 这部分应该属于可清除冗余数据了**。」—— 下载前算不出 hash（TG 不给内容指纹），
/// 这是事实、不是缺陷；但下载后 hash 已经落库，缺的是**把已产生的冗余清掉**的入口。
///
/// 两类**可自动清**（[`Self::actions`]）：
/// 1. `same_episode`：同一集挂了 ≥2 份同 hash 的内容。活库实测：「为母则淫」第 7 集
///    挂了 9 张一模一样的图，另一部同名剧的同集又是 9 张 —— 18 次下载、17 份冗余；
/// 2. `orphan`：同 hash 组里**没有任何分集引用**的条目（纯孤儿，删了不影响任何播放）。
///
/// 一类**只报告不动手**（[`Self::cross`]）：同 hash 的条目各自是**不同集**的主源。
/// `media_episode.item_id` 全表 UNIQUE ⇒ 同一份内容进两部剧**必须**两条，
/// 删其中一条等于删掉那部剧的一集 —— 那不是清理，是破坏。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupeReport {
    /// 本次是真写还是只算计划。
    pub applied: bool,
    /// 将会移除的冗余（同一集的多份同内容 / 纯孤儿条目）。
    pub actions: Vec<DedupeAction>,
    /// 跨集同内容：**只报告**，见上。
    pub cross: Vec<DedupeCross>,
    /// 真写时实际解除的挂载行数。
    pub removed_links: usize,
    /// 真写时实际删除的条目行数。
    pub removed_items: usize,
}

/// 一条冗余移除：`item_id` 是**要移除**的那条，`keep_item_id` 是保留的那条。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupeAction {
    pub hash: String,
    /// `same_episode`（同集多份同内容）| `orphan`（无任何分集引用的重复条目）。
    pub kind: String,
    #[serde(rename = "itemId")]
    pub item_id: i64,
    #[serde(rename = "keepItemId")]
    pub keep_item_id: i64,
    pub title: String,
    /// 来源引用（`<chat>:<message>`），让用户看得见「这条是哪来的」。
    #[serde(rename = "ref")]
    pub item_ref: String,
    #[serde(rename = "episodeId", skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<i64>,
    #[serde(rename = "seriesId", skip_serializing_if = "Option::is_none")]
    pub series_id: Option<i64>,
    #[serde(rename = "seriesTitle", skip_serializing_if = "Option::is_none")]
    pub series_title: Option<String>,
    #[serde(rename = "episodeNo", skip_serializing_if = "Option::is_none")]
    pub episode_no: Option<i64>,
    /// 解除挂载后是否连条目行一起删（无任何其他引用才为 true）。
    #[serde(rename = "deleteItem")]
    pub delete_item: bool,
}

/// 一组跨集同内容（只报告）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupeCross {
    pub hash: String,
    pub items: Vec<DedupeCrossItem>,
}

/// 跨集同内容里的一个条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DedupeCrossItem {
    #[serde(rename = "itemId")]
    pub item_id: i64,
    pub title: String,
    #[serde(rename = "seriesTitle")]
    pub series_title: String,
    #[serde(rename = "episodeNo")]
    pub episode_no: i64,
}

/// 合并时「同一集」的落位结果（BUG-407 / BUG-408）。
///
/// 合并处置**全自动**、无手动「保留 / 删除」：标题与介绍取「有值侧」，视频与图片
/// 比内容 hash —— 相同 ⇒ 同一集的多源/多图，不同 ⇒ 各自成集。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SameEpisodeAttach {
    /// 视频：已作为备用源挂到该集（`media_episode_source`）。
    Video,
    /// 图片：已作为该集的挂图（`media_episode_image`）。
    Image,
    /// 该集本来就有这份内容（幂等重放，未写库）。
    Already,
    /// `item_id` 已属**别的**集（全表 UNIQUE）⇒ 无法归并，调用方如实记入 skipped。
    Conflict,
}

/// 人工**拆剧**（D22-A⑥）的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitReport {
    /// 新建的手工剧集 id。
    #[serde(rename = "newSeriesId")]
    pub new_series_id: i64,
    /// 实际搬移的分集数。
    pub moved: usize,
}

/// 内容类型合法枚举（②c）—— **后端唯一真源**，与 TS `CONTENT_TYPES` 逐字对应。
/// PATCH 强校验、导入兜底、列表过滤三处共用，禁止各处内联字面量。
pub const ITEM_CONTENT_TYPES: [&str; 7] = [
    "main", "pv", "pt", "omake", "trailer", "special", "other",
];

/// BUG-1283（方案 D）：内容类型配置一行。**运行时校验真源**是表
/// `media_content_type`，上面的常量只作内置基线/迁移种子，不再参与写路径判断。
///
/// 前端下拉、列表分桶、播放判据三处都消费这份下发，新增类型 = 设置页加一行，
/// 零代码改动。`playable=false` 时只保留源浏览（预览来源），不渲染直放按钮。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentTypeMeta {
    pub code: String,
    pub label: String,
    pub playable: bool,
    pub sort: i64,
    pub builtin: bool,
    pub enabled: bool,
}

/// 删除内容类型的结果：内置项只禁用不删（用户 2026-12-05 裁定）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContentTypeDeleteResult {
    Deleted,
    NotFound,
    Builtin,
}

/// BUG-1085：水印判定三态 —— **后端唯一真源**，与 TS `WATERMARK_VERDICTS` 逐字对应。
/// `ORIGINAL` = 人工确认「仅原厂水印」⇒ 优质视频；`DIRTY` = 人工标出的第三方脏水印；
/// `UNKNOWN` = 尚未标注（缺省）。自动检测尚未实现，禁止把未标注伪装成「原厂」。
pub const WATERMARK_VERDICT_UNKNOWN: i64 = 0;
pub const WATERMARK_VERDICT_ORIGINAL: i64 = 1;
pub const WATERMARK_VERDICT_DIRTY: i64 = 2;
pub const WATERMARK_VERDICTS: [i64; 3] = [
    WATERMARK_VERDICT_UNKNOWN,
    WATERMARK_VERDICT_ORIGINAL,
    WATERMARK_VERDICT_DIRTY,
];

pub fn is_valid_watermark_verdict(v: i64) -> bool {
    WATERMARK_VERDICTS.contains(&v)
}

/// 「其他」分类的边界（BUG-1029）：不属于视频 / 图片 / 音频的 kind。
///
/// 与 [`ITEM_CONTENT_TYPES`] 同性质 —— **唯一真源**：列表与计数的 SQL 谓词
/// 都由它拼出，禁止各处内联 `('video','photo','audio')`。
/// 「其他」比 `kind = 'file'` 更宽：历史脏 kind 也必须落进某一类，
/// 否则它既不属于任何分类、又没有入口可查（内容凭空消失）。
pub const PRIMARY_KINDS: [&str; 3] = ["video", "photo", "audio"];

/// `PRIMARY_KINDS` 的 SQL IN 列表。值全部来自编译期常量，无注入面。
fn primary_kinds_sql() -> String {
    PRIMARY_KINDS
        .iter()
        .map(|k| format!("'{k}'"))
        .collect::<Vec<_>>()
        .join(",")
}

/// 列表查询条件。
#[derive(Debug, Clone, Default)]
pub struct ItemQuery {
    /// 媒体类型过滤：video / photo / audio / file。
    pub kind: Option<String>,
    /// true = 「其他」分类：`kind` **不在** [`PRIMARY_KINDS`] 里的内容（BUG-1029）。
    ///
    /// 与 `kind` 互斥（同时给出时 `kind` 优先，由调用方保证不叠加）。
    /// 比 `kind = "file"` 宽一档，专为「按文件分类全部列出」准备：
    /// 分类之间不重不漏，历史脏 kind 也归「其他」而不是无处可查。
    pub other_kinds: bool,
    /// 内容类型过滤（②c）：main/pv/pt/omake/trailer/special/other。
    /// `None` = 不过滤；`list_media_items` 与 `count_media_items` 必须逐字同谓词。
    pub content_type: Option<String>,
    /// BUG-1085：水印判定过滤（0 未标 / 1 原厂优质 / 2 第三方脏）。
    /// `None` = 不过滤；`list_media_items` 与 `count_media_items` 必须逐字同谓词。
    pub watermark_verdict: Option<i64>,
    /// 标题关键词（LIKE 子串，已在外层做 % 包裹）。
    pub q: Option<String>,
    /// 标签 id 过滤。
    pub tag_id: Option<i64>,
    /// 仅返回属于该剧集的内容。
    pub series_id: Option<i64>,
    /// true = 仅返回**未归入任何剧集**的内容（散片）。
    ///
    /// 口径 = [`ZERO_CLAIM_SQL`]（三张认领表全空），与
    /// [`Store::reconcile_unfiled_items`] 的归集范围逐字一致 —— 只看
    /// `media_episode` 会把挂图（BUG-168）与备用源（BUG-039）误报成孤儿
    /// （BUG-296 根因③）。
    pub unassigned: bool,
    /// true = 仅返回**已落盘**（`file_path` 非空）的内容。
    ///
    /// **口径说明（BUG-304 / D18）**：文件域是「真的内容」，无字节条目不得出现在成品列表里。
    /// 这里用 `file_path IS NOT NULL` 作过滤谓词，而不是 `probe_cached_bytes()` ——
    /// 后者要逐条 stat，无法进 SQL，也就无法与 `count_media_items` 用同一条件
    /// （`total` 与实际列表会各说各话，分页随之错位）。
    ///
    /// 它是**缓存承诺**而非字节真值：`file_path` 非空但文件被外部删除时，本过滤会放行。
    /// 那种情况下**展示层仍以 `probe_cached_bytes` 为准**（`bytes_presence=Missing`，
    /// 卡片走 BUG-080 的「缓存已清理 + 重新缓存」占位）—— 即 BUG-132 的裁定没有被推翻：
    /// 真值只有一个（probe），本字段只决定**是否进入成品列表**。
    pub has_bytes: bool,
    /// 排序：recent（默认）/ title / duration / size。
    pub sort: Option<String>,
    pub limit: u32,
    pub offset: u32,
}

// ────────────────────────────── 行映射 ──────────────────────────────

/// 缓存状态**唯一派生点**（BUG-845；BUG-1043 勘误；设计
/// `docs/design/architecture/cache-delivery-status-evaluation.md` §3）。
///
/// 真源只有「源字节在不在盘」。投递形态（完整静态代理 / part / live / 无字节）
/// 与转码进度是**另外两个正交字段**，由 `derive_delivery_status()` 派生。
/// 列表出口与剧集视图出口都必须调它，禁止第二份拼装 —— 旧实现的病症正是
/// 「一个字段两个答案」：前端拿 `cacheTasks` 现拼 6 档，后端只认 `file_path`，
/// 播完仍显示「待缓存」。
///
/// `queued` / `caching` / `failed` 是 `cache_task.status` 的实时态，由写路径回填或在前端
/// `resolveCacheStatus()` 一处合并；这里只回答**后端此刻可证的**两态。
/// BUG-1043 / BUG-979 勘误：**缓存状态只说字节事实**。
///
/// 有源字节就是 `cached`；代理在不在、ffmpeg 转没转，是正交的投递态
/// （`derive_delivery_status`）与转码态，不能再压进这一个词。旧实现把
/// 「有字节、完整静态代理未落盘」写成 `caching`，用户看到「缓存中」却没有任何
/// 后台推进者（预烤已下线），同时又有 ffmpeg 在按需转码 —— 两个事实互相打架。
///
/// `stream_ready` 保留在签名里只为兼容调用点，**不参与缓存主状态**；
/// 它只进投递态派生。把「非 proxy」重新接回这里 ⇒ BUG-1043 反向证伪必红。
pub fn derive_cache_status(has_bytes: bool, _stream_ready: bool) -> &'static str {
    if has_bytes { "cached" } else { "uncached" }
}

/// BUG-1043 投递/转码态**唯一派生点**：与缓存字节态正交，不参与播放门控。
/// 后端此刻能证的事实只有「源字节在不在」与「完整静态代理在不在」；
/// `part`/`live`/`running` 属手动转码期与 `/api/media/transcode/active` 诊断态，
/// 不在这里猜测（猜了就会把「有字节即可播」谎报成失败，BUG-979/980）。
pub fn derive_delivery_status(has_bytes: bool, proxy_ready: bool) -> (&'static str, &'static str, bool) {
    if !has_bytes {
        ("unavailable", "none", false)
    } else if proxy_ready {
        ("proxy", "done", false)
    } else {
        ("raw", "none", false)
    }
}

/// BUG-1047 收敛：浏览器能否**原生直解**此格式 —— 判据唯一真源，从已落库的
/// `format_json` 一处派生下发，前端只读布尔，不再各自跑黑名单、不再运行时试错自动切源。
///
/// 判据沿用 BUG-978 实测黑名单（换内核/解码器/系统后必须重新实测这份清单，不得当永久事实）：
/// - 容器黑名单：裸 MPEG-TS（`m2ts`/`ts`/`mpegts`）—— 与编码无关， demuxer 打不开；
/// - 视频编码黑名单：MPEG-4 Part 2 / MPEG-1/2 Video / ProRes / FFV1 / VC-1 / HEVC（`hevc`/`hev1`/`hvc1`）。
///
/// `None` = 没有探测结果（`format_json` 缺席/解析失败）—— **"没有信息" ≠ "解不动"**：
/// 播放端按"先试直投"处理（与 BUG-866/886 的降级契约一致），解不动走显式「生成兼容副本」出口，
/// 绝不在运行时偷偷切流（BUG-1044 A 播放期零 ffmpeg）。
pub fn derive_direct_playable(format_json: Option<&str>) -> Option<bool> {
    const DENY_CONTAINER: &[&str] = &["mpegts", "m2ts", "ts"];
    // BUG-1078: HEVC 族已移出黑名单。旧判据来自 BUG-978 的 headless CDP 测量
    // （headless 下 videoWidth 恒 0，见 verify/lib/cdp.cjs）；真栈 headless:false
    // 实测 12/12 个 HEVC/mov 样本首帧 0.12–0.92s 且 videoWidth>0。可播性只由
    // 真实解码决定，不再按 codec 名整体否决；解不了的形式由 DENY_CONTAINER、
    // 其余 DENY_CODEC 与播放器运行时零帧兜底处理。
    const DENY_CODEC: &[&str] = &["mpeg4", "mpeg2video", "mpeg1video", "prores", "ffv1", "vc1"];
    let raw = format_json?;
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    // format_json 存的是摘要本体（不含 available 包装），键名即 extract_format 的输出。
    let container = v
        .get("container")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let codec = v
        .get("codec")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if DENY_CONTAINER.contains(&container.as_str()) {
        return Some(false);
    }
    if codec.is_empty() {
        return Some(true);
    }
    Some(!DENY_CODEC.iter().any(|p| codec.starts_with(p)))
}

fn media_item_from_row(r: &Row) -> libsql::Result<MediaItem> {
    let file_path: Option<String> = r.get(5)?;
    Ok(MediaItem {
        id: r.get(0)?,
        source: r.get(1)?,
        ref_key: r.get(2)?,
        title: r.get(3)?,
        kind: r.get(4)?,
        file_path: file_path.clone(),
        // P2：由 `attach_bytes_presence` 统一解析填充（该函数是所有出口的必经点）。
        absolute_path: None,
        poster: r.get(6)?,
        size: r.get(7)?,
        duration: r.get(8)?,
        width: r.get(9)?,
        height: r.get(10)?,
        added_at: r.get(11)?,
        tags: Vec::new(),
        series_id: r.get(12)?,
        series_title: r.get(13)?,
        description: r.get(14)?,
        source_title: r.get(15)?,
        series_season: r.get(16)?,
        series_episode_no: r.get(17)?,
        series_episode_no_end: r.get(18)?,
        series_episode_count: r.get(19)?,
        content_hash: r.get(20)?,
        // ②c：内容类型（缺省由列 DEFAULT 'main' 保证非 NULL）。
        content_type: r.get(21).unwrap_or_else(|_| "main".to_string()),
        // 入库冲突对比维度：是否带水印（0/1 → bool）。
        has_watermark: match r.get::<i64>(22) {
            Ok(v) => v != 0,
            Err(_) => false,
        },
        // BUG-1085：三态判定；老库缺省 0，绝不把未标项当成「原厂优质」。
        watermark_verdict: r.get::<i64>(23).unwrap_or(WATERMARK_VERDICT_UNKNOWN),
        // BUG-845 读路径一处派生（最小正确集）：有字节 = cached，否则 uncached。
        // queued/caching/failed 的实时任务态由缓存写路径回填 cache_status 列，属后续增量，
        // 不在列表查询里 JOIN cache_task（该表无 item_id，按 chat/group 聚合）。
        cache_status: derive_cache_status(file_path.is_some(), true).to_string(),
        delivery_state: derive_delivery_status(file_path.is_some(), false).0.to_string(),
        transcode_state: derive_delivery_status(file_path.is_some(), false).1.to_string(),
        needs_transcode: derive_delivery_status(file_path.is_some(), false).2,
        // 占位值：**必须由调用方** `attach_bytes_presence()` 覆盖。
        // 这里填 `Missing` 而不是 `Unknown` —— `Unknown` 的语义是「stat 失败、别动状态」，
        // 用它当初始值会让「忘了探测」看起来像一次合法判定。填 `Missing` 则方向保守：
        // 宁可说没有（UI 给重缓存入口），不要说有（点开播不了）。
        bytes_presence: BytesPresence::Missing,
        // BUG-1208：由 attach_ohc_membership() 在出口统一填充（独立表查询，不进固定列索引）。
        packed_ohc_ids: Vec::new(),
    })
}

/// BUG-1208：给一批条目补 OHC 归属事实（哪些合集打包了这条源）。
///
/// 判据取 `media_ohc_membership` 落库事实，禁止用 size/contentType 等替身推断。
/// 凡是返回 `MediaItem` 的出口都必须调用（与 `attach_bytes_presence` 同纪律）。
/// 新表由 CORE_DDL 的 CREATE TABLE IF NOT EXISTS 自动建，老库缺表时静默跳过（零回归）。
pub async fn attach_ohc_membership(
    items: &mut [MediaItem],
    conn: &libsql::Connection,
) -> libsql::Result<()> {
    if items.is_empty() {
        return Ok(());
    }
    // 老库可能尚未 migrate 出新表；探测失败一律当作"无归属"，绝不让详情页整体报错。
    let table_exists = match conn
        .query(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_ohc_membership'",
            (),
        )
        .await
    {
        Ok(mut rows) => rows.next().await?.is_some(),
        Err(_) => false,
    };
    if !table_exists {
        return Ok(());
    }
    for it in items.iter_mut() {
        let mut rows = conn
            .query(
                "SELECT ohc_id FROM media_ohc_membership WHERE item_id = ?1 ORDER BY created_at, ohc_id",
                params![it.id],
            )
            .await?;
        let mut ids = Vec::new();
        while let Some(r) = rows.next().await? {
            if let Ok(id) = r.get::<String>(0) {
                ids.push(id);
            }
        }
        it.packed_ohc_ids = ids;
    }
    Ok(())
}

/// 给一批条目补上磁盘字节真值（BUG-132），并顺手解析绝对路径（P2）。
///
/// **凡是返回 `MediaItem` 的出口都必须过这一道** —— 否则下发的是上面的占位值。
/// 当前出口只有 `list_media_items` / `get_media_item` 两个；**新增出口时同样必须调用**。
///
/// 成本：每条一次 stat（`tokio::fs`，不占运行时线程、不碰 DB）。一页至多 500 条，
/// 远低于一次 DB 查询；这里**不做批量裁剪** —— 裁剪等于放行未校验的条目，
/// BUG-101（「已缓存」却 404）会原样复发。
///
/// P2 起磁盘探测以**解析后的绝对路径**为准（`file_path` 是库根相对路径，
/// 直接 stat 必然 Missing，等于全库「不可播」）；同一解析结果也回填
/// `absolute_path`，前端无需重复实现解析链。
pub async fn attach_bytes_presence(items: &mut [MediaItem], lib_root: &std::path::Path) {
    for it in items.iter_mut() {
        it.absolute_path = it
            .file_path
            .as_deref()
            // 出口形态统一 `/`（2026-10-22）：`absolutePath` 会原样进前端，
            // `\` 在 JS 里是转义字符。`Path::new("D:/x")` 在 Windows 上照样能用，
            // 所以规范化不损失任何能力（`probe_cached_bytes` 照旧吃这个串）。
            .map(|p| orig_core::paths::to_wire(&crate::cache::resolve_item_path(lib_root, p)));
        it.bytes_presence = match it.absolute_path.as_deref() {
            // BUG-818：列表出口走带 last-known 记忆的稳定版 —— 确证过 Present 的
            // 条目不因一次瞬态 stat 错误被压成 Unknown（进而被前端当「没有字节」）。
            Some(p) => crate::cache::probe_cached_bytes_stable(p).await,
            None => BytesPresence::Missing,
        };
    }
}

/// 内容行投影。
///
/// 归属用**标量子查询**而非 LEFT JOIN：一条内容可能被编入多个剧集
/// （例如同时属于「城市与科技」与某图集），JOIN 会让同一行在列表里出现多次，
/// 前端 `key=id` 冲突并出现重复卡片。子查询保证恒定一行一内容。
const ITEM_SELECT: &str = "
    SELECT i.id, i.source, i.ref, i.title, i.kind, i.file_path, i.poster,
           i.size, i.duration, i.width, i.height, i.added_at,
           -- BUG-1051：归属先取分集，未入集但入剧的图取 media_series_image。
           COALESCE((SELECT e.series_id FROM media_episode e WHERE e.item_id = i.id
                      ORDER BY e.season, e.episode_no, e.episode_part LIMIT 1),
                    (SELECT si.series_id FROM media_series_image si WHERE si.item_id = i.id
                      ORDER BY si.sort_no, si.series_id LIMIT 1)) AS series_id,
           (SELECT s.title FROM media_series s WHERE s.id = COALESCE(
                    (SELECT e.series_id FROM media_episode e WHERE e.item_id = i.id
                      ORDER BY e.season, e.episode_no, e.episode_part LIMIT 1),
                    (SELECT si.series_id FROM media_series_image si WHERE si.item_id = i.id
                      ORDER BY si.sort_no, si.series_id LIMIT 1))) AS series_title,
           i.description,
           i.source_title,
           (SELECT e.season FROM media_episode e WHERE e.item_id = i.id
             ORDER BY e.season, e.episode_no LIMIT 1) AS series_season,
           (SELECT e.episode_no FROM media_episode e WHERE e.item_id = i.id
             ORDER BY e.season, e.episode_no LIMIT 1) AS series_episode_no,
           (SELECT e.episode_no_end FROM media_episode e WHERE e.item_id = i.id
             ORDER BY e.season, e.episode_no LIMIT 1) AS series_episode_no_end,
           (SELECT COUNT(*) FROM media_episode e2
             WHERE e2.series_id = (SELECT e.series_id FROM media_episode e WHERE e.item_id = i.id
                                     ORDER BY e.season, e.episode_no LIMIT 1)) AS series_episode_count,
           i.content_hash,
           i.content_type,
           i.has_watermark,
           i.watermark_verdict
      FROM media_item i";

fn order_by(sort: Option<&str>) -> &'static str {
    match sort {
        Some("title") => "i.title COLLATE NOCASE ASC",
        Some("duration") => "COALESCE(i.duration, 0) DESC",
        Some("size") => "COALESCE(i.size, 0) DESC",
        Some("oldest") => "i.added_at ASC, i.id ASC",
        // 显式写出「最近添加」而不是靠 `_` 兜底：访客站把它当前默认序（BUG-1034），
        // 若将来改默认分支，默认序会跟着变，那是一次**静默**的行为变更。
        Some("recent") => "i.added_at DESC, i.id DESC",
        // 剧集内分集序（BUG-1025 访客站）：按季/集号正序。
        // 必须落在 SQL 里而不是取回后本地排序 —— 否则分页每页内部有序、页间乱序。
        Some("episode") => {
            "COALESCE((SELECT e.season FROM media_episode e WHERE e.item_id = i.id \
              ORDER BY e.season, e.episode_no, e.episode_part, e.id LIMIT 1), 0) ASC, \
             COALESCE((SELECT e.episode_no FROM media_episode e WHERE e.item_id = i.id \
              ORDER BY e.season, e.episode_no, e.episode_part, e.id LIMIT 1), 0) ASC, i.id ASC"
        }
        _ => "i.added_at DESC, i.id DESC",
    }
}

/// 「零认领」（未归档）谓词 —— **三张认领表全空**才算（BUG-304 / D18）。
///
/// 为什么不能只查 `media_episode`：集级挂图（`media_episode_image`，BUG-168）与
/// 备用来源（`media_episode_source`，BUG-039）**也是认领**——只看一张表会把它们
/// 误报成孤儿（BUG-296 根因③、BUG-255 同源：只看一张表就下结论）。
///
/// 本常量是**唯一真源**：`list_media_items` / `count_media_items` 的 `unassigned`
/// 过滤与 [`Store::reconcile_unfiled_items`] 的归集范围必须逐字一致 ——
/// 否则「查出来还有 N 条」与「归集范围是另外一批」各说各话，
/// 「永远不存在未归档」这句不变量就无从检验。
///
/// 调用方包一层括号使用：`AND (?N IS NULL OR ({ZERO_CLAIM_SQL}))`。
/// 表别名固定为 `i`（`media_item`）。
pub(crate) const ZERO_CLAIM_SQL: &str = "NOT EXISTS (SELECT 1 FROM media_episode e WHERE e.item_id = i.id)
                     AND NOT EXISTS (SELECT 1 FROM media_episode_image m WHERE m.item_id = i.id)
                     AND NOT EXISTS (SELECT 1 FROM media_series_image si WHERE si.item_id = i.id)
                     AND NOT EXISTS (SELECT 1 FROM media_episode_source x WHERE x.item_id = i.id)";

/// 归集孤儿条目时给新建剧集起名（BUG-304 / D18）。
///
/// 优先取条目自己的标题 —— 那是用户能认出的东西。空标题时才给可辨识兜底，
/// 并且**如实说明这是哪一条**（`未命名视频 #12`），不是「拿内部标识伪装标题」
/// （BUG-154 的裁定针对的是后者：把 `chat:msg` 或文件名当标题展示）。
fn fallback_series_title(title: &str, kind: &str, item_id: i64) -> String {
    let t = title.trim();
    if !t.is_empty() {
        return t.to_string();
    }
    let label = match kind {
        "video" => "视频",
        "photo" => "图片",
        "audio" => "音频",
        _ => "内容",
    };
    format!("未命名{label} #{item_id}")
}

/// **内容显名唯一解析函数**（引擎侧）—— D24-A / BUG-310。
///
/// 规则：`用户自定义集名 ＞ 剧名+集号（单集用剧名） ＞ 来源原文`。
/// 与前端 `lib/displayName.ts#resolveDisplayName` **同规则**（整理模板的 `{集名}`
/// 也用它，保证「库里显示的名字」与「整理出来的文件名」不打架）。
///
/// - 用户自定义集名 = `title` 且与 `source_title` 不同（被改名过）；
/// - 剧名+集号 = `series_title` + `S{season}E{ep}`（`series_episode_count == 1` 时只给剧名）；
/// - 来源原文 = `source_title`，缺省回落 `title`。
pub fn resolve_display_name(
    title: &str,
    source_title: Option<&str>,
    series_title: Option<&str>,
    season: Option<i64>,
    episode_no: Option<i64>,
    episode_no_end: Option<i64>,
    series_episode_count: Option<i64>,
) -> String {
    let effective = title.trim();
    let source = source_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(effective);
    if !effective.is_empty() && effective != source {
        return effective.to_string();
    }
    if let Some(st) = series_title.map(str::trim).filter(|s| !s.is_empty()) {
        let single = series_episode_count == Some(1);
        if !single {
            if let (Some(se), Some(ep)) = (season, episode_no) {
                let base = format!("S{se}E{ep}");
                return match episode_no_end.filter(|e| *e > ep) {
                    Some(end) => format!("{st} {base}-{end}"),
                    None => format!("{st} {base}"),
                };
            }
        }
        return st.to_string();
    }
    source.to_string()
}

// ────────────────── 批量整理（D24-A / BUG-311）──────────────────

/// [`Store::move_item_to_slot`] 的结果（BUG-771 切片 B）。
///
/// 必须放在 `impl Store` **外**：Rust 的 `impl` 块里只能放关联函数/常量/关联类型，
/// 结构体定义不属于关联项（第一次落实现时误写进 `impl` 内，`struct is not supported
/// in impls` 直接编译失败）。
///
/// `rename_all = "camelCase"`：线格式与 shell 的 `MoveItemToSlotResult` 对齐
/// （`targetEpisodeId` / `becameSecondary` / `removedSourceEpisodes`）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveItemReport {
    /// 最终落位的那一集 `media_episode.id`。
    pub target_episode_id: i64,
    /// `true` = 落入目标集的备用来源（目标槽已被占）；`false` = 成为/保留为主条目。
    pub became_secondary: bool,
    /// 因本次移动而删除的幽灵集行数。
    pub removed_source_episodes: usize,
}

impl Store {
    /// 整理候选（BUG-311）：按 id 集合读出模板渲染所需的全字段（含剧集槽位派生）。
    ///
    /// 顺序按 `i.id` 稳定 —— 预览全表与执行必须同序，否则「预览看到第 3 行」与
    /// 「执行写的第 3 行」会对不上。
    pub async fn organize_candidates(
        &self,
        ids: &[i64],
    ) -> libsql::Result<Vec<crate::organize::OrganizeCandidate>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT i.id, i.title, i.source_title, i.kind, i.source, i.added_at, i.file_path,
                    (SELECT s.title FROM media_episode e JOIN media_series s ON s.id = e.series_id
                      WHERE e.item_id = i.id ORDER BY e.season, e.episode_no LIMIT 1) AS series_title,
                    (SELECT e.season FROM media_episode e WHERE e.item_id = i.id
                      ORDER BY e.season, e.episode_no LIMIT 1) AS season,
                    (SELECT e.episode_no FROM media_episode e WHERE e.item_id = i.id
                      ORDER BY e.season, e.episode_no LIMIT 1) AS episode_no,
                    (SELECT e.episode_no_end FROM media_episode e WHERE e.item_id = i.id
                      ORDER BY e.season, e.episode_no LIMIT 1) AS episode_no_end,
                    (SELECT COUNT(*) FROM media_episode e2
                      WHERE e2.series_id = (SELECT e.series_id FROM media_episode e
                                              WHERE e.item_id = i.id
                                              ORDER BY e.season, e.episode_no LIMIT 1)) AS series_episode_count
               FROM media_item i
              WHERE i.id IN ({placeholders})
              ORDER BY i.id"
        );
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt.query(ids.to_vec()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(crate::organize::OrganizeCandidate {
                item_id: r.get(0)?,
                title: r.get(1)?,
                source_title: r.get(2)?,
                kind: r.get(3)?,
                source: r.get(4)?,
                added_at: r.get(5)?,
                file_path: r.get(6)?,
                series_title: r.get(7)?,
                season: r.get(8)?,
                episode_no: r.get(9)?,
                episode_no_end: r.get(10)?,
                series_episode_count: r.get(11)?,
            });
        }
        Ok(out)
    }

    /// BUG-469：剧集正片的分集**条目 id**（按季/集号排序；空槽 `item_id IS NULL` 跳过）。
    /// 剧集级整理的视频组输入 —— 条目字段（季/集号上下文）由 `organize_candidates` 补全。
    pub async fn series_episode_item_ids(&self, series_id: i64) -> libsql::Result<Vec<i64>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT item_id FROM media_episode \
                 WHERE series_id = ?1 AND item_id IS NOT NULL \
                 ORDER BY season, episode_no",
            )
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get::<i64>(0)?);
        }
        Ok(out)
    }

    /// BUG-469：剧集挂图候选 —— photo 条目 + 它所挂那一集的（季/集号）上下文。
    ///
    /// 同一张图挂多集时取**最小槽位**（season, episode_no, sort_no）的那一集（确定性）；
    /// 没有任何挂图的剧集返回空。图片自身不是分集（`organize_candidates` 的子查询
    /// 对 photo 恒 NULL）⇒ 上下文由本方法按挂接关系补写。
    pub async fn series_image_candidates(
        &self,
        series_id: i64,
    ) -> libsql::Result<Vec<crate::organize::OrganizeCandidate>> {
        // 1) 挂接行（已按最小槽位排序；Rust 侧按 item_id 去重保首条）
        let stmt = self
            .conn
            .prepare(
                "SELECT m.item_id, e.season, e.episode_no, m.sort_no \
                 FROM media_episode_image m \
                 JOIN media_episode e ON e.id = m.episode_id \
                 WHERE e.series_id = ?1 \
                 ORDER BY e.season, e.episode_no, m.sort_no",
            )
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let mut slot_of: std::collections::HashMap<i64, (i64, i64)> =
            std::collections::HashMap::new();
        let mut ids: Vec<i64> = Vec::new();
        while let Some(r) = rows.next().await? {
            let item_id: i64 = r.get(0)?;
            if slot_of.contains_key(&item_id) {
                continue; // 同图多集：保最小槽位（SQL 已排序，首条即最小）
            }
            let season: Option<i64> = r.get(1)?;
            let ep: Option<i64> = r.get(2)?;
            slot_of.insert(item_id, (season.unwrap_or(0), ep.unwrap_or(0)));
            ids.push(item_id);
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        // 2) 条目字段（file_path / 标题 / 来源等）复用既有候选查询
        let mut cands = self.organize_candidates(&ids).await?;
        // 补写上下文 —— photo 条目在 organize_candidates 里（季/集号/剧名）恒 NULL：
        // {剧名} 等模板变量对图片同样要有值（否则 `剧名/extras/` 渲染成 `extras/`）。
        let stmt = self
            .conn
            .prepare("SELECT title FROM media_series WHERE id = ?1")
            .await?;
        let mut srows = stmt.query(params![series_id]).await?;
        let series_title: Option<String> = match srows.next().await? {
            Some(r) => Some(r.get(0)?),
            None => None,
        };
        for c in cands.iter_mut() {
            if let Some((s, e)) = slot_of.get(&c.item_id) {
                c.season = Some(*s);
                c.episode_no = Some(*e);
                c.series_title = series_title.clone();
            }
        }
        // organize_candidates 按 i.id 排序 ⇒ 按挂接顺序（最小槽位优先）重排
        cands.sort_by_key(|c| {
            slot_of
                .get(&c.item_id)
                .map(|(s, e)| (*s, *e))
                .unwrap_or((i64::MAX, i64::MAX))
        });
        Ok(cands)
    }

    /// BUG-469：metadata 导出源（文字组）—— 剧级文字 + 分集位置与标题。
    /// 标题取自**条目**（`media_item.title`），分集只是位置；剧不存在 ⇒ `None`。
    pub async fn series_meta_export(
        &self,
        series_id: i64,
    ) -> libsql::Result<Option<crate::organize::SeriesMetaExport>> {
        let stmt = self
            .conn
            .prepare("SELECT title, description, year, kind FROM media_series WHERE id = ?1")
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let Some(series_row) = rows.next().await? else {
            return Ok(None);
        };
        let title: String = series_row.get(0)?;
        let description: Option<String> = series_row.get(1)?;
        let year: Option<i64> = series_row.get(2)?;
        let kind: String = series_row.get(3)?;

        let stmt = self
            .conn
            .prepare(
                "SELECT e.season, e.episode_no, e.episode_no_end, i.title \
                 FROM media_episode e \
                 LEFT JOIN media_item i ON i.id = e.item_id \
                 WHERE e.series_id = ?1 \
                 ORDER BY e.season, e.episode_no",
            )
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let mut episodes = Vec::new();
        while let Some(r) = rows.next().await? {
            episodes.push(crate::organize::SeriesMetaEpisode {
                season: r.get(0)?,
                episode_no: r.get(1)?,
                episode_no_end: r.get(2)?,
                title: r.get(3)?,
            });
        }
        Ok(Some(crate::organize::SeriesMetaExport {
            title,
            description,
            year,
            kind,
            episodes,
        }))
    }

    /// 登记一条**外部发布路径**（整理产物）—— D24-A / BUG-311。
    ///
    /// 幂等：同 (item_id, path) 覆盖 `mode`/`created_at`（重跑整理不产生重复行）。
    pub async fn record_publish(
        &self,
        item_id: i64,
        path: &str,
        mode: &str,
    ) -> libsql::Result<()> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO media_publish (item_id, path, mode, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![item_id, path, mode, now_secs()],
            )
            .await?;
        Ok(())
    }

    /// 某条目已登记的发布路径（外部整理产物）。
    pub async fn list_publish(&self, item_id: i64) -> libsql::Result<Vec<String>> {
        let stmt = self
            .conn
            .prepare("SELECT path FROM media_publish WHERE item_id = ?1 ORDER BY created_at, path")
            .await?;
        let mut rows = stmt.query(params![item_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get(0)?);
        }
        Ok(out)
    }

    /// 退发布：删除某条目一条指定的发布登记（BUG-896 重新整理去重）。
    ///
    /// 只删 `media_publish` 行、不碰字节/登记/引用计数 —— 发布层产物是可重建的视图，
    /// blob 本体与 `media_item.file_path` 才是身份轴（`storage-layout.md` 两轴分离）。
    pub async fn delete_publish(&self, item_id: i64, path: &str) -> libsql::Result<()> {
        self.conn
            .execute(
                "DELETE FROM media_publish WHERE item_id = ?1 AND path = ?2",
                params![item_id, path],
            )
            .await?;
        Ok(())
    }
}

// ────────────────────────────── Store 扩展 ──────────────────────────────
impl Store {
    // ---- 内容（items） ----

    /// 列表查询。所有过滤条件可选；`unassigned` 与 `series_id` 互斥（后者优先）。
    pub async fn list_media_items(&self, q: &ItemQuery) -> libsql::Result<Vec<MediaItem>> {
        let limit = if q.limit == 0 { 60 } else { q.limit.min(500) };
        let unassigned = if q.unassigned && q.series_id.is_none() {
            Some(1i64)
        } else {
            None
        };
        // BUG-304 / D18：`has_bytes` ⇒ 只列已落盘条目（成品列表不列无字节）。
        let has_bytes = if q.has_bytes { Some(1i64) } else { None };
        let other_kinds = if q.other_kinds { Some(1i64) } else { None };
        let sql = format!(
            "{ITEM_SELECT}
             WHERE (?1 IS NULL OR i.kind = ?1)
               AND (?2 IS NULL OR i.title LIKE '%' || ?2 || '%')
               AND (?3 IS NULL OR i.id IN (SELECT item_id FROM media_item_tag WHERE tag_id = ?3))
               AND (?4 IS NULL OR i.id IN (SELECT item_id FROM media_episode WHERE series_id = ?4))
               AND (?5 IS NULL OR ({ZERO_CLAIM_SQL}))
               AND (?8 IS NULL OR i.file_path IS NOT NULL)
               AND (?9 IS NULL OR i.content_type = ?9)
               AND (?10 IS NULL OR i.kind NOT IN ({}))
               AND (?11 IS NULL OR i.watermark_verdict = ?11)
             ORDER BY {}
             LIMIT ?6 OFFSET ?7",
            primary_kinds_sql(),
            order_by(q.sort.as_deref())
        );
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt
            .query(params![
                q.kind.clone(),
                q.q.clone(),
                q.tag_id,
                q.series_id,
                unassigned,
                limit,
                q.offset,
                has_bytes,
                q.content_type.clone(),
                other_kinds,
                q.watermark_verdict,
            ])
            .await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(media_item_from_row(&r)?);
        }
        self.attach_item_tags(&mut out).await?;
        let lib_root = self.library_root().await;
        attach_bytes_presence(&mut out, &lib_root).await; // BUG-132：出口必须补字节真值
        // BUG-1208：补 OHC 归属事实（列表出口同样要给卡片标记判据）。
        attach_ohc_membership(&mut out, &self.conn).await?;
        Ok(out)
    }

    /// 统计满足同样过滤条件的总数（分页用）。
    ///
    /// **必须与 `list_media_items` 用逐字相同的谓词** —— 否则 `total` 与列表各说各话
    /// （BUG-304 新增 `has_bytes` 时同规补上）。
    pub async fn count_media_items(&self, q: &ItemQuery) -> libsql::Result<i64> {
        let unassigned = if q.unassigned && q.series_id.is_none() {
            Some(1i64)
        } else {
            None
        };
        let has_bytes = if q.has_bytes { Some(1i64) } else { None };
        let other_kinds = if q.other_kinds { Some(1i64) } else { None };
        let stmt = self
            .conn
            .prepare(&format!(
                "SELECT COUNT(*) FROM media_item i
                  WHERE (?1 IS NULL OR i.kind = ?1)
                    AND (?2 IS NULL OR i.title LIKE '%' || ?2 || '%')
                    AND (?3 IS NULL OR i.id IN (SELECT item_id FROM media_item_tag WHERE tag_id = ?3))
                    AND (?4 IS NULL OR i.id IN (SELECT item_id FROM media_episode WHERE series_id = ?4))
                    AND (?5 IS NULL OR ({ZERO_CLAIM_SQL}))
                    AND (?6 IS NULL OR i.file_path IS NOT NULL)
                    AND (?7 IS NULL OR i.content_type = ?7)
                    AND (?8 IS NULL OR i.kind NOT IN ({}))
                    AND (?9 IS NULL OR i.watermark_verdict = ?9)",
                primary_kinds_sql()
            ))
            .await?;
        let mut rows = stmt
            .query(params![
                q.kind.clone(),
                q.q.clone(),
                q.tag_id,
                q.series_id,
                unassigned,
                has_bytes,
                q.content_type.clone(),
                other_kinds,
                q.watermark_verdict,
            ])
            .await?;
        match rows.next().await? {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 散片按 `kind` 分组计数（访客站分类导航，BUG-1029）。
    ///
    /// 口径与 `ItemQuery { unassigned: true, has_bytes: true }` **逐字一致**
    /// （`ZERO_CLAIM_SQL` + `file_path IS NOT NULL`）：导航上的数字与点进去以后
    /// 列表的 `total` 必须同源，否则又会出现「显示 12，点进去 0 条」。
    ///
    /// 只统计**未归入任何剧集**的内容 —— 剧集内部分集属于「剧集」这个分类，
    /// 不能让同一份内容同时出现在「视频」里（那是重复计数，也是本轮诉求的根因）。
    pub async fn count_unassigned_by_kind(&self) -> libsql::Result<Vec<(String, i64)>> {
        let stmt = self
            .conn
            .prepare(&format!(
                "SELECT i.kind, COUNT(*) FROM media_item i
                  WHERE i.file_path IS NOT NULL
                    AND ({ZERO_CLAIM_SQL})
                  GROUP BY i.kind"
            ))
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get::<String>(0)?, r.get::<i64>(1)?));
        }
        Ok(out)
    }

    /// 批量回填条目标签（一次 IN 查询，避免 N+1）。
    async fn attach_item_tags(&self, items: &mut [MediaItem]) -> libsql::Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let ids: Vec<String> = items.iter().map(|i| i.id.to_string()).collect();
        let sql = format!(
            "SELECT it.item_id, t.id, t.name, t.color
               FROM media_item_tag it JOIN media_tag t ON t.id = it.tag_id
              WHERE it.item_id IN ({})
              ORDER BY t.name",
            ids.join(",")
        );
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt.query(()).await?;
        let mut map: std::collections::HashMap<i64, Vec<TagRef>> =
            std::collections::HashMap::new();
        while let Some(r) = rows.next().await? {
            let item_id: i64 = r.get(0)?;
            map.entry(item_id).or_default().push(TagRef {
                id: r.get(1)?,
                name: r.get(2)?,
                color: r.get(3)?,
            });
        }
        for it in items.iter_mut() {
            if let Some(tags) = map.remove(&it.id) {
                it.tags = tags;
            }
        }
        Ok(())
    }

    /// 取单条内容。
    pub async fn get_media_item(&self, id: i64) -> libsql::Result<Option<MediaItem>> {
        let row = self
            .row_opt(&format!("{ITEM_SELECT} WHERE i.id = ?1"), params![id])
            .await?;
        match row {
            Some(r) => {
                let mut it = media_item_from_row(&r)?;
                let mut v = vec![it];
                self.attach_item_tags(&mut v).await?;
                it = v.remove(0);
                let lib_root = self.library_root().await;
                attach_bytes_presence(std::slice::from_mut(&mut it), &lib_root).await; // BUG-132
                // BUG-1208：补 OHC 归属事实（详情页标记判据）。
                attach_ohc_membership(std::slice::from_mut(&mut it), &self.conn).await?;
                Ok(Some(it))
            }
            None => Ok(None),
        }
    }

    /// BUG-1208：`create_ohc` 成功后登记「源条目 → 合集」归属事实。
    ///
    /// 与字节写入同调用点，但不跨事务（`.ohc` 是文件、归属是 DB 行，无法同事务原子）；
    /// 顺序为「先写文件、再登记归属」——文件失败则无归属，归属失败则如实报错由上层重试。
    pub async fn record_ohc_membership(
        &self,
        item_id: i64,
        ohc_id: &str,
        episode_index: i64,
    ) -> libsql::Result<()> {
        let t = now_secs();
        self.conn
            .execute(
                "INSERT OR REPLACE INTO media_ohc_membership
                   (item_id, ohc_id, episode_index, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![item_id, ohc_id, episode_index, t],
            )
            .await?;
        Ok(())
    }

    /// 新增/更新内容（按 `source`+`ref` 幂等）。返回行 id。
    ///
    /// `description` 与 `title` 是**同一份原文的两个字段**（见 [`split_caption`]）：
    /// 调用方必须一起传，否则条目只有标题没有介绍，播放页又只剩一坨原文。
    #[allow(clippy::too_many_arguments)]
    pub async fn upsert_media_item(
        &self,
        source: &str,
        ref_key: &str,
        title: &str,
        kind: &str,
        file_path: Option<&str>,
        size: Option<i64>,
        duration: Option<i64>,
        description: Option<&str>,
    ) -> libsql::Result<i64> {
        let t = now_secs();
        self.conn
            .execute(
                "INSERT INTO media_item (source, ref, title, kind, file_path, size, duration, added_at, description, source_title)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?3)
                 ON CONFLICT(source, ref) DO UPDATE SET
                   title = COALESCE(NULLIF(excluded.title, ''), media_item.title),
                   -- source_title 只认**第一个非空**的来源名（BUG-310 只读事实）：
                   -- 已有非空值就永不覆盖，保证「来源原文」不随重新入库 / 用户改名漂移。
                   source_title = COALESCE(NULLIF(media_item.source_title, ''), NULLIF(excluded.source_title, '')),
                   kind = excluded.kind,
                   file_path = COALESCE(excluded.file_path, media_item.file_path),
                   size = COALESCE(excluded.size, media_item.size),
                   -- duration 回填（BUG-031）：首次入库元数据缺 duration 时，后续重新缓存
                   -- 必须能补上（此前 DO UPDATE 不含该列，缺了就永远是 NULL）。
                   duration = COALESCE(excluded.duration, media_item.duration),
                   -- 介绍同样回填：早期入库的行没有介绍，重新缓存时补上。
                   description = COALESCE(NULLIF(excluded.description, ''), media_item.description)",
                params![source, ref_key, title, kind, file_path, size, duration, t, description],
            )
            .await?;
        let row = self
            .row_opt(
                "SELECT id FROM media_item WHERE source = ?1 AND ref = ?2",
                params![source.to_string(), ref_key.to_string()],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 显式写入 `file_path`（`None` = 置空）：清缓存与字节回填的**唯一入口**。
    ///
    /// 缺陷原形（BUG-051 / C3）：`upsert_media_item` 里是
    /// `file_path = COALESCE(excluded.file_path, media_item.file_path)`——
    /// 传 NULL 时**保留旧值**，于是「把字节清掉」这个语义根本无法表达，
    /// 清缓存后条目仍指向已删文件（悬空路径）。本函数不做 COALESCE：写什么就是什么。
    pub async fn set_item_file_path(
        &self,
        id: i64,
        file_path: Option<&str>,
    ) -> libsql::Result<bool> {
        // D24-A（BUG-309）：位置层唯一入口 → **引用计数的 release 挂在这里**（设计 §2.3）。
        // 挂在 `purge_item` 里只会覆盖「缓存清理面板」那一条路，而 `delete_media_item`
        // 是另一条路径 —— 漏掉它就只增不减，blob 永不回收 = 静默磁盘泄漏。
        self.set_item_file_path_with_blob(id, file_path, None, 0).await
    }

    /// 位置层写入（含 blob 引用计数的唯一权威入口，D24-A / BUG-309）。
    ///
    /// 在一个**顺序事务**里完成：release 旧 hash → acquire 新 hash → 写
    /// `file_path` + `content_hash`。hash 未变时只改路径（不重复计数）。
    ///
    /// - `file_path = None` ⇒ 清字节：release 旧 hash、`content_hash` 置空；
    /// - `new_hash = Some` ⇒ 字节落到某个 blob：acquire（refcount +1）。
    ///
    /// **归零不在这里删字节**：本函数只维护计数，字节的 unlink 由调用方在
    /// `release_blob` 返回 `true`（orphan）时执行 —— 让「位置层」与「字节层」分离。
    pub async fn set_item_file_path_with_blob(
        &self,
        id: i64,
        file_path: Option<&str>,
        new_hash: Option<&str>,
        new_size: i64,
    ) -> libsql::Result<bool> {
        let old: Option<String> = self
            .row_opt(
                "SELECT content_hash FROM media_item WHERE id = ?1",
                params![id],
            )
            .await?
            .and_then(|r| r.get::<Option<String>>(0).ok())
            .flatten();
        if old.as_deref() != new_hash {
            if let Some(h) = old.as_deref() {
                self.release_blob(Some(h)).await?;
            }
            if let Some(h) = new_hash {
                self.blob_acquire(h, new_size).await?;
            }
        }
        let n = self
            .conn
            .execute(
                // BUG-837：cache_status 与 file_path **同事务联动**——字节落盘 ⇒ 'cached'，
                // 字节清空 ⇒ NULL（回到「待处理」）。派生链不再只靠 4 个异构源现算，
                // 「放完了还显示未缓存」的状态漂移在此处结构性消灭。
                "UPDATE media_item SET file_path = ?1, content_hash = ?2, \
                 cache_status = CASE WHEN ?1 IS NULL THEN NULL ELSE 'cached' END \
                 WHERE id = ?3",
                params![file_path, new_hash, id],
            )
            .await?;
        Ok(n > 0)
    }

    /// blob 引用计数 +1（D24-A / BUG-309）：无行则 insert(refcount=1)，有行则 +1。
    ///
    /// `size` 只在**首次**插入时生效（冲突时保留既有 size，避免后来的 size=0 覆盖真值）。
    pub async fn blob_acquire(&self, hash: &str, size: i64) -> libsql::Result<()> {
        self.conn
            .execute(
                "INSERT INTO media_blob (hash, size, refcount, created_at, last_seen_at) \
                 VALUES (?1, ?2, 1, ?3, ?3) \
                 ON CONFLICT(hash) DO UPDATE SET \
                    refcount = media_blob.refcount + 1, \
                    last_seen_at = ?3, \
                    size = CASE WHEN excluded.size > 0 THEN excluded.size ELSE media_blob.size END",
                params![hash, size, now_secs()],
            )
            .await?;
        Ok(())
    }

    /// blob 引用计数 -1（D24-A / BUG-309）：返回 `true` 表示**归零**（调用方据此 unlink 字节）。
    ///
    /// `None` / 未知 hash ⇒ `false`（不是受管 blob，调用方按老语义处理）。
    pub async fn release_blob(&self, hash: Option<&str>) -> libsql::Result<bool> {
        let Some(h) = hash else { return Ok(false) };
        let n = self
            .conn
            .execute(
                "UPDATE media_blob SET refcount = refcount - 1 WHERE hash = ?1",
                params![h],
            )
            .await?;
        if n == 0 {
            return Ok(false);
        }
        let orphan = self
            .row_opt("SELECT refcount FROM media_blob WHERE hash = ?1", params![h])
            .await?
            .map(|r| r.get::<i64>(0).unwrap_or(1) <= 0)
            .unwrap_or(false);
        if orphan {
            self.conn
                .execute("DELETE FROM media_blob WHERE hash = ?1", params![h])
                .await?;
        }
        Ok(orphan)
    }

    /// 清条目字节（D24-A / BUG-309）：**同一处**完成「release 旧 hash → 置空
    /// `file_path` + `content_hash`」，并回传是否归零。
    ///
    /// 返回 `Some(true)` = 该 blob 引用归零（调用方应 unlink 字节）；`Some(false)` =
    /// 还有其他条目引用（字节必须留下）；`None` = 该条目**不是受管 blob**
    /// （无 hash，或 hash 只作内容身份、字节在平铺目录 —— BUG-420），
    /// 调用方按老语义「有字节就删」处理。
    ///
    /// release 与置空**必须同处** —— 分成两处（如 `release_blob` + `set_item_file_path`）
    /// 会让 `set_item_file_path_with_blob` 再 release 一次，引用计数双重扣减。
    pub async fn clear_item_bytes(&self, id: i64) -> libsql::Result<Option<bool>> {
        let (old, fp): (Option<String>, Option<String>) = self
            .row_opt(
                "SELECT content_hash, file_path FROM media_item WHERE id = ?1",
                params![id],
            )
            .await?
            .map(|r| (r.get::<Option<String>>(0).ok().flatten(), r.get::<Option<String>>(1).ok().flatten()))
            .unwrap_or((None, None));
        // BUG-420：只有**字节真的落在 `.blobs` 下**的条目才有 refcount 可言。
        // 平铺条目（存量回填 hash 后）在 `media_blob` 里没有行 —— `release_blob` 会
        // 返回 `false`，被调用方读成「还有其他条目引用」⇒ 文件永不回收（静默泄漏）。
        // 故这类条目按「非受管」返回 `None`，与无 hash 的存量条目同一处理。
        let managed = fp
            .as_deref()
            .map(|p| p.contains(crate::blob::BLOB_DIR))
            .unwrap_or(false);
        let orphan = match old.as_deref() {
            Some(h) if managed => Some(self.release_blob(Some(h)).await?),
            _ => None,
        };
        self.conn
            .execute(
                "UPDATE media_item SET file_path = NULL, content_hash = NULL WHERE id = ?1",
                params![id],
            )
            .await?;
        Ok(orphan)
    }

    /// 只写内容 hash、**不**动 blob 引用计数（BUG-420）。
    ///
    /// 与 [`Self::set_item_file_path_with_blob`] 的分工：那条路只给「字节真的落在
    /// `<download_dir>/.blobs/ab/cd/<hash>`」的条目用 —— 它会 acquire 一行 refcount，
    /// 而归零时调用方会去 unlink **blob 路径**。存量条目的字节还在平铺目录里
    /// （旧库根相对路径 / 旧绝对路径），给它们记 hash 却不能记 refcount：否则
    /// `media_blob` 里会多出一批「字节并不在 blob 路径上」的行，回收语义整片失真。
    ///
    /// 故本函数只写 `content_hash` 一列 —— **hash 是内容身份**（归并判据，BUG-407/408），
    /// 与「字节存在哪」解耦。
    pub async fn set_item_content_hash(&self, id: i64, hash: &str) -> libsql::Result<bool> {
        let n = self
            .conn
            .execute(
                "UPDATE media_item SET content_hash = ?1 WHERE id = ?2",
                params![hash, id],
            )
            .await?;
        Ok(n > 0)
    }

    /// 写入条目的画面尺寸（BUG-113）：`media_item.width/height` 一直都在，
    /// 但**从来没有写入路径**（全库 715/715 为 NULL）—— 质量维度因此不可用。
    ///
    /// 只补空（`COALESCE`）：尺寸是来源事实，不覆盖已有值；两个都 None 时不动数据库。
    pub async fn set_item_dims(
        &self,
        id: i64,
        width: Option<i64>,
        height: Option<i64>,
    ) -> libsql::Result<()> {
        if width.is_none() && height.is_none() {
            return Ok(());
        }
        self.conn
            .execute(
                "UPDATE media_item
                    SET width  = COALESCE(width, ?2),
                        height = COALESCE(height, ?3)
                  WHERE id = ?1",
                params![id, width, height],
            )
            .await?;
        Ok(())
    }

    /// BUG-297：把相册组 id 写进条目自己（`media_item.album_group`）。
    ///
    /// `None` 是 **no-op**，不是「清空」：登记发生在 T0（元数据行可能还没到），
    /// 取不到组只能用 NULL 表示「还不知道」，绝不能用它覆盖后来写入的真值。
    pub async fn set_item_album_group(&self, id: i64, group: Option<i64>) -> libsql::Result<()> {
        let Some(g) = group else { return Ok(()) };
        self.conn
            .execute(
                "UPDATE media_item SET album_group = ?2 WHERE id = ?1",
                params![id, g],
            )
            .await?;
        Ok(())
    }

    /// BUG-706：把 TG 文件唯一 id 写进条目自己（`media_item.file_uid`）。
    ///
    /// `None` 是 **no-op**，不是「清空」：登记发生在 T0（元数据可能还没到），取不到
    /// file_uid 只能用 NULL 表示「还不知道」，绝不能用它覆盖后来写入的真值。命中判重、
    /// 避免同一文件被转发到收藏后当作两条无关消息重复下载靠的就是这一列。
    pub async fn set_item_file_uid(&self, id: i64, file_uid: Option<&str>) -> libsql::Result<()> {
        let Some(u) = file_uid else { return Ok(()) };
        self.conn
            .execute(
                "UPDATE media_item SET file_uid = ?2 WHERE id = ?1",
                params![id, u],
            )
            .await?;
        Ok(())
    }

    /// BUG-837：持久化条目的缓存状态（`media_item.cache_status`）。
    ///
    /// 「已缓存/未缓存」此前是从 4 个异构源现算的派生值、播放完成与任何写入零联动；
    /// 本方法是播放路径唯一的持久化落点：整段播放完成（`onVideoEnded` →
    /// `POST /api/media/items/:id/cache-status`）时写 `'played'`，字节已完整在盘时
    /// 由调用方写 `'cached'`。派生链读取该列作为第 5 个真源，UI 不再把放完的视频
    /// 永远画成「未缓存」。
    pub async fn set_item_cache_status(&self, id: i64, status: &str) -> libsql::Result<()> {
        self.conn
            .execute(
                "UPDATE media_item SET cache_status = ?2 WHERE id = ?1",
                params![id, status],
            )
            .await?;
        Ok(())
    }

    /// BUG-837：读条目的持久化缓存状态（NULL = 从未持久化过）。
    pub async fn get_item_cache_status(&self, id: i64) -> libsql::Result<Option<String>> {
        let row = self
            .row_opt(
                "SELECT cache_status FROM media_item WHERE id = ?1",
                params![id],
            )
            .await?;
        match row {
            Some(r) => Ok(r.get::<Option<String>>(0)?),
            None => Ok(None),
        }
    }

    /// BUG-706：按 TG 文件唯一 id 查「已有且字节在盘」的条目——下载前判重。
    ///
    /// 只返回 `file_path` 非空（字节已归仓、可被复用）的条目；`file_path` 为空（缓存被清）
    /// 仍要下载，不命中。返回 `(item_id, file_path, content_hash, size)`，调用方据此把新条目
    /// 直接指向已存在的 blob（只加引用计数），跳过网络拉取。
    pub async fn find_item_by_file_uid_with_bytes(
        &self,
        file_uid: &str,
    ) -> libsql::Result<Option<(i64, String, Option<String>, Option<i64>)>> {
        let row = self
            .row_opt(
                "SELECT id, file_path, content_hash, size FROM media_item
                 WHERE file_uid = ?1 AND file_path IS NOT NULL
                 LIMIT 1",
                params![file_uid],
            )
            .await?;
        match row {
            Some(r) => Ok(Some((
                r.get::<i64>(0)?,
                r.get::<String>(1)?,
                r.get::<Option<String>>(2)?,
                r.get::<Option<i64>>(3)?,
            ))),
            None => Ok(None),
        }
    }

    /// BUG-573：条目的 ffprobe 采集缓存（`format_json` 列，NULL = 尚未采集过）。
    /// 只缓存**成功**的采集结果；ffprobe 缺失 / 文件缺失不落库——装上 ffprobe 后
    /// 下一次请求就应得到真数据，不可让「当时的不可用」变成永久状态。
    pub async fn get_item_format_json(&self, id: i64) -> libsql::Result<Option<String>> {
        let row = self
            .row_opt(
                "SELECT format_json FROM media_item WHERE id = ?1",
                params![id],
            )
            .await?;
        Ok(row.and_then(|r| r.get::<Option<String>>(0).ok().flatten()))
    }

    pub async fn set_item_format_json(&self, id: i64, json: &str) -> libsql::Result<()> {
        self.conn
            .execute(
                "UPDATE media_item SET format_json = ?2 WHERE id = ?1",
                params![id, json],
            )
            .await?;
        Ok(())
    }

    /// BUG-573：ffprobe 采集顺手回填 width/height——**只补空**（与
    /// `set_item_album_group` 的 COALESCE 纪律一致），不覆盖入库时已写入的值。
    pub async fn backfill_item_dims(
        &self,
        id: i64,
        width: i64,
        height: i64,
    ) -> libsql::Result<()> {
        self.conn
            .execute(
                "UPDATE media_item SET width = COALESCE(width, ?2), \
                       height = COALESCE(height, ?3) WHERE id = ?1",
                params![id, width, height],
            )
            .await?;
        Ok(())
    }

    /// BUG-1070：ffprobe 采集顺手回填**时长**——与 `backfill_item_dims` 同纪律，
    /// 只补空（`COALESCE`），不覆盖入库时已写入的时长。
    ///
    /// 旧实现把 `durationSecs` 只写进 `format_json` 缓存，从不写 `media_item.duration`；
    /// 详情信息行读的是后者，于是「能播放但时长显示 —」。缓存命中路径也要补一次：
    /// 存量条目的 `format_json` 早就有 duration，只差这一步落列。
    pub async fn backfill_item_duration(&self, id: i64, secs: i64) -> libsql::Result<()> {
        self.conn
            .execute(
                "UPDATE media_item SET duration = COALESCE(duration, ?2) WHERE id = ?1",
                params![id, secs],
            )
            .await?;
        Ok(())
    }

    /// BUG-443：单条目的内容身份（ETag 用）。主键单行读，不走列表投影
    /// （`MediaItem` 故意不携带 hash：它是归并判据，不应进入对外 DTO）。
    pub async fn item_content_hash(&self, id: i64) -> libsql::Result<Option<String>> {
        let row = self
            .row_opt(
                "SELECT content_hash FROM media_item WHERE id = ?1",
                params![id],
            )
            .await?;
        Ok(row.and_then(|r| r.get::<Option<String>>(0).ok().flatten()))
    }

    /// 待补 hash 的条目（`content_hash` 为空且有 `file_path`）—— BUG-420 回填的扫描集。
    /// 只按「有没有 hash」筛，**不**在这里判文件是否存在：存在性要触盘，属调用方
    /// （`hash_backfill`）的事。`limit` 为 0 = 不限。
    pub async fn list_items_missing_hash(&self, limit: usize) -> libsql::Result<Vec<(i64, String)>> {
        let sql = if limit == 0 {
            "SELECT id, file_path FROM media_item \
             WHERE TRIM(COALESCE(content_hash,'')) = '' AND file_path IS NOT NULL ORDER BY id"
        } else {
            "SELECT id, file_path FROM media_item \
             WHERE TRIM(COALESCE(content_hash,'')) = '' AND file_path IS NOT NULL ORDER BY id LIMIT ?1"
        };
        let stmt = self.conn.prepare(sql).await?;
        let mut rows = if limit == 0 {
            stmt.query(()).await?
        } else {
            stmt.query(params![limit as i64]).await?
        };
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get::<i64>(0)?, r.get::<String>(1)?));
        }
        Ok(out)
    }

    /// 指定条目里**仍缺 hash**的那些（BUG-549 追加：按需回填的扫描集）。
    ///
    /// 与 [`Self::list_items_missing_hash`] 的 WHERE 子句**逐字相同**，只把范围从
    /// 「全库 ORDER BY id」换成「这 N 个 id」—— 两者若分叉，会出现「全量回填补上了、
    /// 按需回填漏了」这种只有某一侧能修好的缺陷。
    ///
    /// 存在理由：全量回填要顺序读 20 GB，只能做一次（启动期）；而「来源块要显示 hash」
    /// 是**打开面板那一刻**的需求，用户不可能为了看一眼指纹去重启一次引擎。
    /// 按集取 3~5 个文件，代价是几百 MB 的顺序读，可以就地做完。
    pub async fn list_items_missing_hash_by_ids(
        &self,
        ids: &[i64],
    ) -> libsql::Result<Vec<(i64, String)>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT id, file_path FROM media_item \
             WHERE TRIM(COALESCE(content_hash,'')) = '' AND file_path IS NOT NULL \
               AND id IN ({placeholders}) ORDER BY id"
        );
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt
            .query(libsql::params_from_iter(ids.iter().copied()))
            .await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push((r.get::<i64>(0)?, r.get::<String>(1)?));
        }
        Ok(out)
    }

    /// 内容 hash 覆盖率（BUG-420 的体检口径，`GET /api/media/hashes` 用它报数）。
    /// 四档互斥：`hashed` / `missing`（有路径无 hash）/ `no_file_path`（从未下载）。
    /// `missing` 里**包含**「路径悬空」的条目 —— 那是路径问题不是 hash 问题，
    /// 回填会跳过并单独计数，见 `hash_backfill::BackfillReport`。
    pub async fn content_hash_coverage(&self) -> libsql::Result<(i64, i64, i64)> {
        let row = self
            .row_opt(
                "SELECT \
                   SUM(CASE WHEN TRIM(COALESCE(content_hash,'')) <> '' THEN 1 ELSE 0 END), \
                   SUM(CASE WHEN TRIM(COALESCE(content_hash,'')) = '' AND file_path IS NOT NULL THEN 1 ELSE 0 END), \
                   SUM(CASE WHEN TRIM(COALESCE(content_hash,'')) = '' AND file_path IS NULL THEN 1 ELSE 0 END) \
                 FROM media_item",
                (),
            )
            .await?;
        Ok(row
            .map(|r| {
                (
                    r.get::<Option<i64>>(0).ok().flatten().unwrap_or(0),
                    r.get::<Option<i64>>(1).ok().flatten().unwrap_or(0),
                    r.get::<Option<i64>>(2).ok().flatten().unwrap_or(0),
                )
            })
            .unwrap_or((0, 0, 0)))
    }

    /// 按权威算法重建 `media_blob.refcount`（D24-A / BUG-309 §2.2）。
    ///
    /// 权威 = `SELECT COUNT(*) FROM media_item WHERE content_hash = hash`；`refcount`
    /// 只是它的缓存。启动对账 / 迁移收尾 / 恢复后各跑一次，**不报错、不告警**（以权威为准）。
    ///
    /// BUG-420：权威口径**必须**限定「字节落在 `.blobs` 下」的条目。存量回填会给
    /// 平铺条目写 `content_hash`（内容身份），但它们的字节不在内容寻址区 —— 不设闸
    /// 的话，启动对账会凭空造出 120 行「指向不存在 blob 文件」的 `media_blob` 行，
    /// 而 refcount 归零的回收动作就会去 unlink 一个从不存在的路径。
    pub async fn recount_blobs(&self) -> libsql::Result<usize> {
        // ① 条目已不再引用的 blob 行 → 删（引用计数归零）。
        self.conn
            .execute(
                "DELETE FROM media_blob WHERE hash NOT IN \
                    (SELECT content_hash FROM media_item \
                      WHERE content_hash IS NOT NULL AND instr(file_path, '.blobs') > 0)",
                (),
            )
            .await?;
        // ② 有条目引用但缺行的 blob → 补（size 取该 hash 下条目的最大值）。
        //
        // **必须** `ON CONFLICT DO NOTHING`：本函数挂在 `Store::open`（每次启动都跑），
        // 而 ① 的 DELETE 之后仍可能与 ② 的目标行重叠（并发写入 / 旧版本残留行）。
        // 无保护的 INSERT 会在这一步抛 UNIQUE —— 那会把「启动对账」变成「启动失败」，
        // 用户看到的是整个服务起不来。权威值由 ③ 统一重算，② 只负责补缺口。
        self.conn
            .execute(
                "INSERT INTO media_blob (hash, size, refcount, created_at, last_seen_at) \
                 SELECT content_hash, COALESCE(MAX(size), 0), COUNT(*), ?1, ?1 FROM media_item \
                  WHERE content_hash IS NOT NULL AND instr(file_path, '.blobs') > 0 \
                  GROUP BY content_hash \
                  ON CONFLICT(hash) DO NOTHING",
                params![now_secs()],
            )
            .await?;
        // ③ 重算引用计数（口径与 ①② 逐字一致：只数 `.blobs` 下的字节）。
        self.conn
            .execute(
                "UPDATE media_blob SET refcount = \
                    (SELECT COUNT(*) FROM media_item \
                      WHERE content_hash = media_blob.hash AND instr(file_path, '.blobs') > 0)",
                (),
            )
            .await?;
        let row = self.row_opt("SELECT COUNT(*) FROM media_blob", ()).await?;
        Ok(row.map(|r| r.get::<i64>(0).unwrap_or(0)).unwrap_or(0) as usize)
    }

    /// 字节回填的**专用语句**（byte-ownership P1 / MEDIA-DESIGN C3）。
    ///
    /// 登记前移后，任务路径的字节落盘走这里回填 `file_path`——**绝不走**
    /// `upsert_media_item`：那边 `file_path = COALESCE(excluded.file_path, …)`，
    /// 语义是「NULL 粘旧值」，表达不了「把字节落到这条已登记条目上」的写入。
    /// `file_path` 在此是直写（写什么是什么），与 [`Self::set_item_file_path`] 同一纪律。
    ///
    /// `kind` 传 `Some` 时一并校正：T0 登记时字节尚未落盘，kind 只能来自
    /// `media_type`/mime；落盘后扩展名分类（`classify_ext`）是旧实现入库的同一判据，
    /// 借回填顺手对齐（如 octet-stream 的 .mp4 文档 T0 登记为 `file`，回填校正为
    /// `video`）。None = 不碰 kind（扩展名分类不出时保持登记值）。
    /// 字节回填：写 `file_path`，并在**仅有占位 kind** 时用 `kind` 补强。
    ///
    /// BUG-418（重跑不幂等）：kind 一律只做**占位升级**（`file` → 真 kind），绝不
    /// 允许扩展名覆盖权威 kind —— 与 `strengthen_registered_item` 同一把尺子。
    /// 此前这里是 `kind = COALESCE(?3, kind)`：**无条件**把「按扩展名推出来的 kind」
    /// 写进条目，而扩展名根本不是权威事实（BUG-122：27.6% MPEG-TS 被命名成 .mp4；
    /// 本仓缓存夹具也一律落 `.mp4`）。后果是一条照片条目落盘后 kind 被静默翻成
    /// `video`，重跑走已缓存分支时 `register_item` 读回的就是 `video`，
    /// `register_slot` 据此把它当分集追加 ⇒ 剧集里凭空多出一集，幂等破裂。
    pub async fn backfill_item_bytes(
        &self,
        id: i64,
        file_path: &str,
        kind: Option<&str>,
    ) -> libsql::Result<bool> {
        let n = self
            .conn
            .execute(
                "UPDATE media_item SET file_path = ?2, \
                 kind = CASE WHEN COALESCE(kind, 'file') = 'file' \
                             THEN COALESCE(?3, kind) ELSE kind END \
                 WHERE id = ?1",
                params![id, file_path, kind],
            )
            .await?;
        Ok(n > 0)
    }

    /// 字节回填（带内容 hash）—— D24-A / BUG-309：归仓产出 blob 时的专用入口。
    ///
    /// 与 [`Self::backfill_item_bytes`] 的分工：本函数额外写 `content_hash` 并做一次
    /// blob acquire（refcount +1）。归仓把字节落到 `blobs/ab/cd/<hash>` 时**必须**走它，
    /// 否则 hash 缺失 ⇒ refcount 键为空 ⇒ 引用计数从源头就不成立。
    pub async fn backfill_item_bytes_with_blob(
        &self,
        id: i64,
        file_path: &str,
        kind: Option<&str>,
        hash: &str,
        size: i64,
    ) -> libsql::Result<bool> {
        // 先走引用计数（release 旧 / acquire 新），再写路径与 kind。
        self.set_item_file_path_with_blob(id, Some(file_path), Some(hash), size)
            .await?;
        // 同上（BUG-418）：kind 只做占位升级，不让扩展名覆盖权威 kind。
        let n = self
            .conn
            .execute(
                "UPDATE media_item SET \
                 kind = CASE WHEN COALESCE(kind, 'file') = 'file' \
                             THEN COALESCE(?2, kind) ELSE kind END \
                 WHERE id = ?1",
                params![id, kind],
            )
            .await?;
        Ok(n > 0)
    }

    /// 列出全部带本地字节的条目——清缓存的工作集（只动字节，不动事实）。
    pub async fn list_cached_items(&self) -> libsql::Result<Vec<CachedBytes>> {
        let mut rows = self
            .conn
            .query(
                "SELECT id, source, ref, file_path FROM media_item \
                 WHERE file_path IS NOT NULL",
                (),
            )
            .await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(CachedBytes {
                id: r.get(0)?,
                source: r.get(1)?,
                ref_key: r.get(2)?,
                file_path: r.get(3)?,
            });
        }
        Ok(out)
    }

    /// 带标题的缓存工作集（清理预览明细的来源）。
    ///
    /// 与 [`Self::list_cached_items`] 同源同序，只多取 `title`：预览要给的是
    /// 「将释放 X、涉及这几条」，认不出条目就没法判断该不该删。
    pub async fn list_cached_items_detail(&self) -> libsql::Result<Vec<CachedBytesDetail>> {
        let mut rows = self
            .conn
            .query(
                "SELECT id, title, source, ref, file_path, content_hash FROM media_item \
                 WHERE file_path IS NOT NULL ORDER BY id",
                (),
            )
            .await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(CachedBytesDetail {
                id: r.get(0)?,
                title: r.get(1)?,
                source: r.get(2)?,
                ref_key: r.get(3)?,
                file_path: r.get(4)?,
                content_hash: r.get(5)?,
            });
        }
        Ok(out)
    }

    /// 按 (source, ref) 反查条目 id（已缓存跳过时也要能归入剧集）。
    pub async fn item_id_by_ref(
        &self,
        source: &str,
        ref_key: &str,
    ) -> libsql::Result<Option<i64>> {
        let row = self
            .row_opt(
                "SELECT id FROM media_item WHERE source = ?1 AND ref = ?2",
                params![source.to_string(), ref_key.to_string()],
            )
            .await?;
        match row {
            Some(r) => Ok(Some(r.get(0)?)),
            None => Ok(None),
        }
    }

    /// 批量版 `item_id_by_ref`（BUG-241 Priority 2）：一次覆盖多个 ref，返回
    /// `ref -> id` 映射（未入库的 ref 不出现在 map 里）。
    ///
    /// 前端（TG 面板图片「已入库」判定）此前对每张照片各发一次 by-ref（逐条 N+1），
    /// 实测 4s 内 54 次；批量化后**一个 HTTP 请求**覆盖全部，DB 侧走索引单读，
    /// 无放大。
    pub async fn item_ids_by_refs(
        &self,
        source: &str,
        refs: &[String],
    ) -> libsql::Result<std::collections::HashMap<String, i64>> {
        let mut out = std::collections::HashMap::new();
        for r in refs {
            if let Some(id) = self.item_id_by_ref(source, r).await? {
                out.insert(r.clone(), id);
            }
        }
        Ok(out)
    }

    /// BUG-1165：批量取 `ref -> (id, kind)`，一条 IN 查询，供重归按**落库 kind**
    /// 分流（video→分集槽位 / photo→集级挂图）。
    ///
    /// `item_ids_by_refs` 只返回 id，前端此前拿 TG 消息 `type` 冒充落库 kind；
    /// 消息标 video 而条目实际是 photo 时把 photo 塞进 video 槽位 → 422。
    /// 判据真源只能是 `media_item.kind`，此查询让它一次拿齐、不引入 N+1。
    /// 未入库的 ref 不出现在 map 里（与 `item_ids_by_refs` 同语义）。
    pub async fn item_kinds_by_refs(
        &self,
        source: &str,
        refs: &[String],
    ) -> libsql::Result<std::collections::HashMap<String, (i64, String)>> {
        let mut out = std::collections::HashMap::new();
        if refs.is_empty() {
            return Ok(out);
        }
        let placeholders = refs.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT ref, id, kind FROM media_item WHERE source = ? AND ref IN ({placeholders})"
        );
        let mut vals: Vec<libsql::Value> = Vec::with_capacity(refs.len() + 1);
        vals.push(source.to_string().into());
        for r in refs {
            vals.push(r.clone().into());
        }
        let mut rows = self.conn.query(&sql, libsql::params_from_iter(vals)).await?;
        while let Some(row) = rows.next().await? {
            let ref_key: String = row.get(0)?;
            let id: i64 = row.get(1)?;
            let kind: String = row.get(2)?;
            out.insert(ref_key, (id, kind));
        }
        Ok(out)
    }

    /// 局部更新：标题 / 介绍 / 封面 / 时长 / 尺寸（None = 不改）。
    ///
    /// 标题的空值语义与介绍**刻意不同**：介绍空 = 显式清空（可表达的意图），
    /// 而标题空 = **不可表达** —— 它的列是 NOT NULL，且是列表/卡片的主标识，
    /// 写成空串会让条目在一墙内容里变成一张认不出的卡。故空/纯空白标题一律视为
    /// 「不改」（保留旧值），而不是把旧值抹掉。调用方要拒绝时应在上层报 422，
    /// 不能指望这里静默兜住 —— 兜住的是数据，不是客户端的 bug。
    pub async fn update_media_item(&self, id: i64, patch: &ItemPatch) -> libsql::Result<bool> {
        let Some(existing) = self.get_media_item(id).await? else {
            return Ok(false);
        };
        let title = match patch.title.clone().filter(|t| !t.trim().is_empty()) {
            Some(v) => v,
            None => existing.title,
        };
        let description = match patch.description.clone() {
            Some(v) => v.filter(|s| !s.trim().is_empty()), // 显式 null / 空白 = 清空
            None => existing.description,
        };
        let poster = match patch.poster.clone() {
            Some(v) => v, // 显式 null（清空）或新值
            None => existing.poster,
        };
        let duration = patch.duration.or(existing.duration);
        let width = patch.width.or(existing.width);
        let height = patch.height.or(existing.height);
        let kind = patch.kind.clone().unwrap_or(existing.kind);
        let content_type = patch
            .content_type
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(existing.content_type);
        let watermark_verdict = patch
            .watermark_verdict
            .unwrap_or(existing.watermark_verdict);
        // BUG-1250：两个字段不得各取各的。
        //
        // 旧实现在这里先算 `has_watermark`（只看 patch/existing），再算 `watermark_verdict`，
        // 于是 PATCH 只传 verdict 时前者保持 false。真栈 2560 条里有 13 条
        // verdict=1/2 却 has_watermark=false —— 用户在媒体库日常路径看到的就是
        // 「判定写了又像没写」，与本单标题「做了一半」完全对上。
        //
        // 不变量：verdict 非零（原厂 / 脏）必然意味着有水印。
        // verdict=0 时保留用户对 has_watermark 的显式值（识别手段未必只有裁定）。
        let has_watermark = patch.has_watermark.unwrap_or(existing.has_watermark)
            || watermark_verdict != crate::media::WATERMARK_VERDICT_UNKNOWN;
        self.conn
            .execute(
                "UPDATE media_item SET title = ?1, poster = ?2, duration = ?3,
                        width = ?4, height = ?5, kind = ?6, description = ?7,
                        -- BUG-310：source_title 只认**第一个非空**的标题 —— 入库时标题为空、
                        -- 后续由 caption 补强（strengthen）时把它记为来源事实；此后用户改名
                        -- 只动 title，来源事实不再漂移（已有的非空值永不覆盖）。
                        source_title = COALESCE(NULLIF(source_title, ''), NULLIF(?1, '')),
                        content_type = ?8, has_watermark = ?9, watermark_verdict = ?10
                  WHERE id = ?11",
                params![
                    title, poster, duration, width, height, kind, description, content_type,
                    has_watermark as i64, watermark_verdict, id
                ],
            )
            .await?;
        Ok(true)
    }

    /// 删除内容（同时清理标签关联与分集引用）。
    pub async fn delete_media_item(&self, id: i64) -> libsql::Result<()> {
        // 记下该条目所属剧集，删完清理空壳（BUG-031：此前只删分集行，
        // 剧集墙会留下一张 0 集的空卡片，点进去是「还没有分集」）
        let series_ids = self.series_ids_of_item(id).await?;
        self.conn
            .execute("DELETE FROM media_item_tag WHERE item_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_episode WHERE item_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_item WHERE id = ?1", params![id])
            .await?;
        for sid in series_ids {
            self.prune_empty_series(sid).await?;
        }
        Ok(())
    }

    /// 该条目归属的剧集 id 列表。
    pub async fn series_ids_of_item(&self, item_id: i64) -> libsql::Result<Vec<i64>> {
        let stmt = self
            .conn
            .prepare("SELECT DISTINCT series_id FROM media_episode WHERE item_id = ?1")
            .await?;
        let mut rows = stmt.query(params![item_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get(0)?);
        }
        Ok(out)
    }

    /// 剧集已无分集时删除该剧集（避免空壳残留）。
    pub async fn prune_empty_series(&self, series_id: i64) -> libsql::Result<bool> {
        let stmt = self
            .conn
            .prepare("SELECT COUNT(*) FROM media_episode WHERE series_id = ?1")
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let n: i64 = match rows.next().await? {
            Some(r) => r.get(0)?,
            None => 0,
        };
        if n > 0 {
            return Ok(false);
        }
        self.conn
            .execute("DELETE FROM media_series_tag WHERE series_id = ?1", params![series_id])
            .await?;
        self.conn
            .execute("DELETE FROM media_series WHERE id = ?1", params![series_id])
            .await?;
        Ok(true)
    }

    // ---- 剧集（series / episodes） ----

    /// 剧集列表（含分集数、季数、标签）。
    pub async fn list_series(&self) -> libsql::Result<Vec<SeriesView>> {
        self.list_series_filtered(None).await
    }

    /// 列出剧集；`tag_id` 为 `Some` 时只返回带该标签的剧集。
    ///
    /// 过滤走**标量子查询**而非 `JOIN media_series_tag`：一部剧可有多个标签，
    /// JOIN 会按标签扇出重复行，把一部剧显示成多部。
    pub async fn list_series_filtered(&self, tag_id: Option<i64>) -> libsql::Result<Vec<SeriesView>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT s.id, s.title, s.description, s.kind, s.poster, s.year,
                        s.created_at, s.updated_at,
                        -- BUG-411：集数在 Rust 侧按「集号区间展开 + 去重」计算
                        -- （`episode_number_counts`），此处仅占位以保持列序不变。
                        -- 口径（用户 2026-10-23 裁定，修订 BUG-255）：只算分集
                        -- （`media_episode`）；集级挂图由 `photo_count` 表达、不计入集数；
                        -- 多源（`media_episode_source`）是同一内容副本，不计。
                        0,
                        (SELECT COUNT(DISTINCT e.season) FROM media_episode e WHERE e.series_id = s.id),
                        -- 封面条目（BUG-537）：**显式设置优先**（`media_series.cover_item_id`），
                        -- 未设置才走派生（优先任一图片集 —— photo 文件即封面、免抽帧；回退首集）。
                        -- 此前只派生不读列 ⇒ 「显式设置」这条规则从未生效，用户报「主图无法切换」。
                        COALESCE(
                          s.cover_item_id,
                          (SELECT e.item_id FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id AND i.kind = 'photo'
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1),
                          (SELECT e.item_id FROM media_episode e WHERE e.series_id = s.id
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1)),
                        -- 封面图 URL：显式条目自己的 poster 优先，其次才是「首个有 poster 的分集」。
                        COALESCE(
                          (SELECT i.poster FROM media_item i WHERE i.id = s.cover_item_id),
                          (SELECT i.poster FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id AND i.poster IS NOT NULL
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1)),
                        -- cover_kind 必须与上面选中的**同一条**（显式 → photo → 首集）。
                        COALESCE(
                          (SELECT i.kind FROM media_item i WHERE i.id = s.cover_item_id),
                          (SELECT i.kind FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id AND i.kind = 'photo'
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1),
                          (SELECT i.kind FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1)),
                        -- BUG-250：内容构成（主页剧集卡要能看出有没有视频/图片）。
                        -- BUG-255：照片数 = 分集主条目里的照片 **+** 集级挂图里的照片，
                        -- 否则混编组的照片既不在 `media_episode` 也不被计入。
                        (SELECT COUNT(*) FROM media_episode e JOIN media_item i ON i.id = e.item_id
                          WHERE e.series_id = s.id AND i.kind = 'video'),
                        (SELECT COUNT(DISTINCT item_id) FROM (
                            SELECT e.item_id FROM media_episode e
                              JOIN media_item i ON i.id = e.item_id
                             WHERE e.series_id = s.id AND i.kind = 'photo'
                            UNION
                            SELECT m.item_id FROM media_episode_image m
                              JOIN media_episode e ON e.id = m.episode_id
                              JOIN media_item i ON i.id = m.item_id
                             WHERE e.series_id = s.id AND i.kind = 'photo'
                        )),
                        -- BUG-250：封面条目是否有字节。与上面的 cover_item_id 同优先级
                        -- （BUG-537：显式 → photo → 首集），避免「封面判了 A、可用性判了 B」。
                        COALESCE(
                          (SELECT (i.file_path IS NOT NULL) FROM media_item i WHERE i.id = s.cover_item_id),
                          (SELECT (i.file_path IS NOT NULL) FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id AND i.kind = 'photo'
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1),
                          (SELECT (i.file_path IS NOT NULL) FROM media_episode e JOIN media_item i ON i.id = e.item_id
                            WHERE e.series_id = s.id
                            ORDER BY e.season, e.episode_no, e.id LIMIT 1),
                          0),
                        -- BUG-304 / D18：该剧集**是否至少有一个分集条目已落盘**。
                        -- 与上一列（cover_has_bytes）的**主体**不同：后者只看封面那一条，
                        -- 「封面是张没缓存的图、正片全在」会被标成「未缓存」，与真实可播性
                        -- 不等价（用户报的「视频里居然存在未缓存」）。成品列表按本列过滤。
                        EXISTS(
                          SELECT 1 FROM media_episode e JOIN media_item i ON i.id = e.item_id
                           WHERE e.series_id = s.id AND i.file_path IS NOT NULL),
                        -- BUG-307 临时修复：剧集墙 post-filter 用的 source_key 标识。
                        -- `item:<N>` 是 D18 自动「单视频=S1E1」便利序列，不是群集。
                        -- SQL 不在这里 WHERE 过滤：会顺带影响 `get_series()`（按 id 查单条），
                        -- 让 D18 自动序列的详情页打不开。改为 HTTP 层 post-filter。
                        s.source_key,
                        -- BUG-613：用户收藏标记（五角星 / 「收藏」筛选）。
                        s.favorite,
                        -- BUG-1300：显式选中的封面帧号。追加在末尾，保持上面所有
                        -- 既有列序不变（旧判据按序号取列，插中间会造成静默错位）。
                        s.cover_frame_index
                   FROM media_series s
                  WHERE (?1 IS NULL
                         OR s.id IN (SELECT series_id FROM media_series_tag WHERE tag_id = ?1))
                  ORDER BY s.updated_at DESC, s.id DESC",
            )
            .await?;
        let mut rows = stmt.query(params![tag_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            let explicit: Option<String> = r.get(4)?;
            let cover_item_id: Option<i64> = r.get(10)?;
            let cover_poster: Option<String> = r.get(11)?;
            out.push(SeriesView {
                id: r.get(0)?,
                title: r.get(1)?,
                description: r.get(2)?,
                kind: r.get(3)?,
                poster: explicit.or(cover_poster),
                cover_item_id,
                cover_kind: r.get(12)?,
                cover_frame_index: r.get(19)?,
                year: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                episode_count: r.get(8)?,
                season_count: r.get(9)?,
                video_count: r.get(13)?,
                photo_count: r.get(14)?,
                cover_has_bytes: r.get::<i64>(15)? != 0,
                has_bytes: r.get::<i64>(16)? != 0,
                source_key: r.get(17)?,
                filing_key: r.get(17)?,
                favorite: r.get::<i64>(18)? != 0,
                tags: Vec::new(),
            });
        }
        // BUG-411：集数 = 分集按集号区间展开后的去重集号数（不含挂图 / 多源）。
        if !out.is_empty() {
            let counts = self.episode_number_counts().await?;
            for v in out.iter_mut() {
                v.episode_count = counts.get(&v.id).copied().unwrap_or(0);
            }
        }
        self.attach_series_tags(&mut out).await?;
        Ok(out)
    }

    /// BUG-411：每个剧集的「去重集号数」——把 `media_episode` 的
    /// `episode_no..=COALESCE(episode_no_end, episode_no)` 区间展开，按
    /// `(season, 集号)` 去重后取大小。
    ///
    /// 只数**分集**：集级挂图（`media_episode_image`）由 `photo_count` 表达、
    /// 不计入集数；多源（`media_episode_source`）是同一内容的另一副本，不计。
    /// 这是对 BUG-255「挂图计入集数」口径的**修订**（用户 2026-10-23 裁定）：
    /// 集数只回答「有多少集」，图由 `photo_count` 回答，卡片本就并列展示两者。
    async fn episode_number_counts(
        &self,
    ) -> libsql::Result<std::collections::HashMap<i64, i64>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT series_id, season, episode_no, COALESCE(episode_no_end, episode_no)
                   FROM media_episode",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut sets: std::collections::HashMap<i64, std::collections::HashSet<(i64, i64)>> =
            std::collections::HashMap::new();
        while let Some(r) = rows.next().await? {
            let sid: i64 = r.get(0)?;
            let season: i64 = r.get(1)?;
            let start: i64 = r.get(2)?;
            let end: i64 = r.get(3)?;
            // 防御脏数据里的异常大区间：单行最多展开 10_000 集。
            let end = end.max(start).min(start.saturating_add(10_000));
            let set = sets.entry(sid).or_default();
            for n in start..=end {
                set.insert((season, n));
            }
        }
        Ok(sets.into_iter().map(|(k, v)| (k, v.len() as i64)).collect())
    }

    async fn attach_series_tags(&self, list: &mut [SeriesView]) -> libsql::Result<()> {
        if list.is_empty() {
            return Ok(());
        }
        let stmt = self
            .conn
            .prepare(
                "SELECT st.series_id, t.id, t.name, t.color
                   FROM media_series_tag st JOIN media_tag t ON t.id = st.tag_id
                  ORDER BY t.name",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut map: std::collections::HashMap<i64, Vec<TagRef>> =
            std::collections::HashMap::new();
        while let Some(r) = rows.next().await? {
            let sid: i64 = r.get(0)?;
            map.entry(sid).or_default().push(TagRef {
                id: r.get(1)?,
                name: r.get(2)?,
                color: r.get(3)?,
            });
        }
        for s in list.iter_mut() {
            if let Some(tags) = map.remove(&s.id) {
                s.tags = tags;
            }
        }
        Ok(())
    }

    /// 剧集详情（含分集，按季/集号排序）。
    pub async fn get_series(&self, id: i64) -> libsql::Result<Option<SeriesDetail>> {
        let all = self.list_series().await?;
        let Some(series) = all.into_iter().find(|s| s.id == id) else {
            return Ok(None);
        };
        let stmt = self
            .conn
            .prepare(
                // 末列取 `i.file_path` 本身（BUG-080 加的列不改，仍不新增列）。
                // BUG-132：原先这里取 `i.file_path IS NOT NULL` 直接当 `has_bytes` ——
                // 那是数据库里的**承诺**不是字节本身（文件被外部删 / 下载写成 0 字节
                // 时它照样说「有」），且与条目视图的判据不是同一个。现在改为读出路径后
                // 走 `probe_cached_bytes()`，与条目视图**同一套真值**。
                "SELECT e.id, e.item_id, e.season, e.episode_no,
                        i.title, i.poster, i.duration, i.kind, i.description,
                        e.origin_series_title, e.origin_episode_no, i.source, i.ref,
                        e.episode_no_end, i.file_path,
                        -- BUG-113：主版本质量三件套（派生码率由 Rust 侧算）
                        i.width, i.height, i.size,
                        -- BUG-060 ③：批次键（图册分组 / 归属判定的唯一依据）
                        i.album_group,
                        -- BUG-528：主版本内容指纹（来源行显示 hash 而非标题）
                        i.content_hash,
                        -- 2026-11-06 新需求：入库冲突对比维度之一（是否带水印）。
                        -- 列已随 media_item 迁移补齐（pragma 探查 + ALTER，BUG-032 铁律）。
                        i.has_watermark,
                        -- BUG-709：这一集用户选定的主图（NULL = 自动推导）
                        e.poster_item_id,
                        -- ②c：内容类型（主版本投影，分集不复制该列）。
                        -- 放在末列，避免挪动上面 0..21 的既有索引（列接线只在 ITEM_SELECT 一处）。
                        i.content_type,
                        -- BUG-960 A：人定主图指向条目的 kind（派生），供前端决定 /raw 还是抽帧。
                        (SELECT pi.kind FROM media_item pi WHERE pi.id = e.poster_item_id),
                        -- BUG-1051：切分子号（末列，不挪动 0..23 既有索引）。
                        e.episode_part,
                        -- BUG-1056：主条目底层格式摘要，派生 directPlayable（末列，不挪动 0..24）。
                        i.format_json,
                        -- BUG-1085：水印判定三态（末列，不挪动既有 0..25 索引）。
                        i.watermark_verdict,
                        -- BUG-1215 L2：用户选定的帧序号（末列，不挪动既有 0..26 索引）。
                        -- NULL = 沿用中间帧；非空 = 该视频条目的第 N 帧作本集主图。
                        e.poster_frame_index
                   FROM media_episode e
                   LEFT JOIN media_item i ON i.id = e.item_id
                  WHERE e.series_id = ?1
                  ORDER BY e.season ASC, e.episode_no ASC, e.episode_part ASC, e.id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![id]).await?;
        // P2：分集探测与条目视图同规 —— 以解析后的绝对路径 stat
        //（相对路径 = 库根相对，直接 stat 必然落空）。
        let lib_root = self.library_root().await;
        let mut episodes = Vec::new();
        while let Some(r) = rows.next().await? {
            // BUG-132：同 `attach_bytes_presence` —— 分集与条目共用 `probe_cached_bytes`。
            let file_path: Option<String> = r.get(14)?;
            let presence = match file_path.as_deref() {
                Some(p) => {
                    let abs = crate::cache::resolve_item_path(&lib_root, p);
                    // BUG-818：分集与条目同走带记忆的稳定版 —— `Unknown`（stat 失败
                    // 但并非不存在）不再被压成 has_bytes=false 造成「缓存自己丢失」。
                    crate::cache::probe_cached_bytes_stable(&abs.to_string_lossy()).await
                }
                None => BytesPresence::Missing,
            };
            // ★ BUG-783：这一集「能不能直放」的真源 = 转码代理是否已落盘。
            // 源字节存在只说明「下载完了」，不说明浏览器放得动：
            // 实测源 MP4 的 moov 在文件尾部（未 faststart）⇒ 浏览器必须整段下完才出帧，
            // 用户看到的就是「已缓存却一直转圈」。真能秒开的是带 +faststart 的代理。
            let kind: Option<String> = r.get(7)?;
            let content_hash: Option<String> = r.get(19)?;
            // BUG-1259：存量行 size 为 null 但文件在盘时，展示值回退读实际字节。
            let size = effective_item_size(&lib_root, file_path.as_deref(), r.get(17)?).await;
            let stream_ready = if kind.as_deref() == Some("video") {
                let variant = crate::routes::proxy_variant(
                    &crate::routes::proxy_content_key(content_hash.as_deref(), r.get(1)?),
                    None,
                );
                // BUG-818：判定失败（非 NotFound 的 stat 错误）≠「代理没了」——
                // 走 presence oracle（TTL 内 last-known），不再每请求二元 stat
                // 把瞬态错误广播成「待优化」。
                crate::cache::probe_stream_ready(&self.proxy_dir().await.join(variant)).await
            } else {
                // 图片/音频不经过代理链路：没有「优化」这一步，不能误标成待优化。
                true
            };
            episodes.push(EpisodeView {
                id: r.get(0)?,
                item_id: r.get(1)?,
                season: r.get(2)?,
                episode_no: r.get(3)?,
                episode_part: r.get(24)?,
                title: r.get(4)?,
                poster: r.get(5)?,
                duration: r.get(6)?,
                kind,
                description: r.get(8)?,
                origin_series_title: r.get(9)?,
                origin_episode_no: r.get(10)?,
                source: r.get(11)?,
                ref_key: r.get(12)?,
                episode_no_end: r.get(13)?,
                // 跳过区间按来源在下方批量读入（BUG-753）——避免逐集 N+1。
                skip_segments_by_source: Vec::new(),
                // BUG-132：`Present` 才算有字节。BUG-818：`Unknown` 现在只在
                // 「从未确证过」时出现（TTL 内判定失败沿用 last-known，见
                // `probe_cached_bytes_stable`）——瞬态 stat 错误不再把已缓存
                // 条目压成「没有字节」。
                has_bytes: presence == BytesPresence::Present,
                // BUG-783：字节在 ≠ 放得动；列表的「已缓存」以本字段为准。
                stream_ready,
                sources: Vec::new(),
                images: Vec::new(),
                // 占位：备用来源补齐后在下方统一推导（需先知道该集有哪些 TG 备用源）。
                has_recacheable_source: false,
                width: r.get(15)?,
                height: r.get(16)?,
                size,
                bitrate_kbps: bitrate_kbps(size, r.get(6)?),
                // BUG-1208：占位，get_series 出口随后按 item_id 批量附归属。
                packed_ohc_ids: Vec::new(),
                content_hash: content_hash.clone(),
                album_group: r.get(18)?,
                has_watermark: match r.get::<i64>(20) {
                    Ok(v) => v != 0,
                    Err(_) => false,
                },
                watermark_verdict: r.get::<i64>(26).unwrap_or(WATERMARK_VERDICT_UNKNOWN),
                poster_item_id: r.get(21)?,
                poster_item_kind: r.get(23)?,
                // BUG-1215 L2：末列 27；老库该列刚补、旧行恒 NULL ⇒ `unwrap_or(None)` 兜底。
                poster_frame_index: r.get::<Option<i64>>(27).unwrap_or(None),
                content_type: r.get::<String>(22).unwrap_or_else(|_| "main".to_string()),
                // BUG-845：与条目视图共用唯一派生点；分集还多一个 stream_ready 事实
                //（有源字节但代理未落盘 ⇒ 归「缓存中」，不是「已缓存」）。
                cache_status: derive_cache_status(
                    presence == BytesPresence::Present,
                    stream_ready,
                )
                .to_string(),
                delivery_state: derive_delivery_status(
                    presence == BytesPresence::Present,
                    stream_ready,
                )
                .0
                .to_string(),
                transcode_state: derive_delivery_status(
                    presence == BytesPresence::Present,
                    stream_ready,
                )
                .1
                .to_string(),
                needs_transcode: derive_delivery_status(
                    presence == BytesPresence::Present,
                    stream_ready,
                )
                .2,
                // BUG-1056：与 /format 端点、条目视图同判据派生 —— 状态灯据此点亮
                // 「不可播放」档（有字节但浏览器解不了）。None 不判死。
                direct_playable: derive_direct_playable(
                    r.get::<Option<String>>(25)?.as_deref(),
                ),
                // BUG-549：库内相对路径原样下发（出口 `/`）——「文件在哪」的唯一答案。
                file_path: file_path.as_deref().map(orig_core::paths::to_wire_str),
            });
        }
        // BUG-1208：OHC 归属按 item_id 批量附（一次查全部分集主条目，避免 N+1）。
        // 判据取 media_ohc_membership 落库事实；老库缺表时静默跳过（零视觉回归）。
        {
            let item_ids: Vec<i64> = episodes.iter().map(|e| e.item_id).collect();
            if !item_ids.is_empty() {
                let cap = self.conn.query(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_ohc_membership'",
                    (),
                ).await;
                let exists = match cap {
                    Ok(mut t) => t.next().await?.is_some(),
                    Err(_) => false,
                };
                if exists {
                        let placeholders = item_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                        let sql = format!(
                            "SELECT item_id, ohc_id FROM media_ohc_membership
                              WHERE item_id IN ({placeholders})
                              ORDER BY item_id, created_at, ohc_id"
                        );
                        let stmt = self.conn.prepare(&sql).await?;
                        let vals: Vec<libsql::Value> = item_ids.iter().map(|v| libsql::Value::Integer(*v)).collect();
                        let mut rows = stmt.query(libsql::params_from_iter(vals)).await?;
                        let mut by_item: std::collections::HashMap<i64, Vec<String>> =
                            std::collections::HashMap::new();
                        while let Some(r) = rows.next().await? {
                            if let Ok((item, ohc)) = r.get::<i64>(0).and_then(|i| r.get::<String>(1).map(|o| (i, o))) {
                                by_item.entry(item).or_default().push(ohc);
                            }
                        }
                        drop(rows);
                        for e in episodes.iter_mut() {
                            if let Some(v) = by_item.remove(&e.item_id) {
                                e.packed_ohc_ids = v;
                            }
                        }
                }
                // 老库缺表：静默跳过，保持零归属（零视觉回归）。
            }
        }
        // 跳过区间按**来源**批量读入（BUG-753）：一次查全部分集，避免逐集 N+1。
        // 只收**有区间**的来源 ⇒ 不下发空数组，前端「查不到 = 该来源全集可播」。
        let ids: Vec<i64> = episodes.iter().map(|e| e.id).collect();
        if !ids.is_empty() {
            let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT episode_id, item_id, start_sec, end_sec
                   FROM media_episode_skip_segment
                  WHERE episode_id IN ({placeholders})
                  ORDER BY episode_id ASC, item_id ASC, start_sec ASC"
            );
            let stmt = self.conn.prepare(&sql).await?;
            let vals: Vec<libsql::Value> = ids.iter().map(|v| libsql::Value::Integer(*v)).collect();
            let mut rows = stmt.query(libsql::params_from_iter(vals)).await?;
            let mut by_ep: std::collections::HashMap<i64, Vec<SourceSkipSegments>> =
                std::collections::HashMap::new();
            while let Some(r) = rows.next().await? {
                let ep: i64 = r.get(0)?;
                let item: i64 = r.get(1)?;
                let seg = SkipSegment {
                    start: r.get(2)?,
                    end: r.get(3)?,
                };
                let list = by_ep.entry(ep).or_default();
                match list.last_mut() {
                    Some(last) if last.item_id == item => last.skip_segments.push(seg),
                    _ => list.push(SourceSkipSegments {
                        item_id: item,
                        skip_segments: vec![seg],
                    }),
                }
            }
            drop(rows);
            for e in episodes.iter_mut() {
                if let Some(v) = by_ep.remove(&e.id) {
                    e.skip_segments_by_source = v;
                }
            }
        }
        // 备用来源（BUG-039）：一次查询补齐全部分集的来源列表（避免逐集 N+1）。
        // BUG-261：补 SELECT 列（source/ref/size/duration/file_path）——壳侧要能
        // 按**来源 ref**（`chatId + messageIds`）对备用源直接下发缓存任务，并展示
        // 大小/时长/是否已有字节；判据与主条目同源（probe_cached_bytes），零 schema 变更。
        // （`ids` 在上面的跳过区间批量读里已算好，同为「本剧全部分集 id」。）
        if !ids.is_empty() {
            let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT s.episode_id, s.item_id, i.title, i.kind,
                        i.source, i.ref, i.size, i.duration, i.file_path,
                        -- BUG-113：备用源也带质量（宽/高/派生码率）
                        i.width, i.height,
                        -- BUG-528：备用源的内容指纹（来源行靠 hash 辨识，不靠标题）
                        i.content_hash,
                        -- 2026-11-06 新需求：入库冲突对比维度之一（是否带水印）。
                        -- 列已随 media_item 迁移补齐（pragma 探查 + ALTER，BUG-032 铁律）。
                        i.has_watermark,
                        -- BUG-549：来源所属会话标题。`i.ref` 形如 `<chat>:<msg>`；
                        -- 本地路径 CAST 成 0 后匹配不到任何会话 ⇒ NULL（如实为空）。
                        (SELECT c.title FROM dialog_cache c
                          WHERE c.id = CAST(substr(i.ref, 1, instr(i.ref, ':') - 1) AS INTEGER)),
                        -- BUG-1085：水印判定三态（末列，不挪动既有 0..13 索引）。
                        i.watermark_verdict
                   FROM media_episode_source s
                   JOIN media_episode e ON e.id = s.episode_id
                   LEFT JOIN media_item i ON i.id = s.item_id
                  -- BUG-113：备用源 = 「别的来源」。自挂行（`s.item_id = e.item_id`）
                  -- 在语义上不是备用源，读的时候就排除 —— 存量数据即使没被迁移清掉，
                  -- 也不会变成界面上那个点了没反应的「切为主版本」。
                  WHERE s.episode_id IN ({placeholders})
                    AND s.item_id <> e.item_id
                  -- BUG-113：SQL 只保证稳定顺序（同质量时按先来后到）；
                  -- 真正的质量排序在 Rust 侧按 (像素, 码率, 字节) 做 ——
                  -- 码率是派生量，SQL 里算不出来。
                  ORDER BY s.created_at ASC, s.id ASC"
            );
            let stmt = self.conn.prepare(&sql).await?;
            let mut rows = stmt.query(ids.clone()).await?;
            let mut by_ep: std::collections::HashMap<i64, Vec<SourceRef>> =
                std::collections::HashMap::new();
            while let Some(r) = rows.next().await? {
                let ep_id: i64 = r.get(0)?;
                // 与分集主条目同一套字节真值：绝对路径恒等解析后 stat，
                // `Present` 才算有（BUG-132 同款，不新写第二套判据）。
                let file_path: Option<String> = r.get(8)?;
                let src_has_bytes = match file_path.as_deref() {
                    Some(p) => {
                        let abs = crate::cache::resolve_item_path(&lib_root, p);
                        probe_cached_bytes(&abs.to_string_lossy()).await
                            == BytesPresence::Present
                    }
                    None => false,
                };
                // BUG-1259：备用源同样按「库快照 → 落盘字节」回退，避免只显示分辨率/时长。
                let size: Option<i64> =
                    effective_item_size(&lib_root, file_path.as_deref(), r.get(6)?).await;
                let duration: Option<i64> = r.get(7)?;
                let ref_key: Option<String> = r.get(5)?;
                let (chat_id, message_id) = parse_tg_ref(ref_key.as_deref());
                by_ep.entry(ep_id).or_default().push(SourceRef {
                    item_id: r.get(1)?,
                    title: r.get(2)?,
                    kind: r.get(3)?,
                    source: r.get(4)?,
                    ref_key,
                    file_path: file_path.as_deref().map(orig_core::paths::to_wire_str),
                    chat_title: r.get(13)?,
                    chat_id,
                    message_id,
                    size,
                    duration,
                    has_bytes: src_has_bytes,
                    width: r.get(9)?,
                    height: r.get(10)?,
                    bitrate_kbps: bitrate_kbps(size, duration),
                    content_hash: r.get(11)?,
                    has_watermark: match r.get::<i64>(12) {
                        Ok(v) => v != 0,
                        Err(_) => false,
                    },
                    watermark_verdict: r.get::<i64>(14).unwrap_or(WATERMARK_VERDICT_UNKNOWN),
                    // 占位：补齐后再按全组质量标记。
                    is_best: false,
                });
            }
            for e in episodes.iter_mut() {
                if let Some(mut list) = by_ep.remove(&e.id) {
                    /*
                     * BUG-113 缺口 3：备用源原先按 `created_at ASC` 排 —— **先来的是主**
                     * 反过来暗示「第一个最好」，而它与质量无关。现在按
                     * (像素数, 码率, 字节) 降序；同质量的相对次序由 SQL 的
                     * `created_at ASC, id ASC` 保持稳定（`sort_by` 是稳定排序）。
                     */
                    list.sort_by(|a, b| {
                        let qa = source_quality(a.width, a.height, a.size, a.duration);
                        let qb = source_quality(b.width, b.height, b.size, b.duration);
                        qb.cmp(&qa).then(a.item_id.cmp(&b.item_id))
                    });
                    /*
                     * BUG-113 缺口 1/2：「更好的版本」是**全组**比较的结果，主版本必须在
                     * 参与比较的集合里 —— 主版本最高时没有任何源该被打上「更高画质」。
                     */
                    let primary_q = source_quality(e.width, e.height, e.size, e.duration);
                    let best_q = list
                        .iter()
                        .map(|x| source_quality(x.width, x.height, x.size, x.duration))
                        .chain(std::iter::once(primary_q))
                        .max()
                        .unwrap_or(primary_q);
                    for x in list.iter_mut() {
                        x.is_best = source_quality(x.width, x.height, x.size, x.duration) == best_q
                            && primary_q != best_q;
                    }
                    e.sources = list;
                }
            }
            // BUG-261：每集的「可重取/可切源」标志 —— 主条目是带 ref 的 TG 条目，
            // 或任一备用源是带 ref 的 TG 条目，即视为该集仍有可缓存来源。
            // 判据只看 source/ref（不看 has_bytes）：无字节的 TG 来源恰是
            // 「要缓存」的对象，有字节的则是「可切换」的对象。
            let main_cacheable = |e: &EpisodeView| {
                e.source.as_deref() == Some("tg") && e.ref_key.as_deref().is_some_and(|s| !s.is_empty())
            };
            for e in episodes.iter_mut() {
                e.has_recacheable_source = main_cacheable(e)
                    || e.sources
                        .iter()
                        .any(|s| s.source.as_deref() == Some("tg") && s.ref_key.as_deref().is_some_and(|r| !r.is_empty()));
            }
        }
        // 集级挂图（BUG-168）：与上方备用来源同一套批量补齐纪律 —— 一条 join 查全
        // 部剧集的挂图，按 sort_no 排序，避免逐集 N+1（集数可能上百）。
        if !ids.is_empty() {
            let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT m.episode_id, m.item_id, i.file_path, i.poster, i.size,
                        i.album_group
                   FROM media_episode_image m
                   LEFT JOIN media_item i ON i.id = m.item_id
                  WHERE m.episode_id IN ({placeholders})
                  ORDER BY m.sort_no ASC, m.item_id ASC"
            );
            let stmt = self.conn.prepare(&sql).await?;
            let mut rows = stmt.query(ids).await?;
            let mut by_ep: std::collections::HashMap<i64, Vec<EpisodeImageMeta>> =
                std::collections::HashMap::new();
            while let Some(r) = rows.next().await? {
                let ep_id: i64 = r.get(0)?;
                by_ep.entry(ep_id).or_default().push(EpisodeImageMeta {
                    item_id: r.get(1)?,
                    path: r.get(2)?,
                    poster: r.get(3)?,
                    bytes: r.get(4)?,
                    album_group: r.get(5)?,
                });
            }
            for e in episodes.iter_mut() {
                if let Some(list) = by_ep.remove(&e.id) {
                    e.images = list;
                }
            }
        }
        let album = album_groups(&episodes);
        let unassigned_images = self.list_series_unassigned_images(id).await?;
        Ok(Some(SeriesDetail {
            series,
            episodes,
            album,
            unassigned_images,
        }))
    }

    /// 派生**任务级**组清单（D22-A② / BUG-296）——该任务覆盖的全部消息的逐条状态 + 缺口。
    ///
    /// 数据源全部**已存在**：`cache_task.items`（序号全集）+ `media_item`（登记）
    /// + `media_episode`（槽位）+ `media_episode_image`（挂图）。**只读派生、不新建表、不写库**。
    pub async fn task_group_manifest(&self, task_id: i64) -> libsql::Result<Option<GroupManifest>> {
        let Some(t) = self.get_cache_task(task_id).await? else {
            return Ok(None);
        };
        let image_count = self.group_image_count(t.chat_id, &t.message_ids).await?;
        let image_msg_ids = self.group_image_msg_ids(t.chat_id, &t.message_ids).await?;
        let entries = self.manifest_entries(t.chat_id, &t.message_ids, Some(task_id)).await?;
        let gap_msg_ids = derive_gap_msg_ids(&entries, &image_msg_ids);
        Ok(Some(manifest_from(
            t.chat_id,
            vec![task_id],
            entries,
            image_count,
            gap_msg_ids,
        )))
    }

    /// 派生**剧集级**组清单（BUG-296 的「缺集灰条」数据源）。
    ///
    /// 剧集 → 序号全集：先把剧集已认领的 TG 条目（分集主源 ∪ 备用源 ∪ 集级挂图）折成
    /// `(chat, msg)`，再用它们反查**覆盖了其中任一消息**的缓存任务，取这些任务 `items`
    /// 的**并集** —— 这正是「分批缓存（EP1-5 今天、EP6-10 下周）合成一部剧」后仍能还原
    /// 出全集 10 条的机制（配合 D22-A① 的组键统一）。
    ///
    /// 剧集不含任何 TG 条目（如纯 `local` 导入）时返回空清单（`total == 0`）——
    /// 没有「TG 侧全集」这个概念，不臆造缺口。
    pub async fn series_group_manifest(&self, series_id: i64) -> libsql::Result<GroupManifest> {
        // 剧集的**组键**（D22-A①）：`media_series.source_key` 与 `cache_task.item_key`
        // 是同一把键（`episodic_group_key` 的产物）。凭它找回**同一部剧的全部批次**——
        // 这是「某批整批未编入（无任何槽位）也能还原出它的序号全集」的唯一途径。
        let key: Option<String> = self
            .row_opt(
                "SELECT source_key FROM media_series WHERE id = ?1",
                params![series_id],
            )
            .await?
            .and_then(|r| r.get::<Option<String>>(0).ok())
            .flatten();
        let refs = self.series_tg_refs(series_id).await?;
        let mut coords: Vec<(i64, i64)> = refs
            .iter()
            .filter_map(|r| crate::routes::parse_tg_ref(r))
            .collect();
        coords.sort_unstable();
        coords.dedup();
        // chat 优先取已认领条目；一条都没有时（纯未编入批次）从组键里解出。
        let chat_id = coords
            .first()
            .map(|(c, _)| *c)
            .or_else(|| key.as_deref().and_then(chat_from_group_key))
            .unwrap_or(0);
        let seed_msgs: Vec<i64> = coords.iter().map(|(_, m)| *m).collect();
        let (task_ids, all_msgs) = self
            .tasks_for_series(key.as_deref(), chat_id, &seed_msgs)
            .await?;
        let image_count = self.series_image_count(series_id).await?;
        let image_msg_ids = self.series_image_msg_ids(series_id).await?;
        let entries = self.manifest_entries(chat_id, &all_msgs, None).await?;
        let gap_msg_ids = derive_gap_msg_ids(&entries, &image_msg_ids);
        Ok(manifest_from(
            chat_id,
            task_ids,
            entries,
            image_count,
            gap_msg_ids,
        ))
    }

    /// 全部任务的组清单**摘要**（无逐条明细、不 probe 字节）——供任务列表（5s 轮询）批量使用。
    ///
    /// 单独一条聚合 SQL 覆盖全部任务：逐任务调 [`Self::task_group_manifest`] 会变成
    /// N 次查询 + N×items 次 stat，在轮询路径上不可接受（对齐 BUG-085 的「别白跑」纪律）。
    /// 字节真值不在此给出 —— 摘要是「编入了几条」，不是「字节在不在」。
    pub async fn task_manifest_summaries(
        &self,
    ) -> libsql::Result<std::collections::HashMap<i64, ManifestSummary>> {
        // `media_episode UNIQUE(item_id)`（D22-A④）保证 e 侧至多一行，join 不会扇出。
        let sql = "SELECT t.id, COUNT(*), \
                          SUM(CASE WHEN i.id IS NULL THEN 1 ELSE 0 END), \
                          SUM(CASE WHEN i.id IS NOT NULL AND e.id IS NULL THEN 1 ELSE 0 END), \
                          SUM(CASE WHEN e.id IS NOT NULL THEN 1 ELSE 0 END) \
                     FROM cache_task t \
                     JOIN json_each(t.items) je \
                     LEFT JOIN media_item i \
                            ON i.source = 'tg' AND i.ref = (t.chat_id || ':' || je.value) \
                     LEFT JOIN media_episode e ON e.item_id = i.id \
                    GROUP BY t.id";
        let mut rows = self.conn.query(sql, ()).await?;
        let mut out = std::collections::HashMap::new();
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            out.insert(
                id,
                ManifestSummary {
                    total: r.get::<i64>(1)? as usize,
                    missing: r.get::<i64>(2)? as usize,
                    registered_unslotted: r.get::<i64>(3)? as usize,
                    slotted: r.get::<i64>(4)? as usize,
                },
            );
        }
        Ok(out)
    }

    /// 某组（chat + 消息全集）在剧集内的挂图数：该组消息所落剧集（们）的 `media_episode_image` 行数。
    async fn group_image_count(&self, chat_id: i64, msgs: &[i64]) -> libsql::Result<usize> {
        if msgs.is_empty() {
            return Ok(0);
        }
        let refs: Vec<String> = msgs.iter().map(|m| format!("{chat_id}:{m}")).collect();
        let placeholders = refs.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT COUNT(*) FROM media_episode_image m \
               JOIN media_episode e ON e.id = m.episode_id \
              WHERE e.series_id IN ( \
                    SELECT e2.series_id FROM media_episode e2 \
                      JOIN media_item i ON i.id = e2.item_id \
                     WHERE i.source = 'tg' AND i.ref IN ({placeholders}))"
        );
        let p: Vec<libsql::Value> = refs.into_iter().map(Into::into).collect();
        let row = self.row_opt(&sql, p).await?;
        Ok(row.map(|r| r.get::<i64>(0).unwrap_or(0)).unwrap_or(0) as usize)
    }

    /// 某组（chat + 消息全集）里**已被挂到某剧集当挂图**的消息号（BUG-1276）。
    ///
    /// 与 [`Self::series_image_msg_ids`] 同源（都走 `media_episode_image` 关联），
    /// 区别在于按本组的消息号收窄而非按 series_id：任务级清单没有 series_id，
    /// 只能凭 `chat:msg` ref 反查挂图所属剧集。供 `task_group_manifest` 算 `gapMsgIds`，
    /// 保证任务级与剧集级明细口径一致。
    async fn group_image_msg_ids(&self, chat_id: i64, msgs: &[i64]) -> libsql::Result<Vec<i64>> {
        if msgs.is_empty() {
            return Ok(Vec::new());
        }
        let refs: Vec<String> = msgs.iter().map(|m| format!("{chat_id}:{m}")).collect();
        let placeholders = refs.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT i.ref FROM media_episode_image m \
               JOIN media_item i ON i.id = m.item_id \
              WHERE i.source = 'tg' AND i.ref IN ({placeholders})"
        );
        let p: Vec<libsql::Value> = refs.into_iter().map(Into::into).collect();
        let mut rows = self.conn.query(&sql, p).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            let ref_key: String = r.get(0)?;
            if let Some((_chat, msg)) = crate::routes::parse_tg_ref(&ref_key) {
                out.push(msg);
            }
        }
        out.sort_unstable();
        out.dedup();
        Ok(out)
    }

    /// 剧集已认领的 TG 条目 ref 集合（分集主源 ∪ 备用源 ∪ 集级挂图）。
    async fn series_tg_refs(&self, series_id: i64) -> libsql::Result<Vec<String>> {
        let sql = "SELECT i.ref FROM media_episode e \
                     JOIN media_item i ON i.id = e.item_id \
                    WHERE e.series_id = ?1 AND i.source = 'tg' AND i.ref IS NOT NULL \
                   UNION \
                   SELECT i.ref FROM media_episode_source s \
                     JOIN media_item i ON i.id = s.item_id \
                     JOIN media_episode e ON e.id = s.episode_id \
                    WHERE e.series_id = ?1 AND i.source = 'tg' AND i.ref IS NOT NULL \
                   UNION \
                   SELECT i.ref FROM media_episode_image m \
                     JOIN media_item i ON i.id = m.item_id \
                     JOIN media_episode e ON e.id = m.episode_id \
                    WHERE e.series_id = ?1 AND i.source = 'tg' AND i.ref IS NOT NULL";
        let mut rows = self.conn.query(sql, params![series_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get::<String>(0)?);
        }
        Ok(out)
    }

    /// 剧集内挂图总数（`media_episode_image`，经分集归属）。
    async fn series_image_count(&self, series_id: i64) -> libsql::Result<usize> {
        let row = self
            .row_opt(
                "SELECT COUNT(*) FROM media_episode_image m \
                   JOIN media_episode e ON e.id = m.episode_id \
                  WHERE e.series_id = ?1",
                params![series_id],
            )
            .await?;
        Ok(row.map(|r| r.get::<i64>(0).unwrap_or(0)).unwrap_or(0) as usize)
    }

    /// 剧集内挂图对应的 TG **消息号**集合（`media_episode_image` → `media_item`）。
    ///
    /// 供「缺集补缓存」**排除挂图**：图片按 BUG-049 不落盘、作为集级挂图存在，天然没有
    /// 槽位 —— 在组清单里它们落 `registered_unslotted`，但**不是缺口**。不排除就会把
    /// 「1 视频 + 9 图」重新当 9 集去缓存（正是 BUG-296 §复报补充要防的错报）。
    pub async fn series_image_msg_ids(&self, series_id: i64) -> libsql::Result<Vec<i64>> {
        let sql = "SELECT i.ref FROM media_episode_image m \
                     JOIN media_item i ON i.id = m.item_id \
                     JOIN media_episode e ON e.id = m.episode_id \
                    WHERE e.series_id = ?1 AND i.source = 'tg' AND i.ref IS NOT NULL";
        let mut rows = self.conn.query(sql, params![series_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            let ref_key: String = r.get(0)?;
            if let Some((_chat, msg)) = crate::routes::parse_tg_ref(&ref_key) {
                out.push(msg);
            }
        }
        out.sort_unstable();
        out.dedup();
        Ok(out)
    }

    /// 与某剧相关的全部缓存任务 id（升序去重）+ 这些任务 `items` 的**并集**（升序去重）。
    ///
    /// 两条来源合并（D22-A① 组键统一的落点）：
    /// 1. **同组键任务**（`cache_task.item_key = series.source_key`）—— 即便某一批
    ///    **整批未编入**（该批没有任何 `media_episode` 槽位）也能凭键找回它的序号全集；
    /// 2. **覆盖了该剧已认领消息的任务** —— 兜住旧数据里 `item_key` 尚未统一的批次
    ///    （它们的键还停在 `g:{chat}:{group}`，仅靠键匹配会漏）。
    ///
    /// 两者取并集，缺一不可：只用 ② 会在「第二批全失败」时漏掉整批（BUG-296 要修的场景）；
    /// 只用 ① 会在旧数据上漏掉历史任务。
    async fn tasks_for_series(
        &self,
        key: Option<&str>,
        chat_id: i64,
        seed_msgs: &[i64],
    ) -> libsql::Result<(Vec<i64>, Vec<i64>)> {
        let mut task_ids: Vec<i64> = Vec::new();
        let mut set: std::collections::BTreeSet<i64> = std::collections::BTreeSet::new();

        // ① 同组键任务。
        if let Some(k) = key {
            let mut rows = self
                .conn
                .query(
                    "SELECT id, items FROM cache_task WHERE item_key = ?1 ORDER BY id ASC",
                    params![k],
                )
                .await?;
            while let Some(r) = rows.next().await? {
                task_ids.push(r.get::<i64>(0)?);
                let items: String = r.get(1)?;
                if let Ok(v) = serde_json::from_str::<Vec<i64>>(&items) {
                    set.extend(v);
                }
            }
        }

        // ② 覆盖已认领消息的任务。
        if !seed_msgs.is_empty() {
            let placeholders = seed_msgs.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT id, items FROM cache_task \
                  WHERE chat_id = ?1 \
                    AND EXISTS (SELECT 1 FROM json_each(cache_task.items) \
                                 WHERE json_each.value IN ({placeholders})) \
                  ORDER BY id ASC"
            );
            let mut p: Vec<libsql::Value> = Vec::with_capacity(seed_msgs.len() + 1);
            p.push(chat_id.into());
            for m in seed_msgs {
                p.push((*m).into());
            }
            let mut rows = self.conn.query(&sql, p).await?;
            while let Some(r) = rows.next().await? {
                task_ids.push(r.get::<i64>(0)?);
                let items: String = r.get(1)?;
                if let Ok(v) = serde_json::from_str::<Vec<i64>>(&items) {
                    set.extend(v);
                }
            }
        }

        task_ids.sort_unstable();
        task_ids.dedup();
        Ok((task_ids, set.into_iter().collect()))
    }

    /// 逐条派生状态（`slotted` / `registered_unslotted` / `missing`），`has_bytes` 走真实探测。
    ///
    /// BUG-315：额外透传条目级**信息**（`media_message` 的 caption/file_name/size/msg_date/
    /// media_type/duration）与**传输态**（`cache_task_item_wall` 的 started_at/accum_ms）。
    /// 审计三态（state/has_bytes/episode_*）语义不变、不新建表、不改状态机。
    /// `task_id` 为 `None` 时（剧集级汇总清单）不查逐条墙钟（在途态在汇总场景无意义）。
    async fn manifest_entries(
        &self,
        chat_id: i64,
        msgs: &[i64],
        task_id: Option<i64>,
    ) -> libsql::Result<Vec<ManifestEntry>> {
        let lib_root = self.library_root().await;
        let mut out = Vec::with_capacity(msgs.len());
        for &m in msgs {
            let ref_key = format!("{chat_id}:{m}");
            // BUG-315：条目级信息来自 media_message（与 (channel_id, message_id) 直接对应）。
            let msg = self
                .row_opt(
                    "SELECT caption, file_name, size, msg_date, media_type, duration \
                     FROM media_message WHERE channel_id = ?1 AND message_id = ?2",
                    params![chat_id, m],
                )
                .await?;
            let (caption, file_name, size, msg_date, media_type, duration) = match &msg {
                Some(r) => (
                    r.get::<Option<String>>(0).ok().flatten(),
                    r.get::<Option<String>>(1).ok().flatten(),
                    r.get::<Option<i64>>(2).ok().flatten(),
                    r.get::<Option<i64>>(3).ok().flatten(),
                    r.get::<Option<String>>(4).ok().flatten(),
                    r.get::<Option<i64>>(5).ok().flatten(),
                ),
                None => (None, None, None, None, None, None),
            };
            // BUG-315：逐条传输态来自 cache_task_item_wall（仅任务级清单有代表 task_id）。
            let wall = match task_id {
                Some(tid) => self
                    .row_opt(
                        "SELECT started_at, accum_ms FROM cache_task_item_wall \
                         WHERE task_id = ?1 AND message_id = ?2",
                        params![tid, m],
                    )
                    .await?,
                None => None,
            };
            let (started_at, accum_ms) = match &wall {
                Some(r) => (
                    r.get::<Option<i64>>(0).ok().flatten(),
                    r.get::<Option<i64>>(1).ok().flatten(),
                ),
                None => (None, None),
            };

            let row = self
                .row_opt(
                    "SELECT id, file_path FROM media_item WHERE source = 'tg' AND ref = ?1",
                    params![ref_key],
                )
                .await?;
            let Some(r) = row else {
                out.push(ManifestEntry {
                    message_id: m,
                    state: "missing",
                    // BUG-294：没有条目行 ⇒ 只可能是「尝试过（有墙钟起点）」或「从未尝试」。
                    cache_state: if started_at.is_some() { "in_flight" } else { "never_attempted" },
                    has_bytes: false,
                    episode_id: None,
                    season: None,
                    episode_no: None,
                    caption,
                    file_name,
                    size,
                    msg_date,
                    media_type,
                    duration,
                    started_at,
                    accum_ms,
                });
                continue;
            };
            let item_id: i64 = r.get(0)?;
            let file_path: Option<String> = r.get(1)?;
            // BUG-132：字节真值 = 解析后 stat，不是 `file_path IS NOT NULL` 那句「承诺」。
            let has_bytes = match file_path.as_deref() {
                Some(p) => {
                    let abs = crate::cache::resolve_item_path(&lib_root, p);
                    probe_cached_bytes(&abs.to_string_lossy()).await == BytesPresence::Present
                }
                None => false,
            };
            let ep = self
                .row_opt(
                    "SELECT id, season, episode_no FROM media_episode WHERE item_id = ?1 LIMIT 1",
                    params![item_id],
                )
                .await?;
            match ep {
                Some(e) => out.push(ManifestEntry {
                    message_id: m,
                    state: "slotted",
                    cache_state: entry_cache_state(has_bytes, media_type.as_deref(), started_at),
                    has_bytes,
                    episode_id: Some(e.get(0)?),
                    season: Some(e.get(1)?),
                    episode_no: Some(e.get(2)?),
                    caption,
                    file_name,
                    size,
                    msg_date,
                    media_type,
                    duration,
                    started_at,
                    accum_ms,
                }),
                None => out.push(ManifestEntry {
                    message_id: m,
                    state: "registered_unslotted",
                    cache_state: entry_cache_state(has_bytes, media_type.as_deref(), started_at),
                    has_bytes,
                    episode_id: None,
                    season: None,
                    episode_no: None,
                    caption,
                    file_name,
                    size,
                    msg_date,
                    media_type,
                    duration,
                    started_at,
                    accum_ms,
                }),
            }
        }
        Ok(out)
    }

    /// 导出完备性校验（byte-ownership P5，只读）。
    ///
    /// 逐剧集列出四类导出阻断项：缺字节（`file_path` 缺失或解析后文件不存在，走
    /// [`crate::cache::resolve_item_path`] + stat，与条目/分集视图同一套字节真值）、
    /// 缺简介、缺图（无集级挂图且条目无 poster）、零字节文件。`series_ids` 为
    /// None = 全库。一集可同时命中多类 —— issues 全列出，用户一次看清要补什么。
    ///
    /// 判定刻意**不复用** [`Self::get_series`]：那是详情页的重量级组装（备用来源、
    /// 逐集探测），全库校验只需要一条 join + 逐集一次 stat；单独走批量 SQL，
    /// N 部剧集 O(1) 查询而非 O(N)。
    pub async fn export_readiness(
        &self,
        series_ids: Option<&[i64]>,
    ) -> libsql::Result<Vec<SeriesExportReport>> {
        let mut sql = String::from(
            "SELECT s.id, s.title, e.id, e.season, e.episode_no,
                    i.description, i.poster, i.file_path,
                    EXISTS(SELECT 1 FROM media_episode_image m WHERE m.episode_id = e.id)
               FROM media_series s
               JOIN media_episode e ON e.series_id = s.id
               LEFT JOIN media_item i ON i.id = e.item_id",
        );
        let params_vec: Vec<i64> = series_ids.unwrap_or(&[]).to_vec();
        if !params_vec.is_empty() {
            let placeholders = params_vec.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            sql.push_str(&format!(" WHERE s.id IN ({placeholders})"));
        }
        sql.push_str(" ORDER BY s.id ASC, e.season ASC, e.episode_no ASC, e.id ASC");
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt
            .query(if params_vec.is_empty() {
                Vec::<i64>::new()
            } else {
                params_vec
            })
            .await?;
        let lib_root = self.library_root().await;
        let mut reports: Vec<SeriesExportReport> = Vec::new();
        let mut cur: Option<SeriesExportReport> = None;
        while let Some(r) = rows.next().await? {
            // s / e 是内连接（必非 NULL）；i 是 LEFT JOIN，可空列一律 Option。
            let series_id: i64 = r.get(0)?;
            let title: String = r.get(1)?;
            let ep_id: i64 = r.get(2)?;
            let season: i64 = r.get(3)?;
            let ep_no: i64 = r.get(4)?;
            let description: Option<String> = r.get(5)?;
            let poster: Option<String> = r.get(6)?;
            let file_path: Option<String> = r.get(7)?;
            let has_images: bool = r.get::<Option<i64>>(8)?.unwrap_or(0) != 0;

            if cur.as_ref().map(|c| c.series_id) != Some(series_id) {
                if let Some(prev) = cur.take() {
                    reports.push(prev);
                }
                cur = Some(SeriesExportReport {
                    series_id,
                    title,
                    issues: Vec::new(),
                });
            }
            let report = cur.as_mut().unwrap();
            let ep_label = format!("S{season}E{ep_no}");
            let mut push = |kind: &'static str, detail: String| {
                report.issues.push(ExportIssue {
                    episode_id: ep_id,
                    episode_no: ep_label.clone(),
                    kind,
                    detail,
                });
            };

            // 字节：file_path 缺失 / 解析后文件不存在 / 不可访问；零字节单独成类
            //（「下载半截断了」与「根本没下」是两种不同的补救：重试缓存 vs 重新缓存）。
            match file_path.as_deref() {
                None => push("bytes", "未缓存（无文件记录）".into()),
                Some(p) => {
                    let abs = crate::cache::resolve_item_path(&lib_root, p);
                    match tokio::fs::metadata(&abs).await {
                        Ok(m) if m.is_file() && m.len() > 0 => {}
                        Ok(_) => push("empty", format!("零字节文件（{}）", abs.display())),
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                            push("bytes", format!("文件不存在（{}）", abs.display()))
                        }
                        Err(e) => push("bytes", format!("无法访问（{e}）")),
                    }
                }
            }
            // 简介：条目 description 缺失或全空白（与 EpisodeView 同源字段）。
            if description.as_deref().map(str::trim).unwrap_or("").is_empty() {
                push("description", "缺简介".into());
            }
            // 图：无集级挂图且条目无 poster（TG 图片经浏览器代理另有「即时可见」语义，
            // 但导出是对外交付，代理不可随行 —— 两处都没有就是真缺图）。
            if !has_images && poster.as_deref().map(str::trim).unwrap_or("").is_empty() {
                push("image", "缺封面/挂图".into());
            }
        }
        if let Some(last) = cur.take() {
            reports.push(last);
        }
        Ok(reports)
    }
}

// ─────────────────────── EE 导出类型与辅助函数（模块级，byte-ownership P6） ───────────────────────

    /// 导出到单集视频的元数据。
    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ExportedEpisode {
        pub episode_id: i64,
        pub episode_no: String,
        pub title: Option<String>,
        pub description: Option<String>,
        /// 视频文件在剧集目录内的相对路径（如 "S1E1-title.mp4"）。
        pub video: String,
        /// 图片文件在剧集目录内的相对路径列表（如 "images/S1E1-0-cover.jpg"）。
        pub images: Vec<String>,
    }

    /// 导出到单部剧集的元数据。
    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ExportedSeries {
        pub series_id: i64,
        pub title: String,
        pub description: Option<String>,
        pub kind: String,
        pub episodes: Vec<ExportedEpisode>,
    }

    /// 导出包结果。
    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct ExportBundleResult {
        pub target_dir: String,
        pub export_dir: String,
        pub manifest_path: String,
        pub series_count: usize,
        pub files_copied: usize,
    }

    /// 导出包错误。
    #[derive(Debug)]
    pub enum BundleError {
        Db(libsql::Error),
        NotReady(Vec<SeriesExportReport>),
        Io(std::io::Error),
        Json(serde_json::Error),
        BadTarget(String),
    }

    impl std::fmt::Display for BundleError {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            match self {
                BundleError::Db(e) => write!(f, "db error: {e}"),
                BundleError::NotReady(reports) => {
                    let total: usize = reports.iter().map(|r| r.issues.len()).sum();
                    write!(f, "{} series not ready, {} issue(s)", reports.len(), total)
                }
                BundleError::Io(e) => write!(f, "io error: {e}"),
                BundleError::Json(e) => write!(f, "json error: {e}"),
                BundleError::BadTarget(s) => write!(f, "bad target: {s}"),
            }
        }
    }

    impl std::error::Error for BundleError {}

    impl From<libsql::Error> for BundleError {
        fn from(e: libsql::Error) -> Self { BundleError::Db(e) }
    }
    impl From<std::io::Error> for BundleError {
        fn from(e: std::io::Error) -> Self { BundleError::Io(e) }
    }
    impl From<serde_json::Error> for BundleError {
        fn from(e: serde_json::Error) -> Self { BundleError::Json(e) }
    }

    /// 把标题/文件名转成导出用 slug（小写、非 alnum 变 '-'、去连续/首尾 '-'）。
    fn export_slug(s: &str) -> String {
        let mut out = String::with_capacity(s.len());
        let mut prev_hyphen = true; // 用于去掉首字符前的连字符
        for c in s.to_lowercase().chars() {
            if c.is_ascii_alphanumeric() || c == '_' || c == '.' {
                out.push(c);
                prev_hyphen = false;
            } else if !prev_hyphen {
                out.push('-');
                prev_hyphen = true;
            }
        }
        while out.ends_with('-') {
            out.pop();
        }
        if out.is_empty() { "untitled".into() } else { out }
    }

    /// 当前 UTC 时间的 RFC3339 字符串（无需外部 time/chrono crate）。
    fn rfc3339_now() -> String {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let days = secs / 86400;
        let sec_of_day = secs % 86400;
        let hour = (sec_of_day / 3600) as i64;
        let minute = ((sec_of_day % 3600) / 60) as i64;
        let second = (sec_of_day % 60) as i64;
        let (y, m, d) = ymd_from_days(days as i64);
        format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
    }

    fn ymd_from_days(days: i64) -> (i64, i64, i64) {
        // Howard Hinnant 算法：days 为 1970-01-01 以来的天数
        let z = days + 719468;
        let era = if z >= 0 { z } else { z - 146096 } / 146097;
        let doe = z - era * 146097;
        let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let (m, y_adj) = if mp < 10 { (mp + 3, 0) } else { (mp - 9, 1) };
        (y + y_adj, m, d)
    }

// ─────────────────────── EE 导出方法（byte-ownership P6） ───────────────────────
impl Store {
    /// EE 导出本体（byte-ownership P6）。
    ///
    /// - 先复用 `export_readiness` 强制闸口：任何 issue 存在即失败，并返回 issue 清单；
    /// - 在 `target_dir` 下直接生成导出包（要求目录为空或不存在，避免覆盖用户数据）；
    /// - 每个剧集一个子目录，内含 `content.json`、视频文件、`images/` 子目录；
    /// - 根目录写 `manifest.json`（schema `orighub-export/1`）。
    /// - 导出是**复制**不是移动，库内字节保持不动。
    pub async fn export_bundle(
        &self,
        series_ids: Option<&[i64]>,
        target_dir: &std::path::Path,
    ) -> Result<ExportBundleResult, BundleError> {
        // 1. 完备性闸口
        let readiness = self.export_readiness(series_ids).await?;
        let bad: Vec<SeriesExportReport> = readiness
            .iter()
            .filter(|r| !r.issues.is_empty())
            .cloned()
            .collect();
        if !bad.is_empty() {
            return Err(BundleError::NotReady(bad));
        }

        // 2. 目标目录安全：必须为空或不存在
        if target_dir.exists() {
            let mut entries = tokio::fs::read_dir(target_dir).await?;
            if entries.next_entry().await?.is_some() {
                return Err(BundleError::BadTarget(format!(
                    "target directory is not empty: {}",
                    target_dir.display()
                )));
            }
        } else {
            tokio::fs::create_dir_all(target_dir).await?;
        }
        let export_dir = target_dir.to_path_buf();

        // 3. 批量查询：剧集 + 分集 + 条目 + 集级挂图
        let mut sql = String::from(
            "SELECT s.id, s.title, s.description, s.kind,
                    e.id, e.season, e.episode_no, e.item_id,
                    i.title, i.description, i.file_path, i.poster, i.kind,
                    ii.file_path
               FROM media_series s
               JOIN media_episode e ON e.series_id = s.id
               LEFT JOIN media_item i ON i.id = e.item_id
               LEFT JOIN media_episode_image ei ON ei.episode_id = e.id
               LEFT JOIN media_item ii ON ii.id = ei.item_id",
        );
        let params_vec: Vec<i64> = series_ids.unwrap_or(&[]).to_vec();
        if !params_vec.is_empty() {
            let placeholders = params_vec.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            sql.push_str(&format!(" WHERE s.id IN ({placeholders})"));
        }
        sql.push_str(" ORDER BY s.id ASC, e.season ASC, e.episode_no ASC, e.id ASC, ei.sort_no ASC");
        let stmt = self.conn.prepare(&sql).await?;
        let mut rows = stmt
            .query(if params_vec.is_empty() {
                Vec::<i64>::new()
            } else {
                params_vec
            })
            .await?;

        let lib_root = self.library_root().await;

        // 4. 按剧集/分集聚合，边聚边复制字节
        let mut exported_series: Vec<ExportedSeries> = Vec::new();
        let mut cur_series: Option<ExportedSeries> = None;
        let mut cur_ep: Option<(i64, ExportedEpisode)> = None; // (episode_id, episode)
        let mut files_copied: usize = 0;

        while let Some(r) = rows.next().await? {
            let series_id: i64 = r.get(0)?;
            let series_title: String = r.get(1)?;
            let series_description: Option<String> = r.get(2)?;
            let series_kind: String = r.get(3)?;
            let ep_id: i64 = r.get(4)?;
            let season: i64 = r.get(5)?;
            let ep_no: i64 = r.get(6)?;
            let item_id: i64 = r.get(7)?;
            let item_title: Option<String> = r.get(8)?;
            let item_description: Option<String> = r.get(9)?;
            let file_path: Option<String> = r.get(10)?;
            let poster: Option<String> = r.get(11)?;
            let item_kind: Option<String> = r.get(12)?;
            let image_path: Option<String> = r.get(13)?;

            // 切剧集
            if cur_series.as_ref().map(|s| s.series_id) != Some(series_id) {
                if let Some((_, ep)) = cur_ep.take() {
                    cur_series.as_mut().unwrap().episodes.push(ep);
                }
                if let Some(s) = cur_series.take() {
                    exported_series.push(s);
                }
                cur_series = Some(ExportedSeries {
                    series_id,
                    title: series_title.clone(),
                    description: series_description,
                    kind: series_kind,
                    episodes: Vec::new(),
                });
            }
            let series = cur_series.as_mut().unwrap();
            let series_dir = export_dir.join(format!("series-{series_id}"));
            let images_dir = series_dir.join("images");

            // 切分集
            if cur_ep.as_ref().map(|(id, _)| *id) != Some(ep_id) {
                if let Some((_, ep)) = cur_ep.take() {
                    series.episodes.push(ep);
                }

                // 复制视频文件
                let ep_label = format!("S{season}E{ep_no}");
                let title_slug = export_slug(item_title.as_deref().unwrap_or("untitled"));
                let video_rel = match file_path.as_deref() {
                    Some(src) => {
                        let src_abs = crate::cache::resolve_item_path(&lib_root, src);
                        let ext = std::path::Path::new(src)
                            .extension()
                            .and_then(|e| e.to_str())
                            .unwrap_or("mp4");
                        let file_name = format!("{ep_label}-{title_slug}.{ext}");
                        let dst = series_dir.join(&file_name);
                        tokio::fs::create_dir_all(&series_dir).await?;
                        tokio::fs::copy(&src_abs, &dst).await?;
                        files_copied += 1;
                        file_name
                    }
                    None => {
                        // readiness 已保证有字节，这里不应走到
                        return Err(BundleError::BadTarget(format!(
                            "episode {ep_id} has no file_path despite readiness passed"
                        )));
                    }
                };

                //  poster（如果是文件路径而非 data URI）作为第一张图
                let mut episode_images: Vec<String> = Vec::new();
                if let Some(p) = poster.as_deref() {
                    if !p.starts_with("data:") && !p.trim().is_empty() {
                        let src_abs = crate::cache::resolve_item_path(&lib_root, p);
                        let ext = std::path::Path::new(p)
                            .extension()
                            .and_then(|e| e.to_str())
                            .unwrap_or("jpg");
                        let file_name = format!("{ep_label}-poster.{ext}");
                        let dst = images_dir.join(&file_name);
                        tokio::fs::create_dir_all(&images_dir).await?;
                        tokio::fs::copy(&src_abs, &dst).await?;
                        files_copied += 1;
                        episode_images.push(format!("images/{file_name}"));
                    }
                }

                cur_ep = Some((ep_id, ExportedEpisode {
                    episode_id: ep_id,
                    episode_no: ep_label,
                    title: item_title,
                    description: item_description,
                    video: video_rel,
                    images: episode_images,
                }));
            }

            // 同分集内追加挂图
            if let Some(p) = image_path.as_deref() {
                let ep = &mut cur_ep.as_mut().unwrap().1;
                let src_abs = crate::cache::resolve_item_path(&lib_root, p);
                let ext = std::path::Path::new(p)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("jpg");
                let n = ep.images.len();
                let file_name = format!("{}-{}-image.{}", ep.episode_no, n, ext);
                let dst = images_dir.join(&file_name);
                tokio::fs::create_dir_all(&images_dir).await?;
                tokio::fs::copy(&src_abs, &dst).await?;
                files_copied += 1;
                ep.images.push(format!("images/{file_name}"));
            }

            let _ = item_id; // 占位，避免未使用警告
            let _ = item_kind;
        }
        if let Some((_, ep)) = cur_ep.take() {
            cur_series.as_mut().unwrap().episodes.push(ep);
        }
        if let Some(s) = cur_series.take() {
            exported_series.push(s);
        }

        // 5. 写 content.json（每部剧集）和 manifest.json（根）
        for s in &exported_series {
            let content_path = export_dir.join(format!("series-{}", s.series_id)).join("content.json");
            tokio::fs::write(&content_path, serde_json::to_string_pretty(s)?).await?;
        }

        #[derive(Serialize)]
        struct ManifestSeries {
            id: i64,
            title: String,
            #[serde(skip_serializing_if = "Option::is_none")]
            description: Option<String>,
            kind: String,
            directory: String,
            content_path: String,
        }
        #[derive(Serialize)]
        struct Manifest {
            schema: String,
            exported_at: String,
            series_count: usize,
            series: Vec<ManifestSeries>,
        }
        let manifest = Manifest {
            schema: "orighub-export/1".into(),
            exported_at: rfc3339_now(),
            series_count: exported_series.len(),
            series: exported_series
                .iter()
                .map(|s| ManifestSeries {
                    id: s.series_id,
                    title: s.title.clone(),
                    description: s.description.clone(),
                    kind: s.kind.clone(),
                    directory: format!("series-{}", s.series_id),
                    content_path: format!("series-{}/content.json", s.series_id),
                })
                .collect(),
        };
        let manifest_path = export_dir.join("manifest.json");
        tokio::fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?).await?;

        Ok(ExportBundleResult {
            // 导出回执是纯展示值（用户拿去复制路径），出口形态统一 `/`。
            target_dir: orig_core::paths::to_wire(&target_dir),
            export_dir: orig_core::paths::to_wire(&export_dir),
            manifest_path: orig_core::paths::to_wire(&manifest_path),
            series_count: exported_series.len(),
            files_copied,
        })
    }

    /// 新建剧集，返回 id。`source_key` 为幂等来源键（非 TG 自动成剧时为 None，
    /// 用户手动建的剧集不参与去重；它独立于 `description`，不污染用户可见的介绍字段）。
    ///
    /// BUG-189：用 `INSERT ... RETURNING id` 把「插入」与「取新 id」合并在**同一条语句**里。
    /// 旧写法「先 INSERT、再单独 `SELECT last_insert_rowid()`」存在连接级竞态 ——
    /// `last_insert_rowid()` 是**连接级且不区分表**的值，Store 用单一共享连接，并发交错时
    /// 会返回他人（甚至别的表）的 rowid（实测 16 路并发有 6 路拿到重复 id），进而让「按回包
    /// id 记录、随后 DELETE 或当合并源」的调用方**误删真实数据**（真实剧集 108 即因此被删）。
    /// RETURNING 由 SQLite 在**同一语句内**返回本行 id，从根本上消除该窗口。
    ///
    /// BUG-258：`kind` 必须是合法枚举（[`is_valid_series_kind`]）。非法值一律拒绝 ——
    /// 前端 `kindLabel()` 会把未知值原样透出，脏值一旦进列就成了「用户看得见、
    /// 却没有任何语义」的徽标（这正是缺陷本身的一半）。
    pub async fn create_series(
        &self,
        title: &str,
        description: Option<&str>,
        kind: &str,
        year: Option<i64>,
        source_key: Option<&str>,
    ) -> libsql::Result<i64> {
        if !is_valid_series_kind(kind) {
            return Err(libsql::Error::Misuse(format!(
                "invalid series kind {kind:?}: expected one of {SERIES_KINDS:?}"
            )));
        }
        let t = now_secs();
        let row = self
            .row_opt(
                "INSERT INTO media_series (title, description, kind, year, source_key, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                 RETURNING id",
                params![
                    title.to_string(),
                    description.map(str::to_string),
                    kind.to_string(),
                    year,
                    source_key.map(str::to_string),
                    t
                ],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// BUG-283：存量占位名重算 —— 把「频道名 · 日期」这类**占位标题**按组内 caption
    /// 重算成真剧名。
    ///
    /// 只动**占位形态**的标题（[`is_placeholder_series_title`]）：真实剧名（含用户手工
    /// 改过的）一律不匹配 ⇒ 天然满足「不得覆盖用户编辑」。算不出真名就原样保留
    /// （不臆造标题，BUG-154）。返回被改名的条数。
    ///
    /// 为什么需要它（BUG-283 根因）：标题在创建时若拿不到 caption 就落占位名，而追加
    /// 路径刻意不写 title（BUG-152）⇒ 占位名被永久钉死。这里补上「按 source_key 重算」
    /// 这条缺失的通道；缓存消息入库后也会再触发一次（`routes` 侧增量回填）。
    pub async fn repair_placeholder_series_titles(&self, limit: usize) -> libsql::Result<usize> {
        let stmt = self
            .conn
            .prepare(
                "SELECT id, title FROM media_series \
                 WHERE title LIKE '% · ____-__-__' ORDER BY id LIMIT ?1",
            )
            .await?;
        let mut rows = stmt.query(params![limit.max(1) as i64]).await?;
        let mut candidates: Vec<(i64, String)> = Vec::new();
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let title: String = r.get(1)?;
            if is_placeholder_series_title(&title) {
                candidates.push((id, title));
            }
        }
        let mut changed = 0usize;
        for (sid, old_title) in candidates {
            // 该剧集的任一 TG 条目 → (chat, msg) → 组内 caption。
            let Some(r) = self
                .row_opt(
                    "SELECT i.ref FROM media_episode e JOIN media_item i ON i.id = e.item_id \
                     WHERE e.series_id = ?1 AND i.source = 'tg' LIMIT 1",
                    params![sid],
                )
                .await?
            else {
                continue;
            };
            let ref_key: String = r.get(0)?;
            let Some((chat_id, msg_id)) = crate::routes::parse_tg_ref(&ref_key) else {
                continue;
            };
            let Ok((_group, Some(cap))) = self.tg_group_facts(chat_id, msg_id).await else {
                continue;
            };
            let (title_line, _desc) = split_caption(&cap);
            let name = title_line
                .as_deref()
                .map(crate::routes::normalized_series_name)
                .unwrap_or_default();
            if name.trim().is_empty() || is_placeholder_series_title(&name) {
                continue;
            }
            // 带旧标题做守卫：期间若被用户改名（不再是占位名）则不改。
            let n = self
                .conn
                .execute(
                    "UPDATE media_series SET title = ?2, updated_at = ?3 WHERE id = ?1 AND title = ?4",
                    params![sid, name, now_secs(), old_title],
                )
                .await?;
            changed += n as usize;
        }
        Ok(changed)
    }

    /// 这一条能不能当**本剧封面**（BUG-713）。
    ///
    /// 两条判据之一成立即可：
    /// ① 它是**本剧的分集条目**（BUG-537 的原始语义：从本剧素材里选）；
    /// ② 它是**存在的图片条目**（`kind = 'photo'`）。
    ///
    /// 为什么必须放宽：BUG-709 把候选扩到「其他剧集（不分类）」与「管理路径」之后，
    /// 用户能选到的图**天然不在本剧分集里**，而这里仍按「必须是本剧分集」拒收 ⇒
    /// 每一次从这两层选图都 500（用户 2026-11-02 实测：`cover item 2057 is not an
    /// episode of series 967`）。图片当封面本来就是封面的语义，没有理由拒绝。
    ///
    /// BUG-960 方案 A（用户 2026-11-16 拍板）：放行**他人剧/散落在库里的 video 条目**
    /// 作封面 —— 「选视频 = 取它的帧作封面」，`cover_kind` 派生列会自动变 `video`，
    /// 前端封面渲染链（`resolveSeriesCover` / `seriesFrameTarget`）据此抽帧而非塞视频本体。
    /// 仍然拒绝：**不存在的 id** 与**其它非图非视频类型**（audio / file）。
    pub async fn cover_item_allowed(&self, series_id: i64, item_id: i64) -> libsql::Result<bool> {
        let stmt = self
            .conn
            .prepare("SELECT 1 FROM media_episode WHERE series_id = ?1 AND item_id = ?2 LIMIT 1")
            .await?;
        let mut rows = stmt.query(params![series_id, item_id]).await?;
        if rows.next().await?.is_some() {
            return Ok(true);
        }
        match self.get_media_item(item_id).await? {
            Some(it) => Ok(it.kind == "photo" || it.kind == "video"),
            None => Ok(false),
        }
    }

    /// 换主图「其他图片」层的候选（BUG-730）。
    ///
    /// 用户 2026-11-03 第 2 条：「**其他图片显示的应该是其他图片,不是其他集!**」——
    /// 旧实现拿 `list_media_items` 的 `seriesId` 做「不是本剧」的过滤，而那个字段
    /// **只从 `media_episode`（分集主条目）派生**；图片挂在 `media_episode_image` 上，
    /// 于是**任何一张图的 `seriesId` 都是 NULL**，`NULL !== 本剧 id` 恒真 ⇒ 那一层
    /// 实际是「全库所有图片」（活库 319 张），标签还只能退回条目标题（读起来像集名）。
    ///
    /// 本查询的归属口径：一张图属于哪部剧 = `media_episode_image → media_episode →
    /// media_series`（按季/集号取第一条）；没有归属的（散图）`ownerSeriesId` 为 `null`。
    ///
    /// 三条硬约束：
    /// 1. **只出图**（`kind = 'photo'`）—— 「集」永远不是候选（BUG-709 C5）；
    /// 2. **排除本剧自己用过的图**（任一分集的挂图 / 本剧分集主条目）—— 它们在
    ///    「本剧」层按集已经能选到，出现在「其他」层就是同一个东西两个入口；
    /// 3. **排除没有字节的**（磁盘上不存在 / 从没落盘）—— 选了当封面只会得到一片空白，
    ///    而且 `/thumb`、`/raw` 都必然 404，界面上就是「一张永远点不动的卡」。
    ///    活库实测（2026-11-03）：319 张图里 **169 张没有 `file_path`**，正是用户
    ///    报「点击无效」的物理来源。
    ///
    /// 因为要逐条探磁盘，`limit` 是**查询上限**，过滤后可能少于它（如实返回）。
    pub async fn cover_pick_candidates(
        &self,
        series_id: i64,
        limit: i64,
        offset: i64,
    ) -> libsql::Result<Vec<CoverPickCandidate>> {
        let limit = limit.clamp(1, 500);
        let offset = offset.max(0);
        let stmt = self
            .conn
            .prepare(
                // BUG-1236（用户 2026-12-03「其他图片层来源不明」）：归属有**两条**来源 ——
                // ① 图片挂图：media_episode_image → media_episode → media_series；
                // ② 视频本体：media_episode.item_id 直接指向 media_item。
                // 旧实现只查 ①，于是 75 个 video 候选 owner 全 null，前端只能显示
                // 「视频（取帧作封面）」而说不出是哪部剧 —— 层里出现无名条目正是用户报的混乱。
                // 用 COALESCE(挂图归属, 视频归属) 两条都覆盖。
                "SELECT i.id, COALESCE(i.title, ''), i.file_path, i.kind,
                        COALESCE(
                          (SELECT s.id FROM media_episode_image im
                             JOIN media_episode e ON e.id = im.episode_id
                             JOIN media_series s ON s.id = e.series_id
                            WHERE im.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1),
                          (SELECT s.id FROM media_episode e
                             JOIN media_series s ON s.id = e.series_id
                            WHERE e.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1)
                        ) AS owner_sid,
                        COALESCE(
                          (SELECT s.title FROM media_episode_image im
                             JOIN media_episode e ON e.id = im.episode_id
                             JOIN media_series s ON s.id = e.series_id
                            WHERE im.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1),
                          (SELECT s.title FROM media_episode e
                             JOIN media_series s ON s.id = e.series_id
                            WHERE e.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1)
                        ) AS owner_title,
                        COALESCE(
                          (SELECT e.episode_no FROM media_episode_image im
                             JOIN media_episode e ON e.id = im.episode_id
                            WHERE im.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1),
                          (SELECT e.episode_no FROM media_episode e
                            WHERE e.item_id = i.id
                            ORDER BY e.season ASC, e.episode_no ASC, e.id ASC LIMIT 1)
                        ) AS owner_no
                   FROM media_item i
                  WHERE i.kind IN ('photo', 'video')   -- BUG-960 A: video 可取帧作封面
                    AND NOT EXISTS (SELECT 1 FROM media_episode_image im2
                                      JOIN media_episode e2 ON e2.id = im2.episode_id
                                     WHERE im2.item_id = i.id AND e2.series_id = ?1)
                    AND NOT EXISTS (SELECT 1 FROM media_episode e3
                                     WHERE e3.item_id = i.id AND e3.series_id = ?1)
                  ORDER BY i.added_at DESC, i.id DESC
                  LIMIT ?2 OFFSET ?3",
            )
            .await?;
        let mut rows = stmt.query(params![series_id, limit, offset]).await?;
        let mut raw: Vec<(
            i64,
            String,
            Option<String>,
            String,
            Option<i64>,
            Option<String>,
            Option<i64>,
        )> = Vec::new();
        while let Some(r) = rows.next().await? {
            raw.push((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ));
        }
        drop(rows);

        let lib_root = self.library_root().await;
        let mut out = Vec::new();
        for (item_id, title, file_path, kind, owner_sid, owner_title, owner_no) in raw {
            // 约束③：没有字节的条目不能当封面（选了是一片空白，卡片也永远点不动）。
            let Some(p) = file_path.as_deref().map(str::trim).filter(|p| !p.is_empty()) else {
                continue;
            };
            let abs = crate::cache::resolve_item_path(&lib_root, p);
            if probe_cached_bytes(&abs.to_string_lossy()).await != BytesPresence::Present {
                continue;
            }
            out.push(CoverPickCandidate {
                item_id,
                title,
                kind,
                owner_series_id: owner_sid,
                owner_series_title: owner_title,
                owner_episode_no: owner_no,
            });
        }
        Ok(out)
    }

    /// 更新剧集元数据。
    ///
    /// 每个可空字段都是**三态**（缺省 / 显式 null / 新值），`None` 一律表示
    /// 「不改」——「空」与「不改」在契约上必须可区分，否则设过一次就永远清不掉。
    ///
    /// BUG-258：
    /// - `year` 由 `Option<i64>` 升为 `Option<Option<i64>>`。此前它是本结构里
    ///   **唯一**漏掉 `nullable` 契约的可空字段（`description` / `poster` 都有），
    ///   于是 `None` 同时表示「不改」与「清空」，年份只能设不能清。
    /// - `kind` 必须是合法枚举（[`is_valid_series_kind`]），非法值报错而不是
    ///   原样写进列。
    pub async fn update_series(&self, id: i64, patch: &SeriesPatch) -> libsql::Result<bool> {
        let Some(cur) = self.get_series(id).await? else {
            return Ok(false);
        };
        let s = cur.series;
        // 名称空值 = 不可表达（同 `update_media_item`：NOT NULL + 主标识，空串会让
        // 剧集在墙上变成认不出的卡），空白一律按「不改」处理。
        let title = match patch.title.clone().filter(|t| !t.trim().is_empty()) {
            Some(v) => v,
            None => s.title,
        };
        // 介绍：Some(Some(x))=改成 x；Some(None)=显式清空；None=不改。
        let description = match &patch.description {
            Some(v) => v.clone(),
            None => s.description,
        };
        // 类型：缺省=不改；给出则必须是合法枚举（否则脏值进列，见 create_series）。
        let kind = match &patch.kind {
            Some(k) if !is_valid_series_kind(k) => {
                return Err(libsql::Error::Misuse(format!(
                    "invalid series kind {k:?}: expected one of {SERIES_KINDS:?}"
                )));
            }
            Some(k) => k.clone(),
            None => s.kind,
        };
        let poster = match patch.poster.clone() {
            Some(v) => v, // 显式 null → 清空，回退到自动推导的首集封面
            None => s.poster,
        };
        // 年份：Some(Some(y))=设成 y；Some(None)=显式清空为 NULL；None=不改。
        let year = match &patch.year {
            Some(v) => *v,
            None => s.year,
        };
        /*
         * 主图（BUG-537）：Some(Some(item))=设成该条目；Some(None)=清除；None=不改。
         *
         * 「不改」必须读**列里的原值**，不能拿 `cur.series.cover_item_id` ——
         * 那个字段是 COALESCE 出来的**派生值**（显式 → photo → 首集），
         * 把它写回列等于「第一次改名就顺手把自动封面冻结成显式」，之后换集封面不再跟随。
         */
        // 列里的原值（**不是**派生视图值）读一次，既供「不改」落地，也供帧号判断
        // 「这条帧号是否还属于当前封面条目」。
        let cur_cover_item_id: Option<i64> = {
            let stmt = self
                .conn
                .prepare("SELECT cover_item_id FROM media_series WHERE id = ?1")
                .await?;
            let mut rows = stmt.query(params![id]).await?;
            match rows.next().await? {
                Some(r) => r.get::<Option<i64>>(0)?,
                None => None,
            }
        };
        let cover_item_id: Option<i64> = match &patch.cover_item_id {
            Some(Some(item_id)) => {
                if !self.cover_item_allowed(id, *item_id).await? {
                    return Err(libsql::Error::Misuse(format!(
                        "cover item {item_id} is neither an episode of series {id} nor an existing photo item"
                    )));
                }
                Some(*item_id)
            }
            Some(None) => None,
            None => cur_cover_item_id,
        };
        /*
         * 封面帧号（BUG-1300）：与 cover_item_id 同帧成对落库。
         *
         * 缺省不改时读**列里的原值**（同样不能拿 s.cover_frame_index —— 视图字段
         * 将来若参与派生，写回等于冻结）。但「显式换了条目却没带帧号」必须清旧帧：
         * 帧号属于旧条目的雪碧图，挂到新条目上就是「换的图不是选中的图」。
         */
        let cover_frame_index: Option<i64> = match &patch.cover_frame_index {
            Some(v) => {
                if let Some(n) = v {
                    if *n < 0 {
                        return Err(libsql::Error::Misuse(format!(
                            "cover frame index must be >= 0, got {n}"
                        )));
                    }
                }
                *v
            }
            None => {
                let item_changed =
                    patch.cover_item_id.is_some() && cur_cover_item_id != cover_item_id;
                if item_changed {
                    None
                } else {
                    let stmt = self
                        .conn
                        .prepare("SELECT cover_frame_index FROM media_series WHERE id = ?1")
                        .await?;
                    let mut rows = stmt.query(params![id]).await?;
                    match rows.next().await? {
                        Some(r) => r.get::<Option<i64>>(0)?,
                        None => None,
                    }
                }
            }
        };
        // 收藏（BUG-613）：缺省=不改；布尔只有开/关，没有「清空」态。
        let favorite = match patch.favorite {
            Some(v) => v,
            None => s.favorite,
        };
        // 纯收藏操作不刷 updated_at：剧集墙按 updated_at 排序，点个星就把剧
        // 顶到最前是布局噪音（收藏只改标记，不动内容）。
        let content_patch = patch.title.is_some()
            || patch.description.is_some()
            || patch.kind.is_some()
            || patch.poster.is_some()
            || patch.year.is_some()
            || patch.cover_item_id.is_some()
            || patch.cover_frame_index.is_some();
        let t = if content_patch { now_secs() } else { s.updated_at };
        self.conn
            .execute(
                "UPDATE media_series SET title = ?1, description = ?2, kind = ?3,
                        poster = ?4, year = ?5, cover_item_id = ?6, favorite = ?7,
                        updated_at = ?8, cover_frame_index = ?9 WHERE id = ?10",
                params![title, description, kind, poster, year, cover_item_id, favorite as i64, t, cover_frame_index, id],
            )
            .await?;
        Ok(true)
    }

    /// 删除剧集（分集与标签关联一并清理；**内容条目本身保留**，仅解除归属）。
    /// 剧集是否存在（合并前的存在性校验，避免「合并不存在的源」被当成成功）。
    pub async fn series_exists(&self, id: i64) -> libsql::Result<bool> {
        let stmt = self
            .conn
            .prepare("SELECT 1 FROM media_series WHERE id = ?1")
            .await?;
        let mut rows = stmt.query(params![id]).await?;
        Ok(rows.next().await?.is_some())
    }

    /// 一部剧的「整理」：统一集标题、报告路径异常（BUG-704；归并规则见下）。
    ///
    /// 用户 2026-11-02：「**管理的基础需求就是文件归类、管理**」—— 整理不是可选项。
    ///
    /// ## BUG-729：**归并规则整条删除**（用户 2026-11-03 第 1 条）
    ///
    /// 原规则是：「某集的 `origin_episode_no` 与同季已有的集号相同 ⇒ 它本来就是那一集
    /// （BUG-702 修复前被合并续编出来的 8、9 就是这种），并回去、降为备用源」。
    ///
    /// 用户判定这是**事实错误**，不是数据错误：
    ///
    /// > 「从来没有任何数据源说明,8,9是错误的. 所以整个整理逻辑完全是不符合逻辑的错误实现.」
    ///
    /// 活库实测（`store.db`，2026-11-03）证实用户是对的：
    ///
    /// | 剧 | 集 | `origin_episode_no` | `content_hash` | 与同号集的关系 |
    /// | --- | --- | --- | --- | --- |
    /// | 967 | 8 | 1 | `19df6a77…` | E1 是 `15a151cc…` —— **不同内容** |
    /// | 967 | 9 | 2 | `16ec870b…` | E2 是 `3bd45c13…` —— **不同内容** |
    /// | 485 | 5 / 6 | 1 / 2 | 各不相同 | 同上 |
    ///
    /// `origin_episode_no` 是**来源坐标**（这条内容在原来的那部剧里是第几集），
    /// 不是「它应该排第几」。合并剧集（BUG-292）本来就会让二者不相等，把它读成
    /// 「错编」等于**把用户主动做的合并当成脏数据回滚掉** —— 归并之后那两集的内容
    /// 只剩一份（另一份降为备用源），是实打实的数据损失。
    ///
    /// 而且「错编」这个前提本身没有数据源：没有任何字段、任何事件说明 8、9 是错的。
    /// 全库 `GROUP BY series_id, season, episode_no HAVING COUNT(*)>1` **零行**
    /// （2026-11-03 实测）—— 连「同槽位重复」都不存在，归并从来没有正当触发条件。
    /// （同槽重复后来成了**合法形态**，见 BUG-720（复报）：一集多源。届时本函数仍然不碰它 ——
    /// 同号的两条各自有标题、各自占一行，整理只统一标题，不合并。）
    ///
    /// 现在只剩两条规则：
    /// 1. **标题**：`<剧名> EPnn`（合集 `<剧名> EPnn-mm`；全剧只有一集则用剧名）；
    /// 2. **路径**：只**报告**（`missing` / `absolute` / `ok`），一行不写 ——
    ///    改路径等于搬字节，必须单独一步（BUG-421 教训）。
    ///
    /// `merged` 字段保留在报告里（恒为空数组）—— 它是接口契约的一部分，
    /// 删字段会让老前端解析失败；但要清楚：**这个能力已经不存在了**。
    ///
    /// `apply = false` 只算计划；`true` 才在事务里真写。重复调用必须收敛（第二次空计划）。
    pub async fn normalize_series(
        &self,
        series_id: i64,
        apply: bool,
    ) -> libsql::Result<NormalizeReport> {
        let series_title: String = match self
            .row_opt("SELECT title FROM media_series WHERE id = ?1", params![series_id])
            .await?
        {
            Some(r) => r.get(0)?,
            None => return Err(libsql::Error::QueryReturnedNoRows),
        };
        // BUG-729：只取「整理真正要用的三样」—— 集号 / 集号终点 / 标题 / 落盘路径。
        // `ep_id` / `kind` / `origin_episode_no` 原本只服务于归并，规则删除后一并去掉
        // （留着就是「读一个不参与判断的字段」，下一个人会以为它在起什么作用）。
        struct Epi {
            id: i64,
            item_id: i64,
            season: i64,
            no: i64,
            end: Option<i64>,
            title: String,
            file_path: Option<String>,
        }
        let stmt = self
            .conn
            .prepare(
                "SELECT e.id, e.item_id, e.season, e.episode_no, e.episode_no_end,
                        COALESCE(i.title, ''), i.file_path
                   FROM media_episode e
                   LEFT JOIN media_item i ON i.id = e.item_id
                  WHERE e.series_id = ?1
                  ORDER BY e.season ASC, e.episode_no ASC, e.id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let mut epis: Vec<Epi> = Vec::new();
        while let Some(r) = rows.next().await? {
            epis.push(Epi {
                id: r.get(0)?,
                item_id: r.get(1)?,
                season: r.get(2)?,
                no: r.get(3)?,
                end: r.get(4)?,
                title: r.get(5)?,
                file_path: r.get(6)?,
            });
        }
        drop(rows);

        // ① BUG-747：集号重排计划。
        //
        // 用户报「媒体库顺序被弄乱」。槽位号是**位置**，位置错了只能靠内容自证：
        // 标题 / 文件名里解析出的集号（`EP03`、`第5集`、`#12`…）才是这条内容真正的序号。
        //
        // **判据必须严格**：仅当本季每集都能解析出集号、且各集号恰好构成 `1..N` 的一个排列时
        // 才重排。理由（实测教训）：合并进来的来源标题常带**别的剧**的集号
        // （如两条「…EP1-2 原档享」被编到 8、9 集），按标题排序会把它们拽回 1、2 集，
        // 把用户已排好的内容整体推移 —— 那不是修复，是制造新的错乱。
        // 解析不出 / 有重复 / 有合集占位 ⇒ **保持原样**（宁可不动，也不猜）。
        let mut new_no: HashMap<i64, i64> = HashMap::new();
        let mut renumber_plan: Vec<(i64, i64, i64)> = Vec::new(); // (episode_id, before, after)
        {
            let mut by_season: std::collections::BTreeMap<i64, Vec<usize>> =
                std::collections::BTreeMap::new();
            for (i, e) in epis.iter().enumerate() {
                by_season.entry(e.season).or_default().push(i);
            }
            for idxs in by_season.values() {
                // 合集（一文件多集）按宽度占位，重排会让区间互相重叠 ⇒ 本季不参与重排。
                if idxs
                    .iter()
                    .any(|&i| epi_width(epis[i].no, epis[i].end) != 1)
                {
                    continue;
                }
                let mut parsed: Vec<(usize, i64)> = Vec::new();
                let mut usable = true;
                for &i in idxs {
                    match parse_episode_range(&epis[i].title) {
                        Some((n, None)) if n >= 1 => parsed.push((i, n)),
                        _ => {
                            usable = false;
                            break;
                        }
                    }
                }
                if !usable || parsed.is_empty() {
                    continue;
                }
                let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();
                if parsed.iter().any(|(_, n)| !seen.insert(*n)) {
                    continue; // 集号重复 ⇒ 不是「同一部剧的正片序列」，无从判断
                }
                let n = idxs.len() as i64;
                if seen.iter().any(|v| *v < 1 || *v > n) || seen.len() as i64 != n {
                    continue; // 不是 1..N 的排列 ⇒ 不擅自改号（可能是特意的 5..9 起编）
                }
                parsed.sort_by_key(|(_, v)| *v);
                for (i, no) in parsed {
                    let e = &epis[i];
                    new_no.insert(e.id, no);
                    if no != e.no {
                        renumber_plan.push((e.id, e.no, no));
                    }
                }
            }
        }

        // ② 标题计划（用**重排后**的集号，否则整理完标题与槽位又对不上）。
        let total = epis.len();
        let mut report = NormalizeReport {
            applied: apply,
            renumber: renumber_plan
                .iter()
                .map(|(id, before, after)| NormalizeRenumber {
                    episode_id: *id,
                    before: *before,
                    after: *after,
                })
                .collect(),
            ..Default::default()
        };

        // ① 标题计划。
        let desired_title = |e: &Epi| -> String {
            let no = *new_no.get(&e.id).unwrap_or(&e.no);
            let end = no + epi_width(e.no, e.end) - 1;
            if total <= 1 {
                return series_title.trim().to_string();
            }
            if end > no {
                format!("{} EP{:02}-{:02}", series_title.trim(), no, end)
            } else {
                format!("{} EP{:02}", series_title.trim(), no)
            }
        };
        // 计划里带上 ep_id / item_id —— 真写时要按**条目**改标题（集标题的真源是
        // `media_item.title`，`media_episode` 只存槽位），不能再按集号二次查一遍
        // （同一季里集号唯一，但合集与单集混排时按集号找会错位）。
        let mut title_plan: Vec<(i64, String)> = Vec::new(); // (item_id, after)
        for e in epis.iter() {
            let want = desired_title(e);
            if want != e.title {
                report.titles.push(NormalizeTitle {
                    episode_no: e.no,
                    before: e.title.clone(),
                    after: want.clone(),
                });
                title_plan.push((e.item_id, want));
            }
        }

        // ② 路径报告（只读，不写）。
        for e in epis.iter() {
            let status = match e.file_path.as_deref().map(str::trim) {
                None | Some("") => "missing",
                Some(p) if p.len() > 1 && p.as_bytes()[1] == b':' => "absolute",
                Some(_) => "ok",
            };
            if status != "ok" {
                report.paths.push(NormalizePath {
                    episode_no: e.no,
                    status: status.to_string(),
                });
            }
        }

        // BUG-729：判空只看 `titles`。`merged` 恒空（规则已删），把它写进条件会让
        // 「只有路径异常」的情况永远提前返回 —— 那个判断本来就只服务于归并。
        // BUG-747：重排也算「有事要做」，不能因标题无需改动而跳过。
        if !apply || (report.titles.is_empty() && report.renumber.is_empty()) {
            return Ok(report);
        }

        // ── 真写：一个事务，失败整体回滚 ──
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<()> = async {
            // 集号重排：**两段式**。`UNIQUE(series_id, season, episode_no)` 在中间态会被
            // 自己撞上（A→2 时 2 还被 B 占着）⇒ 先把全部目标行挪到负数（互不冲突、
            // 也不可能与正数相撞），再落到终值。
            if !renumber_plan.is_empty() {
                for (id, _before, _after) in &renumber_plan {
                    self.conn
                        .execute(
                            "UPDATE media_episode SET episode_no = ?2 WHERE id = ?1",
                            params![*id, -*id],
                        )
                        .await?;
                }
                for (id, _before, after) in &renumber_plan {
                    let e = epis.iter().find(|x| x.id == *id);
                    let width = e.map(|x| epi_width(x.no, x.end)).unwrap_or(1);
                    let new_end = if width > 1 { Some(after + width - 1) } else { None };
                    self.conn
                        .execute(
                            "UPDATE media_episode SET episode_no = ?2, episode_no_end = ?3
                              WHERE id = ?1",
                            params![*id, *after, new_end],
                        )
                        .await?;
                }
            }
            // 标题统一：改的是**条目标题**（集标题的真源），不是剧名。
            for (item_id, after) in &title_plan {
                self.conn
                    .execute(
                        "UPDATE media_item SET title = ?1 WHERE id = ?2",
                        params![after.clone(), *item_id],
                    )
                    .await?;
            }
            self.conn
                .execute(
                    "UPDATE media_series SET updated_at = ?2 WHERE id = ?1",
                    params![series_id, now_secs()],
                )
                .await?;
            Ok(())
        }
        .await;
        match outcome {
            Ok(()) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(report)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 全库「重复内容」清理（BUG-703）：报告 + 可选真写。
    ///
    /// 用户 2026-11-02 第 2 条：「TG 数据组 → 收藏 → 入库，2 条相同数据重复入库，
    /// 内容第二次依然重新下载……**反复进行过度下载缓存**」。补正后又划清了边界：
    /// 「下载前能获取或者计算 hash 吗？如果不能那属于正常。但是图片获取后应该能拿到
    /// 数据了吧？这时候 hash 一直去重逻辑处理有没有？这部分应该属于**可清除冗余数据**了。」
    ///
    /// ## 为什么判据是「挂载」而不是「条目数」
    ///
    /// `media_item` 一行 = **一个来源**（频道一条消息 / 收藏一条消息），这层重复是
    /// 来源记录，不是冗余。真正冗余的是**同一集挂了多份同一份内容**（图集里 9 张一样的图、
    /// 同一集的备用源与主源同 hash）。故本函数按 `hash × 集` 判，而不是按 hash 计数判。
    ///
    /// ## 分类
    ///
    /// | 类别 | 判据 | 处置 |
    /// | --- | --- | --- |
    /// | `same_episode` | 同一集挂了 ≥2 条同 hash 条目 | 留一条（优先该集主源，其次最小 id），其余解挂；解挂后无任何引用则删条目行 |
    /// | `orphan` | 同 hash 组里没有任何分集引用的条目 | 留最小 id，其余删行 |
    /// | `cross` | 同 hash 各自是**不同集**的主源 | **只报告**（删了等于删集） |
    ///
    /// ## 字节不动
    ///
    /// 删条目行前先 [`Self::clear_item_bytes`]：只释放**本条目**的引用计数。
    /// 同 hash 的保留条目还引用着同一个 blob ⇒ `refcount` 自动回落但不归零，
    /// 字节不会被误删；真归零的情况交给既有按 refcount 回收的清理通道。
    ///
    /// `apply = false` 只算计划；`true` 才在一个事务里真写。重复调用必须收敛（第二次空计划）。
    pub async fn dedupe_content(&self, apply: bool) -> libsql::Result<DedupeReport> {
        struct G {
            item_id: i64,
            item_ref: String,
            title: String,
            /// 作为**主源**的分集（`media_episode.item_id` 全表 UNIQUE，最多一个）。
            primary_ep: Option<i64>,
            primary_series: Option<i64>,
            primary_no: Option<i64>,
            /// 作为**备用源**的分集。
            alts: Vec<i64>,
            /// 作为**挂图**的分集。
            images: Vec<i64>,
        }
        let stmt = self
            .conn
            .prepare(
                "SELECT i.id, i.ref, COALESCE(i.title, ''), i.content_hash,
                        e.id, e.series_id, e.episode_no
                   FROM media_item i
                   LEFT JOIN media_episode e ON e.item_id = i.id
                  WHERE TRIM(COALESCE(i.content_hash, '')) IN (
                        SELECT content_hash FROM media_item
                         WHERE TRIM(COALESCE(content_hash, '')) <> ''
                         GROUP BY content_hash HAVING COUNT(*) > 1)
                  ORDER BY i.content_hash ASC, i.id ASC",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut groups: BTreeMap<String, Vec<G>> = BTreeMap::new();
        while let Some(r) = rows.next().await? {
            let hash: Option<String> = r.get(3)?;
            let Some(hash) = hash.filter(|h| !h.trim().is_empty()) else {
                continue;
            };
            groups.entry(hash).or_default().push(G {
                item_id: r.get(0)?,
                item_ref: r.get(1)?,
                title: r.get(2)?,
                primary_ep: r.get(4)?,
                primary_series: r.get(5)?,
                primary_no: r.get(6)?,
                alts: Vec::new(),
                images: Vec::new(),
            });
        }
        drop(rows);

        // 备用源 / 挂图关系（按条目点查：组内条目数在百量级，本地库 <50ms）。
        let ids: Vec<i64> = groups
            .values()
            .flat_map(|v| v.iter().map(|g| g.item_id))
            .collect();
        for id in ids {
            let stmt = self
                .conn
                .prepare("SELECT episode_id FROM media_episode_source WHERE item_id = ?1")
                .await?;
            let mut rows = stmt.query(params![id]).await?;
            let mut alts = Vec::new();
            while let Some(r) = rows.next().await? {
                alts.push(r.get::<i64>(0)?);
            }
            drop(rows);
            let stmt = self
                .conn
                .prepare("SELECT episode_id FROM media_episode_image WHERE item_id = ?1")
                .await?;
            let mut rows = stmt.query(params![id]).await?;
            let mut images = Vec::new();
            while let Some(r) = rows.next().await? {
                images.push(r.get::<i64>(0)?);
            }
            drop(rows);
            for v in groups.values_mut() {
                if let Some(g) = v.iter_mut().find(|g| g.item_id == id) {
                    g.alts = alts.clone();
                    g.images = images.clone();
                    break;
                }
            }
        }

        // 剧集 → 剧名（报告里要给人看）。
        let mut series_title: HashMap<i64, String> = HashMap::new();
        let stmt = self.conn.prepare("SELECT id, title FROM media_series").await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            series_title.insert(r.get::<i64>(0)?, r.get::<String>(1)?);
        }
        drop(rows);
        // 集 → (剧集 id, 集号)。**必须按集查**，不能拿保留条目的 `primary_*`：
        // 图片条目根本没有主源位（「为母则淫」那 18 条全是挂图），照它取会全是空。
        let mut ep_info: HashMap<i64, (i64, i64)> = HashMap::new();
        let stmt = self
            .conn
            .prepare("SELECT id, series_id, episode_no FROM media_episode")
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            ep_info.insert(r.get::<i64>(0)?, (r.get::<i64>(1)?, r.get::<i64>(2)?));
        }
        drop(rows);

        let mut report = DedupeReport {
            applied: apply,
            ..Default::default()
        };

        for (hash, items) in &groups {
            // 集 → 该集上挂了哪些条目（主源 / 备用源 / 挂图 三个入口合起来看）。
            let mut per_ep: BTreeMap<i64, Vec<usize>> = BTreeMap::new();
            for (i, g) in items.iter().enumerate() {
                if let Some(ep) = g.primary_ep {
                    per_ep.entry(ep).or_default().push(i);
                }
                for ep in g.alts.iter().chain(g.images.iter()) {
                    let v = per_ep.entry(*ep).or_default();
                    if !v.contains(&i) {
                        v.push(i);
                    }
                }
            }

            // ① 同集多份同内容。
            let mut handled: HashSet<i64> = HashSet::new();
            for (ep, idxs) in &per_ep {
                if idxs.len() < 2 {
                    continue;
                }
                // 保留者：该集主源优先，其次最小 id（`items` 已按 id 升序）。
                let keeper = idxs
                    .iter()
                    .copied()
                    .find(|i| items[*i].primary_ep == Some(*ep))
                    .unwrap_or(idxs[0]);
                let keeper_id = items[keeper].item_id;
                let (sid, no) = match ep_info.get(ep) {
                    Some((s, n)) => (Some(*s), Some(*n)),
                    None => (None, None),
                };
                for i in idxs {
                    if *i == keeper {
                        continue;
                    }
                    let g = &items[*i];
                    // 解挂后还有别的引用吗？有就只解挂、不删行。
                    let other = g.primary_ep.is_some()
                        || g.alts.iter().any(|e| e != ep)
                        || g.images.iter().any(|e| e != ep);
                    report.actions.push(DedupeAction {
                        hash: hash.clone(),
                        kind: "same_episode".into(),
                        item_id: g.item_id,
                        keep_item_id: keeper_id,
                        title: g.title.clone(),
                        item_ref: g.item_ref.clone(),
                        episode_id: Some(*ep),
                        series_id: sid,
                        series_title: sid.and_then(|s| series_title.get(&s).cloned()),
                        episode_no: no,
                        delete_item: !other,
                    });
                    handled.insert(g.item_id);
                }
            }

            // ② 纯孤儿（同 hash 组里没有任何分集引用）。
            let orphans: Vec<usize> = items
                .iter()
                .enumerate()
                .filter(|(_, g)| {
                    g.primary_ep.is_none() && g.alts.is_empty() && g.images.is_empty()
                })
                .map(|(i, _)| i)
                .collect();
            if orphans.len() > 1 {
                let keeper_id = items[orphans[0]].item_id;
                for i in &orphans[1..] {
                    let g = &items[*i];
                    report.actions.push(DedupeAction {
                        hash: hash.clone(),
                        kind: "orphan".into(),
                        item_id: g.item_id,
                        keep_item_id: keeper_id,
                        title: g.title.clone(),
                        item_ref: g.item_ref.clone(),
                        episode_id: None,
                        series_id: None,
                        series_title: None,
                        episode_no: None,
                        delete_item: true,
                    });
                    handled.insert(g.item_id);
                }
            }

            // ③ 跨集同内容：只报告。
            let cross: Vec<&G> = items
                .iter()
                .filter(|g| {
                    !handled.contains(&g.item_id)
                        && g.primary_ep.is_some()
                        && per_ep
                            .get(&g.primary_ep.unwrap_or_default())
                            .map(|v| v.len() < 2)
                            .unwrap_or(true)
                })
                .collect();
            if cross.len() > 1 {
                report.cross.push(DedupeCross {
                    hash: hash.clone(),
                    items: cross
                        .iter()
                        .map(|g| DedupeCrossItem {
                            item_id: g.item_id,
                            title: g.title.clone(),
                            series_title: g
                                .primary_series
                                .and_then(|s| series_title.get(&s).cloned())
                                .unwrap_or_default(),
                            episode_no: g.primary_no.unwrap_or_default(),
                        })
                        .collect(),
                });
            }
        }

        if !apply || report.actions.is_empty() {
            return Ok(report);
        }

        // ── 真写：一个事务，失败整体回滚 ──
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<()> = async {
            for a in &report.actions {
                if let Some(ep) = a.episode_id {
                    let n = self
                        .conn
                        .execute(
                            "DELETE FROM media_episode_image WHERE episode_id = ?1 AND item_id = ?2",
                            params![ep, a.item_id],
                        )
                        .await?;
                    report.removed_links += n as usize;
                    let n = self
                        .conn
                        .execute(
                            "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                            params![ep, a.item_id],
                        )
                        .await?;
                    report.removed_links += n as usize;
                }
                if a.delete_item {
                    // 先释放本条目对 blob 的引用（**不删字节**：同 hash 的保留条目还引用着）。
                    // 归零时也不 unlink —— 字节回收归既有 refcount 通道，这里只动索引。
                    let _ = self.clear_item_bytes(a.item_id).await?;
                    self.conn
                        .execute("DELETE FROM media_item_tag WHERE item_id = ?1", params![a.item_id])
                        .await?;
                    // `media_episode_source` 只有「删集」的触发器，没有「删条目」的 —— 必须显式清。
                    self.conn
                        .execute("DELETE FROM media_episode_source WHERE item_id = ?1", params![a.item_id])
                        .await?;
                    self.conn
                        .execute("DELETE FROM media_episode WHERE item_id = ?1", params![a.item_id])
                        .await?;
                    self.conn
                        .execute("DELETE FROM media_item WHERE id = ?1", params![a.item_id])
                        .await?;
                    report.removed_items += 1;
                }
            }
            Ok(())
        }
        .await;
        match outcome {
            Ok(()) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(report)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 合并剧集（BUG-037）：把 `source_id` 的**全部分集**搬到 `target_id` 末尾，再删除源剧集。
    ///
    /// ## 语义边界（BUG-407 / BUG-408 / BUG-702：**同集归并**，全自动）
    ///
    /// 合并**不是**「一律续编新集号」。每个源条目先做一次**同一性判定**，命中就归并、
    /// 不命中才占新集号。判据**两级**：
    ///
    /// 1. **集号优先**（BUG-702，用户 2026-11-02：「1 并入 1，而不是并入 8」，
    ///    并明确「**不论 hash 是否相同**，永远不可能存在 8、9」）——
    ///    两侧都是单集、同季同集号 ⇒ 同一集，源条目降为备用源，**不占新集号**。
    ///    这一条**不看 hash**：有没有算出 hash、hash 是否相同，都不影响「是不是同一集」；
    /// 2. **内容兜底**（BUG-408）—— 否则 `content_hash` 相同（非空）⇒ 同一份文件 ⇒ 也归并，
    ///    与集号无关（跨集号）。
    ///
    /// 其余（合集区间、集号不同且内容也不同）一律各自续编。
    ///
    /// 归并后若目标主源**没有文件**而来源有，主源换成来源那一份（`merge_promote_primary`）——
    /// 合并不能让一集变成「待处理」，否则文件在库里却显示要下载。
    ///
    /// 归并的落位：视频进 `media_episode_source`（备用源）、图片进 `media_episode_image`
    /// （挂图）。**不存在手动「保留 / 删除」** —— 用户 2026-10-23 裁定：这套判定必须
    /// 自动完成，把本应自动的事丢给用户本身就是缺陷。
    ///
    /// 元数据同理取「有值侧」：标题 / 介绍 / 封面 / 年份都是缺失侧不覆盖有值侧
    /// （「缺失」含 NULL 与空串两种落法）。
    ///
    /// ## 集号
    ///
    /// 没被归并的条目才续编：目标各季从现有 `MAX(episode_no)` 之后取位，源剧集的原始
    /// 集号写入 `origin_episode_no`、来源剧集标题写入 `origin_series_title`（快照，
    /// 因为源剧集会被删除）。这样重编后用户仍能分辨哪条是从哪儿并过来的。
    ///
    /// 全流程在 `BEGIN IMMEDIATE` 内；任何一步失败即 `ROLLBACK`，不留半成品。
    pub async fn merge_series(
        &self,
        target_id: i64,
        source_id: i64,
    ) -> libsql::Result<MergeReport> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome = self.merge_one_source_in_tx(target_id, source_id).await;
        match outcome {
            Ok(rep) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(rep)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 人工**拆剧**（D22-A⑥）：把 `source_id` 中指定的条目移入一个**新建的手工剧集**。
    ///
    /// 返回 `None` = 源剧集不存在或给定条目一个都不在源剧集里（no-op，不改库）。
    ///
    /// ## 为什么新剧集必须是「手工」剧集（`source_key = NULL`）
    ///
    /// 组键统一（D22-A①）后同一频道的同名相册**幂等同一部**；误并（同频道同名实为两部）
    /// 的唯一出口就是人工拆剧。拆出去的那半若仍是**自动**剧集（带 `source_key`），
    /// 自动成剧路径下次缓存时会按 key 把它并回来 —— 拆了等于没拆。故新剧集恒为手工剧集。
    ///
    /// ## 为什么还要给源剧集记墓碑
    ///
    /// 只搬分集不够：源剧集仍是自动剧集，`append_episodes_ranged` 下次仍会按
    /// `source_key` 把搬走的条目**重新编回来**（BUG-126 的「删了又回来」形态）。
    /// 故对每个搬走的条目在源剧集记一条「已摘除」墓碑（复用 [`Self::tombstone_episode`]）。
    ///
    /// ## 不删源剧集
    ///
    /// 即使源被拆空也**保留**：拆剧是用户的编排动作，静默删掉一部剧会让「拆完发现少了一部」
    /// 变成不可解释。空剧集在列表里可见，用户可显式删（`DELETE /api/media/series/:id`）；
    /// 搬走的条目已记墓碑，不会因源留空而被并回。
    ///
    /// ## 编号
    ///
    /// 移入的分集在新剧集里按原 `(season, episode_no, id)` 顺序重排为 `S1E1..S1EN` ——
    /// 拆出去的是**另一部剧**，从头编号才符合直觉（保留原号会让新剧从 E6 起跳）。
    pub async fn split_series(
        &self,
        source_id: i64,
        item_ids: &[i64],
        new_title: Option<&str>,
        target_series_id: Option<i64>,
        target_episode_no: Option<i64>,
    ) -> libsql::Result<Option<SplitReport>> {
        if item_ids.is_empty() {
            return Ok(None);
        }
        if !self.series_exists(source_id).await? {
            return Ok(None);
        }
        // BUG-771 切片 C：拆到**已有剧集**的指定起点（不新建剧集）。
        if let Some(tid) = target_series_id {
            if !self.series_exists(tid).await? {
                return Ok(None);
            }
        }
        let source_key = self.series_source_key(source_id).await?;
        let meta = self
            .row_opt(
                "SELECT title, kind, year FROM media_series WHERE id = ?1",
                params![source_id],
            )
            .await?;
        let (src_title, src_kind, src_year) = match meta {
            Some(r) => (
                r.get::<String>(0)?,
                r.get::<String>(1)?,
                r.get::<Option<i64>>(2)?,
            ),
            None => return Ok(None),
        };

        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<Option<SplitReport>> = async {
            // 源剧集的分集按原顺序取回，再在内存里筛出要搬的（源通常很小，免拼动态 IN）。
            let moving: Vec<(i64, i64)> = {
                let stmt = self
                    .conn
                    .prepare(
                        "SELECT id, item_id FROM media_episode \
                          WHERE series_id = ?1 ORDER BY season ASC, episode_no ASC, id ASC",
                    )
                    .await?;
                let mut rows = stmt.query(params![source_id]).await?;
                let want: std::collections::HashSet<i64> = item_ids.iter().copied().collect();
                let mut v = Vec::new();
                while let Some(r) = rows.next().await? {
                    let ep_id: i64 = r.get(0)?;
                    let item_id: i64 = r.get(1)?;
                    if want.contains(&item_id) {
                        v.push((ep_id, item_id));
                    }
                }
                v
            };
            if moving.is_empty() {
                return Ok(None);
            }
            let t = now_secs();
            let (report_series_id, moved) = if let Some(tid) = target_series_id {
                // BUG-771 切片 C：拆到**已有剧集**的**指定集**，不新建剧集。
                //
                // 落位规则 = 用户指定的那一个集号，**不累加、不后移**：
                // - 不做 `+1`：用户说第 X 集就是第 X 集，不是 X+1；
                // - 不做 `+i`：绝不擅自把后续条目往后排（那会把用户指定的槽位挤走）；
                // - 槽位已被占 ⇒ 走 [`Store::move_item_in_tx`] 既有语义「并入该集备用来源」
                //   （内容是身份、集是槽位；内容不丢，用户可再切主源）。
                let target_no = target_episode_no.unwrap_or(1);
                let mut placed = 0usize;
                for (_ep_id, item_id) in moving.iter() {
                    self.move_item_in_tx(*item_id, tid, 1, target_no).await?;
                    placed += 1;
                }
                (tid, placed)
            } else {
                // 现状语义：拆出一个**新建的手工剧集**（`source_key = NULL`），从 1 重编。
                let title = new_title
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("{src_title} · 拆分"));
                let new_id = self
                    .create_series(&title, None, &src_kind, src_year, None)
                    .await?;
                for (i, (ep_id, item_id)) in moving.iter().enumerate() {
                    // 搬移 = 改归属 + 重排编号（`UNIQUE(item_id)` 下不新增行，只改 series/槽位）。
                    self.conn
                        .execute(
                            "UPDATE media_episode SET series_id = ?1, season = 1, episode_no = ?2 \
                              WHERE id = ?3",
                            params![new_id, (i as i64) + 1, *ep_id],
                        )
                        .await?;
                    // 源剧集记墓碑：自动路径下次不得把它编回来（BUG-126）。
                    self.tombstone_episode(source_id, *item_id, source_key.as_deref())
                        .await?;
                }
                self.conn
                    .execute(
                        "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                        params![t, new_id],
                    )
                    .await?;
                (new_id, moving.len())
            };
            self.conn
                .execute(
                    "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                    params![t, source_id],
                )
                .await?;
            Ok(Some(SplitReport {
                new_series_id: report_series_id,
                moved,
            }))
        }
        .await;
        match outcome {
            Ok(rep) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(rep)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// BUG-771 切片 B：**源级移动到指定集**。
    ///
    /// 把条目 `item_id`（作为某集**主条目**或**备用来源**）移动到《目标剧集》的指定槽位
    /// `(target_season, target_episode_no)`。判据与 [`Store::merge_one_source_in_tx`] /
    /// [`Store::append_episodes_ranged`] 同一口径（内容是身份、集是槽位）：
    ///
    /// 1. 目标槽空闲 → `item_id` 成为该集主条目（原是主条目则直接改归属+槽位；
    ///    原是备用来源则从原集来源表摘除后在目标槽新建主条目）。
    /// 2. 目标槽已被**别的**主条目占用 → `item_id` 并入那一集的**备用来源**（尾部追加），
    ///    原集若因此既无主源也无备用源 → 删行（不留幽灵槽）。
    /// 3. `item_id` 已在目标槽作主条目 → 幂等 no-op。
    ///
    /// 跨剧集移动时对源剧集记「已摘除」墓碑（BUG-126，自动路径不得编回）。
    /// BUG-1170：SQLite 写锁竞争是**暂时态**（daemon / orig-tg 双连接，WAL 下写写互斥）。
    /// 5s busy_timeout 用尽后 libsql 仍会抛 `database is locked`，旧实现直接 500 给
    /// 用户，重归中途看到裸技术串。这里在写事务**外层**做有界退避重试：整事务重放
    /// （本方法语义幂等：目标槽已在位时 move_item_in_tx 走 no-op），不留半截写入。
    /// 非锁错误（422/409/数据坏）立即原样返回，绝不重试。
    fn is_sqlite_busy_error(e: &libsql::Error) -> bool {
        let s = e.to_string().to_lowercase();
        s.contains("locked") || s.contains("busy")
    }

    async fn retry_busy<'a, T>(
        label: &str,
        mut attempt_once: impl FnMut() -> std::pin::Pin<
            Box<dyn std::future::Future<Output = libsql::Result<T>> + Send + 'a>,
        >,
    ) -> libsql::Result<T> {
        // 4 次足够覆盖「另一连接短暂持锁」；再多会把最坏等待拖到数十秒。
        const MAX: usize = 4;
        let mut last = None;
        for i in 0..MAX {
            match attempt_once().await {
                Ok(v) => return Ok(v),
                Err(e) => {
                    if !Self::is_sqlite_busy_error(&e) || i + 1 == MAX {
                        return Err(e);
                    }
                    let ms = 25u64 << i.min(4);
                    eprintln!("[media] {label} sqlite busy, retry {}/{MAX} in {ms}ms", i + 1);
                    tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
                    last = Some(e);
                }
            }
        }
        Err(last.expect("busy retry loop exhausted with no error"))
    }

    pub async fn move_item_to_slot(
        &self,
        item_id: i64,
        target_series_id: i64,
        target_season: i64,
        target_episode_no: i64,
    ) -> libsql::Result<MoveItemReport> {
        Self::retry_busy("move-to-slot", || {
            Box::pin(self.move_item_to_slot_once(
                item_id, target_series_id, target_season, target_episode_no,
            ))
        })
        .await
    }

    async fn move_item_to_slot_once(
        &self,
        item_id: i64,
        target_series_id: i64,
        target_season: i64,
        target_episode_no: i64,
    ) -> libsql::Result<MoveItemReport> {
        if !self.series_exists(target_series_id).await? {
            return Err(libsql::Error::Misuse("target series not found".into()));
        }
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<MoveItemReport> =
            self.move_item_in_tx(item_id, target_series_id, target_season, target_episode_no)
                .await;
        match outcome {
            Ok(r) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(r),
                // BUG-1170：COMMIT 失败也必须 await ROLLBACK，否则事务悬挂持锁，
                // 下一次 BEGIN IMMEDIATE 只会拿到「cannot start a transaction」/锁错误。
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// [`Store::move_item_to_slot`] 的事务内核心（调用方负责 BEGIN/COMMIT）。
    async fn move_item_in_tx(
        &self,
        item_id: i64,
        target_series_id: i64,
        target_season: i64,
        target_episode_no: i64,
    ) -> libsql::Result<MoveItemReport> {
        // 当前主条目（item 全局唯一主条目，UNIQUE(item_id)）。
        // 注意：不能用 `Option::map(|r| (r.get(0)?, ...))` —— `Option::map` 的闭包返回
        // 元组而非 `Result`，`?` 无处可传播（E0277）。
        let cur: Option<(i64, i64)> = match self
            .row_opt(
                "SELECT id, series_id FROM media_episode WHERE item_id = ?1",
                params![item_id],
            )
            .await?
        {
            Some(r) => Some((r.get(0)?, r.get(1)?)),
            None => None,
        };
        // 当前作为备用来源的集行。
        let cur_sec: Vec<i64> = {
            let s = self
                .conn
                .prepare("SELECT episode_id FROM media_episode_source WHERE item_id = ?1")
                .await?;
            let mut q = s.query(params![item_id]).await?;
            let mut v = Vec::new();
            while let Some(r) = q.next().await? {
                v.push(r.get(0)?);
            }
            v
        };
        /*
         * BUG-1162：已入库（`media_item` 有行）但尚未挂任何分集的**散片**，
         * 必须允许「修正归属」直接落位——这正是「把它归入一部剧集」的语义。
         * 旧实现在这里 `return Err("item not in any episode")`，与前端
         * 「整组已登记即可重归」判据自相矛盾：用户看到的提示让它先入库，
         * 可它明明已经入库了，形成死循环。下方 `None => { if cur.is_some()
         * ... else add_episode_ranged(...) }` 分支本就覆盖「无旧挂位 ⇒ 新建
         * 主条目」，删掉这道前置拒绝即可让散片走通，且不改任何既有已归属
         * 条目的路径（那些仍走 UPDATE / attach_episode_source）。
         */
        let src_series = cur.map(|c| c.1);

        // 目标槽占用者（合集按区间展开判定）。
        let target_slot: Option<(i64, i64)> = match self
            .row_opt(
                "SELECT id, item_id FROM media_episode \
                  WHERE series_id = ?1 AND season = ?2 AND episode_no <= ?3 \
                    AND COALESCE(episode_no_end, episode_no) >= ?3",
                params![target_series_id, target_season, target_episode_no],
            )
            .await?
        {
            Some(r) => Some((r.get(0)?, r.get(1)?)),
            None => None,
        };

        // BUG-1068：`media_episode_source.item_id` 是**全表 UNIQUE**，item 只要还挂在
        // 任意集的备用表里，下面 `attach_episode_source` 的 INSERT 就会撞约束 ⇒
        // 整笔移动回滚（用户视角「新视频建了、旧集里的源却还在」）。先统一摘除
        // 全部旧挂位，再决定落位。注意：摘除备用源**不等于**原集成了孤儿 ——
        // 原集主条目仍在，绝不能在这里 `remove_episode_if_orphan` 把它整行删掉。
        for e in &cur_sec {
            self.conn
                .execute(
                    "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                    params![*e, item_id],
                )
                .await?;
        }
        let mut removed: usize = 0;
        let (target_ep_id, became_secondary) = match target_slot {
            Some((ts_ep, ts_item)) if ts_item == item_id => (ts_ep, false),
            Some((ts_ep, ts_item)) => {
                /* BUG-1172：目标槽被占时按 content_type 分流——**正片不能被附带内容压住**。
                 *
                 * 旧实现无条件「移入项降为备用来源」。当占位者是 history 遗留的
                 * 附带内容（pt/pv/trailer/special/omake/other，比如一条预告片），
                 * 而移入的是 main 正片时，这就把正片永远压成备用：API 按主条目报
                 * `contentType=pt`，前端 mainEps 过滤掉该集 ⇒ 用户重归多少次都看不到
                 * 刚落位的正片（真机：剧 1124 S2E7，正片 item 3148 被预告片 2746 压住）。
                 *
                 * 判据（与前端 `(e.contentType ?? 'main')` / `ITEM_CONTENT_TYPES` 同口径）：
                 *   - 占位主条目 content_type != main（附带内容）且移入项 == main（缺省算 main）
                 *     ⇒ **升主**：移入项改为主条目，原附带内容降为备用来源；
                 *   - 其余（尤其占位已是 main）⇒ 维持既有语义：并入备用来源，不破坏
                 *     用户 2026-11-04「同集多正片源」的裁定。
                 *
                 * 无论哪条分支，移入项此前的备用挂位都已在上方 cur_sec 摘除完毕 ⇒
                 * 不会撞 `media_episode_source.item_id` 全表 UNIQUE。
                 */
                let occupant_ct = self.item_content_type(ts_item).await?;
                let moving_ct = self.item_content_type(item_id).await?;
                let occupant_is_extra = occupant_ct
                    .as_deref()
                    .map(|c| c != "main")
                    .unwrap_or(false); // 查不到（异常）按 main 对待，不做升主
                let moving_is_main = moving_ct
                    .as_deref()
                    .map(|c| c == "main")
                    .unwrap_or(true); // 缺省 main，与前端兜底同口径
                let promote = occupant_is_extra && moving_is_main && ts_item != item_id;
                if promote {
                    // **先让出移入项的原集主位**：`media_episode.item_id` 全表 UNIQUE，
                    // 不移走就 UPDATE 目标集会撞约束（实测 UNIQUE constraint failed）。
                    // vacate 内部有备用则升继任者、无备用则删幽灵集行（挂图随迁 ts_ep）。
                    if let Some((cp_id, _)) = cur {
                        if cp_id != ts_ep {
                            removed += self.vacate_primary_after_move(cp_id, Some(ts_ep)).await?;
                        }
                    }
                    // 移入正片 → 主条目（先换主位；此刻移入项原集主位已让出）。
                    self.conn
                        .execute(
                            "UPDATE media_episode SET item_id = ?2 WHERE id = ?1",
                            params![ts_ep, item_id],
                        )
                        .await?;
                    // 原附带内容 → 备用来源（保留内容，不丢）。必须在换主位**之后**：
                    // attach_episode_source 见 item 仍是主条目会早退不插（幂等保护）。
                    self.attach_episode_source(ts_ep, ts_item).await?;
                } else {
                    // 既有语义：目标槽已是正片主位 ⇒ 并入备用来源。
                    self.attach_episode_source(ts_ep, item_id).await?;
                    if let Some((cp_id, _)) = cur {
                        if cp_id != ts_ep {
                            // BUG-1068：显式让出原集主位。旧实现只调 remove_episode_if_orphan，
                            // 「还有备用源」时整行不动 ⇒ 被移走的 item 继续占着主位，
                            // 界面上就是「源在当前视频没有被清理掉」。
                            removed += self.vacate_primary_after_move(cp_id, Some(ts_ep)).await?;
                        }
                    }
                }
                (ts_ep, !promote)
            }
            None => {
                if let Some((cp_id, _)) = cur {
                    // 目标槽空闲且 item 是主条目 → 直接改归属+槽位。
                    // 同时清 episode_no_end：原集若是合集，旧区间会跟着到新槽多占集号。
                    self.conn
                        .execute(
                            "UPDATE media_episode SET series_id = ?1, season = ?2, \
                              episode_no = ?3, episode_no_end = NULL WHERE id = ?4",
                            params![target_series_id, target_season, target_episode_no, cp_id],
                        )
                        .await?;
                    (cp_id, false)
                } else {
                    // item 原只是备用来源 → 旧挂位已在上面摘除，现可在目标槽新建主条目。
                    // 原集主条目仍在，绝不在这里删整集。
                    let new_ep = self
                        .add_episode_ranged(target_series_id, item_id, target_season, target_episode_no, None)
                        .await?;
                    (new_ep, false)
                }
            }
        };

        // 跨剧集移动时对源剧集记摘除墓碑（BUG-126）。
        if let Some(ss) = src_series {
            if ss != target_series_id {
                let sk = self.series_source_key(ss).await?;
                self.tombstone_episode(ss, item_id, sk.as_deref()).await?;
            }
        }
        let t = now_secs();
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                params![t, target_series_id],
            )
            .await?;
        Ok(MoveItemReport {
            target_episode_id: target_ep_id,
            became_secondary,
            removed_source_episodes: removed,
        })
    }

    /// 若给定集行**仅由 `item_id` 作主条目、且无任何备用来源**，则删除该行（含其来源）。
    /// 返回是否删除。用于「某源移走后原集空了」的清理（BUG-771 判据 2）。
    ///
    /// BUG-956 链 A（用户 2026-11-13「拆分后视频不见了」实证）：
    /// 1078 的 S1E1 挂着整本相册 9 张图，唯一视频被移走 ⇒ 旧实现在这里把
    /// `media_episode_image` **一并删光**——挂图条目还在库里、却从任何剧集不可达，
    /// 用户视角即「内容没了」，且无墓碑无提示。修法：删行前把挂图**随迁**到
    /// `rehome_images_to`（本次移动的落位集）——图片视觉上属于被移走的那份内容，
    /// 跟着内容走是唯一不丢数据的语义；`(episode_id,item_id)` 主键冲突用
    /// `INSERT OR IGNORE` 幂等跳过（目标集已挂同一张图时以目标集现挂为准）。
    async fn remove_episode_if_orphan(
        &self,
        episode_id: i64,
        rehome_images_to: Option<i64>,
    ) -> libsql::Result<usize> {
        // 该集是否还存在（本身已不存在 ⇒ 无需清理，返回 0）。
        let exists = self
            .row_opt(
                "SELECT item_id FROM media_episode WHERE id = ?1",
                params![episode_id],
            )
            .await?
            .is_some();
        if !exists {
            return Ok(0);
        }
        // 还有备用来源 ⇒ 不是孤儿，保留。
        // （libsql 的 `Connection` 没有 `query_one`，统一走 `row_opt`。）
        let sec: i64 = match self
            .row_opt(
                "SELECT COUNT(*) FROM media_episode_source WHERE episode_id = ?1",
                params![episode_id],
            )
            .await?
        {
            Some(r) => r.get(0)?,
            None => 0,
        };
        if sec > 0 {
            return Ok(0);
        }
        // 挂图随迁到落位集（目的地必存在：移动路径先落位/建集，再清源集行）。
        if let Some(dest) = rehome_images_to {
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO media_episode_image (episode_id, item_id, sort_no, created_at) \
                      SELECT ?2, item_id, sort_no, created_at FROM media_episode_image WHERE episode_id = ?1",
                    params![episode_id, dest],
                )
                .await?;
        }
        // 删集行（残余挂图行 + 自身）。
        self.conn
            .execute(
                "DELETE FROM media_episode_image WHERE episode_id = ?1",
                params![episode_id],
            )
            .await?;
        self.conn
            .execute("DELETE FROM media_episode WHERE id = ?1", params![episode_id])
            .await?;
        Ok(1)
    }

    /// 原集的**主条目被移走**后的收尾（BUG-1068）。
    ///
    /// 「源在当前视频没有被清理掉」的根因之一：旧实现只调 `remove_episode_if_orphan`，
    /// 而它仅在**无备用源**时删行 —— 原集还有备用源时整行保留，主位却仍指向被移走
    /// 的 item，界面于是继续把那条源显示在当前集。这里把主位**显式让出**：
    /// 有备用源 ⇒ 最早挂上的一条升为主（删其备用行 + 改主位，集号不变）；
    /// 无备用源 ⇒ 才按孤儿删行（挂图随迁到落位集）。
    ///
    /// 返回被删掉的空集数（0 = 主位已由继任者接手，或本就无需清理）。
    async fn vacate_primary_after_move(
        &self,
        episode_id: i64,
        rehome_images_to: Option<i64>,
    ) -> libsql::Result<usize> {
        let successor: Option<i64> = match self
            .row_opt(
                "SELECT item_id FROM media_episode_source
                  WHERE episode_id = ?1 ORDER BY id ASC LIMIT 1",
                params![episode_id],
            )
            .await?
        {
            Some(r) => Some(r.get(0)?),
            None => None,
        };
        if let Some(succ) = successor {
            self.conn
                .execute(
                    "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                    params![episode_id, succ],
                )
                .await?;
            self.conn
                .execute(
                    "UPDATE media_episode SET item_id = ?2 WHERE id = ?1",
                    params![episode_id, succ],
                )
                .await?;
            Ok(0)
        } else {
            self.remove_episode_if_orphan(episode_id, rehome_images_to)
                .await
        }
    }

    /// 批量合并剧集（BUG-186）：把 `source_ids` 中**每一个源剧集**的全部分集搬入
    /// `target_id`，再删除全部源剧集 —— 全程**同一个事务**，任一源失败即整体回滚。
    ///
    /// ## 与单源版的关系
    ///
    /// 两者共用内部实现 [`Store::merge_one_source_in_tx`]（在给定事务内合并**一个**源），
    /// 故单源合并语义在两处**逐字一致**。本函数只是把该操作对多个源**串接在同一事务里**，
    /// **绝不**循环调用会自行 `BEGIN` / `COMMIT` 的公开 [`Store::merge_series`]。
    ///
    /// ## 顺序即语义
    ///
    /// 源按传入顺序依次合并：后一个源会看到前一个源**已搬入目标**的分集，故两个源含同一
    /// `item_id` 时，后者按既有「同季已有同一条目」规则进入 `skipped`（不重复搬入）。
    ///
    /// ## 前置约束与校验
    ///
    /// `source_ids` 由调用方保证**已去重**。若某个源等于 `target_id`，直接返回
    /// [`libsql::Error::Misuse`]：自合并会把目标自身删掉，必须在此拦截（纵深防御 ——
    /// 路由层已先判 400）。
    ///
    /// **每个源在事务内都会再确认存在**：任一源缺失即返回错误并整体回滚。单源版把
    /// 「源不存在」当 no-op，但批量版不能 —— 否则事务外校验与提交之间的 TOCTOU 窗口会
    /// 留下「并了一半」。
    pub async fn merge_series_batch(
        &self,
        target_id: i64,
        source_ids: &[i64],
    ) -> libsql::Result<MergeReport> {
        if source_ids.iter().any(|s| *s == target_id) {
            return Err(libsql::Error::Misuse(format!(
                "merge source must differ from target series {target_id}"
            )));
        }
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<MergeReport> = async {
            let mut total = MergeReport::default();
            for &source_id in source_ids {
                // 每个源必须在**事务内**存在 —— 任一缺失即整体回滚。
                //
                // 单源版把「源不存在」当作 no-op（见 `merge_series_idempotent_on_repeat`），
                // 但批量版**必须**在此拦截：路由层虽已在事务外做过存在性校验，仍存在校验与
                // 提交之间的 TOCTOU 窗口；在事务内再确认一次，才能保证「要么全成功、要么全
                // 回滚」，不留「并了一半」。
                if !self.series_exists(source_id).await? {
                    return Err(libsql::Error::Misuse(format!(
                        "merge source series {source_id} not found"
                    )));
                }
                let rep = self.merge_one_source_in_tx(target_id, source_id).await?;
                total.added += rep.added;
                total.skipped.extend(rep.skipped);
                total.sources_attached += rep.sources_attached;
            }
            Ok(total)
        }
        .await;
        match outcome {
            Ok(rep) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(rep)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// **在调用方已开启的事务内**把 `source_id` 的全部分集并入 `target_id`，再删除源剧集。
    ///
    /// 调用方负责 `BEGIN IMMEDIATE` 与 `COMMIT` / `ROLLBACK`；本函数**不**自行开事务，
    /// 因而可被 [`Store::merge_series`]（单源）与 [`Store::merge_series_batch`]（多源）复用，
    /// 保证「一个源的合并行为」在所有路径下完全一致。失败时返回错误、**不改动任何提交状态**
    /// —— 由调用方决定整体 `COMMIT` 还是 `ROLLBACK`。
    pub(crate) async fn merge_one_source_in_tx(
        &self,
        target_id: i64,
        source_id: i64,
    ) -> libsql::Result<MergeReport> {
        // ── 读源分集（带条目标题 / kind / 内容 hash）──
        //
        // BUG-056：必须把 `episode_no_end` 也读出来 —— 合集「EP01-02」在源剧集里
        // 占两槽，合并后若丢区间，下一集会撞位（参见 `append_episodes_ranged` 的
        // `COALESCE(episode_no_end, episode_no)` 占用快照）。
        //
        // BUG-407 / BUG-408：同一性判定按 **内容 hash** 走（用户 2026-10-23 裁定：
        // 「hash 是视频防重复的核心设计，合并处置自动化、无手动保留 / 删除」），
        // 故这里把 `kind` 与 `content_hash` 一并读出；`e.id` 用于把该集挂的备用源 /
        // 挂图重映射到目标分集（BUG-103 正修）。
        struct SrcEp {
            ep_id: i64,
            item_id: i64,
            season: i64,
            episode_no: i64,
            episode_no_end: Option<i64>,
            title: Option<String>,
            kind: Option<String>,
            hash: Option<String>,
            /// `media_item.file_path`：**承诺级**的「有没有文件」判据，只用于决定
            /// 合并后谁当主源（真值仍由出口 `probe_cached_bytes` 探测）。
            file_path: Option<String>,
        }
        /// 目标某一槽（季 + 单集号）当前的占用者（BUG-702）。
        #[derive(Clone)]
        struct SlotEntry {
            ep_id: i64,
            item_id: i64,
            has_file: bool,
        }
        let stmt = self
            .conn
            .prepare(
                "SELECT e.id, e.item_id, e.season, e.episode_no, e.episode_no_end,
                        i.title, i.kind, i.content_hash, i.file_path
                   FROM media_episode e
                   LEFT JOIN media_item i ON i.id = e.item_id
                  WHERE e.series_id = ?1
                  ORDER BY e.season ASC, e.episode_no ASC, e.id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![source_id]).await?;
        let mut src: Vec<SrcEp> = Vec::new();
        while let Some(r) = rows.next().await? {
            src.push(SrcEp {
                ep_id: r.get(0)?,
                item_id: r.get(1)?,
                season: r.get(2)?,
                episode_no: r.get(3)?,
                episode_no_end: r.get(4)?,
                title: r.get(5)?,
                kind: r.get(6)?,
                hash: r.get(7)?,
                file_path: r.get(8)?,
            });
        }
        drop(rows);

        // 源分集各自挂的备用源 / 挂图（BUG-103 正修：必须随分集一起搬到目标，
        // 不能像止血那样「只清不搬」—— 否则用户视角里那些内容凭空消失）。
        //
        // 两张表语义不同故分开取：`media_episode_source` 是**播放来源**（只认 video，
        // BUG-044 触发器），`media_episode_image` 是**浏览位挂图**（BUG-168）。
        let mut src_alt_videos: HashMap<i64, Vec<i64>> = HashMap::new();
        {
            let stmt = self
                .conn
                .prepare(
                    "SELECT s.episode_id, s.item_id FROM media_episode_source s
                      WHERE s.episode_id IN (SELECT id FROM media_episode WHERE series_id = ?1)
                      ORDER BY s.id ASC",
                )
                .await?;
            let mut rows = stmt.query(params![source_id]).await?;
            while let Some(r) = rows.next().await? {
                src_alt_videos
                    .entry(r.get::<i64>(0)?)
                    .or_default()
                    .push(r.get(1)?);
            }
        }
        // BUG-1120：带上 `sort_no` —— 删源分集的触发器会先清掉挂图行，兜底补插时
        // 必须按原顺序还原，不能让整理把图集顺序打乱。
        let mut src_alt_images: HashMap<i64, Vec<(i64, i64)>> = HashMap::new();
        {
            let stmt = self
                .conn
                .prepare(
                    "SELECT im.episode_id, im.item_id, im.sort_no FROM media_episode_image im
                      WHERE im.episode_id IN (SELECT id FROM media_episode WHERE series_id = ?1)
                      ORDER BY im.sort_no ASC, im.item_id ASC",
                )
                .await?;
            let mut rows = stmt.query(params![source_id]).await?;
            while let Some(r) = rows.next().await? {
                src_alt_images
                    .entry(r.get::<i64>(0)?)
                    .or_default()
                    .push((r.get(1)?, r.get(2)?));
            }
        }

        // 源剧集标题快照（源稍后会被删，必须在事务里先取走）。
        let source_title: Option<String> = {
            let stmt = self
                .conn
                .prepare("SELECT title FROM media_series WHERE id = ?1")
                .await?;
            let mut rows = stmt.query(params![source_id]).await?;
            match rows.next().await? {
                Some(r) => Some(r.get(0)?),
                None => None,
            }
        };

        let mut report = MergeReport::default();

        let outcome: libsql::Result<()> = async {
            // 目标各季的占用快照 + 内容 hash 索引。
            //
            // BUG-056：占用快照必须含合集终点，否则合集条目「EP01-02」之后
            // 把下一集编成 2，会与合集内的第 2 槽撞位。复用
            // `append_episodes_ranged` 的 `COALESCE(episode_no_end, episode_no)`
            // 规则，三条路径（`add_episode_ranged` / `append_episodes_ranged` /
            // `merge_series`）现在共用同一条「下一个可用位」计算。
            //
            // BUG-407：`hash_index` 是**唯一**的「同一集」判据 ——
            // 「同季里有没有字节完全相同的内容」。**没有 hash 就等于没有文件**
            // （hash 由文件内容算出），两边都没文件不存在「合并」这回事，
            // 因此这里只索引**单集**且有非空 hash 的行：合集占多槽，不参与归并。
            let stmt = self
                .conn
                .prepare(
                    "SELECT e.id, e.item_id, e.season, e.episode_no,
                            COALESCE(e.episode_no_end, e.episode_no), i.content_hash,
                            i.file_path
                       FROM media_episode e
                       LEFT JOIN media_item i ON i.id = e.item_id
                      WHERE e.series_id = ?1",
                )
                .await?;
            let mut rows = stmt.query(params![target_id]).await?;
            let mut occupied: HashMap<i64, HashSet<i64>> = HashMap::new();
            let mut next: HashMap<i64, i64> = HashMap::new();
            let mut hash_index: HashMap<(i64, String), (i64, i64)> = HashMap::new();
            // BUG-702：**同集号索引** —— 同一季里「单集」占着哪一槽。
            // 只索引单集（合集占多槽，没有「单集号」可言），与 `hash_index` 同一条纪律。
            let mut slot_index: HashMap<(i64, i64), SlotEntry> = HashMap::new();
            while let Some(r) = rows.next().await? {
                let ep_id: i64 = r.get(0)?;
                let item_id: i64 = r.get(1)?;
                let season: i64 = r.get(2)?;
                let no: i64 = r.get(3)?;
                let end: i64 = r.get(4)?;
                let hash: Option<String> = r.get(5)?;
                let file_path: Option<String> = r.get(6)?;
                for n in no..=end {
                    occupied.entry(season).or_default().insert(n);
                }
                if end <= no {
                    // hash 归一（trim + 去空）只做一次，两张索引共用同一份值。
                    let content = hash
                        .as_deref()
                        .map(str::trim)
                        .filter(|h| !h.is_empty())
                        .map(str::to_string);
                    if let Some(h) = content.as_deref() {
                        hash_index
                            .entry((season, h.to_string()))
                            .or_insert((ep_id, item_id));
                    }
                    slot_index.entry((season, no)).or_insert(SlotEntry {
                        ep_id,
                        item_id,
                        has_file: file_path.as_deref().is_some_and(|p| !p.trim().is_empty()),
                    });
                }
                let next_slot = next.entry(season).or_insert(0);
                if end > *next_slot {
                    *next_slot = end;
                }
            }
            drop(rows);

            // 目标各季已有条目（去重**只**按 item_id）。
            let stmt = self
                .conn
                .prepare("SELECT season, item_id FROM media_episode WHERE series_id = ?1")
                .await?;
            let mut rows = stmt.query(params![target_id]).await?;
            let mut have: HashMap<i64, HashSet<i64>> = HashMap::new();
            while let Some(r) = rows.next().await? {
                have.entry(r.get(0)?).or_default().insert(r.get(1)?);
            }
            drop(rows);

            for ep in &src {
                let item_id = ep.item_id;
                let season = ep.season;
                let episode_no = ep.episode_no;
                if have.get(&season).is_some_and(|s| s.contains(&item_id)) {
                    report.skipped.push(MergeSkipped {
                        item_id,
                        title: ep.title.clone(),
                        season,
                        episode_no,
                    });
                    continue;
                }

                // ── ① 同一集判定（BUG-407 / BUG-408 / **BUG-702**）──
                //
                // 合并处置**全自动**，不存在手动「保留 / 删除」（用户 2026-10-23 裁定）。
                //
                // BUG-702（用户 2026-11-02）：「1~7 和 1~2 合并后出现了 1~9 列表，8、9 无法并入
                // 1、2 的不符合逻辑情况……**1 并入 1，而不是并入 8**」，并且明确
                // 「**不论 hash 是否相同**，永远不可能存在 8、9」。
                //
                // 旧实现只认 hash 一条判据 ⇒ 同集号但内容不同（同一集的另一清晰度 / 另一来源）
                // 被续编成 8、9 —— 那不是「两集」，是「同一集的两个版本」。判定改为两级：
                //
                // | 次序 | 判据 | 结论 |
                // | --- | --- | --- |
                // | ① | 两侧**都是单集**且**同季同集号** | 同一集 ⇒ 降为备用源（多源），**无条件** |
                // | ② | 否则内容 hash 相同（非空） | 同一份文件 ⇒ 也归并（跨集号，BUG-408） |
                // | ③ | 其余（合集区间、集号不同且 hash 也不同） | 各自保留、续编 |
                //
                // ①**不看 hash**：集号是用户可见的结构事实，两个 EP01 就是同一集，与
                // 「有没有算出 hash」「hash 是否相同」无关。用户 2026-10-23 的「没有 hash 就是
                // 没有文件，两边都是空，不存在合并」只约束**内容身份**，不能拿来推翻集号。
                //
                // ① 与 ② 不冲突：②处理「集号不同但文件相同」，①处理「集号相同」。
                let declared_end = ep.episode_no_end.filter(|e| *e >= episode_no);
                let src_hash = ep
                    .hash
                    .as_deref()
                    .map(str::trim)
                    .filter(|h| !h.is_empty());
                let src_has_file = ep
                    .file_path
                    .as_deref()
                    .is_some_and(|p| !p.trim().is_empty());
                let mut same_as: Option<(i64, i64)> = None;
                let mut dst_slot: Option<SlotEntry> = None;
                // ② 同一份文件（跨集号也归并，BUG-408）。
                if let Some(h) = src_hash {
                    if let Some(&(eid, iid)) = hash_index.get(&(season, h.to_string())) {
                        same_as = Some((eid, iid));
                    }
                }
                // ① 同一集号：结构事实优先，**无条件**（BUG-702）。
                if same_as.is_none() && declared_end.is_none() {
                    if let Some(slot) = slot_index.get(&(season, episode_no)) {
                        same_as = Some((slot.ep_id, slot.item_id));
                        dst_slot = Some(slot.clone());
                    }
                }

                if let Some((dst_ep, dst_item)) = same_as {
                    // 同一集：源条目**不占新集号**，降为该集的备用源（视频）或挂图（图片）。
                    // `dst_item == item_id` 只可能来自 hash 自映射（同一条记录），无操作。
                    //
                    // BUG-702：合并后这一集**必须能播**。目标主源没有文件、来源有 ⇒ 换主
                    // （否则列表显示「待处理」，而文件其实就在库里；用户点缓存还会按目标
                    // 的 ref 再下一遍）。图片没有「主源」概念，不换。
                    let promote = dst_item != item_id
                        && ep.kind.as_deref() == Some("video")
                        && src_has_file
                        && !dst_slot.as_ref().is_some_and(|s| s.has_file);
                    if dst_item != item_id && !promote {
                        match self
                            .merge_attach_same_episode(dst_ep, item_id, ep.kind.as_deref())
                            .await?
                        {
                            SameEpisodeAttach::Video => {
                                report.merged_same_episode += 1;
                                report.sources_attached += 1;
                            }
                            SameEpisodeAttach::Image | SameEpisodeAttach::Already => {
                                report.merged_same_episode += 1;
                            }
                            // `item_id` 已属别的集（全表 UNIQUE）—— 无法归并，如实回报，
                            // 绝不静默丢（BUG-103 判据：跳过必须可见）。
                            SameEpisodeAttach::Conflict => {
                                report.skipped.push(MergeSkipped {
                                    item_id,
                                    title: ep.title.clone(),
                                    season,
                                    episode_no,
                                });
                                continue;
                            }
                        }
                    }
                    // 该源分集自己挂的备用源 / 挂图一并搬到同一集（BUG-103 正修）。
                    self.merge_carry_children(ep.ep_id, dst_ep, &src_alt_videos, &src_alt_images)
                        .await?;
                    if promote {
                        // 顺序要紧：先搬完子项（上一行），再删源分集行腾出 `UNIQUE(item_id)`，
                        // 最后换主 —— 中途失败由外层事务整体回滚。
                        self.merge_promote_primary(dst_ep, dst_item, item_id, source_id)
                            .await?;
                        report.merged_same_episode += 1;
                        report.sources_attached += 1;
                    }
                    // BUG-126：合并是用户显式操作 ⇒ 清掉该内容的墓碑。
                    self.clear_episode_tombstones(target_id, &[item_id]).await?;
                    continue;
                }

                // ── 槽位分配（复用 `append_episodes_ranged` 规则）──
                //
                // 源条目声明的区间（`episode_no_end` 若为 NULL 视为单集）：
                //   - 完整空闲 → 落在声明位（合集区间保留 = BUG-056 主目标）；
                //   - 否则 → 回退到「最大终点之后」的下一空闲位，**保留声明宽度**——
                //     这样合集条目不会被打成单集（合集无法与单集归并：它占多槽）。
                //
                // 关键：`slot_end` 必须**与源一致**——源是单集就 NULL，源是合集
                // 才存 `Some(end)`，否则会把单集意外标成 `Some(slot)`（语义错误，
                // `get_series` / UI 会以为是合集）。
                let occupied_season = occupied.entry(season).or_default();
                let declared_free = (episode_no..=declared_end.unwrap_or(episode_no))
                    .all(|n| !occupied_season.contains(&n));
                let (slot, slot_end) = if declared_free {
                    (episode_no, declared_end)
                } else {
                    let base = next.get(&season).copied().unwrap_or(0) + 1;
                    let end = declared_end.map(|e| base + (e - episode_no));
                    (base, end)
                };

                // D22-A④（BUG-292）：`media_episode` 有 `UNIQUE(item_id)` —— 条目全局只属
                // 一集。源剧集里该条目的分集行**必须先撤**，否则目标 INSERT 会与它冲突
                // （合并语义不变：条目最终落在目标，源行本就要删，只是提前到插入之前）。
                self.conn
                    .execute(
                        "DELETE FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                        params![source_id, item_id],
                    )
                    .await?;
                // 刻意用纯 INSERT 而非 `add_episode`（后者带 ON CONFLICT DO UPDATE）：
                // 集号若算错，宁可撞唯一约束让整个事务回滚，也**绝不能静默覆盖**目标已有分集。
                //
                // BUG-189：`RETURNING id` 把「插入」与「取新 id」合成一条语句 —— 拿到
                // 新分集 id 才能把源分集的备用源 / 挂图重映射过去（BUG-103 正修）。
                let new_ep: i64 = {
                    let stmt = self
                        .conn
                        .prepare(
                            "INSERT INTO media_episode
                               (series_id, item_id, season, episode_no, episode_no_end,
                                origin_series_title, origin_episode_no)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                             RETURNING id",
                        )
                        .await?;
                    let mut rows = stmt
                        .query(params![
                            target_id,
                            item_id,
                            season,
                            slot,
                            slot_end,
                            source_title.clone(),
                            episode_no
                        ])
                        .await?;
                    match rows.next().await? {
                        Some(r) => r.get(0)?,
                        None => return Err(libsql::Error::QueryReturnedNoRows),
                    }
                };
                // BUG-103 正修：源分集挂的备用源 / 挂图跟着这一集走。
                self.merge_carry_children(ep.ep_id, new_ep, &src_alt_videos, &src_alt_images)
                    .await?;
                // BUG-126：合并是**用户显式**操作 → 清掉目标剧集上该内容的墓碑。
                // 否则用户刚并进来的内容仍被系统当作「已摘除」，后续自动路径会莫名跳过它。
                self.clear_episode_tombstones(target_id, &[item_id]).await?;
                report.added += 1;
                have.entry(season).or_default().insert(item_id);
                let occupied_season = occupied.entry(season).or_default();
                let final_end = slot_end.unwrap_or(slot);
                for n in slot..=final_end {
                    occupied_season.insert(n);
                }
                let next_slot = next.entry(season).or_insert(0);
                if final_end > *next_slot {
                    *next_slot = final_end;
                }
                // BUG-702：刚落下的**单集**要立刻进两张索引 —— 否则同一批里「后面那条与它
                // 同集号 / 同 hash」的源条目会看不见它，又续编出一份（多源合并只在同批内
                // 生效才算修好）。合集占多槽，仍按老纪律不入索引。
                if slot_end.is_none() {
                    slot_index
                        .entry((season, slot))
                        .or_insert(SlotEntry {
                            ep_id: new_ep,
                            item_id,
                            has_file: src_has_file,
                        });
                    if let Some(h) = src_hash {
                        hash_index
                            .entry((season, h.to_string()))
                            .or_insert((new_ep, item_id));
                    }
                }
            }

            // 标签并集（目标原有标签一律保留）。
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO media_series_tag (series_id, tag_id)
                     SELECT ?1, tag_id FROM media_series_tag WHERE series_id = ?2",
                    params![target_id, source_id],
                )
                .await?;

            // ── 元数据处置（BUG-408：取「有值侧」，全自动、无人工）──
            //
            // 标题 / 总介绍 / 封面 / 年份四类同一规则：**缺失侧不覆盖有值侧**。
            // 「缺失」在本仓有两种落法 —— NULL 与空串（用户清空 / 上游空 caption），
            // 故判据是 `TRIM(COALESCE(x,'')) = ''` 而不是裸 `IS NULL`；否则目标侧
            // 存着空串时，源侧那段真实介绍永远继承不过来（BUG-408 的「总介绍」一项）。
            //
            // 标题两边都有值时**保留目标的**：目标就是用户在合并对话框里显式选的
            // 「保留哪一条」，那一步才是标题的决策点，这里只补空。
            self.conn
                .execute(
                    "UPDATE media_series SET
                       title = CASE WHEN TRIM(COALESCE(title, '')) = ''
                                    THEN (SELECT title FROM media_series WHERE id = ?2)
                                    ELSE title END,
                       description = CASE WHEN TRIM(COALESCE(description, '')) = ''
                                           THEN NULLIF((SELECT description FROM media_series WHERE id = ?2), '')
                                           ELSE description END,
                       year        = COALESCE(year, (SELECT year FROM media_series WHERE id = ?2)),
                       poster      = CASE WHEN TRIM(COALESCE(poster, '')) = ''
                                           THEN NULLIF((SELECT poster FROM media_series WHERE id = ?2), '')
                                           ELSE poster END
                     WHERE id = ?1",
                    params![target_id, source_id],
                )
                .await?;

            // ── 清掉源分集上**没搬走**的备用源行，再删源分集 ──
            //
            // BUG-103：`media_episode_source.item_id` 是**全表 UNIQUE**（该表语义为
            // 「同一内容只属某一集」）。源分集行一删，挂在其 `episode_id` 上的备用源行
            // 就成了孤儿行，却仍然占着这个 `item_id` 名额 —— 此后该条目**永远无法再挂到
            // 任何分集**：`attach_episode_source` 的 `ON CONFLICT(episode_id, item_id)
            // DO NOTHING` 只覆盖组合约束，拦不住 `item_id` 的 UNIQUE，libsql 直接返回
            // `UNIQUE constraint failed: media_episode_source.item_id`（报错，不是静默失败）。
            //
            // BUG-103 **正修已落地**：能搬的都在上面的循环里 `merge_carry_children`
            // 改归属到目标分集了（`UPDATE episode_id`，不是插副本 —— 全表 UNIQUE 只允许
            // 搬家）。这里剩下的是**搬不动**的：目标侧已占着同一 `item_id`，或该行指向
            // 的分集本就没进循环（理论上不存在）。它们随源分集一起清掉，不留孤儿。
            //
            // 必须在同一 `BEGIN IMMEDIATE` 内、且在删 `media_episode` **之前**执行：
            // 分集行一旦删除就再也无法反查它挂过哪些备用源；失败则随既有 ROLLBACK 一起回滚。
            self.conn
                .execute(
                    "DELETE FROM media_episode_source
                      WHERE episode_id IN (SELECT id FROM media_episode WHERE series_id = ?1)",
                    params![source_id],
                )
                .await?;
            // 挂图同源：没搬走的随分集一起清（`media_episode_image` 主键是
            // `(episode_id, item_id)`，没有全表 UNIQUE，搬家用 `UPDATE OR IGNORE`）。
            self.conn
                .execute(
                    "DELETE FROM media_episode_image
                      WHERE episode_id IN (SELECT id FROM media_episode WHERE series_id = ?1)",
                    params![source_id],
                )
                .await?;

            // 删源（分集已搬走、标签已并走、分集挂的备用源行已清掉）。
            self.conn
                .execute(
                    "DELETE FROM media_episode WHERE series_id = ?1",
                    params![source_id],
                )
                .await?;
            self.conn
                .execute(
                    "DELETE FROM media_series_tag WHERE series_id = ?1",
                    params![source_id],
                )
                .await?;
            self.conn
                .execute("DELETE FROM media_series WHERE id = ?1", params![source_id])
                .await?;

            self.conn
                .execute(
                    "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                    params![now_secs(), target_id],
                )
                .await?;
            Ok(())
        }
        .await;

        // 调用方持有事务边界：成功交给上层 `COMMIT`，失败由上层 `ROLLBACK`。
        outcome.map(|()| report)
    }

    /// **在调用方事务内**把 `item_id` 归并到已存在的分集 `episode_id` 上（BUG-407 / BUG-408）。
    ///
    /// 合并遇到「两边是同一集」时，源条目**不得占新集号**，而要降为该集的多源之一：
    ///
    /// - **视频** → `media_episode_source`（播放来源，`attach_episode_source` 同一张表）；
    /// - **图片** → `media_episode_image`（浏览位挂图）—— 该表只认 video，图片没有
    ///   「播放来源」的概念，同集的第二张图天然属于该集的图集（BUG-168 结构）。
    ///
    /// 返回 [`SameEpisodeAttach`]，让调用方把「真并了 / 本来就有 / 并不了」如实计入报告。
    async fn merge_attach_same_episode(
        &self,
        episode_id: i64,
        item_id: i64,
        kind: Option<&str>,
    ) -> libsql::Result<SameEpisodeAttach> {
        if kind == Some("video") {
            // `item_id` 全表 UNIQUE：先查它是否已属别的集，避免直接撞约束把整个事务打回。
            if let Some(r) = self
                .row_opt(
                    "SELECT episode_id FROM media_episode_source WHERE item_id = ?1",
                    params![item_id],
                )
                .await?
            {
                let existing: i64 = r.get(0)?;
                return Ok(if existing == episode_id {
                    SameEpisodeAttach::Already
                } else {
                    SameEpisodeAttach::Conflict
                });
            }
            self.conn
                .execute(
                    "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                     VALUES (?1, ?2, ?3)",
                    params![episode_id, item_id, now_secs()],
                )
                .await?;
            return Ok(SameEpisodeAttach::Video);
        }
        // 图片（含未知 kind）：挂进该集的图集。`add_episode_image` 自带
        // `INSERT OR IGNORE`（主键 `(episode_id, item_id)`），幂等。
        let added = self.add_episode_image(episode_id, item_id).await?;
        Ok(if added {
            SameEpisodeAttach::Image
        } else {
            SameEpisodeAttach::Already
        })
    }

    /// **在调用方事务内**把同一集的主源换成 `src_item`（BUG-702）。
    ///
    /// 只在「目标主源没有文件、来源有文件」时调用 —— 合并**不能**把一集变成「待处理」：
    /// 文件明明就在库里，列表却显示要下载，用户点缓存还会按目标的 ref 再下一遍。
    ///
    /// 三步（顺序不可换）：
    /// 1. 删掉源剧集里该条目的分集行 —— `media_episode.item_id` 全表 UNIQUE，不腾出来就换不了主；
    /// 2. 原主条目降为该集的备用源（内容不丢，仍可切回）；
    /// 3. 主位换新。
    ///
    /// 中途失败由外层合并事务整体回滚。
    async fn merge_promote_primary(
        &self,
        dst_ep: i64,
        dst_item: i64,
        src_item: i64,
        source_id: i64,
    ) -> libsql::Result<()> {
        self.conn
            .execute(
                "DELETE FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![source_id, src_item],
            )
            .await?;
        self.conn
            .execute(
                "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(episode_id, item_id) DO NOTHING",
                params![dst_ep, dst_item, now_secs()],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE media_episode SET item_id = ?2 WHERE id = ?1",
                params![dst_ep, src_item],
            )
            .await?;
        Ok(())
    }

    /// **在调用方事务内**把源分集 `from_ep` 挂的备用源 / 挂图改归属到 `to_ep`（BUG-103 正修）。
    ///
    /// 为什么是 `UPDATE episode_id` 而不是「插副本再删旧行」：`media_episode_source.item_id`
    /// 是**全表 UNIQUE**，同一 `item_id` 在表里只允许存在一行 —— 插副本必然撞约束。
    /// 改归属既保住「同一内容只属一集」的不变量，又让内容真的跟着分集走（止血期是直接清掉，
    /// 用户视角里那些备用源凭空消失）。
    ///
    /// 搬不动的（目标集已有同一 `item_id`、或撞挂图主键）用 `OR IGNORE` 留下旧行，
    /// 随后随源分集一起被删 —— 不静默，也不破坏约束。
    async fn merge_carry_children(
        &self,
        from_ep: i64,
        to_ep: i64,
        videos: &HashMap<i64, Vec<i64>>,
        images: &HashMap<i64, Vec<(i64, i64)>>,
    ) -> libsql::Result<()> {
        if from_ep == to_ep {
            return Ok(());
        }
        if let Some(items) = videos.get(&from_ep) {
            for item_id in items {
                let moved = self
                    .conn
                    .execute(
                        "UPDATE OR IGNORE media_episode_source SET episode_id = ?1
                          WHERE episode_id = ?2 AND item_id = ?3",
                        params![to_ep, from_ep, *item_id],
                    )
                    .await?;
                // BUG-1120：新集号路径先 `DELETE` 源分集行腾 UNIQUE(item_id)，
                // `trg_media_episode_cleanup_sources` 随之把备用源连同清掉；此时
                // UPDATE 影响 0 行，必须按事务开始时读到的内存快照补插，否则
                // 用户视角就是「合并后来源凭空消失」。全表 UNIQUE 由 OR IGNORE 兜底。
                if moved == 0 {
                    self.conn
                        .execute(
                            "INSERT OR IGNORE INTO media_episode_source
                               (episode_id, item_id, created_at) VALUES (?1, ?2, ?3)",
                            params![to_ep, item_id, now_secs()],
                        )
                        .await?;
                }
            }
        }
        if let Some(items) = images.get(&from_ep) {
            for (item_id, sort_no) in items {
                let moved = self
                    .conn
                    .execute(
                        "UPDATE OR IGNORE media_episode_image SET episode_id = ?1
                          WHERE episode_id = ?2 AND item_id = ?3",
                        params![to_ep, from_ep, item_id],
                    )
                    .await?;
                // 同上：`trg_media_episode_image_cleanup_episode` 在删源分集时
                // 已清掉挂图行 ⇒ UPDATE 0 行，用快照按原 sort_no 补插。
                if moved == 0 {
                    self.conn
                        .execute(
                            "INSERT OR IGNORE INTO media_episode_image
                               (episode_id, item_id, sort_no, created_at)
                             VALUES (?1, ?2, ?3, ?4)",
                            params![to_ep, item_id, sort_no, now_secs()],
                        )
                        .await?;
                }
            }
        }
        Ok(())
    }

    /// 删除剧集行（分集 + 标签 + 剧集）。**低层结构删除**。
    ///
    /// ⚠️ 刻意**不碰墓碑**（BUG-126）：本方法也是**系统路径**的入口 —— 自动成剧在「重建出的
    /// 剧集一条都挂不上」时会回滚删掉它（`routes.rs` 的 `n == 0` 分支）。若在这里按
    /// `source_key` 清墓碑，回滚会把「用户摘除」的负向记录一并抹掉 → 下一次同步立刻复活，
    /// 等于没修。
    ///
    /// 带来源键的墓碑由**用户显式**删剧 [`Store::delete_series_explicit`] 清；无来源键的
    /// 墓碑由 `trg_media_series_cleanup_removed` 在删行时顺带清（手工剧集无重建路径）。
    pub async fn delete_series(&self, id: i64) -> libsql::Result<()> {
        self.conn
            .execute("DELETE FROM media_episode WHERE series_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_series_tag WHERE series_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_series WHERE id = ?1", params![id])
            .await?;
        Ok(())
    }

    /// **用户主动删剧**：删剧集行，并清掉这部剧的墓碑（两种形态：按 `series_id` 与按
    /// `source_key`）。语义：用户删的是「**这部剧**」，负向记录已完成使命。
    ///
    /// 与自动剪枝 [`Store::prune_empty_series`] 刻意区分：剪枝只清 `source_key IS NULL` 的
    /// 墓碑（见 `migrate` 触发器注释），**带键墓碑必须活过剪枝** —— 否则「删了又回来」。
    /// 这条走**用户显式**路径，把带键墓碑一并清掉才是对的。
    pub async fn delete_series_explicit(&self, id: i64) -> libsql::Result<()> {
        // 必须在删行**之前**读 `source_key` 与分集条目 id：删完就查不到了。
        let key = self.series_source_key(id).await?;
        // BUG-475 / BUG-1019：无论剧集自身有无 source_key，都按「每个分集条目的内容键」
        // `item:{item_id}` 写剧集级封禁。本地 / 导入 / 手工剧集（`source_key = NULL`）
        // 此前**无封禁**：进程重启后 monitor 重跑归档（`reconcile_unfiled_items` →
        // `file_items_into_series`）会把孤儿条目按 `item:{item_id}` 重新归集回一部剧
        // （「删了又回来，像病毒」；用户复报：删除后重开 APP 仍出现）。
        // `file_items_into_series` 的本地分支（key = `item:{item_id}`）落库前已查
        // `is_series_removed`，命中即放弃重建，底层 `media_item` 保持未归档态
        // （用户删剧语义优先）。带 source_key 的剧集（TG 自动成剧等）按原键封禁，
        // 这里额外按 `item:{id}` 补一道同样无害——其条目走非 item 键，永不命中。
        let item_ids = {
            let stmt = self
                .conn
                .prepare("SELECT item_id FROM media_episode WHERE series_id = ?1")
                .await?;
            let mut rows = stmt.query(params![id]).await?;
            let mut v = Vec::new();
            while let Some(r) = rows.next().await? {
                v.push(r.get::<i64>(0)?);
            }
            v
        };
        self.delete_series(id).await?;
        self.conn
            .execute(
                "DELETE FROM media_episode_removed WHERE series_id = ?1",
                params![id],
            )
            .await?;
        for iid in &item_ids {
            self.mark_series_removed(&format!("item:{iid}")).await?;
        }
        if let Some(k) = key {
            // 带 source_key 的剧集（TG 自动成剧等）按原键封禁，保持既有语义。
            self.mark_series_removed(&k).await?;
            self.conn
                .execute(
                    "DELETE FROM media_episode_removed
                      WHERE source_key IS NOT NULL AND source_key = ?1",
                    params![k],
                )
                .await?;
        }
        Ok(())
    }

/// 加入分集。同 (series, season, episode_no) 已存在则更新指向的条目。
    ///
    /// 不收标题：分集的标题永远等于它指向条目的标题（见 [`EpisodeView::title`]）。
    ///
    /// ⚠️ 这是**低层原语**，自带槽位 upsert 语义（BUG-129）—— 覆盖既有槽位时**不报错**。
    /// 只应由「已确认槽位可写」的调用方使用（如带 `overwrite` 确认的 REST 入口）；
    /// 任何面向用户的入口都必须**先**用 [`Store::episode_slot_occupant`] 查一次，
    /// 否则就会复现 BUG-129 的静默覆盖。
    ///
    /// 这是**用户显式**的单条加入入口 → 先清掉该内容的墓碑（BUG-126）。
    /// 清墓碑**不能**下沉到 `add_episode_ranged`：`append_episodes_ranged`（自动路径）
    /// 也走那里，下沉会让自动路径顺手把墓碑清掉，等于没修。
    pub async fn add_episode(
        &self,
        series_id: i64,
        item_id: i64,
        season: i64,
        episode_no: i64,
    ) -> libsql::Result<i64> {
        self.clear_episode_tombstones(series_id, &[item_id]).await?;
        self.add_episode_ranged(series_id, item_id, season, episode_no, None)
            .await
    }

    /// BUG-129：查 `(series_id, season, episode_no)` 槽位当前被谁占着（`None` = 空槽）。
    ///
    /// 给「按槽位写入」的入口用：先问占用者，再决定是写入、还是**覆盖**并告知占用者。
    ///
    /// 槽位恒唯一（`UNIQUE(series_id, season, episode_no)`，BUG-720 第三次复报已把约束补回）
    /// ⇒ 最多一行。仍保留 `ORDER BY id ASC LIMIT 1`：约束是结构保证，但**读取不该依赖**
    /// 「数据一定干净」这个假设（旧库在被收敛之前可能还有残留）。
    pub async fn episode_slot_occupant(
        &self,
        series_id: i64,
        season: i64,
        episode_no: i64,
    ) -> libsql::Result<Option<EpisodeSlotOccupant>> {
        let row = self
            .row_opt(
                "SELECT id, item_id FROM media_episode
                  WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3
                  ORDER BY id ASC LIMIT 1",
                params![series_id, season, episode_no],
            )
            .await?;
        match row {
            Some(r) => Ok(Some(EpisodeSlotOccupant {
                episode_id: r.get(0)?,
                item_id: r.get(1)?,
            })),
            None => Ok(None),
        }
    }

    /// 同 `add_episode`，但支持合集范围（BUG-039）：`episode_no_end` 记录该条目
    /// 占用槽位的终点（如 1-2 集合集：no=1, end=2）。NULL = 单集。
    ///
    /// ⚠️ 这是**低层原语**，**不查墓碑**（BUG-126）：调用方自行决定语义 ——
    /// 用户显式路径请走 `add_episode`（会清墓碑），自动路径请走
    /// `append_episodes_ranged`（会跳过墓碑）。
    pub async fn add_episode_ranged(
        &self,
        series_id: i64,
        item_id: i64,
        season: i64,
        episode_no: i64,
        episode_no_end: Option<i64>,
    ) -> libsql::Result<i64> {
        let end = episode_no_end.filter(|e| *e > episode_no);
        /*
         * BUG-720（第三次复报）：槽位唯一约束回来了（`UNIQUE(series_id, season, episode_no)`），
         * 于是 `ON CONFLICT(...) DO UPDATE` 的冲突目标重新合法 —— 恢复成一条 upsert。
         *
         * 语义没变（这是自动路径的幂等基础）：同槽已有行 ⇒ 更新那一行，没有才插入。
         * 上一版因为拆了约束而改成「先查 MIN(id) 再分两步」，那只是绕开编译器/运行时的
         * 「没有匹配的唯一索引」报错，现在不需要了；两段式还有个副作用 ——
         * 查到与写入之间不是原子的。
         */
        self.conn
            .execute(
                "INSERT INTO media_episode (series_id, item_id, season, episode_no, episode_no_end)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(series_id, season, episode_no, episode_part) DO UPDATE SET
                     item_id        = excluded.item_id,
                     episode_no_end = excluded.episode_no_end",
                params![series_id, item_id, season, episode_no, end],
            )
            .await?;
        // 归属变更需刷新剧集时间戳，保证列表按最近整理排序。
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                params![now_secs(), series_id],
            )
            .await?;
        // 按**条目**回查（`media_episode.item_id` 全表唯一，见
        // `idx_media_episode_item_unique`）：按槽位回查在「一集多源」下会取到别人的行。
        let row = self
            .row_opt(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![item_id],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 把多条内容按当前顺序批量追加为同一季的连续集号。
    ///
    /// 这是**用户显式**的「加入剧集」入口 → 先清掉这些内容的墓碑再追加（BUG-126）。
    ///
    /// 自动路径（同组重新缓存 / 自动成剧 / 同步重建）**直接调**
    /// [`Store::append_episodes_ranged`]，不经这里 —— 所以那条路上的墓碑仍然生效，
    /// 这正是本条要拦的「删了又回来」。
    pub async fn append_episodes(
        &self,
        series_id: i64,
        season: i64,
        item_ids: &[i64],
    ) -> libsql::Result<i64> {
        self.clear_episode_tombstones(series_id, item_ids).await?;
        let items: Vec<(i64, Option<(i64, i64)>)> =
            item_ids.iter().map(|id| (*id, None)).collect();
        self.append_episodes_ranged(series_id, season, &items).await
    }

    /// 已被**任何**分集认领的条目 id 子集（D22-A④ 的全局不变量：一个条目全局只属一集）。
    ///
    /// 与 `season_item_ids` 的区别：后者只覆盖本剧集本季（`UNIQUE(series_id,season,episode_no)`
    /// 的粒度），本函数覆盖**全库**。`media_episode UNIQUE(item_id)` 落地后，跨剧集 / 跨季的
    /// 重复追加不再表现为「多一条分集」，而是唯一约束报错 —— 用本查询把它降级为**跳过**，
    /// 与既有的季内幂等去重同一语义（自动路径不因重复缓存而报错）。
    ///
    /// BUG-596 P2：**备用源也算已归属**。同一份内容被并成一集多源后，那个条目不在
    /// `media_episode` 里；只看这一张表会让「重新缓存同一批消息」把它当成新条目再追加
    /// 一集（实测表现为「重跑一次多一集」），正是 BUG-304 那个教训的同型错误。
    pub(crate) async fn claimed_item_ids(&self, item_ids: &[i64]) -> libsql::Result<HashSet<i64>> {
        if item_ids.is_empty() {
            return Ok(HashSet::new());
        }
        let placeholders = item_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT item_id FROM media_episode WHERE item_id IN ({placeholders})
             UNION
             SELECT item_id FROM media_episode_source WHERE item_id IN ({placeholders})"
        );
        let params: Vec<libsql::Value> = item_ids
            .iter()
            .chain(item_ids.iter())
            .map(|i| (*i).into())
            .collect();
        let mut rows = self.conn.query(&sql, params).await?;
        let mut out = HashSet::new();
        while let Some(r) = rows.next().await? {
            out.insert(r.get::<i64>(0)?);
        }
        Ok(out)
    }

    /// 带范围的批量追加（BUG-039）：每个条目可声明占用区间 `(item_id, Some(end))`，
    /// 未声明视为单集。槽位分配规则：
    ///   - 已声明区间的条目：区间不与任何已占/本轮已分配区间重叠 → 落在声明位；
    ///     否则回退到「最大终点之后」的下一个空闲位（只占用其声明宽度）。
    ///   - 未声明条目：依次排到最大终点之后。
    /// `COALESCE(episode_no_end, episode_no)` 让合集的终点参与「下一个可用位」计算，
    /// 避免 1-2 集合集之后把下一集编成 2（与合集第二集撞位）。
    ///
    /// ⚠️ 这是**自动路径的内核**：命中墓碑（BUG-126）的候选条目一律跳过。用户显式加入
    /// 请走 `append_episodes` / `add_episode`，那两条路会先清墓碑。
    pub async fn append_episodes_ranged(
        &self,
        series_id: i64,
        season: i64,
        items: &[(i64, Option<(i64, i64)>)],
    ) -> libsql::Result<i64> {
        // 占用快照：已占槽位的每一个号（含合集展开的中间号），声明区间的
        // 落位判定与「下一个可用位」都以它为准。
        let stmt = self
            .conn
            .prepare(
                "SELECT episode_no, COALESCE(episode_no_end, episode_no) FROM media_episode
                  WHERE series_id = ?1 AND season = ?2",
            )
            .await?;
        let mut rows = stmt.query(params![series_id, season]).await?;
        let mut occupied: HashSet<i64> = HashSet::new();
        let mut next: i64 = 0;
        while let Some(r) = rows.next().await? {
            let no: i64 = r.get(0)?;
            let end: i64 = r.get(1)?;
            for n in no..=end {
                occupied.insert(n);
            }
            next = next.max(end);
        }
        // 幂等（BUG-031）：同一**季**内跳过已收录条目 —— 重复缓存/重复入队不会把同一条目
        // 编成两集（此前会重复 add_episode，剧集里出现重复分集）。
        //
        // D22-A④ 起再加**全局**去重：`media_episode UNIQUE(item_id)` 规定一个条目全局只属
        // 一集，跨剧集/跨季的重复追加不再「多一条分集」而是唯一约束报错 —— 故用
        // `claimed_item_ids` 把它降级为跳过（与季内幂等同语义）。
        let have = self.season_item_ids(series_id, season).await?;
        let ids: Vec<i64> = items.iter().map(|(id, _)| *id).collect();
        let claimed = self.claimed_item_ids(&ids).await?;
        // BUG-126：用户摘除过的内容不得被**自动路径**重新编回（否则表现为「删了又回来」）。
        // 按剧集一次取回墓碑集合，避免在候选循环里逐条查库。
        let removed = self.removed_item_ids(series_id).await?;
        let mut added = 0;
        for (id, range) in items {
            if have.contains(id) || claimed.contains(id) {
                continue;
            }
            // 墓碑只拦**自动路径**：本函数是自动成剧 / 同组重新缓存的内核。用户显式加入走
            // `append_episodes`（先清墓碑）或 `add_episode`，不会走到这里被拦。
            if removed.contains(id) {
                continue;
            }
            // BUG-867：单集声明区间（s == e，自动路径经 BUG-205 恒为单集）撞已占号
            // ⇒ 并入该集备用源（`attach_episode_source`），不再退尾部累加 ——
            // 「落位撞上已有集号 ⇒ 并入主源/次源，不存在覆盖」（用户裁定，BUG-766 §澄清）。
            // `episode_id_of_no` 查不到（号落在合集区间内等）或多集区间（s < e，合集
            // 无法并入单集）⇒ 保持下方尾部回退（保留声明宽度，合集不会被打成单集）。
            if let Some((s, e)) = range {
                if s == e && occupied.contains(&s) {
                    if let Ok(Some(ep_id)) = self.episode_id_of_no(series_id, season, *s).await {
                        if self.attach_episode_source(ep_id, *id).await.is_ok() {
                            // BUG-1393：撞号并入后立即自动选主。若占位主条目是附带内容
                            // （pt/pv/...）而并入的是 main 正片 ⇒ 升主，原附带内容降备用；
                            // 否则 verdict/height 择优，相等不切（BUG-1350）。
                            // locked=1 由底层短路，尊重人工锁定。
                            let _ = self.auto_pick_primary(ep_id).await;
                            continue;
                        }
                    }
                }
            }
            // 声明区间完整空闲才落声明位；否则回退到最大终点之后的下一空闲带
            // （保留声明宽度，合集不会被打成单集）。
            let (no, end_no) = match range {
                Some((s, e)) if s <= e && !((*s..=*e).any(|n| occupied.contains(&n))) => (*s, Some(*e)),
                Some((s, e)) if s <= e => {
                    let start = next + 1;
                    (start, Some(start + (e - s)))
                }
                _ => (next + 1, None),
            };
            self.add_episode_ranged(series_id, *id, season, no, end_no)
                .await?;
            for n in no..=end_no.unwrap_or(no) {
                occupied.insert(n);
            }
            next = next.max(end_no.unwrap_or(no));
            added += 1;
        }
        Ok(added)
    }

    /// 把条目挂为某集的**备用来源**（BUG-039 冲突1：同一集有多个缓存来源）。
    /// 槽位语义 = 位置，主条目只有一个；多出来的来源挂备用，不挤占位置。
    /// 幂等：已是备用源或已是主条目则不动。返回是否新挂。
    ///
    /// 这是**用户显式**操作 → 清掉该内容的墓碑（BUG-126）。
    pub async fn attach_episode_source(&self, episode_id: i64, item_id: i64) -> libsql::Result<bool> {
        let row = self
            .row_opt(
                "SELECT item_id, series_id FROM media_episode WHERE id = ?1",
                params![episode_id],
            )
            .await?;
        let (primary, series_id): (Option<i64>, Option<i64>) = match row {
            Some(r) => (Some(r.get::<i64>(0)?), Some(r.get::<i64>(1)?)),
            None => (None, None),
        };
        // 清墓碑放在幂等早退**之前**：条目已是该集主条目时同样要清，否则会留下一条
        // 「系统仍认为它被摘除」的陈旧墓碑，日后自动路径会莫名跳过它。
        if let Some(sid) = series_id {
            self.clear_episode_tombstones(sid, &[item_id]).await?;
        }
        if primary == Some(item_id) {
            return Ok(false);
        }
        let changed = self
            .conn
            .execute(
                "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(episode_id, item_id) DO NOTHING",
                params![episode_id, item_id, now_secs()],
            )
            .await?;
        Ok(changed > 0)
    }

    /// BUG-596 P2：同剧集内按**内容身份**找「已经是同一份内容」的那一集。
    ///
    /// 只认 `media_item.content_hash` —— **不看**标题、文件名、集号：同一部剧里
    /// 两个相册各发一遍同一个文件，名字必然不同，但内容只有一个（实测跨剧重复
    /// 30 组，另有 1 组「同名不同内容」必须仍判成两集）。
    /// 任一侧 hash 为空则判不了（`= NULL` 恒假）⇒ 返回 `None`，留给下载完成钩子重判。
    pub async fn episode_with_same_content_hash(
        &self,
        series_id: i64,
        item_id: i64,
    ) -> libsql::Result<Option<i64>> {
        let row = self
            .row_opt(
                "SELECT e.id
                   FROM media_episode e
                   JOIN media_item other ON other.id = e.item_id
                  WHERE e.series_id = ?1
                    AND e.item_id <> ?2
                    AND other.content_hash IS NOT NULL
                    AND other.content_hash = (SELECT content_hash FROM media_item WHERE id = ?2)
                  ORDER BY e.season, e.episode_no
                  LIMIT 1",
                params![series_id, item_id],
            )
            .await?;
        match row {
            Some(r) => Ok(Some(r.get(0)?)),
            None => Ok(None),
        }
    }

    /// 全库按**内容身份**（`content_hash`）找归属目标 —— 本剧版
    /// [`Self::episode_with_same_content_hash`] 的跨剧集形态（BUG-810）。
    ///
    /// BUG-810 的实锤：转码产物重新入库时键退化成 `item:{id}`（不在任何任务里）
    /// ⇒ 自建垃圾剧；随后本剧版 hash 归并**只在新剧内查**，永远查不到正剧里那份
    /// 同 hash 的集（生产库实例：「为母则淫第7集（转换）」的 hash 与正剧 EP07
    /// 主条目逐字节相同，却自成一剧）。归并判据是「同一份内容」（BUG-596 P2：
    /// 与名字、与剧集无关），因此目标必须**全库**找：
    ///   - 主源（`media_episode`）之外，备用源（`media_episode_source`）也算
    ///     已归属 —— 与 `claimed_item_ids`（BUG-596 P2）同一口径；
    ///   - 自动剧（`source_key IS NOT NULL`）优先于 `item:{id}` 退化剧，
    ///     保证两个转换产物互为同 hash 时目标偏向正常剧集。
    /// 自身 hash 未算（NULL）⇒ 无匹配，走正常占位（调用方语义）。
    pub async fn episode_with_same_content_hash_anywhere(
        &self,
        item_id: i64,
    ) -> libsql::Result<Option<i64>> {
        let row = self
            .row_opt(
                "SELECT target FROM (
                    SELECT e.id AS target, (s.source_key IS NOT NULL) AS auto_src, e.id AS ord
                      FROM media_episode e
                      JOIN media_item other ON other.id = e.item_id
                      JOIN media_series s ON s.id = e.series_id
                     WHERE e.item_id <> ?1
                       AND other.content_hash IS NOT NULL
                       AND other.content_hash = (SELECT content_hash FROM media_item WHERE id = ?1)
                    UNION ALL
                    SELECT es.episode_id AS target, (s.source_key IS NOT NULL) AS auto_src,
                           es.episode_id AS ord
                      FROM media_episode_source es
                      JOIN media_item other ON other.id = es.item_id
                      JOIN media_episode e ON e.id = es.episode_id
                      JOIN media_series s ON s.id = e.series_id
                     WHERE es.item_id <> ?1
                       AND other.content_hash IS NOT NULL
                       AND other.content_hash = (SELECT content_hash FROM media_item WHERE id = ?1)
                 )
                 ORDER BY auto_src DESC, ord ASC
                 LIMIT 1",
                params![item_id],
            )
            .await?;
        match row {
            Some(r) => Ok(Some(r.get(0)?)),
            None => Ok(None),
        }
    }

    /// 该条目是否已被**任何**一张认领表收下（分集 / 备用源 / 挂图）。
    ///
    /// 与 `ZERO_CLAIM_SQL` 同一口径 —— BUG-304 的教训：只看 `media_episode` 会把
    /// 备用源与挂图误判成「没有归属」。
    pub async fn item_is_claimed(&self, item_id: i64) -> libsql::Result<bool> {
        let n: i64 = self
            .count_one(
                "SELECT (SELECT COUNT(*) FROM media_episode WHERE item_id = ?1)
                      + (SELECT COUNT(*) FROM media_episode_source WHERE item_id = ?1)
                      + (SELECT COUNT(*) FROM media_episode_image WHERE item_id = ?1)
                      + (SELECT COUNT(*) FROM media_series_image WHERE item_id = ?1)",
                params![item_id],
            )
            .await?;
        Ok(n > 0)
    }

    /// BUG-1051：显式编号任务的**非破坏性**同 hash 收敛。
    ///
    /// 与 `merge_duplicate_episode_by_hash` 的本质区别：只把本条目挂成目标集的备用源，
    /// **不删原集、不重排集号**。无同 hash / 判不了 ⇒ 什么都不做（哈希不同不静默并入）。
    pub async fn attach_same_hash_as_source_only(
        &self,
        item_id: i64,
    ) -> libsql::Result<Option<i64>> {
        let Some(target) = self.episode_with_same_content_hash_anywhere(item_id).await? else {
            return Ok(None);
        };
        let already: i64 = self
            .count_one(
                "SELECT (SELECT COUNT(*) FROM media_episode_source
                           WHERE episode_id = ?1 AND item_id = ?2)
                       + (SELECT COUNT(*) FROM media_episode
                           WHERE id = ?1 AND item_id = ?2)",
                params![target, item_id],
            )
            .await?;
        if already > 0 {
            return Ok(Some(target));
        }
        self.attach_episode_source(target, item_id).await?;
        Ok(Some(target))
    }

    /// BUG-596 P2：把 `item_id` 自己那一集并进「同内容」的那一集 —— 后到者降为备用源。
    ///
    /// 下载完成钩子调用（入库那一刻 hash 往往还不知道，只能按消息身份先占位）。
    /// 步骤与 `merge_series` 同源：本条目挂成目标集的备用源 → 原集的备用源/挂图改挂
    /// → 删掉自己那一集 → 同季后继集号整体 -1（不留 S1E1/S1E3 这种断层）。
    ///
    /// **不写墓碑**（BUG-126 反向）：并集不是用户摘除；写墓碑会让自动路径日后跳过这份内容。
    ///
    /// 返回被并到的集 id；无可并对象 / 判不了 / 已同集 ⇒ `None`。
    pub async fn merge_duplicate_episode_by_hash(
        &self,
        item_id: i64,
    ) -> libsql::Result<Option<i64>> {
        let Some(r) = self
            .row_opt(
                "SELECT id, series_id, season, episode_no FROM media_episode WHERE item_id = ?1",
                params![item_id],
            )
            .await?
        else {
            return Ok(None);
        };
        let own_ep: i64 = r.get(0)?;
        let series_id: i64 = r.get(1)?;
        let season: i64 = r.get(2)?;
        let no: i64 = r.get(3)?;
        // BUG-810：目标**全库**找，不限本剧 —— 典型场景是条目此前被 `item:{id}`
        // 退化键归进了垃圾剧（转码产物重新入库），正确的那份同 hash 内容在**另一部
        // 正常剧**里；本剧版永远查不到，垃圾剧里的重复集永不收敛。
        let Some(target) = self
            .episode_with_same_content_hash_anywhere(item_id)
            .await?
        else {
            return Ok(None);
        };
        if target == own_ep {
            return Ok(None);
        }
        let cross_series = {
            let row = self
                .row_opt(
                    "SELECT series_id FROM media_episode WHERE id = ?1",
                    params![target],
                )
                .await?;
            match row {
                Some(r) => r.get::<i64>(0)? != series_id,
                None => false,
            }
        };
        // 先挂再删：任何时刻这份内容都有归属（删了再挂失败就会凭空消失一条）。
        self.attach_episode_source(target, item_id).await?;
        // 原集上的备用源 / 挂图改挂目标集；搬不动的（目标已有同一 item）留在原集，
        // 随原集一起被 `trg_media_episode_cleanup_sources` 清掉 —— 不静默、也不破坏约束。
        self.conn
            .execute(
                "UPDATE OR IGNORE media_episode_source SET episode_id = ?1 WHERE episode_id = ?2",
                params![target, own_ep],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE OR IGNORE media_episode_image SET episode_id = ?1 WHERE episode_id = ?2",
                params![target, own_ep],
            )
            .await?;
        self.conn
            .execute("DELETE FROM media_episode WHERE id = ?1", params![own_ep])
            .await?;
        self.conn
            .execute(
                "UPDATE media_episode SET episode_no = episode_no - 1
                  WHERE series_id = ?1 AND season = ?2 AND episode_no > ?3",
                params![series_id, season, no],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?2 WHERE id = ?1",
                params![series_id, now_secs()],
            )
            .await?;
        // BUG-810：跨剧归并后原剧可能被搬空 —— 自动剧（source_key IS NOT NULL）
        // 且已无分集 ⇒ 删除空壳（与 converge_duplicate_episode_claims 的清理判据
        // 一致：0 分集即删）；手工剧即便空着也不动。
        if cross_series {
            let empty_auto: Option<i64> = {
                let row = self
                    .row_opt(
                        "SELECT s.id FROM media_series s
                          WHERE s.id = ?1 AND s.source_key IS NOT NULL
                            AND NOT EXISTS (SELECT 1 FROM media_episode WHERE series_id = s.id)",
                        params![series_id],
                    )
                    .await?;
                match row {
                    Some(r) => Some(r.get(0)?),
                    None => None,
                }
            };
            if let Some(empty_sid) = empty_auto {
                tracing::info!(
                    "BUG-810 series {empty_sid} emptied by cross-series hash merge; removing shell"
                );
                let _ = self.delete_series(empty_sid).await;
            }
        }
        Ok(Some(target))
    }

    /// 主备切换：`item_id` 必须已是该集的备用源；原主条目降级为备用源。
    pub async fn switch_episode_source(&self, episode_id: i64, item_id: i64) -> libsql::Result<()> {
        let primary: i64 = match self
            .row_opt(
                "SELECT item_id FROM media_episode WHERE id = ?1",
                params![episode_id],
            )
            .await?
        {
            Some(r) => r.get(0)?,
            None => return Err(libsql::Error::QueryReturnedNoRows),
        };
        if primary == item_id {
            return Ok(());
        }
        // 事务语义：清主条目的旧挂位 + 删新主的备用行 + 主条目转备用 + 主位换新
        // —— 四步同一事务，中途失败不能出现「两个主」或「主条目既不在主位也不在备用」。
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let res = async {
            // BUG-1067：`media_episode_source.item_id` 是**全表 UNIQUE**（见建表处
            // `item_id INTEGER NOT NULL UNIQUE`），同内容全库只允许一行。原主条目若在
            // 脏数据下已被挂到别集，下面的 INSERT 会撞
            // `UNIQUE constraint failed: media_episode_source.item_id` ⇒ 整笔回滚，
            // 用户视角就是「点切为主版本没反应」。先清掉它的**全部**旧挂位再挂本集；
            // `ON CONFLICT(episode_id,item_id)` 只覆盖复合键，兜不住单列 UNIQUE。
            self.conn
                .execute(
                    "DELETE FROM media_episode_source WHERE item_id = ?1",
                    params![primary],
                )
                .await?;
            self.conn
                .execute(
                    "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                    params![episode_id, item_id],
                )
                .await?;
            self.conn
                .execute(
                    "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                     VALUES (?1, ?2, ?3)",
                    params![episode_id, primary, now_secs()],
                )
                .await?;
            // BUG-1350：用户显式切主 = 最高优先级；同事务落锁，自动选主整体短路。
            // 原主仍在备用源表，随时可再切回（留痕可撤销）。
            self.conn
                .execute(
                    "UPDATE media_episode SET item_id = ?2, primary_locked = 1 WHERE id = ?1",
                    params![episode_id, item_id],
                )
                .await?;
            Ok::<(), libsql::Error>(())
        }
        .await;
        match res {
            // BUG-275：回滚必须 `.await` —— `execute` 返回 Future，不 poll 就不执行；
            // 原写法（map_err 同步闭包里无 await 的 ROLLBACK）等于从未回滚，
            // 失败后 `BEGIN IMMEDIATE` 的写事务悬挂持锁。改写为可 await 的
            // match 分支，语义与 :2560/:2628 的正确先例对齐；成功路径不变。
            Ok(()) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(()),
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 摘除备用源（只删关联行；条目本身保留在资料库，可再次挂到别集或当散片）。
    pub async fn detach_episode_source(&self, episode_id: i64, item_id: i64) -> libsql::Result<()> {
        let changed = self
            .conn
            .execute(
                "DELETE FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                params![episode_id, item_id],
            )
            .await?;
        // BUG-1350：摘到备用源表为空，人工锁失去可撤销对象 ⇒ 复位，自动选主恢复。
        if changed > 0 {
            let remaining: i64 = match self
                .row_opt(
                    "SELECT COUNT(*) AS n FROM media_episode_source WHERE episode_id = ?1",
                    params![episode_id],
                )
                .await?
            {
                Some(r) => r.get(0)?,
                None => 0,
            };
            if remaining == 0 {
                self.conn
                    .execute(
                        "UPDATE media_episode SET primary_locked = 0 WHERE id = ?1",
                        params![episode_id],
                    )
                    .await?;
            }
        }
        Ok(())
    }

    /// BUG-1087：`item_id` 是否还被任何集引用（主源 `media_episode.item_id` 或
    /// 备用源 `media_episode_source.item_id`）。摘除本地字节前必须确认归零，
    /// 否则删掉一个仍挂在别集的条目会制造死链（D24-A 引用纪律）。
    pub async fn item_episode_ref_count(&self, item_id: i64) -> libsql::Result<i64> {
        let n = self
            .row_opt(
                "SELECT (SELECT COUNT(*) FROM media_episode WHERE item_id = ?1) \
                       + (SELECT COUNT(*) FROM media_episode_source WHERE item_id = ?1) AS n",
                params![item_id],
            )
            .await?;
        Ok(n
            .and_then(|r| r.get::<i64>(0).ok())
            .unwrap_or(0))
    }

    // ── 集级图片挂载（BUG-168）─────────────────────────────────────────

    /// 挂载一批图片到某集（**replace-all** 语义，BUG-168）：事务内先清旧挂图，
    /// 再按数组顺序重写，`sort_no` = 有效下标（重复 id 只落一条，主键兜底）。
    /// 条目合法性（存在 + kind='photo'）由路由层校验并给可读的 404/422；
    /// 触发器 `trg_media_episode_image_photo_only_ins` 拦住一切绕过路由的写路径。
    /// 返回实际挂上的张数。
    pub async fn attach_episode_images(
        &self,
        episode_id: i64,
        item_ids: &[i64],
    ) -> libsql::Result<u64> {
        // BUG-1170：重归挂图撞上另一连接（daemon ↔ orig-tg）的写锁时整事务重放；
        // 成功路径一次返回，非锁错误不重试。
        Self::retry_busy("attach-images", || {
            Box::pin(self.attach_episode_images_once(episode_id, item_ids))
        })
        .await
    }

    async fn attach_episode_images_once(
        &self,
        episode_id: i64,
        item_ids: &[i64],
    ) -> libsql::Result<u64> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let res: libsql::Result<u64> = async {
            self.conn
                .execute(
                    "DELETE FROM media_episode_image WHERE episode_id = ?1",
                    params![episode_id],
                )
                .await?;
            let mut n: u64 = 0;
            let mut seen = HashSet::new();
            for item_id in item_ids {
                if !seen.insert(*item_id) {
                    continue; // 同一批里的重复 id：去重保序，sort_no 不断号
                }
                n += self
                    .conn
                    .execute(
                        "INSERT INTO media_episode_image (episode_id, item_id, sort_no, created_at)
                         VALUES (?1, ?2, ?3, ?4)",
                        params![episode_id, item_id, seen.len() as i64 - 1, now_secs()],
                    )
                    .await?;
            }
            Ok(n)
        }
        .await;
        match res {
            // BUG-275：同 switch_episode_source —— ROLLBACK 必须 `.await`，
            // 否则 Future 从未 poll、事务悬挂持锁。成功路径（返回 n）不变。
            Ok(n) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(n),
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 单张挂图（幂等 insert-or-ignore）——**自动入库路径**专用（BUG-168）：
    /// 不得清掉用户已挂的图，`sort_no` 续接到现有末尾。返回是否新挂。
    pub async fn add_episode_image(&self, episode_id: i64, item_id: i64) -> libsql::Result<bool> {
        let n = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO media_episode_image
                     (episode_id, item_id, sort_no, created_at)
                 VALUES (?1, ?2,
                         (SELECT COALESCE(MAX(sort_no), -1) + 1 FROM media_episode_image
                           WHERE episode_id = ?1),
                         ?3)",
                params![episode_id, item_id, now_secs()],
            )
            .await?;
        Ok(n > 0)
    }

    /// 摘除一张挂图（只删关联行；条目保留在资料库）。返回是否确有摘除
    /// （未挂过 = false，幂等；调用方如实回报 `removed:0`，不伪装成功）。
    pub async fn detach_episode_image(&self, episode_id: i64, item_id: i64) -> libsql::Result<bool> {
        let n = self
            .conn
            .execute(
                "DELETE FROM media_episode_image WHERE episode_id = ?1 AND item_id = ?2",
                params![episode_id, item_id],
            )
            .await?;
        Ok(n > 0)
    }

    /// 某集的挂图列表（按 sort_no；join 条目带出路径/封面/字节供前端渲染）。
    pub async fn list_episode_images(
        &self,
        episode_id: i64,
    ) -> libsql::Result<Vec<EpisodeImageMeta>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT m.item_id, i.file_path, i.poster, i.size, i.album_group
                   FROM media_episode_image m
                   LEFT JOIN media_item i ON i.id = m.item_id
                  WHERE m.episode_id = ?1
                  ORDER BY m.sort_no ASC, m.item_id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![episode_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(EpisodeImageMeta {
                item_id: r.get(0)?,
                path: r.get(1)?,
                poster: r.get(2)?,
                bytes: r.get(3)?,
                album_group: r.get(4)?,
            });
        }
        Ok(out)
    }

    /// 剧级挂图（BUG-1051，幂等 insert-or-ignore）：无目标集的图片入剧但不入集。
    /// 已挂到任一集的分集图不得重复写进这里（由调用方保证）。
    pub async fn add_series_image(&self, series_id: i64, item_id: i64) -> libsql::Result<bool> {
        let n = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO media_series_image
                     (series_id, item_id, sort_no, created_at)
                 VALUES (?1, ?2,
                         (SELECT COALESCE(MAX(sort_no), -1) + 1 FROM media_series_image
                           WHERE series_id = ?1),
                         ?3)",
                params![series_id, item_id, now_secs()],
            )
            .await?;
        Ok(n > 0)
    }

    /// 某剧的剧级挂图列表（按 sort_no；与集级挂图同构的读模型）。
    pub async fn list_series_unassigned_images(
        &self,
        series_id: i64,
    ) -> libsql::Result<Vec<EpisodeImageMeta>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT m.item_id, i.file_path, i.poster, i.size, i.album_group
                   FROM media_series_image m
                   LEFT JOIN media_item i ON i.id = m.item_id
                  WHERE m.series_id = ?1
                  ORDER BY m.sort_no ASC, m.item_id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![series_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(EpisodeImageMeta {
                item_id: r.get(0)?,
                path: r.get(1)?,
                poster: r.get(2)?,
                bytes: r.get(3)?,
                album_group: r.get(4)?,
            });
        }
        Ok(out)
    }

    /// 某集的**统一挂载读模型**（D1=B 第一步）。
    ///
    /// 把 M1（`media_episode.item_id`，主条目）/ M2（`media_episode_source`，备用源）/
    /// M5（`media_episode_image`，挂图）合成**一个**有序列表，每项带 `role`。
    ///
    /// - **纯只读**：UNION 现有三张表，**不搬迁任何行、不碰任何写路径** —— 每步可停。
    /// - `role` 枚举含 `segment`（片段）但**本步不产出行**：片段表尚未落地，
    ///   占位是为了让第二步落地片段时**前端无需再改一次**。
    /// - 排序：`main` → `alternate`（`created_at, id`）→ `image`（`sort_no, item_id`）。
    ///   同一集内 `main` 至多一行，故列表稳定可复现。
    pub async fn list_episode_bindings(
        &self,
        episode_id: i64,
    ) -> libsql::Result<Vec<EpisodeBinding>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT b.item_id, b.role, b.seq,
                        i.title, i.kind, i.source, i.ref, i.poster, i.duration
                   FROM (
                         SELECT item_id, 'main' AS role, 0 AS seq, 0 AS ord, 0 AS tie
                           FROM media_episode WHERE id = ?1
                         UNION ALL
                         SELECT item_id, 'alternate', 0, 1, created_at
                           FROM media_episode_source WHERE episode_id = ?1
                         UNION ALL
                         SELECT item_id, 'image', sort_no, 2, sort_no
                           FROM media_episode_image WHERE episode_id = ?1
                        ) b
                   LEFT JOIN media_item i ON i.id = b.item_id
                  ORDER BY b.ord ASC, b.tie ASC, b.item_id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![episode_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(EpisodeBinding {
                item_id: r.get(0)?,
                role: r.get(1)?,
                seq: r.get(2)?,
                title: r.get(3)?,
                kind: r.get(4)?,
                source: r.get(5)?,
                reference: r.get(6)?,
                poster: r.get(7)?,
                duration: r.get(8)?,
            });
        }
        Ok(out)
    }

    /// BUG-1077：某条目作为**主条目**所在的分集 id（全库唯一，见
    /// `idx_media_episode_item_unique`）。转码完成挂源用：产物必须挂回源条目所在的那一集，
    /// 而不是自成一剧 —— 用户才能在原视频详情的源列表里看到它。备用源/图片身份不算。
    pub async fn main_episode_id_of_item(&self, item_id: i64) -> libsql::Result<Option<i64>> {
        self.row_opt(
            "SELECT id FROM media_episode WHERE item_id = ?1 LIMIT 1",
            params![item_id],
        )
        .await?
        .map(|r| r.get::<i64>(0))
        .transpose()
    }

    /// 某剧集里某条目所在分集的 id（BUG-168 自动挂图用：照片归到它前面视频所在的集）。
    /// 同一条目可在同剧多季出现，取首行（挂图目标集在自动路径下至多一个主位）。
    pub async fn episode_id_of_item(
        &self,
        series_id: i64,
        item_id: i64,
    ) -> libsql::Result<Option<i64>> {
        self.row_opt(
            "SELECT id FROM media_episode WHERE series_id = ?1 AND item_id = ?2 LIMIT 1",
            params![series_id, item_id],
        )
        .await?
        .map(|r| r.get::<i64>(0))
        .transpose()
    }

    /// 某季**某一集号**的分集行（BUG-766：`from_start`/`custom` 落位时判
    /// 「这个槽位是否已有主条目」——有 ⇒ 并入那一集，不新开、不报错）。
    pub async fn episode_id_of_no(
        &self,
        series_id: i64,
        season: i64,
        episode_no: i64,
    ) -> libsql::Result<Option<i64>> {
        self.row_opt(
            "SELECT id FROM media_episode \
              WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3 LIMIT 1",
            params![series_id, season, episode_no],
        )
        .await?
        .map(|r| r.get::<i64>(0))
        .transpose()
    }

    /// BUG-1051：按四元组定位槽位（含切分 part）。
    pub async fn episode_id_of_no_part(
        &self,
        series_id: i64,
        season: i64,
        episode_no: i64,
        episode_part: i64,
    ) -> libsql::Result<Option<i64>> {
        self.row_opt(
            "SELECT id FROM media_episode
              WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3 AND episode_part = ?4
              ORDER BY id ASC LIMIT 1",
            params![series_id, season, episode_no, episode_part],
        )
        .await?
        .map(|r| r.get::<i64>(0))
        .transpose()
    }

    /// BUG-1051：带切分子号的槽位 upsert（四元组唯一键）。
    /// 不写题名、不碰墓碑 —— 与 `add_episode_ranged` 同一纪律，是自动路径的低层原语。
    pub async fn add_episode_with_part(
        &self,
        series_id: i64,
        item_id: i64,
        season: i64,
        episode_no: i64,
        episode_part: i64,
    ) -> libsql::Result<i64> {
        self.conn
            .execute(
                "INSERT INTO media_episode
                     (series_id, item_id, season, episode_no, episode_part)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(series_id, season, episode_no, episode_part) DO UPDATE SET
                     item_id = excluded.item_id",
                params![series_id, item_id, season, episode_no, episode_part],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                params![now_secs(), series_id],
            )
            .await?;
        let row = self
            .row_opt(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![item_id],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// BUG-1051：带切分子号与合集终点的槽位 upsert（四元组唯一键）。
    /// `episode_no_end` 只在单视频显式推断出 `13-14` 合集时写入；切分子号行恒为 None。
    pub async fn add_episode_with_part_ranged(
        &self,
        series_id: i64,
        item_id: i64,
        season: i64,
        episode_no: i64,
        episode_part: i64,
        episode_no_end: Option<i64>,
    ) -> libsql::Result<i64> {
        let end = episode_no_end.filter(|e| *e > episode_no);
        self.conn
            .execute(
                "INSERT INTO media_episode
                     (series_id, item_id, season, episode_no, episode_part, episode_no_end)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(series_id, season, episode_no, episode_part) DO UPDATE SET
                     item_id = excluded.item_id,
                     episode_no_end = excluded.episode_no_end",
                params![series_id, item_id, season, episode_no, episode_part, end],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?1 WHERE id = ?2",
                params![now_secs(), series_id],
            )
            .await?;
        let row = self
            .row_opt(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![item_id],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 该剧集**某一季**已收录的条目 id 集合（供追加去重；粒度同
    /// `UNIQUE(series_id, season, episode_no)`）。
    pub async fn season_item_ids(
        &self,
        series_id: i64,
        season: i64,
    ) -> libsql::Result<HashSet<i64>> {
        let stmt = self
            .conn
            .prepare("SELECT item_id FROM media_episode WHERE series_id = ?1 AND season = ?2")
            .await?;
        let mut rows = stmt.query(params![series_id, season]).await?;
        let mut out = HashSet::new();
        while let Some(r) = rows.next().await? {
            out.insert(r.get(0)?);
        }
        Ok(out)
    }

    /// 按 source_key 反查剧集（幂等建剧集：同一 TG 组不重复建）。
    pub async fn find_series_by_source_key(&self, key: &str) -> libsql::Result<Option<i64>> {
        let row = self
            .row_opt(
                "SELECT id FROM media_series WHERE source_key = ?1 LIMIT 1",
                params![key.to_string()],
            )
            .await?;
        match row {
            Some(r) => Ok(Some(r.get(0)?)),
            None => Ok(None),
        }
    }

    /// BUG-1121：按规范化标题反查「同级自动剧集」，用于阻止同一内容跨频道重复建实体。
    ///
    /// 只匹配 `source_key` 非空（自动入库剧）且标题去空格/忽略大小写相等的行。
    /// 手工创建的剧集（`source_key IS NULL`）不参与 —— 那是用户显式建立的独立实体，
    /// 不自动归并（「不是说不允许多个同名的标题」）。
    ///
    /// 返回按 id 升序的首条，作为归并目标。调用方须再对命中项检查 BUG-475 墓碑。
    pub async fn find_series_by_canonical_title(&self, title: &str) -> libsql::Result<Option<i64>> {
        let key = dedup_series_key(title);
        if key.is_empty() {
            return Ok(None);
        }
        // BUG-1124：去重键含「剥装饰/剥集号/保季号」等字符级规范化，SQL 表达不了，
        // 故在 Rust 侧对所有自动剧逐条算键比较。库规模（~1k 剧）下这是入库建剧前
        // 的一次性扫描，不在播放/列表热路径，成本可接受；只取 id/title 两列。
        let mut stmt = self
            .conn
            .prepare("SELECT id, title FROM media_series WHERE source_key IS NOT NULL ORDER BY id ASC")
            .await?;
        let mut rows = stmt.query(()).await?;
        while let Some(r) = rows.next().await? {
            let id: i64 = r.get(0)?;
            let stored: String = r.get(1)?;
            if dedup_series_key(&stored) == key {
                return Ok(Some(id));
            }
        }
        Ok(None)
    }

    /// 给一批条目补剧集归属（**幂等**）。返回 `(新建剧集数, 挂上槽位数)`。
    ///
    /// ## 为什么需要它（BUG-304 / D18，2026-10-14 用户拍板）
    ///
    /// 用户口径：**视频 = 剧集，单集必然是一个单集剧集**。于是「有条目、无剧集归属」
    /// 不是一种正常态，而是**缺陷症状** —— 把它做成一等入口（原 D13-③「新增未归档口」）
    /// 等于把缺陷固化成功能。机制层见 **BUG-296**（三条入库路径里只有
    /// `IngestCtx::ensure_series` 建剧；`register_media_item_t0` 与 `import_media_items`
    /// 不建，且 worker 在走到第 k 条之前结束就留下永久孤儿）。
    ///
    /// ## 幂等键必须与自动路径**同一把**
    ///
    /// `tg` 条目从 `cache_task` 反查它属于哪个任务，再按与 `ensure_series` **逐字相同**的
    /// 规则算键：**规范化剧名优先**（`tg:named:{chat}:{name}`，D22-A①），剧名不可得时
    /// 退化到相册 `group_id` / 首条消息号。用另一把键（例如一律 `item:{id}`）会让同一条
    /// 内容在自动路径重建时**裂成两个剧集** —— 正是 BUG-292 的形态。其余来源
    /// （`local` / `http` / …）用 `item:{id}`：一次导入就是**一个单集剧集**（用户口径的直接翻译）。
    ///
    /// ## 与 BUG-126 墓碑的关系
    ///
    /// 槽位追加走 [`Store::append_episodes_ranged`]，它自带墓碑拦截（用户显式摘除过的内容
    /// 不会被自动路径编回）。若因此**一条都没挂上**且剧集是本次新建的，则把空壳回滚 ——
    /// 不留「为了归集而造出来的空剧集」。
    ///
    /// ## 字节存在性归谁管（BUG-1294）
    ///
    /// 本函数是**通用归档器**，对 `file_path` 保持字节无关：导入（`/api/media/items`）、
    /// 转码产物回收与启动自愈都复用它，其中导入/转码路径的条目要么已有字节，要么按
    /// 既有 T0 语义先登记元数据再异步落盘，强行在这里按字节拦截会打断这些路径
    /// （实测 9 条 BUG-292/595/596 分组判据回归）。**无字节不建剧**的闸只放在
    /// [`Store::reconcile_unfiled_items`] 启动自愈入口 —— 复活正是那条路径造成的。
    pub async fn file_items_into_series(&self, item_ids: &[i64]) -> libsql::Result<(i64, i64)> {
        if item_ids.is_empty() {
            return Ok((0, 0));
        }
        let index = self.cache_task_msg_index().await?;
        // 组级剧名缓存：`(chat, 权威组) -> 规范化剧名`。组归属以 `media_message`
        // 为权威（BUG-378），同组多条只打一次组内 caption 查询。
        let mut name_cache: std::collections::HashMap<(i64, Option<i64>), String> =
            std::collections::HashMap::new();
        let mut created = 0i64;
        let mut attached = 0i64;
        for &item_id in item_ids {
            // 条目事实（source / ref / title / kind）。
            let Some(row) = self
                .row_opt(
                    "SELECT source, ref, title, kind FROM media_item WHERE id = ?1",
                    params![item_id],
                )
                .await?
            else {
                continue;
            };
            let source: String = row.get(0)?;
            let ref_key: String = row.get(1)?;
            let title: String = row.get(2)?;
            let kind: String = row.get(3)?;
            // 分集条目只能是 video（媒体库硬规则）：在**应用层先拦截**，而不是先
            // `create_series` + `append` 再靠触发器 ABORT + 回滚删空壳——那等于把
            // 正确性押在「触发器必须存在」上（BUG-044 历史记录过旧触发器名字残留
            // 导致规则失效）。口径与 `migrate` 的触发器、`reconcile_unfiled_items`
            // 的 kind 预切**完全一致**：图片/音频/文档永远不占集号。图片是浏览点
            // （混编组挂视频所在集的**图片位** `media_episode_image`；photo-only 组
            // 只留 `media_item` 作库内内容），在这里直接跳过，绝不为它建剧集。
            if kind != "video" {
                continue;
            }
            // BUG-810：**在建剧/推导键之前**先按内容身份全库归并。转码产物重新入库
            // 不在任何任务里 ⇒ 键退化成 `item:{id}` ⇒ 若不先归并就自建垃圾剧，而建剧
            // 之后的本剧 hash 查询（原 9014 处）永远查不到正剧里那份同 hash 的集
            // （生产库实锤：转换产物的 hash 与正剧主条目逐字节相同却自成一剧）。
            // 命中 ⇒ 并为那一集的备用源（BUG-596 P2 语义：不占新集号、不新开剧）。
            if let Ok(Some(ep)) = self
                .episode_with_same_content_hash_anywhere(item_id)
                .await
            {
                match self.item_is_claimed(item_id).await {
                    Ok(false) => {
                        if self.attach_episode_source(ep, item_id).await.is_ok() {
                            attached += 1;
                            continue;
                        }
                        // attach 失败（DB 错误）⇒ 落回下方正常占位路径，不静默丢条目。
                    }
                    _ => continue, // 已被认领（或查询失败按已认领处理）：绝不为它再建新剧。
                }
            }
            // D22-A①（BUG-292）：与 `IngestCtx::ensure_series` **同一把**键 —— 规范化剧名
            // 优先，`group_id` / 首条消息号只作退化兜底。两处规则若分叉，同一条内容会在
            // 自动路径重建时裂成两个剧集（BUG-292 形态）。
            let tg_ref = if source == "tg" {
                crate::routes::parse_tg_ref(&ref_key)
            } else {
                None
            };
            // BUG-438 的历史注释（键与名必须分开）仍然成立，实现见下：
            // 键是入库那一刻钉死的身份，剧名是用户可以改的展示文案。
            // BUG-595/596：**名与键分离**。`filing.1` 是用户为剧集起的名字（只当标题），
            // `filing.0` 是历史显式键（筛选入库曾传 `tg:filter:{id}`）。
            // 键留空 ⇒ 按 caption 推导，于是「一条筛选命中三部作品」不会再并成一部。
            let filing = match tg_ref {
                Some((chat, msg)) => index.get(&(chat, msg)).map(|(_, _, _, f)| f.clone()),
                None => None,
            };
            let explicit_title: Option<String> = filing
                .as_ref()
                .and_then(|f| f.1.clone())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let explicit_key: Option<String> = filing
                .as_ref()
                .and_then(|f| f.0.clone())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let key = match (&explicit_key, tg_ref) {
                // BUG-438（历史兼容）：任务行带显式键时仍以它为准。新入队不再产生这种键。
                (Some(k), _) => k.clone(),
                (None, Some((chat, msg))) => match index.get(&(chat, msg)) {
                        Some((task_group, first, msgs, _filing)) => {
                            // BUG-378：组归属与组级剧名以 `media_message` 为权威。
                            // 任务行 `(group_id, items)` 是入队快照：items 只是当时
                            // 入队的消息（单条任务不含组内有 caption 的那条）、
                            // group_id 也可能陈旧（实测 108≠权威 109）。旧实现直接
                            // 用快照 ⇒ name 空时退化成 `tg:group:{陈旧值}`，与整组
                            // 任务的 `tg:named:{剧名}` 裂成两部（时停手表 266/486）。
                            let (group, cap) = match self.tg_group_facts(chat, msg).await {
                                Ok((g, cap)) => (g.or(*task_group), cap),
                                Err(_) => (*task_group, None),
                            };
                            // 组级剧名按权威组缓存：同组多条只打一次组内查询
                            // （`tg_group_facts` 的 group 点查是主键，留给每条）。
                            let ck = (chat, group);
                            let name = match name_cache.get(&ck) {
                                Some(n) => n.clone(),
                                None => {
                                    let mut n = cap
                                        .as_deref()
                                        .map(crate::routes::normalized_series_name)
                                        .unwrap_or_default();
                                    if n.is_empty() {
                                        // 权威源也没有（media_message 缺行/组内全无
                                        // caption）⇒ 退回任务 msgs 自己找，与旧行为等价。
                                        n = self
                                            .first_caption(chat, msgs)
                                            .await
                                            .ok()
                                            .flatten()
                                            .as_deref()
                                            .map(crate::routes::normalized_series_name)
                                            .unwrap_or_default();
                                    }
                                    name_cache.insert(ck, n.clone());
                                    n
                                }
                            };
                            crate::routes::episodic_group_key(chat, &name, group, *first)
                        }
                        // 不在任何任务里（客户端直传 / 老数据）：用条目自己的标题当剧名，
                        // 无标题再退化成「这一条自己一组」。
                        None => {
                            let name = crate::routes::normalized_series_name(&title);
                            crate::routes::episodic_group_key(chat, &name, None, msg)
                        }
                    },
                (None, None) => format!("item:{item_id}"),
            };
            let (sid, fresh) = match self.find_series_by_source_key(&key).await? {
                Some(sid) => (sid, false),
                None => {
                    // BUG-475：用户显式删过这部剧（按 source_key 封禁）⇒ 绝不重建。
                    // 否则 `reconcile_unfiled_items` 会把孤儿条目按同一键重新归集出剧集
                    //（「删了又回来，像病毒」）。命中封禁则本条不建剧、不挂集，
                    // 保持未归档态（用户删剧语义优先）。
                    if self.is_series_removed(&key).await.unwrap_or(false) {
                        tracing::debug!(
                            "BUG-475 series {key} explicitly removed by user; \
                             skip auto-rebuild for item {item_id}"
                        );
                        continue;
                    }
                    // BUG-595/596：有**剧名**就用它建剧；没有 ⇒ 沿用既定口径
                    // （条目自己的标题，空则「未命名X #id」，BUG-304 / D18）。
                    // 注意这里只取名字，键仍是上面推导出来的那个 —— 名与键互不干涉。
                    let name = explicit_title
                        .clone()
                        .unwrap_or_else(|| fallback_series_title(&title, &kind, item_id));
                    match self.create_series(&name, None, "series", None, Some(&key)).await {
                        Ok(sid) => {
                            created += 1;
                            (sid, true)
                        }
                        Err(_) => continue,
                    }
                }
            };
            // BUG-596 P2：同剧集内按**内容身份**归并 —— 这一条已经是这部剧里某一集的
            // 同一份内容（两个相册各发一遍 / 同片不同名）⇒ 降为那一集的备用源，
            // **不占新集号**。判据只认 `content_hash`，与名字无关；hash 还没有的条目
            // 走正常占位，等下载完成钩子（`merge_duplicate_episode_by_hash`）再判一次。
            if let Ok(Some(ep)) = self.episode_with_same_content_hash(sid, item_id).await {
                if !self.item_is_claimed(item_id).await.unwrap_or(true) {
                    if self.attach_episode_source(ep, item_id).await.is_ok() {
                        attached += 1;
                    }
                }
                continue;
            }
            match self.append_episodes_ranged(sid, 1, &[(item_id, None)]).await {
                Ok(0) if fresh => {
                    // 墓碑拦下了它 —— 空壳没有存在理由（用户摘除的语义优先）。
                    let _ = self.delete_series(sid).await;
                    created -= 1;
                }
                Ok(n) => attached += n,
                Err(_) => {
                    if fresh {
                        let _ = self.delete_series(sid).await;
                        created -= 1;
                    }
                }
            }
        }
        // BUG-1350：批量归档是写路径，收尾按 verdict/height 重算被触及的集。
        // 只在全部写入完成后调用，避免在其它事务中途嵌套 `BEGIN IMMEDIATE`。
        let mut touched = HashSet::new();
        for &item_id in item_ids {
            for ep in self.episode_ids_using_item(item_id).await? {
                touched.insert(ep);
            }
        }
        for ep in touched {
            let _ = self.auto_pick_primary(ep).await?;
        }
        Ok((created, attached))
    }

    /// 找出**零认领**条目并把其中的**可分集条目**（video）补进剧集。
    /// 返回 `(可分集候选数, 新建剧集数, 挂上槽位数, 跳过的非可分集条目数)`。
    ///
    /// 「零认领」= 三张认领表**全空**：`media_episode`（分集主条目）、
    /// `media_episode_image`（集级挂图，BUG-168）、`media_episode_source`（备用源，BUG-039）。
    /// **只查 `media_episode` 会把挂图与备用源误报成未归档** —— 与 BUG-296 根因③、
    /// BUG-255 同源（只看一张表就下结论）。
    ///
    /// **为什么按 kind 预切**：`media_episode` 有数据库层不变式
    /// （`trg_media_episode_video_only`：分集条目只能是 video，BUG-044 的入口
    /// 过滤在 DDL 层的投影）。图片/文档/音频等**永远**挂不上任何剧集 ——
    /// 图片是浏览点（混编组挂视频集的图片位，photo-only 组留作库内内容），
    /// 文档/音频的「家」是文件域的分类墙（`cat:doc` / `cat:music`…）。
    /// 不预切的话，每次启动都要为这些条目白建一个剧集再被触发器 ABORT、再回滚
    /// （DB churn），且错误被 `Err(_)` 吞掉，只剩日志里一个对不上的数。
    ///
    /// ⚠️ 2026-10-15 回归修复：这里原先把 `photo` 也算「可分集」，于是启动自愈会把
    /// 刚摘掉的照片分集**重新编回剧集**（修复被下一次启动撤销）。现在只收 video。
    ///
    /// 调用点：`Store::open()` 之后（启动自愈）。它使「永远不存在未归档」成为**不变量**
    /// 而不是一次性清洗 —— 任何路径留下的孤儿，下次启动都会被收进来。
    ///
    /// BUG-1294：这里额外挡住**无字节的 video**。入库链路允许「先登记元数据、字节从未
    /// 落盘」，旧自愈不区分字节存在性 ⇒ 每次重启都把同一批条目重新归成剧集，删掉又
    /// 长回来（实测 4 部剧集在 20:18 重启时复活）。闸放在本入口而不是通用归档器，
    /// 因为导入/转码路径复用同一归档器且按 T0 语义允许元数据先行；那两条路径落字节
    /// 后仍会自行归集，不依赖这里补跑。
    pub async fn reconcile_unfiled_items(&self) -> libsql::Result<(i64, i64, i64, i64)> {
        // 与 `unassigned` 过滤共用同一谓词（ZERO_CLAIM_SQL）：归集范围与
        // 「查出来的未归档」必须是同一批，否则不变量无从检验。
        // `file_path` 一并列回，在 Rust 侧判空：SQL 层先滤掉会把 photo 的
        // `skipped` 计数也一并吞掉（BUG-255 判据），故只在 video 分支拒收无字节条目。
        let stmt = self
            .conn
            .prepare(&format!(
                "SELECT i.id, i.kind, i.file_path FROM media_item i
                  WHERE {ZERO_CLAIM_SQL}
                  ORDER BY i.id"
            ))
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut episodic = Vec::new();
        let mut skipped = 0i64;
        while let Some(r) = rows.next().await? {
            let id = r.get::<i64>(0)?;
            let kind: String = r.get(1)?;
            // 分集条目只能是 video（与 trg_media_episode_video_only 逐字对齐）。
            if kind != "video" {
                skipped += 1;
                continue;
            }
            // BUG-1294：与 unassigned 的 `file_path IS NOT NULL` 同口径，
            // 空字符串同样按「无字节」处理。无字节条目留作库内内容，不自愈成剧集。
            let file_path: Option<String> = r.get(2)?;
            if file_path.as_deref().map(str::is_empty).unwrap_or(true) {
                skipped += 1;
                continue;
            }
            episodic.push(id);
        }
        if episodic.is_empty() {
            return Ok((0, 0, 0, skipped));
        }
        let found = episodic.len() as i64;
        let (created, attached) = self.file_items_into_series(&episodic).await?;
        Ok((found, created, attached, skipped))
    }

    /// `(chat_id, message_id) -> (group_id, 该任务的首条 message_id, 该任务的全部
    /// message_id, 该任务的归档轴)`。
    ///
    /// BUG-438：第四项是 `(series_key, series_hint)` —— 只有**筛选入库**会填
    /// （键 `tg:filter:{id}`），其余路径恒 `(None, None)`，键的算走既定口径。
    ///
    /// 用来给孤儿 `tg` 条目找回「它属于哪个相册」以及**该组的剧名**（取自组内首条非空
    /// caption），从而与 [`crate::routes`] 里 `ensure_series` 用**同一把幂等键**。
    /// `cache_task.items` 是客户端扫描后发来的消息 id 数组（JSON），在内存里解析 ——
    /// 不在 SQL 里 `LIKE` 拼子串：`'%1789%'` 会命中 `17890`，那是**静默错配**。
    ///
    /// 同一条消息被多个任务包含时（重复入队）：**优先带 group 的那个**（更具体），
    /// 同为带 group 时取先创建的。
    async fn cache_task_msg_index(
        &self,
    ) -> libsql::Result<
        std::collections::HashMap<
            (i64, i64),
            (
                Option<i64>,
                i64,
                std::sync::Arc<Vec<i64>>,
                std::sync::Arc<(Option<String>, Option<String>)>,
            ),
        >,
    > {
        type Entry = (
            Option<i64>,
            i64,
            std::sync::Arc<Vec<i64>>,
            std::sync::Arc<(Option<String>, Option<String>)>,
        );
        let stmt = self
            .conn
            .prepare(
                "SELECT id, chat_id, group_id, items, series_key, series_hint \
                   FROM cache_task ORDER BY id ASC",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut map: std::collections::HashMap<(i64, i64), Entry> =
            std::collections::HashMap::new();
        while let Some(r) = rows.next().await? {
            let chat: i64 = r.get(1)?;
            let group: Option<i64> = r.get(2)?;
            let items: Option<String> = r.get(3)?;
            // BUG-438：归档轴按任务共享（每条消息各克隆一份字符串没有意义）。
            let filing = std::sync::Arc::new((r.get(4).ok().flatten(), r.get(5).ok().flatten()));
            let Some(raw) = items else { continue };
            let Ok(list) = serde_json::from_str::<Vec<i64>>(&raw) else {
                continue;
            };
            let Some(first) = list.first().copied() else {
                continue;
            };
            // 组内消息全集（算组级剧名用）——Arc 共享，避免每条消息各克隆一份。
            let msgs = std::sync::Arc::new(list.clone());
            for m in list {
                let new_prio = (filing.0.is_some(), group.is_some());
                match map.get(&(chat, m)) {
                    Some((ex_g, _, _, ex_f)) => {
                        // 优先级：归档轴（series_key）权重最高，其次 group；同优先级保留先创建的。
                        // BUG-441：旧逻辑只认 group、完全忽略 series_key ⇒ 一条「先到的无键任务」
                        // 会遮蔽「后到的筛选归档轴」，同相册被裂成占位剧集 + 筛选剧集两部。
                        let ex_prio = (ex_f.0.is_some(), ex_g.is_some());
                        if ex_prio.0 >= new_prio.0 && ex_prio.1 >= new_prio.1 {
                            continue;
                        }
                        map.insert((chat, m), (group, first, msgs.clone(), filing.clone()));
                    }
                    None => {
                        map.insert((chat, m), (group, first, msgs.clone(), filing.clone()));
                    }
                }
            }
        }
        Ok(map)
    }

    /// 移除分集（内容条目保留），并写下「已摘除」墓碑（BUG-126）。
    ///
    /// 墓碑拦住**自动路径**（同组重新缓存 / 自动成剧 / 同步重建）把它重新编回；
    /// 用户**显式**再加会清掉墓碑（见 [`Store::clear_episode_tombstones`]）。
    pub async fn remove_episode(&self, episode_id: i64) -> libsql::Result<()> {
        // BUG-1394 R-A：删除作用域是「一集」= 同号多个 episode_part 整体删，
        // 只删 part=1 会让 part=2 仍占 E3，后续重排又使 E4 变 E3（「错误集无法删除」）。
        //
        // BUG-1397：**作用域再加 content_type 一维**。同号不同内容类型是两种独立
        // 内容（如 E3 part=1 main + part=2 pt），显示层已按 `extraEps` 分桶隔离，
        // 删除层必须同构隔离：删 PT 不得删主集，删主集不得删 PT，两者墓碑与集号
        // 重排也各走各的。旧实现只按 (series,season,episode_no) 一刀切，点 PT 的
        // 「移除」把正片主集一起删掉并写墓碑 —— 用户数据被误删且自动路径无法恢复。
        let info = {
            let stmt = self
                .conn
                .prepare(
                    "SELECT e.series_id, e.season, e.episode_no,
                            COALESCE(i.content_type, 'main')
                     FROM media_episode e
                     LEFT JOIN media_item i ON i.id = e.item_id
                     WHERE e.id = ?1",
                )
                .await?;
            let mut rows = stmt.query(params![episode_id]).await?;
            match rows.next().await? {
                Some(r) => Some((
                    r.get::<i64>(0)?,
                    r.get::<i64>(1)?,
                    r.get::<i64>(2)?,
                    r.get::<String>(3)?,
                )),
                None => None,
            }
        };
        let Some((sid, season, no, content_type)) = info else {
            return Ok(());
        };
        // 该槽位下全部 part 行的主条目 id 必须在删行**之前**读出：BUG-124 的
        // `trg_media_episode_cleanup_sources` 会在 DELETE 时把备用源行一并清掉，
        // 之后再也反查不到它们挂过哪一集。
        //
        // 备用源一并封住的理由：用户删的是「**这一集**」，所有 part 与备用源都是
        // 这一集的组成部分；不一并封住，它们会以「另一集」的形态回来。
        let slot_rows: Vec<(i64, i64)> = {
            let stmt = self
                .conn
                .prepare(
                    "SELECT e.id, e.item_id FROM media_episode e
                     LEFT JOIN media_item i ON i.id = e.item_id
                     WHERE e.series_id = ?1 AND e.season = ?2 AND e.episode_no = ?3
                       AND COALESCE(i.content_type, 'main') = ?4",
                )
                .await?;
            let mut rows = stmt.query(params![sid, season, no, content_type.as_str()]).await?;
            let mut out = Vec::new();
            while let Some(r) = rows.next().await? {
                out.push((r.get::<i64>(0)?, r.get::<i64>(1)?));
            }
            out
        };
        let mut tombstone_items: Vec<i64> = Vec::new();
        for (ep_id, item_id) in &slot_rows {
            tombstone_items.push(*item_id);
            let stmt = self
                .conn
                .prepare("SELECT item_id FROM media_episode_source WHERE episode_id = ?1")
                .await?;
            let mut rows = stmt.query(params![ep_id]).await?;
            while let Some(r) = rows.next().await? {
                tombstone_items.push(r.get::<i64>(0)?);
            }
        }
        // 根治（BUG-1397-R）：删除作用域从「属性组合重新匹配」收敛为「查询阶段已确定的
        // 槽位 id 集合」。入口用 episode_id 认、出口用属性组合认，是动词内部身份判据
        // 分裂——新增任何隔离维度（content_type/kind/source/未来维度）漏进 DELETE 的
        // WHERE 就会误删整集。改为按 id 删后，属性组合只参与读（圈定候选），不参与写，
        // 从结构上杜绝「删 PT 连带删正片」复发。
        for (ep_id, _) in &slot_rows {
            self.conn
                .execute("DELETE FROM media_episode WHERE id = ?1", params![ep_id])
                .await?;
        }
        // 墓碑（BUG-126）。写在 `prune_empty_series` **之前**：若这一集是该剧最后一集，
        // 剧集会被删 —— 但墓碑里带了该剧 `source_key` 的**快照**，而触发器只清
        // `source_key IS NULL` 的行，故带键墓碑能活过剪枝；自动路径按 key 重建剧集后
        // 仍认得它（见 `migrate` 中该表的「跨剪枝存活」注释）。
        let key = self.series_source_key(sid).await?;
        for item_id in &tombstone_items {
            self.tombstone_episode(sid, *item_id, key.as_deref()).await?;
        }
        self.conn
            .execute(
                "UPDATE media_episode SET episode_no = episode_no - 1
                  WHERE series_id = ?1 AND season = ?2 AND episode_no > ?3
                    AND item_id IN (SELECT id FROM media_item WHERE COALESCE(content_type, 'main') = ?4)",
                params![sid, season, no, content_type.as_str()],
            )
            .await?;
        self.conn
            .execute(
                "UPDATE media_series SET updated_at = ?2 WHERE id = ?1",
                params![sid, now_secs()],
            )
            .await?;
        self.prune_empty_series(sid).await?;
        Ok(())
    }

    /// 记一条「已摘除」墓碑（幂等，BUG-126）。
    ///
    /// 身份是 `(series_id, item_id)`，并额外**快照**该剧当时的 `source_key` —— 见 [`migrate`]
    /// 里该表的注释（为什么用「内容」而不是「槽位」，以及 key 如何让墓碑活过剪枝）。
    /// 重复摘除刷新时间戳与 key 快照。
    async fn tombstone_episode(
        &self,
        series_id: i64,
        item_id: i64,
        source_key: Option<&str>,
    ) -> libsql::Result<()> {
        self.conn
            .execute(
                "INSERT INTO media_episode_removed (series_id, item_id, removed_at, source_key)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(series_id, item_id) DO UPDATE SET
                   removed_at = excluded.removed_at,
                   source_key = excluded.source_key",
                params![series_id, item_id, now_secs(), source_key],
            )
            .await?;
        Ok(())
    }

    /// 该剧集的 TG 幂等来源键（手工建剧集为 `None`）。BUG-126：墓碑跨剪枝识别用。
    async fn series_source_key(&self, series_id: i64) -> libsql::Result<Option<String>> {
        let row = self
            .row_opt(
                "SELECT source_key FROM media_series WHERE id = ?1",
                params![series_id],
            )
            .await?;
        match row {
            Some(r) => Ok(r.get::<Option<String>>(0)?),
            None => Ok(None),
        }
    }

    /// BUG-475：剧集级删除封禁。用户**显式**删掉一部带 `source_key` 的剧集后，
    /// 写一行 `(source_key, removed_at)`，阻止自动成剧路径（`ensure_series` /
    /// `file_items_into_series`）按同一键把剧集重建回来 —— 即用户报告的
    /// 「删了又回来，像病毒」。
    ///
    /// 与 `media_episode_removed`（分集摘除墓碑，BUG-126）同一哲学：**用户显式删除
    /// 高于系统自动重建**。分集级早已存在墓碑；剧集级此前缺失，正是 BUG-475 的根因缺口。
    ///
    /// `INSERT OR IGNORE`：用户可多次点删除，重复写同一 key 不报错。手工剧集
    /// （`source_key = NULL`）无重建路径，调用方**不应**传 NULL（无意义，主键约束也会拒绝）。
    pub async fn mark_series_removed(&self, source_key: &str) -> libsql::Result<()> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO media_series_removed (source_key, removed_at)
                      VALUES (?1, cast(strftime('%s','now') as integer))",
                params![source_key],
            )
            .await?;
        Ok(())
    }

    /// BUG-475：查询某 `source_key` 是否已被用户**显式**删剧封禁。命中返回 `true`。
    ///
    /// 自动成剧的两个入口（`IngestCtx::ensure_series`、`Store::file_items_into_series`）
    /// 在 `find_series_by_source_key` miss 之后、调 `create_series` 之前必须查这一条 ——
    /// 命中即放弃重建，让底层 `media_item` 保持未归档态（用户删剧的语义优先）。
    pub async fn is_series_removed(&self, source_key: &str) -> libsql::Result<bool> {
        let row = self
            .row_opt(
                "SELECT 1 FROM media_series_removed WHERE source_key = ?1 LIMIT 1",
                params![source_key],
            )
            .await?;
        Ok(row.is_some())
    }

    /// 清除指定内容的「已摘除」墓碑（BUG-126：**用户显式操作**高于系统惯例）。
    ///
    /// 返回被清掉的墓碑行数（0 = 本来就没有墓碑）。
    ///
    /// 调用方必须是「用户明确表达了意图」的入口 —— `add_episode` / `append_episodes` /
    /// `attach_episode_source` / `merge_series`。**自动路径不得调用**：自动路径要的是
    /// 「跳过墓碑」，清了就等于没修。
    ///
    /// 清除**两种形态**：按 `series_id`，以及按该剧的 `source_key`（覆盖「剧集被剪枝后按
    /// key 重建」留下的墓碑）。手工剧集 key 为 NULL，第二个条件恒假，行为不变。
    pub async fn clear_episode_tombstones(
        &self,
        series_id: i64,
        item_ids: &[i64],
    ) -> libsql::Result<usize> {
        let key = self.series_source_key(series_id).await?;
        let mut cleared = 0usize;
        for item_id in item_ids {
            cleared += self
                .conn
                .execute(
                    "DELETE FROM media_episode_removed
                      WHERE item_id = ?1
                        AND (series_id = ?2
                             OR (source_key IS NOT NULL AND source_key = ?3))",
                    params![*item_id, series_id, key.as_deref()],
                )
                .await? as usize;
        }
        Ok(cleared)
    }

    /// 该剧集下被用户摘除过的条目集合（BUG-126 墓碑）。
    ///
    /// 供**自动路径**（`append_episodes_ranged`）跳过用；按剧集一次取回，
    /// 避免在候选循环里逐条查库。
    ///
    /// 匹配**两种形态**：`series_id = ?` 或 `(source_key IS NOT NULL AND source_key = ?)`。
    /// 后者让墓碑活过剪枝：TG 自动成剧的剧集被 `prune_empty_series` 删掉后，下次同步按
    /// `source_key` 重建的是**新 id**，只有 key 认得出来。手工剧集 key 为 NULL，退化为只按 id。
    pub async fn removed_item_ids(&self, series_id: i64) -> libsql::Result<HashSet<i64>> {
        let key = self.series_source_key(series_id).await?;
        let stmt = self
            .conn
            .prepare(
                "SELECT item_id FROM media_episode_removed
                  WHERE series_id = ?1
                     OR (source_key IS NOT NULL AND source_key = ?2)",
            )
            .await?;
        let mut rows = stmt.query(params![series_id, key.as_deref()]).await?;
        let mut out: HashSet<i64> = HashSet::new();
        while let Some(r) = rows.next().await? {
            out.insert(r.get::<i64>(0)?);
        }
        Ok(out)
    }

    /// 一批条目的 kind 集合（历史接口：诊断/统计用）。
    pub async fn kinds_of_items(&self, item_ids: &[i64]) -> libsql::Result<HashSet<String>> {
        let map = self.item_kinds(item_ids).await?;
        Ok(map.into_values().collect())
    }

    /// 一批条目的 `(id → kind)` 映射（BUG-044：成剧/编集前据此过滤非视频，
    /// 请求体里混入的图片在入口就被剔除，不靠触发器硬报错）。
    /// 不存在的条目不进映射 —— 调用方应把「查不到 kind」与「非视频」同等对待。
    pub async fn item_kinds(&self, item_ids: &[i64]) -> libsql::Result<HashMap<i64, String>> {
        let mut out = HashMap::new();
        for id in item_ids {
            let stmt = self
                .conn
                .prepare("SELECT kind FROM media_item WHERE id = ?1")
                .await?;
            let mut rows = stmt.query(params![*id]).await?;
            if let Some(r) = rows.next().await? {
                out.insert(*id, r.get::<String>(0)?);
            }
        }
        Ok(out)
    }

    /// BUG-1172：单条 content_type（真源 `media_item.content_type`，缺省 `main`）。
    /// 判「附带内容占着正片槽主位」用；不存在的条目返回 `None`，调用方按 main 兜底
    /// （与前端 `(e.contentType ?? 'main')` 同口径，避免存量 NULL 误判成附带内容）。
    pub async fn item_content_type(&self, item_id: i64) -> libsql::Result<Option<String>> {
        match self
            .row_opt("SELECT content_type FROM media_item WHERE id = ?1", params![item_id])
            .await?
        {
            Some(r) => Ok(Some(r.get::<String>(0)?)),
            None => Ok(None),
        }
    }

    /// 分集编辑：文本字段 + **槽位**（season / episode_no）。`None` = 不改该字段。
    ///
    /// 槽位语义（BUG-037「集号是位置而非身份」的延伸）：
    ///   - 集号**允许任意值**（2、3…不必从 1 连续）——用户手工编排的号不该被抹平；
    ///   - 目标槽被同剧另一条占用时 **对调**两者槽位，而不是报冲突或丢弃：
    ///     这正是「把第 3 集改成第 2 集」时用户的直觉结果（两条换个位置）。
    pub async fn update_episode(
        &self,
        episode_id: i64,
        edit: &EpisodeEdit,
    ) -> libsql::Result<bool> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<bool> = async {
            let cur = self
                .row_opt(
                    "SELECT series_id, season, episode_no, item_id, episode_no_end,
                            poster_item_id, poster_frame_index
                       FROM media_episode WHERE id = ?1",
                    params![episode_id],
                )
                .await?;
            let Some(r) = cur else {
                return Ok(false);
            };
            let series_id: i64 = r.get(0)?;
            let cur_season: i64 = r.get(1)?;
            let cur_no: i64 = r.get(2)?;
            let item_id: i64 = r.get(3)?;
            let cur_end: Option<i64> = r.get(4)?;
            let cur_poster: Option<i64> = r.get(5)?;
            let cur_frame: Option<i64> = r.get(6)?;
            /*
             * BUG-753：跳过区间**归属某个播放来源**（`item_id`），不再归属「集」。
             *
             * `skipSourceItemId` 缺省 = 主条目（向后兼容：老客户端只发 `skipSegments`）。
             * 显式给出时必须确实是本集的来源之一 —— 否则等于把区间写到别集的来源上，
             * 那边会莫名跳内容，且用户在自己的集里看不到任何配置。故硬校验，不静默忽略。
             */
            let skip_item: i64 = edit.skip_source_item_id.unwrap_or(item_id);
            if skip_item != item_id {
                let owned = self
                    .row_opt(
                        "SELECT 1 FROM media_episode_source
                          WHERE episode_id = ?1 AND item_id = ?2",
                        params![episode_id, skip_item],
                    )
                    .await?
                    .is_some();
                if !owned {
                    return Err(libsql::Error::Misuse(
                        "skipSegments target is not a source of this episode".into(),
                    ));
                }
            }
            // 该来源自己的时长（校验用）—— 用集时长校验会把「B 源比 A 源长」误判为非法。
            let skip_duration: Option<i64> = self
                .row_opt("SELECT duration FROM media_item WHERE id = ?1", params![skip_item])
                .await?
                .map(|r| r.get::<Option<i64>>(0))
                .transpose()?
                .flatten();
            let cur_segments: Vec<SkipSegment> =
                load_skip_segments(&self.conn, episode_id, skip_item).await?;
            let cur_segments: Option<Vec<SkipSegment>> =
                if cur_segments.is_empty() { None } else { Some(cur_segments) };

            // 标题/介绍**写穿到条目** —— 分集行不持有内容文案的第二份副本。
            // 「分集改名」与「条目改名」从此是同一件事：改哪边都是改内容，
            // 于是剧集页、媒体库、播放页永远看到同一个名字与同一段介绍。
            // 标题与介绍**同一套双层契约**：缺省 = 不改，`null`/纯空白 = 显式清空
            // （标题可清空见 BUG-200 —— 集可以没有标题，剧集已经有名称了）。
            let (cur_item_title, cur_item_desc): (Option<String>, Option<String>) = {
                let row = self
                    .row_opt(
                        "SELECT title, description FROM media_item WHERE id = ?1",
                        params![item_id],
                    )
                    .await?;
                match row {
                    Some(r) => (r.get(0)?, r.get(1)?),
                    // 条目已不存在（分集是悬空引用）：不写，也不报错 —— 槽位操作本身仍应成功。
                    None => (None, None),
                }
            };
            if let Some(cur_item_title) = cur_item_title {
                // Some(Some(t)) = 改成 t；Some(None)/纯空白 = **显式清空**（`''`）；
                // None = 不改。`media_item.title` 是 NOT NULL，故「清空」落为空串而非 NULL。
                // （引用再 clone：`edit` 后面的槽位逻辑还要用，不能整体被 move。）
                let next_title = match &edit.title {
                    Some(v) => v.clone().map(|t| t.trim().to_string()).unwrap_or_default(),
                    None => cur_item_title,
                };
                // 介绍：Some(Some(x))=改成 x；Some(None)=显式清空；None=不改。
                // （match 引用再 clone：`edit` 后面的槽位逻辑还要用，不能整体被 move。）
                let next_desc = match &edit.description {
                    Some(v) => v.clone().filter(|s| !s.trim().is_empty()),
                    None => cur_item_desc,
                };
                self.conn
                    .execute(
                        "UPDATE media_item SET title = ?1, description = ?2 WHERE id = ?3",
                        params![next_title, next_desc, item_id],
                    )
                    .await?;
            }

            // 合集终点：Some(Some(n))=改为 n（必须 > 起点才合法，否则退回单集）；
            // Some(None)=改回单集；None=不改。终点随起点换位 —— 槽位身份是起点，
            // 但区间的**宽度**是这条内容的属性，换位时必须带走。
            let new_no = edit.episode_no.unwrap_or(cur_no);
            let end = match edit.episode_no_end {
                Some(Some(n)) if n > new_no => Some(n),
                Some(_) => None,
                None => cur_end.map(|e| e - cur_no + new_no).filter(|e| *e > new_no),
            };
            /*
             * BUG-496：分段播放窗口（前跳 / 后跳秒数）。同一套双层 Option 契约（缺省=不改 / null=清空）。
             *
             * 脏值防线（与 BUG-490 的剧集级逻辑一致）：负数按 0 处理（`-5` 秒的片头没有意义），
             * 且**终点必须大于起点**，否则整段被裁光 —— 播放器会「一进去就到终点」，
             * 用户看到的是「点了没反应」。终点给出但小于等于起点时按「不截断」处理
             * （保留起点），而不是报错：用户先填终点、后填起点的顺序很常见，报错会打断编辑。
             */
            /*
             * BUG-753：多段跳过（不播区间）——**按播放来源**写。
             * 三态契约（作用域是 `skipSourceItemId` 指向的那个来源）：
             * 缺省 = 不改；`null` = 清空（该来源全集可播）；数组 = 整组替换并归一化。
             * 归一化（D2=合并重叠/相邻）：过滤 end<=start、升序、合并、钳制 [0,duration]。
             * 时长取**该来源自己的** `duration`：用集时长会误判另一来源的合法区间。
             * 防「整集被裁光」：该来源总可播时长须 > 0，否则拒绝落库（API 层转 422）。
             */
            let next_segments: Option<Vec<SkipSegment>> = match &edit.skip_segments {
                Some(Some(segs)) => Some(SkipSegment::normalize(segs.clone(), skip_duration)),
                Some(None) => None,
                None => cur_segments,
            };
            if let (Some(dur), Some(segs)) = (skip_duration, &next_segments) {
                if dur > 0 {
                    let played: i64 = dur
                        - segs.iter().map(|s| (s.end - s.start).max(0)).sum::<i64>();
                    if played <= 0 {
                        return Err(libsql::Error::Misuse(
                            "skip segments cover the entire source duration".into(),
                        ));
                    }
                }
            }
            // 只在用户**显式改区间**时落表（缺省 = 不改，避免无关编辑重写区间行）。
            match &edit.skip_segments {
                Some(_) => {
                    replace_skip_segments(
                        &self.conn,
                        episode_id,
                        skip_item,
                        next_segments.as_deref().unwrap_or(&[]),
                    )
                    .await?;
                }
                None => {}
            }
            // BUG-709：集级主图。缺省 = 保持原值（不能无条件写 `cur_poster`，
            // 否则「只改集号」也会把主图重写一遍 —— 语义上无害，但会白白 bump 行版本）。
            let next_poster: Option<i64> = match &edit.poster_item_id {
                Some(Some(v)) => Some(*v),
                Some(None) => None,
                None => cur_poster,
            };
            // BUG-1215 L2：帧序号与条目**绑定**。换条目（包括清空）时旧帧号必须失效，
            // 否则「前一条的第 40 帧」会被套到新条目上，界面显示一个用户没选过的画面。
            let poster_changed = match &edit.poster_item_id {
                Some(v) => *v != cur_poster,
                None => false,
            };
            let next_frame: Option<i64> = match &edit.poster_frame_index {
                // 负数无意义：视为「回到中间帧」，不构造 libsql 专有错误
                // （libsql 的 Error 变体在不同版本间不稳定，不要在这里依赖它）。
                Some(v) => v.filter(|f| *f >= 0),
                None if poster_changed => None,
                None => cur_frame,
            };
            self.conn
                .execute(
                    "UPDATE media_episode SET episode_no_end = ?1, poster_item_id = ?2,
                            poster_frame_index = ?3
                      WHERE id = ?4",
                    params![end, next_poster, next_frame, episode_id],
                )
                .await?;

            let to = (
                edit.season.unwrap_or(cur_season),
                edit.episode_no.unwrap_or(cur_no),
            );
            self.place_episode_in_slot(series_id, episode_id, (cur_season, cur_no), to, false)
                .await?;
            Ok(true)
        }
        .await;

        match outcome {
            Ok(v) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 剧集内上移 / 下移：**集号 ±1**，目标槽被占则对调。
    ///
    /// 用户 2026-11-02 第 5 条：「上移,下移逻辑调整. … 5 上移应该是 4, 4 再上移和 3 互换,
    /// 这样才符合逻辑」。
    ///
    /// 旧实现取的是「同季内最近的另一集」（`episode_no < no ORDER BY DESC LIMIT 1`）：
    /// 集号一旦有断层（1、3、5），第 5 集上移会**跨过 4 直接落到 3** —— 一次点击跳两号，
    /// 与「移动一格」的直觉不符，用户读作「逻辑错」。
    /// 现在目标槽恒为 `no ∓ 1`：
    ///
    /// - 目标槽**空**（断层）⇒ 直接落到该号（5 上移 = 4）；
    /// - 目标槽**有**另一集 ⇒ 对调集号（4 再上移与 3 互换）。
    ///
    /// 边界（返回 `Ok(false)`，由前端把按钮置灰而不是弹错）：
    /// 上移时 `no <= 1`；下移时**本集已是同季最大集号** —— 用户同条
    /// 「考虑 5 是否要支持下移,如果不需要,这时候应该灰度」，最后一行的「下移」
    /// 不提供（下移只对调、不延长集号，否则点一下会凭空多出一个号）。
    ///
    /// **不重排全季**：集号允许不连续，重排成 1..N 会把用户改过的号无声抹平。
    pub async fn move_episode(&self, episode_id: i64, up: bool) -> libsql::Result<bool> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let outcome: libsql::Result<bool> = async {
            let cur = self
                .row_opt(
                    "SELECT series_id, season, episode_no FROM media_episode WHERE id = ?1",
                    params![episode_id],
                )
                .await?;
            let Some(r) = cur else {
                return Ok(false);
            };
            let series_id: i64 = r.get(0)?;
            let season: i64 = r.get(1)?;
            let no: i64 = r.get(2)?;

            if up {
                if no <= 1 {
                    return Ok(false); // 边界：已经是第一集
                }
            } else {
                // 边界：本集已是同季最大集号（下移只对调，不延长集号）
                let has_later = self
                    .row_opt(
                        "SELECT episode_no FROM media_episode
                          WHERE series_id = ?1 AND season = ?2 AND episode_no > ?3
                          ORDER BY episode_no ASC LIMIT 1",
                        params![series_id, season, no],
                    )
                    .await?;
                if has_later.is_none() {
                    return Ok(false);
                }
            }

            let target = if up { no - 1 } else { no + 1 };
            self.place_episode_in_slot(series_id, episode_id, (season, no), (season, target), true)
                .await
        }
        .await;

        match outcome {
            Ok(v) => {
                self.conn.execute("COMMIT", ()).await?;
                Ok(v)
            }
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 把一条分集放到指定槽位。
    ///
    /// `allow_swap` 决定目标槽被同剧另一条占用时的行为 —— **两种语义不能混用**：
    ///
    /// - `true`（上移 / 下移）：用户**显式移动一格**，他要的就是「4 再上移和 3 互换」
    ///   （用户 2026-11-02 第 5 条原话）⇒ 对调两条的槽位。
    /// - `false`（手工改集号）：用户说的是「把这一条放到第 N 位」，**没有要求动别人**。
    ///   隐式对调会改写一条他根本没编辑的记录 —— BUG-720（用户 2026-11-02 第 5 条复报）：
    ///   「8(X) 已知存在, 修改为 1(正确号)」时系统回「保存后两集将对调」，用户判定
    ///   「这部分逻辑完全错误，当成正确逻辑处理」。
    ///
    /// 那撞号时到底怎么办？三条路都被用户否掉了，只剩一条：
    ///   - 拒绝并让用户先改别人 → 违反「强改集号不允许存在任何限制」（第一次复报）；
    ///   - 同号两行并存 → 「2 个第一集选集是绝对禁止的」（第二次复报）；
    ///   - 隐式对调 → 「这部分逻辑完全错误」（第 5 条复报）。
    /// ⇒ **并入那一集**：一集恒一行，另一份内容降为该集的备用源（视频）或挂图（图片）。
    ///   这正是用户反复强调的「多源、多视频全是允许的」—— 多源是**同一行下面的来源**，
    ///   不是第二行选集。
    ///
    /// 合并方向：本条是用户**正在编辑**的那一行（标题 / 跳过段 / 主图刚写完），必须留下；
    /// 目标槽的占用者退场 —— 它的主内容降为备用源、它的备用源与挂图改归属到本条。
    /// 于是「把第 8 集改成第 1 集」的结果是：第 1 集仍只有一行，里面两个可播内容。
    ///
    /// 为什么对调路径需要「哨兵」：`UNIQUE(series_id, season, episode_no)` 是**立即**约束，
    /// 两条 UPDATE 必然在中途撞车（第一条写下去时第二条还占着目标槽）。
    /// 故先把本条挪到一个空闲集号（`MIN(episode_no) - 1`，在任何季都空闲）让出槽位，
    /// 再让占用者落到本条的**原槽**，最后本条落到目标槽 —— 三步都不触碰被占用的槽。
    /// 合并路径不需要哨兵：占用者整行删除后目标槽就是空的。
    async fn place_episode_in_slot(
        &self,
        series_id: i64,
        episode_id: i64,
        from: (i64, i64),
        to: (i64, i64),
        allow_swap: bool,
    ) -> libsql::Result<bool> {
        if from == to {
            return Ok(false);
        }
        /*
         * BUG-720（第三次复报）（用户 2026-11-03）：「**第一集是唯一的**，多源、多视频、
         * 多多多全是允许的……**2 个第一集选集是绝对禁止的**」。上一版在这里「直接落号、
         * 撞了也落」，于是同号两行并存 —— 那正是截图里两个「第一集」的来源。
         *
         * 现在按 `allow_swap` 分两条路：
         * - `false`（手工改集号）⇒ 目标槽已占则**并入那一集**（见上面的合并步骤），
         *   一集恒一行，多出来的内容成为该集的备用源 / 挂图。
         * - `true`（上移 / 下移）⇒ 对调。那是用户 2026-11-02 亲口要的「4 再上移和 3 互换」，
         *   显式移动的语义就是交换位置，与「改集号」不是同一件事。
         */
        let occupant = self
            .row_opt(
                "SELECT id, item_id, poster_item_id FROM media_episode
                  WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3 AND id <> ?4
                  ORDER BY id ASC LIMIT 1",
                params![series_id, to.0, to.1, episode_id],
            )
            .await?;
        match occupant {
            Some(o) => {
                let other_id: i64 = o.get(0)?;
                let other_item: i64 = o.get(1)?;
                let other_poster: Option<i64> = o.get(2)?;
                if !allow_swap {
                    // ── 手工改集号撞号 ⇒ 并入目标槽那一行（一集恒一行）──
                    // ① 占用者的主内容降级：视频 → 备用源；其余（图片/未知）→ 挂图。
                    let kind: Option<String> = match self
                        .row_opt(
                            "SELECT kind FROM media_item WHERE id = ?1",
                            params![other_item],
                        )
                        .await?
                    {
                        Some(r) => Some(r.get::<String>(0)?),
                        None => None,
                    };
                    if kind.as_deref() == Some("video") {
                        self.conn
                            .execute(
                                "INSERT OR IGNORE INTO media_episode_source
                                     (episode_id, item_id, created_at)
                                 VALUES (?1, ?2, ?3)",
                                params![episode_id, other_item, now_secs()],
                            )
                            .await?;
                    } else {
                        self.add_episode_image(episode_id, other_item).await?;
                    }
                    // ② 占用者挂着的备用源 / 挂图改归属（`item_id` 全表 UNIQUE，
                    //    只能改不能插副本；搬不动的随占用者一起删）。
                    self.conn
                        .execute(
                            "UPDATE OR IGNORE media_episode_source SET episode_id = ?1
                              WHERE episode_id = ?2",
                            params![episode_id, other_id],
                        )
                        .await?;
                    self.conn
                        .execute(
                            "UPDATE OR IGNORE media_episode_image SET episode_id = ?1
                              WHERE episode_id = ?2",
                            params![episode_id, other_id],
                        )
                        .await?;
                    // ③ 用户设过的跳过段 / 集级主图：本条空着就接过来（已有值以本条为准）。
                    //    BUG-753：区间按来源搬 —— 只搬本条**还没有的**来源，避免两组叠加。
                    self.conn
                        .execute(
                            "INSERT OR IGNORE INTO media_episode_skip_segment
                                 (episode_id, item_id, start_sec, end_sec)
                             SELECT ?1, item_id, start_sec, end_sec
                               FROM media_episode_skip_segment
                              WHERE episode_id = ?2
                                AND item_id NOT IN (SELECT item_id
                                                      FROM media_episode_skip_segment
                                                     WHERE episode_id = ?1)",
                            params![episode_id, other_id],
                        )
                        .await?;
                    self.conn
                        .execute(
                            "DELETE FROM media_episode_skip_segment WHERE episode_id = ?1",
                            params![other_id],
                        )
                        .await?;
                    if let Some(v) = other_poster {
                        self.conn
                            .execute(
                                "UPDATE media_episode SET poster_item_id = ?2
                                  WHERE id = ?1 AND poster_item_id IS NULL",
                                params![episode_id, v],
                            )
                            .await?;
                    }
                    // ④ 占用者退场（`trg_media_episode_cleanup_sources` 顺手清残留备用源）。
                    self.conn
                        .execute("DELETE FROM media_episode WHERE id = ?1", params![other_id])
                        .await?;
                    // ⑤ 本条落到目标槽（占用者已走，槽位空出）。
                    self.conn
                        .execute(
                            "UPDATE media_episode SET season = ?1, episode_no = ?2 WHERE id = ?3",
                            params![to.0, to.1, episode_id],
                        )
                        .await?;
                    // ⑥ 防御：主条目不得出现在自己的备用源里（BUG-113 同款门禁）。
                    self.conn
                        .execute(
                            "DELETE FROM media_episode_source
                              WHERE episode_id = ?1
                                AND item_id = (SELECT item_id FROM media_episode WHERE id = ?1)",
                            params![episode_id],
                        )
                        .await?;
                    return Ok(true);
                }
                let sentinel: i64 = self
                    .count_one(
                        "SELECT COALESCE(MIN(episode_no), 1) - 1 FROM media_episode WHERE series_id = ?1",
                        params![series_id],
                    )
                    .await?;
                // ① 本条让出原槽
                self.conn
                    .execute(
                        "UPDATE media_episode SET episode_no = ?1 WHERE id = ?2",
                        params![sentinel, episode_id],
                    )
                    .await?;
                // ② 占用者搬到本条的原槽
                self.conn
                    .execute(
                        "UPDATE media_episode SET season = ?1, episode_no = ?2 WHERE id = ?3",
                        params![from.0, from.1, other_id],
                    )
                    .await?;
                // ③ 本条落到目标槽
                self.conn
                    .execute(
                        "UPDATE media_episode SET season = ?1, episode_no = ?2 WHERE id = ?3",
                        params![to.0, to.1, episode_id],
                    )
                    .await?;
            }
            None => {
                self.conn
                    .execute(
                        "UPDATE media_episode SET season = ?1, episode_no = ?2 WHERE id = ?3",
                        params![to.0, to.1, episode_id],
                    )
                    .await?;
            }
        }
        Ok(true)
    }

    // ---- 内容类型（BUG-1283 / 方案 D）----

    /// 全部内容类型（含禁用项，供设置页管理）。按 `sort, code` 稳定排序。
    pub async fn content_types(&self) -> libsql::Result<Vec<ContentTypeMeta>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT code, label, playable, sort, builtin, enabled
                   FROM media_content_type ORDER BY sort, code",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(ContentTypeMeta {
                code: r.get(0)?,
                label: r.get(1)?,
                playable: r.get::<i64>(2)? != 0,
                sort: r.get(3)?,
                builtin: r.get::<i64>(4)? != 0,
                enabled: r.get::<i64>(5)? != 0,
            });
        }
        Ok(out)
    }

    /// 启用项的 code 列表（写路径校验真源）。一条查询、零 N+1。
    pub async fn enabled_content_type_codes(&self) -> libsql::Result<Vec<String>> {
        let stmt = self
            .conn
            .prepare("SELECT code FROM media_content_type WHERE enabled = 1 ORDER BY sort, code")
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get(0)?);
        }
        Ok(out)
    }

    /// 单条可播性（读路径）：未知 code 返回 `None`，调用方按**不可直放**处理，
    /// 禁止把脏值当成可播放（BUG-258「非法状态不可表达」同纪律）。
    pub async fn content_type_playable(&self, code: &str) -> libsql::Result<Option<bool>> {
        let r = self
            .row_opt(
                "SELECT playable FROM media_content_type WHERE code = ?1",
                params![code.to_string()],
            )
            .await?;
        match r {
            Some(r) => Ok(Some(r.get::<i64>(0)? != 0)),
            None => Ok(None),
        }
    }

    /// 新增自定义类型。内置 code 冲突由 SQLite 主键拒绝（500 → 路由层转 409）。
    pub async fn create_content_type(
        &self,
        code: &str,
        label: &str,
        playable: bool,
        sort: i64,
    ) -> libsql::Result<()> {
        self.conn
            .execute(
                "INSERT INTO media_content_type(code, label, playable, sort, builtin, enabled)
                 VALUES (?1, ?2, ?3, ?4, 0, 1)",
                params![
                    code.to_string(),
                    label.to_string(),
                    if playable { 1i64 } else { 0 },
                    sort
                ],
            )
            .await?;
        Ok(())
    }

    /// 改 label / playable / sort / enabled；code 是落库值，**禁止改**（存量靠它定位）。
    pub async fn update_content_type(
        &self,
        code: &str,
        label: Option<&str>,
        playable: Option<bool>,
        sort: Option<i64>,
        enabled: Option<bool>,
    ) -> libsql::Result<bool> {
        let row = self
            .row_opt(
                "SELECT label, playable, sort, enabled FROM media_content_type WHERE code = ?1",
                params![code.to_string()],
            )
            .await?;
        let Some(r) = row else { return Ok(false) };
        let cur_label: String = r.get(0)?;
        let cur_playable: i64 = r.get(1)?;
        let cur_sort: i64 = r.get(2)?;
        let cur_enabled: i64 = r.get(3)?;
        self.conn
            .execute(
                "UPDATE media_content_type
                    SET label = ?1, playable = ?2, sort = ?3, enabled = ?4
                  WHERE code = ?5",
                params![
                    label.map(str::to_string).unwrap_or(cur_label),
                    playable.map(|v| if v { 1i64 } else { 0 }).unwrap_or(cur_playable),
                    sort.unwrap_or(cur_sort),
                    enabled.map(|v| if v { 1i64 } else { 0 }).unwrap_or(cur_enabled),
                    code.to_string(),
                ],
            )
            .await?;
        Ok(true)
    }

    /// 删除自定义类型；内置项**只禁用不删**（用户裁定）。
    /// 删除时把存量 `media_item.content_type` 回填到 `other`，
    /// 避免留下指向不存在类型的脏值（「非法状态不可表达」）。
    pub async fn delete_content_type(&self, code: &str) -> libsql::Result<ContentTypeDeleteResult> {
        let row = self
            .row_opt(
                "SELECT builtin FROM media_content_type WHERE code = ?1",
                params![code.to_string()],
            )
            .await?;
        let Some(r) = row else {
            return Ok(ContentTypeDeleteResult::NotFound);
        };
        if r.get::<i64>(0)? != 0 {
            return Ok(ContentTypeDeleteResult::Builtin);
        }
        self.conn
            .execute(
                "UPDATE media_item SET content_type = 'other' WHERE content_type = ?1",
                params![code.to_string()],
            )
            .await?;
        self.conn
            .execute(
                "DELETE FROM media_content_type WHERE code = ?1 AND builtin = 0",
                params![code.to_string()],
            )
            .await?;
        Ok(ContentTypeDeleteResult::Deleted)
    }

    // ---- 标签 ----

    /// 全部标签 + 使用计数（BUG-259 根因 3）。
    ///
    /// 旧实现是 **1 + 2N 条语句**：先取全部标签，再对每个标签单独发两条
    /// `COUNT(*)`（条目侧 / 剧集侧）——标签一多（实测 N=5000 → 10001 条语句），
    /// 每次刷新都要等数秒。现在改为**一条**聚合查询：`media_tag` 左联两个
    /// 「按 `tag_id` 分组计数」的子查询，一次取回全部计数，语句数与 N 无关。
    ///
    /// **为什么是单条 LEFT JOIN 而不是「两次 GROUP BY 后在 Rust 里合并」**：
    ///   - 一条语句在协议层就只有一次往返，合并计数这类纯集合运算没有理由搬到应用层；
    ///   - `LEFT JOIN`（而非 `FULL OUTER JOIN`）在所有 SQLite/libsql 版本都可用，
    ///     无版本兼容性顾虑；
    ///   - 计数子查询先 `GROUP BY` 再联接，不会因关联表多行导致标签行膨胀。
    ///
    /// **0 计数标签必须出现在结果里**：`LEFT JOIN` 保证没有任何挂载的标签照样成行，
    /// `COALESCE` 把空计数补成 0。BUG-068 的「0 计数不渲染」是**展示层**行为，
    /// SQL 层不得丢行。
    pub async fn list_tags(&self) -> libsql::Result<Vec<TagView>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT t.id, t.name, t.color,
                        COALESCE(ic.cnt, 0), COALESCE(sc.cnt, 0)
                   FROM media_tag AS t
                   LEFT JOIN (SELECT tag_id, COUNT(*) AS cnt
                                FROM media_item_tag GROUP BY tag_id) AS ic
                     ON ic.tag_id = t.id
                   LEFT JOIN (SELECT tag_id, COUNT(*) AS cnt
                                FROM media_series_tag GROUP BY tag_id) AS sc
                     ON sc.tag_id = t.id
                  ORDER BY t.name COLLATE NOCASE",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(TagView {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                item_count: r.get(3)?,
                series_count: r.get(4)?,
            });
        }
        Ok(out)
    }

    async fn count_one(
        &self,
        sql: &str,
        p: impl libsql::params::IntoParams,
    ) -> libsql::Result<i64> {
        let mut rows = self.conn.prepare(sql).await?.query(p).await?;
        match rows.next().await? {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 新建标签（重名返回已存在的 id，便于前端幂等调用）。
    ///
    /// BUG-189：同 `create_series` —— 用 `INSERT ... RETURNING id` 取新 id，避免
    /// 「先 INSERT、再单独 `SELECT last_insert_rowid()`」的连接级竞态（共享连接下并发交错
    /// 会返回他人/他表的 rowid，导致前端把标签挂到错误 id 上）。
    pub async fn create_tag(&self, name: &str, color: Option<&str>) -> libsql::Result<i64> {
        if name.chars().count() > MAX_TAG_CHARS {
            return Err(libsql::Error::Misuse(format!(
                "tag name exceeds {MAX_TAG_CHARS} chars"
            )));
        }
        // BUG-906：标签名大小写不敏感去重。schema 的 `UNIQUE(name)` 走 SQLite 默认
        // TEXT 比较，大小写敏感，导致 `ai成人短剧` 与 `Ai成人短剧` 被判为两条标签。
        // 落盘仍保留原始 name（显示不变），仅查重走 `lower(name)`，从根上杜绝新重复。
        let norm = name.to_lowercase();
        let row = self
            .row_opt(
                "SELECT id FROM media_tag WHERE lower(name) = ?1",
                params![norm],
            )
            .await?;
        if let Some(r) = row {
            return r.get(0);
        }
        let row = self
            .row_opt(
                "INSERT INTO media_tag (name, color) VALUES (?1, ?2) RETURNING id",
                params![name.to_string(), color.map(str::to_string)],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 重命名标签 / 改色。
    pub async fn update_tag(&self, id: i64, name: Option<&str>, color: Option<&str>) -> libsql::Result<bool> {
        if let Some(n) = name {
            if n.chars().count() > MAX_TAG_CHARS {
                return Err(libsql::Error::Misuse(format!(
                    "tag name exceeds {MAX_TAG_CHARS} chars"
                )));
            }
        }
        let row = self
            .row_opt("SELECT name, color FROM media_tag WHERE id = ?1", params![id])
            .await?;
        let Some(r) = row else { return Ok(false) };
        let cur_name: String = r.get(0)?;
        let cur_color: Option<String> = r.get(1)?;
        let new_name = name.map(str::to_string).unwrap_or(cur_name);
        // BUG-906：重命名不得制造大小写重复标签——目标名归一后若与别的标签冲突则拒绝。
        if name.is_some() {
            let norm = new_name.to_lowercase();
            let clash = self
                .row_opt(
                    "SELECT id FROM media_tag WHERE lower(name) = ?1 AND id != ?2",
                    params![norm, id],
                )
                .await?;
            if clash.is_some() {
                return Ok(false);
            }
        }
        let new_color = color.map(str::to_string).or(cur_color);
        self.conn
            .execute(
                "UPDATE media_tag SET name = ?1, color = ?2 WHERE id = ?3",
                params![new_name, new_color, id],
            )
            .await?;
        Ok(true)
    }

    /// 删除标签（关联一并解除）。
    pub async fn delete_tag(&self, id: i64) -> libsql::Result<()> {
        self.conn
            .execute("DELETE FROM media_item_tag WHERE tag_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_series_tag WHERE tag_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_tag WHERE id = ?1", params![id])
            .await?;
        Ok(())
    }

    /// BUG-1254（WM4）：读回一条内容已挂的标签 id（来源行功能标记入口的既有态）。
    /// 纯读，不建新表、不改 verdict——`media_item_tag` 是 tag 关联的唯一真源。
    pub async fn get_item_tag_ids(&self, item_id: i64) -> libsql::Result<Vec<i64>> {
        let stmt = self
            .conn
            .prepare("SELECT tag_id FROM media_item_tag WHERE item_id = ?1 ORDER BY tag_id")
            .await?;
        let mut rows = stmt.query(params![item_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get::<i64>(0)?);
        }
        Ok(out)
    }

    /// 全量重设某内容的标签集合（BUG-259 现象 4）。
    ///
    /// 事务语义（与 [`Store::switch_episode_source`] 同一套先例）：1 次 `DELETE`
    /// + N 次 `INSERT` 同处一个 `BEGIN IMMEDIATE`，中途任何一步失败即整体
    /// `ROLLBACK` —— 该条目的标签集合要么全旧、要么全新，绝不出现
    /// 「先清后写、写了一半就断」的半套标签。
    pub async fn set_item_tags(&self, item_id: i64, tag_ids: &[i64]) -> libsql::Result<()> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let res = async {
            self.conn
                .execute(
                    "DELETE FROM media_item_tag WHERE item_id = ?1",
                    params![item_id],
                )
                .await?;
            for tid in tag_ids {
                self.conn
                    .execute(
                        "INSERT OR IGNORE INTO media_item_tag (item_id, tag_id) VALUES (?1, ?2)",
                        params![item_id, *tid],
                    )
                    .await?;
            }
            Ok::<(), libsql::Error>(())
        }
        .await;
        match res {
            Ok(()) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(()),
                // COMMIT 失败同样要回滚（await 不能省：execute 返回 Future，
                // 不 poll 就不会执行 —— ROLLBACK 不 await 等于没回滚）。
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// BUG-1274（WM10）：标记项列表 + 挂载计数。
    ///
    /// 与 [`Store::list_tags`] 同型：`LEFT JOIN` 保证 0 计数项照样成行，
    /// 否则「新建了标记却看不到」会再次出现。
    pub async fn list_marks(&self) -> libsql::Result<Vec<MarkView>> {
        let stmt = self
            .conn
            .prepare(
                "SELECT m.id, m.name, m.color, COALESCE(c.cnt, 0)
                   FROM media_mark AS m
                   LEFT JOIN (SELECT mark_id, COUNT(*) AS cnt
                                FROM media_item_mark GROUP BY mark_id) AS c
                     ON c.mark_id = m.id
                  ORDER BY m.name COLLATE NOCASE",
            )
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(MarkView {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                item_count: r.get(3)?,
            });
        }
        Ok(out)
    }

    /// BUG-1274（WM10）：新建标记项；重名（大小写不敏感）返回已有 id。
    ///
    /// 与 `create_tag` 同一套幂等语义（BUG-906 的教训：`UNIQUE(name)` 是大小写敏感的，
    /// 查重必须走 `lower(name)`，否则 `ai短剧` / `Ai短剧` 会变成两条标记）。
    pub async fn create_mark(&self, name: &str, color: Option<&str>) -> libsql::Result<i64> {
        if name.chars().count() > MAX_MARK_CHARS {
            return Err(libsql::Error::Misuse(format!(
                "mark name exceeds {MAX_MARK_CHARS} chars"
            )));
        }
        let norm = name.to_lowercase();
        if let Some(r) = self
            .row_opt("SELECT id FROM media_mark WHERE lower(name) = ?1", params![norm])
            .await?
        {
            return r.get(0);
        }
        let row = self
            .row_opt(
                "INSERT INTO media_mark (name, color) VALUES (?1, ?2) RETURNING id",
                params![name.to_string(), color.map(str::to_string)],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// BUG-1274（WM10）：删除标记项（挂载一并解除）。
    pub async fn delete_mark(&self, id: i64) -> libsql::Result<()> {
        self.conn
            .execute("DELETE FROM media_item_mark WHERE mark_id = ?1", params![id])
            .await?;
        self.conn
            .execute("DELETE FROM media_mark WHERE id = ?1", params![id])
            .await?;
        Ok(())
    }

    // ---- BUG-1250 黑名单标识：全局水印文字规则（与标记/标签零共享）----

    /// 列出全部名单项（按创建时间正序），带三态 state。
    pub async fn list_watermark_blacklist(&self) -> libsql::Result<Vec<BlacklistView>> {
        let stmt = self
            .conn
            .prepare("SELECT id, text, state, created_at FROM watermark_blacklist ORDER BY id")
            .await?;
        let mut rows = stmt.query(()).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(BlacklistView {
                id: r.get(0)?,
                text: r.get(1)?,
                state: r.get(2)?,
                created_at: r.get(3)?,
            });
        }
        Ok(out)
    }

    /// 新增名单项并指定三态；重名（ASCII 大小写折叠）幂等，同时把 state 更新到该项。
    ///
    /// 存原文（trim 后的输入），折叠只用于查重；界面与 `matchedText` 不能把
    /// 用户输入的 `HUANGHUO.TV` 静默改写成 `huanghuo.tv`（BUG-1250）。
    pub async fn create_watermark_blacklist(
        &self,
        text: &str,
        state: &str,
    ) -> libsql::Result<i64> {
        let cleaned = text.trim();
        let state = watermark_list_state_or_black(state).to_string();
        let folded: String = cleaned
            .chars()
            .map(|c| if c.is_ascii_uppercase() { c.to_ascii_lowercase() } else { c })
            .collect();
        {
            let stmt = self
                .conn
                .prepare("SELECT id, text FROM watermark_blacklist")
                .await?;
            let mut rows = stmt.query(()).await?;
            while let Some(r) = rows.next().await? {
                let id: i64 = r.get(0)?;
                let existing: String = r.get(1)?;
                let existing_folded: String = existing
                    .chars()
                    .map(|c| if c.is_ascii_uppercase() { c.to_ascii_lowercase() } else { c })
                    .collect();
                if existing_folded == folded {
                    self.conn
                        .execute(
                            "UPDATE watermark_blacklist SET state = ?2 WHERE id = ?1",
                            params![id, state],
                        )
                        .await?;
                    return Ok(id);
                }
            }
        }
        let row = self
            .row_opt(
                "INSERT INTO watermark_blacklist (text, state, created_at) \
                 VALUES (?1, ?2, unixepoch()) RETURNING id",
                params![cleaned, state],
            )
            .await?;
        match row {
            Some(r) => r.get(0),
            None => Ok(0),
        }
    }

    /// 改名单项三态（PATCH 端点用）；非法 state 归 black，绝不建第四态。
    pub async fn set_watermark_list_state(&self, id: i64, state: &str) -> libsql::Result<bool> {
        let state = watermark_list_state_or_black(state);
        self.conn
            .execute(
                "UPDATE watermark_blacklist SET state = ?2 WHERE id = ?1",
                params![id, state],
            )
            .await?;
        Ok(true)
    }

    /// 删除黑名单项。
    pub async fn delete_watermark_blacklist(&self, id: i64) -> libsql::Result<()> {
        self.conn
            .execute("DELETE FROM watermark_blacklist WHERE id = ?1", params![id])
            .await?;
        Ok(())
    }

    /// BUG-1274（WM10）：回读某 item 已挂标记 id（纯读；item 不存在返回空集合）。
    pub async fn get_item_mark_ids(&self, item_id: i64) -> libsql::Result<Vec<i64>> {
        let stmt = self
            .conn
            .prepare("SELECT mark_id FROM media_item_mark WHERE item_id = ?1 ORDER BY mark_id")
            .await?;
        let mut rows = stmt.query(params![item_id]).await?;
        let mut out = Vec::new();
        while let Some(r) = rows.next().await? {
            out.push(r.get(0)?);
        }
        Ok(out)
    }

    /// BUG-1274（WM10）：全量重设 item 的标记集合。
    ///
    /// 事务语义与 [`Store::set_item_tags`] 完全一致：1 次 DELETE + N 次 INSERT 同处
    /// 一个 `BEGIN IMMEDIATE`，失败整体 ROLLBACK —— 不会出现「清了一半」。
    pub async fn set_item_marks(&self, item_id: i64, mark_ids: &[i64]) -> libsql::Result<()> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let res = async {
            self.conn
                .execute(
                    "DELETE FROM media_item_mark WHERE item_id = ?1",
                    params![item_id],
                )
                .await?;
            for mid in mark_ids {
                self.conn
                    .execute(
                        "INSERT OR IGNORE INTO media_item_mark (item_id, mark_id) VALUES (?1, ?2)",
                        params![item_id, *mid],
                    )
                    .await?;
            }
            Ok::<(), libsql::Error>(())
        }
        .await;
        match res {
            Ok(()) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(()),
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 全量重设某剧集的标签集合（BUG-259 现象 4）。
    ///
    /// 事务语义同 [`Store::set_item_tags`]：先清后写在同一个 `BEGIN IMMEDIATE` 内，
    /// 中途失败整体 `ROLLBACK`，不留半套标签。
    pub async fn set_series_tags(&self, series_id: i64, tag_ids: &[i64]) -> libsql::Result<()> {
        self.conn.execute("BEGIN IMMEDIATE", ()).await?;
        let res = async {
            self.conn
                .execute(
                    "DELETE FROM media_series_tag WHERE series_id = ?1",
                    params![series_id],
                )
                .await?;
            for tid in tag_ids {
                self.conn
                    .execute(
                        "INSERT OR IGNORE INTO media_series_tag (series_id, tag_id) VALUES (?1, ?2)",
                        params![series_id, *tid],
                    )
                    .await?;
            }
            Ok::<(), libsql::Error>(())
        }
        .await;
        match res {
            Ok(()) => match self.conn.execute("COMMIT", ()).await {
                Ok(_) => Ok(()),
                Err(e) => {
                    let _ = self.conn.execute("ROLLBACK", ()).await;
                    Err(e)
                }
            },
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", ()).await;
                Err(e)
            }
        }
    }

    /// 从一批 TG 消息的 caption 中收集 `#标签`（按消息顺序、跨消息去重）。
    ///
    /// 读的是 `media_message.caption`（**真实 caption**），而不是 `media_item.title`
    /// —— 后者在 caption 为空时退化为落盘文件名，会让文件名里的 `#` 混成标签。
    /// `max` 为当次收集上限，防止个别刷屏消息带来成百上千标签。
    pub async fn collect_hash_tags(
        &self,
        chat_id: i64,
        message_ids: &[i64],
        max: usize,
    ) -> libsql::Result<Vec<String>> {
        let mut out: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for mid in message_ids {
            if out.len() >= max {
                break;
            }
            let row = self
                .row_opt(
                    "SELECT caption FROM media_message WHERE channel_id = ?1 AND message_id = ?2",
                    params![chat_id, *mid],
                )
                .await?;
            let Some(r) = row else { continue };
            let caption: Option<String> = r.get(0)?;
            let Some(caption) = caption else { continue };
            for t in extract_hash_tags(&caption) {
                if out.len() >= max {
                    break;
                }
                if seen.insert(t.to_lowercase()) {
                    out.push(t);
                }
            }
        }
        Ok(out)
    }

    /// 取本批消息里**第一条非空 caption**（按入队顺序）。
    ///
    /// 成剧时用它切出剧集标题与介绍（此前剧集名直接取频道名，真实标题从未被使用）。
    pub async fn first_caption(
        &self,
        chat_id: i64,
        message_ids: &[i64],
    ) -> libsql::Result<Option<String>> {
        for mid in message_ids {
            let row = self
                .row_opt(
                    "SELECT caption FROM media_message WHERE channel_id = ?1 AND message_id = ?2",
                    params![chat_id, *mid],
                )
                .await?;
            let Some(r) = row else { continue };
            let caption: Option<String> = r.get(0)?;
            if let Some(c) = caption.filter(|c| !c.trim().is_empty()) {
                return Ok(Some(c));
            }
        }
        Ok(None)
    }

    /// BUG-378：按**消息事实**（`media_message`）取一条消息的权威相册组与组级
    /// caption（原串，未规范化）。
    ///
    /// 为什么不能信任务行 `(group_id, items)`：
    /// - `items` 只是**当时入队**的消息集合 —— 相册的 caption 常只挂一条，
    ///   单条/子集任务的 items 不含它 ⇒ 组级剧名取空 ⇒ 键退化成
    ///   `tg:group:{…}`，与整组任务的 `tg:named:{剧名}` 是两个命名空间
    ///   ⇒ 同相册裂成两部剧（生产实例：《时停手表》EP1-3，EP3 落进 266，
    ///   EP1/EP2 在 486，用户侧 EP3「丢失」）；
    /// - 任务行 `group_id` 是入队那一刻的快照，可能与消息事实不一致
    ///   （实测同一相册：任务行 108 vs `media_message` 权威 109）。
    ///
    /// 返回 `(权威组, 组级首条非空 caption)`；`media_message` 没有这条消息的行
    /// 时返回 `(None, None)`，调用方用任务行值兜底（与旧行为等价的下探）。
    pub async fn tg_group_facts(
        &self,
        chat_id: i64,
        message_id: i64,
    ) -> libsql::Result<(Option<i64>, Option<String>)> {
        let row = self
            .row_opt(
                "SELECT group_id FROM media_message WHERE channel_id = ?1 AND message_id = ?2",
                params![chat_id, message_id],
            )
            .await?;
        let Some(r) = row else {
            return Ok((None, None));
        };
        let group: Option<i64> = r.get(0)?;
        let Some(g) = group else {
            return Ok((None, None));
        };
        let stmt = self
            .conn
            .prepare(
                "SELECT message_id FROM media_message
                 WHERE channel_id = ?1 AND group_id = ?2 ORDER BY message_id ASC",
            )
            .await?;
        let mut rows = stmt.query(params![chat_id, g]).await?;
        let mut ids = Vec::new();
        while let Some(r) = rows.next().await? {
            ids.push(r.get::<i64>(0)?);
        }
        let caption = self.first_caption(chat_id, &ids).await?;
        Ok((group, caption))
    }

    /// BUG-297：单条消息的**相册组 id**（一列读，不含 caption）。
    ///
    /// 与 [`Self::tg_group_facts`] 的分工：那条要「整组 caption」，会展开组内消息并逐条
    /// 取 caption（O(N) 次查询），只适合每任务/每剧集调用一次；登记路径是**逐条消息**
    /// 调用，用一列读才不会退化成 O(N²)。
    pub async fn message_group_id(
        &self,
        chat_id: i64,
        message_id: i64,
    ) -> libsql::Result<Option<i64>> {
        let row = self
            .row_opt(
                "SELECT group_id FROM media_message WHERE channel_id = ?1 AND message_id = ?2",
                params![chat_id, message_id],
            )
            .await?;
        Ok(row.and_then(|r| r.get::<Option<i64>>(0).ok().flatten()))
    }

    /// 把一批**标签名**并集式归档到剧集（不存在的标签自动创建）。
    ///
    /// 语义是 **union（自动合并）而非替换**：这是「多集/多部剧集标签自动合并去重」
    /// 的关键 —— 后续追加集数时，新集的标签并入旧集已归档的标签，既不清空用户手工
    /// 设过的标签，也不会产生重复关联（`media_series_tag` 主键 + `INSERT OR IGNORE`）。
    /// 返回**本次新增**的关联数（已存在的关联不计数），供日志如实回报。
    pub async fn add_series_tags_by_name(
        &self,
        series_id: i64,
        names: &[String],
    ) -> libsql::Result<usize> {
        let mut added = 0usize;
        for name in names {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            let tag_id = self.create_tag(name, None).await?;
            if tag_id == 0 {
                continue;
            }
            let n = self
                .conn
                .execute(
                    "INSERT OR IGNORE INTO media_series_tag (series_id, tag_id) VALUES (?1, ?2)",
                    params![series_id, tag_id],
                )
                .await?;
            added += n as usize;
        }
        Ok(added)
    }

    /// 把一批**标签名**并集式归档到内容条目（不存在的标签自动创建）。
    ///
    /// 语义与 `add_series_tags_by_name` 完全一致（union 不替换、主键 + IGNORE 去重），
    /// 但目标是 `media_item_tag` —— TG 单条缓存/纯图片组没有剧集可挂，
    /// caption 的 `#标签` 落到**内容**本身（BUG-045：标签收集与成剧解耦）。
    pub async fn add_item_tags_by_name(
        &self,
        item_id: i64,
        names: &[String],
    ) -> libsql::Result<usize> {
        let mut added = 0usize;
        for name in names {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            let tag_id = self.create_tag(name, None).await?;
            if tag_id == 0 {
                continue;
            }
            let n = self
                .conn
                .execute(
                    "INSERT OR IGNORE INTO media_item_tag (item_id, tag_id) VALUES (?1, ?2)",
                    params![item_id, tag_id],
                )
                .await?;
            added += n as usize;
        }
        Ok(added)
    }

    /// 资料库总览统计（首页概览条用）。
    ///
    /// **两个口径，含义不同，不可互相替代**（BUG-125 / BUG-133）：
    ///
    /// | 字段 | 口径 | 含义 |
    /// |---|---|---|
    /// | `disk_bytes` | **磁盘真值**（主口径） | 本机实际落盘的字节，逐条 stat 求和 |
    /// | `total_size` | 登记值（次口径） | `SUM(media_item.size)`，内容在源头的大小 |
    ///
    /// 为什么主口径必须是磁盘真值：清缓存只把 `file_path` 置空、**不清 `size`**
    /// （BUG-051/BUG-096 裁定：清字节永不删条目），故 `total_size` 在清缓存后
    /// **本来就不该变** —— 拿它当「占用空间」会让用户清完缓存发现数字没动，
    /// 误判成「没删成功」。「登记值不变」是正确行为，缺陷在**展示口径**。
    ///
    /// 磁盘真值按 `file_path IS NOT NULL` 逐条 stat（经 `resolve_item_path` 解析，
    /// 覆盖归仓前的下载目录与归仓后的库根两处），**不是**遍历库根目录：
    /// 目录遍历会漏掉尚未归仓的字节、并把无主孤儿文件算进来，与 `cache/stats`
    /// 的口径打架。`file_path IS NOT NULL` 只是数据库的**承诺**，故仍以 stat
    /// 结果为准：文件被外部删掉时该条**不计入**磁盘占用。
    pub async fn library_stats(&self) -> libsql::Result<LibraryStats> {
        let (disk_bytes, on_disk_items, disk_bytes_truncated) = self.disk_usage().await;
        Ok(LibraryStats {
            items: self.count_one("SELECT COUNT(*) FROM media_item", ()).await?,
            videos: self
                .count_one("SELECT COUNT(*) FROM media_item WHERE kind = 'video'", ())
                .await?,
            photos: self
                .count_one("SELECT COUNT(*) FROM media_item WHERE kind = 'photo'", ())
                .await?,
            audios: self
                .count_one("SELECT COUNT(*) FROM media_item WHERE kind = 'audio'", ())
                .await?,
            // BUG-999：侧栏 doc/archive/other 三个分类视图共用 `kind='file'` 这一份
            // 列表（`CATEGORY_TO_KIND` 三落 file），此处给它们一个**同源计数真源**。
            // 三者显示同一个数不是编造 —— 点进去本来就是同一份内容。
            files: self
                .count_one("SELECT COUNT(*) FROM media_item WHERE kind = 'file'", ())
                .await?,
            // BUG-1108 复报：侧栏徽标与剧集墙实际可见行必须同谓词。
            // `GET /api/media/series` 会隐藏 D18 便利序列（`source_key LIKE 'item:%'`），
            // 统计若仍数进这些行，就会出现「徽标 225 / 墙 146」——用户说的三态脱离。
            series: self
                .count_one(
                    "SELECT COUNT(*) FROM media_series \
                     WHERE source_key IS NULL OR source_key NOT LIKE 'item:%'",
                    (),
                )
                .await?,
            // BUG-999 + BUG-1108：收藏侧栏 TAB 与 `GET /api/media/series?favorite=1`
            // 同谓词；后者先排 D18 便利序列再筛收藏，这里必须一致。
            favorites: self
                .count_one(
                    "SELECT COUNT(*) FROM media_series \
                     WHERE favorite = 1 \
                       AND (source_key IS NULL OR source_key NOT LIKE 'item:%')",
                    (),
                )
                .await?,
            tags: self.count_one("SELECT COUNT(*) FROM media_tag", ()).await?,
            total_size: self
                .count_one("SELECT COALESCE(SUM(size), 0) FROM media_item", ())
                .await?,
            disk_bytes,
            on_disk_items,
            disk_bytes_truncated,
        })
    }

    /// 磁盘真值：库内**实际落盘**的字节累计（BUG-125 / BUG-133 主口径）。
    ///
    /// 返回 `(字节, 实际有字节的条目数, 是否被上限截断)`。
    ///
    /// 成本与边界（前端每次进面板都会拉 stats，故必须封顶）：
    ///   - 只 stat `file_path IS NOT NULL` 的行 —— **有登记路径的条目数**，
    ///     不是库根里的文件数，也不是全库行数（未落盘条目 0 次 stat）；
    ///   - `LIMIT DISK_SCAN_LIMIT` 硬上限，超出即置 `truncated` 让前端**如实标注
    ///     「已截断」**，而不是静默少报（静默少报 = 又一次「数字不反映事实」）；
    ///   - 并发封顶 `DISK_SCAN_CONCURRENCY`，避免大库一次性打出上千个
    ///     metadata 请求把运行时打满；
    ///   - 单条 stat 失败（文件已被外部删除 / 无权限）**跳过且不计字节**，
    ///     与 `probe_cached_bytes` 的「有字节」判据一致（零字节文件不算有字节）。
    ///
    /// **不做时间片缓存**：加了 TTL 就可能在「清缓存 → 立刻回看」时读到清之前的
    /// 旧值，正好把 BUG-133 要修的「数字不动」复现回来。壳侧已有
    /// `cached(cacheKey.libraryStats())` 做在途合并与结果缓存，且该端点不在
    /// 任何 1s 轮询路径上（面板只在挂载 / 失效后拉），无需在此再加一层。
    async fn disk_usage(&self) -> (i64, i64, bool) {
        let lib_root = self.library_root().await;
        let mut rows = match self
            .conn
            .query(
                "SELECT file_path FROM media_item \
                 WHERE file_path IS NOT NULL LIMIT ?1",
                params![DISK_SCAN_LIMIT as i64],
            )
            .await
        {
            Ok(r) => r,
            Err(_) => return (0, 0, false),
        };
        let mut paths: Vec<String> = Vec::new();
        // `next()` 返回 `Result<Option<Row>>`：中途出错（I/O 错误等）就停，
        // 已读到的部分照常统计 —— 半个真值远好过整个 0，且不抛给调用方。
        while let Ok(Some(r)) = rows.next().await {
            match r.get::<Option<String>>(0) {
                Ok(Some(p)) => paths.push(p),
                // NULL 行已被 WHERE 过滤；Err = 该行类型异常，跳过而非中断整次统计。
                _ => continue,
            }
        }
        drop(rows);

        // 截断判据：带字节的行数超过本次实际统计的行数 = 有一部分没统计到。
        let total = self
            .count_one("SELECT COUNT(*) FROM media_item WHERE file_path IS NOT NULL", ())
            .await
            .unwrap_or(0);
        let truncated = total > paths.len() as i64;

        let stats = futures::stream::iter(paths.into_iter().map(|p| {
            // 绝对 → 原样（存量/降级），相对 → join 库根（归仓产出）：与所有其它
            // 读字节的路径同走`resolve_item_path`，不在这里另写一套解析规则。
            let abs = crate::cache::resolve_item_path(&lib_root, &p);
            async move { tokio::fs::metadata(abs).await.ok() }
        }))
        .buffer_unordered(DISK_SCAN_CONCURRENCY);

        futures::pin_mut!(stats);
        let (mut bytes, mut items) = (0i64, 0i64);
        while let Some(m) = stats.next().await {
            if let Some(m) = m {
                if m.is_file() && m.len() > 0 {
                    bytes = bytes.saturating_add(m.len() as i64);
                    items += 1;
                }
            }
        }
        (bytes, items, truncated)
    }
}

/// 概览统计。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    pub items: i64,
    pub videos: i64,
    pub photos: i64,
    pub audios: i64,
    /// `kind='file'` 的条目数（BUG-999）。侧栏 `doc`/`archive`/`other` 三个分类
    /// 落的是同一份 `kind='file'` 列表，故三者共用这一个真值。
    ///
    /// 为什么必须补：此前 `LibraryStats` 只有 videos/photos/audios，这三个分类
    /// 「库里有数据、侧栏却没有数字可陈」—— 缺键被渲染侧当成「无数据」而不显示，
    /// 与相邻有数字的 TAB 形成不一致。0 是「确认没有」，缺键是「没有数可陈」，
    /// 两者都不该被用来掩盖一份真实存在的数据。
    pub files: i64,
    pub series: i64,
    /// 收藏剧集数（`media_series.favorite = 1`，BUG-999）。与收藏 TAB 的
    /// `?favorite=1` 过滤同源；收藏是用户标记、不是派生量（BUG-613）。
    pub favorites: i64,
    pub tags: i64,
    /// **登记值**（次口径）：`SUM(media_item.size)`，内容在源头的大小之和。
    ///
    /// 字段名保持不变是**兼容**：老壳读它仍是「登记体积」这个含义，没被悄悄改口径。
    /// 它在清缓存后**不下降**是正确的（BUG-051：清字节不删条目、不清 `size`），
    /// 所以它**不能**当「占用空间」展示 —— 前端必须以 `disk_bytes` 为主口径。
    pub total_size: i64,
    /// **磁盘真值**（主口径，BUG-133）：本机实际落盘的字节数。
    ///
    /// 逐条 stat 求和（见 [`Store::disk_usage`]），故清缓存后**必然下降**。
    pub disk_bytes: i64,
    /// 实际有字节的条目数（磁盘口径下「占了地方的条目」）。
    ///
    /// 与 `items` 的差额 = 尚未落盘 / 字节已清的条目数，界面上单列比让用户
    /// 自己拿两个数相减更省事。
    pub on_disk_items: i64,
    /// `disk_bytes` 是否因超过 [`DISK_SCAN_LIMIT`] 而**只统计了一部分**。
    ///
    /// 为真时界面必须标注「已截断」—— 少报可以，但必须**说出来**，
    /// 否则又是一个「数字不反映事实」（BUG-109 同款）。
    pub disk_bytes_truncated: bool,
}

/// 区分「字段缺省」与「显式 null」。
///
/// PATCH 语义要求：缺省 = 不改动；显式 `null` = 清空该字段。
/// 普通 `Option<T>` 无法区分二者（都反序列化为 `None`），
/// 因此这里把 `field: null` 映射成 `Some(None)`、字段缺省映射成 `None`。
fn nullable<'de, D, T>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

/// 内容局部更新入参。
///
/// 目标 id 来自 URL 路径，**不在请求体里**——否则前端只发 `{poster}` 时
/// 反序列化会因缺 `id` 直接 422。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemPatch {
    pub title: Option<String>,
    /// 介绍：缺省=不改；`null`=**显式清空**（与剧集介绍同一契约 ——
    /// 介绍必须可清，否则设过一次就永远删不掉）。
    #[serde(default, deserialize_with = "nullable")]
    pub description: Option<Option<String>>,
    /// 封面：缺省=不改；`null`=清空；字符串=替换。
    #[serde(default, deserialize_with = "nullable")]
    pub poster: Option<Option<String>>,
    pub duration: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub kind: Option<String>,
    /// 内容类型（②c）：main/pv/pt/omake/trailer/special/other。非枚举值由 handler 拦截 422。
    pub content_type: Option<String>,
    /// 是否带水印（入库冲突对比维度）：0/1。
    pub has_watermark: Option<bool>,
    /// BUG-1085：水印判定三态（0 未标 / 1 仅原厂=优质 / 2 第三方脏）。
    /// `None` = 不改；合法性由 HTTP 层强校验（非法值 422，禁止脏值进列）。
    pub watermark_verdict: Option<i64>,
}

/// 剧集局部更新入参（id 同样来自路径）。
///
/// 每个可空字段都是三态：`None` = 缺省（不改）/ `Some(None)` = 显式 `null`（清空）/
/// `Some(Some(v))` = 改成 v。**`year` 曾是本结构里唯一漏掉该契约的可空字段**
/// （BUG-258：年份只能设、永远清不掉）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesPatch {
    pub title: Option<String>,
    /// 介绍：缺省=不改；`null`=**显式清空**（介绍必须可清，否则设过就永远删不掉）。
    #[serde(default, deserialize_with = "nullable")]
    pub description: Option<Option<String>>,
    /// 类型：缺省=不改；必须是合法枚举（`series` / `collection` / `album`），
    /// 否则 [`Store::update_series`] 报错 —— 脏值不得进列。
    pub kind: Option<String>,
    /// 封面：缺省=不改；`null`=清空（回退到自动推导的首集封面）。
    #[serde(default, deserialize_with = "nullable")]
    pub poster: Option<Option<String>>,
    /// 年份：缺省=不改；`null`=**显式清空**（与介绍/封面同一契约）。
    ///
    /// BUG-258：此前是 `Option<i64>`，`None` 同时意味着「不改」与「清空」，
    /// `update_series` 用 `patch.year.or(s.year)` 保留旧值 —— 于是「填错了
    /// 就再也改不掉」。`media_series.year` 在**原始 DDL** 里（`migrate()` 建表），
    /// 从没有过回填迁移，所以全库为空；而清空又不可表达，两个缺陷叠在一起，
    /// 就是用户看到的「年份是空的，且填了也删不掉」。
    #[serde(default, deserialize_with = "nullable")]
    pub year: Option<Option<i64>>,
    /// 剧集主图（封面）显式指定哪一条内容（BUG-537）：缺省=不改；`null`=清除（回退自动推导）。
    ///
    /// 为什么用**条目 id**而不是 URL：封面必须能跟着内容走（换源、重新抽帧后 URL 会变），
    /// 而且「这张图属于哪部剧」必须可校验 —— 写入时校验它确实是该剧的分集条目，
    /// 否则任意 id 都能挂上来（脏引用比没有更糟）。
    #[serde(default, deserialize_with = "nullable")]
    pub cover_item_id: Option<Option<i64>>,
    /// BUG-1300：视频封面取雪碧图的第几格（0-based）：缺省=不改，`null`=清空。
    ///
    /// 与 `cover_item_id` 同帧成对落库。后端不隐式从派生值回填 —— 派生帧号
    /// 一旦被写回列，就会把「自动跟随」冻结成「显式指定」，与 cover_item_id
    /// 的同名陷阱完全一致（见 `update_series` 里的注释）。
    #[serde(default, deserialize_with = "nullable")]
    pub cover_frame_index: Option<Option<i64>>,
    /// BUG-613：收藏标记（缺省=不改）。布尔没有「清空」态——收藏只有开/关，
    /// 不需要 `Option<Option<_>>` 双层。
    pub favorite: Option<bool>,
}

/// 分集局部更新入参：文本字段 + 槽位（season / episode_no）。`None` = 不改该字段。
///
/// 槽位刻意用 `Option<i64>` 而**不是** `Option<Option<i64>>`：这两列是 NOT NULL，
/// 不存在「清空」语义，只有「不改」与「改成某值」两态（与 poster 那种可空封面不同）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeEdit {
    /// 内容标题：缺省 = 不改；`null` 或纯空白 = **显式清空**（集可以没有标题 ——
    /// 剧集已经有名称了，单集不必再挂一个，见 BUG-200）。
    ///
    /// 此前是 `Option<String>`，注释明写「空标题不可表达」：于是用户在编辑面板里
    /// 清空标题后保存，后端按「不改」处理，表现为「保存了但没变」。改为与 `description`
    /// 同一的双层 Option 契约后，清空才是可表达的。
    /// 有值时**写穿到条目**，分集行不留副本。
    #[serde(default, deserialize_with = "nullable")]
    pub title: Option<Option<String>>,
    /// 介绍：缺省=不改；`null`/空白=**显式清空**（与剧集介绍同一契约），同样写穿到条目。
    #[serde(default, deserialize_with = "nullable")]
    pub description: Option<Option<String>>,
    pub season: Option<i64>,
    pub episode_no: Option<i64>,
    /// 合集范围终点：缺省=不改；`null`=改回单集；数字=改为该终点（必须 > episode_no）。
    #[serde(default, deserialize_with = "nullable")]
    pub episode_no_end: Option<Option<i64>>,
    /// ★ BUG-753 多段跳过覆盖写（**归属来源**：`skip_source_item_id`）。
    /// 缺省 = 不改；`null` = 清空（该来源全集可播）；数组 = 替换并归一化（D2=合并重叠/相邻）。
    #[serde(default, deserialize_with = "nullable")]
    pub skip_segments: Option<Option<Vec<SkipSegment>>>,
    /// ★ BUG-753 这组跳过区间作用于**哪个播放来源**（`media_item` id）。
    /// 缺省 = 本集主条目（向后兼容）；显式给出时必须是本集的来源（主条目或备用源），
    /// 否则 422 —— 写到别集的来源上会让那边莫名跳内容，且此处完全无感。
    pub skip_source_item_id: Option<i64>,
    /// ★ BUG-709 这一集的主图（显式选择的那张图）。
    /// 缺省 = 不改；`null` = 清空（回到自动推导）；数字 = 用该条目当这一集的主图。
    #[serde(default, deserialize_with = "nullable")]
    pub poster_item_id: Option<Option<i64>>,
    /// ★ BUG-1215 L2：这一集主图取该条目的**第几帧**（0-based）。
    /// 缺省 = 不改；`null` = 回到中间帧；数字 = 指定帧。
    /// 只在 `poster_item_id` 指向视频条目时有意义；指向图片时忽略。
    #[serde(default, deserialize_with = "nullable")]
    pub poster_frame_index: Option<Option<i64>>,
}

/// 分集换位方向（`POST /api/media/episodes/:id/move`）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeMove {
    /// `"up"` = 与同季上一集换位；其余值一律按下移处理（前端只发这两个值）。
    pub dir: String,
}

/// 从 caption 解析**集号区间**（BUG-039 冲突2：一个文件含多集的合集视频）。
///
/// 返回 `Some((start, Some(end)))` = 合集区间；`Some((n, None))` = 单集；None = 无集号信号。
/// 识别形态（大小写/全半角不敏感，仅扫第一行——TG caption 的标题行在首行）：
///   - `EP01-02` / `ep1-2` / `EP 03~04`
///   - `第01-02集` / `第1~2集` / `第 3-4 集`
///   - `01-02集合集` / `1-2集`
///   - 单集：`EP07` / `第5集` / `#12`
/// 只在**整段命中**才算集号（如 `1990-2020` 年份区间不满足 ≤ 宽度约束会被拒）：
/// 区间宽度 ≤ 99 且 start ≥ 1，end > start 才是合集；`10-20` 之类歧义交给
/// 占用检测兜底（落位时若与已占区间冲突会自动回退，不会覆盖既有编排）。
/// 把 TG 的 caption 切成「**标题** + **介绍**」。
///
/// TG 频道的书写惯例就是首行标题、其后正文，此前却把整段 caption 塞进 `title`
/// （标题与介绍混在一起），剧集名更是直接取**频道名**（同频道多部剧集同名、
/// caption 里的真实标题从未被使用）。
///
/// 规则（内容无关，纯结构）：
/// - 首行 = 标题；其余非空行合并 = 介绍（`\n` 连接，保留内部换行）；
/// - 标题行的**行尾 `#标签` 不入标题**——标签有独立通道与展示位，重复占位是脏数据；
/// - **但首行的第一个词若是 `#` 词，它就是标题、不参与弹尾**（BUG-156）：真实频道的
///   `#剧名 #演员 #演员` 写法中，行首的 `#` 是「这是剧名」的强信号（标签不会占行首）。
///   此前「无条件弹掉所有行尾 `#` 词」会把这一整行弹空，剧名**在入口处就丢失**，
///   退化成「频道名 · 日期」兜底名（在产库已造成两部剧同名不可分辨）。
/// - 首行为空或剥完标签为空 ⇒ 没有标题（回退由调用方决定），整段退化为介绍；
/// - 标题过长截断到 [`MAX_TITLE_CHARS`]，避免一整段长文顶在标题上。
pub fn split_caption(caption: &str) -> (Option<String>, Option<String>) {
    const MAX_TITLE_CHARS: usize = 120;

    let mut lines = caption.lines();
    let first = lines.next().unwrap_or("").trim();
    let body = lines
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let body = (!body.is_empty()).then_some(body);

    let title = {
        let mut toks: Vec<&str> = first.split_whitespace().collect();
        // BUG-156：`toks[0]` 以 `#` 开头 ⇒ 它是标题，从 `toks[1:]` 起才弹尾。
        // 只弹「行尾标签」而不弹「行首剧名」，两种写法由此各自成立：
        //   `#剧名 #演员`  ->  `#剧名`      （留第一个词）
        //   `标题行 #a #b` ->  `标题行`      （行为完全不变）
        let from = usize::from(toks.first().is_some_and(|t| t.starts_with('#')));
        while toks.len() > from {
            match toks.last() {
                Some(last) if last.starts_with('#') => {
                    toks.pop();
                }
                _ => break,
            }
        }
        toks.join(" ")
    };
    if title.is_empty() {
        return (None, body);
    }
    let title = title.chars().take(MAX_TITLE_CHARS).collect::<String>();
    (Some(title), body)
}

/// 从一条 caption 解析集号 —— 见 routes.rs worker 的对位解析。
pub fn parse_episode_range(caption: &str) -> Option<(i64, Option<i64>)> {
    let first_line = caption.lines().next().unwrap_or("");
    let t = first_line.trim();
    if t.is_empty() {
        return None;
    }
    let is_digit = |c: char| c.is_ascii_digit();
    // 提取字符串里 first..last 的连续数字段
    let nums = |s: &str| -> Vec<i64> {
        let mut out = Vec::new();
        let mut cur = String::new();
        for c in s.chars() {
            if is_digit(c) {
                cur.push(c);
            } else if !cur.is_empty() {
                out.push(cur.parse().unwrap_or(i64::MAX));
                cur.clear();
            }
        }
        if !cur.is_empty() {
            out.push(cur.parse().unwrap_or(i64::MAX));
        }
        out
    };
    let lower = t.to_lowercase();

    // 形态 A：`ep` 前缀（EP01-02 / ep07）
    if let Some(idx) = lower.find("ep") {
        let after = &lower[idx + 2..];
        let head_ok = idx == 0 || !is_digit(lower.chars().nth(idx - 1).unwrap_or(' '));
        let tail = after.chars().next().map(is_digit).unwrap_or(false);
        if head_ok && tail {
            let ns = nums(after);
            if ns.len() == 2 && ns[0] >= 1 && ns[1] > ns[0] && ns[1] - ns[0] <= 99 {
                return Some((ns[0], Some(ns[1])));
            }
            if ns.len() == 1 && ns[0] >= 1 {
                return Some((ns[0], None));
            }
        }
    }
    // 形态 B：`第X(-|~|到)Y集` / `第X集`
    if let Some(b) = t.find('第') {
        let after = &t[b + '第'.len_utf8()..];
        let end_ji = after.find('集');
        if let Some(ji) = end_ji {
            let seg = &after[..ji];
            let ns = nums(seg);
            if ns.len() == 2 && ns[0] >= 1 && ns[1] > ns[0] && ns[1] - ns[0] <= 99 {
                return Some((ns[0], Some(ns[1])));
            }
            if ns.len() == 1 && ns[0] >= 1 {
                return Some((ns[0], None));
            }
        }
    }
    // 形态 C：`NN-MM集合集` / `NN-MM集`（行首数字段 + 连接符 + 集）
    for sep in ['-', '~', '～', '—'] {
        if let Some(dash) = t.find(sep) {
            let before = &t[..dash];
            let after = &t[dash + sep.len_utf8()..];
            let tail_num: String = after.chars().take_while(|c| is_digit(*c)).collect();
            let head_num: String = before
                .chars()
                .rev()
                .take_while(|c| is_digit(*c))
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            let after_tail = &after[tail_num.len()..];
            if !head_num.is_empty() && !tail_num.is_empty() {
                let rest_ok = after_tail.starts_with("集合集")
                    || after_tail.starts_with("集")
                    || after_tail.starts_with("合集");
                let s: i64 = head_num.parse().unwrap_or(0);
                let e: i64 = tail_num.parse().unwrap_or(0);
                if rest_ok && s >= 1 && e > s && e - s <= 99 {
                    return Some((s, Some(e)));
                }
            }
        }
    }
    // 形态 D：`#12`（行内孤立的 # 数字）
    if let Some(h) = t.find('#') {
        let after = &t[h + 1..];
        let ds: String = after.chars().take_while(|c| is_digit(*c)).collect();
        if !ds.is_empty() {
            let n: i64 = ds.parse().unwrap_or(0);
            if n >= 1 {
                return Some((n, None));
            }
        }
    }
    None
}

// ────────────────────────────── 本地目录扫描 ──────────────────────────────

/// 扫描到的本地媒体文件。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size: i64,
    /// 所在目录（相对扫描根，用于推断合集名）。
    pub dir: String,
}

const VIDEO_EXT: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "wmv", "mpg", "mpeg", "ts", "m2ts",
];
const PHOTO_EXT: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "heic"];
const AUDIO_EXT: &[&str] = &["mp3", "flac", "wav", "aac", "m4a", "ogg", "opus"];

/// 按扩展名判定媒体类型；非媒体返回 None。
pub fn classify_ext(ext: &str) -> Option<&'static str> {
    let e = ext.to_ascii_lowercase();
    if VIDEO_EXT.contains(&e.as_str()) {
        return Some("video");
    }
    if PHOTO_EXT.contains(&e.as_str()) {
        return Some("photo");
    }
    if AUDIO_EXT.contains(&e.as_str()) {
        return Some("audio");
    }
    None
}

/// 从 caption 派生「渲染分段」：覆盖整段 caption，标签段 `is_tag=true`。
///
/// 单一真源：后端用与 `extract_hash_tags` 同一套规则派生，`caption_segments`
/// 直接下发给前端渲染，**前端不再写第二份正则**（BUG-069/087 双真源漂移的教训）。
///
/// ★ `rename_all = "camelCase"` 不是风格偏好，是**契约**：本服务 HTTP JSON 一律 camelCase
/// （media.rs 内 40 处同款）。缺了它 Rust 字段 `is_tag` 会原样序列化成 `is_tag`，而前端
/// `TgStoredMessage.captionSegments` 按 `isTag` 读 ⇒ 高亮永远不亮、验收脚本的
/// 「有没有泄漏非命中行」也永远空集（恒绿）。BUG-861 就是这一处缺注引发的假完成。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionSeg {
    /// 该段的原始文本（标签段含前导 `#`）。
    pub text: String,
    /// 是否标签段（前端据此上色 / 绑定点击）。
    pub is_tag: bool,
    /// 仅标签段有值：去 `#` 后的标签名（点选后用于 `?tag=` 精筛）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
}

/// 扫描 caption 中的 `#标签`，返回 `(字节起点, 字节终点, 标签文本)` 三元组。
///
/// BUG-099 拍板（2026-11-06）：**仅 `#` 标识标签**，`《》（）()[]` 一律当普通文字处理，
/// 不再做「成对闭合 / 不跨行」的特殊解析。规则：
///   - `#` 必须是**词首**（行首，或前一字符非字母数字/下划线/`#`），
///     避免把 URL 片段（`http://x/a#b`）、`C#` 之类误判为标签；
///   - 标签体由「标签字符」构成：Unicode 字母数字 + 下划线 + 内部连字符/点/间隔号
///     （`-._·`）+ 括号字形 `《》（）()[]`（视作普通文字，不再成对闭合）；遇空白或
///     上述之外的字符即结束；
///   - 末尾的 `-._·` 剥除（`#tag.` / `#tag-` 是句子标点）；纯括号（如 `《》`）无实义内容则丢弃；
///   - 按**大小写不敏感**去重，保留首次出现的写法（`#Action` 与 `#action` 视为同标签）；
///   - 单标签超过 `MAX_TAG_CHARS` 直接丢弃（超长串多为噪声而非标签）。
/// 单标签字符数上限（BUG-259）：自动提取 `scan_tags`、手动新建 `create_tag`、
/// 重命名 `update_tag` 与两个 HTTP handler 共用同一个值，不许各写一份。
/// 取值沿用 `scan_tags` 原有的 64，**不是新裁定**；单条目标签「数量」上限仍待产品定。
pub(crate) const MAX_TAG_CHARS: usize = 64;

/// 自定义标记项名称上限（BUG-1274 / WM10）。与 `MAX_TAG_CHARS` 同刻度，
/// 但两者是独立体系：改一个不影响另一个。
pub(crate) const MAX_MARK_CHARS: usize = 64;

pub fn scan_tags(caption: &str) -> Vec<(usize, usize, String)> {
    /// 允许出现在标签内部、但不算标签结尾的字符。
    const INNER: &str = "-._·";
    /// 视作普通文字、不再做「成对闭合」特殊处理的括号字形（BUG-099）。
    const BRACKET: &str = "《》（）()[]";

    let mut out: Vec<(usize, usize, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut prev: Option<char> = None;
    let mut it = caption.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        if c != '#' {
            prev = Some(c);
            continue;
        }
        // 词首判定：`#《A》#B` 里第二个 `#` 紧跟 `》`（非字母数字/下划线/`#`）→ 仍成标签。
        let at_word_start = match prev {
            None => true,
            Some(p) => !(p.is_alphanumeric() || p == '_' || p == '#'),
        };
        if !at_word_start {
            prev = Some(c);
            continue;
        }

        let start = i;
        let mut body = String::new();
        // 记录**实际消费到**的最后一个字符（不是 trim 后的 body 末字符）：
        // `#tag.#next` 里 trim 掉 `.` 之后 prev 仍是 `.`，下一个 `#` 才判为词首。
        let mut last_consumed: Option<char> = Some(c);
        while let Some(&(_, n)) = it.peek() {
            if n.is_alphanumeric() || n == '_' || INNER.contains(n) || BRACKET.contains(n) {
                body.push(n);
                last_consumed = Some(n);
                it.next();
            } else {
                break;
            }
        }
        while body.ends_with(|ch: char| INNER.contains(ch)) {
            body.pop();
        }
        // 纯括号（无实义内容）丢弃：如 `#《》` 只剩书名号，没有任何字母数字。
        let has_content = body.chars().any(|ch| ch.is_alphanumeric());
        // ★ 字节终点必须含 `#` 自身（`start` 指向 `#`，body 从 `start + #len` 开始）。
        // 漏掉这 1 字节会在多字节字符（`》`/`）`）中间切断 —— `caption[cursor..s]`
        // 直接 panic（BUG-099 实测：`#《剧名》 第一集` 报 byte index 12 not a char boundary）。
        let end = start + c.len_utf8() + body.len();
        if has_content && !body.is_empty() && body.chars().count() <= MAX_TAG_CHARS {
            if seen.insert(body.to_lowercase()) {
                out.push((start, end, body));
            }
        }
        prev = last_consumed;
    }
    out
}

/// 从 caption 文本中提取 `#标签`（通用 `#` 模式，BUG-099：仅 `#` 标识，`《》（）()[]` 当普通文字）。
///
/// 返回去 `#` 后的标签名列表（大小写不敏感去重、保留首次写法）。
pub fn extract_hash_tags(caption: &str) -> Vec<String> {
    scan_tags(caption)
        .into_iter()
        .map(|(_, _, t)| t)
        .collect()
}

/// 派生整段 caption 的渲染分段（单一真源，前端只渲染）。
///
/// 无标签时返回单段 `is_tag=false` 覆盖全文；有标签时按 `#` 切分并保留前后普通文本。
pub fn caption_segments(caption: &str) -> Vec<CaptionSeg> {
    let tags = scan_tags(caption);
    if tags.is_empty() {
        return vec![CaptionSeg {
            text: caption.to_string(),
            is_tag: false,
            tag: None,
        }];
    }
    let mut segs = Vec::new();
    let mut cursor = 0usize;
    for (s, e, t) in tags {
        if s > cursor {
            segs.push(CaptionSeg {
                text: caption[cursor..s].to_string(),
                is_tag: false,
                tag: None,
            });
        }
        segs.push(CaptionSeg {
            // 用原文切片而非 `format!("#{t}")`：标签体可能被 trim 掉尾部 INNER，
            // 原切片保证渲染文本与 caption 逐字一致（零重建漂移）。
            text: caption[s..e].to_string(),
            is_tag: true,
            tag: Some(t),
        });
        cursor = e;
    }
    if cursor < caption.len() {
        segs.push(CaptionSeg {
            text: caption[cursor..].to_string(),
            is_tag: false,
            tag: None,
        });
    }
    segs
}

/// 递归扫描目录，返回其中可识别的媒体文件（按路径排序，稳定结果）。
/// `max` 限制返回条数，防止误扫超大目录。
pub fn scan_dir(root: &Path, max: usize) -> Result<Vec<ScannedFile>, std::io::Error> {
    let mut out = Vec::new();
    collect(root, root, &mut out, max)?;
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

fn collect(
    root: &Path,
    dir: &Path,
    out: &mut Vec<ScannedFile>,
    max: usize,
) -> Result<(), std::io::Error> {
    if out.len() >= max {
        return Ok(());
    }
    let rd = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return Ok(()), // 无权限/已删除目录：跳过而非中断整次扫描
    };
    for entry in rd.flatten() {
        if out.len() >= max {
            break;
        }
        let path = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            collect(root, &path, out, max)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_string();
        let Some(kind) = classify_ext(&ext) else {
            continue;
        };
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        let rel_dir = path
            .parent()
            .and_then(|p| p.strip_prefix(root).ok())
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        out.push(ScannedFile {
            // 出口形态统一 `/`（2026-10-22）；`dir` 下面已经是 `/`，
            // 两者同屏出现时不能一个 `\` 一个 `/`。
            path: orig_core::paths::to_wire(&path),
            name,
            kind: kind.to_string(),
            size: meta.len() as i64,
            dir: rel_dir,
        });
    }
    Ok(())
}

/// 扫描根目录下的顶层子目录名（用于「按文件夹自动建剧集」）。
pub fn top_level_dirs(root: &Path) -> Vec<(PathBuf, String)> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            out.push((path, name));
        }
    }
    out.sort_by(|a, b| a.1.cmp(&b.1));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// M4：album_group 回填只填空、不覆盖；完成后标记收口，warm 启动整段跳过。
    #[tokio::test]
    async fn album_group_backfill_is_one_shot_and_only_fills_blanks_m4() {
        let s = Store::open(tmp_db("album_group_backfill_one_shot_m4")).await.unwrap();
        let conn = &s.conn;
        conn.execute(
            "DELETE FROM app_setting WHERE key = ?1",
            params![ALBUM_GROUP_BACKFILL_MIG],
        )
        .await
        .unwrap();
        conn.execute("DELETE FROM media_item", ()).await.unwrap();
        conn.execute("DELETE FROM media_message", ()).await.unwrap();
        conn.execute(
            "INSERT INTO media_message (channel_id, message_id, caption, created_at, group_id)
             VALUES (-100, 1, 'caption', 0, 9001)",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO media_item (source, ref, title, kind, added_at)
             VALUES ('tg', '-100:1', 'blank', 'video', 0)",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO media_item (source, ref, title, kind, added_at, album_group)
             VALUES ('tg', '-100:2', 'already', 'video', 0, 777)",
            (),
        )
        .await
        .unwrap();

        let (skipped, changed) = backfill_item_album_group_once(conn).await.unwrap();
        assert_eq!((skipped, changed), (false, 1), "首次只补一行空值");

        let rows = {
            let stmt = conn
                .prepare("SELECT ref, album_group FROM media_item ORDER BY ref")
                .await
                .unwrap();
            let mut rows = stmt.query(()).await.unwrap();
            let mut out = Vec::new();
            while let Some(r) = rows.next().await.unwrap() {
                out.push((r.get::<String>(0).unwrap(), r.get::<Option<i64>>(1).unwrap()));
            }
            out
        };
        assert_eq!(rows, vec![
            ("-100:1".to_string(), Some(9001)),
            ("-100:2".to_string(), Some(777)),
        ], "只填空值，用户/入库已写的组号不被覆盖");

        let (skipped2, changed2) = backfill_item_album_group_once(conn).await.unwrap();
        assert_eq!((skipped2, changed2), (true, 0), "标记存在后 warm 启动必须整段跳过");
    }

    /// M4：没有待回填行时也要写标记；warm 启动不得再次扫描流水表。
    #[tokio::test]
    async fn album_group_backfill_marks_done_without_pending_rows_m4() {
        let s = Store::open(tmp_db("album_group_backfill_no_pending_m4")).await.unwrap();
        let conn = &s.conn;
        conn.execute(
            "DELETE FROM app_setting WHERE key = ?1",
            params![ALBUM_GROUP_BACKFILL_MIG],
        )
        .await
        .unwrap();
        conn.execute("DELETE FROM media_item", ()).await.unwrap();
        conn.execute(
            "INSERT INTO media_message (channel_id, message_id, caption, created_at, group_id)
             VALUES (-100, 99, 'caption', 0, 12345)",
            (),
        )
        .await
        .unwrap();

        let (skipped, changed) = backfill_item_album_group_once(conn).await.unwrap();
        assert_eq!((skipped, changed), (false, 0));
        assert!(mig_flag_done(conn, ALBUM_GROUP_BACKFILL_MIG).await.unwrap());
    }

    /// M4 库副本验收：`ORIG_BOOT_PROFILE_DB` 指向可写的媒体库副本时，
    /// warm 启动必须已收口，再调一次回填也必须 `skipped=1` 且在预算内。
    #[tokio::test]
    #[ignore = "set ORIG_BOOT_PROFILE_DB to a disposable media library copy"]
    async fn album_group_backfill_warm_profile_is_under_budget_m4() {
        let Ok(path) = std::env::var("ORIG_BOOT_PROFILE_DB") else {
            eprintln!("SKIP album_group_backfill_warm_profile_is_under_budget_m4: no profile db");
            return
        };
        let s = Store::open(path).await.unwrap();
        assert!(mig_flag_done(&s.conn, ALBUM_GROUP_BACKFILL_MIG).await.unwrap());
        let started = Instant::now();
        let (skipped, changed) = backfill_item_album_group_once(&s.conn).await.unwrap();
        let elapsed_ms = started.elapsed().as_millis() as u64;
        assert_eq!((skipped, changed), (true, 0), "warm 库不得再次回填");
        assert!(
            elapsed_ms < boot_stage_budget_ms("album_group_backfill"),
            "warm album_group 回填 {elapsed_ms}ms 超出预算"
        );
    }

    /// 2026-12-11：名单只有黑/白/中间三态，非法值归 black，绝不建第四态。
    #[test]
    fn watermark_list_state_is_exactly_three_states() {
        assert_eq!(watermark_list_state_or_black("black"), "black");
        assert_eq!(watermark_list_state_or_black("white"), "white");
        assert_eq!(watermark_list_state_or_black("middle"), "middle");
        assert_eq!(watermark_list_state_or_black("BOGUS"), "black");
        assert_eq!(watermark_list_state_or_black(""), "black");
    }

    /// BUG-1276 / ING-4：真缺口 = 非 slotted 且非挂图，去重排序。
    /// 「1 视频编入 + 51 挂图 + 4 未编入」只能得到 4 条，不能是 55 条。
    #[test]
    fn derive_gap_msg_ids_excludes_slotted_and_images_bug1276() {
        let mk = |id: i64, state: &'static str| ManifestEntry {
            message_id: id,
            state,
            cache_state: "never_attempted",
            has_bytes: false,
            episode_id: None,
            season: None,
            episode_no: None,
            file_name: None,
            caption: None,
            size: None,
            msg_date: None,
            media_type: None,
            duration: None,
            started_at: None,
            accum_ms: None,
        };
        let entries = vec![
            mk(1, "slotted"),
            mk(2, "registered_unslotted"),
            mk(3, "missing"),
            mk(4, "registered_unslotted"),
            mk(2, "registered_unslotted"), // 重复序号
        ];
        // 4 是挂图（media_episode_image 关联），必须排除；slotted=1 也排除。
        let got = derive_gap_msg_ids(&entries, &[4]);
        assert_eq!(got, vec![2, 3], "真缺口只含非 slotted 且非挂图，去重排序");
        // 无挂图时 = 全部未编入（slotted 仍排除，重复仍去重）；挂图覆盖全部未编入时为空。
        assert_eq!(derive_gap_msg_ids(&entries, &[]), vec![2, 3, 4]);
        assert_eq!(derive_gap_msg_ids(&entries, &[2, 3, 4]), Vec::<i64>::new());
    }

    // ── BUG-1067 / 1068 / 1070：媒体库详情回退 ───────────────────────
    // 三条判据全部直读表，不经过读模型 —— 「界面看着对」不能替代「表里没脏」。

    /// BUG-1067：原主条目在脏数据下已挂到**别集**作备用源时，切主仍必须成功。
    /// `media_episode_source.item_id` 全表 UNIQUE；旧实现的
    /// `ON CONFLICT(episode_id,item_id)` 盖不住单列冲突 ⇒ 整笔回滚（点切主无反应）。
    #[tokio::test]
    async fn switch_primary_clears_stale_secondary_of_old_primary_bug1067() {
        let s = Store::open(tmp_db("bug1067_switch")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:1", "1.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "-100:2", "2.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let other = s
            .upsert_media_item("tg", "-100:3", "3.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let ep1 = s.add_episode_ranged(sid, main, 1, 1, None).await.unwrap();
        let ep2 = s.add_episode_ranged(sid, other, 1, 2, None).await.unwrap();
        s.attach_episode_source(ep1, alt).await.unwrap();
        // 脏数据：原主条目同时挂在 ep2（存量库里确实存在这种双认领）。
        s.conn
            .execute(
                "INSERT INTO media_episode_source (episode_id, item_id, created_at) \
                 VALUES (?1, ?2, 0)",
                params![ep2, main],
            )
            .await
            .unwrap();

        s.switch_episode_source(ep1, alt).await.unwrap();

        assert_eq!(
            scalar_i64(&s.conn, &format!("SELECT item_id FROM media_episode WHERE id = {ep1}")).await,
            alt,
            "主位必须换成被选中的备用源"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT episode_id FROM media_episode_source WHERE item_id = {main}")
            )
            .await,
            ep1,
            "原主条目降级后只能挂在本集，别集的陈旧挂位必须清掉"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                     WHERE episode_id = {ep2} AND item_id = {main}"
                )
            )
            .await,
            0,
            "别集不得继续认领已降级的主条目"
        );
    }

    /// BUG-1068 A：备用源移到空闲槽 —— 原集**主条目仍在**，绝不能被当孤儿删掉；
    /// 被移动的源必须从原集备用表摘除（旧实现在这里删整集，或撞 UNIQUE 回滚）。
    #[tokio::test]
    async fn move_secondary_keeps_original_primary_bug1068() {
        let s = Store::open(tmp_db("bug1068_secondary")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:1", "1.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "-100:2", "2.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let ep1 = s.add_episode_ranged(sid, main, 1, 1, None).await.unwrap();
        s.attach_episode_source(ep1, alt).await.unwrap();

        let rep = s.move_item_to_slot(alt, sid, 1, 9).await.unwrap();
        assert!(rep.target_episode_id > 0);

        assert_eq!(
            scalar_i64(&s.conn, &format!("SELECT item_id FROM media_episode WHERE id = {ep1}")).await,
            main,
            "原集主条目不能被连带删除"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                     WHERE episode_id = {ep1} AND item_id = {alt}"
                )
            )
            .await,
            0,
            "被移走的源不得继续留在当前视频的来源里"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT item_id FROM media_episode \
                     WHERE series_id = {sid} AND season = 1 AND episode_no = 9"
                )
            )
            .await,
            alt,
            "新槽必须以被移动的源为主条目"
        );
    }

    /// BUG-1068 B：主条目移到**已被占用**的槽 —— 原集还有备用源时，必须由继任者
    /// 接手主位（旧实现 `remove_episode_if_orphan` 见有备用源就整行不动 ⇒
    /// 被移走的 item 继续占主位，界面上「源在当前视频没有被清理掉」）。
    #[tokio::test]
    async fn move_primary_vacates_slot_when_alternatives_exist_bug1068() {
        let s = Store::open(tmp_db("bug1068_primary")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let a = s
            .upsert_media_item("tg", "-100:1", "1.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "-100:2", "2.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let c = s
            .upsert_media_item("tg", "-100:3", "3.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let ep1 = s.add_episode_ranged(sid, a, 1, 1, None).await.unwrap();
        s.attach_episode_source(ep1, b).await.unwrap();
        let ep2 = s.add_episode_ranged(sid, c, 1, 2, None).await.unwrap();

        let rep = s.move_item_to_slot(a, sid, 1, 2).await.unwrap();
        assert_eq!(rep.target_episode_id, ep2);
        assert!(rep.became_secondary);

        assert_eq!(
            scalar_i64(&s.conn, &format!("SELECT item_id FROM media_episode WHERE id = {ep1}")).await,
            b,
            "原集必须由备用源继任主位，不能仍指向被移走的 item"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                     WHERE episode_id = {ep1} AND item_id = {b}"
                )
            )
            .await,
            0,
            "继任者必须离开备用表，不能同时占两个位置"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                     WHERE episode_id = {ep2} AND item_id = {a}"
                )
            )
            .await,
            1,
            "被移走的主条目应成为目标集的备用源"
        );
    }

    /// BUG-1070：ffprobe 的 durationSecs 必须落 `media_item.duration`，且只补空。
    #[tokio::test]
    async fn backfill_duration_fills_only_empty_bug1070() {
        let s = Store::open(tmp_db("bug1070_duration")).await.unwrap();
        let id = s
            .upsert_media_item("tg", "-100:1", "1.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        assert_eq!(s.get_media_item(id).await.unwrap().unwrap().duration, None);
        s.backfill_item_duration(id, 304).await.unwrap();
        assert_eq!(s.get_media_item(id).await.unwrap().unwrap().duration, Some(304));
        // 只补空：不许覆盖已写入的元数据。
        s.backfill_item_duration(id, 999).await.unwrap();
        assert_eq!(s.get_media_item(id).await.unwrap().unwrap().duration, Some(304));
    }

    /// BUG-1043：投递态/转码态与字节态正交，且**绝不参与缓存主状态门控**。
    /// 反向证伪：把 `derive_delivery_status` 改成「非 proxy ⇒ failed」或直接删掉
    /// `cacheStatus` 的独立派生，本测必红。
    #[test]
    fn derive_delivery_status_is_orthogonal_to_cache_status_bug1043() {
        // 无字节：唯一不可用态，且没有转码可谈。
        assert_eq!(
            derive_delivery_status(false, false),
            ("unavailable", "none", false)
        );
        assert_eq!(derive_cache_status(false, false), "uncached");

        // 有字节、无完整静态代理：主状态仍必须是「已缓存」（BUG-979/980），
        // 投递态只能诚实说 raw —— 不能因为没代理就谎报 failed / 加播放门控。
        assert_eq!(derive_delivery_status(true, false), ("raw", "none", false));
        assert_eq!(derive_cache_status(true, false), "cached");
        assert_eq!(derive_cache_status(true, true), "cached");

        // 完整静态代理落盘：已转码，可拖动；needsTranscode 恒 false。
        assert_eq!(derive_delivery_status(true, true), ("proxy", "done", false));
        assert_eq!(derive_cache_status(true, true), "cached");

        // 三种投递态下缓存主状态一致 —— 这正是「一个词吞掉两个事实」的修复点。
        for proxy in [false, true] {
            let (delivery, _, _) = derive_delivery_status(true, proxy);
            assert!(matches!(delivery, "raw" | "proxy"));
            assert_eq!(derive_cache_status(true, true), "cached");
        }
    }

    /// BUG-1047 收敛：可播性判据唯一真源，从 format_json 派生。
    /// 反向证伪：把任一黑名单编码判成可直投、或把取不到结果判成 false，本测必红。
    #[test]
    fn derive_direct_playable_allows_hevc_and_denies_only_real_failures_bug1078() {
        // 没有探测结果 = 未知（None），不是「解不动」—— 播放端据此先试直投。
        assert_eq!(derive_direct_playable(None), None);
        assert_eq!(derive_direct_playable(Some("not json")), None);

        // H.264 / AV1 等不在黑名单 ⇒ 可直投。
        assert_eq!(
            derive_direct_playable(Some(r#"{"container":"mp4","codec":"h264"}"#)),
            Some(true)
        );
        assert_eq!(
            derive_direct_playable(Some(r#"{"container":"mov","codec":"av1"}"#)),
            Some(true)
        );

        // BUG-1078: HEVC 全族恢复可直投（headless 误测已由真栈 headless:false 实测推翻）。
        for codec in ["hevc", "hev1", "hvc1"] {
            let j = format!(r#"{{"container":"mov","codec":"{codec}"}}"#);
            assert_eq!(derive_direct_playable(Some(&j)), Some(true), "codec={codec}");
        }

        // 真正解不了的老编码继续禁用。
        for codec in ["mpeg4", "mpeg2video", "mpeg1video", "prores", "ffv1", "vc1"] {
            let j = format!(r#"{{"container":"mp4","codec":"{codec}"}}"#);
            assert_eq!(derive_direct_playable(Some(&j)), Some(false), "codec={codec}");
        }

        // 裸 MPEG-TS 容器黑名单：与编码无关，即便 h264 也不可直投。
        assert_eq!(
            derive_direct_playable(Some(r#"{"container":"mpegts","codec":"h264"}"#)),
            Some(false)
        );

        // 判据大小写/空白不敏感（ffprobe 输出归一化）。
        assert_eq!(
            derive_direct_playable(Some(r#"{"container":" MP4 ","codec":" MPEG4 "}"#)),
            Some(false)
        );
        assert_eq!(
            derive_direct_playable(Some(r#"{"container":" MOV ","codec":" HEVC "}"#)),
            Some(true)
        );
    }

    /// BUG-1087：受控摘除的守门判据 —— item 仍被别集引用时计数必须 >1，
    /// 摘到只剩这一集才允许删本地字节，归零后可以删条目。
    #[tokio::test]
    async fn item_episode_ref_count_tracks_primary_and_sources_bug1087() {
        let s = Store::open(tmp_db("bug1087_refcount")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:1", "1.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "-100:2", "2.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        let other = s
            .upsert_media_item("tg", "-100:3", "3.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        assert_eq!(s.item_episode_ref_count(main).await.unwrap(), 0, "未挂载应为 0");
        // 真实 refs>1 场景：一个 item 同时是 ep1 的**主源**与 ep2 的**备用源**
        // （media_episode_source.item_id 全表 UNIQUE，不能挂两处备用）。
        let ep1 = s.add_episode_ranged(sid, main, 1, 1, None).await.unwrap();
        assert_eq!(s.item_episode_ref_count(main).await.unwrap(), 1, "单一主源应为 1");
        let ep2 = s.add_episode_ranged(sid, other, 1, 2, None).await.unwrap();
        s.attach_episode_source(ep2, main).await.unwrap();
        assert_eq!(s.item_episode_ref_count(main).await.unwrap(), 2, "主源+备用源必须 >1（拒绝删字节）");
        s.detach_episode_source(ep2, main).await.unwrap();
        assert_eq!(s.item_episode_ref_count(main).await.unwrap(), 1, "摘除备用后应回到 1");
        // alt 只作备用源：摘除后必须归零，才允许受控删本地字节。
        s.attach_episode_source(ep1, alt).await.unwrap();
        assert_eq!(s.item_episode_ref_count(alt).await.unwrap(), 1);
        s.detach_episode_source(ep1, alt).await.unwrap();
        assert_eq!(s.item_episode_ref_count(alt).await.unwrap(), 0, "全部摘除后应为 0");
    }

    fn tmp_db(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orig_tg_media_{}_{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("store.db");
        let _ = std::fs::remove_file(&p);
        p
    }

    async fn scalar_i64(conn: &libsql::Connection, sql: &str) -> i64 {
        scalar_i64_p(conn, sql, ()).await
    }

    /// 读一条分集当前的集号（BUG-693 的换位判据用它，避免每处都拼一遍 SQL）。
    async fn episode_no_of(s: &Store, id: i64) -> i64 {
        scalar_i64(
            &s.conn,
            &format!("SELECT episode_no FROM media_episode WHERE id = {id}"),
        )
        .await
    }

    /// `media_episode` 上有没有**表级**唯一约束（`origin = 'u'`，不是手工建的唯一索引）。
    ///
    /// BUG-720 第三次复报的判据：这个值必须为 `true` —— 一集恒一行是结构保证，
    /// 不能只靠代码自律。探测语句用完立刻 `drop`（libsql 留着游标时 DDL 会 `table is locked`）。
    async fn slot_has_unique(s: &Store) -> bool {
        let stmt = s
            .conn
            .prepare(
                "SELECT 1 FROM pragma_index_list('media_episode')
                  WHERE \"unique\" = 1 AND origin = 'u' LIMIT 1",
            )
            .await
            .unwrap();
        let mut rows = stmt.query(()).await.unwrap();
        let hit = rows.next().await.unwrap().is_some();
        drop(rows);
        hit
    }

    /// 带参数的标量查询（`scalar_i64` 的无参版本不够用：`?1` 占位必须真绑值，
    /// 否则 libsql 把 NULL 绑进去 ⇒ 断言「永假」却看不出来，那是假绿）。
    async fn scalar_i64_p(conn: &libsql::Connection, sql: &str, p: impl libsql::params::IntoParams) -> i64 {
        let stmt = conn.prepare(sql).await.unwrap();
        let mut rows = stmt.query(p).await.unwrap();
        match rows.next().await.unwrap() {
            Some(r) => r.get(0).unwrap(),
            None => 0,
        }
    }

    /// 建一条「库根相对路径 + 真实文件」的条目，返回 (库根, 写入字节数)。
    ///
    /// 走`mark_downloaded` 之外的直写路径 `set_item_file_path` —— 与清缓存
    /// 置空 `file_path` 走的是同一个入口，故本组测试的「写入/清空」与生产同路径。
    async fn seed_housed_item(
        s: &Store,
        lib_root: &Path,
        name: &str,
        declared_size: i64,
        bytes: usize,
    ) -> i64 {
        let dir = lib_root.join("chat");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(name), vec![b'x'; bytes]).unwrap();
        s.upsert_media_item("tg", &format!("-100:{name}"), name, "video", None, Some(declared_size), None, None)
            .await
            .unwrap();
        let id = s
            .item_id_by_ref("tg", &format!("-100:{name}"))
            .await
            .unwrap()
            .expect("seeded item must exist");
        // 库内规范形式 = 库根相对路径（归仓产出形态，见 resolve_item_path）。
        s.set_item_file_path(id, Some(&format!("chat/{name}")))
            .await
            .unwrap();
        id
    }

    fn tmp_lib_root(name: &str) -> PathBuf {
        // 每次调用都取**唯一**目录：仅靠 name 时，同名调用（重试/并行/未来新增同名
        // 测试）会 `remove_dir_all` 互相抹掉对方目录 —— 曾观测到约 1/6 的偶发失败，
        // 表现为若干 library_stats_* 同时挂掉，极易被误判成被测逻辑有问题。
        // 计数器保证「同一次测试进程内、任意两次调用」都不重叠。
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        // 2026-10-19：夹具必须落在**非禁用盘**（`store::fixture_base`）—— 下载根
        // 解析到 C: 会被改道到真实内容根 `D:\OrigDown`，本组用例会直接动到
        // 用户真实媒体库（library_stats / export 都是整棵树统计）。
        let dir = crate::store::fixture_base(&format!("media-{name}-lib-{seq}"));
        dir
    }

    /// BUG-323：把 `dl` 钉成下载根，库根随之派生为 `<dl>/library`，返回该库根。
    ///
    /// 夹具**只允许落在非禁用盘的测试夹具根**上：库根不再有独立写入口
    /// （`library_dir` 已作废），夹具若不钉，默认档会落到用户真实的 `~/Downloads`
    /// —— 测试往用户目录写文件本身就是事故；而钉在 C: 上又会被禁用盘规则改道到
    /// 真实内容根 `D:\OrigDown`（同样是用户目录）。故两头都用断言堵死。
    async fn pin_download_root(s: &Store, dl: &Path) -> PathBuf {
        assert!(
            dl.starts_with(crate::store::fixture_root()),
            "夹具只允许把下载根钉在非禁用盘的测试夹具根上，收到 {dl:?}"
        );
        std::fs::create_dir_all(dl).unwrap();
        s.set_setting("download_dir", dl.to_str().unwrap()).await.unwrap();
        let lib = s.library_root().await;
        assert_eq!(
            lib,
            Store::default_library_root(&dl),
            "夹具前提：库根必须派生自下载根（住在引擎工作区 `.orighub/` 下）"
        );
        lib
    }

    // ─────────── D24-A / BUG-309：blob 内容寻址 + 引用计数 ───────────

    /// 造一条**指向 blob** 的条目（`file_path` = 绝对 blob 路径，`content_hash` 已写入）。
    /// 返回条目 id。
    async fn seed_blob_item(s: &Store, name: &str, hash: &str, size: i64) -> i64 {
        s.upsert_media_item("tg", &format!("-100:{name}"), name, "video", None, Some(size), None, None)
            .await
            .unwrap();
        let id = s
            .item_id_by_ref("tg", &format!("-100:{name}"))
            .await
            .unwrap()
            .expect("seeded item must exist");
        // blob 的库内规范形式 = 绝对路径（cache::resolve_item_path 对绝对路径恒等）。
        s.backfill_item_bytes_with_blob(id, &format!("/abs/.blobs/{hash}"), None, hash, size)
            .await
            .unwrap();
        id
    }

    async fn blob_refcount(s: &Store, hash: &str) -> i64 {
        let stmt = s
            .conn
            .prepare("SELECT refcount FROM media_blob WHERE hash = ?1")
            .await
            .unwrap();
        let mut rows = stmt.query(params![hash.to_string()]).await.unwrap();
        match rows.next().await.unwrap() {
            Some(r) => r.get(0).unwrap(),
            None => -1,
        }
    }

    async fn blob_row_count(s: &Store) -> i64 {
        let stmt = s.conn.prepare("SELECT COUNT(*) FROM media_blob").await.unwrap();
        let mut rows = stmt.query(()).await.unwrap();
        rows.next().await.unwrap().unwrap().get(0).unwrap()
    }

    /// **必过关**（09 §15.3 红线）：blob 双向删除夹具 ——
    /// 两条条目共指同一 blob，删第一条时**文件必须在**（refcount 1），
    /// 删第二条时才回收（refcount 0 + 字节真的没了）。
    ///
    /// BUG-573：format_json 缓存往返 + width/height 回填**只补空**。
    #[tokio::test]
    async fn item_format_json_roundtrip_and_dims_backfill_fills_blanks_only_bug573() {
        let s = Store::open(tmp_db("bug573_format")).await.unwrap();
        let id = s
            .upsert_media_item("tg", "-100:f573", "f573.mp4", "video", None, None, None, None)
            .await
            .unwrap();

        // ① 初始无缓存。
        assert_eq!(s.get_item_format_json(id).await.unwrap(), None);

        // ② 写入 → 读回一致。
        s.set_item_format_json(id, r#"{"container":"mp4","codec":"hevc"}"#)
            .await
            .unwrap();
        assert_eq!(
            s.get_item_format_json(id).await.unwrap().as_deref(),
            Some(r#"{"container":"mp4","codec":"hevc"}"#)
        );

        // ③ 回填：入库时无 width/height → 写入；已有值 → 不覆盖（COALESCE 纪律）。
        //    用 COALESCE(w,-1) 把 NULL 变可断言值（scalar 助手读不出 NULL）。
        s.backfill_item_dims(id, 1920, 1080).await.unwrap();
        let w = scalar_i64_p(
            &s.conn,
            "SELECT COALESCE(width,-1) FROM media_item WHERE id = ?1",
            libsql::params![id],
        )
        .await;
        let h = scalar_i64_p(
            &s.conn,
            "SELECT COALESCE(height,-1) FROM media_item WHERE id = ?1",
            libsql::params![id],
        )
        .await;
        assert_eq!((w, h), (1920, 1080));
        s.backfill_item_dims(id, 3840, 2160).await.unwrap();
        let w = scalar_i64_p(
            &s.conn,
            "SELECT COALESCE(width,-1) FROM media_item WHERE id = ?1",
            libsql::params![id],
        )
        .await;
        let h = scalar_i64_p(
            &s.conn,
            "SELECT COALESCE(height,-1) FROM media_item WHERE id = ?1",
            libsql::params![id],
        )
        .await;
        assert_eq!(
            (w, h),
            (1920, 1080),
            "回填必须只补空，不覆盖既有元数据"
        );
    }

    /// 反向证伪：若把 `release_blob` 写成「无条件删行」，`clear_item_bytes(a)`
    /// 就会报 orphan=true ⇒ 调用方去删文件 ⇒ 第一个用例当场失败。
    #[tokio::test]
    async fn shared_blob_bytes_survive_until_the_last_reference_is_dropped_bug309() {
        let s = Store::open(tmp_db("bug309_refcount")).await.unwrap();
        let hash = "ab".repeat(32); // 64 hex
        let a = seed_blob_item(&s, "a", &hash, 100).await;
        let b = seed_blob_item(&s, "b", &hash, 100).await;

        assert_eq!(blob_refcount(&s, &hash).await, 2, "两指 ⇒ refcount 2");

        // ① 共指删 1/2：文件在、count 未归零。
        assert!(
            !s.clear_item_bytes(a).await.unwrap().unwrap_or(false),
            "refcount 还剩 1 ⇒ **不得**报 orphan（否则调用方会删掉 b 还在用的字节）"
        );
        assert_eq!(blob_refcount(&s, &hash).await, 1, "删一条 ⇒ refcount 1");
        assert!(blob_row_count(&s).await >= 1, "行仍在（还有引用）");

        // ② 删 2/2：归零 ⇒ orphan，行也删。
        assert!(
            s.clear_item_bytes(b).await.unwrap().unwrap_or(false),
            "最后一个引用删除后必须报 orphan，让调用方回收字节"
        );
        assert_eq!(blob_refcount(&s, &hash).await, -1, "refcount 归零 ⇒ 行被删");
        // 文件层：调用方据 orphan 删文件。这里直接用底层 release 的返回值已被消费，
        // 故改为断言「`clear_item_bytes` 已把 file_path/content_hash 置空」——
        // 那是位置层无论如何都要做的一半。
        // 位置层：文件层由调用方据 orphan 删；位置层这一半（置空 file_path/content_hash）
        // 无论如何都要做。hash 是内部记账字段（不下发），故直接查库断言。
        let item = s.get_media_item(b).await.unwrap().unwrap();
        assert!(item.file_path.is_none(), "清字节 ⇒ file_path 置空");
        let cleared = scalar_i64_p(
            &s.conn,
            "SELECT COUNT(*) FROM media_item WHERE id = ?1 AND content_hash IS NULL",
            params![b],
        )
        .await;
        assert_eq!(cleared, 1, "清字节 ⇒ content_hash 置空");
    }

    /// 上传同名内容时**不重复写入字节**（C1/C4 的核心承诺）：
    /// 同 hash 的第二个条目只走 `blob_acquire`，`media_item` 两行、`media_blob` 一行。
    #[tokio::test]
    async fn same_content_two_channels_dedup_to_one_blob_row_bug309() {
        let s = Store::open(tmp_db("bug309_dedup")).await.unwrap();
        let hash = "cd".repeat(32);
        let _a = seed_blob_item(&s, "a", &hash, 7).await;
        let _b = seed_blob_item(&s, "b", &hash, 7).await;
        assert_eq!(blob_row_count(&s).await, 1, "同 hash ⇒ 唯一 blob 行");
        assert_eq!(blob_refcount(&s, &hash).await, 2, "两个 item 共指 ⇒ refcount 2");
    }

    /// `recount_blobs` 是**可重算派生值**（C5）：手工把 refcount 改坏，
    /// 一次重算必须回到真实值（正反都要：改小→补回，改大→压回）。
    #[tokio::test]
    async fn recount_blobs_recomputes_derived_refcount_bug309() {
        let s = Store::open(tmp_db("bug309_recount")).await.unwrap();
        let hash = "ef".repeat(32);
        let _a = seed_blob_item(&s, "a", &hash, 10).await;
        s.conn
            .execute(
                "UPDATE media_blob SET refcount = 99 WHERE hash = ?1",
                params![hash.to_string()],
            )
            .await
            .unwrap();
        let n = s.recount_blobs().await.unwrap();
        assert_eq!(n, 1, "重算后仍有一个 blob 行");
        assert_eq!(blob_refcount(&s, &hash).await, 1, "改大 ⇒ 压回真实引用数");
    }

    /// 旧库没有 `content_hash` / `source_title` 列时，`migrate` 必须**幂等补列**并
    /// 把存量 `title` 记为来源原文（BUG-032 铁律 + BUG-310 事实字段）。
    #[tokio::test]
    async fn legacy_db_migrates_to_source_title_without_failing_bug310() {
        let p = tmp_db("bug310_legacy");
        {
            // 先按**旧 schema** 建库（刻意不带 source_title / content_hash）。
            let conn = libsql::Builder::new_local(&p)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute_batch(
                "CREATE TABLE media_item (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     source TEXT NOT NULL, ref TEXT NOT NULL, title TEXT NOT NULL,
                     kind TEXT NOT NULL, file_path TEXT, poster TEXT, size INTEGER,
                     duration INTEGER, width INTEGER, height INTEGER,
                     added_at INTEGER NOT NULL, description TEXT,
                     UNIQUE(source, ref));",
            )
            .await
            .unwrap();
            conn.execute(
                "INSERT INTO media_item (source, ref, title, kind, description, added_at)
                 VALUES ('tg', '-1:9', '夜航', 'video', NULL, 0)",
                (),
            )
            .await
            .unwrap();
        }
        let s = Store::open(&p).await.unwrap();
        let item = s.get_media_item(1).await.unwrap().expect("migrated item must survive");
        assert_eq!(item.source_title.as_deref(), Some("夜航"), "存量 title 回填为来源原文");
        let has_col = scalar_i64_p(
            &s.conn,
            "SELECT COUNT(*) FROM pragma_table_info('media_item') WHERE name = 'source_title'",
            params![],
        )
        .await;
        assert_eq!(has_col, 1, "旧库必须补出 source_title 列（BUG-032 铁律）");
        let hashed = scalar_i64_p(
            &s.conn,
            "SELECT COUNT(*) FROM media_item WHERE id = 1 AND content_hash IS NOT NULL",
            params![],
        )
        .await;
        assert_eq!(hashed, 0, "无字节 ⇒ content_hash 保持 NULL");
    }

    /// BUG-133 判据 1 + 3：清字节后**磁盘口径下降**、**登记口径不变**，
    /// 且二者差异可由同一次 `library_stats()` 一并读出。
    ///
    /// 这条测试是「口径问题而非功能缺失」的核心证据：同一个库、同一时刻，
    /// `disk_bytes` 变而 `total_size` 不变 —— 若两者一起变，说明功能真的坏了。
    #[tokio::test]
    async fn library_stats_disk_bytes_drops_while_registered_total_size_holds_bug133() {
        let dl = tmp_lib_root("bug133");
        let s = Store::open(tmp_db("bug133")).await.unwrap();
        let lib = pin_download_root(&s, &dl).await;

        let id = seed_housed_item(&s, &lib, "a.mp4", /*declared*/ 900, /*on disk*/ 100).await;

        let before = s.library_stats().await.unwrap();
        assert_eq!(before.disk_bytes, 100, "磁盘真值 = 实际落盘字节");
        assert_eq!(before.total_size, 900, "登记值 = SUM(size)，与磁盘无关");
        assert_eq!(before.on_disk_items, 1);
        assert!(!before.disk_bytes_truncated);

        // 清字节 = 只置空 file_path（BUG-051：条目与 size 都不动）。
        s.set_item_file_path(id, None).await.unwrap();

        let after = s.library_stats().await.unwrap();
        assert_eq!(
            after.disk_bytes, 0,
            "BUG-133 判据1：清字节后磁盘口径必须下降"
        );
        assert_eq!(
            after.total_size, 900,
            "BUG-051 行为不得改变：清字节不清 size，登记值保持不变"
        );
        assert_eq!(after.items, 1, "清字节不删条目");
        assert_eq!(after.on_disk_items, 0);
    }

    /// BUG-133 规定的**反向证伪**：不清字节直接断言「磁盘值下降」必须 FAIL。
    ///
    /// 没有这条，上面那条就可能是因为「统计恒为 0」而假通过 ——
    /// 任何时候都断言下降的测试是无法证伪的。
    #[tokio::test]
    async fn library_stats_disk_bytes_holds_without_clearing_bytes_bug133() {
        let dl = tmp_lib_root("bug133_falsify");
        let s = Store::open(tmp_db("bug133_falsify")).await.unwrap();
        let lib = pin_download_root(&s, &dl).await;

        seed_housed_item(&s, &lib, "keep.mp4", /*declared*/ 500, /*on disk*/ 250).await;

        let a = s.library_stats().await.unwrap();
        let b = s.library_stats().await.unwrap();
        assert_eq!(a.disk_bytes, 250);
        assert_eq!(
            b.disk_bytes, a.disk_bytes,
            "未清字节时磁盘值必须**不降** —— 这条断言若失败说明口径本身是错的"
        );
    }

    /// 未落盘条目（`file_path IS NULL`）**不计入**磁盘占用（BUG-125 缺陷1）。
    ///
    /// `size` 来自 TG 元数据、字节还在 Telegram 上 —— 计入磁盘占用就是撒谎。
    #[tokio::test]
    async fn library_stats_excludes_items_without_bytes_from_disk_bug125() {
        let dl = tmp_lib_root("bug125_pending");
        let s = Store::open(tmp_db("bug125_pending")).await.unwrap();
        let lib = pin_download_root(&s, &dl).await;

        seed_housed_item(&s, &lib, "here.mp4", /*declared*/ 100, /*on disk*/ 100).await;
        // 未落盘：只有 size，没有 file_path。
        s.upsert_media_item("tg", "-100:remote", "remote.mp4", "video", None, Some(7_777), None, None)
            .await
            .unwrap();

        let st = s.library_stats().await.unwrap();
        assert_eq!(st.items, 2);
        assert_eq!(
            st.disk_bytes, 100,
            "未落盘条目的size 不得计入磁盘占用"
        );
        assert_eq!(st.total_size, 100 + 7_777, "登记值仍按 SUM(size)");
        assert_eq!(st.on_disk_items, 1, "只有一条真有字节");
    }

    /// 文件被**外部删除**（`file_path` 还在、字节没了）→ 不计入磁盘占用。
    ///
    /// `file_path IS NOT NULL` 是数据库的承诺，不是字节本身；承诺失效时
    /// 必须以 stat 为准，否则又是一个「数字不反映事实」。
    #[tokio::test]
    async fn library_stats_drops_vanished_file_from_disk_total_bug133() {
        let dl = tmp_lib_root("bug133_vanish");
        let s = Store::open(tmp_db("bug133_vanish")).await.unwrap();
        let lib = pin_download_root(&s, &dl).await;

        seed_housed_item(&s, &lib, "gone.mp4", /*declared*/ 300, /*on disk*/ 300).await;
        assert_eq!(s.library_stats().await.unwrap().disk_bytes, 300);

        std::fs::remove_file(lib.join("chat").join("gone.mp4")).unwrap();

        let st = s.library_stats().await.unwrap();
        assert_eq!(st.disk_bytes, 0, "字节没了就不得继续占用");
        assert_eq!(st.total_size, 300, "登记值不受文件系统影响");
        assert_eq!(st.on_disk_items, 0);
    }

    /// BUG-999：`library_stats()` 必须给「有数据的侧栏 TAB」提供**同源计数真源**。
    ///
    /// 缺陷不是「0 显不显」，而是 `doc/archive/other` 与「收藏」库里有数据、
    /// `LibraryStats` 却没有对应字段 ⇒ 侧栏缺键 ⇒ 相邻 TAB 一个有数字一个没有。
    ///
    /// **反向证伪**：装回旧 struct（无 files/favorites）编译不过；把
    /// `WHERE kind = 'file'` 换成 `'video'` ⇒ 断言①必败；把 `favorite = 1` 换成
    /// `favorite = 0` ⇒ 断言③必败；计数若被写成常量 1，第二组断言必败。
    /// BUG-1108：第三部 `source_key='item:9'` 是剧集墙隐藏的 D18 便利序列，
    /// 去掉隐藏谓词后 `series==3 / favorites==2` ⇒ 两条断言立即变红。
    #[tokio::test]
    async fn library_stats_reports_file_kind_and_favorite_counts_bug999() {
        let s = Store::open(tmp_db("bug999_counts")).await.unwrap();

        s.upsert_media_item("local", "doc-1", "a.pdf", "file", None, None, None, None)
            .await
            .unwrap();
        s.upsert_media_item("local", "vid-1", "a.mp4", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO media_series (id, title, kind, favorite, source_key, created_at, updated_at)
                 VALUES (1, '收藏剧', 'series', 1, NULL, 1, 1),
                        (2, '普通剧', 'series', 0, NULL, 1, 1),
                        (3, 'D18便利序列', 'series', 1, 'item:9', 1, 1)",
                (),
            )
            .await
            .unwrap();

        let st = s.library_stats().await.unwrap();
        assert_eq!(st.files, 1, "kind='file' 的条目必须有计数真源");
        assert_eq!(st.videos, 1, "file 不得混进 video 计数");
        assert_eq!(st.favorites, 1, "收藏 TAB 计数必须来自 favorite 列");
        assert_eq!(st.series, 2, "收藏数不得替代剧集总数");

        // 计数必须跟着数据变（不是写死的常量）。
        s.upsert_media_item("local", "doc-2", "b.pdf", "file", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute("UPDATE media_series SET favorite = 0 WHERE id = 1", ())
            .await
            .unwrap();
        let st2 = s.library_stats().await.unwrap();
        assert_eq!(st2.files, 2, "多一条 file 条目，计数必须 +1");
        assert_eq!(st2.favorites, 0, "取消收藏后计数必须归零");
        assert_eq!(st2.series, 2, "取消收藏不删剧集");
    }

    /// BUG-241 Priority 2：批量 `item_ids_by_refs`——一次覆盖多个 ref，返回
    /// `ref -> id` 映射，未入库的 ref 不出现；与单条 `item_id_by_ref` 同一真源。
    #[tokio::test]
    async fn item_ids_by_refs_batches_and_skips_missing_bug241() {
        let s = Store::open(tmp_db("byrefs241")).await.unwrap();
        s.upsert_media_item("tg", "-100:1", "A", "video", None, None, None, None)
            .await
            .unwrap();
        s.upsert_media_item("tg", "-100:2", "B", "video", None, None, None, None)
            .await
            .unwrap();
        let refs = vec![
            "-100:1".to_string(),
            "-100:2".to_string(),
            "-100:3".to_string(),
        ];
        let ids = s.item_ids_by_refs("tg", &refs).await.unwrap();
        assert_eq!(ids.len(), 2, "只返回已入库的两个 ref");
        assert_eq!(
            ids.get("-100:1").copied(),
            s.item_id_by_ref("tg", "-100:1").await.unwrap(),
            "批量与单条必须同源"
        );
        assert_eq!(
            ids.get("-100:2").copied(),
            s.item_id_by_ref("tg", "-100:2").await.unwrap(),
            "批量与单条必须同源"
        );
        assert!(!ids.contains_key("-100:3"), "未入库的 ref 不得出现");
        // 空输入 → 空 map。
        assert!(s.item_ids_by_refs("tg", &[]).await.unwrap().is_empty());
    }

    /// BUG-1165：批量 `item_kinds_by_refs` 返回落库 kind（真源），含消息 type
    /// 错配场景：落库 photo 的 ref 必须返回 photo，不得靠 TG 消息 type 猜。
    /// 反向证伪：把 SELECT 的 kind 列换成常量 'video' ⇒ 断言必败。
    #[tokio::test]
    async fn item_kinds_by_refs_returns_stored_kind_bug1165() {
        let s = Store::open(tmp_db("bykinds1165")).await.unwrap();
        s.upsert_media_item("tg", "-100:1", "A", "video", None, None, None, None)
            .await
            .unwrap();
        s.upsert_media_item("tg", "-100:2", "3147-photo", "photo", None, None, None, None)
            .await
            .unwrap();
        let refs = vec![
            "-100:1".to_string(),
            "-100:2".to_string(),
            "-100:missing".to_string(),
        ];
        let rows = s.item_kinds_by_refs("tg", &refs).await.unwrap();
        assert_eq!(rows.len(), 2, "未入库 ref 不出现");
        assert_eq!(rows.get("-100:1").map(|(_, k)| k.as_str()), Some("video"));
        assert_eq!(
            rows.get("-100:2").map(|(_, k)| k.as_str()),
            Some("photo"),
            "落库 photo 必须返回 photo（消息 type 可能是 video）"
        );
        assert_eq!(
            rows.get("-100:2").map(|(id, _)| *id),
            s.item_id_by_ref("tg", "-100:2").await.unwrap(),
            "kind 查询的 id 与单条 by-ref 同源"
        );
        assert!(s.item_kinds_by_refs("tg", &[]).await.unwrap().is_empty());
    }

    /// BUG-113：备用源按**画质**排序、`isBest` 只在「比主版本更好」时为真、
    /// 自挂行在**读路径**上不可见。
    ///
    /// 三条断言刻意用可控数据（720p / 1080p / 480p 三个源），因为活库此刻没有任何
    /// 真实多源集 —— 拿空数据集跑「顺序单调不增」是恒绿，等于没测。
    ///
    /// **反向证伪**：把 `list.sort_by` 的 `qb.cmp(&qa)` 改成 `qa.cmp(&qb)` ⇒ 断言①必败；
    /// 去掉 `primary_q != best_q` 条件 ⇒ 断言②必败；去掉读路径 `s.item_id <> e.item_id`
    /// ⇒ 断言③必败。
    #[tokio::test]
    async fn sources_rank_by_quality_and_hide_self_attach_bug113() {
        let path = tmp_db("bug113_quality");
        let s = Store::open(&path).await.unwrap();
        s.conn
            .execute(
                "INSERT INTO media_series (id, title, kind, created_at, updated_at)
                 VALUES (1, '剧', 'series', 1, 1)",
                (),
            )
            .await
            .unwrap();
        // 主 = 720p；备用 = 1080p 与 480p（乱序插入：480p 先挂，验证排序不是「先来先到」）
        for (id, title, w, h, size) in [
            (1, "主 720p", 1280, 720, 500_000_000i64),
            (2, "备 1080p", 1920, 1080, 1_500_000_000),
            (3, "备 480p", 854, 480, 200_000_000),
        ] {
            s.conn
                .execute(
                    "INSERT INTO media_item (id, source, ref, title, kind, size, duration, width, height, added_at)
                     VALUES (?1, 'tg', ?2, ?3, 'video', ?4, 3600, ?5, ?6, 1)",
                    params![id, format!("c:{id}"), title, size, w, h],
                )
                .await
                .unwrap();
        }
        s.conn
            .execute(
                "INSERT INTO media_episode (id, series_id, item_id, season, episode_no)
                 VALUES (10, 1, 1, 1, 1)",
                (),
            )
            .await
            .unwrap();
        for item in [3i64, 2] {
            s.conn
                .execute(
                    "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                     VALUES (10, ?1, 1)",
                    params![item],
                )
                .await
                .unwrap();
        }

        let detail = s.get_series(1).await.unwrap().expect("series exists");
        let ep = detail.episodes.iter().find(|e| e.id == 10).expect("episode");
        assert_eq!(
            ep.sources.iter().map(|x| x.item_id).collect::<Vec<_>>(),
            vec![2, 3],
            "1080p 必须排在 480p 之前（按质量，不按挂载先后）"
        );
        assert!(ep.sources[0].is_best, "1080p 比主版本 720p 更清晰 ⇒ is_best");
        assert!(!ep.sources[1].is_best, "480p 不如主版本 ⇒ 不得标 is_best");
        assert_eq!(ep.sources[0].height, Some(1080));
        assert_eq!(
            ep.sources[0].bitrate_kbps,
            Some((1_500_000_000 * 8 / 3600) / 1000),
            "码率必须由 size/duration 派生（不新增列、不猜）"
        );

        // 主版本换成 4K ⇒ 没有任何备用源「更好」，全部 is_best=false。
        s.conn
            .execute(
                "UPDATE media_item SET width = 3840, height = 2160 WHERE id = 1",
                (),
            )
            .await
            .unwrap();
        let detail = s.get_series(1).await.unwrap().expect("series exists");
        let ep = detail.episodes.iter().find(|e| e.id == 10).expect("episode");
        assert!(
            ep.sources.iter().all(|x| !x.is_best),
            "主版本已是全组最高 ⇒ 一个 is_best 都不该出现（不许制造假的「更好」）"
        );

        // 并列最高：主版本与备用源质量**完全相同** ⇒ 主版本已经是最好的那一个，
        // 不该再给备用源贴「更高画质」（贴了就是在骗用户去点一个毫无收益的切换）。
        // 这一段是 ``primary_q != best_q`` 条件的**唯一**有牙处：没有它，
        // 并列场景会被判成「源更好」。
        s.conn
            .execute(
                "UPDATE media_item SET width = 1920, height = 1080, size = 1500000000
                  WHERE id IN (1, 3)",
                (),
            )
            .await
            .unwrap();
        let detail = s.get_series(1).await.unwrap().expect("series exists");
        let ep = detail.episodes.iter().find(|e| e.id == 10).expect("episode");
        assert!(
            ep.sources.iter().all(|x| !x.is_best),
            "与主版本并列最高 ⇒ 不得标 is_best（主版本已是最佳，不存在「更好」）"
        );

        // 自挂：绕过写路径门禁直接塞一行，读路径必须看不见它。
        s.conn
            .execute(
                "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                 VALUES (10, 1, 1)",
                (),
            )
            .await
            .unwrap();
        let detail = s.get_series(1).await.unwrap().expect("series exists");
        let ep = detail.episodes.iter().find(|e| e.id == 10).expect("episode");
        assert!(
            ep.sources.iter().all(|x| x.item_id != ep.item_id),
            "主条目不得出现在自己的 sources 里（备用源 = 别的来源）"
        );
    }

    /// BUG-113：条目尺寸回填 —— 「消息有分辨率、条目没有」这一段的唯一桥。
    ///
    /// **反向证伪**：把 `backfill_item_dims_from_messages` 换成
    /// `UPDATE ... SET width = (SELECT ... WHERE ... = i.ref)` 那种相关子查询写法 ⇒
    /// libsql 上静默匹配 0 行 ⇒ 第一条断言必败（本 bug 就是先写成 SQL 才发现的）。
    #[tokio::test]
    async fn backfills_item_dims_from_message_metadata_bug113() {
        let path = tmp_db("bug113_dims");
        let s = Store::open(&path).await.expect("fresh store");
        s.conn
            .execute(
                "INSERT INTO media_item (id, source, ref, title, kind, added_at)
                 VALUES (1, 'tg', '-100:7', 'A', 'video', 1)",
                (),
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, width, height)
                 VALUES (-100, 7, NULL, 0, 1, 1920, 1080)",
                (),
            )
            .await
            .unwrap();

        assert_eq!(
            backfill_item_dims_from_messages(&s.conn).await.unwrap(),
            1,
            "消息里有 1920x1080、条目为空 ⇒ 必须回填且计数为 1"
        );
        assert_eq!(
            scalar_i64(&s.conn, "SELECT width FROM media_item WHERE id = 1").await,
            1920
        );
        assert_eq!(
            scalar_i64(&s.conn, "SELECT height FROM media_item WHERE id = 1").await,
            1080
        );

        // 幂等：已补过的行不再参与（`width IS NULL` 门控）。
        assert_eq!(
            backfill_item_dims_from_messages(&s.conn).await.unwrap(),
            0,
            "第二次回填必须 0 条 —— 覆盖已有值等于每次启动都在改数据"
        );

        // 不覆盖更强的事实：手工写死 640，即使消息侧是 1920 也不改。
        s.conn
            .execute("UPDATE media_item SET width = 640 WHERE id = 1", ())
            .await
            .unwrap();
        assert_eq!(backfill_item_dims_from_messages(&s.conn).await.unwrap(), 0);
        assert_eq!(
            scalar_i64(&s.conn, "SELECT width FROM media_item WHERE id = 1").await,
            640,
            "已有尺寸不得被消息侧覆盖（只补空）"
        );
    }

    /// BUG-292/297（D22-A④）：`UNIQUE(item_id)` 迁移 —— 存量双认领**先收敛再加约束**。
    ///
    /// **反向证伪**：去掉 `converge_duplicate_episode_claims` 调用 ⇒ 唯一索引创建必在
    /// 存量重复上失败 ⇒ `Store::open` 返回 Err ⇒ 本测试 FAIL。
    #[tokio::test]
    async fn duplicate_episode_claims_converge_before_unique_item_index_bug292() {
        let path = tmp_db("bug292_converge");
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            // 「上一版」库：已有 source_key，但 media_episode **没有** UNIQUE(item_id)。
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
                    kind TEXT NOT NULL DEFAULT 'series', poster TEXT, year INTEGER,
                    source_key TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL DEFAULT 1,
                    episode_no INTEGER NOT NULL DEFAULT 1, title TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                INSERT INTO media_item (id, source, ref, title, kind, added_at)
                    VALUES (1, 'tg', '-100:7', '某剧 EP01', 'video', 1);
                INSERT INTO media_series (id, title, kind, source_key, created_at, updated_at)
                    VALUES (1, '某剧', 'series', 'tg:group:-100:1', 1, 1),
                           (2, 'TG -100 · 2026-01-01', 'series', 'tg:msgs:-100:7', 1, 1);
                INSERT INTO media_episode (series_id, item_id, season, episode_no)
                    VALUES (1, 1, 1, 1), (2, 1, 1, 1);
                "#,
            )
            .await
            .unwrap();
        }
        let s = Store::open(&path)
            .await
            .expect("双认领库必须能被收敛后打开（顺序错误会让唯一索引创建失败）");
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode WHERE item_id = 1").await,
            1,
            "同一 item 只能剩一条认领"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index'
                   AND name = 'idx_media_episode_item_unique'"
            )
            .await,
            1,
            "收敛后必须建成 UNIQUE(item_id) 索引"
        );
        // BUG-113：这条断言此前是 `== 1`，断言的理由是「被收敛掉的 video 认领降级为
        // 备用源」—— 但两条分集认领的是**同一个 item**，降级出来的那行必然等于保留
        // 分集的主条目，即「自己挂自己」。也就是说，旧断言把缺陷本身写成了期望：
        // 界面因此把主版本又列一遍当「备用源」，还给它一个「切为主版本」按钮
        //（点了什么都不发生 —— `switch_episode_source` 见 primary == item_id 直接返回）。
        //
        // 语义上 `media_episode_source` = 「同一集的**其他**来源」，自己被自己排除。
        // 门禁写在插入 SQL 里（`WHERE ?2 <> (SELECT item_id ...)`），这里断言它确实
        // 生效：收敛之后**没有**任何自挂行。
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode_source src
                   JOIN media_episode e ON e.id = src.episode_id
                  WHERE e.item_id = src.item_id"
            )
            .await,
            0,
            "收敛不得产生「自己挂自己」的备用源（BUG-113：备用源 = 别的来源）"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM media_series WHERE id = 2"
            )
            .await,
            0,
            "收敛后清空的**自动**剧集必须剪枝（重复剧集 → 0）"
        );
        // 唯一索引真的生效：再插一条同 item 的认领必须被拒。
        let dup = s
            .conn
            .execute(
                "INSERT INTO media_episode (series_id, item_id, season, episode_no) \
                 VALUES (1, 1, 1, 5)",
                (),
            )
            .await;
        assert!(dup.is_err(), "UNIQUE(item_id) 必须拒绝新的双认领");
    }

    /// 回归（BUG-031）：**旧库 + 新代码** 首次启动时 `Store::open` 必须成功。
    ///
    /// 缺陷原形：`CREATE UNIQUE INDEX ... ON media_series(source_key)` 被放在建表批里，
    /// 而 `source_key` 只在后面的 `ALTER TABLE` 才补上 —— 旧库执行整批时
    /// `no such column: source_key`，`open` 返回 Err，调用方回落空库，UI 表现为「数据全丢」。
    #[tokio::test]
    async fn legacy_db_migrates_without_failing_open() {
        let path = tmp_db("legacy");
        // 1) 造一个「上一版」的库：media_series 无 source_key、media_episode 无 description。
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
                    kind TEXT NOT NULL DEFAULT 'series', poster TEXT, year INTEGER,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL DEFAULT 1,
                    episode_no INTEGER NOT NULL DEFAULT 1, title TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('local', 'D:/x/a.mp4', 'a', 'video', 1);
                INSERT INTO media_series (title, kind, created_at, updated_at)
                    VALUES ('旧剧集', 'series', 1, 1);
                "#,
            )
            .await
            .unwrap();
        }

        // 2) 新代码打开旧库：必须成功（回归点），且旧数据仍在。
        let s = Store::open(&path)
            .await
            .expect("旧库必须能被新代码打开（迁移顺序错误会让整批建表失败）");

        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM media_series WHERE title = '旧剧集'"
            )
            .await,
            1,
            "迁移不得丢数据（按标题点验旧行；总数可能含 BUG-304 启动自愈补建的剧集）"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM pragma_table_info('media_series') WHERE name = 'source_key'"
            )
            .await,
            1,
            "source_key 列应被补齐"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index'
                   AND name = 'idx_media_series_source_key'"
            )
            .await,
            1,
            "唯一索引应在 ALTER 之后建成"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM pragma_table_info('media_episode') WHERE name = 'description'"
            )
            .await,
            1,
            "media_episode.description 列应被补齐"
        );

        // 3) 索引真的生效（幂等键唯一）：同 key 第二条必须被拒。
        s.create_series("A", None, "series", None, Some("tg:group:1:9"))
            .await
            .unwrap();
        assert!(
            s.create_series("B", None, "series", None, Some("tg:group:1:9"))
                .await
                .is_err(),
            "source_key 唯一索引应拒绝重复的 TG 组键"
        );

        // 4) 新库冷启动同样可用。
        let fresh = Store::open(tmp_db("fresh")).await.unwrap();
        fresh
            .create_series("C", None, "series", None, Some("tg:group:2:9"))
            .await
            .unwrap();
    }

    /// 验收判据（BUG-103 已用过）：`media_episode_source` 左连接 `media_episode`
    /// 的悬空行计数。0 = 无孤儿。
    const ORPHAN_SOURCE_SQL: &str = "SELECT COUNT(*) FROM media_episode_source src
          LEFT JOIN media_episode e ON e.id = src.episode_id
         WHERE e.id IS NULL";

    /// 回归（BUG-124）：三个删除入口留下的**孤儿备用源行**必须在数据层被清掉。
    ///
    /// 缺陷原形：`remove_episode` / `delete_series` / `delete_media_item` 只删
    /// `media_episode`，从不碰 `media_episode_source`；而该表 `item_id` 全表 UNIQUE，
    /// 孤儿行占死名额，此后该条目挂到**任何**分集都 `UNIQUE constraint failed`，
    /// 且无外键级联、跨进程重启仍残留 → 条目永久锁死，用户无法自愈。
    ///
    /// 修法：`migrate()` 里加 AFTER DELETE 触发器（管将来）+ 一次全量清理（管过去）。
    /// 本测试同时覆盖「旧库→新代码」迁移路径（全新库测不出升级库的坑，见 BUG-044 教训）。
    #[tokio::test]
    async fn legacy_orphan_source_rows_are_cleaned_and_trigger_prevents_new_ones() {
        let path = tmp_db("legacy_orphan_src");
        // ① 造「旧库 + 孤儿行」：schema 无 cleanup 触发器，且 media_episode_source 里
        //    有一行指向**已被删掉**的分集（episode_id=999 在 media_episode 里不存在）。
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
                    kind TEXT NOT NULL DEFAULT 'series', poster TEXT, year INTEGER,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL DEFAULT 1,
                    episode_no INTEGER NOT NULL DEFAULT 1, title TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                CREATE TABLE media_episode_source (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, episode_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL UNIQUE, created_at INTEGER NOT NULL,
                    UNIQUE(episode_id, item_id)
                );
                INSERT INTO media_item (source, ref, title, kind, added_at) VALUES
                    ('tg','o:1','a','video',1), ('tg','o:2','b','video',2);
                INSERT INTO media_series (title, kind, created_at, updated_at) VALUES ('旧剧','series',1,1);
                INSERT INTO media_episode (series_id, item_id, season, episode_no) VALUES (1,1,1,1);
                -- 历史孤儿行：episode_id=999 已无对应分集
                INSERT INTO media_episode_source (episode_id, item_id, created_at) VALUES (999,2,1);
                "#,
            )
            .await
            .unwrap();
        }

        // ② 新代码打开旧库：必须成功（失败会让调用方回落空库，表现为「用户数据全没了」），
        //    且历史孤儿行被清理、触发器建成。
        let s = Store::open(&path)
            .await
            .expect("旧库必须能被新代码打开（迁移失败=回落空库=数据全丢）");
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM media_series WHERE title = '旧剧'"
            )
            .await,
            1,
            "迁移不得丢数据（按标题点验旧行；总数可能含 BUG-304 启动自愈补建的剧集）"
        );
        assert_eq!(
            scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await,
            0,
            "历史孤儿行必须在迁移时被清理"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger'
                   AND name='trg_media_episode_cleanup_sources'"
            )
            .await,
            1,
            "cleanup 触发器应建成"
        );

        // ③ 反向证伪：**绕过触发器**直插一条孤儿行，判据必须能报出 1 —— 否则上面
        //    「=0」的断言可能是假绿（查询本身写错却恒为 0）。
        let ghost = s
            .upsert_media_item("tg", "ghost:1", "ghost", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO media_episode_source (episode_id, item_id, created_at)
                 VALUES (999999, ?1, 1)",
                params![ghost],
            )
            .await
            .unwrap();
        assert_eq!(
            scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await,
            1,
            "直插的孤儿行必须被判据报出（反向证伪：否则断言是假的）"
        );
        s.conn
            .execute("DELETE FROM media_episode_source WHERE item_id = ?1", params![ghost])
            .await
            .unwrap();
        assert_eq!(scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await, 0, "证伪行应被清掉");

        // ④ 三个删除入口逐个验证：删完孤儿计数必须为 0。
        // 入口 1：remove_episode（删单集）
        let sid = s.create_series("S1", None, "series", None, None).await.unwrap();
        let a = s.upsert_media_item("tg", "r:1", "a", "video", None, None, None, None).await.unwrap();
        let b = s.upsert_media_item("tg", "r:2", "b", "video", None, None, None, None).await.unwrap();
        let ep = s.add_episode(sid, a, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, b).await.unwrap(), "前置条件：B 应挂为该集备用源");
        s.remove_episode(ep).await.unwrap();
        assert_eq!(
            scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await,
            0,
            "remove_episode 删分集后不得留孤儿备用源行"
        );

        // 入口 2：delete_series（删整部剧集）
        let sid2 = s.create_series("S2", None, "series", None, None).await.unwrap();
        let c = s.upsert_media_item("tg", "r:3", "c", "video", None, None, None, None).await.unwrap();
        let d = s.upsert_media_item("tg", "r:4", "d", "video", None, None, None, None).await.unwrap();
        let ep2 = s.add_episode(sid2, c, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep2, d).await.unwrap());
        s.delete_series(sid2).await.unwrap();
        assert_eq!(
            scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await,
            0,
            "delete_series 删剧集后不得留孤儿备用源行"
        );

        // 入口 3：delete_media_item（删条目，连带删它的分集）
        let sid3 = s.create_series("S3", None, "series", None, None).await.unwrap();
        let e = s.upsert_media_item("tg", "r:5", "e", "video", None, None, None, None).await.unwrap();
        let f = s.upsert_media_item("tg", "r:6", "f", "video", None, None, None, None).await.unwrap();
        let ep3 = s.add_episode(sid3, e, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep3, f).await.unwrap());
        s.delete_media_item(e).await.unwrap();
        assert_eq!(
            scalar_i64(&s.conn, ORPHAN_SOURCE_SQL).await,
            0,
            "delete_media_item 删条目后不得留孤儿备用源行"
        );

        // ⑤ 跨重启：清理与触发器都是持久化的，不是本连接内存态。
        drop(s);
        let s2 = Store::open(&path).await.unwrap();
        assert_eq!(
            scalar_i64(&s2.conn, ORPHAN_SOURCE_SQL).await,
            0,
            "重启后仍不得有孤儿行"
        );
    }

    // ───────────────────────── BUG-126：摘除墓碑 ─────────────────────────

    /// 剧集里当前编排的条目 id（顺序即编排顺序）。
    async fn episode_item_ids(s: &Store, series_id: i64) -> Vec<i64> {
        s.get_series(series_id)
            .await
            .unwrap()
            .unwrap()
            .episodes
            .iter()
            .map(|e| e.item_id)
            .collect()
    }

    /// 某条目在剧集里的分集 id（不在剧集里则为 0）。
    async fn episode_id_of(s: &Store, series_id: i64, item_id: i64) -> i64 {
        s.get_series(series_id)
            .await
            .unwrap()
            .unwrap()
            .episodes
            .iter()
            .find(|e| e.item_id == item_id)
            .map(|e| e.id)
            .unwrap_or(0)
    }

    /// 墓碑行数（BUG-126 判据）。
    async fn tombstone_count(s: &Store) -> i64 {
        scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode_removed").await
    }

    /// 剧集是否仍存在（BUG-126 剪枝判据）。
    async fn series_exists(s: &Store, series_id: i64) -> bool {
        s.get_series(series_id).await.unwrap().is_some()
    }

    /// 回归（BUG-126）：用户摘除的内容**不得**被自动路径重新编回；
    /// 但用户**显式**再加必须能加回来（否则是把 bug 修成另一个 bug）。
    ///
    /// 缺陷原形（BUG-112 在活库上实测）：`append_episodes_ranged` 只按**当前**
    /// `media_episode` 行去重，`remove_episode` 不留任何负向记录 —— 同一 TG 组下一次重新
    /// 缓存（自动成剧）把用户刚摘掉的条目**原样编回**，表现为「删了又回来」。
    /// （条目用 video：BUG-044 回归修复后分集只能是视频，墓碑机制与条目类型无关。）
    #[tokio::test]
    async fn automatic_append_does_not_resurrect_removed_episode_but_explicit_add_does() {
        let s = Store::open(tmp_db("tombstone")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "k:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "k:2", "b", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("S", None, "series", None, Some("tg:msgs:1:1"))
            .await
            .unwrap();

        // 自动成剧：同组两条一起编入。
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(a, None), (b, None)]).await.unwrap(),
            2
        );

        // 用户摘除 a 所在的那一集。
        let ep_a = episode_id_of(&s, sid, a).await;
        assert_ne!(ep_a, 0, "前置条件：a 应在剧集里");
        s.remove_episode(ep_a).await.unwrap();
        assert!(!episode_item_ids(&s, sid).await.contains(&a), "前置条件：a 已摘除");

        // ① 自动路径（同组重新缓存 / 自动成剧）：不得复活。
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(a, None), (b, None)]).await.unwrap(),
            0,
            "自动路径不得把用户摘除的条目编回（BUG-126）"
        );
        assert!(!episode_item_ids(&s, sid).await.contains(&a), "a 不得被复活");

        // ② 用户显式「加入剧集」：必须能加回来（墓碑被清）。
        assert_eq!(
            s.append_episodes(sid, 1, &[a]).await.unwrap(),
            1,
            "用户显式加入必须生效（否则误删后再也加不回来）"
        );
        assert!(episode_item_ids(&s, sid).await.contains(&a), "a 应被显式加回");

        // ③ 再摘一次，改走单条显式入口 `add_episode`：同样必须能加回。
        let ep_a = episode_id_of(&s, sid, a).await;
        s.remove_episode(ep_a).await.unwrap();
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(a, None)]).await.unwrap(),
            0,
            "摘除后自动路径仍不得复活"
        );
        s.add_episode(sid, a, 1, 9).await.unwrap();
        assert!(
            episode_item_ids(&s, sid).await.contains(&a),
            "add_episode 是用户显式操作，必须能加回"
        );
    }

    /// 回归（BUG-867）：Append 路径**单集声明区间**撞已占集号 ⇒ 并入该集备用源（×2），
    /// 不得退到尾部累加成新集（旧缺陷：同集号重入库被编成 EP8–EP14）。
    #[tokio::test]
    async fn append_single_slot_collision_merges_as_alternate_source_bug867() {
        let s = Store::open(tmp_db("bug867")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "k:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "k:2", "b", "video", None, None, None, None)
            .await
            .unwrap();
        let c = s
            .upsert_media_item("tg", "k:3", "c", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("S", None, "series", None, Some("tg:msgs:1:1"))
            .await
            .unwrap();

        // 先编 EP1、EP2（声明区间空闲，落声明位）。
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(a, Some((1, 1))), (b, Some((2, 2)))])
                .await
                .unwrap(),
            2
        );

        // 第三条也声明 EP1（撞已占号）⇒ 并入 EP1 备用源；集数不变、不产生 EP3。
        let added = s
            .append_episodes_ranged(sid, 1, &[(c, Some((1, 1)))])
            .await
            .unwrap();
        assert_eq!(added, 0, "撞号并入不新开集（返回 0 与幂等跳过同义）");

        let eps = s.get_series(sid).await.unwrap().unwrap().episodes;
        assert_eq!(eps.len(), 2, "集数不变（不得累加成 EP3）");
        let ep1 = eps.iter().find(|e| e.episode_no == 1).expect("EP1 存在");
        assert_eq!(ep1.item_id, a, "EP1 主条目不动");
        assert!(
            ep1.sources.iter().any(|sr| sr.item_id == c),
            "c 应并入 EP1 备用源（×2）"
        );
    }

    /// 回归（BUG-126）：摘除分集时，该集挂的**备用源**条目一并封住。
    ///
    /// 理由：用户删的是「**这一集**」，备用源是这一集的组成部分；不一并封住，它们会以
    /// 「另一集」的形态回来（自动成剧按条目重新编入）。
    #[tokio::test]
    async fn removing_an_episode_tombstones_its_alternate_sources_too() {
        let s = Store::open(tmp_db("tombstone_alt")).await.unwrap();
        let main = s
            .upsert_media_item("tg", "al:1", "main", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "al:2", "alt", "video", None, None, None, None)
            .await
            .unwrap();
        let filler = s
            .upsert_media_item("tg", "al:3", "filler", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();

        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        assert!(
            s.attach_episode_source(ep, alt).await.unwrap(),
            "前置条件：alt 应挂为该集备用源"
        );
        // 再放一集，保证剧集不因清空而被 prune（剧集没了墓碑也会随之被清，测不到本意）。
        s.add_episode(sid, filler, 1, 2).await.unwrap();

        s.remove_episode(ep).await.unwrap();

        // 主条目与备用源都应被封住：自动路径一律编不回来。
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(main, None), (alt, None)]).await.unwrap(),
            0,
            "主条目与备用源都不得被自动路径编回"
        );
        let live = episode_item_ids(&s, sid).await;
        assert!(!live.contains(&main) && !live.contains(&alt));

        // 用户显式加入仍可（备用源条目也能被显式编成正式分集）。
        assert_eq!(
            s.append_episodes(sid, 1, &[alt]).await.unwrap(),
            1,
            "显式加入备用源条目必须生效"
        );
        assert!(episode_item_ids(&s, sid).await.contains(&alt));
    }

    /// 回归（BUG-126）：删剧集只清**本剧**的墓碑，不得误伤别的剧集。
    ///
    /// 为什么必须显式测：`media_series.id`、`media_episode.id`、`media_episode_removed.series_id`
    /// 都是小整数自增。关联条件若写成跨表借位（如 `episode_id = OLD.id`），会在小整数区间
    /// **偶然命中**别的表的行 —— 表现为「删 A 剧把 B 剧的墓碑也清了」，且很难复现。
    #[tokio::test]
    async fn deleting_a_series_clears_only_its_own_tombstones() {
        let s = Store::open(tmp_db("tombstone_scope")).await.unwrap();
        let mut items = Vec::new();
        for i in 0..4 {
            items.push(
                s.upsert_media_item(
                    "tg",
                    &format!("sc:{i}"),
                    &format!("i{i}"),
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let s1 = s.create_series("S1", None, "series", None, None).await.unwrap();
        let s2 = s.create_series("S2", None, "series", None, None).await.unwrap();
        // 每部剧两集：摘掉第一集后剧集仍在（否则 prune 会把墓碑一并清掉，测不到本意）。
        let e1 = s.add_episode(s1, items[0], 1, 1).await.unwrap();
        s.add_episode(s1, items[1], 1, 2).await.unwrap();
        let e2 = s.add_episode(s2, items[2], 1, 1).await.unwrap();
        s.add_episode(s2, items[3], 1, 2).await.unwrap();

        s.remove_episode(e1).await.unwrap();
        s.remove_episode(e2).await.unwrap();
        assert_eq!(tombstone_count(&s).await, 2, "前置条件：两部剧各一条墓碑");

        s.delete_series(s1).await.unwrap();
        assert_eq!(tombstone_count(&s).await, 1, "删 S1 后应只剩 S2 的那条");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode_removed WHERE series_id = {s2}")
            )
            .await,
            1,
            "S2 的墓碑必须保留（不得被 S1 的删除误伤）"
        );
        // S2 的墓碑仍应生效：自动路径编不回来。
        assert_eq!(
            s.append_episodes_ranged(s2, 1, &[(items[2], None)]).await.unwrap(),
            0,
            "S2 的墓碑仍应拦住自动路径"
        );
    }

    /// BUG-693（用户 2026-11-02 第 5 条）：上移 / 下移 = **集号 ±1**，目标槽被占则对调。
    ///
    /// 判据直接照抄用户原话：
    /// - 「5 上移应该是 4」—— 集号有断层（1、3、5）时，第 5 集上移落到 **4**，
    ///   而不是旧实现那样跨过 4 直接和 3 换（一次点击跳两号）；
    /// - 「4 再上移和 3 互换」—— 再上移时目标槽 3 被占 ⇒ 两条对调；
    /// - 「考虑 5 是否要支持下移,如果不需要,这时候应该灰度」—— 最后一集下移返回 `false`
    ///   （下移只对调、不延长集号），由前端把按钮置灰。
    #[tokio::test]
    async fn move_episode_steps_by_one_and_swaps_on_collision() {
        let s = Store::open(tmp_db("move_episode_step")).await.unwrap();
        let mut items = Vec::new();
        for i in 0..3 {
            items.push(
                s.upsert_media_item(
                    "tg",
                    &format!("mv:{i}"),
                    &format!("m{i}"),
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let sid = s.create_series("MV", None, "series", None, None).await.unwrap();
        // 刻意造断层：1、3、5（旧实现取「最近的另一集」⇒ 5 上移会落到 3）
        let e1 = s.add_episode(sid, items[0], 1, 1).await.unwrap();
        let e3 = s.add_episode(sid, items[1], 1, 3).await.unwrap();
        let e5 = s.add_episode(sid, items[2], 1, 5).await.unwrap();

        // ① 5 上移 ⇒ 4（目标槽空，直接落号）
        assert!(s.move_episode(e5, true).await.unwrap(), "5 上移应成功");
        assert_eq!(episode_no_of(&s, e5).await, 4, "5 上移应该是 4");
        assert_eq!(episode_no_of(&s, e3).await, 3, "3 未被占用时不得被挪走");

        // ② 4 再上移 ⇒ 与 3 互换
        assert!(s.move_episode(e5, true).await.unwrap(), "4 再上移应成功");
        assert_eq!(episode_no_of(&s, e5).await, 3, "4 再上移应与 3 互换");
        assert_eq!(episode_no_of(&s, e3).await, 4, "被换下的那条落到原槽 4");

        // ③ 下移回去 ⇒ 目标槽 4 被占 ⇒ 再换回来
        assert!(s.move_episode(e5, false).await.unwrap(), "下移应成功");
        assert_eq!(episode_no_of(&s, e5).await, 4, "下移一格回到 4");
        assert_eq!(episode_no_of(&s, e3).await, 3, "对调后另一条回到 3");

        // ④ 边界：第一集上移、最后一集下移 ⇒ false（前端据此置灰）
        assert!(!s.move_episode(e1, true).await.unwrap(), "第一集上移应返回 false");
        assert!(
            !s.move_episode(e5, false).await.unwrap(),
            "最后一集下移应返回 false（下移只对调、不延长集号）"
        );
    }

    /// **BUG-720（第三次复报） 迁移**：上一版拆掉的 `UNIQUE(series_id, season, episode_no)`
    /// 必须被**补回来**，而且补之前要把上一版写进去的重复槽位**收敛**成一行
    /// （多余行的内容降为该集的备用源 / 挂图，行本身退场）。
    ///
    /// 造「坏库」的方式：先用正常库建好数据，再把表**按上一版的定义**重建一次
    ///（不带 UNIQUE），并手动塞一条同槽第二行 —— 这正是「用户升级前那个库」的样子。
    ///
    /// 反向证伪：把 `migrate` 里的收敛步骤去掉 ⇒ 重建时撞 UNIQUE 直接报错（用例 panic）；
    /// 把新表的 UNIQUE 去掉 ⇒ ④（同槽第二行必须写不进去）FAIL。
    #[tokio::test]
    async fn migrate_restores_slot_unique_and_merges_duplicates() {
        let path = tmp_db("bug731_restore_slot_unique");
        let s = Store::open(&path).await.unwrap();
        let vid = s
            .upsert_media_item("tg", "mig:v", "旧集", "video", None, None, None, None)
            .await
            .unwrap();
        let vid2 = s
            .upsert_media_item("tg", "mig:v2", "同集另一源", "video", None, None, None, None)
            .await
            .unwrap();
        let photo = s
            .upsert_media_item("tg", "mig:p", "旧图", "photo", None, None, None, None)
            .await
            .unwrap();
        let sid = s.create_series("迁移剧", None, "series", None, None).await.unwrap();
        let ep = s.add_episode(sid, vid, 1, 1).await.unwrap();
        assert!(s.add_episode_image(ep, photo).await.unwrap());

        // 把表按「上一版（无 UNIQUE）」重建，模拟被拆过约束的库。
        s.conn
            .execute_batch(
                "BEGIN IMMEDIATE;
                 CREATE TABLE media_episode_old (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    series_id INTEGER NOT NULL, item_id INTEGER NOT NULL,
                    season INTEGER NOT NULL DEFAULT 1, episode_no INTEGER NOT NULL DEFAULT 1,
                    title TEXT, description TEXT, origin_series_title TEXT,
                    origin_episode_no INTEGER, episode_no_end INTEGER,
                    poster_item_id INTEGER
                 );
                 -- BUG-753：`skip_segments` 列已迁到按来源表并从 media_episode 删除
                 -- ⇒ 这里按列名显式拷贝（`SELECT *` 会因列数不等而失败）。
                 INSERT INTO media_episode_old
                     (id, series_id, item_id, season, episode_no, title, description,
                      origin_series_title, origin_episode_no, episode_no_end, poster_item_id)
                 SELECT id, series_id, item_id, season, episode_no, title, description,
                        origin_series_title, origin_episode_no, episode_no_end, poster_item_id
                   FROM media_episode;
                 DROP TABLE media_episode;
                 ALTER TABLE media_episode_old RENAME TO media_episode;
                 CREATE INDEX IF NOT EXISTS idx_media_episode_series ON media_episode(series_id);
                 CREATE UNIQUE INDEX IF NOT EXISTS idx_media_episode_item_unique ON media_episode(item_id);
                 COMMIT;",
            )
            .await
            .unwrap();
        // 前提自检：表级唯一约束确实没了，否则这个用例什么也没测。
        assert!(
            !slot_has_unique(&s).await,
            "测试前提：重建后的表必须**没有**表级 UNIQUE"
        );
        // 上一版的产物：同槽第二行（这就是截图里「两个第一集」的来源）。
        s.conn
            .execute(
                "INSERT INTO media_episode (series_id, item_id, season, episode_no)
                 VALUES (?1, ?2, 1, 1)",
                params![sid, vid2],
            )
            .await
            .expect("前提：无约束时同槽第二行写得进去");
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND season = 1 AND episode_no = 1",
                params![sid]
            )
            .await
            .unwrap(),
            2,
            "前提：库里确实有两个 S1E1"
        );

        // 跑真实迁移。
        migrate(&s.conn).await.unwrap();

        // ① 唯一约束回来了。
        assert!(slot_has_unique(&s).await, "迁移必须把「同季集号唯一」补回来");

        // ② 只剩一行，且是 `MIN(id)` 那条；id / 槽位一字不变（子表按 id 指）。
        let eps = s.get_series(sid).await.unwrap().unwrap().episodes;
        assert_eq!(eps.len(), 1, "一集恒一行：两个 S1E1 必须收敛成一个");
        assert_eq!(eps[0].id, ep, "保留 `MIN(id)` 那条（与槽位占用者同一口径）");
        assert_eq!((eps[0].season, eps[0].episode_no), (1, 1));
        assert_eq!(eps[0].item_id, vid, "主内容不变");

        // ③ 被收敛掉那条的内容**没丢**：降为这一集的备用源。
        let srcs = eps[0].sources.iter().map(|x| x.item_id).collect::<Vec<_>>();
        assert_eq!(srcs, vec![vid2], "多余行的视频必须降为备用源，不是删掉");

        // ④ 挂图也还在（id 没换 ⇒ 子表仍指得到）。
        let imgs = eps[0].images.iter().map(|i| i.item_id).collect::<Vec<_>>();
        assert_eq!(imgs, vec![photo], "挂图必须跟着 episode id 一起活下来");

        // ⑤ 约束真的生效：再插一条同槽必须失败。
        let vid3 = s
            .upsert_media_item("tg", "mig:v3", "第三条", "video", None, None, None, None)
            .await
            .unwrap();
        assert!(
            s.conn
                .execute(
                    "INSERT INTO media_episode (series_id, item_id, season, episode_no)
                     VALUES (?1, ?2, 1, 1)",
                    params![sid, vid3],
                )
                .await
                .is_err(),
            "同槽第二行必须被约束挡住（2 个第一集是绝对禁止的）"
        );
    }

    /// **BUG-720（第三次复报）**（用户 2026-11-03）：「**第一集是唯一的**，多源、多视频、
    /// 多多多全是允许的……**2 个第一集选集是绝对禁止的**」。
    ///
    /// 手工改集号撞号 ⇒ **并入那一集**：本条（用户正在编辑的行）留下并落到目标槽，
    /// 目标槽原来的那一行退场、它的内容降为本集的备用源。一集恒一行。
    ///
    /// 三次翻转的历史都写在这里，避免下一个人再把它翻回去：
    ///   - ① 拒绝 + 提示「请先把那一集改成别的号」→ 违反「改集号不允许任何限制」；
    ///   - ② 同号两行并存 → 出现两个「第一集」，用户判定「绝对禁止」；
    ///   - ③ 对调 → 用户判定「这部分逻辑完全错误」（他没要求动别人）；
    ///   - ④ 并入（本用例）＝ 既无限制、又唯一、又不动别人的位置语义。
    ///
    /// 反向变异：让 `place_episode_in_slot` 的 `!allow_swap` 分支恢复「直接落号」⇒ ① FAIL
    ///（会撞 UNIQUE 报错）。
    #[tokio::test]
    async fn update_episode_merges_into_occupied_slot() {
        let s = Store::open(tmp_db("episode_slot_collision_merge")).await.unwrap();
        let mut items = Vec::new();
        for i in 0..2 {
            items.push(
                s.upsert_media_item(
                    "tg",
                    &format!("sc:{i}"),
                    &format!("c{i}"),
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let sid = s.create_series("SC", None, "series", None, None).await.unwrap();
        let e1 = s.add_episode(sid, items[0], 1, 1).await.unwrap();
        let e8 = s.add_episode(sid, items[1], 1, 8).await.unwrap();

        let edit_no = |no: i64| EpisodeEdit {
            title: None,
            description: None,
            season: None,
            episode_no: Some(no),
            episode_no_end: None,
            skip_segments: None,
            skip_source_item_id: None,
            poster_item_id: None,
            // BUG-1215 L2 新增列：夹具补齐，否则整个 lib test 目标编译失败。
            poster_frame_index: None,
        };

        // ① 8 → 1（1 已被另一条占）⇒ 成功，且**只剩一行 S1E1**。
        assert!(
            s.update_episode(e8, &edit_no(1)).await.unwrap(),
            "撞号必须允许：改集号不允许任何前置条件"
        );
        let eps = s.get_series(sid).await.unwrap().unwrap().episodes;
        assert_eq!(eps.len(), 1, "一集恒一行：绝不能出现两个「第一集」");
        let only = &eps[0];
        assert_eq!(only.id, e8, "留下的是用户正在编辑的那一行（id 不变）");
        assert_eq!(only.item_id, items[1], "主内容是被改号的那条");
        assert_eq!((only.season, only.episode_no), (1, 1), "落到目标槽 1");
        let srcs = only.sources.iter().map(|x| x.item_id).collect::<Vec<_>>();
        assert_eq!(
            srcs,
            vec![items[0]],
            "原第一集的内容必须降为备用源（多源允许，多行禁止）"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1",
                params![e1]
            )
            .await
            .unwrap(),
            0,
            "被并入的那一行必须退场"
        );

        // ② 1 → 2（空槽）⇒ 正常落号，不碰任何别的条目。
        assert!(s.update_episode(e8, &edit_no(2)).await.unwrap(), "空槽应落号成功");
        let eps = s.get_series(sid).await.unwrap().unwrap().episodes;
        assert_eq!(eps.len(), 1);
        assert_eq!((eps[0].season, eps[0].episode_no), (1, 2));
        assert_eq!(
            eps[0].sources.iter().map(|x| x.item_id).collect::<Vec<_>>(),
            vec![items[0]],
            "换号不得丢掉备用源"
        );
    }

    /// 实测（BUG-126 规格第 3 条的前提）：`media_episode.item_id` **没有**全表唯一约束 ——
    /// 同一内容可以同时是「另一剧的主条目」与「本剧某集的备用源」。
    ///
    /// 因此「备用源一并 tombstone」的安全性**不来自**「理论上不可能同时是别集主源」，
    /// 而来自墓碑按 `(series_id, item_id)` 限定在**本剧**：别的剧集（乃至同剧别的季）的
    /// 既有编排不受影响。本测试把「前提」与「安全性」一并钉住。
    #[tokio::test]
    async fn tombstone_is_scoped_to_its_series_even_if_item_is_primary_elsewhere() {
        let s = Store::open(tmp_db("tombstone_scoped")).await.unwrap();
        let x = s
            .upsert_media_item("tg", "sp:1", "x", "video", None, None, None, None)
            .await
            .unwrap();
        let y = s
            .upsert_media_item("tg", "sp:2", "y", "video", None, None, None, None)
            .await
            .unwrap();
        let f = s
            .upsert_media_item("tg", "sp:3", "f", "video", None, None, None, None)
            .await
            .unwrap();
        let s1 = s.create_series("S1", None, "series", None, None).await.unwrap();
        let s2 = s.create_series("S2", None, "series", None, None).await.unwrap();

        // x 是 S2 的主条目……
        s.add_episode(s2, x, 1, 1).await.unwrap();
        // ……同时挂成 S1 某集的备用源（实测：这是**允许**的）。
        let ep_y = s.add_episode(s1, y, 1, 1).await.unwrap();
        s.add_episode(s1, f, 1, 2).await.unwrap();
        assert!(
            s.attach_episode_source(ep_y, x).await.unwrap(),
            "实测：同一内容可同时是另一剧的主条目与本剧的备用源（media_episode.item_id 无全表唯一约束）"
        );

        // 摘除 S1 的那一集 → 墓碑 (S1, x) 与 (S1, y)。
        s.remove_episode(ep_y).await.unwrap();

        assert_eq!(
            s.append_episodes_ranged(s1, 1, &[(x, None)]).await.unwrap(),
            0,
            "本剧墓碑应拦住自动路径"
        );
        assert!(
            episode_item_ids(&s, s2).await.contains(&x),
            "墓碑必须限定在本剧：不得影响 S2 里 x 的既有编排"
        );
    }

    /// BUG-1121（2026-11-20）：按规范化标题反查自动剧，阻止同一内容跨频道重复建实体。
    /// 判据：① 多条同名自动剧返回 id 最小者（归并目标）；② 手工剧（source_key NULL）
    /// 不参与查重（"允许同名不同内容"由用户手工剧承载）；③ 大小写/首尾空格归一化。
    #[tokio::test]
    async fn canonical_title_dedup_excludes_manual_series_bug1121() {
        let s = Store::open(tmp_db("bug1121_canonical_title")).await.unwrap();
        // 手工剧（source_key NULL）先建，标题相同但不得被查中。
        let manual = s
            .create_series("沉默的羔羊", None, "series", None, None)
            .await
            .unwrap();
        assert_eq!(s.find_series_by_canonical_title("沉默的羔羊").await.unwrap(), None,
            "手工剧（source_key NULL）不参与自动查重");
        // 两个频道的自动剧，同名不同 key。
        let a = s.create_series("沉默的羔羊", None, "series", None, Some("tg:named:111:沉默的羔羊")).await.unwrap();
        let b = s.create_series("沉默的羔羊", None, "series", None, Some("tg:named:222:沉默的羔羊")).await.unwrap();
        assert_eq!(s.find_series_by_canonical_title("沉默的羔羊").await.unwrap(), Some(a),
            "命中 id 最小的自动剧作为归并目标");
        assert_eq!(s.find_series_by_canonical_title("  沉默的羔羊  ").await.unwrap(), Some(a),
            "首尾空格归一化");
        assert_ne!(a, b, "前置：两条自动剧已存在（存量 Xn 形态）");
        assert_ne!(a, manual);
    }

    /// BUG-1124 根源避免：标题变体收敛到同一去重键，且不同季绝不误并。
    #[test]
    fn dedup_series_key_converges_variants_but_keeps_season_bug1124() {
        use crate::media::dedup_series_key;
        let base = dedup_series_key("有五个姐姐的我");
        // 用户真库实测的 11 条变体形态（脱敏：保留结构，不复现真实频道号）。
        for variant in [
            "🌟【有五个姐姐的我】第1-9集 完整剧集连载中    #有五个姐姐的我",
            "#ai短剧 #Ai成人短剧 《有五个姐姐的我 》",
            "有五个姐姐的我 第5-7集 连载中 全系列完整版",
            "📱【有五个姐姐的我】第1-10集 连载中",
            "有五个姐姐的我 EP2 原档 内群抢先更新",
        ] {
            assert_eq!(dedup_series_key(variant), base, "变体必须收敛: {variant}");
        }
        // 第二季是不同内容：规范成 s2，与第一季（无季号）键不同 ⇒ 不自动并。
        let s2 = dedup_series_key("有五个姐姐的我 第二季 EP2 无水原档");
        assert_ne!(s2, base, "第二季不得并入第一季");
        assert_eq!(s2, dedup_series_key("《有五个姐姐的我》第2季 第1集"), "季号数字/中文归一");
        // 沉默的羔羊 X4 的转发变体
        let lamb = dedup_series_key("沉默的羔羊");
        assert_eq!(dedup_series_key("📱 【沉默的羔羊】"), lamb);
        assert_eq!(dedup_series_key("#ai短剧 #Ai成人短剧 《 沉默的羔羊 》"), lamb);
    }

    /// 回归（BUG-126 跨剪枝）：TG 自动成剧的剧集被**剪枝**后，按 `source_key` 重建仍被拦。
    ///
    /// 缺陷原形（用户真实场景）：一个只有 1 个视频的 TG 组，用户把视频移除 → 该剧 0 分集 →
    /// `prune_empty_series` 删掉剧集行 → 触发器清墓碑 → 下次同组同步按 `source_key` 重建
    /// （**新 id**）→ 旧墓碑 `(旧 id, item)` 不再匹配 → **条目回来了**。
    /// 修法：墓碑快照 `source_key`，匹配时按 key 兜底；触发器只清 `source_key IS NULL` 的墓碑。
    #[tokio::test]
    async fn tombstone_survives_prune_and_blocks_source_key_rebuild() {
        let s = Store::open(tmp_db("tombstone_prune")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "pr:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("S", None, "series", None, Some("tg:group:1:1"))
            .await
            .unwrap();
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(a, None)]).await.unwrap(),
            1
        );

        // 用户移除这部剧**唯一**一集 → 触发剪枝。
        let ep = episode_id_of(&s, sid, a).await;
        s.remove_episode(ep).await.unwrap();
        assert!(!series_exists(&s, sid).await, "前置条件：0 分集应触发剪枝删剧");
        assert_eq!(
            tombstone_count(&s).await,
            1,
            "带 source_key 的墓碑必须活过剪枝（否则第 1 步白做）"
        );

        // 下次同组同步：按 source_key 重建剧集（新 id）→ 不得复活。
        assert_eq!(
            s.find_series_by_source_key("tg:group:1:1").await.unwrap(),
            None,
            "前置条件：剧集已被剪枝，反查应为空"
        );
        let sid2 = s
            .create_series("S", None, "series", None, Some("tg:group:1:1"))
            .await
            .unwrap();
        assert_ne!(sid2, sid, "重建必然是新 id");
        assert_eq!(
            s.append_episodes_ranged(sid2, 1, &[(a, None)]).await.unwrap(),
            0,
            "按 source_key 重建的剧集必须仍被墓碑拦住（BUG-126 跨剪枝）"
        );
        assert!(!episode_item_ids(&s, sid2).await.contains(&a));

        // 用户显式加入仍能加回（清墓碑也覆盖按 key 的形态）。
        assert_eq!(s.append_episodes(sid2, 1, &[a]).await.unwrap(), 1);
        assert!(episode_item_ids(&s, sid2).await.contains(&a));
    }

    /// 实测结论（BUG-126 规格第 7 条）：**手工剧集**（`source_key IS NULL`）被剪枝后，
    /// 其墓碑被触发器清掉是**可接受**的。
    ///
    /// 依据：没有任何路径会重建手工剧集 —— 自动成剧的反查 `find_series_by_source_key`
    /// 只按**非空** key 匹配（`WHERE source_key = ?`），手工剧集永远匹配不到；自动成剧的
    /// 建剧一律 `Some(key)`。故清掉墓碑不会导致复活，反而避免行泄漏。
    #[tokio::test]
    async fn manual_series_prune_clears_its_tombstone() {
        let s = Store::open(tmp_db("tombstone_manual_prune")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "mp:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        // 手工建剧：source_key = None。
        let sid = s.create_series("Manual", None, "series", None, None).await.unwrap();
        s.add_episode(sid, a, 1, 1).await.unwrap();

        let ep = episode_id_of(&s, sid, a).await;
        s.remove_episode(ep).await.unwrap();

        assert!(!series_exists(&s, sid).await, "前置条件：0 分集应触发剪枝删剧");
        assert_eq!(
            tombstone_count(&s).await,
            0,
            "手工剧集无重建路径 → 剪枝清墓碑是可接受的（避免行泄漏）"
        );
        // 佐证「无重建路径」：手工剧集的 source_key 为 NULL，任何非空 key 都反查不到它。
        assert_eq!(
            s.find_series_by_source_key("tg:group:1:1").await.unwrap(),
            None
        );
    }

    /// 回归（BUG-126）：低层 `delete_series`（自动成剧**回滚**用的那条）**不得**清带键墓碑；
    /// 用户显式 `delete_series_explicit` 才把两种形态都清掉。
    ///
    /// 为什么必须分开：回滚删的是「刚重建出来的空壳」，若它顺手清墓碑，用户摘除记录会被抹掉
    /// → 下一次同步立刻复活 —— 正好把本次修复抵消掉。
    #[tokio::test]
    async fn low_level_delete_keeps_keyed_tombstones_but_explicit_delete_clears_them() {
        let s = Store::open(tmp_db("tombstone_delete_split")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "ds:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "ds:2", "b", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("S", None, "series", None, Some("tg:group:9:9"))
            .await
            .unwrap();
        s.add_episode(sid, a, 1, 1).await.unwrap();
        s.add_episode(sid, b, 1, 2).await.unwrap();
        let ep_a = episode_id_of(&s, sid, a).await;
        s.remove_episode(ep_a).await.unwrap();
        assert_eq!(tombstone_count(&s).await, 1);

        // 低层删（回滚路径）：带键墓碑必须保留。
        s.delete_series(sid).await.unwrap();
        assert_eq!(
            tombstone_count(&s).await,
            1,
            "低层 delete_series 不得清带键墓碑（自动成剧回滚依赖此行为）"
        );

        // 重建同 key 剧集 → 仍被拦。
        let sid2 = s
            .create_series("S", None, "series", None, Some("tg:group:9:9"))
            .await
            .unwrap();
        assert_eq!(
            s.append_episodes_ranged(sid2, 1, &[(a, None)]).await.unwrap(),
            0,
            "低层删剧后重建，墓碑仍应生效"
        );

        // 用户显式删剧：两种形态都清。
        s.delete_series_explicit(sid2).await.unwrap();
        assert_eq!(
            tombstone_count(&s).await,
            0,
            "用户显式删剧应清掉带键墓碑（负向记录已完成使命）"
        );
    }

    /// 回归（BUG-475）：用户**显式**删掉一部带 `source_key` 的剧集后，必须写「剧集级删除封禁」
    ///（落到 `media_series_removed`），否则自动成剧路径（monitor 重启重跑缓存任务 /
    /// `reconcile_unfiled_items`）会按 `source_key` 把剧集**重建回来** —— 即用户报告的
    /// 「删了又回来，像病毒」。分集级墓碑（BUG-126）早已存在；剧集级此前缺失，是本 bug 的根因。
    #[tokio::test]
    async fn delete_series_explicit_writes_series_removal_ban() {
        let s = Store::open(tmp_db("series_ban_write")).await.unwrap();
        let a = s
            .upsert_media_item("tg", "sb:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("S", None, "series", None, Some("tg:named:1:Show"))
            .await
            .unwrap();
        s.add_episode(sid, a, 1, 1).await.unwrap();

        // 前置：删之前无封禁。
        assert!(
            !s.is_series_removed("tg:named:1:Show").await.unwrap(),
            "前置条件：删剧前不应有封禁"
        );

        // 用户显式删剧。
        s.delete_series_explicit(sid).await.unwrap();

        assert!(!series_exists(&s, sid).await, "剧集应已被删");
        assert_eq!(
            tombstone_count(&s).await,
            0,
            "用户显式删剧应清掉分集墓碑（负向记录完成使命）"
        );
        assert!(
            s.is_series_removed("tg:named:1:Show").await.unwrap(),
            "BUG-475：删剧必须写剧集级封禁，否则会自动重建"
        );
    }

    /// 回归（BUG-475）：封禁写好后，自动归集路径 `file_items_into_series`（`reconcile_unfiled_items`
    /// 的底层）遇到被封禁的 `source_key` 必须**放弃重建**，让底层 `media_item` 保持未归档态。
    ///
    /// 用「本地条目」走 `(None,None)` 退化键 `item:{id}`（与 TG 条目走 `tg:named:` / `tg:group:`
    /// 同一把守卫逻辑），确定性地复现「删剧 → 重启 reconcile → 不该复活」。
    #[tokio::test]
    async fn reconcile_does_not_resurrect_explicitly_removed_series() {
        let s = Store::open(tmp_db("series_ban_guard")).await.unwrap();
        // 非 tg 来源（ref 无法解析为 chat:msg）的条目，file_items_into_series 退化键 = `item:{id}`。
        let id = s
            .upsert_media_item("local", "D:/x/a.mp4", "a", "video", Some("D:/x/a.mp4"), None, None, None)
            .await
            .unwrap();
        let key = format!("item:{id}");

        // 模拟「此前用户显式删过这部剧」：先建带键剧集、挂一集、再显式删（写封禁）。
        let sid = s
            .create_series("S", None, "series", None, Some(&key))
            .await
            .unwrap();
        s.add_episode(sid, id, 1, 1).await.unwrap();
        s.delete_series_explicit(sid).await.unwrap();
        assert!(s.is_series_removed(&key).await.unwrap(), "前置：封禁已写");

        // 重启后 reconcile 孤儿条目：必须不重建被封禁的剧集。
        let (created, attached) = s.file_items_into_series(&[id]).await.unwrap();
        assert_eq!(created, 0, "BUG-475：被封禁的剧集不得被自动重建");
        assert_eq!(attached, 0, "BUG-475：孤儿条目保持未归档态");
        assert_eq!(
            s.find_series_by_source_key(&key).await.unwrap(),
            None,
            "BUG-475：封禁后反查仍应为空（剧集未复活）"
        );
    }

    /// 回归（BUG-1019）：手工 / 本地 / 导入剧集（`source_key = NULL`）被用户显式删除后，
    /// 进程重启 + monitor 重跑归档必须**不复活** —— 旧实现只在 `source_key` 非空时才写封禁，
    /// `item:{item_id}` 退化键无人封禁，孤儿条目被重新归集回一部剧
    /// （「删了又回来，像病毒」；用户复报：删除后重开 APP 仍出现）。
    #[tokio::test]
    async fn null_source_key_series_stays_deleted_after_reconcile() {
        let s = Store::open(tmp_db("null_key_series_ban")).await.unwrap();
        // 手工剧集：无 source_key（create_series 第 5 参传 None）。
        let id = s
            .upsert_media_item("local", "D:/y/b.mp4", "b", "video", Some("D:/y/b.mp4"), None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("Manual", None, "series", None, None)
            .await
            .unwrap();
        s.add_episode(sid, id, 1, 1).await.unwrap();

        // 前置：手工剧集无 source_key。
        assert!(
            s.series_source_key(sid).await.unwrap().is_none(),
            "前置：手工剧集 source_key 应为 NULL"
        );

        s.delete_series_explicit(sid).await.unwrap();
        assert!(!series_exists(&s, sid).await, "剧集应已被删");

        // 重启后 reconcile 孤儿条目：必须不重建（BUG-1019 修复点）。
        let (created, attached) = s.file_items_into_series(&[id]).await.unwrap();
        assert_eq!(created, 0, "BUG-1019：NULL 源键剧集删除后不得被自动重建");
        assert_eq!(attached, 0);
        assert!(
            s.is_series_removed(&format!("item:{id}")).await.unwrap(),
            "BUG-1019：删剧必须按 item:{id} 写封禁"
        );
    }

    /// 追加分集的幂等粒度：**同季**去重，跨季允许。
    ///
    /// 前者防「重复缓存同一条消息 → 剧集里出现重复分集」（BUG-031 主诉）；
    /// 后者保护用户显式把同一素材编入另一季的合法编排。
    #[tokio::test]
    async fn append_episodes_dedups_globally_by_item_bug292() {
        let s = Store::open(tmp_db("append")).await.unwrap();
        let a = s
            .upsert_media_item("local", "D:/x/a.mp4", "a", "video", Some("D:/x/a.mp4"), None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("local", "D:/x/b.mp4", "b", "video", Some("D:/x/b.mp4"), None, None, None)
            .await
            .unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();

        assert_eq!(s.append_episodes(sid, 1, &[a, b]).await.unwrap(), 2);
        // 同季重复追加：全部跳过，不产生重复分集。
        assert_eq!(s.append_episodes(sid, 1, &[a, b]).await.unwrap(), 0);
        assert_eq!(s.append_episodes(sid, 1, &[b, a]).await.unwrap(), 0);
        // D22-A④：`media_episode UNIQUE(item_id)` ⇒ 一个条目全局只属一集；
        // 跨季重复追加被**跳过**（旧行为「同一素材可在另一季出现」已被该决策取代）。
        assert_eq!(s.append_episodes(sid, 2, &[a]).await.unwrap(), 0);

        let det = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(det.episodes.len(), 2, "S1 两集（跨季重复不再新增分集）");
        let mut nos: Vec<(i64, i64)> = det
            .episodes
            .iter()
            .map(|e| (e.season, e.episode_no))
            .collect();
        nos.sort();
        assert_eq!(nos, vec![(1, 1), (1, 2)], "集号应连续无跳号");
    }

    /// ③b：#标签提取。判定必须是**词首 + Unicode 字母数字**，
    /// 否则 URL 片段 / `C#` 会被误当标签，而中文标签会被漏掉。
    #[test]
    fn extract_hash_tags_handles_cjk_and_rejects_non_tags() {
        // 正常：中英混合、多标签
        assert_eq!(
            extract_hash_tags("第3集 #短剧 #Action 更新了"),
            vec!["短剧".to_string(), "Action".to_string()]
        );
        // 大小写不敏感去重，保留首次写法
        assert_eq!(
            extract_hash_tags("#Action #action #ACTION"),
            vec!["Action".to_string()]
        );
        // 下划线允许
        assert_eq!(extract_hash_tags("#new_ep"), vec!["new_ep".to_string()]);
        // 结尾标点不吃进标签
        assert_eq!(
            extract_hash_tags("看这个 #推荐, 还有 #剧集。"),
            vec!["推荐".to_string(), "剧集".to_string()]
        );
        // 非词首的 `#` 不算标签：URL fragment / C# / 连续井号
        assert_eq!(extract_hash_tags("http://x/a#b"), Vec::<String>::new());
        assert_eq!(extract_hash_tags("C# 与 F#"), Vec::<String>::new());
        assert_eq!(extract_hash_tags("##"), Vec::<String>::new());
        // 裸 `#` 与空串
        assert_eq!(extract_hash_tags("# 只有井号"), Vec::<String>::new());
        assert_eq!(extract_hash_tags(""), Vec::<String>::new());
        // 超长（>64）丢弃（BUG-099：上限已从 32 提到 64）
        let long = format!("#{}", "a".repeat(80));
        assert_eq!(extract_hash_tags(&long), Vec::<String>::new());
        // 行首（前面无字符）也算词首
        assert_eq!(extract_hash_tags("#开播"), vec!["开播".to_string()]);
        // 词内连字符/点保留，但结尾的被剥掉
        assert_eq!(
            extract_hash_tags("#异世界-瓦尔哈拉 与 #tag."),
            vec!["异世界-瓦尔哈拉".to_string(), "tag".to_string()]
        );
    }

    /// ③b：**括号型标签**（超出 TG 链接器的扩展）。
    ///
    /// 实测中文频道的真实 caption 形如
    /// `😀 #《异世界男妓-瓦尔哈拉神枪馆》 EP-2 … 关键词：#西瓜短剧 #AI短剧`，
    /// 若只认 TG 的 `#字母数字` 规则，剧名标签**一个都提不到**。
    #[test]
    fn extract_hash_tags_supports_bracketed_names() {
        // BUG-099 拍板：仅 `#` 标识，《》（）()[] 当普通文字 —— 括号成为标签名的一部分。
        // 实测原样式：书名号剧名 + 无空格连写的多个标签
        let real = "😀😀 #《异世界男妓-瓦尔哈拉神枪馆》 EP-2\n关键词：#西瓜短剧 #AI短剧 #熟女档案";
        assert_eq!(
            extract_hash_tags(real),
            vec![
                "《异世界男妓-瓦尔哈拉神枪馆》".to_string(),
                "西瓜短剧".to_string(),
                "AI短剧".to_string(),
                "熟女档案".to_string(),
            ]
        );
        // 相邻括号型标签（无空格连写）也要各自成标签
        assert_eq!(
            extract_hash_tags("#《甲》#《乙》"),
            vec!["《甲》".to_string(), "《乙》".to_string()]
        );
        // 其余括号对：整段（含括号）作为标签名
        assert_eq!(extract_hash_tags("#（全角）"), vec!["（全角）".to_string()]);
        assert_eq!(extract_hash_tags("#(half)"), vec!["(half)".to_string()]);
        assert_eq!(extract_hash_tags("#[brack]"), vec!["[brack]".to_string()]);
        // 只有开括号、没闭合 → 括号即普通文字，整段（含括号）作为标签名
        assert_eq!(
            extract_hash_tags("#《没闭合\n下一行"),
            vec!["《没闭合".to_string()]
        );
        assert_eq!(
            extract_hash_tags("#《没闭合"),
            vec!["《没闭合".to_string()],
            "开括号无闭合时整段（含括号）作标签名"
        );
        // 括号内为空（纯括号）无实义内容 → 丢弃，无标签
        assert_eq!(extract_hash_tags("#《》"), Vec::<String>::new());
        // 括号型与裸标签混排
        assert_eq!(
            extract_hash_tags("#《剧》 与 #裸标"),
            vec!["《剧》".to_string(), "裸标".to_string()]
        );
    }

    #[test]
    fn caption_segments_derives_render_model() {
        // 无标签：单段覆盖全文
        assert_eq!(
            caption_segments("普通文字没有标签"),
            vec![CaptionSeg {
                text: "普通文字没有标签".into(),
                is_tag: false,
                tag: None
            }]
        );
        // 标签段含前导 `#`，普通文本前后保留；**不产出空段**（标签在串首时没有空前缀）。
        let segs = caption_segments("#《异世界》 第2集 #更新");
        assert_eq!(segs.len(), 3);
        assert!(segs[0].is_tag && segs[0].text == "#《异世界》" && segs[0].tag == Some("《异世界》".into()));
        assert!(!segs[1].is_tag && segs[1].text == " 第2集 ");
        assert!(segs[2].is_tag && segs[2].tag == Some("更新".into()));
        assert!(
            segs.iter().all(|s| !s.text.is_empty()),
            "分段不得产出空文本段（前端按段渲染，空段会带出多余节点）"
        );
    }

    /// BUG-099 回归：`end` 必须含 `#` 的字节，否则多字节括号会在字符中间切断。
    ///
    /// 实测原缺陷：`caption_segments("#《剧名》 第一集")` panic
    /// `byte index 12 is not a char boundary; it is inside '》' (bytes 10..13)`。
    #[test]
    fn scan_tags_offsets_stay_on_char_boundaries_for_multibyte_brackets_bug099() {
        let c = "#《剧名》 第一集";
        let tags = scan_tags(c);
        assert_eq!(tags.len(), 1);
        let (s, e, name) = &tags[0];
        assert_eq!(*s, 0);
        assert_eq!(name, "《剧名》");
        assert_eq!(*e, "#《剧名》".len(), "end 必须含 `#` 与整个括号标签体");
        assert!(c.is_char_boundary(*e), "end={e} 不在字符边界上");

        let segs = caption_segments(c);
        assert!(segs[0].is_tag);
        assert_eq!(segs[0].text, "#《剧名》");
        assert_eq!(segs[0].tag.as_deref(), Some("《剧名》"));
        assert!(!segs[1].is_tag && segs[1].text == " 第一集");
    }

    /// BUG-861 契约牙：`CaptionSeg` 序列化必须是 camelCase 的 `isTag`。
    ///
    /// 这条断言存在的唯一理由：前端 `types.ts::CaptionSeg.isTag` 与
    /// `verify_bug099_tag_highlight_filter.cjs::tagNames` 都按 `isTag` 读；一旦
    /// 后端退化成 `is_tag`，高亮静默失效、脚本 `leaked` 恒空（恒绿），
    /// 而所有 UI 断言仍会「通过」。装回缺 `rename_all` 的旧实现必败。
    #[test]
    fn caption_seg_serializes_camel_case_is_tag_bug861() {
        let segs = caption_segments("#a 正文");
        assert!(segs[0].is_tag);
        let json = serde_json::to_string(&segs[0]).unwrap();
        assert!(
            json.contains("\"isTag\":true"),
            "契约破坏：应下发 isTag，实际 {json}"
        );
        assert!(
            !json.contains("is_tag"),
            "契约破坏：蛇形 is_tag 会让前端高亮与验收脚本同时失明，实际 {json}"
        );
        // 非标签段不得出现 `tag` 键（避免前端把它当成可点选标签）。
        let plain = serde_json::to_string(&segs[1]).unwrap();
        assert!(!plain.contains("\"tag\""), "非标签段不得下发 tag：{plain}");
    }

    /// ③b：`#标签` 归档到剧集必须是 **union 自动合并 + 去重**，
    /// 而非替换 —— 否则追加集数时会把用户手工设过的标签清掉。
    #[tokio::test]
    async fn series_tags_merge_union_without_duplicates() {
        let s = Store::open(tmp_db("unique_tags")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();

        // 第一集带来 a/b
        assert_eq!(
            s.add_series_tags_by_name(sid, &["a".into(), "b".into()])
                .await
                .unwrap(),
            2
        );
        // 第二集带来 b/c：b 已存在不重复计入，仅 c 是新增
        assert_eq!(
            s.add_series_tags_by_name(sid, &["b".into(), "c".into()])
                .await
                .unwrap(),
            1
        );
        // 再次重复：0 新增
        assert_eq!(
            s.add_series_tags_by_name(sid, &["a".into(), "c".into()])
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_series_tag").await,
            3,
            "a/b/c 三个标签，无重复关联"
        );
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_tag").await,
            3,
            "同名标签复用同一行，不生副本"
        );

        // 同一批次内部的重复也要折叠
        let sid2 = s.create_series("S2", None, "series", None, None).await.unwrap();
        assert_eq!(
            s.add_series_tags_by_name(sid2, &["d".into(), "d".into()])
                .await
                .unwrap(),
            1
        );
        // 空白标签被忽略（不建空标签行）
        assert_eq!(
            s.add_series_tags_by_name(sid2, &["  ".into()]).await.unwrap(),
            0
        );
    }

    /// ③b：`collect_hash_tags` 读的是**真实 caption**，跨消息去重且带上限。
    #[tokio::test]
    async fn collect_hash_tags_reads_captions_and_caps() {
        let s = Store::open(tmp_db("collect_tags")).await.unwrap();
        s.upsert_message(
            100, 1, Some("第1集 #短剧 #推荐"), None, None, None, None, None, None, None,
        )
        .await
        .unwrap();
        s.upsert_message(
            100, 2, Some("#推荐 #新剧"), None, None, None, None, None, None, None,
        )
        .await
        .unwrap();
        // 无 caption 的消息只是跳过，不报错
        s.upsert_message(100, 3, None, None, None, None, None, None, None, None)
            .await
            .unwrap();

        let got = s.collect_hash_tags(100, &[1, 2, 3], 20).await.unwrap();
        assert_eq!(
            got,
            vec!["短剧".to_string(), "推荐".to_string(), "新剧".to_string()],
            "跨消息去重，保留首次出现顺序"
        );

        // 上限生效
        assert_eq!(s.collect_hash_tags(100, &[1, 2, 3], 2).await.unwrap().len(), 2);
    }

    /// BUG-516 结构性修复：判据**不再使用 tracing 事件计数**。
    ///
    /// 旧实现用 `tracing::Subscriber` 数 `preparing`/`executing`，但 callsite
    /// interest 是全局缓存、dispatcher 是 thread-local：全量并行跑时别的测试
    /// 一重建缓存就把本测试的计数判成 0，`assert!(stmt >= 1)` 偶发假失败。
    /// `Interest::always()` + 全局锁只是防御，不是根治 —— 故整块删除，不再留
    /// 「同一份行为有两套判据」的隐患。
    ///
    /// 语句数由**源码结构**唯一决定：`list_tags` 函数体内 `.prepare(` 必须恰好
    /// 一次，单条 LEFT JOIN 聚合一次取全量，与标签数 N 无关；旧实现 1+2N 会在
    /// 循环里 prepare，下面断言立刻判红（反向证伪已具备，不依赖运行时状态）。
    fn list_tags_prepare_count_from_source() -> usize {
        let src = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/media.rs"
        ))
        .expect("当前 crate 源码必须可读");
        let begin = src
            .find("pub async fn list_tags(&self)")
            .expect("list_tags 实现必须存在");
        let tail = &src[begin..];
        let stop = tail
            .find("\n    async fn count_one(")
            .expect("list_tags 结束锚点必须存在");
        tail[..stop].matches(".prepare(").count()
    }

    fn block_on_list_tags(s: &Store) -> libsql::Result<Vec<TagView>> {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(s.list_tags())
    }

    /// 取一整列 i64（测试辅助，与 `scalar_i64` 同风格）。
    async fn i64_column(conn: &libsql::Connection, sql: &str) -> Vec<i64> {
        let stmt = conn.prepare(sql).await.unwrap();
        let mut rows = stmt.query(()).await.unwrap();
        let mut out = Vec::new();
        while let Some(r) = rows.next().await.unwrap() {
            let v: i64 = r.get(0).unwrap();
            out.push(v);
        }
        out
    }

    /// BUG-259 判据 4：`list_tags` 的 SQL 语句数与标签数 N 无关（常数条），
    /// 且 **0 计数标签必须出现在结果里**（BUG-068 的「0 计数不渲染」是展示层
    /// 行为，SQL 层不得丢行）。
    ///
    /// N=8 与 N=64 两个规模各数一次语句数并断言相等 —— 旧实现（1 + 2N）下
    /// 该断言必 FAIL（33 条 vs 129 条），新实现（单条 LEFT JOIN 聚合）恒等。
    ///
    /// `#[test]` + 自建 runtime；语句数判据见 `list_tags_prepare_count_from_source`，
    /// 不依赖任何全局 tracing 状态，故全量并行不会偶发假失败（BUG-516）。
    #[test]
    fn list_tags_statement_count_constant_and_zero_count_kept_bug259() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let (s, sid, iid, mut ids) = rt.block_on(async {
            let s = Store::open(tmp_db("bug259_list_tags")).await.unwrap();
            let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
            let iid = s
                .upsert_media_item("tg", "ref:bug259", "t", "video", None, None, None, None)
                .await
                .unwrap();

            // N1 = 8：前 3 个挂条目、第 4~5 个挂剧集、其余 3 个 0 计数
            let name = |i: usize| format!("标签{i:03}");
            let mut ids = Vec::new();
            for i in 0..8 {
                ids.push(s.create_tag(&name(i), None).await.unwrap());
            }
            s.set_item_tags(iid, &ids[0..3]).await.unwrap();
            s.set_series_tags(sid, &ids[3..5]).await.unwrap();
            (s, sid, iid, ids)
        });
        drop(rt);

        let res8 = block_on_list_tags(&s);
        let stmt8 = list_tags_prepare_count_from_source();
        let tags8 = res8.unwrap();
        assert_eq!(stmt8, 1, "list_tags 必须只有一条 SQL（旧实现 1+2N 必红）");
        assert_eq!(tags8.len(), 8, "0 计数标签必须出现在结果里（SQL 层不得丢行）");
        let by_id: std::collections::HashMap<i64, &TagView> =
            tags8.iter().map(|t| (t.id, t)).collect();
        assert_eq!(by_id[&ids[0]].item_count, 1);
        assert_eq!(by_id[&ids[0]].series_count, 0);
        assert_eq!(by_id[&ids[3]].item_count, 0);
        assert_eq!(by_id[&ids[3]].series_count, 1);
        assert_eq!(by_id[&ids[5]].item_count, 0);
        assert_eq!(by_id[&ids[5]].series_count, 0);
        drop(by_id);
        drop(tags8);

        // N2 = 64：再灌 56 个标签，部分挂载，其余 0 计数
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let name = |i: usize| format!("标签{i:03}");
            let mut item_attached = ids[0..3].to_vec();
            let mut series_attached = ids[3..5].to_vec();
            for i in 8..64 {
                let id = s.create_tag(&name(i), None).await.unwrap();
                ids.push(id);
                if i % 4 == 0 {
                    item_attached.push(id);
                }
                if i % 5 == 0 {
                    series_attached.push(id);
                }
            }
            s.set_item_tags(iid, &item_attached).await.unwrap();
            s.set_series_tags(sid, &series_attached).await.unwrap();
        });
        drop(rt);

        let res64 = block_on_list_tags(&s);
        let stmt64 = list_tags_prepare_count_from_source();
        let tags64 = res64.unwrap();
        assert_eq!(tags64.len(), 64, "0 计数标签仍然一个不丢");
        assert_eq!(
            stmt64, stmt8,
            "单条 SQL 契约必须与 N 无关（旧实现在循环里 prepare）"
        );
        let by_id: std::collections::HashMap<i64, &TagView> =
            tags64.iter().map(|t| (t.id, t)).collect();
        // 计数正确性随规模复核：条目侧 / 剧集侧 / 0 计数各抽一个
        assert_eq!(by_id[&ids[2]].item_count, 1);
        assert_eq!(by_id[&ids[4]].series_count, 1);
        assert_eq!(by_id[&ids[9]].item_count, 0, "9 % 4 != 0 未挂条目");
        assert_eq!(by_id[&ids[9]].series_count, 0, "9 % 5 != 0 未挂剧集");
        assert_eq!(by_id[&ids[8]].item_count, 1, "8 % 4 == 0 已挂条目");
        assert_eq!(by_id[&ids[8]].series_count, 0, "8 % 5 != 0 未挂剧集");
        assert_eq!(by_id[&ids[10]].series_count, 1, "10 % 5 == 0 已挂剧集");
        assert_eq!(by_id[&ids[10]].item_count, 0, "10 % 4 != 0 未挂条目");
    }

    /// BUG-259 判据 5：写入原子性 —— `set_item_tags` / `set_series_tags` 中途
    /// 注入失败（触发器 `RAISE(ABORT)` 只拦「写到 C」那一条 INSERT，精确制造
    /// 「先清后写、写一半就断」），标签集合必须保持**全旧** {X, Y}。
    ///
    /// 反向证伪已实跑：去掉 `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` 后本测试
    /// FAIL（DELETE 与前半 INSERT 以自动提交各自落盘，剩半套 {A, B}）。
    /// 证据登记见 BUG-259.md「验收证据」。

    #[tokio::test]
    async fn set_tags_atomic_on_midway_failure_bug259() {
        let s = Store::open(tmp_db("bug259_atomic")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let iid = s
            .upsert_media_item("tg", "ref:bug259a", "t", "video", None, None, None, None)
            .await
            .unwrap();
        let a = s.create_tag("A", None).await.unwrap();
        let b = s.create_tag("B", None).await.unwrap();
        let c = s.create_tag("C", None).await.unwrap();
        let d = s.create_tag("D", None).await.unwrap();
        let x = s.create_tag("X", None).await.unwrap();
        let y = s.create_tag("Y", None).await.unwrap();

        // 注入点：只拦「tag_id = C」的 INSERT —— 之前的 DELETE（清旧）与前两条
        // INSERT（写 A/B）都会成功，失败恰好发生在中途。
        // （触发器体内不绑参：SQLite 不保证 CREATE TRIGGER 语句里保留参数值，故内联。）
        let trg_item = format!(
            "CREATE TRIGGER trg_bug259_boom_item BEFORE INSERT ON media_item_tag
             WHEN NEW.tag_id = {c} BEGIN SELECT RAISE(ABORT, 'bug259 boom'); END",
            c = c
        );
        s.conn.execute(&trg_item, ()).await.unwrap();
        let trg_series = format!(
            "CREATE TRIGGER trg_bug259_boom_series BEFORE INSERT ON media_series_tag
             WHEN NEW.tag_id = {c} BEGIN SELECT RAISE(ABORT, 'bug259 boom'); END",
            c = c
        );
        s.conn.execute(&trg_series, ()).await.unwrap();

        // 全旧基线：{X, Y}（X/Y 建在后，id 必大于 A~D）
        s.set_item_tags(iid, &[x, y]).await.unwrap();
        s.set_series_tags(sid, &[x, y]).await.unwrap();

        // 中途失败：目标集合含 C，写到 C 必炸
        assert!(
            s.set_item_tags(iid, &[a, b, c, d]).await.is_err(),
            "C 的拦截触发器应使中途 INSERT 失败"
        );
        assert!(
            s.set_series_tags(sid, &[a, b, c, d]).await.is_err(),
            "剧集侧同判据"
        );

        // 判据：要么全旧要么全新 —— 失败前是 {X, Y}，必须仍是 {X, Y}（全旧），
        // 不得出现 {A, B} / {A, B, X, Y} 等半套。
        let item_set = i64_column(
            &s.conn,
            &format!("SELECT tag_id FROM media_item_tag WHERE item_id = {iid} ORDER BY tag_id"),
        )
        .await;
        assert_eq!(item_set, vec![x, y], "set_item_tags 中途失败必须整体回滚（全旧）");
        let series_set = i64_column(
            &s.conn,
            &format!("SELECT tag_id FROM media_series_tag WHERE series_id = {sid} ORDER BY tag_id"),
        )
        .await;
        assert_eq!(series_set, vec![x, y], "set_series_tags 中途失败必须整体回滚（全旧）");

        // 回滚后连接照常可用：正常写入不受影响
        s.set_item_tags(iid, &[a, b]).await.unwrap();
        let after = i64_column(
            &s.conn,
            &format!("SELECT tag_id FROM media_item_tag WHERE item_id = {iid} ORDER BY tag_id"),
        )
        .await;
        assert_eq!(after, vec![a, b], "失败回滚后下一次正常写入照常生效");
    }

    /// BUG-039 冲突2：caption 集号区间解析——合集 / 单集 / 歧义拒绝。
    #[test]
    fn parse_episode_range_covers_real_captions() {
        // 合集：中英、全半角、连接符变体
        assert_eq!(parse_episode_range("EP01-02 集合集"), Some((1, Some(2))));
        assert_eq!(parse_episode_range("ep1-2"), Some((1, Some(2))));
        assert_eq!(parse_episode_range("第01-02集 高清"), Some((1, Some(2))));
        assert_eq!(parse_episode_range("第3~4集"), Some((3, Some(4))));
        assert_eq!(parse_episode_range("10-20集合集"), Some((10, Some(20))));
        // 单集
        assert_eq!(parse_episode_range("EP07 正片"), Some((7, None)));
        assert_eq!(parse_episode_range("第5集"), Some((5, None)));
        assert_eq!(parse_episode_range("#12 抢先"), Some((12, None)));
        // 歧义 / 无信号：年份区间、纯文本、空
        assert_eq!(parse_episode_range("1990-2020 经典回顾"), None, "年份区间宽度超限拒绝");
        assert_eq!(parse_episode_range("免费 AI 在线制作"), None);
        assert_eq!(parse_episode_range(""), None);
    }

    /// BUG-205 回归：自动入库（caption 集号解析）**绝不**生成合集（多集区间）。
    /// 单集优先：caption 解析出的范围终点必须被丢弃，只保留起点作为单集集号；
    /// 合集（多集）只能由用户在编辑面板里手动设置 `episode_no_end`。
    /// 与 routes.rs 中两处 `parse_episode_range(...).map(|(s, _e)| (s, s))` 保持同一映射。
    #[tokio::test]
    async fn auto_import_never_creates_combined_episode_bug205() {
        let s = Store::open(tmp_db("bug205_auto_single")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let v = s
            .upsert_media_item("tg", "ref:bug205", "t", "video", None, None, None, None)
            .await
            .unwrap();

        // caption 解析出合集范围（根因：此前这条被直接喂给 append_episodes_ranged → 落 episode_no_end）
        let parsed = parse_episode_range("EP01-02 集合集");
        assert_eq!(parsed, Some((1, Some(2))), "caption 范围解析仍生效（根因存在）");

        // BUG-205 修复：自动路径丢弃终点，只留起点 → 单集（与 routes.rs 同一映射）
        let auto_input = parsed.map(|(st, _e)| (st, st));

        let n = s.append_episodes_ranged(sid, 1, &[(v, auto_input)]).await.unwrap();
        assert_eq!(n, 1, "应成功挂一集");

        let detail = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(detail.episodes.len(), 1);
        let ep = &detail.episodes[0];
        assert_eq!(ep.episode_no, 1, "集号取 caption 起点");
        assert_eq!(
            ep.episode_no_end, None,
            "自动入库不得生成合集（多集仅手动编辑）：episode_no_end 必须为 NULL"
        );
    }

    /// BUG-039 冲突2：带范围追加——合集落位 + 下一可用位从终点之后起算。
    #[tokio::test]
    async fn append_ranged_places_collections_and_skips_conflicts() {
        let s = Store::open(tmp_db("append_ranged")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        // 分集条目必须是真实存在的视频条目（BUG-044 不变量要求 kind='video'）。
        let mut vids = Vec::new();
        for id in [101, 102, 103] {
            vids.push(
                s.upsert_media_item("tg", &format!("ref:{id}"), &format!("t{id}"), "video", None, None, None, None)
                    .await
                    .unwrap(),
            );
        }
        let [v1, v2, v3] = [vids[0], vids[1], vids[2]];

        // ① E1：声明 1-2 → 落 1..2
        let n = s
            .append_episodes_ranged(sid, 1, &[(v1, Some((1, 2)))])
            .await
            .unwrap();
        assert_eq!(n, 1);
        // ② E2（声明位被 ① 占用）→ 回退到终点之后：落 3..4
        let n = s
            .append_episodes_ranged(sid, 1, &[(v2, Some((1, 2)))])
            .await
            .unwrap();
        assert_eq!(n, 1);
        // ③ 单集 → 排到最大终点之后：落 5
        let n = s
            .append_episodes_ranged(sid, 1, &[(v3, None)])
            .await
            .unwrap();
        assert_eq!(n, 1);

        let detail = s.get_series(sid).await.unwrap().unwrap();
        let got: Vec<(i64, Option<i64>)> = detail
            .episodes
            .iter()
            .map(|e| (e.episode_no, e.episode_no_end))
            .collect();
        assert_eq!(
            got,
            vec![(1, Some(2)), (3, Some(4)), (5, None)],
            "合集保留宽度，后续编号从终点之后起算"
        );
        // 幂等：同条目重复追加不产生第二集
        let n = s
            .append_episodes_ranged(sid, 1, &[(v1, Some((1, 2)))])
            .await
            .unwrap();
        assert_eq!(n, 0, "已收录条目跳过");
    }

    /// BUG-044 规则级不变量：**剧集分集与备用源只能是视频**。
    /// 由数据库触发器表达 —— 任何写路径（自动成剧/手动/合并/未来新路径）
    /// 都无法把图片（或不存在的条目）挂成分集/备用源。
    #[tokio::test]
    async fn episode_slots_reject_non_media_items() {
        let s = Store::open(tmp_db("video_only")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let vid = s
            .upsert_media_item("tg", "ref:v", "video", "video", None, None, None, None)
            .await
            .unwrap();
        let pic = s
            .upsert_media_item("tg", "ref:p", "picture", "photo", None, None, None, None)
            .await
            .unwrap();
        let audio = s
            .upsert_media_item("tg", "ref:a", "sound", "audio", None, None, None, None)
            .await
            .unwrap();

        // BUG-044 回归修复（2026-10-15）：图片**不得**成为分集 —— 第 4 轮曾以
        // 「剧集是通用归档容器」放行 photo 分集，用户裁定那是基础逻辑错误
        // （下载的图片与视频混用「集」）。音频/未知条目同样拒绝。
        assert!(
            s.add_episode(sid, pic, 1, 1).await.is_err(),
            "图片不得成为分集"
        );
        assert!(
            s.add_episode(sid, audio, 1, 2).await.is_err(),
            "音频不得成为分集"
        );
        // 不存在的条目同样拒绝（kind 查不到 = NULL）
        assert!(
            s.add_episode(sid, 999_999, 1, 3).await.is_err(),
            "未知条目不得成为分集"
        );
        // 正常视频可以
        let ep = s.add_episode(sid, vid, 1, 1).await.unwrap();
        let det = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(det.episodes.len(), 1, "只有视频那一个分集");
        // 备用源只收 video：图片与未知条目都不得成为备用（播放源不可表达图片）
        assert!(s.attach_episode_source(ep, pic).await.is_err(), "图片不得成为备用源");
        assert!(s.attach_episode_source(ep, 999_999).await.is_err());
    }

    /// **旧库→新代码**迁移：升级库上`migrate()` 必须退役第 4 轮放的
    /// `trg_media_episode_media_only_*`（放行 photo 的那套），换成 video-only。
    ///
    /// BUG-044 回归修复（2026-10-15）：现在新旧两套触发器的**名字可能同时在库里**
    /// （`media_only` 放行 photo、`video_only` 只放 video），若只 `CREATE IF NOT EXISTS`
    /// 而不 DROP，`media_only` 会继续放行照片分集 —— 修复被旧触发器旁路。
    /// 本测试复刻升级库状态，断言迁移后 photo 被拒、video 照常。
    #[tokio::test]
    async fn upgrade_drops_superseded_media_only_episode_trigger() {
        let path = tmp_db("legacy_trigger");
        // ① 全新库：只有 migrate() 建的 video_only 触发器
        drop(Store::open(&path).await.unwrap());
        // ② 复刻升级库：把第 4 轮放行 photo 的 media_only 触发器装回去
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute_batch(
                r#"
                CREATE TRIGGER trg_media_episode_media_only_ins
                     BEFORE INSERT ON media_episode
                     FOR EACH ROW
                     WHEN (SELECT kind FROM media_item WHERE id = NEW.item_id) IS NULL
                          OR (SELECT kind FROM media_item WHERE id = NEW.item_id) NOT IN ('video','photo')
                     BEGIN
                         SELECT RAISE(ABORT, 'episode item must be an existing video or photo item');
                     END;
                "#,
            )
            .await
            .unwrap();
        }
        // ③ 迁移（Store::open 每次都会跑）必须把旧触发器退役掉
        let s = Store::open(&path).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let pic = s
            .upsert_media_item("tg", "ref:up", "picture", "photo", None, None, None, None)
            .await
            .unwrap();
        assert!(
            s.add_episode(sid, pic, 1, 1).await.is_err(),
            "回归修复后升级库上图片也不得成为分集（media_only 触发器没退役 → 这里会放行）"
        );
        let v = s
            .upsert_media_item("tg", "ref:up2", "clip", "video", None, None, None, None)
            .await
            .unwrap();
        assert!(s.add_episode(sid, v, 1, 1).await.is_ok(), "视频照常可成为分集");
    }

    /// 启动修复：**只有视频**分集是合法内容；照片/音频等分集被摘除，
    /// 失去全部分集的剧集随之删除。
    ///
    /// BUG-044 回归修复（2026-10-15）：第 4 轮曾把图片分集当合法内容（浏览位），
    /// 用户裁定「下载的图片与视频混用『集』是基础逻辑错误」后回归 video-only。
    /// 于是「纯图剧」重新变成必须清除的对象 —— 照片回到库内内容位（`media_item`
    /// 行不动），只是不再占用集号。
    ///
    /// BUG-258：本用例**不再**断言「每次启动都把 kind 重算为 series」—— 那条断言
    /// 编码的正是缺陷本身（用户选的类型被静默撤销）。归一化现在是一次性的，
    /// 由 [`series_kind_choice_survives_repeated_migrations`] 单独证明。
    /// 这里的「残留相集」是**存量脏徽标**（BUG-044 之前的自动成剧留下的），
    /// 首次启动仍应被纠正一次 —— 故仍断言 `series`，但注释写明这是「一次性」。
    #[tokio::test]
    async fn startup_repair_strips_non_video_episodes() {
        let path = tmp_db("repair");
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER, added_at INTEGER NOT NULL
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
                    description TEXT, kind TEXT NOT NULL, poster TEXT, year INTEGER,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL, episode_no INTEGER NOT NULL,
                    title TEXT, description TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                INSERT INTO media_item (source, ref, title, kind, added_at) VALUES
                    ('tg','r:1','v1','video',1), ('tg','r:2','p1','photo',2), ('tg','r:3','v2','video',3),
                    ('tg','r:4','a1','audio',4);
                INSERT INTO media_series (title, kind, created_at, updated_at) VALUES
                    ('混编剧','series',1,1), ('纯图剧','album',1,1), ('残留相集','collection',1,1),
                    ('音频剧','series',1,1);
                INSERT INTO media_episode (series_id, item_id, season, episode_no) VALUES
                    (1, 1, 1, 1), (1, 2, 1, 2),  -- 混编剧：视频 + 图片（图片必须被摘）
                    (2, 2, 1, 1),                -- 纯图剧：只有图片 ⇒ 整剧删除
                    (3, 3, 1, 1),                -- 残留相集：只剩视频
                    (4, 4, 1, 1);                -- 音频剧：audio 分集非法
                "#,
            )
            .await
            .unwrap();
        }
        let s = Store::open(&path).await.unwrap();

        let series = s.list_series().await.unwrap();
        assert_eq!(series.len(), 2, "纯图剧与音频剧失去全部分集而删除；混编与残留相集幸存");
        let det = s
            .get_series(
                series
                    .iter()
                    .find(|x| x.title == "混编剧")
                    .expect("混编剧应幸存")
                    .id,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(det.episodes.len(), 1, "混编剧只留视频集（图片集被摘除）");
        assert_eq!(det.episodes[0].item_id, 1);
        assert_eq!(det.episodes[0].kind.as_deref(), Some("video"));
        // 残留相集：存量脏徽标（BUG-044 之前的自动成剧留下的），**首次**启动仍纠正为 series。
        // 第二次及以后不再纠正 —— 见 series_kind_choice_survives_repeated_migrations。
        let repaired = series
            .iter()
            .find(|x| x.title == "残留相集")
            .expect("残留相集应幸存");
        assert_eq!(
            repaired.kind, "series",
            "存量脏徽标应在首次启动时被一次性归一为 series"
        );
        // 用户**此刻**把类型选成别的，第二次启动不得再动它（BUG-258 核心判据）。
        drop(s);
        let s2 = Store::open(&path).await.unwrap();
        s2.conn
            .execute(
                "UPDATE media_series SET kind = 'album' WHERE title = '残留相集'",
                (),
            )
            .await
            .unwrap();
        drop(s2);
        let s3 = Store::open(&path).await.unwrap();
        let after = s3
            .list_series()
            .await
            .unwrap()
            .into_iter()
            .find(|x| x.title == "残留相集")
            .expect("残留相集仍应存在");
        assert_eq!(
            after.kind, "album",
            "BUG-258：用户选的类型在第二次启动后必须被尊重（一次性归一不得变成每次都跑）"
        );
    }

    /// BUG-258 判据 1 + 判据 2：**剧集类型一经选定，重启多少次都不变**。
    ///
    /// 缺陷原形：`migrate()` 每次启动都跑
    /// `UPDATE media_series SET kind='series' WHERE kind IS NOT 'series' AND 有分集 AND 分集全 video/photo`，
    /// 而最后一个子句被触发器保证恒真 ⇒ 任何有分集的剧集每次启动都被打回 `series`。
    ///
    /// 本用例把「重启两次」写成可证伪的步骤：设 `album` → 重开 → 仍 `album`；
    /// 再重开 → 仍 `album`。同时用 `collection` 走一遍，并用**零分集**剧集作负控
    /// （判据 2：负控本来就通过，这里防止有人把整条迁移删掉后反而「看起来没问题」）。
    #[tokio::test]
    async fn series_kind_choice_survives_repeated_migrations() {
        /// 走真实写路径把类型改成 `kind`（模拟用户在编辑面板上下拉里选了一项）。
        async fn set_kind(path: &Path, ids: &[i64], kind: &str) {
            let s = Store::open(path).await.unwrap();
            for id in ids {
                s.update_series(*id, &SeriesPatch {
                    kind: Some(kind.to_string()),
                    ..Default::default()
                })
                .await
                .unwrap();
            }
        }
        /// 开一次库（即一次「重启」）后读回类型。
        async fn read_kind_after_restart(path: &Path, id: i64) -> String {
            let s = Store::open(path).await.unwrap();
            s.get_series(id).await.unwrap().unwrap().series.kind
        }

        let path = tmp_db("kind_once");
        let (with_ep, without_ep) = {
            let s = Store::open(&path).await.unwrap();
            let item = s
                .upsert_media_item("tg", "ref:k", "v", "video", None, None, None, None)
                .await
                .unwrap();
            let with = s.create_series("有分集", None, "series", None, None).await.unwrap();
            s.add_episode(with, item, 1, 1).await.unwrap();
            let without = s.create_series("零分集", None, "series", None, None).await.unwrap();
            (with, without)
        };

        for kind in ["album", "collection"] {
            set_kind(&path, &[with_ep, without_ep], kind).await;
            // 重启 #1
            assert_eq!(
                read_kind_after_restart(&path, with_ep).await,
                kind,
                "BUG-258：重启一次后类型必须仍是 {kind}（有分集剧集）"
            );
            assert_eq!(
                read_kind_after_restart(&path, without_ep).await,
                kind,
                "BUG-258 判据 2：零分集剧集重启后类型必须不变（负控）"
            );
            // 重启 #2 —— 缺陷原形下第二次启动同样会打回，这里证明标记键真的生效。
            assert_eq!(
                read_kind_after_restart(&path, with_ep).await,
                kind,
                "BUG-258：重启两次后类型必须仍是 {kind}（一次性标记键未生效？）"
            );
        }
    }

    /// BUG-258 反向对照：一次性归一**只**在首次启动发生。
    ///
    /// 若有人把 `normalize_series_kind_once` 改回「每次启动都跑」，本用例 FAIL；
    /// 若有人把整条迁移连同标记键一起删掉，`series_kind_choice_survives_repeated_migrations`
    /// 仍会 PASS —— 所以必须**两处都有**才算守住：这里证明存量脏徽标仍被纠正一次。
    ///
    /// 夹具必须**先于**第一次 `Store::open` 造好（裸 SQL 建表 + 塞入脏徽标），
    /// 否则那次 open 就已经把一次性机会用掉了，后面再造的脏数据谁也不会去纠正。
    #[tokio::test]
    async fn series_kind_normalize_runs_exactly_once() {
        let path = tmp_db("kind_once_flag");
        // 「上一版」的库形态：collection 徽标 + 一个视频分集（BUG-044 之前的自动成剧留下的）。
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
                    kind TEXT NOT NULL DEFAULT 'series', poster TEXT, year INTEGER,
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL, episode_no INTEGER NOT NULL,
                    title TEXT, description TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','ref:d','v','video',1);
                INSERT INTO media_series (title, kind, created_at, updated_at)
                    VALUES ('脏徽标','collection',1,1);
                INSERT INTO media_episode (series_id, item_id, season, episode_no)
                    VALUES (1, 1, 1, 1);
                "#,
            )
            .await
            .unwrap();
        }
        const ID: i64 = 1;

        // 首启：标记键刚被写入，归一已执行 → 纠正成 series。
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!("SELECT COUNT(*) FROM app_setting WHERE key = '{SERIES_KIND_NORMALIZE_MIG}'")
                )
                .await,
                1,
                "首次启动必须写入一次性标记键"
            );
            let got = s.get_series(ID).await.unwrap().unwrap().series.kind;
            assert_eq!(got, "series", "存量脏徽标必须在首次启动被纠正一次");
        }
        // 二启：用户改回 album → 必须被尊重（标记键已存在，归一不再执行）。
        {
            let s = Store::open(&path).await.unwrap();
            s.update_series(ID, &SeriesPatch {
                kind: Some("album".to_string()),
                ..Default::default()
            })
            .await
            .unwrap();
        }
        {
            let s = Store::open(&path).await.unwrap();
            let got = s.get_series(ID).await.unwrap().unwrap().series.kind;
            assert_eq!(
                got, "album",
                "标记键存在后归一不得再跑（否则用户选择仍被撤销 = 缺陷仍在）"
            );
        }
    }

    /// BUG-256：存量「title = 落盘原始文件名」的 TG 行，一次性回填成 caption 首行。
    ///
    /// 覆盖：
    /// ① 命中形态且有 caption → 回填为 caption **首行**（不是整段）；
    /// ② 命中形态但 caption 缺失 / 纯空白 → 原样保留（不可恢复，绝不编造、绝不写空）；
    /// ③ 非命中形态（真标题带内部号后缀、`Big_Buck_Bunny_*` 测试语料）→ 不动；
    /// ④ 一次性：标记键落库，二次启动不再改写（新增的脏行也不会被洗 ——
    ///    写入路径已由 BUG-154 修正，迁移只负责存量）。
    ///
    /// 夹具用临时库（与真库无关），形态判定走与前端同规则的 [`is_raw_file_title`]。
    #[tokio::test]
    async fn raw_title_backfill_runs_once_from_caption() {
        async fn title_of(s: &Store, id: i64) -> String {
            let stmt = s
                .conn
                .prepare("SELECT title FROM media_item WHERE id = ?1")
                .await
                .unwrap();
            let mut rows = stmt.query(params![id]).await.unwrap();
            rows.next()
                .await
                .unwrap()
                .expect("fixture row must exist")
                .get::<String>(0)
                .unwrap()
        }

        let path = tmp_db("raw_title_backfill");
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_message (
                    channel_id INTEGER NOT NULL, message_id INTEGER NOT NULL, caption TEXT,
                    downloaded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
                    PRIMARY KEY (channel_id, message_id)
                );
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                INSERT INTO media_message VALUES (-1001, 11, '《遥控器》 第1集
第二行介绍', 0, 1);
                INSERT INTO media_message VALUES (-1001, 12, NULL, 0, 1);
                INSERT INTO media_message VALUES (-1001, 13, '   ', 0, 1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1001:11','doc--1001_11','file',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1001:12','doc--1001_12','file',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1001:13','photo--1001_13','photo',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1001:14','《真标题》--1001-14','video',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1001:15','Big_Buck_Bunny_1','video',1);
                "#,
            )
            .await
            .unwrap();
        }

        // 首启：①回填、②③④如实不动。
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                title_of(&s, 1).await,
                "《遥控器》 第1集",
                "① 命中形态 + caption 非空 → 回填为 caption 首行（不含后续行）"
            );
            assert_eq!(
                title_of(&s, 2).await,
                "doc--1001_12",
                "② caption 缺失 → 不可恢复，原样保留（绝不写空）"
            );
            assert_eq!(
                title_of(&s, 3).await,
                "photo--1001_13",
                "② caption 纯空白 → 不可恢复，原样保留"
            );
            assert_eq!(
                title_of(&s, 4).await,
                "《真标题》--1001-14",
                "③ 真标题带内部号后缀不命中 ^[a-z]+-- 形态 → 不动"
            );
            assert_eq!(
                title_of(&s, 5).await,
                "Big_Buck_Bunny_1",
                "③ 测试语料形态不命中 → 不动"
            );
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!("SELECT COUNT(*) FROM app_setting WHERE key = '{RAW_TITLE_BACKFILL_MIG}'")
                )
                .await,
                1,
                "④ 首次启动必须写入一次性标记键"
            );
        }

        // 二次启动：标记键已存在，迁移不再执行 —— 之后新写入的原始文件名行也不被洗。
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute(
                "INSERT INTO media_item (source, ref, title, kind, added_at)
                     VALUES ('tg','-1001:16','doc--1001_16','file',2)",
                (),
            )
            .await
            .unwrap();
        }
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                title_of(&s, 6).await,
                "doc--1001_16",
                "④ 标记键存在后迁移不得再跑（一次性语义）"
            );
        }
    }

    /// BUG-571：组内 caption 首行回填 —— N-1 条被压成「筛选词/剧名额」的标题必须追回，
    /// 用户自写的标题不得被改写，且一次性标记保证它**只跑一次**。
    ///
    /// 反向证伪：把 `restore_group_titles` 的 `weaker` 判据改成 `true`（无差别覆盖）⇒
    /// 「用户自写」那条断言 FAIL；改成 `false`（从不覆盖）⇒ 被崩解的两条 FAIL。
    #[tokio::test]
    async fn group_title_restore_recovers_collapsed_titles_bug571() {
        async fn title_of(s: &Store, id: i64) -> String {
            let stmt = s
                .conn
                .prepare("SELECT title FROM media_item WHERE id = ?1")
                .await
                .unwrap();
            let mut rows = stmt.query(params![id]).await.unwrap();
            rows.next()
                .await
                .unwrap()
                .expect("fixture row must exist")
                .get::<String>(0)
                .unwrap()
        }

        let path = tmp_db("group_title_restore");
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_message (
                    channel_id INTEGER NOT NULL, message_id INTEGER NOT NULL, caption TEXT,
                    mime_type TEXT, size INTEGER, downloaded INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL, media_type TEXT, msg_date INTEGER,
                    duration INTEGER, file_path TEXT, group_id INTEGER, file_name TEXT,
                    width INTEGER, height INTEGER,
                    PRIMARY KEY (channel_id, message_id)
                );
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                -- 组 900：只有 501 带 caption（相册组的常态）
                INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1002, 501, '妈妈我爱你  EP1-10
和少妇妈妈的不论之情', 0, 1, 'video', 900, 175);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1002, 502, 0, 1, 'video', 900, 187);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1002, 503, 0, 1, 'video', 900, 189);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1002, 504, 0, 1, 'video', 900, 190);
                -- ① 已是组数据 ② 被压成筛选词（真前缀） ③ 用户自写 ④ 空标题
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1002:501','妈妈我爱你  EP1-10','video',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1002:502','妈妈我爱你','video',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1002:503','我喜欢的名字','video',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1002:504','','video',1);
                "#,
            )
            .await
            .unwrap();
        }

        {
            let s = Store::open(&path).await.unwrap();
            let want = crate::routes::clean_title("妈妈我爱你  EP1-10");
            // ② N-1 条必须与第 1 条同源同形（用户：虽然数据一样，绝对禁止丢失）
            assert_eq!(
                title_of(&s, 2).await,
                want,
                "被压成筛选词的标题必须回到组内 caption 首行"
            );
            // ④ 空标题同样是「还没有更强事实」的一格
            assert_eq!(
                title_of(&s, 4).await,
                want,
                "空标题必须补上组内 caption 首行"
            );
            // ① v3 收敛精确形态（用户拍板统一净化样式）：装饰原貌（双空格等）
            // 在宽松比较下与目标「信息相同」而存活于 v2，v3 把它洗成 clean_title 形态。
            assert_eq!(
                title_of(&s, 1).await,
                want,
                "v3 精确收敛：已是组数据但带装饰原貌的标题统一净化"
            );
            // ③ v2 重放 ingest 优先级（BUG-571 活体对拍 3/7 后补）：组数据覆盖一切
            // 派生/兜底标题——「用户自写」与「旧派生值」在存量库不可区分，只能靠
            // 一次性语义收口（跑完这轮，此后的改名永久存活，见下方第二段）。
            assert_eq!(
                title_of(&s, 3).await,
                want,
                "v2 重放：非组数据来源的标题一律回到组 caption 首行"
            );
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!(
                        "SELECT COUNT(*) FROM app_setting WHERE key = '{GROUP_TITLE_RESTORE_MIG}'"
                    )
                )
                .await,
                1,
                "一次性标记必须落库"
            );
        }

        // 二次启动：**用户此刻改的名字**不得被再追回（标记键收口的全部意义）。
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute("UPDATE media_item SET title = '用户改名' WHERE id = 2", ())
                .await
                .unwrap();
        }
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                title_of(&s, 2).await,
                "用户改名",
                "修复跑过一次之后，用户改名不再被覆盖"
            );
        }
    }

    /// BUG-571 v2：重放 ingest 优先级，追回 v1 启发式的三类漏网。
    ///
    /// 活体对拍实证（`verify_bug571_group_titles.py` 3/7）：
    ///   ① `TG 图片 #N` 兜底 / 文件名残留（`9月16日(9)`）在组有 caption 时存活；
    ///   ② 空标题在组首行可清洗时未被填；
    ///   ③ own caption 与组 caption 的优先级未分开。
    ///
    /// 反向证伪：把 v2 的「宽松同形跳过」去掉 ⇒ 用例 ④（已是组数据）断言 FAIL；
    /// 把 own/group 优先级对调 ⇒ 用例 ⑤ 断言 FAIL。
    #[tokio::test]
    async fn group_title_restore_v2_replays_ingest_precedence_bug571() {
        async fn title_of(s: &Store, id: i64) -> String {
            let stmt = s
                .conn
                .prepare("SELECT title FROM media_item WHERE id = ?1")
                .await
                .unwrap();
            let mut rows = stmt.query(params![id]).await.unwrap();
            rows.next()
                .await
                .unwrap()
                .expect("fixture row must exist")
                .get::<String>(0)
                .unwrap()
        }

        let path = tmp_db("group_title_restore_v2");
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_message (
                    channel_id INTEGER NOT NULL, message_id INTEGER NOT NULL, caption TEXT,
                    mime_type TEXT, size INTEGER, downloaded INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL, media_type TEXT, msg_date INTEGER,
                    duration INTEGER, file_path TEXT, group_id INTEGER, file_name TEXT,
                    width INTEGER, height INTEGER,
                    PRIMARY KEY (channel_id, message_id)
                );
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                -- 组 950：只有 701 带 caption（相册常态）——覆盖漏网 ①②
                INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1005, 701, '#ai短剧 #Ai成人短剧 《谎言 》 第2集原档

她经常背着男朋友找上司偷情', 0, 1, 'video', 950, 300);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1005, 702, 0, 1, 'video', 950, 301);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1005, 703, 0, 1, 'video', 950, 302);
                -- ① photo 兜底 ② 文件名残留 ③ 空标题
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1005:701','TG 图片 #701','photo',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1005:702','9月16日(9)','video',1);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1005:703','','video',1);
                -- 组 951：own caption 与组首行**不同**——覆盖漏网 ③（own > group）
                INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1006, 711, '甲标题 EP1', 0, 1, 'video', 951, 310);
                INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1006, 712, '乙标题 特典', 0, 1, 'video', 951, 311);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1006:712','旧兜底值','video',1);
                -- 组 952：全组无 caption——无源可恢复，现值必须原样保留
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1007, 721, 0, 1, 'video', 952, 320);
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1007:721','','video',1);
                "#,
            )
            .await
            .unwrap();
        }

        {
            let s = Store::open(&path).await.unwrap();
            let want = crate::routes::clean_title("#ai短剧 #Ai成人短剧 《谎言 》 第2集原档");
            assert!(!want.trim().is_empty());
            // ① photo 兜底必须让位组 caption（ingest 里组 caption 排在 fallback 前）
            assert_eq!(
                title_of(&s, 1).await,
                want,
                "photo 兜底标题在组有 caption 时必须被重写"
            );
            // ② 文件名残留同样让位
            assert_eq!(title_of(&s, 2).await, want, "文件名残留必须被重写");
            // ③ 空标题必须补上
            assert_eq!(title_of(&s, 3).await, want, "空标题必须补上组数据");
            // ⑤ own caption 优先于组 caption（组首行是 711 的「甲标题 EP1」，
            //    但 712 自己带 caption ⇒ 用自己的）
            assert_eq!(
                title_of(&s, 4).await,
                crate::routes::clean_title("乙标题 特典"),
                "own caption 优先于组 caption"
            );
            // ⑥ 无源组：现值原样保留（没有可恢复的数据，不可凭空造名）
            assert_eq!(
                title_of(&s, 5).await,
                "",
                "无 caption 的组不得凭空造名"
            );
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!(
                        "SELECT COUNT(*) FROM app_setting WHERE key = '{GROUP_TITLE_RESTORE_MIG_V2}'"
                    )
                )
                .await,
                1,
                "v2 一次性标记必须落库"
            );
        }

        // 二次启动：v2 跑过之后用户改名永久存活（与 v1 同一收口契约）。
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute("UPDATE media_item SET title = '用户改名' WHERE id = 1", ())
                .await
                .unwrap();
        }
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                title_of(&s, 1).await,
                "用户改名",
                "v2 跑过一次后，用户改名不再被覆盖"
            );
        }
    }

    /// BUG-571 v3：标题样式统一净化（用户 2026-10-30 拍板）。
    ///
    /// v2 的宽松同形跳过让 `《…》`/`⭐` 装饰原貌与新入库条目的 `clean_title`
    /// 形态并存；v3 把有来源成员一律收敛到精确清洗形态，此后改名不再被追回。
    ///
    /// 反向证伪：把 v3 的 `enforce_exact` 改回 `false` ⇒ 用例 ①（装饰原貌被洗）
    /// 断言 FAIL。
    #[tokio::test]
    async fn group_title_restore_v3_normalizes_decorated_titles_bug571() {
        async fn title_of(s: &Store, id: i64) -> String {
            let stmt = s
                .conn
                .prepare("SELECT title FROM media_item WHERE id = ?1")
                .await
                .unwrap();
            let mut rows = stmt.query(params![id]).await.unwrap();
            rows.next()
                .await
                .unwrap()
                .expect("fixture row must exist")
                .get::<String>(0)
                .unwrap()
        }

        let path = tmp_db("group_title_restore_v3");
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_message (
                    channel_id INTEGER NOT NULL, message_id INTEGER NOT NULL, caption TEXT,
                    mime_type TEXT, size INTEGER, downloaded INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL, media_type TEXT, msg_date INTEGER,
                    duration INTEGER, file_path TEXT, group_id INTEGER, file_name TEXT,
                    width INTEGER, height INTEGER,
                    PRIMARY KEY (channel_id, message_id)
                );
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, UNIQUE(source, ref)
                );
                INSERT INTO media_message (channel_id, message_id, caption, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1008, 801, '《妈妈我爱你》 第1-2集 连载中 全系列完整版 ⭐⭐⭐
剧情简介占位', 0, 1, 'video', 960, 300);
                INSERT INTO media_message (channel_id, message_id, downloaded, created_at, media_type, group_id, duration)
                    VALUES (-1008, 802, 0, 1, 'video', 960, 301);
                -- ① 装饰原貌（与清洗目标宽松同形，v2 跳过、v3 收敛）
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1008:801','《妈妈我爱你》 第1-2集 连载中 全系列完整版 ⭐⭐⭐','video',1);
                -- ② 已是清洗形态（逐字节等于目标，任何版本都不该重写）
                INSERT INTO media_item (source, ref, title, kind, added_at)
                    VALUES ('tg','-1008:802','妈妈我爱你 第1-2集 连载中 全系列完整版','video',1);
                "#,
            )
            .await
            .unwrap();
        }

        {
            let s = Store::open(&path).await.unwrap();
            let want = crate::routes::clean_title("《妈妈我爱你》 第1-2集 连载中 全系列完整版 ⭐⭐⭐");
            assert!(!want.trim().is_empty());
            assert_ne!(
                want, "《妈妈我爱你》 第1-2集 连载中 全系列完整版 ⭐⭐⭐",
                "夹具必须真的带装饰字符，否则用例恒绿"
            );
            assert_eq!(title_of(&s, 1).await, want, "装饰原貌必须被洗成精确形态");
            assert_eq!(
                title_of(&s, 2).await,
                "妈妈我爱你 第1-2集 连载中 全系列完整版",
                "已是精确形态的标题不被重写"
            );
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!(
                        "SELECT COUNT(*) FROM app_setting WHERE key = '{GROUP_TITLE_RESTORE_MIG_V3}'"
                    )
                )
                .await,
                1,
                "v3 一次性标记必须落库"
            );
        }

        // 二次启动：v3 跑过之后用户改名永久存活。
        {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute("UPDATE media_item SET title = '用户改名' WHERE id = 1", ())
                .await
                .unwrap();
        }
        {
            let s = Store::open(&path).await.unwrap();
            assert_eq!(
                title_of(&s, 1).await,
                "用户改名",
                "v3 跑过一次后，用户改名不再被覆盖"
            );
        }
    }

    /// BUG-258 判据 3 + 判据 4：**年份必须可清空**，且「缺省」仍是不改。
    ///
    /// 缺陷原形：`SeriesPatch.year` 是 `Option<i64>`，`None` 同时表示「不改」与
    /// 「清空」，`update_series` 用 `patch.year.or(s.year)` 保留旧值。
    #[tokio::test]
    async fn series_year_supports_explicit_clear() {
        let path = tmp_db("year_clear");
        let s = Store::open(&path).await.unwrap();
        let sid = s.create_series("有年份的剧", None, "series", Some(2024), None).await.unwrap();

        // 设值：三态里的 Some(Some(y))
        s.update_series(sid, &SeriesPatch {
            year: Some(Some(1999)),
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.year,
            Some(1999),
            "年份必须能设成新值"
        );

        // 缺省（键缺省 ⇒ None）= 不改 —— 判据 4：不得把已有年份写坏。
        s.update_series(sid, &SeriesPatch {
            title: Some("改名了".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.year,
            Some(1999),
            "缺省 year 键必须保持原值（不改语义仍须可用）"
        );

        // 显式 null ⇒ Some(None) = 清空为 NULL —— 判据 3。
        s.update_series(sid, &SeriesPatch {
            year: Some(None),
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.year,
            None,
            "BUG-258：PATCH 携带 year: null 必须清空年份"
        );

        // 清空后再缺省保存，仍是 NULL（不会被「补回」）。
        s.update_series(sid, &SeriesPatch {
            title: Some("再改名".to_string()),
            ..Default::default()
        })
        .await
        .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.year,
            None,
            "已清空的年份不得被后续缺省保存写回"
        );
    }

    /// BUG-258：`year` 的**反序列化契约**必须分得清「键缺省」与「显式 null」。
    ///
    /// 这层是 HTTP 契约的真正入口：路由把 `Json<SeriesPatch>` 直接交给
    /// `update_series`，若这里把两者都映射成 `None`，上面的 store 用例就毫无意义。
    #[test]
    fn series_patch_year_distinguishes_absent_from_null() {
        let absent: SeriesPatch = serde_json::from_str(r#"{"title":"x"}"#).unwrap();
        assert_eq!(absent.year, None, "键缺省 ⇒ None（不改）");

        let explicit_null: SeriesPatch = serde_json::from_str(r#"{"year":null}"#).unwrap();
        assert_eq!(
            explicit_null.year,
            Some(None),
            "显式 null ⇒ Some(None)（清空）"
        );

        let value: SeriesPatch = serde_json::from_str(r#"{"year":2024}"#).unwrap();
        assert_eq!(value.year, Some(Some(2024)), "有值 ⇒ Some(Some(y))");
    }

    /// BUG-1300：封面帧号必须**同帧落库、同帧读回**，且换条目时旧帧不得残留。
    ///
    /// 这条是契约 B 的 L1 门禁：没有它，前端写 `coverFrameIndex` 也无处落库，
    /// 「选中帧 = 落库帧 = 渲染帧」只剩 UI 侧自证。
    #[tokio::test]
    async fn bug1300_cover_frame_index_roundtrip() {
        let path = tmp_db("cover_frame_index");
        let s = Store::open(&path).await.unwrap();
        let sid = s
            .create_series("帧号剧", None, "series", None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO media_item (source, ref, title, kind, added_at) VALUES
                 ('unit','bug1300:a','A','photo',1),
                 ('unit','bug1300:b','B','photo',1)",
                (),
            )
            .await
            .unwrap();
        let a = scalar_i64(&s.conn, "SELECT id FROM media_item WHERE ref='bug1300:a'").await;
        let b = scalar_i64(&s.conn, "SELECT id FROM media_item WHERE ref='bug1300:b'").await;

        // 缺省字段三态契约：缺键=不改，null=清空，值=设值。
        let absent: SeriesPatch = serde_json::from_str(r#"{"title":"x"}"#).unwrap();
        assert_eq!(absent.cover_frame_index, None);
        let null: SeriesPatch = serde_json::from_str(r#"{"coverFrameIndex":null}"#).unwrap();
        assert_eq!(null.cover_frame_index, Some(None));
        let value: SeriesPatch = serde_json::from_str(r#"{"coverFrameIndex":7}"#).unwrap();
        assert_eq!(value.cover_frame_index, Some(Some(7)));

        // 同帧写入 + 视图读回（视图列必须来自表，不能是派生占位）。
        s.update_series(
            sid,
            &SeriesPatch {
                cover_item_id: Some(Some(a)),
                cover_frame_index: Some(Some(7)),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let view = s.list_series().await.unwrap().into_iter().find(|v| v.id == sid).unwrap();
        assert_eq!(view.cover_item_id, Some(a));
        assert_eq!(view.cover_frame_index, Some(7), "帧号必须能从 SeriesView 读回");

        // 只改标题 ⇒ 帧号保持（缺省不改语义）。
        s.update_series(sid, &SeriesPatch { title: Some("改名".into()), ..Default::default() })
            .await
            .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.cover_frame_index,
            Some(7),
            "无关字段的 PATCH 不得清掉帧号"
        );

        // 换条目但没带帧号 ⇒ 旧帧属于旧条目，必须清掉，不能挂到新封面上。
        s.update_series(sid, &SeriesPatch { cover_item_id: Some(Some(b)), ..Default::default() })
            .await
            .unwrap();
        let view = s.get_series(sid).await.unwrap().unwrap().series;
        assert_eq!(view.cover_item_id, Some(b));
        assert_eq!(view.cover_frame_index, None, "换封面条目后旧帧号必须失效");

        // 显式 null ⇒ 清空。
        s.update_series(sid, &SeriesPatch { cover_frame_index: Some(Some(3)), ..Default::default() })
            .await
            .unwrap();
        s.update_series(sid, &SeriesPatch { cover_frame_index: Some(None), ..Default::default() })
            .await
            .unwrap();
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.cover_frame_index,
            None,
            "coverFrameIndex:null 必须清空帧号"
        );
    }

    /// BUG-258：**非法类型枚举不得进列**（`update_series` 与 `create_series` 都要拦）。
    ///
    /// store 层这道断言是纵深防御 —— 路由已经先给 422，但库里还有别处的写路径
    /// （将来的导入、脚本），不能只靠调用方自觉。
    #[tokio::test]
    async fn series_kind_rejects_values_outside_the_enum() {
        let path = tmp_db("kind_enum");
        let s = Store::open(&path).await.unwrap();
        let sid = s.create_series("合法剧", None, "album", None, None).await.unwrap();

        let err = s
            .update_series(sid, &SeriesPatch {
                kind: Some("garbage".to_string()),
                ..Default::default()
            })
            .await
            .expect_err("非法 kind 必须报错");
        assert!(
            matches!(err, libsql::Error::Misuse(_)),
            "必须是「用法错误」而不是数据库故障，得到 {err:?}"
        );
        // 列值必须原封不动。
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().series.kind,
            "album",
            "被拒绝的写入不得部分生效"
        );

        // 大小写敏感：`Album` 不是 `album`。
        assert!(s
            .update_series(sid, &SeriesPatch {
                kind: Some("Album".to_string()),
                ..Default::default()
            })
            .await
            .is_err());

        // 建剧集同样拒绝。
        assert!(s.create_series("坏剧", None, "garbage", None, None).await.is_err());
        // 三个合法值都必须通过（别把枚举写死成只认一个）。
        for kind in SERIES_KINDS {
            assert!(is_valid_series_kind(kind), "{kind} 必须被认定为合法");
            let id = s.create_series("好剧", None, kind, None, None).await.unwrap();
            assert_eq!(
                s.get_series(id).await.unwrap().unwrap().series.kind,
                kind,
                "{kind} 必须能写入"
            );
        }
    }

    /// BUG-045：`#标签` 归档到**内容条目**（无剧集可挂时），union 语义与剧集版一致。
    #[tokio::test]
    async fn item_tags_union_without_duplicates() {
        let s = Store::open(tmp_db("item_tags")).await.unwrap();
        let item = s
            .upsert_media_item("tg", "ref:1", "t", "video", None, None, None, None)
            .await
            .unwrap();

        assert_eq!(
            s.add_item_tags_by_name(item, &["短剧".into(), "推荐".into()])
                .await
                .unwrap(),
            2
        );
        // 重复归档：已存在的不计数、不产生重复关联
        assert_eq!(
            s.add_item_tags_by_name(item, &["推荐".into(), "新标".into()])
                .await
                .unwrap(),
            1
        );
        // union 不替换：3 个关联、无重复
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_item_tag WHERE item_id = {item}")
            )
            .await,
            3
        );
        let dupes = scalar_i64(
            &s.conn,
            &format!(
                "SELECT COUNT(*) FROM (SELECT tag_id FROM media_item_tag WHERE item_id = {item} \
                  GROUP BY tag_id HAVING COUNT(*) > 1)"
            ),
        )
        .await;
        assert_eq!(dupes, 0, "不应产生重复关联");
        // 空白名忽略
        assert_eq!(s.add_item_tags_by_name(item, &["  ".into()]).await.unwrap(), 0);
    }

    /// BUG-039 冲突1：备用源挂载 / 主备切换 / 摘除。
    #[tokio::test]
    async fn episode_sources_attach_switch_detach() {
        let s = Store::open(tmp_db("ep_sources")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        // 分集/备用源必须是真实存在的视频条目（BUG-044 不变量要求 kind='video'）。
        let mut vids = Vec::new();
        for i in 0..3 {
            vids.push(
                s.upsert_media_item("tg", &format!("ref:{i}"), &format!("t{i}"), "video", None, None, None, None)
                    .await
                    .unwrap(),
            );
        }
        let (a, b) = (vids[0], vids[1]);
        let ep = s.add_episode(sid, a, 1, 1).await.unwrap();
        // 挂备用源
        assert!(s.attach_episode_source(ep, b).await.unwrap());
        assert!(!s.attach_episode_source(ep, b).await.unwrap(), "重复挂载幂等");
        assert!(!s.attach_episode_source(ep, a).await.unwrap(), "主条目本身不挂为备用");
        // 切主：b 上主位，a 转备用
        s.switch_episode_source(ep, b).await.unwrap();
        let detail = s.get_series(sid).await.unwrap().unwrap();
        let e0 = &detail.episodes[0];
        assert_eq!(e0.item_id, b, "新主条目");
        assert_eq!(e0.sources.len(), 1);
        assert_eq!(e0.sources[0].item_id, a, "原主条目降级为备用");
        // 摘除
        s.detach_episode_source(ep, a).await.unwrap();
        let detail = s.get_series(sid).await.unwrap().unwrap();
        assert!(detail.episodes[0].sources.is_empty());
    }

    /// BUG-1350：三档映射与「只有严格更优才切」。未标独立居中，绝不当干净。
    #[test]
    fn clean_source_tier_and_choice_bug1350() {
        let clean720 = CleanSourceCandidate { item_id: 1, verdict: 1, height: 720, created_at: 1, is_extra: false };
        let clean1080 = CleanSourceCandidate { item_id: 2, verdict: 1, height: 1080, created_at: 2, is_extra: false };
        let unknown1920 = CleanSourceCandidate { item_id: 3, verdict: 0, height: 1920, created_at: 3, is_extra: false };
        let dirty2160 = CleanSourceCandidate { item_id: 4, verdict: 2, height: 2160, created_at: 4, is_extra: false };
        assert_eq!(clean_source_tier(1), CLEAN_TIER_CLEAN);
        assert_eq!(clean_source_tier(0), CLEAN_TIER_UNKNOWN);
        assert_eq!(clean_source_tier(2), CLEAN_TIER_DIRTY);
        assert_eq!(choose_clean_primary(&[dirty2160, unknown1920, clean720]), Some(1));
        assert_eq!(choose_clean_primary(&[clean720, clean1080]), Some(2));
        assert!(clean_source_strictly_better(&clean720, &unknown1920));
        assert!(clean_source_strictly_better(&unknown1920, &dirty2160));
        assert!(!clean_source_strictly_better(&dirty2160, &clean720));
        assert!(clean_source_strictly_better(&clean1080, &clean720), "同档更高清才严格更优");
        assert!(!clean_source_strictly_better(&clean720, &clean1080), "同档低清不算严格更优");
        assert!(!clean_source_strictly_better(&clean720, &clean720),
            "同档同高必须不切");
    }

    /// BUG-1350：真库写路径重算。干净低清压过脏高清；脏版永不删除，旧主留备用可撤销。
    #[tokio::test]
    async fn auto_pick_primary_on_switches_by_verdict_bug1350() {
        let s = Store::open(tmp_db("bug1350_auto_pick")).await.unwrap();
        let sid = s.create_series("择优剧", None, "series", None, None).await.unwrap();
        let dirty_hi = s.upsert_media_item("tg", "b:2160", "脏高清", "video", None, None, None, None)
            .await.unwrap();
        let dirty_low = s.upsert_media_item("tg", "b:1080", "脏次清", "video", None, None, None, None)
            .await.unwrap();
        let clean_low = s.upsert_media_item("tg", "c:720", "干净低清", "video", None, None, None, None)
            .await.unwrap();
        let unknown_hi = s.upsert_media_item("tg", "u:1920", "未标高清", "video", None, None, None, None)
            .await.unwrap();
        for (id, verdict, height) in [
            (dirty_hi, WATERMARK_VERDICT_DIRTY, 2160i64),
            (dirty_low, WATERMARK_VERDICT_DIRTY, 1080),
            (clean_low, WATERMARK_VERDICT_ORIGINAL, 720),
            (unknown_hi, WATERMARK_VERDICT_UNKNOWN, 1920),
        ] {
            s.conn.execute(
                "UPDATE media_item SET watermark_verdict = ?1, height = ?2 WHERE id = ?3",
                params![verdict, height, id],
            ).await.unwrap();
        }
        let ep = s.add_episode(sid, dirty_hi, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, dirty_low).await.unwrap());
        assert!(s.attach_episode_source(ep, clean_low).await.unwrap());
        assert!(s.attach_episode_source(ep, unknown_hi).await.unwrap());

        assert!(auto_pick_primary_on(&s.conn, ep).await.unwrap(), "应切到干净低清");
        let detail = s.get_series(sid).await.unwrap().unwrap();
        let e = &detail.episodes[0];
        assert_eq!(e.item_id, clean_low);
        let sources: Vec<i64> = e.sources.iter().map(|x| x.item_id).collect();
        assert_eq!(sources.len(), 3, "旧主与另外两个脏/未标版本都必须留作备用");
        assert!(sources.contains(&dirty_hi), "脏高清永不淘汰");
        assert!(sources.contains(&dirty_low));
        assert!(sources.contains(&unknown_hi));
    }

    /// BUG-1350：相等不切 + 人工锁定短路；摘到备用表空自动解锁。
    #[tokio::test]
    async fn auto_pick_primary_lock_and_equals_bug1350() {
        let s = Store::open(tmp_db("bug1350_locked")).await.unwrap();
        let sid = s.create_series("锁定剧", None, "series", None, None).await.unwrap();
        let main = s.upsert_media_item("tg", "lock:main", "主", "video", None, None, None, None)
            .await.unwrap();
        let alt = s.upsert_media_item("tg", "lock:alt", "备", "video", None, None, None, None)
            .await.unwrap();
        for id in [main, alt] {
            s.conn.execute(
                "UPDATE media_item SET watermark_verdict = 1, height = 1080 WHERE id = ?1",
                params![id],
            ).await.unwrap();
        }
        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, alt).await.unwrap());
        assert!(!auto_pick_primary_on(&s.conn, ep).await.unwrap(), "同档同高不切");
        assert_eq!(s.get_series(sid).await.unwrap().unwrap().episodes[0].item_id, main);

        // 人工切主后落锁；即使备用源变得严格更优，自动选主也必须短路。
        s.switch_episode_source(ep, alt).await.unwrap();
        let locked: i64 = s.row_opt("SELECT primary_locked FROM media_episode WHERE id = ?1", params![ep])
            .await.unwrap().unwrap().get(0).unwrap();
        assert_eq!(locked, 1, "人工切主必须落锁");
        s.conn.execute(
            "UPDATE media_item SET watermark_verdict = 1, height = 4320 WHERE id = ?1",
            params![main],
        ).await.unwrap();
        assert!(!auto_pick_primary_on(&s.conn, ep).await.unwrap(), "locked=1 必须整体短路");
        assert_eq!(s.get_series(sid).await.unwrap().unwrap().episodes[0].item_id, alt);

        s.detach_episode_source(ep, main).await.unwrap();
        let locked: i64 = s.row_opt("SELECT primary_locked FROM media_episode WHERE id = ?1", params![ep])
            .await.unwrap().unwrap().get(0).unwrap();
        assert_eq!(locked, 0, "摘到备用源表为空应解锁");
    }

    /// BUG-261 下发步（验收①）：备用源的 `SourceRef` 必须带全缓存坐标 ——
    /// `source/ref/size/duration/has_bytes`，值与库一致。
    ///
    /// 背景：缓存引擎端点吃 `chatId + messageIds`（即来源 ref），壳侧若拿不到
    /// 备用源的 ref，一切「按来源缓存」都无从谈起。字节真值与主条目同源
    ///（`probe_cached_bytes`）：落盘文件在场 ⇒ true，无 file_path ⇒ false。
    /// 零 schema 变更 —— 纯 SELECT 补列 + 读模型。
    #[tokio::test]
    async fn source_ref_exposes_recache_coordinates_bug261() {
        let db_path = tmp_db("bug261_source_ref");
        let dir = db_path.parent().unwrap().to_path_buf();
        let s = Store::open(db_path).await.unwrap();
        // 两份真实落盘文件（绝对路径 ⇒ resolve 恒等，probe 直接 stat）。
        let f1 = dir.join("bug261_alt1.mp4");
        std::fs::write(&f1, b"payload-alt1").unwrap();
        let f2 = dir.join("bug261_alt2.mp4");
        std::fs::write(&f2, b"payload-alt2").unwrap();

        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        // 主条目：tg、有字节、有大小/时长
        let main = s
            .upsert_media_item(
                "tg", "100:1", "主", "video",
                Some(&f1.to_string_lossy()), Some(111), Some(61), None,
            )
            .await
            .unwrap();
        // 备用源 A：tg、有字节、有大小/时长
        let alt_a = s
            .upsert_media_item(
                "tg", "100:2", "备A", "video",
                Some(&f2.to_string_lossy()), Some(222), Some(62), None,
            )
            .await
            .unwrap();
        // 备用源 B：tg、**无字节**（无 file_path）
        let alt_b = s
            .upsert_media_item("tg", "100:3", "备B", "video", None, Some(333), Some(63), None)
            .await
            .unwrap();
        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, alt_a).await.unwrap());
        assert!(s.attach_episode_source(ep, alt_b).await.unwrap());

        let det = s.get_series(sid).await.unwrap().unwrap();
        let e = &det.episodes[0];
        // 主条目自身：字节在场（同一 probe 口径）
        assert!(e.has_bytes, "主条目落盘文件在场 ⇒ has_bytes");

        assert_eq!(e.sources.len(), 2, "两个备用源");
        let a = e.sources.iter().find(|x| x.item_id == alt_a).unwrap();
        assert_eq!(a.source.as_deref(), Some("tg"));
        assert_eq!(a.ref_key.as_deref(), Some("100:2"), "ref 必须原样下发（缓存坐标）");
        assert_eq!(a.title.as_deref(), Some("备A"));
        assert_eq!(a.kind.as_deref(), Some("video"));
        assert_eq!(a.size, Some(222), "size 取自关联 media_item 行");
        assert_eq!(a.duration, Some(62), "duration 取自关联 media_item 行");
        assert!(a.has_bytes, "备用源 A 落盘文件在场 ⇒ has_bytes=true");

        let b = e.sources.iter().find(|x| x.item_id == alt_b).unwrap();
        assert_eq!(b.source.as_deref(), Some("tg"));
        assert_eq!(b.ref_key.as_deref(), Some("100:3"));
        assert_eq!(b.size, Some(333));
        assert_eq!(b.duration, Some(63));
        assert!(!b.has_bytes, "备用源 B 无 file_path ⇒ has_bytes=false");
    }

    /// BUG-261 下发步（验收②）：`has_recacheable_source` 三态。
    ///
    /// 判据 = 主条目是带 ref 的 TG 条目 **或** 任一备用源是带 ref 的 TG 条目；
    /// 刻意不看 has_bytes（无字节的 TG 来源恰是「要缓存」的对象）。
    #[tokio::test]
    async fn has_recacheable_source_three_states_bug261() {
        let s = Store::open(tmp_db("bug261_recache")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();

        // ① 主源 tg 有 ref ⇒ true
        let m1 = s.upsert_media_item("tg", "200:1", "v1", "video", None, None, None, None).await.unwrap();
        s.add_episode(sid, m1, 1, 1).await.unwrap();

        // ② 主源非 tg（local）但有 tg 备用源 ⇒ true
        let m2 = s
            .upsert_media_item("local", "C:\\local\\v2.mp4", "v2", "video", None, None, None, None)
            .await
            .unwrap();
        let alt2 = s.upsert_media_item("tg", "200:2", "v2-alt", "video", None, None, None, None).await.unwrap();
        let ep2 = s.add_episode(sid, m2, 1, 2).await.unwrap();
        assert!(s.attach_episode_source(ep2, alt2).await.unwrap());

        // ③ 主源非 tg 且备用源也非 tg ⇒ false
        let m3 = s
            .upsert_media_item("local", "C:\\local\\v3.mp4", "v3", "video", None, None, None, None)
            .await
            .unwrap();
        let alt3 = s
            .upsert_media_item("local", "C:\\local\\v3-alt.mp4", "v3-alt", "video", None, None, None, None)
            .await
            .unwrap();
        let ep3 = s.add_episode(sid, m3, 1, 3).await.unwrap();
        assert!(s.attach_episode_source(ep3, alt3).await.unwrap());

        let det = s.get_series(sid).await.unwrap().unwrap();
        let eps = &det.episodes;
        assert_eq!(eps.len(), 3);
        assert!(eps[0].has_recacheable_source, "主源 tg 有 ref ⇒ true");
        assert!(eps[1].has_recacheable_source, "主源 local 但有 tg 备用源 ⇒ true");
        assert!(!eps[2].has_recacheable_source, "主源与备用源皆 local ⇒ false");
    }

    /// BUG-275 判据 1（`switch_episode_source`）：事务错误路径的 `ROLLBACK`
    /// 必须真正执行 —— `.await` 不能省（`execute` 返回 Future，不 poll 就不执行）。
    ///
    /// 注入手法同 BUG-259 原子性单测：触发器 `RAISE(ABORT)` 精确拦「把备用源写上
    /// 主位」的那步 UPDATE（此刻 DELETE/INSERT 已成功，正是「写一半」的中间态）。
    /// 判据：Err 返回后**同连接立即再次 `BEGIN IMMEDIATE` 必须成功** ——
    /// 原缺陷（ROLLBACK 未 await）下会得到
    /// `cannot start a transaction within a transaction`。
    /// **反向证伪已实跑**：去掉 Err 分支的 `.await` 本测试必 FAIL（证据见 BUG-275.md）。
    #[tokio::test]
    async fn switch_episode_source_rollback_awaited_bug275() {
        let s = Store::open(tmp_db("bug275_switch")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "v:main", "主", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "v:alt", "备", "video", None, None, None, None)
            .await
            .unwrap();
        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, alt).await.unwrap());

        // 注入点（触发器体内不绑参，见 BUG-259 同款说明，故内联 id）
        let trg = format!(
            "CREATE TRIGGER trg_bug275_switch BEFORE UPDATE ON media_episode
             WHEN NEW.item_id = {alt} BEGIN SELECT RAISE(ABORT, 'bug275 boom'); END",
            alt = alt
        );
        s.conn.execute(&trg, ()).await.unwrap();

        assert!(
            s.switch_episode_source(ep, alt).await.is_err(),
            "注入的 UPDATE 应使事务中途失败"
        );

        // 判据 1：回滚真正发生 —— 同连接立即再开写事务必须成功
        s.conn
            .execute("BEGIN IMMEDIATE", ())
            .await
            .expect("失败后同连接必须能立即再开写事务（BUG-275：ROLLBACK 已真正执行）");
        s.conn.execute("COMMIT", ()).await.unwrap();

        // 判据 2：状态全旧 —— 主条目仍是 main，备用行原样
        let detail = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(
            detail.episodes[0].item_id, main,
            "中途失败必须整体回滚（全旧）"
        );
        assert_eq!(detail.episodes[0].sources.len(), 1);
        assert_eq!(detail.episodes[0].sources[0].item_id, alt);
    }

    /// BUG-275 判据 2（`attach_episode_images`）：同上 —— replace-all 挂图的
    /// 错误路径 ROLLBACK 必须真正执行。注入点拦第二批图片的 INSERT
    /// （DELETE 旧挂图已成功，「清完写一半」中间态），断言 Err 返回后同连接
    /// 可立即再开写事务，且挂图集合回到全旧 [图0]。
    #[tokio::test]
    async fn attach_episode_images_rollback_awaited_bug275() {
        let s = Store::open(tmp_db("bug275_attach")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "v:main", "主", "video", None, None, None, None)
            .await
            .unwrap();
        let mut photos = Vec::new();
        for i in 0..3 {
            photos.push(
                s.upsert_media_item(
                    "tg",
                    &format!("p:{i}"),
                    &format!("图{i}"),
                    "photo",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        // 预置一张旧挂图：失败回滚后必须仍在（全旧基线）
        assert_eq!(s.attach_episode_images(ep, &[photos[0]]).await.unwrap(), 1);

        let blocker = photos[1];
        let trg = format!(
            "CREATE TRIGGER trg_bug275_attach BEFORE INSERT ON media_episode_image
             WHEN NEW.item_id = {blocker} BEGIN SELECT RAISE(ABORT, 'bug275 boom'); END",
            blocker = blocker
        );
        s.conn.execute(&trg, ()).await.unwrap();

        assert!(
            s.attach_episode_images(ep, &[photos[0], photos[1], photos[2]])
                .await
                .is_err(),
            "注入的 INSERT 应使事务中途失败"
        );

        s.conn
            .execute("BEGIN IMMEDIATE", ())
            .await
            .expect("失败后同连接必须能立即再开写事务（BUG-275：ROLLBACK 已真正执行）");
        s.conn.execute("COMMIT", ()).await.unwrap();

        // 全旧：挂图集合回到 [图0]
        let stmt = s
            .conn
            .prepare("SELECT item_id FROM media_episode_image WHERE episode_id = ?1 ORDER BY sort_no")
            .await
            .unwrap();
        let mut rows = stmt.query(params![ep]).await.unwrap();
        let mut got: Vec<i64> = Vec::new();
        while let Some(r) = rows.next().await.unwrap() {
            let v: i64 = r.get(0).unwrap();
            got.push(v);
        }
        assert_eq!(got, vec![photos[0]], "中途失败必须整体回滚（全旧挂图）");
    }

    /// BUG-1170：真实写锁竞争下挂图必须重试成功，而不是把 `database is locked`
    /// 原文抛给用户。第二连接持有 `BEGIN IMMEDIATE`，Store 连接 busy_timeout 调短
    /// 让第一次尝试确实失败；退避重试必须在持锁者释放后完成整事务并读回正确挂图。
    #[tokio::test]
    async fn attach_episode_images_retries_sqlite_busy_bug1170() {
        use std::time::Duration;

        let path = tmp_db("bug1170_busy_retry");
        let s = Store::open(&path).await.unwrap();
        // 测试专属短超时：把「重试是否发生」变成可观测事实，不靠 5s 默认慢慢等。
        s.conn.execute_batch("PRAGMA busy_timeout=100").await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "v:main", "主", "video", None, None, None, None)
            .await
            .unwrap();
        let photo = s
            .upsert_media_item("tg", "p:1", "图", "photo", None, None, None, None)
            .await
            .unwrap();
        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();

        let blocker = libsql::Builder::new_local(&path)
            .build().await.unwrap().connect().unwrap();
        // 用 oneshot 确认锁**确实已持有**才发起挂图，不靠 sleep 猜时序（并发 test
        // 线程被调度拖慢时旧写法会在无锁状态假绿/被后到锁打断）。
        let (locked_tx, locked_rx) = tokio::sync::oneshot::channel::<()>();
        let holder = tokio::spawn(async move {
            blocker.execute("BEGIN IMMEDIATE", ()).await.unwrap();
            let _ = locked_tx.send(());
            tokio::time::sleep(Duration::from_millis(280)).await;
            blocker.execute("COMMIT", ()).await.unwrap();
        });
        locked_rx.await.unwrap();

        let attached = s
            .attach_episode_images(ep, &[photo])
            .await
            .expect("写锁释放后重试必须成功（BUG-1170：旧实现直接 500）");
        holder.await.unwrap();
        assert_eq!(attached, 1);

        let stmt = s
            .conn
            .prepare("SELECT item_id FROM media_episode_image WHERE episode_id = ?1")
            .await
            .unwrap();
        let mut rows = stmt.query(params![ep]).await.unwrap();
        let mut got = Vec::new();
        while let Some(r) = rows.next().await.unwrap() {
            got.push(r.get::<i64>(0).unwrap());
        }
        assert_eq!(got, vec![photo], "重试后挂图必须真落库，不是假成功");
    }

    /// D1=B 第一步：统一挂载读模型 `list_episode_bindings`。
    ///
    /// 判据打在**真实读路径**上（不是「表里有几行」）：
    ///   - 三种角色一次读全，顺序恒为 主 → 备用源 → 挂图；
    ///   - **每个 UNION 分支都是活的** —— 逐条摘除后对应行必须消失
    ///     （反向证伪：任一路写错/写死，下面的计数断言必失败）；
    ///   - `segment` 枚举先占位但**不得产出行**（片段表尚未落地）；
    ///   - 纯只读：连读三次不改任何表。
    #[tokio::test]
    async fn episode_bindings_unify_main_alternate_and_images() {
        let s = Store::open(tmp_db("ep_bindings")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "v:main", "主版本", "video", None, None, None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("tg", "v:alt", "备用版本", "video", None, None, None, None)
            .await
            .unwrap();
        let mut photos = Vec::new();
        for i in 0..2 {
            photos.push(
                s.upsert_media_item(
                    "tg",
                    &format!("p:{i}"),
                    &format!("图{i}"),
                    "photo",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }

        let ep = s.add_episode(sid, main, 1, 1).await.unwrap();
        assert!(s.attach_episode_source(ep, alt).await.unwrap());
        assert_eq!(s.attach_episode_images(ep, &photos).await.unwrap(), 2);

        let b = s.list_episode_bindings(ep).await.unwrap();
        let roles: Vec<&str> = b.iter().map(|x| x.role.as_str()).collect();
        assert_eq!(
            roles,
            vec!["main", "alternate", "image", "image"],
            "顺序必须恒为 主 → 备用源 → 挂图"
        );
        assert_eq!(b[0].item_id, main);
        assert_eq!(b[1].item_id, alt);
        assert_eq!(b[2].item_id, photos[0], "挂图按 sort_no 升序");
        assert_eq!(b[3].item_id, photos[1]);
        assert_eq!((b[0].seq, b[1].seq), (0, 0), "主/备用源 seq 恒 0");
        assert_eq!((b[2].seq, b[3].seq), (0, 1), "挂图 seq = sort_no");
        assert!(
            !roles.contains(&"segment"),
            "segment 只占位枚举，本步不得产出行"
        );
        assert_eq!(
            b[1].title.as_deref(),
            Some("备用版本"),
            "必须 join media_item 带出标题（否则前端只剩 id）"
        );

        // 反向证伪 ①：主条目分支是活的 —— 换主后 main 行必须跟着换
        s.switch_episode_source(ep, alt).await.unwrap();
        let b = s.list_episode_bindings(ep).await.unwrap();
        assert_eq!(
            (b[0].role.as_str(), b[0].item_id),
            ("main", alt),
            "换主后 main 行必须是新主条目"
        );
        assert!(
            b.iter().any(|x| x.role == "alternate" && x.item_id == main),
            "原主条目必须降级为 alternate"
        );
        // 换回，恢复后续断言的前提
        s.switch_episode_source(ep, main).await.unwrap();
        let b = s.list_episode_bindings(ep).await.unwrap();
        assert_eq!((b[0].role.as_str(), b[0].item_id), ("main", main));

        // 反向证伪 ②：摘掉备用源 ⇒ alternate 行必须消失（证明该 UNION 分支是活的）
        s.detach_episode_source(ep, alt).await.unwrap();
        let b = s.list_episode_bindings(ep).await.unwrap();
        assert_eq!(b.len(), 3, "摘源后应只剩 主 + 2 挂图");
        assert!(
            !b.iter().any(|x| x.role == "alternate"),
            "摘源后不得再有 alternate 行"
        );

        // 反向证伪 ③：摘掉一张挂图 ⇒ image 行必须少一条（证明挂图分支是活的）
        s.detach_episode_image(ep, photos[0]).await.unwrap();
        let b = s.list_episode_bindings(ep).await.unwrap();
        assert_eq!(b.iter().filter(|x| x.role == "image").count(), 1);

        // 不存在的集 ⇒ 空列表（404 由路由层给；读模型只如实返回，不编造）
        assert!(s.list_episode_bindings(999_999).await.unwrap().is_empty());
    }

    /// BUG-060 ③：读模型必须把**批次键**带出来 —— 分集带自己的、挂图带自己的。
    ///
    /// 「哪几张图属于哪个视频」是数据里已有的事实（`media_item.album_group`，
    /// 与 TG 相册 `group_id` 同源），但此前读视图两处都没有这个字段：
    /// 前端于是只能按「挂载顺序」猜归属，而挂载顺序表达的是「挂在哪一集」，
    /// 不是「与谁一起发布」。缺列的后果不是样式问题 —— 是界面无法证明自己的分组是对的。
    #[tokio::test]
    async fn series_detail_carries_album_group_for_episodes_and_images_bug060() {
        let s = Store::open(tmp_db("album_group_read")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();

        // 局部辅助：建条目不关心质量参数（本用例只验批次键的读取）。
        async fn mk(s: &Store, ref_: String, kind: &str, title: &str) -> i64 {
            s.upsert_media_item("tg", &ref_, title, kind, None, None, None, None)
                .await
                .unwrap()
        }

        // 第 1 批：1 视频 + 3 图，共享批次 9001；第 2 批：1 视频 + 2 图，共享 9002。
        // 另加 1 张**无批次**的图挂在第 2 批的视频上 —— 它必须仍被读出来，
        // 且 album_group 为 None（「批次缺失」与「批次为 0」不可混同）。
        let v1 = mk(&s, "v:1".into(), "video", "视频一").await;
        let v2 = mk(&s, "v:2".into(), "video", "视频二").await;
        let mut p1 = Vec::new();
        let mut p2 = Vec::new();
        for i in 0..3 {
            p1.push(mk(&s, format!("p:1:{i}"), "photo", "图一").await);
        }
        for i in 0..2 {
            p2.push(mk(&s, format!("p:2:{i}"), "photo", "图二").await);
        }
        let orphan = mk(&s, "p:2:x".into(), "photo", "无批次图").await;

        for id in [v1].iter().chain(p1.iter()) {
            s.set_item_album_group(*id, Some(9001)).await.unwrap();
        }
        for id in [v2].iter().chain(p2.iter()) {
            s.set_item_album_group(*id, Some(9002)).await.unwrap();
        }

        let e1 = s.add_episode(sid, v1, 1, 1).await.unwrap();
        let e2 = s.add_episode(sid, v2, 1, 2).await.unwrap();
        assert_eq!(s.attach_episode_images(e1, &p1).await.unwrap(), 3);
        assert_eq!(
            s.attach_episode_images(e2, &[p2[0], p2[1], orphan]).await.unwrap(),
            3
        );

        let d = s.get_series(sid).await.unwrap().unwrap();
        let g1 = d.episodes.iter().find(|x| x.id == e1).unwrap();
        let g2 = d.episodes.iter().find(|x| x.id == e2).unwrap();
        assert_eq!(g1.album_group, Some(9001), "分集必须带自己的批次键");
        assert_eq!(g2.album_group, Some(9002));

        // 挂图：张数与批次逐条相等（前端据此分组；去掉列则这里全为 None ⇒ 必败）
        let imgs1: Vec<Option<i64>> = g1.images.iter().map(|x| x.album_group).collect();
        assert_eq!(
            imgs1,
            vec![Some(9001), Some(9001), Some(9001)],
            "第 1 批的 3 张图必须全部带 9001（顺序按 sort_no）"
        );
        let mut imgs2: Vec<Option<i64>> = g2.images.iter().map(|x| x.album_group).collect();
        imgs2.sort();
        assert_eq!(
            imgs2,
            vec![None, Some(9002), Some(9002)],
            "第 2 批：两张带批次、一张无批次 —— 缺批次不得被丢弃、也不得被编造成 9002"
        );

        // 单集读路径（`list_episode_images`）必须与详情读路径同源同值 ——
        // 两条查询各写一份 SELECT，只用一处验会漏掉另一处。
        let single = s.list_episode_images(e2).await.unwrap();
        let mut sg: Vec<Option<i64>> = single.iter().map(|x| x.album_group).collect();
        sg.sort();
        assert_eq!(sg, vec![None, Some(9002), Some(9002)]);

        // 守恒（判据 ③ 的数据侧半条）：分集挂图总数 == 造数总数，一张都不丢。
        let total: usize = d.episodes.iter().map(|x| x.images.len()).sum();
        assert_eq!(total, 6, "3 + 3，一张都不能少");

        // ── 归属派生（判据 ①③ 的数据侧）：album 分组 ──
        let alb = &d.album;
        let keys: Vec<&str> = alb.iter().map(|g| g.key.as_str()).collect();
        assert_eq!(
            keys,
            vec!["g:9001", "g:9002", "ungrouped"],
            "组序按首次出现，「未分组」恒最后；实测 {keys:?}"
        );
        let counts: Vec<usize> = alb.iter().map(|g| g.images.len()).collect();
        assert_eq!(counts, vec![3, 2, 1], "第 1 批 3 张、第 2 批 2 张、无批次 1 张");
        assert_eq!(
            counts.iter().sum::<usize>(),
            total,
            "守恒：分组计数之和必须等于全剧挂图数（一张不丢、一张不重）"
        );
        assert_eq!(
            (alb[0].kind.as_str(), alb[0].owner_episode_id),
            ("episode", Some(e1)),
            "第 1 批有同批视频 ⇒ 归属该视频集"
        );
        assert_eq!(
            (alb[1].kind.as_str(), alb[1].owner_episode_id),
            ("episode", Some(e2)),
            "第 2 批有同批视频 ⇒ 归属该视频集"
        );
        assert_eq!(
            (alb[2].kind.as_str(), alb[2].owner_episode_id, alb[2].album_group),
            ("ungrouped", None, None),
            "无批次 ⇒ 未分组，且**不得**被编造出归属"
        );
        // 每组的图片必须真的同批次（分组正确性，与数字无关）
        assert!(alb[0].images.iter().all(|x| x.album_group == Some(9001)));
        assert!(alb[1].images.iter().all(|x| x.album_group == Some(9002)));
        // 挂载集（holder）与归属（owner）是两个事实：这里两者恰好相同，
        // 但 ungrouped 组证明它们能分叉 —— 那张图挂在 ep2 上，却没有任何归属。
        assert_eq!(alb[0].holder_episode_id, Some(e1));
        assert_eq!(alb[1].holder_episode_id, Some(e2));
        assert_eq!(alb[2].holder_episode_id, Some(e2), "无批次图挂在 ep2 上（挂载事实）");
        assert_eq!(alb[2].owner_episode_id, None, "但它没有归属（判定事实）");
    }

    /// BUG-060 ③ 反向证伪：只有图片、没有视频的批次必须是 `batch` 而不是 `episode`；
    /// 归属只能来自「同批的视频集」，不得因为「图上挂的就是这个集」而反推。
    ///
    /// 这一条会**杀掉**最容易被写错的那种实现：拿 `media_episode_image.episode_id`
    /// 当归属 —— 那样纯图批次的图会归到它挂的那个视频头上，测出来是 `episode`。
    #[tokio::test]
    async fn album_batch_without_video_is_not_attributed_to_holder_episode_bug060() {
        let s = Store::open(tmp_db("album_batch_only")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let v = s
            .upsert_media_item("tg", "v:1", "视频", "video", None, None, None, None)
            .await
            .unwrap();
        let ep = s.add_episode(sid, v, 1, 1).await.unwrap();

        // 纯图批次 777：三张图挂在我们这个视频集上，但**批次号不同**于该视频。
        let mut pics = Vec::new();
        for i in 0..3 {
            let p = s
                .upsert_media_item("tg", &format!("p:{i}"), "图", "photo", None, None, None, None)
                .await
                .unwrap();
            s.set_item_album_group(p, Some(777)).await.unwrap();
            pics.push(p);
        }
        s.attach_episode_images(ep, &pics).await.unwrap();

        let d = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(d.album.len(), 1);
        assert_eq!(
            (d.album[0].kind.as_str(), d.album[0].owner_episode_id),
            ("batch", None),
            "本剧没有与 777 同批的视频 ⇒ 只能归「该批次」，不得归到挂载它的那一集"
        );
        assert_eq!(
            d.album[0].holder_episode_id,
            Some(ep),
            "挂载事实仍是这一集（组头用它区分同名批次），但它不是归属"
        );
        assert_eq!(d.album[0].images.len(), 3);
    }

    /// 回归（BUG-051 / C3 + 唯一清理链）：清缓存必须能把 `file_path` 置空，
    /// 且**保留条目**；upsert 的 COALESCE 无法表达这个语义。
    #[tokio::test]
    async fn clear_cache_bytes_keeps_item_and_nulls_path() {
        let s = Store::open(tmp_db("clear_bytes")).await.unwrap();
        let dir = std::env::temp_dir().join(format!("orig_cache_dir_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("v.mp4");
        std::fs::write(&file, b"bytes").unwrap();

        let id = s
            .upsert_media_item("tg", "1:2", "v", "video", Some(&file.to_string_lossy()), Some(5), None, None)
            .await
            .unwrap();
        // 图片条目（无字节）不得出现在清缓存工作集里。
        let _pid = s
            .upsert_media_item("tg", "1:3", "p", "photo", None, None, None, None)
            .await
            .unwrap();

        let cached = s.list_cached_items().await.unwrap();
        assert_eq!(cached.len(), 1, "只有带字节的条目进入清缓存工作集");
        assert_eq!(cached[0].id, id);

        // 唯一置空入口：写 None 就是置空（不被 COALESCE 粘住）。
        assert!(s.set_item_file_path(id, None).await.unwrap());
        let item = s.get_media_item(id).await.unwrap().unwrap();
        assert!(item.file_path.is_none(), "file_path 必须置空");
        assert_eq!(item.title, "v", "条目必须保留");

        // 清缓存的字节面：文件由调用方删，条目仍在。
        std::fs::remove_file(&file).unwrap();
        assert!(!file.exists());
        assert!(s.list_cached_items().await.unwrap().is_empty());
        assert!(s.get_media_item(id).await.unwrap().is_some(), "清缓存不删条目");
    }

    /// caption 必须切成「标题 + 介绍」，且行尾标签不占标题位。
    #[test]
    fn split_caption_separates_title_and_body() {
        let (t, d) = split_caption("这是标题\n第一行介绍\n第二行介绍 #标签1");
        assert_eq!(t.as_deref(), Some("这是标题"));
        assert_eq!(d.as_deref(), Some("第一行介绍\n第二行介绍 #标签1"));

        // 行尾 #标签 不进标题（标签有独立通道与展示位，重复占位是脏数据）
        let (t2, d2) = split_caption("标题行 #a #b\n正文");
        assert_eq!(t2.as_deref(), Some("标题行"));
        assert_eq!(d2.as_deref(), Some("正文"));

        // 单行 caption：只有标题，没有介绍
        let (t3, d3) = split_caption("只有一行");
        assert_eq!(t3.as_deref(), Some("只有一行"));
        assert_eq!(d3, None);

        // 首行空 ⇒ 无标题，整段退化为介绍
        let (t4, d4) = split_caption("\n只有正文");
        assert_eq!(t4, None);
        assert_eq!(d4.as_deref(), Some("只有正文"));

        // 空 caption：两边都为空
        let (t5, d5) = split_caption("   ");
        assert_eq!(t5, None);
        assert_eq!(d5, None);
    }

    /// BUG-156：首行**整行都是 `#` 词**时，第一个 `#` 词是**剧名**，必须保留。
    ///
    /// 用例全部取自**真实库的首行样本**（见 `docs/bugs/BUG-156.md`）—— 此前单测样例
    /// 都是手写的，没有一条来自真实库，所以这条缺口与它的测试缺口同时存在。
    #[test]
    fn split_caption_keeps_leading_hash_title() {
        // 真实库正例：`#剧名 #演员…` → 保留第一个 `#` 词
        assert_eq!(
            split_caption("#神雕侠侣 #刘亦菲").0.as_deref(),
            Some("#神雕侠侣")
        );
        assert_eq!(
            split_caption("#18岁太奶奶驾到重整家族荣耀 #李柯以 #杨姝音 #孟娜")
                .0
                .as_deref(),
            Some("#18岁太奶奶驾到重整家族荣耀")
        );
        assert_eq!(
            split_caption("#存在感零 #杨幂 #赵今麦").0.as_deref(),
            Some("#存在感零")
        );
        // 单个 `#` 词：整行即剧名
        assert_eq!(split_caption("#周也").0.as_deref(), Some("#周也"));
        assert_eq!(split_caption("#存在感零").0.as_deref(), Some("#存在感零"));
        // 在产库实际被吞掉的三条
        assert_eq!(
            split_caption("#ai成人短剧 #AI短剧 #ai成人 #神墓 #黑丝")
                .0
                .as_deref(),
            Some("#ai成人短剧")
        );
        // 括号型标签式剧名（`extract_hash_tags` 专门扩展过写法）
        assert_eq!(
            split_caption("#《异世界男妓》").0.as_deref(),
            Some("#《异世界男妓》")
        );

        // P2 回归：有非 `#` 标题词时行为**完全不变**，行尾标签仍不占标题位
        assert_eq!(
            split_caption("标题行 #a #b\n正文").0.as_deref(),
            Some("标题行")
        );
        assert_eq!(
            split_caption("💥 母子系列【艳母献身记】EP6 预览 #艳母献身记 #母子乱伦 #AI短剧")
                .0
                .as_deref(),
            Some("💥 母子系列【艳母献身记】EP6 预览")
        );

        // 首行 `#剧名` + 正文：标题与介绍各归其位
        let (t, d) = split_caption("#神雕侠侣 #刘亦菲\n免费观看\n更新至第 8 集");
        assert_eq!(t.as_deref(), Some("#神雕侠侣"));
        assert_eq!(d.as_deref(), Some("免费观看\n更新至第 8 集"));
    }

    /// BUG-156 P3：断言必须打在**生产调用链**上 ——
    /// `normalized_series_name(split_caption(cap).0)`。
    ///
    /// 只测内层 `normalized_series_name` 会漏掉本档：BUG-152 的单测直接调内层时是绿的，
    /// 而生产链入口 `split_caption` 先把整行清空 → 剧名在**入口处**就没了。
    /// 这里用真实库首行做输入，断言**最终剧名非空且不含集号**。
    #[test]
    fn series_name_survives_the_real_caption_chain() {
        // 真实库首行（前 15 条样本中的典型形态）+ 集号写法
        let real_first_lines = [
            "#周也",
            "#18岁太奶奶驾到重整家族荣耀 #李柯以 #杨姝音 #孟娜",
            "#大厨小婿 #陈姝君 #朱容君 #景漫",
            "#我的女友景甜 #景甜",
            "#存在感零",
            "#存在感零 #杨幂 #赵今麦",
            "#第七次心跳 #马芯妤 #张宸予 #国书瑄",
            "#张婧仪",
            "#古力娜扎",
            "#赵丽颖",
            "#朱珠",
            "#张嘉倪",
            "#神雕侠侣 #刘亦菲",
            "#闯关东 #宋佳 #牛莉 #黄小蕾",
            "#陈都灵",
            "#ai成人短剧 #AI短剧 #ai成人 #神墓 #黑丝",
        ];
        for line in real_first_lines {
            let (title, _) = split_caption(line);
            let name = crate::routes::normalized_series_name(&title.unwrap_or_default());
            assert!(
                !name.trim().is_empty(),
                "series name must not be lost on the production chain (input={line:?})"
            );
        }

        // 带集号的真实形态：剧名留下、集号剥掉
        let (t, _) = split_caption("#神雕侠侣 #刘亦菲");
        assert_eq!(
            crate::routes::normalized_series_name(&t.unwrap_or_default()),
            "#神雕侠侣"
        );
        let (t2, _) = split_caption("💥 母子系列【艳母献身记】 EP6 预览 #艳母献身记");
        assert_eq!(
            crate::routes::normalized_series_name(&t2.unwrap_or_default()),
            "💥 母子系列【艳母献身记】"
        );
    }

    /// BUG-044 回归修复（2026-10-15）：图片**不能**成为分集，也**不能**成为播放源。
    ///
    /// 第 4 轮曾以「剧集是通用归档容器」为由放行 photo 分集，用户随即裁定那是
    /// 基础逻辑错误（下载的图片与视频混用「集」）。本断言把两个方向都锁死：
    /// 直接 INSERT 被触发器拒；播放源同样只收 video。
    #[tokio::test]
    async fn photo_cannot_be_episode_nor_source() {
        let s = Store::open(tmp_db("photo_episode")).await.unwrap();
        let photo = s
            .upsert_media_item("tg", "1:1", "cover", "photo", None, None, None, None)
            .await
            .unwrap();
        let video = s
            .upsert_media_item("tg", "1:2", "clip", "video", None, None, None, None)
            .await
            .unwrap();
        let sid = s
            .create_series("graph JarXC", None, "series", None, Some("tg:group:1:9"))
            .await
            .unwrap();

        // 图片入剧集：必须被触发器拒绝（绕过路由层的直插同样守得住）。
        assert!(
            s.append_episodes(sid, 1, &[photo]).await.is_err(),
            "photo must never become an episode"
        );
        assert_eq!(s.append_episodes(sid, 1, &[video]).await.unwrap(), 1);

        // 播放源只收 video：图片作为 source 必须被拒。
        let hit = s
            .conn
            .execute(
                "INSERT INTO media_episode_source (series_id, episode_id, item_id, is_primary)
                 SELECT ?1, id, ?2, 1 FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, photo],
            )
            .await;
        assert!(hit.is_err(), "图片不得成为播放源");

        let n = s
            .row_opt("SELECT COUNT(*) FROM media_episode WHERE series_id = ?1", params![sid])
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap();
        assert_eq!(n, 1, "该剧只有视频那一个分集");
    }

    // ───────────── 条目文案：标题 / 介绍（「剧集正确、视频错误」的修） ─────────────

    /// 造一个「升级库」：`media_item` 是加 `description` 之前的结构（或已加列但行里没值），
    /// 且 `title` 存的是当年的**整段 caption** —— 这正是用户库里的样子。
    async fn seed_legacy_item(path: &Path, title: &str, description: Option<&str>) -> i64 {
        let conn = libsql::Builder::new_local(path)
            .build()
            .await
            .unwrap()
            .connect()
            .unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE media_item (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                source      TEXT NOT NULL,
                ref         TEXT NOT NULL,
                title       TEXT NOT NULL,
                kind        TEXT NOT NULL,
                file_path   TEXT,
                poster      TEXT,
                size        INTEGER,
                duration    INTEGER,
                width       INTEGER,
                height      INTEGER,
                added_at    INTEGER NOT NULL,
                description TEXT,
                UNIQUE(source, ref)
            );
            "#,
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO media_item (source, ref, title, kind, added_at, description)
             VALUES ('tg', '100:7', ?1, 'video', 1, ?2)",
            params![title, description],
        )
        .await
        .unwrap();
        conn.last_insert_rowid()
    }

    /// **旧库→新代码**迁移：历史行里 `title` 是整段 caption（标题行 + 正文 + 标签行），
    /// 升级后必须切成「标题 + 介绍」两栏。
    ///
    /// 为什么必须测：写入路径的修复（`import_cached_file` 等）**只救新数据**，而用户看到的
    /// 是老行 —— 剧集详情页标题干净、介绍完整，点开同一条视频却是一整坨原文。
    /// 数据不修，代码改得再对也看不见。
    #[tokio::test]
    async fn upgrade_splits_legacy_blob_title_into_title_and_description() {
        let path = tmp_db("legacy_blob_title");
        let id = seed_legacy_item(
            &path,
            "《某剧》EP1 原档\n剧情简介：\n她披着最乖巧温顺的皮。\n标签： #短剧 #推荐",
            None,
        )
        .await;

        let s = Store::open(&path).await.unwrap();
        let it = s.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(it.title, "《某剧》EP1 原档", "标题只留首行");
        assert_eq!(
            it.description.as_deref(),
            Some("剧情简介：\n她披着最乖巧温顺的皮。\n标签： #短剧 #推荐"),
            "正文进介绍位（与剧集 description 同一把尺子）"
        );
    }

    /// 迁移的两条保守规则：**标题只重切整段行、介绍只补空位**。
    /// 用户手改过的标题与写过的介绍一律不得被覆盖。
    #[tokio::test]
    async fn backfill_never_clobbers_edited_title_or_description() {
        let path = tmp_db("backfill_conservative");
        // title 已是干净标题（用户可能改过），description 是用户写的
        let id = seed_legacy_item(&path, "用户改过的标题", Some("用户写的介绍")).await;
        // 另一行：整段 title + 用户自己写的介绍 —— 标题要重切，介绍要保留
        let blob_id = {
            let conn = libsql::Builder::new_local(&path)
                .build()
                .await
                .unwrap()
                .connect()
                .unwrap();
            conn.execute(
                "INSERT INTO media_item (source, ref, title, kind, added_at, description)
                 VALUES ('tg', '100:8', '原标题\n原正文', 'video', 2, '用户自己写的介绍')",
                (),
            )
            .await
            .unwrap();
            conn.last_insert_rowid()
        };

        let s = Store::open(&path).await.unwrap();
        let a = s.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(a.title, "用户改过的标题", "已切干净的标题不得被动");
        assert_eq!(a.description.as_deref(), Some("用户写的介绍"), "已有介绍不得被覆盖");
        let b = s.get_media_item(blob_id).await.unwrap().unwrap();
        assert_eq!(b.title, "原标题");
        assert_eq!(
            b.description.as_deref(),
            Some("用户自己写的介绍"),
            "标题重切，但用户写的介绍仍然优先"
        );
    }

    /// 回填是**一次性**的：用户主动清空介绍后，重启不得把它填回来
    /// （否则「我不要这段介绍」成为无法表达的意图）。
    #[tokio::test]
    async fn backfill_runs_once_so_cleared_description_stays_cleared() {
        let path = tmp_db("backfill_once");
        let id = seed_legacy_item(&path, "标题\n正文", None).await;

        let s = Store::open(&path).await.unwrap();
        assert!(s.get_media_item(id).await.unwrap().unwrap().description.is_some());
        // 显式清空（nullable 契约：Some(None) = 置空）
        s.update_media_item(
            id,
            &ItemPatch {
                description: Some(None),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        drop(s);

        let s2 = Store::open(&path).await.unwrap();
        assert!(
            s2.get_media_item(id).await.unwrap().unwrap().description.is_none(),
            "清空过的介绍不得被迁移重新填回"
        );
    }

    /// 造一个「BUG-281 之前」的存量库：一个相册组入库成 1 剧集 + N 分集，
    /// 只有带 caption 的那条分集有介绍（实测 149 个分集仅 31 个有的原病），
    /// 剧集级介绍却有值。返回 `([a1, a2, a3], b1)` 的条目 id
    /// （a* 属剧集 A：a1/a3 介绍 NULL、a2 用户写的；b1 属介绍为空的剧集 B）。
    async fn seed_bug281_legacy_episodes(path: &Path) -> ([i64; 3], i64) {
        let conn = libsql::Builder::new_local(path)
            .build()
            .await
            .unwrap()
            .connect()
            .unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE media_item (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                source      TEXT NOT NULL,
                ref         TEXT NOT NULL,
                title       TEXT NOT NULL,
                kind        TEXT NOT NULL,
                file_path   TEXT,
                poster      TEXT,
                size        INTEGER,
                duration    INTEGER,
                width       INTEGER,
                height      INTEGER,
                added_at    INTEGER NOT NULL,
                description TEXT,
                UNIQUE(source, ref)
            );
            CREATE TABLE media_series (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                title       TEXT NOT NULL,
                description TEXT,
                kind        TEXT NOT NULL DEFAULT 'series',
                poster      TEXT,
                year        INTEGER,
                source_key  TEXT,
                created_at  INTEGER NOT NULL,
                updated_at  INTEGER NOT NULL
            );
            CREATE TABLE media_episode (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                series_id            INTEGER NOT NULL,
                item_id              INTEGER NOT NULL,
                season               INTEGER NOT NULL DEFAULT 1,
                episode_no           INTEGER NOT NULL DEFAULT 1,
                title                TEXT,
                description          TEXT,
                origin_series_title  TEXT,
                origin_episode_no    INTEGER,
                episode_no_end       INTEGER,
                UNIQUE(series_id, season, episode_no)
            );
            "#,
        )
        .await
        .unwrap();
        // 剧集 A：组级介绍有值（BUG-152 的 first_caption 正文）。
        conn.execute(
            "INSERT INTO media_series (title, description, kind, source_key, created_at, updated_at)
             VALUES ('温柔的妈妈被我弄哭了', '她披着最乖巧温顺的皮。', 'series', 'tg:group:-100:3373', 1, 1)",
            (),
        )
        .await
        .unwrap();
        let series_a = conn.last_insert_rowid();
        // 剧集 B：剧集级介绍为空 ⇒ 其分集没有可继承的来源。
        conn.execute(
            "INSERT INTO media_series (title, description, kind, source_key, created_at, updated_at)
             VALUES ('另一部', NULL, 'series', 'tg:group:-100:9999', 1, 1)",
            (),
        )
        .await
        .unwrap();
        let series_b = conn.last_insert_rowid();
        let mut items = [0i64; 3];
        // a1 / a3：介绍为 NULL（自己的 caption 没有正文 —— 相册组的常态）。
        // a2：用户写过的介绍（不得被覆盖）。
        for (idx, desc) in [(1i64, None), (2, Some("用户写的介绍")), (3, None)] {
            conn.execute(
                "INSERT INTO media_item (source, ref, title, kind, added_at, description)
                 VALUES ('tg', ?1, '', 'video', 1, ?2)",
                libsql::params![format!("-100:{idx}"), desc],
            )
            .await
            .unwrap();
            let item = conn.last_insert_rowid();
            items[(idx - 1) as usize] = item;
            conn.execute(
                "INSERT INTO media_episode (series_id, item_id, season, episode_no) VALUES (?1, ?2, 1, ?3)",
                libsql::params![series_a, item, idx],
            )
            .await
            .unwrap();
        }
        conn.execute(
            "INSERT INTO media_item (source, ref, title, kind, added_at, description)
             VALUES ('tg', '-100:4', '', 'video', 1, NULL)",
            (),
        )
        .await
        .unwrap();
        let b1 = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO media_episode (series_id, item_id, season, episode_no) VALUES (?1, ?2, 1, 1)",
            libsql::params![series_b, b1],
        )
        .await
        .unwrap();
        (items, b1)
    }

    /// BUG-281 判据 3（**可证伪**）：存量分集介绍回填 —— 只补「介绍为空 + 所属
    /// 剧集有介绍」的格子；用户写过的、剧集没介绍的一律不补；且只跑一次
    /// （清空过的不会被填回，与 `backfill_runs_once_so_cleared_description_stays_cleared`
    /// 同一契约）。
    ///
    /// 反向证伪：把 `backfill_episode_desc_inherit` 的 UPDATE 去掉（回填空转）
    /// ⇒ a1/a3 的介绍保持 NULL ⇒ 本断言 FAIL（实测 118/149 分集全空的原病）。
    #[tokio::test]
    async fn backfill_episode_desc_inherit_fills_only_eligible_empty_slots_bug281() {
        let path = tmp_db("bug281_episode_desc_inherit");
        let ([a1, a2, a3], b1) = seed_bug281_legacy_episodes(&path).await;

        let s = Store::open(&path).await.unwrap();
        assert_eq!(
            s.get_media_item(a1).await.unwrap().unwrap().description.as_deref(),
            Some("她披着最乖巧温顺的皮。"),
            "介绍为空 + 剧集有介绍 ⇒ 继承剧集介绍"
        );
        assert_eq!(
            s.get_media_item(a3).await.unwrap().unwrap().description.as_deref(),
            Some("她披着最乖巧温顺的皮。"),
            "同组另一条空介绍分集同样继承"
        );
        assert_eq!(
            s.get_media_item(a2).await.unwrap().unwrap().description.as_deref(),
            Some("用户写的介绍"),
            "用户写过的介绍不得被覆盖（BUG-054）"
        );
        assert_eq!(
            s.get_media_item(b1).await.unwrap().unwrap().description,
            None,
            "剧集级介绍为空 ⇒ 无可继承的来源，不得编造（BUG-281 判据 5）"
        );

        // 一次性：回填后用户显式清空，重启不得填回。
        s.update_media_item(
            a1,
            &ItemPatch {
                description: Some(None),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        drop(s);

        let s2 = Store::open(&path).await.unwrap();
        assert!(
            s2.get_media_item(a1).await.unwrap().unwrap().description.is_none(),
            "标记键收口：第二次启动不得把清空过的介绍填回"
        );
        assert_eq!(
            s2.get_media_item(a3).await.unwrap().unwrap().description.as_deref(),
            Some("她披着最乖巧温顺的皮。"),
            "没被清空的那条保持回填值"
        );
    }

    /// 条目介绍：写入 → 读回 → 重新入库保留旧值 → 显式清空。与剧集介绍同一契约。
    #[tokio::test]
    async fn item_description_roundtrip_and_clear() {
        let s = Store::open(&tmp_db("item_desc")).await.unwrap();
        let id = s
            .upsert_media_item("tg", "1:1", "标题", "video", None, None, None, Some("介绍"))
            .await
            .unwrap();
        assert_eq!(
            s.get_media_item(id).await.unwrap().unwrap().description.as_deref(),
            Some("介绍")
        );
        // 重新入库没带介绍：旧值保留（与 title 的 COALESCE 语义一致）
        let id2 = s
            .upsert_media_item("tg", "1:1", "标题2", "video", None, None, None, None)
            .await
            .unwrap();
        assert_eq!(id, id2, "同 (source,ref) 幂等");
        let it = s.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(it.title, "标题2");
        assert_eq!(it.description.as_deref(), Some("介绍"));
        // 显式清空
        s.update_media_item(
            id,
            &ItemPatch {
                description: Some(None),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(s.get_media_item(id).await.unwrap().unwrap().description.is_none());
    }

    /// 空标题**不可表达**：PATCH 空/纯空白标题不得把标题抹成空串。
    ///
    /// 缺陷原形：`update_media_item` 直接 `patch.title.unwrap_or(existing.title)`，
    /// 于是 `{"title": ""}` 会把标题写成空串 —— 条目在一墙内容里变成认不出的卡。
    /// 介绍的空值语义相反（空 = 显式清空），两者不能共用一条规则。
    #[tokio::test]
    async fn empty_title_patch_keeps_previous_title() {
        let s = Store::open(&tmp_db("empty_title")).await.unwrap();
        let id = s
            .upsert_media_item("tg", "1:1", "原标题", "video", None, None, None, None)
            .await
            .unwrap();
        for bad in ["", "   ", "\n\t"] {
            s.update_media_item(
                id,
                &ItemPatch {
                    title: Some(bad.to_string()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            assert_eq!(
                s.get_media_item(id).await.unwrap().unwrap().title,
                "原标题",
                "空标题（{bad:?}）不得写入"
            );
        }
        // 正常改名照旧生效；标题旁的空格按原样保留（不替用户决定裁剪）
        s.update_media_item(
            id,
            &ItemPatch {
                title: Some("新标题".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(s.get_media_item(id).await.unwrap().unwrap().title, "新标题");
    }

    /// 「删除所选」只删勾中的那几条：活跃任务先停 worker 再删行，其余记录原样保留。
    #[tokio::test]
    async fn delete_cache_tasks_by_ids_removes_only_selected() {
        let s = Store::open(&tmp_db("del_task_ids")).await.unwrap();
        let mk = |key: &str, msg: i64| {
            let s = &s;
            let key = key.to_string();
            async move {
                // BUG-220：消息号随任务变 —— 写死会让入队去重（按消息重叠）把三条合并成一条。
                s.enqueue_cache_task(1, None, &key, &[msg], "D:/tmp")
                    .await
                    .unwrap()
                    .unwrap()
                    .0
                    .id
            }
        };
        let (a, b, c) = (mk("k1", 1).await, mk("k2", 2).await, mk("k3", 3).await);
        // 让 b 处于活跃态：挑中它是为了验证「先 cancelled 再删行」
        s.mark_cache_task_running(b).await.unwrap();

        let removed = s.delete_cache_tasks_by_ids(&[a, b]).await.unwrap();
        assert_eq!(removed, 2);
        assert!(s.get_cache_task(a).await.unwrap().is_none());
        assert!(s.get_cache_task(b).await.unwrap().is_none());
        assert!(s.get_cache_task(c).await.unwrap().is_some(), "未勾选的记录必须保留");

        // 空集合：不动任何东西（避免前端误发空选择就把记录清空）
        assert_eq!(s.delete_cache_tasks_by_ids(&[]).await.unwrap(), 0);
        assert!(s.get_cache_task(c).await.unwrap().is_some());
    }

    /// **内容文案单一真源**：分集 PATCH 改标题/介绍必须落到**条目**上，
    /// 且剧集详情读回来的就是条目那份（不是分集行里的第二份副本）。
    ///
    /// 缺陷原形（用户报「剧集里面视频标题无法修改、介绍没填充进视频」）：
    /// `media_episode` 与 `media_item` 各有一套 title/description，
    /// 编辑面板写分集、卡片编辑写条目 —— 同一个视频于是有两个名字、两份介绍，
    /// 剧集页与播放页读的还不是同一列。
    #[tokio::test]
    async fn episode_edit_writes_through_to_item() {
        let s = Store::open(tmp_db("ep_write_through")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let iid = s
            .upsert_media_item(
                "local",
                "D:/x/a.mp4",
                "原标题",
                "video",
                None,
                None,
                None,
                Some("原介绍"),
            )
            .await
            .unwrap();
        let ep = s.add_episode(sid, iid, 1, 1).await.unwrap();

        // 1) 分集 PATCH：标题 + 介绍一起改（前端分集编辑面板正是这样发的）
        let edit = EpisodeEdit {
            title: Some(Some("新标题".to_string())),
            description: Some(Some("新介绍".to_string())),
            episode_no: Some(4),
            ..Default::default()
        };
        assert!(s.update_episode(ep, &edit).await.unwrap());

        // 2) 条目侧真的变了（而不是只写了个分集副本）
        let item = s.get_media_item(iid).await.unwrap().unwrap();
        assert_eq!(item.title, "新标题", "分集改名必须写穿到条目");
        assert_eq!(item.description.as_deref(), Some("新介绍"));

        // 3) 剧集详情读到的就是条目那份，逐字相等
        let det = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(det.episodes[0].title.as_deref(), Some("新标题"));
        assert_eq!(det.episodes[0].description.as_deref(), Some("新介绍"));
        assert_eq!(det.episodes[0].episode_no, 4, "槽位仍然生效");

        // 4) 分集行上**没有**第二份副本（「分歧状态」在数据上不可表达）
        let dup = scalar_i64(
            &s.conn,
            &format!(
                "SELECT COUNT(*) FROM media_episode
                  WHERE id = {ep} AND (title IS NOT NULL OR description IS NOT NULL)"
            ),
        )
        .await;
        assert_eq!(dup, 0, "分集行不得再持有 title/description 副本");
    }

    /// 反向：改**条目**（媒体库卡片编辑）后，剧集详情读到的标题/介绍同步跟着变。
    ///
    /// 「剧集和视频应该是一致的」在数据上是双向的：不是让两边各自维护、
    /// 而是两边本来就是同一个字段。
    #[tokio::test]
    async fn item_rename_shows_in_series_detail() {
        let s = Store::open(tmp_db("item_rename")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let iid = s
            .upsert_media_item("local", "D:/x/b.mp4", "旧名", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode(sid, iid, 1, 1).await.unwrap();

        let patch = ItemPatch {
            title: Some("卡片改的名".to_string()),
            description: Some(Some("卡片填的介绍".to_string())),
            ..Default::default()
        };
        assert!(s.update_media_item(iid, &patch).await.unwrap());

        let det = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(det.episodes[0].title.as_deref(), Some("卡片改的名"));
        assert_eq!(det.episodes[0].description.as_deref(), Some("卡片填的介绍"));
    }

    /// 分集 PATCH 的空值语义：标题与介绍**同一套双层契约**
    /// —— 缺省 = 不改；`null` / 纯空白 = 显式清空。
    ///
    /// 旧裁定（BUG-069）是「标题空 = 不改，空标题不可表达」，与介绍的「空 = 清空」
    /// 是两套语义，也正是「改了一边另一边不动」的来源。BUG-200 用户裁定
    /// 「集可以没有标题 —— 剧集已经有名称了」之后，标题的清空改为**可表达**，
    /// 两条字段语义归一。本用例把「缺省 / 纯空白 / `null`」三种情形分别钉死，
    /// 防止再退化回「点了保存但没变」。
    #[tokio::test]
    async fn episode_edit_empty_values_match_item_semantics() {
        let s = Store::open(tmp_db("ep_empty")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let iid = s
            .upsert_media_item("local", "D:/x/c.mp4", "名字", "video", None, None, None, Some("介绍"))
            .await
            .unwrap();
        let ep = s.add_episode(sid, iid, 1, 1).await.unwrap();

        // 1) 标题**缺省** = 不改；介绍 `null` = 显式清空
        let edit = EpisodeEdit {
            title: None,
            description: Some(None),
            ..Default::default()
        };
        assert!(s.update_episode(ep, &edit).await.unwrap());
        let item = s.get_media_item(iid).await.unwrap().unwrap();
        assert_eq!(item.title, "名字", "标题缺省必须保持原值（省略字段 = 不改）");
        assert_eq!(item.description, None, "空介绍 = 显式清空");

        // 2) 纯空白 = **真的清空**（旧语义是「不改」，BUG-200 起可表达）
        let edit = EpisodeEdit {
            title: Some(Some("   ".to_string())),
            ..Default::default()
        };
        assert!(s.update_episode(ep, &edit).await.unwrap());
        let item = s.get_media_item(iid).await.unwrap().unwrap();
        assert_eq!(item.title, "", "纯空白标题必须真的清空，不是「不改」");

        // 3) `null` 同样清空。先经条目 PATCH 恢复非空 —— 否则上一步已是空串，
        //    断言会平凡成立、失去意义。
        s.update_media_item(
            iid,
            &ItemPatch {
                title: Some("名字2".to_string()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let edit = EpisodeEdit {
            title: Some(None),
            ..Default::default()
        };
        assert!(s.update_episode(ep, &edit).await.unwrap());
        let item = s.get_media_item(iid).await.unwrap().unwrap();
        assert_eq!(item.title, "", "标题 null = 真的清空，不是「不改」");
    }

    /// **旧库→新代码**迁移：分集行上的内容文案并入条目，且死列被腾空。
    ///
    /// 迁移是**一次性**的（标记键收口）：否则用户主动清空的介绍会在每次启动时被填回来。
    #[tokio::test]
    async fn legacy_episode_text_collapses_into_item() {
        let path = tmp_db("ep_collapse");
        // 1) 造一个「分集行里有文案」的旧库：条目介绍为空、分集有介绍
        {
            let conn = libsql::Builder::new_local(&path).build().await.unwrap().connect().unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE media_item (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, ref TEXT NOT NULL,
                    title TEXT NOT NULL, kind TEXT NOT NULL, file_path TEXT, poster TEXT,
                    size INTEGER, duration INTEGER, width INTEGER, height INTEGER,
                    added_at INTEGER NOT NULL, description TEXT, UNIQUE(source, ref)
                );
                CREATE TABLE media_series (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
                    kind TEXT NOT NULL DEFAULT 'series', poster TEXT, year INTEGER,
                    source_key TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE TABLE media_episode (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, series_id INTEGER NOT NULL,
                    item_id INTEGER NOT NULL, season INTEGER NOT NULL DEFAULT 1,
                    episode_no INTEGER NOT NULL DEFAULT 1, title TEXT, description TEXT,
                    UNIQUE(series_id, season, episode_no)
                );
                INSERT INTO media_item (source, ref, title, kind, added_at, description)
                    VALUES ('local', 'D:/x/legacy.mp4', '旧标题', 'video', 1, NULL);
                INSERT INTO media_series (title, kind, created_at, updated_at)
                    VALUES ('旧剧', 'series', 1, 1);
                INSERT INTO media_episode (series_id, item_id, season, episode_no, title, description)
                    VALUES (1, 1, 1, 1, '分集上的标题', '分集上的介绍');
                "#,
            )
            .await
            .unwrap();
        }

        // 2) 新代码打开 = 触发迁移
        let s = Store::open(&path).await.unwrap();
        let item = s.get_media_item(1).await.unwrap().unwrap();
        assert_eq!(item.title, "旧标题", "条目已有标题时不被分集快照覆盖");
        assert_eq!(
            item.description.as_deref(),
            Some("分集上的介绍"),
            "条目介绍为空时必须从分集补上（用户报的「介绍没填充进视频」）"
        );
        let left = scalar_i64(
            &s.conn,
            "SELECT COUNT(*) FROM media_episode WHERE title IS NOT NULL OR description IS NOT NULL",
        )
        .await;
        assert_eq!(left, 0, "迁移后分集行不得残留副本");

        // 3) 幂等且不回头：用户清空介绍后重启，不得被重新填回
        let patch = ItemPatch {
            description: Some(None),
            ..Default::default()
        };
        assert!(s.update_media_item(1, &patch).await.unwrap());
        drop(s);
        let s2 = Store::open(&path).await.unwrap();
        let again = s2.get_media_item(1).await.unwrap().unwrap();
        assert_eq!(again.description, None, "一次性迁移不得在下次启动把清空值填回");
    }

    /// 回归（BUG-103 **正修**）：合并必须把源分集挂的备用源**搬进**目标对应分集，
    /// 且不留孤儿行、不占死 `item_id`。
    ///
    /// 场景：源剧集 S 第 1 集主条目 A + 备用源 B；目标 T 第 1 集已有条目 X。
    /// A 与 X 是**同一个文件**（`content_hash` 相同）⇒ 同一集 ⇒ A 降为 T 第 1 集的
    /// 备用源，B 跟着搬过去。合并后应看到：
    ///  1) **A、B 都在目标第 1 集的 `sources` 里**（止血期 B 是凭空消失的）；
    ///  2) **无孤儿行**：`media_episode_source` 左连接 `media_episode` 的悬空行数 = 0；
    ///  3) `attach_episode_source(B)` 幂等返回 `Ok(false)`（B 已在，且不再报 UNIQUE）；
    ///  4) 目标分集数**没有增加**（同一集不续编）。
    #[tokio::test]
    async fn merge_series_carries_alt_sources_without_orphans() {
        // 注意：`tmp_db` 每次调用都会删库，跨重启必须复用同一路径。
        let path = tmp_db("merge_src");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        // 目标先有一集，确保合并后目标可见且分集可定位。
        let t_item = s
            .upsert_media_item("tg", "t:1", "t1", "video", None, None, None, None)
            .await
            .unwrap();
        set_content_hash(&s, t_item, "hash-same-file").await;
        let t_ep = s.add_episode(target, t_item, 1, 1).await.unwrap();

        let a = s
            .upsert_media_item("tg", "s:1", "s1", "video", None, None, None, None)
            .await
            .unwrap();
        // A 与目标第 1 集是**同一个文件** ⇒ 合并会归并为同一集（判据只有 hash）。
        set_content_hash(&s, a, "hash-same-file").await;
        let b = s
            .upsert_media_item("tg", "s:2", "s2", "video", None, None, None, None)
            .await
            .unwrap();
        let s_ep = s.add_episode(source, a, 1, 1).await.unwrap();
        assert!(
            s.attach_episode_source(s_ep, b).await.unwrap(),
            "B 应挂为 S 第 1 集的备用源"
        );

        // 合并前：S 第 1 集恰有 1 个备用源 B。
        let before = s.get_series(source).await.unwrap().unwrap();
        assert_eq!(before.episodes[0].sources.len(), 1, "前置条件：S 第 1 集有备用源");
        assert_eq!(before.episodes[0].sources[0].item_id, b);

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(
            report.added, 0,
            "同槽 ⇒ 同一集，A 不占新集号（续编行为已被 D1=A 取代）"
        );
        assert_eq!(report.merged_same_episode, 1, "A 归并为目标第 1 集的备用源");
        assert_eq!(report.sources_attached, 1);

        // 源剧集及其分集已删除。
        assert!(s.get_series(source).await.unwrap().is_none(), "源剧集应被删除");

        // ── 断言 1：A、B 都在目标第 1 集的备用源里（止血期 B 会消失）──
        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 1, "同一集不续编 —— 目标仍只有 1 条分集");
        let ep = &after.episodes[0];
        assert_eq!(ep.id, t_ep, "目标原分集保留");
        assert_eq!(ep.item_id, t_item, "主条目仍是目标原有的那一条");
        let carried: Vec<i64> = ep.sources.iter().map(|x| x.item_id).collect();
        println!("[正修] 目标第 1 集备用源: {carried:?}");
        assert!(carried.contains(&a), "A 应作为备用源进入目标（BUG-103 判据 1）");
        assert!(carried.contains(&b), "B 应随合并搬进目标（止血期凭空消失）");

        // ── 断言 2：无孤儿行（悬空的 episode_id 计数 = 0）──
        let orphans = scalar_i64(
            &s.conn,
            "SELECT COUNT(*) FROM media_episode_source src
              LEFT JOIN media_episode e ON e.id = src.episode_id
             WHERE e.id IS NULL",
        )
        .await;
        println!("[正修] 悬空备用源行计数: {orphans}");
        assert_eq!(orphans, 0, "合并后不得残留指向已删分集的孤儿备用源行");

        // ── 断言 3：B 已挂在目标分集 ⇒ 再挂是幂等 no-op，且不报 UNIQUE ──
        let r = s.attach_episode_source(t_ep, b).await;
        println!("[正修] attach_episode_source(B→目标分集) = {r:?}");
        assert_eq!(r.unwrap(), false, "B 已在目标分集，重复挂载应为幂等 no-op");

        // ── 跨重启：搬运是持久化的，不是本连接内存态 ──
        drop(s);
        let s2 = Store::open(&path).await.unwrap();
        let still_orphans = scalar_i64(
            &s2.conn,
            "SELECT COUNT(*) FROM media_episode_source src
              LEFT JOIN media_episode e ON e.id = src.episode_id
             WHERE e.id IS NULL",
        )
        .await;
        println!("[正修] 重启后悬空行计数: {still_orphans}");
        assert_eq!(still_orphans, 0, "重启后仍不得有孤儿行");
        let reopened = s2.get_series(target).await.unwrap().unwrap();
        let kept: Vec<i64> = reopened.episodes[0].sources.iter().map(|x| x.item_id).collect();
        assert!(kept.contains(&b), "重启后 B 仍在目标分集备用源里");
    }

    // ─────────────────── BUG-407 / BUG-408：合并的同集归并 ───────────────────

    /// 测试辅助：直接给条目写 `content_hash`（生产路径由 `set_item_bytes` 在字节落地时写，
    /// 这里只造判定所需的事实）。
    async fn set_content_hash(s: &Store, item_id: i64, hash: &str) {
        s.conn
            .execute(
                "UPDATE media_item SET content_hash = ?1 WHERE id = ?2",
                params![hash, item_id],
            )
            .await
            .unwrap();
    }

    /// BUG-407 核心（用户原例）：A 含 1,2,3，B 含 2,3,4 ⇒ 合并后 **1,2,2,3,3,4**
    /// —— 即「同集多源归并、不同集各自保留」，**不是**把 B 整体续编成 4,5,6。
    ///
    /// 前提：B 的第 2、3 集与 A 的第 2、3 集是**同一份文件**（`content_hash` 相同）。
    /// 同集号在这里不是判据 —— 它只是恰好也同集号；判据是 hash 相同
    /// （BUG-702 起同集号在**两侧都有内容**时也成立，见
    /// `merge_series_same_slot_different_content_merges_bug702`）。
    ///
    /// 反向证伪：把同一性判定改成「只按 item_id 去重 + 声明位被占就续编」⇒ B 的第 2、3 集
    /// 会变成第 4、5 集，`episodes.len()` 变 6 ⇒ 本用例 FAIL。
    #[tokio::test]
    async fn merge_series_merges_same_slot_into_multi_source_bug407() {
        let path = tmp_db("bug407_same_slot");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("A", None, "series", None, None).await.unwrap();
        let source = s.create_series("B", None, "series", None, None).await.unwrap();

        // A = 第 1、2、3 集（各有自己的文件）
        let mut a = Vec::new();
        for n in 1..=3 {
            let item = s
                .upsert_media_item("tg", &format!("a:{n}"), &format!("A 第{n}集"), "video", None, None, None, None)
                .await
                .unwrap();
            set_content_hash(&s, item, &format!("hash-a{n}")).await;
            let _ = s.add_episode(target, item, 1, n).await.unwrap();
            a.push(item);
        }
        // B = 第 2、3、4 集：第 2、3 集是 A 那两集的**同一个文件**，第 4 集是新的。
        let mut b = Vec::new();
        for n in 2..=4 {
            let item = s
                .upsert_media_item("tg", &format!("b:{n}"), &format!("B 第{n}集"), "video", None, None, None, None)
                .await
                .unwrap();
            let h = if n <= 3 {
                format!("hash-a{n}") // 与 A 同集同文件
            } else {
                "hash-b4".to_string()
            };
            set_content_hash(&s, item, &h).await;
            let _ = s.add_episode(source, item, 1, n).await.unwrap();
            b.push(item);
        }

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 1, "只有 B 的第 4 集占新集号");
        assert_eq!(report.merged_same_episode, 2, "B 的第 2、3 集归并为同集多源");
        assert_eq!(report.sources_attached, 2);
        assert!(report.skipped.is_empty(), "不得静默跳过任何条目");

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 4, "合并后 4 集，不是 6 集");
        let shape: Vec<(i64, i64, Vec<i64>)> = after
            .episodes
            .iter()
            .map(|e| {
                let mut srcs: Vec<i64> = e.sources.iter().map(|x| x.item_id).collect();
                srcs.sort();
                (e.episode_no, e.item_id, srcs)
            })
            .collect();
        println!("[BUG-407] 合并后 (集号, 主条目, 备用源) = {shape:?}");
        assert_eq!(
            shape,
            vec![
                (1, a[0], vec![]),
                (2, a[1], vec![b[0]]),
                (3, a[2], vec![b[1]]),
                (4, b[2], vec![]),
            ],
            "同集多源：第 2、3 集各两个源，第 1、4 集各自独立"
        );

        // `media_episode_source` 真的有两行（不是只在 view 里拼出来的假象）。
        let rows = scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode_source").await;
        assert_eq!(rows, 2, "两条备用源必须真的落库");
    }

    /// **两侧都没有 hash 也照样按集号归并**（BUG-702，用户 2026-11-02 改判）。
    ///
    /// 用户原话：「**不论 hash 是否相同**，上面问题永远绝对不可能存在 8、9」。
    /// 10-23 的「没有 hash 说明没有文件，两边都是空，不存在合并」约束的是**内容身份**，
    /// 不能拿来推翻集号 —— 两条 EP01 就是同一集，哪怕两边都还没下载。
    ///
    /// 反向证伪：把判据退回「必须两侧都有 hash」⇒ 本用例 FAIL（`episodes.len()` 变 2、
    /// `added` 变 1，正是用户报的 8、9 那种续编）。
    #[tokio::test]
    async fn merge_series_same_slot_without_hash_still_merges_bug702() {
        let path = tmp_db("bug702_no_hash");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("A", None, "series", None, None).await.unwrap();
        let source = s.create_series("B", None, "series", None, None).await.unwrap();

        // 两边都只有「第 1 集」，且都**没有文件**（content_hash 为 NULL）。
        let a1 = s
            .upsert_media_item("tg", "nh:1", "A 第1集", "video", None, None, None, None)
            .await
            .unwrap();
        let b1 = s
            .upsert_media_item("tg", "nh:2", "B 第1集", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(target, a1, 1, 1).await.unwrap();
        let _ = s.add_episode(source, b1, 1, 1).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.merged_same_episode, 1, "同集号 ⇒ 同一集，与 hash 无关");
        assert_eq!(report.added, 0, "不占新集号（绝不出现第 2 集）");

        let after = s.get_series(target).await.unwrap().unwrap();
        let shape: Vec<(i64, i64, usize)> = after
            .episodes
            .iter()
            .map(|e| (e.episode_no, e.item_id, e.sources.len()))
            .collect();
        println!("[BUG-702] 两侧无 hash 合并后 (集号, 主条目, 源数) = {shape:?}");
        assert_eq!(
            shape,
            vec![(1, a1, 1)],
            "一集两源：目标当主源，来源进备用源表"
        );
        assert!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode_source").await == 1,
            "归并必须真的落一行备用源"
        );
    }

    /// BUG-408 判据 3 之一（**BUG-702 起收窄**）：集号不同 + hash 不同 ⇒ 不同集，各自成集。
    ///
    /// 原用例是「同季第 1 集 vs 同季第 1 集、hash 不同 ⇒ 各自成集」，被 BUG-702 改判
    /// （用户 2026-11-02：「1 并入 1，而不是并入 8」）—— 同集号必须归并，见
    /// `merge_series_same_slot_different_content_merges_bug702`。这里保留的是**集号也不同**
    /// 的那一半：两条毫无关系的视频仍必须各自成集。
    #[tokio::test]
    async fn merge_series_hash_conflict_keeps_episodes_apart_bug408() {
        let path = tmp_db("bug408_hash_conflict");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        let x = s
            .upsert_media_item("tg", "x:1", "x", "video", None, None, None, None)
            .await
            .unwrap();
        let y = s
            .upsert_media_item("tg", "y:1", "y", "video", None, None, None, None)
            .await
            .unwrap();
        set_content_hash(&s, x, "hash-aaa").await;
        set_content_hash(&s, y, "hash-bbb").await;

        let _ = s.add_episode(target, x, 1, 1).await.unwrap();
        // 源把它编在第 5 集：集号不同、内容也不同 ⇒ 就是另一集。
        let _ = s.add_episode(source, y, 1, 5).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.merged_same_episode, 0, "集号与内容都不同 ⇒ 不同集，不得归并");
        assert_eq!(report.added, 1, "差异视频各自成集");

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 2, "两集各自保留");
        assert_eq!(after.episodes[0].episode_no, 1);
        assert_eq!(after.episodes[0].item_id, x);
        assert!(after.episodes[0].sources.is_empty(), "不得把差异视频塞成备用源");
        assert_eq!(
            after.episodes[1].episode_no, 5,
            "差异视频落在自己的声明位（第 5 集空着就直接占）"
        );
        assert_eq!(after.episodes[1].item_id, y);
        assert_eq!(
            after.episodes[1].origin_episode_no,
            Some(5),
            "原始集号要留痕（源剧集会被删）"
        );
    }

    /// **BUG-729 整理**：只统一集标题，**永不归并**。
    ///
    /// 用户 2026-11-03：「从来没有任何数据源说明,8,9是错误的. 所以整个整理逻辑
    /// 完全是不符合逻辑的错误实现.」—— 本用例把这条裁定钉成判据。
    ///
    /// 场景照抄活库：剧集「为母则淫」1~7 集，另有两条被合并续编成 8、9 的条目
    /// （`origin_episode_no` = 1 / 2，内容与 E1/E2 **不同**）。
    ///
    /// 反向证伪（这是本用例存在的理由）：只要整理把 8、9 并回 1、2
    /// ⇒ `episodes.len()` 变 7、`sources` 非空 ⇒ FAIL。
    #[tokio::test]
    async fn normalize_series_unifies_titles_and_never_merges() {
        let path = tmp_db("bug729_normalize_no_merge");
        let s = Store::open(&path).await.unwrap();
        let sid = s
            .create_series("为母则淫", None, "series", None, None)
            .await
            .unwrap();
        for n in 1..=7 {
            let item = s
                .upsert_media_item(
                    "tg",
                    &format!("n:{n}"),
                    &format!("为母则淫{n}"),
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            let _ = s.add_episode(sid, item, 1, n).await.unwrap();
        }
        // 两条被合并续编成 8、9 的条目：origin_episode_no 指向 1、2。
        let mut strays = Vec::new();
        for (slot, origin) in [(8_i64, 1_i64), (9, 2)] {
            let item = s
                .upsert_media_item(
                    "tg",
                    &format!("n:stray{origin}"),
                    "为母则淫EP1-2 原档观享",
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            let ep = s.add_episode(sid, item, 1, slot).await.unwrap();
            s.conn
                .execute(
                    "UPDATE media_episode SET origin_episode_no = ?1, origin_series_title = ?2
                      WHERE id = ?3",
                    params![origin, "🌟🔥🔥《为母则淫》", ep],
                )
                .await
                .unwrap();
            strays.push(item);
        }

        // ① 预览：只算计划，一行不写。
        let plan = s.normalize_series(sid, false).await.unwrap();
        assert!(!plan.applied);
        assert!(
            plan.merged.is_empty(),
            "归并能力已删除：`origin_episode_no` 是来源坐标，不是「错编」的证据"
        );
        assert_eq!(plan.titles.len(), 9, "九集标题都要改（含 8、9 两条）");
        let after_preview = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(after_preview.episodes.len(), 9, "预览不得改库");
        assert_eq!(
            after_preview.episodes[0].title.as_deref(),
            Some("为母则淫1"),
            "预览不得改标题"
        );

        // ② 真写：只有标题变，集数与归属一字不动。
        let done = s.normalize_series(sid, true).await.unwrap();
        assert!(done.applied);
        assert!(done.merged.is_empty(), "真写也不得报归并");
        let after = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 9, "9 集就是 9 集 —— 不许收敛成 7 集");
        assert_eq!(
            after.episodes.iter().map(|e| e.episode_no).collect::<Vec<_>>(),
            vec![1, 2, 3, 4, 5, 6, 7, 8, 9]
        );
        assert_eq!(after.episodes[7].item_id, strays[0], "第 8 集仍是自己那条内容");
        assert_eq!(after.episodes[8].item_id, strays[1], "第 9 集仍是自己那条内容");
        assert!(
            after.episodes[0].sources.is_empty(),
            "不得把第 8 集降成第 1 集的备用源（那是数据损失）"
        );
        assert!(
            after.episodes[1].sources.is_empty(),
            "不得把第 9 集降成第 2 集的备用源（那是数据损失）"
        );
        assert_eq!(
            after.episodes[0].title.as_deref(),
            Some("为母则淫 EP01"),
            "标题统一为「剧名 EPnn」"
        );
        assert_eq!(after.episodes[6].title.as_deref(), Some("为母则淫 EP07"));
        assert_eq!(after.episodes[8].title.as_deref(), Some("为母则淫 EP09"));

        // ③ 幂等：再来一次，计划必须为空。
        let again = s.normalize_series(sid, true).await.unwrap();
        assert!(again.merged.is_empty(), "第二次不得报归并");
        assert!(again.titles.is_empty(), "第二次不得再报改标题");
        assert!(again.renumber.is_empty(), "第二次不得再报重排");
    }

    /// **BUG-747 集号重排**：槽位号被弄乱（1/2/3 上挂着 EP03/EP01/EP02）时，
    /// 「整理」按内容自证的集号把位置改回来，且**不动字节、不删条目**。
    ///
    /// 反向证伪：若判据放宽成「解析不出就用现有集号排序」，合并来源标题里的
    /// 别的剧的集号会把用户已排好的内容整体推移（见上一条用例 8/9 集的情形）——
    /// 故本用例同时断言「非 1..N 排列时一动不动」。
    #[tokio::test]
    async fn bug747_normalize_renumbers_scrambled_episode_order() {
        let s = Store::open(&tmp_db("bug747_renumber")).await.unwrap();
        let sid = s.create_series("剧", None, "series", None, None).await.unwrap();
        let mut items = Vec::new();
        for (slot, title) in [(1_i64, "剧 EP03"), (2, "剧 EP01"), (3, "剧 EP02")] {
            let it = s
                .upsert_media_item(
                    "local",
                    &format!("D:/x/{slot}.mp4"),
                    title,
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            s.add_episode(sid, it, 1, slot).await.unwrap();
            items.push(it);
        }

        // ① 预览：报 3 条重排，但一行不写。
        let plan = s.normalize_series(sid, false).await.unwrap();
        assert!(!plan.applied);
        assert_eq!(plan.renumber.len(), 3, "三集的号都与内容不符");
        let before = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(before.episodes[0].item_id, items[0], "预览不得改库");

        // ② 真写：按各自真实集号落位（EP01 → 1，EP02 → 2，EP03 → 3）。
        s.normalize_series(sid, true).await.unwrap();
        let after = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(
            after.episodes.iter().map(|e| e.item_id).collect::<Vec<_>>(),
            vec![items[1], items[2], items[0]],
            "第 1 集应是 EP01 那条内容"
        );
        assert_eq!(
            after.episodes.iter().map(|e| e.episode_no).collect::<Vec<_>>(),
            vec![1, 2, 3]
        );

        // ③ 幂等：第二次既不改号也不改标题。
        let again = s.normalize_series(sid, false).await.unwrap();
        assert!(again.renumber.is_empty(), "第二次不得再报重排");
        assert!(again.titles.is_empty(), "第二次不得再报改标题");

        // ④ 反例：集号不构成 1..N 排列（EP05/EP06/EP07）⇒ **不擅自改号**。
        let sid2 = s.create_series("剧二", None, "series", None, None).await.unwrap();
        for (slot, title) in [(1_i64, "剧二 EP05"), (2, "剧二 EP06"), (3, "剧二 EP07")] {
            let it = s
                .upsert_media_item(
                    "local",
                    &format!("D:/y/{slot}.mp4"),
                    title,
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            s.add_episode(sid2, it, 1, slot).await.unwrap();
        }
        let plan2 = s.normalize_series(sid2, false).await.unwrap();
        assert!(
            plan2.renumber.is_empty(),
            "不是 1..N 的排列 ⇒ 无从判断是否错乱，必须保持原样"
        );
    }

    /// **BUG-730 换主图「其他图片」层**：只出图、只出**能显示**的图、并带上归属。
    ///
    /// 用户 2026-11-03 第 2 条：「其他图片显示的应该是其他图片,不是其他集! 显示的是所有图片」。
    ///
    /// 反向证伪（这是本用例存在的理由）：若仍按 `media_item.series_id` 过滤「不是本剧」，
    /// 那个字段对图片恒为 `NULL` ⇒ 本剧的图与无字节的图都会留在候选里 ⇒ 断言 FAIL。
    #[tokio::test]
    async fn cover_pick_candidates_excludes_own_and_byteless_images() {
        let path = tmp_db("bug730_cover_candidates");
        let s = Store::open(&path).await.unwrap();
        let dir = std::env::temp_dir().join(format!("orig_bug730_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("good.png");
        std::fs::write(&good, b"bytes").unwrap();
        let good_path = good.to_string_lossy().to_string();

        // 本剧 A：一集 + 一张挂图（必须**不**出现在「其他图片」里）。
        let a = s.create_series("剧A", None, "series", None, None).await.unwrap();
        let a_video = s
            .upsert_media_item("tg", "a:1", "剧A1", "video", None, None, None, None)
            .await
            .unwrap();
        let a_ep = s.add_episode(a, a_video, 1, 1).await.unwrap();
        let a_img = s
            .upsert_media_item("tg", "a:img", "剧A的图", "photo", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET file_path = ?1 WHERE id = ?2",
                params![good_path.clone(), a_img],
            )
            .await
            .unwrap();
        assert!(s.add_episode_image(a_ep, a_img).await.unwrap());

        // 别的剧 B：一集 + 一张挂图（必须出现，且归属 B 的第 2 集）。
        let b = s.create_series("剧B", None, "series", None, None).await.unwrap();
        let b_video = s
            .upsert_media_item("tg", "b:2", "剧B2", "video", None, None, None, None)
            .await
            .unwrap();
        let b_ep = s.add_episode(b, b_video, 1, 2).await.unwrap();
        let b_img = s
            .upsert_media_item("tg", "b:img", "剧B的图", "photo", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET file_path = ?1 WHERE id = ?2",
                params![good_path.clone(), b_img],
            )
            .await
            .unwrap();
        assert!(s.add_episode_image(b_ep, b_img).await.unwrap());

        // 散图（有字节、没挂任何分集）。
        let loose = s
            .upsert_media_item("tg", "loose:1", "散图标题", "photo", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET file_path = ?1 WHERE id = ?2",
                params![good_path.clone(), loose],
            )
            .await
            .unwrap();

        // 无字节的图（从没落盘）：`/thumb`、`/raw` 都必然 404 ⇒ 选了当封面是一片空白。
        let no_bytes = s
            .upsert_media_item("tg", "nb:1", "没字节的图", "photo", None, None, None, None)
            .await
            .unwrap();

        let cands = s.cover_pick_candidates(a, 300, 0).await.unwrap();
        let ids: Vec<i64> = cands.iter().map(|c| c.item_id).collect();
        assert!(
            !ids.contains(&a_img),
            "本剧自己用过的图不得出现在「其他图片」层（本剧层按集能选到）"
        );
        assert!(
            !ids.contains(&no_bytes),
            "没有字节的图不得出现 —— 它当封面是空白，卡片也永远点不动（用户报的「点击无效」）"
        );
        assert!(ids.contains(&b_img), "别的剧的图必须能选");
        assert!(ids.contains(&loose), "散图必须能选");

        let got_b = cands.iter().find(|c| c.item_id == b_img).unwrap();
        assert_eq!(got_b.owner_series_id, Some(b), "归属必须是**别的剧**，不是本剧");
        assert_eq!(got_b.owner_series_title.as_deref(), Some("剧B"));
        assert_eq!(got_b.owner_episode_no, Some(2), "归属集号来自挂它的那一集");

        let got_l = cands.iter().find(|c| c.item_id == loose).unwrap();
        assert_eq!(got_l.owner_series_id, None, "散图没有归属（界面写「散图」）");
        assert_eq!(got_l.title, "散图标题", "条目标题只作悬浮提示，不当卡片主文案");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// **BUG-960 方案 A（用户 2026-11-16 拍板）**：换图器候选纳入 video，且可写进封面槽位。
    ///
    /// 「选视频 = 取它的帧作封面」：`cover-candidates` 必须返回 video（带 `kind`），
    /// `cover_item_allowed` 必须放行 video（否则写封面 422，`cover_kind` 派生列自动变 video，
    /// 前端据此抽帧而非把视频本体塞 `<img>`）。
    ///
    /// 反向证伪：候选 SQL 若仍是 `kind='photo'`，video 不进候选 ⇒ `ids.contains(&v)` FAIL；
    /// 校验若仍是 `kind=="photo"`，`cover_item_allowed` 对 video 返回 false ⇒ FAIL。
    #[tokio::test]
    async fn cover_candidates_include_video_and_allow_video_cover_bug960() {
        let path = tmp_db("bug960_video_cover");
        let s = Store::open(&path).await.unwrap();
        let dir = std::env::temp_dir().join(format!("orig_bug960_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let blob = dir.join("clip.mp4");
        std::fs::write(&blob, b"fake-video-bytes").unwrap();
        let blob_path = blob.to_string_lossy().to_string();

        let cur = s.create_series("本剧", None, "series", None, None).await.unwrap();
        // 散落的视频条目：有字节、不属于任何分集 ⇒ 必须进候选池，kind='video'。
        let v = s
            .upsert_media_item("tg", "bug960:v", "可作封面的视频", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET file_path = ?1 WHERE id = ?2",
                params![blob_path, v],
            )
            .await
            .unwrap();

        let cands = s.cover_pick_candidates(cur, 300, 0).await.unwrap();
        let got = cands.iter().find(|c| c.item_id == v);
        assert!(got.is_some(), "video 必须进换图器候选池（BUG-960 方案 A）");
        assert_eq!(got.unwrap().kind, "video", "候选必须带 kind=video 供前端选帧图渲染");

        assert!(
            s.cover_item_allowed(cur, v).await.unwrap(),
            "video 必须可写进封面槽位（否则 422，方案 A 无法落地）"
        );

        // 写进集级主图后，详情必须派生 poster_item_kind=video，前端据此抽帧而非 /raw 黑块。
        let cur_video = s
            .upsert_media_item("tg", "bug960:cur", "本剧内容", "video", None, None, None, None)
            .await
            .unwrap();
        let ep = s.add_episode(cur, cur_video, 1, 1).await.unwrap();
        s.conn
            .execute(
                "UPDATE media_episode SET poster_item_id = ?1 WHERE id = ?2",
                params![v, ep],
            )
            .await
            .unwrap();
        let detail = s.get_series(cur).await.unwrap().unwrap();
        let got_ep = detail.episodes.iter().find(|e| e.id == ep).unwrap();
        assert_eq!(
            got_ep.poster_item_kind.as_deref(),
            Some("video"),
            "poster_item_kind 必须派生自主图指向条目的 kind（前端渲染判据）"
        );

        // 不存在 / 非图非视频仍拒绝（不放宽到任意类型）。
        assert!(!s.cover_item_allowed(cur, 9_999_999).await.unwrap(), "不存在的 id 仍拒绝");
        let audio = s
            .upsert_media_item("tg", "bug960:a", "音频", "audio", None, None, None, None)
            .await
            .unwrap();
        assert!(!s.cover_item_allowed(cur, audio).await.unwrap(), "audio 不得当封面");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// **BUG-703 去重清理**：同一集挂多份同内容 ⇒ 收敛成一份；跨集同内容只报告。
    ///
    /// 场景照抄活库实测：剧集「为母则淫」第 7 集挂了 **9 张一模一样**的图
    /// （频道 9 条消息），另一部同名剧同集又是 9 张（收藏 9 条消息）—— 18 次下载、
    /// 17 份冗余。另有「有五个姐姐的我」那种**同一份内容进两部剧**的，必须只报告：
    /// `media_episode.item_id` 全表 UNIQUE，删其中一条等于删掉那部剧的一集。
    ///
    /// 反向证伪：只解挂不删条目 ⇒ `removed_items` 为 0 ⇒ FAIL；
    /// 把保留者也删掉 ⇒ 该集挂图为 0 ⇒ FAIL；不幂等 ⇒ 第二次仍有计划 ⇒ FAIL。
    #[tokio::test]
    async fn dedupe_content_collapses_same_hash_images_on_one_episode_bug703() {
        let path = tmp_db("bug703_dedupe");
        let s = Store::open(&path).await.unwrap();
        let hash = "07ff8e40".repeat(8);

        let mut episodes = Vec::new();
        for tag in ["ch", "fav"] {
            let sid = s
                .create_series("为母则淫", None, "series", None, None)
                .await
                .unwrap();
            let v = s
                .upsert_media_item("tg", &format!("{tag}:v"), "为母则淫第7集", "video", None, None, None, None)
                .await
                .unwrap();
            let ep = s.add_episode(sid, v, 1, 7).await.unwrap();
            for n in 0..9 {
                let p = s
                    .upsert_media_item("tg", &format!("{tag}:p{n}"), "为母则淫", "photo", None, None, None, None)
                    .await
                    .unwrap();
                s.set_item_content_hash(p, &hash).await.unwrap();
                assert!(s.add_episode_image(ep, p).await.unwrap(), "挂图必须成功");
            }
            episodes.push(ep);
        }

        // 跨集同内容：同一份**视频**各自主源不同剧的集（实测 1427@321 / 1992@959）。
        let cross_hash = "00109b57".repeat(8);
        let mut cross_items = Vec::new();
        for (tag, title) in [("x1", "有五个姐姐的我"), ("x2", "有五个姐姐的我")] {
            let sid = s
                .create_series(title, None, "series", None, None)
                .await
                .unwrap();
            let v = s
                .upsert_media_item("tg", &format!("{tag}:v"), title, "video", None, None, None, None)
                .await
                .unwrap();
            s.set_item_content_hash(v, &cross_hash).await.unwrap();
            s.add_episode(sid, v, 1, 1).await.unwrap();
            cross_items.push(v);
        }

        let items_before = scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_item").await;
        let images_before = scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode_image").await;
        assert_eq!(images_before, 18);

        // ① 预览：16 条冗余（每集 8 条），跨集同内容 1 组只报告，一行不写。
        let plan = s.dedupe_content(false).await.unwrap();
        assert!(!plan.applied);
        assert_eq!(plan.actions.len(), 16, "两集各 9 张 ⇒ 各留 1 张、各清 8 张");
        assert_eq!(plan.cross.len(), 1, "跨集同内容只报告，不进动作");
        assert_eq!(plan.cross[0].items.len(), 2);
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode_image").await,
            images_before,
            "预览不得改库"
        );
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_item").await,
            items_before,
            "预览不得删条目"
        );

        // ② 真写。
        let done = s.dedupe_content(true).await.unwrap();
        assert!(done.applied);
        assert_eq!(done.removed_links, 16);
        assert_eq!(done.removed_items, 16, "解挂后无任何引用 ⇒ 条目行一起清");
        for ep in &episodes {
            let left = scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode_image WHERE episode_id = {ep}"),
            )
            .await;
            assert_eq!(left, 1, "每集只剩一份同内容挂图（保留者不能被误删）");
        }
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_item").await,
            items_before - 16
        );
        for v in &cross_items {
            assert_eq!(
                scalar_i64(&s.conn, &format!("SELECT COUNT(*) FROM media_item WHERE id = {v}")).await,
                1,
                "跨集同内容的条目一条都不许删"
            );
        }

        // ③ 幂等：再来一次，计划必须为空。
        let again = s.dedupe_content(true).await.unwrap();
        assert!(again.actions.is_empty(), "第二次不得再报冗余");
        assert_eq!(again.removed_items, 0);
    }

    /// **BUG-702 主用例（用户实测数据）**：目标 1~7 + 源 1~2，两侧内容不同
    /// （`为母则淫` 的原档版 vs 普通版，hash 各不同）⇒ 合并后仍是 **7 集**，
    /// 源的 EP1/EP2 并入目标的 EP1/EP2 成为备用源，**不得续编成 8、9**。
    ///
    /// 反向证伪：把同一性判定退回「只认 hash 相同」⇒ 源的两条被续编成 8、9、
    /// `episodes.len()` 变 9、`added` 变 2 ⇒ 本用例 FAIL（正是用户报的现象）。
    #[tokio::test]
    async fn merge_series_same_slot_different_content_merges_bug702() {
        let path = tmp_db("bug702_same_slot_diff_content");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("为母则淫", None, "series", None, None).await.unwrap();
        let source = s
            .create_series("为母则淫 EP1-2", None, "series", None, None)
            .await
            .unwrap();

        // 目标：1~7，各有自己的文件（hash 各不相同）。
        let mut t = Vec::new();
        for n in 1..=7 {
            let item = s
                .upsert_media_item(
                    "tg",
                    &format!("t:{n}"),
                    &format!("为母则淫{n}"),
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            set_content_hash(&s, item, &format!("hash-t{n}")).await;
            let _ = s.add_episode(target, item, 1, n).await.unwrap();
            t.push(item);
        }
        // 源：1~2，内容**不同**（原档版），hash 与目标那两集都不一样。
        let mut src = Vec::new();
        for n in 1..=2 {
            let item = s
                .upsert_media_item(
                    "tg",
                    &format!("s:{n}"),
                    "为母则淫EP1-2 原档",
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            set_content_hash(&s, item, &format!("hash-s{n}")).await;
            let _ = s.add_episode(source, item, 1, n).await.unwrap();
            src.push(item);
        }

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 0, "同集号一律并入，不占新集号（不得出现 8、9）");
        assert_eq!(report.merged_same_episode, 2, "两条都归并为同集多源");
        assert_eq!(report.sources_attached, 2);
        assert!(report.skipped.is_empty(), "不得静默跳过任何条目");

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 7, "合并后仍是 7 集，不是 9 集");
        assert_eq!(
            after.episodes.iter().map(|e| e.episode_no).collect::<Vec<_>>(),
            vec![1, 2, 3, 4, 5, 6, 7],
            "集号连续、无 8/9"
        );
        assert_eq!(after.episodes[0].item_id, t[0], "目标原条目仍是主源");
        assert_eq!(
            after.episodes[0].sources.iter().map(|x| x.item_id).collect::<Vec<_>>(),
            vec![src[0]],
            "源的 EP1 降为第 1 集的备用源"
        );
        assert_eq!(
            after.episodes[1].sources.iter().map(|x| x.item_id).collect::<Vec<_>>(),
            vec![src[1]],
            "源的 EP2 降为第 2 集的备用源"
        );
        assert_eq!(
            after.episodes[6].sources.len(),
            0,
            "第 7 集没有第二个版本"
        );
    }

    /// **BUG-702 换主**：目标主源没有文件、来源有文件 ⇒ 合并后**来源当主源**。
    ///
    /// 为什么必须换：不换的话这一集显示「待处理」（`bytesPresence` 只看主条目），
    /// 而文件其实已在库里；用户点「缓存」还会按**目标**的 ref 再下一遍 —— 一个缺陷变三个。
    /// 原主条目降为备用源，内容不丢、可切回。
    #[tokio::test]
    async fn merge_series_promotes_the_source_that_has_bytes_bug702() {
        let path = tmp_db("bug702_promote");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("A", None, "series", None, None).await.unwrap();
        let source = s.create_series("B", None, "series", None, None).await.unwrap();

        // 目标 EP1：登记过但**没有文件**（file_path 为空）。
        let a1 = s
            .upsert_media_item("tg", "p:1", "A 第1集", "video", None, None, None, None)
            .await
            .unwrap();
        // 来源 EP1：有文件、有 hash。
        let b1 = s
            .upsert_media_item(
                "tg",
                "p:2",
                "B 第1集",
                "video",
                Some("/lib/b1.mp4"),
                None,
                None,
                None,
            )
            .await
            .unwrap();
        set_content_hash(&s, b1, "hash-b1").await;

        let _ = s.add_episode(target, a1, 1, 1).await.unwrap();
        let _ = s.add_episode(source, b1, 1, 1).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 0, "同集号 ⇒ 不占新集号");
        assert_eq!(report.merged_same_episode, 1);

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 1, "只有一集");
        let ep = &after.episodes[0];
        assert_eq!(ep.episode_no, 1);
        assert_eq!(ep.item_id, b1, "有文件的那一份当主源");
        assert_eq!(
            ep.sources.iter().map(|x| x.item_id).collect::<Vec<_>>(),
            vec![a1],
            "原主条目降为备用源（内容不丢）"
        );
        // 主条目唯一：源剧集里那条分集行必须已经删掉，否则 UNIQUE(item_id) 早炸了。
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE item_id = {b1}")
            )
            .await,
            1,
            "每个条目只允许属一集"
        );
    }

    /// **BUG-702 边界**：同集号但**一侧没有 hash** ⇒ 仍然归并（不再续编）。
    ///
    /// 用户 2026-11-02：「不论 hash 是否相同……永远绝对不可能存在 8、9」。
    /// 一侧没内容只影响「谁当主源」（见换主用例），不影响「是不是同一集」。
    #[tokio::test]
    async fn merge_series_same_slot_one_side_no_hash_still_merges_bug702() {
        let path = tmp_db("bug702_one_side_no_hash");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("A", None, "series", None, None).await.unwrap();
        let source = s.create_series("B", None, "series", None, None).await.unwrap();

        let a1 = s
            .upsert_media_item("tg", "o:1", "A 第1集", "video", None, None, None, None)
            .await
            .unwrap();
        set_content_hash(&s, a1, "hash-only-a1").await;
        let b1 = s
            .upsert_media_item("tg", "o:2", "B 第1集", "video", None, None, None, None)
            .await
            .unwrap();

        let _ = s.add_episode(target, a1, 1, 1).await.unwrap();
        let _ = s.add_episode(source, b1, 1, 1).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.merged_same_episode, 1, "同集号 ⇒ 归并，与 hash 无关");
        assert_eq!(report.added, 0, "不续编（没有第 2 集）");

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(
            after
                .episodes
                .iter()
                .map(|e| (e.episode_no, e.item_id, e.sources.len()))
                .collect::<Vec<_>>(),
            vec![(1, a1, 1)],
            "一集两源：目标有 hash 无文件，来源无 hash 无文件 ⇒ 主源仍是目标的"
        );
    }

    /// BUG-408 判据 3 之二：**hash 相同 ⇒ 同一个视频 ⇒ 同一集**，与集号无关。
    #[tokio::test]
    async fn merge_series_hash_match_merges_across_slots_bug408() {
        let path = tmp_db("bug408_hash_match");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        let x = s
            .upsert_media_item("tg", "x:1", "x", "video", None, None, None, None)
            .await
            .unwrap();
        let y = s
            .upsert_media_item("tg", "y:1", "y", "video", None, None, None, None)
            .await
            .unwrap();
        set_content_hash(&s, x, "same-hash").await;
        set_content_hash(&s, y, "same-hash").await;

        let _ = s.add_episode(target, x, 1, 1).await.unwrap();
        // 源把它编在第 3 集 —— hash 证明是同一个视频，仍应归并回第 1 集。
        let _ = s.add_episode(source, y, 1, 3).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 0, "同一视频不占新集号");
        assert_eq!(report.merged_same_episode, 1);
        assert_eq!(report.sources_attached, 1);

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 1, "同季只剩一集");
        let ep = &after.episodes[0];
        assert_eq!(ep.item_id, x, "目标原条目仍是主源");
        assert_eq!(
            ep.sources.iter().map(|s| s.item_id).collect::<Vec<_>>(),
            vec![y],
            "同一视频的另一个来源降为备用源"
        );
    }

    /// BUG-408 判据 1/2：标题与总介绍取**有值侧**（缺失侧不覆盖有值侧）。
    ///
    /// 「缺失」在库里有两种落法（NULL 与空串），故两个方向都测：
    ///  - 目标空串 / 源有值 ⇒ 取源；
    ///  - 目标有值 / 源空串 ⇒ **保留目标**（用户已设的介绍不被抹掉）。
    #[tokio::test]
    async fn merge_series_metadata_takes_non_empty_side_bug408() {
        let path = tmp_db("bug408_meta");
        let s = Store::open(&path).await.unwrap();
        // 目标：介绍是**空串**（不是 NULL）、无封面、无年份。
        let target = s
            .create_series("目标剧", Some(""), "series", None, None)
            .await
            .unwrap();
        // 源：有介绍、有年份；封面随后直接写（`create_series` 不收 poster）。
        let source = s
            .create_series("源剧", Some("源侧介绍"), "series", Some(2020), None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_series SET poster = '/covers/src.jpg' WHERE id = ?1",
                params![source],
            )
            .await
            .unwrap();

        s.merge_series(target, source).await.unwrap();
        let got = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(got.series.title, "目标剧", "两边都有标题 ⇒ 保留用户选定的目标标题");
        assert_eq!(got.series.description.as_deref(), Some("源侧介绍"), "空串侧不得挡住有值侧");
        assert_eq!(got.series.year, Some(2020), "年份缺失侧继承");
        assert_eq!(got.series.poster.as_deref(), Some("/covers/src.jpg"), "封面缺失侧继承");

        // ── 反方向：目标有介绍 / 源是空串 ⇒ 保留目标 ──
        let t2 = s
            .create_series("T2", Some("目标侧介绍"), "series", Some(1999), None)
            .await
            .unwrap();
        let s2 = s.create_series("S2", Some(""), "series", None, None).await.unwrap();
        s.merge_series(t2, s2).await.unwrap();
        let got2 = s.get_series(t2).await.unwrap().unwrap();
        assert_eq!(
            got2.series.description.as_deref(),
            Some("目标侧介绍"),
            "源侧空串绝不能覆盖目标已设的介绍"
        );
        assert_eq!(got2.series.year, Some(1999), "目标年份不被缺失侧抹掉");
    }

    /// BUG-056 核心：合集区间（`episode_no_end`）合并后必须保留，
    /// 且不与下一单集撞位。
    ///
    /// 源 S：第 1 季 3 条
    ///   - item_c（合集） ep_no=1, ep_no_end=2  → 应落「1 集合集，区间 1-2」
    ///   - item_a（单集） ep_no=3                → 应落「第 3 集」
    ///   - item_b（单集） ep_no=4                → 应落「第 4 集」
    ///
    /// 目标 T 为空 —— 声明区间完整空闲，应当**原样保留**（不退化）。
    #[tokio::test]
    async fn merge_series_preserves_episode_no_end_range() {
        let path = tmp_db("merge_range");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        let item_c = s
            .upsert_media_item("tg", "c:1", "c1", "video", None, None, None, None)
            .await
            .unwrap();
        let item_a = s
            .upsert_media_item("tg", "a:1", "a1", "video", None, None, None, None)
            .await
            .unwrap();
        let item_b = s
            .upsert_media_item("tg", "b:1", "b1", "video", None, None, None, None)
            .await
            .unwrap();

        // 关键：合集用 `add_episode_ranged` 落 `episode_no_end=2`
        let _ = s.add_episode_ranged(source, item_c, 1, 1, Some(2)).await.unwrap();
        let _ = s.add_episode(source, item_a, 1, 3).await.unwrap();
        let _ = s.add_episode(source, item_b, 1, 4).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 3, "三条全应搬入目标");
        assert_eq!(report.sources_attached, 0);

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 3, "目标应有 3 条分集（不是 4 条 —— 合集只占 1 行）");

        // 合集区间逐字保留
        let coll = after
            .episodes
            .iter()
            .find(|e| e.item_id == item_c)
            .expect("合集条目应出现在目标");
        assert_eq!(coll.season, 1);
        assert_eq!(coll.episode_no, 1, "合集区间起点保留");
        assert_eq!(coll.episode_no_end, Some(2), "合集区间终点保留");

        // 后继单集不撞位 —— 第 3、4 集必须**真的**是 3、4，不能因合集退化为 2
        let a = after
            .episodes
            .iter()
            .find(|e| e.item_id == item_a)
            .expect("item_a 应在目标");
        let b = after
            .episodes
            .iter()
            .find(|e| e.item_id == item_b)
            .expect("item_b 应在目标");
        assert_eq!(a.episode_no, 3, "合集之后第 3 集必须仍是 3（合集不退化）");
        assert_eq!(b.episode_no, 4);
    }

    /// BUG-056 边界：声明区间与目标已有占位冲突时，回退到「最大终点之后」
    /// 的下一空闲位，**保留声明宽度**（合集不会被打成单集）。
    ///
    /// 场景：
    ///   - 目标 T 第 1 季已有 item_x 占 ep_no=1；
    ///   - 源 S 第 1 季有合集 item_y 占 ep_no=1, ep_no_end=2。
    /// 期望：
    ///   - item_y 不抢 item_x 的槽位，回退到 ep_no=2（最大终点 1 + 1），
    ///     区间保留为 2-3（宽度 1，与原 1-2 相同）；
    ///   - report.added = 1（不是 0 —— 续编两集路径）。
    #[tokio::test]
    async fn merge_series_range_conflict_keeps_width_and_falls_back() {
        let path = tmp_db("merge_conflict");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        let item_x = s
            .upsert_media_item("tg", "x:1", "x1", "video", None, None, None, None)
            .await
            .unwrap();
        let item_y = s
            .upsert_media_item("tg", "y:1", "y1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(target, item_x, 1, 1).await.unwrap();
        let _ = s.add_episode_ranged(source, item_y, 1, 1, Some(2)).await.unwrap();

        let report = s.merge_series(target, source).await.unwrap();
        assert_eq!(report.added, 1, "续编两集：合集条目回退到空闲位");
        assert_eq!(report.sources_attached, 0);

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 2);

        // item_x 仍在 ep_no=1（未被打回重排）
        let x = after
            .episodes
            .iter()
            .find(|e| e.item_id == item_x)
            .expect("item_x 应保留原槽位");
        assert_eq!(x.episode_no, 1);

        // item_y 回退到下一个空闲带起点（最大占用 = 1），宽度 1，区间 2-3
        let y = after
            .episodes
            .iter()
            .find(|e| e.item_id == item_y)
            .expect("item_y 应在目标");
        assert_eq!(y.episode_no, 2, "合集回退到 ep_no=2");
        assert_eq!(
            y.episode_no_end,
            Some(3),
            "合集宽度 1-2 → 回退后保留为 2-3（不退化成单集）"
        );

        // 占用集合无重叠断言 —— 不会出现两个语义第 2 集
        let mut occupied: HashSet<i64> = HashSet::new();
        for ep in &after.episodes {
            let end = ep.episode_no_end.unwrap_or(ep.episode_no);
            for n in ep.episode_no..=end {
                assert!(occupied.insert(n), "槽位 {n} 被占两次 —— 区间撞位");
            }
        }
    }

    /// BUG-056 幂等（设计 §验收 4）：同一对剧集重复合并，第二次全部走
    /// `skipped` 且库状态不变。
    #[tokio::test]
    async fn merge_series_idempotent_on_repeat() {
        let path = tmp_db("merge_idem");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let source = s.create_series("S", None, "series", None, None).await.unwrap();

        let item = s
            .upsert_media_item("tg", "i:1", "i1", "video", None, None, None, None)
            .await
            .unwrap();
        assert_eq!(s.add_episode_ranged(source, item, 1, 1, Some(2)).await.unwrap(), 1);

        let r1 = s.merge_series(target, source).await.unwrap();
        assert_eq!(r1.added, 1);
        assert_eq!(r1.skipped.len(), 0);

        // 源剧集第一次合并后已被删除 —— 重复合并是合法的 no-op：
        // 源 SELECT 返回 0 行 → added=0, skipped=[]；库状态不再变化。
        // （不强制报错：「源不存在」语义模糊，且错误会污染上层 UI 反馈。）
        let r2 = s.merge_series(target, source).await.unwrap();
        assert_eq!(
            r2.added, 0,
            "源剧集已删，重复合并应得 added=0（不再是复制条目）"
        );
        assert_eq!(r2.skipped.len(), 0, "无 skipped 项");
        assert_eq!(r2.sources_attached, 0);

        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 1, "重复合并后分集数仍为 1");
        let e = &after.episodes[0];
        assert_eq!(e.item_id, item);
        assert_eq!(e.episode_no, 1);
        assert_eq!(e.episode_no_end, Some(2));
    }

    // ─────────────────── BUG-186：多源批量合并（同一事务）───────────────────

    /// 测试辅助：把某剧集的分集拍成「可比较快照」`(item_id, season, episode_no,
    /// episode_no_end)`（已排序）。用于断言「合并前后逐字未变」—— 比只看错误码更能证明
    /// 「无副作用」。剧集不存在时返回 `None`。
    async fn series_episode_snapshot(
        s: &Store,
        series_id: i64,
    ) -> Option<Vec<(i64, i64, i64, Option<i64>)>> {
        s.get_series(series_id).await.unwrap().map(|v| {
            let mut rows: Vec<(i64, i64, i64, Option<i64>)> = v
                .episodes
                .iter()
                .map(|e| (e.item_id, e.season, e.episode_no, e.episode_no_end))
                .collect();
            rows.sort();
            rows
        })
    }

    /// BUG-186 核心：批量合并 3 个源 —— 目标分集数 = 原有 + 全部源分集数，3 个源全部消失。
    #[tokio::test]
    async fn merge_series_batch_merges_all_sources_and_deletes_them() {
        let path = tmp_db("merge_batch_ok");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();

        // 目标先有 1 集。
        let t_item = s
            .upsert_media_item("tg", "t:1", "t1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(target, t_item, 1, 1).await.unwrap();

        // 3 个源，各 2 集。
        let mut sources = Vec::new();
        for si in 0..3 {
            let src = s
                .create_series(&format!("S{si}"), None, "series", None, None)
                .await
                .unwrap();
            for ei in 0..2 {
                let item = s
                    .upsert_media_item(
                        "tg",
                        &format!("s{si}:{ei}"),
                        &format!("s{si}e{ei}"),
                        "video",
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                    .unwrap();
                // 集号**互不重叠**（S0=2,3 / S1=4,5 / S2=6,7）：本用例守的是
                // 「批量搬移 + 全部源被删」，同集归并由 BUG-407 的专项用例覆盖。
                let no = (si as i64) * 2 + (ei as i64) + 2;
                let _ = s.add_episode(src, item, 1, no).await.unwrap();
            }
            sources.push(src);
        }

        let report = s.merge_series_batch(target, &sources).await.unwrap();
        assert_eq!(report.added, 6, "3 个源 × 2 集 = 6 集应全部搬入目标");
        assert_eq!(report.skipped.len(), 0, "无重复条目，不应有跳过");
        assert_eq!(report.merged_same_episode, 0, "集号不重叠 ⇒ 无同集归并");

        // 目标分集数 = 原有 1 + 6。
        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 7, "目标分集数应为 1 + 6");

        // 3 个源全部消失。
        for src in &sources {
            assert!(
                s.get_series(*src).await.unwrap().is_none(),
                "源剧集 {src} 应被删除"
            );
        }
    }

    /// BUG-186 核心断言：批量里混一个不存在的源 → 报错后**目标与所有源逐字保持原样**。
    ///
    /// 本任务的关键 —— 不只断言错误码，而是断言「**无副作用**」：真比对合并前后目标与
    /// 每个源的完整分集快照，并确认源剧集本身仍然存在。若实现是「循环调单源版」或
    /// 「每源一个事务」，前面的源会被提前提交，本断言必 FAIL。
    #[tokio::test]
    async fn merge_series_batch_rolls_back_entirely_on_missing_source() {
        let path = tmp_db("merge_batch_rollback");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let s1 = s.create_series("S1", None, "series", None, None).await.unwrap();
        let s2 = s.create_series("S2", None, "series", None, None).await.unwrap();

        // 目标 1 集；S1、S2 各 2 集。
        let t_item = s
            .upsert_media_item("tg", "t:1", "t1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(target, t_item, 1, 1).await.unwrap();
        for (si, src) in [s1, s2].into_iter().enumerate() {
            for ei in 0..2 {
                let item = s
                    .upsert_media_item(
                        "tg",
                        &format!("s{si}:{ei}"),
                        "x",
                        "video",
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                    .unwrap();
                let _ = s.add_episode(src, item, 1, ei + 1).await.unwrap();
            }
        }

        // 合并前快照。
        let target_before = series_episode_snapshot(&s, target).await.unwrap();
        let s1_before = series_episode_snapshot(&s, s1).await.unwrap();
        let s2_before = series_episode_snapshot(&s, s2).await.unwrap();
        assert_eq!(target_before.len(), 1, "前置：目标 1 集");
        assert_eq!(s1_before.len(), 2, "前置：S1 2 集");
        assert_eq!(s2_before.len(), 2, "前置：S2 2 集");

        // 混入一个不存在的源（999_999），批量必须整体失败。
        let missing = 999_999_i64;
        assert!(
            s.get_series(missing).await.unwrap().is_none(),
            "前置：该源确实不存在"
        );
        let result = s.merge_series_batch(target, &[s1, s2, missing]).await;
        assert!(result.is_err(), "含不存在的源必须整体失败，实得 {result:?}");

        // ── 无副作用断言（真比对，不只看错误码）──
        let target_after = series_episode_snapshot(&s, target).await.unwrap();
        let s1_after = series_episode_snapshot(&s, s1).await.unwrap();
        let s2_after = series_episode_snapshot(&s, s2).await.unwrap();
        assert_eq!(target_after, target_before, "目标分集必须逐字未变（整体回滚）");
        assert_eq!(s1_after, s1_before, "源 S1 必须逐字未变（其分集未被搬走）");
        assert_eq!(s2_after, s2_before, "源 S2 必须逐字未变（其分集未被搬走）");
        assert!(s.get_series(s1).await.unwrap().is_some(), "S1 剧集必须仍在");
        assert!(s.get_series(s2).await.unwrap().is_some(), "S2 剧集必须仍在");
    }

    /// BUG-186：批量里源含目标自身 → 直接报错且**无副作用**
    /// （纵深防御；路由层已先判 400）。自合并若放行会把目标自身删掉。
    #[tokio::test]
    async fn merge_series_batch_rejects_self_merge_without_side_effect() {
        let path = tmp_db("merge_batch_self");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let src = s.create_series("S", None, "series", None, None).await.unwrap();

        let t_item = s
            .upsert_media_item("tg", "t:1", "t1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(target, t_item, 1, 1).await.unwrap();
        let s_item = s
            .upsert_media_item("tg", "s:1", "s1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(src, s_item, 1, 1).await.unwrap();

        let target_before = series_episode_snapshot(&s, target).await.unwrap();
        let src_before = series_episode_snapshot(&s, src).await.unwrap();

        let result = s.merge_series_batch(target, &[src, target]).await;
        let err = result.expect_err("源含目标必须报错，否则会把目标自身删掉");
        assert!(
            err.to_string().contains("must differ"),
            "错误信息应说明源与目标不得相同，实得: {err}"
        );

        assert_eq!(
            series_episode_snapshot(&s, target).await.unwrap(),
            target_before,
            "自合并被拒后目标必须逐字未变"
        );
        assert_eq!(
            series_episode_snapshot(&s, src).await.unwrap(),
            src_before,
            "自合并被拒后源必须逐字未变"
        );
    }

    /// BUG-186：批量单元素与单源路径等价（源被删、分集被搬）。
    #[tokio::test]
    async fn merge_series_batch_single_element_matches_single_source() {
        let path = tmp_db("merge_batch_single");
        let s = Store::open(&path).await.unwrap();
        let target = s.create_series("T", None, "series", None, None).await.unwrap();
        let src = s.create_series("S", None, "series", None, None).await.unwrap();

        let item = s
            .upsert_media_item("tg", "s:1", "s1", "video", None, None, None, None)
            .await
            .unwrap();
        let _ = s.add_episode(src, item, 1, 1).await.unwrap();

        let report = s.merge_series_batch(target, &[src]).await.unwrap();
        assert_eq!(report.added, 1, "单元素批量应搬入 1 集");
        assert!(s.get_series(src).await.unwrap().is_none(), "源应被删除");
        let after = s.get_series(target).await.unwrap().unwrap();
        assert_eq!(after.episodes.len(), 1);
        assert_eq!(after.episodes[0].item_id, item);
    }

    // ─────────────────── BUG-189：`create_*` 并发取 id 竞态 ───────────────────

    /// BUG-189 回归：并发 `create_series` 必须各自返回**唯一且正确**的 id。
    ///
    /// 缺陷原形：`INSERT` 之后单独 `SELECT last_insert_rowid()` —— 该值是**连接级且不分表**
    /// 的，Store 用单一共享连接，并发交错会返回他人（甚至别的表）的 rowid。实测 16 路并发有
    /// 6 路拿到重复 id；调用方若按回包 id 记录随后 DELETE / 当合并源，就会误删真实数据
    /// （真实剧集 108 即因此被删）。
    ///
    /// 断言三件事：① 回包 id **两两唯一**；② 每个回包 id 都能查到对应行；③ 库中恰好 N 行。
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn create_series_ids_are_unique_under_concurrency() {
        let path = tmp_db("bug189_create_series_concurrency");
        let store = std::sync::Arc::new(Store::open(&path).await.unwrap());
        let n = 16usize;

        // 全部任务在同一 barrier 上对齐后再一起发起，制造真并发（不是错峰串行）。
        let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(n));
        let mut handles = Vec::with_capacity(n);
        for i in 0..n {
            let s = store.clone();
            let b = barrier.clone();
            handles.push(tokio::spawn(async move {
                b.wait().await;
                s.create_series(&format!("C{i}"), None, "series", None, None)
                    .await
                    .unwrap()
            }));
        }
        let mut ids = Vec::with_capacity(n);
        for h in handles {
            ids.push(h.await.unwrap());
        }

        let mut uniq = ids.clone();
        uniq.sort_unstable();
        uniq.dedup();
        assert_eq!(
            uniq.len(),
            ids.len(),
            "并发 create_series 回包 id 必须两两唯一，实得 {ids:?}"
        );
        for id in &ids {
            assert!(
                store.series_exists(*id).await.unwrap(),
                "回包 id {id} 必须能查到对应行"
            );
        }
        assert_eq!(
            store.list_series().await.unwrap().len(),
            n,
            "库中应恰好 N 行（每次调用都真的插入了）"
        );
    }

    /// BUG-259：手动新建/重命名与自动提取 `scan_tags` 共用同一个字符数上限。
    /// 超长名必须显式报错（不得静默截断、不得入库）；边界值本身必须放行，
    /// 这样把 `>` 误写成 `>=` 也会立刻被抓到。
    #[tokio::test]
    async fn create_and_update_tag_reject_overlong_names_bug259() {
        let path = tmp_db("bug259_tag_length");
        let store = Store::open(&path).await.unwrap();
        let too_long = "标".repeat(MAX_TAG_CHARS + 1);
        assert!(
            store.create_tag(&too_long, None).await.is_err(),
            "超长新建必须被拒"
        );
        let ok_id = store.create_tag("正常标签", None).await.unwrap();
        assert!(
            store.update_tag(ok_id, Some(&too_long), None).await.is_err(),
            "超长重命名必须被拒"
        );
        let edge = "标".repeat(MAX_TAG_CHARS);
        assert!(
            store.create_tag(&edge, None).await.is_ok(),
            "恰好到达上限必须放行"
        );
    }

    /// BUG-906：标签名大小写不敏感去重；首次入库的原始大小写保留，查询/改名归一。
    #[tokio::test]
    async fn create_and_update_tag_case_insensitive_bug906() {
        let path = tmp_db("bug906_tag_case_insensitive");
        let store = Store::open(&path).await.unwrap();
        let first = store.create_tag("Ai成人短剧", None).await.unwrap();
        let second = store.create_tag("ai成人短剧", None).await.unwrap();
        assert_eq!(first, second, "大小写变体必须复用同一条标签 id");
        let tags = store.list_tags().await.unwrap();
        assert_eq!(tags.len(), 1, "库中不得出现大小写重复标签");
        assert_eq!(tags[0].name, "Ai成人短剧", "首次入库的原始大小写必须保留");

        let other = store.create_tag("别的标签", None).await.unwrap();
        assert!(
            !store.update_tag(other, Some("AI成人短剧"), None).await.unwrap(),
            "改名命中已有标签的大小写变体必须被拒"
        );
        assert_eq!(store.list_tags().await.unwrap().len(), 2);
        // 自身改名（只改大小写）必须放行，且归一查重不得把自己算成冲突。
        assert!(store.update_tag(first, Some("AI成人短剧"), None).await.unwrap());
        assert_eq!(store.list_tags().await.unwrap().len(), 2);
    }

    /// BUG-189 回归：并发 `create_tag`（**不同名**）必须返回唯一且正确的 id。
    /// （同名并发不属本用例范围：`media_tag.name` UNIQUE，其幂等语义另行处理。）
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn create_tag_ids_are_unique_under_concurrency() {
        let path = tmp_db("bug189_create_tag_concurrency");
        let store = std::sync::Arc::new(Store::open(&path).await.unwrap());
        let n = 16usize;

        let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(n));
        let mut handles = Vec::with_capacity(n);
        for i in 0..n {
            let s = store.clone();
            let b = barrier.clone();
            handles.push(tokio::spawn(async move {
                b.wait().await;
                s.create_tag(&format!("tag{i}"), None).await.unwrap()
            }));
        }
        let mut ids = Vec::with_capacity(n);
        for h in handles {
            ids.push(h.await.unwrap());
        }
        let mut uniq = ids.clone();
        uniq.sort_unstable();
        uniq.dedup();
        assert_eq!(
            uniq.len(),
            ids.len(),
            "并发 create_tag 回包 id 必须两两唯一，实得 {ids:?}"
        );
        assert_eq!(
            store.list_tags().await.unwrap().len(),
            n,
            "库中应恰好 N 个标签"
        );
    }

    // ─────────────────── BUG-132：字节真值判据 ───────────────────

    fn item_with_path(id: i64, path: Option<String>) -> MediaItem {
        MediaItem {
            id,
            source: "tg".into(),
            ref_key: format!("1:{id}"),
            title: "t".into(),
            source_title: None,
            description: None,
            kind: "video".into(),
            // clone：下面 `cache_status` 还要用同一个 path 判字节（唯一派生点）。
            file_path: path.clone(),
            // P2：测试用绝对路径，解析为恒等；统一走 attach_bytes_presence 填充。
            absolute_path: None,
            poster: None,
            size: None,
            duration: None,
            width: None,
            height: None,
            added_at: 0,
            tags: Vec::new(),
            series_id: None,
            series_title: None,
            series_season: None,
            series_episode_no: None,
            series_episode_no_end: None,
            series_episode_count: None,
            content_hash: None,
            // ②c / BUG-845：测试夹具也要带上三列的显式值，不能靠字段缺省蒙混。
            content_type: "main".into(),
            cache_status: derive_cache_status(path.is_some(), true).into(),
            has_watermark: false,
            watermark_verdict: WATERMARK_VERDICT_UNKNOWN,
            // BUG-1043：夹具也要带投递形态三列，与 `media_item_from_row` 同口径。
            delivery_state: derive_delivery_status(path.is_some(), false).0.into(),
            transcode_state: derive_delivery_status(path.is_some(), false).1.into(),
            needs_transcode: derive_delivery_status(path.is_some(), false).2,
            // 构造时的占位值（见 `media_item_from_row` 的注释）
            bytes_presence: BytesPresence::Missing,
            packed_ohc_ids: Vec::new(), // BUG-1208：夹具与出口同口径
        }
    }

    /// BUG-132 的核心：**「数据库说有路径」不等于「磁盘上有字节」**。
    ///
    /// 反向证伪价值：旧判据是 `file_path IS NOT NULL`，它对下面 `gone.mp4`
    /// 这一条会回答「有字节」。若本用例对旧实现也能通过，它就失去了证伪能力 ——
    /// 所以这里**必须**断言「路径非空 + 文件已删」→ `Missing`，而不只是断言空路径。
    #[tokio::test]
    async fn attach_bytes_presence_reports_missing_when_file_gone() {
        let dir = std::env::temp_dir().join(format!("orig_bug132_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("ok.mp4");
        std::fs::write(&ok, b"bytes").unwrap();

        let mut items = vec![
            item_with_path(1, Some(ok.to_string_lossy().to_string())),
            // 路径非空，但磁盘上从来没这个文件 —— 旧判据会说「有」
            item_with_path(2, Some(dir.join("gone.mp4").to_string_lossy().to_string())),
            item_with_path(3, None),
        ];
        // 测试路径全是绝对路径：lib_root 随便给（解析为恒等）。
        attach_bytes_presence(&mut items, &dir).await;

        assert_eq!(items[0].bytes_presence, BytesPresence::Present);
        assert_eq!(
            items[1].bytes_presence,
            BytesPresence::Missing,
            "file_path 非空但磁盘上没有文件 —— 必须判 Missing（旧判据 `IS NOT NULL` 会判成有）"
        );
        assert_eq!(items[2].bytes_presence, BytesPresence::Missing);
    }

    /// 同一条目在文件被**外部删除后**必须翻转结论：
    /// 证明判据读的是磁盘当前状态，而不是建条目时写进库的那一次承诺。
    #[tokio::test]
    async fn attach_bytes_presence_flips_after_external_delete() {
        let dir = std::env::temp_dir().join(format!("orig_bug132_flip_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("later_deleted.mp4");
        std::fs::write(&p, b"bytes").unwrap();

        let mut items = vec![item_with_path(1, Some(p.to_string_lossy().to_string()))];
        attach_bytes_presence(&mut items, &dir).await;
        assert_eq!(items[0].bytes_presence, BytesPresence::Present);

        std::fs::remove_file(&p).unwrap();
        attach_bytes_presence(&mut items, &dir).await;
        assert_eq!(
            items[0].bytes_presence,
            BytesPresence::Missing,
            "文件被外部删除后必须翻转 —— 判据读的是磁盘，不是库里的承诺"
        );
    }

    /// 条目视图（`bytes_presence`）与分集视图（`has_bytes`）必须**同源**：
    /// 两者都由 `probe_cached_bytes` 得出，故对同一路径必须给出一致的「能不能播」。
    #[tokio::test]
    async fn episode_and_item_views_agree_on_bytes() {
        let dir = std::env::temp_dir().join(format!("orig_bug132_agree_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("both.mp4");
        std::fs::write(&p, b"bytes").unwrap();
        let path = p.to_string_lossy().to_string();

        let mut items = vec![item_with_path(1, Some(path.clone()))];
        attach_bytes_presence(&mut items, &dir).await;
        // 分集侧同样的换算（见 `get_series`）：只有 Present 才算 has_bytes
        let episode_has_bytes = probe_cached_bytes(&path).await == BytesPresence::Present;

        assert_eq!(items[0].bytes_presence, BytesPresence::Present);
        assert!(episode_has_bytes);
        assert_eq!(
            items[0].bytes_presence == BytesPresence::Present,
            episode_has_bytes,
            "条目视图与分集视图对同一条内容必须给出一致结论（BUG-132 分叉的直接断言）"
        );
    }

    // ───────────────── 导出完备性校验（byte-ownership P5） ─────────────────

    /// 四类 issue 各造一集 + 一部零问题剧集（「可导出」）：
    ///   - E1 完好：库内相对路径 + 非空文件 + 有简介 + 有 poster → 0 issue；
    ///   - E2 文件指向不存在路径 → bytes；
    ///   - E3 未缓存（file_path NULL）→ bytes；缺简介 → description；缺图 → image；
    ///   - E4 零字节文件 → empty（且挂了图 → 不重复报 image）。
    /// 另断言 `series_ids` 过滤与「全库」两种调用形态。
    #[tokio::test]
    async fn export_readiness_flags_missing_bytes_description_image_and_empty() {
        let path = tmp_db("export_readiness");
        let s = Store::open(&path).await.unwrap();
        // 库根派生自下载根（BUG-323）：把临时下载根钉住，完好集的 file_path
        // 以库根相对形式落在这里。
        let dl = crate::store::fixture_base(&format!("export-dl-{}", std::process::id()));
        let lib_root = pin_download_root(&s, &dl).await;

        let sid_ok = s.create_series("Ready", None, "series", None, None).await.unwrap();
        let sid_bad = s.create_series("Broken", None, "series", None, None).await.unwrap();

        // E1：完好 —— 真实非空文件（相对路径，走 resolve），简介 + poster 齐。
        let good_rel = "chat-1/1-good.mp4";
        std::fs::create_dir_all(lib_root.join("chat-1")).unwrap();
        std::fs::write(lib_root.join("chat-1/1-good.mp4"), b"real bytes").unwrap();
        let i_good = s
            .upsert_media_item(
                "tg", "g:1", "good", "video",
                Some(good_rel), Some(10), Some(60), Some("有介绍"),
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET poster = 'data:image/png;base64,x' WHERE id = ?1",
                params![i_good],
            )
            .await
            .unwrap();
        let _ = s.add_episode(sid_ok, i_good, 1, 1).await.unwrap();

        // E2：file_path 指向不存在的文件 → bytes。
        let i_ghost = s
            .upsert_media_item(
                "tg", "g:2", "ghost", "video",
                Some("chat-1/2-gone.mp4"), Some(10), Some(60), Some("d"),
            )
            .await
            .unwrap();
        let _ = s.add_episode(sid_bad, i_ghost, 1, 1).await.unwrap();

        // E3：未缓存 + 缺简介 + 缺图（一集三类 issue）。
        let i_bare = s
            .upsert_media_item("tg", "g:3", "bare", "video", None, None, Some(60), None)
            .await
            .unwrap();
        let _ = s.add_episode(sid_bad, i_bare, 1, 2).await.unwrap();

        // E4：零字节文件 → empty；挂了集级图 → 不报 image；简介 + poster 有。
        let empty_rel = "chat-1/4-empty.mp4";
        std::fs::write(lib_root.join("chat-1/4-empty.mp4"), b"").unwrap();
        let i_zero = s
            .upsert_media_item(
                "tg", "g:4", "zero", "video",
                Some(empty_rel), Some(0), Some(60), Some("d"),
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET poster = 'data:image/png;base64,y' WHERE id = ?1",
                params![i_zero],
            )
            .await
            .unwrap();
        let ep4 = s.add_episode(sid_bad, i_zero, 1, 3).await.unwrap();
        let img_item = s
            .upsert_media_item("tg", "g:5", "cover", "photo", None, None, None, None)
            .await
            .unwrap();
        s.attach_episode_images(ep4, &[img_item]).await.unwrap();

        // 全库：两部都回，Broken 恰好 5 条 issue（bytes×2 + description + image + empty）。
        let all = s.export_readiness(None).await.unwrap();
        assert_eq!(all.len(), 2, "全库校验必须覆盖两部剧集");
        let ready = all.iter().find(|r| r.title == "Ready").unwrap();
        assert!(ready.issues.is_empty(), "完好剧集必须零 issue（可导出）");
        let broken = all.iter().find(|r| r.title == "Broken").unwrap();
        let kinds: Vec<&str> = broken.issues.iter().map(|i| i.kind).collect();
        assert_eq!(
            kinds.iter().filter(|k| **k == "bytes").count(),
            2,
            "E2 文件不存在 + E3 未缓存 → 两条 bytes"
        );
        assert!(kinds.contains(&"description"), "E3 缺简介");
        assert!(kinds.contains(&"image"), "E3 缺图");
        assert_eq!(kinds.iter().filter(|k| **k == "empty").count(), 1, "E4 零字节");
        // E4 挂了图且 poster 有 → 不报 image；E2/E3 无挂图无 poster（E3 报 image 已覆盖）。
        let ep4_issues: Vec<&str> = broken
            .issues
            .iter()
            .filter(|i| i.episode_no == "S1E3")
            .map(|i| i.kind)
            .collect();
        assert_eq!(ep4_issues, vec!["empty"], "E4 只报 empty，不重复报 image/bytes");
        // episode_id 指向分集而非条目（前端表格定位用）。
        assert!(
            broken.issues.iter().all(|i| i.episode_id > 0 && i.episode_no.starts_with('S')),
            "issue 必须带 episode_id 与集号标签"
        );

        // 按 id 过滤：只查 Ready → 只回 Ready 且零 issue。
        let only = s.export_readiness(Some(&[sid_ok])).await.unwrap();
        assert_eq!(only.len(), 1);
        assert_eq!(only[0].title, "Ready");
        assert!(only[0].issues.is_empty());
    }

    #[tokio::test]
    async fn export_bundle_copies_video_and_writes_manifest() {
        let path = tmp_db("export_bundle");
        let s = Store::open(&path).await.unwrap();
        let dl = crate::store::fixture_base(&format!("export-bundle-dl-{}", std::process::id()));
        let lib_root = pin_download_root(&s, &dl).await;

        // 一部可导出剧集：真实非空视频 + 简介 + data-URI poster（poster 不复制）。
        let sid = s
            .create_series("ExportMe", Some("简介"), "series", None, None)
            .await
            .unwrap();
        let rel = "chat-x/1-vid.mp4";
        std::fs::create_dir_all(lib_root.join("chat-x")).unwrap();
        std::fs::write(lib_root.join(rel), b"binary-video-bytes").unwrap();
        let iid = s
            .upsert_media_item(
                "tg", "x:1", "My Episode", "video", Some(rel), Some(18), Some(120),
                Some("这是介绍"),
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET poster = 'data:image/png;base64,AAA' WHERE id = ?1",
                params![iid],
            )
            .await
            .unwrap();
        let _ = s.add_episode(sid, iid, 1, 1).await.unwrap();

        // 目标目录（不存在）
        let target =
            std::env::temp_dir().join(format!("orig_export_out_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&target);
        assert!(!target.exists());

        // 全库导出
        let r = s.export_bundle(None, &target).await.expect("readiness 通过则应成功");
        assert_eq!(r.series_count, 1);
        assert!(r.files_copied >= 1, "至少复制了视频文件");

        // manifest.json 存在且 schema 正确
        let manifest_path = target.join("manifest.json");
        assert!(manifest_path.exists());
        let manifest_txt = std::fs::read_to_string(&manifest_path).unwrap();
        assert!(
            manifest_txt.contains("orighub-export/1"),
            "manifest schema 必须为 orighub-export/1"
        );
        assert!(manifest_txt.contains("ExportMe"));

        // 剧集目录 + content.json + 视频文件
        let series_dir = target.join(format!("series-{sid}"));
        assert!(series_dir.exists());
        assert!(series_dir.join("content.json").exists());
        let has_video = std::fs::read_dir(&series_dir).unwrap().any(|e| match e {
            Ok(e) => {
                let n = e.file_name().to_string_lossy().to_string();
                n.starts_with("S1E1-") && n.ends_with(".mp4")
            }
            Err(_) => false,
        });
        assert!(has_video, "series 目录内应含 S1E1-<slug>.mp4");
        // 库内字节不被移动：原文件仍在
        assert!(lib_root.join(rel).exists(), "导出是复制，原文件保留");
    }

    #[tokio::test]
    async fn export_bundle_rejects_non_empty_target_and_unready_series() {
        let path = tmp_db("export_bundle_gate");
        let s = Store::open(&path).await.unwrap();
        let dl = crate::store::fixture_base(&format!("export-gate-dl-{}", std::process::id()));
        let lib_root = pin_download_root(&s, &dl).await;

        // 可导出剧集：真实非空视频 + 简介 + data-URI poster
        let sid_ok = s
            .create_series("Ready", None, "series", None, None)
            .await
            .unwrap();
        let rel = "chat-g/1-ok.mp4";
        std::fs::create_dir_all(lib_root.join("chat-g")).unwrap();
        std::fs::write(lib_root.join(rel), b"ok-bytes").unwrap();
        let i_ok = s
            .upsert_media_item(
                "tg", "g:1", "ok", "video", Some(rel), Some(10), Some(60), Some("d"),
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET poster = 'data:image/png;base64,AAA' WHERE id = ?1",
                params![i_ok],
            )
            .await
            .unwrap();
        let _ = s.add_episode(sid_ok, i_ok, 1, 1).await.unwrap();

        // 不可导出剧集：缺字节 + 缺简介 + 缺图
        let sid_bad = s
            .create_series("Broken", None, "series", None, None)
            .await
            .unwrap();
        let i_bad = s
            .upsert_media_item("tg", "b:1", "b", "video", None, None, Some(60), None)
            .await
            .unwrap();
        let _ = s.add_episode(sid_bad, i_bad, 1, 1).await.unwrap();

        let target =
            std::env::temp_dir().join(format!("orig_export_gate_out_{}", std::process::id()));
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("preexisting.txt"), b"do not clobber").unwrap();

        // 选中可导出剧集 + 非空目标目录 → BadTarget（readiness 通过，目录校验拦下）
        let err = s.export_bundle(Some(&[sid_ok]), &target).await.unwrap_err();
        assert!(matches!(err, BundleError::BadTarget(_)), "非空目标目录应被拒");
        assert!(
            target.join("preexisting.txt").exists(),
            "不得覆盖既有文件"
        );

        // 清空后，选中不可导出剧集 → NotReady（完备性闸口）
        std::fs::remove_dir_all(&target).unwrap();
        let err = s.export_bundle(Some(&[sid_bad]), &target).await.unwrap_err();
        assert!(
            matches!(err, BundleError::NotReady(_)),
            "不完备剧集应被闸口拦下"
        );
    }

    /// BUG-255（经 BUG-411 修订）：混编组的 `photoCount` 必须把挂在视频集上的
    /// 「集级挂图」（`media_episode_image`）算进去；而 `episodeCount` 只算分集、
    /// **不含**挂图（BUG-411 用户 2026-10-23 裁定：集数只回答「有多少集」，图由
    /// `photoCount` 表达，卡片并列展示 `videoCount · photoCount`，故图不会被吞掉）。
    ///
    /// 复现（历史 bug）：`photo_count` 原先只数 `media_episode JOIN media_item
    /// WHERE kind='photo'`，混编组的挂图走 `media_episode_image`（BUG-168），漏计。
    #[tokio::test]
    async fn bug255_mixed_group_counts_gallery_photos_as_episodes() {
        let path = tmp_db("bug255_mixed");
        let s = Store::open(&path).await.unwrap();

        let sid = s
            .create_series("混编组", None, "series", None, None)
            .await
            .unwrap();

        // 1 个视频（主条目）+ 3 张照片（混编组挂在视频集上的集级挂图）。
        let v = s
            .upsert_media_item("tg", "v:1", "预告片", "video", Some("c/1.mp4"), Some(10), Some(60), None)
            .await
            .unwrap();
        let p1 = s
            .upsert_media_item("tg", "p:1", "海报1", "photo", None, None, None, None)
            .await
            .unwrap();
        let p2 = s
            .upsert_media_item("tg", "p:2", "海报2", "photo", None, None, None, None)
            .await
            .unwrap();
        let p3 = s
            .upsert_media_item("tg", "p:3", "截图3", "photo", None, None, None, None)
            .await
            .unwrap();

        // 视频自成 1 集（混编组的非照片条目各占 1 槽）。
        let ep = s.add_episode(sid, v, 1, 1).await.unwrap();
        // 3 张照片作为集级挂图挂到该集（混编组语义，不是独立集）。
        s.attach_episode_images(ep, &[p1, p2, p3]).await.unwrap();

        let list = s.list_series_filtered(None).await.unwrap();
        assert_eq!(list.len(), 1, "应只有一部剧集");
        let view = &list[0];
        // BUG-411 修订：集数只算分集（1 视频 = 1 集），集级挂图不计入集数、走 photo_count。
        assert_eq!(view.episode_count, 1, "集数只算分集，集级挂图不计入（BUG-411 修订）");
        assert_eq!(view.video_count, 1, "视频数应为 1");
        assert_eq!(view.photo_count, 3, "照片数必须把集级挂图算进去");
    }

    /// BUG-411：集数 = 分集按集号区间展开、按 `(season, 集号)` 去重后的集合大小。
    /// 例：1-3 合集 + 单集 3 + 单集 4 ⇒ {1,2,3} ∪ {3} ∪ {4} = 4 集。
    #[tokio::test]
    async fn bug411_episode_count_expands_ranges_and_dedupes() {
        let path = tmp_db("bug411_ranges");
        let s = Store::open(&path).await.unwrap();
        let sid = s
            .create_series("区间去重", None, "series", None, None)
            .await
            .unwrap();
        let a = s
            .upsert_media_item("tg", "a:1", "合集1-3", "video", Some("c/a.mp4"), Some(10), Some(60), None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "b:3", "单集3", "video", Some("c/b.mp4"), Some(10), Some(60), None)
            .await
            .unwrap();
        let c = s
            .upsert_media_item("tg", "c:4", "单集4", "video", Some("c/c.mp4"), Some(10), Some(60), None)
            .await
            .unwrap();
        // 合集占槽 1、区间到 3；单集 3、单集 4 各占一槽（UNIQUE 只约束起始 episode_no）。
        s.add_episode_ranged(sid, a, 1, 1, Some(3)).await.unwrap();
        s.add_episode_ranged(sid, b, 1, 3, None).await.unwrap();
        s.add_episode_ranged(sid, c, 1, 4, None).await.unwrap();

        let list = s.list_series_filtered(None).await.unwrap();
        let view = list.iter().find(|v| v.id == sid).expect("剧集应存在");
        // {1,2,3} ∪ {3} ∪ {4} = {1,2,3,4} = 4
        assert_eq!(view.episode_count, 4, "区间展开 + 重叠去重后应为 4 集");
        assert_eq!(view.video_count, 3, "视频数仍按分集行计（3 行）");
    }

    /// BUG-044 回归修复（2026-10-15）：纯照片组**不成集** —— 每张照片只完成 T0 登记，
    /// 留在库内内容位；启动自愈（`reconcile_unfiled_items`）也不得把它们编进剧集
    /// （原实现会，于是「摘掉照片分集」被下一次启动撤销）。
    #[tokio::test]
    async fn bug255_photo_only_group_never_becomes_episodes() {
        let path = tmp_db("bug255_photo_only");
        let s = Store::open(&path).await.unwrap();

        let sid = s
            .create_series("纯照片组", None, "series", None, None)
            .await
            .unwrap();

        let p1 = s
            .upsert_media_item("tg", "p:1", "图1", "photo", None, None, None, None)
            .await
            .unwrap();
        let p2 = s
            .upsert_media_item("tg", "p:2", "图2", "photo", None, None, None, None)
            .await
            .unwrap();
        let p3 = s
            .upsert_media_item("tg", "p:3", "图3", "photo", None, None, None, None)
            .await
            .unwrap();
        // 照片**不能**被编成集（触发器是硬门，路由层 422 之前的那道）。
        assert!(s.add_episode(sid, p1, 1, 1).await.is_err());
        assert!(s.add_episode(sid, p2, 1, 2).await.is_err());
        assert!(s.add_episode(sid, p3, 1, 3).await.is_err());

        // 启动自愈只收 video：三张照片全部计入 skipped，一条都不进剧集。
        let (found, created, attached, skipped) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!((found, created, attached), (0, 0, 0), "照片不是可分集候选");
        assert_eq!(skipped, 3, "三张照片都应被跳过");

        let n = s
            .row_opt(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1",
                params![sid],
            )
            .await
            .unwrap()
            .unwrap()
            .get::<i64>(0)
            .unwrap();
        assert_eq!(n, 0, "纯照片组不产生任何分集");
        // 条目本身仍在库内（T0 登记的语义：信息先到，字节异步）。
        for p in [p1, p2, p3] {
            assert!(s
                .row_opt("SELECT 1 FROM media_item WHERE id = ?1", params![p])
                .await
                .unwrap()
                .is_some());
        }
    }

    /// BUG-129：`episode_slot_occupant` 必须**如实**报出槽位占用者，且与 upsert
    /// 的冲突键逐字对齐 —— 这是「不覆盖就得先知道有没有人占着」的唯一依据。
    ///
    /// 覆盖三件事：① 空槽返回 `None`（否则空槽也会被误拒）；② 占用时返回
    /// `episode_id` + `item_id`（409 的错误信息要靠 `item_id` 告知占用者）；
    /// ③ 季是键的一部分 —— S2E1 与 S1E1 是两个不同的槽，各报各的。
    #[tokio::test]
    async fn episode_slot_occupant_reports_occupant_bug129() {
        let s = Store::open(tmp_db("bug129_occupant")).await.unwrap();
        let sid = s
            .create_series("S", None, "series", None, None)
            .await
            .unwrap();
        let a = s
            .upsert_media_item("tg", "o:1", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "o:2", "b", "video", None, None, None, None)
            .await
            .unwrap();

        // ① 空槽 ⇒ None（否则 handler 会把第一次加入也拒掉）
        assert!(
            s.episode_slot_occupant(sid, 1, 1).await.unwrap().is_none(),
            "空槽必须报 None，否则正常加入会被误判成冲突"
        );

        // ② 占用 ⇒ 报出占用者，且 episode_id 就是被写入的那行
        let ep = s.add_episode(sid, a, 1, 1).await.unwrap();
        let occ = s
            .episode_slot_occupant(sid, 1, 1)
            .await
            .unwrap()
            .expect("S1E1 已占用，必须报出占用者");
        assert_eq!(occ.item_id, a, "占用者必须是当前指向的条目");
        assert_eq!(occ.episode_id, ep, "episode_id 必须是占用槽位那一行");

        // ③ 季参与键：S2E1 是另一个槽，仍是空的
        assert!(
            s.episode_slot_occupant(sid, 2, 1).await.unwrap().is_none(),
            "S2E1 与 S1E1 是不同的槽，不得串味"
        );

        // ④ 占用者跟着**槽位当前的指向**走（不是「第一个进来的」）：upsert 换掉
        //    item_id 后，409 的错误信息必须报新的占用者，否则告知的是过时信息。
        s.add_episode(sid, b, 1, 1).await.unwrap();
        let moved = s.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(moved.item_id, b, "占用者必须反映槽位当前指向，不能是首次写入的那个");
        assert_eq!(moved.episode_id, ep, "换的只是指向，行仍是同一行");
    }

    /// BUG-129 回归（store 原语层）：**槽位 upsert 的破坏性必须可控**。
    ///
    /// ⚠️ 判据「未传 overwrite ⇒ 409 且原条目仍在」本身是**路由层**的命题
    /// （见 `routes.rs::add_episode_occupied_slot_conflicts_and_keeps_original_bug129`）。
    /// 本测试锁的是它依赖的两条 store 事实：查占用者查得准；显式覆盖后仍**真的能覆盖**
    /// —— 否则 handler 那道闸只是把按槽位写入整个焊死，比原缺陷更难用。
    #[tokio::test]
    async fn add_episode_overwrites_only_when_intent_is_explicit_bug129() {
        let s = Store::open(tmp_db("bug129_guard")).await.unwrap();
        let sid = s
            .create_series("S", None, "series", None, None)
            .await
            .unwrap();
        let original = s
            .upsert_media_item("tg", "g:390", "原条目", "video", None, None, None, None)
            .await
            .unwrap();
        let newcomer = s
            .upsert_media_item("tg", "g:389", "新条目", "video", None, None, None, None)
            .await
            .unwrap();

        // 前置：S1E1 已被「原条目」占住（复刻 BUG-129 里 390 被顶掉的那个现场）
        s.add_episode(sid, original, 1, 1).await.unwrap();
        let occ = s.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(occ.item_id, original, "前置：S1E1 先归原条目");

        // ① 在「不覆盖」这条路上，handler 一律 409 放行不到 store；
        //    这里能观测到的前提是 —— 读到的占用者必须一路指回原条目、原行。
        let still = s.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(
            still.item_id, original,
            "判据前提：被占用槽位报出的占用者必须是原条目"
        );
        assert_eq!(still.episode_id, occ.episode_id, "原行本身也不该被换掉");

        // ② 槽位行数不变（顶掉 ≠ 删旧建新），且新条目尚未入剧
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND season = ?2",
                params![sid, 1_i64],
            )
            .await
            .unwrap(),
            1,
            "判据：槽位行数不变，覆盖必须是覆盖而不是删旧建新"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, original],
            )
            .await
            .unwrap(),
            1,
            "判据：原条目仍挂在剧集上"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, newcomer],
            )
            .await
            .unwrap(),
            0,
            "判据：新条目不得在未获准时被写进任何槽位"
        );

        // ③ 显式表达覆盖意图后（handler 放行 200 的那条路）必须**真的能覆盖**。
        let eid = s.add_episode(sid, newcomer, 1, 1).await.unwrap();
        let after = s.episode_slot_occupant(sid, 1, 1).await.unwrap().unwrap();
        assert_eq!(after.item_id, newcomer, "显式覆盖必须生效");
        assert_eq!(after.episode_id, eid, "覆盖落在同一行上（upsert，不是换行）");
    }

    // ────────────────────────────── BUG-304 / D18 ──────────────────────────────
    //
    // 用户 2026-10-14 拍板：「永远不存在未归档，视频=剧集，单集必然是一个单集剧集」。
    // 本组测试覆盖三件事：`has_bytes` 过滤的 list/count 同谓词、`file_items_into_series`
    // 的幂等与墓碑语义、`reconcile_unfiled_items` 的「零认领」判定。

    /// BUG-304 判据 3（引擎半）：`has_bytes=true` 必须 **list 与 count 用同一谓词**。
    ///
    /// 分页错位只在「列表 2 条 / total 4 条」这种口径分裂时暴露，故两条路径一起断言。
    /// 反向证伪：把任一条路径的谓词去掉 ⇒ 计数对不上 ⇒ 本测试红。
    #[tokio::test]
    async fn list_media_items_has_bytes_filter_is_shared_by_count_bug304() {
        let s = Store::open(tmp_db("bug304_hasbytes")).await.unwrap();
        let mut with_bytes = Vec::new();
        for i in 0..2i64 {
            let id = s
                .upsert_media_item(
                    "local",
                    &format!("/v/{i}.mp4"),
                    &format!("有字节{i}"),
                    "video",
                    Some("/v/x"),
                    Some(10),
                    None,
                    None,
                )
                .await
                .unwrap();
            with_bytes.push(id);
        }
        for i in 2..4i64 {
            s.upsert_media_item(
                "local",
                &format!("/v/{i}.mp4"),
                &format!("无字节{i}"),
                "video",
                None,
                None,
                None,
                None,
            )
            .await
            .unwrap();
        }
        let q = ItemQuery {
            has_bytes: true,
            limit: 100,
            ..Default::default()
        };
        let list = s.list_media_items(&q).await.unwrap();
        let ids: Vec<i64> = list.iter().map(|it| it.id).collect();
        assert_eq!(ids.len(), 2, "has_bytes=true 只列已落盘条目");
        for want in &with_bytes {
            assert!(ids.contains(want), "已落盘条目 {want} 必须在列表里");
        }
        assert_eq!(
            s.count_media_items(&q).await.unwrap(),
            2,
            "count 必须与 list 用同一谓词（否则 total 与列表各说各话，分页错位）"
        );
        // 缺省不过滤：全量 4 条（老前端不传该参数时行为不变）。
        let all = s
            .list_media_items(&ItemQuery {
                limit: 100,
                ..Default::default()
            })
            .await
            .unwrap();
        assert_eq!(all.len(), 4, "缺省 has_bytes=false 不得过滤");
    }

    /// BUG-1085：人工水印判定三态可写、可读、可筛，且 count 与 list 同谓词。
    /// 牙齿：把 `count_media_items` 的 `watermark_verdict` 谓词删掉 ⇒ count 仍为 2 条断言必红。
    #[tokio::test]
    async fn watermark_verdict_patch_and_filter_bug1085() {
        let s = Store::open(tmp_db("bug1085_watermark_verdict")).await.unwrap();
        let id = s
            .upsert_media_item("local", "/v/甲.mp4", "甲", "video", None, None, None, None)
            .await
            .unwrap();
        let before = s.get_media_item(id).await.unwrap().unwrap();
        assert_eq!(
            before.watermark_verdict, WATERMARK_VERDICT_UNKNOWN,
            "新条目未标就是 0，绝不默认当成原厂优质"
        );

        for verdict in [WATERMARK_VERDICT_ORIGINAL, WATERMARK_VERDICT_DIRTY] {
            assert!(s
                .update_media_item(
                    id,
                    &ItemPatch {
                        watermark_verdict: Some(verdict),
                        ..Default::default()
                    },
                )
                .await
                .unwrap());
            assert_eq!(
                s.get_media_item(id).await.unwrap().unwrap().watermark_verdict,
                verdict,
                "PATCH 三态必须逐字落库并可回读"
            );
            let q = ItemQuery {
                watermark_verdict: Some(verdict),
                limit: 100,
                ..Default::default()
            };
            let list = s.list_media_items(&q).await.unwrap();
            assert_eq!(list.len(), 1, "判定筛选必须命中刚标注的条目");
            assert_eq!(list[0].id, id);
            assert_eq!(
                s.count_media_items(&q).await.unwrap(),
                1,
                "count 与 list 必须同谓词（total 不许说两套话）"
            );
        }
        // 清空回未标：显式 0 是合法状态，不是「字段缺省」。
        assert!(s
            .update_media_item(
                id,
                &ItemPatch {
                    watermark_verdict: Some(WATERMARK_VERDICT_UNKNOWN),
                    ..Default::default()
                },
            )
            .await
            .unwrap());
        assert_eq!(
            s.get_media_item(id).await.unwrap().unwrap().watermark_verdict,
            WATERMARK_VERDICT_UNKNOWN,
            "标错的优质项必须能退回未标，不能只能往前改"
        );
    }

    /// BUG-304 任务 1（引擎半）：local 条目归集 = 「一次导入一个单集剧集」，
    /// 键 `item:{id}`（稳定、幂等）；重复归集不得裂剧集、不得重复挂槽。
    #[tokio::test]
    async fn file_items_into_series_local_item_is_idempotent_bug304() {
        let s = Store::open(tmp_db("bug304_local_idem")).await.unwrap();
        let id = s
            .upsert_media_item(
                "local",
                "/v/甲.mp4",
                "甲",
                "video",
                Some("/v/甲.mp4"),
                Some(10),
                None,
                None,
            )
            .await
            .unwrap();
        let (created, attached) = s.file_items_into_series(&[id]).await.unwrap();
        assert_eq!((created, attached), (1, 1), "首次归集：建 1 剧集、挂 1 槽");
        let sid = s
            .find_series_by_source_key(&format!("item:{id}"))
            .await
            .unwrap()
            .expect("键必须是 item:{id}（与导入/自愈同一把）");
        // 幂等：再跑两次都不新建、不重复。
        for round in 0..2 {
            let (c, a) = s.file_items_into_series(&[id]).await.unwrap();
            assert_eq!((c, a), (0, 0), "第 {round} 次重复归集必须全部为 0");
        }
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, id],
            )
            .await
            .unwrap(),
            1,
            "同一条目不得被编成两集"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_series", ())
                .await
                .unwrap(),
            1,
            "幂等归集不得留下第二个剧集"
        );
    }

    /// 媒体库硬规则：图片**永远**不进剧集（用户裁定「图片就算入也是入图片库，永远不
    /// 应该也不允许进入剧集」）。`file_items_into_series` 对 photo 必须在建剧/挂槽
    /// **之前**按 kind 跳过 —— 与 `reconcile_unfiled_items` 的 kind 预切同一口径，
    /// 让应用层不再依赖 `trg_media_episode_video_only` 触发器「ABORT + 回滚删空壳」
    /// （BUG-044 记录过旧触发器名字残留导致规则失效，押注触发器是脆的）。
    ///
    /// 说清反向证伪的边界：这里断言的是**不变量本身**（照片不进任何剧集、混编批也不把
    /// 照片混进视频的剧集）。今天即使去掉这行应用层守卫，数据库触发器也会让 append
    /// 失败、空壳被回滚，最终态同为 0 —— 所以本测试**锁不变量**（将来两层里任一层
    /// 失效且另一层也兜不住时立刻变红），而非区分「守卫 vs 触发器」这两条同向防御。
    /// 真正互斥的用户级判据（某张图片点「去媒体库查看」不得带出剧集侧栏）由运行时
    /// 验证脚本覆盖。
    #[tokio::test]
    async fn file_items_into_series_skips_photo_invariants() {
        let s = Store::open(tmp_db("image_rule_never_series")).await.unwrap();
        // photo-only：照片只完成 T0 登记，绝不建剧集、绝不占集号。
        let photo = s
            .upsert_media_item(
                "local",
                "/img/封面.jpg",
                "封面",
                "photo",
                Some("/img/封面.jpg"),
                Some(10),
                None,
                None,
            )
            .await
            .unwrap();
        let (c, a) = s.file_items_into_series(&[photo]).await.unwrap();
        assert_eq!((c, a), (0, 0), "photo-only 不得归集出剧集");
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_series", ())
                .await
                .unwrap(),
            0,
            "photo-only 不得留下任何剧集"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![photo],
            )
            .await
            .unwrap(),
            0,
            "照片不得占用集号（media_episode 无行）"
        );

        // 混编：同批里视频成剧集，照片**不得混进**该剧集。
        let video = s
            .upsert_media_item(
                "local",
                "/v/第01集.mp4",
                "第01集",
                "video",
                Some("/v/第01集.mp4"),
                Some(10),
                None,
                None,
            )
            .await
            .unwrap();
        let (c2, a2) = s.file_items_into_series(&[photo, video]).await.unwrap();
        assert!(
            c2 >= 1 && a2 >= 1,
            "视频应被归集成剧集：得到 created={c2} attached={a2}"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![photo],
            )
            .await
            .unwrap(),
            0,
            "混编组里照片也不得成为任何剧集的分集"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![video],
            )
            .await
            .unwrap(),
            1,
            "视频应恰有一个分集槽"
        );
    }

    /// BUG-126 × BUG-304：用户摘除过的内容，**自动归集也不得把它编回** ——
    /// 含「剧集已被剪枝后按 key 重建」这条隐蔽路径（墓碑带 source_key 快照，
    /// 跨剪枝存活）。反向证伪：去掉墓碑拦截 ⇒ 第 3 步 attached=1 ⇒ 红。
    #[tokio::test]
    async fn file_items_into_series_respects_tombstone_across_prune_bug304() {
        let s = Store::open(tmp_db("bug304_tombstone")).await.unwrap();
        let id = s
            .upsert_media_item("local", "/v/乙.mp4", "乙", "video", Some("/v/乙.mp4"), Some(10), None, None)
            .await
            .unwrap();
        let (created, attached) = s.file_items_into_series(&[id]).await.unwrap();
        assert_eq!((created, attached), (1, 1));
        let eid = s
            .count_one(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![id],
            )
            .await
            .unwrap();
        // 用户显式摘除（remove_episode 自带墓碑 + 空剧集剪枝）。
        s.remove_episode(eid).await.unwrap();
        // 剧集已被剪枝（该集是最后一集）⇒ 只剩带键墓碑。
        assert_eq!(
            s.find_series_by_source_key(&format!("item:{id}"))
                .await
                .unwrap(),
            None,
            "空剧集应已被剪枝"
        );
        // 自动路径按同一把键重建 ⇒ 墓碑按 source_key 命中 ⇒ 槽挂不上
        // ⇒ 新建的空壳剧集必须回滚（不留「为了归集而造出来的空剧集」）。
        let (created2, attached2) = s.file_items_into_series(&[id]).await.unwrap();
        assert_eq!(
            (created2, attached2),
            (0, 0),
            "摘除过的内容不得被自动归集编回"
        );
        assert_eq!(
            s.find_series_by_source_key(&format!("item:{id}"))
                .await
                .unwrap(),
            None,
            "回滚后不得留下空壳剧集"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_series", ())
                .await
                .unwrap(),
            0,
            "全库不应存在任何剧集"
        );
    }

    /// BUG-304 任务 3（引擎半）：tg 条目归集必须用与 `IngestCtx::ensure_series`
    /// **逐字相同**的幂等键 —— 用另一把键会让同一条内容在 worker 走到时裂成两个剧集
    /// （BUG-292 形态）。D22-A① 后主键是规范化剧名；本夹具没有 `media_message` 行
    /// （组内无 caption）⇒ 剧名不可得 ⇒ 退化为相册键 `tg:group:{chat}:{group}`，
    /// 正是这条退化路径的回归。
    #[tokio::test]
    async fn file_items_into_series_tg_item_uses_cache_task_group_key_bug304() {
        let s = Store::open(tmp_db("bug304_tg_key")).await.unwrap();
        let now = now_secs();
        // 直接插一条 cache_task（不 spawn worker）：chat=777、group=99、两条消息。
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 2, 0, 'queued', ?5, ?5)",
                params![777i64, 99i64, "g:777:99:bug304", "[501, 502]", now],
            )
            .await
            .unwrap();
        let id1 = s
            .upsert_media_item("tg", "777:501", "组内视频", "video", Some("/v/1"), Some(10), None, None)
            .await
            .unwrap();
        let id2 = s
            .upsert_media_item("tg", "777:502", "组内图片", "photo", Some("/v/2"), Some(10), None, None)
            .await
            .unwrap();
        let (created, attached) = s.file_items_into_series(&[id1, id2]).await.unwrap();
        assert_eq!(
            (created, attached),
            (1, 1),
            "同组只有视频进剧集（BUG-044：图片不成集，只完成 T0 登记）"
        );
        let sid = s
            .find_series_by_source_key("tg:group:777:99")
            .await
            .unwrap()
            .expect("键必须是 tg:group:{chat}:{group}（与 ensure_series 同一把）");
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, id1],
            )
            .await
            .unwrap(),
            1,
            "视频条目必须挂在组剧集里"
        );
        // 图片**不占集号**：库里没有它的分集行，但 media_item 行仍在（T0 登记语义）。
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, id2],
            )
            .await
            .unwrap(),
            0,
            "图片不得成为分集（BUG-044 回归修复）"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_item WHERE id = ?1", params![id2])
                .await
                .unwrap(),
            1,
            "图片条目本身仍登记在库内"
        );
        // 视频条目再次归集（模拟自愈重复跑）⇒ 幂等。
        let (c, a) = s.file_items_into_series(&[id1]).await.unwrap();
        assert_eq!((c, a), (0, 0));
    }

    /// BUG-378 验收：**单条任务**导入的组内条目，必须与**整组任务**导入的同组
    /// 条目落**同一部剧**。
    ///
    /// 生产形态（《时停手表》EP1-3）：EP3（102）先被单条任务缓存——任务行
    /// `items=[102]` 不含组内有 caption 的那条（100）、任务行 `group_id` 还是
    /// 陈旧快照（108，权威值是 109）⇒ 旧实现 name 取空 ⇒ 键退化成
    /// `tg:group:777:108`，与整组任务的 `tg:named:777:某短剧` 裂成两部，
    /// 用户打开剧集只见 2/3 集（EP3「丢失」）。
    ///
    /// **反向证伪**：把 `tg_group_facts` 调用删掉（回到任务行快照）⇒
    /// 必建出 `tg:group:777:108` 第二部剧 ⇒ `created` 为 2 ⇒ FAIL。
    #[tokio::test]
    async fn file_items_into_series_single_task_merges_into_group_series_bug378() {
        let s = Store::open(tmp_db("bug378_single_task_merge")).await.unwrap();
        let now = now_secs();
        // 消息事实：同组（权威 group=109），caption 只挂 100。
        for (mid, caption) in [(100i64, Some("某短剧 EP01")), (101, None), (102, None)] {
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, caption, group_id, media_type, created_at)
                     VALUES (?1, ?2, ?3, ?4, 'video', ?5)",
                    params![777i64, mid, caption, 109i64, now],
                )
                .await
                .unwrap();
        }
        // 两个任务：先单条（陈旧 group 108，只含 102），后整组（权威 group 109）。
        for (group, items) in [(108i64, "[102]"), (109i64, "[100, 101]")] {
            let total = (items.matches(',').count() + 1) as i64;
            s.conn
                .execute(
                    "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, 0, 'queued', ?6, ?6)",
                    params![777i64, group, format!("g:777:{group}"), items, total, now],
                )
                .await
                .unwrap();
        }
        let ids = [
            s.upsert_media_item("tg", "777:100", "EP1", "video", Some("/v/1"), Some(10), None, None).await.unwrap(),
            s.upsert_media_item("tg", "777:101", "EP2", "video", Some("/v/2"), Some(10), None, None).await.unwrap(),
            s.upsert_media_item("tg", "777:102", "EP3", "video", Some("/v/3"), Some(10), None, None).await.unwrap(),
        ];
        // EP3 先归集（模拟它先入库），再 EP1/EP2。
        let (created, attached) = s.file_items_into_series(&[ids[2]]).await.unwrap();
        let (created2, attached2) = s.file_items_into_series(&[ids[0], ids[1]]).await.unwrap();
        assert_eq!(
            (created + created2, attached + attached2),
            (1, 3),
            "三个条目必须落同一部剧（BUG-378：单条任务不得裂出第二部）"
        );
        let sid = s
            .find_series_by_source_key("tg:named:777:某短剧")
            .await
            .unwrap()
            .expect("键必须是 named 键（组级 caption 在 100 上，权威组兜底也要拿到）");
        for (i, id) in ids.iter().enumerate() {
            assert_eq!(
                s.count_one(
                    "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                    params![sid, id],
                )
                .await
                .unwrap(),
                1,
                "EP{} 必须在该剧集里", i + 1
            );
        }
        assert!(
            s.find_series_by_source_key("tg:group:777:108")
                .await
                .unwrap()
                .is_none(),
            "陈旧任务行 group（108）不得成为键 —— 权威组是 109，且 name 非空时
             根本不该走 group 键"
        );
    }

    /// D22-A①（BUG-292）验收：同一部剧**分批缓存**（EP1-5 一批、EP6-10 一批）必须落
    /// **同一部剧** —— 旧实现按 `task.group_id` 有无二选一（`tg:group:` / `tg:msgs:`），
    /// 两批键不等 ⇒ 裂成两部（实测生产库 3→5 对）。
    ///
    /// **反向证伪**：把 `episodic_group_key` 的主键改回相册键 / 首条消息号
    /// ⇒ `created` 必为 2 ⇒ FAIL。
    #[tokio::test]
    async fn episodic_group_key_merges_batches_by_series_name_bug292() {
        let s = Store::open(tmp_db("bug292_named_key")).await.unwrap();
        let now = now_secs();
        // 两批：组 11（消息 101..103）、组 12（消息 201..203）。caption 只挂在各批首条，
        // 剧名相同（`某剧 EP01` / `某剧 EP06` 规范化后都是 `某剧`）。
        for (task_key, group, msgs, cap_msg, caption) in [
            ("g:500:11", 11i64, vec![101i64, 102, 103], 101i64, "某剧 EP01"),
            ("g:500:12", 12i64, vec![201i64, 202, 203], 201i64, "某剧 EP06"),
        ] {
            s.conn
                .execute(
                    "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, created_at, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, 3, 0, 'queued', ?5, ?5)",
                    params![
                        500i64,
                        group,
                        task_key,
                        serde_json::to_string(&msgs).unwrap(),
                        now
                    ],
                )
                .await
                .unwrap();
            for m in &msgs {
                let cap: Option<&str> = if *m == cap_msg { Some(caption) } else { None };
                s.conn
                    .execute(
                        "INSERT INTO media_message (channel_id, message_id, caption, media_type, mime_type, created_at) \
                         VALUES (?1, ?2, ?3, 'video', 'video/mp4', ?4)",
                        params![500i64, *m, cap, now],
                    )
                    .await
                    .unwrap();
            }
        }
        // 六个条目：标题只在与 caption 同一条消息上非空（其余为空，与真实相册一致）。
        let mut ids = Vec::new();
        for m in [101i64, 102, 103, 201, 202, 203] {
            let title = if m == 101 {
                "某剧 EP01".to_string()
            } else if m == 201 {
                "某剧 EP06".to_string()
            } else {
                String::new()
            };
            let id = s
                .upsert_media_item(
                    "tg",
                    &format!("500:{m}"),
                    &title,
                    "video",
                    None,
                    Some(10),
                    None,
                    None,
                )
                .await
                .unwrap();
            ids.push(id);
        }
        let (created, attached) = s.file_items_into_series(&ids).await.unwrap();
        assert_eq!(created, 1, "两批同剧名必须落同一部剧（D22-A①）");
        assert_eq!(attached, 6);
        let sid = s
            .find_series_by_source_key("tg:named:500:某剧")
            .await
            .unwrap()
            .expect("键必须是 tg:named:{chat}:{规范化剧名}");
        let eps: i64 = s
            .count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1",
                params![sid],
            )
            .await
            .unwrap();
        assert_eq!(eps, 6, "六个条目全部编入同一部剧");
    }

    /// BUG-596 判据 1（筛选入库）：筛选规则**不再**把自己的 id 当剧集键。
    ///
    /// 修复前：前端给筛选入库传 `seriesKey = tg:filter:{id}`，于是一条规则命中的
    /// **不同作品**被并进同一部剧（生产库 series 959 实测 23 集 = 9+4+10，来自三个
    /// 不同 `album_group`）。修复：筛选路径不传键、也不传名，键回到 caption 推导
    /// （`episodic_group_key`）⇒「一条规则命中两部作品」＝两部剧。
    ///
    /// 三条断言：
    ///   ① 两个相册（caption 各异）⇒ 建**两部**剧，四条全部挂上；
    ///   ② 两部剧的键各自来自自己的 caption（`tg:named:600:相册甲` / `…:相册乙`），
    ///      且 `tg:filter:7` 这类规则键**不再出现**；
    ///   ③ 条目标题仍是自己的 caption（入库不改显示名）。
    ///
    /// **反向证伪**：把前端 `seriesKey` 改回 `tg:filter:${id}`
    /// ⇒ ① 的 `created` 必为 1 ⇒ FAIL。
    #[tokio::test]
    async fn filter_ingest_does_not_share_one_series_key_bug596() {
        let s = Store::open(tmp_db("bug596_filter_no_key")).await.unwrap();
        let now = now_secs();
        // 两个相册：组 11（101/102）、组 12（201/202），caption 各异 —— 真实相册就是这样。
        for (group, msgs, caption) in [
            (11i64, vec![101i64, 102], "相册甲"),
            (12i64, vec![201i64, 202], "相册乙"),
        ] {
            s.conn
                .execute(
                    "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                     created_at, updated_at, series_key, series_hint) \
                     VALUES (?1, ?2, ?3, ?4, 2, 0, 'queued', ?5, ?5, NULL, NULL)",
                    params![
                        600i64,
                        group,
                        format!("g:600:{group}"),
                        serde_json::to_string(&msgs).unwrap(),
                        now
                    ],
                )
                .await
                .unwrap();
            for m in &msgs {
                let cap: Option<&str> = if *m == msgs[0] { Some(caption) } else { None };
                s.conn
                    .execute(
                        "INSERT INTO media_message (channel_id, message_id, caption, media_type, mime_type, created_at) \
                         VALUES (?1, ?2, ?3, 'video', 'video/mp4', ?4)",
                        params![600i64, *m, cap, now],
                    )
                    .await
                    .unwrap();
            }
        }
        let mut ids = Vec::new();
        for (m, cap) in [(101i64, "相册甲"), (102i64, ""), (201i64, "相册乙"), (202i64, "")] {
            ids.push(
                s.upsert_media_item(
                    "tg",
                    &format!("600:{m}"),
                    cap,
                    "video",
                    None,
                    Some(10),
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        // ① 两个相册 ⇒ 两部剧（修复前这里只有 1）。
        let (created, attached) = s.file_items_into_series(&ids).await.unwrap();
        assert_eq!(created, 2, "一条筛选命中两部作品必须落两部剧（BUG-596）");
        assert_eq!(attached, 4, "四个条目全部编入各自的剧");
        // ② 键来自各自的 caption，剧名回落到条目自己的标题。
        for (key, want_title) in [
            ("tg:named:600:相册甲", "相册甲"),
            ("tg:named:600:相册乙", "相册乙"),
        ] {
            let sid = s
                .find_series_by_source_key(key)
                .await
                .unwrap()
                .unwrap_or_else(|| panic!("键必须由 caption 推导：{key}"));
            let title: Option<String> = s
                .row_opt(
                    "SELECT title FROM media_series WHERE id = ?1",
                    params![sid],
                )
                .await
                .unwrap()
                .map(|r| r.get(0).unwrap());
            assert_eq!(title.as_deref(), Some(want_title), "剧名回落到条目自己的标题");
        }
        assert!(
            s.find_series_by_source_key("tg:filter:7")
                .await
                .unwrap()
                .is_none(),
            "筛选规则 id 不得再成为剧集键"
        );
        // ③ 入库不改条目标题（BUG-154：显示名保持原样）。
        let item_title: Option<String> = s
            .row_opt(
                "SELECT title FROM media_item WHERE id = ?1",
                params![ids[0]],
            )
            .await
            .unwrap()
            .map(|r| r.get(0).unwrap());
        assert_eq!(item_title.as_deref(), Some("相册甲"), "入库不得渗透条目标题");
    }

    /// BUG-810：转码产物重新入库（不在任何任务里 ⇒ 键退化 `item:{id}`）必须按
    /// **内容身份**（content_hash）并入正剧的集，不得自建垃圾剧；
    /// 下载完成钩子 `merge_duplicate_episode_by_hash` 的目标同样全库找，
    /// 跨剧归并后清空自动剧空壳。反向证伪（修复前形态）：b 自建新剧 + 本剧内
    /// hash 查询永远查不到正剧 ⇒ 每条产物多一部剧。
    #[tokio::test]
    async fn bug810_transcode_products_merge_by_hash_anywhere() {
        let s = Store::open(tmp_db("bug810_hash_anywhere")).await.unwrap();
        // 正剧：自动剧，EP1 主条目 a（hash H）。
        let sid = s
            .create_series("正剧", None, "series", None, Some("tg:named:600:正剧"))
            .await
            .unwrap();
        let a = s
            .upsert_media_item("tg", "600:101", "正剧 EP01", "video", None, Some(10), None, None)
            .await
            .unwrap();
        s.add_episode(sid, a, 1, 1).await.unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET content_hash = 'H' WHERE id = ?1",
                params![a],
            )
            .await
            .unwrap();

        // ① 转码产物 b：同 hash、source=local（键退化 `item:{id}`）。
        let b = s
            .upsert_media_item(
                "local",
                "transcode/b.mp4",
                "正剧第1集（转换）",
                "video",
                None,
                Some(10),
                None,
                None,
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET content_hash = 'H' WHERE id = ?1",
                params![b],
            )
            .await
            .unwrap();
        let (created, attached) = s.file_items_into_series(&[b]).await.unwrap();
        assert_eq!(created, 0, "同内容产物不得自建新剧（BUG-810）");
        assert_eq!(attached, 1, "产物应挂为正剧该集的备用源");
        let secs: i64 = s
            .count_one(
                "SELECT COUNT(*) FROM media_episode_source \
                 WHERE episode_id IN (SELECT id FROM media_episode WHERE series_id = ?1) \
                   AND item_id = ?2",
                params![sid, b],
            )
            .await
            .unwrap();
        assert_eq!(secs, 1, "b 必须成为正剧 EP1 的备用源");
        let eps: i64 = s
            .count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1",
                params![sid],
            )
            .await
            .unwrap();
        assert_eq!(eps, 1, "正剧仍只有一集（不占新集号）");
        let total_series: i64 = s
            .count_one("SELECT COUNT(*) FROM media_series", ())
            .await
            .unwrap();
        assert_eq!(total_series, 1, "全库不得多出 item:{{id}} 垃圾剧");

        // ② 下载完成钩子的跨剧归并：人为把 b 归进另一部自动剧（修复前的存量形态），
        //    merge 必须找到正剧集，并把搬空的垃圾剧删掉。
        let junk = s
            .create_series("垃圾剧", None, "series", None, Some("item:999"))
            .await
            .unwrap();
        s.conn
            .execute(
                "DELETE FROM media_episode_source WHERE episode_id IN \
                  (SELECT id FROM media_episode WHERE series_id = ?1) AND item_id = ?2",
                params![sid, b],
            )
            .await
            .unwrap();
        s.add_episode(junk, b, 1, 1).await.unwrap();
        let ep_id: i64 = {
            let r = s
                .row_opt(
                    "SELECT id FROM media_episode WHERE series_id = ?1",
                    params![sid],
                )
                .await
                .unwrap()
                .expect("正剧 EP1 必须存在");
            r.get(0).unwrap()
        };
        let merged = s.merge_duplicate_episode_by_hash(b).await.unwrap();
        assert_eq!(merged, Some(ep_id), "钩子必须把 b 归并到正剧 EP1");
        let junk_left = s
            .find_series_by_source_key("item:999")
            .await
            .unwrap()
            .is_some();
        assert!(!junk_left, "被搬空的自动剧空壳必须删除（BUG-810）");
        let secs2: i64 = s
            .count_one(
                "SELECT COUNT(*) FROM media_episode_source WHERE episode_id = ?1 AND item_id = ?2",
                params![ep_id, b],
            )
            .await
            .unwrap();
        assert_eq!(secs2, 1, "归并后 b 是正剧 EP1 的备用源");
    }

    /// BUG-595 判据：剧集**名**与剧集**键**分离 —— 名是用户可改的展示文案，
    /// 键是入库那一刻钉死的身份（`episodic_group_key` 的产物）。
    ///
    /// ① 任务行只带 `series_hint`（用户在入库弹窗里起的名字）、不带 `series_key`
    ///    ⇒ 新建剧集的**标题**用 hint；
    /// ② 键**不**由 hint 推导，仍是 `tg:named:{chat}:{规范化 caption}`；
    /// ③ 之后**不带 hint** 的入库照样投进同一部剧（`created == 0`），用户改过的名字不回滚。
    ///
    /// **反向证伪**：让 hint 参与算键（`episodic_group_key(chat, &hint, …)`）
    /// ⇒ ② 的键变成 `tg:named:600:我的剧` ⇒ FAIL；③ 也会因键不等而新建第二部剧。
    #[tokio::test]
    async fn series_hint_names_the_series_but_never_its_key_bug595() {
        let s = Store::open(tmp_db("bug595_hint_title_only")).await.unwrap();
        let now = now_secs();
        // 一个相册（组 11）：101 带 caption「相册甲」，102 无 caption。
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (600, 11, 'g:600:11', ?1, 2, 0, 'queued', ?2, ?2, NULL, '我的剧')",
                params![serde_json::to_string(&vec![101i64, 102]).unwrap(), now],
            )
            .await
            .unwrap();
        for (m, cap) in [(101i64, Some("相册甲")), (102i64, None)] {
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, group_id, caption, media_type, mime_type, created_at) \
                     VALUES (?1, ?2, 11, ?3, 'video', 'video/mp4', ?4)",
                    params![600i64, m, cap, now],
                )
                .await
                .unwrap();
        }
        let mut ids = Vec::new();
        for (m, t) in [(101i64, "相册甲"), (102i64, "")] {
            ids.push(
                s.upsert_media_item(
                    "tg",
                    &format!("600:{m}"),
                    t,
                    "video",
                    None,
                    Some(10),
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        let (created, attached) = s.file_items_into_series(&ids).await.unwrap();
        assert_eq!((created, attached), (1, 2), "同一相册 ⇒ 一部剧、两集");
        // ① 标题来自 hint。
        let sid = s
            .find_series_by_source_key("tg:named:600:相册甲")
            .await
            .unwrap()
            .expect("键必须来自 caption（tg:named:600:相册甲）");
        let title: Option<String> = s
            .row_opt(
                "SELECT title FROM media_series WHERE id = ?1",
                params![sid],
            )
            .await
            .unwrap()
            .map(|r| r.get(0).unwrap());
        assert_eq!(title.as_deref(), Some("我的剧"), "剧名必须用弹窗里起的名字（hint）");
        // ② 键不得由 hint 推导。
        assert!(
            s.find_series_by_source_key("tg:named:600:我的剧")
                .await
                .unwrap()
                .is_none(),
            "hint 不得参与算键（名可改、键不可改）"
        );

        // ③ 改名 + 之后**不带 hint** 的入库 ⇒ 仍投进同一部，且名字不回滚。
        s.conn
            .execute(
                "UPDATE media_series SET title = '改名后' WHERE id = ?1",
                params![sid],
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (600, 11, 'g:600:11-b', ?1, 1, 0, 'queued', ?2, ?2, NULL, NULL)",
                params![serde_json::to_string(&vec![103i64]).unwrap(), now + 1],
            )
            .await
            .unwrap();
        s.conn
            .execute(
                "INSERT INTO media_message (channel_id, message_id, group_id, caption, media_type, mime_type, created_at) \
                 VALUES (600, 103, 11, NULL, 'video', 'video/mp4', ?1)",
                params![now],
            )
            .await
            .unwrap();
        let extra = s
            .upsert_media_item("tg", "600:103", "", "video", None, Some(10), None, None)
            .await
            .unwrap();
        let (created2, attached2) = s.file_items_into_series(&[extra]).await.unwrap();
        assert_eq!(
            (created2, attached2),
            (0, 1),
            "无名任务也必须投进同一部剧（键只认 caption，不认名字）"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_series", ())
                .await
                .unwrap(),
            1,
            "不得冒出第二部剧"
        );
        let kept: Option<String> = s
            .row_opt(
                "SELECT title FROM media_series WHERE id = ?1",
                params![sid],
            )
            .await
            .unwrap()
            .map(|r| r.get(0).unwrap());
        assert_eq!(kept.as_deref(), Some("改名后"), "用户改的名字不得被回滚");
    }

    /// BUG-596 P2 判据 1：**同 hash 不同名** ⇒ 并成一集（后到降为备用源，不占新集号）。
    ///
    /// 场景就是生产里的样子：同一部剧的两个相册各发一遍同一个文件，条目标题完全不同。
    /// 内容身份（`content_hash`）相同 ⇒ 一集两源；`attached` 仍算 2（两条都进了这部剧）。
    ///
    /// **反向证伪**：把判据换成「标题相同」⇒ 本例标题不同 ⇒ 两集 ⇒ FAIL。
    #[tokio::test]
    async fn same_content_hash_merges_into_one_episode_bug596() {
        let s = Store::open(tmp_db("bug596_same_hash")).await.unwrap();
        let now = now_secs();
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (600, 11, 'g:600:11', ?1, 2, 0, 'queued', ?2, ?2, NULL, NULL)",
                params![serde_json::to_string(&vec![101i64, 102]).unwrap(), now],
            )
            .await
            .unwrap();
        for (m, cap) in [(101i64, Some("相册甲")), (102i64, None)] {
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, group_id, caption, media_type, mime_type, created_at) \
                     VALUES (?1, ?2, 11, ?3, 'video', 'video/mp4', ?4)",
                    params![600i64, m, cap, now],
                )
                .await
                .unwrap();
        }
        let a = s
            .upsert_media_item("tg", "600:101", "第01集 正片", "video", None, Some(10), None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "600:102", "完全不同的名字", "video", None, Some(10), None, None)
            .await
            .unwrap();
        let hash = "ab".repeat(32);
        s.set_item_content_hash(a, &hash).await.unwrap();
        s.set_item_content_hash(b, &hash).await.unwrap();

        let (created, attached) = s.file_items_into_series(&[a, b]).await.unwrap();
        assert_eq!((created, attached), (1, 2), "同内容必须落在同一部剧，两条都算已归档");
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_episode", ())
                .await
                .unwrap(),
            1,
            "同 hash 不得占两个集号"
        );
        let ep: i64 = s
            .count_one(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![a],
            )
            .await
            .unwrap();
        let alt: Option<i64> = s
            .row_opt(
                "SELECT episode_id FROM media_episode_source WHERE item_id = ?1",
                params![b],
            )
            .await
            .unwrap()
            .map(|r| r.get(0).unwrap());
        assert_eq!(alt, Some(ep), "后到的那条必须挂成该集的备用源");
    }

    /// BUG-596 P2 判据 2（与判据 1 **方向相反**）：**同名不同 hash** ⇒ 必须仍是两集。
    ///
    /// 生产库实测有这种数据（485《时停手表》E2/E3 同名不同内容）。按名字归并会把它们
    /// 错并成一集、直接丢一集内容 —— 所以判据只能是内容身份，不能是标题。
    #[tokio::test]
    async fn same_title_different_hash_stays_two_episodes_bug596() {
        let s = Store::open(tmp_db("bug596_same_title")).await.unwrap();
        let now = now_secs();
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (600, 11, 'g:600:11', ?1, 2, 0, 'queued', ?2, ?2, NULL, NULL)",
                params![serde_json::to_string(&vec![101i64, 102]).unwrap(), now],
            )
            .await
            .unwrap();
        for (m, cap) in [(101i64, Some("相册甲")), (102i64, None)] {
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, group_id, caption, media_type, mime_type, created_at) \
                     VALUES (?1, ?2, 11, ?3, 'video', 'video/mp4', ?4)",
                    params![600i64, m, cap, now],
                )
                .await
                .unwrap();
        }
        let a = s
            .upsert_media_item("tg", "600:101", "第01集 正片", "video", None, Some(10), None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "600:102", "第01集 正片", "video", None, Some(10), None, None)
            .await
            .unwrap();
        s.set_item_content_hash(a, &"ab".repeat(32)).await.unwrap();
        s.set_item_content_hash(b, &"cd".repeat(32)).await.unwrap();

        let (created, attached) = s.file_items_into_series(&[a, b]).await.unwrap();
        assert_eq!((created, attached), (1, 2));
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_episode", ())
                .await
                .unwrap(),
            2,
            "同名不同内容必须各占一集（按名字归并会丢一集）"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_episode_source", ())
                .await
                .unwrap(),
            0,
            "不同内容不得互相当备用源"
        );
    }

    /// BUG-596 P2 判据 3：入库时 hash 还未知（metadata-first 只有消息身份）⇒ 先各占一集；
    /// 下载完成钩子拿到 hash 后重判，命中则并成一集、**集号回收重排**。
    ///
    /// 这一步是「先入队后下载」架构下的必然形态：占位发生在字节之前，判重只能发生在字节之后。
    #[tokio::test]
    async fn late_hash_merges_and_renumbers_bug596() {
        let s = Store::open(tmp_db("bug596_late_hash")).await.unwrap();
        let now = now_secs();
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (600, 11, 'g:600:11', ?1, 2, 0, 'queued', ?2, ?2, NULL, NULL)",
                params![serde_json::to_string(&vec![101i64, 102]).unwrap(), now],
            )
            .await
            .unwrap();
        for (m, cap) in [(101i64, Some("相册甲")), (102i64, None)] {
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, group_id, caption, media_type, mime_type, created_at) \
                     VALUES (?1, ?2, 11, ?3, 'video', 'video/mp4', ?4)",
                    params![600i64, m, cap, now],
                )
                .await
                .unwrap();
        }
        let a = s
            .upsert_media_item("tg", "600:101", "第01集 正片", "video", None, Some(10), None, None)
            .await
            .unwrap();
        let b = s
            .upsert_media_item("tg", "600:102", "另一条", "video", None, Some(10), None, None)
            .await
            .unwrap();
        s.set_item_content_hash(a, &"ab".repeat(32)).await.unwrap();
        // b 此刻还没有 hash（字节未落盘）⇒ 按消息身份正常占位。
        let (created, attached) = s.file_items_into_series(&[a, b]).await.unwrap();
        assert_eq!((created, attached), (1, 2));
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_episode", ())
                .await
                .unwrap(),
            2,
            "hash 未知时只能按消息身份各占一集"
        );
        let ep_a: i64 = s
            .count_one(
                "SELECT id FROM media_episode WHERE item_id = ?1",
                params![a],
            )
            .await
            .unwrap();
        let no_b: i64 = s
            .count_one(
                "SELECT episode_no FROM media_episode WHERE item_id = ?1",
                params![b],
            )
            .await
            .unwrap();
        assert_eq!(no_b, 2);

        // 下载完成：hash 落库 ⇒ 钩子重判 ⇒ 并进 a 那一集，b 原来的集号回收。
        s.set_item_content_hash(b, &"ab".repeat(32)).await.unwrap();
        assert_eq!(
            s.merge_duplicate_episode_by_hash(b).await.unwrap(),
            Some(ep_a),
            "钩子必须把它并到同内容的那一集"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_episode", ())
                .await
                .unwrap(),
            1,
            "并集后只剩一集"
        );
        assert_eq!(
            s.count_one(
                "SELECT episode_no FROM media_episode WHERE id = ?1",
                params![ep_a],
            )
            .await
            .unwrap(),
            1,
            "剩余那一集必须还在 E1（不得留断层）"
        );
        assert_eq!(
            s.count_one(
                "SELECT episode_id FROM media_episode_source WHERE item_id = ?1",
                params![b],
            )
            .await
            .unwrap(),
            ep_a,
            "后到的条目必须成为该集的备用源"
        );
        // 幂等：再判一次什么都不做（它已经没有自己的集了）。
        assert_eq!(s.merge_duplicate_episode_by_hash(b).await.unwrap(), None);
    }

    /// BUG-441：`cache_task_msg_index` 去重**完全忽略 `series_key`**（BUG-438 修复的回归）。
    /// 一条「先到的无归档轴任务」会遮蔽「后到的筛选归档轴」，同相册被裂成占位剧集 + 筛选剧集两部。
    /// 修复：去重优先级 `(series_key, group)` —— 带归档轴的永远优先于无归档轴的。
    ///
    /// 验牙：本测试在「去重忽略 series_key」的旧逻辑下必 FAIL（101/102 被无键任务 A 认领、
    /// 按 group 建占位剧；103 带键建筛选剧 ⇒ 两部剧）；修复后三条全归 `tg:filter:7` ⇒ 一部剧。
    #[tokio::test]
    async fn cache_task_msg_index_prefers_series_key_over_unkeyed_task_bug441() {
        let s = Store::open(tmp_db("bug441_series_key_priority")).await.unwrap();
        let now = now_secs();
        // 任务 A：组下载，无归档轴（series_key = NULL），先创建（id 更小）——「先下载」。
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (?1, ?2, ?3, ?4, 2, 0, 'queued', ?5, ?5, NULL, NULL)",
                params![
                    600i64,
                    11i64,
                    "g:600:11",
                    serde_json::to_string(&vec![101i64, 102i64]).unwrap(),
                    now
                ],
            )
            .await
            .unwrap();
        // 任务 B：筛选入库，带归档轴，后创建（id 更大），且**包含 A 的全部消息**——「后筛选」。
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, \
                 created_at, updated_at, series_key, series_hint) \
                 VALUES (?1, ?2, ?3, ?4, 3, 0, 'queued', ?5, ?5, 'tg:filter:7', '我的筛选')",
                params![
                    600i64,
                    11i64,
                    "g:600:11-b",
                    serde_json::to_string(&vec![101i64, 102i64, 103i64]).unwrap(),
                    now + 1
                ],
            )
            .await
            .unwrap();
        for (m, cap) in [(101i64, "相册甲"), (102i64, ""), (103i64, "相册丙")] {
            let c: Option<&str> = if cap.is_empty() { None } else { Some(cap) };
            s.conn
                .execute(
                    "INSERT INTO media_message (channel_id, message_id, caption, media_type, mime_type, created_at) \
                     VALUES (?1, ?2, ?3, 'video', 'video/mp4', ?4)",
                    params![600i64, m, c, now],
                )
                .await
                .unwrap();
        }
        let mut ids = Vec::new();
        for m in [101i64, 102, 103] {
            ids.push(
                s.upsert_media_item(
                    "tg",
                    &format!("600:{m}"),
                    if m == 101 { "相册甲" } else { "" },
                    "video",
                    None,
                    Some(10),
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        // 修复前：101/102 被无键任务 A 认领 ⇒ 按 group 建占位剧；103 带键 ⇒ 筛选剧 ⇒ 两部剧。
        // 修复后：series_key 优先 ⇒ 三条全归 tg:filter:7 ⇒ 一部剧。
        let (created, attached) = s.file_items_into_series(&ids).await.unwrap();
        assert_eq!(created, 1, "共享消息必须被筛选归档轴认领，整批落一部剧");
        assert_eq!(attached, 3);
        assert!(
            s.find_series_by_source_key("tg:filter:7").await.unwrap().is_some(),
            "筛选剧集必须存在"
        );
        let total: i64 = s.count_one("SELECT COUNT(*) FROM media_series", ()).await.unwrap();
        assert_eq!(total, 1, "库内只应有一部剧（筛选归档轴那部）");
    }

    /// BUG-1294：**启动自愈不得把无字节条目归成剧集**。
    ///
    /// 生产库实测：入库链路允许「先登记元数据、字节从未落盘」，而自愈不区分
    /// 字节存在性 ⇒ 每次重启都把同一批无字节条目重新归成剧集，删掉又长回来
    /// （2026-12-07 20:18 重启当场复活 4 部）。闸只压 `reconcile_unfiled_items`
    /// 入口：通用归档器 `file_items_into_series` 对字节保持无关（导入/转码复用它，
    /// 全量回归中 9 条分组判据证明强行加闸会打断 T0 语义）。
    #[tokio::test]
    async fn bug1294_reconcile_skips_items_without_bytes() {
        let s = Store::open(tmp_db("bug1294_no_bytes")).await.unwrap();
        let with_bytes = s
            .upsert_media_item("local", "/v/有字节.mp4", "有字节", "video", Some("/v/有字节.mp4"), Some(10), None, None)
            .await
            .unwrap();
        let no_bytes = s
            .upsert_media_item("tg", "-100:77", "无字节", "video", None, Some(375_222_942), None, None)
            .await
            .unwrap();

        let (found, created, _attached, skipped) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!(found, 1, "只有已落盘的条目才进入归集范围");
        assert_eq!(created, 1, "有字节的那条应当正常成剧");
        assert_eq!(skipped, 1, "无字节条目应计入跳过，而不是静默消失");
        assert!(
            s.item_is_claimed(with_bytes).await.unwrap(),
            "有字节条目必须被归集"
        );
        assert!(
            !s.item_is_claimed(no_bytes).await.unwrap(),
            "无字节条目绝不能被归集 —— 否则浏览面长出「有剧集、没视频」的空壳"
        );
        let total: i64 = s.count_one("SELECT COUNT(*) FROM media_series", ()).await.unwrap();
        assert_eq!(total, 1, "库内只应有那部有字节的剧");
    }

    /// BUG-304 判据 1（引擎半）：「零认领」的判定必须看**三张**认领表 ——
    /// 只查 `media_episode` 会把「挂图 / 备用源」误报成未归档（BUG-296 根因③、
    /// BUG-255 同源：只看一张表就下结论）。
    #[tokio::test]
    async fn reconcile_unfiled_items_counts_only_zero_claim_items_bug304() {
        let s = Store::open(tmp_db("bug304_reconcile")).await.unwrap();
        // A：真正零认领（应被找出并归集）。
        let a = s
            .upsert_media_item("local", "/v/散片.mp4", "散片", "video", Some("/v/散片.mp4"), Some(10), None, None)
            .await
            .unwrap();
        // B：已是分集主条目（media_episode 认领）。
        let b = s
            .upsert_media_item("local", "/v/正片.mp4", "正片", "video", Some("/v/正片.mp4"), Some(10), None, None)
            .await
            .unwrap();
        // C：只是某集的挂图（media_episode_image 认领，BUG-168）。
        let c = s
            .upsert_media_item("local", "/v/封面.jpg", "封面", "photo", Some("/v/封面.jpg"), Some(10), None, None)
            .await
            .unwrap();
        // D：只是某集的备用来源（media_episode_source 认领，BUG-039）。
        let d = s
            .upsert_media_item("local", "/v/备用.mp4", "备用", "video", Some("/v/备用.mp4"), Some(10), None, None)
            .await
            .unwrap();
        let sid = s.create_series("宿主剧", None, "series", None, None).await.unwrap();
        let eid = s.add_episode(sid, b, 1, 1).await.unwrap();
        s.add_episode_image(eid, c).await.unwrap();
        s.attach_episode_source(eid, d).await.unwrap();

        let (found, created, attached, skipped) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!((found, skipped), (1, 0), "只有 A 是零认领；B/C/D 各有一张认领表；A 是 video（可分集）");
        assert_eq!((created, attached), (1, 1), "A 应被归集成一个单集剧集");
        // A 必须真的落进 `item:{id}` 键的剧集（不只是计数对）。
        let a_sid = s
            .find_series_by_source_key(&format!("item:{a}"))
            .await
            .unwrap()
            .expect("A 应被归集进 item:{id} 键的剧集");
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![a_sid, a],
            )
            .await
            .unwrap(),
            1,
            "A 必须真的挂在剧集槽位上"
        );
        // A 归集后不再零认领 ⇒ 再跑一次 found=0（幂等，也是「不变量」的表述）。
        let (found2, _c2, _a2, _s2) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!(found2, 0, "归集后不得再报未归档（幂等）");
        // B/C/D 未被移动：仍在原槽位 / 原挂图 / 原备用源上。
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND item_id = ?2",
                params![sid, b],
            )
            .await
            .unwrap(),
            1,
            "B 不得被归集逻辑搬走"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode_image WHERE item_id = ?1",
                params![c],
            )
            .await
            .unwrap(),
            1,
            "C 的挂图认领不得被误判为未归档"
        );
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode_source WHERE item_id = ?1",
                params![d],
            )
            .await
            .unwrap(),
            1,
            "D 的备用源认领不得被误判为未归档"
        );
    }

    /// 非可分集 kind（文档/音频…）必须被**预先跳过**，而不是尝试后被触发器
    /// ABORT 再回滚 —— `trg_media_episode_media_only` 决定它们永远挂不上剧集，
    /// 它们的「家」是文件域分类墙。反向证伪：去掉 kind 预切 ⇒ found=2（把 file
    /// 也算进候选）⇒ 本测试红。
    #[tokio::test]
    async fn reconcile_skips_non_episodic_kinds_bug304() {
        let s = Store::open(tmp_db("bug304_nonepisodic")).await.unwrap();
        let video = s
            .upsert_media_item("local", "/v/a.mp4", "可归集", "video", Some("/v/a.mp4"), Some(10), None, None)
            .await
            .unwrap();
        let doc = s
            .upsert_media_item("local", "/v/a.pdf", "文档", "file", Some("/v/a.pdf"), Some(10), None, None)
            .await
            .unwrap();
        let (found, created, attached, skipped) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!(
            (found, skipped),
            (1, 1),
            "只有 video/photo 进候选；file 记入 skipped，不尝试"
        );
        assert_eq!((created, attached), (1, 1), "video 正常归集");
        // 文档不得被塞进任何剧集，也不得留下为它造的空壳剧集。
        assert_eq!(
            s.count_one(
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![doc],
            )
            .await
            .unwrap(),
            0,
            "文档不是分集条目（trg_media_episode_media_only）"
        );
        assert_eq!(
            s.count_one("SELECT COUNT(*) FROM media_series", ())
                .await
                .unwrap(),
            1,
            "不得为文档留下空壳剧集（只有 video 的那一个）"
        );
        let _ = video;
    }

    /// 兜底标题必须**如实说明这是哪一条**（`未命名视频 #12`），而不是拿内部标识
    /// 伪装标题（BUG-154 裁定的是后者）。
    #[test]
    fn fallback_series_title_is_identifiable_bug304() {
        assert_eq!(fallback_series_title("真实标题", "video", 12), "真实标题");
        assert_eq!(fallback_series_title("  真实标题  ", "video", 12), "真实标题");
        assert_eq!(fallback_series_title("", "video", 12), "未命名视频 #12");
        assert_eq!(fallback_series_title("  ", "photo", 7), "未命名图片 #7");
        assert_eq!(fallback_series_title("", "audio", 7), "未命名音频 #7");
        assert_eq!(fallback_series_title("", "file", 7), "未命名内容 #7");
    }

    /// BUG-304 判据 1（查询半）：`unassigned=true` 必须报**三表全空**的条目 ——
    /// 只查 `media_episode` 会把挂图 / 备用源误报成「未归档」（BUG-296 根因③）。
    /// 反向证伪：谓词退回单表形态 ⇒ 挂图条目被报出来 ⇒ 本测试红。
    #[tokio::test]
    async fn unassigned_query_uses_three_table_zero_claim_bug304() {
        let s = Store::open(tmp_db("bug304_unassigned")).await.unwrap();
        // 宿主剧集 + 一集。
        let host = s
            .upsert_media_item("local", "/v/正片.mp4", "正片", "video", Some("/v/正片.mp4"), Some(10), None, None)
            .await
            .unwrap();
        let sid = s.create_series("宿主", None, "series", None, None).await.unwrap();
        let eid = s.add_episode(sid, host, 1, 1).await.unwrap();
        // 挂图条目（只进 media_episode_image）与备用源条目（只进 media_episode_source）。
        let img = s
            .upsert_media_item("local", "/v/图.jpg", "图", "photo", Some("/v/图.jpg"), Some(10), None, None)
            .await
            .unwrap();
        let alt = s
            .upsert_media_item("local", "/v/备.mp4", "备", "video", Some("/v/备.mp4"), Some(10), None, None)
            .await
            .unwrap();
        s.add_episode_image(eid, img).await.unwrap();
        s.attach_episode_source(eid, alt).await.unwrap();
        // 真孤儿：三张表全空。
        let orphan = s
            .upsert_media_item("local", "/v/孤儿.mp4", "孤儿", "video", Some("/v/孤儿.mp4"), Some(10), None, None)
            .await
            .unwrap();

        let q = ItemQuery {
            unassigned: true,
            limit: 100,
            ..Default::default()
        };
        let ids: Vec<i64> = s
            .list_media_items(&q)
            .await
            .unwrap()
            .iter()
            .map(|it| it.id)
            .collect();
        assert_eq!(
            ids,
            vec![orphan],
            "unassigned 只报三表全空的条目；挂图/备用源已有归属，不是孤儿"
        );
        assert_eq!(
            s.count_media_items(&q).await.unwrap(),
            1,
            "count 与 list 必须同一谓词"
        );
        // 归集之后 ⇒ 查询归零（这就是判据 1 的「total = 0」）。
        let (found, ..) = s.reconcile_unfiled_items().await.unwrap();
        assert_eq!(found, 1, "归集范围必须正好是查出来的那一条");
        assert_eq!(
            s.list_media_items(&q).await.unwrap().len(),
            0,
            "归集后不得再报未归档（不变量）"
        );
    }

    /// BUG-315：条目明细层透传条目级**信息**（caption/file_name/size/msg_date/media_type/
    /// duration）与**传输态**（started_at/accum_ms，来源 cache_task_item_wall）。审计三态
    /// （state/has_bytes）语义不变。反向证伪：series 级清单（task_id=None）不透传 started_at。
    #[tokio::test]
    async fn manifest_entries_transmits_info_and_transfer_state_bug315() {
        let s = Store::open(tmp_db("bug315_manifest_info")).await.unwrap();
        let chat = 700i64;
        let msg = 555i64;
        // 信息层：media_message 带标题/文件名/大小/时间/类型/时长。
        s.upsert_message(
            chat,
            msg,
            Some("我的标题"),
            Some("video/mp4"),
            Some(123456),
            Some("video"),
            Some(1_700_000_000),
            Some(120),
            None,
            Some("clip.mp4"),
        )
        .await
        .unwrap();
        // 任务级清单（task_id 有值）⇒ 透传全部新字段。
        let task = insert_task(&s, chat, "g:700:9", &[msg], "running").await;
        // 传输态：开一条在途尝试（必须复用真实 task id，否则 cache_task_item_wall
        // 按 task_id 查不到该行）⇒ started_at 有值、accum_ms 默认 0。
        s.begin_item_wall_attempt(task, msg).await.unwrap();
        let m = s.task_group_manifest(task).await.unwrap().expect("task exists");
        let e = m
            .entries
            .iter()
            .find(|e| e.message_id == msg)
            .expect("entry present");
        assert_eq!(e.caption.as_deref(), Some("我的标题"), "caption 必须透传");
        assert_eq!(e.file_name.as_deref(), Some("clip.mp4"), "file_name 必须透传");
        assert_eq!(e.size, Some(123456), "size 必须透传");
        assert_eq!(e.msg_date, Some(1_700_000_000), "msg_date 必须透传");
        assert_eq!(e.media_type.as_deref(), Some("video"), "media_type 必须透传");
        assert_eq!(e.duration, Some(120), "duration 必须透传");
        assert!(e.started_at.is_some(), "在途尝试的 started_at 必须透传");
        assert!(e.accum_ms.is_some(), "accum_ms 必须透传（默认 0）");
        // 反向证伪：series 级清单 task_id=None 不查墙钟 ⇒ started_at 恒 None。
        let entries_none = s.manifest_entries(chat, &[msg], None).await.unwrap();
        assert!(
            entries_none[0].started_at.is_none(),
            "series 路径 task_id=None ⇒ started_at 恒 None"
        );
    }

    // ---- D22-A②/A⑥（BUG-296/292）：组清单派生 + 人工拆剧 ----

    /// 插一条 cache_task，返回其 id（组清单夹具共用）。
    ///
    /// `key` 是 `cache_task.item_key` —— 剧集级清单靠它（与 `media_series.source_key`
    /// 同一把）找回同部剧的全部批次，故用例必须写真键，不能一律用相册键。
    async fn insert_task(s: &Store, chat: i64, key: &str, msgs: &[i64], status: &str) -> i64 {
        let items = serde_json::to_string(msgs).unwrap();
        let total = msgs.len() as i64;
        s.conn
            .execute(
                "INSERT INTO cache_task (chat_id, group_id, item_key, items, total, done, status, created_at, updated_at)
                 VALUES (?1, NULL, ?2, ?3, ?4, ?4, ?5, ?6, ?6)",
                params![chat, key, items, total, status, now_secs()],
            )
            .await
            .unwrap();
        scalar_i64(&s.conn, "SELECT id FROM cache_task ORDER BY id DESC LIMIT 1").await
    }

    /// D22-A②（BUG-296 判据 2）：任务级组清单报三态，`done` **不再**等于「都进剧集」。
    #[tokio::test]
    async fn task_group_manifest_derives_three_states_bug296() {
        let s = Store::open(tmp_db("task_manifest")).await.unwrap();
        let chat = 900i64;
        let msgs: Vec<i64> = vec![401, 402, 403, 404];
        let task = insert_task(&s, chat, "g:900:77", &msgs, "done").await;
        let sid = s
            .create_series("某剧", None, "series", None, Some("tg:named:900:某剧"))
            .await
            .unwrap();
        // 401 已编入；402 已登记未编入；403/404 无条目。
        let a = s
            .upsert_media_item("tg", "900:401", "A", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode(sid, a, 1, 1).await.unwrap();
        s.upsert_media_item("tg", "900:402", "B", "video", None, None, None, None)
            .await
            .unwrap();

        let m = s.task_group_manifest(task).await.unwrap().expect("task exists");
        assert_eq!((m.total, m.slotted, m.registered_unslotted, m.missing), (4, 1, 1, 2));
        assert_eq!(m.gap, 3, "无挂图 ⇒ 真缺口 = 未编入 3");
        // 判据 2：`done=4/4` 的任务不得被报成「全部已入库」。
        assert_ne!(m.slotted, 4, "done 是消息计数，不是编入计数");
        assert_eq!(s.task_group_manifest(999_999).await.unwrap(), None, "任务不存在 ⇒ None");
    }

    /// D22-A②（BUG-296）：剧集级组清单 —— 序号全集取**覆盖该剧消息的任务并集**（分批缓存合成一部）。
    #[tokio::test]
    async fn series_group_manifest_unions_batches_and_counts_states_bug296() {
        let s = Store::open(tmp_db("series_manifest")).await.unwrap();
        let chat = 910i64;
        // 两批缓存（EP1-5 / EP6-10）→ 同一部剧（D22-A① 组键统一的落点）：
        // 两批**同键**（`tg:named:910:某剧`），故第二批即便整批未编入也能被找回。
        insert_task(&s, chat, "tg:named:910:某剧", &(301..=305).collect::<Vec<_>>(), "done").await;
        insert_task(&s, chat, "tg:named:910:某剧", &(306..=310).collect::<Vec<_>>(), "interrupted")
            .await;
        let sid = s
            .create_series("某剧", None, "series", None, Some("tg:named:910:某剧"))
            .await
            .unwrap();
        // 3 条已编入
        for (i, m) in (301..=303).enumerate() {
            let id = s
                .upsert_media_item("tg", &format!("{chat}:{m}"), "v", "video", None, None, None, None)
                .await
                .unwrap();
            s.add_episode(sid, id, 1, (i as i64) + 1).await.unwrap();
        }
        // 2 条已登记未编入
        for m in 304..=305 {
            s.upsert_media_item("tg", &format!("{chat}:{m}"), "v", "video", None, None, None, None)
                .await
                .unwrap();
        }
        // 其余 5 条（306..=310）无条目。
        let m = s.series_group_manifest(sid).await.unwrap();
        assert_eq!(m.total, 10, "两批并集 = 10（分批缓存合成一部）");
        assert_eq!(m.task_ids.len(), 2, "两批任务都参与合成");
        assert_eq!((m.slotted, m.registered_unslotted, m.missing), (3, 2, 5));
        assert_eq!(m.image_count, 0);
        assert_eq!(m.gap, 7, "无挂图 ⇒ 真缺口 = 未编入 7");
    }

    /// D22-A②（BUG-296 §复报补充 红线，**反向证伪**）：真缺口必须**先减挂图**。
    ///
    /// 夹具复刻「10 条消息 = 1 视频 + 9 图」的**设计形态**：图片按 BUG-049 不落盘、作为
    /// 集级挂图存在，故它们天然没有槽位。不减挂图会把这一类错报成「丢了 9 集」。
    /// **反向证伪**：把 `gap` 改成 `total - slotted`（不减 `image_count`）⇒ 本断言 0 变 9 ⇒ FAIL。
    #[tokio::test]
    async fn manifest_gap_subtracts_images_bug296() {
        let s = Store::open(tmp_db("manifest_gap")).await.unwrap();
        let chat = 920i64;
        let msgs: Vec<i64> = (401..=410).collect();
        let task = insert_task(&s, chat, "g:920:81", &msgs, "done").await;
        let sid = s
            .create_series("图集剧", None, "series", None, Some("tg:named:920:图集剧"))
            .await
            .unwrap();
        // 1 条视频编入 S1E1
        let vid = s
            .upsert_media_item("tg", "920:401", "v", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode(sid, vid, 1, 1).await.unwrap();
        let ep_id =
            scalar_i64(&s.conn, &format!("SELECT id FROM media_episode WHERE series_id = {sid}")).await;
        // 9 张图挂在该集下（有 media_item 行、无槽位 = 设计）
        for m in 402..=410 {
            let img = s
                .upsert_media_item("tg", &format!("{chat}:{m}"), "p", "photo", None, None, None, None)
                .await
                .unwrap();
            s.conn
                .execute(
                    "INSERT INTO media_episode_image (episode_id, item_id, sort_no, created_at) \
                     VALUES (?1, ?2, ?3, ?4)",
                    params![ep_id, img, m - 402, now_secs()],
                )
                .await
                .unwrap();
        }
        let m = s.task_group_manifest(task).await.unwrap().unwrap();
        assert_eq!((m.total, m.slotted, m.registered_unslotted, m.missing), (10, 1, 9, 0));
        assert_eq!(m.image_count, 9, "9 张集级挂图");
        assert_eq!(
            m.gap, 0,
            "图集是设计不是丢失：真缺口 = 未编入 9 − 挂图 9 = 0（不减挂图会错报 9）"
        );
    }

    /// D22-A⑥（BUG-292 误并出口）：拆剧移入**新建手工剧集**，源保留其余，搬走的条目记墓碑。
    #[tokio::test]
    async fn split_series_moves_to_manual_series_and_tombstones_source_bug292() {
        let s = Store::open(tmp_db("split_series")).await.unwrap();
        let sid = s
            .create_series("误并剧", None, "series", None, Some("tg:named:930:某剧"))
            .await
            .unwrap();
        let mut ids = Vec::new();
        for (i, m) in [101i64, 102, 103].iter().enumerate() {
            let id = s
                .upsert_media_item("tg", &format!("930:{m}"), "v", "video", None, None, None, None)
                .await
                .unwrap();
            s.add_episode(sid, id, 1, (i as i64) + 1).await.unwrap();
            ids.push(id);
        }
        let c = ids[2];

        let rep = s
            .split_series(sid, &[c], Some("另一部剧"), None, None)
            .await
            .unwrap()
            .expect("给定条目在源剧集里 ⇒ 必须真的拆");
        assert_eq!(rep.moved, 1);
        // 新剧集必须是**手工**剧集（source_key = NULL），否则自动路径会按 key 并回来。
        assert_eq!(
            s.series_source_key(rep.new_series_id).await.unwrap(),
            None,
            "拆出的新剧集必须是手工剧集"
        );
        // 新剧集里从头编号为 S1E1。
        let new_eps = s.get_series(rep.new_series_id).await.unwrap().unwrap().episodes;
        assert_eq!(new_eps.len(), 1);
        assert_eq!(
            (new_eps[0].item_id, new_eps[0].season, new_eps[0].episode_no),
            (c, 1, 1),
            "拆出的分集在新剧集里重排为 S1E1"
        );
        // 源剧集保留其余两条。
        assert_eq!(
            s.get_series(sid).await.unwrap().unwrap().episodes.len(),
            2,
            "源剧集保留其余分集"
        );
        // 墓碑 + 自动路径不得编回（BUG-126）。
        assert!(
            s.removed_item_ids(sid).await.unwrap().contains(&c),
            "搬走的条目必须在源剧集留墓碑"
        );
        assert_eq!(
            s.append_episodes_ranged(sid, 1, &[(c, None)]).await.unwrap(),
            0,
            "自动路径不得把拆走的条目再编回源剧集"
        );
        // 空 itemIds / 不存在的条目 ⇒ no-op（None），不改库。
        assert!(s
            .split_series(sid, &[], None, None, None)
            .await
            .unwrap()
            .is_none());
        assert!(s
            .split_series(sid, &[999_999], None, None, None)
            .await
            .unwrap()
            .is_none());
    }

    /// BUG-753：读某来源的跳过区间（`item_id` = 播放来源条目 id）。
    /// 来源不存在于 `skipSegmentsBySource` ⇒ 该来源全集可播（空）。
    fn segs_of(ep: &EpisodeView, item_id: i64) -> Vec<SkipSegment> {
        ep.skip_segments_by_source
            .iter()
            .find(|s| s.item_id == item_id)
            .map(|s| s.skip_segments.clone())
            .unwrap_or_default()
    }

    /// BUG-496：单集级「分段播放窗口」（前跳 / 后跳秒数）的存取与三态契约。
    ///
    /// BUG-490 错把跳帧放到了**剧集级**（media_series），BUG-496 裁定它属于单集：
    /// 跳帧是针对单个视频（集）的头尾裁剪。本用例全走**生产路径**
    /// （`update_episode` 写入 → `get_series` 读回分集），不直连 SQL：
    /// 直连只能证明列存在，证明不了「PATCH 的三态语义」和「脏值防线」真的生效。
    #[tokio::test]
    async fn bug496_episode_skip_window_roundtrip() {
        let path = tmp_db("bug496_ep_skip_window");
        let store = Store::open(&path).await.unwrap();
        let sid = store
            .create_series("S", None, "series", None, None)
            .await
            .unwrap();
        let iid = store
            .upsert_media_item("local", "D:/x/a.mp4", "标题", "video", None, None, None, None)
            .await
            .unwrap();
        let ep = store.add_episode(sid, iid, 1, 1).await.unwrap();

        // ① 缺省：无跳过 ⇒ skip_segments = None。
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert!(segs_of(&d.episodes[0], iid).is_empty());

        // ② 写入单段 [30,90] ⇒ 读回整列。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 30, end: 90 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(segs_of(&d.episodes[0], iid), vec![SkipSegment { start: 30, end: 90 }]);

        // ③ 脏值：end<=start ⇒ 该段丢弃 ⇒ 整段清空（None）。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 60, end: 50 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert!(segs_of(&d.episodes[0], iid).is_empty(), "end<=start 段必须丢弃，不得裁光");

        // ④ 负数钳制到 0：[-5,100] ⇒ [0,100]。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: -5, end: 100 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(segs_of(&d.episodes[0], iid), vec![SkipSegment { start: 0, end: 100 }]);

        // ⑤ 显式清空（null）⇒ None。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(None),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert!(segs_of(&d.episodes[0], iid).is_empty());

        // ⑥ 缺省=不改：先写 [20,80]，再发空 EpisodeEdit ⇒ 原样保留。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 20, end: 80 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        store.update_episode(ep, &EpisodeEdit::default()).await.unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(segs_of(&d.episodes[0], iid), vec![SkipSegment { start: 20, end: 80 }], "缺省不得覆盖现有段");

        // ⑦ D2 合并重叠：[10,30]+[20,40] ⇒ [10,40]。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![
                        SkipSegment { start: 10, end: 30 },
                        SkipSegment { start: 20, end: 40 },
                    ])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(segs_of(&d.episodes[0], iid), vec![SkipSegment { start: 10, end: 40 }], "重叠段必须合并");

        // ⑧ 全集覆盖拒绝落库：duration=100 时写 [0,100] 覆盖全集 ⇒ Err。
        store.conn.execute("UPDATE media_item SET duration=100 WHERE id=?", params![iid]).await.unwrap();
        let r = store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 0, end: 100 }])),
                    ..Default::default()
                },
            )
            .await;
        assert!(r.is_err(), "全集覆盖必须被拒绝落库");
    }

    /// BUG-753：跳过区间必须**按来源隔离**。
    ///
    /// 这是本 BUG 的核心判据：同一集的两个来源是不同文件、不同时长，区间必须各自持有。
    /// 旧实现（集级单列）会把 A 的区间套到 B 上 —— 跳过的是 B 里正确的内容，且界面无感。
    /// 用例覆盖：写入互不影响、时长按来源校验、非本集来源拒绝、清空只清一个来源。
    #[tokio::test]
    async fn bug753_skip_segments_are_per_source() {
        let path = tmp_db("bug753_skip_per_source");
        let store = Store::open(&path).await.unwrap();
        let sid = store
            .create_series("S", None, "series", None, None)
            .await
            .unwrap();
        // A 源 90 秒、B 源 600 秒 —— 时长不同正是「必须按来源隔离」的根因。
        let a = store
            .upsert_media_item("local", "D:/x/a.mp4", "A", "video", None, None, None, None)
            .await
            .unwrap();
        let b = store
            .upsert_media_item("local", "D:/x/b.mp4", "B", "video", None, None, None, None)
            .await
            .unwrap();
        store
            .conn
            .execute("UPDATE media_item SET duration=90 WHERE id=?", params![a])
            .await
            .unwrap();
        store
            .conn
            .execute("UPDATE media_item SET duration=600 WHERE id=?", params![b])
            .await
            .unwrap();
        let ep = store.add_episode(sid, a, 1, 1).await.unwrap();
        store.attach_episode_source(ep, b).await.unwrap();

        // ① 写 A（缺省来源 = 主条目）⇒ B 上不得出现任何区间。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 0, end: 20 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(segs_of(&d.episodes[0], a), vec![SkipSegment { start: 0, end: 20 }]);
        assert!(
            segs_of(&d.episodes[0], b).is_empty(),
            "写 A 不得在 B 上产生区间（旧集级单列正是在这里误伤）"
        );

        // ② 显式写 B ⇒ 两组独立共存，互不覆盖。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 300, end: 360 }])),
                    skip_source_item_id: Some(b),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert_eq!(
            segs_of(&d.episodes[0], a),
            vec![SkipSegment { start: 0, end: 20 }],
            "写 B 不得改动 A"
        );
        assert_eq!(
            segs_of(&d.episodes[0], b),
            vec![SkipSegment { start: 300, end: 360 }]
        );

        // ③ 校验用**该来源**时长：[0,300] 对 90 秒的 A 是全覆盖 ⇒ 拒绝；
        //    同样的秒数对 600 秒的 B 是合法区间（上面 ② 已写入成功）。
        let r = store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 0, end: 300 }])),
                    ..Default::default()
                },
            )
            .await;
        assert!(r.is_err(), "A 源 90 秒被 [0,300] 全覆盖必须拒绝落库");

        // ④ 非本集来源 ⇒ 拒绝（不得静默把区间写到别集的条目上）。
        let other = store
            .upsert_media_item("local", "D:/x/c.mp4", "C", "video", None, None, None, None)
            .await
            .unwrap();
        let r = store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 0, end: 10 }])),
                    skip_source_item_id: Some(other),
                    ..Default::default()
                },
            )
            .await;
        assert!(r.is_err(), "非本集来源必须拒绝");

        // ⑤ 清空只清指定来源：A 清空后 B 仍在。
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(None),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(sid).await.unwrap().unwrap();
        assert!(segs_of(&d.episodes[0], a).is_empty());
        assert_eq!(
            segs_of(&d.episodes[0], b),
            vec![SkipSegment { start: 300, end: 360 }],
            "清 A 不得连带清 B"
        );
    }

    /// BUG-496：**迁移** —— BUG-490 旧库中 `media_series` 上的跳过窗口，必须从剧集级
    /// **下推**到该系列每一集的 `media_episode`，且 `media_series` 上残留的两列被删除。
    ///
    /// 为什么非测不可：`migrate()` 的数据下推与 DROP 分支只有「490 旧库」才能走到；
    /// 全新库（列本就在 episode 上、series 上从没有）永远走不到。而这条分支写错，
    /// 要么丢数据、要么 `Store::open` 失败回落空库 —— 即线上「数据全没了」。这是唯一防线。
    #[tokio::test]
    async fn bug496_migrate_down_series_skip_to_episodes() {
        let path = tmp_db("bug496_migrate_down");
        // 手工造一个「BUG-490 时代」的库：media_series **带** skip 两列并已有值，
        // media_episode 还**没有**这两列（无 skip 的 episode 结构）。
        {
            let db = libsql::Builder::new_local(&path).build().await.unwrap();
            let conn = db.connect().unwrap();
            conn.execute_batch(
                "CREATE TABLE media_series (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     title TEXT NOT NULL,
                     description TEXT,
                     kind TEXT NOT NULL DEFAULT 'series',
                     poster TEXT,
                     year INTEGER,
                     source_key TEXT,
                     skip_start_sec INTEGER,
                     skip_end_sec INTEGER,
                     created_at INTEGER NOT NULL,
                     updated_at INTEGER NOT NULL
                 );
                 CREATE TABLE media_episode (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     series_id INTEGER NOT NULL,
                     item_id INTEGER NOT NULL,
                     season INTEGER NOT NULL DEFAULT 1,
                     episode_no INTEGER NOT NULL DEFAULT 1,
                     title TEXT,
                     UNIQUE(series_id, season, episode_no)
                 );
                 INSERT INTO media_series (title, kind, skip_start_sec, skip_end_sec, created_at, updated_at)
                     VALUES ('老剧', 'series', 10, 70, 1, 1);
                 INSERT INTO media_episode (series_id, item_id, season, episode_no)
                     VALUES (1, 1, 1, 1);",
            )
            .await
            .unwrap();
        }
        // 走**生产入口**打开：migrate() 若下推/DROP 失败，这里直接 Err（＝线上回落空库）。
        let store = Store::open(&path).await.unwrap();
        let d = store
            .get_series(1)
            .await
            .unwrap()
            .expect("迁移不得影响既有剧集/分集");
        assert_eq!(d.series.title, "老剧");
        // 分集**继承**了剧集级原设的跳过窗口，并被 657A 迁移**取反**为多段不播区间：
        // 旧 [10,70] 是「播放窗口」（裁头去尾），新 skip_segments 存不播区间 = [{0,10},{70,∞}]。
        // ∞ = i64::MAX 由播放器按真实 duration 钳制为 [{0,10},{70,dur}]，播放中段 [10,70] 不变。
        assert_eq!(
            segs_of(&d.episodes[0], d.episodes[0].item_id),
            vec![
                SkipSegment { start: 0, end: 10 },
                SkipSegment { start: 70, end: i64::MAX },
            ]
        );
        // media_series 上两列已被删除：pragma_table_info 必须查不到。
        let has_start = scalar_i64(
            &store.conn,
            "SELECT COUNT(*) FROM pragma_table_info('media_series') WHERE name = 'skip_start_sec'",
        )
        .await;
        let has_end = scalar_i64(
            &store.conn,
            "SELECT COUNT(*) FROM pragma_table_info('media_series') WHERE name = 'skip_end_sec'",
        )
        .await;
        assert_eq!(has_start, 0, "media_series.skip_start_sec 必须已删除");
        assert_eq!(has_end, 0, "media_series.skip_end_sec 必须已删除");
        // media_episode 上旧单窗口两列已被 657A 删除（全量切换、杜绝双源）。
        let ep_has_old = scalar_i64(
            &store.conn,
            "SELECT COUNT(*) FROM pragma_table_info('media_episode') WHERE name = 'skip_start_sec'",
        )
        .await;
        assert_eq!(ep_has_old, 0, "media_episode.skip_start_sec 必须已删除（657A 全量切换）");
        let ep_has_seg = scalar_i64(
            &store.conn,
            "SELECT COUNT(*) FROM pragma_table_info('media_episode') WHERE name = 'skip_segments'",
        )
        .await;
        assert_eq!(ep_has_seg, 0, "media_episode.skip_segments 必须已删除（BUG-753 全量切换到按来源表）");
        // 且分集上的 skip_segments **可写** —— 证明迁移后列是真的，而不是恰好读到 None。
        let ep = d.episodes[0].id;
        store
            .update_episode(
                ep,
                &EpisodeEdit {
                    skip_segments: Some(Some(vec![SkipSegment { start: 15, end: 75 }])),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let d = store.get_series(1).await.unwrap().unwrap();
        assert_eq!(
            segs_of(&d.episodes[0], d.episodes[0].item_id),
            vec![SkipSegment { start: 15, end: 75 }]
        );
    }

    // ────────── BUG-1162：散片（已入库未挂分集）可直接重归 ──────────

    /// 用户报「修正归属」对已入库条目报『尚未归入任何剧集分集，请先入库再重归』
    /// ——自相矛盾：条目已在库，正是要给它归集。旧实现在 move_item_in_tx 前置
    /// return Err("item not in any episode")，前端按 `media_item` 已登记放行，
    /// 于是必然撞 409。现在散片应直接成为目标集主条目，不重下字节、不改标题。
    #[tokio::test]
    async fn bug1162_loose_item_can_refile_to_slot() {
        let s = Store::open(tmp_db("bug1162_loose")).await.unwrap();
        let dst = s.create_series("重归目标", None, "series", None, None).await.unwrap();
        let loose = s
            .upsert_media_item("tg", "-100:2895", "原样标题", "video", Some("D:/x/loose.mp4"), None, None, None)
            .await
            .unwrap();
        // 前置事实：条目在 media_item、字节在盘，但无任何 media_episode 挂位。
        assert_eq!(
            scalar_i64(&s.conn, &format!("SELECT COUNT(*) FROM media_episode WHERE item_id = {loose}")).await,
            0,
            "夹具必须是真散片"
        );

        let rep = s.move_item_to_slot(loose, dst, 2, 7).await.unwrap();
        assert!(!rep.became_secondary, "散片落位应成为目标集主条目");
        assert_eq!(
            s.row_opt(
                "SELECT item_id FROM media_episode WHERE series_id = ?1 AND season = 2 AND episode_no = 7",
                params![dst],
            ).await.unwrap().map(|r| r.get::<i64>(0).unwrap()),
            Some(loose),
            "散片必须落在第二季第 7 集"
        );
        // 标题保持原样 —— 重归只改归属，绝不写 media_item.title（BUG-1114）。
        let got = s.get_media_item(loose).await.unwrap().unwrap();
        assert_eq!(got.title, "原样标题", "重归不得改标题");
    }

    // ────────── BUG-771：源级移动到指定集 / 拆分到指定集 ──────────

    /// 取某剧集某集号上的主条目 id（0 = 该槽位空）。BUG-771 的落位判据。
    async fn item_at(s: &Store, series_id: i64, episode_no: i64) -> i64 {
        s.row_opt(
            "SELECT item_id FROM media_episode WHERE series_id = ?1 AND season = 1 AND episode_no = ?2",
            params![series_id, episode_no],
        )
        .await
        .unwrap()
        .map(|r| r.get::<i64>(0).unwrap())
        .unwrap_or(0)
    }

    /// 判定 1（BUG-771）：目标槽空闲 ⇒ 条目改归属成为该集**主条目**，源集变空则删行。
    #[tokio::test]
    async fn bug771_move_item_to_free_slot_rehomes_primary() {
        let s = Store::open(tmp_db("bug771_free")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let item_a = s
            .upsert_media_item("local", "D:/x/bug771_free_a.mp4", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let item_b = s
            .upsert_media_item("local", "D:/x/bug771_free_b.mp4", "b", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode_ranged(src, item_a, 1, 1, None).await.unwrap();
        s.add_episode_ranged(dst, item_b, 1, 1, None).await.unwrap();

        let rep = s.move_item_to_slot(item_a, dst, 1, 2).await.unwrap();
        assert!(!rep.became_secondary, "目标槽空闲 ⇒ 必须成为主条目，不得降级为备用源");
        assert_eq!(item_at(&s, dst, 2).await, item_a, "条目必须落在目标剧集第 2 集");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {src}")
            )
            .await,
            0,
            "源集既无主源也无备用源 ⇒ 幽灵集行必须删除"
        );
        assert!(s.series_exists(src).await.unwrap(), "源剧集本身保留，不擅自删剧");
    }

    /// BUG-956 链 A 回归：唯一视频移走、原集清空删除时，挂图必须**随迁**到落位集，
    /// 绝不级联删光（1078 实证：整本相册 9 张图随幽灵集行消失，无墓碑无提示）。
    #[tokio::test]
    async fn bug956_move_away_rehomes_album_images_to_destination() {
        let s = Store::open(tmp_db("bug956_rehome")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let item_a = s
            .upsert_media_item("local", "D:/x/bug956_a.mp4", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let item_b = s
            .upsert_media_item("local", "D:/x/bug956_b.mp4", "b", "video", None, None, None, None)
            .await
            .unwrap();
        let photo1 = s
            .upsert_media_item("local", "D:/x/bug956_p1.jpg", "p1", "photo", None, None, None, None)
            .await
            .unwrap();
        let photo2 = s
            .upsert_media_item("local", "D:/x/bug956_p2.jpg", "p2", "photo", None, None, None, None)
            .await
            .unwrap();
        let ep_src = s.add_episode_ranged(src, item_a, 1, 1, None).await.unwrap();
        let ep_dst = s.add_episode_ranged(dst, item_b, 1, 1, None).await.unwrap();
        s.add_episode_image(ep_src, photo1).await.unwrap();
        s.add_episode_image(ep_src, photo2).await.unwrap();

        // 目标槽已占 ⇒ item_a 并入 dst EP1 备用源，src EP1 清空删除。
        let rep = s.move_item_to_slot(item_a, dst, 1, 1).await.unwrap();
        assert!(rep.became_secondary, "目标槽已占 ⇒ 并入备用来源（既有语义）");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {src}")
            )
            .await,
            0,
            "源集清空后删除（既有语义不变）"
        );
        // BUG-956 关键断言：两张挂图必须出现在落位集上，一张都不许丢。
        let n_dst = scalar_i64(
            &s.conn,
            &format!(
                "SELECT COUNT(*) FROM media_episode_image WHERE episode_id = {ep_dst} \
                  AND item_id IN ({photo1},{photo2})"
            )
        )
        .await;
        assert_eq!(n_dst, 2, "挂图必须随迁到落位集（装回旧实现此值=0 必红）");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode_image WHERE episode_id = {ep_src}")
            )
            .await,
            0,
            "源集行已删除，不得残留幽灵挂图行"
        );
    }

    /// 判定 2（BUG-771）：目标槽已被别的条目占用 ⇒ 并入该集**备用来源**，原集清空后删除。
    #[tokio::test]
    async fn bug771_move_item_to_taken_slot_becomes_secondary() {
        let s = Store::open(tmp_db("bug771_taken")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let item_a = s
            .upsert_media_item("local", "D:/x/bug771_taken_a.mp4", "a", "video", None, None, None, None)
            .await
            .unwrap();
        let item_b = s
            .upsert_media_item("local", "D:/x/bug771_taken_b.mp4", "b", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode_ranged(src, item_a, 1, 1, None).await.unwrap();
        let ep_dst = s.add_episode_ranged(dst, item_b, 1, 1, None).await.unwrap();

        let rep = s.move_item_to_slot(item_a, dst, 1, 1).await.unwrap();
        assert!(rep.became_secondary, "目标槽已占 ⇒ 必须并入备用来源，不得覆盖原主条目");
        assert_eq!(item_at(&s, dst, 1).await, item_b, "原主条目必须保持不变");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                      WHERE episode_id = {ep_dst} AND item_id = {item_a}"
                )
            )
            .await,
            1,
            "搬来的条目必须登记为备用来源（内容不丢）"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {src}")
            )
            .await,
            0,
            "源集清空后必须删除"
        );
    }

    /// BUG-1172：目标槽主条目是**附带内容**（pt 预告片），移入的是 **main 正片**
    /// ⇒ 正片必须**升主**，原附带内容降为备用来源。
    /// 真机实证：剧 1124 S2E7 被 pt item 2746 占主位，重归的 main 正片 3148
    /// 被压成备用 ⇒ API 报 pt ⇒ 前端 mainEps 过滤掉 E7，重归十余次都看不到。
    #[tokio::test]
    async fn bug1172_main_promotes_over_extra_content_occupant() {
        let s = Store::open(tmp_db("bug1172_promote")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let pt_item = s
            .upsert_media_item("local", "D:/x/bug1172_pt.mp4", "pt", "video", None, None, None, None)
            .await
            .unwrap();
        let main_item = s
            .upsert_media_item("local", "D:/x/bug1172_main.mp4", "main", "video", None, None, None, None)
            .await
            .unwrap();
        // 占位者是预告片（真库里 11-20 入库时留下的 pt）。
        s.conn
            .execute(
                "UPDATE media_item SET content_type = 'pt' WHERE id = ?1",
                params![pt_item],
            )
            .await
            .unwrap();
        let ep_src = s.add_episode_ranged(src, main_item, 1, 1, None).await.unwrap();
        let ep_dst = s.add_episode_ranged(dst, pt_item, 2, 7, None).await.unwrap();

        let rep = s.move_item_to_slot(main_item, dst, 2, 7).await.unwrap();
        assert_eq!(rep.target_episode_id, ep_dst);
        assert!(!rep.became_secondary, "正片升主，不得再标成备用来源");
        let primary: i64 = s
            .row_opt(
                "SELECT item_id FROM media_episode WHERE id = ?1",
                params![ep_dst],
            )
            .await
            .unwrap()
            .map(|r| r.get(0).unwrap())
            .unwrap_or(0);
        assert_eq!(primary, main_item, "S2E7 主条目必须是 main 正片");
        // 原预告片保留为备用来源，内容不丢。
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                      WHERE episode_id = {ep_dst} AND item_id = {pt_item}"
                )
            )
            .await,
            1,
            "被换下的预告片必须降为备用来源（不丢内容）"
        );
        assert_eq!(
            s.item_content_type(main_item).await.unwrap().as_deref(),
            Some("main"),
            "升主后 API 读到的 contentType 必须是 main（前端 mainEps 才会显示 E7）"
        );
        // 原集主条目让出后清空删除（挂图无，走孤儿删除）。
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE id = {ep_src}")
            )
            .await,
            0,
            "原集主条目已迁走 ⇒ 幽灵集行删除"
        );
    }

    /// BUG-1172 反向突变守卫：目标槽已是 **main 正片**，移入另一条 main
    /// ⇒ 维持既有语义「并入备用来源」（用户 2026-11-04 裁定，不许升主覆盖）。
    #[tokio::test]
    async fn bug1172_main_over_main_still_becomes_secondary() {
        let s = Store::open(tmp_db("bug1172_no_promote")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let occupant = s
            .upsert_media_item("local", "D:/x/bug1172_occ.mp4", "occ", "video", None, None, None, None)
            .await
            .unwrap();
        let moving = s
            .upsert_media_item("local", "D:/x/bug1172_mov.mp4", "mov", "video", None, None, None, None)
            .await
            .unwrap();
        s.add_episode_ranged(src, moving, 1, 1, None).await.unwrap();
        let ep_dst = s.add_episode_ranged(dst, occupant, 1, 1, None).await.unwrap();
        let rep = s.move_item_to_slot(moving, dst, 1, 1).await.unwrap();
        assert!(rep.became_secondary, "目标已是 main 正片 ⇒ 移入项必须并入备用来源");
        assert_eq!(item_at(&s, dst, 1).await, occupant, "原 main 主条目不得被覆盖");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                      WHERE episode_id = {ep_dst} AND item_id = {moving}"
                )
            )
            .await,
            1,
            "移入的 main 必须登记为备用来源（内容不丢）"
        );
    }

    /// 判定 3（BUG-771）：拆到**已有剧集**的**指定集**。
    ///
    /// 语义铁律（用户 2026-11-04 裁定）：
    /// - 指定第 X 集就落第 X 集，**不累加集号、不后移原有集**；
    /// - 目标槽已被占 ⇒ **并入该集备用来源**（既有正确逻辑，绝不覆盖、绝不挤位）。
    #[tokio::test]
    async fn bug771_split_to_existing_series_uses_exact_slot_and_merges_on_conflict() {
        let s = Store::open(tmp_db("bug771_split")).await.unwrap();
        let src = s.create_series("源剧", None, "series", None, None).await.unwrap();
        let dst = s.create_series("目标剧", None, "series", None, None).await.unwrap();
        let mut items = Vec::new();
        for name in ["a", "b", "c", "d", "e", "f"] {
            items.push(
                s.upsert_media_item(
                    "local",
                    &format!("D:/x/bug771_split_{name}.mp4"),
                    name,
                    "video",
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap(),
            );
        }
        // 源剧：a=1、b=2、c=3；目标剧：d=1、e=2、f=3。
        s.add_episode_ranged(src, items[0], 1, 1, None).await.unwrap();
        s.add_episode_ranged(src, items[1], 1, 2, None).await.unwrap();
        s.add_episode_ranged(src, items[2], 1, 3, None).await.unwrap();
        s.add_episode_ranged(dst, items[3], 1, 1, None).await.unwrap();
        let ep_e = s.add_episode_ranged(dst, items[4], 1, 2, None).await.unwrap();
        s.add_episode_ranged(dst, items[5], 1, 3, None).await.unwrap();

        // ① 目标槽**已占**：把 b、c 都拆到目标剧第 2 集 ⇒ 两者都并入 e 的备用来源，
        //    e 仍是主条目，f 仍在第 3 集（不后移、不覆盖）。
        let rep = s
            .split_series(src, &[items[1], items[2]], None, Some(dst), Some(2))
            .await
            .unwrap()
            .expect("拆分必须返回报告");
        assert_eq!(rep.new_series_id, dst, "拆到已有剧集时报告的是目标剧集 id");
        assert_eq!(rep.moved, 2);
        assert_eq!(item_at(&s, dst, 2).await, items[4], "指定集的原有主条目必须保持不变");
        for expected in [items[1], items[2]] {
            assert_eq!(
                scalar_i64(
                    &s.conn,
                    &format!(
                        "SELECT COUNT(*) FROM media_episode_source \
                          WHERE episode_id = {ep_e} AND item_id = {expected}"
                    )
                )
                .await,
                1,
                "目标槽被占 ⇒ 拆出的条目必须并入该集备用来源（内容不丢）"
            );
        }
        assert_eq!(item_at(&s, dst, 3).await, items[5], "原有第 3 集不得后移");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {dst}")
            )
            .await,
            3,
            "不累加集号 ⇒ 目标剧集数不变"
        );

        // ② 目标槽**空闲**：把源剧剩下的 a 拆到目标剧第 4 集 ⇒ 成为第 4 集主条目。
        let rep2 = s
            .split_series(src, &[items[0]], None, Some(dst), Some(4))
            .await
            .unwrap()
            .expect("拆分必须返回报告");
        assert_eq!(rep2.moved, 1);
        assert_eq!(item_at(&s, dst, 4).await, items[0], "空槽 ⇒ 条目落在用户指定的第 4 集");
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {src}")
            )
            .await,
            0,
            "源剧集分集全部拆走后不留幽灵行"
        );
    }

    // ─────────── BUG-1051：分集子号 / 剧级挂图 / 非破坏性同 hash 收敛 ───────────

    /// BUG-1051 ①：同一剧季同一 episode_no 下 part=0 / part=1 并存，
    /// `get_series` 按 part 升序返回；重放同四元组幂等。
    #[tokio::test]
    async fn episode_part_coexist_and_get_series_orders_part0_before_part1_bug1051() {
        let s = Store::open(tmp_db("bug1051_part_order")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let item0 = s
            .upsert_media_item("tg", "-100:part0", "E13-0", "video", None, None, None, None)
            .await
            .unwrap();
        let item1 = s
            .upsert_media_item("tg", "-100:part1", "E13-1", "video", None, None, None, None)
            .await
            .unwrap();

        let ep0 = s
            .add_episode_with_part_ranged(sid, item0, 1, 13, 0, None)
            .await
            .unwrap();
        let ep1 = s
            .add_episode_with_part_ranged(sid, item1, 1, 13, 1, None)
            .await
            .unwrap();

        // 真实 DB 落了两行（四元组唯一键只区分 part，不拒绝同集号）。
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode \
                 WHERE series_id = ?1 AND season = 1 AND episode_no = 13",
                params![sid],
            )
            .await,
            2,
            "part0/part1 必须同时存在"
        );

        let detail = s.get_series(sid).await.unwrap().expect("剧集必须存在");
        let parts: Vec<(i64, i64)> = detail
            .episodes
            .iter()
            .map(|e| (e.episode_part, e.item_id))
            .collect();
        assert_eq!(
            parts,
            vec![(0, item0), (1, item1)],
            "get_series 排序必须是 part0 在前、part1 在后"
        );

        // 重放同四元组：返回同一 episode id，行数与顺序都不变。
        assert_eq!(
            s.add_episode_with_part_ranged(sid, item0, 1, 13, 0, None)
                .await
                .unwrap(),
            ep0
        );
        assert_eq!(
            s.add_episode_with_part_ranged(sid, item1, 1, 13, 1, None)
                .await
                .unwrap(),
            ep1
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!("SELECT COUNT(*) FROM media_episode WHERE series_id = {sid}")
            )
            .await,
            2,
            "重放不得新增行"
        );
        let again = s.get_series(sid).await.unwrap().unwrap();
        assert_eq!(again.episodes.len(), 2);
        assert_eq!(again.episodes[0].id, ep0);
        assert_eq!(again.episodes[1].id, ep1);
    }

    /// BUG-1394 R-A：删集按 (series,season,episode_no) 槽位删同号全部 part，
    /// 不留残留错槽，且后续集号重排无断层、所有 part 的 item 都写墓碑。
    #[tokio::test]
    async fn remove_episode_deletes_whole_slot_no_residue_bug1394() {
        let s = Store::open(tmp_db("bug1394_slot_delete")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:main", "E3-main", "video", None, None, None, None)
            .await
            .unwrap();
        let pt = s
            .upsert_media_item("tg", "-100:pt", "E3-pt", "video", None, None, None, None)
            .await
            .unwrap();
        let e4 = s
            .upsert_media_item("tg", "-100:e4", "E4", "video", None, None, None, None)
            .await
            .unwrap();
        let ep3_p1 = s.add_episode_with_part_ranged(sid, main, 1, 3, 1, None).await.unwrap();
        let ep3_p2 = s.add_episode_with_part_ranged(sid, pt, 1, 3, 2, None).await.unwrap();
        let ep4 = s.add_episode_with_part_ranged(sid, e4, 1, 4, 0, None).await.unwrap();

        // 前置：E3 同号两行 part（main + pt）
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE series_id = ?1 AND season = 1 AND episode_no = 3",
                params![sid],
            )
            .await,
            2,
            "前置：E3 应有 main/pt 两条 part 行"
        );

        // 用户点「删这一集」，作用在 part=1 上；作用域是整槽而非裸行。
        s.remove_episode(ep3_p1).await.unwrap();

        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1",
                params![ep3_p2],
            )
            .await,
            0,
            "删 part=1 后同号 part=2 行不得残留"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![pt],
            )
            .await,
            0,
            "删整槽后附带内容 item 不得仍占任何分集"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1 AND season = 1 AND episode_no = 3",
                params![ep4],
            )
            .await,
            1,
            "原 E4 应重排为 E3（无编号断层）"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode_removed WHERE series_id = ?1 AND item_id IN (?2, ?3)",
                params![sid, main, pt],
            )
            .await,
            2,
            "同号所有 part 的 item 都应写墓碑，拦自动路径重建"
        );
    }

    /// BUG-1397：附带内容(PT)与正片(main)同号时必须隔离。
    /// 点 PT 行的「移除」只删 PT 自己：主集 episode 行、墓碑、后续集号都不受牵连。
    #[tokio::test]
    async fn remove_episode_pt_keeps_main_slot_bug1397() {
        let s = Store::open(tmp_db("bug1397_pt_keeps_main")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:main", "E3-main", "video", None, None, None, None)
            .await
            .unwrap();
        let pt = s
            .upsert_media_item("tg", "-100:pt", "E3-pt", "video", None, None, None, None)
            .await
            .unwrap();
        let e4 = s
            .upsert_media_item("tg", "-100:e4", "E4", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET content_type = 'pt' WHERE id = ?1",
                params![pt],
            )
            .await
            .unwrap();
        let main_ep = s
            .add_episode_with_part_ranged(sid, main, 1, 3, 1, None)
            .await
            .unwrap();
        let pt_ep = s
            .add_episode_with_part_ranged(sid, pt, 1, 3, 2, None)
            .await
            .unwrap();
        let e4_ep = s
            .add_episode_with_part_ranged(sid, e4, 1, 4, 0, None)
            .await
            .unwrap();

        s.remove_episode(pt_ep).await.unwrap();

        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1",
                params![main_ep],
            )
            .await,
            1,
            "删 PT 后同号正片主集的 episode 行必须保留"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1",
                params![pt_ep],
            )
            .await,
            0,
            "PT 自己的 episode 行应被删除"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode_removed WHERE series_id = ?1 AND item_id = ?2",
                params![sid, main],
            )
            .await,
            0,
            "正片主集不得被写摘除墓碑（否则自动入库再也回不来）"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode_removed WHERE series_id = ?1 AND item_id = ?2",
                params![sid, pt],
            )
            .await,
            1,
            "PT 自己应写墓碑，防自动路径重建"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT episode_no FROM media_episode WHERE id = ?1",
                params![e4_ep],
            )
            .await,
            4,
            "删附带内容不得重排正片集号"
        );
    }

    /// BUG-1397 反向：删正片主集只删 main 组，同号 PT 保留且不写墓碑。
    #[tokio::test]
    async fn remove_episode_main_keeps_pt_slot_bug1397() {
        let s = Store::open(tmp_db("bug1397_main_keeps_pt")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let main = s
            .upsert_media_item("tg", "-100:main", "E3-main", "video", None, None, None, None)
            .await
            .unwrap();
        let pt = s
            .upsert_media_item("tg", "-100:pt", "E3-pt", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute(
                "UPDATE media_item SET content_type = 'pt' WHERE id = ?1",
                params![pt],
            )
            .await
            .unwrap();
        let main_ep = s
            .add_episode_with_part_ranged(sid, main, 1, 3, 1, None)
            .await
            .unwrap();
        let pt_ep = s
            .add_episode_with_part_ranged(sid, pt, 1, 3, 2, None)
            .await
            .unwrap();

        s.remove_episode(main_ep).await.unwrap();

        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE id = ?1",
                params![pt_ep],
            )
            .await,
            1,
            "删正片主集后同号 PT 必须保留"
        );
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode_removed WHERE series_id = ?1 AND item_id = ?2",
                params![sid, pt],
            )
            .await,
            0,
            "PT 不得因主集被删而写墓碑"
        );
    }

    /// BUG-1051 ②：剧级挂图写入/读出往返正确，且挂过的 item 不再落入 ZERO_CLAIM_SQL 未认领集合。
    #[tokio::test]
    async fn add_series_image_roundtrip_removes_item_from_zero_claim_set_bug1051() {
        let s = Store::open(tmp_db("bug1051_series_image")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let item = s
            .upsert_media_item("tg", "-100:img", "cover.jpg", "photo", None, None, None, None)
            .await
            .unwrap();

        // 用产品代码同一条谓词（别名固定为 i）验「未认领」集合，前后对照避免假绿。
        let unclaimed_sql = format!(
            "SELECT COUNT(*) FROM media_item i WHERE i.id = ?1 AND ({ZERO_CLAIM_SQL})"
        );
        assert_eq!(
            scalar_i64_p(&s.conn, &unclaimed_sql, params![item]).await,
            1,
            "前提：挂图前该 item 应在未认领集合"
        );
        assert!(s.list_series_unassigned_images(sid).await.unwrap().is_empty());

        assert!(
            s.add_series_image(sid, item).await.unwrap(),
            "首次挂图应真正插入一行"
        );
        assert!(
            !s.add_series_image(sid, item).await.unwrap(),
            "重放幂等（INSERT OR IGNORE）"
        );

        let imgs = s.list_series_unassigned_images(sid).await.unwrap();
        assert_eq!(imgs.len(), 1, "写入后列表应读到该图片");
        assert_eq!(imgs[0].item_id, item);
        assert_eq!(
            scalar_i64_p(&s.conn, &unclaimed_sql, params![item]).await,
            0,
            "剧级挂图后该 item 不得再落入 ZERO_CLAIM_SQL 未认领集合"
        );
        assert!(s.item_is_claimed(item).await.unwrap());
    }

    /// BUG-1051 ③：非破坏性收敛只挂备用源，不删原集、不把同季后续集号减 1。
    /// 注：实现签名为 `attach_same_hash_as_source_only(item_id)`，目标集由同 hash 自动反查。
    #[tokio::test]
    async fn attach_same_hash_as_source_only_keeps_episodes_and_numbers_bug1051() {
        let s = Store::open(tmp_db("bug1051_source_only")).await.unwrap();
        let sid = s.create_series("S", None, "series", None, None).await.unwrap();
        let hash = "ab".repeat(32);
        let item_a = s
            .upsert_media_item("tg", "-100:a", "A", "video", None, None, None, None)
            .await
            .unwrap();
        let item_b = s
            .upsert_media_item("tg", "-100:b", "B", "video", None, None, None, None)
            .await
            .unwrap();
        let item_c = s
            .upsert_media_item("tg", "-100:c", "C", "video", None, None, None, None)
            .await
            .unwrap();
        s.set_item_content_hash(item_a, &hash).await.unwrap();
        s.set_item_content_hash(item_b, &hash).await.unwrap();
        s.set_item_content_hash(item_c, &"cd".repeat(32)).await.unwrap();

        let ep_a = s
            .add_episode_with_part_ranged(sid, item_a, 1, 13, 0, None)
            .await
            .unwrap();
        let ep_b = s
            .add_episode_with_part_ranged(sid, item_b, 1, 14, 0, None)
            .await
            .unwrap();
        let ep_c = s
            .add_episode_with_part_ranged(sid, item_c, 1, 15, 0, None)
            .await
            .unwrap();
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode").await,
            3,
            "前提：三条各占一集"
        );

        assert_eq!(
            s.attach_same_hash_as_source_only(item_b).await.unwrap(),
            Some(ep_a),
            "同 hash ⇒ 把 item_b 挂成 ep_a 的备用源"
        );

        // 不删任何原集：3 行还在，item_b 自己那集也没被并走。
        assert_eq!(
            scalar_i64(&s.conn, "SELECT COUNT(*) FROM media_episode").await,
            3,
            "不得删除任何原集"
        );
        assert_eq!(episode_no_of(&s, ep_a).await, 13);
        assert_eq!(episode_no_of(&s, ep_b).await, 14, "item_b 原集仍在 E14");
        assert_eq!(
            scalar_i64_p(
                &s.conn,
                "SELECT COUNT(*) FROM media_episode WHERE item_id = ?1",
                params![item_b]
            )
            .await,
            1,
            "原集主条目必须保留"
        );
        // 破坏性 merge 会把 E15 压成 E14；source-only 绝不能动它。
        assert_eq!(episode_no_of(&s, ep_c).await, 15, "同季后续集号不得减 1");

        // 只挂备用源：ep_a 下多一行，指向 item_b。
        let src_sql = "SELECT COUNT(*) FROM media_episode_source \
                       WHERE episode_id = ?1 AND item_id = ?2";
        assert_eq!(
            scalar_i64_p(&s.conn, src_sql, params![ep_a, item_b]).await,
            1,
            "item_b 只作为目标 ep_a 的备用源"
        );
        assert_eq!(
            s.attach_same_hash_as_source_only(item_b).await.unwrap(),
            Some(ep_a),
            "重放仍返回目标集"
        );
        assert_eq!(
            scalar_i64_p(&s.conn, src_sql, params![ep_a, item_b]).await,
            1,
            "重放不得重复挂源"
        );
    }

    /// BUG-1208：归属事实出口的正反判据。
    /// 正向：登记后 get/list 出口带 packedOhcIds；反向：未登记的源不出现归属（零视觉回归）。
    #[tokio::test]
    async fn ohc_membership_attached_on_exports_and_absent_for_unpacked_bug1208() {
        let s = Store::open(tmp_db("bug1208_ohc_membership")).await.unwrap();
        let packed = s
            .upsert_media_item("tg", "-100:packed", "已打包", "video", None, None, None, None)
            .await
            .unwrap();
        let plain = s
            .upsert_media_item("tg", "-100:plain", "未打包", "video", None, None, None, None)
            .await
            .unwrap();

        // 反向前提：登记前两条出口都无归属。
        let before = s.get_media_item(packed).await.unwrap().unwrap();
        assert!(before.packed_ohc_ids.is_empty(), "登记前不得有归属");

        // 写入归属：一条源进两个合集（多对多，BUG-702 同集多来源事实）。
        s.record_ohc_membership(packed, "ohc-A", 3).await.unwrap();
        s.record_ohc_membership(packed, "ohc-B", 7).await.unwrap();

        // 正向：单条出口带两个归属 id。
        let after = s.get_media_item(packed).await.unwrap().unwrap();
        assert_eq!(after.packed_ohc_ids.len(), 2, "两条归属都必须出现在出口");
        assert!(after.packed_ohc_ids.contains(&"ohc-A".to_string()));
        assert!(after.packed_ohc_ids.contains(&"ohc-B".to_string()));

        // 反向：未打包的源仍无归属（装回"给所有条目打标记"的实现必败）。
        let plain_after = s.get_media_item(plain).await.unwrap().unwrap();
        assert!(plain_after.packed_ohc_ids.is_empty(), "未打包源不得有归属标记");

        // 列表出口同样带归属（与单条同源，避免两出口口径分裂）。
        let all = s.list_media_items(&Default::default()).await.unwrap();
        let packed_in_list = all.iter().find(|i| i.id == packed).unwrap();
        assert_eq!(packed_in_list.packed_ohc_ids.len(), 2, "列表出口口径须与单条一致");
    }

    /// BUG-1259 牙齿：库快照为 null 时必须回退读盘；快照存在时不得被 stat 覆盖。
    #[tokio::test]
    async fn effective_size_falls_back_to_disk_bug1259() {
        let dir = std::env::temp_dir().join(format!("orig_eff_size_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("bytes.bin");
        std::fs::write(&f, vec![7u8; 1234]).unwrap();

        assert_eq!(
            effective_item_size(&dir, Some("bytes.bin"), None).await,
            Some(1234),
            "库里 size=null 但文件在盘 ⇒ 展示必须取真实字节数"
        );
        assert_eq!(
            effective_item_size(&dir, Some("bytes.bin"), Some(99)).await,
            Some(99),
            "库快照有效时不得被 stat 覆盖"
        );
        assert_eq!(
            effective_item_size(&dir, Some("missing.bin"), None).await,
            None,
            "文件不存在且快照为空 ⇒ 如实无数据"
        );

        let _ = std::fs::remove_file(&f);
        let _ = std::fs::remove_dir(&dir);
    }

    /// BUG-1393：媒体库把 E3 改成 PT 后，按规则入库（Append 路径，caption 集号 3）
    /// 正确的 main 正片，必须升主入 E3，原 PT 降为备用来源；不得让 PT 继续占主位、
    /// 正片沦为备用（那样 API 报 pt ⇒ 前端 mainEps 过滤掉 E3，"3 全入 PT"）。
    /// 这是 BUG-1172 升主语义在**入库落位路径**的缺失（BUG-1172 只覆盖手动重归）。
    #[tokio::test]
    async fn bug1393_append_episodes_ranged_promotes_main_over_pt() {
        let s = Store::open(tmp_db("bug1393_append_ranged")).await.unwrap();
        let sid = s
            .create_series("媒体库3改PT剧", None, "series", None, None)
            .await
            .unwrap();
        let pt_item = s
            .upsert_media_item("local", "D:/x/bug1393_e3_pt.mp4", "E3预告", "video", None, None, None, None)
            .await
            .unwrap();
        let main_item = s
            .upsert_media_item("local", "D:/x/bug1393_e3_main.mp4", "E3正片", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute("UPDATE media_item SET content_type = 'pt' WHERE id = ?1", params![pt_item])
            .await
            .unwrap();
        // E3 主条目为 pt（用户在媒体库把 3 改成 PT）
        s.add_episode_ranged(sid, pt_item, 1, 3, None).await.unwrap();

        // 按规则入库正确的 3（caption EP3 → append_episodes_ranged 撞已占号 3，BUG-867 并入分支）
        let added = s.append_episodes_ranged(sid, 1, &[(main_item, Some((3, 3)))]).await.unwrap();
        assert_eq!(added, 0, "撞号并入备用源，不新开集");
        assert_eq!(item_at(&s, sid, 3).await, main_item, "E3 主条目必须是 main 正片（升主）");
        assert_eq!(
            s.item_content_type(main_item).await.unwrap().as_deref(),
            Some("main"),
            "API 读到的 contentType 必须是 main（前端 mainEps 才会显示 E3）"
        );
        assert_eq!(
            scalar_i64(
                &s.conn,
                &format!(
                    "SELECT COUNT(*) FROM media_episode_source \
                      WHERE episode_id = (SELECT id FROM media_episode WHERE series_id = {sid} AND season = 1 AND episode_no = 3) \
                        AND item_id = {pt_item}"
                ),
            )
            .await,
            1,
            "被换下的 PT 必须降为备用来源（内容不丢）"
        );
    }

    /// BUG-1393 显式编号路径（FromStart/Custom/landingRows 撞号并入）：
    /// attach_episode_source 后 auto_pick_primary 必须让 main 正片压过 PT 占主位。
    #[tokio::test]
    async fn bug1393_explicit_numbering_promotes_main_over_pt() {
        let s = Store::open(tmp_db("bug1393_explicit")).await.unwrap();
        let sid = s
            .create_series("显式编号PT剧", None, "series", None, None)
            .await
            .unwrap();
        let pt_item = s
            .upsert_media_item("local", "D:/x/bug1393_exp_pt.mp4", "E3预告", "video", None, None, None, None)
            .await
            .unwrap();
        let main_item = s
            .upsert_media_item("local", "D:/x/bug1393_exp_main.mp4", "E3正片", "video", None, None, None, None)
            .await
            .unwrap();
        s.conn
            .execute("UPDATE media_item SET content_type = 'pt' WHERE id = ?1", params![pt_item])
            .await
            .unwrap();
        s.add_episode_ranged(sid, pt_item, 1, 3, None).await.unwrap();

        let ep = s.episode_id_of_no(sid, 1, 3).await.unwrap().unwrap();
        s.attach_episode_source(ep, main_item).await.unwrap();
        s.auto_pick_primary(ep).await.unwrap();
        assert_eq!(
            item_at(&s, sid, 3).await,
            main_item,
            "显式编号撞号并入后，auto_pick_primary 必须让 main 正片升主"
        );
    }

    // ==========================================================================
    // 隔离维度 × 动词 × 取值类 矩阵（门禁 scripts/check-test-matrix.py 的唯一真源）
    //
    // 动机：BUG-1394 / BUG-1397 是同一个 invariant（身份隔离）在两个动词上分别漏掉。
    // 旧验收按 BUG 编号补单点测试，换动词即重漏。本矩阵把「维度 × 动词 × 取值类」
    // 固化为可执行判据；新增 media_item 上的分类列必须登记进 ISOLATION_MATRIX，
    // 否则门禁 check-test-matrix.py 拒绝（schema 反向核对）。
    // ==========================================================================
    mod isolation_matrix {
        use super::*;

        // BEGIN ISOLATION_MATRIX
        /// 每行 = (隔离维度列名, 必须覆盖的动词, 必须覆盖的取值类)。
        /// 门禁解析 BEGIN/END 之间的本常量；改动须同步 docs/rules/test-matrix.md。
        pub(crate) const ISOLATION_MATRIX: &[(&str, &[&str], &[&str])] = &[
            ("content_type", &["create", "read", "update", "delete", "reindex"], &["lower", "middle", "upper", "empty", "below_lower", "above_upper"]),
            ("kind", &["create", "read", "update", "delete", "reindex"], &["lower", "middle", "upper", "empty", "below_lower", "above_upper"]),
            ("source", &["create", "read", "update", "delete", "reindex"], &["lower", "middle", "upper", "empty", "below_lower", "above_upper"]),
        ];
        // END ISOLATION_MATRIX

        const ALL_VERBS: &[&str] = &["create", "read", "update", "delete", "reindex"];
        const ALL_CLASSES: &[&str] = &["lower", "middle", "upper", "empty", "below_lower", "above_upper"];

        /// (维度, 取值类) → 实际落库值。四类 = 下限 / 中值 / 上限 / 空。
        fn values(dim: &str, class: &str) -> &'static str {
            match (dim, class) {
                ("content_type", "lower") => "main",
                ("content_type", "middle") => "pt",
                ("content_type", "upper") => "other",
                ("content_type", "empty") => "",
                // 越界值：枚举两端之外的哨兵串。验证非法值不产生跨维度越界行为。
                ("content_type", "below_lower") => "!below-main",
                ("content_type", "above_upper") => "!above-other",
                ("kind", "lower") => "video",
                ("kind", "middle") => "photo",
                ("kind", "upper") => "document",
                ("kind", "empty") => "",
                ("kind", "below_lower") => "!below-video",
                ("kind", "above_upper") => "!above-document",
                ("source", "lower") => "tg",
                ("source", "middle") => "local",
                ("source", "upper") => "file",
                ("source", "empty") => "",
                ("source", "below_lower") => "!below-tg",
                ("source", "above_upper") => "!above-file",
                _ => panic!("未登记的矩阵取值 ({dim}, {class})"),
            }
        }

        async fn snapshot(s: &Store, id: i64) -> (String, String, String) {
            let r = s
                .row_opt(
                    "SELECT source, kind, COALESCE(content_type, '') FROM media_item WHERE id = ?1",
                    params![id],
                )
                .await
                .unwrap()
                .unwrap();
            (
                r.get::<String>(0).unwrap(),
                r.get::<String>(1).unwrap(),
                r.get::<String>(2).unwrap(),
            )
        }

        fn assert_dim(dim: &str, snap: &(String, String, String), expected: &str) {
            let got = match dim {
                "source" => &snap.0,
                "kind" => &snap.1,
                "content_type" => &snap.2,
                _ => unreachable!(),
            };
            assert_eq!(got, expected, "维度 {dim} 的落库值不符");
        }

        /// 在给定 store 里造一条 item，并把目标维度写成指定类的值。
        async fn make_item(s: &Store, dim: &str, class: &str, tag: &str) -> i64 {
            let v = values(dim, class);
            let (source, kind) = match dim {
                "content_type" => ("tg", "video"),
                "kind" => ("tg", v),
                "source" => (v, "video"),
                _ => unreachable!(),
            };
            let id = s
                .upsert_media_item(
                    source,
                    &format!("im:{tag}:{dim}:{class}"),
                    "T",
                    kind,
                    None,
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
            if dim == "content_type" {
                s.conn
                    .execute(
                        "UPDATE media_item SET content_type = ?1 WHERE id = ?2",
                        params![v, id],
                    )
                    .await
                    .unwrap();
            }
            id
        }

        async fn fresh(name: &str) -> Store {
            Store::open(tmp_db(&format!("isolation_matrix_{name}")))
                .await
                .unwrap()
        }

        /// 声明本身必须完整：门禁脚本离线审同一份常量，此处做运行时兜底。
        #[test]
        fn isolation_matrix_declaration_is_complete() {
            assert_eq!(ISOLATION_MATRIX.len(), 3, "应有 3 个隔离维度");
            for &(dim, verbs, classes) in ISOLATION_MATRIX {
                assert!(!dim.is_empty(), "维度列名不得为空");
                for v in ALL_VERBS {
                    assert!(verbs.contains(v), "维度 {dim} 缺动词 {v}");
                }
                for c in ALL_CLASSES {
                    assert!(classes.contains(c), "维度 {dim} 缺取值类 {c}");
                }
            }
        }

        /// 动词 create + read：写入的维度值必须原样回读，四类取值都不许串。
        #[tokio::test]
        async fn isolation_matrix_create_read_roundtrip() {
            for &(dim, verbs, classes) in ISOLATION_MATRIX {
                assert!(verbs.contains(&"create"), "{dim} 缺 create");
                assert!(verbs.contains(&"read"), "{dim} 缺 read");
                for &class in ALL_CLASSES {
                    assert!(classes.contains(&class), "{dim} 缺取值类 {class}");
                    let s = fresh(&format!("cr_{dim}_{class}")).await;
                    let id = make_item(&s, dim, class, "cr").await;
                    assert_dim(dim, &snapshot(&s, id).await, values(dim, class));
                    let item = s.get_media_item(id).await.unwrap().unwrap();
                    let got = match dim {
                        "source" => item.source.clone(),
                        "kind" => item.kind.clone(),
                        "content_type" => item.content_type.clone(),
                        _ => unreachable!(),
                    };
                    assert_eq!(
                        got,
                        values(dim, class),
                        "read 路径维度 {dim}/{class} 串值"
                    );
                }
            }
        }

        /// 动词 update：只改目标维度，其余两维必须保持；source 参与唯一键不可原地改。
        #[tokio::test]
        async fn isolation_matrix_update_changes_only_target() {
            for &(dim, verbs, classes) in ISOLATION_MATRIX {
                assert!(verbs.contains(&"update"), "{dim} 缺 update");
                for &class in ALL_CLASSES {
                    assert!(classes.contains(&class), "{dim} 缺取值类 {class}");
                    let s = fresh(&format!("up_{dim}_{class}")).await;
                    let id = make_item(&s, dim, class, "up").await;
                    let before = snapshot(&s, id).await;
                    let target_class = if class == "middle" { "upper" } else { "middle" };
                    let target = values(dim, target_class);
                    let mut patch = ItemPatch::default();
                    match dim {
                        "content_type" => patch.content_type = Some(target.to_string()),
                        "kind" | "source" => {
                            // kind 注册后不可变（BUG-190 触发器）；source 参与 UNIQUE(source, ref)。
                            // 两者都没有原地改的合法路径；合法等价动作 = 新 ref 重建，
                            // 且原行必须一字不动。
                            let new_id = make_item(&s, dim, class, "up_new").await;
                            assert_dim(dim, &snapshot(&s, new_id).await, values(dim, class));
                            assert_eq!(
                                snapshot(&s, id).await,
                                before,
                                "update 不得改写原行 {dim}"
                            );
                            continue;
                        }
                        _ => unreachable!(),
                    }
                    s.update_media_item(id, &patch).await.unwrap();
                    let after = snapshot(&s, id).await;
                    assert_dim(dim, &after, target);
                    assert_eq!(after.0, before.0, "改 contentType 不得串改 source");
                    assert_eq!(after.1, before.1, "改 contentType 不得串改 kind");
                }
            }
        }

        /// 动词 delete：删 A 不得连带删 B；content_type 额外断言同号跨类型集槽位隔离
        /// （BUG-1397 的同构泛化：main/pt/other/空 四类都不得互相牵连）。
        #[tokio::test]
        async fn isolation_matrix_delete_isolates_other_values() {
            for &(dim, verbs, classes) in ISOLATION_MATRIX {
                assert!(verbs.contains(&"delete"), "{dim} 缺 delete");
                for &class in ALL_CLASSES {
                    assert!(classes.contains(&class), "{dim} 缺取值类 {class}");
                    let s = fresh(&format!("del_{dim}_{class}")).await;
                    let other = if class == "middle" { "upper" } else { "middle" };
                    let a = make_item(&s, dim, class, "del_a").await;
                    let b = make_item(&s, dim, other, "del_b").await;

                    if dim == "content_type" {
                        let sid = s
                            .create_series("IM", None, "series", None, None)
                            .await
                            .unwrap();
                        let ep_a = s.add_episode_with_part(sid, a, 1, 3, 0).await.unwrap();
                        let ep_b = s.add_episode_with_part(sid, b, 1, 3, 1).await.unwrap();
                        s.remove_episode(ep_b).await.unwrap();
                        assert_eq!(
                            s.episode_id_of_no(sid, 1, 3).await.unwrap(),
                            Some(ep_a),
                            "删 {class} 后另一 content_type 的集槽位必须原样存活"
                        );
                        assert_eq!(
                            scalar_i64(
                                &s.conn,
                                &format!(
                                    "SELECT COUNT(*) FROM media_episode_removed WHERE series_id = {sid} AND item_id = {a}"
                                ),
                            ).await,
                            0,
                            "删 {class} 不得给另一 content_type 写墓碑"
                        );
                    } else {
                        s.delete_media_item(a).await.unwrap();
                        assert!(
                            s.get_media_item(a).await.unwrap().is_none(),
                            "A 应被删除"
                        );
                    }
                    assert!(
                        s.get_media_item(b).await.unwrap().is_some(),
                        "删 A 不得连带删 B ({dim}/{class})"
                    );
                }
            }
        }

        /// 动词 reindex：自动路径（auto_pick_primary_for_item）不得改写任何维度值。
        #[tokio::test]
        async fn isolation_matrix_reindex_preserves_values() {
            for &(dim, verbs, classes) in ISOLATION_MATRIX {
                assert!(verbs.contains(&"reindex"), "{dim} 缺 reindex");
                for &class in ALL_CLASSES {
                    assert!(classes.contains(&class), "{dim} 缺取值类 {class}");
                    let s = fresh(&format!("ri_{dim}_{class}")).await;
                    let id = make_item(&s, dim, class, "ri").await;
                    let before = snapshot(&s, id).await;
                    let _ = s.auto_pick_primary_for_item(id).await.unwrap();
                    assert_eq!(
                        snapshot(&s, id).await,
                        before,
                        "reindex 不得改写维度 {dim}/{class}"
                    );
                }
            }
        }
    }
}
