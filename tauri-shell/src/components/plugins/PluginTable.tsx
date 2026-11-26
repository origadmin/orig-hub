/**
 * BUG-1091 裁定 A：插件管理的**唯一列表视图**。
 *
 * 数据只有一份：`/api/config` 的 `plugins[]`（`DaemonPlugin`），由 daemon 的
 * 静态白名单 + 本地注册表拼成。本组件只做投影，不发明第二套插件格式、不按
 * 插件 id 分支（新增插件前端零改动）。内置 service（含 TG）、binary、
 * `.ohplug` 注册表插件一律同表同列：状态 / 版本 / 来源 / 启停。
 */
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import type { DaemonPlugin } from '../../api/daemon'
import { useTranslation } from '../../i18n'

export interface UnifiedPluginTableProps {
  plugins: DaemonPlugin[]
  busyId?: string | null
  onToggle?: (plugin: DaemonPlugin) => void
  onUninstall?: (id: string) => void
  onOpen?: (id: string) => void
}

/** 运行形态列：缺省 `service`（兼容旧快照），不写任何插件 id 判断。 */
export function pluginKindText(p: DaemonPlugin, t: (key: string) => string): string {
  switch (p.kind ?? 'service') {
    case 'binary':
      return t('plugins.table.kindBinary')
    case 'library':
      return t('plugins.table.kindLibrary')
    case 'script':
      return t('plugins.table.kindScript')
    default:
      return t('plugins.table.kindService')
  }
}

/** 来源列：注册表 > binary 三档探测 > 随程序内置。 */
export function pluginSourceText(p: DaemonPlugin, t: (key: string) => string): string {
  if (p.registry) return t('plugins.table.sourceRegistry')
  if (p.source) return t(`about.binarySource.${p.source}`)
  return t('plugins.table.sourceBuiltin')
}

/** 状态列：binary 看 installed；service/registry 看 enabled + running。 */
export function pluginStateText(p: DaemonPlugin, t: (key: string) => string): string {
  if (p.kind === 'binary') {
    return p.installed ? t('plugins.table.stateInstalled') : t('plugins.table.stateMissing')
  }
  if (!p.enabled) return t('plugins.table.stateDisabled')
  if (p.running) return t('plugins.table.stateRunning')
  return t('plugins.table.stateNotRunning')
}

/** 启停归 service 型（binary 无进程、library/script 随包生效，点了必 422）。 */
export function pluginCanToggle(p: DaemonPlugin): boolean {
  return (p.kind ?? 'service') === 'service'
}

export function UnifiedPluginTable({
  plugins,
  busyId,
  onToggle,
  onUninstall,
  onOpen,
}: UnifiedPluginTableProps) {
  const { t } = useTranslation()
  if (plugins.length === 0) {
    return (
      <p className="text-[11px] text-muted" data-testid="plugins-unified-empty">
        {t('plugins.tableEmpty')}
      </p>
    )
  }
  return (
    <div className="overflow-x-auto" data-testid="plugins-unified-table">
      <table className="w-full table-fixed border-collapse text-[11px]">
        <thead>
          <tr className="border-b border-border-subtle/70 text-left text-muted">
            <th className="w-[24%] py-1 pr-2 font-medium">{t('plugins.table.colName')}</th>
            <th className="w-[12%] py-1 pr-2 font-medium">{t('plugins.table.colKind')}</th>
            <th className="w-[20%] py-1 pr-2 font-medium">{t('plugins.table.colStatus')}</th>
            <th className="w-[14%] py-1 pr-2 font-medium">{t('plugins.table.colVersion')}</th>
            <th className="w-[14%] py-1 pr-2 font-medium">{t('plugins.table.colSource')}</th>
            <th className="py-1 font-medium">{t('plugins.table.colActions')}</th>
          </tr>
        </thead>
        <tbody>
          {plugins.map((p) => {
            const state = pluginStateText(p, t)
            return (
              <tr
                key={p.id}
                className="border-b border-border-subtle/40 align-middle last:border-b-0"
                data-testid="plugins-unified-row"
                data-plugin-id={p.id}
                data-kind={p.kind ?? 'service'}
                data-enabled={p.enabled ? '1' : '0'}
              >
                <td className="py-1.5 pr-2" data-testid="plugins-unified-name">
                  <span className="block truncate font-medium text-fg-strong" title={p.label}>{p.label}</span>
                  <span className="block truncate font-mono text-[10px] text-muted" title={p.id}>{p.id}</span>
                </td>
                <td className="py-1.5 pr-2 text-muted" data-testid="plugins-unified-kind">
                  {pluginKindText(p, t)}
                </td>
                <td className="py-1.5 pr-2" data-testid="plugins-unified-status">
                  <Badge variant={p.enabled && (p.kind === 'binary' || p.running) ? 'success' : 'outline'}>
                    {state}
                  </Badge>
                  {p.lastError || p.probeError ? (
                    <span
                      className="mt-0.5 block truncate text-[10px] text-danger"
                      title={p.lastError || p.probeError || undefined}
                    >
                      {p.lastError || p.probeError}
                    </span>
                  ) : null}
                </td>
                <td className="py-1.5 pr-2 text-muted" data-testid="plugins-unified-version">
                  {p.version?.trim() || t('plugins.table.versionBundled')}
                </td>
                <td className="py-1.5 pr-2 text-muted" data-testid="plugins-unified-source">
                  {pluginSourceText(p, t)}
                </td>
                <td className="py-1.5">
                  <div className="flex flex-wrap items-center gap-1" data-testid="plugins-unified-actions">
                    {pluginCanToggle(p) && onToggle ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busyId === p.id}
                        onClick={() => onToggle(p)}
                        data-testid={`plugins-unified-toggle-${p.id}`}
                      >
                        {p.enabled ? t('plugins.disable') : t('plugins.enable')}
                      </Button>
                    ) : null}
                    {p.enabled && (p.ui || p.hasService) && onOpen ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onOpen(p.id)}
                        data-testid={`plugins-unified-open-${p.id}`}
                      >
                        {t('plugins.open')}
                      </Button>
                    ) : null}
                    {p.registry && onUninstall ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="text-danger"
                        onClick={() => onUninstall(p.id)}
                        data-testid={`plugins-unified-uninstall-${p.id}`}
                      >
                        {t('plugins.uninstall')}
                      </Button>
                    ) : null}
                    {!pluginCanToggle(p) && !p.registry ? (
                      <span className="text-[10px] text-muted">{t('plugins.capabilityOnly')}</span>
                    ) : null}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
