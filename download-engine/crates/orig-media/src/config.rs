//! orig-tg 独立服务配置。
//!
//! 加载顺序（对齐 orig-daemon）：
//!   1. 环境变量（优先，便于容器/CI/Tauri sidecar 注入）
//!   2. 默认值
//!
//! 关键项：监听端口（独立于 orig-daemon 的 9876）、Telegram api_id/api_hash、
//! 本地会话文件路径（等同密码凭证，须安全落盘）、下载落地目录。

use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Config {
    /// 监听地址（默认 127.0.0.1，仅本机）。
    pub bind: String,
    /// 监听端口（默认 9877，独立于 orig-daemon 的 9876）。
    pub port: u16,
    /// Telegram app api_id（来自 my.telegram.org，用户账号凭证，非 Bot token）。
    pub api_id: Option<i32>,
    /// Telegram app api_hash（来自 my.telegram.org）。
    pub api_hash: Option<String>,
    /// MTProto 会话文件路径（持登录态；等同密码，须安全存储）。
    pub session_path: PathBuf,
    /// 监控存储 SQLite 数据库文件路径（频道/消息/游标）。
    pub db_path: PathBuf,
    /// 后台监控轮询间隔（秒，最小 10s）。定时增量拉取被监控频道的新媒体入库。
    pub monitor_interval_secs: u64,
    /// Telegram 媒体落地根目录（下载完成后交给 orig-core 归档）。
    pub download_dir: PathBuf,
    /// MTProto 出口socks5代理 URL（如 "socks5://127.0.0.1:7897"）；为空走直连。
    /// 国内网络直连 Telegram 常不可达，设置后取码/登录/下载均经该代理。
    pub proxy: Option<String>,
    /// `proxy` 这个值**是谁给的**（BUG-920，daemon 经 `ORIG_TG_PROXY_SOURCE` 注入）。
    ///
    /// 存在两份并存的代理配置（`download-engine.toml [proxy]` 与壳侧
    /// `tg/config.json`），orig-tg 只收到最终 URL，反推不出来源。用户问的
    /// 「我的下载到底走的哪份配置的代理」只有 daemon 能回答，所以标签必须随值传下来。
    /// `proxy` 为 None 时本字段无意义；`proxy` 有值但标签缺失 ⇒ 报 `unknown`（不猜）。
    pub proxy_source: Option<String>,
    /// 单条目下载**墙钟上限**（秒，BUG-271）：总耗时超过即判该条目失败（治「慢」）。
    /// DB `app_setting: download_item_max_secs` 可运行时覆盖（允许小数秒）。
    pub download_item_max_secs: u64,
    /// 单条目下载**空闲上限**（秒，BUG-257/271）：连续无字节超过即判停滞（治「死」）。
    /// DB `app_setting: download_idle_max_secs` 可运行时覆盖。
    pub download_idle_secs: u64,
    /// 启动后**多久**跑存量内容 hash 回填（秒，BUG-420）。默认 8s：先让监听与首屏起来。
    ///
    /// 设成很大的值等于关掉（隔离验收脚本靠这个把「启动自动回填」与「手动端点」
    /// 解耦，否则两者抢同一批条目、断言必然抖）。
    pub hash_backfill_delay_secs: u64,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            bind: "127.0.0.1".to_string(),
            // 19787（原 9877）：9877 常被 Windows 划进动态保留区，bind 恒 10013，
            // 服务起不来而现象看着像「进程自杀」（BUG-178）。仍可被 `ORIG_TG_PORT` 覆盖；
            // 且 daemon 会在拉起前换端口，实际端口以 daemon `/api/config` 为准。
            port: 19787,
            api_id: None,
            api_hash: None,
            session_path: PathBuf::from("./tg.session"),
            db_path: PathBuf::from("./tg_store.db"),
            monitor_interval_secs: 30,
            download_dir: default_download_dir(),
            proxy: None,
            proxy_source: None,
            download_item_max_secs: 30 * 60,
            download_idle_secs: 90,
            hash_backfill_delay_secs: 8,
        }
    }
}

/// 平台默认下载目录 —— **委托 `orig_core::paths::default_download_dir()`**（单一真源）。
///
/// BUG-323：此处曾自带一份 HOME/USERPROFILE 拼接实现，与 `orig-daemon` /
/// `orig-core` 各算一套（Windows 上还得不到 `SHGetKnownFolderPath` 的真值）。
/// 下载路径是全部文件的唯一容器，其默认值只允许一处实现。
pub fn default_download_dir() -> PathBuf {
    orig_core::paths::default_download_dir()
}

impl Config {
    /// 从环境变量加载（覆盖默认值）。
    pub fn load() -> Self {
        let mut cfg = Config::default();

        if let Ok(v) = std::env::var("ORIG_TG_PORT") {
            if let Ok(n) = v.parse() {
                cfg.port = n;
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_API_ID") {
            if let Ok(n) = v.parse() {
                cfg.api_id = Some(n);
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_API_HASH") {
            if !v.is_empty() {
                cfg.api_hash = Some(v);
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_SESSION") {
            if !v.is_empty() {
                cfg.session_path = PathBuf::from(v);
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_DB") {
            if !v.is_empty() {
                cfg.db_path = PathBuf::from(v);
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_MONITOR_INTERVAL") {
            if let Ok(n) = v.parse() {
                cfg.monitor_interval_secs = n;
            }
        }
        // BUG-271：墙钟 / 空闲两档阈值的 env 层（链为 app_setting > env > 默认）。
        if let Ok(v) = std::env::var("ORIG_TG_DOWNLOAD_MAX_SECS") {
            if let Ok(n) = v.parse() {
                cfg.download_item_max_secs = n;
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_DOWNLOAD_IDLE_SECS") {
            if let Ok(n) = v.parse() {
                cfg.download_idle_secs = n;
            }
        }
        // BUG-420：启动回填延迟（秒）。0 = 不延迟，很大的值 ≈ 关闭。
        if let Ok(v) = std::env::var("ORIG_TG_HASH_BACKFILL_DELAY_SECS") {
            if let Ok(n) = v.parse() {
                cfg.hash_backfill_delay_secs = n;
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_DOWNLOAD_DIR") {
            if !v.is_empty() {
                // Expand a leading `~` typed by the user (BUG-071).
                cfg.download_dir = orig_core::paths::expand_tilde(&v);
            }
        }
        if let Ok(v) = std::env::var("ORIG_TG_PROXY") {
            if !v.is_empty() {
                cfg.proxy = Some(v);
            }
        }
        // BUG-920：来源标签只随值一起生效——没有值就没有「来源」可言，
        // 有值但标签缺失则保持 None（下游报 `unknown`，绝不猜成某一份配置）。
        if cfg.proxy.is_some() {
            if let Ok(v) = std::env::var("ORIG_TG_PROXY_SOURCE") {
                let v = v.trim();
                if !v.is_empty() {
                    cfg.proxy_source = Some(v.to_string());
                }
            }
        }
        cfg
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_listen_independently_from_daemon() {
        assert_eq!(Config::default().port, 19787);
        assert_eq!(Config::default().bind, "127.0.0.1");
    }

    /// BUG-071 migration: a legacy `ORIG_TG_DOWNLOAD_DIR=~/Downloads` must be
    /// expanded to a real absolute path, never kept as a literal tilde.
    #[test]
    fn legacy_tilde_download_dir_env_is_expanded() {
        let Some(home) = orig_core::paths::home_dir() else {
            return; // no home directory here: expansion is impossible by definition
        };
        unsafe {
            std::env::set_var("ORIG_TG_DOWNLOAD_DIR", "~/Downloads");
        }
        let cfg = Config::load();
        unsafe {
            std::env::remove_var("ORIG_TG_DOWNLOAD_DIR");
        }
        assert_eq!(cfg.download_dir, home.join("Downloads"));
        assert!(!cfg.download_dir.to_string_lossy().contains('~'));
    }

    #[test]
    fn env_overrides() {
        // 用临时环境变量注入验证覆盖逻辑（独立测试进程避免污染）
        unsafe {
            std::env::set_var("ORIG_TG_API_ID", "123456");
            std::env::set_var("ORIG_TG_PORT", "9999");
            std::env::set_var("ORIG_TG_PROXY", "socks5://127.0.0.1:7897");
        }
        let cfg = Config::load();
        assert_eq!(cfg.api_id, Some(123456));
        assert_eq!(cfg.port, 9999);
        assert_eq!(cfg.proxy.as_deref(), Some("socks5://127.0.0.1:7897"));
        unsafe {
            std::env::remove_var("ORIG_TG_API_ID");
            std::env::remove_var("ORIG_TG_PORT");
            std::env::remove_var("ORIG_TG_PROXY");
        }
    }
}