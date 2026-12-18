import { type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Link2 } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { cn } from '../../lib/utils'
import { fmtDuration, fmtSize, fmtTime } from '../../lib/tgmedia'
import { TgThumb } from './TgThumb'
import { TgWatermarkProbe } from './TgWatermarkProbe'
import { TG_CARD_SPEC, TgCardOpenInAppButton, TgCardReingestButton } from './TgCardSpec'
import {
  tgCardShell,
  TgMetaLine,
  TG_META_LINE_CLASS,
  TgTagChips,
  TgAlbumChip,
  TG_ALBUM_CHIP_CLASS,
  tagsOf,
  type TgCardTone,
  type TgCardView,
  type TgMetaField,
} from './TgCard'

/**
 * ★ BUG-1003 终局（用户 2026-11-15 第三次裁定）：**TG 内容卡片的唯一模板**。
 *
 * 此前「筛选 / 频道 / 卡片 / 链接卡片」是两套独立渲染系统，用户实测的差异：
 *   ① 一个有展开详情，一个没有（链接卡只有 line-clamp-3 截断正文）；
 *   ② 一个走 APP 内定位，一个带被禁止的网页外跳（`<a target="_blank">` 打开 t.me）；
 *   ③ 布局 / 展示 / 内容标准完全不一样（结构化 meta 行 vs 链接头 + 截断正文）。
 *
 * 本文件把「折叠行 + 展开详情 + 动作区」收成**一份**组件，两面（入库面 TgHitUnit、
 * 浏览面内嵌的链接卡 LinkEmbeds）都只吃 `TgCardView` 这一个模型：
 *   - 外壳 `tgCardShell`、缩略图 `TgThumb`、标题、标签 `TgTagChips`、
 *     相册 `TgAlbumChip`、meta `TgMetaLine` 全部同源；
 *   - 展开是模板固有能力（不是某一面独有）；
 *   - 跳转唯一出口 = `onOpenContent`（APP 内定位），模板内**不存在**网页外跳。
 *
 * `tone` 只承载「嵌在别处」的底色语义（primary / nested），不产生第二套布局。
 * 放在独立文件而非 `TgCard.tsx`，是因为 `TgThumb` 反向依赖 `TgCard` 的
 * `TgThumbImage` —— 同文件会成环。
 */

/** 类型词单一真源（两面共用，替代此前各写一份的词表）。 */
export function cardTypeWord(type: string | undefined, t: (k: string) => string): string {
  return type === 'photo'
    ? t('media.kindPhoto')
    : type === 'video'
      ? t('media.kindVideo')
      : type === 'audio'
        ? t('media.kindAudio')
        : t('tg.kindFile')
}

/** meta 字段构造单一真源：两面同一套字段口径与相对次序（TG_META_ORDER 驱动）。 */
export function cardMetaFields(
  view: TgCardView,
  opts: { t: (k: string) => string; status?: ReactNode; albumN?: number },
): Partial<Record<TgMetaField, ReactNode>> {
  const { t, status, albumN } = opts
  return {
    channel: view.channelTitle ? (
      /* BUG-1388：元信息行 nowrap 后由本字段承担收缩——max-w + min-w-0 + truncate，
         固定字段（类型/体积/时长/日期）与状态尾槽不再被挤压或换行。 */
      <span className="max-w-[45%] min-w-0 truncate" title={view.channelTitle}>
        {view.channelTitle}
      </span>
    ) : undefined,
    type:
      albumN != null ? (
        <TgAlbumChip n={albumN} />
      ) : (
        <span>{cardTypeWord(view.type, t)}</span>
      ),
    size:
      view.size && view.size > 0 ? (
        <span className="tabular-nums">{fmtSize(view.size)}</span>
      ) : undefined,
    duration:
      view.duration && view.duration > 0 ? (
        <span className="tabular-nums">{fmtDuration(view.duration)}</span>
      ) : undefined,
    date: view.date != null ? <span className="tabular-nums">{fmtTime(view.date)}</span> : undefined,
    status:
      status ??
      (view.downloaded ? <span className="text-success">{t('tg.downloaded')}</span> : undefined),
  }
}

/** 折叠行：唯一模板。lead/tail 只承接「面」的差异（勾选框 / 源链接），不是第二套布局。 */
export function TgCardRow(props: {
  view: TgCardView
  open: boolean
  onToggle: () => void
  tone?: TgCardTone
  /** 相册单元：meta 类型段显示「相册 · N」 */
  albumN?: number
  status?: ReactNode
  lead?: ReactNode
  /**
   * ★ 2026-11-24 裁定 M3：核心动作 = 入库，常驻折叠行主位（不再是二级展开里才找得到）。
   * 各面按自身入库方式填：频道流/相册 = 缓存入库按钮；入库面 = 不填（勾选 + 面板批量）。
   */
  primaryAction?: ReactNode
  tail?: ReactNode
  /** 来源标识（链接卡 = 「链接」芯片）；不改变标题/meta 的展示标准 */
  originLabel?: ReactNode
  /** BUG-1269 M9：replacement 深卡不重复渲染标题 —— 外层折叠行已是同一个深内容剧名。 */
  hideTitle?: boolean
  /** 无缩略图时（preview.hasThumb=false）不渲染图位，其余结构不变 */
  withThumb?: boolean
  active?: boolean
  testId?: string
  /**
   * 定位锚点透传（BUG-305/385 契约）：`data-message-key` / `data-tg-highlight` /
   * `data-testid="tg-bubble-shell"` 等挂在**模板自己的外壳 div** 上，而不是再包一层
   * 带样式的容器 —— 三面因此逐字同构，锚点不产生任何视觉差异。
   */
  dataAttrs?: Record<string, string | undefined>
  /** 兼容锚点：相册旧契约 `album-cover` 语义 = 展开/收起。 */
  expandTestId?: string
  /**
   * ★ 2026-11-24 裁定 M1 / BUG-1148 复报（2026-11-27）：成员行**展开到成员即止**。
   * false 时不渲染 chevron，文本区改为静态 div —— 结构上不存在二级展开入口。
   * 外观（标题/meta/缩略图/动作槽）仍走同一模板，零第二套布局。
   */
  expandable?: boolean
  /**
   * ★ BUG-1148 M5（2026-11-27 复报）：展开区内的行**不是第二张卡片**。
   * `card`（默认）= 折叠行卡片外壳；`inline` = 同一张卡片内部的预览行，
   * 不画圆角/边框/底色，靠间距与分隔线表达层级。内容结构与动作槽完全共用。
   */
  variant?: 'card' | 'inline'
  /** 标签可点（频道流沿用 BUG-099 精筛入口），外观与三面完全相同。 */
  onTag?: (tag: string) => void
  tagTestId?: string
  /**
   * ★ 2026-11-24 裁定（M1）：媒体点击 = **看图**。`onActivate` 只交给「视频进播放器」
   * 这类看内容行为；不再把 onOpenContent 注入 TgThumb（那会劫持成跳转）。
   * 未注入时 TgThumb 默认 Lightbox 放大 —— 点图片就是看图。
   */
  onMediaActivate?: (view: TgCardView) => void
  /** §5 修补出口：仅「在 TG 中查看」文字链用，必填。不与媒体点击耦合。 */
  onOpenContent: (channelId: number, messageId: number) => void
  /**
   * ★ BUG-1267 / BUG-1280 NG（2026-12-05）：修正归属绑定 TG ref/组，走模板固定尾槽。
   * 必填 = 所有 TG 面在类型层都接同一写路径；**是否渲染**由 `showReingest` 决定。
   * 2026-12-05 用户裁定推翻「恒定显示」：入库动作与修正归属互斥——未入库只有入库，
   * 已入库只有修正归属。判据是登记态（由宿主同源带出），不是字节态。
   */
  onReingest: () => void
  /** BUG-1280 NG：该单元已登记 ⇒ 显示修正归属；默认 true 保住未接登记态的面。 */
  showReingest?: boolean
  /** 验收锚点（面内唯一），只换 testid，不换外观/写路径。 */
  reingestTestId?: string
  /** 仅写路径在途防重入；不是显示判据。 */
  reingestDisabled?: boolean
  /** BUG-1211 M3：展开区属于本卡内部，不作为兄弟节点脱离外壳。 */
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const {
    view, open, onToggle, tone = 'primary', albumN, status, lead, primaryAction, tail,
    originLabel, hideTitle = false, withThumb = true, active = false, testId, dataAttrs, expandTestId,
    expandable = true, variant = 'card', onTag, tagTestId, onMediaActivate, onOpenContent,
    onReingest, showReingest = true, reingestTestId, reingestDisabled, children,
  } = props
  /* ★ 2026-11-24：openInApp 降级为兜底 —— 仅调用方未给专属 tail 时才出一个低调文字链；
     它不再是折叠行主位、更不劫持媒体点击（媒体点击见 onMediaActivate/TgThumb 看图）。
     ★ BUG-1267：两颗动作同处一个固定尾槽；展开详情动作区不再重复渲染 reingest，
     同一张卡片任何时刻只有一颗「修正归属」。
     ★ BUG-1280 NG：showReingest=false（未入库单元）时整颗消失，与入库动作互斥。 */
  const resolvedTail = (
    <span className="flex shrink-0 items-center gap-2">
      {tail ?? (
        <TgCardOpenInAppButton
          label={t('media.viewInTg')}
          onClick={() => onOpenContent(view.channelId, view.messageId)}
        />
      )}
      {showReingest ? (
        <TgCardReingestButton
          label={t('tg.filterReingest')}
          testId={reingestTestId}
          disabled={reingestDisabled}
          onClick={onReingest}
        />
      ) : null}
    </span>
  )
  /* 标题/meta 块只写一次：可展开面包 button，成员面包静态 div（无二级入口）。
     两种包裹共用同一份 JSX，因此外观逐字一致，不存在第二套模板。 */
  const titleBlock = (
    <>
      {!hideTitle ? (
        <div className="flex min-w-0 items-center gap-1">
          {originLabel}
          <p className={TG_CARD_SPEC.titleClass} data-testid="tg-card-title">
            {view.title}
          </p>
        </div>
      ) : null}
      <TgTagChips tags={tagsOf(view)} onTag={onTag} testId={tagTestId} />
      <TgMetaLine fields={cardMetaFields(view, { t, status, albumN })} />
    </>
  )
  return (
    <div
      {...dataAttrs}
      data-card-shell="row"
      data-card-variant={variant}
      className={cn(
        variant === 'inline'
          ? 'rounded-md px-1.5 py-1'
          : cn(tgCardShell({ tone }), 'transition-colors'),
        active ? 'bg-surface-2/70' : 'hover:bg-surface-2/60',
      )}
    >
      <div className="flex items-start gap-2">
        {lead}
        {/* 展开开关与缩略图是**兄弟**而非父子：TgThumb 自身是 button，
            包进展开 button 会造成 `<button>` 嵌套（React 无效结构警告 + 点击语义歧义）。
            chevron 与文本区各是一颗触发同一次 onToggle 的按钮，视觉顺序不变。
            BUG-1148 复报：expandable=false 时整颗开关消失（成员行展开到成员即止）。 */}
        {expandable ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? t('media.episode.collapse') : t('media.episode.expand')}
            data-testid={expandTestId}
            className="mt-0.5 shrink-0 text-muted"
          >
            {open ? (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        ) : null}
        {withThumb ? (
          /* ★ 2026-11-24 裁定 M1：点缩略图 = 看图（默认 Lightbox），不再劫持成跳转。
             视频由调用方注入 onMediaActivate 进播放器；未注入则同样看图。 */
          <TgThumb
            channelId={view.channelId}
            messageId={view.messageId}
            type={view.type ?? ''}
            size={TG_CARD_SPEC.thumb.row}
            alt={view.title}
            downloaded={view.downloaded}
            {...(onMediaActivate ? { onActivate: () => onMediaActivate(view) } : {})}
          />
        ) : null}
        {expandable ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            data-testid={testId}
            data-message-id={view.messageId}
            className="min-w-0 flex-1 text-left"
          >
            {titleBlock}
          </button>
        ) : (
          <div
            data-testid={testId}
            data-message-id={view.messageId}
            className="min-w-0 flex-1 text-left"
          >
            {titleBlock}
          </div>
        )}
        {primaryAction}
        {resolvedTail}
      </div>
      {/* BUG-1211 M3：展开区（成员行 / 就地预览）在本卡外壳内收口，
          不再作为兄弟节点落到卡片边界之外。 */}
      {children}
    </div>
  )
}

/** 展开详情：唯一模板。caption 全文 + 文件名 + meta + 动作行，两面同一结构。 */
export function TgCardDetail(props: {
  view: TgCardView
  tone?: TgCardTone
  /** ★ BUG-1148 M5：展开详情是同一卡片内部的内容段，默认 inline（不再画第二张卡片）。
   *  `card` 仅保留给确实需要独立外壳的历史调用；当前三面均无此用法。 */
  variant?: 'card' | 'inline'
  caption?: string
  status?: ReactNode
  /** 字节进度节点（下载期间唯一活着的证据） */
  progress?: ReactNode
  /** 面专属动作（入库面 = 缓存入库；链接卡 = 主入库动作） */
  actions?: ReactNode
  /**
   * BUG-1376 复报：水印探测是「内容详情」模板固有能力，不再由各入口分支决定是否挂载。
   * 保留显式节点仅兼容历史调用；未提供且 view.type=video 时由模板自动渲染同一探测组件。
   */
  watermarkProbe?: ReactNode
  /**
   * BUG-1314：动作行固定在本卡折叠行，不在展开详情里再画一遍。
   * 深链 replacement 面传 true —— 同一功能一行一按钮，展开/收缩不改变按钮位置。
   */
  hideActionRow?: boolean
  /**
   * 展开详情只关掉「在 TG 中查看」这一颗，保留其余动作。
   * 折叠行 tail 已提供同文案按钮时用本开关消除同卡双按钮（用户复报：展开后重复渲染）。
   */
  hideOpenAction?: boolean
  belowCaption?: ReactNode
  /** ★ 2026-11-24 M1：媒体点击 = 看图，视频调用方可注入此项进播放器。 */
  onMediaActivate?: (view: TgCardView) => void
  /** §5 修补出口（降级）：APP 内定位到该消息。必填。模板内不存在网页外跳。 */
  onOpenContent: (channelId: number, messageId: number) => void
  openLabel?: string
  openTestId?: string
  testId?: string
  /** 定位锚点透传（同 TgCardRow，挂外壳 div，不产生第二套容器）。 */
  dataAttrs?: Record<string, string | undefined>
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const {
    view, tone = 'nested', variant = 'inline', caption, status, progress, actions, watermarkProbe,
    hideActionRow = false,
    hideOpenAction = false,
    belowCaption, onMediaActivate, onOpenContent, openLabel, openTestId = 'tg-hit-view-in-tg',
    testId, dataAttrs, children,
  } = props
  /* BUG-1376 复报：收藏深链 / 筛选命中 / 普通频道共用本模板，探测入口只在这里派生一次。 */
  /* BUG-1376 二次复报：真实频道/群 chatId 可为负（-100…），只排除 0，不用 >0 把视频误判成无承载面。 */
  const canProbe = view.type === 'video' && view.channelId !== 0 && view.messageId > 0
  return (
    <div
      className={cn(
        variant === 'inline'
          ? 'mx-2 mb-1 mt-2 border-t border-border-subtle/50 pt-2'
          : cn('mx-2 mb-2', tgCardShell({ tone })),
      )}
      data-testid={testId}
      {...dataAttrs}
      data-card-shell="detail"
      data-card-variant={variant}
    >
      {caption?.trim() ? (
        <p className={TG_CARD_SPEC.bodyClass}>
          {caption}
        </p>
      ) : null}
      <div className="flex gap-2.5">
        {/* ★ 2026-11-24 M1：详情缩略图点击同样 = 看图，不再跳走。 */}
        <TgThumb
          channelId={view.channelId}
          messageId={view.messageId}
          type={view.type ?? ''}
          size={TG_CARD_SPEC.thumb.detail}
          alt={view.title}
          {...(onMediaActivate ? { onActivate: () => onMediaActivate(view) } : {})}
        />
        <div className="min-w-0 flex-1">
          {view.fileName?.trim() ? (
            <p className="break-all text-[12px] text-muted" title={view.fileName}>
              {view.fileName}
              {view.mimeType ? ` · ${view.mimeType}` : ''}
            </p>
          ) : null}
          <p className={cn('mt-0.5', TG_META_LINE_CLASS)}>
            <span className="font-mono">#{view.messageId}</span>
            <span>{cardTypeWord(view.type, t)}</span>
            {view.size && view.size > 0 ? (
              <span className="tabular-nums">{fmtSize(view.size)}</span>
            ) : null}
            {view.duration && view.duration > 0 ? (
              <span className="tabular-nums">{fmtDuration(view.duration)}</span>
            ) : null}
            {progress}
            {status}
            {view.channelTitle ? (
              <span className="ml-auto min-w-0 max-w-[45%] truncate" title={view.channelTitle}>
                {view.channelTitle}
              </span>
            ) : null}
            {view.date != null ? (
              <span className={cn('tabular-nums', view.channelTitle ? 'shrink-0' : 'ml-auto')}>
                {fmtTime(view.date)}
              </span>
            ) : null}
          </p>
          {belowCaption}
        </div>
      </div>
      {/* BUG-1376：水印探测是内容详情的一段，不占用卡片动作白名单槽位。 */}
      {watermarkProbe}
      {watermarkProbe || !canProbe ? null : (
        <TgWatermarkProbe channelId={view.channelId} messageId={view.messageId} />
      )}
      {/* BUG-1211 M1 / §4 动作行：openInApp 恒在且真实可调；其余动作按白名单顺序追加。
          移出缩略图右侧列，作为外壳内独立的底部行（分隔线 + 内距 + 右对齐）——
          窄列下不再随文字换行到卡片边界之外。 */}
      {hideActionRow || (hideOpenAction && !actions) ? null : (
        <div
          className={cn(
            TG_CARD_SPEC.actionRowClass,
            'justify-end border-t border-border-subtle/40 pt-2',
          )}
        >
          {hideOpenAction ? null : (
            <TgCardOpenInAppButton
              label={openLabel ?? t('media.viewInTg')}
              testId={openTestId}
              onClick={() => onOpenContent(view.channelId, view.messageId)}
            />
          )}
          {actions}
        </div>
      )}
      {children}
    </div>
  )
}

/** 链接卡来源标识：与入库面共享芯片外观，只多一个「链接」语义，不新建布局。 */
export function TgLinkOriginChip() {
  const { t } = useTranslation()
  return (
    <span className={cn(TG_ALBUM_CHIP_CLASS, 'inline-flex items-center gap-1')}>
      <Link2 className="h-3 w-3" aria-hidden="true" />
      {t('tg.linkTag')}
    </span>
  )
}

/** 相册组标识（链接卡专属，保留既有 testid；外观仍走 TG_ALBUM_CHIP_CLASS）。 */
export function TgLinkGroupChip(props: { groupId?: string; label?: string }) {
  const { groupId, label } = props
  if (!groupId) return null
  return (
    <span
      className={TG_ALBUM_CHIP_CLASS}
      data-testid="tg-link-group-tag"
      title={groupId}
    >
      {label}
    </span>
  )
}
