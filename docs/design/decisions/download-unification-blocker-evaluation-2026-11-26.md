---
status: draft
date: 2026-11-26
topic: download
module: engine+shell
decided-by: 待用户裁定（AI 提案）
decided-at: —
landed-in: 本档（评估与修复方案，不改产品代码）
superseded-by: —
---

# BUG-1186 方案复核：隐藏问题与修复路径（2026-11-26）

> 用户诉求（2026-11-26 本轮原话）：「评估下 BUG-1186 方案，是否还有隐藏的问题，遗漏的思考？先理解问题，然后给出修复方案。」
> 前置裁定：BUG-1186 `1681e91`「选 C，暂停实现，三份文档当输入」。本档只做**复核与方案**，不改产品代码、不动 bin。
> 三份输入档：`docs/design/architecture/three-download-modules-flow-analysis.md`、`docs/design/decisions/download-unification-evaluation-2026-11-25.md`、`docs/design/specs/download-unified-view-implementation-2026-11-25.md`。

## 1. 功能定位与边界

**结论先行**：BUG-1186 的 14 项阻断中，13 项证据成立；**P0-1 的「无源码」前提被本地事实部分推翻**——兄弟项目 `D:/workspace/project/golang/origadmin/framework/projects/orig-hub-stream-ingest` 存在完整源码与 `stream-ingest.ohplug`（v0.2.1），但其契约与实现档的猜测**不一致**。真正未解决的根因不是「看不到插件代码」，而是两条：

1. **没有 daemon 侧持久任务账本**：在线流任务在插件进程内存 `Map`（`lib/ingest.js:237`），插件重启即失；`capabilities()` 又只返回 `enabled` 插件（`plugins.rs:357`）。因此「遍历制」只能保证**发现插件**，不能保证**绝对全部 / 唯一真相源**——实现档 §0「遍历制比注册制更强」的推论在任务完备性上不成立。
2. **回调疑问被压缩成单一问题**：用户说的「回调是各模块同步需求」与「注册方向（模块申报 vs daemon 拉取）」是两层独立判据，P0-2 只记了前者，后者仍悬空。

范围：本档只定义「如何让接手人按 BUG + 三档直接开工」的消项顺序、契约事实、分期判据；不实现任何协议或 UI。

## 2. 入口与导航

- 缺陷入口：git-bug `1681e91`（BUG-1186，OPEN，`stage:分析`）。
- 功能检索主线：`docs/design/specs/feature-download.md` → `docs/standards/download-api.md` §0 五条不可违反。
- 插件侧事实源：兄弟仓库 `orig-hub-stream-ingest`（本仓外，**跨仓边界必须显式承认**）。

## 3. 用户流程

现有CASE 全表见 `three-download-modules-flow-analysis.md §3`（A01–A13 / B01–B14 / C01–C14）。本轮补充的关键分支：

1. 插件进程崩溃或用户停用插件 → 插件任务行是否仍可见？（当前实现：不可见，`useStore.ts:664-669` 只对 `kind==='cache'` 保留 last-known）。
2. 插件进程重启 → 内存任务清空 → daemon 下一拍 `removed` 整批删除（当前无持久化）。
3. 在线流入库弹窗关闭 → 弹窗内轮询停止（`TemplateRenderer.tsx:749`），后台任务继续但全局面看不到（实现档 S2 未定义跨窗可发现性）。
4. TG 面板挂载 → 仍走 `getCacheTask()` 直连 `/api/tg/cache/tasks`（`TgPanel.tsx:1346-1366`）取单飞任务；与 `activityRows` 并发存在两套进度。

## 4. 动作与按钮清单

不新增按钮。既有动作真源 `activity.rs:857-890 actions_for()`；S1 插件任务 `actions=[]` 是正确的（插件 v0.2.1 无 cancel/retry 端点）。S2 若引入 verbs，必须把插件声明的字符串**映射进本地 `Action` 枚举白名单**，禁止把 capability JSON 原样当按钮下发（插件声明属不可信输入）。

## 5. 展示说明

- 「全部下载」必须含插件行；状态未识别时归「待处理」而非消失（`dlBuckets.ts:78-85` 已有此纪律，插件需复用而不是绕过）。
- 来源不可达时：行保留 last-known + 横幅直出原因，语义同 BUG-176/318；当前只对 cache 硬编码，插件必须泛化。
- 插件状态 PILL 的显示名来自 manifest `label`（`plugin.toml:2` = 「在线流入库」），不能让 `pluginDisplayName('plugin')` 回退成裸 id（`pluginStatus.ts:37-44`）。

## 6. 组件排布与前端逻辑

- 不新建 `PluginTaskRow`：复用同一行组件，按 `kind` 在既有行内选择字段槽（BUG-1185 用户原话「1种功能,2个样式,绝对违规」）。
- `toEngineStatus()` 现把任意 `ActivityTask.status` 断言成 `DownloadStatusValue`（`api/daemon.ts:214-225`）；插件行若进入 `downloads` 投影会制造类型层谎言。正确落点：`useStore.ts:690-692` 保持只投影 `kind==='download'`，插件行只留在 `activityRows`，列表按 kind 分派。
- `dlBuckets.ts` 的函数签名以 `DownloadStatusValue` 为约束；插件状态词（`running/done/error`）需另建 `taskBucket(kind,status)` 单一真源，不能靠 `as DownloadStatusValue` 强转。

## 7. 展示内容与字段

逐字段映射不要在实现档的 10 行表上补，要从**真实载荷**重建（见 §11.1）：插件 `/tasks` 实际返回 `{rows:[{id,kind,title,status,progress,note}]}`，**没有 `refId`、没有 `verbs`、没有 `tasksPath`、没有 `createdAt/updatedAt`**；实现档第 61 行用 `refId`、第 63 行把 `total=100/done=progress` 伪装成「条目数」均与事实不符。

## 8. 状态定义

建议词表（待裁定 D3）：插件侧原生 `running/done/error` 原样进入 `TaskView.status`，不翻译成引擎词；在途判定按 kind 分派——`running` 与 `error` 均算「停滞在途」（对齐 cache 侧 `failed|interrupted` 纳入 `is_in_transit` 的理由），否则错误任务从「下载中」消失。`done` 为终态。

## 9. 接口请求

- 插件任务来源：`GET /api/plugin/<id>/tasks`（经 `routes.rs:3386 any_plugin_data` 回环代理到插件 `127.0.0.1:19814/tasks`）。
- 路径真源冲突：`ui/list.json` 的 `flow.tasksPath` 与 `capabilities/tasks.json` 无该字段；实现档猜 `tasksPath` 在 capabilities 中。必须先定一个真源（建议 capabilities 增 `tasksPath`，同时让 `ui/list.json` 引用同一约定），否则两套声明会漂移。
- 写端点仍只有 `POST /api/downloads/:id`（`download-api.md §0.5`）；`plugin:<id>:<native>` 前缀分流只能映射白名单动作。

## 10. 刷新频率

`state.rs:915 activity_watch()` 每 2s 且仅在有订阅者时 `collect(Scope::All)`。**禁止**直接复用插件 `[service] timeout_ms = 600000`（`plugin.toml:8`）：插件挂起时一次 collect 会阻塞 10 分钟，下载与 TG 两路一起被拖死。需独立短超时（建议 800ms–2s）、按插件隔离失败、并限制并发。

## 11. 后端逻辑 / 复核结果 / 修复方案

### 11.1 事实取证（可复核）

| 事实 | 证据 |
|---|---|
| 插件源码与安装包在本机存在 | `projects/orig-hub-stream-ingest/`（git HEAD `0ce4838`）；`stream-ingest.ohplug` v0.2.1 |
| 真实 capability 形状 = `{version,kind,capabilities:[...],notes}`；无 `tasksPath`/`verbs` | `capabilities/tasks.json`；`.ohplug` 内同名文件已解包核对 |
| 真实 `/tasks` 载荷 = `{rows:[{id,kind,title,status,progress,note}]}` | `server.js:245` + `lib/ingest.js:246`；`id = ingest-<内容id>-<Date.now()>`，`taskRows()` 不导出 `refId` |
| 任务仅在内存 Map，无持久化 | `lib/ingest.js:237-247`；仓库内无 tasks.json 读写 |
| 任务路径的另一份声明在 UI flow | `ui/list.json` `flow.tasksPath` + `pollMs:1000` |
| `capabilities()` 只读 enabled 插件、每次现读磁盘 | `plugins.rs:349-382`（`filter(|e| e.enabled && provides…)`、`std::fs::read_to_string`） |
| 插件 service 由 daemon 启动恢复，但无看门狗 | `state.rs:1346-1378`；`plugin_children` 只在 start/stop 处理，未出现在巡检循环 |
| 代理超时 = 插件声明的 600s | `routes.rs:3416-3419`、`plugin.toml [service] timeout_ms` |
| 前端只对 cache 保留 last-known 行 | `useStore.ts:653-669` |
| TG 面板仍有直连进度请求 | `TgPanel.tsx:1346-1366` → `api/tg.ts:636 getCacheTask()` → `/api/tg/cache/tasks` |
| 验收夹具可隔离 | `state.rs:1556-1564` `ORIG_TG_DATA` 可把插件注册表与数据根整体换到临时目录 |

### 11.2 BUG-1186 之外的隐藏问题（H1–H10）

| # | 隐藏问题 | 为什么 14 项没覆盖 | 可证伪判据 |
|---|---|---|---|
| H1 | **真相源缺口**：遍历只是发现机制；任务在插件内存、插件重启即失，停用即被过滤 | P0-1 只说「源码不在」，S3 把持久化放在插件侧，未回答 daemon 侧如何保证「绝对全部」 | 插件进程重启后 `GET /api/downloads?scope=all` 仍应有该任务（状态标为未知/中断），否则 H1 成立 |
| H2 | **回调两层含义未拆**：同步机制（内部回调 vs HTTP 端点）与归属方向（模块申报 vs daemon 拉取）是两项独立裁定 | P0-2 只记「回调被删」 | 方案中必须分别给出两句裁定句；缺任一句则 H2 成立 |
| H3 | **契约字段臆测**：`{rows}` 信封、`title`（不是 `note`）、`refId` 不存在、`progress` 是百分比而非条目数 | P0-1/P0-5 只说「无证据」，未给真实形状；S2/S3 仍按猜测写 | 映射表每个字段必须可在 `taskRows()` 实测载荷中指到，否则 H3 成立 |
| H4 | **超时/阻塞/并发**：复用 `proxy_plugin_get` 会继承 600s 超时；`capabilities()` 同步磁盘 IO 进 2s 异步节拍 | P1-10 只提同步 IO，未提超时继承与多插件串行 | 注入一个 hang 住的插件服务，2s 节拍仍须产出 download/cache 两路；否则 H4 成立 |
| H5 | **降级保留只认 cache**：插件不可达时行被 `removed` 清空 | P2-12 只提 SSE 噪声，没提 UI 的 last-known 保留 | 停掉插件服务 1 拍，插件行仍在且来源标 unavailable；否则 H5 成立 |
| H6 | **类型层谎言与计数漏项**：`status as DownloadStatusValue`、侧栏计数只看 `downloads` 投影 | P0-3/P1-9 提了词表与档位，没提 TS 联合类型与计数入口 | 插件行出现后 `tsc --noEmit` 通过且侧栏「全部下载」计数含插件行；否则 H6 成立 |
| H7 | **单一进度源的等价性**：TgPanel 的 `activeTask + queuedTasks` 是单飞语义，不是 activityRows 的全量语义；`albumProgressHoldRef` 过渡窗需保留 | 实现档 S2 一句「删 HTTP 拉取」掩盖语义差 | 注入排队组 + running 组，改前/改后 UI 快照逐字段一致；否则 H7 成立 |
| H8 | **插件进程无看门狗**：进程死了既不重启也不提示，任务全失 | S3 只做任务持久化，没做进程监管 | 杀插件进程后 15s 内横幅直出「插件进程已退出」且保留 last-known；否则 H8 成立 |
| H9 | **「绝对全部」被 enabled 过滤**：用户停用插件时其未完成任务一并消失 | P1-11 只讲 `scope=active` 双口径，未讲 `capabilities()` 的 enabled 过滤 | 停用插件后未完成插件行仍可见（标「来源已停用」）；否则 H9 成立 |
| H10 | **灰度双向兼容**：旧插件（v0.2.1）无新字段、旧前端不认 `kind:'plugin'`、未知 verb 可能变假按钮 | P2-14 只写「旧前端不认识枚举」一句 | 不升级插件包只升级 hub，插件行仍可出现且无假按钮；否则 H10 成立 |

### 11.3 两个可行路线（取舍）

| | A. daemon 侧持久任务账本 + 可选回调（推荐） | B. 纯遍历 + 插件侧持久化 |
|---|---|---|
| 做法 | daemon 存 `plugin_tasks`（最近已知 TaskView + 来源 + 失效标记）；插件提交时登记，2s 轮询做对账；HTTP 回调是可选加速，不是唯一同步通道 | daemon 每次从插件 `/tasks` 现拉；插件把任务写 `<root>/data/tasks.json` 恢复 |
| 绝对全部 | 成立：来源不可达/停用仍显示 last-known | 不成立：停用或插件未升级时行消失 |
| 跨仓改动 | 插件侧可后置（先只登记视图） | 必须同时改插件并让用户重装 .ohplug |
| 代价 | 新增 daemon 表与失效语义；账本与插件态需对账 | hub 改动小，但把可靠性外包给插件版本 |
| 判据 | 插件重启/停用/进程死亡三种故障下行不消失 | 同样三判据必然 FAIL |

**建议**：选 A，但把「回调语义」拆成 D2 两问分别裁定；B 作为插件未升级期的降级兼容路径保留，不作为终态。

### 11.4 落地任务表（T01–T10，按序；每组先条款提交再代码提交再反向验收）

| # | 交付 | 文件落点 | 消项 |
|---|---|---|---|
| T01 | 复核记录入 BUG-1186 评论；三档头部补「哪些结论仍有效」 | 本档 + git-bug `1681e91` | P0-1 前提纠正 |
| T02 | 写插件任务契约规格：真实 `{rows}` 形状、路径真源、capability `version` 闸门、status 词表、verbs 白名单 | `docs/design/specs/feature-plugins.md` / `docs/standards/download-api.md` | P0-1/P0-2/H2/H3/H10 |
| T03 | 决策：账本 vs 纯遍历；写 daemon 账本表与失效标记规格 | `docs/design/decisions/` 新裁定档 | H1/H9 |
| T04 | 全字段映射表（30+ 字段逐项：来源或显式 `None`），含 `group_key`/`updated_at`/`itemBytes*` | 修订 `download-unified-view-implementation-2026-11-25.md` | P0-5/P1-8 |
| T05 | 状态/档位统一：`taskBucket(kind,status)` 单一真源；插件 `running/error/done` 入表 | `dlBuckets.ts` + `activity.rs::is_in_transit` + `daemon.ts` 类型 | P0-3/P1-9/H6 |
| T06 | daemon 新增 `plugin_source` 读路径：短超时、独立客户端、注册表按实例 id 建 `SourceHealth`、同步 IO 移出 async 节拍 | `activity.rs` / `plugins.rs` / `routes.rs` 抽公共函数（保留代理鉴权/回环校验） | P0-6/P1-8/P1-10/H4 |
| T07 | 前端泛化降级保留 + 行组件复用 + 插件状态 PILL 按实例建模 | `useStore.ts` / `DownloadPanel.tsx` / `pluginStatus.ts` | P0-4/H5/H6 |
| T08 | TG 单进度源等价替换：以 activityRows 派生 `activeTask/queuedTasks`，保留 hold 语义；插件弹窗终态在全局面可查 | `TgPanel.tsx` / `TemplateRenderer.tsx` / `useIngestGroups.ts` | S2/H7 |
| T09 | 插件进程死亡提示与 last-known；`scope=active` 从统一列表移除 | `state.rs` / `routes.rs` | H8/P1-11 |
| T10 | 验收夹具：`ORIG_TG_DATA=<tmp>` 装/卸/启停插件；反向证伪脚本逐条判红 | `scripts/verify_bug1186_*.py|cjs` | P2-12/P2-13 |

### 11.5 待用户拍板项（按 AGENTS.md §8 三段式）

- **D1 · 任务真相源**
  - 现象：实现档用遍历代替注册，插件重启/停用后任务行消失，与「绝对全部」直接冲突。
  - 处置：推荐 A（daemon 账本 + 轮询对账，回调可选加速）；B（纯遍历 + 插件持久化）作为插件未升级期兼容。
  - 请求：是否裁定 daemon 侧建持久任务账本？
- **D2 · 回调的两层含义**
  - 现象：用户「回调针对各模块同步需求」被实现档整句删掉；但「注册方向」同样未定。
  - 处置：拆成两问分别写进契约：①回调是模块内部同步机制还是跨进程 HTTP 端点；②任务由模块申报还是 daemon 拉取。建议①内部同步 + HTTP 作为可选加速，②申报为准、轮询兜底。
  - 请求：确认两问各自的答案；未确认前 T02 不得定稿。
- **D3 · 插件未升级兼容边界**
  - 现象：现网插件 v0.2.1 无新字段，S2/S3 需要插件改版并重装。
  - 处置：S1 先按旧包可运行（只读 `rows`，无按钮）；S2/S3 要求插件发版并记录最低版本。
  - 请求：确认是否接受「S2/S3 必须升级 .ohplug」作为上线前置条件。

## 12. 原型与视觉稿

不涉及新版式；沿用 BUG-1185 已验收的侧栏 DOM 原语与既有 `DownloadItem` 行。❌ 待补：插件行在「全部下载」中的字段槽位示意（等 D1 裁定后再画，避免把会被推翻的字段写进原型）。

## 13. 验收判据（解除暂停的门槛）

1. BUG-1186 首条评论追加本轮复核证据，14 项 + H1–H10 逐条标「已消 / 不适用 + 理由」。
2. 三档头部「有效 / 作废」关系与实现档 §0 的「遍历强于注册」结论按 D1 结果修订；不与源码矛盾。
3. 映射表 30+ 字段逐项有来源或显式 `None`；`running/done/error` 与 `is_in_transit`、`taskBucket` 逐字一致。
4. 契约样例来自 `stream-ingest.ohplug` 实包解析，非手写猜测；`version` 闸门与未知 verb 白名单有反向夹具。
5. T01–T10 每项有反向证伪脚本，FAIL 必须 exit 1；`ORIG_TG_DATA` 隔离验证不得污染 `%LOCALAPPDATA%\OrigHub\tg\plugins`。
6. 以上五条全绿且用户按编号确认后，才进入三闸（条款独立提交 → 代码分离提交 → 反向验收）。

## 14. 已知缺口与冲突

- 本仓无插件源码：跨仓改动必须在插件仓库单独提交、单独发版，本仓无法替用户完成安装。
- `capabilities/tasks.json` 的 `version:1` 与 `ui/list.json` 的 `tasksPath` 是两套声明；未定真源前不许写 daemon 读取逻辑。
- BUG-1186 P1-7「插件重启后自增 id 从 1 重来」与现网插件不符（`ingest-<id>-<Date.now()>`）；真实风险是**任务全失**，不是 id 复用。该条须改写而非照抄。
- `docs/bugs/` 不建镜像档；回写只走 git-bug GraphQL。

## 16. 改动面量化（2026-11-26 追加）

> 用户追问「改动哪些地方？改动大不大？」——按现有消费点实读统计，不按想象估。

| 阶段 | 本仓改动文件（实读消费点） | 规模判断 | 跨仓 |
|---|---|---|---|
| T01–T04 前提与规格 | 本档 + 三份输入档 + `feature-plugins.md` / `download-api.md` | 纯文档，0 产品代码 | 无 |
| T05 状态与档位 | `activity.rs`（`is_in_transit`/`actions_for` 穷尽 match）、`daemon.ts`、`dlBuckets.ts`、`useStore.ts` | 小：约 4 文件、几十行判定 | 无 |
| T06 读路径 | `activity.rs`（54 处 TaskKind/SourceCounts 相关引用集中在此文件）、`plugins.rs`（`capabilities()`）、`routes.rs`（代理抽取）、`status.rs`（2 处） | 中：后端改动集中在 1 个主文件 + 2 个辅助文件；需新 HTTP 客户端与短超时 | 无 |
| T07 前端投影 | `useStore.ts`（14 处）、`useIngestGroups.ts`（6）、`api/daemon.ts`（8）、`pluginStatus.ts`（2）、`DownloadPanel.tsx`、`MainLayout.tsx`、`dlBuckets.ts`、`TgPanel.tsx` | 中：约 8–10 文件；核心是「泛化降级保留」与「不新建第三种行组件」 | 无 |
| T08 单一进度源 | `TgPanel.tsx`、`TemplateRenderer.tsx`、`useIngestGroups.ts` + 等价性验收脚本 | 中：语义置换，代码量小但回归面大 | 可选 |
| T09–T10 账本与验收 | 新增 daemon 任务账本（仿 `task_store.rs` 形态）+ `state.rs` + `routes.rs` + 新验收脚本 | **大**：语义与持久化最重，非行数问题 | 无 |
| S2/S3 插件侧 | 本仓零改动 | 小（3 文件）但需**发版 + 用户重装 .ohplug** | 插件仓库 `lib/ingest.js` / `server.js` / `capabilities/tasks.json` |

**结论**：hub 内是「中等偏大」——文件数约 12–15 个，核心改动集中在 `activity.rs` 与前端投影层；真正的大头是 T09 账本语义、跨仓发版与反向验收夹具，不是代码行数。S1（只读接入 + 行展示）可独立先做，约 5 个 hub 文件、不改插件；S2/S3 必须跨仓，属另一档工作量。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M1–M5 的结论 / 落点 / 触发时机逐条留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 实现暂停，三份文档只作输入 | BUG-1186 `1681e91` 现象段、三档头部 | 用户 2026-11-26 00:19「选 C，暂停实现」 |
| `M2` | P0-1「无源码」前提部分推翻：源码与 .ohplug 在本机兄弟目录，但契约与猜测不符 | 本档 §11.1 / §14 | 本轮实读兄弟项目与 ohplug 解包 |
| `M3` | AI 撤回实现档 §0「遍历制强于注册制」在任务完备性上的推论；遍历只解决发现，不解决真相源 | 本档 §1 / §11.3 | 本轮对照 `lib/ingest.js:237` 与 `plugins.rs:357` 后 |
| `M4` | 回调疑问拆成「同步机制」与「归属方向」两问，不再合并为一条待拍板 | 本档 D2 | 复核 BUG-1186 P0-2 时发现两层语义被压缩 |
| `M5` | 改动面按消费点实读统计：hub 内中等偏大（约 12–15 文件），大头是账本语义与跨仓发版 | 本档 §16 | 用户 2026-11-26「改动哪些地方？改动大不大？」 |
