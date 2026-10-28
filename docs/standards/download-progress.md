---
status: enforced（已裁定，代码已落地 2026-10-29）
scope: tauri-shell 下载域（全局进度条 + 任务行 + 选择框）
date: 2026-10-29
enforced-by: 共享组件（components/ui/*）+ verify/ 探针断言
ref: docs/standards/style.md（仅规定选择框尺寸与选择条形态，不覆盖本文件语义）；docs/standards/breadcrumb.md（面包屑 3 固定位 + 禁止词）
---

# 下载进度与选择 设计标准

> 立项原因（用户 2026-10-29）：下载进度条与选择框四类问题，且该区域无书面标准、
> 历次改动反复破坏（"每次改好又破坏，来来回回好几次"）。本文件为「先文档后代码」
> 约束下的标准草案——**定稿前不改动任何代码**，代码改动必须逐条对照本文件落地。

## 0. 现状诊断（证据，逐条对应投诉）

| # | 用户指出的问题 | 当前实现（证据） | 缺什么 |
|---|---|---|---|
| 1 | 总进度条应按**数量** | 已修：`MainLayout.tsx` 改为 `doneTasks/totalTasks` 数量口径（done=completed 数，total=列表任务数），位置/高度不变，tooltip 改「完成 N/M」 | 已落地（2026-10-29） |
| 2 | 子进度条按**下载速度**显示，**当前缺少** | 已修：`DownloadItem.tsx` 进度条同行右侧加**独立速度列**，活跃显示、非活跃隐藏（不再以「—」假绿占位） | 已落地（2026-10-29） |
| 3 | 下载进度与状态划分不清 | `DownloadItem.tsx:240-273` 把 进度条 + 状态 Badge + 速度/ETA/块数文字 全堆在行间；进度条颜色 `bg-accent` 被偷用为唯一视觉重心 | 进度与状态 DOM 未分离、语义混用 |
| 4 | 选择框灰=选了还是没选 | `selection-bar.tsx:121-131` 用原生 `<input type=checkbox className="h-4 w-4 accent-accent">`；未选中=浏览器默认浅灰框，与禁用/加载灰混淆 | 缺「选中 / 未选中」双态清晰的设计 |

## 1. 总进度条（按数量）

- **度量 = 任务数量，不是字节。**
- 分母 `total` = 当前视图 / 筛选范围内的任务总数。
- 分子 `done` = 其中 `status === 'completed'` 的数量。
- 渲染：`width = done / total * 100%`，旁附语义文案「完成 {done} / {total}」（i18n，禁止裸数字，参见 style.md §1 计数语义）。
- **取代** `MainLayout.tsx` 旧的字节口径 `globalProgress`（1GB 与 1KB 文件等同加权，与"数量进度"语义相反），改为 `doneTasks/totalTasks`。
- **位置不变**（用户 2026-10-29 裁定：所有位置已确定、实现已全有，只改数量口径）：保留全局条 `h-0.5`、顶部位置不动，仅把度量从字节换成任务数量、tooltip 改为「完成 {done}/{total}」。

## 2. 子进度条 + 速度列（已定：加列）

- **真身 = 当前任务的字节传输进度** `item.progress`，它天然由下载速度驱动（速度高则填充快）——这就是「子进度」本身。
- **速度可视化**（用户 2026-10-29 裁定：popup 每一行，改成「加列」或「2 行」，不得再抛 A/B）：
  在进度条**同行右侧**加一个**独立速度列**——进度条 `flex-1` 占满，速度读数 `shrink-0` 靠右。
  - 活跃（downloading / 续传中）时显示 `formatSpeed(item.speed)`；
  - **非活跃时整段隐藏**，绝不显示「—」假绿占位（与 BUG-494 同一口径）。
- 速度读数从元信息行移出，进度条与速度归属同一行，进度 / 状态 / 速度三者 DOM 分离（§3）。

## 3. 进度与状态分离（铁律）

- 进度条**只表达传输量**，颜色固定中性强调色（`bg-accent`），**不得随状态变色**（禁止"错误变红条 / 暂停变灰条"）。
- 状态由**独立 Badge**（`DownloadItem.tsx:144` 的 `statusMeta`）承载，与进度条为不同 DOM 节点、固定位置。
- "下载就是下载"：downloading 行的进度条只画下载进度；paused 时进度条停在当前值 + Badge 显「已暂停」，**不要**把条改成别的东西或混进状态文案。
- 速度 / ETA / 块数等传输细节作为进度条**下方独立一行文字**，不与进度条叠合。

## 4. 选择框双态清晰

- 废除原生 checkbox 的默认灰（未选中态与禁用 / 加载灰不可区分，即用户指出的歧义）。
- `RowCheckbox`（`selection-bar.tsx:108-132`）改为自定义样式，仍保持全仓唯一实现：
  - **未选中**：`border-2 border-border-subtle bg-surface`，**无填充、无灰**。
  - **选中**：`bg-accent border-accent`，内嵌白色对勾 SVG。
  - **禁用**：保留渲染、`opacity-50`、描边变浅（style.md §4.1）。
- 命中区 ≥ 36×36（style.md §3）；仍 `accent` 主题色。

## 5. 验收探针判据（落 `verify/`）

- 总进度：读 DOM 得 `done/total`，与 store 的 completed 计数一致；字节口径变量已删除（无残留）。
- 子进度：downloading 行存在 `Progress` 且 `value === item.progress`；速度读数在 downloading 可见、非 downloading 隐藏（探针断言，非恒"—"）。
- 分离：进度条节点与状态 Badge 节点为不同元素（结构断言）。
- 选择框：未选中 computed background 不含 accent 主色填充；选中含；二者差异显著（像素级断言）。

## 6. 裁定结论（2026-10-29，用户直接拍板，不再待定）

1. **总进度条位置**：不动。所有位置已确定、实现已全有，只把度量从字节改为任务**数量**（done/total）。
2. **子进度速度**：popup 每一行，在进度条同行右侧加**独立速度列**（活跃显示、非活跃隐藏），不抛 A/B。
3. **文档**：本次随代码同步落 `docs/standards/download-progress.md`（本文件）与 `docs/standards/breadcrumb.md`；`docs/design/` 索引整理单列任务，不并入本次。
