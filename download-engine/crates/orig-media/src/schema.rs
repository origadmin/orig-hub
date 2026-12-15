//! 媒体库表定义 —— **唯一真源**（BUG-805 / D2-A）。
//!
//! 本文件原来整段内联在 `orig-tg/src/media.rs::migrate` 的 `execute_batch` 里。
//! 只要建表语句住在 TG 插件进程内，「媒体库归谁」就无法在编译期表达。
//! 本批把它搬到不依赖 grammers / `orig_tg::state` 的独立 crate：
//! `orig-tg` 与 `orig-daemon` 都调用 [`migrate`]，不会再长出第二份定义。
//!
//! ⚠️ 增量迁移（ALTER 补列、BUG-720 重建表、触发器）仍留在 `media.rs::migrate` 的
//! 994 行历史升级链里，本批**故意不动**：它们是历史库升级链，改动等于碰用户数据。
//! D2-B 之后该文件已在 `orig-media` crate 内，不再是 `orig-tg/src/media.rs`。

use libsql::Connection;

use crate::Result;

/// 属于**媒体库**的表白名单。
///
/// 判据不是「名字以 `media_` 开头」——`media_message` 是 TG 频道消息流水表，
/// 与资料库无关；而 `media_blob` / `media_publish` 虽不带实体语义却归媒体库。
/// 白名单是**显式枚举**，新增表必须在这里登记，否则迁移与校验都会漏掉它。
pub const MEDIA_TABLES: &[&str] = &[
    "media_item",
    "media_series",
    "media_episode",
    "media_tag",
    "media_item_tag",
    "media_series_tag",
    "media_blob",
    "media_publish",
    "media_episode_skip_segment",
    "media_series_removed",
    "media_episode_source",
    "media_episode_image",
    "media_series_image",
    "media_episode_removed",
    // BUG-1208：源条目 → OHC 合集的归属事实（多对多；一条源可打包进多个合集）。
    // 独立表而非 media_item 增列：避开 ALTER 历史升级链，且不破坏固定列索引读取。
    "media_ohc_membership",
];

/// 媒体服务**运行所需**的共享表：既不是媒体内容行，也不是 TG 自有数据。
///
/// `app_setting` 存 `download_dir` / `last_download_root` / ffmpeg 配置与历史迁移标记；
/// `Store::download_root()` 与启动期修复链都读它。把它当 TG 表剥掉，新库会重建一张
/// **空表** ⇒ 下载根回退到默认内容根，几千行媒体数据全在却一条都播不了（与
/// BUG-420/421/772 同型：不许拿配置默认值直拼字节位置）。`transcode_job` 是格式转换
/// 任务队列（BUG-754），同样归媒体服务所有。
/// 这几张表随媒体库一起**全量迁移并逐表校验**，但 `clear_legacy` 不清它们。
/// `media_organize_snapshot`（BUG-1120）同理：整理 before 记录是审计数据，
/// 必须随库复制、不得在迁移时被当未知表剥掉或清零。
pub const MEDIA_RUNTIME_TABLES: &[&str] = &[
    "app_setting",
    "transcode_job",
    "media_organize_snapshot",
    "media_watermark_candidate",
    // BUG-1274（WM10）：标记是独立功能，不复用 media_tag。标记项定义与 item 挂载
    // 都随库复制、不清零；不进 MEDIA_TABLES 历史迁移校验清单（新表不参与固定表数断言）。
    "media_mark",
    "media_item_mark",
    // BUG-1250 黑名单标识：水印文字黑名单随库复制、不清零；与标记/标签零共享。
    "watermark_blacklist",
    // BUG-1283（方案 D）：内容类型是可管理的配置项，随库复制、不清零；不进
    // MEDIA_TABLES（新表不参与固定表数断言）。校验真源由本表 enabled 列承担。
    "media_content_type",
];

/// 属于 **TG 插件域**的表。用于反向证伪：迁移后新库里一张都不许出现。
///
/// `media_message` 特意列在这里：它是按前缀最容易误判成媒体表的那一张。
/// `app_setting` / `transcode_job` **不在此列**（见上），误剥会造成静默的字节失联。
pub const TG_TABLES: &[&str] = &[
    "cache_task",
    "cache_task_item_wall",
    "dialog_cache",
    "media_message",
    "monitor_filter",
    "monitored_channel",
    "sync_cursor",
];

/// 媒体库核心建表批。
///
/// 逐字复制自 `orig-tg/src/media.rs::migrate`（BUG-805 之前的唯一副本），
/// 包含 `media_episode` 的 `UNIQUE(series_id, season, episode_no)` ——
/// 「一集恒一行」的结构保证（BUG-720 第三次复报），**不允许**在搬迁中丢失。
pub const CORE_DDL: &str = r#"
        CREATE TABLE IF NOT EXISTS media_item (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            source    TEXT NOT NULL,
            ref       TEXT NOT NULL,
            title     TEXT NOT NULL,
            kind      TEXT NOT NULL,
            file_path TEXT,
            poster    TEXT,
            size      INTEGER,
            duration  INTEGER,
            width     INTEGER,
            height    INTEGER,
            added_at  INTEGER NOT NULL,
            UNIQUE(source, ref)
        );
        CREATE TABLE IF NOT EXISTS media_series (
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
        CREATE TABLE IF NOT EXISTS media_episode (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            series_id  INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            season     INTEGER NOT NULL DEFAULT 1,
            episode_no INTEGER NOT NULL DEFAULT 1,
            -- BUG-1051：切分子号（同一集号下的第 N 段）。不拼进 episode_no 字符串。
            episode_part INTEGER NOT NULL DEFAULT 0,
            title      TEXT,
            -- BUG-657A：多段跳过（不播区间列表），JSON 数组 `[{start,end}]`（内容绝对秒）。
            -- 旧 BUG-496 单窗口（skip_start_sec/skip_end_sec）已迁移并入此列后删除（见 migrate）。
            skip_segments TEXT,
            -- 选集行**必须唯一**：一集就是一行（用户 2026-11-03：「2 个第一集选集是绝对禁止的」）。
            -- 「一集多源 / 多视频」是**同一行下面的备用源**（`media_episode_source`），不是多行。
            -- BUG-1051：唯一键扩为四元组，允许同集号下不同的切分 part。
            UNIQUE(series_id, season, episode_no, episode_part)
        );
        CREATE TABLE IF NOT EXISTS media_series_image (
            series_id  INTEGER NOT NULL,
            item_id    INTEGER NOT NULL,
            sort_no    INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER,
            PRIMARY KEY (series_id, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_series_image_item ON media_series_image(item_id);
        CREATE TABLE IF NOT EXISTS media_tag (
            id    INTEGER PRIMARY KEY AUTOINCREMENT,
            name  TEXT NOT NULL UNIQUE,
            color TEXT
        );
        CREATE TABLE IF NOT EXISTS media_item_tag (
            item_id INTEGER NOT NULL,
            tag_id  INTEGER NOT NULL,
            PRIMARY KEY (item_id, tag_id)
        );
        CREATE TABLE IF NOT EXISTS media_series_tag (
            series_id INTEGER NOT NULL,
            tag_id    INTEGER NOT NULL,
            PRIMARY KEY (series_id, tag_id)
        );
        -- BUG-1274（WM10）：自定义标记是独立功能，与 media_tag 零共享。
        -- 标记项定义（全局可复用）+ item 挂载（多对多）。随库复制、不清零。
        CREATE TABLE IF NOT EXISTS media_mark (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            name       TEXT NOT NULL UNIQUE,
            color      TEXT,
            created_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS media_item_mark (
            item_id INTEGER NOT NULL,
            mark_id INTEGER NOT NULL,
            PRIMARY KEY (item_id, mark_id)
        );
        -- BUG-1250 黑名单标识：全局水印文字规则，随库复制；命中只在候选读出时
        -- 实时派生为标识，不落候选表、不写 verdict（裁定权在人）。
        CREATE TABLE IF NOT EXISTS watermark_blacklist (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            text       TEXT NOT NULL UNIQUE,
            -- 2026-12-11 三态名单：black=标注黑 / white=白名单 / middle=中间态。
            -- 不是识别前提，只给已识别候选派生标识（BL1/BL2 不变）。
            state      TEXT NOT NULL DEFAULT 'black',
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_media_item_kind ON media_item(kind);
        CREATE INDEX IF NOT EXISTS idx_media_episode_series ON media_episode(series_id);
        CREATE TABLE IF NOT EXISTS media_blob (
            hash         TEXT PRIMARY KEY,
            size         INTEGER NOT NULL,
            refcount     INTEGER NOT NULL DEFAULT 0,
            created_at   INTEGER NOT NULL,
            last_seen_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_media_blob_refcount ON media_blob(refcount);
        -- BUG-1120：整理前的 before 快照（与 apply 同事务写入）。
        -- 刻意不进 MEDIA_TABLES 白名单：那是「历史库逐表迁移校验」清单，
        -- 本表是新表，加进去会把「新库只有 9 张核心表」的现状断言打破；
        -- 它登记在 MEDIA_RUNTIME_TABLES（随库复制、不清零）。
        CREATE TABLE IF NOT EXISTS media_organize_snapshot (
            id         TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            plan_hash  TEXT NOT NULL,
            payload    TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS media_publish (
            item_id    INTEGER NOT NULL,
            path       TEXT NOT NULL,
            mode       TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (item_id, path)
        );
        -- BUG-1208：源条目已打包进哪个 OHC 合集的事实出口。
        -- ohc_id 是 schema=3 文件的 uuid（文件名），episode_index 是该源在合集内的集序。
        -- 一条源可属多个合集（BUG-702 同集多来源），故主键为三元组。
        CREATE TABLE IF NOT EXISTS media_ohc_membership (
            item_id       INTEGER NOT NULL,
            ohc_id        TEXT NOT NULL,
            episode_index INTEGER NOT NULL DEFAULT 0,
            created_at    INTEGER NOT NULL,
            PRIMARY KEY (item_id, ohc_id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_ohc_membership_item ON media_ohc_membership(item_id);
        -- BUG-1230：水印候选（检测证据 + 人工裁定）。只存证据，不参与筛选；
        -- 筛选真源仍是 media_item.watermark_verdict。登记进 MEDIA_RUNTIME_TABLES
        -- （随库复制、不清零），不进 MEDIA_TABLES 历史迁移校验清单。
        CREATE TABLE IF NOT EXISTS media_watermark_candidate (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            item_id       INTEGER NOT NULL,
            text          TEXT NOT NULL,
            bbox_x        INTEGER NOT NULL,
            bbox_y        INTEGER NOT NULL,
            bbox_w        INTEGER NOT NULL,
            bbox_h        INTEGER NOT NULL,
            first_t       INTEGER NOT NULL,
            last_t        INTEGER NOT NULL,
            span_sec      INTEGER NOT NULL,
            coverage      REAL NOT NULL,
            frame_indices TEXT NOT NULL,
            verdict       INTEGER NOT NULL DEFAULT 0,
            decided_by    TEXT,
            decided_at    INTEGER,
            created_at    INTEGER NOT NULL,
            -- BUG-1377：候选证据来源与人工可信度。机器只写 ocr；人工补录/纠正写 manual，
            -- original_text 保留被纠正前的原识别文字，verdict 真源仍不在这里。
            source TEXT NOT NULL DEFAULT 'ocr',
            confidence REAL NOT NULL DEFAULT 0,
            original_text TEXT,
            FOREIGN KEY(item_id) REFERENCES media_item(id)
        );
        CREATE INDEX IF NOT EXISTS idx_media_watermark_candidate_item
            ON media_watermark_candidate(item_id, span_sec DESC);
        -- BUG-1283（方案 D）：内容类型从编译期常量改为可管理配置。
        -- code        = 落库值（media_item.content_type），一旦有存量不可改。
        -- label       = 界面显示名（用户可改，前端不再查 i18n 固定键）。
        -- playable    = 该类型能否直放；false 只保留「预览来源」源浏览。
        -- builtin     = 内置项只允许 enabled=0 禁用，禁止删除（存量永远可读）。
        -- enabled     = false 时拦新写入（PATCH / 入库 / 导入），不改写存量。
        -- sort        = 下拉与分桶顺序。
        CREATE TABLE IF NOT EXISTS media_content_type (
            code     TEXT PRIMARY KEY,
            label    TEXT NOT NULL,
            playable INTEGER NOT NULL DEFAULT 1,
            sort     INTEGER NOT NULL DEFAULT 0,
            builtin  INTEGER NOT NULL DEFAULT 0,
            enabled  INTEGER NOT NULL DEFAULT 1
        );
        -- 内置七项种子：INSERT OR IGNORE 保证幂等；用户改过的 label/playable/sort/enabled
        -- 不会被重新覆盖。顺序与前端展示顺序一致（main/pv/pt/trailer/special/omake/other）。
        -- special（特典）默认不可直放（用户 2026-12-05：「特典这些都是不可直接播放的，只有源浏览」）；
        -- 番外由用户在设置页新增一项（如 spinoff），默认 playable=1，零代码改动。
        INSERT OR IGNORE INTO media_content_type(code,label,playable,sort,builtin,enabled) VALUES
            ('main','正片',1,0,1,1),
            ('pv','PV',1,1,1,1),
            ('pt','PT',1,2,1,1),
            ('trailer','预告',1,3,1,1),
            ('special','特典',0,4,1,1),
            ('omake','花絮',1,5,1,1),
            ('other','其他',1,6,1,1);
        "#;

/// 建表（幂等）。`orig-tg` 与 `orig-daemon` 共用这一份，DDL 不再有第二个所有者。
///
/// 返回 `libsql::Result<()>` 是刻意的：`orig-tg::media::migrate` 的签名就是它，
/// 替换内联建表批时零适配层；`orig-media` 内部仍靠 `From<libsql::Error>` 提升。
pub async fn migrate(conn: &Connection) -> libsql::Result<()> {
    // libsql 0.9 的 execute_batch 返回 Result<BatchRows, _>；建表批不需要结果集。
    conn.execute_batch(CORE_DDL).await.map(|_| ())?;
    // 2026-12-11 三态名单：旧库补 state 列（BUG-032 纪律——单独 pragma 探测 +
    // ALTER，绝不塞进 CORE_DDL 批，否则旧库首启整批失败回落空库）。
    let probe = conn
        .prepare("SELECT 1 FROM pragma_table_info('watermark_blacklist') WHERE name = 'state'")
        .await?;
    let exists = probe.query(()).await?.next().await?.is_some();
    if !exists {
        conn.execute(
            "ALTER TABLE watermark_blacklist ADD COLUMN state TEXT NOT NULL DEFAULT 'black'",
            (),
        )
        .await?;
    }
    // BUG-1377：旧库候选表补三列。逐列 pragma 探测 + ALTER，绝不塞进 CORE_DDL
    // （旧库首启整批 CREATE IF NOT EXISTS 不会补列，混在一起会让升级静默失败）。
    for (column, ddl) in [
        ("source", "ALTER TABLE media_watermark_candidate ADD COLUMN source TEXT NOT NULL DEFAULT 'ocr'"),
        ("confidence", "ALTER TABLE media_watermark_candidate ADD COLUMN confidence REAL NOT NULL DEFAULT 0"),
        ("original_text", "ALTER TABLE media_watermark_candidate ADD COLUMN original_text TEXT"),
    ] {
        let mut probe = conn
            .prepare(&format!(
                "SELECT 1 FROM pragma_table_info('media_watermark_candidate') WHERE name = '{column}'"
            ))
            .await?;
        let exists = probe.query(()).await?.next().await?.is_some();
        if !exists {
            conn.execute(ddl, ()).await?;
        }
    }
    Ok(())
}

/// 反证伪用：白名单不得把 TG 域表收进来，也不得有重复项。
pub fn assert_table_lists_sane() -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for t in MEDIA_TABLES {
        if !seen.insert(*t) {
            return Err(crate::MediaError::Invariant(format!(
                "MEDIA_TABLES 有重复项: {t}"
            )));
        }
        if TG_TABLES.contains(t) {
            return Err(crate::MediaError::Invariant(format!(
                "{t} 同时出现在媒体库与 TG 域白名单"
            )));
        }
    }
    if !TG_TABLES.contains(&"media_message") {
        return Err(crate::MediaError::Invariant(
            "TG_TABLES 必须显式包含 media_message（前缀误判陷阱）".into(),
        ));
    }
    if !MEDIA_TABLES.contains(&"media_episode") {
        return Err(crate::MediaError::Invariant(
            "MEDIA_TABLES 必须包含 media_episode（一集恒一行）".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-11：旧库（只有 text/created_at）升级后必须补出 state='black'，
    /// 且重复 migrate 幂等 —— 否则升级首启会整批失败回落空库（BUG-032 纪律）。
    #[tokio::test]
    async fn migrate_adds_watermark_state_to_old_table() {
        let db = libsql::Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute(
            "CREATE TABLE watermark_blacklist (\
             id INTEGER PRIMARY KEY AUTOINCREMENT, \
             text TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)",
            (),
        )
        .await
        .unwrap();
        migrate(&conn).await.unwrap();
        conn.execute(
            "INSERT INTO watermark_blacklist (text, created_at) VALUES ('old-row', 0)",
            (),
        )
        .await
        .unwrap();
        let mut rows = conn
            .query(
                "SELECT state FROM watermark_blacklist WHERE text = 'old-row'",
                (),
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        assert_eq!(row.get::<String>(0).unwrap(), "black");
        migrate(&conn).await.unwrap(); // 幂等
    }

    /// BUG-1377：旧库候选表升级后必须补出 source/confidence/original_text，
    /// 且存量 OCR 候选默认值不能把人工来源或可信度凭空造出来；重复 migrate 幂等。
    #[tokio::test]
    async fn migrate_adds_manual_correction_columns_to_old_candidate_table() {
        let db = libsql::Builder::new_local(":memory:").build().await.unwrap();
        let conn = db.connect().unwrap();
        conn.execute(
            "CREATE TABLE media_watermark_candidate (\
             id INTEGER PRIMARY KEY AUTOINCREMENT, \
             item_id INTEGER NOT NULL, text TEXT NOT NULL, \
             bbox_x INTEGER NOT NULL, bbox_y INTEGER NOT NULL, \
             bbox_w INTEGER NOT NULL, bbox_h INTEGER NOT NULL, \
             first_t INTEGER NOT NULL, last_t INTEGER NOT NULL, \
             span_sec INTEGER NOT NULL, coverage REAL NOT NULL, \
             frame_indices TEXT NOT NULL, verdict INTEGER NOT NULL DEFAULT 0, \
             created_at INTEGER NOT NULL)",
            (),
        )
        .await
        .unwrap();
        migrate(&conn).await.unwrap();
        conn.execute(
            "INSERT INTO media_watermark_candidate \
             (item_id,text,bbox_x,bbox_y,bbox_w,bbox_h,first_t,last_t,span_sec,coverage,frame_indices,created_at) \
             VALUES (1,'xunse.org',0,0,0,0,0,0,0,0,'[]',0)",
            (),
        )
        .await
        .unwrap();
        let mut rows = conn
            .query(
                "SELECT source, confidence, original_text FROM media_watermark_candidate",
                (),
            )
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        assert_eq!(row.get::<String>(0).unwrap(), "ocr");
        assert_eq!(row.get::<f64>(1).unwrap(), 0.0);
        assert_eq!(row.get::<Option<String>>(2).unwrap(), None);
        migrate(&conn).await.unwrap(); // 幂等
    }

    #[test]
    fn media_message_is_not_a_media_table() {
        assert!(!MEDIA_TABLES.contains(&"media_message"));
        assert!(TG_TABLES.contains(&"media_message"));
    }

    #[test]
    fn table_lists_are_disjoint_and_unique() {
        assert_table_lists_sane().expect("白名单必须自洽");
    }

    #[test]
    fn core_ddl_keeps_episode_slot_unique() {
        // BUG-720：这条约束丢了就会出现两个「第一集」；BUG-1051 扩为含 part 的四元组。
        assert!(CORE_DDL.contains("UNIQUE(series_id, season, episode_no, episode_part)"));
        assert!(CORE_DDL.contains("episode_part INTEGER NOT NULL DEFAULT 0"));
        assert!(CORE_DDL.contains("CREATE TABLE IF NOT EXISTS media_series_image"));
        // BUG-1208：归属表必须在 CORE_DDL 与白名单同时登记（反向突变任一处即判红）。
        assert!(CORE_DDL.contains("CREATE TABLE IF NOT EXISTS media_ohc_membership"));
        assert!(MEDIA_TABLES.contains(&"media_ohc_membership"));
        for t in ["media_item", "media_series", "media_episode", "media_blob"] {
            assert!(CORE_DDL.contains(&format!("CREATE TABLE IF NOT EXISTS {t}")));
        }
    }

    #[tokio::test]
    async fn migrate_is_idempotent_and_creates_all_core_tables() {
        let dir = crate::own_store::fixture_dir("schema_migrate");
        let db = dir.join("media_library.db");
        let conn = libsql::Builder::new_local(&db)
            .build()
            .await
            .unwrap()
            .connect()
            .unwrap();
        migrate(&conn).await.unwrap();
        migrate(&conn).await.unwrap();

        let mut rows = conn
            .query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                (),
            )
            .await
            .unwrap();
        let mut names = Vec::new();
        while let Some(r) = rows.next().await.unwrap() {
            names.push(r.get::<String>(0).unwrap());
        }
        for t in [
            "media_item",
            "media_series",
            "media_episode",
            "media_tag",
            "media_item_tag",
            "media_series_tag",
            "media_blob",
            "media_publish",
            "media_series_image",
        ] {
            assert!(names.contains(&t.to_string()), "缺少表 {t}");
        }
        assert!(!names.iter().any(|n| TG_TABLES.contains(&n.as_str())));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
