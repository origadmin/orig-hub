---
status: decided
topic: governance
module: engine+shell
date: 2026-11-21
decided-by: 用户（2026-11-20 六点报障，第 6 点裁定「上面所有问题,应该通过日志可以清晰记录,调查回溯. 后面我提问希望都可以通过日志找出问题. 你检查后端问题的时候也应该第一考虑从日志调查. 所以日志格式,完善度,调查规则都需要补充完整」）
decided-at: 2026-11-21
landed-in: 取证档（本轮先只做日志取证与根因锚定；修复项按 BUG 分条推进，逐条写「已修+证据 / 未修+原因」）
superseded-by: —
scope: 用户 2026-11-20 六点报障的日志优先取证。逐条记录现象、现有日志能证明什么、缺口、源码根因、落点。不在此拍板新方案，只固化已查明事实与可查判据。
enforced-by: 后续回答此类问题必须先按本文 §3 runbook 查日志再下结论；改 API 错误映射 / 日志埋点 / 播放器生命周期前先对齐本文 §2 各条根因。
ref: docs/design/decisions/nine-point-ux-and-logic-ruling-2026-11-20.md；docs/design/decisions/api-boundary-and-data-consistency-audit-2026-11-20.md；docs/standards/module-spec.md；AGENTS.md §3/§8。
---

# 六点报障日志优先取证档（2026-11-21）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| L1 | 用户报六点问题，第 6 点为元裁定：以后所有问题必须能从日志追查，检查后端先查日志 | 本文 §1–§4；日志体系补充单列 BUG | 2026-11-20 六点报障第 6 点 |
| L2 | 截图 1/2 对应「收集规则筛选 → 重归到剧集确认」流程；500 就发生在确认重归 | 本文 §2-P2 | 用户两张截图 + 报错原文 |
| L3 | 500 根因锚定：item 是孤儿条目（已登记 media_item、从未进任何分集槽位），UI「修正归属」判据只验证"已入库"不验证"有槽位" | §2-P2；后端 `media.rs::move_item_in_tx`、前端 `TgFilterPanel.tsx::confirmReingest` | 真库只读查询 + 源码走查 |
| L4 | 四个现存日志对六点问题零覆盖——这本身是第 6 点成立的铁证 | 本文 §3.1 | 全量 grep 日志目录 |
| L5 | 播放三问题（OOM/后台残留/快切崩溃）已有强相关 BUG-1112/722/795/997/1042，需判复报不重复建号 | 本文 §2-P3/P4/P5 | git-bug 全量标题查重 |
| L7 | 真机复现确证 P3 根因：13 次快速 toggle 调试 ⇒ 每次挂载 fetchTgTools ⇒ 十几轮 3–8s ffmpeg 能力探测 ⇒ 渲染进程卡死；无 memory.pressure 排除 JS heap 泄漏 | 本文 §2-P3 L7；`api/tg.ts` tools 缓存；BUG-1112 | 2026-11-21 用户「好了，崩溃了」+ session smwpfjolsk8l2 日志 |
| L8 | 缓存交付后用户复报仍卡死；新 session 反证探测风暴已消除（无后端 tools 洪泛特征），真因是**每次 toggle 都 `{debug && <PlayerDebugOverlay>}` 整组件重挂**：4 个 effect + rVFC + 视频上 backdrop-filter 反复重建；根因从「探测风暴」修正为「重挂风暴 + 合成负担」 | 本文 §2-P3 L8；`VideoPlayer.tsx` 常驻挂载 + visible gate；BUG-1112 | 2026-11-21 用户「不行,仍然存在点击卡死问题」+ session smwpgc3e55n0l 日志 |

## §1 用户六点原文与映射

| # | 报障 | 证据类型 | 本档落点 |
|---|---|---|---|
| P1 | 两张截图 | 截图 | §2-P1 |
| P2 | `500 Internal Server Error: API misuse: item not in any episode`（`POST /api/media/item/3042/move-to-slot`） | 报错原文 + 截图 | §2-P2 |
| P3 | 播放调试非常卡，然后 Out of Memory 崩溃 | 描述 + 日志缺口 | §2-P3 |
| P4 | 多选播放跳下一段，上一段后台仍在播放 | 描述 + 日志缺口 | §2-P4 |
| P5 | 快速切换播放集有时导致播放窗口崩溃 | 描述 + 日志缺口 | §2-P5 |
| P6 | 所有问题应能从日志清晰记录、回溯；日志格式/完善度/调查规则需补完整 | 元裁定 | §3/§4 |

## §2 逐条取证

### P1 截图（收集规则筛选 + 重归确认弹窗）

- 截图 1：搜索/筛选框，输入「有五个姐姐的搜索标题…」类关键词，是 `TgFilterPanel`（收集规则命中）上下文。
- 截图 2：「重归到剧集 / 有五个姐姐的我」二次确认弹窗，正文「把这些已入库内容的视频、图片与同来源一起重归到所选的剧集库体。不重新下载。字幕、标题等保持原样…」，按钮「取消 / 确认重归」；列表项含多个「有五个姐姐的我 第二季 EP」来源条目。
- 结论：截图 1→2→P2 是**同一条操作链**：筛选命中 → 点「修正归属」→ 选目标剧 → 确认重归 → 500。P1 不是独立缺陷，是 P2 的复现路径留证。

### P2 500 `item not in any episode`（本轮根因最明确项）

**现象**：点击「确认重归」后，`POST /api/media/item/3042/move-to-slot` 返回
`500 Internal Server Error: API misuse: item not in any episode`。

**真库只读取证**（`media_library.db`，脱敏后）：

| 事实 | 值 |
|---|---|
| item 身份 | `<itemId>`（用户报错中的具体编号，此处脱敏）；`title=有五个姐姐的我` |
| 条目种类 | `kind=photo` |
| 来源 | `source=tg`，`cache_status=cached` |
| 主挂 `media_episode`（WHERE item_id=…） | **0 行** |
| 备挂 `media_episode_source`（WHERE item_id=…） | **0 行** |
| 全库同类孤儿（有字节/已登记、无任何槽位） | 数十条量级 |

**源码根因链**：

1. 前端 `TgFilterPanel.tsx::confirmReingest`：`byRef = findMediaItemIdsByRefs('tg', …)` 只证明条目**在 `media_item` 已登记**（`typeof byRef[ref] === 'number'`）；`canReingest` 判据也只看 `ingestedCount === u.members.length`。**没有任何判据检查该 item 是否已属于某个剧集槽位**。
2. 于是孤儿 item 被当成"已入库、可修正归属"，逐个送进 `moveItemToSlot(itemId, target, …)`。
3. 后端 `media.rs::move_item_in_tx`：查 `media_episode` 主挂 + `media_episode_source` 备挂，两者都空 ⇒ `return Err(libsql::Error::Misuse("item not in any episode"))`（约 media.rs:8115）。
4. `orig-media/routes.rs::move_item_to_slot_handler`：`.map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))` 把**业务前置条件失败**一律映射成 500，原文 `API misuse: …` 直接透给用户。
5. 全程**无一条日志**：后端不 `st.push_log`，前端 `request` 抛错前不 `trace`，`shell-client.log`/`orig-daemon.log` 均无此请求任何痕迹。

**根因定性**：三层缺陷叠加——
- （数据）孤儿条目客观存在，本身合法（散片）；
- （语义）「修正归属」把"已入库"误当"已归属"，对无槽位条目调用只适用于"改槽位"的 API；
- （工程）业务错误用 500 + DB 内部文案外抛，且零日志，违反第 6 点。

**落点**：前端 `TgFilterPanel.tsx::confirmReingest`（前置判据 + trace）、`media.ts::moveItemToSlot`（错误上下文）、后端 `routes.rs::move_item_to_slot_handler`（错误分类）与 `media.rs::move_item_in_tx`（语义）。

### P3 播放调试卡顿 → OOM 崩溃

**现有日志能证明什么**：`shell-client.log` 报障时段有 `video.src` / `video.waiting` 面包屑，但**无** OOM / memory-pressure / 调试面板打开 / 渲染进程退出的记录；`shell-exit.log` 全是 `clean exit`，与"窗口崩溃"不符；Crashpad `reports/*.dmp` 存在多个 dump，但未与 trace session 关联。

**强相关既有缺陷**：BUG-1112「播放时点击调试触发整个界面挂起卡顿崩溃」（`4697997…`）——描述与本条高度吻合，判**复报**，不新开号，证据补到该号。

**根因待证（原）**：现有日志不足以定性 OOM 是解码缓冲膨胀、调试面板高频 setInterval 渲染还是 WebView2 渲染进程内存上限。第 6 点要求正是指向此——需先补埋点再复现取证。

#### L7（2026-11-21 真机复现确证根因）：调试面板反复挂载触发 ffmpeg 能力探测风暴

补埋点后用户真机复现（session `smwpfjolsk8l2`），日志给出决定性证据：

1. **13 次 `debug.toggle`**，其中 20:27:17 的 3 秒内连续 toggle 8 次（open/true/false 反复）；
2. **无任何 `memory.pressure`** ⇒ 不是 JS heap 泄漏；Crashpad 无对应时刻新 dump、`shell-exit.log` 无新 exit ⇒ 不是进程硬退出，是**渲染进程主线程卡死（hang）**；
3. 日志在 20:27:47 后戛然而止（心跳停）；
4. 根因在后端注释 `routes.rs::probe_shared`：`/api/tools` 每次跑 `ffmpeg -hwaccels/-encoders` + `nvidia-smi`/WMI，**每次 3–8 秒**，后端只做并发 single-flight、**刻意不做跨请求缓存**。
5. 前端 `PlayerDebugOverlay` 每次挂载都 `fetchTgTools()`，13 次快速开关 ⇒ 十几轮 3–8 秒能力探测打向 daemon ⇒ 渲染进程等响应时卡死。

**已修（L7）**：`api/tg.ts::fetchTgTools` 加会话内缓存 + 并发去重，配置 PUT（`putFfmpegSettings`/`putYtdlpSettings`）为唯一失效/回填口。行为测试 `verify_bug1112_tools_cache_behavior.cjs` 证明 13 次调用底层只探测 1 次（4/4 PASS）；静态 `verify_bug1112_tools_probe_cache.cjs` 9/9 PASS（含牙齿）。配套埋点 `debug.toggle` + `memory.pressure` + 面板 heap 见 `logging-and-forensics.md §4`。

**仍观察**：播放链路本身 `video.waiting` 反复（readyState 卡 2）是独立老问题（BUG-997/580），与本次调试触发的探测风暴不是同一根因；二者都需关注，但 L7 修的是"点调试就卡死"这条。

#### L8（2026-11-21 缓存交付后复报）：根因修正为「重挂风暴 + 合成负担」，非探测风暴

用户原话「不行,仍然存在点击卡死问题」。按 runbook 取新 session `smwpgc3e55n0l`（新 release `11b3a680fb9f` 已含 L7 缓存）：

1. 20:49:22–20:49:51 共 **20 次 `debug.toggle`**，其中 20:49:39 的 22 ms 内连续 8 次 —— 用户仍在快速连点；
2. **无 `memory.pressure`**（最后状态 debug=open，采样在跑）⇒ 仍不是 JS heap 泄漏；
3. 无新 Crashpad dump（最新 dump 停在 02:42，早于新产物 04:40）、无 `session.abnormal-end`、进程仍在 ⇒ **渲染进程 hang**，不是硬退出；
4. **反证 L7**：此次没有 3–8 秒级的 tools 洪泛特征，缓存确已吸收 `fetchTgTools`；卡死另有其因，L7 结论须修正而非重复交付。

**新根因（源码走查 + 日志交叉）**：`VideoPlayer.tsx` 主组件用 `{debug && <PlayerDebugOverlay .../>}` 条件渲染。每次 toggle 都整组件卸载/重挂，反复触发：

- 2 个有界轮询 effect（`fetchActiveTranscodes` / `probeMediaStream`）—— 各自重建 AbortController 与退避 timer；
- 1 个 `setInterval(1s)`（读 `getVideoPlaybackQuality` + `buffered` + 排序 120 帧间隔 + heap 采样 + `setTick` 重渲染）；
- 1 个 `requestVideoFrameCallback` 逐帧回调（20 次 toggle = 20 次注册/注销）；
- 叠在**正在播放的 `<video>` 之上**的 `backdrop-blur-sm`：Chromium 合成器须对每帧视频做实时背景采样与模糊。

20 次快速点击 = 20 轮上述四件事的 mount/unmount + 视频层模糊重建，即使 tools 探测降为 1 次，主线程与合成器仍被打满 ⇒ 点击卡死。日志里 `video.waiting` 在 20:49:42/52、20:50:02 反复（readyState 卡 2，2.6 s 仅前进 1.6 s）是老问题（BUG-997/580），同时放大了体感卡顿。

**修法（最小 diff，BUG-1112）**：调试面板改为**常驻挂载 + `visible` prop 控制**：

- `{debug && <Overlay/>}` → `<PlayerDebugOverlay visible={debug} .../>`，toggle 只切 CSS class，**不再重挂任何 effect / rVFC / 轮询**；
- 所有 effect 在 `!visible` 时不发请求、不采帧、不跑 `setInterval`（空闲态零成本），可见时才启动；
- 去掉叠在视频上的 `backdrop-blur-sm`（无功能损失，消除逐帧合成负担）；
- `trace('debug.toggle')` 从 `setDebug` updater 内移出（副作用不得写在渲染期 updater，且 StrictMode 会重复调用），一次点击一条日志。

**判据**：快速连点 20 次调试开关后界面不挂起；日志中 `debug.toggle` 20 条、无 `memory.pressure`、无 `session.abnormal-end`；反向证伪：改回 `{debug && ...}` 或恢复 backdrop-blur 必判红。

### P4 多选播放跳段后上一段后台仍播

**现有日志能证明什么**：`shell-client.log` 同一 session（`smwpbumhutwtq`）出现多次 `video.src` 连续切换；但**无**"哪一段应停、是否发了 pause、是否真正停"的埋点，无法从日志判定残留播放。

**强相关既有缺陷**：BUG-722「画中画小窗与播放器生命周期脱钩——后台两个音轨」（`ee28152…`）；BUG-1117「在线流点击播放进入播放页时界面卡死」。判**与 BUG-722 同族**，证据补到该号。

**根因待证**：`VideoPlayer.tsx` 卸载路径已有 `pause()+removeAttribute('src')+load()`（约 2473–2477），但"跳下一段"走的是 `setActiveSrc` 同一 `<video>` 换源，是否残留取决于时序。缺可查事件。

**落点**：`VideoPlayer.tsx`（source switch / 播放生命周期 trace）、`MediaViewer`（多选序列切换）。

### P5 快速切集导致播放窗口崩溃

**现有日志能证明什么**：`video.src` 在数秒内多次改写（如 19:00:48 两条、19:06:09 两条），可证"快速切换"发生过；但无崩溃点、无异常句柄、无 dump 关联。

**强相关既有缺陷**：BUG-795「视频多次切换后所有视频无法播放」、BUG-997「多次切换视频后严重卡顿（后台 ffmpeg 占用）」、BUG-1042「连播换集与循环回绕隐藏预载未接管」。判**同族复报**，证据补到 BUG-795。

**根因待证**：需 source switch 加 request id + 生命周期开始/结束事件 + Crashpad 关联后才能定性。

**落点**：同 P4。

### P6 日志格式 / 完善度 / 调查规则缺失

**现状盘点**（文件职责与格式，仅陈述事实）：

| 文件 | 职责 | 现状格式 | 缺口 |
|---|---|---|---|
| `shell-client.log` | 前端面包屑落盘 | `ISO [sid] event {json}`（appTrace.ts） | 无 request id / 无用户动作 / 无 API 请求响应 / 无播放器生命周期 id / 无 OOM |
| `orig-daemon.log` | daemon 生命周期 + tracing | tracing fmt + `daemon_log(msg)` | 业务 API 错误（如 P2）不落盘；无统一 request id |
| `orig-tg.log` | TG 采集 | tracing fmt | 与前端 session 无关联 |
| `shell-exit.log` | 壳退出 | `clean exit` 类 | 渲染进程硬崩溃不进此路径，全是 clean exit，无诊断价值 |
| `orighub-shell-trace.log`（%TEMP%） | watchdog | `[watchdog]` 前缀 | 仅保活，不覆盖播放/API |
| Crashpad `reports/*.dmp` | WebView2 渲染进程 dump | 二进制 | 无 trace session / 播放动作关联键 |

**结论**：第 6 点成立。六点问题里唯一能"部分追查"的是视频 src 切换（有 `video.src` 面包屑），其余五点在日志里零痕迹。

## §3 调查 runbook（以后提问先按此顺序查）

### §3.1 日志位置

- 前端面包屑：`%APPDATA%/com.origadmin.orighub/logs/shell-client.log`
- daemon：`%APPDATA%/com.origadmin.orighub/logs/orig-daemon.log`
- TG：`%APPDATA%/com.origadmin.orighub/logs/orig-tg.log`
- 插件：`%APPDATA%/com.origadmin.orighub/logs/plugin-*.log`
- 壳退出：`%APPDATA%/com.origadmin.orighub/logs/shell-exit.log`
- watchdog：`%TEMP%/orighub-shell-trace.log`
- 渲染进程 dump：`%LOCALAPPDATA%/com.origadmin.orighub/EBWebView/Crashpad/reports/*.dmp`

> 环回探测一律 `curl --noproxy '*'`；真判据 `netstat -ano | grep LISTENING`。

### §3.2 查询顺序（后端问题第一从日志查）

1. **先按时间窗 grep 全部日志**，关键字取报错原文里的稳定片段（如 `move-to-slot` / `not in any episode` / `OOM`）。
2. **按 session id（shell-client.log 的 `[sid]`）串起同一次会话**的所有前端动作。
3. **前端无痕 → 查 daemon/tracing**：确认请求是否到达后端、返回状态码。
4. **崩溃类 → 查 shell-exit.log 是否 clean exit + Crashpad dump 时间**，与 trace 最后一条对齐。
5. **仍无痕 → 这就是日志缺口，记入本档 §2 对应条**，先补埋点再复现，禁止用"日志没写所以没问题"下结论。

### §3.3 后续回答纪律

用户就这些问题再提问时，必须先执行 §3.2 给出"日志能证明 / 不能证明"的结论，再下判断。任何"我猜测/应该是"没有日志或源码支撑的表述都不算答复。

## §4 本轮修复推进顺序（逐 BUG 分条）

| 顺序 | 事项 | BUG 处置 | 状态 |
|---|---|---|---|
| 1 | 补日志体系（统一行格式、request id、用户动作、播放器生命周期、OOM、Crashpad 关联）+ 本 runbook 落地 | 新建/归入 BUG-859 | 待办 |
| 2 | 修 P2 500：UI 前置判据（孤儿条目不得走改槽位 API）+ 后端业务错误 4xx 化 + 全链 trace | 新建 | 待办 |
| 3 | 修 P3/P4/P5：先补可查埋点，再按 BUG-1112/722/795 各自复现定根因 | 复报到既有号 | 待办 |

> 每条修复完成后在对应 BUG 写「已修+证据」或「未修+原因」，不在本档宣布"全部落地"。

## §5 变更记录

- 2026-11-21：建立本档。日志优先取证六点问题；P2 根因锚定为孤儿条目 + 错误映射 + 零日志三层叠加；P1 判为 P2 复现路径；P3/P4/P5 判为既有 BUG 复报；P6 建立调查 runbook。
