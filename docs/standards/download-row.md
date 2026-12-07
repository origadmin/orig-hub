---
status: enforced（已裁定，代码已落地 2026-10-29）
scope: tauri-shell 下载域——任务行（DownloadItem.tsx + IngestGroupRow.tsx）**与入库明细 Sheet（IngestDetailSheet.tsx）**
date: 2026-10-29
enforced-by: 共享组件（components/ui/selection-bar.tsx RowCheckbox、components/ui/progress.tsx）+ verify/ 探针
ref: docs/standards/download-progress.md（总进度按数量、子进度速度列）；components/ui/selection-bar.tsx（全仓唯一选择框形态，BUG-393）
---

# 下载行 视觉契约（选择 4 态 / 绿条 / 大小格式 / 状态分离）

> 立项原因（用户 2026-10-29）：下载行反复出现「选择框灰=选/未选分不清」「已下载显示成取消态」
> 「进度条不绿」「大小格式乱」「状态与进度混在一起」。本文件把下载行视觉锁成不可违反的契约，
> 任何后续改动不得破坏以下任一条，否则即回归（登记 BUG-518）。
>
> ★ 适用范围含**入库明细 Sheet**（BUG-524）：同一契约在两个面（列表行 / 明细弹层）各有一套实现时，
> 只修其中一个面 = 缺陷照旧。凡是「搬运同一种字节」的界面，都归本档管。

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
- **半选是第 5 态、但不是第 5 个维度**（BUG-524）：`indeterminate`（仅 `!checked && !downloaded` 时生效）
  ⇒ accent 半透明填充 + **横杠**、`aria-checked="mixed"`。「全选」框在部分选中时必须既不像全选、
  也不像全不选 —— 否则它是个说谎的开关。原生 `<input>` 的 `indeterminate` 只能写 DOM 属性，
  这正是当初全选「看起来和没选一样」的成因。
- 自身点击 `stopPropagation`，不触发整行详情 Sheet（BUG-353 纪律）。

## 2. 下载进度条：颜色跟随结果状态（BUG-1213，2026-12-01 用户裁定）

- 进度**数值**仍是字节口径 0–100（`item.progress`）；**填充色**由结果状态决定：
  - 在途（`downloading` / `queued` / `running`）→ `tone="success"`（绿）；
  - 停住（`interrupted` / `cancelled`）→ `tone="warning"`（琥珀）；
  - 失败（`error` / `failed`）→ `tone="danger"`（红）。
- 唯一真源：`components/ui/progress.tsx` 的 `taskProgressTone(status)` + `progressToneClass(tone)`。
  列表行 `TaskRow` 与明细 Sheet 必须从这里取，禁止各自写三元。
- **旧条款「固定绿条 / 绿不随状态变」已作废**：失败行沿用满格绿条被用户定性为
  「绿色错误 = 基础逻辑认知错误」，是 BUG-1213 的直接根因。
- 失败原因不写进进度条文案（行内零错误内容，BUG-975），只在主动索取的明细里
  用 `TaskError` 原语呈现。

### 2.1 入库组进度：两个面必须共用同一个读数（BUG-947，2026-11-13）

> 用户报障：「弹窗进度条已经快完成，全部下载进度条还没动」。同一份字节在两个面上
> 出现了两个不同的数，等于界面在对账时说谎。

- **唯一真源**：`domains/download/ingestGroups.ts` 的 `ingestByteReading(task)`（字节读数）
  与 `ingestProgressPct(task)`（0–100 百分比）。「全部下载」折叠行 `IngestGroupRow.tsx`
  与入库明细 `IngestDetailSheet.tsx` **都必须**直接调用这两个函数，禁止在组件内另写一套算法。
- **字节口径优先**：有 `progressBytes / progressBytesTotal` 或 `itemBytes` 就用字节比；
  只有在完全没有字节读数时才允许回退到任务计数口径 `task.done / task.total`。
  用户裁定「应该统计的是下载的数据大小，而不是错误的大小」——**禁止**把 `done/total`
  任务计数冒充传输进度。
- **禁止优先级混写**：缺陷真身是
  `const progress = byteProgress ?? latest.total > 0 ? … : 0`，`??` 优先级高于 `?:`，
  实际解析成 `(byteProgress ?? (latest.total > 0)) ? … : 0`，字节读数被丢弃。
  百分比计算一律走函数，组件里不得出现 `??` 与 `?:` 拼接的进度表达式。
- **验收**：同一时刻折叠行与明细 Sheet 的 `data-value` 必须相等（真栈 DOM 断言）；
  反向变异把旧表达式装回必判红。

## 3. 大小格式

- 在途 / 暂停 / 排队 / 错误 / 取消：`已下载大小 / 文件大小`
  （`formatBytes(downloaded) + " / " + formatBytes(total_size)`）。
- **下载完成（completed）：只显示文件大小**（`formatBytes(total_size || downloaded)`），不显示 `X / X`。
- 禁止把 completed 渲染成 `已下载 / 文件大小` 的重复形式。
- **明细 Sheet 的逐行同规**（BUG-524）：已下载行只给文件大小；其余行 `已下 / 共`（未开始 = `0 B / 共`）；
  总量未知给 `—`。列轨道必须容得下最长的现实值（`999.9 MB / 1.2 GB`）——
  列宽不足会截成 `999.9 M…`，等于「改了但看不见」。

## 3.1 进度必须**每行都有**（BUG-524）

- 逐行进度槽**恒渲染**：已下载 = 100%、在传 = 真实百分比、未开始 = 空槽 0%。
- **禁止**「只有唯一在传行有进度、其余行全是 `—`」——那是「进度只显示一条」的缺陷形态。
- 读数归属仍守「宁缺不假」：任务级 `itemBytes` 以 daemon 权威 `currentId`（「正在缓存的消息号」，
  `ActivityTask.currentId` → 投影 `TgCacheTask.currentId`）为**首选归属键**——命中条目即归该行；
  `currentId` 缺失 / 不命中时回退到**唯一** `startedAt != null` 的那一行。多条 `startedAt` 标记时
  不猜（引擎注释已承认崩溃会留 marker）。续跑 / 重试起点 `startedAt` 可能过期，故必须以 `currentId`
  为准（BUG-946）。
- 累计耗时等次级信息退到 `title`，不占进度列（见 §4）。

## 4. 状态分离（3 个互不重叠的带）

下载行的「状态 / 进度 / 大小细节」是三条**独立视觉带**，不得混排：

1. **状态带**：行头 `Badge`（variant 由 `statusMeta` 映射：completed=success 绿、downloading=default、
   paused/interrupted=warning、error/cancelled=danger…）。这是「当前处于什么状态」。
2. **进度带**：绿条（§2）+ 右侧独立速度列（活跃时显示，非活跃隐藏，绝不以「—」假绿占位——
   见 `download-progress.md` §3）。这是「正在传多少」。
3. **大小/细节带**：大小格式（§3）+ ETA + 连接数 + 块数 + 平均速度 + 错误文案。这是「量是多大」。

> 铁律：状态用 Badge 表达、进度用绿条表达、大小用文字表达，三者各司其职；
> 「下载就是下载」，不得为了「看起来更丰富」把状态偷塞进进度条颜色或大小文案。

## 5. 来源标签：链路身份，与状态正交（BUG-948，2026-11-13）

> 用户裁定：「标签应该是用来标识是正常下载还是哪个插件的下载，毕竟逻辑完全不一样」。
> 标签回答的是**这条任务走的是哪条下载链路**，不是「它现在处于什么状态」。

- **状态 Badge 保持不动**（§4.1）：仍由 `statusMeta` 映射 6 个状态词，
  `docs/standards/download-status.md` 是唯一状态集。**禁止**把链路身份塞进 Badge，
  也**禁止**用颜色/文案把状态词改成「普通下载 / TG 入库」。
- **来源标签在 `source` 区**（`TaskRow.tsx` 的 `badgesExtra` 与 Badge 是不同 DOM 区域）：
  普通下载固定 `download.item.engineBadge`（中文「普通下载」/ 英文 `Direct download`），
  TG / 插件下载按实际插件名标识（如「TG 入库」）。两种行形态对称、可一眼分辨。
- **URL 不消失**：普通下载行仍显示原始 URL，标签在其左侧 `shrink-0`，URL 继续 `truncate`；
  标签是新增维度，不是替换掉 URL。
- **代理槽只给布尔结论**：入库明细的代理槽值域 = `使用代理 / 直连 / 未知（诊断不可用）`，
  结构见 `value-slot-standard.md §1.4 / §3`；**不得**显示代理地址。

## 6. 状态徽标与动作按钮中线对齐（BUG-1297，2026-12-07）

> 用户截图实证：红框内 `完成`（22px）与 `重试 / 去媒体库查看 / 删除`（32px）
> 顶部对齐但中线差 5px，判定「不在一条水平线」。

**铁律：对齐责任在容器，不在原子。** `Badge` 是 `rounded-full` 定尺寸原子
（`components/ui/badge.tsx` M15 注释：任何父容器都不许把它压窄/变形），
其尺寸由内部 `py-0.5 text-[11px] leading-4` 契约持有（≈22px 紧凑胶囊）。

- ✅ 正解：标题行容器取 `h-8 items-center`（与 `Button size="sm"` 的 h-8 等高），
  徽标在行内**垂直居中** ⇒ 中线自然与右侧按钮重合，徽标视觉不变。
- ❌ 反模式（v1 已被用户判「外框变圆、破坏样式」而回滚）：给 Badge 加外部
  `className="h-8"` 把它从 22px 拉到 32px —— `rounded-full` 随之把紧凑胶囊撑成
  大圆角框，违反 M15 契约。**禁止从外部覆盖定尺寸原子的尺寸。**
- 动作带 `Button size="sm"` = h-8（32px）不动，动作命中区不得缩水。
- 附加徽标（`badgesExtra`：优先 / 轮次）属次级读数，不在此条约束内。

判据：`verify_bug1297_taskrow_badge_alignment.cjs` —— 静态断言"Badge 无外部 className
+ 容器 h-8 items-center"；真栈量 `getBoundingClientRect`：徽标保留 18–26px 紧凑胶囊、
按钮 30–34px、两者**垂直中线差 ≤ 1px**。反向牙齿 T1–T3 把 v1 错误修法 / 去掉容器对齐
逐一证明必红。

### 6.1 元教训：判据不能给错误实现背书

v1 的判据曾把 `className="h-8"`（错误实现本身）写成 PASS 断言，于是"判据全绿"
只证明代码和判据一起错了，用户看到的仍是坏样式。正确判据只断言**用户可观察的
契约**（紧凑胶囊 + 中线重合），不断言某个具体 class；反向证伪时用"装回旧实现必红"
证明判据有牙。此条对所有样式/落点类 BUG 通用。
