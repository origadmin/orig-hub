/**
 * 剧集目录唯一真源（2026-11-21 用户裁定）。
 *
 * 「入库选的就是媒体库剧集」是绝对不变量：
 * - 入库弹窗、媒体库剧集墙、侧栏计数只能从本文件取候选集；
 * - 候选集 = `GET /api/media/series` 无标签/无收藏/无字节过滤的全量结果；
 * - 标签/收藏/搜索是**取到同一份目录之后**的视图过滤，不是第二份目录。
 *
 * 任何绕过本文件直接调 `listSeries(tagId)` 或在消费端按 `hasBytes` 隐藏整部剧，
 * 都会让「入库列表」与「媒体库列表」分叉，按用户口径即错误。
 */
import { listSeries, type MediaSeries } from '../api/media'
import { cacheKey, cached } from './fetchCache'

/** 全量剧集目录：所有视图共用的同一份缓存、同一份 Promise。 */
export function loadSeriesCatalog(): Promise<MediaSeries[]> {
  return cached(cacheKey.seriesList(null), () => listSeries())
}

/**
 * 视图层的标签过滤：只在已取得的同一份目录上做本地筛选。
 * `tagId == null` 表示不过滤，返回原数组（不复制，避免被误认为另一份目录）。
 */
export function filterSeriesCatalogByTag(list: MediaSeries[], tagId?: number | null): MediaSeries[] {
  if (tagId == null) return list
  return list.filter((s) => (s.tags ?? []).some((t) => t.id === tagId))
}

/**
 * 供验收/运行时诊断用的集合一致性判定：按 id 比较，不看顺序之外的展示字段。
 * 两个目录只要 id 集合不同，就不是「同一份剧集目录」。
 */
export function sameSeriesCatalog(a: MediaSeries[], b: MediaSeries[]): boolean {
  if (a.length !== b.length) return false
  const ids = new Set(a.map((s) => s.id))
  if (ids.size !== a.length) return false
  return b.every((s) => ids.has(s.id))
}
