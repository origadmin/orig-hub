//! 构建标识：把「这份二进制是哪次提交编的」写进环境变量，供 `/health` 暴露。
//!
//! 为什么需要（2026-11-02 常驻引擎）：
//! 一旦 daemon 变成常驻进程，APP 会**复用已经在跑的那一份**。如果它是旧提交编的，
//! 界面按新契约调用就会得到一堆看不懂的错误，而界面上没有任何东西提示「引擎是旧的」。
//! 有了这个标识，壳可以拿自己的 `ORIG_BUILD_COMMIT` 与之比对，不一致就明示。
//!
//! 取不到 git（CI 浅克隆/无 git）时回落 `unknown` —— 比对逻辑把 `unknown` 视为
//! 「不可判定」，只降级为提示，不阻断启动。
use std::process::Command;

fn main() {
    let commit = Command::new("git")
        .args(["rev-parse", "--short=12", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=ORIG_BUILD_COMMIT={commit}");
    // 不写 rerun-if-changed：让 cargo 按默认规则（包内任一文件变化）重跑本脚本，
    // 这样每次重新编译都会重新取一次 HEAD。
}
