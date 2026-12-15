---
status: decided
topic: tg
module: engine+shell
date: 2026-12-04
decided-by: 用户（2026-12-04 第四轮 NG「入库面：两条入口 不对. 还有一条查询筛选->走频道单组入库流程」「缓存入库面板(面板设计没有,逻辑没有,对应流程没有)…入库流水线->下载相关(看不到任何一点关联)->媒体库…没有任何有效信息」）
decided-at: 2026-12-04
landed-in: tauri-shell/src/components/media/SeriesDetail.tsx（series-gap-detail）、download-engine/crates/orig-media/src/media.rs（derive_gap_msg_ids / gapMsgIds）、download-engine/crates/orig-media/src/routes.rs（compute_series_gaps 复用）、tauri-shell/verify/verify_bug1276_gap_detail.cjs
superseded-by: —
scope: TG 缓存入库 → 入库流水线 → 下载域 → 媒体库（端到端）
enforced-by: `docs/standards/ingest-dialog-standard.md`（面板 UI）+ `tauri-shell/verify/MANIFEST.md`（判据）
ref: AGENTS.md §3；docs/design/INDEX.md；docs/design/specs/feature-tg.md §9；git-bug BUG-1276
---

# 入库流水线（端到端流程与错误可见性）

> 立项原因（2026-12-04 用户第四轮 NG 第 4 条）：「缓存入库面板(面板设计没有,逻辑没有,对应流程没有),
> 入库流水线->下载相关(看不到任何一点关联)->媒体库(当前大量错误,但是看不到任何导致错误的原因,
> 没有设计,没有方案,没有逻辑,没有任何有效信息). 这些大量缺失的文档和流程,导致了我完全不清楚,
> 到底怎么做的,做的对不对,逻辑对不对.」
>
> 此前 `docs/design/INDEX.md` 把本档标为 **❌ 待补**，只有
> `architecture/ingest-fact-layer-2026-10-13.md`（事实层）与
> `decisions/ingest-pipeline-boundary-2026-10-17.md`（边界），以及面板的 UI 标准。
> **「从哪里进来 → 面板做什么 → 落到哪张表 → 下载域哪里能看到 → 出错了去哪查」这条链从未成文。**
> 本档补的就是这条链；面板的 px 级布局仍以 `ingest-dialog-standard.md` 为准，不重复写。

## 0. 一屏速查

| 问题 | 答案 |
|---|---|
| 入口有几个 | **三条**（规则命中 / 频道内容流 / 查询筛选结果），全部落到同一个入库面板 |
| 面板做什么 | 选目标剧集 + 季 + 起始集，提交一次 `cacheAndIngest`；不下载字节、不播放 |
| 事实落哪 | `cache_task`（`MEDIA_RUNTIME_TABLES`，随库复制不清零）；完成后写 `media_series` / `media_item` |
| 下载域哪里看 | 下载面板的**入库分组行**（与普通下载行同域不同组）；底栏只读状态来自 `GET /api/activity` |
| 媒体库怎么看结果 | 剧集详情「已缓存 N/M」+ 分集字节标志；错误/原因当前**分散**，见 §5（本轮确认的缺口） |
| 组内容没归位怎么看 | 不做详情提示；底层补缓存缺口引擎保留在下载域，详情只表达逐集字节态（§6） |

## 1. 三条入口（不是两条）

| # | 面 | `tgMode` | 入口 testid | 落到哪个组 |
|---|---|---|---|---|
| 1 | 收集规则命中工作台 | `filter:<id>` | `tg-filter-ingest`（勾选后）/ `tg-hit-cache-ingest` | 命中消息所属的 `chatId + groupKey` |
| 2 | 频道内容流 | `channel:<id>` | `bubble-cache-ingest` / `album-cache-ingest` / `tg-link-ingest` / `tg-link-ingest-group` | 当前频道当前单元 |
| 3 | **查询筛选结果** | `search` | `tg-hit-row` 展开后 `tg-hit-cache-ingest`；正文链接卡 `LinkEmbeds.onIngest` / `onIngestGroup` | 按频道标题分组后的**该频道单组** |

三条入口共用 `TgHitRow` / `TgHitDetail` / `LinkEmbeds` / `onBubbleCacheIngest` / `onAlbumCacheIngest`
同一套模板与同一个提交函数。**不存在第三套入库逻辑**；此前 §9 只画两条是漏项，已更正。

## 2. 缓存入库面板：逻辑与流程

面板 UI 原型 / 设计标准 / px 实现表：`docs/standards/ingest-dialog-standard.md`（唯一真源）。
本节只写**逻辑**，两层不重复。

```mermaid
flowchart LR
  A[三条入口之一<br/>提交消息 id 列表] --> B[面板预填<br/>标题=筛选名=剧集名]
  B --> C{目标剧集}
  C -->|新建| D[创建 media_series]
  C -->|已有| E[复用既有剧集]
  D --> F[选季 / 起始集]
  E --> F
  F --> G[cacheAndIngest 一次提交]
  G --> H[cache_task 行]
  H --> I[下载域入库分组行]
  I --> J[引擎取字节]
  J --> K[media_item + media_episode]
```

逻辑判据：

1. **标题同源**：筛选名 = 入库后剧集名，同一字符串（BUG-484）；禁止面板再猜一次标题。
2. **已入库幂等**：字节在盘 ⇒ 后端拦下，不重下、不新建任务行（BUG-308）；前端如实说明，不假成功。
3. **按内容单元入队**：属于相册的单条入库用整组 `unitMessageIds`，避免同组重复落两条（BUG-673）。
4. **目标预填**（BUG-595 / BUG-1378）：同 chat+组再次入库时预选上次剧集；这是预选不是代提交。**筛选入口命中时，若筛选名/默认标题在剧集目录中精确命中，同名剧必须优先于上次记忆**；只有无同名候选时才回落记忆。禁止记忆把筛选入库钉到上次剧集（用户 2026-12-16：「从筛选->入库的，这不应该」）。
5. **归属可修**：已入库内容可用「修正归属 / 重归到剧集」改槽，重下字节不发生（BUG-1168）。
6. **面判定**：入库面零播放（BUG-768）；播放只能从浏览面 `store.openViewer` 发起。
7. **存在即可归入**（BUG-1374，用户裁定）：媒体库里已存在的剧集**全部**可作为入库目标，包含手动创建（`source_key IS NULL`）的剧集。前端不再按 `filingKey` 禁用/过滤；提交带 `seriesId`，引擎把手动剧集钉成 `series-id:<id>` 写进 `cache_task.series_key`，worker 按 id 命中既有剧集（不改标题、不参与 caption 推导与同名去重），目标已删则阻断，绝不另建同名剧；id 不存在 ⇒ 404。手工剧不参与自动同名的规范化查重（`MEDIA-RULES.md` V6）保持不变。
8. **幂等删字节**（BUG-1375）：摘除来源时本地文件已不存在（`NotFound`）视为删除成功，不再报 `os error 2`；真实 IO 错误仍如实带 `bytesError`。

## 3. 入库流水线 → 下载域：关联关系

**唯一事实**：`cache_task` 是入库任务的真源，它与普通下载任务同属下载域、但按组展示。

| 层 | 载体 | 读法 |
|---|---|---|
| 任务事实 | `cache_task.items`（消息 id 列表）+ `groupKey` | `GET /api/tg/cache-tasks` / `GET /api/tg/manifest` |
| 下载域展示 | `DownloadPanel` 的**入库分组行** | 点开看逐条明细；与普通下载行分组不混排 |
| 底栏只读 | `GET /api/activity` 的 `sources[]` | `IngestPopover` 只显示粗状态，**不给取消/删除**（全局层不提供改） |
| 跨域出口 | 「在下载中查看」 | 导航回下载域看明细，不在底栏展开 TG 内部细节（BUG-746） |

**断链风险（本轮确认）**：从底栏「入库流水线」到下载域那一跳只有按钮，没有「这条任务对应哪个剧集 / 哪个组 / 哪几条消息」的可见映射；
文档此前也没写这张表，用户看到的是「入库流水线 → 下载相关，看不到任何一点关联」。§4 给出判据。

## 4. 媒体库结果：错误与原因的可见性

当前事实源（散落，未聚合）：

| 事实 | 端点 / 字段 | 呈现位置 |
|---|---|---|
| 分集有无字节 | `media_item` 的 `hasMediaBytes` | 剧集详情「已缓存 N/M」、分集行 |
| 组是否归位 | `GET /api/media/series/:id/manifest` | `series-gap-inline`（本轮新增明细） |
| 解码不支持 | `decodeUnsupported` / `tg.decodeUnsupported` | 播放器错误态 |
| 转码放弃 | `media.episode.transcodeExhausted` | 播放器 / 转码面板 |
| 内容源判定 | `watermarkVerdict` | 来源行徽标 + 筛选 |
| 任务末次错误 | `GET /api/activity` `sources[].error` / `lastError` | 底栏 popover（只读） |

**确认缺口（不是待裁定）**：这些事实分布在四个面，媒体库侧没有一个「这一集为什么不对」的聚合视图。
用户看到错误但看不到原因链：`cache_task` 状态 → 取字节结果 → 归位结果 → 分集字节 → 解码能力，
中间任一环失败都不在剧集详情留下可读痕迹。

**处置方向（有落点、可直接执行）**：

1. 剧集详情的分集行增加 `data-diagnosis` 只读诊断串，按固定优先级取第一个失败环节：
   `无 cache_task → 取字节失败 → 未归位 → 无字节 → 解码不支持 → 已就绪`。
2. 诊断串的数据来自现有四个端点，不新建表、不新建第五种真相；前端只在已有字段上做**派生**。
3. 判据：构造「有 cache_task 但无字节」的分集，诊断必须报「取字节失败」而不是笼统「无字节」；
   把优先级顺序调换则判红。

## 5. 反向证伪与判据

- **三入口**：任一入口的 testid 消失 ⇒ `verify_bug1275_status_geometry.cjs` 之外的入口门禁必红；
  三条入口必须共用 `onBubbleCacheIngest`，新增第四套函数即违规。
- **面板**：`docs/standards/ingest-dialog-standard.md` §3 px 表逐行可量；按钮高度、季集布局按该表。
- **幂等**：已入库条目再次提交 ⇒ 无新 `cache_task` 行（BUG-308 判据）。
- **错误可见**：§4.4 的优先级诊断必须可反证。
- **门禁**：`npx tsc --noEmit`、`scripts/check-docs.py`、`tauri-shell/verify/MANIFEST.md`。

## 6. 组缺口提示移除记录（BUG-1306）

2026-12-04 的 `ING-2` 曾要求把组缺口降级为详情内联信息行并展开逐条明细。2026-12-08 用户
复报「从来没看到这个需求……已经没有空间了还放这里」，并在冲突回抛后明确裁定
**移除并撤档（Remove and retract）**。

- **撤回**：剧集详情不再渲染组缺口提示、逐条明细与「补录缺失内容」按钮；对应 i18n 文案、
  `ui-entries.md` / `module-surfaces.md` 登记与旧 `verify_bug1276_gap_detail.cjs` 一并撤除。
- **保留**：底层 `derive_gap_msg_ids` / `compute_series_gaps` 仍是补缓存真源，供下载/入库
  修复链路独立调用；本裁定不删除补缓存能力，只撤销详情层的提示与它的专属判据。
- **判据**：`tauri-shell/verify/verify_bug1306_remove_series_gap.cjs` 静态核撤档完成、反向
  装回 UI/文案/规格/判据必红，真浏览器 DOM 读详情零缺口标记与零缺口文案。
- **刻意不做**：不在详情另造旁路摘要、通知或多处并存；「不要这条提示」就是零条提示。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `ING-1` | 入库入口是**三条**，查询筛选走频道单组入库，与频道流共用模板与提交函数 | §1；`feature-tg.md` §9；`TgPanel.tsx` `tgMode='search'` 分支 | 2026-12-04 用户「入库面：两条入口 不对. 还有一条查询筛选->走频道单组入库流程.」 |
| `ING-2` | **已撤回（BUG-1306）**：原要求详情内容缺失标识与逐条明细；用户 2026-12-08 裁定移除并撤档，底层补缓存引擎保留 | 本文 §6 移除记录；`verify_bug1306_remove_series_gap.cjs` | 2026-12-04 用户「虽然没有弹窗需求,但是需要内容缺失标识…考虑了没有?」→ 2026-12-08「从来没看到这个需求…没有空间」 |
| `ING-3` | 面板标准已有但**流程与跨层关联**缺失，本档补端到端链；媒体库错误原因链为确认缺口并给可执行落点 | §2–§4 | 2026-12-04 用户「没有设计,没有方案,没有逻辑,没有任何有效信息」 |
| `ING-4` | 已随 `ING-2` 撤档：原明细口径收敛到后端 `gapMsgIds`；详情明细与专属判据已删，后端 `derive_gap_msg_ids` / `compute_series_gaps` 作为补缓存真源保留 | 本文 §6；`media.rs` / `routes.rs` 后端链路 | 2026-12-04 交付前自查；2026-12-08 BUG-1306 裁定 |
| `ING-5` | 组缺口提示冲突回抛后用户选择「移除并撤档」：UI、文案、入口登记、旧判据一起撤，禁止旁路摘要或多处并存 | 本文 §6；`verify_bug1306_remove_series_gap.cjs`；BUG-1306 `3c7d3bd` | 2026-12-08 用户选择「Remove and retract」 |
| `ING-6` | BUG-1330 的「手动剧集不可选」被用户推翻：存在的剧集必须能入库；按 `seriesId` 钉住目标（`series-id:<id>`），worker 按 id 命中，不新建同名剧 | 本文 §2 判据 7；`ingest-decision-tree-current-2026-11-21.md` §3.3/§4.1/§5.1/§6.5；`routes.rs::enqueue_cache_task_core` / `IngestCtx::ensure_series`；`TgPanel.tsx`；`verify_bug1374_manual_series_filing.cjs` | 2026-12-15 用户「存在且绝对存在的媒体库剧集，无法入库，这是连基础逻辑都不遵守了吗？」 |
| `ING-7` | BUG-1378：筛选入库的目标预选优先级收敛为「同名剧 > 上次记忆」，无同名剧才回落记忆；后端 `seriesId` 钉住语义不变 | 本文 §2 判据 4；`TgPanel.tsx::FilterCacheDialog` 挂载预选；`tauri-shell/verify/verify_bug1378_filter_ingest_target.cjs`；git-bug BUG-1378 `b37da38` | 2026-12-16 用户「可能是没进正确的剧集,但是这不应该,因为是从筛选->入库的?」 |
