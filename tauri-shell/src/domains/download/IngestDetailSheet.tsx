import { useEffect, useRef, useState } from 'react'
import { HelpCircle } from 'lucide-react'
import { Badge } from '../../components/ui/badge'
import { Progress } from '../../components/ui/progress'
import { RowCheckbox } from '../../components/ui/selection-bar'
import { SLOT_UNKNOWN, ValueSlot } from '../../components/ui/value-slot'
import { useTranslation } from '../../i18n'
import {formatBytes, formatBytesPair, formatEta, formatSpeed, formatStamp} from '../../lib/utils'
import { getCacheTaskItems, tgDiag } from '../../api/tg'
import type { GroupManifest } from '../../types'
import {
  ingestByteReading,
  ingestDisplayName,
  ingestEntryCounts,
  ingestProgressPct,
  isCacheActive,
} from './ingestGroups'
import type { IngestGroup } from './ingestGroups'

/** 入库各状态词 → i18n key + 徽标色调（`status` 是 orig-tg **原生**词，不做跨侧归一化）。 */
const cacheStatusMeta: Record<
  string,
  { key: string; variant: 'success' | 'warning' | 'danger' | 'default' | 'secondary' }
> = {
  queued: { key: 'download.ingest.status.queued', variant: 'secondary' },
  running: { key: 'download.ingest.status.running', variant: 'default' },
  done: { key: 'download.ingest.status.done', variant: 'success' },
  cancelled: { key: 'download.ingest.status.cancelled', variant: 'secondary' },
  failed: { key: 'download.ingest.status.failed', variant: 'danger' },
  interrupted: { key: 'download.ingest.status.interrupted', variant: 'warning' },
}

/**
 * 条目能不能被「选中下载」—— **唯一真源函数**（BUG-368）。
 *
 * BUG-368：下载条目的两个选择面（本 Sheet 与 FileListView）准入判据曾各写一套，
 * 历史已落盘图片 `hasBytes=true` 被 `!e.hasBytes` 整行判为不可选 ⇒「图片无法选择」。
 * 图片采用不落盘设计，`hasBytes` 只代表「历史字节已在本地」，**不代表已入库完成**，
 * 因此按 kind 分支：
 *   - `mediaType === 'photo'`（图片）：即使已有字节也允许选中；
 *   - 其它 kind（视频 / 音频 / 文档…）：保持原判据 `!e.hasBytes`。
 *
 * 【契约 / 唯一真源】`src/components/media/FileListView.tsx` 的选择面
 * （行勾选框 disabled 判据、全选集合、批量动作准入）**必须调用本函数**
 * `isEntrySelectable(e)`，不得再自行读取 `e.hasBytes` 或另写 photo 例外。
 * 本函数是全仓判断「条目能否选中下载」的唯一出口；两个选择面共用一份判据，
 * 历史落盘图才不会在一处可选、另一处不可选。
 */
export function isEntrySelectable(e: {
  hasBytes: boolean
  mediaType?: string | null
}): boolean {
  if (e.mediaType === 'photo') return true
  return !e.hasBytes
}

/**
 * 条目清单列模板（BUG-492 ①②③⑤）—— 表头与每一行共用**同一份**轨道常量。
 *
 * 旧实现是 `flex + ml-auto` 的散装布局，三条病机同源：
 *   ① 列宽随内容伸缩 ⇒ 同一列在不同行左右漂移（`③ 取消勾选即错位` 的根）；
 *   ② 勾选不可用时**整列不渲染** ⇒ 文件名左缘依赖勾选控件是否存在，
 *      于是「已入库行」和「已勾选行」永远对不齐（`⑤ 右栏排版脆弱` 的根）；
 *   ③ 右栏 `ml-auto` 没有轨道也没有表头 ⇒ 大小/日期/状态悬空（`①④` 的根）。
 *
 * 现在：轨道写死一处、勾选列**恒占位**（不可选也占同一宽度的槽），右栏三列
 * 各自落到固定轨道并给表头 ⇒ 列对齐**不再依赖行内容**。
 * 与 BUG-399（文件管理列表）同法：不是把补丁补在每个破损点，而是模板归一。
 */
const ENTRY_GRID =
  // BUG-547：**恢复 7 列**（勾选 / 类型 / 名称 / 大小 / 日期 / 进度 / 状态）。
  //
  // 为什么恢复：BUG-530 把列压成 3 列、把日期与编入状态塞进 `title`，用户 2026-10-29
  // 的原话是「之前的几列和样式，现在有些列被删了，**我说的是文字状态标准化，
  // 当前是直接把内容删了**」——他要的是**状态词统一**，不是删列。hover 才看得见的信息
  // 等于没有信息。
  //
  // 列宽口径（沿用 BUG-492 的实测基线，BUG-575 按新读数形态重新核算）：
  //   类型 52px（「视频」两字 + 内边距）；大小 132px（最宽跨单位 `999.9 MB / 1.2 GB`
  //   17 字符等宽 ≈124px；同单位共享形态 `999.9 / 999.9 MB` 16 字符更窄）；
  //   日期 92px（`YYYY-MM-DD`）；进度 52px（条 w-9 + 表头「下载进度」四字 12px ≈48px
  //   —— 2026-10-29 复报：44px 装不下表头四字 ⇒ 标题折行，即「下载进度标题样式破坏」；
  //   52px + 表头 nowrap 双保险）；状态 104px（最长 6 词）。勾选 20px = `RowCheckbox` 的 h-5 w-5。
  'grid grid-cols-[20px_52px_minmax(0,1fr)_132px_92px_52px_104px] items-center gap-x-2'

/** 传输域的「类型」口径：只认**载荷形态**，不认剧集槽位（BUG-493，见行内注释）。 */
function kindKey(mediaType?: string | null): string {
  if (mediaType === 'photo') return 'media.kindPhoto'
  if (mediaType === 'video') return 'media.kindVideo'
  if (mediaType === 'audio') return 'media.kindAudio'
  if (mediaType === 'document') return 'media.kindFile'
  return 'download.ingest.unknownContent'
}

/**
 * 入库组明细**底部弹出 Sheet**（DLU-T01，2026-10-16 用户裁定「随 mock 测试那条，
 * 改用底部弹出」）。
 *
 * 形态与 `DownloadDetailSheet`（引擎下载行详情）统一：fixed 底部弹出 + 抓手 +
 * 遮罩/Esc 关闭 + max-h 滚动主体。原先的行内展开区废除 —— 行内展开会把
 * 窗口化列表（BUG-316 段②）的 estimate 打穿（展开行 432px 与折叠行 108px 混排
 * ⇒ 滚动跳动），Sheet 是 fixed 层不占列表流。
 *
 * 条目清单重排（DLU-T03）：裸技术词「有字节/无字节」并入状态徽标的自然语言
 * （「已入库」= 有字节且入库；「缺字节」= 无字节、可单独下载）—— 用户报「信息
 * 显示有问题」，重叠且难懂的两套字节/状态词是主因。
 *
 * ## 2026-10-19 用户裁定：BT 式选择，不要逐条按钮
 *
 * 原话「下载明细不需要按钮,只需要选择,只有选中的才下载(和 BT 下载一样)」。
 * 逐条「下载」按钮因此**整体移除**，改为：
 * - 每个**缺字节**条目一个复选框（已入库条目无字节需求，不参与选择）；
 * - 头部「全选」复选框（只覆盖可选项）；
 * - 底部一个批量动作「下载选中 N 项」——**只有勾选的条目才会下载**。
 *
 * 边界（不造假按钮）：整批在传时选择与批量动作一律禁用 —— 传输以整批任务为
 * 最小单位，条目级停止不存在（BUG-320 ③），此时勾选无法兑现。理由写在行内。
 *
 * 条目级「停止」刻意不提供（BUG-320 ③，头部注释保留于 IngestGroupRow）：
 * 传输的最小单位是任务不是消息，Sheet 内直说原因，不做假按钮。
 */
export function IngestDetailSheet({
  group,
  onDownloadSelected,
  onClose,
}: {
  group: IngestGroup
  /** 批量下载**勾选的**缺字节条目（BT 式选择，2026-10-19 用户裁定）。未勾选 = 不下载。 */
  onDownloadSelected?: (chatId: number, messageIds: number[]) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { latest, history } = group
  const [manifest, setManifest] = useState<GroupManifest | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /** 勾选的 messageId 集合（BT 式选择；只装**缺字节**条目）。Sheet 关闭即弃。 */
  const [selected, setSelected] = useState<Set<number>>(new Set())
  /** BUG-531：使用说明的展开态（带圈 ? 按钮控制；默认收起）。 */
  const [helpOpen, setHelpOpen] = useState(false)
  /**
   * BUG-921：明细里**恒在**的 TG 代理状态槽。真源是 `GET /api/tg/diag` 的 `proxy`
   * （orig-tg 客户端当前实际使用的代理），不是主 APP 的 `/api/config`。
   * 每个 Sheet 只拉一次（BUG-911 请求风暴教训）；失败不等于「没有代理」，
   * 显式给「未知（诊断不可用）」。
   */
  const [proxy, setProxy] = useState<{
    state: 'loading' | 'ok' | 'error'
    addr?: string | null
  }>({ state: 'loading' })
  useEffect(() => {
    let cancelled = false
    setProxy({ state: 'loading' })
    tgDiag()
      .then((d) => {
        if (!cancelled) setProxy({ state: 'ok', addr: d.proxy ?? null })
      })
      .catch(() => {
        if (!cancelled) setProxy({ state: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [latest.id])
  /**
   * BUG-948：代理状态槽只回答**布尔问题**（当前是否开启 / 正在使用代理）。
   *
   * 用户 2026-11-13 原话「下载的代理状态不需要详情，只需要知道当前是否开启了代理，
   * 使用代理」。旧实现在 `state === 'ok'` 时直出 `proxy.addr.trim()`
   * （如 `socks5://127.0.0.1:7897`），把配置详情塞进状态槽 —— 协议/主机/端口属于
   * BUG-920 任务行的 `proxyMode/proxySource/proxyEndpoint`，不是「状态」。
   * 诊断失败仍显式报「未知」，绝不读成「直连」（失败 ≠ 没有代理）。
   */
  const proxyText =
    proxy.state === 'error'
      ? t('download.slot.proxyUnknown')
      : proxy.state === 'loading'
        ? SLOT_UNKNOWN
        : proxy.addr?.trim()
          ? t('download.slot.proxyOn')
          : t('download.slot.proxyDirect')

  // Esc 关闭（与 DownloadDetailSheet 同款）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /**
   * 条目清单懒加载：Sheet 挂载即拉一次（每次打开明细都重新拉 —— 与旧「首次展开
   * 拉一次后复用」不同：Sheet 关闭后组件卸载，缓存随之失效；入库期间条目态会变，
   * 陈旧清单比多一次请求更糟）。不跟随轮询刷新（BUG-241：请求数随打开数线性增长）。
   */
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErr(null)
    setSelected(new Set()) // 新清单 ⇒ 旧勾选一律作废（条目集会变，陈旧勾选比没有更糟）
    getCacheTaskItems(latest.id)
      .then((m) => {
        if (cancelled) return
        setManifest(m)
        /*
         * 默认**全选缺字节条目**（2026-10-20 用户口径：「选中的=要下载的，
         * 入库=要下载的，实际：全部非选中」）。
         *
         * 缺字节 = 还没入库 = 要下载的，所以面板一打开就该是「全部选中 + 按钮可点」，
         * 用户只做减法（取消掉不想下的那几条）。旧实现给空集合 ⇒ 10 条全非选中、
         * 「下载选中」还灰着，等于告诉用户「没有要下载的」——与选择语义直接矛盾。
         *
         * BUG-933 解耦（2026-11-12 裁定）：**不再区分在传/闲置**，一律预选缺字节条目。
         * 旧逻辑在传时不预选（真实勾选集恒空、靠 `shownSelected` 假显示），导致
         * 「下载进行中无法勾选/取消勾选」——这正是用户报的缺陷。现在：
         *  - 在传批次也预选 ⇒ 勾选框事实勾着（BUG-574 的「会被下载」显示仍成立）；
         *  - 但 `selected` 是**真实**勾选集 ⇒ 用户可在下载进行中自由勾选/取消勾选；
         *  - 取消勾选只改 UI 选择，**不中止在途下载**（取消下载是另一模块，不在此列）；
         *  - 底部批量动作在在传时仍由 `isActive` 单独禁用（BUG-574「在传禁用批量」纪律保留，
         *    只是禁用判据从「selected 空」改为「isActive」，见底部栏）。
         * 条目级停止不存在、传输最小单位是任务这一事实未变（BUG-320 ③），所以
         * 在传时「下载选中」按钮仍禁用——但**勾选框本身不再被禁用**。
         */
        setSelected(
          new Set(m.entries.filter(isEntrySelectable).map((e) => e.messageId)),
        )
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [latest.id])

  const meta = cacheStatusMeta[latest.status] ?? {
    key: latest.status,
    variant: 'secondary' as const,
  }
  const isActive = isCacheActive(latest.status)
  /**
   * 顶部进度条（BUG-524 ③）：**字节优先**。
   * 条目数口径（`done/total`）只在条目边界跳一次 —— 一条 200MB 视频下 5 分钟，
   * 数字全程不动；字节心跳是条目内的连续读数（BUG-181/221），有它就用它。
   * 总量未知（服务端显式 `null`）时退回条目数，绝不拿 0 当分母假造百分比。
   *
   * BUG-947：与「全部下载」折叠行共用 `ingestProgressPct` **唯一真源**。此前两个面
   * 各写一遍百分比表达式（本 Sheet 读 `progressBytes`、行读 `itemBytes`），叠加行侧
   * `??`/`?:` 优先级陷阱，同一任务出现「明细快完成、列表条一小截」。
   * 速度 / ETA 仍用原始 `latest.progressBytes` 差分（那是另一维度，不并入百分比函数）。
   */
  const progress = ingestProgressPct(latest)
  const byteReading = ingestByteReading(latest)

  /**
   * 速度 / ETA（BUG-524 ⑤）。
   *
   * 数据源只有**瞬时字节读数**（`progressBytes` + `progressAt`），没有现成的 `speed` 字段，
   * 所以速度只能由**两次采样的差分**得出：`Δbytes / Δt`。采样点是本组件每次拿到新
   * `progressAt` 的那一帧（父层轮询驱动重渲染）。
   *
   * 三条纪律（宁缺不假）：
   *   ① 读数倒退（换了下一条）⇒ 丢弃这次差分，不出现负速度；
   *   ② 采样过期（`progressAt` 距今 > 15s，说明已停滞）⇒ 不显示速度，
   *      而不是把「刚才那一下」当现在的速度；
   *   ③ 总量未知 ⇒ ETA 不猜（`formatEta` 对 ≤0/NaN 给「—」）。
   */
  const speedSampleRef = useRef<{ bytes: number; at: number } | null>(null)
  const [speedBps, setSpeedBps] = useState(0)
  useEffect(() => {
    const bytes = latest.progressBytes
    const at = latest.progressAt
    if (!isActive || typeof bytes !== 'number' || typeof at !== 'number') {
      speedSampleRef.current = null
      setSpeedBps(0)
      return
    }
    const prev = speedSampleRef.current
    speedSampleRef.current = { bytes, at }
    if (!prev || at <= prev.at) return
    const dtSec = (at - prev.at) / 1000
    const dBytes = bytes - prev.bytes
    if (dtSec <= 0 || dBytes <= 0) return
    setSpeedBps(dBytes / dtSec)
  }, [latest.progressBytes, latest.progressAt, isActive])

  const speedFresh =
    typeof latest.progressAt === 'number' && Date.now() - latest.progressAt < 15_000
  // BUG-776：停滞时长（给「已停滞 mm:ss」标注用；0 = 没有可判定的依据）。
  const stallSecs =
    typeof latest.progressAt === 'number' && !speedFresh
      ? Math.max(0, (Date.now() - latest.progressAt) / 1000)
      : 0
  const liveSpeed = isActive && speedFresh ? speedBps : 0
  const etaSec =
    liveSpeed > 0 &&
    typeof latest.progressBytes === 'number' &&
    typeof latest.progressBytesTotal === 'number' &&
    latest.progressBytesTotal > latest.progressBytes
      ? (latest.progressBytesTotal - latest.progressBytes) / liveSpeed
      : 0

  /**
   * 可选集合 = 未入库条目（缺字节，或 BUG-049 例外下「有字节但未入库」的照片，
   * 见 `isEntrySelectable`）。已入库的没有下载需求，不参与选择。
   *
   * 提到渲染之外算，是为了让「全选 / 半选」的状态只算一次 —— 原来两个状态算在
   * JSX 的 IIFE 里，`<input>` 只能表达 checked，没有 indeterminate，于是
   * **部分选中时全选框与「一条没选」长得一模一样**（用户 2026-10-20 报
   * 「全选和选中偏离」）。半选必须看得见，否则「全选」是个说谎的开关。
   */
  const selectableIds = manifest
    ? manifest.entries.filter(isEntrySelectable).map((e) => e.messageId)
    : []
  /**
   * 全选框的状态口径（2026-10-29 复报，用户原话「当前状态应该是全选，如果有未选择
   * 是半选，这些都是基础逻辑」）：**对齐复选框列的可见状态** —— 列内已下载行渲染
   * 绿 √（`downloaded`，同样「看着是勾上」），全选框若只数 selection，就会出现
   * 「整列都是 √、全选框却是空框」的自相矛盾。因此：
   *   - 勾满 = 列内**全部条目**被标记（选中 ∪ 已下载）；
   *   - 半选 = 有标记但未全覆盖；
   *   - 空框 = 一个标记都没有。
   * 点击语义不变：仍只翻转**可选项**（已下载的没有下载需求，不可勾掉）。
   *
   * BUG-574：整批在传时，任务清单里的全部缺字节条目都**必然会被下载**（任务 items
   * 就是这份清单，批次由先前的勾选产生）——「会被下载」是事实，计入标记；
   * 否则全选框空着、行也没勾，而字节在走，三处互相拆台。
   */
  const markedCount = manifest
    ? manifest.entries.filter((e) => e.hasBytes || isActive || selected.has(e.messageId)).length
    : 0
  const allChecked =
    manifest != null && manifest.entries.length > 0 && markedCount === manifest.entries.length
  const someChecked = markedCount > 0 && !allChecked

  /**
   * 「条数」唯一真源（BUG-524 ④ + BUG-793）：走 `ingestEntryCounts`，与折叠行
   * `IngestGroupRow` **同一个函数**。
   *
   * BUG-793：此前本 Sheet 用 `manifest.entries.hasBytes`（字节事实）报「已下载 8」，
   * 折叠行却用 `latest.done/total`（本批次任务计数）报「0/9」—— 两个维度都叫
   * 「条数」，界面把它们读成同一个数。现在完成数只在拿到逐条清单时输出，
   * 没有清单就只报总数，**不许拿任务计数冒充完成数**。
   */
  const counts = ingestEntryCounts(latest, manifest)

  /**
   * 任务级 `itemBytes` 的**归属者**（「逐条下载进度」用它，见行内注释）：
   * worker 单飞 ⇒ 在传条目**至多一条**；唯一 ⇒ 其 messageId，否则 null（不猜）。
   */
  const soleInFlightId = (() => {
    if (!isActive || !manifest) return null
    // BUG-946：daemon 权威在传标记 `currentId` 为首选（续跑起点也准确），命中即归属；
    // 缺失 / 不命中时回退到条目 `startedAt` 单条推断（保留「多条标记不猜」的宁缺不假纪律）。
    if (typeof latest.currentId === 'number') {
      const hit = manifest.entries.find((x) => x.messageId === latest.currentId)
      if (hit) return hit.messageId
    }
    const flying = manifest.entries.filter((x) => x.startedAt != null)
    return flying.length === 1 ? flying[0].messageId : null
  })()

  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allChecked) {
        for (const id of selectableIds) next.delete(id)
      } else {
        for (const id of selectableIds) next.add(id)
      }
      return next
    })
  }
  const toggleOne = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center"
      onClick={(e) => e.stopPropagation()}
      data-testid="ingest-detail-sheet"
    >
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 flex max-h-[86vh] w-full flex-col overflow-hidden rounded-t-2xl border border-border-subtle bg-surface shadow-2xl">
        {/*
          表头：**标题必须是第一个元素**（BUG-374，用户第四次提出「标题不在第一行」）。
          原先抓手 `⠿` **单独占一行**排在标题上方，把标题挤到第二行；底部弹出的形态
          由 `rounded-t-2xl` + 遮罩已经足够表达，抓手是纯装饰且妨碍标题归位，故删除。
          标题行 `pb-2` → `py-3`：删掉抓手行后标题行需要上边距，取值与引擎侧表头
          `py-3` 一致（两个 Sheet 表头内边距同值）。
        */}
        <div className="flex items-center gap-2 px-4 py-3">
          <p
            className="min-w-0 flex-1 truncate text-sm font-semibold text-fg-strong"
            title={latest.title || latest.itemKey}
          >
            {ingestDisplayName(latest)}
          </p>
          <Badge variant={meta.variant} className="text-[12px]">{t(meta.key)}</Badge>
          <button
            onClick={onClose}
            /* 关闭是唯一出口，命中区必须够大（原 px-2 py-1 ≈ 24×24px，13px 的 ✕ 太难点） */
            className="ml-1 rounded-md px-2.5 py-1.5 text-base leading-none text-muted hover:bg-border-subtle hover:text-fg-strong"
            title={t('download.detail.close')}
            aria-label={t('download.ingest.closeAria')}
            data-testid="ingest-detail-sheet-close"
          >
            ✕
          </button>
        </div>

        {/* 元信息行 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-2 text-xs text-muted">
          {/* BUG-793：条数走 `ingestEntryCounts` 唯一真源。没有逐条清单时只报总数，
              不再退回 `latest.done / latest.total`（那是任务计数，不是「已下载几条」）。 */}
          <span className="font-mono text-fg-mid" data-testid="ingest-sheet-count">
            {counts.done === null
              ? t('download.ingest.countTotal', { total: counts.total })
              : t('download.ingest.countSummary', {
                  total: counts.total,
                  done: counts.done,
                  pending: counts.pending,
                })}
          </span>
          {byteReading?.total != null && (
            <span className="font-mono text-accent">
              {/* BUG-575 / BUG-947：共享单位紧凑形态（`165.3 / 296.6 MB`），与折叠行同一读数契约 */}
              {formatBytesPair(byteReading.bytes, byteReading.total)}
            </span>
          )}
          {byteReading != null && byteReading.total == null && (
            <span className="font-mono text-accent">
              {/* BUG-221：总量未知只报已接收字节，不拿 0 当分母 */}
              {t('download.ingest.bytesReceived', { size: formatBytes(byteReading.bytes) })}
            </span>
          )}
          {/* BUG-922 强制标准：速度 / 剩余 / 代理三个值槽**恒在**（标题 + 内容）。
              旧实现 `{isActive && …}` 在不下载时把字段整块删掉，用户既看不到标题
              也看不到值区 —— 见 `docs/standards/value-slot-standard.md`。
              槽里永远只有一个可读状态：真值 / 原因 / `—`，绝不把两个状态拼在一起
              （BUG-524 ⑤ 的「-排队中」），也绝不拿 0 冒充读数。 */}
          <ValueSlot
            label={t('download.slot.speed')}
            testId="ingest-sheet-speed"
            value={
              !isActive
                ? SLOT_UNKNOWN
                : liveSpeed > 0
                  ? formatSpeed(liveSpeed)
                  : latest.status === 'queued'
                    ? t('download.ingest.speedStaleQueued')
                    : stallSecs > 0
                      ? t('download.ingest.speedStall', {
                          m: Math.floor(stallSecs / 60),
                          s: Math.floor(stallSecs % 60),
                        })
                      : t('download.ingest.speedStaleWaiting')
            }
            tone={isActive && liveSpeed > 0 ? 'accent' : 'muted'}
          />
          <ValueSlot
            label={t('download.slot.eta')}
            testId="ingest-sheet-eta"
            value={isActive ? formatEta(etaSec) : SLOT_UNKNOWN}
          />
          <ValueSlot
            label={t('download.slot.proxy')}
            testId="ingest-sheet-proxy"
            value={proxyText}
            title={t('download.slot.proxy') + ' · GET /api/tg/diag'}
          />
          <span className="font-mono">{formatStamp(latest.updatedAt)}</span>
          {latest.error && (
            <span className="truncate text-danger" title={latest.error}>
              {latest.error}
            </span>
          )}
        </div>

        {/* 进度条 */}
        <div className="px-4 pb-3">
          <div className="h-2 w-full overflow-hidden rounded-full bg-border-subtle">
            <div
              className="h-full rounded-full bg-accent transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>

        {/* 主体（滚动）：条目清单 + 历史批次 */}
        <div className="min-h-0 flex-1 space-y-4 overflow-auto border-t border-border-subtle px-4 py-3">
          <div>
            {loading && <p className="text-[12px] text-muted">{t('download.list.loading')}</p>}
            {err && <p className="text-[12px] text-danger">{err}</p>}
            {!loading && !err && !manifest && (
              <p className="text-[12px] text-muted">{t('download.ingest.noDetail')}</p>
            )}
            {manifest && (
              <>
                {/*
                  BUG-531：使用说明（idleNote/activeNote）**不再常驻正文** —— 它是「怎么用」，
                  不是「现在是什么」，占着清单首屏最贵的位置、每次打开都念一遍。
                  现在收进区块标题行右端的**带圈 ?** 按钮，默认收起、点击展开。

                  带圈 ? 属 `buttons.md` §3 的**纯图标例外**：空间受限（标题行右端）、
                  语义无歧义（问号 = 帮助）、有 `aria-label` 与 `aria-expanded`，
                  testid `ingest-sheet-help` 供探针断言。
                */}
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <div
                    className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12px] text-muted"
                    data-testid="ingest-sheet-entry-counts"
                  >
                    <span className="font-medium text-fg-strong">
                      {t('download.ingest.entryDetail')}
                    </span>
                    {latest.manifest ? (
                      <>
                        {/* BUG-524 ④：这是**编入**状态，不是条数 —— 明写标签，避免与上方
                            「总/已下/待下」被读成同一个数字的两种说法。 */}
                        <span>·</span>
                        <span>
                          {t('download.ingest.entry.slotted')} {latest.manifest.slotted} ·{' '}
                          {t('download.ingest.entry.registeredUnslotted')}{' '}
                          {latest.manifest.registeredUnslotted} ·{' '}
                          {t('download.ingest.entry.missing')} {latest.manifest.missing}
                        </span>
                      </>
                    ) : null}
                  </div>
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setHelpOpen((v) => !v)}
                      /* 带圈 ? 标准形态（2026-10-29 用户裁定「带圈?不需要边框」）：
                         圆形命中区 + hover 底色，**无边框** —— 规则已写入
                         `docs/standards/buttons.md` §3（纯图标例外同段）。 */
                      className="flex h-5 w-5 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg-mid"
                      title={t('download.ingest.helpAria')}
                      aria-label={t('download.ingest.helpAria')}
                      aria-expanded={helpOpen}
                      data-testid="ingest-sheet-help"
                    >
                      <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    {helpOpen ? (
                      <div
                        className="absolute right-0 top-full z-20 mt-1 w-72 rounded-md border border-border-subtle bg-surface p-2.5 text-[12px] leading-relaxed text-muted shadow-lg"
                        data-testid="ingest-sheet-help-panel"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        {isActive
                          ? t('download.ingest.activeNote')
                          : t('download.ingest.idleNote')}
                      </div>
                    ) : null}
                  </div>
                </div>
                {/*
                  表头 = 列模板的第一行（BUG-492 ①④）：与每个条目行共用 `ENTRY_GRID`
                  同一份轨道 ⇒ 头与行、行与行天然对齐。
                  「全选」落在**勾选列的表头槽**里（2026-10-20 用户报「全选和选中偏离」：
                  它曾被 flex-1 的标题挤到 x=1387，而每行复选框在 x≈16 —— 相隔 1371px）。
                  BUG-530：列收敛为**三列**（文件名称 / 大小 / 进度），对齐用户给的迅雷 BT 明细。
                  类型不再是独立列（降为文件名前的图标），日期与编入状态退出列（见行内注释）。
                */}
                <div
                  className={`${ENTRY_GRID} mb-1 border-b border-border-subtle px-1 pb-1.5 text-[12px] font-semibold text-muted`}
                  data-testid="ingest-sheet-entry-header"
                >
                  <label
                    className="flex cursor-pointer items-center"
                    title={
                      isActive
                        ? t('download.ingest.selectAllDisabled')
                        : selectableIds.length === 0
                          ? t('download.ingest.selectAllNone')
                          : t('download.ingest.selectAllToggle')
                    }
                    data-testid="ingest-sheet-select-all"
                  >
                    {/* BUG-524 ①：原生 `<input>` 只有勾/不勾（+ DOM 的 indeterminate），
                        未选态=浏览器浅灰方块，与「已下载/禁用」不可区分。改用全仓唯一
                        选择框形态 `RowCheckbox`（BUG-393/518），半选走 `indeterminate`
                        prop —— 部分选中时既不是全选也不是全不选。 */}
                    <RowCheckbox
                      checked={allChecked}
                      indeterminate={someChecked && !allChecked}
                      disabled={isActive || selectableIds.length === 0}
                      onChange={toggleAll}
                      testId="ingest-sheet-select-all-box"
                      ariaLabel={t('download.ingest.selectAllToggle')}
                    />
                  </label>
                  <span data-testid="ingest-sheet-col-kind">{t('download.ingest.colKind')}</span>
                  <span data-testid="ingest-sheet-col-name">{t('download.ingest.colName')}</span>
                  <span className="text-right" data-testid="ingest-sheet-col-size">
                    {t('download.ingest.colSize')}
                  </span>
                  <span data-testid="ingest-sheet-col-date">{t('download.ingest.colDate')}</span>
                  <span data-testid="ingest-sheet-col-progress" className="whitespace-nowrap">
                    {t('download.ingest.colProgress')}
                  </span>
                  <span data-testid="ingest-sheet-col-state">{t('download.ingest.colState')}</span>
                </div>
                <ul className="space-y-0.5" data-testid="ingest-sheet-entries">
                  {manifest.entries.map((e) => {
                    /**
                     * BUG-493：左列只认**载荷类型**，绝不拼 `S{季}E{集}`。
                     *
                     * 缓存/入库是**传输域**的事 —— 它搬运字节，不知道、也不被允许
                     * 知道这批字节将来被编成第几季第几集（那是组织域的职责）。旧实现
                     * 读清单里的 `season/episodeNo` 拼出 `S1E14` 顶在最左列，等于让
                     * 下载弹窗替剧集管理说话：用户读到「S1E1」会以为下载在理解剧集，
                     * 而下载根本**没有、也不该有**这回事。
                     *
                     * 防护是结构性的（让错误状态不可表达）：`ManifestEntry` 类型里已无
                     * `season`/`episodeNo` 两个字段 —— 取不到就渲不出来。
                     */
                    const kindLabel = t(kindKey(e.mediaType))
                    const title = e.caption ?? e.fileName ?? undefined
                  const dateText =
                    typeof e.msgDate === 'number' && e.msgDate > 0
                      ? (() => {
                          const d = new Date(e.msgDate * 1000)
                          const p = (n: number) => String(n).padStart(2, '0')
                          return `${p(d.getMonth() + 1)}/${p(d.getDate())}`
                        })()
                      : '—'
                  // BUG-946：在途标记以 daemon `currentId` 为权威补充（续跑起点
                  // `startedAt` 可能过期），命中本行 messageId 即判在途，与状态词 /
                  // 进度动画 / `data-inflight` 一致，消除与 daemon 的状态矛盾。
                  const inFlight = e.startedAt != null || latest.currentId === e.messageId
                  const accumSec =
                    typeof e.accumMs === 'number' ? Math.round(e.accumMs / 1000) : 0
                  /**
                   * BUG-547：编入状态（已入位 / 已登记未入位 / 缺字节）**不是下载状态**，
                   * 不再与「已完成 / 未开始 / 不下载」并排（BUG-493 同一纪律：组织域的事
                   * 不冒充下载状态）。BUG-530 曾把它降为行 `title`，但 `title` 里的信息
                   * hover 才看得见 ⇒ 等于没有；现在彻底不进这一行 —— 编入归属由媒体库
                   * 的剧集详情回答，那里才是它的家。
                   */
                  // BUG-368：图片即使已有本地字节也允许选中；判据唯一真源
                  // isEntrySelectable（按 kind 分支）。FileListView 选择面同样必须调用它。
                  const downloadable = isEntrySelectable(e)
                  const isSelected = selected.has(e.messageId)
                  /**
                   * BUG-574 / BUG-933 分工：
                   *  - `shownSelected = isActive || isSelected` 只服务于**状态词**分支
                   *    （下方 line 707）：在传批次里尚未起飞的条目，事实是「会被下载」，
                   *    因此状态词不能落到「不下载」——用 `isActive` 兜底。
                   *  - 勾选框 / 行高亮 / `data-selected` 走 `uiSelected = isSelected`
                   *    （BUG-933 解耦）：这是用户**真实**的、可改的勾选集，下载进行中
                   *    也能勾/取消，且取消只改 UI 选择、不碰在途下载。
                   */
                  const shownSelected = isActive || isSelected
                  const uiSelected = isSelected
                  /**
                   * 逐条下载进度（BUG-492 ②）：三分支**各自如实**，没有读数就留空槽，
                   * 绝不拿 0 当分母假造百分比。
                   *
                   * 读数来源：任务行的 `itemBytes/itemBytesTotal`（引擎 `task_with_progress`
                   * 只给 `status == running` 的任务）。它是**条目内**字节，不是全批字节。
                   *
                   * 归属判据（关键点）：worker **单飞**（`claim_cache_worker` 只有一个名额），
                   * 所以整批在传时，正在传的条目**至多一条**。只有当清单里确有且仅有一条
                   * `startedAt != null` 时，任务级字节才**确定属于它**，此时才落到那一行；
                   * 出现多条标记（崩在途会留下未清理的 marker，引擎注释已承认）时不猜、
                   * 一律留空 —— 宁缺不假。
                   */
                  const bytesDone = soleInFlightId === e.messageId ? latest.itemBytes : undefined
                  const bytesTotal =
                    soleInFlightId === e.messageId ? latest.itemBytesTotal : undefined
                  const hasProgress =
                    typeof bytesDone === 'number' && typeof bytesTotal === 'number' && bytesTotal > 0
                  /**
                   * 行级进度（BUG-524 ③）：「进度全显示」——**每一行都有进度槽**，
                   * 不再只有唯一 in-flight 那行有。三态各自如实：
                   *   - 已下载（`hasBytes`）⇒ 100%（绿条灌满）；
                   *   - 在传且读数齐 ⇒ 真实百分比；
                   *   - 未开始 / 在传但读数缺失 ⇒ 0%（空槽），不假造百分比。
                   */
                  const rowPct = e.hasBytes ? 100 : hasProgress ? Math.min(100, (bytesDone / bytesTotal) * 100) : 0
                  /**
                   * 行级「已下载 / 总大小」—— 唯一真源 `docs/standards/value-slot-standard.md §4`。
                   *
                   * BUG-917 实证：真实清单 `/api/tg/cache/tasks/263/items` 里 `photo` 条目
                   * **没有 `size` 字段**；任务级 `itemBytes` 只属于唯一 in-flight 条目。
                   * 旧实现把这两类「没有读数」都写成 `0 B / 总大小`，是把缺失测量
                   * 冒充成「下载了 0 字节」，用户看到的就是「下载大小永远是 0」。
                   * 现在：
                   *   - 已完成且有大小 ⇒ 单值（`X / X` 重复形式仍禁止）；
                   *   - 在传且有本行读数 ⇒ `已下 / 共` 紧凑形态；
                   *   - 其余 ⇒ `— / 总大小` 或 `— / 未知`（分母未知也显式写出来）。
                   */
                  const fileSize =
                    typeof e.size === 'number' && e.size > 0 ? e.size : undefined
                  const rowTotalBytes = hasProgress ? bytesTotal : fileSize
                  const totalText =
                    rowTotalBytes != null
                      ? formatBytes(rowTotalBytes)
                      : t('download.slot.unknownTotal')
                  const sizeText = e.hasBytes
                    ? fileSize != null
                      ? formatBytes(fileSize)
                      : `${SLOT_UNKNOWN} / ${totalText}`
                    : hasProgress
                      ? /* BUG-575：共享单位紧凑形态，用户裁定双单位形态「间隔太大」 */
                        formatBytesPair(bytesDone!, bytesTotal!)
                      : `${SLOT_UNKNOWN} / ${totalText}`
                  /**
                   * BUG-530：**标准状态词**（唯一真源 `docs/standards/download-status.md`）。
                   *
                   * 判据顺序 = 「事实优先于意图」（BUG-574 重排：在传事实先于勾选——
                   * 旧顺序把 `!isSelected → 不下载` 排在 `inFlight → 进行中` 前面，而
                   * 在传时勾选集刻意为空 ⇒ 正在下载的条目显示「不下载」+ 进度条在走，
                   * 同一行自相矛盾）：
                   *   ① 已有字节 ⇒ 已完成（与是否勾选无关，字节是事实）；
                   *   ② 在传 ⇒ 进行中（带百分比；事实先于选择）；
                   *   ③ 未勾选 ⇒ 不下载（用户的选择，仅闲置批次有意义——在传批次
                   *     全部条目都必然会被下载，见 `shownSelected`）；
                   *   ④ 整批失败/取消 ⇒ 失败/已取消（条目级没有独立失败态，如实借批次态）；
                   *   ⑤ 其余 ⇒ 未开始。
                   */
                  const stdStatus: { key: string; label: string; tone: string } = e.hasBytes
                    ? { key: 'done', label: t('download.status.done'), tone: 'text-success' }
                    : inFlight
                      ? {
                          key: 'running',
                          label: t('download.status.running'),
                          tone: 'text-accent',
                        }
                      : !shownSelected
                        ? { key: 'skipped', label: t('download.status.skipped'), tone: 'text-muted' }
                        : latest.status === 'failed'
                          ? { key: 'failed', label: t('download.status.failed'), tone: 'text-danger' }
                          : latest.status === 'cancelled'
                            ? {
                                key: 'cancelled',
                                label: t('download.status.cancelled'),
                                tone: 'text-muted',
                              }
                            : {
                                key: 'pending',
                                label: t('download.status.pending'),
                                tone: 'text-muted',
                              }
                  return (
                    <li
                      key={e.messageId}
                      /*
                       * 整行可点选（2026-10-20 用户报「按钮完全无法找到」）：
                       * 原来唯一能选的只有那个 12×12px 的复选框 —— 鼠标要精确命中
                       * 一个小方块，实际等于「没有可点的东西」。现在整行都是命中区
                       * （≥36px 高），复选框只作状态指示。
                       * 不可下载的行（已入库）不给指针、不响应点击 —— 点它没有任何
                       * 可兑现的动作，做出来就是死按钮。
                       */
                      onClick={downloadable ? () => toggleOne(e.messageId) : undefined}
                      className={[
                        `${ENTRY_GRID} rounded-md px-1 py-1.5 text-[13px]`,
                        downloadable
                          ? 'cursor-pointer select-none hover:bg-border-subtle/50'
                          : '',
                        // BUG-919（用户 2026-11-11：「绿框非常丑、非常难看」）：
                        // 选中态不再是 accent 绿框。BUG-346 要求的「有边界」保留，
                        // 但颜色改中性 —— `bg-surface-2` + 中性描边；绿只留给
                        // 传输进度条与选中复选框。见 `value-slot-standard.md §5`。
                        // BUG-933：高亮跟**真实**勾选集走（uiSelected），不再被 isActive 强制
                        // —— 在传批次里用户取消勾选时高亮同步消失，且不影响在途下载。
                        uiSelected ? 'bg-surface-2 ring-1 ring-border-subtle' : '',
                      ].join(' ')}
                      title={
                        // BUG-547：状态词与日期**已各有独立列**，不再重复塞进 title
                        // （同一属性出现两次正是 BUG-533 判定的「展示内容重复」）。
                        // 这里只留「点一下会发生什么」。BUG-933：下载进行中也能点
                        // （取消勾选只改选择、不中止在途下载），故去掉 `!isActive`。
                        downloadable
                          ? isSelected
                            ? t('download.ingest.clickToDeselect')
                            : t('download.ingest.clickToSelect')
                          : !downloadable
                            ? t('download.ingest.rowNotDownloadable')
                            : undefined
                      }
                      data-testid="ingest-sheet-entry"
                      data-message-id={e.messageId}
                      data-state={e.state}
                      data-bytes={e.hasBytes ? '1' : '0'}
                      data-inflight={inFlight ? '1' : '0'}
                      data-selected={uiSelected ? '1' : '0'}
                    >
                      {/*
                        勾选槽**恒占位**（BUG-492 ③）：不可选的行也渲染同一个 20px
                        的禁用框 —— 旧实现用 `{downloadable && (<input/>)}` 整块不渲染，
                        于是「已入库行」比「可选行」少一个节点，后面整排左移，这正是
                        「取消勾选 / 不同状态 ⇒ 文件名列漂移」的真机制。
                        顺带用 disabled 讲清「这条为什么不能选」（已入库 = 无下载需求）。

                        BUG-524 ①：原生 `<input>` 只有勾/不勾两态，未选态=浏览器浅灰方块，
                        与「已下载/禁用」不可区分 —— 换成全仓唯一的 4 态 `RowCheckbox`
                        （`checked` 与 `downloaded` 正交，BUG-393/518 契约）。
                      */}
                      <RowCheckbox
                        checked={uiSelected}
                        downloaded={e.hasBytes}
                        disabled={!downloadable}
                        onChange={() => toggleOne(e.messageId)}
                        testId="ingest-sheet-entry-checkbox"
                        ariaLabel={t('download.ingest.selectEntry', { label: kindLabel })}
                      />
                      {/*
                        BUG-530：**文件名称**一列 = 类型图标 + 名称（对齐参考形态）。
                        类型不再是独立列：它是**载荷形态**的提示，做成图标放在名字前面，
                        比单开一列 52px 的文字（「视频」）省地方、也更好扫。
                        `data-testid="ingest-sheet-entry-kind"` 迁到图标上（探针锚不变）。
                      */}
                      {/* BUG-547：类型回到**独立列**（BUG-530 曾降为图标塞进名称前）。
                          用户要的是状态词标准化，不是删列；类型文字比 20px 图标更好扫。 */}
                      <span
                        className="truncate text-muted"
                        title={kindLabel}
                        data-testid="ingest-sheet-entry-kind"
                      >
                        {kindLabel}
                      </span>
                      <span
                        className="min-w-0 truncate font-medium text-fg-strong"
                        title={title}
                        data-testid="ingest-sheet-entry-title"
                      >
                        {/* 没有 caption / fileName 时退回 messageId —— 它是唯一锚点。 */}
                        {title ?? `#${e.messageId}`}
                      </span>
                      {/* BUG-524 ②：行级「已下载 / 总大小」（完成行只给文件大小）。 */}
                      <span
                        className="truncate text-right font-mono text-fg-mid"
                        title={sizeText}
                        data-testid="ingest-sheet-entry-size"
                      >
                        {sizeText}
                      </span>
                      {/*
                        BUG-530：**进度列同时承载状态**（参考形态的做法：未勾选 ⇒「不下载」）。
                        状态词只允许标准集（`docs/standards/download-status.md`）：
                        已完成 / 进行中 / 未开始 / 失败 / 已取消 / 不下载。
                        不再出现「已入位 / 已登记未入位 / 缺字节」这类**编入**词 ——
                        那是组织域的事，不该冒充下载状态（BUG-493 同一纪律）。
                        绿条 `tone="success"`（`download-row.md` §2）；累计耗时退到 `title`。
                      */}
                      {/* BUG-547：日期回到独立列（BUG-530 曾收进 title）。 */}
                      <span
                        className="truncate font-mono text-muted"
                        title={dateText}
                        data-testid="ingest-sheet-entry-date"
                      >
                        {dateText}
                      </span>
                      {/* BUG-547：进度列**只画条**；状态词归状态列（一列不干两件事）。
                          BUG-524 ③ 复报（2026-10-29 用户裁定，推翻「完成行不画条」）：
                          「进度条没有显示——之前是被合并的条件，不符合当前需求」+ 前一轮
                          「下面进度完成用绿条吧」⇒ **每行恒画条**：完成行 = 满绿条
                          （rowPct=100、不动画），进行中 = 真实百分比，未开始 = 空槽。 */}
                      <span
                        className="flex items-center"
                        data-testid="ingest-sheet-entry-progress"
                        data-pct={Math.round(rowPct)}
                        data-status={stdStatus.key}
                        title={accumSec > 0 ? t('tg.manifestAccum', { s: accumSec }) : undefined}
                      >
                        <Progress
                          value={rowPct}
                          tone="success"
                          animated={inFlight && !e.hasBytes}
                          className="w-9 shrink-0"
                          smoothMs={600}
                        />
                      </span>
                      {/* BUG-547：状态列 = 标准 6 词之一（唯一真源 `download-status.md`），
                          不带百分比（进度已在条上，`data-pct` 供探针断言）。 */}
                      <span
                        className={`truncate text-[11px] ${stdStatus.tone}`}
                        data-testid="ingest-sheet-entry-state"
                      >
                        {stdStatus.label}
                      </span>
                    </li>
                  )
                })}
              </ul>
              </>
            )}
          </div>

          {history.length > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-fg-strong">
                {t('download.ingest.historyBatches', { n: history.length })}
              </p>
              <ul className="space-y-1" data-testid="ingest-sheet-history">
                {history.map((h) => (
                  <li
                    key={h.id}
                    className="flex items-center gap-3 text-[12px] text-muted"
                    data-testid="ingest-sheet-history-item"
                    data-status={h.status}
                  >
                    <span className="w-16 shrink-0 font-mono">#{h.id}</span>
                    <span>{t(cacheStatusMeta[h.status]?.key ?? h.status)}</span>
                    <span className="font-mono">{formatStamp(h.updatedAt)}</span>
                    {h.error && (
                      <span className="truncate text-danger" title={h.error}>
                        {h.error}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/*
          底部批量动作（BT 式选择的落点）：只有勾选的缺字节条目会被下载。
          宿主未接线 ⇒ 不渲染（组件不自造跳转/不自造动作，BUG-324 纪律）。

          2026-10-20 用户报「按钮完全无法找到」：实测原按钮 68×29px、11px 白字，
          挤在 1440 宽窗口的最右下角，未选中时还是 disabled+opacity-40 —— 看着像装饰。
          现在：13px 字号 + px-4 py-2（实测高度 ≥36px）+ 左侧把「已选 N 项」提到
          13px 并加粗，按钮文案永远带数量；未选中时按钮不消失（消失才是真的找不到），
          而是保持可见 + disabled + 文案直说「先选条目」。
        */}
        {onDownloadSelected && manifest && (
          <div
            className="flex shrink-0 items-center gap-3 border-t border-border-subtle px-4 py-3"
            data-testid="ingest-sheet-bulk-bar"
          >
            <span className="min-w-0 flex-1 text-[13px] text-muted">
              {isActive ? (
                /*
                 * BUG-574：在传时行全部显示为勾着（有效选中=事实），左文案若再说
                 * 「尚未选择条目」就是同一张卡内自相矛盾。直说在传、选择不可用。
                 */
                t('download.ingest.bulkActiveHint')
              ) : selected.size > 0 ? (
                <>
                  <span className="font-mono font-semibold text-fg-strong">
                    {selected.size}
                  </span>
                  {t('download.ingest.selectedSuffix', { total: selectableIds.length })}
                </>
              ) : (
                t('download.ingest.noneSelected')
              )}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-md bg-accent px-4 py-2 text-[13px] font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-40"
              disabled={isActive || selected.size === 0}
              title={
                isActive
                  ? t('download.ingest.bulkActiveHint')
                  : selected.size === 0
                    ? t('download.ingest.selectFirstHint')
                    : t('download.ingest.downloadSelectedN', { n: selected.size })
              }
              data-testid="ingest-sheet-download-selected"
              onClick={() => {
                if (selected.size === 0 || isActive) return
                onDownloadSelected(manifest.chatId, [...selected])
                /*
                 * BUG-962（用户 2026-11-13）：**不再清空选择**。
                 * 旧实现在点击「下载选中」后立即 `setSelected(new Set())`，
                 * 用户刚勾选的一批条目瞬间消失，无法核对「刚对哪些条目发起了下载」、
                 * 也无法对剩余/重试项继续操作。选择是用户的临时上下文，下载动作不应销毁它。
                 * 保留选择：勾选框仍反映用户意图，按钮是否可点由 `selected.size` 决定。
                 */
              }}
            >
              {selected.size > 0 ? t('download.ingest.downloadSelectedN', { n: selected.size }) : t('download.ingest.downloadSelected')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
