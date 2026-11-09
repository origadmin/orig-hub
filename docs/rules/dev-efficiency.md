---
status: decided
author: 主理人（2026-11-06 裁定）/ AI 落地
date: 2026-11-06
topic: governance
module: docs
decided-by: 用户 2026-11-06
decided-at: 2026-11-06
landed-in: scripts/bin-update.py · scripts/dev-sandbox.py · scripts/dev_services.py · scripts/sync-sidecars.sh
superseded-by: —
---

# 细则：开发效率（CI 边界 / dev-bin 更新 / 并行沙箱）

> 2026-11-06 用户裁定：「CI 是远程发布用的啊，和本地开发有啥关系……但是，我要的是效率。
> 开发效率」「dev/bin 验收这里应该处理前提醒（因为我可能在用），处置方案，同意和取消要有
> 不同的方案」「最好代码可以多个 BUG 并发同时并行修复」。
>
> **权威链（本文件不新增状态、不新增登记字段）**：设计 `docs/design/decisions/dev-efficiency.md`；
> 启动契约 `AGENTS.md §0`；连续循环 `continuous-flow.md`；阶段机 `bug-lifecycle.md §一`；
> 门禁范围 `gate-scope.md §1`；待拍板格式 `AGENTS.md §8`；队列 `docs/bugs/QUEUE.md`（本地生成物）。

---

## 一、CI 边界：远程发布闸，不进本地流程

1. **CI（`.github/workflows/ci.yml`）只在 push / PR 时跑**，职责是远程发布把关。
   本地开发**不跑 CI、不引用 CI、不因 CI 挂起任何队列项**。
2. 本地门禁唯一判据 = `gate-scope.md §1` 变更范围对照表；变更集全部落在免检白名单
   （`docs/**`、`*.md`、`**/locales/**`、`*.css`、`*/verify/**`、`scripts/**`）⇒ **不跑任何门禁**。
3. **`PENDING-001` 撤销**（2026-11-06 效率裁定，不再是待拍板）：
   `README.md §七` 与 `doc-first.md §4` 的差异按「CI 归 CI、本地归本地」消解 ——
   CI 侧 `docs` job 保留；本地侧 C3 维持宽松（只校验 `--fix` 机器索引块，缺块 SKIP）；
   `README.md §七` 原文一字不动；必读集以 `README.md §一` 为准、C4 逐行校验。
   用户未禁止任一种做法 ⇒ 目的（效率）已定、结论唯一，**不再抛 A/B 选择题**。
4. 由此推出通则：**用户没有强制禁止的规范差异，AI 自行按效率优先定案并留痕，
   不得升级成 `BLOCKED:CONFIRM` 挡板**。`§8` 三段式只留给真正的冲突（`bug-lifecycle.md §二`）。

---

## 二、dev/bin 更新：处理前提醒 → 同意 / 取消两条不同路径

**触发条件**：任何会写 `bin/*.exe` 的动作（`sync-sidecars.sh` 第 5 处、引擎 release 重建、
daemon 二进制更新）。**处理前先提醒**，因为用户可能正在用 bin。

| 步 | 谁执行 | 命令 | 效果 |
|---|---|---|---|
| ① 只读探测 | AI | `python scripts/bin-update.py probe` | 写出各目标 exe 的写锁占用与 PID；**不写盘、不杀进程** |
| ② 三段式提醒 | AI | 读 `probe` 输出 → 按 `AGENTS.md §8` 给 因果 / 处置 / 请求 | 明确「你正在使用 PID x」；给出同意与取消两条**不同**命令 |
| ③ 落待重命名文件 | AI | `python scripts/bin-update.py prepare --target orig-tg.exe --source <产物>` | 新产物放**同目录** `orig-tg.exe.pending`；运行中的 exe 一字节不动 |
| ④ 挂起 | AI | 队列项标 `WAIT:USER:REPLACE`（带三段） | **立即取下一条**，不中断回合 |
| ⑤a 同意（退出后） | 用户 / 用户回「同意」后 AI | `python scripts/bin-update.py apply --target orig-tg.exe` | 旧 exe → `orig-tg.exe.retired-<ts>`（可回退），pending → 正名；原子替换、失败回滚 |
| ⑤a' 同意（自动等待） | 用户自行启动 | `python scripts/bin-update.py watch --pid <PID> --target orig-tg.exe` | 检测 PID 退出且写锁释放后自动 apply；**不代跑、不轮询杀进程** |
| ⑤b 取消 | 用户 / 用户回「取消」后 AI | `python scripts/bin-update.py cancel --target orig-tg.exe` | 删 pending；原 exe、运行态、代码全部不变；该项标 `CANCELLED` |

**硬约束**

1. 任何路径 **不杀进程、不停 orig-tg、不重启服务、不改代码**。占用时 `apply` 必须拒绝
   （实测 Windows 运行中 exe：写打开 `PermissionError [Errno 13]`、rename `WinError 5`）。
2. 占用主判据是**文件写锁**，不是 `Get-CimInstance.ExecutablePath`（实测 411 进程中大量为
   null，会静默漏报）；进程 PID 只作提醒，取不到不影响判定。
3. `sync-sidecars.sh` 第 5 处占用时改为落 pending + 打印提醒，**不再 `fail` 中断构建**；
   `--check` 模式对「bin 副本与 cargo 产物不一致」仍 FAIL，判据不放松。
4. `retired-<ts>` 保留供 `bug-lifecycle.md §一` 的「回退」阶段，不自动清理。
5. 与 `continuous-flow.md §三` 对齐：`WAIT:USER:REPLACE` 属挂起（不得标 `fixed`/`closed`、
   不计入「已推进 N」），`CANCELLED` 是显式终点，两者都不得静默丢弃。

---

## 三、多对话并行修 BUG：worktree + env 三层隔离

**目的**：用户可开多个对话各修一个 BUG，代码与运行态互不冲突；主栈（用户正在用的 dev/bin）
永不被 AI 创建、删除、重启。

```
# 每个对话开工第一条命令（<id> 用 BUG 号，如 845）
python scripts/dev-sandbox.py create bug-845
# 输出：worktree 绝对路径、bug/bug-845 分支、sandbox.env 绝对路径、端口段、
#       copy_paste_ps / copy_paste_bash（可直接复制加载 env 并进入工作树）
python scripts/dev-sandbox.py list          # 查看全部实例与脏树状态
python scripts/dev-sandbox.py drop bug-845  # 脏树拒绝；合并后清理（默认保留数据目录）
python scripts/dev-sandbox.py check         # registry ↔ git worktree 双向一致 / 端口段不冲突
```

| 层 | 手段 | 隔离对象 |
|---|---|---|
| 代码 | `git worktree add -b bug/<id>` 落系统临时目录 | 工作树、分支、提交；仓内零新增文件（不会常挂 `??`） |
| 数据 / 运行态 | `ORIG_TG_DATA`、`ORIG_DAEMON_PORT`、`ORIG_VITE_PORT`、`ORIG_HUB_INSTANCE`、`ORIG_TG_OFFLINE=1` | TG 会话与媒体库、端口、PID/日志/重部署握手文件名 |
| 编译 | 共享 `CARGO_TARGET_DIR` → 主仓 `download-engine/target` | 不重复编译；cargo 自带文件锁，串行但不坏数据 |

**默认档（效率优先）**：只做「编辑 + cargo check/test」，**不跑 daemon / vite / GUI**；
`ORIG_TG_OFFLINE=1` 避免同一 TG 会话双连接互踢；tg 端口一律启动后从 `/api/config` 的
`tg_port` 解析，禁硬编码。**GUI / dev-bin 验收统一回主栈（用户侧）**。
合并：各对话提交到自己的 `bug/<id>` 分支，主工作树按 `QUEUE.md` 顺序 merge / cherry-pick。

**边界（事实，不是待办）**：daemon 的 `REDEPLOY_*` 是编译期常量（`state.rs:1443`），
未加实例后缀；默认档不跑 daemon 故无影响。`dev_services.py` 的 PID / 日志 / vite PID 已按
`ORIG_HUB_INSTANCE` 隔离，**未设置该变量时文件名与端口逐字不变**，主栈零行为变化。
`--drop` 遇到未提交改动必须拒绝（防丢代码）。

---

## 四、效率口径（把「不中断」落实到执行层）

1. 4 类用户动作（冲突确认 / dev-bin 验收 / 常驻服务启停 / push 批准）**全部挂起后继续跑**，
   详见 `continuous-flow.md §三`；新增第 5 类 `WAIT:USER:REPLACE`（§二）。
2. 汇报是续跑点不是终止符；用户回「同意 / 取消 / OK / NG / 批准」任意一个词即恢复对应项，
   **不需要再说一次「开始」**。
3. 门禁按变更范围跑，不全量扫（`gate-scope.md`）；`check-bugs.py --changed` 在变更集不含
   `docs/bugs/**` 时直接 SKIP（实测 399 s → 3 s）。
4. 待拍板 ≤3 条且必须是真冲突；能自行定案的不抛回（§一.4）。

---

## 五、机器判据与证据（交付前必跑）

```
python scripts/bin-update.py self-test          # 10/10，含必中反例 + 反向变异
python scripts/dev-sandbox.py self-test         #  9/9，真建 worktree / 脏树拒绝 / 端口不重叠
python scripts/bin-update.py probe              # 只读占用探测（允许 AI 跑）
python scripts/dev-sandbox.py check             # 主仓 registry ↔ worktree 一致
sh -n scripts/sync-sidecars.sh                 # shell 语法
python -m py_compile scripts/dev_services.py scripts/bin-update.py scripts/dev-sandbox.py
python scripts/check-flow.py --sync && python scripts/check-flow.py --check
python scripts/check-docs.py                   # C1–C6 全量
python scripts/verify_doc_first.py             # V1–V8 反向证伪
```

证据落 `verify_shots/bin_update_selftest.json`、`verify_shots/dev_sandbox_selftest.json`（ignored）。
`bin-update.py` 的 `probe` 输出即「处理前提醒」的可核证据（含真实 PID 与写锁状态）。
