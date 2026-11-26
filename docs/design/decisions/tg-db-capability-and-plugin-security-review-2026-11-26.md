---
status: draft
topic: tg-db-and-plugin-security
module: engine+shell
date: 2026-11-26
decided-by: 用户 2026-11-26 要求审查「TG 数据库能力 + 第三方插件机制」；本轮只审查与出改进设计，未改产品代码
decided-at: —
landed-in: 无（本轮只出文档）
superseded-by: —
scope: TG 数据库能力的保留边界、第三方插件的权限/隔离/数据访问/接口规范/审计/异常处理；不改任务契约（BUG-1186）、不改 UI 样式
enforced-by: 待拍板后由 conformance + 静态门禁落地
ref: 08-plugin-architecture.md §4/§5.2/§8；02-backend-architecture.md §6；plugin-standalone-and-db-separation-2026-10-30.md §5；plugin-lifecycle-full-assessment-2026-11-23.md §4 L12；plugin-development-status-roadmap-2026-11-26.md §3.3；specs/plugin-ingest-host-owned-write-2026-11-26.md §2/§10
---

# TG 数据库能力与第三方插件安全审查（2026-11-26）

> **定位**：结合当前实现做设计审查，输出按严重程度排序的问题清单与可直接接手的改进设计。
> **方法**：先列「已定不变量」与代码事实，再按 P0/P1/P2 定级，最后给接口/审计/异常的具体形状。**不把纸面契约当现状**。

---

## 0. 已定不变量（事实，不再当分叉回抛）

| # | 不变量 | 来源 |
|---|---|---|
| I1 | **TG 必须具备数据库功能**：TG 保留自有库与本地写权（会话/消息流水/缓存任务/监控游标），不是把 TG 变成无状态客户端 | 用户 2026-11-26 本轮明确要求 |
| I2 | 插件不得直写宿主媒体库；宿主必须提供**受控的读写接口**替代 | 用户 2026-11-26；`08-plugin-architecture §5.2`；`02-backend §6` |
| I3 | `library.db` 单写者 = orig-daemon；`tg_store.db` 单写者 = orig-tg；两库互不跨写 | `02-backend §6` |
| I4 | 第三方插件是不可信外部代码，安装即授权；权限必须显式、可枚举、可撤销 | `08-plugin-architecture §1/§8` |
| I5 | 拒绝服务与越权写入必须 fail-closed；非安全 UX 回退才 fail-open | `plugin-lifecycle §6 D2 P4` 的边界 |

**对既有档的强制修订**：`specs/plugin-ingest-host-owned-write-2026-11-26.md` §2 I1 / §10 T10 写的是「撤销 `ORIG_TG_DB` 注入、TG 进程直写 grep=0」。按 I1 必须收窄为：**撤销的是「指向宿主 `media_library.db` 的注入」，不是撤销 TG 自有库路径**。否则会把 TG 的数据库能力一起砍掉，属误伤。

---

## 1. 当前实现取证（现状，不是目标态）

### 1.1 TG 数据库能力：能力在，但库归属已经错位

| 事实 | 证据 |
|---|---|
| daemon 给 TG 注入 `ORIG_TG_DB`，默认指向 `<data>/media/media_library.db`，即宿主媒体库 | `orig-daemon/src/state.rs:751`、`:1659-1667` |
| TG 启动即用该路径 `Store::open`，失败即致命退出 | `orig-tg/src/main.rs:207-218` |
| `Store::open` 同时建媒体表与 TG 域表（`cache_task` / `cache_task_item_wall` / `media_message` / `monitored_channel` / `sync_cursor` / `dialog_cache`） | `orig-media/src/store.rs:1251`、`:1334-1352`、`:1413-1424`；TG 表清单 `schema.rs:58-66` |
| 媒体库与 TG 库本应物理分离，注释也承认「orig-tg 与 daemon 各自持有连接」 | `orig-media/src/own_store.rs:3-12`；`02-backend §6:169-170` |
| 只读实测（2026-11-26，用户机）：`<data>/media/media_library.db` 26 表，`media_item=1737`、`media_blob=885`、`cache_task=285`、`media_message=120812`；`<data>/tg/store.db` 23 表，`media_item=0`、`cache_task=183`、`media_message=28546` | 本地只读 SQLite 查询；两库都含 TG 域表，媒体行已清零但 TG 行仍在宿主库 |
| TG 对外 HTTP 面（`/api/tg/dialogs`、`/api/tg/messages`、`/api/tg/stored`、`/api/tg/config`、`/api/tg/cache/tasks/*` 等）均由同一 `Store` 支撑，且无鉴权中间件 | `orig-tg/src/routes.rs:20-167`；默认绑回环 `orig-media/src/config.rs:56` |
| 账号态不是自建表：凭据为 env `ORIG_TG_API_ID/HASH`，登录态是 grammers `SqliteSession` 文件；该文件属 I1 保留范围，**不可**被宿主收权误伤 | `orig-tg/src/grammers.rs:11-12,275`；注入点 `state.rs:764,767` |
| 运行中是「逻辑分表、物理同文件」：`./tg_store.db` 只是无 `ORIG_TG_DB` 时的回退；旧 `<data>/tg/store.db` 媒体行已清零且不再由启动路径打开 | `orig-media/src/config.rs:64`；`orig-media/src/transfer.rs:48-51`；`bin/orig-media-migrate.rs:19-26` |

**结论**：TG 确实有数据库能力（I1 成立），但能力实现方式是「拿宿主库路径直写」。禁止直写若不做替代接口，TG 的缓存任务、消息流水、配置读写会整链失效。依赖链见 §3.2。

### 1.2 第三方插件机制：注册/启停/代理已跑，安全边界未落

| 面 | 现状 | 证据 |
|---|---|---|
| 安装 | 目录项编译期硬编码；URL 精确白名单；`sha256` 由请求方**可选**提供；无签名、hash 不落盘 | `routes.rs:2210-2219`、`:2221-2227`、`:2238`、`:2288` |
| 激活 | `plugins.rs:230-232` 默认 `enabled=false`（注释「首启用才授权」），但两条安装 HTTP 路径（URL 安装 `routes.rs:2299`、本地安装 `routes.rs:3245`）装完立即调 `activate_registry_plugin` 置 `enabled=true` 并拉起进程，显式授权被绕过 | `state.rs:1312-1340` |
| 包校验 | 整包 sha256（给了才校）+ zip slip 净化；`plugin.toml` 字段解析 + `min_hub_version` + 回环 `base_url` 校验 | `plugins.rs:404-474`、`:543-589` |
| 进程 | `service` 型按 `entry` 拉起；注入 `ORIG_PLUGIN_DATA_DIR` / `ORIG_PLUGIN_ID` / `ORIG_PLUGIN_PORT` / 代理；**无 token**；无 Job Object、无 OS 沙箱 | `state.rs:1220-1279` |
| 数据目录 | `<data>/plugins/<id>/data`，仅路径隔离，无 ACL、无配额、无交接区 | `state.rs:1191-1194`；`handoff/staging/grant` 代码零命中 |
| 宿主→插件 | `/api/plugin/:id/*` 透明转发，目标限回环、不跟随重定向、body ≤8MiB；**不验插件身份，也不向插件证明宿主身份** | `routes.rs:3360-3490` |
| 宿主→TG 控制 | daemon 读 TG 任务也是裸环回 GET，无 token；TG 侧无鉴权中间件 | `orig-daemon/src/activity.rs:728-737`；`orig-tg/src/routes.rs:20-167` |
| 插件→宿主 | 只有一条全局 daemon token（配置后全路由生效）；插件未被注入该 token；stream-ingest 直调 `/api/media/items` 等无认证头 | `routes.rs:95-116`；`state.rs:1245-1263`；`orig-hub-stream-ingest/lib/ingest.js:20,23-55,133,161` |
| `/host/v1/*` | 零实现；作者指南明确标纸面 | `docs/PLUGIN_DEV_GUIDE.md:19,90,218` |
| 审计 | `installed_at` 是唯一来源留痕；日志按插件文件分流；无 actor / 决策 / 结果 / 请求摘要；`media_organize_snapshot` 只服务整理操作 | `plugins.rs:225-235`；`state.rs:1268-1275`；`schema.rs:46-52` |
| 异常 | 安装先清目录再解压、注册表后写；卸载双清但失败会留下半成品；能力 JSON 坏则静默跳过；导入先写 `media_item` 再归仓，归仓失败保留原路径且 `contentType` PATCH 错误被 `let _ =` 吞掉 | `plugins.rs:456-473,477-491,357-362`；`routes.rs:6276-6287,6347-6405` |

---

## 2. 问题清单（按严重程度）

| ID | 级别 | 问题 | 直接后果 |
|---|---|---|---|
| **P0-1** | 严重 | **第三方插件 = 同用户任意代码执行**。安装只校包 hash（且可选）、只做字段校验；无签名信任根、无 OS 沙箱、无受限令牌、无子进程 Job Object；且装完即启用，绕过「首启用才授权」 | 一个恶意/被劫持的 `.ohplug` 落地即运行，可读用户全部文件、读其他插件数据、监听本地端口、调所有 19786/19787 端点。签名、授权与 ACL 缺失使「权限边界」在 OS 层不可表达 |
| **P0-2** | 严重 | **库唯一写者被破坏**：TG 被注入宿主 `media_library.db` 路径并直写；`POST /api/media/items` 接受任意 `source` + 绝对路径 + 无调用方身份 | 任何能访问环回的进程都能造/改媒体条目；`ref=绝对路径` 错误数据就是该结构的实证；WAL 并发下事务归属不清 |
| **P0-3** | 严重 | **无插件身份与双向鉴权**：无 per-plugin token；plugin id 只是环境变量；宿主→插件代理与插件→宿主调用都不验签 | 插件可冒充 `tg` 写源、可冒用其他插件 id；任意本地进程可调插件控制端点（ingest/control/config） |
| **P1-1** | 高 | **禁直写后无受控读写接口**：`/host/v1/*` 零实现；TG 的缓存任务/消息流水/配置依赖 `Store` 直连 | 按 I2 收权会直接打断 TG 数据库能力（I1）；当前「一禁就死」是设计缺口，不是实现细节 |
| **P1-2** | 高 | **数据访问面过宽**：TG 全部 `/api/tg/*` 无鉴权；插件代理不限端点；插件数据目录无 ACL；TG 端点返回消息/频道/缩略图 | 第三方插件可读 TG 聊天元数据与媒体、可读别的插件配置与 token 类 env；数据越权无结构闸门 |
| **P1-3** | 高 | **审计不可追责**：无 actor、无决策理由、无请求摘要、无结果码落库；`sha256` 不持久化；日志非结构化且可滚掉 | 出事无法回答「哪个插件、哪次调用、写了哪条、依据什么授权」；篡改安装内容不可检测 |
| **P1-4** | 高 | **异常与事务半截态**：先建条目后归仓、归仓失败留原路径；批量导入无整批事务；`contentType` 写失败静默；安装/卸载非原子 | 「有条目无字节」「脏 contentType」「注册表与目录不一致」可表达；失败重试幂等性靠运气 |
| **P2-1** | 中 | **目录隔离仅约定**：无交接区、无配额、无 GC、无 canonicalize 前缀校验；`stream-ingest` 的 `config.json` 还能用 `outputDir` 覆盖为任意路径 | 插件自己拼下载根路径（stream-ingest 写 `<root>/stream-ingest/output`，`lib/ingest.js:259-265`；`outputDir` 覆盖见 `lib/config.js:74-83`、`ingest.js:260`），越界与残留字节无结构防线 |
| **P2-2** | 中 | **生命周期健壮性不足**：第三方插件无看门狗；卸载/升级无停进程→替换→校验→回滚的原子序列 | 插件死了任务全失且无提示；升级失败留下不可用版本，用户只能手动清目录 |
| **P2-3** | 中 | **能力声明静默降级**：坏 JSON/未知能力直接 `continue`，界面不知道「能力声明存在但不可用」 | 与 BUG-176「取不到≠没有」同类；排障只能看日志，UI 无法表达故障态 |
| **P2-4** | 中 | **catalog 与作者契约脱节**：目录编译期硬编码、无签名、无 update 端点；`PLUGIN_DEV_GUIDE` 把 `/host/v1/*` 标纸面 | 新增/升级要重建 App；第三方按指南写出的受控接口调用会 404 |

---

## 3. 改进设计

### 3.1 总体模型：两库两写者 + 宿主 API + 显式授权

```
第三方插件进程（不可信）
  ├─ 自有库：<data>/plugins/<id>/data/<id>.db      → 仅自己写（TG 即 tg_store.db，I1 保留）
  ├─ 交接区：<data>/plugins/<id>/handoff/<opaque>  → 仅此目录可写字节
  └─ 宿主调用：Authorization: Bearer <plugin-token> → /host/v1/*（唯一受控通道）

orig-daemon（可信，唯一宿主写者）
  ├─ token 签发/轮换：plugin_id ↔ token_hash
  ├─ /host/v1/paths | /host/v1/ingest | /host/v1/db | /host/v1/cache | /host/v1/audit
  ├─ 闸门：身份 → 能力 → 参数形状 → 作用域 → canonicalize → 事务写
  └─ library.db（唯一写者） + plugin_audit（append-only）
```

**关键收敛**：TG 的「数据库能力」落在自己的 `tg_store.db`；宿主库的读写一律走 API。两者不是二选一。

### 3.2 TG 数据库能力的保留与迁移

| 步骤 | 动作 | 不变量 |
|---|---|---|
| M1 | 把 `ORIG_TG_DB` 的默认值从 `media/media_library.db` 改为 `<plugins_root>/tg/data/tg_store.db`；**保留 env 注入**，只改指向 | I1：TG 仍有库可写；I3：不再指宿主库 |
| M2 | 将宿主库中的 TG 域表（`cache_task` / `cache_task_item_wall` / `dialog_cache` / `media_message` / `monitor_filter` / `monitored_channel` / `sync_cursor`）按 `schema.rs:58-66` 一次性复制到 TG 自有库；事务 + 备份 + 行数逐表校验 | 丢一行即失败，不静默 |
| M3 | `Store::open` 拆成 `open_library`（媒体表）与 `open_plugin_store`（TG 域表 + 必要运行键），取消「一个 Store 建全部表」 | 结构上让跨库写入不可表达 |
| M4 | TG 对宿主库的需求逐项改 API：媒体项 ingest/回填、by-ref 读、缓存任务回报 | I2：零直连；读也受控 |
| M5 | 撤销 `ORIG_TG_DB` **指向宿主库**的所有注入点；门禁 `check_single_media_store.py` 增反向断言 | 装回旧注入必红 |

**禁写前必须逐项落替代接口的依赖链**（缺一项即断链，不是「先禁了再说」）：

| 链 | 现链路 | 断链表现 |
|---|---|---|
| 缓存任务 | `routes.rs:2205` → `enqueue_cache_task_core:2534` → `store.rs:3923/4586/4757/4776/4664` → `run_one_cache_task:4525` | 任务不能落库、进度刷新全丢、BUG-772 启动恢复无数据 |
| 媒体入库 | `register_media_item_t0:3415` → `upsert_media_item:4715`；worker `:4656/4723` → `backfill_item_bytes_with_blob:5290`；兜底 `import_cached_file:4815` | 入队接口按 `routes.rs:2522-2555` 直接 500；「入队即登记条目」契约破坏 |
| 剧集/标签 | `run_one_cache_task:4889-4912` → `add_series_tags_by_name:11840` / `add_item_tags_by_name:11872` | 字节下完但不进剧集、标签丢失 |
| 监控流水 | `monitor.rs:150/222/317/376` + `store.rs:1653/2378/2444/2532` | 无法加频道/同步/筛选，`/stored`、`/monitor/search` 变空 |
| 本地配置 | `routes.rs:1382/961/1081` → `set_setting:2774`；`/api/fs/roots*` → `add_managed_root` 等 | 下载路径/转码设置/受管根全失效 |
| 缓存字节生命周期 | `cache.rs:898` → `purge_item:703` → `clear_item_bytes:4903`；`store.rs:5017` | 清缓存、重试、引用计数回收全断 |
| 账号会话 | `routes.rs:165/193` → grammers `SqliteSession`（`grammers.rs:275`） | **不属宿主库直写，必须保留**，否则 TG 无法登录 |

> 存量 `media_library.db` 中的 TG 表不急删：先只读保留一个版本作为回滚证据，再按独立清单清理；不能边迁移边删源。

### 3.3 受控读写接口（operation 白名单，**不开通用 SQL**）

| 方法 | 路径 | 用途 | 作用域 |
|---|---|---|---|
| GET | `/host/v1/paths` | 返回本插件 `handoffDir` / `dataDir` / `quotaBytes` | 绝不返回库路径、下载根、其他插件目录 |
| POST | `/host/v1/ingest` | 媒体项两阶段交接（登记 / 归仓回填） | `path` 必须相对 handoffDir；`ref` 命名空间校验 |
| POST | `/host/v1/db` | 白名单操作：`media_item.by_ref.get` / `cache_task.upsert` / `cache_task.finish` / `app_setting.get_scoped` | `op` 枚举 + 参数 schema；**禁任意 SQL 入参** |
| POST | `/host/v1/cache/report` | 字节占用、任务状态对账 | 仅本插件 id |
| POST | `/host/v1/logs` / `/notify` | 日志与通知归集 | 仅本插件 id，内容限长 |
| GET | `/host/v1/audit` | 读本插件自己的审计条目 | 只读；跨域需用户显式授权 |

统一规范：

1. 全部环回 + Bearer，`X-Plugin-API-Version: 1`；缺/错 token 401，能力未授权 403，形状错 422，越界路径 403。
2. 错误体统一 `{error:{code,message_key,retryable,trace_id}}`；`message_key` 走宿主语言包，插件不内嵌长文案。
3. 写操作带 `Idempotency-Key`；同 `(plugin_id, key)` 返回同一结果，不重复建行。
4. 时间 Unix 毫秒，分页 `cursor + limit`；结果只返回字段白名单，不返回 `file_path` 绝对路径给插件。
5. 每条调用写审计（§3.6）；拒绝也写，失败原因用 code 表达，不用自由文本。

**为什么不做 SQL 代理**：SQL 是图灵完备的数据面，字段白名单、作用域、脱敏、审计都挡不住 `UNION` / 子查询绕过；operation 白名单让「能读什么」在路由层穷举完，符合 I4。

### 3.4 第三方安装插件的权限边界与隔离

| 层 | 建议 | 现实边界 |
|---|---|---|
| 信任根 | 安装前校验厂商签名或内置公钥；`sha256` **必填并落盘**到注册表；未签名默认禁止启用 | 这是当前唯一能挡「恶意包」的实用手段 |
| 授权 | `plugin.toml` 增 `permissions`（`ingest.media`、`db:cache_task.write`、`paths.data`、`net.proxy`…）；安装弹窗逐项列出，用户显式确认；未知权限拒绝启用 | 能力名枚举，不接受自由字符串 |
| 身份 | 每次启动由 daemon 生成 32B token，`plugin_id → token_hash` 存内存；经 `ORIG_PLUGIN_TOKEN` 注入；重启即轮换；旧 token 立即失效 | 与 `08 §4` 一致 |
| 进程 | Windows Job Object 托管插件及其子进程；禁 UAC；`hidden_tokio_command` 保留；退出宽限 5s 后 kill | **同用户任意代码读取本机文件无法靠 Rust 消除**，必须靠签名/用户授权；若要求 OS 级强隔离需另立受限用户方案（安装期提权），属真分叉 |
| 目录 | 每插件独立 `dataDir` / `handoffDir`；设置 ACL 仅该插件可读写；`canonicalize` 后必须仍在授予目录内 | 目前只有路径拼接，需补 ACL + 校验 |
| 网络 | 插件只绑环回；宿主→插件代理仍限回环 + 不跟随重定向；插件不得主动连接其他插件端口 | 现状已有限制，需补 token 双向校验 |
| 配额 | 交接区按 manifest 配额；超限 413/429；TTL 未交接字节 GC | 新能力 |

### 3.5 数据访问控制

- 宿主库读：只返回白名单字段；`file_path` 不暴露给插件，预览走宿主签发的短时 ticket（≤5 分钟）。
- 插件写：`ref` 强制 `<plugin-id>:<opaque>`；`source` 白名单；`source_plugin` 必须等于 token 绑定的 id；跨 id 写 403。
- 其他插件数据：`dataDir` ACL + token 作用域双保险；`/host/v1/*` 一律按 token 的 plugin_id 过滤行。
- TG：`/api/tg/*` 控制面加宿主签发 token 校验；网页直连只保留短时 ticket 的预览路径。
- 越权尝试即写拒绝审计，不做「静默忽略后返回空」。

### 3.6 审计（append-only，可追责）

新增 `plugin_audit`（宿主库唯一写）：

| 列 | 用途 |
|---|---|
| `id` / `ts_ms` | 顺序与时间 |
| `plugin_id` / `token_id` | 谁（token_hash 前缀，不存明文） |
| `op` / `target_type` / `target_id` | 做了什么、落哪条 |
| `decision` / `reason_code` | allow / deny；403/422 等机器码 |
| `request_hash` / `result_code` / `retryable` | 请求摘要、结果、是否可重试 |
| `host_version` / `plugin_version` | 版本链 |
| `prev_hash` / `row_hash` | 可选哈希链，检测删改 |

写入时机：鉴权决策、每个写操作提交前后、安装/启停/卸载、能力拒绝。保留期与日志滚动解耦；UI 只读展示，插件无删除权。

### 3.7 异常处理

| 场景 | 处置 |
|---|---|
| token 失效 / 冒用 | 401/403，零副作用，写拒绝审计；插件退避重试，不算业务失败 |
| 参数非法 / 路径越界 | 422/403 且不建条目；错误体带 `trace_id` |
| 归仓失败 | **先归仓后写库**；失败 `retryable:true`，交接字节保留，不产生「有条目无字节」 |
| 同 key 重复 | 幂等返回同一 id，`created=false`；不新增行 |
| 批量部分失败 | 整批预校验 + 单事务；任一行失败整批回滚，返回逐行 code |
| 插件崩溃 | 看门狗重启 + last-known 状态保留；未交接字节 TTL 回收，已交接不动 |
| 安装/升级失败 | 停旧 → 校验 → 原子替换 → 启新；失败回滚旧目录与旧注册表项；hash 不符不解压 |
| 能力 JSON 坏 | 不静默 `continue`：能力槽位显示「声明存在但不可用」+ `reason_code`，其余插件不受影响 |

---

## 4. 落地顺序与反向证伪

```
S0 修订本文与 ingest spec 的 TG 库边界（本文 + spec §2/§10）
  → S1 token / paths / db / ingest 四个宿主端点 + 审计表
  → S2 stream-ingest 迁移（首个第三方真插件验证：受控读写入口闭环）
  → S3 TG 域表迁移 + TG 三写点改 API + 撤销指向宿主库的注入
  → S4 conformance + 静态门禁 + 既有文件域/来源卡片回归
```

**纪律**：先在外部插件上跑宿主能力，再动 TG（`08 §10`）；任何阶段动产品代码前按 BUG 流程取号。

验收判据（缺一即 FAIL）：

1. 静态：orig-tg / 兄弟插件中 `upsert_media_item` / `INSERT INTO media_item` / 宿主库路径命中 = 0。
2. 实测：无 token 401、错 token 401、冒用 id 403、`../` 路径 403、非法 `op` 422，且 DB 行数零变化。
3. 幂等：同 `Idempotency-Key` 两次 → 同 id、`created` 先 true 后 false。
4. 归仓：新入库字节 100% 在 `.blobs/ab/cd/<hash>`；插件目录无第二份运行字节。
5. 解耦：kill 插件后库内播放/详情不中断；TG 自有库仍可独立读写（I1）。
6. 审计：每次 allow/deny 均有 `plugin_audit` 行；删一行后哈希链校验失败。
7. 安装：未签名/ hash 不符拒装；坏包不留目录、不改注册表。
8. 反向：装回旧实现，上述每条判据必须转红。

---

## 5. 与既有文档的关系

- `08-plugin-architecture.md`：目标形态不变；本文补它的「落地缺失面」（token、审计、异常、 operation 白名单）。
- `02-backend-architecture.md §6`：单写者条款不变；本文纠正当前 `ORIG_TG_DB` 指向，使其真正落地。
- `plugin-lifecycle-full-assessment §4 L12`：插件调宿主 API 无鉴权设计 → 本文 §3.3/§3.4 闭合。
- `specs/plugin-ingest-host-owned-write-2026-11-26.md`：§2 I1、§10 T10 需按本文 §0 收窄；其余接口/两阶段 ingest 设计可复用。
- BUG-1186（下载统一面）保持 OPEN，本文不解锁其实现。

---

## 6. 待拍板（真分叉才抛）

- **Q1 · 第三方信任根**
  - 因果：当前只校可选 sha256，无签名；同用户进程可读一切，纯代码层无法消除该风险。不决定则任何「权限边界」都只是约定。
  - 处置：A = 强制厂商签名 + 公钥内置 + 显式权限确认（推荐，改动集中在安装/启用闸门）；B = 保留未签名高级开关（用户承担风险，需 UI 强警告与审计标记）；C = OS 级受限用户/沙箱（需安装期提权与跨窗交互，成本最高）。
  - 请求：选 A / B / C；未定前 S1 不启用第三方插件调用宿主写接口。
- **Q2 · TG 域表物理落点**
  - 因果：现状 TG 域表同时在宿主库与 `tg/store.db`（实测宿主库 `cache_task=285`、`media_message=120812`）；不迁移则 I3 单写者永远破。
  - 处置：A = 一次性迁到 `<plugins_root>/tg/data/tg_store.db` + 备份 + 逐表行数校验（推荐，符合 `02-backend §6`）；B = 暂留宿主库但加 API 闸门（改动小，I3 仍破，需登记例外）。
  - 请求：选 A / B；未定前 S3 不进入代码阶段。
