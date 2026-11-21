---
status: active
scope: 全仓（tauri-shell 前端 / orig-daemon / orig-tg / 插件 / 壳退出 / WebView2 崩溃）——日志格式、落盘、可回溯调查规则
date: 2026-11-21
enforced-by: 用户裁定「后面我提问希望都可以通过日志找出问题；检查后端问题第一考虑从日志调查；日志格式、完善度、调查规则都需要补充完整」；BUG-1128；log-first-forensics-six-issues-2026-11-21.md
---

# 日志格式与调查规则标准（2026-11-21）

> **立项原因（用户 2026-11-20 六点报障第 6 点）**：「上面所有问题，应该通过日志可以清晰记录，
> 调查回溯。后面我提问希望都可以通过日志找出问题。你检查后端问题的时候也应该第一考虑从日志调查。
> 所以日志格式，完善度，调查规则都需要补充完整。」
> 取证实证（`decisions/log-first-forensics-six-issues-2026-11-21.md`）：六点报障里，
> `move-to-slot` / `item not in any episode` / `OOM` 在四个日志中**零命中** —— 这正是本标准要终结的状态。

## 1. 文件职责表（唯一真源）

| 文件 | 写入方 | 职责 | 格式 |
|---|---|---|---|
| `%APPDATA%/com.origadmin.orighub/logs/shell-client.log` | 壳 `append_client_log`（唯一写入口 `lib.rs::append_client_log`） | 前端面包屑：会话、用户动作、API 请求/响应、播放器生命周期、错误 | §2 统一行格式 |
| `%APPDATA%/com.origadmin.orighub/logs/orig-daemon.log` | daemon tracing + `daemon_log` / `AppState::push_log` | daemon 生命周期、API 错误（含业务 4xx/5xx）、写操作审计 | tracing fmt；`[tag] key=value` 结构化片段 |
| `%APPDATA%/com.origadmin.orighub/logs/orig-tg.log` | orig-tg tracing | TG 采集、代理、下载 | tracing fmt |
| `%APPDATA%/com.origadmin.orighub/logs/plugin-<id>.log` | 各插件 service | 插件运行期 | 由插件 manifest 约定；至少带时间戳 + level |
| `%APPDATA%/com.origadmin.orighub/logs/shell-exit.log` | 壳退出路径 | 壳进程干净退出留痕 | 单行 `clean exit` 或退出原因 |
| `%TEMP%/orighub-shell-trace.log` | 壳 watchdog | daemon 保活探测/恢复（`[watchdog]` 前缀） | `[watchdog] ...` |
| `%LOCALAPPDATA%/com.origadmin.orighub/EBWebView/Crashpad/reports/*.dmp` | WebView2 | 渲染进程崩溃 dump（二进制） | 关联规则见 §5 |

> **docker/非 Windows 环境**路径以运行时解析为准；禁止把本机绝对路径写进文档或 git-bug（数据脱敏）。

## 2. 统一行格式

前端 `shell-client.log` 每行：

```text
<ISO8601 UTC> [<sid>] <event> {<结构化 JSON 字段>}
```

- `<sid>`：会话 id（`appTrace.ts::randomSid`），同一次 APP 启动内所有事件共享。
- `<event>`：稳定事件名，点分小写（如 `move-slot.fail`、`video.src`、`session.abnormal-end`）。
- 结构化 JSON：**必带可检索字段**——
  - API 类：`reqId`（请求 id）、`status`、`code`（后端稳定 code）、`message`；
  - 播放器类：`item`、`t`、`readyState` 等；
  - 用户动作类：动作名 + 受体 id。

daemon 业务错误行格式（新增写操作/错误必须遵守）：

```text
[<tag>] <level> <key>=<value> ...   // 例：[move-to-slot] 409 item-not-in-any-episode item=… targetSeries=… season=… ep=…
```

## 3. 稳定错误码（code）

- **业务前置条件失败一律 4xx + 稳定 code**，禁止用 500 + DB 内部文案外抛。
  - 已落地：`item-not-in-any-episode`（重归孤儿条目，409）、`move-slot-conflict`（改槽位冲突，409）。
  - 命名：小写连字符、语义化、不含 item id 等动态值。
- 后端 `ApiError::with_code(status, code, msg)` 输出 `{"error": msg, "code": code}`；
  前端 `request` 把 `code`/`status` 附到抛出的 Error 上（`api/media.ts`），供 trace 与 toast 检索。
- 用户可读：code 对应的 message 必须是人话中文（zh-CN）/英文（en-US），不含 `API misuse` 等 DB 术语。

## 4. 必须落 trace 的事件（完善度清单）

| 类别 | 事件 | 最低字段 |
|---|---|---|
| 会话 | `session.start` / `session.abnormal-end` | sid、时间、lastEvents |
| 用户动作 | `user-action` | action、targetId |
| API | `<api>.request` / `<api>.ok` / `<api>.fail` | reqId、端点、status、code、message |
| 播放器 | `video.src` / `video.waiting` / `video.error` / `video.halt` / `video.fallback` / `video.ended-premature` / `video.unmount-cleanup` | item、t、readyState、paused、isConnected、reason |
| 调试动作 | `debug.toggle`（已落地，BUG-1112/1128） | source（key-d/context-menu/button）、open、item、readyState |
| 崩溃 | `window.error` / `window.unhandledrejection` / `memory.pressure`（已落地，BUG-1112） | message、stack、sid、usedMB、limitMB、ratio |

> **`memory.pressure` 落地说明（BUG-1112）**：`PlayerDebugOverlay` 每秒用
> `performance.memory` 采 JS heap，`used/limit ≥ 0.85` 时节流写一条 `memory.pressure`
> （含 usedMB/limitMB/ratio），面板同步显示 heap。非 Chromium 无 `performance.memory`
> 时不采样、不编数字。这让「点调试 OOM 崩溃」从黑盒变成有 heap 曲线的可查事件。
>
> **仍存缺口（BUG-1128）**：统一 request id 目前只在 `moveItemToSlot` 一条链落地；
> Crashpad dump 关联键尚未实现。新增写 API 时按 §4 补齐，
> 不要求一次性回填全部历史接口，但**本轮报障涉及的链路必须可查**。
>
> **L8 修正（BUG-1112，2026-11-21）**：`debug.toggle` 从 `setDebug` updater 内移到事件处理器，
> 并用 `debugRef` 同步状态——渲染期副作用在 StrictMode 下会被双调用，日志里出现同一毫秒两条
> 重复 `debug.toggle` 即此因。调试面板改为常驻挂载 + `visible` gate：隐藏时零请求、零 heap
> 采样、零 `setTick` 重渲染、零 rVFC 帧记录，快速连点只切 CSS，不再重挂 4 个 effect。

## 5. 崩溃关联规则

硬崩溃时渲染进程内日志来不及写，靠三处痕迹对齐：

1. `shell-client.log` 最后一条带 `<sid>` 的事件（崩溃前动作）。
2. `shell-exit.log`：`clean exit` = 壳正常退；缺失/异常 = 非正常结束。
3. Crashpad `*.dmp` 的 mtime：与 trace 最后事件时间在数秒内 ⇒ 同一崩溃。

会话异常结束时 `appTrace` 会补 `session.abnormal-end`（含上次会话最后 40 条），是"读日志找原因"的第一入口。

## 6. 调查 runbook（以后提问先照此做，再下结论）

1. **先按时间窗 grep 全部日志**，关键字取报错原文里的稳定片段（如 `move-to-slot`、`OOM`、稳定 code）。
2. **按 `<sid>` 串起同一次会话**的所有前端动作。
3. **有 `reqId` 的 API 链**：从 `.request` → `.ok`/`.fail` 读 status/code/message；code 对应 §3 语义。
4. **前端无痕 → 查 daemon/tracing**：请求是否到达后端、返回什么状态码。
5. **崩溃类**：查 `shell-exit.log` 是否 clean exit + Crashpad dump 时间，与 trace 最后一条对齐（§5）。
6. **仍无痕 → 这就是日志缺口**：记入 `decisions/log-first-forensics-six-issues-2026-11-21.md` 对应条，
   先补埋点再复现。**禁止用"日志没写所以没问题"下结论。**

## 7. 判据

- 任一新报障，按 §6 跑一遍能给出「日志能证明 / 不能证明」两条结论 ⇒ 达标。
- 反向证伪：去掉某链路的 trace 埋点，runbook 查不到该链 ⇒ 判红（`verify_bug1127_1128_moveslot_error_trace.cjs` 已覆盖 move-slot 链）。

## 8. 变更记录

- 2026-11-21：立标准。文件职责表、统一行格式、稳定 code、必落事件清单、崩溃关联、调查 runbook。
  BUG-1128 落下 move-slot 链 reqId + code + trace 与取证档；OOM 事件/Crashpad 关联键为后续缺口，随 P3/P4/P5 复现补齐。
