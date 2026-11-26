---
status: draft
date: 2026-11-26
topic: delivery
module: engine+shell
decided-by: AI 提案（用户 2026-11-26 明确要求字节级定义）
decided-at: —
landed-in: 规格已落入 docs/standards/ohc-format.md §2–§4；M12/M13 已改为自包含多视频容器（完整可播 payload 必在 .ohc 内，音视频格式字段在 80 B 记录里，不存标题/来源/路径）；代码未实现
superseded-by: —
---

# OHC 字节级布局裁定：从 JSON 键名到固定字节（2026-11-26）

## 1. 触发诉求

用户 2026-11-26 原话：「不是，你这最基础 ohc 文件怎么存的都没有，这算什么设计？第一字节放什么，第二字节，3,4,5,6....」

事实：此前的 `ohc-format.md` 用 JSON 对象示例定义 `.ohc`，只写字段名，不写字节位置；序列化后第 1 字节恒为 `{`，第 2 字节取决于键名长度与顺序，后续字节**由实现的字符串拼接决定，不是规格**。这不满足「格式定义」的最低要求。

**M12 追加纠错（同日）**：用户原话「.ohc 单个文件负责保存视频、多集、基础信息等等的统合数据，但是不存标题、来源等等视频数据外信息…….ohc=mp4=av1=一个多视频统合格式」。M10/M11 虽给出字节表，仍把 `.ohc` 当成「虚拟索引 + 可选内嵌」——核心逻辑错误。本文据此把 schema=3 重定义为**自包含多视频容器**：payload 必在 `.ohc` 内；标题/来源/路径/备注不属于格式。

**M13 澄清（同日）**：用户说明「.ohc=mp4=av1」只是举例，**意思是视频可以直接播放，底层还是 h264/h265/av1 这些**。因此 `.ohc` 是新封装/统合格式，不是新编码器；payload 保存完整可播媒体容器字节（MP4/WebM 等），底层编码与容器分别写进记录的固定字段。

## 2. 现状取证

- 写入：`routes.rs::create_ohc`（10777）用 `serde_json::to_string_pretty` 写 manifest；字段恒 `codec:None` / `playable:None` / `seekable:true`。
- 读取：`read_ohc_manifest()`（10903）直接 `serde_json::from_str`，仅校验 `schema==2`；`id` 未做安全字符校验。
- 播放：`get_ohc_segment()`（10873）按 `file/base/total` 走 `serve_local_subrange` 206 直投，ffmpeg=0。
- 前端：`VirtualOhcPlayer.tsx` 从 `/ohc/meta` 拿 JSON；后端改成二进制解析**不影响前端契约**。

## 3. 选项对比

| | A. 规范 JSON 序列化（固定键序） | B. 定长二进制记录（推荐） |
|---|---|---|
| 第 1 字节是什么 | `{`（0x7B），第 2 字节是 `"`（0x22），后续仍是字符串内容 | magic `4F 48 43 33 0D 0A 1A 0A`，第 9 字节 major=3，第 10 字节 minor=0，逐字节确定 |
| 能否回答「第 N 字节」 | 不能：字段值长度变化使偏移漂移 | 能：头固定 64 B，每集固定 80 B，偏移由 `64 + i*80` 计算 |
| 校验 | 只能整包 JSON 解析失败才发现 | 头部/逐集 xxHash64 + 长度恒等式，可在解析前判损坏 |
| 插入 | 重写文本，无稳定槽位 | 重写定长记录表 + 重排视频 payload，id 不变 |
| 可读性 | 人眼可读 | 需解析器；`/ohc/meta` 仍输出 JSON 给 UI |
| 结论 | 不是格式设计，否决 | 采纳为 schema=3 自包含容器写入格式 |

## 4. 裁定内容

1. 新写入格式 = **schema=3 自包含二进制容器**，逐字节表已写入 `docs/standards/ohc-format.md §2–§4`（头 64 B / 每集记录 80 B / 完整可播 payload / 逐集与整包校验 / 失败码）。
2. `.ohc` **自己保存完整可播媒体容器字节、多集与技术基础信息**；`base/total` 恒为 `.ohc` 内绝对偏移；删除原始媒体文件不影响播放。M11 的 `storage_mode=0` 外部零复制默认模式**撤回**。
2a. 音视频格式分两处存：`container_format` 写 payload 封装（MP4/WebM/…），`video_codec`/`audio_codec` 及 profile/pixel format/bit depth/channels/sample rate 写底层编码；`.ohc` 不发明编码、不强制 AV1。
3. 文件内**不存标题、来源、创建时间、备注、原始文件路径、扩展 JSON**；这些信息由资料库层管理，UI 用季/集/分段回查。
4. schema=2 JSON 降级为**兼容读**：识别首字节 `0x7B` 走旧解析，只读转换，不写回、不静默升级；要升级必须显式确认并复制媒体字节。
5. `/ohc/meta` 对外仍是 JSON，但只返回技术基础信息，不含业务元数据；字节布局只在 daemon 读写层生效。
6. 插入 = 原子整文件重写（tmp → fsync → rename），合集 id（文件名）不变；因 `payload_start` 随记录数增加，必须重排全部记录与 payload 并重算校验。
7. **规格在落地前修订不另升 schema**：schema=3 尚未写码，M12 直接改 §2–§4；一旦发布，改任何字节语义必须升 `schema` 并同步 §2–§4，不得原地改含义。

> 完整字段、枚举编号、示例十六进制、解析失败码见 `docs/standards/ohc-format.md §2–§4`，本文不复制字节表。

## 5. 落地任务（按序，先规格后代码）

| # | 任务 | 落点 | 判据 |
|---|---|---|---|
| B01 | 规格已落 §2–§4 | `ohc-format.md` | 第 1–64 字节与每集 80 B 逐字段可查；音视频格式字段与 payload 语义明确 |
| B02 | 纯函数解析器 `parse_ohc_bytes(&[u8])` | `orig-media` 独立 `ohc.rs` | 11 类失败码各有反向夹具，FAIL exit 1 |
| B03 | 自包含写入器 schema=3 | `create_ohc` / 新打包入口 | 生成文件首 8 字节 = magic；视频字节在 payload 区；`payload_hash` 非 0 |
| B04 | 插入端点整文件重写 | `POST /api/media/ohc/:id/items` | 插入前后合集 id 相同、记录数 +1、全部 `base` 与 payload 重排 |
| B05 | schema=2 兼容读 | `read_ohc_manifest` | 旧 JSON 文件仍可 `/ohc/meta`，但不被重写、不静默升级 |
| B06 | 逐项技术信息入记录 | B03 + `media.rs::format_json` | season/episode/part、container_format、编码维度、码率、playable/audio_risk 不再恒 `None`/恒 `true` |
| B07 | payload 写入与段落布局 | `create_ohc` / 新打包入口 | `base(0)=payload_start`、`base(i)=align8(...)`、文件长恒等式成立 |
| B08 | 资料库回查适配 | `/ohc/meta` + UI | 文件不返回 title/source；UI 用季/集/分段回查仍能展示这些信息 |
| B09 | 旧文件显式升级 | 升级端点/命令 | 未确认时拒绝写回；确认后复制媒体字节并生成 schema=3，旧文件保留 |

## 6. 红线

- 不在播放关键路径引入解析重试循环；坏文件一次解析失败即 422。
- schema=3 不写任何外部路径；`/ohc/segment` 目标恒为 `.ohc` 自身，不再走 `cache::resolve_item_path`。
- 不把标题/来源/备注/创建时间塞回文件「兼容字段」；这些属于资料库层。
- 不用 `canPlayType` 或扩展名填 `playable`；音轨风险按 §4.2/§4.3 的 `audio_risk` 四态记录。
- 不把 `.ohc=mp4=av1` 解释成强制 AV1 重编码；默认原样复制可播容器字节，编码统一属 L2 显式路径。
- 不静默把 schema=2 虚拟索引升级成 schema=3；复制媒体字节必须有用户显式确认。

## 7. 验收判据（可反向证伪）

1. 构造首字节不是 magic 的文件 → `bad magic` 422。
2. 改 major 为 2 → `unsupported schema` 422。
3. 截断 1 字节或尾部追加 1 字节 → `truncated or trailing bytes` 422。
4. 改一条记录 `base` 破坏 `align8` 连续性 → `bad payload layout` 422。
5. 改 `index_checksum` 1 bit → `checksum mismatch` 422；改 payload 区 1 bit → `payload hash mismatch` 422。
6. 写入 2 集后插入第 3 集 → `item_count=3`、合集 id 不变、三条 `base` 全部按新 `payload_start` 重排、`payload_hash` 全部重算。
7. 旧 schema=2 JSON 文件能被读取且不被改写 → 兼容读成立；未经确认触发升级 ⇒ FAIL。
8. `/ohc/segment` 对 schema=3 恒以 `.ohc` 自身为目标，206 直投、ffmpeg=0 → 播放链路未回归。
9. 删除所有原始媒体文件后仍能播完 2 集 → `.ohc` 自包含成立；仍需外部文件 ⇒ FAIL（M12 反向判据）。
10. 扫描 schema=3 文件字节，找不到 `title/source/created_at/note/file_path` 对应字段；`/ohc/meta` 也不返回这些字段 ⇒ M12 成立。
11. 写入 H.264/MP4 与 AV1/WebM 两集：记录 80 B，`container_format` 与 payload 实际封装一致，`video_codec` 分别保持 h264/av1 ⇒ M13 成立；若统一改成 AV1 才能播 ⇒ FAIL。

## 8. 关联

- 实质规格：`docs/standards/ohc-format.md §2–§4`。
- 检索主线：`docs/design/specs/feature-ohc.md`。
- 新需求评估：`docs/design/decisions/ohc-capability-evaluation-2026-11-26.md`（其中 O02 的 schema=3 由本文定义）。
- 核心裁定：`docs/design/decisions/ohc-core-ruling-2026-11-09.md`。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M10–M13 的结论 / 落点 / 触发时机留痕；M11 的外部默认模式已被 M12 撤回，M12 的 64 B 记录已由 M13 扩为 80 B。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M10` | JSON 示例不构成字节级格式设计；新增 schema=3 定长二进制布局（64 B 头 + 记录表，记录大小经 M12/M13 定为 80 B），schema=2 降为兼容读 | `ohc-format.md §2–§4`、本文 §4 | 用户 2026-11-26「第一字节放什么，第二字节，3,4,5,6....」 |
| `M11` | `base/total` 必须显式回答「视频在哪、多大」；当时提出的 `storage_mode=0` 外部默认模式**已被 M12 撤回**，保留的只有 `payload_hash` 与「位置/大小必须显式」 | `ohc-format.md §4.2/§2.4`、本文 §4 | 用户 2026-11-26「视频呢？放什么位置？ohc 感觉完全没有考虑视频在其中的位置和大小」 |
| `M12` | `.ohc` 是自包含多视频容器：payload、多集、技术基础信息在一个文件里；不存标题/来源/备注/路径等视频数据外信息 | `ohc-format.md §1/§2/§2–§4/§3/§4/§5/§7`、本文 §1/§4 | 用户 2026-11-26「.ohc 单个文件负责保存视频，多集，基础信息等等的统合数据，但是不存标题，来源等等视频数据外信息，初衷纠错的，设计全错」 |
| `M13` | `.ohc=mp4=av1` 是可直接播放的举例，底层仍为 H.264/H.265/AV1；记录扩为 80 B，补 `container_format` 与音视频编码/采样/码率字段；payload = 完整可播媒体容器字节，音视不分轨、不强制 AV1 | `ohc-format.md §1/§2.1/§4.2/§2.4/§3/§4.1`、本文 §1/§4/§7 | 用户 2026-11-26「这是我举的一个例子，意思是视频可以直接播放，底层还是 h264,h265,av1 这些……音视频格式存哪里，内容存哪里，多个视频等等」 |
