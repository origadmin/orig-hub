/**
 * BUG-1045 B 访客页 —— daemon 去 UI 后，访客站由 WEB 前端同一套构建产物渲染。
 *
 * 判据精神继承（feature-share.md §4.4 继承表，BUG-1025~1034）：
 *  - 分类不重叠（剧集 + 四类散片），计数由后端 counts 驱动；
 *  - 排序下推后端、按读法白名单、默认序 = 首项（切分类重置排序）；
 *  - 滚到底自动续且**追加**（不整块重建），topUp 补满一屏，reqSeq 丢晚到响应；
 *  - 剧集卡片本身就是浏览入口（上半就地播、下半进分集）；
 *  - 可预览三类（video/photo/audio）就地浮层，file 走下载；
 *  - 可见性用 getComputedStyle(el).display（BUG-1030），媒体真解码（BUG-1031）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import ReactDOM from 'react-dom/client'
import {
  browse,
  captureToken,
  clearToken,
  GuestAuthError,
  SERIES_SORTS,
  rawUrl,
  sortsFor,
  zipUrl,
  type BrowseEntry,
  type BrowseResult,
  type BrowseSeries,
  type GuestCategory,
} from './api/guest'
import './styles.css'

const PAGE_SIZE = 24
const PREVIEW_KINDS = new Set<string>(['video', 'photo', 'audio'])

function GuestApp() {
  const [token, setToken] = useState<string>(() => captureToken())
  const [input, setInput] = useState('')
  const [cat, setCat] = useState<GuestCategory>({ view: 'series' })
  const [sort, setSort] = useState<string>(SERIES_SORTS[0]) // 默认序 = 白名单首项（BUG-1034）
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<(BrowseSeries | BrowseEntry)[]>([])
  const [counts, setCounts] = useState<BrowseResult['counts'] | null>(null)
  const [total, setTotal] = useState(0)
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [viewer, setViewer] = useState<BrowseEntry | null>(null)
  const [seriesTitle, setSeriesTitle] = useState<string | null>(null)
  const reqSeq = useRef(0)
  const sentinel = useRef<HTMLDivElement | null>(null)
  const pageRef = useRef(1)
  const inFlight = useRef(false)
  const doneRef = useRef(false)

  const load = useCallback(
    async (append: boolean, override?: { cat?: GuestCategory; sort?: string; q?: string }) => {
      // 三个契约缺一即撒谎（BUG-1033）：①到底不再发 ②in-flight 不重入 ③reqSeq 丢晚到响应。
      if (inFlight.current) return
      if (append && doneRef.current) return
      const seq = ++reqSeq.current
      inFlight.current = true
      const useCat = override?.cat ?? cat
      const useSort = override?.sort ?? sort
      const useQ = override?.q ?? query
      const usePage = append ? pageRef.current + 1 : 1
      setLoading(true)
      setError('')
      try {
        const res = await browse(
          { category: useCat, page: usePage, pageSize: PAGE_SIZE, sort: useSort, q: useQ },
          token,
        )
        if (seq !== reqSeq.current) return
        const rows = (res.series ?? res.entries ?? []) as (BrowseSeries | BrowseEntry)[]
        setItems((prev) => (append ? [...prev, ...rows] : rows))
        setCounts(res.counts)
        setTotal(res.total)
        setSeriesTitle(res.series_title ?? null)
        pageRef.current = res.page
        const atEnd = res.page >= res.pages
        doneRef.current = atEnd
        setDone(atEnd)
      } catch (e) {
        if (seq !== reqSeq.current) return
        if (e instanceof GuestAuthError) setError('TOKEN')
        else setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (seq === reqSeq.current) {
          inFlight.current = false
          setLoading(false)
        }
      }
    },
    [cat, sort, query, token],
  )

  // 分类 / 排序 / 搜索变化 ⇒ 收起浮层并重载（load(true) 路径第一件事是 closeViewer）
  useEffect(() => {
    if (!token) return
    setViewer(null)
    void load(false, { cat, sort, q: query })
    // 刻意只依赖 token：分类/排序/搜索变化由各自的 handler 显式触发 load。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const chooseCategory = (c: GuestCategory) => {
    reqSeq.current += 1 // 丢弃在途的旧响应
    pageRef.current = 1
    doneRef.current = false
    setCat(c)
    setSort(sortsFor(c)[0]) // 默认序 = 白名单首项，切分类重置
    setQuery('')
    setSearch('')
    setViewer(null)
    void load(false, { cat: c, sort: sortsFor(c)[0], q: '' })
  }

  const chooseSort = (value: string) => {
    reqSeq.current += 1
    pageRef.current = 1
    doneRef.current = false
    setSort(value)
    setViewer(null)
    void load(false, { sort: value })
  }

  const submitSearch = () => {
    reqSeq.current += 1
    pageRef.current = 1
    doneRef.current = false
    setQuery(search)
    setViewer(null)
    void load(false, { q: search })
  }

  // 滚到底自动续：追加（不整块重建），到底不再发，inFlight 防重入，reqSeq 丢晚到响应。
  useEffect(() => {
    const el = sentinel.current
    if (!el || done || loading) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !doneRef.current && !inFlight.current) {
        void load(true)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [load, done, loading, items.length])

  // topUp：首屏一屏填不满时 observer 不会再回调（哨兵已在视口内且不再变化），
  // 主动补一页直到填满或到底。独立 effect，避免与 observer 的回调互相重入。
  useEffect(() => {
    if (loading || done || items.length === 0) return
    const fill = Math.ceil(window.innerHeight / 96)
    if (items.length < fill && !inFlight.current) {
      const t = setTimeout(() => void load(true), 100)
      return () => clearTimeout(t)
    }
  }, [load, loading, done, items.length])

  const submitToken = () => {
    captureTokenFromInput()
  }
  const captureTokenFromInput = () => {
    if (!input.trim()) return
    localStorage.setItem('orighub-share-token', input.trim())
    setToken(input.trim())
  }

  if (!token || error === 'TOKEN') {
    return (
      <div className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-4 p-6">
        <h1 className="text-xl font-semibold">局域网共享</h1>
        <p className="text-sm text-muted">请输入访问令牌以浏览共享内容。</p>
        <input
          data-testid="guest-token-input"
          type="password"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submitToken()}
          className="rounded border border-border-subtle bg-surface px-3 py-2"
          placeholder="访问令牌"
        />
        <button
          data-testid="guest-token-submit"
          type="button"
          onClick={submitToken}
          className="rounded bg-accent px-3 py-2 text-white"
        >
          进入
        </button>
        {error === 'TOKEN' && <p className="text-danger text-sm">令牌无效或已失效，请重新输入。</p>}
      </div>
    )
  }

  const catLabel = (c: GuestCategory) => {
    if (c.view === 'series') return '剧集'
    if ('series' in c) return seriesTitle || '分集'
    return { video: '视频', photo: '图片', audio: '音频', file: '其他' }[c.kind]
  }

  const canPreview = (e: BrowseEntry) => PREVIEW_KINDS.has(e.kind)

  const openViewer = (e: BrowseEntry) => {
    if (!canPreview(e)) return
    setViewer(e)
  }

  const closeViewer = () => setViewer(null)

  const stepViewer = (delta: number) => {
    const list = items.filter((it): it is BrowseEntry => 'kind' in it && canPreview(it))
    const i = list.findIndex((it) => it.id === viewer?.id)
    if (i < 0) return
    const next = list[i + delta]
    if (next) setViewer(next)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!viewer) return
      if (e.key === 'Escape') closeViewer()
      if (e.key === 'ArrowLeft') stepViewer(-1)
      if (e.key === 'ArrowRight') stepViewer(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="mx-auto max-w-6xl p-4">
      <header className="mb-4 flex flex-wrap items-center gap-2 border-b border-border-subtle pb-3">
        <h1 className="mr-3 text-lg font-semibold">共享内容</h1>
        {(['series', 'video', 'photo', 'audio', 'file'] as const).map((key) => {
          const c: GuestCategory =
            key === 'series' ? { view: 'series' } : { view: 'items', kind: key }
          const active = key === 'series' ? cat.view === 'series' : cat.view === 'items' && 'kind' in cat && cat.kind === key
          return (
            <button
              key={key}
              type="button"
              data-testid={`guest-cat-${key}`}
              data-active={active ? '1' : '0'}
              onClick={() => chooseCategory(c)}
              className={`rounded px-2 py-1 text-sm ${active ? 'bg-accent text-white' : 'bg-surface-2'}`}
            >
              {{ series: '剧集', video: '视频', photo: '图片', audio: '音频', file: '其他' }[key]}
              {counts ? ` ${counts[key]}` : ''}
            </button>
          )
        })}
        <button
          type="button"
          data-testid="guest-token-clear"
          onClick={() => {
            clearToken()
            setToken('')
          }}
          className="ml-auto text-sm text-muted"
        >
          退出
        </button>
      </header>

      <div className="mb-3 flex flex-wrap gap-2">
        <input
          data-testid="guest-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submitSearch()}
          placeholder="搜索"
          className="rounded border border-border-subtle bg-surface px-3 py-1.5 text-sm"
        />
        <button type="button" data-testid="guest-search-submit" onClick={submitSearch} className="rounded bg-surface-2 px-3 py-1.5 text-sm">
          搜索
        </button>
        <select
          data-testid="guest-sort"
          value={sort}
          onChange={(e) => chooseSort(e.target.value)}
          className="rounded border border-border-subtle bg-surface px-2 py-1.5 text-sm"
        >
          {sortsFor(cat).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <span className="ml-auto self-center text-sm text-muted" data-testid="guest-load-state">
          {counts ? `已加载 ${items.length} / 共 ${total} 项` : ''}
          {done && total > 0 ? ` · 已全部加载 · 共 ${total} 项` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="guest-grid">
        {items.map((it) => {
          if ('episode_count' in it) {
            const s = it as BrowseSeries
            return (
              <div key={`s${s.id}`} className="rounded border border-border-subtle p-3" data-testid="guest-series-card" data-series-id={s.id}>
                <button
                  type="button"
                  data-testid="guest-series-play"
                  onClick={() => {
                    setCat({ view: 'items', series: s.id })
                    setSort(sortsFor({ view: 'items', series: s.id })[0])
                    void load(false, { cat: { view: 'items', series: s.id }, sort: sortsFor({ view: 'items', series: s.id })[0] })
                  }}
                  className="block w-full text-left"
                >
                  {s.title}
                </button>
                <div className="mt-2 flex items-center justify-between text-xs text-muted">
                  <button type="button" data-testid="guest-series-open" onClick={() => {
                    setCat({ view: 'items', series: s.id })
                    void load(false, { cat: { view: 'items', series: s.id } })
                  }}>{s.episode_count} 集 · 查看分集</button>
                  <a data-testid="guest-series-zip" href={zipUrl(s.id, token)} className="text-accent">打包</a>
                </div>
              </div>
            )
          }
          const e = it as BrowseEntry
          const preview = canPreview(e)
          const Tag = preview ? 'button' : 'div'
          return (
            <div key={`i${e.id}`} className="flex flex-col gap-2 rounded border border-border-subtle p-3">
              <Tag
                {...(preview ? { type: 'button' as const, onClick: () => openViewer(e) } : {})}
                data-testid="guest-item"
                data-item-id={e.id}
                data-kind={e.kind}
                className="truncate text-left text-sm"
              >
                {e.title || e.file_path?.split('/').pop() || `#${e.id}`}
              </Tag>
              <a href={rawUrl(e.id, token)} data-testid="guest-item-download" className="self-start text-xs text-accent">下载</a>
            </div>
          )
        })}
      </div>

      <div ref={sentinel} data-testid="guest-sentinel" className="h-8" />
      {loading && <p className="text-sm text-muted" data-testid="guest-loading">加载中…</p>}
      {error && error !== 'TOKEN' && <p className="text-danger text-sm" data-testid="guest-error">{error}</p>}

      {/* 就地浏览浮层：可见性用 display，不用 hidden 属性（BUG-1030） */}
      <div
        data-testid="guest-viewer"
        data-open={viewer ? '1' : '0'}
        style={{ display: viewer ? 'grid' : 'none' }}
        className="fixed inset-0 z-50 place-items-center bg-black/80 p-6"
      >
        {viewer && (
          <div className="flex max-h-full w-full max-w-4xl flex-col gap-3" data-testid="guest-viewer-stage">
            <div className="flex items-center justify-between text-white">
              <span>{catLabel(cat)} · {viewer.title}</span>
              <button type="button" data-testid="guest-viewer-close" onClick={closeViewer}>关闭</button>
            </div>
            {viewer.kind === 'video' && (
              <video
                data-testid="guest-viewer-media"
                src={rawUrl(viewer.id, token)}
                controls
                autoPlay
                className="max-h-[70vh] w-full"
              />
            )}
            {viewer.kind === 'photo' && (
              <img data-testid="guest-viewer-media" src={rawUrl(viewer.id, token)} alt="" className="max-h-[70vh] object-contain" />
            )}
            {viewer.kind === 'audio' && (
              <audio data-testid="guest-viewer-media" src={rawUrl(viewer.id, token)} controls autoPlay className="w-full" />
            )}
            <div className="flex justify-center gap-3 text-white">
              <button type="button" data-testid="guest-viewer-prev" onClick={() => stepViewer(-1)}>上一项</button>
              <a href={rawUrl(viewer.id, token)} data-testid="guest-viewer-download" className="text-accent">下载</a>
              <button type="button" data-testid="guest-viewer-next" onClick={() => stepViewer(1)}>下一项</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default GuestApp

// 访客页是独立 HTML 入口（guest.html），必须自己挂载 —— 不能依赖 main.tsx。
const root = document.getElementById('root')
if (root) {
  ReactDOM.createRoot(root).render(
    <GuestApp />,
  )
}
