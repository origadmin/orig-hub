---
status: draft
topic: ux
module: shell
date: 2026-12-22
created: 2026-12-22
scope: 2026-12-22 bin 验收四条复报（空收集 / 错误视频在播放列表 / 横屏缩小化 / 下一部无法切换）；含三视角根因归一与方案；不含 bin 交付
---

# bin 验收四条复报：三视角评估与整体方案（2026-12-22）

## 触发

用户 bin（`f0fad1d4`）验收报四条，均为已修 BUG 的二次 NG：

1. 「仍然存在空收集」（BUG-1391，图1 剧集条 `5/76 条`）
2. 「错误视频仍然在播放列表」（BUG-1394，图2 `神王：淫座 S1E3 · E3-10:08 · 不在播放列表`）
3. 「竖屏视频1→横屏视频2，顺序播放，横屏视频被缩小化」（新，BUG-1396）
4. 「缩小化视频点击下一部无法切换」（新，BUG-1396）

命中 `multi-review.md` T1（二次 NG：1391/1394 已判 fixed 但用户二次报）与 T3（判据假绿：BUG-1391 判据未覆盖关键词 chip、BUG-1394 判据只查播放序列未查右栏列表）。

## 多视角评估结论

### 视角一：领域设计（根因的技术语义）

四条不是一个根因，而是「统计/播放/画面盒子三条派生链各自有未覆盖的过滤维度」：

- **空收集**：`resolveFilterCounts` 的 scope 施加了 `showNoMediaUnits`/`episodeChip`/`onlyRegistered`/`onlyMissing`，唯独漏了 `effectiveChips`（关键词 chip + 草稿）。`data-total=scope` 停在全量 76，`data-visible` 经 chip 收敛到 5 ⇒ 同一工具行两个口径。
- **错误视频在播放列表**：`SeriesDetail.mainEps` 已用 `aggregateEpisodeSlots` 聚合后过滤 main，但 `MediaViewer` 右栏 `EpisodeList` 仍直吃 `detail.episodes`（全量含 pt）。真栈 `series/1541` E3 有 main(item4707,1574s) + pt(item4476,608s=10:08)，截图「10:08」精确命中 pt 源。
- **横屏缩小化**：`videoBox` effect 只依赖 `[videoAspect]`，而 aspect 靠 `onLoadedMetadata`。A/B 双槽预载时横屏集在 idle 槽已加载完 metadata，切 active 后事件不再触发，aspect 停在竖屏值，盒子沿用竖屏窄盒。
- **下一部无法切换**：静态取证推翻初判。`mode = modeOf(cur.kind)`、`group = items.filter(modeOf === mode)`，故 `cur` 必在 `group` 内、`posInGroup ≥ 0` 恒成立，`posInGroup=-1` 不可能；`canNext=false` 仅当 `cur` 为组末项。控制条「下一部」在 videoBox 之外的控制条内，不受缩放盒影响；换源链 `src`→`setActiveSrc` 正常。真栈实测（1541，S1E1→S1E2）：`player-next` 在播放中途 `disabled=false`，点击后活动 video src 由 item4191 切到 item4707、右栏高亮前进 ⇒ 当前代码下「下一部」可正常切换。用户报的「缩小化后无法切换」的触发态（横屏被塞进竖屏窄盒）已由第 3 条缩放修复消除；本条不另改产品代码，补真栈判据锁定。

### 视角二：规则/契约（单一真相源）

- 统计读数已有唯一真源 `filterCounts.ts`，但输入契约 `CountInput` 缺 `keywordChips` 字段 ⇒ 真源的输入不完整，下游再正确也漏算。
- 分集身份已有唯一真源 `episodeSlot.ts::aggregateEpisodeSlots`，`SeriesDetail` 消费了，`MediaViewer` 右栏没消费 ⇒ 同一「集」在两个出口定义不同（一个过滤 pt、一个不过滤）。
- 视频盒子比例与 `videoAspect` 本应同源，旧实现让 aspect 由事件驱动、盒子由 effect 驱动，两者在热接管路径解耦。

### 视角三：验收判据（假绿定位）

- `verify_tg_filter_count_source.cjs` 只测 episodeChip/registered/missing，从未注入关键词 chip ⇒ 空收集漏检。
- `verify_bug1356_main_only_playlist.cjs` 只测播放序列 `playableEpisodes`，从未测右栏 EpisodeList 的数据源 ⇒ pt 行漏检。
- 无 `videoBox` 换片比例判据 ⇒ 横屏缩小化漏检。
- 无「下一部」切换判据 ⇒ 第 4 条无自动化证据。本批新增 `verify_bug1396_next_episode.cjs`：静态 5/5 + 牙齿 T1/T2 7/7 + `--live` 真栈 8/8（R1 播放中途可点、R2 src 切换、R3 item id 前进，实测 4191→4707）。
- 本批新增四条判据均带反向牙齿：改回旧实现必红（1396 缩放 7/7、1396 下一部 7/7、1394侧栏 6/6、1391chip 6/6），并对 filterCounts 做纯函数真跑（scope 2→1→0）。

## 根因归一

三条派生链各有一个「未纳入真源输入的过滤/同步维度」：统计链漏 keywordChips、选集链漏 MediaViewer 右栏、画面链漏 activeSrc 换片重算。共同结构是**真源已存在但并非所有消费点都接入**。根治方向：把每个真源的输入/消费点补齐，而非新增第四套派生。

## 整体方案

- 领域：`filterCounts.ts` 加 `keywordChips` 并在 scope 施加；`MediaViewer` 右栏改消费 `aggregateEpisodeSlots` 的 main 主条目；`VideoPlayer` 的 videoBox effect 依赖 `activeSrc` 且 compute 内同步 aspect。
- 契约：三处真源输入补字段（CountInput.keywordChips / CountMemberLike.caption），不新建契约。
- 判据：四条新判据（1391chip / 1394侧栏 / 1396缩放 / 1396下一部）+ 牙齿 + 纯函数真跑 + 真栈 CDP；回归 BUG-1391/1392/1356/1394 既有判据。
- 文档：本评审档 + git-bug 回填（1391/1394 复报评论、1396 新建）。

## 待拍板项

| 选项 | 内容 | 取舍 | 推荐 |
|---|---|---|---|
| A | 本批三处最小差异修复 + 三判据，出 bin 后用户验收四条 | 覆盖全部报障，改动集中在三条派生链的输入/消费点，回归风险低 | **推荐** |
| B | 只修判据不改代码，等用户进一步明确「空收集」语义 | 零产品改动，但四条现象仍在，用户验收仍 NG | 不推荐 |
| C | 重构三条派生链为统一选择器框架 | 结构更彻底，但改动面大、二次 NG 风险高 | 不推荐 |

请求：按 A 出 bin 验收；若「空收集」另有语义（非统计口径分裂），请在验收时指出。
