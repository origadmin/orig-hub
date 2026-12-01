---
status: draft
topic: governance
module: engine+shell
date: 2026-12-01
decided-by: —
decided-at: —
landed-in: 无（本轮只做查证 + 方案，未改产品代码）
superseded-by: —
scope: 「正在启动 OrigHub」冷启动变慢的分段耗时、根因、可优化项与日志缺口分析（BUG-1217）
enforced-by: 待用户拍板后由分段计时判据与启动门禁落地
ref: docs/standards/module-spec.md；git-bug BUG-654 / BUG-866 / BUG-1217；tauri-shell/src/shell/BootGate.tsx；tauri-shell/src-tauri/src/lib.rs；download-engine/crates/orig-media/src/routes.rs::warm_ffmpeg_config；download-engine/crates/orig-daemon/src/main.rs:386-405
---

# 启动时序变慢分析与方案（BUG-1217，2026-12-01）

## 0. 用户要求（原文）

> 关于「正在启动 OrigHub」的启动时序，之前速度很快，现在变得很慢。哪些地方卡了？用时多少？原因是什么？是否需要优化，能不能优化？这部分是否有日志记录？根据这些需求整理下方案。

## 1. 启动完成的定义（先厘清判据）

「正在启动 OrigHub」= `BootGate.tsx:184` 的 `t('boot.title')`，在 `phase.kind !== 'ready'` 时显示。放行条件（`BootGate.tsx:111-155`）是**串行三步**：

1. `ensureDaemonReady()`（壳侧 35s 上限、3 次有界重试，`lib.rs` `spawn_daemon_detached`）；
2. `daemonStatus()` + `setDaemonPort`（失败非致命，`BootGate.tsx:122-130`）；
3. `init()` = SSE 连接 + `GET /api/downloads` + `GET /api/config`（`useStore.ts:615-`），之后才 `setPhase('ready')`。

⇒ **启动画面的消失时点 ≈ daemon 能应答 `/health` + 前端首屏两组请求完成**。TG 会话态、媒体库深扫描**不是**放行前置（BUG-1096 已把 `refreshTgState` 改成有界退避、不 await）。

## 2. 分段耗时（真实日志，非估算）

### 2.1 历史基线 vs 现状

| 阶段 | BUG-654 时代（代码注释留痕） | 现状（2026-12-01 实测） | 变化 |
|---|---|---|---|
| daemon 本体就绪 | **306ms** | **7.6–15.3 秒**（`state built`） | **+25–50 倍** |
| webview 冷启动 | 20s+（与 daemon 并行，不占启动关键路径） | +1250ms（setup hook，webview 创建） | — |
| 壳 `ensure_daemon` ready | — | 8838ms（release 日志 `ready on 19786 after 8838ms`） | 随 daemon 变慢 |
| 前端 `init()` | — | 不在 daemon 关键路径；`session.start → boot: daemon ready` 热启 ≈ 0.0s | — |

**daemon `state built` 8 次采样**（`daemon.console.log`）：`8320 / 10153 / 8803 / 12115 / 9567 / 15285 / 10292 / 7614 ms`。其中 config loaded 0–2ms、bound 3–7ms ⇒ **耗时几乎全在 state 构建**。

### 2.2 state built 内部（塞进关键路径的重活）

按 `main.rs:179-410` 启动顺序，在 `stage("state built")`（:410）之前完成：

| 重活 | 证据 | 量级 |
|---|---|---|
| orig-media `Store::open` 独立媒体库 | `[daemon] media store opened at .../media_library.db` | 2109 items / 141GB 索引（`media/stats`） |
| BUG-304 episodic filing | `[store] BUG-304: filed 0/18 ... (384 non-episodic left)` | 每次启动扫全表 |
| BUG-309 blob refcount recount | `[store] BUG-309: recounted blob refcounts (1233 blob row(s))` | 每次启动全量重算 |
| transcode scheduler + repair loop | `[daemon] media transcode scheduler + repair loop started` | 启动即跑 |
| daemon 侧 ffmpeg 能力预热（BUG-866） | `orig-media/src/routes.rs::warm_ffmpeg_config`；`orig-daemon/src/main.rs:386-405` 的 `tokio::spawn` + 3s 延时；`daemon.console.log` 实测 1393–2370ms | **不在 `state built` 关键路径**：预热在路由构建前 spawn，3s 后异步跑；解决的是「首次点播放 4.5s 首帧」而非 BootGate 放行 |

### 2.3 关键判定

- **用户说的"变慢"属实且可量化**：从 306ms 到 8–15 秒，是 daemon 就绪变慢，不是 webview。
- **不是单点回归**：没有某一笔提交把 306ms 改成 15s，是多轮功能迭代累积（媒体库独立、BUG-304/309 对账、transcode scheduler）逐层塞进启动路径。ffmpeg 预热不在此列：它已异步化，且有独立 3s 延时避开启动负载。
- **热启动无感**：`session.start → boot: daemon ready ≈ 0.0s`（daemon 常驻复用），所以只有冷启动/重启引擎时明显。

## 3. 日志覆盖与缺口

| 阶段 | 现状 | 缺口 |
|---|---|---|
| process start / config loaded / bound / state built | 有（`main.rs:184/205/`bind`/410` 的 `stage()`） | 只有 4 个点，粒度太粗 |
| state built 内部（store open / filing / refcount / scheduler） | **无** | 无法回答"8 秒卡在哪一项"，只能靠外部日志间接推断 |
| ffmpeg warm-up | 有（`daemon.console.log` tracing INFO，1.4–2.4s） | 与 4 个 `stage()` 不同流，不能计入 `state built`；只需在分段计时中单独标一行，避免再次误判 |
| 前端 `init()` 各请求耗时 | 无 | `trace('boot: daemon ready')` 只有时点、无耗时 |
| shell-client.log 健康度 | 被一条**递归嵌套**的 `session.abnormal-end` 日志污染（17MB / 23764 行，单行内 lastEvents 层层嵌套 boot 事件） | 日志膨胀本身影响可观测性，需限制嵌套深度 |

## 4. 是否需要 / 能否优化（可，按收益/风险排序）

| 优先级 | 优化项 | 代码落点 | 预期收益 | 风险 |
|---|---|---|---|---|
| P0 | **补分段计时**：在 store open / BUG-304 / BUG-309 / scheduler 前后各加 `stage()`，先让"卡在哪"可观测 | `main.rs:240-410` | 0 收益但解锁后续所有优化 | 极低 |
| P1 | **BUG-309 refcount 改为增量/延迟**：启动时只标记待对账，后台任务算，不挡 `/health` | `orig-media/src/store.rs` recount 调用点 + daemon 后台任务 | 省最多（每次 1233 行全量重算） | 中（须保证对账语义不变、读取端只读标记） |
| P1 | **BUG-304 filing 移出启动路径**：与 1035 对账任务合并，后台做 | 同上 | 省一次全表扫 | 中（与既有对账设计耦合） |
| — | ~~ffmpeg warm-up 异步化~~ **撤回**：当前已是 `tokio::spawn` + 3s 延时，且不在 `state built` 关键路径 | `orig-daemon/src/main.rs:386-405`、`orig-media/src/routes.rs::warm_ffmpeg_config` | 0（不是启动优化项） | 若未来真机日志显示 warm-up 阻塞首次播放，再按「首用 single-flight + 进程内缓存」单独评估 |
| P2 | **`/health` 提前 serve**：state 构建完成前先起一个只应答 `/health` 的轻量服务，让 BootGate 放行、重活后台继续 | `main.rs:410` 附近 | 用户感知从 8-15s 降到 <1s | 中（须防止"放行后首屏请求打到未就绪的 state"——BootGate 的 `init()` 依赖 downloads/config，需保证这两路先就绪） |
| P3 | **shell-client.log 嵌套深度上限**：`session.abnormal-end` 的 lastEvents 只保留最近 N 条、不递归嵌入前一条的 lastEvents | 壳日志写入点 | 日志体积/可观测性 | 低 |

**不建议**：把 daemon 改回串行等 webview（BUG-654 已否）；为提速跳过 BUG-304/309 的对账语义（数据一致性优先）。

## 5. 方案建议（待拍板）

1. **先做 P0**（分段计时），一轮 release 拿到"8 秒到底花在哪"的精确分布，再决定 P1/P2 的投入。
2. P1（refcount/filing 后台化）与 BUG-1035 的对账任务同一套机制，建议合并立项，避免两套后台对账。
3. P2 的 `/health` 提前 serve 需先满足一个硬约束：BootGate 放行后的 `init()` 两组请求必须已能正确应答，否则会把"慢"换成"Failed to fetch"（正是 BUG-707 修掉的问题）。

## 6. M3：ffmpeg 预热项纠正（2026-12-01）

用户追问「ffmpeg 预热异步化是什么？为什么启动要检查这个？ffmpeg 不是插件吗？」后，按当前源码重新取证，撤回上一版把该项写成启动优化 P2 的表述：

| 问题 | 核实结论 | 证据 |
|---|---|---|
| 预热是什么 | 一次性跑 `ffmpeg -hwaccels` / `-encoders` / `nvidia-smi` / WMI，算出本机可用的硬解/硬编后端，把结果放进 `FFMPEG_SNAPSHOT` 进程内 epoch 缓存；探测失败不写缓存，下次请求重试 | `orig-media/src/routes.rs::warm_ffmpeg_config`、`::ffmpeg_config` |
| 为什么要做 | BUG-866 实测冷条目首次点播放的首帧 4505ms 中约 4.5s 是一次同步探测；预热把这笔钱从「用户点播放那一刻」挪到服务起来后的后台 | 同上函数注释；`daemon.console.log` 历史 warm-up 行 |
| 是否已异步 | **已是**：`orig-daemon/src/main.rs:386-405` 用 `tokio::spawn` 起任务，并先 `sleep(3s)` 避开 monitor 首扫/hash backfill 与 `PROBE_TIMEOUT=5s` 撞车 | 源码原文 |
| 是否拖慢启动 | 否。它在 `stage("state built; serving /health from here")`（:410）之前被 spawn，但**没有 await**；BootGate 等的是 `/health` + 首屏两组请求，不等 warm-up | `main.rs:386-410`；本文 §1 |
| ffmpeg 是不是插件 | 它是 daemon `PLUGINS` 常量里的 `kind="binary"` 能力（`id=ffmpeg`、`proxy_support=none`），出现在设置页/受管二进制探测中；**不是** `plugins.toml` 里的 service 插件，不走 spawn/watchdog/代理生命周期 | `orig-daemon/src/routes.rs:1809-1819,2029-2054` |

⇒ 结论：本项不再列为启动优化。它是**播放首帧延迟优化**，且当前实现已异步。启动慢的继续处置对象只剩 `state built` 内部的 media store open、BUG-304 filing、BUG-309 refcount、transcode scheduler 等；日志侧只需在分段计时里把 warm-up 单列，防止再次把它误算进启动耗时。

## 讨论节点台账

| 节点 | 结论 | 落点 | 时机 / 原话 |
|---|---|---|---|
| `M1` | 启动慢 = daemon `state built` 从 306ms 涨到 8-15s，非 webview；热启动无感 | 本文 §2；BUG-1217 | 2026-12-01 用户「之前速度很快，现在变得很慢」 |
| `M2` | 现有日志只有 4 个 stage、state 内部无分段 ⇒ 先补计时再优化 | 本文 §3/§5 P0 | 2026-12-01 用户「这部分是否有日志记录？」 |
| `M3` | 「ffmpeg warm-up 异步化」表述撤回：真实落点是 daemon 侧 `orig-media::routes::warm_ffmpeg_config`，已 spawn + 3s 延时，不在启动关键路径；ffmpeg 是 binary 能力不是 service 插件 | 本文 §6；`main.rs:386-405`；`routes.rs:9546-9587` | 2026-12-01 用户「ffmpeg 预热异步化是什么？为什么启动要检查这个？ffmpeg不是插件吗？」 |
