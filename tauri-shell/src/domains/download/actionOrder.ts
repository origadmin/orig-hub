/**
 * 行内动作组的**唯一**排序真源（BUG-1363）。
 *
 * 为什么需要它：`TaskRow` 只做 `actions.map(...)`，顺序完全由调用方决定。此前
 * 引擎行（`DownloadItem`）按代码 push 顺序排、入库行（`IngestGroupRow`）按 daemon
 * 下发的 `actions` 数组顺序排，同一个动作集 `{cancel, retry}` 就排出了
 * 「取消 重试 删除」与「重试 取消 删除」两种结果 —— 用户 2026-12-14 截图报
 * 「同样的按钮有2种布局? 顺序都不一样」。
 *
 * 规则：三段律。**越靠右，代价越大。**
 *
 * | 段 | 语义 | 动词 | 依据 |
 * |---|---|---|---|
 * | 0 推进 | 把这一行往前推，或把结果读出来（不改状态或只改向好） | resume / retry / redownload / open / opendir / golibrary / prefer / unprefer | 用户在这一行最想做的事，贴近内容 |
 * | 1 停止 | 让这一行停住（可恢复的中断 → 推终态） | pause / cancel | 次于推进；`pause` 可逆，`cancel` 推终态，段内保持此序 |
 * | 2 销毁 | 删掉这条记录（不可逆） | remove | 恒最右，远离热区（`page-structure-standard.md` P6） |
 *
 * 成文依据：`docs/standards/buttons.md §1.3`（BUG-1363），它把 §1.2 的三条
 * 原则推广到行内动作组并写明「新增动作按段插入，**不得简单追加到队尾**」。
 * 本文件是 §1.3 的唯一代码真源，让「追加到队尾」在代码层面不再能表达顺序。
 *
 * 未知动词落**推进段**（0），不落销毁段：新动词默认靠近内容，宁可偏左也不要
 * 让它意外占据不可逆动作的位置。
 */

/** 0 推进 / 1 停止 / 2 销毁。数值即渲染顺序。 */
export type ActionPhase = 0 | 1 | 2

const PHASE: Record<string, ActionPhase> = {
  // 推进段
  resume: 0,
  retry: 0,
  redownload: 0,
  open: 0,
  opendir: 0,
  golibrary: 0,
  prefer: 0,
  unprefer: 0,
  // 停止段
  pause: 1,
  cancel: 1,
  // 销毁段
  remove: 2,
}

const DEFAULT_PHASE: ActionPhase = 0

export function actionPhase(key: string): ActionPhase {
  return PHASE[key] ?? DEFAULT_PHASE
}

/**
 * 按三段律重排动作组。**稳定**：同段内保持传入顺序（显式按下标兜底，不依赖
 * 引擎的 sort 稳定性）。不修改入参。
 */
export function orderActions<T extends { key: string }>(actions: readonly T[]): T[] {
  return actions
    .map((action, index) => ({ action, index, phase: actionPhase(action.key) }))
    .sort((a, b) => a.phase - b.phase || a.index - b.index)
    .map((entry) => entry.action)
}
