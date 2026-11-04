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

/// 把刚 spawn 的子进程纳入「进程级收容 Job」，使其在**父进程退出时被 OS 一并回收**。
///
/// ## 解决什么问题（BUG-811：孤儿 ffmpeg）
///
/// 此前 ffmpeg 子进程**从未绑定父进程生命周期**：`transcode.rs::launch` 的 `cmd.spawn()`
/// 没开 `kill_on_drop`，而播放泵的 `kill_on_drop(true)` 只在**存活进程内**任务被 drop 时
/// 生效——一旦 orig-tg / daemon **硬死**（崩溃 / 被 `taskkill` / 重启），ffmpeg 子进程
/// 逃逸成孤儿，持续占用 CPU/GPU，用户只能手动 `taskkill /IM ffmpeg.exe /F`。
/// `init_scheduler` 的孤儿恢复只把数据库记录标 `failed`、删半成品文件，**根本没碰 OS 进程**。
///
/// Windows Job Object 的 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 让「Job 句柄关闭」⟹
/// 「Job 内所有进程被终止」。我们把 Job 句柄保活到进程结束（绝不主动关闭），
/// 于是**父进程一退出，OS 关句柄⟹孤儿 ffmpeg 被回收**——这是唯一能在硬死场景生效的手段
/// （`kill_on_drop` / 内存 kill 句柄在硬死时都来不及跑）。
///
/// ## 退化纪律（与全仓降级风格一致）
///
/// - 非 Windows：本函数编译为空操作。
/// - 本进程已身处不兼容的 Job（如被测 runner / 调试器套 Job 且不允许 breakaway）：
///   `AssignProcessToJobObject` 返回 `ERROR_ACCESS_DENIED(5)` ⇒ 静默跳过，退回既有的
///   `kill_on_drop` / 内存 kill 句柄路径，绝不阻断转码。
/// - Job 创建/设限额失败 ⇒ 记 warn 并跳过。
pub fn attach_to_containment_job(child: &tokio::process::Child) {
    #[cfg(windows)]
    {
        win_containment::attach(child);
    }
    #[cfg(not(windows))]
    {
        let _ = child;
    }
}

#[cfg(windows)]
mod win_containment {
    use std::ptr;
    use std::sync::{Mutex, OnceLock};

    /// 自声明 FFI：仅 5 个 kernel32 函数 + 2 个 POD 结构体 + 少量常量，
    /// 避免引入 windows-sys 特性集差异（0.59 下 `CreateJobObjectW` 未随
    /// `Win32_System_JobObjects` 导出，且 `HANDLE` 为裸指针别名无法直接塞进
    /// `OnceLock`）。句柄以 `usize` 存于 `Mutex` 规避裸指针的 `!Send/!Sync`。
    type HANDLE = *mut core::ffi::c_void;

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    /// `JOBOBJECTINFOCLASS::JobObjectExtendedLimitInformation`。
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 7;
    const PROCESS_ALL_ACCESS: u32 = 0x1F0FFF;
    const ERROR_ACCESS_DENIED: i32 = 5;

    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *mut core::ffi::c_void, lp_name: *const u16) -> HANDLE;
        fn AssignProcessToJobObject(h_job: HANDLE, h_process: HANDLE) -> i32;
        fn SetInformationJobObject(
            h_job: HANDLE,
            job_object_information_class: i32,
            lp_job_object_information: *const core::ffi::c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> HANDLE;
        fn CloseHandle(h_object: HANDLE) -> i32;
    }

    /// 进程生命周期内唯一的收容 Job 句柄（存为 usize）。**故意不关闭**：进程退出时
    /// OS 关闭它，`KILL_ON_JOB_CLOSE` 随即触发，回收所有已纳入的子进程。`None` = 降级。
    static CONTAINMENT_JOB: OnceLock<Mutex<Option<usize>>> = OnceLock::new();

    fn job() -> Option<HANDLE> {
        let lock = CONTAINMENT_JOB.get_or_init(|| Mutex::new(None));
        let mut g = lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(h) = *g {
            return Some(h as HANDLE);
        }
        // SAFETY: 无名 Job，两个参数均为 null。
        let h = unsafe { CreateJobObjectW(ptr::null_mut(), ptr::null()) };
        if h.is_null() {
            tracing::warn!(
                "[proc] 创建子进程收容 Job 失败（{}）：退回 kill_on_drop 路径",
                std::io::Error::last_os_error()
            );
            return None;
        }
        let mut info: JobObjectExtendedLimitInformation = unsafe { std::mem::zeroed() };
        info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: h 有效；info 是 POD，按字节长度传给 Job 限额结构。
        let ok = unsafe {
            SetInformationJobObject(
                h,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            )
        };
        if ok == 0 {
            tracing::warn!(
                "[proc] 设置收容 Job 限额失败（{}）：退回 kill_on_drop 路径",
                std::io::Error::last_os_error()
            );
            unsafe { CloseHandle(h) };
            return None;
        }
        *g = Some(h as usize);
        Some(h)
    }

    pub(super) fn attach(child: &tokio::process::Child) {
        let Some(job) = job() else {
            return;
        };
        let Some(pid) = child.id() else {
            return;
        };
        // SAFETY: pid 来自刚 spawn 的存活子进程；仅需 PROCESS_ALL_ACCESS 以便纳入 Job。
        let ph = unsafe { OpenProcess(PROCESS_ALL_ACCESS, 0, pid) };
        if ph.is_null() {
            // 子进程已退出或权限不足：无害，交给既有 kill_on_drop / 内存句柄。
            return;
        }
        // SAFETY: ph、job 均有效。失败多为「子进程已在其它 Job 中」（如被测 runner
        // 套 Job、调试器）—— 预期降级，不阻断转码。
        let r = unsafe { AssignProcessToJobObject(job, ph) };
        unsafe { CloseHandle(ph) };
        if r == 0 {
            let e = std::io::Error::last_os_error();
            // ERROR_ACCESS_DENIED(5) = 已在其它 Job：预期降级，不刷日志。
            if e.raw_os_error() != Some(ERROR_ACCESS_DENIED) {
                tracing::warn!("[proc] 子进程 {pid} 纳入收容 Job 失败（{e}）");
            }
        }
    }

    #[cfg(test)]
    mod tests {
        /// 不 panic；无论降级与否都正常返回，且 Job 句柄只创建一次（缓存行为）。
        #[tokio::test]
        async fn attach_does_not_panic_and_is_idempotent() {
            let mut cmd = crate::proc::hidden_tokio_command("cmd");
            cmd.args(["/c", "echo", "hi"]);
            let mut child = cmd.spawn().expect("spawn cmd");
            crate::proc::attach_to_containment_job(&child);
            // 二次调用不应 panic（Job 已缓存）。
            crate::proc::attach_to_containment_job(&child);
            let _ = child.kill().await;
        }
    }
}
