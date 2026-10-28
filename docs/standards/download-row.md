---
status: enforced（已裁定，代码已落地 2026-10-29）
scope: tauri-shell 下载域任务行（DownloadItem.tsx + IngestGroupRow.tsx 的选择框/进度条/大小）
date: 2026-10-29
enforced-by: 共享组件（components/ui/selection-bar.tsx RowCheckbox、components/ui/progress.tsx）+ verify/ 探针
ref: docs/standards/download-progress.md（总进度按数量、子进度速度列）；components/ui/selection-bar.tsx（全仓唯一选择框形态，BUG-393）
---

# 下载行 视觉契约（选择 4 态 / 绿条 / 大小格式 / 状态分离）

> 立项原因（用户 2026-10-29）：下载行反复出现「选择框灰=选/未选分不清」「已下载显示成取消态」
> 「进度条不绿」「大小格式乱」「状态与进度混在一起」。本文件把下载行视觉锁成不可违反的契约，
> 任何后续改动不得破坏以下任一条，否则即回归（登记 BUG-518）。

## 1. 行级选择框：4 态（RowCheckbox，全仓唯一）

`checked`（选中）与 `downloaded`（已完成 / `status==='completed'`）是两个**正交维度**；
√ 出现 ⇔ 任一为真。绝不用灰底方块冒充禁用/取消态——那是「灰=选没选」歧义的真源。

| 态 | 条件 | 外观 | √ |
|---|---|---|---|
| 未选择 | `!checked && !downloaded` | 空心框（透明填充 + `border-border-subtle`），无填充色 | 无 |
| 已选中 | `checked && !downloaded` | `bg-accent` 填充 + 白 √ | 有 |
| 已下载 | `!checked && downloaded` | `bg-success`（绿）填充 + 白 √ | 有 |
| 已下载+已选中 | `checked && downloaded` | 绿填充 + 白 √ + `ring-2 ring-accent`（accent 外环标记同时被选中） | 有 |

- 实现：`selection-bar.tsx` 的 `RowCheckbox` 现为自定义 `<button role="checkbox">`，**不再**用原生
  `<input type=checkbox accent-accent>`（原生未选中=浏览器默认浅灰方块，与禁用/取消灰不可区分）。
- 仅做选择的场景（剧集拆分 `SeriesDetail.tsx`、入库组 `IngestGroupRow.tsx`）不传 `downloaded`
  ⇒ 维持 2 态、零改动。
- 自身点击 `stopPropagation`，不触发整行详情 Sheet（BUG-353 纪律）。

## 2. 下载进度条：绿色（tone="success"）

- 下载/入库传输进度条填充色固定 `bg-success`（绿），**不是** `bg-accent`。
- 实现：`Progress` 组件新增 `tone?: 'accent' | 'success'`，默认 `accent` 不影响其它处；
  下载行 `<Progress ... tone="success" animated={isActive} />`、入库组同。
- 进度值仍是 `item.progress`（字节口径 0–100）；绿条只改颜色，不改语义。

## 3. 大小格式

- 在途 / 暂停 / 排队 / 错误 / 取消：`已下载大小 / 文件大小`
  （`formatBytes(downloaded) + " / " + formatBytes(total_size)`）。
- **下载完成（completed）：只显示文件大小**（`formatBytes(total_size || downloaded)`），不显示 `X / X`。
- 禁止把 completed 渲染成 `已下载 / 文件大小` 的重复形式。

## 4. 状态分离（3 个互不重叠的带）

下载行的「状态 / 进度 / 大小细节」是三条**独立视觉带**，不得混排：

1. **状态带**：行头 `Badge`（variant 由 `statusMeta` 映射：completed=success 绿、downloading=default、
   paused/interrupted=warning、error/cancelled=danger…）。这是「当前处于什么状态」。
2. **进度带**：绿条（§2）+ 右侧独立速度列（活跃时显示，非活跃隐藏，绝不以「—」假绿占位——
   见 `download-progress.md` §3）。这是「正在传多少」。
3. **大小/细节带**：大小格式（§3）+ ETA + 连接数 + 块数 + 平均速度 + 错误文案。这是「量是多大」。

> 铁律：状态用 Badge 表达、进度用绿条表达、大小用文字表达，三者各司其职；
> 「下载就是下载」，不得为了「看起来更丰富」把状态偷塞进进度条颜色或大小文案。
