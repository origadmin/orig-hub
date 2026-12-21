---
status: draft
topic: ux
module: engine+shell
date: 2026-12-21
author: AI（三视角独立评审）＋主理人汇编
decided-by: 用户 2026-12-21 选 A 方案（四类基础能力 + 四类任务栏 + 全槽位固定 + FCL 契约 + 三判据牙齿）
decided-at: 2026-12-21
landed-in: commit A 方案实施；docs/design/specs/taskbar.md；docs/standards/taskbar-slots.json（10 槽，与 status-slots.json 的 1:1 替换语义分离）；feature-contract/examples/taskbar.contract.json；tauri-shell/verify/verify_taskbar_slots.cjs + verify_taskbar_slots_live.cjs
scope: 任务栏基础需求（插件支持/显示支持/状态支持/功能划分）+ 逐类任务栏需求评估 + 固定位置槽位；不含产品代码实现
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/standards/status-slots.json（位置固定机制）；docs/standards/toolbar-content-standard.md；docs/standards/download-status.md；docs/design/specs/shell-statusbar.md；docs/design/specs/feature-ingest.md；git-bug BUG-1305 (e8eb72d)、BUG-679、BUG-836
created: 2026-12-21
---

# 任务栏需求评估：基础能力、逐类需求、固定位置（2026-12-21 二次 NG 重做）

> 用户判上一档「全错」，原话：「1. 插件支持，显示支持，状态支持，功能划分，这些是任务栏基础需求。当前混乱，重复，划分不清晰，该显示的没显示。2. 位置占用固定，什么在哪个位置，需要固定。现在非常乱。3. 评估任务栏需求，下载工具任务栏，播放工具任务栏等等，评估任务到底需要什么，而不是受到当前实现影响。」
>
> 上一档 `ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md` 的根本错误：把「插件重启 / 调试入口」当成应移出底栏的错位模块动作，**方向反了**——用户明确定义它们是任务栏的**基础需求**，问题不是"东西太多要移走"，而是"混乱、重复、划分不清、该显示的没显示"，以及"位置没固定"。本档推翻上一档全部结论，从需求出发重做，标旧档 `superseded`。
>
> 命中 `multi-review.md` T1（二次 NG）+ T2（整体设计裁定）+ T4（显式要求）。三视角独立评审。**本档只交付评估与设计，不授权改产品代码。**
>
> **2026-12-21 19:50 原型闸门 NG**：A 方案缺改代码前 Penpot 原型，状态由 `implemented` 暂降为 `draft`。用户确认 `docs/prototypes/taskbar-status-plugin.penpot` 前，本档不得作为产品代码改动依据；详见 `docs/design/decisions/taskbar-prototype-gate-ng-assessment-2026-12-21.md`。

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T1 二次 NG + T2 整体设计裁定 + T4 显式要求（逐类任务栏需求评估、位置固定） |
| 用户原话 | 「全错。插件支持、显示支持、状态支持、功能划分，这些是任务栏基础需求……位置占用固定，什么在哪个位置，需要固定……评估任务栏需求，下载工具任务栏、播放工具任务栏等等，评估任务到底需要什么，而不是受到当前实现影响」 |
| 上一档错在哪 | 把插件重启/调试当"错位模块动作"移出底栏；未做位置固定；只评估全局底栏，未按逐类任务栏从需求评估 |
| 本档口径 | ① 先定义任务栏**基础需求**（插件/显示/状态/功能划分）；② 逐类任务栏评估"任务到底需要什么"；③ 每类每项的**位置固定**；④ 对当前实现逐项找"混乱/重复/划分不清/该显示没显示" |
| 取证基线 | `MainLayout.tsx` footer、`ContextBar.tsx`、`PlaybackStatusBar.tsx`、`secondary-toolbar.tsx`、`PluginStatusPill.tsx`、`StatusBarDebug.tsx`、`DownloadItem`/`IngestGroupRow`、`toolbar-content-standard.md`、`download-status.md`、`status-slots.json`、`activity.rs::actions_for()` |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（任务栏到底要承载什么）

- **任务栏不是"状态读数栏"，是"任务运行环境面板"**。用户列的基础需求四类——插件支持 / 显示支持 / 状态支持 / 功能划分——当前底栏只勉强做了"状态支持"（连接/速度/库占用/聚合进度），插件支持退化为一颗 TG 状态点+重启（`PluginStatusPill.tsx:38-103`）、显示支持缺项（入库任务无剧集/组/消息映射，见 `feature-ingest.md §3` 断链）、功能划分混乱。把插件/调试移出去等于砍掉基础需求，方向错误。
- **存在多类任务栏，各自任务不同，不能一套口径套到底**。取证到至少四类宿主：① 全局底栏 `footer[data-testid=statusbar]`（跨视图全局态）；② 播放页底栏 `viewer-status-bar`（`PlaybackStatusBar.tsx:80`，显示播放文件位置/缓存进度/缓存文件，BUG-836）；③ 下载域工具栏（`ContextBarActions`：新建/暂停/开始/清空）与入库组行/明细；④ 页面标题栏 `context-bar` + 次级工具栏 `*-actions-row`（`toolbar-content-standard.md`）。用户点名"下载工具任务栏、播放工具任务栏等等"，正是要逐类评估。
- **"该显示的没显示"有具体落点**。播放状态栏有播放文件/缓存进度/缓存文件三栏（`PlaybackStatusBar.tsx:85-114`），但"状态支持"四类不齐；全局底栏入库入口无任务映射（`feature-ingest.md §3`）；`download-status.md §1` 定了 6 状态词，但底栏 `main.status` 用的是 i18n 模板占位符四数（`shell-statusbar.md §3`），与下载域状态词不同源——同一"进行中/已完成"两套表达，即"重复 + 划分不清"。
- **插件支持的范围被缩小了**。用户说"插件支持"是基础需求，`EngineStatusPopover`（连接点展开）已有"所有插件 + daemon 三档状态"的总览，但底栏常驻只给 TG 一颗点（`PluginStatusPill`），插件页又有 `plugin-toolbar-row`（`TemplateRenderer.tsx:708`）。三处插件状态/控制各自为政，没有一处是"插件支持"的完整落点，这正是"重复、划分不清"。

### 2.2 V2 规则 / 契约视角（位置固定缺失是机制性根因）

- **位置机制已有先例但未用于任务栏**。`docs/standards/status-slots.json` 已用"id + testIds + renderer + mount + verifier"固定了两处状态位（功能标记徽标、OHC 徽标），要求"原位 1:1 替换、禁旁路摘要"。但底栏/播放栏/下载工具栏的显示项**没有**进这张表——所以"什么在哪个位置"没有机器真相源，改一次布局就漂移一次，用户"现在非常乱"是机制性结果。
- **显示内容分层规则存在但没有覆盖"任务栏"这层**。`toolbar-content-standard.md §3` 白名单只管"工具栏 vs 次级工具栏"的功能/可变按钮归属；`download-status.md` 只管下载域 6 状态词；`shell-statusbar.md` 是散文规格列 9 项。**没有一份**定义"任务栏这一层允许/必须有哪些基础能力（插件/显示/状态/功能划分）以及各自固定位置"。四类能力散在四份文档，谁都能加一项，必然重复与混乱。
- **FCL 覆盖缺口**。FCL（`00-STANDARD.md`）现有 21 份契约覆盖功能，但没有一份 `taskbar.contract.json` 或 `status-bar.contract.json` 把"任务栏显示什么、固定位置、状态真源、插件支持"机器化。R1 单一真相源不成立，R3 偏离无门禁。
- **能力矩阵可复用但定位要正**。`activity.rs::actions_for()` 是任务动词真源（download 五态 / cache 三态、两侧无 delete、cache 无 pause/resume），属"功能划分"的一部分；但它不能替代"插件支持/显示支持/状态支持"。上一档把能力矩阵当全部方案，是以偏概全。

### 2.3 V3 验收判据视角（为何现状判据测不出"乱/重复/缺显示"）

- **只测存在与几何，不测"基础需求齐全 + 位置固定 + 无重复"**。底栏判据（`verify_bug451_ctxbar_no_overlap.cjs` 等）测单行不溢出、连接态唯一渲染点；播放栏判据测三栏存在；没有任何一条断言"四类基础能力齐全""每项在固定槽位""同一状态词不出现两套""插件状态只有一处常驻真相"。因此重复、缺项、位置漂移都能全绿。
- **位置固定无反向牙齿**。`status-slots.json` 有 `verifierSlotAssertions`（如 `episode-source-verdict`），但任务栏项没有对应槽位断言。反向注入：把 TG 状态点挪到右侧、把调试入口从浮层挪回常驻、把缓存进度从播放栏第二栏挪到第三栏——现有判据全绿，说明位置根本没被固定。
- **"该显示的没显示"无判据**。入库任务↔剧集/组/消息映射（`feature-ingest.md §3`）、插件状态总览的可达性、播放栏四项状态齐全，都没有"必须有值"的断言；判据把"控件在"当成"信息显示完整"。
- **判据落点必须是真 DOM**。任何任务栏判据须读真 `footer[data-testid=statusbar]` / `viewer-status-bar` / `context-bar` / `*-actions-row` 节点，注入牙齿须改真源码或真响应后再跑，不得用手工替身（BUG-1388 教训）。

---

## 3. 根因归一

三视角共识的唯一根因：**任务栏没有一份"基础需求 + 逐类需求 + 固定位置"的单一真相源与对应判据，于是四项基础能力（插件/显示/状态/功能划分）散落各处、由每个实现各自决定放哪、显示什么、叫什么，导致混乱、重复、划分不清、该显示的没显示，且位置随每次改动漂移。**

不是"按钮太多/布局没调好"（上一档的错误诊断），也不是"插件重启不该在底栏"（上一档的错误处置）。是**需求层没有定义 + 位置层没有固定 + 判据层没有牙齿**三件事同时缺失。补齐方式是：先把基础需求钉成四类能力矩阵，再逐类任务栏评估各自需要哪些能力，再给每项固定位置槽位，最后用判据锁住"齐全 + 固定 + 无重复"。

---

## 4. 基础需求矩阵（任务栏必须提供的四类能力）

这四类是用户明确定义的**任务栏基础需求**，不是可选、不是可移出。每一类都给出当前落点与缺口。

| 能力 | 定义 | 当前落点（代码事实） | 当前问题 |
|---|---|---|---|
| **插件支持** | 任务栏须反映插件状态并提供可达控制 | `PluginStatusPill`（底栏 TG 点+重启）、`EngineStatusPopover`（连接点展开插件总览）、`plugin-toolbar-row`（插件页） | 三处各自为政；常驻只给 TG 一颗点，其他插件状态要展开才见；无"插件支持"统一落点 |
| **显示支持** | 任务栏须把用户要的信息显示出来，缺项即缺陷 | `PlaybackStatusBar`（播放文件/缓存进度/缓存文件）、底栏 `main.status`、入库入口（无映射） | 入库任务无剧集/组/消息映射（`feature-ingest §3`）；错误链散落四端点；"该显示的没显示" |
| **状态支持** | 状态词统一、单一真源、齐全 | `download-status.md` 6 词、`shell-statusbar.md` i18n 四数、`activity.rs::actions_for()` | 底栏四数与下载域 6 词不同源；同一状态两套表达；插件状态多处 |
| **功能划分** | 每个任务栏有哪些动作、归哪层、由谁派生 | `toolbar-content-standard.md`（工具栏/次级）、`ContextBarActions`（下载动作）、`actions_for()` | V1–V5 存量违规（功能/可变按钮在工具栏）；顶栏与底栏动作归属冲突；按钮由 `activeCount` 猜测而非矩阵派生 |

---

## 5. 逐类任务栏需求评估（从任务出发，不受当前实现影响）

对每一类任务栏，先问"用户在这里要完成什么任务、因此需要显示什么/提供什么"，再对照当前实现找缺口。**不先假设当前布局是对的。**

### 5.1 全局底栏 `footer[data-testid=statusbar]`

| 任务 | 需要的能力 | 当前实现 | 缺口/重复/混乱 |
|---|---|---|---|
| 随时知道引擎/链路是否活着 | 状态支持（连接三态） | `statusbar-conn` 唯一渲染点 | 合规（保留位置） |
| 随时知道整体在忙什么 | 状态支持（下载/入库聚合） | `main.status` 四数 + 聚合进度条 | 四数与下载域 6 状态词不同源（重复表达） |
| 知道磁盘/库占用 | 显示支持 | `LibraryReadout` | 合规（保留位置） |
| 知道插件好不好、能否恢复 | 插件支持 | `PluginStatusPill`（TG 点+重启） | 只有 TG 一颗点；把"重启"当唯一控制，缺插件总览的固定落点 |
| 从任意页进入入库流水线 | 功能划分（入口） | `TgCacheEntry`（无数字） | 入口在，但点开浮层无任务↔实体映射（显示支持缺） |
| 看到诊断/接口调用 | 显示支持（调试） | `StatusBarDebug` 常驻 | 常驻占固定位但低频，与其他读数混排显乱 |
| 收到系统通知 | 显示支持（通知） | `NotificationCenter` | 角标被裁切（BUG-1324） |

### 5.2 播放页底栏 `viewer-status-bar`（播放任务栏）

| 任务 | 需要的能力 | 当前实现 | 缺口/重复/混乱 |
|---|---|---|---|
| 知道当前播的是哪个文件 | 显示支持 | `viewer-status-file`（路径/投递形态） | 合规 |
| 知道缓存到哪了 | 状态支持 | `viewer-status-progress`（cache_task 态） | 与全局底栏聚合进度是两套进度语义，未标同源 |
| 知道缓存文件是否落盘 | 显示支持 | `viewer-status-cache`（文件名/字节在盘） | 合规 |
| 知道播放能力（直连/需兼容副本） | 插件支持/状态支持 | `data-source` + `sourceWord`（`nativePlayable`） | 有，但只在 tooltip/小字，不占固定槽 |
| 播放中需要的动作（暂停/进度/音量等） | 功能划分 | 播放器控件（不在本栏） | 本栏纯展示无动作——是否需要在任务栏承载动作，待拍板 |

### 5.3 下载域工具栏与任务行

| 任务 | 需要的能力 | 当前实现 | 缺口/重复/混乱 |
|---|---|---|---|
| 新建/暂停/开始/清空下载 | 功能划分 | `ContextBarActions`（工具栏，V3 存量违规） | 功能按钮在工具栏（违反 `toolbar-content-standard §3`），待拍板 |
| 看每个任务状态 | 状态支持 | `DownloadItem` 行头 Badge（6 状态词） | 与底栏四数不同源 |
| 入库组行/明细 | 显示支持/状态支持 | `IngestGroupRow`/`IngestDetailSheet` | 与媒体库结果无回跳（`feature-ingest §3`） |
| 批量暂停/继续 | 功能划分 | 顶部按钮 | 未由 `actions_for()` 派生，skipped 无反馈（BUG-1305 C2/C3） |

### 5.4 页面标题栏 `context-bar` + 次级工具栏 `*-actions-row`

| 任务 | 需要的能力 | 当前实现 | 缺口/重复/混乱 |
|---|---|---|---|
| 标识当前页 | 显示支持（标题） | `page-title`（工具栏，BUG-1135 已修） | 合规 |
| 放固定/功能/可变按钮 | 功能划分 | `toolbar-content-standard §3` 白名单 | V1–V4 存量违规待拍板 |

---

## 6. 固定位置槽位设计（用户第 2 点：什么在哪个位置需固定）

沿用 `status-slots.json` 的"槽位 id + testIds + renderer + mount + verifier"机制，给每类任务栏的每项基础能力固定槽位。**槽位固定 = 原位 1:1 替换，禁止旁路摘要、禁止随意挪位。**

### 6.1 全局底栏槽位（左→右固定序）

| 槽位 id | 能力 | 固定位置 | testIds | 真源 | 是否常驻 | 当前位置 |
|---|---|---|---|---|---|---|
| `slot.status.aggregate` | 状态支持 | 左组第 1 | `main.status` | `activity.overview`+`downloadingCount`（须单一派生） | 常驻 | 左1（保留） |
| `slot.progress.global` | 状态支持 | 左组第 2 | 全局进度条 | `doneTasks/totalTasks` | 有任务才显 | 左（保留） |
| `slot.library.readout` | 显示支持 | 左组第 3 | `files-status-bar` | `libraryReadout` store | `stats!==null` | 左（保留） |
| `slot.plugin.tg` | 插件支持 | 左组第 4 | `plugin-status-pill`+`restart-plugin-action` | `tgService` | 常驻 | 左（保留，位置固定） |
| `slot.ingest.entry` | 功能划分 | 右组第 1 | `tg-cache-manager-entry` | — | 常驻 | 右1（保留） |
| `slot.debug.entry` | 显示支持 | 右组第 2 | `statusbar-debug` | — | 常驻 | 右2（保留，位置固定） |
| `slot.conn.state` | 状态支持 | 右组第 3 | `statusbar-conn` | `useConnState()` | 常驻 | 右3（保留） |
| `slot.notification` | 显示支持 | 右组第 4 | `notification-bell` | notification store | 常驻 | 右4（保留） |

**位置固定判据**：每项 `data-slot="<槽位id>"` + `data-slot-order="<序号>"`，判据读真 DOM 断言 8 槽按固定序出现、无缺、无重复、无外来项；把任一槽挪位/删除/加旁路摘要 → FAIL+exit1。

### 6.2 播放栏槽位（固定三栏 + 能力槽）

| 槽位 id | 能力 | 固定位置 | testIds | 真源 |
|---|---|---|---|---|
| `slot.viewer.file` | 显示支持 | 第 1 栏 | `viewer-status-file` | `ViewerItem.localPath`+`nativePlayable` |
| `slot.viewer.progress` | 状态支持 | 第 2 栏 | `viewer-status-progress` | `cache_task` 态（与全局进度标同源关系） |
| `slot.viewer.cache` | 显示支持 | 第 3 栏 | `viewer-status-cache` | `item.hasBytes` |
| `slot.viewer.capability` | 插件/状态支持 | 第 1 栏内固定子槽 | `viewer-status-source` | `nativePlayable` |

### 6.3 下载域 / 标题栏槽位

- 下载域任务行状态槽固定行头 Badge（`download-status.md` 6 词），动作槽由 `actions_for()` 派生、固定行尾。
- 标题栏 / 次级工具栏槽位沿用 `toolbar-content-standard.md §3` 白名单，项固定序按该标准执行；本次不改其内容，仅纳入 `taskbar-slots.json` 统一登记。

### 6.4 槽位登记落地

- 在 `docs/standards/taskbar-slots.json` 的 `slots[]` 登记上述槽位条目（每项含 id/testIds/renderer/mount/verifier/verifierSlotAssertions）。**不塞进 `status-slots.json`**：后者语义是「1:1 替换 + 唯一确认 + 写入广播」，强制 `valueSource`/`writeSource`/`notifier`，而任务栏槽位多为只读展示位、无写入广播，硬填即假绿；两者机制同源（id + 锚点 + verifier）但语义分离，由各自判据守。
- 新增 `taskbar.contract.json`（FCL）作为"任务栏显示什么/固定位置/状态真源/插件支持"的机器真相源，R1 单一来源；`check-fcs.py` 校契约合法性，`verify_taskbar_slots.cjs` 校契约槽位与 `taskbar-slots.json` 一致。

---

## 7. 整体方案（按层，拍板后实施）

1. **需求层**：以 §4 基础需求矩阵 + §5 逐类评估为需求真相源，落 `docs/design/specs/taskbar.md`（新建任务栏模块规格，归并散在四份文档的碎片）。
2. **槽位层**：§6 槽位登记进 `taskbar-slots.json` + `taskbar.contract.json`，固定每项位置与真源。
3. **判据层**：先写三类判据并证红——① 四类基础能力齐全、② 位置固定序无漂移、③ 无重复（同一状态词/插件状态单一真源）；注入牙齿挪位/删项/加旁路摘要必 FAIL+exit1。
4. **实现层**：按判据逐项对齐"混乱/重复/划分不清/该显示没显示"，原位 1:1 替换，不新增旁路摘要。
5. **归档层**：提交、追加 BUG-1305 评论、更新 CONFIRM/README；**本轮不含 bin**（未授权）。

---

## 8. 待拍板项

| 选项 | 范围 | 取舍 |
|---|---|---|
| A（推荐） | 完整落 §4–§7：四类基础能力矩阵 + 四类任务栏逐项评估 + 全部槽位固定 + FCL 契约 + 三判据牙齿 | 同时解决混乱/重复/划分不清/缺显示/位置漂移五个症状的根因，机制性防回退；改动面覆盖需求/槽位/判据/实现四层，需分轮实施 |
| B | 只做全局底栏 + 播放栏的槽位固定与"该显示没显示"补齐，暂不动下载域/标题栏存量违规 | 收敛最快、先解用户最常看到的两栏；但下载域/标题栏的重复与划分不清仍在，属分治非根治 |
| C | 只补"该显示的没显示"（入库任务映射、错误链聚合、插件总览固定落点），不做位置固定 | 直击可见缺口；但位置未固定，下次改动仍会漂移回"非常乱" |

**推荐 A**：用户三条纠正指向的是同一根因（需求/位置/判据三层无真相源），只做其中一层（B/C）会再次回退。A 先落需求与槽位与判据，再分轮实现，可从机制上终结"反复乱"。

---

## 9. 关联

- 推翻：`docs/design/decisions/ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md`（旧档，方向错误，标 superseded）
- 机制：`docs/standards/status-slots.json`、`docs/standards/feature-contract/00-STANDARD.md`
- 标准：`docs/standards/toolbar-content-standard.md`、`docs/standards/download-status.md`、`docs/design/specs/shell-statusbar.md`
- 代码真源：`MainLayout.tsx`、`PlaybackStatusBar.tsx`、`ContextBar.tsx`、`PluginStatusPill.tsx`、`activity.rs::actions_for()`
- 缺陷：`BUG-1305`（能力矩阵/任务栏控制面）、`BUG-679`（TG 状态点+重启）、`BUG-836`（播放状态栏）、`BUG-1276`（入库链）、`BUG-1380`（失败显示）
