---
status: decided
author: 主理人（2026-11-06 裁定）/ AI 落地
date: 2026-11-06
topic: governance
module: docs
decided-by: 用户 2026-11-06
decided-at: 2026-11-06
landed-in: scripts/bin-update.py · scripts/dev-sandbox.py · scripts/dev_services.py · scripts/sync-sidecars.sh · docs/rules/dev-efficiency.md
superseded-by: —
---

# 设计：开发效率三件事（CI 边界 / dev-bin 更新 / 并行沙箱）

> 前期文档依存：`docs/rules/doc-first.md`、`docs/rules/gate-scope.md`、
> `docs/rules/continuous-flow.md`、`docs/rules/bug-lifecycle.md`、`AGENTS.md §0/§7/§8`。
> 本文只记「为什么这么定」；可执行命令与判据在 `docs/rules/dev-efficiency.md`。

## 1. 目标与约束

用户 2026-11-06 目标原话：**「我要的是效率，开发效率」**，四条具体诉求：

1. CI 是远程发布用的，与本地开发无关；
2. 之前挂起的两条规范差异没有被强制禁止，不要包装成待拍板挡板；
3. dev/bin 验收要「处理前提醒（因为我可能在用）→ 处置方案 → 同意和取消不同方案」，
   当前「要么不提供 dev/bin，要么我在处理东西被杀死了」；
4. 多个对话并发修 BUG，本地单库要能避免冲突，考虑 sandbox。

硬约束（既有裁定，不得绕开）：常驻服务 start/stop/restart 归用户；AI 绝不杀 dev 栈进程；
用户只做 dev/bin 验收确认；改引擎必走 `sync-sidecars.sh` 五副本；端口从 `/api/config` 的
`tg_port` 解析，禁硬编码；数据目录真源是壳 `app_data_dir()`。

## 2. 方案与取舍

### 2.1 CI 边界

**结论：CI 只在远程发布时跑，本地流程一行都不引用它。**
CI 触发点是 push/PR，本地开发既不触发也不等待；把「CI 的 C3 要不要收紧」写进本地
`QUEUE.md` 的 `BLOCKED:CONFIRM`，等于把远程发布的取舍变成需要用户回复才能继续的挡板，
与「不中断」直接冲突。上一轮 `PENDING-001` 因此撤销，按效率优先定案：

- CI 侧：`docs` job 保留（发布闸，按 `doc-first.md §4` 跑 C1–C6 + V1–V8），原行为不变；
- 本地侧：唯一判据是 `gate-scope.md §1` 变更范围对照表；变更集全在免检白名单 ⇒ 不跑任何门禁；
- `docs/README.md §七`「不配门禁脚本、不加 CI job、双向一致性不做强制校验」**原文不动**，
  C3 维持宽松口径（只校验 `--fix` 机器索引块，缺块 SKIP）；必读集以 `README.md §一` 为准。

用户没有禁止上述任一种做法，故不需要 A/B 选择题 —— 目的（效率）已定，结论唯一。

### 2.2 dev/bin 更新

**根因**：`sync-sidecars.sh` 第 5 处对 `bin/orig-tg.exe` 直接 `cp -f`。Windows 不允许覆盖
正在执行的 exe；旧处置要么 `fail` 中断构建，要么要求 `--redeploy-request` 停掉 orig-tg
—— 后者正是「我在处理东西被杀死了」。

**实测（2026-11-06）**：运行中的 exe `open(path,'r+b')` 抛 `PermissionError [Errno 13]`，
`os.rename` 抛 `PermissionError [WinError 5]`；`Get-CimInstance.ExecutablePath` 在 411 个进程里
大量为 null，**不能**作占用主判据（会静默漏报）。改用文件写锁作主判据，进程身份只作提示。

**两条不同路径**（任一都不杀进程、不重启、不停 orig-tg）：

| | 处理前 | 同意 | 取消 |
|---|---|---|---|
| 动作 | `probe`（只读）→ 三段式提醒 | `prepare` 落同目录 `<exe>.pending` → 用户退出 bin 任务 → `apply` 原子替换（旧 → `.retired-<ts>` 可回退）或 `watch --pid` 自动等待 | `cancel` 删 pending，原 exe 与运行态完全不变 |
| 队列 | — | `WAIT:USER:REPLACE` 挂起，队列继续 | `CANCELLED`，队列继续 |
| 代码 | 不动 | 不动 | 不动、不回滚 |

`apply` 在仍被写锁占用时**拒绝**（不是尝试 rename 硬来）；替换失败自动回滚，绝不留下
「目录里没有 exe」的窗口。`sync-sidecars.sh` 占用时改为落 pending + 打印提醒，构建不再中断。

备选（未采纳）：① 停 orig-tg 再覆盖 —— 打断用户任务，正是要消灭的；
② 直接 rename 运行中的 exe —— 实测抛 WinError 5，不可靠；
③ 不做 —— 退回「要么不提供 dev/bin」。

### 2.3 并行沙箱

**根因**：单库 = 一个 main 工作树 + 全局 TG 数据根 + 固定端口 + 全局 TEMP 握手文件名。
多对话同时改必然互相踩。已有通道但没串起来：`git worktree`（本机已有 2 个实例）、
`ORIG_TG_DATA`（`state.rs:1283`，有单测）、`ORIG_DAEMON_PORT`（`config.rs:376`）、
`ORIG_TG_OFFLINE=1`（`main.rs`）。

**结论**：三层隔离，共享编译产物以保证效率。

| 层 | 手段 | 隔离什么 |
|---|---|---|
| 代码 | `git worktree add -b bug/<id>` 到系统临时目录 | 工作树、分支、提交；仓内零新增文件 |
| 数据/运行态 | `ORIG_TG_DATA` / `ORIG_DAEMON_PORT` / `ORIG_VITE_PORT` / `ORIG_HUB_INSTANCE` | TG 会话库、端口、PID 文件、vite PID/日志 |
| 编译 | 共享 `CARGO_TARGET_DIR` 指向主仓 `download-engine/target` | 不重复编译；cargo 自带文件锁，串行但不坏数据 |

默认档只做「编辑 + cargo check/test」，不跑 daemon/vite（设 `ORIG_TG_OFFLINE=1`，避免同一
TG 会话双连接互踢）；GUI 验收统一回主栈（用户侧）。**主栈永不被创建/删除/重启。**
合并：各对话提交到自己的 `bug/<id>` 分支，主工作树按 `QUEUE.md` 顺序 merge / cherry-pick。

**已知边界（诚实登记，不铺成待办）**：daemon 的 `REDEPLOY_*` 是编译期常量
（`state.rs:1443`），未做实例后缀；默认档不跑 daemon 故不受影响。`dev_services.py` 的
PID / 日志 / vite PID 已按 `ORIG_HUB_INSTANCE` 隔离，未设置该变量时文件名逐字不变，主栈零行为变化。

备选（未采纳）：① 每对话复制整仓 —— 慢、易漂移；② 全量容器化 —— 违反「用户只验收、
dev 工具链归脚本/AI」且本机已有一套 dev 栈；③ 单对话排队 —— 直接违背并发诉求。

## 3. 影响面

| 面 | 变更 | 回归风险 |
|---|---|---|
| `scripts/bin-update.py` | 新增，独立 | 只在显式调用时动作；`probe` 纯只读 |
| `scripts/dev-sandbox.py` | 新增，独立 | `--create` 才建 worktree；`--drop` 脏树拒绝 |
| `scripts/dev_services.py` | 常量加 `_rt()` + `ORIG_VITE_PORT` | 未设 env 时行为逐字不变（`py_compile` 通过） |
| `scripts/sync-sidecars.sh` | 第 5 处占用分支 | `--check` 仍对不一致 FAIL，判据未放松 |
| 前端 / Rust 源码 | **零改动** | 无需重编译 release，用户 dev/bin 不受影响 |

## 4. 验证标准

证据落 `verify_shots/`（ignored），全部可重放：

- `python scripts/bin-update.py self-test` 10/10：含「必中反例」（自身运行中 exe 必判占用）
  与「反向变异」（普通文件不得恒红）、占用时拒绝、无 pending 拒绝、替换失败回滚、取消与同意不同。
- `python scripts/dev-sandbox.py self-test` 9/9：真建 worktree、端口段不重叠、编辑互不干扰、
  脏树禁止 drop、重复 create 拒绝；`check` 主仓 OK。
- `python scripts/bin-update.py probe`：只读，实测命中当前运行的 `orig-tg` / `orig-daemon` PID。
- `sh -n scripts/sync-sidecars.sh`、`python -m py_compile scripts/dev_services.py`。
- `docs/rules/dev-efficiency.md §五` 列出交付前全套门禁。
