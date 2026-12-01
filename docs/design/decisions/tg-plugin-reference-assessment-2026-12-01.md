---
status: draft
topic: governance
module: engine+shell
date: 2026-12-01
decided-by: 用户（2026-11-19「TG 应该也必须要能全量迁」；2026-12-01「界面排版可以进行重新设计统一化，但是需求，操作，逻辑要求可以100%复刻」）
decided-at: 2026-12-01
landed-in: 无（本轮只做查证 + 评估 + 完整方案，未改产品代码）
superseded-by: —
scope: 「Telegram（全功能）」vs「Telegram · 参考插件（对照）」能力差距、插件化接口缺陷、100% 功能度复刻口径与可执行方案（BUG-1218）
enforced-by: 改插件宿主、tg-ref 或 TG 工作台前先对齐本文 §8–§11；由插件 conformance + 真实 DOM/生命周期判据落地
ref: decisions/tg-plugin-reference-migration-correction-2026-11-19.md；decisions/tg-plugin-reference-migration-plan-2026-11-19.md；specs/feature-plugins.md；specs/plugin-ingest-host-owned-write-2026-11-26.md；decisions/plugin-lifecycle-full-assessment-2026-11-23.md；git-bug BUG-1095 / BUG-1152 / BUG-1218
---

# TG 参考插件（对照）评估与插件接口改进方案（BUG-1218，2026-12-01）

## 0. 用户要求（原文）

> Telegram 作为全功能。Telegram · 参考插件（对照）作为插件化，功能完全不正常。分析 TG 插件，评估插件化当前缺陷、插件接口需要的改进、差别、问题点等等。当前「Telegram · 参考插件（对照）」看上去完全无法使用。

## 1. 先纠一个前提：它"不是全功能 TG 的插件版"

- 用户 2026-11-19 裁定（`tg-plugin-reference-migration-correction-2026-11-19.md §1`）：**TG 必须全量迁到插件形态，作为第一个参考插件/模板项目**，「内部/外部只是部署边界，不是能力边界」。
- 但当前 `tg-ref` 的 `capabilities/tasks.json` 自述：「**只读对照插件**：频道列表来自内置 orig-tg 的 `/api/tg/dialogs`，不写库、不入库、不采集」。
- ⇒ **现状是"只读对照演示"，不是裁定要求的"全功能参考模板"**。用户拿它当插件化 TG 用，期望与实体定位错位——这是"看上去完全无法使用"的第一层原因。

## 2. 实体与真实运行态

| 项 | 事实 | 证据 |
|---|---|---|
| 位置 | `%APPDATA%\com.origadmin.orighub\plugins\tg-ref\` | 数据目录 |
| 注册 | `plugins.toml`：`id=tg-ref` v0.2.0、`provides=["health"]`、`proxy_support="none"`、`base_url=127.0.0.1:19831`、`enabled=true` | 原文 |
| server.js | 实现 7 个 GET + `POST /ingest`：health/dialogs/messages/thumb/message/tasks/message-detail/ingest（`server.js:165-312`） | 源码 |
| 实际可用 | `/health` 200 upstream=19787；`/dialogs?page=1` 200 返回真实频道；经 daemon `/api/plugin/tg-ref/health` 200 | 2026-12-01 HTTP 实测 |
| 启动异常 | `plugin-tg-ref.log`：**76 次 `EADDRINUSE 127.0.0.1:19831`** + 17 次 `listening` | 日志原文 |
| catalog | `/api/plugins/catalog` 只有 cdn-accel / stream-ingest 两项（编译期常量 `routes.rs:2100-2111`），**tg-ref 不在其中** | 实测 + 源码 |

**结论**：不是"完全挂死"——端点能返回真实数据；但**能力降级 + 启动刷屏 + UI 无法正式安装**，合起来在用户视角就是"完全无法使用"。

## 3. 三层问题（按性质区分）

### 3.1 已实现但"未接通"

| 能力 | 实现位置 | 为什么没生效 |
|---|---|---|
| dialogs/messages/thumb/message/tasks/ingest 7 端点 | `tg-ref/server.js:165-312` | manifest `provides=["health"]` 只声明 health ⇒ `capabilities()`（`plugins.rs:349`）按 `provides` 过滤，tasks 能力永不拾取 |
| `capabilities/<cap>.json` 消费 | `plugins.rs:349-370` | tg-ref 的能力文件名是 `capabilities/tasks.json` 但 `provides` 不含 tasks ⇒ 文件名与声明矛盾 |
| `POST /ingest` 入库 | `server.js:282-309` | 声明写"不入库"、UI 未暴露入库动作 ⇒ 代码在、用户够不着 |
| 代理注入 | `state.rs:1250-1266`（`ORIG_PLUGIN_PROXY`） | tg-ref `proxy_support="none"` ⇒ 不注入；而它又依赖上游 TG（需代理），链路断裂 |
| 数据目录隔离 | `state.rs:1239-1245` | 已提供，tg-ref 未使用（`server.js` 无本地持久化） |
| `/api/plugin/:id/*` 代理 | `routes.rs:3396-3428` | 已实现，但 `provides`/UI 未把插件页面接进导航 |

### 3.2 完全未实现（接口层缺口）

| 缺口 | 证据 | 影响 |
|---|---|---|
| 插件 → 宿主 `/host/v1/*` 写通道 | 全仓 grep 零命中 | 插件无法写库、无法登记任务/媒体，只能转发到内置 TG |
| 宿主 → 插件 `/plugin/v1/*` 控制面 | 零命中 | 无统一启停/配置/能力协商端点 |
| 插件 SSE 事件回传 | 零命中 | 插件进度/错误无法进入统一事件流 |
| 插件令牌 / 交接区 | 零命中 | 插件拿不到安全上下文，宿主无法审计插件动作 |
| 宿主标准 UI 能力（tree-stream / filters / selection / account / schema / preview-ticket） | 零命中 | 插件 UI 只能靠 `ui/*.json` 声明式页面，无法表达 TG 三栏工作台（与 11-19 裁定冲突） |
| 插件 update 端点 | 零命中 | 装上后无法在 UI 升级版本 |

### 3.3 生命周期缺陷（Bug 层）

- `state.rs:1227-1233` spawn 幂等只查内存 `plugin_children`；孤儿进程占 19831 时 daemon 看不到 ⇒ 重复 spawn ⇒ EADDRINUSE 崩溃 ⇒ 76 次刷屏。
- `state.rs:1293-1302` restart = stop + start，无端口释放等待、无 spawn 失败回调。
- `state.rs:1346-1377` 每次 daemon 启动 restore 所有 enabled 插件，无占用预检。
- 对比内置 TG 有完整 watchdog（`state.rs:1062-1076` 链路探测 + 限频重启）；注册表插件**无看门狗**。

## 4. 与全功能 Telegram 的差距对照

| 能力 | 内置 Telegram | tg-ref 插件 | 性质 |
|---|---|---|---|
| 频道列表 | `/api/tg/dialogs` | 转发内置（可用） | 借用，非自主 |
| 消息历史/缓存 | 本地 store + MTProto | 转发 `/api/tg/monitor/messages` | 借用 |
| 缩略图 | `/api/tg/thumb` | 转发 | 借用 |
| 入库 | 完整缓存任务队列 | `POST /ingest` 转发但未接通 UI | 已实现未接通 |
| 会话/凭据 | 内置 + 文件 | 无（声明不持有） | 完全缺失 |
| 代理 | 完整（HTTP/TG 双通道 + 来源标签） | `proxy_support=none` 不注入 | 配置错误 |
| SSE 进度 | 完整 | 无 | 接口缺 |
| UI 三栏工作台 | 完整 | 声明式 list 页，无 tree-stream/filters/selection | 接口缺 |
| 安装/升级 | 随 app | 不在 catalog，无 update | 接口缺 |
| 生命周期 | watchdog + 限频重启 | 无看门狗、端口冲突刷屏 | 缺陷 |

## 5. 改进方案（按依赖与优先级）

| 优先级 | 项 | 代码落点 | 说明 |
|---|---|---|---|
| P0 | **修生命周期**：spawn 前探测 `base_url` 端口，被占则判为"已在跑/外部实例"不重复 spawn；restart 后等端口释放；spawn 失败写 `lastError` 并限频 | `state.rs:1220-1302` | 止住 76 次刷屏，成本最低 |
| P0 | **修声明一致性**：tg-ref `provides` 补 `tasks`，`capabilities/tasks.json` 的 `provides` 同步；`proxy_support` 改 optional（它依赖 TG 代理） | `plugins.toml` + `capabilities/tasks.json` | 让已实现的 7 端点被能力系统拾取 |
| P1 | **把 tg-ref 纳入 catalog + update 端点** | `routes.rs:2100-2111`、`post_plugin_install` 系列 | 用户可经 UI 安装/升级，不再靠历史遗留目录 |
| P1 | **补 `/host/v1/*` 写通道**（任务登记、媒体落库、事件上报三端点） | daemon 新路由 + 插件 server.js | 插件不再"转发内置 TG"，具备自主能力 |
| P1 | **补插件 SSE 事件回传** | daemon `/api/plugins/:id/events` + `activity.rs` 增 Plugin TaskKind | 插件进度进入统一事件流 |
| P2 | **宿主标准 UI 能力**（tree-stream / filters / selection / account / schema / preview-ticket） | 前端 `domains/plugins` + `ui/*.json` schema | 兑现 11-19 裁定"TG 三栏拆解为标准能力组合" |
| P2 | **插件令牌 / 交接区** | daemon 签发短时 token + 插件读取上下文 | 安全审计插件动作 |
| P3 | **conformance 判据**：以内置 TG 为基线，逐项断言参考插件可达同等能力 | `tauri-shell/verify/` 新脚本 | 防止"演示插件"冒充"参考模板" |

## 6. 结论（可直接执行的方向）

1. **现状纠正**：tg-ref 是"只读对照演示"，不是 11-19 裁定要的"全功能参考模板"。用户 2026-12-01 已给出目标口径——界面可重排，需求/操作/逻辑必须 100% 复刻——因此"明确定位为演示并另立模板"这条退路作废；tg-ref 必须沿 §8 路线 C 升级为真正的全功能参考插件。
2. **最短见效**：P0 两项（生命周期 + 声明一致性）先做，止住刷屏、让已写的端点进入统一能力系统；但它们只止血，不等于 100%。
3. **接口层是真短板**：`/host/v1/*`、插件 SSE、标准 UI 能力、令牌/update 全是零实现——这是"插件化当前缺陷"的根，补上它们才谈得上"TG 全量可迁"。

## 8. 100% 功能度复刻口径（2026-12-01 用户裁定）

用户原话：「缺失点补充方案，比较问题，解决方案。目标是做到 100% 完整功能度。界面排版可以进行重新设计统一化，但是需求，操作，逻辑要求可以 100% 复刻。这里需要评估出完整方案。」

### 8.1 "100%" 的可验证定义

100% **不是**像素级 DOM 相同，也不允许以"插件形态不同"为由删操作。判据由五层组成，缺一即 FAIL：

| 层 | 要求 | 反例 |
|---|---|---|
| 操作可达性 | 内置 TG 每一个用户可执行动作，在插件页都有等价入口（位置/样式可变，动作不能消失） | 插件只有「查看内容」，没有监控/筛选/入库/任务管理 |
| 业务语义 | 每个动作的幂等键、游标、状态机、成功/失败/空态、已读/完成语义与内置一致 | 用 offset 假分页替代 `beforeId` 游标；删除规则连带删命中历史 |
| 数据完整性 | 标准媒体描述符、来源归属、`ref`、内容 hash、字节落点、归仓所有权一致 | `ref` 写绝对路径；插件直写 `library.db` |
| 不变量 | 唯一播放器、宿主唯一写者、浏览面/入库面分离、零插件 JS、零逐插件分支 | 插件 `import TgPanel` 寄生；`pluginId === 'tg-ref'` 分支 |
| 可处置错误 | 错误分类、i18n、重试/取消/置顶语义、日志与 SSE 事件与内置一致 | 502 原文直出；任务失败无原因 |

### 8.2 三条路线比较

| 路线 | 做法 | 结论 |
|---|---|---|
| A 保留只读对照 | 修文案、补几列、继续转发内置 `/api/tg/*` | **否决**：与 11-19「TG 必须全量插件化，作为第一个模板」和 12-01「100% 完整功能度」同时冲突 |
| B `workbench` 寄生内置 `TgPanel` | 插件页直接挂宿主组件，做到 DOM 一致 | **否决**：11-23 M6 已撤回；脱离性为零，绕过能力抽象，工具栏错位 |
| C 宿主标准能力 + 插件数据适配（采用） | 宿主补 `tree-stream`/能力接口/写通道；tg-ref 用标准契约暴露同一组能力；内部与外置只是部署边界 | 唯一满足 100% 且可给第三方当模板的路线 |

### 8.3 能力基线逐项对照（C1–C16）

「内置基线」取 `TgPanel.tsx` / `api/tg.ts` / `orig-tg/src/routes.rs` 的真实端点与 testid；「tg-ref 现状」取用户端 `plugin.toml` / `ui/*.json` / `server.js` 实测。表内"借用"= 依赖内置 TG 存活，外置后即失效，不算插件自有能力。

| # | 内置能力（基线） | tg-ref 现状 | 缺口性质 | 解决方案 |
|---|---|---|---|---|
| C1 | 会话/账号：`/session`、`/start`、`/code`、`/diag`、`/logs`；APP_ID/HASH 运行时可覆盖 | 无会话、无凭证、无账号入口 | 完全缺失 | 插件自持 MTProto 会话；宿主 `account.flow:phone-code` + `settings.schema` 统一表单 |
| C2 | 频道目录：`/dialogs` 缓存优先 + scanning、`/folders`、置顶/搜索 | 只转发 `/dialogs?page`，无 folders/scanning/搜索 | 借用 + 降级 | `source.tree` 标准端点返回节点、badge、未读、置顶、分组；搜索走 `source.search` |
| C3 | 监控频道：`/monitor/channels` 增删、自动归档目标、标记已读 | 无 | 完全缺失 | `source.monitor` 契约 + 宿主监控按钮/次栏槽位 |
| C4 | 收集规则：`/monitor/filters` 增删改、编辑名/词、done、read、命中分页 | 无 | 完全缺失 | `filter` 能力 + 规则状态机（done 封口、read 游标只进不退）逐字复刻 |
| C5 | 历史回溯：`/monitor/backfill` 起止日期、进度、取消、bounds | 无 | 完全缺失 | `/plugin/v1/monitor/backfill/*` + SSE 事件；日期按 UTC 当日 00:00 |
| C6 | 消息流：`/monitor/messages` 本地游标 + 在线回补 + q/tag；`/messages` 在线历史；`/stored` 聚合；`/monitor/search` | 只有 `/messages` 读本地已存；详情先查 stored 再单条取 | 借用 + 缺 q/tag/search/stored | `source.items` 统一描述符 + cursor；离线降级与在线回补语义对齐 |
| C7 | 相册组与链接预览：`groupAlbums`、`/api/tg/link` 返回 `album[]` | `groupText` 只是字符串，无 album 数据 | 降级 | 标准 `group{id,count}` + `album[]`；预览走宿主 ticket |
| C8 | 缩略/文件/播放：`/thumb`、`/file` Range、`/local`；`delivery=local|online`；唯一播放器 | 只代理 `/thumb`，无播放入口 | 借用 + 完全缺失 | 未归仓字节写交接区 → `/host/v1/preview` 换 ticket → `store.openViewer`；不自带播放器 |
| C9 | 入库弹窗：`titleHint`、`seriesKey/Hint/Id`、`numberingMode`、`seasonNo`、`episodeOverrides`、`landingRows`、`contentType`、`explicitNumbering` | 只收 `chatId/messageIds/groupId/titleHint` | 业务语义大量缺失 | `batch.ingest` 标准 flow 暴露全字段；宿主收口写库，插件只提交意图 |
| C10 | 缓存任务：单条/批量 cancel/retry/delete、置顶/取消置顶、by-item、items/gaps | `/tasks` 仅返回 `id/status/progress/note` 子集 | 借用 + 降级 | `cache.tasks` 标准任务模型 + 插件 SSE；任务状态来自宿主真源 |
| C11 | 缓存治理：`/cache/stats`、`/clear/preview`、`/cache/clear`、`/stored/:id` | 无 | 完全缺失 | 宿主 `/host/v1/paths` + 交接区 GC；清理只删字节不删记录 |
| C12 | 工具栏/次栏：监控菜单、全局搜索、历史、标题归位；过滤检索框完整且有清空键 | 声明式 card，工具栏空白，无全局搜索/历史 | 宿主 UI 能力缺 | `tree-stream` 布局 + 标准 toolbar 槽位；位置可重排，操作集不减 |
| C13 | 错误与可观测：`tgFailureMessage` 分类、i18n、原文只进日志、`diag/logs`、activity 广播 | `502 {error:...}` 原文直出，无事件流 | 完全缺失 | 统一 `{error:{code,message_key,retryable}}`；SSE 进 activity |
| C14 | 生命周期：安装/启用/停用/重启/升级、watchdog、端口预检 | 76 次 EADDRINUSE、无 catalog、无 update | 缺陷 + 接口缺 | spawn 前端口探测、lastError、限频 watchdog、catalog/update 端点 |
| C15 | 代理：`proxy_support=optional`，注入 `ORIG_PLUGIN_PROXY` 与来源标签 | `proxy_support=none`，链路断裂 | 配置错误 | manifest 改 optional；全局/独立模式都显示只读派生值；插件只读注入值 |
| C16 | 架构边界：零插件 JS、宿主唯一写者、不寄生 `TgPanel`、无 `pluginId` 分支 | 退化为只读演示/转发内置 | 方针违例 | 走路线 C；`/plugin/v1/*` + `/host/v1/*` 双 HTTP 面；静态断言 |
| C17 | **操作逻辑链与用户操作简易性**：从入口→发现→筛选→入库→任务→结果→下一步的完整链路可走通；未登录/代理错/任务失败都能就地恢复 | 只有「频道→内容→详情/入库」断链；失败原文直出，无登录/代理/重试恢复入口；无批量顺序与任务后续 | 链路断裂 + 操作负担高 | 按 §8.6 复刻六条主链；目标达成点击数/跳转数不高于内置，空/错态必须给下一步按钮 |

### 8.4 宿主接口改造清单

| 面 | 新增/补齐 | 关键契约 | 对应缺口 |
|---|---|---|---|
| manifest | `provides` 从 `["health"]` 扩为 `source.tree` / `source.items` / `source.search` / `source.monitor` / `filter` / `batch.ingest` / `cache.tasks` / `account.flow` / `config.schema` / `preview.ticket` / `health` | 能力名是有限枚举；未知能力优雅忽略并标 compat | C1–C10 |
| 宿主→插件 `/plugin/v1/*` | `health`、`register`、`config`、`sources/tree|items|search`、`monitor/channels|filters|backfill`、`cache/tasks`、`events` | cursor+limit、Unix ms、`{error:{code,message_key,retryable}}`；未知版本不炸 | C2–C7/C10 |
| 插件→宿主 `/host/v1/*` | `paths`、`ingest`、`cache/report`、`logs`、`notify`、`preview` | `ORIG_PLUGIN_TOKEN` 绑定 plugin id；`ref=<plugin-id>:<opaque>`；path 限制在交接区 | C8/C9/C11/C16 |
| SSE | `GET /api/plugins/:id/events`；activity 增 `PluginTaskKind` | 进度/错误/完成实时进统一事件流，不另开插件轮询 | C10/C13 |
| 预览 ticket | 宿主签发短时 URL；插件只交字节，不给绝对地址 | 归仓后播放走宿主；未归仓预览不把宿主变任意 URL 代理 | C8 |
| 令牌/交接区 | spawn 前生成 token；`handoffDir=<data>/plugins/<id>/handoff` | canonicalize 前缀校验；归仓失败不写 DB；GC 按交接标记 | C9/C11/C16 |
| catalog/update | 注册表可发现 tg-ref；`update` 端点与小版本兼容 | 安装/升级/回滚全在 UI；不再靠历史遗留目录 | C14 |
| 代理 | `proxy_support=optional` + `ORIG_PLUGIN_PROXY`/`_SOURCE` | 全局模式显示只读派生值；`none` 与直连不注入 | C15 |

### 8.5 UI/操作复刻（允许重排，不允许删逻辑）

采用一个任何插件都能声明的 `tree-stream` 标准布局，宿主按能力装配，不为 tg-ref 写分支：

- **左栏 source tree**：频道/分组/置顶/未读 + 监控频道开关 + 收集规则入口；点击后标记已读的语义与内置一致。
- **中栏 source stream**：消息卡（缩略图、标题、类型、时间、相册组标记、缓存态）+ tag 过滤 + 搜索 + 多选 + 无限滚动真游标；整行可点、复选框≥16px、正文≥13px、次级≥12px、按钮≥36px。
- **右栏 detail/flow**：消息详情、单条/整组入库流程（全字段落位表单）、任务详情与 gaps；动作集由面决定（浏览面带播放，入库面零播放）。
- **顶栏/次栏**：标题归工具栏 L1；监控、全局搜索、历史归标准槽位；过滤检索框常驻清空键且完整可见（BUG-1211 几何判据）。
- **禁止**：插件带 JS/iframe、宿主 import `TgPanel`、`pluginId === 'tg-ref'`、插件自带播放器/数据库路径。

布局尺寸、列宽、配色可重设计统一化；判据不是 DOM 一样，而是 C1–C17 的操作、状态、数据、错误逐项等价。

### 8.6 操作逻辑链与用户操作简易性

用户补充裁定：除单点能力外，必须评估「操作逻辑链、用户操作简易性」。判据是**用户能否用不高于内置的代价走完一条完整任务**，而不是每个按钮单独存在。

| 链路 | 内置基线（必须复刻的操作顺序） | 插件版判定 |
|---|---|---|
| L1 首次可用 | 进入页 → 未登录态提示 → 手机号 → 验证码 → 会话就绪 → 频道自动加载 | 不得让用户先去别处开代理/装依赖再回来；代理未配置时在当前页给入口，改完回到原步骤 |
| L2 发现→入库 | 频道树选择 → 消息流加载 → 规则/搜索/tag 缩小范围 → 选中单条或整组 → 入库弹窗（默认落位已填） → 确认 → 任务态可见 → 完成可播放/失败可重试 | 任一环节跳页即判 NG；入库默认值不得要求用户手填季/集/内容类型才能提交 |
| L3 监控闭环 | 添加监控频道 → 设归档目标 → 新消息红点 → 标记已读 → 查看历史 | 红点、已读游标、历史入口三件事必须串成一条链，不能只做开关 |
| L4 回溯闭环 | 打开回溯 → 选日期 → 开始 → 进度/剩余/取消 → 完成 → 消息流可见回溯结果 | 进度条与取消按钮必须同屏，取消后保留原筛选上下文 |
| L5 批量落位 | 多选/整组 → 调整顺序 → 季/集编号（含高级覆写） → 提交 → 幂等结果 → 任务列表 | 不允许「先去媒体库手工改集数」作为替代路径；关闭弹窗可恢复原选择 |
| L6 失败恢复 | 失败原因分类 → 就地重试/登录/代理/升级入口 → 回到原链路断点 | 只给 `502` 原文、让用户猜下一步 = FAIL；错误不能清空筛选/选择/滚动位置 |

**操作简易性六条硬判据**：

1. 达成同一目标所需点击数与页面跳转数 **不高于内置基线**（排版可减少，绝不增加）。
2. 每个动作 1 步可达；没有「隐藏按钮 → 右键 → 二级菜单才能开始」的断点。
3. 空态、未登录态、错误态必须给出**下一步按钮**，不是只显示说明文字。
4. 上下文保持：筛选词、tag、选择集、滚动位置在弹窗关闭/任务跳转后保留，除非用户显式清空。
5. 状态可见：任务进度/取消/重试入口固定在标准 toolbar 或次栏，不埋进三级详情。
6. 术语和 i18n key 与内置一致；按钮文案不得出现「只读」「对照」「演示」等降级暗示。

## 9. 实施分期（按依赖，不按愿望）

| 阶段 | 内容 | 完成定义 |
|---|---|---|
| P0 止血与冻结 | 修端口预检/lastError/限频；manifest 声明与 `tasks.json` 对齐；冻结 C1–C17 基线（含 L1–L6 操作链与六条简易性判据）到 `verify_shots/plugin-tg-conformance/baseline.md` | 连续 20 次启停无 EADDRINUSE；基线逐项对照 `TgPanel` + `api/tg.ts`，缺项 FAIL；L1–L6 每链记录点击数/跳转数，插件高于内置即 FAIL |
| P1 宿主通用接口 | `PluginRegistry::capabilities(cap)` + `/plugin/v1/*` + `/host/v1/*` + token/handoff + SSE + catalog/update + proxy 注入 | 与 TG 无关的 demo 插件可零 hub 改动接入；token/path/ref 越界反向判据全红 |
| P2 标准 UI 能力 | `tree-stream`、SourceTreePanel/SourceItemGrid/SourceFilterPanel/BatchIngestBar/AccountFlowPanel/TaskPanel、toolbar 槽位、preview-ticket | 现有四布局快照零回归；真实 DOM 几何与 testid 锚点达标 |
| P3 tg-ref 数据适配 | 插件自持 TG 会话/HTTP 适配，把 C1–C16 映射到标准端点；入库改走 `/host/v1/ingest`，不再转发内置缓存任务 | 外置插件不依赖内置 TG 也能完成收消息→入库→播放；借用端点计数为 0 |
| P4 双跑与退场 | 同一 ref 只启用一份 TG；默认切插件，保留回退开关；删除内置 `tg_enabled` 分支与私有 `api/tg.ts` 调用 | kill 插件后库内播放不中断；禁用插件后核心下载/文件/媒体库零回归 |
| P5 conformance | C1–C16 常态全绿 + `--teeth` 每项注入缺失必须 FAIL + exit 1 | TG 报告成为第三方模板基线；真机由用户逐条确认 |

## 10. 验收判据（缺一即 FAIL）

1. **能力**：C1–C17 逐项有断言；任一能力只在内置 TG 存在而插件缺失 ⇒ FAIL。C17 另按 §8.6 的 L1–L6 与六条简易性判据逐链断言。
2. **静态**：宿主 `pluginId === 'tg-ref'` 计数 0；插件页 import `TgPanel` 计数 0；插件自带 JS/iframe 计数 0；`ORIG_TG_DB` 注入计数 0。
3. **Wire**：抓 `/plugin/v1/*` 与 `/host/v1/*`；`ref` 不含 `/` 或 `\`，`path` 必须在交接区内；无 token/错 token/冒用前缀全部 401/422。
4. **真 DOM**：tree-stream 三栏与 toolbar 槽位存在；检索框四边框完整、清空键在框内；卡片展开区落在卡片外壳内；正文/按钮/复选框几何达标。
5. **业务**：过滤规则 done/read、回溯 start/cancel、批量重试/取消/置顶、落位字段、内容类型、已入库幂等等语义与内置逐项一致。
6. **生命周期**：20 次重启无端口冲突；watchdog 只限频重启一次；catalog 可安装/升级/回滚。
7. **代理**：`proxy_support=optional`；`ORIG_PLUGIN_PROXY` 与 `ORIG_PLUGIN_PROXY_SOURCE` 真实注入；插件私有配置不含代理字段。
8. **解耦**：归仓后 kill 插件，库内播放、详情、媒体库不受影响；插件停用后宿主零残留。

## 讨论节点台账

| 节点 | 结论 | 落点 | 时机 / 原话 |
|---|---|---|---|
| `M1` | TG 必须全量插件化、作为第一个参考模板（用户裁定） | `decisions/tg-plugin-reference-migration-correction-2026-11-19.md §1` | 2026-11-19「TG 应该也必须要能全量迁……这是一个模板项目」 |
| `M2` | 现状 tg-ref 是只读对照演示，与 M1 定位错位；且端点实测可用，问题在能力声明/生命周期/UI 接通 | 本文 §1-§3；BUG-1218 | 2026-12-01「看上去完全无法使用」 |
| `M3` | 接口层真缺口 = `/host/v1/*` + 插件 SSE + 标准 UI 能力 + 令牌/update 零实现 | 本文 §3.2/§5 | 2026-12-01 评估 |
| `M4` | 用户给出 100% 口径：排版可统一重设计，但需求/操作/逻辑必须 100% 复刻；"保留只读演示"与"降级为演示另立模板"两条退路作废 | 本文 §8.1/§8.2；BUG-1218 | 2026-12-01「目标是做到100%完整功能度。界面排版可以进行重新设计统一化，但是需求，操作，逻辑要求可以100%复刻」 |
| `M5` | 100% 被拆成 C1–C16 可判据能力表；当前 tg-ref 多为"借用内置/降级/完全缺失"，不是简单文案问题 | 本文 §8.3 | 2026-12-01 插件文件与内置 `api/tg.ts` 逐项对照 |
| `M6` | 采用路线 C（宿主标准能力 + 插件数据适配）；P0→P5 分期，先止血与宿主接口，再适配 tg-ref，最后双跑退场 | 本文 §8.2/§9 | 2026-12-01 完整方案评估；继承 11-19 M1–M6 与 11-23 M6 |
| `M7` | 用户补充第 17 项：操作逻辑链与用户操作简易性。100% 不只看按钮清单，还要求 L1–L6 主链可走通、点击数/跳转数不高于内置、空错态给下一步按钮、上下文保持 | 本文 §8.3 C17 / §8.6 / §9 P0 / §10 | 2026-12-01「TG还有一点需要加入评估,操作逻辑链,用户操作简易性」 |
