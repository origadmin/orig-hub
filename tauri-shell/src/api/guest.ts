/**
 * BUG-1045 B 访客页只读 API —— 独立静态站点的唯一数据出口。
 *
 * 纪律：
 *  - 只调 daemon 只读面 `/s/*`，绝不碰管理面 `/api/share/*`（那是本机管理端的事）；
 *  - base 用 `guestBase()`：同源反代（nginx）下是相对路径 `''`，dev 下由 vite proxy 转发；
 *    绝不像管理端那样硬编码 `http://127.0.0.1:<port>`（访客在局域网另一台机器上）。
 *  - 令牌走 `?token=`（只读面 `share_auth` 接受 query 与 Bearer 两种，无 cookie）；
 *  - 零轮询：只在进入分类 / 搜索 / 续页 / 排序时发请求。
 */

/** 只读面 base。同源反代时留空 ⇒ 浏览器按当前 origin 请求 `/s/*`。 */
export function guestBase(): string {
  const raw = (import.meta.env.VITE_GUEST_API_BASE as string | undefined)?.trim()
  if (!raw) return ''
  return raw.replace(/\/+$/, '')
}

const TOKEN_KEY = 'orighub-share-token'

/** 从 URL `?token=` 读令牌并存入 localStorage；URL 无 token 时用已存的。 */
export function captureToken(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('token')
    if (fromUrl) {
      localStorage.setItem(TOKEN_KEY, fromUrl)
      return fromUrl
    }
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // localStorage 被禁用时无 session 状态可清，静默即可。
  }
}

export interface BrowseCounts {
  series: number
  video: number
  photo: number
  audio: number
  file: number
}

export interface BrowseSeries {
  id: number
  title: string
  episode_count: number
  video_count: number
  photo_count: number
  year: number | null
}

export interface BrowseEntry {
  id: number
  title: string
  kind: string
  file_path: string | null
  duration: number | null
  size: number | null
  series_id: number | null
  season: number | null
  episode_no: number | null
}

export interface BrowseResult {
  view: 'series' | 'items'
  category: string
  counts: BrowseCounts
  total: number
  pages: number
  page: number
  page_size: number
  sort: string
  q: string
  series?: BrowseSeries[]
  entries?: BrowseEntry[]
  series_id?: number | null
  series_title?: string | null
}

/** 分类：剧集 / 剧集内分集 / 四类散片，与 `/s/browse` 的 `view`+`series`+`kind` 一一对应。 */
export type GuestCategory =
  | { view: 'series' }
  | { view: 'items'; series: number }
  | { view: 'items'; kind: 'video' | 'photo' | 'audio' | 'file' }

export interface BrowseQuery {
  category: GuestCategory
  page: number
  pageSize: number
  sort: string
  q: string
}

/** 剧集墙白名单（BUG-1034，与后端 `SERIES_SORTS` 同源顺序）。 */
export const SERIES_SORTS = ['title', 'episodes', 'recent'] as const
/** 分集白名单。 */
export const EPISODE_SORTS = ['episode', 'title', 'size', 'duration'] as const
/** 散片白名单。 */
export const ITEM_SORTS = ['recent', 'title', 'size', 'duration', 'oldest'] as const

export function sortsFor(cat: GuestCategory): readonly string[] {
  if (cat.view === 'series') return SERIES_SORTS
  if ('series' in cat) return EPISODE_SORTS
  return ITEM_SORTS
}

export class GuestAuthError extends Error {}

function withToken(url: string, token: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token)
}

/** 拉一页列表。401 ⇒ 令牌无效/缺失，抛 `GuestAuthError` 由视图渲染「请输入令牌」。 */
export async function browse(q: BrowseQuery, token: string): Promise<BrowseResult> {
  const params = new URLSearchParams({
    view: q.category.view,
    page: String(q.page),
    page_size: String(q.pageSize),
    sort: q.sort,
  })
  if (q.q) params.set('q', q.q)
  if (q.category.view === 'items') {
    if ('series' in q.category) params.set('series', String(q.category.series))
    else params.set('kind', q.category.kind)
  }
  const url = withToken(`${guestBase()}/s/browse?${params.toString()}`, token)
  const resp = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' })
  if (resp.status === 401) throw new GuestAuthError('invalid or missing token')
  if (!resp.ok) throw new Error(`browse failed: ${resp.status}`)
  return (await resp.json()) as BrowseResult
}

/** 就地预览 / 下载用的字节 URL（走只读面 `serve_local_file`，Range 语义与主页一致）。 */
export function rawUrl(itemId: number, token: string): string {
  return withToken(`${guestBase()}/s/items/${itemId}/raw`, token)
}

/** 整部剧打包下载（流式 ZIP）。 */
export function zipUrl(seriesId: number, token: string): string {
  return withToken(`${guestBase()}/s/series/${seriesId}/zip`, token)
}
