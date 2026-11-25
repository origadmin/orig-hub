---
status: draft
date: 2026-11-26
topic: delivery
module: engine+shell
decided-by: AI 提案（用户 2026-11-26 明确要求字节级定义）
decided-at: —
landed-in: 规格已落入 docs/standards/ohc-format.md §2A；代码未实现
superseded-by: —
---

# OHC 字节级布局裁定：从 JSON 键名到固定字节（2026-11-26）

## 1. 触发诉求

用户 2026-11-26 原话：「不是，你这最基础 ohc 文件怎么存的都没有，这算什么设计？第一字节放什么，第二字节，3,4,5,6....」

事实：此前的 `ohc-format.md` 用 JSON 对象示例定义 `.ohc`，只写字段名，不写字节位置；序列化后第 1 字节恒为 `{`，第 2 字节取决于键名长度与顺序，后续字节**由实现的字符串拼接决定，不是规格**。这不满足「格式定义」的最低要求。

## 2. 现状取证

- 写入：`routes.rs::create_ohc`（10777）用 `serde_json::to_string_pretty` 写 manifest；字段恒 `codec:None` / `playable:None` / `seekable:true`。
- 读取：`read_ohc_manifest()`（10903）直接 `serde_json::from_str`，仅校验 `schema==2`；`id` 未做安全字符校验。
- 播放：`get_ohc_segment()`（10873）按 `file/base/total` 走 `serve_local_subrange` 206 直投，ffmpeg=0。
- 前端：`VirtualOhcPlayer.tsx` 从 `/ohc/meta` 拿 JSON；后端改成二进制解析**不影响前端契约**。

## 3. 选项对比

| | A. 规范 JSON 序列化（固定键序） | B. 定长二进制记录（推荐） |
|---|---|---|
| 第 1 字节是什么 | `{`（0x7B），第 2 字节是 `"`（0x22），后续仍是字符串内容 | magic `4F 48 43 33 0D 0A 1A 0A`，第 9 字节 major=3，第 10 字节 minor=0，逐字节确定 |
| 能否回答「第 N 字节」 | 不能：字段值长度变化使偏移漂移 | 能：头固定 64 B，每集固定 96 B，偏移由 `64 + i*96` 计算 |
| 校验 | 只能整包 JSON 解析失败才发现 | 头部 xxHash64 + 长度恒等式，可在解析前判损坏 |
| 插入 | 重写文本，无稳定槽位 | 重写定长记录表 + 字符串表，id 不变 |
| 可读性 | 人眼可读 | 需解析器；`/ohc/meta` 仍输出 JSON 给 UI |
| 结论 | 不是格式设计，否决 | 采纳为 schema=3 写入格式 |

## 4. 裁定内容

1. 新写入格式 = **schema=3 定长二进制**，逐字节表已写入 `docs/standards/ohc-format.md §2A`（头 64 B / 每集记录 96 B / 字符串表 / 扩展块 / checksum / 失败码）。
2. schema=2 JSON 降级为**兼容读**：识别首字节 `0x7B` 走旧解析，只读转换，不写回。
3. `/ohc/meta` 对外仍是 JSON，前端零改动；字节布局只在 daemon 读写层生效。
4. 插入 = 原子整文件重写（tmp → fsync → rename），合集 id（文件名）不变。
5. 升版规则：改任何字节语义必须升 `schema` 并同步 §2A；不得原地改含义。

> 完整字段、枚举编号、示例十六进制、解析失败码见 `docs/standards/ohc-format.md §2A`，本文不复制字节表。

## 5. 落地任务（按序，先规格后代码）

| # | 任务 | 落点 | 判据 |
|---|---|---|---|
| B01 | 规格已落 §2A | `ohc-format.md` | 第 1–64 字节与每集 96 B 逐字段可查 |
| B02 | 纯函数解析器 `parse_ohc_bytes(&[u8])` | `orig-media/src/routes.rs` 或独立 `ohc.rs` | 9 类失败码各有反向夹具，FAIL exit 1 |
| B03 | 写入器改为 schema=3（含 checksum） | `create_ohc` | 生成文件首 8 字节等于 magic，长度恒等式成立 |
| B04 | 插入端点原地重写 | `POST /api/media/ohc/:id/items` | 插入前后 `meta.id` 相同、记录数 +1 |
| B05 | schema=2 兼容读 | `read_ohc_manifest` | 旧 JSON 文件仍可 `/ohc/meta`，但不被重写 |
| B06 | 逐项信息入记录（itemId/codec/playable/audio_risk） | B03 + `media.rs::format_json` | 不再恒 `None`/恒 `true` |

## 6. 红线

- 不在播放关键路径引入解析重试循环；坏文件一次解析失败即 422。
- 不把绝对路径写进字符串表（仍走 `cache::resolve_item_path`）。
- 不复用字符串表偏移做「去重」，避免删除后悬空引用。
- 不用 `canPlayType` 或扩展名填 `playable`；音轨风险按 §2A.3 的 `audio_risk` 三态记录。

## 7. 验收判据（可反向证伪）

1. 构造首字节不是 magic 的文件 → `bad magic` 422。
2. 改 major 为 2 → `unsupported schema` 422。
3. 截断 1 字节或尾部追加 1 字节 → `truncated or trailing bytes` 422。
4. 改一条 `file_path_off` 越界 → `bad string reference` 422。
5. 改 checksum 1 bit → `checksum mismatch` 422。
6. 写入 2 集后插入第 3 集 → 文件头 `item_count=3`，`meta.id` 不变，前两条记录字节除偏移表外语义不变。
7. 旧 schema=2 JSON 文件能被读取且不被改写 → 兼容读成立。
8. `/ohc/segment` 仍 206 直投、ffmpeg=0 → 播放链路未回归。

## 8. 关联

- 实质规格：`docs/standards/ohc-format.md §2A`。
- 检索主线：`docs/design/specs/feature-ohc.md`。
- 新需求评估：`docs/design/decisions/ohc-capability-evaluation-2026-11-26.md`（其中 O02 的 schema=3 由本文定义）。
- 核心裁定：`docs/design/decisions/ohc-core-ruling-2026-11-09.md`。

## 讨论节点台账

> 本文第 15 章（讨论节点台账）：M10 的结论 / 落点 / 触发时机留痕。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M10` | JSON 示例不构成字节级格式设计；新增 schema=3 定长二进制布局（64 B 头 + 96 B/集），schema=2 降为兼容读 | `ohc-format.md §2A`、本文 §4 | 用户 2026-11-26「第一字节放什么，第二字节，3,4,5,6....」 |
