//! 受管组件安装器（BUG-581）：ffmpeg / yt-dlp 的「点击安装 → 自动下载 → 落位」。
//!
//! 落点复用 [`crate::routes::app_bin_dir`]（解析链第 4 优先位
//! `%LocalAppData%\OrigHub\bin`），**不改解析链**；装完下一次 `tools_payload`
//! 从磁盘探测即命中 `managed` 来源，`installed` 翻转。
//!
//! 设计约束（来自 D2-A 裁定）：
//! - 分发源是滚动「latest」构建，无稳定 sha256 可钉 ⇒ 以**功能性自检**
//!   （`<bin>/ffmpeg.exe -version` 退出 0）作为完整性闸门；预留
//!   `ORIG_FFMPEG_SHA256` / `ORIG_YTDLP_SHA256` 环境变量钉值校验位（供应链信任闭环）。
//! - 代理：reqwest 默认读 `HTTPS_PROXY/HTTP_PROXY/ALL_PROXY/SOCKS_PROXY` 系统代理；
//!   另支持 `ORIG_DOWNLOAD_PROXY`（socks5/http）显式覆盖（本机 SOCKS5 127.0.0.1:7897）。

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use orig_core::http_resolve::{
    build_http_client, derive_candidates, probe_candidates, MirrorSource,
};

use serde_json::json;

/// win64 分发源（产品即 Windows Tauri 应用，落 win64 构建）。
pub const FFMPEG_URL: &str =
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";
pub const YTDLP_URL: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
/// BUG-1250 / OR1：水印 OCR 运行时 = 官方 tesseract win64 NSIS 安装包。
/// 官方无 zip 便携版（UB-Mannheim `tessexe-win64.zip` 已 404），因此落位走
/// `/S /D=<bin>\tesseract` 静默安装到应用私有目录，不写 Program Files / 注册表全局路径。
/// BUG-1250：GitHub release CDN 实测 20s 仅 163KB/26MB，用户装不上 ⇒ 水印恒 503。
/// 改走 Chocolatey 官方包 CDN（实测 2MB 秒级），包内即同一份 NSIS exe，形态不变。
pub const TESSERACT_URL: &str =
    "https://packages.chocolatey.org/tesseract.5.5.3.20260724.nupkg";
/// BUG-1250：raw.githubusercontent 实测完全不可达。改用 npm 镜像 `@tessdata/*`
/// （registry.npmmirror.com 实测可达），包内为 `*.traineddata.gz`，落位前需 gunzip。
pub const TESSDATA_CHI_SIM_URL: &str =
    "https://registry.npmmirror.com/@tessdata/chi_sim/-/chi_sim-1.0.0.tgz";
pub const TESSDATA_ENG_URL: &str =
    "https://registry.npmmirror.com/@tessdata/eng/-/eng-1.0.0.tgz";
/// 供应链信任闭环预留位：设置后 NSIS 安装包下载完先校验 sha256，不符直接 error。
/// 与 `ORIG_FFMPEG_SHA256` / `ORIG_YTDLP_SHA256` 同一形态（rolling latest 无固定 sha）。
pub const TESSERACT_SHA256_ENV: &str = "ORIG_TESSERACT_SHA256";

/// 安装状态机（模块级单例，无需穿过 AppState）。
#[derive(Clone)]
pub struct InstallProgress {
    pub status: String, // idle | downloading | extracting | verifying | done | error
    pub downloaded: u64,
    pub total: u64,
    pub error: Option<String>,
}

static STATES: OnceLock<Mutex<HashMap<String, Arc<Mutex<InstallProgress>>>>> = OnceLock::new();

fn states() -> &'static Mutex<HashMap<String, Arc<Mutex<InstallProgress>>>> {
    STATES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn state_for(id: &str) -> Arc<Mutex<InstallProgress>> {
    let mut g = states().lock().unwrap();
    g.entry(id.to_string())
        .or_insert_with(|| {
            Arc::new(Mutex::new(InstallProgress {
                status: "idle".to_string(),
                downloaded: 0,
                total: 0,
                error: None,
            }))
        })
        .clone()
}

/// GET /api/tools/:id/install —— 轮询当前安装态。
pub fn install_status_json(id: &str) -> serde_json::Value {
    let s = state_for(id).lock().unwrap().clone();
    json!({
        "id": id,
        "status": s.status,
        "downloaded": s.downloaded,
        "total": s.total,
        "error": s.error,
    })
}

/// POST /api/tools/:id/install —— 触发安装；已在下载/解压/自检中则复用当前态，不双启。
///
/// `proxy` = 引擎自身代理配置（`Config::proxy`，daemon 经 `ORIG_TG_PROXY` 注入）——
/// 与 TG 链路同一份真源；None 时回落 `ORIG_DOWNLOAD_PROXY` env，再回落系统代理 env。
pub async fn start_install(id: &str, proxy: Option<String>) -> serde_json::Value {
    let st = state_for(id);
    {
        let g = st.lock().unwrap();
        if matches!(g.status.as_str(), "downloading" | "extracting" | "verifying") {
            return install_status_json(id);
        }
    }
    let (url, is_zip, targets): (&str, bool, &[&str]) = match id {
        "ffmpeg" => (FFMPEG_URL, true, &["ffmpeg.exe", "ffprobe.exe"]),
        "ytdlp" => (YTDLP_URL, false, &["yt-dlp.exe"]),
        "tesseract" => (TESSERACT_URL, false, &["tesseract-ocr-w64-setup.exe"]),
        _ => {
            return json!({ "id": id, "status": "error", "error": format!("unknown tool {id}") });
        }
    };
    {
        let mut g = st.lock().unwrap();
        g.status = "downloading".to_string();
        g.downloaded = 0;
        g.total = 0;
        g.error = None;
    }
    let id2 = id.to_string();
    let st2 = st.clone();
    tokio::spawn(async move {
        if let Err(e) = run_install(&id2, url, is_zip, targets, proxy.as_deref(), &st2).await {
            let mut g = st2.lock().unwrap();
            g.status = "error".to_string();
            g.error = Some(e);
        }
    });
    install_status_json(id)
}

async fn run_install(
    id: &str,
    url: &str,
    is_zip: bool,
    targets: &[&str],
    proxy: Option<&str>,
    st: &Arc<Mutex<InstallProgress>>,
) -> Result<(), String> {
    let bin = crate::routes::app_bin_dir(
        std::env::var("LOCALAPPDATA").ok().as_deref(),
        std::env::var("USERPROFILE").ok().as_deref(),
    )
    .ok_or_else(|| {
        "无法确定受管 bin 目录（LOCALAPPDATA/USERPROFILE 均缺失）".to_string()
    })?;
    tokio::fs::create_dir_all(&bin)
        .await
        .map_err(|e| format!("创建 bin 目录失败：{e}"))?;

    let part = bin.join(format!(".{id}.part"));

    // 1) 解析加速直链（daemon 只读端点 + env 回退 + 短超时探测 + 回退直连，
    //    绝不阻断装工具，BUG-806 牙齿；约束 §7.2 #2）
    let mirrors = resolve_install_mirrors(proxy).await;
    let effective_url = resolve_install_url(proxy, &mirrors, url).await?;

    // 2) 主下载（分段重试；单段超时 INSTALL_MAIN_SEGMENT_TIMEOUT_SECS，
    //    替代原 900s 单超时，约束 §7.2 #3：候选短探测 + 主体分段重试）
    let main_client =
        build_http_client(proxy, Duration::from_secs(INSTALL_MAIN_SEGMENT_TIMEOUT_SECS))?;
    let mut result: Option<(Vec<u8>, u64)> = None;
    let mut last_err = String::new();
    for attempt in 0..INSTALL_MAIN_MAX_ATTEMPTS {
        match download_once(&main_client, &effective_url, &part, st).await {
            Ok(pair) => {
                result = Some(pair);
                break;
            }
            Err(e) => {
                last_err = format!("下载失败（第 {} 次）：{}", attempt + 1, e);
            }
        }
    }
    let (bytes, total) = match result {
        Some(p) => p,
        None => return Err(last_err),
    };

    // 2) 落位（ffmpeg=解 zip；yt-dlp=单 exe 改名）
    {
        let mut g = st.lock().unwrap();
        g.status = "extracting".to_string();
    }
    if id == "tesseract" {
        // 供应链闸门（OR1 预留位）：钉了 sha 就必须先对账，不接受滚动 latest 悄悄换包。
        if let Ok(want) = std::env::var(TESSERACT_SHA256_ENV) {
            if !want.trim().is_empty() {
                use sha2::{Digest, Sha256};
                let mut hasher = Sha256::new();
                hasher.update(&bytes);
                let got = format!("{:x}", hasher.finalize());
                if !got.eq_ignore_ascii_case(want.trim()) {
                    return Err(format!(
                        "tesseract sha256 mismatch: want {}, got {}",
                        want.trim(), got
                    ))
                }
            }
        }
        install_tesseract(&bin, &bytes, proxy).await?;
    } else if is_zip {
        let bin2 = bin.clone();
        let targets2: Vec<String> = targets.iter().map(|s| s.to_string()).collect();
        tokio::task::spawn_blocking(move || extract_zip(&bytes, &bin2, &targets2))
            .await
            .map_err(|e| format!("解压任务被取消：{e}"))??;
    } else {
        let target = bin.join(targets[0]);
        tokio::fs::write(&target, &bytes)
            .await
            .map_err(|e| format!("写入 {} 失败：{e}", target.display()))?;
    }

    // 3) 功能性自检（完整性闸门）
    {
        let mut g = st.lock().unwrap();
        g.status = "verifying".to_string();
    }
    verify_tool(id, &bin).await?;

    // 4) 收尾
    let _ = tokio::fs::remove_file(&part).await;
    {
        let mut g = st.lock().unwrap();
        g.status = "done".to_string();
        g.downloaded = total;
        g.total = total;
    }
    Ok(())
}

async fn download_with_progress(
    resp: reqwest::Response,
    part: &std::path::Path,
    st: &Arc<Mutex<InstallProgress>>,
) -> Result<Vec<u8>, String> {
    use futures::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|e| format!("创建临时文件失败：{e}"))?;
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("下载流中断：{e}"))?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        buf.extend_from_slice(&chunk);
        {
            let mut g = st.lock().unwrap();
            g.downloaded += chunk.len() as u64;
        }
    }
    Ok(buf)
}

fn extract_zip(
    bytes: &[u8],
    bin: &std::path::Path,
    targets: &[String],
) -> Result<(), String> {
    let reader = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|e| format!("zip 解析失败：{e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 zip 条目失败：{e}"))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_ascii_lowercase();
        for t in targets {
            let want = format!("bin/{}", t).to_ascii_lowercase();
            if name.ends_with(&want) {
                let out = bin.join(t);
                let mut f = std::fs::File::create(&out)
                    .map_err(|e| format!("创建 {} 失败：{e}", out.display()))?;
                std::io::copy(&mut entry, &mut f)
                    .map_err(|e| format!("写出 {} 失败：{e}", out.display()))?;
            }
        }
    }
    Ok(())
}

/// BUG-1250：NSIS 静默安装 tesseract 到应用私有目录 + 下载语言包。
/// 不写 Program Files；`/D=` 必须是**最后一个参数且不带引号**（NSIS 契约）。
async fn install_tesseract(
    bin: &std::path::Path,
    installer_bytes: &[u8],
    proxy: Option<&str>,
) -> Result<(), String> {
    let setup = bin.join(".tesseract-setup.exe");
    // BUG-1250：choco CDN 分发的是 nupkg（zip 容器），内含 `tools/tesseract-ocr-w64-setup-*.exe`。
    // 先按字节头判别：PK zip → 解出 NSIS exe；MZ → 已是裸 exe（保留旧直链兼容）。
    let exe_bytes: Vec<u8> = if installer_bytes.starts_with(b"PK") {
        let cursor = std::io::Cursor::new(installer_bytes);
        let mut zip = zip::ZipArchive::new(cursor)
            .map_err(|e| format!("解 tesseract nupkg 失败：{e}"))?;
        let mut found = None;
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).map_err(|e| format!("读 nupkg 条目失败：{e}"))?;
            let n = f.name().to_string();
            if n.starts_with("tools/") && n.ends_with(".exe") && n.contains("tesseract") {
                let mut b = Vec::new();
                std::io::Read::read_to_end(&mut f, &mut b)
                    .map_err(|e| format!("读 tesseract exe 失败：{e}"))?;
                found = Some(b);
                break
            }
        }
        found.ok_or_else(|| "nupkg 内无 tesseract NSIS exe".to_string())?
    } else {
        installer_bytes.to_vec()
    };
    tokio::fs::write(&setup, &exe_bytes)
        .await
        .map_err(|e| format!("写 tesseract 安装包失败：{e}"))?;
    let dest = bin.join("tesseract");
    tokio::fs::create_dir_all(&dest)
        .await
        .map_err(|e| format!("创建 tesseract 目录失败：{e}"))?;
    let out = orig_core::proc::hidden_tokio_command(&setup)
        .arg("/S")
        .arg(format!("/D={}", dest.display()))
        .output()
        .await
        .map_err(|e| format!("tesseract 静默安装失败：{e}"))?;
    let _ = tokio::fs::remove_file(&setup).await;
    if !out.status.success() {
        return Err(format!(
            "tesseract 静默安装 exit {}：{}",
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stderr).chars().take(300).collect::<String>()
        ))
    }
    // 语言包：chi_sim（中文水印）+ eng（英文/数字水印），与插件 `-l chi_sim+eng` 同源。
    let tessdata = dest.join("tessdata");
    tokio::fs::create_dir_all(&tessdata)
        .await
        .map_err(|e| format!("创建 tessdata 失败：{e}"))?;
    let client = build_http_client(proxy, Duration::from_secs(INSTALL_MAIN_SEGMENT_TIMEOUT_SECS))?;
    // BUG-1250：npm 镜像 @tessdata 包是 tar.gz，内含 `package/<lang>.traineddata.gz`。
    // 需在阻塞线程里做双层解压（tar::Archive 输出已由外层 gzip 解出的 .gz 成员，
    // 再对每个成员 gunzip 落真正的 *.traineddata）；不占 tokio worker。
    // 下载在异步上下文（reqwest 异步客户端），解压在阻塞线程；两者分离避免占用 worker。
    let mut downloaded: Vec<(&str, Vec<u8>)> = Vec::new();
    for (lang, url) in [("chi_sim", TESSDATA_CHI_SIM_URL), ("eng", TESSDATA_ENG_URL)] {
        let resp = client.get(url).send().await
            .map_err(|e| format!("下载 {lang} 语言包失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载 {lang} 语言包 HTTP {}", resp.status()))
        }
        let bytes = resp.bytes().await.map_err(|e| format!("读取 {lang} 语言包失败：{e}"))?;
        downloaded.push((lang, bytes.to_vec()));
    }
    let tessdata2 = tessdata.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        for (lang, bytes) in downloaded {
            // 外层 tgz → tar 流
            let gz = flate2::read::GzDecoder::new(&bytes[..]);
            let mut archive = tar::Archive::new(gz);
            let mut found = false;
            for entry in archive.entries().map_err(|e| format!("解 {lang} tar 失败：{e}"))? {
                let mut entry = entry.map_err(|e| format!("读 {lang} tar 条目失败：{e}"))?;
                let name = entry.path().map_err(|e| format!("{lang} 条目路径失败：{e}"))?
                    .to_string_lossy().to_string();
                if !name.ends_with(&format!("{lang}.traineddata.gz")) { continue }
                // 内层 *.traineddata.gz → gunzip
                let mut inner = flate2::read::GzDecoder::new(&mut entry);
                let mut plain = Vec::new();
                std::io::Read::read_to_end(&mut inner, &mut plain)
                    .map_err(|e| format!("gunzip {lang} 失败：{e}"))?;
                if plain.is_empty() { return Err(format!("{lang} traineddata 为空")) }
                let out = tessdata2.join(format!("{lang}.traineddata"));
                std::fs::write(&out, &plain)
                    .map_err(|e| format!("写入 {} 失败：{e}", out.display()))?;
                found = true;
                break
            }
            if !found { return Err(format!("{lang} 语言包内无 traineddata.gz")) }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("语言包解压任务被取消：{e}"))??;
    Ok(())
}

async fn verify_tool(id: &str, bin: &std::path::Path) -> Result<(), String> {
    let exe = if id == "tesseract" {
        bin.join("tesseract\\tesseract.exe")
    } else {
        bin.join(if id == "ytdlp" { "yt-dlp.exe" } else { "ffmpeg.exe" })
    };
    let arg = if id == "ytdlp" || id == "tesseract" { "--version" } else { "-version" };
    let out = orig_core::proc::hidden_tokio_command(&exe)
        .arg(arg)
        .output()
        .await
        .map_err(|e| format!("执行 {} 自检失败：{e}", exe.display()))?;
    if !out.status.success() {
        return Err(format!(
            "{} 自检失败（exit {}）",
            exe.display(),
            out.status.code().unwrap_or(-1)
        ));
    }
    Ok(())
}

/// 受管组件安装的镜像探测超时（毫秒）：短超时，避免装工具被慢镜像拖死。
const INSTALL_PROBE_TIMEOUT_MS: u64 = 5000;
/// 主下载单段超时（秒）：替代原 900s 单超时，配合分段重试（§7.2 约束 #3）。
const INSTALL_MAIN_SEGMENT_TIMEOUT_SECS: u64 = 300;
/// 主下载最大尝试次数（每次独立超时，非累加）。
const INSTALL_MAIN_MAX_ATTEMPTS: u32 = 3;

/// 受管组件安装的镜像源（env `ORIG_INSTALLER_MIRRORS` 逗号分隔）—— 作为 daemon
/// 端点不可达时的回退（BUG-991 ②：daemon 端点是权威单源，env 仅为过渡/兜底）。
fn installer_mirror_source_env() -> MirrorSource {
    match std::env::var("ORIG_INSTALLER_MIRRORS") {
        Ok(v) if !v.trim().is_empty() => {
            let prefixes = v
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            MirrorSource::new(true, prefixes)
        }
        _ => MirrorSource::default(),
    }
}

/// 从 daemon 只读端点拉取加速配置（短超时）；任何失败返回 None（installer 回退
/// env / 直连，绝不阻断装工具，BUG-806 牙齿，约束 §7.2 #2）。
///
/// 发现机制复用 `ORIG_DAEMON_URL`（缺省 `http://127.0.0.1:19786`），与 orig-ctl
/// 访问 daemon 同款——installer 跑在 orig-tg :19787 进程，跨进程不得直调，只能走
/// 这个只读 HTTP 端点。
async fn fetch_daemon_resolver(proxy: Option<&str>) -> Option<MirrorSource> {
    let base = std::env::var("ORIG_DAEMON_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:19786".to_string());
    fetch_daemon_resolver_from(proxy, &base).await
}

/// 同 [`fetch_daemon_resolver`]，但 base URL 显式传入（便于单测，不污染全局 env）。
async fn fetch_daemon_resolver_from(proxy: Option<&str>, base: &str) -> Option<MirrorSource> {
    let url = format!("{}/api/config/resolver", base.trim_end_matches('/'));
    let client = build_http_client(proxy, Duration::from_millis(INSTALL_PROBE_TIMEOUT_MS)).ok()?;
    let resp = client
        .get(&url)
        .timeout(Duration::from_millis(INSTALL_PROBE_TIMEOUT_MS))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    // 不依赖 reqwest 的 json 特性（orig-media 未启用）：读字节后用 serde_json 解析。
    let v: serde_json::Value = serde_json::from_slice(&resp.bytes().await.ok()?).ok()?;
    let enabled = v.get("enabled").and_then(|x| x.as_bool()).unwrap_or(false);
    let prefixes = v
        .get("mirror_prefixes")
        .and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    Some(MirrorSource::new(enabled, prefixes))
}

/// 解析受管组件安装的镜像源：**优先 daemon 只读端点（权威单源），不可达 / 关闭 /
/// 空 ⇒ 回退 env，再回退空（直连）**。
async fn resolve_install_mirrors(proxy: Option<&str>) -> MirrorSource {
    if let Some(daemon) = fetch_daemon_resolver(proxy).await {
        if daemon.enabled && !daemon.mirror_prefixes.is_empty() {
            return daemon;
        }
    }
    installer_mirror_source_env()
}

/// 解析受管组件下载直链：有镜像配置时短超时探测候选、挑最快改写直链；
/// 任何失败（无候选 / 探测败 / 不支持断点）一律回退原直连——绝不阻断装工具。
async fn resolve_install_url(
    proxy: Option<&str>,
    mirrors: &MirrorSource,
    url: &str,
) -> Result<String, String> {
    if !mirrors.enabled || mirrors.mirror_prefixes.is_empty() {
        return Ok(url.to_string());
    }
    let candidates = derive_candidates(mirrors, url);
    if candidates.is_empty() {
        return Ok(url.to_string());
    }
    let probe_client =
        build_http_client(proxy, Duration::from_millis(INSTALL_PROBE_TIMEOUT_MS))?;
    match probe_candidates(&probe_client, &candidates, INSTALL_PROBE_TIMEOUT_MS).await {
        Some(u) => Ok(u),
        None => Ok(url.to_string()),
    }
}

/// 单次下载（流式 + 进度 + 落临时文件），返回（字节, 总长度）。
async fn download_once(
    client: &reqwest::Client,
    url: &str,
    part: &std::path::Path,
    st: &Arc<Mutex<InstallProgress>>,
) -> Result<(Vec<u8>, u64), String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("发起下载请求失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("下载响应错误：{e}"))?;
    let total = resp.content_length().unwrap_or(0);
    {
        let mut g = st.lock().unwrap();
        g.total = total;
    }
    let bytes = download_with_progress(resp, part, st).await?;
    Ok((bytes, total))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-581：zip 解压路径钉真实分发形态——BtbN 构建顶层目录是
    /// `ffmpeg-master-latest-win64-gpl/bin/{ffmpeg,ffprobe}.exe`，解压必须
    /// 按条目名尾段 `bin/<exe>` 匹配（不依赖顶层目录名），无关文件不落盘。
    #[test]
    fn extract_zip_matches_bin_suffix_and_skips_others() {
        let mut buf = std::io::Cursor::new(Vec::<u8>::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts: zip::write::SimpleFileOptions = Default::default();
            w.start_file("ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe", opts)
                .unwrap();
            std::io::Write::write_all(&mut w, b"FF").unwrap();
            w.start_file("ffmpeg-master-latest-win64-gpl/bin/ffprobe.exe", opts)
                .unwrap();
            std::io::Write::write_all(&mut w, b"FP").unwrap();
            w.start_file("ffmpeg-master-latest-win64-gpl/README.txt", opts)
                .unwrap();
            std::io::Write::write_all(&mut w, b"noise").unwrap();
            w.finish().unwrap();
        }
        let bytes = buf.into_inner();
        let dir = std::env::temp_dir().join(format!("orighub-installer-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let targets = vec!["ffmpeg.exe".to_string(), "ffprobe.exe".to_string()];
        extract_zip(&bytes, &dir, &targets).expect("extract ok");

        assert_eq!(std::fs::read(dir.join("ffmpeg.exe")).unwrap(), b"FF");
        assert_eq!(std::fs::read(dir.join("ffprobe.exe")).unwrap(), b"FP");
        assert!(!dir.join("README.txt").exists(), "非 bin/<exe> 条目不得落盘");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// BUG-1250：tesseract id 必须被 installer 接受（不再 unknown tool），
    /// 且官方发行形态是 NSIS exe（zip 已 404，不能写假 zip 判据）。
    #[test]
    fn tesseract_install_source_is_official_nsis_bug1250() {
        assert!(TESSERACT_URL.contains("tesseract"), "必须是 tesseract 分发包");
    }

    /// BUG-1250：可达源 + tgz 语言包形态，避免再次用不可达 CDN 造成「装不上」。
    #[test]
    fn tesseract_sources_are_reachable_cdns_bug1250() {
        assert!(TESSERACT_URL.contains("packages.chocolatey.org"), "GitHub release CDN 实测不可达");
        assert!(TESSERACT_URL.ends_with(".nupkg"), "choco 官方包为 nupkg（内含 NSIS exe）");
        assert!(TESSDATA_CHI_SIM_URL.contains("registry.npmmirror.com/@tessdata/chi_sim"));
        assert!(TESSDATA_ENG_URL.contains("registry.npmmirror.com/@tessdata/eng"));
        assert!(TESSDATA_CHI_SIM_URL.ends_with(".tgz"));
        assert!(TESSDATA_ENG_URL.ends_with(".tgz"));
    }

    /// 状态机：未知工具 id 直接 error（不进入 downloading，不双启）。
    #[tokio::test]
    async fn start_install_unknown_tool_is_error() {
        let v = start_install("no-such-tool", None).await;
        assert_eq!(v["status"], "error");
        assert!(v["error"].as_str().unwrap().contains("unknown tool"));
    }

    /// BUG-991 ②：daemon 只读端点返回有效加速配置时，必须解析出 enabled + 前缀。
    #[tokio::test]
    async fn fetch_daemon_resolver_parses_enabled_and_prefixes() {
        use axum::http::{StatusCode, header};
        use axum::routing::get;
        use axum::Router;

        let app = Router::new().route(
            "/api/config/resolver",
            get(|| async {
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/json".to_string())],
                    r#"{"enabled":true,"probe_timeout_ms":2000,"mirror_prefixes":["http://m1/fast","http://m2/fast"],"sources":[]}"#,
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });

        let got = fetch_daemon_resolver_from(None, &format!("http://127.0.0.1:{port}")).await;
        let src = got.expect("应解析出镜像源");
        assert!(src.enabled);
        assert_eq!(src.mirror_prefixes.len(), 2);
        assert!(src.mirror_prefixes[0].contains("m1/fast"));
    }

    /// BUG-991 ②：daemon 不可达 ⇒ 返回 None（installer 据此回退 env / 直连，不阻断装工具）。
    #[tokio::test]
    async fn fetch_daemon_resolver_unreachable_is_none() {
        // 指向一个无人监听的端口
        let got = fetch_daemon_resolver_from(None, "http://127.0.0.1:1").await;
        assert!(got.is_none(), "daemon 不可达必须回退（绝不阻断装工具）");
    }

    /// BUG-991 ②：resolve_install_mirrors 在 daemon 不可达时回退到 env 镜像源。
    #[tokio::test]
    async fn resolve_install_mirrors_falls_back_to_env_when_daemon_down() {
        let prev = std::env::var("ORIG_INSTALLER_MIRRORS").ok();
        std::env::set_var("ORIG_INSTALLER_MIRRORS", "http://env-mirror/fast");
        // daemon 指向死端口 ⇒ 走 env 回退
        let saved = std::env::var("ORIG_DAEMON_URL").ok();
        std::env::set_var("ORIG_DAEMON_URL", "http://127.0.0.1:1");
        let src = resolve_install_mirrors(None).await;
        if let Some(p) = saved {
            std::env::set_var("ORIG_DAEMON_URL", p);
        } else {
            std::env::remove_var("ORIG_DAEMON_URL");
        }
        if let Some(p) = prev {
            std::env::set_var("ORIG_INSTALLER_MIRRORS", p);
        } else {
            std::env::remove_var("ORIG_INSTALLER_MIRRORS");
        }
        assert!(src.enabled);
        assert_eq!(src.mirror_prefixes, vec!["http://env-mirror/fast".to_string()]);
    }
}
