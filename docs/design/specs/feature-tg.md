---
status: decided
topic: tg
module: engine+shell
date: 2026-11-13
decided-by: 用户（2026-11-13「核心规则，播放应该是干净的……进入后应该最多获取当前这组数据视频的播放内容」；同日「你继续修复」授权落地）
decided-at: 2026-11-13
landed-in: tauri-shell/src/domains/tg/playbackSequence.ts（序列判据纯函数真源）、tauri-shell/src/components/TgPanel.tsx（openPlayable / toViewerItems）、tauri-shell/src/types.ts（ViewerItem.delivery）
superseded-by: —
scope: TG 内容流进入全局播放器的序列边界与投递形态声明（BUG-950 / BUG-951）
enforced-by: 改 TG 播放序列构造或 ViewerItem 构造前先对齐本文件 §6 / §7；与 docs/standards/ui-entries.md 的 viewer-sequence 判据同真源
ref: AGENTS.md §5–§8；docs/standards/module-spec.md；docs/standards/ui-entries.md:145-147,189-190；git-bug BUG-950 / BUG-951
---

# TG 来源域 · 播放序列与投递声明（模块规格）

> 本规格只覆盖「TG 浏览面 → 全局播放器」这一段链路，不复制 TG 查询、入库、账号管理等
> 其它行为。用户 2026-11-13 裁定：**播放页是只读播放面，不得把整份频道 feed 当播放序列**。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | TG 内容流播放序列 |
| 入口组件 | `tauri-shell/src/components/TgPanel.tsx` |
| 关联文件 | `domains/tg/playbackSequence.ts`（纯逻辑真源）、`TgPanel.tsx`、`MediaViewer.tsx`、`types.ts`、`api/tg.ts`、`download-engine/crates/orig-media/src/routes.rs` |
| 关联 BUG / 决策档 | BUG-950（序列边界）、BUG-951（在线流首帧）、BUG-137（已撤销的跨相邻单元连播）、BUG-434（不填库域 streamSrc） |

## 1. 模块定位与边界

- **职责**：把「用户点开的那**一组** TG 数据」归一化成 `ViewerItem[]`，交给全局播放器；为该条目声明投递形态（`local` / `online`）。
- **不做什么**：不定义播放页怎么画右栏（`MediaViewer.tsx` 的 `items` 单一真源）；不拉整份频道 feed 当选集列表；不拼 `/api/media/items/<tgMsgId>/stream`（BUG-434 已证死链）。
- **单一真源**：播放序列 = `playbackSequence(item)`，其边界由 `groupAlbums(feed)` 按 `(chatId, groupId)` 切出的**当前相册单元**给出；`items` 由 `openPlayable` 一次性交给 `store.openViewer`。
- **分层归属**：`components/TgPanel.tsx`（序列构造）+ `types.ts`（契约）+ `api/tg.ts`（URL 构造）。

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | 播放页右栏「选集」条目数 | 本次打开的播放序列长度 | `MediaViewer.items`（= `playbackSequence` 结果） | 播放页且无剧集归属 | 序列为空 ⇒ 不打开播放器 |
| 2 | 播放器顶部 `当前/总数` | 点击项在序列中的位置 | `openViewer.index` | 同上 | 点击项不在序列 ⇒ 回退调用方兜底列表，不拿 0 顶替（BUG-231） |
| 3 | 底栏「在线流 · 无本地文件」 | 该条目是远程 MTProto 直投 | `PlaybackStatusBar.tsx` / `ViewerItem.delivery` | 无本地落盘路径 | `delivery` 缺失 ⇒ 按 `local` 处理，不许猜 URL |
| 4 | 停载 / 等待态文案 | 解码判定结果，见 `specs/feature-playback.md` | `VideoPlayer.tsx` | 见播放域规格 §6 | 不得点名 HEVC（BUG-951） |

## 3. 渲染规范

- **容器与布局**：右栏固定版式，`viewer-sequence` 与有剧集时的 `EpisodeList` 共用同一槽位（`ui-entries.md:189`）；不因无 `seriesId` 整栏消失（BUG-835）。
- **视觉密度**：沿用播放页既有 token，本规格不新增样式。
- **交互**：`viewer-sequence-item` 点击只调 `onIndex`，不改任何字节（`ui-entries.md:190`）。
- **交叉引用**：`docs/standards/ui-entries.md:145-147`（`tg-thumb` / `bubble-open` / `bubble-open-system` 的面边界）、`:189-190`（序列槽位）。

## 4. 数据来源与接口

### 4.1 当前组边界

- **端点**：无（纯前端投影）。输入 = `feed: FeedItem[]`（当前频道已加载的消息流，旧→新）。
- **客户端入口**：`groupAlbums(feed)`（`TgPanel.tsx:399-419`），按 `it.groupId != null ? ${it.chatId}:${it.groupId} : null` 聚合；无 `groupId` 的消息各自成单元。
- **输出字段**：`FeedItem[][]`（`albumUnits`）。已在气泡渲染（`:4133`）与入库（`:2362` / `:2547`）使用，本规格把它接入播放序列。
- **失败语义**：`feed` 为空 ⇒ `albumUnits=[]` ⇒ 序列为空，不打开播放器。

### 4.2 播放序列

- **客户端入口**：`createPlaybackSequence(albumUnits)` 返回查询器（替代原 `sameKindSeq`）；
  纯逻辑真源在 `domains/tg/playbackSequence.ts`，`TgPanel` 只消费，不内联第二份判定。
- **判据**：`unit = unitByKey.get(item.key) ?? [item]`；`return unit.filter(u => isSameKind(u, item))`。
  - `isPlayable` 先排除 `file` / `text`；`isSameKind` 保证 video/audio 一组、photo 一组（BUG-150）。
  - **不跨单元**：`albumUnits` 的边界就是播放序列边界，序列里不得出现其它相册 / 单发的内容。
- **索引**：`idx = seq.findIndex(u => u.key === item.key)`；`idx < 0` 时回退 `fallback` + `fallbackIndex`。

### 4.3 `ViewerItem` 契约（`types.ts:705+`）

| 字段 | 类型 | 含义 | 缺失语义 |
|---|---|---|---|
| `src` | `string` | 首选媒体地址 | 必填 |
| `fallbackSrc` | `string?` | 本地缺失时回退在线流 | 无 ⇒ 不降级 |
| `streamSrc` | `string?` | 服务端转码流，**仅媒体库填** | TG 恒不填（BUG-434） |
| `delivery` | `'local' \| 'online'` | 本条**首选源**的投递形态 | 缺省 = `local`；TG 未缓存条目必须显式填 `online` |
| `fallbackDelivery` | `'local' \| 'online'?` | `fallbackSrc` 那条降级源的投递形态 | 缺省 = 沿用 `delivery`；TG 已缓存条目必须填 `online`（降级地址是 TG 在线流） |

- **投递 URL**：`tgFileUrl(chatId, messageId)` → `/api/tg/file/<chat>/<msg>`（MTProto 边拉边投，
  `orig-media/src/routes.rs::media_file` → `media_stream_response` → `throttle_remote_body`，按
  `delivery_bps` 限速）；`tgLocalFileUrl` → `/api/tg/local/<chat>/<msg>`（已落盘静态文件）。
- **失败语义**：在线首字节慢 ≠ 无字节 ≠ 编码不支持（`data-refresh.md §0.8` 同型约束）。

## 5. 更新频率与刷新模型

- **通道**：`feed` 由既有列表加载 / `loadOlder` 驱动；播放序列在**打开播放器的那一刻**按当时 `albumUnits` 快照计算，不订阅后续 feed 追加。
- **节奏**：无轮询；序列不随滚动持续增长 —— 这是 BUG-950 的可反驳判据（旧实现：同一视频在不同滚动位置打开，右栏条数不同）。
- **门控条件**：只在浏览面（feed 气泡 / 相册）注入播放入口；入库面零播放入口（`ui-entries.md:145-146`，BUG-768 复评）。
- **同源纪律**：`openPlayable` 是三个入口（气泡预览 `:2510`、相册预览 `:2560`、`album-open`）的唯一汇合点，禁止任一入口绕过它自己构造序列。

### 5.1 面板数据流与监控信息分层（BUG-1251，2026-12-03）

- **四步边界**：打开/显示只读本地快照（`dialog_cache`、`media_message`、`sync_cursor` 派生），更新只有一个宿主入口
  `domains/tg/tgUpdate.ts::updateTgDataOnce()`，注入由 orig-tg `sync_once` 单飞 + `upsert_message` 幂等完成。
  打开面板调用的 `loadOpenSnapshot()` 只发只读请求，不在其中触发同步。
- **只读去重**：`api/tgReadDedup.ts` 按参数折叠同键并发请求，Promise settle 即清除；用户主动刷新仍走真实请求，禁止永久缓存。
- **规则分层（M9 已推翻，见 §5.3）**：~~活动列表只显示 `newHits>0`；历史显示全部规则并显示三态（监听中/有更新/已停止）；`doneAt` 只表示停止监听控制态，不再参与显示过滤。~~ 旧口径把「无更新」从显示状态变成实体不可见，已被用户 2026-12-03 21:48 裁定作废。
- **未读徽标**：`newCount` 仍是 `message_id > last_read_message_id` 的派生值；显示封顶 `9999+`，`data-count` 保留真值。
- **暂停监控**：`monitored_channel.paused` 是唯一控制态；暂停保留订阅关系/消息/游标，同步与回溯两腿都跳过该频道，恢复后从原游标续跑。
- **验收**：`tauri-shell/verify/verify_bug1251_tg_data_flow.cjs`（静态 + 反向证伪 + 真栈 CDP），裁定真源 `docs/design/decisions/tg-data-flow-and-monitor-assessment-2026-12-03.md`。

### 5.2 修正归属恒定入口（BUG-1109 → BUG-1258 → BUG-1263 → BUG-1267 终局，2026-12-04）

- **用户裁定（BUG-1263 / BUG-1267）**：「它属于谁，绑定谁？谁必定需要显示？不因外因转变。同一模板不存在任何 2 种显示结果。」修正归属属于 TG 域，绑定 TG 消息 ref / 组，是 TG 卡片共享模板的恒定动作；登记态、字节态、缓存任务、是否在剧中都不是显示条件。
- **唯一渲染出口（BUG-1267）**：所有 TG 面只能经 `TgCardSpec.tsx :: TgCardReingestButton` 渲染，位置固定在 `TgMediaCard.tsx :: TgCardRow` 的尾槽（与 `openInApp` 同槽）；`onReingest` 是模板必填 prop，类型层禁止任何面省略。展开详情动作区不再重复放第二颗，同一张卡任何时刻只有一颗「修正归属」。`testId` 只是各面验收锚点，不产生第二套外观/行为。
- **覆盖域**：A 面收集规则命中行（`tg-filter-reingest`，成员行 `tg-filter-member-reingest`）、B 面链接卡（`tg-link-reingest`）、C 面频道流单条气泡（`tg-bubble-reingest`）与相册气泡（`tg-album-reingest`）、查询命中展开卡（`tg-hit-reingest`）。album 取整组、单条取该消息；不得再由 `findMediaItemIdsByRefs` 的异步结果决定渲染。
- **写路径（同入口消化全状态）**：一次点击只弹一个目标剧集窗口（含季/起始集/逐行落位）。已登记成员按 `media_item.kind` 分流走 `moveItemToSlot` / `attachEpisodeImages`，只改归属/槽位、不写标题/contentType；未登记成员走同一目标剧集的入库补齐，按本轮 `landingRows` / `numbering` 落位。登记态只在写路径里读取，禁止反向决定入口显示。
- **D 面禁入（BUG-1262 仍有效）**：剧集详情来源行不是纠错面，不得渲染 `episode-source-reingest[-alt]` 或任何 TG 重归弹窗；`SeriesDetail.tsx` 不得导入 `../TgPanel` / `../TgFilterPanel`。
- **判据**：`verify_bug1263_reingest_invariant.cjs` 验规则行/链接卡恒定入口与写路径；`verify_bug1267_shared_template_reingest.cjs` 验共享模板恒定出口、五面覆盖、同卡唯一、媒体详情禁入与真栈搜索命中/频道流/相册/链接卡 presence。装回 by-refs 显示门槛、恢复第二按钮、把按钮挪回各面手写、把 TG 弹窗挂回详情必须 FAIL + exit 1。
- **M19 / 2026-12-05 用户裁定（BUG-1280 NG / BUG-1284）推翻「恒定显示」，改为按登记态排他**：「整组入库 修正归属 这两个不是排他的吗？现在又不排他了？什么原因，什么问题，什么逻辑？」恒定入口的**归属语义**（绑定 TG ref/组、同卡唯一、同写路径、D 面禁入）全部保留；被推翻的是「所有状态都显示修正归属」。新口径：
  - **未入库单元**：只有入库动作（`ingest` / `ingestGroup`），零修正归属；**已入库单元**：只有修正归属，零入库按钮。
  - **判据 = 登记态**（`media_item` 有 `source=tg AND ref=<chat>:<msg>`）。服务端 feed 扫描新增一条 `EXISTS` 投影 `registered`（零 N+1），与 `downloaded` 正交；前端禁止用 `downloaded` 推断，禁止异步 by-refs 查询显示（闪烁）。
  - **落点**：`TgMediaCard.tsx` 增 `showReingest`（默认 true），`TgHitUnit` 透传；频道流单条/相册按 `registered` 二选一；链接卡 preview 无登记态证据 ⇒ 按未入库处理（只显示入库）。
  - **反向证伪**：`verify_bug1284_card_actions.cjs` 五组牙齿——恢复服务消息弱化、展开退回兄弟节点、修正归属恒定、去掉 SQL 带出、相册退回字节态——全部判红。

### 5.3 收集规则状态不是清除（BUG-1257，2026-12-03 用户裁定）

- **用户裁定**（原话）：「收集规则历史 设计有严重问题，这是收集规则的收起，不是清除。当前设计所有见监听点无法查看=完全破坏无效。」「我说的是功能是状态…功能断层了懂不懂？」
- **M9 推翻 M2/M3**：`newHits===0` 与 `doneAt>0` 都是**状态**，不得作为实体从列表消失的条件。35 条规则真栈实测 `newHits>0` 为 **0 条**，旧口径会使活动列表 100% 空态 —— 这是「功能断层」的成因，不是「用户没有新内容」。
- **列表口径**：`shownRules` 显示全量规则（可按关键词检索、按状态排序），只在**异常态**显示文字状态：`有更新 N` / `已停止`。默认监听态是常识，不逐行复述、不加徽标、不加按钮；机器可读状态留在 `data-status`。`readFilterIds` 只保留点击后的视觉反馈（已读徽标），不得成为可见性判据。
- **状态到动作映射**：`newHits>0` → 有更新徽标；`doneAt>0` → 已停止徽标 + 重新监听；其余（默认监听）→ 仅 `data-status="listening"`，零文字状态、零按钮。停止监听是状态切换，不删除、不隐藏实体。
- **历史弹层**：历史行必须可点开进入该规则的命中工作台（`enterTransient('filter:<id>')`），不能只有「停止监听」一颗按钮；「收起」后仍可查看命中，这是状态而不是清除。
- **状态只表达一次（M10）**：同一条规则的状态只在**活动规则行**显示一次；历史弹层同屏展示同一批规则时**不得重复状态胶囊**，只保留标题 / 关键词与「停止监听」控制动作；`data-status` 作为机器可读状态保留。
- **默认态零文字（M11 / BUG-1273 二次 NG）**：用户 04:52 原话「收集规则 中的全部都是监听中的,这是常识需要你加一个按钮吗?」——M10 只删历史重复还不够，活动行也不得把默认监听态渲染成文字徽标。活动行只显示异常态 `有更新 N`；`newHits=0 && doneAt=0` 时只留 `data-status="listening"`，无徽标、无按钮。
- **两个列表是分区，不是同一份加徽标（M12 / BUG-1275 NG 复报）**：`doneAt>0` 的规则**移出**「收集规则」进入「收集规则历史」，因此活动列表里不存在「已停止」态，也不再需要 `tg-filter-done-badge`。「停止监听」由行内动作层 `✓` 表达，状态只表达一次。历史入口徽标 = 已停止规则数（与弹层内容同源同数）。M9 的「`newHits=0` 是状态不是实体、不得隐藏」继续有效——分区只看 `doneAt`。
- **反向证伪**：装回 `shownRules` 的 `newHits>0 || readFilterIds.has(id)` 过滤，或把历史行 onClick 去掉，或让活动行/历史行出现 `tg-filter-listening-badge` / 「监听中」文字，判据必须 FAIL + exit 1。
- **判据**：`tauri-shell/verify/verify_bug1257_filter_state_not_clear.cjs`（静态 + 牙齿 + 真栈 CDP）。

### 5.4 命中工作台「只看已入库」过滤（BUG-1280，2026-12-04 用户裁定）

> 立项原话（用户 2026-12-04 22:16）：「TG插件 筛选 需要添加过滤已入库,提供修正归属快速点击过滤的方案,而不是从几万条里面猜.」
> 本档只定义列表**可见性**维度，不改 §5.2 的修正归属恒定入口——那颗按钮绑定 TG ref/组，恒定显示，不因本开关的过滤态切换。

**判据口径（2026-12-05 用户 NG 裁定，状态唯一）**
- 「已入库」是**唯一状态**：`media_item` 表有 `source='tg'` + `ref='<chat>:<msg>'` 登记即为已入库；与「已下载 / 字节在盘（`downloaded`）」**正交**。
  - 现有 `tg-filter-only-missing`（M14）按字节态，本开关按登记态；两者**互斥排他**（M17 NG 裁定，推翻 M13 的「可叠加」）：点其中一个必须关掉另一个，禁止同时生效。
  - 单元语义（M18 覆盖旧口径）：相册取**组内全部成员都已登记**（`NOT EXISTS` 未登记成员）；单条取自身登记态。旧的「组内任一成员已登记」口径作废——它把未入库成员当成可修正项，破坏状态唯一性。
- 修正动作：逐条 / 逐组点 `tg-filter-reingest`（§5.2 唯一入口），本需求**不新增**批量勾选与「一次修到同一剧」。**只有已入库条目可修正**：单元内有未登记成员 ⇒ 入口点击即拒绝并提示「该组还有 N 条未入库，不能完整重归」，不进目标弹窗、不新建剧集、不补登记。BUG-1109 M16「部分登记只重归已登记成员」与 BUG-1263「未登记成员走同一目标补登记」口径一并作废——入库是独立路径（「入库选中」），修正归属不得代劳。

**M17 NG（2026-12-04 23:08）两处推翻，必须同时满足**
1. **开关互斥排他**：`onlyMissing` 与 `onlyRegistered` 不得同时为 true；切换一个显式清另一个。正交叠加口径作废。
2. **旧后端缺字段不得静默筛空**：后端若未返回 `registered` 字段（旧 TG sidecar 进程/旧二进制），前端**不得**把 undefined 当 false 全筛空——必须识别「字段缺失」并显式报错提示「后端版本过旧，需重启 TG 插件/更新 bin」，而不是显示一个空白列表让用户以为没有已入库条目。字段存在时才按 true/false 正常过滤。

**M18 NG（2026-12-05 00:28，用户原话「本质上是没有入库的视频也允许修正的错误逻辑……这是最简单的逻辑啊」）**
1. **状态唯一**：已入库 = 可修正；未入库 = 不可修正。禁止在修正路径里补登记、禁止为纯未登记单元预先 `createSeries`（实测现象：修正后留下没有入库视频的剧集条目）。
2. **单元全成员判据**：部分登记相册不再出现在「只看已入库」结果中（后端 SQL + 前端 `every` 同源）。

**实现落点**
- 后端 `Store::filter_messages` 增登记态参数，SQL 以 `media_item`（`source='tg' AND ref=<chat>:<msg>`）判定单元可见性；单元级 `EXISTS(有成员) AND NOT EXISTS(未登记成员)`，一条相关子查询、零 N+1；ref 格式与既有 `item_kinds_by_refs` 一致。
- `MonitorFilterHit` 增 `registered`（登记态）字段；`TgMonitorFilterHit` 同步。过滤参数与返回字段共用同一真源，前端不得二次推断。
- 前端 `TgFilterPanel.tsx` 标题栏加 `tg-filter-only-registered` 开关（与 `tg-filter-only-missing` 并排、`shrink-0` 定高动作行）——**禁止塞副条**（BUG-1227 NG：塞副条撑高布局）。
- 开关切换即重拉首屏（服务端过滤），再本地对 `visibleUnits` 幂等筛一次；`selected` / `submitted` / 翻页增量合并 / BUG-1191 新增差集三条既有路径不动。服务端已过滤时多数情况下 `data-hidden-registered=0`；M18 起本地 `every` 守门遇到「后端返回部分登记单元」也会筛掉，`data-hidden-registered>0` 属正确（隐藏计数必须可见），隐藏已选中单元不静默丢弃提交。
- 「计数同源」真源是 `Store::list_filters()` 的单次扫描聚合（BUG-1253 已删 `count_filter_hits`）：`hits` 服务端口径不因本开关改变；面板头部 `data-visible` / `data-total` 表达过滤后可见数 / 单元总数。

**反向证伪（必须 FAIL + exit 1）**
1. 把登记态判据换成 `downloaded`（字节态冒充当登记态）；
2. 把开关塞进副条或覆盖标题栏布局；
3. 开关隐藏已选中单元却不给计数提示（静默丢提交）；
4. 让 `tg-filter-reingest` 入口随登记态 / 开关态切换显示；
5. 把单元判据改回 `some()` / `EXISTS(任一登记)` ⇒ 部分登记相册重现于已入库筛选 ⇒ FAIL；
6. 对未登记成员执行补登记（`enqueueCacheTask`）或先 `createSeries` 再拒绝 ⇒ FAIL；
7. 后端过滤用逐条 by-ref N+1 而非一条相关子查询；
8. 前端用 `findMediaItemsByRefs` 二次推断登记态（与后端返回字段两套真源）；
9. 两开关可同时为 true（M17 互斥被推翻）；
10. 后端缺 `registered` 字段时前端静默筛空（应显式提示版本过旧）。

- **判据**：`tauri-shell/verify/verify_bug1280_registered_filter.cjs`（静态 + 反向证伪 + 真栈 CDP），登记 `tauri-shell/verify/MANIFEST.md`。

## 6. 状态语义与判据

- **序列边界判定式**：`playbackSequence(item) ⊆ 包含 item 的 albumUnit`，且 `∀u ∈ 序列: isSameKind(u, item)`。
- **与 BUG-137 的关系**：BUG-137 的「序列覆盖相邻单元、走到组内最后一张还能翻到下一个单元」能力**已由用户 2026-11-13 口径撤销**；旧实体保持 CLOSED 不改档、不重开，能力变更只记在 BUG-950。
- **面判定**：序列长度由「**面**」决定（BUG-768），不是由 feed 累积量决定；浏览面可滚动范围 ≠ 播放面可播放范围。
- **投递声明**：`delivery` 由构造方显式给出，禁止播放器靠 URL 特征或 `chatId === 0` 猜来源（与 `streamSrc` 同一纪律）。

## 7. 验收判据

- **可核验探针**：`[data-testid="viewer-sequence"]` 子节点数 == 当前相册单元内同型可播条目数；`openViewer.index` == 点击项在该序列中的下标。
- **反向证伪**：装回 `feed.filter(isSameKind)` ⇒ 右栏出现跨组条目 / 条数随 `loadOlder` 增长 ⇒ FAIL+exit1。验收脚本 `tauri-shell/verify/accept_tg_playback_sequence_bug950.cjs`（esbuild 直接 bundle 产品同款 `playbackSequence.ts`，`--teeth` 把生产查询器换成真代码路径 `legacyWholeFeedSequence`）。**实测：常态 10/10 exit 0；teeth 4 红（B1/B2/B3/B4）exit 1**。
- **回归**：`BUG-434` TG 条目仍不填 `streamSrc`；`isPlayable` 仍排除 `file` / `text`；photo 与 video 不混编。
- **门禁归属**：`npx tsc --noEmit`、`scripts/check-docs.py`、`tauri-shell/verify/MANIFEST.md` 登记。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-13 | 初版：播放序列收窄到当前相册单元；新增 `ViewerItem.delivery` 显式声明；撤销 BUG-137 跨相邻单元连播 | BUG-950 / BUG-951；用户 2026-11-13 截图与「你继续修复」授权 |
| 2026-11-13 | 序列判定抽为 `domains/tg/playbackSequence.ts` 纯函数模块，`TgPanel` 只消费 `createPlaybackSequence(albumUnits)`；新增带牙验收脚本并登记 MANIFEST | 反向证伪需要可执行旧实现而非静态字符串断言；`accept_tg_playback_sequence_bug950.cjs` 常态 10/10 / teeth 4 红 exit 1 |
| 2026-12-03 | 新增 §5.1：打开只读快照 / 单一更新入口 / 规则与历史分层 / 未读徽标封顶 / 暂停监控 | BUG-1251；裁定档 `tg-data-flow-and-monitor-assessment-2026-12-03.md`；判据 `verify_bug1251_tg_data_flow.cjs` |
| 2026-12-03 | 新增 §5.2：入库错误后的三态纠错出口，撤回「整组全登记才可修」的单一门槛 | BUG-1109 复报；用户截图与「修复入口全都不见了」原话；判据 `verify_bug1109_reassign_series.cjs` |
| 2026-12-03 | 新增 §5.3，M9 推翻 M2/M3：规则状态不是清除，`newHits=0` / `doneAt>0` 不得让实体从列表消失；历史行可点开命中 | BUG-1257；用户「功能是状态，功能断层了」原话；真栈 35 条 `newHits>0` 为 0；判据 `verify_bug1257_filter_state_not_clear.cjs` |
| 2026-12-04 | §5.3 收窄展示形态：状态只在活动行表达一次，历史行不再重复状态胶囊；M9 的全量常驻与历史可点开命中保留 | BUG-1273 `3b37d5b`；用户截图「状态多处显示…脱裤子放屁」；判据 `verify_bug1257_filter_state_not_clear.cjs` 增 S8/T5 |
| 2026-12-04 | M11 推翻 M10 的默认态可见口径：活动行也不渲染「监听中」徽标/按钮，只留异常态；`data-status` 保留机器可读 | BUG-1273 二次 NG；用户 04:52「全部都是监听中的,这是常识需要你加一个按钮吗?…NG」；判据增 S9/T6/R8 |
| 2026-12-04 | 新增 §5.4：命中工作台「只看已入库」过滤——登记态与字节态正交、服务端一条 IN 判登记态、标题栏开关不塞副条、修正归属入口恒定 | BUG-1280；用户 22:16「从不几万条里面猜」原话 + 两项选择题；判据 `verify_bug1280_registered_filter.cjs` |

## 9. 三个面的关系（收集规则 / 收集规则历史 / 频道入库）

> 立项原因（2026-12-04 用户第四轮 NG）：「收集规则 | 收集规则历史 | 频道入库 这3者的关系到底理清没有?
> 没有流程图,每个流程涉及的页面,按钮,入口,动作,字段等等感觉都有缺陷.」
> 本节是这三个面的**唯一关系真源**；任何一处新增按钮/入口，必须先在 §9.3 台账登记再动代码。

### 9.1 一张图

```mermaid
flowchart LR
  subgraph SRC[内容来源]
    CH[监控频道<br/>monitored_channel]
  end

  subgraph RULE[规则面 · 只在监控频道内生效]
    F1[收集规则<br/>tg_monitor_filter · doneAt=0]
    F2[收集规则历史<br/>tg_monitor_filter · doneAt>0]
  end

  subgraph HIT[命中面]
    H[命中工作台<br/>filter:&lt;id&gt; · newHits / hits]
  end

  subgraph ING[入库面 · 三条入口]
    C1[频道内容流<br/>channel:&lt;id&gt;]
    C4[查询筛选结果<br/>search · 按频道分组]
    C2[入库面板<br/>缓存入库（单条 / 相册 / 整组）]
    C3[入库流水线<br/>cache_task · 底栏 tg.cacheManager]
  end

  LIB[(媒体库<br/>media_series / media_item)]

  CH -->|关键词规则命中| F1
  CH -->|直接浏览| C1
  CH -->|全局查询筛选| C4
  F1 -->|点行进入| H
  H -->|勾选 + 入库选中（N）| C2
  C1 -->|气泡/相册/链接卡「缓存入库」| C2
  C4 -->|展开命中 / 链接卡「缓存入库」| C2
  C2 --> C3
  C3 --> LIB
  F1 -->|✓ 停止监听 置 doneAt| F2
  F2 -->|重新监听 清 doneAt| F1
```

三条边界必须同时成立：

1. **规则只筛监控频道**（`filter_ignores_unmonitored_channels`）。未监控频道不产生命中，命中数恒 0 时由 `tg-filter-scope-hint` 解释，不改计数口径（BUG-390）。
2. **规则面与入库面互不替代**：规则只是「把更新找出来」，入库必须显式动作（勾选 + 入库选中）。不存在「命中即入库」。
3. **规则面内部是分区，不是状态徽标**：`doneAt` 决定归属，两个列表不重叠（M12 / BUG-1275 NG 复报）。

### 9.2 逐面台账

#### A. 收集规则（`tgMode` 不参与，左栏常驻）

| 项 | 值 |
|---|---|
| 页面 | Telegram 域 · 左栏「收集规则」节 |
| 数据源 | `GET /api/tg/filters` → `filters[]`，前端再按 `doneAt=0` 过滤 |
| 入口 | 左栏节标题 + 「+ 新建规则」 |
| 字段 | `id` / `label` / `keyword` / `hits` / `newHits` / `doneAt` |
| 行内动作 | 点行 → `enterTransient('filter:<id>')` 进命中工作台；hover 动作层 `✓ 停止监听`（置 `doneAt`）/ `✎ 编辑` / `✕ 删除` |
| 状态表达 | 只表达一次：`有更新 N`（`newHits>0`）；默认态零文字（`data-status="listening"`）；**没有「已停止」**（M12） |
| 禁止 | 挂「监听中」按钮（M11）；挂「已停止」徽标（M12）；用 `newHits=0` 隐藏规则（M9 不回退） |

#### B. 收集规则历史（上下文栏按钮 + 弹层）

| 项 | 值 |
|---|---|
| 页面 | Telegram 域 · 上下文栏「收集规则历史」按钮 → 右上弹层 `tg-history-overlay` |
| 数据源 | 同一份 `filters[]`，前端按 `doneAt>0` 过滤（与 A 构成完整分区） |
| 入口 | `tg-history-menu`；徽标数 = 已停止规则数（与弹层内容同源同数） |
| 字段 | 同 A，另显示「停止于 `fmtTime(doneAt)`」 |
| 行内动作 | 点行 → `filter:<id>` 命中工作台（历史规则的内容仍可读）；`重新监听`（清 `doneAt`，规则回到 A） |
| 状态表达 | 只留 `data-status`，不渲染文字胶囊（M10） |
| 禁止 | 把仍在监听的规则放进历史（旧口径「全部规则」，已撤销）；在历史行重复活动行状态 |

#### C. 频道入库（两条入口，同一个入库面板与同一份流水线）

| 项 | 值 |
|---|---|
| 页面 | ① 规则命中工作台 `filter:<id>`；② 频道内容流 `channel:<id>`；③ **查询筛选结果** `search`（按频道标题分组） |
| 入口 | ① 勾选后「入库选中（N）」`tg-filter-ingest`、命中行 `tg-hit-cache-ingest`；② 单条气泡 `bubble-cache-ingest` / 相册 `album-cache-ingest` / 链接卡 `tg-link-ingest`（整组 `tg-link-ingest-group`）；③ 查询结果的 `tg-hit-row` 展开后 `tg-hit-cache-ingest` / `tg-hit-reingest` / `LinkEmbeds` 的 `onIngest`（整组 `onIngestGroup`）——**走的是同一个频道单组入库面板**，不是第三套逻辑 |
| 动作 | 打开「缓存入库」面板 → 选目标剧集 / 季 / 起始集（`BUG-595` 预填上次选择）→ 提交 |
| 字段 | `chatId` / `messageId`（+ 组 `unitMessageIds`）/ `groupKey` / `title`（**筛选名 = 剧集名**，BUG-484）/ `targetSeriesId` / `season` / `startNo` / 媒体类型 |
| 落点 | `cache_task`（`MEDIA_RUNTIME_TABLES`）→ 底栏「入库流水线」`tg.cacheManager` → 完成后写 `media_series` / `media_item` |
| 幂等 | 已入库（字节在盘）⇒ 后端拦下，不重下、不新建任务行（BUG-308） |
| 禁止 | 浏览面带播放（`BUG-768` 面判定：入库面零播放）；把「入库」做成命中即触发 |

### 9.3 三面之间的唯一连接点

| 连接 | 载体 | 说明 |
|---|---|---|
| A → B | `tg_monitor_filter.done_at` | 唯一的规则归属键；`✓` 写入、`重新监听` 清除，两侧不各存一份 |
| A → 命中面 | `tgMode='filter:<id>'` | 规则行的唯一跳转；历史行复用同一个 mode |
| 命中面 → 入库面 | 勾选集 `selected` + `tg-filter-ingest` | 只传 id 列表，不传字节；入库面板是唯一提交口 |
| 频道内容流 → 入库面 | `bubble/album/link-cache-ingest` | 与命中面共用 `cacheAndIngest` 同一个函数 |
| 查询筛选 → 入库面 | `tg-hit-cache-ingest` / LinkEmbeds `onIngest` | 结果与频道流共用 `TgHitRow` / `TgHitDetail` / `LinkEmbeds` 同一套模板；按频道标题分组后落**该频道的单组**入库 |
| 入库面 → 流水线 | `cache_task` | 前端不自己算进度；底栏读 `GET /api/activity` |

### 9.4 判据

- 静态：`tg-filter-done-badge` 不得存在（A 无「已停止」态）；`historyFilters` 必须按 `doneAt>0` 过滤。
- 真栈：同一条规则不得同时出现在 A 与 B（按 `data-filter-id` 求交集必须为空）。
- 反向证伪：历史过滤改回全量 ⇒ `verify_bug1275_status_geometry.cjs` T5 必红；装回已停止徽标 ⇒ T4 必红。

### 9.5 命中工作台：关键词 chip 精细筛选（BUG-1194 / M3+M20，2026-12-08）

> M2（2026-11-27）撤回了 f2f9caf4 的「关键字 + 集号 + 季号暂缓」常驻条，原因是样式拥挤不可用。
> M3（2026-12-08）由用户重新点名，只重启**关键词 chip**这一窄范围；集号/季号控件仍不做，旧条仍禁止。
> **M20（2026-12-08 22:30 用户 NG）**：M3 把 chip 放进新增的第二行副条、标题位仍写「筛选命中」
> 属位置/样式双错。用户原话「筛选改成输入框……组件多了一行」⇒ chip 控件**取代标题位**、
> 与「返回内容 / 缺失 / 已入库 / 条数」同一行，**第二行整行删除**；caption-only 口径退到控件
> `title` 提示，不再占可见行。其余匹配/作用域契约不变。判据：`verify_bug1194_filter_input_placement.cjs`。
> **M21（2026-12-08 22:50 用户追加）**：「不需要多此一举的 `+ 添加文字`，点击就是光标，输入就是搜索。
> 媒体库的搜索框改成一样的。」⇒ 两域共用 `TokenSearchInput`（同高/同圆角/同边框/同底色），
> 点框内任意处聚焦；草稿本身即实时搜索词，回车才固化为标签；媒体库搜索框同形态、单行不溢出。
> 判据：`verify_bug1194_unified_search_input.cjs`。

| 项 | 契约 |
|---|---|
| 位置 | **标题栏内**（M20）：占据原「筛选命中」静态标题位，与返回按钮/状态按钮同一行；标题栏与命中列表之间**零控件行**；超宽横向滚动，不换行 |
| 初始态 | 进入规则时 chip 列表 = `[filter.keyword]`（trim 后非空才入列）；`filter.keyword` 变化即重置 |
| 形态 | 与媒体库搜索共用的 `TokenSearchInput`：圆角边框容器内标签 + 常驻输入框，点框内任意处即光标；**无「+ 添加文字」按钮**；单行高 32px（`TOOLBAR_FIELD_HEIGHT`）；caption-only 口径只作容器 `title` 提示 |
| 追加 | **输入即搜索**：草稿与已有 chip 一起做 AND 过滤，不等回车；回车（或 `,` / `，` 分隔）把草稿固化为 chip（例 `第五集,YYY` → 两个）；空串/重复不新增；总 chip 上限 12 |
| 删除 | 任一 chip 的 `×` 可删，包括初始规则关键词；删空 = 显示全部命中（不是隐藏面板、不是报错） |
| 匹配口径 | 多 chip 取 **AND**：一个单元可见 ⇔ 每个 chip 都能在该单元**至少一个成员的 `caption`** 中找到。`file_name` 只作显示兜底，绝不参与匹配；大小写按 SQLite LIKE 的 ASCII 折叠语义 |
| 有界范围 | 只对**已加载**命中做本地过滤（D1=A）；翻页仍走服务端游标，chip 不生成新端点、不改 `filter.hits` 服务端总数 |
| 计数 | 头部 `tg-filter-hit-count` 显示「可见单元 / 已加载单元」；`data-visible` / `data-total` 与可见集同源 |
| 统计基准集（BUG-1391） | 剧集条 count、工具行 `data-visible`/`data-total`、空态原因的唯一真源是 `domains/tg/filterCounts.ts::resolveFilterCounts`（`countSource`）。基准集 = `units` 施加「无媒体默认隐藏」后的集合，**不含 episodeChip**（剧集条是选季集入口，计数须基于未选季集，否则选中自指归零）。选中某槽后可见行数必须 = 该槽 count，禁止「统计 N 条点进去 0 条」。空态按 `no_hits`/`filtered_empty`/`all_registered`/`all_present` 真实原因分支，不得一律念 `all_present`。三处任一改回直读过滤前 `units.length` 必红 |
| 勾选 | **BUG-1315：首次默认不选**（抽取命中仅千分之 1~10；BUG-327 的缓存任务默认全选口径不适用本域）；「全选」按钮只切换可见可入库单元；被 chip 隐去但仍选中的单元在底栏单列计数并可一键清除，防止「看不见却被入库」 |
| 提交 | `ingest()` 只下发 `selected ∩ 可见单元`；chip 变化不改变用户已做的减法（touched 集合原样保留） |
| 禁止 | 旧常驻条 `tg-filter-precise*` / 集号控件 / 「季号暂缓」说明；把 `file_name` 当作 chip 匹配源；在副条静态写「匹配文件名」 |

判据：`verify_bug1194_keyword_chips.cjs` 须覆盖静态结构、chip 增删与 AND 收敛、旧条装回判红、caption-only、可见计数与全选作用域、L5 真 DOM 读 chip 文本与删除/追加后的列表收敛；`verify_bug1309_caption_only_copy.cjs` 单独锁住可见文案与后端注释口径。

## 9.6 2026-12-09 四项 UI 空间/渲染修正（BUG-1312/1313/1314/1315）

| BUG | 契约 | 判据 |
|---|---|---|
| BUG-1312 | 「全部订阅」分组模式下 `tg.channelSearchScope`（「频道」）与输入框**同一行**：容器 `flex items-center`、标签 `shrink-0`、输入框 `flex-1`，中心 Y 差 ≤8px、容器高 ≤44px；搜索行为不变 | `verify_bug1312_subscription_search_one_row.cjs` |
| BUG-1313 | 收藏深链展开后只有**一层带边框卡壳**：深内容卡 `replacement` 走 `variant='inline'`，标题只渲染一次；浅 URL 不重复 | `verify_bug1313_1314_single_card.cjs` |
| BUG-1314 | `openInApp`/`ingest`/`ingestGroup` 全部固定在宿主卡折叠行，`TgCardDetail` 用 `hideActionRow` 关掉展开动作行；同一功能每卡恰好一颗，中心坐标在展开前后差 ≤2px | `verify_bug1313_1314_single_card.cjs` |
| BUG-1315 | 收集规则命中工作台首屏 `selected` 为空集、全选框未选中且非半选、入库按钮禁用；手选/全选仍可用；换规则与翻页不得偷偷恢复全选 | `verify_bug1315_filter_default_unselected.cjs` |

判据均含静态锚 + 真栈 CDP DOM/截图，反向突变（装回旧实现）必须 FAIL、字节还原后复绿。

## 9.7 入库预检超时与水印抽帧（BUG-1316，2026-12-09）

用户 bin 反馈：`入库预检出错,水印检测呢? 我记得筛选逻辑之前就定下了吧. : 未知：502 Bad Gateway: orig-tg unreachable at http://127.0.0.1:19787/api/tg/monitor/probe`。

| 契约 | 规定 |
|---|---|
| 超时分离 | daemon 出向 HTTP 客户端两枚：`http`（4s，其余短调用快降级）与 `probe_http`（120s，**仅** `/api/tg/monitor/probe*` 代理使用）。禁止回落共用 4s；`PROBE_HTTP_TIMEOUT_SECS` 常量供单测断言 ≥60s |
| 错误分型 | 连接失败写 `orig-tg unreachable`；响应超时写 `orig-tg 预检超时`，**不得**把「tg 活着但预检慢」冒充不可达。两条都是 502，但文案必须可区分 |
| 格式探测 | `ffprobe` 先头部区间；失败再拉尾部 262144 字节兜 `moov atom`（MP4 的 moov 常在尾）。两处都失败才回 `format=null` 并写明原因 |
| 抽帧 | 首帧（10%）从含容器头的头部字节解 JPEG，标 `status=ok` + `reason=取自文件头部（含容器关键帧），非精确时间点`；跨时间裸字节（30/50/70/90%）无容器头不可独立解帧，保留 `status=unknown` 并写明「需完整下载后」——**绝不把解不出伪装成无水印** |
| 真栈判据 | 隔离端口 + 故意慢 9s 的 TG：旧 daemon 4.013s→502 `unreachable`，新 daemon 9.019s→200 且五帧契约有可读帧；`verify_bug1316_probe_timeout_and_frames.cjs` 静态 6/6、反向变异 10/10、纯函数自测 5/5 |

证据落 `verify_shots/bug1316/`（ignored）：`ab-evidence.json` 含双方状态码、响应体、耗时与 daemon 日志尾。

## 9.8 备用源摘除的 deleteLocal wire 契约（BUG-1317，2026-12-09）

用户 bin 反馈：`400 Bad Request [DELETE http://127.0.0.1:19786/api/media/episodes/2703/sources/4177?deleteLocal=1]`，「来源被下后，次来源内容删除失败」。

| 契约 | 规定 |
|---|---|
| wire 形式 | `deleteLocal` 接受 `1`/`0`/`true`/`false`（大小写/空白容忍），缺省 false；非法值与空串 422（稳定 code `invalid-delete-local`），**不得**由 axum query 提取器抢先 400 |
| 执行链 | 解析先于任何业务分支；`true` 沿用 BUG-1087：refs==0 / refs>1 一律 422，引用只剩本集才走 `delete_media_item` 全链，`bytesError` 如实回传 |
| 判据 | `verify_bug1317_delete_local_query.cjs` 自测 5/5（含裸 bool 装回必红）、静态 5/5、反向变异 9/9、真栈 8/8（旧 400 → 新 422/非法 422）；Rust 单测覆盖 1/0/true/false 与端到端删字节/删条目/主源不受影响 |

证据 `verify_shots/bug1317/`：`ab-evidence.json`（旧 400 / 新 422 状态码与响应体）、`live-result.txt`、双方 daemon 日志（ignored，本地保留）。

## 9.9 播放区间雪碧图与绿条合一（BUG-1318，待拍板）

用户原话与截图见讨论节点 `M28`。现状：`SkipSegmentEditor` 把 16×10 雪碧格网格与按秒比率的绿带分成两块，单格约 37×23 px，「插入终点」文字重复覆盖每格；点格只写时间文本，不产生可见端点确认。

| 方案 | 做法 | 风险 |
|---|---|---|
| A | 雪碧帧按 `index*interval/duration` 铺到绿条，绿带半透明覆盖、手柄保留，移除网格 | 帧密度受条高限制，需横向滚动/悬停放大 |
| B | 保留网格、自适应列数放大，点帧后画「起/终」角标并同步高亮绿条手柄 | 仍两套坐标系，帧多时网格长 |
| C | A+B 合流到同一 `segments` 真源，双向高亮 | 改动面最大 |

**已拍板 A + 悬停放大**（2026-12-09 用户「就按 A 来，悬停放大当前帧」），实现与判据的规格主落 `feature-play-interval-toggle.md §9`（本域只留裁定链接，不复制两份规格）。

## 9.10 干净源择优：精确筛选 → 同集对比 → verdict 选主（BUG-1350，2026-12-11）

> 需求主体（用户口述）：「集还需要评估视频是否干净，部分视频是加入了脏水印的视频，但是高清的，在没有更好的资源的情况下可以使用，但是如果有干净的视频，这些不要」。裁定见 `tg-clean-source-preference-design-2026-12-11.md §11`：未标居中（干净 > 未标 > 脏）、本轮全做 S1–S4、owner=TG 域产品负责人（按岗位核定）/ 每 stage ≤2 工作日 / 全部完成后原子验收。

### 9.10.1 判据与边界
- 三档只读 `media_item.watermark_verdict`：`1=干净` 优先、`0=未标` 居中、`2=脏水印` 靠后但**永不淘汰**；取不到不等于没有，禁止把 `0` 当干净、也禁止过滤 `2`。机器只列候选，不写 verdict、不自动切主。
- 同档第二判据 = `height` 降序；`width`/`bitrate`/`quality_label` 不参与自动选主（实测非单调/命中率低）；用户显式指定恒为最高优先级。
- 用户勾选与人工裁定权不可自动化替代；本域只加证据与排序，不改变入库提交口径（仍是勾选 ∩ 可见、默认不选）。

### 9.10.2 剧集聚合条（第三栏内部，紧凑单行）
- 位置：命中工作台 chip **之下**、命中列表之上；`data-testid="tg-filter-episode-bar"`，单行不换行、不占第二控件行，不恢复已 NG 的「关键字+集号+季号常驻条」。
- 口径：与 chip 共用 `parseEpisodeRange`（`domains/tg/ingestLanding.ts`），显示 `E<n>(<单元数>)`；点 `data-testid="tg-filter-episode-E<n>"` 设置 `episodeChip`，与 chip 取 AND。点 E6 的结果必须恰好等于 chip 输入「第六集」的结果；独立解析实现必红。
- 不碰 chip 既有语义（点框即光标/输入即搜索/回车固化/caption-only/上限12）与互斥开关语义；聚合条只新增一个筛选维度，不另造提交出口。

### 9.10.3 同集来源单一渲染（BUG-1361 推翻独立对比区）

用户 2026-12-14 报「来源唯一性,现在出现双来源,双标准,双显示问题」：

- 对比区另取一页 `onlyRegistered:false` 数据（`compareHits`），与列表 `hits` 构成**两套数据源**；标题写 3 个来源、对比区 2 行、卡片区 3 张，三处不一致。
- 同一批来源在对比区与卡片区**各渲染一遍**；对比区手写 `Math.round(size/1024) KB` 与 `${duration}s`，卡片区走 `fmtSize` / `fmtDuration`，同一字段两套单位。
- 按 `docs/standards/context-actions.md` A2「出现两处就是一处错的，必须删掉一处，不许补文字说明」整块删除 `tg-filter-episode-compare`、`compareHits`、`compareUnits` 与 6 个专用 i18n 键（P10：不留只服务它的通路）。
- 该集来源只在卡片列表出现一次，格式化走唯一真源 `lib/tgmedia.ts::fmtSize/fmtDuration`；跨互斥开关查看全集由「缺失 / 已入库」开关承担，不另设第二数据源。
- `tg-filter-hit-count` 是该集来源数量的唯一读数。
- 判据 `verify_bug1361_source_single_display.cjs`：S1–S5 + 5 组牙齿 = 10/10；`--live` 6 PASS / 0 FAIL / 1 SKIP（当前规则无集槽位时按 BUG-1341 L5c SKIP，并保留「未选集时无对比区」负向断言）。

### 9.10.4 选主接入与五道闸
- `media_episode` 增 `primary_locked`（默认 0）、`quality_label`（可空），只走 `migrate()` 的 ALTER 补齐，不进建表批（旧库→新代码路径必须可迁移）。
- 新增 `auto_pick_primary(ep)`：按「干净 > 未标 > 脏」分档、档内 `height` 降序；只在写路径重算；`primary_locked=1` 时整体短路；相等不切；切换留痕可撤销；脏版永不从 `media_episode_source` 删除。
- **BUG-1393（2026-12-22）选主第一判据 = 内容类型**：`auto_pick_primary_on` 的唯一排序键 `clean_source_key` 以 `is_extra = (media_item.content_type != 'main')` 为首键，正片（`main`）严格优先于附带内容（`pt/pv/trailer/special/...`），其次才是 verdict 档位、同档 `height` 降序；`clean_source_strictly_better` 同口径（正片压过附带内容，相等不切）。
  - 根因：BUG-1172 的升主只写在手动重归 `move_item_in_tx`，入库落位路径（`append_episodes_ranged` 撞号并入 / `append_slot` 显式编号）没有 content_type 维度 ⇒ 媒体库把 E3 改成 PT 后，按规则入库的 main 正片 3 撞号沦为备用、PT 继续占主位 ⇒ API 报 `pt` ⇒ 前端 `mainEps` 过滤掉 E3（「3 全入 PT」）。
  - 修复：`append_episodes_ranged` 撞号并入后立即调 `auto_pick_primary`；显式编号路径本就调用，纳入 is_extra 首键后自动生效。BUG-1172 的手动重归分流保留，两者同口径，不再各自为政。
- 人工 `POST /api/media/episodes/:id/sources/primary` 置 `primary_locked=1`；摘除到源表空时重置 0；批处理禁写标题、修正归属只改归属不写标题。
- 判据 V1–V7 见 `tg-clean-source-preference-handoff-2026-12-11.md §5.3`，与代码同批落 `tauri-shell/verify/`，反向变异必 FAIL + exit 1；verdict 读写真栈回读，stub 不算。BUG-1393 判据 `tauri-shell/verify/verify_bug1393_ingest_promote.cjs`（A 静态 8 + T 反向 3 + B 真 SQLite 单测 4，含 bug1393/bug1172/BUG-1350 回归）。

## 9.11 收集规则顺序：进入置顶 → 点击不变 → 新绿标浮顶（BUG-1359，2026-12-14）

编号沿革：BUG-1286（进入时按新消息置顶、已读后顺序稳定）→ BUG-1353（绿标动态浮顶，但用「点击即降档」实现）→ BUG-1359（用户 2026-12-14 裁定「点击后顺序变更…完全违背，这是严重回退」）。

- 顺序只在两类事件下变化：**规则集合增删**；**某规则 `newHits` 由 0 变 >0**（前插到顶）。点击已读不是排序事件。
- 排序真源唯一：纯函数 `deriveRuleOrder(prev, active)`（`src/domains/tg/ruleOrder.ts`），`ruleSeqRef` 只在 `TgPanel.tsx::shownRules` 写一次；`readFilterIds` 不参与排序键。
- `greenSeen` 记住本次挂载内曾经是绿标的 id：点击把 `newHits` 乐观归零、或服务端回拉 `newHits=0`，都不让该行下沉；离开面板重置。
- 绿点显示 = `(newHits ?? 0) > 0 && !readFilterIds.has(id)`；徽标 `data-count` 仍读 `newHits`，不读 `hits`。
- 禁止并存：按 `rank` 每轮重排、把读集塞进排序派生、点击写排序容器。
- 判据 `verify_bug1359_rule_order_stable.cjs`：S1–S5 结构 + B1–B7 真跑纯函数 + 4 组牙齿 = 16/16；`verify_green_badge_dynamic_top.cjs` G1–G3 + 5 组牙齿，`--live` 只读真栈 5/5（不点已读、不改后端游标）；`verify_bug1286_new_hits_sort.cjs` 恢复原语义 7/7。

## 9.12 季维度 / 批量水印检查 / 对比区动作（BUG-1354，2026-12-12）

用户裁定：季维度 A、批量入口 A，并要处理「是否需要配合选择处理」；明确 NG 当前对比区「对比什么? 对作用? 当前操作空间是入库, 对比没有对应,没有操作,这是一个完全脱离整体空假实现」。

- **季维度**：聚合键从裸集号改为 `season:episode`，按钮显示 `S<n>E<m>(count)`；季信号来自 caption 的 `S2E3` / `第2季第3集` / `Season 2 EP3`，无季归第 1 季（不凭空造季）。集号仍与 chip 共用 `parseEpisodeRange`，不读 fileName；S1E1 与 S2E1 不并成一条。
- **批量探测入口**：~~标题栏新增~~ 已由 BUG-1360 下沉到列表工具行 `tg-filter-list-tools`。有勾选 ⇒ 只探测「勾选 ∩ 当前可见」，零勾选 ⇒ 探测当前筛选全集；两种口径复用单条探测链与同一有界并发，不另造后端。入口带 `data-scope`（selected/all）与 `data-size` 便于真栈核对。
- **对比区动作**：~~每行给「选此来源」按钮~~ —— 该区块已由 BUG-1361 按 A2 整块删除，同集来源只在卡片列表渲染一次；「选此来源」动作随区块一并移除。
- 判据 `verify_tg_season_batch_compare.cjs`：S1–S5 真跑季解析纯函数 + D2a/b/c 数据流 + 4 组牙齿 = 12/12；`--live` 真栈只读（入口存在、点槽位后无对比区、列表计数与实际一致）。`verify_tg_clean_source.cjs` V1/V2/L5 同步按季槽位与单一渲染改写，静态 6/6 + 牙齿 22/22 + 真栈 16/16。

## 9.13 收集规则标题栏分层与列表工具行（BUG-1360，2026-12-14）

用户 2026-12-14 报「布局内容不合理」：标题栏一行并排 8 个元素（返回 / 检索 / 缺失 / 已入库 / 探测 / 水印开关 / 水印跳过数 / 条数），搜索框被压窄。

- 标题栏只留 **导航 + 检索 + 两个筛选开关**（`tg-filter-back` / `tg-filter-chip-bar` / `tg-filter-only-missing` / `tg-filter-only-registered`），直接子元素 ≤ 5。
- 批量探测 `tg-filter-probe-all` 与「跳过命中水印」`tg-filter-skip-watermark` 下沉到列表工具行 `tg-filter-list-tools` —— 两者作用于「列表这一批」，不是页面导航。
- 水印开关的**状态与跳过数合成一个节点**（`data-skipped` 挂在开关按钮上），不再有独立 `tg-filter-watermark-skip` span（P3：同一属性只输出一次）。
- 列表计数 `tg-filter-hit-count` 只在列表工具行出现一次，不再与动作混排。
- M39（2026-12-17 复报，用户拍板 B「紧凑但扩命中区」）：三行视觉行高保持原 token（标题栏 `py-2.5`、剧集条与列表工具行 `py-1`），不统一加高；这些行内按钮用 `.tg-compact-hit::after`（`inset: -10px -3px`）把透明命中区扩到 ≥36px，不改可见尺寸与布局高度。标准落点 `docs/standards/toolbar-content-standard.md §3 L6` 与 `docs/standards/style.md §3`。
- 判据 `verify_bug1360_toolbar_density.cjs`：T1–T4 + G1–G5（紧凑行高 + 三控件/两按钮/样式命中区）+ G1/G2/G3/G4/G5 五组牙齿 + `--self-test` 5/5；`--live` 14/14（标题栏直接子元素 ≤ 5、无探测/计数、水印功能 1 个节点、三行高度仍紧凑、每个控件 ±18px 命中测试通过）。
- 剧集槽顺序（BUG-1387 二次 NG / 2026-12-21 用户截图 `S1E1 S1E10 … S1E9`）：`filterCounts.ts::resolveFilterCounts` 的 `episodeCounts` 必须按 `season:episode` 两段**数值升序**，与 `episodeSlotKey` 上游 `a.season-b.season||a.n-b.n` 同序；禁 `localeCompare` 字典序（会把 `1:10` 排到 `1:2` 前）。`verify_tg_filter_count_source.cjs` L1 断言顺序 + teeth 反向必红。三行 `h-10` 几何与剧集条横向滚动口径不变（BUG-1387 已定稿）。
- 剧集条内层滚动区宽度（BUG-1387/1391 三次 NG / 2026-12-21 用户「宽度没有撑满，收缩是错误样式」）：`TgFilterPanel.tsx` 剧集条内层 `overflow-x-auto` div 在父 flex 容器里必须带 `flex-1 min-w-0`，使内层 `clientWidth` 恒等于父容器可用宽度（`clientWidth - paddingLeft - paddingRight`，±2px），禁 `flex-grow:0` 的 shrink-to-fit 按内容收缩（否则滚动条只画到内容宽度、右侧留白）；内容超出时由 `overflow-x-auto` 横向滚动，不得撑破父容器。`verify_bug1387_tg_panel_capacity.cjs` L3 真 DOM 宽度断言 + teeth 反向必红。
- 内容不溢出即无滚动条（BUG-1387 四次 NG / 2026-12-22 用户「内容没撑满，滚动条倒是出来了」）：`.tg-compact-hit::after` 的透明命中区 `inset: -8px -3px`（BUG-1360 M39 定稿）水平 `-3px` 会参与 `scrollWidth` 计算。收缩态下内容宽 < 容器可用宽时，该 3px 使 `scrollWidth = clientWidth + 2`，凭空造出横向滚动条（thumb 只覆盖内容宽、右侧大片留白）。故撑满态是结构性前提：当内容右边界 < 容器可用宽 - 8px 时必须 `scrollWidth <= clientWidth`（无虚假滚动条），仅内容真溢出才允许横向滚动；命中区尺寸不动。`verify_bug1387_tg_panel_capacity.cjs` L3 `noGhostScrollbar` 真 DOM 断言 + teeth（旧收缩态几何必红）守门；修复须出 bin 才算交付（AGENTS.md §2）。

## 9.14 订阅分组：三组 + 收藏快捷入口（BUG-1364，2026-12-14）

用户 2026-12-14 报「4组改为3组+收藏, 全部/未分组逻辑冲突未修复. 这个提过好几次了」，并在本轮补裁：**删「未分组」行；收藏不是分组、不显示计数，是 TG 收藏（Saved Messages）的单条快捷入口。**

- **逻辑冲突**：真栈 `全部订阅 538 / 未分组 488 / MyTop 30 / 全网分组中心A 20`，`488 = 538 − 30 − 20` —— 未分组是全部订阅的子集，两者不是同级分组。按 `context-actions.md` A2 删掉一行，不补说明；按 `page-structure-standard.md` P10 连 `group:__ungrouped__` 通路与 `tg.ungrouped` i18n 一并删除，不留兼容别名。
- **唯一派生真源**：`src/domains/tg/subscriptionGroups.ts::deriveSubscriptionSections()` 从同一份频道目录产出「全部订阅 → 真实 folder（首次出现序）」；M36 后收藏由 `deriveSavedShortcut()` 单独派生，不进 `groupSections`。`TgPanel.tsx` 不再本地派生 `folderGroups` / `ungroupedCount`。
- **收藏快捷入口**：独立 `data-testid="tg-saved-shortcut"`；**布局按 M37 拍板（覆盖 M36 的节头下方行）**：它是左栏第二区节头右侧的常驻入口，占据原「重新扫描订阅」按钮位，在 `#tg-channel-list` 之外，**不是 `groupSections` 的一行**；订阅分组列表只保留「全部订阅 + 真实 folder」。chatId 只取 `GET /api/tg/session.user_id`，拿不到就不渲染（不写死账号 id、不显示 `0`/`—` 占位）；点击直接 `onTgModeChange('channel:<savedChatId>')`，不新增第六种 `tgMode`，不进 group 模式。左栏恒 2 节不变。M38（2026-12-17）只改视觉权重：走共享 `Button` + `TONE_VARIANT.subtle`（有底有框）并以 `Bookmark` 作前缀图标；位置、语义、无计数与点击路径全部不变。M40（2026-12-18）按节头小按钮标准修正高度：收藏用 `size="xs"`（`h-7` / 28px），所在节头固定 `h-8`（32px）且去 `py-1.5`；M38 的 `sm`/`h-8` 高度口径作废，`subtle`/图标/可见文字保留。
- **唯一刷新入口**：顶部「刷新」（`MainLayout.tsx::handleRefreshAll`）是页面级唯一手动刷新，M37 起覆盖「下载 / TG 服务态 / 入库 / 媒体库 + 订阅频道列表重扫」——通过 `bumpTgDialogsRefreshRev()` 广播，`TgPanel` 订阅 rev 后调 `fetchDialogs(true)`（强制重扫）。节头不再有独立「重新扫描订阅」按钮（`tg.refresh` 不作为按钮文案出现）；「拉取新内容」仍是消息同步（`updateTgDataOnce`），不属刷新入口。
- **不改**：默认落点仍是「全部订阅」（BUG-1190）；真实 folder 的 pin 顺序与计数口径不变（BUG-196）；`tgMode` 五值与 session.user_id 真源不变；侧栏媒体库「收藏 17」（BUG-905/999）是另一功能。
- 判据 `verify_bug1364_subscription_groups.cjs`：S1–S9 结构（含 M37 顶部刷新覆盖 / 节头无重扫钮 / 收藏在节头右侧）+ M38/S10 视觉形态（共享 Button + subtle + `Bookmark` 图标）+ M40/S11 节头小按钮几何（xs/h-7 28px + 节头 h-8 32px）+ D1–D5 真跑纯函数 + 12 组牙齿 + `--self-test` 5/5；`--live` 验证三条分组行、收藏在节头右侧且在 `#tg-channel-list` 外、无计数、无 `data-group-key`、点击进 `tg-channel-header` 且不激活分组行，并量到收藏 h-7（28px）、节头 h-8（32px）、边框 / 图标。

## 9.15 水印探测入口覆盖全部内容详情（BUG-1376 复报，2026-12-17）

用户复报：「频道->收藏->内容,看了下没有水印检测。」首轮 BUG-1376 只把探测入口挂在普通频道单条视频分支，收藏深链走 `LinkEmbeds` 替换分支、筛选/查询命中走 `HitDetailPane`、相册走 `AlbumBubble`，三处都没有承载面；这不是新算法需求，而是同一能力被按入口分支切断。用户随后补充「频道->内容,视频,链接都有. 链接也是指向视频.」，真栈复核发现另一道守卫缺口：真实频道/群 chatId 可为负（实测 `-1001102281440`），而 `view.channelId > 0` 把这类视频详情判成不可探测，展开后依旧没有入口。

| 契约 | 规定 |
|---|---|
| 唯一承载 | `TgCardDetail` 对 `view.type === 'video'` 自动渲染 `TgWatermarkProbe`；`TgWatermarkProbe` 仍复用 `probeTgHit`（`/api/tg/monitor/probe`）与 `deriveWatermarkVerdictFromStates()`，不改后端名单与 `media_item.watermark_verdict` 写路径 |
| 覆盖面 | 普通频道单条、收藏/深链替换卡、筛选/查询命中详情全部由同一模板继承；相册视频成员在展开详情内逐个给出探测入口，用 `#messageId` 标签区分 |
| chatId 判据 | 承载条件固定为 `view.channelId !== 0 && view.messageId > 0`；禁止用 `> 0` 排除 Telegram 频道/群的负数 chatId，零值仍代表「无会话 id」，不得探测 |
| 不变量 | 探测入口不进 `TgCardRow` 动作白名单，不增加第二颗入库按钮；判定固定 0=未确认 / 1=官方水印 / 2=污染水印；OCR 无文字只写 `tg.probeNoText`，不得写成「无水印」 |
| 判据 | `verify_bug1376_tg_ingest_watermark_ui.cjs` 扩至 S7–S10（模板自带探测 / 分支零节点 / 相册承载 / 负数 chatId 守卫）+ R1–R5（真栈负数 chatId 夹具：单条一颗入库按钮、普通视频与收藏深链视频均出现入口、点击后 POST `/api/tg/monitor/probe` 且 verdict=2）；装回 `view.channelId > 0` 旧守卫必须 FAIL + exit 1；常态 13/13、teeth 16/16、live 18/18 |

## 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M14` | 2026-12-02 用户：「某个剧集->1,3,5存在,我需要下载2,4. 但是显示的是全部. 这条逻辑链目前比较繁琐」 | 新增「只看缺失」开关：显示口径收敛到与提交口径同源（`!downloaded`），按**字节态**过滤；只改可见集、不改提交内容。原与登记态开关「正交可叠加」，**已被 M17 推翻为互斥排他** | `TgFilterPanel.tsx::onlyMissing` / `tg-filter-only-missing`；本文件 §5.4 |
| `M16` | 2026-12-03 用户 bin 验收：「所有修复入口全都不见了…入库错误后视频完全错误，没有修复入口…整块功能都崩溃了」 | 撤回「只有整组全部登记才挂修正归属」的判据：`downloaded` 与登记态分开；部分登记允许只重归已登记成员并如实报缺项；零登记但有字节必须给「修复入库」出口，且复用同一入库提交函数 | 本文件 §5.2；`TgFilterPanel.tsx`；`verify_bug1109_reassign_series.cjs`；git-bug BUG-1109（重开） |
| `M2` | 2026-12-03 早些时候用户：「收集规则里面就显示有更新的，历史里面显示全部」 | 原裁定：活动列表按 `newHits>0` 过滤、历史全量；**已被 M9 推翻**（把状态做成清除，导致 35 条规则全不可见） | 原落点 §5.1；裁定档 `tg-data-flow-and-monitor-assessment-2026-12-03.md` M2；现见 §5.3 |
| `M3` | 2026-12-03 早些时候用户：「这样都不需要完成按钮了」 | 原裁定：不删完成按钮，改名「停止监听」保留控制态；**其「移出活动列表」部分已被 M9 推翻**（停止状态须在列表表达，实体不消失） | 原落点 §5.1；裁定档 M3；现见 §5.3 |
| `M9` | 2026-12-03 21:48 用户：「收集规则历史 设计有严重问题，这是收集规则的收起，不是清除。当前设计所有见监听点无法查看=完全破坏无效」；追问时答「我说的是功能是状态…功能断层了懂不懂？」 | **推翻 M2/M3**：`newHits=0` / `doneAt>0` 是状态而非清除条件；全量规则留列表并显示状态；历史行可点开看命中；`readFilterIds` 只作视觉反馈不作可见性判据 | 本文件 §5.3；`TgPanel.tsx::shownRules` / 历史弹层；`verify_bug1257_filter_state_not_clear.cjs`；git-bug BUG-1257 `da54385` |
| `M10` | 2026-12-04 04:04 用户截图 +「状态多处显示,又出现脱裤子放屁问题」 | 收窄 M9 的展示形态：状态只在活动规则行表达一次；历史弹层同屏不再重复状态胶囊；不撤销全量常驻 | 本文件 §5.3；`TgPanel.tsx` 历史行；`verify_bug1257_filter_state_not_clear.cjs` S8/T5；git-bug BUG-1273 `3b37d5b` |
| `M11` | 2026-12-04 04:52 用户「收集规则 中的全部都是监听中的,这是常识需要你加一个按钮吗?…NG」 | 推翻 M10 中默认态可见部分：活动行也零「监听中」文字/按钮，只留 `data-status="listening"`；异常态 `有更新 N` / `已停止` 保留；历史行仍零状态胶囊 | 本文件 §5.3；`TgPanel.tsx` 活动行；`verify_bug1257_filter_state_not_clear.cjs` S9/T6/R8；git-bug BUG-1273 NG 退回 |
| `M12` | 2026-12-04 用户第四轮 NG「已停止仍然存在,所有之前改的什么? 是不是改错了,遗漏了(基本可以100%确定)」+「收集规则 中的全部都是监听中的,这是常识」 | **推翻 M9 的「全量常驻」**：`filters` 按 `doneAt` 二分——`doneAt=0` 进「收集规则」，`doneAt>0` 进「收集规则历史」；活动列表不再有「已停止」态，`tg-filter-done-badge` 删除；历史入口徽标 = 已停止规则数；M9 真正要保的 `newHits=0 不得隐藏` 不回退 | 本文件 §5.3；`TgPanel.tsx` `shownRules` / `historyFilters`；`verify_bug1275_status_geometry.cjs` S2/S3/T4/T5；`verify_bug1084_done_rules_hidden.cjs`；`verify_bug1257_filter_state_not_clear.cjs` S4/T3；git-bug BUG-1275 NG 退回 |
| `M13` | 2026-12-04 22:16 用户「TG插件 筛选 需要添加过滤已入库,提供修正归属快速点击过滤的方案,而不是从几万条里面猜」+ 两项选择题确认 | 登记态作为列表可见性维度：「只看已入库」按 `media_item` 登记、与字节态正交；修正归属仍逐条/逐组点、沿用 §5.2 恒定入口；服务端过滤 + 一条 IN 批量判登记态，禁前端二次推断。「正交可叠加」部分**已被 M17 推翻** | 本文件 §5.4；`TgFilterPanel.tsx` 标题栏 `tg-filter-only-registered`；`Store::filter_messages` + `MonitorFilterHit.registered`；`verify_bug1280_registered_filter.cjs`；git-bug BUG-1280 `87d6ce6` |
| `M17` | 2026-12-04 23:08 用户 bin 验收 NG「只看缺失 / 只看已入库 1. 已入库筛选错误. 2. 2个的逻辑考虑了没有? 是否排他?」+ 选择题裁定「互斥排他」+「已入库(不可构选),筛选空!」 | **推翻 M13 的「可叠加」**：两开关互斥排他，点一个关另一个。另定位「筛选空」根因＝release TG sidecar 进程仍是 12/3 旧二进制（19787 端口，返回无 `registered` 字段、忽略 `onlyRegistered`），前端新代码把 undefined 当 false ⇒ 全筛空；前端必须识别字段缺失并显式提示版本过旧，禁止静默空列表 | 本文件 §5.4「M17 NG」段；`TgFilterPanel.tsx` 互斥切换 + 字段缺失守卫；`verify_bug1280_registered_filter.cjs` 增 S11/S12 + 牙齿；git-bug BUG-1280 `87d6ce6` NG 退回 `stage:分析` |
| `M18` | 2026-12-05 00:28 用户「修正已入库条目的归属剧集 破限了，出现了没有剧集条目被创建的情况。本质上是没有入库的视频也允许修正的错误逻辑……这是最简单的逻辑啊」 | **推翻 M16 的「部分登记只重归已登记」与 BUG-1263 的「未登记成员同目标补登记」**：状态唯一——已入库才可修正；单元全成员登记才可出现在「只看已入库」；未入库不进修正、不补登记、不先建剧集（否则留下空剧集）。修正归属不做成复杂状态机 | 本文件 §5.4「M18 NG」；`store.rs::filter_messages_inner` 全成员 `NOT EXISTS` + 新单测；`TgFilterPanel.tsx` / `TgPanel.tsx` 守门；`verify_bug1280_registered_filter.cjs` S13/S14 + 4 条牙齿；git-bug BUG-1280 `87d6ce6` |
| `M19` | 2026-12-08 用户「点击规则内容,筛选: XXX 这里应该是XXX的输入框,相当于标签一样带X,后续可以+自定义文字,比如 第五集,YYY. 更精细化.」 | 窄范围重启 BUG-1194：关键词 chip 取代静态说明；可删可加、多片 AND、只匹配 caption、全选只作用可见单元；不恢复集号/季号控件与 f2f9caf4 旧条 | 本文件 §9.5；裁定档 `tg-filter-precise-filter-evaluation-2026-11-26.md` M3/V8；`TgFilterPanel.tsx`；`verify_bug1194_keyword_chips.cjs`；git-bug BUG-1194 `80dac98` 重开 |
| `M20` | 2026-12-08 22:30 用户 NG「问题说的很明确吧. 筛选改成输入框. 现在位置不对,样式不对,组件多了一行. 完全一点也没有根据需求操作.」+ 截图逐项：红框圈住标题位「筛选命中」，第二行有「匹配 消息正文（caption）」+ 标签 `极品公子 ×` + `+ 添加文字` | **推翻 M3 的摆放**：chip 控件取代标题位、与返回/状态按钮同一行；第二行整行删除；caption-only 口径退到控件 `title`。chip 语义与作用域不变 | 本文件 §9.5；裁定档 `tg-filter-precise-filter-evaluation-2026-11-26.md` M20/V9；`TgFilterPanel.tsx`；`verify_bug1194_filter_input_placement.cjs`；git-bug BUG-1194 `80dac98` 评论 |
| `M21` | 2026-12-08 22:50 用户「不需要多此一举的\"+ 添加文字\",点击就是光标,输入就是搜索. 媒体库的搜索框改成一样的. 媒体库现在样式是破的.」 | **推翻 M20 的展开按钮**：TG 筛选与媒体库共用 `TokenSearchInput`；点框即光标、输入即搜索、回车固化标签；媒体库框同形态且标题栏内单行不溢出 | 本文件 §9.5；裁定档 `tg-filter-precise-filter-evaluation-2026-11-26.md` M21/V10；`token-search-input.tsx` / `TgFilterPanel.tsx` / `FilesGlobalSearch.tsx`；`verify_bug1194_unified_search_input.cjs`；git-bug BUG-1194 `80dac98` 评论 |
| `M22` | 2026-12-09 00:14 用户截图 1 +「这个要缩减成一行,两个布局浪费了空间」 | 「全部订阅」的「频道」标签与频道搜索框并入同一行，取消标签独占行 | 本文件 §9.6；`TgPanel.tsx` 分组搜索区；`verify_bug1312_subscription_search_one_row.cjs`；git-bug BUG-1312 |
| `M23` | 2026-12-09 00:14 用户截图 2 +「收藏的链接内容渲染双重卡片有问题」 | 深链 `replacement` 卡内联渲染，外层卡内不再出现第二张带边框卡；标题/浅链接不重复 | 本文件 §9.6；`docs/rules/tg-card-standard.md` §4；`TgPanel.tsx::LinkEmbeds`；`verify_bug1313_1314_single_card.cjs`；git-bug BUG-1313 |
| `M24` | 2026-12-09 00:14 用户截图 3 +「卡片展开后的功能按钮两次描画的问题. 单个功能2个相同按钮. 需求是按钮位置固定不变,不应该随展开/收缩变换位置」 | 动作固定在折叠行唯一出口；展开详情零动作行；同类功能每卡一颗且展开前后坐标不变 | 本文件 §9.6；`TgMediaCard.tsx::TgCardDetail.hideActionRow`；`TgPanel.tsx::MessageBubble.fixedIngest/fixedTail`；`verify_bug1313_1314_single_card.cjs`；git-bug BUG-1314 |
| `M25` | 2026-12-09 00:14 用户「收集规则点击后的默认全选问题,这里之前提过,默认是不选. 因为抽取内容是千分之1~10」 | **推翻 BUG-327 在本域的默认全选**：收集规则命中首屏零勾选，用户主动挑选；全选按钮保留 | 本文件 §9.5/§9.6；`TgFilterPanel.tsx` 首屏 effect；`verify_bug1315_filter_default_unselected.cjs`；git-bug BUG-1315 |
| `M26` | 2026-12-09 用户 bin 反馈「入库预检出错,水印检测呢? 我记得筛选逻辑之前就定下了吧. : 未知：502 Bad Gateway: orig-tg unreachable at http://127.0.0.1:19787/api/tg/monitor/probe」 | **推翻「一律 unreachable」**：预检单独 120s 客户端、超时与连接失败分型；水印抽帧首帧从头部字节真解、跨时间裸字节如实 unknown，格式探测补尾部 moov 兜底；筛选逻辑（默认不选/chip）不动 | 本文件 §9.7；`orig-daemon/src/state.rs::build_probe_client` / `routes.rs::forward_tg_probe`；`orig-media/src/routes.rs::probe_tg_media_inner`；`verify_bug1316_probe_timeout_and_frames.cjs`；git-bug BUG-1316 `7b94cc3` |
| `M27` | 2026-12-09 用户 bin 反馈「400 Bad Request [DELETE .../sources/4177?deleteLocal=1]，来源被下后，次来源内容删除失败」 | **推翻裸 bool query**：后端收字符串自行解析 1/0/true/false，非法值 422；BUG-1087 的引用计数与删字节纪律不动 | 本文件 §9.8；`orig-media/src/routes.rs::parse_delete_local/detach_episode_source`；`verify_bug1317_delete_local_query.cjs`；git-bug BUG-1317 `6a0d557` |
| `M29` | 2026-12-11 用户「需求实现不完整」+ 移交档 §4 三项拍板 | 干净 > 未标 > 脏（未标居中）、本轮全做 S1–S4（单一 BUG-1350 原子验收）、owner/时限按建议值；第三栏内部只加剧集聚合条与同集对比区，chip/互斥/默认不选/第一栏/收集规则零改动 | 本文件 §9.10；`tg-clean-source-preference-design-2026-12-11.md` §11；`tg-clean-source-preference-handoff-2026-12-11.md` §4/§9 |
| `M31` | 2026-12-12 用户 D2「季 A / 批量 A（是否需要配合选择处理?）」+「对比区 问题很大…完全脱离整体空假实现」 | 聚合键带季（`S<n>E<m>`，无季归 S1）；标题栏批量探测按勾选∩可见 / 零勾选按筛选全集；对比区每行「选此来源」写入勾选并收起，回到卡片入库动作空间，禁止只读空实现 | 本文件 §9.12；`TgFilterPanel.tsx`；`episodeSlot.ts`；`verify_tg_season_batch_compare.cjs`；git-bug BUG-1354 `a25d088` |
| `M34` | 2026-12-14 用户「来源唯一性,现在出现双来源,双标准,双显示问题」 | **按 A2 删除独立对比区**：`compareHits` 第二数据源、`tg-filter-episode-compare` 区块与专用 i18n 一并移除；同集来源只在卡片列表渲染一次，格式化走 `fmtSize`/`fmtDuration` 唯一真源 | 本文件 §9.10.3 / §9.12；`TgFilterPanel.tsx`；`verify_bug1361_source_single_display.cjs`；git-bug BUG-1361 `bfbadd0` |
| `M33` | 2026-12-14 用户「布局内容不合理」 | 标题栏只留导航+检索+两个筛选开关；批量探测与水印开关下沉到列表工具行；水印状态与跳过数合成一个节点；列表计数只出现一次 | 本文件 §9.13；`TgFilterPanel.tsx`；`verify_bug1360_toolbar_density.cjs`；git-bug BUG-1360 `f0529bf` |
| `M32` | 2026-12-14 用户「收集规则 内容点击后顺序变更. 这行之前讨论的进入->点击->不变顺序的讨论完全违背,这是严重回退」 | **推翻 BUG-1353 的三档实时重排**：顺序冻结在本次挂载内，只允许规则增删与新绿标前插；点击只写读集不改顺序 | 本文件 §9.11；`src/domains/tg/ruleOrder.ts`；`TgPanel.tsx`；`verify_bug1359_rule_order_stable.cjs`；git-bug BUG-1359 `67b22eb` |
| `M30` | 2026-12-12 用户「收集规则 的最新绿标的优先展示好像回退了」+「D3 需要考虑是否会出现 点击->当前条目消失」 | **推翻 BUG-1286 快照排序**：绿标动态置顶；已读行留在绿标后第二档不消失；排序真源只一处（`TgPanel.tsx::shownRules` 实时派生）。顺序语义已被 M32 修正：点击不再降档 | 本文件 §9.11；`TgPanel.tsx`；`verify_green_badge_dynamic_top.cjs`；git-bug BUG-1353 `434cc87` |
| `M28` | 2026-12-09 用户截图 +「媒体库详情编辑这样不行啊.图片也看不清,点击也无法确认起始/终点. 我的设想是绿条按照比率上面显示雪碧图,就和播放的进度条一样. 你觉得呢?」；随后裁定「就按 A 来，悬停放大当前帧」 | 采用方案 A：帧按 sec/D 铺到绿条、绿带半透明覆盖、手柄保留、格子网格移除、悬停放大、端点可见。**已实现**（属播放区间域，规格主落在 `feature-play-interval-toggle.md §9`） | `feature-play-interval-toggle.md` §9 / M18；`SkipSegmentEditor.tsx`；`verify_bug1318_sprite_on_track.cjs` / `verify_bug1318_live_geometry.cjs`；git-bug BUG-1318 `0a8cae0` |
| `M35` | 2026-12-14 用户「4组改为3组+收藏, 全部/未分组逻辑冲突未修复. 这个提过好几次了」+ 当场裁定「删未分组，加收藏；收藏作为单条快捷入口」 | 订阅分组区恒为「全部订阅 + 真实 folder + 收藏快捷入口」；删除未分组整条专用通路（`group:__ungrouped__` / i18n）；收藏不显示计数、chatId 取 `/api/tg/session.user_id`，点击进 `channel:<id>` | 本文件 §9.14；`src/domains/tg/subscriptionGroups.ts`；`TgPanel.tsx`；`verify_bug1364_subscription_groups.cjs`；git-bug BUG-1364 `c5fb8ea` |
| `M36` | 2026-12-16 用户「TG插件的收藏怎么不见了? 他不同于订阅分组,怎么分配功能布局,请重新评估下。」+ 拍板 A | 收藏快捷入口从订阅分组列表末行提升为左栏第二区节头下方的常驻独立行，folder 滚动列表只含「全部订阅 + 真实 folder」；用户确认 A 不破左栏 2 节、不改 `tgMode` / session 真源 | 决策档 `tg-saved-shortcut-layout-reassessment-2026-12-16.md` §7；本文件 §9.14；`subscriptionGroups.ts`；`TgPanel.tsx`；`verify_bug1364_subscription_groups.cjs`；git-bug BUG-1364 `c5fb8ea` |
| `M37` | 2026-12-16 用户「重新扫描订阅 这个按钮功能是不是冲突?或者和别的重复? 是不是直接用收藏换掉? 当前收藏看上去不是很契合布局.」+ 拍板 A | 顶部刷新补订阅频道列表重扫（rev 信号），删节头「重新扫描订阅」按钮，收藏从节头下方上移到节头右侧原按钮位；覆盖 M36 的位置裁定，收藏语义不变；左栏 2 节 / `tgMode` / session 真源不变 | 决策档 `tg-rescan-refresh-consolidation-2026-12-16.md` §7；本文件 §9.14；`TgPanel.tsx` / `MainLayout.tsx` / `useStore.ts`；`verify_bug1364_subscription_groups.cjs`；git-bug BUG-1364 `c5fb8ea` |
| `M38` | 2026-12-17 用户「收藏作为按钮不够明显.」+ 拍板 A（加图标边框） | 收藏入口不改语义与位置，只提升视觉权重：共享 `Button` 的 `size="sm"` + `TONE_VARIANT.subtle`（h-8、有底有框）+ `Bookmark` 前缀图标，保留可见文字与 `channel:<user_id>` 点击路径 | 本文件 §9.14；`docs/standards/ui-entries.md`；`TgPanel.tsx`；`verify_bug1364_subscription_groups.cjs`（M38/S10 + M38/L5 + 4 组 M38 牙齿 + 5/5 self-test）；git-bug BUG-1364 `c5fb8ea` |
| `M39` | 2026-12-17 用户「次工具栏,第一行和2,3行占用高度标准不一致,文档规则,和样式审核都有问题.」+ 拍板 B（紧凑但扩命中区） | 三行视觉行高保持原 token，不统一加高；行内交互按钮用 `.tg-compact-hit` 透明伪元素把命中区扩到 ≥36px，标准登记例外 | 本文件 §9.13；`docs/standards/toolbar-content-standard.md` §3 L6；`docs/standards/style.md` §3；`tg-clean-source-preference-design-2026-12-11.md` §6.1；`TgFilterPanel.tsx`；`styles.css`；`verify_bug1360_toolbar_density.cjs`；git-bug BUG-1360 `f0529bf` |
| `M40` | 2026-12-17 用户补充「频道->内容,视频,链接都有. 链接也是指向视频.」 | 修正 BUG-1376 首轮的 `view.channelId > 0` 误判：真实 Telegram 频道/群 chatId 可为负；探测承载守卫固定 `view.channelId !== 0 && view.messageId > 0`，普通视频与指向视频的链接详情同源恢复探测入口 | 本文件 §9.15；`docs/rules/tg-card-standard.md` §4；`tg-ingest-watermark-ui-unification-2026-12-15.md` §5.2；`TgMediaCard.tsx`；`verify_bug1376_tg_ingest_watermark_ui.cjs`（S10 + 负 chatId 牙齿/真栈）；git-bug BUG-1376 `0af60ab` |
