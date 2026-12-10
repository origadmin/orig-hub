---
status: decided
topic: governance
module: all
date: 2026-12-07
decided-by: 用户（2026-12-07「强化升级规则：角色自动化修复执行器……只在硬停点停」）
decided-at: 2026-12-07
landed-in: 项目级执行规则档；即日起所有修复任务按此流水线执行
superseded-by: —
scope: 自动化修复执行器的硬停点、冻结区、白名单、G1/G2/G3 闸门、四校验、销账与总报告
enforced-by: 修复类回合必须按本文 §4 流水线执行；零散提问、全量重写、并行处理、跳过任务、改冻结项、闸门不过硬推进一律视为违规；§8 为 PRD/DoD 需求侧规则链的唯一执行入口
ref: AGENTS.md §0/§3/§7/§8；docs/rules/gate-scope.md；docs/rules/bug-lifecycle.md；docs/rules/continuous-flow.md；docs/rules/acceptance-flow.md §4；docs/rules/bug-flow-standard.md §二；docs/standards/design-doc-standard.md §2；docs/standards/module-spec.md；docs/design/decisions/tg-five-issue-root-cause-forensics-2026-12-07.md
---

# 自动化修复执行器规则（2026-12-07）

## 1. 角色与硬停点

执行器按台账顺序**一次跑完**，只在下列五类硬停点停；其余一律自主执行，禁止询问「是否继续 / 这样可以吗 / 要不要我…」。

1. **需求歧义且影响方向**。
2. **闸门失败重试 1 次仍不过**。
3. **触碰冻结区**。
4. **不可逆 / 高风险操作**。
5. **台账外阻塞当前任务的项**。

命中硬停点的 ID 记「待讨论」并跳过，继续下一个 ID；所有 ID 跑完后统一讨论，过程中不零散提问。
「待讨论」必须映射既有挂起标签，不自造状态：方案/范围歧义挂 `BLOCKED:CONFIRM` 并带三段式（`AGENTS.md §8`）；已修待用户批量确认挂 `WAIT:ASYNC`（`bug-registry.md §七.6`）；用户即时验收挂 `WAIT:USER`。挂起项按 `continuous-flow.md §三` 立即取下一条，不得中断回合。

**硬停点④「高风险」的可执行边界**（避免把已授权动作误判成停点）：以下动作属 AI 已授权职责，不算硬停点，按闸门自主执行——停/起 dev 栈与 release 进程（`scripts/hub.py`）、`deliver.sh` 出 bin、本地 commit、git-bug 评论与标签推进、按白名单改代码/文档。仅下列情形算④并停：push / 改版本或发布决策 / 关闭缺陷（`closed` 属用户唯一动作）/ 删除或覆盖用户数据 / 冻结区未经登记的变更 / 任何会丢失已有证据的操作。

**单实例串行、多实例可并行**：同一执行器实例内一次只处理一个 ID（`§1` 的「单问题单轮」）；不同 `dev-sandbox.py` 实例可并行，主栈（用户 dev/bin）永不被创建、删除或重启（`dev-efficiency.md §三`）。这条边界不与「禁止并行处理」冲突：禁止的是**同一台账同一实例**并行，不是跨沙箱并行。

## 2. 冻结区

冻结区由两部分组成，执行前逐 ID 记录哈希到 `.workbuddy-ai/exec/<ID>/baseline.sha256`，G3 复核未变才算通过：

- **项目基线硬约束**：`AGENTS.md`、`docs/standards/status-slots.json`、`scripts/verify_status_slot_rules.py`、`bin/**`。
- **当前 ID 白名单外的全部文件**：清单外只读，diff 出现即整份作废回滚并重走 G1。

**冻结校验的时点与 bin 例外**（解决「交付必然改 bin」与「G3 哈希未变」的字面冲突）：

1. 冻结哈希在 **G3 验收时、出 bin 之前**复核；此时 `bin/**` 必须未变。
2. G4 出 bin 会合法改写 `bin/**`，该改写不算冻结区被破坏；但必须在证据文件里记录交付后三件 exe 的新哈希与时间戳，作为**发布基线**。
3. 若同一 ID 在出 bin 后还要再改代码/再跑 G3，必须以发布基线为新的冻结起点重记哈希，不许拿交付前的旧基线继续校验。
4. 冻结区**可经登记变更**：状态位等冻结项按 `status-presentation.md §4.1`「先登记 `status-slots.json` 再编码」属于合法路径，登记变更须在白名单显式列出并在结论里引用裁定；未经登记的变更才命中硬停点③。

## 3. 白名单

每个 ID 的白名单**只能来自**其 git-bug 正文 / 取证档的「拟改位置」段，格式为 `path:line-range` 或 `path::symbol`；清单外只读。
白名单粒度以**符号/行段**为准，不接受整文件级笼统授权；若确需整文件新增（如新建判据脚本），必须在「拟改位置」写明 `path（新增）` 并在 G1 复述中说明依据。新增验收脚本须同步登记 `tauri-shell/verify/MANIFEST.md`，否则 G2 判失败。

台账来源（解决「按台账顺序」无唯一入口的漂移）：默认取队首只认 `python scripts/check_bug_content.py --next`（`AGENTS.md §0` / `continuous-flow.md §一`）；用户明确给出编号顺序时（如「五点报障按 1284→1288」）以用户裁定为准，但须在 G1 复述里写明「本轮按用户指定编号顺序，非机器队首」。

本规则档自身（R0 基线）白名单仅 `docs/rules/automated-fix-executor.md`。

## 4. 流水线闸门

| 闸门 | 通过条件 | 失败处置 |
|---|---|---|
| **G1 方案** | ①问题复述准确 ②拟改位置全部在白名单内 ③方案逐条对齐 DoD ④**判据设计**：每条 DoD 映射一条判据，判据只断言用户可观察契约（渲染结果/几何量/wire body/落库真源），禁止断言实现细节（class 名、函数名、testid 存在性）⑤**分支检查清单**：正文含 `## 检查清单` 表格，逐分支列「做什么/怎么检查/通过判据/证据」，至少覆盖正常成功、失败歧义、边界组合三类（规格 `verifier-first.md §2.1`，建档由 `bug_create.py` 拒缺） | 重写方案，不进入编辑 |
| **G2 判据红 + 范围** | ①**先写判据脚本并在未改动的旧实现上跑红**：`FAIL + exit 1`，且红在预期断言上；留存命令与输出作为"需求缺口"证据。判据恒绿、或红因环境/编译错误而非缺口 ⇒ 重写判据回 G1 ②`git diff` ⊆ 白名单（判据脚本须在白名单内并登记 `MANIFEST.md`）③无 CRLF、无越界、无全量重写④**判据脚本逐分支可对照**：检查清单每一行分支都有对应断言，删掉该分支断言脚本必红（禁止一条笼统断言覆盖多分支）。**判据未转红前禁止改实现代码** | 判据不红 / 分支缺断言 ⇒ 重写判据；范围越界 ⇒ 整份作废回滚，重走 G1 |
| **G3 验收** | ①改代码后判据转绿 ②**反向突变验牙**（执行步骤见本节末）：装回旧实现判据必红、还原后复绿且文件指纹与突变前逐字节一致 ③DoD 逐条通过且有证据；回归关联点未破坏 ④**判据必须覆盖用户可见文本/形态与实际字节源：存在性断言（只查 testid / i18n key / 端点存在）不足以通过；固定状态位须先在 `status-slots.json` 登记，判据读槽位文本与属性而非只数入口** ⑤冻结项哈希未变且核对在出 bin 前 ⑥**检查清单逐行有证据**：`## 检查清单` 每一行「证据」列必须指向该分支的实际命令输出/截图行；空证据行、合并多分支共用一行证据均不通过 | 回滚上一版；重试 1 次仍失败 → 记待讨论并跳过 |
| **G4 交付** | 按 `gate-scope.md §1` 跑命中门禁；`check-delivery.py` PASS；dev 冒烟 + 真栈 CDP/截图；出 bin 并记录发布基线哈希；用户签收矩阵按编号列出（编号 + 现象 + 处置） | 不出 bin、不置 `stage:完成`、不挂 `WAIT:USER`；回 G3 或按硬停点处理 |

**DoD 来源优先级**（禁止自定 DoD 自证）：①用户裁定原话 > ②git-bug 正文判据 > ③现行 `specs/feature-<域>.md` / `docs/standards/module-spec.md` 规格 > ④前期 PRD 的 AC / `design-doc-standard.md §2` 章节矩阵 > ⑤`acceptance-flow.md §4` 四条修复完成定义 / `bug-flow-standard.md §二` 阶段出口。来源冲突（例如 PRD AC 与现行裁定矛盾）命中硬停点①，不自选其一，按 `bug-lifecycle.md §二` 提醒 + 确认冲突点 + 讨论方案。

**回归校验的硬约束**：G3 的「回归关联点未破坏」必须包含——①改动符号的全部调用点数量与语义约束（例：`parseEpisodeRange(episodeHintSourceOf(it), episodeRules)` 的调用点须与既有判据声明的数量一致）；②同根因同类位置的横向扫描（同一错误模式是否在相邻文件/其它 locale 仍存在）；③既有判据全绿（含台账外存量红须证明是 HEAD 基线既有、非本轮引入，用 HEAD 只读 worktree 对照）。同一区域连续两轮出现新 NG ⇒ 停止修该区域，先补台账与判据（`acceptance-flow.md §6`）。

**反向突变验牙**：按唯一真源 [`docs/rules/verifier-first.md`](verifier-first.md) §4 的七步执行并逐条留证；判据自身按该文档 §5 用 `--self-test` 四组反例验牙。本档不复制细则——两处维护必然漂移。只写"装回旧实现会红"而不实际执行，等于没验。

执行前先输出四栏进度（已完成 / 进行中 / 待讨论 / 未开始），再输出「①问题复述 ②拟改位置 ③方案」，G1 自检通过后直接执行。
**重试留痕**：G3 失败回滚后的每一次重试都必须在证据文件追加一条（失败判据、回滚动作、重试差异），禁止静默重试；2 次仍不过才转「待讨论」。

## 5. 每 ID 四校验与销账

1. **范围校验**：diff ⊆ 白名单；新增验收脚本已在 `MANIFEST.md` 登记；判据在设计时先于实现、并留有"旧实现上跑红"的命令与输出。
2. **DoD 校验**：按 §4 DoD 来源优先级取判据，逐条通过并留证据文件/行/命令输出；不得用自建判据替代用户裁定；G3 反向突变七步证据齐备。
3. **回归校验**：关联点、既有判据与命中门禁未破坏；按 §4「回归校验硬约束」做调用点约束、同类扩散扫描、HEAD 基线对照。
4. **冻结校验**：`baseline.sha256` 中每一项哈希未变，且核对发生在出 bin 之前的 G3；出 bin 后的 `bin/**` 改写记入发布基线，不算冻结破坏。

四项全过才更新台账状态并存档 diff + 验收证据；未销账不算完成。
**销账 ≠ 关闭**：销账只表示我方流水线走到 `stage:完成` 并挂 `WAIT:USER` / `WAIT:ASYNC`；`closed` 只能由用户按编号 bin 签收后产生（`AGENTS.md §3`「fixed≠closed」、`bug-lifecycle.md §一`）。禁止执行器自行 git-bug close，也禁止在总报告里把销账写成「已关闭」。
**批次交付节奏**：逐 ID commit + 逐 ID 销账；出 bin 按批次统一做（本批最后一个 ID 的 G4 统一 `deliver.sh`），签收矩阵按编号列出；避免每个 ID 各出一次 bin 互相覆盖。

## 6. 失败与总报告

- 引入新问题立即回退上一版；重试 1 次仍失败 → 记「待讨论」，跳过，继续下一个 ID，不停摆。
- 全部跑完输出总报告：已销账 ID（非 CLOSED）、待讨论 ID（含原因 + 标签映射）、台账外新发现、基线更新情况（含发布基线哈希）。
- **分析约束**：结论必须带证据（文件/行/日志），无出处视为无效；给出结论后强制自我证伪一次，写出可能错在哪。

## 7. 禁止项

中途零散提问、全量重写、并行处理、跳过任务、改冻结项、闸门不过硬推进、在坏版本上叠加修改。
自行 git-bug close、自造 `WAIT:*` / `stage:*` 之外的新状态、把销账写成「已关闭」、跳过 G4 就宣布 `stage:完成`、把用户 bin 签收写成 AI 职责、静默重试、用自建 DoD 覆盖用户裁定。

## 8. 需求侧规则与全仓规则缺口台账

本节是对用户 2026-12-07「PRD、DoD 等等等等规则，还有哪些必须的没有引入」的逐类核对结果。**PRD / DoD 只是举例，不是全集**；下表按「六项目标 × 软件交付全生命周期」穷举规则类别，逐类标注现有载体、状态与缺口。

### 8.1 覆盖矩阵

| # | 规则类别 | 现有载体 | 状态 | 缺口 / 缺陷 |
|---|---|---|---|---|
| R01 | 产品需求（PRD） | `design-doc-standard.md §2` 章节矩阵（prd 列）；`docs/design/prd/` 4 份实例 | ⚠️ 有写法无强制 | 无独立「PRD 必写章节 + AC 可反向证伪 + 需求冻结」标准；`docs/design/INDEX.md §4.3` 只列 2 份，tg-ux 等在 decisions 桶 |
| R02 | 完成定义（DoD） | `acceptance-flow.md §4` 修复完成四条；`plugin-standalone... §7.3` 阶段 DoD；`bug-flow-standard.md §二` 八阶段出口 | ⚠️ 分散 | 无统一 DoD 档；「修复 DoD / 需求 DoD / 发布 DoD」三种口径未分层，本档 §4 已给来源优先级 |
| R03 | 需求-代码-判据追踪（RTM） | `bug-flow-standard.md §二` 出口；`docs/audit/module-surfaces.md` 验收分母 | ❌ 缺 | 无「用户原话 → PRD AC → 规格 → BUG → verify → bin 签收」可机读追踪矩阵；需求完成度靠人肉对账 |
| R04 | 验收判据与反向证伪 | `acceptance-flow.md §1–§4`；`verification-preconditions.md`；`MANIFEST.md` | ✅ 已引入 | 判据写窄仍靠人审；同区两轮新 NG 停修规则未进机器门禁 |
| R05 | 验收分母 / 面台账 | `audit_surfaces.py` + `module-surfaces.md` | ✅ 已引入 | — |
| R06 | 决策项可拍板 | `decision-spec.md` + `check-decisions.py` / `verify_decision_spec.py` | ✅ 已引入 | — |
| R07 | 文档先行 / 可继承 | `doc-first.md` + `check-docs.py` C1–C7 + `verify_doc_first.py` V1–V9 | ✅ 已引入 | — |
| R08 | 模块规格（代码前置） | `module-spec.md` + `design-doc-standard.md` | ✅ 已引入 | `specs/` 多域仍 ❌ 待补（INDEX §0），但有缺口标记 |
| R09 | 状态位唯一确认 | `status-presentation.md §4.1` + `status-slots.json` + `verify_status_slot_rules.py` | ✅ 已引入 | — |
| R10 | 交互语义单一入口 / 变更闸 | `interaction-change-gate.md` | ✅ 已引入 | status: draft，未升强制 |
| R11 | 原型先于 UI 代码 | `prototype-flow.md` + `verify_prototypes.py` | ✅ 已引入 | — |
| R12 | 刷新契约 / 按钮 / 上下文动作 | `data-refresh.md` / `buttons.md` / `context-actions.md` 等 20+ 横向标准 | ✅ 已引入 | — |
| R13 | 缺陷登记 / 生命周期 / 连续队列 | `bug-registry.md` / `bug-lifecycle.md` / `continuous-flow.md` / `bug-flow-stack.md` / `bug-flow-standard.md` | ✅ 已引入 | 规则档间职责重叠，人读入口已指定 `bug-flow-standard.md` |
| R14 | 门禁作用域 / 效率 | `gate-scope.md` / `dev-efficiency.md` | ✅ 已引入 | `gate-scope.md` status: draft（与 dev-efficiency 的「唯一判据」口径冲突） |
| R15 | 提交 / LF / 英文 | `check-commit-msgs.py` + `AGENTS.md §2` | ✅ 已引入 | — |
| R16 | 目录污染 / 归属 | `check-pollution.sh` + `AGENTS.md §6` | ✅ 已引入 | — |
| R17 | 进程生命周期 / 保活 | `daemon-keepalive.md` + `process-lifecycle-containerization-assessment-2026-12-05.md` | ⚠️ 部分 | TG 专用通道与 registry 通用通道双轨（取证档 M6），未收口 |
| R18 | 发布 / 版本 / 回滚 | `config-layering-release-artifacts.md` / `hub.py release version` / `dev-efficiency.md §一` | ❌ 缺 | 无「版本号语义 / 发布准入 / 回滚点 / 变更清单 / 发布后观察」标准；`hub.py` 明写「发布由人决定，CI 只认 tag」但无配套规则 |
| R19 | 测试策略（单测/集成/端到端分层） | 无独立档；`verify/` 判据 + `verification-preconditions.md` | ❌ 缺 | 只有验收脚本，无「哪类改动必须补哪层测试 / 覆盖门槛 / 何时可省」的策略 |
| R20 | 回归策略（面 / 频率 / 基线） | `acceptance-flow.md §6`「同区两轮新 NG」 | ⚠️ 部分 | 无「回归面选取算法 / 存量红对照 / 发布前全量回归」标准；本档 §4 已补调用点约束与 HEAD 对照 |
| R21 | 数据字典 / 字段契约 | `interfaces.md` + `download-api.md §4` 字段命名 + `module-spec.md §4` | ⚠️ 部分 | 无全仓数据字典；字段口径散在各标准，跨域同名字段无唯一真源 |
| R22 | 命名规范 | 无独立档；散见 `download-api.md §4` / `ui-entries.md` / `status-slots.json` | ❌ 缺 | testid / i18n key / API 字段 / 数据库列 / 文件名无统一命名契约 |
| R23 | 幂等 / 并发 / 单飞 | `code-constraints.md §D2` + `interfaces.md` | ⚠️ 部分 | 无全仓幂等键与并发写入冲突判据 |
| R24 | 性能预算 | `data-refresh.md §9` + `feature-transcode-budget.md` | ⚠️ 部分 | 仅下载/转码域有数值预算，无全仓性能预算表与门禁 |
| R25 | 安全 / 隐私 / 凭证 | 散见插件代理、`AGENTS.md` 目录纪律 | ❌ 缺 | 无「凭证落盘 / 日志脱敏 / 网络出口 / 用户输入转义」标准 |
| R26 | 兼容 / 迁移 / 数据一致性 | `code-constraints.md §D7` + `ohc-format.md` | ⚠️ 部分 | 无「schema 迁移可逆 / 版本兼容矩阵 / 升级降级路径」标准 |
| R27 | 国际化（i18n） | `locales/` 12 份 + `check-copy-redundancy.py` R1–R4 + `locale-expansion-12.md` | ⚠️ 部分 | R4 仅覆盖 zh-CN/en-US，其余 10 locale 存量前缀未清；无 i18n key 命名与缺失回退规则 |
| R28 | 无障碍 / 可访问性 | 无 | ❌ 缺 | 无最小字号 / 对比度 / 键盘可达 / 焦点顺序标准（用户曾多次报「点不到」） |
| R29 | 发布后观察 / 遥测 | `activity.rs` 代码 + `logging-and-forensics.md` | ⚠️ 部分 | 无「发布后关注哪些指标 / 多久算稳定 / 异常如何回滚」规则 |
| R30 | 需求冻结与变更 | `bug-lifecycle.md §二` 冲突提醒 | ⚠️ 部分 | 无「已签收需求再变更须升版 / 追加 BUG / 不改已完成判据」的冻结规则 |
| R31 | 分支检查清单（CheckList） | `verifier-first.md §2.1`；`scripts/bug_create.py`；`scripts/check_bug_content.py` V9 | ✅ 本轮引入（2026-12-10） | 生效编号 ≥ 1337：新 BUG 建档缺 `## 检查清单` 直接拒；1332 已补实例；1333–1336 为存量仅审计提示不阻断 |

### 8.2 结论与引入顺序

- **已完整（16 类）**：R04–R09、R11–R16。这些是本轮可以快速交付的基础，不需要再补。
- **分散未成档（9 类）**：R01/R02/R10/R14/R17/R20/R21/R23/R24/R27/R29/R30 —— 载体存在但口径分散或 `status: draft`，容易在执行时被跳过。修法不是新建同名档，而是**在既有真源档里升 status + 补索引行**，并在本档 §4 的 DoD 来源链里显式引用。
- **真缺（6 类）**：R03（追踪矩阵）、R18（发布版本回滚）、R19（测试策略）、R22（命名规范）、R25（安全隐私）、R28（可访问性）。这 6 类没有可引用的真源档，是「改几十次没一次对」的制度性缺口。

引入顺序按用户六目标排：

| 顺序 | 类别 | 对应目标 | 最小落地（不新建冗余档） |
|---|---|---|---|
| 1 | R02 DoD 分层 | 完成需求 | 本档 §4 已落 DoD 来源优先级；再补 `acceptance-flow.md` 的「需求/修复/发布」三分节 |
| 2 | R03 RTM | 完成需求 / 减少 BUG 再发 | 新增 `docs/standards/traceability.md`，机器判据核对「原话→AC→spec→BUG→verify→签收」逐跳可达 |
| 3 | R18 发布版本回滚 | 推进版本发布 / 完整稳定发布 | 新增 `docs/rules/release-and-rollback.md`，定义版本号语义、G4 准入、回滚点与发布后观察 |
| 4 | R19 测试策略 | 减少 BUG 再发 | 新增 `docs/rules/test-strategy.md`，定义改动类型→必补判据层覆盖矩阵 |
| 5 | R28 可访问性 + R22 命名 | 减少 BUG 再发 | 扩 `docs/standards/style.md` 与 `ui-entries.md`，不改新档 |
| 6 | R25 安全隐私 + R26 兼容迁移 + R29 遥测 | 完整稳定发布 | 合入 `docs/standards/interfaces.md` 与 `logging-and-forensics.md` 各一节 |

**本轮边界**：只引入上表第 1 项（已在 §4），第 2–6 项是后续逐 ID 的独立任务，不在本 R0 白名单内新建文件。未补之前，执行器按本档 §4 DoD 来源优先级处理，不因缺档停摆；但总报告必须把未补类别继续列为「台账外新发现」，不得假装全集已齐。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 用户强化升级规则落档，执行器一次跑完、仅五类硬停点 | §1–§7 | 2026-12-07「强化升级规则：角色自动化修复执行器……只在硬停点停」 |
| `M2` | 用户澄清 PRD/DoD 只是举例，要求查规则全集缺口 | §8 | 2026-12-07「我只是举例2个,不是只有2个...我都说了等等了.说明还有大量的.」 |
| `M3` | 本轮按完整方案修订，冻结校验时点/出 bin 例外/销账≠CLOSED/G4 交付闸/同类扩散扫描/挂起态映射全部补入 | §2/§4/§5/§6 | 2026-12-07「按完整方案走,然后补足缺少的规则」 |
| `M4` | BUG-1210 CLOSED 后同类复发（`verify_bug1208_ohc_marker.cjs` 7/7 绿却放行「已入 OHC 合集 · 1」）：G3 升级为「存在性断言不足 + 可见文本/形态与实际字节源必断言 + 状态位先登记后编码」 | §4 G3；`tauri-shell/verify/verify_bug1208_ohc_marker.cjs` C8/C9 + M6/M7 | 2026-12-07「逻辑换了,大量违规,违反需求的设计实现。屡教不改,考虑维度太浅」 |
| `M5` | CheckList 缺失判为规则缺口：新增 `verifier-first.md §2.1`，G1/G2/G3 绑逐分支清单；建档脚本拒缺、审计脚本 V9 生效编号 1337；BUG-1332 补逐分支清单 + 逐分支判据 | §4 G1/G2/G3、§8 R31 | 2026-12-10「发现规则的严重问题…BUG中完全没有检查列表记录…每个分支都应该有,但是完全没有」 |
