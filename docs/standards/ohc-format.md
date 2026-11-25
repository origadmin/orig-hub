---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（核心裁定见 docs/design/decisions/ohc-core-ruling-2026-11-09.md；播放投递实测定案见 docs/design/decisions/playback-delivery-choice-2026-11-09.md A′）
decided-at: 2026-11-09
landed-in: schema=2 虚拟索引链路已实现（兼容读）；schema=3 自包含多视频容器规格已按 M12 纠正并落入 §2A，代码未实现。差距见 docs/design/decisions/ohc-capability-evaluation-2026-11-26.md
superseded-by: —
scope: `.ohc`（OrigHub Collection）的**实质规格**——schema=3 自包含多视频容器（多集视频字节 + 技术基础信息）与 schema=2 JSON 虚拟索引兼容读；读取方式（后端解析 + Range 投递、前端消费、ended 连播、逐集探测、error 兜底）。文件不存标题/来源/备注/外部路径等视频数据外信息。本文是改代码前必须对齐的唯一真源；旧 OHC1 二进制容器（`och.rs` 历史实现）仅作 `BUG-851` 证据，不再是规格。
enforced-by: 代码前置。任何改动 MediaViewer.tsx / VideoPlayer.tsx / orig-media 投递层 / transcode 链之前，须先与本文逐字节对齐；本文未定义的字段/端点不得臆测实现。
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md（核心需求：剧集合并/单集播放、去 ffmpeg 中间转码层）；docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′ 实测定案 + §7 不可解格式/音轨/切换损耗）；docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md（M10/M11/M12 字节级裁定与纠错）；docs/design/specs/feature-ohc.md（检索主线，链本文）；BUG-851（旧 OHC1 实现与裁定证据）
---

# `.ohc` 格式规格（OrigHub Collection · 自包含多视频容器）

> **本文回答什么**：用户要的 `.ohc` 是**一个文件统管多集视频的格式**——第 1 字节放什么、每集视频字节在哪、多大、怎么投递。它不是数据库行，也不是「指向外部文件的索引」。标题、来源、备注、原始路径等视频数据外信息不在 `.ohc` 内，由资料库层管理。
>
> **★ M12 纠错（2026-11-26）**：此前把 `.ohc` 定义成「虚拟索引 + 零复制」是核心逻辑错误。schema=2 JSON 只保留为旧文件兼容读，**不再是写入格式**；新写入 schema=3 = 自包含容器，payload 必须物理落在 `.ohc` 内。用户所说「.ohc=mp4=av1」是「像 mp4 一样可直接播放」的举例，底层仍可为 H.264/H.265/AV1；`.ohc` 定义多视频统合封装与投递，不承载业务元数据。
>
> **设计目标**：前端请求 → 后端解析 `.ohc` 头与定长记录 → 按 `[base, base+total)` 从 `.ohc` 自身 Range 直投给原生 `<video>`；剧集列表打开即见，单集/多集都能播，播放关键路径 ffmpeg = 0。
>
> **★ 路径缩写约定**（`<缩写>:<行>` / `<缩写>::<符号>`）：
> `routes.rs` = `download-engine/crates/orig-media/src/routes.rs`；
> `transcode.rs` = `download-engine/crates/orig-media/src/transcode.rs`；
> `cache.rs` = `download-engine/crates/orig-core/src/cache.rs`；
> `MediaViewer.tsx` = `tauri-shell/src/components/MediaViewer.tsx`；
> `VideoPlayer.tsx` = `tauri-shell/src/components/media/VideoPlayer.tsx`；
> `media.ts` = `tauri-shell/src/api/media.ts`。
> 其余路径一律写仓根全路径。

---

## 0. 一屏速查

| 我要查… | 去哪 |
|---|---|
| 格式定义（schema=3 记录字段 / schema=2 兼容读） | **§2** |
| 自包含容器在磁盘上长什么样、占多少 | **§3** |
| 后端怎么解析、怎么把字节投给前端 | **§4.1–§4.3** |
| 前端怎么拿到剧集列表、怎么播放、怎么连播 | **§4.4–§4.6** |
| 不可解格式/音轨怎么办 | **§4.7 / §5 约束②** |
| 改代码前要对齐哪些落点 | **§6** |
| 怎么验收 | **§7** |

---

## 1. 格式定位（一句话）

`.ohc` 是**自包含多视频容器格式**：一个文件物理收纳多集**可直接播放的媒体容器字节**，并附带每集的技术基础信息（季/集/分段、音视频编码、容器、时长、尺寸、采样/码率、可播性、字节位置/大小/校验）。它定义媒体字节如何封装与投递，**不承载标题、来源、创建者、备注、原始文件路径等视频数据外信息**；这些信息留在资料库层，UI 需要时用季/集/分段或外部映射回查。

- **用户原话澄清（M12 补充）**：「.ohc=mp4=av1」是举例，含义是**像 mp4 一样能直接播放**，底层仍可为 H.264 / H.265 / AV1 等编码；`.ohc` 不是新编码器，也不强制把每集转成 AV1。
- **写入**：schema=3 二进制，每集.payload 必在 `.ohc` 内；payload 保存的是**完整可播媒体容器字节**（如 MP4/WebM/MKV），不是裸 H.264/H.265/AV1 基本流。
- **兼容读**：schema=2 JSON 虚拟索引（旧文件含 `file/base/total` 指向外部文件），只读、不写回；升级必须用户显式确认并复制媒体字节。
- **禁止**：把 `.ohc` 当成播放列表、数据库镜像或元数据容器；禁止再写「零字节复制是 .ohc 核心」作为写入格式描述。零复制只属于 schema=2 兼容路径的历史事实。

---

## 2. 格式定义（schema=3 记录字段；schema=2 JSON 仅兼容读）

### 2.1 schema=3 逻辑字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `episode_index` | ✅ | 容器内播放序，0 起；插入后重编号 |
| `season` / `episode_no` / `episode_part` | ✅ | 内容坐标；`-1` = 无该概念，`part=0` 普通集、`1/2` 表 13-1/13-2。用于回查资料库，**不是**标题/来源 |
| `container_format` | ✅ | payload 内封装容器枚举（mp4/webm/mkv/ts/other）；**音视频内容字节的封装格式存这里** |
| `base` / `total` | ✅ | 本集**完整媒体容器字节**在 `.ohc` 内的 `[base, base+total)`；`total` 是 Range 分母 |
| `duration_ms` / `size_bytes` | ✅ | 技术基础信息；`size_bytes` 写入时等于 `total`，0 = 未知 |
| `width` / `height` | ✅ | 视频技术基础信息；0 = 未知 |
| `video_codec` / `video_profile` / `pixel_format` / `bit_depth` | ✅ | 视频编码维度枚举（§2A.3），H.264/H.265/AV1 等**底层编码存这里** |
| `audio_codec` / `channels` / `sample_rate_hz` | ✅ | 音频编码维度枚举与采样信息（§2A.3） |
| `bitrate_kbps` | ✅ | 本集 payload 平均总码率（视频+音频），0 = 未知 |
| `playable` / `seekable` / `audio_risk` | ✅ | 三态/二态/四态判据（§2A.3）；`audio_risk` 覆盖 DTS 静默丢声与 AC3/EAC3 跨内核分歧 |
| `payload_hash` | ✅ | `xxHash64(seed=0)` 覆盖本集 `[base, base+total)`；必须非 0 |

**内容位置定义**：音视频字节**不分轨存放**，而是以源媒体容器（MP4/WebM 等）的完整字节作为一个 payload 块连续存放；音视频在该容器内由原封装交错/复用。一个 `item` = 一个可独立播放的视频文件字节段；多个视频 = 多条记录 + 多个顺序 payload 块。

**明确不存**（违反即不是 `.ohc` 写入格式）：`title`、`source`、`created_at`、合集标题、`note`、`file` / `file_path`、任何绝对路径、`codec_detail` JSON、注释/扩展字符串。需要这些信息时由 UI 调资料库 API，依据 `season/episode_no/episode_part` 或外部映射回查，不从 `.ohc` 读。

### 2.2 schema=2 兼容读（旧文件）

旧 JSON 顶层 `schema:2` 可含 `title/source/created_at/items[].file/title/note`；读取时只转换为统一 `items[]`，**不写回、不升级、不复制媒体字节**。旧字段只用于兼容路径解释，不构成新写入格式；`items[].base/total` 在旧文件中是外部文件内坐标，在新文件中恒为 `.ohc` 容器内绝对偏移。

---

## 2A. 字节级布局（schema=3 · 自包含容器 · 写入格式）

> **为什么要这一节**：用户 2026-11-26 原话「第一字节放什么，第二字节，3,4,5,6....」以及「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小啊」。M12 进一步纠正：`.ohc` 必须**自己装视频**，不是指向外部文件的索引。用户随后澄清「.ohc=mp4=av1」是「可直接播放」的举例，底层仍为 H.264/H.265/AV1 等。因此 schema=3 = 自包含容器：64 B 头 + 80 B/集定长记录 + payload 区；无字符串表、无扩展块、无外部路径。
> **统一约定**：所有多字节整数为**小端序 LE**；所有偏移从文件第 0 字节起算；未用字节必须写 0；文件末尾不得有冗余字节。

### 2A.1 全文件分区（偏移闭合，可逐字节校验）

| 区间 | 内容 | 长度 |
|---|---|---|
| `0x00–0x3F` | 固定头（§2A.2） | 64 B |
| `0x40 + i*80` … `0x40 + i*80 + 79` | 第 `i` 集固定记录（§2A.3），`i = 0..item_count-1` | 80 B/集 |
| `payload_start` … | **payload 区**（§2A.5）：每集一个完整可播媒体容器字节段，按记录顺序连续存放，最多 7 B 对齐补零 | `payload_length` |
| 文件总长 | `payload_start + payload_length` | 恒等式，违者判损坏 |

> `payload_start = 64 + item_count*80`；`payload_end = max(base + total)`；`payload_length = payload_end - payload_start`。音视频内容的**位置与大小由每条记录的 `base`（`.ohc` 内绝对偏移）与 `total`（字节长度）给出**，不存在「外部文件模式」。

### 2A.2 头 64 字节（逐字节）

| 字节位置（十六进制 / 十进制序号） | 长度 | 字段 | 值 / 含义 |
|---|---|---|---|
| `0x00–0x07`（第 1–8 字节） | 8 | magic | `4F 48 43 33 0D 0A 1A 0A`，即 `OHC3\r\n\x1a\n` |
| `0x08`（第 9） | 1 | major | `0x03` |
| `0x09`（第 10） | 1 | minor | `0x00`（本版固定 0） |
| `0x0A–0x0B`（第 11–12） | 2 | header_size `u16` | `0x0040` → 字节 `40 00` |
| `0x0C–0x0F`（第 13–16） | 4 | flags `u32` | bit0=self-contained（恒 1）；bit1=index checksum 有效；bit2=media checksum 有效；bit3=按集序排序；bit4–31 必须为 0。默认 `0x00000007` → `07 00 00 00` |
| `0x10–0x13`（第 17–20） | 4 | item_count `u32` | 集数；上限 1,000,000，`0` 允许（空合集） |
| `0x14–0x17`（第 21–24） | 4 | record_size `u32` | `0x00000050` = 80 → `50 00 00 00` |
| `0x18–0x1F`（第 25–32） | 8 | payload_start `u64` | = `64 + item_count*80` |
| `0x20–0x27`（第 33–40） | 8 | payload_length `u64` | = `payload_end - payload_start` |
| `0x28–0x2F`（第 41–48） | 8 | media_checksum `u64` | 全部 payload 字节按集序拼接后的 `xxHash64(seed=0)`，不含对齐补零；flags bit2=0 时写 0 |
| `0x30–0x37`（第 49–56） | 8 | reserved | 全 0 |
| `0x38–0x3F`（第 57–64） | 8 | index_checksum `u64` | `xxHash64(seed=0)` 覆盖 `[0x00,0x38) || [0x40,payload_start)`（两段拼接，不含本字段与 payload 区）；flags bit1=0 时写 0 |

### 2A.3 第 i 集记录 80 字节（偏移相对记录起点；绝对 = `0x40 + i*80 + 相对偏移`）

| 相对字节 | 长度 | 字段 | 值 / 含义 |
|---|---|---|---|
| `+0–+3` | 4 | `episode_index` `u32` | 容器内播放序，0 起；插入后重编号 |
| `+4–+5` | 2 | `season` `i16` | `-1` = 无季概念 |
| `+6–+7` | 2 | `episode_no` `i16` | `-1` = 无集概念 |
| `+8` | 1 | `episode_part` `u8` | `0` 普通集；`1/2` 表 13-1/13-2；其它非法 |
| `+9` | 1 | `container_format` `u8` | payload 内封装容器：0 unknown；1 mp4；2 webm；3 mkv；4 ts；9 other |
| `+10` | 1 | `video_codec` `u8` | 底层视频编码：0 unknown；1 h264；2 hevc/h265；3 vp9；4 av1；5 mpeg4；6 mpeg2video；7 prores；8 ffv1；9 other |
| `+11` | 1 | `audio_codec` `u8` | 底层音频编码：0 unknown；1 aac；2 mp3；3 flac；4 opus；5 ac3；6 eac3；7 dts；8 none；9 other |
| `+12` | 1 | `video_profile` `u8` | 0 unknown；1 h264 baseline；2 h264 main；3 h264 high；4 h264 high10；5 hevc main；6 hevc main10；7 av1 main；8 av1 high；9 other |
| `+13` | 1 | `pixel_format` `u8` | 0 unknown；1 yuv420p；2 yuv420p10le；3 yuv422p；4 yuv444p；9 other |
| `+14` | 1 | `bit_depth` `u8` | 0 unknown；8 / 10 / 12；其它值非法 |
| `+15` | 1 | `channels` `u8` | 0 unknown / none；1–8 实际声道数；9 other；其余非法 |
| `+16–+23` | 8 | `base` `u64` | 本集完整媒体容器字节起点：`.ohc` 内绝对偏移，恒 `>= payload_start` |
| `+24–+31` | 8 | `total` `u64` | 本集完整媒体容器字节长度：`[base, base+total)`；Range 分母即此值 |
| `+32–+39` | 8 | `duration_ms` `u64` | 0 = 未知 |
| `+40–+47` | 8 | `size_bytes` `u64` | 写入时等于 `total`，0 = 未知 |
| `+48–+49` | 2 | `width` `u16` | 0 = 未知 |
| `+50–+51` | 2 | `height` `u16` | 0 = 未知 |
| `+52–+55` | 4 | `sample_rate_hz` `u32` | 0 = 未知；否则 8000–192000 |
| `+56–+59` | 4 | `bitrate_kbps` `u32` | 本集 payload 平均总码率（视频+音频）；0 = 未知 |
| `+60` | 1 | `playable` `u8` | 0 未探测；1 可播；2 不可播（**不是 bool**：三态） |
| `+61` | 1 | `seekable` `u8` | 0 不可定位/未探测；1 可随机定位 |
| `+62` | 1 | `audio_risk` `u8` | 0 未探测；1 安全；2 跨内核分歧；3 静默失败（DTS 类） |
| `+63` | 1 | reserved | 全 0 |
| `+64–+71` | 8 | `payload_hash` `u64` | `xxHash64(seed=0)` 覆盖该集 payload `[base, base+total)`；**必须非 0** |
| `+72–+79` | 8 | reserved | 全 0 |

> **容器与编码的关系**：`container_format` 描述 payload 里装的是什么封装（MP4/WebM/…），`video_codec`/`audio_codec` 描述封装内部的底层编码（H.264/H.265/AV1/AAC/…）。`.ohc` 不发明新编码；写入默认原样复制可播源容器字节，只有离线 L1/L2 才会改变封装或编码。

### 2A.4 无字符串表 / 无扩展块

schema=3 **没有**字符串表与扩展块。标题、来源、创建时间、备注、原始文件路径、自定义 JSON 均不在文件内；任何需要这些信息的 UI 通过资料库 API 回查，不允许在 `.ohc` 里塞回一个「兼容字段」。

### 2A.5 payload 区（回答「音视频内容放哪儿、多大」）

**每条记录的 `base/total` 就是本集完整可播媒体容器字节的位置与大小，坐标系恒为 `.ohc` 自身。**

1. 第一集 `base(0) = payload_start = 64 + item_count*80`。
2. 后续集 `base(i) = align8(base(i-1) + total(i-1))`，按记录顺序连续存放；每集 payload 紧随前一集（中间最多 7 字节补零，补零不计入任何 `total`）。
3. `payload_end = max(base(i) + total(i))`；`payload_length = payload_end - payload_start`；文件总长必须等于 `payload_end`，不得有额外尾部字节。
4. 每集 payload = **一个完整可直接播放的媒体容器字节段**（如一个 MP4/WebM 文件的全部字节），内部音视频已由源封装复用/交错；不是裸 H.264/H.265/AV1 基本流，也不拆音轨单独存。
5. `container_format` 必须与 payload 实际封装一致；若 `container_format=1(mp4)` 且 `seekable=1`，`moov` 必须在文件前部（faststart）；若为 WebM，`Cues` 必须存在。
6. 每集 `payload_hash` 必须非 0，校验范围仅为本集 `[base, base+total)`，不含补零。
7. `media_checksum`（头 `0x28–0x2F`）按集序拼接各集 `[base, base+total)` 后计算，不含补零；flags bit2=0 时可为 0。
8. 写入后**删除原始媒体文件不影响播放**：`.ohc` 自含全部 payload；`/ohc/segment/:id/:n` 的目标文件恒为 `.ohc` 自身，无 `storage_mode` 分支。

> 空间代价明确：schema=3 = 头部 + 记录 + 全部 payload（约 +100% 相对单份源视频）；这是「一个文件统管多集」的必然成本。schema=2 虚拟索引的 +0.0093% 只属于兼容读旧文件，不再用于新写入。

### 2A.6 解析步骤与失败码（全部 422 + 原因，绝不静默成空列表）

1. 读前 8 字节比对 magic → 不符 `bad magic`。
2. 读 `major/minor` → `major != 3` 报 `unsupported schema`；`minor > 0` 报 `unsupported minor`。
3. 读 `header_size` → 必须 64，否则 `bad header size`。
4. 读 flags → bit0 必须为 1（自包含），bit4–31 出现 1 报 `unknown flags`。
5. 读 `item_count/record_size` → `record_size != 80` 或 count 超上限报 `bad record table`。
6. 计算 `payload_start = 64 + count*80`；头部 `payload_start/payload_length` 与实算不符报 `bad payload layout`。
7. 逐记录校验枚举值与 reserved：`episode_part ∈ {0,1,2}`、`container_format ∈ {0,1,2,3,4,9}`、`bit_depth ∈ {0,8,10,12}`、`channels ∈ {0,1..8,9}`、`playable ∈ {0,1,2}`、`seekable ∈ {0,1}`、`audio_risk ∈ {0,1,2,3}`、reserved 全 0、`payload_hash != 0`；违者 `bad record table`。
8. 校验 payload 区：每条 `base >= payload_start`，按记录顺序 `base(i) = align8(base(i-1)+total(i-1))`（首条 `base(0)=payload_start`），`base+total <= file_len`，且 `file_len == payload_start + payload_length == max(base+total)`，否则 `bad payload layout` / `truncated or trailing bytes`。
9. 若 flags bit1=1，重算 `[0x00,0x38) || [0x40,payload_start)` 的 xxHash64 与 `index_checksum` 比对，不符报 `checksum mismatch`；逐条重算 `[base,base+total)` 与 `payload_hash` 比对，不符报 `payload hash mismatch`；若 flags bit2=1，重算拼接媒体字节与 `media_checksum` 比对，不符报 `media checksum mismatch`。
10. schema=2 旧 JSON 文件（首字节 `0x7B`）走兼容读路径，只读转换，不写回；不得把旧 `file/base/total` 当成 schema=3 的容器内坐标。

### 2A.7 写入与「插入增加」的字节行为

- 新建与插入**都整文件原子重写**：写同目录 `<id>.ohc.tmp` → flush/fsync → rename 覆盖原文件。文件名即合集 id，**插入不改 id**。
- 插入第 `k` 位：`item_count +1` ⇒ `payload_start` 增加 80，必须**重排全部 80 B 记录、重排全部 payload 字节、重算每条 `base`/`payload_hash` 与头部两个 checksum**；不得只在文件尾追加、不得原地挪字节（避免半写态）。
- 新集完整媒体容器字节由调用方提供并物理写入 payload 区；插入后旧集字节内容不变但绝对偏移改变。
- schema=2 旧文件**不得静默升级**：可直接读取；要插入必须先由用户显式确认「复制媒体字节进 `.ohc`」，再走完整 schema=3 重写。
- 文件内没有字符串表或扩展块，因此不存在「复用偏移导致悬空引用」问题；标题/来源仍由资料库层维护。

### 2A.8 示例：2 集合集的前 64 字节（十六进制，checksum 为示意值）

```
0x00  4F 48 43 33 0D 0A 1A 0A   OHC3....
0x08  03 00 40 00 07 00 00 00   major=3 minor=0 header=64 flags=0x07
0x10  02 00 00 00 50 00 00 00   item_count=2 record_size=80
0x18  E0 00 00 00 00 00 00 00   payload_start=224
0x20  00 00 40 01 00 00 00 00   payload_length=20971520
0x28  F0 DE BC 9A 78 56 34 12   media_checksum（示意）
0x30  00 00 00 00 00 00 00 00   reserved
0x38  F0 DE BC 9A 78 56 34 12   index_checksum（示意）
```

第 0 条记录从 `0x40` 起：`episode_index=0` → `00 00 00 00`；`season=1` → `01 00`；`episode_no=1` → `01 00`；`episode_part=0` → `00`；`container_format=1(mp4)` → `01`；`video_codec=1(h264)` → `01`；`audio_codec=1(aac)` → `01`；`video_profile=3(h264 high)` → `03`；`pixel_format=1(yuv420p)` → `01`；`bit_depth=8` → `08`；`channels=2` → `02`；`base=224` → `E0 00 00 00 00 00 00 00`；`total=10485760` → `00 00 A0 00 00 00 00 00`。后续还有 `sample_rate_hz=48000`、`bitrate_kbps=4000`、`playable/seekable/audio_risk` 与 `payload_hash`。

第 1 条 `base=align8(224+10485760)=10485984`，两条完整 MP4 字节段都在**这个 `.ohc` 文件里**：文件总长 `224 + 20971520 = 20971744`，payload 从第 225 字节一直到文件末尾；没有任何 `file_path`、标题或来源字段，删掉原始 mp4 不影响播放。

---

## 3. 格式（磁盘 / 逻辑结构）

- **schema=3 `.ohc` = 头 + 定长记录 + 全部 payload**：文件长 = `64 + item_count*80 + payload_length`；payload 是每集完整可播媒体容器字节（MP4/WebM 等），相对一份源视频约 **+100% 空间**，这是单文件统管多集的必要代价，不再宣传「+0.0093%」（那只是 schema=2 兼容读旧索引的历史指标）。
- **自包含是写入格式的定义**：音视频内容字节物理落在 `.ohc` payload 区，`base/total` 是容器内绝对偏移；删除原始媒体文件不影响 `.ohc` 播放。schema=2 旧文件仍可读，但不写回、不静默升级。
- **文件内只有媒体与技术信息**：季/集/分段、容器格式、视频编码/profile/pixel format/bit depth、音频编码/声道/采样率、码率、时长、尺寸、可播性、位置/大小/校验；没有标题、来源、创建时间、备注、原始路径。这些属于资料库层，UI 通过外部映射回查。
- **逻辑上「单文件多集」**：对播放与展示而言，一个 `.ohc` = 一个合集，打开即见 `items[]` 剧集列表；对磁盘而言，也是**同一个文件**承载全部 payload，多集按记录顺序连续排列。
- **可随机定位是硬前提**：写入 payload 的每段必须自含 `moov` 且 `seekable=true`（默认 `+faststart` 或 `-c copy` 成 fMP4）。未分片大文件高倍速会缓冲欠载（4x 掉到 1.5–2.5），remux 后稳定到 3.77–3.83；remux 是**离线一次性零转码**（`-c copy`），不是播放时转码。

---

## 4. 读取方式

### 4.1 后端：解析容器
- `GET /ohc/meta?id=<id>` → 读 `.ohc`：schema=3 走 §2A.6 逐字节解析，schema=2 走旧 JSON 兼容读；返回 `items[]`，仅含技术基础信息（`season/episode_no/episode_part`、`container_format`、`base/total`、`duration_ms/size_bytes`、`width/height`、视频/音频编码维度、码率、`playable/seekable/audio_risk`）。
- **不返回** `title/source/note/file`；UI 需要展示这些时用季/集/分段回查资料库 API。
- 只做 id 合法性校验，禁止 `../` 穿越；schema=3 不再需要 `cache::resolve_item_path`，只有 schema=2 兼容读仍走该链。

### 4.2 后端：按集 Range 直投
- 播放某集 `i`：目标文件恒为 `.ohc` 自身，按 `[base, base+total)` 调用 `serve_local_subrange`，返回 **206 + `Content-Range` + `Accept-Ranges`**，不做任何转码；不存在 `storage_mode` 分支。
- 字节坐标空间恒为 `.ohc` 容器内 `[base, base+total)`，`Content-Range` 以 `total` 为分母；越界返回 `416 + Content-Range: bytes */<total>`。
- 投递层 ffmpeg 进程数 = **0**。

### 4.3 前端：消费 /ohc/meta
- `MediaViewer.tsx` 用 `.ohc` 容器选源，**去掉 stream-first**（不再 `streamSrc ?? src` 一律播 `/stream`）；每个集对应一个 `<video src>` 指向 4.2 的 Range 端点。
- `VideoPlayer.tsx` 恢复原生 `playbackRate`（2x/4x 由浏览器负责，删 `?speed=N` FRC 变体与 `playbackRate` 锁 1）、原生 `seek`、`ended`；删除 `END_EPSILON_SEC` 兜底（那是 live 流才需要的）。

### 4.4 剧集列表与单集/多集播放
- 打开 `.ohc` 即展示 `items[]` 为剧集列表（正常多集显示）；点任一集把该集字节投给 `<video>`；单集播与多集播走同一容器、同一端点，区别只在播第几个 `item`。

### 4.5 连播
- 某集 `ended` → 切到 `items[i+1]` 的 `<video src>`；手动选集直接换 `src`。每集换 `src` 的异 codec 切换 ≈40 ms，与同 codec 无系统差异，无泄漏（8 次切换 JS 堆 +26 KB，video 元素恒为 1）。

### 4.6 error 兜底 + 跳过
- 中间一集若 `error`（含不可解集不触发 `ended` 的静默失败），必须 `error` → 标记该集 → 跳到下一集，避免纯 `ended` 链条卡死（实测 `ERR-CHAIN`：中间一集 media error 4 时 `ended` 不触发，纯 ended 链会卡死）。

### 4.7 逐集实际探测（不可解格式 / 音轨）
- **视频**：MPEG-4 Part 2 / MPEG-2 Video / ProRes / FFV1 在两内核（Edge156/Chrome156）均 media error 4；H.264 Hi10P / H.264-MKV 可解 ⇒ 不能按 codec 名一刀切。
- **音轨**：AAC/MP3/FLAC/Opus/VP9+Opus 两内核一致；**AC3/EAC3 在 Edge 可解、Chrome 静音**；**DTS 两内核都静音且不触发 error、`ended` 照常**（静默失败比硬报错更危险）。
- 准入判据必须是「**实际解出视频+音频字节**」，不能靠 `canPlayType` 或扩展名白名单（`media.ts::isBrowserNativePlayable` 的旧 hevc/av01 排除名单已过时且双向不可靠）。
- `playable=false` 的集在列表显式标记，并提供降级路径（离线 `-c copy` 重封装 / 按需转码），不静默丢声音、不卡连播。

---

## 5. 不可违反清单（违反即回归）

| # | 铁律 | 依据 |
|---|---|---|
| ① | 写入 payload 的每段必须 `seekable=true`（可随机定位）；否则先离线 `-c copy` remux，不得塞整块未分片文件 | 实测 §3；4x 稳定 3.77–3.83 |
| ② | `codec` / `playable` / `audio_risk` 必须逐集**实际探测**，禁止 `canPlayType` / 扩展名白名单准入 | §4.7；跨内核 AC3/EAC3、DTS 静默失败 |
| ③ | schema=3 `.ohc` 必须**自包含完整可播 payload**；禁止把「零复制虚拟索引」写成新写入格式（只允许 schema=2 兼容读） | M12/M13 纠错；§1/§3 |
| ④ | `error` 必须兜底+跳过，纯 `ended` 链不得作为唯一连播机制 | §4.6；ERR-CHAIN |
| ⑤ | 播放关键路径 ffmpeg = 0；remux / 转码只能是离线一次性作业，与播放解耦 | 用户核心裁定；ffmpeg 实时重编码 14314× 纯字节投递 |
| ⑥ | 路径解析走 `cache::resolve_item_path` / `Store::download_root()`，禁 `config.download_dir` 直拼 | BUG-420/421/772 |
| ⑦ | 投递坐标恒 `[base, base+total)`，`Content-Range` 以 `total` 为分母；越界 416 | routes.rs::serve_local_subrange |
| ⑧ | **写入 `schema=3`**（§2A 字节级布局），schema=2 仅兼容读；改布局升版本并同步本文，不得原地改语义 | 与旧 OHC1 隔离；2026-11-26 用户要求字节级定义 |

---

## 6. 代码落点（实现前须对齐）

| 层 | 落点 | 要改什么 |
|---|---|---|
| 容器形态 | `.ohc` schema=3（本文 §2A） | 自包含：64 B 头 + 80 B/集记录 + 完整可播 payload；不存标题/来源/路径 |
| 后端解析 | `routes.rs` 新 `ohc.rs` 解析器 | 按 §2A.6 逐字节解析；schema=2 只读兼容；禁止 id 穿越 |
| 后端投递 | `routes.rs::serve_local_subrange` | 目标恒为 `.ohc` 自身，按 `[base,base+total)` Range 直投，ffmpeg=0 |
| 离线准备 | `transcode.rs::enqueue_collection` | 只做 `-c copy` remux / faststart，与播放解耦；不保留「打包中/已完成」播放时作业态 |
| 前端选源 | `MediaViewer.tsx` | 去 stream-first，按 `.ohc` 容器选源 |
| 前端播放 | `VideoPlayer.tsx` | 恢复原生 playbackRate/seek/ended，删 FRC 变体 + END_EPSILON_SEC |
| 能力判定 | `media.ts::isBrowserNativePlayable` | 改逐集实际探测（含音频字节），不可解集标记+降级 |
| 错误兜底 | `MediaViewer.tsx` / `VideoPlayer.tsx` 的 ended 链 | 加 error → 标记 → 跳过 |

---

## 7. 验收判据（可反向证伪）

| # | 正向判据 | 反向变异（必须 FAIL / exit 1） |
|---|---|---|
| V1 | `/ohc/meta` 一次请求返回整张 `items[]` 剧集列表 | 列表缺失任一项 ⇒ FAIL |
| V2 | 单集播放 `duration` 有限且准确、`seek` 误差 0、`ended` 触发 | live 流（duration 漂移 / seek 误差 2.883 / ended=false）⇒ FAIL |
| V3 | 4x 有效倍速稳定（分片源 3.77–3.83） | 未分片整文件 4x 掉到 1.5–2.5 ⇒ 该集 `seekable` 判定 FAIL |
| V4 | 跨集 `ended` 连播，切换 ≈40 ms，无泄漏 | 中间集 `error` 卡死连播 ⇒ FAIL（ERR-CHAIN） |
| V5 | 播放路径 ffmpeg 进程 = 0 | 出现 ffmpeg 转码子进程 ⇒ FAIL |
| V6 | schema=3 文件删除所有原始媒体后仍可播；文件长恒等式成立 | `.ohc` 仍引用外部 `file/base/total` ⇒ FAIL（M12 反向判据） |
| V7 | 不可解集 `playable=false` 在列表标记、不静默失败 | AC3/EAC3/DTS 被当作可播或静默丢声 ⇒ FAIL |
| V8 | schema=3 不写 `title/source/file/note` 且 `/ohc/meta` 不返回这些字段 | 文件里出现外部路径或业务元数据 ⇒ FAIL |

---

## 8. 与决策档的关系

- 本文是**实质规格（WHAT / HOW）**；`docs/design/decisions/ohc-core-ruling-2026-11-09.md` 是**核心需求裁定（WHY）**，`docs/design/decisions/playback-delivery-choice-2026-11-09.md` 是**播放投递实测定案（A′ 选哪个 + 四条约束 + 代码落点）**。改代码前先对齐本文，再参考两份决策档。
- 旧 OHC1 二进制容器（`och.rs` 历史实现、`feature-ohc.md` 旧端到端）已作废，仅 `BUG-851` 留作实现与裁定证据，不得当作格式真源。

## 变更记录

- 2026-11-09 初版：旧 OHC1 二进制容器规格（已 `superseded`，见历史 `docs/design/specs/feature-ohc.md` 与 `BUG-851.md`）。
- 2026-11-09 重写：依核心裁定（去 ffmpeg 中间转码层、散列文件统管成单文件多集播）与 A′ 实测定案（虚拟索引 + 按集 Range 直投 + 原生 `<video>` + `ended` 连播），将本文重写为**唯一可实现的 .ohc 虚拟索引规格**，覆盖格式定义 / 读取方式 / 格式三件事，`status: decided`。未改任何产品代码。
- 2026-11-26 补 §2A：用户指出 JSON 不定义「第一字节放什么」，新增 schema=3 定长二进制布局；schema=2 JSON 降为兼容读。裁定过程见 `docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md`。
- 2026-11-26 **M12 核心纠错**：用户指出「.ohc 单个文件负责保存视频、多集、基础信息；不存标题/来源等视频数据外信息」。§1–§7 改为**自包含容器**：payload 必在 `.ohc` 内，删除字符串表/扩展块/`storage_mode`/外部路径，Range 目标恒为 `.ohc` 自身。schema=2 仅兼容读。
- 2026-11-26 **M13 字段补全**：用户澄清「.ohc=mp4=av1 是例子，意思是视频可以直接播放，底层还是 h264/h265/av1 这些」。记录扩为 80 B，新增 `container_format` 与 video profile/pixel format/bit depth/audio channels/sample rate/bitrate 字段；明确 payload = 完整可播媒体容器字节（MP4/WebM 等），音视频不分轨、不强制 AV1 编码。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M10–M13 的结论 / 落点 / 触发时机留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M10` | JSON 示例不构成字节级格式设计；新增 schema=3 定长二进制布局 | 本文 §2A（记录大小后经 M12/M13 调整） | 用户 2026-11-26「第一字节放什么，第二字节，3,4,5,6....」 |
| `M11` | `base/total` 必须显式回答视频位置与大小；外部默认模式已被 M12 撤回 | 本文 §2A.1/§2A.5 | 用户 2026-11-26「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小」 |
| `M12` | `.ohc` 改为自包含多视频容器；视频/多集/技术基础信息同文件，标题/来源等不进文件 | 本文 §1/§2/§2A/§3/§4/§7 | 用户 2026-11-26「.ohc 单个文件负责保存视频，多集，基础信息……设计全错」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例，底层编码仍为 H.264/H.265/AV1；补齐音视频格式字段与 payload 容器语义 | 本文 §1/§2.1/§2A.3/§2A.5/§3/§4.1 | 用户 2026-11-26「这是我举的一个例子，意思是视频可以直接播放，底层还是 h264,h265,av1 这些……音视频格式存哪里，内容存哪里，多个视频等等」 |
