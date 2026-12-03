---
status: implemented
topic: ux
module: shell
date: 2026-11-16
decided-by: 用户（2026-11-16「保活是 APP 的基础，不能应用开着好好地，但是服务挂了吧？那 APP 的作用是什么？」）
decided-at: 2026-11-16
landed-in: tauri-shell/src-tauri/src/lib.rs（DaemonState.watchdog_pause_until、spawn_daemon_watchdog、watchdog_should_recover、stop/restart 暂停）；tauri-shell/src/api/useDaemonWatchdog.ts；i18n daemon.autoRestarted
superseded-by: —
scope: APP 存活期对 orig-daemon 的运行期可用性监管（保活 / 自愈 / 可观测），不覆盖首次拉起（BootGate/early ensure_daemon）与 orig-tg 的托管（daemon 独占）
enforced-by: 改动 daemon 生命周期、看门狗、stop/restart 语义前先对齐本规格
ref: docs/standards/module-spec.md；docs/design/decisions/plugin-system-roadmap-2026-10-29.md（单主人纪律）；AGENTS.md §1（常驻引擎）；BUG-1037；BUG-671；BUG-663
---

# daemon 运行期保活（BUG-1037）

> **用户裁定（2026-11-16）**：保活是 APP 的基础。应用开着、daemon 却在运行期挂掉，
> 前端每个请求 `Failed to fetch`、用户只能重开 APP —— 这是不可接受的。
> 本规格把「APP 存活期 daemon 必须可用」写成硬约束，补齐 roadmap
> `roadmap-hybrid-and-p1-2026-10-27.md` §5 缺口 2 当年提出但未落地的崩溃监管。

## 1. 模块定位与边界

- **职责**：APP 进程存活期间，周期性探活 daemon；连续不可达时自动恢复并留痕、提示用户。
- **不属于本规格**：首次冷启动拉起（`BootGate` + `setup` 的 early `ensure_daemon`）；
  orig-tg 托管（daemon 独占，见 `main.rs::tg_supervise`）；daemon 端口顺延（BUG-178/707）。
- **单主人纪律**（沿用 BUG-663/BUG-671）：daemon 只有一个所有者 = 本壳；保活只在壳内实现，
  **禁止**恢复外部计划任务看门狗（那正是 BUG-663 的第二所有者事故）。
- **不变量**：保活不得制造第二份 daemon、不得误杀健康实例、不得与用户显式 stop/restart 对着干。

## 2. 状态显示清单

| # | 显示项 | 数据来源 | 显示条件 | 异常态 |
|---|---|---|---|---|
| 1 | 引擎连接态（底栏唯一指示） | `connState.ts::resolveConnState(connected, daemonAlive)` | 恒显 | `daemonAlive=false → offline`；watchdog 恢复后 5s 轮询自动翻回 live |
| 2 | 引擎被自动拉起的一次性提示 | Tauri event `daemon-watchdog-recovered` | watchdog 恢复成功后 emit 一次 | toast `daemon.autoRestarted`；不常驻、不累积 |
| 3 | 看门狗内部轨迹 | `%TEMP%/orighub-shell-trace.log` | 始终写（append） | `[watchdog]` 前缀；`[watchdog] recovery OK/FAILED` 是排障锚点 |

## 3. 渲染规范

- 提示只走全应用唯一 toast 通道（`useStore.setToast`），不新造浮层、不改底栏布局。
- 文案 zh-CN / en-US 同步；不写「引擎崩了」这类制造恐慌的措辞，用「曾意外中断，已自动恢复」。
- 事件监听只在 Tauri 宿主注册（`isTauri()`），组件卸载时释放（返回 unlisten）。

## 4. 数据来源与接口

- **探活**：`lib.rs::daemon_alive_on(port)` —— `GET /health` 200 **且 JSON 带 daemon 身份**
  （`status=ok` + `version` + `build` + `startedAt`；BUG-1260）。不能只看 200：orig-tg 的
  `/health` 也回 `{"status":"ok"}`，旧实现会把 19787 上的 TG 误判为 daemon、先杀 TG 再拉
  引擎，用户看到「正在启动 OrigHub / 等待下载引擎就绪…」长时间不消失。端口经
  `resolve_daemon_port()` 以端点文件为真源。
- **新进程就绪**：`daemon_ready_on(port, spawned_at_ms)` 在身份判活之上再要求
  `health.startedAt >= 本次 spawn 时刻`，防止端口上残留的旧 daemon 被当成刚拉起的新实例
  （stale 替换死循环；BUG-1260）。
- **恢复**：`lib.rs::ensure_daemon(app, state)` —— 复用 spawn 锁（`DaemonState.spawn`）、
  健康判定（已活就复用）、端口占用者判定（判不出不杀），是唯一恢复出口，watchdog 不自己 spawn。
- **显式暂停**：`stop_daemon` / `restart_daemon` 写 `DaemonState.watchdog_pause_until = now + 30s`。
- **事件**：`app.emit("daemon-watchdog-recovered", {at, reason})`；前端 `useDaemonWatchdog.ts` 监听。

## 5. 更新频率与刷新模型

- 巡检间隔 `WATCHDOG_POLL = 5s`（线程 `sleep`，随壳退出而终止）。
- 连续失败阈值 `WATCHDOG_FAIL_THRESHOLD = 3`（≈15s 持续不可达才恢复），抗重启抖动。
- 显式暂停窗口 `WATCHDOG_PAUSE_AFTER_EXPLICIT = 30s`。
- 恢复尝试后无论成败都清零计数（daemon 真起不来时不每 5s 骚扰，下一轮重新累计）。
- 前端连接态沿用既有 5s 兜底轮询（`data-refresh.md`），不为保活新增轮询链。

## 6. 状态语义与判据

- **恢复判据（纯函数 `watchdog_should_recover(failures, paused)`）**：
  `!paused && failures >= 3` 才恢复；缺一不可。
  - 暂停窗口内**永不**恢复（反向证伪：显式停掉的服务不许被拉起）；
  - 失败未达阈值**不**恢复（抗抖动，避免与 daemon 自身重启打架）。
- **无第二份**：恢复只走 `ensure_daemon`，它先用 `/health` 判活、已活即复用；spawn 锁串行化并发入口。
- **不误杀**：沿用 `ensure_daemon` 的三态 owner 判定（判不出按复用处理）。
- **可观测**：每次探测状态变化与恢复动作都写 trace；恢复成功 emit 一次事件。

## 7. 验收判据

1. `cargo test watchdog_tests` 全绿：`recover_only_after_consecutive_threshold` +
   `paused_never_recovers_even_at_threshold`。
2. 反向证伪：把 `watchdog_should_recover` 改成 `true` ⇒ 两条测试必须 FAIL（exit≠0），证明判据非摆设。
3. `tsc --noEmit` 零错误；toast 文案双语存在。
4. 真机（用户 GUI 终验）：APP 运行中用任务管理器结束 `orig-daemon.exe` ⇒ 约 15s 后引擎自动恢复、
   底栏连接态由 offline 翻回 live、出现一次「已自动恢复」提示；trace 有 `[watchdog] recovery OK`。
5. 显式停止判据：设置里点「重启引擎」或调用 `stop_daemon` ⇒ 30s 内 watchdog 不得自动拉起。
6. 无第二份：恢复前后 `netstat -ano | findstr <port>` 同一时刻只有一个 LISTENING；spawn 锁保证。

## 8. 变更记录

- 2026-11-16：用户裁定「保活是 APP 基础」，本规格前置落地；BUG-1037。
  `lib.rs` 增 watchdog 线程 + 暂停窗口 + 纯判据函数 + 2 单测（含反向证伪）；前端增事件监听 toast。
