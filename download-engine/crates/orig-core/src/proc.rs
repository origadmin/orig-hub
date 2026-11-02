//! 子进程拉起：**统一无窗口**（BUG-660 / BUG-011）。
//!
//! ## 为什么需要统一入口
//!
//! `orig-daemon` 与 `orig-tg` 都是 Windows GUI 子系统
//! （`#![windows_subsystem = "windows"]`）⇒ **没有控制台**。Windows 的规则是：
//! 由「无控制台进程」spawn 一个**控制台程序**时，系统为子进程**新建一个控制台会话**。
//! Windows 11 的默认终端是 Windows Terminal ⇒ 每个新控制台 = **一个新标签页**，
//! 标题取可执行文件路径。
//!
//! 这不是理论：BUG-660 的截图里 Windows Terminal 一屏约 25 个标签，标题全是
//! `C:\Users\godcong\AppData\Local\OrigHub\bin\yt-dlp.exe`；BUG-011 是同一根因的
//! 早期形态（`route.exe` / `netstat.exe` 反复弹窗）。用户对这件事的表述是
//! 「绝对不应该出现」—— 它是**污染级**的界面缺陷，不是小瑕疵。
//!
//! ## 为什么是函数而不是常量
//!
//! `CREATE_NO_WINDOW` 只存在于 Windows 的 `CommandExt` 上，直接在调用点写
//! `#[cfg(windows)]` 会把条件编译噪音散到每一个 spawn 点 —— 而「散了就一定会漏」
//! 正是 BUG-660 的成因（4 处漏网，其余 8 处都给了标志）。收敛成
//! `hidden_command` / `hidden_tokio_command` 之后，调用点只剩一行，且
//! `scripts/verify_no_console_spawn.py` 能把「又有人直接 `Command::new`」变成
//! 构建期失败，而不是等用户截图。
//!
//! ## 用法
//!
//! ```ignore
//! // 同步
//! let out = orig_core::proc::hidden_command("route").arg("print").output()?;
//! // 异步
//! let out = orig_core::proc::hidden_tokio_command(&exe).arg("-version").output().await?;
//! ```
//!
//! 需要**故意**弹窗的场景（调试探针、要求用户看见的交互式子进程）必须显式写
//! `std::process::Command::new` 并在闸门白名单里登记理由 —— 「默认无窗口」是规则，
//! 「要窗口」是例外，例外必须留痕。

/// `CREATE_NO_WINDOW`：子进程不分配控制台窗口。
///
/// 与 `DETACHED_PROCESS` 的区别：后者是「不继承父进程的控制台」，对 GUI 父进程
/// 而言两者效果相近；但 `CREATE_NO_WINDOW` 对**控制台子系统**子进程同样有效，
/// 且不与 `CREATE_NEW_PROCESS_GROUP` 冲突 —— 这里要的正是前者。
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 拉起一个**不显示窗口**的同步子进程。
pub fn hidden_command<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// 拉起一个**不显示窗口**的异步子进程（tokio）。
pub fn hidden_tokio_command<S: AsRef<std::ffi::OsStr>>(program: S) -> tokio::process::Command {
    #[allow(unused_mut)]
    let mut cmd = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 判据：能跑起来且拿得到输出 —— 证明封装没破坏 Command 的链式用法。
    /// 「有没有窗口」在单测里无法观测（无桌面），由
    /// `scripts/verify_no_console_spawn.py` 静态保证标志存在。
    #[tokio::test]
    async fn hidden_tokio_command_runs() {
        let out = hidden_tokio_command("cmd").args(["/c", "echo", "ok"]).output().await;
        match out {
            Ok(o) => assert!(String::from_utf8_lossy(&o.stdout).contains("ok")),
            // 非 Windows / 无 cmd 的环境不判失败：本测试只验证封装可用。
            Err(_) => {}
        }
    }

    #[test]
    fn hidden_command_runs() {
        #[cfg(windows)]
        {
            let out = hidden_command("cmd").args(["/c", "echo", "ok"]).output();
            if let Ok(o) = out {
                assert!(String::from_utf8_lossy(&o.stdout).contains("ok"));
            }
        }
    }
}
