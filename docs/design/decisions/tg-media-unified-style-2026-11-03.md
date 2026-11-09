---
status: draft
author: 主理人（补标，未考据）
date: 2026-11-03
topic: tg
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# TG 媒体统一样式设计（BUG-735 复报落地）

- 日期：2026-11-03
- 关联：`docs/bugs/BUG-735.md`（复报已并入）、`docs/standards/style.md`、`docs/standards/ui-regions.md`
- 性质：样式设计稿（先静态评审，确认后再改组件）

---

## 0. 目标

把"TG 媒体消息 / 命中 / 成员"在**所有界面**收敛到**唯一一种外观与一套渲染原语**，消灭当前
4+ 套写法与"图/视频两套组件"。用户裁定："整体样式采用查询方案，在这个基础上补上剩余内容。"

设计铁律：**所有 TG 媒体缩略图只有 `TgThumb` 一个原语；照片与视频**同框**（固定方框 + 内容居中
`object-contain`），视频带 ▶ 角标；外观上图/视频完全一致，**不再有 `PhotoBlock`/`VideoBlock` 两套组件、
不再有独立的类型文本列**。

> ★ 2026-11-03 第 2 批修正（用户「小图大小不一致,视频和图片显示方式有差异. 应该需要固定框大小,
> 内容采用居中方式」）：本稿原写「照片 1:1、视频 16:9」两套框形 —— **已推翻**，改为
> **框形只由档位决定（全部方框）、内容居中**。详见 `docs/design/decisions/tg-ingest-surface-unification-2026-11-03.md`。

---

## 1. 单一原语：`TgThumb`（扩展而非新增）

现有 `components/tg/TgThumb.tsx` 已是正确方向，本次只扩展、不再造第二份：

- **外观**：照片 1:1 盒、视频 16:9 盒，`object-cover` 统一填满（不再 `object-contain` 留黑边）；
  视频右下角 ▶ 角标。外观与类型无关。
- **点开行为可配（关键，见 §5）**：新增 `onActivate?: () => void`——
  - 未注入 ⇒ 点开 = Lightbox 放大（看海报/原图）；
  - 已注入 ⇒ 点开 = 调用 `onActivate`（视频在 feed/详情里进播放器）。
  这样"长一样、但视频该播就播"由调用方决定，原语本身不绑定行为。
- **尺寸档**：三档（消除原 `row` 照片 56px 过小档；实施时为展开态补 `detail` 档）：

  | 档 | 高度 | 照片盒 | 视频盒 | 用途 |
  |---|---|---|---|---|
  | `row` | 72px | 72×72 | 128×72 (16:9) | 所有折叠行（feed / 搜索命中 / 筛选成员） |
  | `tile` | 96px | 96×96 | 170×96 (16:9) | 相册预览网格 |
  | `detail` | 160px | 160×160 | 284×160 (16:9) | 展开态（`MessageBubble` 左列 / 筛选单条详情） |

  删除原 `row` 照片 `w-14`(56px) 这一不可用的小档；三处折叠行统一用 `row`。

---

## 2. 折叠行模板（feed / 搜索命中 / 筛选成员 同一份）

```
[ ▸ 展开箭头 ] [ TgThumb(row) ] [ 标题/caption · 类型·大小·时长 meta ] [ 已下载角标 ] [ 时间 ]
```

- **删除查询行的 `unitTypeLabel` 文本列**（`TgPanel.tsx:3519-3526`）：▶ 角标已表意"这是视频"，
  再写"视频/图片"文本列是多余区分（用户原话"感觉没必要"）。
- 三处只数据来源不同，模板与尺寸完全一致 ⇒ 三处"长得一样"。
- feed 的 `sideLayout` 左列（`w-40` 大媒体块）改为 `TgThumb(detail)`（展开态档位；折叠行仍是 `row`）。

---

## 3. 展开态模板（feed / 搜索详情 同一份 = `MessageBubble`）

- `MessageBubble` 的 `PhotoBlock`/`VideoBlock` 左列**替换为 `TgThumb`**（按 §5 注入行为）。
- **消除右边余白（结构修复）**：原 `w-40`(160px) 固定窄媒体列 + `full` 气泡 `w-full` 满宽，
  短标题下右半区死白（`TgPanel.tsx:4357-4358`/`4344`）。改为：
  - 媒体块按内容宽度呈现（不再锁 160px 窄列），与右侧元数据区等高、占比合理；
  - 气泡宽度随内容收口（不再无脑 `w-full` 撑满整行），或媒体块放宽到与文本区协调，
    使"短标题下右半区不留白"成为验收判据。
- 元数据行（caption + 类型/大小/时长/来源/时间 + 操作钮）结构不变，仅承载容器修正。

---

## 4. 筛选单条详情（消灭第三套写法）

`TgFilterPanel.tsx:709-715` 的裸 `<img class="max-h-48 object-contain">` 改为 `TgThumb`
（注入 `onActivate` 以决定点开行为）。全场只有 `TgThumb` 一种缩略件。

---

## 5. 图 / 视频点击行为（需确认的关键点）

| 场景 | 照片 | 视频 |
|---|---|---|
| feed 折叠行 / 展开态 | Lightbox（放大看） | **播放器**（原 `onPreview`/`openViewer`，保留） |
| 搜索命中行（折叠/展开） | Lightbox | Lightbox（仅看海报；搜索不承载播放，沿用 BUG-667 裁定） |
| 筛选成员 / 单条详情 | Lightbox | Lightbox（筛选是核对内容，不播） |

即：**外观统一，行为按场景由 `onActivate` 决定**——视频在 feed 仍进播放器，在搜索/筛选只做浏览。
若你希望视频在搜索里也能直接播，告诉我，我把 `onActivate` 在搜索展开态也接上播放器。

---

## 6. 验收判据（非恒绿）

- `grep -rn "PhotoBlock\|VideoBlock" components/TgPanel.tsx` 调用点**归零**（仅 `TgThumb` 实现保留）。
- 查询折叠行照片缩略图宽度 **≥ 72px**（`data-thumb-size="row"` + 照片盒）。
- 查询折叠行**无** `data-testid="tg-hit-unit-type"` 文本列（已删）。
- `MessageBubble` 展开态右半区**无死白**（实机截图：短标题条目右缘贴齐内容，不空一大片）。
- 图/视频外观一致（仅 ▶ 角标区分），`TgFilterPanel` 单条详情与 `TgThumb` 同源。
- `tsc --noEmit` 0 error；`bun x tsc` 通过。

---

## 7. 改动面（实施清单）

| 文件 | 改动 |
|---|---|
| `components/tg/TgThumb.tsx` | 尺寸档重定（row 72 / tile 96）、`object-cover`、加 `onActivate` |
| `components/TgPanel.tsx` | `MessageBubble` 用 `TgThumb` 替 `PhotoBlock`/`VideoBlock`；删查询行 `unitTypeLabel`；修展开态布局去余白 |
| `components/TgFilterPanel.tsx` | 单条详情裸 `<img>` 改 `TgThumb` |
| `docs/bugs/BUG-735.md` | 复报 + 判据已并入 |

> 实施顺序：先 TgThumb（原语）→ MessageBubble（feed+搜索详情）→ 搜索行（去文本列）→ 筛选详情 →
> tsc → 交你双击终验（沙箱无 WebView2，GUI 我跑不了）。
