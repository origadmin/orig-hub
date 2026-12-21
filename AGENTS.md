# AGENTS.md — Orig Hub 协作约定

> **本文档是 AI 会话的唯一入口契约**，只回答四问：开工读什么 · 什么不许做 · 真源在哪 · 怎样算完成。
> 判据留在本文（可逐条核对）；理由、实测数据、操作手册、事故复盘在 `docs/` 细则，按链接下钻。
> 本文自身的增删改规则见 §8：**新增规则先进细则，本文只加一行判据 + 一个链接。**

## 0. 开工前必读（4 份，按序）

1. `AGENTS.md`（本文件）
2. `docs/README.md` — 文档地图；不读它会重判已有结论
3. `docs/rules/decision-spec.md` — 待拍板项的强制结构
4. `docs/rules/bug-registry.md` — 缺陷登记规格与门禁行为

> 与 `docs/README.md` §一 逐行一致：门禁 C4 校验两处不漂移，C8 校验被指向的文件真实存在。

**「开始 / 继续 / 全做 / 开工」= 直接取队首干活，不再询问先做哪个、是否授权。**

- 队首唯一入口：`python scripts/check_bug_content.py --next`（实读 git-bug，打印编号 / 链接 / 阶段 / 缺项 / 下一步 / 验收命令）。
  `docs/bugs/QUEUE.md` 只是同一事实的静态镜像，**不是入口**，不得从中另挑起点。
- 挂起不中断回合：`BLOCKED:CONFIRM` / `WAIT:USER` / `WAIT:USER:REPLACE` 后立即取下一条；只在 `READY=0` 时停下汇报，汇报是续跑点。
- `WAIT:ASYNC` 只在用户说「批量确认」时按编号 OK/NG 收口（`python scripts/bug_async_confirm.py`）。

**三条效率边界**（细则 [`docs/rules/dev-efficiency.md`](docs/rules/dev-efficiency.md)）：

- **CI 是远程发布闸**：本地开发不跑 CI、不引用 CI、不因 CI 挂起队列项；本地门禁判据只有 [`docs/rules/gate-scope.md`](docs/rules/gate-scope.md) §1。
- **写 `bin/*.exe` 前先探测**：`python scripts/bin-update.py probe`，按 §7 三段式提醒；同意走 `prepare → apply`，取消走 `cancel`；两条路径都不杀进程、不重启。
- **多对话并行**：每个对话首条命令 `python scripts/dev-sandbox.py create bug-<编号>`；主栈（用户的 dev/bin）永不被创建、删除或重启，GUI 验收统一回主栈。

## 1. 项目与真源地图

| 舱 | 路径 | 内容 |
|---|---|---|
| 下载内核 | `download-engine/` | Rust workspace，9 个 crate：`orig-core` `orig-media` `orig-net` `orig-tg` `orig-ctl` `orig-watermark-detect` `orig-protocol-http` `orig-protocol-virtual` `orig-daemon` |
| 桌面壳 | `tauri-shell/` | Tauri v2：`src-tauri/`（Rust）+ `src/`（React 前端） |

引擎是**常驻进程**：壳用 `DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB` 独立拉起 `orig-daemon`，只 attach 不杀；
唯一重启出口是 `restart_daemon`；壳内 watchdog 每 5s 探活、连续 3 次不可达自动恢复。规格 [`docs/design/specs/daemon-keepalive.md`](docs/design/specs/daemon-keepalive.md)。

| 事实 | 唯一真源 |
|---|---|
| 缺陷状态 / 讨论 / 标签 | git-bug（`BUG-NNN` 只是沟通别名，不对应 md 文件） |
| 现行功能规格 | `docs/design/specs/feature-<域>.md`（检索主线）+ [`docs/standards/`](docs/standards/) |
| `.ohc` 格式与读取 | [`docs/standards/ohc-format.md`](docs/standards/ohc-format.md)（改代码前先对齐） |
| 播放投递方案 | [`docs/design/decisions/playback-delivery-choice-2026-11-09.md`](docs/design/decisions/playback-delivery-choice-2026-11-09.md) |
| 门禁清单与钩子 | [`docs/standards/gates.md`](docs/standards/gates.md) |
| 队列 / 待确认 | `docs/bugs/QUEUE.md`（生成物）· `docs/bugs/CONFIRM.md` |

**查一个功能怎么实现**：`docs/README.md` → [`docs/design/INDEX.md`](docs/design/INDEX.md) §0 → 该域 `specs/feature-<域>.md` §0 一屏速查表，
按「入口 → 按钮 → 展示 → 组件 → 后端 → 接口 → 频率 → 字段」逐章下钻。四桶（`architecture/decisions/prd/specs`）只是归档维度，不是检索入口。

## 2. 提交与交付（强制）

- 格式 `<type>(<scope>): <subject>`；**全英文、LF 行尾**；type ∈ `feat|fix|refactor|docs|chore|test|style`；scope ∈ `engine|shell|docs|build`。
- **变更当轮提交**：任何源码 / 文档 / 脚本改动完成即 commit，`git status --short` 不得跨会话残留；不得以「跨任务保护」为由不提交。
- **提交要快**：提交期只跑毫秒级目录污染检查，不跑内容门禁、不跑构建；门禁属推送 / 交付前闸门。
- 不 `--no-verify`（除显式授权）；二进制（`*.exe`、`target/`、`dist/`、`node_modules/`、`/bin`、`/data`）绝不入库。
- **交付定义**：以 `bin/` 产物更新为准，不以 5180 dev 页生效为准；前端 / 引擎改动必经 `scripts/deliver.sh`，
  汇报「已交付」前 `python scripts/check-delivery.py` 必须 PASS。

## 3. 分支与 Git 铁律

- **`origin/main` 是唯一源**：所有分支只从远端 main 出去；本地不另立基准、不长期持有分叉分支。
- 开工先 `git fetch origin`，`git rev-list --left-right --count origin/main...main` 左列必须为 0。
- 交付 = 提交进本地 main + 普通 push（fast-forward）；禁 `push --force`，确需重写历史须显式授权并先建墓碑引用。
- **删任何引用（本地分支 / tag / 远端分支）前必须逐条显式授权**，覆盖到具体引用名；删前建墓碑 tag，汇报给恢复命令。
  存量备份分支未经逐条确认一律不删 —— 「新分支必须从 main 出去」不等于「删掉已有备份分支」。
- 「本地与远端不一致 / 项目归零」先取证后修，**任何一步都不需要 force**：runbook [`docs/rules/git-recovery.md`](docs/rules/git-recovery.md)。

## 4. 缺陷与证据（git-bug 唯一真源）

- **建档唯一通道** `python scripts/bug_create.py --title ... --body-file ...`：编号自动 `max+1`、标题 `BUG-NNN: <title>`、正文自包含。
  **禁止手写编号、禁止从 stdin 读正文**；新建不落 `docs/bugs/BUG-*.md`、不写索引行、不补追踪行。
- 动工前先查重（git-bug 标题 / 正文），再按 `记录→分析→讨论→方案评审→确定→执行→完成→关闭` 推进；每个实体有且仅有一个 `stage:*` 标签。
- **正文必须自包含**：现象 / 根因 / 判据 / 证据 / 排期写进实体，禁止只写「详见某 md」（web UI 打不开仓内路径）。
  对策落地后回填「实际做了什么 + 可核验证据」，不得停在「已修」「已处理」。
- **`fixed` ≠ `closed`**：只有用户按编号确认 OK 才可关闭；NG 退回 `open` 并追加复报记录。
  写操作走 webui GraphQL mutation，端口运行时探测、`curl --noproxy '*'`；CLI 只在只读枚举时用。
- **关闭只认硬证据**：① 用户按编号 OK；② 存量档已终态且 `## 验收证据` 非空的对齐。
  档内出现「保持 open / 未落地 / 待用户 / 待补」即自证未完，一律不许关。
- **每轮交付附待确认清单**（编号 + 现象一句 + 处置一句）写入 `docs/bugs/CONFIRM.md`，用户按编号回 OK / NG。
- **图片证据**：根恒为仓内 `.bugs/BUG-NNN/`（已 ignore，永不 `git add`）；放入前擦除账号 / token / 路径 / IP 等敏感信息；
  看到用户发图必须当场把控件名 / 可见文字 / 异常状态 / 关联编号转成文字写进 `## 现象`，只写「见图」= 建档失败。
- **检查清单 v6**：列名为 `修复前` / `修复后`，内容是**状态描述文字**（不是 OK / NG）。`确认前` / `确认后` 同时出现即判 NG（细则 [`docs/rules/bug-registry.md`](docs/rules/bug-registry.md) §一·五）。
- **状态判断先三查**：凡称「状态冲突 / 双写 / 唯一性破坏 / 需新增状态」，先列「字段 / 写入点 / 读取点 / 提交派生」表（细则 [`docs/rules/interaction-change-gate.md`](docs/rules/interaction-change-gate.md) §2 闸 4）。只有写入、无决策读取的字段不是决策状态；一个决策只许一个写入出口。
- **全绿即异常**：`python scripts/bug_checklist_audit.py` 在判定行 ≥100 且 NG=0 时判异常并要求逐条复核；
  「全部 PASS」不得作为交付证据，限制条件与 NG 必须能落成新 BUG 或新方案。
- 操作手册（mutation 字段表、端口探测、锁清理、禁 `kill -9`）：[`docs/rules/gitbug-ops.md`](docs/rules/gitbug-ops.md)；
  证据与脱敏规格：[`docs/rules/bug-evidence.md`](docs/rules/bug-evidence.md)。

## 5. 代码与 UI 判据

> 本节只放可执行判据；为什么、实测数据、工具入口在 [`docs/rules/code-constraints.md`](docs/rules/code-constraints.md) §D1–§D8。

| 规则 | 判据（必须怎样） |
|---|---|
| 流畅优先 | 高频进度只影响正在变化的那一小块 UI；轮询三律（有活才轮 / 等值短路 / 失败退避）+ 上限 5s + 单一轮询源；被轮询端点不碰 DB；高频组件 `memo` |
| 单飞呈现 | 进度端点只返回一个结果；执行侧单飞、多任务 FIFO；进度变化零派生请求 |
| TG 拉流 | 禁裸 `iter_download`，必须 `parallel_range_stream`（K=4）；元数据 / 缩略图过 `TtlLru` |
| 缓存即入库 | 缓存成功路径必须 `upsert_media_item(source="tg", ref="<chat>:<msg>")`；ref 全局唯一 |
| 删除联动 | 清缓存只回收字节、条目永不删除；删 TG 来源条目必须连带清字节（否则幂等 upsert 会复活） |
| 投递契约 | `/raw` 与 `/tg/local` 必须共用 `serve_local_file`；无 Range→200 全量，`bytes=S-`→206+32MiB 有界块+如实 `Content-Range`；禁 `image/jpeg` 兜底（§D5） |
| 投递背压 | 按「码率 × `DELIVERY_BUDGET_FACTOR`」节流，判据是倍速下冗余倍数个位数 |
| 播放判据 | 卡顿必须用 `requestVideoFrameCallback` + `getVideoPlaybackQuality()`；禁 `timeupdate`/`rAF`；`readyState` 满格 ≠ 能播（看 `videoWidth`） |
| 解码健康 | 喂 `<video>` 的路径必须经 `decodeHealth.ts` 探测并给可行动提示 |
| 迁移与启动 | 建表批只出现新旧库都有的列；schema 变更配「旧库→新代码」迁移单测；启动期依赖失败必须显式 `EXIT_*`，禁回落 `:memory:` |
| 对外地址 | 给用户 / 别的设备打开的地址必须指向能渲染的页面，未授权时给页内验证入口；判据只能真浏览器打开看，不许用「401 = 服务正常」推断 |
| 端口可达 | LISTENING 只是必要条件；Windows 还需入站放行，须暴露 `not_needed/allowed/denied/failed` 读数 |
| 隔离矩阵 | 身份隔离逻辑按「维度 × 动词 × 取值类」矩阵覆盖；`media_item` 新增分类列须登记，否则 `scripts/check-test-matrix.py` 拒绝（细则 [`docs/rules/test-matrix.md`](docs/rules/test-matrix.md)） |
| 分集删除身份 | 删除读、写阶段均按槽位 id，禁属性列；否则 `scripts/check-episode-delete-identity.py` 拒绝（细则 [`episode-delete-identity.md`](docs/rules/episode-delete-identity.md)） |

**UI 一致性**（细则 §D8）：字体走既有 token 栈（禁 Inter/Roboto/系统默认当唯一字体）；交互元素必须有 hover + focus；
间距走 4/8px 网格、区块 ≥32px；圆角全局统一；字重 ≤3 档、行高 ≈1.5、禁卡片套卡片；
只用既有语义组件与 token，禁临场拼原子类；禁面向未来的占位文案。

## 6. 目录归属与门禁

- **仓库根只允许 5 个文件**：`.gitattributes` / `.gitignore` / `AGENTS.md` / `README.md` / `download-engine.toml`
  （与 `scripts/check-pollution.sh` 白名单一致）。
- 归属：文档 → `docs/`；内核 → `download-engine/`；壳+前端 → `tauri-shell/`；治理脚本 → `scripts/`；
  入库验收脚本 → `download-engine/verify/`、`tauri-shell/verify/`；验收产物 → `verify_shots/<topic>/`（ignored）；一次性脚本 / dump 不入库。
- **禁止在仓内落构建与验证产物**；运行时产物（`*.db`、`*.session`、日志、`/bin`、`/data`）不入库。
  TG 数据由 `tg_data_dir()` 落到 `%LocalAppData%\OrigHub\tg\`，仓根出现 `tg_store.db` 即裸跑残留。
- **判定口径**：被 `.gitignore` 忽略 = 可容忍；**被跟踪或未忽略 = 违规**（ignore 对已跟踪文件无效）。
- 门禁清单（19 个脚本 → 作用域 → 钩子 → CI）、钩子分工、按变更范围选择门禁：[`docs/standards/gates.md`](docs/standards/gates.md)。
  新克隆必须 `bash scripts/install-hooks.sh`；任一必需依赖缺失即失败，不顺延、不静默跳过。
- **功能契约层（FCL）**：规则 [`00-STANDARD.md`](docs/standards/feature-contract/00-STANDARD.md)；守卫 `scripts/check-fcs.py`、普查 `scripts/scan-features.py`（分诊见同目录 `ADAPTER-NOTES.md`）。
- **多人独立评审**：二次 NG / 整体设计裁定 / 判据假绿时强制三视角评审（规则 [`multi-review.md`](docs/standards/multi-review.md)）；守卫 `scripts/check-multi-review.py`。

## 7. 汇报与待拍板

一次交付只汇报四件事：① 依据规则 ② 改了什么 ③ 验收结果 ④ 待拍板项。技术观察、测试翻动、旁支缺陷、实验过程不进汇报。

- **人读排版**：每条结论独立成段、段间空行；多要点用编号或表格；命令 / 路径 / 编号 / 状态值用反引号；一段只讲一件事。大段文字墙 = 汇报未完成。
- **首报种属**：新 BUG 的 `## 现象` 后必须紧跟 `## 首报种属`（层 / 域 / 页面 / 位置四维），`scripts/bug_create.py` 直接拒收缺维正文。
- **待拍板三段**（缺一段即未完成）：**因果**（现状 → 问题 → 应该怎样）· **处置**（方案 → 对比 → 推荐）· **请求**（一句可拍板的话 + 推荐）。
  一次 ≤3 条，按「挡住用户使用」优先；挂起项必须在台账里自带三段，不得只在汇报里出现。
- **能自行定案的不许抛回**：目的已定 ⇒ 结论已定；用户未强制禁止的规范差异按效率自行定案并留痕。
  方案 / 模式选择才是待拍板，方案内执行细节是工程师自决。
- **引用即自带材料**：提到任何需定策的编号或事项，正文必须给前因 / 后果 / 方案 / 文件链接 / 处置动作；只给编号 = 汇报未完成。
- **事实纪律**：结论、路径、端点、状态一律来自实读文件与真栈输出；不确定当场取证，不凭印象推断。

## 8. 本文档维护规则

- **判据进本文，细则进 `docs/`**：单条规则本文最多 3 行；超过即搬进 `docs/rules` 或 `docs/standards`，本文只留一行判据 + 一个链接。
- **不写历史流水**：裁定日期、实测数据、事故复盘、工具手册不入正文；需要追溯就链到决策档 / 事故档。
- **同一规则只写一处**：其他章节需要时用链接，不复制文字（复制即漂移）。
- **硬上限**：≤160 行、单行 ≤200 字；`python scripts/check-docs.py` 的 C8 校验行数、单行长度、链接可达性与必读项存在性。
- **回归守卫**：C8e 禁止已退役表述回流（黑名单见 [`docs/standards/gates.md`](docs/standards/gates.md) §四）；
  改本文前后都跑 `python scripts/check-docs.py`，红了先修再提交。
