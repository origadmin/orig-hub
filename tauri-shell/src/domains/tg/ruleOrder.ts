/**
 * 收集规则列表顺序（BUG-1359）。
 *
 * 用户裁定语义（BUG-1286 原始要求，BUG-1353 曾用「动态三档」破坏）：
 *   **进入时按新消息置顶，点击后顺序不变。**
 *
 * 因此顺序只在两种事件下变化：
 *   1. 规则集合增删（新规则追加尾部 / 消失的规则移除）；
 *   2. 某规则 `newHits` 由 0 变 >0（新绿标前插到顶，其余相对顺序不动）。
 *
 * 点击已读只会让 `newHits` 归零并写读集 —— 那不是排序事件。`greenSeen` 记住
 * 「本次挂载内曾经是绿标」的 id，使点击后（以及服务端回拉 newHits=0 后）该行
 * 仍留在原位置，不因已读下沉。
 */

export interface RuleOrderEntry {
  id: number
  newHits?: number | null
}

export interface RuleOrderState {
  /** 本次挂载内冻结的规则顺序（id 序列）。 */
  order: readonly number[]
  /** 本次挂载内曾经出现过绿标的 id。 */
  greenSeen: readonly number[]
}

/**
 * 纯函数：由「上次顺序 + 当前规则集合」派生新顺序。不改入参，同输入幂等。
 *
 * @param prev 上次状态；`null` / `undefined` 表示首次进入。
 * @param active 当前活动规则（已按 doneAt 分区，顺序为接口原序）。
 */
export function deriveRuleOrder(
  prev: RuleOrderState | null | undefined,
  active: readonly RuleOrderEntry[],
): RuleOrderState {
  const activeIds = new Set(active.map((x) => x.id))
  const base = (prev?.order ?? []).filter((id) => activeIds.has(id))
  const known = new Set(base)
  const greenSeen = new Set(prev?.greenSeen ?? [])

  // 新绿标：首次出现即绿标，或运行中 newHits 由 0 变 >0。
  const fresh: number[] = []
  for (const x of active) {
    if ((x.newHits ?? 0) > 0 && !greenSeen.has(x.id)) {
      greenSeen.add(x.id)
      fresh.push(x.id)
    }
  }
  // 前插：遍历靠前的规则更靠前，所以反序 unshift。已在顺序里的规则要**移动**
  // 到最前（新绿标可能原本排在普通区，不能只在缺失时插入）。
  for (let i = fresh.length - 1; i >= 0; i -= 1) {
    const id = fresh[i]
    const at = base.indexOf(id)
    if (at >= 0) base.splice(at, 1)
    base.unshift(id)
    known.add(id)
  }

  // 新出现的非绿标：按 id 追加尾部，不打乱已有相对顺序。
  const rest = active
    .filter((x) => !known.has(x.id))
    .map((x) => x.id)
    .sort((a, b) => a - b)
  for (const id of rest) {
    base.push(id)
    known.add(id)
  }

  // greenSeen 只保留仍在列表里的 id：规则消失后再回来，按新规则重新判定。
  return { order: base, greenSeen: [...greenSeen].filter((id) => activeIds.has(id)) }
}
