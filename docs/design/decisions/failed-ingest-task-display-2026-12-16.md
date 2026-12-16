---
status: decided
topic: download
module: shell
date: 2026-12-16
decided-by: 用户（BUG-1380 原话「下载为什么只认出一个莫名奇妙的标题，连基础的文件名都识别不了吗？那下载了个什么？」）
decided-at: 2026-12-16
landed-in: BUG-1380 b4ce911
---

# 失败入库任务的标题与文件名展示（BUG-1380 / 2026-12-16）

## 1. 事实与根因

截图任务 `m:86420000:8642000041`：`done=0`、大小未知、频道不可访问，**任务失败，没有拿到任何字节，因此不存在真实文件名**。界面把它显示成标题与文件名，是两处展示层把定位键伪装成内容事实：

1. daemon `activity.rs::cache_view()` 在无标题时把 `item_key` 填进 `TaskView.name`；前端 `useIngestGroups.ts::toCacheTask()` 原样抄成 `TgCacheTask.title`；`ingestGroups.ts::ingestDisplayName()` 只看「标题非空」，于是把 `m:<chat>:<msg>` 当作人类标题返回，绕过既有的 `describeItemKey()` 人话翻译。
2. `IngestDetailSheet.tsx` 在 `caption` / `fileName` 都缺时用 `#<messageId>` 兜底，把消息号放进文件名列。消息号是来源锚点，不是文件名。

`m:` / `g:` / `b:` 是缓存任务的存储定位键；`itemKey` 字段保留它们供聚合与定位，**展示字段不得把它们当标题**。

## 2. 判据（本次裁定）

- `ingestDisplayName()`：标题非空且**不是**存储定位键时用它；否则走 `describeItemKey(itemKey)`，再不行才用「未知内容」。`g:` / `m:` / `b:` 三类都要识别。
- 列表行的 hover 文案与可见标题同源，不得再单独暴露裸 `itemKey`；来源坐标继续由「查看来源 · chat#msg」按钮承载。
- `IngestDetailSheet` 条目：有 `caption` 或 `fileName` 时优先展示；两者全缺时展示「未获取到文件名」，不得用 `#<messageId>` 冒充文件名。
- 新增兜底文案走 i18n；`zh-CN` 用中文，`en-US` 与其他语种沿用仓库现行英文 fallback，不在展示层写死中文。
- 有真实标题的任务、有真实文件名的条目行为不变；本判据只改「无事实可读」时的兜底。

## 3. 明确不改

- 不改 `cache_task` schema、入库键、聚合键与 `groupKey == itemKey` 契约（BUG-300）。
- 不改 daemon `cache_view()` 的字段形状：`name` 仍可携带原值，`item_key` 仍原样下发；修正在展示层真源，避免跨进程文案与 i18n 耦合。
- 不改失败任务的重试 / 取消动作集；「没有文件」是事实陈述，不是删除任务。

## 4. 判据落点

- 真源：`tauri-shell/src/domains/tg/ingestGroups.ts::ingestDisplayName()` + 新增 `ingestEntryTitle()`。
- 调用点：`IngestGroupRow.tsx` 的 `name` / `nameTitle`；`IngestDetailSheet.tsx` 的条目标题与 hover。
- 验收：`tauri-shell/verify/verify_bug1380_failed_task_display.cjs`，含结构检查、纯函数真跑、三组反向证伪。

## 5. 台账

| 代号 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `S1` | 2026-12-16 用户「下载为什么只认出一个莫名奇妙的标题，连基础的文件名都识别不了吗？那下载了个什么？」 | 定位键不得当标题，消息号不得当文件名；无事实时如实显示「未获取到文件名」 | 本文 §2；`ingestGroups.ts`；`IngestDetailSheet.tsx`；git-bug BUG-1380 `b4ce911` |
