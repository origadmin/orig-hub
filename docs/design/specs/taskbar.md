---
status: implemented
topic: ux
module: shell
date: 2026-12-21
decided-by: 用户 2026-12-21 选 A 方案（四类基础能力 + 四类任务栏 + 全槽位固定 + FCL 契约 + 三判据牙齿）；2026-12-21 20:10「OK」确认任务栏 HTML 原型
decided-at: 2026-12-21
landed-in: docs/standards/taskbar-slots.json（槽位登记）；docs/standards/feature-contract/examples/taskbar.contract.json（FCL）；tauri-shell/verify/verify_taskbar_slots.cjs（判据）
superseded-by: —
scope: 任务栏四类基础能力、逐类任务栏需求、固定位置槽位；代码前置规格
enforced-by: tauri-shell/verify/verify_taskbar_slots.cjs（静态+槽位序+牙齿）；scripts/check-fcs.py；scripts/check-docs.py
ref: docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md（A 方案来源）；docs/design/specs/shell-statusbar.md；docs/standards/taskbar-slots.json（位置固定槽位）；docs/standards/status-slots.json（1:1 替换状态位，语义不同）；docs/standards/toolbar-content-standard.md；docs/standards/download-status.md
created: 2026-12-21
---

# 模块设计规格：任务栏（基础能力 / 逐类需求 / 固定位置）

> 本文件是任务栏的**代码前置文档**，依 `docs/standards/module-spec.md` 模板填写。
> 立项原因：用户 2026-12-21 二次 NG「插件支持、显示支持、状态支持、功能划分，这些是任务栏基础需求……位置占用固定，什么在哪个位置，需要固定……评估任务栏需求，下载工具任务栏、播放工具任务栏等等，评估任务到底需要什么，而不是受到当前实现影响」。
> 上一版把"插件重启/调试"当错位模块动作移出底栏，方向错误，已由 `taskbar-requirements-assessment-2026-12-21.md` 推翻，本档按 A 方案落地。
>
> **2026-12-21 20:10 原型确认收口**：用户「OK」确认 `docs/prototypes/taskbar-status-plugin.html` 为任务栏唯一目标态，冻结解除，本档恢复为代码前置规格。后续任务栏改动必须先对齐该 HTML 原型；详见 `docs/design/decisions/taskbar-prototype-gate-ng-assessment-2026-12-21.md`。

---

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 任务栏（全局底栏 / 播放栏 / 下载域工具栏 / 标题栏与次级工具栏） |
| 入口组件 | `shell/MainLayout.tsx`（`footer[data-testid=statusbar]`）、`components/media/PlaybackStatusBar.tsx`（`viewer-status-bar`）、`shell/ContextBar.tsx`（`context-bar`）、`components/ui/secondary-toolbar.tsx` |
| 关联文件 | `shell/PluginStatusPill.tsx`、`shell/StatusBarDebug.tsx`、`shell/LibraryReadout.tsx`、`shell/NotificationCenter.tsx`、`shell/EngineStatusPopover.tsx`、`shell/ContextBarActions.tsx`、`shell/ContextBarSeriesActions.tsx`、`download-engine/crates/orig-daemon/src/activity.rs` |
| 状态 | `implemented`（A 方案落地：槽位登记 + FCL 契约 + 判据） |
| 关联 BUG / 决策档 | `BUG-1305`（任务栏能力矩阵）、`BUG-679`（TG 状态点+重启）、`BUG-836`（播放状态栏）、`BUG-1276`（入库链）、`BUG-1380`（失败显示）；`taskbar-requirements-assessment-2026-12-21.md` |

---

## 1. 模块定位与边界

- **职责**：任务栏是"任务运行环境面板"，不是单纯的"状态读数栏"。它必须提供四类基础能力：插件支持、显示支持、状态支持、功能划分。
- **不做什么**：不在顶栏 `ContextBar` 再渲染全局状态读数（BUG-794）；不在底栏上方再造第二套进度横条（`verify_statusbar_no_progress_strip` / M15）；不把 ffmpeg 逐进程明细塞进底栏（M16）；不为同一事实造旁路摘要（`taskbar-slots.json` 机制）。
- **单一真源**：
  - 连接态：`store/connState.ts`（`useConnState` 唯一渲染点）。
  - 聚合状态：`activity.overview` + `downloadingCount` 单一派生（`main.status`）。
  - 插件态：`tgService`（daemon 真源）。
  - 任务动词：`activity.rs::actions_for()`（download/cache × status → 动词集）。
  - 状态词：`download-status.md` 6 词（下载域）；`shell-statusbar.md` 四数（底栏聚合），两者**显式标注不同用途**，不视为同一事实的两套表达。
- **分层归属**：渲染在 `shell/` 与 `components/media/`（呈现层），数据由 `store/` 与 `domains/` 聚合后单向流入。

---

## 2. 基础需求矩阵（四类能力 = 任务栏必须提供）

| 能力 | 定义 | 落点（代码事实） | 判据 |
|---|---|---|---|
| **插件支持** | 任务栏须反映插件状态并提供可达控制 | `PluginStatusPill`（底栏 TG 点+重启）、`EngineStatusPopover`（连接点展开插件总览）、`plugin-toolbar-row`（插件页） | 底栏 `slot.plugin.tg` 常驻；插件态单一真源 `tgService` |
| **显示支持** | 用户要的信息必须显示出来，缺项即缺陷 | `LibraryReadout`、`viewer-status-file/cache`、入库入口（缺任务映射，见 §5 遗留） | 各显示槽必须有值；`data-slot` 固定 |
| **状态支持** | 状态词统一、单一真源、齐全 | connState、`main.status`、`download-status.md` 6 词、`actions_for()` | 连接态唯一渲染点；状态词不越界 |
| **功能划分** | 每个任务栏有哪些动作、归哪层、由谁派生 | `toolbar-content-standard.md` 三层、`ContextBarActions`、`actions_for()` | 功能/可变按钮不在工具栏；动作由矩阵派生 |

---

## 3. 逐类任务栏需求

### 3.1 全局底栏 `footer[data-testid=statusbar]`
跨视图全局态：连接三态、聚合状态、库占用、插件态、入库入口、调试入口、通知。定高单行 `h-8`（BUG-508），不换行、不溢出。

### 3.2 播放页底栏 `viewer-status-bar`（播放任务栏）
播放上下文：播放文件位置 + 投递形态、缓存进度、缓存文件字节态（BUG-836/1047）。纯展示组件，不自己发请求；本栏不承载播放控制动作（播控在播放器）。

### 3.3 下载域工具栏与任务行
`ContextBarActions`（新建/暂停/开始/清空）+ `DownloadItem` 行头 Badge（6 状态词）+ `IngestGroupRow`/`IngestDetailSheet`。动作由 `actions_for()` 派生，skipped 须逐条反馈（BUG-1305 C3）。

### 3.4 页面标题栏与次级工具栏
`context-bar`（标题 + 输入框 + 固定按钮）与 `*-actions-row`（功能/可变按钮 + 读数），层级白名单见 `toolbar-content-standard.md §3`。

---

## 4. 固定位置槽位

沿用 `docs/standards/taskbar-slots.json` 机制（与 `status-slots.json` 的「1:1 替换+唯一确认」语义不同：本表只固定位置与真源，槽位多为只读展示位、无写入广播）：每个槽位有稳定 id、testIds、renderer、mount、verifier。每项 DOM 带 `data-slot="<槽位id>"` 与 `data-slot-order="<序号>"`，**原位替换，禁止旁路摘要、禁止随意挪位**。

### 4.1 全局底栏槽位（左→右固定序）

| 序 | 槽位 id | 能力 | testIds |
|---|---|---|---|
| 1 | `slot.status.aggregate` | 状态支持 | `main.status`（i18n 模板渲染 span） |
| 2 | `slot.library.readout` | 显示支持 | `files-status-bar` |
| 3 | `slot.plugin.tg` | 插件支持 | `plugin-status-pill` + `restart-plugin-action` |
| 4 | `slot.ingest.entry` | 功能划分 | `tg-cache-manager-entry` |
| 5 | `slot.debug.entry` | 显示支持 | `statusbar-debug` |
| 6 | `slot.conn.state` | 状态支持 | `statusbar-conn` |
| 7 | `slot.notification` | 显示支持 | `notification-bell` |

> 注：M15 已删除全局聚合进度条的派生量与横条（`verify_statusbar_no_progress_strip`），故不设进度槽；A 方案不恢复它。

### 4.2 播放栏槽位（固定三栏）

| 序 | 槽位 id | 能力 | testIds |
|---|---|---|---|
| 1 | `slot.viewer.file` | 显示支持 | `viewer-status-file` |
| 2 | `slot.viewer.progress` | 状态支持 | `viewer-status-progress` |
| 3 | `slot.viewer.cache` | 显示支持 | `viewer-status-cache` |

---

## 5. 数据来源与接口

- 连接态：`useConnState()`（SSE 自身保活，无独立 REST）。
- 聚合状态：`GET /api/activity`（`overview` + `downloadingCount`），经 `useIngestGroups` 等单点聚合。
- 插件态：`tgService`（daemon `GET /api/config` 状态字段）；重启 `POST /api/tg/restart`（daemon 托管）。
- 库占用：`getLibraryStats()`（进入文件域单次拉 + 失效重取）。
- 播放态：`ViewerItem` + `cacheTask` + `nativePlayable`（`MediaViewer` 一次性喂入）。
- 任务动词：`activity.rs::actions_for()`（后端契约下发，前端不另写状态→按钮映射）。

---

## 6. 更新频率与刷新模型

- 连接态 / 聚合状态 / 通知：SSE 主，轮询退避兜底（守 `data-refresh.md`）。
- 库占用：进入文件域单次拉 + 写操作后失效重取，不定时轮询。
- 插件态：`tgService` 由 store 维护，重启后 `refreshTgState()` 刷一次。
- 播放态：`PlaybackStatusBar` 纯展示，不轮询（单一快照）。

---

## 7. 验收判据

- **可核验探针**：`data-slot` / `data-slot-order` 属性 + 各槽 testId；`verify_taskbar_slots.cjs`。
- **正向**：四类基础能力齐全（插件/显示/状态/功能划分各有落点）、槽位按固定序出现、每槽有值、状态词不越界。
- **反向证伪（必须 FAIL+exit1）**：挪位（交换两槽 `data-slot-order`）、删项（删任一槽位属性）、加旁路摘要（在槽位外再造同一读数）、恢复进度横条（`verify_statusbar_no_progress_strip`）。
- **门禁**：`check-docs.py`、`check-fcs.py`、`check-multi-review.py`、`npm run build`。

---

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-21 | A 方案落地：四类基础能力矩阵 + 四类任务栏需求 + 固定槽位（底栏 7 + 播放栏 3）+ FCL 契约 + 判据 | `taskbar-requirements-assessment-2026-12-21.md`、`verify_taskbar_slots.cjs` |

---

## 讨论节点台账

| 节点 | 原话 / 结论 | 落点 |
|---|---|---|
| `TB-1` | 用户「插件支持、显示支持、状态支持、功能划分是任务栏基础需求」⇒ 四类能力不得移出，必须落在任务栏 | §2 |
| `TB-2` | 用户「位置占用固定，什么在哪个位置需要固定」⇒ 固定槽位 + `data-slot`/`data-slot-order` | §4 |
| `TB-3` | 用户「评估任务栏需求，下载/播放等等，评估任务到底需要什么，不受当前实现影响」⇒ 逐类任务栏从需求评估 | §3 |
| `TB-4` | M15 全局进度横条已删且判据锁死，A 方案不恢复；底栏聚合状态用 i18n 四数，与下载域 6 状态词分属不同用途 | §4.1 注、§1 |
