---
status: draft
date: 2026-11-26
topic: tg
module: engine+shell
decided-by: 待用户裁定（AI 提案）
decided-at: —
landed-in: 本档（问题评估与方案对比，不改产品代码）
superseded-by: —
---

# BUG-1194 评估：筛选命中上百条时如何精确选择（关键字 / 集 / 季）

> 关联实体：git-bug `80dac98`（BUG-1194，`stage:分析`，2026-11-27 用户判 NG 回退）。
> **历史裁定（M2，2026-11-27）：二次筛选延后不做，f2f9caf4 的「关键字 + 集号 + 季号暂缓」常驻条整块撤回。**
> **当前裁定（M3，2026-12-08）：用户重新点名要「筛选：XXX」变成带 X 的关键词 chip，可追加自定义文字（如「第五集,YYY」）做更精细筛选。只重启关键词 chip 这一窄范围，不重启集号/季号控件，也不恢复 f2f9caf4 的旧常驻条。D1=A（前端有界加载 + 本地过滤）+ D3=A（全选只作用于可见单元）沿用评估推荐，D2=C（不做季过滤）继续有效。**
> 用户原话（2026-11-26，M1）：「所以这里就有问题了. 一部视频10集,但是列表有上百条,全选怎么过滤? 而且筛选->列表->精确筛选(关键字,集,季),我感觉需要加的是这样的需求.」
> 用户原话（2026-12-08，M3）：「点击规则内容,筛选: XXX 这里应该是XXX的输入框,相当于标签一样带X,后续可以+自定义文字,比如 第五集,YYY. 更精细化.」
> 范围：M1/M2 阶段只做评估；M3 起授权改产品代码，但仅限 `docs/design/specs/feature-tg.md §9.5` 的关键词 chip 契约。默认全选与 BUG-327 的冲突按 D3=A 处理（默认全选保留，「全选」按钮只作用于可见单元）。

## 0. 一屏速查

| 项 | 结论 |
|---|---|
| 问题定性 | 不是「全选按钮坏了」，而是**选择粒度与用户心智粒度错位**：用户按「10 集」思考，系统按「来源消息 / 相册单元」勾选 |
| 根因落点 | `TgFilterPanel.tsx::groupHits` + `toggleAll` 只作用于已加载单元；面板无本地筛选条；接口无 `keyword/season/episode` 参数 |
| 已确认事实 | 规则「琼明神女录」166 单元 / 677 消息；集号可解析 157 单元，第 6 集 11 单元；**季号文本 0/166** |
| 推荐组合 | D1=A 前端本地精确筛选（有界加载） + D2=C 本期不做季过滤（有多季规则再走 D2=B） + D3=A 全选只作用于筛选后可见单元 |
| 规格缺口 | `docs/design/specs/feature-tg.md` 现只有 §0–§8 播放/投递内容，**没有筛选工作台章节**；落地前须先补规格 |
| 反向判据 | 过滤条隐藏或 `toggleAll` 退回「全部已加载单元」必须判红（详见 §6） |

## 1. 取证（实读 + 真栈，不是推测）

### 1.1 数据规模（dev 栈实测）

`GET /api/tg/monitor/filters/19/messages?limit=500`（规则「琼明神女录」）返回 677 条消息：

| 指标 | 实测值 | 说明 |
|---|---|---|
| 单元数 | 166 | `groupId` 相册 101 + 单条消息 65；与面板规则行显示「166 条」同源 |
| 缺字节消息 | 564 / 677 | `downloaded=false`，均为可勾选对象 |
| 标题去重 | 85 | 同一部剧的同一集被多频道/多次转载 |
| 可解析集号单元 | 157 / 166 | 生产 `parseEpisodeRange` 实测；9 个单元无提示 |
| 第 1–5 集单元数 | 19 / 17 / 15 / 17 / 19 | 单集重复 15–19 个来源，正是「10 集 vs 上百条」的来源 |
| 第 6 集单元数 | 11 | 精确筛选的预期可见数（基准夹具） |
| 季号文本 | 0 / 166 | 全部标题无 `S01E13` 一类写法；标题抽季对当前规则无效 |

### 1.2 代码事实

- 单元口径：`tauri-shell/src/components/TgFilterPanel.tsx:313-327` `groupHits()`，键 `g:<channelId>:<groupId>` / `m:<channelId>:<messageId>`；一个相册 = 一个单元（BUG-341 不变量）。
- 勾选口径：同文件 `:657-660` `selectableUnits`（缺字节且本会话未提交）；`:690-693` `toggleAll()` 对**全部可勾选单元**取反；`:676-678` 半选靠 DOM `indeterminate`；`:980` 头部计数取 `units.length`（已加载单元）。
- 分页：`PAGE_SIZE=50` 按单元计（`:299`）；`filter.hits` 是服务端总数，翻页时恒大于已加载数（`:588-590` 的教训注释）。
- 没有本地关键字框：`TgFilterPanel.tsx` 的 `<input>` 只有行复选框与全选复选框；`filter.keyword` 只在 `:984-990` 作只读展示。
- 接口：`tauri-shell/src/api/tg.ts:387-399` `listTgMonitorFilterMessages(id, limit, before)` 只支持 `limit/beforeDate/beforeChannelId/beforeMessageId`，无过滤参数。
- 字段：`tauri-shell/src/types.ts:417-435` `TgMonitorFilterHit` 有 `channelId/messageId/caption/fileName/type/size/duration/date/downloaded/channelTitle/groupId/mimeType/filePath`，**无 `season`、无 `episode`**；后端匹配仅针对 caption（`download-engine/crates/orig-media/src/store.rs:180-183`）。
- 解析：`tauri-shell/src/domains/tg/ingestLanding.ts:121-147` `parseEpisodeRange(text, rules)` 返回 `{hint, hintEnd}`，**不返回季**；`S01E13` 的季被正则丢弃（`:105-112`）。BUG-1192 已使规则可配置，筛选面尚未消费这份规则。

### 1.3 已定不变量（不再抛回）

1. 单元口径不变：相册仍是一个单元，提交仍按单元一次请求（BUG-341）。
2. 精确筛选只改变「看见 / 选中哪些单元」，不改变入库编号算法与 `landingRows` 真源（BUG-1192 / BUG-1052）。
3. 新增标识（BUG-437 会话内、BUG-1191 跨会话）不得因筛选被吞掉或误标为新增。
4. 「默认全选」与 BUG-327 冲突是**真分叉**，不在本评估中自行反转；D3 把它与筛选作用域一起提交拍板。

## 2. 问题定性

用户要的是**先缩集，再勾选**：在 166 个来源单元里把「第 6 集」的 11 个单元挑出来，再决定下载哪些。现行流程是**先全选 50 个已加载单元，再逐个取消**，两者方向相反。因此只把默认全选改成默认不选并不能解决问题——它只把「取消上百次」换成「勾选上百次」。必须新增筛选层，并明确筛选与全选的作用域关系。

## 3. 方案对比（D1 过滤层 / D2 季号来源 / D3 勾选作用域）

### D1. 精确筛选放在前端还是后端？

- **问题**: 关键字/集号精确筛选，放在前端已加载单元上，还是扩展后端接口在全量命中上过滤？
- **现状与代价**: 当前只加载 50 单元、接口无过滤参数；规则 19 共 166 单元，用户要么翻页手工找，要么全选后逐个取消。不定的代价：筛选能力迟迟不能开工，且先做错层会触发接口/DB 返工。
- **设计锚点：** `docs/design/specs/feature-tg.md` §0–§8（当前缺筛选章节，须先补）；`docs/design/decisions/tg-secondary-menu-2026-10-20.md` §7 红线 4（BUG-327 默认全选口径）。
  - 冲突: D1 若选后端过滤，会同时改变 `filter.hits` 计数口径，必须显式定义「筛选后总数」而非沿用旧字段。
- **请求：** D1 选 A（前端有界加载 + 本地过滤）、B（后端接口过滤）还是 C（不做）？

**A. 前端本地精确筛选（推荐）**
- 涉及: `tauri-shell/src/components/TgFilterPanel.tsx`、`tauri-shell/src/domains/tg/ingestLanding.ts`、`tauri-shell/src/i18n/locales/{zh-CN,en-US}.json`
- 量化: 新增 1 条筛选行 + 3 个 predicate；复用现有 `parseEpisodeRange`；实测 166 单元一次可覆盖；设上限 500 单元 / 2000 消息，超出显式标注「仅已加载范围」
- 回归风险: 中 — 需保护翻页增量合并、BUG-327 首屏一次初始化、BUG-1191 新增差集三条既有路径
- 后果: 零接口/DB 改动、完全可逆；用户先筛后选；超过上限的规则需后续升 B

**B. 后端接口过滤**
- 涉及: `tauri-shell/src/api/tg.ts`、`tauri-shell/src/types.ts`、`download-engine/crates/orig-media/src/routes.rs`、`download-engine/crates/orig-media/src/store.rs`
- 量化: 1 个端点加 3 个可选参数、2 个 Rust 文件、1 个前端类型；游标分页与计数口径各改 1 处
- 回归风险: 中高 — 现有复合游标 `(date, channelId, messageId)` 与 `filter.hits` 总数语义会被触碰；自定义正则（BUG-1192）无法直接下推 SQL，须另定映射
- 后果: 全量一致、无加载上限；但季/自定义格式需 schema 或双端规则同步，成本明显高于 A

**C. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（但既有问题保留）
- 后果: 用户继续在 166 单元里手工取消勾选；当命中量超过可手工处理的规模（本例已超）时被迫回头做

### D2. 季号从哪里来？

- **问题**: 「季」筛选的权威来源是标题解析，还是规则绑定？
- **现状与代价**: 166/166 单元标题没有 `SxxExx`；`parseEpisodeRange` 丢弃季。按标题做季筛选对当前规则必然 0 结果。不定代价：做出一个永远空结果的筛选器。
- **设计锚点：** `docs/standards/ingest-dialog-standard.md` §6（规则真源唯一）；`tauri-shell/src/domains/tg/ingestLanding.ts:105-112`
- **请求：** D2 选 A（标题抽季）、B（规则绑定季）还是 C（本期不做季过滤）？

**A. 标题抽季**
- 涉及: `tauri-shell/src/domains/tg/ingestLanding.ts`、`tauri-shell/src/components/TgFilterPanel.tsx`
- 量化: 1 个函数返回结构扩展 + 1 条内置规则；当前规则实测收益 0/166，仅对未来 `S01E13` 标题有效
- 回归风险: 中 — 自定义捕获组语义（组 1 = 集、组 2 = 结束集）不能被季号挤乱
- 后果: 有季号标题时可筛；本规则仍 0 结果，用户会误以为坏了

**B. 规则绑定季（推荐用于有多季规则时）**
- 涉及: `download-engine/crates/orig-media/src/store.rs`（`monitor_filter` 增列）、`tauri-shell/src/types.ts`、规则新建/编辑 UI
- 量化: 1 次 DB 迁移 + 1 个字段 + 2 处 UI；无现有数据迁移值，默认「未标季」
- 回归风险: 高 — 改规则表结构，需兼容存量规则与 `keyword` 幂等
- 后果: 季口径权威、可筛；但当前规则下所有单元归「未标季」，需等标季后才有价值

**C. 不做季过滤（本期推荐）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增
- 后果: 先交付关键字 + 集号两项（当前数据能立即受益）；出现真实多季规则时按 B 立项，不把 0 结果控件塞进界面

### D3. 筛选后「全选」与隐藏选中怎么处理？

- **问题**: 全选只作用于筛选后可见单元，还是所有已加载单元？筛选外的已选单元保留还是清空？
- **现状与代价**: `toggleAll()` 对全部 `selectableUnits` 取反；筛选条若只做视觉过滤，用户点「全选」仍会选中隐藏单元并静默入库。不定代价：精确筛选形同虚设。
- **设计锚点：** `docs/design/decisions/tg-secondary-menu-2026-10-20.md` §7 红线 4（BUG-327）
  - 冲突: BUG-327「默认全选，用户只做减法」与用户本轮「默认不该全选」冲突，D3 一并拍板；A/B 均改变默认行为，C 维持旧口径
- **请求：** D3 选 A（可见单元作用域 + 隐藏选中显式计数/清除）、B（切筛选清空选中）还是 C（维持现状）？

**A. 可见单元作用域（推荐）**
- 涉及: `tauri-shell/src/components/TgFilterPanel.tsx`、`tauri-shell/src/i18n/locales/{zh-CN,en-US}.json`
- 量化: 3 处派生状态（可见集 / 隐藏已选数 / 清除入口）+ `toggleAll` 改 1 处；按钮计数仍读 `selected.size`
- 回归风险: 中 — BUG-327 默认全选需随之改为「可见单元默认全选」或按用户另选；翻页合并不得复原已取消项
- 后果: 先筛后选生效，隐藏已选不再静默提交；可逆（回到 C 只改派生作用域）

**B. 切换筛选即清空选中**
- 涉及: 同 A，另加 1 个 effect
- 量化: 1 处清空逻辑
- 回归风险: 高 — 违反 BUG-327「只做减法」，用户每次改关键字都要重勾
- 后果: 语义简单但重复劳动多；多条件试筛时体验最差

**C. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（但筛选与全选互相抵消）
- 后果: 精确筛选后点全选仍选中筛选外单元；用户投诉「筛了也没用」会继续

## 4. 推荐组合与执行顺序

推荐 **D1=A + D2=C + D3=A**：先在前端把 166 单元缩到「第 6 集 = 11 单元」，全选只作用于这 11 个；本期不做季过滤（数据无季号），多季规则出现后按 D2=B 单独立项。执行顺序：

1. 先补 `docs/design/specs/feature-tg.md` 的「筛选命中工作台」章节（当前规格缺口）。
2. 再改 `TgFilterPanel.tsx`：筛选行 → `visibleUnits` → `toggleAll` 作用域 → 隐藏已选计数与清除。
3. 复用 `parseEpisodeRange` 与 BUG-1192 规则；不新增后端字段。
4. 新增真栈反向证伪脚本，证据落 `verify_shots/bug1194/`。

## 5. 落点与影响面

| 文件 | 作用 | 何时改 |
|---|---|---|
| `docs/design/specs/feature-tg.md` | 补筛选工作台规格（入口/筛选条件/选择作用域/计数） | 拍板后立即 |
| `tauri-shell/src/components/TgFilterPanel.tsx` | 筛选行、可见集派生、全选作用域、隐藏已选清除 | D1=A / D3=A 通过后 |
| `tauri-shell/src/domains/tg/ingestLanding.ts` | 集号 predicate 复用同一解析真源；如 D2=A 再扩季号 | 同上 |
| `tauri-shell/src/i18n/locales/*.json` | 筛选条件标签、隐藏已选提示 | 同上 |
| `tauri-shell/src/api/tg.ts`、`download-engine/crates/orig-media/src/*` | 仅 D1=B / D2=B 时需要 | 暂不动 |

## 6. 验收判据（反向证伪必须独立可证）

- V1 规则 19 加载 166 单元后，关键字「第6集」筛选结果恰好 11 单元；把筛选条件去掉必须回到 166，证明筛选不是空转。
- V2 集号筛选 `ep=6` 结果 11 单元、`ep=10` 结果 8 单元，与 §1.1 的生产解析计数一致；装回「不解析集号」的旧实现必须判红。
- V3 筛选后点全选，仅可见单元进入 `selected`；隐藏已选计数与清除入口可见；把 `toggleAll` 改回遍历 `selectableUnits` 必须判红。
- V4 季过滤在本规则下不渲染（0/166 无季号），不出现「永远空结果」的控件；若 D2=B 落地，未标季单元须显式归组而非丢弃。
- V5 翻页追加单元后，手工取消的勾选不得被还原；BUG-1191 新增差集标记仍在。
- V6 默认勾选口径按 D3 拍板结果断言；若选 A，初始选中只包含可见可入库单元，若沿用 BUG-327 则断言全选，二者互斥。
- V7（M2 历史判据，M3 起不再作为当前实施判据）：`verify_bug1194_precise_filter_deferred.cjs` 曾静态断言 `TgFilterPanel.tsx` 与两份 i18n 不含 `filterUnitsByPrecise` / `visibleUnits` / `tg-filter-precise` / `tg.filterPrecise*`。BUG-1280 引入的 `visibleUnits` 已让该静态门过期；M3 的新契约以 V8 为准，旧脚本在 MANIFEST 标 `superseded-by`，不得拿它否定关键词 chip。
- V8（M3 chip 口径判据）：新关键词 chip 必须满足 `docs/design/specs/feature-tg.md §9.5` 全部契约；判据脚本须同时证明（a）chip 文本来自 `filter.keyword` 且可删/可加/可多片 AND 收敛；（b）旧常驻条（集号/季号/输入框）装回必红；（c）可见计数、全选作用域、勾选提交三者同源；（d）匹配只用 caption，验证文字不得再宣称匹配文件名。
- V9（M20 位置判据，与 V8 叠加）：`verify_bug1194_filter_input_placement.cjs` 用视口相对几何证明筛选控件与返回/状态按钮同一行（中心 Y 差 ≤18px）、控件高 ≤44px 不换行、标题位无静态「筛选命中」、标题栏到列表之间无第二控件行；chip 增删与 caption-only 口径分别仍由 V8 与 `verify_bug1309_caption_only_copy.cjs` 守卫（后者 L5 从可见副条文字改为控件 `title`，因用户裁定删除该行）。
- V10（M21 当前统一形态判据，叠加 V8/V9）：`verify_bug1194_unified_search_input.cjs` 证明两域输入框同高/同圆角/同边框/同底色、点框即聚焦、草稿输入即过滤、回车固化标签、媒体库框在标题栏内单行不溢出；两域既有语义（`verify_bug1028_filter_chips` / `verify_bug1146_media_search`）不得回退。

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 问题不是「全选按钮坏了」，而是选择粒度错位；需要在筛选列表加关键字/集/季精确筛选，并重新定义全选作用域；默认全选冲突一并拍板 | §0 / §2 / §3 D1–D3；git-bug `80dac98`（BUG-1194） | 用户 2026-11-26「一部视频10集,但是列表有上百条,全选怎么过滤? 而且筛选->列表->精确筛选(关键字,集,季),我感觉需要加的是这样的需求.」 |
| `M2` | **撤回 M1 的实施**：二次筛选延后不做。此前 20:16 的「按推荐 B 直接改代码」只授权评估档范围内的 A 计划项，精确到命中列表的二次筛选不在其列；实现中的常驻筛选条样式拥挤不可用 | 本文 §6 V7（历史判据）；`TgFilterPanel.tsx` 回退至 `f2f9caf4^` 基线；git-bug `80dac98` 复报回退 stage:分析 | 用户 2026-11-27 00:21「二次筛选不是延后不做吗? 当前这丑陋的样式完全无法使用. 你是看不到人话?」+ 截图（关键字框 + 集号 + 季号暂缓说明） |
| `M3` | **窄范围重启**：只把「筛选：XXX」的静态文案替换为可删除、可追加自定义文字的关键词 chip；多 chip 按 AND 收敛到消息正文（caption），全选只作用可见单元。不恢复旧关键字输入框/集号/季号控件；M2 对旧样式 NG 的裁定继续有效 | 本文首部「当前裁定」/ §6 V8；`docs/design/specs/feature-tg.md §9.5`；`TgFilterPanel.tsx`；`verify_bug1194_keyword_chips.cjs`；git-bug `80dac98` 重开 | 用户 2026-12-08「点击规则内容,筛选: XXX 这里应该是XXX的输入框,相当于标签一样带X,后续可以+自定义文字,比如 第五集,YYY. 更精细化.」 |
| `M20` | **推翻 M3 的摆放**：chip 不是第二行副条，而是取代「筛选命中」标题位的输入样式控件；第二行整行删除、caption-only 退到 `title` 提示。chip 语义/作用域不变 | 本文 §6 V9；`docs/design/specs/feature-tg.md §9.5`；`TgFilterPanel.tsx`；`verify_bug1194_filter_input_placement.cjs`；git-bug `80dac98` 评论 | 用户 2026-12-08 22:30「问题说的很明确吧. 筛选改成输入框. 现在位置不对,样式不对,组件多了一行.」 |
| `M21` | **推翻 M20 的「+ 添加文字」**：TG 筛选与媒体库共用 `TokenSearchInput`；点框即光标、输入即搜索、回车才固化标签；媒体库框同形态并在标题栏内单行不溢出 | 本文 §6 V10；`docs/design/specs/feature-tg.md §9.5`；`token-search-input.tsx` / `TgFilterPanel.tsx` / `FilesGlobalSearch.tsx`；`verify_bug1194_unified_search_input.cjs`；git-bug `80dac98` 评论 | 用户 2026-12-08 22:50「不需要多此一举的\"+ 添加文字\",点击就是光标,输入就是搜索. 媒体库的搜索框改成一样的. 媒体库现在样式是破的.」 |

## 变更记录

| 日期 | 变更 | 作者 |
|---|---|---|
| 2026-11-26 | 初版：实读 + 真栈量化 166 单元 / 677 消息 / 157 集号可解析 / 0 季号；定性为选择粒度错位；给出 D1–D3 六字段决策项与 V1–V6 反向判据；只评估，不改产品代码 | 架构分析（AI 协作者） |
| 2026-11-27 | M2 用户判 NG：整块撤回二次筛选实现（代码/i18n/验收脚本），阶段回退 stage:分析；评估档保留，V7 为当时判据 | 架构分析（AI 协作者） |
| 2026-12-08 | M3 用户窄范围重启：只做关键词 chip（带 X、可追加、caption-only、可见集作用域）；V7 降为历史、V8 为当前判据；先规格后判据后实现 | 架构分析（AI 协作者） |
