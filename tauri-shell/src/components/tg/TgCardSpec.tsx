import type { ReactNode } from 'react'

/**
 * ★ BUG-1003 终局**规格的可机读真源**（2026-11-15 第五次裁定：
 * 「要绝对一致,不能有任何区别!」）。
 *
 * 规则全文：`docs/rules/tg-card-standard.md`。本文件不是「建议值」，而是规则本身：
 * A 入库面、B 链接卡、C 频道流三面只能 import 这里的常量与组件，禁止再手写任何
 * 尺寸、字号、按钮外观、外壳或跳转出口；**不存在任何面的豁免**。
 * `verify/verify_tg_card_standard.cjs` 逐条断言并做反向变异验牙。
 */
export const TG_CARD_SPEC = {
  /** §0：零差异。三面适用域，不允许例外 */
  zeroDifference: true,
  faces: ['ingest', 'link', 'feed'],

  /** 唯一模板 + 唯一数据模型（§2） */
  template: 'tg/TgMediaCard.tsx :: TgCardRow + TgCardDetail',
  model: 'TgCardView',
  /** C 面唯一映射入口（§2） */
  feedAdapter: 'tg/TgCardViewAdapter.ts :: feedItemToCardView',

  /** 缩略图档位（§3）：只允许两档、按位置固定；`tile` / 大封面 / 宫格已废除。 */
  thumb: {
    /** 折叠行 / 相册成员行 / 相册封面行：72×72 */
    row: 'row',
    /** 展开详情：160×160 */
    detail: 'detail',
  },

  /** 字号与外观（§3） */
  titleClass: 'min-w-0 truncate text-[13px] font-medium text-fg-strong',
  bodyClass: 'mb-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-mid',
  actionClass: 'text-[12px] text-accent hover:underline',
  actionRowClass: 'mt-1.5 flex flex-wrap items-center gap-2',
  /** §4 lead 槽三面同宽：A 面真实勾选框，B/C 面同尺寸占位（不产生死控件） */
  leadPlaceholderClass: 'h-4 w-4 shrink-0',

  /** 动作白名单（§4），顺序固定；三面 data-card-action 序列必须相同。 */
  actions: ['expand', 'openInApp', 'ingest', 'ingestGroup', 'reingest'],
  /** 禁止动作（§4）：任何外部浏览器出口、卡片内播放/系统打开/取消/下载 */
  forbiddenActions: [
    'external', 'openInBrowser', 'play', 'openWithSystem', 'cancel', 'download',
  ],

  /** ★ 2026-11-24 用户裁定（docs/design/decisions/tg-core-action-and-image-basics-2026-11-24.md M1）：
   *  媒体点击第一语义 = **看图**（photo→Lightbox / video→看放大帧），三面同行为。
   *  旧值 'inApp'（点图跳去 TG 定位）已推翻 —— 那是"找不到数据"时的修补，不是主语义。
   *  旧门禁把 'inApp' 写成规格，导致点图莫名跳转、主次倒置，见裁定档 §1。 */
  mediaActivation: 'viewMedia',
  /** 跳转唯一出口（降级为修补措施）：仅"在 TG 中查看"文字链用，不与媒体点击耦合 */
  jumpExit: 'onOpenContent',
  /** ★ 2026-11-24：核心动作 = 入库，常驻折叠行主位；openInApp 降级为异常兜底文字链 */
  primaryAction: 'ingest',

  /** §6 禁用结构（C 面旧实现），门禁按此清单扫描真实代码 */
  forbiddenStructures: [
    'w-40', 'min-h-32', 'aspect-square', 'albumGridClass',
    'whitespace-pre-wrap break-words text-[13px] leading-snug',
    'max-w-[88%]', 'tgCardClass(', 'album-cover-count', 'albumExpandHint',
    'target="_blank"', 'ExternalLink', 'sourceMessageUrl(',
    /* ★ 2026-11-24：成员二级展开与点图跳转劫持入禁用清单（裁定档 §1/§4） */
    'memberOpen', 'onActivate={() => onOpenContent',
  ],
} as const

export type TgCardAction = (typeof TG_CARD_SPEC.actions)[number]
export type TgCardActionKind = Exclude<TgCardAction, 'expand'>
export type TgCardThumbSize =
  (typeof TG_CARD_SPEC.thumb)[keyof typeof TG_CARD_SPEC.thumb]

/**
 * 卡片文字按钮的**唯一渲染出口**（§4）。
 * 非白名单动作在类型层已被 `TgCardActionKind` 挡住，运行期再兜一次，
 * 让「长出一颗规格外的按钮」不可表达。
 */
export function TgCardActionButton(props: {
  action: TgCardActionKind
  label: ReactNode
  testId?: string
  title?: string
  disabled?: boolean
  onClick: () => void
}) {
  const { action, label, testId, title, disabled, onClick } = props
  if (!(TG_CARD_SPEC.actions as readonly string[]).includes(action)) return null
  return (
    <button
      type="button"
      data-testid={testId ?? `tg-card-action-${action}`}
      data-card-action={action}
      title={title}
      disabled={disabled}
      className={TG_CARD_SPEC.actionClass}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

/**
 * ★ BUG-1267：修正归属是 TG 卡片模板的恒定动作，不允许各面自己手写按钮。
 * 所有 TG 面只能通过这一颗共享出口渲染；位置由 `TgCardRow` 的固定尾槽决定。
 * `testId` 由面提供只是验收锚点，不改变外观/行为/可表达状态。
 */
export function TgCardReingestButton(props: {
  label: ReactNode
  testId?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <TgCardActionButton
      action="reingest"
      label={props.label}
      testId={props.testId ?? 'tg-card-reingest'}
      disabled={props.disabled}
      onClick={props.onClick}
    />
  )
}

/**
 * §4 第 2 项：两面都必须有的「应用内打开」。
 * 独立封装是为了让门禁能按名字断言「两面都渲染了这一项」。
 */
export function TgCardOpenInAppButton(props: {
  label: ReactNode
  testId?: string
  onClick: () => void
}) {
  return (
    <TgCardActionButton
      action="openInApp"
      label={props.label}
      testId={props.testId ?? 'tg-card-open-in-app'}
      onClick={props.onClick}
    />
  )
}
