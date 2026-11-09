---
status: superseded
scope: `.ohc`（OrigHub Collection）单文件容器的二进制格式、字段语义与读取契约
date: 2026-11-09
decided-by: 用户（2026-11-08 07:58 裁定「不压缩 / 切片零转码 / 禁 MSE-HLS」；2026-11-09 要求「把 .ohc 设计标准梳理下」）
superseded-by: docs/design/decisions/ohc-core-ruling-2026-11-09.md
enforced-by: 已 superseded，不再是 `.ohc` 格式的现行真源；本文只作旧载体（OHC1 自定义容器 + ffmpeg 切片拼包）的历史证据。播放投递方案已由两轮实测定案，见 docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′：虚拟索引 + 按集 Range 直投）；容器字节布局与端点字段须依 docs/standards/module-spec.md 另立规格
ref: docs/design/specs/feature-ohc.md（同样已 superseded 的旧端到端链路）；docs/bugs/BUG-851.md（原始裁定与实现进度证据）；docs/bugs/BUG-850.md（基线 E 零转码实测）；docs/design/decisions/ohc-core-ruling-2026-11-09.md（现行唯一裁定）；docs/design/decisions/ohc-carrier-redesign-2026-11-09.md（已撤回的重裁裁定）
---

# `.ohc` 容器格式规格（OrigHub Collection）

> **立项原因（用户 2026-11-09 原话）**：「看下 `.ohc` 格式设计在哪？这里顺便把设计标准梳理下。」
>
> **核查结论**：此前 `docs/` 全量检索中，`.ohc` / `OHC1` / `OrigHub Collection` **只出现在
> `docs/bugs/BUG-851.md` 与 `docs/bugs/README.md`**。`docs/design/` 四桶里**零份格式规格**，
> 而实现文件 `download-engine/crates/orig-media/src/och.rs:3` 直接写
> 「设计真源：BUG-851」—— 即**代码以前置文档为缺陷档**，违反 `docs/standards/module-spec.md`
> 与 `docs/standards/design-doc-standard.md §3.4` 的代码前置纪律。
>
> 本文件把格式规格从缺陷档提升为正式标准；`BUG-851.md` **保留**为实现过程与裁定证据，
> 不再充当格式真源。功能/入口/按钮/接口链路见 `docs/design/specs/feature-ohc.md`。
>
> **★ 路径缩写约定**（`<缩写>:<行>` / `<缩写>::<符号>`）：
> `och.rs` = `download-engine/crates/orig-media/src/och.rs`；
> `transcode.rs` = `download-engine/crates/orig-media/src/transcode.rs`；
> `routes.rs` = `download-engine/crates/orig-media/src/routes.rs`；
> `CollectionPlayer.tsx` = `tauri-shell/src/components/media/CollectionPlayer.tsx`；
> `BUG-851.md` / `BUG-850.md` = `docs/bugs/BUG-851.md` / `docs/bugs/BUG-850.md`。
> 其余路径一律写仓根全路径。

---

## 1. 格式定位（一句话）

`.ohc` 是**自定义单文件容器**：把 N 个短视频按关键帧零转码切成各自自含 `moov` 的 mp4 段，
顺序拼进一个文件，并在文件头放一张 O(1) 可读的段索引；服务端用 byte-range 把每段
「虚拟成独立 mp4 文件」喂给原生 `<video>`。**它不是解码后的裸流、不是 TS、不是 HLS/m3u8，
也不是浏览器能直接播的完整媒体文件**——语义对照见 `docs/design/specs/feature-ohc.md §1`。

设计意图（与 `docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1` 同向）：
把编码器移出播放关键路径，播放时只做字节搬运，不做任何解码→转码的二次流程。

---

## 2. 二进制布局（**以 `och.rs` 实现为准**）

```text
┌─ header @ 0，固定 16 字节 ────────────────────────────────────────────┐
│ [0..4)   magic           "OHC1" ASCII（首 4 字节即校验）              │
│ [4]      version         u8 = 1                                        │
│ [5]      flags           u8，bit0 = FLAG_SEGMENT_FASTSTART (初版恒 1)  │
│ [6..8)   segment_count   u16 LE                                       │
│ [8..12)  index_offset    u32 LE = 16（index 紧跟 header）              │
│ [12..16) reserved        4 字节，恒 0；解析端必须忽略                    │
├─ index block @ 16 ────────────────────────────────────────────────────┤
│ 每条 entry = 固定 28 字节 + title UTF-8 字节（段序 = 播放序）          │
│   offset        u64 LE   段在 .ohc 内的绝对字节偏移                     │
│   length        u64 LE   段字节长度                                    │
│   duration_ms   u32 LE   段时长（毫秒）                                 │
│   video_codec   u8       0=h264 1=h265/hevc 2=av1 3=vp9 255=unknown    │
│   audio_codec   u8       0=aac 1=opus 255=none/unknown                 │
│   width         u16 LE                                                 │
│   height        u16 LE                                                 │
│   title_len     u16 LE   = title 的 UTF-8 **字节**数（不是字符数）        │
│   title         UTF-8    段标题（集名 / `<集名> · 段N`）                 │
├─ data block @ 16 + index_size ─────────────────────────────────────────┤
│ 各段按 entries 顺序**无填充、无分隔符、无压缩**顺序拼接                  │
│ 每段 = `-c copy -f segment` 产出的自包含 mp4（默认；format 可 mkv/mov） │
└────────────────────────────────────────────────────────────────────────┘
```

`index_size = Σ (28 + title_len_i)`，全部整数为**小端**。

> **★ 勘误（`BUG-851.md §格式规格` 写「单 entry ≈ 40B + title」）**：
> 实现是 **28 字节固定部分 + title**（`och.rs:150-154` 按 `26 + 2 + title_bytes.len()` 累加，
> `:208-225` 读 26 字节 fixed + 2 字节 title_len）。「≈40B」是原始估算，不是字段宽度。
> **以本表与 `och.rs` 为准**，不得按 40B 解析；`BUG-851.md` 正文按缺陷档维护约定不改。

---

## 3. 不可违反清单（违反即回归）

| # | 铁律 | 证据 |
|---|---|---|
| 1 | `magic` 必须为 `OHC1`，`version = 1`；换布局必须升 `version`，不得原地改语义 | `och.rs:22-26` |
| 2 | `index_offset` 恒 = 16；header 后 4 字节保留恒 0 | `och.rs:164-170` |
| 3 | 段序 = 播放序；`offset` 连续且 `offset_i = 16 + index_size + Σ_{j<i} length_j` | `och.rs:155-161`；测试 `:518-532` |
| 4 | **零转码**：data 段由 `-c copy -f segment` 产出，码流编码与源一致；可选「打包前先压缩」是显式另一次作业，不是 `.ohc` 的隐含行为 | `transcode.rs:388-405`；`och.rs:368-374` |
| 5 | **不压缩**：data 区是原始段字节拼接，零解压即播 | `BUG-851.md §已拍板`（压缩比 0.94–1.0，且破坏 byte-range） |
| 6 | 每段必须**自含 `moov`**、可独立解码与 seek（默认 `+faststart`） | `transcode.rs:297-299`；`BUG-850.md §基线 E` |
| 7 | 单 provenance：产物注册为**一个** `media_item`，`file_path` 指向 `.ohc`；内部段不各建 item | `transcode.rs:1040-1053` |
| 8 | `read_ohc_index` 只读 header + index，**不得把 data 区整块载入内存**；`pack_ohc` 用流式 `io::copy` | `och.rs:186-197`、`:200-242` |
| 9 | 段对外表现为「文件内的子文件」：服务端坐标空间恒为 `[base, base+total)`，`Content-Range` 以段长 `total` 为分母 | `routes.rs:10668-10680`、`:9210-9218` |
| 10 | **禁 MSE / HLS / DASH 重栈**：播放只用原生 `<video src>` 逐段推进 | `BUG-851.md §格式规格`；`CollectionPlayer.tsx:7-14` |

---

## 4. 判据（探针，必须可反向证伪）

| # | 正向判据 | 反向变异（必须 FAIL / exit 1） |
|---|---|---|
| V1 | `validate_ohc_magic` 对合法 `.ohc` 返回 true | 把 `OHC1` 改成 `XXXX` ⇒ 必须 false，`read_ohc_header` 必须 Err（`och.rs::non_ohc_rejected`） |
| V2 | header 恰好 16 字节、字段可往返 | 截断到 15 字节 ⇒ `read_exact` 必须 Err |
| V3 | index 偏移/长度/字段/中文标题往返无损 | 按 40 字节/entry 解析 ⇒ 偏移错乱，`index_roundtrip_preserves_fields_and_offsets` 必红 |
| V4 | 每段抽离后 `ffprobe` 可独立解码 | 段缺 `moov` ⇒ `build_collection_real_ffmpeg` 必红 |
| V5 | 零转码：段 `codec_name` 与源一致 | 把切片换成重编码 ⇒ `video_codec == 0 (h264)` 断言必红 |
| V6 | 容器开销 `header+index` / `Σ length` < 1% | 人为塞 1% 填充 ⇒ `overhead < 1.0` 断言必红 |
| V7 | Range 越过段尾 ⇒ `416` + `Content-Range: bytes */<total>` | 越界仍返回 200 ⇒ 判据红（`routes.rs:10714-10719`） |
| V8 | `segment/:n` 错误口径：非 collection `400` / 非 done `409` / n 越界 `404` | 任一被吞成 200 ⇒ 判据红（`routes.rs:9184-9208`） |
| V9 | `meta.segments[i].{offset,length}` 与 `serve_local_subrange` 的 `base/total` 逐字一致 | 任一错一位 ⇒ 播放首帧/seek 错乱，判据红 |

现有自检：`cargo test -p orig-media och`（5 例：magic/header 往返、index 往返+data 字节核对、
非 .ohc 拒绝、codec 映射、真实 ffmpeg 端到端）；`transcode.rs` 另有
`sanitize_title_handles_illegal_and_bounds` 与 `transcode_job_collection_columns_roundtrip_bug851`。

---

## 5. 禁止项

- **禁止**把 `.ohc` 整体赋给 `<video src>` / 当标准 mp4 直投——容器头不是 mp4 box。
- **禁止**引入 MSE / HLS / DASH 播放器栈来「修」段间续播；段间续播由 `ended` 事件推进。
- **禁止**对 data 区做压缩、加密或字节变换（除非升 `version` 并重写本文件）。
- **禁止**用解码后 ES 裸流、TS 分片或单一大 mp4 冒充「段」；段必须是各自自含 `moov` 的独立文件。
- **禁止**造全局时间轴：各段 `-reset_timestamps 1`，无跨段连续 `currentTime`。
- **禁止**把 `title_len` 当成字符数、把整数写成大端、或往 header 保留位写非 0。
- **禁止**在功能设计书 / 代码注释里把 `BUG-851.md` 继续称作「格式设计真源」。

---

## 6. 读取契约（前端唯一路径）

1. `GET /api/media/collection/:id/meta` → 拿 `segments[]`（服务端读 header+index）。
2. 逐段 `GET /api/media/collection/:id/segment/:n` → 原生 `<video src>`，段内 Range/seek/controls/playbackRate 由浏览器负责。
3. `ended` → `n+1` 续播；手动选段直接换 `n`。**不预取全片、不解 index 原始字节**。

端点与字段明细见 `docs/design/specs/feature-ohc.md §9`。

## 变更记录

- 2026-11-09 初版：把格式规格从 `docs/bugs/BUG-851.md` 提升为正式横向标准；
  修正 index entry 宽度（28B + title，非 ≈40B）、补 header 保留位与 codec 枚举、10 条铁律、9 条反向证伪判据。
  **未改任何代码**；语义待裁定项见 `docs/design/specs/feature-ohc.md §14`。
- 2026-11-09 追加：用户裁定「技术载体有问题」，本文 `status` 改 `superseded`、
  `enforced-by` 失效。**正文（含字节布局与 10 条铁律）一字未改，只追加本节勘误**。
- 2026-11-09 撤回：上一轮「载体重裁裁定」因浏览器播放核心取证错误被**整体撤回**，
  本文 `superseded-by` 改指 `docs/design/decisions/ohc-core-ruling-2026-11-09.md`；
  下方勘误节中「TS/HLS/MSE 不属于浏览器默认支持」的硬约束结论**随之作废**。

---

## 勘误：本规格已被 2026-11-09 `.ohc` 核心裁定取代（正文保留，不再现行）

> **★ 撤回说明（2026-11-09 晚）**：本节原指向的「载体重裁裁定」`ohc-carrier-redesign-2026-11-09.md`
> 因把「`<video src>` 入口限制」误当作「浏览器播放核心能力」、并据此禁 MSE/HLS，**已整体撤回**
> （`status: superseded`）。其 §3 硬约束、§4 选项、§8 T01–T08、§12 三项待拍板**全部作废**；
> 本节下方「硬约束更正」一段中关于 TS/HLS/MSE 的判定**随之失效**，不得引用。
>
> **现行唯一裁定**：[`docs/design/decisions/ohc-core-ruling-2026-11-09.md`](../design/decisions/ohc-core-ruling-2026-11-09.md)
> —— 核心是剧集合并播放 / 单集播放这个实现点；去 ffmpeg 中间转码层；散列文件统一管理成单文件、
> 直接支持多集播放。**技术设计待重新裁定，当前无现行格式规格**，本文不顶替。

**被推翻的核心定义**：本文 §1 把 `.ohc` 定义为「自定义二进制媒体容器：
header(16B) → index → **ffmpeg 切出来的自包含 mp4 段**拼接」。用户新裁定要求：

- 目标链路是 **前端请求 → 后端服务能力（解析）→ 文件对应位置 → 前端播放**；
- **取消中间 ffmpeg 转码流程**、**不再有后端转码状态**；
- 播放格式必须是 **浏览器默认支持的标准格式**；
- **每个视频（集）**要有完整时间与格式；单集 / 多集播放、正常多集显示。

因此本文的 `OHC1` magic、`FLAG_SEGMENT_FASTSTART`、`video_codec/audio_codec` 枚举、
「段 = GOP 切片」、§6「逐段 `segment/:n` 续播」等结论**全部不再是现行规格**，
仅保留为旧实现 `download-engine/crates/orig-media/src/och.rs` 的字节级历史证据。

**硬约束更正**（新裁定 §3）：桌面 Chromium / WebView2 下，
TS（`.ts`）、HLS（`.m3u8`）、DASH、fMP4 单独作 `src`、以及 MSE 播放栈
**都不属于「浏览器默认支持」**；原生可播的是 MP4 / WebM 完整文件 + `<video src>` + Range。
本文 §1「不是 TS、不是 HLS」这句**描述性结论**恰好与硬约束一致，但它当时是
「禁 MSE/HLS 重栈」的实现选择，不是格式能力取证，**不得反引为本次裁定的依据**。

**代码状态**：本文所描述的实现仍在仓内，本轮**未改任何产品代码**；
新裁定 `§12` 三项（Q1 严格字面 vs MSE / Q2 非原生可解集 / Q3 索引式 vs 拼接式）
未拍板前，T01–T08 一律不动。
