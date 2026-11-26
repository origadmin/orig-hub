---
status: draft
author: AI（架构整理）
date: 2026-11-26
topic: delivery
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
scope: OHC 播放格式模块的开发现状、四类状态、优化重构方向与后续优先级；不改既有裁定与字节规格
---

# OHC 播放格式 · 开发现状与路线图（2026-11-26）

> **本文定位**：这是「现状 + 路线图 + 优先级」的**内部维护档（draft）**，不是新的功能规格，也不是新的技术裁定。
> 项目真源分工不变：字节/字段契约唯一真源 = `docs/standards/ohc-format.md`（含 §2A 的 schema=3 逐字节表）；
> 端到端检索主线 = `docs/design/specs/feature-ohc.md`；技术裁定 = `decisions/ohc-core-ruling-2026-11-09.md`、
> `decisions/playback-delivery-choice-2026-11-09.md`、`decisions/ohc-binary-layout-ruling-2026-11-26.md`；
> 新需求评估与任务表 = `decisions/ohc-capability-evaluation-2026-11-26.md`。本文只做汇编、状态跟踪与排期，**不复制字节表**。
>
> **本文与 `feature-ohc.md` 的分工**：后者按 14 章回答「这个功能怎么跑、字段去哪查」；本文回答「做到哪了、下一步先做什么、优先级为什么」。
> 两处冲突时以真源档为准，并在本文 §8 记录缺口，不改真源档正文。

---

## 0. 一屏速查（我要查 X → 去哪）

| 我要… | 去哪 |
|---|---|
| 看 schema=3 第 N 字节是什么 | `docs/standards/ohc-format.md §2A`（唯一字节真源） |
| 看旧 schema=2 JSON 字段与 `/ohc/meta` 契约 | `docs/standards/ohc-format.md §2` / `feature-ohc.md §7/§9` |
| 看核心诉求与已撤回结论 | `decisions/ohc-core-ruling-2026-11-09.md §1/§2` |
| 看为何选「虚拟索引 + Range 直投 + 原生 video」 | `decisions/playback-delivery-choice-2026-11-09.md §2/§4/§7` |
| 看多视频浏览/插入/逐项信息五项需求拆解 | `decisions/ohc-capability-evaluation-2026-11-26.md §1/§11` |
| 看 B01–B09 字节级落地任务 | `decisions/ohc-binary-layout-ruling-2026-11-26.md §5` |
| 看本文覆盖的开发状态与排期 | 下文 §2 / §6 |

---

## 1. 模块边界与维护约定

### 1.1 本文覆盖 / 不覆盖

- **覆盖**：`.ohc` 写入与读取、合集内多集播放、逐集技术信息、合集列表/插入/删除、schema 演进、OHC 播放入口与既有播放纪律的关系；以及这些事项的状态、优先级、缺口。
- **不覆盖**：`.ohc` 字节表本身（→ `ohc-format.md §2A`）、OHC1（`CollectionSegment` 旧容器）的格式维护、通用播放内核（→ `feature-playback.md`）、转码预设与资源预算（→ `feature-transcode-budget.md`）、插件生命周期（→ 插件模块文档）。
- **与另两模块的交界**：① stream-ingest 插件复用 `/api/media/ohc`、`/ohc/meta`、`/ohc/segment` 提供在线流合集（见插件模块文档 §7）；② 创建入口在转码面板 `TranscodePanel.tsx`，但下载域的执行引擎与 OHC 写入是两条链路，不因「都在下载/转码面板」而合并。

### 1.2 状态口径（本文四类状态 ≠ 文档 front-matter 的 status）

本文的「当前实现状态」描述的是**代码与交付物**，文档的 `draft/decided/implemented` 描述的是**文档状态**，两者不可互换：一份 `draft` 评估档里可以列出已完成的代码项；一份 `decided` 规格档里的条目可以仍是计划中。

| 分类 | 判据 | 写法 |
|---|---|---|
| **已完成** | 有可指认的产品代码或已落地的规格文件，且有判据可复核 | 必须写 `文件:行号/符号` 或真源章节 |
| **待评估优化** | 已实现但口径漂移、字段不实、体验/性能有改进空间，尚未裁定动工 | 标明评估档与问题编号 |
| **待重构** | 结构/契约层面需改造，通常牵涉 schema 演进或跨模块边界 | 标明目标真源章节与任务编号 |
| **计划未实现** | 已写进任务表但代码零实现 | 标明任务编号与前置依赖 |

### 1.3 维护约定（便于后续更新）

1. **状态只改两处**：条目状态改 §2 对应行；进度/结论变化追加 §8 变更记录（日期 + 变更 + 证据）。不要在正文别处另写一份状态。
2. **任务编号不重排**：`O01–O07`（能力评估档）、`B01–B09`（字节裁定档）是稳定 id；新增事项用 `OHC-N`，不复用已消项编号。
3. **汇编不复制**：`ohc-format.md` 的字节表、`feature-ohc.md` 的字段表只在本文链接，不在本文维护第二份。
4. **裁定先于本文**：M12/M13 等节点若再被推翻，先更新对应裁定档与真源规格，再同步本文 §2/§5/§6 与台账；不允许仅改本文造成「文档之间互斥」。
5. **证据锚点带日期**：代码行号写「截至 2026-11-26 实测」；行号漂移时先复核再改，不用旧行号当新证据。

---

## 2. 当前实现状态（四类）

### 2.1 已完成（代码或规格已落地）

| # | 项 | 证据（截至 2026-11-26） | 判据 |
|---|---|---|---|
| D-01 | schema=2 虚拟索引写入 | `download-engine/crates/orig-media/src/routes.rs::create_ohc`（约 10777，写 `schema=2` + JSON 序列化，落 `download_root()/.ohc`） | 创建后 `.ohc` 首字节为 `{`；字段口径见 `ohc-format.md §2` |
| D-02 | `/ohc/meta` 读取 | `routes.rs::get_ohc_meta`（约 10858）；`read_ohc_manifest`（约 10903，`schema != 2 → 422`） | meta 输出 JSON items[] |
| D-03 | 按集 206 Range 直投 | `routes.rs::get_ohc_segment`（约 10873）→ `cache::resolve_item_path` → `serve_local_subrange`（实测约 12417）；前端 `VirtualOhcPlayer.tsx:111-113` 原生 `<video src>` | 206 + ffmpeg=0；不在播放路径转码 |
| D-04 | 合集内播放推进 | `VirtualOhcPlayer.tsx`:`ended` 连播约 120-124、`error` 标记并跳过约 133-138、数字选集约 145-167 | 坏集跳过不阻断后续集 |
| D-05 | 创建入口 | `tauri-shell/src/api/transcode.ts::createOhc`（约 308）、`domains/plugins/TranscodePanel.tsx`「虚拟合集播放」约 992/1000/1015 | 勾选源项后能创建并打开播放器 |
| D-06 | 后端可播性真源收敛 | `orig-media/src/media.rs::derive_direct_playable`（约 4024，BUG-1047 A）；前端 `api/media.ts::isBrowserNativePlayable`（约 609）只读 `directPlayable` | 不再以 `canPlayType`/扩展名作准入 |
| D-07 | schema=3 字节规格落文档 | `docs/standards/ohc-format.md §2A`（B01 已落）；`ohc-binary-layout-ruling-2026-11-26.md §4/§5` | 头 64 B / 每集 80 B / payload / 校验可逐字节查 |
| D-08 | 兼容格式播放侧整改 | 原生倍速、去 stream-first（BUG-1044 A），见 `feature-ohc.md §5` 与 `feature-playback.md §6` | 播放路径无 live 转码进程 |

### 2.2 待评估优化（已实现但需校准）

| # | 项 | 问题与证据 | 关联任务 |
|---|---|---|---|
| E-01 | 头部口径与字段漂移 | `feature-ohc.md` 的 `landed-in` 与 `ohc-format.md §2` 未区分「schema=2 已实现 / schema=3 仅规格」；`created_at` 规格为 ISO8601、代码为十进制秒串且 meta 出口叫 `createdAt`；`source` 缺失（`capability §7` 行 61-77） | O01 |
| E-02 | 逐集技术字段不实 | `create_ohc` 恒写 `codec:None` / `playable:None` / `seekable:true`（`routes.rs` 约 10833-10835），非 faststart 文件也被标可定位 | O03；B06 |
| E-03 | 可播判据缺音轨维度 | `derive_direct_playable`（`media.rs` 约 4025-4053）只看容器与视频 codec；AC3/EAC3 跨内核分歧、DTS 静音且不触发 `error` | O04；`capability §11.3` 风险 2 |
| E-04 | 「多个视频浏览」层级 | 现只有合集内数字选集，无跨合集列表；是否必须做列表端点需拍板 | D4（`capability §11.5`）；O05/O06 |
| E-05 | 三形态共存口径 | schema=2 虚拟索引、OHC1 `CollectionSegment`、schema=3 自包含共存；前端 `api/transcode.ts` 同时保留两套接口，易混用 | `capability §14`；`feature-ohc.md §14` |
| E-06 | 未探测态表达 | `playable === null` 必须显示「未探测」，不得渲染成可播/不可播；现播放器只有成功/跳过二元反馈 | `capability §5`；BUG-1047 同类降级契约 |

### 2.3 待重构（结构/契约改造）

| # | 项 | 改造范围与证据 | 关联任务 |
|---|---|---|---|
| R-01 | schema=3 自包含容器解析/写入 | 代码全仓未搜到 magic / `parse_ohc_bytes` / `payload_hash` 实现；需独立 `orig-media/ohc.rs` 纯函数解析器 + 原子写入器 | O02；B02/B03/B07 |
| R-02 | 旧 schema=2 兼容读 | 识别首字节 `{` 走旧解析，**只读不写回、不静默升级**；现 `read_ohc_manifest` 只认 schema=2 JSON | B05；B09 |
| R-03 | 列表/插入/删除端点与 id 校验 | `read_ohc_manifest()` 直接 `ohc_dir.join(format!("{id}.ohc"))`（约 10903-10905），未校验 `..`/分隔符；插入须整文件原子重写且合集 id 不变、全部 `base` 重排 | O05；B04；`capability §9` |
| R-04 | 播放入口唯一性张力 | `VirtualOhcPlayer` 自成一套 `<video>`，与 BUG-715「播放只有一个入口」纪律有张力；扩展浏览/插入时**不得再开第三条播放路径** | `capability §11.3` 风险 5 |
| R-05 | 业务元数据出文件 | schema=3 文件不存 title/source/created_at/note/file_path；UI 改用季/集/分段回查资料库 | B08；O06 |
| R-06 | OHC1 旧作业态退役 | 旧「播放 .ohc」作业按钮仍在 `TranscodePanel.tsx` 约 1117；与 schema=2/3 入口并存，需明确退役窗口 | `feature-ohc.md §14` |

### 2.4 计划中未实现（已有任务表、代码零实现）

| # | 项 | 任务编号与前置 |
|---|---|---|
| N-01 | schema=3 写入器/解析器与 11 类失败码夹具 | B02/B03/B07 → 依赖 `ohc-format.md §2A`（已具备） |
| N-02 | 列表 + 插入 + 删除端点，id 安全校验、显式升级 | B04/B05/B09 + O05；D4 裁定影响列表范围 |
| N-03 | 逐项技术信息入记录（container_format / 音视频编码 / 码率 / playable / audio_risk） | B06 + O03/O04 |
| N-04 | 合集列表 UI + 资料库回查 + 每集信息行 + 兼容副本出口 | O06；`capability §12` 原型待补 |
| N-05 | 反向验收夹具 `scripts/verify_ohc_*` | O07；覆盖 id 穿越、静默丢声、插入换 id、外部路径残留、未探测伪装 |
| N-06 | L1 离线 remux（仅 `seekable` 失败项）/ L2 兼容副本（仅 `playable=false` 失败项） | `capability §11.2`；默认不执行 |

---

## 3. 现状说明与存在的问题

### 3.1 实际链路（截至 2026-11-26）

1. **创建**：转码面板勾选源项 → `createOhc('虚拟合集', items)` → `POST /api/media/ohc` → `create_ohc` 写 schema=2 JSON manifest 到 `download_root()/.ohc/<id>.ohc`；记录里 `file/base/total` 指向**外部**媒体文件。
2. **读取**：`/ohc/meta?id=` → `read_ohc_manifest` → JSON items[] 给前端。
3. **播放**：`VirtualOhcPlayer` 按集用 `/ohc/segment/:id/:n` 取 206 字节流 → 原生 `<video src>`；`ended` 进下一集，`error` 标红跳过。
4. **边界**：schema=3 尚未进入这条链路。规格 §2A 已改，代码仍按旧规格运行——这是当前最大的状态错位。

### 3.2 问题清单（按严重度）

| 级别 | 问题 | 证据 / 后果 |
|---|---|---|
| P0-1 | **规格与实现错位**：写入规格已是 schema=3 自包含，代码仍写 schema=2 虚拟索引 | `ohc-format.md §2A` vs `routes.rs::create_ohc`；接手人按旧「零复制」前提施工会走错起点（`capability §11.3` 风险 1） |
| P0-2 | **id 路径穿越**：`read_ohc_manifest()` 无安全字符校验 | `routes.rs` 约 10903-10905；新增列表/插入端点前必须堵住 |
| P0-3 | **可播/可定位谎报**：`codec/playable` 恒 `None`、`seekable` 恒 `true`，音轨风险未判 | `routes.rs` 约 10833-10835、`media.rs` 约 4025-4053；DTS 静音不触发 error，用户遇到「显示可播但无声」 |
| P1-1 | 无合集清单与列表端点，无跨合集浏览 | 只有目录里的 `.ohc` 文件；标题/排序/删除不可控（`capability §11.3` 风险 6） |
| P1-2 | 无插入/删除，只能整表重建且 id 变化 | R2 需求不满足 |
| P1-3 | 播放入口唯一性张力 | `VirtualOhcPlayer` 独立 `<video>`；不得再开第三条路径 |
| P2-1 | 三形态（OHC1 / schema=2 / schema=3）与两份接口形状并存，文档口径不一 | `feature-ohc.md §14`、`capability §7/§14` |
| P2-2 | 无原型：合集列表页、每集信息行 + 插入交互 | `capability §12` ❌ 待补 |

---

## 4. 优化与重构的目标和方向

### 4.1 目标（可度量）

| 目标 | 判据（反向证伪） |
|---|---|
| `.ohc` 自包含：删掉所有原始媒体仍能播完 | 删除源后播不完 ⇒ FAIL（`binary §7.10`） |
| 技术信息入文件、业务元数据回查 | 文件字节中出现 title/source/created_at/note/file_path，或 `/ohc/meta` 返回这些字段 ⇒ FAIL（§7.10） |
| 播放关键路径 ffmpeg=0 | 出现转码进程 ⇒ FAIL（`capability §13.6`） |
| 音轨风险显式化 | DTS/AC3/EAC3 样本标「完全可播」或静默丢声未标记 ⇒ FAIL（§13.4） |
| 插入保持 id 稳定 | 插入后 id 变化或 `base` 未全部重排 ⇒ FAIL（§13.2） |
| 旧文件只读兼容 | schema=2 未确认即被升级写回 ⇒ FAIL（§13.8） |

### 4.2 方向与红线

- **三层格式统一（M7）**：L0 逻辑统一（schema=3 自包含容器）必做；L1 仅对 `seekable` 实测失败项做离线 `-c copy` remux；L2 仅对 `playable=false`/音轨风险项显式生成兼容副本，不默认重编码。
- **容器统一 ≠ 编码统一（M13）**：`.ohc=mp4=av1` 是「可直接播放」的举例，底层 H.264/H.265/AV1 原样保留；不强制 AV1（D6 已关闭）。
- **schema 冻结纪律**：schema=3 发布前修订 §2A 不另升版本；发布后改任何字节语义必须升 schema=4，禁止原地改含义。
- **长度/校验优先**：坏文件一次解析失败即 422，不在播放路径引入解析重试循环；头部与逐集 checksum、payload hash 必须在解析前判损坏。
- **不复制业务元数据回文件**：标题/来源/备注属资料库层；`/ohc/meta` 只输出技术基础信息。
- **不新建第三条播放路径**：播放原语继续复用原生 `<video>` + Range + `ended` 链路。

---

## 5. 尚未实现部分的设计思路与预期方案

### 5.1 方案总览

| 需求 | 预期方案 | 真源 / 任务 |
|---|---|---|
| R1 多视频浏览 | 两层：合集内信息化选集（`VirtualOhcPlayer` 升级）；跨合集 `GET /api/media/ohc` + 列表 UI（**D4 待确认范围**） | `capability §1/§11.1`；O05/O06 |
| R2 插入增加 | `POST /api/media/ohc/:id/items`，传视频字节与位置 `at`；整文件 tmp→fsync→rename 原子重写，id 不变，全部记录与 payload 重排、校验重算 | binary §4.6 / B04 |
| R3 逐项信息 | 80 B 定长记录写季/集/分段、`container_format`、视频/音频编码与 profile/采样/码率、时长、尺寸、体积、`playable`/`audio_risk`；标题/来源用季/集/分段回查资料库 | `ohc-format.md §2A.3`；B06/B08 |
| R4 直投兼容播放 | schema=3 后 `/ohc/segment` 目标恒为 `.ohc` 自身，`[base, base+total)` 206 直投；不兼容集显式标记 + 兼容副本出口 | binary §4.2/§4.5；B03/B07 |
| R5 格式统一 | 见 §4.2 三层；默认原样复制可播容器字节 | `capability §11.2` |

字节布局、枚举编号、失败码、示例十六进制**只在 `ohc-format.md §2A` 维护**，本文不复述。

### 5.2 关键设计点

1. **解析器纯函数化**：`parse_ohc_bytes(&[u8])` 独立在 `orig-media` 的新模块，11 类失败码逐一配反向夹具，FAIL 必须 exit 1；daemon 路由只调用它，不在 handler 内拼偏移。
2. **兼容读分流**：首字节 `0x7B` → schema=2 旧 JSON 解析，只读；magic → schema=3；其余 → bad magic 422。旧文件升级必须用户显式确认，确认后复制媒体字节生成新文件并保留旧文件。
3. **音轨判据**：在 `derive_direct_playable` 供 OHC 使用时补齐音轨维度（仍保持后端唯一真源）；若暂不补齐，则 `playable` 仅表示视频可解，另写 `audio_risk` 四态，禁止把布尔 `true` 解释成「完全可播」。
4. **接口面**：新增 `GET /api/media/ohc`（列表）、`POST /api/media/ohc/:id/items`（插入）、`DELETE /api/media/ohc/:id/items/:n`（删除）；`/ohc/meta` 扩展只返回技术字段。所有 id 做安全字符白名单校验。
5. **刷新模型**：`/ohc/meta` 打开一次、插入后原地重取一次；列表进入页面一次、变更后失效重取；不新增 SSE 通道、不轮询。
6. **失败可见性**：`error` 跳过保留；`playable === null` 显示「未探测」；静默丢声（DTS 等）由 `audio_risk` 显式标记，不依赖 `<video>` 事件。

### 5.3 反向证伪（解除计划项的门槛）

- magic 错误 / major=2 / 截断 1 字节 / 尾部追加 / `align8` 破坏 / checksum 任 1 bit 翻转 / payload hash 翻转 ⇒ 对应 422 且 exit 1。
- 插入 2→3 集后 id 不变、三条 `base` 全部按新 `payload_start` 重排、`payload_hash` 全部重算。
- id 传 `../` ⇒ 拒绝；schema=2 文件未被确认 ⇒ 拒绝升级写回。
- H.264/MP4 与 AV1/WebM 两集分别保持 `h264`/`av1` 与各自容器；若必须统一 AV1 才能播 ⇒ FAIL。
- 原始媒体全删后 schema=3 仍可播完；`/ohc/segment` 目标恒为 `.ohc` 自身。

（完整 11 条见 `ohc-binary-layout-ruling-2026-11-26.md §7`、另有 `capability §13` 九条。）

---

## 6. 后续开发计划与优先级

### 6.1 优先级判据

- **P0**：解除「规格已改 / 代码未改」错位与安全风险；不做这些后续任何插入/列表工作都会返工。
- **P1**：完成 schema=3 主链（解析→写入→兼容读→技术字段→Range 直投）；这是 R1–R5 的前提。
- **P2**：列表/插入/删除与 UI 信息化；依赖 D4 裁定与主链落地。
- **P3**：L1/L2 降级路径、原型、旧作业态退役；不影响主链可用。

### 6.2 路线表

| 批次 | 优先级 | 事项（稳定编号） | 前置依赖 | 退出条件 |
|---|---|---|---|---|
| 1 前提校准 | P0 | O01（头部口径/字段漂移）；E-02/E-03 评估定性 | 无（纯文档） | `feature-ohc.md` / `ohc-format.md` 头部明确区分 schema=2 已实现 / schema=3 未实现；`M12/M13` 口径一致 |
| 2 解析与写入 | P0 | B02（纯函数解析 + 11 失败码夹具）→ B03/B07（自包含写入 + payload 布局） | 批次 1；`§2A` 已具备 | magic / checksum / 布局 / 长度恒等式夹具全绿，FAIL exit 1 |
| 3 兼容与字段 | P1 | B05（schema=2 兼容读）→ B06（技术字段）→ O03/O04 | 批次 2 | 旧文件可读不写回；不再出现恒 `None`/恒 `true`；音轨风险有显式标记 |
| 4 端点与 id | P1 | O05 + B04（列表/插入/删除 + id 校验）→ B09（显式升级） | 批次 3；D4 裁定（列表范围） | id 穿越被拒；插入 id 不变；未确认不升级 |
| 5 界面与回查 | P2 | O06 + B08（列表 UI / 资料库回查 / 每集信息 / 兼容出口） | 批次 4；§12 原型补齐 | 技术信息可见、标题/来源来自资料库、`playable=false` 有出口 |
| 6 验收与收尾 | P2 | O07（`scripts/verify_ohc_*`）；R-04 入口边界复核；R-06 旧作业态退役 | 批次 5 | 全部反向判据 FAIL exit 1；未新增第三条播放路径 |

> **注意**：批次 1–6 是**建议顺序**，不是已授权施工计划。按项目规矩，动产品代码前须有对应 BUG 编号与用户点名；本文只提供排期依据。

### 6.3 未决项（待拍板，三段式）

- **D4 · 跨合集浏览层级**
  - 现象：现只有合集内数字选集，没有跨合集列表；「多个视频浏览」可指合集内、跨合集或两者。
  - 处置：建议两层都做（批次 4 列表端点 + 批次 5 列表 UI）；若只指合集内，则列表端点缩为「打开指定 id」，批次 4/5 缩小。
  - 请求：确认是否需要跨合集列表；未确认前 O05 的列表范围不写死。
- **边界确认（非新拍板）**：D5/D6 已随 M13 关闭（L0 必做、L1/L2 仅失败项、不强制 AV1），见 `capability §11.5`；本文不重新打开。

---

## 7. 跨模块边界与依赖

| 相关模块 | 交界点 | 纪律 |
|---|---|---|
| 插件 | stream-ingest 插件复用 `/api/media/ohc`、`/ohc/meta`、`/ohc/segment` 生成在线流合集（`decisions/stream-ingest-plugin-2026-11-19.md`） | hub 侧零改动复用端点；schema=3 改字节布局时 `/ohc/meta` 对外 JSON 契约不变，插件不受影响 |
| 下载 | 创建入口在 `TranscodePanel`（`domains/plugins/` 目录），但 OHC 写入与下载任务执行是两条链路 | 不为 `.ohc` 新建下载执行引擎；下载统一面（BUG-1186）不覆盖 OHC 写入 |
| 播放 | 通用播放内核在 `VideoPlayer.tsx` / `MediaViewer.tsx`；OHC 用 `VirtualOhcPlayer` | 可复用技术判据（`derive_direct_playable`），不复制第三条 `<video>` 控制逻辑 |

---

## 8. 验收与证据索引

- 判据真源：`docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md §7`、`docs/design/decisions/ohc-capability-evaluation-2026-11-26.md §13`。
- 验证脚本：`scripts/verify_ohc_*`（待建，O07）；现有播放兼容脚本 `tauri-shell/verify/verify_hevc_direct_capability.cjs` 可作可解性参考。
- 缺陷编号（仅引用，**不建 `BUG-*.md` 镜像**）：BUG-851（旧 OHC1 证据）、BUG-850（零转码基线）、BUG-1044 A（原生倍速/去 stream-first）、BUG-1047 A（可播性真源）、BUG-715（播放入口唯一性）、BUG-420/421/772（内容 hash/字节位置）。

## 讨论节点台账

> 本文引用 M10–M13，按 `docs/standards/design-doc-standard.md §4.3` 留痕；结论以源档为准，本文只做回指。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M7` | 「格式统一」拆成 L0 逻辑 / L1 容器准备 / L2 编码三层，L0 必做 + L1 按需 + L2 不默认 | `ohc-capability-evaluation-2026-11-26.md §11.2`；`ohc-format.md §2A.3/§2A.5`；本文 §4.2 | 用户 2026-11-26「每个视频格式需要统一（评估中）」 |
| `M10` | JSON 示例不构成字节级格式；新增 schema=3 定长二进制布局，schema=2 降为兼容读 | `docs/standards/ohc-format.md §2A`；本文 §5.1 | 用户 2026-11-26「第一字节放什么，第二字节，3,4,5,6....」 |
| `M11` | `base/total` 必须显式回答「视频在哪、多大」；其 `storage_mode=0` 外部默认模式已被 M12 撤回 | `ohc-format.md §2A.3/§2A.5`；本文 §4.2 | 用户 2026-11-26「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小」 |
| `M12` | `.ohc` 是自包含多视频容器：payload、多集、技术基础信息同文件；不存标题/来源/备注/路径 | `ohc-format.md §1/§2A/§3/§4`；本文 §4.1/§5.1 | 用户 2026-11-26「.ohc 单个文件负责保存视频……不存标题、来源等等视频数据外信息」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例；底层 H.264/H.265/AV1 原样保留；记录扩为 80 B，补容器与音视频格式字段；payload = 完整可播媒体容器字节 | `ohc-format.md §1/§2A.3`；本文 §4.2/§5.1 | 用户 2026-11-26「意思是视频可以直接播放，底层还是 h264,h265,av1 这些……」 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-26 | 初版：按四类状态梳理 OHC 现状，汇编 B01–B09 / O01–O07 任务表为分级路线 | 本文 §2/§6；真源档见 §0 |
