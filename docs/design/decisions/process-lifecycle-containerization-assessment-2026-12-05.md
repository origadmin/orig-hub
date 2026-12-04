---
status: draft
topic: architecture
module: engine+shell+plugin
date: 2026-12-05
decided-by: 待用户拍板（本文为容器化前提下的流程方案评估，未定案）
decided-at: —
landed-in: 未落地（决策档；改代码前须先由用户裁定方向）
superseded-by: —
scope: APP / daemon / TG 插件三层进程的拉起与保活责任；容器化后 Windows 进程树 watchdog 模型为何失效；两种宿主形态（桌面壳 / 容器）下统一可成立的生命周期方案
enforced-by: 改 daemon/tg 生命周期、watchdog、容器化部署前先对齐本文；不得再默认「APP 保活 daemon」为跨形态公理
ref: specs/daemon-keepalive.md（单主人=壳，BUG-663 第二所有者事故）；tauri-shell/src-tauri/src/lib.rs（spawn_daemon_watchdog / ensure_daemon）；download-engine/crates/orig-daemon/src/main.rs::tg_supervise + state.rs::tg_supervise（daemon 独占 orig-tg）；tauri-shell/src/store/useStore.ts（probeTg / refreshTgState）；用户 2026-12-05 00:00 质疑
---

# 进程生命周期与容器化评估（2026-12-05）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M0` | 用户报「经常 daemon 不可达」，AI 查证为启动窗口（daemon 比 app 晚 35s），并提出 A/B/C 补丁 | 会话记录 + 本文 §1 | 「经常性出现TG插件没有启动错误. 什么原因? 保活谁负责?」 |
| `M1` | **AI 撤回 M0 的架构前提**：M0 把「APP 保活 daemon、daemon 保活 tg」当既定正确架构陈述并据此给补丁，属越权——架构前提是用户拍板事项，不该默认成立 | 本文 §2 | 用户 2026-12-05 00:00「这样让我感到有点越权」 |
| `M2` | **根因推翻**：容器化下这套基于 Windows 进程树 / job object / `taskkill /T` 的父子 watchdog 模型不成立；容器 PID 1 退出即终止、子进程受回收、无 taskkill、进程镜像路径判定失效 | 本文 §3 | 同上「daemon和tg插件如果容器化那不造成严重的问题了吗?」 |
| `M3` | 重做方案：保活责任按**宿主形态**区分，但对外契约统一为「健康端点 + 单一 supervisor」，不把保活绑在某个具体进程上 | 本文 §4 | 「重新考虑下流程方案」 |
| `M4` | **待用户拍板**：走 A（桌面壳现状微调）/ B（抽象 supervisor，为容器化铺路）/ C（暂不容器化、仅修呈现误导）中的哪条；本文不替用户选 | 本文 §6 | — |
| `M5` | **AI 再撤回 M3/M4-B**：用户推演「APP→Daemon 流程没问题 → APP 就是 daemon 之上的管理者 → 按此逻辑 supervisor 根本不需要」。裁定成立：APP→Daemon 管理者链**本身正确**，不因容器化而失效；「supervisor」与「APP 管理者」是同一角色，再抽象一层是冗余概念。容器化真正要换的是**拉起/探活/重启的实现手段**（进程树 → 编排 API），不是管理者身份。M3 §4 形态 B 的「编排层 = 唯一 supervisor / 换主人」表述作废 | 本文 §9 | 用户 2026-12-05 00:06「APP相当于daemon之上的管理者有问题吗? 按照这个逻辑. supervisor什么的根本不需要吧?」 |
| `M6` | **新议题（待拍板）**：daemon 管 TG 是否越权。事实：产品层已统一（BUG-1091 插件表"内置 service 含 TG、registry 插件同表同列"），但 daemon 实现层分叉——TG 走专用 `tg_start`/`tg_supervise`，其它插件走通用 `restore_registry_plugins`/`registry_plugin_watchdog`。用户问「是不是 APP 负责 tg 更好 / daemon 是否该集成插件 / 是否该专门插件模块管理」。AI 评估见 §10；**不拍板** | 本文 §10 | 用户 2026-12-05 00:10「daemon应该只负责输出状态和核心功能. 当前都插件化路线了,daemon越权了吗?」 |

## 1. 现状（M0 查证事实，保留作证据）

三层进程链与保活：

| 层 | 拉起者 | 保活者 | 机制 | 代码 |
|---|---|---|---|---|
| APP orig-hub.exe | 用户双击 | — | — | bin/orig-hub.exe |
| orig-daemon.exe :19786 | APP `ensure_daemon` | **APP** `spawn_daemon_watchdog`（5s 探活、连续 3 次失败→`ensure_daemon`，显式 stop/restart 暂停 30s） | Windows 进程树 + /health 身份判定 | `lib.rs`、`specs/daemon-keepalive.md` |
| orig-tg.exe :19787 | daemon `tg_start` | **daemon** `tg_supervise`（进程不在→拉起、链路断→确认后重启，daemon 是唯一所有者） | tokio 巡检 + 进程存活判定 | `main.rs`、`state.rs` |

2026-12-04 23:47 启动窗口实测：app 23:46:48 → 用户 23:47:14 见「daemon 不可达」→ daemon 23:47:23（+35s）→ tg 23:47:39（+16s）→ 自愈。`useStore.ts:1114` catch 把 daemon 层错误写进 `tgService.lastError`，造成「TG 插件：daemon 不可达」的对象错位。

## 2. 越权反思（M1）

M0 的三处越权：

1. 把「保活设计没问题，是历次 BUG 修出来的」当结论陈述——这是**架构评价**，应由用户拍板。
2. 在未确认目标宿主形态前，直接给 A/B/C 补丁（A 改呈现 / B 查冷启动 / C 补 dev watchdog），默认了"保持桌面壳架构"这个前提。
3. 没有先问「是否计划容器化」——而这一点会**根本改变**保活模型。

纪律：架构前提属用户决策域；AI 只提供事实、约束、可选方案与各自代价，不默认任何一条成立。

## 3. 容器化为何让现状失效（M2）

现有机制逐条对照容器语义：

| 现有机制 | 依赖前提 | 容器化后 |
|---|---|---|
| `spawn_daemon_watchdog` 在 APP 进程内 | APP 与 daemon 在同一台机同一进程命名空间，APP 能 `taskkill /T` 子进程 | 容器 PID 1 退出即容器终止；APP 若在另一容器/宿主，无法管理另一容器的进程树 |
| `_release_world_pids` 按镜像路径 `bin/` 判定 | Windows `Get-CimInstance Win32_Process` 可枚举全机进程 | 容器内看不到宿主进程；路径是容器内视角，`bin/` 判据无意义 |
| `ensure_daemon` 的端口占用者判定 / stale kill | 本机 `taskkill /PID /T /F` | 容器内无 taskkill 语义；端口映射由 run 时参数决定，不靠进程扫描 |
| `tg_supervise` daemon 独占 orig-tg | daemon 与 tg 父子同容器、daemon 是 PID 1 或长驻 | 若拆成两容器，父进程死不回收子；若同容器，PID 1 退出全容器终止，supervise 失去意义 |
| `CREATE_BREAKAWAY_FROM_JOB` / DETACHED | Windows job object | 无对应概念 |
| 端口 19786/19787 + 端点文件 | 固定本机回环地址 | 容器网络端口映射 / service 名；回环地址指向容器自身 |

**结论**：容器化后，进程级 watchdog（APP→daemon→tg 的父子链）应整体退役，保活上移到编排层（如 k8s liveness/readiness + restart policy、docker compose `restart: unless-stopped`）。这不是"再加一层 watchdog"，而是**换主人**。

## 4. 重做方案（M3）：按宿主形态分层，对外契约统一

核心不变量（两种形态都必须满足）：

1. **健康是真源**：`GET /health` 200 + daemon 身份（status/version/build/startedAt）是"活"的唯一判据，沿用 BUG-1260 的 `health_identifies_daemon`，不退回只看 200。
2. **单一 supervisor**：任一时刻只有一个实体负责拉起/重启，禁止第二所有者（BUG-663 教训）。桌面形态 = APP 壳；容器形态 = 编排层。两者互斥，不得同时启用。
3. **首启与稳态分离**：首启（boot）由宿主一次性拉起；稳态保活由 supervisor 承担。前端 `BootGate` 只等健康，不持有拉起职责。
4. **端口由配置给，不靠扫描+kill**：容器形态端口由编排注入；桌面形态保留顺延（BUG-178），但不再作为跨形态公理。
5. **状态呈现与进程状态解耦**：`known=false` = 配置未确认/正在连接，不承载 daemon 错误文案；daemon 不可达归连接态（`connState.ts`），不塞进 `tgService.lastError`。

### 形态 A：桌面壳（现状，保持）

- APP 壳 = daemon supervisor；daemon = tg supervisor。
- 修 M0 问题 A（呈现误导）：daemon 不可达不再写进 tgService.lastError。
- 修 M0 问题 B（35s 冷启动）：加 trace 定位耗时，属性能问题，不属架构。

### 形态 B：容器（新增，需设计）

- 三种进程各一个容器或按编排合并；**PID 1 用 tini/dumb-init 转发信号**，避免子进程僵尸。
- supervisor = 编排层：liveness probe 打 `/health`，失败由编排重启容器；`restart: unless-stopped`。
- daemon 不再 `spawn` orig-tg；两者由编排定义为同 Pod 的两个容器或 daemon 容器内由 tini 托管。APP 壳在容器中不存在，`spawn_daemon_watchdog` 编译期按 feature flag 关闭。
- 端口/数据根/端点文件由编排注入（卷挂载 + env），取消本机端口扫描与进程枚举。

### 共用契约（跨形态）

- `/health` 身份判活（不变）。
- 前端只读"健康 + 连接态"，不感知谁在保活；`BootGate` 等健康即放行。
- 日志/trace 统一（容器 stdout vs 桌面文件），排障锚点一致。

## 5. 风险与代价

- 形态 B 需要 feature flag 区分编译、容器镜像、编排清单，是**新增产物**，不是修改现有桌面逻辑。
- 「单一 supervisor」要求桌面与容器二选一：同一部署里 APP watchdog 与编排重启同时启用会双拉起——需在规格里写死"容器形态强制关闭 APP watchdog"。
- BUG-663（第二所有者事故）是这条纪律的历史证据，容器化不得重演。

## 6. 待用户拍板（M4，M5 已推翻 B 的 supervisor 抽象）

> §9 M5 用户裁定后，B 的「抽象 supervisor 层」作废。当前真实可选：

| 选项 | 内容 | 代价 |
|---|---|---|
| A | 只修桌面形态的呈现误导 + 35s 冷启动，不碰容器化 | 最小 |
| C | 暂不改代码，仅本文留痕，等容器化方案明确再动 | 零；问题 A/B 继续存在 |
| D | 容器化真正到来时，仅把 APP 的拉起/探活/重启**实现手段**适配编排 API，管理者身份不变 | 到时再定；不现在做 |

**AI 建议**（供参考，非替用户决定）：问题 A（错误挂错对象）是纯呈现 bug，与架构无关，建议先修；容器化未定案前不动生命周期代码。

## 7. 变更记录

- 2026-12-05：用户质疑越权与容器化，M1–M4 落档；status=draft，等用户裁定方向。
- 2026-12-05 00:06：用户推演 APP→Daemon 管理者链成立、supervisor 冗余，M5 落档，推翻 M3/M4-B，§4 形态 B 的「换 supervisor」表述作废。

## 9. M5 裁定：APP→Daemon 管理者链成立，supervisor 是冗余概念（2026-12-05 00:06）

用户原话：「TG插件谁负责启动保活? APP->Daemon这个流程没有问题对吧? 那么APP相当于daemon之上的管理者有问题吗? 按照这个逻辑. supervisor什么的根本不需要吧?」

### 逐问结论

1. **TG 插件谁启动保活**：daemon。daemon 是 orig-tg 唯一所有者，`tg_start` 拉起、`tg_supervise` 巡检自愈（`main.rs` / `state.rs`）。
2. **APP→Daemon 流程有没有问题**：这个**管理者链本身没问题**——APP 拉起 daemon、运行期 watchdog 保活、显式 stop/restart 暂停，是单主人纪律的正确实现（`daemon-keepalive.md` / BUG-1037）。用户这次的「daemon 不可达」不是这条链错了，是**启动时序**（daemon 比 app 晚 35s，前端在窗口期探活）与**呈现**（daemon 错误挂进 tgService.lastError）两个问题，都属 defect，不是架构错误。
3. **APP 是 daemon 之上的管理者有没有问题**：没有问题。这正是设计意图——APP 存活期保证 daemon 可用，用户要的就是这个（BUG-1037 裁定原话「保活是 APP 的基础」）。
4. **supervisor 需不需要**：**不需要额外抽象**。M3 把"编排层 supervisor"说成容器形态的新主人是冗余概念——它与「APP 管理者」是同一角色，只是换了个名字。M4-B「抽象 supervisor 层」作废。

### 修正后的统一认知

- **管理者身份恒定**：daemon 之上是 APP（桌面）/ 等价的宿主管理者（容器），这个身份不因宿主形态改变。M3 §4 的「换主人 / 编排层 = 唯一 supervisor」表述作废。
- **容器化真正变的只有实现手段**：
  - 拉起：进程 `spawn` → 编排 API（create/run container）；
  - 探活：进程树 + `/health` → 编排 liveness/readiness probe 打同一个 `/health`；
  - 重启：`taskkill /T` + `ensure_daemon` → 编排 restart policy；
  - 端口：顺延扫描 → 编排注入。
- **单主人纪律不变**（BUG-663）：管理者只有一个；APP watchdog 与编排 restart 不得同时启用（避免双拉起）。
- **前端契约不变**：BootGate 等健康即放行；`known=false` 不承载 daemon 错误文案。

### 对 M1–M4 的影响

- M1（撤回越权）成立并加强：不仅不该默认架构，更不该凭空造一个"supervisor"抽象层。
- M2（容器化使进程树 watchdog 失效）成立，但结论收窄：**失效的是实现手段，不是管理者身份**。
- M3/M4-B 作废；M4-A/C 保留。

## 10. M6 评估：daemon 管 TG 是否越权（2026-12-05 00:10，待拍板）

用户原话：「TG 插件谁负责启动保活？…这里感觉有问题,是不是APP负责tg更好? 说说你的看法和评估问题. daemon应该只负责输出状态和核心功能. 当前都插件化路线了,daemon越权了吗? 还是说应该daemon集成插件? 或者专门的插件模块管理插件?」

### 10.1 事实（不掺判断）

1. **产品层已统一**：`PluginTable.tsx` 注释（BUG-1091）「内置 service（含 TG）、binary、`.ohplug` 注册表插件一律同表同列：状态/版本/来源/启停」；前端不按插件 id 分支。
2. **daemon 实现层分叉，两套并存**：
   - 通用通道：`restore_registry_plugins()` + `registry_plugin_watchdog()`（`state.rs:1467`，进程退出→按注册表重启，限频，只认 `kind=service`，"通用、不认插件 id"）；孩子存 `plugin_children: HashMap<String, Child>`。
   - TG 专用通道：`tg_start()` + `tg_supervise()`（`state.rs:1011`），`tg_enabled` 配置驱动，孩子是独立字段（不在 `plugin_children`），有自己一套 TG_SUPERVISE_INTERVAL / SPAWN_COOLDOWN / 链路断重启。
3. **内核可用性纪律**：`main.rs:362`「核心服务（下载内核）的可用性不得由可选插件（TG）的可用性决定」，`tg_start` 必须 spawn 不 await（BUG-448），失败只进 `tg_last_error`。
4. TG 与核心功能耦合极深：daemon 的 activity 聚合读 orig-tg 的任务端点（`activity.rs`）、媒体导入走 orig-tg（BUG-300）、数据根共享。TG 不是普通 sidecar。

### 10.2 三种方案评估（AI 看法，非拍板）

| 方案 | 做法 | 优点 | 代价 / 风险 |
|---|---|---|---|
| **甲：APP 负责 TG** | 把 tg_start/supervise 从 daemon 移到壳（与 daemon watchdog 并列） | 符合"daemon 只管核心"的直觉 | ① 三项深度耦合（activity 读任务/媒体导入/数据根）在 daemon 侧，APP 管 TG 后 daemon 仍依赖 TG ⇒ 跨进程依赖没消失，只是换了主人；② 无头/容器形态没有 APP，TG 无人管；③ 违背"内核不被可选插件拖垮"的现有隔离（APP 崩溃会连带 TG）；④ 前端/壳要新增 TG 生命周期代码，与 BUG-663 单主人纪律冲突 |
| **乙：daemon 集成插件（TG 纳入通用注册表通道）** | 取消 TG 专用通道，把 TG 做成 `kind=service` 的内置注册项，统一走 `registry_plugin_*` | 消除实现层双轨，产品层"同表同列"与实现层一致；新增插件零特例 | ① TG 深度耦合（数据根/任务端点/媒体导入）要抽象成通用 service 契约，工作量最大；② 通用 watchdog 只按进程存活判活，TG 的"链路断重启"逻辑要下沉为 TG 自己的健康检查；③ 回归面广（BUG-448/178/300/1218 等历史判据都要重验） |
| **丙：专门插件模块管理插件** | daemon 内抽一个 plugin manager 模块，统一收纳 TG 专用 + 通用注册两套，对外单一接口 | 保留 TG 特殊性的同时消除"散落在 state.rs/main.rs"的分散；渐进式，风险可控 | ① 又加一层抽象——需证明它不是 M5 撤回的 supervisor 式冗余；判据是它是否消除重复逻辑而非仅重命名；② 模块边界要写进规格，否则又变第三套 |

### 10.3 AI 倾向（供用户拍板参考）

- **不推荐甲**：TG 与 daemon 核心的数据耦合决定了"让 APP 管 TG"只是把管理者换位置，依赖方向没变，反而丢掉无头形态与现有隔离。
- **"daemon 越权"的准确诊断**：不是 daemon 管了插件这件事越权——插件生命周期本来就该由后端管（APP 管 daemon 同理）；真正的问题是**同类事物两套机制**（M6 事实 2），这是实现层分叉，不是职责越界。
- **倾向乙为终局、丙为过渡**：若目标是把插件化做干净，乙（TG 纳入通用通道）方向最一致；但代价大，可先用丙收敛分散代码、再评估乙。两者都需用户拍板，且都要规格先行 + 判据重写。
- **与 bug 修复解耦**：用户这次真正报的"daemon 不可达"是启动时序 + 呈现错位两个 defect（§9），与本节架构议题无关，不该被本节讨论吞掉。

### 10.4 待用户拍板

1. daemon 管插件（含 TG）这件事本身是否认可为正确职责？若认可 → 问题收敛为"两套机制合并"（乙/丙），不是"换主人"（甲）。
2. 若做合并，选乙（TG 纳入通用注册表）还是丙（抽 plugin manager 模块）？
3. 本节架构是否近期做？若否，先修 §9 的两个 defect，本节留档。

