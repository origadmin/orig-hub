//! orig-media —— 媒体库核心实体（BUG-805 / D2-A 拆库第一批）。
//!
//! # 这一批解决什么
//!
//! 在 `docs/design/tg-plugin-decoupling-2026-10-30.md` §2.1 A 里，定稿要求
//! 「媒体库表迁移进 daemon 自有 store（或独立 media 服务），tg 只负责 TG 来源导入」。
//! 到本批之前，媒体表的建表 DDL 只存在于 `orig-tg/src/media.rs::migrate`，
//! 而 `Store` 打开的库文件是 `<tg_data_dir>/tg/store.db` —— 于是 TG 进程一停，
//! 整个媒体库连带失明（BUG-172 / BUG-600 / BUG-803）。
//!
//! 本批把 **媒体库表定义** 抽成不依赖 TG 的独立 crate，并给 daemon 一个
//! **自己的**库文件与连接。这是 D2-A 拆库的编译期实体，不是运行期切流：
//!
//! - `orig-tg` 改为调用 [`schema::migrate`]，行为逐字不变（增量迁移链原样保留）；
//! - `orig-daemon` 打开独立 `media/media_library.db`，可独立读写媒体表；
//! - 一次性数据迁移见 [`transfer::snapshot_from_legacy`]，**本批不接入启动流程** ——
//!   按 BUG-805 动作 5，它需要停机窗口 + A/B 二进制副本，属于下一批。
//!
//! # 明确不做（避免假绿）
//!
//! - 不删 `orig-tg/src/routes.rs` 里的 `/api/media/*` 路由；
//! - 不改前端 `mediaBase()`；
//! - 不注册任何会被前端当成「媒体库已可用」的消费端点；
//! - `/api/media/library/status` 只如实报告 `cutover=false`，绝不宣称已切流。
//!
//! 判据见 `scripts/verify_media_split.py`；反向证伪必须 FAIL + exit 1。

pub mod schema;
pub mod store;
pub mod transfer;

use thiserror::Error;

/// 媒体库实体错误。所有失败都带上下文，不吞原因。
#[derive(Debug, Error)]
pub enum MediaError {
    #[error("media store io error at {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("media store database error: {0}")]
    Db(#[from] libsql::Error),
    /// 数据完整性 / 归属判据不满足。这类错误**必须**让调用方红，不允许降级成警告。
    #[error("media invariant violated: {0}")]
    Invariant(String),
}

pub type Result<T> = std::result::Result<T, MediaError>;

fn io_err(path: &std::path::Path, source: std::io::Error) -> MediaError {
    MediaError::Io {
        path: path.display().to_string(),
        source,
    }
}
