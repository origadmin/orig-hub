---
status: decided
topic: ux
module: shell
date: 2026-12-02
decided-by: 用户（2026-12-02 五条复报，用户原话逐条见 §0）
decided-at: 2026-12-02
landed-in: tauri-shell/src/shell/MainLayout.tsx,tauri-shell/src/components/ui/badge.tsx,tauri-shell/src/domains/download/TaskRow.tsx,tauri-shell/src/components/tg/TgCredentialPanel.tsx,tauri-shell/src/components/TgFilterPanel.tsx,tauri-shell/src/components/MediaLibraryPanel.tsx
superseded-by: —
scope: 2026-12-02 五条 UI 复报的规则裁定与落点：状态栏上方横条、下载行徽标变形、TG 凭证内置/脱敏、TG 只看缺失的精确性与布局、媒体库内容源标记筛选的归属
enforced-by: scripts/check-docs.py C7 讨论台账；六份 tauri-shell/verify 判据（含反向证伪）
ref: docs/standards/style.md §3；docs/standards/toolbar-content-standard.md §3；docs/standards/ui-entries.md；docs/design/specs/feature-preview-frames.md §9 / M14 台账
---

# M15 · 五条 UI 复报的规则裁定（2026-12-02）

## 0. 用户原话（逐条）

> 1. 底部状态栏上面出现了莫名绿线,没有任何需求要求添加修改这个.
> 2. 下载完成因为标题过长,完成变形.
> 3. 设置这里app_id等不可能为空,有内置的,内置为空运行手动填写,有数据显示脱敏. 这部分逻辑的设计和实现都有问题.
> 4. TG 只看缺失 — 已加 这里逻辑有点不对,标题是乱的有点有集有的没有,没法太精确筛选. 而且你按钮加载哪里? 不能破坏布局.
> 5. 红框错误筛选（文件管理页「全部水印判定」） 这是媒体库,内容源标记的功能. 仍然错误,反复提出不下5次.

## 1. 逐条裁定与落点

### 1.1 状态栏上方的绿线 —— 删除整条，不换配色

**已确认事实**：那条线是 BUG-004 的全局聚合进度条，`h-0.5 w-full` 灰底 + `bg-accent` 填充，进度 = 已完成数 / 列表任务总数。真栈 304 个任务全部完成 ⇒ 100% 铺满，深色底上就是一条悬空亮绿横线。

**规则判据**：它是**重复信息**——底栏左侧 `main.status` 已经逐个报出「下载中 / 已暂停 / 已完成 / 失败」四个数字，同源同值；2px 的部分填充也读不出比例。用户说「没有任何需求要求添加修改这个」⇒ 不是让它变好看，是它根本不该在。

**落点**：`MainLayout.tsx` 删掉 `totalTasks` / `doneTasks` / `globalProgress` / `hasProgressTasks` 四个派生量与整段 JSX；状态栏只保留定高单行 `<footer>`。

### 1.2 「完成」徽标被挤成竖排 —— 两个约束叠加缺失

**已确认事实**：`Badge` 只有 `inline-flex items-center rounded-full px-2 py-0.5`，没有 `shrink-0` 也没有 `whitespace-nowrap`；`TaskRow` 的标题 `<p>` 只有 `truncate`，没有 `min-w-0`。flex item 默认 `min-width:auto`，长标题不肯收缩 ⇒ `truncate` 形同虚设，被压的是右侧徽标；徽标被压窄后文字按字折行，`rounded-full` 撑成椭圆。

**规则判据**：徽章是**定尺寸原子**，任何父容器都不许把它压窄；标题才是可伸缩的那个。

**落点**：`Badge` 加 `shrink-0 whitespace-nowrap`；`TaskRow` 标题加 `min-w-0 flex-1`，父行也补 `min-w-0`。

### 1.3 TG 凭证 —— 内置值优先，空输入 = 沿用，已有值脱敏

**已确认事实**：旧 `validateTgCredentials(apiId, apiHash, t)` 完全不看 `source`。后端有内置/随包/用户凭证时（`source = build / bundled / user`），输入框按安全纪律天然为空，校验却报「api_id 必须是正整数」「api_hash 不能为空」并禁用保存。

**规则判据**（用户原话拆成三条硬约束）：
1. 有内置 ⇒ 界面必须说「当前生效」并给掩码，不能说「未配置，必须填写」；
2. 内置为空才需要手填（此时才报错）；
3. 已有值只以掩码呈现，绝不回显完整 `api_hash`（`type="password"` 保留）。

**落点**：`validateTgCredentials` 增 `source` 参数；`hasActive = source !== 'none'`；空 + hasActive ⇒ 合法；两框都空且 hasActive ⇒ 保存是空操作，按钮显示「当前已生效」并禁用；掩码行加 `data-active` 且改为 11px 显式行。

### 1.4 TG 只看缺失 —— 开关进标题栏（标题口径已被 BUG-1231 推翻）

> **BUG-1231 裁定（2026-12-02，用户：「标题=TG内容标题，不允许任何修改。这是顶级的破坏事件」）**：本节下面 1.4 的「标题带集号」方案**作废**。把 `unitDisplayTitle` = `剧名 · E<n>` / ` · 集号未知` 套到显示标题是越权改写 TG 内容标题——`cleanTitle` 剥集号/推广语/emoji/话题标签，同面板展开行又是 caption 原文，两套口径 ⇒ 内容混沌。标题只读不变量：显示标题一律走 `rawTitleOf()`（caption 首行 → 文件名，零清洗零拼接），折叠行 `unitRawTitle()` 与展开行 `hitTitle()` 共用该真源。集号/剧名解析只属于**入库建议**，绝不回写显示标题。本节「开关进标题栏、副条只放匹配说明」部分仍有效。

**已确认事实（历史，仅留档）**：
- M14 加的开关放在副条（只有一行匹配说明，`py-1.5` ≈ 20px），塞进 `h-4` 复选框后整条被撑高、说明被挤断 ⇒ 用户说「按钮加载哪里？不能破坏布局」。
- M15 曾认定「单元标题只有剧名、集号被剥掉⇒无法精确找」——该认定不推翻，但**处置改用非破坏方式**：集号另作独立徽标/meta，不改标题原文（BUG-1231）。

**现行规则判据**：开关属可变按钮，按 `toolbar-content-standard.md` §3 归标题栏动作行，副条只放匹配说明。显示标题 = TG 内容标题原文，零改写。

**现行落点**：开关从副条 `<label><input type=checkbox>` 改为标题栏 `<button aria-pressed>`，副条恢复原样；标题显示改用 `unitRawTitle()`（`rawTitleOf` 真源），M15 的 `unitDisplayTitle` 已删除。

### 1.5 内容源标记筛选 —— 归属媒体库，媒体库「全部」分类必须能看到

**已确认事实**：用户第 5 次纠正，把这个字段的名字说清了——它是**媒体库的内容源标记**（原厂·优质 / 第三方脏水印），不是文件域的东西。M14 我把文件域那一处删对了，但工具条条件仍写 `tab !== 'all'`；而媒体库默认落地页正是「全部」分类 ⇒ 用户进媒体库**永远看不到**这个筛选，于是判定「仍然错误」。

**规则判据**：可见性按**域**判（`fileDomain`），不按 tab 判；文件域零工具条（M14 已证恒空壳），媒体库**所有**分类都出内容类型 + 内容源标记；排序只在网格视图出（媒体库「全部」是 Explorer 列表，排序在列头，同一语义两个入口必漂移）。

**落点**：工具条条件 `tab !== 'all'` → `!fileDomain`；排序 `<NativeSelect>` 再套 `tab !== 'all'`；i18n `media.watermark.filterLabel` 从「水印判定」改为「内容源」、`verdictLabel` 改为「内容源标记」、`all` 改为「全部内容源」。

## 2. 判据（含反向证伪）

| 脚本 | 覆盖 | 常态 | teeth |
|---|---|---|---|
| `verify_statusbar_no_progress_strip.cjs` | 状态栏上方无 `bg-accent` / `h-0.5` 横条，四个派生量已删 | 4/4 | 2/2 |
| `verify_download_badge_no_squish.cjs` | Badge `shrink-0` + `whitespace-nowrap`；标题 `min-w-0 flex-1 truncate` | 6/6 | 3/3 |
| `verify_tg_credential_active_source.cjs` | source 四态、空输入沿用、掩码 `data-active`、空操作禁用保存 | 8/8 | 4/4 |
| `verify_tg_filter_only_missing.cjs` | 开关在标题栏不在副条；标题带集号且同源解析 | 8/8 | 5/5 |
| `verify_media_filter_surface.cjs` | 工具条条件 `!fileDomain`；「全部」分类不重复出排序 | 11/11 | 6/6 |

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M14` | 2026-12-02 前一轮六条复报：文件域水印筛选恒空壳（真栈 2210 条仅 3 条非零且全在 `.blobs`）⇒ 撤销文件域整行；逐帧面板必须遵守 `pickTarget`（`media_series` 无 `cover_frame_index`）；预览帧两类图统一 96×96 固定槽；三个下拉去掉 `h-7 text-[11px]` 覆写回默认 `h-8`+12px；TG 面板用模块级 last-known 首帧即有内容、数据 effect 去掉 `alive` 门槛；TG 加「只看缺失」，显示与提交同为 `!m.downloaded` | `docs/design/specs/feature-preview-frames.md` §3 / §9 / M14 台账；`MediaLibraryPanel.tsx`；`SeriesDetail.tsx`；`TgPanel.tsx`；`TgFilterPanel.tsx`；五份 verify 脚本 | 用户 2026-12-02「红框部分错误筛选仍然存在」「换图功能模块逻辑问题」「图片浏览大小不一致(再发)」「次工具栏样式不统一」「Telegram插件加载缓慢」「TG插件整体筛选逻辑优化」 |
| `M15` | 2026-12-02 五条复报：绿线是 BUG-004 聚合进度条在 100% 满宽时的形态，删除而不是换色；徽标变形是 Badge 与标题各缺一个 flex 约束；TG 凭证的空输入语义必须由 `source` 决定，已有值只给掩码；只看缺失的开关归标题栏、标题必须带同源解析的集号；内容源标记属媒体库，工具条可见性按 `fileDomain` 判而不是按 `tab` 判 | 本文 §1 / §2；`MainLayout.tsx`；`badge.tsx`；`TaskRow.tsx`；`TgCredentialPanel.tsx`；`TgFilterPanel.tsx`；`MediaLibraryPanel.tsx` | 用户 2026-12-02「底部状态栏上面出现了莫名绿线…」「下载完成因为标题过长,完成变形」「设置这里app_id等不可能为空…」「标题是乱的…没法太精确筛选…不能破坏布局」「这是媒体库,内容源标记的功能. 仍然错误,反复提出不下5次」 |
