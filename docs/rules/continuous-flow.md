# 细则：连续处理循环（「开始」即启动，不中断）

> 2026-11-06 用户裁定：「比如我们新的对话，我说开始，你的处理流程是什么？我需要能按照解决所有需求和 BUG
> 的方向能按顺序自动处理的一个流程。中间可能需要我配合，但是不能中断。」
>
> **权威链（本文件不新增状态、不新增登记字段）**：入口 `AGENTS.md §0`；阶段机 `bug-lifecycle.md §一`；
> 前期文档 `doc-first.md §3`；待拍板格式 `AGENTS.md §8` / `decision-spec.md`；
> 验收 `acceptance-flow.md §4`；门禁范围 `gate-scope.md §1`；
> 队列台账 `docs/bugs/QUEUE.md`（本地生成物，`AGENTS.md §6.2` 全仓 gitignore，不入库）；
> 机器判据 `scripts/check-flow.py`。

---

## 一、启动契约

**触发词**：`开始` / `继续` / `全做` / `开工` / `按队列跑`。任一触发词 = 启动循环，
**不再询问**「先做哪个」「要不要开始」「是否授权」——授权已由本文件一次性给出。

**启动后固定 5 步（顺序不可换）**

| 步 | 动作 | 产物 |
|---|---|---|
| ① 环境取证 | 三端口探活（`/api/config` 解析 `tg_port`，禁硬编码）、`git status --short`、`git log -1`、未提交半成品盘点 | 事实，不写文档 |
| ② 队列同步 | `python scripts/check-flow.py --sync`，合并 5 类来源（§二） | `docs/bugs/QUEUE.md` |
| ③ 阶段推进 | 取队首 → 按 `bug-lifecycle.md §一` 逐阶段推进至 完成 / 关闭 / 挂起 → 取下一条 | 代码 + 前期文档 + 档内章节 |
| ④ 交付 | 改完即提交（英文 commit-msg）；按 `gate-scope.md` 只跑命中门禁；`MANIFEST.md` 登记 verify；证据落 `verify_shots/` | commit + 可复现脚本 |
| ⑤ 队列回写 | 更新 `QUEUE.md`，打印 `已推进 N / 挂起 M / 剩余 K` | 趋势数 |

**循环粒度**：一次循环处理一个队列项，**不是**一次会话只处理一个需求。
队列里还有可推进项时，禁止以「等确认」「待拍板」「需要你重启服务」为由结束回合（§三）。

**单一入口（2026-11-06 用户裁定：「完全无法确认，从哪开始，怎么开始，哪个 BUG」）**：
上表第 ③ 步「取队首」只认一个机器产物 —— `python scripts/check_bug_content.py --next`。
它从 git-bug 实读当前队首的**编号 / 实体 id / 站内链接 / 真实标题 / 当前阶段 /
下一步动作 / 验收命令**；`QUEUE.md` 第一屏「本轮唯一入口」是同一事实的静态镜像。
下方 200+ 行 READY 明细全部是同一句补写模板，**只是分诊明细，不是入口**。
任何会话不得从明细里另挑一项当起点，不得用「待拍板」「等确认」替换入口；
挂起项按 §三 出队但不改变入口的取数规则（A 类按编号升序）。
工作树脏时入口为 `TASK-WIP-001`，但 `--next` 同屏给出收尾后的具体 BUG 队首，
不会停在「先让工作树干净」这种没有 BUG 编号的回答上。

---

## 二、队列来源与排序（单一台账）

| 来源 | 取数方式 | 说明 |
|---|---|---|
| BUG 分诊 | `python scripts/check-bug-lifecycle.py --triage --write` → `docs/bugs/TRIAGE.md` 的 Z/D/A/U/O | 840 份存量档的缺项补写工单 |
| git-bug 未关闭 | `bash scripts/bug_list.sh open` | 无 md 档的新缺陷用 `TASK-NNN` 编号 |
| 需求 / 设计待办 | `docs/design/*.md` 中 `status: draft` 的任务表与 `### D<n>.` | 「待拍板/待办」诉求当场转 BUG 档承接（BUG-604） |
| **未提交半成品** | `git status --short` | 优先收尾，**防止半成品跨会话堆积** |
| 回退 / 复报 | 各档 `## 复报记录` | 先退认知再重进分析 |

**当前主线（用户 2026-11-06 裁定，优先于同档内编号升序）**

| 序 | 内容 | 判据 |
|---|---|---|
| 1 | **播放器优化** | 起播 / seek / 倍速 / 投递形态 / 播放期可观测性 |
| 2 | **「待转码 >1 分钟」** | 首播要等代理烤完才算可播、或状态灯长期停在「处理中」（★ BUG-979：`待优化` 档已删除 —— 有字节即已缓存，代理是否落盘不是状态） |
| 3 | 其余功能性缺陷 | 退回原有 P0–P4 分级 |
| 4 | **不涉及功能的项降级** | 规范治理、文档补写、编号治理、样式统一、措辞类 —— 排在所有功能项之后 |

降级 ≠ 不做：只在「有功能项可推进」时不插队；队列里没有功能项时才轮到第 4 档。
判定「是否涉及功能」用**用户可观察行为**：能不能播、能不能下、看到的状态是否真实。

**优先级（同档内按编号升序）**

| 级 | 内容 | 理由 |
|---|---|---|
| P0 | 破坏数据 / 阻塞用户使用 / 安全 | 挡住使用优先（`AGENTS.md §8`） |
| P1 | 未提交半成品（已编译通过但未收尾） | 先让工作树干净，否则后续每次 diff 都混着旧改动 |
| P2 | 与旧档冲突但**已确认冲突点**的项 | 确认后即可推进 |
| P3 | A 有效未修（197 条） | 主战场 |
| P4 | D 已修待确认 / Z 可作废 / U 状态不可读 / O 存量补写 | 挂起类与补写类 |

**依赖顺序（每项内部）**：前期文档依存 → 根因 → 方案（≥2 选项含「不做」）→ 确定 → 执行 → 验收。
缺前期文档时**先补文档再动代码**（`doc-first.md §3.1` T1–T5），补文档属前期工作不是中断。

---

## 三、不中断 = **挂起而非等待**（本规则的核心）

用户「中间可能需要我配合」的真实挡板有 4 类。旧行为是停下等回复，新行为是
**该项挂起、队列继续跑**：

| 挡板 | 旧行为 | 新行为（不中断） |
|---|---|---|
| 冲突待确认（`bug-lifecycle.md §二`） | 停下等回复 | 按 `AGENTS.md §8` 三段式提醒发出 → 该项标 `BLOCKED:CONFIRM` → **立即取下一条**。确认前**仍禁止**改旧档/关旧号/按新结论动代码 |
| dev/bin 验收确认（用户唯一动作，§一阶段机「关闭」） | 停下 | 当轮能回就标 `WAIT:USER`，备好可直接复制的命令；用户明示「异步确认」或当轮未回则转 `WAIT:ASYNC`（§七.6）→ 继续下一项。`fixed` 与 `closed` 不混 |
| **异步批量确认**（`WAIT:ASYNC`，2026-12-02 裁定） | 每条都等回复，队列被已修项淹没 | 平时**不跑会话、不按沉默关闭**；只在用户说「批量确认」时按编号 OK/NG，OK 才关、NG 退回。工具 `scripts/bug_async_confirm.py` |
| **bin 更新时用户正在用**（`dev-efficiency.md §二`） | 停下，或直接覆盖 / 停 orig-tg | 只读 `bin-update.py probe` → §8 三段式提醒 → `prepare` 落同目录 `<exe>.pending` → 标 `WAIT:USER:REPLACE` → **立即取下一条**；同意走 `apply`/`watch`，取消走 `cancel` 标 `CANCELLED`。任一路径**不杀进程、不重启、不改代码** |
| 常驻服务 start/stop/restart（用户 2026-11-05 裁定） | 停下 | 同上；AI 只做只读探查（netstat / Get-CimInstance / GraphQL query），**不代跑、不查杀** |
| push 批准（未批准禁 push） | 停下 | 本地提交照做，`push` 挂 `WAIT:USER` |

**硬约束**

1. **挂起项不得静默丢弃**：必须留在 `QUEUE.md`，且 `BLOCKED:` / `WAIT:` 行自带
   `因果:` `处置:` `请求:` 三段（缺一段 `check-flow.py --check` FAIL）。
2. **汇报是续跑点，不是终止符**：一次交付的四段式汇报末尾按 §8 列 ≤3 条待拍板；
   用户回复任意一条即**自动恢复该项**，不需要再说一次「开始」。
3. **禁止空转**：队列还有 `READY` 项时结束回合 = 流程失效；每次回写必须打印剩余数，
   趋势不降即判失效（`bug-lifecycle.md §五` 终止条件同款）。
4. **挂起 ≠ 完成**：挂起项不得标 `fixed` / `closed`，不得计入「已推进 N」。
   `CANCELLED` 是显式终点（用户选了「取消」），同样不得标 `fixed`，但允许出队。
   `WAIT:ASYNC` 同样可出队，但**只有用户在批量会话按编号 OK 才转 closed**；没有触发词时
   AI 不得主动跑会话，沉默不是 OK。

---

## 四、与既有规则的冲突（先提醒，不静默覆盖）

按 `bug-lifecycle.md §二`，以下冲突**已检出并提醒**。C1 经用户 2026-11-06 效率裁定
已定案（不再挂起）；其余沿用既有权威档的最小口径，不改旧档一个字。

| # | 冲突 | 处置（当前生效口径） |
|---|---|---|
| C1 | `docs/README.md §七`「不配门禁脚本、不加 CI job、双向一致性不做强制校验」**vs** `doc-first.md §4` C3 判 FAIL + 新增 CI job | **已定案（2026-11-06 效率裁定，`PENDING-001` 撤销，不再是待拍板）**：CI 是远程发布闸，只在 push/PR 跑，**不进本地流程**；CI 侧 `docs` job 保留，本地侧 C3 维持宽松（只校验机器块、缺块 SKIP），`README §七` 原文一字不动。用户未强制禁止任一做法 ⇒ 目的（效率）已定、结论唯一，不抛 A/B。详见 `dev-efficiency.md §一` |
| C2 | `doc-first.md §5` 必读集第 3/4 份 = `doc-first.md` / `decision-spec.md` **vs** `docs/README.md §一` 第 3/4 份 = `decision-spec.md` / `bug-registry.md` | 以 `docs/README.md §一` 为准（它是文档地图唯一真源），`AGENTS.md §0` 按它写，C4 逐行校验两处一致 |
| C3 | `AGENTS.md §3`「fixed/closed 须用户按编号确认」**vs**「不中断」 | **不是冲突**：确认是挂起项，不阻塞后续。AI 仍不得自推 `closed` |
| C4 | `bug-lifecycle.md §二`「确认前不动代码」**vs**「不中断」 | **不是冲突**：不动的是**该项**的代码，队列其余项照跑 |

---

## 五、机器判据

```
python scripts/check-flow.py --sync        # 生成 docs/bugs/QUEUE.md（不入库，第一屏含唯一入口）
python scripts/check-flow.py --check       # 校验：编号真实 / 禁空引用 / 挂起三段 / 待拍板 ≤3
python scripts/check-flow.py --self-test   # 反向证伪：4 反例各自必败 + 1 正例零报错
python scripts/check_bug_content.py --next  # §一 单一入口：当前队首的实体 / 链接 / 真实标题
python scripts/check_bug_content.py --audit # 域冲突 / 指针正文 / 新增编号违规，证据落 verify_shots/
python scripts/check_bug_content.py --self-test  # 19/19 反向证伪
python scripts/check-docs.py               # C1/C3/C4/C5/C6 全量
python scripts/check-docs.py --base origin/main   # C2（CI 用；本地不跑 CI）
python scripts/verify_doc_first.py         # V1–V8 反向证伪
python scripts/bin-update.py probe         # dev/bin 占用只读探测（处理前提醒依据）
python scripts/bin-update.py self-test     # 10/10 反向证伪
python scripts/dev-sandbox.py self-test    #  9/9 反向证伪
python scripts/dev-sandbox.py check        # 并行实例台账一致
```

**CI 边界**：上表除 `--base origin/main` 一行属远程发布闸外，其余均为本地判据；
本地流程不因 CI 挂起（`dev-efficiency.md §一`）。

**接入**：`AGENTS.md §7` 门禁表新增「文档可继承」「连续队列」两行；
CI 新增 job `Docs · inheritance + doc-first gate`（`check-docs.py --base origin/main` + `verify_doc_first.py`），
与既有 3 个 job 并列，不改其行为。钩子恒不生效（BUG-158 / E11），**强制力来自 CI 与 pre-push**。

---

## 六、终止条件（可验收）

允许停下汇报，当且仅当队列所有项 ∈
`{closed, WAIT:USER, WAIT:USER:REPLACE, WAIT:ASYNC, BLOCKED:CONFIRM, CANCELLED}` 或队列为空。
`WAIT:ASYNC` 是异步确认挂起态，计入「已挂起」但不计入「已关闭」；
汇报里必须给出异步队列条数与下次会话触发词（「批量确认」）。
汇报前必须打印：`READY=0 / WAIT=n / BLOCKED=m / 累计推进 k / 剩余 r`；
连续两轮 `r` 不下降 = 流程失效，须回头查是不是把「挂起」当成了「完成」。

**存量清零口径**沿用 `bug-lifecycle.md §五`：355 条待处理每条落在
{已关闭（验收签收 + `## 验收证据`） / 已作废（理由） / 有效待修（根因 + 前期文档参照 + 方案 + 排期）}，
孤儿档 = 0、缺文档依存 = 0。
