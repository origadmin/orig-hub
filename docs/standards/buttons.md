---
status: active
scope: tauri-shell（前端）
date: 2026-10-29
enforced-by: 共享组件（`components/ui/button.tsx`）+ 验收探针几何断言
---

# 按钮标准（位置 / 文案字数 / 可见文字与边框）

> 立项原因（用户 2026-10-29）：「标题右边自带功能按钮，也就是按钮和标题一般在一行，
> 而不是分两行设计……这点可以建立规范标准」；「按钮文字应该精简，不应该超过 6 个字，
> 最好是 4 个字以内」；「标题按钮的刷新按钮违反规则，缺少框和文字（4 个以内文字，
> 最大不超过 6 个，其他语言另外定规范）」。
>
> 本档是 BUG-525 的判据真源。与 `style.md`（唯一实现 + 尺寸基线）、BUG-269/494/512
> （变体表 `primary/secondary/toolbar/danger → default/outline/ghost/destructive`）**一体**，
> 不改变体，只补「位置 / 字数 / 必须有框有字」。

## 0. 总则

1. 按钮唯一实现是 `components/ui/button.tsx::Button`（`style.md` §1）。本档所有规则都在这颗组件上落地，
   业务文件不得再手写类名串造按钮。
2. 三条硬规则：**标题与功能按钮同行**、**文案精简（≤4 字，上限 6 字）**、**必须有可见文字 + 边框**。
3. 其他语言（en-US 等）的文案长度、缩写、大小写**另行定规范**，不套用中文的「≤4 字」口径。

## 1. 位置：标题与功能按钮同一行

- 标题在左、功能按钮在右，容器用 `flex items-center justify-between`（或标题 `min-w-0 flex-1 truncate` +
  按钮组 `shrink-0`）。
- **禁止**把动作挤到标题下方的第二行；标题过长时 `truncate`，动作永远 `shrink-0` 保持在同一行。
- 先例：BUG-511（「播放全部」掉到封面右上角第二行）即违反本条。

## 1.1 标题行动作组：同尺寸 / 同底色 / 12px 间距（BUG-541）

> 立项原因（用户 2026-10-29）：「刷新按钮样式有问题，大小不一致（定标准），没有背景色
> （是否需要标准化），间隔无（需要定标准）。」

标题行（`h-12` 上下文栏）里的动作**是一个组**，组内三项必须一致：

| 项 | 规则 | 反面（BUG-541 实测） |
|---|---|---|
| 尺寸 | 同一动作组**只允许一种** size token，默认 `sm`（`h-8 px-3 text-[12px]`） | 刷新用 `xs`（`h-7`）、四件套用 `sm`（`h-8`） |
| 底色 | 标题行工具一律 `TONE_VARIANT.subtle`（`bg-surface-2` + border），常驻可见 | 刷新用 `secondary`→`outline`（`bg-transparent`），四件套有底 |
| 间距 | 相邻动作组恒 **12px**（容器 `gap-3`）；**禁止**用 `ml-auto` / 空 div 表达间距 | 刷新在 grid 之外靠 `ml-auto`，grid `flex-1` 吃满 ⇒ 间距 0 |

补充口径：

- 「有底」与「有边框」二者不可只取其一：`subtle` 同时给 `bg-surface-2` 与 `border`。
- `secondary`（`outline`，无底）只用于**取消 / 返回 / 取消选择**这类「退出当前动作」的语义，
  不得用于标题行工具 —— 否则同一行出现两种外观，用户读成「有一个按钮没画完」。
- 间距由**容器**负责，不由按钮自己负责（按钮不写 `ml-*` / `mr-*` 造间距）。


## 2. 文案字数

| 语言 | 规则 |
|---|---|
| 中文 | **理想 ≤4 字，最多不超过 6 字**。超限改用更短动词：「刷新」而非「重新加载全部」。 |
| 英文/其他 | **另行单列规范**（字符/词口径、是否允许缩写、大小写与空格），不套用中文 4 字。 |

- 按钮文案必须**表意**（动词/动词+对象），不得为了凑字数而用无意义缩写。
- 数量类按钮文案须带数量（如「下载选中 3 项」按既有 `download.ingest.downloadSelectedN` 口径，允许略超 6 字，
  属「带动态数量」的例外，需在该按钮注释标明）。

## 3. 必须有可见文字 + 边框（禁纯图标裸按钮）

- **每条按钮必须有可见文字**（`textContent` 非空）；图标只能作**前缀**，不能是唯一内容。
- **每条按钮必须有边框或显式变体底色**（`Button` 的 `outline`/`default`/`destructive` 任一，或
  `border border-border-subtle`）。禁止「`rounded` 无 border + 纯图标」的裸按钮。
- 纯图标按钮**默认禁止**；确需（空间绝对不足且语义无歧义）须**单独裁定**并在代码注释写明理由与 testid。
- **带圈 ?（帮助入口）**：全仓统一为**无边框**圆形 —— `rounded-full` + hover 底色
  （`hover:bg-surface-2 hover:text-fg-mid`），**不加** `border`（2026-10-29 用户裁定
  「带圈?不需要边框，这点样式标准需要统一」；先例：入库 Sheet `ingest-sheet-help`，
  BUG-531 引入、本次去框）。后续 BUG-552 合并对话框等新实例按此形态。
- `title`/`aria-label` **不能替代**可见文字（无障碍属性不等于用户可见）。

## 4. 与变体表 / 尺寸基线一体

- 变体：`primary→default`、`subtle→secondary`、`secondary→outline`、`toolbar→ghost`、`danger→destructive`
  （BUG-269/494/512 定表，BUG-541 补 `subtle` 一档）。
- 尺寸（**与 `ui/button.tsx` 的 token 逐字一致**，2026-10-29 校正）：
  - `sm` = `h-8 px-3 text-[12px]`（次要按钮 / 标题行动作组默认）
  - `xs` = `h-7 px-2 text-[12px]`（更紧的行内工具；**不得与 `sm` 混排在同一动作组**）
  - `default` = `h-9 px-4 text-sm`（主要动作）
  - 字号下限 12px（BUG-363：`xs` 原为 11px 已上调；不得再下调）
- 命中区 ≥36×36（BUG-327）。

> 历史坑（BUG-541 根因之一）：本节此前写的是「次要按钮 `size="sm"` + `h-7 px-2 text-[11px]`」，
> 而 token 里 `sm` 早已是 `h-8 px-3 text-xs` —— 标准描述的是**不存在的尺寸**，
> 于是每个调用点自己挑一个近似值，同一行必然分叉。标准必须与 token 逐字对齐。

## 5. 违规实例与处置记录

| 位置 | 现状 | 目标 | 状态 |
|---|---|---|---|
| `shell/MainLayout.tsx:386` `global-refresh` | 纯 `RefreshCw` 图标；`rounded-md` 无 `border`、无可见文字（仅 title/aria） | 加边框 + 可见文字「刷新」（≤4 字）；英文另定 | **已修（BUG-525）**：改共享 `Button`（`secondary`/`xs`），图标降为前缀，文字 `common.refreshAll`=「刷新」 |
| `shell/MainLayout.tsx` `global-refresh` | 与同排四件套尺寸不一（`xs` vs `sm`）、外观不一（`outline` 透明底 vs 有底）、间距 0 | 同 `sm` + `subtle` + 12px 间距 | **已修（BUG-541）**：`sm` + `TONE_VARIANT.subtle`，间距由 header `gap-3` 提供，删 `ml-auto` |
| `shell/ContextBar.tsx` `tg-monitor-menu` | 手写 `<button>`、`h-7 px-2`、收起态无底无边框 | 走共享 `Button`，`sm` + `subtle`，文字恒可见 | **已修（BUG-542）**：`Button` + `subtle` + `Radar` 前缀，展开态 `text-accent` |

> 修完即入表并标状态：违规表是**回归清单**，不是待办池 —— 同类形态再现时先查这张表。

## 6. 判据（探针）

1. 标题区：标题与功能按钮 `offsetTop` 差值 ≈0（同一行），动作在右。
2. 中文按钮文案 `length ≤ 6`（理想 ≤4）。
3. 每条按钮 `border-width ≥ 1px`（或显式变体底色）且 `textContent` 非空。
4. 反向证伪：出现第二行动作 / 文案 >6 字 / 纯图标无字按钮 ⇒ FAIL。

## 7. 禁止项

- 禁止纯图标裸按钮（无文字、无边框）。
- 禁止动作折到标题第二行。
- 禁止中文按钮文案 >6 字（动态数量类例外须注释）。
- 禁止用 `title`/`aria-label` 冒充可见文字。
