---
status: draft
date: 2026-11-26
topic: delivery
module: engine+shell
decided-by: 待用户裁定（AI 评估）
decided-at: —
landed-in: 本档（需求评估，不改产品代码）
superseded-by: —
---

# OHC 支持能力评估：多视频浏览 / 插入 / 逐项信息 / 直投兼容 / 格式统一（2026-11-26）

> 用户诉求（2026-11-26 原话）：「ohc 支持需要评估了，格式，解析方式，等等。需求，要求支持多个视频浏览，支持插入增加，支持每个视频信息数据获取。能直接读取播放（视频播放兼容格式）。每个视频格式需要统一（评估中）。」
> 本文是**评估档（`draft`）**，不裁定「格式统一」的最终档位；但给出可执行的推荐路径、判据与缺口。现行实质规格仍为 `docs/standards/ohc-format.md`（schema=2 虚拟索引），本文只评估其**能力缺口**。

## 1. 功能定位与边界

五项需求逐条定义（避免「多个视频浏览」一词两义）：

| 编号 | 需求 | 本文口径 |
|---|---|---|
| R1 | 多个视频浏览 | 分两层：① 一个 `.ohc` 内多集可浏览；② 用户能看到**多个合集**列表。现有实现只满足①的极简形态，②完全缺失 |
| R2 | 插入增加 | 已存在的合集可在指定位置插入一条已有 media_item，且**合集 id 不变**；现状只能重新创建、id 变化 |
| R3 | 每个视频信息数据获取 | 每集要能取到标题、季/集、时长、尺寸、体积、codec、可播性；仓库已有权威来源，manifest 未引用 |
| R4 | 直接读取播放 | 兼容格式走 206 Range 直投、原生 `<video>`、播放关键路径 ffmpeg=0；不兼容集显式标记+降级 |
| R5 | 每个视频格式统一 | 评估对象；本文拆成「逻辑统一 / 容器统一 / 编码统一」三层，给出取舍与推荐，不把「统一」当单一含义 |

不在范围：重做播放器控件、改 OHC1 二进制容器、播放期转码、物理拼接字节（铁律已禁止）。

## 2. 入口与导航

- 现有唯一入口：转码面板源选择器 →「虚拟合集播放」按钮（`TranscodePanel.tsx:983-1001`）→ `createOhc('虚拟合集', selected.map(...))` → `VirtualOhcPlayer`。
- 缺失：没有合集列表入口，用户无法「浏览多个合集」；`.ohc` 只落在 `download_root/.ohc/*.ohc`，不进媒体库、不进任何列表端点。

## 3. 用户流程

现状：勾选条目 → 创建 schema=2 manifest → `/ohc/meta` 一次取 items[] → 播放器按 `ended`/`error` 推进，底部数字按钮选集。

目标流程（建议）：合集列表 → 选合集 → 看到**带信息的多集列表** → 点集直投播放 → 在列表内「插入」条目（选位置 + 选媒体项）→ 同一 id 立即刷新。中间失败项保留可见并给出「生成兼容副本」出口。

## 4. 动作与按钮清单

| 动作 | 现状 | 目标 |
|---|---|---|
| 选集播放 | 数字按钮（`VirtualOhcPlayer.tsx:145-167`） | 保留，补标题/信息两行 |
| 插入 | 无 | 新增「插入」入口；位置（第 N 集前/后）+ 媒体项选择；写后原地刷新 |
| 查看信息 | 只有 title 与 S/E 悬浮提示 | 每集信息槽（时长/尺寸/codec/可播性）从 R3 权威源派生 |
| 兼容副本 | 无（OHC 播放器里没有出口） | `playable=false` 的集提供显式「生成兼容副本」入口，复用既有转码预设，不自动切源 |

## 5. 展示说明

- 播放失败当前只显示「解码失败，已跳过」+ 红底数字按钮，无法区分「硬报错」与「DTS 静默丢声」。
- 需要展示的每集信息槽：`title / season / episode / duration / width×height / size / codec+audio / directPlayable`。
- `directPlayable === null`（未探测）必须显示「未探测」，不能渲染成「可播」或「不可播」（BUG-1047 同一降级契约）。

## 6. 组件排布与前端逻辑

落点：`VirtualOhcPlayer.tsx`（播放 + 集列表）、`TranscodePanel.tsx`（创建/插入入口）、`api/transcode.ts`（`OhcItem`/`OhcManifest`/端点封装）、新增合集列表组件。纪律：复用同一播放原语，不为 OHC 再造第三套 `<video>` 控制逻辑；`VirtualOhcPlayer` 与 `CollectionPlayer` 的共存边界按现行（schema=2 vs OHC1）保留。

## 7. 展示内容与字段（文档与代码的真实差异）

| 字段 | 规格 `ohc-format.md §2` | 代码 `routes.rs:10743-10772` | 结论 |
|---|---|---|---|
| `schema` | 2 | 2（`u8`） | 一致 |
| `title` | 有 | 有 | 一致 |
| `created_at` | ISO8601 字符串 | `now_unix_secs()` 的十进制秒串；meta 出口改名 `createdAt` | **漂移**：需定一处真名/真格式 |
| `source` | 有 | 无 | 漂移 |
| `items[].id/title/season/episode` | 有 | 有 | 一致 |
| `items[].file/base/total` | 有 | 有 | 一致 |
| `items[].codec` | 逐集实测、必填 | 恒 `None` | **未落实** |
| `items[].playable` | 逐集实测、必填 | 恒 `None` | **未落实** |
| `items[].seekable` | 必须实测，false 先 remux | 恒 `true` | **谎报**：非 faststart 文件也会被标可定位 |
| `items[].segments/note` | 可选 | 有（segments 恒空、note 空） | 一致 |
| `items[].itemId` | 无 | 无 | **R3 缺口**：manifest 无法反查 media_item |

补充：schema=2 与 OHC1 的 `CollectionSegment` 是两套形状，前端 `api/transcode.ts` 同时保留两套接口，不能混用。

## 8. 状态定义

建议：manifest 内 `playable` 三态——`true` / `false` / `null`（未探测），与 `ItemFormat.directPlayable` 同语义；`seekable` 必须由 `moov` 位置/实测判定，不再恒 `true`。播放期 `error` 与静默失败分别记录（后者当前无法从 `<video>` 事件捕获，见 §11 风险 3）。

## 9. 接口请求

现有：`POST /api/media/ohc`（整表创建）、`GET /ohc/meta?id=`、`GET /ohc/segment/:id/:n`（206 Range）。

建议新增：

| 端点 | 用途 | 约束 |
|---|---|---|
| `GET /api/media/ohc` | 合集列表（R1②） | 返回 id/title/集数/创建时间；不走目录裸扫则更稳 |
| `POST /api/media/ohc/:id/items` | 指定位置插入（R2） | `{itemId, at}`，原地改 manifest、**id 不变**，返回更新后的 items[] |
| `DELETE /api/media/ohc/:id/items/:n` | 删除集（配套，避免只能整表重建） | 终态操作需二次确认 |
| `GET /ohc/meta` 扩展 | 每集信息（R3） | 由 manifest 内 `itemId` + `media_item` / `format_json` 派生，不新增第二次探测 |

所有 id 必须做安全字符校验：`read_ohc_manifest()` 当前直接 `ohc_dir.join(format!("{id}.ohc"))`（`routes.rs:10903-10905`），未校验 `..`/分隔符，存在越出 `.ohc` 目录读文件的风险，新增端点前必须堵住。

## 10. 刷新频率

- `/ohc/meta`：打开合集拉一次；插入成功后**原地重取一次**（已有 SSE 不覆盖此面，勿引入第二通道）。
- 合集列表：进入页面拉一次；创建/插入/删除后失效重取，无轮询。
- 播放：无轮询、无 SSE，`ended`/`error` 驱动。

## 11. 后端逻辑 / 需求差异 / 风险

### 11.1 五项需求对照

| 需求 | 现状 | 差距 | 建议落点 |
|---|---|---|---|
| R1 多视频浏览 | 一个合集内数字按钮选集；无合集列表 | 缺跨合集浏览、缺信息化集列表 | 新增 `GET /api/media/ohc` + 列表 UI；`VirtualOhcPlayer` 集按钮升级为带信息行 |
| R2 插入增加 | 只能整表 `POST /api/media/ohc` 新建，id 变 | 无原地插入、无稳定 id | `POST /api/media/ohc/:id/items`，manifest 有序插入 |
| R3 逐项信息 | `media_item` 已有 `duration/width/height/size`（`media.rs:4068-4071`），`format_json` 已有 codec/profile/pixFmt/bitDepth/audioCodec/durationSecs/bitrate（`media.ts:536-554`），后端唯一可播判据 `derive_direct_playable()`（`media.rs:4024`） | manifest 没有 `itemId`，且创建时把 codec/playable 写 `None` | manifest 增 `itemId`；创建/插入时用 `store.get_item_format_json()` + `derive_direct_playable()` + `media_item` 元数据填槽，禁止第二套探测 |
| R4 直投兼容播放 | `/ohc/segment/:id/:n` 已按 `[base,base+total)` 206 直投，ffmpeg=0；`VirtualOhcPlayer` 已 error 跳过 | 不兼容集只标「解码失败」；无兼容副本出口；DTS 静默失败不可捕获 | 三态 `playable` + 显式兼容副本入口；运行时仍保留 error 跳过 |
| R5 格式统一 | 无统一动作；源格式原样直投 | 异 codec 切换、音轨跨内核分歧（AC3/EAC3、DTS） | 三层方案，见 §11.2 |

### 11.2 「格式统一」三层评估（≥2 选项对比）

| | L0 逻辑统一（推荐必做） | L1 容器统一（按需） | L2 编码统一（仅失败项） |
|---|---|---|---|
| 做法 | schema=2 manifest + `itemId` + 统一字段来源；字节不动 | 对不可定位/容器异常项离线 `-c copy` remux 成 mp4 + faststart（现有 `SliceParams` / `previewSliceCommand`） | 对 `playable=false` 或音轨风险项用现成「兼容」预设（libx264 + AAC + mp4 + faststart）生成新条目，manifest 指向新条目 |
| 成本 | 低：manifest 增字段 + 两个端点 | 中：离线作业，不重编码，体积近似不变 | 高：重编码耗时、磁盘增加、产生新 media_item |
| 解决什么 | R1/R2/R3 全部；不解决 codec 分歧 | 可随机定位、4x 稳定、边下边播 | 真正消除跨内核音轨/编码分歧 |
| 代价 | 兼容格式仍异构 | 不改变 codec，DTS/AC3 问题仍在 | 与「零字节复制」核心裁定冲突，只能作为**显式降级出口**，不能默认全体执行 |
| 判据 | 每集可反查 itemId 与信息；插入后 id 不变 | remux 后 `seekable=true` 且 4x ≥3.7 | 新条目 `directPlayable=true` 且两内核有声 |

**建议路线**：L0 必做；L1 只对 `seekable` 实测失败项做；L2 只对 `playable=false` / 音轨风险项由用户显式触发。理由：既有实测已证异 codec 可原生直投（切换 ≈40 ms），虚拟索引仅 +0.0093% 磁盘；一刀切 L2 会把纯字节投递变成全量重编码（实测约 14314× 代价），违背核心裁定。

### 11.3 隐藏风险

1. **文档与代码漂移**：`ohc-format.md` / `feature-ohc.md` 的 `landed-in` 仍写「未实现（规格先行）」，但 `create_ohc` / `get_ohc_meta` / `get_ohc_segment` / `VirtualOhcPlayer` 已落地；且 §2 的 `created_at`/`source`/`codec`/`playable`/`seekable` 与代码不一致。接手人按「未实现」判断会走错起点。
2. **playable 真相源冲突**：规格要求「逐集实际解出视频+音频字节」；现有 `derive_direct_playable()` 只看容器与**视频** codec（`media.rs:4025-4053`），不看音轨。AC3/EAC3 跨内核分歧、DTS 两内核静默丢声且 `ended` 照常——用现有布尔填 `playable` 会重演「静默失败」。须在为 OHC 供数时把音轨维度补齐（仍保持后端唯一真源），或明确 `playable` 仅表示视频可解、另加 `audioNote`。
3. **id 路径穿越**：`read_ohc_manifest()` 无 id 校验（§9）。
4. **schema 冻结**：新增 `itemId`/信息字段必须升版本并同步 `ohc-format.md`；不能原地改 schema=2 语义（铁律⑧）。schema=3 的**字节级布局已在 `ohc-format.md §2A` 定义**（见 `ohc-binary-layout-ruling-2026-11-26.md`），旧 schema=2 走兼容读。
5. **入口唯一性**：OHC 播放目前是 `VirtualOhcPlayer` 独立 `<video>`，与 BUG-715「播放只有一个入口」的既有纪律存在张力；新增浏览/插入时不得再开第三条播放路径。
6. **无合集清单持久化**：manifest 只在文件系统，没有 DB 记录；合集列表若靠目录扫描，标题/排序/删除都不可控。

### 11.4 落地任务表（建议，按序）

| # | 交付 | 落点 | 判据 |
|---|---|---|---|
| O01 | 修正两份规格档的 `landed-in` 与 §2 字段漂移 | `ohc-format.md` / `feature-ohc.md` | 文档头部不再称「未实现」；字段表与代码逐项一致或显式标迁移 |
| O02 | schema=3 字节布局与兼容策略 | `ohc-format.md §2A`（已落规格）；实现见二进制裁定档 B02–B05 | 旧 schema=2 可读且不写回，不得静默错读 |
| O03 | 后端供数：manifest 创建/插入时从 `media_item` + `format_json` 填信息 | `routes.rs` | 不再出现 `codec:None`/`playable:None`/`seekable:true` 无条件写死 |
| O04 | 音轨维度判据补齐（后端唯一真源） | `media.rs::derive_direct_playable` | DTS/AC3/EAC3 样本不再误标为完全可播 |
| O05 | 列表 + 插入 + 删除端点，id 校验 | `routes.rs` | 插入后 meta.id 不变；`../` 类 id 被拒 |
| O06 | 前端合集列表与带信息集列表 + 兼容副本出口 | `VirtualOhcPlayer.tsx` / `TranscodePanel.tsx` / 新列表组件 | 每集信息可见；playable=false 有出口且无自动切源 |
| O07 | 反向验收夹具 | `scripts/verify_ohc_*` | id 穿越/静默丢声/插入换 id/未探测伪装均判红 |

### 11.5 待用户拍板项（§8 三段式）

- **D4 · R1 的浏览层级**
  - 现象：现只有一个合集内的数字选集，没有跨合集浏览入口；「多个视频浏览」可指两者之一或全部。
  - 处置：按两层都做（O05 列表端点 + O06 列表 UI）；若只指合集内，则 O05 的列表端点缩为「打开指定 id」。
  - 请求：确认是否要跨合集列表。
- **D5 · 格式统一的档位**
  - 现象：源格式异构可直接播，但音轨存在跨内核分歧；全量统一成 H.264/AAC 代价高且违背零复制裁定。
  - 处置：L0 必做 + L1 按需 + L2 仅失败项显式触发（推荐）。
  - 请求：确认是否接受「不强制全体 L2」，以及 L2 是否允许产生新 media_item。

## 12. 原型与视觉稿

❌ 待补：合集列表页与「每集信息行 + 插入」交互原型；需在 D4/D5 裁定后补，避免把会被推翻的信息槽写进原型。现行播放器视觉沿用 `VirtualOhcPlayer.tsx`。

## 13. 验收判据（可反向证伪）

1. `/ohc/meta` 一次返回带 `itemId` 与信息槽的 items[]；缺 `itemId` 或字段恒 `None` ⇒ FAIL。
2. 插入一条后 `meta.id` 不变、新集出现在指定位置、信息槽有值 ⇒ 任一不满足 FAIL。
3. `GET /api/media/ohc` 能列出至少两个合集；只列一个 ⇒ FAIL。
4. DTS/AC3/EAC3 样本不标为「完全可播」；静默丢声被显式标记 ⇒ FAIL。
5. 非 faststart 文件 `seekable=true` ⇒ FAIL（4x 掉速复现）。
6. 兼容格式播放 ffmpeg 进程数 = 0；出现转码进程 ⇒ FAIL。
7. id 传 `../` 能读到 `.ohc` 目录外文件 ⇒ FAIL。
8. 旧 schema=2 manifest 升级后不静默错读 ⇒ FAIL（需明确迁移或拒绝）。

## 14. 已知缺口与冲突

- 两份现行规格档头部称「未实现」，与落地代码冲突（O01）。
- `ohc-format.md §2` 的 schema=2 JSON 字段与 `routes.rs` 不一致；schema=3 写入格式已在 §2A 逐字节定义，待 B02–B06 实现（O01/O02）。
- 规格 §4.7 的「逐集实际探测」与 BUG-1047 收敛后的「后端 `derive_direct_playable` 唯一真源」尚未在 OHC 链路上合并；且后者无音轨判据（O04）。
- OHC1（`CollectionSegment` / `get_collection_segment`）与 schema=2 共存，前端接口形状不同，禁止混用。
- `docs/bugs/` 不建镜像档；如需跟踪按 git-bug 编号。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M6–M9 的结论 / 落点 / 触发时机逐条留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M6` | R1 拆成「合集内浏览」与「跨合集浏览」两层，当前只满足前者极简形态 | 本文 §1 / §11.1 | 用户 2026-11-26「支持多个视频浏览」 |
| `M7` | 「格式统一」拆成 L0 逻辑 / L1 容器 / L2 编码三层，推荐 L0 必做 + L1 按需 + L2 仅失败项 | 本文 §11.2 / D5 | 用户 2026-11-26「每个视频格式需要统一（评估中）」 |
| `M8` | 发现规格与代码漂移；`landed-in: 未实现` 已不成立 | 本文 §7 / §11.3 | 实读 `routes.rs:10777/10858/10873` 与 `VirtualOhcPlayer.tsx` 后 |
| `M9` | 现有 `derive_direct_playable` 无音轨判据，不足以单独充当 OHC 的 `playable` 真源 | 本文 §11.3 风险 2 / O04 | 对照 `media.rs:4025-4053` 与规格 §4.7 实测结论后 |
