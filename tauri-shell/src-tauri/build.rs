//! 构建标识：把「这份外壳是哪次提交编的」写进 `ORIG_BUILD_COMMIT`。
//!
//! 与 `orig-daemon/build.rs` 同一个思路、同一个变量名（2026-11-02 常驻引擎）：
//! 引擎一旦常驻，APP 复用的可能是**上一版编的** daemon。壳拿自己的提交号与
//! `/health.build` 比对，就能把「界面与引擎不是同一份代码」变成界面上一行明示，
//! 而不是一堆看不懂的接口错误。取不到 git 时回落 `unknown`（判据降级为不可判定）。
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
    tauri_build::build()
}
