/**
 * BUG-1356：播放序列只装正片。
 *
 * 剧集详情的「附带内容」桶（PV/PT/预告/花絮/特典）没有播放/选择控件，
 * 不能因为「有字节」就被塞进播放列表。这里只做一项判定，供所有播放入口共用；
 * 老库不下发 contentType 时按 main 处理，保持既有点播行为。
 */
export interface PlaylistCandidate {
  contentType?: string | null
}

export function isMainPlaylistItem(item: PlaylistCandidate): boolean {
  return (item.contentType ?? 'main') === 'main'
}

/** 进播放器的序列：正片 + 有字节。附带内容/无字节分集都不进。 */
export function playableEpisodes<T extends PlaylistCandidate & { bytesPresence?: string | null }>(
  items: readonly T[],
): T[] {
  return items.filter((x) => isMainPlaylistItem(x) && x.bytesPresence === 'present')
}
