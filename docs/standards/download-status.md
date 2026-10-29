---
status: active
scope: tauri-shell 下载域（下载任务行 / 入库组行 / 入库明细 Sheet / 缓存管理面板）
date: 2026-10-29
enforced-by: i18n 键族 `download.status.*` + 验收探针（状态词集合断言）
ref: docs/standards/download-row.md（视觉）、download-progress.md（进度/速度）、buttons.md（按钮）
---

# 下载状态标准（唯一状态集）

> 立项原因（用户 2026-10-29）：「状态应该使用统一标准，已完成、未开始、xxx 等标准状态，
> **这需要定义下载各个组件的标准**」。
>
> 此前每个组件自己挑词：`download.ingest.status.*`（排队中 / 入库中 / 完成 / 失败 / 已取消 / 已中断）、
> `download.ingest.entry.*`（已入位 / 已登记未入位 / 缺字节）、`tg.manifest*`（在途 / 累计）、
> `download.item.*`（下载中 / 已暂停 …）。同一个「已完成」在不同组件里叫三种名字，
> 用户无法跨组件对账。

## 1. 状态集（**只允许这 6 个词**）

| 状态 | i18n key | 中文 | 英文 | 何时用 |
|---|---|---|---|---|
| 已完成 | `download.status.done` | 已完成 | Completed | 字节已落盘（`hasBytes` / `status=completed`）。**事实优先于意图**：已下载的行即使被勾选也是「已完成」 |
| 进行中 | `download.status.running` | 进行中 | In progress | 正在传（`startedAt != null` / `status=running`），后面可带百分比 |
| 未开始 | `download.status.pending` | 未开始 | Not started | 已选中但还没轮到（排队 / 空闲） |
| 失败 | `download.status.failed` | 失败 | Failed | 传输失败（`status=failed`）；条目级无独立失败态时借用批次态 |
| 已取消 | `download.status.cancelled` | 已取消 | Cancelled | 用户取消（`status=cancelled`） |
| 不下载 | `download.status.skipped` | 不下载 | Not downloading | **未被选中**的条目（BT 式选择：没勾 = 不下）。这条是「选择」而不是「传输」，但用户看进度列时它必须有话说 |

### 允许的复合形态

- 进行中 + 百分比：`进行中 32%`（同一行，词在前、数字在后）；
- 已完成 + 大小：大小列单独给，**不**在状态词里重复。

### 明确禁止

- 禁止**编入**词冒充下载状态：`已入位 / 已登记未入位 / 缺字节` 属组织域（`media_episode`），
  只能出现在「编入状态」这一类信息里（当前挂在行 `title` 上），**不得进状态列**。
- 禁止组件自造同义词（`入库中 / 在途 / 处理中 / 排队中`）。要表达排队就用「未开始」。
- 禁止用颜色代替文字：颜色是辅助（`done=success`、`running=accent`、`failed=danger`、其余 `muted`），
  文字必须存在。

## 2. 各组件怎么用

| 组件 | 状态载体 | 说明 |
|---|---|---|
| 下载任务行 `DownloadItem` | 行头 `Badge` | `status` → 状态集映射；进度条与状态**分离**（`download-row.md` §4） |
| 入库组行 `IngestGroupRow` | 行头 `Badge` | 同上，`cacheStatusMeta` 的 key 指向 `download.status.*` |
| 入库明细 Sheet `IngestDetailSheet` | **进度列内的文字** | 参考迅雷 BT 明细：未勾选 ⇒「不下载」；在传 ⇒「进行中 N%」；已下 ⇒「已完成」 |
| 缓存管理面板 `CacheManagerDialog` | 行内文字 / `Badge` | 同一词表，不另立 |

## 3. 列集合（下载明细的标准形态）

参考用户给的迅雷 BT 明细（`文件名称 / 大小 / 进度`）：

| 列 | 内容 | 备注 |
|---|---|---|
| 勾选 | `RowCheckbox`（4 态 + 半选） | 选择框不是列头语义的一部分，但恒占第一轨 |
| 文件名称 | **类型图标 + 名称** | 类型不做独立列（图标即类型）；无名称退 `#id` |
| 大小 | 已下载 / 总大小 | 完成行只给文件大小（`download-row.md` §3） |
| 进度 | 绿条 + **标准状态词** | 状态与进度同列（参考形态）；不另开状态列 |

日期、编入状态等次级信息**不进列**，收进行 `title`（信息不丢，列不臃肿）。

## 4. 判据（探针）

1. 组件内出现的状态词 ⊆ 第 1 节 6 词（中英各一套）。
2. 明细 Sheet 表头恰为 `文件名称 / 大小 / 进度` 三节。
3. 未勾选且无字节的行，进度列文本 = 「不下载」。
4. 有字节的行，进度列文本 = 「已完成」（不因勾选态而变）。
5. **反向证伪**：出现「已入位 / 缺字节 / 入库中」等词 ⇒ FAIL。

## 5. 禁止项

- 禁止新增第 7 个状态词（要加先改本档，并在 BUG 登记里写明为什么 6 个不够）。
- 禁止同一组件内两套词并存（历史缺陷形态，BUG-530）。
- 禁止把「编入 / 组织」类状态混进下载状态。
