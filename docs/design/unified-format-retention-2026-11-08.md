---
status: draft
author: AI（依据本机实读取证）
date: 2026-11-08
topic: media-library
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无（方案待拍板；不改产品代码）
superseded-by: —
---

# 统一格式留存 / 可播性归一化 · 实施方案（承接 BUG-847）

> 本档只写**方案与事实**。所有「现状」项都带真实文件路径与行号；所有「拟议」项都是契约、
> 参数、判据，不含伪代码。落地前不修改任何产品代码。

## 0. 裁定依据（用户 2026-11-08 原话 → 结论）

| # | 用户诉求 | 由目的唯一推出的结论（不回抛） |
|---|---|---|
| 1 | 统一格式留存要优化，保证流畅度/清晰度下省空间，不要过度；10 分钟 500M 很吓人 | 省空间的主杠杆是**不生成第二份**，不是把源重压一遍。默认零转码，只对少数不可播条目生产物 |
| 2 | 源作为可清理内容，但**不是即时清理**，后续评估看情况 | 源字节保留，本次不动清理链；源清理是独立阶段、默认关、需评估后才启用 |
| 3 | 转码后视频要和源能对上，防止资料丢失找不到出处、视频被再次下载缓存 | 产物必须**持久化绑定原 item_id + 原 source/ref**；去重判据必须认「有效产物在盘」 |
| 4 | 后台转码要根据媒体库路径标准存放 | 留存产物落 `library_root` 下、按归仓命名、`file_path` 类字段存库根相对路径 |
| 5 | 预转不能浪费空间：720 不能放大 1080、2000k 不能弄成 4000k | **只降不升 cap** 五条 + **收益闸门**（产物不比源小就丢弃产物） |
| 6 | 整理下然后给个方案 | 本档即交付物；施工需单独授权 |

## 1. 事实基线（本机实测，可复现）

### 1.1 「10 分钟 500M」是源文件本身，不是转码产物

真源库 `C:/Users/godcong/AppData/Roaming/com.origadmin.orighub/media/media_library.db`（892 条 / 视频 512）。
按「480–780s 且 350–650MB」精确匹配到的条目：

| item | 时长 | 体积 | 平均码率 | 容器/编码 | 分辨率 |
|---|---|---|---|---|---|
| 2086 为母则淫 EP07 | 590s (9:50) | 516.2 MiB | 7.35 Mbps | mov / hevc | 1920×1080 |
| 1567 神女 pt1 | 520s (8:40) | 531.5 MiB | 8.56 Mbps | mov / hevc | 1280×720 |
| 2187 办公室御姐攻略 3 | 766s | 526.6 MiB | 5.76 Mbps | mov / hevc | 1920×1080 |
| 1971 AI短剧水印处理中心 | 499s | 608.2 MiB | 10.21 Mbps | mov / h264 | 1080×1920 |

- 即「500M/10min ≈ 6.7 Mbps」是**源档本身的高码率**，尤其 1567 是 720p 却 8.56 Mbps（源编码效率低）。
- 现行预烤代理并未放大：19 份代理合计 1951.6 MiB，对应源合计 5851.0 MiB（**33.4%**，中位 88.6 MiB / 最大 215.1 MiB）。
  但它是**源之外的第二份字节**，且 BUG-846 已实测原生可播的 item 1971（H.264/mov）也生成 139.9 MiB 代理且永不消费。
- 全库：有 `file_path` 视频 388 条 / 46.41 GiB；码率 p25=2.13 / p50=3.64 / p75=6.15 / p90=9.77 / max=15.49 Mbps（n=325）；
  格式 `mov/h264` 263、`mov/hevc` 53、`mpegts/h264` 6、`mkv/webm h264` 3。

### 1.2 流畅度与清晰度的实测代价

- BUG-847 格式矩阵：**1x 下所有可播格式丢帧 0、时间轴达成率 1.0**；首帧 HEVC/mov `/raw` 278ms、
  remux 成 MP4 faststart 93ms、现行预烤代理 552ms 且 4x 丢帧 50%、IO 892%（17 次 Range）。
  ⇒ 现行代理是**最差**的一条，且把源 10.18 Mbps 压到 1.80 Mbps（画质降 5.6 倍）。
- MPEG-TS 伪装 `.mp4`（真实 item 488）：`-c copy -movflags +faststart` **0.18s**、帧数 2440→2440 逐帧无损、
  产物更小、79ms 可播；同机 30s 1080p HEVC→H.264 全量重编码 7.64s（**41.6×** 耗时）。
- 全库统一重编码：6.7h 单路 / 2.2h@3 槽；全库 remux：**167s 单路**。

### 1.3 「放大 / 倒挂」的可证伪实测（20s 片段，同一源，本机打包 ffmpeg）

低码率源 item 387（2.02 Mbps / 720×1280 / **60fps**）、高码率源 item 2055（9.89 Mbps / 1920×1080 / 30fps）：

| 参数 | 输出码率 | 体积 | 输出尺寸 | 结论 |
|---|---|---|---|---|
| 现行 `veryfast/crf23/fpsmax30`（低码率源） | 1.54 Mbps | 3.66 MiB | 720×1280 / 30fps | **未倒挂**，但抽掉一半帧（流畅度损失） |
| 现行 `veryfast/crf23/fpsmax30`（高码率源） | 1.75 Mbps | 4.17 MiB | 1920×1080 | 现行参数本身不放大 |
| `medium/crf23`（低 / 高码率源） | 1.76 / 2.18 Mbps | 4.21 / 5.20 MiB | 不变 | **medium 同 CRF 反而更大**，不得宣称「换 preset 省空间」 |
| `crf18`（≈ 格式转换 quality 预设，保留 60fps） | **2.56 Mbps** | 6.10 MiB | 不变 | **比源 2.02 Mbps 高 27%** ⇒ 倒挂真实存在 |
| `crf18 + -maxrate 2M -bufsize 4M` | 2.08 Mbps | 4.96 MiB | 不变 | cap 把倒挂压回源量级 ⇒ cap 是必需保险丝 |
| `scale=-2:1920`（720×1280 上采样） | 2.76 Mbps | 6.58 MiB | **1080×1920** | **体积 +80%**，即用户点名的无效浪费 |
| `scale=-2:'min(720,ih)'` | 0.69 Mbps | 1.65 MiB | 406×720 | 只降不升写法有效 |
| `-c copy` remux | ≈ 源 | 4.72 MiB | 720×1280 / 60fps | 0.14s、零画质损失、帧率不丢 |

## 2. 现状缺陷（代码事实，均为「未找到」或「错误落点」）

| # | 事实 | 位置 |
|---|---|---|
| D1 | **compat proxy 无 DB provenance**：产物只靠文件名 `content_hash` 关联，无 `item_id` 绑定字段；`media_item` 表无 `container/codec/bitrate` 列（来自 `/format` 的 `format_json`） | `orig-media/src/routes.rs:6582-6611`、`media.rs:2396-2434`、`schema.rs:66-81` |
| D2 | **格式转换产物丢出处**：产物注册为 `source=local` + `ref=绝对路径` 的**新条目**，原 TG `source/ref` 不继承 | `orig-media/src/transcode.rs:1011-1037` |
| D3 | **落点不遵循库根标准**：库根 = `<download_root>/.orighub/library`、归仓命名 `<chatSlug>-<chatId>/<messageId>-<titleSlug>.<ext>`、`file_path` 存库根相对路径；而格式转换产物落 `<download_root>/transcode/`（用户可见、hash 名），兼容代理落 `.orighub/proxies/`（刻意不进库） | `store.rs:2883-2903`、`cache.rs:219-264`、`transcode.rs:28-30,509-523` |
| D4 | **去重判据只认源字节**：`cached_path()` = `downloaded` 标志 + 源文件在盘；源被清理后 `clear_item_bytes` 置空 `file_path` + 复位 `downloaded` ⇒ 条目回到「仅入库」，再次入队会重新下载 | `routes.rs:1304-1324,3658-3676,1774-1800`、`cache.rs:481-527` |
| D5 | **放大入口真实存在**：格式转换 `compress` 预设 `scaleHeight:720` 无条件 `-vf scale=-2:720`（<720p 源会被上采样）；`quality` 预设 CRF18 无码率上限。compat proxy 链路本身无 `scale`/`-b:v`/`-maxrate`，但 `-fpsmax 30` 会抽掉 60fps 源的帧 | `transcode.ts:114-153`、`transcode.rs:257-259`、`routes.rs:9644-9676,6540-6571` |
| D6 | **预烤无 codec 闸门**：`set_playback_window` 对窗口内每个 id 无条件 `start_compat_bake` | `routes.rs:8501-8511`（BUG-846 已登记） |

## 3. 方案（执行细节自行定案，不回抛）

### 3.1 三类字节，各自唯一真源（先划清，避免把「留存」和「缓存」混为一谈）

| 类 | 内容 | 落点 | 生命周期 | 是否进库 |
|---|---|---|---|---|
| A 源档 archive | 下载/导入的原始字节 | 现状不动（`.blobs/…` 或库根归仓路径） | **保留**，本次不清理 | 已登记 |
| B 留存产物 playable asset | 归一化后的可播文件（本方案产出） | **`library_root` 下、归仓命名** | 长期资产，受清理链保护 | **是** |
| C 派生代理 proxy | 预烤/实时转码的临时流 | `.orighub/proxies/`（不变） | 20GiB LRU 预算、可再生 | 否 |

### 3.2 三级决策（默认零转码）

> 前置门槛：产品内运行时能力探针（BUG-846 待拍板）—— `canPlayType` + `mediaCapabilities.decodingInfo`，
> 必须在真实 Tauri WebView2 内跑，headless `--disable-gpu` 是已知假阴性。

1. **DIRECT**：运行时可解 且 容器为 mp4/mov/m4v（moov 可前置）⇒ **不生成任何产物**，播放走 `/raw`，
   源档即留存文件。覆盖全库绝大多数（263 条 H.264/mov + 53 条 HEVC/mov，本机实测两者均 supported/smooth/powerEfficient）。
2. **REMUX**：编码可解但容器不被接受（mpegts 伪装 mp4、mkv/webm）⇒
   `ffmpeg -i src -map 0 -c copy -movflags +faststart -f mp4`，**逐帧无损、零画质损失、0.18s/条**。
   全库当前仅 6+3 条，合计约 167s。
3. **TRANSCODE**：运行时判为不可解的编码才重编码 H.264，参数见 §3.3。
   现行预烤链（BUG-844）保留为**少数例外路径**，调度代码不删。

**统一的是「容器可播性」（MP4 faststart），不是编码族。** 不做全库统一 H.264。

### 3.3 只降不升 cap（TRANSCODE 分支的硬约束）

参数一律以**源实测值**为上界，任何一项超过源即判失败并回落：

| 维度 | 规则 | 依据 |
|---|---|---|
| 分辨率 | `-vf scale=-2:'min(TARGET_H,ih)'`，`TARGET_H` 默认 = `ih`（不缩放）；用户显式降档才 < `ih`；**禁止 h > ih** | 上采样实测 +80% 体积 |
| 帧率 | `fps_out = source_fps`（**不抽帧**，保留 60fps）；必须限时用 `-fpsmax min(source_fps, 60)`，绝不超过源 | 现行 `-fpsmax 30` 损失一半帧 |
| 码率 | `cap = min(source_bitrate, BASELINE[height_band])`；`-crf 22 -maxrate cap -bufsize 2*cap`。BASELINE：≥1080p ≤5M、720p ≤3M、≤480p ≤1.5M | CRF18 实测倒挂 27%，cap 压回源量级 |
| 音频 | 可 `copy` 则 copy；否则 `-b:a min(128k, source_audio_bitrate)` | 现写死 160k |
| 容器 | MP4 + `+faststart`（moov 前置） | 首帧 278ms → 93ms |
| preset | 后台离线用 `medium`；**不得宣称它更省空间**（实测同 CRF 更大），省空间靠 cap 与收益闸门 | §1.3 |
| **收益闸门** | 产物 `size >= 源 size × 0.9` ⇒ 判「无收益」，删产物、回落 DIRECT/REMUX，并把原因写入 provenance | 直接封死「无效但浪费」 |

关键：**实时流用 `veryfast` 抢首帧、后台留存用 `medium` 保画质**，两条链路参数分离，
不再让同一套 `COMPAT_ENCODE_PROFILE`（`routes.rs:6561`）同时服务两种目的。

### 3.4 路径标准

- `library_root` 由 `store.library_root()` 派生（`<download_root>/.orighub/library`），**不得另造根目录**。
- 产物与源同目录同 stem，后缀 `.play.mp4`（不覆盖源）；例：
  `library/chat--1003969766003/3373-media.play.mp4`。
- 新增 `media_item.playable_path` 列，存**库根相对路径**（与 `file_path` 同一解析规则 `cache.rs:98-104`）。
- 在途 `.part` 落 `.orighub/proxies/`（工作区，不进库）；成功原子 rename 到库根。
- 格式转换插件的 `<download_root>/transcode/` 目录**收编**：新产品不再向它写留存产物；
  存量 129MiB 内容按 provenance 回填后由用户决定是否迁移（不在本次自动搬运）。
- `purge_item` 已跳过库根内字节（`cache.rs:633-644`）⇒ 留存产物天然受保护；
  代理仍由 `enforce_proxy_budget`（`routes.rs:10193-10222`）LRU 淘汰。

### 3.5 provenance（对得上、找得到出处、不再重下）

新增持久化表 `media_playable_asset`（与 `transcode_job` 分离：后者是格式转换任务队列，语义不同）：

| 字段 | 作用 |
|---|---|
| `item_id` (NOT NULL, FK) | **唯一绑定到原条目**；标题/剧集/集号/跳过区间/标签全部只通过它引用，**绝不复制** |
| `source`, `ref_key` | 原始出处（TG channel/message 等），即使源字节被清理也能追溯 |
| `source_content_hash` | 源内容身份，用于「源变了要重做」判定 |
| `asset_path` | 库根相对路径 |
| `asset_size/duration/width/height/fps/codec/container` | 产物自检与 UI 展示，不靠猜 |
| `profile_fingerprint` | 编码参数指纹；参数策略变了 ⇒ 旧产物标 `superseded`，不误用 |
| `status` | `pending / baking / ready / failed / superseded` |
| `created_at`, `verified_at` | 验牙与「残留=0」对账 |

**去重判据改造（D4）**：`cached_path()` / `enqueue_cache_task_core` 的「已缓存」从
「源字节在盘」改为「源字节在盘 **OR** `media_playable_asset` 存在 `ready` 且 `verified_at` 有效」。
命中即不再向 TG 回补、不再二次下载。

### 3.6 后台调度与状态机

- 触发点：**下载完成 / 入库时**（不是播放时才烤），避免首播冷转码。
- 队列独立低优先级槽，**只在空闲时跑**，绝不抢前台播放槽（BUG-844「播放中预留 1 槽」裁定不变）。
- 幂等键 `(item_id, profile_fingerprint)`；命中 `ready` 早退；`failed` 留原因不无限重试。
- 原子性：`.part` → 库根 rename 成功后才写 `ready`；失败删 `.part`、status=`failed`。
- `DIRECT` 分支写一条 `status=direct` 的 provenance 记录（**零字节产出**），让「为什么没有产物」可查。

### 3.7 源清理（用户裁定：不即时）

- 本次**不改** `clear_item` / `purge_item` / `reset_tg_flag` 的删除行为，源字节一律保留。
- 「源可清理」作为**阶段 4 独立开关，默认关**；启用前评估三项：
  ① `ready` 产物覆盖率与 `verified_at` 完整性；② provenance 里 `source/ref_key` 无空值；
  ③ 剧集-条目映射、跳过区间、导出兼容 orig-studio-ee 上传链与 `bytesPresence` 全部对账通过。
- 该项由 BUG-847 阶段 4 承接，不另开空头编号。

## 4. 对用户「10 分钟 500M」的直接回答

以 item 2086（590s / 516.2 MiB / 7.35 Mbps / HEVC·mov·1080p）为例：

| 链路 | 最终占用 | 画质 | CPU |
|---|---|---|---|
| 现状（源 + 预烤代理 137 MiB） | **653 MiB**（两份） | 代理 1.80 Mbps，画质降 5.6× | 每集约 138s 软烤 |
| 方案 DIRECT（本机 WebView2 可解 HEVC） | **516 MiB（仅一份，零新增）** | 源画质、60fps 不丢 | 0 |
| 方案 REMUX（若容器不可播） | ≈516 MiB（一份，TS 开销消失略小） | 逐帧无损 | 0.18s |
| 方案 TRANSCODE（仅运行时判不可解时） | ≤ 0.9×源，cap ≤5M ⇒ 约 300 MiB + 源 | 接近源 | 后台离线，不占播放槽 |

⇒ 「很吓人」的根因是**源档本身 + 无谓的第二份代理**，不是缺一套更狠的压缩。
方案把「第二份」压到近乎为零；源档体积在用户批准清理前保持不变。

## 5. 分阶段落地与验收门槛

| 阶段 | 内容 | 前置 |
|---|---|---|
| 0 | 产品内运行时能力探针（真实 WebView2），确认 DIRECT 覆盖率 | BUG-846 拍板 |
| 1 | 新入库条目走三级决策 + 只降不升 cap + 收益闸门 | 阶段 0 |
| 2 | `media_playable_asset` 表 + 去重判据改造 + 库根路径标准 | 阶段 1 |
| 3 | 存量迁移：只处理不可播少数（6+3 条 remux），**默认不批量重编码** | 阶段 2 |
| 4 | 源清理评估（默认关，不即时） | §3.7 三项评估 |

验收硬判据（每条都要能反向变异判红，禁止恒绿）：

1. 产物 `height ≤ 源 height`、`fps ≤ 源 fps`、`bitrate ≤ min(源, BASELINE)`；
   装回无 cap 实现必红（CRF18 倒挂 27% 是现成反例）。
2. 产物尺寸 `< 0.9 × 源尺寸`，否则不得落盘；`scale=-2:1920` 变异必须被拒。
3. 产物路径在 `library_root` 内、`playable_path` 为相对路径；写到 `transcode/` 或 `.orighub/proxies/` 必红。
4. 每条 `ready` 产物都有非空 `item_id + source + ref_key`；`item_id` 为空必红。
5. **删源后不重下**：清源字节 → 再次入队 → 断言零 `cache_task` 新增、零 TG 回补、播放仍命中产物。
6. `DIRECT` 条目零产物字节；原生可播的 item 1971 不再生成 139.9 MiB 代理。
7. 跳过区间 seek 变换、连播、倍速、雪碧图回归全绿；`/raw` 首帧/seek/1x/2x/4x 不劣于 BUG-847 矩阵。
8. 「残留 = 0」：临时 `.part`、孤儿代理、`superseded` 产物全部清理干净。

## 6. 待拍板项（唯一，三段式）

- **因果**：本机 headful Edge 已实测 HEVC/H.264 可硬解、1x/2x/4x 零丢帧，但真实 Tauri WebView2 的
  `decodingInfo` 尚未在产品内验过（BUG-846 仍 open）。不验这一项，§3.2 的 DIRECT 分支不能定案，
  「绝大多数条目零转码 → 第二份字节近乎为零」这个省空间结论就没有依据，方案会退回到全库重编码（2.2h CPU、画质降 5.6×、双份 46GiB）。
- **处置**：批准「阶段 0 产品内只读运行时能力探针」+「按 §5 阶段 1→3 施工」。
  做法：在真实 WebView2 内跑 `canPlayType` + `mediaCapabilities.decodingInfo`，把结果作为选源与三级决策的唯一真源；
  探针只读、不改库、不生成产物、不起停服务；随后按阶段落地，源清理（阶段 4）保持默认关。
  不批准则维持现状（源 + 预烤代理两份），不改任何产品代码。
- **请求**：请拍板「批准阶段 0 探针并授权按 §5 阶段 1→3 施工」或「仅批准探针、方案暂不施工」。

## 7. 影响面（落地时必查）

`content_hash` / `file_path` / `absolute_path`、库根派生与存量迁移、剧集-条目映射、
`media_episode_source`、`bytesPresence` 与缓存清理链、导出兼容 orig-studio-ee 上传链、
播放选源（`isBrowserNativePlayable` → 运行时探针）、`playback-window` 预烤闸门（D6）、
`transcode_job` 与格式转换插件（产物收编）、MANIFEST/S2 验收脚本（新增 verify 必须登记）。
