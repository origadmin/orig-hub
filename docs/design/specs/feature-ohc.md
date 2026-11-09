---
status: superseded
topic: delivery
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-08 07:58 裁定「不压缩 / 切片零转码 / 禁 MSE-HLS」；2026-11-09 质询「.ohc 格式设计在哪，顺便把设计标准梳理下」）
decided-at: 2026-11-08
landed-in: download-engine/crates/orig-media/src/och.rs; download-engine/crates/orig-media/src/transcode.rs; download-engine/crates/orig-media/src/routes.rs
superseded-by: docs/design/decisions/ohc-core-ruling-2026-11-09.md
scope: 合集专有格式 `.ohc` 端到端链路（剧集详情入口 → 参数对话框 → 打包作业 → 格式转换页 → 逐段播放器 → 接口 / 频率 / 字段）
enforced-by: 已 superseded，不再是现行真源；本文件只作旧载体（ffmpeg 切片拼包）的历史证据。播放投递方案已由两轮实测定案，见 docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′：虚拟索引 + 按集 Range 直投）；容器字节布局与端点字段须依 docs/standards/module-spec.md 另立规格
ref: docs/standards/design-doc-standard.md（14 章模板）；docs/standards/ohc-format.md（同样已 superseded 的旧格式规格）；docs/design/INDEX.md §0（功能导航）；docs/bugs/BUG-851.md（原始裁定与实现进度证据）；docs/design/decisions/ohc-core-ruling-2026-11-09.md（现行唯一裁定）；docs/design/decisions/ohc-carrier-redesign-2026-11-09.md（已撤回的重裁裁定）
---

# `.ohc` 合集容器 · 功能设计书

> **这份文档回答什么**：用户 2026-11-09 的质询——「看下 `.ohc` 格式设计在哪？这里顺便把设计标准梳理下。」
>
> **核查结论（先说结果）**：改功能**已落地**，但格式设计**此前没有正式文档**。
> `docs/` 全量检索 `.ohc` / `OHC1` / `OrigHub Collection` 只命中 `docs/bugs/BUG-851.md`
> 与 `docs/bugs/README.md`；四桶设计文档中零份规格，代码 `och.rs:3` 反而把缺陷档写成「设计真源」。
> 本轮补 **`docs/standards/ohc-format.md`（格式唯一真源）** + **本文件（端到端检索主线）**，
> 并把 `BUG-851.md` 留作证据档。**本轮未改任何代码。**
>
> **用法**：先看 §0 速查表。格式字节布局去 `ohc-format.md`（不在此复制），
> 链路/按钮/接口/字段在本文件 §2–§11，偏差与待裁定项集中在 §14。
>
> **★ 路径缩写约定**（本文件内唯一合法简写，均可从仓根唯一定位；`<缩写>:<行>` 或 `<缩写>::<符号>`）：
>
> | 缩写 | 完整路径 |
> |---|---|
> | `och.rs` | `download-engine/crates/orig-media/src/och.rs` |
> | `transcode.rs` | `download-engine/crates/orig-media/src/transcode.rs` |
> | `routes.rs` | `download-engine/crates/orig-media/src/routes.rs` |
> | `api/transcode.ts` | `tauri-shell/src/api/transcode.ts` |
> | `SeriesDetail.tsx` | `tauri-shell/src/components/media/SeriesDetail.tsx` |
> | `CollectionPackDialog.tsx` | `tauri-shell/src/components/media/CollectionPackDialog.tsx` |
> | `CollectionPlayer.tsx` | `tauri-shell/src/components/media/CollectionPlayer.tsx` |
> | `TranscodePanel.tsx` | `tauri-shell/src/domains/plugins/TranscodePanel.tsx` |
> | `store.rs` | `download-engine/crates/orig-media/src/store.rs` |
> | `BUG-851.md` | `docs/bugs/BUG-851.md` |
> | `BUG-850.md` | `docs/bugs/BUG-850.md` |
> | `data-refresh.md` | `docs/standards/data-refresh.md` |
> | `module.md` | `docs/standards/module.md` |
> | `buttons.md` / `dialog.md` | `docs/standards/buttons.md` / `docs/standards/dialog.md` |
> | `ui-entries.md` | `docs/standards/ui-entries.md` |
>
> 除上表外的所有路径一律写仓根全路径；`❌ 待补` 的功能设计书文件名（如 `feature-media-episode.md`）
> 是**尚未创建的目标文件**，不是现存证据路径。

---

## 0. 一屏速查：我要查 X → 去哪

| 我要查… | 第一站 | 状态 |
|---|---|---|
| `.ohc` 整体链路（就是本页） | **本文件 §1–§14** | ✅ |
| **格式长什么样、字段几位、字节序** | **`docs/standards/ohc-format.md`（唯一真源）** | ✅ 本轮新建 |
| 用户说的「解码后的 ts/hls 完整文件」对不对 | **本文件 §1 语义对照表 + §14 第 1 项（待裁定）** | ⚠️ 需用户裁定 |
| 当初为什么这么设计、谁拍的板 | `docs/bugs/BUG-851.md §用户构想 / §已拍板 / §触发模型重裁` | ✅ 证据档 |
| 零转码与不压缩的实测依据 | `docs/bugs/BUG-850.md §基线 E / §基线 F` | ✅ |
| 「把编码移出播放关键路径」的大背景 | `docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1 / §2.2` | ✅ |
| 从哪点进来、有哪些按钮 | 本文件 §2 / §4 + `tauri-shell/src/components/media/SeriesDetail.tsx:2229,2613` | ✅ |
| 参数对话框长什么样、能填什么 | 本文件 §5 / §7 + `tauri-shell/src/components/media/CollectionPackDialog.tsx` | ⚠️ 有一个字段断点，§14 第 6 项 |
| 组件谁是真源、怎么分层 | 本文件 §6 | ✅ |
| 调哪个接口、参数与响应 | 本文件 §9 + `download-engine/crates/orig-media/src/routes.rs:9095-9220` | ✅ |
| 多久刷一次、什么时候不请求 | 本文件 §10 | ⚠️ 与 `data-refresh.md` 有偏差，§14 第 7 项 |
| 后端怎么打包、进度怎么算 | 本文件 §11 + `download-engine/crates/orig-media/src/transcode.rs:805-1072` | ✅ |
| 验收怎么判、反向怎么证伪 | `docs/standards/ohc-format.md §4`（9 条判据）+ 本文件 §13 | ✅ |
| 原型 / 视觉稿 | **❌ 待补**（见 §12） | ❌ |
| 跳过区间、少下载字节 | **未落地**：播放器无 skip 逻辑（§14 第 10 项） | ❌ |

> **一句话结论**：`.ohc` 的问题不是「没实现」，是**实现写完了、规格却写在缺陷档里**。
> 本轮把它接入 `INDEX.md §0` 的功能导航，让「查格式 → 查入口 → 查接口 → 查字段」有唯一路径。

---

## 1. 功能定位与边界

**做什么**：把 N 个视频源（剧集整部 / 选中集 / 任意 `itemIds`）关键帧切片、零转码拼成
**单个 `.ohc` 文件**，注册为**一个** `media_item`；前端按段序逐段 byte-range 播放，
表现上像「单个视频连播」，但磁盘只有一份文件、一份 provenance。

**明确不做什么**：
- 不做自动触发。默认「下载完成什么都不处理」，只在剧集详情手动点按钮（`BUG-851.md §触发模型重裁`）。
- 不做导出 / EE 上传（用户裁定：导出是导出标准格式文件，与 ee 无关，`BUG-851.md §②`）。
- 不做压缩容器（不压缩、零解压即播）；「打包前先压缩」是用户显式勾选的另一次重编码作业。
- 不引入 MSE / HLS / DASH，不造全局时间轴。
- 不把段各自注册成 `media_item`。

### 1.1 ★ 用户表述 vs 仓内现行事实（2026-11-09，需澄清）

> 用户原话：「`.ohc` 相当于一个解码后的 ts,hls 完整文件，作用是为了规避
> mp4->解码->转码的二次流程，为了优化 app 播放流程和性能而设计的。」

| 用户表述 | 仓内现行事实（证据） | 判定 |
|---|---|---|
| 规避 `mp4→解码→转码` 的二次流程 | 打包走 `-c copy -f segment`，**零转码、零解码**；播放路径只有字节搬运，无编码器（`download-engine/crates/orig-media/src/transcode.rs:388-405`；`docs/bugs/BUG-850.md §基线 E` 开销 +0.02%/-0.17%） | **意图完全一致** |
| 优化 app 播放流程和性能 | 单文件单 provenance + 逐段 byte-range + 原生 `<video>` 的 controls / Range seek / playbackRate；与 `docs/design/architecture/playback-delivery-optimal-2026-10-13.md §1`「编码器放到关键路径是结构性错误」同向 | **意图完全一致** |
| 「解码后的 ts,hls 完整文件」 | `.ohc` 是自定义二进制容器 `OHC1 + index + 拼接段`；内部段是**未解码**的、各自自含 `moov` 的 mp4（`-c copy` 只 remux），**不是 TS、不是 HLS/m3u8、不是一个可直接解的完整媒体流**；`<video>` 不能直接吃整个文件（`tauri-shell/src/components/media/CollectionPlayer.tsx:7-14`） | **技术载体不一致** |
| HLS 栈 | `docs/bugs/BUG-851.md §格式规格` 与 `och.rs:15` 明确「**禁 MSE/HLS 重栈**」 | **现行规格明确禁止** |

**结论与处置**：用户说的**目的**与现行实现完全一致，但**载体措辞**与现行规格不同。
本轮按「代码前置文档以已实现为准」纪律，**不顺着措辞改写规格、不改代码**；
把「是否要把 `.ohc` 改成 TS/HLS 形态」列为 **§14 第 1 项待用户裁定**。
若真要改，那是架构变更：需新 `decisions/` 档，并同时改 `och.rs`（容器）、
`transcode.rs`（切片）、`routes.rs`（段直出）、`CollectionPlayer.tsx`（播放器），
代价包括 byte-range 单文件寻址失效、禁 HLS 铁律被推翻、零转码判据需重评。

**相邻域**：剧集域（`feature-media-episode.md` ❌ 待补）、插件/转码（`feature-plugins.md` ❌ 待补）、
播放/投递（`feature-playback.md` ❌ 待补）。

---

## 2. 入口与导航

| 入口 | 位置 | 可见条件 | 去向 | 证据 |
|---|---|---|---|---|
| 「打包整部为单文件合集（.ohc）」 | 剧集详情**头部动作行**，接在 `series-edit` 之后、`series-delete` 之前 | 剧集详情有可选集 | 打开 `CollectionPackDialog`，`itemIds` = 全季可选集 | `SeriesDetail.tsx:2225-2235`（`series-pack-collection`） |
| 「打包选中」 | 剧集详情**分集选择条**，与 `series-play-selected` 同组 | 选中 ≥1 集（否则 disabled） | 打开对话框，`itemIds` = 勾选集 | `SeriesDetail.tsx:2607-2619`（`series-pack-selected`） |
| 「播放 .ohc」 | **格式转换页**作业行 | `kind === 'collection'` 且 `status === 'done'` | 打开 `CollectionPlayer` | `tauri-shell/src/domains/plugins/TranscodePanel.tsx:853-862` |
| 进度查看 | 格式转换页队列 | 提交成功后提示「进度去格式转换页看」 | 同一队列轮询 | `SeriesDetail.tsx:2637-2640` |

- **单集行不单独加按钮**（防扩散）：选中 1 集后走「打包选中」（`BUG-851.md §设计评估 2.C`）。
- **格式开放 / UI 收敛**：容器允许任意 `itemIds`（混存不绑定同剧集），但产品入口只暴露剧集详情
  （`BUG-851.md §格式规格`）。当前没有独立「合集管理」页面。
- 入口台账：`docs/standards/ui-entries.md` 与 `docs/audit/module-surfaces.md` 两套台账需同步；
  **本轮核查未在这两份台账中发现 `.ohc` 三个 testid**，见 §14 第 9 项。

---

## 3. 用户流程

**主流程**（`BUG-851.md §设计评估 1`，已按实现核准）：

```text
剧集详情 → 点 series-pack-collection（整部）｜选集后点 series-pack-selected
  ↓ CollectionPackDialog：切片预设 / 自定义段长 / 合集标题 / 可选「打包前先压缩」/ ffmpeg 预览
  ↓ 提交 → POST /api/media/transcode/collection { itemIds, slice, compress? }
  ↓ 后端 enqueue_collection → 422 校验（源空 / 非视频 / 文件缺失 / 参数非法 / ffmpeg 未就绪）
  ↓ launch_collection（不入 Slot）→ supervise_collection 逐源切片（进度 = 已处理源数/总源数）
  ↓ och::pack_ohc 拼单文件 → upsert_media_item(kind=collection) → job.status=done
  ↓ 格式转换页作业行出现「播放 .ohc」→ CollectionPlayer 取 meta.segments
  ↓ GET /segment/:n 逐段喂 <video>，ended 自动续播；手动点段号可跳段
```

**分支流**：
- 勾选「打包前先压缩」→ 每源先走 `build_args` 重编码到 `cmp_{i}.mp4`，再切片（模式 A+B）。
- 预设 `keyframe`（≤10s，默认）/ `fine`（≤5s）/ `coarse`（≤30s）/ `custom`（自填段长）。

**异常流**：
- 提交失败 → `onError` 走 `SeriesDetail` 的 `props.onError?` 通道；成功才给瞬时回执（5s 自动消失）。
- ffmpeg 未就绪 / 源缺失 / 切片参数越界 → 端点 **422 + 原因**，不生成半成品作业。
- 运行中取消 → `supervise_collection` 每个源前查 `status == 'canceled'`，清 `work_dir` 后退出。
- 切片/打包失败 → `fail_collection` 置失败态、删半成品、清 `work_dir`。
- 播放器：meta 请求失败 → `collection-player-error`；未返回 → `collection-player-loading`；
  `segments.length === 0` → `collection-player-empty`；段端点非 done → 409。

---

## 4. 动作与按钮清单

| 动作 | 位置 / testid | 文案 | 可见条件 | 去向 |
|---|---|---|---|---|
| 打包整部 | `SeriesDetail.tsx:2232` / `series-pack-collection` | title「打包整部为单文件合集（.ohc）」（图标按钮） | 剧集详情 | 开对话框，全季 itemIds |
| 打包选中 | `SeriesDetail.tsx:2616` / `series-pack-selected` | 「打包选中」 | 选中 ≥1 集 | 开对话框，勾选集 itemIds |
| 切片预设 | `CollectionPackDialog.tsx:120` / `collection-pack-preset` | 4 档下拉 | 对话框打开 | 改 `slice` |
| 自定义段长 | `CollectionPackDialog.tsx:140` / `collection-pack-segment-time` | 数字输入 | `preset === 'custom'` | 改 `slice.segmentTime` |
| 合集标题 | `CollectionPackDialog.tsx:111` / `collection-pack-title` | 输入框 | 对话框打开 | ⚠️ **未传给后端**，§14 第 6 项 |
| 打包前先压缩 | `CollectionPackDialog.tsx:150` / `collection-pack-compress` | 复选框 | 对话框打开 | `compress = TRANSCODE_PRESETS_PARAMS.compress \| null` |
| 取消 / 确认 | `collection-pack-cancel` / `collection-pack-confirm` | 「打包 N 个源」 | `itemIds.length > 0` 且未提交中 | 关对话框 / 入队 |
| 播放 .ohc | `TranscodePanel.tsx:856` / `transcode-job-play-collection-{id}` | 「播放 .ohc」 | 合集作业 done | 开 `CollectionPlayer` |
| 播放器关闭 / 选段 | `collection-player-close` / `collection-player-seg-{i}` | 「关闭」/ 段号 | 播放器打开 | 关浮层 / 换段 |
| 队列通用动作 | `transcode-job-cancel-*` / `-retry-*` / `-remove-*` | 取消 / 重试 / 移除 | 同普通转码作业 | 复用既有队列端点 |

按钮视觉沿用 `docs/standards/buttons.md` 与 `docs/standards/dialog.md`；
本功能**不新建样式系统**（`BUG-851.md §设计评估 3`）。

---

## 5. 展示说明

| 面 | 结构 | 空 / 错 / 加载 / 降级 |
|---|---|---|
| 参数对话框 `CollectionPackDialog` | `max-w-md` 浮层：标题 + 说明 + 合集标题 + 预设下拉 (+ 自定义段长) + 压缩复选 + ffmpeg 命令预览 + 取消/确认 | 提交中禁用按钮、文案变「打包中…」；失败不经本组件展示，交由 `onError` |
| 剧集详情回执 | `series-transcode-notice` 右下角瞬时提示，5s 消失 | 成功才显示 |
| 作业行 `TranscodePanel::JobRow` | 「合集」徽标 + 标题 + 状态 + 进度条 + `%/时长/速度/ETA/大小` + `N 源合集 · 逐段播放（.ohc）` | 与普通转码行同款；`done` 才多一个「播放 .ohc」 |
| 播放器 `CollectionPlayer` | 全屏遮罩浮层：标题「合集播放（.ohc）」+ `第 n / N 段` + 关闭 + `<video controls autoPlay>` + 当前段标题/时长 + 段号按钮带 | `error` / `loading` / `empty` 三态齐备（`:68-79`） |

**降级语义**：段内 seek / 倍速交给浏览器原生；段间没有全局时间轴，
所以**不显示整部总时长进度条**（`CollectionPlayer.tsx:12-13` 明确「没有全局时间轴的假概念」）。

---

## 6. 组件排布与前端逻辑

```text
tauri-shell/src/
├─ components/media/SeriesDetail.tsx          入口 A/B；packOpen / packIds / openPack（:471-473）
├─ components/media/CollectionPackDialog.tsx  参数对话框；slice 由 preset 推导（:59-62）
├─ api/transcode.ts                          类型 + 4 个请求函数 + 切片预设/命令预览（:178-262, :402-449）
├─ domains/plugins/TranscodePanel.tsx         队列轮询 + JobRow「合集」分支（:34 import, :59, :127-153, :776, :804-883）
└─ components/media/CollectionPlayer.tsx      逐段播放器（唯一播放实现，:15-124）
```

- **分层**：依 `docs/standards/module.md`，`api/` ← `components/` ← `domains/`；播放器挂在 `domains/plugins`。
- **单一真源**：`.ohc` 的播放实现**只有 `CollectionPlayer` 一份**（`TranscodePanel.tsx:34` 是唯一 importer），
  不是 `media/VideoPlayer` 的第二套实现——注意项目铁律「播放只有一个入口」针对的是常规条目播放链，
  合集播放是 `TranscodePanel` 内的作业预览，两者不互相覆盖。
- **参数真源**：前端 `SliceParams` / `SLICE_PRESETS`（`api/transcode.ts:402-432`）必须与后端
  `SliceParams` / `slice_presets()`（`transcode.rs:285-366`）逐字段对齐；`previewSliceCommand`
  必须与 `build_slice_args`（`transcode.rs:388+`）同序。
- **二进制真源**：`download-engine/crates/orig-media/src/och.rs`（`pack_ohc` / `read_ohc_index` /
  `read_ohc_header` / `validate_ohc_magic` / `build_collection` / `slice_source_to_segments`）。

---

## 7. 展示内容与字段

> 按 `design-doc-standard.md §4.1`「汇编不复制」：**容器字节级字段表唯一真源是
> `docs/standards/ohc-format.md §2`**，本文件只列「有哪些表 + 去哪看」。

| 字段集 | 去哪看 | 本域特殊点 |
|---|---|---|
| 容器 header / index / codec 枚举 | `docs/standards/ohc-format.md §2` | `title_len` 是字节数；`index entry = 28B + title` |
| `CollectionMeta` / `CollectionSegment` / `CollectionJob` | `tauri-shell/src/api/transcode.ts:210-241` | `segments[]` 由 meta 端点从二进制 index 转换，`offset/length` 是容器绝对坐标 |
| `SliceParams` / 预设 / `previewSliceCommand` | `tauri-shell/src/api/transcode.ts:402-449` | `segmentTime` 默认 10，合法区间 0.5–600s（后端 `transcode.rs:369-383`） |
| `TranscodeParams`（可选压缩） | `tauri-shell/src/api/transcode.ts:91-153` | 勾选压缩时固定取 `TRANSCODE_PRESETS_PARAMS.compress` |
| `TranscodeJob` 展示列 | `TranscodePanel.tsx:864-888` | 合集额外显示「合集」徽标与 `N 源合集` 行 |
| i18n | `tauri-shell/src/i18n/locales/zh-CN.json`（`transcode.*`） | 部分 `.ohc` 文案为中文硬编码（如「打包选中」「播放 .ohc」「合集播放（.ohc）」），§14 第 8 项 |

**每行展示什么**：作业行显示标题 / 状态词 / 进度% / 已用时(或 用时/总时长) / 速度 / ETA / 大小；
播放器显示段标题 + 段时长 + 段号，不显示整部总时长（§5）。

---

## 8. 状态定义

| 状态集 | 合法值 | 真源 |
|---|---|---|
| 作业状态 | `queued` / `running` / `done` / `failed` / `canceled`（**5 词**） | `tauri-shell/src/api/transcode.ts:156`；`transcode.rs` |
| 作业种类 | `transcode`（默认） / `collection` | `tauri-shell/src/api/transcode.ts:200-216`；`transcode.rs:886` |
| 新条目 kind | `collection` | `transcode.rs:1046` |
| 容器 flags | bit0 `FLAG_SEGMENT_FASTSTART = 1`（初版恒置） | `och.rs:27-28` |
| 容器 version | `1` | `och.rs:24` |

**状态机**：`queued → running → done | failed | canceled`；
`supervise_collection` 每源前查 `canceled`（`transcode.rs:995-1005`），
完成后置 `done` + `progress=1.0` + `new_item_id`（`:1057-1063`）。
**注意**：`download-status.md` 的 6 词状态集属于下载域，**不适用于合集作业**——两域状态词不得混用。

**端点错误码**（`routes.rs:9128-9220`）：
`404` job 不存在 / 产物文件不存在 / 段号越界；
`400` job 不是 collection；`409` 合集未 done；`422` 入队参数非法；`500` 读 index 失败；
段 Range 越界 `416 + Content-Range: bytes */<total>`（`routes.rs:10714-10719`）。

---

## 9. 接口请求

**注册真源**：`download-engine/crates/orig-daemon/src/routes.rs:2488-2497`（3 条）。

| 方法 / 端点 | 入参 | 响应 | 实现 |
|---|---|---|---|
| `POST /api/media/transcode/collection` | `{ itemIds: i64[], slice?: SliceParams, compress?: TranscodeParams \| null }`（`CreateCollectionJobReq`，`routes.rs:9095-9106`） | `{ job: CollectionJob }`；非法一律 **422** | `routes.rs:9111-9124` → `transcode.rs::enqueue_collection` |
| `GET /api/media/transcode/jobs` | — | `{ jobs: TranscodeJob[] }`（合集同队列，含 `kind/itemIds/slice/compress`） | `tauri-shell/src/api/transcode.ts:265-268` |
| `GET /api/media/collection/:id/meta` | `:id` = **作业 id**（不是 item id） | `{ jobId, newItemId, path, version, flags, segments[{offset,length,durationMs,videoCodec,audioCodec,width,height,title}] }` | `routes.rs:9128-9168`；`api/transcode.ts:260-262` |
| `GET /api/media/collection/:id/segment/:n` | `:id` 作业 id、`:n` 段下标；支持 `Range` | **二进制**（自包含 mp4 段），`206/200/416`，MIME 默认 `video/mp4` | `routes.rs:9176-9220` → `serve_local_subrange` (`:10672`) |
| 队列通用端点 | `cancel` / `retry` / `delete` / `clear-finished` / `queue` | 同普通转码作业 | `api/transcode.ts:282-324` |

**契约要点**：
- `serve_local_subrange` 把段映射成「文件内的子文件」：客户端 Range 相对段偏移，
  响应 `Content-Range: bytes <seg_start>-<seg_end>/<total>`，`total` 取 `seg.length`。
- 前端**不直接 Range 读 `.ohc` 的 header/index**（`och.rs` 注释里的原始设想），
  改由 meta 端点代读；这是实现与原设计文档的一处收敛差异，见 §14 第 3 项。
- 写操作只有一个入口：`POST /api/media/transcode/collection`；无「编辑合集」「删段」端点。

---

## 10. 刷新频率

| 数据 | 节拍 | 触发/停止 | 证据 |
|---|---|---|---|
| 作业队列（含合集进度） | **1500 ms** 固定 `setInterval` | 格式转换面板挂载即起、卸载即停；面板打开时**无论有无活跃任务都轮询** | `TranscodePanel.tsx:59`（`POLL_MS`）、`:127-153` |
| 队列并发徽标 | 同拍 1500 ms | 同上（`fetchTranscodeQueue` 与 jobs 同 tick） | `TranscodePanel.tsx:139-145` |
| `meta` | **按需一次**（播放器打开 / `jobId` 变化） | 关闭播放器不取消在途请求 | `CollectionPlayer.tsx:29-37` |
| 段字节 | **浏览器按需 Range**（seek / 缓冲 / 换段） | 不预取全片；换段时 `<video key={seg}>` 重挂载 | `CollectionPlayer.tsx:42,82-93` |
| 服务端进度 | 每处理完**一个源**写一次 `progress` | 无定时器；`sched_notify()` 驱动调度 | `transcode.rs:1024-1025`、`:1065` |

> **★ 与 `docs/standards/data-refresh.md §0.4` 的偏差**：标准要求「SSE 推送为主、
> 轮询仅兜底 + 有活才轮 / 等值短路 / 失败退避 + 上限 5s + 空闲零 HTTP」，
> 且 `§「ffmpeg 插件落位」` 明确把转码作业列为离散事件型应走 push。
> 当前实现是**恒定 1.5s 无差别轮询**（频率本身 ≤5s 合规，但「有活才轮 / 空闲零请求」不合规）。
> 登记为 §14 第 7 项，**本轮不改代码**。

---

## 11. 后端逻辑

```text
routes.rs::create_collection_job                       422 边界
  → transcode.rs::enqueue_collection                   校验 slice / 源≥1 / kind=video /
                                                      resolve_managed_path / 文件存在 / ffmpeg 就绪
                                                      → <library_root>/collections/<sanitize_title>.ohc
                                                      → insert_transcode_job(kind=collection) + sched_notify
  → transcode.rs::launch_collection                   置 running，不入 Slot（无单一 ffmpeg 进程）
  → transcode.rs::supervise_collection                逐源 slice_source_to_segments
        ↳ och.rs::slice_source_to_segments           可选 A 压缩 → B `-c copy -f segment`
                                                     → ffprobe 取 codec/w/h/duration → 段标题
        ↳ 每源更新 progress = (i+1)/N；每源前查 canceled
  → och.rs::pack_ohc                                 header + index + 流式拼接段
  → store::upsert_media_item(kind="collection")      单 provenance → file_items_into_series
  → job.status = done / progress=1.0 / new_item_id
  → fail_collection                                  失败/取消统一收尾，清 work_dir
```

**不变式**：
1. 全程不入 Slot（合集是 N 次 ffmpeg，不是 1 个进程）；取消/失败语义仍复用既有队列。
2. 输出目录随 `library_root()` 派生，**不用 `config.download_dir` 直拼**（项目路径铁律）。
3. 源路径走 `cache::resolve_managed_path(download_root, library_root, raw)`（`transcode.rs:831-834`）。
4. `sanitize_title` 处理 NTFS 非法字符 / 控制符 / 空白折叠 / 空串 / 80 字截断（`:780-800`）。
5. 迁移幂等：旧库通过 `migrate_transcode_job_collection` 加 `kind/item_ids/slice/compress` 四列，
   旧作业 `unwrap_or` 兜底为 `transcode`（`BUG-851.md §实现进度 T2`）。
6. **零转码是可测不变式**，不是状态词（`docs/standards/ohc-format.md §3 第 4 条`）。

---

## 12. 原型与视觉稿

**❌ 待补**：`.ohc` 没有独立原型 / 视觉稿文件。现有可得的最接近材料是
`docs/bugs/BUG-851.md §设计评估 3「排版」` 的**文字描述**（左切片参数 / 右标题+压缩+命令预览，
复用 `Button` / `SelectionBar` / `Dialog` 组件，不新建样式系统），以及
`docs/design/decisions/module-restructure-2026-10-13/prototype/`（模块重构原型，**不是 .ohc 原型**）。
- 缺什么：对话框与播放器的实际布局截图 / 尺寸标注 / 与现实现的差异对照。
- 为什么缺：`.ohc` 是 2026-11-08 构想当日即定稿、11-09 落地，未走原型评审（T5 UI 半部仍待用户 dev/bin 验证）。
- 谁负责：`.ohc` 域 owner；在用户完成 dev/bin 界面验证后补一版「实拍 + 差异」，
  并按 `docs/standards/ui-change-protocol.md` 归档。

---

## 13. 验收判据

**正向（已通过的实测，见 `BUG-851.md §实现进度`）**：
- `cargo test -p orig-media och` 5 例全过（含真实 ffmpeg 端到端：零转码、索引回读、各段独立解码、开销 <1%）。
- `cargo test -p orig-media --lib` 436 passed / 1 failed（唯一失败为预存环境性
  `bug780_transcode_limits_are_bounded`，非本功能引入）；`cargo build -p orig-daemon` 通过。
- `cargo check -p orig-daemon` 通过；`tsc --noEmit` 通过（BUG-851 T5）。
- 默认不自动：下载完成后队列无 `kind=collection` 自动项。

**反向证伪（FAIL 必须 exit 1）**：`docs/standards/ohc-format.md §4` 的 V1–V9 九条判据。
补充链路级：
- 反向 A：把 `<video>` 直接指向 `.ohc` 整文件 ⇒ 必须播不出（容器头不是 mp4 box），不得判「正常」。
- 反向 B：把 `slice` 换成重编码 ⇒ 段 `codec_name` 与源不一致，零转码断言必红。
- 反向 C：作业非 `done` 时请求 `segment/:n` ⇒ 必须 409，不得返回 200 或空字节。
- 反向 D：段 Range 越界 ⇒ 必须 416，不得越界读到下一段字节。
- 反向 E：把 `meta.segments[i].offset` 错一位 ⇒ 首帧解码失败，必须判红。
- 反向 F：`itemIds` 含非视频 ⇒ 必须 422，不得包成 500。

> **GUI 终验**：沙箱跑不起 WebView2，界面存留由用户双击 `bin/orig-hub.exe` 确认
> （`BUG-851.md §实现进度 T5`）；本文件不声称 UI 已验收。

---

## 14. 已知缺口与冲突

| # | 项 | 事实 | 处置 |
|---|---|---|---|
| 1 | **★ 语义待裁定** | 用户 2026-11-09 把 `.ohc` 描述为「解码后的 ts,hls 完整文件」；现行规格是自定义容器 + 自包含 mp4 段，且**明确禁 MSE/HLS**（§1.1） | **待用户裁定**是否改变载体。本轮不改规格、不改代码；若改需新 `decisions/` 档 + 4 处实现重写 |
| 2 | 格式规格此前无正式文档 | `docs/` 中 `.ohc` 只出现在 `BUG-851.md` / `bugs/README.md`；`och.rs:3` 把缺陷档写成「设计真源」 | **本轮已修**：新建 `docs/standards/ohc-format.md` + 本功能设计书 + `INDEX.md §0` 导航 |
| 3 | 代码注释漂移 | `och.rs:14` 写「前端 Range 读 header(16B) → 再 Range 读 index」；实际前端**不读二进制**，走 `meta` 端点代读（`CollectionPlayer.tsx:34`） | 登记「待同步」；按项目约定**写文档时不改代码** |
| 4 | 规格数值偏差 | `BUG-851.md` 写「index entry ≈ 40B + title」；实现是 28B + title（`och.rs:150-154,208-225`） | 以 `ohc-format.md §2` 与代码为准；缺陷档正文按维护约定不改，已在格式标准中写勘误 |
| 5 | 设计流程与实现不一致 | `BUG-851.md §设计评估 1` 说完成后「剧集详情出现单文件合集入口」；实际只在**格式转换页** done 作业上给「播放 .ohc」（`TranscodePanel.tsx:853`），`SeriesDetail` 无播放入口 | 登记；是否补回剧集详情入口待用户裁定，不擅自加按钮 |
| 6 | **字段断点：合集标题未生效** | `CollectionPackDialog.tsx:48,108-112` 收集 `title`，但 `submit()` (`:77`) 调 `createCollectionJob(itemIds, slice, compressParams)` **不传 title**；`CreateCollectionJobReq`（`routes.rs:9095-9106`）也无该字段；产物名由首个源 title 决定（`transcode.rs:838-845,859`） | 登记为待修缺陷；需用户点名授权后才动代码，或按流程新建 BUG 档 |
| 7 | 刷新模型偏差 | `TranscodePanel` 恒定 1.5s 轮询，与 `docs/standards/data-refresh.md §0.4`「push 为主 / 有活才轮 / 空闲零 HTTP」不符（§10） | 登记为待改造；本轮不改代码 |
| 8 | 硬编码中文文案 | 「打包选中」「播放 .ohc」「合集播放（.ohc）」「N 源合集」等未走 i18n | 登记；待 i18n 域统一处理 |
| 9 | UI 台账未登记 | `docs/standards/ui-entries.md` 与 `docs/audit/module-surfaces.md` 未见 `series-pack-*` / `collection-*` testid | 登记；两套台账需同步（`docs/standards/ui-change-protocol.md`） |
| 10 | 跳过区间未落地 | `BUG-851.md §格式规格 / §设计评估` 说沿用 `computePlayedSegments` / `v.currentTime` 把「时间跳过」升级为「带宽跳过」；`CollectionPlayer.tsx` 无 skip 逻辑 | 登记为未实现；不宣称已具备 |
| 11 | 段 format 与 MIME | `SliceParams.format` 允许 `mp4/mkv/mov`（`transcode.rs:376`），但段端点 MIME 由 `.ohc` 扩展名推导兜底为 `video/mp4`（`routes.rs:10690-10697`） | 待核：非 mp4 段是否需按段 format 覆盖 MIME；列入待验证，不擅自改 |
| 12 | 相邻功能设计书仍缺 | `feature-media-episode.md` / `feature-plugins.md` / `feature-playback.md` 均 ❌ 待补 | 按 `design-doc-standard.md §5` 的「用户下一个要查的域」逐个补，不批量占位 |
| 13 | T5 UI 半部待用户验证 | `BUG-851.md §实现进度 T5` 仍写「待用户 dev/bin 验证后再确认界面存留问题」 | 保持开放；GUI 终验交用户双击，文档不代替验收 |

---

## 变更记录

- 2026-11-09 初版：按 `docs/standards/design-doc-standard.md` 14 章模板补 `.ohc` 功能设计书；
  把格式规格提升为 `docs/standards/ohc-format.md`；登记 13 项缺口与 1 项待用户裁定的语义差异。
  **未改任何代码、未改 `BUG-851.md` 正文、未改 git-bug 状态。**
- 2026-11-09 追加：用户裁定「技术载体有问题」，`status` 改 `superseded`。依
  `design-doc-standard.md §3.2`，**正文一字未改，只追加本节勘误**。未改任何产品代码。
- 2026-11-09 撤回：上一轮「载体重裁裁定」因浏览器播放核心取证错误被**整体撤回**，
  本文 `superseded-by` 改指 `docs/design/decisions/ohc-core-ruling-2026-11-09.md`；
  下方勘误节中「禁 MSE/HLS」「三项待拍板」「T01–T08」等随之作废。用户原话仍然有效。

---

## 勘误：本档已被 2026-11-09 `.ohc` 核心裁定取代（正文保留，不再现行）

> **★ 撤回说明（2026-11-09 晚）**：本节原指向的「载体重裁裁定」因浏览器播放核心取证错误
> **已整体撤回**（`status: superseded`），其 §3 硬约束、§8 T01–T08、§12 三项待拍板全部作废。
> 下表中唯一随之失效的是「判据改为浏览器默认支持的标准格式」一行的**推论部分** ——
> 「禁 MSE/HLS」是仓内旧实现的自述，从来不是用户裁定；**用户原话本身仍然有效**。
>
> **现行唯一裁定**：[`docs/design/decisions/ohc-core-ruling-2026-11-09.md`](../decisions/ohc-core-ruling-2026-11-09.md)
> —— 核心是剧集合并播放 / 单集播放这个实现点；去 ffmpeg 中间转码层；散列文件统一管理成单文件、
> 直接支持多集播放。**播放投递方案另见两轮实测定案**
> [`docs/design/decisions/playback-delivery-choice-2026-11-09.md`](../decisions/playback-delivery-choice-2026-11-09.md)
> —— 选 A′「`.ohc` 虚拟索引（manifest 指向已有集文件 + 偏移，零字节副本）+ 按集 Range 直投 +
> 原生 `<video src>` + `ended` 连播」，四条强制约束见该档 §4；容器字节布局与端点字段仍须依
> `docs/standards/module-spec.md` 另立规格。本档与 `docs/standards/ohc-format.md` 均为**历史证据**，
> 不得再作为「改代码前先读的规格」。

用户原话：「技术载体 有问题. 我们要的是一个前端请求->后端服务能力(单文件,正常多集显示),
单集,多集播放,每个视频完整的时间,格式. 不再有后端转码状态,ohc通过前端请求,可以直接跳转
打开到文件的对应位置来传输给前端播放. 所以前端以什么方式播放的标准格式(浏览器默认支持),
是前端->后端(解析)->文件 这部分要做的. 取消了中间ffmpeg转码的流程.」

**本档中随之失效的结论**（正文保留供追溯，不得照做）：

| 本档章节 | 旧结论 | 新裁定 |
|---|---|---|
| §1.1 / §3 / §4 | ffmpeg `-c copy -f segment` 切片 + 打包作业 | **取消中间 ffmpeg 转码流程** |
| §2–§4 / §8 | 「打包中 / 已完成」作业状态、进度、1.5s 轮询 | **不再有后端转码状态** |
| §6 / §9 | 「段」为播放单位，逐段换 `src` | **「集」为单位**，单集 / 多集播放，正常多集显示 |
| §7 字段 | `durationMs` 是**每段**时长 | **每个视频完整的时间 + 格式** |
| §1.1 | 「不是 TS / 不是 HLS / 禁 MSE」 | **「禁 MSE/HLS」系旧实现自述、非用户裁定，已撤回**；浏览器播放核心能处理 HLS/TS/fMP4（含内置 MSE 路径），取证见 `ohc-core-ruling-2026-11-09.md §3.1` |
| §11 后端 | 后端**生产**新 `.ohc` 物理文件 | 后端只**解析 + 定位 + 投递**（前端 → 后端解析 → 文件） |
| §14 第 1 项 | 「是否改成 TS/HLS 形态」待裁定 | 已裁定为「取消旧载体」；上一轮的 3 项待拍板随重裁裁定撤回，技术设计待重新裁定 |

**仍然有效的部分**：§14 中已登记的**代码事实**（字段断点、注释漂移、UI 台账未登记、
段 MIME 兜底）不因载体重裁而消失；上一轮 `§14 G1–G8` 的归属说明随该档撤回失效，
这些事实仍以 `docs/bugs/BUG-851.md` 与代码为准。
`docs/bugs/BUG-851.md` 正文一字未改，仍是原始裁定与 T1–T5 实现进度证据。

**代码状态**：截至本勘误，仓内仍是旧载体实现；上一轮 `§8` T01–T08 与 `§12` 三项待拍板
**随重裁裁定一并作废**。`.ohc` 技术设计重新裁定、并补出新规格之前，不得选边、不得动产品代码。
