---
status: decided
topic: delivery
module: engine
date: 2026-11-14
decided-by: 用户（2026-11-14「后台3个ffmpeg一出现就卡了. 先修复,不动编译,工具正在使用」；2026-11-17 19:25「推荐 BUG-1044 方案 A」升级为播放期恒 0）
decided-at: 2026-11-17
landed-in: download-engine/crates/orig-media/src/routes.rs（transcode_concurrency_limit / live_concurrency_limit；播放期 spawn 停用见 feature-playback.md §6.1）；tauri-shell/src/components/media/VideoPlayer.tsx
superseded-by: —
scope: 播放侧 ffmpeg 总量预算（BUG-997 止血 ≤2；BUG-1044 A 升级为播放期恒 0，手动转码期仍受 ≤2）
enforced-by: 改播放侧任何 ffmpeg spawn / 并发预算前先对齐本文件 §6 / §7 与 feature-playback.md §6.1
ref: docs/design/decisions/module-restructure-2026-10-13/07-playback-performance-contract.md §4.3；docs/design/specs/feature-playback.md §4.3 / §6.1；docs/standards/module-spec.md；git-bug BUG-997 / BUG-1044 / BUG-780 / BUG-799 / BUG-851 / BUG-853 / BUG-290
---

# 转码资源预算 · 播放侧 ffmpeg 总量（模块规格）

> **裁定性事实（用户 2026-11-14 实测）**：「后台 3 个 ffmpeg 一出现就卡了」。当前大部分媒体库
> 播放走 `/raw` 零转码（`feature-playback.md` §4.3、BUG-866 直投默认），即播放由 WebView2
> 浏览器解码承担；后台 ffmpeg 是**浏览 / 打开条目的副作用**（预烤、雪碧图抽帧、能力探测），
> 与播放本身争 CPU/GPU。因此预算判据不是「转码吞吐够不够」，而是**播放侧同时存活的
> ffmpeg 进程数**。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 播放侧 ffmpeg 并发预算 |
| 入口 | `download-engine/crates/orig-media/src/routes.rs::transcode_run_once` |
| 关联文件 | `routes.rs`（`transcode_slots` / `live_slots` / `ensure_sprite_manifest`）、`transcode.rs`（格式转换插件队列）、`ffmpeg_caps.rs`（能力探测）、`och.rs`（OHC 打包）、`tauri-shell/src/components/media/useStreamReadiness.ts` |
| 关联 BUG / 决策档 | BUG-997（本规格触发）、BUG-780（全局并发闸门）、BUG-799（断连回收）、BUG-851（前台绝不排队）、BUG-853（单路线程预算）、BUG-290（FRC 并发无上限）、`07-playback-performance-contract.md §4.3` |

## 1. 模块定位与边界

- **职责**：给播放侧所有 ffmpeg 派发定一个**可核验的总量上界**；保证 `/raw` 直投播放不被后台任务挤掉解码资源。
- **不做什么**：不改投递形态（`/raw` 仍是默认）、不改烤制产物格式、不改前端触发时机、不取消已在跑的后台任务。
- **单一真源**：并发数值只在 `routes.rs` 的 `transcode_concurrency_limit()` / `live_concurrency_limit()` 两处定义；其它 spawn 点不得自带上限。
- **分层归属**：纯 engine 层（`orig-media`），shell 无对应状态。

## 2. 状态显示清单（四要件之一）

本模块不新增 UI 控件。既有可观测读数必须保持可查，不得因本改动改形状：

| # | 读数 | 端点 / 代码 | 显示条件 |
|---|---|---|---|
| 1 | `available`（后台池剩余槽） | `routes.rs:9253` `/api/media/proxy/budget` | 面板打开即读 |
| 2 | 活动 ffmpeg 快照 `jobs[] / count` | `routes.rs:10692` `GET /api/media/transcode/active`，字段见 `:10637-10655` | 只读实时表 |
| 3 | `available_permits()` | `routes.rs:9114` | 预算面板同源 |

> 上限收到 1 后 `available` 的取值范围从 `0..=2` 变为 `0..=1`；**端点形状不变**（`count` 仍为整数数组长度），
> 前端不得据此推断具体上限值。

## 3. 渲染规范（四要件之一）

- 无新增渲染：**不新增任何控件、角标、徽标**。用户判据是进程数，不是 UI 读数。
- 若后续要展示预算，须另按 `docs/standards/page-structure-standard.md` 走行级动作预算，不在本规格内自造。

## 4. 数据来源与接口（四要件之一）

| 通路 | spawn 落点 | 现行闸门 | 本规格覆盖 |
|---|---|---|---|
| 后台预烤 / 冷转码 `persist=true` | `routes.rs:10795`（`transcode_run_once`） | `transcode_slots()` `:10444 / :10458` | ✅ |
| 前台锚点 / live-only `persist=false` | 同上 | `live_slots()` `:10442 / :10455` | ✅ |
| 位置帧雪碧图抽帧 | `routes.rs:6666` | `transcode_slots()` `:6665` | ✅ |
| 硬解能力探测 | `ffmpeg_caps.rs:916/932`、`routes.rs:8304` | **无**（各自缓存/单飞） | ❌ 下一批 |
| 格式转换插件队列 | `transcode.rs:1317`、并发 `concurrency_limits()` `:1142` | **独立队列**，不进播放侧池 | ❌ 下一批 |
| OHC 打包切片 | `och.rs::run_ffmpeg :270` | **无** | ❌ 下一批 |

- **环境变量覆盖**（保留，供调回）：`ORIG_TG_TRANSCODE_CONCURRENCY`、`ORIG_TG_LIVE_CONCURRENCY`。
- **2026-11-27 需求已立规格（实施中）**：显式「一键生成雪碧图 / 视频抽帧浏览图」仍必须走 `ensure_sprite_manifest()` 同一 spawn 落点与 `transcode_slots()` 闸门，不得新增第二套 ffmpeg 拼图；触发时机必须在播放会话之外（BUG-1044 A 播放期零 ffmpeg）。模块规格见 [`feature-preview-frames.md`](feature-preview-frames.md)，需求簇索引见 `feature-playback.md §6.4`。
- **单路线程预算**不变：`transcode_threads_per_job()` 仍夹在 `2..=6`（BUG-853）。
- **前台不排队契约**不变：`FRONT_SLOT_BUDGET = 800ms`（`:7105`），超时降级 live-only（BUG-851）。

## 5. 更新频率与刷新模型（四要件之一）

- 无轮询、无定时器：预算是**进程级 permit**，`acquire()` / `Drop` 即时生效。
- 活动快照 `GET /api/media/transcode/active` 为只读实时表（RAII `ActiveFfmpegGuard` 出表），
  不新增订阅或刷新通道。
- 本改动**不重启不生效**：已在运行的 daemon 持有旧 `OnceLock<Semaphore>`，须热换后才按新默认值建池。

## 6. 状态语义与判据

1. **播放期总量判据（硬，BUG-1044 A，2026-11-17 用户拍板）**：播放会话存活期 ffmpeg **恒 0**。
   这不是把 BUG-997 的 ≤2 再收紧一档，而是取消播放期自动 spawn：无产物的 `/stream` 直接失败 +
   明确提示，自动 compatSrc / 深位 `?t=` / 非 1x FRC / 播放期雪碧图抽帧全部停用。
2. **手动转码期总量判据**：用户显式点击「生成可播放副本」后进入手动转码期，此时仍受 BUG-997 止血上界
   **≤ 2**（后台池 1 + 前台 live 池 1）；产物落盘后回到播放会话，ffmpeg 归 0。
3. **用户判据**：3 路同时出现即卡顿（2026-11-14 实测确认，BUG-997 用户裁定），所以播放期不再允许任何自动 spawn；手动转码期的上界仍取 2，不取 `clamp(1,2)+2=4`。
4. **前台优先**：`live_slots()` 与 `transcode_slots()` 仍分池（BUG-851）；但播放会话中前台 live 不再被自动请求，只服务显式手动转码动作。
5. **既有裁定不回退**：BUG-780 全局闸门、BUG-799 断连 `child.kill()`、BUG-853 单路 6 线程上限保持不变；BUG-866 `/raw` 直投默认保留，但其「ffmpeg 兜底」半句被 BUG-1044 A 明确推翻，不再自动触发。
6. **显式取舍（留痕）**：
   - 播放期不再用 CPU/磁盘换首帧：解不动的片源首播会明确失败，须手动生成副本；这是 BUG-1044 A 的既定代价。
   - 手动转码期仍保留 BUG-997 ≤2 止血，不把手动动作也放宽到 4 路。
7. **规格依据**：`07-playback-performance-contract.md §4.3`「检测到本机有播放会话时，后台作业保持
   现有让行策略」「预转码若立项必须硬隔离信号量」——BUG-1044 A 把「让行」升级为播放期 0；
   跨子系统全局闸门（覆盖 §4 中三个 ❌ 通路）列为下一批。

## 7. 验收判据

- **正向（BUG-1044 A）**：播放会话内连续切换 N 个不同视频，含解不动样本、倍速、悬停进度条与深位拖动，`Get-CimInstance Win32_Process -Filter "Name='ffmpeg.exe'"` 的播放侧进程数恒 **0**；`GET /api/media/transcode/active` 的 `count` 恒 0。用户显式点击「生成可播放副本」期间才允许 ffmpeg，且 ≤2；产物落盘后回放仍 0。
- **反向证伪**（必须 FAIL + exit 1）：装回自动 compatSrc 或 `/stream` 无产物 live spawn，在解不动样本上应能复现 ffmpeg ≥1 并判红；装回手动转码期 `clamp(1,2)+2` 上限亦应判红。若装回后仍无 ffmpeg，则「自动通路致卡」假设被推翻，须转查 GPU / SQLite / 投递。
- **回归**：BUG-851 前台 800ms 降级、BUG-799 断连回收、BUG-837 播完写 `cache_status`、BUG-428 `ended` 兜底、BUG-488 立即连播均须仍通过；`/api/media/proxy/budget` 与 `/api/media/transcode/active` 形状不变。
- **门禁归属**：`scripts/check-docs.py`、`tauri-shell/verify/MANIFEST.md`；编译与 GUI 终验由用户在
  dev/bin 栈执行（本轮用户明确「不动编译，工具正在使用」）。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-14 | 初版：按 BUG-997 用户实测「3 路即卡」把播放侧总量收到 ≤2；登记三个未过闸门的独立子系统为下一批 | BUG-997 进程/端点取证；`routes.rs:6665/10441-10458/8961-8969`；`07-playback-performance-contract.md §4.3` |
| 2026-11-17 | BUG-1044 A 升级：播放会话 ffmpeg 恒 0；手动转码期仍 ≤2；§6/§7 判据与反向证伪同步 | 用户 19:25 拍板；`BUG-1044`（448f10c）；`feature-playback.md §6.1` |
