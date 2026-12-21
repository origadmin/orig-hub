---
status: decided
topic: media-episode
module: shell
date: 2026-12-22
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 主理人 2026-12-22 裁定「各自源->预览->播放,没有任何弹窗需求」，推翻 BUG-1069 的「多源点预览弹选择层」
decided-at: 2026-12-22
landed-in: tauri-shell/src/components/media/SeriesDetail.tsx；tauri-shell/verify/verify_episode_source_preview_direct.cjs；tauri-shell/verify/verify_bug1069_1071_media_detail.cjs；docs/standards/ui-entries.md；docs/standards/ui-entry-baseline.txt
scope: 剧集详情来源区各源「预览」动作的一致性：主版本 / 备用源 / 拆分对话框各自预览直接播放，零确认弹窗；推翻 BUG-1069 并入预览的多来源选择层，不改重缓存来源选择（sourcePick）
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、tauri-shell/verify/verify_episode_source_preview_direct.cjs
ref: git-bug BUG-1395 5fc78dc、BUG-1069 9fe16e8、BUG-497 6d8abcc；docs/standards/ui-entries.md；docs/design/specs/feature-media-sources.md
created: 2026-12-22
---

# 各自源预览直接播放：弹窗逻辑溯源与预览动作冲突裁定（2026-12-22）

> 用户原话：
> 「预览->仍然弹出错误确认框,无直接播放. 各自源->预览->播放,没有任何弹窗需求,弹窗的错误逻辑如何加入的,为什么加入? 加入逻辑是什么? 导致了->冲突点,异常点->预览动作不一致,预览动作冲突.」
>
> 用户定性：**预览动作不一致、预览动作冲突** ⇒ 命中 `multi-review.md` T2（整体设计裁定：推翻已 CLOSED 的 BUG-1069 定稿）。三视角独立评审，判据先行。

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T2 整体设计裁定（推翻 BUG-1069 的「多源点预览弹选择层」） |
| 用户原话 | 「预览->仍然弹出错误确认框,无直接播放. 各自源->预览->播放,没有任何弹窗需求…预览动作不一致,预览动作冲突」 |
| 截图现场 | 弹窗标题「选择缓存来源」，两条内容 `05db19c093d2 主版本`、`004af528b93d TG --100255785894:140277`，右下角「取消」；点主版本行「预览」后弹出而非直接播放 |
| 弹窗加入链 | BUG-497（`6d8abcc` / `25585280`）引入 `browsePickOpen` 与 `episode-source-browse-picker`；BUG-1069（`9fe16e8` / `00533a23`）删除 `episode-source-browse`，把多来源选择并入「预览」 |
| 取证落点 | `SeriesDetail.tsx:1605 browseSourceItem`、`:1611 browsePickOpen`、`:5080 episode-source-preview`、`:5375 episode-source-preview-alt`、`:6427 series-split-source-preview`、`:6158 browse-picker 弹窗`；`MediaLibraryPanel.tsx:1514 previewSourceItem`；`verify_bug1069_1071_media_detail.cjs:68 S3`；`ui-entries.md:357-358`、`ui-entry-baseline.txt:241-242` |
| 查重结论 | 无同主题 OPEN 实体；相关 CLOSED：BUG-497（来源区浏览入口）、BUG-1069（预览合并弹窗）、BUG-523（逐源预览入口）、BUG-593/675（单条只留预览+收起）、BUG-1259（查看类动作不进更多操作） |

### 1.1 用户四问的逐项事实回答

| 用户问 | 事实答案（代码 / 提交落点） |
|---|---|
| 弹窗的错误逻辑**如何加入** | 分两步：① BUG-497（`25585280`）引入 `browsePickOpen` 状态机与 `episode-source-browse-picker` 弹窗，当时「预览」按钮直调 `onPreviewSource(cur.itemId)`、第二颗「浏览/播放」（`episode-source-browse`）才在多来源时弹选择层；② BUG-1069（`00533a23`）删除「浏览/播放」，把 `altSources.length > 0 ? setBrowsePickOpen(true) : browseSourceItem(cur.itemId)` 搬进「预览」按钮 |
| **为什么加入** | BUG-1069 判据「媒体库详情预览浏览播放按钮语义与单条规则违规」：折叠态 L1 出现「预览 + 浏览/播放 + 收起」三颗按钮，违反 BUG-593/675「单条只留 预览 + 收起」的强制规则。为消掉重复按钮，把「多来源选择」能力并入预览 —— 理由是**按钮数量合规**，不是「预览需要选择弹窗」 |
| **加入逻辑是什么** | `SeriesDetail.tsx` 主版本预览按钮：`altSources.length > 0 ? setBrowsePickOpen(true) : browseSourceItem(cur.itemId)`；弹窗 `browsePickOpen && cur` 列出主版本 + 各备用源（`fingerprintText` + `originLabelOf`），点选调 `browseSourceItem(c.itemId)`，只浏览不写主版本；`verify_bug1069_1071_media_detail.cjs` S3 把该分支钉成判据 |
| **导致了什么冲突点 / 异常点** | 同一个「预览」动作三处不一致：主版本行 `episode-source-preview`（:5080）有备用源时弹窗；备用源行 `episode-source-preview-alt`（:5375）与拆分对话框 `series-split-source-preview`（:6427）均直接 `props.onPreviewSource?.(s.itemId)` 播放。父层 `previewSourceItem(itemId)`（`MediaLibraryPanel.tsx:1514`）本就是按 itemId 直开查看器、零弹窗、零改主版本 ⇒ `browsePickOpen` 是多余的二次选择，且复用「选择缓存来源」标题与「只浏览」语义冲突（「选择缓存来源」实为重缓存 `sourcePick` 的标题） |

---

## 2. 多视角评估结论

### V1 领域设计（动作身份与输入）

- 「预览」是**作用于某一具体来源内容（itemId）的只读查看动作**，输入在用户点下那一刻就已由所在行确定：主版本行 → `cur.itemId`，备用源行 → `s.itemId`，拆分对话框源行 → `s.itemId`。再弹「选择要浏览的来源」等于丢弃已确定的输入让用户重选，是动作身份错位。
- 真正需要「多来源选择」的动作是**重新缓存**（`recacheEpisode` / `sourcePick`）：缓存动作作用于「这一集的可用来源坐标」，用户未指定具体源时才需要选；该弹窗（标题同为 `media.episode.pickSourceTitle`）必须保留，与预览弹窗严格区分。

### V2 规则/契约（单一真相源与 UI 入口）

- BUG-593/675「单条只留 预览 + 收起」约束的是**按钮数量**，不是「预览必须承接多来源选择」。把选择能力并入预览满足了按钮数，却制造了「同名动作不同行为」，违反动作一致性。
- `docs/standards/ui-entries.md:357-358` 与 `ui-entry-baseline.txt:241-242` 登记了 `episode-source-browse-picker` / `episode-source-browse-option` 两个弹窗入口，退役后须同步移除，否则 UI 入口门禁失真。
- `verify_bug1069_1071_media_detail.cjs` S3 把弹窗分支写成判据，用户裁定变更后必须同步改口径，否则「判据不随代码动」会变成「判据锁死已否方案」。

### V3 验收判据（verifier-first / 反假绿）

- 新建 `verify_episode_source_preview_direct.cjs`：S1 主版本预览直调 `browseSourceItem(cur.itemId)` 且无 `setBrowsePickOpen`；S2 备用源预览直播；S3 弹窗状态机与渲染彻底移除；S4 UI 入口登记与基线同步；S5 单来源预览无 `altSources` 分流；S6 BUG-1069 判据 S3 口径同步；W1 父层按 itemId 直开查看器；T 反向变异对真实源码片段双向切换（直播态 ⇔ 弹窗态）必红。
- 对修复前实现证红 `4 pass / 5 fail`（S1/S3/S4/S5/S6 红），修复后 `9 pass / 0 fail`。

---

## 3. 根因归一

**三视角共识的唯一根因：把「按钮数量合规」错误地实现成「把多来源选择弹窗并入预览」，使「预览」这一动作的主版本入口与备用源 / 拆分入口分裂为两种行为。**

- 主版本预览：有备用源 ⇒ 弹窗二次选择（BUG-1069 并入）；
- 备用源预览、拆分预览：直接 `onPreviewSource(itemId)` 播放；
- 三者项都叫「预览」，用户在同一界面得到不一致反馈 ⇒ 预览动作冲突。

根治不是再调弹窗文案或位置，而是让「预览」回归其单一语义：**点哪个源，直接播哪个源，零弹窗**；多来源选择只留在真正需要选坐标的「重新缓存」动作上。

---

## 4. 整体方案

### 4.1 实现层（最小 diff）
- `SeriesDetail.tsx` 主版本预览 `episode-source-preview` 的 `onClick` 改为 `() => browseSourceItem(cur.itemId)`，删注释中的 BUG-1069 并入逻辑。
- 删除 `browsePickOpen` state 与 `browsePickOpen && cur` 弹窗渲染块（原 `:6158-6202`）；`browseSourceItem` 注释更新为 BUG-1395 口径。
- 备用源预览 `episode-source-preview-alt`、拆分对话框 `series-split-source-preview` 保持直播不变。
- 重缓存 `sourcePick`（`recacheEpisode`）不动。

### 4.2 契约 / 登记层
- `docs/standards/ui-entries.md`、`ui-entry-baseline.txt` 移除两个退役弹窗入口。
- `verify_bug1069_1071_media_detail.cjs` S3 改为「预览直接播放」口径。

### 4.3 判据层
- `verify_episode_source_preview_direct.cjs`：先证红后复绿，含双向反向变异牙齿与 `--live` 真 DOM 位（未接线前 SKIP 不假绿）。

---

## 5. 待拍板项

| 选项 | 做什么 | 取舍 |
|---|---|---|
| **R-A（推荐，已裁定）** | 各自源预览直接播放，删除 `browsePickOpen` 弹窗与两个 UI 入口登记，同步修订 BUG-1069 判据 S3 | 一次消解预览动作不一致；重缓存的多来源选择不受影响；推翻 BUG-1069 的并入预览定稿 |
| R-B | 保留弹窗但只在主版本预览显示、改标题文案 | 仍存在「同名预览一处弹窗一处直播」冲突，未治根因 |
| R-C | 只修判据不改代码 | 用户当前卡住的「预览弹错误框」仍在，不予采纳 |

**用户已选 R-A**（「各自源->预览->播放,没有任何弹窗需求」），本档 `status: decided`。
