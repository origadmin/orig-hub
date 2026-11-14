import type { ReactNode } from 'react'

/**
 * ★ BUG-1003 终局**规格的可机读真源**（用户 2026-11-15 第四次裁定：
 * 「要求先设定规则统一模板,标准,大小,按钮,再实现. 两者必须都严格遵守指定标准」）。
 *
 * 规则全文：`docs/rules/tg-card-standard.md`。本文件不是「建议值」，而是规则本身：
 * 入库面（TgFilterPanel / TgHitUnit）与浏览面（TgPanel LinkEmbeds / MessageBubble）
 * 只能 import 这里的常量与组件，禁止再手写任何尺寸、字号、按钮外观或跳转出口。
 * `verify/verify_tg_card_standard.cjs` 逐条断言并做反向变异验牙。
 */
export const TG_CARD_SPEC = {
  /** 唯一模板 + 唯一数据模型（§2） */
  template: 'tg/TgMediaCard.tsx :: TgCardRow + TgCardDetail',
  model: 'TgCardView',

  /** 缩略图档位（§3）：只允许两档、按位置固定；`tile` 已废除。 */
  thumb: {
    /** 折叠行 / 相册成员行：72×72 */
    row: 'row',
    /** 展开详情：160×160 */
    detail: 'detail',
  },

  /** 字号与外观（§3） */
  titleClass: 'min-w-0 truncate text-[13px] font-medium text-fg-strong',
  bodyClass: 'mb-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg-mid',
  actionClass: 'text-[12px] text-accent hover:underline',
  actionRowClass: 'mt-1.5 flex flex-wrap items-center gap-2',

  /** 动作白名单（§4），顺序固定。`expand` 是 chevron，不是文字按钮但同属动作集。 */
  actions: ['expand', 'openInApp', 'ingest', 'ingestGroup'],
  /** 禁止动作：任何外部浏览器出口（§4） */
  forbiddenActions: ['external', 'openInBrowser'],

  /** 媒体点击统一语义（§5）：APP 内定位，两面同行为 */
  mediaActivation: 'inApp',
  /** 跳转唯一出口 */
  jumpExit: 'onOpenContent',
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
  onClick: () => void
}) {
  const { action, label, testId, title, onClick } = props
  if (!(TG_CARD_SPEC.actions as readonly string[]).includes(action)) return null
  return (
    <button
      type="button"
      data-testid={testId ?? `tg-card-action-${action}`}
      data-card-action={action}
      title={title}
      className={TG_CARD_SPEC.actionClass}
      onClick={onClick}
    >
      {label}
    </button>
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
