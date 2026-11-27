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
> 本文是**评估档（`draft`）**，给出可执行的推荐路径、判据与缺口。M12/M13 已纠正实质规格：写入格式为 `docs/standards/ohc-format.md §2–§4` 的 **schema=3 自包含多视频容器**；schema=2 虚拟索引仅兼容读。`.ohc=mp4=av1` 是「可直接播放」的举例，底层仍为 H.264/H.265/AV1，不强制编码统一。本文需求拆解据此重算，不再以「零复制索引」为前提。

## 1. 功能定位与边界

五项需求逐条定义（避免「多个视频浏览」一词两义）：

| 编号 | 需求 | 本文口径 |
|---|---|---|
| R1 | 多个视频浏览 | 分两层：① 一个 `.ohc` 内多集可浏览；② 用户能看到**多个合集**列表。现有 schema=2 只满足①的极简形态，②完全缺失；schema=3 自建索引后仍缺失② |
| R2 | 插入增加 | 已存在合集可在指定位置插入一集且**合集 id 不变**；2026-11-26 用户裁定后，实施口径改为 `decisions/ohc-fast-insert-evaluation-2026-11-26.md §5` 的「预留槽 + 尾部追加 + 逻辑/物理解耦」，**不再要求全部旧 `base` 重排**；「指定位置 + id 不变」仍成立，替换/重编码同批纳入 |
| R3 | 每个视频信息数据获取 | **技术信息**（季/集/分段、容器格式、底层音视频编码与 profile/采样/码率、时长、尺寸、体积、可播性）从 `.ohc` 记录取；**标题/来源/备注**属资料库层，用季/集/分段回查，不进文件 |
| R4 | 直接读取播放 | `.ohc` 自含视频字节，按 `[base,base+total)` 206 Range 直投、原生 `<video>`、ffmpeg=0；不兼容集显式标记+降级 |
| R5 | 每个视频格式统一 | `.ohc` 本身是容器层统一（必做）；用户已澄清不强制 AV1，底层 H.264/H.265/AV1 原样保留，只有失败项走 L2 显式降级 |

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

| 字段 | 规格 `ohc-format.md §4.5`（schema=2 兼容读） | 代码 `routes.rs:10743-10772` | 结论 |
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
| `items[].itemId` | M12 后不进文件 | 无 | 技术信息从记录读；标题/来源用 `season/episode_no/episode_part` 回查资料库，不再要求文件内存 `itemId` |

补充：schema=2 与 OHC1 的 `CollectionSegment` 是两套形状，前端 `api/transcode.ts` 同时保留两套接口，不能混用。

## 8. 状态定义

按 schema 分流（M12/M13）：schema=2 兼容读的 JSON `playable` 沿用 `true` / `false` / `null`（未探测）三态，与 `ItemFormat.directPlayable` 同语义；schema=3 写记录的 `playable` 是 `u8` 三态 `0` 未探测 / `1` 可播 / `2` 不可播，不能写成 JSON 布尔，且必须并看 `audio_risk`（`0` 未探测 / `1` 安全 / `2` 跨内核分歧 / `3` 静默失败）——现有 `derive_direct_playable` 只看视频编码，不足以单独填 `playable=1`。`seekable` 必须由 `moov` 位置/实测判定，未探测写 `0`，不再恒 `true`。播放期 `error` 与静默失败分别记录（后者当前无法从 `<video>` 事件捕获，见 §11 风险 3）。

## 9. 接口请求

现有：`POST /api/media/ohc`（整表创建）、`GET /ohc/meta?id=`、`GET /ohc/segment/:id/:n`（206 Range）。

建议新增：

| 端点 | 用途 | 约束 |
|---|---|---|
| `GET /api/media/ohc` | 合集列表（R1②） | 从资料库返回 id/title/集数/创建时间；`.ohc` 本身不存这些信息 |
| `POST /api/media/ohc/:id/items` | 指定位置插入（R2） | 提供新集视频字节与 `at`，按快捷插入评估档 §5 追加 payload + 改记录、**id 不变**；旧 schema=2 必须显式确认升级 |
| `PUT /api/media/ohc/:id/items/:n` | 重编码替换（用户 2026-11-26 裁定） | 先写新 payload 再改记录，`episode_index` 不变；失败不破坏原集 |
| `DELETE /api/media/ohc/:id/items/:n` | 删除集（配套，避免只能整表重建） | 置空记录 + 旧 payload 留空洞；终态操作需二次确认 |
| `GET /ohc/meta` 扩展 | 每集技术信息（R3） | 只返回记录内技术字段；标题/来源由 UI 用季/集/分段回查资料库，不新增第二次媒体探测 |

所有 id 必须做安全字符校验：`read_ohc_manifest()` 当前直接 `ohc_dir.join(format!("{id}.ohc"))`（`routes.rs:10903-10905`），未校验 `..`/分隔符，存在越出 `.ohc` 目录读文件的风险，新增端点前必须堵住。

## 10. 刷新频率

- `/ohc/meta`：打开合集拉一次；插入成功后**原地重取一次**（已有 SSE 不覆盖此面，勿引入第二通道）。
- 合集列表：进入页面拉一次；创建/插入/删除后失效重取，无轮询。
- 播放：无轮询、无 SSE，`ended`/`error` 驱动。

## 11. 后端逻辑 / 需求差异 / 风险

### 11.1 五项需求对照

| 需求 | 现状 | 差距 | 建议落点 |
|---|---|---|---|
| R1 多视频浏览 | 一个合集内数字按钮选集；无合集列表 | 缺跨合集浏览、缺信息化集列表 | 新增 `GET /api/media/ohc` + 列表 UI；`VirtualOhcPlayer` 集按钮升级为带技术信息行 |
| R2 插入增加 | 只能整表 `POST /api/media/ohc` 新建，id 变 | 无原地插入、无稳定 id | `POST /api/media/ohc/:id/items`，传入视频字节与位置，按快捷插入评估档 §5 不搬旧 payload |
| R3 逐项信息 | `media_item` 与 `format_json` 已有权威技术信息；schema=3 记录直接写这些槽 | 旧 schema=2 创建时 codec/playable 写死 `None`；标题/来源不应进文件 | 创建/插入时用 `format_json` + `derive_direct_playable()` 填技术字段；标题/来源用季/集/分段回查资料库 |
| R4 直投兼容播放 | `/ohc/segment/:id/:n` 已能按 `[base,base+total)` 206 直投；`VirtualOhcPlayer` 已 error 跳过 | schema=3 后目标恒为 `.ohc` 自身；不兼容集只标「解码失败」；DTS 静默失败不可捕获 | 三态 `playable` + `audio_risk` + 显式兼容副本入口；运行时保留 error 跳过 |
| R5 格式统一 | schema=3 已是容器层统一；编码仍随源 | 异 codec 切换、音轨跨内核分歧（AC3/EAC3、DTS） | 三层方案重算，见 §11.2 |

### 11.2 「格式统一」三层评估（≥2 选项对比）

| | L0 逻辑统一（已由 M12/M13 定为必做） | L1 写入前容器准备（按需） | L2 编码统一（仅失败项，不默认） |
|---|---|---|---|
| 做法 | schema=3 自包含容器 + 80 B 定长记录 + 统一技术字段来源 | 写入前对不可定位项离线 `-c copy` remux 成 mp4 + faststart，再把字节写进 payload | 对 `playable=false` 或音轨风险项用「兼容」预设（libx264 + AAC + mp4 + faststart）生成新字节再写入 |
| 成本 | 中：要复制视频字节、实现解析器/写入器 | 中：离线作业，不重编码，体积近似不变 | 高：重编码耗时、CPU、产生新副本 |
| 解决什么 | R1/R2/R3/R4；统一「一个文件统管多集」 | 可随机定位、4x 稳定、边下边播 | 真正消除跨内核音轨/编码分歧；若要 `.ohc = AV1` 属此档 |
| 代价 | 相对源视频约 +100% 空间；不再零复制 | 不改变 codec，DTS/AC3 问题仍在 | 与「播放关键路径零 ffmpeg」不冲突（离线做），但代价高且不可逆 |
| 判据 | 删源后仍可播；文件内无标题/来源/路径；插入后 id 不变 | remux 后 `seekable=true` 且 4x ≥3.7 | 新字节 `directPlayable=true` 且两内核有声 |

**建议路线**：L0 必做（M12/M13 已是写入格式）；L1 只对 `seekable` 实测失败项做；L2 不默认执行。M13 已澄清 `.ohc=mp4=av1` 只是「可直接播放」的举例，底层编码保持 H.264/H.265/AV1 原样，不强转 AV1；D6 因此关闭，仅保留 L2 作为失败项降级出口。

### 11.3 隐藏风险

1. **文档与代码漂移**：schema=2 的 `create_ohc` / `get_ohc_meta` / `get_ohc_segment` / `VirtualOhcPlayer` 已落地，但 schema=3 自包含写入器未实现；旧 §2 的 `created_at`/`source`/`codec`/`playable`/`seekable` 与代码不一致，且 M12 后这些业务元数据字段根本不该进新文件。接手人按旧「虚拟索引」判断会走错起点。
2. **playable 真相源冲突**：规格要求「逐集实际解出视频+音频字节」；现有 `derive_direct_playable()` 只看容器与**视频** codec（`media.rs:4025-4053`），不看音轨。AC3/EAC3 跨内核分歧、DTS 两内核静默丢声且 `ended` 照常——用现有布尔填 `playable` 会重演「静默失败」。须在为 OHC 供数时把音轨维度补齐（仍保持后端唯一真源），或明确 `playable` 仅表示视频可解、另加 `audioNote`。
3. **id 路径穿越**：`read_ohc_manifest()` 无 id 校验（§9）。
4. **schema 冻结**：schema=2 语义不得原地改；schema=3 尚未落地，M12/M13 已直接修正 §2–§4（80 B 记录、自包含 payload、音视频格式字段、无元数据字段），发布后再改需升 schema=4。旧 schema=2 只读兼容。
5. **入口唯一性**：OHC 播放目前是 `VirtualOhcPlayer` 独立 `<video>`，与 BUG-715「播放只有一个入口」的既有纪律存在张力；新增浏览/插入时不得再开第三条播放路径。
6. **无合集清单持久化**：manifest 只在文件系统，没有 DB 记录；合集列表若靠目录扫描，标题/排序/删除都不可控。

### 11.4 落地任务表（建议，按序）

| # | 交付 | 落点 | 判据 |
|---|---|---|---|
| O01 | 修正规格档 `landed-in` 与 M12/M13 字段口径 | `ohc-format.md` / `feature-ohc.md` | 头部区分 schema=2 已落地 / schema=3 规格已改未实现；音视频格式字段与 payload 语义明确 |
| O02 | schema=3 自包含容器解析/写入 | `ohc-format.md §2–§4`；实现见二进制裁定档 B02–B09 | 旧 schema=2 可读不写回；新文件视频字节必在 `.ohc` 内 |
| O03 | 创建/插入时用技术信息填记录 | `routes.rs` + `media.rs::format_json` | 不再出现 `codec:None`/`playable:None`/`seekable:true` 无条件写死 |
| O04 | 音轨维度判据补齐（后端唯一真源） | `media.rs::derive_direct_playable` | DTS/AC3/EAC3 样本不再误标为完全可播 |
| O05 | 列表 + 插入 + 删除端点，id 校验与显式升级 | `routes.rs` | 插入后合集 id 不变；`../` 类 id 被拒；旧文件不静默升级 |
| O06 | 前端合集列表 + 资料库回查标题/来源 + 兼容副本出口 | `VirtualOhcPlayer.tsx` / `TranscodePanel.tsx` / 新列表组件 | 每集技术信息可见；标题/来源来自资料库；playable=false 有出口 |
| O07 | 反向验收夹具 | `scripts/verify_ohc_*` | id 穿越/静默丢声/插入换 id/外部路径残留/未探测伪装均判红 |

### 11.5 待用户拍板项（§8 三段式）

- **D4 · R1 的浏览层级**
  - 现象：现只有一个合集内的数字选集，没有跨合集浏览入口；「多个视频浏览」可指两者之一或全部。
  - 处置：按两层都做（O05 列表端点 + O06 列表 UI）；若只指合集内，则 O05 的列表端点缩为「打开指定 id」。
  - 请求：确认是否要跨合集列表。
- **D5 · 格式统一的档位（M13 已澄清）**
  - 现象：M12 已定 `.ohc` 为容器层统一（L0 必做）；源编码仍异构，音轨有跨内核分歧。
  - 结论：L0 必做（自包含容器）；L1 仅对 `seekable` 失败项做离线 `-c copy`；L2 仅失败项显式触发。
  - 落点：`ohc-format.md §4.2/§2.4`、本文 §11.2。
- **D6 · AV1 的含义（已关闭）**
  - 现象：用户写「.ohc=mp4=av1=一个多视频统合格式」，曾出现「是否强制 AV1」的歧义。
  - 结论：M13 明确这是「可直接播放」的举例，不是强制编码目标；底层 H.264/H.265/AV1 原样进 payload，`.ohc` 不发明编码、不默认重编码。
  - 落点：`ohc-format.md §1/§4.2`、本文 §11.2；L2 只保留为失败项降级出口。

## 12. 原型与视觉稿

❌ 待补：合集列表页与「每集技术信息行 + 插入」交互原型；D5/D6 已澄清，剩余 D4（是否跨合集列表）确认后即可补。现行播放器视觉沿用 `VirtualOhcPlayer.tsx`。

## 13. 验收判据（可反向证伪）

1. `/ohc/meta` 一次返回带技术信息槽的 items[]；字段恒 `None` 或返回 title/source ⇒ FAIL。
2. 插入一条后合集 id 不变、新集出现在指定位置、旧集 `base`/`payload_hash` 不变且信息槽有值 ⇒ 任一不满足 FAIL（口径见快捷插入评估档 §8 A1–A5）。
3. `GET /api/media/ohc` 能列出至少两个合集；只列一个 ⇒ FAIL。
4. DTS/AC3/EAC3 样本不标为「完全可播」；静默丢声被显式标记 ⇒ FAIL。
5. 非 faststart 文件 `seekable=true` ⇒ FAIL（4x 掉速复现）。
6. 兼容格式播放 ffmpeg 进程数 = 0；出现转码进程 ⇒ FAIL。
7. id 传 `../` 能读到 `.ohc` 目录外文件 ⇒ FAIL。
8. 旧 schema=2 文件未确认就被升级写回 ⇒ FAIL（需明确迁移或拒绝）。
9. 删除所有原始媒体后 schema=3 仍可播完 ⇒ FAIL 若仍依赖外部文件。

## 14. 已知缺口与冲突

- schema=2 链路已落地，schema=3 自包含写入器未实现；两份规格档头部口径已改为区分二者（O01）。
- `ohc-format.md §4.5` 记的是旧 schema=2 JSON 字段的兼容读差异，与 M12 后的 schema=3 写入格式不同；后者已在 §2–§4 逐字节定义，待 B02–B09 实现（O01/O02）。
- M11 的 `storage_mode` 外部默认模式已撤回；M12 定 `.ohc` 自含 payload，`base/total` 恒为容器内坐标，标题/来源/路径不进文件。
- M13 补齐字段口径：80 B 记录含 `container_format` 与视频/音频编码维度；payload 是完整可播媒体容器字节，不是裸编码流，不强制 AV1。
- 规格 §4.7 的「逐集实际探测」与 BUG-1047 收敛后的「后端 `derive_direct_playable` 唯一真源」尚未在 OHC 链路上合并；且后者无音轨判据（O04）。
- OHC1（`CollectionSegment` / `get_collection_segment`）与 schema=2 共存，前端接口形状不同，禁止混用。
- `docs/bugs/` 不建镜像档；如需跟踪按 git-bug 编号。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M6–M13 的结论 / 落点 / 触发时机逐条留痕；M12 推翻 M11 的外部默认模式，M13 关闭 D6 的 AV1 歧义。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M6` | R1 拆成「合集内浏览」与「跨合集浏览」两层，当前只满足前者极简形态 | 本文 §1 / §11.1 | 用户 2026-11-26「支持多个视频浏览」 |
| `M7` | 「格式统一」拆成 L0 逻辑 / L1 容器准备 / L2 编码三层，推荐 L0 必做 + L1 按需 + L2 不默认 | 本文 §11.2 / D5/D6 | 用户 2026-11-26「每个视频格式需要统一（评估中）」 |
| `M8` | 发现规格与代码漂移；schema=2 已落地、schema=3 未实现 | 本文 §7 / §11.3 | 实读 `routes.rs:10777/10858/10873` 与 `VirtualOhcPlayer.tsx` 后 |
| `M9` | 现有 `derive_direct_playable` 无音轨判据，不足以单独充当 OHC 的 `playable` 真源 | 本文 §11.3 风险 2 / O04 | 对照 `media.rs:4025-4053` 与规格 §4.7 实测结论后 |
| `M11` | `base/total` 显式回答视频位置与大小；当时提出的 `storage_mode=0` 外部默认模式已被 M12 撤回 | `ohc-format.md §4.2/§2.4`、本文 §14 | 用户 2026-11-26「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小」 |
| `M12` | `.ohc` = 自包含多视频容器；存 payload/多集/技术基础信息，不存标题/来源等视频数据外信息；外部零复制默认撤回 | `ohc-format.md §1/§2–§4/§3/§4`、本文 §11.2 | 用户 2026-11-26「.ohc 单个文件负责保存视频……设计全错」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例；底层 H.264/H.265/AV1 原样保留；80 B 记录补齐容器/编码/采样/码率字段，payload = 完整可播媒体容器字节 | `ohc-format.md §1/§2.1/§4.2/§2.4/§3/§4.1`、本文 §11.2 / D5/D6 | 用户 2026-11-26「这是我举的一个例子，意思是视频可以直接播放，底层还是 h264,h265,av1 这些……音视频格式存哪里，内容存哪里，多个视频等等」 |
