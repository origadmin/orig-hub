//! orig-media —— 媒体库服务实体（BUG-805：D2-A 拆库 + D2-B 归入 daemon）。
//!
//! # 归属
//!
//! 媒体库的表定义、store、HTTP handler、转码、ffmpeg、缓存与整理逻辑
//! **全部在本 crate**，不依赖 `orig-tg`，也不依赖 MTProto。
//! 路由表分属两个宿主：
//! - `/api/media/*` → `orig-daemon/src/routes.rs`（媒体库唯一所有者）
//! - `/api/tg/*`     → `orig-tg/src/routes.rs`（TG 来源插件）
//!
//! 因此 kill 掉 orig-tg 进程后，媒体库仍然可读 —— 这是 BUG-172 / BUG-805
//! 的结构判据，不是靠文档约定。
//!
//! # 子模块
//!
//! - [`schema`] / [`own_store`] / [`transfer`]：核心 DDL、daemon 自有库、一次性迁移器
//! - [`store`] / [`state`] / [`routes`]：媒体 handler 闭包（D2-B 从 orig-tg 迁入）
//! - [`config`] / [`login`] / [`unavailable`]：来源客户端抽象（TG 实现在 orig-tg crate）

pub mod blob;
pub mod cache;
pub mod config;
/// BUG-1390：EE 授权令牌的系统凭据存储。
pub mod cred_store;
pub mod ffmpeg_caps;
pub mod hash_backfill;
pub mod installer;
pub mod login;
pub mod lru;
/// BUG-1120：媒体库整理（库内数据治理，非发布层 `organize`）。
pub mod library_organize;
pub mod media;
pub mod monitor;
pub mod mp4index;
// BUG-1390：EE 第三方授权客户端（OAuth 2.0 Auth Code + PKCE）。
pub mod oauth_client;
pub mod och;
pub mod organize;
pub mod own_store;
pub mod ohc;
pub mod routes;
pub mod schema;
pub mod state;
pub mod studio_upload;
#[cfg(test)]
mod studio_upload_legacy;
pub mod store;
pub mod transcode;
pub mod transfer;
pub mod unavailable;
/// BL9：水印插件 HTTP provider（daemon + orig-tg 共用同一真源）。
pub mod watermark_plugin;

use thiserror::Error;

/// 两个宿主（`orig-daemon` / `orig-tg`）的 CORS 方法白名单 —— **全局只此一份**。
///
/// 缺 `PATCH` 的后果不是「保存不生效」而是**前端报服务不可达**：浏览器对
/// `PATCH /api/media/episodes/:id`（JSON 体 ⇒ 必然预检）发出的 `OPTIONS` 预检
/// 拿不到 `Access-Control-Allow-Methods: ...PATCH...`，判定预检失败，
/// `fetch` 抛 `TypeError: Failed to fetch`；前端 `fetchWithNetRetry` 退避 6.2s 耗尽后
/// 报「资料库服务不可达（Failed to fetch）」，而服务端日志里**一条请求都没有**
/// ——请求根本没离开浏览器。BUG-869 就是这条：BUG-805 把媒体库从 orig-tg 迁到
/// orig-daemon 时，daemon 那份方法列表漏了 PATCH，tg 那份是补过的（注释都还在）。
/// 现在两处都调本函数，结构上不允许再分叉。
pub fn cors_methods() -> [axum::http::Method; 6] {
    use axum::http::Method;
    [
        Method::GET,
        Method::POST,
        Method::PUT,
        Method::PATCH,
        Method::DELETE,
        Method::OPTIONS,
    ]
}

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
