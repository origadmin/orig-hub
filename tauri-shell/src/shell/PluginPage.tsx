/**
 * `PluginPage` —— 插件域一级页的**唯一宿主**（BUG-848 §3.4）。
 *
 * 为什么需要它：2026-10-30 裁定的验收硬指标是「**新增插件后前端 `git diff --stat` = 0**」。
 * 这条指标只有在「侧栏项 + 页面渲染」都由**注册表数据**驱动、没有任何逐插件分支时才可能成立
 * —— 一旦某个插件在 `MainLayout` 里占一条 `view === 'xxx'` 分支，新增插件就必须改宿主代码。
 *
 * 因此本组件是 `plugin:<id>` 的**唯一落点**：
 *   1. 取 `/api/plugins/:id/ui`（声明式模板，宿主不执行插件代码）；
 *   2. 用 `PageTemplate` 提供页面壳（留白 / `page-title` / 错误态 / 空态）；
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
    setPage(id)
  }

  // 配置保存成功 → 回主浏览页刷新（baseUrl 生效后列表不再报「未配置」）。
  const afterSave = useCallback(() => {
    if (page !== 'main') setPage('main')
  }, [page])

  const hasConfigPage = pages.some((p) => p.id === 'config')
  const pageTitle = title ?? template?.title ?? pluginId

  return (
    <PageTemplate testId="plugin-page" title={pageTitle}>
      {pages.length > 1 ? (
        <div className="flex items-center gap-1 border-b border-border-subtle" data-testid="plugin-page-tabs">
          {pages.map((p) => (
            <button
              key={p.id}
              type="button"
              data-testid={`plugin-page-tab-${p.id}`}
              aria-pressed={p.id === page}
              onClick={() => switchPage(p.id)}
              className={
                p.id === page
                  ? 'border-b-2 border-accent px-3 py-2 text-xs font-medium text-fg-strong'
                  : 'border-b-2 border-transparent px-3 py-2 text-xs text-fg-soft hover:text-fg-strong'
              }
            >
              {p.label}
            </button>
          ))}
        </div>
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
        />
      ) : null}
    </PageTemplate>
  )
}
