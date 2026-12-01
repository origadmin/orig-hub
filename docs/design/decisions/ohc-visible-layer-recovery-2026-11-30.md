---
status: decided
date: 2026-11-30
topic: delivery
module: engine+shell
decided-by: 用户（2026-11-30「批准」——批准按方案评审顺序出方案并推进）
decided-at: 2026-11-30
landed-in: 本文定方案；产品代码落地见各 BUG 的提交锚点
superseded-by: —
scope: 修复 OHC 用户可见层三缺口（详情归属标记 / 打包设置 / 完成定义失守），定两个决策点方案与回归面，不推翻 schema=3 字节真源
enforced-by: 改 SeriesDetail.tsx / CollectionPackDialog.tsx / routes.rs::create_ohc / schema.rs 前先对齐本文 §3–§5
ref: docs/standards/design-doc-standard.md §4；docs/standards/ohc-format.md；docs/design/decisions/ohc-design-freeze-review-2026-11-27.md；docs/rules/bug-lifecycle.md
---

# OHC 用户可见层补救方案（2026-11-30）

## 0. 触发与事实

用户 2026-11-30：「现在进行 OHC 测试，带 OHC 的视频详情页面最好有标记……打包为单文件合集（.ohc）中提的 BUG 仍然没修复，码流等等设置毫无任何处置，第 N 次提出了……大量提出的 BUG 被遗漏、无视。不管有没有解决问题，我必须知道你做了。」

取证三事实（详见 BUG-1208/1209/1210 note）：
1. 126 条 git-bug 中零条 OHC 打包设置/详情标记条目——诉求从未进事实源。
2. BUG-1196 挂 `stage:完成`，但 M4 只交付字节层，自述「O06 UI 未实现」——完成定义失守致缺口无人跟踪。
3. 剧集详情页「打包为单文件合集」按钮走 `CollectionPackDialog → createCollectionJob`（旧 OHC1 切片作业），**未接** schema=3 的 `createOhc`；两条链路并存，用户点的入口与 AI 修的字节层从未对齐。

## 1. 目标 / 非目标

- **目标**：让"这条视频是否已打包进 .ohc"有可查事实并在详情页可见；让打包设置字段能到达后端；把所有缺口纳入事实源跟踪。
- **非目标**（本轮不碰）：B04 插入、O05 跨合集列表、L1/L2 降级；schema=3 字节语义（改字节须升 schema=4）；旧 OHC1 链路退役（另案）。

## 2. 决策点一：归属事实出口

| 方案 | 做法 | 优点 | 代价 / 回归面 | 裁定 |
|---|---|---|---|---|
| A 新表 `media_ohc_membership(item_id, ohc_id, episode_index)` | `create_ohc` 成功后写一行；详情/列表出口 join | 不改 media_item 主表、无 ALTER 迁移；一条源可属多个合集（BUG-702 多来源事实） | 新增表须进 `MEDIA_TABLES` 白名单 + 两处 DDL 同步；join 改出口查询 | **采纳** |
| B media_item 增列 `packed_ohc` | ALTER 加一列存 ohc id | 出口不改查询 | 一条源只能属一个合集（与多来源冲突）；ALTER 历史库迁移有风险；污染主表 | 否 |

**采纳 A 的理由**：归属是"多对多"事实（一条源可被打包进不同合集），新表是唯一能无歧义表达的结构；且避开 ALTER 历史升级链（schema.rs 明确"增量迁移仍留 media.rs，改动等于碰用户数据"）。

## 3. 决策点二：打包入口与设置

| 方案 | 做法 | 优点 | 代价 / 回归面 | 裁定 |
|---|---|---|---|---|
| A 旧链路升级 | 给 `createCollectionJob` 加设置字段 | 改动小 | 旧 OHC1 容器与 schema=3 真源背离，继续维护两套格式，违背"唯一真源" | 否 |
| B 收敛到 schema=3，本轮补设置出口 | `createOhc` 请求体 `CreateOhcReq` 加作业参数（format/清晰度/码流/预设）；UI 从对话框传字段并 stub 断言到达后端；**字节层仍按 M13 原样复制实测值**（目标参数不进文件） | 与字节真源一致；设置为作业输入不改 schema；符合冻结档 §2「预设不进文件、:+72–79 保留」 | 前端对话框与后端请求体同步改；需 wire 捕获验收 | **采纳** |
| C 链路完全合并 | 把 `CollectionPackDialog` 整体切到 `createOhc` | 单一入口 | 涉及退役旧 OHC1、动播放路径，超出本轮范围，另案 | 否（另案） |

**采纳 B 的理由**：用户要的是"设置不再无处置"——最小可靠闭环是设置字段真实到达后端并被记录在作业层，同时不破坏 schema=3 字节契约。链路合并（C）另案，避免一次改动同时碰字节真源、播放路径与 UI（拆东墙补西墙的教训）。

## 4. 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| V1 | 三缺口建档 + BUG-1196 阶段回退（完成定义纠错） | BUG-1208/1209/1210、BUG-1196 note | 用户「第 N 次提出……必须知道你做了」 |
| V2 | 归属出口采纳新表（多对多、避开 ALTER） | 本文 §2 | 方案评审 |
| V3 | 打包设置采纳"收敛 schema=3 + 作业参数出口"，链路完全合并另案 | 本文 §3 | 方案评审 |

## 5. 落地批次

1. 后端：新增归属表 + 双 DDL 同步 + `create_ohc` 写归属 + 出口带 `packedOhc`；`cargo test -p orig-media --lib`。
2. 前端：`MediaItem` 加字段；详情页徽标渲染（同类样式，无红框）；`CollectionPackDialog` 接 schema=3 设置字段。
3. 验收：真栈 wire 捕获 + 反向判红 + 真实截图；tsc + check-delivery；bin 对账。
