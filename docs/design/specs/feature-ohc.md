---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（核心裁定见 docs/design/decisions/ohc-core-ruling-2026-11-09.md；播放投递定案见 docs/design/decisions/playback-delivery-choice-2026-11-09.md A′）
decided-at: 2026-11-09
landed-in: schema=2 虚拟索引链路已实现（兼容读）；M12/M13 已把写入规格纠正为 schema=3 自包含多视频容器（完整可播 payload/多集/技术基础信息在同一文件，音视频格式字段在 80 B 记录，不存标题/来源/路径），代码未实现；差距见 docs/design/decisions/ohc-capability-evaluation-2026-11-26.md
superseded-by: —
scope: 合集专有格式 `.ohc` 端到端链路（入口 → 剧集列表 → 单集/多集播放 → 接口 / 频率 / 字段）。本文是**检索主线**；格式字节/字段/读取契约的唯一真源是 docs/standards/ohc-format.md，本文不复制。
enforced-by: 代码前置。改动 MediaViewer.tsx / VideoPlayer.tsx / orig-media 投递层 / transcode 链前，须先对齐 docs/standards/ohc-format.md，再回看本文检索路径。
ref: docs/standards/ohc-format.md（实质规格：格式定义 + 读取方式 + 格式）；docs/standards/design-doc-standard.md（14 章模板）；docs/design/decisions/ohc-core-ruling-2026-11-09.md（核心需求）；docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′ 定案）；BUG-851（旧 OHC1 实现证据）
---

# `.ohc` 合集容器 · 功能设计书（检索主线）

> **这份文档回答什么**：从「用户在哪里点、点哪个按钮、看到什么、调什么接口」一路查到实现。
> **格式字节布局、manifest 字段、读取契约的唯一真源是 `docs/standards/ohc-format.md`**——本文只做检索编排，不复制字节表（依 `design-doc-standard.md`「格式/协议类规格单独放横向标准」分工）。
> 本文 `status: decided` = 功能链路已裁定；实现前先对齐 ohc-format.md。

---

## 0. 一屏速查：我要查 X → 去哪

| 我要查… | 第一站 |
|---|---|
| 格式定义（schema=3 记录字段 / schema=2 兼容读） / 格式（自包含容器结构） / 读取方式（后端解析+Range 投递、前端消费） | **`docs/standards/ohc-format.md`**（唯一真源；§2 字节图 / §3 位置说明 / §4 逐位置定义表（含 §4.5 schema=2 兼容读） / §5 执行方案 / §7 验收，已按 M12/M13 纠正） |
| 核心需求为什么这么定 | `ohc-core-ruling-2026-11-09.md` |
| 播放投递为什么选 A′、四条强制约束是什么 | `playback-delivery-choice-2026-11-09.md` |
| 旧 OHC1 二进制容器实现证据 | `BUG-851` |

---

## 1. 功能定位与边界
- **做什么**：把多个视频统一管理成一个 `.ohc` 自包含容器，打开即见剧集列表，单集/多集都能播；文件内保存每集完整可播媒体容器字节（MP4/WebM 等）、多集与技术基础信息（含容器/编码/采样/码率）。
- **明确不做什么**：不存标题/来源/备注/原始路径等视频数据外信息；不在播放关键路径跑 ffmpeg 转码；不引入 MSE/HLS 播放器栈来「修」续播（续播由 `ended` 推进）。schema=2 零复制索引只作为旧文件兼容读。
- 边界依据：`ohc-core-ruling-2026-11-09.md §1` 四条核心。

## 2. 入口与导航
- 入口：合集详情页 → 剧集列表（由 `/ohc/meta` 渲染）。
- 导航：`MediaViewer.tsx` 按索引选源，去 `stream-first`；不再 `streamSrc ?? src` 一律播 `/stream`。

## 3. 用户流程
打开合集 → `/ohc/meta` 取 `items[]` → 展示剧集列表 → 点某集 → 后端按 `[base,base+total)` Range 直投 → `<video>` 原生播 → `ended` 进下一集；手动选集直接换 `src`。

## 4. 动作与按钮清单
- 播放 / 暂停 / 倍速（2x/4x，原生 `playbackRate`）/ 拖动（原生 seek，Range 支撑）/ 选集 / 上一集下一集。
- 不可解集：列表显式标记 + 提供降级（离线 `-c copy`）。

## 5. 展示说明
- 剧集列表：每集显示标题、season/episode、时长、codec 标记；`playable=false` 标红/置灰并附说明。
- 播放器：原生控件，无自绘时间轴要求（连续整季进度条属备选 B，非当前方案）。

## 6. 组件排布与前端逻辑
- `MediaViewer.tsx`：索引选源 + 剧集列表 + `ended`/`error` 推进。
- `VideoPlayer.tsx`：原生 `playbackRate`/`seek`/`ended`；删 FRC 变体 + `END_EPSILON_SEC`。
- 与 `ohc-format.md §4.1–§4.5`（逐位置定义表）及 `§5.6`（投递与消费）逐条对应。

## 7. 展示内容与字段
- 列表字段按 schema 分流（M12/M13）：schema=3 的 `/ohc/meta` **不返回** `title/source/note/file`，只返回 `season/episode_no/episode_part` 与技术字段（容器/编码/采样/码率/时长/尺寸/体积/`playable`/`audio_risk`）；标题、来源由 UI 用季/集/分段回查资料库，查不到时显示「第 N 集」。schema=2 兼容读仍保留旧 `title` 字段（只读），不得把旧字段当成 schema=3 的写入目标。
- 播放字段：`<video src>` = Range 端点；`currentTime`/`duration` 由浏览器从真实字节给出。

## 8. 状态定义
- 集状态：`playable`（可解）/ `unplayable`（标记+降级）/ `error`（播放中失败→跳过）。
- 无「打包中/已完成」等播放时转码作业态（与旧 OHC1 不同）。

## 9. 接口请求
- `GET /ohc/meta?id=<id>` → 返回 `items[]`（`ohc-format.md §4.2/§4.5/§5.6`）。
- 播放：`GET /ohc/segment/:id/:n` → 206；schema=3 目标恒为 `.ohc` 自身，按 `[base,base+total)` 复用 `serve_local_subrange`（schema=2 兼容读仍走旧 `file` 参数）。
- 端点字段明细以 `ohc-format.md §4.5 / §5.6` 为准。

## 10. 刷新频率
- 列表：打开合集拉一次 `/ohc/meta`；无轮询。
- 播放：无 SSE / 无轮询；`ended` 事件驱动推进。

## 11. 后端逻辑
- 按首字节分流：`0x4F` → schema=3 自包含解析，Range 目标恒为 `.ohc` 自身，按容器内 `[base,base+total)` 直投；`0x7B` → schema=2 兼容读，才按 `items[].file` 经 `cache::resolve_item_path` / `Store::download_root()` 解析外部真实路径。两者都复用 `serve_local_subrange`，ffmpeg=0；禁止把 schema=2 的外部路径语义套到 schema=3。
- 离线 `-c copy` remux 仅准备可随机定位的分片，与播放解耦（`ohc-format.md §6` 铁律①⑤）。

## 12. 原型与视觉稿
- 复用现有合集详情/剧集列表视觉；无新增原型，除非产品需要整季连续进度条（触发备选 B 时再补）。

## 13. 验收判据
- 见 `ohc-format.md §7`（V1–V8 可反向证伪）：一次请求得列表、单集 duration 准确、4x 稳定、跨集 ended 连播、ffmpeg=0、删源后仍可播且文件内无标题/来源/路径、不可解集标记。

## 14. 已知缺口与冲突
- **仍待补**：`/ohc/meta` 与 Range 端点的具体请求/响应 schema 落地（字段已定义在 `ohc-format.md §4.5/§5.6`，需落到 `download-engine` 路由与 `tauri-shell/api`）。
- **冲突已消**：旧 OHC1（`och.rs`）字节拼接容器已作废；`BUG-230` 的 `stream-first` 由 BUG-1044 A 的「播放期零 ffmpeg」取代（只在非 OHC 的兼容副本场景保留确定性选源）；`media.ts::isBrowserNativePlayable` 的本地黑名单已删除，判据收敛到后端 `derive_direct_playable` 经 `/format` 下发的 `directPlayable`（BUG-1047 A，`ohc-format.md §5.7`）。
- **历史证据**：`BUG-851` 保留旧实现与裁定过程，不充当格式真源。
- **开发状态与排期**：四类状态、schema=2 已实现 / schema=3 未实现的差距与优先级在 [`decisions/ohc-development-status-roadmap-2026-11-26.md`](../decisions/ohc-development-status-roadmap-2026-11-26.md) 维护；本文仍是端到端检索主线，不复制其状态表。
- **快捷插入方案评估**：「追加 11 / 插 9 / 重编码替换 / 1000 集容量」见 [`decisions/ohc-fast-insert-evaluation-2026-11-26.md`](../decisions/ohc-fast-insert-evaluation-2026-11-26.md)；补 + 修 + 一次做完方向已定，C1–C3 具体值确认前 `ohc-format.md §5.4` 仍是现行口径。
- **打包 / 界面 / 插件集成设计**：用户点名「除格式外都是空的」后补齐的配置项、逐集覆盖、插件可选引擎与未安装降级、播放链路见 [`decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md`](../decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md)；本文仍是端到端检索主线。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M12–M13 的结论 / 落点 / 触发时机留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M12` | `.ohc` 写入格式改为自包含多视频容器：payload/多集/技术基础信息在一个文件，不存标题/来源/备注/原始路径；schema=2 仅兼容读 | `docs/standards/ohc-format.md §1/§2–§5/§7`、本文 §1/§9/§13 | 用户 2026-11-26「.ohc 单个文件负责保存视频，多集，基础信息等等的统合数据，但是不存标题，来源等等视频数据外信息」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例，底层 H.264/H.265/AV1 原样保留；80 B 记录补齐容器/编码/采样/码率字段，payload = 完整可播媒体容器字节 | `docs/standards/ohc-format.md §2.3/§4.2/§2.4`、本文 §1/§9 | 用户 2026-11-26「这是我举的一个例子，意思是视频可以直接播放，底层还是 h264,h265,av1 这些……音视频格式存哪里，内容存哪里，多个视频等等」 |
