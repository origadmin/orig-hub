---
status: decided
topic: tg
module: engine+shell
date: 2026-11-21
decided-by: "用户 2026-11-21：先搞清楚4者关系、从入库点击开始、各选项变因、true/false case、最终流程"
decided-at: 2026-11-21
landed-in: "现状决策树档案；只描述代码当前行为，不改代码、不提修复、不做产品拍板"
superseded-by: —
scope: "TG → 入库 → 下载 → 媒体库 四层对象关系、入库入口、弹窗选项、字段映射、后端/worker 全部分支与最终结果"
enforced-by: "后续讨论入库/媒体库一致性前，先按本文现状分支定位；本文不得夹带修复建议"
ref: "docs/design/architecture/tg-ingest-flow-analysis.md；docs/design/decisions/pipeline-e2e-audit-2026-11-21.md；docs/MEDIA-RULES.md"
---

# 入库决策树：从点击到媒体库的现状（2026-11-21）

> 用户原话：「需求都不清楚，方案拍板全错。『设计全乱』，分层混乱，导致实现跟着错乱。你先搞清楚4者关系，如何入库，从入库点击开始，各个选项修改，导致的变因，逻辑，后续的流程，true/false各个case导致的结果，最终的流程。」
>
> 本文只回答一件事：**当前代码实际怎么走**。不提修复、不提改造、不问拍板。凡「应该 / 建议 / 可考虑」均不写入本文。

## 0. 讨论节点台账

| 代号 | 原话 / 触发 | 本轮结论 | 落点 |
|---|---|---|---|
| D1 | 「需求都不清楚，方案拍板全错」 | 撤回上一轮以修复方案为中心的评估方向，改为纯现状梳理 | 本文全文 |
| D2 | 「从入库点击开始，各个选项修改，导致的变因，逻辑，后续的流程，true/false各个case导致的结果，最终的流程」 | 决策树以用户点击为起点，以媒体库可见结果为终点 | §3–§7 |
| D3 | 「设计全乱，分层混乱，导致实现跟着错乱」 | 先把四层对象及落库表说清，再谈选项 | §1 |
| D4 | 上一档 `pipeline-e2e-audit-2026-11-21.md` 含方案/拍板 | 该档标为 `superseded`，事实取证保留，方案段落不再作为执行依据 | 本文 §8 |
| D5 | 「两者是绝对性一致，不可能存在不一致。入库选的就是媒体库剧集。任何不一致都是错误」 | 用户裁定的是 UI 候选集不变量：入库弹窗选中的剧集行与媒体库剧集墙是同一份全量目录；这不改变 §1.4 里 `TgCacheTask` 无 `seriesId` 的数据结构事实 | 本文 §1.4 注；规格 `docs/design/specs/feature-media-library-visibility.md §1.1` |
| D6 | 「A 必然是 A，不可能 A!=A；A 可以不等于 B（多条同名存在）」 | 标题相同 ≠ 同一实体；同名多条合法共存，合并它们会制造 A!=A。本问题只要求同一 id 在两侧逐条相同 | 本文 §1.4 注；规格 `feature-media-library-visibility.md §1.2` |

---

## 1. 四层对象关系：当前到底是什么

### 1.1 一句话分层

| 层 | 用户口径 | 系统对象 | 真源表 / 字段 | 责任 |
|---|---|---|---|---|
| ① TG | 消息、相册、频道 | `media_message` / TG feed unit | `(channel_id, message_id)` 幂等；`group_id` 表相册；`caption` / `file_name` / `media_type` | TG 同步 + orig-media 落消息行 |
| ② 入库 | 用户点了「缓存入库」 | `cache_task` | `item_key`、`message_ids`、`title_hint`、`series_key`、`series_hint`、编号列、`ingest_plan` | 入队 HTTP + 后台 worker |
| ③ 下载 | 取字节、落盘 | `media_item` + `.blobs` | `source='tg'`、`ref='{chat}:{msg}'`、`content_hash`、`file_path`、`content_type`、`kind` | T0 事实登记 + 字节搬运 |
| ④ 媒体库 | 剧集、分集、来源 | `media_series` / `media_episode` / `media_episode_source` | `source_key`；`UNIQUE(series_id, season, episode_no, episode_part)`；`episode_no_end` | `ensure_series` + `append_slot` |

四层不是四个页面，而是四组表。用户口中同一个「入库」动作，当前会同时涉及 ② 的 `cache_task`、③ 的 `media_item` T0 登记、④ 的 `media_episode` 编入；三者**不是同一时刻发生，也不是同一身份**。

### 1.2 对象关系图

```text
TG message
  media_message(channel_id, message_id, group_id, caption, file_name, media_type)
        │
        │ 用户点击 / 自动归档复用同一入队函数
        ▼
cache_task
  item_key = g:{chat}:{group} | m:{chat}:{msg} | b:{chat}:{first}
  message_ids[] = 本次要处理的消息号（顺序即落位顺序）
  title_hint / series_key / series_hint / numbering / ingest_plan
        │
        │ worker: run_one_cache_task
        ▼
media_item（T0 事实登记，先于字节）
  ref = tg:{chat}:{msg}
  kind / title / description / album_group / content_type
  file_path = NULL → 下载后回填 blob 路径 + content_hash
        │
        ├─ 视频 → media_episode(series_id, season, episode_no, episode_part, item_id, episode_no_end)
        ├─ 同集另一视频 → media_episode_source(episode_id, item_id)
        └─ 图片 → 跟随同组宿主视频，挂 media_episode_image；不成集
```

### 1.3 当前身份口径

| 身份 | 存在哪里 | 作用 | 不作用在哪里 |
|---|---|---|---|
| `item_key` | `cache_task.item_key` | 任务去重 / 单飞 | 不进 `media_series` |
| `ref = tg:{chat}:{msg}` | `media_item` | 条目幂等、T0 登记 | 不是剧集身份 |
| `content_hash` | `media_item.content_hash` | 字节相同判据、备源归并 | 入队时还不知道，下载后才有 |
| `series_key` / `source_key` | `cache_task.series_key` → `media_series.source_key` | 剧集归档轴；`seriesId` 由引擎换成它 | 用户看得见的是 `series.title`，不是键 |
| `dedup_series_key` | `find_series_by_canonical_title` | 自动剧跨频道标题收敛 | 手工剧（`source_key IS NULL`）不参与 |
| `(series_id, season, episode_no, episode_part)` | `media_episode` | 一集槽位唯一 | 撞号时新条目挂 `media_episode_source`，不覆盖主条目 |

### 1.4 「入库任务 vs 媒体库剧集」为什么天然对不上

当前前端任务类型 `TgCacheTask`（`tauri-shell/src/types.ts:506`）没有 `seriesId` / `seriesKey` / `episodeNo`；后端 `CacheTask`（`store.rs:382`）把 `series_key` 等列用于 worker，但任务读视图没有把这些身份投影成前端可对应关系。任务侧看到的是「N 条消息 / done 多少」，媒体库侧看到的是「几部剧 / 几集」。这在当前数据结构下就是两套视图，不存在天然的逐条对账字段。

2026-11-21 后续裁定补的是**候选集一致性**：入库弹窗与媒体库剧集墙都取全量 `media_series`，不再由 `hasBytes` 隐藏整部剧（规格 `docs/design/specs/feature-media-library-visibility.md`）。这解决「11 vs 2」的可见性差异，但不改变两侧没有共同身份字段这一事实。

用户随后把口径抬到**绝对一致**（D5）：当前 UI 已收敛到 `lib/seriesCatalog.ts::loadSeriesCatalog()` 一个取数口，入库弹窗、剧集墙、侧栏计数、详情目标剧候选共用同一份目录；标签/收藏/搜索只是这份目录上的视图过滤。此改动只统一 UI 候选集，**不代表** `TgCacheTask` 与 `media_series` 已获得逐条身份字段——那是 §1.4 描述的数据结构现状。

用户 D6 进一步明确：同名多条是合法的不同实体（A≠B），不得按标题合并；本裁定只要求同一实体在两侧逐条相同（A=A），这与「TgCacheTask 缺 seriesId」是两件事，不能互相替代。

---

## 2. 入库入口清单：用户从哪里点

`POST /api/tg/cache/tasks` 是唯一入队 HTTP 入口；前端共有以下调用点。是否弹「缓存入库」弹窗，决定用户能不能改剧集/编号/季/内容类型。

| 入口 | 代码位置 | 是否弹统一弹窗 | 下发字段 | 备注 |
|---|---|---|---|---|
| TG feed 单条「缓存」 | `TgPanel.tsx::doDownload` | 否 | `chatId`、`messageIds:[msg]` | 无标题/编号/季/类型；后端全默认 |
| TG feed 相册「缓存」 | `TgPanel.tsx::downloadAlbum` | 否 | `chatId`、`messageIds:[...]`、`groupId` | 整组；后端可能补齐组内成员 |
| TG feed 单条/相册「缓存入库」 | `TgPanel.tsx::submitFilterCache` | 是 | 弹窗全部字段 | 可归入已有 / 新建；可建收集规则 |
| 筛选命中面板「入库选中」 | `TgFilterPanel.tsx::ingest` → `onChooseIngestTitle` | 是（由 TgPanel 桥同一个弹窗） | 按组逐次下发；组内缺字节成员优先 | 跨频道拆成多次请求 |
| 下载面板勾选下载 | `DownloadPanel.tsx::downloadSelected` | 否 | 逐条 `chatId` + 单 `messageId` | 不合并任务 |
| 媒体库来源「重新缓存」 | `lib/mediaSources.ts::tgAdapter.recache` | 否 | `chatId` + 单 `messageId` | 原路重新取字节 |

结论：**只有两条入口经过统一弹窗**；其余入口直接走后端默认：`append` + 季 1 + `main` + 无 `landingRows` + 无 `seriesId`。

---

## 3. 点击后第一站：统一入库弹窗

统一弹窗是 `TgPanel.tsx::FilterCacheDialog`。单条、相册、筛选批量复用同一个组件。

### 3.1 打开弹窗时的默认值

| state | 默认值 | 来源 / 作用 |
|---|---|---|
| `query` | `defaultName` | 单条/相册取首条非空 caption；筛选批量取 `filter.keyword \|\| filter.label` |
| `selectedId` | `null` | 随后按「记忆 > 与预填名完全同名」预选 |
| `forceNew` | `false` | 只影响近似同名警告 `dupWarn` |
| `pickedSegments` | `[]` | 勾选拆分片段会改 `query`（标题），不改拆分候选源 `splitBase` |
| `addToRule` | `true` | 默认同时建收集规则 |
| `ruleKeywordDraft` | `null` | 跟随默认：单段标题=标题；多段标题=空 |
| `contentType` | `'main'` | 批级内容类型 |
| `numberingMode` | `'append'` | 展开手动选择时的默认值 |
| `startNo` | `'1'` | custom 起始号输入 |
| `seasonNo` | `'1'` | custom 季号输入 |
| `showNumberingOverride` | `false` | 推断明确时编号区折叠 |
| `seasonMode` | `'latest'` | 默认当前最末季，不是下一季 |
| `order` | `sortIngestOrder(video only)` | 按推断集号排；无提示退时间序；图片不进顺序区 |
| `groupOrder` | `ingestGroups.map(g=>g.key)` | 批量组级顺序 |
| `groupVideoOrder` | 每组视频 messageId 升序 | 批量组内顺序 |

### 3.2 预选已有剧集的 true/false

```text
打开弹窗 → loadSeriesCatalog()（唯一目录真源，等价于全量 listSeries()）
  memoryTitle 命中同名剧？ ── true ─→ selectedId = 记忆剧 id
                         └─ false → defaultName 与已有剧完全同名？
                                      true → selectedId = 那部剧 id
                                      false → selectedId = null（新建候选）
```

`chosen` 的求值：`selectedId` 能找到剧就用它；否则用 `title === trimmed` 的 `exact`；`near` 只是近似同名警告，不自动选中。

### 3.3 已有剧 / 新建二选一

| 用户动作 | 前端 branch | 提交结果 |
|---|---|---|
| 点选已有剧 | `chosen != null` | `seriesId = chosen.id`；`title = chosen.title`；`chosen.filingKey` 为空的手动剧集**同样合法**（BUG-1374），引擎按 id 钉住目标；id 不存在则 404，不静默新建 |
| 手填标题且未选剧 | `chosen == null` | 不发 `seriesId`；`title = trimmed`；`seriesHint = title`；键由 worker 按 caption/group 推导 |
| 标题为空 | `trimmed == ''` | 前端阻止提交 |
| 近似同名但未选 | `dupWarn = true` | 仅显示警告；`forceNew`/继续提交由用户决定 |

---

## 4. 弹窗每个选项如何变成请求字段

### 4.1 `IngestChoice` → `POST /api/tg/cache/tasks`

| 弹窗状态 / 操作 | `IngestChoice` 字段 | 实际下发字段 | 变因说明 |
|---|---|---|---|
| 标题框 | `title` | `titleHint`、`seriesHint` | 标题同时作条目兜底标题与新建剧名；`seriesHint` 不参与算键 |
| 选已有剧 | `seriesId` | `seriesId` | 引擎在入队前换成归档键；手动剧集（`source_key IS NULL`）改钉 `series-id:<id>`，worker 按 id 命中；剧不存在 ⇒ 404，不新建 |
| 添加到收集规则 | `addToRule` | 不进 HTTP；由 `TgPanel.submitFilterCache` 决定是否建 monitor filter | `false` 或关键词空 ⇒ 不建规则 |
| 规则关键词 | `ruleKeyword` | 不进 HTTP | 单段标题默认取标题；多段默认空；空 ⇒ 不建规则 |
| 内容类型 | `contentType` | `contentType` | 默认 `main`；可 `pv/pt/trailer/special/omake/other` |
| 编号方式 | `numbering.mode` | `numberingMode` | `byTitle` 在提交时映射成 `fromStart`；绝对落位在 `landingRows` |
| 自定义起始号 | `numbering.startNo` | `numberingStart` | 仅 `custom` 有效；后端要求 ≥1 |
| 目标季 | `numbering.season` | `seasonNo` | 由季模式求出；后端过滤 <1 |
| 顺序区上/下移 | `orderedMessageIds` + `landingRows` | `messageIds` 顺序 + `landingRows` | 传入顺序 = worker 落位顺序 |
| 逐行改 EP | `landingRows[].episodeNo` | `landingRows` + `episodeOverrides` | 新后端读 `landingRows`；`episodeOverrides` 是兼容派生 |
| 批量组上/下移 | `groupOrder` | 不进 HTTP | 决定 `TgFilterPanel` 逐组调用次序 |
| 批量组内上/下移 | `groupVideoOrder` | 各请求的 `messageIds` 顺序 | 决定每组 worker 的相对顺序 |
| 图片 | 无独立目标 state | 不写 `photoTargets` | 图片按宿主视频落位；worker 仍兼容旧任务的 `photoTargets` 字段但忽略其目标 |

### 4.2 季号怎么算

```text
seasonMode = custom  → max(1, 手填 seasonNo)
seasonMode = latest  → 已选剧已有季号最大值；没有则 1
seasonMode = append  → 已选剧已有季号最大值 + 1；没有则 1
未选剧              → 1
```

`epMaxInSeason` 来自 `getSeries(chosen.id)` 返回的 episodes，只看 `season === effSeason` 的最大 `episodeNo/episodeNoEnd`；没有选剧时为 0。

### 4.3 编号方式怎么推断与展开

```text
hasHints        = 本批视频标题/文件名解析出集号提示
collidesExisting= hasHints && 已选剧 && minHint <= 目标季已最大集
chosenNoHint    = 已选剧 && !hasHints
contiguous      = 提示号连续（区间展开后判断）

inferredNumbering =
  hasHints
    ? (已选剧 && 目标季已有集 ? append : byTitle)
    : (已选剧 ? append : fromStart)

numberingAmbiguous = collidesExisting || !contiguous || chosenNoHint
numberingExpanded  = showNumberingOverride || numberingAmbiguous
effNumbering       = numberingExpanded ? 用户选的 numberingMode : inferredNumbering
```

也就是说，编号区折叠不代表没有编号方案；折叠时系统按上面规则推断。只有在撞号、不连续、选了已有剧却没有任何集号提示，或用户手动展开时，才使用用户选的模式。

### 4.4 `landingRows` 四种模式的最终集号

`buildLandingRows()` 是弹窗读数、逐行徽标、提交落位的同一真源。

| 模式 | 视频最终集号 | 集号提示的作用 | 撞号 / 重复提示 |
|---|---|---|---|
| `append` | 目标季 `epMax + 1` 起递推；目标季为空且有提示时用提示最小号，否则从 1 | 只决定相对顺序、区间跨度、同号切分 | 同提示多个视频落 `EP n` 的 part 1/2；区间平移到追加起点 |
| `byTitle` | 标题集号就是绝对集号 | 绝对落位 | 同提示多视频落 part 1/2；`13-14` 区间多视频落 13/14 |
| `fromStart` | 从 1 按传入顺序递推 | 忽略绝对集号 | 顺序由 `orderedMessageIds` / `groupVideoOrder` 决定 |
| `custom` | 从 `startNo` 按传入顺序递推 | 忽略绝对集号 | 同上 |
| 手改某一行 | 该行 `manual=true`、`episodeNo=手填值` | 后续未手改行从新值 +1 续 | 已手改行保留 |
| 上下移 | 交换两行的 `episodeNo/part` | 不改变 messageId | 同时改 `order` |
| 图片 | `episodeNo=0` | 不占集 | 归宿主视频 |

后端 enum 仍只有 `append / from_start / custom`；`byTitle` 下发时被改成 `fromStart`，但 `explicitNumbering=true` 时后端以 `landingRows[].episodeNo` 为准。

---

## 5. 入队侧：HTTP → `cache_task` 的全部 true/false 分支

入口：`enqueue_cache_task_core()`。以下按代码执行顺序展开。

### 5.1 校验与整理

| 条件 | true | false |
|---|---|---|
| `messageIds` 为空 | 400，请求结束 | 继续 |
| `contentType` 非法枚举 | 422，请求结束 | 继续 |
| 传了 `groupId` 且引擎知道该组更多成员 | `messageIds` 被补齐成整组（含已下载成员） | 保持传入集合 |
| 传了 `seriesId` 且本请求没有 `seriesKey` | 查 `series_filing_key(seriesId)`：有非空键 ⇒ 作为 `filingKey`；空键（手动剧集）⇒ `filingKey = series-id:<id>`（BUG-1374）；剧不存在 ⇒ 404；DB 错 ⇒ 500 | 不查 `seriesId`，沿用请求里的 `seriesKey` 或空键 |

`taskKey` 是引擎内部字段：只有 `g:` / `b:` 前缀接受；前端传其他值一律 422。前端常规路径不传，于是键为 `g:{chat}:{group}` 或 `m:{chat}:{msg}`。

### 5.2 去重：是否真的新建任务

```text
active_cache_task_covering(chat, messageIds)
  ├─ Some：已有活跃任务覆盖 → 跳过「历史认领」检查
  └─ None：
       claimed_messages(chat, messageIds)
         ├─ 全部已登记 && 全部字节在盘
         │    → ensure_ingested_archive_task() 补一条终态 done 归档行（如无）
         │    → apply_ingest_content_type()
         │    → 返回 { alreadyIngested: true }
         ├─ 全部已登记 && 部分字节丢失
         │    → requeue_task_covering(缺字节消息) 复位最近任务
         │    → apply_ingest_content_type()
         │    → spawn_cache_task()
         │    → 返回该任务
         └─ 部分/全部未登记 → 走常规建任务
```

`alreadyIngested=true` 分支不会再写本次的 `seriesId`、编号、`landingRows`，也不会起新 worker；只按本次选择覆写 `content_type`。

### 5.3 常规建任务：只有 `created == true` 才写选择项

| 请求字段 | 写入 `cache_task` | 条件 |
|---|---|---|
| `titleHint` 非空 | `title_hint` | 仅新建；复用活跃任务不覆盖 |
| `filingHint` 非空 | `series_hint` | 仅新建 |
| `filingKey` | `series_key` | 仅新建；可为空 |
| `numberingMode / start / season` | `ingest_numbering / ingest_start_no / ingest_season` | 仅新建；`append` 且季 1 时不写，视为默认 |
| `episodeOverrides` 非空 | `ingest_episode_overrides` | 仅新建 |
| `landingRows` 非空 或 `photoTargets` 有值 或 `explicitNumbering` | `ingest_plan` JSON | 仅新建；复用不覆盖 |
| 以上都写完 | `spawn_cache_task(task.id)` | 仅新建 |

因此，用户复用了一个已有活跃任务时，本次弹窗里选的剧/季/编号/顺序**不会改变那个任务**。

### 5.4 入队时刻的 T0 登记

建任务后，后端在后台协程里执行 `register_enqueued_items()`：

1. 每条消息先 `register_media_item_t0()`，此时 `file_path=NULL`，条目先可见；
2. `ensure_message_rows()` 补 TG 消息行；
3. 再 `register_media_item_t0()` 一次，用 caption / 组 caption / 文件名补强标题、kind、介绍；
4. `apply_ingest_content_type()` 写批级 `content_type`。

条目标题当前链条：

```text
titleHint（筛选文字）
  → 本条 caption 首行
  → 组内 caption 首行
  → 文件名
  → 图片兜底
  → 空串
```

剧集标题另一条链条：

```text
seriesHint（弹窗里的剧名）
  → caption 规范化剧名
  → 频道名 · 日期
```

其中 `seriesHint` **只当名字，不算身份键**。

---

## 6. Worker：从任务到剧集/分集/字节

入口：`run_one_cache_task(task_id)`。任务状态由服务端持有；刷新/关页面不中断。

### 6.1 预扫 `IngestCtx::prepare()`

| 动作 | 结果 |
|---|---|
| `ensure_message_rows` | 补齐消息元数据行；失败不阻断 |
| `group_caption_parts` | 取组级 caption 首行/正文，剧集与条目共用 |
| 扫 `task.message_ids` | `slot_msgs` = 非照片消息；`has_video` = 是否含 video |
| 还原 `ingest_plan` | `landingRows` → `plan_overrides` / `episode_parts` / `episode_ends`；优先于旧 `episodeOverrides` |
| 还原编号列 | `from_start` / `custom(n)` / 缺省 `append`；季号缺省 1 |
| `series` / `series_blocked` | 初始 `None` / `false` |

### 6.2 每条消息的分支

```text
for msg_id in task.message_ids（正序）
  ├─ 已取消 / 任务非活跃 → finish()，清取消令牌，退出；已登记事实不回滚
  ├─ 更新 progress(currentId)
  ├─ 取 media_type / caption；缺行时 RPC 补
  ├─ cached_path 命中
  │    → register_item（幂等）
  │    → register_slot（剧集编入）
  │    → backfill_item_bytes（回填已有字节路径）
  │    → done += 1，continue
  ├─ 未缓存
  │    → register_item（T0）
  │    → register_slot（先编入，后下载）
  │    → file_uid 命中已有 blob
  │         → backfill_item_bytes_with_blob（只加引用，不重下）
  │         → done += 1，continue
  │    → cache_one_bytes + 取消令牌竞速
  │         ├─ 取消 → finish()，退出
  │         ├─ 成功 → mark_downloaded → backfill 路径/hash/size → hash 归并分支 → done += 1
  │         └─ 失败 → 记录该条失败，继续下一条；不在此落任务终态
  └─ 循环结束 → finish() → 落一次终态（全成 done；有失败 failed + 汇总）
```

### 6.3 `register_slot()` 的 true/false

| 条件 | 结果 |
|---|---|
| `kind == photo` | 走 `register_photo_slot()`，不成集 |
| `kind != video`（file/audio 等非照片） | 只保留 `media_item`，不成集 |
| `kind == video` | 取 `caption_range()` → `append_slot()` |
| 目标视频已登记且本组有图片挂起 | 立即 `attach_photo()` 到该视频所在集 |
| 目标视频尚未登记 | 图片进 `pending`，等目标登记时再挂 |

图片规则当前是：

- `photoTargets` 已退役；旧任务里的值只反序列化兼容，不参与决策；
- 组内无 video ⇒ 图片只在库内登记，不成集、无挂图；
- 组内有 video ⇒ 图片归它前面最近的非照片消息；组首图片归组内首个非照片消息；
- 挂图目标是该非照片消息所在 `media_episode`。

### 6.4 `caption_range()` 的集号提示

```text
本条 caption 解析区间
  → 解析不到则本条 file_name 解析区间
  → 只取起点 (start,start)，终点一律丢弃
  → 仍解析不到 => None，交给 append/顺序递推
```

前端 `parseEpisodeRange()` 认 `S..E..`、`第N集`、`EPN`、`NN-MM集` 等形态；后端 `parse_episode_range` 用同一语义判区间。

### 6.5 `ensure_series()`：剧集身份决策树

入口：`append_slot()` 第一步；`series_blocked=true` 时本任务后续所有视频都不再尝试建剧/落位。

```text
已有 self.series ?
  ├─ true → 直接复用
  └─ false：
      series_blocked ? → true → return None

      task.series_key 以 `series-id:` 开头（BUG-1374 按 id 钉住手动剧）?
        ├─ true：parse id；非法 / 剧已不存在 / 查询失败 → series_blocked=true，return None
        │        剧存在 → 直接复用该 id；series_fresh=false；不改标题、不进同名去重
        └─ false → 下方 source_key 路径

      task.series_key 非空 ?
        ├─ true：
        │   find_series_by_source_key(filing)
        │     ├─ 命中 → 复用；series_fresh=false
        │     ├─ 未命中 && is_series_removed(filing) → series_blocked=true，return None
        │     ├─ 未命中 && 无墓碑 → 记日志，回退 caption 推导
        │     └─ 查询出错 → 记日志，回退 caption 推导
        └─ false → 直接 caption 推导

      caption 推导：
        title,desc = group_caption_parts()
        norm = normalized_series_name(title 首行)
        displayTitle =
          seriesHint 非空 ? seriesHint :
          norm 为空      ? "频道名 · 日期" :
                           norm
        key = episodic_group_key(chat, norm, 权威 groupId, firstMsg)

      find_series_by_source_key(key)
        ├─ 命中 → 复用；占位标题且 norm 有真名时回填标题；series_fresh=false
        └─ 未命中：
            is_series_removed(key) ? → true → series_blocked=true，return None
            find_series_by_canonical_title(norm_key)
              ├─ 命中 && 命中剧有 filingKey && 该键有墓碑 → series_blocked=true，return None
              ├─ 命中 && 无墓碑 → 复用已有自动剧；series_fresh=false
              └─ 未命中 / 查询失败 → create_series(displayTitle, desc, "series", key)
                    ├─ 成功 → series_fresh=true
                    └─ 失败 → series_blocked=true，return None
```

`episodic_group_key()` 当前口径：

```text
norm 非空 → tg:named:{chat}:{norm}
norm 空 && 有 groupId → tg:group:{chat}:{groupId}
norm 空 && 无 groupId → tg:msgs:{chat}:{firstMsg}
```

`find_series_by_canonical_title()` 只在自动剧（`source_key IS NOT NULL`）里按 `dedup_series_key()` 比较；手工剧不参与。

### 6.6 `append_slot()`：集号落位决策树

```text
ensure_series() 成功 ?
  └─ false → 本条不落位，字节仍可下载，item 可存在于库内但不在剧集视图

override_no = episode_overrides[msg_id]
part        = episode_parts[msg_id] ?? 0
end         = episode_ends[msg_id]

numbering != Append || override_no 有值 ?
  ├─ true：
  │   slot_seq += 1
  │   no =
  │     override_no 有值        → override_no
  │     FromStart               → slot_seq
  │     Custom(start)           → start + slot_seq - 1
  │   episode_id_of_no_part / episode_id_of_no(sid, season, no, part)
  │     ├─ 已存在 → attach_episode_source(ep_id, item_id)
  │     │            → 本条成为该集来源，不改主条目
  │     └─ 不存在 → add_episode_with_part_ranged / add_episode_ranged
  │                  → 新建 S{season}E{no}P{part}；带 end 时写 episode_no_end
  └─ false（Append 且无 override）：
      append_episodes_ranged(sid, season, [(item_id, caption_range)])
        ├─ Ok(n>0) → 已落位；若刚建剧则 series_fresh=false
        ├─ Ok(0) 且刚建剧且 item 已被认领/墓碑 → 保留 fresh，让后续条目继续尝试
        ├─ Ok(0) 且其他情况 → rollback_series()（低层删空壳，不删墓碑），series_blocked=true
        └─ Err → rollback_series()，series_blocked=true
```

`rollback_series()` 之后 `series=None`、`series_fresh=false`、`series_blocked=true`；本任务后续视频都进不了剧集视图，但字节路径仍继续。

### 6.7 字节落盘后的 hash 分支

| 条件 | 结果 |
|---|---|
| `explicitNumbering=true` | `attach_same_hash_as_source_only()`：同 hash 只挂备源，不删原集、不回收/重排集号 |
| `explicitNumbering=false` | `merge_duplicate_episode_by_hash()`：命中同内容时按旧路径归并，可能删原集并重排后续集号 |
| T0 登记失败但下载成功 | 退到 `import_cached_file()` 再导入一次 |
| 下载后 hash 写入失败 | 记日志，不阻断本条 done |

---

## 7. 最终流程：一次「缓存入库」完整路径

下面把 §3–§6 合成一条最终流程；这是本文的唯一结论路径，不含任何改动建议。

```text
1. 用户点击
   ├─ 直接缓存类入口 → 不带弹窗字段，直接 POST
   └─ 缓存入库类入口 → 打开统一 FilterCacheDialog

2. 弹窗内求值
   query / chosen / addToRule / ruleKeyword / contentType
   seasonMode → effSeason
   hints + chosen + epMax → inferredNumbering → effNumbering
   landingRows = buildLandingRows(...)

3. 提交
   chosen 有 filingKey → seriesId；否则新建 → title/seriesHint
   byTitle → fromStart（后端枚举兼容），绝对集号在 landingRows
   explicitNumbering=true（弹窗路径恒真）

4. 入队
   校验 → 组补齐 → seriesId 换 filingKey → 去重
   ├─ 已入库且字节在盘 → alreadyIngested；只覆写 content_type
   ├─ 已入库但字节丢失 → 复位旧任务补字节
   └─ 常规 → 建 cache_task → 写 title/series/numbering/plan → spawn worker

5. 入队后登记
   media_item T0（file_path=NULL）→ 补消息行 → 补强标题/kind → 写 content_type

6. worker 逐条
   ├─ 先 register_item（幂等）
   ├─ 再 register_slot（视频编入；图片随宿主；非视频不成集）
   │    └─ ensure_series → append_slot → media_episode / media_episode_source
   ├─ 取字节（已缓存/file_uid 复用/网络下载三选一）
   ├─ 回填 file_path + content_hash + size
   └─ hash 归并（显式编号不重排；非显式允许重排）

7. 终态
   全成 → cache_task.status=done
   有条目失败 → status=failed + 失败汇总
   取消 → status=cancelled；已登记事实不回滚
   最后展示：
     media_item      → 内容条目可见
     media_series    → 剧集实体（是否建出取决于 ensure_series 分支）
     media_episode   → 分集槽位（是否落位取决于 append_slot 分支）
     episode_source  → 同集多来源
```

### 7.1 「入库后找不到」在当前流程中对应哪几处

只描述现象对应的分支，不给处理办法：

| 用户现象 | 当前流程中可能落到的分支 |
|---|---|
| 任务 done，但媒体库剧集里没有 | `ensure_series` 命中墓碑 / 建剧失败 / `series_blocked=true`，字节仍下载，`media_item` 存在但无 `media_episode` 挂靠 |
| 剧集存在但某集没有 | `append_slot` 返回早、T0 登记失败、`kind!=video`、或被 hash 归并到另一集 |
| 入库显示多、媒体库显示少 | 任务视图计的是 `messageIds/done`；媒体库视图计的是 `media_series/media_episode`。`TgCacheTask` 无 `seriesId`，当前没有逐条对应字段 |
| 「唯一源内容不对」 | 条目标题链条中 caption 缺失时退到文件名/组标题；剧集名与条目标题走两条链条 |
| 同名剧多条 | `episodic_group_key` 含 `chat_id`；跨频道同名会各建自动剧，之后才由 `find_series_by_canonical_title` 在自动剧范围内收敛 |

---

## 8. 与上一档的关系

`docs/design/decisions/pipeline-e2e-audit-2026-11-21.md` 中的真库只读取证仍可作为历史事实；其「修复方案 / 优先级 / 拍板项」不再作为执行依据。上一档状态已改为 `superseded`，`superseded-by` 指向本文。本文取代的是**拍板与方案部分**，不是取证事实部分。

## 9. 代码落点索引

| 主题 | 文件 / 符号 |
|---|---|
| 弹窗契约与默认值 | `tauri-shell/src/components/TgPanel.tsx::IngestChoice`、`FilterCacheDialog` |
| 集号预览与落位真源 | `tauri-shell/src/domains/tg/ingestLanding.ts::buildLandingRows` |
| 单条/相册/批量提交 | `TgPanel.tsx::doDownload`、`downloadAlbum`、`submitFilterCache`；`TgFilterPanel.tsx::ingest` |
| HTTP 请求契约 | `tauri-shell/src/api/tg.ts::enqueueCacheTask` |
| 入队分支 | `download-engine/crates/orig-media/src/routes.rs::enqueue_cache_task_core` |
| worker | `routes.rs::run_one_cache_task` |
| 条目 T0 | `routes.rs::register_media_item_t0`、`register_enqueued_items` |
| 剧集身份 | `routes.rs::ensure_series`、`episodic_group_key`、`normalized_series_name`；`media.rs::find_series_by_canonical_title`、`dedup_series_key` |
| 集号落位 | `routes.rs::append_slot`、`caption_range`；`store.rs::add_episode_ranged`、`attach_episode_source` |
| 任务投影 | `download-engine/crates/orig-media/src/store.rs::CacheTask`；`tauri-shell/src/types.ts::TgCacheTask` |
