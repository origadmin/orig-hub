//! daemon **自有**媒体库（BUG-805 / D2-A 拆库实体）。
//!
//! 物理证据：库文件是 `<data_dir>/media/media_library.db`，与 TG 插件的
//! `<data_dir>/tg/store.db` **平级、不在 tg 数据目录内**。TG 进程被 kill 后，
//! daemon 这条连接仍然活着 —— 这正是 BUG-600「tg 进程 kill 后媒体库仍可读」的
//! 结构前提。此前 `orig-tg::Store` 把 TG 流水表与媒体表开在同一个连接上，
//! 所以「TG 挂了」必然等于「资料库失明」。
//!
//! D2-C（BUG-807 批次 2）把 `orig-daemon/src/state.rs::tg_db_path()` 的默认值也指向
//! 本文件：orig-tg 与 daemon 各自持有一条连接（WAL + busy_timeout 在 `Store::open`
//! 设置），入库任务与媒体主数据因而同库。**文件仍归 daemon 自有、不在 tg 数据目录内**，
//! TG 进程被 kill 不会带走 daemon 的连接；「媒体库脱离 TG」的结构判据不变。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use libsql::Connection;
use serde::Serialize;

use crate::{io_err, schema, MediaError, Result};

/// 媒体库文件名（单一真源）。
pub const MEDIA_DB_FILE: &str = "media_library.db";

/// 媒体库相对数据根的子目录。刻意与 `tg/` 平级：进 `tg/` 就等于没拆库。
pub const MEDIA_SUBDIR: &str = "media";

pub fn db_file(data_dir: &Path) -> PathBuf {
    data_dir.join(MEDIA_SUBDIR).join(MEDIA_DB_FILE)
}

/// 测试夹具目录（放系统临时盘：D: fsync 慢一个量级，墙钟类测试不落 D:）。
pub fn fixture_dir(tag: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "orig-media-{tag}-{}-{stamp}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("fixture dir must be creatable");
    dir
}

/// daemon 侧媒体库句柄。连接归 daemon 进程所有，与 `orig_tg::AppState` 无关。
pub struct MediaStore {
    conn: Connection,
    db_path: PathBuf,
}

/// 对外状态。D2-A 阶段这里有一组「恒 false」哨兵防提前宣布切流完成；
/// D2-B 之后路由归 daemon、数据已迁移，那些常量就成了**假红**。
/// 现在每个字段都由可证伪事实决定：库侧结构（`migrated` / `schema_complete`）
/// 与宿主注册事实（`cutover` / `serving` / `traffic_owner`，由 `status()` 入参传入）。
#[derive(Debug, Clone, Serialize)]
pub struct MediaStatus {
    /// 库文件是否已由 daemon 自己打开。
    pub opened: bool,
    /// 库侧证据：13 张媒体表齐全且有行（文件级快照迁移后的形态）。
    /// 新建空库只有 8 张核心表 ⇒ false；删一张表或清空数据 ⇒ 重新 false。
    pub migrated: bool,
    /// 注册事实 + 库侧证据：宿主已挂 `/api/media/*` 且库已完成迁移。
    pub cutover: bool,
    /// 注册事实：宿主是否真的把 `/api/media/*` 挂在自己身上。
    pub serving: bool,
    /// `MEDIA_TABLES` 是否全部存在。新建空库为 false，快照迁移后为 true。
    /// 绝不拿「端点在」冒充「schema 完整」。
    pub schema_complete: bool,
    /// 库文件路径（对外一律 `/`）。
    pub db_path: String,
    /// 每张媒体表的行数（只含库里实际存在的表）。
    pub tables: BTreeMap<String, i64>,
    /// 尚未建立的媒体表（新建空库时非空，如实列出）。
    pub missing_tables: Vec<String>,
    /// 媒体表行数合计。
    pub total_rows: i64,
    /// 当前由谁注册并承担前端媒体流量。
    pub traffic_owner: &'static str,
}

impl MediaStore {
    /// 打开（不存在则创建）并建表。失败**不吞**：调用方决定是降级还是报障。
    pub async fn open(data_dir: &Path) -> Result<Self> {
        let db_path = db_file(data_dir);
        let parent = db_path
            .parent()
            .ok_or_else(|| MediaError::Invariant("媒体库路径没有父目录".into()))?;
        std::fs::create_dir_all(parent).map_err(|e| io_err(parent, e))?;
        let conn = libsql::Builder::new_local(&db_path)
            .build()
            .await?
            .connect()?;
        // 与 orig-tg 同一条迁移入口：DDL 只有一份，不会长出两套 schema。
        schema::migrate(&conn).await?;
        Ok(Self { conn, db_path })
    }

    /// 仅用于迁移器：从一个已存在的库文件打开连接。
    pub async fn open_existing(path: &Path) -> Result<Self> {
        if !path.is_file() {
            return Err(MediaError::Invariant(format!(
                "库文件不存在: {}",
                path.display()
            )));
        }
        let conn = libsql::Builder::new_local(path)
            .build()
            .await?
            .connect()?;
        Ok(Self {
            conn,
            db_path: path.to_path_buf(),
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    /// 列出库里所有用户表（排除 sqlite 内部表）。
    pub async fn table_names(&self) -> Result<Vec<String>> {
        let mut rows = self
            .conn
            .query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
                (),
            )
            .await?;
        let mut names = Vec::new();
        while let Some(r) = rows.next().await? {
            names.push(r.get::<String>(0)?);
        }
        Ok(names)
    }

    pub async fn count(&self, table: &str) -> Result<i64> {
        if !is_ident(table) {
            return Err(MediaError::Invariant(format!("非法表名: {table}")));
        }
        let mut rows = self
            .conn
            .query(&format!("SELECT COUNT(*) FROM \"{table}\""), ())
            .await?;
        match rows.next().await? {
            Some(r) => Ok(r.get::<i64>(0)?),
            None => Ok(0),
        }
    }

    /// 媒体表逐表行数（只统计库里**实际存在**的媒体表）。
    ///
    /// 为什么允许缺表：`orig-tg::media::migrate` 的建表链里，后 5 张表
    /// （`media_episode_source` / `image` / `skip_segment` / `removed` /
    /// `media_series_removed`）是在增量迁移段里逐条 `CREATE` 的，不在核心建表批中。
    /// daemon 新建的空库只有 8 张核心表是**真实现状**，硬报「缺表」是拿目标态
    /// 冒充现状。缺哪张由 `missing_tables` 如实列出，迁移器才做严格全量判据。
    pub async fn media_counts(&self) -> Result<BTreeMap<String, i64>> {
        let names = self.table_names().await?;
        let mut out = BTreeMap::new();
        for t in schema::MEDIA_TABLES {
            if names.iter().any(|n| n.as_str() == *t) {
                out.insert((*t).to_string(), self.count(t).await?);
            }
        }
        Ok(out)
    }

    pub async fn missing_tables(&self) -> Result<Vec<String>> {
        let names = self.table_names().await?;
        Ok(schema::MEDIA_TABLES
            .iter()
            .filter(|t| !names.iter().any(|n| n.as_str() == **t))
            .map(|t| (*t).to_string())
            .collect())
    }

    /// `media_routes_registered`：宿主是否真的把 `/api/media/*` 挂到了自己身上。
    /// 库层不知道路由归属，必须由调用方传入，不许在库里猜（防假绿）。
    pub async fn status(&self, media_routes_registered: bool) -> Result<MediaStatus> {
        let tables = self.media_counts().await?;
        let missing_tables = self.missing_tables().await?;
        let total_rows = tables.values().sum();
        // 文件级快照迁移后的库：13 张媒体表齐全且有行。新建空库只有 8 张核心表，
        // 用户手工插几行也造不出完整 schema ⇒ 这是库侧**可证伪**证据，
        // 不是拿「行数 > 0」猜「迁移过了」。删一张表或清空就重新变 false。
        let schema_complete = missing_tables.is_empty();
        let migrated = schema_complete && total_rows > 0;
        Ok(MediaStatus {
            opened: true,
            migrated,
            cutover: media_routes_registered && migrated,
            serving: media_routes_registered,
            schema_complete,
            db_path: orig_core_paths_to_wire(&self.db_path),
            tables,
            missing_tables,
            total_rows,
            traffic_owner: if media_routes_registered {
                "orig-daemon"
            } else {
                "orig-tg"
            },
        })
    }
}

/// 对外路径一律 `/`。这里不引入 orig-core 依赖（保持 crate 最小），
/// 用同一套规范化规则：Windows 分隔符统一成正斜杠。
pub(crate) fn orig_core_paths_to_wire(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// 表名只允许 `[A-Za-z0-9_]`，防止 SQL 拼接注入（表名不能参数化）。
pub(crate) fn is_ident(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn db_file_is_outside_tg_dir() {
        let p = db_file(Path::new("D:/data"));
        let s = orig_core_paths_to_wire(&p);
        assert_eq!(s, "D:/data/media/media_library.db");
        assert!(!s.contains("/tg/"), "媒体库绝不能落在 tg 数据目录内");
    }

    #[test]
    fn ident_guard_rejects_injection() {
        assert!(is_ident("media_item"));
        assert!(!is_ident("media_item; DROP TABLE x"));
        assert!(!is_ident(""));
    }

    #[tokio::test]
    async fn own_store_opens_without_tg_process() {
        let dir = fixture_dir("own_store");
        let st = MediaStore::open(&dir).await.unwrap();
        assert!(st.db_path().is_file());
        let s = st.status(false).await.unwrap();
        assert!(s.opened);
        assert!(!s.migrated);
        assert!(!s.cutover, "未注册路由时绝不宣称已切流");
        assert!(!s.serving, "未注册路由时绝不宣称承担流量");
        assert!(!s.schema_complete, "空库缺 5 张表，不得冒充 schema 完整");
        assert_eq!(s.traffic_owner, "orig-tg");
        // 注册事实由宿主传入；只注册了路由但库没迁移，仍不许宣称已切流。
        let registered = st.status(true).await.unwrap();
        assert!(registered.serving);
        assert!(!registered.cutover);
        assert_eq!(registered.traffic_owner, "orig-daemon");
        assert_eq!(s.total_rows, 0);
        // 新建空库只有 CORE_DDL 的 10 张表（BUG-1051 加 media_series_image，
        // BUG-1208 加 media_ohc_membership）；缺的 5 张必须**如实列出**，
        // 不能拿「白名单 15 张」冒充「库里真有 15 张」。
        assert_eq!(s.tables.len(), 10);
        assert_eq!(s.missing_tables.len(), 5);
        assert_eq!(
            s.tables.len() + s.missing_tables.len(),
            schema::MEDIA_TABLES.len()
        );
        drop(st);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
