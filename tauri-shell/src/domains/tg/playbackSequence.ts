import type { MediaType } from '../../lib/tgmedia'

/**
 * TG 浏览面 → 全局播放器的**播放序列**纯逻辑（BUG-950，2026-11-13）。
 *
 * 为什么单独成模块：这些判定此前埋在 `TgPanel.tsx` 内部，验收脚本无法直接调用，
 * 只能靠静态字符串断言。抽成无 React / 无 DOM 依赖的纯函数后，
 * `verify/accept_tg_playback_sequence_bug950.cjs` 可以用真实数据做**反向证伪**
 * （装回 `feed.filter(isSameKind)` 必须判红）。
 *
 * 判据唯一真源：`docs/design/specs/feature-tg.md §4.2 / §6 / §7`。
 */
export interface SequenceItem {
  key: string
  chatId: number
  type: MediaType
  /** BUG-345：string，group_id ~1.4e16 > JS 2^53。 */
  groupId?: string
}

/**
 * 能否进内置播放器（当前组播放序列的准入判据）。
 *
 * `MediaViewer` 内部按 `modeOf(kind)` 分流：photo → 浏览、video/audio → 连播，
 * 而 `file` / `text` 是 `none`（没有可呈现的字节）。把它们塞进序列只会让 ‹ ›
 * 在两个「不支持预览」的条目之间空翻 —— 那不是播放序列，是噪音。
 */
export function isPlayable(u: SequenceItem): boolean {
  return u.type !== 'file' && u.type !== 'text'
}

/**
 * 同型准入（BUG-150）：`isPlayable` 只回答「能不能呈现」，不回答「是不是同一种呈现」。
 * video 与 audio 共用播放态（`modeOf` 同为 'play'），互为邻居；photo 独立成组。
 */
export function isSameKind(a: SequenceItem, b: SequenceItem): boolean {
  if (!isPlayable(a) || !isPlayable(b)) return false
  const group = (t: MediaType) => (t === 'video' || t === 'audio' ? 'play' : 'browse')
  return group(a.type) === group(b.type)
}

/**
 * 相册聚合（v0.4.2）：把相邻且同 `(chatId, groupId)` 的消息合并为一个相册单元。
 * feed 为旧→新顺序；无 groupId 的消息（历史旧行 / 单条媒体）各自成单元。
 */
export function groupAlbums<T extends SequenceItem>(feed: T[]): T[][] {
  const units: T[][] = []
  let cur: T[] = []
  let curKey: string | null = null
  const flush = () => {
    if (cur.length) units.push(cur)
    cur = []
  }
  for (const it of feed) {
    const k = it.groupId != null ? `${it.chatId}:${it.groupId}` : null
    if (k !== null && k === curKey) {
      cur.push(it)
    } else {
      flush()
      cur = [it]
      curKey = k
    }
  }
  flush()
  return units
}

/**
 * BUG-950：构造「当前这组数据」的播放序列查询器。
 *
 * 旧实现 `feed.filter((u) => isSameKind(u, item))` 把**整份频道已加载 feed** 当播放序列：
 * 播放页右栏变成 TG 视频数据列表（截图 `22/31`），且 `loadOlder` 越滚条数越多。
 * 用户口径：「播放应该是干净的……进入后应该最多获取当前这组数据视频的播放内容」。
 *
 * 现在边界由 `groupAlbums` 的单元给出；`key → unit` 反查把点击项定位回它所属的单元，
 * 无 `groupId` 的单条媒体天然自成一单元。单元内仍保留 BUG-150 的同型约束。
 *
 * ★ 用户 2026-11-13 撤销 BUG-137「跨相邻单元连播」：走到组内最后一张即到序列边界，
 * 不再翻到下一个相册 / 单发。BUG-137 旧档保持 CLOSED 不改档，能力变更记在 BUG-950。
 */
export function createPlaybackSequence<T extends SequenceItem>(
  units: T[][],
): (item: T | undefined) => T[] {
  const unitOf = new Map<string, T[]>()
  for (const unit of units) {
    for (const it of unit) unitOf.set(it.key, unit)
  }
  return (item: T | undefined): T[] => {
    if (!item || !isPlayable(item)) return []
    const unit = unitOf.get(item.key) ?? [item]
    return unit.filter((u) => isSameKind(u, item))
  }
}

/**
 * 旧实现，**仅供验收脚本反向证伪**（`--teeth`），产品代码不得调用。
 * 保留在这里是为了让「装回旧实现」是一条真实可执行的代码路径，而不是一句注释。
 */
export function legacyWholeFeedSequence<T extends SequenceItem>(feed: T[], item: T | undefined): T[] {
  if (!item || !isPlayable(item)) return []
  return feed.filter((u) => isSameKind(u, item))
}
