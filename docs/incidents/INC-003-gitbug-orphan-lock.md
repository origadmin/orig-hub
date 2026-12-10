---
status: implemented
author: AI（2026-12-10 从 AGENTS.md §3.1 事故段搬迁）
date: 2026-11-15
topic: governance
module: docs
decided-by: 用户 2026-11-15
decided-at: 2026-11-15
landed-in: docs/rules/gitbug-ops.md
superseded-by: —
---

# INC-003 · git-bug 被 `kill -9` 留孤儿进程持锁，全仓调用堵死

> 事故档，不是规则档。现行规则落在 [`docs/rules/gitbug-ops.md §四`](../rules/gitbug-ops.md)。

## 一、现象

本仓每次 `git-bug bug *` 都卡在等锁，表现为 **RC=124 永久 hang**；曾连续两天被判定为
「git-bug 沙箱坏了 / CLI 在 800+ 规模下损坏」，两次结论均错。

## 二、时间线

1. 首次 `bug ls` 耗时数十秒未返回，被误判为「挂了」，`kill -9` 杀掉父 shell。
2. `git-bug.exe` 真身**没有死**（成了孤儿进程），仍独占 `refs/bugs` 的锁。
3. 之后每次 CLI 调用都等这把锁 ⇒ 永久 hang；再次强杀又叠加新的孤儿。
4. 最终查到一个病态孤儿：**211 线程 / 1484 句柄**持锁，把全仓调用彻底堵死。
5. `tasklist | findstr git-bug` 定位真身 → `taskkill /PID <真身> /F` 精准杀净 → 干净重跑恢复正常。

## 三、根因

- **不是工具损坏，是 AI 误杀留孤儿**：go-git 在 Windows 上加载 1000+ 实体本就慢，
  只读 `bug ls` 也可能耗时数十秒到数分钟；把「慢」当「死」是唯一根因。
- `kill -9` 只终止 shell，不终止它拉起的 `git-bug.exe`，孤儿继续持锁。

## 四、处置

| 动作 | 做法 |
|---|---|
| 判定是否真死 | `tasklist \| findstr git-bug` 看是否有残留真身 |
| 终止 | `taskkill /PID <git-bug.exe 真身> /F`，**绝不杀父 shell** |
| 清锁 | 读 `.git/modules/orig-hub/git-bug/lock` 里的 PID → 确认已死 → `rm` 锁文件（持有者活着不许删） |
| 写操作 | 统一走 webui GraphQL mutation，不产生锁残留、可重试 |

## 五、教训（已升为规则）

1. **慢 ≠ 死**：任何 git-bug 操作给足时间，绝不因慢而强杀。
2. 终止必须打到**真身 PID**，不得杀父 shell 留孤儿。
3. 该纪律覆盖所有长耗时工具进程（cargo / tauri build、vite、`git bug` 等）：超时只 `timeout` 包裹。
4. 结论必须来自实测：两次「工具坏了」的判定都是凭印象推断，与实读证据相反。
