---
status: implemented
topic: ux
module: engine+shell
date: 2026-12-21
decided-by: 用户二次 NG（「摆脱当前实现，从需求入手重评；规则与文档必须遵守」）+ 规则裁定 A
decided-at: 2026-12-21
landed-in: BUG-1389（3311b1be 评审档 / eb0f85e1 规则与 UI 门禁 / 17b1dc76 实现重写 / feb3ed68 判据重写；本轮陈旧判据对齐）
scope: 文件管理「全部文件」域：需求重估、目标设计、规则合规、规则自身缺陷、验收判据
enforced-by: tauri-shell/verify/verify_bug1389_files_managed_content.cjs（47 项真栈 + 17 反向牙齿）、scripts/check_ui_rules.py、scripts/check-files-fixture-isolation.py、verify_bug299/334/400/403（已按域界限更新）
ref: git-bug BUG-1389（二次 NG）；取代 files-managed-content-assessment-2026-12-21.md
superseded-by: —
created: 2026-12-21
---

# 文件管理重新设计评估：需求 → 设计 → 合规 → 判据（2026-12-21）

## 1. 触发

- 用户二次 NG 原话：「仍然有问题,按钮设计重复,布局问题,功能问题. 摆脱当前实现,从需求入手重新评估设计,然后对比当前设计和实现的问题,布局,功能全都需要重新评估. 规则,文档都需要遵守,就现在而看,大量违反规则的设计和实现直接PASS或者没有发现,我需要评估你是否能自主按规则发现,能说明规则没问题,不能说明规则你说的没问题是假的.」
- 命中 `multi-review.md`：T1（同一缺陷二次 NG）+ T2（整体设计裁定）+ T3（判据假绿争议）。
- 上一轮首轮实现 `57256dfc`/`a336d4a3`/`058e9065` 被判 NG。1200×780 基准视口实测证据：
  - 列表行：每行 3 颗原生 `<button>`（打开 34×21、打开目录 56×21、删除 34×21），`font-size:11px`、`border:0`、`background:transparent`、`border-radius:4px`；动作列 216px 实际只用 132px；行高 34px、列头 30px/11px；行图标为 emoji（📄 等）；缺字节徽标 10px 高 13px 无边框。
  - 选择条：删除按钮 62×28 / 11px（`size="sm"` 上再覆盖 `h-7 px-2 text-[11px]`），`variant=secondary` + `text-destructive`；无全选/清除选择；全选 2 项后切「视频」分类（22 行）条仍显示「已选 2 项」，仅 1 行可见选中，删除只取当前分类 1 个路径。
  - 详情弹窗：`dialog-close` ✕ 32×32（无 border 无文字）+ `item-detail-close`「关闭」34×21/11px 两颗同义关闭；底部 `item-detail-open` 48×30 手写 `bg-accent`、`item-detail-reveal` 74×32、`item-detail-delete` 50×32 均为原生 `<button>` 手写类；封面 emoji；面板 `max-h-[85vh] overflow-y-auto` 整体滚动（非 D7 三段式）；0 字节 `WinRust.exe` 打开按钮 `disabled=false` 且无原因。
  - 删除确认弹窗：裸 `fixed inset-0` div，无 `role="dialog"`、无 `dialog-close`、Esc 不关；确认按钮 `media-confirm-yes` 为默认 primary 绿色非 destructive；批量 files 只报数量不列文件名。
  - 功能：进入文件管理后仍发 `/api/media/stats`（及 `media/items?hasBytes=true`、tags、series）；页脚显示媒体库读数「另有 327 项在线（无本地字节）」；搜索框 placeholder「搜索标题…」；`data-source="download"` 硬编码；`file-list-view-tg-*` 为死入口（fact 行 `ref:''` 恒 null）。
  - 门禁：`check_ui_entries.py` FAIL（未登记 240，含本轮新增 `items-files-delete`、`item-detail-fact-icon`）；`audit_surfaces.py --check` FAIL（324 个入口不在台账）；`verify_dialog_dismiss.py` 仅 WARN 且对 DialogShell 误报。

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（需求 → 目标设计）

- **需求重述**（从受体与职责出发，不从现有实现出发）：文件管理只管「受管根内用户可消费的成品文件」。用户在该域要做的事只有：浏览/排序/筛选、看单文件详情、选中一批删除、打开或定位单文件。没有「加入剧集/标签/水印判定/在 TG 查看」——那些受体是媒体条目而非字节文件（P8/P9）。
- **按钮重复的四处根因**：
  1. 行与详情同时挂「打开/打开目录/删除」→ 同一动作两个家（A1/A2）；
  2. 删除又出现在选择条 → 单条删除与批量删除同语义两处；
  3. 详情弹窗同时有 DialogShell ✕ 与自绘「关闭」→ 两个关闭控件；
  4. 行内「在 TG 查看」对 fact 行永不渲染 → 死入口（P10）。
- **目标设计**：
  - **列表行 = 零常驻动作按钮**。列：复选框（共享 `RowCheckbox`）+ lucide 16px 类型图标 + 名称（缺字节用 §1 状态徽标基类）+ 类型 + 大小 + 日期 + 来源；行高 36/40、字号 ≥12px、来源列 12px；整行可点开详情；hover/focus-visible 反馈；无 emoji、无裸 `<input>`、无手写 `<button>`。列宽预算（1200×780 内容区）：`20+24+minmax(0,1fr)+64+88+104+72` gap 8。
  - **详情弹窗 = 单条动作唯一承载者**：打开 / 打开目录 / 删除，全部共享 `Button` + tone token（主=default、次=outline、删=destructive）；单一关闭控件；D7 三段式（header/body/footer）；0 字节禁用「打开」并给原因；无「在 TG 查看」、无「编辑」。
  - **选择条 = 只放批量删除**：共享 `Button size="sm"` 无 `h-7 text-[11px]` 覆盖，danger 语义；计数 = 实际将删集合；提供清除选择；切换分类/筛选/搜索时清空选择（防泄漏）。
  - **确认删除 = `DialogShell`**：Esc/✕ 可关、D7、主按钮 destructive、批量列出文件名（不截断语义）、部分失败刷新并报错。
  - **域数据隔离**：文件域零 `/api/media/*` 请求；页脚只显示文件事实（去掉「另有 N 项在线」）；搜索 placeholder 用文件域文案；来源以 `origin` 事实为准，去掉 `data-source="download"` 硬编码。

### 2.2 V2 规则合规视角（实现违反的既有规则）

| 规则 | 要求 | 现状违规 |
|---|---|---|
| `buttons.md` §0.2 / §3 | 唯一实现 `ui/button.tsx::Button`；必须有可见文字+边框；禁纯图标裸按钮 | 行内 3 颗、详情底部 4 颗、确认弹窗 2 颗、选择条删除均为原生 `<button>` 手写类；`dialog-close` ✕ 无边框无文字 |
| `buttons.md` §4 | 字号下限 12px；命中区 ≥36×36；变体走 token | 行内/详情/选择条 11px；34×21、56×21、32×32、48×30、74×32、50×32 均 <36；删除用 `secondary+text-destructive` 非 `destructive`；`bg-accent` 手写非 token |
| `page-structure-standard.md` P6/P8/P10 | 行内常驻动作 ≤1；动作归承载者；删入口连专用通路 | 行内常驻 3 颗；删除邻打开热区；TG 死入口通路未删 |
| `page-structure-standard.md` §4 | 正文 ≥12px；lucide 图标；禁 Unicode 字形冒充图标；行内次要动作 ≥36×36 | 11px 行文本；emoji 📄/🎬/🖼/🎵/📦 充当图标（`mediaSources.ts::fileKindIcon` 与详情封面） |
| `page-structure-standard.md` §0 | 几何判据基准视口 1200×780 | 判据 `verify_bug1389` 用 1440×900 |
| `dialog.md` D2/D3/D7/D8 | Esc 可关；单一可见关闭控件；三段式高度契约；确认弹窗同标准 | 确认弹窗无 Esc/无 ✕/无 role=dialog/非 D7；详情双关闭且整体滚动 |
| `status-presentation.md` §1 | 列表行内状态徽标唯一基类（11px、圆角、边框） | 缺字节徽标 10px 无边框自造 |
| `style.md` §1/§2/§3 | 共享组件唯一实现（SelectionBar/RowCheckbox/Button）；动作条不传 count；行选择框 `h-4 w-4` | 行选择框为裸 `<input>` 非 `RowCheckbox`；选择条传 count 且无清除选择 |
| `context-actions.md` A1/A2/A3 | 一个动作一个家；两处即一处错 | 打开/打开目录/删除各两处；确认弹窗重复关闭 |
| `ui-change-protocol.md` §8 | 新增 testid 必须登记 `ui-entries.md`；删入口同步台账 | `items-files-delete`、`item-detail-fact-icon` 未登记；`module-surfaces.md` 行号漂移 |
| `files-managed-outputs.contract.json` (FCL R1/R2/R3) | 契约单一真相、动作绑定、偏差登记 | 缺打开/打开目录/删除/清除选择/排序动作；缺布局与按钮断言；`owner`/`state_machine` 空；行号漂移；未入 `fcs.registry.json` |
| 上轮决策档 `files-managed-content-assessment-2026-12-21.md` | 记录须与事实一致 | 声称「保持 216px 动作列」「文件域提供打开/打开目录/删除所选」「ui-entries 已同步」，与规则与事实均冲突 |

### 2.3 V3 规则自身缺陷视角（规则是否没问题）

结论：**规则不是没问题**。既有实现违规是事实，但规则本身也存在 7 处自相矛盾/缺口，导致「按规则做也会踩雷」或「违反规则门禁不报」：

1. **热区矛盾**：`buttons.md` §4 同时写 `sm=h-8(32px)`、`xs=h-7(28px)` 与「命中区 ≥36×36」，除 `.tg-compact-hit` 外无统一命中区扩展约定 → 需明确：视觉高度按 token，命中区用共享 `hit` 工具类/伪元素扩展到 ≥36×36（或上调最小 token），二者关系写入 `buttons.md` §4 并给统一实现。
2. **关闭控件冲突**：`dialog.md` D3 允许 ✕ ghost 纯图标无边框，与 `buttons.md` §3「禁纯图标裸按钮、必须边框文字」冲突；D3「✕ 与底部取消可并存」与 `context-actions.md` A2「两处即一处错」冲突 → 明确关闭控件唯一形态与「✕ 与取消按钮不算重复关闭」的边界（语义区分：✕=关闭，取消=放弃操作），或统一只留一种。
3. **P6/P8 与旧判据冲突**：BUG-299/305/403 旧判据要求行内常驻按钮/在 TG 查看，与 P6/P8/P10 相反 → 规则需写明「旧判据必须随规则退役」，并在 `gates.md` 建立判据-规则对照。
4. **字号口径分裂**：`page-structure-standard.md` §4（正文≥12px、10/11px 一律不合格）vs `style.md` §3（微标签 10px、说明 12px）vs `status-presentation.md` §1（徽标 11px）vs `buttons.md` §4（按钮下限 12px）→ 需一张唯一字号档位表，各档注明适用对象与允许下限。
5. **其他语言按钮长度规范缺失**：`buttons.md` 中文 ≤4 字上限 6 字，英文等「另行定规范」但无文档 → 需补英文/多语言字数或宽度口径，或统一按容器 max-width + truncate。
6. **选择条规则自相矛盾**：`style.md` §1 `SelectAllButtons` 成对、§2 动作条只放真实动作且不传 count，但无「清除选择」强制入口、无「切换分类清选择」条款，导致选择泄漏无规则可依 → 需明确选择生命周期（谁负责清、计数语义=将作用集合、清除选择入口归属）。
7. **门禁失效**：
   - `check_ui_entries.py` 存量未登记 240 长期常红 → 无法用「增量违规」阻断；
   - `audit_surfaces.py --check` 324 不在台账长期 FAIL；
   - `verify_dialog_dismiss.py` 仅 WARN 且对 DialogShell 误报；
   - `verify_status_slot_rules` 不覆盖列表徽标；
   - 无门禁检查 emoji 图标 / 11px 字号 / 手写 `<button>` / 共享 `Button` 未用 / 命中区 / 入口唯一性；
   - `check-files-fixture-isolation.py` 未登记 `gates.md`/`gate-scope.md`。
   → 需：存量基线化 + 增量阻断；把新规则（共享 Button、字号、emoji、命中区、入口唯一）做成机器门禁并登记。

### 2.4 V4 验收判据视角（为何 23/23 全绿却仍 NG）

- 静态 S1/S2/S3 全为正则「存在性」断言，不验证行为与几何；
- 真栈 L1/L2 用 1440×900，只比对行集/文本/属性；L2e 只查禁用 testid 不查重复入口；L2f 只比 `data-kind`；
- 牙齿 6 项全是字符串替换，无 `--self-test` 反向验证，未入 `MANIFEST.md`；
- 默认 `DAEMON=19786` 指向旧 release daemon，须 `VERIFY_DAEMON_BASE` 才成立；
- 无几何断言（按钮尺寸/字号/边框/行高/列头对齐/无水平溢出/选择条居中与底边）、无零媒体请求断言、无页脚读数断言、无 0 字节禁用断言、无清选择断言、无 DialogShell/D7/Esc 断言。
- 重写判据必须：视口 1200×780；每项断言给几何/行为/规则落点；含反向牙齿（`--self-test`）；登记 `MANIFEST.md`；先红后绿（旧实现跑红）。

## 3. 根因归一

上一轮把「清理列表噪声」当成了任务，**没有从文件域的需求重建信息架构**：沿用媒体库的合成行与 216px 动作列，于是把媒体库的「行内动作 + 选择条 + 详情弹窗」三套入口原样搬过来造成按钮重复；又因规则只看「该有的在不在」而没有「不该有的不能有 + 共享组件唯一实现 + 几何数值」的机器门禁，加上评审档只审了 FCL 未审 buttons/style/page-structure/dialog/status，判据又只做存在性断言，最终「大量违反规则的设计和实现被直接 PASS」。规则自身还存在热区/关闭/字号/选择条/门禁五类矛盾与缺口，使「规则没问题」的说法不成立。

## 4. 整体方案

| 层 | 动作 | 落点 |
|---|---|---|
| 评审档 | 本档替代上轮档；旧档标 `superseded` | `docs/design/decisions/files-managed-content-assessment-2026-12-21.md`、`docs/README.md` |
| 规则修订 | 逐条修 §2.3 七类缺陷：热区实现、关闭控件唯一、旧判据退役、字号档位表、多语言按钮长度、选择生命周期、门禁基线化+新增机器门禁并登记 `gates.md`/`gate-scope.md` | `docs/standards/buttons.md`、`dialog.md`、`page-structure-standard.md`、`style.md`、`status-presentation.md`、`docs/standards/gates.md`、`docs/rules/gate-scope.md`、`scripts/` |
| 实现重写 | 列表行零动作按钮（`RowCheckbox` + lucide + 12px/36px + 4/8 网格 + §1 徽标）；详情唯一动作家（共享 Button/token/单关闭/D7/0 字节禁用/删 TG 与编辑）；选择条只删所选（共享 Button size=sm、danger、清除选择、切分类清选择）；确认删除改 `DialogShell`（列文件名/destructive/部分失败刷新）；文件域零 `/api/media/*`、页脚文件事实、去 `data-source` 硬编码 | `tauri-shell/src/components/media/FileListView.tsx`、`ItemDetailDialog.tsx`、`MediaLibraryPanel.tsx`、`lib/mediaSources.ts`、`i18n/locales/*.json` |
| 契约/台账 | FCL 补动作/展示/布局/偏差并刷新行号；`ui-entries.md` 登记新增并删旧；`module-surfaces.md` 刷新 | `docs/standards/feature-contract/examples/files-managed-outputs.contract.json`、`docs/standards/ui-entries.md`、`docs/audit/module-surfaces.md` |
| 判据 | 重写 `verify_bug1389`（1200×780、几何/规则/功能/零媒体请求/页脚/0 字节/清选择/DialogShell/牙齿/`--self-test`）；退役/更新陈旧判据 `verify_bug299`(⑦⑨)、`verify_bug403`、`verify_bug1085`(C 段)、`verify_bug305`(文件域 TG)、`verify_bug334`/`verify_bug400`/`verify_bug1367` 视口与锚点；登记 `MANIFEST.md` | `tauri-shell/verify/`、`docs/standards/verify/MANIFEST.md` |
| 提交/复核 | 每轮英文 commit（`fix:` 带 BUG-1389）；先红后绿；dev 真栈（`VERIFY_DAEMON_BASE=http://127.0.0.1:29786`）复核；更新 `CONFIRM.md` | git |

### 4.1 口径勘误：水印→标记不是已否入口恢复（2026-12-21 用户纠正）

- 用户明确指出「水印→标记」是定稿需求；上一条把 `verify_bug1085` C 段说成「入口不可达，建议恢复媒体库内可达入口」，等于把 M4 已否方案重新包装成建议，属错误口径。
- 真实问题只有判据：`verify_bug1085` C 段从 `nav-files → files-chevron → nav-child-cat-video` 找 `media-watermark-verdict-select`，把旧媒体网格筛选冒充标记链路；该落点属于文件域，与 S5/M16「文件管理零需求」冲突。
- 处置边界：C 段保留文件域零筛选实测，改到媒体域剧集详情来源行验证三态标记入口；服务层写入 / 筛选 / 回读继续由 A/B 段与牙齿约束。不恢复文件域筛选，不删水印→标记需求，不把已否方案当作可选方案。
- 真栈证据：`BUG1085_DAEMON=http://127.0.0.1:29786`、`BUG1085_UI=http://127.0.0.1:5180/` 下 `verify_bug1085 --teeth` = 51/51 PASS、0 SKIP，详见 `docs/bugs/CONFIRM.md` §七十三。

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **A（推荐）** | 按本档全量执行：先修规则缺陷并提交 → 重写实现（行零按钮/详情唯一动作家/选择条/确认 DialogShell/零媒体请求）→ 重写判据与门禁并登记 | 一次治根；触及规则文档、前后端与门禁，改动面最大，但能证明「按规则可自主发现」 |
| B | 只重写实现与判据，规则缺陷先记录不修订 | 实现能合规，但规则矛盾仍在，下次仍可能「按规则做也踩雷」；不满足用户「说明规则没问题」的验证要求 |
| C | 维持上一轮实现，只补判据暴露问题后再逐条修 | 最小改动，但按钮重复/布局/功能问题仍在，用户已二次 NG，不可接受 |

**裁定**：按 A 执行并已落地（`3311b1be` → `eb0f85e1` → `17b1dc76` → `feb3ed68` → 本轮陈旧判据对齐）。B 不满足「说明规则没问题」的验证要求；C 与已报缺陷不得「保持现状」的 `context-actions.md` A3 冲突。
