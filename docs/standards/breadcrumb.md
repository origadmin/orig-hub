---
status: enforced（已裁定，代码已落地 2026-10-29）
scope: 文件管理域上下文栏面包屑（ContextBar.tsx ViewTitle）
date: 2026-10-29
enforced-by: 写入点强制 cleanTitle + ContextBar 单 token 渲染 + verify/ 探针
ref: docs/standards/download-progress.md；lib/titleClean.ts（清洗唯一实现）
---

# 面包屑 3 固定位 + 禁止词 设计标准

> 立项原因（用户 2026-10-29，BUG-517）：标题栏反复出现
> `文件管理››🌟【有五个姐姐的我】› 有五个姐姐的我第1-9集 完整剧集连载中 有五个姐姐的我 成人短剧 ai短`，
> 违反"文件管理 剧集 标题"3 固定位铁律，且结尾"成人短剧 ai短"是**绝对禁止内容**。
> 该缺陷已第 N 次回退——根因是面包屑尾节直接写原始 `detail.title`，绕过了 `cleanTitle`。

## 1. 三个固定位（铁律，禁止增删级）

| 位 | 内容 | 来源 | 是否固定 |
|---|---|---|---|
| 1 | `文件管理`（当前视图标题） | `TITLE_KEY[view]` | **固定字面** |
| 2 | `剧集`（文件域下钻节） | `t('files.lib.series')` | **固定字面** |
| 3 | `标题`（当前实体名） | `filesCrumb`（store） | 唯一变量，但**必须是清洗后单串** |

- 整体恒为 `文件管理 › 剧集 › {标题}`，**最多 3 位**。
- 第 3 位在「未下钻」时为空（仅 `文件管理 › 剧集` 两位），下钻后有值。
- **禁止**任何形式的第 4 位（如 `剧名 › 集名` 链式）。

## 2. 第 3 位必须是清洗结果（禁止原始标题）

- 写入 `setFilesCrumb(...)` 的**唯一正确值** = `cleanTitle(raw).text`。
- 清洗在**写入点**完成，不在 `ContextBar` 里补洗（单一职责，防止新写入点再次绕过）：
  - `MediaLibraryPanel.tsx`：下钻剧集时写 `cleanTitle(detail.title).text`。
  - `SeriesDetail.tsx`（离开/切换剧集）：写 `cleanTitle(detail.title).text`。
  - `SeriesDetail.tsx`（聚焦某集）：写 `cleanTitle(epCrumb).text`（**单集标题**，
    不是 `系列名 › 集名` 拼接）。
- `cleanTitle` 永不返回空串（剥空回退原值），故写入点必有非空尾节。

## 3. 绝对禁止内容（永不出现在任何 UI 位置）

- 名单在 `lib/titleClean.ts` 的 `PROMO`：**成人短剧 / ai短 / 短剧 / 成人**（大小写不敏感）。
- 这类词是来源自带营销标签，绝不允许出现在面包屑 / 列表 / 标题 / 卡片。
- `cleanTitle` 同时剥离：频道 emoji、`#话题`、`《》【】` 括号、集号 `EP8/第2集/S01E02`、
  推广语（连载中/完整剧集/…）、下载器内部名后缀 `--<chat>-<msg>`、残留层级符 `›`。
- 若发现新的禁止词变体，只在 `PROMO` 增词，**不要**在渲染层散写 `replace`。

## 4. 渲染约束（ContextBar.tsx ViewTitle）

- `crumb` 作为**单一 token** 参与渲染，绝不在内部再按 `›` 拆分（防 4 级面包屑）。
- 结构：`[视图标题] › [剧集] › [crumb]`，`crumb` 末级 `text-fg-mid`、其余 `text-muted`。
- `truncate` 保证超长剧名单行截断，不撑破上下文栏（与 BUG-451 窄窗约束同源）。

## 5. 验收探针判据（落 verify/）

- 写入点单测：传入 `🌟【有五个姐姐的我】第1-9集 完整剧集连载中 有五个姐姐的我 成人短剧 ai短`
  → `cleanTitle(...).text` 必须**不含** `成人短剧`/`ai短`/`短剧`/`成人`，且不含 `›`。
- CDP 探针：进入任意剧集详情，读取 `data-testid="context-bar-sub"` 链，
  断言层级段数 ≤ 3，且末段文本不包含禁止词。
- 回归守护：任何新增 `setFilesCrumb` 调用点若直接传 `detail.title`/`ep.title`（未过 cleanTitle），
  静态/单测应拦截（见 BUG-517 验收证据）。
