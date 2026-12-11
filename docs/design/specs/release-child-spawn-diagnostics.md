---
status: decided
topic: architecture
module: engine+daemon
date: 2026-12-08
decided-by: 用户（2026-12-08 报障「插件启动不了了…exit status: Some(5)」；既有 verifier-first 规则）
decided-at: 2026-12-08
landed-in: download-engine/crates/orig-daemon/src/state.rs；tauri-shell/verify/verify_bug1311_release_child_spawn.cjs
superseded-by: —
scope: release 世界由 orig-daemon 托管的所有子进程（首先 orig-tg）的启动可观测性与失败可行动性；不把 dev 栈的正常结果冒充 release 验收
enforced-by: 改动 daemon 子进程启动路径、TG 托管失败信息、release 交付前必须先对齐本规格
ref: docs/rules/verifier-first.md；AGENTS.md §1/§3.1；BUG-1311；BUG-1310（暴露窗口）
---

# release 子进程启动诊断与 TG 托管恢复（BUG-1311）

## 1. 现象与边界

release 用户双击 `bin/orig-hub.exe` 后，daemon 19786 可用，但托管的 `orig-tg.exe` 在 19787 上反复失败：

```text
orig-tg (...release\orig-tg.exe) exited without listening on 127.0.0.1:19787 (exit status: Some(5))
```

同一失败窗口里 ffmpeg / yt-dlp 的二进制探测也报 `exit code 5, empty stdout`，而同一二进制从交互式 shell 直接运行正常。
本规格覆盖「daemon 拉起子进程失败时，用户/AI 能否拿到可行动原因」以及「release TG 必须真监听 19787」两个契约。

**不属于本规格**：TG 消息入库、筛选、预览图、前端插件卡片样式；dev 栈 29786/29787 的正常路径只作对照证据。

## 2. 不变量

1. `status:ok` 与 `running:true` 只能由**真实监听**推导；`spawn()` 成功不是可用。
2. `unknown` 不能降级成 `clean`；失败必须保留原始退出码、注入路径与子进程 stderr 证据，禁止只报「未能启动」。
3. 失败诊断绝不携带 `ORIG_TG_API_ID` / `ORIG_TG_API_HASH` / 代理口令等凭据值；只记录非敏感路径、端口、退出状态、stderr 文本。
4. 判据不随实现改写：先按本规格写判据并在旧实现跑红，再改 daemon；反向装回旧写法必须 FAIL + exit 1。

## 3. 用户可观察契约

| # | 场景 | 必须观察到 |
|---|---|---|
| C1 | release 正常启动 | `/api/config` 中 `plugins[id=tg].running=true`、端口为 19787、`lastError` 为空；`GET http://127.0.0.1:19787/health` 200 `{"status":"ok"}` |
| C2 | TG 子进程退出失败 | `lastError` 含 `exit status`、注入的 `ORIG_TG_DB=<path>`、`ORIG_TG_SESSION=<path>`、`ORIG_TG_PORT=<port>`，以及子进程 stderr 的关键行（含 `[fatal]` 时逐字带出） |
| C3 | stderr 为空 | `lastError` 明示 `stderr=<empty>`，不得省略 stderr 字段，也不得把空 stderr 当成无错 |
| C4 | 非 TG 二进制探测失败 | `probeError` 保留退出码与 stderr 首行；本轮只消费，不把 `exit code 5, empty stdout` 当成「已装好」 |
| C5 | 成功启动 | `lastError` 被清空；失败诊断文件可以保留作为历史证据，但不得影响成功判定 |

## 4. 实现约束

- `tg_start_on()` 在 spawn 前计算一次 `db_path` / `session_path` / `port`，三者同时用于 `cmd.env()` 和失败消息，禁止消息里重新计算导致与实际注入值漂移。
- stderr 必须被 daemon 捕获到有界诊断文件（默认 `logs/orig-tg.stderr.log`，每轮 attempt 截断，读取尾部 ≤16 KiB）；stdout 继续追加 `logs/orig-tg.log`。
- 失败消息由单一函数生成，并在 `set_tg_last_error()` 时同步追加 `logs/errors.log`；`routes.rs::plugins_snapshot()` 继续把 `tg_last_error()` 原样下发为 `lastError`。
- 成功仍以 `tg_port_has_listener(port)` 为真源；超时未监听仍按失败处理，不能因「进程还在」返回 true。
- 诊断文件写失败不许阻断服务启动；此时消息写 `stderr=<unavailable>`，保持 C2/C3 的字段结构。

## 5. 验收判据（机器可执行）

判据脚本：`tauri-shell/verify/verify_bug1311_release_child_spawn.cjs`，登记于 `tauri-shell/verify/MANIFEST.md`。

- **L1**：纯函数分类 `lastError` / `probeError`，缺任一必需字段、空 stderr 未显式标注、成功态仍带错误都必须 FAIL。
- **L2**：静态读取 `state.rs` / `routes.rs`，断言路径与 stderr 同源于注入值、成功清错、失败经 `set_tg_last_error()` 落到 `/api/config`。
- **L3**：反向变异——删 `ORIG_TG_DB=`、删 `ORIG_TG_SESSION=`、删 stderr 捕获、把失败消息写回只报 exit code——各自必须 FAIL + exit 1。
- **L4**：真 daemon 负例——隔离端口与数据根启动 daemon，用不存在的 `ORIG_TG_DB` 触发失败，`/api/config` 的 `lastError` 必须满足 C2。
- **L5**：release 正例——19786 的 `/api/config` 报 TG running=true、lastError 空，19787 的 `/health` 200。
- **判据自身**：`--self-test` ≥4 组反例 + 1 组正例；`--teeth` 四组源码变异必须红。

## 6. 交付与状态

- Rust 编译、`orig-daemon` 相关单测、判据绿测、负例与 release 正例、证据落盘全部齐备后才允许 `scripts/hub.py release build/run` 出 bin。
- `fixed` ≠ `closed`：本单只推进到 `stage:验证 + WAIT:USER`，用户按 BUG-1311 编号确认后才 close。
- 证据放 `.workbuddy-ai/exec/BUG-1311/evidence/`，不写 `docs/bugs/BUG-1311.md`。

## 7. 根因补齐：`Store::open` 等待窗口短于迁移窗口（2026-12-12 复报）

**新增真栈证据**：`%APPDATA%\com.origadmin.orighub\logs\daemon.console.log` 在 1814~1823 条 blob 的真实库上记录
`+17035ms` / `+18155ms` / `+22590ms schema migrations done`；同一日志里 TG 反复报
`exited ... (exit status: Some(5)); launch=[ORIG_TG_DB=..., ORIG_TG_SESSION=..., ORIG_TG_PORT=19787]; stderr=<empty>`。
`src/main.rs:211` 确认 exit 5 = `EXIT_STORE_FAILED`，即 `orig_media::store::Store::open()` 返回 Err。
而 `Store::open()` 设的 `PRAGMA busy_timeout=5000` 只有 5s，短于实测迁移窗口；dev 与 release 两个 daemon
按 `scripts/dev/dev_stack.py` **刻意共用同一数据根**，启动期并发打开同一 `media_library.db` 时，
后到者等不到写锁即失败，且失败时子进程 stderr 尚未产出任何字节（故 `stderr=<empty>` 是结果，不是「无错」）。

**契约（不动既有诊断契约）**：
1. `Store::open()` 的 `busy_timeout` 必须 ≥60s，有界覆盖实测最坏迁移窗口并留余量；仍是有界等待，禁无限重试。
2. `PRAGMA journal_mode=WAL` 必须保留：读不被写阻塞，`busy_timeout` 只兜残余写-写竞争。
3. WAL/busy 设置失败仍只 `warn` 不阻断启动（内存库 `:memory:` 测试夹具继续可用）。
4. orig-tg 对 `Store::open` 失败仍硬退出（exit 5），**不静默回落空库**；BUG-805/D2-B「daemon 自有库」语义不变。
5. daemon 的失败诊断仍同时带本次真实注入的 `ORIG_TG_DB` / `ORIG_TG_SESSION` / `ORIG_TG_PORT` 与 stderr 尾部（§3 C2/C3、§4 不变量）。

**判据**：`tauri-shell/verify/verify_bug1311_store_open_busy.cjs` B1–B5（超时候选、WAL、warn 不阻断、硬退出、诊断字段）+ 牙齿四组（超时改回 5000 / 去 WAL / 去 exit 5 / 去诊断 stderr）必红且 exit 1；旧实现先跑 4 passed / 1 failed + exit 1，修复后 9/9。

**真栈限制（如实，非实现缺陷）**：本机 agent 沙箱把 `orig-hub.exe` 放进受 job 约束的环境，
shell 的 `spawn_detached()` 拉起 daemon 后约 930ms 即收到 exit code 5，而同一 daemon.exe
从交互式 shell 手工运行可正常走完 `config loaded → bound → media store opened`（有界 8s 观察）。
故 §5 L5 的 release 正例在本沙箱不可复现，不能拿它判产品实现红；判据以 B1–B5 + 牙齿 + 全量单测 +
`check-delivery` PASS 为准，用户双击 `bin/orig-hub.exe` 的可见结果按 BUG-1311 确认表核。
