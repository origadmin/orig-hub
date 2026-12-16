---
status: decided
topic: tg
module: shell
date: 2026-12-16
decided-by: 用户（2026-12-16 13:22 拍板按 A：合并刷新 + 收藏上移节头右侧）
decided-at: 2026-12-16
landed-in: BUG-1364 / M37：顶部刷新补订阅列表重扫，删节头「重新扫描订阅」，收藏上移到该按钮位
scope: TG 左栏第二区节头的三个入口（顶部刷新 / 重新扫描订阅 / 收藏）功能边界与布局；不改 tgMode 五值、session.user_id 真源与左栏 2 节约束
enforced-by: 顶部刷新 bump tgDialogsRefreshRev 触发 fetchDialogs(true)；节头无 tg.refresh 按钮；收藏在节头右侧、无计数、无 data-group-key、点击进 channel:<savedChatId>
ref: docs/design/specs/feature-tg.md §9.14；docs/standards/ui-entries.md；git-bug BUG-1364 (c5fb8ea)
created: 2026-12-16
---

# TG 重新扫描订阅 / 收藏 入口合并重评（2026-12-16）

## 1. 背景

用户 2026-12-16 13:05 报障（附图：左栏「订阅分组」节头右侧红框标出「重新扫描订阅」）：
「重新扫描订阅 这个按钮功能是不是冲突?或者和别的重复? 是不是直接用收藏换掉? 当前收藏看上去不是很契合布局.」

沿用 BUG-1364 `c5fb8ea`（收藏布局主题），作为 M37 复报登记，不新建号。

## 2. 已核实事实

| 事实 | 证据（代码 / 真源） |
|---|---|
| 界面上有三个"刷新/导航"入口，语义各不同 | 顶部「刷新」`MainLayout.tsx:290 handleRefreshAll`；节头「重新扫描订阅」`TgPanel.tsx:4157 fetchDialogs(true)`；收藏 `TgPanel.tsx:4177 onTgModeChange('channel:<id>')` |
| 顶部「刷新」**不**重扫订阅频道列表 | `refreshTgState()` `useStore.ts:1121` 只读 `/api/config` + link；`handleRefreshAll` `MainLayout.tsx:293-301` 只覆盖下载 / TG 服务态 / 入库 / 媒体库 |
| 节头「重新扫描订阅」是全应用唯一强制重扫 dialogs 的入口 | `fetchDialogs(true)` `TgPanel.tsx:1190-1221` → `listTgDialogs({refresh:true})`；另两处挂载/轮询均传 `false`（`:1246` / `:1288`）只读缓存 |
| 「拉取新内容」是第三件事，不重扫订阅列表 | `updateTgDataOnce()` `tgUpdate.ts:21` → `syncTgMonitor()` 同步消息，非刷新入口 |
| 用户早在 BUG-505 已定「页面级一个刷新按钮就够」 | `MainLayout.tsx:280-288` 注释：用户原话「手动请求应该页面整体提供一个刷新按钮就行了」，但保留各域局部按钮 |
| 界面有两个不同语义的「收藏」 | 侧栏「收藏 17」= 媒体库剧集收藏（BUG-905/999，`Sidebar.tsx:449`）；TG 左栏「收藏」= Saved Messages 单条入口（`feature-tg.md §9.14`） |
| M36 刚把 TG 收藏定为「节头下方独立常驻行」 | `tg-saved-shortcut-layout-reassessment-2026-12-16.md` §7；本次用户判它「不契合布局」，是对 M36 的复评 |

**结论**：用户感知的「重复」是**顶部刷新不覆盖订阅列表**造成的——他想「整体刷新」却刷不到订阅，才发现节头还有一个重扫钮，再叠加收藏夹在中间，三者视觉与语义都混。收藏（导航）与重扫（动作）不可互换，但可让顶部刷新补上重扫能力后删掉节头钮，把该位置让给收藏。

## 3. 待拍板决策

### D1. 节头「重新扫描订阅」与顶部刷新、收藏三者如何收敛？

- **问题**: 节头「重新扫描订阅」按钮与顶部「刷新」、收藏三者如何收敛？
- **现状与代价**: 三个入口叠在用户视线里，顶部刷新刷不到订阅列表，节头再放一个重扫钮，收藏挤在其下一行。不定案则「两个刷新按钮」的困惑反复出现，且收藏位置每次只能在同一节里挪行，M36 判据与登记继续互相对齐一个用户判「不契合」的布局。
- **设计锚点**: `docs/design/specs/feature-tg.md` §9.14（收藏不是分组、单条快捷入口）；`docs/rules/context-actions.md` §2（TG 右槽动作表）；`docs/standards/ui-entries.md`（收藏入口登记）。
  - 冲突: M36 裁定「收藏在节头下方独立常驻行」与本次「上移节头右侧」冲突，本决策覆盖 M36 的位置部分（收藏语义「不是分组 / 无计数 / channel:<id>」不变）。
- **请求**: 选 A / B / C / D 之一？

**选项**

**A. 合并刷新 + 收藏上移节头右侧（推荐）**
- 涉及: `tauri-shell/src/components/TgPanel.tsx`、`tauri-shell/src/shell/MainLayout.tsx`、`tauri-shell/src/store/useStore.ts`、`tauri-shell/verify/verify_bug1364_subscription_groups.cjs`、`docs/design/specs/feature-tg.md`、`docs/standards/ui-entries.md`
- 量化: 顶部刷新新增 1 个 rev 信号（仿 `cacheUsageRev`），TgPanel 新增 1 个消费 effect；删 1 个节头按钮，收藏从节头下方移到节头右侧同一 flex 容器；改 1 个判据脚本 + 2 份文档。左栏仍恒 2 节，`tgMode` 五值不变。
- 回归风险: 中 — 跨组件信号需保证 TgPanel 未挂载时 rev 不丢；`fetchDialogs(true)` 强制重扫比原节头按钮更重，须只在用户主动点顶部刷新时触发一次，不在挂载 / 轮询路径。
- 后果: 用户只有一个「刷新」（顶部），点它即重扫订阅列表并刷新各域；收藏占据原重扫按钮位，进 TG 即见、点击进 Saved Messages。可逆：回退即恢复节头按钮与收藏下方行。

**B. 只删节头重扫钮，收藏位置上移，顶部刷新不补重扫**
- 涉及: `tauri-shell/src/components/TgPanel.tsx`、`tauri-shell/verify/verify_bug1364_subscription_groups.cjs`、`docs/design/specs/feature-tg.md`
- 量化: 改 1 个组件 + 1 个判据 + 1 份文档；无跨组件信号。
- 回归风险: 高 — 删掉唯一强制重扫入口后，新订阅频道只能等后端缓存自然失效才出现，用户「订阅了新频道却列表不更新」会复报。
- 后果: 界面简洁但丢能力。可逆但需重新设计重扫入口。

**C. 保留重扫钮，移到顶部「刷新」旁并列，收藏留左栏原位**
- 涉及: `tauri-shell/src/shell/MainLayout.tsx`、`tauri-shell/src/shell/ContextBar.tsx`、`tauri-shell/src/components/TgPanel.tsx`
- 量化: 顶部动作区多一颗钮，跨树传 `fetchDialogs` 触发；改 3 个组件。
- 回归风险: 中 — 与 BUG-505「页面级一个刷新按钮」口径冲突，用户仍面对两个刷新类按钮，只是位置更近。
- 后果: 重复感未消除，只是换个地方并列；收藏位置问题仍在。可逆。

**D. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（但既有困惑保留）
- 后果: 用户继续面对「两个刷新按钮 + 收藏夹在中间」，M36 布局被反复判不契合。若再次报障必须回头重做本决策。

## 4. AI 推荐

推荐 **A**。理由：它遵循 BUG-505 已定「页面级一个刷新按钮」口径，把重扫能力补进顶部刷新后，节头按钮自然可删，收藏顺势占据该按钮位——一次同时消除「重复感」与「收藏不契合」，且不动 `tgMode`、session 真源、左栏 2 节三条硬约束。代价是一个跨组件 rev 信号，与项目已有的 `cacheUsageRev` 同型，反向证伪可直接钉住「顶部刷新必须触发 fetchDialogs(true)」。

## 5. 拍板后落地判据

- 静态：`MainLayout.tsx::handleRefreshAll` 调 `bumpTgDialogsRefreshRev()`；`TgPanel.tsx` 订阅 rev 且 effect 内调 `fetchDialogs(true)`；节头无 `t('tg.refresh')` 按钮；收藏 `data-testid="tg-saved-shortcut"` 在节头 flex 容器内、原重扫按钮位。
- 纯函数：`deriveSavedShortcut()` / `deriveSubscriptionSections()` 不变（收藏语义不变）。
- 真浏览器：顶部只有一个「刷新」按钮可触发订阅重扫；节头右侧显示收藏、无计数、无 `data-group-key`；点击进 `tg-channel-header` 且不激活分组行；folder 行仍为 3 行。
- 反向证伪：把重扫按钮装回节头、把顶部刷新的 rev bump 删掉、或让收藏回退成 folder 同级行 / 显示计数，任一判据必须 FAIL + exit 1。
- 文档：`ui-entries.md` 与 `feature-tg.md §9.14` 同步改位置；`M37` 记入台账。

## 6. 讨论节点

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M37` | 2026-12-16 13:05 用户「重新扫描订阅 这个按钮功能是不是冲突?或者和别的重复? 是不是直接用收藏换掉? 当前收藏看上去不是很契合布局.」+ 拍板 A | 顶部刷新补订阅列表重扫，删节头「重新扫描订阅」，收藏上移节头右侧；覆盖 M36 的位置裁定，收藏语义不变 | 本文 §7；git-bug BUG-1364 `c5fb8ea` 复报评论；实现落点 `TgPanel.tsx` / `MainLayout.tsx` / `useStore.ts` |

## 7. 裁定结果（2026-12-16）

用户确认按 **A：合并刷新 + 收藏上移节头右侧** 落地。裁定后口径：

- 顶部「刷新」是页面级唯一手动刷新入口，覆盖下载 / TG 服务态 / 入库 / 媒体库 **+ 订阅频道列表重扫**（`fetchDialogs(true)`）。
- 节头「重新扫描订阅」按钮删除；「重新扫描订阅」文案（`tg.refresh`）不再作为独立按钮出现。
- 收藏快捷入口从 M36 的「节头下方独立行」上移到「节头右侧、原重扫按钮位」，仍在左栏第二区节头内，不是 `groupSections` 一行；无计数、无 `data-group-key`、点击进 `channel:<savedChatId>`。
- `tgMode` 五值、`/api/tg/session.user_id` 真源、左栏恒 2 节均不变；侧栏媒体库「收藏 17」（BUG-905/999）是另一功能，不在本次范围。
