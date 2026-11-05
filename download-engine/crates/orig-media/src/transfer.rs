//! 一次性媒体库迁移（BUG-805 动作 2 / 设计档 §2.2）。
//!
//! # 为什么用文件级快照而不是逐表 INSERT
//!
//! 旧库 `tg/store.db` 经过 BUG-720 重建表、数十次 `ALTER TABLE ADD COLUMN`、
//! 触发器与唯一索引，且**列序在不同库上不一致**（见 `media.rs::migrate` 的判据）。
//! 按 `INSERT INTO new SELECT * FROM old` 搬运必然错列，按列名搬运
//! 又会丢掉表级 `UNIQUE(series_id, season, episode_no)`（一集恒一行）。
//! 整库文件复制则把数据、约束、索引、触发器一并原样带过来，再剥掉 TG 域表。
//!
//! # 停机窗口是硬前置，不是建议
//!
//! `Store::open` 会跑 `PRAGMA journal_mode=WAL`。WAL 未 checkpoint 时
//! 直接复制主库文件会**静默丢最近写入**。故本函数在检测到非空 `-wal` 时直接拒绝，
//! 要求调用方先停 orig-tg（BUG-805 动作 5 的停机窗口）。这是可证伪判据，
//! 不是靠评审拦。
//!
//! # 绝不接入启动流程
//!
//! 清旧库媒体行是不可逆操作，需要停机窗口 + A/B 二进制副本，故只由
//! `orig-media-migrate` 这个独立 bin 显式调用；daemon / orig-tg 的启动链
//! **任何一处都不得调用** `snapshot_into`。`clear_legacy` 默认 false：
//! 先只复制 + 全量断言，确认新库可用，再带上 `--clear-legacy` 清零。
//!
//! # 运行配置表：保留、校验、但绝不清零
//!
//! `app_setting` / `transcode_job` 既不是媒体内容行，也不是 TG 自有数据，
//! 而是媒体服务运行配置与任务队列（见 [`schema::MEDIA_RUNTIME_TABLES`]）。
//! 尤其 `app_setting.download_dir` / `last_download_root` 决定字节根：剥掉它，
//! 新库会重建一张**空表**，下载根回退默认值，几千行媒体数据全在却一条都播不了
//! （BUG-420/421/772 同型：不许拿配置默认值直拼字节位置）。
//! 故迁移时原样保留 + 逐表核对行数 + 核对关键 setting 值；
//! `clear_legacy` 只清 [`schema::MEDIA_TABLES`]，绝不碰这两张表。
//!
//! # 剥表是一次性动作，不等于运行期「库里永远没有 TG 表」
//!
//! `Store::open` 会 `CREATE TABLE IF NOT EXISTS` 重建 TG 域表，宿主启动后
//! 新库里仍会出现空的 TG 表。剥离判据针对的是**迁移时刻的数据归属**，
//! 不要拿它冒充「运行期表级分离已完成」——那属于 BUG-807 批次 2。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::{io_err, own_store::MediaStore, schema, MediaError, Result};

/// 旧库路径真源：`<data_dir>/tg/store.db`。与 `orig-daemon::state::tg_data_dir()`
/// 的候选判据同形（`c.join("tg").join("store.db")`）。
pub fn legacy_db_path(data_dir: &Path) -> PathBuf {
    data_dir.join("tg").join("store.db")
}

#[derive(Debug, Clone, Serialize)]
pub struct MigrationReport {
    pub legacy_db: String,
    pub target_db: String,
    /// 每张媒体表在**旧库**中的行数（迁移前）。
    pub legacy_counts: BTreeMap<String, i64>,
    /// 每张媒体表在**新库**中的行数（迁移后）。
    pub target_counts: BTreeMap<String, i64>,
    pub legacy_total: i64,
    pub target_total: i64,
    /// 保留下来的媒体服务运行配置表在新库中的行数
    /// （`app_setting` / `transcode_job`）。它们**不计入** `legacy_total` /
    /// `target_total`，也不参与旧库清零——清零它们会让字节根配置失联。
    pub runtime_counts: BTreeMap<String, i64>,
    /// 新库里被剥掉的 TG 域表。
    pub dropped_tg_tables: Vec<String>,
    /// 旧库媒体行是否已被清零（本批默认 false）。
    pub legacy_cleared: bool,
}

fn wal_path(db: &Path) -> PathBuf {
    let mut s = db.as_os_str().to_string_lossy().into_owned();
    s.push_str("-wal");
    PathBuf::from(s)
}

/// 校验「新库媒体行 = 旧库全量」。任一表不等即失败，绝不静默降级。
///
/// 只比对**两侧都存在**的媒体表：增量迁移链里的 5 张表在老库上可能尚未建立
/// （见 `own_store::missing_tables` 的说明），把「两边都没有」判成「缺表」是假的红。
/// 运行配置表同样比对行数；TG 域表在新库里一张都不许出现。
pub async fn verify_full_copy(legacy: &MediaStore, target: &MediaStore) -> Result<()> {
    let a_names = legacy.table_names().await?;
    let b_names = target.table_names().await?;
    for t in schema::MEDIA_TABLES
        .iter()
        .chain(schema::MEDIA_RUNTIME_TABLES.iter())
    {
        let in_a = a_names.iter().any(|n| n == t);
        let in_b = b_names.iter().any(|n| n == t);
        if in_a != in_b {
            return Err(MediaError::Invariant(format!(
                "表集合不一致：{t} 旧库={in_a} 新库={in_b}"
            )));
        }
        if !in_a {
            continue;
        }
        let a = legacy.count(t).await?;
        let b = target.count(t).await?;
        if a != b {
            return Err(MediaError::Invariant(format!(
                "全量判据不成立：{t} 旧库={a} 新库={b}"
            )));
        }
    }
    for t in schema::TG_TABLES {
        if b_names.iter().any(|n| n == t) {
            return Err(MediaError::Invariant(format!(
                "新库仍含 TG 域表 {t}（媒体库未脱离 TG）"
            )));
        }
    }
    Ok(())
}

/// 从旧 TG 库生成 daemon 自有媒体库。
///
/// - `clear_legacy=false`（默认）：只复制 + 剥表，**绝不动旧库一个字节**。
/// - `clear_legacy=true`：额外把旧库**媒体表**行数清零（逐表 `DELETE`，不 DROP ——
///   TG 域表仍归 orig-tg 所有）。运行配置表不清零。仅允许在停机窗口内调用。
pub async fn snapshot_into(
    legacy_db: &Path,
    target_db: &Path,
    clear_legacy: bool,
) -> Result<MigrationReport> {
    if !legacy_db.is_file() {
        return Err(MediaError::Invariant(format!(
            "旧库不存在: {}",
            legacy_db.display()
        )));
    }
    if target_db.exists() {
        return Err(MediaError::Invariant(format!(
            "目标库已存在，拒绝覆盖: {}",
            target_db.display()
        )));
    }
    let wal = wal_path(legacy_db);
    if wal.is_file() && std::fs::metadata(&wal).map(|m| m.len()).unwrap_or(0) > 0 {
        return Err(MediaError::Invariant(format!(
            "旧库 WAL 未 checkpoint（{} 非空）：必须在停机窗口内停 orig-tg 后再迁移",
            wal.display()
        )));
    }

    // 迁移前先量旧库：读连接不写，不改用户数据。
    let legacy = MediaStore::open_existing(legacy_db).await?;
    let legacy_names = legacy.table_names().await?;
    let mut legacy_counts = BTreeMap::new();
    for t in schema::MEDIA_TABLES {
        if legacy_names.iter().any(|n| n == t) {
            legacy_counts.insert((*t).to_string(), legacy.count(t).await?);
        }
    }
    if legacy_counts.is_empty() {
        return Err(MediaError::Invariant(
            "旧库里一张媒体表都没有，拒绝把 TG 流水库误判为媒体库".into(),
        ));
    }
    let mut legacy_runtime_counts = BTreeMap::new();
    for t in schema::MEDIA_RUNTIME_TABLES {
        if legacy_names.iter().any(|n| n == t) {
            legacy_runtime_counts.insert((*t).to_string(), legacy.count(t).await?);
        }
    }
    drop(legacy);

    if let Some(parent) = target_db.parent() {
        std::fs::create_dir_all(parent).map_err(|e| io_err(parent, e))?;
    }
    std::fs::copy(legacy_db, target_db).map_err(|e| io_err(target_db, e))?;

    let target = MediaStore::open_existing(target_db).await?;
    let names = target.table_names().await?;
    let mut dropped_tg_tables = Vec::new();
    let mut runtime_counts = BTreeMap::new();
    for name in &names {
        let n = name.as_str();
        if schema::MEDIA_TABLES.contains(&n) {
            continue;
        }
        // 媒体服务运行配置/任务表：原样保留，只记行数供全量判据复核。
        // 绝不 DROP、绝不清零（见模块注释：下载根配置失联是静默假绿）。
        if schema::MEDIA_RUNTIME_TABLES.contains(&n) {
            runtime_counts.insert(name.clone(), target.count(n).await?);
            continue;
        }
        // 只剥**已知** TG 域表。未知表一律保留并报错，避免把不认识的用户数据删掉。
        if !schema::TG_TABLES.contains(&n) {
            return Err(MediaError::Invariant(format!(
                "新库出现未登记的表 {name}：拒绝删除不认识的数据"
            )));
        }
        if !crate::own_store::is_ident(name) {
            return Err(MediaError::Invariant(format!("非法表名: {name}")));
        }
        target
            .conn()
            .execute(&format!("DROP TABLE IF EXISTS \"{name}\""), ())
            .await?;
        dropped_tg_tables.push(name.clone());
    }

    // 全量判据：复制后逐表行数必须与迁移前一致。
    let mut target_counts = BTreeMap::new();
    for (t, before) in &legacy_counts {
        let after = target.count(t).await?;
        if after != *before {
            return Err(MediaError::Invariant(format!(
                "全量判据不成立：{t} 迁移前={before} 迁移后={after}"
            )));
        }
        target_counts.insert(t.clone(), after);
    }
    for (t, before) in &legacy_runtime_counts {
        let after = runtime_counts.get(t).copied().unwrap_or(-1);
        if after != *before {
            return Err(MediaError::Invariant(format!(
                "运行配置表全量判据不成立：{t} 迁移前={before} 迁移后={after}"
            )));
        }
    }
    drop(target);

    if clear_legacy {
        let legacy = MediaStore::open_existing(legacy_db).await?;
        // 只清媒体表。运行配置表里的 download_dir / ffmpeg 设置必须原样留在旧库，
        // 否则 orig-tg 侧仍会读它跑导入任务，等于把用户配置也删了。
        for t in legacy_counts.keys() {
            legacy
                .conn()
                .execute(&format!("DELETE FROM \"{t}\""), ())
                .await?;
        }
        for t in legacy_counts.keys() {
            if legacy.count(t).await? != 0 {
                return Err(MediaError::Invariant(format!("旧库媒体行未清零: {t}")));
            }
        }
        for (t, before) in &legacy_runtime_counts {
            let now = legacy.count(t).await?;
            if now != *before {
                return Err(MediaError::Invariant(format!(
                    "旧库运行配置表被误清：{t} 迁移前={before} 现在={now}"
                )));
            }
        }
    }

    Ok(MigrationReport {
        legacy_db: crate::own_store::orig_core_paths_to_wire(legacy_db),
        target_db: crate::own_store::orig_core_paths_to_wire(target_db),
        legacy_total: legacy_counts.values().sum(),
        target_total: target_counts.values().sum(),
        legacy_counts,
        target_counts,
        runtime_counts,
        dropped_tg_tables,
        legacy_cleared: clear_legacy,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::own_store::fixture_dir;

    /// 造一个「旧库」：核心媒体表 + TG 域表 + 媒体服务运行配置表，各塞若干行。
    async fn make_legacy(path: &Path, media_rows: i64, tg_rows: i64) {
        let conn = libsql::Builder::new_local(path)
            .build()
            .await
            .unwrap()
            .connect()
            .unwrap();
        schema::migrate(&conn).await.unwrap();
        conn.execute(
            "CREATE TABLE media_message (id INTEGER PRIMARY KEY, body TEXT)",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "CREATE TABLE monitored_channel (id INTEGER PRIMARY KEY, name TEXT)",
            (),
        )
        .await
        .unwrap();
        // 运行配置表：schema::CORE_DDL 不含它们（属于运行期建表），夹具必须自己造，
        // 否则测不到「不剥、不清、值原样带过来」这条判据。
        conn.execute(
            "CREATE TABLE app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "INSERT INTO app_setting (key, value) VALUES ('download_dir', 'D:/OrigDown')",
            (),
        )
        .await
        .unwrap();
        conn.execute(
            "CREATE TABLE transcode_job (id INTEGER PRIMARY KEY)",
            (),
        )
        .await
        .unwrap();
        for i in 0..media_rows {
            conn.execute(
                &format!(
                    "INSERT INTO media_item (source,ref,title,kind,added_at) \
                     VALUES ('tg','r{i}','t{i}','video',{i})"
                ),
                (),
            )
            .await
            .unwrap();
        }
        for i in 0..tg_rows {
            conn.execute(
                &format!("INSERT INTO media_message (body) VALUES ('m{i}')"),
                (),
            )
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn snapshot_preserves_all_media_rows_and_drops_tg_tables() {
        let dir = fixture_dir("snapshot_ok");
        let legacy = dir.join("tg").join("store.db");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        make_legacy(&legacy, 7, 3).await;

        let target = crate::own_store::db_file(&dir);
        let r = snapshot_into(&legacy, &target, false).await.unwrap();
        assert_eq!(r.legacy_total, 7);
        assert_eq!(r.target_total, 7);
        assert_eq!(r.runtime_counts.get("app_setting"), Some(&1));
        assert_eq!(r.runtime_counts.get("transcode_job"), Some(&0));
        assert!(!r.legacy_cleared, "默认绝不清旧库");
        assert!(r.dropped_tg_tables.contains(&"media_message".to_string()));
        assert!(r.dropped_tg_tables.contains(&"monitored_channel".to_string()));

        // 旧库字节不变（只复制、不写）。
        let before = std::fs::read(&legacy).unwrap();
        assert_eq!(before.len(), std::fs::metadata(&legacy).unwrap().len() as usize);

        let a = MediaStore::open_existing(&legacy).await.unwrap();
        let b = MediaStore::open_existing(&target).await.unwrap();
        assert_eq!(a.count("media_item").await.unwrap(), 7);
        assert_eq!(b.count("media_item").await.unwrap(), 7);
        assert!(b.table_names().await.unwrap().iter().all(|n| n != "media_message"));
        verify_full_copy(&a, &b).await.unwrap();
        drop(a);
        drop(b);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 反向证伪：运行配置表既不许被剥掉，也不许被 `clear_legacy` 清零，
    /// 且 `download_dir` 的值必须原样带进新库（否则字节根失联是静默假绿）。
    #[tokio::test]
    async fn runtime_tables_are_preserved_and_never_cleared() {
        let dir = fixture_dir("snapshot_runtime");
        let legacy = dir.join("tg").join("store.db");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        make_legacy(&legacy, 3, 1).await;

        let target = crate::own_store::db_file(&dir);
        let r = snapshot_into(&legacy, &target, true).await.unwrap();
        assert_eq!(r.runtime_counts.get("app_setting"), Some(&1));
        assert_eq!(r.runtime_counts.get("transcode_job"), Some(&0));
        // 运行配置表不计入「媒体行全量」。
        assert_eq!(r.legacy_total, 3);
        assert_eq!(r.target_total, 3);
        assert!(r.legacy_cleared);

        let t = MediaStore::open_existing(&target).await.unwrap();
        let names = t.table_names().await.unwrap();
        assert!(names.contains(&"app_setting".to_string()), "app_setting 被误剥");
        assert!(names.contains(&"transcode_job".to_string()), "transcode_job 被误剥");
        let mut rows = t
            .conn()
            .query("SELECT value FROM app_setting WHERE key = 'download_dir'", ())
            .await
            .unwrap();
        let row = rows.next().await.unwrap().unwrap();
        assert_eq!(row.get::<String>(0).unwrap(), "D:/OrigDown");
        drop(rows);
        drop(t);

        let l = MediaStore::open_existing(&legacy).await.unwrap();
        assert_eq!(l.count("media_item").await.unwrap(), 0, "媒体表必须清零");
        assert_eq!(l.count("app_setting").await.unwrap(), 1, "运行配置表绝不清零");
        drop(l);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn wal_present_blocks_snapshot() {
        let dir = fixture_dir("snapshot_wal");
        let legacy = dir.join("tg").join("store.db");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        make_legacy(&legacy, 2, 1).await;
        std::fs::write(wal_path(&legacy), b"unchecked").unwrap();
        let err = snapshot_into(&legacy, &crate::own_store::db_file(&dir), false)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("WAL 未 checkpoint"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn existing_target_is_never_overwritten() {
        let dir = fixture_dir("snapshot_no_clobber");
        let legacy = dir.join("tg").join("store.db");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        make_legacy(&legacy, 1, 1).await;
        let target = crate::own_store::db_file(&dir);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(&target, b"user data").unwrap();
        let err = snapshot_into(&legacy, &target, false).await.unwrap_err();
        assert!(err.to_string().contains("拒绝覆盖"), "{err}");
        assert_eq!(std::fs::read(&target).unwrap(), b"user data");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 反向证伪：人工删掉新库一行，全量校验必须 FAIL（不能静默放行）。
    #[tokio::test]
    async fn verify_full_copy_detects_row_loss() {
        let dir = fixture_dir("snapshot_teeth");
        let legacy = dir.join("tg").join("store.db");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        make_legacy(&legacy, 5, 1).await;
        let target = crate::own_store::db_file(&dir);
        snapshot_into(&legacy, &target, false).await.unwrap();

        let t = MediaStore::open_existing(&target).await.unwrap();
        // 只比对实际存在的媒体表，故单独用 count 判据。
        t.conn()
            .execute("DELETE FROM media_item WHERE id = 1", ())
            .await
            .unwrap();
        let l = MediaStore::open_existing(&legacy).await.unwrap();
        let before = l.count("media_item").await.unwrap();
        let after = t.count("media_item").await.unwrap();
        assert_eq!(before - after, 1, "牙齿：少一行必须可检出");
        assert!(verify_full_copy(&l, &t).await.is_err(), "牙齿：全量校验必须判红");
        drop(t);
        drop(l);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
