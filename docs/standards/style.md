---
status: active
scope: tauri-shell（前端）
date: 2026-10-23
enforced-by: 共享组件（`components/ui/*`）+ 验收探针几何断言
---

# 样式标准（UI 唯一形态）

> 立项原因（用户 2026-10-23）：「全部下载 的选择又出现了样式不一致情况. 应该和剧集一样.
> 样式就应该统一,应该有一个标准」。
>
> 总则：**同一形态的控件只允许有一处实现**（`tauri-shell/src/components/ui/`）。
> 新增交互形态先问「已有哪个组件是它」，没有就**先建组件再建用法**——
> 在业务文件里手写一串类名 = 制造下一次不一致。

## 1. 共享组件优先（硬性）

| 形态 | 唯一实现 | 覆盖的域 |
|---|---|---|
| 选择条（选中后的浮层） | `ui/selection-bar.tsx::SelectionBar` | 剧集墙(items)、剧集墙(series)、下载域、后续任何批量选择 |
| 全选 / 全不选 | `ui/selection-bar.tsx::SelectAllButtons` | 同上（**成对出现**，禁止只有全选） |
| 行选择框 | `ui/selection-bar.tsx::RowCheckbox` | 下载行、入库行、剧集拆分行、剧集卡片 |
| 按钮 | `ui/button.tsx::Button`（尺寸 token：`sm` = `h-8 px-3 text-[12px]`、`xs` = `h-7 px-2 text-[12px]`） | 全仓 |
| 弹窗容器 | `ui/*` 既有 dialog 原语 | BUG-321 的 dialog 几何门禁 |

验收脚本依赖的 `data-testid` 是**契约**：换实现必须保留原 testid，禁止顺手改名。

## 2. 批量动作条（SelectionBar）标准形态

> BUG-1367（2026-12-14 用户裁定）推翻 BUG-393 的「视口底部居中 + 必须有全选/全不选」口径：
> 用户原话「是右栏正下方，不是 APP 正下方；是操作按钮，不是选择」。浮层从视口锚点改为
> **右栏内容区锚点**；下载域的浮条只承载真实动作，选择管理控件不属于动作条。

- 位置：**右栏内容区**底部居中（`absolute bottom-4 left-1/2 -translate-x-1/2`）。
  定位锚点由调用方提供 `relative` 内容区：下载域 = `PageTemplate` 根容器，
  剧集墙/items = `MediaLibraryPanel` 主区（`relative flex min-w-0 flex-1 flex-col`）。
  ⚠️ 禁用 `fixed`：视口居中的浮条横跨左侧导航、压住底部状态栏，正是被推翻的形态。
- 容器：`w-max max-w-[calc(100%-2rem)] rounded-3xl border border-accent/40 bg-surface/95 px-3 py-2 shadow-lg backdrop-blur-md`（**有界圆角 24px**，BUG-1402；**显式按内容取宽**，BUG-1404）。`left-1/2` 配合 `width:auto` 时绝对定位 shrink-to-fit 只给包含块 50% 可用宽度，760px 右栏会把动作挤成两行、第二行只剩两个按钮；`w-max` 让正常右栏宽恒为**单行**，`max-w` 保留左右边距，仅窄容器才 `flex-wrap` 换行。折行时无界胶囊圆角会被 CSS 钳到高度一半（82px→41px），拉伸成椭圆端帽挤压边角按钮；24px 单行仍近胶囊、两行仍为方正圆角矩形，不变形。
- 计数（`count` 可选）：传了才渲染 `text-[11px] font-medium text-fg-strong` 的语义文案；
  `count=0` 不渲染整条。**动作条不传 `count`**（下载域，BUG-1367）——
  裸数字与「可重试/可取消」统计不是操作，不进动作条。
- **选择生命周期**（2026-12-21 补订）：切换分类 / 切换 tab / 修改搜索词 / 切换筛选条件时**必须清空选择**（默认清空；如保留则必须只保留仍可见项并同步 `count`）。选择条的 `count` 必须等于「当前将对之执行动作的集合大小」，不得用全量选择数冒充（BUG-1389 实测：全选 2 项切分类后仅 1 行可见却仍显示「已选 2 项」）。
- **清除选择**：`SelectAllButtons` 成对提供全选/全不选，或由行复选框逐条取消；动作条自身不得承载「清除选择」。
- 内容：**动作条只放真实动作按钮**（对选中集执行写操作）。全选 / 全不选 / 清除选择 /
  计数 / 统计读数属选择管理，不属于动作条；选择由行复选框逐条完成。
  各域动作不同，以 children 传入，组件不内置按钮。
- 按钮：`size="sm"`（`h-8 px-3 text-[12px]`）；**禁止**在调用点覆盖 `h-*` / `text-[Npx]`（如 `h-7 px-2 text-[11px]`）；变体按 `buttons.md` §0-2 语义表选（`primary` / `subtle` / `secondary` / `toolbar` / `danger`），删除类用 `danger`（`destructive`），不得用 `secondary` + `text-destructive` 冒充。
- **模态内嵌批量条**（`CacheManagerDialog` 的 `cache-batch-bar` 等）：在对话框内、相对对话框定位，
  套用同一胶囊/边框/背景形态，使视觉与全屏视图一致。

判据（`verify_bug1367_batch_action_bar.cjs`）：浮条中心落在右栏 `<main>` 水平中心 ±6px、
底距相对内容区锚点 ≤24px 且不压状态栏、左边界不跨侧栏、后代按钮只有真实动作；
行选择框仍 16×16（BUG-393 保留项）。旧 `verify_bug393_selection_standard.cjs` 的
「视口 bottomGap + 必须有全选」口径已作废。

## 3. 尺寸与排版基线

| 项 | 标准 |
|---|---|
| 次要按钮（条内/工具条） | `size="sm"` = `h-8 px-3 text-[12px]`；更紧的行内工具用 `size="xs"` = `h-7 px-2 text-[12px]`（**同一动作组内只用一种**，见 `buttons.md` §1.1） |
| 主要按钮 | `size="default"`，`h-9 px-4 text-[13px] font-semibold` |
| 字号档位（**唯一真源**，2026-12-21） | 正文 13px（`text-[13px]`）｜次级/说明/列头/单元格/来源列/按钮下限 12px（`text-[12px] text-muted`）｜状态徽标 11px（**仅限** `status-presentation.md` §1 唯一基类，不可覆盖）｜微标签 10px（**仅限**非交互静态元信息，不得用于按钮/可点击文本/状态） |
| 命中区 | 交互元素 ≥36×36（BUG-327）；共享 `Button` 由 `.btn-hit` 伪元素统一扩展（视觉高度按 token，见 `buttons.md` §4）；自绘控件自行满足或由行级热区承载。TG 筛选工作台紧凑行例外（BUG-1360 / M39）：视觉行高不变，用 `.tg-compact-hit` 伪元素把可点区扩到 ≥36px，见 `toolbar-content-standard.md` §3 L6 |
| 行选择框 | `h-4 w-4 accent-accent`（**不用** `h-3.5`） |
| 圆角 | 卡片 `rounded-2xl`；行/块 `rounded-lg`；浮层/胶囊 `rounded-3xl`（有界 24px，多行换行不变形，BUG-1402） |

## 4. 状态可见性

1. 禁用态**保留渲染**并 `disabled`（消失比灰着更难找）。
2. 不可用/降级必须**直出原因 + 可行动出口**，禁用「正在启动」「暂无」这类把多状态混成一句的文案（BUG-389）。
3. 作用域受限的计数/列表必须标注作用域（BUG-390）。
4. 主题适配：浅色主题浅底深字、深色主题深底浅字；图表/画布内的硬编码色同样遵守。

## 5. 禁止项

- 禁止在业务组件里内联复制上述形态的类名串（一律引共享组件）。
- 禁止用散点补丁（`-mx-*` 之类）做跨容器出血；用 `.full-bleed` 原语（BUG-321 已永久禁用 `-mx-*`）。
- 禁止 `fixed` 侧栏 + `main marginLeft` 互斥组合（会让内部元素永远到不了视口左边）。
