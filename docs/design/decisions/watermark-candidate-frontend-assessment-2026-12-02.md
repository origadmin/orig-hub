---
status: draft
topic: media-library
module: shell
date: 2026-12-02
decided-by: —
decided-at: —
landed-in: —
superseded-by: —
scope: BUG-1230 前端评估：候选面板 / 设置阈值入口 / 来源行功能标记入口；本轮只评估不改代码
enforced-by: 前端任何改动须另立 BUG + 规格先行；入口登记 `docs/standards/ui-entries.md`
ref: BUG-1230(2327de3)；BUG-1085(7dc9d68)；BUG-1198；评估档 `watermark-detection-plugin-assessment-2026-12-02.md` §4.1/§4.3
---

# 水印候选前端入口评估（只评估，不改代码）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `WM4` | 来源行写死标脏按钮改为「多配置功能标记」入口，复用 `media_tag` | 本文件 §3；`SeriesDetail.tsx:2007,4925` | 2026-12-02「多配置功能标记(√)」 |
| `WM7` | 范围拍板＝**完整多配置功能标记**：标原厂 1 / 标脏 2 / 清除 + 自定义 `media_tag` 多选，主备同口径；`watermarkVerdict` 三态保留做筛选真源、与 tag 正交；基座复用 `media_tag` 不另建表。§3/§7 待拍板转 decided，另立 BUG-1254（`0aed19d`），规格先行 | 本文件 §3 / §7；`docs/design/specs/feature-watermark-function-marks.md`；git-bug BUG-1254 | 2026-12-03 用户验收 NG「仍然存在之前提出的多状态标记未实现问题」，范围二选一回答「完整多配置功能标记」 |
| `WM6` | 候选列表化供人工筛选；原厂/第三方判定权在人 | 本文件 §2；决策档 §4.3 | 2026-12-02 用户判据 |
| `M16` | 文件管理零需求、零功能；所有入口只在媒体库 | 本文件 §1 边界 | 2026-12-02 用户裁定 |

## 1. 边界（先声明不做什么）

- 本轮**零前端代码改动**，不改 tsx / i18n / 判据 / ui-entries。
- 所有入口只在**媒体库**（M16），文件管理页零入口。
- 本文件是评估，不是授权；每条落地都要另立 BUG + 规格。

## 2. 候选面板（主入口）

- **落点**：媒体库详情 `SeriesDetail.tsx` 的 `series-preview-frames` 按钮（`:2971-2984`）旁增加「水印检测」入口；面板形态复用现有详情浮层（非模态，BUG-701）。
- **内容**：按 `spanSec` 倒序列候选——文字、位置、首次秒、末次秒、持续秒、覆盖率、抽样缩略图（来自 `/sprite/frame/:index`）。
- **操作**：每条「原厂(1) / 第三方脏(2) / 忽略」三选一；前两者写 `PATCH .../watermark/candidates/:cid`（`{verdict:1|2}`，同时写 item 判定），忽略写 `DELETE .../candidates/:cid`（候选表记 3，不写 item）。同类文字批量沿用同一端点。
- **标准对齐**：按钮 `h-7`（`style.md` 刻度）、徽标沿用 `watermarkVerdictBadge`（`SeriesDetail.tsx:137-158`）、字体 ≥12px、命中区整行可点（BUG-327）。
- **testid 建议**：`watermark-detect-open` / `watermark-candidate-row` / `watermark-candidate-decide-original|dirty|ignore`。
- **待拍板**：浮层挂在详情右栏还是预览帧弹层内；入口是否需「无雪碧图 ⇒ 先生成」引导。

## 3. 来源行功能标记入口（WM4 的前端落点）

- **落点**：替换 `episode-source-mark-dirty`（`SeriesDetail.tsx:4925` 主行 / `:5196` 备用源）写死按钮。
- **形态**：就地「功能标记」按钮 → 展开多选（原厂 1 / 第三方脏 2 / 自定义 `media_tag`），主备同口径（BUG-1184 继承）。
- **关键**：`markSourceWatermark()`（`:2007`）当前只传 0/2，标不了原厂(1)——这是「功能缺失」的字面证据，改造必须补齐三态 + 自定义 tag。
- **与候选面板关系**：候选面板是「检测 → 裁定」主流程；来源行入口是「人工直接标」的补充，二者写同一个 `watermarkVerdict`，不互相替代。
- **已拍板（WM7，2026-12-03）**：基座＝现成 `media_tag`，不另建表；范围＝**完整三态 + 自定义 tag**（不是只补标原厂）。理由：用户 12-03 验收 NG「多状态标记未实现」后在两选项中明确选「完整多配置功能标记」。另立 BUG-1254、规格先行，不并入 BUG-1230。

## 4. 设置页阈值入口

- **落点**：`SettingsPanel.tsx` 现有 `SectionCard` 体系（如 `settings-episode-patterns` 在 `:2294`），新增「水印检测」卡，放 `T_min` / `C_min` / 最小文字长度三个输入框。
- **语义**：缺省显示内置值（30 / 0.6 / 2）；用户改动写入配置层；有内置值时输入框可空＝沿用（沿用 TG 凭证那套 `source` 语义，BUG-1095）。
- **待拍板**：阈值是否暴露给用户（还是固定常量不进设置）；若暴露，改阈值后是否对已落候选重算（建议不重算，只对下次检测生效）。

## 5. 与批量筛选的关系

- 媒体库全域工具条的内容源标记筛选（`media-watermark-verdict-select`，M16）**零改动**；候选裁定写 `watermarkVerdict` 后自然进筛选结果。
- 批量条 `items-mark-original` / `items-mark-dirty`（`MediaLibraryPanel.tsx:2751/2769`）保留，与候选面板独立。

## 6. 验收方向（落地时）

- 每个 testid 先在 `docs/standards/ui-entries.md` 登记（P8/P9 门禁），再写判据。
- 几何判据：按钮 ≥36px、复选框 ≥16px、正文 ≥13px、整行可点；反向证伪必须 FAIL。
- 真机 dev 5180 功能闸 + release 终验；沙箱不跑 WebView2 GUI。

## 7. 交付状态

本文件为评估，**本轮未改前端代码**。三项待拍板现状：§3 基座与范围已于 2026-12-03 拍板（WM7，另立 BUG-1254 + 规格 `feature-watermark-function-marks.md` 后动工）；§2 候选面板浮层落点、§4 阈值是否暴露仍待拍板，不属于 BUG-1254 范围，不得借本单顺手实现。
