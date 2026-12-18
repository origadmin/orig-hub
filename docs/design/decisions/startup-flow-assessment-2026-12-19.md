---
status: draft
topic: governance
module: engine+shell
date: 2026-12-19
decided-by: —
decided-at: —
landed-in: 无（本次只做评审与方案，不改启动链代码）
superseded-by: —
scope: Tauri 壳 → orig-daemon → orig-tg → BootGate 的启动链，以及 hub.py dev/release 管理脚本的就绪判定、可观测性与冷启动性能；不含立即实施代码修复
enforced-by: scripts/check-multi-review.py（五节 / 三视角 / 根因归一 / 实质选项）
ref: docs/standards/multi-review.md；docs/design/specs/boot-stage-timing.md；docs/design/specs/daemon-keepalive.md；docs/bugs/CONFIRM.md §六十八/§六十九；docs/design/decisions/startup-slowness-deep-dive-assessment-2026-12-19.md（深度归因）；tauri-shell/src-tauri/src/lib.rs；download-engine/crates/orig-daemon/src/main.rs；scripts/hub.py；scripts/dev_services.py
created: 2026-12-19
---

# 启动流程专项评估与 Review（2026-12-19）

> 结论先行：产品桌面双击启动链本身健康，但自动化侧的 `release run/status` 会把「壳进程存在」当成「整栈就绪」，并且 daemon 冷启动的 31.551s 仍全部落在 `state built`。优化空间集中在**就绪契约 / 失败分类 / 验证分层**三处，TG 与 ffmpeg 预热不是当前瓶颈。

## 1. 触发

用户原话：「进行启动流程评估和Review,看下还有没有优化空间.」——命中多人评审规则 T4（用户显式要求 Review）。

直接证据：

- BUG-1388 出 bin 后，agent 会话内 `hub.py release run` 出现壳 UP、`/api/config` 与 `/api/tg/health` 均 000，`orighub-release.log` 记录 `[spawn_daemon] pid=... exited early: exit code: 5 after ~930ms`（`docs/bugs/CONFIRM.md:1307`）。
- 用户桌面双击同一 `bin/orig-hub.exe` 后，app/daemon/tg 三进程 UP，`/api/config=200`、`/health=200`、`/api/tg/health=200`；daemon 日志为 `[daemon][boot] +31551ms state built`、`[orig-daemon] pid=46180 listening on 127.0.0.1:19786`、`[tg][boot] orig-tg listening on 127.0.0.1:19787 after 612ms`（`CONFIRM.md:1314`）。
- 同一哈希 daemon 经 `hub.py dev start --no-vite` 可在 dev 端口 29786 正常启动；exit 5 收敛为 agent job 启动环境问题，不是 bin 缺陷（`CONFIRM.md:1309/1316`）。
- 历史基线：daemon `state built` 曾为 306ms，2026-12-01 实测为 7.6–15.3s（`boot-time-regression-analysis-2026-12-01.md §2`）；本次桌面实测进一步到 31.551s，说明冷启动性能仍有实质优化空间。

## 2. 多视角评估结论

### 2.1 V1 领域设计视角：启动链的真实边界与瓶颈位置

- **首发拉起是并行链，不是串行等 webview**：`lib.rs:1385` 进入 setup，`lib.rs:1428` 起 early `ensure_daemon`，`lib.rs:1449` 起 watchdog；webview 创建与 daemon 拉起并行。用户看到的启动耗时不会由「webview 先起来才拉 daemon」造成。
- **`/health` 是 readiness，不是 liveness**：daemon 在 `main.rs:226-236` 先 bind socket 并写端点文件，但直到 `main.rs:427-428` 构造完 Router 才打印 `state built; serving /health from here`，`main.rs:454` 才真正 `axum::serve`。因此 socket 已存在不等于 HTTP `/health` 可用；壳等待 `/health` 是正确的 ready 语义，不能改成「端口能连就算起好」。
- **31.551s 落在 `state built`，不是 TG/ffmpeg**：`main.rs:239-358` 在 ready 前串行做 TaskStore、MediaStore、`Store::open`、share restore、registry plugin restore、transcode scheduler；`main.rs:372-380` 的 TG 启动是 `tokio::spawn`，`main.rs:413-421` 的 ffmpeg 预热也是 spawn + 3s 后异步执行。桌面日志中 TG 在 daemon 后 612ms 监听，反向证明 TG 不是那 31s 的来源。
- **agent 的 exit 5 与代码里的 ERROR_ACCESS_DENIED(5) 是两个层级**：`lib.rs:398-410` 处理的是 `cmd.spawn()` 返回 `raw_os_error()==5`，会去掉 `CREATE_BREAKAWAY_FROM_JOB` 重试；观测到的 `[spawn_daemon] pid=... exited early: exit code: 5` 来自 `lib.rs:582-589` 的 `child.try_wait()`，即**子进程已生成但早退**。当前错误文案只指向 `daemon.console.log`，而该场景日志没有任何 boot 记录，排障信息断点在这里。
- **优化判断**：领域上最值得做的不是「提速脚本」而是把 launch / alive / ready / app-ready 四个状态拆开；冷启动性能优化只应针对 `state built` 内的重活，且必须先由完整分段日志定位。

### 2.2 V2 规则 / 契约视角：缺的是启动就绪契约，不是再多一个日志

- **单一真源已有但未贯通**：daemon 侧 `/health` 带 `status/version/build/startedAt`，壳侧 `daemon-keepalive.md:47-54` 要求身份判定并加 `startedAt >= spawn 时间`；端点文件由 daemon 写入。这套是 daemon 就绪的单一真相源。
- **脚本层另有两套弱判据**：`scripts/hub.py:191-210` 的 `release_run()` 只做 `Popen` 后写 pid 文件并返回 0，不等 `/health`；`scripts/hub.py:304-314` 的 `release_status()` 用 `alive or exe` 判整栈 UP，所以「壳在、后端 000」会被打印为 `[UP] release(orig-hub.exe)`。这与 daemon 的 readiness 真源重复且更弱，违反 FCL R1/R3 的同型原则。
- **dev 与 release 的 owner 规则清楚但缺机器可读出口**：`hub.py` 文件头声明它是 dev/release 唯一进程管理者，`dev_services.py:223-252` 固定 `ORIG_TG_DATA`、CWD 与 DETACHED 标志；但没有一份契约写明「谁负责首拉、谁负责看门狗、谁可以 kill、ready 的最小 collection」。一旦跨到 agent job，判定只能靠人读日志。
- **最小契约应落在 spec，不硬塞 FCL feature contract**：FCL 管功能显示/动作/数据源（`00-STANDARD.md`），启动链不是 feature display。建议新增 `docs/design/specs/startup-flow.md`，沿用 R1（一个 ready 真源）、R2（状态从真源派生）、R3（偏离即失败）三条，明确 `launching / daemon-ready / app-ready / failed` 与失败分类码。
- **避免的假优化**：把 `/health` 提前到 state 完成前会破坏 BootGate 的 `init()`（依赖 `/api/downloads` 与 `/api/config`），等于把「慢」换成「Failed to fetch」；这与 `boot-time-regression-analysis-2026-12-01.md §5 P2` 的风险判断一致。

### 2.3 V3 验收判据视角：当前能证明桌面，不能证明自动化启动

- **真栈正例已经成立**：用户桌面双击后三进程与三个端点全绿（`CONFIRM.md:1314`），这是产品 bin 的最强证据；不需要用 agent job 的失败覆盖它。
- **自动化侧存在假绿**：`release_run()` 返回 0 只证明 `Popen` 成功；`release_status()` 在有 exe 时打印 UP；`check-delivery.py PASS` 只证明产物一致。三者叠加时，整栈不健康仍可通过交付链。
- **失败证据不完整**：exit 5 场景缺 `spawn flags / child exit status / data_dir / endpoint / log path / exe sha` 的同一次结构化留痕；`daemon.console.log` 无新增记录是结果，不是原因。判据必须能区分 `spawn-denied`、`child-exit-5`、`ready-timeout`、`unhealthy-existing-daemon` 四类，否则无法反证修复。
- **冷启动性能判据已具备骨架**：`boot-stage-timing.md §4` 定义了 11 个 daemon stage + 5 个 store stage，`verify_bug1217_boot_stage_timing.cjs` 有 teeth 反证；本次桌面日志只摘录了总时点，下一步优化前必须采集完整 stage 分布，禁止凭 31.551s 直接改代码。
- **必须分层验收**：L1 纯函数分类启动状态；L2 静态断言脚本不再把 exe 存在当 ready；L3 变异测试（去掉健康门、错分 exit 5、删字段）必 FAIL + exit 1；L4 桌面双击真栈三个端点 200；本主题没有 DOM 变更，不需要 L5 浏览器几何判据。

## 3. 根因归一

唯一根因是启动链缺少一份可机器验收的「就绪边界」契约：daemon 的 `/health + startedAt` 是真实 ready 源，但 `hub.py` 的 run/status、壳的早退文案、冷启动 stage 日志各自只描述一个侧面，于是「壳已启动」被当成「整栈可用」，agent job 的早退无法形成可分类证据，31s 的 `state built` 也无法在交付链中被量化拦截。TG 与 ffmpeg 预热不是这个根因的一部分。

## 4. 整体方案

| 层 | 动作 | 落点 | 不做什么 |
|---|---|---|---|
| 领域 | 把启动状态拆成 `launching / daemon-ready / app-ready / failed`，明确 daemon ready 必须由端点文件 + 带身份的 `/health` + `startedAt` 判定 | 新建 `docs/design/specs/startup-flow.md`；对齐 `daemon-keepalive.md §4` | 不把 socket bind 当 ready；不让 TG 决定内核 ready |
| 契约 | 写死四态转移、owner、超时、失败分类码与每类必带字段；`hub.py` 的 run/status 从同一 ready 真源派生 | `scripts/hub.py`、`docs/design/specs/startup-flow.md` | 不保留「exe 存在即 UP」的第二判据 |
| 可观测 | 早退错误同时落 `spawn_flags / breakaway_retry / child_exit_status / data_dir / endpoint / log_path / exe_sha`；冷启动采集完整 11+5 stage | `lib.rs::spawn_daemon_detached`、`daemon.console.log`、`boot-stage-timing.md §4` | 不把 agent job 失败写成产品缺陷 |
| 判据 | 按 L1–L4 建启动判据：分类纯函数、静态脚本断言、变异反证、桌面双击真端点；`--self-test` 必含反向 | 新判据脚本 + `tauri-shell/verify/MANIFEST.md` | 不用自证 mock 替代真 release 端点 |
| 性能 | 在完整 stage 分布出来后，才评估把 BUG-304 filing / BUG-309 refcount 等重活移出 ready 关键路径，且保持对账语义不变 | `orig-media/src/store.rs`、`orig-daemon/src/main.rs` | 不在没有分布数据时改启动顺序；不提前 serve `/health` |
| 文档 | 本评审档 + 启动规格 + 判据台账同步；实施后由用户选择是否出 bin | `docs/design/decisions/`、`docs/design/specs/`、`tauri-shell/verify/MANIFEST.md` | 不并入 BUG-1388 判据，BUG-1388 仍等用户按编号确认 |

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **A（推荐）** | 先做启动契约与验收硬化：新增 startup spec；`release run` 加有界健康门，`release status` 改三态（壳 / daemon / TG 分别显示）；早退错误字段化；补 L1–L4 判据。不改 `state built` 顺序 | 低风险、直接消除自动化假绿与 exit 5 无证据；不缩短 31s 冷启动 |
| **B** | 在 A 之后继续做冷启动性能：用完整 stage 分布锁定 TOP1 重活，再把 BUG-304/309 类对账移出 ready 关键路径，带语义不变判据 | 能真正减少用户等待；涉及数据一致性，必须先有分布与反向证伪 |
| **C** | 保持现状，只把桌面双击作为唯一 release 验收入口，agent 侧 `release run/status` 仅作提示 | 零改动；但自动化假绿继续存在，31s 冷启动和早退分类均无处置 |

推荐执行顺序：先 A，拿到可信的 run/status 与失败分类；随后用同一套判据采集完整 stage 分布，再决定是否进入 B。
