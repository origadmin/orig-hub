---
status: active
scope: 全仓缺陷管理（git-bug 为唯一真源）
date: 2026-11-11
enforced-by: `scripts/bug_flow_stack.py` + `scripts/hooks/pre-push` + CI `registry` job + 每次交付 `--sync`
---

# 缺陷修复状态栈（企业级处置流程）

> 立规原因（用户 2026-11-11）：「大量 BUG 反复提出,没有修复,没有分析,没有安排,没有结果.
> BUG 入库都没效果… 我需要从根源解决: 要有一个状态栈, BUG 一旦有更新能自动跟踪,分析,修复.
> 有问题应该在分析中提出, 方案确认也需要提出,记录. 按企业化标准的 BUG 修复管理处置流程做.」
>
> 实证：`BUG-877`（详情缺代理状态 + 速度静止态空白）自登记起 `stage:分析` / 排期 2026-11-16 /
> 零推进，`BUG-897`、`BUG-876` 同样 OPEN；用户在 2026-11-11 第 N 次重述。
> `scripts/check-bugs.py` 明示「只管存量 md 档」、不读 git-bug；`check-flow.py` 的
> `build_queue()` 只读 `TRIAGE.md` + `git status`；`bug_labels.py --check`、
> `check-bug-lifecycle.py`、`bug_ledger.py gate` 均未接入钩子/CI。
> **登记是写入，不是状态机** —— 没有出口条件、排期与自动巡检，实体建完即静止。

## 0. 三个不可表达（本规格要让它们不可发生）

1. **「已登记但没人推进」不可表达**：每个 OPEN 实体必须有状态、排期、出口条件、下一动作；
   任一缺失由巡检报错并进 `FLOW_STACK.md` P0 列表。
2. **「复报只建新号、旧实体不动」不可表达**：复报必须回写被复报实体一条 `## 复报记录` 评论。
3. **「fixed 但现场仍复现」不可表达**：完成态必须有 `## 验收证据` + 真栈反向变异脚本；
   复报时重新验证，不据旧状态销案。

## 1. 唯一真源与生成物

| 项 | 规则 |
| --- | --- |
| 唯一真源 | **git-bug GraphQL 全量实体**（`repository.allBugs` 分页）。`docs/bugs/BUG-*.md`、`TRIAGE.md`、会话记忆均不得作为推进依据 |
| 新缺陷 | 只在 git-bug 建自包含实体（沿用 `AGENTS.md §3.1`）；编号由 `scripts/bug_create.py` 自动取 max+1 |
| 机器生成物 | `docs/bugs/FLOW_STACK.md`（人看，入库）、`docs/bugs/FLOW_SNAPSHOT.json`（机读快照，入库）。**禁止手改** |
| 状态迁移 | 只经 `scripts/bug_create.py --id ... --label ... --note-file ...`，写后回读断言 |

> **2026-11-15 界定（勿再误删）**：`FLOW_STACK.md` / `FLOW_SNAPSHOT.json` 是门禁派生产物，
> **不是** `docs/bugs/BUG-*.md` 缺陷镜像。`c4b2a6f1` 清理镜像时把两者一并删除，
> 使 pre-push 的 `--snapshot --check` / `--gate` 与 CI `registry` 的 `--snapshot --check`
> 直接 `FileNotFoundError`。今后清理 `docs/bugs/` 只允许删 `BUG-*.md` 及其索引档；
> 这两个生成物必须保留，并在每次交付时由 `--url <live> --sync` 刷新入库。
> `check-bugs.py` 在存量 `BUG-*.md` 集合为空时显式 SKIP（0），由本状态栈门禁读
> git-bug 实体承担缺陷校验；**不得**把「镜像已迁出」判成违规，也不得静默跳过。

## 2. 状态栈：一个 BUG = 一个栈帧

帧字段（全部写在 git-bug 正文，机器可解析，格式见 §3）：
`编号 / 状态 / 排期 / 出口条件 / 下一动作 / 负责人 / 关联 / 证据 / 复报次数`。

| # | 状态 | stage 标签 | 进入条件 | **出口条件（机器可判）** | SLA |
| --- | --- | --- | --- | --- | --- |
| 1 | 记录 | `stage:记录` | 用户报障、查重通过 | 正文含 `## 现象` 且含用户原话 | 1d |
| 2 | 分析 | `stage:分析` | 已有编号 | 正文含 `## 根因` + `## 现场`（文件:行或真栈输出）+ 可证伪假设 | 2d |
| 3 | 方案 | `stage:方案` | 根因收敛 | 正文含 `## 方案` ≥2 实质方案 + 推荐 + 影响面 | 2d |
| 4 | 拍板 | `stage:确定` | 方案评审通过 | 评论含 `## 方案确认`（批准来源 + 采纳结论 + 验收判据） | 1d |
| 5 | 执行 | `stage:执行` | 已拍板 | 提交引用该编号 + 改动文件清单 | 3d |
| 6 | 验证 | `stage:验证` | 代码落地 | `## 验收证据` 非空 + `verify_*.cjs` 真栈 PASS + 反向变异判红 + 证据落 `verify_shots/` | 1d |
| 7 | 完成 | `stage:完成` | 验证通过 | 用户按编号确认（`- 用户确认: ok`） | 等用户 |
| 8 | 关闭 | `stage:关闭` | 用户确认 | 终态，不再巡检 | — |

旁路：`stage:回退`（验收 NG → 分析）、`stage:作废`（重复/前提不成立，须写理由）、
`stage:存疑`（证据不足，挂 `BLOCKED:CONFIRM`，三段式留痕）。

**P1 状态不可跳跃**：迁移到 N+1 前，N 的出口条件必须已在实体中可检出（`bug-lifecycle.md §一` 硬约束）。
**P2 完成 ≠ 关闭**：`stage:完成` 只表示 AI 认为修好；关闭由用户按编号签收。
**P3 阶段一律由 AI 推进**，用户只负责 `bin/` 验收与真冲突拍板（dev 栈启动/编译/真栈验证归 AI）。

## 3. 正文机器可解析格式（新实体的必填头部）

```
## 栈帧
- 排期: 2026-11-13
- 出口条件: <一句话，可机器/人工判定>
- 下一动作: <具体动作 + 落点文件>
- 负责人: AI
- 关联: BUG-877 / BUG-897
- 复报次数: 2
```

`bug_flow_stack.py` 用正则读取这 6 个键；缺失即 `NO_SCHEDULE` / `NO_EXIT` / `NO_NEXT`。
存量实体没有 `## 栈帧` 的，巡检列 `LEGACY_NO_FRAME`（不硬失败，但在 P0 列表里显式计数，
**不得静默跳过**）。

## 4. 自动巡检规则（每次交付、`--sync`、CI 各跑一次）

| 码 | 判据 | 级别 |
| --- | --- | --- |
| `STALLED` | OPEN 且 `排期` 已过期（按 `date.today()`），或阶段停留超 §2 SLA | P0 |
| `NO_SCHEDULE` | OPEN 无 `- 排期:` | P0 |
| `NO_EXIT` | OPEN 无 `- 出口条件:` | P1 |
| `NO_NEXT` | OPEN 无 `- 下一动作:` | P1 |
| `DUPLICATE_REPORT` | 新实体含「复报」且关联编号实体最后一条评论不含 `## 复报记录` | P0 |
| `UNPROVEN` | `stage:完成`/`stage:关闭` 但正文无 `## 验收证据` 或无可核脚本引用 | P0 |
| `CONFLICT_UNRECORDED` | 正文含「冲突 / 裁定重评」但无 `## 冲突登记` 三段 | P0 |
| `INCONSISTENT` | OPEN 却挂 `stage:完成`/`stage:关闭`，或 CLOSED 却挂 `stage:分析` | P0 |
| `BLOCKED_STALE` | 挂起超过 7 天未恢复 | P1 |

**变更跟踪**：`--sync` 把本次全量栈帧写入 `FLOW_SNAPSHOT.json`，并与上一次快照对比，
输出 `新增 / 状态变化 / 从 P0 消解 / 新进 P0`。**实体一有更新即被检出**，不靠人记。

## 5. 复报合并规则

1. 查重命中已有 OPEN 实体 ⇒ 新实体正文写「复报」+ `- 关联: BUG-NNN`，**并回写被复报实体**
   一条 `## 复报记录` 评论（时间 + 用户原话 + 本轮承接档）。只建新号不回写 = `DUPLICATE_REPORT` FAIL。
2. 命中已 `fixed`/`closed` 实体但现场仍复现 ⇒ 标 `UNPROVEN`，新档写明「旧 fixed 的哪条兜底路径未覆盖」，
   不得直接改旧档状态。
3. 复报次数累加进栈帧；次数 ≥2 的实体自动升 P0 并置顶。

## 6. 讨论、冲突与方案确认必须留痕

- **分析中提出的疑点**：写进实体 `## 分析疑点`，不得只在汇报里出现。
- **真冲突**（新诉求与既有裁定冲突，如 BUG-919 绿框 vs BUG-346 描边裁定）：
  写 `## 冲突登记`，三段 = 因果 / 处置 / 请求（`AGENTS.md §8`），状态挂 `stage:存疑` +
  `BLOCKED:CONFIRM`；用户回一条即恢复，**不中断队列其他项**。
- **方案确认**：`## 方案确认` 写批准来源（用户原话或规则条款）、采纳结论、涉及文件、验收判据。
  没有这条，不得进 `stage:执行`。
- 汇报第四项只允许列栈里 `BLOCKED:CONFIRM` 的真冲突；**禁止出现「本轮未修」「另行立项」
  「待拍板后再说」这类把实体留在黑洞里的表述**（`check-bugs.py` 第 10 条同族）。

## 7. 门禁接线（自动催办，不靠自觉）

**遵守 2026-10-26 用户裁定「提交要快」**：内容门禁不进 `pre-commit`（提交期只留毫秒级
污染 / EOL 卫生检查）；状态栈门禁全部落在**交付点**（pre-push）与 CI。
把门禁塞进提交期会重演 BUG-187，且会诱使 `--no-verify` ⇒ 等于没有门禁。

| 时点 | 命令 | 失败条件 |
| --- | --- | --- |
| 每次交付（AI） | `python scripts/bug_flow_stack.py --url <live> --sync` | 无；必须生成/更新 `FLOW_STACK.md` 与 `FLOW_SNAPSHOT.json` |
| 提交前 | 只跑污染 / EOL（`scripts/hooks/pre-commit`，不变） | 不跑内容门禁 |
| pre-push | `--self-test`；有 `GITBUG_GRAPHQL` → `--url ... --check` + `--gate --from-log`；无 → `--snapshot --check` + `--snapshot --gate --from-log` | 结构性缺失（见下）/ 自检判红 ⇒ FAIL |
| CI `registry` | `--self-test` + `--snapshot --check`（runner 无 webui，用入库快照派生证据） | 同上；`--sync` 只在本机跑，CI 不写盘 |
| 自检 | `--self-test` | 装回「不读 git-bug」「无 SLA」「不查复报」「不查无排期」「不查 UNPROVEN」任一旧实现 ⇒ 必 FAIL |

**门禁判据（`GATE_CODES`）只拦结构性缺失**：`NO_SCHEDULE` / `NO_EXIT` / `NO_NEXT` /
`DUPLICATE_REPORT` / `UNPROVEN` / `CONFLICT_UNRECORDED` / `INCONSISTENT`，
以及「编号不在栈中」。`STALLED`（超 SLA 未推进）是**催办看板**码：它决定
`FLOW_STACK.md` 的 P0 排序并在 `--check` 里逐条打印下一动作，但**不拦提交** ——
否则「修这个超期 BUG 的提交」会被超期码自己挡住，门禁必然被绕过，整条链失效。
`LEGACY_NO_FRAME` 只显式计数，不 FAIL（存量按 §4 分批补帧）。
历史编号漂移（提交引用了从未建档的编号，如 `83c6fd03` 引用的 BUG-1019）登记在
`KNOWN_DRIFT_REFS`，只打印 `GATE LEGACY` 提示，不追溯判红，也不伪造实体。

## 8. 与既有规则的关系

- `docs/rules/bug-lifecycle.md` 定义阶段语义；本文定义**栈帧、出口条件、SLA、巡检与门禁**，
  两处冲突以本文的机器可判条款为准（阶段名沿用 `stage:*`，不另造标签体系）。
- `scripts/check-bugs.py` 继续管存量 md 档的编号/索引/证据；本文管 **git-bug 实体的推进**。
- `docs/rules/continuous-flow.md` 的 `QUEUE.md` 为本地挂起视图，**不替代** `FLOW_STACK.md`。
- 本文不新增 markdown 字段；存量 `NOW_FIELD_NAMES` 白名单不受影响。
