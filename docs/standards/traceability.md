---
status: decided
topic: governance
module: docs
date: 2026-12-07
decided-by: 用户（2026-12-07「按完整方案走，然后补足缺少的规则」+「可以」批准 R03 引入）
decided-at: 2026-12-07
landed-in: scripts/check-traceability.py
superseded-by: —
scope: 用户原话 → PRD AC → 现行规格 → BUG → 验收判据 → bin 签收的六跳追踪链，覆盖需求完成度可机读核对
enforced-by: 修复类回合在 G1 必须登记六跳；G3 逐跳可达才准销账；判据 `scripts/check-traceability.py` 常态 PASS + 反向证伪必红
ref: docs/rules/automated-fix-executor.md §4/§8 R03；docs/rules/acceptance-flow.md §4/§5；docs/standards/design-doc-standard.md §2；docs/design/INDEX.md
---

# 需求追踪矩阵标准（RTM：六跳可达）

> **立项原因（2026-12-07 用户裁定链）**：用户指出「prd,dod等等规则，还有哪些必须的没有引入的」，
> 并纠正「我只是举例2个，不是只有2个…还有大量的」。按 `automated-fix-executor.md §8 R03` 逐档审计，
> 「用户原话 → PRD AC → 规格 → BUG → verify → bin 签收」此前**无机器判据**，需求完成度靠人肉对账；
> 这正是「完成需求」目标反复落空的制度缺口。

## 1. 六跳链定义（每跳必须留下可核锚点）

| 跳 | 名称 | 必填锚点 | 合法形态 |
|---|---|---|---|
| 1 | 用户原话 | 原话摘要 + 出处 | `用户 YYYY-MM-DD「...」` 或 git-bug 评论编号 |
| 2 | 验收条件（AC） | 文件:章节 / 判据行 | `path:§n` / `AC-n` / `### D<n>.` |
| 3 | 现行规格 | specs / 标准档 | `docs/design/specs/*.md` / `docs/standards/*.md` + 章节 |
| 4 | 缺陷实体 | git-bug 短 id + 编号 | `BUG-NNN(<7位id>)` |
| 5 | 验收判据 | verify 脚本 + 牙齿项 | `.../verify_*.cjs` / `scripts/verify_*.py` + 反向证伪编号 |
| 6 | bin 签收 | 签收态 + 编号 | `OK(BUG-NNN)` / `WAIT:USER` / `WAIT:ASYNC` / `NG(BUG-NNN)` |

**缺口标记**：某跳暂缺时写 `❌ 待补：<缺什么> / <谁负责>`，禁止写「详见 XX」或留空。
六跳中任一跳为 `❌ 待补` ⇒ 该行判「未闭环」，不得销账为「完成需求」。

## 2. 台账格式（机器可解析）

每个交付回合在证据文件 `.workbuddy-ai/exec/<ID>/evidence.md` 或设计档的 `## 追踪台账` 段落写表：

```
| 需求 | 原话 | AC | 规格 | BUG | 判据 | 签收 |
|---|---|---|---|---|---|---|
| REQ-001 | 用户 2026-12-07「...」 | path:§n | docs/design/specs/x.md §n | BUG-1288(13ab9ca) | verify_x.cjs T1 | WAIT:USER |
```

判据脚本按表头定位「原话 / AC / 规格 / BUG / 判据 / 签收」六列，逐行核对：列数、非空、锚点形态、路径存在、BUG 编号格式、签收态枚举。

## 3. 判据与牙齿

- 常态：`python scripts/check-traceability.py` 扫本档 §4 的样例台账 + 本回合证据台账，全绿 exit 0。
- 牙齿 T1–T4：①删一跳 ⇒ FAIL；②规格路径不存在 ⇒ FAIL；③BUG 号格式错 ⇒ FAIL；④签收态非法 ⇒ FAIL。`--self-test` 四组各自必须 exit 1。
- 与 G4 的关系：`check-delivery.py` 不直接调用本脚本（避免存量 800+ BUG 全量扫描拖慢交付）；由执行器在 G3 对本轮 ID 显式调用一次，证据文件给出命令输出。

## 4. 样例台账（本档自带，用于判据正例）

判据只解析 `<!-- RTM:BEGIN -->` / `<!-- RTM:END -->` 之间的表格；§2 的格式示例不参与校验。

<!-- RTM:BEGIN -->

| 需求 | 原话 | AC | 规格 | BUG | 判据 | 签收 |
|---|---|---|---|---|---|---|
| REQ-1288 | 用户 2026-12-07「自动优先、规则次之的编号逻辑反复错，要根因不要补丁」 | ingest-numbering-auto-evaluation-2026-11-25.md §7 T1–T5 | docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md §4.3 | BUG-1288(13ab9ca) | verify_bug1288_auto_numbering.cjs T1–T5 | WAIT:USER |

<!-- RTM:END -->

## 5. 关联与边界

- `acceptance-flow.md §4/§5`：修复完成四条 + 用户用自己的话确认；本档只补「链路可机读」，不改签收权。
- `design-doc-standard.md §2`：验收判据与讨论节点台账是设计书必填章节；本档的六跳是其运行时追踪。
- 边界：不新增缺陷字段、不改 git-bug 状态机、不把 `WAIT:USER` 当成 OK。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | R03 以「六跳可达」为最小可机读 RTM，不新建缺陷字段，挂在执行器 G3 显式调用 | 本文 §1–§3；`scripts/check-traceability.py` | 2026-12-07「按完整方案走，然后补足缺少的规则」+「可以」 |
| `M2` | 样例台账用 BUG-1288 真实链路（WAIT:USER 未签收），避免空表恒绿 | 本文 §4 | 2026-12-07 用户纠正「PRD/DoD 只是举例，还有大量的」 |
