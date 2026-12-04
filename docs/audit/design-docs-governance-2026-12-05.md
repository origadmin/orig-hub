# 设计文档治理审计（2026-12-05）

> 触发：用户 2026-12-05「docs下面整理好了吗? 大量脱离BUG的设计,还有未完成,未计划的.」
> 上一轮审计被后续 BUG 处理打断，未落地；本轮补做并给出**可复跑判定**。
> 本档只做核对与分类，不另开需求。缺陷以 git-bug 为准，本档不登记缺陷。

## 1. 判定口径

| 类别 | 判据 | 处置 |
|---|---|---|
| 硬脱管 | `check-docs.py` C1a/C1c/C1d/C3 FAIL | 当场修（只改 front-matter，不改正文，§2.4 / BUG-082） |
| 无 status | 无 front-matter | doc-first §2.2 默认 `draft`，**不是脱管**，不需补标 |
| 未完成/未计划标记 | 正文含「未实现/待办/TODO」等 | 区分历史档 / 裁定档 / 受控待办 / 真活项 |
| 真活项 | 已裁定、明确未落地、零 BUG 引用、非受控待办 | 入 git-bug |

**「未完成」不等于「缺陷」**：设计分析档天然记录未实现项；只有「已拍板要做、无人跟踪、无人认领」才算脱管。

## 2. 分母

`docs/design/` 共 **156** 份 md：`draft` 81 / `decided` 50 / `implemented` 5 / `superseded` 4 /
无 status 13 / 非法枚举 3（`model-proposed` / `superseded-input` / `blocked`）。

## 3. 本轮修复（11 项硬 FAIL → 0）

| 文档 | 原问题 | 修复 |
|---|---|---|
| `architecture/three-download-modules-flow-analysis.md` | status=`model-proposed`、module=`engine+shell+plugin` 非法 | → `decided` / `engine+shell`（用户裁定 C：输入档保留，暂停实现，接手在 BUG-1186） |
| `decisions/download-integrity-verification-2026-11-13.md` | decided 22 天未落地 | `landed-in` 回填 BUG-949 作废裁定（2026-11-16 用户裁定，见该 BUG 评论） |
| `decisions/download-unification-evaluation-2026-11-25.md` | status=`superseded-input` 非法 + C1d 缺 `decided-at`、`superseded-by` 带括注 | → `superseded`，补 `decided-at: 2026-11-26`，`superseded-by` 改纯路径 |
| `decisions/playback-delivery-choice-2026-11-09.md` | decided 26 天未落地 | `landed-in` 回填承接档 `ohc-format.md §2–§4` + `feature-ohc.md` |
| `decisions/process-lifecycle-containerization-assessment-2026-12-05.md` | topic=`architecture`、module=`engine+shell+plugin` 非法 + C3 索引缺行 | → `deployment` / `engine+shell`，`--fix` 刷新索引 |
| `decisions/tg-db-capability-and-plugin-security-review-2026-11-26.md` | topic=`tg-db-and-plugin-security` 非法 | → `tg` |
| `specs/download-unified-view-implementation-2026-11-25.md` | status=`blocked` 非法 | → `draft`（暂停实现，接手在 BUG-1186） |
| `specs/plugin-ingest-host-owned-write-2026-11-26.md` | topic=`plugin-ingest` 非法 | → `governance` |

索引块由 `check-docs.py --fix` 统一刷新（`docs/README.md` 机器块，人工章节未动）。

## 4. 分类判定

### 4.1 13 份无 status（非脱管）
`docs/design/INDEX.md` + `module-restructure-2026-10-13/` 12 份。按 doc-first §2.2 一律视为
`draft`（从未裁定、从未落地）；该规划包的实施项已由 BUG-298~303 跟踪并 CLOSED，**无需补标**。

### 4.2 58 份「未完成/未计划」标记（分类后无真活项）
- **历史分析/评估档**：`telegram-cache-storage-redesign.md`、`ingest-pipeline-assessment.md` 等，状态 `draft`，本就是分析记录。
- **裁定档**：`download-integrity-verification`（BUG-949 已 2026-11-16 作废）、`playback-delivery-choice`（结论已由 `ohc-format.md` 承接）、三份下载统一档（BUG-1186 仍 OPEN，暂停实现）。
- **受控待办**：`plugin-packaging.md` 唯一 `decided + landed-in: 待实现 + 零 BUG 引用`。实测 `scripts/pack_plugin.py` 已存在，T1–T3/T5 已完成，仅 T4「hub 真安装端点验」待跑；规格 §9 明确「需用户点名开始实现」⇒ **受控待办，不新建 BUG**。
- **已知边界登记**：`dev-efficiency.md` 明写「诚实登记，不铺成待办」。

### 4.3 真活项
**0 项**。无「已裁定未落地 + 零 BUG 引用 + 非受控待办」条目。

## 5. 验收（可复跑）

```bash
python scripts/check-docs.py                 # OK - design=143 (fail=0 warn=18 skip=2)
python scripts/verify_doc_first.py           # PASS 9/9（反例必败 + 正例零报错）
```

- 18 WARN 是历史档 C5 格式缺陷（缺「请求/设计锚点」等），不影响状态判定与执行，**不在本轮范围**。
- 门禁有牙已由 `verify_doc_first.py` 9/9 反向证伪证明（V3 造陈旧未落地必 FAIL、V4 造非法 status 必 FAIL）。

## 6. 结论

「大量脱离 BUG 的设计 / 未完成 / 未计划」在**状态字段层面**确实存在（11 项硬 FAIL），本轮已清零；
在**缺陷层面**未发现真脱管活项——未完成项均归属历史档、裁定档或受控待办，且各有 BUG 或规格承接。
后续新增设计档如再出现非法枚举或已裁定未落地，C1a/C1c 会在提交前拦下。
