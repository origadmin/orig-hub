---
status: decided
topic: media-library
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19「入库明确标题(从筛选),但是入库视频还是混乱地以视频名称作为了标题……这是之前导致大量甚至大部分视频错误的根源」）
decided-at: 2026-11-19
landed-in: download-engine/crates/orig-media/src/routes.rs（item_title_from_facts / import_cached_file / register_media_item_t0 / strengthen_registered_item）
superseded-by: —
scope: TG 入库条目标题的事实优先级，覆盖筛选入库、缓存即入库、T0 先登记与元数据补强
enforced-by: 改条目标题派生链前先对齐本文件 §4；后端单一真源，前端不再猜标题
ref: AGENTS.md §5–§8；docs/standards/module-spec.md；git-bug BUG-436 / BUG-571 / BUG-624
---

# 入库标题事实优先级（模块规格）

> 本规格只定义 `media_item.title` 由哪些事实派生。剧集键、集号落位、图片归属不在本规格内。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | TG 入库条目标题派生 |
| 入口 | `POST /api/tg/cache/tasks`（`titleHint`）与下载面板「加入媒体库」 |
| 后端真源 | `orig-media/src/routes.rs::item_title_from_facts()` |
| 关联 BUG | BUG-436（显式标题回退）、BUG-571（组 caption 逐条落地）、BUG-624（文件名区分单集） |

## 1. 模块定位与边界

- **职责**：把一次入库请求里已有的事实，按固定优先级派生 `media_item.title`。
- **不做什么**：不改 `media_message.caption` / `file_name` 原始事实；不生成内部伪装名；不改用户手填的剧集名或集号。
- **单一真源**：所有写入路径必须调 `item_title_from_facts()`，不得各自写 switch。

## 2. 状态显示清单

| 显示项 | 含义 | 数据来源 | 空态 |
|---|---|---|---|
| 媒体库条目卡片标题 | 这一条入库内容的显式标题 | `media_item.title` | 空串 = 如实未命名 |
| TG 下载面板行标题 | 同一事实的浏览面出口 | 同一派生器 | 同上 |

## 3. 数据来源与接口

- 请求字段：`EnqueueCacheReq.titleHint`（前端 `titleHint`），来自筛选词 / 入库弹窗显式标题。
- 事实字段：消息自身 caption 首行、同组 caption 首行、`media_message.file_name`、图片兜底标题。
- 写入路径：`register_media_item_t0()`、`strengthen_registered_item()`、`import_cached_file()`。

## 4. 判据（强制）

标题优先级（强 → 弱）：

1. **显式 `title_hint`**（筛选词 / 入库弹窗标题）：用户已经给定的名字，最高真源，任何自动事实都不得覆盖。
2. **本条自己的 caption 首行**：若它与组标题同形，说明它是组文案，跳过。
3. **组内 caption 首行**：组数据是组内每条视频都该有的事实，不能丢。
4. **本条文件名（去扩展名）**：只作为无人给标题时的可读兜底，不得压过 1–3。
5. **图片可读兜底**：`{频道} · 图片 #{msg_id}`。
6. **空串**：如实表达未命名，禁止内部合成名伪装。

反向判据：出现「显式 `title_hint` + 文件名」却落文件名标题，或「显式 `title_hint` + 组 caption」却落组 caption，均为 FAIL。

存量纪律：用户手改过的非空标题永不自动覆盖；修复写入路径后，重入队 / 重导入按新判据生成正确标题。

## 5. 更新频率与刷新模型

- 派生发生在入库写入路径；读列表不再现算标题。
- 元数据补强只在现有标题为空时写，仍守「用户事实不可改写」。

## 6. 状态语义与判据

- `title_hint` 是**用户显式事实**，不是「栅栏外随口敲的关键词」；BUG-571 / BUG-624 的文件名与组 caption 优先级只在没有显式标题时生效。
- 文件名保留为来源事实（`media_message.file_name`），展示层不得拿它覆盖显式标题。

## 7. 验收判据

- Rust 单测：`item_title_from_facts()` 在 `title_hint` 与文件名 / caption 同时存在时返回 `clean_title(title_hint)`。
- Rust 单测：`register_media_item_t0()`、`import_cached_file()` 两条真实写入路径均落显式标题。
- 反向证伪：把优先级改回「文件名先于 `title_hint`」必须判红。
- 门禁：`cargo test -p orig-media --lib`、`scripts/check-docs.py`。

## 讨论节点台账

| 节点 | 结论 | 代码落点 / 证据 |
|---|---|---|
| `M1` | 2026-11-19：用户复报筛选入库给定标题，视频仍以文件名入库，导致大量视频错名；显式标题提升为最高真源 | `routes.rs::item_title_from_facts()`；BUG-436 复报记录 |
| `M2` | 2026-11-19：撤回上一轮「组 caption 必须优先于筛选词」的绝对化结论：它只在没有显式 `title_hint` 时成立 | 本规格 §4；原 BUG-571 / BUG-624 降级为无显式标题时的规则 |

## 9. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-19 | 初版：定显式 `title_hint > 自身 caption > 组 caption > 文件名 > 图片兜底 > 空串` | BUG-436 复报；用户同日裁定 |
