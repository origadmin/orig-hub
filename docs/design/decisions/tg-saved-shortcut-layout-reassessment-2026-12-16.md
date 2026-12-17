---
status: decided
topic: tg
module: shell
date: 2026-12-16
decided-by: 用户（2026-12-16 确认按 A：左栏独立常驻层落地）
decided-at: 2026-12-16
landed-in: BUG-1364 / M36：收藏由订阅分组末行改为左栏第二区节头下方独立常驻行；A 方案已实施
scope: TG Saved Messages 收藏快捷入口在左栏第二区的视觉分层；不改 tgMode、session 真源与左栏 2 节约束
enforced-by: 收藏不进 groupSections、不在 #tg-channel-list 内、无计数与 data-group-key；点击进 channel:<user_id> 且不激活分组行
ref: docs/design/specs/feature-tg.md §9.14；docs/standards/ui-entries.md；git-bug BUG-1364 (c5fb8ea)
created: 2026-12-16
---

# TG 收藏快捷入口布局重评（2026-12-16）

## 1. 背景

用户 2026-12-16 00:04 复报：「TG插件的收藏怎么不见了? 他不同于订阅分组,怎么分配功能布局,请重新评估下。」

这是 BUG-1364 `c5fb8ea` 的 NG 复报，不新建号。上次裁定「收藏不是分组，是 Saved Messages 单条快捷入口」已被写进 `docs/design/specs/feature-tg.md §9.14`，但布局实现把该入口渲染为「订阅分组」节的末行，语义与视觉没有分离。

## 2. 已核实事实

| 事实 | 证据 |
|---|---|
| 收藏行在真实 DOM 中存在，不是数据缺失 | dev 5180 → Telegram，`data-testid="tg-saved-shortcut"` 文本为「收藏」，`aria-expanded="true"` |
| 它当前是订阅分组列表的第四行 | 同屏 `tg-group-row` 依次 `全部订阅 538` / `MyTop 30` / `‼️全网分组中心A‼️ 20`，其后才是收藏；四行共用 `groupSections.map()` 与相同行样式 |
| 会话能提供 Saved Messages chatId | `/api/tg/session` 真栈返回有效 `user_id`；`TgPanel.tsx:1148-1150` 已取用，`subscriptionGroups.ts:51-53` 因此追加收藏行 |
| 入口登记也把它定义为分组区末行 | `docs/standards/ui-entries.md:824`：TG 面板 · 左栏订阅分组区末行 |
| 现有左栏硬约束是「恒 2 节」 | `TgPanel.tsx:3603-3605`、BUG-507/BUG-708：① 收集规则 ② 订阅分组→频道；监控上移右上角，禁止第三节 |

**结论**：用户说「不见了」不是功能被删，而是「收藏」被吞进订阅分组的视觉结构，用户按「独立功能」去找时找不到。这是布局裁定问题，不是接口或数据问题。

## 3. 待拍板决策

### D1. TG 收藏入口应该放在哪里？

- **问题**: 收藏快捷入口应放在左栏独立常驻层、TG 域右上角，还是中栏顶部？
- **现状与代价**: 现在是订阅分组节末行，用户按独立功能寻找时读作「不见了」。不定案则每次修都只是在同一节里挪行，NG 会重复；且入口登记、判据、规格三处继续互相对齐错误布局。
- **设计锚点**: `docs/design/specs/feature-tg.md` §9.14（收藏不是分组、单条快捷入口）；`docs/standards/ui-entries.md:824`（当前登记为分组区末行，需随裁定改）；`docs/rules/context-actions.md` §2（TG 右槽动作表）。
  - 冲突: 现实现与 §9.14 的「不是分组」冲突；选项 B 还会与右槽动作表和 BUG-1360 的标题栏密度上限冲突；选项 C 不破坏左栏两节，但把导航入口混进内容区。
- **请求**: 请选 A / B / C / D 之一：收藏入口是留在左栏但独立分层、迁到 TG 右上角、迁到中栏顶部，还是维持现状？

**选项**

**A. 左栏第二区独立常驻层（推荐）**
- 涉及: `tauri-shell/src/components/TgPanel.tsx`、`tauri-shell/src/domains/tg/subscriptionGroups.ts`、`tauri-shell/verify/verify_bug1364_subscription_groups.cjs`、`docs/standards/ui-entries.md`、`docs/design/specs/feature-tg.md`
- 量化: 改 1 个组件 + 1 个纯函数 + 1 个判据 + 2 份文档；左栏仍恒 2 节；收藏行从 4 行同级列表中的第 4 位提升为节头下方独立 1 行，folder 列表降为 3 行。
- 回归风险: 低—中；`verify_bug1364_subscription_groups.cjs` 当前断言收藏属于 `groupSections`，需改为断言独立 testid 与 folder 列表分离；不触碰 `tgMode` 与 session 真源。
- 后果: 用户进 TG 即见「收藏」独立于分组，仍不显示计数、点击仍进 `channel:<user_id>`。可逆：退回只需恢复单表渲染。

**B. TG 域右上角动作钮**
- 涉及: `tauri-shell/src/shell/ContextBar.tsx`、`tauri-shell/src/store/useStore.ts`、`tauri-shell/src/components/TgPanel.tsx`、`tauri-shell/src/api/tg.ts`、`tauri-shell/verify/verify_bug1364_subscription_groups.cjs`、`docs/standards/ui-entries.md`、`docs/design/specs/feature-tg.md`
- 量化: 右槽按钮由 2 颗（监控 / 收集规则历史）增至 3 颗；跨树新增 1 条 store 信号；改 4 个源码文件 + 1 个判据 + 2 份文档。
- 回归风险: 中—高；与 `context-actions.md` TG 右槽只列监控、BUG-1360 标题栏密度上限冲突，且需跨子树把按钮动作传回 TgPanel。
- 后果: 进入 TG 域任何位置都能看到收藏，但它从导航入口变成动作按钮，和监控/历史同类；若用户仍按左栏导航寻找会继续觉得「不在该在的地方」。可逆但改动面大。

**C. 中栏顶部固定入口**
- 涉及: `tauri-shell/src/components/TgPanel.tsx`、`tauri-shell/src/domains/tg/subscriptionGroups.ts`、`tauri-shell/verify/verify_bug1364_subscription_groups.cjs`、`docs/standards/ui-entries.md`、`docs/design/specs/feature-tg.md`
- 量化: 改 1 个组件 + 1 个纯函数 + 1 个判据 + 2 份文档；左栏 folder 行由 4 行降到 3 行；中栏顶部新增 1 行。
- 回归风险: 中；中栏当前承载分组频道管理列表，固定收藏行会改变中栏默认内容语义；与 BUG-1190「默认落点全部订阅」需要重新对口径。
- 后果: 收藏靠近内容流，点开即看 Saved Messages；但左栏不再有该入口，用户首次视线仍在左栏时会觉得缺失。可逆。

**D. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（但既有问题保留）
- 后果: 收藏继续作为「订阅分组」第四行出现，用户继续读作「TG 收藏不见了 / 被当成分组」。只要用户再次按独立功能查找，就必须回头重做本决策。

## 4. AI 推荐

推荐 **A**。理由：它与上次裁定「收藏不是分组、不显示计数、单条快捷入口」一致，只修正视觉分层；不需要新增第三节（不破 BUG-507/BUG-708），不需要动 ContextBar 右槽（不碰 BUG-1360），也不需要改 `tgMode` 或 session 真源。改动量最小，且反向证伪可以钉住「收藏不在 folder 同级列表」这一条。

## 5. 拍板后落地判据

- 静态：收藏行不再由 `groupSections.map()` 与 folder 行同表渲染；独立 testid 仍为 `tg-saved-shortcut`。
- 纯函数：`deriveSubscriptionSections()` 仍只派生「全部订阅 + 真实 folder」，收藏由单独导出项提供；无 `savedChatId` 时不渲染，无计数、无 `0` / `—` 占位。
- 真浏览器：TG 面板首屏无需展开即可见「收藏」；点击进 `tg-channel-header`，不激活任何 `tg-group-row`；folder 行仍为 3 行且计数不变。
- 反向证伪：把收藏塞回 folder 同级列表、恢复计数、硬编码 chatId、或进 group 模式，任一判据必须 FAIL + exit 1。
- 文档：`ui-entries.md` 与 `feature-tg.md §9.14` 同步改位置；`M36` 记入台账。

## 6. 讨论节点

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M36` | 2026-12-16 00:04 用户「TG插件的收藏怎么不见了? 他不同于订阅分组,怎么分配功能布局,请重新评估下。」 | 收藏功能未删，但当前被渲染为订阅分组末行，用户判 NG；用户拍板 A：左栏第二区独立常驻层 | 本文 D1 §7；git-bug BUG-1364 `c5fb8ea` 复报评论；实现落点 `TgPanel.tsx` / `subscriptionGroups.ts` |
| `M38` | 2026-12-17 用户「收藏作为按钮不够明显.」+ 拍板 A（加图标边框） | M37 的位置与语义正确，但 12px 裸文字按钮视觉权重不足；改用共享 `Button` 的 sm + subtle + 书签图标，不改位置、无计数与点击路径 | 本文 §8；`docs/standards/ui-entries.md`；`docs/design/specs/feature-tg.md` §9.14；`TgPanel.tsx`；`verify_bug1364_subscription_groups.cjs`；git-bug BUG-1364 `c5fb8ea` |

## 7. 裁定结果（2026-12-16）

用户确认按 **A：左栏第二区独立常驻层** 落地。裁定后口径：

- 收藏仍属左栏第二区，但**不是** `groupSections` 的一行；它在该区节头下方、folder 滚动列表之外的独立常驻行。
- 订阅分组列表只保留「全部订阅 + 真实 folder」；收藏无计数、无 `0` / `—` 占位、点击仍进 `channel:<savedChatId>`。
- 左栏恒 2 节、`tgMode` 五值、`/api/tg/session.user_id` 真源均不变。
- 入口登记与规格同步到新位置；`verify_bug1364_subscription_groups.cjs` 改为断言「收藏不在 folder 行集合内」。

## 8. M38 视觉权重补裁（2026-12-17）

用户 2026-12-17 复报「收藏作为按钮不够明显」。查证：M37 后入口位置正确，但 `TgPanel.tsx` 仍是手写 `<button>` + `px-1.5 py-0.5 text-[12px]`，选中态只有浅底色；无图标、无边框，违反 `docs/standards/buttons.md` §0/§3「按钮唯一实现是共享 `Button`」「有可见文字 + 边框」。这是视觉形态缺口，不推翻 M36/M37 的位置与语义裁定。

用户在 A（共享 Button + 图标 + 边框，推荐）/ B（主导航独立层）/ C（分组行形态）/ D（不做）中拍板 **A**。裁定口径：

- 收藏入口改走 `tauri-shell/src/components/ui/button.tsx::Button`，`size="sm"`（h-8）+ `variant={TONE_VARIANT.subtle}`（有底有框），前缀 `Bookmark` 图标，保留可见文字 `savedSection.title`。
- 位置仍是左栏第二区节头右侧原「重新扫描订阅」按钮位，仍在 `#tg-channel-list` 之外；不显示计数、无 `data-group-key`、不进 `groupSections`。
- `/api/tg/session.user_id` 是 chatId 唯一真源，点击仍进 `channel:<savedChatId>`；左栏恒 2 节、`tgMode` 五值不变。
- 判据 `verify_bug1364_subscription_groups.cjs` 新增 M38/S10 静态形态、M38/L5 真栈几何（h-8 + 边框 + 图标）、4 组 M38 突变牙与 `--self-test` 5/5；删图标 / 去边框 / 缩 xs / 退回手写裸按钮任一必须 FAIL + exit 1。

## 9. M40 小按钮高度修正（2026-12-18）

用户 2026-12-18 看截图后复报「收藏按钮的高度配置感觉有问题,为什么?」，并在追问时提示「我记得有个小按钮高度的标准,可以参考那个」。查证现行标准：`docs/standards/page-structure-standard.md` §2 P4 规定节级动作是**≤1 个 28px 钮**；`docs/design/decisions/tg-secondary-menu-2026-10-20.md` §2.1 规定节头 h-8（32px）、节头动作按钮 h-7（28px）且不得 ≥32px；`docs/standards/style.md` §3 把更紧的行内工具定义为 `size="xs"`（`h-7 px-2 text-[12px]`）。M38 的 `size="sm"`/`h-8` 只解决「不够明显」，却让收藏按钮与节头同为 32px，再叠加节头 `py-1.5` 把整行撑到 44px，违背节头小按钮预算。

裁定：M40 **只覆盖 M38 的高度 token**，保留 M38 的共享 `Button`、`subtle`（有底有框）、`Bookmark` 前缀与可见文字。收藏入口改为 `size="xs"`（`h-7` / 28px），所在节头固定 `h-8`（32px）且去掉 `py-1.5`；位置、无计数、`data-testid="tg-saved-shortcut"`、chatId 真源与 `channel:<savedChatId>` 点击路径全部不变。M38 判据中「缩 xs 必红」与真栈 `h-8` 断言随 M40 作废，改由 M40 几何判据验收。
