---
status: implemented
topic: ux
module: shell
date: 2026-12-19
decided-by: 用户（2026-12-19 明确选择 A：全套实施）
decided-at: 2026-12-19
landed-in: d7ae42fe（布局根治 + 判据重写）；FCL 布局契约与多人评审规则见 3daf901f；bin e9a8d1fc 已交付，用户双击验证 config/health/tg_health 全 200（CONFIRM §六十九）
scope: TG 卡片元信息行排布（status「已缓存」位置一致性）；含 FCL 契约化与判据防假绿；不含按钮位置/三面结构重写
enforced-by: scripts/verify_bug1388_status_slot.py、tauri-shell/verify/verify_bug1388_status_slot.cjs、scripts/check-fcs.py、scripts/check-multi-review.py
ref: git-bug BUG-1388 (d7af241) NG；docs/standards/feature-contract/00-STANDARD.md (FCL R1/R2/R3)；docs/rules/tg-card-standard.md meta 行；commit e9cecf25（被判 NG 的 nowrap 修复）
created: 2026-12-19
---

# TG 卡片元信息行布局：三视角评估与整体方案（BUG-1388 NG / 2026-12-19）

## 1. 触发与现状

用户连续报「内容位置的不确定性，『已缓存』位置两个不一致」。`9eb2abb7` 把 `TG_META_LINE_CLASS` 从 `flex flex-wrap` 改为 `flex flex-nowrap` 并给 status 加 `shrink-0 whitespace-nowrap`，判据全绿、已出 bin（`8b9b972f`）。用户新截图判 NG：**`239 MB` 被压成上下两行、`12/17 08:56` 被拆成两行，整块高度与对齐被破坏**——修复引入了新的布局破坏。用户裁定：这是**整体布局的设计问题**，要求学 EE 新规（FCL）并多人评估。

按用户要求组织了**三个独立视角**（布局设计 / FCL 契约 / 验收判据），三者结论一致且互相印证。

## 2. 多视角评估结论（三视角）

### 2.1 布局设计视角
- **CSS 根因**：`flex-wrap: nowrap` 只禁止 **item 跨行**，不约束 **item 内部文字换行**。`size/date/duration`（`TgMediaCard.tsx:73-81`）只有 `tabular-nums`，仍是 `flex-shrink:1` + `min-width:auto`，其 min-content 是 `239` 而非 `239 MB`。nowrap 下空间不足，它们被压到 min-content，在空格处断成 `239/MB`、`12/17` + `08:56`。status 因 `shrink-0 whitespace-nowrap` 幸免——缺口正是这两个属性未普适到事实字段。
- **整体设计（根治）**：① meta 整块作自包含原子块（`inline-block`/`w-fit`）参与**外层**块级换行，块内绝对 nowrap——窄时整块下移、块内永不拆；② 所有事实原子统一 `shrink-0 whitespace-nowrap`；③ 唯一收缩点 channel（`min-w-0 truncate max-w-[45%]`）；④ 状态尾槽放块内固定列；⑤ 标题 truncate、标签块内 wrap、meta 块内 nowrap，三者块级堆叠，仅块间换行。
- **排他表达**：meta/tag 块标 `data-reflow="block"`，判据只查「原子单行 + 块内 top 一致」，不查块绝对 y——块整体下移或标签顶替均记合规，符合用户「整体显示排他」裁定。

### 2.2 FCL 契约视角
- **无机器可读布局契约**：`01-SCHEMA.schema.json:38-52` 的 `display[]` 只允许 `id/widget/label/fields/source`，无 `order/slot/wrap/narrow`；`check-fcs.py` 只查结构、字段来源、路径、棘轮，不判排布。故「字段次序 / 状态固定位 / 窄容器降级」无机器真相源，违反 FCL R1。后果：每次单点修复各写各的判据，同类 UI 反复回退——正是 `00-STANDARD.md:34` 所述病根。
- **覆盖缺口**：TG 卡片由 `tg-monitor.contract.json` / `tg-filter.contract.json` 覆盖，其 `display[].fields` 只回答「显示什么」，不回答「排布在哪」（`00-STANDARD.md:83`）。FCL v1 覆盖 **what**，不覆盖 **where/order/fallback**。
- **最小方案**：按 R1 不新建第二份契约，在既有 tg 契约 display 块补 `meta_order` / `status_slot` / `wrap_strategy` / `narrow_fallback` 四字段，扩展 schema，`check-fcs.py` 增 `check_layout()` 校验（R3 偏离入棘轮）。强派生（codegen）过重，v1 不做。

### 2.3 验收判据视角
- **判据假绿（核心）**：真实 `cardMetaFields` 的 size/duration/date 只有 `tabular-nums`、无 `shrink-0`/`whitespace-nowrap`；而判据 harness（`verify_bug1388_status_slot.cjs:78-81`）手工给**每个**字段加了 `shrink-0`，测的是「不可能坏的替身」。且 live 只比 `status.top` vs `date.top` 与 `<p>` 总高，从不量每字段自身 `clientHeight`/`getClientRects().length`/`white-space`。**判据造假比布局缺陷本身更严重。**
- **加固断言**：① 每 span `getClientRects().length===1` 且 `clientHeight<=lineHeight+1`；② 每 span computed `white-space==='nowrap'`（含 size/duration/date/status）；③ meta 块高度在宽/窄两宽下相等且 ≤24px；④ 所有 span top 两两差 <2px；⑤ 注入 class 列表须逐字等于源码/真卡读到的 class，否则 FAIL（防 DOM 漂移假绿）。
- **S5 加固**：现牙齿只翻 flex-wrap / 去 status shrink-0 / 改文案，未覆盖真实失败模式「保持 nowrap 但事实字段内可断行」。需加牙：保留 nowrap 但把 size/duration/date 改回无 nowrap → 必须红。

## 3. 根因归一（三视角共识）

**单点症状**：`nowrap` 只解了 status 一列，没解事实字段内部断行。
**结构根因**：元信息排布没有机器可读契约（FCL R1 缺），判据用替身 DOM 假绿（R2/R3 失效），于是「修一处、坏一处、判据还说好」循环。

## 4. 整体方案（待拍板的实施内容）

| 层 | 动作 | 落点 |
|---|---|---|
| 布局 | meta 整块自包含原子块 + 块内 nowrap；事实字段统一 `shrink-0 whitespace-nowrap`；channel 唯一收缩点；status 块内固定尾列 | `TgCard.tsx` `TG_META_LINE_CLASS` / `TgMetaLine`；`TgMediaCard.tsx` `cardMetaFields` |
| 契约 | 既有 tg 契约 display 补 `meta_order`/`status_slot`/`wrap_strategy`/`narrow_fallback`；schema 扩字段；`check-fcs.py` 增 `check_layout()` | `docs/standards/feature-contract/` |
| 判据 | 重写 harness 用真实字段 class；加 per-field 单行/nowrap/块高/top 一致断言；加 DOM 等价守卫；S5 加真实失败模式牙 | `verify_bug1388_status_slot.py/.cjs` |
| 文档 | `tg-card-standard.md` meta 行按新口径改；BUG-1388 判 NG 退回；CONFIRM 记录本次评估 | 本文档 + git-bug + CONFIRM |
| 验证 | 所有判据先在旧实现（当前 bin 对应代码）跑红，再实现跑绿，S5 变异还原，真栈几何（真实字段 class），出 bin 需授权 | — |

## 5. 验收判据（实施必须满足）

- 每个事实字段（含 status）`getClientRects().length===1`、`white-space:nowrap`、`flex-shrink:0`。
- 元信息块高度在 320/375/max 宽下恒定且 ≤24px；所有字段 top 两两差 <2px。
- 窄容器下 channel 截断，其余字段不换行、不消失；status 与块尾距离 Δ≤1px。
- 标签行整体下移（排他）不改变块内字段的上述判据。
- 判据 harness 的字段 class 与真实 `cardMetaFields` 逐字一致；S5 变异覆盖「nowrap 下事实字段可断行」必红。

实施时按真栈几何细化两条手段（不改变上述可观察判据）：

- meta 块用 `w-fit flex-nowrap`，**不写** `max-w-full`；写死容器上限会把 status 钳到块外，实测 status 右缘离块尾 32px。
- channel 上限用固定 px（`max-w-[180px]`），**不用百分比**；百分比按未截断宽度参与 `w-fit` 计算，截断生效后同样留下尾部空隙。

## 6. 待拍板项（三选一，用户已选 A）

用户原话：「多人Review规则也一样使用. A」——multi-review 规则已独立落档并挂载门禁，本档按 A 全套实施。

| 选项 | 内容 | 取舍 |
|---|---|---|
| **A（推荐）** | 按 §4 全套实施：布局根治 + FCL 最小契约 + 判据重写 + 回归验证，完成后出 bin 验收 | 一次治根，工作量最大；彻底终结反复 NG |
| **B** | 只做布局根治（§4 第一行）+ 判据重写（§4 第三行），FCL 契约化暂缓 | 快，但布局规则仍无机器契约，未来仍可能回退 |
| **C** | 只修当前截图（`239 MB`/日期断行）这一处，不动结构 | 最小 diff，但按三视角评估必然再次回退，不建议 |

## 7. 关联

- BUG-1388 (`d7af241`)：`9eb2abb7` 判 NG 退回；本档为其重做依据。
- EE 新规 FCL：`docs/standards/feature-contract/00-STANDARD.md` R1/R2/R3；本档 §2.2/§4 按其落地。
- `docs/rules/tg-card-standard.md`：meta 行标准，实施时按 §4 新口径同步。
- 用户裁定 2026-12-18/19：内容固定位置为基础，整体排他不视为破坏；判据不得假绿。
