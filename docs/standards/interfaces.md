---
status: active
scope: 全仓 HTTP 接口契约（download-engine daemon/orig-tg + tauri-shell 调用方）
date: 2026-10-29
enforced-by: 本文件为唯一接口真源；各 api/*.ts 注释、verify/*.py 探针、下载域细则见 docs/standards/download-api.md
supersedes: 散落在 api/tg.ts、api/media.ts、api/daemon.ts、routes.rs 注释中的端点描述（以本文件为准）
---

# 接口标准契约（全域）

> 立项原因（用户 2026-10-29）：「接口文档不应只有下载。TG插件、插件标准接口定义/作用、
> 文件管理接口，各个接口都应该有标准定义。特别是插件应该有实现标准。不能胡乱实现。」
>
> 此前契约散落在各 `api/*.ts` 注释里，没有一份全域真源 ⇒ 各域各自造端点
> （`/api/downloads/native` 横跳、`/api/sources` 被当列表、`tg_enabled` 写死键…），
> 反复回退、进入修复死循环。本文件是**唯一**接口契约，任何新端点/插件必须先入本文件再实现。

---

## 0. 架构：两个 HTTP 服务

| 服务 | 进程 | 默认端口 | 职责 | 端口真源 |
|---|---|---|---|---|
| **daemon** | `orig-daemon` | 19786（保留区可能顺延） | 下载引擎、受管根/文件枚举、配置真源、**托管并监管所有插件子进程（唯一执行者）** | `GET /api/config` 的 `port` 字段 |
| **orig-tg** | `orig-tg`（daemon 子进程，自动重启） | 19787+（可能顺延） | Telegram 接入、媒体资料库、入库、缓存任务 | `GET /api/config` 的 `plugins[id=tg].port`（前端经 `setTgPort()` 覆盖初值） |

**铁律**
- 前端**绝不**硬编码 9876/9877/19786/19787——端口一律从 `/api/config` 现取（BUG-178）。
- 壳（vite 5180）**只**与 daemon 通信；orig-tg 的控制端点（取消/重试/置顶缓存任务）必须经
  daemon 代理（`POST /api/downloads/:id` + body `{action}`，见 §6），**前端不得直连 orig-tg 控制面**（BUG-392）。
- 前端与桌面壳各自只认 daemon 下发的端口；orig-tg 重启顺延端口后，控制动作仍由 daemon 按
  `st.tg_port_state()` 单一真源转发，前端无感知。

---

## 0.5 写操作 wire 契约（BUG-929，用户 2026-11-11 裁定）

> 用户原话：「`/api/downloads/tg%3A264?action=retry` 路径被转码，禁止转码……
> 都 Post 请求了为什么还使用转码路径和 query 路径? 所有接口都要看一下。」

四条硬约束，**新增端点一律先过这四条**：

1. **路径段禁止整体转码**。`:`、`@` 等 RFC 3986 `pchar` 在 path segment 里合法，
   内部 id `tg:264` 在 URL / 日志 / DB / 错误文案里必须**同形**。前端路径段统一走
   `api/daemon.ts::pathSegment()`，只转义会改变路径结构的字符（`/ ? # %`、空白、
   控制字符、非 ASCII）。**禁止**再用 `encodeURIComponent()` 整体编码路径段，
   也禁止用 `displayUrl()` 之类展示层还原把 `%3A` 抹回去——那是掩盖，不是修复。
2. **写操作参数一律进 JSON body**。`POST / PUT / PATCH / DELETE` 已有请求体，
   `action` / `ids` / `scope` / `path` / `olderThanDays` / `apply` / `limit` 等
   参数不得再挂 `?query=`。理由不只是洁癖：Windows 绝对路径含 `:`、反斜杠、空格，
   挂 query 必然被转码；且 URL 会进代理日志/缓存/审计，成为事实上的参数真源。
3. **GET 只读筛选参数允许 query**（`?scope=`、`?lines=`、`?q=`、`?olderThanDays=` 等），
   不属于违规；本条只约束写操作。
4. **旧 query 形态只能是显式 deprecated 兼容别名**。后端以 body 为唯一真源
   （`orig-media::cache::write_params`）：有 body 就整体忽略 query，不混读、不静默补齐；
   无 body 才回退 query，仅供存量脚本/CLI。**前端真源、规格表、验收脚本一律不得使用旧形态。**

已整改端点（前后端 + 规格同形）：`POST /api/downloads/:id`、`POST /api/downloads/bulk`、
`DELETE /api/files`、`POST /api/media/hashes/backfill`、`DELETE /api/cache/tasks`、
`POST /api/cache/tasks/retry|cancel`、`POST /api/cache/clear`、
`POST /api/cache/parts/reclaim`；daemon 内部转发 `POST /api/cache/tasks/cancel`
同样改走 body。全仓静态门禁：`scripts/verify_zero_929_api_contract.py`（带 `--self-test` 反向证伪）。

---

## 1. 插件标准接口（实现标准 · 元规则）

> 这是所有插件（当前 `tg`，未来 `bb`/其它）必须实现、前端必须按此消费的**统一契约**。
> 它本身就是「不能胡乱实现」的护栏：插件名不得写进任何接口键，换插件前端零改动。

### 1.1 插件身份与注册（后端 `routes.rs`）

- 插件在 `PLUGINS: &[PluginSpec]` 注册，每项 `{ id, label }`。**新增插件只改这里 + 实现其端点组**。
- `id`：稳定标识（`tg`/`bb`…），前端**唯一**识别依据；`label`：**由服务端下发**，前端不写死「Telegram」。
- `/api/config` 里**禁止**出现 `tg_enabled` 这类把插件名写进契约的键（BUG-358）；
  插件状态一律走 `plugins[]`，前端按 `id` 取自己那份，**不认识的 id 直接跳过**。

### 1.2 插件生命周期（daemon 是唯一执行者）

| 端点 | 方法 | 作用 | 契约 |
|---|---|---|---|
| `/api/plugins` | GET | 插件清单快照 | 返回 `plugins[]`（见 1.4） |
| `/api/plugins/:id/enabled` | PUT | 启停插件（运行时生效 + 持久化 + 拉起/终止子进程） | body `{enabled:bool}`；`id` 不在 `PLUGINS` ⇒ 404 |
| `/api/plugins/:id/restart` | POST | 重启插件托管的子进程 | daemon 执行；`id` 未启用 ⇒ 拒绝；body `{}` |
| `PUT /api/config/tg` | PUT | **废弃别名** → `/api/plugins/tg/enabled` | 仅留兼容，新代码禁用以它 |
| `POST /api/tg/restart` | POST | **废弃别名** → `/api/plugins/tg/restart` | 仅留兼容，新代码禁用以它 |

### 1.3 插件职责边界

- 插件 = **受 daemon 监管的子进程**，自己暴露一组 HTTP 端点（如 orig-tg 的 `/api/tg/*`、`/api/media/*`）。
- 插件**不**拥有配置写权：下载路径是全部文件的唯一容器（库根 = `<下载路径>/library`，派生值），
  由 **daemon** 统一写入并立即下推给 orig-tg（`saveDownloadConfig` 的 `tg_synced`/`tg_error`）；
  前端**不得**保留直写 TG 的旁路（BUG-323）。
- 插件**不**自建「列表/健康」平行面：来源健康由 daemon 统一在 `/api/downloads` 的 `sources`
  字段回传（不再单独设 `/api/sources`，BUG-520 裁定其冗余），任务列表走 `/api/downloads`。

### 1.4 插件状态形状（`DaemonPlugin`）

```ts
interface DaemonPlugin {
  id: string            // 稳定标识（前端唯一识别依据）
  label: string         // 展示名（服务端下发，前端不写死）
  enabled: boolean      // 用户是否开启（持久化）
  running: boolean      // 子进程实际在跑（daemon 探活）
  port?: number         // 子服务实际端口（daemon 唯一真源，可能顺延）
  lastError?: string|null
  health?: {            // 链路健康 + 自愈历史（BUG-351）
    linkDown: boolean
    downStreak: number
    confirmsRequired: number
    restarts: number
    lastRestartAt: number|null
    reason: string|null
  } | null
}
```

### 1.5 实现标准清单（新增/修改插件必检）

1. 在 `PLUGINS` 注册 `{id,label}`，不写任何插件名硬编码键。
2. 启停/重启只走 §1.2 两个端点；前端只**请求**，绝不自己 spawn/kill。
3. 端点组挂在插件自有端口，控制动作经 daemon 代理（§6），端口只读 `plugins[].port`。
4. 所有失败回 `{error:"..."}`；前端 wrap 成 `[METHOD URL]`（见 §7）。
5. 任何新端点先入本文件 §2–§5，再写代码；无人调用的死端点禁止新增。

### 1.6 插件数据供给契约（请求捕获 pull / 主动推送 push）

> 立项（用户 2026-10-29 第三次点名，入 BUG-238 复报）：「客户端请求服务 → 服务 ←
> 插件写入服务提供数据。所有插件支持通过注册支持请求捕获，或者插件主动推送信息。」
> 现状没有协议：`activity::collect()` / `tg_control()` / `source_health()` /
> `tg_supervise()` 四处全部**硬编码 orig-tg**——第二个插件（ffmpeg）接入就得把
> 这四处各再硬编码一遍。本节是数据面的统一契约；身份/生命周期仍归 §1.1–§1.2。

**端到端流程（唯一合法形态）**：

```
客户端 → daemon（唯一门面，A 列表 + SSE B 通道）
daemon → 插件：请求捕获（pull）——按注册表路由，禁止按插件名写死
插件 → daemon：主动推送（push）——差分载荷并入 activity，客户端零感知
```

**pull（请求捕获）——daemon 按注册表路由到插件取数据**：

1. 插件注册时声明能力：`PluginSpec { id, label, provides }`，`provides` ⊆
   `{tasks, health, control}`：
   - `tasks`：插件暴露 `GET /api/plugin/tasks?scope=active|all`，返回
     `ActivityTask[]`（§2.2 形状，`kind` = 插件 id）——daemon 聚合进
     `/api/downloads`（统一列表，download-api.md 清单第 1 条）；
   - `health`：插件暴露 `GET /api/plugin/health`，返回 `SourceHealth` 形状
     ——daemon 聚合进 `ActivitySnapshot.sources`（经统一端点 `/api/downloads` 回传，
     不再单独设 `/api/sources`，BUG-520）；
   - `control`：插件暴露 `POST /api/plugin/control`（body `{native_id, action}`）
     ——daemon 按 id 前缀分流（BUG-392 通道的泛化），前端仍只认
     `POST /api/downloads/:id` + body `{action}`。
2. **服务端禁止按插件名写分支**：`collect()` / 控制分流 / 健康探测一律遍历
   `PLUGINS` 按 `provides` 路由。现存的 `tg:` 硬编码是**待清除的债务**，
   迁移后 `orig-tg` 与其它插件在代码里不可区分（这正是「TG 改成 BB 还能用」判据）。
3. 插件不可达 ⇒ 降级为 `sources` 里一条 `available=false` 记录，聚合端点恒 200
   （activity.rs 五铁律⑤，对全部插件生效）。

**push（主动推送）——插件把变更推给 daemon**：

1. 端点：`POST /api/plugins/:id/push`（仅回环 + 已注册 id，非注册 id 422）。
   载荷 = 差分：`{kind:"tasks", rows:[ActivityTask…], removed:[id…],
   health?:SourceHealth}`，形状与 data-refresh.md §4.1 的 activity 载荷
   **逐字段一致**（同一形状两个来源：daemon 自己 diff 出的 + 插件推的）。
2. daemon 收到即并入 activity 快照与指纹，下次广播随差分带出——
   **前端不新增任何端点、不感知插件存在**（未知 `kind` 行跳过渲染不丢弃，§1.1）。
3. 模式选择判据（每插件二选一或并用）：
   - **离散事件型**（任务完成、资产注册、转码完成）→ 必须用 push：
     变更时机只有插件自己知道，让服务定时空转去发现是 BUG-505 之前的病；
   - **连续状态型**（进度字节、健康探活）→ pull 即可（daemon 2s 节拍已覆盖），
     插件也可 push 高频进度以降低时延——两条通道可并用，载荷同形状。
4. 推送幂等：daemon 按 `row.id + 行内容指纹` 合并，重复推同一状态 = 无操作
   （等值短路下沉到服务端）。

### 1.7 插件类型模型（kind · 运行形态维度）

> 立项（用户 2026-10-29，入 BUG-521）：插件分四类——单体二进制（ffmpeg 这类外部程序）、
> 库（.so 等可直接调用的）、脚本（纯 WEB 脚本）、二进制服务（TG 这类长驻服务）。
> 四分类是**运行形态**维度，与 §1.6 的**数据供给**维度（provides/pull/push）**正交**：
> kind 决定「daemon 如何装载/调用/隔离」，provides 决定「供什么数据」。任何 kind
> 都可声明任何 provides 子集；§1.1–§1.6 既有条文默认描述 service 型，本节补全其余三型。

**四型定义与判据**（区分判据 = 生命周期 × 执行位置 × 是否有自有端口）：

| kind | 名称 | 实例 | 生命周期 | 执行位置 | 自有端口 | daemon 装载方式 |
|---|---|---|---|---|---|---|
| `service` | 二进制服务 | orig-tg | 长驻 | 独立进程 | 有（顺延） | spawn + 探活自愈（既有 §1.2–§1.4 全套） |
| `binary` | 单体二进制 | ffmpeg | 短命、按任务调用 | 独立进程 | **无** | 按任务 spawn，收退出码/stdout/产物文件，进程即终 |
| `library` | 库 | .so/.dll | 进程内 | **daemon 进程内** | 无 | FFI 直接调用；**必须**有隔离策略（见下） |
| `script` | 纯 WEB 脚本 | — | 随页面加载 | **web 壳（webview）内** | 无 | 壳层加载执行；沙箱内无进程/文件系/直连网络能力 |

**各型契约补充**：

1. **`binary` 型**：无端口、无 `/api/plugin/*` 端点——它的数据面只有 §1.6 push
   （转码开始/进度/完成/失败是离散事件，时机只有插件自己知道 ⇒ push 为主）。
   产物（转码后文件）写进受管根，经 A 列表/文件枚举自然可见，不造旁路端点。
   并发与队列由 daemon 统一编排（插件不自管队列），单任务超时与失败退出码必须回报。
2. **`service` 型**：即现状 orig-tg 模式，§1.2–§1.6 全部适用（端口、控制代理、
   SourceHealth、监管自愈）。**现存四处 `tg:` 硬编码是 service 型的债务实现**，
   泛化后 TG 只是 service 型的首个用例，不是特例。
3. **`library` 型**（2026-10-29 拍板 A，详见 roadmap §M-P4）：重定义为**库宿主**——
   一个专门服务 .so 类插件的宿主插件（daemon 子进程加载 .so 并代为暴露 `/api/plugin/*`
   端点，运行语义 = service 型特例；FFI/ABI 边界消解为 IPC 契约，崩溃隔离天然成立）。
   **默认不开启**（enabled=false）：service 型（TG 模式）为当前主路径；仅接受第一方
   编译产物，第三方 .so 一律拒绝。
4. **`script` 型**（2026-10-29 拍板，FluxDown 同构）：嵌入式 JS 沙箱解释器（QuickJS 同类）
   执行，脚本无 DOM/进程/文件系；UI 为声明式组件树交宿主渲染。能力 = 基础面
   （HTTP 默认仅公网/KV/临时文件/日志）+ 逐项权限授权（任务创建/resolver/auth/订阅源/
   界面扩展/后台常驻），装后默认停用、更新加权限重问、风险三档、审计日志、熔断、
   fail-closed；分发仅本地导入 + 哈希。拍板清单见 plugin-system-roadmap §M-P4。

**PluginSpec 扩展**：`{ id, label, kind, provides }`，`kind ∈ {service, binary, library, script}`
（缺省 `service` 兼容现状）；`/api/plugins` 快照与 `/api/config.plugins[]` 如实下发 `kind`，
前端按 kind 渲染不同的启停/诊断形态（binary 无端口无重启，script 无启停子进程）。

**里程碑计划**：见 `docs/design/decisions/plugin-system-roadmap-2026-10-29.md`（M-P0～M-P4，
BUG-520 地基 → 类型模型+注册表泛化 → ffmpeg binary 型接入 → TG 消硬编码回归验证 →
script/library 已拍板待真实用例）。

### 1.8 新域落地强制清单（不可违反 · 实现前必过）

> 立项（用户 2026-11-03，入 BUG-764）：「现在都是乱写的，不遵守规则，每次实现都违反，需要绝对避免。」
> 根因是新域都从零手写、不先对齐本文件 §1.6/§1.7 与 `data-refresh.md` §4.6。本清单是**实现前门禁**：
> 任一未满足即视为违规，登记 BUG，不得动手写代码。

1. 已在 `PLUGINS` 注册 `{id,label,kind,provides}`，不写任何插件名硬编码键（§1.1）。
2. 数据供给只走 §1.6：daemon 按注册表 pull 路由，或插件 push 差分进 activity；**不得新增轮询端点**
   （`data-refresh.md` §4.6「前端零新端点」）。
3. 任务行经 `activity.rows` 内联差分到达前端 store，**前端读 store 渲染，零新增请求**
   （`data-refresh.md` §0.1/§0.2/§4.6）。
4. 渲染复用统一 `ActivityTask` 行模板（按 `kind` 区分），**不得为插件新建独立行卡/面板**
   （转码 `TranscodePanel` 自建行卡 = 违规样本，BUG-764）。
5. 队列/并发由 daemon 统一编排（binary 型插件不自管队列，§1.7.1）；控制动作经 daemon 代理
   （`/api/downloads/:id` + body `{action}` 或 `/api/plugin/control`），前端不得直连插件端口（§0/§1.6）。
6. 确须轮询时仅作 SSE 不可用兜底，且遵守 §0.4 三律 + 5s 上限 + 单一轮询源。

---

## 2. TG 插件接口（`orig-tg` `/api/tg/*`）

> 作用：Telegram 登录态、频道/对话、监控、缓存任务编排、已入库媒体流。
> 端口真源见 §0；以下 `:chat`/`:msg` 为 TG 坐标，串型传递（BUG-345：group_id > 2^53 必须走字符串）。

| 域 | 端点 | 方法 | 作用 | 关键契约 |
|---|---|---|---|---|
| 登录 | `/api/tg/session` | GET | 登录阶段快照（在途去重，BUG-118） | — |
| | `/api/tg/start` | POST | 发验证码到手机号（E.164） | body `{phone}` |
| | `/api/tg/code` | POST | 提交验证码或 2FA 密码 | body `{phone, code|password}` |
| 诊断 | `/api/tg/diag` | GET | 运行诊断（端口/客户端真实度/代理/阶段/凭证） | 见 §2.1 代理三件套 |
| | `/api/tg/logs?lines=N` | GET | 最近 N 条日志（新→旧） | — |
| 对话 | `/api/tg/dialogs?limit&offset&refresh` | GET | 订阅频道（缓存优先 + 后台扫描） | `scanning` 真时前端轮询；兼容旧平铺数组 |
| | `/api/tg/folders` | GET | 用户自定义分组 | — |
| 监控·频道 | `/api/tg/monitor/channels` | GET/POST/DELETE | 监控频道列表/添加（幂等）/移除（保留入库） | POST body `{channelId,title,username?}` |
| | `/api/tg/monitor/channels/:id/read` | POST | 标记已读（游标推进，不动监控关系） | 与「取消监控」无关 |
| | `/api/tg/monitor/backfill` | POST | 历史回溯（登记目标，后台翻页） | body `{channelId,untilDate:YYYY-MM-DD}`；`kicked=false` 非失败 |
| | `/api/tg/monitor/backfill/:id` | DELETE | 取消回溯（不回滚已入库） | — |
| 监控·筛选 | `/api/tg/monitor/filters` | GET/POST/DELETE | 筛选规则（带命中条数） | POST 同关键词幂等，返 `{id}` |
| | `/api/tg/monitor/filters/:id/read` | POST | 标记该规则命中已读（游标只进不退） | — |
| | `/api/tg/monitor/filters/:id/messages` | GET | 规则命中列表（本地） | `before={date,channelId,messageId}` 三字段齐全（跨频道 message_id 不唯一） |
| 监控·消息 | `/api/tg/monitor/messages?channelId&beforeId&q` | GET | 本地真列表（新→旧，不足回补 TG） | `beforeId` 历史游标（exclusive） |
| | `/api/tg/monitor/sync` | POST | 手动增量同步 | `{started:false}` = 被合并挡下（非失败） |
| | `/api/tg/monitor/search?q=` | GET | 跨频道全文查找（本地） | 命中带 `channelTitle` |
| 媒体流 | `/api/tg/file/:chat/:msg` | GET | 在线媒体流（照片→JPEG；视频→Range） | `<img>/<video>` 直引 |
| | `/api/tg/thumb/:chat/:msg` | GET | 缩略图（≤480px JPEG；无则 404） | 列表海报 |
| | `/api/tg/local/:chat/:msg` | GET | 已缓存本地流（Range，不回源） | 未缓存 404 ⇒ 降级在线流 |
| 缓存任务 | `/api/tg/cache/tasks` | GET | 当前唯一任务 + 排队摘要 | 挂载即恢复进度，轮询走这里 |
| | `/api/tg/cache/tasks/by-item?refs=chat:msg,...` | GET | 批量按条目查任务态（剧集详情用） | `tasks[ref]=null` = 从未入队/记录已删（≠失败） |
| | `/api/tg/cache/tasks` | POST | 入队（幂等两层：活跃复用 + 已入库拦下 `{alreadyIngested:true}`） | body `{chatId,messageIds,groupId?,titleHint?,seriesKey?,seriesHint?}`；`groupId` 必为 string |
| | `/api/tg/cache/tasks/:id` | DELETE | 取消任务（间隙退出） | — |
| | `/api/tg/cache/tasks/:id/items` | GET | 任务级组清单（序号全集 + 每条状态 + 真缺口） | 任务不存在 ⇒ 404 |
| | `/api/tg/cache/tasks/:id/priority` | POST | 单条置顶/取消（`{top:true}` 或 `{priority:0}`；两者同给 ⇒ 422） | 置顶不抢占 |
| | `/api/tg/cache/tasks/priority` | POST | 批量置顶/取消（一条不可置 ⇒ 整请求 422） | body `{ids,top?|priority?}` |
| | `/api/tg/cache/tasks/all` | GET | 全量任务（缓存管理面板） | 无 `counts` 字段（BUG-347，计数客户端派生） |
| 入库流 | `/api/tg/downloaded/:chat` | GET | 该频道已缓存清单 `{messageId:filePath}` | DB 为唯一真源 |
| | `/api/tg/stored?q&type&downloaded&beforeId&limit` | GET | 缓存库跨频道聚合（新→旧） | — |
| | `/api/tg/stored/:chat/:msg` | DELETE | 清单条本地缓存（删落盘 + 复位 downloaded；记录保留） | — |
| | `/api/tg/cache/clear` | POST | 清理 TG 缓存（缩略图/临时媒体） | 4xx ⇒ 前端兜底提示 |

> 注：缓存任务的**取消/重试/批量清/统计/预览**走 daemon 侧 `/api/cache/*`（§4），不经 orig-tg——
> 保证端口真源与「一个控制入口」原则（BUG-392）。

### 2.1 代理三件套（通道可判定 · BUG-920）

**任何一条与「下载」有关的读数都必须能回答两个问题：走没走代理、走的哪份配置的代理。**
此前任务行（`/api/tg/cache/tasks`、`/tasks/all`、`/:id`）与诊断快照**一个字都不下发**，
用户只能反复问「到底是不是没走代理」——复报的机制性原因。

| 字段 | 取值 | 语义 |
|---|---|---|
| `proxy_mode` / `proxyMode` | `direct` \| `proxy` | **结论**，不是「未配置」这类要用户再翻译的措辞 |
| `proxy_source` / `proxySource` | `none` \| `download-engine.toml [proxy].url` \| `tg/config.json proxy (<mode> mode)` \| `unknown` | 值**来自哪一份配置**（两份并存时指出谁胜出）；直连恒 `none` |
| `proxy_endpoint` / `proxyEndpoint` | `scheme://host:port` \| `null` | 认得出哪台哪端口；**必须脱敏** |

不可违反：

1. **凭据永不下发**。`socks5://user:pass@host:port` 一律渲染成 `socks5://host:port`。
   这串会进日志、进界面、被截图、被贴到对话里；`scheme://host:port` 已足够判定，凭据对判定毫无帮助。
   （兼容键 `/api/tg/diag.proxy` 保留键名，值同样已脱敏。）
2. **任务行与诊断端点同一真源**（同一个序列化器）。禁止两处各算一次——那必然分裂成
   「诊断说有代理、任务行说直连」。
3. **来源标签只能由 daemon 产生**：orig-tg 只收到最终 URL，反推不出它来自 `download-engine.toml`
   还是壳侧 `tg/config.json`，所以 daemon 用 `ORIG_TG_PROXY_SOURCE` 随值注入（同生同灭）。
4. **行级字段是「现在生效的通道」**，不是「那次尝试用的通道」。历史尝试的通道在失败原因的
   `path=` 里（那一刻的读数，永不改写）；改配置后老任务行的三件套会跟着变，这是有意的。

### 2.2 失败原因必须带归因读数（BUG-920）

「下载太慢/超时」这类失败原因**禁止只写一句断言**。必须同时给出四样，否则无法证伪、无法处置：

```
download too slow: 39596.6s spent across attempts for chat X msg Y
  (attempts=3, bytes=0/1048576, last_progress=91.2s ago, path=proxy socks5://127.0.0.1:7897);
  cumulative wall-clock limit 1800s exceeded, ...
```

| 读数 | 从哪来 | 为什么必须有（处置方向完全不同） |
|---|---|---|
| `attempts=N` | `cache_task_item_wall.attempts`（只在真的开了一次尝试时 +1，幂等重入不加） | 试 1 次就超 ⇒ 墙钟/带宽；秒失败几百次 ⇒ 消息不可下或凭据错 |
| `bytes=x/y` | 条目内字节进度（`total==0` 渲染 `?`，**不得**渲染成 `0/0`） | 0 字节 ⇒ 通道不通；下了 90% ⇒ 尾部卡流 |
| `last_progress=…` | 字节心跳（`last_ms==0` ⇒ `never`，不许伪造成某个时间） | 区分「从未推进」与「刚推进过」 |
| `path=direct\|proxy <masked>` | 代理三件套同源 | 直连 vs 代理的排查路径不同 |

> 存量 `cache_task_item_wall` 行的 `attempts` 迁移后一律 0（= 迁移前不知道），**绝不假造成 1**。

### 2.3 `groupId` 一给，任务就是整组（BUG-918）

`POST /api/tg/cache/tasks` 带 `groupId` ⇒ 任务语义是**整组**（`item_key` 随之变 `g:`），
此时只带组里一条消息是自相矛盾的。**组内成员必须由引擎补齐**：

- 真源是引擎自己的消息库（`media_message.group_id`），只有引擎知道整组有哪几条；
- 调用方的兜底分支（`[item.messageId]` + `groupId`）永远存在 ⇒ 补在前端就永远会漏；
- 本地还没同步过该组（查询为空）时按原样入队，**不凭空造消息号**；
- 不带 `groupId` 时不得扩（单条语义不变）。

活库实证（修复前）：5 条 `item_key = g:*` 的任务 `items` 只有 1 条，而同组有 2/4/7 条
—— 用户侧表现为「图片永远是第一张，其余显示下载完成」。

### 2.4 代理配置必须真生效（BUG-876）

§2.1 只解决「**看得见**当前通道」。用户裁定（2026-11-11）：「速度上不去是没有配置代理.
细化代理仍然未实现,配置代理没有丝毫改动.」——可判定 ≠ 可配置 ≠ 已生效。
`ORIG_TG_PROXY` 只在 orig-tg **启动时**读一次（`orig-media::config::Config::load`），
旧 `PUT /api/config/proxy` 只写 `download-engine.toml` 与 daemon 内存，既不重启 orig-tg、
不写 `tg/config.json`，也不做运行时 reload ⇒ 已跑的进程通道一字未改。

不可违反：

1. **顶层全局 ⇄ 独立互斥排他（BUG-935 第五次裁定，用户 2026-11-12 20:03）**。
   用户原话：「分为全局和独立配置，全局就是禁止各个插件单独配置。两者是排他的」。
   `ProxyStrategy(Global|Independent)` 是**顶层真源**，缺省 `Global`；界面必须显式
   显示当前是哪一种，不允许出现「都不是」的态。
   - `Global`：全应用一份 `[proxy].url` + 一个总开关 `[proxy].enabled`。开 ⇒ 下载/插件
     与 TG 两条通道统一走该地址；关 ⇒ 统一直连。**禁止各通道单独配置**：后端忽略
     `dl_*`/`tg_*`，`PUT` 在全局模式下携带任一 per-channel 字段恒 400，UI 通道区
     结构性锁定并明示「由全局配置接管」。
   - `Independent`：才允许每条通道三档互斥 —— `direct`（直连）/ `global`
     （使用统一全局配置 = 开代理）/ `custom`（本通道特立独行的地址，罕见）。
     「开代理」与「使用统一全局配置」是同一档，不设第二套选项。
   前四版错因：把「独立模式内部三档」误当成整个模型、删掉顶层排他，默认态既不是
   全局也不是独立，还逼用户给每条通道各选一次「使用统一地址」。
2. **两条通道同段、同一写点**。`[proxy]` 的 `strategy`/`enabled`/`url` 是顶层，
   `dl_mode`/`dl_url` 与 `tg_mode`/`tg_url` **只在 `Independent` 生效**（切回时保留）；
   `Config::save_proxy()` 是唯一持久化写点，一次重写整段七键。分开写必然出现
   「保存一侧把另一侧设置抹掉」。存量 v3 的 `global_enabled`/`global_url`/`mode`、
   v4 的无 `strategy` 格式只在 `Config::load_from()` 迁移，不再写回磁盘。
3. **两条通道取值与来源标签都在各自唯一真源里产生**：全局模式由
   `effective_download_url()` 与 `resolve_tg_env()` 同时读 `global_enabled` +
   `[proxy].url`；独立模式共用 `channel_url(mode, own, unified)`，同一时刻只读一个来源。
   `tg/config.json` 的 `proxy` 已退役，**不再回落该文件**。

   | 模式 / 通道档位 | 实际取值 | `proxy_source`（TG 侧） |
   |---|---|---|
   | `Global` + `enabled=false` | 两条通道都无（不注入 `ORIG_TG_PROXY`） | `none` |
   | `Global` + `enabled=true` | 两条通道都取 `[proxy].url` | `download-engine.toml [proxy].url` |
   | `Independent` / `direct` | 无 | `none` |
   | `Independent` / `global` | `[proxy].url`（统一地址） | `download-engine.toml [proxy].url` |
   | `Independent` / `custom` | `[proxy].dl_url` / `[proxy].tg_url` | `download-engine.toml [proxy].tg_url` |

   来源标签必须与取值在**同一个 match 分支**产生；值为 `None` 时标签必须同为 `None`。
4. **保存后必须让运行进程换通道**。在同一个写锁里算保存前后的 `resolve_tg_env`；
   值或来源变了且插件在跑 ⇒ 走唯一重启入口 `AppState::tg_restart()`（停 + 重 spawn，
   新的 `ORIG_TG_PROXY` 才被读到）。没有变更不得无谓重启。下载通道走请求期
   `effective_proxy()`，改动即时生效，不依赖重启。
5. **生效结论只能是回读**。`PUT /api/config/proxy` 有界等待回读
   `GET /api/tg/diag` 的 `proxy_mode` / `proxy_source`，与刚算出的注入值比对后才写
   `tg.applied`。只比较配置文件、只看 `save_proxy()` 返回、或把「保存成功」直接
   显示成「已生效」，一律禁止。orig-tg 未运行 ⇒ `applied=false` 且如实标注
   「下次启动生效」，不得谎报。
6. **出参唯一真源**。`GET /api/config`、`PUT /api/config/proxy`、
   `GET /api/config/defaults` 三处的 `proxy` 对象都由 `proxy_out()` 产出，字段为
   `strategy` / `globalEnabled` / `channelsEditable` / `proxyUrl` / `downloadMode` /
   `downloadUrl` / `tgMode` / `tgUrl` / `httpMode` / `httpUrl` / `downloadEffective` /
   `tgEffective` / `tgSource` / `httpEffective` / `pluginProxies`。
   `pluginProxies` 是**按注册表动态生成**的 map（键=插件 id，值=`label/support/mode/url/effective/source`），
   只包含清单声明 `proxy_support!=none` 的插件；服务端禁止按插件名写分支（BUG-907 / M11）。
   全局模式下 `downloadMode`/`tgMode` 是由总开关**派生**的档位（不是可编辑选择），
   `channelsEditable=false`；界面据此禁用整个通道区。
   `downloadEffective`/`tgEffective`/`tgSource` 是 daemon **算出的**实际生效值，
   不是「用户填了什么」；「重置本区」取 `/api/config/defaults`（`tg_env=None`，
   不掺本机 `tg/config.json`）。前端显示值一律回读引擎，不得自行从输入框推导。
7. **写入契约**：`PUT /api/config/proxy` body =
   `{strategy, globalEnabled, proxyUrl, downloadMode, downloadUrl, tgMode, tgUrl, httpMode, httpUrl, pluginProxies}`。
   其中 `pluginProxies = { [pluginId]: { mode, url } }`，键必须是**已注册且声明代理支持**的插件 id，
   否则 400（这就是「注册支持」：没注册就不存在通道）。
   空串 = 显式清空，`null`/缺省 = 沿用当前。让错误状态不可表达：
   `strategy=global` 携带任一 per-channel 字段（含非空 `pluginProxies`）⇒ 400；
   `strategy=global` 且 `globalEnabled=true` 而 `proxyUrl` 空 ⇒ 400；
   `strategy=independent` 下任一通道为 `global` 而 `proxyUrl` 空 ⇒ 400；
   `downloadMode=custom` 无 `downloadUrl` ⇒ 400；`tgMode=custom` 无 `tgUrl` ⇒ 400。
   绝不「本通道地址空了悄悄回落统一地址」。
8. **拒绝路径零副作用**（真栈 `scripts/verify_bug935_proxy_split.py` A 组实证）。
   400 必须在**任何字段赋值之前**判定：先从写锁内现有配置 + 请求里算出
   `next_strategy` / `next_enabled` / `next_dl_mode` / `next_tg_mode` /
   `next_unified` / `next_dl_url` / `next_tg_url` 再校验，不合法就直接返回。
   若「先改 `cfg` 再校验」，写锁 drop 时半改状态已留在
   内存 —— 运行进程还在跑旧代理（没重启，`changed=false` 因此是**假绿**）。
   「没重启」证明不了「没改动」；`runningBefore` / `restarted` 不得充当原子性判据。
9. **插件代理靠注册 + 注入，不靠插件私有配置**（BUG-907 / M10/M11）。插件清单只有
   `proxy_support: none|optional|required` 声明，代理地址只存 daemon 配置
   `[proxy-plugin.<id>]`（`mode`/`url`）。service 插件 spawn 时，daemon 按同一套
   Global/Independent 策略算出有效值并注入 `ORIG_PLUGIN_PROXY` +
   `ORIG_PLUGIN_PROXY_SOURCE`；`none` 绝不注入，直连时也不注入。
   插件进程**只读注入值**，不得自带 `proxyUrl` 表单或自行 CONNECT。
   保存代理后有效值发生变化且插件已启用 ⇒ daemon 走唯一重启入口重启，响应
   `plugins.applied/channels[]` 如实回报；只写 toml 不重启判红。
   新增一个声明代理的插件 = 丢一个包，面板与后端都自动多一条通道，零逐插件改动。

---

## 3. 文件管理接口（daemon `/api/files`、`/api/fs/*`）

> 作用：受管下载根的**成品事实枚举**与**目录浏览/受管根管理**。
> 这两组语义不同，不得混用：`/api/files` 是「已落盘成品清单」，`/api/fs/dirs` 是「目录选择器」。

| 端点 | 方法 | 作用 | 关键契约 |
|---|---|---|---|
| `/api/files` | GET | 受管根成品事实（含用户手动放入的文件） | 响应 `{roots:string[], files:FileFact[]}`；`roots=[]` 与「根下无成品」是两件事 |
| `/api/files` | DELETE | 删除受管成品（文件本体） | **body `{path}`**；路径须规范化后落在某受管根内（否则 403），须为普通文件（否则 404） |
| `/api/fs/dirs` | GET | 只读目录浏览（WEB 替代系统对话框，BUG-323③） | 不传 `path` = 列文件系统根（Windows 盘符）；`{path,parent,entries,roots,truncated}` |
| `/api/fs/dirs?path=` | GET | 列子目录 | 失败带可读原因（404 不存在 / 422 非绝对或非目录 / 403 无权）；**不得把失败渲染成「没有子目录」** |
| `/api/fs/roots` | GET | 受管根集合（下载根 + 用户根） | 下载根 `locked:true`（不可删） |
| `/api/fs/roots` | POST | 新增受管根（目录不存在也接受：先登记再导入） | body `{path}` |
| `/api/fs/roots` | DELETE | 删除受管根 | 下载根恒 422（显式拒绝，不吞成幂等） |
| `/api/fs/roots/primary` | POST | 切换主根（只改管理视图默认选中，不重定向写入） | body `{path}` |

`FileFact` 形状：`{path,name,ext,category,kind,video|photo|audio|doc|archive|other,size,modified_at}`（详情见 `api/files.ts`）。

---

## 4. 缓存任务控制 / 统计 / 清理（daemon `/api/cache/*`）

> 与 §2 的「入队/优先级」不同，这里走 daemon：保证单一控制入口与端口真源（BUG-392）。
> 全量形态见 `api/tg.ts` 的 `CacheClearPreview`/`CacheClearResult` 等类型（两接口同形状，BUG-136）。

| 端点 | 方法 | 作用 | 关键契约 |
|---|---|---|---|
| `/api/cache/tasks/:id/retry` | POST | 原任务重试（复位终态为 queued，复用同行） | 与「入队新行」区分 |
| `/api/cache/tasks/:id` | DELETE | 删除单条任务记录（任何状态） | 活跃任务先置 cancelled 再删 |
| `/api/cache/tasks` | DELETE | 删除勾选的具体几条 | body `{ids:[…]}`；空数组 ⇒ 422（防误清空） |
| `/api/cache/tasks` | DELETE | 批量清除（范围走 body 参数，不造 N 个端点） | body `{scope}`；仅 `all` 清活跃（先取消） |
| `/api/cache/tasks/retry` | POST | 批量重试终态（只收 failed/cancelled/interrupted；含其它 ⇒ 整请求 422 不部分执行） | body `{ids:[…]}`；返 `{ok,ids:[生效]}` |
| `/api/cache/tasks/cancel` | POST | 批量取消活跃（只收 queued/running；含终态 ⇒ 422） | body `{ids:[…]}`；同上结构 |
| `/api/cache/stats` | GET | 缓存磁盘占用（`files/bytes/external`） | `external` 与 `CacheClearPreview` 同形状（BUG-136） |
| `/api/cache/clear/preview?olderThanDays=` | GET | 清理影响面（只读，不产生删除） | `orphan`/`external`/`stale`/`failed`/`byChat`/`items` |
| `/api/cache/clear` | POST | 清理缓存字节（条目与记录保留） | body：范围 `ids|scope|无参(=all)` 互斥；`olderThanDays` 可选 |
| `/api/cache/items/:id` | DELETE | 清单条已缓存字节（记录保留） | 无字节可清 ⇒ 422 |

---

## 5. 媒体资料库接口（orig-tg `/api/media/*`）

> 作用：用户可管理的资料库——内容(item)、剧集(series/episode)、标签(tag)、整理/导出/扫描。
> 与 TG 流水（§2）分离。枚举/校验规则见 `api/media.ts`（如 `SeriesKind` 枚举外值 PATCH 一律 422，BUG-258）。

**内容**：`GET/POST /api/media/items`（列表/批量导入）· `GET/PATCH/DELETE /api/media/items/:id` ·
`GET /api/media/items/by-ref` `by-refs`（按 source+ref 查 id，幂等）· `PUT /api/media/items/:id/tags` ·
`GET /api/media/items/:id/raw`（原文件流，Range）· `GET /api/media/items/:id/thumb?w=`（服务端缩略图）·
`GET /api/media/items/:id/stream`（兼容流，HEVC 实时转码）· `GET /api/media/stats`。

**剧集**：`GET/POST /api/media/series` · `GET/PATCH/DELETE /api/media/series/:id` ·
`PUT /api/media/series/:id/tags` · `POST /api/media/series/:id/episodes`（按槽位，`overwrite` 冲突 409）·
`POST /api/media/series/:id/episodes/append`（顺序追加）· `POST /api/media/series/:id/merge`
（body `{sourceId}` 或 `{sourceIds}`，**同一事务全成或全滚**，前端只发一个请求，BUG-407）·
`POST /api/media/series/:id/recache-missing`（补缺）· `POST /api/media/series/:id/recache-gap`（组清单真缺口）·
`GET /api/media/series/:id/manifest`（缺集灰条数据源）· `POST /api/media/series/:id/split`（人工拆剧）·
`GET /api/media/export/preview` · `POST /api/media/export`（完备性闸口未过 ⇒ 422 + issues）。

**分集**：`PATCH/DELETE /api/media/episodes/:id` · `POST /api/media/episodes/:id/sources`（挂备用源）·
`POST /api/media/episodes/:id/sources/primary`（主备切换）· `DELETE /api/media/episodes/:id/sources/:itemId` ·
`POST /api/media/episodes/:id/images`（replace-all，只收 photo，否则 422）·
`DELETE /api/media/episodes/:id/images/:itemId` · `GET /api/media/episodes/:id/bindings`（统一挂载读模型）·
`POST /api/media/episodes/:id/move`（换位，`moved:false`=边界如实回报）。

**标签**：`GET/POST /api/media/tags` · `PATCH/DELETE /api/media/tags/:id`。

**整理/扫描**：`POST /api/media/organize/preview` `apply`（预览与执行同形状，绝不改 blob/条目路径）·
`GET /api/media/organize/presets` · `POST /api/media/scan`（本地扫描）。

---

## 6. 下载接口（单一列表端点 · 详见 download-api.md）

> 完整细则见 `docs/standards/download-api.md`，此处只列契约铁律，避免重复。

- **唯一列表端点**：`GET /api/downloads?scope=active|all`（`ActivitySnapshot`）。
  `/api/downloads/native` **已删除**（BUG-466，自造的分裂端点）；`/api/activity` 退为废弃别名。
- **唯一状态变更入口**：`POST /api/downloads/:id` + body
  `{action:"pause|resume|cancel|retry|prefer|unprefer"}`，按 `id` 前缀（`dl:`/`tg:`）
  由 daemon 服务端分流（BUG-392）；前端只认这一个入口。
- 任务行：`POST /api/downloads`（新增）· `GET /api/downloads/:id` · `POST /api/downloads/:id/retry`
  （无真续传，`resume:false`）· `DELETE /api/downloads/:id`。
- 实时：`GET /api/events`（SSE：progress/completed/error/paused/resumed/deleted/activity）。
- **`/api/sources` = 来源健康快照（~200B），不是列表**；`sources[].count` 已移除（BUG-395），
  计数由消费端从返回数组本地派生。它与 `ActivitySnapshot.sources` 口径逐字一致。

---

## 7. 配置接口（daemon `/api/config*`）

| 端点 | 方法 | 作用 | 关键契约 |
|---|---|---|---|
| `/api/config` | GET | 读取 daemon 配置（端口/路径/插件/代理/分类） | **端口真源**（`port`）；`plugins[]` 含各插件 `port`；`library_root` 为派生值 |
| `/api/config/proxy` | PUT | 保存代理配置（**顶层全局 ⇄ 独立互斥** + 持久化 + 重启 orig-tg + 回读生效，BUG-876/BUG-935） | body `{strategy,globalEnabled,proxyUrl,downloadMode,downloadUrl,tgMode,tgUrl}`；`strategy=global` 时只收 `strategy/globalEnabled/proxyUrl`，携带任何 per-channel 字段恒 400（禁止各插件单独配置）；响应 `proxy`（§2.4 出参）+ `tg.{effective,source,changed,runningBefore,restarted,applied,expectedMode,expectedSource,runningMode,runningSource,applyError}`；**非法写恒 400**：全局开代理无 `proxyUrl`、独立模式任一通道 `global` 却无 `proxyUrl`、`downloadMode=custom` 无 `downloadUrl`、`tgMode=custom` 无 `tgUrl` |
| `/api/config/classify` | PUT | 保存自动分类规则 | — |
| `/api/config/download` | PUT | 保存下载目录（即时下推 orig-tg，`tg_synced`/`tg_error` 回报） | `dir:""` = 清除设置回退默认；**库根不可独立写** |
| `/api/config/library` | PUT | **已废** | 库根是 `<下载路径>/library` 派生值，恒 422（编译期即不应有封装） |
| `/api/proxy/verify` | POST | 验证代理连通性（对 api.telegram.org 探测） | 返 `{ok,latency_ms,status,target}` |

---

## 8. 跨域铁律（死循环护栏 · 不可违反）

1. **单一列表端点**：下载只有 `/api/downloads`；`native` 端点已删、`/api/activity` 废弃别名。
2. **`/api/sources` 是健康快照非列表**；无 `count` 字段；计数客户端派生。
3. **无分裂插件端点**：插件控制只经 daemon 代理；端口真源只在 daemon（BUG-392）。
4. **端口零硬编码**：一律从 `/api/config` 现取（BUG-178）。
5. **错误形状** `{error:"..."}`；前端 wrap `[METHOD URL]`+状态（BUG-487），绝不裸显原文/原因。
6. **Content-Type 仅当有请求体时设置**（BUG-241），避免跨源 OPTIONS 预检翻倍。
7. **无 TG 直写配置**：下载路径 daemon 拥有并下推（BUG-323）；`PUT /api/config/tg` 仅别名。
8. **插件按 `id` 识别**；`label` 服务端下发；未知 id 跳过；`tg_enabled` 式键禁止（BUG-358）。
9. **在途去重 + TTL**：`/api/config`（4s）、`/api/tg/session`（BUG-316/118）避免并发重复调用。
10. **派生值不可独立配置**：`library_root` 由下载路径派生，`PUT /api/config/library` 422（BUG-323）。
11. **批量操作后端原子**：merge multi / recache / delete-by-ids 前端**必须单请求**，禁循环单条（BUG-407/249）。
12. **计数派生非字段**：依赖数组本地派生的计数（BUG-347/395），类型如实反映线上形状。

> **模块 ↔ 接口调用边界（横向归属）另见 `docs/standards/module-interface-boundary.md`**：
> 本 §8 是端点级铁律；该文件规定每个 UI 模块只允许调自身接口模块（共通模块例外），
> 越权判据与归属地图在其 §2/§5（2026-11-06 新增，入 BUG-842）。

---

## 9. 验收与护栏

- 既有探针（不得退化）：`verify/verify_bug395_sources.py`（sources 形态 + 与 activity 口径一致）、
  `verify/verify_bug_135_136.py`（media 删除 + cache stats 同形状）、`verify/verify_bug407_408_merge.py`（merge 原子）。
- 任何新增端点须自带验收探针 + 至少一个**非恒绿**判据（变异必败）。
- 本文件与 `module.md`（分层归属）、`download-api.md`（下载细则）、`breadcrumb.md`、
  `download-row.md`、`download-progress.md` 共同构成设计标准体系；冲突以本文件为准。
