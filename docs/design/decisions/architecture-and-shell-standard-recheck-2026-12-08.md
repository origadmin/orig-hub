---
status: draft
topic: governance
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08 七点复报；组缺口块裁定移除并撤档）
decided-at: 2026-12-08
landed-in: 建档 BUG-1304 ~ BUG-1308；BUG-1306 组缺口撤档已实施并出 bin，动作条契约仍 OPEN
superseded-by: —
scope: 配置端点归口、底栏与后台任务控制面、剧集详情动作条与组缺口提示、TG 筛选命中口径、媒体库搜索入口的复核
enforced-by: 先补齐域→权威端点映射与任务能力矩阵，再改代码；所有新增判据按 docs/rules/verifier-first.md 分层，反向证伪必须 FAIL+exit1
ref: docs/design/decisions/module-restructure-2026-10-13/spec.md；docs/design/decisions/config-status-boundary-2026-12-03.md；docs/design/specs/shell-statusbar.md；docs/design/specs/feature-ingest.md；docs/design/specs/feature-tg.md；docs/design/specs/feature-media-library-visibility.md
---

# 配置 / 底栏 / 工具栏 / 筛选 / 搜索 复核（2026-12-08 七点复报）

> 触发（用户原话，2026-12-08）：
> 1. `/api/media/preview/settings 路径不对吧? 配置不是都入的config吗? 是不是还有其他更多这样的错误?`
> 2. `后台任务化 首先要做一点,底栏状态标准化. 功能,支持,状态,内容等等设计和实现.`
> 3. `这个内容是什么时候加的? 从来没看到这个需求…已经没有空间了还放这里.`
> 4. `这条工具栏里面,大量逻辑问题和功能问题. 每个按钮的逻辑链甚至没有正向设计通过.`
> 5. `整条下载工具栏有严重问题. 暂停和开始形同虚设,逻辑没有闭环,无法操控插件…`
> 6. `TG插件收集的筛选匹配好像有逻辑问题,文字没有任何符合的也会在筛选列表中.`
> 7. `手动输入和标签冲突重叠了…切换到收藏因为没有输入框完全无法操作了.`

本文只固化**复核结论与判据前置**；不等于实施完成。BUG-1304 ~ BUG-1308 是唯一缺陷事实来源，本文不替代 git-bug 状态。

## 1. 复核结论

| # | 结论 | 建档 |
|---|---|---|
| 1 | 旧设计允许「设置按域分区、各有权威端点」，并没有裁定所有配置必须塞进单一 `/api/config`；真正的破口是域→权威端点映射未落地、`api/configKeys.ts` 不存在、同一配置键是否两处可写无人把关。`/api/media/preview/settings` 要么迁入 config 分区，要么显式登记为 media 域权威端点 | BUG-1304 |
| 2 | 底栏规格已有读数清单和 §9「不新增 ffmpeg 逐进程明细」裁定，但没有任务能力矩阵（功能/支持/状态/内容）。顶部暂停/开始只由 `activeCount`/`hasPaused` 推导，daemon 对 TG 行直接 skipped，用户看不到 acted/skipped，因此「形同虚设」成立 | BUG-1305 |
| 3+4 | 组缺口提示 `series-gap-inline` 由 BUG-1276 / `ING-2` 落地，旧档有用户 2026-12-04「需要内容缺失标识」原话；本轮用户称「从来没看到这个需求」并要求不再占详情空间。用户已裁定 **移除并撤档**（Remove and retract），UI/文案/规格/入口/旧判据已撤且判据全绿。动作条则由多个历史 BUG 增量堆叠，缺逐按钮正向契约，仍 OPEN | BUG-1306（C3 已交付；C1/C2/C4 待办） |
| 5 | 下载工具栏的批量动词与真实能力不一致：`bulk_action` 只覆盖引擎任务，`actions_for(Cache)` 只给 cancel/retry；全局刷新由 BUG-505 定为唯一入口，但用户否定其无条件出现。必须在能力矩阵里重定「谁能被谁控制、刷新什么、反馈什么」 | BUG-1305 |
| 6 | `filter_messages_inner()` 组级分支只要求组内任一成员 `caption LIKE`，最终 SQL 把整组成员展开返回；前端把它们全部画成命中，完全没有匹配文字的成员无法解释为何出现 | BUG-1307 |
| 7 | `ContextBar.tsx` 只在 `lib-series` 挂 `FilesGlobalSearch`，`lib-favorites` 不挂；chips 塞在输入框 `leftAdornment` 内与输入文字同层争宽度 | BUG-1308 |

## 2. 与旧设计的关系

- **配置端点**：config-status-boundary 只管「配置 vs 状态」，module-restructure 明确「设置＝各域唯一编辑入口」。因此不能把 `/api/media/preview/settings` 直接判成「违反旧裁定」；应判成「域端点存在但治理映射缺失」。BUG-1252 继续管状态分离，BUG-1304 管域端点归口，两者不互相覆盖。
- **底栏**：shell-statusbar §9 只排除 ffmpeg 逐进程明细，不排除全局聚合或后台任务列表。BUG-1305 只填能力矩阵与动作闭环，不把逐条任务塞回 11px 底栏。
- **组缺口提示**：旧档与新诉求冲突已按 AGENTS.md §8 回抛用户；用户裁定「移除并撤档」。BUG-1306 已摘 `BLOCKED:CONFIRM`，撤档实施与真 DOM 判据完成，推进 `stage:验证`；底层补缓存引擎不因 UI 撤销而自动删除。动作条 C1/C2/C4 未随此裁定完成。
- **TG 筛选**：BUG-673 的「相册整组入库」保留；BUG-1307 只要求把「命中」与「同组上下文」分开，不能用改入库口径来掩盖展示问题。
- **媒体库搜索**：BUG-1028 / BUG-1129 修过 chip 可见与 placeholder，BUG-1308 处理它们没有覆盖的同层空间争用和收藏视图缺口。

## 3. 裁定记录：组缺口提示移除并撤档

- **现象**：`series-gap-inline` 由 BUG-1276 / `ING-2` 加入，旧档有 2026-12-04 用户明确诉求；本轮用户称从未要求该提示且强调详情已无空间。两处证据直接冲突。
- **处置**：用户选择「移除并撤档」——撤 `series-gap-inline/detail/toggle/recache` 的 UI 与文案、撤 `feature-ingest.md §6` / `ING-2`、撤 `ui-entries.md` 与 `module-surfaces.md` 的 `series-gap-*` 登记、撤旧 `verify_bug1276_gap_detail.cjs` 及其 MANIFEST 行。底层 `recacheSeriesGap` 与 manifest 缺口计算若仍被独立入库修复链路使用则保留，不得借本裁定一并删除。
- **请求**：已由用户裁定；BUG-1306 摘 `BLOCKED:CONFIRM`，按 verifier-first 先写移除判据再动代码。C3 实施完成：旧实现跑红 5/7 FAIL，改后静态 12/0/1、反向指纹还原一致、真 DOM 15/0/0。动作条 C1/C2/C4 仍按 BUG-1306 另轮推进。

## 4. 判据前置

所有五个新 BUG 都按 `docs/rules/verifier-first.md` 执行：先写判据，再在旧实现跑红，改后再绿并做反向证伪。新增判据必须分层 L1 行为单测 / L2 静态结构 / L3 改坏 FAIL+exit1 / L4 真 daemon API / L5 真浏览器 DOM；布局类必须读几何，不允许用「元素存在」代替可见与可用。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话 / 时机 |
|---|---|---|---|
| `M1` | `/api/media/preview/settings` 不等同于违反 config-status-boundary；真正缺失的是域→权威端点映射与唯一写入口治理 | 本文 §1、§2；BUG-1304 `4204219` | 2026-12-08「路径不对吧? 配置不是都入的config吗? 是不是还有其他更多这样的错误?」 |
| `M2` | 底栏规格已有但缺后台任务能力矩阵；暂停/开始必须由真实能力推导并反馈 acted/skipped | 本文 §1、§2；BUG-1305 `e8eb72d`；`shell-statusbar.md` | 2026-12-08「底栏状态标准化. 功能,支持,状态,内容等等设计和实现」+「暂停和开始形同虚设,逻辑没有闭环」 |
| `M3` | 组缺口提示冲突已裁定为**移除并撤档**；撤 UI、规格、入口登记与旧判据，保留底层补缓存引擎；动作条契约不随本节点收口 | 本文 §3；BUG-1306 `3c7d3bd` `stage:验证`；`verify_bug1306_remove_series_gap.cjs` 静态 12/0/1 + 真 DOM 15/0/0 | 2026-12-08 用户选择「Remove and retract」vs 2026-12-04 `ING-2`「需要内容缺失标识」 |
| `M4` | 筛选命中与同组上下文必须分开；整组入库口径不变 | 本文 §1、§2；BUG-1307 `663cfe9`；`filter_messages_inner()` | 2026-12-08「文字没有任何符合的也会在筛选列表中」 |
| `M5` | 搜索 chip 与输入文字不应同层争宽，收藏墙必须与剧集墙一样有搜索入口 | 本文 §1、§2；BUG-1308 `6686e4f`；`ContextBar.tsx` / `FilesGlobalSearch.tsx` | 2026-12-08「手动输入和标签冲突重叠了…切换到收藏因为没有输入框完全无法操作了」 |
