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
}

impl PluginRegistry {
    /// 打开（不存在则空表）。只读 `plugins.toml`；磁盘上没有就返回空表。
    pub fn open(root: &Path) -> Self {
        let path = root.join("plugins.toml");
        let entries = if path.exists() {
            match std::fs::read_to_string(&path) {
                Ok(s) => toml::from_str::<TomlRegistry>(&s)
                    .map(|r| r.plugins)
                    .unwrap_or_default(),
                Err(_) => Vec::new(),
            }
        } else {
            Vec::new()
        };
        Self {
            root: root.to_path_buf(),
            entries,
        }
    }

    pub fn entries(&self) -> &[RegistryEntry] {
        &self.entries
    }

    pub fn find(&self, id: &str) -> Option<&RegistryEntry> {
        self.entries.iter().find(|e| e.manifest.id == id)
    }

    fn save(&self) -> Result<(), InstallError> {
        std::fs::create_dir_all(&self.root)
            .map_err(|e| InstallError::new(500, format!("create plugins dir: {e}")))?;
        let toml = TomlRegistry {
            plugins: self.entries.clone(),
        };
        let s = toml::to_string_pretty(&toml)
            .map_err(|e| InstallError::new(500, format!("serialize registry: {e}")))?;
        std::fs::write(self.root.join("plugins.toml"), s)
            .map_err(|e| InstallError::new(500, format!("write registry: {e}")))?;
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
}
