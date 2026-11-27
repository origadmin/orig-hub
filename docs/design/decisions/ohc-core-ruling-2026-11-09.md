---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-09 以「OK」确认 `.ohc` 核心诉求复述，并授权撤回上一轮跑偏的载体重裁裁定及其导航）
decided-at: 2026-11-09
landed-in: docs/standards/ohc-format.md（字节契约）；docs/design/specs/feature-ohc.md（检索主线）；2026-11-27 schema=3 主链落地于 orig-media/src/ohc.rs 与 routes.rs
superseded-by: —
scope: `.ohc` 核心诉求确认 + 撤销 2026-11-09 载体重裁裁定的错误取证与推论。本文不是格式规格，不含技术方案、接口字段、任务表与待拍板清单
enforced-by: 代码前置规格。方案定案见 docs/design/decisions/playback-delivery-choice-2026-11-09.md；容器规格依 module-spec.md 补齐前不得动产品代码，也不得把本文或任何已撤回的 `.ohc` 档当作写代码依据
ref: docs/design/decisions/ohc-carrier-redesign-2026-11-09.md（已撤回）；docs/design/architecture/playback-delivery-optimal-2026-10-13.md；BUG-851；BUG-230；tauri-shell/src/api/media.ts
---

# `.ohc` 核心裁定与上一轮裁定的撤回（2026-11-09）

> **★ 本档只做两件事**：确认 `.ohc` 要解决的问题是什么；撤回上一轮方向跑偏的裁定。
>
> **本文不是规格**：不定义容器字节、不定义端点、不定义字段、不排任务、不列待拍板项。
> 播放投递方案已于 2026-11-09 实测裁定，见
> [`playback-delivery-choice-2026-11-09.md`](playback-delivery-choice-2026-11-09.md)；
> 容器字节与接口字段依 `module-spec.md` 补齐前，仓内产品代码一行不动。

---

## 1. 核心（用户原话 + 确认）

用户 2026-11-09 纠正原话：

> 「不对,不是核心,或者说有偏离. 当前剧集的合并播放,单集播放是作为核心点. 我们要改的是实现点. 原本是通过ffmpeg,原因是不同视频,不同格式无法作为一个整体播放. .ohc标准的一个解决问题的点就是ffmpeg作为中间转码层,大量占用了资源. 最后一点就是多个散列文件统一管理(单文件),直接支持多集播放. 而现在的问题是你说的hls不行,要MP4的问题. hls如果不支持,那浏览器的播放核心是什么? 怎么能播放hls,m3u8的? 这点是你之前分析的核心漏洞. 而如果mp4支持,那又为什么播放会卡顿? 这几点违反逻辑.」

助手复述、用户以「OK」确认的核心：

1. **核心是「剧集合并播放 / 单集播放」这个实现点**，不是文档分类、不是新建播放栈、也不是把内容统一成某一种容器。
2. 原本靠 ffmpeg，是因为**不同视频、不同格式无法作为一个整体播放** —— 这是 `.ohc` 必须解决的原始问题，不得回避。
3. `.ohc` 要干掉的是 **ffmpeg 作为中间转码层的资源占用**（服务端、播放关键路径上的重新编码）。
4. `.ohc` 要拿到的是 **多个散列文件统一管理成单文件、直接支持多集播放**，每集保留完整时间与格式信息。

> 用户此前另一段原话**仍然有效，未被本档撤回**：「前端请求 → 后端服务能力（单文件、正常多集显示），单集、多集播放，每个视频完整的时间、格式；不再有后端转码状态；`.ohc` 通过前端请求可直接跳转打开到文件对应位置传输给前端播放；取消了中间 ffmpeg 转码的流程。」

## 2. 撤回范围

`docs/design/decisions/ohc-carrier-redesign-2026-11-09.md`（提交 `e10d5b49`）**整体撤回**，`status` 改 `superseded`。以下结论一律作废，**不得作为判据或写代码依据**：

| 位置 | 被撤回的结论 |
|---|---|
| §3.2 可播矩阵 | 「浏览器默认支持 = MP4/WebM 完整文件 + `<video src>`」；把 HLS/m3u8、TS、fMP4、MSE 一律标 ❌ |
| §3.3 / §12-Q1 | 「TS/HLS 与浏览器默认支持互斥」「严格字面 vs MSE + hls.js 二选一」这个伪问题 |
| §4 | 以「浏览器默认支持」为由淘汰 HLS / MSE 载体选项 |
| §6 / §6.5 | 「每集必须是完整 MP4/WebM」的 mime 约束 |
| §12 / V11 | 「不许 MSE / hls.js / dash.js」判据；3 项待拍板清单 |
| §8 / §14-G8 | T01–T08 任务表；「旧档禁 MSE/HLS 结论已被推翻」的判定 |
| §1 复述 | 把「打开见列表、点集即播」当成目标（把手段当目的，抹掉了异构统一诉求） |

**不撤回**的只有用户原话本身（§1 第 5 段），以及该档 §2 对仓内代码路径的客观取证。

## 3. 撤回依据（两个逻辑漏洞的技术核准）

### 3.1 「HLS 不支持，那浏览器的播放核心是什么」

- Chromium 的 media 管线是 `Pipeline → Demuxer → Decoder → Renderer`；其中 Demuxer 与软解实现来自 FFmpeg（`FFmpegDemuxer` / `ffmpeg_video_decoder.cc`），硬解走平台解码器。**浏览器内部本来就在跑 FFmpeg 解复用/解码** —— 客户端、不重新编码、不占服务端资源，这笔成本用户早已在付。
- MSE 是**浏览器内置、无插件的 W3C Web API**。MDN：*"MSE allows us to replace the usual single progressive `src` URI fed to media elements with a reference to a `MediaSource` object"*，且 *"lays the groundwork for adaptive bitrate streaming clients (such as those using DASH or HLS)"*。hls.js 只负责解析 m3u8 清单，并把 TS/fMP4 分片经 `SourceBuffer.appendBuffer()` 喂进**同一个 `<video>`、同一个解码核心**。Safari 则是 `<video src>` 原生认 m3u8。
- ⇒ 「桌面 Chromium `<video src>` 不认 m3u8」是**入口限制**，不是**播放核心能力限制**。上一轮把前者说成后者，并据此禁掉 MSE/HLS，等于**直接否掉 `.ohc` 要解决的异构统一问题**。
- ⇒ 要干掉的只是**服务端在播放关键路径上重新编码**的那个 ffmpeg；浏览器内部的 demux/decode 不是敌人，把它一起禁掉是最关键的一处误判。

### 3.2 「MP4 支持，为什么还会卡顿」

- `docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1.1 A` 实测：`/stream` 命中代理的响应头就是 `content-type: video/mp4`。**卡顿恰恰发生在「原生支持的 MP4」上** ⇒ 容器格式不是自变量。
- 该档 §2.1 给出的真变量是二维的：**「字节可解」×「投递可 seek」**。
  - `/raw` + HEVC 内容：可 seek ✅ / 可解 ❌ ⇒ 卡。**能不能解由 codec 决定，不由容器决定**；`tauri-shell/src/api/media.ts:475-481` 的白名单是 `h264|avc|vp9|vp09|mjpeg|mpeg4`，明确排除 `hevc/av01/vc1/mpeg2`。BUG-230 当年「raw 直解全程卡顿」是在 472 / 673 两个 **HEVC** 条目上测的（该档 §1.3 行 122），不能推广成「MP4 不行」。
  - `/stream` 冷启动：可解 ✅（转成 H.264）/ 可 seek ❌（0.6–1.7 s 簇状到达的单向增长流）⇒ 卡；`-fpsmax 30` 又把 472 的 60fps 砍半（§1.3 行 123）。由此长出 FRC 变体、代理缓存、无 `ended`、`playbackRate` 锁 1 等一串补丁（§2.2）。
  - `/stream` 命中完整代理：两格全占、不卡，但**要等整整一趟转码**才存在，还会被 LRU 清掉。
- ⇒ ffmpeg 在这条链里解决的从来不是「MP4 不能播」，而是 **codec 不可解** ＋ **不同格式要作为一个整体播**。上一轮把后者抹掉，才把整个设计推向「换一种能直解的容器」。

### 3.3 实测勘误（2026-11-09 追加）

`playback-delivery-choice-2026-11-09.md §2.3` 用 Edge 156 / Chrome 156 实测修正本节推论：

- `hev1` / `av01` / `vp09` 的 `canPlayType` 均为 `probably`，HEVC / AV1 / VP9 / H.264 四种 codec **全部实际可播**
  （duration 10、2x≈2、4x≈3.9–4.0、seek 误差 0、`ended` 触发）。
  ⇒ `isBrowserNativePlayable` 排除 `hevc/av01` 的白名单代码事实仍成立，但「这些 codec 不可解」的推论**不成立**。
- `application/vnd.apple.mpegurl` 的 `canPlayType` 为 `maybe`，原生 m3u8 实测可播；
  裸 `.ts` 作为 `<video src>` 报 `FFmpegDemuxer: open context failed`，
  `MediaSource.isTypeSupported('video/mp2t')` 为 `true` 但裸 TS 实际 append 不工作。
  ⇒ 限制在**入口**，不在播放核心；「能力查询为 true」不等于「可用」。
- 同一 H.264 60fps MP4 完整单文件 4x 掉到 1.5–2.5，改成 `-c copy` fMP4 分片后稳定到 3.77–3.83。
  ⇒ §3.2 的「投递可 seek」判据得到定量支持，且**分片化**是 4x 快速定位的必要条件。
- **第二轮补测收窄（该档 §7.1 / §7.2）**：上一条「四种 codec 可解」只适用于所测 codec 与本机两内核，
  **不得读成「codec 不再是约束」**——MPEG-4 Part 2 / MPEG-2 Video / ProRes / FFV1 两内核均 media error 4；
  AC3 / EAC3 在 Edge 可解、Chrome 静音；DTS 两内核静音，且不触发 `error`、`ended` 照常触发（静默失败）。
  ⇒ §3.2 的二维判据「codec 可解性 × 投递可 seek」由推论升级为**逐集实测视频与音频字节**的硬约束；
  不可解集须显式标记 + 降级路径 + `error` 跳过，`canPlayType` 与扩展名白名单不得作准入。

本节 §3.1 / §3.2 的方向性结论（要干掉的是服务端播放关键路径上的重新编码，不是浏览器内部 demux/decode；
容器不是卡顿的自变量）**由实测确认，不作废**。

## 4. 本轮边界

- 本文只确认核心诉求与撤回范围，不定义容器、端点、字段、任务表，也不列待拍板项。
  **播放投递方案已另行经两轮实测定案**：`playback-delivery-choice-2026-11-09.md`（选 **A′：`.ohc` 虚拟索引 +
  按集 Range 直投 + 原生 `<video src>` + `ended` 连播**，四条强制约束见该档 §4；备选 B 为同一索引派生的
  MSE / m3u8 连续时间轴；淘汰 `/stream` live 转码）。本档 §3.2 的 codec 推论已由该档两轮实测修正，见下方 §3.3。
- **未改任何产品代码**：`download-engine/crates/orig-media/src/och.rs`、`transcode.rs`、`routes.rs`，以及 `tauri-shell/src/components/media/CollectionPlayer.tsx`、`VideoPlayer.tsx`、`MediaViewer.tsx` 全部原样。
- `BUG-851` 正文一字未改，仍作原始裁定与 T1–T5 实现进度证据。
- `.ohc` 实质规格已落成 [`docs/standards/ohc-format.md`](standards/ohc-format.md)（`status: decided`，覆盖**格式定义 / 读取方式 / 格式**三件事），端到端检索主线为 [`docs/design/specs/feature-ohc.md`](specs/feature-ohc.md)（已 `decided`，不复制字节表）；旧 OHC1 二进制容器实现仅 `BUG-851` 留作裁定与进度证据，不再是格式真源。
- 依 `docs/standards/module-spec.md`：新增 / 改动 `.ohc` 功能前，须先依上述定案补齐模块规格；**缺规格不动代码**。

## 关联

- 上位：`docs/README.md`、`docs/design/INDEX.md §0`、`AGENTS.md §0`。
- 取证：`docs/design/architecture/playback-delivery-optimal-2026-10-13.md`、`tauri-shell/src/api/media.ts`、`BUG-230`、`BUG-851`、`BUG-850`。
- 被撤回：`docs/design/decisions/ohc-carrier-redesign-2026-11-09.md`。
- 元标准：`docs/standards/design-doc-standard.md`、`docs/standards/module-spec.md`。

## 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-11-09 | 建档。确认 `.ohc` 核心诉求；整体撤回 `ohc-carrier-redesign-2026-11-09.md` 的取证与推论；更正四处导航与三份档的 `superseded-by` 链。未写新规格、未改产品代码 | 用户 2026-11-09 纠正原话（§1）与「OK」确认 |
| 2026-11-09 | 补正引用：`.ohc` 实质规格已落成 `ohc-format.md`（`decided`，覆盖格式定义 / 读取方式 / 格式），`feature-ohc.md` 转 `decided` 检索主线；本档 §关联 不再称二者 `superseded` | 用户质询「文档更乱、.ohc 只有三件事」，据 `playback-delivery-choice-2026-11-09.md` A′ 实测收敛为一份实质规格 |
| 2026-11-27 | 补 `landed-in` 真源落点（C1c 陈旧门禁）：规格已落 `ohc-format.md` / `feature-ohc.md`，schema=3 主链已落 `orig-media/src/ohc.rs` / `routes.rs` | BUG-1196 复审与主链实现；不再以「裁定档未落地」表述 |
