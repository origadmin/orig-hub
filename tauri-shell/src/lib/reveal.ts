import { isTauri } from './env'

/**
 * 在系统文件管理器中**定位一个文件**（打开所在文件夹并选中它）。
 *
 * 三条入口（文件管理行内「打开目录」、内容详情、下载项）此前各自抄了一遍
 * `import('@tauri-apps/plugin-opener')` 的 try/catch —— 抄第三遍就该收口：
 * 行为差异（网页预览模式必须**如实报错**而不是静默）只允许有一处定义。
 *
 * 失败一律走调用方的 `onError`：这个动作没有「半成功」可言，吞掉异常等于
 * 用户点了没反应却不知道为什么（BUG-109 同族）。
 */
export async function revealItemPath(
  path: string,
  opts: {
    onError: (msg: string) => void
    /** 网页预览模式（无 opener 通道）时的说明文案。 */
    unsupported: string
    /** 调用失败时的前缀文案（调用方按自己的动词给）。 */
    failed: string
  },
): Promise<void> {
  if (!isTauri()) {
    opts.onError(opts.unsupported)
    return
  }
  try {
    const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
    await revealItemInDir(path)
  } catch (e) {
    opts.onError(`${opts.failed}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * 用系统默认程序打开一个路径：**文件夹 → 资源管理器；文件 → 默认关联程序**。
 *
 * ★ BUG-489：这是「打开目录 / 打开文件」的**唯一出口**。
 *
 * 原实现散在 5 处，各自 `import('@tauri-apps/plugin-opener')` 然后裸调 `openPath`。
 * 那条路在壳内**必然失败**：插件的 IPC 层按 ACL scope 校验路径，而
 * `capabilities/default.json` 只给了 `opener:allow-open-path` 这个「允许命令」，
 * 没给任何 allow scope ⇒ 允许集合是空表 ⇒ 任何路径都判 `Not allowed to open path`。
 * 用户点「打开日志目录」看到的就是这一句 —— 既不知道是权限问题，也不知道该改什么。
 *
 * 现在统一走壳侧自家命令 `open_path_trusted`（见 `src-tauri/src/lib.rs` 的文档）：
 * 它不接受 `with` 程序参数、要求路径存在、失败时把原路径与 OS 原因一并带回来。
 *
 * 三条纪律（与 `revealItemPath` 一致）：
 *   ① 网页调试模式没有该通道 ⇒ 走 `unsupported` 如实说明，不假装成功；
 *   ② 成功不返回任何东西，失败**必须**交给调用方上屏（吞异常 = 点了没反应）；
 *   ③ 错误文案里保留**原始路径**：用户要的是「哪一条路径出了问题」，不是堆栈。
 */
export async function openPathInSystem(
  path: string,
  opts: {
    onError: (msg: string) => void
    /** 网页预览模式（无 Tauri IPC 桥）时的说明文案。 */
    unsupported: string
    /** 调用失败时的前缀文案（调用方按自己的动词给）。 */
    failed: string
  },
): Promise<void> {
  const target = (path ?? '').trim()
  if (!isTauri()) {
    opts.onError(opts.unsupported)
    return
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_path_trusted', { path: target })
  } catch (e) {
    opts.onError(`${opts.failed}：${e instanceof Error ? e.message : String(e)}`)
  }
}
