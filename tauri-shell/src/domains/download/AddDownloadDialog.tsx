import { useEffect, useState } from 'react'
import { DialogShell } from '../../components/ui/dialog'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Stepper } from '../../components/ui/stepper'
import { DirectoryPicker } from '../../components/DirectoryPicker'
import {
  InterfacePickerDialog,
  type InterfaceSelection,
} from '../../components/InterfacePickerDialog'
import { Switch } from '../../components/ui/switch'
import { useStore } from '../../store/useStore'
import { getConfig, getResolverConfig, probeDownloadPath, type PathProbeResult } from '../../api/daemon'
import type { ProxyView, ResolverView } from '../../api/daemon'
import { filenameFromUrl } from '../../lib/utils'
import { useTranslation } from '../../i18n'

interface Props {
  open: boolean
  onClose: () => void
}

export function AddDownloadDialog({ open, onClose }: Props) {
  const { t } = useTranslation()
  const addDownload = useStore((s) => s.addDownload)
  const setError = useStore((s) => s.setError)
  const settings = useStore((s) => s.settings)
  const [url, setUrl] = useState('')
  const [filename, setFilename] = useState('')
  const [outputPath, setOutputPath] = useState('')
  const [maxConnections, setMaxConnections] = useState(8)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // 多网卡：弹窗选择（全局设置默认带入，纯选择）
  const [ifaces, setIfaces] = useState<InterfaceSelection>({
    primary: settings.primaryInterface,
    enabledNames: Object.keys(settings.enabledInterfaces),
  })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [classify, setClassify] = useState(settings.autoClassify)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [overwrite, setOverwrite] = useState(false)
  // BUG-1327：目标路径预检结果（文件名/目录/分类变化后刷新），用于提交前告知重名。
  const [pathProbe, setPathProbe] = useState<PathProbeResult | null>(null)
  // BUG-992：CDN 加速单任务覆盖。三态：跟随全局 / 强制开 / 强制关。
  const [accelOverride, setAccelOverride] = useState<'global' | 'on' | 'off'>('global')
  // 选中的加速源子集 id；空 = 不限定（跟随全局全部候选）。
  const [accelSourceIds, setAccelSourceIds] = useState<string[]>([])
  // 引擎下发的加速点清单 + 全局开关（零硬编码，按条目渲染）。
  const [resolverView, setResolverView] = useState<ResolverView | null>(null)
  // BUG-935 第四次裁定：本对话框不提供单次覆盖入口；下载通道的三档
  // （直连 / 使用统一地址 / 独立设置）由引擎 GET /api/config 的 proxy 视图
  // 唯一决定。显示值必须回读引擎，禁止写死「沿用全局」这类假信息。
  const [proxyView, setProxyView] = useState<ProxyView | null>(null)
  // 默认保存目录 = **生效根**（BUG-1320）。
  //
  // 旧实现取 `default_download_dir`，那是**名义**平台默认（`C:\Users\…\Downloads`），
  // 且不随用户配置变化 —— 直接违反 `api/daemon.ts:401-407` 的契约原文
  // 「它只是名义值，**不得当写点**；实际落点看 manual_download_root /
  // effective_download_root」。后果：占位恒显示 C 盘、改完默认路径不刷新，
  // 而真实落盘在 D 盘，显示值与落盘值长期分叉。
  //
  // 现在取 `effective_download_root`（回退 `manual_download_root`），并把该值
  // **实填进值域**（见下方 effect）—— 用户不改就用它，与市面下载工具一致；
  // 提交时也带上它，不再依赖后端回退链，三者恒等。
  const [defaultDir, setDefaultDir] = useState('')
  // 名义平台默认（`C:/Users/<u>/Downloads`）。**只作下拉里的一条锚点**，
  // 绝不当默认根、绝不作落点（2026-10-19 裁定禁写 C 盘）。
  // 用户改到 D 盘之后仍要能一键切回平台默认，所以它必须出现在候选里。
  const [nominalDir, setNominalDir] = useState('')

  // 打开时拉一次生效根（daemon 下发，替代写死的 ~/Downloads）。
  useEffect(() => {
    if (!open) return
    getConfig()
      .then((c) => {
        const root = c.effective_download_root || c.manual_download_root || ''
        setDefaultDir(root)
        // 名义默认只进候选，不进值域（它不是落点）。
        setNominalDir(c.default_download_dir ?? '')
        // 默认值进入**值域**：只做 placeholder 等于「默认未选」，
        // 用户无法确认这一单落到哪，也看不到自己改过的默认是否生效。
        setOutputPath((prev) => (prev.trim() ? prev : root))
        setProxyView(c.proxy ?? null)
      })
      .catch(() => {
        // 取不到 ≠ 没有：不编造生效值，交给下面的 badge 直出不可用原因。
        setProxyView(null)
      })
    // BUG-992：拉加速点清单 + 全局开关（只读端点，失败不阻断弹窗）。
    getResolverConfig()
      .then((r) => setResolverView(r))
      .catch(() => {
        // 取不到 ≠ 没有：保留 null，选择块据此常显但禁用 + 直出原因。
        setResolverView(null)
      })
  }, [open])

  // BUG-1327：文件名 / 目录 / 分类确定后预检目标是否已存在。防抖，避免每次按键都打后端；
  // 纯读端点失败不阻断提交，只清空提示（不编造「无冲突」）。
  useEffect(() => {
    if (!open) return
    const fn = filename.trim()
    if (!fn) { setPathProbe(null); return }
    const timer = window.setTimeout(() => {
      probeDownloadPath({
        filename: fn,
        output_path: outputPath.trim() || defaultDir || undefined,
        classify,
      })
        .then(setPathProbe)
        .catch(() => setPathProbe(null))
    }, 300)
    return () => window.clearTimeout(timer)
  }, [open, filename, outputPath, defaultDir, classify])

  if (!open) return null

  // 显示值由引擎 proxy 视图派生，界面只读不算：全局模式下 `downloadMode` 是总开关
  // 的**派生值**（开 ⇒ global、关 ⇒ direct），所以这里必须看档位而不是只看策略 ——
  // 否则总开关关着也会显示「全局统一」，把「实际直连」谎报成走了代理。
  const proxyBadge = (() => {
    if (!proxyView) return t('download.slot.proxyConfigUnknown')
    const label =
      proxyView.downloadMode === 'global'
        ? proxyView.strategy === 'global'
          ? t('proxy.strategy.global')
          : t('proxy.global')
        : proxyView.downloadMode === 'custom'
          ? t('proxy.custom')
          : t('proxy.direct')
    return `${t('proxy.dl.heading')} · ${label}`
  })()

  // BUG-1320：加速源列表的前置条件。
  //
  // 旧实现只要 `resolverView.sources.length > 0` 就列出全部加速源，于是出现
  // 「全局加速关着、下载地址还是空的，却已经列出一排加速源」—— 没有下载对象
  // 先给加速手段，因果倒置，用户判定违反逻辑与设计。
  //
  // 现在两道门控，缺一不列：
  //   1. 本任务生效状态必须是「开」（跟随全局时看全局开关，强制开时恒真）；
  //   2. 必须已经填了下载 URL —— 没有对象就没有加速对象。
  // 被门控时不是静默消失，而是直出一行原因（取不到 ≠ 没有）。
  const cdnEffectiveOn =
    accelOverride === 'on' || (accelOverride === 'global' && !!resolverView?.enabled)
  const hasUrl = url.trim().length > 0
  const cdnShowSources =
    cdnEffectiveOn && hasUrl && !!resolverView && resolverView.sources.length > 0

  const handleUrlChange = (v: string) => {
    setUrl(v)
    // 自动从 URL 推断文件名
    if (!filename) {
      const fn = filenameFromUrl(v)
      if (fn && fn !== v) setFilename(fn)
    }
  }

  const handleSubmit = async () => {
    setFormError(null)
    if (!url.trim()) {
      setFormError(t('download.addDialog.urlRequired'))
      return
    }
    // 组装 interfaces：主网卡权重 2 份，附属各 1 份（公式 N+1，主 2 份）
    const secondaries: Record<string, number> = {}
    for (const name of ifaces.enabledNames) {
      secondaries[name] = 1
    }
    const hasSecondaries = Object.keys(secondaries).length > 0
    setSubmitting(true)
    try {
      await addDownload({
        url: url.trim(),
        filename: filename.trim() || undefined,
        output_path: outputPath.trim() || defaultDir || undefined,
        max_connections: maxConnections,
        interfaces:
          hasSecondaries || ifaces.primary
            ? {
                primary: ifaces.primary || undefined,
                primary_weight: 2,
                secondaries: hasSecondaries ? secondaries : undefined,
              }
            : undefined,
        classify,
        overwrite,
        // 代理：不传 = 沿用 daemon 的全局代理（唯一真源，BUG-935）
        // BUG-992：加速单任务覆盖 —— 跟随全局时不传字段，强制开/关才显式覆盖；
        // 未勾选任何加速源时不传子集（= 候选全开）。
        accel:
          accelOverride === 'global' ? undefined : accelOverride === 'on',
        accel_sources: accelSourceIds.length > 0 ? accelSourceIds : undefined,
      })
      setUrl('')
      setFilename('')
      setOutputPath('')
      setIfaces({ primary: undefined, enabledNames: [] })
      setClassify(settings.autoClassify)
      setAccelOverride('global')
      setAccelSourceIds([])
      onClose()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // 尝试从 JSON 响应提取 detail（daemon 错误带 detail 字段）
      let friendly = msg
      const m = msg.match(/: (\{[\s\S]*\})$/)
      if (m) {
        try {
          const parsed = JSON.parse(m[1])
          if (parsed.detail) friendly = String(parsed.detail)
          else if (parsed.error) friendly = String(parsed.error)
        } catch {
          // 保持原始消息
        }
      }
      // 弹窗内就地显示错误（不再只写全局 error——会被弹窗遮住）
      setFormError(friendly)
      setError(friendly)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogShell
      title={t('download.addDialog.title')}
      onClose={onClose}
      overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      shellClassName="w-full max-w-md"
    >
      <div
        className="flex max-h-[calc(100vh-48px)] w-full max-w-md animate-spring flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-2xl"
        data-testid="add-download-dialog"
      >
        {/* M6-1：header 固定；标题给 DialogShell 的右上 ✕ 留 32px，避免重叠。 */}
        <div className="shrink-0 px-4 pt-4">
          <h2 className="pr-8 text-base font-semibold text-fg-strong">{t('download.addDialog.title')}</h2>

          {formError && (
            <div className="mt-3 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs leading-relaxed text-danger">
              {formError}
            </div>
          )}
        </div>

        {/* M6-1：body 是唯一滚动体；长内容不得把 footer 挤出视口。 */}
        <div
          className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4"
          data-testid="add-download-dialog-body"
        >
          <div>
            <label className="mb-1 block text-xs text-muted">URL *</label>
            <Input
              placeholder="https://example.com/file.zip"
              value={url}
              onChange={(e) => handleUrlChange(e.target.value)}
              autoFocus
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted">{t('download.addDialog.filenameLabel')}</label>
            <Input
              placeholder={t('download.addDialog.filenamePlaceholder')}
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted">{t('download.addDialog.saveDirLabel')}</label>
            <DirectoryPicker
              value={outputPath}
              onChange={setOutputPath}
              placeholder={outputPath || defaultDir || t('download.addDialog.defaultDirPlaceholder')}
              initialPath={outputPath || defaultDir}
              // BUG-1320：两条路径锚点恒在候选里 —— 当前生效（落点）与系统默认（名义）。
              // 否则改到 D 盘之后，平台默认目录就再也点不回来了。
              pinned={[
                { path: defaultDir, label: t('download.addDialog.dirPinnedEffective') },
                { path: nominalDir, label: t('download.addDialog.dirPinnedNominal') },
              ].filter((p) => !!p.path)}
              onError={setError}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted">{t('download.addDialog.maxConnLabel')}</label>
            <Stepper
              value={maxConnections}
              onChange={setMaxConnections}
              min={1}
              max={64}
            />
          </div>

          {/* 高级：多网卡 */}
          <div>
            <button
              type="button"
              className="flex items-center gap-1 text-xs text-muted hover:text-fg-mid"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <span
                className={`inline-block transition-transform ${
                  showAdvanced ? 'rotate-90' : ''
                }`}
              >
                ▶
              </span>
              {t('download.addDialog.multiNic')}
            </button>
            {showAdvanced && (
              <div className="mt-2 space-y-1.5 rounded-md border border-border-subtle bg-surface-2/40 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 text-xs">
                    <p className="break-all text-fg-mid">
                      {ifaces.primary && (
                        <span className="font-medium text-accent">
                          {ifaces.primary}
                          {t('download.addDialog.primaryBadge')} +{' '}
                        </span>
                      )}
                      {ifaces.enabledNames.join('、')}
                      {!ifaces.primary && ifaces.enabledNames.length === 0 && (
                        <span className="text-muted">{t('download.addDialog.primaryOnly')}</span>
                      )}
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setPickerOpen(true)}
                  >
                    {t('download.addDialog.selectNic')}
                  </Button>
                </div>
                <p className="pt-1 text-[10px] leading-relaxed text-muted">
                  {t('download.addDialog.nicHint')}
                </p>
              </div>
            )}
          </div>

          {/*
            BUG-1320：代理是**只读派生值** —— BUG-935 裁定本对话框不提供单次覆盖入口，
            三档通道由引擎 `GET /api/config` 的 proxy 视图唯一决定。旧实现把它塞进下面的
            设置操作行、与「自动分类」「覆盖下载」两个真开关并列等权，读作「无选择、无开关、
            却被强占位」。现在移出操作行，降为一行只读说明：信息不丢，但不再冒充可操作控件。
          */}
          <div
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11px] leading-relaxed text-muted"
            data-testid="add-dialog-proxy-source"
            title={t('download.addDialog.proxyHint')}
          >
            <span className="shrink-0 font-medium text-fg-mid">
              {t('download.addDialog.proxy')}
            </span>
            <span
              className="shrink-0 rounded bg-surface px-2 py-0.5"
              data-testid="add-dialog-proxy-badge"
            >
              {proxyBadge}
            </span>
            <span className="text-[10px] text-muted">
              {t('download.addDialog.proxyReadonly')}
            </span>
          </div>

          {/*
            BUG-1213「开关一行」：设置项各占一整块卡片时把对话框撑成长条。
            这里改为同一行内的等权紧凑项：每项的 label 与控件仍在同一行（读法不变），
            共用一条边框、窄视口自动折行。CDN 三态 + 源列表无法压进一行，保持独立块。
            所有 testid 原样保留，既有验收不断。
          */}
          <div
            className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-md border border-border-subtle bg-surface-2/40 p-2.5"
            data-testid="add-dialog-settings-row"
          >
            {/* 自动分类（R3） */}
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-fg-mid" title={t('download.addDialog.autoClassifyHint')}>
                {t('download.addDialog.autoClassify')}
              </span>
              <Switch checked={classify} onChange={setClassify} />
            </div>

            {/* 覆盖下载 */}
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-fg-mid" title={t('download.addDialog.overwriteHint')}>
                {t('download.addDialog.overwrite')}
              </span>
              <Switch checked={overwrite} onChange={setOverwrite} />
            </div>
          </div>

          {/* BUG-1327：目标已存在时提交前明确告知，禁止静默改名。
              覆盖开启 ⇒ 提示将覆盖；否则提示实际将采用的改名。 */}
          {pathProbe?.exists ? (
            <div
              className="rounded-md border border-warn/40 bg-warn/10 px-2.5 py-1.5 text-xs text-warn"
              data-testid="add-dialog-rename-hint"
            >
              {overwrite
                ? t('download.addDialog.renameWillOverwrite', { path: pathProbe.resolved })
                : t('download.addDialog.renameWillRename', {
                    suggested: pathProbe.suggested ?? pathProbe.resolved,
                  })}
            </div>
          ) : null}

          {/* BUG-1320：CDN 加速块。三态按钮是**开启入口**（所以常显），
              但加速源列表受 `cdnShowSources` 门控 —— 未开启或没有下载地址时
              不列源，只直出原因。 */}
          <div
            className="rounded-md border border-border-subtle bg-surface-2/40 p-2.5"
            data-testid="add-dialog-cdn-accel"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-fg-mid">{t('download.addDialog.cdnAccel')}</p>
                <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
                  {t('download.addDialog.cdnAccelHint', {
                    global: resolverView
                      ? resolverView.enabled
                        ? t('download.addDialog.cdnGlobalOn')
                        : t('download.addDialog.cdnGlobalOff')
                      : '—',
                  })}
                </p>
              </div>
              {/* 三态：跟随全局 / 强制开 / 强制关 */}
              <div className="flex shrink-0 overflow-hidden rounded-md border border-border-subtle">
                {(
                  [
                    { k: 'global', label: t('download.addDialog.cdnFollowGlobal') },
                    { k: 'on', label: t('download.addDialog.cdnForceOn') },
                    { k: 'off', label: t('download.addDialog.cdnForceOff') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.k}
                    type="button"
                    onClick={() => setAccelOverride(opt.k)}
                    className={`px-2 py-1 text-[11px] ${
                      accelOverride === opt.k
                        ? 'bg-accent text-accent-fg'
                        : 'bg-surface text-muted hover:text-fg-mid'
                    }`}
                    data-testid={`add-dialog-cdn-mode-${opt.k}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 加速源多选（限定候选集）：只在「已开启 + 已有 URL + 有源」时出现 */}
            {cdnShowSources ? (
              <div className="mt-2 space-y-1.5">
                <p className="text-[10px] leading-relaxed text-muted">
                  {t('download.addDialog.cdnSourcesHint')}
                </p>
                {/* BUG-1100：来源直出，不把内置加速源误认成插件残留。 */}
                {resolverView.sources.every((s) => s.from !== 'plugin') && (
                  <p
                    className="text-[10px] leading-relaxed text-muted"
                    data-testid="add-dialog-cdn-builtin-source"
                  >
                    {t('download.addDialog.cdnBuiltinSource')}
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {resolverView.sources.map((s) => {
                    const checked = accelSourceIds.includes(s.id)
                    return (
                      <label
                        key={s.id}
                        className={`flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-[11px] ${
                          checked
                            ? 'border-accent/60 bg-accent/10 text-fg-mid'
                            : 'border-border-subtle bg-surface text-muted'
                        }`}
                        data-testid="add-dialog-cdn-source"
                      >
                        <input
                          type="checkbox"
                          className="h-3 w-3"
                          checked={checked}
                          onChange={(e) =>
                            setAccelSourceIds((prev) =>
                              e.target.checked
                                ? [...prev, s.id]
                                : prev.filter((id) => id !== s.id),
                            )
                          }
                        />
                        <span className="break-all">{s.label}</span>
                        {s.from === 'plugin' && (
                          <span className="rounded bg-surface px-1 text-[9px] text-muted">
                            {t('download.addDialog.cdnPluginBadge')}
                          </span>
                        )}
                      </label>
                    )
                  })}
                </div>
              </div>
            ) : !cdnEffectiveOn || !hasUrl ? (
              /* BUG-1320：前置条件不满足 —— 不列源，但必须直出原因，不许静默消失。 */
              <p
                className="mt-2 text-[10px] leading-relaxed text-muted"
                data-testid="add-dialog-cdn-gated"
              >
                {!cdnEffectiveOn
                  ? t('download.addDialog.cdnOffHint')
                  : t('download.addDialog.cdnNeedUrl')}
              </p>
            ) : (
              /* 无可用加速源：常显但禁用 + 直出原因（取不到 ≠ 没有） */
              <div
                className="mt-2 rounded border border-danger/30 bg-danger/10 px-2.5 py-2 text-[10px] leading-relaxed text-danger"
                data-testid="add-dialog-cdn-empty"
              >
                {resolverView === null
                  ? t('download.addDialog.cdnUnreachable')
                  : t('download.addDialog.cdnNoSource')}
                <p className="mt-0.5 text-muted">{t('download.addDialog.cdnNoSourceHint')}</p>
              </div>
            )}
          </div>
        </div>

        {/* M6-1：footer 固定；滚动 body 时按钮组始终可达。 */}
        <div
          className="flex shrink-0 items-center justify-end gap-2 border-t border-border-subtle/60 px-4 py-3"
          data-testid="add-download-dialog-footer"
        >
          <Button variant="ghost" onClick={onClose}>
            {t('download.addDialog.cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={submitting} data-testid="add-dialog-start">
            {submitting ? t('download.addDialog.submitting') : t('download.addDialog.start')}
          </Button>
        </div>

        <InterfacePickerDialog
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          selected={ifaces}
          onConfirm={(sel) => setIfaces(sel)}
        />
      </div>
    </DialogShell>
  )
}
