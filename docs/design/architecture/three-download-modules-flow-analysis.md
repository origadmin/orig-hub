---
status: draft
date: 2026-11-25
topic: download
module: engine+shell+plugin
author: AI 三路只读调研（三模块CASE穷举）+ 用户裁定待补
decided-by: 待用户裁定
decided-at: —
landed-in: 本档（只梳理，不改产品代码）
superseded-by: —
---

# 三个「下载」模块的全流程 CASE 梳理：下载引擎 / TG 缓存入库 / 在线流

> **立项**（用户 2026-11-25 原话）：「我感觉设计存在严重问题. 需要考虑在线流,TG,下载 3个模块各自的下载,出文档,确保能从文档中理清所有流程CASE,当前你的说明我看了感觉更混乱了.」
>
> **本文目的**：把三个常被混称为「下载」的模块**分开**讲清——各自下什么、落到哪、存在哪、谁能看见进度、谁能操作、CASE 穷举。读完本文应能逐案定位「这是哪条链路、进度该在哪看、能按哪个按钮」。**本文不改产品代码，不做方案裁定**（裁定留 §6 待拍板）。

---

## 0. 先分清三个「下载」——一页看懂

三个模块都叫「下载」，但**下的东西、落点、任务归属都不同**。混为一谈是混乱的根源：

| 维度 | ① 下载引擎（daemon 原生） | ② TG 缓存入库（orig-tg） | ③ 在线流（stream-ingest 插件） |
|---|---|---|---|
| 下的什么 | HTTP 直链的**文件字节**（mock/HTTP 已实装，BT/FTP 仅枚举未实装） | Telegram 消息的**视频/图片字节** | HLS 流切片（ts）→ 解密 → remux 成 mp4 |
| 字节落点 | 用户选的下载目录（`output_path` 分类规则） | 内容寻址 blob `<dl>/.blobs/ab/cd/<sha256>` + `media_item.file_path` | `<root>/stream-ingest/output/<id>/ep-N.mp4` + `collection.ohc` |
| 任务存在哪 | daemon 内存 `tasks` + `engine_tasks.db`（同进程） | orig-tg 自有 `tg_store.db` 的 `cache_task` 表 | 插件自己进程内的 `tasks` 数组（无持久化表） |
| 谁创建任务 | 用户点「新建下载」 | 用户在 TG 面板点「缓存入库」 | 用户在插件页点「入库」 |
| 进度在哪看 | **统一下载面** `/api/downloads` → DownloadPanel / 侧栏 | **两处**：TG 面板（`singleProgress`/`albumProgress`，SSE 派生）+ **统一下载面**的入库组行（`/api/downloads`） | **只在插件弹窗内** `plugin-ingest-task-list`（私有 `/tasks` 自轮询）；统一下载面**看不到** |
| 操作 | pause/resume/cancel/retry/open/opendir/remove | cancel/retry/prefer/unprefer/去媒体库/来源跳转/删除 | 只有对话框「取消=关窗 / 确认入库 / 完成」；**任务级零操作** |
| 写操作路径 | `POST /api/downloads/:id {action}`（服务端按 `dl:`/`tg:` 前缀分流） | 同统一端点（前端经 `downloadControl('tg:'+id, action)`） | 无统一 control；插件自身无 cancel/retry 端点 |
| 状态词 | idle/queued/resolving/downloading/paused/completed/error/cancelled/interrupted | queued/running/done/cancelled/failed/interrupted | running/done/error（宿主另兼容 failed） |
| 代码位置 | `download-engine/crates/orig-daemon`、`orig-core` | `download-engine/crates/orig-tg`、`orig-media` | 兄弟项目 `orig-hub-stream-ingest`（hub 侧零改动） |

**一句话**：①和②都在「下载域」统一列表里出现、都能操作；③完全在列表之外，只有自己的弹窗数字。这就是你感觉「设计混乱」的结构性来源——三个模块被同一个词「下载」覆盖，但只有一个半进了统一面。

---

## 1. 模块①：下载引擎（daemon 原生任务）

### 1.1 定义与落点

- 来源枚举 `SourceKind { Http, Bittorrent, Ftp, Mock }`（`orig-core/src/protocol.rs:268-273`）；**实装只有** `VirtualProtocol`（mock）+ `HttpProtocol`（`orig-daemon/src/main.rs:206-209`）；BT/磁力/FTP 仅枚举，无路由、无注册实现。
- 字节落点：`orig-daemon/src/routes.rs:665-679 resolve_output_classified` 按 `output_path` + 分类规则算路径；worker 写入（`orig-core/src/engine.rs:502+`）。
- 任务存储：内存 `HashMap`（`state.rs AppState::tasks`）+ 库 `engine_tasks.db`（`task_store.rs:68-71,103-117`）；仅状态迁移/终态写库，删除是唯一删行路径（`task_store.rs:210-219`）。

### 1.2 状态机（真源 `task_store.rs:28-42`）

`resolving`（占位落库 201）→ 探测成功 `downloading`（`routes.rs:934`）/ 失败 `error`（`:780-792`）；`downloading` → `paused`（`:1131-1138`）/ `completed`（长度+sha256 校验通过后）/ `cancelled`（`:1148-1155`）/ `error`；`interrupted` 是进程消失后启动接管态（`task_store.rs:267-297` → `routes.rs:486-504 requeue`）。`completed` 让出内存句柄（`routes.rs:409-416`），不给 retry。

### 1.3 用户视角 CASE 全表

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| A01 | 新建单个下载 | `ContextBarActions.tsx:49` → `AddDownloadDialog.tsx:106-141` → `POST /api/downloads` → resolving→probe→downloading | 侧栏「下载中」、行绿条 | pause/cancel（resolving 仅 cancel） | `routes.rs:633-945` |
| A02 | 批量勾选 TG 消息下载 | `DownloadPanel.tsx:239-254` 逐条 `enqueueCacheTask`（**实为 TG 任务，非引擎任务**） | 入库组行 | cancel/retry（入库侧动作） | `DownloadPanel.tsx:239-254` |
| A03 | 全部暂停/开始 | `useStore.ts:853-886` → `POST /api/downloads/bulk {action}`（`routes.rs:1019-1076`，TG 行 skipped） | 行 Badge 转 paused | resume/cancel/retry | `ContextBarActions.tsx:66-99` |
| A04 | 暂停 | `POST /api/downloads/:id {action:"pause"}`（`routes.rs:1131-1138`）→ SSE Paused | Badge「已暂停」、速度槽 `—` | resume/cancel/remove | `DownloadItem.tsx:24,128` |
| A05 | 恢复 | `{action:"resume"}`（`:1139-1147`）→ SSE Resumed | 绿条继续增长 | pause/cancel | 同上 |
| A06 | 取消 | `{action:"cancel"}`（`:1148-1167`）→ 取消令牌 + 落库 cancelled（记录保留） | 已暂停档可见 | retry/remove | `task_store.rs:20-21` |
| A07 | 失败重试 | `download-retry` → `POST /api/downloads/:id/retry`（`api/daemon.ts:294-300`）→ requeue；`resume:false` = **整任务重跑，非续传** | 重进下载中 | pause/cancel | `routes.rs:275-333` |
| A08 | 进程重启恢复 | `take_over_unfinished` → `recover_engine_tasks`（`routes.rs:486-554`）；paused 保持 paused、失败留 interrupted | 中断行进失败档 | retry/cancel/remove | `task_store.rs:267-297` |
| A09 | 完成校验 | 长度比对 + sha256（`engine.rs:462-496`）→ `download-integrity`「已校验 {hash}」 | 详情 Sheet 完整性槽 | open/opendir/remove | `DownloadDetailSheet.tsx:196-202` |
| A10 | 删除 | `DELETE /api/downloads/:id`（`routes.rs:1171-1201`）→ forget + cancel，内存库双删 | 行消失 | — | 同上 |
| A11 | 分档筛选 | `nav-child-dl-running/paused/failed/done/all` → `dlBuckets.ts:88-122` | 列表 + 侧栏徽标同源 | 随状态 | `Sidebar.tsx:406-424` |
| A12 | 目录选择 | `download-dir-picker` → `/api/fs/dirs` → `download-dir-apply` → `PUT /api/config/download` | `download-dir-effective` | 在途任务不改根 | `SettingsPanel.tsx:1621-1663` |
| A13 | 统一列表入口 | `fetchDownloads()` → `GET /api/downloads`（缺省 all）；SSE `activity` 差分零回拉 | 全列表/侧栏/总进度 | 全部 | `api/daemon.ts:1326-1333`、`useStore.ts:640-697` |

### 1.4 操作与端点对照

| 操作 | testid / i18n | 端点与 body | 前置状态 |
|---|---|---|---|
| pause / resume / cancel | 无独立 testid（`TaskRow.tsx:187` 仅 retry 传值）；`download.item.pause/resume/cancel` | `POST /api/downloads/:id {action}` | downloading/queued/idle/paused（`activity.rs:860-865`）；resolving/error/interrupted 的 cancel 走 `routes.rs:1099-1118` |
| retry | `download-retry`；`download.item.retry` | `POST /api/downloads/:id/retry` | interrupted/error/cancelled（`activity.rs:874-875`） |
| open / opendir | 无 testid；Tauri shell.open / opener.revealItemInDir | 本地调用（`DownloadItem.tsx:73-114`） | completed + isTauri + dest_path |
| remove | 无 testid；`download.item.delete` | `DELETE /api/downloads/:id` | completed/error/cancelled/interrupted |
| prefer / unprefer | **引擎行没有**（`activity.rs:848-877` 只给 pause/resume/cancel/retry） | — | 仅 TG cache 行有 |

---

## 2. 模块②：TG 缓存入库（orig-tg 的 cache_task）

### 2.1 定义与落点

- 路由归属：`orig-tg/src/routes.rs:6`「`/api/cache/* 仍是 TG 下载任务队列，保留在 TG 侧`」；记录面在 `orig-media/src/cache.rs:41-73`。
- 拉什么：`cache_one_bytes`（`orig-media/src/routes.rs:4683`）经 `client.download_limited` 拉单条消息字节；图片同样下载（BUG-352，`:4616-4625`）。
- 落点：内容寻址 blob `<dl>/.blobs/ab/cd/<64hex>`（`blob.rs:5-7,47-53`），**不再搬进** `<库根>/<频道>/`（`routes.rs:4706-4730`）；`media_item.file_path` 回指 blob；T0 占位 `file_path=NULL`（`register_media_item_t0`，`routes.rs:2534-2555`）。同名同 hash 复用既有 blob（`:4645-4679`）。
- 任务存储：`tg_store.db` 的 `cache_task` 表（`store.rs:1334-1352`），由 orig-tg 独占，daemon 只读投影。

### 2.2 状态机（唯一常量 `store.rs:402`）

`queued`（入队 `store.rs:2442-2445`）→ `running`（`:4583-4587`）→ `done`（全成，`routes.rs:4838-4852`）/ `failed`（有失败项）；`cancellable = queued|running|failed|interrupted → cancelled`（`store.rs:472,4798-4799`）；重启时**只把 running → interrupted**（`main.rs:401-408`），queued 重新入队（`:410-424`）；`retry` 仅 `failed/cancelled/interrupted → queued`，**排除 done**（`cache.rs:1281-1294`）。队列按 `priority DESC,id ASC`（`store.rs:524`）。

**无真续传**：`activity.rs:13-14`「cache 侧 actions 至多是 retry，永不含 pause/resume」——这是架构铁律，不是漏做。

### 2.3 用户视角 CASE 全表

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| B01 | 单条视频缓存入库 | 气泡 `onBubbleCacheIngest`（`TgPanel.tsx:2623`）→ 弹窗 → `submitFilterCache`（`:2467-2548`）→ `POST /api/tg/cache/tasks` → worker T0 → `cache_one_bytes` → blob → done | TgPanel `singleProgress` + 下载域入库组行 | cancel/retry/prefer/去媒体库/来源跳转 | `routes.rs:2522-2569,4525-4852` |
| B02 | 相册整组入库 | `downloadAlbum`（`:2434-2451`）带 `groupId` → 后端用 `group_message_ids` 补齐整组成员（`routes.rs:2241-2262`） | `albumProgress`（`a-{chatId}-{groupId}`） | 同 B01，整行 cancel | `TgPanel.tsx:1266-1282` |
| B03 | 批量收集规则入库 | 勾选多个命中单元 → `submitFilterCache` 一次入队；`addToRule` 仅建规则 | TgPanel + 下载域 | 整批 cancel/retry/prefer | `TgFilterPanel.tsx:1047-1062` |
| B04 | 弹窗选剧集/季/集号 | `seriesId/numbering/seasonNo/landingRows` → `explicitNumbering` 写 `cache_task.ingest_plan`（`routes.rs:2505-2518`）→ worker 显式落位，禁哈希删集 | 同上 | 同上 | `TgPanel.tsx:6116-6331` |
| B05 | 已入库重复提交 | `claimed_messages` 全命中 + 字节在盘 + 目标季已落 → `{alreadyIngested:true}`，零重下 | toast `tg.alreadyIngested` | 无新任务 | `routes.rs:2327-2394` |
| B06 | 下载失败（部分） | `Err(e)` 只 push failures 并 continue（`routes.rs:4822-4835`）→ 终态 failed + error 汇总 | 组行 failed | retry / cancel | `cache.rs:1281-1294` |
| B07 | 部分下载/补缺字节 | 已在盘幂等跳过（`routes.rs:4592-4614`）；缺字节 `requeue_task_covering`（`:2396-2421`） | done/total 递增 | retry 只补未完成 | `main.rs:3186-3203` |
| B08 | 取消进行中 | `cancel_task_kernel` 先置令牌 → DB cancelled（`cache.rs:1240-1263`）→ `select! biased` 优先取消 | 行变 cancelled | retry（记录保留） | `routes.rs:4682-4699` |
| B09 | 重启后 interrupted | `mark_stale_cache_tasks` 只降 running（`main.rs:401-408`），error 直出成因 | `ingest-group-interrupted-reason` | retry + cancel | `IngestGroupRow.tsx:374-375` |
| B10 | 重归 reingest | 整组 ref → `findMediaItemsByRefs` → 按落库 kind 分流 → `moveItemToSlot` → 图片挂首个视频集 → 失效缓存（**无字节重下、不改标题**） | 媒体库剧集详情 | 无任务写操作 | `TgFilterPanel.tsx:808-902` |
| B11 | 下载域操作入库组行 | `useIngestGroups` 按 `groupKey==itemKey` 合并 → `IngestGroupRow` 出动作 → `downloadControl('tg:'+id,action)` | 侧栏徽标 + 组行 | cancel/retry/prefer/unprefer/去媒体库/来源/删除 | `IngestGroupRow.tsx:82-98,203-237` |
| B12 | 从下载域跳来源消息 | 行内「来源消息」设 `pendingTgFocus` → 切 TG 域高亮 | TG 面板 | 无任务写操作 | `DownloadPanel.tsx:142-153` |
| B13 | 跨集图片组/图片跟随 | worker 图片照下（`routes.rs:4616-4625`），`register_photo_slot` 挂锚点视频集；纯图组无宿主报错 | 剧集灯箱图片 | 重归/删图 | `TgFilterPanel.tsx:863-870` |
| B14 | 缓存面板批量管理 | `listAllCacheTasks` 快照 → 批量按 RETRYABLE 子集操作 | `cache-manager` | prefer/unprefer/retry/delete | `CacheManagerDialog.tsx:599-654,701-845` |

### 2.4 操作 → 端点 → 前置（注意「统一端点 + 原侧执行」）

| 操作 | testid / i18n | 端点 | 前置 |
|---|---|---|---|
| cancel | `cache-task-cancel` / `ingest-group-action-cancel` | 面板 `DELETE /api/tg/cache/tasks/:id`；下载域 `downloadControl('tg:'+id,'cancel')` → 服务端 `/api/cache/*` | queued/running/failed/interrupted |
| retry | `cache-task-retry` / `ingest-group-action-retry` | `POST /api/cache/tasks/:id/retry`（`tg.ts:762`） | failed/cancelled/interrupted，**排除 done** |
| prefer/unprefer | `cache-task-prefer-download` / `ingest-group-action-prefer` | `POST /api/tg/cache/tasks/:id/priority {top:true}` / `{priority:0}` | queued（或 running 且已置顶），不抢占 |
| 去媒体库 | `cache-task-golibrary` / `ingest-group-golibrary` | `useGoLibrary` 按 `chat:msg` 定位 | done + hasLibraryLocator |
| 来源消息 | `ingest-group-origin` | `setPendingTgFocus + onOpenTg()` | hasTgLocator |
| 删除记录 | `cache-task-delete` / `ingest-group-remove` | `DELETE /api/cache/tasks/:id`；下载域 `removeDownload('tg:'+id)` | 任意状态 |

---

## 3. 模块③：在线流（stream-ingest 插件）

### 3.1 定义与落点

- 插件本体在**兄弟项目** `orig-hub-stream-ingest`（hub 侧前端零改动）。`plugin.toml`：`id="stream-ingest"` / `label="在线流入库"` / `kind="service"` / `provides=["tasks","health"]` / `ui="ui/list.json"` / `base_url=http://127.0.0.1:19814`。
- **它真下字节**：`lib/hls.js:273-299 downloadAndDecrypt` 分片下载解密 → `fs.writeFileSync`；`:302-315` ffmpeg concat remux 成 mp4；落 `<root>/stream-ingest/output/<id>/ep-N.mp4` + `collection.ohc`（`lib/ingest.js:259-355`）。返回 `delivery:'local', hasBytes:true`（`:275`）——与 TG 在线源 `delivery:'online'`（不占库内字节位）**本质不同**。
- 任务存储：**插件进程内 `tasks` 数组**（`lib/ingest.js:237-247 newTask`），**无持久化表**——进程重启任务即失。
- 状态机：`running/progress:0` → `done/progress:100`（`:390-392`）/ `error+note`（`:395-397`）；prepare 同样 done/error（`:407-412`）。**无 pause/resume/cancel/retry 常量与端点**。

### 3.2 声明式 UI 契约（`ui/list.json`）

- `layout:"card"`，`dataSource /list?page={page}`；两个 action：`prepare`（`intent:"preview"`，`POST /prepare {id,title,ep:1}`）、`ingest`（`intent:"ingest"`，flow 含 `detailPath/fields/submitPath/tasksPath/pollMs:1000`）。配置页 `ui/config.json` `POST /config`。**无 notify/drill action**。
- 宿主渲染：`TemplateRenderer.tsx:672-856 IngestFlowDialog`；请求经 `pluginRequest(pluginId,path)`（`api/daemon.ts:1115-1119` 的 `/api/plugin/<id>/*` 白名单代理）。

### 3.3 用户视角 CASE 全表

| # | 触发 | 流程路径 | 进度可见处 | 可用操作 | 依据 |
|---|---|---|---|---|---|
| C01 | 打开插件页浏览源 | `GET /api/plugin/stream-ingest/list?page=N` → 卡片墙 | 无 | 播放/入库 | `ui/list.json:5`、`server.js:228-239` |
| C02 | 未配 baseUrl | `/list` → 422 `baseUrl not configured` | 无 | 跳配置页 | `server.js:229` |
| C03 | 配置页保存 | `GET/POST /config {baseUrl,paths...}` | 无 | 保存/取消 | `ui/config.json:5-14`、`server.js:194-202` |
| C04 | 点「播放」 | `POST /prepare {id,title,ep:1}` → `viewer{items:[{src:/play,delivery:'local',hasBytes:true}]}` → 宿主播放器 | 无插件进度条 | 关播放器 | `server.js:248-286`、`TemplateRenderer.tsx:375-388` |
| C05 | 播放器取字节 | `GET /play?id&ep` → `ensurePrepared` → 302 `/preview/<file>` → Range/206 直投 | 无 | 播放/拖动 | `server.js:38-87,160-193` |
| C06 | 首集已准备复用 | `/play` → ffprobe 命中 → 直接返回 mp4 | 无 | 播放 | `lib/ingest.js:282-298` |
| C07 | 点「入库」 | `intent=ingest` → 开 DialogShell → `GET /detail?id` 预填 `fromEp/toEp` | 无 | 改片名/集范围、取消 | `TemplateRenderer.tsx:355-360,695-717` |
| C08 | 提交入库 | `POST /ingest {id,titleHint,fromEp,toEp}` → `202 {taskId}` | 对话框结果区 | 完成/关窗 | `server.js:287-318`、`lib/ingest.js:358-359` |
| C09 | 轮询任务进度 | 每 1000ms 拉 `GET /tasks {rows}`（10 分钟上限，命中 done/error 停） | **仅** `plugin-ingest-task-list` 的 Badge/%/note | **无任务级操作** | `TemplateRenderer.tsx:719-750,832-847` |
| C10 | 成功 | `status=done, progress=100` | Badge success + 100% + note（x/y playable） | 完成 | `lib/ingest.js:390-393` |
| C11 | 失败 / 重复提交 | `status=error+note`；或 `409 该内容已有入库任务` | Badge danger + note | 完成/关窗/重新入库 | `lib/ingest.js:394-398`、`server.js:294-296` |
| C12 | 关窗 | ✕/Esc/取消/完成 → `onClose`，轮询 effect 卸载 | 消失 | 仅关窗；**后台任务继续** | `TemplateRenderer.tsx:670,749,816,850` |
| C13 | 从下载域/侧栏「下载中」查看 | `/api/downloads` 与侧栏计数 | **看不到**（无 TaskKind、无 capabilities 消费） | 无插件 control 分流 | `activity.rs:138-143,438-450`、`daemon.ts:1318-1345` |
| C14 | 跨页 drill | 插件未声明 `[[ui_page]]`、无 drill action（仅 main/config 两页） | 无 | 切浏览/配置 Tab | `plugin.toml:8`、`routes.rs:3305-3315` |

### 3.4 为什么它的进度进不了统一下载面（代码级断裂点）

| 层 | 缺口 | 依据 |
|---|---|---|
| 聚合面类型 | `TaskKind` 只有 `Download | Cache`，**没有 Ingest/Plugin** | `activity.rs:138-143` |
| 采源 | `collect` 只 `download_views + fetch_cache_views`，**无插件 tasks 来源** | `activity.rs:438-450,583-612` |
| 能力消费 | `plugins.rs:349-357 capabilities()` 能读 `capabilities/tasks.json`，但消费点只有 `resolver`（`routes.rs:746/1758`）——**`provides:["tasks"]` 无消费层** | 同上 |
| 控制分流 | `downloadControl` 只按 `dl:`/`tg:` 前缀分流，**无插件侧** | `api/daemon.ts:1342-1345` |
| 契约 | `feature-plugins.md` §12 把任务态塞进插件弹窗（`flow.tasksPath` 宿主自轮询），未复用统一面 | `feature-plugins.md:283-309` |

---

## 4. 三条链路的正面对照（一图看懂谁在哪断裂）

```
用户动作          字节来源              任务存储              进度可见处                     能否操作
─────────────────────────────────────────────────────────────────────────────────────────────────
新建下载    →  HTTP 直链    →  daemon engine_tasks.db → 统一下载面 DownloadPanel      → pause/resume/cancel/retry...
TG 缓存入库 →  TG 消息字节   →  orig-tg tg_store.db    → 统一下载面 IngestGroupRow     → cancel/retry/prefer/...（受限诚实）
                                                      ＋ TG 面板（SSE 派生）
在线流入库   →  HLS 切片     →  插件进程 tasks[]       → 仅插件弹窗 plugin-ingest-task-list → 仅关窗/确认/完成（零任务操作）
                                                      ✗ 不在统一下载面
```

**统一面契约**（`download-api.md` §0，enforced）：单一列表端点 `GET /api/downloads?scope=`，单一写端点 `POST /api/downloads/:id {action}`，服务端按前缀分流；`activity.rs` 五铁律：只读聚合 / 控制分流 / 不造统一删除 / 不造假 pause-resume / 跨进程不可达恒 200。

**当前符合契约的**：①全符合；②符合（任务由 daemon 只读投影、控制经同端点分流回 TG）；③**完全在契约之外**。

---

## 5. 设计问题诊断（用户说「严重问题」的具体所指）

| # | 问题 | 性质 | 证据 |
|---|---|---|---|
| P1 | 在线流任务不在统一下载面，只活在插件弹窗的数字里；关窗后用户无法从任何全局位置看到进度 | 违背「单一列表端点」enforced 契约 | §3.4 五个断裂点 |
| P2 | 在线流任务零操作（无 cancel/retry），而同类的 TG 入库任务有 7 种操作；同一件事两套能力 | 同功能两套样式/能力（与 BUG-1185 同类） | §2.4 vs §3.3 |
| P3 | 在线流任务无持久化（进程内数组），插件重启即失；而 ① ② 都有库 | 可靠性不对等 | `lib/ingest.js:237-247` |
| P4 | `provides:["tasks"]` 声明了却无消费层——插件标准写了「能力」，daemon 只消费 resolver | 契约与实现脱节 | `plugins.rs:349-357` |
| P5 | BUG-1143 立 `flow.tasksPath` 契约时，把任务态塞进插件弹窗，没对齐「任务该由谁渲染」的统一面契约 | 契约缺口（历史无裁定记录） | `feature-plugins.md` §12 vs `download-api.md` §0 |

---

## 6. 待拍板（三段式）

- **因果**：三个模块被「下载」一词覆盖，但只有 ① ② 进了 enforced 的统一面；③ 从任务存储到进度渲染到操作全是私有实现，且 `provides:["tasks"]` 无消费层。不收敛，则每接一个带任务的插件就多一套视图，用户永远要从多个地方看「下载到哪了」。
- **处置**：可选层级——①把在线流任务接进 `/api/downloads` 聚合（能看见）；②把插件 tasks 做成通用 `TaskKind` + control 分流（能看见且能操作，真正恢复原设计）；③仅补插件弹窗内的操作按钮（局部止血，但仍在统一面之外）。① ② 需改 daemon `activity.rs`/契约/前端三层，③ 只动插件。
- **请求**：请裁定按哪一层收敛。本文只完成 CASE 梳理，未改产品代码、未定方案。

---

## 7. 关联

- `docs/standards/download-api.md`（enforced：单一列表/写端点五条不可违反）
- `docs/design/architecture/download-activity-api-contract-2026-10-22.md`（activity 五铁律原始契约）
- `docs/design/architecture/tg-ingest-flow-analysis.md`（TG 组→入库→媒体库数据链路）
- `docs/design/specs/feature-plugins.md` §12/§13（intent=ingest / drill 契约）
- `docs/design/specs/feature-stream-ingest.md`（在线流插件规格）
- `docs/rules/interaction-change-gate.md`（三闸：需求/时序/验收）
