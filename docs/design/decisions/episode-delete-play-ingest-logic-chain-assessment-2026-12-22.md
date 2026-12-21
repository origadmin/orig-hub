---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-22
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-22 拍板 R-A 全链根治（R-B 只修症状仍缺真源、R-C 只判据不解决当前卡住问题）
decided-at: 2026-12-22
landed-in: tauri-shell/src/domains/media/episodeSlot.ts；tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/components/media/SeriesDetail.tsx；docs/standards/feature-contract/examples/media-episode-slot.contract.json；tauri-shell/verify/verify_episode_slot_logic_chain.cjs
scope: 用户报「错误集无法删除 / 播放出现 E3X2 仍播放 / 想删集点删除剧集导致全局误删」三问题；覆盖删除集、删除剧集、播放序列、入库落位、切分 part 五条链的真源一致性，不含单条 UI 样式
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py
ref: docs/design/specs/feature-tg.md §9.10.4；docs/design/specs/feature-content-types.md；git-bug BUG-1393 `a0f5b6d`、BUG-1356 `db6ec49`、BUG-1195 `2fa2c6c`、BUG-1051、BUG-414 `33838a2`
created: 2026-12-22
---

# 删集 / 播放 E3X2 / 删剧误删全局 三问题逻辑链评审（2026-12-22）

> 用户原话：
> 1. 「错误集无法删除.」
> 2. 「随上一条,播放出现了E3X2,仍然出现播放,入库逻辑错误,整条逻辑链错乱. 基础逻辑不完整,重新梳理检测.」
> 3. 「想删集,点了删除剧集,全局被错误删除了,这是设计逻辑不严谨和错误导致的用户操作流程导致的严重错误.」
>
> 用户定性：**基础逻辑不完整，整条逻辑链错乱** ⇒ 命中 `multi-review.md` T2（整体设计裁定）+ T3（判据假绿：BUG-1356 声称「附带内容不进播放列表」全绿，真库 PT 分集仍被播放）。三视角独立评审，判据先行，**本档不直接改产品代码**。

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T2 整体设计裁定 + T3 判据假绿 |
| 用户原话 | 「错误集无法删除」「播放出现了E3X2,仍然出现播放」「想删集,点了删除剧集,全局被错误删除了」「基础逻辑不完整,重新梳理检测」 |
| 真库现场 | 剧 1541《神王：淫座》S1E3 两条分集：`ep2762 part=1 item4707 main 720`、`ep2763 part=2 item4476 pt 464`；全库仅 3 条 part>0 分集（另条 1494 E1 part1） |
| 操作日志 | shell-client.log 2026-12-21T17:56:38 `ingest.dialog.open intent=reingest count=4` → 17:56:57 `submit mode=byTitle numbered=4` → 4 条 move-slot 到剧 1541 E1/E2/E3/E4；18:00:17/18:00:21 播放 `item4476(pt)` 两次（E3X2 实锤） |
| 取证基线 | `routes.rs:17243 delete_media_episode / 16219 delete_media_series`、`media.rs:11556 remove_episode / 10035 delete_series_explicit`、`MediaLibraryPanel.tsx:2433 onRemoveEpisode / 2452 onDeleteSeries / 1787 doDeleteSeriesMany`、`SeriesDetail.tsx:1121 mainEps / 4806 episode-remove / 3239 series-delete`、`playlist.ts::playableEpisodes`、`episodesToItems` |
| 查重结论 | 无同主题 OPEN 实体；已有 CLOSED BUG-414（删剧/删集逻辑混乱）、BUG-1195（删剧连源选项）、BUG-1051（part 切分）、BUG-1356（附带内容不进播放）、BUG-1393（入库落位升主） |

---

## 2. 多视角评估结论

### V1 领域设计（分集身份 / 整链语义）

- **三个问题共用同一个领域缺陷：把「内容（item）」「槽位（episode 行）」「剧集（series）」三个不同层级的对象塞进同一组按钮与同一条删除链，且没有「这一条是哪一层」的真源。**
  - 剧 1541 E3 有两条 episode 行（part=1/part=2），分别指向 item4707(main) 与 item4476(pt)。`remove_episode(ep_id)`（`media.rs:11556`）删的是**一条 episode 行**并对后续集号 `episode_no-1` 重排；但「错误集」在用户心智里是 E3 这一整槽（含两个 part），删掉 part=1 后 part=2 仍留、重排又把 E4 变 E3 ⇒ 表现为「错误集无法删除」。
  - 「播放 E3X2」是同一个槽位两条 episode 行都被当成独立可播项：`episodesToItems`（`MediaLibraryPanel.tsx:1222`）把每条 episode 映射成 MediaItem，但**没有透传 `e.contentType`**，`playableEpisodes`（`playlist.ts`）按 `contentType ?? 'main'` 判 ⇒ item4476(pt) 被当 main 进入播放序列。日志 18:00:17/18:00:21 实播 item4476 两次。
  - 「删剧误删全局」是按钮语义分层缺失：`SeriesDetail.tsx:3239 series-delete` 在剧集级工具条、`4806 episode-remove` 在折叠的「更多操作」里（默认 `episodeActionsOpen=false`，`:919`），用户想删「这一集」却看见并点了显眼的剧集级删除；确认弹窗 `confirmDelete.kind==='series'` 明确是删整部剧，但入口文案/位置无法阻止误点。`doDeleteSeriesMany`（`:1787`）执行后 `setView('series')`、`refreshAll()` 全量刷新，用户看到「全局被删除」。
- **为什么单点修会失败**：三问题分别落在后端删除、前端播放、前端确认弹窗三个文件，但根因是「层级对象没有身份判据」。逐条加过滤/改按钮位置只会把错乱挤到下一个入口（历史上 BUG-414/1195/1356/1051 各自修过，仍复现）。
- **根治结构**：建立「分集槽位身份」真源——一个 `(series_id, season, episode_no, part)` 是唯一槽位；跨 part 的同号集在 UI 必须先聚合为一个「集」再决定是否展开；删除/播放/入库三个动作都从聚合后的集身份出发，而不是从裸 episode 行出发。

### V2 规则/契约（单一真相源与 FCL）

- **缺三个机器可读契约，导致同一事实多处出口**：
  1. **播放序列内容类型契约**：`MediaEpisode.contentType` 是真源（`api/media.ts:579`），但 `episodesToItems` 构造 MediaItem 时丢弃该字段 ⇒ `playableEpisodes` 拿不到真值，只能按 `?? 'main'` 兜底。BUG-1356 判据 `verify_bug1356_main_only_playlist.cjs` 只测**纯函数** `playableEpisodes(手工构造的候选)`，没有测**接线**（真实 detail → episodesToItems → playableEpisodes）⇒ 判据假绿（T3）。
  2. **删除层级契约**：`episode-remove`（删一条 episode 行）与 `series-delete`（删整部 series）是两个不同层级，现有 FCL 契约无「动作作用域」字段，UI 只靠位置/颜色区分。AGENTS.md §「一个决策只许一个写入出口」在这里被违背：删集有两个入口（剧集工具条 `series-move-selected`? 实为 `series-delete` 与详情 `episode-remove`），且确认框文案不声明作用域。
  3. **part 聚合契约**：`episode_part` 唯一键是 `(series,season,episode_no,part)`（`media.rs:1731` 迁移），但前端 `mainEps/detail.episodes` 直接平铺所有 part 行，无「聚合视图」契约 ⇒ E3 出现两次。
- **最小契约补法**：在 FCL 增 `episodeAggregation`（同号多 part 必须聚合成一个集行再渲染）、`playlistContentTypeSource`（播放序列必须透传主条目 contentType）、`deleteScope`（每个删除动作声明 `episode|series` 作用域且确认框回显目标名）。

### V3 验收判据（verifier-first / 反假绿）

- **判据漏检的具体机制**：
  - BUG-1356 判据 `verify_bug1356_main_only_playlist.cjs` 真跑 `playableEpisodes()` 纯函数，但手工构造的候选自带 contentType；**没有断言 `episodesToItems` 透传 contentType**。修复前真库 item4476(pt) 实际进播放列表，判据全绿 ⇒ 典型 T3。
  - BUG-1393 判据 `verify_bug1393_ingest_promote.cjs` 只测「撞号并入后升主」，**没有断言同一 episode_no 不会残留第二条 part 行**；真库 E3 part=1(main)+part=2(pt) 正是升主后残留的错槽。
  - 删除链判据 `verify_bug1195_*` / `verify_bug414_*` 只测「删剧 API 返回 ok / 确认框存在」，**没有测「误点删剧时目标名与作用域是否回显」「删 part 行后同号集是否仍重复」**。
- **缺的断言**：
  - L1 纯函数：`episodesToItems` 必须把 `contentType` 写入 MediaItem（反向：去掉透传必须红）。
  - L2 静态：播放序列入口只用 `playableEpisodes(episodesToItems(d))` 一条链；删除动作声明作用域。
  - L3 真 DOM：剧 1541 夹具——详情列表 E3 只显示一个聚合行（或展开才见 part1/2）；点播放序列不含 item4476；点 `episode-remove` 只删一条、点 `series-delete` 确认框回显剧名。
  - L4 真栈 HTTP：删 part=1 后 E3 仍唯一、part=2 降备用而非变独立集。

---

## 3. 根因归一

**三视角共识的唯一根因：系统没有把「内容 item / 槽位 episode 行（含 part） / 剧集 series」三个层级的身份与动作作用域建成单一真源，而是让 UI 按钮、播放序列、删除链各自直接消费裸 episode 行。**

具体表现：
- 播放链：裸 episode 行 → MediaItem 时丢 `contentType` ⇒ 附带内容(pt) 当 main 播放（E3X2）。
- 删除链：裸 episode 行有 part 分裂 ⇒ 删一条 part 不等于删用户心智里的「这一集」（错误集无法删除）；剧集级删除按钮混在集级操作区 ⇒ 误点删整部剧（全局被删）。
- 入库链：升主只换主条目，不消解同号多 part 的错槽 ⇒ PT 残留为 E3 part2 独立行。

不是三个独立 bug，是**一个「对象层级身份缺失」根因在三入口的投影**。逐入口补丁会继续复现（BUG-414→1195→1356→1393 已四轮）。

---

## 4. 整体方案

按层拆解（本档 R-A 已拍板，按 4.1–4.5 实施）：

### 4.1 领域层（真源）
- 定义 `EpisodeSlot` 聚合真源：`(series_id, season, episode_no)` → `{ parts: [...], primary: episode行, contentType: 主条目的 }`。前端 `SeriesDetail` 与播放序列都从聚合视图出发。
- 删除语义钉死：`episode-remove` = 删**当前聚焦的那一集**（同号所有 part 一并处理，重排不产生新重复）；`series-delete` = 删整部剧，确认框必须回显剧名与集数。

### 4.2 契约层（FCL）
- `playlistContentTypeSource`：`episodesToItems` 必须透传 `contentType`，播放序列只收 `isMainPlaylistItem && hasBytes`。
- `episodeAggregation`：同 `(season,episode_no)` 多 part 必须先聚合再渲染，未展开时只出现一次。
- `deleteScope` + `deleteConfirmTarget`：每个删除动作声明作用域并在确认框回显目标名，剧集级删除不得与集级动作同区同形。

### 4.3 判据层（verifier-first）
- 新建 `verify_episode_slot_logic_chain.cjs`：L1 真跑聚合纯函数（同号多 part 聚合成一集、主条目 contentType 派生）；L2 静态接线（episodesToItems 透传 contentType、删除动作作用域声明）；L3 真 DOM（剧 1541 夹具 E3 唯一、播放无 pt、删除确认回显）；L4 真栈 API（删 part 行后不重复）。
- 先对当前实现证红，再改代码；反向变异必 FAIL + exit 1。

### 4.4 文档层
- `feature-content-types.md` 增「播放序列内容类型接线」；`feature-media-sources.md` 增「删除作用域与确认回显」；新增 `feature-episode-slot.md` 描述聚合真源。

### 4.5 验证层
- 全量单测（有界并发报实数）、`check-fcs`/`check-docs`/`check-multi-review`、真栈 API + 真 DOM、出 bin 后桌面验收。

---

## 5. 待拍板项

| 选项 | 做什么 | 取舍 |
|---|---|---|
| **R-A（推荐）** | 按 4.1–4.5 全链根治：建 EpisodeSlot 聚合真源 + 三个 FCL 契约 + 四层判据，一次性改后端删除/前端播放/前端确认三处 | 改动面大、需真栈验证；但一次消解四轮复现的根因，符合用户「基础逻辑不完整、整条逻辑链错乱」定性 |
| R-B | 只修三个可见症状：episodesToItems 透传 contentType、E3 聚合显示、删剧按钮移出详情操作区 | 改动小、快；但对象层级真源仍缺，历史 BUG-414/1195 证明会再复现下一入口 |
| R-C | 先只做判据（4.3）不动代码，把三问题证红后交用户看证据再决定 | 零产品风险；但用户已明确要「重新梳理检测」且问题严重，纯判据不解决用户当前卡住的删除/播放 |

**推荐 R-A**：用户已四次因同类逻辑链问题复报（BUG-414/1195/1356/1393），单点补丁被反复证伪；R-A 是唯一同时满足「基础逻辑完整」与「整条逻辑链一致」的方案。
