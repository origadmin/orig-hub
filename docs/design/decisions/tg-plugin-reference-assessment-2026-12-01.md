---
status: draft
topic: governance
module: engine+shell
date: 2026-12-01
decided-by: —
decided-at: —
landed-in: 无（本轮只做查证 + 评估 + 方案，未改产品代码）
superseded-by: —
scope: 「Telegram（全功能）」vs「Telegram · 参考插件（对照）」能力差距、插件化接口缺陷与改进方案（BUG-1218）
enforced-by: 待用户拍板后由插件 conformance + 生命周期判据落地
ref: decisions/tg-plugin-reference-migration-correction-2026-11-19.md（用户裁定 TG 必须全量插件化、作为第一个模板）；decisions/plugin-lifecycle-full-assessment-2026-11-23.md；git-bug BUG-1095 / BUG-1152 / BUG-1218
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

1. **现状纠正**：tg-ref 是"只读对照演示"，不是 11-19 裁定要的"全功能参考模板"。要么把它升级为全功能参考（P0→P1→P2 全做），要么明确降级为演示并另立真正的 TG 模板插件——两条路都可，但不能维持现状。
2. **最短见效**：P0 两项（生命周期 + 声明一致性）先做，止住刷屏、让已写的 7 端点真正可被 UI 调用。
3. **接口层是真短板**：`/host/v1/*`、插件 SSE、标准 UI 能力、令牌/update 全是零实现——这是"插件化当前缺陷"的根，补上它们才谈得上"TG 全量可迁"。

## 7. 讨论节点台账

| 节点 | 结论 | 落点 | 时机 / 原话 |
|---|---|---|---|
| `M1` | TG 必须全量插件化、作为第一个参考模板（用户裁定） | `decisions/tg-plugin-reference-migration-correction-2026-11-19.md §1` | 2026-11-19「TG 应该也必须要能全量迁……这是一个模板项目」 |
| `M2` | 现状 tg-ref 是只读对照演示，与 M1 定位错位；且端点实测可用，问题在能力声明/生命周期/UI 接通 | 本文 §1-§3；BUG-1218 | 2026-12-01「看上去完全无法使用」 |
| `M3` | 接口层真缺口 = `/host/v1/*` + 插件 SSE + 标准 UI 能力 + 令牌/update 零实现 | 本文 §3.2/§5 | 2026-12-01 评估 |
