---
status: decided
author: AI（架构会话）
date: 2026-12-15
topic: ux
module: shell
decided-by: 用户（2026-12-15「一个视频为什么出现2个入库按钮? 还有普通频道->数据点进去为什么就没有水印检测了? 水印检测的逻辑大致正确,但是功能布局,显示,都有问题. 这些都需要重新评估,设计.」）
decided-at: 2026-12-15
landed-in: 代码位置（见 §5：TgPanel.tsx / TgMediaCard.tsx / domains/tg/ingestActionSelection.ts / components/tg/TgWatermarkProbe.tsx）
superseded-by: —
scope: TG 内容单元入库动作收敛到单一主动作；普通频道内容详情补齐水印检测入口与判定显示
enforced-by: 改 TG 卡片动作槽或水印探测入口前先对齐 §3
ref: git-bug BUG-1376；docs/rules/tg-card-standard.md；docs/design/specs/feature-watermark-blacklist.md §14
---

# TG 内容单元入库动作与水印探测入口收敛（BUG-1376）

## 0. 一屏速查

| 用户报障 | 根因落点 | 裁定 |
|---|---|---|
| 一个视频出现「缓存入库」「整组入库」两颗按钮 | `TgPanel.tsx::MessageBubble.fixedIngest` 在 `replacement.group` 存在时同时渲染单条与整组；单条按钮的点击实现又调用 `onLinkIngestGroup(replacement.group)`，两颗按钮写同一组消息号 | 一个内容单元只保留一颗主入库动作；相册只显示「整组入库」，单条只显示「缓存入库」 |
| 普通频道内容详情没有水印检测 | 探测入口只挂在 `FilterCacheDialog` 与媒体库 `ItemEditDialog`；频道流 `TgCardDetail` 没有入口 | 普通频道视频详情常驻「检测水印候选」，复用既有 `/api/tg/monitor/probe` 与 BL15 组合判定 |
| 水印布局 / 显示有问题 | 判定语义已按 BL15 修正，但入口分散、未入库内容没有承载面 | 判定文案固定为 0=未确认 / 1=官方水印 / 2=污染水印；OCR 文字逐条显示名单态，未读出文字不写成「无水印」 |

## 1. 现象与证据

- 用户截图可见一行三颗按钮：`缓存入库`、`整组入库`、`应用内打开`。位置与 `TgCardRow` 的 `primaryAction` + `tail` 固定槽一致。
- `TgPanel.tsx:5699-5724`：深链解析出 `replacement.group` 时，`tg-link-ingest` 与 `tg-link-ingest-group` 同时渲染。
- `TgPanel.tsx:5707-5712`：前一颗按钮在 `replacement.group` 存在时直接调用 `onLinkIngestGroup(replacement.group)`，与后一颗按钮写入同一目标。
- `TgPanel.tsx:5342-5364`：`LinkEmbeds` 详情动作区亦并列渲染 `onIngest` 与 `onIngestGroup`。
- `TgPanel.tsx` 仅在入库弹窗挂载 `tg-filter-cache-probe-button`；频道流 `TgCardDetail` 未接 `probeTgHit`。

## 2. 查重

| 既有编号 | 关系 |
|---|---|
| BUG-1313 / BUG-1314 | 解决「深链卡片不画第二张卡、按钮固定在行槽」，其验收仍要求单条与整组两颗并存。本次只推翻「并存」这一条，保留单外壳与固定槽。 |
| BUG-1362 / BUG-1373 | 解决水印组合判定与标示文案；本次只补入口与承载面，不改判定语义。 |
| BUG-1374 / BUG-1375 | 入库目标与删除幂等，跟本次动作槽布局无关。 |

## 3. 设计判据

### 3.1 入库动作收敛

| 判据 | 标准 |
|---|---|
| U1 | 新增纯函数 `selectIngestActions({ hasSingle, groupSize })`：`groupSize > 1` 时返回 `{ single: false, group: true }`；否则 `hasSingle` 时返回 `{ single: true, group: false }`；两者都不具备时返回 `{ single: false, group: false }`。 |
| U2 | `MessageBubble.fixedIngest` 与 `LinkEmbeds.actions` 必须共用 U1，不得各自写条件。 |
| U3 | 相册单元只有「整组入库」；单条单元只有「缓存入库」。同一 `[data-card-shell="row"]` 内 `data-card-action="ingest"` 与 `data-card-action="ingestGroup"` 的合计恒为 1（未登记且可入库时）。 |
| U4 | 展开详情不重画入库按钮；入口坐标与展开前一致。BUG-1313/1314 的单外壳、固定槽约束不变。 |

### 3.2 水印探测入口与显示

| 判据 | 标准 |
|---|---|
| W1 | 普通频道中 `type === 'video'` 的 `MessageBubble` 详情段挂载唯一探测入口 `tg-channel-watermark-probe`，点击调用 `probeTgHit(chatId, messageId)`。 |
| W2 | 探测结果按 `deriveWatermarkVerdictFromStates(states, ocrOk)` 计算：OCR 不可用或没有确定证据时为 0；任一污染名单为 2；非空且全部官方名单为 1。 |
| W3 | 判定节点 `tg-channel-watermark-verdict` 只显示 `官方水印` / `污染水印` / `未确认` 三种文案；`0` 与「OCR 未读出文字」不得写成「无水印」。 |
| W4 | OCR 识别文字逐条显示名单态：污染 / 官方 / 未确认；没有文字时显示 `tg.probeNoText`。 |
| W5 | 探测失败只提示原因，不改变已有标签与入库动作；探测在途按钮禁用并显示 `检测中…`。 |

## 4. 不做的事

- 不改后端探测算法、名单写入逻辑、`media_item.watermark_verdict` 的写路径。
- 不在频道详情里新增第二套水印登记表单；需要改名单仍到既有入库前探测面板或媒体库条目编辑面。
- 不改相册成员的单层网格、媒体点击看图/播放、跳转降级等既有裁定。
- 不把「在 TG 中查看」提升为主按钮；它继续留在 `tail` 修补位。

## 5. 代码落点

| 落点 | 变更 |
|---|---|
| `tauri-shell/src/domains/tg/ingestActionSelection.ts` | 新增 U1 纯函数，供面板与 verifier 共用。 |
| `tauri-shell/src/components/TgPanel.tsx` | `MessageBubble.fixedIngest` 与 `LinkEmbeds.actions` 走 U1；`MessageBubble` 详情注入水印探测组件。 |
| `tauri-shell/src/components/tg/TgMediaCard.tsx` | `TgCardDetail` 增 `watermarkProbe` 内容槽，位于文件名字段与动作行之间，不新增按钮形态。 |
| `tauri-shell/src/components/tg/TgWatermarkProbe.tsx` | 新增探测按钮 / 结果 / 判定 / OCR 文字列表的承载组件。 |
| `docs/rules/tg-card-standard.md` | §4 动作标准改为「一个内容单元一颗主入库动作」；保留 BUG-1313/1314 的单外壳与固定槽条款。 |
| `tauri-shell/verify/verify_bug1376_tg_ingest_watermark_ui.cjs` | 新增静态 + 真 DOM + teeth 判据。 |
| `tauri-shell/verify/verify_bug1313_1314_single_card.cjs` | R3/R7 从「两颗入库按钮各一次」改为「合计一次、相册只留整组」。 |

## 5.1 2026-12-17 复报扩围（BUG-1376）

用户复报「频道->收藏->内容,看了下没有水印检测」推翻首轮 W1 的窄口径（仅普通频道单条视频详情）。根因不是漏挂一颗按钮，而是探测入口被放在 `MessageBubble` 的 `sourceUrl === false` 分支：收藏深链、筛选/查询命中与相册成员走另外三条详情路径，全部没有承载面。

修正后的判据 W1′：**水印探测是内容详情模板 `TgCardDetail` 的固有能力**，凡 `view.type === 'video'` 均自动渲染 `TgWatermarkProbe`；集合入口不再传 `watermarkProbe` ReactNode，相册视频成员在展开详情内逐个挂载并以 `#messageId` 区分。W2–W5 的判定语义、文案与失败处理不变。

验收扩展：`verify_bug1376_tg_ingest_watermark_ui.cjs` 增加 S7–S9 静态与 R4–R5 真栈；装回「深链无探测 / 模板不自带探测」旧形态必须 FAIL + exit 1。

## 5.2 2026-12-17 负 chatId 复报修正（BUG-1376 / M40）

用户补充「频道->内容,视频,链接都有. 链接也是指向视频.」后，真栈审计普通频道展开详情：视频缩略图 URL 带 `channelId=-1001102281440`，详情已展开但没有 `tg-channel-watermark-probe`。根因不是入口分支，而是 5.1 落点内的承载守卫 `view.channelId > 0`；Telegram 频道/群 id 可为负，正数守卫把真实频道视频误判成无会话 id。

判据 W1″：承载条件固定为 `view.channelId !== 0 && view.messageId > 0`，只排除零值，不按符号过滤；普通视频、指向视频的链接替换卡、收藏深链、筛选/查询命中与相册视频成员全部复用同一模板，入口不按来源分叉。

验收扩展：`verify_bug1376_tg_ingest_watermark_ui.cjs` 增加 S10、负 chatId 夹具与 T2 旧守卫反向；旧实现 11/13 红、装回 `view.channelId > 0` 的牙齿 T2 必红且 exit 1。修复后静态 13/13、teeth 16/16、live 18/18；S5 指纹 `1174930efd0196ec751e717197c16834931917363a5ca0777a6ee78f02d26779` → 突变 `8b4f6c3cea20b0e7dce18e0fed22d42c3b81501744c833f1d328132af3027a47` → 原位恢复同指纹并复绿。

## 6. 验收判据

- S1 源码中不存在 `fixedIngest` 同时渲染两颗入库按钮的分支，`LinkEmbeds` 同口径。
- S2 纯函数夹具：单条 → 单条；相册 → 整组；无目标 → 无按钮；旧「并存」夹具必须 FAIL。
- R1 真 DOM：视频详情出现 `tg-channel-watermark-probe`；点击后显示判定节点。
- R2 真 DOM：深链相册行内入库动作合计 1，展开前后坐标差 ≤ 2px。
- T1 装回旧实现（并存 / 不挂探测入口）⇒ 对应判据 FAIL + exit 1。
- 真机终验仍以用户双击 `bin/orig-hub.exe` 为准；dev 5180 只作功能闸门。

## 讨论节点台账

| 代号 | 时机 | 结论 | 落点 |
|---|---|---|---|
| M1 | 2026-12-15 用户附图与「一个视频为什么出现2个入库按钮」 | 两颗按钮写入同一组消息号，属于同一动作的重复入口；收敛为一颗主动作 | 本文 §3.1；`ingestActionSelection.ts`；`TgPanel.tsx` |
| M2 | 2026-12-15「普通频道->数据点进去为什么就没有水印检测了」 | 频道详情缺少承载面；复用既有 probe 端点与 BL15 判定，不另造算法 | 本文 §3.2；`TgWatermarkProbe.tsx`；`TgMediaCard.tsx` |
| M3 | 2026-12-15「功能布局,显示,都有问题. 这些都需要重新评估,设计」 | 先固化入口与显示判据，再按判据改代码；不靠单颗按钮的局部补丁收口 | 本文全文；`verify_bug1376_tg_ingest_watermark_ui.cjs` |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-15 | 用户附图与三点反馈，建立 BUG-1376 与本设计档 | git-bug `0af60ab`；本文 §1 |
