---
status: decided
topic: deployment
module: engine+shell
date: 2026-12-07
decided-by: 用户（2026-12-07「按完整方案走，然后补足缺少的规则」+「可以」批准 R18 引入）
decided-at: 2026-12-07
landed-in: scripts/hub.py release 子命令；scripts/check-release-readiness.py
superseded-by: —
scope: 版本号语义、发布准入（G4）、回滚点、发布后观察；不改变「发布由人决定、CI 只认 tag」的既有裁定
enforced-by: 任何 `bin/` 刷新、tag、发布动作前先跑 `python scripts/check-release-readiness.py`；G4 未过不得宣布 stage:完成
ref: docs/rules/automated-fix-executor.md §4 G4/§8 R18；docs/rules/dev-efficiency.md §一/§二；docs/design/specs/config-layering-release-artifacts.md；scripts/hub.py:324-370
---

# 发布、版本与回滚规则（R18）

> **立项原因**：`automated-fix-executor.md §8 R18` 审计结论——仓库无「版本号语义 / 发布准入 / 回滚点 / 发布后观察」规则档。`hub.py:335` 已实现「版本写两处真源、不 commit/tag/push」，但「何时可发、发了怎么退、观察多久算稳」全靠人记。本文把这些固化，不改发布决策权。

## 1. 版本号语义（唯一真源）

1. 格式 `x.y.z` 严格三段数字（`scripts/hub.py::SEMVER`），禁止预发布后缀——tag `v1.2.1-beta.1` 与 `version=1.2.1` 永远对不上（`hub.py:324`）。
2. 两处真源必须逐字相等：`tauri-shell/src-tauri/tauri.conf.json` 的 `"version"` 与 `tauri-shell/src-tauri/Cargo.toml` 的 `version`。
3. 版本变更唯一入口 `python scripts/hub.py release version <x.y.z>`（`hub.py:335`），它**不 commit / 不 tag / 不 push**；发布时机由人决定，CI 以 tag `v*` 触发且校验 tag 与 `tauri.conf.json` 逐字相等。
4. 语义：`x` 破坏性变更 / `y` 功能新增 / `z` 修复与文档。`fix` 类提交必须引用 BUG 号（`check-commit-msgs.py`）。

## 2. G4 发布准入（六项全过才准出 bin）

| # | 准入项 | 判据（机器可核） |
|---|---|---|
| 1 | 版本两处一致 | `check-release-readiness.py` 读两处真源比对 |
| 2 | 变更集已 commit | `git status --short` 无未提交源码改动 |
| 3 | 门禁按范围全绿 | `check-docs.py`（命中时）、`check-delivery.py`、`verify_doc_first.py`、`verify_status_slot_rules.py` |
| 4 | bin 新鲜 | `bin/orig-hub.exe` / `orig-daemon.exe` / `orig-tg.exe` 时间戳 ≥ 最新源码（`check-delivery.py` 已判） |
| 5 | 签收矩阵列出 | 每编号给「现象 + 处置 + 签收态」，未签收写 `WAIT:USER` / `WAIT:ASYNC`，不写 OK |
| 6 | 回滚点存在 | 出 bin 前 `bin-update.py prune` 保留上一版 retired 副本（每 exe 1 份） |

任一项不过 ⇒ 不出 bin、不置 `stage:完成`、不挂 `WAIT:USER`。

## 3. 回滚点

1. **回滚单位 = 一次 G4 交付**：版本号 + commit hash + 三件 exe 的 sha256 + 时间戳，四项一起记，缺一不可。
2. 出 bin 前保留上一版 `bin/*.exe.retired-*`（`bin-update.py prune` 每 exe 留 1 份）；新 bin 落盘后把新哈希写进本回合 `.workbuddy-ai/exec/<ID>/evidence.md` 的「发布基线」段。
3. 回滚路径：停 release（`python scripts/hub.py release stop`）→ 用 retired 副本覆盖三件 exe → 复核哈希与记录一致 → 重新 `check-delivery.py`。**不回滚用户数据**（`bin/` 与数据根分离，见 `config-layering-release-artifacts.md §1`）。
4. 回滚后原 bin 的缺陷保持 `OPEN` 并回 `stage:分析`，写 `## 复报记录`（哪条假设被什么证据推翻），不新开号。

## 4. 发布后观察

- 观察窗口：发布后至用户按编号签收完成；`WAIT:USER` 即时项、`WAIT:ASYNC` 批量确认项分别计数（`bug-registry.md §七.6`）。
- 观察面：用户按编号 bin 验收 + 真栈 smoke（daemon/TG/vite 三端口）+ 签收矩阵里的现象逐条对账；沉默不是 OK。
- 异常出口：用户判 NG ⇒ `bug_reopen_ng.py` 退回 `stage:分析` + `WAIT:USER`；复现且证据推翻旧假设 ⇒ 走 §3.4 复报；不满足发布稳定性 ⇒ 按 §3 回滚。

## 5. 判据与牙齿

- 常态：`python scripts/check-release-readiness.py` → PASS（两处版本一致、retired 副本存在、规则档六项齐）。
- 牙齿 T1–T4：①版本不一致必红；②缺 retired 副本必红；③G4 六项删一项必红；④签收态写 OK 但未签收（无用户确认锚点）必红。`--self-test` 四组各自 exit 1。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | R18 不接管发布决策，只固化「版本两处真源 + G4 六项准入 + 回滚点四元组 + NG 复报」 | 本文 §1–§4；`scripts/check-release-readiness.py` | 2026-12-07「按完整方案走，然后补足缺少的规则」+「可以」 |
| `M2` | 回滚不碰用户数据，依据是 `config-layering-release-artifacts.md §1` 的 bin/ 与数据根分离 | 本文 §3.3 | 2026-12-07 规则全集审计 R18 |
