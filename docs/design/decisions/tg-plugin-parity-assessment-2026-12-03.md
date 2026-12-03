---
status: draft
topic: tg
module: engine+shell
date: 2026-12-03
decided-by: —
decided-at: —
landed-in: —
superseded-by: —
scope: Telegram 内置能力与 tg-ref 参考插件的对齐评估：端点差异、声明式 UI 能力边界、宿主需补的 5 项能力、P0–P3 改造清单
enforced-by: 插件化改造须先按本文 H1/H2 补宿主 intent 再迁端点；不得让插件直接写 library.db
ref: tg-ref v0.2.1 manifest；`tauri-shell/src/api/tg.ts`；`tauri-shell/src/shell/TemplateRenderer.tsx`；`plugins/tg-ref/server.js`
---

# Telegram 插件化对齐评估（2026-12-03）

> 触发：用户 2026-12-03 第 1 条「继续评估 Telegram 插件和 Telegram · 参考插件（对照），
> 插件化需要做的修改」。本文只做评估，不改代码；结论按「能不能 100% 复刻内置 TG」判定。
> 判据来自实测：`tauri-shell/src/api/tg.ts` 的端点清单、`plugins/tg-ref/server.js`（316 行）、
> `tauri-shell/src/shell/TemplateRenderer.tsx`（1299 行）的能力集。

## 一、两个对象是什么（先分清，否则评估必错）

| | 内置「Telegram」 | 「Telegram · 参考插件（对照）」 |
|---|---|---|
| 形态 | 独立进程 `bin/orig-tg.exe` + daemon `/api/tg/restart` 托管 | 注册表 service 插件 `tg-ref` v0.2.1（`node server.js`） |
| 位置 | 不在 `plugins/` 目录，壳与 daemon 直接认 | `%APPDATA%/com.origadmin.orighub/plugins/tg-ref/` |
| 接口 | `/api/tg/*` **35 个端点** | `/api/plugin/tg-ref/*` **8 个端点** |
| UI | 原生 React 面板（`TgCard` / `TgThumb` / `TgMediaCard` / `TgCredentialPanel` 等 7 个组件） | 声明式 JSON 模板（3 页：`list` / `messages` / `message`，合计 2.9 KB） |
| 能力声明 | 无（壳内硬编码） | `provides = ["health","tasks"]`，`proxy_support = "optional"` |

**结论先行**：tg-ref 不是「内置 TG 的插件版」，它是「一条最小垂直切片」（频道列表 + 消息浏览 + 单条入库）。
两者差距不是配置差，是**能力面差 27 个端点 + 一整类写操作 UI**。

## 二、端点差异矩阵（按域，实测）

| 域 | 内置 `/api/tg/*` | tg-ref | 差距性质 |
|---|---|---|---|
| 会话/登录 | `session` `start` `code`(发/验) `diag` `logs` | — | **缺**：插件无登录能力 ⇒ 用户无法在插件里连上 TG |
| 频道 | `dialogs` `folders` | `dialogs` | 缺文件夹分组 |
| 消息 | `messages/:chat` `message/:chat/:id` `stored` `stored/:chat/:id` | `messages` `message` | 缺「已入库」标记 |
| 监控通道 | `monitor/channels`(GET/POST) `:id`(PUT/DELETE) `:id/read` | — | **缺**：整域无对等 |
| 监控筛选器 | `monitor/filters`(GET/POST) `:id`(PUT/DELETE) `:id/read` `:id/done` `:id/messages` | — | **缺**：整域无对等（含「只看缺失」等筛选语义） |
| 监控数据 | `monitor/messages` `monitor/search` `monitor/sync` `monitor/backfill`(+`:id`) | — | **缺**：整域无对等 |
| 缓存队列 | `cache/tasks` `cache/tasks/:id` `cache/tasks/all` `cache/tasks/priority` `cache/tasks/:id/priority` `cache/tasks/:id/items` `cache/tasks/by-item` `cache/clear` | `tasks`（只读轮询） | 缺写操作（优先级/取消/清空） |
| 媒体 | `download/:chat/:id` `downloaded/:chat/:id` `link` | `thumb` | 缺下载与链接解析 |
| 入库 | （走缓存队列） | `ingest` `ingest-detail` | tg-ref 独有（转宿主队列，不写 library.db） |

**计数**：内置 35，tg-ref 8，其中真正「对等」的只有 `dialogs` / `messages` / `message` / 缩略图 4 项。
其余 31 个端点要么缺失，要么只是形态相似但语义更薄（如 `tasks` 只读）。

## 三、声明式 UI 的能力边界（决定「能不能不写 React」）

`TemplateRenderer` 现有能力（实测）：

- **layout**：`table` / `card` / `detail` / `form` / `dashboard` —— 覆盖列表、卡片流、详情、表单、看板。
- **列类型**：`badge` `progress` `bytes` `number` `date` `code` `link` `markdown` `image` —— 覆盖展示型需求。
- **action intent**：只有 `drill`（钻取到另一页）/ `ingest`（入库表单流）/ `preview`（交给唯一播放器）**三种**。

内置 TG 面板里，声明式能表达的：频道列表、消息卡片流、消息详情、单条入库表单、进度/字节/时间列。
**声明式表达不了的**（这是改造的真正工作量）：

1. **登录两步流**：二维码/手机号 → 验证码 → 会话就绪。需要 `secret` 字段 + 轮询会话态 + 二维码图，现有 `form` 只能提交一次静态字段。
2. **筛选器 CRUD**：增/改/删 + 「标记已读」「标记完成」两个独立动作。现有 intent 无 `mutate`，只能 `ingest`（语义被入库占用）。
3. **监控通道管理**：开关监控、设采集范围。同上，无通用写 intent。
4. **队列优先级**：上移/下移/置顶/取消/重试。这是**行内多次写操作**，`ingest` 表达不了。
5. **实时态**：内置面板靠轮询 + 事件；声明式只有 `pollMs` 轮询，缺宿主推送。

## 四、插件接口（宿主侧）需补的 5 项能力

| # | 能力 | 为什么必须 | 最小契约 |
|---|---|---|---|
| H1 | `intent = "mutate"` | 筛选器/通道/队列的所有写操作都无出口；`ingest` 已被入库语义占用 | `{ intent:"mutate", method:"POST\|PATCH\|DELETE", path, body(支持 $row/$form), confirm? }`，返回结果回填行 |
| H2 | `intent = "queue"` | 优先级调整是行内多动作，用 mutate 逐个拼会丢「批量/顺序」语义 | `{ intent:"queue", op:"up\|down\|top\|cancel\|retry", path, body }` |
| H3 | 会话态字段类型 `session` | 登录是两步流 + 二维码，`form` 表达不了 | 列/表单类型 `session`：渲染二维码/验证码输入 + 轮询 `statusPath`，就绪后切正常页 |
| H4 | 插件 → 宿主事件推送 | 队列/监控靠 1s 轮询会打满 daemon；内置面板已是事件驱动 | `GET /api/plugins/:id/events`（SSE）或 manifest 声明 `events`，宿主订阅后触发当前页重取 |
| H5 | 导航返回栈 | `drill` 只能进不能回，多级（频道 → 消息 → 详情）会迷路 | 宿主维护 `pageStack`，页头提供 back，参数持久化 |

> H1/H2 是**硬阻塞**：没有它们，插件永远做不出「筛选器管理」「队列优先级」，也就谈不上 100% 复刻。

## 五、改造清单（按「不做什么就不能用」排序）

### P0 — 不做则插件不可用（登录 + 数据面）

1. tg-ref 实现会话代理：`session` / `start` / `code` / `diag`，转发 orig-tg 并保持「插件不持有凭证」纪律。
2. 宿主补 **H3（session 字段）**，否则登录 UI 无处安放。
3. 判据：插件页能完成「未登录 → 扫码/验证码 → 已登录」全流程；反向证伪 = 摘掉 session 字段必须红。

### P1 — 浏览对等（消息 + 已入库标记 + 文件夹）

4. tg-ref 补 `folders`、`stored`（已入库标记）、`message` 详情字段对齐。
5. 判据：同一频道在插件页与内置面板的消息条数/缩略图/时间一致；`stored` 标记一致。

### P2 — 写操作对等（筛选器 + 监控 + 队列）

6. 宿主补 **H1（mutate）**、**H2（queue）**、**H5（返回栈）**。
7. tg-ref 补 `monitor/channels*`、`monitor/filters*`、`monitor/messages|search|sync|backfill`、`cache/tasks*`（含 priority）。
8. 判据：插件页可完成「新建筛选器 → 标记完成 → 删除」「队列上移/置顶/取消」，且库内状态与内置面板一致（同一 DB 读回）。

### P3 — 实时与收尾

9. 宿主补 **H4（事件推送）**；tg-ref 用事件替代 1s 轮询。
10. 判据：队列任务状态变化到 UI 刷新的延迟 < 500ms，且空闲时无轮询请求（netstat/日志计数为 0）。

## 六、风险与不做项

- **不做**：把内置 TG 面板整体改写成声明式。登录、队列优先级这类交互密度高的界面，声明式的表达力不如原生组件，硬迁会把「能用」做成「难用」。
- **不做**：让插件直接读写 `library.db`。tg-ref 现有「入库转宿主队列」是正确边界，必须保留。
- **风险**：H1 通用 mutate 会放大插件权限（任意路径写）。缓解：只允许 `POST/PATCH/DELETE` 到**本插件自己的** `/api/plugin/<id>/*` 前缀，宿主校验前缀，越界即 403。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话/时机 |
|---|---|---|---|
| `M1` | 两对象定性：内置=35 端点+原生面板；tg-ref=8 端点+声明式 3 页 | 本文 §一、§二 | 2026-12-03 实测 `tg.ts` 与 `tg-ref/server.js` |
| `M2` | 声明式 intent 只有 drill/ingest/preview，写操作无出口 | 本文 §三 | 2026-12-03 读 `TemplateRenderer.tsx` |
| `M3` | 硬阻塞是 H1 mutate 与 H2 queue，不是端点数量 | 本文 §四 | 2026-12-03 评估结论 |
| `M4` | 不整体改写成声明式；登录/队列保留原生交互密度 | 本文 §六 | 2026-12-03 评估结论（用户要求 100% 功能度，非 100% 实现形态） |
