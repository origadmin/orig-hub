---
status: model-proposed
date: 2026-11-25
topic: download
module: engine+shell+plugin
author: AI 三路只读调研 + 用户模型裁定
decided-by: 用户（模型已给，落地待授权）
decided-at: 2026-11-25
landed-in: 本档（只梳理，不改产品代码）
superseded-by: —
---

> **状态（2026-11-26 用户裁定 C）：作为输入档保留，暂停实现。**
> 本档提供模型（§1）与 41 条 CASE（§3）查阅，不含可落地方案。
> 统一面的阻断项、证据与接手步骤全部在 **BUG-1186 / `1681e91`**；接手人先读该 BUG 再看本档，禁止直接据本档开工。

# 下载的单一模型，与当前实现的差距

> **立项原话**（用户 2026-11-25）：「我感觉设计存在严重问题. 需要考虑在线流,TG,下载 3个模块各自的下载,出文档,确保能从文档中理清所有流程CASE,当前你的说明我看了感觉更混乱了.」
>
> **模型原话**（用户 2026-11-25）：「下载 -> 显示全部（没有任何条件，就是绝对的"全部"）. TG入库 -> 注册下载 -> 可能的动作,回调,进度,任务等等.」
>
> **本文目的**：先用一页讲清模型，再用证据讲清当前实现差在哪，最后保留全 CASE 供逐案查阅。**不改产品代码**。

---

## 0. 模型：一个真相源，一个注册动作

```
   引擎下载 ─┐
   TG 入库  ─┼─→ 注册下载 ─→ 下载域（唯一真相源，绝对全部，无条件）
   在线流   ─┘                    │
                                 ├─ 动作：统一渲染、统一下发
                                 ├─ 回调：写操作回到来源执行
                                 ├─ 进度：只此一份
                                 └─ 任务：只此一份
```

四条不变量：

1. **下载域 = 唯一真相源**，显示**绝对全部**——没有 active/all 双口径，没有条件筛选入口。
2. **任何产生字节传输的模块必须「注册下载」**：向下载域登记一个任务，携带归属侧、原生 id、状态、进度、可执行动作集。
3. **注册之后，动作 / 回调 / 进度 / 任务全部由下载域持有与呈现**；来源只做两件事：执行下载域下发的动作、把进度回写给下载域。
4. 用户永远只在**一个地方**看「下到哪了、能按什么按钮」。

---

## 1. 当前实现 vs 模型：三个硬伤

| # | 模型要求 | 当前现实 | 代码证据 |
|---|---|---|---|
| H1 | TG 入库 = **注册**一个下载任务进下载域 | 入库写进 orig-tg 自己的 `cache_task` 表；下载域事后 `fetch_cache_views` **拉取投影**。是 pull，不是 register——下载域不是真相源；TG 停机则整页失明（BUG-176） | `activity.rs:438-450` `collect()` = `download_views` + `fetch_cache_views`；`orig-tg/src/routes.rs:6` |
| H2 | **绝对全部、无条件** | 只聚合 `TaskKind::Download\|Cache` 两种，在线流任务根本不进 `collect()`；且 `scope` 仍留 active/all 双口径（列表缺省 All，`?scope=active` 可覆盖） | `activity.rs:138-143`（TaskKind）、`:344-373`（Scope 双口径） |
| H3 | **动作 / 回调 / 进度 / 任务统一** | 动作靠 `dl:`/`tg:` 前缀字符串分流；进度 TG 面板自算一份 + 下载域投影一份；任务存 orig-tg。同一个 TG 入库，用户要在两处看进度 | `download-api.md` §0；`api/daemon.ts:1342-1345` `downloadControl`；`TgPanel.tsx` `singleProgress`/`albumProgress` |

**判断：不是推倒重来。** 现有 `activity.rs` 的投影已经携带 `control`（归属侧+原生 id）、`actions`、`progress`——方向是对的。差的只是四件事：

- 数据**从哪来**：注册（push）vs 拉取（pull）
- 真相源**在哪**：下载域 vs 原侧
- **完备性**：漏在线流
- 前端**是否还有第二套**：TG 面板自己算进度

---

## 2. 模型落地必须先定死的三件事（结论）

1. **注册完备性**：凡产生字节传输的来源必须注册 → 在线流必须纳入。否则「绝对全部」是空话——每漏一个来源，用户就多一个地方要看进度。
2. **动作集归属**：注册时由来源声明 `actions`（扩展现有 capabilities），下载域统一渲染 / 下发，取消 `dl:`/`tg:` 前缀硬编码。传输层动作（pause/cancel/retry）为主；业务层动作（去媒体库/来源跳转）作为来源声明的扩展动作，不塞进下载域语义。
3. **进度唯一真相源**：来源把进度 **push** 到下载域的 task；TG 面板砍掉自算进度，只读下载域那一份——落实「一个地方看」。

---

## 3. 三模块 CASE 全表（逐案查阅）

### 3.1 模块①：下载引擎（daemon 原生任务）

定义：HTTP 直链字节（BT/FTP 仅枚举未实装）；落用户选的目录；任务在 daemon 内存 + `engine_tasks.db`。状态机 `resolving→downloading→paused/completed/cancelled/error`，`interrupted` 为重启接管态。

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| A01 | 新建单个下载 | `AddDownloadDialog.tsx:106-141` → `POST /api/downloads` → resolving→probe→downloading | 侧栏「下载中」、行绿条 | pause/cancel | `routes.rs:633-945` |
| A02 | 批量勾选 TG 消息下载 | `DownloadPanel.tsx:239-254` 逐条 `enqueueCacheTask`（**实为 TG 任务**） | 入库组行 | cancel/retry | `DownloadPanel.tsx:239-254` |
| A03 | 全部暂停/开始 | `useStore.ts:853-886` → `POST /api/downloads/bulk`（TG 行 skipped） | 行 Badge 转 paused | resume/cancel/retry | `ContextBarActions.tsx:66-99` |
| A04 | 暂停 | `POST /api/downloads/:id {action:"pause"}` | Badge「已暂停」 | resume/cancel/remove | `routes.rs:1131-1138` |
| A05 | 恢复 | `{action:"resume"}` | 绿条继续增长 | pause/cancel | `routes.rs:1139-1147` |
| A06 | 取消 | `{action:"cancel"}` → 落库 cancelled | 已暂停档可见 | retry/remove | `routes.rs:1148-1167` |
| A07 | 失败重试 | `POST /api/downloads/:id/retry`（整任务重跑，非续传） | 重进下载中 | pause/cancel | `routes.rs:275-333` |
| A08 | 进程重启恢复 | `take_over_unfinished`→`recover_engine_tasks` | 中断行进失败档 | retry/cancel/remove | `task_store.rs:267-297` |
| A09 | 完成校验 | 长度 + sha256（`engine.rs:462-496`） | 详情 Sheet 完整性槽 | open/opendir/remove | `DownloadDetailSheet.tsx:196-202` |
| A10 | 删除 | `DELETE /api/downloads/:id` | 行消失 | — | `routes.rs:1171-1201` |
| A11 | 分档筛选 | `nav-child-dl-*` → `dlBuckets.ts:88-122` | 列表 + 侧栏徽标 | 随状态 | `Sidebar.tsx:406-424` |
| A12 | 目录选择 | `download-dir-picker` → `/api/fs/dirs` → `PUT /api/config/download` | `download-dir-effective` | 在途任务不改根 | `SettingsPanel.tsx:1621-1663` |
| A13 | 统一列表入口 | `fetchDownloads()` → `GET /api/downloads`（缺省 all） | 全列表/侧栏 | 全部 | `api/daemon.ts:1326-1333` |

### 3.2 模块②：TG 缓存入库（orig-tg 的 cache_task）

定义：TG 消息字节 → 内容寻址 blob `<dl>/.blobs/ab/cd/<sha256>`；任务在 orig-tg 的 `cache_task` 表（daemon 只读投影）。状态机 `queued→running→done/failed`；`cancelled`/`interrupted`；retry 仅 `failed/cancelled/interrupted`，排除 done。**无真续传 ⇒ 永不给 pause/resume**（架构铁律）。

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| B01 | 单条视频缓存入库 | 气泡 → `submitFilterCache` → `POST /api/tg/cache/tasks` → worker → blob → done | TgPanel `singleProgress` + 下载域入库组行 | cancel/retry/prefer/去媒体库/来源跳转 | `routes.rs:2522-2569,4525-4852` |
| B02 | 相册整组入库 | `downloadAlbum` 带 `groupId` → 后端补齐成员 | `albumProgress` | 整行 cancel | `TgPanel.tsx:1266-1282` |
| B03 | 批量收集规则入库 | 勾选命中单元 → 一次入队 | TgPanel + 下载域 | 整批 cancel/retry/prefer | `TgFilterPanel.tsx:1047-1062` |
| B04 | 弹窗选剧集/季/集号 | `explicitNumbering` 写 `ingest_plan` → worker 显式落位 | 同上 | 同上 | `TgPanel.tsx:6116-6331` |
| B05 | 已入库重复提交 | `claimed_messages` 全命中 → `{alreadyIngested:true}`，零重下 | toast | 无新任务 | `routes.rs:2327-2394` |
| B06 | 下载失败（部分） | `Err` 只 push failures 并 continue → failed | 组行 failed | retry/cancel | `cache.rs:1281-1294` |
| B07 | 部分下载/补缺字节 | 已在盘幂等跳过；缺字节 `requeue_task_covering` | done/total 递增 | retry 只补未完成 | `main.rs:3186-3203` |
| B08 | 取消进行中 | 令牌 → DB cancelled → `select! biased` 优先 | 行变 cancelled | retry | `routes.rs:4682-4699` |
| B09 | 重启后 interrupted | `mark_stale_cache_tasks` 只降 running | `ingest-group-interrupted-reason` | retry + cancel | `main.rs:401-408` |
| B10 | 重归 reingest | `findMediaItemsByRefs` → 按落库 kind 分流 → `moveItemToSlot`（无字节重下、不改标题） | 媒体库剧集详情 | 无任务写操作 | `TgFilterPanel.tsx:808-902` |
| B11 | 下载域操作入库组行 | `useIngestGroups` 按 `groupKey==itemKey` 合并 → `downloadControl('tg:'+id,action)` | 侧栏徽标 + 组行 | cancel/retry/prefer/去媒体库/来源/删除 | `IngestGroupRow.tsx:82-98,203-237` |
| B12 | 从下载域跳来源消息 | `pendingTgFocus` → 切 TG 域高亮 | TG 面板 | 无任务写操作 | `DownloadPanel.tsx:142-153` |
| B13 | 跨集图片组/图片跟随 | 图片照下，`register_photo_slot` 挂锚点视频集 | 剧集灯箱图片 | 重归/删图 | `TgFilterPanel.tsx:863-870` |
| B14 | 缓存面板批量管理 | `listAllCacheTasks` 快照 → 批量 RETRYABLE 子集 | `cache-manager` | prefer/unprefer/retry/delete | `CacheManagerDialog.tsx:599-654` |

### 3.3 模块③：在线流（stream-ingest 插件）

定义：HLS 分片下载解密 → ffmpeg remux 成 mp4 → `<root>/stream-ingest/output/<id>/` + `collection.ohc`；**任务在插件进程内存数组，无持久化**。状态 `running/progress:0 → done/100 / error+note`，**无 pause/resume/cancel/retry**。

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| C01 | 打开插件页浏览源 | `GET /api/plugin/stream-ingest/list?page=N` | 无 | 播放/入库 | `ui/list.json:5` |
| C02 | 未配 baseUrl | `/list` → 422 | 无 | 跳配置页 | `server.js:229` |
| C03 | 配置页保存 | `GET/POST /config` | 无 | 保存/取消 | `ui/config.json:5-14` |
| C04 | 点「播放」 | `POST /prepare` → viewer → 播放器 | 无插件进度条 | 关播放器 | `server.js:248-286` |
| C05 | 播放器取字节 | `GET /play` → 302 `/preview/<file>` → Range/206 | 无 | 播放/拖动 | `server.js:38-87` |
| C06 | 首集已准备复用 | `/play` → ffprobe 命中 → 直接返回 mp4 | 无 | 播放 | `lib/ingest.js:282-298` |
| C07 | 点「入库」 | `intent=ingest` → DialogShell → `GET /detail` 预填 | 无 | 改片名/集范围/取消 | `TemplateRenderer.tsx:695-717` |
| C08 | 提交入库 | `POST /ingest` → `202 {taskId}` | 对话框结果区 | 完成/关窗 | `server.js:287-318` |
| C09 | 轮询任务进度 | 每 1000ms `GET /tasks`（10 分钟上限） | **仅** `plugin-ingest-task-list` | **无任务级操作** | `TemplateRenderer.tsx:719-750` |
| C10 | 成功 | `done, progress=100` | Badge success + 100% | 完成 | `lib/ingest.js:390-393` |
| C11 | 失败/重复提交 | `error+note`；或 `409 已有任务` | Badge danger + note | 完成/关窗/重新入库 | `lib/ingest.js:394-398` |
| C12 | 关窗 | ✕/Esc/取消/完成 → 卸载轮询 | 消失 | 仅关窗；**后台任务继续** | `TemplateRenderer.tsx:670,816` |
| C13 | 从下载域/侧栏查看 | `/api/downloads` | **看不到** | 无 control 分流 | `activity.rs:138-143` |
| C14 | 跨页 drill | 插件未声明 `[[ui_page]]`、无 drill action | 无 | 切浏览/配置 Tab | `plugin.toml:8` |

---

## 4. 待拍板

- **因果**：模型是「注册 → 唯一真相源 → 绝对全部」，当前是「拉取投影 → 原侧真相源 → 漏在线流 + 双口径 + 前端两套进度」。不收敛，则每接一个带任务的插件就多一套视图，且「全部」永远是假的。
- **处置**：按 §2 三件事根治——①把 activity 从拉取投影升级为统一注册面（来源注册 task，携带 control/actions/progress）；②在线流纳入注册；③TG 面板砍掉自算进度，只读下载域。**改动跨 daemon + 契约 + 前端 + 插件**。
- **请求**：是否授权按此模型开工（先落契约条款，再动代码，守三闸）？

---

## 5. 关联

- `docs/standards/download-api.md`（enforced：单一列表/写端点五条不可违反）
- `docs/design/architecture/download-activity-api-contract-2026-10-22.md`（activity 五铁律原始契约）
- `docs/design/architecture/tg-ingest-flow-analysis.md`（TG 组→入库→媒体库数据链路）
- `docs/design/specs/feature-plugins.md` §12/§13（intent=ingest / drill 契约）
- `docs/design/specs/feature-stream-ingest.md`（在线流插件规格）
- `docs/rules/interaction-change-gate.md`（三闸：需求/时序/验收）
