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
ref: docs/standards/module-spec.md；git-bug BUG-654 / BUG-1217；tauri-shell/src/shell/BootGate.tsx；tauri-shell/src-tauri/src/lib.rs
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
| TG 插件 ffmpeg warm-up | `orig-tg.log`: `ffmpeg probe warm-up finished in 1399-1510ms` | 每次 1.4–1.5s（并行于 daemon，但拖 TG 可用） |

### 2.3 关键判定

- **用户说的"变慢"属实且可量化**：从 306ms 到 8–15 秒，是 daemon 就绪变慢，不是 webview。
- **不是单点回归**：没有某一笔提交把 306ms 改成 15s，是多轮功能迭代累积（媒体库独立、BUG-304/309 对账、transcode scheduler、ffmpeg warm-up）逐层塞进启动路径。
- **热启动无感**：`session.start → boot: daemon ready ≈ 0.0s`（daemon 常驻复用），所以只有冷启动/重启引擎时明显。

## 3. 日志覆盖与缺口

| 阶段 | 现状 | 缺口 |
|---|---|---|
| process start / config loaded / bound / state built | 有（`main.rs:184/205/`bind`/410` 的 `stage()`） | 只有 4 个点，粒度太粗 |
| state built 内部（store open / filing / refcount / scheduler） | **无** | 无法回答"8 秒卡在哪一项"，只能靠外部日志间接推断 |
| ffmpeg warm-up | 有（tracing INFO，1.4–1.5s） | 不在 daemon 日志里，跨文件对照 |
| 前端 `init()` 各请求耗时 | 无 | `trace('boot: daemon ready')` 只有时点、无耗时 |
| shell-client.log 健康度 | 被一条**递归嵌套**的 `session.abnormal-end` 日志污染（17MB / 23764 行，单行内 lastEvents 层层嵌套 boot 事件） | 日志膨胀本身影响可观测性，需限制嵌套深度 |

## 4. 是否需要 / 能否优化（可，按收益/风险排序）

| 优先级 | 优化项 | 代码落点 | 预期收益 | 风险 |
|---|---|---|---|---|
| P0 | **补分段计时**：在 store open / BUG-304 / BUG-309 / scheduler 前后各加 `stage()`，先让"卡在哪"可观测 | `main.rs:240-410` | 0 收益但解锁后续所有优化 | 极低 |
| P1 | **BUG-309 refcount 改为增量/延迟**：启动时只标记待对账，后台任务算，不挡 `/health` | `orig-media/src/store.rs` recount 调用点 + daemon 后台任务 | 省最多（每次 1233 行全量重算） | 中（须保证对账语义不变、读取端只读标记） |
| P1 | **BUG-304 filing 移出启动路径**：与 1035 对账任务合并，后台做 | 同上 | 省一次全表扫 | 中（与既有对账设计耦合） |
| P2 | **ffmpeg warm-up 异步化**：TG 就绪不等探测完成，首用再探 | `orig-tg/src/transcode` warm-up 调用点 | 1.4–1.5s（TG 可用提前） | 低-中 |
| P2 | **`/health` 提前 serve**：state 构建完成前先起一个只应答 `/health` 的轻量服务，让 BootGate 放行、重活后台继续 | `main.rs:410` 附近 | 用户感知从 8-15s 降到 <1s | 中（须防止"放行后首屏请求打到未就绪的 state"——BootGate 的 `init()` 依赖 downloads/config，需保证这两路先就绪） |
| P3 | **shell-client.log 嵌套深度上限**：`session.abnormal-end` 的 lastEvents 只保留最近 N 条、不递归嵌入前一条的 lastEvents | 壳日志写入点 | 日志体积/可观测性 | 低 |

**不建议**：把 daemon 改回串行等 webview（BUG-654 已否）；为提速跳过 BUG-304/309 的对账语义（数据一致性优先）。

## 5. 方案建议（待拍板）

1. **先做 P0**（分段计时），一轮 release 拿到"8 秒到底花在哪"的精确分布，再决定 P1/P2 的投入。
2. P1（refcount/filing 后台化）与 BUG-1035 的对账任务同一套机制，建议合并立项，避免两套后台对账。
3. P2 的 `/health` 提前 serve 需先满足一个硬约束：BootGate 放行后的 `init()` 两组请求必须已能正确应答，否则会把"慢"换成"Failed to fetch"（正是 BUG-707 修掉的问题）。

## 6. 讨论节点台账

| 节点 | 结论 | 落点 | 时机 / 原话 |
|---|---|---|---|
| `M1` | 启动慢 = daemon `state built` 从 306ms 涨到 8-15s，非 webview；热启动无感 | 本文 §2；BUG-1217 | 2026-12-01 用户「之前速度很快，现在变得很慢」 |
| `M2` | 现有日志只有 4 个 stage、state 内部无分段 ⇒ 先补计时再优化 | 本文 §3/§5 P0 | 2026-12-01 用户「这部分是否有日志记录？」 |
