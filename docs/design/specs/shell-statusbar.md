---
status: implemented
topic: ux
module: shell
date: 2026-11-09
decided-by: 用户（2026-11-09 授权全量整理；裁定「每行代码都要有标准可查」）
decided-at: 2026-11-09
landed-in: tauri-shell/src/shell/MainLayout.tsx（footer data-testid=statusbar）
superseded-by: —
scope: 全局状态栏（底栏，footer）
enforced-by: 本规格为代码前置文档；改动底栏任何渲染/接口/频率前先改此处
ref: docs/standards/module-spec.md（模板）；docs/standards/data-refresh.md（刷新模型）；docs/standards/buttons.md（按钮标准）
---

# 模块设计规格：全局状态栏（底栏）

> 本文件是底栏的**代码前置文档**，依 `docs/standards/module-spec.md` 模板填写。
> 底栏 = `MainLayout.tsx` 根部的 `<footer data-testid="statusbar">`（BUG-794 裁定：
> 状态监控**只**在此处，顶栏 `ContextBar` 只放按钮/标题/输入框，禁止第二份读数）。
> 顶栏状态监控文件 `ContextBarStatus.tsx` 已于 BUG-794 标 DEPRECATED，仅留作历史证据锚点。

---

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 全局状态栏（底栏 / status bar） |
| 入口组件 | `tauri-shell/src/shell/MainLayout.tsx`（`<footer data-testid="statusbar">`） |
| 关联文件 | `shell/MainLayout.tsx`、`shell/LibraryReadout.tsx`、`shell/EngineStatusPopover.tsx`、`shell/IngestPopover.tsx`、`shell/StatusBarDebug.tsx`、`store/connState.ts`、`store/libraryReadout.ts`、`store/selectors.ts`、`domains/download/useIngestGroups.ts`、`components/MediaLibraryPanel.tsx` |
| 状态 | `implemented`（落地证据见各 § 引用） |
| 关联 BUG / 决策档 | BUG-083 / BUG-087 / BUG-164 / BUG-169 / BUG-134 / BUG-400 / BUG-508 / BUG-682 / BUG-701 / BUG-794 / BUG-842；`data-refresh.md` |

---

## 1. 模块定位与边界

- **职责**：呈现**全局、低频、跨视图**的运行状态读数（连接、速度、库占用、入库入口、调试入口、聚合进度），是用户「现在整体什么状态」的唯一常驻出口。
- **不做什么**：
  - 不在顶栏 `ContextBar` 再渲染任何状态读数（BUG-794；`ContextBarStatus.tsx` 已 DEPRECATED）。
  - 不在面板内再造第二条底栏（BUG-400：库占用读数走全局底栏，不进 `MediaLibraryPanel` 内部）。
  - 入库入口**不带任何状态数字**（BUG-682：三档是模块内部队列档，印在每页可见的底栏 = 把模块状态冒充全局状态）。
- **单一真源**：
  - 连接态：`store/connState.ts`（`useConnState` 唯一渲染点，MainLayout:648）。
  - 速度文案：`store/selectors.ts` 的 `selectActiveSpeedLabel`（MainLayout:67，BUG-134 与全局同源，不再 `active.reduce` 自算一套）。
  - 库占用：`store/libraryReadout.ts`（生产者 `MediaLibraryPanel`，渲染者 `LibraryReadout`）。
  - 入库计数：`domains/download/useIngestGroups.ts`（与侧栏徽标、下载树档三处同源，BUG-082）。
- **分层归属**：渲染在 `shell/`（呈现层），数据由 `store/` 与 `domains/` 聚合后单向流入。

---

## 2. 状态显示清单（界面上出现的所有状态 / 读数）

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态 |
|---|---|---|---|---|---|
| 1 | 连接态点 + 文案 | 引擎链路三态 | `useConnState()`（connState.ts:48）→ `CONN_DOT`/`CONN_LABEL` | 恒显（右下角，唯一指示） | 三态之一必显示，无 null |
| 2 | 聚合速度 | 下载中任务的聚合速度 | `selectActiveSpeedLabel`（selectors.ts:50） | `hasActiveSpeed` 为真才显示（selectors.ts:43） | 无活动即不渲染该 span |
| 3 | 状态串 `main.status` | 活动/暂停/完成/失败 四数 | i18n `main.status`（zh-CN.json:397）+ `downloadingCount`/`overview` 等 | 恒显（占位符缺则静默空串，假绿） | 占位符缺失不报错，数静默消失 |
| 4 | 库占用 / 登记读数 | 磁盘真值或登记值 | `LibraryReadout`（libraryReadout.ts:15-22） | 固定槽位恒渲染（TB-2 / 2026-12-21） | `stats===null` ⇒ 槽位仍在、值显示 `—`（取不到≠没有，不呈现死读数也不让槽位消失） |
| 5 | 入库流水线入口 | 入口按钮（无数字） | `TgCacheEntry`（MainLayout:628） | 恒显（常驻按钮） | 不带数字（BUG-682） |
| 6 | 调试面板入口 | 接口/错误追踪可见 | `StatusBarDebug`（MainLayout:630） | 恒显 | — |
| 7 | 全局聚合进度条 | 完成 N/M（按任务数） | `doneTasks/totalTasks`（MainLayout:280-282） | `hasProgressTasks`（列表有任一任务）才显示 | 无任务 ⇒ 隐藏整条（MainLayout:566） |
| 8 | 引擎状态浮层 | 点击连接点展开：所有插件 + daemon 三档状态 | `EngineStatusPopover`（MainLayout:681） | 点击 `statusbar-conn` 切换 | 非模态（BUG-701） |
| 9 | 入库浮层 | 点击入口展开：入库任务明细 | `IngestPopover`（MainLayout:667） | 点击入口切换 | 非模态（BUG-701） |

`## 3` 状态串占位符契约：`main.status` = `"{active} 个下载中 · {paused} 个已暂停 · {completed} 个已完成 · {failed} 个失败"`（zh-CN.json:397）。
注意：此处的 `active` 是 **i18n 模板占位符**，与 `<Sidebar counts>` 的 `downloading` **不同源**——同名纯属巧合（MainLayout:596-603 注释）；改任一侧须同步双语模板，否则数静默消失（tsc 仍绿，假绿）。

---

## 3. 渲染规范

- **容器与布局**：`<footer data-testid="statusbar">` 恒为 `h-8 shrink-0`、`overflow-hidden`、字号 `text-[11px]`、字色 `text-muted`（MainLayout:576-578）。内部 `flex justify-between`：
  - 左组（MainLayout:594）：状态串 span（`truncate whitespace-nowrap`）+ `LibraryReadout`。
  - 右组（MainLayout:621）：`TgCacheEntry` + `StatusBarDebug` + `statusbar-conn` 按钮（`shrink-0`）。
- **定高单行约束**（BUG-508，MainLayout:580-593）：任何子元素**不许换行**。根因是这一栏从未约束换行，三个可变长读数在窄窗把行撑到 ~33px 顶出边框。结构性约束：栏 `overflow-hidden` + 左组 `min-w-0` + 文本 `whitespace-nowrap`，超出截断（900px 最小窗宽下三组读数仍完整）。
- **视觉密度 / token**：字号 11px、字色 `text-muted`；连接点 `h-1.5 w-1.5 rounded-full`（connState.ts:17-21：`bg-success`/`bg-warning`/`bg-muted` 三态同色）；速度 `font-mono text-accent`。按钮 hover `bg-surface-2`（MainLayout:647）。
- **交互**：`statusbar-conn` 是 `<button>`，`onClick` 切换 `engineOpen`，带 `aria-expanded` / `aria-controls="engine-status-popover"`（MainLayout:641-650）。浮层为**非模态**（BUG-701：状态类浮层不允许模态弹窗）。
- **交叉引用**：按钮视觉守 `buttons.md`（全局刷新按钮同理 BUG-525/541）；整体形态守 `page-structure-standard.md`（底栏属页面级固定区，不随视图跳动）。

---

## 4. 数据来源与接口

### 4.1 连接态
- **来源**：SSE 合并后的 store 字段 `connected` / `daemon.alive`（selectors `selectConnected` / `selectDaemonAlive`，connState.ts:2）。
- **判定纯函数**：`resolveConnState(connected, daemonAlive)`（connState.ts:36-42）：`!daemonAlive → offline`；`daemonAlive && !connected → degraded`；`connected → live`。
- **客户端入口**：`useConnState()`（connState.ts:48）。无独立 REST 端点——连接态由 SSE 通道本身保活推导。
- **渲染字段**：`CONN_DOT[state]`（配色）、`CONN_LABEL[state]`（i18n key：`ctx.connected`/`ctx.degraded`/`ctx.disconnected`，connState.ts:24-28）。

### 4.2 聚合速度
- **来源**：store `downloads`（SSE 逐行合并）经 `selectActiveSpeedLabel`（selectors.ts:50）算出**文案**而非字节数（速度抖动但文案未变时不重渲染，selectors.ts:7 注释）。
- **显示门控**：`selectHasActiveSpeed`（selectors.ts:43）为真才渲染速度 span。
- **客户端入口**：`useStore(selectActiveSpeedLabel)` / `useStore(selectHasActiveSpeed)`（MainLayout:67-68）。无独立端点。

### 4.3 库占用 / 登记读数
- **端点**：`GET`（经 `getLibraryStats()`，由 `MediaLibraryPanel.loadMeta` 调用，`MediaLibraryPanel.tsx:716`）。
- **客户端入口**：`getLibraryStats()`（src/api，经 `fetchCache` 缓存：`cached(cacheKey.libraryStats(), () => getLibraryStats())`，MediaLibraryPanel.tsx:716）。
- **生产者 / 渲染者分离**：`MediaLibraryPanel` 计算 `stats`（`MediaLibraryPanel.tsx:720`）写入 `libraryReadout` store（`useLibraryReadout.getState().setStats(...)`，`MediaLibraryPanel.tsx:615`）；渲染在 `LibraryReadout.tsx`（订阅同一 store，MainLayout 不订阅）。
- **响应字段**（逐字段，libraryReadout.ts:15-22）：

  | 字段 | 类型 | 含义 | 缺失语义 |
  |---|---|---|---|
  | `diskBytes` | `number \| null` | 磁盘真值（清缓存后下降） | `null` ⇒ 回退 `totalSize` 并改口径说明，不显示 0、不假装是磁盘占用（BUG-133） |
  | `totalSize` | `number \| null` | 登记值 SUM(size)，源头大小 | `null` ⇒ 显示 `—` |
  | `truncated` | `boolean` | 磁盘真值是否被后端截断 | 真 ⇒ 追加 `media.readout.truncated` 文案 |

- **失败语义**：`loadMeta` catch 只 `noteLibraryError`（last-known 保留，不清 stats，MediaLibraryPanel.tsx:727-729），符合 `data-refresh.md` §0.8「取不到≠没有」。
- **刷新**：进入文件域单次拉（`loadMeta`）+ 标签写操作后 `invalidateCache(cacheKey.libraryStats())` 失效重取（MediaLibraryPanel.tsx:747-749）。不在文件域时不拉。

### 4.4 入库计数 / 入口
- **轮询源（唯一）**：`useIngestGroups(view==='download' \|\| (view==='tg' && !cacheManagerOpen) \|\| cacheManagerOpen)`（MainLayout:210-219）。
- **端点**：`GET /api/activity`（`scope=all`，useIngestGroups.ts:19）→ 聚合 `overview`（active/stalled/cancelled/done）。面板打开时由 `IngestPopover` 独家拉 `GET /api/tg/cache/tasks/all`（tg.ts:846），本链让位（BUG-349/BUG-510）。
- **门控**：在场视图才轮（「不在其位不谋其政」，useIngestGroups.ts:58）；TG 域算在场（入口在 TG 域显示计数，MainLayout:192-195 注释）。
- **客户端入口**：`useIngestGroups`（domains/download/useIngestGroups.ts）；`/api/activity` 定义为 `daemon.ts:722`，`/api/tg/cache/tasks/all` 为 `tg.ts:846`。
- **同源纪律**：状态栏 `main.status` 的 `active/paused/completed/failed` 由 `downloadingCount + overview.*` 合成（MainLayout:607-610），与侧栏徽标、下载树档共用 `countEngineBucket` / `overview`（BUG-082 三处同源）。

### 4.5 全局聚合进度条
- **数据**：store `downloads` 的 `doneTasks/totalTasks`（按任务数量，非字节；BUG-004），`globalProgress = round(done/total*100)`（MainLayout:280-282）。
- **无独立端点**：复用 §4.2 的 downloads 流。

---

## 5. 更新频率与刷新模型

- **通道**：以 **SSE（B 通道）为主**，轮询仅兜底（守 `data-refresh.md` §0）。
  - 连接态、速度、下载行、入库 `overview`：经 SSE 事件（activity 差分载荷）到达，store 单点合并（data-refresh.md §4.1–§4.2）。
  - 库占用：进入文件域**单次拉 A** + 失效重取（§4.3），无定时轮询。
- **节奏**：
  - 服务端节拍唯一：`activity_watch` 2s（data-refresh.md §0.5）。
  - 轮询仅当 SSE 断连：`refresh()` 退避 5→10→20→40→60s 封顶，成功即复位（MainLayout:105-129，BUG-282）。
  - 入库在场轮询：3s 上限（useIngestGroups.ts:58 注释），面板开时让位给 `/api/tg/cache/tasks/all`。
- **门控条件**：按视图在场门控（不在场只积累不渲染，消费方回场内读 store）；面板开时专业面独家拉（§4.4）。
- **同源 / 单一轮询源**：入库计数只来自 `useIngestGroups` 一处（MainLayout:210），禁止面板再拉一份造成「徽标数≠列表数」（BUG-082/BUG-349）。
- **性能判据**（引用 data-refresh.md §9）：空闲 30s HTTP 请求 = 0（SSE 长连接不计）；活动期 `/api/downloads`（`scope=all`）≤ 进入 1 次 + §0.3 三例外；断连重连后恰 1 次全量对齐后回零请求。

---

## 6. 状态语义与判据

- **连接三态判定**：`resolveConnState`（connState.ts:36-42）纯函数；`degraded` = daemon 在但 SSE 断（仍在跑 5s 兜底轮询）。
- **同态同色 / 同义词源**：`CONN_DOT` / `CONN_LABEL` 集中一处（connState.ts:17-28），禁止散写硬编码颜色或文案（曾三处各写各的导致同屏矛盾，connState.ts:4-11 注释）。
- **口径回退**：库占用 `diskBytes===null` ⇒ 回退 `totalSize` 并 `media.readout.registeredNote` 改口径说明（LibraryReadout.tsx:28-31，`libraryReadout.ts` 注释）；`truncated` 真 ⇒ 追加文案。归零显示 `0 B`（「真的没有字节」是事实，非缺读数）。

---

## 7. 验收判据

- **可核验探针**：
  - `data-testid="statusbar"`（MainLayout:578）—— 底栏唯一根。
  - `data-testid="statusbar-conn"`、`data-conn-state={live|degraded|offline}`（MainLayout:648-649）—— 连接态唯一渲染点。
  - `data-testid="files-status-bar"`（LibraryReadout.tsx:34）、`data-testid="page-secondary-info"`（LibraryReadout.tsx:37）。
  - `data-testid="context-bar"`（顶栏）—— 验证顶栏**无**状态读数（BUG-794）。
- **反向证伪（必须 FAIL+exit1）**：
  - 底栏换行撑高：`verify/verify_bug451_ctxbar_no_overlap.cjs` 同类断言底栏单行不溢出（BUG-508）。
  - 顶栏残留状态读数：顶栏不应存在第二个 `statusbar`/速度/连接读数（ContextBarStatus.tsx 已 DEPRECATED 不导出）。
  - SSE 断连后请求风暴：断连退避上限 60s，不得每 5s 恒发（MainLayout:122，BUG-282）。
  - 连接态两侧矛盾：全应用只有 `statusbar-conn` 一处连接指示（connState.ts:4-11）。
- **门禁归属**：UI 浮层关闭契约 `scripts/verify_dialog_dismiss.py`（非模态浮层不得点框外关闭，BUG-701）；网络面断言落 `tauri-shell/verify/` 与 `data-refresh.md` §9。

---

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-09 | 依 `module-spec.md` 初版规格，把散落于代码注释 / BUG 档的底栏五问（显示/渲染/接口/字段/频率）归并为正向规格 | 本文件 |

## 9. 图片生成 / ffmpeg 明细不常驻底栏（BUG-1302 / M16）

- 用户 2026-12-08 16:28 问「底栏需要针对ffmpeg进行监听吗? 我想把图片生成转码放在后台任务列表里面」⇒ 底栏不新增 ffmpeg 逐进程监听，不把 11px 单行改成多行状态墙。
- 图片生成任务有条目、阶段、取消与原因原文，落转码插件页「媒体图片」任务列表；底栏只保留既有全局聚合语义（连接态 / 下载计数 / 聚合进度）。
- 判据：底栏不得出现 `ffmpeg` 进程明细或图片任务逐条文本；反向把逐条任务塞进底栏必须 FAIL + exit1。

## 讨论节点台账

| 节点 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M16` | 2026-12-08 16:28「底栏需要针对ffmpeg进行监听吗? 我想把图片生成转码放在后台任务列表里面」 | 底栏不监听 ffmpeg 明细，图片生成进任务列表 | 本文 §9；`specs/feature-preview-frames.md §4.13`；`decisions/media-preview-quality-and-background-jobs-2026-12-08.md` |
