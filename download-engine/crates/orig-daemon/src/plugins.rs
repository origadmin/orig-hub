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
    /// 数据供给声明（`provides ⊆ {tasks, health, control, resolver}`）。
    #[serde(default)]
    pub provides: Vec<String>,
    /// 入口（exe / 脚本），声明式模板渲染用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    /// 设置 UI 描述符路径。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui: Option<String>,
}

fn default_kind() -> String {
    "library".to_string()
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

/// 模板里允许出现的四个内置布局（§3.3「四个内置布局渲染器」）。
pub const UI_LAYOUTS: [&str; 4] = ["table", "detail", "form", "dashboard"];

/// 组件白名单（§3.3 末条）：超出白名单的展示需求走 `markdown` / `code` 兜底，
/// **不接受可执行 JS** —— 这里只校验类型名，宿主按类型映射到既有组件，
/// 于是「插件塞一段脚本」在数据层就不可能表达出来。
pub const UI_COMPONENT_TYPES: [&str; 15] = [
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

    /// 造一个合法的 `.ohplug` 包（zip 内含 `plugin.toml` + 一个 bin 文件）。
    fn make_pkg(dir: &Path, id: &str) -> PathBuf {
        let pkg = dir.join(format!("{id}.ohplug"));
        let f = fs::File::create(&pkg).unwrap();
        let mut zip = zip::ZipWriter::new(f);
        let opts = FileOptions::default();
        zip.start_file("plugin.toml", opts).unwrap();
        zip.write_all(
            format!("id = \"{id}\"\nlabel = \"Test {id}\"\nversion = \"1.0\"\nkind = \"library\"\n").as_bytes(),
        )
        .unwrap();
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

    /// 四布局都要能通过 —— 否则「四个内置布局渲染器」只成了一个。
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
}
