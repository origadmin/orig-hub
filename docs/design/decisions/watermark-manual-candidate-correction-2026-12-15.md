---
status: decided
author: AI（架构会话）
date: 2026-12-15
topic: media-library
module: engine+shell
decided-by: 用户（2026-12-15「xunse.org 没识别出来，能不能手动纠正对应文字的正确率的？」）
decided-at: 2026-12-15
landed-in: 代码位置（见 §5：schema.rs / routes.rs / api/media.ts / ItemEditDialog.tsx / domains/media/watermarkCorrection.ts）
superseded-by: —
scope: 水印候选证据支持人工补录、纠正文字与标注可信度；媒体判定权仍 100% 在人
enforced-by: 改候选契约或候选面板前先对齐 §3
ref: git-bug BUG-1377；docs/design/specs/feature-watermark-candidate-backend.md §10；docs/design/specs/feature-watermark-blacklist.md §14
---

# 水印候选人工纠正与可信度（BUG-1377）

## 0. 一屏速查

| 用户报障 | 根因落点 | 裁定 |
|---|---|---|
| 右下角 `xunse.org` 人眼可读但 OCR 不形成候选 | OCR 命中前置阈值与候选准入都可能滤掉浅灰小字；候选表没有人工补录入口 | 候选面板增加人工补录：文字 + 0–100 可信度，直接形成一条人工候选 |
| 识别出的文字写错，无法纠正 | 候选 `text` 只有 OCR 写入路径；PATCH 只收 verdict | 已有候选可在原位纠正文字与可信度，保留 `originalText` 作为原识别证据 |
| 想让补录文字参与黑/白标识 | 名单派生只读取候选 `text` | 补录/纠正后的文字立即按 `blacklist_fold` 派生 `listState`，不重跑 OCR |
| 担心补录改变判定 | `media_item.watermark_verdict` 真源唯一 | 补录/纠正端点只写候选表，不调用 `ItemPatch`；判定仍由用户点原厂/污染/忽略 |

## 1. 现象与证据

- 用户截图可见三处同屏水印：右上「黄豆改编短剧 / hddj33.com」、左上偏中「黄豆短剧 / hddj41.com」、右下浅灰 `xunse.org`。
- `ItemEditDialog.tsx:501-595` 候选区只渲染 OCR 候选与三个裁定按钮；无补录/纠正文字入口。
- `api/media.ts:1682-1693` 与 `routes.rs:9595-9599` 的 PATCH 契约只有 `verdict`。
- `schema.rs:217-235` 候选表无 `confidence` / `source` / `original_text`，`routes.rs:8401-8448` 视图也不下发。
- `TgFilterPanel.tsx:2088-2165` 探测帧识别文字区只有「登记到名单」，没有补录漏检文字的入口。

## 2. 查重

| 既有编号 | 关系 |
|---|---|
| BUG-1250 / BUG-1230 | 建立 OCR 运行时与候选表；本单补人工纠正证据，不改检测链路。 |
| BUG-1362 / BUG-1373 | 解决名单标识与 verdict 组合；本单复用 `blacklist_fold` 与 BL15，不改判定语义。 |
| BUG-1376 | 补普通频道详情水印探测入口；本单只让候选证据可纠正，不动动作槽。 |

## 3. 设计判据

### 3.1 数据契约

| 判据 | 标准 |
|---|---|
| E1 | `media_watermark_candidate` 新增 `source TEXT NOT NULL DEFAULT 'ocr'`、`confidence REAL NOT NULL DEFAULT 0`、`original_text TEXT`；新库在 `CORE_DDL`，旧库走独立 pragma 探测 + ALTER，不塞进建表批。 |
| E2 | `source` 只有 `ocr` / `manual`；人工补录为 `manual`，纠正 OCR 候选后保留 `originalText` 并标 `manual`。 |
| E3 | `confidence` 为 0–100 数值；OCR 候选默认 0（未知），人工补录/纠正由用户输入，前端与后端均校验。 |
| E4 | 候选视图下发 `source` / `confidence` / `originalText`；`blacklisted` / `listState` 仍由修正后 `text` 实时派生。 |

### 3.2 写入与幂等

| 判据 | 标准 |
|---|---|
| W1 | 新增 `POST /api/media/items/:id/watermark/candidates/manual`，body `{text, confidence}`；仅写候选表，不写 `media_item.watermark_verdict`。 |
| W2 | 扩展 `PATCH /api/media/items/:id/watermark/candidates/:cid`，可选 `{text, confidence}`；只改证据字段，不写 item verdict。`verdict` 字段仍走原路径。 |
| W3 | 同一条目按 `blacklist_fold(text)` 归一化判重：重复补录更新已有候选可信度，不产生第二条；纠正成已有文字时合并到既有候选。 |
| W4 | 人工候选排序列前，避免落在滚动区外；忽略态候选仍按既有 `includeIgnored` 口径。 |
| W5 | 空文字、纯标点、非数字/越界 confidence 返回 422；不落库、不弹成功。 |

### 3.3 UI 与验证

| 判据 | 标准 |
|---|---|
| U1 | 媒体库条目编辑候选区提供补录输入（文字 + 可信度 + 按钮）与逐行纠正入口；DOM 锚点固定为 `watermark-manual-*` / `watermark-candidate-correct*`。 |
| U2 | 候选行显示 `人工` 来源、可信度百分比、原识别文字；补录后即使 OCR 零候选也可见。 |
| U3 | 补录/纠正成功后只刷新候选列表，不把 `watermarkVerdict` 自动改成 1 或 2；用户仍点既有三按钮裁定。 |
| U4 | 纯函数 `normalizeWatermarkCorrection()` 真跑：合法输入裁剪并回显；空文字/越界/NaN 必失败。 |
| U5 | teeth：删除补录入口、让补录写 item verdict、去掉原识别字段、去掉幂等合并，各自必红。 |

## 4. 不做的事

- 不改 OCR 引擎、阈值、模型或雪碧图生成；不保证 `xunse.org` 以后自动识别出来。
- 不把人工可信度当机器判定阈值；不以可信度自动写 verdict、自动拦截入库。
- 不改全局名单三态语义，不在补录时顺手写黑名单。
- 不在 TG 入库前探测里持久化候选（没有 item id）；该项沿用既有「登记文字到名单」入口。

## 5. 代码落点

| 落点 | 变更 |
|---|---|
| `download-engine/crates/orig-media/src/schema.rs` | 新库 DDL 三列 + 旧库 ALTER 迁移 + 迁移幂等单测。 |
| `download-engine/crates/orig-media/src/routes.rs` | 候选视图字段、人工补录端点、PATCH 可选证据字段、幂等合并、纯函数与 Rust 单测。 |
| `download-engine/crates/orig-daemon/src/routes.rs` | 注册人工补录路由。 |
| `tauri-shell/src/domains/media/watermarkCorrection.ts` | 新增纯函数 `normalizeWatermarkCorrection()`。 |
| `tauri-shell/src/api/media.ts` | `WatermarkCandidate` 契约扩展；`addManualWatermarkCandidate()` / `correctWatermarkCandidate()`。 |
| `tauri-shell/src/components/media/ItemEditDialog.tsx` | 补录表单、逐行纠正 UI、来源/可信度/原识别展示。 |
| `tauri-shell/src/i18n/locales/*.json` | 补录/纠正/来源/可信度文案（至少 zh-CN / en-US）。 |
| `tauri-shell/verify/verify_bug1377_manual_watermark_correction.cjs` | 新增静态 + 纯函数 + teeth + 真 DOM 判据。 |
| `tauri-shell/verify/MANIFEST.md` | 登记新判据。 |

## 6. 验收判据

- Rust 单测：旧库迁移补三列且幂等；confidence 校验；重复补录不新增候选；纠正后 originalText 保留；补录/纠正不写 item verdict。
- Node verifier：静态 S1–S6 + 纯函数 P1–P3 + teeth T1–T4 + live R1–R3。
- 构建：`npm run build`（tsc + vite）通过；`python scripts/check-docs.py` fail=0。

## 7. 不做项对既有裁定的影响

BL2 / WM6 / BL15 均不变：机器仍只列候选和标识，不写原厂/第三方判定；verdict 真源仍为 `media_item.watermark_verdict`，由人工裁定端点写入。人工补录只是把人眼已经读到的水印文字纳入候选证据链。

## 8. 讨论节点台账

| 节点 | 结论 | 触发原话或时机 |
|---|---|---|
| M1 | 补录/纠正是证据写入，不是判定写入；不写 `media_item.watermark_verdict` | 用户问「手动纠正对应文字的正确率」，结合 WM6/BL2 既有裁定 |
| M2 | 同一条目按归一化文字幂等，避免纠正后重复候选 | 防止人工补录变成新的重复数据源 |
| M3 | TG 入库前探测无 item id，本轮不持久化人工候选；已有「登记文字到名单」沿用 | 范围纪律：用户报的是候选识别与纠正，不扩到探测持久化 |
| M4 | 人工可信度只作展示与排序证据，不自动改变候选准入/verdict | 防止「正确率」被误实现为机器判定 |
