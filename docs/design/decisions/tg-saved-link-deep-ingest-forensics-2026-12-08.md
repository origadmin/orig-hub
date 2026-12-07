---
status: decided
topic: tg
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08 01:58「TG插件收藏的链接入库逻辑有严重问题,入库没有深入到对应内容,只是浅层的https://t.me/入库,根本没法正确入库. 还有展开https://t.me/XXX显示两遍,展开应该是深入的内容展开.」）
decided-at: 2026-12-08
landed-in: BUG-1269 证据追加 + 阶段推进；代码未动，方案 A/B/C 待拍板
superseded-by: —
scope: TG 收藏（Saved Messages）里 t.me 链接的入库目标与展开形态；只定事实与判据，不在本档直接选方案
enforced-by: 用户拍板前禁止改 `monitor.rs` 自动归档门、`TgPanel.tsx` 入库/展开链；禁止新建重复 BUG；纯链接自动入队仍受 BUG-726 门禁约束，除非用户选 B/C 明确解锁
ref: docs/design/specs/feature-tg.md §9.2/§9.3（频道入库三入口与唯一连接点）；docs/design/decisions/regression-freeze-expansion-2026-12-04.md §一 M3；git-bug BUG-1269（5f358e1）、BUG-726、BUG-544、BUG-769、BUG-1003、BUG-1258
---

# TG 收藏链接：浅层入库与重复展开取证（2026-12-08）

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话 / 时机 |
|---|---|---|---|
| T1 | 不新建缺陷：用户所报与 OPEN 的 `BUG-1269`（5f358e1）同题，原档写「自动/手动路径待分清」；本次事实把问题坐实为「两条路径都有问题」 | 本文 §3；BUG-1269 评论 | 2026-12-08 01:58 报障 |
| T2 | 手动入库有**两条不同目标**：外层收藏消息按钮入队「链接消息本身」（浅），内层链接卡按钮入队「被引用消息的媒体」（深）。用户点的是前者 ⇒ 浅层入库坐实 | 本文 §2-F2/F3；`TgPanel.tsx:2742-2763` / `5157-5184` | 用户原话「入库没有深入到对应内容，只是浅层的 https://t.me/ 入库」 |
| T3 | 展开显示两遍是结构性的：外层 `TgCardDetail` 已渲染 caption，内层 `LinkEmbeds` 用同一 caption 生成标题，再展开才显示深内容；用户要的是一步到深内容 | 本文 §2-F4；`TgMediaCard.tsx:317-321`、`TgPanel.tsx:5308-5315` | 用户原话「展开 https://t.me/XXX 显示两遍，展开应该是深入的内容展开」 |
| T4 | 自动归档纯链接仍被 BUG-726 门禁挡住（`has_media=false` 不入队）；若用户要「发了就自动入库」，必须与 BUG-726 显式冲突确认后才能动 | 本文 §2-F1 / §4-B；`monitor.rs:184-186` | 用户原话「入库逻辑有严重问题」；旧档 `regression-freeze-expansion` M3 |
| `M3` | 旧档结论：链接预览与手动按钮接线实测仍在；自动归档纯链接不入队是历史门禁；A/B 未分清前不动代码。本次新事实把 A/B 扩展为「自动缺失 + 手动外层浅层 + 展开重复」，但冻结纪律继续有效 | `regression-freeze-expansion-2026-12-04.md` §一 M3；本文 §2-F1/F3 | 2026-12-04 03:23 用户 Q2「TG 收藏里的链接现在无法透传缓存」 |

## §1 首报种属

- 层：前端 + 后端都有（前端选错入队目标、后端自动归档门只认 `has_media`）。
- 域：TG 域（收藏 / 频道流 / 查询命中 / `cache_task`），不涉媒体封面与下载行骨架。
- 页面：TG 面板「收藏」（Saved Messages）频道流；查询命中展开卡同构。
- 位置：卡片展开详情内的 `belowCaption` 链接卡；「缓存入库」动作提交处。

## §2 已核实事实

### F1 — 自动归档不处理纯链接（历史门禁，不是本次回退）

`download-engine/crates/orig-media/src/monitor.rs:184-186`：

```rust
// BUG-726：`has_media` 为假的（纯文本 / 纯链接）**只入库、不入队** ——
// 它们没有字节可下，入队只会产出一堆必然失败的任务。
if ch.ingest_target != 0 && it.has_media {
```

纯链接消息 `has_media=false`，只 upsert 到 `media_message`，永不进 `cache_task`。这条链从来没实现过「链接→被引用媒体」的透传（BUG-1269 首报已记）。

### F2 — 外层「缓存入库」入队的是链接消息本身（浅层）

`tauri-shell/src/components/TgPanel.tsx:2723-2763`：

```ts
const target =
  filterCache.kind === 'item'
    ? { chatId: filterCache.item.chatId,
        messageIds: [filterCache.item.messageId],
        groupId: filterCache.item.groupId }
    : { chatId: filterCache.items[0].chatId, messageIds: …, groupId: … }
const res = await enqueueCacheTask({ ...target, ... })
```

收藏消息正文若只有 `https://t.me/<user>/<id>`，`fromLive()` 经 `lib/tgmedia.ts:53` 判成 `type='text'`，但 `submitFilterCache` 仍按 `chatId + messageId` 入队。于是 worker 下载的是**收藏里那条消息**（链接正文），不是链接指向的帖子媒体 —— 与用户所见一致。

### F3 — 内层链接卡才是深入口，且它与 F2 并存

`TgPanel.tsx:5157-5169`（单条）与 `5173-5184`（整组）：

```tsx
onIngest({
  ...fromLive(p.chatId, { ...p.item, id: p.messageId }),
  channelTitle,
})
```

`p` 来自 `GET /api/tg/link` 的 preview，`p.chatId/p.messageId` 是被引用帖子。这条路径目标正确；但它只存在于**展开后的链接卡内部**，用户在外层点「缓存入库」走的是 F2。两条路径同叫「入库」，目标不同，是缺陷的结构源。

### F4 — 重复展开来自嵌套的同一 caption

- `TgMediaCard.tsx:317-321`：外层 `TgCardDetail` 渲染 `caption`。
- `TgPanel.tsx:5308-5315`（频道流）与 `4446-4454`（查询命中）：把 `<LinkEmbeds text={caption} … />` 塞进 `belowCaption`。
- `TgPanel.tsx:5069-5078`：链接卡 `view.title = hitTitleOf({ caption: p.item.caption, … })`；`TgHitUnit.tsx:43-53` 的 `hitTitleOf` 取 caption 首行。

若收藏消息正文就是那条 URL，外层详情显示一次，内层链接卡标题再显示一次；只有继续展开内层 `TgCardDetail` 才出现深内容。用户要的「展开就是深入内容」在当前模板下不可达。

### F5 — 解析器的形状边界

`grammers.rs:2408-2417` 只认 `t.me/<username>/<id>`；裸 `t.me/<user>`、`t.me/c/<internal>/<id>`、邀请链接、`?start=` bot 链接都不解析（`parse_tme_link` 返回 `None`，前端降级为纯文本）。用户给的 `https://t.me/XXX` 是占位写法，真栈复核需要一条实际链接或截图才能判定落在哪一类。

## §3 查重结论

- `BUG-1269`（5f358e1）**OPEN / `stage:记录`**：标题「TG 收藏里的 t.me 链接无法透传缓存（自动/手动路径待分清）」，首报已写明 A（自动缺失）/ B（手动按钮失效）两假设。本次事实同时确认自动路径缺失（F1）与手动外层目标错误（F2），内层按钮接线仍在（F3）。**不新建号**，证据并入该单。
- `BUG-1258`（ec7b0cf）OPEN / `stage:完成`：修正归属入口，与「入库目标/展开形态」不同题，不合并。
- `BUG-726`、`BUG-544`、`BUG-769`、`BUG-1003` 均 CLOSED，但判据都没覆盖「收藏纯链接一步深入库 / 展开只出现一次深内容」，属历史判据缺口，不是新回退。

## §4 方案选项（待拍板，不影响已确认事实）

### A. 只修手动深入库 + 一步展开（推荐）

- 涉及：`TgPanel.tsx::submitFilterCache` 在 `kind:'item'` 且条目正文命中 `t.me/<user>/<id>` 时，先取 `GET /api/tg/link` preview，用 preview 的 `chatId/messageId/album` 替换收藏消息自身作为入队目标；`LinkEmbeds` 不再作为 `belowCaption` 嵌套进外层详情，收口为一层深内容卡。
- 量化：改动只在 TG 域 2 个文件；自动归档门 `monitor.rs:186` 不动；判据覆盖「外层点击入队 id ≠ 收藏消息 id、= preview 消息 id」「展开 DOM 中 URL 文本出现 1 次、深内容出现 1 次」。
- 回归风险：preview 解析失败时须降级为原浅层入库并 toast 说明，不能静默丢；共享模板 `TgCardDetail` 的 `belowCaption` 另有两处调用，需保证其余面不受影响。
- 后果：手动路径一步到位；自动归档仍不处理纯链接（BUG-726 继续有效）。

### B. A + 自动透传

- 涉及：在 A 基础上改 `monitor.rs:184-186`，`has_media=false` 但正文含可解析 t.me 链接时，先 preview 再把被引用媒体入队。
- 量化：新增后端 RPC 调用与失败分支；必须为「无媒体成员的链接不产任务」「解析失败不留空任务」写反向证伪。
- 回归风险：与 BUG-726「纯文本不入队」门禁正面冲突；需明确解锁边界，否则会把文本消息批量变成失败任务。
- 后果：收藏里发链接即自动入库；改动跨 TG 同步链，需独立规格与真栈判据。

### C. B + 全量重构链接卡模板

- 涉及：A+B 再加共享模板层改造，让三面（频道流 / 查询命中 / 链接卡）对深链接只有一张卡、一次展开。
- 量化：触及 `TgMediaCard.tsx` 唯一模板，冻结令 §二「同骨架多对齐上下文」需重新评审。
- 回归风险：最高；任何模板改动会同时影响五面，需完整几何与 presence/absence 判据。
- 后果：最彻底，但不适合作为首轮修复。

推荐 A；B/C 需用户明确解锁 BUG-726 与冻结边界后再排。

## §5 判据最小集（选定方案后写进执行档）

1. presence：外层「缓存入库」捕获的 `POST /api/tg/cache/tasks` 中 `messageIds` 等于 preview 的被引用消息 id，非空、非收藏消息 id。
2. absence：同一批入队里不得出现收藏消息自身的 `messageId`；纯文本无链接仍按原语义。
3. 同域既有能力：`tg-link-ingest` / `tg-link-ingest-group` / `tg-bubble-reingest` 五面动作仍可点且唯一；`tg-link-open-app` 仍跳应用内。
4. 反向牙齿：把目标改回 `filterCache.item.messageId`、把 `LinkEmbeds` 塞回 `belowCaption`、或让 preview 失败静默建任务，判据必须 FAIL + exit 1。
5. 真栈：用用户提供的一条实际 t.me 链接在 bin 上复核，静态字符串不算。
