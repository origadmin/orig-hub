---
status: decided
author: AI（2026-12-10 从 AGENTS.md §3.1 搬迁）
date: 2026-12-10
topic: governance
module: docs
decided-by: 用户 2026-11-04 / 2026-11-05 / 2026-11-15
decided-at: 2026-11-05
landed-in: scripts/bug_create.py · scripts/bug_fill_content.py · scripts/bug_list.sh · scripts/bug_async_confirm.py
superseded-by: —
---

# git-bug 操作手册（`AGENTS.md §4` 的细则）

> 本文只写**怎么操作**。缺陷生命周期与登记纪律见 [`docs/rules/bug-registry.md`](bug-registry.md)；
> `AGENTS.md §4` 只留可执行判据。事故复盘见
> [`docs/incidents/INC-003-gitbug-orphan-lock.md`](../incidents/INC-003-gitbug-orphan-lock.md)。

## 一、事实来源与身份

- **git-bug 是缺陷管理的唯一事实来源**：状态（open/closed）、负责人、讨论、标签以 git-bug 为准。
  任何「这个 BUG 什么状态」都必须查 git-bug（webui GraphQL），不得只翻 markdown 猜测。
- 二进制：`/d/workspace/gopath/bin/git-bug.exe`（v0.12.0 官方 release，自带 web UI）。
- 身份必须用真实 git 身份 `godcong <jumbycc@163.com>`（id `8853869`）；无身份报 `No identity is set`。
- **可读编号 `BUG-NNN` 只是沟通别名**，只作标题前缀与提交引用，不对应任何 md 文件。

## 二、写操作：一律走 webui GraphQL mutation

CLI 写操作在本仓 1000+ 实体规模下容易挂起并留死锁；**写（建号 / 评论 / 关单 / 改状态 / 回填正文）统一走 mutation**，不产生锁残留、可重试。

| 动作 | mutation | 关键入参 / 返回判据 |
|---|---|---|
| 关闭并留依据 | `bugAddCommentAndClose` | `{prefix:"<7位 id>", message:"<英文依据>", clientMutationId:"orighub-close-sync-NNN"}`，返回 `bug.status=CLOSED` 才算成功 |
| 只关闭 / 重开 | `bugStatusClose` / `bugStatusOpen` | `prefix` |
| 只评论 | `bugAddComment` | `prefix` + `message` |
| 回填正文 | `bugEditComment` | `targetPrefix` = 评论 id（可用前 7 位） |
| 建号 | `bugCreate` | 标题已带 `BUG-NNN:`；正文自包含 —— **优先用 `scripts/bug_create.py`，不要手拼** |

- mutation 返回字段以 `__type` 探查为准（如 `bugEditComment` 的 payload 是
  `{clientMutationId bug{status} operation{id date}}`，**没有** `success`；乱写字段会 422）。
- **端口不写死**：webui 端口运行时漂移（实测 5730 → 8642 → 12049 → 3658）。以启动日志或
  `netstat -ano | grep LISTENING` 为准，脚本内不得出现端口常量；正文/评论里的站内跳转一律用
  origin-relative `/_/issues/<humanId>`。
- HTTP 必须绕过本机代理：`curl --noproxy '*'` 或 Python `ProxyHandler({})`。
- 写操作一律「发送 → 独立回读 → 断言」：mutation 响应（哪怕报错）不是写入结果的判据
  （BUG-891：返回 `nonce is too small` 但标题已落库）。
- `BugChangeLabelInput` 的 `added` 与 `Removed` 必须互斥（BUG-1384）：目标 `stage:*` 已在实体上时，
  既不重复 added，也不放进 Removed；否则 webui 同名 add/remove 会删掉该 stage，
  只留下 WAIT 标签。判据 `scripts/verify_bug1384_label_delta.py` 常态 11/11、teeth 3/3。

## 三、读 / 枚举

1. **网页（推荐浏览）**：`git-bug webui --port <自选端口>`，必须访问启动日志实际打印的端口；
   先 `netstat -ano | grep <端口>` 确认 `LISTENING` 才是活实例。GraphQL 分页
   `allBugs(first:100, after:endCursor)` 可看全部。
2. **CLI 只读**：`git-bug bug -f id`（全量）、`git-bug bug ls "status:open"`。
   **不要**用 `git-bug bug ls "*"`（`*` 会被当查询词，语义错误）。
3. **脚本**：`bash scripts/bug_list.sh [all|open|closed|refs|missing]`（已入库、跨机器可用）。
4. 会话开始重载上下文：`bash scripts/bug_list.sh open` 或 webui 浏览。

## 四、锁与进程纪律（2026-11-15 实测教训）

- git-bug 是 go-git 进程，本仓 1000+ 实体，**列/建操作本就慢**（只读 `bug ls` 也可能数十秒到数分钟）。
  **慢 ≠ 死**；任何 git-bug 操作给足时间，绝不因「慢」而 `kill -9`。
- 真需终止：`taskkill /PID <git-bug.exe 真身> /F`，**精准杀真身，绝不杀父 shell**。
- 发现 hang：先 `tasklist | findstr git-bug` 看是否有残留真身；有则精准杀净再干净重跑，
  不要反复强杀叠加孤儿。
- CLI 被强杀/异常退出会在 `.git/modules/orig-hub/git-bug/lock` 留写着**已死亡 PID** 的锁文件，
  之后所有 CLI 命令永久等锁。清锁：读 lock 里的 PID → `tasklist` 确认已死 → `rm` 锁文件
  （持有者活着不许删）。
- 本纪律覆盖所有长耗时工具进程（cargo / tauri build、vite、`git bug` 等）：超时只 `timeout` 包裹，
  终止务必打到真身 PID。

## 五、建档、正文与回填

- **建档唯一通道**：`python scripts/bug_create.py --title "<bare title>" --body-file <file>`。
  编号由脚本全量枚举后取 `max+1`（自动跳过已占号），标题统一 `BUG-NNN: <title>`，按标题幂等。
  **禁止手写编号**，**禁止从 stdin 读正文**（`git bug bug new -F -` 在本环境会永久挂起）。
- **正文必须自包含**：建号评论直接携带现象 / 根因 / 判据 / 证据 / 排期。
  **禁止只写「详见 docs/bugs/BUG-NNN.md」这类纯指向** —— web UI 打不开仓内路径，指向等于无内容。
  `详见` 一类路径行只能作正文末尾的补充参考。
- **改哪条填哪条**：任何一条 BUG 有实质变更（建号 / 状态 / 判据 / 证据），同一轮必须把内容同步进 git-bug。
- **对策完成必须回填**：状态变 `fixed`/`closed` 的同时，正文「对策 / 验收」段必须已填实
  （实际做了什么 + 提交 hash / 单测名 / 行为变化原文），不得停在「已修」「已处理」。
- 存量回填：`python scripts/bug_fill_content.py [--only N,NN | --all]`。

## 六、写法禁忌（会挂门禁）

- **追踪行 `<id>` 禁加反引号**：`check-bugs.py` 的 `HASH_RE` 只匹配反引号包裹的 7–40 位 hex，
  会把 `` `8141a6e` `` 误判成「本仓库不存在的提交」而让 pre-push 失败。正确写法：`> git-bug 追踪: 8141a6e`。
- 外部仓引用不要写成连续的 `scripts/pack.mjs` 形态，否则 `PATH_RE` 会当成缺失的入库路径报错；
  改为 `pack.mjs（外部插件仓内 scripts/ 目录）`。
- 排期跨日过期只能补 `- 延期至: YYYY-MM-DD（理由：…）`，**不得用关闭、伪造验收或改状态规避**。
- `fixed`/`closed` 仍需用户按编号确认；异步确认队列用 `python scripts/bug_async_confirm.py`，
  **硬拒 `--all`**，只在用户说「批量确认」时收口。
