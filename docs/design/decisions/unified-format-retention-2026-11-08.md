---
status: draft
revision: v5
author: AI（依据本机实读取证）
date: 2026-11-08
topic: media-library
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无（方案待拍板；未改产品代码）
superseded-by: —
---

# 统一格式留存 · 转码插件内的压缩留存 + 原档短期保险（承接 BUG-847）

> 本档只写**方案与事实**。所有「现状」项带真实文件路径与行号；所有「拟议」项是契约、参数、
> 判据，不含伪代码。v1–v4 **均未改产品代码**。视觉原型在对话内内联渲染，不往仓库落 HTML。

## 修订记录

**v1 → v2**（用户 2026-11-08 01:22 裁定）：「当空间可以大量节省的情况下 mp4 转 mp4 也是可以的。
原档占用空间如果太大并没有太大必要。所以我才做原档做短期留存，就是可以删，但是考虑转码后的
视频出错，损坏等等情况才做短时间保留。」v1 把「省空间」等价于「不新增字节」，只看过渡期是否
多一份、没算稳态占用，故零转码主路推翻，改为压缩留存 + 原档作回滚保险。

**v2 → v3**（用户 2026-11-08 质疑）：「你的抽样基于什么分辨率，不同分辨率不同码流考虑了吗？
转码时码流不应该放大考虑了吗？」两问都成立：v2 单维码率分层未控分辨率、`max(w,h)` 分带把竖屏
误归 2160p+、§3.3 宣称 cap 但实测全没带、`≥8 Mbps ⇒ 0.273` 是单样本外推。改按短边 × 码率
3×3 交叉分层 9 组 × 2（no-cap / capped）实测，引入 bppf 为第一预测因子与产物实测断言。

**v3 → v4**（用户 2026-11-08 裁定，本轮）：「这属于转码插件的功能吧？进度应该在转码？上面说的
所有配置参数都按照中文说明配置对应到 FFmpeg 转码时的参数。实现方式按照下载完成 hook 监听注册
方式，转码完成监听通知，这种方式，保证各个模块间完全独立。然后分辨率对应的码流表等等除了上面
推荐的，高一点，低一点的都列几条表和自定义保证用户可以自行配置。评估下方案，以及转码显示的
原型设计，对应的按钮画面调用哪些接口这些设计都需要评估。」

v3 有三处判断错误，本轮逐条撤回：

1. **归属错误**：v3 §3.10 把留存配置放「设置页 `retention-settings` 卡片」、§3.11 为此设计一整套
   设置页 testid、§3.8 写「`TranscodePanel.tsx` 零改动」。事实是 `transcode` 已是 `ViewId` 一级视图
   （`nav/index.ts:40`）、侧栏「插件」分组（`Sidebar.tsx:426-436`）、`MainLayout.tsx:518-526` 挂载，
   且面板内已有任务队列 / 进度条 / 预设 / 高级参数 / 命令预览 / 取消重试移除。
   ⇒ **功能与进度整体归入转码插件，撤销设置页卡片方案**。
2. **「零改动 = 契约隔离」的推理不成立**：v3 §3.8 以「防止用户改一次预设就改变后台行为」为由把
   自动留存与转码插件完全隔开。正确的隔离边界是**配置真源**，不是 UI 外壳：共享任务表与页面、
   策略配置独立落 `app_setting`，手动预设与留存档位互不影响。两者可以同时成立。
3. **解耦方式缺失**：v3 §3.6 写「下载完成 / 入库时提交」但没定义提交机制；现状全仓**没有**
   EventBus / hook registry / Tauri `emit` / WebSocket，转码完成零事件（B 节事实）。
   ⇒ 新增 `orig_core::DomainEvent` 共享契约 + 进程内广播总线，生产者与消费者只依赖契约 crate。

v3 中成立且 v4 完整保留：压缩留存为主路、原档短期保险与三重校验、provenance 与防重下、
库根路径标准、派生代理与留存产物分离、后台不抢播放槽、bppf 决策链与 cap 三层、9 组交叉实测
的全部数字、播放链前端零改动。

**v4 → v5**（用户 2026-11-08 03:22 裁定）：「转码页面重新设计下，要和下载界面一样的样式，
设置单独拿出来。之前不是说过要把插件的前端做成共通页面模板吗？但是现在实现完全脱离这个初衷。」

1. **§3.14 撤回**：v4 把档位表 / 参数面板 / 命令预览 / 资产列表全部塞进 `transcode-panel`，
   只解决了「不新增一级导航」，没解决更早的「共通页面模板」裁定，且配置与任务流继续混页。
   v5 改为：配置全部搬出转码页，落设置页 `plugins` 分区、由共通模板 `form` 布局渲染；
   转码页只留任务流 + 顶栏动作 + 「设置」入口。**§3.13 的 19 行端点映射不变，只换落点。**
2. **UI 硬前置**：转码页不得单独改样式，必须作为 `PageTemplate` 的首个消费者。承接档
   **BUG-848**（共通页面模板，2026-10-30 已裁定 P1 却零实现）、**BUG-849**（转码页重设计 + 设置拆出）；
   计划见 `docs/design/decisions/plugin-page-template-and-transcode-redesign-2026-11-08.md` §6（S0→S5）。
3. **新构想评估落档 BUG-850**：「压缩存储 + 解压传输 + 分片 / 在线」实测否决
   （二次压缩 ratio 0.9639–1.0043、全仓无 HLS/MSE/分片索引、跳过区间是时间域）；
   采纳有效内核 = A 组新增「关键帧间隔」可配置 + 既有 `+faststart` 明确为可寻址粒度。
   播放链、`<video src>`、单文件 `file_path` 假设全部不动。

v4 中成立且 v5 完整保留：事件契约解耦、`kind` 分流复用转码队列、全部参数与档位表、
三重校验与隔离区、9 组交叉实测数字、全库 46.41 → 30.34 GiB 的稳态账。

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
| 8 | 这属于转码插件的功能吧？进度应该在转码？ | **成立**：功能与进度归入 `TranscodePanel`，复用 `transcode_job` 队列与 `JobRow`；不新增页面、不新增一级导航 |
| 9 | 所有配置参数按中文说明配置对应到 FFmpeg 参数 | §3.11 三组参数表逐项给「中文说明 / 键 / 默认 / FFmpeg argv / 依据」；命令预览实时绑定 |
| 10 | 下载完成 hook 监听注册 + 转码完成监听通知，模块完全独立 | §3.9 三层：`orig_core::DomainEvent` 契约 + `AppState.domain_events` 广播 + 生产者/消费者零 import |
| 11 | 分辨率码流表：推荐、高一点、低一点都列几条 + 自定义 | §3.12 短边带 × 3 档 + 每带自定义行，落 `app_setting` 持久化；档位只供参数，逐条预检双闸门仍唯一裁决 |
| 12 | 评估方案 + 转码显示原型 + 按钮画面调用哪些接口 | §3.8 评估、§3.13 端点与按钮映射、§3.14 UI 契约；原型在对话内内联渲染 |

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

### 1.2 分辨率口径纠正（v3）

按**短边** `min(w,h)` 分带（竖屏 `1080×1920` 与横屏 `1920×1080` 同属 1080p 带）：

| 短边带 | 条目 | 体积 | 说明 |
|---|---|---|---|
| ≤720p | 61 | 8.57 GiB | 以 `720×1280` 竖屏为主 |
| 1080p | 89 | 21.77 GiB | 含 `1080×1922` 竖屏、`1920×1080` 横屏 |
| ≥1150p | 6 | 1.30 GiB | `1152×2048` / `2688×2160` |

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

### 1.7 交叉分层 + cap 对照实测（v3，9 组 × 2）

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

### 1.8 按交叉分层重算的稳态账

以 capped 比率、逐层施加「≤0.75 且 VMAF ≥93」双闸门，未过闸门的层按 1.0（不压）计：

| 结果 | 数值 |
|---|---|
| 可压口径 | 156 条 / 31.64 GiB |
| 压缩后产物 | **15.57 GiB** |
| 净省 | **16.07 GiB（50.8%）** |
| KEEP 层 | 0.81 GiB（2.6%，倒挂或画质不达标） |
| 全库稳态 | 46.41 GiB → **30.34 GiB（省 34.6%）** |

该数仍只是容量规划：**同层内不同内容比率可差 1.6×，逐条 20s 预检才是唯一裁决点**（§3.2）。

## 2. 现状缺陷（代码事实，行号为当前工作树）

| # | 事实 | 位置 |
|---|---|---|
| D1 | compat proxy **无 DB provenance**：产物只靠文件名 `content_hash` 关联，无 `item_id` 绑定字段 | `orig-media/src/routes.rs:6582-6611`、`media.rs:2396-2434`、`schema.rs:66-81` |
| D2 | 格式转换产物注册成 `source=local` + `ref=绝对路径` 的**新条目**，丢原 TG 出处 | `orig-media/src/transcode.rs:1011-1037` |
| D3 | 落点不合规：库根 `<download_root>/.orighub/library`、归仓命名 `<chatSlug>-<chatId>/<messageId>-<titleSlug>.<ext>`、`file_path` 存相对路径；格式转换产物却落 `<download_root>/transcode/`，兼容代理落 `.orighub/proxies/` | `store.rs:2883-2903`、`cache.rs:219-264`、`transcode.rs:28-30,509-523` |
| D4 | 去重判据只认源字节：`cached_path()` = `downloaded` 标志 + 源文件在盘 | `routes.rs:1304-1324,3658`、`cache.rs:481-527` |
| D5 | 放大入口真实存在：`compress` 预设 `scaleHeight:720` 无条件缩放；`quality` 预设 CRF18 无码率上限；compat proxy 的 `-fpsmax 30` 抽掉 60fps 源帧 | `api/transcode.ts:129-152`、`transcode.rs:257-259`、`routes.rs:9644-9676` |
| D6 | 预烤无闸门：`set_playback_window` 对窗口内每个 id 无条件 `start_compat_bake` | `routes.rs:8501-8511`（BUG-846） |
| D7 | **两套建表入口**：`schema.rs::migrate` 的 `CORE_DDL` 与 `store.rs::open` 的 `execute_batch` 各自建表；`transcode_job` 只存在于后者。新增表漏登记任一处 ⇒ 另一进程开库缺表 | `schema.rs:21-35,66-139,145-148`、`store.rs:1090,1200-1219` |
| D8 | `transcode_pump` 的 ffmpeg 输出到 **`pipe:1` + fMP4 空 moov**（`routes.rs:9671-9676`），是为实时流设计的，**不是可长期留存的文件**；`COMPAT_ENCODE_PROFILE`（`routes.rs:6561`）被实时流与落盘代理共用 | `routes.rs:9539-9555,9587-9683` |
| D9 | `ItemFormat`（`media.ts:445-457`）没有 fps 字段，DB `format_json` 实测 fps=None；bppf 无法由现有 API 算出，必须现场 `ffprobe` | `api/media.ts:445-482` |
| D10 | 格式转换插件把产物 `upsert_media_item("local", 绝对路径)` 注册成新条目并 `file_items_into_series`，与「只留一份、绑定原出处」冲突 | `transcode.rs:1009-1037` |
| D11 | **转码完成零事件**：`supervise()` 成功/失败分支只有 `persist_final` / `remove_slot` / `sched_notify` / `push_log`，无 SSE、无 Tauri emit、无回调；前端靠 1.5s 轮询感知 | `transcode.rs:1009-1075`、`TranscodePanel.tsx:124-150` |
| D12 | **无事件总线 / hook registry**：全仓无 `EventBus`、`hook`、`on_complete`、Tauri `emit`/`listen`、WebSocket。daemon 有 `SseEvent` + `broadcast::Sender`（`state.rs:291`、`main.rs:211`），但 `orig-media::state::AppState`（`state.rs:97-262`）**没有 events 字段**；TG 缓存下载完成入库（`routes.rs:3594-3907`）后不发事件；HTTP 下载完成发 `SseEvent::Completed`（`engine.rs:443`）却**不入库**（`orig-daemon/src/files.rs:1-13`） | 见本表位置 |
| D13 | **转码预设不可持久化**：`TRANSCODE_PRESETS_PARAMS` 是前端常量表，面板 `useState` 每次挂载重置，无 localStorage / 后端读写；只有并发数落 `app_setting`。⇒ 用户「自行配置」必须新增持久化 | `api/transcode.ts:125-153`、`TranscodePanel.tsx:75-76`、`store.rs:2557-2583` |
| D14 | `clear_finished`（清空全部 `done/failed/canceled`）**无 kind 过滤**；若留存任务与手动转换共用 `transcode_job`，点「清空已结束」会一并清掉留存任务历史 | `transcode.rs:927-933`、`TranscodePanel.tsx:375-386` |
| D15 | 前端 SSE 白名单是 7 个硬编码事件名，新增事件须前后端各改一处 | `api/daemon.ts:971-979`、`orig-core/src/protocol.rs:404-435` |

## 3. 方案 v4

### 3.1 三类字节与生命周期

| 类 | 内容 | 落点 | 生命周期 |
|---|---|---|---|
| A 原档 | 下载/导入的原始字节 | 现状不动 | **短期保险**：校验窗口内保留可回滚；通过后移入隔离区，再删除 |
| B 留存产物 | 压缩后的可播 H.264 MP4 | `library_root` 下归仓命名 | **长期唯一留存**，受清理链保护 |
| C 派生代理 | 预烤/实时转码临时流 | `.orighub/proxies/`（不变） | 20GiB LRU 预算、可再生、不进库 |

### 3.2 决策链：bppf 优先

`bppf = source_bitrate_bps / (width × height × source_fps)`，**三个量一律来自同一次 `ffprobe`
全片探测**，禁止取 DB `format_json` 缓存（D9：fps 实测为 None）。

1. **KEEP（免转码）**：`bppf < bppfKeep`（默认 0.07）⇒ 实测 4 组全部倒挂或收益 <25%，直接沿用源，
   连 20s 预检都不跑。覆盖本库 1.12 GiB。
2. **REMUX**：编码可解但容器不被接受（mpegts 伪装 mp4、mkv/webm）⇒
   `-c copy -movflags +faststart`，逐帧无损 0.18s/条；全库当前 6+3 条。
3. **PRECHECK（20s）**：`bppf ≥ bppfKeep` ⇒ 切 20s 用目标档位试压，实测
   `产物/源片段` 比率、产物平均码率、SSIM/VMAF；不达 §3.3 三闸门即 KEEP，**零产物字节**。
4. **COMPRESS（主路）**：预检通过 ⇒ 全片编码，走 §3.7 校验窗口，通过后删源。
5. **FAILED**：产物校验失败 ⇒ 丢产物、保留源、标 `failed` 留原因，不无限重试。

分辨率带只用于**选 cap 预算、选档位与统计展示**，不用于跳过判断——判断只看 bppf 与逐条预检实测。

### 3.3 分辨率感知的只降不升 cap

| 维度 | 定案 |
|---|---|
| 编码器 | `libx264` / `preset medium` / `crf 22` / `-pix_fmt yuv420p` / MP4 `+faststart` |
| 分辨率 | **不缩放**；必须限时 `-vf scale=-2:'min(TARGET_H,ih)'`，禁止 `h > ih`（上采样实测 +80%） |
| 帧率 | `fps_out = source_fps`，**不抽帧**（现行 `fpsmax30` 使 60fps 源 VMAF 掉到 50.5） |
| **cap 参数层** | `cap = min(source_bitrate, capBppf × width × height × fps)`；`-maxrate cap -bufsize 2*cap`。默认 `capBppf=0.10` 的依据：本次 9 组通过质量闸门的产物 bppf 实测 0.040–0.073，0.10 是留余量的保险丝，只拦异常放大、不干预正常压缩（中高 bppf 六组 cap 前后差 ≤0.011 已证） |
| **cap 断言层** | 产物落盘后 `ffprobe` 实测 `bit_rate ≤ source_bitrate`、`height ≤ source_height`、`fps = source_fps`；超任一即丢弃。**`-maxrate` 是 VBV 局部上限，不能替代产物实测**（1080/lo capped 后仍 3.00 > 源 2.47 已证） |
| **cap 闸门层** | 产物 ≤ **maxRatio×源**（默认 0.75）且 VMAF ≥ **minVmaf**（默认 93）且 SSIM ≥ **minSsim**（默认 0.99）；三条一起卡。`≥1150/lo` cap 后 VMAF 92.3 即被此层拦下 |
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

新增 `media_playable_asset`（与 `transcode_job` 分离，后者是**任务队列**，前者是**资产账本**）：

| 字段 | 作用 |
|---|---|
| `item_id` (NOT NULL, FK) | 唯一绑定原条目；标题/剧集/集号/跳过区间/标签**只引用不复制** |
| `source`, `ref_key` | 原始出处（TG channel/message），删源后仍可**定向**重下 |
| `source_content_hash` | 源内容身份，防重复入库 |
| `asset_path`, `asset_size`, `asset_content_hash` | 产物自校验，防静默位腐 |
| `asset_bitrate`, `asset_width/height/fps/codec/container` | 完整性对账与 cap 断言留痕 |
| `source_bppf`, `precheck_ratio`, `precheck_vmaf`, `precheck_ssim` | 决策依据可回放，避免「为什么这条没压」无解 |
| `profile_id`, `profile_fingerprint` | 档位与参数指纹；策略变更 ⇒ 旧产物标 `superseded` |
| `status` | `pending / baking / verifying / verified / eligible_for_prune / failed / superseded / pruned` |
| `verified_at`, `last_play_ok_at`, `prune_after` | 校验窗口与删除时点 |

**去重判据改造（D4）**：`cached_path()`（`routes.rs:1308`）与 `routes.rs:3658` 的「已缓存」从
「源字节在盘」改为「源字节在盘 **OR** `media_playable_asset` 处于 `verified` 且 hash 校验通过」。

### 3.6 后台调度

- **按体积倒序、单条串行「转码 → 校验 → 删源」**，峰值只增加单条产物（最大约 215 MiB）。
- 触发：**订阅 `DomainEvent::ItemIngested` 自动入队**（§3.9），存量按 `POST /scan` 补跑。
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
再按 ≤10 条/批逐批复核后清除；隔离区内可一键恢复并回滚到源。转码页「立即保留原档」随时可停。

**E. 残余风险（如实）**：窗口关闭并清隔离区后，本地回滚消失，只剩 `source/ref_key` 定向重下；
原 TG 消息已删则无法回滚 ⇒ provenance 记录永久保留，不随字节删。

### 3.8 方案评估：归属、解耦、复用边界（本轮核心）

**评估 1 — 归属转码插件成立，v3 的设置页卡片撤回。**
事实：`transcode` 是 `ViewId` 一级视图（`nav/index.ts:40`）、侧栏「插件」分组（`Sidebar.tsx:426-436`），
`MainLayout.tsx:518-526` 挂载 `TranscodePanel`；面板内已有任务队列与进度（`JobRow` L778-859：
进度条 / 百分比 / 速度 / ETA / 产物体积 / 新条目）、四预设与高级参数表单（L427-576）、
命令预览（L579）、取消 / 重试 / 移除（L801-830）、1.5s 轮询（L124-150）。
⇒ 留存**不新建页面、不新建进度体系、不新增一级导航**（BUG-314），配置与进度全部落在转码页。

**评估 2 — 「共享 UI 外壳」与「契约隔离」不矛盾，v3 的推理错在把隔离绑到 UI 上。**
v3 拒绝碰转码插件的理由是「用户改一次手动预设就改变后台行为」。正确隔离边界是**配置真源**：
手动格式转换参数仍是前端常量 + 任务快照（`api/transcode.ts:125-153`、`transcode.rs:600`），
留存策略独立落 `app_setting`（`store.rs:2557-2583` 唯一写点），两套配置零交叉。
⇒ 共享 `transcode_job` 任务表与 `TranscodePanel` 页面，但**产物语义与编码链分开**（评估 3）。

**评估 3 — 进度复用必须按 `kind` 分流，不能整条复用完成分支。**
事实：`transcode.rs:1009-1037` 的 done 分支把产物 `upsert_media_item("local", 绝对路径)` 注册成
**新条目**并 `file_items_into_series`（D2/D10），而留存要求「绑定原 `item_id`、不新建条目、
删源后 provenance 可定向重下」。两者语义直接冲突。
⇒ `transcode_job` 增列 `kind TEXT NOT NULL DEFAULT 'convert'`、`asset_id INTEGER`（迁移走
`store.rs::open` 增量链 L1224+，遵守 D7 双入口）；`supervise()` 终态按 `kind` 分流：
`convert` 保持现状、`retention` 写 `media_playable_asset` 并进校验窗口（**不新建条目、不删源**）。
前端 `TranscodeJob` 加 `kind`，`JobRow` 加徽标与筛选。
**连带风险 D14**：`clear_finished`（`transcode.rs:927-933`）无条件清全部终态任务 ⇒
`POST /api/media/transcode/jobs/clear-finished` 必须加 `?kind=` 隔离，否则点一次就把留存历史清光。

**评估 4 — hook 解耦可行，但现状没有事件总线，必须新建共享契约层。**
事实（D12）：全仓无 `EventBus` / `hook registry` / Tauri `emit` / `listen` / WebSocket；
`orig-media::state::AppState`（`state.rs:97-262`）无 events 字段；TG 缓存下载完成入库后不发事件；
转码完成零事件（D11）；前端唯一事件通道是 SSE `subscribeEvents`（`api/daemon.ts:1019-1037`）
+ 7 个白名单事件名（D15）。
⇒ 三层设计见 §3.9。独立性判据是**编译期依赖方向**：生产者与消费者只允许
`use orig_core::DomainEvent`，禁止互相 `use`。验收用静态检查验牙（§3.15）。

**评估 5 — 参数中文映射与命令预览已有现成范式，成本最低。**
`previewCommand()`（`api/transcode.ts:300-331`）是纯函数，与后端 `build_args()`
（`transcode.rs:218-277`）逐项对应；`Field`（`TranscodePanel.tsx:768-776`）+ `NativeSelect` /
`Slider` / `Switch` / `Stepper` 可直接复用。
⇒ 新增 `previewRetentionCommand()` 同款纯函数，参数改动实时刷新命令预览；
「中文说明 → argv」不是新机制，是既有机制的第二次实例化。

**评估 6 — 用户「自行配置」是相对现状的明确增量。**
D13：现有预设是前端常量、挂载重置、不可持久化。⇒ 档位表与自定义值必须落 `app_setting`
（JSON 单键 `retention.config`），由 `GET/PUT /api/media/retention/config` 读写；
前端不得只写 localStorage（否则换机器 / 重启即丢，与「唯一真相源」冲突）。

### 3.9 解耦架构：事件契约 / 总线 / 生产者-消费者

```
生产者（只 emit，不 import 消费者）          共享契约                消费者（只 subscribe）
─────────────────────────────────          ────────────          ────────────────────────────
run_one_cache_task  ing.finish()  ─┐                        ┌─→ retention::scheduler
  → ItemIngested{item_id,          │   orig_core::          │    （按策略预检 / 入队）
     source, ref_key, bytes}       ├── DomainEvent ─────────┤
                                   │   broadcast::Sender    ├─→ events_bridge（daemon spawn）
supervise() 终态                  │   in AppState          │    → SseEvent::Retention
  → RetentionJobFinished{         ─┘                        │    → SSE 名 "retention"
     job_id, asset_id, status}                             └─→ 未来订阅者（零改动接入）
```

| 层 | 落地位置 | 动作 |
|---|---|---|
| **契约层** | `orig-core/src/protocol.rs`（与 `SseEvent` L404-455 并列） | 新增 `pub enum DomainEvent { ItemIngested {...}, RetentionJobFinished {...}, ... }`。所有 crate 已依赖 `orig-core`，不新增依赖边 |
| **总线层** | `orig-media/src/state.rs:97` `AppState` 增 `domain_events: broadcast::Sender<DomainEvent>`，**在 `AppState::new`（L238-263）内部** `broadcast::channel(256)` 初始化 | **不改 `new` 签名**，避免波及 `orig-tg/main.rs:220`、`orig-daemon/main.rs:265` 及 20+ 测试构造点 |
| **生产者 1** | `orig-media/src/routes.rs:3853` `ing.finish(st).await` 之后 | emit `ItemIngested`；下载链不 import retention |
| **生产者 2** | `orig-media/src/transcode.rs:1009-1075` 成功 / 失败 / 取消三分支终态 | emit `RetentionJobFinished`（仅 `kind=retention`）；转码链不 import retention |
| **消费者 1** | 新 `orig-media/src/retention.rs::scheduler` | 订阅 `ItemIngested`，按 §3.2 决策链与当前档位入队；不 import 下载链 |
| **消费者 2** | `orig-daemon/src/main.rs` 启动处 spawn `events_bridge` | 订阅 → 转 `SseEvent::Retention` → `st.events.send(...)`（`state.rs:291` 已有 sender） |
| **前端** | `api/daemon.ts:971-979` 白名单加 `'retention'`；`orig-core/src/protocol.rs:426-435` `name()` 加变体 | **事件只触发一次即时刷新 + 完成提示，不承载状态**。进度真源仍是 1.5s 轮询 `GET /api/media/transcode/jobs`（已验证、不引入新失败面、避免双真源与「取不到 ≠ 没有」） |

**独立性验收判据**：静态检查 `orig-media/src/{routes,transcode}.rs` 不得出现
`use crate::retention`、`retention::`；`retention.rs` 不得出现 `run_one_cache_task`、
`media_item_stream`、`VideoPlayer` 等其它模块符号；唯一共享符号是 `orig_core::DomainEvent`。

### 3.10 任务队列复用（进度在转码页）

| 项 | 定案 |
|---|---|
| 表 | 复用 `transcode_job`（`store.rs:1200-1219`），增 `kind` / `asset_id` 两列；**不建第二张任务表** |
| 状态机 | 保持 `queued → running → done \| failed \| canceled`；留存特有阶段（`precheck / verifying / window / quarantine`）记在 `media_playable_asset.status`，不污染任务状态枚举 |
| 进度 | `progress / out_time_sec / duration_sec / speed / out_bytes / eta_sec` 原样复用，`JobRow` 零结构改动，只加 `kind` 徽标 |
| 列表 | `GET /api/media/transcode/jobs?kind=all\|convert\|retention`（差异走参数，一动词一端点）；转码页加三个筛选按钮 |
| 动作 | 取消 / 重试 / 移除端点原样复用；`clear-finished` 加 `?kind=` 隔离（D14） |
| 完成分流 | `supervise()` 按 `kind`：`convert` → 现有 `upsert_media_item`；`retention` → 写资产账本 + 发 `RetentionJobFinished` |
| 编码链 | **独立 `retention.rs`**，不复用 `transcode_pump`（`pipe:1` fMP4 不是可留存文件，D8）；参数拼装思路参照 `build_args()`（`transcode.rs:218-277`） |
| 明确不改 | `transcode.rs::enqueue` 的手动参数语义、`COMPAT_ENCODE_PROFILE`（实时流首帧）、播放链前端、`purge_item` 清理链 |

### 3.11 配置参数表：中文说明 → FFmpeg 参数

**原则**：每组逐项给「中文说明 / 配置键 / 默认 / FFmpeg argv / 依据」。A 组直接映射 argv；
B 组是闸门与调度参数，**不是 ffmpeg 参数，不硬凑成 flag**，但在同一配置面板显式列出中文说明；
C 组是档位表（§3.12）。所有参数改动实时刷新 `previewRetentionCommand()` 命令预览。

#### A 组 · 编码参数（直接映射 FFmpeg argv）

| 中文说明 | 配置键 | 默认 | FFmpeg 参数 | 依据 |
|---|---|---|---|---|
| 视频编码器 | `videoEncoder` | `libx264` | `-c:v libx264` | `build_args():246-248`；H.264 跨设备可解 |
| 画质等级（CRF，越小越清晰、体积越大） | `crf` | `22` | `-crf 22` | §1.5 实测甜点 VMAF 95.7 / SSIM 0.9938 |
| 编码速度预设（越慢压缩率越高） | `speedPreset` | `medium` | `-preset medium` | §1.4：同 CRF 下 `veryfast` 并不更小；`medium` 2.2–3.0× 实时 |
| 像素格式（兼容性） | `pixFmt` | `yuv420p` | `-pix_fmt yuv420p` | `build_args():256` |
| 容器 | `container` | `mp4` | `-f mp4` + `-movflags +faststart` | moov 前置，首帧 278ms→93ms（§1.3）；与关键帧间隔同属「可寻址粒度」（BUG-850） |
| 关键帧间隔（**切片 / 可寻址粒度**：决定跳过区间与拖动进度的定位精度，越短定位越准、体积略增） | `keyframeIntervalSec` | `2` | `-g {fps×sec} -keyint_min {fps×sec} -sc_threshold 0` | BUG-850：本项目「碎片」真源是单文件 + HTTP Range + MP4 关键帧索引，`serve_local_file` 用 `f.seek(start)` 直出；**不引入分片存储、不改跳过区间时间域语义** |
| 分辨率上限（**只降不升**，不得把 720 拉到 1080） | `maxHeight` | 源高（不缩放） | 不缩放时不加 `-vf`；限时 `-vf scale=-2:'min(H,ih)'` 且 `H ≤ ih` | 上采样 `scale=-2:1920` 体积 +80%（§1.4） |
| 帧率（保持源帧率，不得抽帧） | `fpsMode` | `source` | 不加 `-r` / `-fpsmax`；可选 `cap30` → `-fpsmax 30`（默认关闭） | `fpsmax30` 使 60fps 源 VMAF 掉到 50.5（§1.5） |
| 码率上限（cap，防止 2000k→4000k） | `capBppf` | `0.10` | `-maxrate {cap}k -bufsize {2cap}k`，`cap = min(源码率, capBppf × w × h × fps)` | §1.7：低 bppf 三组被拉回，中高六组干扰 ≤0.011 |
| 音频编码（能直通就直通） | `audioEncoder` | `copy`，回退 `aac` | `-c:a copy` 或 `-c:a aac -b:a {min(128k,源音频码率)}k` | `build_args():261-270` |
| 音频码率上限 | `audioBitrateKbps` | `128` | `-b:a {v}k` | 同上 |
| 输入流选择 | —（固定） | 首视频 + 可选首音频 | `-map 0:v:0 -map 0:a:0?` | 避免多路音轨 / 字幕流混入 |
| 线程数 | —（引擎定值） | `transcode_threads_per_job()` | `-threads N -filter_threads 1` | `build_args():242-245`；与播放槽预算一致 |
| 预检起点 / 时长 | `precheckStartSec` / `precheckSec` | `30` / `20` | `-ss 30 -t 20`（仅预检片段，全片编码不加） | §1.7 全部实测口径 |
| 无损换容器（REMUX 分支） | —（自动） | 容器不可播时 | `-map 0 -c copy -movflags +faststart` | item 488：0.18s、2440→2440 帧逐帧无损 |
| 全片解码校验 | —（恒开） | 开 | `ffmpeg -v error -i {out} -f null -`（校验，不产出文件） | §3.7 A① |
| 质量闸门测量 | —（恒开） | 开 | `-lavfi "[0:v][1:v]libvmaf"` / `"[0:v][1:v]ssim"`（校验） | §3.7 A④ |
| 输出落点 | —（固定） | 库根 `.play.mp4` | `{out}.part` → 原子 rename | §3.4；禁止写 `transcode/` / `proxies/` |

#### B 组 · 闸门与调度参数（**非 FFmpeg 参数**，中文说明仍逐项可配）

| 中文说明 | 配置键 | 默认 | 作用 / 依据 |
|---|---|---|---|
| 每像素每帧比特阈值（低于此值直接不压，免预检） | `bppfKeep` | `0.07` | §1.7：`<0.07` 四组全不该压，分界无交叉 |
| 收益闸门（产物/源 上限） | `maxRatio` | `0.75` | §0 #1'：省 ≥25% 才允许压缩 |
| VMAF 下限 | `minVmaf` | `93` | §1.5：CRF28 为 91.6 可见劣化；`≥1150/lo` capped 92.3 被拦 |
| SSIM 下限 | `minSsim` | `0.99` | §1.5：CRF22 为 0.9938 |
| 产物码率硬断言 | `enforceCap` | 开 | §1.7 结论 3：`-maxrate` 是 VBV 局部上限，须实测平均码率 ≤ 源 |
| 观察窗口天数 | `windowDays` | `7` | §3.7 B：窗口内播放打点，出错自动回滚 |
| 后台并发 | `concurrency` | `1` | 体积倒序串行，峰值只增单条（§3.6） |
| 排序策略 | `order` | `size_desc` | 磁盘不先涨 15 GiB（§3.6） |
| 原档清理总开关 | `pruneEnabled` | **关（默认）** | 用户裁定「可清理但不即时」；可随时关停 |
| 隔离区保留天数 | `quarantineDays` | `30` | §3.7 D：≤10 条/批复核，可一键恢复 |
| 策略总开关 | `enabled` | **关（默认）** | 未启用时不自动入队、不生成任何产物 |

#### C 组 · 档位表键

`profiles: Record<band, { tier, crf, capBppf, maxHeight?, fpsMode? }>` + `custom: Record<band, Params>`，
落 `app_setting` 的 `retention.config`（JSON），由 `GET/PUT /api/media/retention/config` 读写。

### 3.12 分辨率 × 码流档位表（推荐 / 高一点 / 低一点 / 自定义）

**分带口径**：按**短边** `min(w,h)`（§1.2，竖屏不误判）。`cap` 上限按
`capBppf × w × h × fps` 现算，**表中 Mbps 只是 30fps 典型分辨率的示例**，实际取现场 `ffprobe` 的 fps，
且再与源码率取 `min`（§3.3）。

| 短边带 | 典型分辨率 | 档位 | 中文说明 | CRF (`-crf`) | capBppf | cap 上限示例 @30fps |
|---|---|---|---|---|---|---|
| ≤480p | 480×854 | **省空间（低一点）** | 体积最小，画质仍过闸门 | 25 | 0.08 | 0.99 Mbps |
| ≤480p | 480×854 | **推荐** | 视觉无损甜点 | 22 | 0.10 | 1.23 Mbps |
| ≤480p | 480×854 | **高画质（高一点）** | 更清晰，体积相应更大 | 20 | 0.14 | 1.72 Mbps |
| 720p | 720×1280 | **省空间（低一点）** | 省得最多，VMAF≈94 | 25 | 0.08 | 2.21 Mbps |
| 720p | 720×1280 | **推荐** | 实测 cap 2764k、比率 0.316–0.529 | 22 | 0.10 | 2.76 Mbps |
| 720p | 720×1280 | **高画质（高一点）** | 细节优先 | 20 | 0.14 | 3.87 Mbps |
| 1080p | 1080×1922 | **省空间（低一点）** | 省得最多，VMAF≈94 | 25 | 0.08 | 4.98 Mbps |
| 1080p | 1080×1922 | **推荐** | 实测 cap 6227k、比率 0.434–0.585 | 22 | 0.10 | 6.23 Mbps |
| 1080p | 1080×1922 | **高画质（高一点）** | 细节优先，仍受 `min(源码率)` 约束 | 20 | 0.14 | 8.72 Mbps |
| ≥1150p | 1152×2048 | **省空间（低一点）** | 大分辨率先验预检 | 24 | 0.09 | 6.37 Mbps |
| ≥1150p | 1152×2048 | **推荐** | 实测 cap 5440k（该样本 fps 非 30）、比率 0.577 | 22 | 0.10 | 7.08 Mbps |
| ≥1150p | 1152×2048 | **高画质（高一点）** | 细节优先 | 20 | 0.14 | 9.91 Mbps |
| 每带 | — | **自定义** | 用户自行配置，见下 | 14–34 | 0.05–0.20 | 现算 |

自定义行可填：`crf`（14–34）、`capBppf`（0.05–0.20）、`maxHeight`（≤ 源高）、
`fpsMode`、`minVmaf`、`maxRatio`、`speedPreset`；保存前命令预览显示将生成的 argv。

**三条硬约束（防止档位变成「无效但浪费空间」）**：

1. **档位只提供参数，不承诺收益**。CRF25 / CRF20 的「产物/源」在 9 组交叉实测里**没有逐档数据**
   （§1.5 只有 1080p 单样本的 CRF22/25/28）；任何档位都必须过 §3.2 的逐条 20s 预检 +
   §3.3 双闸门，不达标即 KEEP、零产物字节。**表里的 Mbps 是 cap 上限，不是目标码率**。
2. **cap 永远取 `min(源码率, 预算)` ⇒ 低码率源不可能被放大**。这是「2000k 弄成 4000k」的结构性防线，
   再加上产物实测平均码率硬断言（§1.7 结论 3：`-maxrate` 单独不足以证明）。
3. **分辨率 / 帧率只降不升**。`maxHeight > 源高` 或 `fpsMode=cap30` 且源为 60fps 时，
   配置保存即 422 并给出中文原因，不让错误状态可表达。

### 3.13 端点契约与「按钮 / 画面 → 接口」映射

**新增 7 个端点**（全部 `/api/media/retention/...`，注册于 `orig-daemon/src/routes.rs:2430-2490` 媒体路由表）：

| 方法 | 端点 | 语义 |
|---|---|---|
| GET | `/api/media/retention/config` | 只读：总开关、A/B/C 三组参数、档位表（含自定义） |
| PUT | `/api/media/retention/config` | 写：白名单字段，非法/空/越界 422（附中文原因） |
| GET | `/api/media/retention/status` | 只读聚合：各状态条目数、已省字节、待压队列、窗口内条数、磁盘峰值 |
| GET | `/api/media/retention/assets?scope=active\|all\|quarantine` | 只读资产列表；默认 `active`，带 `limit/offset` |
| POST | `/api/media/retention/scan` | 存量按体积倒序补压（幂等入队） |
| POST | `/api/media/retention/assets/:id/keep` | 立即保留原档，取消该条删除计划 |
| POST | `/api/media/retention/assets/:id/restore` | 隔离区恢复到源并回滚播放源 |

**复用现有端点 + 按钮映射**（`TranscodePanel.tsx` 现有调用点 L102-274）：

| 画面 / 按钮 | 接口 | 来源 |
|---|---|---|
| 进入转码页 · ffmpeg 就绪检查 | `GET /api/tools/ffmpeg`（`fetchTgTools`，L102） | 现有 |
| 进入转码页 · 任务列表 / 1.5s 进度轮询 | `GET /api/media/transcode/jobs?kind=all`（`fetchTranscodeJobs`，L128） | 现有 + `kind` 参数 |
| 进入转码页 · 并发徽标 | `GET /api/media/transcode/queue`（L137） | 现有 |
| 进入转码页 · 策略条指标 | `GET /api/media/retention/status` | **新增** |
| 进入转码页 · 档位表 / 参数面板 | `GET /api/media/retention/config` | **新增** |
| 模式切换「格式转换 / 留存策略」 | 纯前端 state，零 HTTP | — |
| 选择档位 / 改任一参数 / 自定义 | 纯前端 state + `previewRetentionCommand()` 刷新命令预览，零 HTTP | 仿 `previewCommand()` |
| 「保存策略」 | `PUT /api/media/retention/config` | **新增** |
| 「扫描全库」 | `POST /api/media/retention/scan` | **新增** |
| 「选择素材」弹窗列表 | `GET /api/media/items`（`listMediaItems`，L180） | 现有 |
| 「加入队列」/「立即压缩这条」 | `POST /api/media/transcode/jobs`，body 带 `kind:'retention'`（`createTranscodeJob`，L197） | 现有 + `kind` |
| 任务行「取消」 | `POST /api/media/transcode/jobs/:id/cancel`（L215） | 现有 |
| 任务行「重试」 | `POST /api/media/transcode/jobs/:id/retry`（L231） | 现有 |
| 任务行「移除」 | `DELETE /api/media/transcode/jobs/:id`（L222） | 现有 |
| 「清空已结束」 | `POST /api/media/transcode/jobs/clear-finished?kind=<当前筛选>`（L240） | 现有 + **`kind` 必传**（D14） |
| 任务筛选「全部 / 转换 / 留存」 | `GET /api/media/transcode/jobs?kind=...` | 现有 + `kind` |
| 资产列表「保留原档」 | `POST /api/media/retention/assets/:id/keep` | **新增** |
| 资产列表「恢复」 | `POST /api/media/retention/assets/:id/restore` | **新增** |
| 资产列表「重试」 | `POST /api/media/transcode/jobs/:id/retry` | 现有（复用任务动作，不新增端点） |
| 完成即时通知 / 状态刷新 | SSE 事件 `retention`（`subscribeEvents`）→ 触发一次 `GET .../jobs` | **新增事件名**，不承载状态真源 |
| 命令预览 | 纯前端 `previewRetentionCommand()`，零 HTTP | 仿 `previewCommand():300-331` |

一动词一端点；实时读端点只读；非法/空 422；差异走 `?kind=` / `?scope=` 参数不靠新增 URL；
响应不含可执行路径以外的本机绝对路径。

### 3.14 UI 契约与 data-testid（视觉原型在对话内内联渲染）

**v5 落点变更**：全部配置从转码页拆出，落设置页 `plugins` 分区（`data-sec="plugins"`），
由共通页面模板的 `form` 布局渲染；转码页按 `PageTemplate` 重设计为与下载页同款的任务流列表。
依据：用户 2026-11-08 裁定 + `docs/design/decisions/plugin-page-template-and-transcode-redesign-2026-11-08.md`；
承接档 BUG-848 / BUG-849。**不新增一级导航**（BUG-314），`SETTINGS_SECTIONS` 六项不动。

**转码页（重设计后只三段）**：

1. ContextBar 四件套：`page-title` 恒在；主操作「选择素材」；次级信息 = 并发读数；过滤 = 任务筛选
   （全部 / 格式转换 / 留存）。
2. 任务流：`VirtualList` + 通用 `TaskRow` + `Badge`（状态 / `kind`）+ `Progress` + 行内 `Button`
   + `SelectionBar`；与下载行逐项 `getComputedStyle` 等值。
3. 空态 / 错误态 / 不可用 banner + **一个「设置」入口按钮**。页面内不再有参数表单、预设按钮、
   档位表、命令预览、版本路径、资产列表。

**设置页 `plugins` 分区（`form` 布局，全部落 `app_setting`）**：

1. 策略条：总开关 + 四格指标（已省 / 已压条目 / 观察窗口内 / 待压）+「扫描全库」+ 不可用 banner。
2. 档位表：§3.12 的四带 × 三档 + 每带自定义行；每格显示中文说明、CRF、capBppf、cap 上限。
3. 参数面板：§3.11 A/B 两组逐项中文说明 + 控件 + hint；改动实时刷新命令预览。
4. 命令预览：`previewRetentionCommand()` 结果（含新增关键帧间隔参数）。
5. 资产 / 出处列表：标题、原 `item_id`、TG 出处、体积对比、状态徽标、`保留原档` / `恢复` / `重试`。

**配置持久化**：`app_setting` 的 `retention.config`（`store.rs:2557-2583`），替换
`TranscodePanel.tsx:75-78` 的组件局部 `useState`（D13「预设不可持久化」一并解决）。

| testid | 用途 |
|---|---|
| `transcode-retention-strip` / `transcode-retention-enabled` | 策略条根 / 总开关 |
| `transcode-retention-metrics` / `-saved` / `-count` / `-window` / `-pending` | 四格指标 |
| `transcode-retention-scan` / `transcode-retention-banner` | 扫描全库 / 不可用 banner |
| `transcode-mode-convert` / `transcode-mode-retention` | 模式切换 |
| `transcode-retention-profiles` / `transcode-retention-profile-${band}-${tier}` | 档位表 / 每格 |
| `transcode-retention-custom-${band}` | 每带自定义行 |
| `transcode-retention-crf` / `-cap-bppf` / `-bppf-keep` / `-min-vmaf` / `-min-ssim` / `-max-ratio` | 闸门参数 |
| `transcode-retention-max-height` / `-fps-mode` / `-speed-preset` / `-audio` | 编码参数 |
| `transcode-retention-window-days` / `-concurrency` / `-prune-enabled` / `-quarantine-days` | 调度参数 |
| `transcode-retention-command` / `transcode-retention-save` | 命令预览 / 保存策略 |
| `transcode-queue-filter-all` / `-convert` / `-retention` / `transcode-job-kind-${id}` | 筛选 / 行徽标 |
| `transcode-retention-assets` / `-asset-${id}` / `-status-${id}` | 资产列表 |
| `transcode-retention-keep-${id}` / `-restore-${id}` / `-retry-${id}` | 资产动作 |

全部新增 testid 须登记 `docs/audit/module-surfaces.md`（`audit_surfaces.py --check` 门禁）与
`docs/standards/ui-entries.md`（`check_ui_entries.py`，P8/P9）；本轮为**新增**，不删改既有 testid，
无需扫验脚本迁移（BUG-604 规则：删/改才需全量 `grep -rl`）。
i18n 新增 `transcode.retention.*` 中英键。**取不到 ≠ 没有**：`/status` `/assets` `/config` 失败时
保留 last-known + 直出原因 banner + 续轮，不渲染成「0 条 / 默认档位」。

**testid 命名保持不变**（`transcode-retention-*` 等前缀沿用），仅渲染位置由转码页迁到设置页；
`docs/audit/module-surfaces.md` 的**位置列**同步更新。因**不删不改**任何 testid，无需按
BUG-604 规则全量迁移验收脚本；但共通模板 S3 若放宽 `ViewId` 涉及导航 testid，仍须先
`grep -rl` 全量再迁移。新增 `keyframeIntervalSec` 的 UI 面登记同上（BUG-850）。

### 3.15 验收脚本与反向变异

| 脚本 | 位置 | 断言 |
|---|---|---|
| `verify_bug847_retention_encode.py` | `download-engine/verify/` | bppf 计算、cap 参数、产物实测码率/分辨率/帧率、双闸门、库根相对路径、provenance 非空 |
| `verify_bug847_retention_events.py` | `download-engine/verify/` | `ItemIngested` → 自动入队、`RetentionJobFinished` 广播、SSE 名一致、**模块依赖方向静态检查**（§3.9 判据） |
| `verify_bug847_retention_plugin.cjs` | `tauri-shell/verify/` | 真实栈 CDP：模式切换、档位表渲染、参数→命令预览真绑定、保存后重挂载仍保留（持久化）、`kind` 徽标与筛选、`clear-finished` 不误清跨类、事件即时刷新、不可用 banner、跳过区间/连播/倍速回归 |
| `verify_bug847_retention_gates.cjs` | `tauri-shell/verify/` | 删源后不重下、窗口内损坏自动回滚、隔离区恢复、资产出处可追 |

登记 `tauri-shell/verify/MANIFEST.md`（S2，域 `plugins+engine+playback`）；端口一律
`_lib_endpoints.cjs::resolve()`，禁止硬编码；点击只准 testid。

**反向变异（每条须判红，禁恒绿）**：

编码链（沿用 v3）：① 去掉 `-maxrate` ⇒ 1080/lo 产物 3.40 > 源 2.47 必红；
② `scale=-2:1920` ⇒ +80% 体积必红；③ 恢复 `-fpsmax 30` ⇒ 60fps 源帧数不符必红；
④ 放宽收益闸门到 0.95 ⇒ 低 bppf 层生成产物必红；⑤ 缺 provenance 仍允许删源必红；
⑥ 产物损坏不回滚必红；⑦ 写 `transcode/` 或 `proxies/` 必红。

插件与解耦（本轮新增）：⑧ 改 CRF 但命令预览不变 ⇒ 红；⑨ 配置只写 localStorage、重挂载丢失 ⇒ 红；
⑩ `clear-finished` 去掉 `kind` 隔离 ⇒ 误清跨类必红；⑪ 事件生产者出现 `use crate::retention` ⇒ 静态检查红；
⑫ 完成通知承载状态真源（去掉轮询）⇒ SSE 断连后状态丢失必红；⑬ `maxHeight > 源高` 保存返回 200 ⇒ 红；
⑭ 档位表绕过 20s 预检直接全片编码 ⇒ 红；⑮ `GET /config` 失败渲染成默认档位 ⇒ 红。

## 4. 对「10 分钟 500M」的直接回答

item 2086（590s / 516.2 MiB / 7.35 Mbps / HEVC·mov / 1920×1080 / 30fps）：
`bppf = 7.35e6 / (2073600 × 30) = 0.118` ⇒ ≥0.07，进 20s 预检。
按同带同层实测（1080p / ≥6 Mbps，capped 比率 0.434，VMAF 95.6）：

| 链路 | 稳态占用 | 画质 |
|---|---|---|
| 现状（源 + 预烤代理 137 MiB） | 653 MiB，两份 | 代理 1.80 Mbps / VMAF 92.5 |
| v1 零转码（方向错误） | 516 MiB，一份 | 等于不省空间 |
| **v4 COMPRESS（推荐档）** | **约 224 MiB，一份** | VMAF ≈95.6 视觉无损，分辨率/帧率不降 |

- v2 曾写「140–160 MiB」，那是把 720p 单样本比率 0.273 套到 1080p 的结果；**修正为约 224 MiB
  （省约 57%）**。这个修正是用户质疑 1 的直接产物。
- 全库稳态 46.41 → **30.34 GiB**（省 16.07 GiB / 34.6%）；体积倒序串行，磁盘不先涨 15 GiB。
- 代价：后台 3.5–4.5h @3 槽 CPU、一次有损但视觉无损的重编码、7 天窗口内双份。

## 5. 分阶段落地

| 阶段 | 后端 | 前端 | 前置 |
|---|---|---|---|
| 0 | 真实 WebView2 运行时能力探针落库（**非硬前置**：产物统一 H.264 MP4） | 无 | — |
| 1 | `DomainEvent` 契约 + `AppState.domain_events` + 两个生产者 + `events_bridge` | SSE 白名单加 `retention`；`subscribeEvents` 消费（仅触发刷新） | — |
| 2 | `retention.rs` 编码链 + bppf 决策 + cap 三层 + 预检 + `kind`/`asset_id` 迁移 + `supervise` 分流 | 转码页任务流按 `PageTemplate` 渲染 + `kind` 徽标/筛选 + `clear-finished` 参数隔离；**档位表/参数/命令预览改落设置页 `plugins` 分区** | 阶段 1 + 计划 S0/S1/S2（模板与设置分区） |
| 3 | 双入口建表（D7）+ 去重（D4）+ `/raw` 透明回落 + 预烤闸门（D6）+ 7 个端点 + 关键帧间隔/faststart | 设置页策略条指标、资产列表、保留/恢复/重试、i18n、testid 台账（位置列） | 阶段 2 + 计划 S2 |
| 4 | §3.7 校验窗口 / 隔离区 / 删源（默认关） | 统计展示、隔离区恢复 | 阶段 3 稳定后 |

**播放链前端零改动**：`MediaViewer.tsx:445,934` 与 `VideoPlayer.tsx:1489-1517` 不动 ——
选源由后端 `resolve_playable_bytes()` 让 `/raw` 在删源后透明回落到产物，`mediaItemUrl()` 仍是 `/raw`，
跳过区间 seek 变换、连播、倍速、雪碧图全部不动。

**UI 硬前置（v5 新增）**：阶段 2/3 的前端施工必须晚于
`plugin-page-template-and-transcode-redesign-2026-11-08.md` §6 的 S0/S1/S2
（共通页面模板 + 转码页重设计 + 设置拆出）。后端阶段 0/1 与模板可并行设计，但
**不先落转码页 UI 代码**，避免两个版本的面板打架（BUG-848 / BUG-849）。

验收硬判据除 §3.15 外，还包括：跳过区间 seek 变换、连播、倍速、雪碧图回归全绿；
`/raw` 或产物首帧/seek/1x/2x/4x 不劣于 BUG-847 矩阵；「残留 = 0」（临时 `.part`、
孤儿代理、`superseded` 产物、过期隔离文件全部清理）；S1 `smoke.cjs` 必跑。

## 6. 待拍板项（统一由计划文档给出，本档不另立）

本档的施工批准与「模板 + 转码页重设计」是**同一个决定**，不设两条待拍板。
唯一待拍板项见 `docs/design/decisions/plugin-page-template-and-transcode-redesign-2026-11-08.md` §8
（三段式：因果 / 处置 / 请求），选项为「批准按 S0→S5 整体施工（含模板重设计与留存压缩）」或
「仅批准 S0→S2（模板 + 转码页 + 设置），留存压缩暂缓」。

本档保留的施工约束（批准后才生效）：`DomainEvent` 契约 + 广播总线（模块零 import）；
`kind` 分流复用转码任务队列与进度；bppf <0.07 直接 KEEP、≥0.07 逐条 20s 预检；
`medium`/CRF22 + 0.10 bppf cap + 产物实测断言 + 双闸门；短边带 × 3 档 + 自定义落 `app_setting`；
体积倒序串行；「转码→校验→7 天窗口→二次校验→隔离区→删源」；provenance 永久保留；
播放链前端零改动；不新增一级导航；源清理开关默认关可随时停。

## 7. 影响面（落地时必查）

`content_hash` / `file_path` / `playable_path` / `absolute_path`、库根派生与存量迁移、
**两套建表入口（D7）**、`transcode_job` 加列与增量迁移链（`store.rs:1224+`）、
`clear_finished` 的 `kind` 隔离（D14）、`SseEvent` 变体与前端 7 项白名单（D15）、
`AppState::new` 内部初始化（不改签名，避免波及 20+ 构造点）、剧集-条目映射、
`media_episode_source`、`bytesPresence` 与缓存清理链、导出兼容 orig-studio-ee 上传链、
`ItemFormat` 增补 fps/bitrate（D9）、`isBrowserNativePlayable` → 产物优先、
`playback-window` 预烤闸门（D6）、`transcode_job` 与格式转换插件产物收编（D10）、
QUARANTINE 与转码页开关、i18n 键、`docs/audit/module-surfaces.md` 与
`docs/standards/ui-entries.md` 两份 testid 台账、MANIFEST/S2 验收脚本（新增 verify 必须登记）。
