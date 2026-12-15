---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「检查出的视频帧水印带上标识,是否是黑名单列表中的. 入库筛选看标识快速确认」；2026-12-11「识别->登记列表->配置黑/白/中间态名单，新->标识提示，旧->标注黑」；2026-12-11 终局 #38–#40「两处都要 / 标记一条，配置名单不是一条 / 只有脏水印标记和正常标记」；2026-12-11 23:55「水印颜色代表黑/白/未确认，水印本身标识内容，入库需确认是否接受该水印」；2026-12-15「黑->污染水印,白名单->官方水印,剩下的是未筛选的水印…如果一个视频有黑+白->污染视频,如果一个视频全白->官方视频」）
decided-at: 2026-12-09 / 2026-12-11 / 2026-12-15
landed-in: 2026-12-09（BUG-1250 黑名单标识）；2026-12-11 扩为三态名单；2026-12-11 终局标记改 verdict 真源（BL5）；2026-12-11 半透明水印 OCR 能力修复（BL7）；2026-12-11 OCR 后端终局换 PP-OCRv5（BL8）；2026-12-15 组合判定（BL15 / BUG-1373）
superseded-by: BL4 的「new/黑/白/中间 分类徽标作为标记」部分由 BL5 取代；BL12 的「探测 verdict 不参与判定」由 BL15 取代（名单**配置**三态继续有效）
scope: ① 行级水印标记（verdict 0/1/2，展示为黑/白/未确认三色）——入库前探测帧 OCR 与入库后 detect 同源，单条与组同路径；② 水印候选文字三态名单（黑/白/中间）作为**配置**：可编辑文字列表 + 候选面板注释；③ 未入库行只展示黑水印、不展示 OCR 原文；④ 水印不影响入库；入库后媒体库正确标识（BL13 推翻 BL11 的③④）。标记与名单正交，不把判定权交给机器
enforced-by: 规格先行于代码；行级标记唯一真源 = watermark_verdict（BL5）；名单命中只是配置注释不写 verdict；原厂/第三方裁定权 100% 在人（WM6 不推翻）
ref: BUG-1250；docs/design/specs/feature-watermark-candidate-backend.md；docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md §4.3/WM5/WM6
---

# 水印黑名单标识（功能设计书）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 水印候选文字黑名单 |
| 入口组件 | 候选面板 `ItemEditDialog.tsx`——命中标识与黑名单列表编辑**同屏内联**（离裁定场景最近，不新增设置分区） |
| 关联文件 | `orig-media/src/schema.rs`（表）、`routes.rs`（端点/派生）；`orig-daemon/src/routes.rs`（注册）；`api/media.ts`、`ItemEditDialog.tsx`（前端） |
| 关联 BUG / 决策档 | BUG-1250；候选后端规格；水印插件评估档 WM5/WM6 |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `WM5` | 撤回「需人工提供样本/关键词才能识别」——OCR 直接读画面文字 | 评估档 §4.2 | 2026-12-02 |
| `WM6` | 水印=长时间存在、字幕=短期；原厂/第三方人工判；机器只列候选 | 评估档 §4.3 | 2026-12-02 |
| `BL1` | 黑名单是**识别之后**的过滤/标识工具，不是识别前提——不推翻 WM5：没有黑名单也能出候选，黑名单只给已有候选加「是否命中」标识 | 本文件 §1 | 2026-12-09「检查出的视频帧水印带上标识,是否是黑名单列表中的」 |
| `BL2` | 命中标识**不写 verdict、不自动标脏**：机器给标识辅助人快速确认，原厂/第三方裁定权仍在人（WM6 不变） | 本文件 §1/§4.2 | 同上「入库筛选看标识快速确认」 |
| `BL3` | 黑名单与 `media_mark`（自定义标记）、`media_tag`（媒体标签）三者正交、零共享：黑名单匹配候选**文字**，标记挂 item，标签挂 item | 本文件 §3 | 设计裁定（避免重演 WM9/WM10 的混用 NG） |
| `BL4` | 2026-12-11 用户 NG：名单从纯黑扩为**黑/白/中间三态**（一张表 + state 列）；识别→新（未登记）必须打「新」提示，识别→旧（已登记）按该条 state 标注（黑优先）。重点是**新的处理**；标识只提示、不拦截入库，BL2/WM6 不变。**其分类徽标作为标记的部分已被 BL5 取代**；名单三态配置继续有效 | 本文件 §1–§6；`verify_watermark_three_state_list.cjs` | 「水印标识仍然NG…主要是新的处理。不是错误，不是功能不行」 |
| `BL5` | 2026-12-11 终局裁定：用户连报「标记没有、一个都没实现，初始空名单」后明确——① OCR 识别**入库前+入库后两处都要**；② 识别出的结果是**一条标记**，配置名单不是标记；③ **只有脏水印标记(verdict=2)和正常标记(verdict=1)**，没有 new/old/黑/白/中间分类标记。标记唯一真源 = `media_item.watermark_verdict`（与 BUG-1085 同源）；名单三态退为**配置**，与标记正交。空名单/未入库也必须出标记（来自探测帧 OCR） | 本文件 §1/§2/§5/§6；`verify_watermark_verdict_mark.cjs`（supersede BL4 的分类徽标） | #38「两处都要」/ #39「标记一条，配置名单不是一条」/ #40「哪里来的新/旧标记? 只有脏水印标记…和正常标记」 |
| `BL6` | 2026-12-11 用户 NG「识别了状态呢? 我要知道这个视频能不能入库啊，入库规则知道不知道?」+ 纠正 AI 自造门禁「黑!=不可入库，这是选择不是门禁；标记是可视化的、是识别的、不在于形式」。真需求 = **OCR 认出的水印文字必须可见 + 带名单态(new/黑/白/中间) + 可一键登记**；名单态是给人快速确认的可视化选择，不是拦截入库的门禁。probe `watermark` 加 `listStates`，前端探测结果区渲染识别文字+态+登记入口 | 本文件 §6；`verify_watermark_probe_recognized_texts.cjs` | 「识别了状态呢?」/「水印->入列表，黑名单检查」/「黑!=不可入库，这是选择不是门禁」 |
| `BL7` | 2026-12-11 用户截图 NG：画面明显有 `2048ai.vip` / `观看完整视频` / `@MXvip5`，界面却显示「本帧未识别出水印文字」。判据：① OCR 必须真识别半透明亮水印，不得只靠放大；② 亮色通行（BT.601 灰度 − 局部高斯模糊）必须在**原生格尺寸**做，再以 psm6 OCR；③ 识别不出只能说「OCR 未读出文字（不代表无水印）」，不得断言无水印；④ 纯符号碎片不得当证据 | 本文件 §8；`verify_watermark_brightpass_preprocess.cjs` | 「明显的水印: 本帧未识别出水印文字 修复」 |
| `BL8` | 2026-12-11 用户 NG 同一句文案并追问「有没有更好的 ocr 工具? 当前 AI 可以识别内容，但 OCR 连基础的都认不出来」，后裁定「如果 Paddle 好，那就移除系统的，测一下才能决定」。三引擎同帧实测：**tesseract 是错的引擎**（20 余种预处理全回碎片），Windows.Media.Ocr 缺字（`》野《剧` / `hddi41 工 0 m`），**PP-OCRv5 胜出**（`野果短剧` 0.98、`黄豆魔改短剧` + `hddj30.com`）。终局移除系统 OCR，主路径改进程内 det→行框→rec→CTC，模型随仓库；另查明分辨率门槛：384 格读成 `简豆隔改短期`、768 格读回原文，故小格按整数倍放大到短边 ≥640 并把雪碧图默认 `tile_long` 384→768 | 本文件 §9；`verify_watermark_ppocr_engine.cjs`；`feature-preview-frames.md` | 「有没有更好的ocr工具? 或者更好的算法和方案? 当前AI可以识别内容,但是OCR连基础的都认不出来.」/「如果Paddle好,那就移除系统的. 测一下才能决定.」 |
| `BL10` | 2026-12-11 用户功能层 NG：识别已可用，但「针对单个视频、一组有多个视频」「识别组件占位太大」「配置里没有黑/白名单设置」「水印入哪里、下次直接失败规则从哪里来」。裁定：① 组内**全部** video 成员逐个探测，有界并发 3 路，verdict 取最脏、文字去重；② 主/副入口探测结果**默认折叠一行**，展开才渲染五帧与文字；③ 设置页补黑/白/中间名单配置，探测登记态可选；④ 新增**独立、默认关闭**的水印命中筛选规则，按集生效、可手动覆盖，规则来源=探测脏 verdict 或名单黑态，不推翻 BL6「黑 != 不可入库」 | 本文件 §11；`verify_watermark_group_probe.cjs` | 「一组有多个视频，且整个识别组件在卡片中占位太大…这些都是之前讨论确定的内容」/「探测组内全部视频（推荐）」/「默认折叠一行（推荐）」/「2,3 可以针对集做规则水印验证」 |
| `BL11` | 2026-12-11 23:55 用户截图（红字「第三方脏水印」）语义裁定：① 水印**颜色**代表黑/白/未确认三态（verdict 2→黑、1→白、0→未确认，未确认必须可见，不再隐藏）；② **水印文字本身是内容标识**，让用户确认「是什么水印」，折叠行可见、与展开区同源；③ **入库前必须让用户确认是否接受该水印**，取消整批不入队、确认才入队。三者是 verdict 展示语义 + 会话闸门，不写库、不新增决策状态、不推翻 BL5/BL10 的 verdict 唯一真源与三态不门禁 | 本文件 §12；`verify_watermark_color_ingest_confirm.cjs` | 「水印颜色代表黑/白/未确认. 水印本身标识内容,确认是什么水印. 用户入库需要确认是否能接受该水印」 |
| `BL13` | 2026-12-14 用户截图（行内 `未标注 hddj42.comwb 黄豆短剧`）裁定：① 未入库**不展示** OCR 解析出的水印原文；② 该位置**只展示黑水印**（verdict=2），未标注/干净不占位；③ 水印是否黑**不影响入库**（无确认闸门）；④ 入库后媒体库三态标识必须正确。推翻 BL11 的文字内容标识与入库确认闸门，保留 BL5/BL12 的 verdict 唯一真源与「黑 != 不可入库」 | 本文件 §12；`TgFilterPanel.tsx`；`TgPanel.tsx`；`verify_bug1362_unregistered_watermark_hidden.cjs`；`verify_watermark_color_ingest_confirm.cjs`；git-bug BUG-1362 `6d4967e` | 「没入库的水印不应该展示…这里不是展示你解析出来水印的地方,而是展示黑水印的地方」 |
| `BL12` | 2026-12-12 用户 D1 裁定「配置中人为标示,不然为什么要3个选项,而不是黑/白?」：verdict 只由用户在配置里人工写入，探测 OCR 认出文字不得机器标脏；TG 行标记与按集跳过规则都不读探测 verdict，只读人工 verdict / 配置黑态名单。收紧 BL2/BL5 的「裁定权在人」，不改 BL11 三色语义与 BUG-1350 选主。**2026-12-15 由 BL15 取代**（探测 verdict 改由名单态组合推导，不再只认人为黑态；人工 verdict 仍在媒体库条目编辑与已入库汇总中保留） | 本文件 §13；`watermarkVerdict.ts`；`verify_watermark_manual_verdict_source.cjs`；`verify_watermark_verdict_mark.cjs` V4/V5 | 「水印没有标脏,但是回馈显示"第三方脏水印"」/「D1 配置中人为标示」 |
| `BL15` | 2026-12-15 用户截图 NG：黑水印被检出但行标示位为空；水印逻辑混乱。裁定：**黑名单=污染水印、白名单=官方水印、未登记=未知**；视频态按组合推导——有黑（黑+白）=污染(2)、全白=官方(1)、白+未知/仅未知/中间态/无文字=未定(0)、OCR 不可用=未标注(0)；探测先查名单态再判 verdict，前端行标记组合已入库与探测派生 verdict（未入库行仍只渲染黑，BL13 保留），入库透传确定态 1/2；文案改 污染水印/官方水印/未知。**推翻 BL12 的「探测 verdict 不参与、只认人为黑态」**，保留 BL6/BL13「不拦入库」 | 本文件 §14；`routes.rs::probe_mark_verdict`；`TgFilterPanel.tsx::watermarkMarkVerdict`；`verify_bug1373_watermark_combination_verdict.cjs`；`verify_watermark_manual_verdict_source.cjs`；`verify_watermark_verdict_mark.cjs`；git-bug BUG-1373 `49ec1dd` | 「黑水印被检出,但是原标示位没有标示」/「黑->污染水印,白名单->官方水印,剩下的是未筛选的水印…如果一个视频有黑+白->污染视频,如果一个视频全白->官方视频,如果一个视频白+未知->???」 |

## 1. 模块定位与边界

- **职责**：① 维护一份可编辑的**水印文字名单**（每条 black/white/middle 三态，**配置**，BL5）；② 候选读出时把文字与名单比对，命中取该条 state（候选面板的辅助注释）；③ **行级标记**（TG 入库行）唯一真源 = `WatermarkVerdict`（0 未标注/1 正常/2 脏水印），由入库前探测帧 OCR 或入库后 detect 产出，**不读名单**（BL5）。
- **标记 ≠ 配置**（BL5）：名单三态是「这条文字算黑/白/中间」的**配置**；标记是「这个条目有没有脏水印」的**判定**。两者正交，名单增删不改写标记，标记产出不依赖名单存在（空名单也出标记）。
- **不做什么**：
  - **不推翻 WM5**：黑名单不是识别前提。无黑名单时候选照常产出，只是无标识。
  - **不写 verdict / 不自动标脏、不自动忽略**：命中只是标识（BL2）。标原厂/标脏/忽略仍由人在候选面板显式点选，走既有 `PATCH` 端点。
  - **不做模糊语义判定**：黑名单匹配是确定的字符串包含（归一化后），不做相似度/AI 推断。
  - **不与 `media_mark` / `media_tag` 共享表或端点**（BL3）。
- **单一真源**：
  - 黑名单条目 = 新表 `watermark_blacklist`（全局，随库复制）。
  - 命中标识 = **查询时实时派生**（候选 text 与黑名单逐条比对），**不落库**到候选表——黑名单增删后，历史候选标识立即改变，无需重跑 OCR。
- **分层归属**：`orig-media`（建表 + 端点 + 派生）→ `orig-daemon`（注册路由）→ tauri-shell（api + UI）。

## 2. 匹配规则（判据可钉死）

1. 归一化：去首尾空白 + ASCII 大小写折叠（沿用 `ascii_fold()` 既有口径）；**不做 Unicode NFKC**，避免引入新规范化依赖和跨语言口径漂移。
2. 命中 = 候选 `text` 归一化后**包含**某条黑名单项（归一化后），或与之相等。包含方向为「候选 ⊇ 黑名单项」（黑名单项是水印特征片段，如站点名/频道名）。
3. 空名单 ⇒ 所有候选 `listState='new'`（不误报为黑/白）；`blacklisted=false`。
4. 空白/纯标点名单项拒绝写入（避免全命中）。
5. 派生结果字段 `listState: 'new'|'black'|'white'|'middle'` + `matchedText: string|null`（命中的那条名单原文），随候选 view 下发，**仅作候选面板的配置注释**；`blacklisted: bool` 保留为 `listState==='black'` 的兼容字段。
6. 未登记（无命中）= `new`，是候选面板的**待配置对象**（不是行级标记）；已登记按该条 state 标注，多条命中时按 black > middle > white 取代表态。**TG 入库行的标记不走这套分类**（BL5）。
7. **行级标记（BL5 唯一真源，BL15 组合口径）**：verdict 0 未标注 / 1 官方 / 2 污染。入库前 `probe_tg_media` 把抽样帧拼雪碧图送 watermark-detect OCR，按文字归并命中≥2 帧且首末跨度≥30s 准入 → 查每条准入文字在 `watermark_blacklist` 的态 → 组合推导：有黑(含黑+白)判污染(2)、非空全白判官方(1)、其余(白+未知/仅未知/中间态/无文字)判未定(0)、OCR 不可用/无帧判未标注(0)；入库后 `GET by-refs?withWatermark=true` 直接下发 `media_item.watermark_verdict`。单条视频与相册组同一路径（不按 isAlbum 分支）。

## 3. 数据模型

```sql
CREATE TABLE IF NOT EXISTS watermark_blacklist (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL UNIQUE,
    state      TEXT NOT NULL DEFAULT 'black',  -- black/white/middle，旧库 migrate 补列
    created_at INTEGER NOT NULL
);
```
- 与 `media_watermark_candidate`（候选）一对多无外键：名单是全局规则，不挂 item。
- 三态只有 black/white/middle；非法值归 black，绝不建第四态。旧库通过 `schema::migrate` 单独 pragma 探测 + ALTER 补列（BUG-032 纪律）。
- 与 `media_mark` / `media_item_mark` / `media_tag` 零共享（BL3）。

## 4. 端点契约

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/media/watermark-blacklist` | 列出全部名单项（带 state，按 created_at） |
| `POST` | `/api/media/watermark-blacklist` | 新增一项并给 state（缺省 black）；重名幂等并更新态；空白拒绝 422 |
| `PATCH` | `/api/media/watermark-blacklist/:id` | 只改该项 state；不识别、不写 verdict |
| `DELETE` | `/api/media/watermark-blacklist/:id` | 删除一项 |

- 候选端点 `GET /api/media/items/:id/watermark/candidates` 的每条候选带 `listState` / `blacklisted`（兼容） / `matchedText`（实时派生）。
- `GET /api/media/items/by-refs?...&withWatermark=true` 附带 `watermarks: { ref: {verdict} }`（BL5：0/1/2，来自 `media_item.watermark_verdict`），一次请求给 TG 入库行标记，禁止逐行 N+1；未入库的 ref 不出现，不误报成正常。后端 bool 只认 `true/false`，传 `1` 会 400。
- `POST /api/tg/monitor/probe` 结果附带 `watermark: {verdict,texts,reason,ocrOk,listStates}`（BL5/BL15：入库前探测帧 OCR 标记，名单态参与组合推导），与单条/相册共用；不写库。
- 名单端点与候选读端点都是纯读/轻写，**不触发** ffprobe / 缩略图生成。

## 5. 前端落点

- **TG 命中/组行——唯一主标记（BL5）**：`TgFilterPanel.tsx` 渲染 `data-testid="tg-filter-watermark-mark"` + `data-verdict={0|1|2}`，文案只取 `watermarkVerdictLabelKey()` 两态——脏水印(2，`text-danger`)/ 正常(1，`text-success`)；verdict=0 不渲染可见标记。**只有脏水印/正常两种标记，没有 new/old/黑/白/中间分类徽标**（`tg-filter-watermark-badge` 已删）。
  - 真源汇合于同一渲染函数 `watermarkMarkVerdict(u)`：已入库单元取 `by-refs?withWatermark=true` 的 `watermarks[ref].verdict`（一次请求，禁 N+1），未入库单元取入库前 `probes[u.key]?.result` 的识别文字名单态经 `deriveWatermarkVerdictFromStates()` 组合推导（BL15）；两者取组合（污染优先）。未入库行渲染层仍只展示黑水印(verdict=2)（BL13）；识别文字登记为黑/白后即时重算该单元探测 verdict。
  - 探测入口 `probeUnit` 挂在 `TgHitRow` 的 `children` 模板里，**单条视频与相册组共用**（用户复报「帧在组、视频单独」已按入口层收敛）；探测卡文案 `tg.probeFrames` 明示「已 OCR 自动识别水印（识别结果见本行标记）」。
  - 入库决策仍是勾选框唯一入口，**标记只提示不拦截**（BUG-1329 用户裁定不变）。
- 候选面板 `ItemEditDialog.tsx`（BL5 降级为**名单配置注释**，不再是行级标记）：候选行 `watermark-candidate-new` / 三态着色 / `watermark-new-count` / `watermark-candidate-blacklist-hit` 均**仅描述该文字在名单中的配置态**，供人在候选处配黑/白/中间，不进 TG 入库行、不写 `watermark_verdict`。
- 名单编辑器（输入→列表→三态下拉→删除）与候选区**同屏内联**，每行 `watermark-list-state` 原位切态；入口与 `media_mark` 自定义标记**分开**（BL3）；不新增设置分区。
- 筛选：`MediaLibraryPanel` 的 `watermarkVerdict` 筛选保持不动；水印标识不新造跨 item 筛选谓词（避免污染 `GET /api/media/items?watermarkVerdict=` 真源）。

## 6. 判据（verifier-first）

- L1 纯函数：`normalize` / `is_blacklisted`（含 ASCII fold、包含方向、空表、空项拒绝）单测 + 反向；`probe_mark_verdict()` 映射 0/1/2 单测 + 反向（空 OCR 成功→1 / OCR 有准入文字→2 / OCR 不可用→0）。
- L2 结构：静态核新表、三端点注册、候选 view 新增两字段、前端 verdict 标记 + 名单编辑器入口。
- L3 反向（改坏必 FAIL + exit 1）：删表/删字段/让命中写 verdict/让黑名单成为识别前提/复用 media_mark 表/把 TG 行标记改回分类徽标/让标记依赖名单 ⇒ 各自必红。
- L4 真栈：隔离 daemon 起库 → 建黑名单项 → 造候选 → 读候选断 `blacklisted=true` + `matchedText` → 删项 → 重读变 false（证明实时派生不落库）；另起 `probe` 断 `watermark.verdict∈{1,2}` 且空名单也能出标记。
- L5 真浏览器 DOM：TG 单条与组行都出现 `tg-filter-watermark-mark`（`data-verdict=1|2`），探测帧与标记同一行；候选面板名单编辑区增/删/改态后候选注释即时反映（不新增设置分区）。
- 2026-12-11 三态判据 `verify_watermark_three_state_list.cjs`：T1 三态列+旧库补列 / T2 视图读写与 PATCH / T3 候选 new/black/white/middle 派生 / T4 前端类型与改态 / T5 候选面板新徽标+待处理计数+三态编辑器（**仅为名单配置注释**）/ T6 已由 BL5 supersede 为 `tg-filter-watermark-mark` + verdict 常量、旧分类徽标必须不存在；反向四组必红，常态+teeth 10/10。
- 2026-12-11 终局判据 `verify_watermark_verdict_mark.cjs`（BL5）：V1 `probe_mark_verdict()` 0/1/2 / V2 探测帧送 OCR 不依赖名单 / V3 probe 结果带 `watermark` 且单条与组同路径 / V4 TG 行从 `probes[...]?.result?.watermark?.verdict` 取标记 / V5 只有脏/正常两态复用 verdict label / V6 无 new/black/white/middle 分类徽标 / V7 by-refs 下发 verdict 真源；初始旧实现 0/7 全红，最终 teeth 13/13 全绿（反向七组必掉）。
- 2026-12-11 判据 `verify_watermark_probe_recognized_texts.cjs`（BL6，用户「识别了状态呢?」）：OCR 认出的水印文字必须**可见 + 带名单态 + 可登记**。probe `watermark` 下发 `texts` + `listStates[{text,state,matchedText}]`（取自 `watermark_blacklist`，黑>中>白；**名单态是可视化选择，不是入库门禁、不写 verdict**）；探测结果区渲染每条文字 + 态徽标 + 「加入名单」入口（复用 `addBlacklist(text,'black')`，不写 verdict/不自动勾选入库）；空 texts 不渲染假「无水印」。旧实现 2/12（10 红），修复后 teeth 16/16。

## 7. 防止决策

1. 黑名单是识别**之后**的标识工具，不是识别前提（BL1）——判据不得让「无黑名单＝无候选」成立。
2. 命中只加标识、不写 verdict、不自动标脏（BL2）——判据反向项钉死。
3. 黑名单与标记/标签零共享表与端点（BL3）。
4. 命中标识实时派生、不落库——黑名单增删历史候选立即变。
5. OCR 插件运行时（BUG-1250 剩余链路）是另一条独立工作；本规格不等待它——候选数据结构已存在，可先用存量/夹具候选验证黑名单链。

## 8. OCR 识别能力底线（BL7，2026-12-11）

真实用户帧（1280×720 probe 格）上半透明浅灰水印叠在复杂暗背景上；真实 tesseract 5 + `chi_sim+eng` 对照结论：

| 组合 | 结果 |
|---|---|
| 原图 / 灰度 / 普通对比度 + 4× 放大 + psm11 | 只回 `叶` / `4831` / `IV` 等垃圾碎片 |
| 4× 放大后做亮色通行 + psm11 | `2048a!` 等碎片 |
| **原生尺寸亮色通行 + psm6**（BT.601 灰度 − 高斯模糊背景，半径≈格宽/107，gain=5/base=100） | `2048ai.vip` / `观看完整视频` / `@MXvip5` 的近似串稳定可读 |

实现落点：`download-engine/crates/orig-watermark-detect/src/main.rs`

- `bright_pass_tile()`：显式 BT.601 灰度（禁用 `image::to_luma8` 的 BT.709）、灰度减局部高斯模糊背景，只保留亮于背景的笔画；半径 `bright_pass_radius()` 可 env 覆盖并钳在 2..=40。
- 每格两条 OCR 路径：原放大图 psm11（bbox 倍率 = `upsample`）+ 原生亮色通行图 psm6（bbox 倍率 = 1）。两路 hits 取并集后按 `(frame,text,bbox)` 去重。
- `parse_tsv()` 丢弃纯符号碎片（至少 2 个字母/数字/汉字，与 media 侧 `watermark_text_key` 同口径）。
- 文案落点：`tg.probeNoText` 中/英都必须表达「OCR 未读出文字，**不代表无水印**，请看上方抽样帧」；禁止「未识别出水印文字」这类等价于「没水印」的绝对化表述（判据 P5a/P5b）。

判据：`verify_watermark_brightpass_preprocess.cjs` 常态 13/13 + 9 组反向证伪，`--teeth` 合计 22/22。L4 真栈用用户实际帧经真实发布插件 `/watermark/detect` 复验：frame0 从 29 条（含大量纯符号碎片）降到 8 条候选，保留 `观肴完堕砚颊`（观看完整视频）与 `侧xv童p5`（@MXvip5）。

| `BL9` | 2026-12-11 用户复报同一句「OCR 未读出文字」并附更清晰截图（`黄豆魔改短剧`/`hddj42.com`/`黄豆短剧`/`hddi48.com`）。直连部署插件 `--ocr-file` 读全水印 ⇒ 引擎与模型没问题；真 `POST /api/tg/monitor/probe` 却回 `watermark-ocr-engine-unavailable`。根因：provider 只注入 orig-daemon，orig-tg 的 AppState 里是 None，入库前探测永远拿不到插件。把 HTTP provider 提进 orig-media，daemon 与 tg 共用唯一实现，选插件仍只看 provides | 本文件 §10；`verify_probe_detector_wiring.cjs` | 「@image 还是OCR 未读出文字（不代表无水印，请看上方抽样帧）」 |

## 9. OCR 后端选型（BL8 终局，2026-12-11：PP-OCRv5）

§8「调参数就能读」与 BL8 中途的「系统 OCR 够用」都被真实帧证伪。用户裁定：
**「如果 Paddle 好，那就移除系统的，测一下才能决定」**。同帧实测三引擎后，
终局选 **PP-OCRv5（PaddleOCR）**，系统 OCR 后端整体移除（`winocr.rs` 删除、
Cargo 去 `Media_Ocr` feature）。

| 引擎 | `野果短剧` 帧 | `黄豆短剧` 帧 | 依赖 |
|---|---|---|---|
| tesseract 5 | 碎片 | 20 余种预处理全碎片 | installer 落工具 |
| Windows.Media.Ocr | `》野《剧`（缺字） | `hddi41 工 0 m`（缺字） | 随系统 |
| **PP-OCRv5** | **`野果短剧` 0.98** | **`黄豆魔改短剧` + `hddj30.com`** | 模型 21MB 随仓库 |

实现落点：

- `src/ppocr.rs`：det（DB 文本检测）→ 4-连通域取行框（近似 DB unclip）→ rec（CRNN+CTC）→
  CTC 贪心解码 + `ppocrv5_dict.txt`（18383 条）。`ort` 静态链接 onnxruntime，
  运行时无 DLL；Session 用 `OnceLock<Result<Mutex<Engine>, String>>` 缓存并串行化。
- 模型落 `download-engine/models/ppocr/`：`ch_PP-OCRv5_det_mobile.onnx`（4.8MB）+
  `ch_PP-OCRv5_rec_mobile.onnx`（16.6MB）+ `ppocrv5_dict.txt`。
  解析顺序 `ORIG_PPOCR_DIR` → `<exe>/models` → `<exe>/models/ppocr`。
- **行级输出 + 中文空格压缩**：`野 果 短 剧` → `野果短剧`（只压与汉字相邻的空格，
  保留 `HD 黄豆瓣短剧` 的词间隙）；碎片闸门「实义字符 ≥2 且占比 ≥0.5」。
- **分辨率门槛（本轮新发现，与引擎同等重要）**：rec 输入高固定 48px。同一帧
  1920×1080 逐级下采样的 ffmpeg q4 真产物：
  | 格尺寸 | 中文水印识别 |
  |---|---|
  | 1920 / 960 / 768 | `黄豆魔改短剧`（原文） |
  | 640 | `黄豆廣改短剧` |
  | 512 | `黄豆改短剧` |
  | **384（旧默认）** | **`简豆隔改短期`** |
  因此两处同时改：① 小格按整数倍放大到短边 ≥ 640（有界 ×6，短边够大则 ×1），
  bbox 除以倍率还原格内坐标；② 雪碧图默认 `tile_long` 384 → 768
  （256/384/512/768 四个允许档中满足 OCR 的最小档，见 `feature-preview-frames.md`）。
  768 放大 ×2 后仍能读回 `黄豆魔改短剧` + `hddj30.com`，不会因放大退化。
- **降级**：PP-OCRv5 不可用时才回 §8 的 tesseract 两路；两者都没有时返回真错误，
  绝不静默空候选。tesseract 缺失不再阻塞 PP-OCRv5 主路径。

判据：`verify_watermark_ppocr_engine.cjs` P1–P9 常态 9/9，`--teeth` 18/18
（9 组反向：删 ppocr / 去 ort / 加回系统 OCR / 去字典 / 去空格压缩 /
不放大 / bbox 不还原 / 去降级守卫 / 格退回 384）。
真栈证据：ffmpeg q4 生成的 768 雪碧图 4 帧经真实插件 `/watermark/detect`
稳定给出 `黄豆魔改短剧` ×4。

## 10. 入库前探测也必须有水印 provider（BL9，2026-12-11）

用户第三次报同一句文案，截图水印比以往都清晰：顶部 `黄豆魔改短剧` / `hddj42.com`、
中部 `黄豆短剧` / `hddi48.com`、底部 `观看完整视频` / `TG搜：@MXvip5`。
先把用户那一帧直连**部署后的**插件：`--ocr-file` 七行全中，引擎与模型都正常。
再打真探测端点：`POST /api/tg/monitor/probe` 回
`watermark:{ocrOk:false,reason:"watermark-ocr-engine-unavailable",texts:[],verdict:0}`。

根因是**宿主装配缺口，不是 OCR**：`watermark_detector` 只在 orig-daemon 的
AppState 里注入；`/api/tg/monitor/probe` 注册在 orig-tg 进程，它的 AppState
`watermark_detector=None`，探测在入口就返回不可用，界面只能显示「OCR 未读出文字」。

落地：把守护进程里的 HTTP provider 原样提到 `orig-media::watermark_plugin`，
`HttpPluginWatermarkDetector::new(data_root)` 由 daemon 与 orig-tg 共同构造；
`data_root_from_db_path()` 把 `<root>/tg/store.db` 归一到 `<root>`，
显式 `ORIG_TG_DATA` 由调用方优先。注册表真源仍是 `<data_root>/plugins/plugins.toml`，
选插件仍只看 `provides` 含 `watermark-detect`，不按插件名分支；
provides / 超时 / 回环校验与 daemon 原实现逐条一致。

判据：`verify_probe_detector_wiring.cjs` D1–D7 常态 7/7、`--teeth` 15/15
（8 组反向：去注入 / 注入非 provider / 不导出模块 / 按插件名选 /
daemon 回私有实现 / 缺 provider 静默 / 换注册表路径 / 放开非回环）。
真栈复验以 `POST /api/tg/monitor/probe` 的 `watermark.ocrOk=true` 且 texts 含
`黄豆魔改短剧` / `hddj42.com` 为准，不以「provider 字段非 None」冒充。

## 11. 功能面补齐：组内多视频 / 折叠布局 / 名单配置 / 默认关闭规则（BL10，2026-12-11）

用户在 OCR 可用后继续 NG：功能面仍是「针对单个视频」，一组多个视频只探第一条；
识别组件把卡片撑高；配置页没有黑/白名单设置；「水印入哪里」「下次直接失败规则从哪里来」没有配置入口。
裁定以用户三项选择为准：探测组内全部视频；名单仍是配置/提示，新增独立默认关闭的规则并按集验证；
探测结果默认折叠一行。

### 11.1 组内多视频探测
- `probeTargetsOf()` 枚举单元内所有 `type === 'video'` 或 `mimeType` 为 video 的成员，
  按 `channelId:messageId` 去重；没有视频的相册组退回第一成员，保持旧行为不倒退。
- 有界并发 `PROBE_CONCURRENCY = 3`：批内 `Promise.all`、批间串行，避免大量视频一次打满 TG/Range。
  旧 seq 在每批后校验，面板切走或重探时丢弃旧结果。
- `mergeProbeOutcomes()` 组级聚合：verdict 取最脏（2 > 1 > 0）、OCR 文字与名单态按 text 去重、
  status/frames/format 取第一条成功结果；单条视频走同一函数，行为不变。

### 11.2 默认折叠
- 主入口 `TgFilterPanel` 与副入口 `TgPanel` 的探测结果都默认折叠成一行摘要（探测视频数 / 识别文字数 / 展开）。
- 五帧、识别文字、名单态与登记入口只在展开后渲染：`tg-filter-probe-toggle` /
  `tg-filter-cache-probe-toggle` 的 `data-expanded` 是真源。
- `verify_bug1341_precheck_frames_viewable.cjs` 的 L5 在读帧前先点一次展开：判据仍是五帧 1:1，
  只是适配用户指定的折叠交互，不把「默认可见」写回判定。

### 11.3 名单配置与登记
- 设置页新增 `watermark-list-settings`：输入→加入→列表→黑/白/中间原位改态→删除，
  全部复用既有 `GET/POST/PATCH/DELETE /api/media/watermark-blacklist`；不新造第二份名单真源。
- 探测结果「加入名单」不再硬编码 black：每条文字旁可选 black/white/middle，
  `addBlacklist(text, state)` 一次写入；写后按新态刷新徽标。

### 11.4 默认关闭的按集规则
- `AppSettings.tgSkipWatermarkHit?: boolean` 默认 false，老配置缺字段也按关闭；
  开关在 TG 过滤工具栏（`tg-filter-skip-watermark`），与字节态/登记态开关正交。
- 规则来源只有两处：`watermarkRuleHitOf()` 读该集探测 `verdict === 2`，或识别文字 `state === 'black'`。
  不写 verdict、不改名单、不把名单变成全局门禁（BL6 语义保留）。
- 开启后命中集自动从勾选态剔除、不进全选作用域，并显示 `tg-filter-watermark-skip` 计数与逐集标记；
  用户仍可手动勾选覆盖该集。入库提交口径仍是「勾选 ∩ 可见」，规则不是不可拒绝的门禁。
- 判据 `verify_watermark_group_probe.cjs`：A1–A3 组内探测、B1–B3 双入口折叠、C1–C3 名单配置、
  D1–D8 默认关闭规则与提交口径；常态 17/17，`--teeth` 另有 16 组反向全红，合计静态 33/33；
  `--live` 真浏览器再验默认折叠→展开五帧、规则开关持久化与设置页名单入口，22/22
  （改坏后对应判据必 FAIL + exit 1）。

## 12. 水印展示与入库语义（BL11 → BL13 修正，BUG-1362，2026-12-14）

> 编号沿革：BL11（BUG-1351，2026-12-11）曾要求「三色全渲染 + OCR 文字作内容标识 + 入库确认闸门」。
> 2026-12-14 用户推翻后两项，原话：「没入库的水印不应该展示. 这里不是展示你解析出来水印的地方,
> 而是展示黑水印的地方. 水印是否黑入库时也不影响! 但是入库后对应的水印标识(媒体库)中需要正确标识.」

### 12.1 未入库行只展示黑水印

- TG 命中行（未入库）**只渲染黑水印**：`markVerdict === WATERMARK_VERDICT_DIRTY`（verdict=2）才出现
  `tg-filter-watermark-mark`；verdict 0/1 不占位。
- 未入库行**不展示** OCR 解析出的水印原文：`watermarkTextOf` / `tg-filter-watermark-text` /
  `data-watermark-text` 全部删除（P10：连专用通路一起删）。
- 探测结果区（用户主动点「探测」才展开）仍可显示识别文字与名单态 —— 那是证据区，不是命中列表。

### 12.2 水印不影响入库

- `submitIngest` 不读水印状态：无确认弹窗、无「是否接受该水印」闸门、不按 verdict 拦截。
- 副入口 `FilterCacheDialog` 同口径：无 `confirmCacheWatermark`、无内联确认条。
- 黑 != 不可入库（BL5 语义保留）：要跳过可显式开启 BL10 规则，规则是筛选不是门禁。

### 12.3 入库后媒体库正确标识

- `media_item.watermark_verdict`（0/1/2）仍是行级标记唯一真源（BL5/BL12 不变）。
- 媒体库三处必须正确渲染三态：`MediaCard.tsx`、`FileListView.tsx`、`SeriesDetail.tsx`
  统一走 `watermarkVerdictLabelKey`；`watermarkColorOf`（2→black / 1→white / 0→unconfirmed）保留复用。

**BL14 落地（BUG-1370，2026-12-15）：探测识别的脏水印按源入库即标示。**

用户原话：「水印和入库水印对应，如果有黑名单水印，入库的时候直接标示出来」「我只要正确的标示状态(不需要详细,需要认识视频态)」「数据绑定的是源，不是笼统的集」。此前把 A 域（TG 插件）两条裁定错套到 B 域（媒体库）：BUG-1352 D1 管「不替人标正常」、BUG-1362 W4 管「不拦入库」，都不管「把识别到的脏标到源上」。本次补齐这条按源链路，与前两条正交：

- 探测结果 `probes[key].result.watermark.verdict` 在 `submitIngest` 经纯函数
  `domains/tg/ingestWatermarkVerdict.ts::ingestWatermarkVerdicts()` 按**源**（messageId）
  收敛成只含 verdict=2 的映射，随 `enqueueCacheTask.watermarkVerdicts` 下发。
- 后端 `EnqueueCacheReq::watermark_verdicts` 接收；T0 登记循环（`routes.rs`）在那个**源条目**建好后、
  入队响应返回前，用同一个 `update_media_item` 内核写 `media_item.watermark_verdict=2`。
- **只写确定态（BL15 起 1 官方 / 2 污染）**：verdict=0/非法/缺失一律不写——未定不冒充官方、也不冒充污染。
- **不拦入库**：标示失败只记日志、不阻断入队（W4 保留）；不弹确认、不改勾选。
- **绑定源不绑集**：键是 messageId、写入目标是单条 `media_item`；同集多源各自判定，不聚合到剧集/集级字段。

### 12.4 判据

- `verify_bug1362_unregistered_watermark_hidden.cjs`：W1–W5 + 4 组牙齿 = 9/9；`--live` 7/7。
- `verify_watermark_color_ingest_confirm.cjs` 重写为 W1–W6 + 8 组牙齿 = 14/14。
- `verify_watermark_verdict_mark.cjs` V5、`verify_watermark_manual_verdict_source.cjs` MV4 同步改口径。
- `verify_bug1370_ingest_watermark_by_source.cjs`（BL14）：S1–S8 结构 + B1–B6 真跑纯函数（按源/只脏/同集互斥/缺失/非法/幂等）+ 6 组牙齿；`--live` 按源回读 22/22（脏源=2、同批未标源=0、清理无残留）。旧实现 1/13 exit 1。

## 13. verdict 只由人工标示驱动（BL12，BUG-1352，2026-12-12；2026-12-15 由 BL15 取代）

> 2026-12-15 BUG-1373（BL15）推翻本节「探测 verdict 不参与判定」的口径：verdict 改由名单态组合推导；人工 verdict 仍保留在媒体库条目编辑与已入库标记汇总中。本节其余内容仅作历史沿革保留。

用户 2026-12-12 裁定原话：「D1 配置中人为标示,不然为什么要3个选项,而不是黑/白?」
这条收紧 BL2/BL5 的「裁定权在人」：探测 OCR 认出文字只回答"是什么水印"，
**不得**让机器把条目显示成「第三方脏水印」（verdict=2）。

- 行级标记唯一真源仍是 `media_item.watermark_verdict`，但从此只由用户在媒体库配置里写入
  （0 未标 / 1 原厂 / 2 第三方脏）；探测结果里的 `watermark.verdict` 仅作 OCR 证据，
  TG 行显示与按集跳过规则都不得读它。
- TG 面板新增纯函数 `manualWatermarkVerdict(refs, verdicts)`：只汇总已入库条目的 verdict，
  脏(2) > 正常(1) > 未标(0)；无 ref / 空值忽略。单条与组共用同一入口，不写库。
- OCR 文字仍以 `data-watermark-text` 显示在折叠行，并作为入库接受确认闸门的作用域；
  按集跳过规则只认配置中的黑态名单（`listStates[].state === 'black'`），机器 verdict 不参与。
- 对 BUG-1350 选主无影响：`auto_pick_primary_on()` 本来就只读用户写入的 verdict，不回写。
- 判据 `verify_watermark_manual_verdict_source.cjs`：P1–P5 真跑纯函数行为 +
  MV2/MV3/MV4 数据流锚点 + 4 组反向证伪 = 12/12；`verify_watermark_verdict_mark.cjs`
  V4/V5 同步改为人工标示与三色可见，15/15。真栈正向受 BUG-1340 探测帧限制时如实 SKIP，
  不以探测 unknown 冒充实现失败。

## 14. 水印组合判定（BL15，BUG-1373，2026-12-15）

用户 2026-12-15 截图 NG 两条：① 黑水印被探测检出但 TG 行原标示位为空；② 名单/判定语义混乱。
裁定原话：「黑->污染水印,白名单->官方水印,剩下的是未筛选的水印,没选择不清楚什么水印,我给你个水印你能直接告诉我是不是官方水印吗? … 如果一个视频有黑+白->污染视频,如果一个视频全白->官方视频,如果一个视频白+未知->???」

### 14.1 语义与组合规则

| 名单态 | 语义 |
|---|---|
| `black` | 污染水印（第三方） |
| `white` | 官方水印 |
| `middle` | 中间态（未定性） |
| `new`（未登记） | 未知 |

视频级 verdict 由该视频**全部已准入识别文字**的名单态组合推导（Rust `probe_mark_verdict(list_states, ocr_ok)`，前端 `deriveWatermarkVerdictFromStates()` 同口径）：

| 组合 | verdict | 说明 |
|---|---|---|
| OCR 不可用/无帧 | `0` 未标注 | 绝不冒充官方 |
| 任一命中 `black`（含黑+白） | `2` 污染 | 有黑即污染 |
| 非空且全部 `white` | `1` 官方 | 全白=官方 |
| 白+未知 / 仅未知 / 含 `middle` / 无识别文字 | `0` 未定 | 无法确认官方，也不判污染 |

### 14.2 落点

- 后端 `probe_frames_watermark_mark` 先 `probe_list_states_for_texts()` 再 `probe_mark_verdict_at(&admitted, &state_names, true, "")`；`listStates` 随 `watermark` 下发。名单仍不拦截入库（BL6）。
- 前端 `watermarkMarkVerdict(u)` = `manualWatermarkVerdict(...)` 与未入库探测派生 verdict 的组合（`Math.max`）；未入库行渲染层仍只展示 `verdict=2` 黑水印（BL13）。`registerRecognizedText` 登记黑/白后即时重算该单元 `probes` 的 `listStates` 与 `verdict`。
- 组级 `mergeProbeOutcomes` 改组合语义：任一成员污染⇒2、全部成员官方⇒1、其余⇒0（不再用 1 压过 0）。
- 按集跳过规则 `watermarkRuleHitOf` 命中污染（`verdict=2` 或名单黑态）。
- 入库透传 `ingestWatermarkVerdicts` 只写确定态 1/2；后端 `ingest_source_verdict` 按源写 `media_item.watermark_verdict`。
- 文案：`media.watermark.stateBlack`「污染水印」/`stateWhite`「官方水印」/`newBadge`「未知」/`dirty`「污染水印」/`original`「官方水印」/`tg.watermarkColor.black`「污染水印」/`white`「官方水印」/`unconfirmed`「未确认」。

### 14.3 判据

- `verify_bug1373_watermark_combination_verdict.cjs`：C1–C6 结构+真跑，`--teeth` 8 组反向全红（14/14）。
- `verify_watermark_manual_verdict_source.cjs` 改写为组合口径（17/17）；`verify_watermark_verdict_mark.cjs` V1/V2/V4 改组合口径（15/15）；`verify_watermark_group_probe.cjs` A3/D3 改组合口径（33/33）；`verify_bug1370_ingest_watermark_by_source.cjs` 扩为确定态 1/2（20/20）。
- Rust 单测 `probe_mark_verdict_combines_list_states_bug1373` / `ingest_source_verdict_writes_only_determinate_bug1373` 全过（14/14）。
