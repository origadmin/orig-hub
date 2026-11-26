//! 构建标识：把「这份二进制是哪次提交编的」写进环境变量，供 `/health` 暴露。
//!
//! 为什么需要（2026-11-02 常驻引擎）：
//! 一旦 daemon 变成常驻进程，APP 会**复用已经在跑的那一份**。如果它是旧提交编的，
//! 界面按新契约调用就会得到一堆看不懂的错误，而界面上没有任何东西提示「引擎是旧的」。
//! 有了这个标识，壳可以拿自己的 `ORIG_BUILD_COMMIT` 与之比对，不一致就明示。
//!
//! BUG-1144：原先**没有**任何 `rerun-if-changed`，cargo 的默认规则只看「本包文件」。
//! 于是 `git checkout` / `git commit` 只改 `.git` 里的 HEAD/ref，包内文件一字未动 ⇒
//! 构建脚本不重跑 ⇒ 编译出的二进制仍带旧提交号，`/health.build` 假旧，壳永远以为
//! 引擎是旧的（或反过来：升了级却还显示旧号）。现在显式声明 HEAD 与目标 ref 为
//! rerun 触发，HEAD 一变就重跑、重取提交号。
//!
//! 取不到 git（CI 浅克隆/无 git/子模块未初始化）时回落 `unknown` —— 比对逻辑把
//! `unknown` 视为「不可判定」，只降级为提示，不阻断启动；rerun 声明同样“存在才声明”，
//! 绝不因缺 `.git` 而让构建失败。
use std::path::PathBuf;
use std::process::Command;

/// 解析本次构建所在的 git 元数据目录（绝对、与 cwd 无关）。
///
/// 用 `--absolute-git-dir` 而非裸 `.git`：本仓是 **submodule**，`.git` 是一个指向
/// `.../.git/modules/orig-hub` 的文件；worktree 同理。只盯字面 `.git/HEAD` 会漏掉
/// 这两类真实布局。取不到就返回 None（无 git 的优雅降级）。
fn git_dir() -> Option<PathBuf> {
    let out = Command::new("git")
        .args(["rev-parse", "--absolute-git-dir"])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(PathBuf::from(s))
    }
}

/// 声明「git 身份变了就重跑本脚本」的触发文件（BUG-1144）。
///
/// HEAD 通常是一行 `ref: refs/heads/main`：真正被 checkout 改写的是**目标 ref 文件**，
/// HEAD 自身并不动。两个都声明才能保证「HEAD 发生变化」无论哪种形态都被捕获。
fn declare_git_rerun() {
    let Some(gd) = git_dir() else {
        return;
    };
    let head = gd.join("HEAD");
    if !head.is_file() {
        return;
    }
    println!("cargo:rerun-if-changed={}", head.display());
    // 只认 `ref: refs/...` 的内部符号引用；路径做基本约束，绝不把外部内容拼进 cargo 指令。
    if let Ok(text) = std::fs::read_to_string(&head) {
        if let Some(target) = text.trim().strip_prefix("ref: ") {
            let target = target.trim();
            if target.starts_with("refs/") && !target.contains("..") && !target.contains('\0') {
                let ref_file = gd.join(target);
                if ref_file.is_file() {
                    println!("cargo:rerun-if-changed={}", ref_file.display());
                }
            }
        }
    }
}

fn main() {
    // BUG-1144：显式触发源。一旦声明了 rerun-if-changed，cargo 不再按「包内任意文件」
    // 重跑，所以这些外部源必须自己列全；否则就是另一种形式的“假旧”。
    println!("cargo:rerun-if-env-changed=ORIG_BUILD_COMMIT");
    println!("cargo:rerun-if-env-changed=GIT_DIR");
    // BUG-1095：编译期凭据也是本二进制身份的一部分，env 变了必须重编。
    println!("cargo:rerun-if-env-changed=ORIG_TG_API_ID");
    println!("cargo:rerun-if-env-changed=ORIG_TG_API_HASH");
    declare_git_rerun();

    let commit = Command::new("git")
        .args(["rev-parse", "--short=12", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=ORIG_BUILD_COMMIT={commit}");
}
