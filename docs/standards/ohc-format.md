---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（核心裁定见 docs/design/decisions/ohc-core-ruling-2026-11-09.md；播放投递实测定案见 docs/design/decisions/playback-delivery-choice-2026-11-09.md A′）
decided-at: 2026-11-09
landed-in: schema=2 虚拟索引仅保留兼容读；schema=3 自包含容器的字节层（B02/B03/B05/B06）与 create/meta/segment 路由（S4）已实现于 `orig-media/src/ohc.rs` 与 `routes.rs`，2026-11-27 经 17 项夹具/单测验证。B04 插入、O05 列表、O06 UI 仍待实现，见 ohc-development-status-roadmap-2026-11-26.md
superseded-by: —
scope: `.ohc`（OrigHub Collection）的**字节级唯一真源**——schema=3 自包含多视频容器（头 64 B + 每集 80 B 记录 + 完整可播 payload）与 schema=2 JSON 虚拟索引兼容读；按「字节图 → 位置说明 → 逐位置定义表 → 执行方案 → 验收」组织。文件不存标题/来源/备注/外部路径等视频数据外信息。
enforced-by: 代码前置。任何改动 `orig-media` 投递层、`transcode` 链、`MediaViewer.tsx` / `VideoPlayer.tsx` 之前，须先与本文 §2–§5 逐字节对齐；本文未定义的字段/端点不得臆测实现。
ref: docs/design/decisions/ohc-core-ruling-2026-11-09.md（WHY）；docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′ 实测定案）；docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md（M10–M13 字节级纠错）；docs/design/decisions/ohc-development-status-roadmap-2026-11-26.md（实现状态与排期）；docs/design/specs/feature-ohc.md（检索主线）；BUG-851（旧 OHC1 历史证据）
---

# `.ohc` 文件格式规格（工程实现版）

> **读者路径**：要写代码，按 §2 字节图 → §3 位置说明 → §4 逐位置定义表 → §5 执行方案 → §7 验收，一次读到底。
> 本文只回答「文件长什么样、每个字节是什么、怎么解析/写入/校验」；为什么这样定见 §8 所链决策档；做到哪一步见开发路线图文档。
>
> **一句话**：`.ohc` = 一个文件装下多集**完整可播的媒体容器字节**（MP4/WebM 等）+ 每集技术信息；标题、来源、备注、原始路径不进文件，由资料库层按季/集/分段回查。播放时按字节区间直投给原生 `<video>`，播放路径不启 ffmpeg。

## 0. 一屏速查（我要做 X → 去哪）

| 我要做… | 章节 | 我会拿到 |
|---|---|---|
| 在纸上画出文件长什么样 | **§2 字节图** | 全文件分区图、头 64 B 图、记录 80 B 图、payload 图 |
| 算「第 i 集在文件第几字节」 | **§3 位置说明** | 偏移公式、对齐规则、2 集实例实算 |
| 写解析器 / 知道某个字节什么意思 | **§4 逐位置定义表** | 偏移 + 长度 + 类型 + 定义 + 取值 + 失败码 + 示例 |
| 写创建 / 插入 / 升级 / 投递代码 | **§5 执行方案** | 函数签名、编号步骤、伪代码、错误码契约、代码落点 |
| 确认哪些事绝对不能做 | **§6 铁律** | 8 条不可违反清单 |
| 写验收脚本 | **§7 验收判据** | 逐字节变异夹具表、期望失败码、端到端判据 |
| 评估「不重写旧集」的快捷插入（追加 11 / 插 9） | `decisions/ohc-fast-insert-evaluation-2026-11-26.md` §2/§4/§5/§11 | 结论、四方案取舍、预留槽提案、待拍板 D1–D3；**本文字节语义未改** |

---

## 1. 立项原因与范围

### 1.1 触发（用户原话）

- 「第一字节放什么，第二字节，3,4,5,6....」——JSON 字段示例不算格式定义，必须逐字节可查。
- 「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小啊。」——`base/total` 必须显式回答位置与大小。
- 「.ohc 单个文件负责保存视频、多集、基础信息……不存标题、来源等等视频数据外信息。」——自包含，不是外部索引。
- 「.ohc=mp4=av1 是我举的例子，意思是可以直接播放，底层还是 h264,h265,av1 这些。」——容器统一，不强制 AV1 重编码。

### 1.2 本文管什么 / 不管什么

- **管**：schema=3 写入格式的字节布局、字段语义、校验算法、解析/写入/插入步骤；schema=2 兼容读边界；投递与验收判据。
- **不管**：为什么选这个方案（→ `decisions/ohc-core-ruling-2026-11-09.md` / `playback-delivery-choice-2026-11-09.md`）；功能怎么从界面走通（→ `specs/feature-ohc.md`）；当前实现到哪一步、先做哪个任务（→ `decisions/ohc-development-status-roadmap-2026-11-26.md`）；旧 OHC1 二进制容器（`och.rs` 历史实现，仅 `BUG-851` 证据）。

### 1.3 实现状态一句话

schema=2 虚拟索引已降级为只读兼容；**schema=3 的字节层与 create/meta/segment 主链已于 2026-11-27 实现**（`ohc.rs` + `routes.rs`，17 项夹具/单测通过）。仍待实现的是插入/列表/资料库回查 UI（B04/O05/O06），它们不改变本文字节语义。接手人不要把「schema=2 零复制」当作写入目标。

---

## 2. 字节图（先看这一张）

> 图中所有数字是**文件绝对字节偏移**（从 0 起）；所有多字节整数为**小端序 LE**。

### 2.1 全文件分区图

```
偏移
0x0000  ┌────────┬───┬───┬───┬───┬───┬───┬───┬────────┬────────┬────────┬────────┐
        │ magic  │maj│min│hdr│flg│cnt│rec│pstart  │plen    │mediaSum│reserved│idxSum  │  ← 头 64 B
        │ 8 B    │1 B│1 B│2 B│4 B│4 B│4 B│8 B     │8 B     │8 B     │8 B     │8 B     │
        └────────┴───┴───┴───┴───┴───┴───┴───┴────────┴────────┴────────┴────────┘
0x0040  ┌──────────────────┬──────────────────┬─────────┬──────────────────┐
        │ 记录 0（80 B）    │ 记录 1（80 B）    │ …       │ 记录 N-1（80 B）  │  ← 记录表 N×80 B
        └──────────────────┴──────────────────┴─────────┴──────────────────┘
        ┌──────────────────────────────────────────────────────────────────┐
payload │ payload 0 (total₀ B) │ ≤7 B 补零 │ payload 1 (total₁ B) │ …      │  ← payload 区
 start  └──────────────────────────────────────────────────────────────────┘
文件末尾 = payload_start + payload_length
```

分区对照表：

| 分区 | 起始偏移 | 长度 | 内容 |
|---|---|---|---|
| 头 | `0x00` | 64 B | 版本、集数、payload 位置/长度、校验值 |
| 记录表 | `0x40` | `item_count × 80` B | 每集一条定长记录：技术信息 + 本集字节位置/大小/校验 |
| payload 区 | `payload_start = 64 + item_count×80` | `payload_length` B | 每集一整个**完整可播媒体容器文件**的字节，按记录顺序连续存放 |

### 2.2 头 64 B 字节图（每格 1 字节，偏移用十六进制）

```
       00 01 02 03 04 05 06 07  08 09  0A 0B  0C 0D 0E 0F
0x00 ┌ 4F 48 43 33 0D 0A 1A 0A │03│00│40 00│07 00 00 00 │
     └ magic（8 B）             │ma│mi│hdr  │flags（4 B）  │
       "OHC3\r\n\x1a\n"          │=3│=0│=64 │=0x00000007   │
        字段：00–07              08 09 0A–0B 0C–0F

       10 11 12 13  14 15 16 17  18 19 1A 1B 1C 1D 1E 1F
0x10 ┌ 02 00 00 00 │50 00 00 00 │E0 00 00 00 00 00 00 00 │
     └ count=2（4 B）│recsz=80（4 B）│ payload_start=224（8 B）│

       20 21 22 23 24 25 26 27  28 29 2A 2B 2C 2D 2E 2F
0x20 ┌ 00 00 40 01 00 00 00 00 │F0 DE BC 9A 78 56 34 12 │
     └ payload_length=20971520（8 B）│ media_checksum（8 B，示意）│

       30 31 32 33 34 35 36 37  38 39 3A 3B 3C 3D 3E 3F
0x30 ┌ 00 00 00 00 00 00 00 00 │F0 DE BC 9A 78 56 34 12 │
     └ reserved（8 B，全 0）    │ index_checksum（8 B，示意）│
```

> 图中填的是 §3 的 2 集示例值；每格含义逐项见 §4.1。`media_checksum` / `index_checksum` 为示意值，真实值按 §4.4 计算。
> 注意 `0x08` 与 `0x09` 是两个独立的 `u8`（`major` / `minor`），不是 `u16`；`0x0A–0x0B` 才是 `u16` 的 `header_size`。

### 2.3 单集记录 80 B 字节图（剥掉小数后按连续格看）

```
相对偏移 +0     +4   +6   +8  +9  +10 +11 +12 +13 +14 +15
        ┌────────┬────┬────┬───┬───┬───┬───┬───┬───┬───┬───┐
        │episode │sea │ep  │par│ctn│vc │ac │vpf│pix│bit│chn│  ← 前 16 B：编号 + 技术枚举
        │index 4 │2 B │2 B │1 B│1 B│1 B│1 B│1 B│1 B│1 B│1 B│
        └────────┴────┴────┴───┴───┴───┴───┴───┴───┴───┴───┘
相对偏移 +16        +24        +32        +40        +48   +50   +52     +56     +60 +61 +62 +63
        ┌──────────┬──────────┬──────────┬──────────┬────┬────┬──────┬──────┬───┬───┬───┬───┐
        │ base 8B  │ total 8B │duration  │size 8B   │w   │h   │sample│bitrate│ply│sk │risk│rsv│
        └──────────┴──────────┴──────────┴──────────┴────┴────┴──────┴──────┴───┴───┴───┴───┘
相对偏移 +64        +72
        ┌──────────┬──────────┐
        │payload   │ reserved │  ← 后 16 B：本集字节校验 + 补 0
        │hash 8B   │ 8B       │
        └──────────┴──────────┘
```

### 2.4 payload 区字节图

```
base(0)=payload_start ─┐
                       ▼
                 ┌─────────────────────────────────┬──────────┬─────────────────────────────────┐
                 │ 集 0：完整 MP4/WebM 文件字节     │ ≤7 B 补零 │ 集 1：完整 MP4/WebM 文件字节     │ …
                 │ total₀ B                       │ 全 0     │ total₁ B                       │
                 └─────────────────────────────────┴──────────┴─────────────────────────────────┘
                 ▲                                            ▲
                 │                                            └ base(1)=align8(base(0)+total(0))
                 └ 删除原始媒体文件后，这段字节仍在 .ohc 内，可独立直投播放
```

---

## 3. 位置说明（怎么读上面四张图）

| 规则 | 说明 | 为什么 |
|---|---|---|
| 偏移基准 | 全部从**文件第 0 字节**起算，十进制 0 对应十六进制 `0x00` | 解析器和 `Content-Range` 用同一坐标系 |
| 字节序 | 所有多字节整数 **小端序 LE**；`i16/u16` 2 B、`u32/i32` 4 B、`u64` 8 B | 跨平台一致，避免手写偏移时大小端混用 |
| 头固定长 | 64 B；`header_size` 必须 `0x0040`（LE 字节 `40 00`） | 记录表起始偏移恒定 `0x40` |
| 记录定长 | 80 B；`record_size` 必须 `0x0050`（LE 字节 `50 00 00 00`） | 第 i 条记录起点 = `0x40 + i×80` |
| payload 起点 | `payload_start = 64 + item_count × 80`，与头内字段必须相等 | 记录数与 payload 起点一一绑定，防止偏移漂移 |
| 对齐 | 相邻 payload 之间最多 7 B 补 0，使下一个 `base` 是 8 的倍数：`base(i) = align8(base(i-1) + total(i-1))`，`align8(x) = (x+7) & !7` | 定长读取与校验边界可复现 |
| 长度口径 | `total` 只算真实媒体字节，**不含补零**；`size_bytes` 写入时等于 `total` | `Content-Range` 分母 = `total`，不能把补零算进去 |
| 文件末端 | `file_len = payload_start + payload_length = max(base+total)`，**不得有尾字节** | 尾部追加 1 B 也必须判损坏 |
| 空合集 | `item_count = 0` 合法，此时 `payload_start = 64`、`payload_length = 0`、`file_len = 64` | 空合集可创建、可列出，不报错 |
| 技术坐标 | `season`/`episode_no` = `-1` 表示无此概念；`episode_part=0` 普通集、`1/2` 表示 13-1/13-2 | 资料库回查标题/来源时用它做键 |
| 不存什么 | 文件内**没有**标题、来源、创建时间、备注、原始路径、字符串表、扩展块、JSON 尾巴 | 这些是业务元数据，归资料库层 |

**实例实算（2 集，每集 10 MiB = 10485760 B）**：

```
头        = 0x00..0x3F                       （64 B）
记录表    = 0x40..0x40+2×80-1 = 0x8F         （160 B）
payload_start = 64 + 2×80 = 224 = 0xE0
base(0)  = 224 = 0xE0
total(0) = 10485760 = 0xA00000
base(1)  = align8(224 + 10485760) = 10485984 = 0xA000E0
payload_end  = 10485984 + 10485760 = 20971744
payload_length = 20971744 - 224 = 20971520 = 0x1400000
file_len = 224 + 20971520 = 20971744
```

---

## 4. 逐位置定义表

> 每张表一列都不省：**失败码**指解析时该字段非法返回的 `OhcError` 变体（映射 HTTP 422，见 §5.2）；**示例**取 §3 的 2 集实例。

### 4.1 头部 64 B 逐位置定义

| 偏移（hex） | 字节序号 | 长度 | 类型 | 字段 | 它代表什么 | 取值 / 约束 | 非法时失败码 | 示例字节（LE） |
|---|---|---|---|---|---|---|---|---|
| `0x00–0x07` | 1–8 | 8 | `[u8;8]` | `magic` | 文件身份，区分 `.ohc` 与旧 JSON | `4F 48 43 33 0D 0A 1A 0A`，即 `OHC3\r\n\x1a\n` | `bad magic` | `4F 48 43 33 0D 0A 1A 0A` |
| `0x08` | 9 | 1 | `u8` | `major` | 格式主版本；决定用哪套记录布局 | 恒 `0x03` | `unsupported schema` | `03` |
| `0x09` | 10 | 1 | `u8` | `minor` | 次版本 | 当前恒 `0x00` | `unsupported minor` | `00` |
| `0x0A–0x0B` | 11–12 | 2 | `u16` | `header_size` | 头长度，记录表从此偏移开始 | 恒 `64`（`0x0040`） | `bad header size` | `40 00` |
| `0x0C–0x0F` | 13–16 | 4 | `u32` | `flags` | 位标记：bit0 自包含（恒 1）、bit1 索引校验有效、bit2 媒体校验有效、bit3 按集序排序；bit4–31 必须 0 | 默认 `0x00000007`；bit0=0 或 bit4–31 有 1 非法 | `unknown flags` | `07 00 00 00` |
| `0x10–0x13` | 17–20 | 4 | `u32` | `item_count` | 合集内集数 N | `0..=1_000_000`，`0` 合法 | `bad record table` | `02 00 00 00` |
| `0x14–0x17` | 21–24 | 4 | `u32` | `record_size` | 每条记录的字节数 | 恒 `80`（`0x0050`） | `bad record table` | `50 00 00 00` |
| `0x18–0x1F` | 25–32 | 8 | `u64` | `payload_start` | payload 区第一个字节的绝对偏移 | 必须 `= 64 + item_count×80` | `bad payload layout` | `E0 00 00 00 00 00 00 00` |
| `0x20–0x27` | 33–40 | 8 | `u64` | `payload_length` | payload 区总字节数（含补零） | 必须 `= file_len - payload_start` | `bad payload layout` | `00 00 40 01 00 00 00 00` |
| `0x28–0x2F` | 41–48 | 8 | `u64` | `media_checksum` | 全部 payload 按集序拼接后的校验值 | `xxHash64(seed=0)`，不含补零；flags bit2=0 时写 0 | `media checksum mismatch` | 示意 `F0 DE BC 9A 78 56 34 12` |
| `0x30–0x37` | 49–56 | 8 | — | `reserved` | 预留 | 全 0 | `bad header size`（并入头校验） | `00 00 00 00 00 00 00 00` |
| `0x38–0x3F` | 57–64 | 8 | `u64` | `index_checksum` | 头前 56 B + 整张记录表的校验值 | 见 §4.4；flags bit1=0 时写 0 | `checksum mismatch` | 示意 `F0 DE BC 9A 78 56 34 12` |

### 4.2 单集记录 80 B 逐位置定义

> 绝对偏移 = `0x40 + i×80 + 相对偏移`。例：第 0 条记录的 `base` 在 `0x40+16 = 0x50`。

| 相对偏移 | 长度 | 类型 | 字段 | 它代表什么 | 取值 / 约束 | 非法时失败码 | 示例（第 0 集，2 集实例） |
|---|---|---|---|---|---|---|---|
| `+0–+3` | 4 | `u32` | `episode_index` | 容器内播放顺序，0 起 | 插入后必须重编号为 `0..N-1` 且连续 | `bad record table` | `00 00 00 00` |
| `+4–+5` | 2 | `i16` | `season` | 内容坐标：季 | `-1` = 无季概念 | `bad record table` | `01 00` |
| `+6–+7` | 2 | `i16` | `episode_no` | 内容坐标：集 | `-1` = 无集概念 | `bad record table` | `01 00` |
| `+8` | 1 | `u8` | `episode_part` | 集分段 | `0` 普通集，`1/2` = 13-1/13-2；其它非法 | `bad record table` | `00` |
| `+9` | 1 | `u8` | `container_format` | payload **里面装的是哪种封装容器** | 枚举见 §4.3 | `bad record table` | `01`（mp4） |
| `+10` | 1 | `u8` | `video_codec` | 封装内的**底层视频编码** | 枚举见 §4.3 | `bad record table` | `01`（h264） |
| `+11` | 1 | `u8` | `audio_codec` | 封装内的**底层音频编码** | 枚举见 §4.3 | `bad record table` | `01`（aac） |
| `+12` | 1 | `u8` | `video_profile` | 视频 profile | 枚举见 §4.3 | `bad record table` | `03`（h264 high） |
| `+13` | 1 | `u8` | `pixel_format` | 像素格式 | 枚举见 §4.3 | `bad record table` | `01`（yuv420p） |
| `+14` | 1 | `u8` | `bit_depth` | 位深 | `0` 未知 / `8` / `10` / `12`；其它非法 | `bad record table` | `08` |
| `+15` | 1 | `u8` | `channels` | 声道数 | `0` 未知/无；`1..8` 实际值；`9` 其它；其余非法 | `bad record table` | `02` |
| `+16–+23` | 8 | `u64` | `base` | 本集媒体字节在 `.ohc` 内的**起点** | `>= payload_start`，按记录序满足 align8 链 | `bad payload layout` | `E0 00 00 00 00 00 00 00`（224） |
| `+24–+31` | 8 | `u64` | `total` | 本集媒体字节**长度**；也是 Range 分母 | `>0`；`base+total <= file_len`；不含补零 | `bad payload layout` | `00 00 A0 00 00 00 00 00`（10485760） |
| `+32–+39` | 8 | `u64` | `duration_ms` | 本集时长 | `0` = 未知 | — | `40 9C 00 00 00 00 00 00`（40000 ms） |
| `+40–+47` | 8 | `u64` | `size_bytes` | 本集字节数 | 写入时 = `total`；`0` = 未知 | — | `00 00 A0 00 00 00 00 00` |
| `+48–+49` | 2 | `u16` | `width` | 视频宽 | `0` = 未知 | — | `80 07`（1920） |
| `+50–+51` | 2 | `u16` | `height` | 视频高 | `0` = 未知 | — | `38 04`（1080） |
| `+52–+55` | 4 | `u32` | `sample_rate_hz` | 音频采样率 | `0` 未知；否则 `8000..=192000` | `bad record table` | `80 BB 00 00`（48000） |
| `+56–+59` | 4 | `u32` | `bitrate_kbps` | 本集 payload 平均总码率（视频+音频） | `0` = 未知 | — | `A0 0F 00 00`（4000） |
| `+60` | 1 | `u8` | `playable` | 本集能否直接播（**三态，不是 bool**） | `0` 未探测 / `1` 可播 / `2` 不可播 | `bad record table` | `01` |
| `+61` | 1 | `u8` | `seekable` | 本集能否随机定位 | `0` 不可定位/未探测 / `1` 可定位 | `bad record table` | `01` |
| `+62` | 1 | `u8` | `audio_risk` | 音轨跨内核风险 | `0` 未探测 / `1` 安全 / `2` 跨内核分歧 / `3` 静默失败 | `bad record table` | `01` |
| `+63` | 1 | `u8` | `reserved` | 预留 | 全 0 | `bad record table` | `00` |
| `+64–+71` | 8 | `u64` | `payload_hash` | 本集 payload 校验值 | `xxHash64(seed=0)` 覆盖 `[base, base+total)`；**必须非 0** | `bad record table`（0 值）/ `payload hash mismatch`（不符） | 示意 8 B |
| `+72–+79` | 8 | — | `reserved` | 预留 | 全 0 | `bad record table` | `00 00 00 00 00 00 00 00` |

**为什么 `container_format` 与 `video_codec` 分开**：前者说 payload 是 MP4 还是 WebM（封装），后者说里面是 H.264 还是 AV1（编码）。`.ohc` 不发明编码；写入默认原样复制源容器字节，只有离线降级（L1/L2）才改变封装或编码。

### 4.3 枚举值字典（解析时按数值查，不按名字猜）

| 字段 | 值 → 含义 |
|---|---|
| `container_format` | `0` unknown · `1` mp4 · `2` webm · `3` mkv · `4` ts · `9` other |
| `video_codec` | `0` unknown · `1` h264 · `2` hevc/h265 · `3` vp9 · `4` av1 · `5` mpeg4 · `6` mpeg2video · `7` prores · `8` ffv1 · `9` other |
| `audio_codec` | `0` unknown · `1` aac · `2` mp3 · `3` flac · `4` opus · `5` ac3 · `6` eac3 · `7` dts · `8` none · `9` other |
| `video_profile` | `0` unknown · `1` h264 baseline · `2` h264 main · `3` h264 high · `4` h264 high10 · `5` hevc main · `6` hevc main10 · `7` av1 main · `8` av1 high · `9` other |
| `pixel_format` | `0` unknown · `1` yuv420p · `2` yuv420p10le · `3` yuv422p · `4` yuv444p · `9` other |
| `bit_depth` | `0` unknown · `8` · `10` · `12` |
| `channels` | `0` unknown/none · `1..8` 实际声道 · `9` other |
| `playable` | `0` 未探测 · `1` 可播 · `2` 不可播 |
| `seekable` | `0` 不可定位/未探测 · `1` 可随机定位 |
| `audio_risk` | `0` 未探测 · `1` 安全 · `2` 跨内核分歧（AC3/EAC3） · `3` 静默失败（DTS 类） |

### 4.4 校验值定义（怎么算、算哪段）

| 校验值 | 覆盖范围 | 算法 | 何时写 0 / 何时必须比对 |
|---|---|---|---|
| `index_checksum`（`0x38–0x3F`） | `[0x00, 0x38)` 的 56 B **拼上** `[0x40, payload_start)` 的整张记录表；**不含**本字段与 payload | `xxHash64(seed=0)` | flags bit1=0 时写 0；bit1=1 时必须重算比对，不符 `checksum mismatch` |
| `payload_hash`（记录 `+64–+71`） | 仅本集 `[base, base+total)`，**不含补零** | `xxHash64(seed=0)` | 恒非 0；不符 `payload hash mismatch` |
| `media_checksum`（`0x28–0x2F`） | 各集 `[base, base+total)` 按 `episode_index` 顺序**拼接**，不含补零 | `xxHash64(seed=0)` | flags bit2=0 时写 0；bit2=1 时必须比对，不符 `media checksum mismatch` |

### 4.5 schema=2 兼容读字段差异（旧文件，只读）

| 项 | schema=2（旧 JSON） | schema=3（本文写入格式） |
|---|---|---|
| 首字节 | `0x7B`（`{`） | `0x4F`（`O`） |
| 组织方式 | JSON 对象，`items[]` 含 `file/title/note` | 定长二进制头 + 记录 + payload |
| `base/total` 坐标 | **外部文件内**坐标 | **`.ohc` 容器内**绝对偏移 |
| 业务元数据 | 允许 `title/source/created_at` | 不存在，UI 用季/集/分段回查资料库 |
| 读行为 | 转换为统一 `items[]`，**不写回、不升级、不复制媒体字节** | 按 §5.2 解析 |
| 升级为 schema=3 | — | 必须用户显式确认「复制媒体字节进 `.ohc`」，走 §5.5，旧文件保留 |

---

## 5. 执行方案（照着做能写出代码）

> 本节是**可落地的施工顺序**：先建新文件 `ohc.rs` 的两个纯函数，再接路由，再接前端。每一步都有输入、输出、失败判据。

### 5.1 实现清单与文件落点

| 步骤 | 交付 | 文件落点 | 输入 → 输出 | 完成判据 |
|---|---|---|---|---|
| S1 | 常量、类型、错误码 | `download-engine/crates/orig-media/src/ohc.rs`（新） | — → `MAGIC` / `HEADER_SIZE=64` / `RECORD_SIZE=80` / `OhcError` / `OhcContainer` / `OhcItem` | `cargo test -p orig-media ohc` 绿；错误码 11 类齐全 |
| S2 | 解析器 | 同上 `parse_ohc_bytes(&[u8]) -> Result<OhcContainer, OhcError>` | 文件字节 → 容器结构 | §7.1 每张变异夹具返回指定失败码，FAIL exit 1 |
| S3 | 写入器 | 同上 `build_ohc_bytes(&[OhcItem]) -> Result<Vec<u8>, OhcError>` | 技术信息 + 各集完整媒体字节 → schema=3 字节 | 产出首 8 B = magic；长度恒等式成立；两个 checksum 可复算 |
| S4 | 创建/读取路由 | `orig-media/src/routes.rs`：`create_ohc` / `get_ohc_meta` / `get_ohc_segment` | HTTP → 字节/JSON | `/ohc/meta` 只返回技术字段；id 穿越被拒；Range 206 / 越界 416 |
| S5 | 插入/删除/列表 | `routes.rs`：`POST /api/media/ohc/:id/items`、`GET /api/media/ohc`、`DELETE …` | 位置 + 新集字节 → 原子重写 | 插入前后 id 不变、`base` 全部重排、hash 重算 |
| S6 | 兼容读与显式升级 | `read_ohc_manifest` 分流；升级入口 | 旧 JSON → 只读 / 显式转 schema=3 | 未确认时拒绝写回；确认后旧文件保留 |
| S7 | 播放消费 | `tauri-shell/src/api/transcode.ts`、`domains/plugins/TranscodePanel.tsx`、`components/media/VirtualOhcPlayer.tsx` | `items[]` → `<video src>` + error 跳过 | 换 src 无转码进程；`error` 能跳过坏集 |
| S8 | 验收脚本 | `scripts/verify_ohc_*.py|cjs`（新建） | 夹具 → PASS/FAIL | 每条反向夹具 FAIL 必须 exit 1 |

> **现状校正**：schema=2 的实际创建入口是 `TranscodePanel.tsx`（`createOhc('虚拟合集', …)` → `VirtualOhcPlayer`）；`MediaViewer.tsx` 目前**没有** `.ohc` 选源代码。S7 若要把入口迁到 `MediaViewer`，属于新任务（路线图 O06），不能写成「现状已接」。

### 5.2 解析器 `parse_ohc_bytes`：编号步骤 + 伪代码

```rust
pub const MAGIC: [u8; 8] = [0x4F,0x48,0x43,0x33,0x0D,0x0A,0x1A,0x0A];
pub const HEADER_SIZE: usize = 64;
pub const RECORD_SIZE: usize = 80;

pub enum OhcError {
    BadMagic, UnsupportedSchema, UnsupportedMinor, BadHeaderSize,
    UnknownFlags, BadRecordTable, BadPayloadLayout,
    TruncatedOrTrailingBytes, ChecksumMismatch,
    PayloadHashMismatch, MediaChecksumMismatch,
}

pub fn parse_ohc_bytes(bytes: &[u8]) -> Result<OhcContainer, OhcError> {
    // 1. 长度下限：先有头才能读
    if bytes.len() < HEADER_SIZE { return Err(OhcError::TruncatedOrTrailingBytes); }
    // 2. magic（0x00..0x08）
    if bytes[0..8] != MAGIC { return Err(OhcError::BadMagic); }
    // 3. major / minor（0x08 / 0x09）
    if bytes[8] != 3 { return Err(OhcError::UnsupportedSchema); }
    if bytes[9] != 0 { return Err(OhcError::UnsupportedMinor); }
    // 4. header_size（0x0A..0x0C，LE u16）
    if le_u16(bytes, 0x0A)? != 64 { return Err(OhcError::BadHeaderSize); }
    // 5. flags（0x0C..0x10，LE u32）与头 reserved（0x30..0x38）
    let flags = le_u32(bytes, 0x0C)?;
    if flags & 1 == 0 || flags & !0x0F != 0 { return Err(OhcError::UnknownFlags); }
    if le_u64(bytes, 0x30)? != 0 { return Err(OhcError::BadHeaderSize); }
    // 6. item_count / record_size（0x10 / 0x14）
    let n = le_u32(bytes, 0x10)? as usize;
    if n > 1_000_000 || le_u32(bytes, 0x14)? != 80 { return Err(OhcError::BadRecordTable); }
    // 7. payload_start / payload_length（0x18 / 0x20）
    let ps = le_u64(bytes, 0x18)? as usize;
    let pl = le_u64(bytes, 0x20)? as usize;
    if ps != 64 + n * 80 { return Err(OhcError::BadPayloadLayout); }
    if bytes.len() != ps + pl { return Err(OhcError::TruncatedOrTrailingBytes); }
    // 8. 逐条记录：枚举、reserved、episode_index 连续性、payload_hash != 0
    let items = parse_records(bytes, n)?;   // 任一字段非法 ⇒ BadRecordTable
    // 9. payload 链：base(0)=ps；base(i)=align8(prev_base+prev_total)；
    //    base+total <= file_len；max(base+total)==ps+pl
    validate_payload_chain(&items, bytes.len(), ps)?;  // ⇒ BadPayloadLayout
    // 10. index_checksum / 逐集 payload_hash / media_checksum（按 flags 位决定）
    verify_checksums(bytes, &items, flags)?;
    // 11. 首字节 0x7B 的旧 JSON 在入口分流到 read_ohc_manifest，不进本函数
    Ok(OhcContainer { items, payload_start: ps, payload_length: pl })
}
```

**失败码 → HTTP 映射**（路由统一处理，禁止静默成空列表）：

| `OhcError` | HTTP | 触发示例 |
|---|---|---|
| `BadMagic` | 422 `bad magic` | 首字节改 `0x41` |
| `UnsupportedSchema` | 422 `unsupported schema` | `major` 改 2 |
| `UnsupportedMinor` | 422 `unsupported minor` | `minor` 改 1 |
| `BadHeaderSize` | 422 `bad header size` | `header_size` 改 63 |
| `UnknownFlags` | 422 `unknown flags` | flags bit0 清 0 或 bit4 置 1 |
| `BadRecordTable` | 422 `bad record table` | `record_size` 改 79 / 枚举越界 / `payload_hash=0` |
| `BadPayloadLayout` | 422 `bad payload layout` | `base` 破坏 align8 连续性 |
| `TruncatedOrTrailingBytes` | 422 `truncated or trailing bytes` | 截断 1 B 或尾部追加 1 B |
| `ChecksumMismatch` | 422 `checksum mismatch` | `index_checksum` 翻 1 bit |
| `PayloadHashMismatch` | 422 `payload hash mismatch` | 任一 payload 翻 1 bit |
| `MediaChecksumMismatch` | 422 `media checksum mismatch` | `media_checksum` 翻 1 bit |

### 5.3 写入器 `build_ohc_bytes`：编号步骤 + 伪代码

```rust
pub fn build_ohc_bytes(items: &[OhcItem]) -> Result<Vec<u8>, OhcError> {
    // 1. 每个 item 必须带「完整可播媒体容器字节」与 §4.2 技术字段；
    //    playable/seekable/audio_risk 取自后端唯一真源（见 §5.7），不得写死值。
    // 2. 按 episode_index 排序；重编号为 0..N-1（N 上限 1_000_000）。
    // 3. payload_start = 64 + N*80；base(0) = payload_start。
    // 4. 依次写入每集字节：base(i) = align8(base(i-1)+total(i-1))；
    //    中间补 0 使对齐；补零不计入 total。
    // 5. 逐集 payload_hash = xxHash64(seed=0, bytes[base..base+total])。
    // 6. media_checksum = xxHash64(按集序拼接各 payload，不含补零)。
    // 7. 填头：magic / major=3 / minor=0 / header_size=64 /
    //    flags=0x07 / item_count=N / record_size=80 /
    //    payload_start / payload_length / media_checksum / reserved=0。
    // 8. index_checksum = xxHash64(bytes[0..0x38] || bytes[0x40..payload_start])。
    // 9. 自检：parse_ohc_bytes(&out) 必须 Ok，且长度恒等式成立。
    Ok(out)
}
```

### 5.4 插入 / 删除：整文件原子重写

1. 读旧文件 → `parse_ohc_bytes`；若首字节 `0x7B`，先按 §5.5 处理，不许直接改。
2. 在第 `k` 位插入新集（或删除第 `k` 集）→ 重编号 `episode_index`。
3. 调 `build_ohc_bytes` 生成完整新字节——**必须重排全部 80 B 记录与全部 payload**，因为 `payload_start` 随 N 改变；不得只在文件尾追加。
4. 写同目录 `<id>.ohc.tmp` → `flush`/`fsync` → `rename` 覆盖原文件；**文件名即合集 id，插入不改 id**。
5. 成功响应后前端对 `/ohc/meta` 原地重取一次；不新增 SSE 通道。

### 5.5 兼容读与显式升级

- `read_file(id)` 先看首字节：`0x7B` → schema=2 JSON 解析；`0x4F` → §5.2。
- schema=2 只读：返回统一 `items[]`，**不写回、不静默升级**；`file/base/total` 是外部文件坐标，不得当容器内坐标用。
- 升级需用户显式确认「复制媒体字节进 `.ohc`」：读外部文件字节 → 组装 `OhcItem` → `build_ohc_bytes` 生成新 id 的 schema=3 文件 → 旧文件保留。
- id 必须做安全字符校验：`read_ohc_manifest()` 当前直接 `ohc_dir.join(format!("{id}.ohc"))`，未校验 `..`/分隔符；新端点前必须堵住。

### 5.6 投递与消费

| 层 | 动作 | 判据 |
|---|---|---|
| `GET /ohc/meta?id=` | 解析 → 返回 `items[]`，仅 §4.2 技术字段，**不返回** `title/source/note/file` | 字段越界即 FAIL |
| `GET /ohc/segment/:id/:n` | 目标恒为 `.ohc` 自身，按 `[base, base+total)` 调 `serve_local_subrange`；不查外部路径、无 `storage_mode` 分支 | 206 + `Content-Range` + `Accept-Ranges`；越界 416 + `bytes */<total>`；ffmpeg 进程 = 0 |
| 前端播放器 | 每集一个 `<video src>` 指向段端点；`ended` 切下一集；`error` 标记并跳过 | 坏集不卡连播；异 codec 切换 ≈40 ms |
| 信息展示 | 标题/来源用 `season/episode_no/episode_part` 回查资料库；`playable=0` 显示「未探测」而非「可播」 | 不把未知伪装成已知 |

### 5.7 技术字段取数来源（禁止造假）

| 字段 | 唯一真源 | 禁止做法 |
|---|---|---|
| `container_format` / `video_codec` / `video_profile` / `pixel_format` / `bit_depth` / `audio_codec` / `channels` / `sample_rate_hz` / `bitrate_kbps` / `width` / `height` / `duration_ms` | 后端实测探测：`orig-media/src/routes.rs::ffprobe_format`（约 8377）→ `extract_format`；已落盘文件走 `decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md §4.4` 的 `OhcRangeProbe` 读 `[base, base+total)`，不读旧记录值 | 写死 `0` / `None` / 把记录里的旧值当真值 |
| `playable` / `audio_risk` | 实际解出视频 + 音频字节的探测（含音轨维度） | `canPlayType` / 扩展名白名单 / 只看视频 codec |
| `seekable` | 实测是否可随机定位（MP4 faststart / WebM Cues） | 恒写 `true`（非 faststart 4x 会掉到 1.5–2.5） |
| `base` / `total` / `payload_hash` | `build_ohc_bytes` 按实际字节计算 | 手写估算 / 复制旧值 |

> 已知风险：现网 `derive_direct_playable`（`media.rs` 约 4025–4053）只看容器与视频 codec，无音轨维度；AC3/EAC3 跨内核分歧、DTS 静默丢声且不触发 `error`。补齐音轨判据前，`playable` 只能解释为「视频可解」，必须另看 `audio_risk`。

---

## 6. 不可违反清单（铁律）

| # | 铁律 | 依据 |
|---|---|---|
| ① | 写入 payload 的每段必须 `seekable=true`；否则先离线 `-c copy` remux，不得塞未分片整文件 | §3 实测：4x 稳定 3.77–3.83 vs 1.5–2.5 |
| ② | `codec` / `playable` / `audio_risk` 必须逐集实际探测（含音频字节），禁止 `canPlayType` / 扩展名白名单 | §5.7；AC3/EAC3/DTS |
| ③ | schema=3 必须自包含完整可播 payload；「零复制虚拟索引」只允许 schema=2 兼容读 | M12/M13；§1/§2/§4 |
| ④ | `error` 必须兜底 + 跳过，纯 `ended` 链不得作为唯一连播机制 | ERR-CHAIN 实测：media error 4 时 `ended` 不触发 |
| ⑤ | 播放路径 ffmpeg = 0；remux / 转码只能是离线作业 | 播放投递实测定案 |
| ⑥ | 路径解析走 `cache::resolve_item_path` / `Store::download_root()`，禁 `config.download_dir` 直拼 | BUG-420/421/772 |
| ⑦ | 投递坐标恒 `[base, base+total)`，`Content-Range` 以 `total` 为分母；越界 416 | `routes.rs::serve_local_subrange` |
| ⑧ | 写入 `schema=3`（§2–§5）；schema=2 仅兼容读；改布局必须升版本并同步本文，不得原地改语义 | 用户 2026-11-26 字节级定义要求 |

---

## 7. 验收判据（可反向证伪）

### 7.1 逐字节变异夹具（解析器必须返回指定失败码）

| 夹具 | 对合法 schema=3 文件的变异 | 期望失败码 |
|---|---|---|
| F01 | `bytes[0] = 0x41` | `bad magic` |
| F02 | `bytes[8] = 0x02` | `unsupported schema` |
| F03 | `bytes[9] = 0x01` | `unsupported minor` |
| F04 | `header_size` 改为 63 | `bad header size` |
| F05 | flags bit0 清 0（或 bit4 置 1） | `unknown flags` |
| F06 | `record_size` 改为 79 / 任一枚举越界 / `payload_hash` 写 0 | `bad record table` |
| F07 | 某条 `base` 破坏 `align8` 连续性 | `bad payload layout` |
| F08 | 文件截断 1 B / 尾部追加 1 B | `truncated or trailing bytes` |
| F09 | `index_checksum` 翻 1 bit | `checksum mismatch` |
| F10 | payload 区任意 1 bit 翻转（不修 hash） | `payload hash mismatch` |
| F11 | `media_checksum` 翻 1 bit（其余校验保持正确） | `media checksum mismatch` |
| F12 | 2 集文件插入第 3 集 | id 不变、count=3、三条 `base` 全重排、hash 全重算 |
| F13 | 删除全部原始媒体文件 | schema=3 仍可播完 → 否则 FAIL（M12 反向判据） |
| F14 | 扫 schema=3 文件字节与 `/ohc/meta` 响应 | 找不到 `title/source/file/note` 字段；若出现 ⇒ FAIL |
| F15 | H.264/MP4 与 AV1/WebM 各 1 集 | `container_format` 与 payload 一致、codec 保持 `1`/`4`；若强制转 AV1 ⇒ FAIL |

### 7.2 执行方式

- 解析器单测：`cargo test -p orig-media ohc`；每个夹具一项，FAIL 必须 exit 1。
- 端到端脚本：`scripts/verify_ohc_format.py`（待建，S8；建好后命令 `python scripts/verify_ohc_format.py --fixtures`），用 §7.1 的字节夹具驱动真实 daemon `/ohc/meta`。
- 播放验收：`tauri-shell/verify/verify_hevc_direct_capability.cjs` 可作可解性参考；断言 ffmpeg 进程数 = 0、`error` 跳过生效。

### 7.3 端到端判据

| # | 正向判据 | 反向（必须 FAIL） |
|---|---|---|
| V1 | `/ohc/meta` 一次返回整张 `items[]` | 列表缺任一项 |
| V2 | 单集 `duration` 有限且准确、`seek` 误差 0、`ended` 触发 | live 流行为（duration 漂移 / seek 2.883 / ended=false） |
| V3 | 4x 稳定（分片源 3.77–3.83） | 未分片整文件 4x 掉到 1.5–2.5 |
| V4 | 跨集 `ended` 连播，切换 ≈40 ms，无泄漏 | 中间集 `error` 卡死连播 |
| V5 | 播放路径 ffmpeg 进程 = 0 | 出现转码进程 |
| V6 | 删源后仍可播；文件长恒等式成立 | 仍引用外部 `file/base/total` |
| V7 | 不可解集 `playable=false` 显式标记 | AC3/EAC3/DTS 被当作完全可播 |
| V8 | 文件与 meta 均无业务元数据 | 出现外部路径或标题/来源 |

---

## 8. 与决策档 / 其他文档的关系

- 本文是**字节级唯一真源（WHAT / HOW）**；`decisions/ohc-core-ruling-2026-11-09.md` 是核心需求（WHY）；`decisions/playback-delivery-choice-2026-11-09.md` 是 A′ 实测定案；`decisions/ohc-binary-layout-ruling-2026-11-26.md` 是 M10–M13 字节级纠错；`decisions/ohc-development-status-roadmap-2026-11-26.md` 是状态与排期；`specs/feature-ohc.md` 是端到端检索主线。
- 旧 OHC1 二进制容器（`och.rs` 历史实现、旧 `feature-ohc.md`）已作废，仅 `BUG-851` 留作证据，不得当格式真源。
- **旧章节引用映射**：工程化重写前各档引用的 `ohc-format.md §2A` 指 schema=3 逐字节布局，现对应本文 **§2 字节图 + §3 位置说明 + §4 逐位置定义表**；`§2A.3` → `§4.2`，`§2A.5` → `§2.4/§3`。旧 `§2`（schema=2 JSON 字段）→ `§4.5`。引用按此映射理解，字节语义本身未改。
- 快捷插入（尾部追加 / 中间插入 / 重编码替换）的可行性、方案对比与字节提案见 `decisions/ohc-fast-insert-evaluation-2026-11-26.md`。用户 2026-11-26 已裁定「补 + 修 + 一次做完」，但该档 §11 C1–C3 三个具体值（容量 2048、B1/B2、分码率字段）尚未确认；**确认前本文字节表维持现行 `§5.4` 整文件原子重写口径**，不写第二遍。
- 打包设置项、逐集覆盖、插件可选引擎与未安装降级、从打包到播放的界面链路见 `decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md`；设置属作业参数，不写进本文字节表。
- 本文每次改字节语义必须升 schema 并同步 §2–§5；schema=3 落地前修订不另升版本。

## 变更记录

- 2026-11-09 初版：旧 OHC1 二进制容器规格（已作废，见 `BUG-851`）。
- 2026-11-09 重写：依核心裁定与 A′ 定案，改为虚拟索引 + 按集 Range 直投 + 原生 `<video>` + `ended` 连播。
- 2026-11-26 补 §2A：用户指出 JSON 不定义「第一字节放什么」，新增 schema=3 定长二进制布局；schema=2 JSON 降为兼容读。
- 2026-11-26 M12 核心纠错：改为自包含容器，删除字符串表/扩展块/`storage_mode`/外部路径，Range 目标恒为 `.ohc` 自身。
- 2026-11-26 M13 字段补全：记录扩为 80 B，补 `container_format` 与音视频编码/采样/码率字段；明确 payload = 完整可播媒体容器字节。
- 2026-11-26 工程化重写：按用户「先字节图，再位置说明，再逐位置定义表，再执行方案」的要求重排全文；字节语义与枚举值未改，只改组织方式与可执行性；补 `parse_ohc_bytes` / `build_ohc_bytes` 步骤、失败码映射、逐字节变异夹具表；旧 `§2A` 各档引用按 §8 映射表理解，不另立新章节。
- 2026-11-27 主链落地（BUG-1196 / M3）：新增 `orig-media/src/ohc.rs`（流式 xxHash64、解析/写入、F01–F11 夹具）并接入 `routes.rs` 的 create/meta/segment；`scripts/verify_ohc_format.py` 42 项静态+夹具门全绿。字节语义未变，未实现插入/列表/UI。

## 讨论节点台账

> 本文引用 M10–M13；结论以源档为准，本文只回指。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M10` | JSON 示例不构成字节级格式；新增 schema=3 定长二进制布局，schema=2 降为兼容读 | `decisions/ohc-binary-layout-ruling-2026-11-26.md §4`；本文 §2/§4 | 用户 2026-11-26「第一字节放什么，第二字节，3,4,5,6....」 |
| `M11` | `base/total` 必须显式回答「视频在哪、多大」；其 `storage_mode=0` 外部默认模式已被 M12 撤回 | `decisions/ohc-binary-layout-ruling-2026-11-26.md §4`；本文 §3/§4.2 | 用户 2026-11-26「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小」 |
| `M12` | `.ohc` 是自包含多视频容器：payload、多集、技术基础信息同文件；不存标题/来源/备注/路径 | `decisions/ohc-binary-layout-ruling-2026-11-26.md §4`；本文 §1/§2/§6 | 用户 2026-11-26「.ohc 单个文件负责保存视频，多集，基础信息……不存标题、来源等等视频数据外信息」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例；底层 H.264/H.265/AV1 原样保留；记录 80 B，补容器/编码/采样/码率；payload = 完整可播媒体容器字节 | `decisions/ohc-binary-layout-ruling-2026-11-26.md §4`；本文 §4.2/§4.3/§5.7 | 用户 2026-11-26「意思是视频可以直接播放，底层还是 h264,h265,av1 这些……音视频格式存哪里，内容存哪里，多个视频等等」 |
