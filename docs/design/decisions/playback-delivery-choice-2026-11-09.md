---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-09「多种情况都试一下，然后拿出一个前端播放的最优方案和备选方案对比下，然后确认下选哪个」；由实测结果定案）
decided-at: 2026-11-09
landed-in: 裁定档不落地；A′ 虚拟索引结论已承接于 docs/standards/ohc-format.md §2–§4 与 docs/design/specs/feature-ohc.md；实测数据在 .workbuddy-ai/probe-ohc/（gitignored）
superseded-by: —
scope: 前端播放投递方案的实测对比与定案。含两轮可复现判据、方案对比表、选择结论、代码落点，以及第二轮补测的不可解格式 / 音轨 / 解码器切换 / 空间占用等维度。本文不是容器规格，不定义 .ohc 字节布局、端点字段与任务表
enforced-by: 代码前置规格。改动 MediaViewer.tsx / VideoPlayer.tsx / orig-media 投递层之前，须依 docs/standards/module-spec.md 补对应模块规格；本文只给出定案与判据
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md；docs/design/architecture/playback-delivery-optimal-2026-10-13.md；BUG-230；BUG-851；.workbuddy-ai/probe-ohc/probe.cjs；probe2.cjs；space.cjs；results_summary.md；results2_summary.md
---

# 前端播放投递方案：实测对比与定案（2026-11-09）

> **定案（含 2026-11-09 第二轮补测修正）**：选 **方案 A′ —— `.ohc` 虚拟索引（manifest 指向已有集文件 + 字节偏移）
> + 后端按集 Range 直投 + 前端原生 `<video src>` + `ended` 连播**；并强制四条约束（§4 展开）：
> ① **每集片段必须可随机定位**（零转码 remux 成分片 / moov 前置），不得塞整块未分片文件；
> ② **逐集实际探测视频与音频可解性**，不可解集显式标记并给降级路径，禁止用 `canPlayType` / 扩展名白名单做准入；
> ③ **不复制一份物理字节副本**——物理拼接会让磁盘多占 100%，虚拟索引只多占约 0.01%；
> ④ **`error` 兜底 + 跳过**——中间一集不可解时不触发 `ended`，纯 `ended` 链条会卡死。
> **备选**是方案 B（同一索引派生 fMP4 分片视图，MSE `changeType` 或原生 m3u8 拼成一条连续时间轴），
> 附加约束：整季分片时间轴必须预先已知并调用 `endOfStream()`；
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
| 数据 | `.workbuddy-ai/probe-ohc/results_edge2.json`、`results_chrome.json`、`results_edge_repeat.json`；第二轮 `results2_edge2.json`、`results2_chrome.json`、`space_results.json` |
| 第二轮 | `make_fixtures2.sh`（不可解格式 / 8 种音轨 / 带音轨 fMP4 / 6 集季）+ `space.cjs`（空间账本）+ `probe2.cjs`（能力矩阵、解码器切换、错误链、字幕、内存） |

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
**范围收窄（§7.1 补测）**：本节只证明所测的 HEVC / AV1 / VP9 / H.264 在这台机器上可解，**不得外推为「codec 不再是约束」**；
MPEG-4 Part 2 / MPEG-2 Video / ProRes / FFV1 在两内核都报 media error 4，能力查询与真实解码双向不一致。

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

| 判据（★ = 结构判据） | **A′ 最优**：`.ohc` 虚拟索引（manifest 指向已有集文件 + 偏移）+ 按集 Range 直投 + 原生 `<video src>` + `ended` | **B 备选**：同一索引派生 fMP4 分片视图 + MSE / m3u8 连续时间轴 | **C 淘汰**：现状 `/stream` ffmpeg live 转码 |
|---|---|---|---|
| ★ 单文件管理散落文件 | ✅ 虚拟索引 + 各集字节区间，**零字节副本** | ✅ 同一索引 + 分片视图 | ❌ 散落文件 + 每路作业态 |
| ★ 打开即见剧集列表 | ✅ `/ohc/meta` | ✅ `/ohc/meta` | ❌ |
| ★ 单集 duration / seekable | 10.000 / 10 | 10.033 / 10.033 | 4.167→6.017 漂移 / **0** |
| ★ 任意定位误差 | **0** | **0**（跨集 seek 到 21.023s） | **2.883**（拖到 2.917 被钳回 0.033） |
| ★ 原生 `playbackRate` 2x / 4x | 2.00 / 分片后 3.77–3.82 | 2.00 / 3.78–3.83 | 0.92–1.03 / ≈1（被锁） |
| ★ `ended` 集间续播 | ✅ 7–9 ms 切换 | ✅ 原生连续，无需切换 | ❌ 不触发 |
| ★ 异构格式作为整体播放 | 播放列表语义（每集独立解码，各自完整时间/格式） | ✅ 真·30.033s 连续时间轴、跨 3 种 codec | 靠转码强行统一 |
| ★ 播放关键路径 ffmpeg | **0** | **0**（仅离线一次性 `-c copy`） | **1 路/播放，2504 ms / 14.4 s CPU** |
| ★ 每集保留完整时间与格式 | ✅ | ✅ | ❌ 估算时长 |
| ★ 磁盘额外占用（6 集实测，§7.4） | **+0.0093%**（虚拟索引 888 B） | 同左（同一索引） | 散落文件 + 每路作业态 |
| ★ 增删单集代价（200 MiB 实测，§7.4） | **4.9 ms**（改写索引） | 同左 | 播放时重新触发转码 |
| ★ 不可解格式处理（§7.1 / §7.2） | 逐集探测 + 显式降级；每集独立解码，一集不可解不污染其他集 | 需整条时间轴预先验证；一处不可解会断链 | 靠转码强制统一（代价 §2.5） |
| ★ 解码器切换损耗（§7.3） | **≈40 ms/次**，与同 codec 无差异；8 次切换 JS 堆 +26 KB | `changeType` 切换墙钟 24–33 ms，但 p95 帧间隔 33→50 ms、2–7 次 >50 ms 抖动 | 编码器常驻 |
| ★ 音轨（§7.2） | 逐集独立音频解码器；不可解音轨需单独探测 | `changeType` 需同时切换音视频 mime | 转码统一为 AAC |
| 跨内核一致性 | ✅ Edge/Chrome 156（**AC3/EAC3 除外：Edge 可解、Chrome 静音**） | ✅ 同上 | — |
| 实现成本 | **最低**：复用 `serve_local_subrange`；去掉 stream-first；恢复原生 `playbackRate`；新增逐集探测与 `error` 跳过 | 高：分片索引 + MSE 编排 + `changeType`/`timestampOffset` + 整季时间轴预验证 | 已有 |
| 主要代价 | 无跨集单一进度条；未分片素材 4x 会掉速、不可解集需降级（故 §4 四条强制约束） | 前端多一层播放器编排；TS 版 m3u8 的 4x 掉到 1.2–2.6；`changeType` 有 2–7 次 >50 ms 抖动 | 全部能力失守 |

## 4. 定案与理由

**选 A′（A + 第二轮补测修正）。** 它是唯一用最小改动同时命中核心裁定的路：单文件管理 + 打开见剧集列表 + 单集/多集播放 + 每集完整时间格式 + 播放路径零 ffmpeg + 直出 + 2x/4x + 任意定位 + `ended` 续播。
实测结构判据全绿且三轮稳定；代码落点现成（§5）。

**A′ 的四条强制约束（必须一并落地）**：

1. **每集片段可随机定位**——零转码 remux 成分片或 moov 前置，不得存整块未分片文件。依据 §2.4：同一内容分片后 4x 由 1.5–2.5 恢复到 3.77–3.83。§7.4 实测这条约束**不增加空间**（`-c copy` fMP4 比原文件还小 1.4%，6 集一次性 952.7 ms）。
2. **`.ohc` 是虚拟索引，不是物理字节副本**——manifest 记录每集的 `path / base / total / codec / 分片边界`，后端按 `[base, base+total)` 从**已有文件**直投。依据 §7.4：物理拼接在保留原始文件时多占 **100%** 磁盘，虚拟索引只多占 **0.0093%**，且两者播放结果逐项一致；200 MiB 文件中间插一集，物理重写 279.5 ms vs 索引改写 4.9 ms（**57×**）。删除原始文件并非零成本：`cache::resolve_item_path` 是 `cache.rs` / `hash_backfill.rs` 等十余处共用的唯一路径解析链，删了会断 `bytesPresence`、content_hash 归集与导出预览。
   > **M12（2026-11-26）已覆盖本条的写入口径**：用户明确「.ohc 单文件负责保存视频、多集、基础信息……不存标题/来源」，写入格式改为 schema=3 **自包含容器**（payload 必在 `.ohc` 内，原始媒体可删）。「零复制虚拟索引」**仅保留为 schema=2 兼容读**，不得再当作新写入目标；本条实测数据仍作为「为何不采用物理拼接索引」的历史证据，不再作为「新文件不复制字节」的判据。
3. **逐集实际探测视频 + 音频可解性**——依据 §7.1 / §7.2：MPEG-4 Part 2 / MPEG-2 Video / ProRes / FFV1 两内核都报 media error 4；AC3 / EAC3 在 Edge 可解、在 Chrome 静音；DTS 两内核都静音；而这些静音失败**不触发 error**、`ended` 照常触发。能力查询与真实解码双向不一致（MP3-in-MP4 返回 `''` 却能解），因此准入判据必须是「实际解出字节」，不是 `canPlayType` 或扩展名白名单。不可解集在列表里显式标记，并给离线 `-c copy` 或按需转码的降级路径。
4. **`error` 兜底 + 跳过**——依据 §7.5：中间一集不可解时 `ended` 不触发，纯 `ended` 链条会卡死。

**解码器切换损耗不构成换方案的理由**（§7.3）：每集换 `src` 的异 codec 切换 ≈40 ms，与同 codec 无系统差异；4 集连播主线程 156–159 ms、GPU 进程 CPU 1.78 s 随播放时长线性增长而不随 codec 种类增长；8 次异 codec 切换 JS 堆仅 +26 KB。用户担心的「播放期间切换解码器」主要发生在 B 的连续时间轴里：`changeType` 墙钟 24–33 ms 但帧间隔 p95 由 33.4 升到 49.9–50 ms、出现 2–7 次 >50 ms 抖动。

**B 不作为当前方案，但索引要给它留出口。** B 实测可行（30.033s 三 codec、跨集 seek 0、4x 3.79），它是唯一能给出「整季一条进度条、跨集无缝拖拽」的路。
用户要的是直出、不是播放器栈，因此现在不引入 MSE 编排；但 `.ohc` 索引须记录每集的分片边界与 codec，使 B 将来能从**同一个文件**派生，不必再造第二个容器。
触发条件明确：产品需要跨集单一连续时间轴时启用；启用时必须满足 §7.3 的新增约束——**整季分片时间轴预先已知并调用 `endOfStream()`**，反证用例 `MSE-SWITCH-NO-EOS` 显示否则 `duration=Infinity`、`ended` 永不触发。

**C 淘汰**：§2.4 / §2.5 显示它在每一项结构判据上失守，且是唯一把编码器放在播放关键路径上的方案；§7.4 又补上一条：统一重编码在这批素材上使体积 **+104%**（CRF23）并额外消耗 22.1 s CPU，还带画质损失，并非「统一格式就能省空间」。

## 5. 代码落点（本轮不改代码，供后续补规格时定位）

| 层 | 落点 | 要改什么 |
|---|---|---|
| 前端选源 | `tauri-shell/src/components/MediaViewer.tsx`（`streamSrc ?? src` / `nativePlayable`） | 去掉 stream-first，改为 `.ohc` 索引选源 |
| 前端播放 | `tauri-shell/src/components/media/VideoPlayer.tsx`（`streamUrlAtRate`、`?speed=N` FRC、`playbackRate` 锁 1、`END_EPSILON_SEC`） | 恢复原生 `playbackRate` / `seek` / `ended`，删 FRC 变体与 epsilon 兜底 |
| 能力判定 | `tauri-shell/src/api/media.ts::isBrowserNativePlayable` | 不再用 `canPlayType` / 扩展名白名单做准入；改为逐集实际探测（含音频字节），不可解集显式标记 + 降级（§7.1 / §7.2） |
| 错误兜底 | `MediaViewer.tsx` / `VideoPlayer.tsx` 的 `ended` 链 | 增加 `error` → 标记 → 跳到下一集，避免中间一集不可解时链条卡死（§7.5） |
| 索引形态 | `.ohc` manifest（新增） | **虚拟索引**：`path / base / total / codec / 分片边界` 指向已有文件，不复制字节；改写只动 manifest（§7.4） |
| 后端投递 | `download-engine/crates/orig-media/src/routes.rs::serve_local_subrange` | 复用 `[base, base+total)` 语义解析 `.ohc` 索引并按集/分片 Range 直投；路径解析必须走 `cache::resolve_item_path` / `Store::download_root()` 链 |
| 旧作业链 | `orig-media/src/transcode.rs::enqueue_collection`、`TranscodePanel.tsx`、`CollectionPackDialog.tsx` | 撤除播放时的转码作业态（离线 `-c copy` 与播放解耦） |
| 预载 | `MediaViewer.tsx` 预载地址 | 与选源规则逐字符对齐，不再对齐 `?speed=N` |

## 6. 边界

- 本轮**未改任何产品代码**；实测只在 `.workbuddy-ai/probe-ohc/` 下进行，该目录 gitignored。
- 本文是**方案定案**，不是 `.ohc` 容器规格：字节布局、端点字段、状态模型、刷新频率仍须依 `docs/standards/module-spec.md` / `design-doc-standard.md` 补齐后才可动代码。
- `status=decided` 只针对「选哪个方案」，不表示已实现；`docs/standards/ohc-format.md` 与 `docs/design/specs/feature-ohc.md` 在 2026-11-26 已按 M12/M13 重写为 `decided` 真源（前者字节契约、后者检索主线），**不再是 `superseded`**；本档只作方案定案与实测证据，写入口径以 M12 覆盖注（§4 约束②）为最新。
- 4x 倍速、underrun、帧间隔为吞吐观察，随机器负载变化；定案只依赖 §3 的 ★ 结构判据。
- §7 的自动播放结论**有已知前提**：CDP 驱动固定带 `--mute-audio`，`AUTOPLAY-LATE` 在瞬时用户激活已过期（`isActive=false`）时不静音 `play()` 成功，但不能外推到真实 app GUI；最终须由用户在 WebView2 GUI 里复核「带声音的 `ended` 自动续播」。
- §7 的不可解格式清单只覆盖本机 Edge/Chrome 156 与本次 8 种音轨 / 6 类视频编码；换内核、换硬件解码器、换系统解码包后必须重新探测，不得把清单写死进代码。

## 7. 第二轮补测：上一轮未覆盖的维度（2026-11-09）

> 用户指出第一轮「没有考虑浏览器不支持的格式、不统一转码时多格式合并后播放期间切换解码器的损耗、空间占用，以及其他相关方面」。
> 本节全部为实测，不是推测。复现：`bash .workbuddy-ai/probe-ohc/make_fixtures2.sh` →
> `node .workbuddy-ai/probe-ohc/space.cjs` → `PROBE_TAG=edge2 node .workbuddy-ai/probe-ohc/probe2.cjs`，
> 再用 `PROBE_BROWSER=<chrome.exe>` 跑 Chrome 对照；原始数据 `results2_*.json` / `space_results.json`。

### 7.1 浏览器确实存在不可解格式，且能力查询双向不可靠

| 素材 | 编码 | Edge 156 | Chrome 156 |
|---|---|---|---|
| `u01_mpeg4.mp4` | MPEG-4 Part 2 | media error 4 / 0 解码字节 | 同 |
| `u02_mpeg2.ts` | MPEG-2 Video / TS | media error 4 | 同 |
| `u05_prores.mov` | ProRes / MOV | media error 4 | 同 |
| `u06_ffv1.mkv` | FFV1 / MKV | media error 4 | 同 |
| `u03_hi10.mp4` | H.264 High 10 (`yuv420p10le`) | duration 10 / 4.44 MB 解码 / `ended` | 同 |
| `u07_h264_mkv.mkv` | H.264 / MKV | duration 10 / `ended` | 同 |

⇒ 不能按 codec 名或容器一刀切；Hi10P 与 MKV 都可解，MPEG-4 Part 2 与 ProRes 不可解。
`canPlayType('video/mp4; codecs="avc1.64001f,mp4a.40.34"')` 返回 `''`，但 MP3-in-MP4 音频实际解出 104832 B；
`canPlayType('video/x-matroska')` 返回 `maybe`，FFV1 版却直接报错。
**第一轮把「本机可解 HEVC / AV1 / VP9 / H.264」外推成「codec 不再是约束」是过度推广，本档 §2.3 据此收窄。**

### 7.2 音轨与跨内核分歧：静默失败比报错更危险

第一轮所有夹具都用了 `-an`，音轨从未进测试。本轮 8 种音轨实测 `webkitAudioDecodedByteCount`：

| 音轨 | Edge | Chrome | 备注 |
|---|---|---|---|
| AAC / MP3 / FLAC / Opus / VP9+Opus | 78–104 KB | 同 | 两内核一致 |
| **AC3 / EAC3** | **可解**（106496 B） | **0 B（静音）** | `canPlayType` Edge `probably` / Chrome `''`；MSE `isTypeSupported` Edge true / Chrome false |
| **DTS（MKV）** | **0 B** | **0 B** | 视频正常播、`ended` 正常触发 |

⇒ 不可解音轨**不触发任何 error**，用户只看到「这一集没声音」。准入判据必须视频、音频分开实际探测。
`tauri-shell/src/api/media.ts::isBrowserNativePlayable` 的 `hevc/av01` 排除项过时（§2.3），本轮又发现 AC3/EAC3 跨内核分歧，白名单整体不可用作准入。

### 7.3 不统一转码时，播放期间切换解码器的损耗

格式 `loadToMetadataMs / loadToFirstFrameMs / gapFromPrevFrameMs`（ms），A 为每集换 `<video src>`：

| 用例 | Edge | Chrome | 主线程 TaskDuration |
|---|---|---|---|
| 同 codec 2 集 | 11/38、8/30/67 | 7/38、9/33/67 | 80.9 / 79.5 ms |
| h264+aac → vp9+opus | 11/47、9/44/50 | 8/28、6/37/83 | 80.8 / 77.7 ms |
| 四 codec 连播 | 8/39、7/25/67、12/83/133、8/32/67 | 9/34、7/33/67、8/41/67、11/39/83 | 155.9 / 158.7 ms |

- 异 codec 与同 codec **无可分辨差异**；每次切换约 40 ms（2 集 80 ms、4 集 157 ms，线性），帧间隙主要 67 ms，最坏 133 ms。
- GPU 进程 CPU：2 集 0.55–0.68 s、4 集 1.78 s ⇒ 随播放时长增长，不随 codec 种类增长。
- `LEAK-8`：8 次异 codec 切换 JS 堆 6006633 → 6032841 B（+26 KB，约 3.2 KB/次），video 元素恒为 1 ⇒ 无泄漏趋势。
- 跨集分辨率 1080p → 360p：`videoWidth` 1920→640，两集 `ended` 都触发；B 的 `MSE-RES-CHANGE` 同 mime 下 p95 33.4 ms、0 次 >50 ms 抖动。

B（同一 `<video>` 内 MSE `changeType`，**播放中真实切换**，非第一轮的一次性预缓冲）：

| 用例 | 切换墙钟 | 帧间隔 p95 / max | >50 ms 抖动 | duration | `ended` |
|---|---|---|---|---|---|
| 同 codec 追加（对照） | 25–32 ms | 33.4 / 33.6 ms | **0** | 20.066 | ✅ |
| `changeType` h264+aac → vp9+opus | 24–33 ms | **49.9–50 / 50–66.6 ms** | **2–7** | 20.041 | ✅ |
| 不提前 `endOfStream()` 反证 | 24–34 ms | 49.8 / 66.4 | 3–9 | **Infinity** | ❌ |

⇒ 解码器重配置的抖动**只在 B 的连续时间轴里出现且很轻微**；A 的每集独立解码没有这项代价。
B 另外多一条硬约束：整季分片时间轴须预先已知并 `endOfStream()`，否则 duration 无限、`ended` 永不触发，连播机制失效。

### 7.4 空间占用：物理拼接 vs 虚拟索引

6 集素材合计 `9,581,872 B (9.14 MiB)`，实测：

| 形态 | 体积 | 相对原始 |
|---|---|---|
| **物理拼接 `.ohc`**（16 B header + 503 B 索引 + 全部字节） | 9,582,375 B | +503 B（+0.0052%）；**若保留原始文件就是 +100% 重复占用** |
| **虚拟索引 `.ohc`**（manifest 指向已有文件 + 偏移） | **888 B** | **+0.0093%，零重复** |
| 每集 `-c copy` → fMP4 分片（满足「可随机定位」） | 9,445,830 B | **−1.4%**，6 集一次性 952.7 ms |
| 每集 `-movflags +faststart` | 9,456,781 B | −1.3% |
| 每集 `-c copy` → MPEG-TS | 10,285,292 B | +7.3% |
| 统一重编码 H.264/AAC `-crf 23 -preset veryfast` | 19,536,425 B | **+104%**，22.1 s CPU + 画质损失 |
| 统一重编码 `-preset ultrafast`（默认 CRF） | 153,017,930 B | **+1497%**，16.2 s CPU |

- 索引增长 ≈139 B/集：N=1 → 133 B，N=6 → 808 B，N=1000 → 138,829 B（1000 集索引仍只占单集文件的 13%）。
- **编辑代价**：200 MiB 物理文件中间插入一集需重写插入点后全部字节，实测 279.5 ms（271–311 ms）；虚拟索引同一操作 4.9 ms（3.5–7.3 ms），**57×**，且随文件线性放大（20 GiB 整季按实测吞吐外推约 28 s vs 5 ms）。
- 物理与虚拟播放逐项一致：`OHC-PHYS-E2` / `OHC-VIRT-E2` 均 duration 10、`ended=true`、`videoBytes=231135`、Range 请求 3 次。
- 删除原始文件并非「零成本」：`cache::resolve_item_path` 是 `cache.rs` / `hash_backfill.rs` 等十余处共用的唯一路径解析链（BUG-420/421/772、BUG-810 的 content_hash 归集、`bytesPresence`、导出预览），删了要全链重定向。⇒ **虚拟索引是唯一同时满足「单文件管理」与「零重复占用」的形态**。

### 7.5 其他第一轮完全没测的维度

| 维度 | 实测结果 |
|---|---|
| 自动播放策略 | `AUTOPLAY-LATE`：第 2 集 `navigator.userActivation.isActive=false`（瞬时激活过期）、`muted=false`，`play()` 两内核均成功且无 `NotAllowedError`。⚠️ 驱动固定带 `--mute-audio`，结论不能外推到真实 GUI，须用户终验（§6）。 |
| 错误中断 | `ERR-CHAIN`：中间一集 MPEG-4 Part 2 报 media error 4、不触发 `ended`，纯 `ended` 链条卡死 ⇒ 必须 `error` 兜底 + 跳过。 |
| 外挂字幕 | `SUBTITLE-SRC` / `SUBTITLE-MSE`：WebVTT `textTracks[0].cues.length = 2`、首条 cue 正确，原生 src 与 MSE blob 两种投递都可读。 |
| 请求数 | 打开即见列表只需 1 次 `/ohc/meta`；单集播放 3 次请求（含 Range）；MSE 每次切换 4 次分片整取、Range 数为 0。 |
| 跨内核一致性 | 22+ 组用例两内核一致，唯一实质分歧是 AC3 / EAC3（§7.2）。 |

## 关联

- 上位：`docs/README.md`、`docs/design/INDEX.md §0`、`AGENTS.md §0`。
- 核心裁定：`docs/design/decisions/ohc-core-ruling-2026-11-09.md`（本文以其 §1 四条核心为判据来源，并以 §2.3 实测修正其 §3.2 的 codec 推论）。
- 背景取证：`docs/design/architecture/playback-delivery-optimal-2026-10-13.md`、`BUG-230`、`BUG-851`。
- 元标准：`docs/standards/design-doc-standard.md`、`docs/standards/module-spec.md`。

## 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-11-09 | 建档。Edge/Chrome 双内核 22 组用例 + 三轮稳定性复测 + ffmpeg 资源量化；给出 A/B/C 对比并定案选 A；未改产品代码 | 用户 2026-11-09「多种情况都试一下…确认下选哪个」 |
| 2026-11-09 | 补测修正。新增不可解格式 / 音轨 / 跨内核分歧 / 解码器切换损耗 / 空间占用 / 自动播放 / 错误中断 / 字幕 / 分辨率等维度；定案由 A 收窄为 **A′（虚拟索引 + 逐集可解性探测 + `error` 兜底）**；§3 对比表加 6 行、§4 改四条强制约束、§5 加 3 个代码落点、新增 §7、§6 加两条前提。仍未改产品代码 | 用户 2026-11-09「有没有考虑到前端浏览器不支持的格式…切换解码器这些损耗高不高? 空间占用呢? 相关的其他方面你完全没有考虑吧?」 |
