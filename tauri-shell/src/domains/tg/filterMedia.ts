/**
 * TG 筛选命中单元的媒体边界（2026-12-21 D1-A / D2-A / D3-A）。
 *
 * 本文件是纯函数、无 React / DOM / API 依赖，供工作台与验收脚本共用。
 * 唯一判据：单元内至少一条 video 才有入库与预检受体；photo/text 只作展示，
 * 不伪造帧、不写 verdict、不进入探测链。
 */
export interface FilterMediaMemberLike {
  type?: string | null
  mimeType?: string | null
  channelId: number
  messageId: number
  /** TG 同步的免费元数据：只用于展示，不参与 verdict。 */
  width?: number | null
  height?: number | null
}

export interface FilterHitUnitLike {
  key?: string
  members: FilterMediaMemberLike[]
}

export interface ProbeTarget {
  channelId: number
  messageId: number
  mimeType?: string | null
  width?: number | null
  height?: number | null
}

export interface ProbeBatchState {
  busy: boolean
  total: number
  done: number
}

/** 视频判据：`type=video` 或 `mimeType` 以 `video/` 开头，两种来源同值。 */
export function isVideoMember(member: FilterMediaMemberLike): boolean {
  return member.type === 'video' || (member.mimeType ?? '').startsWith('video/')
}

/** 单元是否含可入库媒体：至少一条 video 才成立。 */
export function hasIngestableMedia(unit: FilterHitUnitLike): boolean {
  return unit.members.some(isVideoMember)
}

/** 单元媒体类别，只用于可见性与提示；不参与状态写入。 */
export function mediaKindOfUnit(unit: FilterHitUnitLike): 'video' | 'photo' | 'text' | 'mixed' | 'empty' {
  if (unit.members.length === 0) return 'empty'
  const kinds = new Set(unit.members.map((m) => (isVideoMember(m) ? 'video' : m.type === 'photo' ? 'photo' : 'text')))
  if (kinds.size === 1) return [...kinds][0] as 'video' | 'photo' | 'text'
  return 'mixed'
}

/** 单条受体：只取 video；没有 video 返回 null，不再兜底 photo/text。 */
export function probeTargetOfUnit(unit: FilterHitUnitLike): ProbeTarget | null {
  for (const m of unit.members) {
    if (isVideoMember(m)) {
      return {
        channelId: m.channelId,
        messageId: m.messageId,
        mimeType: m.mimeType,
        width: m.width,
        height: m.height,
      }
    }
  }
  return null
}

/** 组内全部 video 受体，按成员序去重；无 video 返回空数组，不兜底。 */
export function probeTargetsOfUnit(unit: FilterHitUnitLike): ProbeTarget[] {
  const seen = new Set<string>()
  const out: ProbeTarget[] = []
  for (const m of unit.members) {
    if (!isVideoMember(m)) continue
    const key = `${m.channelId}:${m.messageId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      channelId: m.channelId,
      messageId: m.messageId,
      mimeType: m.mimeType,
      width: m.width,
      height: m.height,
    })
  }
  return out
}

/** 批量探测开始：total=0 时不上锁，避免空批把按钮永久禁用。 */
export function beginProbeBatch(total: number): ProbeBatchState {
  return { busy: total > 0, total, done: 0 }
}

/** 批量单元结算；超过 total 的重复结算不推进计数，防止状态越界。 */
export function settleProbeBatch(state: ProbeBatchState): ProbeBatchState {
  const done = Math.min(state.done + 1, state.total)
  return { ...state, done, busy: done < state.total }
}
