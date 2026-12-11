---
status: implemented
topic: media-library
module: engine+shell
date: 2026-11-27
decided-by: 用户（2026-11-27「首先是功能位置,我定位是在媒体库或者媒体库详情. 操作是点击后需求化所有图片,雪碧图,浏览图,等等从视频获取. 评估并补充完整功能,模块和设计,然后修复添加这个问题. 并结合当前换图优化设计功能.」）
decided-at: 2026-11-27
landed-in: tauri-shell/src/components/media/SeriesDetail.tsx,tauri-shell/src/components/media/Lightbox.tsx,tauri-shell/src/components/media/SkipSegmentEditor.tsx,tauri-shell/src/components/SettingsPanel.tsx,tauri-shell/src/api/media.ts,download-engine/crates/orig-media/src/routes.rs,download-engine/crates/orig-media/Cargo.toml,download-engine/crates/orig-daemon/src/routes.rs
superseded-by: —
scope: 媒体库详情「生成浏览图」：从视频显式生成并落库雪碧图（换图）与浏览图 poster（浏览），帧格可浏览并作为换图候选；质量配置、时间轴浏览、浏览图优先与后台任务由 BUG-1302 扩展；浏览图单帧直出唯一路径与清晰度一致性由 BUG-1303 锁定
enforced-by: 改预览帧生成入口、质量配置、时间轴浏览、后台任务、批量端点、换图候选抽帧或 SpriteThumb 前先对齐本文件 §4–§7
ref: docs/standards/module-spec.md；docs/design/specs/feature-playback.md §6.1 / §6.4；docs/design/specs/feature-transcode-budget.md §4 / §6；docs/standards/ui-entries.md；git-bug BUG-1201
---

# 预览帧生成 · 雪碧图 / 视频抽帧浏览图（模块规格）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 预览帧生成（雪碧图 / 视频抽帧浏览图） |
| 入口组件 | `tauri-shell/src/components/media/SeriesDetail.tsx`（`series-actions` 详情级入口 + 换图器内单集入口） |
| 关联文件 | `tauri-shell/src/api/media.ts`、`download-engine/crates/orig-media/src/routes.rs`、`download-engine/crates/orig-daemon/src/routes.rs`、`tauri-shell/src/i18n/locales/{zh-CN,en-US}.json`、`docs/standards/ui-entries.md` |
| 关联 BUG / 决策档 | BUG-1201；`feature-playback.md §6.4`（需求簇登记）；`feature-transcode-budget.md §4 / §6`（ffmpeg 预算） |

---

## 1. 模块定位与边界

- **职责**：
  1. 给媒体库详情一个**显式**动作：对当前剧集的全部视频条目生成雪碧图 / 抽帧浏览图。
  2. **一次生成完成即落两类存储**：服务浏览的单张 `media_item.poster`（从雪碧图中间帧裁剪出的 JPEG data-uri）与服务换图的雪碧图（manifest + jpg）。两类产物都可由内容键重算，不另起第二套 ffmpeg。
  3. 展示逐条生成结果与真实帧格 / 浏览图，帧格可在换图器里作为本集主图 / 剧集封面候选。
  4. 把「换图器打开时几百个 `/sprite` 同时触发生成」的隐式风暴，收敛为**用户先显式生成、换图器纯读缓存**的两段式节奏；面板再次打开也从纯读状态端点回填，不再清零。
- **不做什么**：
  - 不在播放器内触发；播放会话存活期 ffmpeg 恒 0（`feature-playback.md §6.1` / BUG-1044 A）不退让。
  - 不新增第二套 ffmpeg 拼图逻辑；时间轴雪碧图真源是 `orig-media/routes.rs::ensure_sprite_manifest()`，浏览图单帧真源是同一编排内的 `ensure_browse_poster_first()`（`feature-transcode-budget.md §4`）。
  - 不把视频本体塞进 `<img>` 当缩略图（黑框），不把抽帧结果直接写进 `media_episode_image`（那是「挂图」语义，不是可再生产物）。
  - 浏览图写 `media_item.poster`（机器可再生产物），不写 `media_series.poster` / `media_episode_image`（用户挂图语义）。
  - 不改投递形态、不改 `/raw` 直投默认、不改换图器 C2 候选层序。
- **单一真源**：
  - 编排：`ensure_preview_artifacts()` 是唯一入口，先单帧浏览图、后时间轴雪碧图；批量端点与后台作业只调它。
  - 生成完成存储：浏览图由 `ensure_browse_poster_first()` 直接 ffmpeg 取单帧、经 `encode_poster_jpeg(posterQuality)` 一次编码写 `media_item.poster` 与 `{content_key}.<rev>.poster.done` 完成标记；`ensure_sprite_manifest()` 只写换图用 jpg/json，**绝不写浏览图**（BUG-1303）。
  - 产物命名：`sprite_files()` + `SPRITE_REV`（`routes.rs:7131-7138`）。
  - 失败退避：`SPRITE_FAIL_SUFFIX` / `SPRITE_BACKOFF_SECS` / `SPRITE_MAX_AUTO_ATTEMPTS`（`routes.rs:7950-7957`）。
  - 前端抽帧候选渲染：换图器 `SpriteThumb`（`SeriesDetail.tsx:246-339`），只读 `/sprite/meta` + `/sprite.jpg`，`data-ready=0` 不可点。
- **分层归属**：engine（`orig-media/routes.rs` 批量端点 + daemon 路由注册）+ shell（`api/media.ts`、`SeriesDetail.tsx`、i18n、UI 入口台账）。

---

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | `series-preview-frames` | 详情级「生成浏览图」入口 | `detail.episodes` 派生视频集数 | 有 ≥1 条可生成视频时渲染；生成中 `disabled` | 无视频集 ⇒ 按钮不渲染，不展示死按钮 |
| 2 | `preview-frames-dialog` | 生成 / 浏览面板 | 本地 state | 点入口打开；`DialogShell` 非模态遮罩（点框外不关） | 关闭后清空结果态 |
| 3 | `preview-frames-progress` | 已处理 / 总数 | `data-done` / `data-total` | 生成中显示 | 未开始 `done=0`；总数来自去重后的视频集数 |
| 4 | `preview-frames-row` | 单集结果行 | 纯读状态端点 / 批量响应 `results[]` | 每个视频集一行；`data-poster-ready` 区分浏览图是否已存 | 状态见 §6；原因原文单独一行 |
| 5 | `preview-frames-status` | 该集生成结论 | `data-status`（英文枚举，不翻译成中文做判据） | 每行必现 | 未知状态按 `failed` 呈现并保留原文 |
| 6 | `preview-frames-reason` | 失败 / 退避原因原文 | `reason` | 仅非 `ready` 且有原因时 | 空原因不渲染空壳；不改写为笼统「失败」 |
| 7 | `preview-frames-jpg` | 真实雪碧图帧格 | `mediaItemSpriteJpgUrl(itemId)` | 仅 `status=ready` 的行 | 图片 404 时显示 `preview-frames-no-image`，状态仍 `ready`（清单在盘但图坏，如实暴露） |
| 8 | `preview-frames-poster` | 已落库浏览图（**可点开放大**，M9） | 后端返回的 `poster` data-uri | 仅 `poster` 非空（含 `sprite_only` 保留的旧图） | 空则不渲染；不把雪碧图冒充浏览图；点击开 Lightbox 只放**本条 poster**，不混入雪碧图 |
| 9 | `series-cover-generate` | 换图器内「生成本集浏览图」 | `pickEp.itemId` | 仅 `pickEp.kind==='video' && itemId>0` | 无视频本体的集不渲染 |
| 10 | `preview-frames-open-picker` | 从面板直接打开换图器 | 本地回调 | 面板有就绪项时 | 不改数据，只切面板 |

---

## 3. 渲染规范

- **容器与布局**：详情级入口放在 `data-testid="series-actions"` 的 `SecondaryToolbar` 内，跟现有按钮同为 `variant={TONE_VARIANT.subtle}` / `size="xs"` / `h-7`；位置在「整理」与「合并」之前，属于「内容准备」组，不挤占删除的末位。
- **面板**：`DialogShell`（`components/ui/dialog.tsx`），`overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"`，`shellClassName="w-full max-w-2xl"`，`closeTestId="preview-frames-dialog-close"`；遮罩**不绑定点击关闭**（BUG-560），标题行 ✕ / Esc / 显式「关闭 / 取消」三条路可用。生成中三条关闭路仍可用，`AbortController` 取消**后续未提交条目**，已落盘产物不回滚。
- **视觉密度**：沿用 `text-xs`（11–12px）、`gap-2`、`rounded border-border-subtle`、既有 `Button` token；行内状态用 `data-status` 而非颜色硬编码，避免引入新配色。
- **帧格（M14 固定显示槽）**：`preview-frames-jpg` 与 `preview-frames-poster-open` 的外框**必须同尺寸** `h-24 w-24`（96×96）+ `flex items-center justify-center overflow-hidden`，内图一律 `h-full w-full object-contain`。禁止再写 `w-auto` / 各自 `h-*`：旧形态雪碧图 `h-24`、浏览图 `h-10`，同排一高一矮（96 vs 40），且 `w-auto` 让同高两图宽度也各不相同 —— 用户 2026-12-02 第三次报「图片浏览大小不一致」。槽恒定后横屏/竖屏、整张雪碧图/单张浏览图外框一样大，内图按比例缩放居中，不拉伸不裁切。点开仍走既有 `Lightbox` 看整张原图（`Lightbox` 点图 / 遮罩 / Esc / ✕ 均可关，BUG-1197）。
- **浏览图放大（M9 / BUG-1212）**：`preview-frames-poster` 必须包在 `<button data-testid="preview-frames-poster-open">` 内，点击开同一个 `Lightbox`，`items` 只有一条 `{ src: poster, itemId }`（data-uri 直接作 src，不二次请求 daemon），`isPhotoOnly=true`（禁止摘除按钮）；缩略图本身保留 `data-testid="preview-frames-poster"`。禁止把浏览图与雪碧图拼进同一组可翻页 items——两者是不同产物，翻页会把它们混为一谈。外框尺寸见上条 M14 固定显示槽，**不再单独写 `h-10`**。
- **换图贴片（M13）**：`series-cover-pick` / `episode-poster-pick` 必须共用唯一 `PosterPickButton`；按钮是全宽底部贴片，**自己带 `rounded-b-lg`** 与父框 `rounded-lg` 对齐，禁止依赖父级 `overflow-hidden` 单独裁切，禁止 `backdrop-filter`（会建立独立合成层，部分 WebView 下绕过父级圆角）。hover 显形时按钮边界不得超出图片框。
- **响应式**：面板 `max-w-2xl` + 行区 `overflow-y-auto max-h-[52vh]`；窄窗不产生横向滚动。
- **交叉引用**：`docs/standards/page-structure-standard.md`（行级动作预算）；`docs/standards/dialog.md`（浮层关闭契约）；`docs/standards/style.md`（token）。

---

## 4. 数据来源与接口

### 4.1 `POST /api/media/items/sprite/generate`（新增，批量显式生成）

- **端点**：`POST /api/media/items/sprite/generate`，注册于 `orig-daemon/src/routes.rs::media_router`，handler 在 `orig-media/routes.rs`。
- **客户端入口**：`api/media.ts::generateSprites(itemIds: number[])`。
- **请求参数**：`item_ids: number[]` — 去重保序，长度 `1..=200`；空数组 / 超长 ⇒ 422。
- **响应字段**（`{ results: [...] }`）：

  | 字段 | 类型 | 含义 | 缺失语义 |
  |---|---|---|---|
  | `item_id` | `i64` | 条目 id | 必填 |
  | `status` | 枚举字符串 | 见 §6 状态表 | 未知值按 `failed` 呈现 |
  | `reason` | `string \| null` | 失败 / 退避原因原文 | `null` = 无原因（成功态） |
  | `poster` | `string \| null` | 本条已落库的浏览图 data-uri | 已写入 `media_item.poster` 即非空，不受本次 `status` 成败遮蔽 |
  | `has_sprite` | `bool` | 换图用雪碧图（manifest + jpg）是否已在盘 | `true` 即可显示帧图、可进换图器；与 `poster` 成败独立 |
  | `has_poster` | `bool` | 卡片用浏览图是否已落库 | 与本次 `status` 成败独立 |

- **实现约束**：
  - 逐条串行调用 `ensure_preview_artifacts(&st, id).await`；`Ok` 后按 M8 回读两种产物事实：雪碧图在盘 ⇒ `has_sprite=true`，浏览图落库 ⇒ `poster`/`has_poster` 非空；`Err(e) → classify_sprite_error(e)`。
  - `ensure_sprite_manifest()` 命中已有 json+jpg 或新生成完成后只返回换图清单；**不再写 `media_item.poster`、不再裁剪雪碧图、不再补 poster 标记**（BUG-1303）。浏览图缺失时由 `ensure_browse_poster_first()` 单帧直出补齐。
  - **M7 JPEG 色彩类型契约**：`encode_poster_jpeg()` 是 JPEG 唯一出口，把 `Rgba8` 按 alpha **合成到白底**再转 `Rgb8` 编码；禁止 `to_rgb8()` 丢弃 alpha。`crop_imm().to_image()` 不得直接 `write_to(Jpeg)`。BUG-1301 追加：出口用显式 JPEG 质量 88（不再依赖编码器默认 75），`/sprite/frame/N` 与浏览图共用同一出口。BUG-1303 追加：质量来自 `posterQuality` 配置，不来自雪碧图 mjpeg 压缩结果。
  - 批量全局互斥（`SPRITE_BATCH_LOCK`），同键并发仍由 `SPRITE_LOCKS` 单飞兜底；同一内容键已有 json+jpg ⇒ `ensure_sprite_manifest` 直接返回缓存，**不重复 spawn**。
  - 仍过 `transcode_slots().acquire()`（在 `ensure_sprite_manifest` 内部，不另开闸门）；生成结束 permit 由 RAII 释放，ffmpeg 回 0。
- **失败语义**：端点自身 500 只表示整体处理失败；单条失败一律通过 `results[].status/reason` 如实返回，**不折叠成整体失败**。浏览图落库失败但雪碧图已在盘 ⇒ `sprite_only` + 原文原因；雪碧图不在盘才是 `failed`，原因原文保留。两种情况下已存产物都必须按事实显示。
- **缓存**：无前端缓存；每次点击都是显式动作。服务端产物按 content key 缓存，浏览图标记按同一 content key 失效。

### 4.2 `GET /api/media/items/:id/sprite`（既有，只读清单）

- 客户端：`api/media.ts::mediaItemSpriteUrl(id)`；响应 `SpriteManifest`（`image / cols / rows / count / interval / tile_w / tile_h / duration`）。
- 生成成功后是**缓存命中**；未生成时该 GET 会触发生成（既有行为），因此换图器大批量请求必须建立在「先显式生成」节奏上（§5）。
- `404` = 不适用（非视频 / 无字节 / 无时长）；`503` = 生成失败 / 退避 / ffmpeg 不可用，原因在 body。

### 4.3 `GET /api/media/items/:id/sprite.jpg`（既有，图片本体）

- 客户端：`api/media.ts::mediaItemSpriteJpgUrl(id)`（**新增导出**）。
- `404` = 清单在但 jpg 未落盘 / 损坏；面板显示 `preview-frames-no-image`，不改 `status`。
- 响应带 `Cache-Control: private, max-age=86400`（`routes.rs:7343`）；内容键变更由 manifest 的 `?ver=` 承担，jpg 端点本身不额外加参数。

### 4.4 换图候选（既有，不新增）

- `layerSeries` 里视频本体作为 `kind:'video'` 候选（`SeriesDetail.tsx:1963-1986`），渲染走 `SpriteThumb`（`routes.rs` 的纯读 `/sprite/meta` + `/sprite.jpg`），`data-ready=0` 不可点（`ui-entries.md` 的 `series-cover-option-sprite` / `series-cover-option-pending`）。
- 生成成功后用 React `key` 强制 `SpriteThumb` 重挂载（**不改其 effect 依赖**，BUG-1057 静态判据保持 `useEffect(..., [itemId])`），让缓存帧立刻出现在换图候选里。
- 换图器打开**不得**触发任何 ffmpeg：候选探测只读 `/sprite/meta`（404 = 未生成），不得调用会生成的 `/sprite`。

### 4.5 `GET /api/media/items/sprite/status?ids=1,2,3`（新增，纯读批量状态）

- **端点**：注册于 `orig-daemon/src/routes.rs::media_router`；handler 在 `orig-media/src/routes.rs`。
- **客户端**：`api/media.ts::loadSpriteStatus(itemIds)`。
- **只读硬约束**：不得调用 `ensure_sprite_manifest()`，不得 spawn ffmpeg，不得写 DB；只查 SQLite 条目、manifest / jpg / 完成标记。违反即 FAIL。
- **请求**：`ids` 为逗号分隔整数，去重保序，`1..=200`；空 / 超限 / 非整数 ⇒ 422。
- **响应**：`{ items: [{ item_id, status, reason, poster, has_poster }] }`。`status` 取 §6.1 枚举 + `missing`；`ready` 当且仅当 sprite 产物与浏览图完成标记都在，且 `poster` 非空。
- **用途**：面板打开即回填已生成状态；再次进入不把用户已生成的条目显示成 `pending`。

### 4.6 `GET /api/media/items/:id/sprite/meta`（新增，纯读清单）

- **端点**：注册于 `media_router`；返回与 `/sprite` 相同的 `SpriteManifest` 形状，但缺产物直接 404，**不触发生成**。
- **客户端**：`api/media.ts::mediaItemSpriteMetaUrl(id)`；`SpriteThumb` 专用。
- **边界**：播放器进度条悬停仍保留 `/sprite` 的既有按需生成语义；换图器不得使用它。

### 4.7 `GET /api/media/items/:id/sprite/frame/:index`（BUG-1215 L2，纯读单帧）

- **端点**：注册于 `orig-daemon/src/routes.rs::media_router`；handler `orig-media/src/routes.rs::media_item_sprite_frame`。
- **契约**：`index` 为 0-based 格子序号，`index >= manifest.count` ⇒ 400；manifest / jpg 不在盘 ⇒ 404。**任何情况下都不调用 `ensure_sprite_manifest()`、不 spawn ffmpeg**（规格 §1「不做什么」）。
- **实现**：只读 `sprite_files()` 的 manifest + jpg，`crop_imm` 裁第 N 格，经唯一编码出口 `encode_poster_jpeg()`（BUG-1205 的 Rgba8 约束）输出 JPEG。
- **客户端**：`api/media.ts::mediaItemSpriteFrameUrl(id, index)`；换图器帧网格与该集主图共用。

### 4.8 逐帧选择的写入契约（BUG-1215 L2）

- **问题**：`media_episode.poster_item_id` 只表达「哪条视频」，无法表达「第几帧」⇒ 每集主图恒等于雪碧图中间帧，用户原话「帧图无法选择」。
- **数据层**：`media_episode` 补 `poster_frame_index INTEGER`（幂等迁移）。`NULL` = 未指定帧（沿用既有中间帧行为，老数据零影响）；非空 = 0-based 帧号。
- **写入层**：`PATCH /api/media/episodes/:id` 接受 `posterFrameIndex`（双层 Option：缺省不改 / `null` 回中间帧 / 数字指定）。**换条目时旧帧号自动失效**，避免「前一条的第 N 帧」套到新条目上。
- **渲染层**：`posterFrameIndex != null` 且主图指向视频 ⇒ 主图直接读 `/sprite/frame/:index`，**不调用 `requestVideoPoster()`**（播放会话期 ffmpeg 恒 0，BUG-1044 A）。
- **UI**：换图器工具栏「选帧」按钮只在候选已就绪时出现（`pickLoaded=true`），面板只读 `/sprite/meta` + `/sprite/frame/:index`。

### 4.9 未生成候选的自助出口（BUG-1215 L1）

- 视频候选未就绪时 `data-generatable=1` 且**不禁用**：点击直接调 `runSpriteGenerate([itemId])`（与 `series-cover-generate` 同一出口，不新增第二条生成路径）。
- 覆盖层文案为「点此生成本集帧图」/「生成中…」，不得只报「无缩略图」而不给出路。
- 雪碧图缩略图由 `h-10`（实测 77×46px 装 1600×900 原图）提到 `h-24`（实测 177×102px），点开仍走 Lightbox 看整张原图。
- 34 个「本体在盘但未生成」的集按用户裁定**按需生成**：点到哪一集才生成那一集，不自动后台排队。

### 4.10 单格显示几何与分辨率（BUG-1301 M15）

- **背景定位唯一实现**：`tauri-shell/src/lib/spriteFrame.ts::spriteTileBackground(image, cols, index)` 返回 `backgroundImage` / `backgroundSize` / `backgroundPosition` / `backgroundRepeat`。`backgroundSize = ${cols*100}% ${cols*100}%`，位置按 `col/(cols-1)`、`row/(cols-1)` 百分比取值（`cols===1` 取 `0%`）。**分母恒是 `cols`**，不是 `manifest.rows` —— ffmpeg 恒生成 `tile=10x10`，`rows` 只是有效帧行数。
- **消费点**：换图器候选 `SpriteThumb` 与逐帧面板 `frame-pick-cell` 必须都调该 helper；禁止各自写 `-col*tile_w px` 原生像素定位（`max-h-full` / 弹性槽会把单格截掉一截）。两处显示槽还必须按 manifest 的 `tile_w / tile_h` 设 `aspectRatio`，竖版单格不能被固定 16:9 槽拉伸。
- **生成参数**：`sprite_tile_dims()` 长边 384（横 384×216 / 竖 216×384 / 方 384×384，均为偶数）；ffmpeg `-q:v 4`；`SPRITE_REV = v4`。旧 v3 产物不再命中，显式生成后自然换新。
- **真源边界**：BUG-1301 的几何修复（百分比背景映射）继续有效；「只有一处 ffmpeg」由 BUG-1302 M4 扩展为「一处编排真源内的两段 ffmpeg」，见 §4.12。

### 4.11 媒体库预览图质量配置（BUG-1302 M2）

- **设置键**：`media.preview.tile_long`（BL8 默认 768，256/384/512/768）、`media.preview.sprite_quality`（默认 4，2–6，越小越清晰）、`media.preview.poster_quality`（默认 88，75/88/92/95）、`media.preview.interval_min_secs`（默认 4，2–30）。
- **端点**：
  - `GET /api/media/preview/settings` → `{ ffmpegEnabled, ffmpegAvailable, configurable, tileLong, spriteQuality, posterQuality, intervalMinSecs }`。
  - `PUT /api/media/preview/settings` 只接受上述四个数值键；未知键、越界值 ⇒ 422；`ffmpegEnabled=false` 或 ffmpeg 不可解析 ⇒ 409，原因原文返回。
- **gate 真源**：`ffmpegEnabled` 读 `ffmpeg.enabled`，`ffmpegAvailable` 走 `resolve_ffmpeg_tool_from()` 同一解析链；配置页控件 `disabled={!configurable}` 且必须显示不可配置原因，禁止空灰开关。
- **产物失效**：产物版本键 = `v4-<tile_long>-<sprite_quality>-<poster_quality>-<interval_min_secs>`，参与 jpg/json/poster.done 文件名；配置改变后旧产物不再命中，显式生成即换新版，不手动清缓存。
- **默认行为**：缺省键 BL8 起为 768 / 4 / 88 / 4（BUG-1301 的 384 长边已被水印 OCR 分辨率门槛取代）。理由：同一张雪碧图格也是 PP-OCRv5 的输入，384×216 格把 `黄豆魔改短剧` 读成 `简豆隔改短期`，768×432 ffmpeg q4 真产物读回原文；768 是已允许档位中满足门槛的最小档。配置只改变参数，不改变 M5「完成即存储」与产物消费者边界；版本键随默认值变为 `v4-768-4-88-4`，旧 384 产物自然失效并重建。

### 4.12 浏览图优先、雪碧图随后（BUG-1302 M4）

- **唯一编排真源**：`ensure_preview_artifacts(st, id)`；批量端点与后台作业都必须调用它，禁止各自拼 ffmpeg。
- **阶段 1 · 浏览图**：先按时间轴取目标帧（`floor(count/2) * interval`，无 manifest 时按 `duration` 推导 interval），用配置中的 `posterQuality` 直接写 `media_item.poster` 与版本化完成标记；已存在合法浏览图时跳过，不重复 spawn。
- **阶段 2 · 雪碧图**：再调用 `ensure_sprite_manifest()` 生成整段时间轴雪碧图；该阶段无论缓存命中还是新生成都**不得写 `media_item.poster`**，也不得裁剪雪碧图补浏览图。阶段 1 的浏览图是唯一来源。
- **闸门**：两段都过 `transcode_slots()`，同 item 仍由 `SPRITE_LOCKS` 单飞；播放会话期 ffmpeg 恒 0 不退让。
- **失败语义**：浏览图失败但雪碧图成功 ⇒ `sprite_only` + 原文原因；雪碧图失败但浏览图已落库 ⇒ `poster_only` + 原文原因；两者都无 ⇒ `failed`。产物事实始终优先于本次成败。

### 4.13 后台图片任务端点（BUG-1302 M5）

- `POST /api/media/preview/jobs`：请求 `{ itemIds: number[] }`（1..=200，去重保序），返回 `{ jobId }`；创建后立刻返回，逐条处理在后台执行。
- `GET /api/media/preview/jobs`：只读快照，字段 `{ jobId, status, total, done, currentItemId, reason, startedAt, finishedAt }`；状态取 `queued|running|done|cancelled|failed`。
- `POST /api/media/preview/jobs/:id/cancel`：幂等取消；只停止后续条目，已落盘产物保留。
- 任务列表落在转码插件页「媒体图片」区；注册到全局唯一更新循环，空闲零请求。底栏不新增 ffmpeg 常驻明细（`shell-statusbar.md §8`）。

### 4.14 灯箱叠层（BUG-1302 M1）

- `DialogShell` 普通弹窗仍 `z-50`；`Lightbox` 改 `z-[70]`，锚内容框 `top-[var(--titlebar-h)]` 不变。
- 灯箱是当前最上层查看态：从生成面板点浏览图必须直接可见可点，不允许被生成面板遮住。判据读 computed `zIndex` 与命中顺序，不只数节点存在。

### 4.15 浏览图清晰度一致性（BUG-1303）

- 用户报障：同一视频、同样参数，生成的图有的清晰有的模糊。根因是两条并行落库路径：单帧直出只编码一次；`ensure_sprite_manifest()` 从已 JPEG 压缩的雪碧图裁片再编码一次，二次有损叠加导致同一参数产物不同。
- **唯一浏览图来源**：`ensure_preview_artifacts()` 阶段 1 的 `ensure_browse_poster_first()`（ffmpeg 单帧 → `encode_poster_jpeg(posterQuality)` → `media_item.poster`）。
- **雪碧图纯换图**：`ensure_sprite_manifest()` 只生成 jpg/json 清单，缓存命中与新生成都不写 `media_item.poster`；`/sprite`、`/sprite.jpg`、`/sprite/meta`、`/sprite/frame/N` 都是换图/浏览用途，不得改变浏览图像素。
- **同参一致**：同一 `contentHash` + 同一 `sprite_rev_of(settings)` 下，浏览图只由单帧解码后一次 JPEG 编码得到；不得把 mjpeg `spriteQuality` 的压缩损失带进浏览图。
- **旧产物**：已落库的二次编码浏览图不自动重写；用户对该条目重新生成后按新契约落单帧图（版本键不变但生成路径已变，必须可经显式生成刷新）。
- **判据**：`verify_bug1303_preview_clarity_consistency.cjs` L2/L3 锁路径；L4 真 daemon 把当前版本雪碧图临时污染成红色 JPEG 并删 poster marker，命中 `/sprite` 后 `media_item.poster` 字节必须不变，finally 还原 jpg/marker/poster。

---

## 5. 更新频率与刷新模型

- **通道**：面板打开 1 次纯读 `GET /sprite/status` + 用户显式逐条 `POST /sprite/generate`；无轮询、无 SSE、无定时器。后台作业另走 `GET /api/media/preview/jobs`，注册到全局唯一更新循环（有活 5s / 空闲 30s）。
- **节奏**：「生成全部」= 前端按剧集顺序**逐条** POST（每次 `item_ids` 仅 1 个 id），每条返回立刻回填该行并推进进度；点 `关闭 / 取消`、标题 ✕ 或 Esc 即 `AbortController.abort()`，停止提交后续条目。已在跑的单条不回滚，已落盘产物保留。
- **后台模式**：面板「后台生成」提交 `POST /api/media/preview/jobs` 后即关闭面板；逐条进度在转码插件页「媒体图片」任务行呈现，取消走任务行，不再复用面板的 `AbortController`。
- **门控条件**：入口只在媒体库详情（`SeriesDetail`）渲染；播放器打开期间不渲染此入口；生成中面板**仍可关闭**，关闭即取消；已提交请求的响应按 abort 语义丢弃，不写回已关闭面板。
- **同源纪律**：批量生成与后台作业都只走 `ensure_preview_artifacts()`；其中浏览图由单帧直出、雪碧图由 `ensure_sprite_manifest()` 生成，二者共用同一编排与版本键，不新增第二条 ffmpeg 拼图、不新增第二份产物命名。雪碧图命中不回写浏览图。
- **性能判据**：同内容键重复点击 ⇒ 服务端读缓存、ffmpeg 进程数 0；再次打开面板 ⇒ 纯读状态端点回填，ffmpeg 进程数 0；换图器首开时每个视频最多 1 次 `/sprite/meta` 请求（`SpriteThumb` 的 `cbRef` + `AbortController` 防线保持，BUG-1057），不得出现「请求 → onReady → 父重渲染 → 再请求」循环。
- **请求上界**：面板打开 1 次状态 GET + 每条视频 1 次 POST（取消后不再增加）；换图器「其他图片」层元数据 1 次 `cover-candidates`，分批 `PICK_RENDER_BATCH = 40` 渲染。

---

## 6. 状态语义与判据

### 6.1 单条状态（后端 `status` 字符串唯一口径）

| `status` | 触发条件 | 界面文案键 | 可点 / 可换图 |
|---|---|---|---|
| `missing` | 纯读状态端点确认尚未生成（后端只读端点返回 / 前端缺省） | `media.previewFrames.notGenerated` | 否 |
| `pending` | 前端单条请求在途（**本地态**，后端不返回） | `media.previewFrames.generating` | 否 |
| `ready` | manifest + jpg 在盘，且浏览图完成标记 + `poster` 已落库 | `media.previewFrames.ready` | 是 |
| `sprite_only` | manifest + jpg 在盘，但浏览图未落库（含浏览图编码失败） | `media.previewFrames.spriteOnly` | 是（换图），浏览图失败仍可重试 |
| `poster_only` | 浏览图已落库但 manifest + jpg 未生成（BUG-1302 阶段 1 成功、阶段 2 失败/取消） | `media.previewFrames.posterOnly` | 否（换图不可用），保留浏览图，可重试雪碧图 |
| `not_applicable` | 非 video / 无本地字节 / 无时长（`Ok(None)`） | `media.previewFrames.notApplicable` | 否 |
| `not_found` | 条目不存在 | `media.previewFrames.notFound` | 否 |
| `disabled` | ffmpeg 插件关闭 | `media.previewFrames.disabled` | 否，指向设置 |
| `no_ffmpeg` | 找不到 ffmpeg 可执行文件 | `media.previewFrames.noFfmpeg` | 否，指向设置 |
| `throttled` | 失败退避中（`rec.next_at > now`） | `media.previewFrames.throttled` | 否，显示原因原文 |
| `exhausted` | 达到 `SPRITE_MAX_AUTO_ATTEMPTS=5` | `media.previewFrames.exhausted` | 否，显示原因原文 |
| `failed` | ffmpeg 解码失败 / 其他错误 | `media.previewFrames.failed` | 否，显示原因原文 |

- 文案只描述**事实**，不把 `throttled` 写成「失败」、不把 `exhausted` 写成「正在重试」。
- `reason` 直出服务端原文（截断到 200 字符由后端 `ensure_sprite_manifest` 完成），前端不得改写、不得吞掉。

### 6.2 硬约束（违反即 FAIL）

1. 播放会话内存活期 ffmpeg 恒 0；入口不在播放器内，且打开播放器时不渲染（BUG-1044 A）。
2. 显式生成期仍走 `transcode_slots()` 单闸门，上界沿用 BUG-997 / BUG-1044（≤2）；生成结束立即回 0。
3. 时间轴雪碧图唯一真源 `ensure_sprite_manifest()`；浏览图唯一真源 `ensure_browse_poster_first()`；二者统一由 `ensure_preview_artifacts()` 编排，新增第二套 ffmpeg 拼图代码 ⇒ FAIL。
4. 同内容键已有产物时重复点击不得 spawn ffmpeg；内容键变化（换源 / 重缓存）必须能重新生成。
5. `ready` 必须同时满足「雪碧图在盘 + 浏览图落库」；只产雪碧图 ⇒ 状态必须 `sprite_only`，且雪碧图仍可见可选，**不得**退化成 `missing`/整行隐藏（BUG-1206）。
6. 纯读状态端点 / `/sprite/meta` / 换图器候选不得调用 `ensure_sprite_manifest()`、不得 spawn ffmpeg、不得写 DB。
7. 生成中三条关闭路可用且取消后续条目；busy 期禁止关闭 ⇒ FAIL。
8. `data-ready=0` 的换图候选不可点；视频候选必须渲染为抽帧格，不得 `<img src=video>`。
9. 失败分型必须落到 §6.1 的枚举与原文原因，不允许统一折叠成「生成失败」。
10. 规格先于代码：本文件落盘后才允许改产品代码（`docs/standards/module-spec.md`）。
11. 质量配置未过 ffmpeg gate 时不得写入；UI 控件禁用且显示原因，PUT 409。
12. 配置参与产物版本键；改配置后旧文件名不再命中，禁止「参数改了仍读旧图」。
13. 播放区间帧条只读 `/sprite/meta` + `/sprite.jpg`，调用 `/sprite`（会生成）即 FAIL。
14. 浏览图优先与雪碧图后台都必须由 `ensure_preview_artifacts()` 编排；另起第二套独立 ffmpeg 拼图即 FAIL。
15. 后台任务列表不得常驻底栏；底栏逐进程刷 ffmpeg 明细即 FAIL。
16. `ensure_sprite_manifest()` 在缓存命中或新生成后写 `media_item.poster`（含从雪碧图裁片二次编码）即 FAIL；命中 `/sprite`、`/sprite.jpg`、`/sprite/meta`、`/sprite/frame/N` 后浏览图像素变化即 FAIL（BUG-1303）。

---

## 7. 验收判据

- **可核验探针**：
  - `series-preview-frames`、`preview-frames-dialog`、`preview-frames-dialog-close`、`preview-frames-progress`、`preview-frames-row`、`preview-frames-status`、`preview-frames-reason`、`preview-frames-jpg`、`preview-frames-poster`、`preview-frames-no-image`、`preview-frames-open-picker`、`preview-frames-generate`、`preview-frames-close`、`series-cover-generate`。
  - 新入口全部登记 `docs/standards/ui-entries.md`；`python scripts/check_ui_entries.py` 必须 PASS。
  - 双语键 `media.previewFrames.*` 在 `zh-CN.json` / `en-US.json` 同时存在；`scripts/check-i18n-keys.py` PASS。
  - `tauri-shell/verify/verify_bug1201_preview_frames.cjs`：常态断言入口 / 批量端点 / 状态分型 / 单飞真源 / **生成完成存储（poster）** / **纯读状态端点** / **逐条可取消** / 播放期隔离 / 双语键 / UI 登记；`--teeth` 逐项反向变异必须 FAIL + exit 1（装回第二套 ffmpeg、移除播放期隔离、去掉 `data-ready=0` 禁用、把失败折叠成统一文案、绕过 `ensure_sprite_manifest`、回退整批 POST、删掉 poster 落库、把只读端点改回生成、busy 期禁关闭各自判红）。
  - `download-engine/verify/verify_bug1201_live_api.py --base <daemon>`：需 dev 栈运行；断言 422 边界、单条结果形状与状态分型、同键二次缓存命中、**ready 条目的 `poster` 非空且 `media_item.poster` 已落库**、**纯读 status 不触发生成**、生成结束 ffmpeg 归零；无 video 样本时相应项标 SKIP 不算绿。
  - `cargo test -p orig-media browse_poster_tests`：Rgba8 透明 tile 必须能编成合法 JPEG（magic `FF D8 FF`），且透明像素合成白底而非黑；反向证伪：把 `encode_poster_jpeg()` 换回直接 `write_to(Jpeg)` 必须 FAIL。
  - `tauri-shell/verify/verify_bug1302_media_preview_config.cjs`：L1 配置边界纯函数 + L2 静态结构 + L3 反向证伪 + L4 真 daemon API + L5 真浏览器 DOM（灯箱层级、配置 gate、区间帧条、任务列表）。
- **正向（真栈）**：媒体库详情点「生成浏览图」→ 面板列出本剧全部视频集；点「生成全部」后逐行变 `ready`，帧格真实出图；同一批再次点击不新增 ffmpeg 进程（`GET /api/media/transcode/active.count` 回 0）；打开换图器，本剧层的视频候选 `data-ready=1` 且可点选；换图写入后详情主图变化。点浏览图开灯箱可见且在弹窗之上；区间编辑有雪碧图时帧条可读；后台生成在任务列表逐条推进与取消。
- **反向（必须 FAIL + exit 1）**：① 在播放器打开状态下让入口渲染或让 `/sprite` 触发生成；② 换图器出现 `<img src=视频本体>` 或 `data-ready=0` 仍可点；③ 后端批量端点绕开 `ensure_sprite_manifest()` 自行 spawn ffmpeg；④ 把 `throttled` / `disabled` / `exhausted` 折叠成同一个「生成失败」；⑤ 换图器打开时同一 item 的 `/sprite` 请求随父重渲染递增（BUG-1057 回归）。
- **门禁归属**：`npx tsc --noEmit`、`cargo test -p orig-media`、`cargo check -p orig-daemon`、`scripts/check-docs.py --changed-only docs/design/specs/feature-preview-frames.md`、`scripts/check_ui_entries.py`、`scripts/check-i18n-keys.py`、`tauri-shell/verify/MANIFEST.md`。
- **交付**：`scripts/check-delivery.py` PASS，`bin/orig-hub.exe` 更新；真机 GUI 验收交用户（`BUG-1201` 保持 OPEN 直到用户按编号确认）。

---

## 8. 变更记录

| 日期 | 变更 | 证据（commit / 代码位置 / BUG） |
|---|---|---|
| 2026-11-27 | 初版模块规格：按用户裁定补齐入口、批量端点、状态分型、刷新模型、验收与反向判据 | 用户原话 M1/M2/M3；`feature-playback.md §6.4`；git-bug BUG-1201 |
| 2026-11-27 | 落地：详情入口 + 换图器单集入口 + 批量端点 + 双语 + UI/面台账；静态门 17/17、反向 6/6、单测 2/2、`cargo check` / `tsc` PASS | BUG-1201；本文件 `landed-in` |
| 2026-11-30 | 用户交付后判 NG（三项承诺未兑现：卡死 / 只有帧图无浏览图 / 每次进入清零重新生成）；git-bug 复报 + stage 退回 `分析`，本文件补 M4 根因台账；本轮未改产品代码 | git-bug BUG-1201 `68b8dd6` 复报评论；本文件 M4 |
| 2026-11-30 | 用户裁定「所有生成的图要么为了浏览，要么为了换图；核心还是生成完成存储」，否定逐项产品形态选项并要求三项一起修；本文件先落 M5 规格：一次生成完成落 poster + sprite 两类存储，纯读状态回填，逐条可取消 | 用户原话 M5；本文件 §1 / §4.1 / §4.5 / §4.6 / §5 / §6 / §7；git-bug BUG-1201 |
| 2026-11-30 | 用户复报「图片生成异常: encode browse poster: The encoder or decoder for Jpeg does not support the color type `Rgba8`」；补 M7 JPEG 色彩类型契约，回写 BUG-1201（不新开号） | 用户原话 M7；本文件 §4.1；git-bug BUG-1201 `68b8dd6` |
| 2026-12-08 | BUG-1301 交付后用户复报清晰度仍不足，并提出灯箱层级、质量配置、区间雪碧图浏览、浏览图优先与后台任务；新开 BUG-1302，BUG-1301 NG 退回。规格先落 M16 五项裁定，再动代码 | 用户原话 M1–M5；`decisions/media-preview-quality-and-background-jobs-2026-12-08.md`；本文件 §4.11–§4.14 / §5 / §6 / §7；git-bug BUG-1302 |

## 复报诊断（2026-11-30，交付后 NG）

> 用户原话（先引本文件 §5 的 hint 文案，再逐条反驳）：「逐条抽帧生成；已生成的条目只读缓存，不会重复启动 ffmpeg。动作卡死,操作逻辑有问题. 图片只有帧图,从视频的浏览图没有. 每次进入都会清零重新生成.」

三项逐条根因（均为实读代码 + 真栈数据，非推测）：

1. **动作卡死 / 操作逻辑有问题**：`generate_sprite_batch`（`routes.rs:7444-7474`）持 `SPRITE_BATCH_LOCK` 全局互斥、在单个 POST 内对 N 条视频**串行** `await ensure_sprite_manifest()`；前端 `previewBusy=true` 期间一键禁用全部按钮，且 `onClose` 被 `if (!previewBusy)` 挡住（`SeriesDetail.tsx:5381/5410/5442`）——生成期无法关闭、无逐条进度（`results` 在整批返回后一次性 set，`:2154-2163`）。规格 §5 字面（单次 POST + 响应前 disabled）在大 N 下等价于界面假死。**未修**。
2. **只有帧图，没有从视频来的浏览图**：显式动作只产出雪碧图（manifest + jpg），面板 `preview-frames-jpg` 显示网格图（`SeriesDetail.tsx:5479`）、换图器视频候选裁中间帧（`SpriteThumb :298-305`）；没有生成/写入 `media_item.poster` 这类**单张静态浏览图**。真栈 `GET /api/media/items?kind=video` 实测 item 3663 `poster=null`，印证「浏览图没有」。与 M3「所有图片,雪碧图,浏览图,等等从视频获取」相比只落了雪碧图一半。规格 §1「不做什么」曾明文禁止把抽帧写入 `media_episode_image`，但未区分**机器计算的 `media_item.poster`**（可再生产物）与**挂图语义**（`media_episode_image`）——这是当时规格的边界缺口。**未修**，且「浏览图」的准确所指待用户确认。
3. **每次进入都会清零重新生成**：`previewResults` 是本地 `useState({})`（`SeriesDetail.tsx:2135`），组件挂载即空；打开面板不读服务端已生成状态，进度恒 0/N、逐行 `pending`（`:5456-5457`），必须再点「生成全部」才回填。后端 `ensure_sprite_manifest` 同 content key 命中缓存**不重复 spawn ffmpeg**（`routes.rs:7177-7183`），故「重新生成」是**前端态清零造成的体感**，不是真的重启 ffmpeg；`sprite.jpg` 端点是纯读（`:7363-7387`，404=未生成），可作 ready 探测但前端未接。**未修**。

被证伪假设：此前认为「后端缓存命中 ⇒ 用户不会看到重新生成」——该假设只覆盖后端进程数，未覆盖前端状态初始化，故 NG 成立。

M5 裁定后的收敛（2026-11-30）：三项不再当作独立 UI 补丁，而视为同一存储层的三个症状——生成完成必须落两类产物、只读路径必须能读出已落库状态、执行路径必须逐条可取消。具体契约见 §4.1 / §4.5 / §5 / §6。

## 9. 浏览图显示尺寸与补齐开关评估（2026-12-02 / M11）

### 9.1 已确认事实

- 截图同排两张图**不是同一种产物**：左为整张雪碧图（10 列帧格，供换图器选择），右为从雪碧图中间帧裁出的单张浏览图（写 `media_item.poster`，供媒体库卡片）。两者当前用两组 CSS：`h-24 w-auto max-w-[320px]` 与 `h-10 w-auto max-w-[160px]`，所以视觉尺寸本来就不相等。
- 同类产物内部也会大小不一：`sprite_tile_dims()` 按源视频宽高比推导 tile（长边恒 160，短边随比例；16:9=160×90、9:16=90×160、1:1=160×160），CSS 又用 `w-auto`，于是同高不同宽；ffmpeg 的 `scale=...:force_original_aspect_ratio=decrease,pad=...:color=black` 又会在 tile 内留黑边。这是 BUG-784「不强制拉伸」的既有取舍，不是生成遗漏。
- `media_item.poster` 是**标量字段**，领域含义是「每条视频一张卡片浏览图」；`SpriteManifest.count`（真栈 36–100）是雪碧图帧格数，供换图/进度条定位，不是「浏览图库」。`media_episode_image` 是用户挂图语义，M5 已禁止拿它承载抽帧浏览图。
- 因此面板里「一个视频 2 张」= 1 张整雪碧图 + 1 张单帧浏览图，无遗漏；「补足 N 张浏览图」在当前模型下没有落点，除非新增图库产物。

### 9.2 裁定选项与建议

| 选项 | 语义 | 改动面 | 建议 |
|---|---|---|---|
| P1 固定显示槽 | 只统一几何：雪碧图与浏览图各自用**固定外框 + 内图 `object-contain`**，同一类每行尺寸一致；不改产物、不重生成 | `SeriesDetail.tsx` 两处 CSS、i18n 文案、静态判据 | **建议先做**，直接消除截图里的大小不一 |
| P2 补齐缺失浏览图（1 张/条） | 开关控制「生成时是否写 `media_item.poster`」/「是否把已有雪碧图的 `sprite_only` 行补成 `ready`」；默认开，关闭时只出雪碧图并如实显示 `sprite_only` | 批量端点 `write_poster` 参数、`sprite_only` 行的补写动作、面板开关、i18n、判据 | **建议做**，这是「图库没有浏览图」在当前模型下唯一成立的补齐 |
| P3 N 张浏览图图库 | 每条视频落 N 张可浏览 JPEG，需新增表/端点/UI/状态枚举；与 `media_item.poster` 标量模型冲突 | schema + 后端 + 面板 + 换图器 + 判据整套 | 不作为开关补丁；只有用户明确要「每条视频多张浏览图」才立此需求 |

### 9.3 若采用 P1+P2 的硬约束（先写在这里，避免再出现基础语义错误）

1. 显示槽固定：同一类缩略图按钮外框尺寸恒定；`object-contain` 等比缩放，**不拉伸、不裁切**；黑边来自源比例 pad，不通过 CSS 伪装成内容。
2. 开关默认开：默认行为仍是 M5「生成完成即落雪碧图 + 浏览图」；默认值为内置层，用户差异才写配置层，遵守配置三层模型。
3. 开关关闭时状态必须如实：雪碧图在盘且 poster 未写 ⇒ `sprite_only`，不能伪装 `ready`；开关只决定「是否补写」，不决定「字节/产物是否存在」。
4. 已存在 poster 不覆盖；补写只从**已落盘**雪碧图裁剪，零新增 ffmpeg（§4.1 / §6.2 继续成立）。
5. 纯读端点继续纯读（§4.5）：补写必须由显式动作触发，不能借「打开面板」偷偷写 DB。
6. 判据必须同时覆盖开/关两态、已存在不覆盖、缺失补齐、关闭只出雪碧图、显示槽几何一致；只测文案或静态字符串不算绿。

## 10. 换图边框 / 双入口失效 / 集无图复报（2026-12-02 / M12）

### 10.1 用户原话与范围

> 「1.换图边框出现回退样式问题. 2.换图功能失效. 2个换图功能1个有效1个无效. 3.浏览图无法正常在集中显示,集无图.」（附「更换主图」按钮截图）

### 10.2 已确认事实（源码级，dev 栈未起，未做真机几何判断）

1. **换图按钮边框**：当前源码里只有 `series-cover-pick` 与 `episode-poster-pick` 两颗换图按钮，二者共用 `POSTER_PICK_BTN_CLASS = inset-x-0 bottom-0 h-8 bg-black/55`，按钮自身无 `rounded` / `border`；圆角与裁切归父容器 `overflow-hidden rounded-lg`。`git log -S POSTER_PICK_BTN_CLASS` 仅见 BUG-795/797/798 的老提交，本轮没有改回带边框样式的提交。`check-delivery.py` PASS，`bin/orig-hub.exe` 2026-12-02 01:53:48 ≥ 最新源码 01:45:16，发布产物不是旧版。截图只给了按钮局部，**没有足够几何证据**判定是哪一颗按钮的哪个父框；样式回退不能靠猜修，须量 `data-testid` 对应元素的 `getBoundingClientRect` / `className`。
2. **两个换图动作一有效一无效（根因已定位）**：换图器候选格的 `pickImage()` 按 `pickTarget` 分流——`cover` 写 `PATCH /series {coverItemId}`，`episode` 写 `PATCH /episode {posterItemId}`；但 BUG-1215 L2 新增的**逐帧面板** `frame-pick-cell` 的 onClick 无条件 `patchEpisode(pickEp.id, { posterItemId: framePickItemId, posterFrameIndex: i })`，完全没有读 `pickTarget`。因此从「更换主图（cover）」入口进逐帧面板点帧，写的是**本集主图**，剧集封面不变；从「更换本集主图（episode）」入口进则生效。这就是用户看到的「两个换图功能一个有效一个无效」。
3. **集无图 / 浏览图不能在集中显示**：后端剧集封面 SQL 只从 `media_item.poster`（`i.poster`）取图或退回首个有 poster 的分集；前端 `resolveSeriesCover()` 同样只读 `detail.poster` / `episode.poster`。`poster_frame_index` 只落在 `media_episode`，剧集封面没有 `cover_frame_index`。无 poster 时只有运行时抽帧兜底 `seriesFrameTarget()`，它受 poster 预算与解码影响，不落库，因此「图库没浏览图」时仍可能停在 ICON/空图。这与「浏览图是每条视频一张 poster」模型一致，不是字节丢失。

### 10.3 修复边界与判据（先写规格，代码待编号）

1. **P0 必修**：逐帧面板必须遵守 `pickTarget`。最小语义：cover 目标不允许伪装成 episode 写入——要么把选帧入口限定在 `pickTarget==='episode'`（cover 只走候选格选图），要么给 `media_series` 增 `cover_frame_index` 并让封面渲染读 `/sprite/frame/:index`。禁止保留当前「按钮叫更换主图、写入落到 episode」的分叉。
2. **P1 集无图**：若要求「无 poster 的集也能显示」，判据必须落在已落盘产物（sprite/frame 或按需补写 `media_item.poster`），不能把运行时抽帧预算当作图库事实；纯读路径继续只读。是否新增 `cover_frame_index` 决定 P0 走最小方案还是完整方案。
3. **样式**：两颗换图按钮必须共用唯一 `PosterPickButton`；按钮自己带 `rounded-b-lg`，去掉 `backdrop-filter`，新增几何判据量父容器与按钮的 `rect` / `borderRadius` / `backgroundColor`；hover 态按钮不得超出父框。
4. M12 只落事实、根因与修法边界；M13 已按用户 2026-12-02 新裁定落地样式组件重构（见 §10.4）。git-bug webui 当前不可达，功能项仍以 BUG-1215 承接，不新开号。

### 10.4 M13 样式重构（2026-12-02 已落地）

- 用户原话：「从图片来看,底部是脱离整体框的,所有导致移动上去底部框圆角被破坏.我感觉需要重新设计这个组件,让点击按钮不在超出规格.」
- 实现：`SeriesDetail.tsx` 新增唯一 `PosterPickButton`，`series-cover-pick` 与 `episode-poster-pick` 都改为调用它；`POSTER_PICK_BTN_CLASS` 从「无圆角 + `backdrop-blur-sm`」改为「`rounded-b-lg` + `bg-black/70`」，并加 `focus-visible:ring-inset`，聚焦环不越出按钮。
- 约束：按钮仍是全宽底部贴片（不改成独立外部按钮，保持「动作受体就是这张图」的既有裁定）；圆角由按钮自己承担，父容器 `overflow-hidden rounded-lg` 继续作为第二道裁切。
- 判据：`verify_poster_pick_geometry.cjs` 静态断言唯一组件、`rounded-b-lg`、无 `backdrop-blur`、两个 testid 都走组件；反向变异去掉 `rounded-b-lg` 或装回 `backdrop-blur` 必 FAIL。

## 11. 坏图兜底：本集图组错误图片可摘除（BUG-1357，2026-12-12）

**用户报障**（附截图）：「大量错误图片,无法删除,没有回退保底」。

**根因**：`Deck.tsx` 的图片直接把 `src` 交给 `<img>`，加载失败时浏览器显示碎图；点击仍进灯箱，用户既看不到「这张图不可用」的说明，也没有从本集图组摘除该挂图的出口。挂图来自 `SeriesDetail.tsx::focusFrames`，此前只传 `src`，没有 `onRemove` 链。

**契约**：
1. `DeckImage` 加 `failed` 态：`onError` 切失败态，渲染中性占位 `episode-deck-broken`（文案「图片不可用」），不再展示碎图、不点开灯箱。
2. 占位必须带 `episode-deck-remove` 按钮；点击 `stopPropagation()` 后调 `props.onRemove?.()`，只摘这一张挂图。
3. `flat` / `single` / `stack` 三种排布都走同一个 `DeckImage`，兜底不得只覆盖其中一种。
4. `SeriesDetail.tsx::focusFrames` 给每张挂图接 `onRemove: () => detachImage(cur.id, img.itemId)`，沿用既有摘除动作，不新增后端端点或状态字段。
5. 双语 i18n `media.episode.deckRemoveBroken` 必须同时存在于 `zh-CN` 与 `en-US`。

**判据**：`verify_bug1357_deck_broken_fallback.cjs` 静态 S1–S4 + `--teeth` 四组变异（删 `onError` / 删占位 testid / 删摘除按钮 / 断 `detachImage` 接线）必红且 exit 1。

## 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-11-27「那个一键生成浏览图的BUG修复了吗? 可以说是需求.」→ 追问后「雪碧图,视频抽帧等等」 | 这是**显式生成入口需求**，不是底层抽帧能力坏了；按需求登记，不冒充已修 BUG | `feature-playback.md §6.4`；git-bug BUG-1201 |
| `M2` | 2026-11-27「视频详情换图加载卡死,都在这个需求的延伸,还有大量的.我之前提过,你又忘记记录了.」 | 换图器候选卡死、请求洪峰、失败退避、候选分页并入同一需求簇；禁止拆成互相看不见的孤立单，禁止用静态绿冒充真栈已修 | `feature-playback.md §6.4`；本文件 §5 / §7 |
| `M3` | 2026-11-27「首先是功能位置,我定位是在媒体库或者媒体库详情...评估并补充完整功能,模块和设计,然后修复添加这个问题」 | 落点取**媒体库详情**（剧集维度天然对齐「每一集」）；动作是显式生成全部可浏览帧图；规格补齐后才落代码 | 本文件；`SeriesDetail.tsx` 顶层 `series-actions` |
| `M4` | 2026-11-30「逐条抽帧生成；已生成的条目只读缓存，不会重复启动 ffmpeg。动作卡死,操作逻辑有问题. 图片只有帧图,从视频的浏览图没有. 每次进入都会清零重新生成.」 | 交付后 NG 复报：① 串行批量 + busy 期禁关闭 = 假死；② 只产雪碧图，无 `media_item.poster` 静态浏览图；③ 前端 `previewResults` 挂载即空，未读服务端缓存态。三项均**未修**，stage 退回 `分析`；当时「浏览图」准确所指未定，已由 M5 裁定为「写 `media_item.poster`，从雪碧图裁剪、不另起 ffmpeg」 | 本文件「复报诊断」节；git-bug BUG-1201 `68b8dd6` 复报评论；M5 |
| `M5` | 2026-11-30「你的逻辑从底层就有问题,所有生成的图要么为了浏览,要么为了换图.核心还是生成完成存储. 这几个基础点解决了才是后续逻辑稳定的原因. 3个选项全都乱七八糟.」+「三项一起修」 | 用户否定产品形态选项，裁定底层模型：生成图按消费者分两类（浏览 / 换图），核心是**生成完成即存储**；三项一起修。落点：① 一次生成落雪碧图 + `media_item.poster`（从同一张雪碧图裁剪，零新增 ffmpeg）；② 前端逐条 POST、逐条回填、可取消、关闭不被 busy 挡住；③ 面板打开走纯读 status 端点回填，不再清零 | 本文件 §1 / §4.1 / §4.5 / §4.6 / §5 / §6 / §7；git-bug BUG-1201 |
| `M6` | 2026-11-30 四图三报：「内容溢出了. 我提出的那些问题一个都没有改啊!」「按钮和内容重叠,影响观看效果,回退复发.」「标题逻辑失效,多个组,每个组包含一个或者多个视频,标题猜测完全无效化.」 | 交付后 NG：M5 的存储层修复未被用户认可，回退/关联问题扩为三项几何与标题逻辑缺陷。裁定三项均按结构修：下载弹窗三段式、收集规则动作层让位、多组入库标题猜测走 `cleanTitle` 公共真源；不推翻 M5 存储模型。BUG-1201 从 `stage:完成` 退回分析/执行 | `docs/design/specs/ui-regression-fixes-2026-11-30.md`；git-bug BUG-1201 |
| `M7` | 2026-11-30「图片生成异常: encode browse poster: The encoder or decoder for Jpeg does not support the color type `Rgba8`」 | M5 落库出口的真实缺陷：雪碧图源为带 alpha 的 PNG 时，裁剪帧保留 `Rgba8`，JPEG 编码器直接拒绝。裁定写 JPEG 前统一经 `encode_poster_jpeg()` 把 alpha 合成白底再转 `Rgb8`；禁止丢弃 alpha（透明像素变黑）。已独立建 BUG-1205 | 本文件 §4.1；`download-engine/crates/orig-media/src/routes.rs`；git-bug BUG-1205 `d7ecb4c` |
| `M8` | 2026-11-30「逐条生成并落库：雪碧图供换图，浏览图供媒体库卡片；再次打开只读已存结果，关闭即取消后续未提交条目。生图失败. 图存在应该给与浏览显示…逻辑警告大量修复毫无改进.」 | M7 只修编码出口，未修产物事实与显示状态的分裂：单一 `status` 让「浏览图失败」掩盖已落盘雪碧图，纯读端点把 `sprite_only` 压成 `missing`。裁定两种产物各有事实字段（`has_sprite` / `poster`+`has_poster`），显示与换图只认事实；新增 `sprite_only` 保留原文原因且仍可换图/重试；逐条 POST + abort 与纯读回填语义保持不变。已独立建 BUG-1206 | 本文件 §4.1 / §6；`download-engine/crates/orig-media/src/routes.rs`；`tauri-shell/src/components/media/SeriesDetail.tsx`；git-bug BUG-1206 `aee54a9` |
| `M9` | 2026-12-01「生成的图片只有图片1可以浏览,其他都看不了. 而且生成的图片为什么一个视频只有2张? 是不是有遗漏?」 | 用户问答裁定：① **确认存在** = 生成面板里雪碧图（图片1）能点开 Lightbox、浏览图 poster（图片2）是纯 `<img>` 点不开；② 换图器候选点不开 / 灯箱翻页看不到 ⇒ 不确认、不在本次范围；③「2张」选「只要修好能看就行」为**必须**，逐帧浏览与多张浏览图只评估不交付。真栈：60 视频 6 ready / 17 sprite_only / 37 missing，manifest 36–100 帧 ⇒ 数量无遗漏，缺陷只在浏览图不可放大。已独立建 BUG-1212。修法：把 `preview-frames-poster` 从纯 `<img>` 改为与雪碧图同款 `<button>` 开 Lightbox（src=poster data-uri），不动生成数量 / 换图器 / 状态分型 | 本文件 §2 / §3 / §4.3；`tauri-shell/src/components/media/SeriesDetail.tsx`；`docs/standards/ui-entries.md`；git-bug BUG-1212 `6d8ca05` |
| `M10` | 2026-12-01「媒体库详情,更换图片功能,仍然无法更好取帧图. 雪碧图无法显示,选择. 帧图无法选择.」 | 真栈取证：60 视频 23 有雪碧图 / **34 本体在盘但未生成** / 3 本体缺失，后端生成能力正常（3756 实测 85s 且生成后候选立即可选）。三条根因：未生成候选 `disabled` 只剩灰块无出路、雪碧图缩略图仅 77×46px 装 1600×900 原图、每集只出中间帧且 `poster_item_id` 契约无「第几帧」。用户问答裁定 **L1+L2+L3 全做**，34 集**按需生成（点到才生成）**。L1 已独立交付 `fc28a4f9`；L2 落点见 §4.7 / §4.8，判据 `verify_bug1215_frame_pick.cjs`（14/14 + teeth 0/14）。git-bug BUG-1215 `1d4cea3` | 本文件 §4.7 / §4.8 / §4.9；`download-engine/crates/orig-media/src/{media,routes}.rs`；`tauri-shell/src/{api/media.ts,components/media/SeriesDetail.tsx}` |
| `M11` | 2026-12-02「浏览图大小为什么都不一致? 还有如果图库中没有浏览图是不是补足N张浏览图? 感觉这个可以增加一个开关选项.」+ 截图 | 已确认：截图两种产物 CSS 尺寸本就不同且各自随源宽高比浮动；`media_item.poster` 是单张标量，N 张是雪碧图帧格而非浏览图，无遗漏。落 P1 固定显示槽 + P2「补齐缺失浏览图（1 张/条）」开关的建议；P3「N 张浏览图图库」属新产物，不混成开关补丁。本节点只落评估与硬约束，未改产品代码 | 本文件 §9；`tauri-shell/src/components/media/SeriesDetail.tsx`；`download-engine/crates/orig-media/src/routes.rs` |
| `M12` | 2026-12-02「1.换图边框出现回退样式问题. 2.换图功能失效. 2个换图功能1个有效1个无效. 3.浏览图无法正常在集中显示,集无图.」+「更换主图」按钮截图 | 已定位：两颗换图按钮当前源码仍共用 `POSTER_PICK_BTN_CLASS`，本轮无样式回退提交，局部截图不足以做几何判定；**功能失效根因**是逐帧面板 onClick 无条件写 episode，不读 `pickTarget`，cover 目标选帧后封面不变；**集无图**是封面只认 `media_item.poster`，`poster_frame_index` 只在 episode，运行时抽帧不落库。修法边界：P0 逐帧遵守受体（最小收窄入口或新增 `cover_frame_index`），P1 集无图认已落盘产物，样式必须几何判据。未改产品代码 | 本文件 §10；`tauri-shell/src/components/media/SeriesDetail.tsx`；`tauri-shell/src/lib/episodePresentation.ts`；`download-engine/crates/orig-media/src/media.rs` |
| `M13` | 2026-12-02「从图片来看,底部是脱离整体框的,所有导致移动上去底部框圆角被破坏.我感觉需要重新设计这个组件,让点击按钮不在超出规格.」 | 确认不是“样式回退”，而是全宽贴片依赖父级裁切 + `backdrop-blur` 合成层导致底部方角露出。裁定：收口为唯一 `PosterPickButton`，按钮自带 `rounded-b-lg` 与父框对齐，去掉 `backdrop-blur`，聚焦环改 inset；仍保持全宽底部贴片，不改成图外按钮。已落地并加静态判据 | 本文件 §3 / §10.4；`tauri-shell/src/components/media/SeriesDetail.tsx`；`tauri-shell/verify/verify_poster_pick_geometry.cjs` |
| `M14` | 2026-12-02 六条复报（红框错误筛选 / 换图逻辑 / 浏览图大小再发 / 次工具栏 px / TG 点击卡死 / TG 只看缺失） | **① 红框错误筛选**：文件域「全部水印判定」是恒空壳 —— 真栈 2210 条 `media_item` 仅 3 条非零判定（全 =2），且全在 `.blobs/<hash>`，而 `/api/files` 跳过一切 `.` 开头目录 ⇒ 文件域 `verdictOf()` 恒 0 ⇒「未标注」≡「全部」、「原厂·优质」恒 0 行、「脏水印」恒 0 行（全库 0 条）。按域界限 + 存在≠可用 + BUG-467 三条同向裁定：**撤销文件域次工具栏整行**，水印判定唯一落点回到网格分类视图（服务端过滤真收敛）；并移除文件域行集的 `watermarkVerdict` 过滤，杜绝「网格选了判定→切文件域整页 0 行」的跨视图污染。**② 换图受体**：逐帧入口只对 `pickTarget==='episode'` 开放 + onClick 受体守卫（`media_series` 无 `cover_frame_index`，cover 目标没有帧号可写）。**③ 浏览图大小**：两类图外框统一 `h-24 w-24` 固定槽 + 内图 `object-contain`（M11 的 P1 落地）。**④ 次工具栏 px**：三个下拉去掉 `h-7 text-[11px]` 覆写，回到 `NativeSelect` 默认 `h-8` + `text-xs`(12px) —— 11px 不在 `style.md` §3 的 13/12/10 三档里，h-7 与工具栏 h-8 同屏不齐。**⑤ TG 点击卡死**：频道/分组/监控三个 state 用模块级 last-known 初始化，数据 effect 去掉 `alive` 门槛（旧链路 health→3 页串行 fetchDialogs，538 频道期间纯空白）。**⑥ TG 只看缺失**：加 `onlyMissing` 开关，显示口径收敛到与 `ingest()` 同一个 `!m.downloaded` 判据 | 本文件 §3 / §9；`MediaLibraryPanel.tsx`；`SeriesDetail.tsx`；`TgPanel.tsx`；`TgFilterPanel.tsx`；判据 `verify_media_filter_surface.cjs` / `verify_poster_pick_target.cjs` / `verify_preview_frame_slots.cjs` / `verify_tg_panel_first_paint.cjs` / `verify_tg_filter_only_missing.cjs` |
| `M15` | 2026-12-08「选帧的浏览图显示有问题,被不正常截取了. 生成图的清晰度也有问题,需要稍微再清晰点,现在打开就是马赛克.」 | 两项根因分离：① 选帧格按原生像素定位背景、显示槽却是弹性的 ⇒ 单格被切；统一改百分比背景映射（分母 `cols`，因为 ffmpeg 恒 10×10），两处消费点共用同一 helper。② 单格长边 160 + mjpeg `-q:v 7` + 默认 JPEG 75 ⇒ 放大即马赛克；长边提到 384、`-q:v 4`、JPEG 88，并升 `SPRITE_REV v4` 让旧低清缓存失效。守 BUG-1201 M5「唯一 ffmpeg 真源」不变 | 本文件 §4.1 / §4.10；`docs/design/decisions/sprite-frame-clarity-2026-12-08.md`；`download-engine/crates/orig-media/src/routes.rs`；`tauri-shell/src/lib/spriteFrame.ts` / `components/media/SeriesDetail.tsx`；git-bug BUG-1301 `5100ecd` |
| `M16` | 2026-12-08 16:28「点击图片显示的浏览图在弹窗后面出现…清晰度还是不够…配置里面添加媒体库相关设置…设置播放区间的时候如果有雪碧图是不是可以浏览了…浏览图先生成,雪碧图作为后台任务…图片生成转码放在后台任务列表里面」 | BUG-1301 NG 退回；新开 BUG-1302。五项裁定：灯箱升到 `z-[70]`；四项媒体库质量配置受 ffmpeg gate 并参与产物版本键；区间编辑只读雪碧图帧条；`ensure_preview_artifacts()` 先浏览图后雪碧图；后台作业进任务列表，底栏不逐 ffmpeg 常驻 | 本文件 §4.11–§4.14 / §5 / §6 / §7；`decisions/media-preview-quality-and-background-jobs-2026-12-08.md`；`specs/feature-play-interval-toggle.md §8`；`specs/shell-statusbar.md §8`；git-bug BUG-1302 |
| `M17` | 2026-12-08 17:33「生成的图为什么有点清晰有的模糊? 一个视频,一样的参数,理应一样啊」 | 新开 BUG-1303。根因是同一条视频有两条浏览图落库路径（单帧直出一次编码 vs 雪碧图裁片二次编码）。裁定浏览图只归单帧直出；`ensure_sprite_manifest()` 与全部 sprite 读端点只服务换图，绝不写 `media_item.poster`。判据先用污染雪碧图的行为证红，再改代码 | 本文件 §1 / §4.1 / §4.12 / §4.15 / §5 / §6.2；`verify_bug1303_preview_clarity_consistency.cjs`；git-bug BUG-1303 `1bc4a10` |
