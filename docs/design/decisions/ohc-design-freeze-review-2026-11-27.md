---
status: draft
date: 2026-11-27
topic: delivery
module: engine+shell
decided-by: AI（按用户 2026-11-27「看下 ohc 部分设计还有没有问题，没有可以开始修复了」重审）
decided-at: —
landed-in: 本文；三处检索主线互斥与一处 A′ 覆盖注已同步修正；产品代码未改
superseded-by: —
scope: 对 BUG-1196「设计未冻结」结论作范围复审：区分阻塞「打包为单文件合集」主链的参数与仅阻塞插入/列表/UI 的参数；给出可开工的最小冻结范围
---

# OHC 设计冻结复审：主链可开工，未决参数分桶（2026-11-27）

> **结论先行**：`ohc-format.md §2–§5` 的 schema=3 自包含容器字节表**可以开工**。此前 8 项未决参数中，3 项字节参数与 5 项作业/浏览参数**均不阻塞「把视频打包成单文件 .ohc」主链**；它们只阻塞插入、跨合集列表与打包设置 UI。冻结范围收窄为 **B02 → B03/B07 → B05 → B06 + S4 路由**，其余保持未决、不写死进字节表。

## 1. 复审触发与事实纠正

- 用户 2026-11-27 再次要求：「打包为单文件合集（.ohc）还没实现，看下 ohc 部分设计还有没有问题，没有可以开始修复了。」
- git-bug `df47b84`（BUG-1196）评论声称「审查档已建、三处互斥已修」。实读工作区与 `git log`：**该审查档不存在，三处互斥文本仍是旧版**。评论属误记，本文补建并实际落盘修正，不把评论当完成证据。
- 代码实况不变：`download-engine/crates/orig-media/src/ohc.rs` 不存在；`create_ohc` / `get_ohc_meta` / `get_ohc_segment` 仍只处理 schema=2 JSON 虚拟索引；`docs/standards/ohc-format.md §2–§5` 已给出逐字节规格。

## 2. 八项参数重分类：是否阻塞打包主链

| 参数 | 原状态 | 本次裁定 | 理由 |
|---|---|---|---|
| C1 `record_capacity`（推荐 2048） | 未决 | **不阻塞**，保留未决 | 现行 §4.2 记录表连续、`payload_start = 64 + N×80`。预留槽只服务「不搬旧 payload 的插入」，属 B04/O05；主链写入用现行口径，不提前写 2048 槽 |
| C2 崩溃安全档（推荐 B2 双头 + generation） | 未决 | **不阻塞**，主链用 §5.4 `tmp → fsync → rename` | 原子重命名已满足「不产生半文件」；双头/代际是增强，可在插入端点时再升 |
| C3 预设与分码率字段（推荐预设不进文件、`+72–+79` 保留） | 未决 | **不阻塞**，按现行字节表：保留字段写 0，预设不进文件 | 不改变字节语义，未来启用只填预留位，不必升 schema |
| 默认引擎（内置 + 插件可选） | 未决 | **不阻塞**，本期沿用现有 `TranscodePanel` 创建入口 | 引擎选择是作业参数，不进 `.ohc` 字节 |
| 逐集覆盖（默认继承） | 未决 | **不阻塞**，本期不新增覆盖 UI | 创建请求已能逐项给出 season/episode/base/total |
| 统一化口径（默认强制 + 显式可关） | 未决 | **不阻塞**，本期不强制统一；底层编码原样保留（M13/D6 已关闭） | L1/L2 仅失败项降级，属 P3 |
| 画布与响度（pad / 不放大 / FPS 30 / loudnorm=false） | 未决 | **不阻塞**，本期不引入重编码 | 原样复制可播容器字节 |
| 跨合集列表层级 D4（两层都做） | 未决 | **不阻塞**，本期只做单文件打包 + 既有 `/ohc/meta` | 列表端点与 UI 属 P2，不能用它挡住主链 |

**结论**：8 项中没有一项改变 §2–§4 的字节语义；把它们整体当作「开工前置」是范围误判。schema=3 一旦写码后改字节语义仍需升 schema=4（冻结纪律不变），但**按现行字节表实现不会返工**。

## 3. 本次冻结范围（可开工）

| 任务 | 内容 | 真源 |
|---|---|---|
| B02 | `parse_ohc_bytes(&[u8])` + 11 类失败码（F01–F11） | `ohc-format.md §5.2` |
| B03/B07 | `build_ohc_bytes(&[OhcItem])` + align8 payload 布局 + 两个校验 | `ohc-format.md §5.3` / §3 |
| B05 | 首字节分流：schema=3 解析 / schema=2 兼容读，旧文件不写回 | `ohc-format.md §5.5` |
| B06 | 技术字段取自后端探测真源，不写死 `None`/`true`；未探测写 0 | `ohc-format.md §5.7` |
| S4 | `create_ohc` 写 schema=3；`/ohc/meta` 不返回业务元数据；`/ohc/segment` 目标恒为 `.ohc` 自身；id 安全校验 | `ohc-format.md §5.1/§5.6` |

**不纳入本期**：B04 插入/替换/删除、O05 列表端点与跨合集 UI、O06 资料库回查展示、L1/L2 降级。它们保持原任务编号与未决参数，待主链落地后单独拍板；不得把它们的参数塞进本期的 64 B 头或 80 B 记录。

## 4. 反向判据（本期必须执行）

- V1：F01–F11 每个夹具返回指定 422，装回「恒 true / 恒 None / 外部路径」旧实现必须判红。
- V2：删除全部原始媒体文件后，`/ohc/segment` 仍从 `.ohc` 自身 206 直投并播完；仍解析外部 `file` 即 FAIL。
- V3：schema=3 文件与 `/ohc/meta` 响应均不含 `title/source/note/file`；出现即 FAIL。
- V4：`payload_hash` / `media_checksum` / `index_checksum` 翻 1 bit 各自判红，且解析前失败、无重试循环。
- V5：id 传 `../` 被拒；schema=2 旧文件未确认不升级、不被写回。

## 5. 与文档真源的关系

- 字节唯一真源：`docs/standards/ohc-format.md §2–§5`（本文不复制字节表）。
- 端到端检索：`docs/design/specs/feature-ohc.md`（§7/§11 已按 schema 分流修正）。
- 方案定案：`playback-delivery-choice-2026-11-09.md §4` 约束②已补 M12 覆盖注，零复制只适用于 schema=2 兼容读。
- 需求评估：`ohc-capability-evaluation-2026-11-26.md §8` 已按 schema 区分 `playable` 三态与 `audio_risk`。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 首次审查认定「设计未冻结」，8 参数待裁定，产品代码未改 | git-bug `df47b84`（BUG-1196）首报；本文 §1 | 用户 2026-11-27「打包为单文件合集（.ohc）还没实现，看下设计还有没有问题」 |
| `M2` | 首轮评论声称「审查档已建、三处互斥已修」与工作区实况不符；本次补建本文并实际修正文本 | 本文 §1；`feature-ohc.md §7/§11`、`ohc-capability-evaluation §8`、`playback-delivery-choice §4/§6` | 复审时 `find docs .workbuddy-ai -iname '*freeze*'` 为空、`git log` 无对应提交 |
| `M3` | 8 参数按「是否阻塞打包主链」分桶：全部只阻塞插入/列表/UI，不阻塞 B02–B06/S4；按现行字节表开工，不提前写预留槽、不引入重编码 | 本文 §2/§3/§4；`ohc-format.md §2–§5` | 用户 2026-11-27 再次要求「没有可以开始修复了」 |
| `M4` | 主链落地：`ohc.rs`（解析/写入/xxHash64/F01–F11）+ `routes.rs` 的 create/meta/segment 与 id 校验；`/ohc/meta` 不返回业务元数据，segment 直投 `.ohc` 自身；17 项 cargo 测试与 42 项脚本门全绿 | `download-engine/crates/orig-media/src/ohc.rs`、`routes.rs`、`scripts/verify_ohc_format.py`；本文 §3/§4 | 冻结范围确定后的实现与反向验收 |
| `M12` | `.ohc` 是自包含多视频容器：payload/多集/技术基础信息同文件，不存标题/来源/备注/路径；外部零复制默认撤回 | `ohc-binary-layout-ruling-2026-11-26.md §4`；`ohc-format.md §1/§2–§4`；本文 §1/§3 | 用户 2026-11-26「.ohc 单个文件负责保存视频……设计全错」（回指源档，本文不重定字节语义） |
| `M13` | `.ohc=mp4=av1` 是可播举例，底层 H.264/H.265/AV1 原样保留；80 B 记录补容器/编码/采样/码率；payload 为完整可播容器字节 | `ohc-binary-layout-ruling-2026-11-26.md §4`；`ohc-format.md §4.2`；本文 §2 统一化口径行 | 用户 2026-11-26「意思是视频可以直接播放，底层还是 h264,h265,av1 这些……」（回指源档） |

## 变更记录

| 日期 | 变更 | 依据 |
|---|---|---|
| 2026-11-27 | 初版：补建审查档，纠正 BUG-1196 误记；8 参数重分类；冻结主链范围 B02–B06/S4；同步修四处文档互斥 | 用户复审请求 + 工作区实读 |
| 2026-11-27 | M4：实现 schema=3 字节层与主链路由，状态文档同步；未实现插入/列表/UI | `cargo test -p orig-media ohc` 17/17；`verify_ohc_format.py` PASS |
