---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（核心裁定见 docs/design/decisions/ohc-core-ruling-2026-11-09.md；播放投递实测定案见 docs/design/decisions/playback-delivery-choice-2026-11-09.md A′）
decided-at: 2026-11-09
landed-in: 已部分落地（2026-11-26 实读）：download-engine/crates/orig-media/src/routes.rs::create_ohc/get_ohc_meta/get_ohc_segment（schema=2 JSON 虚拟索引 + 206 Range 直投）、tauri-shell/src/api/transcode.ts::createOhc/fetchOhcMeta、tauri-shell/src/components/media/VirtualOhcPlayer.tsx、tauri-shell/src/domains/plugins/TranscodePanel.tsx（创建/播放入口，已落地）。§2A 的 schema=3 字节级布局为新增写入规格，尚未实现；规格 §2/§4 中 codec/playable/seekable 实测与 MediaViewer/VideoPlayer 改造尚未完成，差距见 docs/design/decisions/ohc-capability-evaluation-2026-11-26.md
superseded-by: —
scope: `.ohc`（OrigHub Collection）的**实质规格**——格式定义（manifest 字段）、格式（虚拟索引的磁盘/逻辑结构）、读取方式（后端索引解析 + Range 投递、前端 /ohc/meta 消费、ended 连播、逐集探测、error 兜底）。本文是改代码前必须对齐的唯一真源；旧 OHC1 二进制容器（`och.rs` 历史实现）仅作 `BUG-851` 证据，不再是规格。
enforced-by: 代码前置。任何改动 MediaViewer.tsx / VideoPlayer.tsx / orig-media 投递层 / transcode 链之前，须先与本文逐字段对齐；本文未定义的字段/端点不得臆测实现。
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md（核心需求：剧集合并/单集播放、去 ffmpeg 中间转码层、散列文件统管成单文件多集播）；docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′ 实测定案 + §7 不可解格式/音轨/切换损耗/空间占用）；docs/design/specs/feature-ohc.md（检索主线，链本文）；BUG-851（旧 OHC1 实现与裁定证据）；BUG-230（stream-first 来源，待撤除）
---

# `.ohc` 格式规格（OrigHub Collection · 虚拟索引）

> **本文回答什么**：用户要的 .ohc 只有三件事——**格式定义**（manifest 字段）、**读取方式**（后端怎么解析、怎么把字节投给前端、前端怎么消费）、**格式**（虚拟索引在磁盘/逻辑上长什么样）。本文是这三件事的唯一可实现规格。
>
> **设计目标（来自核心裁定）**：前端请求 → 后端解析 `.ohc` 索引 → 定位到已有文件的对应字节区间 → Range 直投给前端原生 `<video>` 播放；剧集列表打开即见，单集/多集都能播，每集保留完整时间与格式；**取消中间 ffmpeg 转码**，播放关键路径 ffmpeg = 0。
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
| 格式定义（manifest 有哪些字段） | **§2** |
| 虚拟索引在磁盘上长什么样、占多少 | **§3** |
| 后端怎么解析、怎么把字节投给前端 | **§4.1–§4.3** |
| 前端怎么拿到剧集列表、怎么播放、怎么连播 | **§4.4–§4.6** |
| 不可解格式/音轨怎么办 | **§4.7 / §5 约束②** |
| 改代码前要对齐哪些落点 | **§6** |
| 怎么验收 | **§7** |

---

## 1. 格式定位（一句话）

`.ohc` 是**一个小体积虚拟索引文件**：它只记录「每一集指向哪个**已有**媒体文件的哪段字节、是什么 codec、能否随机定位」，自己**不复制任何媒体字节**。后端按索引把对应字节区间用 HTTP Range 直投给前端原生 `<video>`；前端用 `ended` 事件推进连播。它不是 OHC1 那种二进制拼接容器，也不是需要 ffmpeg 转码的封装。

设计意图：把编码器移出播放关键路径——播放时只做「索引解析 + 字节搬运」，不做任何解码→转码的二次流程。

---

## 2. 格式定义（manifest 字段）

`.ohc` 用 JSON 存储（UTF-8，无 BOM）。顶层结构：

```jsonc
{
  "schema": 2,                       // 虚拟索引格式版本（旧 OHC1 二进制 = 1，已废弃）
  "title": "剧集合集名",
  "created_at": "2026-11-09T21:00:00+08:00",
  "source": "tg:聚合频道 / 手动导入",   // 出处，仅供展示
  "items": [                          // 集序 = 播放序
    {
      "id": "ep-1",
      "title": "第1集",
      "season": 1,
      "episode": 1,
      "file": "relative/or/cached/file.mp4",  // 相对 download_root 的路径，经 cache::resolve_item_path 解析
      "base": 0,                      // 该集在 file 内的起始字节偏移（单集整文件 = 0）
      "total": 10485760,             // 该集可播字节长度
      "codec": {                     // 逐集实测所得，不是 canPlayType 推断
        "video": "h264",             // h264|hevc|vp9|av1|mpeg4|mpeg2|prores|ffv1|unknown
        "audio": "aac",              // aac|mp3|flac|opus|ac3|eac3|dts|none|unknown
        "width": 1920,
        "height": 1080,
        "duration_ms": 10000
      },
      "seekable": true,              // 该段是否可随机定位（约束①）
      "segments": [],                // 可选：若预切成 fMP4 分片，记录分片边界 [{offset,length}]
      "playable": true,              // 前端实测可解（视频+音频均解出字节）；false 则标记+降级+跳过
      "note": ""                     // 不可解原因/降级说明
    }
  ]
}
```

**字段约束**

| 字段 | 必填 | 说明 |
|---|---|---|
| `schema` | ✅ | **写入**必须 3（§2A 二进制）；schema=2 JSON 仅兼容读；改布局必须升版本并同步本文 |
| `items[].file` | ✅ | 相对路径，后端解析必须走 `cache::resolve_item_path` / `Store::download_root()`，**不得**用 `config.download_dir` 直拼（BUG-420/421/772 内容身份与字节位置解耦） |
| `items[].base` / `total` | ✅ | 字节区间 `[base, base+total)`；复用 `routes.rs::serve_local_subrange` 的语义 |
| `items[].codec` | ✅ | **逐集实际探测**所得（§4.7），禁止用扩展名或 `canPlayType` 白名单填 |
| `items[].seekable` | ✅ | 必须 `true`；为 `false` 的集必须先离线 `-c copy` remux（约束①） |
| `items[].playable` | ✅ | 视频+音频均实际解出字节才 `true`；`false` 在列表显式标记（§4.7） |
| `items[].segments` | ⬜ | 为空表示整段单 Range；非空表示预切 fMP4 分片边界，用于高倍速稳定（§5 备注） |

---

## 2A. 字节级布局（schema=3 · 写入格式 · 2026-11-26 补齐）

> **为什么要这一节**：JSON 只规定键名和顺序不保证字节位置，用户 2026-11-26 原话「第一字节放什么，第二字节，3,4,5,6....」。因此新写入的 `.ohc` 改为**定长二进制布局 schema=3**；上文 schema=2 JSON 降级为**兼容读**（只读旧文件，不再新写）。
> **统一约定**：所有多字节整数为**小端序 LE**；所有偏移从文件第 0 字节起算；字符串为 UTF-8（无 BOM、无 NUL 结尾）；未用字节必须写 0；文件末尾不得有冗余字节。

### 2A.1 全文件分区（偏移闭合，可逐字节校验）

| 区间 | 内容 | 长度 |
|---|---|---|
| `0x00–0x3F` | 固定头（§2A.2） | 64 B |
| `0x40 + i*96` … `0x40 + i*96 + 95` | 第 `i` 集固定记录（§2A.3），`i = 0..item_count-1` | 96 B/集 |
| `string_table_offset` … `+ string_table_length - 1` | 字符串表（§2A.4） | 变长 |
| `extension_offset` … `+ extension_length - 1` | 扩展块（§2A.5），`0` 表示无 | 变长 |
| 文件总长 | `64 + item_count*96 + string_table_length + extension_length` | 恒等式，违者判损坏 |

### 2A.2 头 64 字节（逐字节）

| 字节位置（十六进制 / 十进制序号） | 长度 | 字段 | 值 / 含义 |
|---|---|---|---|
| `0x00–0x07`（第 1–8 字节） | 8 | magic | `4F 48 43 33 0D 0A 1A 0A`，即 `OHC3\r\n\x1a\n` |
| `0x08`（第 9） | 1 | major | `0x03` |
| `0x09`（第 10） | 1 | minor | `0x00`（本版固定 0） |
| `0x0A–0x0B`（第 11–12） | 2 | header_size `u16` | `0x0040` → 字节 `40 00` |
| `0x0C–0x0F`（第 13–16） | 4 | flags `u32` | bit0=UTF-8（恒 1）；bit1=checksum 有效；bit2=有扩展块；bit3=按集序排序；bit4–31 必须为 0。默认 `0x00000003` → `03 00 00 00` |
| `0x10–0x13`（第 17–20） | 4 | item_count `u32` | 集数；上限 1,000,000，`0` 允许（空合集） |
| `0x14–0x17`（第 21–24） | 4 | record_size `u32` | `0x00000060` = 96 → `60 00 00 00` |
| `0x18–0x1F`（第 25–32） | 8 | string_table_offset `u64` | = `64 + item_count*96` |
| `0x20–0x27`（第 33–40） | 8 | string_table_length `u64` | 字符串表总字节数 |
| `0x28–0x2F`（第 41–48） | 8 | extension_offset `u64` | `0` = 无扩展块 |
| `0x30–0x37`（第 49–56） | 8 | extension_length `u64` | 扩展块字节数 |
| `0x38–0x3F`（第 57–64） | 8 | checksum `u64` | `xxHash64(seed=0)` 覆盖字节 `[0x00, 0x38)`；flags bit1=0 时写 0 |

### 2A.3 第 i 集记录 96 字节（偏移相对记录起点；绝对 = `0x40 + i*96 + 相对偏移`）

| 相对字节 | 长度 | 字段 | 值 / 含义 |
|---|---|---|---|
| `+0–+7` | 8 | `item_id` `u64` | `media_item.id`；`0` = 外部路径（无库条目） |
| `+8–+11` | 4 | `file_path_off` `u32` | 指向字符串表条目的**长度前缀** |
| `+12–+15` | 4 | `file_path_len` `u32` | 字节数；解析后走 `cache::resolve_item_path` |
| `+16–+19` | 4 | `title_off` `u32` | 同上 |
| `+20–+23` | 4 | `title_len` `u32` | 同上 |
| `+24–+31` | 8 | `base` `u64` | 字节区间起点 |
| `+32–+39` | 8 | `total` `u64` | 字节区间长度；`[base, base+total)` |
| `+40–+47` | 8 | `duration_ms` `u64` | 0 = 未知 |
| `+48–+55` | 8 | `size_bytes` `u64` | 0 = 未知 |
| `+56–+57` | 2 | `width` `u16` | 0 = 未知 |
| `+58–+59` | 2 | `height` `u16` | 0 = 未知 |
| `+60–+61` | 2 | `season` `i16` | `-1` = 无季概念 |
| `+62–+63` | 2 | `episode` `i16` | `-1` = 无集概念 |
| `+64` | 1 | `video_codec` `u8` | 0 unknown；1 h264；2 hevc；3 vp9；4 av1；5 mpeg4；6 mpeg2video；7 prores；8 ffv1；9 other |
| `+65` | 1 | `audio_codec` `u8` | 0 unknown；1 aac；2 mp3；3 flac；4 opus；5 ac3；6 eac3；7 dts；8 none；9 other |
| `+66` | 1 | `playable` `u8` | 0 未探测；1 可播；2 不可播（**不是 bool**：三态） |
| `+67` | 1 | `seekable` `u8` | 0 不可定位/未探测；1 可随机定位 |
| `+68` | 1 | `audio_risk` `u8` | 0 未探测；1 安全；2 跨内核分歧；3 静默失败（DTS 类） |
| `+69–+71` | 3 | reserved | 全 0 |
| `+72–+75` | 4 | `codec_detail_off` `u32` | 指向字符串表；0 = 无。内容仍是已探测的 JSON 细节 |
| `+76–+79` | 4 | `codec_detail_len` `u32` | 字节数 |
| `+80–+83` | 4 | `note_off` `u32` | 指向字符串表；0 = 无 |
| `+84–+87` | 4 | `note_len` `u32` | 字节数 |
| `+88–+95` | 8 | reserved | 全 0 |

### 2A.4 字符串表

每条 = `u32 长度 LE` + UTF-8 字节 + 补 0 至 4 字节对齐。记录里的 `*_off` **指向长度前缀**（不是字节数据），读取时先读 `u32 len` 再读 `len` 字节。路径存 `media_item.file_path` 原值（相对），不在索引里存绝对路径。

### 2A.5 扩展块

TLV 序列：`u32 类型 LE` + `u32 长度 LE` + 数据 + 补 0 至 4 字节对齐。类型：1=source 字符串；2=`created_at` 的 `u64` Unix 秒；3=合集标题字符串；4=保留给自定义 JSON。`extension_length=0` 时整块不存在。

### 2A.6 解析步骤与失败码（全部 422 + 原因，绝不静默成空列表）

1. 读前 8 字节比对 magic → 不符 `bad magic`。
2. 读 `major/minor` → `major != 3` 报 `unsupported schema`；`minor > 0` 报 `unsupported minor`。
3. 读 `header_size` → 必须 64，否则 `bad header size`。
4. 读 flags → 非保留位出现 1 报 `unknown flags`；bit0 必须为 1。
5. 读 `item_count/record_size` → `record_size != 96` 或 count 超上限报 `bad record table`。
6. 计算 `64 + count*96 + string_len + ext_len`，必须**等于**实际文件长度，否则 `truncated or trailing bytes`。
7. 逐记录校验枚举值（§2A.3）与所有 `off/len`：必须落在字符串表 `[string_table_offset, +string_table_length)` 内，且 UTF-8 严格解码成功，否则 `bad string reference`。
8. 若 flags bit1=1，重算 `[0x00, 0x38)` 的 xxHash64 与头部 checksum 比对，不符报 `checksum mismatch`。
9. schema=2 旧 JSON 文件（首字节 `0x7B`）走兼容读路径，只读转换，不写回。

### 2A.7 写入与「插入增加」的字节行为

- 新建与插入**都整文件原子重写**：写同目录 `<id>.ohc.tmp` → flush/fsync → rename 覆盖原文件。文件名即合集 id，**插入不改 id**。
- 插入第 `k` 位：更新 `item_count`，重排 96 B 记录，重建字符串表与偏移，重算 checksum；不原地挪字节（避免半写态）。
- `note` / `codec_detail` 的附属字符串只在字符串表追加，不复用其它条目的偏移，避免删除后出现悬空引用。

### 2A.8 示例：2 集合集的前 64 字节（十六进制，checksum 为示意值）

```
0x00  4F 48 43 33 0D 0A 1A 0A   OHC3....
0x08  03 00 40 00 03 00 00 00   major=3 minor=0 header=64 flags=0x03
0x10  02 00 00 00 60 00 00 00   item_count=2 record_size=96
0x18  00 01 00 00 00 00 00 00   string_table_offset=256
0x20  78 00 00 00 00 00 00 00   string_table_length=120
0x28  00 00 00 00 00 00 00 00   extension_offset=0
0x30  00 00 00 00 00 00 00 00   extension_length=0
0x38  F0 DE BC 9A 78 56 34 12   checksum（示意）
```

第 0 条记录从 `0x40` 起：`item_id=42` → `2A 00 00 00 00 00 00 00`；`file_path_off=256` → `00 01 00 00`；`file_path_len=24` → `18 00 00 00`；`title_off=280` → `18 01 00 00`；`title_len=12` → `0C 00 00 00`；`base=0` → 8 个 `00`；`total=10485760` → `00 00 A0 00 00 00 00 00`。

---

## 3. 格式（磁盘 / 逻辑结构）

- **`.ohc` 自身只占几百字节到几 KB**：6 集实测 888 B，1000 集约 139 KB（≈ 单集文件的 13%），相对源文件 **+0.0093%**；物理拼接旧方案在保留源文件时 **+100%** 重复占用，明确禁止。
- **零字节复制**：manifest 只存 `file/base/total` 指针，媒体字节始终在原始文件里；删除原始文件非「零成本」——`cache::resolve_item_path` 是 `cache.rs` / `hash_backfill.rs` 等十余处共用的唯一路径解析链，删了会断 `bytesPresence`、content_hash 归集与导出预览，故索引只引用、不替身。
- **逻辑上「单文件多集」**：对播放与展示而言，一个 `.ohc` = 一个合集，打开即见 `items[]` 剧集列表；对磁盘而言，字节仍在各自原始文件，索引是「统一管理层」。
- **可随机定位是硬前提**：被索引的每段必须自含 `moov` 且 `seekable=true`（默认 `+faststart` 或 `-c copy` 成 fMP4）。未分片大文件高倍速会缓冲欠载（4x 掉到 1.5–2.5），remux 后稳定到 3.77–3.83；remux 是**离线一次性零转码**（`-c copy`），不是播放时转码。

---

## 4. 读取方式

### 4.1 后端：解析索引
- `GET /ohc/meta?id=<id>` → 读 `.ohc` 文件：schema=3 走 §2A.6 逐字节解析，schema=2 走旧 JSON 兼容读；返回同样的 `items[]`（含 `codec` / `playable` / `seekable`）。一次请求即得整张剧集列表。
- 路径解析必须走 `cache::resolve_item_path` / `Store::download_root()`；不得用 `config.download_dir` 直拼。

### 4.2 后端：按集 Range 直投
- 播放某集 `i`：后端以 `items[i].file` 经路径链解析出真实文件路径，按 `[base, base+total)` 调用既有 `serve_local_subrange` 语义，返回 **206 + `Content-Range` + `Accept-Ranges`**，不做任何转码。
- 字节坐标空间恒为 `[base, base+total)`，`Content-Range` 以 `total` 为分母；越界返回 `416 + Content-Range: bytes */<total>`。
- 投递层 ffmpeg 进程数 = **0**。

### 4.3 前端：消费 /ohc/meta
- `MediaViewer.tsx` 用 `.ohc` 索引选源，**去掉 stream-first**（不再 `streamSrc ?? src` 一律播 `/stream`）；每个集对应一个 `<video src>` 指向 4.2 的 Range 端点。
- `VideoPlayer.tsx` 恢复原生 `playbackRate`（2x/4x 由浏览器负责，删 `?speed=N` FRC 变体与 `playbackRate` 锁 1）、原生 `seek`、`ended`；删除 `END_EPSILON_SEC` 兜底（那是 live 流才需要的）。

### 4.4 剧集列表与单集/多集播放
- 打开 `.ohc` 即展示 `items[]` 为剧集列表（正常多集显示）；点任一集把该集字节投给 `<video>`；单集播与多集播走同一索引、同一端点，区别只在播第几个 `item`。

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
| ① | 被索引的每段必须 `seekable=true`（可随机定位）；否者先离线 `-c copy` remux，不得塞整块未分片文件 | 实测 §3；4x 稳定 3.77–3.83 |
| ② | `codec` / `playable` 必须逐集**实际探测**，禁止 `canPlayType` / 扩展名白名单准入 | §4.7；跨内核 AC3/EAC3、DTS 静默失败 |
| ③ | `.ohc` 是**虚拟索引、零字节复制**；禁止物理拼接（重复占用 +100%） | §3；空间实测 |
| ④ | `error` 必须兜底+跳过，纯 `ended` 链不得作为唯一连播机制 | §4.6；ERR-CHAIN |
| ⑤ | 播放关键路径 ffmpeg = 0；remux / 转码只能是离线一次性作业，与播放解耦 | 用户核心裁定；ffmpeg 实时重编码 14314× 纯字节投递 |
| ⑥ | 路径解析走 `cache::resolve_item_path` / `Store::download_root()`，禁 `config.download_dir` 直拼 | BUG-420/421/772 |
| ⑦ | 投递坐标恒 `[base, base+total)`，`Content-Range` 以 `total` 为分母；越界 416 | routes.rs::serve_local_subrange |
| ⑧ | **写入 `schema=3`**（§2A 字节级布局），schema=2 仅兼容读；改布局升版本并同步本文，不得原地改语义 | 与旧 OHC1 隔离；2026-11-26 用户要求字节级定义 |

---

## 6. 代码落点（实现前须对齐）

| 层 | 落点 | 要改什么 |
|---|---|---|
| 索引形态 | `.ohc` manifest（本文 §2） | 虚拟索引：file/base/total/codec/segments/playable，不复制字节 |
| 后端解析 | `routes.rs::serve_local_subrange` | 复用 `[base,base+total)` 语义；路径走 `cache::resolve_item_path` / `Store::download_root()`；新增 `/ohc/meta` 读索引 |
| 后端投递 | 同上 | 按集 Range 直投，ffmpeg=0 |
| 离线准备 | `transcode.rs::enqueue_collection` | 只做 `-c copy` remux / faststart，与播放解耦；不保留「打包中/已完成」播放时作业态 |
| 前端选源 | `MediaViewer.tsx` | 去 stream-first，按 `.ohc` 索引选源 |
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
| V6 | 磁盘开销 +0.0093%（虚拟索引）vs +100%（物理拼接） | 索引复制媒体字节 ⇒ FAIL |
| V7 | 不可解集 `playable=false` 在列表标记、不静默失败 | AC3/EAC3/DTS 被当作可播或静默丢声 ⇒ FAIL |
| V8 | 路径解析走 `cache::resolve_item_path` | 用 `config.download_dir` 直拼 ⇒ FAIL |

---

## 8. 与决策档的关系

- 本文是**实质规格（WHAT / HOW）**；`docs/design/decisions/ohc-core-ruling-2026-11-09.md` 是**核心需求裁定（WHY）**，`docs/design/decisions/playback-delivery-choice-2026-11-09.md` 是**播放投递实测定案（A′ 选哪个 + 四条约束 + 代码落点）**。改代码前先对齐本文，再参考两份决策档。
- 旧 OHC1 二进制容器（`och.rs` 历史实现、`feature-ohc.md` 旧端到端）已作废，仅 `BUG-851` 留作实现与裁定证据，不得当作格式真源。

## 变更记录

- 2026-11-09 初版：旧 OHC1 二进制容器规格（已 `superseded`，见历史 `docs/design/specs/feature-ohc.md` 与 `BUG-851.md`）。
- 2026-11-09 重写：依核心裁定（去 ffmpeg 中间转码层、散列文件统管成单文件多集播）与 A′ 实测定案（虚拟索引 + 按集 Range 直投 + 原生 `<video>` + `ended` 连播），将本文重写为**唯一可实现的 .ohc 虚拟索引规格**，覆盖格式定义 / 读取方式 / 格式三件事，`status: decided`。未改任何产品代码。
- 2026-11-26 补 §2A：用户指出 JSON 不定义「第一字节放什么」，新增 schema=3 **定长二进制字节布局**（64 B 头 / 96 B 集记录 / 字符串表 / 扩展块 / checksum / 解析失败码 / 原子重写），schema=2 JSON 降为兼容读。裁定过程见 `docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md`。
