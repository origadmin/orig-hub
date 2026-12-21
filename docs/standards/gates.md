---
status: decided
author: AI（2026-12-10 用户裁定「一步到位，全部修复」）
date: 2026-12-10
topic: governance
module: docs
decided-by: 用户 2026-12-10
decided-at: 2026-12-10
landed-in: scripts/check-bugs.py · scripts/check-bug-create.py · scripts/check-bug-lifecycle.py · scripts/check-decisions.py · scripts/check-commit-msgs.py · scripts/check-pollution.sh · scripts/check-docs.py · scripts/check-flow.py · scripts/check-fcs.py · scripts/scan-features.py
superseded-by: —
---

# 门禁与自动化（`AGENTS.md §6` 的细则）

> **单一真源：本文件。** `AGENTS.md §6` 只留一句指针；新增 / 修改 / 退役门禁改这里，不动 `AGENTS.md`。
> 选择门禁的唯一判据是 [`docs/rules/gate-scope.md`](gate-scope.md) §1 变更范围对照表 ——
> **说不出「本次变更的哪条路径落在它的作用域里」就是不跑。**

## 一、门禁清单

| 门禁 | 脚本（单一真源） | 覆盖 | 本地钩子 | CI |
|---|---|---|---|---|
| 缺陷登记一致性 | `python scripts/check-bugs.py` | 编号连续 / 索引↔文件双向一致 / 字段枚举 / `fixed` 须有可核证据 / 登记档位（`standard`｜`light`）。**legacy `docs/bugs/BUG-*.md` 缺席时整体 SKIP**（2026-11-12 缺陷镜像迁出后即此状态） | pre-push（必需） | `registry` |
| 缺陷建号纪律 | `python scripts/check-bug-create.py [--self-test]` | fix 引用的 BUG 号必须能在 git-bug 实读；禁新增 `docs/bugs/BUG-*.md`；revert/teardown 不得混改代码与缺陷档。self-test 四条反向证伪（BUG-899） | pre-push（self-test 必需，全量审计需 `GITBUG_GRAPHQL`） | `registry`（self-test） |
| 缺陷生命周期 | `python scripts/check-bug-lifecycle.py` | `--triage --write` 存量补写工单清单；`--check` 校验前期文档依存（`## 关联` 须指向真实 `docs/standards\|design\|prototypes\|rules\|review` 文档）/ 初步分析（`## 根因`）/ 完成产物（`## 验收证据`）/ 回退认知（`## 复报记录` 须写被证伪假设）/ 查重结果；`--self-test` 反向证伪。存量只告警，本轮改动且未修完的档严格 FAIL | pre-push（必需） | `registry` |
| 子进程无窗口 | `python scripts/verify_no_console_spawn.py` | 每个 `Command::new(` 必须走 `orig_core::proc::hidden_*_command` 或显式 `creation_flags(0x0800_0000)`；例外写 `// no-console-ok: <理由>`。防「Terminal 标签刷屏」（BUG-660 / BUG-011） | — | `registry` |
| 登记档位规则 | `python scripts/verify_light_tier.py` | 反向证伪：轻量档缺证据、轻量档写根因、档位值非法、未知字段名**各自必须 FAIL**；合法轻量档**必须零报错** | — | `registry` |
| 决策项可拍板性 | `python scripts/check-decisions.py` | 每条 `### D<n>.` 必须有：`请求:` / `设计锚点:`（指向真实 `docs/*.md`）/ **≥2 个实质选项** / **「不做」选项** / 每选项 `涉及:`+`量化:`+`回归风险:`+`后果:`（空字段=不存在） | pre-push（必需） | `registry` |
| 决策规范证伪 | `python scripts/verify_decision_spec.py` | 反向证伪：无「不做」、只剩 1 选项、缺/空字段、锚点不存在、标签伪装的「不做」**各自必须 FAIL**；合法全角冒号写法**必须零报错** | — | `registry` |
| 提交信息 | `python scripts/check-commit-msgs.py` | 全英文（扫 `%B` 全文，只看 `%s` 会假阴性）；`fix` 必须引用 `BUG-<编号>`；**CRLF 检测**（`%B` 按字节取，`text=True` 会吃掉 `\r` 致假阴性）；历史欠账（`3e85681` 及祖先）只告警 | commit-msg（必需） | `registry` |
| 目录污染 | `sh scripts/check-pollution.sh` | 根白名单（`.gitattributes` / `.gitignore` / `AGENTS.md` / `README.md` / `download-engine.toml`）/ 未跟踪的产物与 AI 目录 / 未忽略残留 | pre-commit（必需） | `registry` |
| sidecar 一致性 | `sh scripts/sync-sidecars.sh --check` | release 产物不旧于源码 + 四处副本逐字节一致 | — | `engine` |
| UI 入口登记 | `python scripts/check_ui_entries.py` | 每个 `data-testid` 必须能在 `docs/standards/ui-entries.md` 找到「受体 / 层」，或在 `ui-entry-baseline.txt`（存量豁免）；新增入口未登记即 FAIL（BUG-667 / BUG-673） | — | `registry` |
| JSX 子节点无裸注释 | `node scripts/verify_jsx_text.cjs` | AST 判据：`tauri-shell/src/**/*.tsx` 文本子节点不得含注释残渣（会被原样渲染，`tsc` / `vite build` 都不报错，BUG-674） | — | `registry` |
| 验收分母完整 | `python scripts/audit_surfaces.py --check` | 每个 `data-testid` 必须出现在 `docs/audit/module-surfaces.md` 台账（当前 677 个面）；状态列只允许 `OK`/`NG`/`待验`，`NG` 带 bug 号、`OK` 带可重放证据 | — | `registry` |
| 状态位 1:1 替换 | `python scripts/verify_status_slot_rules.py [--self-test]` | 每个固定状态位先在 `docs/standards/status-slots.json` 登记 renderer/mount/valueSource/writeSource/verifier 再编码；禁旁路摘要、禁只数入口存在；`--self-test` 六组反向证伪各自必须 FAIL（BUG-1279） | pre-push（必需，self-test 必需） | `registry` |
| 文档可继承 | `python scripts/check-docs.py [--base origin/main] [--changed-only ...]` | C1 状态/陈旧/自洽/悬空决策、C2 先文档后代码、C3 索引块双向一致、C4 必读集不漂移、C5 待拍板项、C6 证据不得指向死代码、C7 `M<n>` 讨论台账、**C8 `AGENTS.md` 行数 / 单行长度 / 链接可达 / 必读项存在**；证伪 `python scripts/verify_doc_first.py`（V1–V10） | pre-push（必需） | `docs` |
| 连续队列 | `python scripts/check-flow.py [--sync\|--check\|--self-test]` | `QUEUE.md` 台账：编号真实 / 禁空引用 / 挂起项必带因果·处置·请求三段 / 待拍板 ≤3 / 打印 READY·WAIT·BLOCKED 趋势；`READY>0` 时结束回合 = 流程失效 | pre-push（必需） | — |
| 功能契约守卫 | `python scripts/check-fcs.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json` | 每份 `*.contract.json`：结构 S / 幽灵字段 P / 引用路径 X / 偏差棘轮 D；零契约直接 FAIL（不 SKIP）。`--self-test` 含幽灵字段反向证伪；规则见 `docs/standards/feature-contract/00-STANDARD.md` | — | — |
| 多人独立评审 | `python scripts/check-multi-review.py [--self-test]` | 生效日（2026-12-19）后的 `*-assessment-*.md` 必须含五节（触发/多视角结论/根因归一/整体方案/待拍板项）、≥3 独立视角、≥2 选项含推荐、根因非占位；`--self-test` 四类变异各必 FAIL。规则见 `docs/standards/multi-review.md` | — | — |
| 功能普查总账 | `python scripts/scan-features.py --root . --adapter docs/standards/feature-contract/fcs.adapter.json --out-json docs/standards/feature-contract/fcs.registry.json --out-md docs/standards/feature-contract/FEATURE_REGISTRY.md --baseline docs/standards/feature-contract/fcs.registry.baseline.json` | E1–E7 枚举 + B1–B7 断链；HARD 断链与基线比对，新增 HARD 即 FAIL（棘轮）。规则见 `04-ENUMERATION.md`，实测分诊见同目录 `ADAPTER-NOTES.md` | — | — |
| dev/bin 更新安全 | `python scripts/bin-update.py [probe\|prepare\|apply\|cancel\|watch\|self-test]` | 处理前只读占用探测（文件写锁）/ 同意与取消两条不同路径 / 占用时拒绝替换 / 替换失败回滚 / 全程不杀进程不重启；`self-test` 10/10 | — | — |
| 并行实例一致 | `python scripts/dev-sandbox.py [create\|list\|drop\|check\|self-test]` | worktree ↔ registry 双向一致 / 端口段不重叠 / 脏树禁止 drop / 主工作树不得注册为实例；`self-test` 9/9 | — | — |
| 对话门禁关闭契约 | `python scripts/verify_dialog_dismiss.py` | 浮层**禁止点击框外关闭**，遮罩关闭必须 0 ERROR（`docs/standards/dialog.md`）；Esc/可见关闭缺失对裸遮罩为 WARN（存量），使用共享 `DialogShell` 的浮层由原语保证且不再误报（BUG-1389） | — | `registry` |
| 文件域 UI 规则 | `python scripts/check_ui_rules.py [--self-test]` | 文件域组件禁止 emoji 冒充图标 / 原生 `<button>`（须共享 `Button`）/ 原生 checkbox（须 `RowCheckbox`）/ 10-11px 交互文本；`--self-test` 四类反向证伪各自必须 FAIL（BUG-1389） | — | `registry` |
| 测试夹具隔离 | `python scripts/check-files-fixture-isolation.py [--self-test]` | `tauri-shell/verify/*.cjs` 对 `/api/downloads` 的 POST 必须带临时 `output_path` 并清理，不得写入受管下载根（BUG-1389） | — | `registry` |
| 检查清单全绿异常 | `python scripts/bug_checklist_audit.py [--gitbug URL] [--self-test]` | 判定行 ≥100 且 NG=0 ⇒ **ANOMALY** 退出 1；全未判定 / 无判定行给 WARN + 覆盖率缺口（含旧口径行数）。扫 `docs/bugs/CONFIRM.md` 与 git-bug 实体评论（BUG-1339） | — | — |
| 状态三查 | `scripts/bug_create.py::validate_state_triad` | 状态类正文缺 `## 状态三查`（字段/写入点/读取点/提交派生）或写入点/提交派生无 `file:line` ⇒ 拒收；明确写「不进提交集」合法（BUG-1343） | — | — |
| 隔离矩阵覆盖 | `python scripts/check-test-matrix.py [--self-test]` | 真源 `media.rs::ISOLATION_MATRIX`：3 维度 × 5 动词 × 6 取值类（含超下限 / 超上限）= 90 格；G5 schema 反向核对新增 `media_item` 分类列必须登记；`--self-test` 七类变异各必 FAIL（BUG-1394 / BUG-1397）。规则见 `docs/rules/test-matrix.md` | pre-push（必需，self-test 必需） | `engine` |
| 分集删除身份判据 | `python scripts/check-episode-delete-identity.py [--self-test]` | 真源 `media.rs::remove_episode`：读阶段按槽位 id 定位、写阶段只按 id 删；`DELETE FROM media_episode` 的 WHERE 禁含 series_id/season/episode_no/content_type 属性列或 item_id 子查询（D2），必按 slot_rows 逐 id 删（D3/D4）；`--self-test` 两类变异各必 FAIL。规则见 `docs/rules/episode-delete-identity.md`（BUG-1397-R） | pre-push（必需，self-test 必需） | `engine` |

## 二、钩子分工

钩子权威副本在 `scripts/hooks/`（**钩子本身不入库**）；新克隆必须 `bash scripts/install-hooks.sh`。

| 钩子 | 跑什么 | 口径 |
|---|---|---|
| `pre-commit` | `check-pollution.sh` | 毫秒级，提交要快 |
| `pre-push` | 缺陷登记 + 决策项 + 文档可继承 + 连续队列 | 编码完成、交付前 |
| `commit-msg` | 英文 + LF | 拒绝含中文或 CR 的提交信息 |

任一必需依赖缺失即**失败**，不顺延、不静默跳过。CI 与本地钩子调用同一批脚本，CI 是最后一道闸（本地可被 `--no-verify` 绕过）。

## 三、按变更范围选择

- 变更集全部落在免检白名单（`docs/**`、`*.md`、`**/locales/**`、`*.css`、`*/verify/**`、`scripts/**`）⇒ **不跑任何门禁**。
- `check-bugs.py --changed` 在变更集不含 `docs/bugs/**` 时直接 SKIP —— 实测把一次纯文档改动从 **399 s 降到约 3 s**。
- 实装 `pre-commit` 仅跑目录污染；`docs/bugs/**` 改动须手工补跑 `check-bugs.py`，含 `### D…` 决策块的 `docs/**` 改动须手工补跑 `check-decisions.py`。

## 四、C8 的判据（2026-12-10 新增）

`AGENTS.md` 是每会话必载入的入口，必须保持短、可达、无死链：

| 判据 | 阈值 | 失败语义 |
|---|---|---|
| 总行数 | ≤160 行 | 超限即 FAIL，要求把细则搬进 `docs/` |
| 单行长度 | ≤200 字 | 超限即 FAIL，要求拆行或搬细则 |
| 相对链接 | 全部可解析到仓内真实文件 | 任一 `](path)` 目标不存在即 FAIL |
| 必读项 | `§0` 列出的 4 份全部存在 | 任一缺失即 FAIL |
| 退役表述 | 不得出现 `docs/bugs/README.md` / `840 份` / `200+ 行 READY`（C8e） | 出现即 FAIL，防旧规则回流 |

反向证伪：`python scripts/verify_doc_first.py` 的 V10 构造「坏链接」「超行数」「超行长」三个反例，各自必须 FAIL；合法正例必须零报错。
