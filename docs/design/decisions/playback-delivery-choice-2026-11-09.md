---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-09「多种情况都试一下，然后拿出一个前端播放的最优方案和备选方案对比下，然后确认下选哪个」；由实测结果定案）
decided-at: 2026-11-09
landed-in: 无（裁定档；本轮不改产品代码。实测脚本与原始数据在 .workbuddy-ai/probe-ohc/，gitignored）
superseded-by: —
scope: 前端播放投递方案的实测对比与定案。含可复现判据、方案对比表、选择结论、代码落点。本文不是容器规格，不定义 .ohc 字节布局、端点字段与任务表
enforced-by: 代码前置规格。改动 MediaViewer.tsx / VideoPlayer.tsx / orig-media 投递层之前，须依 docs/standards/module-spec.md 补对应模块规格；本文只给出定案与判据
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md；docs/design/architecture/playback-delivery-optimal-2026-10-13.md；docs/bugs/BUG-230.md；docs/bugs/BUG-851.md；.workbuddy-ai/probe-ohc/probe.cjs
---

# 前端播放投递方案：实测对比与定案（2026-11-09）

> **定案**：选 **方案 A —— `.ohc` 索引式单文件 + 后端按集 Range 直投 + 前端原生 `<video src>` + `ended` 连播**；
> 并强制一条格式约束：**`.ohc` 内每集片段必须可随机定位（零转码 remux 成分片 / moov 前置），不得把整块未分片文件塞进去**。
> **备选**是方案 B（同一索引派生 fMP4 分片视图，MSE `changeType` 或原生 m3u8 拼成一条连续时间轴）；
> **方案 C**（现状 `/stream` ffmpeg live 转码）淘汰。

---

## 1. 实测方法（可复现）

| 项 | 内容 |
|---|---|
| 驱动 | `tauri-shell/verify/lib/cdp.cjs`（Node 22 内置 WebSocket，零依赖），**headful** 真实渲染 |
| 内核 | Edge 156.0.4314.58 / Chrome 156.0.8078.81，两套结果一致 |
| 服务端 | `.workbuddy-ai/probe-ohc/probe.cjs`：206 Range、chunked live（无 length / 无 Accept-Ranges）、`.ohc` 索引端点（照 `serve_local_subrange` 的 `[base,base+total)` 语义） |
| 素材 | E11 = VP9/WebM/30fps/10s，E12 = H.264/MP4/60fps/10s；另由 `-c copy` 生成 TS / HLS(m3u8) / fMP4 分片，由 `libx265`/`libaom` 生成 HEVC / AV1 夹具 |
| 复现 | `bash .workbuddy-ai/probe-ohc/make_fixtures.sh` → `PROBE_TAG=x node .workbuddy-ai/probe-ohc/probe.cjs`；关键用例 `PROBE_REPEAT=3` 复测三轮 |
| 数据 | `.workbuddy-ai/probe-ohc/results_edge2.json`、`results_chrome.json`、`results_edge_repeat.json` |

**判据分层**：结构判据（duration 是否有限且准确、`seekable` 覆盖、seek 误差、`ended` 是否触发、播放路径有无 ffmpeg 进程）负载无关，作为定案依据；
4x 有效倍速、buffer underrun 次数、帧间隔抖动为吞吐观察，只作趋势，不作硬判据。

## 2. 实测得到的六个硬事实

### 2.1 字节层直接拼接异构文件无效 —— `.ohc` 必须是索引，不能是 `cat`

`concat_mixed.bin`（H.264 MP4 + VP9 WebM 顺序拼接，2.1 MB）实测 `duration = 10` 而不是 20，`videoWidth = 1920` 只解出前半段，后半集完全丢失；
`concat_ts.ts`（两段不同帧率 TS 拼接）直接 `DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed`（media error 4）。
⇒ 「多个散列文件统一管理成单文件」只能靠**索引 + 按集字节区间投递**，`serve_local_subrange` 已是现成语义。

### 2.2 「不同格式无法作为一个整体播放」在播放层有解，且零转码

`MSE-CHANGE`：一个 `<video>`、一个 `SourceBuffer`，用 `changeType` + `timestampOffset` 顺序喂入
H.264 → VP9 → HEVC 三组 `-c copy` fMP4 分片，实测 **duration 30.033s、seekableEnd 30.033、seek 到 21.023s 误差 0、2x = 2.00、4x = 3.78–3.83、`ended` 触发**，Edge/Chrome 双内核、三轮全绿。
`HLS-MERGE`：两集列进一个 m3u8，实测 **duration 20s、跨集 seek 到 14s 误差 0、`ended` 触发**。
⇒ 异构统一不需要重新编码，只需要**分片化 + 索引/调度层**。

### 2.3 「浏览器默认支持」的旧取证被实测推翻

| 探测 | Edge 156 / Chrome 156 结果 |
|---|---|
| `canPlayType('application/vnd.apple.mpegurl')` | `maybe`；原生 `<video src=m3u8>` 实测可播（4 请求、1920×1080、duration 10、seek 0、ended） |
| `canPlayType('video/mp4; codecs="hev1..." / "av01..." / "vp09..."')` | `probably`；HEVC / AV1 / VP9 / H.264 四种 codec **全部实测可播**（duration 10、2x≈2、4x≈3.9–4.0、seek 0、ended） |
| `<video src=裸 .ts>` | media error 4：`FFmpegDemuxer: open context failed` |
| `MediaSource.isTypeSupported('video/mp2t')` | `true`，**但裸 TS `appendBuffer` 实测不工作**（Chrome 有效倍速 0、Edge 超时）⇒ 能力查询 ≠ 可用 |
| `canPlayType('video/mp2t')` | `''`（入口不支持） |

⇒ 「HLS 不行 / 必须 MP4」的前提不成立。限制在**入口**（playlist / MSE fMP4），不在浏览器播放核心；
`tauri-shell/src/api/media.ts::isBrowserNativePlayable` 排除 `hevc/av01` 的白名单在这两个内核上已过时。
`ohc-core-ruling-2026-11-09.md §3.2` 中「codec 不可解」的推论据此修正（白名单代码本身未改）。

### 2.4 「MP4 支持却卡顿」的自变量是投递结构，不是容器

同一段 H.264 1080p60 MP4：

| 投递 | 2x | 4x（三轮） | duration | seekable | seek 误差 | ended |
|---|---|---|---|---|---|---|
| 完整单文件 + Range 直投 | 1.98–2.00 | **1.49 / 2.52 / 2.54** | 10.000 | 10 | 0 | ✅ |
| 同一内容 `-c copy` 成 fMP4 分片（MSE / fMP4-HLS） | 2.00 | **3.77–3.83（稳定）** | 10.033 | 10.033 | 0 | ✅ |
| 同一 `video/mp4` 改成 chunked live（模拟 `/stream`） | 0.92–1.03 | **0 / 0.93 / 1.08（≈1x）** | 4.167 → 6.017 漂移 | **0** | **2.883** | ❌ |

⇒ MP4 容器可播与卡顿可以同时成立。live 单向增长流把 `duration`、`seekable`、`playbackRate`、`ended` 一次性全废；
未分片大文件在高倍速下缓冲欠载（8–13 次 underrun/秒）。**分片化 + 确定长度 + 可随机定位**才是解。

### 2.5 ffmpeg 中间转码层的资源代价（10s / 1080p60 / 1 MiB 素材）

| 动作 | 墙钟 | CPU（ffmpeg `-benchmark` utime） | 是否在播放关键路径 |
|---|---|---|---|
| 实时重新编码（`-c:v libx264`） | 2504.6 ms | 14.406 s | **是，每路播放每次** |
| 零转码封装（`-c copy` → fMP4） | 184.0 ms | 0.000 s | 否，**一次性离线** |
| 纯 Range 字节切片直投 | 0.175 ms | 无子进程 | 是，但成本可忽略 |

转码 / 纯字节 = **14314×**。⇒ 用户所指「ffmpeg 中间转码层大量占用资源」得到定量确认；取消它是收益最大的一步。

### 2.6 连播与单集播放本身不需要单文件

`CHAIN-OHC`（索引式按集直投）与 `CHAIN-RAW`（散列文件直投）两集 `ended` 连播**都成功**，切换 `loadedmetadata` 7–9 ms。
⇒ 单文件的价值在**管理与索引**（打开即见剧集列表、一次定位到集字节区间），不在「连播」这个动作本身。

## 3. 三方案对比

| 判据（★ = 结构判据） | **A 最优**：索引式 `.ohc` + 按集 Range 直投 + 原生 `<video src>` + `ended` | **B 备选**：同一索引派生 fMP4 分片视图 + MSE / m3u8 连续时间轴 | **C 淘汰**：现状 `/stream` ffmpeg live 转码 |
|---|---|---|---|
| ★ 单文件管理散落文件 | ✅ 索引 + 各集字节区间 | ✅ 同一索引 + 分片视图 | ❌ 散落文件 + 每路作业态 |
| ★ 打开即见剧集列表 | ✅ `/ohc/meta` | ✅ `/ohc/meta` | ❌ |
| ★ 单集 duration / seekable | 10.000 / 10 | 10.033 / 10.033 | 4.167→6.017 漂移 / **0** |
| ★ 任意定位误差 | **0** | **0**（跨集 seek 到 21.023s） | **2.883**（拖到 2.917 被钳回 0.033） |
| ★ 原生 `playbackRate` 2x / 4x | 2.00 / 分片后 3.77–3.82 | 2.00 / 3.78–3.83 | 0.92–1.03 / ≈1（被锁） |
| ★ `ended` 集间续播 | ✅ 7–9 ms 切换 | ✅ 原生连续，无需切换 | ❌ 不触发 |
| ★ 异构格式作为整体播放 | 播放列表语义（每集独立解码，各自完整时间/格式） | ✅ 真·30.033s 连续时间轴、跨 3 种 codec | 靠转码强行统一 |
| ★ 播放关键路径 ffmpeg | **0** | **0**（仅离线一次性 `-c copy`） | **1 路/播放，2504 ms / 14.4 s CPU** |
| ★ 每集保留完整时间与格式 | ✅ | ✅ | ❌ 估算时长 |
| 跨内核一致性 | ✅ Edge/Chrome 156 | ✅ Edge/Chrome 156 | — |
| 实现成本 | **最低**：复用 `serve_local_subrange`；去掉 stream-first；恢复原生 `playbackRate` | 高：分片索引 + MSE 编排 + `changeType`/`timestampOffset` | 已有 |
| 主要代价 | 无跨集单一进度条；未分片素材 4x 会掉速（故 §0 强制分片约束） | 前端多一层播放器编排；TS 版 m3u8 的 4x 掉到 1.2–2.6 | 全部能力失守 |

## 4. 定案与理由

**选 A。** 它是唯一用最小改动同时命中核心裁定的路：单文件管理 + 打开见剧集列表 + 单集/多集播放 + 每集完整时间格式 + 播放路径零 ffmpeg + 直出 + 2x/4x + 任意定位 + `ended` 续播。
实测结构判据全绿且三轮稳定；代码落点现成（§5）。

**A 的格式约束（必须一并落地）**：`.ohc` 内每集片段须**可随机定位**——零转码 remux 成分片或 moov 前置，不得存整块未分片文件。
依据 §2.4：同一内容分片后 4x 由 1.5–2.5 恢复到 3.77–3.83。这条约束保证用户明确要求的「2x/4x 快速定位」不是空话，且不需要换方案。

**B 不作为当前方案，但索引要给它留出口。** B 实测可行（30.033s 三 codec、跨集 seek 0、4x 3.79），它是唯一能给出「整季一条进度条、跨集无缝拖拽」的路。
用户要的是直出、不是播放器栈，因此现在不引入 MSE 编排；但 `.ohc` 索引须记录每集的分片边界与 codec，使 B 将来能从**同一个文件**派生，不必再造第二个容器。
触发条件明确：产品需要跨集单一连续时间轴时启用。

**C 淘汰**：§2.4 / §2.5 显示它在每一项结构判据上失守，且是唯一把编码器放在播放关键路径上的方案。

## 5. 代码落点（本轮不改代码，供后续补规格时定位）

| 层 | 落点 | 要改什么 |
|---|---|---|
| 前端选源 | `tauri-shell/src/components/MediaViewer.tsx`（`streamSrc ?? src` / `nativePlayable`） | 去掉 stream-first，改为 `.ohc` 索引选源 |
| 前端播放 | `tauri-shell/src/components/media/VideoPlayer.tsx`（`streamUrlAtRate`、`?speed=N` FRC、`playbackRate` 锁 1、`END_EPSILON_SEC`） | 恢复原生 `playbackRate` / `seek` / `ended`，删 FRC 变体与 epsilon 兜底 |
| 能力白名单 | `tauri-shell/src/api/media.ts::isBrowserNativePlayable` | 按 §2.3 实测重新核定 hevc/av01 |
| 后端投递 | `download-engine/crates/orig-media/src/routes.rs::serve_local_subrange` | 复用 `[base, base+total)` 语义解析 `.ohc` 索引并按集/分片 Range 直投 |
| 旧作业链 | `orig-media/src/transcode.rs::enqueue_collection`、`TranscodePanel.tsx`、`CollectionPackDialog.tsx` | 撤除播放时的转码作业态（离线 `-c copy` 与播放解耦） |
| 预载 | `MediaViewer.tsx` 预载地址 | 与选源规则逐字符对齐，不再对齐 `?speed=N` |

## 6. 边界

- 本轮**未改任何产品代码**；实测只在 `.workbuddy-ai/probe-ohc/` 下进行，该目录 gitignored。
- 本文是**方案定案**，不是 `.ohc` 容器规格：字节布局、端点字段、状态模型、刷新频率仍须依 `docs/standards/module-spec.md` / `design-doc-standard.md` 补齐后才可动代码。
- `status=decided` 只针对「选哪个方案」，不表示已实现；`docs/standards/ohc-format.md` 与 `docs/design/specs/feature-ohc.md` 继续 `superseded`，只作历史证据。
- 4x 倍速、underrun、帧间隔为吞吐观察，随机器负载变化；定案只依赖 §3 的 ★ 结构判据。

## 关联

- 上位：`docs/README.md`、`docs/design/INDEX.md §0`、`AGENTS.md §0`。
- 核心裁定：`docs/design/decisions/ohc-core-ruling-2026-11-09.md`（本文以其 §1 四条核心为判据来源，并以 §2.3 实测修正其 §3.2 的 codec 推论）。
- 背景取证：`docs/design/architecture/playback-delivery-optimal-2026-10-13.md`、`docs/bugs/BUG-230.md`、`docs/bugs/BUG-851.md`。
- 元标准：`docs/standards/design-doc-standard.md`、`docs/standards/module-spec.md`。

## 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-11-09 | 建档。Edge/Chrome 双内核 22 组用例 + 三轮稳定性复测 + ffmpeg 资源量化；给出 A/B/C 对比并定案选 A；未改产品代码 | 用户 2026-11-09「多种情况都试一下…确认下选哪个」 |
