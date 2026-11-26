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
| 看插件命令怎么接进来 | §6.3–§6.5 | `provides` + `capabilities/transcode.json` + 通用代理，不新增硬编码命令表 |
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
| 输入 | 源探测结果 | 容器/编码/尺寸/时长/大小/音轨风险 | 只读展示 | ✅ 实测值 | 取自 `media.rs::format_json` + 真探测，禁止 `canPlayType`/扩展名白名单 |
| 输出 | `id` / `output_path` | `id` 合法字符；路径走 `Store::download_root()` | 自动生成 | 文件名即 id | 禁止 `config.download_dir` 直拼 |
| 容器 | `container` | `auto` / `mp4` / `webm` / `mkv` | `auto`（原样复制） | ✅ `container_format` | `auto` 不触发重编码 |
| 策略 | `strategy` | `L0` 原样复制 / `L1` `-c copy` remux / `L2` 重编码 | `L0` | ✅ 产出事实 | `L2` 必须显式选，且必须有可用引擎 |
| 清晰度 | `resolution_preset` | `source` / `480p` / `720p` / `1080p` / `custom(w,h)` | `source` | ✅ 实测 `width/height` | 目标预设不写文件 |
| 码流 | `rate_control` | `crf` / `abr` / `capped` + 数值 | `crf` | ✅ 实测 `bitrate_kbps` | 视频/音频分码率是否另立字段见 §13 待确认 1 |
| 帧率 | `fps` | `source` / `24` / `30` / `60` / 自定义 | `source` | ❌（记录无槽） | 需要入文件则同 §13 待确认 1 |
| 音频 | `audio_codec` / `sample_rate` / `channels` / `audio_bitrate` | 枚举 + 数值 | 源样复制 | ✅ 实测值 | `audio_risk` 必须真探测，写 `0` 视为未探测 |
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
    "container": "auto", "strategy": "L0",
    "resolution": "source", "rate_control": { "mode": "crf", "value": 23 },
    "audio": "copy", "engine": "builtin-ffmpeg"
  },
  "overrides": { "9": { "strategy": "L2", "resolution": "720p", "rate_control": { "mode": "abr", "value": 2500 } } },
  "verify": { "index_checksum": true, "media_checksum": false, "crash_safety": "B2" }
}
```

> 这份对象存在**任务表/应用状态**，不是 sidecar 索引；它不参与 `.ohc` 的字节布局，也不破坏单文件自包含。

### 4.3 容量呈现

- 打包前预估：集数 → 推荐 `record_capacity = min(next_power_of_two(集数×2), 1_000_000)`；1000 集显示 2048 槽 / 160 KiB。
- 执行后展示：实际 `item_count`、`payload_length`、`index_checksum` 状态；不展示引擎名或预设（它们不在文件里）。
- 追加/替换使 `item_count` 逼近容量时，提前提示「扩容重建」，不静默溢出。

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

### 6.5 插件命令如何集成

1. **不新增按插件名硬编码的命令表。** manifest 用 `actions[]{id,label,method,path,body,intent}`，路径必须以 `/api/plugin/<id>/` 开头（`PLUGIN_DEV_GUIDE.md:123-135`）。
2. **binary 型**：hub 按 manifest `entry` spawn，参数由能力契约生成；`transcode.rs` 里硬编码的 `resolve_ffmpeg_executable`（约 1294）替换为「按能力名派发」的调度层，内置 ffmpeg 作为 `builtin-ffmpeg` 引擎参与同一接口。
3. **service 型**：hub 通过通用代理调用 `base_url` 下的能力路径，超时独立设置；禁止把 daemon 的 600 s 超时继承到 2 s 的 collect 阶段（既有缺陷口径）。
4. **参数校验在 hub**：选集、容量、`episode_index`、目标路径先由 hub 校验，再交给插件；插件不得直接写 `download_root()` 内的 `.ohc`。
5. **结果回收**：插件返回 artifacts → hub 逐集真探测 → 写记录/头/校验 → `/ohc/meta` 原地重取。
6. **代理语义复用**：插件私有配置不含代理值；代理只来自 daemon 注册表与 `proxy_support`，Global/Independent 模式按既有裁定解析。

### 6.6 安全与纪律红线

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
| `GET /ohc/meta?id=` | 既有，按集返回信息 | 无 | `items[]` 按槽位/播放序，字段来自记录 + 资料库回查 |
| `/api/plugin/:id/*` | 既有通用代理 | 能力路径 + 参数 | 插件 artifacts；hub 不直接暴露给浏览器写文件 |

---

## 9. 后端与前端落点

| 落点 | 改动 | 证据 / 约束 |
|---|---|---|
| `orig-media/src/transcode.rs` | 把 `resolve_ffmpeg_executable`（约 1294）改为按能力名派发的调度层；L0/L1/L2 共用产物契约 | 现有 ffmpeg spawn `:1303-1317`；合集打包 `:901-906` |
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
| P12 | 创建/插入/替换后 `/ohc/meta` 各重取一次即得新列表，无新增 SSE 通道 | 出现第二刷新通道 / 需手动刷新 ⇒ FAIL |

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

目标：**一次交付**，不是把未做完的部分滚到下一会话。为可验收，内部分四条并行工作流，统一在 C1–C3 确认后进入施工，统一提交。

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
- **处置**：默认「预设不进文件、文件只写实测值」；若需要回看分码率，用记录 `+72–+79` 的 8 B reserved 拆成 `video_bitrate_kbps`/`audio_bitrate_kbps` 两个 `u32`，与 W1 一次改完。
- **请求**：确认「预设不进文件」；若要分码率字段请明确，我把它与容量值、崩溃安全一并写进字节规格。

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

---

## 14. 关联

- 字节真源：`docs/standards/ohc-format.md`。
- 快捷插入 / 替换 / 容量：`decisions/ohc-fast-insert-evaluation-2026-11-26.md`。
- 状态与排期：`decisions/ohc-development-status-roadmap-2026-11-26.md`。
- 端到端检索主线：`docs/design/specs/feature-ohc.md`。
- 插件规格与作者入口：`docs/design/specs/feature-plugins.md`、`docs/PLUGIN_DEV_GUIDE.md`。
- UI 标准：`docs/standards/dialog.md`、`page-structure-standard.md`、`style.md`、`ui-regions.md`、`ui-change-protocol.md`。

## 讨论节点台账

> 本文新增 `M18` / `M19` / `M20` 三个讨论节点，按 `design-doc-standard.md §4.3` 留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M18` | 打包不能只有按钮：需配置浮层（格式/标准/清晰度/码流/音频/逐集覆盖），作业参数不进 `.ohc`，文件只写实测事实 | 本文 §2.2/§4/§5；`ohc-format.md §5.7` | 用户 2026-11-26「打包整部只有一个按钮,连基础的格式,标准,定义,设定,清晰度,码流等等设置全部没有」 |
| `M19` | 插件不强制：内置 ffmpeg 始终可达；插件用 `provides` + `capabilities/transcode.json` + 通用代理接入；未安装置灰带原因，失败不静默回退 | 本文 §6/§8/§10 P5–P7 | 用户 2026-11-26「是否需要插件支持,插件没安装怎么办? 插件命令如何集成等等,具体的全部没有」 |
| `M20` | 格式之外从播放到界面都是空的：补 `PackDialog → 作业 → .ohc → /ohc/meta → 集列表 → Range 播放 → 替换回流入库面` 全链路 | 本文 §5/§7/§12 | 用户 2026-11-26「当前ohc格式可能没问题了,但是从播放到界面,除了格式,其他都是空的」 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-26 | 初版：按用户三项批评补齐打包配置模型、界面流程、插件能力契约与未安装降级、端到端链路、P1–P12 验收与四条并行工作流 | 本文 §1 用户原话；§4–§13 |
