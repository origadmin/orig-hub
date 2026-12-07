---
status: decided
topic: tg
module: shell + engine + governance
date: 2026-12-07
decided-by: 用户（2026-12-07 五点报障；第 5 点明确「现在我需要知道到底哪里有问题,而不是改这个问题」）
decided-at: 2026-12-07
landed-in: 取证档（本轮只定位五条根因并建 BUG-1284~1288，不补丁、不选边；修复逐条走规格先行 + 判据）
superseded-by: —
scope: 五条报障的源码根因、文档冲突与门禁缺口；不在此拍板修复方案
enforced-by: 后续改 TgFilterPanel / TgPanel 收集规则容器与排序 / 开关文案 / 入库编号模式前，先对齐本文 §2 各条根因；禁止用「再换一个默认值」代替 §2-P5 的文档裁定
ref: docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md；docs/standards/ingest-dialog-standard.md §7 D8；docs/standards/dev.md §7.6；docs/rules/bug-lifecycle.md；git-bug BUG-1052(289f4c9)/1191/1242/1253/1275/1280
---

# TG 五点报障根因取证档（2026-12-07）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| F1 | 五点分别建 `BUG-1284`~`BUG-1288`；本轮只查根因，不补丁 | 本文 §2 / §3 | 用户 2026-12-07 五点报障原文 |
| F2 | 命中卡「两框重叠」= 外层 `ring` + 内层 `border` 双描边；相邻卡无间距；新旧配色分属两套 token | 本文 §2-P1；`TgFilterPanel.tsx:1229/1283-1288`、`TgCard.tsx:41-45` | 截图 1 + 源码走查 |
| F3 | 收集规则节头/底栏随滚动 = 外层 `overflow-y-auto` 未撤，与内层列表滚动嵌套 | 本文 §2-P2；`TgPanel.tsx:3509/3511/3512/3622` | 截图 2 + 源码走查 |
| F4 | 新消息未置顶 = 后端 `ORDER BY id`、前端 `shownRules` 无 sort；点击已读不重排那半是对的，但「进入时置顶」从未实现 | 本文 §2-P3；`store.rs:2356-2361`、`TgPanel.tsx:2209-2230/3829-3837` | 用户第 3 点 + 源码走查 |
| F5 | 「只看XXX」是规则缺口：文案标准禁止二次说明，但门禁只覆盖 base/hint 同值、固定 UI 复述句式、状态-原因并列三类，覆盖不到开关标签前缀与 hint 契约冲突 | 本文 §2-P4；`dev.md:104-112`、`check-copy-redundancy.py`、`zh-CN.json:1550-1554` | 用户第 4 点 + 门禁源码 |
| F6 | 编号反复错的根因是 11-25 已裁定的「自动计算」第五模式从未实现、12-01 D8 改为四选一未走推翻流程、母缺陷 BUG-1052 在任务表未完成时被批量关闭 | 本文 §2-P5；`ingest-numbering-auto-evaluation-2026-11-25.md §3/§4.3/§7`、`ingest-dialog-standard.md §7 D8`、`TgPanel.tsx:5526/5813-5825/6831`、BUG-1052 评论 #8/#11/#12 | 用户第 5 点 + 裁定/代码/ Git 评论交叉核对 |

## §1 五点原文与映射

| # | 报障 | 证据 | 新号 |
|---|---|---|---|
| P1 | TG 筛选两框重叠、颜色异常、新旧颜色不一样 | 截图 1（706×34，卡片上沿）+ 源码 | BUG-1284 |
| P2 | 收集规则固定；滚动底栏线条固定，不应随滚动 | 截图 2（287×17，底栏线 + 滚动条箭头）+ 源码 | BUG-1285 |
| P3 | 绿色新消息应在最顶部；进入为节点，点击阅读不改序，重进才变 | 用户口径 + 后端/前端排序链 | BUG-1286 |
| P4 | 「只看XXX」冗余说明；大量同类问题、屡教不改，规则需严格评审 | 截图 3（三个开关）+ 文案标准 + 门禁源码 | BUG-1287 |
| P5 | 首选自动→其次规则；TAB 是自动匹配下的优先级调度；提示有问题却选了错误项；改几十次没一次对，要根因不要补丁 | 截图 4（默认「追加」+ 反向提示）+ 两份冲突文档 + BUG-1052 评论链 | BUG-1288 |

## §2 逐条根因

### P1 — 命中卡双描边与配色分叉（BUG-1284）

- 列表容器 `TgFilterPanel.tsx:1229` 是 `overflow-y-auto p-1.5`，**没有** `space-y-*`/`gap`，相邻卡边线直接相贴。
- 单元外层 `:1283-1288` 再画 `rounded-md`，并叠 `ring-1 ring-accent/50`（会话内新）或 `ring-1 ring-amber-500/60`（跨会话新）。
- 内层统一卡片 `TgMediaCard.tsx:206` 调 `tgCardShell()`，`TgCard.tsx:41-45` 的外壳常量又带 `border border-border-subtle`。
- 结论：同一卡两套框；普通灰、会话内蓝、跨会话琥珀三套色同时存在。BUG-1191 的分色本意是标识新增，却把整个外壳换掉，违反「同一状态一个固定槽位」。

### P2 — 节头与底栏随滚动（BUG-1285）

- 左栏外层 `TgPanel.tsx:3509` 仍为 `min-h-0 flex-1 overflow-y-auto`，收集规则 `section`（`:3511`，`border-b`）和节标题行（`:3512-3575`）都在这个滚动体内。
- 规则列表又在 `:3622` 另开 `#tg-filter-list-body` 的 `overflow-y-auto`，形成嵌套滚动。
- BUG-767 的既定意图是「规则独占剩余高度、列表自己滚」，BUG-1211 M4 只把检索框移出内层滚动体；外层旧容器一直没撤，框架随内容滚。

### P3 — 新消息排序契约缺失（BUG-1286）

- 后端唯一顺序 `store.rs:2356-2361`：`FROM monitor_filter ORDER BY id`；`newHits` 同函数算出但不参与排序。
- 前端 `TgPanel.tsx:2209-2230` 的 `shownRules` 只做 `doneAt` 分区与检索过滤，`visibleRules` 直接渲染，无 sort。
- 点击已读 `:3829-3837` 只清 `newHits` 并用 `readFilterIds` 钉住行，顺序不变——这部分符合用户口径，但「进入时把绿色新消息排到顶部」从未实现。
- 用户所谓「重进后才变」不是排序生效，而是重新载入后 `newHits` 值变了、顺序仍按 id。

### P4 — 开关文案规则与门禁缺口（BUG-1287）

- `zh-CN.json:1550/1553`：`只看缺失` / `只看已入库`；筛选开关的结果集合本身就是「缺失 / 已入库」，`只看` 可由 `aria-pressed`/`data-active` 表达。
- `zh-CN.json:1551/1554` 的 hint 再复述按钮语义，违反 `dev.md:109-110`；`tg.filterOnlyRegisteredHint` 还写「可与『只看缺失』叠加」，与 BUG-1280/M17 的互斥裁定直接矛盾。
- `scripts/check-copy-redundancy.py` 只有 R1（base/hint 值完全相同）、R2（固定 UI 复述句式）、R3（状态词与 reason 同义并列）；没有 R4 检查开关标签的操作前缀，也没有 hint 与交互契约（互斥/叠加）冲突检测，所以同类问题持续判绿。

### P5 — 自动计算第五模式悬空（BUG-1288）

1. 2026-11-25 用户裁定（BUG-1052 评论 #8）撤销 A/B，要求「四显式模式 + 自动计算」共五种、入口互斥、单真源；自动模式按内容形态优先级链从严格规则里选一条，一次写入 `landingRows`，并可见规则名。落点 `ingest-numbering-auto-evaluation-2026-11-25.md` §3/§4.3/§5/§7 T1–T5，状态 `decided`。
2. 该档 §7 明写「本轮不执行」，T1 是给 `IngestNumberingMode` 增加 `'auto'` 与第五选项，T2 是 `resolveAutoRule()` 七分支；当前代码没有 `'auto'`、没有 `resolveAutoRule()`。
3. 2026-12-01 的 `7bce3f08`（BUG-1219）落地的是「四模式单一真源、自动推断只做推荐」，对应标准 `ingest-dialog-standard.md §7 D8`。BUG-1052 评论 #11 把它当作 T1–T5 完成证据推进 `stage:完成`，#12 批量确认关闭；但 11-25 档未标 `superseded`，两份文档直接冲突且未裁清。
4. 当前 `TgPanel.tsx:5526` 默认 `'append'`；`:5813-5819` 在「有标题号 + 已选剧 + 目标季非空」时恒返回 `append`，`:5823-5825` 未手改时写回；`:6831` 的提示却要求改选「按标题集号」。同一弹窗的推断规则与提示互相否定。
5. 因此「改了几十次没一次对」的根因是**裁定实现链断裂 + 文档冲突未裁**，不是默认值选错。继续换默认值只会换一种错法。

## §3 本轮处置结论

- 五条均已建 git-bug（`stage:记录`），正文自带现象、首报种属、根因、判据；本轮**未改产品代码、未出 bin、未提交 git**。
- P1–P4 是纯前端/规范缺陷，修复路径明确，但仍按用户「先要根因」的要求停在建档。
- P5 是治理级根因：必须先裁 11-25 档与 12-01 D8 的冲突（保第五模式则 D8 改并补 T1–T5；保四模式则 11-25 档标 `superseded-by` 并写明推翻理由），再谈任何默认值或提示改动。

## §4 R4 文案规则基线（BUG-1287 修复落点）

- `docs/standards/dev.md §7.6` 增 R4：筛选/开关标签只写结果集合名词，禁止「只看 / 仅显示 / Only」操作前缀；hint 只讲不可见口径差异，且必须与互斥/叠加契约一致。
- `scripts/check-copy-redundancy.py` 增 R4 检查与三组反向证伪；作用范围 `zh-CN` / `en-US`（其余 locale 为存量英文镜像，不纳入本轮）。
- 该节是脚本改动的同行设计档依据，满足 `docs/rules/gate-scope.md §1` T5 行。

### P5 裁定（用户 2026-12-07 回 `A`）

保 11-25 裁定的第五模式：把 `ingest-dialog-standard.md §7 D8` 改为五选一口径并引用 `ingest-numbering-auto-evaluation-2026-11-25.md`，补 T1–T5 实现与判据；不把 11-25 档标 `superseded`。BUG-1288 按此裁定执行。

## §5 变更记录

- 2026-12-07：五点报障根因取证，F1–F6 落档；未修代码、未提交。
