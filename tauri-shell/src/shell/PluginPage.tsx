/**
 * `PluginPage` —— 插件域一级页的**唯一宿主**（BUG-848 §3.4）。
 *
 * 为什么需要它：2026-10-30 裁定的验收硬指标是「**新增插件后前端 `git diff --stat` = 0**」。
 * 这条指标只有在「侧栏项 + 页面渲染」都由**注册表数据**驱动、没有任何逐插件分支时才可能成立
 * —— 一旦某个插件在 `MainLayout` 里占一条 `view === 'xxx'` 分支，新增插件就必须改宿主代码。
 *
 * 因此本组件是 `plugin:<id>` 的**唯一落点**：
 *   1. 取 `/api/plugins/:id/ui`（声明式模板，宿主不执行插件代码）；
 *   2. 用 `PageTemplate` 提供页面壳（留白 / 错误态 / 空态；页面标题在工具栏由 `ContextBar` 渲染，BUG-1135）；
 *   3. 交给 `TemplateRenderer` 按 `layout` 渲染。
 *
 * 声明式多 UI 页（M8/F9，2026-11-19）：后端响应 `pages` 列出该插件真实存在的页
 * （主浏览页 main + 约定的配置页 config），本组件据此渲染页签；单页则不显示页签条。
 * 配置表单保存成功后自动切回浏览页并刷新 —— 站点地址填好后列表即可正常拉取。
 *
 * 「取不到」与「没有」严格分开（BUG-176 教训）：模板拉取失败必须把 HTTP 原因直出，
 * 不许渲染成空页面 —— 那会让「插件坏了」看起来像「这页本来就没内容」。
 */
import { useCallback, useEffect, useState } from 'react'
import { fetchPluginUi, type PluginTemplate, type PluginUiPage } from '../api/daemon'
import type { ViewerItem } from '../types'
import { TabRow, type TabRowItem } from '../components/ui/TabRow'
import { PageError, PageTemplate } from './PageTemplate'
import { TemplateRenderer } from './TemplateRenderer'

export function PluginPage(props: {
  pluginId: string
  title?: string
  onOpenViewer?: (v: { items: ViewerItem[]; index: number; title?: string; continuous?: boolean }) => void
}) {
  const { pluginId, title, onOpenViewer } = props
  const [page, setPage] = useState('main')
  const [pages, setPages] = useState<PluginUiPage[]>([])
  const [template, setTemplate] = useState<PluginTemplate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  /**
   * BUG-1142：声明式下钻的行上下文（如 `{chatId}`）。只活在页面状态里，
   * 不进 URL、不进 localStorage；切页/离开即清空，避免下钻到 B 频道后
   * 再点「浏览」页签仍拿着 A 的 chatId。
   */
  const [context, setContext] = useState<Record<string, unknown>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetchPluginUi(pluginId, page)
      setTemplate(r.template)
      setPages(r.pages ?? [{ id: 'main', label: '浏览', default: true }])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setTemplate(null)
    } finally {
      setLoading(false)
    }
  }, [pluginId, page])

  useEffect(() => {
    void load()
  }, [load])

  // 切页时清掉当前模板，避免配置页内容闪现在浏览页上。
  const switchPage = (id: string) => {
    if (id === page) return
    setTemplate(null)
    // BUG-1142：内容页 ↔ 详情页互切要保留下钻上下文（否则回到内容页时
    // `{chatId}` 丢失，消息列表变 422）。回到「浏览/配置」才清空。
    setContext((prev) => (id === 'main' || id === 'config' ? {} : prev))
    setPage(id)
  }

  /** BUG-1142：行级 drill 动作只给页 id + 参数，宿主不解释参数语义。 */
  const navigate = useCallback((target: string, params: Record<string, unknown>) => {
    if (target === page) return
    setTemplate(null)
    setContext(params)
    setPage(target)
  }, [page])

  // 配置保存成功 → 回主浏览页刷新（baseUrl 生效后列表不再报「未配置」）。
  const afterSave = useCallback(() => {
    if (page !== 'main') setPage('main')
  }, [page])

  const hasConfigPage = pages.some((p) => p.id === 'config')
  /**
   * BUG-1135：页面标题唯一落点是工具栏（`ContextBar` > `ViewTitle`，文案取 pluginNav）。
   * 这里不再把 `title` 传给 `PageTemplate` —— 那会在内容区渲染第二个 `page-title`。
   * `pageTitle` 保留，仅为 `TemplateRenderer` 的 form 布局提供节标题（SectionCard 语义，非页面标题）。
   */
  const pageTitle = title ?? template?.title ?? pluginId

  return (
    <PageTemplate testId="plugin-page">
      {/*
        BUG-1137：页签统一走 `TabRow` 原语（BUG-1010 裁定「我在看哪一屏」的唯一实现），
        与格式转换页 / 媒体详情页逐 px 同款 —— 旧实现手写 button + border + px-3 py-2，
        与内置域的 32px 行 / 2px 覆盖下划线 / 12px 文字三套参数不一致，用户报「TAB 实现方式不一样」。
        testid 保持 plugin-page-tabs / plugin-page-tab-<id> 不变，既有验收零改动。
        pages 元数据仍是唯一真源（daemon 探测 ui/config.json 生成 config 项），零逐插件分支。
      */}
      {pages.filter((p) => p.tab !== false).length > 1 ? (
        <TabRow
          testId="plugin-page-tabs"
          ariaLabel="插件页面"
          items={pages.filter((p) => p.tab !== false).map((p): TabRowItem => ({
            id: p.id,
            label: p.label,
            active: p.id === page,
            onSelect: () => switchPage(p.id),
            testId: `plugin-page-tab-${p.id}`,
          }))}
        />
      ) : null}
      {error ? (
        <PageError testId="plugin-page-error" message={error} retryLabel="重试" onRetry={() => void load()} />
      ) : loading && !template ? (
        <div className="py-16 text-center text-xs text-fg-soft" data-testid="plugin-page-loading">
          加载插件页面…
        </div>
      ) : template ? (
        <TemplateRenderer
          pageTitle={pageTitle}
          pluginId={pluginId}
          template={template}
          onAfterSave={afterSave}
          configAvailable={hasConfigPage}
          onOpenConfig={hasConfigPage ? () => switchPage('config') : undefined}
          onOpenViewer={onOpenViewer}
          context={context}
          onNavigate={navigate}
        />
      ) : null}
    </PageTemplate>
  )
}
