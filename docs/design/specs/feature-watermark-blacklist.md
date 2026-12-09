---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「检查出的视频帧水印带上标识,是否是黑名单列表中的. 入库筛选看标识快速确认」）
decided-at: 2026-12-09
landed-in: 2026-12-09（BUG-1250 黑名单标识实现；OCR 运行时仍独立未闭环）
superseded-by: —
scope: 水印候选文字黑名单：可编辑文字列表、候选命中标识、筛选快速确认；不把判定权交给机器
enforced-by: 规格先行于代码；命中只是标识不写 verdict；原厂/第三方裁定权 100% 在人（WM6 不推翻）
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

## 1. 模块定位与边界

- **职责**：① 维护一份可编辑的**水印文字黑名单**；② 候选列表读出时，逐条把候选文字与黑名单比对，给出`命中/未命中`标识；③ 让用户在候选面板与筛选里看到该标识，快速确认脏水印视频。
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
3. 空黑名单 ⇒ 所有候选 `blacklisted=false`（不误报）。
4. 空白/纯标点黑名单项拒绝写入（避免全命中）。
5. 派生结果字段 `blacklisted: bool` + `matchedText: string|null`（命中的那条黑名单原文），随候选 view 下发。

## 3. 数据模型

```sql
CREATE TABLE IF NOT EXISTS watermark_blacklist (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
```
- 与 `media_watermark_candidate`（候选）一对多无外键：黑名单是全局规则，不挂 item。
- 与 `media_mark` / `media_item_mark` / `media_tag` 零共享（BL3）。

## 4. 端点契约

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/media/watermark-blacklist` | 列出全部黑名单项（按 created_at） |
| `POST` | `/api/media/watermark-blacklist` | 新增一项；重名幂等；空白拒绝 422 |
| `DELETE` | `/api/media/watermark-blacklist/:id` | 删除一项 |

- 候选端点 `GET /api/media/items/:id/watermark/candidates` 的每条候选**新增** `blacklisted` / `matchedText` 两个字段（实时派生）。
- 黑名单端点与候选读端点都是纯读/轻写，**不触发** ffprobe / 缩略图生成（M5 纪律）。

## 5. 前端落点

- 候选面板 `ItemEditDialog.tsx`：候选行加命中标识徽标（`data-testid="watermark-candidate-blacklist-hit"`），附命中的黑名单原文；命中项可一眼分辨。
- 黑名单列表编辑（输入→列表→删除）与候选区**同屏内联**，入口与 `media_mark` 自定义标记**分开**，不混在一个浮层（BL3）；不新增设置分区（减少导航膨胀，也呼应用户「按钮越来越多」的整理诉求）。
- 筛选：`MediaLibraryPanel` 的 `watermarkVerdict` 筛选保持不动；黑名单标识用于候选面板内快速确认，不新造一套跨 item 筛选谓词（避免污染 `GET /api/media/items?watermarkVerdict=` 真源）。

## 6. 判据（verifier-first）

- L1 纯函数：`normalize` / `is_blacklisted`（含 ASCII fold、包含方向、空表、空项拒绝）单测 + 反向。
- L2 结构：静态核新表、三端点注册、候选 view 新增两字段、前端标识徽标与编辑入口。
- L3 反向（改坏必 FAIL + exit 1）：删表/删字段/让命中写 verdict/让黑名单成为识别前提/复用 media_mark 表 ⇒ 各自必红。
- L4 真栈：隔离 daemon 起库 → 建黑名单项 → 造候选 → 读候选断 `blacklisted=true` + `matchedText` → 删项 → 重读变 false（证明实时派生不落库）。
- L5 真浏览器 DOM：候选面板同屏显示命中徽标；其内联黑名单编辑区增/删后候选徽标即时反映（不新增设置分区）。

## 7. 防止决策

1. 黑名单是识别**之后**的标识工具，不是识别前提（BL1）——判据不得让「无黑名单＝无候选」成立。
2. 命中只加标识、不写 verdict、不自动标脏（BL2）——判据反向项钉死。
3. 黑名单与标记/标签零共享表与端点（BL3）。
4. 命中标识实时派生、不落库——黑名单增删历史候选立即变。
5. OCR 插件运行时（BUG-1250 剩余链路）是另一条独立工作；本规格不等待它——候选数据结构已存在，可先用存量/夹具候选验证黑名单链。
