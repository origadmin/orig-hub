# AGENTS.md — Orig Hub 协作约定

本文件定义 AI 智能体与协作者在本仓库工作的统一规则，对标 `orig-cms-ee` 的治理范式。

> **标准三件套（强制，2026-10-23 起）**：开发 [`docs/standards/dev.md`](docs/standards/dev.md) ·
> 样式 [`docs/standards/style.md`](docs/standards/style.md) ·
> 模块 [`docs/standards/module.md`](docs/standards/module.md)。
> 三者是本文档 §5–§8 的可执行展开；**冲突以本文档为准**。新增控件/端点/模块前先读对应一份。
>
> **界面层级与浮层（强制，2026-11-02 起）**：页面标题区四件套 / 节头空间预算 / 行级动作预算
> [`docs/standards/page-structure-standard.md`](docs/standards/page-structure-standard.md) ·
> 浮层关闭契约（**禁止点击框外关闭**）[`docs/standards/dialog.md`](docs/standards/dialog.md) ·
> 区域术语 [`docs/standards/ui-regions.md`](docs/standards/ui-regions.md) ·
> 改动流程 [`docs/standards/ui-change-protocol.md`](docs/standards/ui-change-protocol.md)。
> 门禁：`python scripts/verify_dialog_dismiss.py`（遮罩关闭）必须为 0 ERROR。

> **文档入口（导航根，2026-11-09 接入，同日补检索维度）**：所有设计/标准/缺陷文档的统一入口是
> [`docs/README.md`](docs/README.md)；设计文档分类清单与功能导航见
> [`docs/design/INDEX.md`](docs/design/INDEX.md)。
> **查一个功能怎么实现**（例：下载的设计与实现逻辑）→ `INDEX.md §0` → 该域
> [`specs/feature-<域>.md`](docs/design/specs/feature-download.md) 的 §0 一屏速查表，
> 按「入口 → 按钮 → 展示 → 组件 → 后端 → 接口 → 频率 → 字段」逐章下钻；
> 四桶（`architecture / decisions / prd / specs`）只是**归档维度**（文件放哪），**不是检索入口**。
> **格式 / 协议类规格**单独放 `docs/standards/` 横向标准，功能设计书只链过去、不复制字节表。
> **`.ohc` 核心裁定**（2026-11-09 用户确认）：核心是**剧集合并播放 / 单集播放这个实现点**；
> 原本靠 ffmpeg 是因为不同视频、不同格式无法作为一个整体播放；`.ohc` 要干掉 **ffmpeg 中间转码层**
> 的资源占用，并把多个散列文件统一管理成**单文件、直接支持多集播放**。见
> [`docs/design/decisions/ohc-core-ruling-2026-11-09.md`](docs/design/decisions/ohc-core-ruling-2026-11-09.md)。
> 上一轮 [`ohc-carrier-redesign-2026-11-09.md`](docs/design/decisions/ohc-carrier-redesign-2026-11-09.md)
> 的「浏览器默认支持 = MP4/WebM 严格字面 / 禁 MSE-HLS」取证与推论**已整体撤回**（`superseded`），
> 其 §8 任务表与 §12 三项待拍板一并作废。**播放投递方案已由两轮实测定案**：
> [`docs/design/decisions/playback-delivery-choice-2026-11-09.md`](docs/design/decisions/playback-delivery-choice-2026-11-09.md)
> —— 选 **A′：`.ohc` 虚拟索引**（manifest 指向已有集文件 + 字节偏移，**不复制字节**）+ 按集 Range 直投 +
> 原生 `<video src>` + `ended` 连播；四条强制约束：每集片段可随机定位、逐集实际探测视频/音频可解性并给不可解集降级、
> 不建物理字节副本、`error` 兜底跳过。备选 B 为同一索引派生 fMP4 分片视图（MSE / m3u8 连续时间轴，须预先
> `endOfStream()`）；`/stream` live 转码淘汰。第二轮补测：物理拼接多占 100% 磁盘、虚拟索引仅 +0.0093%；
> 异 codec 切换 ≈40 ms 且不随 codec 种类增长；MPEG-4 Part 2 / MPEG-2 / ProRes / FFV1 两内核不可解、
> AC3/EAC3 跨内核分歧、DTS 静默失败 ⇒ `canPlayType` 与扩展名白名单不得作准入判据。
> **`.ohc` 实质规格（格式定义 + 读取方式 + 格式）已落成 [`docs/standards/ohc-format.md`](docs/standards/ohc-format.md)
> （`status: decided`），[`docs/design/specs/feature-ohc.md`](docs/design/specs/feature-ohc.md) 为检索主线；改代码前先对齐 `ohc-format.md`。**

> **「文档该写哪些」**（14 章矩阵 + 四类文档写作标准 + 功能设计书模板）见
> [`docs/standards/design-doc-standard.md`](docs/standards/design-doc-standard.md)。
> **新增 / 改动任何功能或模块前，先查对应功能设计书与 `specs/` 规格；缺则依
> `design-doc-standard.md` 补功能设计书、依 [`module-spec.md`](docs/standards/module-spec.md)
> 补模块规格，再动手写代码**（用户裁定：每行代码都要有标准可查、代码必须完全遵守）。

## 0. 开工前必读（5 份，按序）与连续处理循环（2026-11-06 用户裁定）

开工前必读（与 `docs/README.md` §一 逐行一致；门禁 C4 校验两处不漂移）：
1. `AGENTS.md`
2. `docs/README.md`
3. `docs/rules/decision-spec.md`
4. `docs/rules/bug-registry.md`
5. `docs/bugs/README.md`

**「开始」即启动连续处理循环**：触发词 `开始` / `继续` / `全做` / `开工` 一律直接按队列干活，
**不再询问**「先做哪个 / 是否授权」。队列台账 `docs/bugs/QUEUE.md` 由
`python scripts/check-flow.py --sync` 生成（`§6.2` 本地生成物，不入库）。
**等确认、等 `bin/` 验收、等常驻服务重启、等 push 批准都不许中断回合**：
该项挂 `BLOCKED:CONFIRM` / `WAIT:USER`，队列立即取下一条；只在 `READY=0` 时停下汇报，
汇报是续跑点，用户回一条即自动恢复该项。规格 `docs/rules/continuous-flow.md`。
**`WAIT:ASYNC` 是异步确认挂起态**（2026-12-02 裁定）：平时不跑会话、不按沉默关闭，
只在用户说「批量确认」时按编号 OK/NG 收口；规则 `docs/rules/bug-registry.md §七.6`，
工具 `scripts/bug_async_confirm.py`。

**唯一入口（2026-11-06 用户裁定：「完全无法确认，从哪开始，怎么开始，哪个 BUG」）**：
`开始` 后「取队首」只认 `python scripts/check_bug_content.py --next` —— 它实读 git-bug，
打印当前队首的**编号 / 实体 id / 站内链接 / 真实标题 / 当前阶段 / 真实缺项 / 下一步 / 验收命令**；
`QUEUE.md` 第一屏「本轮唯一入口」是同一事实的静态镜像。下方 200+ 行 READY 明细是同一句
模板的分诊清单，**不是入口**，不得从中另挑起点、不得用「待拍板 / 等确认」替换入口。
工作树脏时入口为 `TASK-WIP-001`，但同屏给出收尾后的具体 BUG 队首。
规格 `docs/rules/continuous-flow.md §一`，机器判据 `scripts/check_bug_content.py`。

**三条效率边界（2026-11-06 用户裁定，规格 `docs/rules/dev-efficiency.md`）**：
- **CI 是远程发布闸**，只在 push/PR 跑。本地开发**不跑 CI、不引用 CI、不因 CI 挂起队列项**；
  本地门禁唯一判据是 `gate-scope.md §1` 变更范围对照表。用户未强制禁止的规范差异
  **不得升级成待拍板**，按效率优先自行定案并留痕。
- **dev/bin 更新先提醒**：任何写 `bin/*.exe` 之前先 `python scripts/bin-update.py probe`
  （只读占用探测），按 §8 三段式提醒「你可能正在用 bin」；同意走 `prepare → apply/watch`、
  取消走 `cancel`，两条路径不同且**都不杀进程、不重启、不改代码**。该项挂
  `WAIT:USER:REPLACE` 或 `CANCELLED`，队列立即取下一条（`dev-efficiency.md §二`）。
- **多对话并行**：每个对话开工第一条命令 `python scripts/dev-sandbox.py create bug-<编号>`，
  在自己的 worktree + 独立数据根/端口/运行态工作；**主栈（用户的 dev/bin）永不被创建、
  删除或重启**，GUI 验收统一回主栈（`dev-efficiency.md §三`）。

## 1. 仓库结构（双舱）

| 舱 | 路径 | 说明 |
|---|---|---|
| 下载内核 | `download-engine/` | Rust Cargo workspace，crate：`orig-core`(引擎)、`orig-net`、`orig-protocol-{http,virtual}`、`orig-daemon`(REST/SSE 守护进程) |
| 桌面壳 | `tauri-shell/` | Tauri v2 壳，`src-tauri/`(Rust) + `src/`(React 前端) |

> 不在仓库保留 Wails/Go 残留（`ui/`、`go.work*` 已清理）。内核通过 sidecar 模式被 Tauri 壳调用，**非 cgo FFI**。
>
> **引擎是常驻进程（2026-11-02，BUG-671）**：壳用 `std::process::Command` +
> `DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB` 独立拉起 `orig-daemon`，**不再**走
> `tauri-plugin-shell` 的 sidecar（那个插件在 `RunEvent::Exit` 会杀掉自己登记的子进程，
> 常驻做不到）。壳只 attach：`DaemonState.pid` 记住自己拉起的那一份，退出不杀。
> 于是「换一份引擎」不再随「重开 APP」发生 —— 唯一出口是 `restart_daemon` 命令
> （设置 → 关于 → 引擎 → 重启引擎）。判「跑的是不是磁盘上那一版」用两条独立判据：
> `/health.build` vs 壳自己的 `ORIG_BUILD_COMMIT`、`/health.startedAt` vs `orig-daemon.exe`
> 的 mtime（后者与 git 无关，未提交的本地重编译也能抓到）。
>
> **APP 存活期保活（2026-11-16，BUG-1037，用户裁定「保活是 APP 的基础」）**：壳内
> `spawn_daemon_watchdog` 每 5s 探活，连续 3 次不可达（≈15s）走 `ensure_daemon` 自动恢复，
> 写 trace + emit `daemon-watchdog-recovered` 提示；显式 stop/restart 暂停 30s（不与用户意图对着干）。
> 仍守单主人纪律：不恢复外部计划任务看门狗（BUG-663）。规格见 `docs/design/specs/daemon-keepalive.md`。

## 2. 提交约定（强制）

格式：`<type>(<scope>): <subject>`

- **语言（强制）：提交信息（subject 与 body）一律英文，禁止中文。** 继承自 EE（orig-cms-ee）的核心规约，优先级高于本文件的格式示例。
- **行尾（强制）：提交信息必须 LF，禁止 CR（`\r`）。** git 按字节哈希提交对象，message 中的 CR 会改变对象哈希并连带改变所有后代提交哈希；LF 才是通用行尾。
- type：`feat` / `fix` / `refactor` / `docs` / `chore` / `test` / `style`
- scope：`engine`（内核）/ `shell`（Tauri 壳+前端）/ `docs` / `build`
- 示例：`feat(engine): support Content-Disposition filename sniffing`
- 门禁：`.git/hooks/commit-msg` 会拒绝任何**含中文**或**含 CR** 的提交信息；AGENTS.md 已规定禁止 `--no-verify` 跳过（除非显式授权）。

要求：

- **★★★ 变更后必须当轮提交（2026-11-25 用户裁定「这是基础流程，怎么会有未提交的？」）**：任何源码 / 文档 / 验收脚本改动，完成当轮即 commit；`git status --short` 不得跨会话残留已改文件。**禁止 AI 自设「跨任务保护 / 不误伤前序半成品」作为不提交理由** —— 发现工作树有前序未提交改动，正确动作是先验其完整性（编译 / 门禁 / 单测）再提交，而不是留着并写进汇报「未动」。确有未完成改动必须当轮说明具体失败判据并停下修复，不得以「不属本批」为由滚到下一会话。此条优先于「只提交本轮文件」的历史做法。
- 二进制（sidecar `*.exe`、`target/`、`dist/`、`node_modules/`、`/bin`、`/data`）**绝不入库**（已由根 `.gitignore` 覆盖）。
- **提交要快（2026-10-26 用户裁定）**：提交期只跑毫秒级目录污染检查，**不在提交时跑 `check-bugs` / `check-decisions`，也不跑构建**。登记/决策门禁与构建属「编码完成、推送/交付前」的闸门，由 `pre-push` 与 CI 执行；本地提交不应被内容门禁或构建拖慢。
- 交付/推送前确保 `cargo build`（engine）与 `npm run build`（shell 前端）通过。
- **交付定义（BUG-589，2026-10-30 用户裁定「改了相当于没改」）**：改动的交付以 `bin/` 产物更新为准，**不以 5180 dev 页生效为准**（壳是编译期内嵌 `dist` 的，dev 页生效 ≠ 用户应用生效）。前端/引擎改动交付必经 `scripts/deliver.sh`（重打壳/重建引擎 → 落 `bin/`）；任何「已交付」汇报前 `scripts/check-delivery.py` 必须 PASS —— FAIL 即改动未送达，禁止汇报完成。
- 不 `--no-verify` 跳过钩子，除非显式授权。

## 3. 缺陷追踪

- 每个缺陷一个文件：`docs/bugs/BUG-XXX.md`，编号自增。
- 状态机：`open` → `in_progress` → `fixed` / `wontfix` → `closed`。
- **git-bug 为缺陷管理唯一事实来源（2026-11-04 起，所有 AI 必须遵守）**：见 §3.1。
- **登记规格（标准档／轻量档）、索引行规格、门禁行为、建档要点**：
  见 `docs/rules/bug-registry.md`。索引表本身在 `docs/bugs/README.md`。
- **生命周期（2026-11-06 用户裁定，同日 6 条纠正修订）**：`status`（git-bug 权威）回答「修没修完」，
  `stage` 回答「凭什么这么修」＝记录→分析→讨论→方案评审→确定→执行→完成→关闭（旁路 回退→分析、作废）。
  **阶段一律由 AI 推进；用户只对 `bin/` 双击验收确认（2026-12-03 用户裁定）**：用户原话
  「dev 是你测试负责的任务，bin 才是我验收的，编译都是你负责。这是任务职责不允许越权，我不编译。」
  ⇒ **dev 栈启动、编译、真栈 CDP/截图验证、`deliver.sh` 出 bin 全是 AI 的活**；把「起 dev / 编译 / 看 5180」
  写成用户职责属越权。阶段记在 git-bug `stage:*` 标签 + 迁移评论，
  **不在 md 新增字段**（`check-bugs.py` 的 `NOW_FIELD_NAMES` 不认的字段会静默失效）。
  产物与退出通道复用既有标准（`bug-registry.md §一`、`acceptance-flow.md §4`、§3 状态机 `wontfix/closed`），不自造。
  规格 `docs/rules/bug-lifecycle.md`，门禁 `scripts/check-bug-lifecycle.py`。
  两条铁律（**均属前期文档层，不涉及代码**）：**所改必有所依** ＝ 动工前依式样/设计/架构/原型/流程等
  前期文档，缺的先补文档；**新 BUG 必有参照** ＝ `## 关联` 指向真实存在的前期文档
  （查重是并列的防重复登记纪律，不是「参照」）。
  **冲突**：新诉求优先进入**讨论**；须先按 §8 三段式提醒与旧档冲突、与用户确认冲突点、再讨论方案，
  **不得自行判定后直接改**（`bug-lifecycle.md §二`）。**但提醒不得中断回合**：该项挂
  `BLOCKED:CONFIRM` 后队列立即取下一条（`continuous-flow.md §三`），确认前只冻结这一项的代码与旧档。
- **`fixed` ≠ 完事（2026-10-31 用户裁定）**：`fixed` 只表示「我方认为修好了」，
  必须由用户**按编号逐条确认**才允许 `closed`。三条硬约束（门禁第 10 条强制）：
  ① 生效日后的 `fixed` 档必须有 `- 用户确认:`（默认 `pending`）；
  ② `closed` 必须有确认日期；③ 判 `NG` 必须退回 `open` 并追加复报记录。
  操作面：`python scripts/bug-confirm.py`（`list` / `--write` / `ok N` / `ng N "原因"`），
  **不手改状态**。规格见 `docs/rules/bug-registry.md` §七。
  （**仅**对没有 md 档的新缺陷改走 git-bug 正文/评论 + mutation 确认。）
- **每轮交付必须附「待确认清单」**（编号 + 现象一句话 + 处置一句话），
  用户按编号回 OK / NG；清单文件由 `bug-confirm.py --write` 生成到 `docs/bugs/CONFIRM.md`。

### 3.1 git-bug 为缺陷管理工具（2026-11-04 起，所有 AI 必须遵守）

- **git-bug 是缺陷管理的唯一事实来源（source of truth）**：缺陷的**状态（open/closed）、负责人、讨论、标签**以 git-bug 为准，不再以 `docs/bugs/BUG-*.md` 的 `- 状态:` 或 `docs/bugs/README.md` 索引为权威。AI 会话内任何「这个 BUG 什么状态」都必须查 git-bug（经 webui 或下方可靠方式），不得只翻 markdown 猜测。
- **二进制**：`/d/workspace/gopath/bin/git-bug.exe`（v0.12.0 官方 release，自带 web UI，go1.27.3；2026-11-15 由 v0.11.0 升级）。命令形如 `git-bug bug <sub>`。
- **★★★ git-bug 正文必须自包含实际内容（2026-11-05 用户裁定，最高优先级；禁止再犯）**：
  每条 git-bug issue 的建号评论/正文**必须**直接携带实际工程内容（现象/根因/判据/证据/排期），
  **禁止只写「详见 docs/bugs/BUG-NNN.md」这类纯指向** —— web UI 上打不开仓内路径，
  指向等于无内容（2026-11-04 批量迁移只写了 3 行指向 ⇒ 809 条全部空壳，即为反面教材）。
  `详见` 一类路径行只能作为正文**末尾的补充参考**，不得作为内容载体。执行方式：
  - **改哪条填哪条**：任何一条 BUG 的 markdown 有实质变更（建号/状态/判据/证据），同一轮必须
    把内容同步进 git-bug（建号评论用 `bugEditComment` 全文回填，或 `bugAddComment` 追加依据）；
  - 存量回填：`python scripts/bug_fill_content.py [--only N,NN | --all]`
    （把 markdown 全文写入建号评论，已验证 BUG-716/810 试点）；**git-bug 内容仍空的条目继续用它补齐**；
  - `docs/bugs/BUG-XXX.md` 仍是**仓内跨机器可核验的工程档案**（门禁/提交/图片脱敏都靠它），
    与 git-bug 正文互为同步目标，**两者都必须有实际内容**，且必须互链：markdown 顶部写
    `> git-bug 追踪: <id>`（裸 id，见下）。
- **★★★ 存量继续维护、新增全走 git-bug（2026-11-05 用户最终裁定，最高优先级；同日「md 没废弃」与「md 冻结停用」两次判断均作废）**：
  **已创建的 840 份 md 档必须继续维护**（状态／对策／验收证据／复报记录／索引行照旧同步）——
  git-bug 侧大量实体内容全空、管理与数据不到位，存量档是这些缺陷目前唯一完整的可核内容源，
  停维护等于把现有缺陷的管理能力一起废掉。
  **新缺陷一律只在 git-bug 建自包含实体**：不新建 `BUG-NNN.md`、不追加 `README.md` 索引行、
  不补追踪行；可读编号 `BUG-NNN` 只作 git-bug 标题前缀／提交引用，不对应任何 md 文件。
  「旧的逐渐关闭」＝旧档随缺陷关闭自然退出，不删除、不批量改写、不停止维护。
- **★★★ 对策完成必须回填对策内容（2026-11-05 用户裁定，最高优先级；防止一头雾水）**：任一条 BUG 的「对策 / 修复 / 处置」落地后，**必须**把 git-bug 正文与 `docs/bugs/BUG-NNN.md` 的「对策 / 验收」段落同步更新为**实际做了什么 + 可核验证据**（提交 hash / 单测名 / 行为变化原文），**不得停在「已修」「已处理」「fixed」这类空话**。读者（含未来的你）打开 issue 应一眼看懂根因与处置，不得靠翻代码反推——否则就是「一头雾水」的反面教材。
  - 它与上两条（自包含、改哪条填哪条）是同一纪律的「完成动作」：状态变 `fixed`/`closed` 的同时，对策段**必须已经填实**；状态变更同步 git-bug 照旧执行。（无 md 档的新缺陷只更新 git-bug 正文。）
- **⚠️ 追踪行 `<id>` 禁止加反引号（pre-push 会挂）**：`check-bugs.py` 的 `HASH_RE` 只匹配**反引号包裹**的 7–40 位 hex，会把 `` `8141a6e` `` 误判成「本仓库不存在的提交」而让 pre-push 失败（2026-11-04 实测 BUG-801 因此被拦两次）。正确写法（裸 id，无反引号）：`> git-bug 追踪: 8141a6e — 实时状态以 git-bug 为准…`。同理 `scripts/外部仓路径` 这类外部仓引用不要写成连续的 `scripts/pack.mjs`，否则 `PATH_RE` 会当成缺失的入库路径报错——改为 `pack.mjs（外部插件仓内 \`scripts/\` 目录）` 这类写法。
- **状态双向一致（markdown 的 `- 状态:` 是 git-bug 的镜像）**：改状态时必须**先改 git-bug、再同步 markdown 的 `- 状态:`**（以保持 `check-bugs.py` 门禁通过）；markdown 不得单独改状态，冲突以 git-bug 为准。该同步只针对**存量档**：新缺陷没有 md 档属正常，门禁不得报错、不得要求补档。
- **★★★ 写操作优先走 webui GraphQL（2026-11-05 修正 2026-11-04 的错误结论）**：
  「809 条规模下 CLI 损坏、只能 GraphQL」**是误判**，实测根因有二：
  ① 命令用错（`bug ls "*"` 把 `*` 当查询词；正确过滤写法如 `git-bug bug ls "status:open"`、
  `git-bug bug -f id` 列全量 id——在隔离副本删索引重建后**实测列全 809 / open 180**，
  CLI 本身能处理 809 条，无规模损坏）；
  ② **死锁**：CLI 被 timeout 强杀/异常退出时会在 `.git/modules/orig-hub/git-bug/lock`
  留下写着**已死亡 PID** 的锁文件，之后所有 CLI 命令永久卡在等锁。清锁流程：
  读 lock 里的 PID → `tasklist` 确认该进程**已死** → `rm` 锁文件（持有者活着不许删）。
  ③ **⚠️ 禁止 `kill -9` / 强杀 git-bug 本体（2026-11-15 实测教训，最高优先级）**：
  git-bug 是 go-git 进程，本仓有 **1000+** 缺陷实体，列/建操作**本就慢**（不是卡死，是
  go-git 在 Windows 上慢加载，只读 `bug ls` 也可能耗数十秒~数分钟）。若误判成「挂了」而
  `kill -9` 杀掉父 shell，**`git-bug.exe` 真身不会死**（成了孤儿），它仍独占 `refs/bugs`
  的锁；之后每次 `git-bug bug *` 都卡在等这把锁 ⇒ 表象就是 RC=124 永久 hang。
  **根因在 AI 误杀留孤儿，不在工具**（曾两度甩锅「git-bug 沙箱坏了」均错）。处置铁律：
  - 任何 git-bug 操作**给足时间**，绝不因「慢」而 `kill -9`；慢 ≠ 死。
  - 若真需终止，用 `taskkill /PID <git-bug.exe 真身> /F` **精准杀真身**，绝不杀父 shell。
  - 发现 hang，先 `tasklist | findstr git-bug` 看是否有残留真身；有则精准杀净再干净重跑，
    **不要反复强杀叠加孤儿**（曾有一个病态到 211 线程 / 1484 句柄的孤儿持锁，把全仓调用堵死）。
  - **本条覆盖所有长耗时工具进程**（cargo/tauri build、vite、`git bug` 等）：同理不得
    `kill -9` 父 shell 留孤儿；超时只 `timeout` 包裹，终止务必打到真身 PID。
  正因「每次 CLI 写失败/被杀都会重新留死锁」，**写操作（关单/评论/建号/改状态）仍统一走
  webui GraphQL mutation**（不产生锁残留、可重试）：
  - 关闭并留依据：`bugAddCommentAndClose(input:{prefix:"<7位 id>", message:"<英文依据>", clientMutationId:"orighub-close-sync-NNN"})`，返回 `bug.status=CLOSED` 才算成功；
  - 只关闭 `bugStatusClose`、重开 `bugStatusOpen`、只评论 `bugAddComment`、
    回填正文 `bugEditComment`（入参 `targetPrefix`=评论 id，可用前 7 位）、建号 `bugCreate`；
  - 端口以 webui 启动日志／`netstat -ano | grep LISTENING` 为准；HTTP 请求必须绕过本机代理
    （`curl --noproxy '*'` 或 Python `ProxyHandler({})`）；
  - mutation 返回字段以 `__type` 探查为准（如 `bugEditComment` 的 payload 是
    `{clientMutationId bug{status} operation{id date}}`，**没有** `success`——乱写返回字段
    会得到 422）。
- **★★★ 状态更新是强制动作（用户要求）**：任何状态变更都必须在 git-bug 落账，不得只在 markdown 改字。**一律按上文的 webui GraphQL mutation 执行**（本仓 809 条规模下 CLI 写操作会挂起）：
  - 用户确认 OK 后 → `bugAddCommentAndClose`（带确认依据）或 `bugStatusClose`；
  - 重开 → `bugStatusOpen`；
  - 进展/回馈 → `bugAddComment`；
  - 新建 → `bugCreate`（正文自包含）；**新缺陷不建 md、不写追踪行**，存量档既有追踪行继续维护。
  - 下方 CLI 形式**仅作语义对照，不要在本仓直接调用**：`git-bug bug status close|open <id>`、`git-bug bug comment new <id> -m "..." --non-interactive`（`git-bug bug comment <id>` 是**列出**评论，必须带 `new`）、`git-bug bug new -t "BUG-NNN <标题>" -m "..."`。⚠️ `git-bug bug close <id>` 会被解析成查询而非动作；`close` 不带 `-m`（否则报 `no "=" in key=value`）。
- **★★★ 关闭只能靠「已承接」硬证据，不能靠自动推断（2026-11-04 实测）**：用提交标题 / 结案措辞 / 他档承接做「已过期」自动判定会语义误报（BUG-805 只是承接设计、不是修完）。可关的只有两类：① 用户**按编号确认 OK**；② markdown 已终态且 `## 验收证据` 非空、git-bug 却仍 OPEN 的**迁移遗留对齐**（逐条独立 mutation + 独立依据评论）。档内出现 `保持 open / 未落地 / 待用户 / 未做 / 暂缺 / 修复方向 / 验收要点（草案）` 即「自证未完」，一律不许关。
- **★★★ 排期跨日过期只能补显式延期**：`check-bugs.py` 规则 9 以 `date.today()` 判过期，会话跨过午夜会让成批 `- 排期:` 变红。只能补 `- 延期至: YYYY-MM-DD（理由：...）`，**不得用关闭、伪造验收或改状态规避**。（存量档照此维护；无 md 档的新缺陷排期写 git-bug 正文，不受该门禁约束。）
- **枚举 / 读缺陷（2026-11-05 修正：CLI 未损坏，坑在索引与锁）**：「CLI 列举只返回约 10 条、是 CLI bug」**是误判**——根因是本地索引残留半成品（首次 Building cache 被强杀/identity 缺失中断）或 `git-bug/lock` 死锁。隔离副本（fetch `refs/bugs/*` + `refs/identities/*`）删除 `.git/git-bug/indexes` 重建后，`git-bug bug -f id` 列全 809、`ls "status:open"` 180、`bug show` 正常。原仓库若再挂起：先查 `git-bug/lock` 死 PID 并清理，必要时停写方（webui）后重建索引。**可靠方式**：
  1. **网页（推荐浏览）**：`git-bug webui --port <自选端口>`，**必须访问启动日志里实际打印的那个端口**；先 `netstat -ano | grep <端口>` 确认为 `LISTENING` 才是活实例（2026-11-04 曾误访问无人监听的 `12333`，误判成「web UI 打不开 / graphql 无返回」，实际活实例在 `39123`）。GraphQL 分页（`allBugs(first:100, after:endCursor)`）可看全部 + 单条详情；
  2. **CLI/自动化枚举**：`git for-each-ref refs/bugs`（全量 id）+ 解析 `docs/bugs/BUG-*.md`（存量档仍持续维护，内容最全）；辅助脚本 `bash scripts/bug_list.sh [all|open|closed|refs|missing]`（已入库、跨机器可用）；CLI 直查用**正确语法**：`git-bug bug -f id`（全量）、`git-bug bug ls "status:open"`（不要把 `*` 当查询词）。**状态权威仍以 git-bug 为准**；新缺陷只存在于 git-bug，枚举时以 GraphQL 分页补齐。
- **会话开始重载上下文**：`bash scripts/bug_list.sh open` 看未关闭清单，或 webui 浏览；不要再用 `git-bug bug ls "*"`（命令语义错误）。
- **身份**：必须用真实 git 身份 `godcong <jumbycc@163.com>`（id `8853869`），曾误建假身份被驳回。无身份报 "No identity is set"。
- **新建流程（新缺陷）**：① 先查重（git-bug query，**不新开号**）；② `bugCreate` mutation 带**自包含正文**取 humanId；③ 可读编号 `BUG-NNN` 只作为 git-bug 标题前缀（沟通别名），**不写 `docs/bugs/BUG-NNN.md`、不改 `README.md` 索引**；④ 回复回执「现象 → humanId / BUG-NNN」。
  **已创建的存量档不受本条约束，照常维护**（见 §3.1 裁定）。
- **`fixed`/`closed` 仍需用户按编号确认**（沿用 §3 既有裁定与 `bug-confirm.py`），与 git-bug 状态不冲突：用户确认 OK 后走 `bugAddCommentAndClose` / `bugStatusClose`。
- **缺陷图片 / 截图证据的处理**：见 §3.2（仓内 `.bugs/` 本地脱敏目录）。

### 3.2 缺陷图片与脱敏（2026-11-04 用户裁定；所有 AI 必须遵守）

- **图片根恒为仓内 `.bugs/BUG-NNN/`**（如 `.bugs/BUG-801/shot-01.png`）。整个 `.bugs/` 已写入 `.gitignore`，**永不 `git add`、永不进 GitHub**——这是「脱敏」的第一重保障；git-bug 本身也是本地管理（`refs/bugs/*` 默认不随 `git push` 出门），两者一致。
- **★★ 图片必须当场转成文字详情（2026-11-16 BUG-873 死BUG根因裁定，所有 AI 必须遵守）**：git-bug 实体里图片只是 `[imageN]` 占位符，无字节、无附件；消息原文一旦跨会话丢失就**永久不可追溯**。因此看到用户发图，**必须在建号/追加时当场把图里内容逐项转成文字写进 `## 现象`**：①圈中或指向的具体控件名（如「搜索框输入区」「排序下拉」「收藏按钮」）；②控件上的可见文字/数值；③异常状态（无反应/报错文案/错位/缺失）；④关联的历史编号（用户说「提过BUG/严重」必须追问出编号，追问不到就写明「编号未提供」）。**只写「见图 / 见截图 / [imageN] / 存在某缺陷」而不转述 = 现象描述缺失 = 建档失败**。截图本体仍按本节存 `.bugs/` + 实体写路径锚点，文字为主、图片为辅，二者缺一不可。
- **现象描述缺失即死BUG，禁止接收入队**：`## 现象` 只有占位/笼统指涉（「严重」「提过BUG」「某控件」「待定位」）而无具体控件+状态+编号的条目无法追溯、无法解析、无前因无后续。发现此类**存量**条目必须当场回填可恢复信息并标注哪些永久丢失，同时到用户索取缺失项；不得挂起等待、不得当作正常待办流转。`bug_create.py` 与 `check_bug_content.py` 对此有机器门禁。
- **第二重保障＝内容脱敏**：截图/证据图放入前必须擦除敏感信息——账号/邮箱/手机号、token/密钥/Authorization 头、含本机用户名或盘符的绝对路径、内网 IP/端口、聊天/昵称/头像、订单号/证件号等。裁掉无关窗口区域优先于打码；**拿不准是否敏感＝不放**。
- **引用格式（markdown 与 git-bug 用同一条相对路径）**：
  - `docs/bugs/BUG-801.md` 内写 `![说明](../../.bugs/BUG-801/shot-01.png)`（`docs/bugs/` 上两级到仓根）；**VS Code Markdown 预览内联显示**。GitHub 上显示为破图是**预期结果**（图片本就不该上 GitHub），不要为修破图把图片入库。
  - git-bug issue 正文/评论只存**路径文本**做跳转锚点（如 `截图: ../../.bugs/BUG-801/shot-01.png`），纯文本零字节出仓；git-bug 无附件能力，**不得 base64 内嵌**、不得把图片字节写进 issue。
- **禁止**：① `git add -f .bugs/`；② 把 `.bugs/` 图片写进 `## 验收证据` 充当跨机器可核验证据（`check-bugs.py` 规则 8 要求入库路径或真实提交 hash，本地图片不算，会报「没有跨机器可核验的引用」）；③ 为在 git-bug web UI 内联而改 `http://`/`file://` 外链或起常驻图片服务——看图统一走 VS Code 预览。
- **⚠️ 门禁注意**：`check-bugs.py` 的 `PATH_RE` 前缀集合不含 `.bugs`，上述相对路径**不会**被误判为缺失路径；但仍禁止把外部仓引用写成 `scripts/xxx.mjs` 这类连续路径，追踪行 `<id>` 禁反引号（见 §3.1）。
- **提交前自检**：`git status --short` 不得出现 `.bugs/`；`git check-ignore -v .bugs/BUG-NNN/x.png` 必须命中 `.gitignore`。

## 4. 分支模型

> **铁律（用户 2026-09-21 裁定，优先级高于本节其余条款）：**
> **远端 `origin/main` 是唯一源。所有开发与所有分支，必须、且只允许从远端 main 出去。**
> 本地不另立基准、不长期持有分叉分支、不以本地分支作为交付依据。

- 主分支 `main`，保护分支，禁止直接 force。
- **开工前先对齐远端**：`git fetch origin` 且以 `origin/main` 为准比对，确认本地在远端之上线性前进（`git rev-list --left-right --count origin/main...main` 左列必须为 0），再动手。
- **交付 = 提交进本地 main + 普通 push 到 origin/main**（fast-forward）。禁止 `push --force` 之外的任何绕过；确需重写历史时须显式授权，并先建墓碑引用。
- 不做长期分叉分支：临时工作若开 `feature/xxx`，必须当日合回 main 并删除。
- **本条只约束新分支的切出基准，不授权清理存量。** 已有的备份 / 归档分支（`backup-before-cr-clean`、`backup/pre-fix-*` 等）是历史资产，
  **未经用户逐条显式确认，一律不得删除** —— 把「新分支必须从 main 出去」读成「删掉已有备份分支」是**误读**，那样做是破坏不是修复。
- **删除任何引用（本地分支 / tag / 远端分支）前必须有显式授权。** 授权要覆盖到具体引用名；「按 AGENTS.md 清理」不构成授权，
  本文件里自行添加的条款更不能自我授权。删前先建墓碑 tag 并在汇报里给出**恢复命令**。
- 禁止保留 `go-backup` / `backup/original-main` 这类迁移残留分支（待清理确认）。

### 4.1 「本地与远端不一致」的排查顺序（先取证，勿重写历史）

现象为「main 脱离 remote / 项目归零」时，**先按此顺序取证，绝大多数是引用陈旧而非代码丢失**：

1. `git ls-remote origin refs/heads/main` —— 远端**真实**值。
2. `git rev-parse HEAD` —— 本地值。
3. `git rev-parse origin/main` —— 本地**跟踪引用**（可能是幽灵旧值）。
4. `git rev-list --left-right --count origin/main...main` —— 左右两列是否都为 0。
5. `git rev-parse --abbrev-ref main@{upstream}` —— **upstream 是否配置**（未配置时 IDE 里会显示成「脱离」，但代码并未脱离）。

修复手段（**均不触碰对象库、不丢代码**）：

- 跟踪引用陈旧 → 直接改 `.git/packed-refs` 中对应行（本环境 `refs/remotes/**` 写入会被静默拦截，`git fetch` / `git update-ref` 可能退出码 0 却不生效，**改完必须回读校验**）。
- upstream 缺失 → `git branch --set-upstream-to=origin/main main`。
- 只有远端确实缺少本地提交时才 push；本地落后时才 pull/merge。**任何一步都不需要 force。**

## 5. 代码层约束

> **本节只放可执行判据（改什么必须怎样）。** 每条规则的「为什么 / 实测数据 / 工具入口」
> 在 **`docs/rules/code-constraints.md` 对应小节**，改动落入该领域时再按需加载。
> 判据以本节为准；依据以细则文件为准。

- 引擎侧：速度采样集中在 `run()` 主循环，`progress()` 只读缓存，避免多消费者抢采样 delta。
- 前端侧：状态统一经 `tauri-shell/src/store/useStore.ts` 的 SSE 合并；非活动任务速度必须为 0。
- 文件名解析顺序：用户显式 `filename` → `Content-Disposition` → URL path → `<id>.bin`，并依据 `Content-Type` 纠正扩展名。

| 规则 | 判据（必须怎样） | 细则 |
|---|---|---|
| 流畅优先 | 进度类高频数据只影响「正在变化的那一小块 UI」，禁止整面板重渲染；轮询三律（有活才轮／等值短路／失败退避）+ 频率上限 5s + 同一数据单一轮询源；被轮询的读端点不许碰 DB（内存快照）；高频组件必须 `memo`，回调用 useEvent | §D1 |
| 单飞呈现 | 进度类端点只返回一个结果（`{task}` 而非 `{tasks[]}`）；执行侧单飞，多任务 FIFO；进度变化零派生请求（重清单刷新只能由任务终态等离散事件触发） | §D2 |
| TG 拉流 | 在线流式端点禁止裸 `iter_download`，必须 `parallel_range_stream`（K=4）；媒体元数据／缩略图必须过 `lru.rs::TtlLru` | §D3 |
| 缓存即入库 | 任何缓存成功路径**必须** `upsert_media_item(source="tg", ref="{chat}:{msg}")`；ref 全局唯一 `"<chat_id>:<message_id>"` | §D4 |
| 删除联动（单向） | **清缓存只回收字节，条目永不删除**（禁止回头删 `media_item`）；**删 TG 来源条目必须连带清字节**（否则按 `source+ref` 幂等 upsert 会「复活」） | §D4 |
| 投递契约 | `/api/media/items/:id/raw` 与 `/api/tg/local/:chat/:msg` **必须共用 `serve_local_file`**；无 Range → 200 + 完整文件；`bytes=S-` → 206 + 32MiB 有界块 + 如实 `Content-Range`；恒带 `ETag`/`Last-Modified`；MIME 按扩展名，**禁止 `image/jpeg` 兜底**；改任一路径同步 `probe_media.py` | §D5 |
| 投递背压 | `serve_local_file` 必须按「码率 × `DELIVERY_BUDGET_FACTOR`」节流；判据是**倍速下冗余倍数在个位数**；新增投递端点同样过背压并纳入 `diag_rate_storm.cjs` 回归 | §D5 |
| 播放判据 | 判卡顿**必须**用 `requestVideoFrameCallback` + `getVideoPlaybackQuality()`；**禁用** `timeupdate` 与 `rAF`；`readyState` 满格 ≠ 能播（须看 `videoWidth`）；涉编码判断必须 `BROWSER=msedge` | §D6 |
| 解码健康 | 凡喂 `<video>` 的路径必须经 `decodeHealth.ts` 的 `useDecodeHealth` 探测并提示用户，文案给可行动信息 | §D6 |
| 迁移与启动 | 建表批只允许出现新旧库都有的列；schema 变更必须配「旧库→新代码」迁移单测；启动期依赖失败必须显式失败（`EXIT_*` + 打印路径），**禁止回落 `:memory:`** | §D7 |
| TG 重启托管 | `restart_tg.py` 必须以 Popen+wait 托管（Windows `os.execve` 是 spawn+立即退出，父进程退出即回收进程树） | §D4 |
| 对外地址即可用页面 | 凡是要**给用户/别的设备打开**的地址（共享、投递、回调），`lan_url` 这类字段必须指向**能渲染的页面**，禁止指向 JSON 接口；未授权时浏览器拿到的必须是**页内验证入口**而非空 401。判据只能用真实浏览器打开看（空 body 就是 FAIL），**不许用「401 = 服务正常」推断可用性**（BUG-1023：`/s/browse` 无令牌回 `content-length: 0`，用户看到的就是「打不开、没有任何验证窗口」） | §D5 |
| 端口可达两要素 | 「端口 LISTENING」只是必要条件；Windows 上还必须有该 TCP 端口的**入站放行规则**，否则别的设备连握手都做不到。任何对外服务开启后必须暴露**放行读数**（`not_needed`/`allowed`/`denied`/`failed`），并在未放行时提供可执行动作；读开关走注册表 `EnableFirewall`（`netsh` 文本随语言漂移） | §D5 |

**UI 一致性（生成/修改界面代码时强制，细则 §D8）**：

- 字体：禁止 Inter/Roboto/Arial/系统默认字体作唯一字体；全站沿用既有 token 字体栈。
- 交互元素（按钮/输入框/可点行）必须有 hover 与 focus 状态。
- 间距走 4px/8px 基准网格；区块间距 ≥32px。
- 圆角全局统一（沿用既有 token），禁止同一界面混用多档圆角。
- 字重 ≤3 档、行高约 1.5；禁止卡片套卡片。
- 组件只准用既有语义组件与 token（`SectionCard`/`bg-primary`/`text-fg-strong` 等），
  禁止临场自拼一次性原子类组合替代既有组件。
- 禁止在代码里写面向未来的占位文案（「将在后续里程碑落地…」）——不可用就不渲染，
  注释只描述当前行为。


## 6. 目录归属与污染防线

- **仓库根只允许 4 个文件**：`.gitignore` / `AGENTS.md` / `README.md` / `download-engine.toml`。
  其余一律进唯一归属目录：

  | 内容 | 归属 |
  |---|---|
  | 文档（设计 / 评估 / 交付记录） | `docs/`（历史交付记录也进 `docs/`，**不进仓库根**） |
  | 下载内核 | `download-engine/` |
  | 桌面壳 + 前端 | `tauri-shell/` |
  | 入库存档的治理脚本 | `scripts/` |
  | **入库的验收脚本**（跨机器可复核） | `download-engine/verify/`（引擎契约）、`tauri-shell/verify/`（UI 真实渲染） |
  | 验收证据产物（截图 / result.json） | `verify_shots/<topic>/`（**ignored**） |
  | 一次性脚本 / dump / AI 报告摘要 | **不入库**（或写入系统临时目录） |

- **禁止在仓内落构建与验证产物**：`vite build` 一律让输出落在仓外临时目录，或使用已 ignore 的输出名
  （`dist/`、`tauri-shell/dist_*/`）。直接 `npm run build` 覆盖 `dist/` 还会撞工作区删除守卫。
- **AI/Agent 工具目录零容忍**：`.trae/ .claude/ .cursor/ .aider/ .kiro/ .cody/ .codex/ .codeium/
  .augment/ .continue/ .sourcegraph/ .windsurfrules CLAUDE.md` 等一律不入库
  （`.gitignore` 已拦；历史上 `.trae/` 曾被误提交）。
- **运行时产物不入库**：SQLite 库（`*.db`）、TG 会话（`*.session`）、日志、`/bin`、`/data`。
  TG 数据（`session.session` + `store.db`）由 `orig-daemon::tg_data_dir()` 落到
  `%LocalAppData%\OrigHub\tg\`，**与启动 CWD 无关** —— 仓库根出现 `tg_store.db` 就说明有人从仓根
  裸跑过 sidecar（`Config::default()` 的 `./tg_store.db`），属残留，直接移出仓库。
- **判定口径**：被 `.gitignore` 忽略 = 可容忍（`target/`、`node_modules/` 物理存在是正常的）；
  **被跟踪**（ignore 对已跟踪文件无效——「先提交、后 ignore」是唯一逃逸路径）或**未忽略** = 违规。

## 7. 门禁与自动化

| 门禁 | 脚本（单一真源） | 覆盖 | 本地钩子 | CI |
|---|---|---|---|---|
| 缺陷登记一致性 | `python scripts/check-bugs.py` | 编号连续 / 索引↔文件双向一致 / 字段枚举 / `fixed` 须有可核证据 / 登记档位（`standard`｜`light`） | pre-push（必需） | `registry` |
| 缺陷建号纪律 | `python scripts/check-bug-create.py [--self-test]` | fix 引用的 BUG 号必须能在 git-bug 实读；禁新增 `docs/bugs/BUG-*.md`；revert/teardown 不得混改代码与缺陷档。self-test 四条反向证伪（BUG-899） | pre-push（self-test 必需，全量审计需 `GITBUG_GRAPHQL`） | `registry`（self-test） |
| 缺陷生命周期 | `python scripts/check-bug-lifecycle.py` | `--triage --write` 存量补写工单清单；`--check` 校验前期文档依存（`## 关联` 须指向真实 `docs/standards\|design\|prototypes\|rules\|review` 文档）/ 初步分析（`## 根因`）/ 完成产物（`## 验收证据`）/ 回退认知（`## 复报记录` 须写被证伪假设）/ 查重结果；`--self-test` 反向证伪。存量只告警，本轮改动且未修完的档严格 FAIL | pre-push（必需） | `registry` |
| 子进程无窗口 | `python scripts/verify_no_console_spawn.py` | 每个 `Command::new(` 必须走 `orig_core::proc::hidden_*_command` 或显式 `creation_flags(0x0800_0000)`；例外写 `// no-console-ok: <理由>`。防「Terminal 标签刷屏」（BUG-660 / BUG-011） | — | `registry` |
| 登记档位规则 | `python scripts/verify_light_tier.py` | 反向证伪：轻量档缺证据、轻量档写根因、档位值非法、未知字段名**各自必须 FAIL**；合法轻量档**必须零报错** | — | `registry` |
| 决策项可拍板性 | `python scripts/check-decisions.py` | 每条 `### D<n>.` 必须有：`请求:` / `设计锚点:`（指向真实 `docs/*.md`）/ **≥2 个实质选项** / **「不做」选项（按 `涉及:` 实质判定，非标签）** / 每选项 `涉及:`+`量化:`+`回归风险:`+`后果:`（空字段=不存在） | pre-push（必需） | `registry` |
| 决策规范证伪 | `python scripts/verify_decision_spec.py` | 反向证伪：无「不做」、只剩 1 选项、缺/空字段、锚点不存在、标签伪装的「不做」**各自必须 FAIL**；合法全角冒号写法**必须零报错** | — | `registry` |
| 提交信息 | `python scripts/check-commit-msgs.py` | 全英文（扫 `%B` 全文，只看 `%s` 会假阴性）；`fix` 必须引用 `BUG-<编号>`；**CRLF 检测**：扫 `%B` 全文，出现 `CR` 即失败（必须 LF，`%B` 按字节取，`text=True` 会吃掉 `\r` 致假阴性）；历史欠账（生效点 `3e85681` 及其祖先）只告警不阻断 | commit-msg（必需） | `registry` |
| 目录污染 | `sh scripts/check-pollution.sh` | 根 4 文件白名单（I1）/ 未跟踪的产物与 AI 目录（I2）/ 未忽略残留（I3） | pre-commit（必需） | `registry` |
| sidecar 一致性 | `sh scripts/sync-sidecars.sh --check` | release 产物不旧于源码 + 四处副本逐字节一致 | — | `engine` |
| UI 入口登记（P8/P9） | `python scripts/check_ui_entries.py` | 每个 `data-testid` 必须能在 `docs/standards/ui-entries.md` 找到「受体 / 层」，或在 `ui-entry-baseline.txt`（存量豁免）；新增入口未登记即 FAIL。防「毫无逻辑的按钮」一路绿灯合入（BUG-667 / BUG-673） | — | `registry` |
| JSX 子节点无裸注释 | `node scripts/verify_jsx_text.cjs` | AST 判据：`tauri-shell/src/**/*.tsx` 里不得存在「文本子节点含注释残渣」。JSX 子节点位置的裸块注释是**文本节点**，会被原样渲染到页面上，而 `tsc` / `vite build` 都不报错（语法合法）。防「播放页印出一整段 BUG-656 注释」（BUG-674） | — | `registry` |
| 验收分母完整 | `python scripts/audit_surfaces.py --check` | 每个 `data-testid` 必须出现在 `docs/audit/module-surfaces.md` 台账里（当前 677 个面）。台账是「全 NG」审计的分母，**分母漏一条 = 漏掉一个用户能点到的面**；状态列只允许 `OK`/`NG`/`待验`，`NG` 必须带 bug 号、`OK` 必须带可重放证据（`docs/rules/acceptance-flow.md` §3） | — | `registry` |
| 状态位 1:1 替换 / 唯一确认 | `python scripts/verify_status_slot_rules.py [--self-test]` | 每个固定状态位必须先在 `docs/standards/status-slots.json` 登记 renderer/mount/valueSource/writeSource/verifier 再编码；判据读固定槽位文本与 `data-mark-ids`，**禁旁路摘要、禁只数入口存在**；`--self-test` 六组反向证伪各自必须 FAIL。防「标记→替换标记位→唯一确认」这类基础语义反复 NG（BUG-1279） | pre-push（必需，self-test 必需） | `registry` |
| 文档可继承 | `python scripts/check-docs.py [--base origin/main] [--changed-only ...]` | C1 状态合法/陈旧未落地/字段自洽/悬空决策、C2 先文档后代码（T1–T5 门槛 + §3.2 免检）、C3 机器索引块双向一致（块缺失 SKIP）、C4 必读集不漂移、C5 待拍板项、C6 证据不得指向零 importer 死代码、**C7 变更文档的 Mxxx 讨论代号必须有「讨论节点台账」（结论/落点）**；`--fix` 刷新索引块、`--backfill` 只插 front-matter、`--strict` 收紧存量 WARN。证伪 `python scripts/verify_doc_first.py`（V1–V9，V9 验 C7 有牙） | pre-push（必需） | **`docs`** |
| 连续队列 | `python scripts/check-flow.py [--sync\|--check\|--self-test]` | `QUEUE.md` 队列台账：编号真实 / 禁空引用（现象+处置必填）/ 挂起项必带因果·处置·请求三段 / 待拍板 ≤3 / 打印 READY·WAIT·BLOCKED 趋势；`READY>0` 时结束回合 = 流程失效 | pre-push（必需） | — |
| dev/bin 更新安全 | `python scripts/bin-update.py [probe\|prepare\|apply\|cancel\|watch\|self-test]` | 处理前只读占用探测（**文件写锁**，非 CIM 的 null-prone 字段）/ 同意与取消两条不同路径 / 占用时拒绝替换 / 替换失败回滚 / 全程不杀进程不重启；`self-test` 10/10 含必中反例与反向变异。本地工具，**不进 CI** | — | — |
| 并行实例一致 | `python scripts/dev-sandbox.py [create\|list\|drop\|check\|self-test]` | worktree ↔ registry 双向一致 / 端口段不重叠 / 脏树禁止 drop / 主工作树不得注册为实例 / 未设 `ORIG_HUB_INSTANCE` 时主栈行为不变；`self-test` 9/9。本地工具，**不进 CI** | — | — |

- 钩子权威副本在 `scripts/hooks/`（**钩子本身不入库**）：新克隆必须 `bash scripts/install-hooks.sh`。
  钩子分工（2026-10-26 用户裁定）：`pre-commit` = 目录污染（毫秒级，提交要快）；`pre-push` = 缺陷登记 + 决策项（编码完成、交付前）；`commit-msg` = 英文 + LF。
- 任一必需依赖缺失即**失败**，不顺延、不静默跳过。
- CI 与本地钩子调用同一批脚本，CI 是最后一道闸（本地可被 `--no-verify` 绕过）。
- **门禁按变更范围选择（唯一判据 = `docs/rules/gate-scope.md` §1 对照表）**：
  跑门禁前必须能说出「本次变更的哪条路径落在它的作用域里」，**说不出就是不跑**。
  **变更集全部落在免检白名单（`docs/**`、`*.md`、`**/locales/**`、`*.css`、`*/verify/**`、`scripts/**`）
  ⇒ 不跑任何门禁。** 工具侧：`check-bugs.py --changed` 在变更集不含 `docs/bugs/**` 时直接 SKIP ——
  实测把一次纯文档改动从 **399 s 降到约 3 s**（≈ Python 解释器启动开销，不进入扫描）。
- 实装 `pre-commit` 仅跑目录污染（`check-pollution.sh`）；`docs/bugs/**` 改动须手工补跑 `check-bugs.py`，
  含 `### D…` 决策块的 `docs/**` 改动须手工补跑 `check-decisions.py`，其余改动不必。

## 8. 汇报与决策约定（待拍板项必须可处置）

一次交付**只汇报四件事**：①依据规则 ②改了什么 ③验收结果 ④待拍板项。技术观察、测试翻动、旁支缺陷、实验过程一律不进汇报。

**首报种属（硬约束，BUG-1088 / 2026-11-19 用户裁定）：每条新 BUG 的 `## 现象` 之后必须紧跟 `## 首报种属`，至少写四维 —— `- 层:`（前端/后端/都有）、`- 域:`（模块/共通/交互）、`- 页面:`、`- 位置:`（控件/位置/布局/坐标）；缺维或整段缺失在建号入口 `scripts/bug_create.py::validate_body` 直接拒绝。目的：事后能核对「分析是否落错层/落错组件」，这正是用户说的「这样才能知道是否分析错误」。阶段追加评论（`--note`）不受此约束。**

**人读排版（硬约束，2026-11-16 用户裁定）：回复一律按人读格式输出，大段无结构的文字墙 = 汇报未完成（与「只给编号」同级）。**
1. 每条结论 / 待拍板 / 依据独立成段，段之间空行；**禁止**把多个要点塞进一句话或一坨段落。
2. 多要点用编号或表格；方案选项用 `A. / B. / C.` 列表，每个选项的「涉及 / 量化 / 回归风险 / 后果」**分行**写。
3. 待拍板项按 `decision-spec.md` 六段或本节三段，**每段独占一行**并带 `**因果** / **处置** / **请求**` 粗体前缀。
4. 命令、路径、编号、状态值用反引号包裹；一段只讲一件事，不堆交叉引用。
5. **先确认对方到底在问什么**：用户指出「这是需要确定的方案」而我把已明确的事当待定项抛回，属把真分叉问错 —— 抛回前必须区分「已定不变量」（登记为事实、不再抛）与「未定真分叉」（才出方案让用户选）。

**待拍板项必须自带三段，缺一段即汇报未完成。** 决策项的完整强制结构与机器门禁以 `docs/rules/decision-spec.md` / `scripts/check-decisions.py` 为唯一真源；下表是本节约汇报口径：

| 段 | 必须给出 | 目的 |
|---|---|---|
| **因果** | 当前是怎么样的 → 我说的是什么问题 → 应该要怎么样 | 让收件人判断该不该现在处置 |
| **处置** | 修改方案 → 方案对比 → 推荐 | 让收件人知道批准后会变成什么样、我推荐哪条 |
| **请求** | 一句可拍板的话 + 推荐处置 | 收件人回「继续／按你说的／可以／OK」即按推荐执行 |

正例：

> **待拍板：媒体库加单条删除入口**
> - 因果：当前卡片只有「编辑/勾选」，没有删除；删一条须先勾选再走顶部工具栏，被建模成「大小为 1 的批量」。问题在于入口靠猜、单条收尾多两步。应改为卡片常驻/悬停删除入口。
> - 处置：方案 A（推荐）在 `MediaCard.tsx` 加常驻删除入口，复用 `confirmDelete`（`kind:'items'`），一次提交、无后端改动；方案 B 仅悬停显示，改动更小但发现性更弱。推荐 A。
> - 请求：批准即按 A 开工；或改 B 再动手。

- 禁止只给编号或甩名词——收件人不知道在讲什么、改哪里、代价是什么。
- 待拍板项一次**不超过 3 条**，按「挡住用户使用」优先；能自行定案的不许抛回。
- **用户未强制禁止的规范差异不得升级成待拍板**（2026-11-06 效率裁定）：目的（开发效率）
  已定时结论唯一，AI 自行定案并在规则档留痕；§8 三段式只留给**真冲突**
  （`bug-lifecycle.md §二`：检出冲突 → 提醒 → 确认冲突点 → 讨论方案 → 确定）。
- **汇报是续跑点，不是终止符（2026-11-06 用户裁定）**：待拍板/待验收项一律挂起并留在
  `QUEUE.md`，用户回一条即自动恢复该项，不需再说「开始」；队列还有 `READY` 项时不得收工
  （`continuous-flow.md §三`）。挂起项必须在台账里自带三段，不得只在汇报里出现。
- **界线**：方案/模式选择 = 待拍板；方案内执行细节 = 工程师自决，不得回抛（目的已定 ⇒ 结论已定）。
- 用户以**问句**提及某事 = 开放待定，显式回抛确认，不得自行记为「已确认」。
- **引用即自带材料（BUG-804）**：汇报 / 待办 / 文档里提到任何需要定策的编号或事项，必须在正文给出前因、后果、问题、说明、方案、仓内文件链接与处置动作；**只给编号 = 汇报未完成**。链接是补充不是替代。结论已定的项直接写「已裁定 + 落地动作 + 涉及文件 + 验收判据」，不得留「保持 open / 待评估结论落地」这类空引用。细则与机器门禁见 `docs/rules/decision-spec.md` §7、`scripts/check-bugs.py` 第 10 条。
- **AI 侧事实纪律**：结论、路径、端点、状态一律来自实读文件与真栈输出，禁止凭印象推断；不确定就当场取证，不得让用户瞎找、也不得自己瞎猜。
