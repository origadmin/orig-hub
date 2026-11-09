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
 * 「取不到」与「没有」严格分开（BUG-176 教训）：模板拉取失败必须把 HTTP 原因直出，
 * 不许渲染成空页面 —— 那会让「插件坏了」看起来像「这页本来就没内容」。
 */
import { useCallback, useEffect, useState } from 'react'
import { fetchPluginUi, type PluginTemplate } from '../api/daemon'
import { PageError, PageTemplate } from './PageTemplate'
import { TemplateRenderer } from './TemplateRenderer'

export function PluginPage(props: { pluginId: string; title?: string }) {
  const { pluginId, title } = props
  const [template, setTemplate] = useState<PluginTemplate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetchPluginUi(pluginId)
      setTemplate(r.template)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setTemplate(null)
    } finally {
      setLoading(false)
    }
  }, [pluginId])

  useEffect(() => {
    void load()
  }, [load])

  const pageTitle = title ?? template?.title ?? pluginId

  return (
    <PageTemplate testId="plugin-page" title={pageTitle}>
      {error ? (
        <PageError testId="plugin-page-error" message={error} retryLabel="重试" onRetry={() => void load()} />
      ) : loading && !template ? (
        <div className="py-16 text-center text-xs text-fg-soft" data-testid="plugin-page-loading">
          加载插件页面…
        </div>
      ) : template ? (
        <TemplateRenderer pageTitle={pageTitle} pluginId={pluginId} template={template} />
      ) : null}
    </PageTemplate>
  )
}
