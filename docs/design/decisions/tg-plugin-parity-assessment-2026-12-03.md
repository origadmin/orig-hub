---
status: draft
topic: tg
module: engine+shell
date: 2026-12-03
decided-by: —
decided-at: —
landed-in: —
superseded-by: —
scope: Telegram 内置能力与 tg-ref 参考插件的对齐评估：端点差异、声明式 UI 能力边界、宿主需补的 5 项能力、P0–P3 改造清单、界面布局共通化（L0–L3）
enforced-by: 插件化改造须先按本文 H1/H2 补宿主 intent 再迁端点；不得让插件直接写 library.db；插件页布局须复用 §7.3 的宿主原语，不得自绘第二套卡片/状态位
ref: tg-ref v0.2.1 manifest；`tauri-shell/src/api/tg.ts`；`tauri-shell/src/shell/TemplateRenderer.tsx`；`plugins/tg-ref/server.js`；`tauri-shell/verify/_probe_bug1245_plugin_layout.cjs`（§七实测取证）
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

## 六、风险与不做项（功能面）

- **不做**：把内置 TG 面板整体改写成声明式。登录、队列优先级这类交互密度高的界面，声明式的表达力不如原生组件，硬迁会把「能用」做成「难用」。
- **不做**：让插件直接读写 `library.db`。tg-ref 现有「入库转宿主队列」是正确边界，必须保留。
- **风险**：H1 通用 mutate 会放大插件权限（任意路径写）。缓解：只允许 `POST/PATCH/DELETE` 到**本插件自己的** `/api/plugin/<id>/*` 前缀，宿主校验前缀，越界即 403。

## 七、界面布局共通化（M5 追加评估）

> 触发：用户 2026-12-03 追加「1245 还有一点就是界面布局，如果做到可以符合当前 Telegram
> 插件化的界面布局共通化需要深度评估设计。**现在的插件化实现页面完全是不可用的**。」
> 本节不靠观感下结论，全部走真栈取证（dev 5180 + daemon 19786，探针
> `tauri-shell/verify/_probe_bug1245_plugin_layout.cjs`）。截图与几何 JSON 落在
> `verify_shots/bug1245_*`（该目录被 `.gitignore` 忽略 ⇒ **不是归档证据，是可重跑复现物**）；
> 长期有效的数字已抄进本节表格，复现命令：`node tauri-shell/verify/_probe_bug1245_plugin_layout.cjs`。

### 7.1 实测基线（同一把尺子量四个视图）

「单元」= 一屏里重复出现的那个东西。量的是它的实际 `getBoundingClientRect()` 与计算字号。

| 视图 | 单元 | 尺寸 | 字号区间 | 行内按钮 | 图 |
|---|---|---|---|---|---|
| 内置 TG · 订阅分组行 `tg-group-row` | 分组行（dense） | **275×31** | 12–12.5px | 0（整行进详情） | 0 |
| 插件页 tg-ref · 浏览（`layout:card`，**无 image 列**） | `plugin-card` | **232×366** | **10px**（最大 24 = `▣` 占位符字号） | 1 × **28px** | **0** |
| 插件页 tg-ref · 频道内容（有 image 列） | `plugin-card` | 232×349 | **10px** | 2 × 28px | 1 × 230×260 |
| 插件页 stream-ingest · 浏览 | `plugin-card` | 232×396 | **10px** | 2 × 28px | 1 × 230×260 |

> 取证口径说明：内置面板的**频道行**（`tg-group-channel-open`）在本次栈里取不到实测
> —— 当前分组为空（页面显示「该分组暂无频道」），因此上表用同一面板的**订阅分组行**
> 作为 dense 行基线（275×31、整行可点、无行内按钮）。这一条不影响结论：
> 差距是「dense 行 31px」对「comfortable 卡 366px」，不是同一量级。

一屏可见量：dense 行 31px 高，366px 的卡片一屏只放得下 10 张左右，
且**每张有 220px 是空的**（下条 L1）——同样的垂直空间，卡片流的信息量约为行式列表的 1/10。

### 7.2 「不可用」的六个结构性成因（不是审美问题，逐条可定位到代码）

| # | 成因 | 代码落点 | 实测证据 |
|---|---|---|---|
| **L1** | **封面区无条件渲染**：`CardLayout` 不管模板有没有 `type:image` 列，都先铺一块 `h-[220px]` 的封面区，无图时填一个 `▣` 字符 | `TemplateRenderer.tsx:912`（`h-[220px] sm:h-[260px]`）+ `:921-923`（`▣`） | tg-ref 浏览页 50 张卡全部 `imgs=0`、卡高 366px ⇒ **60% 面积是空洞**；截图中每张卡上半部只有一个小方块 |
| **L2** | **card 布局绕过列类型渲染器**：`renderCell`（处理 `badge/progress/bytes/number/date/code/link/markdown`）只被 `TableLayout` 调用，`CardLayout` 自己 `String(row[c.key])` 直出 | `TemplateRenderer.tsx:933`（`const value = String(row[c.key] ?? '—')`） | 频道内容页实测渲染出「时间 **1795420990**」原始 Unix 秒；`type:badge` 的「类型 photo」退化成纯文本 |
| **L3** | **信息密度与内置面板不是同一模型**：插件卡片把「用户名 / 分组 / 置顶」三列压成一行 10px 灰字，且 `pinned` 直接渲染布尔原文 | `TemplateRenderer.tsx:938`（`text-[10px]`） | 卡片元信息行实测文本「用户名 jianhuang66 分组 MyTop 置顶 **true**」 |
| **L4** | **空态 / 加载态 / 分页态三处同义并列**：`CardLayout` 的 `rows.length===0` 没有 loading 守卫，于是「加载中…」+「暂无数据」+「已加载 0 条 · 加载中…」同时出现在 DOM 里 | `TemplateRenderer.tsx:558`（`plugin-loading`）、`:888`（`plugin-card-empty`）、`:607`（`plugin-page-status`） | tg-ref 首屏截图为三者同现；这也是 BUG-1242「二次说明」在布局层的复发 |
| **L5** | **pages 元数据把「drill 落地页」和「并列主页面」混为一谈**：tg-ref 的 `messages` / `message` 是 drill 目标，却常显为一级页签；进二级页后无面包屑、无返回，页面标题不变 | `PluginPage.tsx:104-116`（`pages.length > 1` 就渲染全部页签）；无 `plugin-page-back` | 截图：进了频道内容，标题仍是「Telegram · 参考插件（对照）」，三个页签并列，「消息详情」在没选消息时也可点 |
| **L6** | **空态不区分「服务未运行 / 未配置 / 真空」**：只有一句「暂无数据」，没有恢复动作 | `TemplateRenderer.tsx:888` | 实测 tg-ref 服务未拉起时页面只有「暂无数据」+「刷新」；且同一时刻 daemon `/api/config` 报 `running:false`，而 19831 的 `/health` 已 `available:true` ⇒ **宿主状态字段与真实进程状态不一致**，空态判据不可信 |

**外加一条契约违背**（不是新成因，但同源）：`ui-entries.md:744` 把 `plugin-card` 登记为
「**打开/操作**这一部剧（卡片承载者）」，而实现里卡片外层 `div` 没有任何 `onClick`
（`TemplateRenderer.tsx:907-911`）——**卡面/封面/标题全不可点，只有底部 28px 按钮可点**。
这就是 BUG-327「存在 ≠ 可用」在插件域的翻版。

### 7.3 共通化基线：插件页必须复用的 7 个宿主原语

结论：**不要给插件页做「新布局」，要把内置面板已有的东西下沉成宿主原语，插件页只许组合**。
原语全部落在 `tauri-shell/src/components/`，插件页与内置域**同一份实现**，插件模板零视觉代码
（保持 BUG-848 §3.4「新增插件前端 `git diff --stat` = 0」）。

| # | 原语 | 职责 | 唯一真源 / 复用来源 |
|---|---|---|---|
| **P1** | `PageScaffold` | 标题 + 面包屑 + 返回位 | 标题已由 `ContextBar > ViewTitle` 独占（BUG-1135）；本项只补**面包屑与返回**（= H5 的界面落点） |
| **P2** | `ListSurface` | 列表容器：搜索 / 排序 / 密度切换 / 滚动容器 | 复用 `plugin-search-bar` 与 `plugin-card-grid` 的滚动契约（BUG-1140/1141 哨兵必须在滚动容器内） |
| **P3** | `RowUnit` | **行单元**：主图槽 + 主文 + 次文 + 元信息槽 + 动作槽 | 新抽取。`card` 与 `table` 不再是两套渲染器，而是**同一 `RowUnit` 的两种密度**（`dense` / `comfortable`）。内置 `tg-group-row` 就是 `dense` 形态的现成样例（275×31，整行可点） |
| **P4** | `ActionSlot` | 动作位：行内 ≤2 个主操作 + 溢出菜单 | 依赖 H1/H2；溢出菜单是「行内多写操作」的唯一出口（队列 up/down/top/cancel） |
| **P5** | `StateSlot` | **四态互斥**：加载 / 空 / 错 / 无权限（+ H3 后的第五态「待登录」） | 新抽取，取代现有 `plugin-loading` / `plugin-card-empty` / `plugin-error` 三处各自为政 |
| **P6** | `Thumb` | 统一缩略图，含失败回退 | **直接复用 BUG-1243 的 `CoverImage`**——插件卡片封面现在是裸 `<img>`（`TemplateRenderer.tsx:914-920`），失败即裸露破图，与 BUG-1243 已修的内置域不一致 |
| **P7** | `FieldRenderer` | 列类型唯一实现（`badge/progress/bytes/number/date/code/link/markdown`） | 把 `renderCell` 从 `TableLayout` 私有上移为共用；`CardLayout` 删掉 `String(row[c.key])`（L2 的根治点） |

**判据性结论**：L1/L2/L3/L4/L6 全部是「插件页自绘了第二套东西」的后果。
只要 P3/P5/P6/P7 落地，这五条**同时消失**，不需要逐条打补丁 —— 这是本次评估最重要的一条：
**换图器式的「这个好了那个坏」不能在布局上重演，所以不做单点修复，做原语替换。**

### 7.4 与 H1–H5 的依赖顺序（布局不能先做）

| 布局原语 | 依赖 | 不先做会怎样 |
|---|---|---|
| P1 返回/面包屑 | **H5 返回栈** | 没有栈就没有返回目标，返回按钮点了只能回 `main`，等于假的 |
| P4 动作位溢出菜单 | **H1 mutate / H2 queue** | 没有写 intent，动作位永远只有 1 个按钮，溢出菜单是空壳 |
| P5 第五态「待登录」 | **H3 session 字段** | 登录态无处安放，只能塞进 form 提交一次 |
| P2 列表实时刷新 | **H4 事件推送** | 仍靠 1s 轮询，密度越高越打 daemon |

⇒ **顺序裁定**：L0（零 intent 依赖，可独立先做）→ H5 → L1 → H1/H2 → L2 → H3 → L3。
先做 L2/L3 会做出「漂亮但按钮点不动」的空壳，这是必须避免的返工。

### 7.5 分阶段（L 系列，与 §五 的 P 系列对齐）

**L0 — 零 intent 依赖，可独立交付（消除「不可用」的观感与规则违规）**

1. `P7`：`renderCell` 上移，`CardLayout` 改用；`pinned` 这类布尔列必须走 `badge` 而非原文。
2. `P6`：`plugin-card-cover` 换成 `CoverImage`（失败占位 + `src` 变化复位）。
3. `P5` 最小版：`plugin-loading` 与 `plugin-card-empty` **互斥**（有 loading 就不出空态）；`plugin-page-status` 在 0 条且加载中时不渲染。
4. `L1`：`CardLayout` 仅在存在 `type:image` 列时渲染封面区；无图时整卡高度按内容取，不再铺 220px。
5. `L3`：卡片元信息从 10px 提到 12px（`style.md` §正文/次要说明分配），卡片主操作从 `xs`(28px) 提到 `sm`(32px)。
6. 判据：见 7.6 的 C1–C4、C7；反向证伪逐条必红。

**L1 — 依赖 H5**

7. `P1`：`plugin-page-back` + 面包屑（`来源页 › 当前上下文`）。
8. `pages[]` 增加 `kind: "drill" | "main" | "config"`，`kind==='drill'` 的不进一级 `TabRow`。
9. 判据：C5、C6。

**L2 — 依赖 H1/H2**

10. `P4`：行内 ≤2 主操作 + 溢出菜单；`mutate` 动作带 `confirm` 时走 `dialog.md` 的确认弹窗。
11. 判据：同一行能完成「上移 / 置顶 / 取消」三个写操作且按钮数 ≤2。

**L3 — 依赖 H3**

12. `P5` 第五态：未登录时整页替换为登录卡（二维码/验证码），就绪后回到原页并保留 drill 上下文。
13. 判据：登录前后同一 `chatId` 的消息列表条数一致（上下文未被清空）。

### 7.6 判据与反向证伪（每条都可量化断言）

| # | 判据 | 断言方式 | 反向证伪（必须红） |
|---|---|---|---|
| **C1** | 无 `type:image` 列时不得渲染封面区 | 真栈：tg-ref 浏览页 `plugin-card` 高度 < 120px，且卡内无 `plugin-card-cover` | 把封面区改回无条件渲染 ⇒ FAIL |
| **C2** | `CardLayout` 不得直出原始值 | 静态：`CardLayout` 内不存在 `String(row[` 且不调用 `renderCell` | 恢复 `String(row[c.key])` ⇒ FAIL |
| **C3** | card 元信息 ≥12px、卡片主操作 ≥32px | 真栈量 `plugin-card-meta-*` 计算字号与 `plugin-action-*` 高度 | 改回 10px / 28px ⇒ FAIL |
| **C4** | `plugin-loading` 与 `plugin-card-empty` 不得同时存在 | 真栈：DOM 查询两者同时命中即 FAIL | 去掉 loading 守卫 ⇒ FAIL |
| **C5** | `kind:'drill'` 的页不进一级页签 | 真栈：tg-ref 页 `plugin-page-tab-*` 只有 `main`（+`config` 若有） | 恢复「全部页签」⇒ FAIL |
| **C6** | 二级页必须有返回且能回到来源页 | 真栈：drill 后存在 `plugin-page-back`，点击后回到 `main` 且列表仍加载完成 | 删返回 ⇒ FAIL |
| **C7** | 空态按原因分叉且带恢复动作 | 静态：空态分支覆盖「服务未运行 / 未配置 / 真空」三路；真栈：服务停掉时出现启动/重试入口 | 合并成一句「暂无数据」⇒ FAIL |
| **C8** | 插件卡片封面失败有统一占位 | 真栈：把 `plugin-card-cover` 的 `src` 改成必然 404，必须出现 `cover-image-fallback` | 退回裸 `<img>` ⇒ FAIL |

> C1–C4、C7、C8 属 L0，可在不碰 H1–H5 的前提下先绿；C5/C6 归 L1。

### 7.7 不做项（避免走反方向）

- **不做**：给插件页单独设计一套「插件风格」的卡片/状态位。第二套视觉就是 L1–L6 的成因本身。
- **不做**：把内置 TG 面板也改成 `TemplateRenderer` 渲染。内置面板的交互密度（整行可点、行内 31px、无按钮）是原生组件的优势，硬迁会把「能用」做成「难用」（与 §六 一致）。
- **不做**：在插件模板里开放任意 CSS / 自定义组件。一旦开放，`git diff = 0` 的验收指标立即失效，且视觉必然再分叉。
- **风险**：`RowUnit` 抽取会动到媒体库与下载域现有行组件。缓解：先只在插件页以 `dense` 形态接入，内置域保持现有组件不动，验证通过后再统一。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话/时机 |
|---|---|---|---|
| `M1` | 两对象定性：内置=35 端点+原生面板；tg-ref=8 端点+声明式 3 页 | 本文 §一、§二 | 2026-12-03 实测 `tg.ts` 与 `tg-ref/server.js` |
| `M2` | 声明式 intent 只有 drill/ingest/preview，写操作无出口 | 本文 §三 | 2026-12-03 读 `TemplateRenderer.tsx` |
| `M3` | 硬阻塞是 H1 mutate 与 H2 queue，不是端点数量 | 本文 §四 | 2026-12-03 评估结论 |
| `M4` | 不整体改写成声明式；登录/队列保留原生交互密度 | 本文 §六 | 2026-12-03 评估结论（用户要求 100% 功能度，非 100% 实现形态） |
| `M5` | **界面布局必须共通化；现状「完全不可用」是 L1–L6 六个结构性成因，不是审美分歧** | 本文 §七（7.1–7.7） | 用户原话「1245 还有一点就是界面布局，如果做到可以符合当前 Telegram 插件化的界面布局共通化需要深度评估设计。现在的插件化实现页面完全是不可用的。」（2026-12-03） |
| `M6` | **不做单点修复，做原语替换**：把内置域已有的行/状态/缩略图/列类型下沉为 P1–P7，插件页只组合 | 本文 §7.3 | 2026-12-03 评估结论。理由：L1/L2/L3/L4/L6 是同一个病（插件页自绘第二套），逐条打补丁必然重演「这个好了那个坏」 |
| `M7` | **布局不能先做**：顺序 = L0（零 intent 依赖）→ H5 → L1 → H1/H2 → L2 → H3 → L3 | 本文 §7.4 | 2026-12-03 评估结论。先做 L2/L3 会产出「漂亮但按钮点不动」的空壳 |
| `M8` | 顺带发现：daemon `/api/config` 的插件 `running` 字段与真实进程状态不一致（tg-ref 报 `running:false`，19831 `/health` 已 `available:true`） | 本文 §7.2 L6；待建缺陷档 | 2026-12-03 真栈实测。影响：空态判据不可信，`L6` 的「服务未运行」分支必须走真实健康探测而非注册表字段 |
