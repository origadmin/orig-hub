---
status: decided
topic: media-episode
module: shell
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「主版本无法拆除；之前 A 剧集错误放入 B 剧集，当前流程没有弥补方案」；「功能按钮需要整理下，感觉按钮越来越多了」）
decided-at: 2026-12-09
landed-in: 2026-12-09（BUG-1259 回归支线：主版本展开区复用 openMove 的跨剧集改归入口）
superseded-by: —
scope: 剧集详情主版本卡补跨剧集改归入口；复用既有 openMove/MoveToSlotDialog，不新增常驻按钮、不新增写路径
enforced-by: 判据先行；入口只在主版本展开态渲染；同一能力主备两处都走 openMove 唯一写路径
ref: git-bug BUG-1259(1dbe583)（曾声称落地 episode-source-reingest 但当前代码已完全消失）；BUG-771（备用源 episode-source-move）；BUG-1166；docs/design/specs/feature-media-sources.md
---

# 主版本改归剧集（功能设计书）

## 0. 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| PR1 | 「主版本无法拆除」不是能力缺失：后端 `move_item_to_slot` 与前端 `openMove` / `MoveToSlotDialog` 已具备跨剧集迁移；缺口只在主版本卡没有入口 | 本文 §1 / §3 | 2026-12-09 用户报「之前 A 剧集错误放入 B 剧集，当前流程没有弥补方案」 |
| PR2 | **不新增常驻按钮**：入口放主版本展开态第三行动作区（与 `SourceFunctionMarks`、TG 跳转同行），折叠态只留 L1 信息与「预览/展开」 | 本文 §3 / §5 | 用户「功能按钮需要整理下，感觉按钮越来越多了」；同意「常驻 → 展开区 → 二级菜单」 |
| PR3 | **不新增写路径**：主版本与备用源两处都调 `openMove([itemId])`，复用同一目标剧集/季/集弹窗与 `moveItemToSlot`；只改归属/槽位，不写标题、不写 contentType、不重下字节 | 本文 §4 | BUG-1166 已定「唯一入口 = 确认弹窗 → moveItemToSlot」 |
| PR4 | 旧 `episode-source-reingest`（BUG-1259 声称已落）在当前代码与规格台账中已完全消失；本轮不以「恢复旧 testid」为目标，改为复用现存的 `episode-source-move` 语义与写路径 | 本文 §6 | 2026-12-09 全仓核查：`SeriesDetail.tsx` 零 `reingest` 命中，TG 面仍有但媒体库详情面没有 |

## 1. 问题

剧集详情右栏主版本卡的第三行动作区（`episode-source-primary-actions`）只有功能标记与 TG 定位/浏览器跳转；
备用源行却有「移到指定集」（`episode-source-move` → `openMove([s.itemId])`）。用户把 A 剧集的主版本误归到 B 剧集后，
在详情来源面无就地弥补出口——能力在后端与前端弹窗里都在，只是主版本卡没有挂上去。

BUG-1259 曾在 git-bug 评论里声称已落 `episode-source-reingest`，但当前 `SeriesDetail.tsx` 与
`feature-media-sources.md` 对该入口零命中：这是「声称完成但入口消失」的实证，不是文档措辞问题。

## 2. 不改的东西

- 不改后端 `move_item_to_slot` / `moveItemToSlot` API。
- 不改备用源既有 `episode-source-move` 按钮与其位置。
- 不新增 i18n key：复用 `media.episode.moveToSlot` 与 `media.series.moveSlotHint`。
- 不改 `SourceFunctionMarks`、TG 跳转、浏览器打开等既有动作。
- 不把入口挂到顶部常驻动作条（避免按钮继续增加）。

## 3. 入口判据

| 项 | 值 |
|---|---|
| 位置 | 主版本卡第三行动作区 `episode-source-primary-actions`（`primarySourceOpen === true` 才渲染） |
| testid | `episode-source-primary-move` |
| 文案 | `t('media.episode.moveToSlot')`（与备用源一致） |
| title | `t('media.series.moveSlotHint')` |
| 点击 | `openMove([cur.itemId])` |
| 折叠态 | 不渲染该按钮，也不渲染整个第三行动作区（既有门控保持不变） |

## 4. 写路径

```
主版本卡「移到指定集」 ─┐
                        ├─ openMove([itemId]) → MoveToSlotDialog → moveItemToSlot(id, seriesId, epNo, season)
备用源行「移到指定集」 ─┘
```

`openMove` 内部既有 kind 校验（非 video 拒绝、未知 id 回查 `getMediaItem`）保持原样；
提交体仍只含目标归属，不含标题/内容类型/字节。

## 5. 按钮收敛

- 常驻层：主版本卡只保留 L1 身份与「预览 / 展开」；顶部动作条不增加按钮。
- 展开层：功能标记、改归剧集、TG 定位、浏览器打开同处第三行动作区。
- 二级层：目标剧集/季/集确认在既有 `MoveToSlotDialog`，不另建弹窗。

## 6. 防止决策

1. 不用「摘除主版本」造一个空槽的新写路径：本单只解决「错归到别的剧集」，改归一步到位。
2. 不恢复 `episode-source-reingest` 这个已消失的 testid：它绑定的是 TG by-refs 重入库语义，与跨剧集改归不同；混用会让两套写路径并存。
3. 不给主版本卡加「移除」按钮：摘除备用源已有 `episode-source-detach`，主版本摘除会留下无主集，超出本单范围。
4. 不把入口上提到全局工具条：按钮已经过多，新增常驻入口违反 PR2。

## 7. 验收判据

- L2 静态：主版本展开区含 `episode-source-primary-move`；其 onClick 为 `openMove([cur.itemId])`；
  两处 move 按钮共用 `openMove`；文案复用既有 key；折叠态动作区仍受 `primarySourceOpen` 门控；顶部常驻动作条未新增。
- L3 反向：删主版本入口 / 改成本地假写 / 解掉展开门控 / 新增 i18n key，对应判据必须 FAIL + exit 1。
- L5 真浏览器 DOM：展开主版本卡后改归按钮可见且可点；点击后目标弹窗出现；折叠态零该按钮。
- 判据脚本：`tauri-shell/verify/verify_bug1259_primary_source_relocate.cjs`，登记 `MANIFEST.md`。

## 8. 单源移动的作用域明示（BUG-1358，2026-12-12）

**用户报障**：「单个视频移动集,会变成集全部视频迁移」。

**已核实事实**：写路径本身只处理一个 item——主版本入口 `openMove([cur.itemId])`、备用源入口 `openMove([s.itemId])` 都只传一个 id，后端 `move_item_in_tx()` 一次只改这一个 item 的挂位。用户看到的「整集迁移」来自两项**连带后果**：移走主条目时 `vacate_primary_after_move()` 让原集主位由备用源继任；无备用而删幽灵集行时 `remove_episode_if_orphan()` 把该集挂图随迁到目标集（BUG-956 既有裁定，防内容不可达）。旧的移动确认弹窗只显示「共 N 个来源」一个计数，既不列出移动的是哪条，也不说明这两项后果，用户无法把所见与所点对齐。

**契约**：
1. 两个单源入口保持不变，仍各只传一个 itemId；批量入口仍按 `pickedEp` 映射每集**主源**，不把备用源算进来。
2. 移动确认弹窗新增可核对来源清单（`series-move-source-list` / `series-move-source-item`），标签从 `detail.episodes` 主条目与其 `sources` 现查；查不到只显示裸 id，不猜标题。
3. 新增作用域徽标 `series-move-scope`：单源＝「只移动这 1 个视频；本集其他备用来源不会被移走」；批量＝「移动 N 集的主视频；各集备用来源不会被移走」。
4. 仅当「单源且被移的是当前聚焦集主条目」时，按事实显示两项后果提示：`series-move-succession-hint`（有备用源才显示）与 `series-move-image-hint`（有挂图才显示）。无备用/无挂图时不出现对应提示，不用空话占位。
5. **不改后端语义**：`move_item_to_slot` 的事务、备用继任与挂图随迁全部保留；不删备用源、不改标题/内容类型/字节，不新增写路径或状态字段。
6. 本节 supersede §2「不新增 i18n key」：新增 5 个键（`moveSlotScopeSingle/Batch/SourceLine/SuccessionHint/ImageHint`），中英双语同时落。

**判据**：`tauri-shell/verify/verify_bug1358_single_source_move_scope.cjs` 静态 S1–S6 + 牙齿 5 组（删清单 / 删 scope / 删继任提示 / 删挂图提示 / 单源入口换成整集 itemIds）必红且 exit 1；常态 6/6、teeth 11/11。

| 节点 | 结论 | 落点 | 触发原话 |
|---|---|---|---|
| PR5 | 单源入口写路径不变；缺口在确认面——弹窗必须逐条列出将移动来源，并把主源移动的备用继任/挂图随迁明示在确认之前。不推翻 BUG-956 的挂图随迁裁定 | 本文 §8 | 2026-12-12「单个视频移动集,会变成集全部视频迁移」|
