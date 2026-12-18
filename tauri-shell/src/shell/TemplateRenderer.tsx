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
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from '../i18n'
import type {
  PluginIngestFlow,
  PluginTemplate,
  PluginTemplateAccount,
  PluginTemplateAction,
  PluginTemplateColumn,
  PluginTemplateField,
  PluginTemplateGroup,
  PluginTemplateTile,
  PluginTreeStream,
} from '../api/daemon'
import { daemonBase, fetchPluginConfig, httpStatusOf, pluginRequest, savePluginConfig } from '../api/daemon'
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

/**
 * BUG-1385 G4：勾选集合是第三种取值域，和 `$row` / `$form` 同级，宿主不解释业务字段。
 * 引用形态：`$selected.ids`（勾选行主键数组）、`$selected.groupIds`（去重后的组键数组）。
 */
interface SelectedRefs {
  ids: string[]
  groupIds: string[]
}

/** `$row.x` / `$form.x` / `$selected.x` 是取值引用，不是模板语言；递归展开，未命中的引用保留原串以便排查。 */
function resolveRefs<T>(
  value: T,
  row: Record<string, unknown>,
  form?: Record<string, unknown>,
  selected?: SelectedRefs,
): T {
  if (typeof value === 'string') {
    if (value.startsWith('$row.')) {
      const v = pickPath(row, value.slice(5))
      return (v === undefined ? value : v) as T
    }
    if (value.startsWith('$form.') && form) {
      const v = pickPath(form, value.slice(6))
      return (v === undefined ? value : v) as T
    }
    if (value.startsWith('$selected.') && selected) {
      const key = value.slice('$selected.'.length)
      const v = (selected as unknown as Record<string, unknown>)[key]
      return (v === undefined ? value : v) as T
    }
    return value
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, row, form, selected)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = resolveRefs(v, row, form, selected)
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

/**
 * BUG-1385 续（写面 D1/D2）：action path 的通用行值替换。
 * 同时支持 `$row.key`（已有形态）与 `{key}`（与 dataSource 一致的花括号形态），
 * 只作用于 action path，不改 ingest/detail/tasks 既有路径语义；零插件业务分支。
 */
function resolveActionPath(path: string, row: Record<string, unknown>): string {
  const withRow = resolvePathRefs(path, row)
  return withRow.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, key: string) => {
    const v = row[key]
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

/**
 * BUG-1385 G3：声明式筛选值按 `{key}` 进数据源路径，源站真筛选而不是只过滤已加载页。
 * `extra` 留给下钻上下文（chatId / beforeId / messageId），两者都不猜插件字段。
 */
function applyFilterPath(
  path: string,
  values: Record<string, unknown>,
  extra?: Record<string, unknown>,
): string {
  return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, key: string) => {
    if (extra && key in extra) {
      const v = extra[key]
      return v === undefined || v === null ? '' : encodeURIComponent(String(v))
    }
    if (key in values) {
      const v = values[key]
      return v === undefined || v === null || v === '' ? '' : encodeURIComponent(String(v))
    }
    return whole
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
  /** BUG-1385 G3：源站筛选草稿与生效值分离，避免逐字符打源站。 */
  const [filterDraft, setFilterDraft] = useState<Record<string, string>>({})
  const [filterValues, setFilterValues] = useState<Record<string, string>>({})
  // 未填写的筛选键必须显式落成空串：路径占位符 `{keyword}` 若保留字面量，
  // 源站会按字面量过滤 ⇒ 首屏内容流永远 0 行（BUG-1385 G1/G3）。
  const filterSignature = (template.filters ?? []).map((f) => f.key).join(',')
  useEffect(() => {
    const seed: Record<string, string> = {}
    for (const f of template.filters ?? []) seed[f.key] = ''
    setFilterDraft((prev) => ({ ...seed, ...prev }))
    setFilterValues((prev) => ({ ...seed, ...prev }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSignature])
  const sourcePath = template.dataSource?.path
    ? applyContext(template.dataSource.path, context)
    : template.dataSource?.path
  const dataPath = sourcePath ? applyFilterPath(sourcePath, filterValues) : sourcePath
  const pagination = template.dataSource?.pagination === true
  /** BUG-1385 G4：勾选集合是页面状态；行 id / 组 id 的字段名由模板声明。 */
  const [selectedRows, setSelectedRows] = useState<Record<string, Record<string, unknown>>>({})
  const selected = useMemo<SelectedRefs>(() => {
    const idKey = template.selection?.idKey ?? 'id'
    const groupKey = template.selection?.groupKey ?? 'groupId'
    const rows = Object.values(selectedRows)
    return {
      ids: rows.map((r) => String(r[idKey] ?? '')).filter(Boolean),
      groupIds: [...new Set(rows.map((r) => String(r[groupKey] ?? '')).filter(Boolean))],
    }
  }, [selectedRows, template.selection])
  const toggleSelected = useCallback((row: Record<string, unknown>) => {
    const idKey = template.selection?.idKey ?? 'id'
    const key = String(row[idKey] ?? '')
    if (!key) return
    setSelectedRows((prev) => {
      const next = { ...prev }
      if (next[key]) delete next[key]
      else next[key] = row
      return next
    })
  }, [template.selection])
  /** BUG-1143：ingest 流程是独立容器，点击不提交、不留「已提交」单行提示。 */
  const [ingest, setIngest] = useState<{
    action: PluginTemplateAction
    row: Record<string, unknown>
    label: string
  } | null>(null)
  /** BUG-1385 G4：入库容器打开时的勾选快照（独立 state，保持 setIngest 调用形态不变）。 */
  const [ingestSelection, setIngestSelection] = useState<SelectedRefs>({ ids: [], groupIds: [] })
  /** BUG-1385 续：水印探测结果（宿主只认声明式 intent，不解释插件业务字段）。 */
  const [probeResult, setProbeResult] = useState<{
    label: string
    verdict: number
    texts: Array<{ text: string; state: string }>
  } | null>(null)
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
    setSelectedRows({})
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
    // BUG-1386 C4：未解析的上下文占位符（如 {chatId}）不能原样发给插件。
    // 缺上下文是宿主状态——原样发会被源站按字面量判 422，宿主又把任意 422
    // 误读成「该插件尚未完成必要配置」。此处短路，零 pluginId 业务分支。
    const unresolved = path.match(/\{[A-Za-z_][A-Za-z0-9_]*\}/g)
    if (unresolved && unresolved.length > 0) {
      setLoading(false)
      loadingRef.current = false
      setData(null)
      setError(`请先从「浏览」页选择频道（缺少上下文 ${unresolved.join('、')}）`)
      setErrorStatus(undefined)
      return
    }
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
    async (
      a: PluginTemplateAction,
      key: string,
      label: string,
      row: Record<string, unknown> = {},
      selectionRefs: SelectedRefs = selected,
    ) => {
      setError(null)
      setErrorStatus(undefined)
      // BUG-1142：drill 是声明式下钻，不是 HTTP 动作；页 id 与参数都来自模板声明。
      if (a.intent === 'drill') {
        if (!a.drill?.page || !onNavigate) {
          setError(`${label}: drill intent needs a declared page and a host navigation target`)
          return
        }
        onNavigate(a.drill.page, resolveRefs(a.drill.params ?? {}, row, undefined, selectionRefs) as Record<string, unknown>)
        return
      }
      // BUG-1143：ingest 必须先进入流程容器，绝不在这里 POST、绝不弹一行结果。
      // BUG-1385 L4：backfill（历史回溯）沿用同一流程容器——它同样是「先填目标再提交」
      // 的多步骤写流程，宿主零插件业务分支，只按 intent 决定用流程容器而非即时 toast。
      if (a.intent === 'ingest' || a.intent === 'backfill') {
        if (!a.flow?.submitPath || !Array.isArray(a.flow.fields)) {
          setError(`${label}: ${a.intent} intent needs flow.submitPath and flow.fields`)
          return
        }
        setIngest({ action: a, row, label })
        setIngestSelection(selectionRefs)
        return
      }
      // BUG-1385 续：probe 是宿主通用探测动作——调插件声明的端点，直接展示三态结果，
      // 不写「已提交」这种无语义中间态；插件零业务分支，判定字段由插件给出。
      if (a.intent === 'probe') {
        setBusyKeys((prev) => new Set(prev).add(key))
        setProbeResult(null)
        try {
          const body = a.body ? resolveRefs(a.body, row, undefined, selectionRefs) : undefined
          const result = await pluginRequest<Record<string, unknown> | null>(pluginId, resolveActionPath(a.path, row), {
            method: a.method ?? 'POST',
            body: body ? JSON.stringify(body) : undefined,
            headers: body ? { 'content-type': 'application/json' } : undefined,
          })
          const rawTexts = result && Array.isArray(result.texts) ? result.texts : []
          setProbeResult({
            label,
            verdict: Number(result?.verdict ?? 0),
            texts: rawTexts.map((x) => ({
              text: String((x as Record<string, unknown>)?.text ?? ''),
              state: String((x as Record<string, unknown>)?.state ?? 'new'),
            })),
          })
        } catch (e) {
          setActionResult(`失败：${label}: ${e instanceof Error ? e.message : String(e)}`)
        } finally {
          setBusyKeys((prev) => {
            const next = new Set(prev)
            next.delete(key)
            return next
          })
        }
        return
      }
      setBusyKeys((prev) => new Set(prev).add(key))
      // BUG-1385 续（D1/D2 写面）：notify 是显式声明的通用写动作（标记已读 / 暂停 / 删除筛选等）。
      // 宿主只按 intent 承接，展示响应 message 后由下方 load 刷新，零插件业务分支。
      if (a.intent === 'notify') setActionResult(`已提交：${label}`)
      // BUG-1121 / 九点反馈第7点：preview（点击→播放）是单步动作，播放器立即打开，
      // 不再显示"已提交：X"这种无语义中间态；有结果的动作（ingest）才给提交反馈。
      else if (a.intent !== 'preview') setActionResult(`已提交：${label}`)
      else setActionResult(null)
      try {
        const body = a.body ? resolveRefs(a.body, row, undefined, selectionRefs) : undefined
        // BUG-1385 续（D1/D2 写面）：action path 里的 `{key}` / `$row.key` 由宿主按当前行替换，
        // 让「标记已读 / 暂停 / 删除筛选」这类带 id 的写动作可在声明式 UI 里点到；零插件分支。
        const result = await pluginRequest<Record<string, unknown> | null>(pluginId, resolveActionPath(a.path, row), {
          method: a.method ?? 'POST',
          body: body ? JSON.stringify(body) : undefined,
          headers: body ? { 'content-type': 'application/json' } : undefined,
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
    [onOpenViewer, onNavigate, pluginId, load, page, selected],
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
        message={`unsupported layout \`${String(template.layout)}\` (allowed: table / detail / form / dashboard / card / tree-stream / account)`}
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
      {/* BUG-1385 P3：筛选/搜索收进一条紧凑工具条，禁止各自独占整行把三栏挤到屏幕下半。 */}
      {(searchable || template.filters?.length) && !error ? (
        <div className="flex shrink-0 flex-wrap items-end gap-2" data-testid="plugin-toolbar-row">
          {searchable ? (
            <div className="flex min-w-[12rem] flex-1 items-center gap-2" data-testid="plugin-search-bar">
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
          {template.filters?.length ? (
            <form
              className="flex min-w-[14rem] flex-1 flex-wrap items-end gap-2"
              data-testid="plugin-filter-bar"
              onSubmit={(e) => {
                e.preventDefault()
                setFilterValues({ ...filterDraft })
                setPage(1)
              }}
            >
              {template.filters.map((f) => (
                <label key={f.key} className="flex min-w-[10rem] flex-1 flex-col gap-1">
                  <span className="text-[11px] text-fg-soft">{f.label ?? f.key}</span>
                  <input
                    type="text"
                    value={filterDraft[f.key] ?? ''}
                    onChange={(e) => setFilterDraft((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder ?? ''}
                    data-testid={`plugin-filter-${f.key}`}
                    className={`${TOOLBAR_FIELD_HEIGHT} w-full rounded-md border border-border-subtle bg-surface-1 px-2.5 text-[12px] text-fg-strong outline-none placeholder:text-fg-soft focus:border-accent`}
                  />
                </label>
              ))}
              <Button size="xs" variant="secondary" type="submit" data-testid="plugin-filter-apply">筛选</Button>
            </form>
          ) : null}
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
          selection={template.selection}
          selected={selected}
          selectedRows={selectedRows}
          onToggleSelected={toggleSelected}
          /* BUG-1245 C7：空态原因由宿主状态派生，插件零感知。 */
          emptyReason={needsConfig ? 'config' : 'empty'}
          /* BUG-1150：筛选态不追加下一页，否则过滤结果被新页覆盖、计数失真。 */
          sentinel={query.trim() ? null : infiniteSentinel}
        />
      ) : null}
      {template.layout === 'detail' ? (
        <DetailLayout
          data={data}
          groups={template.groups ?? []}
          actions={template.actions ?? []}
          busyKeys={busyKeys}
          context={context}
          onAction={runAction}
        />
      ) : null}
      {template.layout === 'form' ? (
        template.settings?.schema ? (
          <SchemaForm
            pluginId={pluginId}
            schemaPath={template.settings.schema}
            pageTitle={pageTitle}
            onDone={() => {
              void load(page)
              onAfterSave?.()
            }}
          />
        ) : (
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
        )
      ) : null}
      {template.layout === 'dashboard' ? (
        <DashboardLayout data={data} tiles={template.tiles ?? []} actions={template.actions ?? []} busyKeys={busyKeys} onAction={runAction} />
      ) : null}
      {template.layout === 'tree-stream' ? (
        template.treeStream ? (
          <TreeStreamLayout
            pluginId={pluginId}
            config={template.treeStream}
            filters={filterValues}
            actions={template.actions ?? []}
            selection={template.selection}
            selectedRows={selectedRows}
            onToggleSelected={toggleSelected}
            busyKeys={busyKeys}
            onAction={runAction}
          />
        ) : (
          <PageError testId="plugin-render-error" message="tree-stream layout requires `treeStream` declaration" />
        )
      ) : null}
      {template.layout === 'account' ? (
        template.account ? <AccountLayout pluginId={pluginId} account={template.account} /> : (
          <PageError testId="plugin-render-error" message="account layout requires `account` declaration" />
        )
      ) : null}
      {/* BUG-1385 续：探测结果共用承载面。0 未确认 / 1 官方水印 / 2 污染水印；
          OCR 无候选只说明没有可判定文字，绝不写成「无水印」。 */}
      {probeResult ? (
        <div className="shrink-0 rounded-md border border-border-subtle px-2 py-1.5" data-testid="probe-result">
          <span className="text-[12px] font-medium text-fg-strong">{probeResult.label}</span>
          <span className="ml-2 text-[12px] text-fg-mid" data-verdict={probeResult.verdict}>
            判定：{probeResult.verdict === 1 ? '官方水印' : probeResult.verdict === 2 ? '污染水印' : '未确认'}
          </span>
          {probeResult.texts.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1" data-testid="probe-result-texts">
              {probeResult.texts.map((x, i) => (
                <span key={`${x.text}-${i}`} className="rounded bg-surface-2 px-1.5 py-0.5 text-[12px] text-fg-mid" data-state={x.state}>
                  {x.text} · {x.state === 'black' ? '污染水印候选' : x.state === 'white' ? '官方水印候选' : '未确认'}
                </span>
              ))}
            </div>
          ) : (
            <div className="mt-1 text-[12px] text-fg-soft" data-testid="probe-result-empty">未读出候选文字</div>
          )}
        </div>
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
          selected={ingestSelection}
          onClose={() => setIngest(null)}
        />
      ) : null}
    </>
  )
}

function isLayout(v: string): v is PluginTemplate['layout'] {
  return v === 'table' || v === 'detail' || v === 'form' || v === 'dashboard' || v === 'card'
    || v === 'tree-stream' || v === 'account'
}

interface IngestTaskRow {
  id?: string
  status?: string
  progress?: number
  note?: string
  error?: string
  lastError?: string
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
  selected?: SelectedRefs
  onClose: () => void
}) {
  const { pluginId, flow, row, label, selected, onClose } = props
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
  /** BUG-1385 G4：动态选项（如「归入已有剧集」）由插件声明 optionsPath，宿主只拉取展示。 */
  const [fieldOptions, setFieldOptions] = useState<Record<string, { value: string; label: string }[]>>({})

  useEffect(() => {
    let alive = true
    for (const f of flow.fields) {
      if (!f.optionsPath) continue
      void pluginRequest<{ items?: { value: unknown; label?: unknown }[] }>(pluginId, resolvePathRefs(f.optionsPath, row))
        .then((body) => {
          if (!alive) return
          const items = Array.isArray(body?.items) ? body.items : []
          setFieldOptions((prev) => ({
            ...prev,
            [f.key]: items.map((it) => ({ value: String(it.value ?? ''), label: String(it.label ?? it.value ?? '') })),
          }))
        })
        .catch(() => { /* 选项拉取失败不阻断表单；用户仍可手填 */ })
    }
    return () => { alive = false }
  }, [flow.fields, pluginId, row])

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
        body: JSON.stringify(resolveRefs(flow.submitBody ?? {}, row, form, selected)),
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
        {/* BUG-1385 P3：label 改 grid 两列 + min-w-0，长标签（如「回溯天数（1-3650）」）
            不再被旧 w-24 固定宽挤压错位。 */}
        <div className="mt-4 grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-3 text-xs text-fg-mid">
          {flow.fields.map((f) => {
            const opts = f.options ?? fieldOptions[f.key]
            return (
              <Fragment key={f.key}>
                <label className="min-w-0 break-words" data-testid="plugin-ingest-field-label" htmlFor={`plugin-ingest-field-${f.key}`}>
                  {f.label ?? f.key}
                </label>
                {opts && opts.length > 0 ? (
                  <NativeSelect
                    className="w-full min-w-0"
                    value={form[f.key] ?? ''}
                    disabled={submitting}
                    onChange={(val) => setForm((prev) => ({ ...prev, [f.key]: val }))}
                    options={opts}
                    ariaLabel={f.label ?? f.key}
                    testId={`plugin-ingest-field-${f.key}-select`}
                  />
                ) : (
                  <Input
                    id={`plugin-ingest-field-${f.key}`}
                    type={f.type === 'number' ? 'number' : 'text'}
                    value={form[f.key] ?? ''}
                    disabled={submitting}
                    data-testid={`plugin-ingest-field-${f.key}`}
                    className="min-w-0 w-full"
                    onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  />
                )}
              </Fragment>
            )
          })}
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
                {task.error || task.lastError ? (
                  <span className="truncate text-danger" data-testid="plugin-ingest-task-error">
                    {task.error ?? task.lastError}
                  </span>
                ) : null}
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
  selection,
  selected,
  selectedRows,
  onToggleSelected,
  sentinel,
  emptyReason,
}: {
  rows: Record<string, unknown>[]
  columns: PluginTemplateColumn[]
  actions: PluginTemplateAction[]
  busyKeys: Set<string>
  onAction: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>, selected?: SelectedRefs) => void
  selection?: PluginTemplate['selection']
  selected: SelectedRefs
  selectedRows: Record<string, Record<string, unknown>>
  onToggleSelected: (row: Record<string, unknown>) => void
  /** BUG-1141：无限滚动哨兵必须作为 grid 的最后一个子元素渲染。 */
  sentinel?: ReactNode
  /** BUG-1245 C7：空态原因由渲染层下推，零「取不到 = 没有」的误判。 */
  emptyReason?: 'empty' | 'config' | 'loading'
}) {
  const coverCol = columns.find((c) => c.type === 'image')
  const titleCol = columns.find((c) => c.type === 'title') ?? columns.find((c) => c.key === 'title')
  const metaCols = columns.filter((c) => c !== coverCol && c !== titleCol)
  const idKey = selection?.idKey ?? 'id'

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
            {selection ? (
              <label className="flex shrink-0 items-center gap-1.5 px-2 pt-2 text-[12px] text-fg-mid">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  data-testid="plugin-selection-checkbox"
                  checked={Boolean(selectedRows[String(row[idKey] ?? '')])}
                  onChange={() => onToggleSelected(row)}
                />
                <span>选择</span>
              </label>
            ) : null}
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
                        onClick={() => onAction(resolveRowAction(a, row), key, `${a.label ?? a.id}${title ? ` · ${title}` : ''}`, row, selected)}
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
  actions = [],
  busyKeys = new Set<string>(),
  context = {},
  onAction,
}: {
  data: unknown
  groups: PluginTemplateGroup[]
  actions?: PluginTemplateAction[]
  busyKeys?: Set<string>
  context?: Record<string, unknown>
  onAction?: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>) => void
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
      {actions.length > 0 && onAction ? (
        <div className="flex flex-wrap gap-1" data-testid="plugin-detail-actions">
          {actions.map((a) => {
            const key = `detail:${a.id}`
            return (
              <Button
                key={a.id}
                size="xs"
                variant="secondary"
                data-testid={`plugin-action-${a.id}`}
                disabled={busyKeys.has(key)}
                onClick={() => onAction(a, key, a.label ?? a.id, { ...src, ...context })}
              >
                {a.label ?? a.id}{busyKeys.has(key) ? '…' : ''}
              </Button>
            )
          })}
        </div>
      ) : null}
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

/**
 * BUG-1385 G1/G2：树流三栏布局（频道树 + 消息流 + 详情）。
 *
 * 宿主只消费声明端点与列/动作，不解释任何 TG 业务字段：
 *   - tree：`config.tree.path`（可带 `{filter}` 占位）；节点字段名由 `idKey/labelKey/childrenKey` 声明。
 *   - stream：`config.stream.path`（可带 `{filter}` 与树节点字段占位）；游标参数/响应键由
 *     `cursorParam/nextKey` 声明，宿主不猜 `beforeId`。
 *   - detail：`config.detail.path`（可带选中行字段占位）；分组由 `config.detail.groups` 声明。
 *   - selection：勾选集合派生 `$selected.ids` / `$selected.groupIds`，按 `groupKey` 成组显示并可整组勾选。
 */
function TreeStreamLayout({
  pluginId,
  config,
  filters,
  actions,
  selection,
  selectedRows,
  onToggleSelected,
  busyKeys,
  onAction,
}: {
  pluginId: string
  config: PluginTreeStream
  filters: Record<string, string>
  actions: PluginTemplateAction[]
  selection?: PluginTemplate['selection']
  selectedRows: Record<string, Record<string, unknown>>
  onToggleSelected: (row: Record<string, unknown>) => void
  busyKeys: Set<string>
  onAction: (a: PluginTemplateAction, key: string, label: string, row?: Record<string, unknown>, selected?: SelectedRefs) => void
}) {
  const treeIdKey = config.tree.idKey ?? 'id'
  const treeLabelKey = config.tree.labelKey ?? 'label'
  const treeChildrenKey = config.tree.childrenKey ?? 'children'
  const streamIdKey = config.stream.idKey ?? 'id'
  const groupKey = config.stream.groupKey ?? selection?.groupKey ?? 'groupId'

  const [tree, setTree] = useState<Record<string, unknown>[]>([])
  const [treeLoading, setTreeLoading] = useState(false)
  const [treeError, setTreeError] = useState<string | null>(null)
  const [node, setNode] = useState<Record<string, unknown> | null>(null)

  // BUG-1385 分组轨：groups 数据来自声明端点；activeGroupId=null 表示「全部订阅」。
  const [groups, setGroups] = useState<Record<string, unknown>[]>([])
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null)
  // BUG-1385 顶栏全局搜索：keyword 走源站筛选，注入 config.topSearch.path。
  const [topKeyword, setTopKeyword] = useState('')

  const [streamRows, setStreamRows] = useState<Record<string, unknown>[]>([])
  const [streamLoading, setStreamLoading] = useState(false)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [activeRow, setActiveRow] = useState<Record<string, unknown> | null>(null)

  const [detail, setDetail] = useState<unknown>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const firstNodeOf = (nodes: Record<string, unknown>[]): Record<string, unknown> | null => {
    for (const n of nodes) {
      return n
    }
    return null
  }

  // 频道树：filters 变化时重拉（源站筛选），并尽量保留当前选中节点。
  useEffect(() => {
    let alive = true
    setTreeLoading(true)
    setTreeError(null)
    void pluginRequest<unknown>(pluginId, applyFilterPath(config.tree.path, filters))
      .then((body) => {
        if (!alive) return
        const items = Array.isArray(body) ? body : (body as { items?: unknown } | null)?.items
        const list = Array.isArray(items) ? (items as Record<string, unknown>[]) : []
        setTree(list)
        setNode((prev) => {
          if (prev) return prev
          return firstNodeOf(list)
        })
      })
      .catch((e: unknown) => {
        if (alive) setTreeError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setTreeLoading(false)
      })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginId, config.tree.path, filters])

  // BUG-1385 分组轨：声明存在才拉；失败静默降级为空（内置 TG folders 也降级 []），
  // 不让分组轨的一次失败拖垮整棵树。
  useEffect(() => {
    const g = config.groups
    if (!g) return
    let alive = true
    void pluginRequest<unknown>(pluginId, g.path)
      .then((body) => {
        if (!alive) return
        const key = g.itemsKey ?? 'items'
        const items = (body && typeof body === 'object')
          ? (body as Record<string, unknown>)[key]
          : body
        setGroups(Array.isArray(items) ? (items as Record<string, unknown>[]) : [])
      })
      .catch(() => { if (alive) setGroups([]) })
    return () => { alive = false }
  }, [pluginId, config.groups])

  // 选中的分组决定树显示哪些频道：channelIdsKey 是分组到频道的真桥（内置 TG folder.channelIds）。
  const visibleTree = useMemo(() => {
    if (!activeGroupId || !config.groups) return tree
    const g = groups.find((x) => String(x[config.groups!.idKey ?? 'id'] ?? '') === activeGroupId)
    if (!g) return tree
    const idsKey = config.groups.channelIdsKey ?? 'channelIds'
    const raw = g[idsKey]
    if (!Array.isArray(raw)) return tree
    const idSet = new Set(raw.map(String))
    const idKey = treeIdKey
    const filterNodes = (nodes: Record<string, unknown>[]): Record<string, unknown>[] =>
      nodes.flatMap((n) => {
        const kids = Array.isArray(n[treeChildrenKey])
          ? filterNodes(n[treeChildrenKey] as Record<string, unknown>[])
          : []
        return idSet.has(String(n[idKey] ?? '')) || kids.length > 0
          ? [{ ...n, [treeChildrenKey]: kids }]
          : []
      })
    return filterNodes(tree)
  }, [activeGroupId, config.groups, groups, tree, treeIdKey, treeChildrenKey])

  const streamBase = applyFilterPath(config.stream.path, filters, node ?? undefined)
  const streamReady = node !== null || !/\{[A-Za-z_][A-Za-z0-9_]*\}/.test(streamBase)

  const loadStream = useCallback(
    async (append: boolean, nextCursor: string | null) => {
      if (!streamReady) {
        setStreamRows([])
        setHasMore(false)
        return
      }
      setStreamLoading(true)
      setStreamError(null)
      try {
        let path = streamBase
        if (config.stream.cursorParam && nextCursor) {
          const sep = path.includes('?') ? '&' : '?'
          path += `${sep}${encodeURIComponent(config.stream.cursorParam)}=${encodeURIComponent(nextCursor)}`
        }
        const body = await pluginRequest<unknown>(pluginId, path)
        const items = Array.isArray(body) ? body : (body as { items?: unknown } | null)?.items
        const rows = Array.isArray(items) ? (items as Record<string, unknown>[]) : []
        setStreamRows((prev) => (append ? [...prev, ...rows] : rows))
        const next = config.stream.nextKey && body && typeof body === 'object'
          ? (body as Record<string, unknown>)[config.stream.nextKey]
          : undefined
        const nextStr = next === undefined || next === null || next === '' ? null : String(next)
        setCursor(nextStr)
        setHasMore(Boolean(nextStr))
      } catch (e) {
        setStreamError(e instanceof Error ? e.message : String(e))
        if (!append) setStreamRows([])
      } finally {
        setStreamLoading(false)
      }
    },
    [pluginId, streamBase, streamReady, config.stream.cursorParam, config.stream.nextKey],
  )

  useEffect(() => {
    setActiveRow(null)
    setDetail(null)
    setCursor(null)
    setHasMore(false)
    if (!streamReady) {
      setStreamRows([])
      return
    }
    void loadStream(false, null)
  }, [streamBase, streamReady, loadStream])

  useEffect(() => {
    if (!activeRow) {
      setDetail(null)
      return
    }
    let alive = true
    setDetailLoading(true)
    setDetailError(null)
    const path = applyFilterPath(config.detail.path, filters, { ...(node ?? {}), ...activeRow })
    void pluginRequest<unknown>(pluginId, path)
      .then((body) => {
        if (alive) setDetail(body)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setDetail(null)
        setDetailError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setDetailLoading(false)
      })
    return () => { alive = false }
  }, [pluginId, config.detail.path, filters, node, activeRow])

  const selectedRefs = useMemo<SelectedRefs>(() => {
    const rows = Object.values(selectedRows)
    const idKey = selection?.idKey ?? 'id'
    const gKey = selection?.groupKey ?? 'groupId'
    return {
      ids: rows.map((r) => String(r[idKey] ?? '')).filter(Boolean),
      groupIds: [...new Set(rows.map((r) => String(r[gKey] ?? '')).filter(Boolean))],
    }
  }, [selectedRows, selection])

  const grouped = useMemo(() => {
    if (!selection && !config.stream.groupKey) return [{ key: '', rows: streamRows }]
    const map = new Map<string, Record<string, unknown>[]>()
    for (const r of streamRows) {
      const g = String(r[groupKey] ?? '')
      const k = g || `__row__${String(r[streamIdKey] ?? '')}`
      const list = map.get(k) ?? []
      list.push(r)
      map.set(k, list)
    }
    return [...map.entries()].map(([key, rows]) => ({ key, rows }))
  }, [streamRows, groupKey, selection, config.stream.groupKey, streamIdKey])

  const renderTree = (nodes: Record<string, unknown>[], depth: number): ReactNode => (
    <ul className={depth === 0 ? 'flex flex-col gap-0.5' : 'ml-3 flex flex-col gap-0.5'}>
      {nodes.map((n, i) => {
        const id = String(n[treeIdKey] ?? i)
        const label = String(n[treeLabelKey] ?? n.title ?? n.label ?? n.name ?? id)
        const children = Array.isArray(n[treeChildrenKey])
          ? (n[treeChildrenKey] as Record<string, unknown>[])
          : []
        const active = node !== null && String(node[treeIdKey] ?? '') === id
        return (
          <li key={id}>
            <button
              type="button"
              data-testid={`plugin-tree-node-${id}`}
              onClick={() => {
                setNode(n)
                setActiveRow(null)
              }}
              className={`flex w-full items-center gap-1 rounded px-2 py-1.5 text-left text-xs ${
                active ? 'bg-accent/15 text-fg-strong' : 'text-fg-mid hover:bg-surface-2'
              }`}
            >
              <span className="truncate">{label}</span>
              {typeof n.unread === 'number' && n.unread > 0 ? (
                <span className="text-[11px] text-accent">{String(n.unread)}</span>
              ) : null}
              {/* BUG-1385 监控开关：按 tree.switch 声明通用渲染，零插件业务分支。 */}
              {config.tree.switch ? (
                <span
                  role="switch"
                  aria-checked={!Boolean(n[config.tree.switch.field])}
                  aria-label={config.tree.switch.label ?? 'switch'}
                  title={Boolean(n[config.tree.switch.field])
                    ? (config.tree.switch.offLabel ?? 'off')
                    : (config.tree.switch.onLabel ?? 'on')}
                  data-testid={`plugin-tree-switch-${id}`}
                  className={`ml-auto inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                    !Boolean(n[config.tree.switch.field]) ? 'bg-accent' : 'bg-surface-2'
                  }`}
                  onClick={(e) => {
                    e.stopPropagation()
                    const sw = config.tree.switch!
                    const chatId = n.chatId ?? n[treeIdKey]
                    const a: PluginTemplateAction = {
                      id: `switch-${id}`,
                      intent: sw.intent,
                      method: sw.method,
                      path: sw.path.replace(/\{chatId\}/g, String(chatId)),
                      body: {},
                    }
                    onAction(a, `switch:${id}`, `${sw.label ?? 'switch'} · ${label}`, n)
                  }}
                >
                  <span className={`h-3 w-3 rounded-full bg-background transition-transform ${
                    !Boolean(n[config.tree.switch.field]) ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`} />
                </span>
              ) : null}
            </button>
            {children.length > 0 ? renderTree(children, depth + 1) : null}
          </li>
        )
      })}
    </ul>
  )

  const streamCols = config.stream.columns ?? []
  const detailGroups = config.detail.groups ?? []
  const detailSrc = (detail ?? {}) as Record<string, unknown>

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="plugin-tree-stream-root">
      {/* BUG-1385 P3：三栏占满高度；全局搜索收进内容栏头部下的一行，不再全宽独占。 */}
      <div
        className="grid min-h-0 flex-1 grid-cols-[minmax(12rem,20%)_minmax(0,1fr)_minmax(14rem,24%)] gap-3"
        data-testid="plugin-tree-stream"
      >
      <div className="flex min-h-0 flex-col overflow-hidden rounded-md border border-border-subtle" data-testid="plugin-tree-pane">
        <div className="flex shrink-0 items-center gap-1 border-b border-border-subtle px-2 py-1.5">
          <span className="text-[12px] font-medium text-fg-strong">频道</span>
          {/* BUG-1385 续：快捷入口由模板声明，宿主只按 matchKey 找树节点；零插件业务分支。 */}
          {(config.shortcuts ?? []).map((s) => {
            const target = tree.find((n) => String(n[s.matchKey] ?? '') === String(s.matchValue))
            if (!target) return null
            return (
              <Button
                key={s.id}
                type="button"
                size="xs"
                variant="secondary"
                data-testid={`plugin-tree-shortcut-${s.id}`}
                className="ml-auto"
                onClick={() => {
                  setNode(target)
                  setActiveRow(null)
                }}
              >
                {s.label}
              </Button>
            )
          })}
        </div>
        {/* BUG-1385 订阅分组轨：分组来自 groups.path 真源；点击按 channelIds 过滤树。 */}
        {config.groups ? (
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-border-subtle px-2 py-1.5" data-testid="plugin-group-rail">
            <button
              type="button"
              data-testid="plugin-group-all"
              onClick={() => setActiveGroupId(null)}
              className={`rounded px-1.5 py-0.5 text-[11px] ${
                activeGroupId === null ? 'bg-accent/15 text-fg-strong' : 'text-fg-soft hover:bg-surface-2'
              }`}
            >
              全部订阅
            </button>
            {groups.map((g) => {
              const gid = String(g[config.groups!.idKey ?? 'id'] ?? '')
              const label = String(g[config.groups!.labelKey ?? 'title'] ?? gid)
              const ids = g[config.groups!.channelIdsKey ?? 'channelIds']
              const count = Array.isArray(ids) ? ids.length : 0
              return (
                <button
                  key={gid}
                  type="button"
                  data-testid={`plugin-group-${gid}`}
                  onClick={() => setActiveGroupId(gid)}
                  className={`rounded px-1.5 py-0.5 text-[11px] ${
                    activeGroupId === gid ? 'bg-accent/15 text-fg-strong' : 'text-fg-soft hover:bg-surface-2'
                  }`}
                >
                  {label} <span className="text-fg-soft">{count}</span>
                </button>
              )
            })}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {treeLoading ? <div className="text-xs text-fg-soft" data-testid="plugin-tree-loading">加载中…</div> : null}
          {treeError ? <div className="text-xs text-danger" data-testid="plugin-tree-error">{treeError}</div> : null}
          {!treeLoading && !treeError && tree.length === 0 ? (
            <div className="text-xs text-fg-soft" data-testid="plugin-tree-empty">暂无频道</div>
          ) : null}
          {visibleTree.length > 0 ? renderTree(visibleTree, 0) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-col overflow-hidden rounded-md border border-border-subtle" data-testid="plugin-stream-pane">
        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-2 py-1.5">
          <span className="text-[12px] font-medium text-fg-strong">内容</span>
          {selection ? (
            <span className="text-[11px] text-fg-soft" data-testid="plugin-selection-count">
              已选 {selectedRefs.ids.length} 条
            </span>
          ) : null}
          <div className="ml-auto flex flex-wrap gap-1">
            {actions.map((a) => {
              const key = `bulk:${a.id}`
              const busy = busyKeys.has(key)
              return (
                <Button
                  key={a.id}
                  data-testid={`plugin-action-${a.id}`}
                  disabled={busy}
                  aria-busy={busy}
                  size="xs"
                  variant="secondary"
                  onClick={() => onAction(resolveRowAction(a, node ?? {}), key, a.label ?? a.id, node ?? {}, selectedRefs)}
                >
                  {a.label ?? a.id}{busy ? '…' : ''}
                </Button>
              )
            })}
          </div>
        </div>
        {/* BUG-1385 P3：全局搜索从整行挪进内容栏，紧凑单行，不再全宽独占。 */}
        {config.topSearch ? (
          <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-2 py-1.5" data-testid="plugin-top-search">
            <input
              type="search"
              value={topKeyword}
              data-testid="plugin-top-search-input"
              placeholder={config.topSearch.placeholder ?? '搜索'}
              onChange={(e) => setTopKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !topKeyword.trim()) return
                const param = config.topSearch!.keywordParam ?? 'keyword'
                const sep = config.topSearch!.path.includes('?') ? '&' : '?'
                const path = `${config.topSearch!.path}${sep}${param}=${encodeURIComponent(topKeyword.trim())}`
                void pluginRequest<unknown>(pluginId, path)
                  .then((body) => {
                    const items = Array.isArray(body) ? body : (body as { items?: unknown } | null)?.items
                    setStreamRows(Array.isArray(items) ? (items as Record<string, unknown>[]) : [])
                    setActiveRow(null)
                  })
                  .catch(() => setStreamRows([]))
              }}
              className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-xs text-fg-strong placeholder:text-fg-soft focus:border-accent focus:outline-none"
            />
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {!streamReady ? (
            <div className="py-10 text-center text-xs text-fg-soft" data-testid="plugin-stream-hint">请选择左侧频道</div>
          ) : null}
          {streamError ? <div className="text-xs text-danger" data-testid="plugin-stream-error">{streamError}</div> : null}
          {streamReady && streamLoading && streamRows.length === 0 ? (
            <div className="text-xs text-fg-soft" data-testid="plugin-stream-loading">加载中…</div>
          ) : null}
          {streamReady && !streamLoading && !streamError && streamRows.length === 0 ? (
            <div className="py-10 text-center text-xs text-fg-soft" data-testid="plugin-stream-empty">暂无消息</div>
          ) : null}
          {streamReady ? grouped.map((g) => {
            const gRows = g.rows
            const isGroup = g.key !== '' && !g.key.startsWith('__row__')
            const allSelected = gRows.length > 0 && gRows.every((r) => Boolean(selectedRows[String(r[streamIdKey] ?? '')]))
            return (
              <div key={g.key || 'all'} className="mb-2" data-testid={isGroup ? `plugin-stream-group-${g.key}` : undefined}>
                {isGroup ? (
                  <div className="mb-1 flex items-center gap-1.5 rounded bg-surface-2 px-2 py-1 text-[11px] text-fg-mid">
                    {selection ? (
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        data-testid="plugin-selection-group-checkbox"
                        checked={allSelected}
                        onChange={() => {
                          const want = !allSelected
                          for (const r of gRows) {
                            const on = Boolean(selectedRows[String(r[streamIdKey] ?? '')])
                            if (on !== want) onToggleSelected(r)
                          }
                        }}
                      />
                    ) : null}
                    <span>相册组 {g.key.length > 6 ? g.key.slice(-6) : g.key}</span>
                    <span className="text-fg-soft">· {gRows.length} 条</span>
                  </div>
                ) : null}
                {gRows.map((row, i) => {
                  const rid = String(row[streamIdKey] ?? i)
                  const active = activeRow !== null && String(activeRow[streamIdKey] ?? '') === rid
                  const title = String(row.title ?? row.caption ?? row.fileName ?? `#${i + 1}`)
                  return (
                    <div
                      key={rid}
                      data-testid="plugin-stream-row"
                      onClick={() => setActiveRow(row)}
                      className={`mb-1 flex cursor-pointer flex-col gap-1 rounded px-2 py-1.5 text-xs ${
                        active ? 'bg-accent/10' : 'hover:bg-surface-2'
                      }`}
                    >
                      {/* BUG-1385 P3 主行：勾选 + 标题 + 类型徽标，标题独占剩余宽度。 */}
                      <div className="flex min-w-0 items-center gap-2" data-testid="plugin-stream-row-main">
                        {selection ? (
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0"
                            data-testid="plugin-selection-checkbox"
                            checked={Boolean(selectedRows[rid])}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => onToggleSelected(row)}
                          />
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-fg-strong" title={title} data-testid="plugin-stream-cell-title">
                          {title}
                        </span>
                        {streamCols.filter((c) => c.type === 'badge').map((c) => (
                          <span
                            key={c.key}
                            className="shrink-0 text-fg-soft"
                            data-testid={`plugin-stream-cell-${c.key}`}
                            title={String(row[c.key] ?? '')}
                          >
                            {renderValue(c.type ?? 'text', row[c.key])}
                          </span>
                        ))}
                      </div>
                      {/* BUG-1385 P3 次行：元信息居左、动作居右，不再与主行挤成乱麻。 */}
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2" data-testid="plugin-stream-row-meta">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-fg-soft">
                          {streamCols.filter((c) => c.type !== 'title' && c.type !== 'badge').map((c) => (
                            <span
                              key={c.key}
                              className="truncate"
                              data-testid={`plugin-stream-cell-${c.key}`}
                              title={String(row[c.key] ?? '')}
                            >
                              {c.label ? `${c.label} ` : ''}{renderValue(c.type ?? 'text', row[c.key])}
                            </span>
                          ))}
                        </div>
                        <div className="flex shrink-0 items-center gap-1" data-testid="plugin-stream-row-actions">
                          {(config.stream.actions ?? []).map((a) => {
                            const key = `${rid}:${a.id}`
                            const busy = busyKeys.has(key)
                            return (
                              <Button
                                key={a.id}
                                data-testid={`plugin-action-${a.id}`}
                                disabled={busy}
                                aria-busy={busy}
                                size="xs"
                                variant="secondary"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onAction(resolveRowAction(a, row), key, `${a.label ?? a.id} · ${title}`, row, selectedRefs)
                                }}
                              >
                                {a.label ?? a.id}{busy ? '…' : ''}
                              </Button>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          }) : null}
          {streamReady && hasMore && cursor ? (
            <div className="flex justify-center py-2">
              <Button
                size="xs"
                variant="secondary"
                data-testid="plugin-stream-more"
                disabled={streamLoading}
                onClick={() => void loadStream(true, cursor)}
              >
                {streamLoading ? '加载中…' : '加载更多'}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 flex-col overflow-hidden rounded-md border border-border-subtle" data-testid="plugin-detail-pane">
        <div className="shrink-0 border-b border-border-subtle px-2 py-1.5 text-[12px] font-medium text-fg-strong">详情</div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {!activeRow ? <div className="text-xs text-fg-soft" data-testid="plugin-detail-hint">请选择一条消息</div> : null}
          {detailLoading ? <div className="text-xs text-fg-soft" data-testid="plugin-detail-loading">加载中…</div> : null}
          {detailError ? <div className="text-xs text-danger" data-testid="plugin-detail-error">{detailError}</div> : null}
          {activeRow && detail && !detailLoading ? (
            detailGroups.length > 0 ? (
              <div className="flex flex-col gap-2" data-testid="plugin-detail">
                {detailGroups.map((g, gi) => (
                  <SectionCard key={g.title ?? gi} title={g.title ?? ''}>
                    <dl className="grid grid-cols-[minmax(4rem,auto)_1fr] gap-x-2 gap-y-1 text-xs">
                      {(g.items ?? []).map((it) => (
                        <div key={it.key} className="contents" data-testid={`plugin-detail-field-${it.key}`}>
                          <dt className="text-fg-soft">{it.label ?? it.key}</dt>
                          <dd className="min-w-0">{renderValue(it.type ?? 'text', detailSrc[it.key])}</dd>
                        </div>
                      ))}
                    </dl>
                  </SectionCard>
                ))}
              </div>
            ) : (
              <dl className="grid grid-cols-[minmax(4rem,auto)_1fr] gap-x-2 gap-y-1 text-xs" data-testid="plugin-detail">
                {Object.keys(detailSrc).map((k) => (
                  <div key={k} className="contents">
                    <dt className="text-fg-soft">{k}</dt>
                    <dd className="min-w-0 break-words">{renderValue('text', detailSrc[k])}</dd>
                  </div>
                ))}
              </dl>
            )
          ) : null}
        </div>
      </div>
      </div>
    </div>
  )
}

/**
 * BUG-1385 G6：声明式 phone-code 账号布局。
 *
 * 宿主只认三步端点（session / start / code）与键名，不认 Telegram：
 * 先读会话，未登录时填手机号发码，再提交验证码，成功后重读会话。
 * 2FA 密码阶段由插件在 code 响应里告知（`message`），宿主照常把输入框值提交。
 */
function AccountLayout({ pluginId, account }: { pluginId: string; account: PluginTemplateAccount }) {
  const phoneKey = account.phoneKey ?? 'phone'
  const codeKey = account.codeKey ?? 'code'
  const [session, setSession] = useState<Record<string, unknown> | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const body = await pluginRequest<Record<string, unknown>>(pluginId, account.session.path)
      setSession(body && typeof body === 'object' ? body : {})
      if (typeof body?.phone === 'string' && body.phone) setPhone(body.phone)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [pluginId, account.session.path])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const authorized = Boolean(session?.authorized)

  const start = async () => {
    if (!phone.trim()) {
      setError('请输入手机号（E.164，如 +8613912345678）')
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const body = await pluginRequest<Record<string, unknown>>(pluginId, account.start.path, {
        method: 'POST',
        body: JSON.stringify({ [phoneKey]: phone.trim() }),
        headers: { 'content-type': 'application/json' },
      })
      setStep('code')
      setMessage(typeof body?.message === 'string' ? body.message : '验证码已发送，请查看 Telegram')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submitCode = async () => {
    if (!code.trim()) {
      setError('请输入验证码或两步验证密码')
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const body = await pluginRequest<Record<string, unknown>>(pluginId, account.code.path, {
        method: 'POST',
        body: JSON.stringify({ [phoneKey]: phone.trim(), [codeKey]: code.trim() }),
        headers: { 'content-type': 'application/json' },
      })
      const nextPhase = typeof body?.phase === 'string' ? body.phase : ''
      if (nextPhase === 'PasswordRequired') {
        setMessage('账号开启两步验证：请输入密码后再提交')
        setCode('')
      } else {
        setMessage('登录成功')
        setCode('')
        setStep('phone')
        await refresh()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto" data-testid="plugin-account">
      {error ? <PageError testId="plugin-account-error" message={error} /> : null}
      {loading && !session ? (
        <div className="text-xs text-fg-soft" data-testid="plugin-account-loading">读取会话中…</div>
      ) : null}
      {session ? (
        <SectionCard title="Telegram 账号">
          <div className="flex flex-col gap-3">
            <div className="text-xs text-fg-mid" data-testid="plugin-account-status">
              {authorized
                ? `已登录${session.userId ? ` · 用户 ${String(session.userId)}` : ''}${session.phone ? ` · ${String(session.phone)}` : ''}`
                : `未登录${typeof session.reason === 'string' && session.reason ? ` · ${session.reason}` : ''}`}
            </div>
            {!authorized ? (
              <>
                <label className="flex flex-col gap-1 text-xs text-fg-mid">
                  <span>手机号</span>
                  <Input
                    type="text"
                    value={phone}
                    disabled={busy || step === 'code'}
                    data-testid="plugin-account-phone"
                    placeholder="+8613912345678"
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </label>
                {step === 'phone' ? (
                  <div className="flex justify-end">
                    <Button size="xs" data-testid="plugin-account-start" disabled={busy} onClick={() => void start()}>
                      {busy ? '发送中…' : '发送验证码'}
                    </Button>
                  </div>
                ) : (
                  <>
                    <label className="flex flex-col gap-1 text-xs text-fg-mid">
                      <span>验证码 / 两步验证密码</span>
                      <Input
                        type="text"
                        value={code}
                        disabled={busy}
                        data-testid="plugin-account-code"
                        onChange={(e) => setCode(e.target.value)}
                      />
                    </label>
                    <div className="flex justify-end gap-2">
                      <Button
                        size="xs"
                        variant="secondary"
                        data-testid="plugin-account-back"
                        disabled={busy}
                        onClick={() => {
                          setStep('phone')
                          setCode('')
                          setMessage(null)
                        }}
                      >
                        返回
                      </Button>
                      <Button size="xs" data-testid="plugin-account-submit" disabled={busy} onClick={() => void submitCode()}>
                        {busy ? '提交中…' : '提交'}
                      </Button>
                    </div>
                  </>
                )}
                {message ? (
                  <div className="text-xs text-fg-mid" role="status" data-testid="plugin-account-message">{message}</div>
                ) : null}
              </>
            ) : null}
          </div>
        </SectionCard>
      ) : null}
    </div>
  )
}

interface JsonSchemaProperty {
  type?: string
  title?: string
  description?: string
  enum?: unknown[]
  default?: unknown
  format?: string
}

/**
 * BUG-1385 G7：通用 JSON Schema 配置表单。
 * schema 来自插件声明路径（`settings.schema`），值走宿主持久化端点 `/api/plugins/:id/config`。
 * 宿主只按 schema 渲染 string/number/boolean/enum，不解释 APP_ID 等具体键名。
 */
function SchemaForm({
  pluginId,
  schemaPath,
  pageTitle,
  onDone,
}: {
  pluginId: string
  schemaPath: string
  pageTitle?: string
  onDone: () => void | Promise<void>
}) {
  const [schema, setSchema] = useState<{ properties?: Record<string, JsonSchemaProperty>; required?: string[] } | null>(null)
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    Promise.all([
      pluginRequest<{ properties?: Record<string, JsonSchemaProperty>; required?: string[] }>(pluginId, schemaPath),
      fetchPluginConfig(pluginId),
    ])
      .then(([sch, cfg]) => {
        if (!alive) return
        setSchema(sch && typeof sch === 'object' ? sch : {})
        const init: Record<string, unknown> = {}
        for (const [k, p] of Object.entries(sch?.properties ?? {})) {
          if (cfg && k in cfg) init[k] = cfg[k]
          else if (p.default !== undefined) init[k] = p.default
          else if (p.type === 'boolean') init[k] = false
          else init[k] = ''
        }
        setValues(init)
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [pluginId, schemaPath])

  const submit = async () => {
    setSaving(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {}
      for (const [k, p] of Object.entries(schema?.properties ?? {})) {
        const v = values[k]
        if (p.type === 'number' || p.type === 'integer') {
          if (v !== '' && v !== undefined && v !== null) payload[k] = Number(v)
        } else if (p.type === 'boolean') {
          payload[k] = Boolean(v)
        } else {
          payload[k] = v === undefined || v === null ? '' : String(v)
        }
      }
      await savePluginConfig(pluginId, payload)
      await onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const props = Object.entries(schema?.properties ?? {})
  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto"
      data-testid="plugin-schema-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {error ? <PageError testId="plugin-error" message={error} /> : null}
      {loading ? <div className="text-xs text-fg-soft" data-testid="plugin-schema-loading">加载配置…</div> : null}
      {!loading && props.length === 0 ? (
        <div className="text-xs text-fg-soft" data-testid="plugin-schema-empty">该插件未声明配置项</div>
      ) : null}
      {!loading && props.length > 0 ? (
        <SectionCard title={pageTitle ?? ''}>
          <div className="flex flex-col gap-2">
            {props.map(([k, p]) => {
              const v = values[k]
              return (
                <label key={k} className="flex flex-col gap-1" data-testid={`plugin-schema-field-${k}`}>
                  <span className="text-xs text-fg-soft">{p.title ?? k}</span>
                  {Array.isArray(p.enum) && p.enum.length > 0 ? (
                    <NativeSelect
                      className="w-full"
                      value={String(v ?? '')}
                      onChange={(val) => setValues((s) => ({ ...s, [k]: val }))}
                      options={p.enum.map((o) => ({ value: String(o), label: String(o) }))}
                      ariaLabel={p.title ?? k}
                      testId={`plugin-schema-field-${k}-select`}
                    />
                  ) : p.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={Boolean(v)}
                      onChange={(e) => setValues((s) => ({ ...s, [k]: e.target.checked }))}
                    />
                  ) : p.type === 'number' || p.type === 'integer' ? (
                    <Input
                      type="number"
                      value={String(v ?? '')}
                      onChange={(e) => setValues((s) => ({ ...s, [k]: e.target.value }))}
                      aria-label={p.title ?? k}
                    />
                  ) : (
                    <Input
                      type={p.format === 'password' ? 'password' : 'text'}
                      value={String(v ?? '')}
                      onChange={(e) => setValues((s) => ({ ...s, [k]: e.target.value }))}
                      aria-label={p.title ?? k}
                    />
                  )}
                  {p.description ? <span className="text-[11px] text-fg-soft">{p.description}</span> : null}
                </label>
              )
            })}
          </div>
        </SectionCard>
      ) : null}
      <div className="flex justify-end">
        <Button data-testid="plugin-schema-submit" disabled={saving || loading} size="sm" type="submit">
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </form>
  )
}
