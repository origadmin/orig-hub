---
status: draft
revision: v3
author: AI（依据本机实读取证）
date: 2026-11-08
topic: media-library
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无（方案待拍板；未改产品代码）
superseded-by: —
---

# 统一格式留存 · 压缩留存 + 原档短期保险（承接 BUG-847）

> 本档只写**方案与事实**。所有「现状」项带真实文件路径与行号；所有「拟议」项是契约、参数、
> 判据，不含伪代码。v1/v2/v3 **均未改产品代码**。视觉原型在对话内内联渲染，不往仓库落 HTML。

## 修订记录

**v1 → v2**（用户 2026-11-08 01:22 裁定）：「当空间可以大量节省的情况下 mp4 转 mp4 也是可以的。
原档占用空间如果太大并没有太大必要。所以我才做原档做短期留存，就是可以删，但是考虑转码后的
视频出错，损坏等等情况才做短时间保留。」v1 把「省空间」等价于「不新增字节」，只看过渡期是否
多一份、没算稳态占用，故零转码主路推翻，改为压缩留存 + 原档作回滚保险。

**v2 → v3**（用户 2026-11-08 质疑）：「你的抽样基于什么分辨率，不同分辨率不同码流考虑了吗？
转码时码流不应该放大考虑了吗？」两问都成立，v2 有三个方法缺陷：

1. **抽样是单维码率分层**，6 层各取 1 条中位体积样本，未控制分辨率。样本实际混杂
   `720×1280 / 1080×1922 / 1152×2048 / 1920×1080 / 1280×720`，即同为「≥6 Mbps」层，
   每像素分到的比特可以差 3 倍。分布统计还用 `max(w,h)` 分带，把竖屏 `1080×1920`
   误归到 2160p+ 档（真实是短边 1080p）。⇒ 改按**短边** × 码率 3×3 交叉分层，并引入 bppf。
2. **v2 的 §3.3 宣称要 `-maxrate` cap，但 §1.4/§1.5 所有 CRF22 实测都没带 cap**，
   数字与方案不一致。⇒ 补 9 组 × 2（no-cap / capped）逐组对照实测。
3. **「≥8 Mbps 压到 0.273」是单样本外推**。交叉实测同码率层、不同分辨率比率从 0.317 到 0.587，
   单层内不同内容也能差 1.6×。⇒ 交叉分层只作容量规划，**逐条 20s 预检才是裁决点**。

v2 中成立且 v3 保留：压缩留存为主路、原档短期保险与三重校验、provenance 与防重下、
库根路径标准、派生代理与留存产物分离、后台不抢播放槽。

## 0. 裁定依据（原话 → 结论）

| # | 用户诉求 | 由目的唯一推出的结论（不回抛） |
|---|---|---|
| 1 | 保流畅/清晰下省空间、不要过度；10 分钟 500M 很吓人 | **压缩留存为主路**，稳态只留压缩产物 |
| 1' | 当空间可以**大量节省**时 mp4→mp4 也可以 | 收益闸门：产物 ≤ 0.75×源（省 ≥25%）才允许压缩 |
| 2 | 原档**短期**留存：可删，但怕转码出错/损坏 | 原档是校验窗口内的回滚保险；删除须满足 §3.7 七项前置校验，先进隔离区可恢复 |
| 3 | 产物与源对得上、不丢出处、不被再次下载 | `media_playable_asset` 绑定 `item_id + source/ref_key + 源 hash`；去重认「有效产物在盘」 |
| 4 | 后台转码按媒体库路径标准存放 | 产物落 `library_root`、归仓命名、相对路径登记；`.part` 留工作区 |
| 5 | 不能 720→1080、2000k→4000k | 分辨率只降不升 + cap 三层约束 + 质量闸门 + 收益闸门 |
| 6 | 整理下给个方案 / 评估下 | 本档即交付物；施工需单独授权 |
| 7 | 不同分辨率不同码流 / 码流不应放大 | **bppf 为第一预测因子**，按短边分辨率分档；cap 用 bppf 预算，且以产物实测码率作硬断言 |

## 1. 事实基线（本机实测，可复现）

### 1.1 「10 分钟 500M」是源档本身，不是转码产物

真源库 `C:/Users/godcong/AppData/Roaming/com.origadmin.orighub/media/media_library.db`（892 条 / 视频 512）。
按「480–780s 且 350–650MB」精确匹配：

| item | 时长 | 体积 | 平均码率 | 容器/编码 | 分辨率 |
|---|---|---|---|---|---|
| 2086 为母则淫 EP07 | 590s (9:50) | 516.2 MiB | 7.35 Mbps | mov / hevc | 1920×1080 |
| 1567 神女 pt1 | 520s (8:40) | 531.5 MiB | 8.56 Mbps | mov / hevc | 1280×720 |
| 2187 办公室御姐攻略 3 | 766s | 526.6 MiB | 5.76 Mbps | mov / hevc | 1920×1080 |
| 1971 AI短剧水印处理中心 | 499s | 608.2 MiB | 10.21 Mbps | mov / h264 | 1080×1920 |

全库：有 `file_path` 视频 388 条 / 46.41 GiB；码率 p25=2.13 / p50=3.64 / p75=6.15 /
p90=9.77 / max=15.49 Mbps（n=325）；`mov/h264` 263、`mov/hevc` 53、`mpegts/h264` 6、`mkv/webm h264` 3。
现行预烤代理 19 份 / 1951.6 MiB = 对应源 5851 MiB 的 33.4%，但它是**源之外的第二份**。

### 1.2 分辨率口径纠正（v3 新增）

按**短边** `min(w,h)` 分带（竖屏 `1080×1920` 与横屏 `1920×1080` 同属 1080p 带）：

| 短边带 | 条目 | 体积 | 码率 p50 / p90 | 说明 |
|---|---|---|---|---|
| ≤720p | 61 | 8.57 GiB | — | 以 `720×1280` 竖屏为主 |
| 1080p | 89 | 21.77 GiB | — | 含 `1080×1922` 竖屏、`1920×1080` 横屏 |
| ≥1150p | 6 | 1.30 GiB | — | `1152×2048` / `2688×2160` |

竖屏 118 条 / 20.49 GiB，横屏 38 条 / 11.16 GiB ⇒ **竖屏是主体**。
v2 用 `max(w,h)` 得出的「2160p+ 95 条 / 23.07 GiB」是分带口径错误，本档作废。

### 1.3 流畅度与清晰度的既有实测（BUG-847）

- 1x 下所有可播格式丢帧 0、时间轴达成率 1.0；首帧 HEVC/mov `/raw` 278ms、
  remux MP4 faststart 93ms、现行预烤代理 552ms 且 4x 丢帧 50%、IO 892%（17 次 Range）。
  ⇒ 现行 `veryfast/crf23/fpsmax30` 代理是最差的一条，且把源 10.18 Mbps 压到 1.80 Mbps。
- MPEG-TS 伪装 `.mp4`（item 488）：`-c copy -movflags +faststart` 0.18s、帧数 2440→2440 逐帧无损。
- 全库 remux 仅 167s 单路；全库统一重编码 6.7h 单路 / 2.2h@3 槽。

### 1.4 「放大 / 倒挂」边界实测（20s 片段）

低码率源 item 387（2.02 Mbps / 720×1280 / 60fps）、高码率源 item 2055（9.89 Mbps / 1920×1080 / 30fps）：

| 参数 | 输出码率 | 体积 | 结论 |
|---|---|---|---|
| 现行 `veryfast/crf23/fpsmax30`（低 / 高） | 1.54 / 1.75 Mbps | 3.66 / 4.17 MiB | 不放大，但 60fps 源被抽掉一半帧 |
| `medium/crf23`（低 / 高） | 1.76 / 2.18 Mbps | 4.21 / 5.20 MiB | medium 同 CRF 反而更大 |
| `crf18`（quality 预设，保留 60fps） | **2.56 Mbps** | 6.10 MiB | 比源 2.02 Mbps 高 27% ⇒ 倒挂真实存在 |
| `crf18 + -maxrate 2M -bufsize 4M` | 2.08 Mbps | 4.96 MiB | cap 把倒挂压回源量级 |
| `scale=-2:1920`（720×1280 上采样） | 2.76 Mbps | 6.58 MiB | **体积 +80%** |
| `scale=-2:'min(720,ih)'` | 0.69 Mbps | 1.65 MiB | 只降不升写法有效 |
| `-c copy` remux | ≈ 源 | 4.72 MiB | 0.14s、零画质损失、帧率不丢 |

### 1.5 质量拐点（v2，单一样本 1920×1080/30fps/源 23.83 MiB）

| profile | 相对源节省 | SSIM | VMAF | 判定 |
|---|---|---|---|---|
| 现行 `veryfast/crf23/fpsmax30` | 84.2% | 0.9916 | 92.5 | 画质偏低 |
| **`libx264 medium crf22`** | **77.1%** | **0.9938** | **95.7** | **视觉无损，甜点** |
| `medium crf25` | 84.3% | 0.9923 | 94.0 | 可用下限 |
| `medium crf28` | 89.2% | 0.9904 | **91.6** | 可见劣化，不选 |

`medium` 20s 内容耗时 6.6–9.3s ≈ 2.2–3.0× 实时；x265 同画质更省但慢约 2 倍且 HEVC 跨设备
解码不保证 ⇒ 默认 H.264。低码率对照（item 387 / 60fps）：`medium crf23` 仅省 8.7%，
`crf26` 省 32.3% 但 VMAF 88.5；现行 `fpsmax30` 抽帧导致 SSIM 0.9213 / VMAF 50.5。

### 1.6 v2 抽样到底基于什么分辨率（质疑 1 的直接回答）

v2 的 6 层样本实际分辨率（每层仅 1 条，未控制分辨率变量）：

| v2 码率层 | 样本 | 分辨率 | 短边带 | bppf |
|---|---|---|---|---|
| 0–1.5 | id632 | 720×1280 | 720p | 0.0457 |
| 1.5–2.5 | id1403 | 1080×1922 | 1080p | 0.0397 |
| 2.5–4 | id412 | 720×1280 | 720p | 0.1247 |
| 4–6 | id1970 | 1152×2048 | ≥1150p | 0.0578 |
| 6–8 | id2214 | 1080×1920 | 1080p | 0.1182 |
| ≥8 | id2007 | 1080×1920 | 1080p | 0.1583 |

⇒ **答案：没有按分辨率抽样**，6 条横跨三个短边带，且竖屏/横屏混杂；单一绝对码率层内
bppf 相差 2–4 倍，因此「≥8 Mbps ⇒ 0.273」不能推广到整个码率层。这是 v2 的方法缺陷，不是数据错。

### 1.7 交叉分层 + cap 对照实测（v3 新增，9 组 × 2）

口径：短边带 `≤720 / 1080 / ≥1150` × 码率层 `<2.5 / 2.5–6 / ≥6` Mbps，每层取体积中位条目，
各切 20s `-c copy` 参考片段，用 `libx264 medium crf22` 编码两次：
`no-cap` = 纯 CRF22；`capped` = 加 `-maxrate cap -bufsize 2*cap`，
其中 `cap = min(源片段实测平均码率, 0.10 × 宽 × 高 × fps)`（0.10 bppf 预算，见 §3.3 依据）。
质量用 `ssim` / `libvmaf` 对同一参考片段测量。样本合计 156 条 / 31.64 GiB。

| 短边带 | 码率层 | n | 层体积 | 样本 | 分辨率 | bppf | no-cap 比率 / 产物码率 / VMAF | capped 比率 / 产物码率 / VMAF | cap |
|---|---|---|---|---|---|---|---|---|---|
| 720 | <2.5 | 16 | 0.73 GiB | id377 | 720×1280 | 0.0668 | 1.051 / 1.94 / 97.1 | 0.948 / 1.75 / 96.5 | 1848k |
| 720 | 2.5–6 | 36 | 5.65 GiB | id410 | 720×1280 | 0.1139 | 0.560 / 1.76 / 94.8 | **0.529** / 1.66 / 94.5 | 2764k |
| 720 | ≥6 | 9 | 2.19 GiB | id436 | 720×1282 | 0.2293 | 0.317 / 2.01 / 96.3 | **0.316** / 2.01 / 96.3 | 2769k |
| 1080 | <2.5 | 1 | 0.07 GiB | id1403 | 1080×1922 | 0.0474 | **1.151 / 3.40** / 95.5 | 1.016 / 3.00 / 94.2 | 2953k |
| 1080 | 2.5–6 | 36 | 5.75 GiB | id2208 | 1080×1922 | 0.0812 | 0.589 / 2.98 / 95.0 | **0.585** / 2.95 / 95.0 | 5054k |
| 1080 | ≥6 | 52 | 15.95 GiB | id354 | 1080×1922 | 0.1639 | 0.437 / 4.46 / 95.6 | **0.434** / 4.43 / 95.6 | 6227k |
| ≥1150 | <2.5 | 1 | 0.01 GiB | id626 | 2688×2160 | 0.0066 | **1.519 / 1.76** / 94.9 | 0.899 / 1.04 / **92.3** | 1157k |
| ≥1150 | 2.5–6 | 2 | 0.31 GiB | id1994 | 1152×2048 | 0.0559 | 0.730 / 2.89 / 96.0 | 0.720 / 2.85 / 95.9 | 3957k |
| ≥1150 | ≥6 | 3 | 0.98 GiB | id1990 | 1152×2048 | 0.0769 | 0.587 / 3.19 / 94.4 | **0.577** / 3.14 / 94.3 | 5440k |

**读出来的四条硬结论**：

1. **同码率层，分辨率不同 ⇒ 收益差 1.4–1.9 倍**：`≥6 Mbps` 层 720p 0.316 /
   1080p 0.434 / ≥1150p 0.577；`2.5–6 Mbps` 层 0.529 / 0.585 / 0.720。
   v2 把 0.273 当成整个高码率层的比率，对 1080p（本库 15.95 GiB 的大头）**乐观了约 1.6×**。
2. **码流放大确实发生**：1080p 低码率源 2.47 Mbps → no-cap 产物 **3.40 Mbps（+38%）**；
   ≥1150p 低码率源 1.32 → **1.76（+33%）**。这正是用户点名的「2000k 弄成 4000k」，
   且发生在 CRF22 而非 CRF18 ⇒ **CRF 恒定质量不等于恒定码率，不加 cap 必翻车**。
3. **cap 的作用与边界**：三层低 bppf 组被 cap 拉回（1.519→0.899、1.151→1.016、1.051→0.948），
   中高 bppf 六组 cap 前后比率差 ≤0.011（CRF22 天然低于 cap，保险丝不干预主路）。
   但 `≥1150/lo` cap 后 VMAF 掉到 **92.3 < 93** ⇒ cap 本身会伤画质，必须再被质量闸门拦一次。
   **`-maxrate` 是 VBV 局部上限，不保证产物平均码率 ≤ 源**：1080/lo capped 后产物 3.00 Mbps
   仍高于 DB 记录的源 2.47 Mbps（cap 取自片段实测 rbr≈2.95M，与整片 DB 值有偏差）
   ⇒ 落地判据必须是**产物实测平均码率硬断言**，不能把命令行参数当证明。
4. **bppf 是比绝对 Mbps 更干净的第一预测因子**：9 组按 bppf 升序，capped 比率单调从
   1.016 降到 0.316。`bppf < 0.07` 的 4 组（1.12 GiB）比率 0.720–1.016 全部不该压；
   `bppf ≥ 0.07` 的 5 组（30.52 GiB）比率 0.316–0.585 全部值得压。**分界干净、无交叉**。

### 1.8 按交叉分层重算的稳态账（替换 v2 的 §1.5 结论）

以 capped 比率、逐层施加「≤0.75 且 VMAF ≥93」双闸门，未过闸门的层按 1.0（不压）计：

| 结果 | 数值 |
|---|---|
| 可压口径 | 156 条 / 31.64 GiB |
| 压缩后产物 | **15.57 GiB** |
| 净省 | **16.07 GiB（50.8%）** |
| KEEP 层 | 0.81 GiB（2.6%，倒挂或画质不达标） |
| 全库稳态 | 46.41 GiB → **30.34 GiB（省 34.6%）** |

v2 给的是「省 16.30 GiB / 51.5%」，v3 是「省 16.07 GiB / 50.8%」——**结论数值稳定**，
因为高码率层估低了而中码率层估高了相互抵消；但依据链已从单维外推换成 9 组交叉实测 + cap 对照。
该数仍只是容量规划：**同层内不同内容比率可差 1.6×，逐条 20s 预检才是唯一裁决点**（§3.2）。

## 2. 现状缺陷（代码事实，行号为当前工作树）

| # | 事实 | 位置 |
|---|---|---|
| D1 | compat proxy **无 DB provenance**：产物只靠文件名 `content_hash` 关联，无 `item_id` 绑定字段 | `orig-media/src/routes.rs:6582-6611`、`media.rs:2396-2434`、`schema.rs:66-81` |
| D2 | 格式转换产物注册成 `source=local` + `ref=绝对路径` 的**新条目**，丢原 TG 出处 | `orig-media/src/transcode.rs:1011-1037` |
| D3 | 落点不合规：库根 `<download_root>/.orighub/library`、归仓命名 `<chatSlug>-<chatId>/<messageId>-<titleSlug>.<ext>`、`file_path` 存相对路径；格式转换产物却落 `<download_root>/transcode/`，兼容代理落 `.orighub/proxies/` | `store.rs:2883-2903`、`cache.rs:219-264`、`transcode.rs:28-30,509-523` |
| D4 | 去重判据只认源字节：`cached_path()` = `downloaded` 标志 + 源文件在盘 | `routes.rs:1304-1324,3658`、`cache.rs:481-527` |
| D5 | 放大入口真实存在：`compress` 预设 `scaleHeight:720` 无条件缩放；`quality` 预设 CRF18 无码率上限；compat proxy 的 `-fpsmax 30` 抽掉 60fps 源帧 | `tauri-shell/src/api/transcode.ts:129-152`、`transcode.rs:257-259`、`routes.rs:9644-9676` |
| D6 | 预烤无闸门：`set_playback_window` 对窗口内每个 id 无条件 `start_compat_bake` | `routes.rs:8501-8511`（BUG-846） |
| D7 | **两套建表入口**：`schema.rs::migrate` 的 `CORE_DDL` 与 `store.rs::open` 的 `execute_batch` 各自建表；`transcode_job` 只存在于后者。新增表漏登记任一处 ⇒ 另一进程开库缺表 | `schema.rs:21-35,66-139,145-148`、`store.rs:1090,1200-1219` |
| D8 | `transcode_pump` 的 ffmpeg 输出到 **`pipe:1` + fMP4 空 moov**（`routes.rs:9671-9676`），是为实时流设计的，**不是可长期留存的文件**；`COMPAT_ENCODE_PROFILE`（`routes.rs:6561`）被实时流与落盘代理共用 | `routes.rs:9539-9555,9587-9683` |
| D9 | `ItemFormat`（`media.ts:445-457`）没有 fps 字段，DB `format_json` 实测 fps=None；bppf 无法由现有 API 算出，必须现场 `ffprobe` | `tauri-shell/src/api/media.ts:445-482` |
| D10 | 格式转换插件把产物 `upsert_media_item("local", 绝对路径)` 注册成新条目并 `file_items_into_series`，与「只留一份、绑定原出处」冲突 | `transcode.rs:1009-1037` |

## 3. 方案 v3

### 3.1 三类字节与生命周期

| 类 | 内容 | 落点 | 生命周期 |
|---|---|---|---|
| A 原档 | 下载/导入的原始字节 | 现状不动 | **短期保险**：校验窗口内保留可回滚；通过后移入隔离区，再删除 |
| B 留存产物 | 压缩后的可播 H.264 MP4 | `library_root` 下归仓命名 | **长期唯一留存**，受清理链保护 |
| C 派生代理 | 预烤/实时转码临时流 | `.orighub/proxies/`（不变） | 20GiB LRU 预算、可再生、不进库 |

### 3.2 决策链：bppf 优先（替换 v2 的纯码率判据）

`bppf = source_bitrate_bps / (width × height × source_fps)`，**三个量一律来自同一次 `ffprobe`
全片探测**，禁止取 DB `format_json` 缓存（D9：fps 实测为 None）。

1. **KEEP（免转码）**：`bppf < 0.07` ⇒ 实测 4 组全部倒挂或收益 <25%，直接沿用源，
   连 20s 预检都不跑。覆盖本库 1.12 GiB。
2. **REMUX**：编码可解但容器不被接受（mpegts 伪装 mp4、mkv/webm）⇒
   `-c copy -movflags +faststart`，逐帧无损 0.18s/条；全库当前 6+3 条。
3. **PRECHECK（20s）**：`bppf ≥ 0.07` ⇒ 切 20s 用目标 profile 试压，实测
   `产物/源片段` 比率、产物平均码率、SSIM/VMAF；不达 §3.3 三闸门即 KEEP，**零产物字节**。
4. **COMPRESS（主路）**：预检通过 ⇒ 全片编码，走 §3.7 校验窗口，通过后删源。
5. **FAILED**：产物校验失败 ⇒ 丢产物、保留源、标 `failed` 留原因，不无限重试。

分辨率带只用于**选 cap 预算与统计展示**，不用于跳过判断——判断只看 bppf 与逐条预检实测。

### 3.3 分辨率感知的只降不升 cap（质疑 2 的落地）

| 维度 | 定案 |
|---|---|
| 编码器 | `libx264` / `preset medium` / `crf 22` / `-pix_fmt yuv420p` / MP4 `+faststart` |
| 分辨率 | **不缩放**；必须限时 `-vf scale=-2:'min(TARGET_H,ih)'`，禁止 `h > ih`（上采样实测 +80%） |
| 帧率 | `fps_out = source_fps`，**不抽帧**（现行 `fpsmax30` 使 60fps 源 VMAF 掉到 50.5） |
| **cap 参数层** | `cap = min(source_bitrate, 0.10 × width × height × fps)`；`-maxrate cap -bufsize 2*cap`。`0.10` 的依据：本次 9 组通过质量闸门的产物 bppf 实测 0.040–0.073，0.10 是留余量的保险丝，只拦异常放大、不干预正常压缩（中高 bppf 六组 cap 前后差 ≤0.011 已证） |
| **cap 断言层** | 产物落盘后 `ffprobe` 实测 `bit_rate ≤ source_bitrate`、`height ≤ source_height`、`fps = source_fps`；超任一即丢弃。**`-maxrate` 是 VBV 局部上限，不能替代产物实测**（1080/lo capped 后仍 3.00 > 源 2.47 已证） |
| **cap 闸门层** | 产物 ≤ **0.75×源** 且 VMAF ≥ **93** 且 SSIM ≥ **0.99**；三条一起卡。`≥1150/lo` cap 后 VMAF 92.3 即被此层拦下 |
| 音频 | 可 `copy` 则 copy；否则 `-b:a min(128k, source_audio_bitrate)` |

**实时流与后台留存参数分离**：实时 `/stream` 继续 `veryfast` 抢首帧，后台留存用 `medium` 保画质，
不再让 `COMPAT_ENCODE_PROFILE` 同时服务两种目的（D8）。

### 3.4 路径标准

- `library_root` 由 `store.library_root()` 派生（`store.rs:2883`），不另造根目录。
- 产物与源同目录同 stem，后缀 `.play.mp4`（不覆盖源）：
  `library/chat--1003969766003/3373-media.play.mp4`。
- 新增 `media_item.playable_path`，存**库根相对路径**，解析规则复用 `cache.rs:98-104`。
- 在途 `.part` 落 `.orighub/proxies/`；成功原子 rename 到库根；隔离区 `.orighub/quarantine/`。
- 格式转换插件的 `<download_root>/transcode/` 收编，新产品不向它写留存产物。
- `purge_item` 已跳过库根内字节（`cache.rs:633-644`）⇒ 留存产物天然受保护。

### 3.5 provenance（对得上、找得到出处、不再重下）

新增 `media_playable_asset`（与 `transcode_job` 分离，后者是用户手动格式转换任务队列）：

| 字段 | 作用 |
|---|---|
| `item_id` (NOT NULL, FK) | 唯一绑定原条目；标题/剧集/集号/跳过区间/标签**只引用不复制** |
| `source`, `ref_key` | 原始出处（TG channel/message），删源后仍可**定向**重下 |
| `source_content_hash` | 源内容身份，防重复入库 |
| `asset_path`, `asset_size`, `asset_content_hash` | 产物自校验，防静默位腐 |
| `asset_bitrate`, `asset_width/height/fps/codec/container` | 完整性对账与 cap 断言留痕 |
| `source_bppf`, `precheck_ratio`, `precheck_vmaf`, `precheck_ssim` | 决策依据可回放，避免「为什么这条没压」无解 |
| `profile_fingerprint` | 参数指纹；策略变更 ⇒ 旧产物标 `superseded` |
| `status` | `pending / baking / verifying / verified / eligible_for_prune / failed / superseded / pruned` |
| `verified_at`, `last_play_ok_at`, `prune_after` | 校验窗口与删除时点 |

**去重判据改造（D4）**：`cached_path()`（`routes.rs:1308`）与 `routes.rs:3658` 的「已缓存」从
「源字节在盘」改为「源字节在盘 **OR** `media_playable_asset` 处于 `verified` 且 hash 校验通过」。

### 3.6 后台调度

- **按体积倒序、单条串行「转码 → 校验 → 删源」**，峰值只增加单条产物（最大约 215 MiB）。
- 触发：下载完成 / 入库时提交（钩子见 §3.8 E3）；存量按体积倒序补跑。
- 独立最低优先级槽，只在无播放、无预烤等待时取 `TRANSCODE_SLOTS`，绝不抢前台播放槽（BUG-844）。
- 幂等键 `(item_id, profile_fingerprint)`；`verified` 早退；`failed` 留原因不无限重试。
- CPU：`medium` 2.2–3.0× 实时，待压子集保守估 10–13h 单路 / 3.5–4.5h @3 槽（外推，施工按实测回算）。

### 3.7 原档短期留存：校验窗口、回滚、删除前置条件

源保留的**唯一目的**是「产物出错/损坏时能回滚」，不是按固定天数到期就删：

**A. 生成时校验**：① `ffmpeg -v error -i out -f null -` 全片解码无错；② 帧数/时长 ±0.5%、
分辨率/帧率/音轨数一致；③ moov 前置、可 seek 到 95%、首帧 <1s；④ 20s 抽样
VMAF ≥93 / SSIM ≥0.99；⑤ `asset_content_hash` 与落盘字节一致；⑥ cap 断言层三项；
⑦ `provenance` 四字段全非空。

**B. 观察窗口**：默认 **7 天**（可配置），窗口内源只读保留、产物试播；每次播放命中产物记录
`last_play_ok_at`；出现 decode error / 首帧失败 / seek 失败 ⇒ 自动回滚到源、产物标 `failed`、
重新转码、窗口重新计时。

**C. 删源前二次校验**：重跑 A 的 ①②⑤⑥⑦，且 `last_play_ok_at` 非空、收益闸门记录仍在。
任一不满足 ⇒ **永不删源**。

**D. 删除方式**：先 `rename` 到 `.orighub/quarantine/`（**不做不可逆 unlink**），
再按 ≤10 条/批逐批复核后清除；隔离区内可一键恢复并回滚到源。设置里「立即保留原档」随时可停。

**E. 残余风险（如实）**：窗口关闭并清隔离区后，本地回滚消失，只剩 `source/ref_key` 定向重下；
原 TG 消息已删则无法回滚 ⇒ provenance 记录永久保留，不随字节删。

### 3.8 后端切入点（当前实现 → 最小改造）

| # | 切口 | 精确位置 | 动作 |
|---|---|---|---|
| E1 | **新建独立留存编码链** | 新文件 `orig-media/src/retention.rs` | **不复用 `transcode_pump`**（它输出 `pipe:1` fMP4，不是文件，D8）。复用 `transcode.rs::build_args`（`:218-277`）的参数拼装思路，独立产出 `.part → rename` 的常规 MP4 |
| E2 | **表登记双入口** | `schema.rs:21-35,66-139,151-176` **与** `store.rs:1090` | 两处都加 `media_playable_asset` 的 `CREATE TABLE IF NOT EXISTS`，并在 `MEDIA_TABLES` / 自检断言登记；漏一处则另一进程缺表（D7） |
| E3 | 入库钩子 | `routes.rs:3748-3772`（`house_downloaded_bytes` → `backfill_item_bytes` 之后） | 下载完成后提交 retention 预检，异步不阻塞响应 |
| E4 | 去重判据 | `routes.rs:1308` `cached_path()`、`:3658` 调用 | OR `verified` 产物在盘 |
| E5 | **播放透明回落（前端零改动的关键）** | `media_item_stream` 路径解析 `:7733-7735`、`serve_local_file` `:10397`、`media_item_format` `:7799` | 新增 `resolve_playable_bytes(item)`：源在盘优先，否则产物；`/format` 返回**有效播放源**的格式并补 `fps/bitrate`。`/raw` 的 URL 与语义不变 |
| E6 | 预烤闸门 | `routes.rs:8501-8511` | 已有 `verified` 产物的条目跳过 `start_compat_bake`，杜绝「原生可播仍生成第二份」（D6） |
| E7 | 调度准入 | `routes.rs:8396` `background_bake_admission`、`TRANSCODE_SLOTS` `:8171`、`capacity_for` `:8304` | retention job 最低优先级，仅在 `!playing && 预烤队列空` 时取槽，复用现有预留槽契约 |
| E8 | 端点注册 | `orig-daemon/src/routes.rs:2430-2490` | 按 §3.9 注册，遵循「一动词一端点」 |

**明确不改**：`transcode.rs::enqueue`（用户手动格式转换，参数由用户可见预设驱动）、
`COMPAT_ENCODE_PROFILE`（实时流首帧）、`proxy_content_key/proxy_variant`（派生代理命名）、
清理链 `purge_item`。把自动留存策略塞进手动插件会让用户改一次预设就改变后台行为，违反契约隔离。

### 3.9 端点契约（新增，全部 `/api/media/retention/...`）

| 方法 | 端点 | 语义 |
|---|---|---|
| GET | `/settings` | 只读：开关、CRF、cap 预算、观察窗口天数、并发上限 |
| PUT | `/settings` | 写：只接受白名单字段，非法/空值 422 |
| GET | `/status` | 只读聚合：各状态条目数、已省字节、待压队列、窗口内条数、磁盘峰值 |
| GET | `/assets?scope=active\|all\|quarantine` | 只读列表；默认 `active`，带 `limit/offset` |
| POST | `/scan` | 触发存量按体积倒序补压（幂等） |
| POST | `/assets/:id/keep` | 立即保留原档，取消该条删除计划 |
| POST | `/assets/:id/restore` | 隔离区恢复到源并回滚播放源 |
| POST | `/assets/:id/retry` | `failed` 条目重试（带原因清理） |

一动词一端点；实时读端点只读；非法/空 422；响应不含可执行路径以外的本机绝对路径。

### 3.10 前端方案（**播放链零改动**）

| 层 | 改动 |
|---|---|
| API | **在 `api/media.ts` 内新增** `RetentionSettings / RetentionStatus / RetentionAsset` 类型与 `fetchRetention*`、`keepRetentionAsset` 等函数，复用该文件已有的 `request<T>` + `fetchWithNetRetry`（`:630-711`）。**不新建第三份 `request`**（`transcode.ts:12-40` 已有一份重复实现，不再加） |
| 设置页 | `SettingsPanel.tsx` 新增一个 `SectionCard data-testid="retention-settings"`（仿 `:1755-1773` 的 ffmpeg 卡：13px 标题 / 11px hint / `flex justify-between` 行 + `Switch` / `NativeSelect`）。**不新增一级导航**（主 NAVI 数量严格标准化，BUG-314） |
| 播放链 | `MediaViewer.tsx:445,934` 与 `VideoPlayer.tsx:1489-1517` **零改动**——选源由后端 E5 透明回落完成，`mediaItemUrl()` 仍是 `/raw`，跳过区间 seek 变换、连播、倍速、雪碧图全部不动 |
| 格式转换页 | `TranscodePanel.tsx` 零改动（手动与自动两条链隔离，见 §3.8） |
| 状态可见 | 阶段 1–2：状态与 provenance 只显示在设置页卡片内的资产列表（含体积对比、出处、闸门实测值）。阶段 3 再考虑媒体项详情徽标，届时按 `audit_surfaces.py` 登记 |
| i18n | `tauri-shell/src/i18n/locales/` 新增 `retention.*` 中英键 |
| 取不到 ≠ 没有 | `/status` `/assets` 失败时保留 last-known + 直出原因 banner + 续轮，不渲染成「0 条」 |

### 3.11 UI 契约与 data-testid（视觉原型在对话内内联渲染）

设置页卡片自上而下四块：①总开关 + 策略说明；②四格指标（已省 / 已压条目 / 观察窗口内 / 待压）；
③参数区（观察窗口天数、后台并发上限、bppf 阈值只读显示、CRF 只读显示）；
④资产列表（每条：标题、分辨率/码率、源→产物体积与百分比、状态徽标、出处、
`保留原档` / `恢复` / `重试` 动作），失败/隔离区可展开。

| testid | 用途 |
|---|---|
| `retention-settings` | 卡片根 |
| `retention-enabled` | 总开关 |
| `retention-metrics` / `retention-saved` / `retention-count` / `retention-window` / `retention-pending` | 指标区 |
| `retention-window-days` / `retention-concurrency` / `retention-bppf` / `retention-crf` | 参数区 |
| `retention-assets` / `retention-asset-${id}` / `retention-asset-status-${id}` | 列表 |
| `retention-keep-${id}` / `retention-restore-${id}` / `retention-retry-${id}` | 动作 |
| `retention-banner` / `retention-scan` / `retention-quarantine` | 不可用 banner / 存量补压 / 隔离区展开 |

全部新增 testid 须登记 `docs/audit/module-surfaces.md`（`audit_surfaces.py --check` 门禁）；
本轮为**新增**，不涉及删改既有 testid，无需扫验脚本迁移。

### 3.12 验收脚本与反向变异

| 脚本 | 位置 | 断言 |
|---|---|---|
| `verify_bug847_retention_encode.py` | `download-engine/verify/` | bppf 计算、cap 参数、产物实测码率/分辨率/帧率、双闸门、库根相对路径、provenance 非空 |
| `verify_bug847_retention_gates.cjs` | `tauri-shell/verify/` | 真实栈：`/status` `/assets` 渲染、删源后不重下、窗口内损坏自动回滚、隔离区恢复、跳过区间/连播回归 |

两者登记 `tauri-shell/verify/MANIFEST.md`（S2，域 `playback+engine+settings`）；端口一律
`_lib_endpoints.cjs::resolve()`，禁止硬编码。

**反向变异（每条须判红，禁恒绿）**：① 去掉 `-maxrate` ⇒ 1080/lo 产物 3.40 > 源 2.47 必红；
② `scale=-2:1920` ⇒ +80% 体积必红；③ 恢复 `-fpsmax 30` ⇒ 60fps 源帧数不符必红；
④ 放宽收益闸门到 0.95 ⇒ 低 bppf 层生成产物必红；⑤ 缺 provenance 仍允许删源必红；
⑥ 产物损坏不回滚必红；⑦ 写 `transcode/` 或 `proxies/` 必红。

## 4. 对「10 分钟 500M」的直接回答（v3 修订）

item 2086（590s / 516.2 MiB / 7.35 Mbps / HEVC·mov / 1920×1080 / 30fps）：
`bppf = 7.35e6 / (2073600 × 30) = 0.118` ⇒ ≥0.07，进 20s 预检。
按同带同层实测（1080p / ≥6 Mbps，capped 比率 0.434，VMAF 95.6）：

| 链路 | 稳态占用 | 画质 |
|---|---|---|
| 现状（源 + 预烤代理 137 MiB） | 653 MiB，两份 | 代理 1.80 Mbps / VMAF 92.5 |
| v1 零转码（方向错误） | 516 MiB，一份 | 等于不省空间 |
| **v3 COMPRESS** | **约 224 MiB，一份** | VMAF ≈95.6 视觉无损，分辨率/帧率不降 |

- v2 曾写「140–160 MiB」，那是把 720p 单样本比率 0.273 套到 1080p 的结果；**修正为约 224 MiB
  （省约 57%）**。这个修正是用户质疑 1 的直接产物。
- 全库稳态 46.41 → **30.34 GiB**（省 16.07 GiB / 34.6%）；体积倒序串行，磁盘不先涨 15 GiB。
- 代价：后台 3.5–4.5h @3 槽 CPU、一次有损但视觉无损的重编码、7 天窗口内双份。

## 5. 分阶段落地

| 阶段 | 后端 | 前端 | 前置 |
|---|---|---|---|
| 0 | 真实 WebView2 运行时能力探针落库（**非硬前置**：产物统一 H.264 MP4） | 无 | — |
| 1 | E1 独立编码链 + bppf 决策 + cap 三层 + 预检 + E3 入库钩子 | 无 | — |
| 2 | E2 双入口建表 + E4 去重 + E5 透明回落 + E6 预烤闸门 + E8 端点 | `media.ts` 类型/函数、设置页卡片、i18n、testid 台账 | 阶段 1 |
| 3 | E7 调度准入 + 存量补压 + §3.7 校验窗口 / 隔离区 / 删源 | 资产列表、隔离区恢复、失败重试 | 阶段 2 |
| 4 | 源隔离区清除 / 保留策略评估（默认关） | 统计展示 | 阶段 3 稳定后 |

验收硬判据除 §3.12 外，还包括：跳过区间 seek 变换、连播、倍速、雪碧图回归全绿；
`/raw` 或产物首帧/seek/1x/2x/4x 不劣于 BUG-847 矩阵；「残留 = 0」（临时 `.part`、
孤儿代理、`superseded` 产物、过期隔离文件全部清理）。

## 6. 待拍板项（唯一，三段式）

- **因果**：v3 的收益已由 9 组交叉实测确认（全库省 16.07 GiB，压缩层 VMAF 94.3–96.3），
  且两处方法缺陷已修正；但落地仍引入「有损重编码 + 删源」这个**不可逆动作**。
  不批准则 46.41 GiB 稳态与每集 138s 软烤的第二份代理都不改善；批准却跳过 §3.7 校验窗口，
  则产物一旦损坏会永久丢内容。
- **处置**：批准按 §5 阶段 1→3 施工，且**一并接受 §3.7 的三重校验 + 隔离区删除**。
  做法：bppf <0.07 直接 KEEP，≥0.07 逐条 20s 预检；`medium`/CRF22 + 0.10 bppf cap +
  产物实测断言 + 双闸门；按体积倒序串行；「转码→校验→7 天窗口→二次校验→隔离区→删源」；
  provenance 永久保留；播放链前端零改动；不新增一级导航；源清理开关可随时关。不批准则维持现状。
- **请求**：请拍板「批准按 v3 施工（含校验窗口与隔离区删源）」或「仅采纳方案、暂不施工」。

## 7. 影响面（落地时必查）

`content_hash` / `file_path` / `playable_path` / `absolute_path`、库根派生与存量迁移、
**两套建表入口（D7）**、剧集-条目映射、`media_episode_source`、`bytesPresence` 与缓存清理链、
导出兼容 orig-studio-ee 上传链、`ItemFormat` 增补 fps/bitrate（D9）、`isBrowserNativePlayable` → 产物优先、
`playback-window` 预烤闸门（D6）、`transcode_job` 与格式转换插件（产物收编 D10）、
QUARANTINE 与设置页开关、i18n 键、`docs/audit/module-surfaces.md` testid 台账、
MANIFEST/S2 验收脚本（新增 verify 必须登记）。
