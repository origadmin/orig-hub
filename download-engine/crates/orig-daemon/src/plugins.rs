//! 插件注册表与安装/卸载（BUG-808 / BUG-801 裁定 B）。
//!
//! 设计锚点：`docs/design/plugin-standalone-and-db-separation-2026-10-30.md`
//! §4.1（注册表是唯一真相源，**不扫盘**）、§7（P1 注册表 / P2 安装标准）。
//!
//! 注册表落 `<数据目录>/plugins/plugins.toml`；每个已装插件解压到
//! `<数据目录>/plugins/<id>/`。安装只接受**本地包路径**（远程 URL 默认禁，
//! BUG-801 裁定③）；整包 sha256 校验、默认 `enabled=false`、重装幂等、
//! 卸载目录与注册表双清。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 插件代理出口支持度（BUG-907）。
///
/// - `none`：该插件不通过代理出口（如 ffmpeg 本地转码）→ UI 隐藏其代理开关，避免误配。
/// - `optional`：可独立开关代理（默认跟随全局）。
/// - `required`：必须走代理（强制，UI 不可关）。
/// 缺省 `none`：旧 `.ohplug` 无此字段时按「不需要」处理，UI 不显示代理项（让错误状态不可表达）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxySupport {
    None,
    Optional,
    Required,
}

impl Default for ProxySupport {
    fn default() -> Self {
        ProxySupport::None
    }
}

/// 一个插件的 `plugin.toml` 清单（Rust serde 原生，定稿与 FluxDown `.fxplug` 同构）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    /// 稳定标识（前端按它取；不得出现在 `/api/config` 顶层键）。
    pub id: String,
    /// 展示名（界面文案唯一来源）。
    pub label: String,
    #[serde(default)]
    pub version: String,
    /// 运行形态：`library` / `script` / `service` / `binary`（默认 `library`）。
    #[serde(default = "default_kind")]
    pub kind: String,
    /// 数据供给声明（`provides ⊆ {tasks, health, control, resolver, watermark-detect}`）。
    #[serde(default)]
    pub provides: Vec<String>,
    /// 入口（exe / 脚本），声明式模板渲染用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    /// 设置 UI 描述符路径。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui: Option<String>,
    /// 插件自带 HTTP 服务的寻址声明（BUG-855）。
    ///
    /// `None` = 该插件不提供数据服务（`library` / `binary` 型就是常态）：
    /// 声明式页面的 `dataSource` 必须由**宿主侧**数据回答，或干脆不声明数据源。
    /// 缺了它就判定「没实现代理」是错的 —— 缺的是「转发到哪」这条契约，本字段补的就是它。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service: Option<PluginService>,
    /// 插件代理出口支持度（BUG-907）。缺省 `none`：旧 `.ohplug` 无此字段时，
    /// 按「不需要代理」处理，UI 不渲染代理开关（ffmpeg 即此例）。
    #[serde(default)]
    pub proxy_support: ProxySupport,
    /// 兼容的最低 hub 版本（BUG-1134 S0，可选）。形如 `1.2.3`；
    /// 缺省视为无要求（旧插件包照装）。安装/启用时与 CARGO_PKG_VERSION 比较，
    /// 高于当前 hub 则拒绝并让用户升级，避免装上就崩。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_hub_version: Option<String>,
    /// 插件声明的附加声明式页（BUG-1142）。id 只用于 `?page=` 与 drill 目标，
    /// path 由 `read_ui_template` 做目录穿越校验；宿主零逐插件分支。
    #[serde(default, rename = "ui_page", skip_serializing_if = "Vec::is_empty")]
    pub ui_pages: Vec<UiPageDecl>,
}

/// `plugin.toml` 中的 `[[ui_page]]`：一行一页，id 必须唯一且不等于保留的 main/config。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiPageDecl {
    pub id: String,
    pub label: String,
    pub path: String,
    /// BUG-1386 续：仅下钻可达的页不进 tab 条（默认 true，旧插件包行为不变）。
    /// `tab = false` 只影响 tab 可见性，`?page=<id>` 与 drill 仍可正常进入。
    #[serde(default = "default_ui_page_tab")]
    pub tab: bool,
}

fn default_ui_page_tab() -> bool {
    true
}

impl PluginManifest {
    /// 该插件是否支持代理出口（UI 据此决定是否渲染 per-plugin 代理开关）。
    pub fn proxy_supported(&self) -> bool {
        !matches!(self.proxy_support, ProxySupport::None)
    }
}

/// 插件自带 HTTP 服务的寻址声明（BUG-855）。
///
/// 契约只有两条，多一条都不加：
/// - **只允许本机回环**：daemon 是用户态进程，代理到外网等于把 SSRF 面开在
///   一个只该做本地编排的端口上（与 BUG-801 裁定③「远程 URL 默认禁」同族）。
/// - **超时必须显式**：插件卡死不能拖死 daemon 的请求线程池。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginService {
    /// 形如 `http://127.0.0.1:19801`（不带路径、不带查询）。
    pub base_url: String,
    #[serde(default = "default_service_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_service_timeout_ms() -> u64 {
    5_000
}

/// BUG-1106/1107：prepare/ingest 是分钟级重操作（下载 HLS 分片 + remux），
/// 通用插件代理的旧 120s 上限会把正常任务截成 504，用户看到「点播放没反应」。
pub const MAX_PLUGIN_TIMEOUT_MS: u64 = 900_000;

/// 校验 `[service] base_url`：必须是无路径的 http 回环地址（BUG-855）。
///
/// 返回 `Err(原因)` 而不是布尔：原因要能直达用户（安装时 422、代理时 500），
/// 「不合规」三个字对排查毫无价值。
pub fn validate_service_base_url(raw: &str) -> Result<String, String> {
    // 尾斜杠先裁：`http://127.0.0.1:19801/` 与不带斜杠是同一个地址，
    // 否则「拼路径时多一个 //」会在插件侧变成 404，而原因看不出来。
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err("service.base_url is empty".to_string());
    }
    let rest = match s.strip_prefix("http://") {
        Some(r) => r,
        None => {
            return Err(format!(
                "service.base_url must be plain http on loopback (got `{s}`): \
                 https/other schemes are not proxied"
            ))
        }
    };
    // 只允许 host[:port]，不允许路径 / 查询 / 片段 / userinfo。
    if rest.contains('/') || rest.contains('?') || rest.contains('#') {
        return Err(format!(
            "service.base_url must not carry path/query/fragment (got `{s}`)"
        ));
    }
    if rest.contains('@') {
        return Err(format!(
            "service.base_url must not carry userinfo (got `{s}`)"
        ));
    }
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (rest, None),
    };
    if host != "127.0.0.1" && host != "localhost" && host != "[::1]" {
        return Err(format!(
            "service.base_url must target loopback (127.0.0.1 / localhost / [::1]), \
             got `{host}` — the daemon does not proxy to non-local hosts"
        ));
    }
    if let Some(p) = port {
        match p.parse::<u16>() {
            Ok(0) | Err(_) => {
                return Err(format!(
                    "service.base_url port must be 1-65535 (got `{p}`)"
                ))
            }
            Ok(_) => {}
        }
    }
    Ok(s.to_string())
}

fn default_kind() -> String {
    "library".to_string()
}

/// 比较 `a >= b` 的语义化版本（BUG-1134 S0）。只认 `X.Y.Z` 前三段，
/// 忽略 pre-release 后缀；无法解析时返回 `None` = 不可判定，调用方按保守拒绝处理。
/// 不引 semver 依赖：这里只需要「最低版本门槛」这一种比较，纯函数即可单测。
pub fn version_at_least(a: &str, b: &str) -> Option<bool> {
    fn parse(s: &str) -> Option<Vec<u64>> {
        let core = s.trim().split(['-', '+']).next()?;
        let parts: Vec<u64> = core
            .split('.')
            .map(|p| p.parse::<u64>().ok())
            .collect::<Option<Vec<_>>>()?;
        if parts.is_empty() {
            None
        } else {
            Some(parts)
        }
    }
    let (av, bv) = (parse(a)?, parse(b)?);
    let n = av.len().max(bv.len());
    for i in 0..n {
        let x = *av.get(i).unwrap_or(&0);
        let y = *bv.get(i).unwrap_or(&0);
        if x != y {
            return Some(x > y);
        }
    }
    Some(true)
}

/// 校验插件的 min_hub_version 是否兼容当前 hub。
/// 返回 Ok(()) = 兼容 / 无要求；Err(reason) = 版本不足或无法解析（保守拒绝）。
pub fn check_min_hub_version(manifest: &PluginManifest) -> Result<(), String> {
    match manifest.min_hub_version.as_deref() {
        None | Some("") => Ok(()),
        Some(required) => match version_at_least(env!("CARGO_PKG_VERSION"), required) {
            Some(true) => Ok(()),
            Some(false) => Err(format!(
                "plugin {} requires hub >= {}, current {}",
                manifest.id,
                required,
                env!("CARGO_PKG_VERSION")
            )),
            None => Err(format!(
                "plugin {} has invalid min_hub_version '{}'",
                manifest.id, required
            )),
        },
    }
}

/// 注册表里的已装插件项（清单 + 运行态元数据）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegistryEntry {
    #[serde(flatten)]
    pub manifest: PluginManifest,
    /// 默认 `false`：装上即双清可控，首启用才授权（BUG-801 裁定①）。
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub installed_at: i64,
}

/// 一个插件对某能力的贡献（BUG-1134 S1）。`plugin_id` 供消费点归属展示，
/// `data` 是 `capabilities/<cap>.json` 的原样内容（sources[].id 已加命名空间）。
#[derive(Debug, Clone, Serialize)]
pub struct CapabilityContribution {
    pub plugin_id: String,
    pub data: serde_json::Value,
}

/// 安装/卸载失败：带 HTTP 状态码，handler 直接映射到响应。
#[derive(Debug, Serialize)]
pub struct InstallError {
    pub code: u16,
    pub message: String,
}

impl InstallError {
    fn new(code: u16, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct TomlRegistry {
    #[serde(default)]
    plugins: Vec<RegistryEntry>,
}

/// 插件注册表：唯一真相源是 `plugins.toml`，**绝不扫盘**。
pub struct PluginRegistry {
    root: PathBuf,
    entries: Vec<RegistryEntry>,
    /// 读/解析失败的原因（BUG-856）。`None` = 正常（**含「文件不存在」**：
    /// 首次冷启动没有注册表是常态，与「文件坏了」是两件事）。
    ///
    /// 为什么必须留着而不是直接返回空表：旧实现 `unwrap_or_default()` 把解析失败
    /// 降级成空表，界面于是把「读不出来」呈现成「插件不存在」（BUG-176 同族）——
    /// 用户看到的结论是错的，且没有任何可追线索。
    load_error: Option<String>,
}

impl PluginRegistry {
    /// 打开（不存在则空表）。只读 `plugins.toml`；磁盘上没有就返回空表。
    pub fn open(root: &Path) -> Self {
        let path = root.join("plugins.toml");
        // 三态分开（BUG-856）：缺失（正常空表）/ 解析失败 / 读取失败。
        let (entries, load_error) = if !path.exists() {
            (Vec::new(), None)
        } else {
            match std::fs::read_to_string(&path) {
                Ok(text) => match toml::from_str::<TomlRegistry>(&text) {
                    Ok(r) => (r.plugins, None),
                    Err(e) => (
                        Vec::new(),
                        Some(format!("parse plugin registry {}: {e}", path.display())),
                    ),
                },
                Err(e) => (
                    Vec::new(),
                    Some(format!("read plugin registry {}: {e}", path.display())),
                ),
            }
        };
        Self {
            root: root.to_path_buf(),
            entries,
            load_error,
        }
    }

    /// 注册表读/解析失败的原因（BUG-856）。`None` = 正常或尚未创建。
    pub fn load_error(&self) -> Option<&str> {
        self.load_error.as_deref()
    }

    pub fn entries(&self) -> &[RegistryEntry] {
        &self.entries
    }

    pub fn find(&self, id: &str) -> Option<&RegistryEntry> {
        self.entries.iter().find(|e| e.manifest.id == id)
    }

    /// 设置一个已安装插件的启用位并持久化（插件「装上即可用」修复）。
    ///
    /// 未知 id 返回 404 语义。handler 先用 `find` 判断存在性再调本方法。
    pub fn set_enabled(&mut self, id: &str, enabled: bool) -> Result<(), InstallError> {
        let entry = self.entries.iter_mut().find(|e| e.manifest.id == id).ok_or_else(|| {
            InstallError::new(404, format!("plugin not installed: {id}"))
        })?;
        entry.enabled = enabled;
        self.save()
    }

    /// 注册表插件根目录（`<root>/<id>/`）——进程 cwd 与 entry 相对路径基准。
    pub fn plugin_dir(&self, id: &str) -> std::path::PathBuf {
        self.root.join(id)
    }

    /// 通用能力消费入口（BUG-1134 S1 / cdn 档 T02）。
    ///
    /// 返回所有 `enabled` 且 `provides` 含 `cap` 的插件，在其
    /// `capabilities/<cap>.json` 中声明的贡献。核心纪律：**按能力名拾取，
    /// 不认插件名**——新增同类插件 hub 零改动（P2）。
    ///
    /// - 每次调用现读磁盘，不用内存缓存：注册表 handler 每次 `open()` 新建实例，
    ///   缓存会失效；现读才能让装/卸/启停立即生效（§5 失效）。
    /// - 未知能力名 / 文件缺失 / JSON 解析失败 → 跳过该插件（向后兼容，标 compat），
    ///   不让一个坏插件拖垮整个能力消费。
    /// - `sources[].id` 加 `<plugin-id>:` 命名空间，防跨插件 id 碰撞。
    pub fn capabilities(&self, cap: &str) -> Vec<CapabilityContribution> {
        let mut out = Vec::new();
        // 能力名只允许安全字符，防路径穿越（`capabilities/../../x`）。
        if cap.is_empty()
            || !cap.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
        {
            return out;
        }
        for entry in self.entries.iter().filter(|e| e.enabled && e.manifest.provides.iter().any(|p| p == cap)) {
            let path = self.plugin_dir(&entry.manifest.id)
                .join("capabilities")
                .join(format!("{cap}.json"));
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
            // 给 sources[].id 加命名空间（resolver 等含 sources 的能力）；
            // 其它能力形状原样返回，由各消费点自己解释。
            if let Some(sources) = value.get_mut("sources").and_then(|v| v.as_array_mut()) {
                for s in sources.iter_mut() {
                    if let Some(obj) = s.as_object_mut() {
                        if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
                            let namespaced = format!("{}:{}", entry.manifest.id, id);
                            obj.insert("id".into(), serde_json::Value::String(namespaced));
                            obj.insert("pluginId".into(), serde_json::Value::String(entry.manifest.id.clone()));
                        }
                    }
                }
            }
            out.push(CapabilityContribution {
                plugin_id: entry.manifest.id.clone(),
                data: value,
            });
        }
        out
    }

    fn save(&mut self) -> Result<(), InstallError> {
        std::fs::create_dir_all(&self.root)
            .map_err(|e| InstallError::new(500, format!("create plugins dir: {e}")))?;
        let toml = TomlRegistry {
            plugins: self.entries.clone(),
        };
        let s = toml::to_string_pretty(&toml)
            .map_err(|e| InstallError::new(500, format!("serialize registry: {e}")))?;
        std::fs::write(self.root.join("plugins.toml"), s)
            .map_err(|e| InstallError::new(500, format!("write registry: {e}")))?;
        // 写成功即证明当前内容可解析（BUG-856）：错误态不能挂在已被覆盖的旧文件上。
        self.load_error = None;
        Ok(())
    }

    /// 安装一个本地 `.ohplug` 包（zip）。
    ///
    /// - `pkg_path` 必须是本地路径；`http(s)://` 远程拒收（BUG-801 裁定③）。
    /// - `expected_sha256` 非空则整包 sha256 必须匹配，否则 422。
    /// - 解压到 `root/<id>/`，追加注册表（默认 `enabled=false`）；已存在则幂等重装。
    pub fn install(
        &mut self,
        pkg_path: &Path,
        expected_sha256: Option<&str>,
    ) -> Result<RegistryEntry, InstallError> {
        let path_str = pkg_path.to_string_lossy().to_string();
        if path_str.starts_with("http://") || path_str.starts_with("https://") {
            return Err(InstallError::new(
                422,
                "remote plugin URLs are disabled; install from a local .ohplug path",
            ));
        }
        if !pkg_path.exists() {
            return Err(InstallError::new(
                404,
                format!("plugin package not found: {path_str}"),
            ));
        }
        let actual = sha256_file(pkg_path)
            .map_err(|e| InstallError::new(500, format!("hash package: {e}")))?;
        if let Some(exp) = expected_sha256 {
            if !exp.is_empty() && exp.to_lowercase() != actual.to_lowercase() {
                return Err(InstallError::new(
                    422,
                    format!("sha256 mismatch: expected {exp}, got {actual}"),
                ));
            }
        }
        let manifest = read_manifest_from_zip(pkg_path)?;
        let id = manifest.id.clone();
        if id.is_empty() {
            return Err(InstallError::new(422, "plugin.toml missing id"));
        }
        // BUG-1134 S0：最低 hub 版本门槛在装包时就校验（与 service 校验同处）。
        // 高版本插件装到旧 hub 上必然崩，装前 422 带原因 = 用户当场知道要升级。
        check_min_hub_version(&manifest)
            .map_err(|e| InstallError::new(422, e))?;
        // BUG-855：寻址声明在**装包时**就校验，不留到第一次请求才发现。
        // 安装是唯一的人工决策点，此处 422 带原因 = 用户当场能改包。
        if let Some(svc) = manifest.service.as_ref() {
            validate_service_base_url(&svc.base_url)
                .map_err(|e| InstallError::new(422, e))?;
            if svc.timeout_ms == 0 || svc.timeout_ms > MAX_PLUGIN_TIMEOUT_MS {
                return Err(InstallError::new(
                    422,
                    format!(
                        "service.timeout_ms must be 1-{} (got {})",
                        MAX_PLUGIN_TIMEOUT_MS, svc.timeout_ms
                    ),
                ));
            }
        }
        let dest = self.root.join(&id);
        if dest.exists() {
            std::fs::remove_dir_all(&dest)
                .map_err(|e| InstallError::new(500, format!("clear old plugin dir: {e}")))?;
        }
        extract_zip_safe(pkg_path, &dest)?;
        let entry = RegistryEntry {
            manifest,
            enabled: false,
            installed_at: now_secs(),
        };
        if let Some(pos) = self.entries.iter().position(|e| e.manifest.id == id) {
            self.entries[pos] = entry.clone();
        } else {
            self.entries.push(entry.clone());
        }
        self.save()?;
        Ok(entry)
    }

    /// 卸载：目录与注册表**双清**。
    pub fn uninstall(&mut self, id: &str) -> Result<(), InstallError> {
        let pos = self
            .entries
            .iter()
            .position(|e| e.manifest.id == id)
            .ok_or_else(|| InstallError::new(404, format!("plugin not registered: {id}")))?;
        self.entries.remove(pos);
        let dest = self.root.join(id);
        if dest.exists() {
            std::fs::remove_dir_all(&dest)
                .map_err(|e| InstallError::new(500, format!("remove plugin dir: {e}")))?;
        }
        self.save()?;
        Ok(())
    }
}

// ---- helpers ----

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let mut s = String::with_capacity(64);
    for b in hasher.finalize() {
        s.push_str(&format!("{b:02x}"));
    }
    Ok(s)
}

/// 从 zip 内读 `plugin.toml`（根或任意子目录均可）并解析成清单。
fn read_manifest_from_zip(path: &Path) -> Result<PluginManifest, InstallError> {
    let file = std::fs::File::open(path)
        .map_err(|e| InstallError::new(500, format!("open package: {e}")))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| InstallError::new(422, format!("not a valid .ohplug zip: {e}")))?;
    for i in 0..archive.len() {
        let mut zf = archive
            .by_index(i)
            .map_err(|e| InstallError::new(422, format!("read archive entry: {e}")))?;
        let name = zf.name().to_string();
        if name == "plugin.toml" || name.ends_with("/plugin.toml") {
            let mut content = String::new();
            zf.read_to_string(&mut content)
                .map_err(|e| InstallError::new(422, format!("read plugin.toml: {e}")))?;
            return toml::from_str::<PluginManifest>(&content)
                .map_err(|e| InstallError::new(422, format!("parse plugin.toml: {e}")));
        }
    }
    Err(InstallError::new(422, "package has no plugin.toml"))
}

/// 解压 zip 到 `dest`，防目录穿越（zip slip）：每个条目的目标路径必须仍在 `dest` 内。
fn extract_zip_safe(path: &Path, dest: &Path) -> Result<(), InstallError> {
    std::fs::create_dir_all(dest)
        .map_err(|e| InstallError::new(500, format!("create plugin dir: {e}")))?;
    let file = std::fs::File::open(path)
        .map_err(|e| InstallError::new(500, format!("open package: {e}")))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| InstallError::new(422, format!("not a valid .ohplug zip: {e}")))?;
    for i in 0..archive.len() {
        let mut zf = archive
            .by_index(i)
            .map_err(|e| InstallError::new(422, format!("read archive entry: {e}")))?;
        let name = zf.name().to_string();
        let out = dest.join(sanitize(&name));
        // 目录穿越防护：规范化后必须仍挂在 dest 之下。
        if out.strip_prefix(dest).is_err() {
            return Err(InstallError::new(
                422,
                format!("illegal path in package: {name}"),
            ));
        }
        if zf.is_dir() || name.ends_with('/') {
            std::fs::create_dir_all(&out)
                .map_err(|e| InstallError::new(500, format!("create dir: {e}")))?;
        } else {
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| InstallError::new(500, format!("create dir: {e}")))?;
            }
            let mut outf = std::fs::File::create(&out)
                .map_err(|e| InstallError::new(500, format!("create file: {e}")))?;
            std::io::copy(&mut zf, &mut outf)
                .map_err(|e| InstallError::new(500, format!("write file: {e}")))?;
        }
    }
    Ok(())
}

/// 把 zip 内条目名净化成相对路径：去掉前导 `/` 与任何 `..` 段（防目录穿越）。
fn sanitize(name: &str) -> PathBuf {
    let cleaned: String = name
        .split('/')
        .filter(|p| !p.is_empty() && *p != "..")
        .collect::<Vec<_>>()
        .join("/");
    PathBuf::from(cleaned)
}

// ---- 声明式前端模板（BUG-848 §3.3）----

/// 模板允许的内置布局（§3.3 四布局 + 卡片 + BUG-1385 的树流/账号通用布局）。
/// 新增 layout 必须同时在 `TemplateRenderer::isLayout` 有真实映射，不允许只放宽白名单。
pub const UI_LAYOUTS: [&str; 7] = [
    "table", "detail", "form", "dashboard", "card", "tree-stream", "account",
];

/// 组件白名单（§3.3 末条）：超出白名单的展示需求走 `markdown` / `code` 兜底，
/// **不接受可执行 JS** —— 这里只校验类型名，宿主按类型映射到既有组件，
/// 于是「插件塞一段脚本」在数据层就不可能表达出来。
pub const UI_COMPONENT_TYPES: [&str; 16] = [
    "title",
    "text",
    "badge",
    "progress",
    "callout",
    "table",
    "form",
    "markdown",
    "code",
    "list",
    "link",
    "button",
    "bytes",
    "number",
    "date",
    "image",
];

/// 读取并校验一个插件声明的 UI 模板。
///
/// `rel` 来自 `plugin.toml` 的 `ui = "ui/main.json"`，按 [`sanitize`] 净化后
/// 拼到 `<root>/<id>/` 下，因此包内写 `../../etc/passwd` 也只会落到插件自己的目录里。
pub fn read_ui_template(
    root: &Path,
    id: &str,
    rel: &str,
) -> Result<serde_json::Value, InstallError> {
    let path = root.join(id).join(sanitize(rel));
    let text = std::fs::read_to_string(&path).map_err(|e| {
        InstallError::new(
            404,
            format!("ui descriptor not readable ({}): {e}", path.display()),
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| InstallError::new(422, format!("ui descriptor is not valid JSON: {e}")))?;
    validate_ui_template(id, &value)?;
    Ok(value)
}

/// 校验模板形状（§3.3 最小集 + 两条安全约束）。
///
/// 1. `layout` 必须命中 [`UI_LAYOUTS`]；2. 组件 `type` 必须命中 [`UI_COMPONENT_TYPES`]；
/// 3. 任何 `path` 字段（`dataSource.path` / `actions[].path` / 任意嵌套）都必须以
///    `/api/plugin/<id>/` 开头 —— 插件不许把宿主变成任意 URL 的代理。
pub fn validate_ui_template(id: &str, v: &serde_json::Value) -> Result<(), InstallError> {
    let obj = v
        .as_object()
        .ok_or_else(|| InstallError::new(422, "ui template must be a JSON object"))?;
    let layout = obj
        .get("layout")
        .and_then(|x| x.as_str())
        .ok_or_else(|| InstallError::new(422, "ui template requires a string `layout`"))?;
    if !UI_LAYOUTS.contains(&layout) {
        return Err(InstallError::new(
            422,
            format!(
                "unsupported layout `{layout}` (allowed: {})",
                UI_LAYOUTS.join(" / ")
            ),
        ));
    }
    let prefix = format!("/api/plugin/{id}/");
    let mut paths: Vec<String> = Vec::new();
    walk_ui(&prefix, v, &mut paths)?;
    // `dataSource` 存在时至少要有一条可读路径，否则页面永远是空态却看不出为什么。
    if obj.contains_key("dataSource") && paths.is_empty() {
        return Err(InstallError::new(
            422,
            "ui template declares dataSource but no `/api/plugin/<id>/` path",
        ));
    }
    Ok(())
}

/// 递归走模板：`path` 必须在插件命名空间内，`type` 必须命中白名单，
/// 脚本类键（`js` / `script` / `eval`）一律拒收。
fn walk_ui(
    prefix: &str,
    v: &serde_json::Value,
    paths: &mut Vec<String>,
) -> Result<(), InstallError> {
    match v {
        serde_json::Value::Object(map) => {
            for (k, child) in map {
                if k == "js" || k == "script" || k == "eval" {
                    return Err(InstallError::new(
                        422,
                        format!("`{k}` is not allowed: templates are declarative only"),
                    ));
                }
                if k == "path" {
                    if let Some(s) = child.as_str() {
                        if !s.starts_with(prefix) {
                            return Err(InstallError::new(
                                422,
                                format!(
                                    "path `{s}` is outside `{prefix}` (host never proxies arbitrary URLs)"
                                ),
                            ));
                        }
                        paths.push(s.to_string());
                    }
                }
                if k == "type" {
                    if let Some(t) = child.as_str() {
                        if !UI_COMPONENT_TYPES.contains(&t) {
                            return Err(InstallError::new(
                                422,
                                format!(
                                    "component type `{t}` is not whitelisted (allowed: {})",
                                    UI_COMPONENT_TYPES.join(" / ")
                                ),
                            ));
                        }
                    }
                }
                walk_ui(prefix, child, paths)?;
            }
        }
        serde_json::Value::Array(items) => {
            for it in items {
                walk_ui(prefix, it, paths)?;
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use zip::write::FileOptions;

    // BUG-1134 S0：版本门槛纯函数（反向证伪：高版本要拒绝、低版本要放行、
    // 缺省视为无要求、非法版本保守拒绝）。
    #[test]
    fn version_at_least_basic_cases() {
        assert_eq!(version_at_least("1.2.3", "1.2.3"), Some(true));
        assert_eq!(version_at_least("1.2.4", "1.2.3"), Some(true));
        assert_eq!(version_at_least("1.3.0", "1.2.9"), Some(true));
        assert_eq!(version_at_least("2.0.0", "1.99.99"), Some(true));
        assert_eq!(version_at_least("1.2.3", "1.2.4"), Some(false));
        assert_eq!(version_at_least("1.2", "1.2.0"), Some(true));
        assert_eq!(version_at_least("garbage", "1.0.0"), None);
    }

    #[test]
    // BUG-1134 S1：通用能力消费层。构造真实目录，验证 provides 过滤 / enabled 过滤 /
    // 命名空间 / 未知能力 / 坏 JSON 跳过。
    #[test]
    fn capabilities_consumes_by_capability_name_not_plugin_name() {
        let nano = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "ohplug_cap_test_{}_{}",
            std::process::id(),
            nano
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("cdn-a/capabilities")).unwrap();
        fs::create_dir_all(dir.join("cdn-b/capabilities")).unwrap();
        fs::create_dir_all(dir.join("other/capabilities")).unwrap();
        // cdn-a：enabled + provides resolver，合法 sources
        fs::write(dir.join("cdn-a/capabilities/resolver.json"),
            r#"{"version":1,"sources":[{"id":"fast","prefix":"https://a"}]}"#).unwrap();
        // cdn-b：enabled + provides resolver，但 JSON 坏 → 跳过
        fs::write(dir.join("cdn-b/capabilities/resolver.json"), "{bad json").unwrap();
        // other：provides 不含 resolver → 不参与
        fs::write(dir.join("other/capabilities/resolver.json"),
            r#"{"version":1,"sources":[{"id":"x"}]}"#).unwrap();
        // 写注册表：cdn-a/cdn-b enabled，other enabled 但 provides 不含
        let toml = r#"
[[plugins]]
id = "cdn-a"
label = "A"
version = "1"
kind = "library"
provides = ["resolver"]
enabled = true
installed_at = 1

[[plugins]]
id = "cdn-b"
label = "B"
version = "1"
kind = "library"
provides = ["resolver"]
enabled = true
installed_at = 1

[[plugins]]
id = "other"
label = "O"
version = "1"
kind = "library"
provides = ["tasks"]
enabled = true
installed_at = 1
"#;
        fs::write(dir.join("plugins.toml"), toml).unwrap();

        let reg = PluginRegistry::open(&dir);
        let caps = reg.capabilities("resolver");
        assert_eq!(caps.len(), 1, "只有 cdn-a 贡献合法 resolver");
        assert_eq!(caps[0].plugin_id, "cdn-a");
        let sid = caps[0].data["sources"][0]["id"].as_str().unwrap();
        assert_eq!(sid, "cdn-a:fast", "source id 必须加命名空间");
        assert_eq!(caps[0].data["sources"][0]["pluginId"].as_str().unwrap(), "cdn-a");
        assert!(reg.capabilities("nonexistent").is_empty(), "未知能力返回空");
        assert!(reg.capabilities("../evil").is_empty(), "路径穿越被拒");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ui_pages_are_declared_not_scanned_bug1142() {
        let m: PluginManifest = toml::from_str(r#"
id = "tg-ref"
label = "TG ref"
version = "0.2.0"
kind = "service"
ui = "ui/list.json"

[[ui_page]]
id = "messages"
label = "频道内容"
path = "ui/messages.json"
"#).unwrap();
        assert_eq!(m.ui_pages.len(), 1);
        assert_eq!(m.ui_pages[0].id, "messages");
        assert_eq!(m.ui_pages[0].path, "ui/messages.json");
        // 旧插件包没有 [[ui_page]] 时为空（P3 零回归）。
        let old: PluginManifest = toml::from_str(r#"
id = "p"
label = "P"
"#).unwrap();
        assert!(old.ui_pages.is_empty());
    }

    #[test]
    fn min_hub_version_guard() {
        let mk = |minv: Option<&str>| PluginManifest {
            id: "p".into(),
            label: "P".into(),
            version: "1".into(),
            kind: "library".into(),
            provides: vec![],
            entry: None,
            ui: None,
            service: None,
            proxy_support: ProxySupport::None,
            min_hub_version: minv.map(str::to_string),
            ui_pages: vec![],
        };
        assert!(check_min_hub_version(&mk(None)).is_ok());
        assert!(check_min_hub_version(&mk(Some("0.0.1"))).is_ok());
        assert!(check_min_hub_version(&mk(Some("999.0.0"))).is_err());
        assert!(check_min_hub_version(&mk(Some("bad"))).is_err());
    }

    /// 造一个合法的 `.ohplug` 包（zip 内含 `plugin.toml` + 一个 bin 文件）。
    fn make_pkg(dir: &Path, id: &str) -> PathBuf {
        make_pkg_with(
            dir,
            id,
            &format!("id = \"{id}\"\nlabel = \"Test {id}\"\nversion = \"1.0\"\nkind = \"library\"\n"),
        )
    }

    /// 同上，但 `plugin.toml` 内容由调用方给（BUG-855 校验用）。
    fn make_pkg_with(dir: &Path, id: &str, manifest: &str) -> PathBuf {
        let pkg = dir.join(format!("{id}.ohplug"));
        let f = fs::File::create(&pkg).unwrap();
        let mut zip = zip::ZipWriter::new(f);
        let opts = FileOptions::default();
        zip.start_file("plugin.toml", opts).unwrap();
        zip.write_all(manifest.as_bytes()).unwrap();
        zip.start_file("bin/run", opts).unwrap();
        zip.write_all(b"x").unwrap();
        zip.finish().unwrap();
        pkg
    }

    /// 安装：默认 disabled + 注册表落盘 + 目录落盘 + 不扫盘（删目录保留 toml 仍可见）+ 卸载双清。
    #[test]
    fn install_defaults_disabled_and_persists() {
        let tmp = std::env::temp_dir().join(format!("ohplug_t1_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let pkg = make_pkg(&tmp, "demo");
        let root = tmp.join("plugins");
        let mut reg = PluginRegistry::open(&root);
        let entry = reg.install(&pkg, None).unwrap();
        assert_eq!(entry.manifest.id, "demo");
        assert!(!entry.enabled, "装上默认必须 disabled");
        assert!(root.join("plugins.toml").exists(), "注册表必须落盘");
        let reread = PluginRegistry::open(&root);
        assert!(reread.find("demo").is_some(), "注册表项应可见");
        assert!(root.join("demo/bin/run").exists(), "包内容应解压到 root/<id>/");

        // 不扫盘：删目录、保留 toml，open 仍应看到该项（唯一真相源是 toml）。
        fs::remove_dir_all(root.join("demo")).unwrap();
        let reread2 = PluginRegistry::open(&root);
        assert!(reread2.find("demo").is_some(), "不扫盘：删目录不应让项消失");

        // 卸载双清：目录与注册表都没了。
        let mut reg2 = PluginRegistry::open(&root);
        reg2.uninstall("demo").unwrap();
        assert!(!root.join("demo").exists(), "卸载必须清目录");
        let reread3 = PluginRegistry::open(&root);
        assert!(reread3.find("demo").is_none(), "卸载必须从注册表移除");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// sha256 不匹配必须 422，且不写任何东西。
    #[test]
    fn sha256_mismatch_is_422() {
        let tmp = std::env::temp_dir().join(format!("ohplug_t2_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let pkg = make_pkg(&tmp, "demo2");
        let root = tmp.join("plugins");
        let mut reg = PluginRegistry::open(&root);
        let r = reg.install(&pkg, Some("deadbeef"));
        assert!(r.is_err());
        assert_eq!(r.err().unwrap().code, 422);
        assert!(!root.join("demo2").exists(), "校验失败不应解压");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// 远程 URL 必须拒收（BUG-801 裁定③）。
    #[test]
    fn remote_url_is_rejected() {
        let tmp = std::env::temp_dir().join(format!("ohplug_t3_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let root = tmp.join("plugins");
        let mut reg = PluginRegistry::open(&root);
        let r = reg.install(Path::new("https://example.com/x.ohplug"), None);
        assert!(r.is_err());
        assert_eq!(r.err().unwrap().code, 422);
        let _ = fs::remove_dir_all(&tmp);
    }

    /// zip slip：含 `../` 的恶意条目不得逃出 dest（sanitize 层化解）。
    #[test]
    fn zip_slip_cannot_escape_dest() {
        let tmp = std::env::temp_dir().join(format!("ohplug_t4_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let pkg = tmp.join("evil.ohplug");
        let f = fs::File::create(&pkg).unwrap();
        let mut zip = zip::ZipWriter::new(f);
        let opts = FileOptions::default();
        zip.start_file("plugin.toml", opts).unwrap();
        zip.write_all(b"id = \"evil\"\nlabel = \"E\"\n").unwrap();
        zip.start_file("../escape.txt", opts).unwrap();
        zip.write_all(b"pwned").unwrap();
        zip.finish().unwrap();
        let root = tmp.join("plugins");
        let mut reg = PluginRegistry::open(&root);
        let r = reg.install(&pkg, None);
        assert!(r.is_ok(), "sanitize 应化解 ../ ，install 安全成功");
        assert!(
            !tmp.join("escape.txt").exists(),
            "zip slip 文件不得逃出 dest 到 tmp 根"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    /// 重装幂等：不报错、注册表不重复。
    #[test]
    fn reinstall_is_idempotent() {
        let tmp = std::env::temp_dir().join(format!("ohplug_t5_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let pkg = make_pkg(&tmp, "demo5");
        let root = tmp.join("plugins");
        let mut reg = PluginRegistry::open(&root);
        reg.install(&pkg, None).unwrap();
        reg.install(&pkg, None).unwrap();
        let reread = PluginRegistry::open(&root);
        let cnt = reread
            .entries()
            .iter()
            .filter(|e| e.manifest.id == "demo5")
            .count();
        assert_eq!(cnt, 1, "重装应幂等，不重复注册");
        let _ = fs::remove_dir_all(&tmp);
    }

    // ---- 声明式前端模板（BUG-848）----

    /// 合法模板：四布局之一 + 白名单类型 + 路径在插件命名空间内 ⇒ 通过。
    #[test]
    fn ui_template_valid_table_passes_bug848() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"id":"main","title":"Tasks","layout":"table",
                "dataSource":{"path":"/api/plugin/demo/tasks","pagination":true},
                "columns":[{"key":"name","label":"名称","type":"text"},
                           {"key":"status","label":"状态","type":"badge"}],
                "actions":[{"id":"retry","label":"重试","method":"POST",
                            "path":"/api/plugin/demo/control"}]}"#,
        )
        .unwrap();
        assert!(validate_ui_template("demo", &v).is_ok());
    }

    /// 全部内置布局都要能通过 —— 否则「内置布局渲染器」只成了一个（第1点新增 card）。
    #[test]
    fn ui_template_accepts_all_four_layouts_bug848() {
        for layout in UI_LAYOUTS {
            let v = serde_json::json!({"id":"p","title":"t","layout":layout});
            assert!(
                validate_ui_template("demo", &v).is_ok(),
                "layout `{layout}` 应被接受"
            );
        }
    }

    /// 反向证伪①：布局不在四布局内 ⇒ 422。
    #[test]
    fn ui_template_rejects_unknown_layout_bug848() {
        let v = serde_json::json!({"id":"p","layout":"iframe"});
        let e = validate_ui_template("demo", &v).unwrap_err();
        assert_eq!(e.code, 422);
        assert!(e.message.contains("unsupported layout"), "{}", e.message);
    }

    /// 反向证伪②：`path` 越出 `/api/plugin/<id>/` ⇒ 422（宿主不当任意 URL 代理）。
    #[test]
    fn ui_template_rejects_foreign_path_bug848() {
        let v = serde_json::json!({
            "id":"p","layout":"table",
            "dataSource":{"path":"https://example.com/steal"}
        });
        let e = validate_ui_template("demo", &v).unwrap_err();
        assert_eq!(e.code, 422);
        assert!(e.message.contains("/api/plugin/demo/"), "{}", e.message);
    }

    /// 反向证伪③：组件类型不在白名单 ⇒ 422。
    #[test]
    fn ui_template_rejects_non_whitelisted_component_bug848() {
        let v = serde_json::json!({
            "id":"p","layout":"table",
            "columns":[{"key":"x","label":"X","type":"iframe"}]
        });
        let e = validate_ui_template("demo", &v).unwrap_err();
        assert!(e.message.contains("not whitelisted"), "{}", e.message);
    }

    /// 反向证伪④：模板里塞脚本键 ⇒ 422（声明式，不接受可执行 JS）。
    #[test]
    fn ui_template_rejects_inline_script_bug848() {
        let v = serde_json::json!({
            "id":"p","layout":"dashboard","dataSource":{"path":"/api/plugin/demo/s"},
            "script":"fetch('/etc/passwd')"
        });
        let e = validate_ui_template("demo", &v).unwrap_err();
        assert!(e.message.contains("declarative only"), "{}", e.message);
    }

    /// 读盘：`ui = "../../escape.json"` 被 sanitize 拉回插件目录（不得读包外文件）。
    #[test]
    fn read_ui_template_stays_inside_plugin_dir_bug848() {
        let tmp = std::env::temp_dir().join(format!("ohplug_ui_{}", now_secs()));
        let root = tmp.join("plugins");
        fs::create_dir_all(root.join("demo")).unwrap();
        // 包外放一个合法的「外部」文件：若发生穿越就会被读到。
        fs::write(
            tmp.join("escape.json"),
            br#"{"id":"p","layout":"table","dataSource":{"path":"/api/plugin/demo/x"}}"#,
        )
        .unwrap();
        let e = read_ui_template(&root, "demo", "../../escape.json").unwrap_err();
        assert_eq!(e.code, 404, "净化后路径必须落在插件目录内：{}", e.message);
        // 正常路径可读。
        fs::write(
            root.join("demo").join("main.json"),
            br#"{"id":"p","layout":"detail","dataSource":{"path":"/api/plugin/demo/x"}}"#,
        )
        .unwrap();
        assert!(read_ui_template(&root, "demo", "main.json").is_ok());
        let _ = fs::remove_dir_all(&tmp);
    }

    /// BUG-856：注册表解析失败必须被**报告**，不能静默成空表。
    #[test]
    fn broken_registry_reports_load_error_bug856() {
        let tmp = std::env::temp_dir().join(format!("ohplug_broken_{}", now_secs()));
        let root = tmp.join("plugins");
        fs::create_dir_all(&root).unwrap();
        // 同一键既是数组又是表数组 —— TOML 非法（真机撞到过的形态）
        fs::write(
            root.join("plugins.toml"),
            "plugins = []

[[plugins]]
id = \"x\"
label = \"X\"
",
        )
        .unwrap();
        let reg = PluginRegistry::open(&root);
        assert!(reg.entries().is_empty(), "解析失败时条目不成立");
        let err = reg.load_error().expect("必须报告解析失败");
        assert!(err.contains("parse plugin registry"), "{err}");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// BUG-856 反向：注册表**不存在**是首次冷启动的常态，不得报错。
    #[test]
    fn missing_registry_is_not_an_error_bug856() {
        let tmp = std::env::temp_dir().join(format!("ohplug_absent_{}", now_secs()));
        let root = tmp.join("plugins");
        let reg = PluginRegistry::open(&root);
        assert!(reg.load_error().is_none(), "文件不存在 != 读不出来");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// BUG-856 反向：写成功后错误态必须清空（否则界面永久红字）。
    #[test]
    fn save_clears_load_error_bug856() {
        let tmp = std::env::temp_dir().join(format!("ohplug_heal_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let root = tmp.join("plugins");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("plugins.toml"), "plugins = 1
").unwrap();
        let mut reg = PluginRegistry::open(&root);
        assert!(reg.load_error().is_some());
        let pkg = make_pkg(&tmp, "heal");
        reg.install(&pkg, None).expect("重写注册表应成功并覆盖坏文件");
        assert!(reg.load_error().is_none(), "写成功后错误态必须清空");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// BUG-855：`[service] base_url` 只接受无路径的 http 回环地址。
    ///
    /// 这条契约是代理能存在的前提：daemon 是本地编排进程，代理到外网等于在
    /// 一个只该做本地服务的端口上开了 SSRF 面（与 BUG-801 裁定③同族）。
    #[test]
    fn service_base_url_accepts_loopback_only_bug855() {
        for ok in [
            "http://127.0.0.1:19801",
            "http://localhost:19801",
            "http://127.0.0.1:19801/", // 尾斜杠会被裁掉
            "http://[::1]:19801",
            "http://127.0.0.1", // 省略端口 = 80，合法
        ] {
            assert!(
                validate_service_base_url(ok).is_ok(),
                "应接受回环地址：{ok} ⇒ {:?}",
                validate_service_base_url(ok)
            );
        }
        assert_eq!(
            validate_service_base_url("http://127.0.0.1:19801/").unwrap(),
            "http://127.0.0.1:19801"
        );

        // 每一条都必须给出「为什么不行」，不能只说 no。
        for (bad, want) in [
            ("https://127.0.0.1:19801", "plain http"),
            ("http://192.168.1.10:19801", "loopback"),
            ("http://example.com", "loopback"),
            ("http://127.0.0.1:19801/api", "path/query/fragment"),
            ("http://127.0.0.1:19801?x=1", "path/query/fragment"),
            ("http://user:pw@127.0.0.1:19801", "userinfo"),
            ("http://127.0.0.1:0", "1-65535"),
            ("http://127.0.0.1:70000", "1-65535"),
            ("", "empty"),
        ] {
            let err = validate_service_base_url(bad).expect_err(&format!("必须拒收：{bad}"));
            assert!(err.contains(want), "`{bad}` 的原因应含 `{want}`，实得 `{err}`");
        }
    }

    /// BUG-855：装包时就把非回环 / 越界超时挡在门外（422 带原因）。
    #[test]
    fn install_rejects_foreign_service_endpoint_bug855() {
        let tmp = std::env::temp_dir().join(format!("ohplug_svc_{}", now_secs()));
        fs::create_dir_all(&tmp).unwrap();
        let root = tmp.join("plugins");
        fs::create_dir_all(&root).unwrap();
        let pkg = make_pkg(&tmp, "svc");
        let mut reg = PluginRegistry::open(&root);
        // 先正常装一次，拿到可用的夹具形态
        reg.install(&pkg, None).expect("基线安装应成功");

        // 直接改注册表里的 service 再走一次安装不成立（install 读的是包内清单），
        // 所以这里改包内 plugin.toml 后重打包验证「装包即拦」。
        let bad_pkg = make_pkg_with(
            &tmp,
            "svcbad",
            "id = \"svcbad\"
label = \"SvcBad\"
kind = \"service\"
[service]
base_url = \"http://10.0.0.5:19801\"
",
        );
        let err = reg.install(&bad_pkg, None).expect_err("非回环必须拒收");
        assert_eq!(err.code, 422, "{err:?}");
        assert!(err.message.contains("loopback"), "{}", err.message);
        let _ = fs::remove_dir_all(&tmp);
    }

    /// BUG-907：插件清单的 `proxy_support` 缺省为 `none`，且三态可解析、可序列化。
    #[test]
    fn plugin_manifest_proxy_support_defaults_and_parses_bug907() {
        // 缺省：旧 `.ohplug` 无该字段 ⇒ none（UI 据此隐藏代理开关）。
        let m: PluginManifest = toml::from_str("id = \"x\"\nlabel = \"X\"\n").unwrap();
        assert_eq!(m.proxy_support, ProxySupport::None, "缺省必须 none");
        assert!(!m.proxy_supported(), "none 必须不支持代理");

        // 三态解析。
        for (raw, want) in [
            ("none", ProxySupport::None),
            ("optional", ProxySupport::Optional),
            ("required", ProxySupport::Required),
        ] {
            let m: PluginManifest =
                toml::from_str(&format!("id=\"x\"\nlabel=\"X\"\nproxy_support=\"{raw}\"\n")).unwrap();
            assert_eq!(m.proxy_support, want, "proxy_support={raw}");
        }
        // 序列化到 JSON 必须是小写串（前端契约）。
        let v = serde_json::json!({ "proxy_support": ProxySupport::Optional });
        assert_eq!(v["proxy_support"], "optional");

        // 非法值应拒（不让错误状态沉默通过）。
        let bad = toml::from_str::<PluginManifest>(
            "id=\"x\"\nlabel=\"X\"\nproxy_support=\"maybe\"\n",
        );
        assert!(bad.is_err(), "非法 proxy_support 必须解析失败");
    }

    /// BUG-1250：随包注册脚本产出的 [[plugins]] + [plugins.service] 必须能被
    /// 宿主真实注册表读出 provides / enabled / base_url，否则插件永远不被拾取。
    #[test]
    fn watermark_plugin_registry_entry_is_readable_bug1250() {
        let dir = std::env::temp_dir().join(format!("orig-hub-reg-1250-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("plugins.toml"),
            "[[plugins]]\nid = \"watermark-detect\"\nlabel = \"WM\"\nversion = \"1\"\n\
             kind = \"service\"\nprovides = [\"watermark-detect\"]\n\
             entry = \"orig-watermark-detect.exe\"\nenabled = true\ninstalled_at = 0\n\
             [plugins.service]\nbase_url = \"http://127.0.0.1:19832\"\ntimeout_ms = 120000\n",
        )
        .unwrap();
        let reg = PluginRegistry::open(&dir);
        let entry = reg
            .entries()
            .iter()
            .find(|e| e.manifest.provides.iter().any(|p| p == "watermark-detect"))
            .expect("watermark-detect must be picked by provides");
        assert!(entry.enabled, "随包注册必须 enabled=true");
        assert_eq!(entry.manifest.kind, "service");
        let svc = entry.manifest.service.as_ref().expect("[plugins.service] must parse");
        assert_eq!(svc.base_url, "http://127.0.0.1:19832");
        assert_eq!(svc.timeout_ms, 120000);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
