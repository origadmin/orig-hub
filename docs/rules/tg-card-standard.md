# TG 内容卡片统一标准（BUG-1003，2026-11-15 第四次裁定）

> 用户裁定原文：「要求先设定规则统一模板,标准,大小,按钮,再实现. 两者必须都严格遵守指定标准。」
> 本文件是**规则本体**；`tauri-shell/src/components/tg/TgCardSpec.tsx` 是它的可机读真源；
> `tauri-shell/verify/verify_tg_card_standard.cjs` 是强制门禁（含反向变异验牙）。
> 规则与实现冲突时以本文件为准，实现必须改，规则不得降格。

## 1. 适用域（两面）

| 面 | 组件 | 场景 |
| --- | --- | --- |
| A 入库面 | `TgFilterPanel` / `TgHitUnit`（`TgHitRow` / `TgHitDetail`） | 收集规则命中、全局搜索命中、相册成员 |
| B 浏览面 | `TgPanel` 的 `LinkEmbeds` 链接卡、`MessageBubble` 媒体块 | 频道内容流内嵌卡片 |

**两面必须逐字遵守本文件全部条款**，不存在「某面可以例外」的运行时开关。
聊天流气泡的**形状语言**（`max-w-[88%]` / `w-fit` / 头像位）允许保留，但卡片本身的外壳、
尺寸、标题、meta、按钮、行为不得另立标准。

## 2. 唯一模板与唯一模型

| 项 | 标准 | 唯一真源 |
| --- | --- | --- |
| 折叠行 | `TgCardRow` | `tg/TgMediaCard.tsx` |
| 展开详情 | `TgCardDetail` | `tg/TgMediaCard.tsx` |
| 数据模型 | `TgCardView` | `tg/TgCard.tsx` |
| 外壳 | `tgCardShell()`：`rounded-md` + `border border-border-subtle` + `p-2.5`；仅 `primary` / `nested` 两种底色，圆角/边框/内距**完全相同** | `tg/TgCard.tsx` |
| 标签/相册芯片 | `TgTagChips` / `TgAlbumChip` | `tg/TgCard.tsx` |
| meta | `TgMetaLine`（字段次序 `TG_META_ORDER`） | `tg/TgCard.tsx` |
| 缩略图字节 | `TgThumbImage` | `tg/TgCard.tsx` |
| 缩略图交互 | `TgThumb` | `tg/TgThumb.tsx` |

**禁止**任何面再写第二套 JSX 卡片（手写 `div + img + p + a` 的行即违规）。

## 3. 尺寸标准（px 级唯一值）

| 部位 | 标准 | 说明 |
| --- | --- | --- |
| 折叠行缩略图 | `TG_CARD_SPEC.thumb.row` = `row` = **72×72** | 所有折叠行、相册成员行一律用这一档 |
| 展开详情缩略图 | `TG_CARD_SPEC.thumb.detail` = `detail` = **160×160** | 只允许在 `TgCardDetail` 使用 |
| `tile`（96×96） | **废除** | 曾只用于相册成员行，造成「大小不一致」 |
| 标题 | `text-[13px] font-medium text-fg-strong` | `TG_CARD_SPEC.titleClass` |
| meta 行 | `TG_META_LINE_CLASS` = `text-[12px] text-muted` | `TgMetaLine` |
| 正文 | `text-[12px] leading-relaxed text-fg-mid` | `TG_CARD_SPEC.bodyClass` |
| 按钮 | `text-[12px] text-accent hover:underline` | `TG_CARD_SPEC.actionClass` |

**禁止**在适用域内出现 `text-[12.5px]`、`text-[14px]`、`h-24 w-24` 等散写字号/尺寸。

## 4. 按钮标准（白名单 + 固定顺序）

唯一允许的动作集，顺序固定：

| # | action | 形态 | testid |
| --- | --- | --- | --- |
| 1 | `expand` | chevron（折叠行/详情固有，不另造按钮） | — |
| 2 | `openInApp` | 文字按钮「在 TG 中查看 / 在应用内打开」 | `tg-card-open-in-app`（兼容别名 `tg-link-open-app` / `tg-hit-view-in-tg`） |
| 3 | `ingest` | 文字按钮「缓存入库」 | `tg-hit-cache-ingest` / `tg-link-ingest` |
| 4 | `ingestGroup` | 文字按钮「整组入库」 | `tg-link-ingest-group` |

- 所有文字按钮**只能**由 `TgCardActionButton` 渲染，外观从 `TG_CARD_SPEC.actionClass` 取。
- **禁止动作**：`external` / `openInBrowser` / 任何 `<a target="_blank">` / `ExternalLink` 图标 /
  `sourceMessageUrl()` / `tg.linkOpenOriginal`。**适用域内零网页外跳**。
- 两面都**必须**渲染 `openInApp`（折叠行右侧或展开详情动作区），且必须真实可调
  `onOpenContent`；不允许因宿主未接 prop 而整块消失。

## 5. 行为标准

| 交互 | 唯一行为 |
| --- | --- |
| 点卡片文本 / chevron | 展开 / 收起详情（两面都有，展开态结构同模板） |
| 点缩略图 / 视频 | **APP 内定位 `onOpenContent`**（两面同行为；不得一面灯箱、一面播放器） |
| 播放 | 只由浏览面**显式「播放」文字按钮**承担，不绑在缩略图点击上 |
| 跳转出口 | 唯一 `onOpenContent`（切频道 + 定位消息） |

`TgThumb.onActivate` 在适用域内只能由 `TgCardRow` / `TgCardDetail` / `MessageBubble`
统一接到 `onOpenContent` / `onOpenLink`，禁止注入第二种行为。
`LinkEmbeds` 的 `onOpen`、`TgFilterPanel` 的 `onOpenContent` 均为**必填 prop**，
从类型层消除「APP 内跳不存在」这个状态。

## 6. 强制机制

1. 结构门禁 `verify_tg_card_standard.cjs`：逐条断言 §2–§5，扫适用域全部文件；
   注入旧实现（外链 `<a>` / `size="tile"` / 散写按钮 class / 删 `openInApp`）必须判红。
2. 真实运行态 `verify_bug1003_unified_card.cjs`：CDP 在活栈上断言零
   `a[target=_blank]` / 零 `ExternalLink`、两面 `openInApp` 存在且可点、
   外壳/标题/meta/缩略图尺寸逐字一致，并出截图。
3. 交付链 `deliver.sh --engine` + `check-delivery.py PASS`。

## 7. 与前序裁定的关系

- 推翻 `52f63d56` / `2a2b308f` 的「只统一 token / 只统一芯片」方向：那两轮未触碰
  `TgFilterPanel` 的手写第二套渲染，属无效修复。
- 推翻 BUG-768「浏览面带播放 / 入库面零播放 = 两套模板」中**关于缩略图点击行为**的部分：
  点击行为按 §5 统一，播放改为显式按钮。
- 保留 BUG-735「缩略图要看得清」：尺寸按 §3 固定，不再用 40×40 方片。
