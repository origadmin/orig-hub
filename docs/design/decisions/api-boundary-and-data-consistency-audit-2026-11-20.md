---
status: decided
topic: governance
module: engine+shell
date: 2026-11-20
decided-by: 用户（2026-11-20 21:01「继续后续问题评估. 首先看下每个页面调用API,有没有越权. 返回内容有没有设计问题. 之前就有媒体库和详情数据内容不一致的问题」）
decided-at: 2026-11-20
landed-in: 评估档（本轮只读评估，不改代码；修复项分级列入 §5）
superseded-by: —
scope: 逐视图 API 调用盘点、越权/职责错位评估、返回内容设计问题（重点：媒体库列表 vs 详情数据一致性）。给出可执行的修复优先级与判据。
enforced-by: 后续改 API 边界 / 缓存失效 / viewer 信任链前先对齐本文 §3/§4；讨论即档案，新结论回填台账。
ref: docs/design/decisions/nine-point-ux-and-logic-ruling-2026-11-20.md；docs/standards/page-structure-standard.md P8/P9；docs/standards/ui-regions.md。
---

# 页面 API 越权与返回内容一致性评估（2026-11-20）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 用户要求评估「每个页面调用 API 有没有越权 / 返回内容有没有设计问题」，并点名历史问题「媒体库和详情数据内容不一致」 | 本文全文 | 「首先看下每个页面调用API,有没有越权. 返回内容有没有设计问题. 之前就有媒体库和详情数据内容不一致的问题」 |
| `M2` | 逐视图盘点后：**后端字段真源同源**（`get_series` 复用 `list_series`），title/episodeCount/videoCount 等不是两套真源；真正的不一致在**封面解析入参**与**缓存失效不同步** | 本文 §3 | 本轮只读审计 + 亲自复核 |
| `M3` | 「插件 preview 打穿宿主 media API」:证据成立但**风险被初判夸大**——插件在沙箱内、daemon 代理，属**信任边界设计问题**，不是外部安全漏洞；真正缺口是 viewer.src 无 URL 白名单 | 本文 §2 F1 / §4.1 | 审计代理初判「最强越权嫌疑」，本人复核后降级定性 |
| `M4` | 「共享死视图」初判不成立：共享域视图仍由设置页「打开共享设置」跳转使用（`MainLayout.tsx:549`），是合法承载，不是残留 | 本文 §2 表注 | 审计代理初判「死视图」，本人复核后推翻 |
| `M5` | P0 初稿「列表也传 `episodes`」不可执行：`MediaSeries` 无 `episodes`；后端 `SeriesView.poster` 本就是派生且列表/详情同源同值。F2 真缺口是前端第三级回退与后端 COALESCE 的分集 poster 谓词不同；正解是后端单一派生字段 | 本文 §5.1 | 续评代码复核（FE/api/media.ts:230,642；BE/orig-media/media.rs:5392-5398,5458-5466,5563-5567） |
| `M6` | M5 的 F2 假设**再证伪**：真实库 229 部剧模拟两条 `resolveSeriesCover` 路径 0 条不一致，且 `EpisodeView.poster = i.poster` 与后端 COALESCE 同源 ⇒ 第三级回退在派生 poster 非空时不可达。真缺口是卡片墙/内容卡仍走 `/raw`+1s、详情走 `/stream`+10%，同一部剧两处两帧。建 BUG-1122 并按抽帧单一真源修复，P0 改挂 BUG-1122 | 本文 §2 F2 / §3.1 / §5 P0；`episode-frame-poster.md` §5 | 真实库只读反向证伪 + 续评代码复核 |
| `M7` | P1 落地：写后失效收归 `patchSeries` 唯一出口（先 `invalidateCache()`，后 `notifyMediaChanged()` 广播 `media-changed`），详情 hook 订阅重取。建 BUG-1123；不再由各调用点各自回填 | 本文 §5.3 | 用户点名 P1 + 评估档 F3 |

---

## 1. 逐视图 API 调用盘点

路径前缀：`FE = tauri-shell/src/`，`BE = download-engine/crates/`。

| 视图/页面 | 主要调用（前端函数 → 后端路由） | 越权/职责判断 |
|---|---|---|
| 壳层 / 状态栏 | `listSeries` `getLibraryStats` → `/api/media/series` `/api/media/stats`（FE/shell/MainLayout.tsx:13,96）；`/api/activity`(:245)、`/api/config`(:256) | ✅ 合理：壳层汇总域读数 |
| 文件域 | `listFiles` → GET/DELETE `/api/files`（FE/api/files.ts:97,108）；`listMediaItems` → `/api/media/items`（FE/api/media.ts:1089） | ✅ 合理 |
| 剧集域 / 详情 | `getSeries` → `/api/media/series/:id`（FE/api/media.ts:1520）；详情内另调 `listSeries`（FE/components/media/SeriesDetail.tsx:1583） | ⚠️ 轻：详情调用列表接口（分离剧集用），职责交叉但同源 |
| 下载域 | `/api/downloads`、`/api/activity` | ✅ 合理 |
| TG 域 | `/api/tg/*` + `listSeries`/`getSeries`/`patchSeries` → `/api/media/series*`（FE/components/TgPanel.tsx:76,5094,5161,5436） | ⚠️ 真问题：采集页跨域写剧集标题且不失效缓存（§4.3） |
| 设置域 | `/api/config`、`/api/plugins/*`、`/api/share/*`、`/api/tg/tools`（FE/components/SettingsPanel.tsx:25-58） | ✅ 合理 |
| 共享域 | `/api/share/status|config|token|invite|access-events`（FE/api/share.ts:65-124）、访客 `/s/browse` `/s/items/:id/raw`（FE/api/guest.ts:122,143） | ✅ 合法：`MainLayout.tsx:549` 设置页可跳转，域视图是承载（M4） |
| 插件域 | `fetchPluginUi` → `/api/plugins/:id/ui`；`pluginRequest` → `/api/plugin/<id>/*`（FE/api/daemon.ts:1077,1089-1099）；预览 viewer 交给宿主播放器 | ⚠️ 信任边界问题（§4.1）：插件声明的 viewer.src 无宿主白名单 |
| 转码域 | `/api/media/transcode/*`、`/api/media/ohc`、`/api/media/collection/*`（FE/api/transcode.ts:175,252,312,326） | ➖ 可接受：后端把插件 API 注册在宿主命名空间，架构遗留（专家复核结论） |

---

## 2. 发现清单（按严重度）

| # | 发现 | 定性 | 严重度 | 证据 |
|---|---|---|---|---|
| F1 | 插件 viewer 的 `src` 无 URL 白名单，直接进 `<img>`/`<VideoPlayer>`；`messageId` 被当宿主媒体 id 打 `/api/media/items/:id/format` | 信任边界设计问题（非安全漏洞，M3） | 中 | FE/shell/TemplateRenderer.tsx:227-242、FE/components/MediaViewer.tsx:489-499,988,1014、FE/types.ts:729 |
| F2 | **原假设证伪（M6）**：后端派生 poster 同源，229 部真实剧 0 条封面 URL 不一致。真问题在抽帧补偿：卡片墙 `/raw`+1s 与详情 `/stream`+10% 各自抽帧 ⇒ 同一部剧两处两帧 | 真问题，已建 `BUG-1122` 并修复 | 高（用户点名） | FE/components/media/SeriesCard.tsx:113（原）、SeriesDetail.tsx:2298、`lib/seriesFrame.ts`；`episode-frame-poster.md` §5 |
| F3 | 列表/详情缓存键分离（`series:list:*` / `series:detail:*`），写操作（收藏、TG 改名）只回填一处不失效另一处 ⇒ 陈旧数据 | 真问题 | 中高 | FE/lib/fetchCache.ts:98-100、FE/components/media/SeriesCard.tsx:61-74、FE/components/TgPanel.tsx:5435-5437、FE/hooks/useSeriesDetail.ts:96-106 |
| F4 | 详情调用列表接口 `listSeries` | 可接受（同源派生） | 低 | FE/components/media/SeriesDetail.tsx:1583 |
| F5 | 访客契约漂移：`BrowseEntry.file_path` 前端声明、后端 `/s/browse` 实际不下发 | 契约问题 | 低 | FE/api/guest.ts:64、BE/orig-daemon/src/share.rs:1024-1033,1097-1104 |
| F6 | `cacheStatus` 不在 `MediaSeries`，列表不取、详情走 `MediaEpisode.cacheStatus` | 可接受（不同粒度，不可比） | — | FE/api/media.ts:230-284,362 |

---

## 3. 媒体库列表 vs 详情：数据一致性深查（用户重点）

**先说结论：字段真源是同一份，不是「两套数据」**。后端 `get_series()` 直接复用 `list_series()`（BE/orig-media/src/media.rs:5563-5567），`SeriesView` 的 `title / poster / episodeCount / videoCount / photoCount / seasonCount / hasBytes / favorite` 由同一 SQL 派生（:5375-5482）；前端 `MediaSeriesDetail extends MediaSeries`（FE/api/media.ts:642,230）。因此这些字段的**值**不会因接口不同而对不上。

真正可能对不上的只有三处：

### 3.1 封面（F2，原假设已证伪；真缺口转 BUG-1122）

> **更正（M6）**：以下初稿推断「传空 episodes ⇒ 第三级回退拿不到」经真实库反向证伪——229 部剧 0 条不一致；且 `EpisodeView.poster = i.poster`（`media.rs:5649`）与后端 COALESCE 同一来源，派生 `poster` 非空时第三级回退不可达。以下内容保留作推理留痕，**不得据此改代码**。真问题见 §5.2 / `episode-frame-poster.md` §5。
- `resolveSeriesCover(detail)` 的回退链：`coverKind=photo` 的 `coverItemId` → `poster` → **首集非 photo 的 poster**（FE/lib/episodePresentation.ts:193-200）。
- 列表调用时传 `episodes: []`（FE/components/media/SeriesCard.tsx:170），第三级回退**永远拿不到**。
- 详情传完整 `detail.episodes`（FE/components/media/SeriesDetail.tsx:2257），第三级回退**能命中**。
- 结果：当 `poster` 为空、首集有 poster（且无 `coverKind=photo`）时 ⇒ 列表落占位/靠抽帧补偿，详情显示首集图。这正是用户肉眼可见的「不一致」。
- 列表有抽帧补偿（`requestVideoPoster`，SeriesCard.tsx:91-154），但它要求 `coverKind==='video' && coverItemId`；若 `coverKind` 不是 video，补偿也不触发 ⇒ 不一致坐实。

### 3.2 缓存失效（F3）
- 缓存键 `series:list:<tag>` 与 `series:detail:<id>` 独立（FE/lib/fetchCache.ts:98-100）。
- 只有 404 路径同时清了两者（FE/components/MediaLibraryPanel.tsx:1026-1033）。
- 普通写不同步：卡片收藏只 `onFavoriteChange` 回填列表（SeriesCard.tsx:61-74）、TG 改名只本地回填（TgPanel.tsx:5435-5437），都不 invalidate `series:detail:<id>`、不发 `media-changed`（详情 hook 只订阅该事件，useSeriesDetail.ts:96-106）。
- 结果：先开详情、再在列表改收藏/改名 ⇒ 详情保持旧值。

### 3.3 呈现口径差异（可接受）
- `episodeCount` vs `videoCount`：卡片优先 `videoCount`、回退 `episodeCount`（SeriesCard.tsx:274,284-286）；详情显示 `videoCount ?? 0`、`episodeCount` 仅判单集（SeriesDetail.tsx:2876,942）。**同一数据、不同展示口径**，非缺陷。
- `title`：卡片用原始值（:278），详情面包屑用 `cleanTitle`（:1312）——不同用途，可接受。

---

## 4. 越权 / 职责错位评估

### 4.1 F1 插件 viewer 信任链（中）
链路：插件 `/prepare` 返回 `viewer{items:[{src,messageId,...}]}` → 宿主 `preview` intent 原样交给 `onOpenViewer`（TemplateRenderer.tsx:227-242）→ 播放器用 `cur.src` 直接喂 `<video>/<img>`（MediaViewer.tsx:988,1014）、用 `Number(cur.messageId)` 打宿主 `/api/media/items/:id/format`（:489-499）。
- **为什么不是安全漏洞**：插件运行于 daemon 代理的受限命名空间，安装需用户确认；viewer.src 是插件自己返回的代理 URL（`stream-ingest` 用 `/api/plugin/stream-ingest/play`），不是外部注入。
- **为什么仍是设计问题**：宿主对 `src` 没有像封面（BUG-1116 强制 `/api/plugin/` 前缀）那样的白名单；`messageId` 在 TG 域是媒体 id、在插件域塞 0，结构复用造成语义错位。若未来插件声明任意 src，宿主浏览器会以自身 origin 加载。
- 建议：viewer.src 加宿主白名单校验（`/api/media/`、`/api/plugin/` 与同源 http(s)），非白名单降级提示；`messageId` 与"宿主媒体 id"解耦（新增 `hostItemId?` 字段，缺省不探 format）。

### 4.2 F4 详情调列表（低，可接受）
`SeriesDetail.tsx:1583` 调 `listSeries` 用于"拆分为单集"等分离剧集场景。与详情主体同源，不构成不一致。

### 4.3 F3 TG 跨域改名（中高）
采集页 `patchSeries(id,{title})`（TgPanel.tsx:5436）属剧集域写能力，从 TG 页发起本身可接受（用户就在整理采集结果），但**写后不失效详情缓存**是实质缺陷——与 F3 合并处理。

---

## 5. 修复优先级与判据（本轮不执行，评估交付）

| 序 | 修复项 | 涉及文件 | 判据（可反向证伪） | 风险 |
|---|---|---|---|---|
| P0 | **F2 封面统一**：原写法「列表也传 episodes」已证伪并按 M6 撤回。实际修复 = `BUG-1122`：所有 `requestVideoPoster` 统一消费 `seriesFramePlan()`（`/stream` + ≥3s + 共用 key），卡片/内容卡/详情同一帧 | `tauri-shell/src/lib/seriesFrame.ts`、SeriesCard.tsx、MediaCard.tsx、SeriesDetail.tsx | 把任一消费点装回 `/raw`+1s 或自造 key，`verify_bug1122_frame_single_source.cjs --teeth` 必须判红；真实无封面剧两处抽帧同源 | 低 |
| P1 | **F3 写后失效统一**：原方案「各调用点各自失效」改为收归 `patchSeries` 唯一出口——成功后 `invalidateCache()` + `notifyMediaChanged()`（广播 `media-changed`），`useSeriesDetail` 订阅重取。见 `BUG-1123` | `tauri-shell/src/api/media.ts`、`api/daemon.ts`、`hooks/useSeriesDetail.ts` | 去掉失效或颠倒顺序，`verify_bug1123_write_invalidation.cjs --teeth` 必须判红；先开详情→列表改收藏/改名→详情自动更新 | 低 |
| P2 | **F1 viewer 信任边界**：src 白名单 + `messageId` 与宿主 id 解耦 | types.ts、MediaViewer.tsx、TemplateRenderer.tsx、api/daemon.ts | 插件返回外部 URL ⇒ 拒绝并提示；返回 `/api/plugin/` ⇒ 正常播；`hostItemId` 缺省不探 format | 中（需兼容现有插件） |
| P3 | **F5 访客契约**：前端删 `file_path` 声明或后端补下发 | FE/api/guest.ts 或 BE/orig-daemon/share.rs | 类型与响应字段一致 | 低 |

### 5.1 P0 落点复核更正（2026-11-20 续评，M5）

评估档初稿 P0 写的「让列表也传 `episodes`」经代码复核**不可直接执行**，不能按字面改：

- 前端列表契约 `MediaSeries`（FE/api/media.ts:230）**没有 `episodes` 字段**；只有详情类型 `MediaSeriesDetail extends MediaSeries`（:642）才带 `episodes`。要让列表带上它，等于给整条剧集墙的每条记录追加完整分集数组，是 API 契约级改动，不是一行参数。
- 后端 `list_series` 的 `SeriesView.poster` **已经是派生字段**（BE/orig-media/src/media.rs:5392-5398）：`s.poster → cover_item_id 对应 item 的 poster → 首个有 poster 的分集`，映射见 :5458-5466 `poster: explicit.or(cover_poster)`；`get_series()` 复用 `list_series()`（:5563-5567），所以列表与详情的 `poster` **原本同源同值**。
- 因此 F2 的真实缺口不是「详情多了 episodes 而列表没有」，而是 `resolveSeriesCover` 第三级回退在两处**取的分集 poster 语义不同**：前端第三级读 `MediaEpisode.poster`，后端 COALESCE 只读 `media_episode.item_id` 主条目的 `media_item.poster`，不覆盖挂图/人定主图等派生来源。

**P0 更正后的唯一落点**：把封面选择收敛到后端一个派生字段（扩展 `SeriesView` 的封面 URL 使其与 `resolveSeriesCover` 同谓词），前端列表与详情都只读该字段，`resolveSeriesCover` 退化为纯展示映射、不再各自回退。反向证伪判据不变：构造「`poster` 空 + 首集有 poster + `coverKind` 非 video」的剧，列表与详情封面 URL 必须逐字相同。

### 5.2 P0 终局（M6，2026-11-20 执行）

§5.1 的「后端单一派生字段」方案也被 M6 的真实库证伪推翻：`EpisodeView.poster = i.poster`（`media.rs:5649`）与 COALESCE 同源，229 部剧模拟 0 不一致，改后端字段属于无的放矢。用户点名的「媒体库和详情数据内容不一致」真正落在**无图剧集的抽帧补偿**上：卡片墙 `/raw` + seek 1s、详情 `/stream` + seek 10%，缓存 key 还刻意隔离 ⇒ 同一部剧两处两帧。

已建 `BUG-1122` 并落地：

- `lib/seriesFrame.ts#seriesFramePlan()` 成为抽帧参数唯一真源（`/stream` + `seriesFrameSeek()` + `seriesFrameKey()`）。
- `SeriesCard` / `MediaCard` / `SeriesDetail`（左栏、焦点预览、人定主图抽帧）全部消费 plan，共用 `v-<itemId>-f10` key，同条目只抽一次 ⇒ 两处同帧。
- 验收：`node tauri-shell/verify/verify_bug1122_frame_single_source.cjs --teeth` 全 PASS；`tsc --noEmit` 通过。CDP 真渲染判据见 `episode-frame-poster.md` §3/§5，需在用户手动拉起 dev 栈后执行。

### 5.3 P1 终局（M7，2026-11-20 执行）

写后失效收归 `patchSeries` 唯一出口：请求成功后先 `invalidateCache()`（含 `series:list:*` 与 `series:detail:*`），再 `notifyMediaChanged()` 向本地事件总线广播 `media-changed`，`useSeriesDetail` 订阅后重取当前详情。顺序与 SSE 侧 `busConnect` 的「先失效后分发」一致，避免订阅者回调读到写前值。

`SeriesCard` 收藏与 `TgPanel` 改名的本地回填保留（即时反馈），但不再是缓存一致性的责任点。

验收：`node tauri-shell/verify/verify_bug1123_write_invalidation.cjs --teeth` 全 PASS。BUG-1123 待用户 UAT 后关闭。

本档 P2–P3 仍为待点名项；P0/P1 已闭合实现。
