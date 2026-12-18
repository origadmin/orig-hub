# TG 内容卡片统一标准（BUG-1003，2026-11-15 第五次裁定 · 终局）

> 用户裁定原文：「要绝对一致,不能有任何区别!」
> 前四次裁定（统一 token / 统一芯片 / 统一链接卡 / 先立规则）都因**留下例外**而失败。
> 本文件是**规则本体**；`tauri-shell/src/components/tg/TgCardSpec.tsx` 是可机读真源；
> `tauri-shell/verify/verify_tg_card_standard.cjs` 是强制门禁（含反向变异验牙）。
> 规则与实现冲突时以本文件为准，实现必须改，规则不得降格。

## 0. 最高条款：零差异

**任何一条 TG 内容卡片，在任何界面、任何状态下，必须由同一模板、同一模型、
同一组子组件、同一组动作、同一组尺寸渲染。不允许「某面可以例外」的运行时开关，
也不允许「形状语言」「上下文差异」「功能需要」等任何豁免措辞。**

判据是逐字比对而非肉眼近似：同一条消息在 A/B/C 三面渲染出的折叠行，其外壳
className、缩略图尺寸与 data 属性、标题 className、标签芯片 className、meta 行
className、动作按钮的 `data-card-action` 序列与 className 必须**完全相同**。

## 1. 适用域（三面，零例外）

| 面 | 组件 | 场景 |
| --- | --- | --- |
| A 入库面 | `TgFilterPanel` / `TgHitUnit`（`TgHitRow` / `TgHitDetail`） | 收集规则命中、全局搜索命中、相册成员 |
| B 链接卡 | `TgPanel` 的 `LinkEmbeds` | 频道正文里的 t.me 帖链接 |
| C 频道流 | `TgPanel` 的 `MessageBubble`（单条）、`AlbumBubble`（相册） | 频道内容流 |

**删除前版 §1 的例外条款**：`max-w-[88%]` / `w-fit` / 头像位 /「聊天流形状语言」
一律废除。卡片外壳由 `tgCardShell()` 唯一产出，外层 wrapper 只能是无样式的定位锚点
容器（`data-message-key` / `data-tg-highlight`），不得带圆角、边框、底色、宽度上限。

## 2. 唯一模板与唯一模型

| 项 | 标准 | 唯一真源 |
| --- | --- | --- |
| 折叠行 | `TgCardRow` | `tg/TgMediaCard.tsx` |
| 展开详情 | `TgCardDetail` | `tg/TgMediaCard.tsx` |
| 数据模型 | `TgCardView` | `tg/TgCard.tsx` |
| A/B 面模型入口 | `TgHitView` → `TgCardView` | `tg/TgHitUnit.tsx` |
| C 面模型入口 | `FeedItem` → `TgCardView`（唯一映射函数） | `tg/TgCardViewAdapter.ts` |
| 外壳 | `tgCardShell()`：`rounded-md` + `border border-border-subtle` + `p-2.5`；`primary` / `nested` 仅换底色，圆角/边框/内距完全相同 | `tg/TgCard.tsx` |
| 标签/相册芯片 | `TgTagChips` / `TgAlbumChip` | `tg/TgCard.tsx` |
| meta | `TgMetaLine`（字段次序 `TG_META_ORDER`） | `tg/TgCard.tsx` |
| 缩略图 | `TgThumb`（尺寸只能取 `TG_CARD_SPEC.thumb.*`） | `tg/TgThumb.tsx` |
| 文字按钮 | `TgCardActionButton` / `TgCardOpenInAppButton` | `tg/TgCardSpec.tsx` |

**禁止**任何面再写第二套 JSX 卡片。A/B/C 三面的组件文件里不得出现
`div + img + p + button` 自行拼装的行结构；只能构造 `TgCardView` 并委托模板。

## 3. 尺寸标准（px 级唯一值）

| 部位 | 标准 |
| --- | --- |
| 折叠行缩略图 | `TG_CARD_SPEC.thumb.row` = **72×72**（所有面、所有行，含相册成员行与相册封面行） |
| 展开详情缩略图 | `TG_CARD_SPEC.thumb.detail` = **160×160** |
| `tile`（96×96）/ `w-40` 封面 / `min-h-32` / `aspect-square` 宫格 | **废除** |
| 标题 | `TG_CARD_SPEC.titleClass` = `min-w-0 truncate text-[13px] font-medium text-fg-strong`，一律单行截断 |
| 标签 | `TG_TAG_CHIP_CLASS`，一律彩色芯片；**禁止 `标签： #xxx` 纯文本** |
| meta 行 | `TG_META_LINE_CLASS` = `flex w-fit flex-nowrap text-[12px] text-muted`，块宽由内容决定，块内不拆散；禁止 `max-w-full`（会把 status 钳到块外）。字段由 `cardMetaFields()` 构造，折叠行与详情都走 `TgMetaLine` |
| 事实字段 | `TG_META_ATOM_CLASS` = `shrink-0 whitespace-nowrap`，由 `TgMetaLine` 包住所有非 channel 字段；size/duration/date/status 不得在空格处断行（BUG-1388 二次 NG 根治） |
| channel 唯一收缩点 | `TG_META_CHANNEL_CLASS` = `inline-block min-w-0 max-w-[180px] truncate`；上限必须是固定 px，不能用百分比（百分比按未截断宽度参与 `w-fit`，留下尾部空隙） |
| 状态段（已缓存） | `TG_META_ORDER` 末位 `status`，与其他事实字段同走原子槽，恒贴块尾；不再给 status 单独特判。标签行整体下移（排他）由外层块承担，不视为状态漂移 |
| 正文 | `TG_CARD_SPEC.bodyClass`，**只在展开详情出现**，折叠行不显示 caption 全文 |
| 按钮 | `TG_CARD_SPEC.actionClass` |

**禁止**适用域内出现 `text-[12.5px]`、`text-[14px]`、`text-[13px] leading-snug`
（caption 直出）、`h-24 w-24`、`h-40 w-40`、`w-40`、`min-h-32` 等散写字号/尺寸。

## 4. 动作标准（白名单 + 固定顺序 + 三面同集）

唯一允许的动作集，顺序固定，**三面渲染的 `data-card-action` 序列必须相同**：

| # | action | 形态 | 位置 |
| --- | --- | --- | --- |
| 1 | `expand` | chevron（模板固有） | 折叠行首 |
| 2 | `openInApp` | 文字按钮「在 TG 中查看」 | 折叠行尾 + 展开详情动作区首 |
| 3 | `ingest` | 文字按钮「缓存入库」 | 单条内容单元的折叠行主位；相册单元不显示（BUG-1376） |
| 4 | `ingestGroup` | 文字按钮「整组入库」 | 相册单元的折叠行主位；与 `ingest` 互斥，同卡只出现一颗（BUG-1376） |
| 5 | `reingest` | 文字按钮「修正归属」 | BUG-1267 固定尾槽 + `TgCardReingestButton` 唯一出口、同一张卡只有一颗、展开详情不重复；**BUG-1280 NG（2026-12-05 用户裁定）推翻「恒定显示」**：与入库动作按登记态二选一——未入库只有入库动作（无修正归属），已入库只有修正归属（无入库按钮）。判据 = `media_item` 登记态（feed 同源带出 `registered`），禁用 `downloaded` 冒充；不得异步 by-refs 推断（闪烁）。preview 无登记态证据时按未入库处理。 |
| — | **BUG-1313/1314（2026-12-09 用户裁定；BUG-1376 修订 2026-12-15）** | 深链 `replacement` 面 | 深内容在宿主卡内**内联**呈现，不再画第二张带边框卡；`openInApp` 只在宿主折叠行固定槽出现一次，主入库动作（`ingest` 或 `ingestGroup`）**合计一次**，相册只留 `ingestGroup`、单条只留 `ingest`；展开详情通过 `hideActionRow` 关掉整条动作行，按钮坐标不随展开/收缩变化。其余三面的行槽/详情动作口径不变。判据：`verify_bug1313_1314_single_card.cjs`、`verify_bug1376_tg_ingest_watermark_ui.cjs`。 |

- **水印探测不是动作白名单项**：它是 `TgCardDetail` 对 `type=video` 的固有详情段，普通频道单条、收藏深链替换卡、筛选/查询命中详情与相册视频成员同源可见（BUG-1376 复报，2026-12-17）。入口不得按「从哪进来」分叉，也不得在卡片动作行再画一颗按钮；相册多视频以 `#messageId` 标签区分成员。
- **承载守卫不得按 chatId 符号过滤**（BUG-1376 / M40，2026-12-17）：真实 Telegram 频道/群 chatId 可为负（如 `-1001102281440`），固定判据为 `channelId !== 0 && messageId > 0`；禁止 `channelId > 0` 把负 id 的视频/链接详情误判成无承载面。零 chatId 仍不探测。
- 所有文字按钮**只能**由 `TgCardActionButton` 渲染，外观从 `TG_CARD_SPEC.actionClass` 取。
- **禁止动作**：`external` / `openInBrowser` / `<a target="_blank">` / `ExternalLink` 图标 /
  `sourceMessageUrl()` / `tg.linkOpenOriginal` / 卡片内 `play` / 卡片内 `openWithSystem` /
  卡片内 `cancel` / 卡片内 `download`。**适用域内零网页外跳、零第二套按钮形态。**
- 完成态、下载中、排队中、失败态一律以 `status` 节点进 `TgCardRow` / `TgCardDetail` 的
  状态槽，不新增按钮、不新增独立操作行。
- `lead` 槽三面同宽：A 面是真实勾选框，B/C 面是同尺寸占位元素（不渲染死控件，
  也不因缺少 lead 而让列错位）。

## 5. 行为标准

> ★ **2026-11-24 用户裁定修订**（`docs/design/decisions/tg-core-action-and-image-basics-2026-11-24.md`）：
> 本表「点缩略图 = APP 内定位」被**推翻**。该行为把"找到数据"的修补措施当成了主语义，
> 造成点图莫名跳转、入库按钮被藏、相册凭空二级展开。新行为见下方"★ 新"行，旧行保留作历史。

| 交互 | 唯一行为 |
| --- | --- |
| 点卡片文本 / chevron | 展开 / 收起详情（三面都有，详情结构同模板） |
| ★ 相册成员行 = 展开终止层（2026-11-27 复报） | 展开到成员即止：成员行传 `expandable={false}`，不渲染 chevron、不再展开 `TgHitDetail`；点缩略图看图，溯源走行尾「在 TG 中查看」 |
| ★ 展开层级（2026-11-27 M5 复报） | 折叠行是**唯一**卡片外壳；展开的详情 / 成员区 = 同一卡片内部的内容段（`variant="inline"`），不画第二层圆角 / 边框 / 底色，靠 `border-t` 分隔线 + `mt-2` 间距分层；内容结构与动作槽仍与折叠行共用同一模板 |
| ~~点任意缩略图 → APP 内定位~~（旧，已推翻） | ★ 新：**点缩略图 = 看图** —— photo 走 Lightbox 放大，video 由宿主注入 `onMediaActivate` 进播放器；不再劫持为跳转 |
| ★ 入库（核心动作，主位） | 折叠行常驻 `primaryAction` 插槽；单条放「缓存入库」、相册放「整组入库」，两颗互斥（BUG-1376）；已入库留状态痕迹，按钮不消失 |
| ~~卡片内不提供播放~~（旧，已修订） | ★ 新：视频缩略图点击进播放器（宿主注入 `onMediaActivate` 整组连播优先；未注入时 `TgThumb` 兜底 `store.openViewer` 单条播放），属"看图"语义，**三面一致含入库面（A）** |
| ★ 看图界面关闭（2026-11-27 复报） | 点图片 / 点遮罩 / Esc / 贴图片右上角的 X 都能关；X 不再锚屏幕角（修复前实测距图 660px），图片不得 `stopPropagation` 吃掉关闭 |
| 跳转出口（降级为修补） | `onOpenContent`（切频道 + 定位消息），仅「在 TG 中查看」文字链用；无专属 `tail` 时模板兜底渲染，不再占主位、不再与媒体点击耦合 |

`onOpenContent` / `onOpen` / `onOpenLink` 在全部宿主为**必填 prop**，从类型层消除
「APP 内跳不存在」这个状态。`LinkEmbeds` 的 `onOpen`、`TgFilterPanel` 的
`onOpenContent`、`MessageBubble` / `AlbumBubble` 的 `onOpenLink` 均不得省略。

## 6. 禁用结构清单（C 面旧实现，逐项废除）

| 旧结构 | 处置 |
| --- | --- |
| `w-40 min-h-32` 大横封面 + `album-cover` 按钮 | 改 `TgCardRow` 72×72 缩略图 |
| `album-cover-count` 数字角标、`albumExpandHint` 通栏底条 | 相册数量只由 `TgAlbumChip` 表达 |
| `album-grid` 宫格 + `tg-album-tile-*` 方片 + ▶/⬇ 覆盖角标（旧：**可点开的二级宫格**） | ★ 2026-11-24 M1：单层缩略图网格（点图看图）；A 面成员行为终止层 `expandable={false}`，不得再展开详情 |
| 动作按钮塞进 `TgMetaLine`（长标题时随 `flex-wrap` 掉到第二行） | 动作只走 `primaryAction` / `tail` 固定槽，`shrink-0`，meta 行只放事实 |
| 状态字段随 `flex-wrap` 单独掉到下一行（相册行「已缓存」独占一行，单条行却在行尾——BUG-1388） | meta 块改 `w-fit flex-nowrap` 自包含；所有事实字段统一 `shrink-0 whitespace-nowrap` 原子槽；channel 是唯一固定上限截断槽；status 恒末位贴块尾，不再单独特判 |
| 只把 status 做成 `shrink-0 whitespace-nowrap`，事实字段仍可断行（`239 MB`、`12/17 08:56` 被拆行——BUG-1388 二次 NG） | 事实字段统一原子化；判据必须渲染真实 `TgMetaLine` + `cardMetaFields`，逐字段验 `getClientRects().length===1`、`white-space:nowrap`、块高恒定，禁用手工补类替身 |
| 成员容器 / 展开详情再画 `rounded-md border bg-surface/… p-2` | 展开区改 inline 内容段（`data-card-variant="inline"` + 上分隔线 + 间距），实测不得有第二层带边框的 `[data-card-shell]` |
| 折叠行直出 caption 全文 `whitespace-pre-wrap text-[13px] leading-snug` | 全文只在 `TgCardDetail` |
| `CaptionText` 在气泡内直接渲染纯 `#` 文本 | 标签统一由 `TgTagChips` 产出 |
| `bubbleMeta()` / 底部 `#消息号 体积` 自定义操作行 | 统一 `TgMetaLine` + 动作区 |
| `max-w-[88%]` / `shadow-sm` / `tgCardClass()` 第二套外壳 | 统一 `tgCardShell()` |
| `onPreview` 播放器、`onOpenDownloaded` 系统打开、`onCancel` | 卡片内全部移除 |

## 7. 强制机制

1. 结构门禁 `verify_tg_card_standard.cjs`：逐条断言 §0–§6，扫 A/B/C 全部文件；
   注入旧实现（大封面 / 宫格 / caption 直出 / 纯 # 文本 / 第二套按钮 / 删 openInApp /
   成员行恢复 `expandable={true}`）必须判红。几何类复报另走
   `verify_bug1148_tg_ui.cjs` 的行尾坐标断言。
2. 真实运行态 `verify_bug1003_face_identity.cjs`：CDP 在活栈上同屏取 A 面行与
   C 面行，逐字比对 §0 的全部字段并出并排截图；`verify_bug1003_card_standard.cjs`
   断言三面动作集与零外跳。
3. 交付链 `deliver.sh --engine` + `check-delivery.py PASS`。

## 8. 与前序裁定的关系

- 推翻前版 §1 的气泡形状例外：**这是第五次复报的直接成因** —— C 面
  `MessageBubble` / `AlbumBubble` 借此继续保留整套手写渲染。
- 推翻 `52f63d56`（token）/`2a2b308f`（芯片）/`1f841c06`（链接卡）/
  `61016ed1`（A+B 面规则）中**任何允许 C 面另立标准**的部分；四轮均未触碰 C 面。
- 推翻 BUG-768「浏览面带播放、入库面零播放 = 两套模板」的全部内容：按 §4/§5，
  两面动作集与点击行为相同，播放移出卡片。
- 保留 BUG-735「缩略图要看得清」：尺寸按 §3 固定 72×72 / 160×160。
- 保留 BUG-305 / BUG-385 的**定位锚点契约**（`data-message-key` /
  `data-message-keys` / `data-tg-highlight`）：它们挂在无样式 wrapper 上，不产生视觉差异。
