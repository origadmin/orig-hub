---
status: decided
topic: media-library
module: shell
date: 2026-11-21
decided-by: "用户 2026-11-20/21：入库显示多个剧集、媒体库显示一个是根源性错误；所有的都应该在媒体库"
decided-at: 2026-11-21
landed-in: "规格前置；代码落点 lib/seriesCatalog.ts + MediaLibraryPanel.loadSeries + TgPanel.FilterCacheDialog + MainLayout 计数，交付以 bin/ 更新为准"
superseded-by: —
scope: "剧集墙对 media_series 的可见性口径；入库弹窗已有剧集列表与媒体库剧集墙的绝对一致性"
enforced-by: "入库弹窗/剧集墙/侧栏计数只能取 lib/seriesCatalog.ts 的全量目录；标签/收藏/搜索只能是视图过滤；不得按 hasBytes 隐藏整部剧，也不得按 tagId 再拉第二份目录"
ref: "docs/design/decisions/ingest-decision-tree-current-2026-11-21.md；docs/design/decisions/nine-point-ux-and-logic-ruling-2026-11-20.md §8.1；docs/design/decisions/module-restructure-2026-10-13/09-revision-2026-10-13-v2.md §11"
---

# 媒体库剧集墙可见性规格（2026-11-21）

## 讨论节点台账

| 代号 | 原话 / 触发 | 结论 | 落点 |
|---|---|---|---|
| V1 | 「入库显示多个剧集，媒体库显示只有一个，这是根源性错误。所有的都应该在媒体库」 | 剧集墙以 `media_series` 行为全集，不因无字节隐藏剧集 | 本文 §1 |
| V2 | 用户 2026-11-21 截图：缓存入库弹窗列出 11 条同名/变体剧，媒体库搜索只显示 2 张卡 | 两侧列表必须同源：都来自未过滤的 `listSeries()`；差异只能来自搜索词/标签，不能来自 `hasBytes` | 本文 §2、§3 |
| V3 | BUG-304 / D18 旧口径「无字节条目不再出现在分类墙与剧集墙」 | 该口径在**剧集墙**上被本次裁定取代；文件/条目视图的既有口径不在本文改动范围 | 本文 §4 |
| V4 | 用户 2026-11-21 最新裁定：「逻辑有问题，两者是绝对性一致，不可能存在不一致。入库选的就是媒体库剧集。任何不一致都是错误」 | 「两边都调 `listSeries()`」仍不够：必须只有**一份目录真源**。入库弹窗、剧集墙、侧栏计数共用 `loadSeriesCatalog()`；标签/收藏/搜索只能在这份目录上做视图过滤 | 本文 §1.1、§3 |
| V5 | 第一条修复只去掉 `hasBytes` 隐藏，仍按 `tagId` 分键取列表 | 消费者全部改接唯一目录；`seriesListPrefix()` 统一失效 | 本文 §1.1、§3 |
| V6 | 用户 2026-11-21 再裁定：「存量 11 条/4 条没有合并，分析完全错位、对策完全错误。入库列表必须绝对等于媒体库列表数……A 必然是 A，不可能 A!=A；A 可以不等于 B（多条同名存在）」 | **撤回「合并同名剧」作为本问题对策**；多条同名是合法的不同实体（A≠B 允许），不变量是同一 id 在两侧逐条相同（A=A）。同名不得作为合并/去重依据 | 本文 §1.2、§4；九点档 §8.6 |
| V7 | 用户 2026-12-02 复报：「下载完成后状态出现严重问题。视频已下载，但是进入媒体库详情，仍然显示未缓存。这是最严重的数据不一致性，是绝对禁止的错误。一丝一毫都不允许的错误。」 | 字节真值本身仍由磁盘 stat 决定；断点在**刷新时机**：缓存任务终态写事件原先只在 `TgPanel` 组件内失效详情缓存，而该组件只在 TG 视图挂载。改为常驻 SSE 消费者统一失效 + 广播，已打开/随后打开的详情都必须重读字节态；禁止用任务状态覆盖字节真值 | 本文 §5.1；`useStore.ts`、`lib/cacheStatus.ts`、`TgPanel.tsx` |

## 1. 权威规则

1. 媒体库「剧集」视图的候选集 = `GET /api/media/series` 返回的全部 `media_series` 行。
2. 剧集墙**禁止**以 `hasBytes === false` 过滤掉整部剧。`hasBytes` 回答「至少一集是否落盘」，不回答「这部剧是否存在」。
3. 剧集墙搜索框（`#` 标签搜索除外）按 `title` 做本地包含匹配；搜索是在全量候选集上过滤，不是在已隐藏集合上过滤。
4. 剧集墙徽标 / 卡片展示数必须与卡片数组同源；`seriesTotal` 在无标签筛选时等于全量候选数，不再等于「有字节剧集数」。
5. 入库弹窗「归入已有剧集」列表同样使用全量 `listSeries()`；它与媒体库剧集墙的候选集必须逐条一致。
6. `hasBytes` 仍可在**剧集详情内**表达逐集缺字节、重新缓存入口；不得上抬成「整部剧不可见」。

### 1.1 唯一目录真源（V4 绝对一致性）

> 入库选中的行 **就是** 媒体库剧集墙里的同一行；两侧 id 集合必须逐条相等，不存在「各拉一次然后碰巧一样」。

- 唯一取数口：`tauri-shell/src/lib/seriesCatalog.ts::loadSeriesCatalog()`；它缓存 `GET /api/media/series` 的**全量**结果，并在一次会话内合并并发请求。
- 唯一消费者：入库弹窗 `TgPanel.tsx::FilterCacheDialog`、媒体库剧集墙 `MediaLibraryPanel.tsx::loadSeries`、侧栏计数 `MainLayout.tsx`、详情「移到本剧/其他剧」候选。
- 禁止：`listSeries(tagId)` 作为目录来源；消费端按 `hasBytes` 隐藏整部剧；各自保存一份「候选集」state 并把它当目录。
- 标签过滤用 `filterSeriesCatalogByTag()` 在已取得的同一份目录上做本地筛选；收藏过滤同理（`s.favorite === true`）；搜索按 `title` 包含匹配。它们只改变**显示的子集**，不改变目录本身。
- 写后失效统一走 `cacheKey.seriesListPrefix()`；`media-changed` 同时作废目录与详情。剧集级写 API（`createSeries` / `deleteSeries` / `setSeriesTags` / `mergeSeries` / `mergeSeriesMulti` / `patchSeries`）在成功出口失效全部会话缓存，确保下一次读取两侧同时是新目录。
- 设计判据可用 `sameSeriesCatalog(a, b)` 做 id 集合比对；数量相同但 id 不同也算不一致。

### 1.2 A=A 不变量：同名不等于同一实体（V6）

> 「A 必然是 A，不可能 A!=A；A 可以不等于 B（多条同名存在）」——用户的这条裁定是**身份判据**，不是去重指令。

- **允许**：多条同名剧各自是独立实体（A≠B）。标题相同、来源不同、集号不同、季不同，都构成不同的 A/B；不得因标题相同而隐藏、折叠、合并任一条。
- **禁止**：同一实体在入库弹窗与媒体库呈现不同 id / 不同内容 / 不同来源，或只出现在其中一侧。这才叫 A!=A。
- **判据三层**：
  1. 数量：入库列表条数 == 媒体库列表条数（同一搜索/标签视图下）；
  2. 身份：`sameSeriesCatalog()` 的 id 集合逐条相等（不是「看起来一样」）；
  3. 内容与源：两侧渲染的每一行来自同一个 `MediaSeries` 对象（`GET /api/media/series` 的同一次响应），其 `episodeCount` / `poster` / `filingKey` / `tags` 与详情来源同源；不得在任一侧重算或改写。
- **不作为对策**：`MergeSeriesMultiDialog` 合并实体会把 A、B 变成一条，恰恰制造 A!=A；它不能用来修「入库数 != 媒体库数」。同名剧若确有内容重复，须另按内容/hash 证据单独裁定，不能由本规格推导。
- **代码落点不变**：`loadSeriesCatalog()` 已经满足该不变量（两侧共用同一对象数组）；任何按 title 去重、按标题取「唯一一部」的写法都判红。

## 2. 真库事实（脱敏）

只读查询 `<app_data_dir>/media/media_library.db`，标题含「五个姐姐」：

| 口径 | 数量 | 说明 |
|---|---|---|
| `media_series` 命中 | 11 | 6 条主标题同名 + 5 条第二季/EP/第5-7集变体 |
| 至少一集有字节 | 2 | 分别 5 集、3 集；正是用户截图里媒体库仅显示的两张卡 |
| 被旧 UI 过滤隐藏 | 9 | 有剧集实体、有分集槽位，但全部分集无字节 |
| 入库弹窗显示 | 11 | `FilterCacheDialog` 调 `listSeries()`，无 `hasBytes` 过滤 |

结论：用户所说「完全不一致」的第一层原因是**同一个全量列表在剧集墙多了一层 `hasBytes` 隐藏**。用户随后明确「两边都调 `listSeries()`」也不满足要求，必须收敛为唯一目录真源（V4）；两层都在本文覆盖范围内，不能用第一层结论替代第二层。

## 3. 代码落点与判据

| 落点 | 规则 |
|---|---|
| `tauri-shell/src/lib/seriesCatalog.ts` | 唯一目录真源：`loadSeriesCatalog()` + `filterSeriesCatalogByTag()` + `sameSeriesCatalog()` |
| `tauri-shell/src/components/MediaLibraryPanel.tsx::loadSeries/loadMeta` | 只从 `loadSeriesCatalog()` 取目录；标签本地过滤；`setSeriesTotal(catalog.length)`，无 `hasBytes` 整卡过滤 |
| `TgPanel.tsx::FilterCacheDialog` | 使用 `loadSeriesCatalog()`；不得直接 `listSeries()` 或自建候选缓存 |
| `shell/MainLayout.tsx` | 侧栏剧集计数使用 `loadSeriesCatalog()` |
| `components/media/SeriesDetail.tsx` | 「移到其他剧」候选使用 `loadSeriesCatalog()` |
| `api/media.ts` 剧集级写出口 / `api/daemon.ts::media-changed` | 写后统一失效目录；先失效后分发 |

反向证伪：
- 正向：构造 11 部剧（2 部有字节、9 部无字节），搜索命中全部 11 条 ⇒ PASS。
- 反向：把 `loadSeries` 改回 `list.filter(s => s.hasBytes !== false)`，同一夹具只剩 2 条 ⇒ 必须 FAIL。
- 真库复核：标题「五个姐姐」在剧集墙搜索结果应为 11 条，不是 2 条。

## 4. 与旧规则的关系

`docs/design/decisions/module-restructure-2026-10-13/09-revision-2026-10-13-v2.md §11` 第 3 点、
`tasks.md` 中与 D18 对应的任务改判、以及 BUG-304/D18 中「分类墙与剧集墙都不再出现无字节条目」的**剧集墙部分**
自 2026-11-21 起被本文取代。旧的「文件/条目分类只列有字节成品」不因本文改变。

**V6 更正**：此前写的「存量 11 条剧的归并仍走 `MergeSeriesMultiDialog`」不是本问题的对策，予以撤回。同名多条是合法 A≠B；把 11 条并为 1 条会违反 A=A。该合并入口只在用户基于内容证据、明确要对特定实体做整理时才适用，与「入库列表 == 媒体库列表」的验收无关。

## 5. 验收清单

| 编号 | 判据 | 证据 |
|---|---|---|
| V-A | 搜索「五个姐姐」可见 11 张剧集卡（本库当前数据） | 真库只读计数 + UI 截图 |
| V-B | 无字节剧集卡面不谎报「可播放」；详情内逐集仍显示缺字节/重新缓存 | `SeriesDetail` 现有逐集状态 |
| V-C | 入库弹窗已有剧集列表 id 集合 = 媒体库剧集墙同搜索词条 id 集合 | 两侧均取自 `loadSeriesCatalog()`；`sameSeriesCatalog()` 判定 |
| V-D | 反向脚本注入旧过滤或旁路取数后必须退出 1 | `verify_bug1126_series_visibility.cjs` / `verify_bug1126_catalog_single_source.cjs` |
| V-E | 任一剧集级写成功后，下一次两侧读取都是同一份新目录 | 写出口失效 + `media-changed` 清目录；反向证伪脚本含变异 |
| V-F | 11 条同名剧在两侧都是 11 条（不是 1 条、不是 2 条）；按标题去重/只留「唯一一部」必须判红 | `verify_bug1126_catalog_single_source.cjs` F5/R6 |

### 5.1 下载完成后的详情字节态（V7 / BUG-1223）

> A=A 在字节维度同样成立：同一实体在条目列表、详情逐集行、磁盘上只能有一个答案。
> 「字节在盘却显示未缓存」与「A!=A」同级，禁止用文案或任务状态掩盖。

- **字节真源**：`probe_cached_bytes_stable()`（列表）/ `get_series()` 分集 `has_bytes`（详情）都来自实际 stat；`unknown` 不得压成 `missing`。前端唯一入口 `hasMediaBytes()` 只读后端真值。
- **刷新时机**：缓存任务从 `queued`/`running` 进入 `done`/`failed`/`cancelled`/`interrupted` 时，说明一批写入刚结束，必须**先失效会话缓存、再广播 `media-changed`**，让已打开的详情与随后打开的详情都重取 `has_bytes`。
- **唯一消费者**：该写事件后果由 `useStore.ts` 的常驻 `activity` SSE 消费者处理，**不得**放在 `TgPanel` 或其它按视图挂载的组件里 —— 任务完成时用户可能停在媒体库，组件根本不存在。
- **禁止**：把 `task.status === 'done'` 当作字节真值；只改「未缓存」文案；只在当前视图回调里回填而不广播；用固定延时轮询代替事件差分。

验收：

| 编号 | 判据 | 证据 |
|---|---|---|
| V-G | 任务活跃→终态时，会话缓存全清并广播 `media-changed`；详情订阅者重取 | `verify_bug1223_detail_bytes_refresh.cjs` S1–S4 |
| V-H | 正向：磁盘非空 ⇒ 条目 `bytesPresence=present` 且详情 `hasBytes=true` | 真栈 2203 条交叉核对：1729 条磁盘在场，两处均 Present，0 反例 |
| V-I | 反向：移走字节 ⇒ 条目与详情同时 Missing；把刷新链改回组件内/删掉广播必须 FAIL | `--teeth` 全数退出 1 |
