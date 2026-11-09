---
status: draft
revision: v1
author: AI（依据本机只读取证与实测）
date: 2026-11-08
topic: ux
module: shell
decided-by: —
decided-at: —
landed-in: 无（评估与计划待拍板；未改产品代码）
superseded-by: —
---

# 插件共通页面模板与转码页重设计 · 优先级评估与分阶段计划

> 承接 **BUG-848**（共通页面模板零实现）、**BUG-849**（转码页样式脱轨 + 设置拆出）、
> **BUG-850**（压缩/分片构想评估）；与 **BUG-847**（统一格式留存 v5）共用同一套 UI 落点。
> 本档只写**评估、契约与计划**，所有「现状」带文件路径 + 行号；视觉原型在对话内内联渲染，
> 不往仓库落 HTML/mockup 文件。

## 0. 本轮用户裁定与结论摘要

> 「转码页面重新设计下，要和下载界面一样的样式，设置单独拿出来。之前不是说过要把插件的前端
> 做成共通页面模板吗？但是现在实现完全脱离这个初衷。评估下这个的优先级和问题。然后可以开始计划。
> 我这里有个想法能不能按照在线方式存储转码视频？压缩下，播放的时候走解压传输的流程，
> 碎片也是按照我们的支持方式配置切片，跳过区间支持等等配置方案。」

| 诉求 | 结论 |
|---|---|
| 转码页与下载页同款样式 | **成立**，但不能单独改：必须作为共通模板的首个消费者（否则第三次各写各的） |
| 设置单独拿出来 | **成立**，落设置页 `plugins` 分区，由模板 `form` 布局渲染；不新增一级导航 |
| 插件前端共通页面模板 | **用户第二次提出，属任务丢失**：2026-10-30 已拍板 P1、代码零实现，且本次复述前无 BUG 编号承接 ⇒ 已建 BUG-848 |
| 评估优先级与问题 | 排序见 §1，8 项问题见 §7 |
| 压缩存储 / 解压传输 / 分片 / 在线 | **否决前三层**（实测与代码事实见 §5 / BUG-850）；**采纳有效内核** = 可配置「关键帧间隔 + faststart」作为可寻址粒度 |

**上一轮方案的错误根因**：v4 §3.14 写「转码页结构全部在现有 `transcode-panel` 内」，把档位表、
参数面板、命令预览、资产列表全部塞进转码页，并把「不新建页面」当成「契约隔离」——
只解决了「不新增一级导航」，没有解决「统一样式模板」这个更早的裁定，于是配置与任务流继续混页。
本轮以 v5 撤回该段（见 `docs/design/decisions/unified-format-retention-2026-11-08.md`）。

## 1. 优先级评估（按依赖排序，不重叠）

| 序 | 事项 | 承接档 | 优先级 | 为什么是这个位置 |
|---|---|---|---|---|
| 0 | 共通页面模板（`PageTemplate` 页面壳 + `TemplateRenderer` 四布局 + 动态导航） | BUG-848 | **P0** | 2026-10-30 已裁定 P1 且 2026-10-17 已记「拍板两次从未实施」；是 P1 的硬前置。单独改转码页 = 又一份自写样式，下个插件页还要返工 |
| 1 | 转码页重设计（同款样式 + 设置拆出） | BUG-849 | **P1** | 本轮明确交付，用户可见；但必须在 P0 之后施工，用模板渲染而非改 class |
| 2 | 统一格式留存 / 压缩（v5 方案） | BUG-847 | **P2** | 后端链路与 P0/P1 可并行设计，但它的配置 UI 落点依赖 P1 的设置分区；不先开工 UI |
| 3 | 可寻址粒度参数（关键帧间隔 / faststart） | BUG-850 | **P3** | 两项 ffmpeg 参数，随 P2 的编码链一起落，不单独开工 |
| — | 二次无损压缩存储 / 分片存储（HLS-MSE）/ 在线云存储 | BUG-850 | **否决** | 收益 ≤4% 或零收益，且破坏 `/raw` 的 Range 契约与时间域跳过区间；不做 |

**关键依赖**：P0 → P1 →（P2 的 UI）。P2 的后端（事件契约、bppf 闸门、provenance）
与 P0/P1 无依赖，可在 P0 施工期间继续细化设计，但**不先落 UI 代码**，避免两个版本的转码页打架。

## 2. 现状事实（只列决定方案的几条）

### 2.1 下载页 = 唯一成形的「一套骨架」

| 部件 | 真源位置 |
|---|---|
| 页面留白 | `MainLayout.tsx:498` `view === 'download' && 'overflow-y-auto p-4'` |
| 面板根 | `DownloadPanel.tsx:427` `flex h-full min-h-0 flex-col gap-3` |
| 列表 | `DownloadPanel.tsx:537-579` `VirtualList`（`dl-group-list`，estimate 116、overscan 6） |
| 行骨架 | `domains/download/TaskRow.tsx:8-20`「下载列表的**唯一行骨架**（BUG-570）」；`:113-114` `rounded-lg border bg-surface p-4` |
| 徽标 / 进度 / 按钮 / 选择条 | `ui/badge.tsx:24`、`TaskRow.tsx:171` `Progress tone="success"`、`ui/button.tsx:88`、`ui/selection-bar.tsx:55` |
| 空态 / 错误 / 不可用 banner | `DownloadPanel.tsx:507-525,406-418,495-505` |
| 四件套 | `docs/standards/page-structure-standard.md:17-28`（`status: active`），`ContextBar.tsx:200-207` `page-title` |

配色 token 只在 `styles.css:17-40`：`--color-surface` / `--color-surface-2` / `--color-surface-3`
及 `border-subtle / accent / fg-strong / fg-mid / fg-soft / muted / success / warning / danger`。

### 2.2 转码页脱离真源的实证

`TranscodePanel.tsx:296` 自管 `overflow-y-auto px-4 py-4`；`:355,425` `bg-surface-1`、
`:367,794` `bg-surface-0` —— **这两个 token 在 `styles.css` 未定义**（BUG-790 同型：Tailwind
不产出规则 ⇒ 背景静默失效）。`:429-443,806-826` 裸 `<button>`、`:778-859` 私有 `JobRow`、
`:768-776` 私有 `Field`、`:800` 纯文字状态、三档圆角混用、`text-[10.5px]` 等五档字号。
完整 13 条差异见 **BUG-849** 表格。

配置全部常驻/折叠在任务流同一面板：`:424-459` 预设、`:461-573` 高级参数、`:575-584` 命令预览；
`:75-78` `preset/params/advOpen` 是组件局部 `useState`，**挂载即重置、不可持久化**。

### 2.3 模板已拍板但零实现

`TemplateRenderer` / `PluginPage` / `PageTemplate` / `PageHeader` 在 `tauri-shell/src` **0 命中**；
`domains/plugin-screens/` 不存在；`domains/plugins/` 只有 `TranscodePanel.tsx` 与 `pluginStatus.ts`
且无共享组件目录；`nav/index.ts:40` `ViewId` 仍是 7 字面量联合、未放宽为 `string`；
`MainLayout.tsx:501-560` 无 `PluginPage` 兜底分支。完整拍板链见 **BUG-848** 事实链。

### 2.4 门禁为什么没拦住

`verify/` 中转码页 / 设置页相关脚本**全部只按 `data-testid` 断言**（存在性、textContent、
`aria-expanded`）；全仓唯一检查 `computed style` 与 DOM 骨架的是
`accept_row_uniform_570.cjs:8-16`，且只覆盖**下载页**两来源行。
⇒ 转码页的 class 违规、未定义 token、圆角/字号混用**从来没有任何断言会判红**，
这是「实现完全脱离初衷」能长期存在而无人发现的直接原因。

## 3. 共通页面模板契约（P0 / BUG-848）

### 3.1 两层，不是二选一

| 层 | 职责 | 复用 2026-10-30 已裁定的部分 |
|---|---|---|
| `PageTemplate`（页面壳） | **视觉与结构真源**：页面留白、根容器、四件套 testid、`VirtualList`、通用 `TaskRow` 行骨架、`SelectionBar`、`Badge` / `Progress` / `Button`、空态/错误态/不可用 banner | §3.2「只是类型 → 现有组件的映射，不新建视觉体系」 |
| `TemplateRenderer`（schema → 组件） | 把声明式 JSON 映射到页面壳的组件，四布局 `table / detail / form / dashboard`；组件白名单固定、路径只许 `/api/plugin/:id/*`、不接受可执行 JS | §3.3 模板 Schema 最小集 + §3.4 动态导航 |

内置域「下载」也改用同一 `PageTemplate`，让「下载页是标准样板」从
`docs/page-structure-standard.md:7` 的一句文档变成代码真源。

### 3.2 页面壳的组件/testid 契约（照下载页，不新增语义）

| 槽位 | 组件 | testid 规则 |
|---|---|---|
| 标题区 | `ContextBar`（四件套） | `page-title` 每屏恰好 1；`page-primary-action` ≤1；`page-secondary-info` 只读；`page-filter` ≤1 |
| 主体列表 | `VirtualList` + 通用 `TaskRow` | `${domain}-list`；行 testid 由 `TaskRowProps.testId` 自报（沿用 `TaskRow.tsx:38-77`） |
| 行内 | `Badge` / `Progress` / `Button` | 沿用各域既有前缀（`download-item-*` / `transcode-job-*`） |
| 批量 | `SelectionBar` + `SelectAllButtons` + `RowCheckbox` | `${domain}-batch-*` |
| 空/错/不可用 | 壳统一渲染 | `${domain}-empty` / `-error` / `-unavailable` |
| 配置 | 不在页面壳内，走 `form` 布局 | 设置页 `settings-tab-*`、`data-sec="*"` |

**样式 token 白名单**：`bg-surface` / `bg-surface-2` / `bg-surface-3` / `border-border-subtle` /
`text-fg-strong` / `text-fg-mid` / `text-fg-soft` / `text-muted` / `text-accent` / `text-danger` /
`text-warning` / `text-success`；圆角只用 `rounded-lg`（行卡）/ `rounded-xl`（区块卡，
`section-card.tsx:38`）；字号只用 `text-sm` / `text-xs`；字重 ≤3 档。
**`bg-surface-0` / `bg-surface-1` 一律禁用**。

### 3.3 四布局与设置落点

| layout | 用途 | 本项目首个消费者 |
|---|---|---|
| `table` | 任务/列表（列 + 行动作 + 进度） | 下载页、转码页任务流 |
| `detail` | 键值详情 + 分组 | 下载明细 Sheet |
| `form` | 设置/提交表单（text/password/select/toggle/number） | **设置页 `plugins` 分区的格式转换 + 留存策略卡片** |
| `dashboard` | 卡片 tiles + 统计 + 进度 | 留存策略条四格指标（若需要） |

`SETTINGS_SECTIONS`（`nav/index.ts:240-247`）六项不动；`SettingsPanel.tsx:1587` `data-sec="plugins"`
下新增一张 `SectionCard`，用 `form` 布局渲染全部配置项 → **不新增一级导航**（BUG-314）。

### 3.4 动态导航（最后一步，影响面最大）

`ViewId` 放宽为 `string`，内置域保留常量，插件域 `plugin:<id>`；侧栏 = 内置项 ∪ 注册表里
`enabled && ui.nav` 的插件项；`MainLayout` 加兜底 `<PluginPage pluginId pageId />`。
**施工前必须扫全量 `ViewId` 使用点与导航 testid**（BUG-604 规则：改任一 `data-testid` 前
`grep -rl` 全量并迁移验收脚本），否则验收链整体失效且表现为「脚本找不到元素」。

## 4. 转码页重设计与设置拆出（P1 / BUG-849）

### 4.1 重设计后转码页只保留三段

1. **ContextBar 四件套**：`page-title`（恒在）；主操作 = 「选择素材」；次级信息 = 并发读数
   （`transcode-concurrency`，只读）；过滤 = 任务筛选（`全部 / 格式转换 / 留存`）。
2. **任务流列表**：`VirtualList` + 通用 `TaskRow` 行骨架 + `Badge`（状态/ kind）+ `Progress`
   + 行内 `Button`（取消 / 重试 / 移除）+ `SelectionBar`（批量）。与下载行**逐项 computed style 等值**。
3. **空态 / 错误态 / 不可用 banner** + **一个「设置」入口按钮**（跳设置页 `plugins` 分区）。

页面内**不再有**参数表单、预设按钮、档位表、命令预览、版本路径、输出说明、资产列表。

### 4.2 设置拆出后的配置项清单（全部 `app_setting` 持久化）

| 组 | 内容 | 落点 |
|---|---|---|
| 格式转换 | 4 预设 / 编码器 / 缩放 / 质量 / 速度 / 容器 / 音频 / 硬件解码 / 命令预览 | `settings-tab-plugins` → `data-sec="plugins"` |
| 留存策略条 | 总开关 + 四格指标 + 扫描全库 + 不可用 banner | 同上 |
| 档位表 | 短边 3 带 × 3 档（省空间 / 推荐 / 高画质）+ 每带自定义 | 同上 |
| 闸门与调度 | CRF / capBppf / bppf 保留阈值 / 最小 VMAF·SSIM / 最大产物比 / 窗口天数 / 并发 / 清理开关 / 隔离区天数 | 同上 |
| 可寻址粒度（P3） | **关键帧间隔（秒）** / **索引前置（faststart）** | 同上 |
| 资产出处 | 标题 / 原 `item_id` / TG 出处 / 体积对比 / 状态 / 保留原档 / 恢复 / 重试 | 同上 |

持久化复用 `store.rs:2557-2583` `get_setting` / `set_setting`（`app_setting` KV），
**替换** `TranscodePanel.tsx:75-78` 的组件局部 `useState`。端点契约沿用 v4 §3.13 的 19 行映射，
**不新增端点、不改路径**；进度真源仍是 1.5s 轮询（`TranscodePanel.tsx:124-150`），
SSE 事件只触发一次刷新。

### 4.3 中文说明 → FFmpeg 参数（P3 新增两项，其余见 v5 §3.11）

| 中文说明 | 参数 | 作用 |
|---|---|---|
| 「关键帧间隔（秒）：决定跳过区间与拖动进度的定位粒度，越短定位越准、体积略增」 | `-g <fps×sec>` / `-keyint_min` / `-sc_threshold 0` | 固定 GOP，让 `<video>` 的 `currentTime` seek 落到可预测的关键帧 |
| 「索引前置：把 moov 放到文件头，首帧与回跳不必读取文件尾」 | `-movflags +faststart` | 与 `serve_local_file` 的 `f.seek(start)` + 206 契约配合，减少尾部 Range 请求 |

两者均纳入 `previewRetentionCommand()` 与命令预览，改动实时可见。

## 5. 新构想评估结论（BUG-850，果断不反问）

| 解读 | 事实 | 判定 |
|---|---|---|
| 二次无损压缩 + 播放时解压传输 | 6 组真实视频块 `ratio` **0.9639–1.0043**，视频净荷 ≈1.0 或 >1（bz2/xz 更大）；未编码 rawvideo 对照 0.0469。解压吞吐 390–768 MB/s ≫ 播放码率 0.25–5 MB/s，**性能不是瓶颈**；但单流随机访问 9.11 ms vs 现状 `f.seek` 0.61 ms，且 `bytes=start-` 语义整体失效 | **否决**：省 ≤4%，却要重写 `serve_local_file`（`routes.rs:10397-10539`）的 Range/seek/ETag 契约 |
| 「碎片按支持方式配置切片」= 分片存储 | 本仓 `Block`（1 MiB Range 并发**写入同一文件**）、TG `.part`（断点续传临时载体）、冷转码 fMP4（`pipe:1` → 单 `.mp4`）；**HLS/m3u8/.m4s/MSE/分片索引全仓 0 命中**，`/api/config` 无切片大小项 | **否决分片存储**：本地无带宽收益；要改 MSE、跳过区间从时间域改分片调度、`file_path` 单列与 EE 导出 `fs::copy`（`media.rs:5964-5977`）全破 |
| 在线 / 云存储 | S3/OSS/WebDAV 端点与配置未找到；前端只有 `source.oss/s3` 标签与 `share.comingSoon` | **否决**：无基础设施，且破坏「本地文件夹可读、单一 archive」 |
| 跳过区间配置方案 | 纯时间域：`media.rs:2531-2536` 内容绝对秒、`VideoPlayer.tsx:1595-1695` `timeupdate` 写 `v.currentTime`；`api/media.ts:464-480` 明说「跳过区间是 `<video>` 的 seek 变换，与解码路径无关」 | **已天然支持，无需新机制**；可配置的是「定位精度」 |
| 省空间的正确手段 | CRF22 + bppf 闸门，九组交叉实测 46.41 → 30.34 GiB（省 16.07 GiB / 34.6%，VMAF 94.3–96.3） | **沿用 v5 方案**，不另起炉灶 |

**采纳的有效内核**：把「切片配置」落到本项目真实的支持方式 —— **单文件 + HTTP Range 字节直出 +
MP4 关键帧索引**，即 §4.3 两项可寻址粒度参数。不动 `serve_local_file`、
`media_item_stream`、`VideoPlayer.tsx`、`computePlayedSegments`。

## 6. 分阶段计划（依赖排序，干净不重叠）

| 阶段 | 档 | 交付 | 前置 | 验收 |
|---|---|---|---|---|
| **S0** | BUG-848 | 抽 `PageTemplate` 页面壳（以 `TaskRow` / `VirtualList` / `SelectionBar` / `SectionCard` / `Badge` / `Progress` / `Button` 为唯一组件集）+ 下载页改用它 + 补 `bg-surface-0/1` 禁用门禁 | — | `verify_bug848_page_template.cjs`：下载页前后 computed style 不变；壳组件单一真源静态检查 |
| **S1** | BUG-848 | `TemplateRenderer` 四布局 + schema 白名单 + `/api/plugin/:id/*` 路径限制 + 设置页 `form` 落点 | S0 | `verify_bug848_renderer.cjs`：四布局同 schema 渲染、可执行 JS 注入被拒 |
| **S2** | BUG-849 | 转码页按 `PageTemplate` 重设计（三段结构）+ 设置拆出 + `app_setting` 持久化 | S0,S1 | `verify_bug849_transcode_uniform.cjs` + `_settings_split.cjs`：与下载行逐项等值、转码页无表单、保存后重挂载保留 |
| **S3** | BUG-848 | 动态导航 `ViewId → string` + `plugin:<id>` + `MainLayout` 兜底分支；全量扫 `ViewId` 使用点与导航 testid 并迁移验收脚本 | S1 | 新插件注册后侧栏出 TAB、页面可渲染、前端 `git diff --stat = 0` |
| **S4** | BUG-847 | 留存后端：事件契约广播 → `kind` 分流复用转码队列 → bppf/预检双闸门 → 三重校验 + 隔离区删源 | S2（配置落点） | v5 §3.15 的 15 条反向变异 + S1 `smoke.cjs` |
| **S5** | BUG-850 | 关键帧间隔 / `+faststart` 两项参数接入编码链与命令预览 | S4 | moov 在文件头、关键帧间隔与配置一致、跳过区间/连播/倍速回归全绿 |

每阶段新增 verify 脚本登记 `tauri-shell/verify/MANIFEST.md`；新增 testid 登记
`docs/audit/module-surfaces.md` 与 `docs/standards/ui-entries.md`；端口一律
`_lib_endpoints.cjs::resolve()`；点击只准 testid，**禁模糊文本正则**（BUG-394）。
**本轮不施工**：只出评估、计划与原型，未改任何产品代码、未删任何字节。

## 7. 问题清单（评估部分，8 项）

| # | 问题 | 因果 | 处置 |
|---|---|---|---|
| 1 | **已拍板任务丢失** | 模板写进设计文档但无 BUG 编号 ⇒ 不进索引/门禁/verify/S2 清单，直到用户复述第二遍（BUG-604 同型） | 已建 BUG-848；本档 §6 S0–S3 承接 |
| 2 | **样式真源只是文档与注释** | `docs/page-structure-standard.md:7` 说「下载页为标杆」，但无 `PageTemplate` 实体，四件套只活在 `ContextBar` 与 testid 里 | S0 抽壳，下载页也改用 |
| 3 | **未定义 token 静默失效** | `bg-surface-0/1` 无 `@theme` 定义 ⇒ Tailwind 不产出规则（BUG-790 同型），界面看起来「有背景」其实是继承 | S0 建白名单 + 静态门禁 |
| 4 | **验收验不到样式** | 转码/设置 verify 全按 testid 断言，唯一 computed-style 脚本只覆盖下载页 | S0/S2 新增两条几何/样式断言 + 反向变异 |
| 5 | **配置不可持久化** | `useState` 局部态，挂载重置（D13） | S2 落 `app_setting` |
| 6 | **上一轮归属错** | v4 把配置全塞进 `transcode-panel`，与「设置单独拿出来」冲突 | v5 撤回 §3.14，端点不变只换落点 |
| 7 | **依赖顺序若颠倒会返工** | 先改转码页样式再抽模板 = 再写一份自写样式 | §1 排 P0→P1，S2 硬依赖 S0/S1 |
| 8 | **动态导航影响面** | `ViewId` 放宽为 string 牵动 20+ 使用点、侧栏 testid、验收脚本；BUG-604 曾一次牵动 106 个脚本 | 放最后一步 S3，先 `grep -rl` 全量再迁移 |

## 8. 待拍板项（唯一，三段式）

- **因果**：P0 模板是 2026-10-30 已裁定 P1 却零实现的任务，且是 P1 转码页重设计的硬前置；
  不先做 P0 就改转码页，等于第三次「各写各的」，用户指出的初衷仍不成立。P2 留存的收益
  已由九组交叉实测确认（省 16.07 GiB、VMAF 94.3–96.3），但落地引入「有损重编码 + 删源」
  不可逆动作，且 v4 的施工批准尚未给出。压缩/分片构想已由实测与代码事实否决，不需要再拍。
- **处置**：按 §6 的 S0→S5 顺序施工，S0/S1/S2 先落地模板与转码页/设置重设计，S4 一并接受
  v5 §3.7 的三重校验 + 隔离区删除；S5 仅两项 ffmpeg 参数。播放链、`<video src>`、跳过区间
  时间域语义、单文件 `file_path` 假设全部不动；不新增一级导航；源清理开关默认关可随时停。
  不批准则维持现状，且 46.41 GiB 稳态与转码页样式脱轨都不改善。
- **请求**：请拍「**批准按 §6 计划整体施工（S0→S5，含模板重设计与留存压缩）**」或
  「**仅批准 S0→S2（模板 + 转码页 + 设置），留存压缩暂缓**」。
