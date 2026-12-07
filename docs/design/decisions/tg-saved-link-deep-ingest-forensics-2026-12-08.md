---
status: decided
topic: tg
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08 01:58 报障；02:14「726边界是什么? 我的理解中,这部分链接转换只影响t.me/xxx消息,且无额外影响…我要做的肯定一步到位,但是到位如果引起问题,肯定选折中. 你给我的方案完全和需求反着来.」）
decided-at: 2026-12-08
landed-in: BUG-1269 证据追加 + 方案裁定「一步到位优先，触发明确失败条件才折中」；代码按 Full 方案开工
superseded-by: —
scope: TG 收藏（Saved Messages）里 t.me 链接的入库目标与展开形态；说明 BUG-726 门禁边界，定 Full/Fallback 两档与退化条件
enforced-by: 改动只认「正文含可解析 t.me/<username>/<id> 深链」的消息；普通纯文本、`t.me/c/...`、邀请链接、`?start=` bot 链接一律不触发转换；Full 若真栈触发本文 §5 的失败条件，才退到 Fallback
ref: docs/design/specs/feature-tg.md §9.2/§9.3（频道入库三入口与唯一连接点）；docs/design/decisions/regression-freeze-expansion-2026-12-04.md §一 M3；git-bug BUG-1269（5f358e1）、BUG-726（969c919）、BUG-544、BUG-769、BUG-1003、BUG-1258
---

# TG 收藏链接：浅层入库与重复展开取证（2026-12-08）

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话 / 时机 |
|---|---|---|---|
| T1 | 不新建缺陷：用户所报与 OPEN 的 `BUG-1269`（5f358e1）同题，原档写「自动/手动路径待分清」；本次事实把问题坐实为「两条路径都有问题」 | 本文 §3；BUG-1269 评论 | 2026-12-08 01:58 报障 |
| T2 | 手动入库有**两条不同目标**：外层收藏消息按钮入队「链接消息本身」（浅），内层链接卡按钮入队「被引用消息的媒体」（深）。用户点的是前者 ⇒ 浅层入库坐实 | 本文 §2-F2/F3；`TgPanel.tsx:2742-2763` / `5157-5184` | 用户原话「入库没有深入到对应内容，只是浅层的 https://t.me/ 入库」 |
| T3 | 展开显示两遍是结构性的：外层 `TgCardDetail` 已渲染 caption，内层 `LinkEmbeds` 用同一 caption 生成标题，再展开才显示深内容；用户要的是一步到深内容 | 本文 §2-F4；`TgMediaCard.tsx:317-321`、`TgPanel.tsx:5308-5315` | 用户原话「展开 https://t.me/XXX 显示两遍，展开应该是深入的内容展开」 |
| T4 | 自动归档纯链接仍被 BUG-726 门禁挡住；但门禁原本覆盖**所有** `has_media=false` 消息，不是只为 t.me 设计。按「可解析 t.me 深链」单独开一条窄通道，不影响普通文本 | 本文 §2-F1 / §4；`monitor.rs:184-186`、BUG-726 原文 | 用户 02:14「726边界是什么? …这部分链接转换只影响t.me/xxx消息,且无额外影响」 |
| `M3` | 旧档结论：链接预览与手动按钮接线实测仍在；自动归档纯链接不入队是历史门禁；A/B 未分清前不动代码。本次新事实把 A/B 扩展为「自动缺失 + 手动外层浅层 + 展开重复」，但冻结纪律继续有效 | `regression-freeze-expansion-2026-12-04.md` §一 M3；本文 §2-F1/F3 | 2026-12-04 03:23 用户 Q2「TG 收藏里的链接现在无法透传缓存」 |
| T5 | **用户推翻 A/B/C 排序**：目标必须一步到位；折中只允许在 Full 真栈触发明确失败条件时采用。原「推荐最小 A」的写法与需求相反，作废 | 本文 §4（Full 为首选 / Fallback 为退化）；本文 §5 退化条件 | 用户 02:14「我要做的肯定一步到位,但是到位如果引起问题,肯定选折中. 你给我的方案完全和需求反着来.」 |
| T6 | Full 落地：前端新增 `singleTmeLinkOf` / `useTmeLinkPreviews` / `previewCacheItems`，外层入库改走被引用媒体；后端新增 `first_tme_deep_link` 与自动归档窄分支。`cargo check -p orig-media`、`tsc --noEmit`、14 项静态/牙齿/真栈判据全绿 ⇒ 不触发 §5.6 退化条件，Full 保持生效 | `login.rs`、`monitor.rs`、`TgPanel.tsx`、`verify_bug1269_deep_link_ingest.cjs`；本文 §6 | 2026-12-08 实现与验收 |
| T7 | 展开复现时浅 URL 仍出现 2 次：第 2 次来自深卡新加的「来源 URL」行，而外层折叠行标题本身就是那一条 URL。撤掉来源行，保留折叠行标题这**唯一一次**出现；深内容卡仍一步展开 | `TgPanel.tsx::LinkEmbeds` 的 `belowCaption`；判据 R2 `shallowCount === 1` | 真栈 CDP 首轮 `shallowCount=2` FAIL，撤行后 14/14 PASS |
| T8 | 用户追问「之前范围的问题仍然没有解决吧? 现在又多了预览. 这些在规则上怎么入库?」⇒ 复核坐实**规则命中面漏改**：`TgHitDetail` 仍是浅层入库 + `belowCaption` 嵌套展开。补 `HitDetailPane` 与频道流共用 `useDeepLinkIngestTarget`。**本节点末尾的「规则关键词改取原收藏链接」结论已被 `M9` 推翻，禁止再按它改代码** | `TgPanel.tsx::HitDetailPane`；本文 §7；判据 S7/S8/T5/T6/R5–R7 | 用户 2026-12-08 02:48 质疑 |
| `M9` | **用户裁定标题与规则关键词都要回到普通内容口径**：① 标题取深内容剧名（后端 `clean_title` 同口径），不是浅层 URL、不是「剧情简介：」引导行，折叠行与展开态共用同一个标题且只渲染一次；② 收集规则关键词禁止塞收藏链接——`sourceLinkUrl`/`ruleKeywordSource` 全部移除，回到 `finalTitle` 拆分词（多段⇒空=不建规则）；③ 入库 `titleHint`/`seriesHint` 用清洗后的剧名，不得把整段 caption 带进剧集名。T7 的「浅 URL 保留 1 次」同步作废，改为 **0 次** | `TgPanel.tsx::cleanCardTitle`/`deepCardTitle`/`FeedItem.ingestTitle`/`HitRowWithDeep`，`TgMediaCard.tsx::hideTitle`；本文 §8；判据 S8/S9/T6/T7/R2/R4–R9 | 用户 04:32「链接的标题显示有问题…和普通内容规则一样,而不是破坏性的链接错误进入筛选.这是基础逻辑吧?」；25/25 PASS |
| `M10` | **用户 04:50 再次否定提问方式并给出真因**：t.me 帖子链接确实在收藏正文里、前面的说明「不一定有」，格式来源从未更新——是我自己把 `singleTmeLinkOf` 写成「正文恰好一条链接」的窄正则，把带说明的真实收藏消息漏出深链路径，它们仍按普通消息入库浅层链接，于是剧名/集号/规则全错。放宽为「正文含唯一可解析帖子链接」即深链；标题真源 = 收藏说明（`titleFromCaption`），无说明才退回被引用正文；入库 `ingestTitle` / 展开标题 / 折叠标题 / 规则关键词四者同源 | `TgPanel.tsx::singleTmeLinkOf`/`titleFromCaption`/`useDeepLinkIngestTarget`/`previewCache*`，`verify_bug1269_deep_link_ingest.cjs` S10/T8/R4/R8/R9；本文 §9 | 用户原话「t.me 帖子链接有, 前面的不一定有,中间没有更新过. 也许是你中间的变更」；27/27 PASS |

## §1 首报种属

- 层：前端 + 后端都有（前端选错入队目标、后端自动归档门只认 `has_media`）。
- 域：TG 域（收藏 / 频道流 / 查询命中 / `cache_task`），不涉媒体封面与下载行骨架。
- 页面：TG 面板「收藏」（Saved Messages）频道流；查询命中展开卡同构。
- 位置：卡片展开详情内的 `belowCaption` 链接卡；「缓存入库」动作提交处。

## §2 已核实事实

### F1 — BUG-726 的边界（用户直接问）

BUG-726（969c919）原文写得很清楚，它修的是两件事：

1. **显示侧**：`grammers.rs::media_item_of` 过去无附件就 `return None`，纯链接消息整条消失；修复后只要有正文就照常返回，`has_media=false`。
2. **入队侧**：`monitor.rs` 加 `it.has_media` 门禁 —— 纯文本 **没有字节可下**，入队只会产出必然失败的任务。这条门禁的原文边界是「`has_media=false` 的（纯文本 / 纯链接）只入库、不入队」，**它不是「t.me 专用」门禁，而是所有无附件消息的总闸**。

所以用户说的「只影响 t.me/xxx 消息、无额外影响」**不能原样成立**：如果直接删掉 `has_media` 门禁，普通纯文本也会被入队。但用户的方向是对的 —— 可以加一条**窄于原门禁的例外**：

```
if ch.ingest_target != 0 {
    if it.has_media { enqueue it }
    else if caption 含可解析 t.me/<username>/<id> { preview → enqueue 被引用媒体 }
    // 其余 has_media=false 继续不入队（BUG-726 原义不变）
}
```

这条例外只吃「有可解析深链」的纯文本消息；其它纯文本一行不动。这就是 726 的真实边界与本次可安全扩展的边界。

### F2 — 外层「缓存入库」入队的是链接消息本身（浅层）

`TgPanel.tsx:2723-2763` 的 `submitFilterCache` 对 `kind:'item'` 一律入队 `filterCache.item.chatId + messageId`。收藏消息正文若只有 t.me 链接，`fromLive()` 经 `lib/tgmedia.ts:53` 判成 `type='text'`，但 `submitFilterCache` 仍按原消息入队 ⇒ worker 下的是链接正文，不是链接指向的帖子媒体。

### F3 — 内层链接卡才是深入口，且它与 F2 并存

`TgPanel.tsx:5157-5169`（单条）与 `5173-5184`（整组）用 `GET /api/tg/link` 的 preview（`p.chatId/p.messageId`）入队，目标正确；但它只存在于展开后的链接卡内部。两条路径同叫「入库」，目标不同，是缺陷的结构源。

### F4 — 重复展开来自嵌套的同一 caption

- `TgMediaCard.tsx:317-321`：外层 `TgCardDetail` 渲染 `caption`。
- `TgPanel.tsx:5308-5315`（频道流）与 `4446-4454`（查询命中）：把 `<LinkEmbeds text={caption} … />` 塞进 `belowCaption`。
- `TgPanel.tsx:5069-5078`：链接卡 `view.title = hitTitleOf({ caption: p.item.caption, … })`；`TgHitUnit.tsx:43-53` 取 caption 首行。

浅层 URL 因此出现两次；深内容要再展开一次才见。

### F5 — 解析器的形状边界

`grammers.rs:2408-2417` 只认 `t.me/<username>/<id>`；裸 `t.me/<user>`、`t.me/c/<internal>/<id>`、邀请链接、`?start=` bot 链接都不解析。用户给的 `https://t.me/XXX` 是占位写法；真栈复核需要一条实际链接或截图才能判定落在哪一类。

## §3 查重结论

- `BUG-1269`（5f358e1）**OPEN / `stage:方案评审`**：标题「TG 收藏里的 t.me 链接无法透传缓存（自动/手动路径待分清）」。本次事实确认自动路径缺失（F1）与手动外层目标错误（F2），内层按钮接线仍在（F3）。**不新建号**。
- `BUG-1258`（ec7b0cf）OPEN / `stage:完成`：修正归属入口，与「入库目标/展开形态」不同题，不合并。
- `BUG-726`（969c919）CLOSED：显示侧修复继续有效；入队侧门禁按 F1 的窄例外扩展，不是推翻。
- `BUG-544`、`BUG-769`、`BUG-1003` 均 CLOSED，判据都没覆盖「一步深入库 / 展开只出现一次深内容」，属历史判据缺口。

## §4 已裁定方案（用户 02:14）

### Full（首选，用户已裁定「一步到位」）

- 涉及：`TgPanel.tsx`（外层入库目标 + 展开形态）、`monitor.rs`（自动归档窄例外）、`orig-media` 新增可复用深链解析函数。
- 量化：改动 4 个文件内；自动归档只多一条 `t.me` 深链分支，其它 `has_media=false` 消息行为逐字不变。
- 形态：一次展开直接显示被引用消息的深内容卡（URL 浅层文本不重复出现）；外层「缓存入库」与自动归档均入队被引用媒体；失败时保留原消息且 toast/日志说明，不静默丢。
- 回归风险：preview RPC 失败/超时；被引用消息无媒体成员；链接自指造成循环；同一帖子重复入库。四条都由 §5 判据封死，不是靠「不动」回避。
- 后果：一步到位；用户明确说「到位如果引起问题，肯定选折中」⇒ 退化条件写在 §5，不临场拍脑袋。

### Fallback（仅当 Full 触发 §5 任一失败条件）

- 涉及：保留 Full 的一步展开；自动归档退回 BUG-726 原门禁，只修手动外层入库目标。
- 量化：少改 `monitor.rs` 一个分支；手动仍深入，自动仍需用户点一次。
- 后果：功能不完整但无失败任务；只在真栈证据触发退化条件时启用，并回写本文 + git-bug 留痕。

## §5 判据与退化条件

1. presence：外层「缓存入库」捕获的 `POST /api/tg/cache/tasks` 中 `messageIds` = preview 被引用消息 id（或 album 全体成员），非空、非收藏消息 id。
2. absence：同批不得出现收藏消息自身 `messageId`；普通纯文本消息不得产生任何任务（BUG-726 原义）。
3. 同域既有能力：`tg-link-ingest` / `tg-link-ingest-group` / `tg-bubble-reingest` 五面动作仍唯一可点；`tg-link-open-app` 仍应用内定位。
4. 展开形态（`M9` 修正）：展开后 DOM 中浅层 URL 文本出现 **0 次**，深内容 caption 出现 **1 次**；标题只渲染一次且为深内容剧名。T7 原写的「URL 保留 1 次」已作废。
5. 反向牙齿：把目标改回收藏消息 id、把 `LinkEmbeds` 塞回 `belowCaption`、或删掉普通文本的 `has_media` 门禁，判据必须 FAIL + exit 1。
6. **退化条件（触发任一即转 Fallback）**：preview 连续失败率 >0（在测试夹具上）；被引用消息无媒体成员却产出任务；自指链接造成重复任务；普通纯文本被入队。
7. 真栈：用用户提供的一条实际 t.me 链接在 bin 上复核，静态字符串不算。

## §6 落地与证据（2026-12-08）

- **前端**（`tauri-shell/src/components/TgPanel.tsx`）：
  - `singleTmeLinkOf()` 只认正文恰好是一条 `t.me/<user>/<id>` 的收藏消息；普通 caption 夹带链接继续走原嵌套链接卡。
  - `useTmeLinkPreviews()` 是预览唯一取数处，气泡与链接卡共用同一份 `previews`，外层入库与展开卡不可能出现两个目标。
  - `previewCacheItems()` / `previewCacheSingle()` 过滤无媒体成员；单条入库优先「被引用帖子本身」，album 才走整组。
  - 外层「缓存入库」的 `onClick={handleCacheIngest}` 改为 `resolveDeepTarget()` → 被引用媒体；preview 未回时点击再解析一次，仍解不出只显示 `tg.linkNoMedia`，不静默入队浅层消息。
  - `LinkEmbeds` 新增 `variant='replacement'`：单链接消息展开默认就是深内容展开态，不再把同一 caption 塞进 `belowCaption` 形成第二次展开；浅层 URL 只在折叠行标题出现一次（T7）。
  - 自指链接（`p.chatId === m.chatId && p.messageId === m.messageId`）不产目标；`tg-link-ingest` / `tg-link-ingest-group` / `tg-link-open-app` / `tg-bubble-reingest` 入口保留。
- **后端**（`download-engine/crates/orig-media/src/{login.rs,monitor.rs}`）：`first_tme_deep_link()` 只认公开帖深链，`t.me/c/...`、预览页、邀请与 bot 链接都不触发；`monitor.rs` 保留 `it.has_media` 总闸，只在 `has_media=false` 且命中深链时 preview 并入队被引用媒体，自指 / 无媒体 / 解析失败均只记日志不产任务。
- **判据**（`tauri-shell/verify/verify_bug1269_deep_link_ingest.cjs`）：静态 S1–S6 + 牙齿 T1–T4 + 真栈 R1–R4，共 **14 passed / 0 failed**。R4 捕获的真实 POST body 为 `chatId=-100777`、`messageIds=[100,101]`，不含收藏消息 `424242:9001`。首轮 R2 曾因新增来源行出现 `shallowCount=2`（T7），撤行后复跑全绿。
- 编译：`cargo check --manifest-path download-engine/Cargo.toml -p orig-media --lib` 与 `tauri-shell/node_modules/.bin/tsc --noEmit --project tauri-shell/tsconfig.json` 均无错误（仅有仓库既有 warning）。
- 未触发 §5.6 任一退化条件 ⇒ **Full 保持生效，不启用 Fallback**；用户按编号在 bin 上签收后再 close。

## §7 规则面如何入库（2026-12-08 用户追问后的设计补全）

规则口径先说清：规格 `feature-tg.md §9.3` 明确「规则只筛监控频道」「命中≠入库，入库必须显式勾选 + 入库」。`preview` 只是解析 `t.me/<user>/<id>` 被引用消息的取数手段，**不是新的入库面、也不让规则自动入库**；未监控频道仍不产生命中。`store::tests::filter_matches_caption_only` 是这条口径的行为证据。

1. **三面同一目标**：频道流气泡、收集规则命中行、查询命中行（后两者共用 `TgHitDetail`）现在都走 `useDeepLinkIngestTarget`。命中面由 `HitDetailPane` 承接：单链接消息展开一步到深内容，外层「缓存入库」入队 preview 的被引用媒体（album 全体有字节成员），普通消息逐字保留原模板。
2. **规则关键词（`M9` 推翻本节原结论）**：`sourceLinkUrl` / `ruleKeywordSource` 全部移除。深链入库与普通内容共用 BUG-484「标题即筛选」：`ruleKeywordDefault = finalSegments.length <= 1 ? finalTitle : ''`。带消息号的链接是死链，塞进筛选属于破坏性错误；用户仍可在弹窗改写或清空（空 = 不建规则）。
3. **自动归档**：`monitor.rs` 的 `ingest_target != 0` 分支保持 BUG-726 总闸，只对可解析深链开窄例外，入队被引用媒体；普通纯文本仍只入库、不入队。
4. **判据（`M9` 更新）**：S7/S8/S9 + T5/T6/T7 锁住规则面不是第二套浅层逻辑、关键词不塞链接、标题同源；R1–R9 真栈验证两态标题、POST 目标与 `titleHint` 均为深内容剧名。合计 **25 passed / 0 failed**（静态 16 + 真栈 9）。
5. 全量 Rust 库单测由 agent 本机执行：`cargo test -p orig-media --lib` = **537 passed / 0 failed**（含新增 `first_tme_deep_link_scope_is_narrow_bug1269`）。

## §8 标题与规则关键词回归普通口径（`M9`，2026-12-08 04:32 用户裁定）

用户原话：「链接 的标题显示有问题，入库的『收集规则关键词』两个都有问题，还是没抓住问题的核心」，并明确「和普通内容规则一样，而不是破坏性的链接错误进入筛选」。

**核心判据**：深链入库只是把「入队哪条消息」换成被引用媒体，**不得改写内容的标题语义与规则语义**。此前把收藏链接塞进标题和关键词，等于让一条带消息号的死链进入筛选。

| 项 | 错值（T7/T8 时代） | `M9` 正确值 | 真源 |
|---|---|---|---|
| 折叠行标题 | 浅层 `https://t.me/<user>/<id>` | 深内容剧名 | `deepCardTitle()` |
| 展开标题 | 裸取 `caption` 首行（「剧情简介：」） | 同上，且只渲染一次 | `cleanCardTitle()` + `TgMediaCard.hideTitle` |
| 入库标题 / 剧集名 | 整段 caption（含 emoji / 引导行） | 清洗后剧名 | `FeedItem.ingestTitle` → `defaultName` → `titleHint`/`seriesHint` |
| 收集规则关键词 | 原收藏链接 URL | 标题拆分词（多段⇒空=不建规则） | `ruleKeywordDefault`，与普通内容逐字同构 |

**落点**：
- `TgPanel.tsx::cleanCardTitle()` 与后端 `routes.rs::clean_title` 同口径：删 URL / `t.me` 词 / emoji / 书名号，保留字母数字与允许标点；`TITLE_LEAD_RE` 跳过「剧情简介：」「标签：」等引导行。两态标题都由 `useDeepLinkIngestTarget().deepTitle` 出，不各取一次。
- `TgPanel.tsx::HitRowWithDeep` 把 deep 解析上移到命中折叠行，`HitDetailPane` 接收同一份 `deep`；否则规则面折叠行永远残留一次裸 URL。
- `TgMediaCard.tsx::hideTitle` 让 replacement 深卡不重复渲染标题；页面内 `tg-card-title` 恒 1 个。
- `previewCacheItems` / `previewCacheSingle` 移除 `sourceLinkUrl` 注入，改带 `ingestTitle`；`FilterCacheDialog` 删除 `ruleKeywordSource` prop。

**判据反转**：S8 从「关键词=原链接」反转为「关键词只取标题拆分词且无链接污染」；R2/R5 从「浅 URL 1 次」改为「0 次」；R4/R6 捕获 POST body 断言 `titleHint`/`seriesHint` = `BUG1269深内容剧名EP7 原档无二次水印`（原为整段 caption）；新增 R8/R9 读真实 DOM 标题与标题元素数量。静态 16 + 真栈 9 = **25 passed / 0 failed**。

## §9 深链识别过窄：真正让后续规则全错的根因（`M10`，2026-12-08 04:50）

用户原话：「t.me 帖子链接有，前面的不一定有，中间没有更新过。也许是你中间的变更。」并明确反对继续追问格式——格式、来源、内容本来就清楚。

**根因**：前端 `singleTmeLinkOf` 被我写成 `/^https?:\/\/...\/<id>$/` —— 只有「正文恰好是一条链接」才算深链。真实收藏消息里链接存在，但前面可能带说明、也可能不带。带说明的那些全部落到普通入库路径：入队收藏消息自身（浅层），于是标题是 URL、剧名错、集号错、收集规则关键词也跟着错。后端 `login.rs::first_tme_deep_link` 一直是在正文任意位置查找 marker，只有前端漏了这一半。

**修正**：
1. `singleTmeLinkOf` 改为取正文中**唯一一条**可解析帖子链接（`TME_LINK_RE` 去重后 `length === 1`）；多条链接仍退回原嵌套链接卡。
2. 新增 `titleFromCaption()`：逐行按后端 `clean_title` 口径清洗、跳过引导行、取第一条有效行。收藏正文与被引用正文共用它，不另造算法。
3. 标题真源优先级：`titleFromCaption(收藏正文)` → `deepCardTitle(被引用 preview)` → 文件名 / `#id`。`useDeepLinkIngestTarget().deepTitle` 同时供折叠行、展开卡；`ingestTitle` 随 `previewCacheItems/Single` 下传给 `FilterCacheDialog.defaultName` → `titleHint`/`seriesHint`。判断与入库走同一份。
4. 收集规则关键词保持 M9 的普通口径（标题拆分词），不再随链接形态分叉。

**判据**：S10 + T8 锁住识别放宽；R4/R6 捕获 POST 断言 `titleHint` = 收藏说明剧名而非 URL；R8/R9 断言两态标题同源。静态 18 + 真栈 9 = **27 passed / 0 failed**。
