---
status: enforced（已裁定，代码已落地 2026-10-29）
scope: tauri-shell 下载 / 来源 API 层（api/daemon.ts、lib/mediaSources.ts）+ 引擎侧对应路由
date: 2026-10-29
enforced-by: api/daemon.ts 单一端点 + verify/ 探针 + 本文件不可违反清单
ref: api/daemon.ts（端点真源）；lib/mediaSources.ts（来源抽象层）；docs/standards/download-row.md；docs/standards/data-refresh.md（请求节奏与刷新模型，本文件只管端点是什么）
---

# 下载 / 来源 接口分析设计（终结 native↔sources 死循环）

> 立项原因（用户 2026-10-29）：「接口混乱，native 删了又来 sources，现在是乱实现、反反复复、
> 好好坏坏，进入修复死循环」。根因＝没有把**单一列表端点、sources≠列表**钉成不可违反标准，
> 每次重构都重新发明分裂端点。
>
> 本文件是下载 / 来源接口的**唯一真源文档**。任何新端点 / 字段改动先读本文，再动代码。

## 0. 不可违反清单（违反即回归，登记 BUG）

1. **列表只有一个端点**：`GET /api/downloads?scope=active|all`。全来源（引擎原生 + TG 入库 + BT）
   一个端点出。禁止为某一来源造 `…/native`、`…/tg`、`…/source` 之类的分裂列表端点。
2. **`native` 端点已永久删除**（BUG-466，提交 `e4886ce0`/`b518612d`）。再出现 `GET /api/downloads/native`
   即回归——它就是「统一改造时自己造出来的分裂端点，既违反『下载只有一个列表接口』裁定，
   又让引擎行与入库行分裂成两个来源」。
3. **来源健康是统一快照的字段，不是独立端点**。`ActivitySnapshot.sources`
   （`{kind, available, error}`[]，恒含 download/cache 两条）+ 顶层 `counts` 由**唯一列表端点**
   `/api/downloads` 一并回传，绝不独立成第二个请求面。曾有的独立端点 `/api/sources`（BUG-395）
   经 BUG-520 裁定「绝对没用、不符合接口标准设计」已**移除**——它返回的 `sources` 与
   `/api/downloads` 逐字一致，是纯冗余双请求。把 `sources[]` 当任务列表渲染＝回归。
4. **`/api/activity` 是已废弃别名**：仅遗留探针依赖，产品代码不得调用。统一列表走 `/api/downloads`。
5. **写操作只有一个入口**：`POST /api/downloads/:id` + body
   `{action:"pause|resume|cancel|retry|prefer|unprefer"}`（BUG-929 起 `action` 入 body，
   `?action=` 仅 deprecated 兼容别名），由服务端按 `id` 前缀（`dl:`=引擎 / `tg:`=TG 入库）分流。
   前端不得再直连 orig-tg 做控制，也不得把路径段整体 `encodeURIComponent`（详见 `interfaces.md §0.5`）。

## 1. 端点清单（api/daemon.ts）

| 路径 | 方法 | 作用 | 响应形状 |
|---|---|---|---|
| `/api/downloads?scope=active\|all` | GET | **统一列表**（真源） | `ActivitySnapshot { tasks: ActivityTask[]; sources; counts; generated_at }` |
| `/api/downloads/:id` | GET | 单任务详情 | `DownloadStatus` |
| `/api/downloads` | POST | 新增下载 | `{ id }` |
| `/api/downloads/:id` | POST | 状态变更（内存活体）；body `{action}` | `DownloadStatus` |
| `/api/downloads/:id/retry` | POST | 重试停住的行（记录级） | `{ status, id, resume }`（`resume:false`=整任务重跑，非续传） |
| `/api/downloads/:id` | DELETE | 删除任务 | `void` |
| `/api/activity` | GET | 废弃别名（勿用） | 同 `/api/downloads`（仅探针） |
| `/api/events` | SSE | 进度/状态事件流（progress/completed/error/paused/resumed/deleted/activity） | 命名事件 |

## 2. 字段设计（前端映射形状）

### 2.1 DownloadStatus（api/daemon.ts `listDownloads` 映射后的前端形状）
`ActivityTask` 中 `kind==='download'` 的行经 `listDownloads()` 过滤映射得到：
- 统一视图 id 形如 `dl:<uuid>`，映射时剥前缀得引擎原生 id（动作端点吃原生 id）。
- `url / dest_path / total_size / downloaded / connections / eta / avg_speed` 等来自
  `t.url / t.destPath / t.totalSize??t.total / t.downloaded??t.done / …` —— **仅 download 行填充**，
  TG 缓存侧无对应概念（缺省）。
- `status: DownloadStatusValue` ∈
  `idle | queued | downloading | paused | completed | error | cancelled | interrupted`。
  `interrupted`（BUG-319）＝进程消失留下的行，缺它会被渲染成「空闲」——那是误报。

### 2.2 ActivityTask（统一快照，跨来源）
- `kind: 'download' | 'cache'`；`groupKey`：cache=cache 的 `itemKey`，download=下载 id（唯一）。
- **条目数口径**：`total / done`（一条 200MB 视频传 5 分钟的窗口里它们纹丝不动）。
- **字节口径**（仅 cache 侧、且仅当 worker 正在传那一条时存在）：`itemBytes? / itemBytesTotal?`。
  `undefined` 语义＝「此刻没有这个读数」，消费端留空槽，**绝不以 0 当分母造百分比**。
- `speed`、`progress`、`status`、`actions`、`updated_at`、`error`、`messageIds`、`priority`。
- `control: { side: 'daemon'|'tg'; native_id }`：写操作归属侧 + 该侧原生 id（本视图不提供写端点）。
- `chatId?`：TG 频道 id（下载侧无 ⇒ 缺失，不是 0）。

### 2.3 SourceAdapter（lib/mediaSources.ts 来源抽象层）
- 媒体库**完全不感知具体来源**：只认 `source` 字符串类型（`tg/oss/s3/netdisk/local`）+ 统一 `SourceAdapter` 接口。
- 新增来源＝注册一个 adapter（实现 `recache/health/ensureAvailable/parseRef`），媒体库零改动。
  TG 是当前唯一实装（`tgAdapter`）。
- `canRecacheEpisode / episodeRecacheCandidates`：集级「可缓存」判据，优先信引擎 `hasRecacheableSource`，
  回退时收集主源+备用源中「适配器支持重取且 ref 非空」的来源——**不再绑死当前主源**（BUG-261）。
- `episodeCacheStatus`：任务态（no-task/queued/running/failed/cancelled/interrupted）
  与字节态（`hasMediaBytes`）**分别判定**。★ BUG-977：`done` 归 `no-task` ——
  任务结束就没有任务态可说，「记录说完成」不构成「现在没有内容」的证据（字节真值只有一个）。
- `probeLibraryBackend`：**只**探资料库 API，TG 挂掉不报整库不可用（BUG-176）；来源探活（`probeSourceBackend`）
  只决定「重新缓存」入口可用，绝不参与库存活性。

## 3. 死循环根因与护栏

| 反复出现的现象 | 根因 | 护栏 |
|---|---|---|
| 列表一会儿 `/api/downloads` 一会儿 `/api/downloads/native` | 统一改造时自造分裂端点（BUG-466 已删） | 清单第 1/2 条：单一端点，native 永久删除 |
| 把 `sources` 当任务列表渲染 | 混淆「健康快照」与「任务数据」 | 清单第 3 条：`sources` 是 `/api/downloads` 的字段，只回健康/计数，不独立成端点 |
| 前端直连 orig-tg 做控制，端口顺延后全打空 | UI 认两个域 | 清单第 5 条：控制只走 `/api/downloads/:id` |
| 来源概念泄漏进资产域 | TG 知识散落媒体库组件 | `mediaSources.ts` 是唯一 import TG 的地方，组件只认 `SourceAdapter` |

## 4. 字段命名铁律（跨端一致，禁止同义反复）

- 字节：`downloaded`（已下）/ `total_size`（文件总）；快照侧 `done`/`total`（条目数）、
  `itemBytes`/`itemBytesTotal`（字节）。**不要**再发明 `size`/`length`/`bytes` 等同义词。
- 来源标识：`source`（类型字符串）+ `ref`（来源内坐标，TG=`chat:msg`）。不要混用 `native_id`/`src`/`origin`。
- 控制侧：`control.side` + `control.native_id`，不要在前端拆成两套按钮逻辑。
