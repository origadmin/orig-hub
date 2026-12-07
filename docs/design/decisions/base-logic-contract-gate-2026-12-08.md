---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08「TG插件, 查询筛选逻辑又有问题,没有入库,只有修正. 这点基础逻辑就有问题…」「媒体库详情,2个换图又有问题,换的图根本不是选择图,换图逻辑整体都有问题」「大量明显问题违反基础逻辑和验证逻辑,测试逻辑,这些是怎么流出来的? 问题永远反复,已经造成死循环了.」）
decided-at: 2026-12-08
landed-in: BUG-1300 入库面动作契约 + cover_frame_index 全链 + 基础契约门禁（反向证伪 + 真栈 API/URL）
superseded-by: —
scope: 入库面「有入库动作、未入库零修正」与换图「选中帧 = 落库帧 = 渲染帧」两条基础契约，以及为什么既有静态字符串 / mock 判据必须降级
enforced-by: 改 `TgHitUnit` / `TgMediaCard` / `TgPanel` 动作槽、`SeriesView` / `SeriesPatch` / `resolveSeriesCover` / 换图器之前先对齐本文 §2–§4；新判据禁止只匹配实现字符串或只喂自造 mock
ref: docs/design/specs/feature-media-library-visibility.md（封面渲染口径）；git-bug BUG-1300（712bea7）；git-bug BUG-768 / BUG-1280（动作集由面决定）；docs/design/decisions/tg-plugin-parity-assessment-2026-12-03.md
---

# 基础逻辑回归的契约化收口（2026-12-08）

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 查询筛选 / 收集规则命中行**是入库面**：折叠行必须有「缓存入库」动作；未入库不得显示「修正归属」，二者互斥由 `item.registered` 决定 | 本文 §2；`TgHitUnit.primaryAction` / `TgPanel.HitRowWithDeep` / `TgMediaCard.showReingest` | 2026-12-08「查询筛选逻辑又有问题,没有入库,只有修正…完全违反之前的逻辑和设计」 |
| `M2` | 换图的契约不是「改了 `itemId`」，而是**选中帧 = 落库帧 = 渲染帧**：封面与集主图两颗按钮都必须把 `SpriteThumb` 预览的第 N 帧同号落库、同号渲染；帧号未就绪时禁止写入 | 本文 §3；`media_series.cover_frame_index` / `resolveSeriesCover` / 换图器 `pickImage` / `frame-pick-dialog` | 2026-12-08「2个换图又有问题,换的图根本不是选择图,换图逻辑整体都有问题」 |
| `M3` | 既有判据自证：静态判据匹配自己刚写的代码串，`installStub` 真栈判据只喂自己造的 mock。判据必须分层，基础契约要独立门禁且可反向证伪 | 本文 §4；`verify_bug1300_base_contracts.cjs` | 2026-12-08「这是怎么通过测试和验证的? …问题永远反复,已经造成死循环了」 |

## §1 报障与范围

用户同批报三类回归，全部属于**已裁定基础逻辑被改坏**，不是新需求：

1. TG 查询筛选命中行只有「修正归属」，没有「缓存入库」。
2. 媒体库详情两颗换图（剧集封面 / 本集主图）换上的图不是选中的那张。
3. 大量同类问题反复流出，质疑测试与验证体系本身。

本轮只收口这两条基础契约 + 能拦住它们的门禁，不扩大到其它面板。

## §2 契约 A：入库面动作集

真源：BUG-768 / BUG-1280「动作集由面决定」。查询筛选与收集规则的命中行是**入库面**，与频道流同构：

| 登记态 | 折叠行 `primaryAction` | `showReingest` |
|---|---|---|
| 未入库（`registered !== true`） | **必须有「缓存入库」**（深链走解析后的被引用媒体） | 必须 false（零修正入口） |
| 已入库（`registered === true`） | 不显示入库 | 允许「修正归属」 |

根因：`TgHitUnit` 折叠行没有 `primaryAction` 槽；`TgMediaCard` 的 `showReingest` 默认 true，未入库单元也显示修正；入库按钮只在展开详情里。旧判据只数展开后某个 `testid` 存在，从未断言折叠行的动作集。

**判据形态**：源码结构 + 反向证伪（去掉 `primaryAction` 或把 `showReingest` 改回默认 true 必须 FAIL）+ 真栈 DOM（折叠行直接可见入库按钮、未入库行零修正按钮）。

## §3 契约 B：选中帧 = 落库帧 = 渲染帧

换图器里 video 候选的预览是 `SpriteThumb` 取 `floor(count/2)`，并通过 `onFrameIndex` 回传该号。旧链路三处断开：

1. `saveCover(itemId)` 只写 `coverItemId`，帧号被丢弃；数据模型 `media_series` 没有帧号列。
2. `resolveSeriesCover` 对 video 封面返回 `sprite.jpg`（**整张雪碧图**），不可能等于候选里看到的单帧。
3. 帧选择弹窗的点击被旧「episode-only」守卫 `if (pickTarget !== 'episode') return` 直接吞掉，cover 目标永远写不进帧号。
4. 本集主图虽已写 `posterFrameIndex`，但帧号来自异步 `onFrameIndex`；未就绪时点候选会写出「无帧号」记录，渲染退回另一路抽帧 ⇒ 同样不是选中的图。

**裁定**：

- 新增 `media_series.cover_frame_index`（0-based，NULL = 未指定，老数据零影响），与 `media_episode.poster_frame_index` 同语义。
- `SeriesPatch.cover_frame_index` 用 `Option<Option<i64>>` 双层契约：缺省不改，`null` 清空。显式换条目时由前端同帧写入；后端不隐式从派生值回填。
- 渲染唯一链：`coverKind==='video' && coverItemId != null` 时，有帧号走 `mediaItemSpriteFrameUrl(id, N)`；无帧号才保留既有 `sprite.jpg` 回退。**视频地址与整张雪碧图都不许当作用户选中的那一帧**。
- 帧选择弹窗按 `pickTarget` 分流：cover 写 `patchSeries({coverItemId, coverFrameIndex})`，episode 写 `patchEpisode({posterItemId, posterFrameIndex})`。
- 视频候选在 `onFrameIndex` 回传前不得落库（帧号未知时按钮 disabled），从源头消灭「点了但不知道选的是哪一帧」。

## §4 判据分层（为什么旧判据流出了这些回归）

| 层 | 判据 | 能拦什么 | 不能拦什么 |
|---|---|---|---|
| L1 行为单测 | Rust `cargo test -p orig-media --lib` | DB 迁移 / patch / 视图字段的真值 | UI 动作集与 URL |
| L2 静态结构 | 读源码断言「折叠行必须传 `primaryAction`」「渲染必须引用帧端点」 | 结构回归 | 只匹配自写代码串 ⇒ 不能单独通过 |
| L3 反向证伪 | 把契约实现改成错误形态，判据必须 FAIL + exit 1 | 自证式假 PASS | 真实数据形态 |
| L4 真栈 API + URL | 真实详情 API 返回 `coverFrameIndex=N`，渲染 URL 为 `/sprite/frame/N` | 落库与渲染是否同帧 | 真实浏览器点击 |
| L5 真浏览器 DOM | 折叠行可见入库按钮、未入库零修正、换图后封面 `<img src>` 同帧 | 用户实际所见 | — |

旧判据停在 L2 + 自造 mock 的伪 L4：既没断言基础契约，也没有反向证伪。**任何新判据必须至少含 L3；涉及用户所见必须补 L4/L5。**

## §5 判据与验收

- `verify_bug1300_base_contracts.cjs`：契约 A 的结构 + 反向证伪；契约 B 的 DB 列 / patch / 渲染 URL 链 + 反向证伪。
- `cargo test -p orig-media --lib`：新增 `cover_frame_index` 迁移 / patch / view 行为单测，全量必须 0 failed。
- `tsc --noEmit`：前端全量通过。
- 真栈：选帧 N ⇒ `GET /api/media/series/:id` 返回 `coverFrameIndex=N` ⇒ 封面 `<img src>` 为 `/api/media/items/<itemId>/sprite/frame/N`。
