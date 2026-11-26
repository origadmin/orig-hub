---
status: draft
topic: delivery
module: engine+shell
date: 2026-11-26
decided-by: 待用户裁定（AI 设计提案；方向来自用户 2026-11-26「一次做完」裁定）
decided-at: —
landed-in: 本文（打包配置 / 界面 / 插件集成的设计提案；不改产品代码，不改字节真源）
superseded-by: —
scope: `.ohc` 从「打包配置 → 执行引擎 → 播放 → 界面」的端到端设计；补齐单按钮之外的基础设置、1000 集短视频容量呈现、补档/重编码替换入口、插件是否必需/未安装降级/命令集成
enforced-by: 改 `TranscodePanel.tsx` / `MediaViewer.tsx` / `transcode.ts` / `routes.rs` 的 OHC 打包与插件链前，先对齐本文 §4–§8；字节语义仍以 `docs/standards/ohc-format.md` 为唯一真源
ref: docs/standards/design-doc-standard.md §4（14 章模板）；docs/standards/dialog.md（浮层关闭契约）；docs/standards/page-structure-standard.md（标题/动作预算）；docs/standards/style.md（尺寸）；docs/design/specs/feature-plugins.md；docs/PLUGIN_DEV_GUIDE.md；docs/design/decisions/ohc-fast-insert-evaluation-2026-11-26.md
---

# OHC 打包配置 · 界面 · 插件集成设计（2026-11-26）

## 0. 一屏速查（我要查 X → 去哪）

| 我要… | 章节 | 拿到什么 |
|---|---|---|
| 看为什么现在「只有格式，没有界面」 | §1 | 现状取证：已实现 / 空缺 / 插件真源逐项对照 |
| 分清「设置项」和「文件字段」 | §2 | 术语映射表；作业参数不进 `.ohc` 的判据 |
| 定打包对话框里到底有哪些设置 | §4 | 字段表 + 默认值 + 是否入文件 + 配置对象草图 |
| 画界面与交互 | §5 | 五步流程、组件表、浮层契约、状态机、每集行动作 |
| 决定要不要插件、插件没装怎么办 | §6 | 不强制；可用引擎发现、未安装降级、失败不静默回退 |
| 看插件命令怎么接进来 | §6.5–§6.11 | 完整派发链：能力协商、请求/响应 v1、binary/service/内置三路、超时取消与失败矩阵 |
| 看多视频如何统一、能否读 `.ohc` 内码流 | §4.4 / §4.5 | `OhcRangeProbe` 读 payload 实测；统一 profile + 动态码流 CRF/VBV |
| 看统一化是绝对项还是可选项、各有什么优缺点 | §4.6 / §13 待确认 5 | 不统一不会播不了但结果不可控；推荐 B「默认强制 + 显式可关」 |
| 看播放到界面如何串起来 | §7 | 端到端链路与刷新模型 |
| 看接口与后端落点 | §8 / §9 | 端点表、文件落点、证据行号 |
| 看怎么验收 | §10 | P1–P12 可反向证伪判据 |
| 看「一次做完」怎么排 | §12 / §13 | 四条并行工作流 + 三个具体数值待确认 |

---

## 1. 触发与现状取证

> 用户原话（2026-11-26）：「最后核心设计没有完善. 打包整部只有一个按钮,连基础的格式,标准,定义,设定,清晰度,码流等等设置全部没有. 是否需要插件支持,插件没安装怎么办? 插件命令如何集成等等,具体的全部没有. 当前ohc格式可能没问题了,但是从播放到界面,除了格式,其他都是空的.」

| 维度 | 现状 | 证据 |
|---|---|---|
| 字节格式 | schema=3 规格已成型（64 B 头 + 80 B 记录 + 完整可播 payload），schema=2 只读兼容 | `docs/standards/ohc-format.md §2–§5` |
| 快捷插入 / 替换 | 方向已裁定为「补 + 修 + 一次做完」，具体数值尚未确认 | `decisions/ohc-fast-insert-evaluation-2026-11-26.md §11` |
| 打包入口 | 只有 `TranscodePanel.tsx` 的创建按钮；无配置浮层、无逐集设置 | `tauri-shell/src/domains/plugins/TranscodePanel.tsx`、`src/api/transcode.ts:330-340` |
| 转码执行 | hub 内置 ffmpeg 直接 spawn；ffmpeg 注册为 binary 插件仅做身份/探测，无插件承担 transcode/remux | `download-engine/crates/orig-media/src/transcode.rs:1303-1317`；`routes.rs:1794-1804` |
| 插件能力 | manifest 有 `provides`（tasks/health/control/resolver）、`capabilities/<cap>.json`、`actions[]`、通用代理 `/api/plugin/:id/*`；**没有 transcode/remux 能力名** | `orig-daemon/src/plugins.rs:40-79,349-382`；`routes.rs:3374-3480`；`PLUGIN_DEV_GUIDE.md:123-135` |
| 插件未安装 | 已有模式：二进制未装显示安装按钮；ffmpeg 未就绪禁用按钮 + 处置框；停插件/代理 409 | `SettingsPanel.tsx:110-120,228-258,305-311`；`TranscodePanel.tsx:248-258,444,508-553`；`routes.rs:3287-3292,3398-3400` |
| 播放链路 | `/ohc/meta` → 集列表 → `/ohc/segment` Range → 原生 `<video>`；`ended` 连播、`error` 兜底 | `docs/design/specs/feature-ohc.md §3/§9`；`ohc-format.md §5.6` |
| 入库面信息化 | 缺每集技术信息行、清晰度/码流展示、覆盖标记、替换入口 | `feature-ohc.md §5/§6` 现状；`decisions/ohc-capability-evaluation-2026-11-26.md §10` |

**结论**：不是格式没做完，而是「作业配置 + 界面 + 执行引擎调度」三层没有设计。本文补这三层，并把它们与已经成型的字节真源对齐。

---

## 2. 边界、真源与术语

### 2.1 真源分工

- **字节/字段唯一真源**：`docs/standards/ohc-format.md`。本文不复制字节表，只说「设置项如何变成记录里的实测值」。
- **插件共通规格**：`docs/design/specs/feature-plugins.md`；作者入口 `docs/PLUGIN_DEV_GUIDE.md`。本文只增补 `transcode`/`remux` 两个能力名的契约，不改插件生命周期。
- **UI 标准**：浮层关闭契约 `docs/standards/dialog.md`（禁止点框外关闭、必须 Esc、可见显式关闭、未保存确认）；标题与动作预算 `page-structure-standard.md`；几何与字号 `style.md`；区域术语 `ui-regions.md`。
- **播放纪律**：播放只有一个入口；浏览面带播放、入库面零播放；`error` 必须兜底跳过，不得纯 `ended` 链。

### 2.2 用户用词 → 工程字段映射（避免「格式/标准/定义」各说各话）

| 用户用词 | 工程落点 | 写入 `.ohc` 吗 | 说明 |
|---|---|---|---|
| 格式 | `container_format`（mp4/webm/mkv/ts/other） | ✅ 写**实测**值 | 指封装容器，不是编码 |
| 标准 / 定义 | `video_codec`（H.264/H.265/AV1/…）+ `video_profile` + `pixel_format` + `bit_depth` | ✅ 写实测值 | 记录无 `level` 槽；若必须存 level，属字节修订，见 §13 待确认 1 |
| 设定 / 预设 | `Preset{container,strategy,codec,profile,crf,bitrate,fps,audio}` | ❌ 不写文件 | 这是**作业输入**；文件只写执行后的事实。业务/作业参数不进自包含容器 |
| 清晰度 | `width` / `height`（实测）+ 预设目标（480p/720p/1080p/源/自定义） | ✅ 实测值；❌ 目标预设 | 预设只影响编码器，不作为文件事实 |
| 码流 | `bitrate_kbps`（视频+音频总平均码率，实测） | ✅ 总值；分码率待 §13 待确认 1 | 若选 L2 重编码，UI 要能设目标码率与上限；文件只记实际产出 |
| 执行引擎 | 内置 ffmpeg 或插件 `id`（manifest） | ❌ 不写文件 | 引擎名属作业配置，不应变成媒体事实 |
| 补 / 修 | 插入记录 / 替换记录指向 | ✅ 记录与 payload | 见快捷插入评估档 §5.4/§5.7 |

---

## 3. 用户目标与四类场景

| 场景 | 用户动作 | 输出 | 对应设计 |
|---|---|---|---|
| S1 整部打包 | 选整季/整部 → 设格式/清晰度/码流 → 执行 | 一个 `.ohc`，id 稳定 | §4/§5/§7 |
| S2 补档插入 | 在已有合集选位置 + 选媒体项 → 插入 | 同 id，`episode_index` 重编号，旧 payload 不动 | §5.5、快捷插入评估档 §5.4 |
| S3 重编码替换 | 对第 k 集选「替换」→ 选 L2 + 新参数 → 执行 | 同 id、同 `episode_index`，新 payload 追加，旧留空洞 | §5.5、快捷插入评估档 §5.7 |
| S4 1000 集短视频 | 批量选 1000 项 → 默认策略执行 | `record_capacity=2048`（160 KiB 索引），不扩容 | §4.3、快捷插入评估档 §5.8 |

**界面面（surface）纪律**：S1–S4 的打包浮层属于**入库面**，零播放按钮；合集打开后的剧集列表属于**浏览面**，每集带播放。两者不得混用同一套动作集。

---

## 4. 打包配置模型（作业参数）

### 4.1 分组字段表

| 分组 | 字段 | 取值 | 默认 | 写入 `.ohc` | 备注 |
|---|---|---|---|---|---|
| 输入 | `series_id` / `seasons` / `episodes` / `parts` | 多选；`part=0/1/2` | 全选当前剧集 | ❌ | 一集恒一行；显式编号撞号禁止静默删集重排 |
| 输入 | 源探测结果 | 容器/编码/尺寸/时长/大小/音轨风险 | 只读展示 | ✅ 实测值 | 取自 `routes.rs::ffprobe_format`（约 8377，10 s 超时）→ `extract_format`（约 8253）；禁止 `canPlayType`/扩展名白名单 |
| 输出 | `id` / `output_path` | `id` 合法字符；路径走 `Store::download_root()` | 自动生成 | 文件名即 id | 禁止 `config.download_dir` 直拼 |
| 容器 | `container` | `auto` / `mp4` / `webm` / `mkv` | `auto`（原样复制） | ✅ `container_format` | `auto` 不触发重编码 |
| 统一化 | `normalize` | `true` / `false`（`false` 只能从「原样归档」高级模式进入） | **`true`（创建时强制，关闭需二次确认）** | ❌ | 口径取舍见 §4.6；开启后所有集必须走同一 profile，`L0` 仅在关闭统一化或全部源已一致时允许 |
| 策略 | `strategy` | `L0` 原样复制 / `L1` `-c copy` remux / `L2` 重编码 | `normalize=true` 时 `L2` | ✅ 产出事实 | `L0` + 统一化互斥；`L1` 只能在源参数本就一致时用于换封装 |
| 清晰度 | `resolution_preset` / `uniform_frame` | `source` / `480p` / `720p` / `1080p` / `custom(w,h)`；`uniform_frame` = 严格同尺寸（缩放+补边） / 仅统一高度 | `source` + 严格同尺寸 | ✅ 实测 `width/height` | 目标预设不写文件；算法见 §4.5 |
| 码流 | `rate_control` / `vbv_max` / `vbv_buf` | `crf`（动态码率）/ `abr` / `capped`；上限与缓冲按 kbps | `crf` + 上限 = 目标×1.5、缓冲 = 目标×2 | ✅ 实测 `bitrate_kbps` | 动态码流 = 恒定质量、码率随内容变化；VBV 上限防尖峰；分码率字段见 §13 |
| 帧率 | `fps` | `source` / `24` / `30` / `60` / 自定义 | `30`（统一化开启时） | ❌（记录无槽） | 需要入文件则同 §13 |
| 音频 | `audio_codec` / `sample_rate` / `channels` / `audio_bitrate` / `loudnorm` | 枚举 + 数值；响度归一化开关 | `aac` / `48000` / `2` / `128 kbps` / 关 | ✅ 实测值 | `audio_risk` 必须真探测；响度归一化当前仓库未实现，见 §4.5 |
| 逐集覆盖 | `overrides[k]` | 任意上述字段的子集 + `inherits=true` 标记 | 继承全局 | ✅ 每集记录独立 | 列表显示「覆盖」标记，取消覆盖即回继承 |
| 校验 | `record_capacity` / `flags.bit1` / `flags.bit2` / 崩溃安全档 | 见快捷插入评估档 §11 | 2048 / 开 / 关 / B2（待确认） | ✅ 头字段 | 1000 集不扩容 |
| 引擎 | `engine` | `builtin-ffmpeg` / 已声明 `transcode` 能力的插件 id | `builtin-ffmpeg` | ❌ | 插件不直接写 `.ohc`，只交回产物 |

### 4.2 配置对象草图（应用状态/任务表，不进文件）

```json
{
  "series_id": 42,
  "selection": { "seasons": [1], "episodes": "all", "parts": [0] },
  "output": { "id": "auto", "capacity": 2048 },
  "defaults": {
    "normalize": true,
    "container": "mp4", "strategy": "L2",
    "resolution": "source", "uniform_frame": true,
    "fps": 30,
    "rate_control": { "mode": "crf", "value": 23, "vbv_max_kbps": 4500, "vbv_buf_kbps": 9000 },
    "audio": { "codec": "aac", "sample_rate": 48000, "channels": 2, "bitrate_kbps": 128, "loudnorm": false },
    "engine": "builtin-ffmpeg"
  },
  "overrides": { "9": { "rate_control": { "crf": 20 } } },
  "verify": { "index_checksum": true, "media_checksum": false, "crash_safety": "B2" }
}
```

> 这份对象存在**任务表/应用状态**，不是 sidecar 索引；它不参与 `.ohc` 的字节布局，也不破坏单文件自包含。

### 4.3 容量呈现

- 打包前预估：集数 → 推荐 `record_capacity = min(next_power_of_two(集数×2), 1_000_000)`；1000 集显示 2048 槽 / 160 KiB。
- 执行后展示：实际 `item_count`、`payload_length`、`index_checksum` 状态；不展示引擎名或预设（它们不在文件里）。
- 追加/替换使 `item_count` 逼近容量时，提前提示「扩容重建」，不静默溢出。

### 4.4 码流字段能否直接读取 `.ohc` 内的视频数据

**能，但当前没有现成入口，需要新增 `OhcRangeProbe`。** 先澄清两件事：

- `.ohc` payload 装的是**完整可播媒体容器**（MP4/WebM），不是裸 H.264/AV1 基本流。要读的是容器里的 `streams[].bit_rate` / `width` / `height` / `codec_name`，不是去解 NAL。
- 记录里的 `bitrate_kbps` 是**实测值**，不能从头部或记录里「读出来当真值」；要验证它必须对 `[base, base+total)` 的字节真跑一次探测。

现状取证：

| 事实 | 位置 |
|---|---|
| `ffprobe_format(ffprobe, file: &Path)` 只吃**本地路径**，内部是 `ffprobe -show_format -show_streams`，10 s 超时 | `orig-media/src/routes.rs:8377-8381` |
| `serve_local_subrange` 用 `File::open + seek(SeekFrom::Start(base+start)) + read` 流式投递 | `routes.rs:12417,12470-12489` |
| 全仓没有「按绝对偏移读一段字节」的 helper，也没有字节流 probe 入口 | 只读调研确认 |

设计方案：

```rust
pub enum MediaSource<'a> {
    Path(&'a Path),
    OhcRange { path: &'a Path, base: u64, total: u64 },
}

pub trait MediaProbe {
    fn probe(&self, src: MediaSource<'_>) -> Result<FormatJson, ProbeError>;
}
```

- `Path` 分支复用现有 `ffprobe_format`，不改行为。
- `OhcRange` 分支：在作业临时目录里创建**单集临时文件**，用与 `serve_local_subrange` 相同的 `seek + read(take(total))` 原语精确复制 `[base, base+total)`，再调用同一个 `ffprobe_format`，用 RAII guard 在作业结束/失败时删除。
  - 为什么不用 `pipe:0`：MP4 `moov` 可能在文件尾，ffprobe 需要 Seek；管道方案只对头部含元数据的容器可靠，不能作默认。
  - 为什么不建库 demuxer：当前依赖是 CLI ffprobe，没有可注入 `Read + Seek` 的库入口；这是后续可选优化，不是本批前置。
  - 这不是「整部合集物理字节副本」，也不往 `.ohc` 里写任何字节；是**每集短暂提取、用完即删**，必须在 UI 上说明「验证会重读该集字节」。
- `bitrate_kbps` 取值顺序：ffprobe `streams[].bit_rate`（视频+音频求和）→ 缺失时用 `total_bytes × 8 / duration_ms / 1000` 兜底；两者都为 0 才写 0（未知）。
- 调用时机：打包时探测**引擎产物**（此时还没进 `.ohc`，无需 OhcRangeProbe）；替换后校验、导入已有 `.ohc` 的信息行、以及「重新探测」按钮才走 OhcRangeProbe。**播放路径不触发探测**，避免每集开头都多一次磁盘读。

### 4.5 多视频统一化与动态码流设计

用户问题：「视频是多个的，如何统一？不能一个 1080、一个 720；要省空间最好动态码流。」设计如下。

**统一化发生在转码阶段，不发生在播放阶段。** 所有集在写入记录前必须通过同一个 `TranscodeProfile`，最终 `.ohc` 里的 `container_format / width / height / video_codec / audio_codec / sample_rate_hz / channels` 对每集都相同；只有 `bitrate_kbps` 允许随内容变化。

| 维度 | 统一规则 | 默认 | 理由 |
|---|---|---|---|
| 开启 | `normalize=true` 时所有集共用同一 profile | **开** | 用户明确要求不能混分辨率 |
| 目标高度 | 显式 preset → 直接用；`source` → 取全集**最低源高度向下取偶数**（不放大） | `source` | 避免低清集被放大浪费码率，同时消除 1080/720 混杂 |
| 画面尺寸 | `uniform_frame=true` → `scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:(ow-iw)/2:(oh-ih)/2,setsar=1`；否则保留既有 `scale=-2:H` | 严格同尺寸 | 不同宽高比也能同画布，不留不同宽度 |
| 帧率 | 统一到 30 fps；未显式指定时从全集中位数取标准值 `{24,30,60}` | 30 | 避免播放节奏不一致 |
| 音频 | AAC-LC / 48 kHz / 双声道 / 128 kbps，全部集一致 | 开 | 跨内核音轨分歧按 `audio_risk` 单独判，不靠参数猜 |
| 响度 | `loudnorm`（EBU R128，-16 LUFS）两遍归一化 | **关** | 当前仓库无实现；列入后续，默认不阻塞本批 |
| 码率 | **CRF 恒定质量 = 动态码率**，同一 CRF 套用全集；叠加 VBV 上限防尖峰 | CRF 23，上限 = 目标×1.5，缓冲 = 目标×2 | 简单场景少占空间、复杂场景保画质，比 CBR 省空间 |
| 策略冲突 | `normalize=true` 时禁用 `L0`；源参数已全部一致才允许 `L1` | 统一化优先 | 不允许「一集原样、一集重编码」 |
| 逐集覆盖 | 只允许改 CRF 强度；改清晰度/音频/容器必须先关统一化并二次确认 | 受限 | 保住统一化的结果 |

**目标码率参考表**（用于计算 VBV 上限与容量预估，不是强制码率）：

| 目标高度 | 参考 kbps | 2 分钟单集约 | 1000 集约 |
|---|---:|---:|---:|
| 480p | 1200 | ≈ 18 MiB | ≈ 18 GiB |
| 720p | 2500 | ≈ 37 MiB | ≈ 37 GiB |
| 1080p | 4500 | ≈ 66 MiB | ≈ 66 GiB |

CRF 模式下实际值会上下浮动；记录写**实测** `bitrate_kbps`，UI 显示每集实际值而不是目标值。现有 `build_args()` 已有 CRF→`-crf` 与 `scale=-2:{h}`（`transcode.rs:253,257-260`）；本设计新增的是严格画布滤镜、VBV 参数与统一 profile 生成，**不是重写转码器**。

### 4.6 统一化是绝对项还是可选项

#### 4.6.1 不统一到底会不会出问题

**不会必然播不了，但会失去「同一合集表现一致」的承诺。** 分三层看：

| 层面 | 不统一的后果 | 证据 / 判据 |
|---|---|---|
| 播放可用性 | 不必然坏：每条 payload 是独立可播容器，各自 Range 直投 + `ended` 连播；异 codec 切换实测约 40 ms 且不随种类增长 | `playback-delivery-choice-2026-11-09.md §7`；`ohc-format.md §5.6` |
| 播放体验 | 分辨率/宽高比/帧率跳变 → 画面尺寸与节奏不一致；采样率/声道/响度不一致 → 听感跳变；非 faststart MP4 的 4x 掉到 1.5–2.5（统一 remux 后 3.77–3.83） | `ohc-format.md §6 铁律①`；用户原话「不能一个视频1080,一个视频720」 |
| 能力边界 | AC3/EAC3 跨内核分歧、DTS 静默丢声不会因统一而自动消失；不统一时这些差异散布到每一集，靠 `audio_risk` 逐集标记与降级 | `ohc-format.md §5.7` 风险段；`audio_risk` 四态 |
| 工程成本 | 记录仍可存实测值，但 UI / 调度 / 夹具从「一套 profile」膨胀为「每集一套」；替换或追加时容易静默混入不同参数；1000 集的测试矩阵按组合数增长 | 本文 §6.7 统一请求契约、§10 P19–P20 |

**结论**：不统一的代价不是「播不了」，而是**结果不可预期、观感差、支持成本高**。统一化也不是万能——它不能替代逐集真探测和 `audio_risk`。

#### 4.6.2 三种口径对比

| 口径 | 做法 | 优点 | 缺点 | 适用 |
|---|---|---|---|---|
| **A 绝对统一** | `normalize` 恒 `true`；禁用 `L0`；所有集必须 L2 到同一 profile | 结果完全可控；一套 UI / 一套夹具；faststart 与音频参数必然一致；替换不会混参数 | 强制重编码（CPU 与时间，1000 集尤甚）；有代际画质损失；不能保留原始编码/高码率母版；必须有可用 L2 引擎 | 只以播放一致性为目标、源素材质量参差的追更/短视频合集 |
| **B 默认强制 + 显式可关（推荐）** | 创建时 `normalize=true` 且不可一键关；关闭要走「原样归档」高级模式，二次确认并展示逐集参数差异清单 | 默认体验与 A 相同；同时保留保真/免重编码路径；差异被显式确认，不会静默发生 | 两条路径都要测；需要额外写「差异清单 + 二次确认」UI 与「非统一合集」标记 | 既要点开即一致，又要兼容高质量母版/已完成统一的老合集 |
| **C 纯可选** | 默认 `normalize=false`，每集自由选参数 | 最快出片、零画质损失、L0 原样复制最省 CPU | 用户不主动设置就得到混杂结果；每集参数都要展示与解释；测试与支持成本最高；替换时最易混入不同参数 | 仅适合专业用户逐集手工调参，不适合本产品的「整部一键打包」定位 |

#### 4.6.3 推荐：默认强制 + 显式可关闭（受控可选）

1. **创建时强制统一**：`normalize=true` 是唯一默认；界面不提供「一键关闭」开关，必须进入「原样归档」高级模式。
2. **关闭需二次确认并展示差异**：列出各集源容器/编码/分辨率/帧率/音频参数，用户确认「只保证真实标注、不保证一致」后才允许 `L0`/`L1`。
3. **关闭后仍守边界**：每集行显示实测参数与「非统一合集」标记；追加/替换不得静默混入第三套参数——沿用该集合既有参数，或再次显式确认。
4. **统一开启时维持 §4.5 全部规则**：`L2` + 同一 profile + 逐集只调 CRF。
5. **测试分两档**：统一档只验一套 profile 的一致性（P19–P20）；原样档只验差异标注与降级，不要求一致性。

> 这个口径把「绝对项」的用户体验放在默认路径上，同时不把保真路径一刀切掉；代价是要多维护一条受控分支，但比 C 少一个数量级的参数组合。

---

## 5. 界面流程与组件

### 5.1 入口与五步流程

入口：`TranscodePanel.tsx` 的「创建 OHC 合集」→ `PackDialog`（对话框，不是新页面）。

1. **选集**：剧集树（季/集/分段）+ 全选/反选 + 源信息列；标题/来源从资料库回查，不进文件。
2. **设置**：§4.1 分组字段；每集可展开「覆盖」。
3. **预估**：集数、容量、源总大小、预计输出大小区间、引擎可用性；不可用项给出原因与「去设置」。
4. **执行**：进度（已处理/总数/当前集）、可取消；失败保留临时产物与原因，不静默丢集。
5. **结果**：id、`/ohc/meta` 重取成功、可播集数、不可解集清单 + 离线降级出口。

### 5.2 组件表

| 组件 | 职责 | 复用 / 新建 |
|---|---|---|
| `PackDialog` | 五步容器、关闭契约、未保存确认 | 新建；遵守 `dialog.md` |
| `EpisodePicker` | 剧集树 + 勾选 + 源探测列 | 新建；整行可点，复选框 ≥16 px |
| `SettingsForm` | §4.1 分组表单；全局/覆盖两级 | 新建 |
| `EngineSelector` | 内置 + 可用插件；不可用带原因 | 新建；复用 `SettingsPanel` 未安装模式 |
| `EstimateSummary` | 容量/大小/策略摘要 | 新建 |
| `PackProgress` | 进度、取消、失败处置 | 新建；复用 transcode 作业进度模式 |
| `PackResult` | 结果与不可解集出口 | 新建 |
| 剧集列表（浏览面） | 每集技术信息行 + 播放 | 复用 `MediaViewer`；加替换入口不造第三条播放路径 |

### 5.3 浮层与几何契约

- 禁止点击遮罩关闭；必须 Esc 可关；必须有可见的显式关闭控件；有未落库字段时关闭前确认「放弃修改？」（`dialog.md §D1–§D5`）。
- 正文 ≥13 px、次级 ≥12 px、按钮 ≥36 px；浮层内标题区四件套、动作 ≤1（`page-structure-standard.md` / `style.md`）。
- 一个集行一组动作；入库面不放播放按钮；浏览面每集带播放。

### 5.4 作业状态机

| 状态 | 含义 | 可转移 |
|---|---|---|
| `idle` | 表单可编辑 | → `validating` |
| `validating` | 选集/参数/引擎校验 | → `idle` / `preparing` |
| `preparing` | 探测源、算容量、准备临时产物 | → `idle` / `running` / `failed` |
| `running` | 逐集执行（L0/L1/L2） | → `done` / `failed` / `cancelled` |
| `done` | 文件已落盘、meta 已重取 | → `idle`（重新打开） |
| `failed` | 保留原因与临时产物 | → `preparing`（改参重试）/ `idle` |
| `cancelled` | 用户取消，清理临时产物 | → `idle` |

失败不得自动改用另一引擎重跑：那会掩盖插件故障（探测到 ≠ 能用）。

### 5.5 每集行：展示与动作

| 面 | 展示字段 | 动作 |
|---|---|---|
| 入库面（PackDialog / 替换） | 集号/分段、源格式、时长、源大小、策略、覆盖标记、目标清晰度、目标码流 | 覆盖开关、替换、移除（二次确认） |
| 浏览面（MediaViewer） | 集号/分段、实测清晰度、编码、`playable` 三态、`audio_risk` 四态、时长 | 播放、上一集/下一集、替换（跳到入库面） |

`playable=0` 显示「未探测」而不是「可播」；不可解集显式标记并提供离线 `-c copy` 降级出口。

---

## 6. 插件集成

### 6.1 是否需要插件：不强制

- **内置 ffmpeg 路径永远可用**（`transcode.rs:1303-1317`），没有插件也能完成 L0/L1/L2。
- 插件是**可选执行引擎**：只有声明 `provides: ["transcode"]` 或 `["remux"]` 且能力探测通过的插件才进入 `EngineSelector`。
- 不把 `.ohc` 的写入责任交给插件：插件只返回产物路径与探测结果，容器/记录/校验由 hub 统一写，保证字节真源唯一。

### 6.2 现成扩展点（已实现，不重造）

| 能力 | 位置 | 用法 |
|---|---|---|
| manifest `provides` / `capabilities/<cap>.json` | `plugins.rs:40-79,349-382` | 新增 `transcode` / `remux` 两个能力名与契约文件 |
| 注册表唯一真相源 `plugins.toml` | `plugins.rs:267-307` | 不扫盘；引擎列表从注册表 + 能力探测生成 |
| 通用代理 `/api/plugin/:id/*` | `routes.rs:3374-3480`；`daemon.ts:1115-1125` | service 型插件走代理；binary 型走 spawn |
| 代理注入 `ORIG_PLUGIN_PROXY` / `_SOURCE` | `state.rs:1259-1261,1312-1339` | 复用，不给插件私有 `proxyUrl` |
| 未安装 / 未启用 UI 模式 | `SettingsPanel.tsx:110-120,228-258`；`TranscodePanel.tsx:248-258` | 显示原因 + 安装/设置入口，不隐藏条目 |
| 409 语义 | `routes.rs:3287-3292,3398-3400` | 停插件 / 代理不可用统一 409，UI 转成「引擎不可用」 |

### 6.3 能力契约（需新建的部分）

在 `provides` 枚举与 `capabilities/transcode.json` 中新增：

```json
{
  "capability": "transcode",
  "version": 1,
  "accepts": {
    "items": [{ "sourcePath": "string", "strategy": "L0|L1|L2", "container": "mp4|webm|mkv", "resolution": "string", "rateControl": "object", "audio": "object" }],
    "workDir": "string"
  },
  "returns": {
    "artifacts": [{ "episodeKey": "string", "path": "string", "container": "string", "videoCodec": "string", "width": "number", "height": "number", "durationMs": "number", "bitrateKbps": "number", "audioCodec": "string", "sampleRateHz": "number", "channels": "number", "playable": "number", "seekable": "number", "audioRisk": "number" }],
    "stderrTail": "string"
  }
}
```

- `remux` 能力复用同一 schema，只把 `strategy` 限制为 `L1`。
- 所有探测字段必须是插件**真跑**出来的；返回 `playable=1` 而未实际解出音轨字节 ⇒ 判红。
- 插件版本不兼容时返回能力协商失败，hub 显示「插件版本不支持」，不猜测参数。

### 6.4 未安装 / 未启用 / 探测失败怎么办

| 情况 | 引擎列表表现 | 用户点了会怎样 |
|---|---|---|
| 插件未安装 | 条目显示但置灰，原因「未安装」+「去设置」 | 无法开始作业；不静默回退内置 |
| 插件已安装未启用 | 置灰 + 原因「未启用」+ 启用入口 | 同上 |
| 已启用但能力探测失败 | 置灰 + 探测失败原因（随条目下发） | 同上；不把探测成功当可用 |
| 作业中途插件 409 / 超时 | 作业 `failed`，保留临时产物与原因 | 弹「切换引擎重试」显式按钮，不自动重跑 |

### 6.5 命令集成总览：一条派发链，不做插件分支

```
UI(engine=id)
  → POST /api/media/ohc/pack
  → hub 校验配置 + 统一 profile（§4.5）
  → EngineRegistry::resolve(capability="transcode", id) → EngineDescriptor
  → TranscodeDispatcher::run(req, descriptor)
      ├─ builtin-ffmpeg → run_builtin()（复用 build_args/launch/supervise）
      ├─ kind=binary    → Command::new(manifest.entry) + 生成的 argv
      └─ kind=service   → HTTP POST /api/plugin/:id/<cap path>（通用代理）
  → TranscodeResponse.artifacts[] → hub 逐集 probe → 写 .ohc → /ohc/meta 重取
```

**派发键只有能力名 `transcode` / `remux`，不允许按插件 id 写 `if/else` 分支。** `id` 只用于定位 manifest 入口或代理路径。整条链复用现有 `TranscodeJob`（`transcode.rs:474`，DB 持久化）、`Slot`（`:520`）、`JobGuard`（`:1321`）与进度轮询端点 `GET /api/media/transcode/jobs`；**不新增 SSE**。

### 6.6 能力协商与 EngineDescriptor

- hub 启动时从注册表（`plugins.rs:267-307`）读取每个已启用插件的 `capabilities/transcode.json` / `remux.json`，校验 `version=1`；缺失或版本不符 ⇒ `available=false` + 具体 reason，不猜测参数。
- 下发给 UI 的条目：

```json
{
  "engines": [
    { "id": "builtin-ffmpeg", "label": "内置 ffmpeg", "kind": "builtin", "capabilities": ["transcode","remux"], "version": 1, "available": true, "reason": "" },
    { "id": "my-encoder", "label": "...", "kind": "binary", "capabilities": ["transcode"], "version": 1, "available": false, "reason": "未安装 / 未启用 / 能力版本 2 不支持" }
  ],
  "default": "builtin-ffmpeg"
}
```

- 内置引擎永远在列表里且 `available=true`；外部插件只有「已安装 + 已启用 + 能力探测通过」三项同时满足才可选。

### 6.7 统一请求 / 响应契约 v1

请求（hub → 任一引擎，字段由 §4.2 配置生成，不直接转发原始 UI JSON）：

```json
{
  "jobId": "j-123",
  "capability": "transcode",
  "version": 1,
  "workDir": "<临时目录，只读白名单内>",
  "profile": {
    "normalize": true,
    "container": "mp4",
    "strategy": "L2",
    "frame": { "width": 1280, "height": 720, "uniform": true, "fps": 30 },
    "video": { "codec": "h264", "crf": 23, "vbvMaxKbps": 3750, "vbvBufKbps": 5000 },
    "audio": { "codec": "aac", "sampleRateHz": 48000, "channels": 2, "bitrateKbps": 128, "loudnorm": false }
  },
  "items": [{ "episodeKey": "S01E01", "sourcePath": "<输入>", "at": 0 }]
}
```

响应（引擎 → hub）：

```json
{
  "capability": "transcode", "version": 1, "jobId": "j-123",
  "artifacts": [{ "episodeKey": "S01E01", "path": "<workDir 内产物>", "container": "mp4",
    "videoCodec": "h264", "width": 1280, "height": 720, "durationMs": 120000,
    "bitrateKbps": 2380, "audioCodec": "aac", "sampleRateHz": 48000, "channels": 2,
    "playable": 1, "seekable": 1, "audioRisk": 1 }],
  "stderrTail": ""
}
```

- `remux` 复用同一 schema，只把 `profile.strategy` 限为 `L1`、`video` 段忽略编码参数。
- 引擎返回的探测字段是**声明**，hub 必须重跑 probe（§4.4）后才写记录；不一致时以 hub 实测为准并记 warning。

### 6.8 binary 插件派发

- `Command::new(manifest.entry)`；argv 由 `TranscodeRequest` 经 schema v1 生成（`build_capability_args(req)`），**不接受 UI 传入任意 argv**。
- 工作目录 = `workDir`；env 只注入 daemon 派生的 `ORIG_PLUGIN_PROXY` / `ORIG_PLUGIN_PROXY_SOURCE`，插件私有配置不含代理值。
- 复用 `kill_on_drop(true)` + `JobGuard`；stdout/stderr 只留尾部 N KB 用于错误提示，不把插件日志直接当进度。
- `manifest.entry` 必须是注册表登记的 binary 路径；UI 不能指定可执行文件。
- 每项独立超时（L2 默认 1800 s，L1 300 s，probe 60 s），**不套用 daemon 的 600 s 总超时**；避免「600 s 继承进 2 s collect」那类缺陷。

### 6.9 service 插件派发

- hub 通过既有通用代理 `ANY /api/plugin/:id/*`（`routes.rs:3374-3480`）POST 能力路径；路径由 manifest `actions[]` 给出且必须以 `/api/plugin/<id>/` 开头（`PLUGIN_DEV_GUIDE.md:123-135`）。
- `base_url` 只存在于 daemon 注册表，不下发浏览器；浏览器始终只调 hub 端点。
- 每阶段独立超时：握手 5 s、提交 30 s、执行 1800 s、结果回收 60 s；插件 409 直接映射为「引擎不可用」作业失败。
- 不支持流式进度时退化为「执行中」单一状态 + 完成轮询，不伪造逐集百分比。

### 6.10 内置引擎派发

- `run_builtin(req)` 包装现有 `build_args()`（`transcode.rs:218-277`）→ `launch()`（`:1279-1362`）→ `supervise()`（`:1415-1577`），复用 `-progress pipe:1` 进度与失败清理。
- `resolve_ffmpeg_executable`（约 1294）**降级为 `builtin-ffmpeg` 这一路的实现细节**，不再是全链硬编码前提。
- 在 `build_args()` 中按 §4.5 新增：严格画布滤镜（`scale/force_original_aspect_ratio/pad/setsar`）、`-r <fps>`、`-maxrate`/`-bufsize`；CRF 与现有 `scale=-2:{h}` 逻辑保留为 `uniform_frame=false` 分支。
- 内置引擎不接受 `loudnorm=true`（尚未实现）；UI 在选择内置引擎时禁用该开关并说明原因。

### 6.11 失败、超时、取消、清理矩阵

| 阶段 | 失败情形 | 作业状态 | hub 处置 |
|---|---|---|---|
| 协商 | 未安装 / 未启用 / 版本不符 | `validating` 不通过 | 引擎置灰，无法提交；不静默换内置 |
| 提交 | 参数校验失败 / 409 | `failed` | 返回具体 reason，保留表单 |
| 执行 | 子进程非 0 / 插件超时 | `failed` | 保留 stderrTail 与临时目录；提示「切换引擎重试」但不自动重试 |
| 回收 | artifact 路径越界 / 缺失 | `failed` | 拒绝写 `.ohc`，清理该产物 |
| 探测 | hub probe 与声明不一致 | `done` + warning | 以 hub 实测写记录，UI 显示「已修正探测值」 |
| 写入 | `.ohc` 头/记录写失败 | `failed` | 依赖 B2 双头回退；保留旧版本可读 |
| 取消 | 用户点取消 | `cancelled` | 走 `TranscodeJob::cancel` → `start_kill`；service 型先发取消能力（若声明），否则丢弃请求、清理临时目录 |

### 6.12 安全与纪律红线

- 不信任插件返回的 `playable` / `seekable` / `audio_risk` 作为最终事实；hub 必须真探测。
- 不让插件成为播放路径的一部分：插件只在作业期运行，播放仍走 Range 直投。
- 不因插件未安装而隐藏功能入口；内置引擎保证功能可达。
- 不把工程作业参数写进 `.ohc`，不引入 sidecar 索引。
- 插件失败只报 `failed`，禁止「静默换引擎重试」掩盖故障。

---

## 7. 从打包到播放的端到端链路

```
PackDialog（入库面，零播放）
  → POST /api/media/ohc/pack（作业配置）
  → 插件/内置引擎执行（仅作业期）
  → hub 写 .ohc（头 + 记录 + payload + 校验）
  → GET /ohc/meta（原地重取一次）
  → MediaViewer 剧集列表（浏览面，带播放 + 每集技术信息）
  → GET /ohc/segment/:id/:n（206 Range [base, base+total)）
  → 原生 <video> 播放；ended 连播，error 兜底跳过
  → 列表内「替换」回到入库面，完成后再重取一次 meta
```

- 刷新模型：打开一次、插入/替换后原地重取一次；列表进入一次、变更后失效重取；**不新增 SSE 通道**。
- 不可解集：列表标记 + 离线 `-c copy` 降级出口；不得把不可解集伪装成 `playable=1`。
- 播放入口唯一：不因打包 UI 新增第三条播放路径。

---

## 8. 接口增量

| 方法 / 路径 | 用途 | 请求要点 | 响应要点 |
|---|---|---|---|
| `GET /api/media/ohc/engines` | 列出可用引擎 | 无 | `{engines:[{id,label,kind,available,reason}], builtin:"builtin-ffmpeg"}` |
| `POST /api/media/ohc/pack` | 创建合集 | §4.2 配置对象 | `{id,itemCount,capacity,payloadLength,unplayable:[]}` |
| `POST /api/media/ohc/:id/items` | 补档 / 插入 | `at` + 新集来源 + 策略 | `{id,itemCount}`；旧 payload 不动 |
| `PUT /api/media/ohc/:id/items/:n` | 重编码替换 | 策略 + 参数 + 引擎 | `{id,episodeIndex,newHash}`；失败不破坏原集 |
| `DELETE /api/media/ohc/:id/items/:n` | 删除 | 二次确认 | `{id,itemCount}`；旧 payload 留空洞 |
| `GET /api/media/transcode/jobs` | 既有进度轮询（活跃 5 s / 空闲 30 s） | 无 | `TranscodeJob` 状态；打包作业复用，不新增 SSE |
| `GET /ohc/meta?id=` | 既有，按集返回信息 | 无 | `items[]` 按槽位/播放序，字段来自记录 + 资料库回查 |
| `/api/plugin/:id/*` | 既有通用代理 | 能力路径 + 参数 | 插件 artifacts；hub 不直接暴露给浏览器写文件 |

---

## 9. 后端与前端落点

| 落点 | 改动 | 证据 / 约束 |
|---|---|---|
| `orig-media/src/transcode.rs` | 新增 `EngineRegistry` + `TranscodeDispatcher`（§6.5–§6.10）；`resolve_ffmpeg_executable`（约 1294）降为内置引擎实现；`build_args()` 加严格画布/VBV/fps | 现有 `build_args:218-277`、`launch:1279-1362`、`supervise:1415-1577`、Job `:474` |
| `orig-media/src/routes.rs` | 新增 `OhcRangeProbe`（§4.4）：临时提取 `[base,base+total)` 后复用 `ffprobe_format`；不新增字节流 probe CLI | 现有 `ffprobe_format:8377-8381`、`serve_local_subrange:12417,12470-12489` |
| `orig-daemon/src/plugins.rs` | `provides` 增 `transcode`/`remux`；能力探测读取新 schema | `:40-79,349-382` |
| `orig-daemon/src/routes.rs` | 新增 §8 端点；引擎可用性探测；409 语义 | 插件代理 `:3374-3480`；启停 `:3287-3292` |
| `orig-media/src/ohc.rs` | 解析器/写入器/插入/替换/区间校验（与快捷插入评估档共用） | `ohc-format.md §5.2–§5.4`；评估档 §5 |
| `tauri-shell/src/domains/plugins/TranscodePanel.tsx` | 创建入口改为打开 `PackDialog`；未就绪处置沿用既有模式 | `:248-258,444,508-553` |
| `tauri-shell/src/api/transcode.ts` | 配置对象类型、引擎列表、替换/删除端点封装 | `:330-340` |
| `tauri-shell/src/components/media/MediaViewer.tsx` | 每集技术信息行 + 替换入口；不新增播放路径 | 播放纪律见 `feature-ohc.md §6` |
| `docs/standards/ohc-format.md` | 只在 C1–C3 确认后一次性落字节修订 | 评估档 §11 |

---

## 10. 验收判据（可反向证伪）

| # | 正向判据 | 反向必须 FAIL / exit 1 |
|---|---|---|
| P1 | 1000 集短视频用 `record_capacity=2048` 创建成功，`payload_start=0x28040`，索引 160 KiB | 容量不足 / 静默扩容 / `payload_start` 仍随 `item_count` 变 ⇒ FAIL |
| P2 | `PackDialog` 点遮罩不关闭、Esc 可关、有未保存字段时关闭弹确认 | 点遮罩关闭 / 无 Esc / 静默丢表单 ⇒ FAIL |
| P3 | 入库面零播放按钮；浏览面每集带播放 | 任一界面混用动作集 ⇒ FAIL |
| P4 | 每集行显示实测清晰度、编码、`playable` 三态、`audio_risk` 四态；无 `None`/恒 `true` | 写死值 / 缺音轨风险 ⇒ FAIL |
| P5 | 插件未安装/未启用时引擎条目置灰且带原因；无法开始作业 | 隐藏条目 / 静默回退内置 ⇒ FAIL |
| P6 | 选中的插件作业中途 409/超时，作业 `failed` 并保留原因 | 自动换引擎 / 静默成功 ⇒ FAIL |
| P7 | 插件返回的 `playable/seekable/audio_risk` 经 hub 真探测后才落记录 | 直接信任插件值 ⇒ FAIL |
| P8 | 重编码替换第 k 集后 id/`episode_index` 不变；失败点前后均可播 | 换 id / 换集序 / 中断即坏 ⇒ FAIL |
| P9 | 作业配置（预设/引擎名/目标码率）不出现在 `.ohc` 任何字节 | 出现作业参数 ⇒ FAIL |
| P10 | 打包 UI 正文 ≥13 px、次级 ≥12 px、按钮 ≥36 px、复选框 ≥16 px、整行可点 | 任一不达标 ⇒ FAIL |
| P11 | 所有按钮满足动作预算（标题区动作 ≤1、每集行一组动作） | 动作堆叠 ⇒ FAIL |
| P12 | 创建/插入/替换后 `/ohc/meta` 各重取一次即得新列表，进度复用既有 `GET /api/media/transcode/jobs`，无新增 SSE | 出现第二刷新通道 / 需手动刷新 ⇒ FAIL |
| P13 | 派发只按能力名 `transcode`/`remux`，三路引擎共用一个 `TranscodeRequest` | 出现按插件 id 的 `if/else` 分支 / 两套 request 类型 ⇒ FAIL |
| P14 | 能力版本非 1 的插件置灰并给出「版本不支持」，不猜测参数 | 仍可选 / 静默按 v1 调用 ⇒ FAIL |
| P15 | binary 插件 argv 由 schema 生成，`manifest.entry` 来自注册表；UI 不能传 argv 或可执行文件路径 | UI 参数直进 `Command::args` / 任意路径可执行 ⇒ FAIL |
| P16 | service 插件经 `/api/plugin/:id/*` 代理调用，`base_url` 不下发浏览器；握手/提交/执行/回收各用独立超时 | `base_url` 出现在前端 / 600 s 总超时套到 2 s 回收 ⇒ FAIL |
| P17 | 内置引擎复用 `build_args`/`launch`/`supervise`；`loudnorm=true` 时禁用该选项 | 新增第二条 ffmpeg spawn 路径 / 假装支持响度归一化 ⇒ FAIL |
| P18 | `OhcRangeProbe` 从 `[base,base+total)` 实测出 `bitrate_kbps` 等字段，临时文件在成功/失败/取消后均被删除，`.ohc` 字节不变 | 读记录旧值当真值 / 遗留临时文件 / 改动 `.ohc` ⇒ FAIL |
| P19 | 统一化开启后，合集内所有记录的 `container_format/width/height/video_codec/audio_codec/sample_rate_hz/channels` 完全相同 | 出现 1080 与 720 混合 / 音频参数不一致 ⇒ FAIL |
| P20 | CRF 模式全集同一 CRF，实际 `bitrate_kbps` 随内容变化且不超过 VBV 上限 | 强制 CBR / 各集 CRF 不同 / 超上限无告警 ⇒ FAIL |
| P21 | 取消作业走 `start_kill` 并清理临时目录；service 型先发取消能力（若声明） | 孤儿进程 / 临时目录残留 ⇒ FAIL |
| P22 | artifact 路径越出 `workDir` 即拒收；插件不写 `.ohc` | 越界产物被写入 / 插件直接改合集文件 ⇒ FAIL |
| P23 | 创建时无一键关闭统一化的入口；关闭须走「原样归档」二次确认 + 差异清单；关闭后每集显示实测参数与非统一标记，追加/替换不静默混参数 | 一键关闭 / 无差异清单 / 关闭后混入第三套参数 ⇒ FAIL |

---

## 11. 红线

1. 不把作业参数、插件名、用户设定写进 `.ohc`；文件只写实测媒体事实。
2. 不引入 sidecar 索引；payload 与记录始终在同一文件内。
3. 不为插件新增按插件名分支的硬编码命令；能力名 + manifest 是唯一派发依据。
4. 不把插件代理值写进插件私有配置；代理只来自 daemon 注册表。
5. 不隐藏未安装插件；内置引擎始终可达。
6. 不让插件参与播放路径；播放仍为 Range 直投 + 原生 `<video>`。
7. 不把 `canPlayType`/扩展名白名单当准入判据；`audio_risk` 必须真探测。
8. 不在入库面放播放按钮，不为 OHC 造第三条播放路径。
9. 不以「点遮罩关闭」作为浮层主要出口。
10. 不在 C1–C3 未确认时改 `ohc-format.md` 字节表；确认后一次性改完。

---

## 12. 「一次做完」的排期与依赖

目标：**一次交付**，不是把未做完的部分滚到下一会话。为可验收，内部分四条并行工作流，统一在字节档 C1–C3 与本文 §13 待确认 5（统一化口径）确认后进入施工，统一提交。

| 工作流 | 内容 | 难度 | 依赖 |
|---|---|---|---|
| W1 字节规格一次性冻结 | C1–C3 确认 → `ohc-format.md §2–§5` 落 `record_capacity`、区间校验、可选分码率字段、B2 头槽 | ★★☆☆☆ | C1/C2/C3 |
| W2 解析器/写入器/插入/替换 | `ohc.rs` + `routes.rs`，A1–A12 夹具 | ★★★★☆ | W1 |
| W3 打包 UI 与状态机 | `PackDialog` + 五步 + 每集覆盖 + 几何/浮层门禁 | ★★★★☆ | W1（字段口径）、W4（引擎列表） |
| W4 插件能力集成 | `provides`/capabilities schema、调度层、未安装降级、409 处理 | ★★★★☆ | W1（策略枚举）、W2（产物回收） |

- W2/W3/W4 共用一个作业配置对象（§4.2）和一套能力契约（§6.3），不允许各写一份。
- 施工仍按 BUG 流程取号、用户点名后才动产品代码；本文是规格前置，不是已授权施工。

---

## 13. 待确认（每个自带现象／处置／请求）

### 待确认 1 · 预设与分码率字段

- **现象**：记录只有 `width/height` 与总 `bitrate_kbps`；你点名的「清晰度、码流」若指目标预设与视频/音频分码率，当前既无字段也无槽位语义。
- **处置**：默认「预设不进文件、文件只写实测值」；要从已落盘 `.ohc` 回看码率，走 §4.4 `OhcRangeProbe` 对 payload 真探测，不读旧记录值。若需要把分码率也固化进记录，用 `+72–+79` 的 8 B reserved 拆成 `video_bitrate_kbps`/`audio_bitrate_kbps` 两个 `u32`，与 W1 一次改完。
- **请求**：确认「预设不进文件 + 回看靠探测」；若要把分码率落记录请明确，我把它与容量值、崩溃安全一并写进字节规格。

### 待确认 2 · 崩溃安全档位

- **现象**：B1 ★☆☆☆☆、B2 ★★★☆☆（多约 200 行）；1000 集头写坏的重建代价高于 200 行。
- **处置**：按「一次做完」取 **B2**：双头副本 + `generation`，读 max(generation)；B1 检出保留为告警。
- **请求**：确认 B2 纳入本批，或明确要求最小改动的 B1。

### 待确认 3 · 默认引擎

- **现象**：插件体系已有，但没有 `transcode`/`remux` 能力；内置 ffmpeg 已可用。
- **处置**：默认 `builtin-ffmpeg`；插件作为可选引擎，只有声明能力且探测通过才可选；未安装不隐藏、不静默回退。
- **请求**：确认默认内置 + 插件可选；若要求必须走插件，需先定义由哪个插件提供 `transcode` 能力。

### 待确认 4 · 逐集覆盖

- **现象**：1000 集逐集设置若全部展开，表单与状态管理成本高。
- **处置**：默认继承全局；只有显式打开「覆盖」的集才写 `overrides[k]`；列表用「覆盖」标记，取消即回继承。
- **请求**：确认默认继承；若要求每集必填，需要提供批量粘贴/导入入口，另行设计。

### 待确认 5 · 统一化的口径（绝对项 / 受控可选 / 纯可选）

- **现象**：不统一不会必然播不了，但会出现分辨率/宽高比/音频参数跳变、非 faststart 4x 掉速散布到各集、UI/调度/夹具从一套 profile 膨胀为每集一套；1000 集规模下测试矩阵按组合数增长。绝对统一则牺牲保真与 CPU 时间。三种口径与优缺点见 §4.6.2。
- **处置**：推荐 **B 默认强制 + 显式可关闭**：创建时 `normalize=true` 且不可一键关；关闭必须走「原样归档」高级模式、二次确认并展示逐集参数差异清单；关闭后只承诺真实标注、不承诺一致；追加/替换不得静默混入第三套参数。统一开启时的具体默认：`L2` + 严格画布（pad 黑边）+ 目标高度取全集最低源高度（不放大）+ FPS 30 + AAC/48 kHz/双声道/128 kbps + CRF 23 + VBV 上限（目标×1.5）/缓冲（目标×2）+ `loudnorm=false`（未实现）。
- **请求**：确认取 B；若选 A（绝对统一）我删掉关闭路径与原样档测试；若选 C（纯可选）我改为默认 `normalize=false` 并把差异展示放到每集行。另请确认 pad 黑边而非裁切、响度归一化默认关（两遍编码，1000 集时间显著增加）。

---

## 14. 关联

- 字节真源：`docs/standards/ohc-format.md`。
- 快捷插入 / 替换 / 容量：`decisions/ohc-fast-insert-evaluation-2026-11-26.md`。
- 状态与排期：`decisions/ohc-development-status-roadmap-2026-11-26.md`。
- 端到端检索主线：`docs/design/specs/feature-ohc.md`。
- 插件规格与作者入口：`docs/design/specs/feature-plugins.md`、`docs/PLUGIN_DEV_GUIDE.md`。
- UI 标准：`docs/standards/dialog.md`、`page-structure-standard.md`、`style.md`、`ui-regions.md`、`ui-change-protocol.md`。

## 讨论节点台账

> 本文新增 `M18` / `M19` / `M20` / `M21` / `M22` / `M23` / `M24` 七个讨论节点，按 `design-doc-standard.md §4.3` 留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M18` | 打包不能只有按钮：需配置浮层（格式/标准/清晰度/码流/音频/逐集覆盖），作业参数不进 `.ohc`，文件只写实测事实 | 本文 §2.2/§4/§5；`ohc-format.md §5.7` | 用户 2026-11-26「打包整部只有一个按钮,连基础的格式,标准,定义,设定,清晰度,码流等等设置全部没有」 |
| `M19` | 插件不强制：内置 ffmpeg 始终可达；插件用 `provides` + `capabilities/transcode.json` + 通用代理接入；未安装置灰带原因，失败不静默回退 | 本文 §6/§8/§10 P5–P7 | 用户 2026-11-26「是否需要插件支持,插件没安装怎么办? 插件命令如何集成等等,具体的全部没有」 |
| `M20` | 格式之外从播放到界面都是空的：补 `PackDialog → 作业 → .ohc → /ohc/meta → 集列表 → Range 播放 → 替换回流入库面` 全链路 | 本文 §5/§7/§12 | 用户 2026-11-26「当前ohc格式可能没问题了,但是从播放到界面,除了格式,其他都是空的」 |
| `M21` | 命令集成细化到可执行调度层：能力名派发、请求/响应 v1、binary/service/内置三路、独立超时、失败/取消矩阵；禁止按插件 id 分支 | 本文 §6.5–§6.11、§10 P13–P17/P21–P22 | 用户 2026-11-26「核心在命令如何集成 这部分需要详细设计」 |
| `M22` | 多视频在转码期统一化：`normalize=true` + 同一 profile（严格画布/FPS/音频/CRF+VBV），`L0` 与统一化互斥，逐集只允许调 CRF | 本文 §4.5、§10 P19–P20、§13 待确认 5 | 用户 2026-11-26「音频,清晰度,码流这些都需要在转码的时候统一化,不能一个视频1080,一个视频720」 |
| `M23` | `.ohc` 内 payload 的码流数据可直读但需新增 `OhcRangeProbe`（临时提取 `[base,base+total)` → 复用 `ffprobe_format`），非零复制进合集；播放路径不触发 | 本文 §4.4、§10 P18 | 用户 2026-11-26「码流字段能否直接读取ohc内的视频码流数据?」 |
| `M24` | 统一化不做成绝对项也不做成纯可选：推荐 B「默认强制 + 显式可关（原样归档二次确认）」；不统一的代价是结果不可预期与测试矩阵膨胀，而非必然播不了 | 本文 §4.6、§10 P23、§13 待确认 5 | 用户 2026-11-26「统一化方针,如果不统一会不会出问题? 这作为一个绝对项做好,还是可选项? 各有什么优缺点」 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-26 | 初版：按用户三项批评补齐打包配置模型、界面流程、插件能力契约与未安装降级、端到端链路、P1–P12 验收与四条并行工作流 | 本文 §1 用户原话；§4–§13 |
| 2026-11-26 | 细化：命令集成扩为完整派发链（能力协商/请求响应 v1/binary·service·内置三路/超时取消失败矩阵）；新增 `OhcRangeProbe` 回答「码流能否直读 `.ohc`」；新增统一化 profile 与动态码流 CRF+VBV 设计；P13–P22 判据，M21–M23 台账 | 本文 §4.4/§4.5/§6.5–§6.11/§10/§13 |
| 2026-11-26 | 补统一化口径分析：不统一的三层后果、A 绝对统一 / B 默认强制+显式可关 / C 纯可选对比，推荐 B；新增 P23 与 M24 台账 | 本文 §4.6、§10 P23、§13 待确认 5 |
