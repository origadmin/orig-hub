//! 守护进程配置：下载目录、并发数、鉴权 token、端口、自动分类。
//!
//! 加载顺序（对齐 orig-hub `internal/config` 的「配置存储」语义）：
//!   1. 环境变量（优先，便于容器/CI 覆盖）
//!   2. `download-engine.toml` 简单 `key = "value"` 行 + `[classify]` 段
//!
//! Download directory three-layer resolution, see [`resolve_output`]:
//!   request output_path → config download_dir → platform default directory
//!   (OS known folder; never a literal `~/Downloads`, see BUG-071)

use std::collections::HashMap;
use std::path::PathBuf;

/// 内置 CORS 源基线（BUG-1065）：桌面壳与本机 vite 固定源。
/// 用户增删只作用于 `Config::cors_origins`，不得清空这份基线。
pub const DEFAULT_CORS_ORIGINS: [&str; 7] = [
    "http://localhost:5180",
    "http://127.0.0.1:5180",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

/// 校验并收敛成一个 origin（`scheme://host[:port]`，无路径 / 查询 / 片段）。
/// BUG-1065：CORS 允许源由用户增删，非法值必须在写入前拒绝，不能存进 toml 后才发现。
pub fn normalize_origin(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() || s.chars().any(char::is_whitespace) || s.contains(',') || s.contains('*') {
        return None;
    }
    let (scheme, rest) = s.split_once("://")?;
    if !matches!(scheme, "http" | "https" | "tauri") || rest.is_empty() {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let tail = &rest[authority.len()..];
    if !tail.is_empty() && tail != "/" {
        return None;
    }
    if let Some((host, port)) = authority.rsplit_once(':') {
        if host.is_empty() || port.parse::<u16>().is_err() {
            return None;
        }
    }
    Some(format!("{scheme}://{authority}"))
}

/// 自动分类配置（R3）。
#[derive(Debug, Clone)]
pub struct ClassifyConfig {
    /// 是否启用自动分类（默认 false）。
    pub enabled: bool,
    /// 扩展名 -> 分类目录名映射（覆盖内置默认）。
    pub map: HashMap<String, String>,
}

impl Default for ClassifyConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            map: HashMap::new(),
        }
    }
}

impl ClassifyConfig {
    /// 内置默认分类映射。
    pub fn defaults() -> HashMap<String, String> {
        let mut m = HashMap::new();
        // 视频
        for ext in ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "rmvb"] {
            m.insert(ext.to_string(), "Videos".to_string());
        }
        // 音频
        for ext in ["mp3", "flac", "wav", "aac", "ogg", "m4a", "wma", "opus", "ape"] {
            m.insert(ext.to_string(), "Music".to_string());
        }
        // 图片
        for ext in ["jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "ico", "tiff", "tif", "heic"] {
            m.insert(ext.to_string(), "Images".to_string());
        }
        // 文档
        for ext in ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "rtf", "odt", "epub", "mobi"] {
            m.insert(ext.to_string(), "Documents".to_string());
        }
        // 压缩包
        for ext in ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "zst", "iso"] {
            m.insert(ext.to_string(), "Archives".to_string());
        }
        m
    }

    /// 合并配置文件映射与内置默认（配置优先）。
    ///
    /// 三层模型（BUG-1216 / 用户 2026-12-01 裁定）：
    /// - 内置层 = [`Self::defaults`]（代码常量，不落盘）；
    /// - 配置层 = 只存用户显式差异；
    /// - 合成层 = 本函数，供运行时分类使用。
    pub fn merged_map(&self) -> HashMap<String, String> {
        let mut m = Self::defaults();
        for (k, v) in &self.map {
            m.insert(k.clone(), v.clone());
        }
        m
    }

    /// 从一份**完整合并表**（前端回传的 `classify_rules`）中提取真正需要落盘的
    /// 用户差异项：与内置默认相同的键/值一律丢弃（默认支持属于内置，不该进配置）。
    ///
    /// 只有两种情况进配置：① 内置没有的新扩展名；② 值与内置默认不同（用户改过）。
    /// 删除某个内置映射无法用"差异"表达，且会破坏 `merged_map()` 的合成语义，
    /// 故不支持——与既有行为一致（内置映射恒定存在）。
    pub fn user_diff(rules: &HashMap<String, String>) -> HashMap<String, String> {
        let defaults = Self::defaults();
        rules
            .iter()
            .filter(|(ext, cat)| defaults.get(*ext) != Some(*cat))
            .map(|(ext, cat)| (ext.clone(), cat.clone()))
            .collect()
    }

    /// 按 filename 扩展名返回分类目录名（无扩展名或未知返回 "Others"）。
    pub fn classify(&self, filename: &str) -> String {
        let ext = filename.rsplit('.').next().unwrap_or("").to_lowercase();
        if ext.is_empty() {
            return "Others".to_string();
        }
        self.merged_map().get(&ext).cloned().unwrap_or_else(|| "Others".to_string())
    }
}

/// 下载前 URL 改写（resolver 扩展点，BUG-806）。
///
/// 默认关闭；开启时仅做「候选加速源测速 → 改写直链」，且**任何探测失败都回退直连，
/// 绝不阻断下载**（BUG-806 验收判据：全候选失败时下载仍走直连成功）。
#[derive(Debug, Clone)]
pub struct ResConfig {
    /// 是否启用候源测速改写。默认 false（零行为变更，零爆炸半径）。
    pub enabled: bool,
    /// 单次改写允许的最大探测耗时（毫秒）；超时即回退直连。
    pub probe_timeout_ms: u64,
    /// 内置加速源前缀（按 `provides=["resolver"]` 插件优先；无插件时回退内置清单）。
    ///
    /// 派生规则：对 GitHub 系直链，改写为 `<prefix>/<原直链>`（对齐 FluxDown
    /// `github-accel` 的 prefix 形态），其余 host 不派生候选（保守，避免误改写）。
    pub mirror_prefixes: Vec<String>,
}

impl Default for ResConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            probe_timeout_ms: 1500,
            mirror_prefixes: vec![
                "https://ghfast.top".to_string(),
                "https://gh-proxy.com".to_string(),
                "https://mirror.ghproxy.com".to_string(),
            ],
        }
    }
}

/// BUG-935 第五次裁定（用户 2026-11-12 20:03）：**顶层全局 ⇄ 独立互斥排他**。
///
/// 用户原话：「分为全局和独立配置，全局就是禁止各个插件单独配置。两者是排他的」。
/// - `Global`（缺省）：全应用**只有一份地址** `[proxy].url` 加一个总开关 `enabled`。
///   下载/插件与 Telegram 两条通道被强制接管，**禁止各自配置**；「开代理」与
///   「使用统一全局配置」是同一件事，不设第二套选项。
/// - `Independent`：才允许每条通道各自选 `direct` / `global` / `custom` 三档；
///   `global` 仍读那唯一一份统一地址，`custom` 是本通道特立独行的地址（罕见）。
///
/// v4 的错误：把「独立模式内部三档」误当成整个模型，删掉了顶层排他，
/// 于是默认态既不是全局也不是独立，还逼用户给每条通道各选一次「使用统一地址」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyStrategy {
    Global,
    Independent,
}

impl ProxyStrategy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::Independent => "independent",
        }
    }

    /// 未知/缺失一律回落 `Global`：全局是常识缺省，绝不会因旧 toml 悄悄变成独立态。
    pub fn parse(v: &str) -> Self {
        match v.trim() {
            "independent" => Self::Independent,
            _ => Self::Global,
        }
    }
}

/// **独立模式下**单个通道的三档互斥取值。全局模式下这些档位不参与取值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyChannelMode {
    Direct,
    Global,
    Custom,
}

impl ProxyChannelMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Global => "global",
            Self::Custom => "custom",
        }
    }

    /// 未知值一律回落 `Direct`（旧 toml / 旧前端不会把进程带崩，更不会偷偷走代理）。
    pub fn parse(v: &str) -> Self {
        match v.trim() {
            "global" => Self::Global,
            "custom" => Self::Custom,
            _ => Self::Direct,
        }
    }
}

/// 单个通道的代理选择。`url` 仅在 [`ProxyChannelMode::Custom`] 下参与取值。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyChannelConfig {
    pub mode: ProxyChannelMode,
    pub url: Option<String>,
}

impl Default for ProxyChannelConfig {
    fn default() -> Self {
        Self {
            mode: ProxyChannelMode::Direct,
            url: None,
        }
    }
}

/// 空串/空白 = 未配置。URL 的唯一归一化入口（读盘、env、运行期取值共用）。
fn opt_url(v: &str) -> Option<String> {
    let t = v.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn pick_url(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// **仅独立模式**下每个通道的唯一取值函数：三档互斥，不可能同时读两个来源。
/// `Global` → 统一地址；`Custom` → 本通道地址；`Direct` → 无。
fn channel_url(
    mode: ProxyChannelMode,
    own: &Option<String>,
    unified: &Option<String>,
) -> Option<String> {
    match mode {
        ProxyChannelMode::Direct => None,
        ProxyChannelMode::Global => pick_url(unified),
        ProxyChannelMode::Custom => pick_url(own),
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    /// 默认下载目录（来自配置/环境变量）。为空时回退平台默认目录。
    pub download_dir: Option<PathBuf>,
    /// 受管库根（D23-A：手动下载与插件入库同处一个受管根，设置一处可配）。
    ///
    /// **BUG-323（用户 2026-10-16 裁定）**：手动下载**从未配置** `download_dir` 时的
    /// 默认根**不再**绑 `<library_dir>/下载/`，而是直接回退**平台默认下载目录**
    /// （见 [`manual_download_root`]）。库根此处仅作展示/持久化，不再决定下载落点。
    /// **插件（TG）归仓路径不经此处** —— 它由插件自管。
    pub library_dir: Option<PathBuf>,
    /// 默认并发连接数（对齐 orig-hub `max_connections` 缺省 8）。
    pub max_connections: u32,
    /// Bearer token；为空表示不鉴权（对齐 orig-hub：token 空则不校验）。
    pub token: Option<String>,
    /// 监听端口（缺省 19786，见 `Default`）。
    pub port: u16,
    /// 监听地址（缺省 127.0.0.1；容器/远程部署设 0.0.0.0 以接受外部连接）。
    pub host: String,
    /// 允许的 CORS 源（逗号/空格分隔；为空则回退桌面端默认白名单）。
    pub cors_origins: Vec<String>,
    /// 自动分类配置（R3）。
    pub classify: ClassifyConfig,
    /// **顶层模式真源**（`[proxy].strategy`）：`Global ⇄ Independent` 互斥。
    pub proxy_strategy: ProxyStrategy,
    /// **全局模式的代理总开关**（`[proxy].enabled`）：开 = 两条通道统一走
    /// `[proxy].url`；关 = 两条通道统一直连。独立模式下此位不参与取值。
    pub global_enabled: bool,
    /// **统一代理地址**（`[proxy].url`）：全应用唯一一份。
    pub proxy_url: Option<String>,
    /// 下载与插件（HTTP）通道的三档选择；**仅 Independent 生效**。
    pub download_proxy: ProxyChannelConfig,
    /// Telegram 通道的三档选择；**仅 Independent 生效**。
    pub tg_proxy: ProxyChannelConfig,
    /// HTTP(S) 出口通道的三档选择；**仅 Independent 生效**（BUG-948：与下载、TG 显式分卡）。
    pub http_proxy: ProxyChannelConfig,
    /// **按插件 id 动态索引**的 per-plugin 代理通道（BUG-907 / M11）。
    ///
    /// 插件不持有代理地址：只由清单声明 `proxy_support`，代理面板按注册表为
    /// 每个支持代理的插件生成一条通道，值存这里、spawn 时注入 `ORIG_PLUGIN_PROXY`。
    /// 键是插件 id（运行期数据），**没有任何逐插件硬编码分支**；缺省不存在的插件
    /// 视为「跟随全局」（BUG-907：optional 默认跟随全局），不是静默直连。
    pub plugin_proxies: HashMap<String, ProxyChannelConfig>,
    /// TG 可选插件：true 时 daemon 拉起 orig-tg 子服务（注入主配置代理），false 时终止并隐藏模块。
    pub tg_enabled: bool,
    /// TG MTProto 应用凭证 api_id（`[tg]` 段；orig-tg real 模式，非空才注入）。
    pub tg_api_id: Option<String>,
    /// TG MTProto 应用凭证 api_hash（`[tg]` 段）。
    pub tg_api_hash: Option<String>,
    /// 下载前 URL 改写（resolver 扩展点，BUG-806）。默认关闭。
    pub resolver: ResConfig,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            download_dir: None,
            library_dir: None,
            max_connections: 8,
            token: None,
            // 19786（原 9876）：9876 常被 Windows 划进动态保留区（9857–9956 实证），
            // bind 恒 10013，服务起不来而现象看着像「进程自杀」（BUG-178）。
            // 仍可被配置文件 `port` 覆盖；bind 失败时 main 还有顺延兜底，
            // 实际端口以 `/api/config` 的 `port` 为准。
            port: 19786,
            host: "127.0.0.1".to_string(),
            cors_origins: Vec::new(),
            classify: ClassifyConfig::default(),
            proxy_strategy: ProxyStrategy::Global,
            global_enabled: false,
            proxy_url: None,
            download_proxy: ProxyChannelConfig::default(),
            tg_proxy: ProxyChannelConfig::default(),
            http_proxy: ProxyChannelConfig::default(),
            plugin_proxies: HashMap::new(),
            tg_enabled: true,
            tg_api_id: None,
            tg_api_hash: None,
            resolver: ResConfig::default(),
        }
    }
}

/// 轻量 toml 解析：支持 `key = "value"` 与 `[section]` 段、`[[array]]` 数组段。
/// 只覆盖本项目需要的最小语法，不引入 toml crate。
struct TomlParser {
    /// 当前段名（None = 顶层）。
    section: Option<String>,
    /// 顶层键值。
    top: HashMap<String, String>,
    /// section -> 键值表。
    sections: HashMap<String, HashMap<String, String>>,
    /// 数组段收集（如 [[classify.map]]）。
    arrays: Vec<(String, HashMap<String, String>)>,
}

impl TomlParser {
    fn parse(text: &str) -> Self {
        let mut p = TomlParser {
            section: None,
            top: HashMap::new(),
            sections: HashMap::new(),
            arrays: Vec::new(),
        };
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if line.starts_with("[[") && line.ends_with("]]") {
                let name = line[2..line.len() - 2].trim().to_string();
                p.section = None;
                p.arrays.push((name, HashMap::new()));
            } else if line.starts_with('[') && line.ends_with(']') {
                let name = line[1..line.len() - 1].trim().to_string();
                p.section = Some(name);
            } else if let Some((k, v)) = line.split_once('=') {
                let k = k.trim().to_string();
                let v = v.trim().trim_matches('"').to_string();
                if let Some(sec) = &p.section {
                    p.sections.entry(sec.clone()).or_default().insert(k, v);
                } else if let Some((_, last)) = p.arrays.last_mut() {
                    last.insert(k, v);
                } else {
                    p.top.insert(k, v);
                }
            }
        }
        p
    }

    /// 取顶层键值。
    fn top_value(&self, key: &str) -> Option<&String> {
        self.top.get(key)
    }

    /// 取指定段的键值表。
    fn section(&self, name: &str) -> Option<&HashMap<String, String>> {
        self.sections.get(name)
    }

    /// 取数组段所有元素。
    fn array(&self, name: &str) -> Vec<&HashMap<String, String>> {
        self.arrays.iter().filter(|(n, _)| n == name).map(|(_, m)| m).collect()
    }
}

impl Config {
    /// 加载配置：环境变量优先，其次 `download-engine.toml`。
    pub fn load() -> Self {
        Self::load_from("download-engine.toml")
    }

    /// 从指定路径加载（测试可注入）。
    pub fn load_from(path: &str) -> Self {
        let mut cfg = Config::default();

        // 注：环境变量覆盖统一在 toml 解析之后应用（见函数末尾），
        // 保证容器/远程部署的 env 始终优先于挂载的 download-engine.toml。
        // BUG-1065 例外：`cors_origins` 一旦由界面保存进 toml，就以 toml 为真源，
        // 否则 env 会在每次重启把用户已删除的远程源灌回来。
        let mut has_toml_cors = false;
        if let Ok(txt) = std::fs::read_to_string(path) {
            let parser = TomlParser::parse(&txt);

            // 顶层键值
            for (k, v) in &parser.top {
                match k.as_str() {
                    "download_dir" if !v.is_empty() => {
                        // Legacy configs may hold `~/Downloads`; expand it here so
                        // an upgrade never lands in `<CWD>/~/Downloads` (BUG-071).
                        // BUG-323 复报（2026-10-19）：再收敛分隔符字面 —— 活栈
                        // 实测存量 toml 里存着 `D://OrigDown`（双斜杠），读取侧
                        // 归一化后无需手工改库即恢复 `D:/OrigDown`。
                        cfg.download_dir = Some(orig_core::paths::normalize_dir_path(
                            &orig_core::paths::expand_tilde(v),
                        ))
                    }
                    "library_dir" if !v.is_empty() => {
                        // 受管库根（D23-A）；同 `download_dir`，旧值里的 `~` 在读取期展开。
                        cfg.library_dir = Some(orig_core::paths::expand_tilde(v))
                    }
                    "max_connections" => {
                        if let Ok(n) = v.parse() { cfg.max_connections = n; }
                    }
                    "token" if !v.is_empty() => cfg.token = Some(v.clone()),
                    "port" => {
                        if let Ok(n) = v.parse() { cfg.port = n; }
                    }
                    "host" if !v.is_empty() => cfg.host = v.clone(),
                    "cors_origins" if !v.is_empty() => {
                        has_toml_cors = true;
                        cfg.cors_origins = v
                            .split([',', ' '])
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                    _ => {}
                }
            }

            // [classify] 段
            if let Some(sec) = parser.section("classify") {
                if let Some(v) = sec.get("enabled") {
                    cfg.classify.enabled = v == "true" || v == "1";
                }
                for entry in parser.array("classify.map") {
                    if let (Some(ext), Some(cat)) = (entry.get("ext"), entry.get("category")) {
                        if !ext.is_empty() && !cat.is_empty() {
                            cfg.classify.map.insert(ext.clone(), cat.clone());
                        }
                    }
                }
            }

            // [proxy] 段：顶层模式 + 一份统一地址 +（仅独立模式生效的）两条通道档位。
            if let Some(sec) = parser.section("proxy") {
                if let Some(v) = sec.get("url") {
                    cfg.proxy_url = opt_url(v);
                }
                // v5 单一写点会同时落 `strategy` 与 `enabled`；只出现 `strategy`
                // 的是 v3 旧格式（用 global_enabled/global_url/mode），必须走迁移，
                // 否则会把下载侧的 url 误认成统一地址、丢掉用户的全局地址。
                let v5 = sec.contains_key("strategy") && sec.contains_key("enabled");
                if v5 {
                    cfg.proxy_strategy = ProxyStrategy::parse(
                        sec.get("strategy").map(String::as_str).unwrap_or(""),
                    );
                    cfg.global_enabled = match sec.get("enabled") {
                        Some(v) => v.trim() == "true" || v.trim() == "1",
                        None => cfg.proxy_url.is_some(),
                    };
                    if let Some(v) = sec.get("dl_mode") {
                        cfg.download_proxy.mode = ProxyChannelMode::parse(v);
                    }
                    if let Some(v) = sec.get("dl_url") {
                        cfg.download_proxy.url = opt_url(v);
                    }
                    if let Some(v) = sec.get("tg_mode") {
                        cfg.tg_proxy.mode = ProxyChannelMode::parse(v);
                    }
                    if let Some(v) = sec.get("tg_url") {
                        cfg.tg_proxy.url = opt_url(v);
                    }
                    if let Some(v) = sec.get("http_mode") {
                        cfg.http_proxy.mode = ProxyChannelMode::parse(v);
                    }
                    if let Some(v) = sec.get("http_url") {
                        cfg.http_proxy.url = opt_url(v);
                    }
                } else {
                    cfg.migrate_legacy_proxy(sec);
                }
            }

            // [proxy-plugin.<id>] 段：按插件 id 动态载入（BUG-907 / M11）。
            // 段名前缀匹配而不是枚举插件：新增一个声明代理的插件，读配置侧零改动。
            // 只有 mode/url 两个键；非法 mode 由 ProxyChannelMode::parse 收敛到 direct，
            // 不让一个坏值把整个 daemon 配置带崩（与三条既有通道同纪律）。
            const PP_PREFIX: &str = "proxy-plugin.";
            let mut plugin_sections: Vec<(&String, &HashMap<String, String>)> = parser
                .sections
                .iter()
                .filter(|(name, _)| name.starts_with(PP_PREFIX) && name.len() > PP_PREFIX.len())
                .collect();
            plugin_sections.sort_by(|a, b| a.0.cmp(b.0));
            for (name, sec) in plugin_sections {
                let id = &name[PP_PREFIX.len()..];
                if id.contains('/') || id.contains('\\') || id.contains('.') || id.contains('"') {
                    continue; // 插件 id 不该带路径/引号；异常段名忽略，不写盘、不注入
                }
                let mut ch = ProxyChannelConfig {
                    mode: ProxyChannelMode::Global, // 缺省跟随全局（BUG-907）
                    url: None,
                };
                if let Some(v) = sec.get("mode") {
                    ch.mode = ProxyChannelMode::parse(v);
                }
                if let Some(v) = sec.get("url") {
                    ch.url = opt_url(v);
                }
                cfg.plugin_proxies.insert(id.to_string(), ch);
            }

            // [tg] 段（TG 可选插件开关 + MTProto 应用凭证）
            if let Some(sec) = parser.section("tg") {
                if let Some(v) = sec.get("enabled") {
                    cfg.tg_enabled = v == "true" || v == "1";
                }
                if let Some(v) = sec.get("api_id") {
                    if !v.is_empty() {
                        cfg.tg_api_id = Some(v.clone());
                    }
                }
                if let Some(v) = sec.get("api_hash") {
                    if !v.is_empty() {
                        cfg.tg_api_hash = Some(v.clone());
                    }
                }
            }

            // [resolver] 段（BUG-806 下载前 URL 改写；默认关闭，绝不容许阻断下载）
            if let Some(sec) = parser.section("resolver") {
                if let Some(v) = sec.get("enabled") {
                    cfg.resolver.enabled = v == "true" || v == "1";
                }
                if let Some(v) = sec.get("probe_timeout_ms") {
                    if let Ok(n) = v.parse() {
                        cfg.resolver.probe_timeout_ms = n;
                    }
                }
            }
        }

        // 环境变量覆盖（在 toml 之后）：容器/远程部署用 env 始终优先于挂载的 toml。
        if let Ok(d) = std::env::var("SURGE_DOWNLOAD_DIR") {
            if !d.is_empty() {
                cfg.download_dir = Some(orig_core::paths::normalize_dir_path(
                    &orig_core::paths::expand_tilde(&d),
                ));
            }
        }
        // 受管库根（D23-A）：设置页保存「库根目录」时同步写入；`ORIG_TG_LIBRARY_DIR`
        // 作为兼容别名（M1 把库根迁入 daemon 之前，TG 侧用的就是这个名字）。
        if let Ok(d) = std::env::var("ORIG_DAEMON_LIBRARY_DIR")
            .or_else(|_| std::env::var("ORIG_TG_LIBRARY_DIR"))
        {
            if !d.is_empty() {
                cfg.library_dir = Some(orig_core::paths::expand_tilde(&d));
            }
        }
        if let Ok(m) = std::env::var("SURGE_MAX_CONNECTIONS") {
            if let Ok(v) = m.parse() {
                cfg.max_connections = v;
            }
        }
        if let Ok(t) = std::env::var("SURGE_TOKEN") {
            if !t.is_empty() {
                cfg.token = Some(t);
            }
        }
        // 监听端口：`ORIG_DAEMON_PORT` 优先于泛化的 `PORT`。
        //
        // 为什么需要专用名：`PORT` 是极常见的通用变量，任何第三方工具（或用户自己的
        // shell 配置）都可能设置它。侧边进程继承桌面壳的环境，一旦命中，daemon 会绑到
        // 一个壳根本不扫描的端口 —— 表现是「APP 打开没有后端」，而根因在环境变量。
        // `PORT` 保留为兜底，不破坏既有的容器/远程部署用法。
        if let Ok(p) = std::env::var("ORIG_DAEMON_PORT") {
            if let Ok(v) = p.trim().parse() {
                cfg.port = v;
            }
        } else if let Ok(p) = std::env::var("PORT") {
            if let Ok(v) = p.parse() {
                cfg.port = v;
            }
        }
        // 监听地址：容器/远程部署用 ORIG_DAEMON_HOST（或 SURGE_HOST 别名）覆盖默认 127.0.0.1。
        if let Ok(h) = std::env::var("ORIG_DAEMON_HOST").or_else(|_| std::env::var("SURGE_HOST")) {
            if !h.is_empty() {
                cfg.host = h;
            }
        }
        // 允许的 CORS 源（逗号/空格分隔）；为空则保持桌面端默认白名单。
        // BUG-1065：界面已保存过 toml 清单时 env 不再覆盖，否则删除操作无法持久化。
        if !has_toml_cors {
        if let Ok(c) = std::env::var("ORIG_CORS_ORIGINS") {
            let parts: Vec<String> = c
                .split([',', ' '])
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if !parts.is_empty() {
                cfg.cors_origins = parts;
            }
        }
        }
        // TG 可选插件开关（与 toml [tg] enabled 等效，便于容器/无界面部署关闭）。
        if let Ok(v) = std::env::var("ORIG_TG_ENABLED") {
            cfg.tg_enabled = v == "true" || v == "1";
        }
        // resolver 开关（BUG-806）：env 覆盖 toml，便于无界面部署开启候选源改写。
        if let Ok(v) = std::env::var("ORIG_RESOLVER_ENABLED") {
            cfg.resolver.enabled = v == "true" || v == "1";
        }
        // 代理：容器/无界面部署用 env 覆盖 toml [proxy]，无需挂载配置文件。
        // 顶层模式与总开关；未知模式回落 Global，不会因拼错 env 变成独立态。
        if let Ok(s) = std::env::var("ORIG_PROXY_STRATEGY") {
            cfg.proxy_strategy = ProxyStrategy::parse(&s);
        }
        if let Ok(v) = std::env::var("ORIG_PROXY_GLOBAL_ENABLED")
            .or_else(|_| std::env::var("ORIG_PROXY_ENABLED"))
        {
            cfg.global_enabled = v.trim() == "true" || v.trim() == "1";
        }
        // 统一地址；`ORIG_PROXY_GLOBAL_URL` 是前三版留下的别名。
        if let Ok(u) = std::env::var("ORIG_PROXY_URL") {
            cfg.proxy_url = opt_url(&u);
        } else if let Ok(u) = std::env::var("ORIG_PROXY_GLOBAL_URL") {
            cfg.proxy_url = opt_url(&u);
        }
        // 通道档位：`ORIG_PROXY_DL_MODE` / `ORIG_PROXY_TG_MODE`，取值
        // direct|global|custom。旧 `ORIG_PROXY_MODE` 作为下载侧别名保留。
        if let Ok(m) = std::env::var("ORIG_PROXY_DL_MODE") {
            cfg.download_proxy.mode = ProxyChannelMode::parse(&m);
        } else if let Ok(m) = std::env::var("ORIG_PROXY_MODE") {
            cfg.download_proxy.mode = ProxyChannelMode::parse(&m);
        }
        if let Ok(u) = std::env::var("ORIG_PROXY_DL_URL") {
            cfg.download_proxy.url = opt_url(&u);
        } else if cfg.download_proxy.mode == ProxyChannelMode::Custom
            && cfg.download_proxy.url.is_none()
        {
            // 旧部署方式：ORIG_PROXY_MODE=custom + ORIG_PROXY_URL 一个地址。
            cfg.download_proxy.url = cfg.proxy_url.clone();
        }
        // 名字刻意避开 orig-tg 自己读的 `ORIG_TG_PROXY`（那是注入值，不是配置项）。
        if let Ok(m) = std::env::var("ORIG_PROXY_TG_MODE") {
            cfg.tg_proxy.mode = ProxyChannelMode::parse(&m);
        }
        if let Ok(u) = std::env::var("ORIG_PROXY_TG_URL") {
            cfg.tg_proxy.url = opt_url(&u);
        }

        // 让错误状态不可表达：
        // - 全局模式开着却没有统一地址 ⇒ 关掉总开关（绝不「显示已开启、实际直连」）；
        // - 独立模式下，通道要沿用统一地址就必须有那一份地址，要独立设置就必须有本通道地址。
        // 全局模式下 per-channel 档位根本不参与取值，无需也不得据此改动总开关。
        if cfg.proxy_strategy == ProxyStrategy::Global
            && cfg.global_enabled
            && cfg.proxy_url.is_none()
        {
            cfg.global_enabled = false;
        }
        if cfg.proxy_strategy == ProxyStrategy::Independent {
            let has_unified = cfg.proxy_url.is_some();
            for ch in [&mut cfg.download_proxy, &mut cfg.tg_proxy] {
                let valid = match ch.mode {
                    ProxyChannelMode::Direct => true,
                    ProxyChannelMode::Global => has_unified,
                    ProxyChannelMode::Custom => ch.url.is_some(),
                };
                if !valid {
                    ch.mode = ProxyChannelMode::Direct;
                }
            }
        }

        cfg
    }

    /// 存量 `[proxy]` 段 → v5「顶层策略 + 一份统一地址 + 独立模式通道档位」。
    ///
    /// 旧格式可能是：
    /// - v3：`strategy` / `global_enabled` / `global_url` / `mode` / `url` / `tg_mode` / `tg_url`；
    /// - v4：`url` / `dl_mode` / `dl_url` / `tg_mode` / `tg_url`（无顶层策略）；
    /// - BUG-876 时代：只有 `mode` / `url` / `tg_mode` / `tg_url`，`inherit` 跟随下载侧。
    ///
    /// 统一地址取 `global_url` 〉 `url` 〉 `tg_url`；顶层策略缺省 Global（用户没开
    /// 独立代理就是全局态）；总开关缺省按「有地址即开」推断，避免升级后静默直连。
    fn migrate_legacy_proxy(&mut self, sec: &HashMap<String, String>) {
        let get = |k: &str| sec.get(k).map(|v| v.trim()).filter(|v| !v.is_empty());
        let old_dl_url = get("url");
        let old_tg_url = get("tg_url");
        let old_global_url = get("global_url");
        self.proxy_url = old_global_url.or(old_dl_url).or(old_tg_url).map(str::to_string);

        self.proxy_strategy = match get("strategy") {
            Some("independent") => ProxyStrategy::Independent,
            _ => ProxyStrategy::Global,
        };
        self.global_enabled = match sec.get("global_enabled").or_else(|| sec.get("enabled")) {
            Some(v) => v.trim() == "true" || v.trim() == "1",
            None => self.proxy_url.is_some(),
        };

        // 独立模式下的通道档位：v4 用 dl_mode/tg_mode（direct|global|custom），
        // v3/更早用 mode/tg_mode（custom|direct|inherit）。
        let dl_mode = get("dl_mode").or_else(|| get("mode")).unwrap_or("direct");
        let tg_mode = get("tg_mode").unwrap_or("inherit");
        self.download_proxy.mode = match dl_mode {
            "global" => ProxyChannelMode::Global,
            "custom" => ProxyChannelMode::Custom,
            _ => ProxyChannelMode::Direct,
        };
        self.download_proxy.url = get("dl_url").or(old_dl_url).map(str::to_string);
        self.tg_proxy.mode = match tg_mode {
            "global" => ProxyChannelMode::Global,
            "custom" => ProxyChannelMode::Custom,
            "direct" => ProxyChannelMode::Direct,
            _ => ProxyChannelMode::Global, // inherit = 跟随那一份统一地址
        };
        self.tg_proxy.url = old_tg_url.map(str::to_string);
    }

    /// 将自动分类规则持久化到 `download-engine.toml`（保留既有键值；仅重写 [classify] 段）。
    /// 返回写出的完整文本。
    pub fn save_classify_map(&self, map: &HashMap<String, String>) -> std::io::Result<String> {
        self.save_classify_map_to("download-engine.toml", map)
    }

    /// 同 [`Config::save_classify_map`]，但可指定目标路径（测试注入）。
    pub fn save_classify_map_to(
        &self,
        path: &str,
        map: &HashMap<String, String>,
    ) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        let mut out = String::new();
        let mut in_classify = false;
        let mut classify_started = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            if in_classify {
                // 仍在旧 [classify] 段内（含 [[classify.map]] 数组段）：整段跳过，末尾重写
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    if trimmed == "[classify]" || trimmed == "[[classify.map]]" {
                        continue;
                    }
                    in_classify = false; // 进入其它新段
                } else {
                    continue;
                }
            }
            if trimmed == "[classify]" || trimmed == "[[classify.map]]" {
                in_classify = true;
                classify_started = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        // 追加 [classify] 段（旧段已整段跳过；无旧段时补一个空行分隔）
        if !classify_started {
            if !out.trim().is_empty() && !out.ends_with("\n\n") {
                out.push('\n');
            }
        }
        out.push_str("[classify]\n");
        out.push_str(&format!("enabled = {}\n", if self.classify.enabled { "true" } else { "false" }));
        for (ext, cat) in map {
            out.push_str(&format!("[[classify.map]]\next = \"{ext}\"\ncategory = \"{cat}\"\n"));
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }

    /// 保存下载目录（顶层键 `download_dir`）：运行时生效 + 持久化到 `download-engine.toml`。
    ///
    /// 与 `[classify]`/`[proxy]`/`[tg]` 段重写器不同，它是**顶层键**（`config.rs` 的
    /// 顶层键解析分支），段重写器帮不上忙，单独实现、语义相同。
    /// 写入用正斜杠：TOML 最小解析器只 `trim_matches('"')` 不做反转义，
    /// Windows 路径若写反斜杠会被 TOML 当转义序列，读回即坏。
    pub fn save_download_dir(&self, path: &str) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        // BUG-323 复报（2026-10-19）：先归一化再落盘。此前只 `replace('\\', "/")`
        // 不折叠重复分隔符 ⇒ 用户输入的 `D:\\OrigDown` 会原样写成 `D://OrigDown`，
        // 与目录浏览器/历史目录给出的形态在系统里各算一套。
        let value = self
            .download_dir
            .as_ref()
            .map(|p| orig_core::paths::normalize_dir(&p.to_string_lossy()))
            .unwrap_or_default();
        let mut out = String::new();
        let mut written = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            // 已有 download_dir 行：值非空则原地替换，空值则（清空设置）删除该行。
            if trimmed.starts_with("download_dir") && trimmed.contains('=') {
                if !value.is_empty() {
                    out.push_str(&format!("download_dir = \"{value}\"\n"));
                    written = true;
                }
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        if !written && !value.is_empty() {
            out = format!("download_dir = \"{value}\"\n{out}");
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }

    /// 保存 WEB 访问源白名单（顶层键 `cors_origins`，逗号分隔）到 `download-engine.toml`。
    /// BUG-1065：这是用户源的唯一持久化出口；内置默认源不写盘，由 [`DEFAULT_CORS_ORIGINS`] 提供。
    pub fn save_cors_origins(&self, path: &str) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        // 逗号是 parser 的分隔符；normalize_origin 已在写入前拒绝含逗号的值。
        let value = self.cors_origins.join(",");
        let mut out = String::new();
        let mut written = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            if trimmed.starts_with("cors_origins") && trimmed.contains('=') {
                if !value.is_empty() {
                    out.push_str(&format!("cors_origins = \"{value}\"\n"));
                    written = true;
                }
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        if !written && !value.is_empty() {
            out = format!("cors_origins = \"{value}\"\n{out}");
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }

    /// ~~保存受管库根~~ —— **已删（BUG-323）**：库根是 `<生效下载路径>/library` 的
    /// 派生值，没有独立写入口（`PUT /api/config/library` 恒 422）。
    /// 保留 `library_dir` 的**读取**只是为了让旧 toml 不报错，别再无写路径。

    /// 保存并发连接数（顶层键 `max_connections`）：运行时生效 + 持久化。
    ///
    /// BUG-599：并发数原本**只写 localStorage**，引擎从头到尾没收到过 —— 设置页那颗
    /// 「保存」对它是纯装饰。改成即时项后需要一条真正的写入口。
    /// 与 `save_download_dir` 同为顶层键（段重写器帮不上忙），写法保持一致。
    pub fn save_max_connections(&self, path: &str) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        let value = self.max_connections.to_string();
        let mut out = String::new();
        let mut written = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            if trimmed.starts_with("max_connections") && trimmed.contains('=') {
                out.push_str(&format!("max_connections = {value}\n"));
                written = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        if !written {
            out = format!("max_connections = {value}\n{out}");
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }

    /// 将代理配置持久化到 `download-engine.toml` 的 `[proxy]` 段（保留其它段）。
    ///
    /// BUG-876：整段一次重写，HTTP 的 `mode`/`url` 与 TG 的 `tg_mode`/`tg_url`
    /// 由同一个写点产出。分开两个写函数必然出现「保存 HTTP 代理时把 TG 专属
    /// 设置抹掉」——那正是「配置代理没有丝毫改动」的另一面。
    /// 返回写出的完整文本。
    pub fn save_proxy(&self, path: &str) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        let mut out = String::new();
        let mut in_proxy = false;
        let mut proxy_started = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            if in_proxy {
                // 仍在旧 [proxy] / [proxy-plugin.<id>] 段内：整段跳过，末尾由单一写点重写。
                // 不跳过 proxy-plugin.* 就会留下旧插件通道值（删了插件还留配置、改了值不生效）。
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    if trimmed == "[proxy]" || trimmed.starts_with("[proxy-plugin.") {
                        continue;
                    }
                    in_proxy = false;
                } else {
                    continue;
                }
            }
            if trimmed == "[proxy]" {
                in_proxy = true;
                proxy_started = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        if !proxy_started {
            if !out.trim().is_empty() && !out.ends_with("\n\n") {
                out.push('\n');
            }
        }
        // 单一写点：顶层策略 + 总开关 + 唯一地址 +（仅独立模式生效、切回时保留的）
        // 两通道档位。`strategy`+`enabled` 同时出现才是 v5；v3 只写 strategy 会走迁移。
        out.push_str("[proxy]\n");
        out.push_str(&format!("strategy = \"{}\"\n", self.proxy_strategy.as_str()));
        out.push_str(&format!("enabled = {}\n", if self.global_enabled { "true" } else { "false" }));
        match &self.proxy_url {
            Some(u) => out.push_str(&format!("url = \"{u}\"\n")),
            None => out.push_str("url = \"\"\n"),
        }
        out.push_str(&format!("dl_mode = \"{}\"\n", self.download_proxy.mode.as_str()));
        match &self.download_proxy.url {
            Some(u) => out.push_str(&format!("dl_url = \"{u}\"\n")),
            None => out.push_str("dl_url = \"\"\n"),
        }
        out.push_str(&format!("tg_mode = \"{}\"\n", self.tg_proxy.mode.as_str()));
        match &self.tg_proxy.url {
            Some(u) => out.push_str(&format!("tg_url = \"{u}\"\n")),
            None => out.push_str("tg_url = \"\"\n"),
        }
        out.push_str(&format!("http_mode = \"{}\"\n", self.http_proxy.mode.as_str()));
        match &self.http_proxy.url {
            Some(u) => out.push_str(&format!("http_url = \"{u}\"\n")),
            None => out.push_str("http_url = \"\"\n"),
        }
        // per-plugin 通道与三条固定通道同一写点（BUG-876 纪律）：分开写必然漂移。
        // 段名带 id，逐项排序保证同配置写出来逐字节一致（便于 sha256 验收）。
        let mut plugin_ids: Vec<&String> = self.plugin_proxies.keys().collect();
        plugin_ids.sort();
        for id in plugin_ids {
            let ch = &self.plugin_proxies[id];
            out.push_str(&format!("\n[proxy-plugin.{id}]\n"));
            out.push_str(&format!("mode = \"{}\"\n", ch.mode.as_str()));
            match &ch.url {
                Some(u) => out.push_str(&format!("url = \"{u}\"\n")),
                None => out.push_str("url = \"\"\n"),
            }
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }

    /// 折叠**下载侧实际代理**：全局模式强制统一，独立模式按本通道三档。
    pub fn effective_proxy(&self) -> orig_core::protocol::ProxyConfig {
        let url = self.effective_download_url();
        match url {
            Some(u) => orig_core::protocol::ProxyConfig {
                mode: orig_core::protocol::ProxyMode::Custom,
                url: Some(u),
            },
            None => orig_core::protocol::ProxyConfig {
                mode: orig_core::protocol::ProxyMode::Direct,
                url: None,
            },
        }
    }

    /// 全局模式下两条通道是否允许单独配置：**不允许**。这是「禁止各插件单独配置」
    /// 的唯一判据，前端据此禁用/隐藏整个通道区，不得自行按 UI 状态推断。
    pub fn channels_editable(&self) -> bool {
        self.proxy_strategy == ProxyStrategy::Independent
    }

    /// 出参档位：全局模式下由总开关**派生**，不是可编辑的用户选择。
    pub fn download_mode_out(&self) -> ProxyChannelMode {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.effective_download_url().is_some() {
                    ProxyChannelMode::Global
                } else {
                    ProxyChannelMode::Direct
                }
            }
            ProxyStrategy::Independent => self.download_proxy.mode,
        }
    }

    pub fn tg_mode_out(&self) -> ProxyChannelMode {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.effective_tg_url().is_some() {
                    ProxyChannelMode::Global
                } else {
                    ProxyChannelMode::Direct
                }
            }
            ProxyStrategy::Independent => self.tg_proxy.mode,
        }
    }

    /// HTTP(S) 出口通道出参档位（BUG-948：与下载、TG 显式分卡）。
    pub fn http_mode_out(&self) -> ProxyChannelMode {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.effective_http_url().is_some() {
                    ProxyChannelMode::Global
                } else {
                    ProxyChannelMode::Direct
                }
            }
            ProxyStrategy::Independent => self.http_proxy.mode,
        }
    }

    /// 下载侧实际地址（唯一真源；`None` = 不走代理）。
    pub fn effective_download_url(&self) -> Option<String> {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled { pick_url(&self.proxy_url) } else { None }
            }
            ProxyStrategy::Independent => channel_url(
                self.download_proxy.mode,
                &self.download_proxy.url,
                &self.proxy_url,
            ),
        }
    }

    /// TG 侧实际地址（唯一真源；`None` = 不注入 `ORIG_TG_PROXY`）。
    pub fn effective_tg_url(&self) -> Option<String> {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled { pick_url(&self.proxy_url) } else { None }
            }
            ProxyStrategy::Independent => channel_url(
                self.tg_proxy.mode,
                &self.tg_proxy.url,
                &self.proxy_url,
            ),
        }
    }

    /// HTTP(S) 出口侧实际地址（唯一真源；`None` = 不走代理，BUG-948）。
    /// 与 `effective_tg_url` / `effective_download_url` 互不继承（除「使用统一地址」
    /// 档位显式指向统一地址外），改一通道不影响其它两条通道的生效结果。
    pub fn effective_http_url(&self) -> Option<String> {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled { pick_url(&self.proxy_url) } else { None }
            }
            ProxyStrategy::Independent => channel_url(
                self.http_proxy.mode,
                &self.http_proxy.url,
                &self.proxy_url,
            ),
        }
    }

    /// 某插件通道**界面应展示**的档位（BUG-907 / M11）。
    /// Global 模式派生自总开关（与三条固定通道同纪律）；Independent 模式下，
    /// 未保存过的插件缺省 `Global`（跟随统一地址），不是 Direct——否则用户只开了
    /// 全局代理、插件却悄悄直连，正是 M10 要修的「配了不生效」。
    pub fn plugin_mode_out(&self, id: &str) -> ProxyChannelMode {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled { ProxyChannelMode::Global } else { ProxyChannelMode::Direct }
            }
            ProxyStrategy::Independent => self
                .plugin_proxies
                .get(id)
                .map(|c| c.mode)
                .unwrap_or(ProxyChannelMode::Global),
        }
    }

    /// 某插件通道的**用户填写**独立地址（仅 `custom` 档参与取值）。
    pub fn plugin_url_out(&self, id: &str) -> Option<String> {
        self.plugin_proxies.get(id).and_then(|c| c.url.clone())
    }

    /// 某插件通道的**实际生效**代理地址；`None` = 直连（spawn 不注入）。
    /// daemon 注入与代理面板回读必须调用同一个函数，绝不各算一份。
    pub fn effective_plugin_url(&self, id: &str) -> Option<String> {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled { pick_url(&self.proxy_url) } else { None }
            }
            ProxyStrategy::Independent => channel_url(
                self.plugin_mode_out(id),
                &self.plugin_url_out(id),
                &self.proxy_url,
            ),
        }
    }

    /// 插件代理值的**来源标签**：与 `effective_plugin_url` 成对，回答「配了、实际走哪份」。
    /// 与 TG 的 `ORIG_TG_PROXY_SOURCE` 同语义（BUG-920）；直连时 None。
    pub fn effective_plugin_source(&self, id: &str) -> Option<&'static str> {
        match self.proxy_strategy {
            ProxyStrategy::Global => {
                if self.global_enabled && pick_url(&self.proxy_url).is_some() {
                    Some("download-engine.toml [proxy].url")
                } else {
                    None
                }
            }
            ProxyStrategy::Independent => match self.plugin_mode_out(id) {
                ProxyChannelMode::Direct => None,
                ProxyChannelMode::Global => {
                    if pick_url(&self.proxy_url).is_some() {
                        Some("download-engine.toml [proxy].url")
                    } else {
                        None
                    }
                }
                ProxyChannelMode::Custom => {
                    if pick_url(&self.plugin_url_out(id)).is_some() {
                        Some("download-engine.toml [proxy-plugin.<id>].url")
                    } else {
                        None
                    }
                }
            },
        }
    }

    /// 将 TG 插件开关持久化到 `download-engine.toml` 的 `[tg]` 段（保留其它段）。    /// 返回写出的完整文本。
    pub fn save_tg(&self, path: &str) -> std::io::Result<String> {
        let existing = std::fs::read_to_string(path).unwrap_or_default();
        let mut out = String::new();
        let mut in_tg = false;
        let mut tg_started = false;
        for raw in existing.lines() {
            let line = raw.trim_end();
            let trimmed = line.trim();
            if in_tg {
                if trimmed.starts_with('[') && trimmed.ends_with(']') {
                    if trimmed == "[tg]" {
                        continue;
                    }
                    in_tg = false;
                } else {
                    continue;
                }
            }
            if trimmed == "[tg]" {
                in_tg = true;
                tg_started = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
        }
        if !tg_started {
            if !out.trim().is_empty() && !out.ends_with("\n\n") {
                out.push('\n');
            }
        }
        out.push_str("[tg]\n");
        out.push_str(&format!("enabled = {}\n", if self.tg_enabled { "true" } else { "false" }));
        if let Some(id) = &self.tg_api_id {
            if !id.is_empty() {
                out.push_str(&format!("api_id = \"{id}\"\n"));
            }
        }
        if let Some(h) = &self.tg_api_hash {
            if !h.is_empty() {
                out.push_str(&format!("api_hash = \"{h}\"\n"));
            }
        }
        std::fs::write(path, &out)?;
        Ok(out)
    }
}

/// Platform default download directory.
///
/// Delegates to [`orig_core::paths::default_download_dir`]: the OS known-folder
/// API (Windows `SHGetKnownFolderPath(FOLDERID_Downloads)`), so a user-relocated
/// Downloads folder is honoured and `$HOME` is never probed by hand (BUG-071).
pub fn default_download_dir() -> PathBuf {
    orig_core::paths::default_download_dir()
}

/// 手动下载的**默认根** —— 三层链里「配置 download_dir 为空」那一层。
///
/// **BUG-323（用户 2026-10-16 裁定）**：默认根 = **平台默认下载目录**
/// （Windows = `SHGetKnownFolderPath(FOLDERID_Downloads)`，如 `C:\Users\<user>\Downloads`）。
///
/// 历史：D23-A① 曾把它定为 `<library_dir>/下载/` —— 方向正好反了。库根解析链末端是
/// **内部 AppData 隐藏路径**（`<TG 数据目录>/library`），于是「默认下载根」变成用户
/// 找不到的 `…AppData/…/tg/library/下载`（用户：「毫无逻辑性」）。现在是
/// **下载路径为唯一根、库根从属于它**（见 [`library_root`]）。
///
/// `cfg` 参数保留仅为**不动调用方签名**（`resolve_output` / `routes`）；不再读取它 ——
/// 用户显式配置的 `download_dir` 由上游分支优先命中，不会走到这里。
pub fn manual_download_root(_cfg: &Config) -> PathBuf {
    // 与 `effective_download_root` 同一条禁用盘规则（用户 2026-10-19 裁定）：
    // 名义默认 `~/Downloads` 落在系统盘 / 裸根上 ⇒ 手动下载的落点改取 D 盘内容根。
    let d = default_download_dir();
    if orig_core::paths::is_valid_content_root(&d) {
        d
    } else {
        orig_core::paths::content_root()
    }
}

/// **生效下载路径** = 受管根 / 权限边界（BUG-323）：配置的 `download_dir`
/// （`~` 已在读取期展开）→ 否则平台默认下载目录。
///
/// 这是全部用户内容字节（下载成品、归仓媒体、转码代理）的唯一容器；前端设置页
/// 展示的「当前生效」路径即此值，前端**不自己拼**（拼出来必然漂移）。
///
/// **C 盘禁用（用户 2026-10-19 裁定）**：「禁止往C盘写入任何数据,所有内容应该写D盘」；
/// 对默认值的说明是「~/Downloads是默认设置,但是不使用,改用加载配置的D盘设置」。
/// 所以：OS 下载目录只当**名义默认**，解析结果一旦落在禁用盘（`C:`），一律改取
/// D 盘内容根 [`orig_core::paths::content_root`]，并打日志 —— 静默改道等于
/// 用户以为写在 C 盘、其实没有；静默不改道等于把规则当耳边风。
/// 活栈实测：无此规则时装机默认往 `C:\Users\…\Downloads` 积了 30.2 GB。
pub fn effective_download_root(cfg: &Config) -> PathBuf {
    // BUG-323 复报（2026-10-19）：边界真源自己也归一化。解析/保存/下发三段都归一化，
    // 仍留这一处兜底 —— `cfg.download_dir` 还可能由 env（`SURGE_DOWNLOAD_DIR`）或
    // 直接在内存里赋值的路径进来，漏一处就会出现「边界认 A、落点写 B」。
    let raw = cfg
        .download_dir
        .clone()
        .unwrap_or_else(default_download_dir);
    let norm = orig_core::paths::normalize_dir_path(&raw);
    // BUG-355：裸根 `/`、盘符根 `D:/` 与禁用盘同样不可作内容根 —— 一律改取 D 盘内容根，
    // 否则下载落点变成根目录（"/"），所有下载失败且 UI 把 "/" 当生效路径显示（用户复报）。
    if !orig_core::paths::is_valid_content_root(&norm) {
        let redirected = orig_core::paths::content_root();
        tracing::warn!(
            "resolved download root {} is not a valid content root; \
             using {} instead (ruling: all content goes to the D: drive)",
            norm.display(),
            redirected.display()
        );
        return redirected;
    }
    norm
}

/// **受管库根** = `<生效下载路径>/.orighub/library` —— 派生值，**不可独立配置**（BUG-323）。
///
/// 与 orig-tg 侧 `Store::library_root()` 是同一条规则的两端：**必须调同一个派生
/// 函数** `orig_core::paths::library_root_of`，不得各算一套。库根不设独立入口，
/// 是为了让「库根脱离下载路径」在结构上不可表达。
///
/// 2026-10-21「内部文件不入治理」把库根从 `<根>/library` 挪进引擎工作区
/// `.orighub/library`（下载根顶层只留用户内容，成品扫描靠 `.` 前缀结构性排除）。
pub fn library_root(cfg: &Config) -> PathBuf {
    // BUG-356(续)/BUG-357：`effective_download_root` 已归一化为正向斜杠（如
    // `D:/OrigDown`），但 Rust 在 Windows 上对带 `/` 的基路径 `join` 会拼出混合
    // 分隔符（`D:/OrigDown\library`）。下游 `download_dir` / `effective_download_root`
    // / `manual_download_root` 都已走 `normalize_dir_path` 统一成 `/`，唯独库根漏了
    // → 前端「库根」行显示成混合斜杠，且与 orig-tg 侧字符串不一致（边界判定按字符串
    // 比较）。派生后必须再归一化，保证全链路同一字面形态。
    orig_core::paths::normalize_dir_path(&orig_core::paths::library_root_of(
        &effective_download_root(cfg),
    ))
}

/// Three-layer resolution: request dir → config download_dir → platform default
/// directory. A leading `~` in either the request or the config is expanded to
/// the real home directory, so a literal tilde never reaches the filesystem.
/// Only when all three are empty does it fall back to the current directory.
///
/// BUG-323: the third layer is the **platform default download directory**
/// (`~/Downloads`), decoupled from the managed library root (see
/// [`manual_download_root`]).
/// 目录入链前的统一预处理（BUG-323 复报 2026-10-19）：`~` 展开 + 分隔符字面
/// 归一化。请求目录与配置目录都必须过它，否则落点会出现「两条路径同一个目录」。
fn norm_dir_in_chain(d: &str) -> PathBuf {
    orig_core::paths::normalize_dir_path(&orig_core::paths::expand_tilde(d))
}

pub fn resolve_output(req_dir: Option<&str>, cfg: &Config, filename: &str) -> PathBuf {
    // BUG-323 复报（2026-10-19）：请求目录与配置目录都先归一化再拼，
    // 落点字面与「当前生效」行、受管根边界判定保持同一个形态。
    let base = req_dir
        .filter(|s| !s.is_empty())
        .map(norm_dir_in_chain)
        .or_else(|| {
            cfg.download_dir
                .as_deref()
                .map(|d| norm_dir_in_chain(&d.to_string_lossy()))
        })
        .unwrap_or_else(|| manual_download_root(cfg));
    base.join(filename)
}

/// Three-layer resolution + auto classification (R3):
/// - request specifies output_path explicitly → no classification (respect user choice)
/// - `enabled` (request-level classify or config enabled) → archive into a
///   sub-directory derived from the extension
/// - otherwise → identical to [`resolve_output`] (regression)
///
/// A leading `~` in the config download_dir is expanded just like in
/// [`resolve_output`] (BUG-071).
pub fn resolve_output_classified(
    req_dir: Option<&str>,
    cfg: &Config,
    filename: &str,
    enabled: bool,
) -> PathBuf {
    // user explicitly picked a directory: do not classify
    if req_dir.is_some_and(|s| !s.is_empty()) {
        return resolve_output(req_dir, cfg, filename);
    }
    if !enabled {
        return resolve_output(req_dir, cfg, filename);
    }
    let base = cfg
        .download_dir
        .as_deref()
        .map(|d| norm_dir_in_chain(&d.to_string_lossy()))
        .unwrap_or_else(|| manual_download_root(cfg));
    let category = cfg.classify.classify(filename);
    base.join(category).join(filename)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn cfg_with(classify: ClassifyConfig) -> Config {
        Config { classify, ..Config::default() }
    }

    #[test]
    fn cors_origin_normalize_accepts_remote_and_rejects_injection() {
        assert_eq!(
            normalize_origin("  http://192.168.28.81:5180/  ").as_deref(),
            Some("http://192.168.28.81:5180")
        );
        assert_eq!(
            normalize_origin("https://example.com").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(normalize_origin("tauri://localhost").as_deref(), Some("tauri://localhost"));
        for bad in [
            "",
            "*",
            "ftp://example.com",
            "http://example.com/path",
            "http://user@example.com",
            "http://example.com:99999",
            "http://a,b",
        ] {
            assert!(normalize_origin(bad).is_none(), "bad origin accepted: {bad}");
        }
    }

    #[test]
    fn cors_origins_persist_roundtrip() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("orighub-cors-{nanos}-{}.toml", std::process::id()));
        let mut cfg = Config::default();
        cfg.cors_origins = vec![
            "http://192.168.28.81:5180".to_string(),
            "https://example.com".to_string(),
        ];
        cfg.save_cors_origins(path.to_str().unwrap()).unwrap();
        let txt = std::fs::read_to_string(&path).unwrap();
        let parsed = TomlParser::parse(&txt);
        assert_eq!(
            parsed.top.get("cors_origins").map(String::as_str),
            Some("http://192.168.28.81:5180,https://example.com")
        );
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn classify_off_unchanged() {
        let cfg = cfg_with(ClassifyConfig::default());
        let p = resolve_output_classified(None, &cfg, "a.mp4", false);
        assert_eq!(
            p.file_name().unwrap().to_str().unwrap(),
            "a.mp4",
            "no classify: filename must match"
        );
    }

    fn parent_name(p: &PathBuf) -> Option<&str> {
        p.parent()
            .and_then(|pp| pp.file_name())
            .and_then(|n| n.to_str())
    }

    #[test]
    fn classify_on_archives() {
        let mut c = ClassifyConfig::default();
        c.enabled = true;
        let cfg = cfg_with(c);
        let p = resolve_output_classified(None, &cfg, "a.zip", true);
        assert_eq!(p.file_name().unwrap().to_str().unwrap(), "a.zip");
        assert_eq!(parent_name(&p).unwrap(), "Archives");
    }

    #[test]
    fn classify_unknown_others() {
        let mut c = ClassifyConfig::default();
        c.enabled = true;
        let cfg = cfg_with(c);
        let p = resolve_output_classified(None, &cfg, "a.xyzabc", true);
        assert_eq!(p.file_name().unwrap().to_str().unwrap(), "a.xyzabc");
        assert_eq!(parent_name(&p).unwrap(), "Others");
    }

    #[test]
    fn explicit_dir_no_classify() {
        let mut c = ClassifyConfig::default();
        c.enabled = true;
        let cfg = cfg_with(c);
        let p = resolve_output_classified(Some("D:/tmp"), &cfg, "a.mp4", true);
        assert_eq!(p.file_name().unwrap().to_str().unwrap(), "a.mp4");
        // parent is the explicit dir, not a category
        assert_eq!(parent_name(&p).unwrap_or("?"), "tmp");
    }

    #[test]
    fn custom_map_overrides() {
        let mut c = ClassifyConfig::default();
        c.enabled = true;
        c.map.insert("pdf".to_string(), "Papers".to_string());
        let cfg = cfg_with(c);
        let p = resolve_output_classified(None, &cfg, "a.pdf", true);
        assert_eq!(p.file_name().unwrap().to_str().unwrap(), "a.pdf");
        assert_eq!(parent_name(&p).unwrap(), "Papers");
    }

    #[test]
    fn save_classify_roundtrip() {
        use std::io::Write;

        let dir = std::env::temp_dir().join(format!("orig-daemon-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"download_dir = \"D:/dl\"\nport = 9999\n\n[classify]\nenabled = true\n[[classify.map]]\next = \"mkv\"\ncategory = \"Films\"\n").unwrap();
        drop(f);

        let cfg = Config::load_from(path.to_str().unwrap());
        assert!(cfg.classify.enabled);
        assert_eq!(cfg.classify.map.get("mkv").map(|s| s.as_str()), Some("Films"));

        // 保存新规则（保留顶层键值）
        let mut map = cfg.classify.map.clone();
        map.insert("mp4".to_string(), "Films".to_string());
        cfg.save_classify_map_to(path.to_str().unwrap(), &map).unwrap();

        let txt = std::fs::read_to_string(&path).unwrap();
        assert!(txt.contains("download_dir = \"D:/dl\""), "top-level key preserved");
        assert!(txt.contains("port = 9999"), "top-level key preserved");
        assert!(txt.contains("ext = \"mkv\""));
        assert!(txt.contains("ext = \"mp4\""));
        // 只允许一个 [classify] 段与一行 enabled（旧段被整体重写而非追加）
        assert_eq!(txt.matches("[classify]").count(), 1);
        assert_eq!(txt.matches("enabled = true").count(), 1);

        // 重新加载验证 roundtrip
        let cfg2 = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg2.classify.map.get("mp4").map(|s| s.as_str()), Some("Films"));
        assert!(cfg2.classify.enabled);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-1216：配置层只存用户差异 —— 与内置默认相同的项不得落盘，
    /// 新增扩展名与改值的项必须保留；合成层仍覆盖默认。
    #[test]
    fn classify_user_diff_excludes_builtin_defaults() {
        use super::ClassifyConfig;

        let mut full = ClassifyConfig::defaults(); // 55 条内置默认
        full.insert("mp4".to_string(), "Films".to_string()); // 用户改值
        full.insert("xyz".to_string(), "Custom".to_string()); // 用户新增
        let diff = ClassifyConfig::user_diff(&full);

        // 默认项一个都不落盘
        assert!(diff.get("mkv").is_none(), "unchanged builtin must not persist");
        assert!(diff.get("png").is_none(), "unchanged builtin must not persist");
        // 差异项落盘
        assert_eq!(diff.get("mp4").map(String::as_str), Some("Films"));
        assert_eq!(diff.get("xyz").map(String::as_str), Some("Custom"));
        assert_eq!(diff.len(), 2, "only 2 user differences survive");

        // 合成层：默认值仍在（未被删），用户差异覆盖
        let cfg = super::Config::default();
        let merged = {
            let mut c = cfg.clone();
            c.classify.map = diff;
            c.classify.merged_map()
        };
        assert_eq!(merged.get("mkv").map(String::as_str), Some("Videos"));
        assert_eq!(merged.get("mp4").map(String::as_str), Some("Films"));
        assert_eq!(merged.get("xyz").map(String::as_str), Some("Custom"));
    }

    /// BUG-599：并发数是**顶层键**，段重写器帮不上忙 —— 单独一条写入器，
    /// 必须「原地替换、保留其它顶层键、不重复追加」。
    #[test]
    fn save_max_connections_rewrites_top_level_key() {
        use std::io::Write;

        let dir = std::env::temp_dir().join(format!("orig-daemon-conn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"download_dir = \"D:/dl\"\nmax_connections = 8\nport = 9999\n")
            .unwrap();
        drop(f);

        let mut cfg = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg.max_connections, 8);
        cfg.max_connections = 16;
        cfg.save_max_connections(path.to_str().unwrap()).unwrap();

        let txt = std::fs::read_to_string(&path).unwrap();
        assert!(txt.contains("max_connections = 16"), "值必须被改写：{txt}");
        assert_eq!(
            txt.matches("max_connections").count(),
            1,
            "不得重复追加第二行：{txt}"
        );
        assert!(txt.contains("download_dir = \"D:/dl\""), "其它顶层键必须保留");
        assert!(txt.contains("port = 9999"), "其它顶层键必须保留");

        // roundtrip：重新加载即生效（不是只写不进读）
        assert_eq!(Config::load_from(path.to_str().unwrap()).max_connections, 16);

        // 原本没有该键 ⇒ 补在最前面，仍只有一行
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"download_dir = \"D:/dl\"\n").unwrap();
        drop(f);
        let mut cfg = Config::load_from(path.to_str().unwrap());
        cfg.max_connections = 4;
        cfg.save_max_connections(path.to_str().unwrap()).unwrap();
        let txt = std::fs::read_to_string(&path).unwrap();
        assert_eq!(txt.matches("max_connections").count(), 1, "{txt}");
        assert_eq!(Config::load_from(path.to_str().unwrap()).max_connections, 4);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-071 migration: a legacy config that stored `~/Downloads` must resolve
    /// to a real absolute path after upgrading — never `<CWD>/~/Downloads`.
    #[test]
    fn legacy_tilde_config_migrates_to_absolute_path() {
        use std::io::Write;

        let Some(home) = orig_core::paths::home_dir() else {
            return; // no home directory here: expansion is impossible by definition
        };

        let dir = std::env::temp_dir().join(format!("orig-daemon-bug071-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        let mut f = std::fs::File::create(&path).unwrap();
        // Old-style config, exactly what a pre-fix user would have on disk.
        f.write_all(b"download_dir = \"~/Downloads\"\nport = 9876\n").unwrap();
        drop(f);

        let cfg = Config::load_from(path.to_str().unwrap());
        let stored = cfg.download_dir.clone().expect("download_dir must be parsed");
        assert!(
            !stored.to_string_lossy().contains('~'),
            "literal tilde must be expanded, got {}",
            stored.display()
        );
        assert_eq!(stored, home.join("Downloads"), "must expand to the real home dir");
        assert!(stored.is_absolute(), "expanded dir must be absolute: {}", stored.display());

        // The full resolution path must not panic and must stay tilde-free.
        let out = resolve_output(None, &cfg, "a.bin");
        assert_eq!(out, home.join("Downloads").join("a.bin"));
        assert!(
            !out.to_string_lossy().contains('~'),
            "resolved path must not contain a literal tilde: {}",
            out.display()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A request-supplied `~/...` directory must be expanded too (BUG-071).
    #[test]
    fn request_tilde_dir_is_expanded() {
        let Some(home) = orig_core::paths::home_dir() else {
            return;
        };
        let cfg = Config::default();
        let p = resolve_output(Some("~/my-dl"), &cfg, "f.bin");
        assert_eq!(p, home.join("my-dl").join("f.bin"));
        assert!(!p.to_string_lossy().contains('~'));
    }

    /// BUG-323 复报（2026-10-19）：读取侧归一化 —— 活栈实测存量 toml 里存着
    /// `D://OrigDown`（双斜杠），无归一化时界面与引擎从此各算一套。
    #[test]
    fn load_folds_duplicate_separators_bug323() {
        use std::io::Write;

        let dir = std::env::temp_dir().join(format!("orig-daemon-bug323-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"download_dir = \"D://OrigDown\"\n").unwrap();
        drop(f);

        let cfg = Config::load_from(path.to_str().unwrap());
        let stored = cfg.download_dir.expect("download_dir must be parsed");
        assert_eq!(
            stored.to_string_lossy(),
            "D:/OrigDown",
            "读取侧必须折叠重复分隔符（活栈污染形态）"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-323 复报（2026-10-19）：保存侧归一化 —— `replace('\\', "/")` 不折叠
    /// 重复分隔符，用户输入的 `D:\\OrigDown` 会被原样写成 `D://OrigDown`。
    #[test]
    fn save_download_dir_folds_duplicate_separators_bug323() {
        use std::io::Write;

        let dir = std::env::temp_dir().join(format!("orig-daemon-bug323s-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        std::fs::File::create(&path)
            .unwrap()
            .write_all(b"[classify]\nenabled = false\n")
            .unwrap();

        let cfg = Config {
            download_dir: Some(PathBuf::from("D:\\OrigDown\\")),
            ..Config::default()
        };
        cfg.save_download_dir(path.to_str().unwrap()).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("download_dir = \"D:/OrigDown\""),
            "保存值必须归一化，实际 = {text}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// BUG-323 复报（2026-10-19）：请求目录同样归一化（新建下载的落点字面必须与
    /// 「当前生效」行一致，否则用户看到两个路径指向同一个目录）。
    #[test]
    fn resolve_output_folds_request_dir_separator_spelling_bug323() {
        let cfg = Config::default();
        let p = resolve_output(Some("D:\\OrigDown\\"), &cfg, "a.zip");
        assert_eq!(
            p.to_string_lossy().replace('\\', "/"),
            "D:/OrigDown/a.zip",
            "请求目录必须折叠重复分隔符与尾分隔符"
        );
    }

    /// Programmatic configs (e.g. built by tests or sidecars) may still carry a
    /// tilde; the classified path must expand it as well (BUG-071).
    #[test]
    fn classified_tilde_config_is_expanded() {
        let Some(home) = orig_core::paths::home_dir() else {
            return;
        };
        let mut c = ClassifyConfig::default();
        c.enabled = true;
        let cfg = Config {
            download_dir: Some(PathBuf::from("~/Downloads")),
            classify: c,
            ..Config::default()
        };
        let p = resolve_output_classified(None, &cfg, "a.zip", true);
        assert_eq!(p, home.join("Downloads").join("Archives").join("a.zip"));
    }

    /// The platform default directory must be a real path, never a literal tilde.
    #[test]
    fn default_download_dir_has_no_literal_tilde() {
        let d = default_download_dir();
        assert!(!d.as_os_str().is_empty());
        assert!(!d.to_string_lossy().contains('~'), "got {}", d.display());
    }

    // ---- BUG-323：手动下载默认根回退**平台默认**（与库根解耦）----

    fn cfg_with_dirs(download: Option<&str>, library: Option<&str>) -> Config {
        Config {
            download_dir: download.map(PathBuf::from),
            library_dir: library.map(PathBuf::from),
            ..Config::default()
        }
    }

    /// 未配置 `download_dir` + 已配置库根 → 默认根 = **平台默认下载目录**（BUG-323 主断言）。
    ///
    /// C 盘禁用（用户 2026-10-19 裁定「~/Downloads是默认设置,但是不使用」）：本机平台默认
    /// 目录就在 C: 上 ⇒ 默认值不得被采用，落点改取 D 盘内容根。所以这里只能断言
    /// 「要么是平台默认、要么是内容根」，不能无条件断言相等 —— 断言相等等于把
    /// 「不往 C 盘写」当缺陷。
    ///
    /// 反向证伪：若这条断言改回 `<库根>/下载/` 而仍 PASS，说明解耦未生效。
    #[test]
    fn unset_download_dir_falls_back_to_platform_default_bug323() {
        let cfg = cfg_with_dirs(None, Some("D:/lib"));
        let def = default_download_dir();
        let expect = if orig_core::paths::is_forbidden_content_drive(&def) {
            orig_core::paths::content_root()
        } else {
            def.clone()
        };
        let p = resolve_output(None, &cfg, "a.bin");
        assert_eq!(p, expect.join("a.bin"));
        // 库根**不再**参与：即使它被显式配置，默认根也不得落在它下面。
        assert!(
            !p.starts_with("D:/lib"),
            "库根不得再决定默认下载落点，got {}",
            p.display()
        );
        // 分类开启时同样落到 `<默认根>/<分类>/`。
        let p2 = resolve_output_classified(None, &cfg, "a.mp4", true);
        assert_eq!(p2, expect.join("Videos").join("a.mp4"));
    }

    /// 显式配置过 `download_dir` 的**必须尊重** —— 库根不得覆盖它（D23-A 迁移红线）。
    #[test]
    fn explicit_download_dir_is_not_overridden_by_library() {
        let cfg = cfg_with_dirs(Some("D:/mydl"), Some("D:/lib"));
        let p = resolve_output(None, &cfg, "a.bin");
        assert_eq!(p, PathBuf::from("D:/mydl").join("a.bin"));
        // 分类开启时，分类子目录挂在**显式目录**下，而非库根/下载。
        let p2 = resolve_output_classified(None, &cfg, "a.zip", true);
        assert_eq!(p2, PathBuf::from("D:/mydl").join("Archives").join("a.zip"));
    }

    /// 库根也未配置（老库/未初始化）→ 回退平台默认目录（非字面 `~/Downloads`，BUG-071）。
    ///
    /// C 盘禁用（用户 2026-10-19 裁定「~/Downloads是默认设置,但是不使用」）：当平台
    /// 默认目录本身就在禁用盘上时，**默认值不得被采用**，落点改取 D 盘内容根。
    /// 所以这里只能断言「要么是平台默认、要么是 D 盘内容根」，不能断言相等。
    #[test]
    fn manual_download_root_without_library_is_platform_default() {
        let cfg = cfg_with_dirs(None, None);
        let d = default_download_dir();
        if orig_core::paths::is_forbidden_content_drive(&d) {
            assert_eq!(
                manual_download_root(&cfg),
                orig_core::paths::content_root(),
                "默认目录在禁用盘上时，手动下载落点必须改取 D 盘内容根"
            );
        } else {
            assert_eq!(manual_download_root(&cfg), d);
        }
    }

    /// **C 盘禁用（用户 2026-10-19 裁定）**：解析到禁用盘的下载路径一律改取 D 盘
    /// 内容根 —— 无论它是「未配置时的名义默认」还是「用户/env 显式填了 C:」。
    ///
    /// 反向证伪：把 `effective_download_root` 里的改道逻辑删掉 ⇒ 前两条断言转红
    /// （装机默认把内容写进系统盘，正是活栈积了 30.2 GB 的那条路）。
    #[test]
    fn forbidden_drive_root_is_redirected_to_content_root() {
        // ① 未配置：名义默认 `~/Downloads`（本机在 C:）⇒ 改道
        let cfg = cfg_with_dirs(None, None);
        let d = default_download_dir();
        if orig_core::paths::is_forbidden_content_drive(&d) {
            assert_eq!(effective_download_root(&cfg), orig_core::paths::content_root());
            assert_eq!(manual_download_root(&cfg), orig_core::paths::content_root());
        }
        // ② 显式填了 C: ⇒ 同样改道（规则是「不往 C 盘写」，不是尊重填错的配置）
        let cfg = cfg_with_dirs(Some("C:/Users/me/Downloads"), None);
        assert_eq!(
            effective_download_root(&cfg),
            orig_core::paths::content_root(),
            "显式填 C: 也必须改道，否则「不往 C 盘写」可以被一个配置绕开"
        );
        // ③ D: 配置照原样生效（不得被改道改错）
        let cfg = cfg_with_dirs(Some("D:/OrigDown"), None);
        assert_eq!(effective_download_root(&cfg), PathBuf::from("D:/OrigDown"));
        // ④ 库根从属于它（住在引擎工作区 `.orighub/` 下，见 2026-10-21 裁定）
        assert_eq!(
            library_root(&cfg),
            orig_core::paths::library_root_of(Path::new("D:/OrigDown"))
        );
    }

    /// BUG-355：裸根 `/` 与盘符根 `D:/` 不得作为下载根（用户复报：默认下载目录显示 `/`）。
    /// 解析到这类退化值必须改取 D 盘内容根，否则下载落点变成根目录、所有下载失败。
    #[test]
    fn bare_root_download_dir_is_redirected_to_content_root_bug355() {
        // ① 裸 unix 根 "/"
        let cfg = cfg_with_dirs(Some("/"), None);
        assert_eq!(
            effective_download_root(&cfg),
            orig_core::paths::content_root(),
            "裸根 / 必须改道到 D 盘内容根"
        );
        assert_eq!(
            manual_download_root(&cfg),
            orig_core::paths::content_root()
        );
        // ② 盘符根 "D:/"
        let cfg = cfg_with_dirs(Some("D:/"), None);
        assert_eq!(
            effective_download_root(&cfg),
            orig_core::paths::content_root(),
            "盘符根 D:/ 必须改道到 D 盘内容根"
        );
        // ③ 有效路径不受影响
        let cfg = cfg_with_dirs(Some("D:/OrigDown"), None);
        assert_eq!(effective_download_root(&cfg), PathBuf::from("D:/OrigDown"));
    }

    /// 任务显式指定目录时，分类开关与库根都不介入（D16/D23：显式优先、不分类）。
    #[test]
    fn explicit_req_dir_ignores_library_root_and_classify() {
        let cfg = cfg_with_dirs(None, Some("D:/lib"));
        let p = resolve_output_classified(Some("E:/pick"), &cfg, "a.mp4", true);
        assert_eq!(p, PathBuf::from("E:/pick").join("a.mp4"));
    }

    /// BUG-323：库根**派生自下载路径**（`<download_dir>/library`）；历史 `library_dir`
    /// 字段彻底失效（保留解析只为旧 toml 不报错，不参与任何解析结果）。
    ///
    /// C 盘禁用（用户 2026-10-19 裁定）：平台默认目录在 C: 上时，「未配置下载目录」这条
    /// 分支的默认根被改取 D 盘内容根，库根随之派生 —— 不能断言等于平台默认目录/library。
    ///
    /// 反向证伪：把 `library_dir` 指到别处，库根也不得跟着跑 —— 否则
    /// 「库根跟下载走」只是口号。
    #[test]
    fn library_root_derives_from_download_root_bug323() {
        let mut cfg = Config {
            download_dir: None,
            library_dir: None,
            ..Config::default()
        };
        let def = default_download_dir();
        let default_lib = if orig_core::paths::is_forbidden_content_drive(&def) {
            orig_core::paths::library_root_of(&orig_core::paths::content_root())
        } else {
            orig_core::paths::library_root_of(&def)
        };
        assert_eq!(
            library_root(&cfg),
            default_lib,
            "未配置下载目录时库根 = 默认下载根/.orighub/library（默认根过禁用盘规则）"
        );

        cfg.download_dir = Some(PathBuf::from("D:/Videos"));
        assert_eq!(effective_download_root(&cfg), PathBuf::from("D:/Videos"));
        assert_eq!(
            library_root(&cfg),
            orig_core::paths::library_root_of(Path::new("D:/Videos"))
        );

        // 历史字段不得把库根带出下载路径
        cfg.library_dir = Some(PathBuf::from("C:/somewhere/else"));
        assert_eq!(
            library_root(&cfg),
            orig_core::paths::library_root_of(Path::new("D:/Videos")),
            "历史 library_dir 不得影响库根（BUG-323）"
        );
        // BUG-323 复报 4：手动下载落点同样过禁用盘规则（不得回到 C: 的平台默认）
        let manual = manual_download_root(&cfg);
        if orig_core::paths::is_forbidden_content_drive(&default_download_dir()) {
            assert_eq!(manual, orig_core::paths::content_root());
        } else {
            assert_eq!(manual, default_download_dir());
        }
    }

    /// 旧 toml 里的 `library_dir` 仍可被解析（不 panic），但**不参与**任何解析结果。
    #[test]
    fn legacy_library_dir_toml_is_parsed_but_inert_bug323() {
        use std::io::Write;

        let dir = std::env::temp_dir().join(format!("orig-daemon-libdir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(b"download_dir = \"D:/dl\"\nlibrary_dir = \"D:/My Library\"\n")
            .unwrap();
        drop(f);

        let cfg = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg.library_dir, Some(PathBuf::from("D:/My Library")));
        assert_eq!(
            library_root(&cfg),
            orig_core::paths::library_root_of(Path::new("D:/dl"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ 单一写点往返：顶层策略 + 总开关 + 唯一地址 + 两通道档位必须同时保真。
    #[test]
    fn proxy_toml_roundtrip_preserves_strategy_and_channels() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-proxy-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        std::fs::write(
            &path,
            "[classify]\nenabled = false\n\n[proxy]\nstrategy = \"independent\"\nenabled = false\nurl = \"http://127.0.0.1:8080\"\ndl_mode = \"direct\"\ndl_url = \"\"\ntg_mode = \"global\"\ntg_url = \"\"\n",
        )
        .unwrap();

        let cfg = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg.proxy_strategy, ProxyStrategy::Independent);
        assert!(!cfg.global_enabled);
        assert_eq!(cfg.proxy_url.as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(cfg.download_proxy.mode, ProxyChannelMode::Direct);
        assert_eq!(cfg.tg_proxy.mode, ProxyChannelMode::Global);
        assert_eq!(cfg.effective_download_url(), None);
        assert_eq!(cfg.effective_tg_url().as_deref(), Some("http://127.0.0.1:8080"));

        cfg.save_proxy(path.to_str().unwrap()).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("[classify]"), "保存代理不得抹掉其它段");
        assert_eq!(text.matches("[proxy]").count(), 1, "不得写出重复的 [proxy] 段");
        assert!(text.contains("strategy = \"independent\""), "顶层策略必须写回磁盘");
        assert!(text.contains("enabled = false"), "总开关必须写回磁盘");
        assert!(!text.contains("global_enabled"), "v3 旧键不得再写回磁盘");
        assert!(!text.contains("global_url"), "v3 旧键不得再写回磁盘");
        let again = Config::load_from(path.to_str().unwrap());
        assert_eq!(again.proxy_strategy, cfg.proxy_strategy);
        assert_eq!(again.global_enabled, cfg.global_enabled);
        assert_eq!(again.proxy_url, cfg.proxy_url);
        assert_eq!(again.download_proxy, cfg.download_proxy);
        assert_eq!(again.tg_proxy, cfg.tg_proxy);

        // 单独改 TG 档位，不得动统一地址与下载侧。
        let mut custom = again;
        custom.tg_proxy.mode = ProxyChannelMode::Custom;
        custom.tg_proxy.url = Some("socks5://127.0.0.1:1080".into());
        custom.save_proxy(path.to_str().unwrap()).unwrap();
        let back = Config::load_from(path.to_str().unwrap());
        assert_eq!(back.tg_proxy.mode, ProxyChannelMode::Custom);
        assert_eq!(back.effective_tg_url().as_deref(), Some("socks5://127.0.0.1:1080"));
        assert_eq!(back.proxy_url.as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(back.download_proxy.mode, ProxyChannelMode::Direct);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ 全局模式：**禁止各插件单独配置**。per-channel 的任何取值都不得影响生效值。
    #[test]
    fn global_mode_forces_both_channels_and_blocks_per_channel_settings() {
        let mut cfg = Config::default();
        assert_eq!(cfg.proxy_strategy, ProxyStrategy::Global, "缺省必须是全局态");
        assert!(!cfg.global_enabled, "缺省总开关关闭");
        assert!(!cfg.channels_editable(), "全局模式下通道区不可编辑");

        cfg.proxy_url = Some("http://unified:1080".into());
        cfg.global_enabled = true;
        // 即使有人往通道里塞了独立地址/档位，全局模式下也一律不生效。
        cfg.download_proxy.mode = ProxyChannelMode::Custom;
        cfg.download_proxy.url = Some("http://rogue:1080".into());
        cfg.tg_proxy.mode = ProxyChannelMode::Direct;
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://unified:1080"));
        assert_eq!(cfg.effective_tg_url().as_deref(), Some("http://unified:1080"));
        assert_eq!(cfg.download_mode_out(), ProxyChannelMode::Global);
        assert_eq!(cfg.tg_mode_out(), ProxyChannelMode::Global);

        // 关掉总开关 ⇒ 两条通道统一直连，per-channel 的 Global 档也不得把它打开。
        cfg.global_enabled = false;
        cfg.download_proxy.mode = ProxyChannelMode::Global;
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        assert_eq!(cfg.effective_download_url(), None);
        assert_eq!(cfg.effective_tg_url(), None);
        assert_eq!(cfg.download_mode_out(), ProxyChannelMode::Direct);
        assert_eq!(cfg.tg_mode_out(), ProxyChannelMode::Direct);
    }

    /// 存量 toml（v3 / v4）必须迁到顶层策略模型，不丢用户已填的地址。
    #[test]
    fn legacy_proxy_toml_migrates_to_strategy_bug935() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-proxy-legacy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        // v3：有 strategy 但没有 enabled ⇒ 必须走迁移，不能把 url 当统一地址。
        std::fs::write(
            &path,
            "[proxy]\nmode = \"custom\"\nurl = \"http://dl:1080\"\ntg_mode = \"inherit\"\ntg_url = \"\"\nstrategy = \"global\"\nglobal_enabled = true\nglobal_url = \"http://127.0.0.1:8080\"\n",
        )
        .unwrap();
        let cfg = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg.proxy_strategy, ProxyStrategy::Global);
        assert!(cfg.global_enabled, "旧总开关开着必须保住");
        assert_eq!(cfg.proxy_url.as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(cfg.effective_tg_url().as_deref(), Some("http://127.0.0.1:8080"));

        // v4：只有 url/dl_mode/tg_mode，没有顶层策略 ⇒ 回落 Global，地址保住。
        std::fs::write(
            &path,
            "[proxy]\nurl = \"http://127.0.0.1:7897\"\ndl_mode = \"direct\"\ndl_url = \"\"\ntg_mode = \"global\"\ntg_url = \"\"\n",
        )
        .unwrap();
        let v4 = Config::load_from(path.to_str().unwrap());
        assert_eq!(v4.proxy_strategy, ProxyStrategy::Global);
        assert!(v4.global_enabled, "有地址即视为开代理，升级后不得静默直连");
        assert_eq!(v4.proxy_url.as_deref(), Some("http://127.0.0.1:7897"));
        assert_eq!(v4.effective_download_url().as_deref(), Some("http://127.0.0.1:7897"));
        assert_eq!(v4.effective_tg_url().as_deref(), Some("http://127.0.0.1:7897"));

        assert_eq!(ProxyStrategy::parse("something-new"), ProxyStrategy::Global);
        assert_eq!(ProxyChannelMode::parse("something-new"), ProxyChannelMode::Direct);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★ 独立模式下三档互斥：同一通道不可能既读统一地址又读独立地址。
    #[test]
    fn independent_channel_modes_are_mutually_exclusive_bug935() {
        let mut cfg = Config::default();
        cfg.proxy_strategy = ProxyStrategy::Independent;
        cfg.proxy_url = Some("http://unified:1080".into());
        cfg.download_proxy.url = Some("http://own:1080".into());

        cfg.download_proxy.mode = ProxyChannelMode::Global;
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://unified:1080"));
        cfg.download_proxy.mode = ProxyChannelMode::Custom;
        assert_eq!(cfg.effective_download_url().as_deref(), Some("http://own:1080"));
        cfg.download_proxy.mode = ProxyChannelMode::Direct;
        assert_eq!(cfg.effective_download_url(), None);

        // 独立模式下「TG 有代理才能下、普通下载不走」只填一次地址即可表达。
        cfg.download_proxy.mode = ProxyChannelMode::Direct;
        cfg.tg_proxy.mode = ProxyChannelMode::Global;
        assert_eq!(cfg.effective_download_url(), None);
        assert_eq!(cfg.effective_tg_url().as_deref(), Some("http://unified:1080"));
        assert_eq!(cfg.effective_proxy().mode, orig_core::protocol::ProxyMode::Direct);
        assert!(cfg.channels_editable());
    }

    /// M11/BUG-907：per-plugin 代理通道落盘/回读/生效全链路，且缺省跟随全局。
    #[test]
    fn plugin_proxy_channels_roundtrip_and_follow_global_by_default_m11() {
        let dir = std::env::temp_dir().join(format!("orig-daemon-pplugin-{}-{}", std::process::id(), now_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("download-engine.toml");
        std::fs::write(
            &path,
            "[proxy]\nstrategy = \"independent\"\nenabled = true\nurl = \"http://unified:1080\"\ndl_mode = \"direct\"\ntg_mode = \"direct\"\nhttp_mode = \"direct\"\n\
             [proxy-plugin.stream-ingest]\nmode = \"custom\"\nurl = \"socks5://127.0.0.1:7897\"\n\
             [proxy-plugin.other-plugin]\nmode = \"direct\"\nurl = \"\"\n",
        )
        .unwrap();
        let cfg = Config::load_from(path.to_str().unwrap());
        assert_eq!(cfg.plugin_proxies.len(), 2, "段名前缀匹配必须载入全部插件通道");
        assert_eq!(
            cfg.effective_plugin_url("stream-ingest").as_deref(),
            Some("socks5://127.0.0.1:7897")
        );
        assert_eq!(cfg.effective_plugin_url("other-plugin"), None, "direct 必须真直连");
        // 没保存过 = 跟随统一地址，不是静默直连（BUG-907 optional 默认跟随全局）。
        assert_eq!(
            cfg.effective_plugin_url("never-installed").as_deref(),
            Some("http://unified:1080")
        );

        // 单一写点重写后必须逐项回读一致，且一个 [proxy-plugin.*] 段都不重复。
        let text = cfg.save_proxy(path.to_str().unwrap()).unwrap();
        assert_eq!(text.matches("[proxy-plugin.").count(), 2);
        assert!(text.contains("[proxy-plugin.stream-ingest]"));
        assert!(text.contains("socks5://127.0.0.1:7897"));
        let back = Config::load_from(path.to_str().unwrap());
        assert_eq!(back.plugin_proxies, cfg.plugin_proxies);

        // 删除一个插件的通道后保存，旧段不得残留（否则停用后还在用旧代理）。
        let mut trimmed = back.clone();
        trimmed.plugin_proxies.remove("other-plugin");
        let text2 = trimmed.save_proxy(path.to_str().unwrap()).unwrap();
        assert!(!text2.contains("[proxy-plugin.other-plugin]"));
        let back2 = Config::load_from(path.to_str().unwrap());
        assert_eq!(back2.plugin_proxies.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// M11：Global 模式下插件通道是派生值——总开关关则直连，开则统一地址；
    /// 独立模式才按本通道三档，且 custom 不带地址时不得回落统一地址。
    #[test]
    fn plugin_proxy_follows_top_level_strategy_m11() {
        let mut cfg = Config::default();
        cfg.proxy_url = Some("http://unified:1080".into());
        cfg.global_enabled = true;
        assert_eq!(cfg.plugin_mode_out("x"), ProxyChannelMode::Global);
        assert_eq!(cfg.effective_plugin_url("x").as_deref(), Some("http://unified:1080"));
        cfg.global_enabled = false;
        assert_eq!(cfg.plugin_mode_out("x"), ProxyChannelMode::Direct);
        assert_eq!(cfg.effective_plugin_url("x"), None);

        cfg.proxy_strategy = ProxyStrategy::Independent;
        cfg.plugin_proxies.insert(
            "x".into(),
            ProxyChannelConfig { mode: ProxyChannelMode::Custom, url: None },
        );
        assert_eq!(cfg.effective_plugin_url("x"), None, "custom 空地址必须直连，不得回落");
    }

    fn now_nanos() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    }
}
