---
status: decided
topic: ux
module: shell
date: 2026-12-21
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 用户 2026-12-21 20:10「OK」（确认 D1-A / D2-A）
decided-at: 2026-12-21
landed-in: 原型资产 docs/prototypes/taskbar-status-plugin.html（用户已确认，作为任务栏唯一目标态）
scope: 任务栏 A 方案缺改代码前原型的 NG 复核；工具路线按用户裁定迁移为 HTML-in-Git 静态原型；确认收口，不含继续修改产品代码
enforced-by: scripts/verify_prototypes.py、scripts/verify_prototype_style.py、scripts/check-multi-review.py、scripts/check-docs.py
ref: docs/rules/prototype-flow.md；docs/prototypes/README.md；docs/design/specs/taskbar.md；docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md；docs/standards/taskbar-slots.json；docs/design/decisions/tg-precheck-filter-numbering-assessment-2026-12-21.md
created: 2026-12-21
---

# 任务栏原型闸门 NG 评审（2026-12-21）

> 用户原话：「任务栏有问题，设计没有，静态浏览没有，插件支持也没有，无法确认任务栏展示状态，所以更无法文字猜测结果。方案完全无法执行。」
>
> 用户对「静态浏览」的澄清：「改代码之前的原型！没有这个标准你通过什么做？什么开发？遵循什么标准？这是规范，是基础？这个都没有，你跑的什么流程？」
>
> 用户对工具路线的补充裁定：「去除旧画布工具，这个工具有问题，画面也是乱的，无法作为原型工具使用。需要寻找其他工具。」
>
> 本轮承认上一条推荐组合不可执行：我没有先产出可评审的原型，却把真 DOM 文本和静态槽位断言当成「设计已确认」。命中 `multi-review.md` T1（任务栏 A 方案 NG）+ T2（整体设计裁定）+ T3（判据假绿）。**产品代码继续冻结，只补齐原型与流程闸门。**

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T1 二次 NG + T2 整体设计裁定 + T3 判据假绿 |
| 用户原话 | 「任务栏有问题，设计没有，静态浏览没有，插件支持也没有，无法确认任务栏展示状态……方案完全无法执行」 |
| 澄清后的「静态浏览」 | 改代码前的 HTML 静态原型，不是截图，也不是文字描述 |
| 被否的具体结论 | `tg-precheck-filter-numbering-assessment-2026-12-21.md` D2 与「按推荐组合实施」的下一步 |
| 真栈取证 | dev 栈 5180 真 DOM：底栏 7 槽存在且固定序；连接点展开有 6 项插件/引擎状态 |
| 当前处置 | 迁移为 `docs/prototypes/taskbar-status-plugin.html`；冻结 D2；不继续改产品代码 |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（不能用真 DOM 代替目标态）

- 真 DOM 只能证明**现状**：底栏文本为「0 个下载中 · 6 个已暂停 · 470 个已完成 · 5 个失败」「占用 —· 登记 —」「TG」「入库流水线」「调试」「实时已连接」；连接点展开显示 Telegram / FFmpeg / yt-dlp 完全正常，在线流入库 / tg-ref / 水印文字检测完全不可用。
- `docs/design/specs/taskbar.md:77-101` 只列 7 个全局槽和 3 个播放槽；`:50-57` 说四类基础能力已有落点，但没有给出用户可在动工前评审的视觉目标态。
- 用户说的「插件支持也没有」不是指 DOM 里完全没有 `plugin-status-pill`，而是指**没有经确认的原型来表达插件支持应如何呈现、常驻与展开如何分工、状态如何可读**。现状证据不等于目标态设计。
- 因此 D2「底栏不承载预检态」不能先执行：它依赖任务栏展示边界，而边界尚未通过原型确认。
- V1 另查出 A 方案自身不自洽：`taskbar-requirements-assessment-2026-12-21.md` §6.1 曾列 8 槽（含已按 M15 删除的 `slot.progress.global`），而 `taskbar.md` §4.1 与 `taskbar-slots.json` 是 7 槽。本轮已把该表改回 7 槽并写明 M15 不恢复进度槽；这类矛盾必须先由原型与槽位表同源确认。

### 2.2 V2 规则 / 契约视角（原型是强制前置，不是可选项）

- `docs/rules/prototype-flow.md` 规定：涉及界面结构 / 交互路径 / 控件可见性，必须在 `stage:方案评审 → 确定` 之间产出原型资产；未确认时改动一律挂 `WAIT:USER`，代码不动。
- 现行流程规定 `docs/prototypes/*.html` 是唯一原型资产，原型从项目反推，改原型必须同步映射表；无需实例、账号或导入往返。
- `docs/prototypes/README.md` 把原型定义为「改界面前先有可评审原型」的可打开资产；此前只有 TG 频道内容与在线流两张，任务栏 A 方案没有对应资产。
- `docs/design/specs/taskbar.md` 曾标 `implemented`，但缺少 `prototype-flow.md` 要求的前置原型，属于流程性假完成；在原型确认前，不能继续以该规格授权代码改动。
- `docs/standards/taskbar-slots.json` 与 `docs/standards/feature-contract/examples/taskbar.contract.json` 固定了位置与 FCL，但它们不替代原型：它们回答「槽位 id/顺序/真源」，不回答「用户看到什么才算可用」。

### 2.3 V3 验收判据视角（原判据只测存在，不测可确认）

- `tauri-shell/verify/verify_taskbar_slots_live.cjs:22-25` 固定 7 槽 id；`:67-81` 只断言槽位存在、固定序、可见、文本非空、无裸 testId；今日真栈结果 5/5 PASS。
- 这些断言不能证明：① 槽位文本是否符合确认后的目标态；② 插件支持是否从用户视角可读；③ 原型是否已确认；④ 新增内容级状态是否经过原型变更。
- `verify_taskbar_slots.cjs` 与 FCL 门禁也只锁源码字符串和契约字段，不锁「用户确认后的原型版本」。
- 新增判据必须把原型作为前置：没有用户确认的 HTML 原型与映射表行，相关 UI 改动判据应直接 FAIL + exit 1，而不是继续沿用槽位存在断言。
- `占用 —· 登记 —` 是占位文本，不是可确认读数；现有 L3「文本非空」反而放过它，恰好对应「该显示的没显示」。判据必须逐项比较真 DOM 文本与已确认原型锚点文本，不能只判非空。
- 真 DOM 默认视图没有播放栏，当前 `verify_taskbar_slots_live.cjs` 记 SKIP；SKIP 不是 PASS，播放栏 3 槽尚未经真 DOM 验证，必须进入播放页后再判，不能据默认视图宣布完成。

---

## 3. 根因归一

三视角共识的唯一根因：**任务栏 A 方案把「源码/DOM 可测」误当成「设计已确认」，跳过了 `prototype-flow.md` 强制的改代码前原型闸门；于是槽位、FCL、静态判据都能绿，但用户没有可评审的目标态，也无法确认插件支持与展示状态。**

这不是按钮多少、槽位顺序或底栏是否承载探测态的局部问题。是**前期依据缺失 → 流程闸门未执行 → 判据只证明现状存在 → 用户无法确认**的链式失败。

---

## 4. 整体方案

| 层 | 处置 | 落点 | 状态 |
|---|---|---|---|
| 原型 | 新建 `taskbar-status-plugin.html`：全局底栏 7 槽真实文本、插件总览 6 项、播放栏 3 槽、评审锚点 | `docs/prototypes/taskbar-status-plugin.html` | 用户已确认（OK），作为唯一目标态 |
| 映射 | 把原型元素映射到真 DOM、`taskbar.md`、`taskbar-slots.json`、`feature-tg-precheck.md` | `docs/prototypes/README.md` §3 | 已补 4 行 |
| 门禁 | 三份 HTML 纳入结构 / 语义门禁，常态与 teeth 全绿 | `scripts/verify_prototypes.py`、`scripts/verify_prototype_style.py`、`.gitignore` | 已改，常态 + teeth 已过 |
| 工具 | 旧画布工具链、资产、端点与门禁引用整体退出；改用浏览器直接打开的 HTML/CSS | `docs/rules/prototype-flow.md`、`docs/prototypes/README.md` | 已迁移 |
| 确认 | 用户 2026-12-21 20:10「OK」确认 D1-A / D2-A | 本档 D1/D2 | 已收口 |
| 代码 | 原型确认条件已满足，任务栏产品代码冻结解除；后续按确认原型实施 | `docs/design/decisions/tg-precheck-filter-numbering-assessment-2026-12-21.md` D2 | 冻结解除 |

---

## 5. 待拍板项

### D1. 任务栏 HTML 原型是否作为后续 UI 改动的唯一目标态？

- **问题**：`taskbar-status-plugin.html` 能否作为任务栏后续改动的评审基线？
- **现状与代价**：原型已生成并通过静态 / 反向门禁，但尚未获用户确认。不定就不能改代码，否则重复本次 NG。
- **设计锚点**：`docs/rules/prototype-flow.md`、`docs/prototypes/README.md` §2/§3；本档 §4。
- **请求**：选 A、B 还是 C？推荐 A。
- **裁定**：用户 2026-12-21 20:10「OK」⇒ **A 已确认**；`taskbar-status-plugin.html` 成为任务栏后续 UI 改动的唯一目标态。

**A. 确认当前原型为目标态（推荐，已确认）**
- 涉及: `docs/prototypes/taskbar-status-plugin.html`、`docs/prototypes/README.md`
- 量化: 7 个全局槽 + 6 项插件状态 + 3 个播放槽 + 4 条评审锚点
- 回归风险: 低 — 只确认前期依据，不改产品代码
- 后果: 原型成为唯一目标态；后续任何任务栏改动先改原型再改代码；可逆（再次改原型并重新确认）

**B. 先修改原型再确认**
- 涉及: `docs/prototypes/taskbar-status-plugin.html`、`docs/prototypes/README.md`
- 量化: 至少 1 次 HTML 修改 + 门禁复跑；产品代码仍 0 改动
- 回归风险: 低 — 原型阶段修改不影响运行态
- 后果: 用户先把插件支持 / 展示状态改到满意，再冻结基线；可逆

**C. 不做（维持无原型状态）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（既有流程违规保留）
- 后果: 所有任务栏 UI 改动继续没有可评审前置，用户无法确认展示状态；不能进入代码实施

### D2. 已落地的任务栏 A 方案如何处置？

- **问题**：在原型确认前，现有 `taskbar.md` 的 `implemented` 状态怎么处理？
- **现状与代价**：代码和槽位已存在，但缺原型前置；继续声称 implemented 会让后续改动绕过闸门。
- **设计锚点**：`docs/design/specs/taskbar.md`、`docs/rules/prototype-flow.md`；本档 §8。
- **请求**：选 A、B 还是 C？推荐 A。
- **裁定**：用户 2026-12-21 20:10「OK」⇒ **A 已确认**；冻结条件已满足，任务栏产品代码冻结解除，不回退既有槽位实现。

**A. 标记「代码冻结，待原型确认」（推荐，已确认）**
- 涉及: `docs/design/specs/taskbar.md`、`docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md`、本档
- 量化: 改 3 份文档状态 / 说明；产品代码 0 改动
- 回归风险: 低 — 只调整流程口径，不改运行态
- 后果: 现有槽位仍作为现状事实，但不能作为已确认目标态；原型确认后再恢复实施

**B. 回退任务栏槽位代码**
- 涉及: `MainLayout.tsx`、`LibraryReadout.tsx`、`PluginStatusPill.tsx`、`TgCacheEntry.tsx`、`StatusBarDebug.tsx`、`NotificationCenter.tsx`、`PlaybackStatusBar.tsx`、相关判据
- 量化: 10 个槽位标记与 2 个判据回退；风险面大
- 回归风险: 高 — 会破坏已通过的固定序与真 DOM 判据，且回退本身也没有原型依据
- 后果: 回到更不可评审的状态；不推荐

**C. 不做（继续按 implemented 推进）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（但流程违规持续）
- 后果: 用户仍无法确认展示状态，后续代码改动仍属无前置依据；不能进入实施

---

## 6. 真栈取证记录（现状事实，不是目标态）

| 项 | 取证结果 |
|---|---|
| 底栏槽位 | 真 DOM 7 槽全部存在，固定序 1–7，`verify_taskbar_slots_live.cjs` 5/5 PASS |
| 底栏文本 | `0 个下载中 · 6 个已暂停 · 470 个已完成 · 5 个失败` / `占用 —· 登记 —` / `TG` / `入库流水线` / `调试` / `实时已连接` |
| 插件常驻 | `plugin-status-pill` 可见，文本 `TG`，含 `restart-plugin-action` |
| 插件总览 | 连接点展开显示「插件与引擎」：Telegram / FFmpeg / yt-dlp 完全正常；在线流入库 / Telegram · 参考插件 / 水印文字检测 完全不可用 |
| 播放栏 | 默认视图未挂载，真 DOM 判据 SKIP；SKIP 不计 PASS，须进入播放页后验证 3 槽；原型按规格给出目标态 |
| 证据图 | `.workbuddy-ai/tmp/taskbar_footer_live.png`（ignored，仅本会话取证） |

---

## 7. 判据草案

| ID | 层 | 断言 | 反向证伪 |
|---|---|---|---|
| TG1 | L2 静态 | `docs/prototypes/taskbar-status-plugin.html` 存在且通过 `verify_prototypes.py` / `verify_prototype_style.py` | 删原型或删映射行，门禁必须 FAIL + exit 1 |
| TG2 | L2 静态 | `docs/prototypes/README.md` 映射表含任务栏 7 槽、插件总览、播放栏、预检态边界四组来源 | 删任一行，门禁必须 FAIL |
| TG3 | L4 静态浏览 | HTML 原型可由浏览器直接打开，7 槽 / 插件总览 / 播放栏三区块可读 | 文件打不开或任一区块缺失，判据 FAIL |
| TG4 | L5 真浏览器 | 浏览器打开 HTML 原型截图，7 槽文本、插件面板、播放栏三栏无拖影 / 重叠 | 截图不可读或元素重叠，判据 FAIL |
| TG5 | L5 真 DOM（前置门禁） | 未确认原型前，任何任务栏 UI 代码改动判据直接 FAIL | 去掉前置门禁，判据 FAIL |
| TG6 | L5 真 DOM 语义 | 7 槽文本逐项等于已确认原型锚点文本；`占用 —` / `登记 —` 等占位不得作为通过读数；插件面板展开 6 项逐项可读 | 把任一槽改回占位或删一项插件状态，判据 FAIL + exit 1 |
| TG7 | L5 真 DOM 播放栏 | 进入播放页后验证 `slot.viewer.file/progress/cache` 三槽；默认视图 SKIP 不得计入 PASS | 仅默认视图运行并报 SKIP 即判据 FAIL |
| J1 | L3 静态浏览 | `docs/prototypes/README.md` 登记三份 HTML 与 CSS，浏览器可直接打开 | 删登记或指向不存在文件，判据 FAIL |
| J2 | L4 真浏览器 | 浏览器打开任务栏原型截图，7 槽、6 项插件总览、3 播放槽全部可读且无拖影 | 任一区域不可读或重叠，判据 FAIL |
| J3 | L3 确认 | BUG 评论含用户按编号确认 A1–A4 与四类基础需求可见 | 无确认记录，判据 FAIL |
| J4 | L5 真 DOM | `verify_taskbar_slots_live.cjs` 常态与 `--teeth` 全红，且播放栏不再 SKIP | 去掉牙齿或只跑默认视图，判据 FAIL |
| J5 | L2 一致性 | 决策档 §6.1、`taskbar.md` §4.1、`taskbar-slots.json` 的槽位数量 / order / id 完全一致 | 任一处出现 8 槽或进度槽，判据 FAIL |
| J6 | L3 牙齿 | 静态 + 真 DOM 四组变异（挪位 / 删项 / 旁路摘要 / 砍插件）全红 | 任一变异仍绿，判据 FAIL |

---

## 8. 红线

1. 用户 2026-12-21 20:10「OK」已确认原型；冻结解除后，任务栏改动必须先对齐 `taskbar-status-plugin.html`，不得绕开确认版。
2. 不用「真 DOM 存在」代替「用户确认的目标态」。
3. 不把原型退回截图、文字描述或被否定的画布工具。
4. 不把 `verify_taskbar_slots_live.cjs` 5/5 当成 UI 设计验收通过。
5. 不把「底栏不承载预检态」当已裁定；它必须在原型中表达并经用户确认。

---

## 9. 讨论节点台账

| 节点 | 结论 | 落点 |
|---|---|---|
| `TB-5` | 用户指出缺改代码前原型，A 方案不可执行 | 本文 §1 |
| `TB-6` | 新建任务栏 HTML 静态原型，三份资产纳入门禁与映射表 | 本文 §4；`docs/prototypes/README.md` §2/§3 |
| `TB-7` | 用户否定旧画布工具，工具路线迁移为 HTML-in-Git 静态原型 | 本文 §4；`docs/rules/prototype-flow.md` |
| `TB-8` | D2 冻结；产品代码不改，等原型确认 | 本文 §8；`tg-precheck-filter-numbering-assessment-2026-12-21.md` D2 |
| `TB-9` | 用户「OK」确认 D1-A / D2-A；原型成为唯一目标态，冻结解除 | 本文 §5；`docs/prototypes/taskbar-status-plugin.html` |

---

## 10. 落地任务表

| 任务 | 前置 | 动作 | 验收 |
|---|---|---|---|
| T01 | 无 | 生成 `taskbar-status-plugin.html` 并补映射 / 门禁 | 已做：7 槽 + 6 插件项 + 3 播放槽 + 4 锚点，常态 + teeth 全过 |
| T02 | 工具迁移 | 旧画布工具链与资产退出，HTML 原型可直接打开 | `verify_prototypes.py --teeth` + `verify_prototype_style.py --teeth` 全红 |
| T03 | D1 确认 | 用户 2026-12-21 20:10「OK」确认 HTML 原型 | 已收口：BUG 评论记确认结论 |
| T04 | T03 | 解除 D2 冻结；具体 UI 改动按确认版另行立项 / 点名 | 冻结解除已记录；TG5 留待后续代码改动时执行 |
