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
    // BUG-816：ffmpeg 等长驻子进程走 tokio 路径，在此（spawn 前）装配非 Windows
    // 的等价收容；prctl / pre_exec 只能在 Command 构造阶段设置，子进程一旦 spawn
    // 就无法补挂，因此放在统一入口而不是 spawn 之后的 attach_to_containment_job。
    #[cfg(unix)]
    unix_containment::parent_death_guard(&mut cmd);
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

/// 把刚 spawn 的子进程纳入**独立收容 Job**，返回 `JobGuard`。
///
/// ## 解决什么问题（BUG-811 / BUG-812：孤儿 ffmpeg）
///
/// 此前 ffmpeg 子进程**从未绑定父进程生命周期**：`transcode.rs::launch` 的 `cmd.spawn()`
/// 没开 `kill_on_drop`，而播放泵的 `kill_on_drop(true)` 只在**存活进程内**任务被 drop 时
/// 生效—— orig-tg / daemon **硬死**（崩溃 / 被 `taskkill` / 重启）时 ffmpeg 逃逸成孤儿，
/// 持续占用 CPU/GPU，用户只能手动 `taskkill /IM ffmpeg.exe /F`。
/// `init_scheduler` 的孤儿恢复只把数据库记录标 `failed`、删半成品文件，**根本没碰 OS 进程**。
///
/// ## 两种情形统一由 Job Object 回收（用户裁定：退出 / 非退出都要管）
///
/// Windows Job Object 的 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 让「Job 句柄关闭」⟹
/// 「Job 内所有进程被终止」。**早期实现用进程级共享 Job 且故意不关句柄**，只能覆盖
/// 「父进程退出、OS 关句柄」这一种情形；用户明确指出「APP 没退出却照样有野进程」，
/// 即**非退出时（APP 活着、任务结束 / 被取消）的孤儿漏管**。
///
/// 现改为**每路 ffmpeg 一个独立 Job**：`attach_to_containment_job` 每次调用新建一个 Job、
/// 把该子进程纳入、返回持有句柄的 `JobGuard`。Guard 析构（= 任务作用域结束，无论 APP 是否
/// 退出）时 `CloseHandle` 触发 `KILL_ON_JOB_CLOSE`，**只杀这一路 ffmpeg**：
///
/// - **非退出情形**：任务正常结束 / 被取消 / 播放泵断连 → 该路 `JobGuard` 随任务作用域 drop
///   → 这一路 ffmpeg 被回收（不再依赖 `kill_on_drop` 是否来得及跑）。
/// - **退出情形**：APP 进程退出，OS 关闭所有 Job 句柄 → 全部 ffmpeg 被回收。
///
/// 两情形同一机制，且各路 Job 互不影响（关一路不误伤其它转码）。
///
/// ## 退化纪律（与全仓降级风格一致）
///
/// - 非 Windows（BUG-816）：不再是空操作。`hidden_tokio_command` 在 spawn 前给子进程
///   装配 `process_group(0)`（独立进程组，可整组回收）与 Linux
///   `prctl(PR_SET_PDEATHSIG, SIGKILL)`；`JobGuard` 记录 pgid，析构时
///   `kill(-pgid, SIGKILL)` 整组回收。两情形与 Windows Job 等价：Guard 析构覆盖
///   「任务结束但 APP 存活」，父死信号覆盖「APP 硬退出 / 崩溃」。macOS 无 prctl，
///   由进程组 + Guard 析构这一跨平台机制回收。
/// - 本进程已身处不兼容的 Job（如被测 runner / 调试器套 Job 且不允许 breakaway）：
///   `AssignProcessToJobObject` 返回 `ERROR_ACCESS_DENIED(5)` ⇒ 静默跳过，退回既有的
///   `kill_on_drop` / 内存 kill 句柄路径，绝不阻断转码。
/// - Job 创建 / 设限额失败 ⇒ 记 warn 并跳过。
pub struct JobGuard {
    #[cfg(windows)]
    handle: Option<usize>,
    /// BUG-816：非 Windows 侧持有该路子进程的进程组 id（= `child.id()`，因
    /// `process_group(0)` 令 pgid 等于 pid）；析构时按 `-pgid` 整组回收。
    #[cfg(unix)]
    pgid: Option<u32>,
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            if let Some(h) = self.handle {
                win_containment::close_job(h);
            }
        }
        #[cfg(unix)]
        {
            // 任务结束 / 被取消但 APP 仍存活：整组 SIGKILL，对齐 Windows
            // 「Guard 析构 CloseHandle ⇒ KILL_ON_JOB_CLOSE 杀该路 ffmpeg」。
            if let Some(pgid) = self.pgid {
                unix_containment::kill_process_group(pgid);
            }
        }
    }
}

/// 把刚 spawn 的子进程纳入独立收容 Job，返回持有该 Job 句柄的 `JobGuard`。
///
/// 调用方须**持有**返回的 `JobGuard` 直到希望该 ffmpeg 可被回收（= 任务作用域结束）：
/// Guard 析构即触发回收（见模块文档）。**丢弃返回值会立刻关句柄、杀掉该 ffmpeg。**
pub fn attach_to_containment_job(child: &tokio::process::Child) -> JobGuard {
    #[cfg(windows)]
    {
        JobGuard {
            handle: win_containment::attach(child),
        }
    }
    #[cfg(unix)]
    {
        // 进程组已在 hidden_tokio_command 里设好（pgid = pid）；Guard 只记住
        // 组 id，析构时整组回收。子进程已退出时 child.id() 为 None ⇒ no-op。
        JobGuard { pgid: child.id() }
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = child;
        JobGuard {}
    }
}

#[cfg(windows)]
mod win_containment {
    use std::ptr;

    /// 自声明 FFI：仅 5 个 kernel32 函数 + 2 个 POD 结构体 + 少量常量，
    /// 避免引入 windows-sys 特性集差异（0.59 下 `CreateJobObjectW` 未随
    /// `Win32_System_JobObjects` 导出，且 `HANDLE` 为裸指针别名）。Job 句柄以
    /// `usize` 经 `JobGuard` 持有，规避裸指针的 `!Send/!Sync`。
    type HANDLE = *mut core::ffi::c_void;

    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
    /// `JOBOBJECTINFOCLASS::JobObjectExtendedLimitInformation`。
    ///
    /// BUG-819：真值是 **9**（winnt.h）。首版写 7 —— 类 7 不是 ExtendedLimit，
    /// `SetInformationJobObject` 对它恒回 ERROR_BAD_LENGTH(24)（与结构体长度
    /// 无关，两处错叠加时先被长度误判掩盖）。修长度不修常量 ⇒ 依旧 24。
    pub(super) const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const PROCESS_ALL_ACCESS: u32 = 0x1F0FFF;
    const ERROR_ACCESS_DENIED: i32 = 5;

    #[repr(C)]
    pub(super) struct JobObjectBasicLimitInformation {
        /// BUG-819：真实布局的前两个字段是两个 `LARGE_INTEGER` 时间限额，
        /// **位于 `LimitFlags` 之前**。首版漏掉它们并让 `LimitFlags` 当首字段 ⇒
        /// `JOBOBJECT_EXTENDED_LIMIT_INFORMATION` 长度 128 ≠ 真实 144 ⇒
        /// `SetInformationJobObject` 每次都以 ERROR_BAD_LENGTH(24) 失败 ⇒
        /// **每一路 ffmpeg 从未进过收容 Job**（日志每条 spawn 后都跟一条
        /// 「设置收容 Job 限额失败」），BUG-819 的「父死不回收」由此而来。
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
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
    pub(super) struct JobObjectExtendedLimitInformation {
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

    /// 为**这一路**子进程新建独立收容 Job 并纳入，返回 Job 句柄（usize）；
    /// 调用方以 `JobGuard` 持有，Guard 析构时 `CloseHandle` ⇒
    /// `KILL_ON_JOB_CLOSE` 杀掉这一路 ffmpeg。
    ///
    /// 每路各自独立 Job，所以「任务结束（APP 仍存活）」与「APP 退出」都能触发回收，
    /// 且互不波及：关掉一路 Guard 只杀该路，不误伤其它正在转码的任务。
    ///
    /// 退化：Job 创建 / 设限额 / 纳入失败 ⇒ 返回 `None`，退回 `kill_on_drop` / 内存 kill 句柄。
    pub(super) fn attach(child: &tokio::process::Child) -> Option<usize> {
        let pid = child.id()?;
        // SAFETY: 无名 Job，两参数均为 null。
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
        // SAFETY: pid 来自刚 spawn 的存活子进程；仅需 PROCESS_ALL_ACCESS 以便纳入 Job。
        let ph = unsafe { OpenProcess(PROCESS_ALL_ACCESS, 0, pid) };
        if ph.is_null() {
            // 子进程已退出或权限不足：无害，交给既有 kill_on_drop / 内存句柄。
            unsafe { CloseHandle(h) };
            return None;
        }
        // SAFETY: ph、h 均有效。失败多为「子进程已在其它 Job 中」（如被测 runner
        // 套 Job、调试器）—— 预期降级，关掉本路 Job 退回既有路径，不阻断转码。
        let r = unsafe { AssignProcessToJobObject(h, ph) };
        unsafe { CloseHandle(ph) };
        if r == 0 {
            let e = std::io::Error::last_os_error();
            // ERROR_ACCESS_DENIED(5) = 已在其它 Job：预期降级，不刷日志。
            if e.raw_os_error() != Some(ERROR_ACCESS_DENIED) {
                tracing::warn!("[proc] 子进程 {pid} 纳入收容 Job 失败（{e}）");
            }
            unsafe { CloseHandle(h) };
            return None;
        }
        Some(h as usize)
    }

    /// 关掉一路收容 Job 的句柄（Guard 析构调用）。`KILL_ON_JOB_CLOSE` 随即杀掉该路 ffmpeg。
    /// 句柄由 `CreateJobObject` 创建、本路独有，Drop 时刻唯一所有者。
    pub(super) fn close_job(handle: usize) {
        unsafe { CloseHandle(handle as HANDLE) };
    }

    #[cfg(test)]
    mod tests {
        use crate::proc::win_containment::{
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicLimitInformation,
            JobObjectExtendedLimitInformation,
        };

        /// BUG-819 牙齿：限额结构体长度必须与 Win32 真实布局逐字节一致
        /// （BASIC = 64、EXTENDED = 144，x64），且信息类常量必须是真值 9。
        /// 首版三处皆错：BASIC 缺两个 LARGE_INTEGER 前置字段（EXTENDED 128）＋
        /// 类常量误写 7（无效类）⇒ SetInformationJobObject 恒 ERROR_BAD_LENGTH
        /// ⇒ 收容从未生效（生产日志每条 spawn 一条 os error 24）。
        /// 只修长度不修常量的中间版依旧 24（06:12 真栈复证）——两处必须同时正确。
        #[test]
        fn job_limit_structs_match_win32_layout_bug819() {
            assert_eq!(
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, 9,
                "JobObjectExtendedLimitInformation 类常量错误"
            );
            assert_eq!(
                std::mem::size_of::<JobObjectBasicLimitInformation>(),
                64,
                "JOBOBJECT_BASIC_LIMIT_INFORMATION x64 布局错误"
            );
            assert_eq!(
                std::mem::size_of::<JobObjectExtendedLimitInformation>(),
                144,
                "JOBOBJECT_EXTENDED_LIMIT_INFORMATION x64 布局错误"
            );
        }

        /// 每路子进程各自独立 Job：首次创建并纳入；二次调用因子进程已在 Job 中
        ///（`ERROR_ACCESS_DENIED`）优雅降级、不 panic；Guard 持有期间不杀进程，
        /// 函数退出 Guard 析构才关句柄。验证「非退出」回收路径不报错。
        #[tokio::test]
        async fn attach_builds_per_child_job_and_degrades_gracefully() {
            let mut cmd = crate::proc::hidden_tokio_command("cmd");
            cmd.args(["/c", "echo", "hi"]);
            let mut child = cmd.spawn().expect("spawn cmd");
            // 首路：创建独立 Job 并纳入，Guard 保活期间进程受收容。
            let _guard = crate::proc::attach_to_containment_job(&child);
            // 二次：子进程已在 Job 中，预期降级为 no-op Guard，不 panic。
            let _guard2 = crate::proc::attach_to_containment_job(&child);
            // 函数退出前显式结束子进程；Guard 析构关句柄对己退出进程为 no-op。
            let _ = child.kill().await;
        }
    }
}

/// BUG-816：父进程死亡时投递给子进程的信号（Unix `SIGKILL` = 9）。
///
/// Windows 由 Job Object 的 `KILL_ON_JOB_CLOSE` 在「APP 退出 / 句柄关闭」时让内核
/// 终止子进程；Unix 没有 Job Object，改用 `prctl(PR_SET_PDEATHSIG, PARENT_DEATH_SIGNAL)`
/// （Linux）叠加「独立进程组 + 整组 kill」复刻同一套两情形回收。
#[cfg(unix)]
pub const PARENT_DEATH_SIGNAL: std::os::raw::c_int = 9;

/// BUG-816：非 Windows 的等价收容实现（与 `win_containment` 对称）。
#[cfg(unix)]
mod unix_containment {
    use std::os::raw::c_int;
    #[cfg(target_os = "linux")]
    use std::os::raw::c_ulong;
    #[cfg(target_os = "linux")]
    use std::io;
    use tokio::process::Command;

    /// `<sys/prctl.h>` 的 `PR_SET_PDEATHSIG` 选项号（仅 Linux）。
    #[cfg(target_os = "linux")]
    const PR_SET_PDEATHSIG: c_int = 1;

    // 自声明 FFI：orig-core 不直接依赖 libc crate，沿用 win_containment
    // 「只声明要用的 syscall」的做法，类型取 std::os::raw，无需新增依赖。
    extern "C" {
        /// `prctl(2)`：内核在父进程死亡时把 arg2 信号投递给子进程。声明为定参
        /// （后 4 个 unsigned long 恒为 0）以避开 C variadic ABI 差异；纯 syscall
        /// 包装、async-signal-safe，`pre_exec` 内调用是定义良好的 FFI（非 UB）。
        #[cfg(target_os = "linux")]
        fn prctl(option: c_int, arg2: c_ulong, arg3: c_ulong, arg4: c_ulong, arg5: c_ulong)
            -> c_int;
        /// `kill(2)`：负 pid = 给整个进程组发信号（跨 Unix 平台可用）。
        fn kill(pid: c_int, sig: c_int) -> c_int;
        /// `getppid(2)` / `_exit(2)`：竞态兜底用，均 async-signal-safe。
        #[cfg(target_os = "linux")]
        fn getppid() -> c_int;
        #[cfg(target_os = "linux")]
        fn _exit(status: c_int) -> !;
    }

    /// BUG-816：在 `Command` 上装配非 Windows 的等价收容，**必须在 spawn 前**调用。
    ///
    /// 1. `process_group(0)`：子进程独立成组（pgid = 自身 pid），于是「按 -pgid
    ///    整组回收」不会误伤父进程所在组 —— 对齐 Windows「每路一个独立 Job」的
    ///    隔离性；这是 Linux / macOS 等所有 Unix 都具备的跨平台机制。
    /// 2. Linux 再挂 `pre_exec`：`prctl(PR_SET_PDEATHSIG, PARENT_DEATH_SIGNAL)`，由
    ///    内核在 APP 硬退出 / 崩溃 / 被 kill 时自动 SIGKILL 子进程，覆盖 Windows
    ///    「OS 关闭 Job 句柄」那一路（进程崩溃时 `JobGuard::drop` 根本不会执行）。
    pub(super) fn parent_death_guard(cmd: &mut Command) {
        cmd.process_group(0);

        #[cfg(target_os = "linux")]
        {
            use std::os::unix::process::CommandExt;
            let parent_pid = std::process::id() as c_int;
            // SAFETY: 闭包只在 fork 后、exec 前运行，仅调用 async-signal-safe 的
            // prctl / getppid / _exit，不分配、不加锁、不触碰 Rust 运行时（无 UB）。
            unsafe {
                cmd.as_std_mut()
                    .pre_exec(move || set_parent_death_signal(parent_pid));
            }
        }
    }

    /// `pre_exec` 钩子：设父死信号并堵住「设置前父已退出」的竞态窗口。
    #[cfg(target_os = "linux")]
    fn set_parent_death_signal(parent_pid: c_int) -> io::Result<()> {
        // SAFETY: prctl 是 async-signal-safe 的 syscall 包装，参数均为标量。
        let rc = unsafe {
            prctl(
                PR_SET_PDEATHSIG,
                super::PARENT_DEATH_SIGNAL as c_ulong,
                0,
                0,
                0,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
        // 竞态：父进程若在本钩子执行前已退出，PDEATHSIG 不会补发 ⇒ 立即退出，
        // 避免刚 spawn 就成孤儿。SAFETY: getppid / _exit 均 async-signal-safe。
        if unsafe { getppid() } != parent_pid {
            unsafe { _exit(127) };
        }
        Ok(())
    }

    /// BUG-816：整组回收一路子进程（`kill(-pgid, SIGKILL)`）。由 `JobGuard::drop`
    /// 调用，覆盖「任务结束 / 被取消但 APP 仍存活」这一路（对齐 Windows Guard
    /// 析构关 Job 句柄杀该路 ffmpeg）。SIGKILL 不可捕获；进程已退出时返回 ESRCH，无害。
    pub(super) fn kill_process_group(pgid: u32) {
        // SAFETY: kill 是 async-signal-safe 的 syscall 包装；pgid 来自 child.id()。
        unsafe {
            kill(-(pgid as c_int), super::PARENT_DEATH_SIGNAL);
        }
    }
}
