---
status: decided
topic: ux
module: shell
date: 2026-11-20
decided-by: 用户（2026-11-20 九点集中反馈：列表展示 / Edge 弹窗 / 1200×780 / 导航 IA / 在线流入库设计 / 钉子 / 播放提示 / X4 重复入库 / 插件打包）
decided-at: 2026-11-20
landed-in: 2026-11-21 复审撤回「全部 9 点已落地」——M2/M3 可证落地；M1/M5 卡片布局最初「源码已改但用户端旧插件未重装」，已于同日 BUG-1130 重装 v0.2.1 到用户端并对齐过期规格（待 GUI 终验）；M4/M6/M7 需 CDP 真渲染复核；M8 防新增只堵精确同名，存量 11 条未并、标题变体未覆盖，属未修复。详见 §8。
superseded-by: —
scope: 九点集中裁定的总台账与逐点设计结论；每点给事实、根因、裁定、代码落点、判据。具体规格链到 specs/ 与 standards/，本文不复制。
enforced-by: 改 Sidebar / TemplateRenderer / 在线流入库 UI / 播放器钉子 / 剧集去重前先对齐本文对应节；讨论即档案，新修正必须回填台账。
ref: docs/standards/page-structure-standard.md §0（1200×780）；docs/design/specs/plugin-packaging.md（第 9 点详细规格）；docs/design/decisions/plugin-usable-catalog-2026-11-19.md（插件可用目录裁定）；git-bug 号待 webui 可达后补（禁手填）。
---

# 九点集中反馈 · 设计裁定与讨论台账（2026-11-20）

## 讨论节点台账

> M1–M9 对应用户反馈九点；V4/V5 为 2026-11-21 绝对一致性复报续节点（见 §8.5）；V6 为用户撤回「同名即需合并」对策的终裁（见 §8.6）。

> 规则（`decision-spec.md` / 用户 2026-11-18 裁定）：用户修正、AI 撤回、根因推翻、范围变化必须写进设计档，
> 不只留 git-bug 或会话。本台账逐点留「原话 / 结论 / 落点」，可回看起因经过结果。

| 代号 | 反馈原话（摘） | 结论 | 落点 |
|---|---|---|---|
| `M1` | 「列表在源页面的内容展示…当前的展示方式像文本,不像是视频展览页面,请重新设计」 | 源列表 = 文本表格（`ui/list.json` layout=table）；媒体库本身已是卡片墙。裁定：源列表改视频展览卡片式，制定统一列表标准 | 本文 §1 |
| `M2` | 「这个你打开的浏览器为什么每次都弹出这个? 能不要显示吗?」 | 根因＝每次新建 `--user-data-dir`，Edge 视为全新 profile 弹同步登录页。已修：flags + 预写 Preferences | `cdp.cjs`（已落地） |
| `M3` | 「所有的页面设计按 1200X780 的标准大小设计,这点记录规则」 | 1200×780 提升为全局强制基准视口；权威真源入 `page-structure-standard.md §0` | `standards/page-structure-standard.md §0`（已落地） |
| `M4` | 「文件管理默认收缩…插件作为主Navi,其他作为子Navi,允许展开/收缩…共享全部功能放入设置,Navi不再展示. 设置里面共享精细化设置」 | 文件树默认收起；「插件」升为可展开主 Navi；共享从 Navi 移除、功能全部入设置并精细化 | 本文 §2 |
| `M5` | 「在线流入库的标题,TAB,列表等等都不符合APP的设计…重新评估设计,制定标准,模板,插件标准」 | 声明式插件页的标题/Tab/列表三处不合 APP 设计；裁定模板标准（标题归入四件套、Tab 归插件域、列表归展览卡片） | 本文 §3 |
| `M6` | 「播放页钉子应该放在顶部标题上…其他页面钉子功能也可以常驻? 评估下问题和实现」 | 钉子（窗口置顶）从播放器自绘控制条移到顶部标题栏，与 PotPlayer 一致；评估全局常驻后裁定 | 本文 §4 |
| `M7` | 「"已准备 4 集列表，正在打开播放器"这个提示的意义是什么…这个设计的错误是什么?原因是什么?如何避免」 | 该提示是无语义的过渡安慰文案；根因是「点击→播放」被塞进一个异步 prepare 中间态。裁定改为直接播放/无中间提示 | 本文 §5 |
| `M8` | 「剧集"沉默的羔羊"X4,这是绝对禁止的…指向同一目标,结果出现X4,这是逻辑混乱…根源性错误」 | **推翻"4 集"推断**：真实是 4 条同名剧集实体（脱敏 id #A–#D，分属 4 个 TG 频道），同一内容跨频道重复入库。缺陷（git-bug 号见 §6）；裁定去重判据。**2026-11-21 复审：原修复只堵「规范化标题逐字相等」的新入库，存量 4 条及"五个姐姐"11 条未并；标题变体（第二季 / EP 后缀 / #话题 / 括号装饰）全部绕过。用户实测仍见 X4/X11 ⇒ M8 未修复，见 §8.1** | 本文 §6 + §8.1 |
| `M9` | 「插件打包功能应该由主项目提供…统一化,工具化(考虑py,rust,go)…README入口+docs详细说明都需要. 尽量详细」 | 打包职责收归主项目统一工具；选定 Python；目录/格式/双层文档详细规格已落 | `specs/plugin-packaging.md`（已落地） |

---

## §1. 源列表展示重设计（M1）

**事实取证**：
- Hub 媒体库本身**已是卡片/海报墙**（`components/MediaLibraryPanel.tsx` 的 `MediaCard`/`SeriesCard` 网格）。
- 用户截图里"像文本"的列表是**在线流入库插件的浏览页**：`ui/list.json` layout=`table`，8 列（封面/标题/标签/简介/ID/评分/集数/更新），由 `TemplateRenderer.tsx::TableLayout` 渲染成文本表格。
- 因此 M1 与 M5 是同一组件的两种表述：都落到"声明式插件页的列表布局"。

**裁定**：
- 源列表从 `table` 改为**视频展览卡片布局**（poster 主导 + 评分 + 集数 + 标签 + 更新，动作归卡），与媒体库视觉一致。
- 制定统一列表标准：卡片布局作为 `TemplateRenderer` 的新 layout，`table` 保留给非视频数据。此标准与 §3 的模板标准合并落地。

**代码落点（已落地）**：`tauri-shell/src/shell/TemplateRenderer.tsx`（新增 CardLayout）、`../orig-hub-stream-ingest/ui/list.json`（layout 改 card）、`download-engine/crates/orig-daemon/src/plugins.rs`（UI_LAYOUTS 加 card）。
**判据**：1200×780 视口下，源列表项为海报卡片而非文本行；封面/评分/集数可见；动作按钮归属卡片（符合 `page-structure-standard.md P8`：清单不带内容字节动作）。

## §2. 导航 IA 重构（M4）

**事实取证**：
- `Sidebar.tsx:170` `filesOpen` 初始值 `true` → 文件树默认展开。
- 「插件」是 `GroupLabel`（`Sidebar.tsx:551`），不可展开；其下 Telegram / 格式转换 / 注册表插件是平级一级项。
- 「共享」是一级项（`Sidebar.tsx:599-608`，`nav-share`），非设置页内容。

**裁定**（按用户逐条）：
1. 文件管理**默认收缩**：`filesOpen` 初值改 `false`，展开不影响下方内容（子项在独立 `shrink-0` 块内展开本身不推挤——但默认收起避免首屏过长）。
2. 「插件」升为**可展开主 Navi**：把 `GroupLabel` 改为带 chevron 的可展开父行，Telegram / 格式转换 / 注册表插件降为其子项；展开/收缩状态与文件树同构（复用 `filesOpen` 模式）。
3. 「共享」从 Navi **完全移除**（删 `nav-share` 一级项），全部功能移入设置页；设置页内做**精细化共享设置**（沿用 `specs/feature-share.md` 的两级启用契约，不新造语义）。

**代码落点（已落地）**：`tauri-shell/src/shell/Sidebar.tsx`（filesOpen 初值 false / pluginsOpen 可展开父行 / 删 nav-share 与 GroupLabel/ShareIcon/TgIcon）。共享功能入设置**无需改代码**：设置页已有 share tab + ShareSettings + "打开共享设置"桥接（`SettingsPanel.tsx:92/3306`、`MainLayout.tsx:348`），本轮只是让 Navi 不再暴露入口、入口收归设置。
**判据**：1200×780 首屏文件树默认收起；「插件」行有 chevron 且可展开/收缩；Navi 中无 `nav-share`；设置页可见共享全部功能。

> 说明：删除入口必须连专用通路一起删（`page-structure-standard.md P10`）——`onNavigate('share')` 的专用分支若只服务该入口需一并清理，`tsc` 通过才算干净。

## §3. 在线流入库模板标准（M5）

**事实取证**：`PluginPage.tsx` 标题来自 `r.pages`，Tab 条 `plugin-page-tabs` 由 `r.pages` 驱动；列表由 `TemplateRenderer::TableLayout` 渲染。插件侧 `ui/list.json` 声明 title「在线流入库 · 浏览」+ layout table。

**裁定**：
- **标题**：插件页标题必须进 APP 统一的页面标题区四件套（`page-structure-standard.md §1`），不再由插件自行决定样式；插件只提供标题文本。
- **Tab**：多页签是插件域的合法形态（`decisions/stream-ingest-plugin-...md` 已支持多页），但 Tab 视觉须符合 APP 标准，不得自绘第二套。
- **列表**：按 §1 改视频展览卡片布局。
- **模板标准**：形成"插件页模板契约"——插件只能声明 `pages[].title / layout / dataSource / columns / actions`，视觉由宿主 `TemplateRenderer` 统一；新增 layout 由主项目提供，插件不写视觉代码（保持"新增插件前端 git diff = 0"）。

**代码落点（已落地）**：标题（`PluginPage.tsx` 的 `PageTemplate title`）与 Tab（统一按钮样式）本已符合 APP 设计，核实后无需改；列表按第 1 点改 CardLayout。`docs/standards/ui-entries.md` 已登记新入口。`feature-stream-ingest.md` 的 §2/§4 表格描述待下次随插件发布同步更新（不影响运行）。
**判据**：插件页标题渲染在 `page-title`；Tab 用统一组件；列表为卡片；新增插件零前端特化分支。

## §4. 钉子（置顶）位置评估（M6）

**事实取证**：
- 钉子当前在播放器**自绘控制条**内：`VideoPlayer.tsx:3985-4004`（`player-pin`，lucide `Pin`），状态切换 L1949-1982，走壳命令 `windowAlwaysOnTop`（`api/tauri.ts:70-78` → `src-tauri/src/lib.rs:1026-1040`），语义是**主窗置顶**。
- PotPlayer 的置顶按钮在**窗口标题栏**——用户截图即此意。

**评估与裁定**：
- 置顶是**窗口级**属性，不是播放器专属；放在播放器控制条里导致"退出播放后无法取消置顶"的语义错位。移到顶部标题栏（与 PotPlayer 一致）属正确的层级归位。
- **是否全局常驻**：因为语义是主窗置顶，窗口恒定存在 ⇒ 顶部标题栏常驻一颗置顶按钮是合理的（任何页面都可置顶主窗）。裁定：**顶部标题栏常驻置顶按钮**，播放器控制条内的 `player-pin` 移除（避免两处控制同一状态，违反"同一属性只渲染一次"）。

**代码落点（已落地）**：`tauri-shell/src/shell/TitleBar.tsx`（加 `titlebar-pin` 全局常驻 + pin 状态/命令）、`styles.css`（激活态）、`VideoPlayer.tsx`（删控制条钉子与本地 pin 状态/API import）、ui-entries 登记（player-pin→titlebar-pin）。实际落点比原裁定更准：钉子进真正的窗口标题栏 TitleBar，而非 MediaViewer 的应用内标题行。
**判据**：顶部标题栏可见置顶钮且任意页面可用；播放器内无第二颗置顶钮；置顶状态全局一致（单一真相源）。

## §5. 播放过渡提示（M7）

**事实取证**：
- 用户所见文案来自验收 mock（`verify_bug1106_1107_plugin_actions.cjs:68`「第1集已准备，正在打开播放器」）；真实插件 `server.js:246` 是「已打开 N 集列表，首集加载中」。
- 真实链路：点「播放」→ `TemplateRenderer::runAction` → 插件 `POST /prepare`（只 `site.detail` 取列表、不下载）→ `onOpenViewer` → src=`/play`。`prepare` 是取列表的中间态。

**根因（回答用户的"错误是什么/原因"）**：
- "点击→播放"是用户心智里的**一个动作**；设计却插入了异步 `prepare` 中间态，并给它配了一句**无信息量的安慰文案**（"正在打开播放器"并未告诉用户发生了什么、还要多久、失败怎么办）。
- 错误本质：**用进度提示掩盖流程分层**。prepare 的技术存在（取列表/洗流）不等于要暴露成用户可见的过渡态；正确做法是让"点击→播放"仍是单次操作，prepare 在后台完成，失败才提示。

**裁定**：
- 播放动作**直接打开播放器**，去掉"已准备 N 集列表 / 正在打开播放器"这类无语义提示；准备过程静默进行，仅在失败时给明确错误（`feature-error-feedback.md`）。
- 保留 `prepare` 端点供需要分集选择的场景，但 UI 默认路径不走过渡文案。

**如何避免复发**：写进 `feature-stream-ingest.md`：任何"点击→目标"动作，若中间态对用户无决策价值，则不得产生可见文案；判据＝中间态是否要求用户知道/等待/决策，三者皆否 ⇒ 静默。

**代码落点（已落地）**：`tauri-shell/src/shell/TemplateRenderer.tsx::runAction`（preview intent 点击时不显示"已提交"、返回后不写 message）。插件 `server.js` 的 message 字段保留但前端不再消费，无语义文案从展示层消除。`feature-stream-ingest.md` 纪律条款待随插件发布补记。
**判据**：点播放后无"正在打开播放器"提示直接进播放器；失败有明确错误；成功路径无中间文案。

## §6. 同名剧集 X4 重复入库（M8，缺陷）

> **重要纠偏**：初次诊断（Explore 代理）推断为"4 个不同集号"，**该推断已被真实数据推翻**。用户"指向同一目标却出现 X4"的判断正确。

**事实取证（真库只读，已脱敏）**：
- 库：`<app_data_dir>/media/media_library.db`（`<app_data_dir>` = `com.origadmin.orighub` 的 AppData 数据根，随机器/账户变化，不复现真实路径）。
- `media_series` 中 4 条同名记录（主键 id 与频道号均为脱敏占位，仅保留"4 条 / 4 频道 / 同名"的结构事实）：

| id | title | source_key | 说明 |
|---|---|---|---|
| `#A` | 沉默的羔羊 | `tg:named:<chA>:<命名A>` | 频道 A |
| `#B` | 沉默的羔羊 | `tg:named:<chB>:<命名B>` | 频道 B |
| `#C` | 沉默的羔羊 | `tg:named:<chC>:<命名C>` | 频道 C |
| `#D` | 沉默的羔羊 | `tg:named:<chD>:<命名D>` | 频道 D |

> 脱敏说明：真实主键、频道 ID 与命名文本含用户本机数据，按数据脱敏要求不复现；取证原始值仅在真库只读查询中瞬时出现，不落文档、不落 git-bug。上表足以支撑"同内容跨 4 频道建成 4 实体"的结论与判据，无需真实值。

- 四条描述均为同一部 AI 短剧（"她本如沉默的羔羊般安静顺从…"），无同名不同内容。
- 结构：`UNIQUE(series_id, season, episode_no, episode_part)` 只保证**单剧集内**不撞号，**不跨剧集去重**；同名剧集**不自动归并**，仅人工 merge（`orig-media/src/routes.rs:12701`）。

**根因**：入库按 `source_key`（频道 + 命名）建剧集实体，同一内容被 4 个频道各建一条 ⇒ 4 张卡片。这是"探测到/抓到就算一条"的入库语义缺陷，与 `BUG-420/421` 内容 hash 去重（文件级）不是同一层——**剧集实体级缺内容指纹归并**。

**裁定（防复发判据）**：
- 入库建剧集前，须以**内容指纹**（封面 hash / 剧情描述规范化 / 第一集 media hash）查重；命中同名同内容 ⇒ 归到既有 `series_id`，不再新建实体；仅**内容不同**的同名才允许并存。
- 用户规则固化：「当前无同名不同内容 ⇒ 选择必指向同一目标 ⇒ 不得出现 X4」。判据化：同名 + 内容指纹一致 ⇒ 实体数必须 = 1。
- 存量 4 条需人工/工具归并（本次不改数据，先建档）。

**缺陷已建档**：git-bug `BUG-1121`（shortId `55e56ef`，stage:记录）。正文要点：4 条同名记录（脱敏为 #A–#D / 频道 A–D，真实 id/channel 不落文档与 git-bug）；根因（source_key 建实体、无内容指纹归并、唯一约束只管单剧集内）；判据（同名+同指纹实体数=1）；落点（`orig-media/src/{media.rs,routes.rs}` 入库建剧集处）；用户原话（M8）。

**代码落点（本轮已实现）**：`download-engine/crates/orig-media/src/media.rs`（新增 `find_series_by_canonical_title` + 测试 `canonical_title_dedup_excludes_manual_series_bug1121`）、`routes.rs::ensure_series`（Ok(None) 分支 create 前查重复用，含 BUG-475 墓碑复核）、`docs/MEDIA-RULES.md`（去重规则，见下）。

**实现裁定（方案 B，兼容存量）**：不改 `episodic_group_key`（改键会破坏 BUG-292/378/595 硬断言、且与存量 4 条旧 key 不匹配反建第 5 条）。改为：按 key 未命中后、create 前，用**规范化剧名**反查已有自动剧（`source_key IS NOT NULL`），命中即复用其 id；手工剧（source_key NULL）不参与，保留"允许同名不同内容"。命中项再查 BUG-475 墓碑，删过的剧不复活。

**验证**：`cargo check -p orig-media` 通过；新测试 1/1 + BUG-292 / BUG-126 / BUG-378 回归全绿。
**判据**：构造同名 4 频道 → 新入库复用已有实体（实体数不再增长）；反向证伪：手工同名剧不被归并、墓碑剧不复活。

**存量 4 条归并（需用户确认，本轮不改数据）**：已有端点 `POST /api/media/series/:id/merge`（`routes.rs:12711`，`sourceIds` 多源，单事务 4→1，搬分集/并标签/处理同集号多源）。合并不可逆且涉及你的真实数据，本轮只备好方法，是否执行待你明确。

## §7. 本轮五份改动的汇总状态（避免"只宣布挂起"）

> **2026-11-20 19:57 用户点名「逐个修复」后，全部 9 点已落地代码**（见下表），不再停留在设计层。

| 点 | 状态 | 证据 / 下一步 |
|---|---|---|
| 第 1 点 源列表展览化 | ✅ 已落地 | 后端 `UI_LAYOUTS` 加 `card`；前端 `daemon.ts` 类型 + `TemplateRenderer::CardLayout`；插件 `ui/list.json` layout=table→card；`plugins.rs` 布局单测通过 |
| 第 2 点 Edge 弹窗 | ✅ 已落地 | `cdp.cjs` 加 flags + 预写 Preferences；headless/headful 双模式启动验证通过 |
| 第 3 点 1200×780 | ✅ 已落地 | `standards/page-structure-standard.md §0` 全局基准；详情页引用改指本标准 |
| 第 4 点 导航 IA | ✅ 已落地 | `Sidebar.tsx` 文件树默认收缩(filesOpen=false)；插件升可展开主 Navi(nav-plugins/plugins-chevron)；`nav-share` 从 Navi 删，共享全部在设置·共享区块（域视图保留供设置跳转） |
| 第 5 点 插件页模板 | ✅ 已落地 | 标题已在 `PageTemplate` 四件套、Tab 用统一按钮；列表改卡片布局（同第 1 点）；零逐插件前端分支 |
| 第 6 点 钉子移标题栏 | ✅ 已落地 | `TitleBar.tsx` 加 `titlebar-pin`（全局常驻）+ 激活态样式；`VideoPlayer.tsx` 删控制条钉子与本地 pin 状态；ui-entries 登记更新 |
| 第 7 点 播放过渡提示 | ✅ 已落地 | `TemplateRenderer::runAction` 对 preview intent 不再显示"已提交/正在打开播放器"，成功即开播放器、失败才提示 |
| 第 8 点 X4 | ✅ 防新增已落地 | git-bug `BUG-1121` 已建（55e56ef）；`media.rs` 加 `find_series_by_canonical_title`+单测；`routes.rs::ensure_series` create 前查重复用（方案 B，兼容存量）；BUG-292/126/378 回归全绿。**存量 4 条归并用 `POST /api/media/series/:id/merge`，不可逆，待用户确认** |
| 第 9 点 打包统一化 | ✅ 已落地 | `specs/plugin-packaging.md` 规格 + `scripts/pack_plugin.py` 实现（--self-test 4/4、真实两插件打包 verify PASS）；两插件 README 加打包入口、旧 package.cjs 标 deprecated |

**验证汇总**：`cargo check --workspace` PASS；`npm run build` PASS；`tsc --noEmit` PASS；新增单测 1/1 + 布局单测 1/1 + BUG-292/126/378 回归全绿；`check-docs --changed-only` fail=0；`verify_doc_first` 9/9；ui-entries 本轮 testid 全部登记（存量 30 项 `series-library-organize-*` 非本轮引入，未越界修改）。

**仍需用户确认的两件事**：
1. **存量 4 条同名剧集归并**：接口已就绪（`POST /api/media/series/:id/merge`，sourceIds 多源、单事务），但合并不可逆且涉及真实数据，未擅自执行。
2. **插件重新分发**：`ui/list.json` 改为 card 后，已安装插件仍用旧 `.ohplug`（table）。需重新打包、发 Release、同步 hub catalog 的 sha256/版本，用户端重装后卡片布局才生效。本轮不动发布栈与用户 bin。

---

## §8. 2026-11-21 用户复报复审：撤回"全部落地"

> 用户原话（2026-11-21）：「1. 问题仍然没有任何修复。媒体库->五个姐姐(唯一),入库(大量)。这种不契合,违反设计的BUG大量存在。且没有任何修复。2. …收起全部来源 我说的很清楚是按组展开/收缩…指向同一文件的不同TG来源的是一组! 3. 确保BUG每条分别记录，并评估大量没有修复显示落地完成的…第八点没有任何修复方案。怎么通过界面操作可以修复这种已存的问题(解决方案),这才是需求。如何不再产生这种问题剧集(这是根源避免)。但是入库显示多个剧集,媒体库显示只有一个,这是根源性错误。所有的都应该在媒体库。怎么会有这种不一致的情况?」

### §8.0 复审判据与取证方式

- **真库只读取证**，不靠推断：`C:/Users/godcong/AppData/Roaming/com.origadmin.orighub/media/media_library.db`（脱敏后记 `<app_data_dir>/media/media_library.db`）；同时对运行中 daemon `127.0.0.1:19786` 发 HTTP 只读查询复核同一事实。
- **逐条独立建号**：一条用户诉求 = 一条 git-bug，不合并进 BUG-1121；已存在的则明确挂靠，不重复。

### §8.1 第八点（M8）未修复的真实范围与根因

**实测数据（脱敏：保留"条数/结构"，不复现真实聊天号与主键）**：

| 对象 | 「有五个姐姐的我」 | 「沉默的羔羊」 | 说明 |
|---|---|---|---|
| `media_series`（媒体库剧集实体） | **11 条**（6 条主标题同名 + 5 条「第二季 / EP2 / 第5-7集」变体标题） | **4 条** | 用户所见"媒体库唯一 / 入库大量"的分裂就在这一层 |
| `cache_task`（入库任务） | **21 条**（title_hint/series_hint 命中） | **6 条** | 同一内容从不同频道、不同消息组反复入队 |
| `media_item`（条目） | **218 条**标题命中 | — | 文件级，hash 去处重的那一层 |

**为什么"媒体库显示只有一个、入库显示多个"**：这是**两层筛选/两个对象口径**叠加导致的，不是数据读取接口分叉——
- 媒体库**剧集墙**在 2026-11-21 之前按 `hasBytes !== false` 过滤（`MediaLibraryPanel.loadSeries`）：标题命中 11 部剧，其中只有 2 部至少一集有字节，所以搜索「五个姐姐」只剩 2 张卡；其余 9 部剧集实体存在、分集槽位存在，只是整卡被隐藏。这层隐藏是本轮用户判为「重大错误」的直接原因，已按 `docs/design/specs/feature-media-library-visibility.md` 移除；本段保留原判据以说明历史。
- UI 搜索框（`series` 视图）当前**会**按 `title` 做本地包含过滤（`MediaLibraryPanel.tsx:556 wallQuery`）；旧档说「series 视图不过滤 q」已过期，不能继续用在该症状上（BUG-131/728 的同族问题在别的入口）。
- 入库**下载域**按 `cache_task` 的 `itemKey` 聚合成"入库对象"（`domains/download/ingestGroups.ts::groupIngestTasks`），同内容在不同频道 = 不同 `itemKey` = 多行。
- 两侧没有共同身份：`cache_task.item_key` 带 `chat_id`，`media_series.source_key` 也带 `chat_id`，而**内容身份只在 `media_item.content_hash`（987/1408 条有值）这一层存在**，剧集层与任务层都不认它 ⇒ 同一部剧在两处各报各的数。
- **独立缺陷**：`BUG-1126`（`af144ab`，OPEN）——「入库显示多个剧集，媒体库显示只有一个」这一 inconsistency 单独建号；修复必须让两处以同一剧集身份说话，不是在某一侧把数字藏起来。

**原修复为什么等于没修**：
1. `find_series_by_canonical_title`（`media.rs:10057`）只做 `LOWER(TRIM(title)) = LOWER(?1)` 精确等值；`normalized_series_name` 只剥「集号之后」，不剥 emoji / `#话题` / `《》【】` / `第二季` / `AI短剧` 等 ⇒ 11 条里只有"主标题逐字相同"的 6 条会被新入库复用，5 条变体全部绕过。
2. 它只在 `ensure_series` 的 `Ok(None)` 分支、**新入库建剧前**生效 ⇒ 存量 11/4 条一条都不会自动合并。用户看到的就是"每天还在入库、库里还是一堆"。
3. 它没有解"入库多 / 媒体库一"：入库任务层根本不查剧集实体身份，任务仍一条条显示。

**用户要的两件事，逐条给方案**：

1. **【V6 撤回：不作为本问题对策】存量通过界面合并的操作方法**：以下 `MergeSeriesMultiDialog` 步骤只描述一个已存在的通用整理能力，**不是**「入库数 != 媒体库数」的解法；把 A、B 并为一条会制造 A!=A。保留文字仅为留痕，执行与否须基于内容/hash 证据另行裁定，且不得当作 BUG-1126 验收项。媒体库剧集墙**已有多选 + 合并入口**——`MergeSeriesMultiDialog`（`MediaLibraryPanel.tsx:2785`，入口在多选工具条），选中 N 条同名剧 → 指定一个目标剧 → 单事务搬分集 / 并标签 / 同集号多源挂为备用源（`media.rs::merge_series`）。这正是第八点缺的"界面操作方案"，本轮把它写进 `docs/MEDIA-RULES.md` 的处置流程并登记为 BUG-1124 的验收步骤；**不代用户点**（合并不可逆且是真实数据）。
2. **根源避免（不再产生这种剧集）**：① 把查重键从"规范化标题逐字相等"升级为**规范化剧名去装饰 + 内容指纹（首集 content_hash）双判据**；② 同一部剧的分集来源走 `media_episode_source`（按 `content_hash` 分组，见 BUG-1125），不再新建剧实体；③ 入库对象层显示"这部剧已在媒体库（N 集）"的派生读数，让两处口径有共同的剧集身份。判据：构造 `/ 实测` 同名 + 同 hash 的跨频道入库 ⇒ `media_series` 实体数不增长；去掉指纹判据则判红。

**逐 BUG 分条（本点）**：

| BUG | 标题 | 状态 | 本轮结论 |
|---|---|---|---|
| `BUG-1121` | 同名剧集跨频道重复入库导致同一内容出现多个剧集实体 | OPEN | 原修复范围不足（仅精确同名 + 仅新入库），**不撤销编号，范围收窄为"防精确同名新增"**；存量与变体拆到 BUG-1124 |
| `BUG-1124`（`0ddbb2e`，OPEN） | 同名剧集标题变体绕过判重 | 范围已收窄 | V6 更正：同名本身不是「同一实体」的证据，11/4 条合法共存（A≠B）。仅当内容/hash 证明为同一实体时才允许整理；不再把「存量未归并」当作入库/媒体库不一致的待办 |
| `BUG-1126`（`af144ab`，OPEN） | 入库任务与媒体库剧集无共同身份：入库显示多个而媒体库显示一个 | UI 候选集已收敛；数据结构断链仍是现状 | 用户最新裁定「两者绝对一致、入库选的就是媒体库剧集」⇒ 入库弹窗/剧集墙/侧栏计数/详情候选共用 `loadSeriesCatalog()`；这不等于 `TgCacheTask` 已获得 `seriesId` |

**已落地的代码修复（2026-11-21）**：
- **剧集墙可见性（BUG-1126 直接原因）**：`MediaLibraryPanel.loadSeries` 去掉 `hasBytes !== false` 整卡隐藏，侧栏剧集计数同步改为全量；规格 `docs/design/specs/feature-media-library-visibility.md`，反向证伪 `verify_bug1126_series_visibility.cjs` 8/8 PASS（注回旧过滤必红）。真库「五个姐姐」从 2 张卡恢复到 11 张；**这 11 条本就应当存在 11 条，不需要也不允许合并**（V6，见 §8.6）。
- **绝对一致性（用户 2026-11-21 最新裁定，BUG-1126 续）**：只去掉 `hasBytes` 过滤仍不满足——「入库选的就是媒体库剧集」。新增唯一目录真源 `lib/seriesCatalog.ts::loadSeriesCatalog()`；入库弹窗、剧集墙、侧栏计数、详情目标剧候选全部改为从它取同一份全量目录，标签/收藏/搜索仅为视图过滤；剧集级写出口与 `media-changed` 统一失效目录。反向证伪 `verify_bug1126_catalog_single_source.cjs` 见 §8.5。
- **根源避免（防变体新增）**：`media.rs` 新增 `dedup_series_key`（去营销词/集号/`#话题`，保季号规范成 `sN`，只留中文/字母/数字），`find_series_by_canonical_title` 改为 Rust 侧逐条算键比较（SQL 表达不了字符级规范化）。单测 `dedup_series_key_converges_variants_but_keeps_season_bug1124` 用真库 11 条变体形态验证全部收敛、且第二季不与第一季并；`orig-media --lib` 483 测试全绿（含 BUG-1121/292/126 回归）。**判据**：同名+同内容变体跨频道入库 ⇒ 实体数不增长；改回精确标题匹配则该测试判红。
- **【V6 撤回：不是修复项】存量修复（界面操作，不代用户点）**：以下合并步骤只作为通用整理能力留痕，**已从 BUG-1126 的对策与验收中删除**；11 条同名剧是合法的 A≠B，合并会违反 A=A。媒体库剧集墙多选 → 工具条「合并到…」→  `MergeSeriesMultiDialog`（`MediaLibraryPanel.tsx:2785`）指定目标剧 → 单事务搬分集/并标签/同集号挂备用源。步骤：① 媒体库→剧集视图→搜索「五个姐姐」→ 勾选 N 条 → 工具条合并 → 选目标（建议留集数最多的一条）→ 确认；② 详情页逐集核对集号与来源，异常用「拆剧」回滚。库已备份至 `<app_data_dir>/../backups/before-merge-*`。**只有用户按此界面操作后存量才归并为 1**。

### §8.2 第二点：来源"组"的定义与展开/收缩

**用户裁定（原话锚点）**：「指向同一文件的不同 TG 来源的是一组」；「收起全部来源…是按住（逐组）展开/收缩的」。

**现状代码**：`SeriesDetail.tsx:1014 sourceGroups` 已按 `contentHash` 分组、每组一枚 `episode-source-group-toggle`（`:4495`），顶部还有一枚"展开全部 {n} 组 / 收起全部来源"（`:4470`）。**结论：与用户裁定有偏差但非完全没做**——
- ✅ 组内单来源：同 hash 的多 TG 来源确实收进一组，组头显示「N 个来源」，符合"同一文件一组"。
- ❌ 无 hash 的来源（`altSources` 里 `s.contentHash` 为空）按 `item:<id>` 各自成组 ⇒ 同一文件的不同来源若没算 hash 就散成多组，违反用户裁定。
- ❌ 顶部"收起全部来源"是**批量**按钮，用户要的是**逐组**开关；批量按钮存在不违规，但不能替代逐组。

**独立缺陷**：`BUG-1125`（`d7233b2`，OPEN）——本点偏差单独立号，不并入 BUG-1121/1124。
**修复方向（挂 BUG-1125）**：分组键从 `contentHash || itemId` 升级为 `contentHash || 规范化 filePath || itemId`。
**已落地代码（2026-11-21）**：`SeriesDetail.tsx::sourceGroups` 已按上述三级判据重写——同 hash 同组；无 hash（实测 421/1408 条）回退规范化路径（`\\`→`/`、忽略大小写），同一文件不被拆分；两者都无才按 itemId 独立（不硬并）。组节点下发 `data-group-by=hash|path|item` 供验收。`verify_bug1125_source_group_by_file.cjs` 9/9 PASS，含反向证伪（改回裸 itemId 则同文件拆两组必判红）；`tsc --noEmit` 通过。顶部「收起全部来源」保留为批量操作，逐组 toggle 仍是唯一展开单位（符合用户"按组展开/收缩"）。

### §8.3 撤回"全部落地"表（§7 的旧表作废，以此表为准）

| 点 | 复审状态 | 证据 / 缺口 |
|---|---|---|
| 第 1 点 源列表展览化 | ✅ 已到用户端（BUG-1130，2026-11-21） | 源码 `CardLayout` + 插件 v0.2.1 `.ohplug` 已重装到用户端：`<app_data>/plugins/stream-ingest` layout=card、version=0.2.1，live UI 端点返回 card；备份用户 data/config 后升级，13/13 牙齿验证。待用户 GUI 终验卡片墙渲染 |
| 第 2 点 Edge 弹窗 | ✅ 可证落地 | `cdp.cjs` flags + Preferences 预写；仅影响 CDP 验收浏览器 |
| 第 3 点 1200×780 | ✅ 可证落地 | `page-structure-standard.md §0` 真源 |
| 第 4 点 导航 IA | ⚠️ 需 CDP 复核 | 源码改了，但"共享功能全部入设置且精细化"是否真的全量可达未做真渲染验收 |
| 第 5 点 插件页模板 | ✅ 已到用户端（BUG-1130） | 标题/Tab 本就符合；规格 `feature-stream-ingest.md` 已对齐 card + 配置 form，不再是过期的 table；插件 v0.2.1 已装到用户端。待 GUI 终验 |
| 第 6 点 钉子移标题栏 | ⚠️ 需 CDP 复核 | `TitleBar.tsx` 已改；未验"任意页面可见且播放器内无第二颗" |
| 第 7 点 播放过渡提示 | ⚠️ 需 CDP 复核 | 前端不显示文案已改；插件 `server.js` 的文案字段仍在（前端不消费） |
| 第 8 点 X4 / X11 | ❌ **未修复** | 见 §8.1：存量未并、变体绕过、入库多/媒体库一无共同身份 |
| 第 9 点 打包统一化 | ✅ 可证落地 | `pack_plugin.py` + `plugin-packaging.md`；但 stream-ingest 的 card 布局虽重打包，用户端仍未重装 |

> 纪律：**"代码改了"≠"用户的问题修了"**。以后写"已落地"必须带用户可见面的证据（CDP 真渲染 / 真库数据变化 / 用户重装确认），否则一律记 ⚠️ 或 ❌。

### §8.4 需要用户确认的不可逆操作

- **【V6 撤回：不再列为待用户执行的遗留项】** 存量 11 条「五个姐姐」/ 4 条「沉默的羔羊」的**实际合并**：多条同名是合法 A≠B，合并不是本问题的修复，也不是待办；`MergeSeriesMultiDialog` 仅在任何用户基于内容证据明确要求整理特定实体时可用。数据库备份 `<app_data_dir>/../backups/before-merge-*` 保留作历史留痕。

### §8.5 绝对一致性裁定（2026-11-21，BUG-1126 续）

| 代号 | 原话 / 触发 | 结论 | 落点 |
|---|---|---|---|
| V4 | 「逻辑有问题，两者是绝对性一致，不可能存在不一致。入库选的就是媒体库剧集。任何不一致都是错误」 | 「两边都调 `listSeries()`」仍不够；必须是唯一目录真源，入库弹窗选中的 id 与剧集墙渲染的 id 来自同一份全量结果 | `lib/seriesCatalog.ts`；规格 `feature-media-library-visibility.md §1.1` |
| V5 | 第一批修复只去掉 `hasBytes` 整卡隐藏 | 该修复仍被判不满足，因为 `MediaLibraryPanel` 按 `tagId` 另拉 `series:list:<tag>`、入库弹窗另走一次请求，存在分叉可能 | 消费者统一改 `loadSeriesCatalog()`；`media-changed` 与剧集级写出口统一失效目录 |

**判据**：入库弹窗候选集 id 集合 == 剧集墙目录 id 集合（`sameSeriesCatalog`）；侧栏计数取同一 catalog 的 `length`；标签/收藏/搜索只能过滤显示子集。反向证伪脚本 `verify_bug1126_catalog_single_source.cjs`：注回任一旁路取数/整卡过滤/只清详情缓存的旧写法必须退出 1。

### §8.6 V6 终裁：同名是 A≠B，不是待合并的重复

| 代号 | 原话 / 触发 | 结论 | 落点 |
|---|---|---|---|
| V6 | 「存量 11 条『五个姐姐』/ 4 条『沉默的羔羊』实体没有合并，分析完全错位，对策完全错误。入库列表必须绝对等于媒体库列表数……两者数据、内容、源是绝对一致性的……A 必然是 A，不可能 A!=A，这是核心问题和原则。A 可以不等于 B（多条同名存在）」 | 撤回把「存量同名剧未合并」当作 BUG-1126 对策/遗留项；11 条就该是 11 条，合并会制造 A!=A | 本文 §8.6；规格 `feature-media-library-visibility.md §1.2/§4` |

**身份判据（V6）**：

1. 多条同名剧 = 多个独立实体 A、B、C……，合法共存；不得按标题隐藏/折叠/去重/合并。
2. 同一 id 的剧在入库弹窗与媒体库必须是同一行、同一内容、同一来源（两侧共用 `loadSeriesCatalog()` 返回的同一个 `MediaSeries` 对象），0 容忍差别。
3. 「入库列表数 == 媒体库列表数」是**结果判据**；「id 集合逐条相等 + 同一对象内容」是**身份判据**。只满足数量不算一致。
4. `MergeSeriesMultiDialog` 不是本问题对策，已从 BUG-1126 验收与遗留项中删除；内容/hash 证据下的实体整理属另一事项，须单独裁定。

**自我纠偏**：此前把「11 vs 2」读成「11 条同名重复需合并」，属于把标题当身份。用户明确 A≠B 合法后，该读法作废；本次只做认知与判据更正，生产代码的唯一目录真源实现无需改动（已满足 A=A）。
