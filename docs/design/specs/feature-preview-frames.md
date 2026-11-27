---
status: implemented
topic: media-library
module: engine+shell
date: 2026-11-27
decided-by: 用户（2026-11-27「首先是功能位置,我定位是在媒体库或者媒体库详情. 操作是点击后需求化所有图片,雪碧图,浏览图,等等从视频获取. 评估并补充完整功能,模块和设计,然后修复添加这个问题. 并结合当前换图优化设计功能.」）
decided-at: 2026-11-27
landed-in: tauri-shell/src/components/media/SeriesDetail.tsx,tauri-shell/src/api/media.ts,download-engine/crates/orig-media/src/routes.rs,download-engine/crates/orig-daemon/src/routes.rs
superseded-by: —
scope: 媒体库详情「生成浏览图」：从视频显式生成雪碧图/抽帧浏览图，帧格可浏览并作为换图候选；BUG-1201 需求簇的模块规格
enforced-by: 改预览帧生成入口、批量端点、换图候选抽帧或 SpriteThumb 前先对齐本文件 §4–§7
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
  2. 展示逐条生成结果与真实帧格，帧格可在换图器里作为本集主图 / 剧集封面候选。
  3. 把「换图器打开时几百个 `/sprite` 同时触发生成」的隐式风暴，收敛为**用户先显式生成、换图器只读缓存**的两段式节奏。
- **不做什么**：
  - 不在播放器内触发；播放会话存活期 ffmpeg 恒 0（`feature-playback.md §6.1` / BUG-1044 A）不退让。
  - 不新增第二套 ffmpeg 拼图逻辑；唯一生成真源是 `orig-media/routes.rs::ensure_sprite_manifest()`（`feature-transcode-budget.md §4`）。
  - 不把视频本体塞进 `<img>` 当缩略图（黑框），不把抽帧结果直接写进 `media_episode_image`（那是「挂图」语义，不是可再生产物）。
  - 不改投递形态、不改 `/raw` 直投默认、不改换图器 C2 候选层序。
- **单一真源**：
  - 生成：`ensure_sprite_manifest()`（`routes.rs:7101`）；批量端点只逐条调用它。
  - 产物命名：`sprite_files()` + `SPRITE_REV`（`routes.rs:7091-7097`）。
  - 失败退避：`SPRITE_FAIL_SUFFIX` / `SPRITE_BACKOFF_SECS` / `SPRITE_MAX_AUTO_ATTEMPTS`（`routes.rs:7950-7957`）。
  - 前端抽帧候选渲染：换图器 `SpriteThumb`（`SeriesDetail.tsx:226-319`），`data-ready=0` 不可点。
- **分层归属**：engine（`orig-media/routes.rs` 批量端点 + daemon 路由注册）+ shell（`api/media.ts`、`SeriesDetail.tsx`、i18n、UI 入口台账）。

---

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | `series-preview-frames` | 详情级「生成浏览图」入口 | `detail.episodes` 派生视频集数 | 有 ≥1 条可生成视频时渲染；生成中 `disabled` | 无视频集 ⇒ 按钮不渲染，不展示死按钮 |
| 2 | `preview-frames-dialog` | 生成 / 浏览面板 | 本地 state | 点入口打开；`DialogShell` 非模态遮罩（点框外不关） | 关闭后清空结果态 |
| 3 | `preview-frames-progress` | 已处理 / 总数 | `data-done` / `data-total` | 生成中显示 | 未开始 `done=0`；总数来自去重后的视频集数 |
| 4 | `preview-frames-row` | 单集结果行 | 批量响应 `results[]` | 每个视频集一行 | 状态见 §6；原因原文单独一行 |
| 5 | `preview-frames-status` | 该集生成结论 | `data-status`（英文枚举，不翻译成中文做判据） | 每行必现 | 未知状态按 `failed` 呈现并保留原文 |
| 6 | `preview-frames-reason` | 失败 / 退避原因原文 | `reason` | 仅非 `ready` 且有原因时 | 空原因不渲染空壳；不改写为笼统「失败」 |
| 7 | `preview-frames-jpg` | 真实雪碧图帧格 | `mediaItemSpriteJpgUrl(itemId)` | 仅 `status=ready` 的行 | 图片 404 时显示 `preview-frames-no-image`，状态仍 `ready`（清单在盘但图坏，如实暴露） |
| 8 | `series-cover-generate` | 换图器内「生成本集浏览图」 | `pickEp.itemId` | 仅 `pickEp.kind==='video' && itemId>0` | 无视频本体的集不渲染 |
| 9 | `preview-frames-open-picker` | 从面板直接打开换图器 | 本地回调 | 面板有就绪项时 | 不改数据，只切面板 |

---

## 3. 渲染规范

- **容器与布局**：详情级入口放在 `data-testid="series-actions"` 的 `SecondaryToolbar` 内，跟现有按钮同为 `variant={TONE_VARIANT.subtle}` / `size="xs"` / `h-7`；位置在「整理」与「合并」之前，属于「内容准备」组，不挤占删除的末位。
- **面板**：`DialogShell`（`components/ui/dialog.tsx`），`overlayClassName="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6"`，`shellClassName="w-full max-w-2xl"`，`closeTestId="preview-frames-dialog-close"`；遮罩**不绑定点击关闭**（BUG-560），标题行 ✕ / Esc / 显式「关闭」三条路可用。
- **视觉密度**：沿用 `text-xs`（11–12px）、`gap-2`、`rounded border-border-subtle`、既有 `Button` token；行内状态用 `data-status` 而非颜色硬编码，避免引入新配色。
- **帧格**：`preview-frames-jpg` 是 `<img src={mediaItemSpriteJpgUrl(id)}>`，`h-10 w-auto object-contain`；点击进既有 `Lightbox` 看整张网格图（`Lightbox` 点图 / 遮罩 / Esc / ✕ 均可关，BUG-1197）。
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

- **实现约束**：
  - 逐条串行调用 `ensure_sprite_manifest(&st, id).await`；`Ok(Some(_)) → ready`，`Ok(None) → not_applicable`，`Err(e) → classify_sprite_error(e)`。
  - 批量全局互斥（`SPRITE_BATCH_LOCK`），同键并发仍由 `SPRITE_LOCKS` 单飞兜底；同一内容键已有 json+jpg ⇒ `ensure_sprite_manifest` 直接返回缓存，**不重复 spawn**。
  - 仍过 `transcode_slots().acquire()`（在 `ensure_sprite_manifest` 内部，不另开闸门）；生成结束 permit 由 RAII 释放，ffmpeg 回 0。
- **失败语义**：端点自身 500 只表示整体处理失败；单条失败一律通过 `results[].status/reason` 如实返回，**不折叠成整体失败**。
- **缓存**：无前端缓存；每次点击都是显式动作。服务端产物按 content key 缓存。

### 4.2 `GET /api/media/items/:id/sprite`（既有，只读清单）

- 客户端：`api/media.ts::mediaItemSpriteUrl(id)`；响应 `SpriteManifest`（`image / cols / rows / count / interval / tile_w / tile_h / duration`）。
- 生成成功后是**缓存命中**；未生成时该 GET 会触发生成（既有行为），因此换图器大批量请求必须建立在「先显式生成」节奏上（§5）。
- `404` = 不适用（非视频 / 无字节 / 无时长）；`503` = 生成失败 / 退避 / ffmpeg 不可用，原因在 body。

### 4.3 `GET /api/media/items/:id/sprite.jpg`（既有，图片本体）

- 客户端：`api/media.ts::mediaItemSpriteJpgUrl(id)`（**新增导出**）。
- `404` = 清单在但 jpg 未落盘 / 损坏；面板显示 `preview-frames-no-image`，不改 `status`。
- 响应带 `Cache-Control: private, max-age=86400`（`routes.rs:7343`）；内容键变更由 manifest 的 `?ver=` 承担，jpg 端点本身不额外加参数。

### 4.4 换图候选（既有，不新增）

- `layerSeries` 里视频本体作为 `kind:'video'` 候选（`SeriesDetail.tsx:1963-1986`），渲染走 `SpriteThumb`（`routes.rs` 的 `/sprite`），`data-ready=0` 不可点（`ui-entries.md` 的 `series-cover-option-sprite` / `series-cover-option-pending`）。
- 生成成功后用 React `key` 强制 `SpriteThumb` 重挂载（**不改其 effect 依赖**，BUG-1057 静态判据保持 `useEffect(..., [itemId])`），让缓存帧立刻出现在换图候选里。

---

## 5. 更新频率与刷新模型

- **通道**：单次显式 POST（A 类动作），无轮询、无 SSE、无定时器。
- **节奏**：一键生成 = 1 个 POST，后端串行处理 N 条；前端在响应回来前 `disabled`，不逐条轮询。
- **门控条件**：入口只在媒体库详情（`SeriesDetail`）渲染；播放器打开期间不渲染此入口；面板打开期间允许 ffmpeg，关闭面板不取消已提交的后端的批量请求（响应照常回填，避免「关掉就不知道结果」）。
- **同源纪律**：批量生成与换图器 `/sprite` 共用 `ensure_sprite_manifest()` 一份真源；不新增第二条 ffmpeg 拼图、不新增第二份产物命名。
- **性能判据**：同内容键重复点击 ⇒ 服务端读缓存、ffmpeg 进程数 0；换图器首开时每个视频最多 1 次 `/sprite` 请求（`SpriteThumb` 的 `cbRef` + `AbortController` 防线保持，BUG-1057），不得出现「请求 → onReady → 父重渲染 → 再请求」循环。
- **请求上界**：面板批量 1 次 POST；换图器「其他图片」层元数据 1 次 `cover-candidates`，分批 `PICK_RENDER_BATCH = 40` 渲染（`SeriesDetail.tsx:2110`）。

---

## 6. 状态语义与判据

### 6.1 单条状态（后端 `status` 字符串唯一口径）

| `status` | 触发条件 | 界面文案键 | 可点 / 可换图 |
|---|---|---|---|
| `pending` | 前端请求在途（**本地态**，后端不返回） | `media.previewFrames.generating` | 否 |
| `ready` | manifest + jpg 均在盘 | `media.previewFrames.ready` | 是 |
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
3. 唯一生成真源 `ensure_sprite_manifest()`；新增第二套 ffmpeg 拼图代码 ⇒ FAIL。
4. 同内容键已有产物时重复点击不得 spawn ffmpeg；内容键变化（换源 / 重缓存）必须能重新生成。
5. `data-ready=0` 的换图候选不可点；视频候选必须渲染为抽帧格，不得 `<img src=video>`。
6. 失败分型必须落到 §6.1 的枚举与原文原因，不允许统一折叠成「生成失败」。
7. 规格先于代码：本文件落盘后才允许改产品代码（`docs/standards/module-spec.md`）。

---

## 7. 验收判据

- **可核验探针**：
  - `series-preview-frames`、`preview-frames-dialog`、`preview-frames-dialog-close`、`preview-frames-progress`、`preview-frames-row`、`preview-frames-status`、`preview-frames-reason`、`preview-frames-jpg`、`preview-frames-no-image`、`preview-frames-open-picker`、`preview-frames-generate`、`preview-frames-close`、`series-cover-generate`。
  - 新入口全部登记 `docs/standards/ui-entries.md`；`python scripts/check_ui_entries.py` 必须 PASS。
  - 双语键 `media.previewFrames.*` 在 `zh-CN.json` / `en-US.json` 同时存在；`scripts/check-i18n-keys.py` PASS。
  - `tauri-shell/verify/verify_bug1201_preview_frames.cjs`：常态断言入口 / 批量端点 / 状态分型 / 单飞真源 / 播放期隔离 / 双语键 / UI 登记；`--teeth` 逐项反向变异必须 FAIL + exit 1（装回第二套 ffmpeg、移除播放期隔离、去掉 `data-ready=0` 禁用、把失败折叠成统一文案、绕过 `ensure_sprite_manifest` 各自判红）。
  - `download-engine/verify/verify_bug1201_live_api.py --base <daemon>`：需 dev 栈运行；断言 422 边界、单条结果形状与状态分型、同键二次缓存命中、生成结束 ffmpeg 归零；无 video 样本时 L3–L5 标 SKIP 不算绿。
- **正向（真栈）**：媒体库详情点「生成浏览图」→ 面板列出本剧全部视频集；点「生成全部」后逐行变 `ready`，帧格真实出图；同一批再次点击不新增 ffmpeg 进程（`GET /api/media/transcode/active.count` 回 0）；打开换图器，本剧层的视频候选 `data-ready=1` 且可点选；换图写入后详情主图变化。
- **反向（必须 FAIL + exit 1）**：① 在播放器打开状态下让入口渲染或让 `/sprite` 触发生成；② 换图器出现 `<img src=视频本体>` 或 `data-ready=0` 仍可点；③ 后端批量端点绕开 `ensure_sprite_manifest()` 自行 spawn ffmpeg；④ 把 `throttled` / `disabled` / `exhausted` 折叠成同一个「生成失败」；⑤ 换图器打开时同一 item 的 `/sprite` 请求随父重渲染递增（BUG-1057 回归）。
- **门禁归属**：`npx tsc --noEmit`、`cargo test -p orig-media`、`cargo check -p orig-daemon`、`scripts/check-docs.py --changed-only docs/design/specs/feature-preview-frames.md`、`scripts/check_ui_entries.py`、`scripts/check-i18n-keys.py`、`tauri-shell/verify/MANIFEST.md`。
- **交付**：`scripts/check-delivery.py` PASS，`bin/orig-hub.exe` 更新；真机 GUI 验收交用户（`BUG-1201` 保持 OPEN 直到用户按编号确认）。

---

## 8. 变更记录

| 日期 | 变更 | 证据（commit / 代码位置 / BUG） |
|---|---|---|
| 2026-11-27 | 初版模块规格：按用户裁定补齐入口、批量端点、状态分型、刷新模型、验收与反向判据 | 用户原话 M1/M2/M3；`feature-playback.md §6.4`；git-bug BUG-1201 |
| 2026-11-27 | 落地：详情入口 + 换图器单集入口 + 批量端点 + 双语 + UI/面台账；静态门 17/17、反向 6/6、单测 2/2、`cargo check` / `tsc` PASS | BUG-1201；本文件 `landed-in` |

## 讨论节点台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M1` | 2026-11-27「那个一键生成浏览图的BUG修复了吗? 可以说是需求.」→ 追问后「雪碧图,视频抽帧等等」 | 这是**显式生成入口需求**，不是底层抽帧能力坏了；按需求登记，不冒充已修 BUG | `feature-playback.md §6.4`；git-bug BUG-1201 |
| `M2` | 2026-11-27「视频详情换图加载卡死,都在这个需求的延伸,还有大量的.我之前提过,你又忘记记录了.」 | 换图器候选卡死、请求洪峰、失败退避、候选分页并入同一需求簇；禁止拆成互相看不见的孤立单，禁止用静态绿冒充真栈已修 | `feature-playback.md §6.4`；本文件 §5 / §7 |
| `M3` | 2026-11-27「首先是功能位置,我定位是在媒体库或者媒体库详情...评估并补充完整功能,模块和设计,然后修复添加这个问题」 | 落点取**媒体库详情**（剧集维度天然对齐「每一集」）；动作是显式生成全部可浏览帧图；规格补齐后才落代码 | 本文件；`SeriesDetail.tsx` 顶层 `series-actions` |
