---
status: superseded
superseded-by: docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md
topic: ux
module: engine+shell
date: 2026-12-21
author: AI（三视角独立评审）＋主理人汇编
decided-by: 用户 2026-12-21 判「全错」，方向被推翻，本档作废
decided-at: 2026-12-21
landed-in: 无（本档只做设计与逐项对应，未改产品代码）
scope: 入库全流程端到端对应 + 底部任务栏功能划分/模块/显示内容/显示方式重设；含 FCL 能力矩阵与判据方向；不含产品代码实现
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/design/specs/feature-ingest.md；docs/design/specs/shell-statusbar.md；docs/standards/feature-contract/00-STANDARD.md；docs/standards/multi-review.md；git-bug BUG-1305 (e8eb72d)、BUG-1276、BUG-1380
created: 2026-12-21
---

# 入库全流程与底部任务栏：三视角评估与整体设计（2026-12-21）

> 用户原话：「1. 设计整个入库流程，我需要看到对应。2. 底部任务栏需要重新设计，功能划分、模块、显示内容、显示方式，都需要重新设计，当前的实现非常乱，缺陷很大。」
> 本档按 `docs/standards/multi-review.md` 触发 T2（整体设计裁定）+ T4（显式要求评估功能划分/模块/显示内容/显示方式）。
> 三视角独立评审、互不参照；结论汇编成唯一根因与整体方案。**本档只交付设计，不授权改产品代码。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T2 整体设计裁定 + T4 显式要求（功能划分 / 模块 / 显示内容 / 显示方式全量重评） |
| 用户原话 | 「设计整个入库流程，我需要看到对应」「底部任务栏需要重新设计……当前的实现非常乱，缺陷很大」 |
| 查重结论 | 底栏诉求已由 open `BUG-1305`（`e8eb72d`）登记 C1–C6 能力矩阵判据；入库链由 `BUG-1276`/`feature-ingest.md` 成文、失败显示由 `BUG-1380` 覆盖。**本轮不重复开号**，在 BUG-1305 追加设计结论 |
| 取证基线 | `feature-ingest.md` §1–§5、`shell-statusbar.md` §1–§9、`tg-ingest.contract.json`、`activity.rs::actions_for()`、`MainLayout.tsx` footer、`IngestPopover.tsx`、`PluginStatusPill.tsx`、`StatusBarDebug.tsx` |
| 棘轮继承 | M16（底栏不逐条监听 ffmpeg）、BUG-682（入库入口不带状态数字）、BUG-701（状态浮层非模态）、BUG-794（顶栏零状态读数）、BUG-1305 C1–C6 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（入库流程的"对应"为何断裂）

- **链条事实完整但映射不可见**。入库的事实链是完整落地的：三入口（`feature-ingest.md` §1）→ 同一面板 `cacheAndIngest`（§2）→ `cache_task` 真源 → 下载域入库分组行（§3）→ 引擎取字节 → `media_item`/`media_episode`（§2 mermaid）。但 §3 自己记着断链原话：「从底栏『入库流水线』到下载域那一跳只有按钮，没有『这条任务对应哪个剧集 / 哪个组 / 哪几条消息』的可见映射」。用户说的「看不到对应」就是这一跳，不是链断了，是**链的每一环没有对外暴露可对照的键**。
- **错误链散落四端点且无聚合视图**。§4 列明：`hasMediaBytes`（剧集详情）/ `GET /api/media/series/:id/manifest`（组归位）/ `decodeUnsupported`（播放器）/ `transcodeExhausted`（转码面板）/ `watermarkVerdict`（来源行）/ `activity.sources[].error`（底栏浮层）。任一环失败都不在剧集详情留可读痕迹，用户「看到错误但看不到原因链」。`BUG-1380` 只修了「裸内部键当标题」，没修「原因链聚合」。
- **底栏把两类语义混在同一单行**。`shell-statusbar.md` §1 定义底栏职责为「全局、低频、跨视图状态读数」，明确「不提供模块级动作」。但 `MainLayout.tsx` footer 实际常驻 7 类内容：状态串 `main.status`、库占用 `LibraryReadout`、**TG 插件重启 `PluginStatusPill`**、入库入口 `TgCacheEntry`、调试入口 `StatusBarDebug`、连接态 `statusbar-conn`、通知中心 `NotificationCenter`，另加全局聚合进度条。其中「插件重启」是模块级动作，与 `EngineStatusPopover.tsx` 源码注释「底栏不提供任何重启」直接矛盾——`BUG-679` 引入的重启按钮与后来的裁定未收敛。
- **任务动词没有真源约束**。`activity.rs::actions_for()` 已给出能力矩阵（download 五态、cache 三态，两侧均无 delete，TG 无真续传），但 `BUG-1305` C2 指出顶部按钮仍可能用 `activeCount`/`hasPaused` 猜测，`pauseAll/resumeAll` 的 skipped 无逐条反馈。能力真源存在却未成为 UI 派生命源。

### 2.2 V2 规则 / 契约视角（FCL R1/R2/R3 缺口）

- **底栏与任务控制面无机器可读契约**。FCL（`00-STANDARD.md`）现已覆盖 TG 入库（`tg-ingest.contract.json`）、文件管理等，但 `docs/standards/feature-contract/` 下**没有** `statusbar.contract.json` 或 `task-actions.contract.json`。`shell-statusbar.md` 是散文规格，列了 9 个显示项（§2）却不是机器可校验的 `display[]`/`actions[]`。违反 R1（单一真相源）：同一「底栏显示什么」在散文规格和 `MainLayout.tsx` 各写一份，R2 派生不成立，R3 偏离无门禁。
- **入库契约 flow 止于落库，未覆盖可见性**。`tg-ingest.contract.json` 的 `flow.steps` 到「写 media_series / media_item」即止，`data_sources` 只有 S1–S6（提交/查登记/归属/挂图/建剧/水印探测），**没有** `cache_task → 下载域行 → 底栏 sources[] → 媒体库结果 → 错误原因链` 这条可见性链。契约回答了「做什么」，没回答「用户在哪看到对应」。这正是用户「需要看到对应」在契约层的空缺。
- **能力矩阵是现成的最小契约种子**。`activity.rs::actions_for()` 已经是 `TaskKind × status → Vec<Action>` 的纯函数，可直接镜像为 FCL `actions[]` 的 `precondition → endpoint → result` 结构（R1 只认一份：`actions_for()` 为后端真源，契约前端派生物，禁止前端另写一份状态→按钮映射）。`BUG-1305` C1 要求的「能力矩阵」缺的正是这一步 FCL 化。
- **既有规则已给出边界，不需要新造规则**。`shell-statusbar.md` §1/§9、`multi-review.md`、`00-STANDARD.md` 已足以判本轮设计：底栏只放全局读数、模块动作回各自域面、ffmpeg 明细不常驻。当前混乱不是「规则没写」，是「规则没进契约、没进门禁」。

### 2.3 V3 验收判据视角（为何现状判据测不出"乱"）

- **判据只测存在性，不测职责边界**。底栏相关现有判据（`verify_bug451_ctxbar_no_overlap.cjs` 等）测的是「底栏单行不溢出」「连接态唯一渲染点」，没有任何一条断言「底栏零模块动作按钮」「调试入口不常驻」「入库浮层有任务↔剧集映射」。因此 `PluginStatusPill` 重启按钮常驻可以全绿通过。
- **入库链判据缺"可见对应"实值断言**。`feature-ingest.md` §5 的反向证伪覆盖三入口共用提交、幂等、错误优先级，但没有断言「点底栏入库入口后能看到任务对应的剧集/组/消息」。判据把「链在」当成「用户看得见链」，属假绿。
- **能力矩阵无反向牙齿**。`BUG-1305` C6 明确要求：把 cache 任务暴露 pause 按钮、或删掉 skipped 反馈仍判绿，判据必须 FAIL+exit1。该牙齿尚未落地，说明「按能力矩阵派生按钮」目前无法被机器证伪。
- **判据落点必须是真 DOM**。`multi-review.md` V3 与 BUG-1388 教训一致：harness 不得手工构造与真实 DOM 不同的替身。本轮任何底栏判据必须读 `footer[data-testid=statusbar]` 真节点、`IngestPopover` 真浮层、`activity.sources[]` 真响应，注入牙齿须改真源码或真响应后再跑。

---

## 3. 根因归一

三视角共识的唯一根因：**入库链与底栏任务面都缺「机器可读的映射 / 能力契约 + 对应判据」，于是事实存在但用户看不到对应，职责边界只写在散文里、不进 FCL 也不进门禁。** 具体表现为三层同构缺失——

1. **映射层**：`cache_task` 有 `groupKey/chatId/messageIds`，但没有对外暴露「任务 → 剧集/组/消息 → 下载域行 → 底栏 sources[] → 媒体库结果 → 错误原因」的可见映射，用户只能看到按钮跳按钮。
2. **契约层**：底栏显示清单与任务能力矩阵（`actions_for()`）都不在 FCL 单一真相源里，前端各自写状态→按钮映射，模块动作得以混进底栏常驻区。
3. **判据层**：只测存在性与几何，不测职责边界、映射实值、能力派生，反向牙齿缺失，导致「乱」可以被全绿放行。

不是「按钮太多」或「布局没调好」这类单点症状；补一个按钮、挪一个入口都不触及根因，会再次回退。

---

## 4. 整体方案

按层拆解，四层同改才算根治。每层都给出可直接执行的落点，不含「待裁定」空话。

### 4.1 领域层：入库全流程逐项对应表（用户要的"对应"）

| # | 阶段 | 用户动作 / 触发 | 控件（testid） | 页面/域 | 前端模块 | 接口 / 后端真源 | 状态 | 结果 | 失败原因可见性 | 下一步出口 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 入口A 规则命中 | 命中工作台勾选并点入库 | `tg-filter-ingest` / `tg-hit-cache-ingest` | TG 筛选 | `TgFilterPanel` / `TgHitRow` | `tgMode=filter:<id>` | 未入库 | 带命中消息 id 进面板 | 命中无 caption → 面板提示 | 统一面板（#4） |
| 2 | 入口B 频道流 | 气泡/相册/链接卡点入库 | `bubble-cache-ingest` / `album-cache-ingest` / `tg-link-ingest(-group)` | TG 频道 | `TgMediaCard` / `LinkEmbeds` | `tgMode=channel:<id>` | 未入库 | 带当前单元 id 进面板 | 链接解析失败 → 卡片错误态 | 统一面板（#4） |
| 3 | 入口C 查询筛选 | 结果行展开点入库 / 正文链接卡 | `tg-hit-row`→`tg-hit-cache-ingest` / `LinkEmbeds.onIngest` | TG 查询 | `TgHitDetail` / `LinkEmbeds` | `tgMode=search`，按频道标题分组单组 | 未入库 | 带该频道单组 id 进面板 | 同名剧优先于记忆（ING-7） | 统一面板（#4） |
| 4 | 入库面板 | 选目标剧集/季/起始集/编号模式 | `ingest-dialog` 系列 | 浮层 | `FilterCacheDialog` | 剧集目录 GET；面板标准 `ingest-dialog-standard.md` | 待提交 | 目标预填、已入库拦截提示 | 手动剧可选（ING-6）；同名剧优先 | 提交（#5）或取消 |
| 5 | 提交入队 | 确认 | `ingest-confirm` | 浮层 | `cacheAndIngest` | `POST /api/tg/cache/tasks`（S1） | queued | 逐单元入队，组=入库单位，消息号升序 | 部分失败收集 failures 不假成功 | 任务行（#6） |
| 6 | 任务执行 | 自动 | 下载域入库分组行 | 下载 | `useIngestGroups` | `cache_task` 真源（MEDIA_RUNTIME_TABLES） | queued→running→done/failed/cancelled/interrupted | 取字节、写 `media_series`/`media_item` | `sources[].error`/`lastError` | 下载域明细（#7） |
| 7 | 跨域可见 | 底栏点「入库流水线」→「在下载中查看」 | `tg-cache-manager-entry`→`ingest-popover-open-download` | 底栏→下载 | `IngestPopover`→`DownloadPanel` | `GET /api/activity`（sources[]） | 只读聚合 | 导航回下载域看分组行 | **当前缺口**：无任务↔剧集/组/消息映射 | 媒体库结果（#8） |
| 8 | 结果/诊断 | 打开剧集详情 | 分集行 `data-diagnosis` | 媒体库 | `SeriesDetail` | §4 四端点派生，优先级：无 cache_task→取字节失败→未归位→无字节→解码不支持→就绪 | 已就绪/诊断串 | 「已缓存 N/M」+ 分集字节态 | 聚合为一条可读原因（BUG-1380 只修标题，未修链） | 修正归属 / 重试 / 取消 |

**断链点 → 处置（#7 是用户"看不到对应"的落点）**：

| 断链 | 现状 | 处置（待拍板后实现） | 判据 |
|---|---|---|---|
| 底栏入口无任务映射 | `IngestPopover` 只显插件粗状态 | 浮层内加「任务 → 剧集名 / 组 / 消息数 / 阶段 / lastError」只读行，点击跳下载域对应分组行 | L3 真 DOM 读浮层映射行，删映射必 FAIL |
| 下载域行无回跳 | 分组行无「在媒体库查看」出口 | 分组行加剧集名 + 跳详情出口，闭环 #7→#8 | 反向去掉出口必 FAIL |
| 错误链无聚合 | §4 六端点散落 | 分集行 `data-diagnosis` 按固定优先级派生一条串，不新建表 | 调换优先级必 FAIL（feature-ingest §4.3） |

### 4.2 契约层：FCL 补两份单一真相源

| 契约 | 内容 | 真源关系（R1/R2） | 门禁（R3） |
|---|---|---|---|
| `task-actions.contract.json`（新增） | `actions[]`：`kind × status → 允许动词[]`，镜像 `activity.rs::actions_for()`；两侧无 delete、cache 无 pause/resume | 后端 `actions_for()` 为唯一真源，契约为派生物；前端禁止另写状态→按钮映射 | `check-fcs.py` 校 `actions[]` 与 `actions_for()` 逐行一致；注入 pause 给 cache 必 FAIL |
| `statusbar.contract.json`（新增） | `display[]`：显示项 id/widget/fields/source/位置/刷新责任；明确「全局读数」与「模块动作」两类，后者不得进常驻区 | `shell-statusbar.md` §2 为语义源，契约机器化 | `check-fcs.py` 校底栏常驻 testid 集合 ⊆ 契约 `display[]`；多一枚模块动作按钮必 FAIL |
| `tg-ingest.contract.json`（修订） | `flow.steps` 补可见性链（#6→#7→#8）；`data_sources` 补 `GET /api/activity` sources[] 与 `data-diagnosis` 派生源 | 不新建第二份契约，在既有契约补字段 | `check-fcs.py` 校 flow 覆盖三入口 + 可见性链；缺链必 FAIL |

### 4.3 领域层：底部任务栏功能划分 / 模块 / 显示内容 / 显示方式重设

**划分原则**（沿用既有裁定，不新造）：底栏 = 全局、低频、跨视图**只读**状态出口；模块动作回各自域面；常驻区不逐条列任务（M16）。

**常驻区显示项重设表**：

| 类别 | 显示项 | 内容真源 | 显示方式 | 显示位置 | 刷新责任 | 现状 | 目标 |
|---|---|---|---|---|---|---|---|
| 全局读数 | 连接态点+文案 | `useConnState()`（connState.ts） | 11px 圆点+文案，唯一渲染点 | 底栏右 | SSE | 保留 | 保留 |
| 全局读数 | 全局聚合进度 | `doneTasks/totalTasks` | 单行「完成 N/M」 | 底栏左 | SSE | 保留 | 保留 |
| 全局读数 | 下载/入库聚合计数 | `activity.overview` + `downloadingCount` | 状态串 `main.status` | 底栏左 | SSE | 保留 | 保留（须由 `overview` 单一派生，不另算） |
| 全局读数 | 库占用 | `libraryReadout` store | 11px 读数，`stats!==null` 才显 | 底栏左 | 进入文件域单次拉 | 保留 | 保留 |
| 入口 | 入库流水线 | `TgCacheEntry` | 按钮，**不带数字** | 底栏右 | — | 保留 | 保留（浮层补映射，见 §4.1） |
| 入口 | 通知中心 | `NotificationCenter` | 铃铛+角标 | 底栏右 | SSE | 保留 | 保留（角标不被裁切，BUG-1324） |
| 工具 | 调试入口 | `StatusBarDebug` | 常驻按钮 | 底栏右 | — | 常驻 | **移出常驻**：并入连接态浮层的「诊断」页签，按需打开 |
| 模块动作 | TG 插件重启 | `PluginStatusPill` | 常驻按钮 | 底栏左 | — | 常驻 | **移出底栏**，回插件管理域；与 `EngineStatusPopover`「底栏不提供重启」对齐 |

**任务能力矩阵表**（`activity.rs::actions_for()` 真源，逐行对齐）：

| 任务类型 | 状态 | 可接受动词 | 不允许 | 内容真源 | 展示位置 | 刷新责任 |
|---|---|---|---|---|---|---|
| download | downloading/queued/idle | Pause、Cancel | delete、Redownload | `actions_for()` | 下载域行（底栏只聚合） | SSE activity |
| download | resolving | Cancel | Pause（无 worker，BUG-567） | `actions_for()` | 下载域行 | SSE |
| download | paused | Resume、Cancel | delete | `actions_for()` | 下载域行 | SSE |
| download | interrupted/error | Retry、Cancel | delete | `actions_for()` | 下载域行 | SSE |
| download | cancelled | Retry | Pause/Resume | `actions_for()` | 下载域行 | SSE |
| download | completed | Redownload | Retry（覆盖自身=噪音，BUG-322） | `actions_for()` | 下载域行 | SSE |
| cache | queued/running | Cancel | Pause/Resume（TG 无真续传）、delete | `actions_for()` | 下载域入库分组行 | SSE |
| cache | failed/interrupted | Retry、Cancel | Pause/Resume、delete | `actions_for()` | 下载域入库分组行 | SSE |
| cache | 其他终态 | Retry | delete | `actions_for()` | 下载域入库分组行 | SSE |
| 全局批量 | pauseAll/resumeAll | 仅作用于矩阵允许的条目 | 不得覆盖 skipped 条目 | `actions_for()` 派生 | 下载域工具栏 | 点击后逐条反馈 acted/skipped 及原因（BUG-1305 C3） |

**显示方式**：常驻区定高单行 `h-8`、`overflow-hidden`、`text-[11px]`、子元素 `whitespace-nowrap`（BUG-508 保持）；调试/重启移出后左组只剩读数、右组只剩入口+连接+通知，宽窗与 1200px 窄窗均不溢出；浮层非模态（BUG-701）。

### 4.4 判据层：verifier-first（先写牙齿，证红后实现）

| 判据 | 断言 | 反向牙齿（改坏必 FAIL+exit1） |
|---|---|---|
| `verify_ingest_mapping.cjs` | 三入口→面板→任务→下载域→媒体库→诊断串逐跳可见，浮层显剧集/组/消息/阶段/lastError | 删任一映射行、把 lastError 换成裸键 → FAIL |
| `verify_task_actions.cjs`（落 BUG-1305 C1–C6） | 前端按钮集合逐行等于 `actions_for()`；pauseAll/resumeAll 反馈 acted/skipped 与原因 | 给 cache 注 Pause、删 skipped 反馈 → FAIL |
| `verify_statusbar_scope.cjs` | 读真 `footer[data-testid=statusbar]`，常驻 testid 集合 ⊆ `statusbar.contract.json`；零模块动作按钮 | 把重启/调试按钮塞回常驻 → FAIL |
| 几何回归 | 1200×780 下底栏单行不溢出、角标不被裁切、`main.status` 与聚合进度不重叠 | 恢复常驻调试+重启撑宽 → FAIL |

### 4.5 文档层与缺陷关系

- 继承：`feature-ingest.md`（三入口、cache_task 真源、§4 错误优先级）、`shell-statusbar.md`（§1 边界、§9 M16）、`ingest-dialog-standard.md`（面板 px）、`multi-review.md`（本档规则）。
- 合并：`BUG-1305` C1–C6 的能力矩阵诉求在 §4.2/§4.3/§4.4 落地，本档作为其设计附件，不重复开号；`BUG-1380` 的标题修复保留，原因链聚合在本档 §4.1 #8 扩展。
- 修订台账：`feature-ingest.md` 讨论节点加 `ING-8`（可见性链对应）；`shell-statusbar.md` 变更记录加本档；`docs/README.md` 索引同步。

---

## 5. 实施顺序（拍板后）

1. 先落 §4.4 三份判据与牙齿，对当前实现跑必须红（verifier-first）。
2. 落 §4.2 契约并注册 FCS 棘轮；契约与 `actions_for()` 逐行对齐。
3. 按 §4.3 收敛常驻区（调试/重启移出），按 §4.1 补入库可见映射与诊断串。
4. 跑全量门禁 + 1200×780 真栈 + 反向证伪，证据落 `tauri-shell/verify/evidence`。
5. 提交、追加 BUG-1305 评论、更新 CONFIRM 与 README；**本轮不含 bin**（用户未授权）。

---

## 6. 验收口径

- 入库：三入口→面板→任务→下载域→媒体库→诊断串逐跳可对照，浮层显剧集/组/消息/阶段/lastError；删映射必 FAIL。
- 底栏：常驻区零模块动作按钮，调试/重启不在常驻；按钮集合逐行等于 `actions_for()`；1200×780 单行不溢出。
- 门禁：`check-docs.py`、`check-multi-review.py`、`check-fcs.py`、`git diff --check` 全绿；verifier 全部含反向证伪。

---

## 7. 待拍板项

| 选项 | 底栏常驻区处置 | 入库可见映射 | 取舍 |
|---|---|---|---|
| A（推荐） | 保留 5 类全局读数+3 个入口（连接/入库/通知）；调试并入连接浮层诊断页签、TG 重启移回插件域 | 浮层补任务↔剧集/组/消息映射 + 下载域回跳 + 分集诊断串，三份契约+三判据全落 | 改动面覆盖根因三层，收敛后不会回退；动到 `PluginStatusPill`/`StatusBarDebug` 常驻位置，需同步 BUG-679 既有语义 |
| B | 常驻区只删 TG 重启按钮，其余全保留 | 只补浮层映射行，不动诊断串与契约 | 改动最小、最快；但缺契约与判据牙齿，映射仍可能被下次需求挤掉，属半修 |
| C | 常驻区只留连接态+聚合进度+通知（库占用/入库/调试/重启全部移入各自域面） | 全量落映射+诊断+契约 | 底栏最干净；但入库入口从底栏消失，需另找全局入口，改动面最大、回归风险高 |

**推荐 A**：它同时补上映射层、契约层、判据层三处根因，且保留了既有入口位置（不触碰用户已习惯的常驻入口），只把两个"错位的模块动作/工具"移回各自域面，改动可控、可证伪。

---

## 8. 关联

- 规格：`docs/design/specs/feature-ingest.md`、`docs/design/specs/shell-statusbar.md`
- 标准：`docs/standards/feature-contract/00-STANDARD.md`、`docs/standards/multi-review.md`、`docs/standards/ingest-dialog-standard.md`
- 契约样例：`docs/standards/feature-contract/examples/tg-ingest.contract.json`
- 真源：`download-engine/crates/orig-daemon/src/activity.rs::actions_for()`
- 缺陷：`BUG-1305`（能力矩阵，本档设计附件）、`BUG-1276`（入库链）、`BUG-1380`（失败显示）、`BUG-1389`（域分离，前序评审）
