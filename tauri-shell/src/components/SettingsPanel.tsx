import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'
import { Badge } from './ui/badge'
import { Stepper } from './ui/stepper'
import { Switch } from './ui/switch'
import { Input } from './ui/input'
import { SectionCard, SectionTitle, SectionDesc } from './ui/section-card'
import { DirectoryPicker } from './DirectoryPicker'
import { open } from '@tauri-apps/plugin-dialog'
import { NativeSelect } from './ui/select'
import { InterfacePickerDialog, type InterfaceSelection } from './InterfacePickerDialog'
import { AccountsPanel } from './AccountsPanel'
import { ShareSettings } from './ShareSettings'
import { ContentTypeSettings } from './ContentTypeSettings'
import {
  getConfig,
  getConfigDefaults,
  invalidateConfig,
  getPluginCatalog,
  installPlugin,
  installPluginFromUrl,
  listInterfaces,
  saveClassifyConfig,
  saveCorsOrigins,
  saveDownloadConfig,
  saveMaxConnections,
  saveProxyConfig,
  setPluginEnabled,
  uninstallPlugin,
  verifyProxy,
  type DaemonPlugin,
  type PluginCatalogItem,
  type PluginProxyApplyResult,
  type PluginProxyUpdate,
  type PluginProxyView,
  type ProxyApplyResult,
  type ProxyChannelMode,
  type ProxyConfig,
  type ProxyStrategy,
} from '../api/daemon'
import {
  addManagedRoot,
  fetchTgTools,
  getCacheClearPreview,
  getCacheStats,
  listManagedRoots,
  putFfmpegSettings,
  putYtdlpSettings,
  removeManagedRoot,
  setPrimaryManagedRoot,
  startToolInstall,
  getToolInstall,
  type FfmpegSettingsPatch,
  type ManagedRoot,
  type ToolInstallState,
  type TgTools,
} from '../api/tg'
import {
  addBlacklist,
  deleteBlacklist,
  listBlacklist,
  loadMediaPreviewSettings,
  patchWatermarkListState,
  saveMediaPreviewSettings,
  type MediaPreviewSettings,
  type MediaPreviewSettingsPatch,
  type WatermarkBlacklistItem,
  type WatermarkListRuleState,
} from '../api/media'
import { isTauri, copyToClipboard } from '../lib/env'
import { openPathInSystem } from '../lib/reveal'
import { restartDaemon, tgSaveConfig } from '../api/tauri'
import { useStore } from '../store/useStore'
import { useTranslation, t } from '../i18n'
import { describeUiError } from '../lib/tgReason'
import { displayPath } from '../lib/pathDisplay'
import { fmtSize } from '../lib/tgmedia'
import { cn } from '../lib/utils'
import { PlaybackCompatStatus } from './PlaybackCompatStatus'
import { BUILTIN_EPISODE_PATTERNS } from '../domains/tg/ingestLanding'
import { UnifiedPluginTable } from './plugins/PluginTable'
import {
  TgCredentialPanel,
  normalizeCredentialSource,
  type TgCredentialSource,
} from './tg/TgCredentialPanel'
import { TG_PLUGIN_ID } from '../api/daemon'
import { OAuthConnectionPanel } from './settings/OAuthConnectionPanel'
import type { SettingsSection } from '../nav'

/**
 * 设置域七区块（模块重整 M0 · BUG-298 / M0-T07）。
 *
 * 权威形态：`05-ui-wireframes.md` §6「左锚点 + 右 divider 列表」。
 * 本阶段**只移动，不改读写**（tasks.md 原文）：每个控件的作用端点与保存语义
 * 逐一保持原状，变的只是它落在哪个区块。分区 id 与 `nav/index.ts::SettingsSection`
 * 同一个联合（单一真源，不另写一份枚举）。
 *
 * 与 M0 前的两处硬差异：
 *  1. 通用区**不再放 TG 控件** —— TG 的启停/状态/缓存入口连同账号区一起归
 *     「Telegram 插件」区块（入口与它的数据在同一个家）；
 *  2. 库根（媒体库根目录）**只读展示**：它是 `<下载路径>/library` 的派生值
 *     （BUG-323，用户裁定「库根跟下载走」），没有自己的写入口 —— 想改库根就改
 *     下载目录，二者不可能再分家。
 */
const SECTIONS: { id: SettingsSection; labelKey: string; descKey: string }[] = [
  // BUG-337：下载与存储是最高频决策面（目录、分类都在这里），置首位并作为默认
  // 落地页；「通用」收外观与行为，频次低，排在其后。
  { id: 'downloads', labelKey: 'sec.downloads', descKey: 'sec.downloads.desc' },
  { id: 'contentTypes', labelKey: 'sec.contentTypes', descKey: 'sec.contentTypes.desc' },
  { id: 'general', labelKey: 'sec.general', descKey: 'sec.general.desc' },
  { id: 'network', labelKey: 'sec.network', descKey: 'sec.network.desc' },
  // BUG-578：`engine` + `telegram` 收敛为统一的「插件管理」——全部插件
  // （service + binary）的状态与动作只有一个家（用户裁定，参考 FluxDown）。
  { id: 'plugins', labelKey: 'sec.plugins', descKey: 'sec.plugins.desc' },
  // BUG-1390：第三方 OAuth 授权连接设置（OAuth 2.0 Auth Code + PKCE）。
  { id: 'oauthConnection', labelKey: 'sec.oauthConnection', descKey: 'sec.oauthConnection.desc' },
  { id: 'share', labelKey: 'sec.share', descKey: 'sec.share.desc' },
  { id: 'about', labelKey: 'sec.about', descKey: 'sec.about.desc' },
]

/**
 * BUG-583：工具（yt-dlp / ffmpeg）安装进行态的轮询节流（ms）。
 *
 * 原先 `setInterval(tick, 1000)` 无条件 1Hz 轮询：后台标签页照跑、安装未进行
 * 也照跑，叠加下载期 IO 争用拖垮页面响应。改为：仅「文档可见 + 安装进行中」
 * 才排下一轮，且相邻两轮至少间隔 2s（最多 1 次 / 2s）；`visibilitychange`
 * 回前台立即补一轮，进度不丢、可见性不降低。
 */
const INSTALL_POLL_THROTTLE_MS = 2000

/**
 * binary 型插件卡片（BUG-238 M-P2）：ffmpeg / yt-dlp 从**注册表**渲染
 * （`plugins[]` 里 kind==="binary" 的条目），不逐插件手写 —— 新增 binary
 * 插件 = daemon 注册表加一行，前端零改动。判据（§1.7）：binary 无端口无启停，
 * `installed` 是唯一可用性事实；来源三档如实显示（BUG-237 §3.4.1）。
 * 未安装也**不隐藏**（「让错误状态不可表达」：转码/下载不可用必须能在这里找到答案）。
 * 同一组卡片落在「播放引擎」与「关于」两处：用户在配置里找 ffmpeg 能力状态、
 * 在关于里查版本，是两条都成立的路径，互不替代。
 */
/**
 * binary 型组件卡（BUG-238 M-P2 + BUG-578 落位 + BUG-581 受管安装）。
 *
 * 未安装时提供「安装」按钮（fluxdown 式点击安装 → 触发后端自动下载落位）；
 * 安装中显示进度条，完成后回调父组件刷新 `/api/config` 与 `/api/tools`，
 * `installed` 翻转即按钮消失。已安装也提供「重新安装」入口（幂等，重下覆盖）。
 */
function BinaryPluginCard({
  plugin,
  testPrefix,
  onInstalled,
}: {
  plugin: DaemonPlugin
  testPrefix: string
  onInstalled: () => void
}) {
  const { t } = useTranslation()
  const [install, setInstall] = useState<ToolInstallState | null>(null)
  const [busy, setBusy] = useState(false)

  const active =
    install != null &&
    (install.status === 'downloading' ||
      install.status === 'extracting' ||
      install.status === 'verifying')

  // BUG-583：安装进行中轮询（可见性 + 进行态节流，最多 1 次 / 2s）。
  // done/error 由 active=false 触发本 effect 卸载，停止轮询并据结果刷新父组件。
  useEffect(() => {
    if (!active || !install) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastRunAt = 0
    const tick = async () => {
      lastRunAt = Date.now()
      try {
        const s = await getToolInstall(plugin.id)
        if (!alive) return
        setInstall(s) // 进度照常落状态：节流不降低安装状态可见性
        if (s.status === 'done') onInstalled()
      } catch {
        /* 轮询失败不阻断 UI；下次 tick 重试 */
      }
    }
    /** 只在「可见 + 进行中」排下一轮；相邻两轮至少间隔 INSTALL_POLL_THROTTLE_MS。 */
    const schedule = (immediate = false) => {
      if (!alive || document.hidden) return
      const wait = immediate
        ? 0
        : Math.max(0, INSTALL_POLL_THROTTLE_MS - (Date.now() - lastRunAt))
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void tick().then(() => {
          if (alive) schedule()
        })
      }, wait)
    }
    /** 后台标签页挂起轮询；回前台立即补一轮再续排（进度即时可见）。 */
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
      } else {
        schedule(true)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    schedule(true) // 进入进行态立即拉一次（与原 `void tick()` 同语义）
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, plugin.id])

  const start = async () => {
    setBusy(true)
    try {
      const s = await startToolInstall(plugin.id)
      setInstall(s)
      if (s.status === 'done') onInstalled()
    } catch (e) {
      setInstall({
        id: plugin.id,
        status: 'error',
        downloaded: 0,
        total: 0,
        error: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setBusy(false)
    }
  }

  const pct =
    install && install.total > 0
      ? Math.min(100, Math.round((install.downloaded / install.total) * 100))
      : 0

  return (
    <SectionCard data-testid={`${testPrefix}-${plugin.id}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-fg-strong">
            {plugin.label}
            <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted">
              {plugin.kind}
            </span>
          </p>
          <p className="mt-0.5 truncate text-[11px] text-muted" title={plugin.path ?? undefined}>
            {plugin.installed
              ? [plugin.version, t(`about.binarySource.${plugin.source ?? 'path'}`), plugin.path]
                  .filter(Boolean)
                  .join(' · ')
              : t('about.binaryMissing')}
          </p>
          {/*
            BUG-652（用户 2026-10-31 第 8 条后半，截图 `yt-dlp.exe - 0xc0000142`）：
            装了但探测不到版本时，旧界面只有一个红点和「插件错误」，真实原因
            （spawn 失败 / 超时 / 退出码 + stderr）被吞在引擎里。现在原样显示，
            让「点安装重试」之前先能读到为什么。
          */}
          {plugin.installed && !plugin.version && plugin.probeError ? (
            <p
              className="mt-0.5 break-all text-[10.5px] text-danger"
              data-testid={`${testPrefix}-${plugin.id}-probe-error`}
            >
              {t('plugins.probeFailed', { reason: plugin.probeError })}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs">
          <span
            className={cn(
              'h-2 w-2 rounded-full',
              plugin.installed ? 'bg-success' : 'bg-danger',
            )}
            data-testid={`${testPrefix}-${plugin.id}-dot`}
          />
          <span className="text-fg-mid" data-testid={`${testPrefix}-${plugin.id}-status`}>
            {plugin.installed ? t('about.binaryInstalled') : t('about.binaryMissing')}
          </span>
        </div>
      </div>

      {/* BUG-1090：每个可见插件都必须对「为什么没有删除按钮」给出答案，
          不能用「按钮不存在」让用户猜。binary 组件随程序提供，删除会让
          转码/下载整条链失效；真正可删的只有第三方 .ohplug（上方列表）。 */}
      <p
        className="mt-2 text-[10.5px] leading-relaxed text-muted"
        data-testid={`${testPrefix}-${plugin.id}-no-uninstall`}
      >
        {t('plugins.binaryNoUninstall')}
      </p>

      {/* BUG-581：受管安装（点击安装 → 自动下载 → 落位解析链第 4 位） */}
      <div className="mt-3">
        {active ? (
          <div data-testid={`${testPrefix}-${plugin.id}-install-progress`}>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-1 text-[10px] text-muted">
              {t('plugins.installProgress', {
                pct,
                status: t(`plugins.installStatus.${install!.status}`),
              })}
            </p>
          </div>
        ) : install?.status === 'error' ? (
          <div>
            <button
              type="button"
              onClick={() => void start()}
              disabled={busy}
              data-testid={`${testPrefix}-${plugin.id}-install`}
              className="rounded bg-danger px-3 py-1 text-[12px] font-medium text-white disabled:opacity-60"
            >
              {t('plugins.installRetry')}
            </button>
            <p className="mt-1 break-all text-[10px] text-danger" data-testid={`${testPrefix}-${plugin.id}-install-error`}>
              {describeUiError(install.error, t)}
            </p>
          </div>
        ) : !plugin.installed ? (
          <button
            type="button"
            onClick={() => void start()}
            disabled={busy}
            data-testid={`${testPrefix}-${plugin.id}-install`}
            className="rounded bg-primary px-3 py-1 text-[12px] font-medium text-white disabled:opacity-60"
          >
            {t('plugins.install')}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void start()}
            disabled={busy}
            data-testid={`${testPrefix}-${plugin.id}-install`}
            className="rounded border border-border px-3 py-1 text-[12px] font-medium text-fg-mid disabled:opacity-60"
          >
            {t('plugins.reinstall')}
          </button>
        )}
      </div>

      {/*
        BUG-907：per-plugin 代理开关仅当插件声明支持代理（proxy_support != none）时渲染；
        ffmpeg 声明 none ⇒ 完全不显示，避免「不需要却可配」的误导态。
        实际的 per-plugin 代理值（覆盖全局 / 自定义 URL）属待拍板项，先只显式声明支持度。
      */}
      {plugin.proxySupport && plugin.proxySupport !== 'none' ? (
        <div
          className="mt-3 border-t border-border pt-3"
          data-testid={`${testPrefix}-${plugin.id}-proxy`}
        >
          <p className="text-[12px] font-medium text-fg-strong">{t('plugins.proxySupport')}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {plugin.proxySupport === 'required'
              ? t('plugins.proxyRequired')
              : t('plugins.proxyOptional')}
          </p>
        </div>
      ) : null}
    </SectionCard>
  )
}

function BinaryPluginCards({
  plugins,
  testPrefix,
  onInstalled,
}: {
  plugins: DaemonPlugin[]
  testPrefix: string
  onInstalled: () => void
}) {
  return (
    <>
      {plugins.map((p) => (
        <BinaryPluginCard
          key={p.id}
          plugin={p}
          testPrefix={testPrefix}
          onInstalled={onInstalled}
        />
      ))}
    </>
  )
}

/** 内置分类默认值：必须与 daemon `ClassifyConfig::defaults()` 完全对齐。
 * 分类目录名即磁盘子目录 + classify_rules 键 + 前端筛选值（规范 key），不可随意增删。
 * 旧版的 Audio/Programs/Discs/Torrents/Data/Web 与 daemon 不一致，已统一为
 * Videos/Music/Images/Documents/Archives（Others 为 daemon 兜底，不在此枚举）。 */
const BUILTIN_CLASSIFY: Record<string, string> = {
  // 视频
  mp4: 'Videos', mkv: 'Videos', avi: 'Videos', mov: 'Videos', wmv: 'Videos',
  flv: 'Videos', webm: 'Videos', m4v: 'Videos', mpg: 'Videos', mpeg: 'Videos',
  ts: 'Videos', rmvb: 'Videos',
  // 音频（daemon 规范 key = Music，无 Audio）
  mp3: 'Music', flac: 'Music', wav: 'Music', aac: 'Music', ogg: 'Music',
  m4a: 'Music', wma: 'Music', opus: 'Music', ape: 'Music',
  // 图片
  jpg: 'Images', jpeg: 'Images', png: 'Images', gif: 'Images', bmp: 'Images',
  webp: 'Images', svg: 'Images', ico: 'Images', tiff: 'Images', tif: 'Images', heic: 'Images',
  // 文档（daemon 将 csv 归入 Documents）
  pdf: 'Documents', doc: 'Documents', docx: 'Documents', xls: 'Documents',
  xlsx: 'Documents', ppt: 'Documents', pptx: 'Documents', txt: 'Documents',
  md: 'Documents', rtf: 'Documents', odt: 'Documents', epub: 'Documents', mobi: 'Documents', csv: 'Documents',
  // 压缩包（daemon 将 iso 归入 Archives）
  zip: 'Archives', rar: 'Archives', '7z': 'Archives', tar: 'Archives',
  gz: 'Archives', bz2: 'Archives', xz: 'Archives', zst: 'Archives', iso: 'Archives',
}

/** 规范分类 key 集合（与 daemon defaults 一致）。其名称是磁盘子目录名，
 * 不可在编辑器内被重命名（否则会与 daemon 分类键脱节、产生双重目录），
 * 仅以翻译标签只读展示。自定义分类（任意名称）仍可自由编辑/新增。 */
const BUILTIN_CATEGORY_KEYS = new Set<string>([
  'Videos', 'Music', 'Images', 'Documents', 'Archives', 'Others',
])

/** 权重分配公式（需求确认单 v3）：参与 N 个网卡 → 总份数 N+1 */
function sharePct(isPrimary: boolean, cardCount: number): number {
  if (cardCount <= 0) return 0
  const total = cardCount + 1 // N+1
  const parts = isPrimary ? 2 : 1
  return Math.round((parts / total) * 100)
}

/**
 * BUG-335：「即时生效」标记。
 *
 * 这些控件直接写本地 store（主题 / 语言 / 开机自启 / 通知），**不受**底部保存键
 * 管辖；不加标记时用户只能靠试（改完切走再回来）推断哪套语义生效。
 */
/**
 * 单通道三档互斥选择器（BUG-935 第五次裁定）：**只在独立配置模式下渲染**。
 * 下载与插件 / Telegram 共用这一份实现，杜绝两条通道的 UI 各自漂移。
 * 三档 = 直连 / 使用统一地址 / 独立设置；只有「独立设置」才显示地址输入框，
 * 避免「不选就不能填、不填又不能选」的死锁。
 */
function ChannelProxyPicker({
  testid,
  heading,
  sub,
  mode,
  onMode,
  ownUrl,
  onOwnUrl,
  labels,
}: {
  testid: string
  heading: string
  sub: string
  mode: ProxyChannelMode
  onMode: (m: ProxyChannelMode) => void
  ownUrl: string
  onOwnUrl: (v: string) => void
  labels: {
    direct: string
    directDesc: string
    global: string
    globalDesc: string
    custom: string
    customDesc: string
    addrPlaceholder: string
  }
}) {
  const opts: { value: ProxyChannelMode; label: string; desc: string }[] = [
    { value: 'direct', label: labels.direct, desc: labels.directDesc },
    { value: 'global', label: labels.global, desc: labels.globalDesc },
    { value: 'custom', label: labels.custom, desc: labels.customDesc },
  ]
  return (
    <div data-testid={`${testid}-section`}>
      <p className="text-[12px] font-medium text-fg-strong">{heading}</p>
      <p className="mt-0.5 text-[11px] text-muted">{sub}</p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {opts.map((opt) => (
          <button
            key={opt.value}
            type="button"
            data-testid={`${testid}-${opt.value}`}
            data-active={mode === opt.value}
            onClick={() => onMode(opt.value)}
            className={cn(
              'rounded-lg border px-3 py-2.5 text-left transition-all',
              mode === opt.value
                ? 'border-accent ring-2 ring-accent/30'
                : 'border-border-subtle hover:border-fg-soft',
            )}
          >
            <p
              className={cn(
                'text-[13px] font-medium',
                mode === opt.value ? 'text-accent' : 'text-fg-strong',
              )}
            >
              {opt.label}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">{opt.desc}</p>
          </button>
        ))}
      </div>
      {mode === 'custom' && (
        <Input
          value={ownUrl}
          onChange={(e) => onOwnUrl(e.target.value)}
          placeholder={labels.addrPlaceholder}
          data-testid={`${testid}-custom-url`}
          className="mt-2 w-full font-mono"
        />
      )}
    </div>
  )
}

function InstantBadge() {
  return (
    <Badge variant="secondary" className="ml-2 align-middle text-[10px]">
      {t('settings.instant')}
    </Badge>
  )
}

interface CategoryRow {
  key: string
  /** 分类目录名（如 Videos） */
  category: string
  /** 后缀列表：逗号/顿号/分号分隔，可含前导点，如 "mp4,mkv,avi" */
  exts: string
}

/** BUG-1192：内置格式全选列表（新用户默认；老设置按勾选值/旧开关迁移）。 */
const ALL_EPISODE_PATTERN_IDS = BUILTIN_EPISODE_PATTERNS.map((p) => p.id)

/** BUG-1192：自定义规则的编辑行；key 只用于增删行，不参与持久化。 */
type EpisodeRuleDraftRow = { key: string; value: string }

/**
 * 设置页（左侧锚点 + 全局保存/恢复默认 + 分区标题）：
 * 七区块 = 通用 / 下载与存储 / 网络与代理 / 播放引擎 / Telegram 插件 / 共享 / 关于。
 *
 * 「保存」「恢复默认」为全局按钮，作用于整个设置页（所有区块的编辑态）——
 * 端点与保存语义保持 M0 前原状（tasks.md：只移动，不改读写）。
 */
export function SettingsPanel({
  section,
  onSectionChange,
  onOpenShare,
  onOpenPlugin,
}: {
  /** 当前分区锚点（单一真源在 MainLayout 的 `nav.section`） */
  section?: SettingsSection
  /** 用户在面板内切换分区时回写真源，避免两处各存一份 */
  onSectionChange?: (s: SettingsSection) => void
  /** BUG-1038：设置·共享「打开共享设置」跳到共享域 */
  onOpenShare?: () => void
  /** 插件装上即可用：从设置页跳到 `plugin:<id>` 浏览页 */
  onOpenPlugin?: (id: string) => void
} = {}) {
  const { t, language, setLanguage, supported } = useTranslation()
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  /*
   * BUG-794：设置页不再读取 `daemon` / `usePluginStatuses()` —— 引擎存活、端口、
   * 构建、插件可用/在传都是**状态监控**。用户裁定「状态监控在底栏，上面是按钮和标题
   * 位置、输入框，其他都是禁止的」，这些读数不再在设置页渲染（状态唯一家 = 底栏）。
   * `setDaemon` 保留：它是「重启引擎」动作写回新身份的唯一出口，不是状态显示。
   */
  const setDaemon = useStore((s) => s.setDaemon)
  const setError = useStore((s) => s.setError)
  const tgService = useStore((s) => s.tgService)
  const setTgEnabled = useStore((s) => s.setTgEnabled)
  const refreshTgState = useStore((s) => s.refreshTgState)
  // 服务层（进程）与链路层（Telegram）分开（BUG-178）：开关说的是「服务在不在」，
  // 不再掺链路状态 —— 掺了就会出现「插件：运行中」与「Telegram 不可用」同屏打架。
  const tgEnabled = tgService.enabled
  /*
   * BUG-794：TG 的运行 / 链路 / 自愈状态与 `formatClock`（引擎启动时刻读数）
   * 一并撤除。设置页不再持有任何运行态读数，状态监控只在底栏。
   */
  const [activeTab, setActiveTab] = useState<SettingsSection>(section ?? 'downloads')
  /** 引擎重启（关于页）：进行中态 + 失败原因就地显示，不弹全局错误条。 */
  const [restarting, setRestarting] = useState(false)
  const [restartErr, setRestartErr] = useState<string | null>(null)
  /**
   * 分区锚点受控同步（M0-T07）：外部（`navigate('settings',{section})`）改分区时
   * 面板跟着走。用 `!==` 比较而非无条件 setState —— 无条件 set 每次渲染都写一次，
   * 与「state 未变也要重新渲染」同义，白白打乱 memo。
   */
  useEffect(() => {
    if (section && section !== activeTab) setActiveTab(section)
  }, [section, activeTab])
  const [maxConnections, setMaxConnections] = useState(settings.maxConnections)
  const [dir, setDir] = useState(settings.downloadDirectory)
  // 自动分类（R3）：编辑态，保存时写入
  const [autoClassify, setAutoClassify] = useState(settings.autoClassify)
  /** 分类分组编辑态：key = 随机 id（新增未保存行） */
  const [categories, setCategories] = useState<CategoryRow[]>([])
  const [newCategory, setNewCategory] = useState('')
  const [newExts, setNewExts] = useState('')
  /*
   * BUG-1192：集号识别规则编辑态（即时项，显式「保存」后落盘）。
   * 小白界面 = 内置格式勾选 + 自定义格式多行；旧 `useBuiltin=false` 迁移成「一个都不勾」。
   */
  const [enabledEpisodeDraft, setEnabledEpisodeDraft] = useState<string[]>(() =>
    settings.useBuiltinEpisodePatterns === false
      ? []
      : (settings.enabledEpisodePatterns ?? ALL_EPISODE_PATTERN_IDS),
  )
  const [customEpisodeRows, setCustomEpisodeRows] = useState<EpisodeRuleDraftRow[]>(() =>
    (settings.episodePatterns ?? []).map((value, i) => ({ key: `rule-${i}`, value })),
  )
  const [episodePatternErr, setEpisodePatternErr] = useState<string | null>(null)
  const [episodePatternSaved, setEpisodePatternSaved] = useState(false)
  // 网卡选择：局部编辑态（纯选择），保存时写入 settings
  const [pickerOpen, setPickerOpen] = useState(false)
  const [sel, setSel] = useState<InterfaceSelection>({
    primary: settings.primaryInterface,
    enabledNames: Object.keys(settings.enabledInterfaces),
  })
  /*
   * BUG-599：**没有全局保存键**。设置项按「是否可即时」分两类 ——
   *   即时项（并发数 / 分类规则）：改动即落盘（debounce 400ms），失败**回滚到上一值**；
   *   中断项（下载目录 / 代理 / 网卡）：就地一颗按钮，文案写明后果。
   *
   * 为什么不留全局保存：它的存在让每个控件都变成「改了不算数」，而页面另一半
   * （主题/语言/通知）本来就是即时的 —— 用户无法判断「我刚改的这个到底存了没」。
   * 为什么不留全局恢复默认：一次点击跨分区，且会把「空下载目录」写进引擎
   * （= 清空库根）。破坏性动作不跨域，降级为分区「重置本区」，默认值取**引擎**的。
   */
  /** 并发数上一次成功落盘的值（失败回滚的基准）。 */
  const connSavedRef = useRef<number | null>(null)
  /** 引擎快照是否已回填（未回填前不触发即时保存，否则会拿 localStorage 的旧值去打 PUT）。 */
  const [connLoaded, setConnLoaded] = useState(false)
  const [connErr, setConnErr] = useState<string | null>(null)
  /** 分类规则上次成功落盘的快照（序列化），用于去重与防自激。 */
  const classifySavedRef = useRef<string>('')
  /** 分类规则上次成功落盘的**内容**（失败回滚用；判据 3 要求回滚而不只是报错）。 */
  const classifySavedStateRef = useRef<{ e: boolean; rows: CategoryRow[] } | null>(null)
  const [classifyLoaded, setClassifyLoaded] = useState(false)
  // 默认主网卡名（自动识别），用于外部展示
  const [autoPrimary, setAutoPrimary] = useState<string | null>(null)
  // 分类规则保存状态
  const [classifyBusy, setClassifyBusy] = useState(false)
  const [classifyErr, setClassifyErr] = useState<string | null>(null)
  // 缓存清理：只读占用读数 + 「有没有可清理的东西」判据 + 清理中心开关
  const [cacheUsage, setCacheUsage] = useState<{ files: number; bytes: number } | null>(null)
  /** 孤儿字节：`stats.bytes` 只统计**条目背书**的字节，孤儿不在其中。不写出来的话
   *  「当前占用 850 MB」旁边其实还躺着 1.1 GB 可清理字节 —— 读数低估会让人错过清理。 */
  const [orphanBytes, setOrphanBytes] = useState(0)
  /** 可清理条目数（缓存条目 + 孤儿文件）。0 时入口禁用 —— 不让用户点开一个空面板 */
  const [clearableCount, setClearableCount] = useState(0)
  /**
   * 判据是否已读回。**未就绪 ≠ 无可清**：两者都是「暂时点不了」，但含义相反 ——
   * 未就绪时禁用等于在「正在读取占用…」旁边挂一个灰按钮，直接谎报「没什么可清」。
   * 所以禁用只在**读完且确实为 0** 时生效（多余的一次点击由面板内的空态承接）。
   */
  const [cacheUsageLoaded, setCacheUsageLoaded] = useState(false)
  /*
   * BUG-510：清理中心不再自己托管面板 —— 面板唯一宿主在 `MainLayout` 根部，
   * 本页只是**另一个门**，把「落在 bytes 页签」的意图交给 store。
   */
  const openTgCacheManager = useStore((s) => s.openTgCacheManager)
  const cacheUsageRev = useStore((s) => s.cacheUsageRev)

  /**
   * **受管库根**（BUG-323）= `<生效下载路径>/library` —— daemon 下发的**派生值**，
   * 页面**只读展示**：想改它就改下载目录（用户裁定「库根跟下载走」）。
   * 不再有编辑态/已保存值两份状态 —— 那正是「界面显示的库根 ≠ 引擎实际用的库根」的温床。
   */
  const [libRoot, setLibRoot] = useState('')
  /**
   * **生效下载路径**（受管根 / 权限边界）：daemon 计算下发（配置值 → 平台默认）。
   * 「当前生效」行直出它，前端不自己拼 —— 拼出来必然与引擎漂移。
   */
  const [effectiveRoot, setEffectiveRoot] = useState('')
  // 内容默认根（用户 2026-10-19 裁定「禁止往C盘写入任何数据,所有内容应该写D盘」
  // ⇒ Windows 恒 `D:\OrigDown`）：用户未显式设置时作占位/回退，
  // 杜绝写死的 ~/Downloads（Unix 风格，在 Windows 上误导）。
  const [defaultDir, setDefaultDir] = useState('')
  /**
   * 手动下载**未配置** `download_dir` 时的实际默认根 —— 由 daemon 计算下发
   * （**BUG-323 起 = 内容默认根，Windows 恒 `D://OrigDown`**）。前端**不自己拼路径**，
   * 否则默认根与别处另算一套必然漂移。下载目录输入框的占位优先用它。
   */
  const [manualRoot, setManualRoot] = useState('')
  /**
   * **名义平台默认**（BUG-1320）：`C:/Users/<u>/Downloads`。只作下拉里的一条锚点，
   * 绝不当默认根、绝不作落点（2026-10-19 裁定禁写 C 盘）；保留它是为了让用户
   * 改到 D 盘之后仍能一键选回平台默认目录。
   */
  const [nominalRoot, setNominalRoot] = useState('')
  /**
   * **受管根集合**（BUG-323 第三裁定「下载单根 / 管理多根」，Stage 2 UI）：
   * 下载根（locked，恒在）+ 用户增删的根。主根只是管理视图默认选中 ——
   * 切换主不动下载落点（R3′）。orig-tg 是唯一真源（`GET /api/fs/roots`）。
   */
  const [managedRoots, setManagedRoots] = useState<ManagedRoot[]>([])
  const [managedErr, setManagedErr] = useState<string | null>(null)
  const [managedBusy, setManagedBusy] = useState(false)
  /** 新增行的编辑态（DirectoryPicker 值）。 */
  const [newRoot, setNewRoot] = useState('')
  /**
   * 调试日志路径（BUG-243）：daemon 是唯一真源（`GET /api/config` 的 `logs`），
   * 这里只**照抄展示**，不本地拼路径 —— 引擎换目录时关于页自动跟着走。
   */
  const [logPaths, setLogPaths] = useState<{ dir: string; orig_tg: string; errors: string } | null>(
    null,
  )
  /** 网页调试模式降级提示（BUG-286）：原生入口不可用时的替代动作说明。
   *  这是**能力边界陈述**，不是错误 —— 故走 muted 内联文案，不走全局 setError。 */
  const [nativeHint, setNativeHint] = useState<string | null>(null)
  /* BUG-794：tgError（TG 拉起失败原因）属运行态读数，不再在设置页渲染。 */

  // 缓存占用：进设置页读一次（不轮询 —— 它只在清理前后变化，轮询是白耗）
  useEffect(() => {
    void refreshCacheUsage()
    loadManagedRoots()
  }, [])

  /*
   * BUG-510：清理只在面板里发生，而面板的宿主已不在本页 ⇒ 不能靠宿主回调。
   * 面板写完广播 `cacheUsageRev`，本页订阅后重取占用/可清数（跳过头一次挂载，
   * 上面那条 effect 已经读过一次）。
   */
  const usageRevSeen = useRef(cacheUsageRev)
  useEffect(() => {
    if (usageRevSeen.current === cacheUsageRev) return
    usageRevSeen.current = cacheUsageRev
    void refreshCacheUsage()
  }, [cacheUsageRev])

  // 代理配置编辑态（BUG-935 第五次裁定）：**顶层 Global ⇄ Independent 互斥排他**。
  //   - global：一份统一地址 + 一个总开关，两条通道被统一接管，禁止单独配置；
  //   - independent：才允许每条通道 direct（直连）/ global（使用统一地址）/ custom（独立设置）。
  // v4 的错：把「独立模式内部三档」误当成整个模型、删掉顶层排他，于是默认态
  // 既不是全局也不是独立，还逼用户给每条通道各选一次「使用统一地址」。
  // 显示值一律回读引擎（downloadEffective / tgEffective），不自行推断。
  const [proxyStrategy, setProxyStrategy] = useState<ProxyStrategy>('global')
  const [globalEnabled, setGlobalEnabled] = useState(false)
  const [proxyUrl, setProxyUrl] = useState('')
  const [downloadProxyMode, setDownloadProxyMode] = useState<ProxyChannelMode>('direct')
  const [downloadProxyUrl, setDownloadProxyUrl] = useState('')
  const [tgProxyMode, setTgProxyMode] = useState<ProxyChannelMode>('direct')
  const [tgProxyUrl, setTgProxyUrl] = useState('')
  /** BUG-948：HTTP(S) 出口通道显式分卡（与下载、TG 互不继承）。 */
  const [httpProxyMode, setHttpProxyMode] = useState<ProxyChannelMode>('direct')
  const [httpProxyUrl, setHttpProxyUrl] = useState('')
  const [proxyBusy, setProxyBusy] = useState(false)
  const [proxyErr, setProxyErr] = useState<string | null>(null)
  const [proxyErrDanger, setProxyErrDanger] = useState(false)
  const [proxyVerifying, setProxyVerifying] = useState(false)
  const [downloadEffective, setDownloadEffective] = useState<string | null>(null)
  const [tgEffective, setTgEffective] = useState<string | null>(null)
  const [tgSource, setTgSource] = useState<string | null>(null)
  const [httpEffective, setHttpEffective] = useState<string | null>(null)
  const [tgApply, setTgApply] = useState<ProxyApplyResult | null>(null)
  /** BUG-907/M11：per-plugin 代理草稿，键 = 插件 id；由注册表视图动态生成，不硬编码插件名。 */
  const [pluginProxyDrafts, setPluginProxyDrafts] = useState<Record<string, PluginProxyUpdate>>({})
  const [pluginProxyViews, setPluginProxyViews] = useState<Record<string, PluginProxyView>>({})
  const [pluginProxyApply, setPluginProxyApply] = useState<PluginProxyApplyResult | null>(null)
  /** BUG-1065：WEB 访问源白名单；内置基线只读，用户源可增删。 */
  const [corsOrigins, setCorsOrigins] = useState<string[]>([])
  const [defaultCorsOrigins, setDefaultCorsOrigins] = useState<string[]>([])
  const [corsDraft, setCorsDraft] = useState('')
  const [corsBusy, setCorsBusy] = useState(false)
  const [corsErr, setCorsErr] = useState<string | null>(null)
  /** 全局模式禁止各插件单独配置：通道区在结构上不可编辑，不是样式隐藏。 */
  const channelsEditable = proxyStrategy === 'independent'
  /** 全局模式开了代理却没填地址 = 错误状态，禁止保存而不是保存后静默直连。 */
  const globalNeedsAddress = !channelsEditable && globalEnabled && !proxyUrl.trim()
  /** 独立模式下任一通道要沿用统一地址却没有地址 = 错误状态。 */
  const inheritWithoutAddress =
    channelsEditable &&
    (downloadProxyMode === 'global' ||
      tgProxyMode === 'global' ||
      httpProxyMode === 'global') &&
    !proxyUrl.trim()
  /** 连通性验证只验当前真正会生效的那份地址：全局看总开关，独立按通道档位。 */
  const effectiveVerifyUrl = (): string => {
    if (!channelsEditable) return globalEnabled ? proxyUrl.trim() : ''
    const pick = (mode: ProxyChannelMode, own: string): string => {
      if (mode === 'global') return proxyUrl.trim()
      if (mode === 'custom') return own.trim()
      return ''
    }
    const dl = pick(downloadProxyMode, downloadProxyUrl)
    if (dl) return dl
    const http = pick(httpProxyMode, httpProxyUrl)
    if (http) return http
    return pick(tgProxyMode, tgProxyUrl)
  }

  // 主题选择（直接即时生效，无需点保存）
  const themeOptions: { value: 'dark' | 'light' | 'system'; labelKey: string }[] = [
    { value: 'dark', labelKey: 'general.themeDark' },
    { value: 'light', labelKey: 'general.themeLight' },
    { value: 'system', labelKey: 'general.themeSystem' },
  ]

  /** 将 扩展名→分类 扁平映射转换为 分类→后缀串 分组列表（按分类名排序） */
  const toCategories = (map: Record<string, string>): CategoryRow[] => {
    const grouped = new Map<string, string[]>()
    for (const [ext, category] of Object.entries(map)) {
      if (!ext || !category) continue
      const list = grouped.get(category) ?? []
      list.push(ext)
      grouped.set(category, list)
    }
    return [...grouped.entries()]
      .map(([category, exts]) => ({
        key: category,
        category,
        exts: exts.sort((a, b) => a.localeCompare(b)).join(', '),
      }))
      .sort((a, b) => a.category.localeCompare(b.category))
  }

  /** 从 daemon 读取已持久化的分类规则（合并内置默认） */
  const loadClassify = () => {
    getConfig()
      .then((cfg) => {
        const merged = { ...BUILTIN_CLASSIFY, ...cfg.classify_rules }
        const rows = toCategories(merged)
        setAutoClassify(cfg.classify_enabled)
        setCategories(rows)
        // BUG-599：把读回来的值当作「已落盘」的基准 —— 否则即时保存的 effect 会把
        // 「首次加载」当成一次编辑，一进设置页就先 PUT 一次。
        classifySavedRef.current = JSON.stringify({
          e: cfg.classify_enabled,
          c: rows.map((c) => [c.category, c.exts]),
        })
        classifySavedStateRef.current = { e: cfg.classify_enabled, rows }
      })
      .catch(() => {
        // daemon 不可达：回退内置默认展示
        setCategories(toCategories(BUILTIN_CLASSIFY))
      })
      .finally(() => setClassifyLoaded(true))
  }

  /** 从 daemon 读取代理配置（顶层模式 + 总开关 + 唯一地址 + 通道档位 + 有效值） */
  const loadProxy = () => {
    getConfig()
      .then((cfg) => {
        setProxyStrategy(cfg.proxy?.strategy ?? 'global')
        setGlobalEnabled(cfg.proxy?.globalEnabled ?? false)
        setProxyUrl((cfg.proxy?.proxyUrl ?? '').trim())
        setDownloadProxyMode(cfg.proxy?.downloadMode ?? 'direct')
        setDownloadProxyUrl((cfg.proxy?.downloadUrl ?? '').trim())
        setTgProxyMode(cfg.proxy?.tgMode ?? 'direct')
        setTgProxyUrl((cfg.proxy?.tgUrl ?? '').trim())
        setHttpProxyMode(cfg.proxy?.httpMode ?? 'direct')
        setHttpProxyUrl((cfg.proxy?.httpUrl ?? '').trim())
        setDownloadEffective(cfg.proxy?.downloadEffective ?? null)
        setTgEffective(cfg.proxy?.tgEffective ?? null)
        setHttpEffective(cfg.proxy?.httpEffective ?? null)
        setTgSource(cfg.proxy?.tgSource ?? null)
        // M11：插件通道草稿来自 daemon 的注册表视图；键是插件 id，前端不认识具体插件。
        const views = cfg.proxy?.pluginProxies ?? {}
        setPluginProxyViews(views)
        setPluginProxyDrafts(
          Object.fromEntries(
            Object.entries(views).map(([id, view]) => [
              id,
              { mode: view.mode, url: view.url ?? '' },
            ]),
          ),
        )
        // BUG-1065：访问源真源来自 daemon，不写 localStorage；空用户列表是合法状态。
        setCorsOrigins(cfg.cors_origins ?? [])
        setDefaultCorsOrigins(cfg.default_cors_origins ?? [])
      })
      .catch(() => {
        // 「取不到」≠「没有」：保留 last-known 值，直出「配置不可用」原因，不编造直连。
        setProxyErr(t('download.slot.proxyConfigUnknown'))
        setCorsErr(t('download.slot.proxyConfigUnknown'))
        setProxyErrDanger(true)
      })
  }

  /** BUG-1065：与后端同一口径的 origin 校验；非法值不提交，避免把错误存进 toml。 */
  const normalizeCorsOrigin = (raw: string): string | null => {
    const s = raw.trim()
    const m = /^(https?|tauri):\/\/([^/?#\s,]+)$/.exec(s)
    if (!m) return null
    const authority = m[2]
    if (!authority || authority.includes('@') || authority.includes('*')) return null
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(authority)
    if (!parts || !parts[1]) return null
    if (parts[2] && Number(parts[2]) > 65535) return null
    return `${m[1]}://${authority}`
  }
  /** 整表替换用户源；写入成功才改本地态，失败保留 last-known。 */
  const commitCors = async (next: string[]) => {
    setCorsBusy(true)
    setCorsErr(null)
    try {
      const res = await saveCorsOrigins(next)
      setCorsOrigins(res.cors_origins)
      setDefaultCorsOrigins(res.default_cors_origins)
      setCorsDraft('')
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      setCorsErr(t('settings.corsFailed', { error: describeUiError(reason, t) }))
    } finally {
      setCorsBusy(false)
    }
  }
  const addCorsOrigin = () => {
    const origin = normalizeCorsOrigin(corsDraft)
    if (!origin) {
      setCorsErr(t('settings.corsInvalid'))
      return
    }
    if (corsOrigins.includes(origin)) {
      setCorsDraft('')
      setCorsErr(null)
      return
    }
    void commitCors([...corsOrigins, origin])
  }
  const removeCorsOrigin = (origin: string) => {
    void commitCors(corsOrigins.filter((o) => o !== origin))
  }

  /**
   * binary 型插件运行态（BUG-238 M-P2）：`/api/config` 的 `plugins[]` 里 `kind==="binary"`
   * 的条目（ffmpeg / yt-dlp），关于页按注册表渲染 —— **不再逐插件手写卡片**
   * （BUG-238 设计裁决：设置页遍历注册表，TG 状态是 service 型的既有特化卡）。
   * 探测在 daemon 侧带 30s 缓存，前端零成本。
   */
  const [binaryPlugins, setBinaryPlugins] = useState<DaemonPlugin[]>([])
  /**
   * BUG-1091 A：插件管理的**唯一列表数据源** = `/api/config` 的 `plugins[]` 原样。
   * 内置 service（含 TG）、binary、`.ohplug` 注册表插件全在同一张表里；下面的
   * 特化卡只保留各自的操作（缓存/安装/目录），不再另立一套插件清单格式。
   */
  const [allPlugins, setAllPlugins] = useState<DaemonPlugin[]>([])
  /**
   * BUG-1095：Telegram 插件凭证区**常驻**设置页，两种构建形态共用。
   * 来源只认 `/api/config.tgCredentialSource`（契约锁定，只回来源 + 掩码；
   * 后端字段暂未就绪时按 none 兼容）；明文 hash 不落 state 之外，
   * 只保留用户正在输入的草稿，保存后立即清空。
   */
  const [tgCredentialSource, setTgCredentialSource] = useState<TgCredentialSource>('none')
  const [tgApiIdMask, setTgApiIdMask] = useState<string | null>(null)
  const [tgApiHashMask, setTgApiHashMask] = useState<string | null>(null)
  const [tgCredentialUpdatedAt, setTgCredentialUpdatedAt] = useState<number | null>(null)
  const [tgCredentialId, setTgCredentialId] = useState('')
  const [tgCredentialHash, setTgCredentialHash] = useState('')
  const [tgCredentialSaving, setTgCredentialSaving] = useState(false)
  const [tgCredentialNotice, setTgCredentialNotice] = useState<string | null>(null)
  // BUG-809：本地 `.ohplug` 注册表插件（registry===true），独立于 binary 型组件卡。
  const [registryPlugins, setRegistryPlugins] = useState<DaemonPlugin[]>([])
  /** 注册表读/解析失败原因（BUG-856）：与「已装插件为空」严格分开呈现。 */
  const [registryError, setRegistryError] = useState<string | null>(null)
  const [localImportBusy, setLocalImportBusy] = useState(false)
  const [localImportErr, setLocalImportErr] = useState<string | null>(null)
  // 可安装插件目录（hub 管理列表 → 官方 Release 直链，点击即装）。
  const [catalog, setCatalog] = useState<PluginCatalogItem[]>([])
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null)
  const [catalogErr, setCatalogErr] = useState<string | null>(null)
  // BUG-579（ELT-T06）：/api/tools 组件设置快照 + 文本输入草稿（null = 未编辑，
  // 提交时机 = blur / Enter —— 逐键 PUT 会在探测往返期间把输入框打回旧值）。
  const [tgTools, setTgTools] = useState<TgTools | null>(null)
  const [ffPathDraft, setFfPathDraft] = useState<string | null>(null)
  const [ffDeviceDraft, setFfDeviceDraft] = useState<string | null>(null)
  const [ffProxyDraft, setFfProxyDraft] = useState<string | null>(null)
  const [ytdlpPathDraft, setYtdlpPathDraft] = useState<string | null>(null)
  // BUG-1302 M2：媒体库预览图质量配置；与 ffmpeg 探测状态同源联动。
  const [previewSettings, setPreviewSettings] = useState<MediaPreviewSettings | null>(null)
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [previewSaving, setPreviewSaving] = useState(false)
  // BL10：水印名单三态配置（黑/白/中间）。此前只有 API，设置页没有入口。
  const [watermarkList, setWatermarkList] = useState<WatermarkBlacklistItem[]>([])
  const [watermarkDraft, setWatermarkDraft] = useState('')
  const [watermarkErr, setWatermarkErr] = useState<string | null>(null)
  const [watermarkSaving, setWatermarkSaving] = useState(false)

  const refreshWatermarkList = useCallback(() => {
    listBlacklist()
      .then((items) => {
        setWatermarkList(items)
        setWatermarkErr(null)
      })
      .catch((e) => setWatermarkErr(e instanceof Error ? e.message : String(e)))
  }, [])

  const addWatermarkRule = useCallback(() => {
    const text = watermarkDraft.trim()
    if (!text || watermarkSaving) return
    setWatermarkSaving(true)
    void addBlacklist(text, 'black')
      .then(() => {
        setWatermarkDraft('')
        refreshWatermarkList()
      })
      .catch((e) => setWatermarkErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setWatermarkSaving(false))
  }, [watermarkDraft, watermarkSaving, refreshWatermarkList])

  const changeWatermarkState = useCallback((id: number, state: WatermarkListRuleState) => {
    setWatermarkSaving(true)
    void patchWatermarkListState(id, state)
      .then(refreshWatermarkList)
      .catch((e) => setWatermarkErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setWatermarkSaving(false))
  }, [refreshWatermarkList])

  const removeWatermarkRule = useCallback((id: number) => {
    setWatermarkSaving(true)
    void deleteBlacklist(id)
      .then(refreshWatermarkList)
      .catch((e) => setWatermarkErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setWatermarkSaving(false))
  }, [refreshWatermarkList])

  useEffect(() => {
    loadClassify()
    loadProxy()
    listInterfaces()
      .then(({ primary }) => setAutoPrimary(primary?.name ?? null))
      .catch(() => {})
    /**
     * 目录与库根的**唯一真源都在 daemon**（BUG-323）：`effective_download_root` = 受管根 /
     * 权限边界，`library_root` = 其下 `library`（派生、只读）。
     *
     * 此前这里同时读 TG 的 `libraryDir` 与 daemon 的值再「对账」，还把 TG 侧（内部 AppData）
     * 的库根回填进 daemon —— 两个进程各报一个库根、还互相写，正是「库根脱离下载路径」的
     * 来源（用户：「库根跟下载走」）。整条撤掉。
     */
    getConfig()
      .then((c) => {
        // BUG-1320：这里原来取 `default_download_dir` —— 那是**名义**平台默认
        // （`C:/Users/<u>/Downloads`），不随配置变化，且 `api/daemon.ts:401-407`
        // 明写「不得当写点」。未配置时的真实手动落点是 `manual_download_root`
        // （已过禁用盘规则，Windows = `D:/OrigDown`），它才是占位该显示的值。
        setDefaultDir(c.manual_download_root ?? '')
        // 名义平台默认：只进下拉锚点，不进值域。
        setNominalRoot(c.default_download_dir ?? '')
        // 手动下载实际默认根（BUG-323）：现**就是**名义默认过禁用盘规则后的内容根
        // （Windows = D:\OrigDown），daemon 下发作唯一真源；前端不自己拼路径。
        setManualRoot(c.manual_download_root ?? '')
        setEffectiveRoot(c.effective_download_root ?? '')
        setLibRoot(c.library_root ?? '')
        // BUG-1091：整份 plugins[] 原样进统一表（不筛掉内置 service）。
        setAllPlugins(c.plugins ?? [])
        // binary 插件（ffmpeg/yt-dlp）：同一份 config 快照，零额外请求。
        setBinaryPlugins((c.plugins ?? []).filter((p) => p.kind === 'binary'))
        // BUG-809：本地注册表插件（.ohplug 安装落地，registry===true）单独成列表。
        setRegistryPlugins((c.plugins ?? []).filter((p) => p.registry === true))
        setRegistryError(c.registryError ?? null)
        // 下载目录的**唯一真源是引擎**（它决定文件实际落哪，BUG-234）：
        // 引擎值（含「空 = 未配置」）**双向**对齐本地镜像与编辑态。
        //
        // BUG-323 缺陷④：此前只写 `if (c.download_dir) { … }` —— 有值才同步，
        // 引擎为空时**保留**本地 localStorage 里的旧值 ⇒ 界面显示一个引擎根本不会
        // 使用的目录（同一屏里「当前生效」是内容默认根、输入框却写着别的路径）。
        // 判定「能不能改目录」时这条最坑：用户改了、保存了、又别处清空了引擎值，
        // 重开设置页依旧显示旧路径，看着就像「改不动」。
        const engineDir = c.download_dir ?? ''
        // BUG-356：退化路径（"/" / "." / 空）绝不在输入框回显为下载目录 —— 一律回退到
        // daemon 算出的生效根（D:\OrigDown），否则用户会在输入框看到裸根 "/"。
        const degenerate = engineDir === '/' || engineDir === '.' || engineDir === ''
        const displayDir = degenerate ? (c.effective_download_root ?? engineDir) : engineDir
        setDir(displayDir)
        updateSettings({ downloadDirectory: displayDir })
        // BUG-599：并发数的**唯一真源也是引擎**。此前它只活在前端 localStorage 里，
        // 引擎从未收到过 —— 设置页那颗「保存」对它是纯装饰（用户看到的「保存没作用」）。
        const engineConn = c.max_connections
        if (typeof engineConn === 'number' && engineConn > 0) {
          setMaxConnections(engineConn)
          updateSettings({ maxConnections: engineConn })
          // 回滚基准 = 引擎值；不 seed 的话首帧会把 localStorage 的旧值 PUT 回去。
          connSavedRef.current = engineConn
        }
        setConnLoaded(true)
        // 调试日志路径（BUG-243）：同一份 config 里带下来，不额外打一次请求。
        if (c.logs) setLogPaths(c.logs)
      })
      .catch(() => {
        // 引擎不可达：仍允许用户改（即时保存会失败并回滚），只是没有基准值。
        setConnLoaded(true)
      })
    // TG 拉起失败原因（BUG-177 / BUG-178）：服务不可用时侧栏没有 TG 入口，
    // 若这里也不说原因，用户只会以为「TG 功能没了」。走唯一刷新入口，不另拉一次 config。
    void refreshTgState()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 可安装插件目录：插件设置区打开时拉一次。安装成功后由 daemon 的 config 事件
  // 触发上方 getConfig 重读（registryPlugins 更新），这里也顺手重拉以刷新 installed 位。
  const loadCatalog = useCallback(() => {
    getPluginCatalog()
      .then((r) => setCatalog(r.items ?? []))
      .catch((e) => setCatalogErr(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => {
    loadCatalog()
  }, [loadCatalog])

  const installFromCatalog = useCallback(
    async (item: PluginCatalogItem) => {
      setCatalogBusy(item.id)
      setCatalogErr(null)
      try {
        const res = await installPluginFromUrl(item.url)
        loadCatalog()
        // M6/F6：装完没起来必须如实显示原因，不许「装完是死条目」却显示成功。
        if (res.activated === false && res.activateError) {
          setCatalogErr(`${item.label} 已安装，但未能启动：${res.activateError}。可在上方点「启用」重试。`)
        }
      } catch (e) {
        setCatalogErr(`${item.label}: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        setCatalogBusy(null)
      }
    },
    [loadCatalog],
  )

  // BUG-579（ELT-T06）：插件管理页打开时拉一次 /api/tools（设置 + 探测 + 生效配置）。
  // 每次进页都现拉——「此刻如实」优先于缓存；保存后由 patch 回调直接用响应体回填。
  useEffect(() => {
    if (activeTab !== 'plugins') return
    let alive = true
    fetchTgTools()
      .then((t) => {
        if (alive) setTgTools(t)
      })
      .catch(() => {
        if (alive) setTgTools(null)
      })
    listBlacklist()
      .then((items) => {
        if (alive) {
          setWatermarkList(items)
          setWatermarkErr(null)
        }
      })
      .catch((e) => {
        if (alive) setWatermarkErr(e instanceof Error ? e.message : String(e))
      })
    loadMediaPreviewSettings()
      .then((s) => {
        if (alive) {
          setPreviewSettings(s)
          setPreviewErr(null)
        }
      })
      .catch((e) => {
        if (alive) {
          setPreviewSettings(null)
          setPreviewErr(e instanceof Error ? e.message : String(e))
        }
      })
    return () => {
      alive = false
    }
  }, [activeTab])

  const patchFfmpeg = async (patch: FfmpegSettingsPatch) => {
    try {
      const t = await putFfmpegSettings(patch)
      setTgTools(t)
      setFfPathDraft(null)
      setFfDeviceDraft(null)
      setFfProxyDraft(null)
      // ffmpeg 启用 / 路径一变，媒体库配置的 gate 与产物版本键都要重读。
      loadMediaPreviewSettings()
        .then(setPreviewSettings)
        .catch((e) => setPreviewErr(e instanceof Error ? e.message : String(e)))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 配置写入后立即用响应体回填；失败保留原文，不把「保存失败」伪装成已生效。 */
  const patchMediaPreview = async (patch: MediaPreviewSettingsPatch) => {
    setPreviewSaving(true)
    setPreviewErr(null)
    try {
      setPreviewSettings(await saveMediaPreviewSettings(patch))
    } catch (e) {
      setPreviewErr(e instanceof Error ? e.message : String(e))
    } finally {
      setPreviewSaving(false)
    }
  }

  const patchYtdlp = async (patch: { enabled?: boolean; path?: string | null }) => {
    try {
      const y = await putYtdlpSettings(patch)
      setTgTools((cur) => (cur ? { ...cur, ytdlp: y } : cur))
      setYtdlpPathDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 受管安装完成后的统一刷新（BUG-581）：重新拉 `/api/config`（更新 binary 卡片
   * 的 `installed` 翻转）与 `/api/tools`（更新探测/生效配置）。装完即按钮消失、
   * 状态自描述即时更新。
   */
  const refreshPlugins = useCallback(() => {
    getConfig()
      .then((c) => {
        setAllPlugins(c.plugins ?? [])
        setBinaryPlugins((c.plugins ?? []).filter((p) => p.kind === 'binary'))
        setRegistryPlugins((c.plugins ?? []).filter((p) => p.registry === true))
        setRegistryError(c.registryError ?? null)
      })
      .catch(() => {})
    if (activeTab === 'plugins') {
      fetchTgTools()
        .then((t) => setTgTools(t))
        .catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  /**
   * BUG-1095：凭证来源单一真源 = `/api/config` 顶层 `tgCredentialSource`。契约锁定：
   * 只回 `{source, apiIdMasked?, apiHashMasked?, updatedAt?}` 与掩码，禁止完整 hash；
   * 前端不自造第二个端点，也不读 TG 子进程的 diag 冒充凭证真源。
   *
   * TODO(backend-impl)：后端字段暂未挂载时 `view` 为 undefined ⇒ 来源按 none 兼容降级，
   * 不把编译期/随包预置说成「用户输入」；字段上线后这里零改动即可生效。
   */
  const refreshTgCredential = useCallback(() => {
    getConfig()
      .then((c) => {
        const view = c.tgCredentialSource
        setTgCredentialSource(normalizeCredentialSource(view?.source))
        setTgApiIdMask(view?.apiIdMasked ?? null)
        setTgApiHashMask(view?.apiHashMasked ?? null)
        const at = view?.updatedAt ? Date.parse(view.updatedAt) : NaN
        setTgCredentialUpdatedAt(Number.isFinite(at) ? at : null)
      })
      .catch(() => {
        setTgCredentialSource('none')
        setTgApiIdMask(null)
        setTgApiHashMask(null)
        setTgCredentialUpdatedAt(null)
      })
  }, [])
  useEffect(() => {
    refreshTgCredential()
  }, [refreshTgCredential])

  /** 保存走 Tauri 壳唯一写入口；第三参空串 = 不复活 tg/config.json 的 proxy（BUG-935）。 */
  const saveTgCredential = async () => {
    if (!isTauri()) {
      setTgCredentialNotice(t('tg.credentialDesktopOnly'))
      return
    }
    setTgCredentialSaving(true)
    setTgCredentialNotice(null)
    try {
      await tgSaveConfig(tgCredentialId.trim(), tgCredentialHash.trim(), '')
      setTgCredentialHash('')
      setTgCredentialNotice(t('tg.credentialSaved'))
      // 写壳配置会重启 daemon ⇒ 必须让 /api/config 缓存失效，否则来源仍是旧值。
      invalidateConfig()
      refreshTgCredential()
      void refreshTgState()
    } catch (e) {
      setTgCredentialNotice(e instanceof Error ? e.message : String(e))
    } finally {
      setTgCredentialSaving(false)
    }
  }

  // BUG-809：本地 .ohplug 导入（Tauri 原生对话框选包 → installPlugin → 刷新注册表）。
  const importLocalPlugin = async () => {
    setLocalImportErr(null)
    try {
      if (!isTauri()) {
        setLocalImportErr(t('plugins.importNeedsDesktop'))
        return
      }
      const selected = await open({
        multiple: false,
        filters: [{ name: 'OrigHub Plugin', extensions: ['ohplug'] }],
      })
      if (typeof selected !== 'string') return
      setLocalImportBusy(true)
      try {
        const r = await installPlugin(selected)
        if (!r.ok) setLocalImportErr(t('plugins.importError', { msg: selected }))
        else {
          refreshPlugins()
          // BUG-1100：catalog 的 installed 位不在 /api/config 里，安装后必须同源重读，
          // 否则目录卡会一直停在「可安装」。
          loadCatalog()
        }
      } finally {
        setLocalImportBusy(false)
      }
    } catch (e) {
      setLocalImportBusy(false)
      setLocalImportErr(e instanceof Error ? e.message : String(e))
    }
  }

  const uninstallLocalPlugin = async (id: string) => {
    try {
      await uninstallPlugin(id)
      refreshPlugins()
      // BUG-1100：目录卡的 installed 来自 /api/plugins/catalog，不在 /api/config 里。
      // 只刷 config 会让「已安装」按钮永久禁用、无法重装 —— 安装/卸载必须对称重读。
      loadCatalog()
    } catch (e) {
      setLocalImportErr(e instanceof Error ? e.message : String(e))
    }
  }
  // 注册表插件启用/停用（M6/F7）：安装即启用失败后的重试入口，也是用户主动停用路径。
  const [pluginToggleBusy, setPluginToggleBusy] = useState<string | null>(null)
  const togglePluginEnabled = async (p: DaemonPlugin) => {
    setPluginToggleBusy(p.id)
    setLocalImportErr(null)
    try {
      await setPluginEnabled(p.id, { enabled: !p.enabled })
      refreshPlugins()
    } catch (e) {
      setLocalImportErr(`${p.label}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setPluginToggleBusy(null)
    }
  }
  /** BUG-1091：统一表的启停走与特化卡相同的唯一路径；TG 额外刷新服务状态。 */
  const toggleFromTable = async (p: DaemonPlugin) => {
    if (p.id === TG_PLUGIN_ID) {
      const ok = await setTgEnabled(!p.enabled)
      if (ok) void refreshTgState()
    } else {
      await togglePluginEnabled(p)
    }
    refreshPlugins()
  }
  // 参与列表（始终含主网卡）：name → { isPrimary, pct }
  const primaryName = sel.primary ?? autoPrimary
  const rows = [
    ...(primaryName ? [{ name: primaryName, isPrimary: true }] : []),
    ...sel.enabledNames.map((name) => ({ name, isPrimary: false })),
  ]
  const cardCount = rows.length

  /** 拉取受管根集合（低频：只在进设置页与增删改后拉，不轮询）。 */
  const loadManagedRoots = () => {
    listManagedRoots()
      .then((roots) => {
        setManagedRoots(roots)
        setManagedErr(null)
      })
      .catch((e) => {
        // orig-tg 不可达：集合拉不到 ⇒ 卡片显示原因，不假装「没有根」。
        setManagedErr(e instanceof Error ? e.message : String(e))
      })
  }

  /** 保存分类规则到 daemon（运行时生效 + 持久化） */
  const persistClassify = async () => {
    setClassifyBusy(true)
    setClassifyErr(null)
    const map: Record<string, string> = {}
    for (const c of categories) {
      const category = c.category.trim()
      if (!category) continue
      // 后缀分隔：逗号 / 顿号 / 分号 / 空格均可；自动去前导点、去空项
      const exts = c.exts
        .split(/[,，;；\s]+/)
        .map((e) => e.trim().toLowerCase().replace(/^\.+/, ''))
        .filter((e) => e.length > 0)
      for (const ext of exts) map[ext] = category
    }
    try {
      const res = await saveClassifyConfig({ enabled: autoClassify, rules: map })
      const nextRows = toCategories(res.classify_rules)
      setAutoClassify(res.classify_enabled)
      setCategories(nextRows)
      // BUG-599：回包即「已落盘」的形态 —— 把快照同步成它，否则上面那个去重 effect
      // 会把「回包导致的 state 变化」当成一次新编辑，再 PUT 一次（自激）。
      classifySavedRef.current = JSON.stringify({
        e: res.classify_enabled,
        c: nextRows.map((c) => [c.category, c.exts]),
      })
      classifySavedStateRef.current = { e: res.classify_enabled, rows: nextRows }
    } catch (e) {
      // 判据 3：失败必须**回滚**，不能留「界面新值 / 引擎旧值」的分裂态。
      const prev = classifySavedStateRef.current
      if (prev) {
        setAutoClassify(prev.e)
        setCategories(prev.rows)
      }
      setClassifyErr(e instanceof Error ? e.message : String(e))
    } finally {
      setClassifyBusy(false)
    }
  }

  /**
   * 「清除缓存文件」现在是**入口**，不是动作（BUG-059）。
   *
   * 此前点一下就把下载目录内全部缓存字节清光：粒度只有「全清」一档，
   * 于是最危险的档位被直接摆在一个按钮下面（要么不动、要么全动）。
   * 现在点击打开清理中心（落在「缓存字节」页签），先给分档预览 ——
   * 条目数与字节、孤儿文件、外部文件多少不参与 —— 由用户按档或多选后再执行。
   *
   * 清理能力只有一个家（缓存管理面板），设置页只是另一个门：两处入口两套实现
   * 必然各自漂移，最终变成「同一个动作两个说法」。
   */

  /** 拉一次缓存占用 + 可清理量（进设置页时 + 清理后各一次，不轮询） */
  const refreshCacheUsage = async () => {
    try {
      const [st, pv] = await Promise.all([getCacheStats(), getCacheClearPreview()])
      setCacheUsage({ files: st.files ?? 0, bytes: st.bytes ?? 0 })
      setOrphanBytes(pv.orphan?.bytes ?? 0)
      // 判据取「缓存条目 + 孤儿」而不是只看占用：只剩孤儿文件时占用可能显示很小，
      // 但那确实是**可清理**的字节，禁用入口等于谎报「没什么可清」。
      setClearableCount((pv.total?.count ?? 0) + (pv.orphan?.count ?? 0))
    } catch {
      setCacheUsage(null)
      setOrphanBytes(0)
      setClearableCount(0)
    } finally {
      setCacheUsageLoaded(true)
    }
  }

  /**
   * 保存下载目录到 daemon（运行时生效 + 持久化，BUG-234）。
   *
   * 此前 handleSave 只调 `updateSettings({downloadDirectory})` —— 那是**纯 localStorage**，
   * 引擎从头到尾没收到过新目录，用户改了目录下载照旧落原处。
   * 现在与分类/代理同语义：PUT 到 daemon，成功后再回写本地镜像，失败走全局错误提示。
   */
  const persistDownload = async () => {
    try {
      const r = await saveDownloadConfig({ dir: dir.trim() })
      const saved = r.download_dir ?? ''
      setDir(saved)
      updateSettings({ downloadDirectory: saved })
      // 生效路径与库根由引擎回读（库根 = `<下载路径>/library`，BUG-323）：
      // 本页只照抄，不自己拼。
      setEffectiveRoot(r.effective_download_root ?? '')
      setLibRoot(r.library_root ?? '')
      // 下载路径还要同步给 orig-tg（它管归仓落点与媒体库字节）。失败**必须被看见**
      // （BUG-167 约定），否则「界面改了、引擎没跟上」又得用户自己去猜。
      if (!r.tg_synced) {
        setError(
          // BUG-141：文案走 i18n（此前字面量中文，切 en-US 时此处混排中文）。
          r.tg_error
            ? t('downloads.dirSavedTgUnsynced', { reason: r.tg_error })
            : t('downloads.dirSavedTgUnreachable'),
        )
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /**
   * 受管根变更（增 / 删 / 切主，BUG-323 Stage 2）：一律以 orig-tg 回包刷新，
   * **不本地推算** —— 本地改列表而后端拒绝（如删下载根 422）会出现界面说有、
   * 引擎说无的分裂。失败原地显示原因（下载根锁定等 422 文案由后端给出）。
   */
  const runManagedRoot = async (fn: () => Promise<ManagedRoot[]>) => {
    setManagedBusy(true)
    setManagedErr(null)
    try {
      setManagedRoots(await fn())
    } catch (e) {
      setManagedErr(e instanceof Error ? e.message : String(e))
    } finally {
      setManagedBusy(false)
    }
  }

  /**
   * 保存代理配置到 daemon（持久化 + 真生效，BUG-876 / BUG-935）。
   *
   * 顶层互斥决定请求体形状：全局模式只提交 strategy + globalEnabled + proxyUrl，
   * **绝不携带任何 per-channel 字段**（后端对全局模式下的通道字段一律 400）；
   * 独立模式才提交三条固定通道 + per-plugin 通道的三档。生效值由引擎回读填入，
   * 结论只认 `tg.applied` 与 `plugins.applied`（重启并回读才算真生效）。
   */
  const persistProxy = async (): Promise<ProxyApplyResult | null> => {
    setProxyBusy(true)
    setProxyErr(null)
    setProxyErrDanger(false)
    const unified = proxyUrl.trim()
    try {
      const payload: ProxyConfig = channelsEditable
          ? {
            strategy: 'independent',
            proxyUrl: unified || null,
            downloadMode: downloadProxyMode,
            downloadUrl: downloadProxyUrl.trim() || null,
            tgMode: tgProxyMode,
            tgUrl: tgProxyUrl.trim() || null,
            httpMode: httpProxyMode,
            httpUrl: httpProxyUrl.trim() || null,
            // M11：插件通道与固定通道同一套互斥规则，由注册表 ids 决定集合。
            pluginProxies: Object.fromEntries(
              Object.entries(pluginProxyDrafts).map(([id, draft]) => [
                id,
                { mode: draft.mode, url: (draft.url ?? '').trim() || null },
              ]),
            ),
          }
        : { strategy: 'global', globalEnabled, proxyUrl: unified || null }
      const res = await saveProxyConfig(payload)
      setProxyUrl(unified)
      setDownloadProxyUrl(downloadProxyUrl.trim())
      setTgProxyUrl(tgProxyUrl.trim())
      setHttpProxyUrl(httpProxyUrl.trim())
      setDownloadEffective(res.proxy.downloadEffective)
      setTgEffective(res.proxy.tgEffective)
      setHttpEffective(res.proxy.httpEffective)
      setTgSource(res.proxy.tgSource)
      setTgApply(res.tg)
      setPluginProxyViews(res.proxy.pluginProxies ?? {})
      setPluginProxyApply(res.plugins ?? null)
      return res.tg
    } catch (e) {
      setProxyErr(e instanceof Error ? e.message : String(e))
      setProxyErrDanger(true)
      return null
    } finally {
      setProxyBusy(false)
    }
  }

  /** 验证代理连通性（对 api.telegram.org 探测），不保存配置 */
  const verifyCurrentProxy = async () => {
    setProxyVerifying(true)
    setProxyErr(null)
    setProxyErrDanger(false)
    try {
      const url = effectiveVerifyUrl()
      const res = await verifyProxy({
        mode: url ? 'custom' : 'direct',
        ...(url ? { url } : { url: null }),
      })
      setProxyErr(
        res.ok
          ? `${t('proxy.verifyOk')}（${res.status}，${res.latency_ms}ms）`
          : t('proxy.verifyFail'),
      )
      setProxyErrDanger(!res.ok)
    } catch (e) {
      setProxyErr(`${t('proxy.verifyFail')}：${e instanceof Error ? e.message : String(e)}`)
      setProxyErrDanger(true)
    } finally {
      setProxyVerifying(false)
    }
  }

  /**
   * 网页调试模式降级（BUG-286）：没有 Tauri opener 通道 ⇒ 复制路径 + 内联提示。
   *
   * 不碰原生、不上错误 —— raw `Cannot read properties of undefined (reading 'invoke')`
   * 正是从这里被剥掉的最后一条路径（改之前：裸 `openPath` + `setError(e.message)`）。
   * `copyToClipboard` 尽力而为；复制失败也要出提示（退化成展示路径），
   * 否则按钮点了没反应，等于把报错换成了另一种沉默。
   */
  const degradeToCopyPath = async (target: string) => {
    const copied = await copyToClipboard(target)
    setNativeHint(
      // BUG-141：文案走 i18n，不再直接拼中文字面量。
      copied
        ? t('settings.openPathWebCopied', { path: target })
        : t('settings.openPathWebOnly', { path: target }),
    )
  }

  /**
   * 打开库根文件夹：桌面走壳侧命令 `open_path_trusted`；网页调试模式降级为
   * 「复制路径 + 内联提示」（BUG-286）。
   *
   * BUG-323：目标就是 daemon 下发的派生库根（只读），不再有「编辑态 vs 已保存值」的歧义。
   *
   * ★ BUG-489：这里原来调 `@tauri-apps/plugin-opener` 的 `openPath`，而插件在 IPC 层
   * 按 ACL scope 校验路径 —— capability 里 `opener:allow-open-path` 没配 allow scope
   * ⇒ 允许集合为空 ⇒ **任何路径都被拒**，用户只看到一句
   * `Not allowed to open path C:/...`。现在统一走 `openPathInSystem`（唯一出口）。
   */
  const openLibraryFolder = async () => {
    const target = libRoot
    if (!target) return
    if (!isTauri()) {
      await degradeToCopyPath(target)
      return
    }
    await openPathInSystem(target, {
      unsupported: t('settings.openPathWebOnly', { path: target }),
      failed: t('common.openPathFailed'),
      onError: setError,
    })
  }

  /** 打开调试日志目录（BUG-243；同上：网页调试模式降级为「复制路径 + 内联提示」）。 */
  /**
   * 重启引擎（常驻引擎的**唯一显式出口**）。
   *
   * 常驻之后「换一份引擎」不再随「重开 APP」发生 —— 壳退出不带走 daemon，于是
   * 用户没有任何办法让新编译/新部署的引擎生效。这里就是那个办法：
   * 停掉当前监听者 → 用磁盘上的 exe 重新拉起 → 把新身份写回 store。
   *
   * 成功后立刻用返回值覆盖 `daemon`：`startedAt` 变了、`stale` 归 false，
   * 界面上的「旧引擎」提示随即消失 —— 判据与动作闭环，不靠刷新页面。
   */
  const restartEngine = async () => {
    if (!isTauri()) {
      setRestartErr(t('about.engineRestartWebOnly'))
      return
    }
    setRestarting(true)
    setRestartErr(null)
    try {
      const next = await restartDaemon()
      setDaemon(next)
    } catch (e) {
      setRestartErr(String(e))
    } finally {
      setRestarting(false)
    }
  }

  const openLogFolder = async () => {
    const target = logPaths?.dir
    if (!target) return
    if (!isTauri()) {
      await degradeToCopyPath(target)
      return
    }
    await openPathInSystem(target, {
      unsupported: t('settings.openPathWebOnly', { path: target }),
      failed: t('common.openPathFailed'),
      onError: setError,
    })
  }

  /**
   * 即时项：**并发数**。改动 400ms 后落盘；失败回滚到上一值并报错。
   *
   * debounce 而不是逐键 PUT：Stepper 连点（8→9→10）会打出 3 次请求，
   * 而引擎每次都要重写 toml —— 噪音且无意义（判据 2 的反向证伪就是这条）。
   */
  useEffect(() => {
    if (!connLoaded) return
    const next = maxConnections
    // 与已落盘值相同 ⇒ 不动（首次回填、reset 后回到同值都走这里，不打无谓请求）。
    if (connSavedRef.current === next) return
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const r = await saveMaxConnections(next)
          connSavedRef.current = r.max_connections
          if (r.max_connections !== next) setMaxConnections(r.max_connections)
          updateSettings({ maxConnections: r.max_connections })
          setConnErr(null)
        } catch (e) {
          // 回滚：界面必须回到引擎里那个值，否则就是「界面显示新值、引擎还是旧值」
          // 的分裂态（用户下次进页面又会看到另一个数，像「改不动」）。
          if (connSavedRef.current != null) setMaxConnections(connSavedRef.current)
          setConnErr(e instanceof Error ? e.message : String(e))
        }
      })()
    }, 400)
    return () => window.clearTimeout(timer)
  }, [maxConnections, connLoaded, updateSettings])

  /**
   * 即时项：**分类规则**（自动分类开关 + 规则表）。只影响后续分类，不动在途任务。
   *
   * 去重靠序列化快照：`persistClassify` 会用引擎回包覆盖本地 state（归一化后的形态），
   * 不看快照就会「回包→state 变→再 PUT」自激。
   */
  useEffect(() => {
    if (!classifyLoaded) return
    const payload = JSON.stringify({
      e: autoClassify,
      c: categories.map((c) => [c.category, c.exts]),
    })
    if (payload === classifySavedRef.current) return
    const timer = window.setTimeout(() => {
      // 快照只在**成功后**才更新（`persistClassify` 里写），否则请求失败会被记成
      // 「已落盘」—— 界面显示新规则、引擎还是旧的，且再也不会重试。
      void persistClassify()
    }, 400)
    return () => window.clearTimeout(timer)
    // persistClassify 每次渲染都是新闭包，进依赖会自激；它只读当前 state。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoClassify, categories, classifyLoaded])

  /**
   * 「重置本区」—— 默认值取**引擎**（`GET /api/config/defaults`），前端不保留常量表。
   *
   * 只把 state 设成默认值，落盘由上面的即时保存机制完成（同一条路，不写第二份）。
   * 前端硬编码 8 / BUILTIN_CLASSIFY 的老做法会在引擎改默认值时立刻分叉（判据 5）。
   */
  const resetDownloadsSection = async () => {
    try {
      const d = await getConfigDefaults()
      setMaxConnections(d.max_connections)
      setAutoClassify(d.classify_enabled)
      setCategories(toCategories(d.classify_rules))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 代理是**中断项**：就地一颗按钮（换代理会让在途连接失效），不参与即时保存。 */
  const resetProxySection = async () => {
    try {
      const d = await getConfigDefaults()
      // 重置 = 出厂值（全局模式 + 总开关关 + 无地址 + 两通道直连）。真源是引擎 defaults。
      setProxyStrategy(d.proxy.strategy ?? 'global')
      setGlobalEnabled(d.proxy.globalEnabled ?? false)
      setProxyUrl((d.proxy.proxyUrl ?? '').trim())
      setDownloadProxyMode(d.proxy.downloadMode ?? 'direct')
      setDownloadProxyUrl((d.proxy.downloadUrl ?? '').trim())
      setTgProxyMode(d.proxy.tgMode ?? 'direct')
      setTgProxyUrl((d.proxy.tgUrl ?? '').trim())
      setHttpProxyMode(d.proxy.httpMode ?? 'direct')
      setHttpProxyUrl((d.proxy.httpUrl ?? '').trim())
      setDownloadEffective(d.proxy.downloadEffective ?? null)
      setTgEffective(d.proxy.tgEffective ?? null)
      setHttpEffective(d.proxy.httpEffective ?? null)
      setTgSource(d.proxy.tgSource ?? null)
      // defaults 不含已装插件（出厂态没有注册表），插件草稿清空 = 都跟随全局。
      setPluginProxyViews({})
      setPluginProxyDrafts({})
      setPluginProxyApply(null)
      setTgApply(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const addCategory = () => {
    const category = newCategory.trim()
    const exts = newExts
      .split(/[,，;；\s]+/)
      .map((e) => e.trim().toLowerCase().replace(/^\.+/, ''))
      .filter((e) => e.length > 0)
    if (!category || exts.length === 0) return
    setCategories((cs) => {
      const existing = cs.find((c) => c.category === category)
      if (existing) {
        // 合并进已有分类（去重）
        const cur = new Set(existing.exts.split(/[,，;；\s]+/).map((e) => e.trim().toLowerCase()))
        for (const e of exts) cur.add(e)
        return cs
          .map((c) =>
            c.category === category
              ? { ...c, exts: [...cur].sort((a, b) => a.localeCompare(b)).join(', ') }
              : c,
          )
          .sort((a, b) => a.category.localeCompare(b.category))
      }
      return [...cs, { key: `new:${Date.now()}:${category}`, category, exts: exts.join(', ') }].sort(
        (a, b) => a.category.localeCompare(b.category),
      )
    })
    setNewCategory('')
    setNewExts('')
  }

  const removeCategory = (key: string) => {
    setCategories((cs) => cs.filter((c) => c.key !== key))
  }

  /** BUG-1192：校验并落盘规则；非法自定义格式不写设置，避免把整批入库打断。 */
  const applyEpisodePatterns = () => {
    const rows = customEpisodeRows
      .map((r) => ({ ...r, value: r.value.trim() }))
      .filter((r) => r.value.length > 0)
    try {
      if (rows.length > 50) throw new Error('too many')
      rows.forEach((row, i) => {
        if (row.value.length > 200 || !row.value.includes('(')) throw new Error(`invalid:${i + 1}`)
        new RegExp(row.value, 'i') // 编译不过即拒绝落盘
      })
      const enabled = BUILTIN_EPISODE_PATTERNS
        .filter((p) => enabledEpisodeDraft.includes(p.id))
        .map((p) => p.id)
      updateSettings({
        episodePatterns: rows.map((r) => r.value),
        // 新 UI 不再有总开关：恒为 true，禁/启用完全由 enabledEpisodePatterns 决定。
        useBuiltinEpisodePatterns: true,
        enabledEpisodePatterns: enabled,
      })
      setEpisodePatternErr(null)
      setEpisodePatternSaved(true)
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      const index = message.startsWith('invalid:') ? message.slice('invalid:'.length) : null
      setEpisodePatternErr(
        index ? t('settings.episodePattern.invalidAt', { index }) : t('settings.episodePattern.invalid'),
      )
      setEpisodePatternSaved(false)
    }
  }

  const addCustomEpisodeRow = () => {
    setCustomEpisodeRows((rows) => [
      ...rows,
      { key: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, value: '' },
    ])
    setEpisodePatternSaved(false)
  }

  const updateCustomEpisodeRow = (key: string, value: string) => {
    setCustomEpisodeRows((rows) => rows.map((r) => (r.key === key ? { ...r, value } : r)))
    setEpisodePatternSaved(false)
  }

  const removeCustomEpisodeRow = (key: string) => {
    setCustomEpisodeRows((rows) => rows.filter((r) => r.key !== key))
    setEpisodePatternSaved(false)
  }

  return (
    <div className="flex h-full">
      {/* 左侧导航：标题置顶占满 + 导航项 */}
      <aside className="flex w-52 shrink-0 flex-col border-r border-border-subtle/60 bg-surface/40">
        {/* 设置标题：置顶、占满整行 */}
        <div className="border-b border-border-subtle/60 px-4 py-4">
          <h2 className="text-base font-semibold text-fg-strong">{t('settings.title')}</h2>
          <p className="mt-0.5 text-[11px] text-muted">{t('settings.subtitle')}</p>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 p-3">
          {SECTIONS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id)
                onSectionChange?.(tab.id)
              }}
              data-testid={`settings-tab-${tab.id}`}
              data-sec={tab.id}
              className={cn(
                'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                activeTab === tab.id
                  ? 'bg-accent/10 text-accent'
                  : 'text-fg-mid hover:bg-surface-2/70 hover:text-fg-strong',
              )}
            >
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">{t(tab.labelKey)}</p>
                <p className="truncate text-[10px] text-muted">{t(tab.descKey)}</p>
              </div>
            </button>
          ))}
        </nav>
      </aside>

      {/* 内容区 */}
      <div className="flex flex-1 flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'downloads' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="downloads">
              <div>
                <h3 className="text-lg font-semibold text-fg-strong">{t('downloads.heading')}</h3>
                <SectionDesc>{t('downloads.sub')}</SectionDesc>
              </div>

              {/*
                BUG-333（用户裁定方案 A · 主次分层）：本区**唯一**需要用户决策的是
                「下载路径」；库根 = 它的派生值、管理范围 = 它的注脚。此前三个目录名词
                同字号同权重平铺成三张平级卡，用户只能靠猜决定改哪个。
              */}
              <SectionCard>
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-fg-strong">
                        {t('downloads.dirCardTitle')}
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">{t('downloads.dirCardHint')}</p>
                    </div>
                  </div>
                  <div className="mt-2" data-testid="download-dir-picker">
                    <DirectoryPicker
                      value={dir}
                      onChange={setDir}
                      placeholder={dir || manualRoot || defaultDir || t('downloads.dirPlaceholder')}
                      initialPath={dir || manualRoot || defaultDir}
                      // BUG-1320：与新建下载弹窗同一套锚点 —— 当前生效 + 系统默认。
                      // 设置页改到 D 盘之后，仍要能一键选回平台默认目录。
                      pinned={[
                        { path: effectiveRoot || manualRoot, label: t('download.addDialog.dirPinnedEffective') },
                        { path: nominalRoot, label: t('download.addDialog.dirPinnedNominal') },
                      ].filter((p) => !!p.path)}
                      onError={setError}
                    />
                  </div>
                  {/*
                    BUG-599：下载目录是**中断项** —— 但「中断」的到底是什么，必须说准。
                    BUG-672：此前文案写「会停止当前任务」，而这条链上**没有任何一处停任务**：
                    落点路径在任务入队时就解析完了（daemon `resolve_output`），在途任务
                    继续写原目录。真正发生的中断是 orig-tg 的**全量搬库**
                    （`migrate_root_change`）。文案与作用域说明因此分开写，不合并成一句
                    「会停止当前任务」——那是把一个不存在的后果挂在按钮上。
                  */}
                  <div className="mt-2 flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        void persistDownload()
                      }}
                      data-testid="download-dir-apply"
                    >
                      {t('settings.applyDownloadDir')}
                    </Button>
                  </div>
                  <p
                    className="mt-1.5 text-[11px] leading-relaxed text-muted"
                    data-testid="download-dir-apply-scope"
                  >
                    {t('settings.applyDownloadDirScope')}
                  </p>
                  {/* 生效值显式列出：输入框为空时它只是灰色占位（看着像「已经设好了」），
                      用户会以为改不动 —— 把 daemon 实际会用的路径直出，语义只有一种。 */}
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted" data-testid="download-dir-effective">
                    {t('downloads.dirEffective')}
                    <span className="ml-1 font-mono text-fg-mid">
                      {displayPath(effectiveRoot || dir || manualRoot || defaultDir) || '—'}
                    </span>
                  </p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                    {t('downloads.dirNote')}
                  </p>
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* 库根（BUG-323 + BUG-333）：`<下载路径>/library` 的**派生值**，
                    降级为主卡内的一行只读注脚 —— 它的来源关系直接写在行首，
                    不再是一张与「下载路径」平级的卡（并列会让用户以为它能单独改）。
                    刻意没有编辑入口：库根脱离下载路径在结构上就不可表达（用户裁定
                    「库根跟下载走，所有文件不允许脱离下载路径」）。想换库根 = 换下载目录。 */}
                <div>
                  <p className="text-[12px] text-fg-mid">{t('downloads.libDerived')}</p>
                  <div className="mt-1.5 flex items-start gap-2">
                    <div
                      className="min-w-0 flex-1 truncate rounded-md border border-border-subtle bg-surface-2/40 px-3 py-2 font-mono text-xs text-fg-mid"
                      data-testid="lib-root-readonly"
                      title={displayPath(libRoot)}
                    >
                      {displayPath(libRoot) || '—'}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 shrink-0 px-2 text-xs"
                      disabled={!libRoot}
                      onClick={openLibraryFolder}
                      data-testid="settings-lib-open"
                    >
                      {t('downloads.openFolder')}
                    </Button>
                  </div>
                  {nativeHint && (
                    <p
                      className="mt-1.5 text-[11px] leading-relaxed text-muted"
                      data-testid="settings-lib-hint"
                    >
                      {nativeHint}
                    </p>
                  )}
                </div>
              </SectionCard>

              {/*
                受管目录（BUG-323 Stage 2，2026-10-19 补齐）：下载单根 / 管理多根。
                下载根 locked 只读；用户根可增删、可设主。
                主根 = 管理视图默认选中，**不**决定下载落点、不重定向写入（R3′）。
                BUG-333：降级为**次级卡**（标题小一级 + 只读引导文案）—— 它是下载路径
                派生出的管理范围，不是第二个可改的「下载目录」。
              */}
              <SectionCard data-testid="managed-roots">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] font-medium text-fg-mid">
                      {t('downloads.managedTitle')}
                      {/* BUG-335：受管根的增删/设主调端点即刻生效，与底部保存键无关。 */}
                      <InstantBadge />
                    </p>
                    <p className="text-[11px] text-muted">{t('downloads.managedHint')}</p>
                  </div>
                  {managedErr && (
                    <p
                      className="mt-2 text-[11px] text-danger"
                      data-testid="managed-roots-error"
                    >
                      {managedErr}
                    </p>
                  )}
                  <ul className="mt-2 space-y-1.5">
                    {managedRoots.map((r) => (
                      <li
                        key={r.path}
                        className="flex flex-wrap items-center gap-2"
                        data-testid="managed-root-row"
                        data-locked={r.locked ? '1' : '0'}
                        data-primary={r.primary ? '1' : '0'}
                      >
                        <span
                          className="min-w-0 flex-1 truncate rounded-md border border-border-subtle bg-surface-2/40 px-3 py-1.5 font-mono text-xs text-fg-mid"
                          title={displayPath(r.path)}
                        >
                          {displayPath(r.path)}
                        </span>
                        {r.primary && (
                          <Badge variant="secondary" className="shrink-0">
                            {t('downloads.managedPrimaryBadge')}
                          </Badge>
                        )}
                        {r.locked && (
                          <Badge variant="default" className="shrink-0">
                            {t('downloads.managedLockedBadge')}
                          </Badge>
                        )}
                        {!r.locked && !r.primary && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 shrink-0 px-2 text-xs"
                            disabled={managedBusy}
                            onClick={() =>
                              void runManagedRoot(() => setPrimaryManagedRoot(r.path))
                            }
                            data-testid="managed-root-set-primary"
                          >
                            {t('downloads.managedSetPrimary')}
                          </Button>
                        )}
                        {!r.locked && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 shrink-0 px-2 text-xs"
                            disabled={managedBusy}
                            onClick={() =>
                              void runManagedRoot(() => removeManagedRoot(r.path))
                            }
                            data-testid="managed-root-remove"
                          >
                            {t('downloads.managedRemove')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {/* 新增：目录选择 + 添加。目录不存在也接受（先登记再导入）。 */}
                  <div className="mt-2 flex items-center gap-1.5">
                    <div className="min-w-0 flex-1" data-testid="managed-root-new-picker">
                      <DirectoryPicker
                        value={newRoot}
                        onChange={setNewRoot}
                        placeholder={t('downloads.managedAddPlaceholder')}
                        initialPath={effectiveRoot}
                        onError={setError}
                      />
                    </div>
                    <Button
                      variant="secondary"
                      className="shrink-0"
                      disabled={managedBusy || !newRoot.trim()}
                      onClick={() => {
                        const p = newRoot.trim()
                        if (!p) return
                        setNewRoot('')
                        void runManagedRoot(() => addManagedRoot(p))
                      }}
                      data-testid="managed-root-add"
                    >
                      {t('downloads.managedAdd')}
                    </Button>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                    {t('downloads.managedNote')}
                  </p>
                </div>
              </SectionCard>

              {/* BUG-333：并发与分类与「目录」是两件事，独立成卡 —— 免得它们被读成
                  第三个「下载目录」概念（此前同卡相邻，正是名词混淆的来源之一）。 */}
              <SectionCard>
                {/* 最大连接数 */}
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">
                      {t('downloads.conn')}
                      {/* BUG-599：并发数已是**即时项**（改动即落盘，引擎运行时可改）。 */}
                      <InstantBadge />
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">{t('downloads.connHint')}</p>
                    {connErr && (
                      <p className="mt-0.5 text-[11px] text-danger" data-testid="settings-conn-error">
                        {t('settings.saveFailedReverted')}
                      </p>
                    )}
                  </div>
                  <Stepper value={maxConnections} onChange={setMaxConnections} min={1} max={64} />
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* 自动分类：开关 + 规则编辑器（可编辑/新增后缀规则） */}
                <div>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-fg-strong">
                        {t('downloads.classify')}
                        {/* BUG-599：分类规则同样即时 —— 只影响后续分类，不动在途任务。 */}
                        <InstantBadge />
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {t('downloads.classifyHint')}
                      </p>
                    </div>
                    <Switch checked={autoClassify} onChange={setAutoClassify} />
                  </div>

                  {/* 分类 → 后缀 分组编辑列表 */}
                  <div className="mt-3 space-y-2">
                    {categories.length === 0 && (
                      <p className="rounded-md border border-border-subtle bg-surface-2/40 px-3 py-3 text-[11px] text-muted">
                        {t('downloads.noCategory')}
                      </p>
                    )}
                    {categories.map((c) => (
                      <div
                        key={c.key}
                        className="group rounded-md border border-border-subtle bg-surface-2/40 p-2.5 transition-colors hover:border-accent/30"
                      >
                        <div className="flex items-center gap-2">
                          {/* 分类名：规范 key 不可在编辑器内重命名（防与 daemon 分类键脱节），
                              内置分类以翻译标签只读展示；自定义分类仍可编辑 */}
                          {BUILTIN_CATEGORY_KEYS.has(c.category) ? (
                            <span
                              title={c.category}
                              className="w-28 shrink-0 truncate rounded border border-transparent px-1.5 py-1 text-xs font-medium text-accent"
                            >
                              {t('category.' + c.category, undefined, c.category)}
                            </span>
                          ) : (
                            <input
                              value={c.category}
                              onChange={(e) =>
                                setCategories((cs) =>
                                  cs.map((x) =>
                                    x.key === c.key ? { ...x, category: e.target.value } : x,
                                  ),
                                )
                              }
                              placeholder={t('downloads.newCatName')}
                              className="w-28 shrink-0 rounded border border-transparent bg-transparent px-1.5 py-1 text-xs font-medium text-accent transition-colors focus:border-accent/50 focus:bg-surface focus:outline-none"
                            />
                          )}
                          {/* 后缀列表（可编辑，逗号/分号/顿号分隔） */}
                          <input
                            value={c.exts}
                            onChange={(e) =>
                              setCategories((cs) =>
                                cs.map((x) =>
                                  x.key === c.key ? { ...x, exts: e.target.value } : x,
                                ),
                              )
                            }
                            placeholder="mp4, mkv, avi"
                            className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-1 font-mono text-xs text-fg-strong transition-colors focus:border-accent/50 focus:bg-surface focus:outline-none"
                          />
                          <button
                            onClick={() => removeCategory(c.key)}
                            title={t('downloads.noCategory')}
                            className="shrink-0 text-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                          >
                            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                        <p className="mt-1 px-1.5 text-[10px] text-muted">
                          {t('downloads.catDir', {
                            name: t('category.' + c.category, undefined, c.category),
                          })}
                        </p>
                      </div>
                    ))}
                  </div>

                  {/* 新增分类行：分类名 + 后缀列表 */}
                  <div className="mt-3 rounded-md border border-dashed border-border-subtle bg-surface-2/20 p-2.5">
                    {/* 宽度由外层 wrapper 控制：Input 自带 w-full，故用 div 包裹设定
                        固定/弹性宽度，避免 w-full 与 w-28/flex-1 同场冲突（cn 无 tailwind-merge） */}
                    <div className="flex items-center gap-2">
                      <div className="w-28 shrink-0">
                        <Input
                          value={newCategory}
                          onChange={(e) => setNewCategory(e.target.value)}
                          placeholder={t('downloads.newCatName')}
                          className="font-medium"
                        />
                      </div>
                      <span className="shrink-0 text-[11px] text-muted">←</span>
                      <div className="min-w-0 flex-1">
                        <Input
                          value={newExts}
                          onChange={(e) => setNewExts(e.target.value)}
                          placeholder={t('downloads.newExt')}
                          className="font-mono"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') addCategory()
                          }}
                        />
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={addCategory}
                        disabled={!newCategory.trim() || !newExts.trim()}
                      >
                        {t('downloads.addCat')}
                      </Button>
                    </div>
                    <p className="mt-1.5 px-0.5 text-[10px] leading-relaxed text-muted">
                      {t('downloads.addCatHint')}
                    </p>
                  </div>

                  {classifyErr && (
                    <p className="mt-1.5 text-[11px] text-danger">{t('downloads.saveError')}{classifyErr}</p>
                  )}
                  {classifyBusy && (
                    <p className="mt-1.5 text-[10px] text-muted">{t('settings.saving')}</p>
                  )}
                </div>

                {/* BUG-599：全局「恢复默认」降级为**分区**小链接 —— 破坏性动作不跨域。
                    默认值取引擎 `GET /api/config/defaults`，前端不保留常量表（判据 5）。 */}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void resetDownloadsSection()}
                    className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                    data-testid="settings-reset-downloads"
                  >
                    {t('settings.resetSection')}
                  </button>
                </div>
              </SectionCard>
            </div>
          )}

          {/*
            插件管理（BUG-578：`engine` + `telegram` 分区收敛于此）。
            **全部插件状态与动作的唯一家**（用户裁定，参考 FluxDown 单一组件页）：
            - service 型（tg）：启停开关 + 状态 + 失败原因 + 缓存清理 + 账号区；
            - binary 型（ffmpeg / yt-dlp）：注册表驱动的探测状态卡，ffmpeg 卡已直接
              暴露硬件加速 / 路径指定 / 受管安装（BUG-579），不另设开关区；
            - daemon 不可达：显式提示（取不到 ≠ 没有，不隐藏区块）。
            「关于」不再重复渲染插件状态（状态与动作只在一处安放）。
          */}
          {activeTab === 'plugins' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="plugins">
              <div>
                <h3 className="text-lg font-semibold text-fg-strong">{t('plugins.heading')}</h3>
                <SectionDesc>{t('plugins.sub')}</SectionDesc>
              </div>

              {/*
                BUG-1091 裁定 A：全部插件（内置 service / binary / 注册表）共用一张表。
                数据源就是上方那次 `/api/config` 的 plugins[]，没有第二套格式、没有逐插件
                分支；下面的特化卡只承载本域操作（缓存、安装、代理），不再是第二份清单。
              */}
              <SectionCard gap="none" data-testid="plugins-unified-section">
                <UnifiedPluginTable
                  plugins={allPlugins}
                  busyId={pluginToggleBusy}
                  onToggle={(p) => void toggleFromTable(p)}
                  onUninstall={(id) => void uninstallLocalPlugin(id)}
                  onOpen={onOpenPlugin}
                />
              </SectionCard>

              {/* TG 服务插件卡：启停 + 状态 + 失败原因（M0-T07 起，原「Telegram 插件」区块整体迁入）。
                  开了却没在跑 = 拉起失败（danger），**不是**「启动中」——旧文案在永久失败
                  （如端口落在系统保留区）时会一直显示「启动中」，把 daemon 的失职伪装成
                  「再等等就好了」（BUG-177）。 */}
              <SectionCard>
                  {/* TG 模块：启停开关 + 状态 + 清理缓存（属「通用」，不归「账号」） */}
                  <div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-fg-strong">
                          {t('tg.toggle')}
                          {/* BUG-335：插件启停直接拉起/终止服务，即时生效。 */}
                          <InstantBadge />
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tg.toggleHint')}</p>
                        {/* BUG-1090：服务插件同样不可卸载，原因在此明说。 */}
                        <p
                          className="mt-0.5 text-[10.5px] leading-relaxed text-muted"
                          data-testid="tg-plugin-no-uninstall"
                        >
                          {t('plugins.serviceNoUninstall')}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Switch
                          checked={tgEnabled}
                          onChange={(v) => {
                            void setTgEnabled(v).then(() => {
                              // 回写后立刻取一次失败原因：拉起失败时用户需要当场看到为什么，
                              // 而不是「开关打开了但 TG 没了」。
                              void refreshTgState()
                            })
                          }}
                        />
                      </div>
                    </div>

                    {/*
                      BUG-1095：凭证区**常驻**，不挂在 needs_config 分支上 —— 内部版
                      已有预置时同样允许用户输入覆盖；来源/掩码由后端如实给出。
                      与 TgPanel 首启卡共用同一个 TgCredentialPanel，零第二套表单。
                    */}
                    <div
                      className="mt-3 border-t border-border-subtle/60 pt-3"
                      data-testid="tg-plugin-credentials"
                    >
                      <TgCredentialPanel
                        compact
                        source={tgCredentialSource}
                        apiId={tgCredentialId}
                        apiHash={tgCredentialHash}
                        apiIdMask={tgApiIdMask}
                        apiHashMask={tgApiHashMask}
                        updatedAt={tgCredentialUpdatedAt}
                        saving={tgCredentialSaving}
                        notice={tgCredentialNotice}
                        onApiIdChange={setTgCredentialId}
                        onApiHashChange={setTgCredentialHash}
                        onSave={() => void saveTgCredential()}
                      />
                    </div>

                    {/* BUG-749：状态（运行/失败原因/链路/自愈历史）只读在「关于」，
                        此处只留开关与操作，不再渲染任何状态点或状态文案。 */}

                    <div className="mt-3 flex items-center justify-between gap-4 rounded-lg bg-surface-2/40 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-fg-strong">
                          {t('tg.clearCacheFile')}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tg.clearCacheFileHint')}</p>
                        {/* 占用读数与按钮同屏：释放磁盘不可逆，盲操作不可接受 */}
                        <p className="mt-0.5 text-[11px] text-muted" data-testid="clear-cache-usage">
                          {cacheUsage
                            ? t('tg.clearCacheUsage', {
                                size: fmtSize(cacheUsage.bytes),
                                n: cacheUsage.files,
                              })
                            : t('tg.clearCacheUsageUnknown')}
                          {/* 孤儿字节单独如实报出：它是**可清理**的，但不计入 stats.bytes
                              （stats 只算条目背书的字节）。漏了就是读数低估。 */}
                          {orphanBytes > 0 ? (
                            <span data-testid="clear-cache-orphan-hint">
                              {' '}
                              {t('tg.clearCacheUsageOrphan', { size: fmtSize(orphanBytes) })}
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        // 无可清理内容时禁用：点开一个空面板只会让人以为功能坏了。
                        // 但**读回判据之前不禁用** —— 那时「正在读取占用…」与灰按钮同屏，
                        // 等于谎报「没什么可清」（转瞬即逝，却正是用户第一眼看到的那一帧）。
                        disabled={cacheUsageLoaded && clearableCount === 0}
                        onClick={() => openTgCacheManager('bytes')}
                        data-testid="clear-cache-files"
                        title={t('tg.ingestCleanupSection')}
                      >
                        {t('tg.clearCacheFile')}
                      </Button>
                    </div>
                  </div>
              </SectionCard>

              {/* BUG-1192：小白式集号识别配置——内置格式勾选 + 自定义格式多条；改规则不改代码。 */}
              <SectionCard data-testid="settings-episode-patterns">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">
                      {t('settings.episodePattern.title')}
                      <InstantBadge />
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {t('settings.episodePattern.desc')}
                    </p>
                  </div>
                </div>

                <div className="mt-3" data-testid="settings-episode-patterns-builtin">
                  <p className="text-[12px] font-medium text-fg-strong">
                    {t('settings.episodePattern.builtin')}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">
                    {t('settings.episodePattern.builtinHint')}
                  </p>
                  <div className="mt-2 grid gap-1 sm:grid-cols-2">
                    {BUILTIN_EPISODE_PATTERNS.map((p) => (
                      <label
                        key={p.id}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-fg-mid hover:bg-surface-2/50"
                      >
                        <input
                          type="checkbox"
                          checked={enabledEpisodeDraft.includes(p.id)}
                          onChange={() => {
                            setEnabledEpisodeDraft((ids) =>
                              ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id],
                            )
                            setEpisodePatternSaved(false)
                          }}
                          data-testid={`settings-episode-patterns-builtin-${p.id}`}
                          className="h-3.5 w-3.5 shrink-0 accent-primary"
                        />
                        <span>{p.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div
                  className="mt-4 border-t border-border-subtle/60 pt-3"
                  data-testid="settings-episode-patterns-custom"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[12px] font-medium text-fg-strong">
                        {t('settings.episodePattern.custom')}
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {t('settings.episodePattern.customHint')}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="shrink-0"
                      onClick={addCustomEpisodeRow}
                      data-testid="settings-episode-patterns-custom-add"
                    >
                      {t('settings.episodePattern.customAdd')}
                    </Button>
                  </div>
                  {customEpisodeRows.length === 0 ? (
                    <p
                      className="mt-2 text-[11px] text-fg-soft"
                      data-testid="settings-episode-patterns-custom-empty"
                    >
                      {t('settings.episodePattern.customEmpty')}
                    </p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {customEpisodeRows.map((row, i) => (
                        <div
                          key={row.key}
                          className="flex items-center gap-2"
                          data-testid={`settings-episode-patterns-custom-row-${i}`}
                        >
                          <Input
                            value={row.value}
                            onChange={(e) => updateCustomEpisodeRow(row.key, e.target.value)}
                            spellCheck={false}
                            data-testid={`settings-episode-patterns-custom-${i}`}
                            placeholder={t('settings.episodePattern.customPlaceholder')}
                            className="min-w-0 flex-1 font-mono text-[11px]"
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            className="shrink-0"
                            onClick={() => removeCustomEpisodeRow(row.key)}
                            data-testid={`settings-episode-patterns-custom-remove-${i}`}
                          >
                            {t('settings.episodePattern.customRemove')}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <details className="mt-2 text-[11px] text-muted">
                    <summary className="cursor-pointer select-none">
                      {t('settings.episodePattern.advanced')}
                    </summary>
                    <p className="mt-1 leading-relaxed">{t('settings.episodePattern.advancedHint')}</p>
                  </details>
                  {episodePatternErr ? (
                    <p className="mt-1 text-[11px] text-danger" data-testid="settings-episode-patterns-error">
                      {episodePatternErr}
                    </p>
                  ) : null}
                  {episodePatternSaved ? (
                    <p className="mt-1 text-[11px] text-success" data-testid="settings-episode-patterns-saved">
                      {t('settings.episodePattern.saved')}
                    </p>
                  ) : null}
                  <div className="mt-2 flex justify-end">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={applyEpisodePatterns}
                      data-testid="settings-episode-patterns-apply"
                    >
                      {t('settings.episodePattern.apply')}
                    </Button>
                  </div>
                </div>
              </SectionCard>

              {/*
                BUG-688：引擎（daemon）是 `kind === "service"` 插件，与 TG 同属 service 型，
                其状态与「重启引擎」动作必须和 TG 服务卡同住「插件管理」（BUG-578 收口裁定：
                全部插件状态与动作唯一家，关于只留版本与日志）。原挂在「关于」（about-engine）
                已迁走，重启入口唯一、仍走 `restartEngine`。
                [BUG-688] engineCardInPlugins
              */}
              <SectionCard data-testid="plugins-engine">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">{t('about.engine')}</p>
                    <p
                      className="mt-0.5 text-[11px] text-muted"
                      data-testid="plugins-engine-note"
                    >
                      {t('about.unifiedDownloads')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="secondary"
                      onClick={restartEngine}
                      disabled={restarting}
                      data-testid="plugins-engine-restart"
                    >
                      {restarting ? t('about.engineRestarting') : t('about.engineRestart')}
                    </Button>
                  </div>
                </div>
                {restartErr ? (
                  <p
                    className="mt-2 break-all rounded-md bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger"
                    data-testid="plugins-engine-restart-error"
                  >
                    {t('about.engineRestartFailed', { err: restartErr })}
                  </p>
                ) : null}
              </SectionCard>

              {/*
                账号管理区（TG 账号随 TG 服务插件同住「插件管理」，BUG-578）。
                `AccountsPanel` 自带布局与横幅，此处只提供容器与分区归属。
                M7（BUG-238）多账户化时数据契约预留 `account_id`，UI 仍单账户。
              */}
              {/* Account panel section: AccountsPanel owns block-level layout (BUG-313) */}
              <AccountsPanel />

              {/*
                binary 型组件（ffmpeg / yt-dlp）：注册表驱动（BUG-238 M-P2 + BUG-578 落位）。
                判据（§1.7）：binary 无端口无启停，`installed` 是唯一可用性事实；
                来源三档如实显示（手动指定 > 应用内 > 系统 PATH，BUG-237 §3.4.1）。
                未安装也**不隐藏** —— 「缺席」是用户排查功能失效的第一现场。
              */}
              {binaryPlugins.length > 0 ? (
                <BinaryPluginCards
                  plugins={binaryPlugins}
                  testPrefix="plugins-binary"
                  onInstalled={refreshPlugins}
                />
              ) : (
                <SectionCard gap="none" data-testid="plugins-binary-unavailable">
                  <p className="text-[11px] leading-relaxed text-muted">
                    {t('plugins.binaryUnavailable')}
                  </p>
                </SectionCard>
              )}
              {/* BUG-809：本地 .ohplug 导入入口（承接 BUG-808 影响面）。
                  用 Tauri 原生对话框选包 → installPlugin → 刷新注册表；已装第三方插件
                  （registry===true）列表 + 卸载。默认 enabled=false（与 daemon 端一致）。 */}
              <SectionCard data-testid="local-plugin-import">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">{t('plugins.localImport')}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{t('plugins.localImportHint')}</p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="shrink-0"
                    disabled={localImportBusy}
                    onClick={() => void importLocalPlugin()}
                    data-testid="import-local-plugin"
                  >
                    {localImportBusy ? t('plugins.importing') : t('plugins.importButton')}
                  </Button>
                </div>

                {localImportErr && (
                  <p className="mt-2 text-[11px] text-danger">{localImportErr}</p>
                )}

                {/*
                  BUG-856：注册表坏了 ≠ 没装插件。旧实现把解析失败吞成空表，
                  界面于是只说「没有已装插件」—— 用户看到的结论是错的。
                  这里把引擎报的原因原样直出（不翻译、不概括），并明确它可以被覆盖修复。
                */}
                {registryError ? (
                  <p
                    className="mt-2 whitespace-pre-wrap break-all text-[11px] text-danger"
                    data-testid="plugins-registry-error"
                  >
                    {t('plugins.registryBroken', { reason: registryError })}
                  </p>
                ) : null}

                {registryPlugins.length > 0 ? (
                  <ul className="mt-3 divide-y divide-surface-2">
                    {registryPlugins.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <p className="text-[12px] font-medium text-fg-strong">{p.label}</p>
                          <p className="mt-0.5 text-[10px] text-muted">
                            {p.enabled ? t('plugins.pluginEnabled') : t('plugins.pluginDisabled')}
                            {p.provides?.length ? ` · ${p.provides.join(', ')}` : ''}
                          </p>
                          {/*
                            BUG-907：per-plugin 代理开关仅当插件声明支持代理时渲染；
                            none ⇒ 隐藏（与 binary 卡一致，避免「不需要却可配」）。
                          */}
                          {p.proxySupport && p.proxySupport !== 'none' ? (
                            <p className="mt-0.5 text-[10px] text-muted" data-testid={`local-plugin-${p.id}-proxy`}>
                              {p.proxySupport === 'required'
                                ? t('plugins.proxyRequired')
                                : t('plugins.proxyOptional')}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {/* 仅 service 型可启停（M8/F10）：library/binary 无进程，
                              显示开关点了必 422。它们的能力随包生效，不需要启停。 */}
                          {(p.kind ?? 'service') === 'service' ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={pluginToggleBusy === p.id}
                              onClick={() => void togglePluginEnabled(p)}
                              data-testid={`toggle-local-plugin-${p.id}`}
                            >
                              {p.enabled ? t('plugins.disable') : t('plugins.enable')}
                            </Button>
                          ) : (
                            <Badge variant="outline" data-testid={`plugin-capability-badge-${p.id}`}>
                              {t('plugins.capabilityOnly')}
                            </Badge>
                          )}
                          {/* 插件装上即可用：带 ui 或 service 的已启用插件给「打开」入口 */}
                          {p.enabled && (p.ui || p.hasService) && onOpenPlugin ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => onOpenPlugin(p.id)}
                              data-testid={`open-local-plugin-${p.id}`}
                            >
                              {t('plugins.open')}
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            size="sm"
                            className="text-danger"
                            onClick={() => void uninstallLocalPlugin(p.id)}
                            data-testid={`uninstall-local-plugin-${p.id}`}
                          >
                            {t('plugins.uninstall')}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  /* BUG-1090：空态不能只说「没装本地插件」就完事 —— 用户看到的是
                     tg/ffmpeg/yt-dlp 三张卡都没有删除按钮，却没人解释为什么。
                     这里显式说明：删除只对第三方 .ohplug 开放；内置组件随程序提供，
                     卸载会拆掉核心能力，因此结构上不提供删除动作。 */
                  <div
                    className="mt-3 rounded border border-border-subtle bg-surface-2/40 px-2.5 py-2"
                    data-testid="plugins-no-uninstallable-hint"
                  >
                    <p className="text-[11px] text-muted">{t('plugins.noLocalPlugins')}</p>
                    <p className="mt-1 text-[11px] text-muted" data-testid="plugins-builtin-no-uninstall">
                      {t('plugins.builtinNoUninstall')}
                    </p>
                  </div>
                )}

                {/* 可安装插件目录（2026-11-19）：hub 管理列表指向 2 个官方插件，
                    APP 显示列表并点击安装。URL 白名单与下载在 daemon 侧完成。 */}
                <div className="mt-4 border-t border-border-subtle pt-3" data-testid="plugin-catalog">
                  <p className="text-[12px] font-medium text-fg-strong">{t('plugins.catalogTitle')}</p>
                  {catalogErr ? (
                    <p className="mt-1 text-[11px] text-danger" data-testid="plugin-catalog-error">{catalogErr}</p>
                  ) : null}
                  {catalog.length > 0 ? (
                    <ul className="mt-2 divide-y divide-surface-2">
                      {catalog.map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-3 py-2">
                          <div className="min-w-0">
                            <p className="text-[12px] text-fg-strong">
                              {item.label} <span className="text-muted">v{item.version}</span>
                            </p>
                            <p className="mt-0.5 text-[10px] text-muted">{item.desc}</p>
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            className="shrink-0"
                            disabled={item.installed || catalogBusy === item.id}
                            onClick={() => void installFromCatalog(item)}
                            data-testid={`catalog-install-${item.id}`}
                          >
                            {item.installed
                              ? t('plugins.catalogInstalled')
                              : catalogBusy === item.id
                                ? t('plugins.catalogInstalling')
                                : t('plugins.catalogInstall')}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[11px] text-muted" data-testid="plugin-catalog-empty">
                      {t('plugins.catalogEmpty')}
                    </p>
                  )}
                </div>
              </SectionCard>
              {/*
                FFmpeg 组件设置（BUG-579 ELT-T06）：**真实控件**，全部接
                PUT /api/tools/ffmpeg（写库 + epoch 失效重探，不重启即生效）。
                硬解下拉项由探测结果生成（探测不到的后端不出现，§6.2 自决）；
                manual_fallback 必须显式警示（静默回退 = 「配了没生效」高发形态）。
                在线安装（受管安装）已由 BUG-581 落地：未安装时 binary 卡片显
                「安装」按钮，点击触发后端自动下载落位到解析链第 4 位 OrigHub/bin。
              */}
              <SectionCard data-testid="ffmpeg-settings">
                <p className="text-[13px] font-medium text-fg-strong">
                  {t('tools.ffmpegTitle')}
                  <InstantBadge />
                </p>
                <p className="mt-0.5 text-[11px] text-muted">{t('tools.ffmpegHint')}</p>
                {tgTools ? (
                  <div className="mt-3 space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.ffmpegEnabled')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tools.ffmpegEnabledHint')}</p>
                      </div>
                      <Switch
                        checked={tgTools.ffmpeg.enabled}
                        onChange={(v) => void patchFfmpeg({ enabled: v })}
                        data-testid="ffmpeg-enabled"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.hwaccel')}</p>
                        {/* BUG-757：作用域显式标注（文案见 locale；验收钉在 hint 上反向证伪）。 */}
                        <p className="mt-0.5 text-[11px] text-muted" data-testid="ffmpeg-hwaccel-hint">
                          {t('tools.hwaccelHint')}
                        </p>
                      </div>
                      <NativeSelect
                        value={tgTools.ffmpeg.hwaccel}
                        onChange={(v) => void patchFfmpeg({ hwaccel: v })}
                        options={[
                          { value: 'off', label: t('tools.hwaccelOff') },
                          { value: 'auto', label: t('tools.hwaccelAuto') },
                          ...tgTools.ffmpeg.probe.hwaccels.map((h) => ({ value: h, label: h })),
                        ]}
                        testId="ffmpeg-hwaccel"
                        ariaLabel={t('tools.hwaccel')}
                      />
                    </div>

                    {tgTools.ffmpeg.hwaccel !== 'off' && tgTools.ffmpeg.hwaccel !== 'auto' ? (
                      <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <p className="text-[12px] font-medium text-fg-strong">{t('tools.hwaccelDevice')}</p>
                          <p className="mt-0.5 text-[11px] text-muted">{t('tools.hwaccelDeviceHint')}</p>
                        </div>
                        <Input
                          className="w-40 shrink-0"
                          value={ffDeviceDraft ?? tgTools.ffmpeg.hwaccel_device ?? ''}
                          onChange={(e) => setFfDeviceDraft(e.target.value)}
                          onBlur={() => {
                            if (ffDeviceDraft === null) return
                            void patchFfmpeg({
                              hwaccel_device: ffDeviceDraft.trim() === '' ? null : ffDeviceDraft.trim(),
                            })
                          }}
                          data-testid="ffmpeg-hwaccel-device"
                        />
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.hwencode')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">
                          {tgTools.ffmpeg.probe.active_hw_encoder
                            ? t('tools.hwencodeActive', {
                                enc: tgTools.ffmpeg.probe.active_hw_encoder,
                              })
                            : tgTools.ffmpeg.probe.hw_encoders.length > 0
                              ? t('tools.hwencodeHintOn', { enc: tgTools.ffmpeg.probe.hw_encoders.join(', ') })
                              : t('tools.hwencodeHintOff')}
                        </p>
                      </div>
                      <Switch
                        /* BUG-714：三态 —— 缺键默认 `auto`，此时开关应显示为「开」，
                           否则本机明明在硬编、界面却勾不上（假象）。 */
                        checked={tgTools.ffmpeg.hwencode_mode !== 'off'}
                        onChange={(v) => void patchFfmpeg({ hwencode: v })}
                        data-testid="ffmpeg-hwencode"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.path')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tools.pathHint')}</p>
                      </div>
                      <Input
                        className="w-64 shrink-0"
                        placeholder={t('tools.pathPlaceholder')}
                        value={ffPathDraft ?? tgTools.ffmpeg.manual_path ?? ''}
                        onChange={(e) => setFfPathDraft(e.target.value)}
                        onBlur={() => {
                          if (ffPathDraft === null) return
                          void patchFfmpeg({ path: ffPathDraft.trim() === '' ? null : ffPathDraft.trim() })
                        }}
                        data-testid="ffmpeg-path"
                      />
                    </div>

                    {tgTools.ffmpeg.resolved ? (
                      <div className="space-y-1">
                        {tgTools.ffmpeg.resolved.manual_fallback ? (
                          <p
                            className="rounded-md bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning"
                            data-testid="ffmpeg-manual-fallback"
                          >
                            {t('tools.manualFallback', { path: tgTools.ffmpeg.resolved.path })}
                          </p>
                        ) : null}
                        <p className="text-[11px] text-muted" data-testid="ffmpeg-resolved">
                          {t(`tools.resolvedSource.${tgTools.ffmpeg.resolved.source}`)} ·{' '}
                          <span className="font-mono">{tgTools.ffmpeg.resolved.path}</span>
                        </p>
                      </div>
                    ) : (
                      <p className="rounded-md bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger" data-testid="ffmpeg-missing">
                        {t('tools.missing')}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.proxyMax')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tools.proxyMaxHint')}</p>
                      </div>
                      <Input
                        className="w-28 shrink-0"
                        type="number"
                        min={1}
                        value={ffProxyDraft ?? Math.max(1, Math.round(tgTools.ffmpeg.proxy_max_bytes / (1024 * 1024)))}
                        onChange={(e) => setFfProxyDraft(e.target.value)}
                        onBlur={() => {
                          if (ffProxyDraft === null) return
                          const mib = Number(ffProxyDraft)
                          if (!Number.isFinite(mib) || mib < 1) return
                          void patchFfmpeg({ proxy_max_bytes: Math.round(mib * 1024 * 1024) })
                        }}
                        data-testid="ffmpeg-proxy-max"
                      />
                    </div>

                    <p className="rounded-md bg-surface-2/40 px-3 py-2 text-[11px] leading-relaxed text-muted" data-testid="ffmpeg-effective">
                      {t('tools.effective')}<span className="font-mono">{tgTools.ffmpeg.probe.effective}</span>
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] leading-relaxed text-muted" data-testid="ffmpeg-settings-unavailable">
                    {t('tools.unavailable')}
                  </p>
                )}
              </SectionCard>

              {/* BUG-1302 M2：媒体库预览图质量配置。控件可用性完全跟 ffmpeg gate 走，
                  禁用时必须显示原因，不能只画灰（用户裁定「需要检查是否开启才能配置」）。 */}
              <SectionCard data-testid="media-preview-settings">
                <p className="text-[13px] font-medium text-fg-strong">
                  {t('tools.mediaPreviewTitle')}
                  <InstantBadge />
                </p>
                <p className="mt-0.5 text-[11px] text-muted">{t('tools.mediaPreviewHint')}</p>
                {previewSettings ? (
                  <div className="mt-3 space-y-3">
                    {!previewSettings.configurable ? (
                      <p
                        className="rounded-md bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning"
                        data-testid="media-preview-gate-reason"
                      >
                        {!previewSettings.ffmpegEnabled
                          ? t('tools.mediaPreviewGateDisabled')
                          : t('tools.mediaPreviewGateMissing')}
                      </p>
                    ) : null}
                    {[
                      {
                        key: 'tile-long',
                        label: t('tools.mediaPreviewTileLong'),
                        hint: t('tools.mediaPreviewSaved'),
                        value: String(previewSettings.tileLong),
                        options: [256, 384, 512, 768].map((v) => ({ value: String(v), label: `${v} px` })),
                        apply: (v: string) =>
                          void patchMediaPreview({
                            tileLong: Number(v) as MediaPreviewSettings['tileLong'],
                          }),
                      },
                      {
                        key: 'sprite-quality',
                        label: t('tools.mediaPreviewSpriteQuality'),
                        hint: t('tools.mediaPreviewQualityHint'),
                        value: String(previewSettings.spriteQuality),
                        options: [2, 3, 4, 5, 6].map((v) => ({ value: String(v), label: `q=${v}` })),
                        apply: (v: string) => void patchMediaPreview({ spriteQuality: Number(v) }),
                      },
                      {
                        key: 'poster-quality',
                        label: t('tools.mediaPreviewPosterQuality'),
                        hint: t('tools.mediaPreviewQualityHint'),
                        value: String(previewSettings.posterQuality),
                        options: [75, 88, 92, 95].map((v) => ({ value: String(v), label: String(v) })),
                        apply: (v: string) =>
                          void patchMediaPreview({
                            posterQuality: Number(v) as MediaPreviewSettings['posterQuality'],
                          }),
                      },
                      {
                        key: 'interval',
                        label: t('tools.mediaPreviewInterval'),
                        hint: t('tools.mediaPreviewSaved'),
                        value: String(previewSettings.intervalMinSecs),
                        options: [2, 4, 6, 8, 10].map((v) => ({ value: String(v), label: `${v} s` })),
                        apply: (v: string) => void patchMediaPreview({ intervalMinSecs: Number(v) }),
                      },
                    ].map((row) => (
                      <div className="flex items-center justify-between gap-4" key={row.key}>
                        <div className="min-w-0">
                          <p className="text-[12px] font-medium text-fg-strong">{row.label}</p>
                          <p className="mt-0.5 text-[11px] text-muted">{row.hint}</p>
                        </div>
                        <NativeSelect
                          className="w-40 shrink-0"
                          value={row.value}
                          onChange={row.apply}
                          options={row.options}
                          disabled={!previewSettings.configurable || previewSaving}
                          testId={`media-preview-${row.key}`}
                          ariaLabel={row.label}
                        />
                      </div>
                    ))}
                    {previewErr ? (
                      <p
                        className="rounded-md bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger"
                        data-testid="media-preview-error"
                      >
                        {t('tools.mediaPreviewError', { reason: previewErr })}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <p
                    className="mt-2 text-[11px] leading-relaxed text-muted"
                    data-testid="media-preview-unavailable"
                  >
                    {t('tools.mediaPreviewUnavailable')}
                    {previewErr ? ` ${previewErr}` : ''}
                  </p>
                )}
              </SectionCard>

              {/* BL10：水印名单三态配置。此前只有 API，设置页零入口；
                  探测结果里「登记」硬编码 black，白/中间态无处可选。 */}
              <SectionCard data-testid="watermark-list-settings">
                <p className="text-[13px] font-medium text-fg-strong">
                  {t('tools.watermarkListTitle')}
                  <InstantBadge />
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                  {t('tools.watermarkListHint')}
                </p>
                <div className="mt-3 flex gap-2">
                  <Input
                    className="h-8 flex-1 text-xs"
                    value={watermarkDraft}
                    onChange={(e) => setWatermarkDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addWatermarkRule()
                      }
                    }}
                    placeholder={t('tools.watermarkListPlaceholder')}
                    data-testid="watermark-list-input"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8 text-xs"
                    disabled={!watermarkDraft.trim() || watermarkSaving}
                    onClick={addWatermarkRule}
                    data-testid="watermark-list-add"
                  >
                    {t('tools.watermarkListAdd')}
                  </Button>
                </div>
                {watermarkErr ? (
                  <p
                    className="mt-2 rounded-md bg-danger/10 px-3 py-2 text-[11px] leading-relaxed text-danger"
                    data-testid="watermark-list-error"
                  >
                    {t('tools.watermarkListError', { reason: watermarkErr })}
                  </p>
                ) : null}
                {watermarkList.length === 0 ? (
                  <p className="mt-2 text-[11px] text-muted" data-testid="watermark-list-empty">
                    {t('tools.watermarkListEmpty')}
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1" data-testid="watermark-list-items">
                    {watermarkList.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center gap-2 rounded border border-border-subtle/50 bg-surface/30 px-2 py-1"
                        data-testid="watermark-list-item"
                        data-text={item.text}
                        data-state={item.state}
                      >
                        <span className="min-w-0 flex-1 truncate text-[12px] text-fg-strong" title={item.text}>
                          {item.text}
                        </span>
                        <NativeSelect
                          className="w-28 shrink-0"
                          value={item.state}
                          disabled={watermarkSaving}
                          onChange={(v) => changeWatermarkState(item.id, v as WatermarkListRuleState)}
                          options={[
                            { value: 'black', label: t('media.watermark.stateBlack') },
                            { value: 'white', label: t('media.watermark.stateWhite') },
                            { value: 'middle', label: t('media.watermark.stateMiddle') },
                          ]}
                          testId={`watermark-list-state-${item.id}`}
                          ariaLabel={item.text}
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 px-2 text-[11px]"
                          disabled={watermarkSaving}
                          onClick={() => removeWatermarkRule(item.id)}
                          data-testid={`watermark-list-delete-${item.id}`}
                        >
                          {t('tools.watermarkListDelete')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>

              {/*
                yt-dlp 组件（BUG-579 ELT-T06 登记 + BUG-562 ELT-T08 接入下载流程）：
                启用且安装后，提交的页面 URL 先由 yt-dlp 解析成直链再交给引擎下载；
                解析失败保留原因可重试（fail-closed），普通直链不受影响。
                未安装时开关旁如实显示「未安装」—— 绝不显示可用。
              */}
              <SectionCard data-testid="ytdlp-settings">
                <p className="text-[13px] font-medium text-fg-strong">{t('tools.ytdlpTitle')}</p>
                <p className="mt-0.5 text-[11px] text-muted">{t('tools.ytdlpHint')}</p>
                {tgTools ? (
                  <div className="mt-3 space-y-3">
                    {/* BUG-562 判据 1：探测状态如实显示 —— 已就绪带版本与来源三态，
                        未安装给获取途径；不以「配置了」冒充「可用」。 */}
                    <p
                      className={cn(
                        'rounded-md px-3 py-2 text-[11px] leading-relaxed',
                        tgTools.ytdlp.version
                          ? 'bg-surface-2 text-muted'
                          : 'bg-warning/10 text-warning',
                      )}
                      data-testid="ytdlp-probe-status"
                    >
                      {tgTools.ytdlp.version
                        ? t('tools.ytdlpReady', {
                            version: tgTools.ytdlp.version,
                            source: t(`about.binarySource.${tgTools.ytdlp.resolved?.source ?? 'path'}`),
                          })
                        : t('tools.ytdlpNotInstalled')}
                    </p>
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.ytdlpEnabled')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tools.ytdlpEnabledHint')}</p>
                      </div>
                      <Switch
                        checked={tgTools.ytdlp.enabled}
                        onChange={(v) => void patchYtdlp({ enabled: v })}
                        data-testid="ytdlp-enabled"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-[12px] font-medium text-fg-strong">{t('tools.ytdlpPath')}</p>
                        <p className="mt-0.5 text-[11px] text-muted">{t('tools.pathHint')}</p>
                      </div>
                      <Input
                        className="w-64 shrink-0"
                        placeholder={t('tools.pathPlaceholder')}
                        value={ytdlpPathDraft ?? tgTools.ytdlp.path ?? ''}
                        onChange={(e) => setYtdlpPathDraft(e.target.value)}
                        onBlur={() => {
                          if (ytdlpPathDraft === null) return
                          void patchYtdlp({ path: ytdlpPathDraft.trim() === '' ? null : ytdlpPathDraft.trim() })
                        }}
                        data-testid="ytdlp-path"
                      />
                    </div>
                    <p
                      className="rounded-md bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning"
                      data-testid="ytdlp-boundary"
                    >
                      {t('tools.ytdlpBoundary')}
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] leading-relaxed text-muted" data-testid="ytdlp-settings-unavailable">
                    {t('tools.unavailable')}
                  </p>
                )}
              </SectionCard>
            </div>
          )}

          {activeTab === 'network' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="network-nics">
              <div>
                <h3 className="text-lg font-semibold text-fg-strong">{t('network.heading')}</h3>
                <SectionDesc>{t('network.sub')}</SectionDesc>
              </div>

              {/* BUG-1065：WEB 访问源（CORS）用户白名单；内置基线只读 */}
              <SectionCard data-testid="settings-cors-card">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-fg-strong">{t('settings.corsTitle')}</p>
                  <p className="mt-0.5 text-[11px] text-muted">{t('settings.corsHint')}</p>
                </div>
                <div className="mt-3 flex gap-2">
                  <Input
                    data-testid="settings-cors-origin-input"
                    value={corsDraft}
                    placeholder={t('settings.corsPlaceholder')}
                    onChange={(e) => setCorsDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCorsOrigin()
                      }
                    }}
                  />
                  <Button
                    type="button"
                    data-testid="settings-cors-origin-add"
                    disabled={corsBusy || !corsDraft.trim()}
                    onClick={addCorsOrigin}
                  >
                    {t('settings.corsAdd')}
                  </Button>
                </div>
                {corsErr && (
                  <p role="alert" className="mt-2 text-[11px] text-danger">
                    {corsErr}
                  </p>
                )}
                <div data-testid="settings-cors-origin-list" className="mt-3 divide-y divide-border-subtle/50 rounded-md bg-surface-2/60 px-3">
                  {corsOrigins.length === 0 ? (
                    <p className="py-2.5 text-[11px] text-muted">{t('settings.corsEmpty')}</p>
                  ) : (
                    corsOrigins.map((origin) => (
                      <div key={origin} className="flex items-center justify-between gap-3 py-2.5">
                        <span className="min-w-0 truncate font-mono text-[11px] text-fg-mid">{origin}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          data-testid="settings-cors-origin-remove"
                          disabled={corsBusy}
                          onClick={() => removeCorsOrigin(origin)}
                        >
                          {t('settings.corsRemove')}
                        </Button>
                      </div>
                    ))
                  )}
                </div>
                <div className="mt-3">
                  <p className="text-[11px] font-medium text-fg-mid">{t('settings.corsDefaults')}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {defaultCorsOrigins.map((origin) => (
                      <Badge key={origin} variant="secondary" className="font-mono text-[9px]">
                        {origin}
                      </Badge>
                    ))}
                  </div>
                </div>
              </SectionCard>

              <SectionCard>
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">
                      {t('network.nics')}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">
                      {t('network.nicsHint')}
                    </p>
                  </div>
                  <Badge variant={cardCount > 1 ? 'success' : 'secondary'} className="shrink-0">
                    {cardCount > 0 ? t('network.badge', { n: cardCount }) : t('network.noNic')}
                  </Badge>
                </div>

                {/* 参与列表：名称 + 角色徽章 + 权重（公式自动得出） */}
                <div className="divide-y divide-border-subtle/50 rounded-md bg-surface-2/60 px-3">
                  {rows.map((row) => (
                    <div
                      key={row.name}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-xs font-medium text-fg-mid">
                          {row.name}
                        </span>
                        {row.isPrimary && (
                          <Badge variant="default" className="shrink-0 text-[9px]">{t('network.badgePrimary')}</Badge>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <div className="h-1 w-16 overflow-hidden rounded-full bg-surface-3">
                          <div
                            className={cn(
                              'h-full rounded-full',
                              row.isPrimary ? 'bg-accent' : 'bg-success',
                            )}
                            style={{ width: `${sharePct(row.isPrimary, cardCount)}%` }}
                          />
                        </div>
                        <span className="w-9 text-right font-mono text-[11px] text-fg-mid">
                          {sharePct(row.isPrimary, cardCount)}%
                        </span>
                      </div>
                    </div>
                  ))}
                  {rows.length === 0 && (
                    <p className="py-3 text-[11px] text-muted">
                      {t('network.daemonOff')}
                    </p>
                  )}
                </div>

                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setPickerOpen(true)}>
                    {t('network.select')}
                  </Button>
                  {/*
                    BUG-599：网卡是**中断项**（改绑定要断连接重连），所以选择与应用分开：
                    选完不立刻生效，按这颗才写 —— 文案直接写明后果（判据 4）。
                  */}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const enabledInterfaces: Record<string, number> = {}
                      for (const name of sel.enabledNames) enabledInterfaces[name] = 1
                      updateSettings({
                        primaryInterface: sel.primary,
                        enabledInterfaces,
                      })
                    }}
                    data-testid="network-apply"
                  >
                    {t('settings.applyInterfaces')}
                  </Button>
                </div>

                <div className="h-px bg-border-subtle/60" />
                <p className="text-[11px] leading-relaxed text-muted">
                  {t('network.weightHint')}
                </p>

                {/* BUG-599：本区的「重置」只重置本区（代理模式回到引擎默认直连）。 */}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void resetProxySection()}
                    className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg-mid"
                    data-testid="settings-reset-network"
                  >
                    {t('settings.resetSection')}
                  </button>
                </div>
              </SectionCard>
            </div>
          )}

          {/*
            网络与代理 = 一个区块两块（M0-T07：原 network + proxy 两个页签合并展示，
            任务书原文「proxy+network 合并展示，存储仍各自端点」）。
            两块各自的读写端点与保存语义保持原状，未做任何合并改写。
            条件写 `'network'`：nics 块（上一段）与代理块同属这一个分区，
            同时渲染即为「合并展示」；`'proxy'` 已从分区联合里移除。
          */}
          {activeTab === 'network' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="network-proxy">
              <SectionCard>
                <SectionTitle>
                  {t('proxy.heading')}
                  {/* BUG-335：代理属「显式保存」语义（底部保存键 / 本卡「保存并生效」）。 */}
                  <Badge variant="outline" className="ml-2 align-middle text-[10px]">
                    {t('settings.needsSave')}
                  </Badge>
                </SectionTitle>
                <SectionDesc>{t('proxy.sub')}</SectionDesc>
                {/*
                  BUG-935 第五次裁定（用户 2026-11-12 20:03）：顶层「全局统一 ⇄ 独立配置」
                  **互斥排他**。全局模式一份地址 + 一个总开关统一接管所有通道，
                  禁止各插件单独配置；独立模式才显示每条通道的三档选择器。
                  v4 把顶层排他删掉，逼用户给每条通道各选一次「使用统一地址」，已回退。
                */}

                {/* ① 顶层模式二选一：当前是哪一种必须一眼可见 */}
                <div data-testid="proxy-strategy-section">
                  <p className="text-[13px] font-medium text-fg-strong">{t('proxy.strategy.heading')}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                    {t('proxy.strategy.sub')}
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="proxy-strategy-global"
                      data-active={proxyStrategy === 'global'}
                      onClick={() => setProxyStrategy('global')}
                      className={cn(
                        'rounded-lg border px-3 py-2.5 text-left transition-all',
                        proxyStrategy === 'global'
                          ? 'border-accent ring-2 ring-accent/30'
                          : 'border-border-subtle hover:border-fg-soft',
                      )}
                    >
                      <p className={cn('text-[13px] font-medium', proxyStrategy === 'global' ? 'text-accent' : 'text-fg-strong')}>
                        {t('proxy.strategy.global')}
                      </p>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
                        {t('proxy.strategy.global.desc')}
                      </p>
                    </button>
                    <button
                      type="button"
                      data-testid="proxy-strategy-independent"
                      data-active={proxyStrategy === 'independent'}
                      onClick={() => setProxyStrategy('independent')}
                      className={cn(
                        'rounded-lg border px-3 py-2.5 text-left transition-all',
                        proxyStrategy === 'independent'
                          ? 'border-accent ring-2 ring-accent/30'
                          : 'border-border-subtle hover:border-fg-soft',
                      )}
                    >
                      <p className={cn('text-[13px] font-medium', proxyStrategy === 'independent' ? 'text-accent' : 'text-fg-strong')}>
                        {t('proxy.strategy.independent')}
                      </p>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
                        {t('proxy.strategy.independent.desc')}
                      </p>
                    </button>
                  </div>
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* ② 统一代理地址：全应用唯一一份；全局模式下再给一个代理总开关 */}
                <div data-testid="proxy-address-section">
                  <p className="text-[13px] font-medium text-fg-strong">{t('proxy.addr.heading')}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                    {t('proxy.addr.sub')}
                  </p>
                  <Input
                    value={proxyUrl}
                    onChange={(e) => setProxyUrl(e.target.value)}
                    placeholder={t('proxy.addrPlaceholder')}
                    data-testid="proxy-address-url"
                    className="mt-2 w-full font-mono"
                  />
                  {!channelsEditable && (
                    <div
                      className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-border-subtle px-3 py-2"
                      data-testid="global-proxy-section"
                    >
                      <div>
                        <p className="text-[12px] font-medium text-fg-strong">
                          {t('proxy.globalToggle')}
                        </p>
                        <p className="mt-0.5 text-[10px] leading-relaxed text-muted">
                          {globalEnabled
                            ? t('proxy.globalToggle.on')
                            : t('proxy.globalToggle.off')}
                        </p>
                      </div>
                      <button
                        type="button"
                        data-testid="global-proxy-toggle"
                        data-active={globalEnabled}
                        onClick={() => setGlobalEnabled((v) => !v)}
                        className={cn(
                          'shrink-0 rounded-md border px-3 py-1.5 text-[12px]',
                          globalEnabled
                            ? 'border-accent text-accent'
                            : 'border-border-subtle text-muted',
                        )}
                      >
                        {globalEnabled
                          ? t('proxy.globalToggle.onShort')
                          : t('proxy.globalToggle.offShort')}
                      </button>
                    </div>
                  )}
                  {(globalNeedsAddress || inheritWithoutAddress) && (
                    <p className="mt-1.5 text-[11px] text-muted" data-testid="proxy-inherit-no-address">
                      {t('proxy.addr.noAddress')}
                    </p>
                  )}
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* ③ 通道区：全局模式结构性锁定，独立模式才显示三档 */}
                {channelsEditable ? (
                  <>
                    <ChannelProxyPicker
                      testid="download-proxy"
                      heading={t('proxy.dl.heading')}
                      sub={t('proxy.dl.sub')}
                      mode={downloadProxyMode}
                      onMode={setDownloadProxyMode}
                      ownUrl={downloadProxyUrl}
                      onOwnUrl={setDownloadProxyUrl}
                      labels={{
                        direct: t('proxy.direct'),
                        directDesc: t('proxy.direct.desc'),
                        global: t('proxy.global'),
                        globalDesc: t('proxy.global.desc'),
                        custom: t('proxy.custom'),
                        customDesc: t('proxy.custom.desc'),
                        addrPlaceholder: t('proxy.customAddrPlaceholder'),
                      }}
                    />
                    <div className="mt-3">
                      <ChannelProxyPicker
                        testid="tg-proxy"
                        heading={t('proxy.tg.heading')}
                        sub={t('proxy.tg.sub')}
                        mode={tgProxyMode}
                        onMode={setTgProxyMode}
                        ownUrl={tgProxyUrl}
                        onOwnUrl={setTgProxyUrl}
                        labels={{
                          direct: t('proxy.direct'),
                          directDesc: t('proxy.direct.desc'),
                          global: t('proxy.global'),
                          globalDesc: t('proxy.global.desc'),
                          custom: t('proxy.custom'),
                          customDesc: t('proxy.custom.desc'),
                          addrPlaceholder: t('proxy.customAddrPlaceholder'),
                        }}
                      />
                    </div>
                    <div className="mt-3">
                      <ChannelProxyPicker
                        testid="http-proxy"
                        heading={t('proxy.http.heading')}
                        sub={t('proxy.http.sub')}
                        mode={httpProxyMode}
                        onMode={setHttpProxyMode}
                        ownUrl={httpProxyUrl}
                        onOwnUrl={setHttpProxyUrl}
                        labels={{
                          direct: t('proxy.direct'),
                          directDesc: t('proxy.direct.desc'),
                          global: t('proxy.global'),
                          globalDesc: t('proxy.global.desc'),
                          custom: t('proxy.custom'),
                          customDesc: t('proxy.custom.desc'),
                          addrPlaceholder: t('proxy.customAddrPlaceholder'),
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <div
                    className="rounded-lg border border-border-subtle px-3 py-2.5"
                    data-testid="proxy-channels-locked"
                  >
                    <p className="text-[12px] font-medium text-fg-strong">
                      {t('proxy.channels.locked.heading')}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                      {t('proxy.channels.locked')}
                    </p>
                  </div>
                )}

                {/* M10/M11：插件代理通道按注册表动态生成——装了声明代理的插件，
                    这里就必须出现它的名字（全局模式锁定展示、独立模式可编辑）。
                    全局模式下若无条件地只在上面的通道区渲染，用户仍会看到「代理配置没有在线流入库」。 */}
                {Object.keys(pluginProxyViews).length > 0 && (
                  <div className="mt-4 space-y-2" data-testid="proxy-plugin-channels">
                    <div>
                      <p className="text-[13px] font-medium text-fg-strong">
                        {t('proxy.plugin.heading')}
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                        {t('proxy.plugin.sub')}
                      </p>
                    </div>
                    {Object.entries(pluginProxyViews).map(([id, view]) =>
                      channelsEditable ? (
                        <ChannelProxyPicker
                          key={id}
                          testid={`proxy-plugin-${id}`}
                          heading={view.label}
                          sub={
                            view.support === 'required'
                              ? t('plugins.proxyRequired')
                              : t('plugins.proxyOptional')
                          }
                          mode={pluginProxyDrafts[id]?.mode ?? view.mode}
                          onMode={(m) =>
                            setPluginProxyDrafts((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], mode: m },
                            }))
                          }
                          ownUrl={pluginProxyDrafts[id]?.url ?? view.url ?? ''}
                          onOwnUrl={(u) =>
                            setPluginProxyDrafts((prev) => ({
                              ...prev,
                              [id]: { ...prev[id], url: u },
                            }))
                          }
                          labels={{
                            direct: t('proxy.direct'),
                            directDesc: t('proxy.direct.desc'),
                            global: t('proxy.global'),
                            globalDesc: t('proxy.global.desc'),
                            custom: t('proxy.custom'),
                            customDesc: t('proxy.custom.desc'),
                            addrPlaceholder: t('proxy.customAddrPlaceholder'),
                          }}
                        />
                      ) : (
                        <div
                          key={id}
                          className="rounded-lg border border-border-subtle px-3 py-2"
                          data-testid={`proxy-plugin-${id}`}
                        >
                          <p className="text-[12px] font-medium text-fg-strong">
                            {view.label}
                          </p>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                            {t('proxy.channels.locked')}
                          </p>
                          <p className="mt-1 text-[12px] text-muted">
                            {t('proxy.plugin.effective')}：
                            <span
                              className="font-mono text-fg-strong"
                              data-testid={`proxy-plugin-${id}-effective-value`}
                            >
                              {view.effective ?? t('proxy.tg.none')}
                            </span>
                          </p>
                        </div>
                      ),
                    )}
                  </div>
                )}

                <div className="h-px bg-border-subtle/60" />

                <div data-testid="proxy-effective-section">
                  {/* 有效值/来源是 daemon 按顶层模式算出来的回读，不是把输入框内容再抄一遍 */}
                  <div
                    className="mt-2 rounded-lg border border-border-subtle px-3 py-2"
                    data-testid="tg-proxy-effective"
                  >
                    <p className="text-[12px] text-muted">
                      {t('proxy.dl.effective')}：
                      <span
                        className="font-mono text-fg-strong"
                        data-testid="download-proxy-effective-value"
                      >
                        {downloadEffective ?? t('proxy.tg.none')}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {t('proxy.tg.effective')}：
                      <span
                        className="font-mono text-fg-strong"
                        data-testid="tg-proxy-effective-value"
                      >
                        {tgEffective ?? t('proxy.tg.none')}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {t('proxy.http.effective')}：
                      <span
                        className="font-mono text-fg-strong"
                        data-testid="http-proxy-effective-value"
                      >
                        {httpEffective ?? t('proxy.tg.none')}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {t('proxy.tg.source')}：
                      <span
                        className="font-mono text-fg-strong"
                        data-testid="tg-proxy-source-value"
                      >
                        {tgSource ?? t('proxy.tg.none')}
                      </span>
                    </p>
                    {tgApply && (
                      <p
                        className="mt-1 text-[12px]"
                        data-testid="tg-proxy-apply-result"
                        data-applied={tgApply.applied}
                        data-restarted={tgApply.restarted}
                        data-running-before={tgApply.runningBefore}
                      >
                        {tgApply.applyError ??
                          (tgApply.applied
                            ? t('proxy.tg.applied')
                            : tgApply.runningBefore
                              ? t('proxy.tg.notApplied')
                              : t('proxy.tg.nextStart'))}
                      </p>
                    )}
                    {Object.entries(pluginProxyViews).map(([id, view]) => (
                      <p key={id} className="mt-0.5 text-[12px] text-muted">
                        {view.label}：
                        <span
                          className="font-mono text-fg-strong"
                          data-testid={`proxy-plugin-${id}-effective-value`}
                        >
                          {view.effective ?? t('proxy.tg.none')}
                        </span>
                      </p>
                    ))}
                    {pluginProxyApply && (
                      <p
                        className="mt-1 text-[12px]"
                        data-testid="proxy-plugin-apply-result"
                        data-applied={pluginProxyApply.applied}
                      >
                        {pluginProxyApply.applyError ??
                          (pluginProxyApply.applied
                            ? t('proxy.plugin.applied')
                            : t('proxy.plugin.notApplied'))}
                      </p>
                    )}
                  </div>
                </div>

                {/* 测试代理连通性 / 保存 */}
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={proxyVerifying || !effectiveVerifyUrl()}
                    onClick={verifyCurrentProxy}
                  >
                    {proxyVerifying ? t('settings.saving') : t('proxy.verify')}
                  </Button>
                  {/*
                    BUG-876：旧按钮只在 HTTP=custom 且填了地址时可用 —— 用户选
                    「直连 / 系统」或只改 TG 档位时根本点不了保存，这也是
                    「配置代理没有丝毫改动」的直接成因之一。现在按两条通道各自校验。
                  */}
                  <Button
                    variant="secondary"
                    size="sm"
                    data-testid="proxy-save-apply"
                    disabled={
                      proxyBusy ||
                      globalNeedsAddress ||
                      inheritWithoutAddress ||
                      (channelsEditable &&
                        downloadProxyMode === 'custom' &&
                        !downloadProxyUrl.trim()) ||
                      (channelsEditable &&
                        tgProxyMode === 'custom' &&
                        !tgProxyUrl.trim()) ||
                      (channelsEditable &&
                        httpProxyMode === 'custom' &&
                        !httpProxyUrl.trim())
                    }
                    onClick={async () => {
                      const applied = await persistProxy()
                      // 生效结论只认 daemon 回读 /api/tg/diag 后的 tg.applied，
                      // 不许把「保存成功」直接显示成「已生效」。
                      if (!applied) return
                      // persistProxy 返回的已经是 res.tg（ProxyApplyResult），不是外层包装。
                      const tg = applied
                      // BUG-1101：「回读不一致」有两种完全不同的成因，必须分开说：
                      // 没读到（进程仍在重启 / 端口未就绪）≠ 读到了但值不同。
                      const readbackMissing =
                        tg.runningBefore &&
                        !tg.applied &&
                        !tg.applyError &&
                        (tg.runningMode == null || tg.runningSource == null)
                      setProxyErrDanger(Boolean(tg.applyError) || (tg.runningBefore && !tg.applied))
                      setProxyErr(
                        tg.applyError ??
                          (tg.applied
                            ? t('proxy.tg.applied')
                            : !tg.runningBefore
                              ? t('proxy.tg.nextStart')
                              : readbackMissing
                                ? t('proxy.tg.readbackTimeout')
                                : t('proxy.tg.mismatch', {
                                    runningMode: tg.runningMode ?? 'unknown',
                                    runningSource: tg.runningSource ?? 'unknown',
                                    expectedMode: tg.expectedMode,
                                    expectedSource: tg.expectedSource,
                                  })),
                      )
                    }}
                  >
                    {proxyBusy ? t('settings.saving') : t('proxy.saveApply')}
                  </Button>
                  {proxyErr && (
                    <p
                      data-testid="proxy-save-result"
                      className={cn(
                        'text-[12px]',
                        proxyErrDanger ||
                        proxyErr.includes(t('proxy.verifyFail')) ||
                        proxyErr.includes('requires')
                          ? 'text-danger'
                          : 'text-success',
                      )}
                    >
                      {proxyErr}
                    </p>
                  )}
                </div>
              </SectionCard>

              <p className="text-[11px] leading-relaxed text-muted">
                {t('proxy.note')}
              </p>
            </div>
          )}

          {activeTab === 'general' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="general">
              <div>
                <h3 className="text-lg font-semibold text-fg-strong">{t('general.heading')}</h3>
                <SectionDesc>{t('general.sub')}</SectionDesc>
              </div>
              <PlaybackCompatStatus />
              <SectionCard>
                {/* 主题：卡片式选择，即时生效 */}
                <div>
                  <p className="text-[13px] font-medium text-fg-strong">
                    {t('general.theme')}
                    <InstantBadge />
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">{t('general.themeHint')}</p>
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {themeOptions.map((opt) => (
                      <button
                        key={opt.value}
                        onClick={() => updateSettings({ theme: opt.value })}
                        className={cn(
                          'group overflow-hidden rounded-lg border transition-all',
                          settings.theme === opt.value
                            ? 'border-accent ring-2 ring-accent/30'
                            : 'border-border-subtle hover:border-fg-soft',
                        )}
                      >
                        <div
                          className={cn(
                            'theme-swatch',
                            opt.value === 'dark'
                              ? 'theme-swatch--dark'
                              : opt.value === 'light'
                                ? 'theme-swatch--light'
                                : 'theme-swatch--dark',
                          )}
                        >
                          {t(opt.labelKey)}
                        </div>
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] text-muted">
                    {settings.theme === 'system'
                      ? t('general.themeCurrent', {
                          mode: window.matchMedia?.('(prefers-color-scheme: light)').matches
                            ? t('general.themeCurrentLight')
                            : t('general.themeCurrentDark'),
                        })
                      : settings.theme === 'light'
                        ? t('general.themeCurrent', { mode: t('general.themeCurrentLight') })
                        : t('general.themeCurrent', { mode: t('general.themeCurrentDark') })}
                  </p>
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* 语言：卡片式选择，即时生效 */}
                <div>
                  <p className="text-[13px] font-medium text-fg-strong">
                    {t('general.language')}
                    <InstantBadge />
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">{t('general.languageHint')}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {supported.map((opt) => (
                      <button
                        key={opt.value}
                        data-testid="settings-language-option"
                        data-language={opt.value}
                        data-selected={language === opt.value ? '1' : '0'}
                        onClick={() => setLanguage(opt.value)}
                        className={cn(
                          'rounded-lg border px-3 py-2.5 text-left text-[13px] font-medium transition-all',
                          language === opt.value
                            ? 'border-accent text-accent ring-2 ring-accent/30'
                            : 'border-border-subtle text-fg-strong hover:border-fg-soft',
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-border-subtle/60" />

                {/* 启动行为 */}
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">
                      {t('general.autoStart')}
                      <InstantBadge />
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">{t('general.autoStartHint')}</p>
                  </div>
                  <Switch
                    checked={settings.autoStart}
                    onChange={(v) => updateSettings({ autoStart: v })}
                  />
                </div>
                <div className="h-px bg-border-subtle/60" />
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">
                      {t('general.notify')}
                      <InstantBadge />
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">{t('general.notifyHint')}</p>
                  </div>
                  <Switch
                    checked={settings.notifications}
                    onChange={(v) => updateSettings({ notifications: v })}
                  />
                </div>
              </SectionCard>
            </div>
          )}

          {/*
            「播放引擎」分区已撤销（BUG-578）：binary 组件卡归「插件管理」，
            ffmpeg 卡已直接暴露硬件加速 / 路径指定 / 受管安装（BUG-579），
            不再另立分区——插件能力不该有第二个家。
          */}

          {/*
            M5 共享服务（feature-share.md §0）：第一级「服务」生命周期归设置页，
            与共享域页读同一份 /api/share/status。目标级（M6 / BUG-303）不在本轮，
            未实现即不渲染，不再放「即将推出」占位文案（AGENTS.md §5 禁止）。
          */}
          {/* BUG-1390：第三方 OAuth 授权（Auth Code + PKCE）连接入口。 */}
          {activeTab === 'oauthConnection' && <OAuthConnectionPanel />}

          {activeTab === 'share' && <ShareSettings onOpenShare={onOpenShare} />}

          {/* BUG-1283（方案 D）：内容类型是可增删改的列表，新增类型零代码改动。 */}
          {activeTab === 'contentTypes' && <ContentTypeSettings />}

          {activeTab === 'about' && (
            <div className="mx-auto max-w-2xl space-y-6" data-sec="about">
              <div>
                <h3 className="text-lg font-semibold text-fg-strong">{t('about.heading')}</h3>
                <SectionDesc>{t('about.sub')}</SectionDesc>
              </div>
              {/*
                BUG-688：引擎（daemon）是 `kind === "service"` 插件，与 TG 同属 service 型。
                其状态与「重启引擎」动作已迁往「插件管理」分区（与 TG 服务卡同住，
                BUG-578 收口裁定：全部插件状态与动作唯一家）。本页只保留「关于」的本分：
                版本与日志。此处不再渲染任何插件卡（含引擎卡），彻底消除「关于只留版本与日志」
                注释与实现互相打脸的问题。
              */}

              {/*
                BUG-794：「插件状态」/「运行状态」两张卡整块撤除 —— 状态监控唯一家是底栏。
                别再把它们搬回本页，也别再恢复「下载引擎 可用 / TG 入库 可用」这种按来源
                分列的说明（用户裁定：所有下载任务统一下载管理，不区分任何来源）。
              */}

              {/*
                调试日志（BUG-243）：把**日志路径**摆到关于页，出错时用户照路径就能查，
                不必问「日志在哪」——「无法检查」本身就是故障不可解的一半原因。
                路径全部来自 daemon `/api/config` 的 `logs`（唯一真源），前端不拼路径。
                性能约束（用户明确要求）：日志只写**启动/失败**两类事件，不逐请求落盘，
                因此不影响下载与播放；单文件超 8 MiB 滚动一代，不做无限追加。
              */}
              <SectionCard data-testid="about-logs">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-fg-strong">{t('about.logs')}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{t('about.logsHint')}</p>
                  </div>
                  <Button
                    variant="ghost"
                    onClick={openLogFolder}
                    disabled={!logPaths?.dir}
                    data-testid="about-logs-open"
                  >
                    {t('about.logsOpen')}
                  </Button>
                </div>
                <p
                  className="break-all rounded-md bg-surface-2 px-3 py-2 font-mono text-[11px] text-fg-mid"
                  data-testid="about-logs-dir"
                >
                  {logPaths?.dir ? displayPath(logPaths.dir) : t('about.logsUnavailable')}
                </p>
                {nativeHint && (
                  <p
                    className="mt-1.5 text-[11px] leading-relaxed text-muted"
                    data-testid="about-logs-hint"
                  >
                    {nativeHint}
                  </p>
                )}
                <ul className="space-y-1 text-[11px] text-muted">
                  <li>
                    <span className="font-mono text-fg-mid">orig-tg.log</span> ·{' '}
                    {t('about.logsOrigTg')}
                  </li>
                  <li>
                    <span className="font-mono text-fg-mid">errors.log</span> ·{' '}
                    {t('about.logsErrors')}
                  </li>
                </ul>
                            </SectionCard>
            </div>
          )}
        </div>

        {/*
          BUG-599：**底部全局「保存 / 恢复默认」整块删除**。

          用户原话：「下面的保存/恢复默认，当前很突兀，且没有作用。我考虑删掉，需要保存的
          配置单独提供按钮保存，最好是大部分按即时的路走。」

          两个键的真实行为：
          - 「保存」一次提交全部区块（分类 + 目录 + 代理 + 网卡 + 并发数），而并发数在
            这次改动之前**根本没有写入口**（只进 localStorage）—— 点它等于什么都没发生；
          - 「恢复默认」只改本地 state、不落盘：点它什么都不发生，点完再点「保存」反而会把
            「空下载目录」写进引擎 —— 一个「恢复」动作能把用户的库根清空。

          现在：即时项（并发数 / 分类）改动即落盘 + 失败回滚；中断项（目录 / 代理 / 网卡）
          就地一颗写明后果的按钮；「重置本区」降级为分区小链接，默认值取引擎的。
        */}
      </div>

      <InterfacePickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        selected={sel}
        onConfirm={(s) => setSel(s)}
      />

      {/*
       * 清理中心：设置页只是**入口**，落在「缓存字节」页签（BUG-059）。
       * 清理能力只此一份实现 —— 设置页与缓存管理面板共享同一个面板，
       * 两处各写一套必然漂移成「同一个动作两个说法」。
       */}
    </div>
  )
}
