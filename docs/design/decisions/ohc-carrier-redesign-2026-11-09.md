---
status: superseded
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-09 裁定「技术载体有问题」：改为 前端请求 → 后端服务能力（解析）→ 文件对应位置 → 前端播放；取消中间 ffmpeg 转码流程与后端转码状态；播放格式须为浏览器默认支持的标准格式）
decided-at: 2026-11-09
landed-in: 无（本档已撤回；未落地、也不得落地）
superseded-by: docs/design/decisions/ohc-core-ruling-2026-11-09.md
scope: `.ohc` 技术载体重裁（**已整体撤回**）：从「后端 ffmpeg 切片 + 自定义拼接容器 + 转码作业」改为「单文件索引 + 前端请求 + 后端解析定位 + 标准格式字节直投」
enforced-by: 本文已整体撤回（用户 2026-11-09 指出核心分析有误）；§3 取证、§4 选项、§8 任务表、§12 待拍板、§13 V11 判据一律作废，全文不得作为写代码依据。现行唯一裁定见 superseded-by
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md（现行唯一裁定）；docs/standards/ohc-format.md（旧格式规格，已 superseded）；docs/design/specs/feature-ohc.md（旧链路，已 superseded）；docs/bugs/BUG-851.md（历史裁定与实现进度证据）；docs/standards/design-doc-standard.md §3.2（本档模板）；docs/standards/module-spec.md（代码前置纪律）
---

# `.ohc` 技术载体重裁（2026-11-09 用户裁定）

> # ⛔ 本档已整体撤回（`status: superseded`）—— 全文不得作为判据或写代码依据
>
> 用户 2026-11-09 指出：核心是**剧集合并播放 / 单集播放这个实现点**，不是「换一种浏览器能直解的容器」。
> 本档把「`<video src>` 不认 m3u8」这一**入口限制**误当作**浏览器播放核心能力限制**，
> 进而写下「浏览器默认支持 = MP4/WebM 严格字面」「禁 MSE/HLS」「V11 不许 JS 拼装层」，
> 等于直接否掉了 `.ohc` 要解决的「不同视频 / 不同格式无法作为一个整体播放」这个原始问题；
> 同时把「MP4 支持」当成流畅度自变量，而仓内 `/stream` 返回的正是 `video/mp4` 却仍卡顿
> （真变量是 codec 可解性 × 投递可否 seek × 编码器是否在服务端播放关键路径上）。
>
> **作废范围**：§3.2 可播矩阵、§3.3、§4 淘汰 C、§6 / §6.5 mime 约束、§8 T01–T08、
> §12 三项待拍板、§13 V11、§14 G8，以及 §1 对目标的复述。§2 的仓内代码路径取证仍可复核。
>
> **现行唯一裁定**：[`docs/design/decisions/ohc-core-ruling-2026-11-09.md`](ohc-core-ruling-2026-11-09.md)
> （核心诉求 + 撤回依据）。**播放投递方案已由两轮实测定案**，见
> [`decisions/playback-delivery-choice-2026-11-09.md`](playback-delivery-choice-2026-11-09.md)
> —— 选 A′「`.ohc` 虚拟索引 + 按集 Range 直投 + 原生 `<video src>` + `ended` 连播」，备选 B 为
> fMP4 分片连续时间轴，淘汰 `/stream` live 转码；§7 补测覆盖不可解格式、音轨、解码器切换与空间占用。
> 仓内 `.ohc` 代码仍是旧载体，撤回轮与两轮实测均**一行未动**；`docs/bugs/BUG-851.md` 正文一字未改。

---

## 0. 一屏速查（我要查 X → 去哪）

| 我要查… | 去哪 | 状态 |
|---|---|---|
| 用户到底裁了什么（原话） | **§1** | ✅ 逐句编号 A–H |
| 旧载体实际做了什么（可复核） | **§2.1** | ✅ 代码路径 + 符号 |
| 哪些能力已经存在、可直接复用 | **§2.2 / §2.3** | ✅ `/raw` 原生直解 + `serve_local_subrange` |
| 「浏览器默认支持」到底支持什么 | **§3** | ✅ 硬约束取证，含 MDN 与仓内判定 |
| 有哪些可选技术载体、怎么取舍 | **§4** | ✅ 3 个选项 + 淘汰理由 |
| 已拍板 / 未拍板的边界 | **§5 / §12** | ⚠️ §12 有 **3 项必须用户裁定** |
| 目标链路、索引字段、播放语义 | **§6** | ✅ 已裁定部分的规格草案 |
| 要删掉哪些转码状态与 UI | **§7** | ✅ |
| 实现顺序 | **§8** | ⏸ T01–T08 全部未开始 |
| 本轮红线（未改代码清单） | **§9** | ✅ |
| 可反向证伪判据 | **§13** | ✅ V01–V10 |
| 已知缺口 / 冲突 / 注释漂移 | **§14** | ✅ 8 项 |

### 路径缩写约定（本档内唯一合法简写，均可从仓根定位）

> 本档 §2 起的表格大量使用裸文件名（`<缩写>:<行>` / `<缩写>::<符号>`）。
> 下表是**唯一**映射；未列在此的路径一律写仓根全路径。
> `routes.rs` 在仓内有 **5 个同名文件**，本档**恒指 `orig-media` 那一份**。

| 缩写 | 完整路径（仓根） |
|---|---|
| `BUG-851.md` | `docs/bugs/BUG-851.md` |
| `CollectionPackDialog.tsx` | `tauri-shell/src/components/media/CollectionPackDialog.tsx` |
| `CollectionPlayer.tsx` | `tauri-shell/src/components/media/CollectionPlayer.tsx` |
| `MediaViewer.tsx` | `tauri-shell/src/components/MediaViewer.tsx` |
| `TranscodePanel.tsx` | `tauri-shell/src/domains/plugins/TranscodePanel.tsx` |
| `VideoPlayer.tsx` | `tauri-shell/src/components/media/VideoPlayer.tsx` |
| `data-refresh.md` | `docs/standards/data-refresh.md` |
| `design-doc-standard.md` | `docs/standards/design-doc-standard.md` |
| `feature-ohc.md` | `docs/design/specs/feature-ohc.md` |
| `media.ts` | `tauri-shell/src/api/media.ts` |
| `module-spec.md` | `docs/standards/module-spec.md` |
| `och.rs` | `download-engine/crates/orig-media/src/och.rs` |
| `ohc-format.md` | `docs/standards/ohc-format.md` |
| `routes.rs` | `download-engine/crates/orig-media/src/routes.rs` |
| `transcode.rs` | `download-engine/crates/orig-media/src/transcode.rs` |

---

## 1. 触发诉求（用户原话引用，2026-11-09）

> 「技术载体 有问题. 我们要的是一个前端请求->后端服务能力(单文件,正常多集显示),单集,多集播放,每个视频完整的时间,格式. 不再有后端转码状态,ohc通过前端请求,可以直接跳转打开到文件的对应位置来传输给前端播放. 所以前端以什么方式播放的标准格式(浏览器默认支持),是前端->后端(解析)->文件 这部分要做的. 取消了中间ffmpeg转码的流程.」

逐句拆解（后续章节按此编号回指）：

| 编号 | 原话 | 落到本档 |
|---|---|---|
| **A** | 「技术载体 有问题」 | §4 选项对比；**推翻的是载体，不是 `.ohc` 这个能力本身** |
| **B** | 「前端请求 → 后端服务能力」 | §6.1 链路；后端是**解析 + 定位 + 投递**，不是生产 |
| **C** | 「（单文件，正常多集显示）」 | §6.2 `.ohc` 新定义；§6.4 多集显示语义；§12-Q3 待拍板 |
| **D** | 「单集，多集播放」 | §6.4 |
| **E** | 「每个视频完整的时间，格式」 | §6.3 索引字段最低集 |
| **F** | 「不再有后端转码状态」 | §7 状态模型 |
| **G** | 「ohc 通过前端请求，可以直接跳转打开到文件的对应位置来传输给前端播放」 | §2.3 现成落点 `serve_local_subrange`；§6.5 |
| **H** | 「前端以什么方式播放的标准格式（浏览器默认支持）」 | §3 硬约束取证；§12-Q1 待拍板 |
| **I** | 「前端 → 后端（解析）→ 文件 这部分要做的」 | §6 目标链路；§8 任务表 |
| **J** | 「取消了中间 ffmpeg 转码的流程」 | §5 红线；§9.1 未改代码清单 |

**定性**：这是对 `docs/bugs/BUG-851.md`（2026-11-08 裁定）技术载体的**推翻性重裁**，不是对
`docs/standards/ohc-format.md` 的补充或勘误。按 `design-doc-standard.md §3.2`，被取代的档
只改 front-matter + 加勘误节，**正文一字不改**。

---

## 2. 现状取证（可复核）

### 2.1 旧载体实际做了什么

| 环节 | 证据（仓根相对路径 : 行 / 符号） | 事实 |
|---|---|---|
| 容器 | `download-engine/crates/orig-media/src/och.rs::pack_ohc`、`OHC_MAGIC = b"OHC1"` | 自定义二进制 `header(16B) → index → data 拼接段` |
| 段定义 | `och.rs::OhcSegmentEntry` | `offset / length / duration_ms / video_codec / audio_codec / width / height / title`，**`duration_ms` 是「段」时长** |
| 生成 | `download-engine/crates/orig-media/src/transcode.rs::enqueue_collection`、`::launch_collection`、`build_slice_args` | spawn ffmpeg `-c copy -f segment` 把**每一集切成 N 个 GOP 段**，再拼包；可叠加 `compress` |
| 作业状态 | `transcode.rs`：`job.status = queued/running/done/failed` + `progress` + `finished_at` + `out_bytes` | 后端有完整转码作业生命周期 |
| 端点 | `download-engine/crates/orig-media/src/routes.rs:9108`（`POST /api/media/transcode/collection`）、`:9126`（`/collection/:id/meta`）、`:9176`（`/collection/:id/segment/:n`） | 3 个端点都绑定「转码作业 id」 |
| 路由注册 | `download-engine/crates/orig-daemon/src/routes.rs` | 同上 3 条 |
| 前端入口 | `tauri-shell/src/components/media/SeriesDetail.tsx`（`series-pack-collection` / `series-pack-selected`）→ `CollectionPackDialog.tsx` | 对话框含切片预设、压缩勾选、命令预览 |
| 前端播放 | `tauri-shell/src/components/media/CollectionPlayer.tsx` | 专用播放器逐段换 `src`，注释明写「禁 MSE/HLS」 |
| 状态 UI | `tauri-shell/src/domains/plugins/TranscodePanel.tsx`（`POLL_MS = 1500`、播放 `.ohc` 按钮） | 恒定 1.5s 轮询作业进度 |
| 前端类型 | `tauri-shell/src/api/transcode.ts::CollectionMeta` / `::createCollectionJob` | 字段绑定「段」，无「集」概念 |

**结论**：旧链路是「先生产一个新物理文件、再播它」。用户裁定 B/G/J 要求的是「不生产、只定位」。

### 2.2 仓内已存在的、方向一致的能力（新裁定不是从零开始）

| 能力 | 证据 | 事实 |
|---|---|---|
| 原生直解判定 | `tauri-shell/src/api/media.ts:475 isBrowserNativePlayable()` | 容器白名单 `mp4/mov/m4v/webm` + codec `h264\|avc\|vp9\|vp09\|mjpeg\|mpeg4`；不确定 ⇒ `false` ⇒ 退回 `/stream`（安全默认） |
| 原生源优先 | `tauri-shell/src/components/media/VideoPlayer.tsx:117`、`:1496 streamFirst` | `nativePlayable = true` ⇒ 优先 `/raw` **零转码**直出，失败才回落兼容流 |
| 播放只有一个入口 | `tauri-shell/src/components/MediaViewer.tsx:445 nativePlayable`、`:932`；`store.openViewer` | 长期约定：播放链路 `store.openViewer → MediaViewer → VideoPlayer`，不存在第二份实现 |
| 原文件 Range 投递 | `download-engine/crates/orig-media/src/routes.rs:5716 media_item_raw`；路由 `orig-daemon/src/routes.rs:2424` | `GET /api/media/items/:id/raw` 流式读原字节，**支持 HTTP Range** |
| 格式探测 | `tauri-shell/src/api/media.ts:460 fetchItemFormat()` → `GET /api/media/items/:id/format` | 每集的容器 / 编码 / 宽高 / 时长已有取数端点 |

**关键**：`docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1` 的
「把编码器移出播放路径」与本次裁定同向；仓内 `/raw` 路径已经实现了「零转码直出」，
旧 `.ohc` 是绕开它另起了一条 ffmpeg 岔路。

### 2.3 「直接跳转打开到文件对应位置」已有现成落点

`download-engine/crates/orig-media/src/routes.rs:10672 serve_local_subrange()` 已经实现：

- 把坐标空间限定在文件的 `[base, base+total)` **子区间**；客户端 `Range` 相对子区间；
- `f.seek(SeekFrom::Start(base + start))`（`:10728`）＝ 用户说的「跳转到文件对应位置」；
- 206 / 416 / `Content-Range: bytes start-end/total`（`total` 为该子区间长度，`:10791`）、
  `Accept-Ranges` / `ETag` / `Last-Modified` / 背压限速齐全。

旧段端点 `routes.rs:9210` 已经以 `seg.offset` / `seg.length` 调用它。
**即：G 所需的后端能力已存在，缺的是把它从「ffmpeg 切出来的段」改绑到「一集完整视频」，
并去掉前面的生产环节。** 这是本裁定最省力、最可复核的落点。

---

## 3. 硬约束取证：什么叫「浏览器默认支持」（对应 H）

### 3.1 运行时

Tauri Windows 使用 **WebView2 = 桌面 Chromium**；仓内 `tauri-shell/src/api/media.ts:472`
亦明确写「矩阵依据 Chromium/Edge（Tauri Windows 用的是它）」。
因此判据以**桌面 Chromium** 为准，不以 Safari / Android Chrome 为准。

### 3.2 原生可播矩阵（`<video src>` 直给，无 MSE、无 JS 播放库）

> ⛔ **本节结论已撤回**：下表只在「`<video src>` 直给 URL」这个最窄入口下成立，
> **不代表浏览器播放核心不能处理 HLS/TS/fMP4**。Chromium 的 media 管线内部本就用 FFmpeg
> 做 demux/decode；MSE 是浏览器内置 W3C API，hls.js 只是把分片喂进 `SourceBuffer`。
> 以本表为由排除 MSE/HLS 是错误推论。详见 `ohc-core-ruling-2026-11-09.md §3.1`。

外部依据：MDN *Media container formats (file types)*（2026-11-09 核查，
`https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Containers`）。

| 载体 | MIME | 原生可播 | 说明 |
|---|---|:---:|---|
| MP4（H.264/AVC + AAC；亦 AV1 / VP9 / MP3 / Opus / FLAC） | `video/mp4` | ✅ | MDN 标「All browsers」；只给一种格式时 MDN 推荐 MP4 |
| WebM（VP8 / VP9 / AV1 + Opus / Vorbis） | `video/webm` | ✅ | MDN 标「All browsers」 |
| Ogg / WAV / FLAC / MP3 / ADTS（音频） | 各自 | ✅ | 音频，不构成视频集 |
| MOV / QuickTime | `video/quicktime` | ❌ | MDN：Chrome/Edge 不支持；仓内 `media.ts:479` 虽列入白名单，属**仓内既有判定**，见 §3.5 |
| MKV / AVI / MPEG-2 | 各自 | ❌ | 不在 MDN「All browsers」列 |
| **MPEG-TS（`.ts`）** | `video/mp2t` | ❌ | 不是 `<video src>` 容器；TS 只在 HLS/MSE 链路里由 JS 喂入 |
| **HLS（`.m3u8`）** | `application/vnd.apple.mpegurl` | ❌ | 桌面 Chrome/Edge/Firefox **原生不认**，须 hls.js + MSE；Safari / Android Chrome 才原生 |
| **DASH（`.mpd`）** | `application/dash+xml` | ❌ | 无原生支持，须 dash.js + MSE |
| **fMP4 单独作 `src`** | `video/mp4` | ❌ | `moov` 不在流内、无索引与时长；它是 **MSE 的字节流格式** |
| **MSE / Media Source Extensions** | — | ❌（不是格式） | 是 **API 能力**，用了就必然有 JS 拼装层，不等于「浏览器默认支持的标准格式」 |

仓内 `routes.rs:10835 mime_of_ext_opt()` 含 `"ts" => "video/mp2t"`、
`"mkv" => "video/x-matroska"` 等映射 —— 那是**存储/投递 MIME 表**，
**不能当作「浏览器能直解」的证据**（`mime_of_ext_opt` 注释 `:10832` 本身也只说供投递端点使用）。

### 3.3 与用户上一轮措辞的冲突（如实登记，不改写规格）

用户 2026-11-09 早前描述 `.ohc` 为「相当于一个**解码后的 ts,hls 完整文件**」。
按 §3.2，在本项目运行时下 **TS 与 HLS 都不属于「浏览器默认支持」**。
两句措辞指向两条互斥路线：

- 严格字面（H）⇒ MP4 / WebM **完整文件** + `<video src>` + Range 直投；
- 若原意是「允许 Chromium 的 MSE + hls.js 播放栈」⇒ 需要 JS 播放层，与「浏览器默认支持」字面不符。

**本档不替用户选边**，列为 §12-Q1。上一轮 `feature-ohc.md §1.1` 把「是否改成 TS/HLS 形态」
列为待裁定；本轮用户已明确「浏览器默认支持」，故本档按 **§3.2 严格字面** 写规格草案，
并在 §12-Q1 保留另一分支的入口，**绝不静默按旧措辞实施**。

### 3.4 仓内既有判定比 MDN 更严

`media.ts:475` 明确排除 `HEVC/H.265、MKV、MPEG-TS、AVI、AV1（软件解易卡）`，
且 `MOV` 虽在容器白名单，但 MDN 记 Chrome 不支持 —— 属**仓内既有判定的宽松项**，
实现前须实测（登记 §14-G6）。任何「非原生可解」的集，按现实现会走 `/stream` 实时转码
（`VideoPlayer.tsx:113 compatSrc`），这与 J「取消中间 ffmpeg 转码流程」直接冲突 ⇒ §12-Q2。

---

## 4. 选项对比（≥2 个含取舍，对应 A）

| 维度 | **A. 索引式单文件**（`.ohc` = 清单，零字节复制） | **B. 拼接式单文件**（`.ohc` = 原文件字节顺序拼接） | **C. HLS / MSE 播放列表** |
|---|---|---|---|
| `.ohc` 里是什么 | 每集的定位 + 元数据，**不复制视频字节** | 头部索引 + N 集**完整原文件字节**顺序拼接 | m3u8 + TS/fMP4 分片 |
| 是否 spawn ffmpeg | ❌ 不 | ❌ 不（纯 `copy` 字节） | ✅ 要切片/封装 |
| 是否有后端转码/打包作业 | ❌ 无 | ⚠️ 仍有「拼包」写文件过程（非转码，但是生产） | ✅ 有 |
| 磁盘开销 | 0（指向已有文件） | **+100%**（双份） | +分片副本 |
| 「直接跳到文件对应位置」 | 后端按索引定位到**已有文件** | 后端按 `offset/length` 在 `.ohc` 内定位 | 按分片 URL |
| 浏览器默认支持 | ✅ 原文件本就是 MP4/WebM，`<video src>` 直解 | ✅ 每集区间仍是完整 MP4/WebM | ❌ 需 hls.js + MSE（§3.2） |
| 每集完整时间与格式 | ✅ 索引必填 | ✅ 索引必填 | ⚠️ 由 playlist 推导 |
| 单集 / 多集播放 | ✅ 换 `src` 推进 | ✅ 换 `src` 推进 | ✅ 但由 JS 播放器接管 |
| 与「取消 ffmpeg / 优化性能」契合度 | **最高** | 中（有写盘，但仍零转码） | 最低 |

**裁定取舍**：

- **淘汰 C**：不满足 H 的严格字面（§3.2），且引入 JS 播放栈，与 `BUG-851`「禁 MSE/HLS」的
  历史结论同向冲突但方向不同 —— 这里淘汰的理由是**浏览器默认支持**，不是复用旧结论。
- **A 为推荐**：与 B/C/G/I/J 全句自洽，零字节复制最贴合「优化 app 播放流程和性能」的初衷，
  且 §2.3 的 `serve_local_subrange` 可直接复用。
- **B 保留为备选**：用户说「单文件」且「跳转到文件的对应位置」，若原意是「一个 `.ohc`
  物理文件内装 N 集」，则 B 才对。A/B 的分叉**必须由用户拍板** ⇒ §12-Q3。

> 三个选项都不再包含「`-c copy -f segment` 切片」。旧规格的「段（GOP 片段）」概念
> 在 A/B 中一律被「集（完整视频）」取代 —— 这是 §1-E「每个视频完整的时间」的硬要求。

---

## 5. 裁定（已拍板部分，不待 §12）

| # | 裁定 | 证据 |
|---|---|---|
| R1 | 目标链路是 **前端请求 → 后端服务能力（解析）→ 文件对应位置 → 前端播放**；后端**不生产**新视频字节 | §1-B/G/I |
| R2 | 播放格式必须是**浏览器默认支持的标准格式**（按 §3.2 严格字面：MP4 / WebM 完整文件 + `<video src>`） | §1-H |
| R3 | **取消中间 ffmpeg 转码流程**：不 spawn ffmpeg、不切片、不 remux、不压缩、不生成新视频文件 | §1-J |
| R4 | **不再有后端转码状态**：`.ohc` 域无作业、无进度、无队列、无轮询、无「打包完成」态 | §1-F |
| R5 | `.ohc` 保持**单文件**语义；UI **正常按集显示**，不把多集合并成一个视频 | §1-C |
| R6 | 支持**单集播放**与**多集播放** | §1-D |
| R7 | **每个视频**都要有完整 `duration` 与 `format`（容器 / 编码 / MIME），索引必填、前端可查 | §1-E |
| R8 | 「直接跳转打开到文件对应位置」＝ 后端按索引做**字节区间定位 + HTTP Range 直投**，复用 `serve_local_subrange` | §1-G + §2.3 |
| R9 | 本裁定**推翻技术载体，不撤销 `.ohc` 能力**；旧档保留为历史证据 | §1-A + §3.2 制度 |
| R10 | 本轮**只建档、不改产品代码**；§12 三项未裁定前不选边、不实现 | §9 + 长期约定「默认只做文档不改代码」 |

---

## 6. 目标链路与规格草案（已裁定部分，对应 I）

### 6.1 链路（每步都有落点）

| 步 | 谁 | 做什么 | 落点 / 证据 |
|---|---|---|---|
| 1 | 前端 | 用户点剧集 / 合集，发起请求 | `store.openViewer → MediaViewer`（播放唯一入口，§2.2） |
| 2 | 前端 | 取 `.ohc` 索引（一次） | 新端点，§9 草案；字段见 §6.3 |
| 3 | 后端 | **解析**索引，读出目标集的定位信息 | 纯读，无写盘、无子进程 |
| 4 | 后端 | 按定位信息打开（或 seek 到）**文件对应位置** | `serve_local_subrange(base, total)`，`routes.rs:10672` |
| 5 | 后端 | 以该集**原始标准容器字节** + 正确 MIME + Range 投递 | `206 / Accept-Ranges / Content-Range` |
| 6 | 前端 | `<video src>` 原生解码播放 | `VideoPlayer.tsx`；`isBrowserNativePlayable` 判定 |
| 7 | 前端 | 播完按索引顺序换 `src` ⇒ 多集连播 | `MediaViewer` 既有 `onPlayNext` / `ended` 链路 |

### 6.2 `.ohc` 的新定义

**`.ohc` 不再是「自定义二进制媒体容器」，而是「一个合集的单文件索引 / 清单」**：
一份文件描述 N 集，每集指向既有视频的定位信息与完整元数据。它**不是**可解码的媒体流，
**不是** TS / HLS，也不参与渲染合并；前端拿到的是「集列表」，不是「一个大视频」。

> 与旧规格的根本差异：旧 `.ohc` 的 `data block` 装的是 **ffmpeg 切出来的段字节**；
> 新 `.ohc` 装的是**描述**，视频字节仍在原文件里（选项 A）或按集整段拼入（选项 B）。
> 两者都**不含 GOP 切片**。

### 6.3 索引字段最低集（对应 E「每个视频完整的时间、格式」）

| 字段 | 含义 | 旧 `OhcSegmentEntry` | 状态 |
|---|---|---|---|
| `episodeNo` / `season` | 集号 / 季，UI 正常多集显示 | ❌ 无 | **新增，必填** |
| `title` | 集标题 | ✅ 有 | 沿用 |
| `locator` | 文件定位（A：文件路径 + 可选区间；B：`.ohc` 内 `offset`） | 部分（`offset`） | **改语义：指向「集」而非「段」** |
| `byteLength` | 该集完整字节数 | ✅ `length` | 沿用（语义改为整集） |
| **`durationMs`** | **该集完整时长**（不是切片段长） | ⚠️ 同名但语义错 | **必改语义**，可由 `GET /api/media/items/:id/format` 取真值 |
| **`mime`** | 该集真实容器 MIME（`video/mp4` / `video/webm`） | ❌ 无 | **新增，必填**（见 §6.5） |
| **`codec`** | 视频编码（H.264 / VP9 …） | ⚠️ `video_codec: u8` 枚举 | **改为字符串 + 可判定原生直解** |
| `audioCodec` | 音频编码 | ✅ `audio_codec: u8` | 沿用（改字符串） |
| `width` / `height` | 分辨率 | ✅ 有 | 沿用 |
| `nativePlayable` | 该集是否浏览器原生可解 | ❌ 无 | **新增，必填**（§3.4 / §12-Q2） |

**不变式**：`durationMs` 与 `mime` 缺失 ⇒ 该集**不得进入播放列表**（§13-V04）。
前端进度条 / 格式展示一律读索引，**不许**靠 `<video>` 猜（§1-E）。

### 6.4 单集 / 多集播放与「正常多集显示」（对应 C / D）

- **显示**：UI 仍按 `season / episodeNo` 逐集列，`.ohc` 不改变剧集详情的展示结构；
  「单文件」是**存储/组织**概念，不是「合并成一个视频」。
- **单集播放**：请求某一集 ⇒ 后端只投递该集字节区间 ⇒ `<video>` 拿到一份完整、独立、
  自带索引（`moov` / WebM cues）的标准文件。
- **多集播放**：前端按索引顺序，在 `ended` 时换 `src` 到下一集；**不**做全局虚拟时间轴拼接
  （`VideoPlayer.tsx:75 PlayerTimeline` 是既有合并连播能力，是否复用列为 §14-G7）。
- **跳转**：用户拖进度条 ⇒ 浏览器发 `Range` ⇒ 后端在**该集子区间**内换算，
  `Content-Range` 用该集长度作 `total`（`routes.rs:10791` 已如此）。

### 6.5 后端服务能力：复用点与必须改的两处（对应 G）

复用：`serve_local_subrange`（`routes.rs:10672`）—— 子区间坐标、seek、Range、206/416 全有。

必须改（**实现判据，不是拍板项**，登记 §14）：

1. **MIME 不能按文件路径后缀取**。`routes.rs:10690` 用 `mime_of_ext_opt(path)`，
   而 `.ohc` 后缀不在 `mime_of_ext_opt`（`:10835`）表内 ⇒ 落到 `kind="video"` 兜底
   成 `video/mp4`（`:10695`）。若某集是 WebM / MOV，就会被误标 ⇒ 必须改为
   **按索引该集的 `mime` 传入**，路径后缀只作兜底。
2. **ETag 不能按整个 `.ohc` 文件算**。`routes.rs:10763-10778` 用整文件 `mtime/created` +
   子区间长度算 ETag；选项 B 下不同集若长度相同会**串缓存** ⇒ 必须把集标识
   （`episodeNo` 或 `locator` 哈希）纳入 `content_identity`。

### 6.6 前端播放方式（对应 H）

- **唯一入口**：`store.openViewer → MediaViewer → media/VideoPlayer`（长期约定
  「播放只有一个入口」；「有的页面 A 样式有的 B」先找第二份实现）。
- **不新增第二份播放器**：旧 `CollectionPlayer.tsx` 的逐段播放器随旧载体一起退役，
  不得与 `MediaViewer` 并存（同一动作只留一个入口）。
- **不使用 MSE / hls.js / dash.js**（§3.2 严格字面）；`<video src>` + Range。

---

## 7. 状态模型：删除什么（对应 F）

| 旧状态 / UI | 证据 | 新处置 |
|---|---|---|
| `queued / running / done / failed` + `progress` | `transcode.rs`（collection 作业） | **删除**：`.ohc` 域不再有作业 |
| `POST /api/media/transcode/collection` | `routes.rs:9108` | 退役（新端点见 §9） |
| `/collection/:id/meta` 绑定 job id | `routes.rs:9126` | 改为按 `.ohc` 索引读 |
| `CollectionPackDialog`（切片预设 / 压缩 / 命令预览） | `CollectionPackDialog.tsx` | 退役或改为「选择要纳入的集」，**不得保留 ffmpeg 参数** |
| `TranscodePanel` 的 collection 作业卡 + 「播放 .ohc」按钮 | `TranscodePanel.tsx` | 删除；**不再有打包完成态** |
| 恒定 1.5s 轮询 `POLL_MS` | `TranscodePanel.tsx` | 随之消失；索引只在进入域时取一次（对齐 `docs/standards/data-refresh.md` 的 A/B 模型：空闲零 HTTP） |
| `CollectionPlayer` 逐段 `seg / count` 状态 | `CollectionPlayer.tsx` | 删除（无「段」概念） |

**边界声明**：R4 只针对 **`.ohc` 域的打包/转码作业**。
全局 `/stream` 实时兼容流（`VideoPlayer.tsx:113 compatSrc`）是否也一并取消，
牵涉 §3.4 的「非原生可解格式」处理，属**未裁定** ⇒ §12-Q2，本档不擅自扩大范围。

## 8. 落地任务表（全部 ⏸ 未开始；前置 = §12 三项裁定）

| ID | 任务 | 产物 | 前置 | 判据 |
|---|---|---|---|---|
| T01 | 裁定 §12 三项 | 用户回复 / 本档 §12 回填 | — | §12 每项有 `已裁定` 标记 |
| T02 | 补新格式标准（索引布局 / 字段 / 不变式） | `docs/standards/ohc-index-format.md`（新） | T01-Q3 | `design-doc-standard.md §3.5` 全章 |
| T03 | 重写功能设计书（14 章） | `docs/design/specs/feature-ohc.md`（新版） | T01, T02 | 14 章齐全，§0 速查指向新格式标准 |
| T04 | 补模块规格（索引解析 / 投递端点 / 集列表 UI） | `docs/design/specs/ohc-*.md` | T01, T02 | `module-spec.md §1–§7` 全必填 |
| T05 | 后端：解析索引 + 定位 + 按集 MIME/ETag 投递 | `orig-media/src/routes.rs` 等 | T02, T03, T04 | §13 V01/V03/V05/V06 |
| T06 | 后端：移除 collection 作业链与 ffmpeg 调用 | `transcode.rs` / `och.rs` | T05 | §13 V02/V07 |
| T07 | 前端：集列表 + 单集/多集播放接入唯一入口 | `MediaViewer.tsx` / `api/*.ts` | T03, T04 | §13 V04/V08/V09 |
| T08 | 前端：退役对话框、作业卡、逐段播放器与轮询 | `CollectionPackDialog` / `TranscodePanel` / `CollectionPlayer` | T06, T07 | §13 V07/V10 |

> **顺序铁律**：T02–T04 是**代码前置文档**，必须先于 T05–T08 完成并入库
> （`AGENTS.md`、用户裁定「每行代码都要有标准可查」）。

## 9. 红线

### 9.1 本轮未改的产品代码（逐项可核）

`download-engine/crates/orig-media/src/och.rs`、`transcode.rs`、`routes.rs`、
`download-engine/crates/orig-daemon/src/routes.rs`、
`tauri-shell/src/api/transcode.ts`、
`tauri-shell/src/components/media/SeriesDetail.tsx`、`CollectionPackDialog.tsx`、
`CollectionPlayer.tsx`、`tauri-shell/src/domains/plugins/TranscodePanel.tsx`、
`tauri-shell/src/components/MediaViewer.tsx`、`VideoPlayer.tsx`、`api/media.ts`
—— **全部保持原样**。

### 9.2 文档纪律

- 被取代档只改 front-matter + 追加勘误节，**正文一字不改**（`design-doc-standard.md §3.2`）。
- `docs/bugs/BUG-851.md` 正文不动；它仍是历史裁定与 T1–T5 实现进度的证据。
- 缺陷档状态 / git-bug 状态本轮**一律不动**（`fixed` ≠ `closed`，须用户按编号确认）。
- 本轮本地提交**不推送**（`git push origin main` / `git-bug push` 都不做）。
- 内部分析 / 竞品对标文档不提交 git。

### 9.3 裁定纪律

- §12 三项**未裁定前不许选边**：不得按「用户上一轮提过 ts/hls」静默实施 C 方案，
  也不得把 §12-Q2 默认成「保留 `/stream` 转码」而假装满足 J。
- 规格与代码冲突以**规格**为准；先改规格再动代码。

## 10. 14 章矩阵对照（对应 `design-doc-standard.md §2`）

| # | 章节 | 本档 | 说明 |
|---|---|---|---|
| 1 | 功能定位与边界 | §1 + §5 | 做什么 / 明确不做（§5 R1–R10） |
| 2 | 入口与导航 | §0 + §6.1 步 1 | ○ |
| 3 | 用户流程 | §6.1 + §6.4 | ○ |
| 4 | 动作与按钮清单 | §7（退役清单） | ○；新增按钮清单 `❌ 待补：新功能设计书 §4 / 载体未定稿 / T03 负责` |
| 5 | 展示说明 | §6.4 + §7 | ○；空/错/加载/降级态 `❌ 待补：新功能设计书 §5 / 载体未定稿 / T03 负责` |
| 6 | 组件排布与前端逻辑 | §6.5 + §6.6 | ○ |
| 7 | 展示内容与字段 | §6.3 | `—`（decisions 不适用）；字段最低集在此以取证形式给出，**正式字段表归 T02/T03** |
| 8 | 状态定义 | §7 | ○ |
| 9 | 接口请求 | §11 | `—`（decisions 不适用）；草案放 §11，**正式契约归 T02/T03** |
| 10 | 刷新频率 | §7 末行 | `—`（decisions 不适用）；对齐 `data-refresh.md`，正式判据归 T03 |
| 11 | 后端逻辑 | §2.3 + §6.5 | ○ |
| 12 | 原型与视觉稿 | §12 末 | ○：`❌ 待补：新功能设计书 §12 原型 / 载体与集列表形态未定稿 / T01+T03 负责` |
| 13 | 验收判据 | §13 | ● |
| 14 | 已知缺口与冲突 | §14 | ● |

## 11. 接口契约（草案，非定稿；正式真源归 T02/T03）

| 端点 | 方法 | 用途 | 与旧端点关系 |
|---|---|---|---|
| `GET /api/media/collection/:id/index` | GET | 一次取回 `.ohc` 索引（N 集元数据，§6.3） | 取代 `/collection/:id/meta`（旧档绑 job id） |
| `GET /api/media/collection/:id/episode/:n` | GET | 按集定位 + Range 直投标准容器字节 | 取代 `/collection/:id/segment/:n`（`segment` → `episode`） |
| `GET /api/media/items/:id/format` | GET | 选项 A 下取该集完整时长 / 容器 / 编码 | **沿用现有端点**（`media.ts:460`） |
| `POST /api/media/transcode/collection` | POST | — | **退役**（R3/R4） |

> 草案仅为链路占位；字段名、参数、响应形状、错误码**一律待 T01 后定稿**，
> 本档不构成可照着写代码的接口真源。

## 12. ★ 待拍板清单（用户裁定；agent 不选边）

| ID | 问题 | 为什么必须问 | 两条分支的后果 |
|---|---|---|---|
| **Q1** | 「**浏览器默认支持**」按 §3.2 **严格字面**（MP4/WebM 完整文件 + `<video src>`），还是允许 **MSE + hls.js** 播放栈？ | 用户上一轮用过「解码后的 ts,hls 完整文件」，本轮又说「浏览器默认支持」；桌面 Chromium 下两者互斥（§3.2/§3.3） | 严格字面 ⇒ A/B + 原生直投；允许 MSE ⇒ 需引入 JS 播放层，且 T02 格式标准、T07 播放器全变 |
| **Q2** | **非原生可解的集**（HEVC / MKV / MPEG-TS / AV1，见 §3.4）怎么办？ | 现实现遇此类必走 `/stream` 实时转码（`VideoPlayer.tsx:113`），与 J「取消中间 ffmpeg 转码流程」直接冲突 | (a) 明确拒播并给出可读提示 ⇒ 全链路零 ffmpeg；(b) 保留 `/stream` 兼容流 ⇒ J 只适用于 `.ohc` 域，须写明范围；(c) 其它 |
| **Q3** | 「**单文件**」是 **A 索引式**（`.ohc` 只存清单、零字节复制、指向已有文件），还是 **B 拼接式**（`.ohc` 内按集拼入完整原文件字节、index 记 `offset/length`）？ | 两种都满足「单文件 + 跳到文件对应位置」，但 A 零复制、B 双份磁盘且仍有写文件过程（§4） | A ⇒ 后端定位到各原文件；B ⇒ 后端在 `.ohc` 内 seek，且 §6.5 的 ETag/MIME 两处必改更紧迫 |

> **默认建议（不实施）**：Q1 取严格字面、Q3 取 A；Q2 取 (a) 并把范围限定在 `.ohc` 域。
> 理由：与 §4 取舍表、§2.3 现成落点、§1-J 全句最自洽。
> **在用户回复前，T01–T08 一律不动。**

## 13. 可反向证伪判据（FAIL 必须 exit 1）

| ID | 判据 | 反向证伪方式 |
|---|---|---|
| V01 | 打开任一集，**后端不 spawn ffmpeg** | 播放期间 `tasklist` / 进程表存在 ffmpeg ⇒ FAIL |
| V02 | `.ohc` 域**不存在**作业状态 | DB/接口出现 `queued/running/done/failed/progress` 的 collection 作业 ⇒ FAIL |
| V03 | 投递响应 `Content-Type` 等于**该集索引里的 `mime`** | 某 WebM 集返回 `video/mp4`（路径后缀兜底）⇒ FAIL |
| V04 | 索引每集都有**完整** `durationMs` 与 `mime`，且时长与 `GET /items/:id/format` 一致 | 缺字段、或时长等于「切片段长」⇒ FAIL |
| V05 | 请求 `Range: bytes=100-` 时，`Content-Range` 的 `total` 等于**该集**字节数 | `total` 等于整个 `.ohc` 文件长度 ⇒ FAIL |
| V06 | 支持拖到集尾：末段 `Range` 返回 206 且字节可读 | 416 / 000 / 空响应 ⇒ FAIL |
| V07 | UI **正常按集显示**，没有「打包中 / 已完成」态，没有「播放 .ohc」作业按钮 | 出现任一旧态 ⇒ FAIL |
| V08 | 单集播放走 `store.openViewer → MediaViewer → VideoPlayer` 唯一入口 | 出现第二份 `<video>` 播放器实现 ⇒ FAIL |
| V09 | 多集连播：第 N 集 `ended` 后自动加载第 N+1 集 | 停在末帧 / 加载了第 N 集 ⇒ FAIL |
| V10 | 空闲 30s：除用户动作与必要的索引读取外 **0 HTTP 轮询** | 恒定 1.5s 轮询仍在 ⇒ FAIL（对齐 `data-refresh.md`） |
| V11 | 播放格式不含 MSE / hls.js / dash.js（Q1 取严格字面时） | 引入 JS 拼装层 ⇒ FAIL |

> 判据带**被测前提**（Q1/Q2/Q3 的裁定结果）；实现前按 §12 回填具体数值，
> 固定 `sleep` 不算「等它发生」，须有界等待；性能判据须负载无关。

## 14. 已知缺口与冲突

| ID | 缺口 / 冲突 | 处置 |
|---|---|---|
| G1 | **`och.rs:3` 把 `BUG-851` 写成「设计真源」**，违反代码前置制度 | T02 后改注释指向新格式标准；本轮不动代码 |
| G2 | `routes.rs:10690` MIME 按路径后缀，`.ohc` 落到 `video/mp4` 兜底 | §6.5 必改项 1；T05 判据 V03 |
| G3 | `routes.rs:10763-10778` ETag 按整文件 mtime/created，选项 B 下不同集可能串缓存 | §6.5 必改项 2；T05 |
| G4 | `mime_of_ext_opt`（`routes.rs:10835`）含 `ts/mkv/avi` 等「投递 MIME」，易被误读成「浏览器可播」 | §3.2 已澄清；T02 的格式标准须显式区分「存储 MIME」与「原生可播 MIME」 |
| G5 | `media_parse_range`（`routes.rs` 内）是否支持 `bytes=-N` **后缀区间**未实测；MP4 `moov` 在文件尾时首屏需读尾部 | **实现前必查**，非拍板项；T05 前置探针，判据 V06 |
| G6 | `media.ts:479` 把 `mov` 列入原生白名单，MDN 记 Chrome 不支持 | 实现前 CDP 实测 `canPlayType('video/quicktime')`；T07 前置 |
| G7 | `VideoPlayer.tsx:75 PlayerTimeline` 是既有「多视频合并全局时间轴」能力，与 §6.4「不做全局虚拟轴」的草案可能冲突 | T01 后由 T03 裁定是否复用；本轮不改 |
| G8 | 旧档 `ohc-format.md` / `feature-ohc.md` 与 `CollectionPlayer.tsx` 注释中「禁 MSE/HLS」「自定义容器」结论已被本裁定推翻 | 旧档只标 `superseded` + 勘误（§3.2）；代码注释漂移随 T06 清理；`BUG-851.md` 正文不动 |

---

## 关联

- 上位：`docs/README.md`（全仓入口）、`docs/design/INDEX.md §0`（功能导航）、
  `AGENTS.md`（文档导航 + 代码前置纪律）。
- 元标准：`docs/standards/design-doc-standard.md §2/§3.2/§4`、
  `docs/standards/module-spec.md`、`docs/standards/data-refresh.md`、
  `docs/standards/module.md`（单一真源）。
- 播放长期约定：`docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1`、
  `tauri-shell/src/components/MediaViewer.tsx`、`VideoPlayer.tsx`。
- 被取代：`docs/standards/ohc-format.md`、`docs/design/specs/feature-ohc.md`。
- 历史证据：`docs/bugs/BUG-851.md`（旧裁定 + T1–T5）、
  `docs/bugs/BUG-850.md`（`-c copy -f segment` 零转码实测基线）。

## 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-11-09 | 建档。记录用户对 `.ohc` 技术载体的推翻性重裁；核准浏览器原生格式硬约束与仓内 `serve_local_subrange` 现成落点；把 `ohc-format.md` / `feature-ohc.md` 标为 `superseded`；列出 3 项待拍板。未改产品代码 | 用户 2026-11-09 原话（§1） |
| 2026-11-09 | **整体撤回**：用户确认核心是剧集合并播放 / 单集播放这个实现点，指出「HLS 不行／MP4 支持却卡顿」两点分析违反逻辑。`status` 改 `superseded`，`superseded-by` 指向 `ohc-core-ruling-2026-11-09.md`；§3 / §4 / §8 / §12 / V11 / G8 全部作废，四处导航同步更正。未改产品代码 | 用户 2026-11-09 纠正原话与「OK」确认 |
