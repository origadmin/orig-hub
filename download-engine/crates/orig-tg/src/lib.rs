//! orig-tg —— Telegram 来源插件（BUG-805 / D2-B 之后只剩 MTProto 客户端）。
//!
//! 媒体库域（handler / store / schema / ffmpeg / 转码 / 缓存）已整体迁到
//! `orig-media` crate，由 orig-daemon 直接托管；本 crate 只保留
//! MTProto 协议实现与测试用合成客户端。

pub mod grammers;
pub mod routes;

#[cfg(feature = "mock")]
pub mod mock;
