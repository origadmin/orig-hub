---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08 16:28「为本剧视频生成浏览图…点击图片显示的浏览图在弹窗后面出现…配置里面添加媒体库相关设置…设置播放区间的时候如果有雪碧图是不是可以浏览了…生成过程需要考虑时间轴…我想把图片生成转码放在后台任务列表里面」）
decided-at: 2026-12-08
landed-in: BUG-1302；媒体库预览图质量配置 / 播放区间雪碧图浏览 / 浏览图优先生成 / 后台任务列表
superseded-by: —
scope: 媒体库预览产物的显示层级、质量配置、时间轴浏览、生成时序与后台任务归属
enforced-by: 改 `Lightbox` / `SkipSegmentEditor` / 预览图配置端点 / 雪碧图生成时序 / 后台任务列表前先对齐本文 §2–§6 与 `specs/feature-preview-frames.md`
ref: docs/design/specs/feature-preview-frames.md；docs/design/specs/feature-play-interval-toggle.md；docs/design/specs/shell-statusbar.md；docs/design/specs/feature-transcode-budget.md；git-bug BUG-1301（NG 退回）/ BUG-1302
---

# 媒体库预览图质量配置与时间轴任务化（2026-12-08）

## 讨论节点台账

| 节点 | 触发原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-12-08 16:28「点击图片显示的浏览图在弹窗后面出现」 | `Lightbox` 与 `DialogShell` 同为 `z-50`，而 `Lightbox` 在 JSX 中更早渲染 ⇒ 后置弹窗覆盖灯箱。灯箱是**当前最上层查看态**，必须脱离普通弹窗层，不能靠用户关掉生成面板才看得见 | 本文 §2；`components/media/Lightbox.tsx` |
| `M2` | 2026-12-08 16:28「清晰度还是不够清晰,配置里面添加媒体库相关设置(?),考虑ffmpeg插件,需要检查是否开启才能配置」「配置要跟上,分辨率质量等等」 | BUG-1301 的 384 / q:v 4 / JPEG 88 是硬编码默认值，用户仍判不够。裁定把单格长边、雪碧图 mjpeg 质量、浏览图 JPEG 质量、最小采样间隔做成媒体库设置；写入前必须确认 ffmpeg 插件启用且可执行可解析，未就绪时控件禁用并显示原因原文。配置改变参与产物版本键，旧产物自动失效 | 本文 §3；`specs/feature-preview-frames.md §4.11` |
| `M3` | 2026-12-08 16:28「设置播放区间的时候如果有雪碧图是不是可以浏览了?」 | 是。播放区间编辑保留时间标尺为真源；有雪碧图时叠加只读帧条，点帧只把对应秒数写入当前区间端点，不触发生成。无雪碧图时明确显示未生成，不把进度条按需生成偷渡进编辑面 | 本文 §4；`specs/feature-play-interval-toggle.md §8` |
| `M4` | 2026-12-08 16:28「生成过程需要考虑时间轴,是不是浏览图先生成,雪碧图作为后台任务?」 | 是。一个生成作业分两段：先按时间轴取目标帧落 `media_item.poster`（浏览图先可见），再把整段时间轴抽成雪碧图（换图用）。两段仍归唯一编排真源 `ensure_preview_artifacts()`，共用 `transcode_slots()`；不是新增一套各自为政的 ffmpeg 拼图 | 本文 §5；`specs/feature-preview-frames.md §4.12` |
| `M5` | 2026-12-08 16:28「底栏需要针对ffmpeg进行监听吗? 我想把图片生成转码放在后台任务列表里面」 | 底栏不新增 ffmpeg 常驻监听（守 11px 单行与全局低频读数）；图片生成作为有条目、有阶段、有取消的后台任务进入任务列表，底栏最多保留全局聚合语义，不逐进程刷字 | 本文 §6；`specs/shell-statusbar.md §8` |
| `M6` | 2026-12-08 17:33「生成的图为什么有点清晰有的模糊? 一个视频,一样的参数,理应一样啊,这有办法解决吗?」 | BUG-1302 交付后复报另立 BUG-1303。同参不一致的根因不是质量参数，而是两条落库路径并存：`ensure_browse_poster_first()` 单帧直出一次编码；`ensure_sprite_manifest()` 从 JPEG 压缩过的雪碧图裁片二次编码。裁定 M4 的“浏览图先生成”必须收紧为“浏览图唯一来源”：sprite 路径（含命中缓存与 `/sprite`、`/sprite/frame/N`）永不写 `media_item.poster`。先以污染雪碧图的行为判据证红，再改实现 | 本文 §8；`specs/feature-preview-frames.md §4.15`；`verify_bug1303_preview_clarity_consistency.cjs`；git-bug BUG-1303 `1bc4a10` |

## §1 边界

- 继续守 BUG-1201 M5：生成图只有两个消费者（浏览 / 换图），完成即存储；不把抽帧写入 `media_episode_image`。
- 继续守 BUG-1301：单格用 `spriteTileBackground()` 百分比映射，分母恒 `cols`；本轮只扩展质量参数与时序，不回退几何修复。
- 本轮允许**一个编排真源内部两段 ffmpeg**：第一段快速取单帧浏览图，第二段生成时间轴雪碧图。两段都过同一全局闸门；禁止把单帧生成散落到换图器或区间编辑器。
- 播放会话存活期 ffmpeg 恒 0（BUG-1044 A）不退让；所有入口只在媒体库详情与后台任务页。

## §2 灯箱层级（M1）

- `DialogShell` 的普通弹窗层保持 `z-50`。
- `Lightbox` 改为 `z-[70]`，锚内容框（`top-[var(--titlebar-h)]`）不变；标题栏 `z-60` 仍在其上，但灯箱不进入标题栏区域。
- 判据必须同时读 DOM 存在、computed `zIndex` 与元素命中顺序；只断言 `lightbox` 节点存在不算绿。

## §3 质量配置（M2）

- 设置键（`app_setting`）：
  - `media.preview.tile_long`：BL8（2026-12-11）起默认 768，允许 256/384/512/768；384 档因水印 OCR 分辨率门槛被取代（详见 `../specs/feature-watermark-blacklist.md` §9）；
  - `media.preview.sprite_quality`：默认 4，允许 2–6（值越小越清晰）；
  - `media.preview.poster_quality`：默认 88，允许 75/88/92/95；
  - `media.preview.interval_min_secs`：默认 4，允许 2–30。
- 端点：`GET/PUT /api/media/preview/settings`。GET 返回配置值 + `ffmpegEnabled` / `ffmpegAvailable` / `configurable`；PUT 只在 `ffmpegEnabled && ffmpegAvailable` 时接受，否则 409 并返回原因原文。
- 产物版本键由四项质量参数共同决定（在 `v4` 基线上追加参数指纹）；改配置即走新文件名，旧图不命中，不需要手动清缓存。
- 配置页控件必须因 `configurable=false` 全部禁用并显示原因，不能只把开关画灰而不解释。

## §4 播放区间雪碧图浏览（M3）

- `SkipSegmentEditor` 新增可选 `itemId`；有视频条目时纯读 `/sprite/meta` + `/sprite.jpg`，按 `interval` 渲染只读帧条。
- 帧条只提供视觉定位与「填入起点 / 填入终点」两个动作；写入仍走既有 `segments` 字符串真源，不另存帧号状态。
- 无 manifest / jpg ⇒ 只显示「未生成雪碧图」，不调用 `/sprite`、不 spawn ffmpeg。
- 判据：有图时 DOM 帧条存在且背景按 `cols` 映射；没有图时请求数中 `/sprite`（生成端点）恒 0；点帧后输入框的秒数与帧时间一致。

## §5 生成时序（M4）

- `ensure_preview_artifacts(st, id)` 是唯一编排真源：
  1. 目标帧时间 = `floor(count/2) * interval`（无 manifest 时按时长推导），先用 ffmpeg 抽单帧写 `media_item.poster` + 完成标记；
  2. 成功后（或浏览图已存在时）再走既有 `ensure_sprite_manifest()` 生成雪碧图；
  3. 两段都失败时按产物事实如实返回，不得把已落库浏览图报成 `missing`。
- 浏览图单帧输出与雪碧图共用同一 ffprobe 解析出的宽高比与配置质量；禁止第二套 `scale` 变形逻辑。
- 后台作业逐条串行，支持取消；取消只停止后续条目，已落盘产物保留。

## §6 后台任务与底栏（M5）

- 后端作业端点：`POST /api/media/preview/jobs` 创建任务，`GET /api/media/preview/jobs` 只读快照，`POST /api/media/preview/jobs/:id/cancel` 取消。
- 任务行字段：任务 id、类型、总条目、已完成、当前条目、状态（queued/running/done/cancelled/failed）、原因原文、开始/结束时间。
- 任务列表落在转码插件页的「媒体图片」区，使用全局唯一更新循环；不新增第二个轮询源。
- 底栏不常驻 ffmpeg 进程明细；不把 11px 单行改成多行状态墙。全局聚合仍在底栏，逐条明细在任务列表。

## §7 判据

- L1：纯函数（时间→帧号、配置范围、产物版本键、任务签名）。
- L2：静态结构（灯箱层级、配置 gate、只读区间帧条、编排真源、任务端点注册）。
- L3：反向证伪（改回 `z-50`、取消 ffmpeg gate、区间面调用生成端点、拆出第二套 ffmpeg 拼图、底栏常驻 ffmpeg 明细均必须 FAIL+exit1）。
- L4：真 daemon API 往返（配置 GET/PUT、任务创建/列表/取消、产物版本变化）。
- L5：真浏览器 DOM（灯箱可见且在弹窗之上、配置控件禁用原因、区间帧条、任务列表文本）。

## §8 清晰度一致性的收窄（M6 / BUG-1303）

- M4 只规定了“浏览图先、雪碧图后”，没有禁止雪碧图路径回写浏览图；旧实现在缓存命中与生成完成后都会裁雪碧图写 `media_item.poster`，导致同参两条产物链并存。
- 本裁定把 M4 收紧：浏览图唯一来源是 `ensure_browse_poster_first()` 的单帧直出 + `encode_poster_jpeg(posterQuality)` 一次编码；`ensure_sprite_manifest()` 只写换图用 jpg/json，任何路径都不写 `media_item.poster`。
- 已落库的旧二次编码图不自动改写；对目标条目显式重新生成即按新路径落图。不新增版本键、不改参数语义。
- 判据按 `docs/rules/verifier-first.md` 先写先跑：在当前 HEAD 上以污染雪碧图命中 `/sprite` 的方式验证浏览图被改写 ⇒ FAIL + exit 1，再动实现；反向突变验牙与证据随 BUG-1303 落地。
