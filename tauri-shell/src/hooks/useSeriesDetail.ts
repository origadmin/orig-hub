import { useEffect, useState } from 'react'
import { getSeries, type MediaSeriesDetail } from '../api/media'
import { subscribeEvents } from '../api/daemon'
import { cacheKey, cached, peek } from '../lib/fetchCache'

/**
 * 剧集详情（含分集列表）的**单一数据源**，也是全应用**唯一的剧集拉取入口**。
 *
 * 为什么不是每个组件各自 `getSeries`：同一个 id 有三个消费者 ——
 * 剧集墙里点开详情（`openSeries`）、点播放时把列表扩成整部剧集（`playItems`）、
 * 播放页侧栏（本 hook）。三处各拉一次，进一次剧集 + 点一次播放就发出 5 次
 * 完全相同的请求（实测：详情 2 次 + 播放 3 次，其中 2 次来自 React 严格模式
 * 下的 effect 双调用）。去重机制见 `lib/fetchCache`。
 *
 * **`SeriesHero` / `EpisodeBoard` / `EpisodeRow` 一律不得自行 fetch**
 * （设计 §2.2「数据拉取原则」）：它们只接收 `detail`，取数全在上游。
 * 新增剧集数据的消费者时，也必须经过 `loadSeriesDetail` / `peekSeriesDetail`，
 * 不要再写第二条 `getSeries` 调用路径。
 */
export function loadSeriesDetail(id: number): Promise<MediaSeriesDetail> {
  return cached(cacheKey.seriesDetail(id), () => getSeries(id))
}

/** 同上，但同步取已缓存值（给首屏 state 用，避免先闪一次 loading）。 */
export function peekSeriesDetail(id: number): MediaSeriesDetail | undefined {
  return peek<MediaSeriesDetail>(cacheKey.seriesDetail(id))
}

/**
 * 按剧集 id 取详情（含分集列表），供播放页侧栏与「即将播放 第 N 集」共用。
 *
 * 数据来自 [`loadSeriesDetail`] 的共享缓存，因此「侧栏渲染」与「播放器标注」
 * 读到的必然是同一份，不会一个在 loading、一个已就绪。
 */
/**
 * 剧集不存在的错误特征：后端对「查无此剧集」返回 404 + 文案 `series not found`，
 * `request()`（api/media.ts）会把 body.error 文案直接作为 message；若 body 解析失败
 * 则退化为裸状态码 `404 Not Found`。两路都识别，避免漏判。
 */
export function isSeriesNotFound(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  return /series not found/i.test(msg) || /^404\b/.test(msg.trim())
}

export function useSeriesDetail(seriesId: number | null | undefined) {
  const [detail, setDetail] = useState<MediaSeriesDetail | null>(() =>
    seriesId == null ? null : (peekSeriesDetail(seriesId) ?? null),
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)

  useEffect(() => {
    if (!seriesId) {
      setDetail(null)
      setLoading(false)
      setError(null)
      setNotFound(false)
      return
    }
    // 已缓存：同步取用，不发请求也不闪 loading（切集/返回时不会白一下）。
    const hit = peekSeriesDetail(seriesId)
    if (hit) {
      setDetail(hit)
      setLoading(false)
      setError(null)
      setNotFound(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setNotFound(false)
    loadSeriesDetail(seriesId)
      .then((d) => {
        if (!cancelled) setDetail(d)
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
          setNotFound(isSeriesNotFound(e))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [seriesId])

  // BUG-1077：转码兼容副本完成挂源后，总线先作废 series:detail:* 再分发本事件。
  // 这里对当前正在查看的剧集重取一次，让源列表即时出现新副本 —— 否则用户停留
  // 在详情页时看到的仍是写前缓存，要手动切走再回来才刷新。多个消费者同时收到
  // 时由 `cached()` 的在途合并去重，只发一个请求。
  useEffect(() => {
    if (!seriesId) return
    return subscribeEvents((evt) => {
      if (evt.event !== 'media-changed') return
      loadSeriesDetail(seriesId)
        .then((d) => setDetail(d))
        .catch(() => {
          /* 重取失败保留 last-known，不把已展开的详情清空 */
        })
    })
  }, [seriesId])

  return { detail, loading, error, notFound }
}

/** 分集按 季 → 集 排序（后端顺序不保证，展示需要稳定序） */
export function sortEpisodes<T extends { season?: number | null; episodeNo?: number | null }>(
  episodes: T[],
): T[] {
  return [...episodes].sort(
    (a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episodeNo ?? 0) - (b.episodeNo ?? 0),
  )
}
