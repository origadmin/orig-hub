---
status: active
scope: tauri-shell（前端）
date: 2026-11-14
enforced-by: 唯一实现 `components/ui/TabRow.tsx` + 验收探针零公差几何断言（`verify_transcode_toolbars.cjs` T11/T12）
---

# Tab 标准（视图切换不是按钮）

> 立项原因（用户 2026-11-02 第 2 条）：「**TAB 按钮应该重新制定标准,不应该采用标准按钮标准,
> 因为这会影响展示**」。
>
> 背景：把「多选播放」从标题行挪进 Tab 行右端时，如果顺手按 `buttons.md` 的标准给 Tab
> 也套上 `h-8 px-3` + 底色 + 边框，Tab 行会立刻变成「一排按钮」——下划线无处可贴、
> 行高被撑、同一行出现两种外观。Tab 与按钮是**两种控件**，必须各自有标准。

## 0. 一句话

**Tab 是「我在看哪一屏」的指示器，按钮是「点一下会改变什么」的动作。**
指示器只允许用「文字 + 下划线」表达状态；动作才允许有底色、边框、高度。

## 1. 硬规则

| 编号 | 规则 | 判据（可核） |
| --- | --- | --- |
| T1 | Tab **不得**用 `Button` 组件渲染，必须是原生 `<button role="tab">` | Tab 元素无 `bg-*` / `border` 类；`getComputedStyle(el).backgroundColor` 为 `transparent` |
| T2 | 唯一的状态表达 = **文字色 + 底部 2px 下划线**；active 用 `border-accent` + `text-fg-strong font-semibold`，inactive 用 `border-transparent` + `text-muted` | active/inactive 的 `borderBottomWidth` 都是 2px，只有 `borderBottomColor` 不同 |
| T3 | 字号恒 **12px**，不随状态变化 | `fontSize === '12px'`（active 与 inactive 相同） |
| T4 | 行高 **32px**（`h-8`，含 1px 分隔线）；Tab 盒 **32px**，2px 下划线**覆盖**分隔线 ⇒ 单线。判据零公差 | `tab.bottom === row.bottom`、`tab.height === 32`、行底那一像素在 Tab 横向范围内必须是 accent（不是灰） |
| T5 | Tab **文字左右不加 padding**（下划线与文字同宽）；Tab 之间 12px（容器 `gap-3`） | 相邻 Tab 的 `gap` = 12px；Tab 的 `paddingLeft/Right` = 0 |
| T6 | 行内动作（该视图的主操作）贴**行右端**，高度 = 行高（`h-full`）；**外观与 Tab 同款**：原生 `<button>`、无底色、无边框、12px、hover 只改文字色 | 动作 `right` 与行 `right` 距离 = 0；动作与 Tab 的 `fontSize` / `height` / `backgroundColor`（`transparent`）三项一致 |
| T7 | Tab 行只承载「本视图的切换 + 本视图的主操作」；**不得**出现跨视图/跨域的出口 | 行内元素数 ≤ Tab 数 + 1 |
| T8 | 行内动作**不得**用 `Button` 组件或实心 `primary` —— 实心块会把整行读成「一排按钮」，且它与 Tab 的高度/基线不相等（实测 `size="sm"` + `h-full` 混用后高度差 2px、左边界不齐） | 动作元素无 `bg-*` 类；`getComputedStyle(el).backgroundColor` 为 `transparent` |

> **T6/T8 的来由**（用户 2026-11-02 第 2 条复报）：「多选播放 样式导致高度和左边不一致，
> 要求和 TAB 采用相同样式高度、位置。是否需要背景（绿），需要评估。」
> 评估结论：**不要绿底** —— ① Tab 行是视图指示器行，行内实心主按钮破坏 T1/T2；
> ② 该动作不是本屏唯一主动作（播放主入口在左栏 `series-play-all`），用 `primary`
> 违反 `buttons.md` §4「一屏一颗主按钮」；③ 用户要求「与 Tab 相同样式」即同款式。

### 1.1 px 模型（唯一实现：`tauri-shell/src/components/ui/TabRow.tsx`）

用户 2026-11-14 裁定：「**上下位置和参考不一样 px 级别错误。标准订制有问题！导致违反！
重新规范。px 级别对齐。**」

旧 T4 写「Tab 自身 `h-full`，下划线与所在行的下边框同线（判据：`bottom` 与容器
`border-bottom` 距离 = 0）」——这条**按字面实现永远做不到同线**：`h-8` 行带
`border-b` ⇒ 内容盒只有 31px，`h-full` 的 Tab 只能长 31px，2px 下划线停在分隔线的
**上沿**，于是露出「2px 绿 + 1px 灰」的双层线；而「距离 = 0」正好描述这种**错位的
零距离**，门禁因此永远绿。同一份标准下两处实现还各抄一遍 class 串，抄出了
16px/18px 两种行高与 4-4/8-4 两种主工具栏内边距。

现在 px 模型只在 `ui/TabRow.tsx` 定义一次，**调用方不得再自带
`h-full` / `text-xs` / `border-b-2`**：

| 量 | 值 | 构造 |
| --- | --- | --- |
| 行盒高 | 32px | `h-8`（内容盒 31px + 1px `border-b`） |
| Tab 盒高 | 32px | 行 `items-stretch` + Tab `-mb-px` ⇒ 31 − (−1) = 32 |
| 下划线 | 2px，**覆盖**分隔线 | Tab 盒越过内容盒 1px，下划线压住那条灰线（单线） |
| 文字 | 12px / **18px 行高** | `text-[12px] leading-[18px]` |
| Tab 间距 | 12px | 行 `gap-3` |
| 文字左右 padding | 0 | 下划线与文字同宽（T5） |
| 行内首元素左缘 | = 行内容左缘 | 行容器不加横向 padding；页面级 inset 由外层给（如 `px-3`） |
| 行内动作盒 | 与 Tab 同高 32px | 动作槽同样 `-mb-px` + `items-stretch` |

**与主工具栏的垂直关系**：主工具栏（动作行）用 `py-1`（4/4，行高 37px，28px 按钮
居中）—— 媒体详情 `series-actions-row` 与格式转换 `transcode-actions-row` 逐 px 相同；
两行之间的间距由页面决定，**不得**用不对称 padding（`pt-2 pb-1`）伪造。

## 2. 禁止项

1. 用胶囊（`rounded-full`）渲 Tab —— 那是**筛选 chip**（`tg-filter-chip`）的形态，两者混用后
   用户无法区分「切视图」与「改筛选条件」。
2. active 只靠**加粗**或只靠**变色**表达，不给下划线（T2）。
3. 给 Tab 加 hover 底色（`hover:bg-surface-2`）—— 按钮式反馈会让它读成可点的按钮组；
   Tab 的 hover 只允许改文字色。
4. 把 Tab 行的动作做成**第二个 Tab**（例如「多选」也做成下划线项）—— 同一行出现两个语义层。
5. Tab 行放「返回 / 关闭 / 导出」这类**导航或跨域**动作（T7）。
6. 给行内动作加**实心底色**（`primary` / `bg-accent` / `bg-*`）—— 同 T8。动作与 Tab
   的区别只在「贴右端 + 可带图标」，不在外观。
7. **自己抄一遍 Tab 行的 class 串**（`h-8 + gap-3 + border-b` 与 `h-full + border-b-2`）：
   px 模型只允许出现在 `ui/TabRow.tsx`。BUG-993 修完仍被用户判「还有问题」，
   根因就是标准在文档里、实现各抄一遍 —— 抄出 1px 悬空双层线与两种行高。
8. 用 `text-xs` 写 Tab 字号：`text-xs` 的默认行高是 16px，与参考实现（18px）差 2px，
   整行文字视觉上会「偏上」。必须 `text-[12px] leading-[18px]`（原语里已内置）。

## 3. 已落地实例

| 位置 | Tab | 行内动作 |
| --- | --- | --- |
| 剧集详情左栏 `series-view-tabs`（`<TabRow>`） | 选集 / 简介 | 多选播放（`series-multi-play`，右端，与 Tab 同高 32px、无底色） |
| 格式转换 `transcode-subbar`（`<TabRow>`） | 全部 / 进行中 / 已结束 | 刷新（`transcode-refresh`，纯图标、同高、无底色） |
| 缓存面板 `cache-tabs` | 入库流水线 / 回收临时文件 | 无 |
| 设置 `settings-*` | 各分区 | 无 |

> 前两行是**同一原语的两个实例**，几何逐项相等（门禁 T12 跨页对账，0 公差）。

## 4. 与 `buttons.md` 的边界

- `buttons.md` 管**动作**：位置（与标题同行）、文案字数（≤6）、可见文字与边框、变体映射。
- 本档管**指示器**：无底色无边框、下划线表达状态、行高与字号固定。
- 一行里两者可以共存（Tab 行右端的主操作），但**各自遵守自己的标准**，
  不得把一方的外观套到另一方身上。
