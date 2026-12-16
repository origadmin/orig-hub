/**
 * `TemplateRenderer` —— 声明式模板 → 既有组件的**唯一映射**（BUG-848 §3.3）。
 *
 * 裁定真源：`docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md` §3.3
 * ——「`TemplateRenderer` 只是**类型 → 现有组件**的映射，不新建视觉体系」。
 *
 * 因此本文件**不定义任何新视觉**：只把 `layout` 分派到四个内置布局
 * （`table` / `detail` / `form` / `dashboard`），把 `type` 映射到 `components/ui`
 * 里已有的原子件（`Badge` / `Progress` / `Button` / `SectionCard`），
 * 页面留白与四件套 testid 一律交给 `PageTemplate`。
 *
 * 安全边界（数据层，不是靠「插件守规矩」）：
 *   1. 模板里没有任何可执行通道 —— 没有 `js`/`script`/`eval` 的读取，只按 JSON 渲染；
 *   2. 所有请求路径必须落在 `/api/plugin/<id>/`（`pluginRequest` 直接 reject 越界路径）；
 *   3. 未知 `type` / 未知 `layout` 一律**报错而不是猜**（猜出来的渲染 = 静默错误）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from '../i18n'
import type {
  PluginIngestFlow,
  PluginTemplate,
  PluginTemplateAction,
  PluginTemplateColumn,
  PluginTemplateField,
  PluginTemplateGroup,
  PluginTemplateTile,
} from '../api/daemon'
import { daemonBase, httpStatusOf, pluginRequest } from '../api/daemon'
import type { ViewerItem } from '../types'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { DialogShell } from '../components/ui/dialog'
import { Progress } from '../components/ui/progress'
import { SectionCard } from '../components/ui/section-card'
import { NativeSelect } from '../components/ui/select'
import { Input } from '../components/ui/input'
import { TOOLBAR_FIELD_HEIGHT } from '../components/ui/clearable-input'
import { PageError } from './PageTemplate'

/** 组件白名单（与服务端 `plugins::UI_COMPONENT_TYPES` 同一份口径）。 */
const COMPONENT_TYPES = [
  'title',
  'text',
  'badge',
  'progress',
  'callout',
  'table',
  'form',
  'markdown',
  'code',
  'list',
  'link',
  'button',
  'bytes',
  'number',
  'date',
  'image',
] as const

type ComponentType = (typeof COMPONENT_TYPES)[number]

function isComponentType(t: string | undefined): t is ComponentType {
  return !!t && (COMPONENT_TYPES as readonly string[]).includes(t)
}

const BADGE_VARIANT: Record<string, 'default' | 'secondary' | 'success' | 'warning' | 'danger'> = {
  running: 'default',
  active: 'default',
  queued: 'secondary',
  idle: 'secondary',
  done: 'success',
  complete: 'success',
  completed: 'success',
  warning: 'warning',
  paused: 'warning',
  error: 'danger',
  failed: 'danger',
  cancelled: 'secondary',
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

function formatDate(v: unknown): string {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n <= 0) return '—'
  // 秒 / 毫秒都接受：模板作者不该被时间单位绊倒（>1e12 视为毫秒）。
  const ms = n > 1e12 ? n : n * 1000
  return new Date(ms).toLocaleString()
}

/**
 * BUG-1143：点分取值路径。数组末项用 `-1`（`episodes.-1.ep`），
 * 让插件只声明数据形状，宿主不认具体业务字段。取不到返回 undefined，绝不猜。
 */
function pickPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj
  for (const seg of path.split('.')) {
    if (Array.isArray(cur)) {
      const i = seg === '-1' ? cur.length - 1 : Number(seg)
      if (!Number.isInteger(i) || i < 0 || i >= cur.length) return undefined
      cur = cur[i]
    } else if (cur && typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[seg]
    } else {
      return undefined
    }
  }
  return cur
}

/** `$row.x` / `$form.x` 是取值引用，不是模板语言；递归展开，未命中的引用保留原串以便排查。 */
function resolveRefs<T>(value: T, row: Record<string, unknown>, form?: Record<string, unknown>): T {
  if (typeof value === 'string') {
    if (value.startsWith('$row.')) {
      const v = pickPath(row, value.slice(5))
      return (v === undefined ? value : v) as T
    }
    if (value.startsWith('$form.') && form) {
      const v = pickPath(form, value.slice(6))
      return (v === undefined ? value : v) as T
    }
    return value
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, row, form)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = resolveRefs(v, row, form)
    return out as T
  }
  return value
}

/**
 * 路径里的内嵌引用（`/x?chatId=$row.chatId`）与 body 里的整值引用不同：
 * 整值 `$row.k` 由 resolveRefs 处理，内嵌必须先做字符串替换，否则会把
 * `$row.chatId` 原样发给插件 —— 服务器拿到字面量后 404，界面只显示「请确认入库范围」。
 */
function resolvePathRefs(path: string, row: Record<string, unknown>, form?: Record<string, unknown>): string {
  return path.replace(/\$(row|form)\.([A-Za-z_][A-Za-z0-9_.]*)/g, (whole, scope: string, keyPath: string) => {
    const v = pickPath(scope === 'row' ? row : form, keyPath)
    return v === undefined || v === null ? whole : encodeURIComponent(String(v))
  })
}

/** 下钻页的 dataSource 可用 `{key}` 引用上下文（如 `{chatId}`）；未给出的占位保持原样。 */
function applyContext(path: string, context?: Record<string, unknown>): string {
  return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, key: string) => {
    const v = context?.[key]
    return v === undefined || v === null ? whole : encodeURIComponent(String(v))
  })
}

function renderValue(type: string | undefined, value: unknown): React.ReactNode {
  if (value === null || value === undefined || value === '') {
    return <span className="text-fg-soft">—</span>
  }
  switch (type) {
    case 'badge':
      return <Badge variant={BADGE_VARIANT[String(value)] ?? 'secondary'}>{String(value)}</Badge>
    case 'progress': {
      const p = Number(value)
      return (
        <div className="flex min-w-[6rem] items-center gap-2">
          <Progress value={Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0} />
          <span className="shrink-0 text-xs text-fg-soft">
            {Number.isFinite(p) ? `${Math.round(p)}%` : '—'}
          </span>
        </div>
      )
    }
    case 'bytes':
      return <span className="tabular-nums">{formatBytes(Number(value))}</span>
    case 'number':
      return <span className="tabular-nums">{String(value)}</span>
    case 'date':
      return <span className="tabular-nums">{formatDate(value)}</span>
    case 'code':
      return <code className="rounded bg-surface-2 px-1 py-0.5 text-xs">{String(value)}</code>
    case 'link':
      return (
        <a className="text-accent underline" href={String(value)} rel="noreferrer" target="_blank">
          {String(value)}
        </a>
      )
    case 'markdown':
      // 白名单里明确写了「超出白名单走 markdown/code 兜底」，但**不做 HTML 注入**：
      // 渲染成等宽文本，宁可少渲染也不给 XSS 开口子。
      return <pre className="whitespace-pre-wrap break-words text-xs">{String(value)}</pre>
    case 'image': {
      // BUG-1116：插件只能交回宿主代理路径，不能把宿主变成任意 URL 的图片代理。
      const src = String(value)
      if (!src.startsWith('/api/plugin/')) return <span className="text-fg-soft">—</span>
      return (
        <img
          src={`${daemonBase()}${src}`}
          alt=""
          loading="lazy"
          className="h-12 w-16 shrink-0 rounded border border-border-subtle object-cover"
          data-testid="plugin-cell-image"
        />
      )
    }
    default:
      return <span className="break-words">{String(value)}</span>
  }
}

interface RendererProps {
  /** 插件 id：既是路径命名空间，也是 action 归属。 */
  pluginId: string
  template: PluginTemplate
  /** 页面标签（侧栏名），用于表单提交后的提示等。 */
  pageTitle?: string
  /** form 页保存成功后的回调（如配置保存后切回浏览页并刷新）。 */
  onAfterSave?: () => void
  /** BUG-1098：插件声明了 config 页（由 PluginPage 从 pages 派生，零逐插件分支）。 */
  configAvailable?: boolean
  /** 点击「去配置」后由宿主切页；无 config 页时调用方不传。 */
  onOpenConfig?: () => void
  /** BUG-1106：intent=preview 的动作把插件返回的 viewer 交给唯一播放器。 */
  onOpenViewer?: (v: { items: ViewerItem[]; index: number; title?: string; continuous?: boolean }) => void
  /** BUG-1142：intent=drill 把行上下文交给插件页；宿主不知道任何插件业务字段。 */
  context?: Record<string, unknown>
  onNavigate?: (page: string, params: Record<string, unknown>) => void
}

/**
 * 四布局渲染器。数据源拉取、动作提交、错误呈现都在这一层统一，
 * 布局之间只差「怎么摆」——这正是「插件只出声明」的落点。
 */
export function TemplateRenderer({ pluginId, template, pageTitle, onAfterSave, configAvailable, onOpenConfig, onOpenViewer, context, onNavigate }: RendererProps) {
  const { t } = useTranslation()
  const [data, setData] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined)
  const [actionResult, setActionResult] = useState<string | null>(null)
  // BUG-1106/1107：忙态必须按「行 + 动作」记账。用单个 action id 会让点击一行的播放
  // 把 20 行的播放全锁住，用户看到的就是「两态互斥 / 点击无对应进入」。
  const [busyKeys, setBusyKeys] = useState<Set<string>>(new Set())
  // BUG-1116：可翻页数据源的页码是宿主状态，不允许写死在路径模板里。
  const [page, setPage] = useState(1)
  /**
   * BUG-1150：列表查询筛选（基础能力）。对**已加载行**本地过滤，不依赖源站搜索端点 ——
   * 插件只声明 list/detail/playback 三个路径，无 search 契约，假装源站支持搜索是错的。
   * card/table 布局默认给搜索框；`template.search` 可自定义占位文案与匹配字段。
   */
  const [query, setQuery] = useState('')
  const searchable = (template.layout === 'card' || template.layout === 'table')
  const dataPath = template.dataSource?.path
    ? applyContext(template.dataSource.path, context)
    : template.dataSource?.path
  const pagination = template.dataSource?.pagination === true
  /** BUG-1143：ingest 流程是独立容器，点击不提交、不留「已提交」单行提示。 */
  const [ingest, setIngest] = useState<{ action: PluginTemplateAction; row: Record<string, unknown>; label: string } | null>(null)
  /**
   * BUG-1140：card 布局改用无限滚动（无极翻页）——触底自动加载下一页并 append。
   * table 布局保留传统上一页/下一页（表格行定位需要稳定页码，用户只在线流卡片报此问题）。
   * 两者共用同一个 `load(targetPage, append)`，数据源契约零变化。
   */
  const infiniteScroll = pagination && template.layout === 'card'
  const loadingRef = useRef(false)
  // 记录 effect 已经整页加载过的页码；追加模式由 observer 直接调 load，不经过 effect。
  const lastFullLoadPageRef = useRef(0)

  useEffect(() => {
    setPage(1)
    lastFullLoadPageRef.current = 0
  }, [dataPath])

  const load = useCallback(async (targetPage: number, append = false) => {
    if (!dataPath) {
      setData(null)
      return
    }
    const path = dataPath.replace(/\{page\}/g, String(targetPage))
    setLoading(true)
    loadingRef.current = true
    setError(null)
    setErrorStatus(undefined)
    try {
      const body = await pluginRequest<unknown>(pluginId, path)
      if (append) {
        // 追加模式：把新页 items 接到现有 items 之后，按行 key 去重（并发/重复触发不产生双份）。
        setData((prev: unknown) => {
          const prevItems = Array.isArray(prev)
            ? prev
            : (prev && typeof prev === 'object' && Array.isArray((prev as { items?: unknown }).items))
              ? (prev as { items: unknown[] }).items
              : []
          const nextItems = Array.isArray(body)
            ? body
            : (body && typeof body === 'object' && Array.isArray((body as { items?: unknown }).items))
              ? (body as { items: unknown[] }).items
              : []
          if (!Array.isArray(body) && body && typeof body === 'object') {
            const merged = { ...(body as Record<string, unknown>) }
            const seen = new Set(prevItems.map((it) => String((it as Record<string, unknown>)?.id ?? '')))
            const deduped = nextItems.filter((it) => {
              const key = String((it as Record<string, unknown>)?.id ?? '')
              if (!key || seen.has(key)) return false
              seen.add(key)
              return true
            })
            merged.items = [...prevItems, ...deduped]
            return merged
          }
          return [...prevItems, ...nextItems]
        })
      } else {
        setData(body)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setErrorStatus(httpStatusOf(e))
      if (!append) setData(null)
    } finally {
      setLoading(false)
      loadingRef.current = false
    }
  }, [pluginId, dataPath])

  // 首屏 / 传统翻页：整页替换；无限滚动的第 2 页起：追加（observer 只推进 page，加载统一在这里）。
  useEffect(() => {
    if (lastFullLoadPageRef.current === page) return
    const append = infiniteScroll && lastFullLoadPageRef.current > 0 && page > lastFullLoadPageRef.current
    lastFullLoadPageRef.current = page
    void load(page, append)
  }, [load, page, infiniteScroll])

  const runAction = useCallback(
    async (a: PluginTemplateAction, key: string, label: string, row: Record<string, unknown> = {}) => {
      setError(null)
      setErrorStatus(undefined)
      // BUG-1142：drill 是声明式下钻，不是 HTTP 动作；页 id 与参数都来自模板声明。
      if (a.intent === 'drill') {
        if (!a.drill?.page || !onNavigate) {
          setError(`${label}: drill intent needs a declared page and a host navigation target`)
          return
        }
        onNavigate(a.drill.page, resolveRefs(a.drill.params ?? {}, row) as Record<string, unknown>)
        return
      }
      // BUG-1143：ingest 必须先进入流程容器，绝不在这里 POST、绝不弹一行结果。
      if (a.intent === 'ingest') {
        if (!a.flow?.submitPath || !Array.isArray(a.flow.fields)) {
          setError(`${label}: ingest intent needs flow.submitPath and flow.fields`)
          return
        }
        setIngest({ action: a, row, label })
        return
      }
      setBusyKeys((prev) => new Set(prev).add(key))
      // BUG-1121 / 九点反馈第7点：preview（点击→播放）是单步动作，播放器立即打开，
      // 不再显示"已提交：X"这种无语义中间态；有结果的动作（ingest）才给提交反馈。
      if (a.intent !== 'preview') setActionResult(`已提交：${label}`)
      else setActionResult(null)
      try {
        const result = await pluginRequest<Record<string, unknown> | null>(pluginId, a.path, {
          method: a.method ?? 'POST',
          body: a.body ? JSON.stringify(a.body) : undefined,
          headers: a.body ? { 'content-type': 'application/json' } : undefined,
        })
        // BUG-1106/1107：宿主只认声明式 intent，不认插件 id/业务端点名。
        if (a.intent === 'preview') {
          const viewer = result && typeof result === 'object' ? result.viewer : undefined
          const items = viewer && typeof viewer === 'object'
            ? (viewer as { items?: unknown }).items
            : undefined
          if (!onOpenViewer || !Array.isArray(items) || items.length === 0) {
            throw new Error(`${label}: preview intent did not return a viewer`)
          }
          onOpenViewer(viewer as { items: ViewerItem[]; index: number; title?: string; continuous?: boolean })
        }
        // BUG-1121 / 第7点：preview 已打开播放器，不再把插件的"首集加载中"等
        // 无语义进度文案写回结果区；中间态对用户无决策价值 ⇒ 静默。
        if (a.intent === 'preview') {
          setActionResult(null)
        } else {
          const message = result && typeof result.message === 'string'
            ? result.message
            : `${label} 已完成`
          setActionResult(message)
        }
        await load(page)
      } catch (e) {
        const status = httpStatusOf(e)
        const message = `${label}: ${e instanceof Error ? e.message : String(e)}`
        // 422 仍需保留插件配置引导（BUG-1099），其余失败在结果区直出。
        if (status === 422) {
          setError(message)
          setErrorStatus(status)
          setActionResult(null)
        } else {
          setActionResult(`失败：${message}`)
        }
      } finally {
        setBusyKeys((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    },
    [onOpenViewer, onNavigate, pluginId, load, page],
  )

  const rows = useMemo(() => {
    if (Array.isArray(data)) return data as Record<string, unknown>[]
    const items = (data as { items?: unknown } | null)?.items
    return Array.isArray(items) ? (items as Record<string, unknown>[]) : []
  }, [data])
  /** BUG-1150：关键字本地筛选。默认扫标题/标签/简介 + 所有声明列；可经 search.fields 收窄。 */
  const filteredRows = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    if (!q) return rows
    const fields = template.search?.fields?.length
      ? template.search.fields
      : [...new Set(['title', 'tagsText', 'desc', ...(template.columns ?? []).map((c) => c.key)])]
    return rows.filter((row) => fields.some((f) => {
      const v = row?.[f]
      return v != null && String(v).toLocaleLowerCase().includes(q)
    }))
  }, [rows, query, template.search, template.columns])
  // 插件响应自带分页事实；缺字段时按“本页满页可能还有”保守处理，不多也不少。
  const pageMeta = (data && typeof data === 'object' ? data : {}) as {
    page?: number
    pageSize?: number
    total?: number
    hasMore?: boolean
  }
  // BUG-1140：追加模式下 rows 是累积的，不能用 `rows.length >= pageSize` 兜底（会永远 hasMore）。
  // 插件响应必须给 hasMore 真源；缺字段时追加模式保守视为无更多（宁可少加载，不无限请求）。
  const hasMore = pageMeta.hasMore ?? (infiniteScroll ? false : rows.length >= (pageMeta.pageSize ?? rows.length))
  const totalPages = typeof pageMeta.total === 'number' && pageMeta.total >= 0 && (pageMeta.pageSize ?? 0) > 0
    ? Math.max(1, Math.ceil(pageMeta.total / Number(pageMeta.pageSize)))
    : null

  /**
   * BUG-1140：无限滚动哨兵。观察器只观察一个 1px 元素，触底即加载下一页并追加。
   * - 依赖 hasMore/loading/page：加载中或已无更多时不触发；
   * - observer 在 infiniteScroll=false 时断开，不干扰 table 的传统翻页；
   * - 服务端 hasMore 是终止真源（append 后 pageMeta 被换成最新页，false 即停）。
   */
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!infiniteScroll) return
    const el = sentinelRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (!entries[0]?.isIntersecting) return
      if (loadingRef.current || !hasMore) return
      loadingRef.current = true // 立即置位，防止 observer 在 setLoading 生效前重复触发
      setPage((p) => p + 1) // 加载统一由上方 effect 承担（append 模式），避免双重请求
    }, { rootMargin: '200px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [infiniteScroll, hasMore, page, load])

  // BUG-1098/1099：422 = 插件声明的必备前置条件未满足（如 baseUrl 未配置）。
  // 只凭 pages 元数据决定给不给「去配置」入口，宿主零逐插件分支；
  // 没有 config 页的插件仍走原错误态，不许无中生有按钮。
  // 状态码走结构化字段：入库动作会给错误串加「入库: 」前缀，读开头必然判丢。
  const needsConfig = Boolean(configAvailable && onOpenConfig && errorStatus === 422)

  /**
   * BUG-1141：哨兵必须住在**真正滚动的那个容器里**（CardLayout 的 grid）。
   * 旧实现把它放在 grid 之外的外壳末尾：grid 内部 `overflow-auto` 滚动时哨兵
   * 纹丝不动，IntersectionObserver 永远等不到「触底」⇒ 页面显示「滚动加载更多」
   * 却永远停在第一页（真机截图已复现：已加载 100 条 / 共 538 条）。
   */
  const infiniteSentinel = infiniteScroll && hasMore ? (
    <div
      ref={sentinelRef}
      className="h-px w-full shrink-0"
      style={{ gridColumn: '1 / -1' }}
      data-testid="plugin-infinite-sentinel"
      aria-hidden="true"
    />
  ) : null

  if (!isLayout(template.layout)) {
    return (
      <PageError
        testId="plugin-render-error"
        message={`unsupported layout \`${String(template.layout)}\` (allowed: table / detail / form / dashboard / card)`}
      />
    )
  }

  // BUG-1245 C4/C7：错误态独占渲染。旧实现把 error、loading、空态、分页状态并排，
  // 用户同一屏既看到「加载中」又看到「暂无数据」，无法判断该重试还是该等。
  if (error) {
    return (
      <PageError
        testId="plugin-error"
        message={needsConfig ? t('plugin.error.needsConfig') : error}
        retryLabel="重试"
        onRetry={() => void load(page)}
        actionLabel={needsConfig ? t('plugin.error.openConfig') : undefined}
        onAction={needsConfig ? onOpenConfig : undefined}
        actionTestId="plugin-config-cta"
      />
    )
  }
  if (loading && !data) {
    return (
      <div className="text-xs text-fg-soft" data-testid="plugin-loading">
        加载中…
      </div>
    )
  }

  return (
    <>
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid={`plugin-page-${template.layout}`}>
      {/*
        BUG-1135：此处不再渲染 template.title 标题。页面标题唯一落点是工具栏
        （ContextBar > ViewTitle，文案取 pluginNav）；pageTitle prop 仅保留给 form 布局的
        SectionCard 节标题（TemplateRenderer 内部），与页面标题是两回事。
      */}
      {actionResult ? (
        <div
          role="status"
          data-testid="plugin-action-result"
          className="rounded-md border border-border-subtle bg-surface-2 px-3 py-2 text-xs text-fg-mid"
        >
          {actionResult}
        </div>
      ) : null}
      {/* BUG-1150：列表查询筛选栏。card/table 通用能力，零逐插件分支；
          对已加载行本地过滤，源站不需要搜索端点。 */}
      {searchable && !error ? (
        <div className="flex shrink-0 items-center gap-2" data-testid="plugin-search-bar">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={template.search?.placeholder ?? t('plugin.searchPlaceholder')}
            aria-label={t('plugin.searchPlaceholder')}
            data-testid="plugin-search-input"
            className={`${TOOLBAR_FIELD_HEIGHT} min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-1 px-2.5 text-[12px] text-fg-strong outline-none placeholder:text-fg-soft focus:border-accent`}
          />
          {query.trim() ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              data-testid="plugin-search-clear"
              className="shrink-0 text-[12px] text-accent hover:underline"
            >
              {t('common.clear')}
            </button>
          ) : null}
          <span className="shrink-0 text-[11px] text-fg-soft" data-testid="plugin-search-count">
            {query.trim() ? `${filteredRows.length}/${rows.length}` : `${rows.length}`}
          </span>
        </div>
      ) : null}
      {template.layout === 'table' ? (
        <TableLayout
          rows={filteredRows}
          columns={template.columns ?? []}
          actions={template.actions ?? []}
          busyKeys={busyKeys}
          onAction={runAction}
        />
      ) : null}
      {template.layout === 'card' ? (
        <CardLayout
          rows={filteredRows}
          columns={template.columns ?? []}
          actions={template.actions ?? []}
          busyKeys={busyKeys}
          onAction={runAction}
          /* BUG-1245 C7：空态原因由宿主状态派生，插件零感知。 */
          emptyReason={needsConfig ? 'config' : 'empty'}
          /* BUG-1150：筛选态不追加下一页，否则过滤结果被新页覆盖、计数失真。 */
          sentinel={query.trim() ? null : infiniteSentinel}
        />
      ) : null}
      {template.layout === 'detail' ? (
        <DetailLayout data={data} groups={template.groups ?? []} />
      ) : null}
      {template.layout === 'form' ? (
        <FormLayout
          pluginId={pluginId}
          fields={template.fields ?? []}
          data={data}
          actions={template.actions ?? []}
          submitPath={dataPath}
          pageTitle={pageTitle}
          onDone={() => {
            void load(page)
            onAfterSave?.()
          }}
        />
      ) : null}
      {template.layout === 'dashboard' ? (
        <DashboardLayout data={data} tiles={template.tiles ?? []} actions={template.actions ?? []} busyKeys={busyKeys} onAction={runAction} />
      ) : null}
      {/* BUG-1131：分页条是「列表类布局的共用控件」，不隶属 table。card 布局同样需要翻页，
          两组 testid 保持不变，1116/1118 验收只迁 DOM 选择器、不改契约。 */}
      {pagination && (template.layout === 'table' || template.layout === 'card') ? (
        <div className="flex shrink-0 items-center justify-between gap-2" data-testid="plugin-pagination">
          <span className="text-[11px] text-fg-soft" data-testid="plugin-page-status">
            {infiniteScroll
              ? `已加载 ${rows.length} 条${hasMore ? ' · 滚动加载更多' : ''}${typeof pageMeta.total === 'number' ? ` · 共 ${pageMeta.total} 条` : ''}`
              : `第 ${pageMeta.page ?? page} 页 · 本页 ${rows.length} 条${typeof pageMeta.total === 'number' ? ` · 共 ${pageMeta.total} 条` : ''}${totalPages ? ` · 共 ${totalPages} 页` : ''}`}
          </span>
          {!infiniteScroll ? (
            <div className="flex items-center gap-1">
              {page > 1 ? (
                <Button
                  size="xs"
                  variant="secondary"
                  data-testid="plugin-page-prev"
                  disabled={loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
              ) : null}
              {hasMore ? (
                <Button
                  size="xs"
                  variant="secondary"
                  data-testid="plugin-page-next"
                  disabled={loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  下一页
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {/* BUG-1141：哨兵由 CardLayout 渲染在滚动 grid 内部，外壳不再放第二份。 */}
    </div>
      {ingest ? (
        <IngestFlowDialog
          pluginId={pluginId}
          flow={ingest.action.flow as PluginIngestFlow}
          row={ingest.row}
          label={ingest.label}
          onClose={() => setIngest(null)}
        />
      ) : null}
    </>
  )
}

function isLayout(v: string): v is PluginTemplate['layout'] {
  return v === 'table' || v === 'detail' || v === 'form' || v === 'dashboard' || v === 'card'
}

interface IngestTaskRow {
  id?: string
  status?: string
  progress?: number
  note?: string
}

/**
 * BUG-1143：零 JS 插件的标准入库流程容器。
 *
 * 不是「toast + 一行结果」：详情 → 可编辑字段 → 显式确认 → 任务真源轮询，
 * 四步都在同一个可见面板里。宿主只认 `flow` 声明，不知道插件业务端点/集数字段。
 * 关闭仍守 DialogShell 的三条路（✕ / Esc / 显式按钮），遮罩不关闭（BUG-560）。
 */
function IngestFlowDialog(props: {
  pluginId: string
  flow: PluginIngestFlow
  row: Record<string, unknown>
  label: string
  onClose: () => void
}) {
  const { pluginId, flow, row, label, onClose } = props
  const [detail, setDetail] = useState<unknown>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [form, setForm] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const f of flow.fields) init[f.key] = f.default === undefined || f.default === null ? '' : String(f.default)
    return init
  })
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  /** BUG-1149：异步入库的 taskId —— /tasks 含历史任务，"任一 done 就停"会误判。
     精确跟踪本次提交的 taskId 才能看到真实进度与终态。 */
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null)
  const [tasks, setTasks] = useState<IngestTaskRow[]>([])
  const [taskError, setTaskError] = useState<string | null>(null)

  useEffect(() => {
    if (!flow.detailPath) return
    let alive = true
    void pluginRequest<unknown>(pluginId, resolvePathRefs(flow.detailPath, row))
      .then((body) => {
        if (!alive) return
        setDetail(body)
        // `from` 是详情内的点分路径；-1 = 数组末项。只填空值，用户输入优先。
        setForm((prev) => {
          const next = { ...prev }
          for (const f of flow.fields) {
            if (!f.from || next[f.key]) continue
            const v = pickPath(body, f.from)
            if (v !== undefined && v !== null) next[f.key] = String(v)
          }
          return next
        })
      })
      .catch((e: unknown) => {
        if (alive) setDetailError(e instanceof Error ? e.message : String(e))
      })
    return () => { alive = false }
  }, [flow.detailPath, flow.fields, pluginId, row])

  useEffect(() => {
    if (!flow.tasksPath || !result) return
    let alive = true
    let timer: number | undefined
    // BUG-1149：异步入库可达数分钟，60 轮 × 1s 会把还在跑的任务掐断。
    // 改用总时长上限 10 分钟（与 plugin.toml timeout_ms 对齐），轮询到终态即停。
    const deadline = Date.now() + 10 * 60 * 1000
    const interval = Math.max(200, Math.min(5000, flow.pollMs ?? 1000))
    const tick = async () => {
      if (!alive) return
      try {
        const body = await pluginRequest<{ rows?: IngestTaskRow[] }>(
          pluginId,
          resolvePathRefs(flow.tasksPath as string, row, form),
        )
        if (!alive) return
        const rows = Array.isArray(body?.rows) ? body.rows : []
        setTasks(rows)
        setTaskError(null)
        /* BUG-1149：只认本次提交的 taskId 的终态；没有 id 时退回"最新一条"，
           绝不被历史 done 任务骗停（旧逻辑"任一 done 就停"必然第一次就误判）。 */
        const mine = activeTaskId ? rows.find((t) => t.id === activeTaskId) : rows[0]
        if (mine && (mine.status === 'done' || mine.status === 'error' || mine.status === 'failed')) return
      } catch (e) {
        if (alive) setTaskError(e instanceof Error ? e.message : String(e))
        return
      }
      if (Date.now() < deadline) timer = window.setTimeout(() => void tick(), interval)
    }
    timer = window.setTimeout(() => void tick(), interval)
    return () => { alive = false; if (timer !== undefined) window.clearTimeout(timer) }
  }, [flow.tasksPath, flow.pollMs, pluginId, row, form, result, activeTaskId])

  const submit = async () => {
    setSubmitting(true)
    setResult(null)
    setTasks([])
    setTaskError(null)
    setActiveTaskId(null)
    try {
      const body = await pluginRequest<Record<string, unknown> | null>(pluginId, resolvePathRefs(flow.submitPath, row, form), {
        method: 'POST',
        body: JSON.stringify(resolveRefs(flow.submitBody ?? {}, row, form)),
        headers: { 'content-type': 'application/json' },
      })
      // BUG-1149：异步入库返回 taskId，精确跟踪它而非历史任务。
      const taskId = body && typeof body.taskId === 'string' ? body.taskId : null
      setActiveTaskId(taskId)
      const message = body && typeof body.message === 'string' ? body.message : '入库请求已完成'
      setResult(message)
      if (!flow.tasksPath) setTasks([])
    } catch (e) {
      setResult(`失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSubmitting(false)
    }
  }

  const detailTitle = detail && typeof detail === 'object' ? (detail as { title?: unknown }).title : undefined
  const episodeCount = detail && typeof detail === 'object'
    ? (detail as { episodes?: unknown }).episodes
    : undefined

  return (
    <DialogShell
      title={flow.title ?? label}
      onClose={onClose}
      testId="plugin-ingest-dialog"
      panelTestId="plugin-ingest-panel"
      shellClassName="w-full max-w-2xl"
    >
      <div className="max-h-[80vh] overflow-auto rounded-lg border border-border-subtle bg-surface p-5">
        <h2 className="pr-8 text-base font-semibold text-fg-strong" data-testid="plugin-ingest-heading">
          {flow.title ?? label}
        </h2>
        <p className="mt-1 text-xs text-fg-soft" data-testid="plugin-ingest-detail">
          {detailError
            ? `详情读取失败：${detailError}`
            : detailTitle
              ? `${String(detailTitle)}${Array.isArray(episodeCount) ? ` · 共 ${episodeCount.length} 集` : ''}`
              : '请确认入库范围'}
        </p>
        <div className="mt-4 flex flex-col gap-3">
          {flow.fields.map((f) => (
            <label key={f.key} className="flex items-center gap-3 text-xs text-fg-mid">
              <span className="w-20 shrink-0">{f.label ?? f.key}</span>
              <Input
                type={f.type === 'number' ? 'number' : 'text'}
                value={form[f.key] ?? ''}
                disabled={submitting}
                data-testid={`plugin-ingest-field-${f.key}`}
                onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <Button size="xs" variant="secondary" data-testid="plugin-ingest-cancel" onClick={onClose}>取消</Button>
          <Button
            size="xs"
            data-testid="plugin-ingest-submit"
            disabled={submitting || Boolean(detailError)}
            aria-busy={submitting}
            onClick={() => void submit()}
          >
            {submitting ? '入库中…' : '确认入库'}
          </Button>
        </div>
        {result ? (
          <div role="status" className="mt-4 rounded-md border border-border-subtle bg-surface-2 px-3 py-2 text-xs text-fg-mid" data-testid="plugin-ingest-result">
            {result}
          </div>
        ) : null}
        {flow.tasksPath && result ? (
          <div className="mt-4" data-testid="plugin-ingest-task-list">
            <div className="mb-2 text-xs font-medium text-fg-strong">入库任务</div>
            {taskError ? <div className="text-xs text-danger">{taskError}</div> : null}
            {tasks.length === 0 ? <div className="text-xs text-fg-soft">任务状态加载中…</div> : null}
            {tasks.map((task) => (
              <div key={task.id ?? String(task)} className="mb-1 flex items-center gap-2 text-xs" data-testid={`plugin-ingest-task-${String(task.id ?? '')}`}>
                <Badge variant={task.status === 'done' ? 'success' : task.status === 'error' || task.status === 'failed' ? 'danger' : 'secondary'}>
                  {task.status ?? 'running'}
                </Badge>
                <span className="tabular-nums text-fg-soft">{typeof task.progress === 'number' ? `${task.progress}%` : ''}</span>
                <span className="truncate text-fg-mid">{task.note ?? ''}</span>
              </div>
            ))}
          </div>
        ) : null}
        {result ? (
          <div className="mt-5 flex justify-end">
            <Button size="xs" variant="secondary" data-testid="plugin-ingest-done" onClick={onClose}>完成</Button>
          </div>
        ) : null}
      </div>
    </DialogShell>
  )
}

/**
 * BUG-1245 C1/C8：卡片封面是「有 image 列才存在」的槽位；失败时用统一占位，
 * 不再给无图模板留 220px 空洞，也不让不同插件各自拼 fallback。
 */
function PluginCoverImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const usable = src.startsWith('/api/plugin/') && !failed
  return (
    <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-surface-2" data-testid="plugin-card-cover-slot">
      {usable ? (
        <img
          src={`${daemonBase()}${src}`}
          alt={alt}
          loading="lazy"
          className="h-full w-full object-cover"
          data-testid="plugin-card-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div
          className="flex h-full items-center justify-center text-2xl text-fg-soft"
          data-testid="plugin-card-cover-fallback"
        >
          ▣
        </div>
      )}
    </div>
  )
}

/**
 * 视频展览卡片布局（2026-11-20 第1/5点）：源站列表从文本表格改为海报卡片墙，
 * 与媒体库视觉一致。仍走声明式模板（零插件视觉代码）：
 *   - `type=image` 的列作海报（只接受 /api/plugin/ 代理路径，BUG-1116）；
 *   - `type=title` 的列作卡片标题；
 *   - 其余列作元信息（评分/集数/标签/更新），按 column.label 显示；
 *   - 模板 actions 挂卡片底部（preview 打开播放器 / notify 展示结果）。
 */
function CardLayout({
  rows,
  columns,
  actions,
  busyKeys,
  onAction,
  sentinel,
  emptyReason,
}: {
  rows: Record<string, unknown>[]
  columns: PluginTemplateColumn[]
  actions: PluginTemplateAction[]
  busyKeys: Set<string>
  onAction: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>) => void
  /** BUG-1141：无限滚动哨兵必须作为 grid 的最后一个子元素渲染。 */
  sentinel?: ReactNode
  /** BUG-1245 C7：空态原因由渲染层下推，零「取不到 = 没有」的误判。 */
  emptyReason?: 'empty' | 'config' | 'loading'
}) {
  const coverCol = columns.find((c) => c.type === 'image')
  const titleCol = columns.find((c) => c.type === 'title') ?? columns.find((c) => c.key === 'title')
  const metaCols = columns.filter((c) => c !== coverCol && c !== titleCol)

  if (rows.length === 0) {
    return (
      <div
        className="py-16 text-center text-xs text-fg-soft"
        data-testid="plugin-card-empty"
        data-reason={emptyReason ?? 'empty'}
      >
        {emptyReason === 'config' ? '插件尚未配置' : '暂无数据'}
      </div>
    )
  }
  return (
    /*
     * BUG-1141：隐式行必须按内容取高。实测 40 卡 / 5 列时浏览器把 9 条 auto 行
     * 压进 848px 容器 ⇒ 每张卡只剩 94px（100 卡时约 7px），封面/标题/按钮全被
     * `overflow-hidden` 裁成细条 —— 这就是截图「全成条状」的根因。
     * grid-auto-rows:max-content 实测把卡高恢复为 254px、scrollHeight 2129px。
     */
    <div
      className="grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-auto sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
      style={{ gridAutoRows: 'max-content' }}
      data-testid="plugin-card-grid"
    >
      {rows.map((row, i) => {
        const title = titleCol ? String(row[titleCol.key] ?? '') : String(row.title ?? `#${i + 1}`)
        return (
          <div
            key={String(row.id ?? i)}
            className="flex min-w-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-surface-2/40 transition-colors hover:border-accent/60"
            data-testid="plugin-card"
          >
            {coverCol ? <PluginCoverImage src={String(row[coverCol.key] ?? '')} alt={title} /> : null}
            <div className="flex min-w-0 flex-1 flex-col gap-1 p-2">
              <div className="truncate text-xs font-medium text-fg-strong" title={title} data-testid="plugin-card-title">
                {title}
              </div>
              {metaCols.length > 0 ? (
                <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                  {metaCols.map((c) => {
                    // BUG-1245 C2/C3：card 与 table 共用列类型渲染器；元信息不再直出原始值，
                    // 也不再用 10px 灰字（与内置 TG 面板不是同一信息密度模型）。
                    const rawValue = row[c.key]
                    const value = renderValue(c.type ?? 'text', rawValue)
                    const text = rawValue === null || rawValue === undefined || rawValue === '' ? '—' : String(rawValue)
                    const isLong = c.key === 'desc' || text.length > 24
                    return (
                      <span
                        key={c.key}
                        className={`text-fg-soft ${isLong ? 'line-clamp-2 w-full text-xs leading-snug' : 'truncate text-xs'}`}
                        data-testid={`plugin-card-meta-${c.key}`}
                        title={text}
                      >
                        {c.label ? `${c.label} ` : ''}{value}
                      </span>
                    )
                  })}
                </div>
              ) : null}
              {actions.length > 0 ? (
                <div className="mt-auto flex gap-1 pt-1">
                  {actions.map((a) => {
                    const key = `${String(row.id ?? i)}:${a.id}`
                    const busy = busyKeys.has(key)
                    return (
                      <Button
                        key={a.id}
                        data-testid={`plugin-action-${a.id}`}
                        disabled={busy}
                        aria-busy={busy}
                        size="sm"
                        variant="secondary"
                        className="flex-1"
                        onClick={() => onAction(resolveRowAction(a, row), key, `${a.label ?? a.id}${title ? ` · ${title}` : ''}`, row)}
                      >
                        {a.label ?? a.id}{busy ? '…' : ''}
                      </Button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          </div>
        )
      })}
      {sentinel}
    </div>
  )
}

function TableLayout({
  rows,
  columns,
  actions,
  busyKeys,
  onAction,
}: {
  rows: Record<string, unknown>[]
  columns: PluginTemplateColumn[]
  actions: PluginTemplateAction[]
  busyKeys: Set<string>
  onAction: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>) => void
}) {
  if (columns.length === 0) {
    return <PageError testId="plugin-render-error" message="table layout requires `columns`" />
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-md border border-border-subtle" data-testid="plugin-table">
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-surface-2 text-fg-mid">
          <tr>
            {columns.map((c) => (
              <th key={c.key} className="border-b border-border-subtle px-2 py-1.5 text-left font-medium">
                {c.label ?? c.key}
              </th>
            ))}
            {actions.length > 0 ? <th className="border-b border-border-subtle px-2 py-1.5" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="px-2 py-3 text-fg-soft" colSpan={columns.length + (actions.length ? 1 : 0)}>
                暂无数据
              </td>
            </tr>
          ) : (
            rows.map((row, i) => (
              <tr key={String(row.id ?? i)} className="border-b border-border-subtle/60" data-testid="plugin-row">
                {columns.map((c) => {
                  if (!isComponentType(c.type ?? 'text')) {
                    return (
                      <td key={c.key} className="px-2 py-1.5 text-danger">
                        unsupported type `{String(c.type)}`
                      </td>
                    )
                  }
                  return (
                    <td key={c.key} className="px-2 py-1.5" data-testid={`plugin-cell-${c.key}`}>
                      {renderValue(c.type ?? 'text', row[c.key])}
                    </td>
                  )
                })}
                {actions.length > 0 ? (
                  <td className="px-2 py-1.5 text-right">
                    <div className="flex justify-end gap-1">
                      {actions.map((a) => {
                        // BUG-1106/1107：键里带行 id，点击第 1 行不会把其余 19 行一起锁住。
                        const key = `${String(row.id ?? i)}:${a.id}`
                        const busy = busyKeys.has(key)
                        const label = `${a.label ?? a.id}${row.title ? ` · ${String(row.title)}` : ''}`
                        return (
                          <Button
                            key={a.id}
                            data-testid={`plugin-action-${a.id}`}
                            disabled={busy}
                            aria-busy={busy}
                            size="xs"
                            variant="secondary"
                            onClick={() => onAction(resolveRowAction(a, row), key, label, row)}
                          >
                            {a.label ?? a.id}
                            {busy ? '…' : ''}
                          </Button>
                        )
                      })}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

/**
 * 行级动作的占位符展开（§3.3 示例里的 `"native_id": "$row.id"`）。
 *
 * 只支持 `$row.<key>` 这一种形态 —— 它不是模板语言，是**取值引用**：
 * 引入条件/表达式就等于把插件代码运行时装回来（本设计明确不做）。
 */
function resolveRowAction(a: PluginTemplateAction, row: Record<string, unknown>): PluginTemplateAction {
  if (!a.body) return a
  const body: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(a.body)) {
    body[k] = typeof v === 'string' && v.startsWith('$row.') ? row[v.slice('$row.'.length)] : v
  }
  return { ...a, body }
}

function DetailLayout({
  data,
  groups,
}: {
  data: unknown
  groups: PluginTemplateGroup[]
}) {
  const src = (data ?? {}) as Record<string, unknown>
  const effective: PluginTemplateGroup[] =
    groups.length > 0
      ? groups
      : [
          {
            title: undefined,
            items: Object.keys(src).map((k) => ({ key: k, label: k, type: 'text' })),
          },
        ]
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="plugin-detail">
      {effective.map((g, i) => (
        <SectionCard key={g.title ?? i} title={g.title ?? ''}>
          <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3 gap-y-1.5 text-xs">
            {(g.items ?? []).map((it) => (
              <div key={it.key} className="contents" data-testid={`plugin-field-${it.key}`}>
                <dt className="text-fg-soft">{it.label ?? it.key}</dt>
                <dd className="min-w-0">{renderValue(it.type ?? 'text', src[it.key])}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>
      ))}
    </div>
  )
}

function FormLayout({
  pluginId,
  fields,
  data,
  actions,
  submitPath,
  pageTitle,
  onDone,
}: {
  pluginId: string
  fields: PluginTemplateField[]
  data: unknown
  actions: PluginTemplateAction[]
  submitPath?: string
  pageTitle?: string
  onDone: () => void | Promise<void>
}) {
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (data && typeof data === 'object') setValues({ ...(data as Record<string, unknown>) })
  }, [data])

  const submit = async () => {
    const target = actions[0]?.path ?? submitPath
    if (!target) {
      setError('form layout needs `actions[0].path` or `dataSource.path`')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await pluginRequest(pluginId, target, {
        method: actions[0]?.method ?? 'POST',
        body: JSON.stringify(values),
        headers: { 'content-type': 'application/json' },
      })
      await onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  if (fields.length === 0) {
    return <PageError testId="plugin-render-error" message="form layout requires `fields`" />
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto"
      data-testid="plugin-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {error ? <PageError testId="plugin-error" message={error} /> : null}
      <SectionCard title={pageTitle ?? ''}>
        <div className="flex flex-col gap-2">
          {fields.map((f) => {
            if (!isComponentType(f.type ?? 'text')) {
              return (
                <div key={f.key} className="text-xs text-danger">
                  字段 `{f.key}` 的类型 `{String(f.type)}` 不在白名单
                </div>
              )
            }
            const v = values[f.key]
            return (
              <label key={f.key} className="flex flex-col gap-1" data-testid={`plugin-field-${f.key}`}>
                <span className="text-xs text-fg-soft">{f.label ?? f.key}</span>
                {f.type === 'badge' || f.type === 'progress' || f.type === 'bytes' ? (
                  <span className="text-xs">{renderValue(f.type, v)}</span>
                ) : f.options && f.options.length > 0 ? (
                  /* BUG-551：最后 1 处原生 <select> 收口到共享 NativeSelect。
                     原生 select 的箭头余白不对称 / 弹出层按内容撑宽 / 无法过滤三个平台级
                     缺陷在这处插件表单里同样存在；f.options 已是 {value,label}[]，直接复用。 */
                  <NativeSelect
                    className="w-full"
                    value={String(v ?? '')}
                    onChange={(val) => setValues((s) => ({ ...s, [f.key]: val }))}
                    options={f.options}
                    ariaLabel={f.label ?? f.key}
                    testId={`plugin-field-${f.key}-select`}
                  />
                ) : typeof v === 'boolean' ? (
                  <input
                    checked={Boolean(v)}
                    className="h-4 w-4"
                    type="checkbox"
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.checked }))}
                  />
                ) : f.type === 'number' ? (
                  /* BUG-955：数字字段收口到统一 Input 模板（裸 type=number 的原生
                     spinner 与手写边框都是模板违规，与全仓输入框必须出自统一模板裁定相悖）。 */
                  <Input
                    type="number"
                    value={String(v ?? '')}
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: Number(e.target.value) }))}
                    aria-label={f.label ?? f.key}
                  />
                ) : (
                  /* BUG-955：文本字段同样收口到统一 Input 模板（原手写 common 类
                     是调用方单独配样式，违反「所有输入框出自统一模板」裁定）。 */
                  <Input
                    type="text"
                    value={String(v ?? '')}
                    onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))}
                    aria-label={f.label ?? f.key}
                  />
                )}
              </label>
            )
          })}
        </div>
      </SectionCard>
      <div className="flex justify-end">
        <Button data-testid="plugin-submit" disabled={saving} size="sm" type="submit">
          {saving ? '保存中…' : (actions[0]?.label ?? '保存')}
        </Button>
      </div>
    </form>
  )
}

function DashboardLayout({
  data,
  tiles,
  actions,
  busyKeys,
  onAction,
}: {
  data: unknown
  tiles: PluginTemplateTile[]
  actions: PluginTemplateAction[]
  busyKeys: Set<string>
  onAction: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>) => void
}) {
  const src = (data ?? {}) as Record<string, unknown>
  if (tiles.length === 0) {
    return <PageError testId="plugin-render-error" message="dashboard layout requires `tiles`" />
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="plugin-dashboard">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {tiles.map((t) => (
          <div
            key={t.key}
            className="rounded-md border border-border-subtle bg-surface p-2.5"
            data-testid={`plugin-tile-${t.key}`}
          >
            <div className="text-[11px] text-fg-soft">{t.label ?? t.key}</div>
            <div className="mt-1 text-sm text-fg-strong">{renderValue(t.type ?? 'text', src[t.key])}</div>
          </div>
        ))}
      </div>
      {actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {actions.map((a) => {
            const key = `dashboard:${a.id}`
            const busy = busyKeys.has(key)
            return (
              <Button
                key={a.id}
                data-testid={`plugin-action-${a.id}`}
                disabled={busy}
                aria-busy={busy}
                size="sm"
                variant="secondary"
                onClick={() => onAction(a, key, a.label ?? a.id)}
              >
                {a.label ?? a.id}
                {busy ? '…' : ''}
              </Button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
