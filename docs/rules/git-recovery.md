---
status: decided
author: AI（2026-12-10 从 AGENTS.md §4.1 搬迁）
date: 2026-12-10
topic: governance
module: docs
decided-by: 用户 2026-09-21 / 2026-10-26
decided-at: 2026-09-21
landed-in: scripts/check-pollution.sh · .gitattributes
superseded-by: —
---

# Git 恢复与引用安全（`AGENTS.md §3` 的细则）

> 本文是 runbook：现象 → 取证 → 修复。**判据**（唯一源、线性前进、删除授权）在 `AGENTS.md §3`。
> 铁律：**任何一步都不需要 force**；先取证，勿重写历史。

## 一、现象「main 脱离 remote / 项目归零」

绝大多数是**引用陈旧**而非代码丢失。按序取证，不要跳步：

| 步 | 命令 | 看什么 |
|---|---|---|
| 1 | `git ls-remote origin refs/heads/main` | 远端**真实**值 |
| 2 | `git rev-parse HEAD` | 本地值 |
| 3 | `git rev-parse origin/main` | 本地**跟踪引用**（可能是幽灵旧值） |
| 4 | `git rev-list --left-right --count origin/main...main` | 左右两列是否都为 0 |
| 5 | `git rev-parse --abbrev-ref main@{upstream}` | **upstream 是否配置**（未配置时 IDE 显示「脱离」，但代码并未脱离） |

## 二、修复手段（均不触碰对象库、不丢代码）

- **跟踪引用陈旧** → 直接改 `.git/packed-refs` 中对应行。
  本环境 `refs/remotes/**` 写入会被静默拦截，`git fetch` / `git update-ref` 可能退出码 0 却不生效，
  **改完必须回读校验**（重跑第 3、4 步）。
- **upstream 缺失** → `git branch --set-upstream-to=origin/main main`。
- **只有远端确实缺少本地提交时才 push**；本地落后时才 pull/merge。

## 三、引用删除的授权边界

- 删除任何引用（本地分支 / tag / 远端分支）前必须有**显式授权**，且授权要覆盖到**具体引用名**。
  「按 AGENTS.md 清理」不构成授权，本文件里的条款也不能自我授权。
- 删前先建墓碑 tag，并在汇报里给出**恢复命令**。
- 已有的备份 / 归档分支（`backup-before-cr-clean`、`backup/pre-fix-*` 等）是历史资产，
  **未经用户逐条显式确认，一律不得删除** —— 把「新分支必须从 main 出去」读成「删掉已有备份分支」是误读。
- 禁止保留 `go-backup` / `backup/original-main` 这类迁移残留分支（待清理确认，仍需授权）。

## 四、常见误判

| 误判 | 事实 |
|---|---|
| 「IDE 显示 detached / 归零」 | 多为 upstream 未配置或跟踪引用陈旧，代码通常在 |
| 「`git fetch` 成功即已更新」 | 本环境 `refs/remotes/**` 可能被静默拦截，必须回读 `git rev-parse origin/main` |
| 「分支多了就清理」 | 存量备份分支是资产，清理需逐条授权 + 墓碑 + 恢复命令 |
