# UI 入口登记表（P8 / P9 的机器可核部分）

> 门禁：`python scripts/check_ui_entries.py`（CI `registry` 作业 + 本地）
> 标准：`docs/standards/page-structure-standard.md` P8 / P9 / P10
> 试行：2026-11-02 起，到期复盘见 `docs/standards/ui-change-protocol.md` §八

## 这份表是什么

每个用户可点的入口（`data-testid`）都必须能回答两问：

1. **受体是谁？** —— 这个动作作用在「这条内容的字节」上，还是作用在「这一行/这一次浏览」上。
2. **层对吗？** —— 受体是内容的字节 ⇒ 只能挂在**承载者**（气泡 / 组卡 / 播放器）；
   受体是浏览 ⇒ 才属于**清单**（列表行 / 搜索命中 / 分组头）。

答不上来 = 没想清楚，不许写代码（P9）。写完不登记 = 门禁 FAIL。

## 怎么加一行

```markdown
| `testid` | 受体 | 层 | 判据（一句话，能被反驳的那种） |
```

- `testid` 用反引号原样写，不要带 `data-testid=`。
- 模板入口（`data-testid={`album-${id}`}`）按**前缀**登记，写 `album-*`。
- **存量入口不补登记**：它们在 `ui-entry-baseline.txt` 里（历史豁免名单）。
  本表只收**新增**入口 —— 让后来的人不必为历史债做一次全仓登记，那只会变成抄表。

## 登记项

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `download-dir-apply` | 全局配置（下载落点 + 库迁移） | 设置页 · 中断项 | 它改的不是某条内容，而是「之后所有下载写到哪」；因此必须有就地按钮 + 作用域说明，不得并入页面级「保存」 |
| `download-dir-apply-scope` | 同上（说明文字，非入口） | 设置页 | 说明只陈述**已实现**的后果：只影响之后的下载、在途任务写原目录、库内文件会迁移。文案里出现未实现的后果即 FAIL（BUG-672） |
| `tg-filter-cache-dialog` | 一批内容的归属（入哪部剧） | 弹窗（动作前的确认层） | 它不改内容字节，只决定归属；因此属于「入库动作的一部分」，不是清单 |
| `tg-filter-cache-name` | 筛选/新建候选（剧集名） | 弹窗 | 同一个框承担过滤与新建：匹配到已有=归入，匹配不到=新建。不引入模式选择（BUG-484） |
| `tg-filter-cache-meta` | 本批条数 + 来源频道 + 组号 | 弹窗头部 | 只陈述事实（这批是什么），无动作；组号是「同一部剧」的唯一线索（BUG-595） |
| `tg-filter-cache-memory` | 上次归入的剧集标题 | 弹窗 | 只读提示，预选由它决定；点击不改任何东西（记忆写入在提交时） |
| `tg-filter-cache-series` | 已有剧集（单选行） | 弹窗 · 选择 | 受体是「这批内容归哪部剧」，不是内容本身；选中即改主按钮文案，不直接提交 |
| `tg-filter-cache-content-type` | 本批内容的内容类型（正片 / PV / PT / 花絮 / 预告 / 特典 / 其它） | 缓存入库弹窗 · 入库选择区（BUG-883） | 内容是**入库这一刻**的批级选择项：每次入库都常驻可见、默认正片、选项来自唯一清单 `CONTENT_TYPES`；选定值随入队请求一次下发，导入目录与条目事后编辑都不是产生点。下拉由统一 `NativeSelect` 原语渲染（`testId` 走 prop，不是静态 `data-testid` 字面量），触发器宽度决定弹层宽度 |
| `tg-filter-cache-empty` | 无匹配的空态 | 弹窗 | 只说明「输入标题即可新建」，不放动作按钮 |
| `tg-filter-only-registered` | 当前命中工作台的列表可见性（按登记态筛） | 命中工作台 · 标题栏动作行 | 受体是「这一批命中显示哪些」，不是某条内容的字节；因此属于标题栏开关而非内容卡。与「只看缺失」（字节态）**互斥排他**（M17）；服务端按 `media_item` 登记态过滤，不二次推断；修正归属入口不随它切换 |
| `tg-filter-registered-unsupported` | 后端缺 `registered` 字段的版本错配提示（非入口） | 命中工作台 · 副条下的告警行 | 只陈述事实与可执行动作（重开壳让 TG 插件随新 bin 重启），不放按钮；后端缺字段时**禁止**静默把 undefined 当 false 筛空（M17） |
| `tg-filter-cache-rename` | 剧集标题（选中行的次级动作） | 弹窗 · 行内 | 改的是**剧集标题**，不是本批内容；只在选中行出现（未选中不渲染，避免误改） |
| `tg-filter-cache-rename-input` | 同上（输入框） | 弹窗 · 行内 | 与 `rename` 成对出现；确认走 `rename-save`，不回车提交（避免误触） |
| `tg-filter-cache-rename-save` | 同上（提交改名） | 弹窗 · 行内 | 只在重命名态出现；失败原地报错，不回滚输入 |
| `tg-filter-cache-dup` | 同名近似冲突提示 | 弹窗 | 只提示不动作；主按钮保持可点，点击后滚到此块并聚焦「仍然新建」（BUG-1176 / D7，不得静默新建也不得静默禁用） |
| `tg-filter-cache-dup-hint` | 页脚冲突原因 | 弹窗 | 只提示不动作；与冲突态同源，出现在主按钮同一行，保证点击点可见 |
| `tg-filter-cache-dup-use` | 归入近似同名的那部剧 | 弹窗 | 与 `series` 同受体：改选择，不提交 |
| `tg-filter-cache-dup-new` | 仍然新建 | 弹窗 | 同上：解除拦截，把主按钮恢复成「新建」 |
| `tg-filter-chip-bar` | 当前筛选词集合（非入口） | 命中工作台 · 副条 | BUG-1194/M3：只占原静态说明那一行，不新增集号/季号控件（M2 已 NG 的旧条不恢复） |
| `tg-filter-keyword-chip` | 一枚筛选词（文本 + X） | 命中工作台 · 副条 | 首片 = 规则 keyword；多片 AND，只匹配消息正文 caption；`file_name` 不参与（BUG-1309） |
| `tg-filter-chip-remove` | 删除这枚筛选词 | 命中工作台 · 副条 · chip 内 | 删除包括首片；删空 = 显示全部命中，不隐藏面板、不报错 |
| `tg-filter-chip-add` | 进入新增筛选词输入态 | 命中工作台 · 副条 | 点击只打开同一行输入框，不改变列表；按钮高度 ≥36px |
| `tg-filter-chip-input` | 输入要追加的筛选词 | 命中工作台 · 副条 · 行内输入 | 回车提交，逗号/中文逗号可一次拆多片；空片与重复片丢弃，上限 12 |
| `tg-filter-chip-hidden-selected` | 被筛选隐藏却仍勾选的条目数（非入口） | 命中工作台 · 底栏 | 显式报数，禁「看不见却被入库」；与可见选中数分开 |
| `tg-filter-chip-hidden-clear` | 清除被隐藏的勾选 | 命中工作台 · 底栏 | 只删隐藏勾选，用户已做的可见减法原样保留 |
| `tg-filter-probe-card` | 预检摘要容器（非入口） | 命中工作台 · 命中行/组行展开区 | T0 免费元数据 + T1/T2 结果的共同容器；自身不可点 |
| `tg-filter-probe-button` | 这一条/这一组的入库前预检 | 命中工作台 · 命中行/组行展开区 | BUG-1310 主入口，紧挨缩略图与标题；只探测受体，不放全局工具栏 |
| `tg-filter-probe-result` | 格式/码流/音轨与跨时间抽样结果 | 命中工作台 · 展开区 | `unknown` 是一等状态；只给人工目检素材，不输出无水印/可播结论 |
| `tg-filter-probe-frame` | 一帧抽样预览 | 命中工作台 · 展开区 | 固定五帧槽位；失败帧保持 unknown，不用相邻帧顶替 |
| `tg-filter-cache-probe-button` | 同一批待入库内容的预检 | 缓存入库弹窗 · `tg-filter-cache-meta` 摘要区 | BUG-1310 副入口；与主入口共用 `probeTgHit()` |
| `tg-filter-cache-probe-result` | 副入口结果区 | 缓存入库弹窗 · 摘要区 | 与主入口同口径，unknown 不静默变干净 |
| `tg-filter-cache-probe-frame` | 副入口的一帧抽样 | 缓存入库弹窗 · 摘要区 | 固定五帧槽位，失败不顶替 |
| `tg-filter-error` | 筛选结果加载失败的原因摘要 | 筛选面板 · 列表区 | 只渲染 `describeUiError` 的有界人类摘要；原始接口串走「复制错误报告」，**不得直出原文**（BUG-974 / BUG-088） |
| `series-multi-play` | 播放序列（本剧要播哪几集） | 剧集卡 · 标题行（唯一主操作） | 受体是「这一次播放的序列」，不是某一集的字节 ⇒ 属于剧集卡的入口级动作。点它只进多选态，不开始播放 |
| `series-multi-exit` | 多选态本身 | 剧集卡 · 标题行 | 与 `series-multi-play` **同位置同尺寸**（一屏只允许一颗实心主按钮）；它的受体是「这次选择」，不是内容 |
| `series-select-bar` | 选择结果的汇总（已选几集） | 剧集卡 · 选集器之上 | 容器本身不可点；它只汇总下面那份清单的选择结果 |
| `series-select-count` | 同上（数字，非入口） | 剧集卡 · 选集器之上 | 只陈述已选条数；数字必须等于可播选中项，含无字节/图片集即 FAIL |
| `series-select-all` | 整份可播清单 | 剧集卡 · 选集器之上 | 受体是「清单」⇒ 属于清单级动作（全选/取消全选），不进任何一行的行内 |
| `series-play-selected` | 选中集的字节 | 剧集卡 · 选集器之上 | 受体是内容的字节 ⇒ 只在多选态出现；未选任何集时禁用（不隐藏），且只播选中集，不得回退成整部剧集 |
| `episode-select-check` | 这一集是否进播放序列 | 清单 · 选集行内 | 状态标记（非独立按钮，热区=整行）：16×16、未选中也渲染；图片集/无字节集必须 `data-pickable="0"` 并禁用 |
| `series-tags-expand` | 折起后未显示的标签集合（「+N」） | 剧集详情 · 概览块标签区末尾 | BUG-1368 / V11：标签区恒最多 2 行（`TAG_ROW_CLAMP_PX`），仅当真有隐藏标签才渲染；点击就地展开全部、按钮变「收起」，切剧集归零；标签仍走 `TagToken` 唯一原语，不改视觉 |
| `episode-focus-source` | 这一集的来源（徽标） | 剧集详情 · 标题行 | 只陈述事实（图标 + 来源名），不承载跳转；跳转仍在来源块（入口贴着它解释的那条来源） |
| `episode-source-recommend` | —（2026-11-25 D1=C 已删除） | 剧集详情 · 主版本行 L1 | 用户撤销系统推荐：不再渲染，保留登记行只为历史追溯；当前唯一入口是 `episode-source-switch` |
| `episode-source-recommend-flag` | —（2026-11-25 D1=C 已删除） | 剧集详情 · 展开后的同源子项 | 同上：不再标记「推荐」；保留登记行只为历史追溯 |
| `episode-source-group` | 同一 `contentHash` 的一组来源（容器） | 剧集详情 · 来源块 | BUG-1110：只有一层展开，全部组同开同关；`data-open` 反映组级 `sourcesOpen`，不逐组独立 |
| `episode-sources-expand-all` | 一次展开/收起全部来源组 | 剧集详情 · 来源块顶部 | BUG-1110：这是「组集合」的批量操作；真正的展开单位是每组组头，组内不再有逐条第二层展开 |
| `episode-source-group-toggle` | 展开/收起这一组来源 | 剧集详情 · 来源组头 | BUG-1110 复报：组必须有自己的操作概念；组开则该组全部来源条目与操作一次展开 |
| `episode-source-group-head` | 展开/收起这一组来源（HASH 组卡·组头整行） | 剧集详情 · 来源组头整行 | BUG-1183/R5′：展开单位是 `hash:<contentHash>` 组，每组独立开合；用户点的是组卡本体，不是 15px 指纹按钮；内部动作控件不得误触发 |
| `episode-source-group-items` | 组内来源列表（容器） | 剧集详情 · 组头下 | 始终在 DOM，收起时 `hidden`；子项 `episode-source-*` testid 逐字不变，保证既有脚本定位不失效 |
| `episode-source-group-quick` | 同组内每条来源的常驻入口区 | 剧集详情 · 组头（折叠态常驻） | BUG-1082/1083 复报修正（用户选 C）：收起也不得丢失「明确两个来源 + 跳转 TG / 查看」；`data-count` = 本组来源数 |
| `episode-source-group-quick-source` | 这一条来源自身的坐标标识（非入口） | 组头 · 快捷区 | `data-item-id` 区分同 hash 的两条来源；文字取 `originLabelOf`，只标识，不承载动作 |
| `episode-source-group-quick-jump-tg` | 这一条来源在 TG 的消息 | 组头 · 快捷区 | 每条来源各自一颗，点开对应消息；与子项 `episode-source-jump-tg-alt` 同源，不因组折叠消失 |
| `episode-source-group-quick-view` | 这一条来源的浏览器深链 | 组头 · 快捷区 | 每条来源各自一颗，无合法坐标不渲染；与子项 `episode-source-view-tg-alt` 同源 |
| `episode-source-mark-dirty`（已退役） | 原写死标脏按钮 | — | BUG-1254/WM4：替换为下方功能标记入口；旧判据已迁移，不得再新增引用 |
| `episode-source-mark-dirty-alt`（已退役） | 原备用源写死标脏按钮 | — | 同上 |
| `episode-source-function-marks` | 主版本来源行功能标记入口（判定三态 + 自定义标记） | 媒体 · 剧集详情 · 来源行 · 展开动作区 | BUG-1264 恢复；BUG-1272/WM9 与标签隔离；BUG-1274/WM10 恢复自定义标记（独立 `media_mark`，与 `media_tag` 零共享） |
| `episode-source-alt-function-marks` | 备用源功能标记入口 | 媒体 · 剧集详情 · 备用源 · 展开动作区 | BUG-1264：与主源同一组件、同口径，只换 alt 后缀 |
| `episode-source-verdict-original` | 水印三态：标原厂 | 媒体 · 剧集详情 · 功能标记浮层 | BUG-1264 恢复：只写 `watermarkVerdict=1`，不碰 tag/title/contentType |
| `episode-source-mark-float` | 功能标记非模态浮层（内容源判定三态 + 标记输入/列表） | 媒体 · 剧集详情 · 来源行 | BUG-1264 恢复；BUG-1272/WM9：点外/Esc 关闭，零媒体库标签控件；BUG-1274/WM10 三段结构；WM11：删掉「已挂 chips」重复区，显示只有列表一处 |
| `episode-source-mark-input` | 标记浮层内「新建标记」输入框 | 媒体 · 剧集详情 · 来源行 · 功能标记浮层 | BUG-1274/WM10：回车即建（重名幂等）并自动勾选 |
| `episode-source-mark-submit` | 标记浮层内「添加」按钮 | 同上 | BUG-1274/WM10：与回车同语义 |
| `episode-source-mark-list` | 标记项列表（媒体标记全集） | 同上 | BUG-1274/WM10：0 计数项照样列出，多选 |
| `episode-source-mark-picked-count` | 已挂标记计数（不是第二份列表） | 同上 | BUG-1274/WM11：只报数量，显示只有列表一处 |
| `episode-source-mark-item-<id>` | 标记项单行（勾选态） | 同上 | BUG-1274/WM10：`aria-pressed` 表达已挂 |
| `episode-source-mark-row-<id>` | 标记项行容器（勾选按钮 + 删除按钮） | 同上 | BUG-1274/WM11 |
| `episode-source-mark-del-<id>` | 删除标记项（进入二次确认） | 同上 | BUG-1274/WM11：全局删除，影响所有条目 |
| `episode-source-mark-del-confirm-<id>` | 删除标记项二次确认 | 同上 | BUG-1274/WM11 |
| `episode-source-mark-input-error` | 标记输入误用提示（空/超长/重名） | 同上 | BUG-1274/WM11：`role=alert` |
| `episode-source-mark-picked-inline`（已退役） | WM12 的旁路摘要 | — | BUG-1279/WM14：用户裁定 1:1 替换——标记名必须在原 verdict 徽标位显示，入口旁摘要撤销 |
| `episode-source-alt-mark-picked-inline`（已退役） | 同上（备用源） | — | BUG-1279/WM14：主备同口径退役 |
| `episode-source-tags-apply`（已退役） | 原功能标记浮层里的自定义 tag 写入按钮 | — | BUG-1272/WM9：标记与标签没有任何关系；BUG-1274/WM10 改用独立 `media_mark`；旧 testid 不得再挂载 |
| `episode-source-reingest`（已退役） | 原剧集详情来源行 TG 修正归属入口 | — | BUG-1262：用户裁定「完全不在同一模块的东西胡乱弄到一起」；来源行动作条不再挂 TG 重归弹窗，纠错只在 TG 面板 A/B 面提供 |
| `episode-source-reingest-alt`（已退役） | 同上（备用源行） | — | BUG-1262：主备同口径退役；媒体来源域仅保留来源查看/切换/文件信息动作 |
| `episode-row-duration` | 这一集的时长（非入口） | 清单 · 选集行内 | 只陈述 `ep.duration`；缺失不渲染、不写 `--:--`；不得用来源数据（剧名/编号）冒充 |
| `episode-play-state` | 这一集此刻能否播放（非入口） | 清单 · 选集行内 | 六档 `data-state=playable|unplayable|processing|error|cancelled|missing` 由字节 + 缓存任务 + 转码失败共同派生；`data-cached` 单独暴露字节是否落地。**判据与渲染的唯一实现在 `components/media/episodePlayState.tsx`**，播放页列表（`episode-list-play-state-*`）共用同一实现。**2026-11-19 用户复报裁定：「已缓存」绝对废弃，媒体库/播放页可见词统一为「可直放」**，title 诊断串也不得再出现「已缓存」。BUG-1047 A：投递形态词（可直放/已转码/…）只进 `title` 诊断串 + `data-delivery-state`/`data-transcode-state` 锚点，**不进常驻可见位**（`cached` 与 `raw` 同义，并列显示=同一事实说两遍）；后端字段缺席则不渲染，前端禁止现拼 |
| `player-generate-playable-copy` | 播放页「生成可播放副本」手动入口 | 播放器 · 失败态 | BUG-1044 A：播放会话内 ffmpeg 恒 0，解不动的片源不再自动切 compatSrc；本按钮是**唯一**允许起转码的用户显式出口，产物落盘后回放 0 ffmpeg。BUG-1049：仅当 `nativePlayable === false`（后端 `directPlayable=false`）时才下传回调；四条自动兜底路径不得入队，不得常驻误导 |
| `player-loop` | 本次播放序列是否循环（非入口） | 播放器 · 控制条 | BUG-996：`data-active` / `aria-pressed` 必须恒等于调用方持有的 `loopMode`，不得靠「点过按钮」推断；默认 `0`。单独进入（`sequenceLength=1`）`ended` 必须回本条 `currentTime=0` 且不推进下一集；多选进入段间照旧连播、只把**序列末尾**改为回可播链首。关循环时 `ended` 链一字不改 |
| `player-play-interval` | 是否应用播放区间（只看高潮 / 整集全播）（非入口） | 播放器 · 控制条 | feature-play-interval-toggle.md：`data-active` / `aria-pressed` 恒等于 `playIntervalApplied`，默认 `1`（应用区间，零回归）。本次播放整体一个值、无持久化。`data-disabled=1` 表示当前条目无播放区间（无分集 / 空区间）⇒ 按钮始终显示但禁用置灰、点击无效。**关时播放器 `skipSegments` 与连播 `timeline` 必须同源传 null**（整集全播 + 时间轴按整集长度拼接），否则进度条与画面对不齐 |
| `player-pip` | 这次播放是否进入画中画（非入口） | 播放器 · 控制条 | `data-active` 必须由 `enter/leavepictureinpicture` 事件驱动，不得靠「点过按钮」推断。**BUG-723 改判**：离开播放页**不得**结束会话 —— 小窗的用途就是播放不被打断，关页面只隐藏（`viewer-host` 的 `data-hidden=1`）；只有「不在小窗」时关闭才真结束 |
| `titlebar-pin` | 窗口置顶（钉子）开关 | 窗口标题栏（全局常驻） | BUG-1121 / 第6点：钉子从播放器控制条上移至标题栏（PotPlayer 式），任意页面可用；`data-active` 只认壳命令 `window_always_on_top` 回读；浏览器调试态仅本地可观测状态，生产网页态直说不支持 |
| `viewer-host` | 播放页这一次会话（隐藏 ≠ 结束） | 播放器 · 页面宿主 | BUG-723：`data-hidden=1` 表示**页面隐藏、元素仍在文档里**（`opacity-0 + pointer-events-none + inert`，不是 `display:none` —— 后者会让 WebView2 结束画中画）。判据：隐藏态下 `<video>` 仍在 DOM、PiP 会话存活；点小窗「返回标签页」后 `data-hidden` 回到 `0` |
| `viewer-play-state` | 此刻正在播的这一条**正在处理/转码中**（非入口） | 播放器 · 返回行 | BUG-724：状态必须**看得见**（点 + 状态词），不得只给一颗 6px 圆点靠 `title` 说明。判据与词走 `components/media/episodePlayState.tsx::playStateHint` 的唯一实现，与选集行内的灯同源。**BUG-781 收窄渲染面**：只有 `data-state=processing` 渲染；`playable`（可直放）/`missing`（待处理）是稳态、`error`/`cancelled` 已有 `viewer-play-alert` 提醒条 ⇒ 一律不渲染（返回行右端禁止常驻状态标签，`可直放` 出现在该行即 FAIL） |
| `episode-transcode-banner` | 这一集为什么播不了（非入口） | 剧集详情 · 标题行**下方独立一行** | BUG-719：含 ffmpeg 原文的信息**不得**进标题行（原文一长就把标题行撑成两行）。行内 = 状态 + 原因（`min-w-0 flex-1 truncate`，全文在 `title`）+ 处置；原因再长只截断自己 |
| `tg-filter-cache-target` | 本次要归入/新建的目标名（非入口） | TG · 缓存入库弹窗底部 | 只陈述目标（`truncate` + `title` 看全文）；**动作按钮的文案不得来自它**（≤6 字） |
| `ingest-popover` | 入库三档概览（全局） | 底栏 · 上部右侧浮层 | 只给计数与最近几条；**数据只来自状态接口**（daemon `/api/activity` 聚合 → `useIngestGroups`），不得直连 TG 私有列表接口；不得提供取消/删除任务（全局层不改模块状态） |
| `ingest-popover-overlay` | 关闭浮层（点外面） | 底栏 · 浮层遮罩 | 只关闭，不执行任何动作 |
| `ingest-popover-close` | 关闭浮层 | 底栏 · 浮层头部 | 与 Esc / 点外面同一语义，只留这两个关闭入口 |
| `ingest-popover-open-download` | 入库对象所属的域 = **下载域** | 底栏 · 浮层底部 | 跨域出口 = **导航**（`dlFilter=running`），一颗入口级按钮；不得改成「在 TG 查看」——入库对象是下载域的数据 |
| `ingest-popover-error` | 取不到任务列表的原因（非入口） | 底栏 · 浮层内 | 必须直出原因，不得渲染成「没有任务」 |
| `ingest-popover-unavailable` | cache 来源不可用的原因（非入口） | 底栏 · 浮层内 | 端点通但来源取不到（orig-tg 不可达/被关闭）时直出；行**不清空**（BUG-318） |
| `ingest-sheet-speed` | 入库详情单的**速度**读数（非入口） | 入库详情单 · 元信息行（BUG-922 / `value-slot-standard.md`） | 固定值槽：静态标题 + 动态值恒在；无读数值给 `—` 或原因，不整块消失 |
| `ingest-sheet-eta` | 入库详情单的**剩余时间**读数（非入口） | 入库详情单 · 元信息行 | 同上：任意状态下槽都在 |
| `ingest-sheet-proxy` | 入库详情单的 **TG 代理**读数（非入口） | 入库详情单 · 元信息行（BUG-921） | 取 `/api/tg/diag` 真值；取不到写「未知（诊断不可用）」，不写成「直连」 |
| `download-detail-speed-slot` | 下载明细单的**速度**读数（非入口） | 下载明细单 · 元信息行（BUG-922） | 同上：任意状态下槽都在 |
| `download-detail-eta-slot` | 下载明细单的**剩余时间**读数（非入口） | 下载明细单 · 元信息行 | 同上 |
| `download-detail-proxy-slot` | 下载明细单的**代理**读数（非入口） | 下载明细单 · 元信息行（BUG-921） | 取 `/api/config` 的 `proxy`；取不到给原因，不整块消失 |
| `engine-status-popover` | 插件与引擎的此刻状态（非入口） | 底栏 · 连接状态点浮层 | **只陈述状态，不提供任何写动作**：重启的家在设置页（`restartEngine`）与 TG 面板（`restartTg`），底栏再加一颗就是第三个重复入口 |
| `engine-status-overlay` | 关闭状态浮层（点外面） | 底栏 · 浮层遮罩 | 只关闭 |
| `engine-status-close` | 关闭状态浮层 | 底栏 · 浮层头部 | 与 Esc / 点外面同一语义 |
| `engine-status-daemon` | 引擎（daemon）进程 | 底栏 · 状态浮层首行 | `data-level=ok|down`；daemon 挂了，下面所有插件都不可信（顺序由它决定） |
| `engine-status-plugin` | 一个插件 | 底栏 · 状态浮层 | `data-level=ok|partial|down` 三档由 enabled/running/installed/lastError/linkDown 派生，不是形容词 |
| `engine-status-error` | 状态查询失败的原因（非入口） | 底栏 · 状态浮层 | 直出原因，不得静默渲染成「全部正常」 |
| `tg-monitor-menu` | 监控中的频道集合（订阅关系上的那个布尔） | TG 域 · root 标题右槽（右上角） | **只在 `view==='tg'` 存在**；左栏恒 2 节，出现「监控」第三节即 FAIL（BUG-507 定案 / BUG-708 恢复）；`aria-controls="tg-monitor-list"` |
| `tg-monitor-overlay` | 关闭监控面板（点面板外） | TG 域 · portal 到 body 的遮罩 | 只关闭；面板内部点击不冒泡（否则选日期就关了）。**不是**左栏一节，也不在任何滚动容器里 |
| `tg-monitor-pause` | 暂停/恢复这一条监控频道（行级动作） | TG · 监控列表行 | BUG-1251 ③：只翻后端 `paused` 列；订阅关系、已入库消息与游标保留；`data-paused=0|1` |
| `tg-monitor-paused-badge` | 该行已暂停的状态说明（非入口） | TG · 监控列表行 | BUG-1251 ③：与行 `data-paused` 同真源，暂停时仍可见可恢复 |
| `tg-filter-read-badge` | 本次挂载内已点开读过的规则（非入口） | TG · 活动规则行 · **标题文本区前缀** | 2026-12-03 用户 NG：点击后 `newHits` 归零，行不能当场消失；`data-filter-id` 指回规则；重新挂载即清，不是 `doneAt`（停止监听）。BUG-1256 复报后从右端徽标区移到标题前缀，与动作层几何隔离，不靠 opacity 让位 |
| `tg-filter-done-badge` | 规则「已停止」状态（非入口） | TG · 活动规则行 | BUG-1257/M9：`doneAt>0` 是状态切换，实体仍在列表中，可「重新监听」恢复 |
| `tg-filter-edit` | 这条收集规则（显示名 / 关键词） | 清单 · 规则行动作 | 受体是规则本身，不是命中内容；原地更新，不删规则（BUG-705） |
| `tg-filter-edit-dialog` | 规则的编辑态 | 弹窗 | 与「+ 新建」同形态同位置；清空即非法（显示名与关键词都必填） |
| `tg-filter-edit-label` | 规则的显示名 | 弹窗 · 输入 | 只改显示名，不影响命中计数 |
| `tg-filter-edit-keyword` | 规则的匹配关键词 | 弹窗 · 输入 | 改它 ⇒ 命中集合换一批，保存后必须重拉列表（不得沿用旧数） |
| `tg-filter-edit-hint` | 改动的后果说明（文字） | 弹窗 | 只陈述已实现后果：改名不动命中、改词重算命中；无动作 |
| `tg-filter-edit-save` | 保存本次编辑 | 弹窗 · 主按钮 | 只在有改动时可用；撞车（409）走错误条，不静默合并两条规则 |
| `tg-filter-search` | 收集规则节内检索词（读数，非入口） | TG · 收集规则节 | BUG-1211 M2：`h-9`（≥36px）+ `relative` 父容器，不得用被裁切的 `h-7` |
| `tg-filter-search-clear` | 清空检索词 | TG · 收集规则节 · 输入框右端 | BUG-1211 M2：常驻可见（空态 `opacity-40`），点击清空并把焦点还给输入框 |
| `series-normalize` | 整部剧的结构（集标题统一 + 路径异常报告） | 剧集详情 · 动作组 | 受体是剧集结构，不是某条内容的字节；必须先预览再应用。**不归并**（BUG-729） |
| `series-normalize-dialog` | 整理的计划与确认 | 弹窗 | 预览（dry-run）与真写是两次请求；打开时只算计划 |
| `series-normalize-loading` | 预览计算中（文字） | 弹窗 | 只陈述状态，无动作 |
| `series-normalize-error` | 预览/应用的失败原因 | 弹窗 | 如实报错，不假装成功 |
| `series-normalize-empty` | 无需整理的空态 | 弹窗 | 标题与路径都为空时才出现；有任一项改动即不出现 |
| `series-normalize-plan` | 整理计划（两段列表的容器） | 弹窗 · 计划 | 只读；`data-count` 逐段可核。**没有「归并」段**（BUG-729 整条删除） |
| `series-normalize-titles` | 要统一的集标题（计数） | 弹窗 · 计划段 | `data-count` = 改标题条数；标准形 `<剧名> EPnn` |
| `series-normalize-title-row` | 单条标题改动（前 → 后） | 弹窗 · 计划行 | 只读；完整文本进 `title`，行内截断 |
| `series-normalize-paths` | 路径异常（计数） | 弹窗 · 计划段 | **只报告不搬字节**：改路径 = 搬文件，必须单独一步（BUG-421） |
| `series-normalize-path-row` | 单条路径异常 | 弹窗 · 计划行 | `data-status` = `missing` / `absolute`；无动作 |
| `series-normalize-apply` | 应用整理（真写） | 弹窗 · 主按钮 | 只在有计划时可用；幂等 —— 第二次打开应报「无需整理」 |
| `series-normalize-close` | 关闭弹层 | 弹窗 · 次按钮 | 不改任何数据 |
| `media-dedupe` | 库内同 hash 的冗余条目（**全库**，不读选择集） | 标题行 · 文件域动作组 | 受体是「同一份内容被挂多次」，跨剧集，不属于任何一部剧；与剧集级「整理」区分（BUG-703） |
| `media-dedupe-dialog` | 清理的计划与确认 | 弹窗 | 预览（dry-run）与真写是两次请求；打开时只算计划 |
| `media-dedupe-loading` | 扫描中（文字） | 弹窗 | 只陈述状态，无动作 |
| `media-dedupe-error` | 预览/应用的失败原因 | 弹窗 | 如实报错，不假装「没有重复」 |
| `media-dedupe-empty` | 无重复内容的空态 | 弹窗 | 动作与跨集两组都为空时才出现 |
| `media-dedupe-actions` | 将移除的冗余（计数） | 弹窗 · 计划段 | `data-count` = 动作条数；每条都会解挂、可能连条目行一起删 |
| `media-dedupe-action-row` | 单条冗余（剧集 · 集 · 标题 · 来源 ref） | 弹窗 · 计划行 | 只读；`ref` 必须直出，让用户看得见「这条是哪来的」 |
| `media-dedupe-cross` | 跨集同内容（计数） | 弹窗 · 计划段 | **只报告不动手**：`media_episode.item_id` 全表 UNIQUE，同一份内容进两部剧必须两条，删了等于删集 |
| `media-dedupe-cross-row` | 单条跨集同内容 | 弹窗 · 计划行 | 只读；无任何动作入口 |
| `media-dedupe-applied` | 已清理的结果（条数 / 解挂处数） | 弹窗 | 数字取自引擎返回值，不由前端推算 |
| `media-dedupe-apply` | 应用清理（真写） | 弹窗 · 主按钮 | 只在有动作时可用；幂等 —— 第二次应报「没有发现重复内容」 |
| `media-dedupe-close` | 关闭弹层 | 弹窗 · 次按钮 | 不改任何数据 |
| `boot-gate` | 整个界面的**启动前置条件**（引擎就绪） | 应用最外层 · 闸门 | 就绪前不挂载任何面板 ⇒ 结构上不存在「面板比 daemon 早」的请求（BUG-707）；`data-phase=starting|failed` 可核 |
| `boot-gate-starting` | 启动进度（文字） | 闸门 | `data-step=daemon|store`；只陈述状态，无动作，不可跳过 |
| `boot-gate-error` | 引擎起不来的原因区 | 闸门 · 失败态 | 只在真失败时出现；不得渲染成「正在启动」 |
| `boot-gate-error-detail` | 底层失败原因（原文） | 闸门 · 失败态 | 直出错误串（含端点），供排障复制；不得改写成形容词 |
| `boot-gate-retry` | 引擎进程 | 闸门 · 失败态 · 主按钮 | 重新走 `ensure_daemon`（幂等）；成功即放行，失败留在原地并换新原因 |
| `series-cover-target` | 这次换图改哪个槽位（剧集封面 / 本集主图） | 弹窗 · 受体选择 | 两个槽位是**两次独立写入**（BUG-709 C3）；切换只改目标，不写库 |
| `series-cover-target-cover` | 剧集封面槽位 | 弹窗 · 受体 | 选中后「选一张」写 `media_series.cover_item_id` |
| `series-cover-target-episode` | 本集主图槽位 | 弹窗 · 受体 | 选中后「选一张」写 `media_episode.poster_item_id`；标签必须带当前集号，否则不知道改的是哪一集 |
| `series-cover-target-auto` | 本集主图的来源（自动） | 弹窗 · 受体说明 | 只在**未人定**时出现，说明「挂图首张 / 原始画面」；它是说明不是入口 |
| `series-cover-layers` | 候选的三个来源层 | 弹窗 · 层选择 | 层序固定：本剧每集图 → 其他剧集（不分类）→ 管理路径；同一层混入另一层条目即 FAIL（C2） |
| `series-cover-episodes` | 本剧的集列表（左列） | 弹窗 · 选集 | 先选集再选图；列出**全部**集，不因「有没有图」隐藏（BUG-645 的教训） |
| `series-cover-episode` | 单集的槽位号 | 弹窗 · 选集行 | `data-custom=1` = 这一集的主图是人定的；只切当前集，不写库 |
| `series-cover-option-sprite` | 换图器里视频候选的抽帧格 | 弹窗 · 候选格 | BUG-960 A：视频候选走 `GET /api/media/items/:id/sprite` manifest 触发生成、CSS 裁中间帧；抽帧失败则格子禁用，不得把视频本体塞 `<img>`（黑块）。与 `series-cover-option` 同一可点/不可点契约（`data-ready=0` 不可点） |
| `series-cover-option-pending` | 缩略图未就绪的占位 | 弹窗 · 候选格 | 未就绪的格子**不可点**（`data-ready=0`）；「黑框但可点」即 FAIL（C5，BUG-709 原始形态） |
| `series-cover-loading` | 候选池加载中（文字） | 弹窗 | 只陈述状态；不得用空态冒充「没有图」 |
| `series-cover-pick-more` | 候选滚动加载状态条 | 弹窗 · 网格底 | BUG-1059：`data-has-more=1` 时提示滚动加载，`0` 时「已全部加载」；首屏只渲染一批，不得一次性挂载全部候选（图片请求洪峰） |
| `series-preview-frames` | 详情级「生成浏览图」入口 | 媒体库详情 · `series-actions` | BUG-1201：只在本剧有视频集时渲染；非播放会话动作，点开生成面板而非直接起 ffmpeg |
| `series-cover-generate` | 换图器内「生成本集浏览图」 | 换图弹窗 · 层选择下方 | BUG-1201：只对有本体的视频集渲染；生成成功后候选帧重挂载，不得关弹窗才能用 |
| `preview-frames-dialog` | 生成 / 浏览面板 | 弹窗 · 主区 | BUG-1201：`DialogShell` 承载，点框外不关（BUG-560）；播放会话中不得渲染 |
| `preview-frames-dialog-close` | 面板关闭（✕） | 弹窗 · 标题行 | BUG-1201 M5：生成在途也可关；关闭即取消后续未提交条目，已落盘产物不回滚 |
| `preview-frames-hint` | 生成规则说明（非入口） | 弹窗 · 顶部 | BUG-1201 M5：如实说明两类产物（换图雪碧图 / 浏览图 poster）、纯读回填、关闭取消 |
| `preview-frames-generate` | 生成全部视频集 | 弹窗 · 主按钮 | BUG-1201 M5：前端逐条 POST，每条返回即回填；在途禁用，关闭面板取消后续 |
| `preview-frames-retry` | 重试失败项 | 弹窗 · 次按钮 | BUG-1201：只在有 `failed`/`throttled`/`exhausted` 项时出现；`disabled`/`no_ffmpeg` 不提供重试 |
| `preview-frames-progress` | 已处理 / 总数 | 弹窗 · 状态读数 | BUG-1201 M5：`data-done` / `data-total` 逐条推进；`data-loading=1` 表示只读回填中 |
| `preview-frames-open-picker` | 从生成面板去换图 | 弹窗 · 次按钮 | BUG-1201：无就绪项时禁用；只切面板、不写库 |
| `preview-frames-close` | 关闭 / 取消后续（显式文字按钮） | 弹窗 · 次按钮 | BUG-1201 M5：与 ✕ / Esc 三条关闭路径并存；生成在途文案变「取消后续」且始终可点 |
| `preview-frames-empty` | 没有可生成视频时的空态 | 弹窗 · 主区 | BUG-1201：只在视频集数为 0 时出现，不得用空态冒充生成失败 |
| `preview-frames-row` | 单集生成结果行 | 弹窗 · 结果行 | BUG-1201 M5：`data-status` 是英文枚举（`ready`/`failed`/`missing`/…）；`data-poster-ready` 区分浏览图是否已存 |
| `preview-frames-jpg` | 真实雪碧图帧格（可点放大） | 弹窗 · 结果行 | BUG-1201：仅 `status=ready` 渲染；点击进统一灯箱看整张网格图 |
| `preview-frames-poster` | 已落库浏览图缩略图 | 弹窗 · 结果行 | BUG-1201 M5：`poster` 非空才渲染；不得用雪碧图冒充浏览图 |
| `preview-frames-poster-open` | 放大浏览图（按钮） | 弹窗 · 结果行 | BUG-1212 M9：包住 `preview-frames-poster` 的按钮，点开单条 Lightbox；只放本条 poster data-uri，不混进雪碧图翻页组 |
| `preview-frames-no-image` | 清单在但 jpg 未落盘 | 弹窗 · 结果行 | BUG-1201：与 `status=ready` 并存，如实暴露坏产物，不伪装成生成失败 |
| `preview-frames-status` | 单集生成结论（文案） | 弹窗 · 结果行 | BUG-1201：文案键只由 `PREVIEW_STATUS_KEYS` 一处映射 |
| `preview-frames-reason` | 失败 / 退避原因原文 | 弹窗 · 结果行 | BUG-1201：直出服务端 reason，为空不渲染空壳，不折叠成「生成失败」 |
| `episode-image-picker-grid` | 挂图选择器的图片网格（滚动容器） | 挂图选择弹窗 · 主区 | BUG-1060：`data-visible`/`data-total` 暴露分批进度；首屏一批、滚到底追加，不得一次挂载 200 个 `<img src=/raw>` |
| `episode-image-picker-more` | 挂图网格滚动加载状态条 | 挂图选择弹窗 · 网格底 | BUG-1060：`data-has-more` 随分批耗尽归 0 |
| `series-cover-empty` | 某一层没有可用图片 | 弹窗 | 只在加载完成后出现，与 `series-cover-loading` 互斥 |
| `episode-poster-pick` | 这一集的主图（**图片本身**） | 单集右栏 · 预览框底条 | 受体就是这张图 ⇒ 贴在图上、不进动作条；打开换图器且受体预设为「本集主图」（BUG-709） |
| `episode-preview-poster` | 本集主图（人定 → 挂图首张） | 单集右栏 · 预览框 | `data-user-set=1` = 人定的；顺序必须是 人定 → 挂图首张 → raw 抽帧，抽帧优先即 FAIL（C4） |
| `episode-transcode-reason` | 转码失败的**原因原文** | 分集行 · 转码失败脚注 | 直出 ffmpeg 尾部原因，不得改写成「失败」；原因为空时不得渲染空壳（BUG-710 C2） |
| `episode-transcode-exhausted` | 自动重试已停止（文字） | 分集行 · 转码失败脚注 | 只在 `attempts ≥ 5` 时出现，与 `episode-transcode-retry-at` **互斥**；两者同现即 FAIL（C1） |
| `player-raw-fallback` | 播放降级的**事实**（正在播原文件） | 播放器 · 角标 | 只在 stream-first 失败并切到 raw 后出现；转码流恢复即消失（BUG-710 C3） |
| `download-integrity` | 已落盘字节的**完整性结论** | 下载明细 · 条目详情 | 只在 `completed` 行出现；`data-verified=1` ⇒ 前 12 位 sha256，`0` ⇒ 「未校验」+ 原因；用进度 100% 冒充已校验即 FAIL（BUG-711） |
| `episode-slot-merge-hint` | 改号撞上同剧另一集时**会发生什么**（非入口） | 单集编辑面板 · 集号行下方 | 只陈述后果（本条成为主内容、原那一条降为备用源），**不得**禁用保存或要求用户先改别人 —— 它出现即等于撞号，但它本身不是闸（BUG-720 第三次复报） |
| `player-time-text-secondary` | 第二条轴（PiP 时 = 整剧全局位置） | 播放器 · 时间文案后半 | **只是文字，不是第二根条**：PiP 原生条量的是文件轴，APP 主文案必须与它同分母（BUG-731）；这里只补信息，若它变成一根条即 FAIL |
| `viewer-play-alert` | 当前这一集出问题的**提醒** | 播放页 · 返回行下方 | 只在 `data-state` 为 `error`/`cancelled` 时出现；无问题的集出现即 FAIL（BUG-732） |
| `viewer-play-alert-word` | 问题类型（转码失败 / 缓存失败 / 缓存中断 / 已取消） | 提醒条 · 左 | 词取自 `episodePlayState` 唯一实现，不得在本处另写 if |
| `viewer-play-alert-detail` | 会不会自己好（第 N 次 / {time} 自动重试 / 已停止自动重试） | 提醒条 · 词后 | 与 `viewer-play-alert-word` 同层；「已停止」与「重试中」互斥 |
| `viewer-play-alert-reason` | 失败的**原因原文** | 提醒条 · 中部 | 直出，长文本省略在 `title`；为空时不得渲染空壳 |
| `viewer-play-alert-fix` | 处置（重建缓存 / 重新缓存） | 提醒条 · 右 | 唯一动作入口 `lib/episodeRepair`；词随成因变（转码 → 重建缓存，缓存 → 重新缓存），不得出现第二个按钮 |
| `viewer-play-fix-msg` | 处置结果（已重建 / 已重新入队 / 失败原因） | 提醒条下方 | 只陈述结果；**不得**在字节未落地前说「已恢复播放」 |
| `boot-skeleton` | 启动期间的**后台页面骨架**（装饰） | 启动闸门 · 启动卡背后 | 尺寸/颜色必须与真实布局一致（标题栏 `h-10`、侧栏 `w-48`、`bg-surface`），否则放行瞬间会跳；`aria-hidden`，不发任何请求（BUG-736） |
| `series-merge-merge-in-list` | 会被**并入**的剧集清单（不是「将删除」） | 合并弹窗 · 保留列表下方 | 后端只删 `media_series` 那一行，内容与字节从不删 ⇒ 措辞必须是「并入 / 从列表移除」；出现「删除」即 FAIL（BUG-737） |
| `series-merge-result` | 合并后的**结果**（最多几集、怎么归并） | 合并弹窗 · 确认步 | 必须说清「内容相同的合成一集多源、其余续编」与「内容与字节都保留」；只写「确认合并」即 FAIL（BUG-737） |
| `tg-thumb` | 一条 TG 内容的**缩略图**（全 TG 唯一缩略件，BUG-735/768 终版） | 查询命中行 / 筛选成员·单条详情 / 气泡左右列 / 链接卡 | **固定方框**（row 72 / tile 96 / detail 160，框形只随档位、不随类型）+ 内容 `object-contain` 居中；类型只由 ▶ 角标表达（不再有类型文本列/第二套媒体组件）；点开行为按**面**注入（BUG-768 复评）：**浏览面**（feed 气泡·相册）= 进内置播放器，**入库面**（查询·筛选·收集命中）= Lightbox 放大看内容且**零播放入口** |
| `bubble-open` | 已落盘条目的**播放**入口 | 浏览面 · 气泡操作行 | **只在浏览面**（feed）渲染，点击进内置播放器（`media-viewer=true`）；**入库面**（查询命中展开）出现即 FAIL —— 入库面只有「缓存入库」+ 状态徽标（BUG-768 复评） |
| `bubble-open-system` | 用**系统程序**打开（次要动作，非播放） | 浏览面 · 气泡操作行 | 无边框文字链、只在**真有本地路径**时给（路径未回填时给了就是点不动的死按钮）；`file` 类型时它是唯一动作（升为按钮）；入库面出现即 FAIL（同 `bubble-open`） |
| `album-open` | 相册完成态的**播放出口** | 浏览面 · 相册操作行 | 与 `album-done` 同现（BUG-185：完成态不得落 null），点击进内置播放器；删掉即回归 BUG-185 |
| `tg-hit-item-bytes` | 入库面详情的**条目内字节**（缓存中） | 入库面模板 `TgHitDetail` · meta 行 | 只在 `itemBytesTotal` 有值时出现（下载期间唯一活着的证据，BUG-181 同款判据）；模板唯一实现在 `components/tg/TgHitUnit.tsx`，查询命中与收集命中两处共用，**不得**在任一侧再写第二份详情模板（BUG-768 三报「一套模板」） |
| `tg-hit-cache-ingest` | 入库面详情的**缓存入库**动作 | 入库面模板 `TgHitDetail` · 动作行（查询命中展开） | 与浏览面气泡的 `bubble-cache-ingest` 同动作不同面 ⇒ 不同名（BUG-691：选择器不串）；已落盘/缓存中/排队中不渲染；**零播放** —— 本行不得出现任何播放类动作 |
| `tg-filter-cache-order` | 入库弹窗的**顺序区**（**只列视频**） | 缓存入库弹窗 · 顺序区（BUG-766） | 视频存在即显示（单条/批量都可见）；初始按推断集号（`第N集`/`EP N`/`S..E..`）排序，推断不出退回发布序；**传入顺序 = 后端落位顺序**；图片完全剥离出列表（用户 2026-11-10：「图片是用来展示的…主次和核心需要弄明白」），头部文案标注「图片 N 张自动跟随对应视频挂图」 |
| `tg-filter-cache-order-row` | 顺序区的一行**视频** | 缓存入库弹窗 · 顺序区 | 带序号 / 缩略图 / 标题 / **真实落位号徽标**（`EP N`，按编号方式+行序递推的真实落点，非标题推断首号，BUG-902-A）/ ▲▼ 调序按钮（端点行禁用对应方向）；徽标点击变输入框可单独编辑该行集号（BUG-902-B，见下两行）；图片不渲染行（锚定 = 初始序列里图片前面最近的视频，视频换位图片跟随） |
| `tg-filter-cache-order-ep-{messageId}` | 顺序区某行视频的**集号徽标按钮**（点击进入编辑） | 缓存入库弹窗 · 顺序区 · 每行 | 显示该行真实落位号 `EP N`；点击 ⇒ 切换为 `tg-filter-cache-order-ep-input-{messageId}` 输入框（BUG-902-B）。**盒模型 = `INLINE_CONTROL_GEOMETRY`**（与季号 / 行内集号输入框共用，BUG-927） |
| `tg-filter-cache-order-ep-input-{messageId}` | 顺序区某行视频的**集号内联输入框**（编辑态） | 缓存入库弹窗 · 顺序区 · 每行 | 数字、≥1；失焦/回车确认，写入该行覆盖并随提交下发 `episodeOverrides`（BUG-902-B） |
| `tg-filter-cache-numbering` | 入库弹窗的**编号区**（季三选 + 集编号三选），已并入「入库编排」单块 | 缓存入库弹窗 · 入库编排块内（与顺序区合并，BUG-900） | **季在集之前**（用户 2026-11-10）：季 = 下一季（`(seasonCount)+1`）/ 当前最末季 / 自定义手填，`effSeason` 自动推导；集 = 追加（缺省）/ 从 1 起 / 自定义起始号；落位撞已占单集区间 ⇒ **并入主源/次源**（BUG-867 后 Append 缺省路径同语义）；该子区无独立边框、常驻显示（不随顺序区有无视频而消失） |
> 2026-11-11 更正：原行 `` `tg-filter-cache-num-append` / `-fromStart` / `-custom` `` 是**合并格式**，
> `check_ui_entries.py` 把整格当成一个 testid，实际一个都没登记；且这三个字面量在代码中已不存在。
> 现状是「自动推断 + 自定义 ▾」折叠态：标题能解析集号 ⇒ fromStart；否则已选剧集 ⇒ append；新剧集 ⇒ fromStart；
> 仅推断不明确（标题集号与已有分集相撞 / 跨包不连续）或点 `tg-filter-cache-num-advanced` 才展开手动三选，
> 选择只生效于本次提交（不记忆）。语义归 `tg-filter-cache-numbering`，动作归
> `tg-filter-cache-num-advanced` / `tg-filter-cache-num-collapse`。
| `tg-filter-cache-num-start` | 自定义**起始集号**输入（展开态） | 缓存入库弹窗 · 编号子区 | 展开且选「自定义起始号」时出现；数字、≥1；补缺号/跨包拼接用 |
| `tg-filter-cache-num-advanced` | 编号方式「自定义 ▾」展开按钮 | 缓存入库弹窗 · 编号子区（折叠态） | 点击 = 把当前推断模式填入并展开手动三选；让设置更简单的入口 |
| `tg-filter-cache-num-collapse` | 编号方式「收起 ▴」按钮 | 缓存入库弹窗 · 编号子区（展开态且非歧义时） | 点击 = 收回手动三选，恢复自动推断；歧义场景下不显示（强制展开） |
> 2026-11-11 更正：原行 `` `tg-filter-cache-season-append` / `-latest` / `-custom` `` 同样是合并格式且字面量已不在代码中。
> 季三选现由 `tg-filter-cache-season-row` 承载（BUG-915）：模式 radio 是 `-season-mode-latest` /
> `-season-mode-append` / `-season-mode-custom`，读数在 `-season-target`（「季号 N」两个 span），
> 说明在 `-season-help`（带圈 ?）。**「下一季 = 现有季数 + 1」与「→ 将落入季 N」两条旧写法均已作废**：
> 季号真源 = 已有季号集合最大值（`ingest-dialog-standard.md` D4）。
| `tg-filter-cache-season-custom` | 自定义**季号**输入 | 缓存入库弹窗 · 季行右端 | 只在模式选「自定义」时出现；数字、≥1。**与模式 radio 不同名**（radio 是 `-season-mode-custom`）。尺寸走模板 `Input variant="inline"`（与 `EP n` 徽标同盒模型：19px 高 / 11px 等宽，BUG-927）；**禁止调用方传 `h-*` / `text-*`**（模板会剥离，写了也不生效） |
| `tg-filter-cache-order-help` | 顺序区的带圈 ?（图片挂图与集号规则） | 缓存入库弹窗 · 顺序表头 | 无边框圆形；说明「传入顺序 = 集号顺序；图片跟随视频挂图、不占集号」——**正文里不得再有整句说明**（BUG-913） |
| `tg-filter-cache-season-row` | **季行**容器（标签 + 三选 + 季号读数） | 缓存入库弹窗 · 编号区 | 恒定一行、高 28px；`data-season` = 当前季号、`data-season-source` = 模式 |
| `tg-filter-cache-episode-row` | **集行**容器（标签 + 落位区间 + 推断模式 + 展开入口） | 缓存入库弹窗 · 编号区 | 恒定一行、高 28px、在季行下方；`data-ep-start` / `data-ep-end` / `data-inferred` / `data-expanded` |
| `tg-filter-cache-episode-mode` | 集行的**推断编号方式**读数（非入口） | 缓存入库弹窗 · 集行右端 | 只陈述推断结果（追加 / 从 1 起 / 自定义起始号）+「（自动推断）」；手动三选只覆盖它，不改写它 |
| `tg-filter-cache-season-target` | 季行的**季号读数**（「季号 N」两个 span） | 缓存入库弹窗 · 季行右端（BUG-915） | 值 = 已有季号集合最大值 / 自定义手填值；与 `data-season` 同源，不得由 `seasonCount` 推导 |
| `tg-filter-cache-episode-target` | 集行「落位 EP a–EP b」读数 | 缓存入库弹窗 · 集行 | 区间宽度 = 顺序区视频条数；图片不占集号 |
| `tg-filter-cache-episode-help` | 集行带圈 ?（推断依据） | 缓存入库弹窗 · 集行 | 展开说明：标题集号 → 顺序 → 目标季已有集号 |
| `tg-filter-cache-season-help` | 季行带圈 ?（季号真源） | 缓存入库弹窗 · 季行 | 展开说明已有季号集合与最大值口径 |
| `${testId}-tip` | 带圈 ? 的**浮层正文**（派生 testid，统一约定） | 任意带圈 ? 的 `position: fixed` 浮层（`ui/help-dot.tsx`，BUG-928） | 只在展开时存在；`role="tooltip"`、288px 宽、视口内夹取（下方放不下则翻转 / 贴底）。**点击必须出浮层** —— 只挂 `title` 的原生悬停不算入口（用户 2026-11-11 判为「入口承诺不兑现」） |
| `tg-filter-cache-forecast` | 顺序区的**落位预测行**（已并入顺序区，BUG-900 去重） | 缓存入库弹窗 · 顺序区（BUG-775 / BUG-900） | 按当前编号方式实时算出「季 N · EP 区间」（只数视频成员）；提交前唯一可见的落位依据；图片挂图说明统一由顺序表头给出，避免与表头重复 |
| `tg-filter-cache-tokens` | 标题**拆分片段** chips 容器 | 缓存入库弹窗 · 标题输入下方 | 候选片段来自「最后一次手写标题」（`splitBase`），点选不会让候选缩水；带 `data-picked-count` / `data-segment-count` 供验收读数；本身无动作 |
| `tg-filter-cache-token` | 拆分片段中的一个（**多选 = 标题**） | 缓存入库弹窗 · 标题输入下方 · chips | 点选 = 该段进入标题，多选即 `A B`（空格连接）；全取消 = 回到打开弹窗时的标题。筛选永远由标题派生，不另立口径（BUG-926 / 标准 D5）；带 `data-picked` |
| `tg-filter-cache-token-clear` | 清空全部拆分片段 | 缓存入库弹窗 · chips 行尾 | 只在已选 ≥1 时出现；点 = 标题回到打开弹窗时的值 |
| `tg-filter-cache-add-rule-row` | 「添加到收集规则」勾选行（容器） | 缓存入库弹窗底部 · 规则区 | 只在勾选后出现关键词编辑区；本身不写库 |
| `tg-filter-cache-add-rule` | 「添加到收集规则」勾选框 | 缓存入库弹窗底部 · 规则区 · 行内 | 默认勾选（延续 BUG-484 标题即筛选）；取消 ⇒ 只入库不建规则 |
| `tg-filter-cache-rule-keywords` | **收集规则关键词**区（容器） | 缓存入库弹窗底部（勾选后出现） | 收集规则**就一条**；不提供「新建第二条」入口 |
| `tg-filter-cache-rule-keyword-input` | 该条规则的关键词文本（编辑） | 缓存入库弹窗 · 规则区 · 编辑态 | 只在编辑态出现；默认取标题（单段）/ 空（多段）；**清空 = 不建规则**（用户 2026-11-10 校准） |
| `tg-filter-cache-rule-keyword` | 拆分词候选（点选填入关键词） | 缓存入库弹窗 · 规则区 · 编辑态 | 只在多段标题时出现；点选只改 draft，不直接提交 |
| `viewer-sequence` | 本次打开的**播放序列**（无剧集归属时「选集」TAB 的内容） | 播放页 · 右栏「选集」TAB | BUG-835：右栏是固定版式，不能因无 `seriesId` 整栏消失；序列取自 `MediaViewer` 的 `items` 单一真源，与有剧集时的 `EpisodeList` 共用同一槽位。**BUG-950：边界由入口侧决定，TG 浏览面只给当前相册单元内的同型可播条目**，禁止把整份频道 feed / 浏览面可滚范围当播放序列；`specs/feature-tg.md §4.2 / §7` |
| `viewer-sequence-item` | 播放序列中的一集（切到该集） | 播放页 · 右栏「选集」TAB · 清单 | 受体是「看哪一集」而非内容字节 ⇒ 属清单；点击只调 `onIndex`，不改任何字节 |
| `viewer-status-bar` | 播放页**状态底栏**容器 | 播放页 · 底部（BUG-836） | 依据 BUG-794「状态监控只在底栏」；恒定渲染、不随 TAB/剧集有无变化；三段 = 播放文件位置 / 缓存进度 / 缓存文件；不得出现剧情正文（BUG-835 撤销 `viewer-text`） |
| `viewer-status-file` | 当前播放源形态 + 字节文件绝对路径 | 播放页 · 状态底栏 · 展示 | 纯展示、无动作；代理路径后端未下发时只陈述「转码代理流」，**不得编造本地路径** |
| `viewer-status-progress` | 当前条目的缓存任务进度 | 播放页 · 状态底栏 · 展示 | 读 `MediaViewer` 同一份 `cacheTasks` 快照（不另开轮询）；任务缺失 ≠ 未缓存，字节在盘直出「已缓存」 |
| `viewer-status-cache` | 已落盘的缓存文件名与字节态 | 播放页 · 状态底栏 · 展示 | 纯展示；`hasBytes` 决定「字节在盘 / 未落盘」，不得用 `Boolean(filePath)` 推断 |
| `nav-plugin-<id>` | 插件域一级入口（id = 注册表 `plugins[]` 的 id） | 侧栏 · 插件分组（BUG-848 §3.4） | 由 `/api/config.plugins[]` 中 `enabled && ui` 的条目**数据驱动**：标签取注册表 `label`，视图 id = `plugin:<id>`。禁止为具体插件写分支（新增插件前端 `git diff = 0` 是硬指标） |
> BUG-1135：`plugin-page-title` 已删除（旧口径「插件域标题归插件页」作废）。标题唯一落工具栏 `page-title`（`ContextBar > ViewTitle`，取 pluginNav label）；内容区不得再出标题。
| `plugin-dashboard` | dashboard 布局根（tiles + 页级动作） | 插件域页面 · 主内容 | 布局容器由 schema `layout` 决定；tile 内容读 `dataSource`，取不到时在 `plugin-error` 直出原因，不伪造 tile 数 |
| `plugin-detail` | detail 布局根（键值分组） | 插件域页面 · 主内容 | 分组取 schema `groups`；未给 `groups` 时按数据字段平铺（不是「空页面」） |
| `plugin-form` | form 布局根（设置/提交表单） | 插件域页面 · 主内容 | 字段取 schema `fields`；提交目标 = `actions[0].path` 或 `dataSource.path`，缺失即报错而不是静默无动作 |
| `plugin-table` | table 布局根（表头 + 行） | 插件域页面 · 主内容 | 表头**只**由 schema `columns` 生成；数据取不到时表头仍在、行数为 0（取不到 ≠ 没有） |
| `plugin-row` | table 布局中的一行 | 插件域页面 · 表格 · 行 | 行内动作 `plugin-action-<id>` 按 `actions[].body.$row.<key>` 取值引用，宿主不执行表达式 |
| `plugin-submit` | form 布局的提交按钮 | 插件域页面 · 表单 · 主操作 | 动作语义 → `Button`（TONE_VARIANT.primary），不得用裸 `<button>` |
| `plugin-loading` | 数据拉取中的占位 | 插件域页面 · 主内容 | 只在「尚无数据且正在拉」时出现；已有数据时静默刷新（不闪白） |
| `plugin-action-result` | 插件声明式动作完成后的可见结果 | 插件域页面 · 动作结果（BUG-1107） | 成功消息来自响应 `message`；失败仍走 `plugin-error`；`intent=preview` 打开唯一播放器，`intent=ingest` 打开流程容器而不写本条（BUG-1143） |
| `plugin-ingest-dialog` | 一次入库流程（详情/字段/确认/任务态的容器） | 插件域页面 · 模态流程（BUG-1143） | 点击 `intent=ingest` 后先出现；提交前不 POST；关闭只走 ✕/Esc/显式按钮，遮罩不关闭（BUG-560） |
| `plugin-ingest-heading` | 流程容器标题 | 流程容器 · 说明 | 来自 `flow.title`，纯说明非入口；不得拿它冒充任务完成 |
| `plugin-ingest-detail` | 详情摘要（标题/集数） | 流程容器 · 说明 | 来自 `detailPath` 的详情字段；读取失败必须直出原因，不得显示空摘要 |
| `plugin-ingest-field-<key>` | 本次入库的一个可确认字段（片名/集范围等） | 流程容器 · 字段 | 值来自插件声明的 `flow.fields[].from`，用户可覆盖；字段名不写死在宿主 |
| `plugin-ingest-cancel` | 放弃本次入库 | 流程容器 · 动作 | 只关闭容器、不提交任何 POST；与 `plugin-ingest-done` 区分（后者在提交后） |
| `plugin-ingest-submit` | 本批内容的入库确认 | 流程容器 · 动作 | 只在容器内确认后 POST `flow.submitPath`，不允许卡片点击直接提交 |
| `plugin-ingest-result` | 提交响应消息 | 流程容器 · 结果 | 来自响应 `message`；只是结果文案，任务真源以 `plugin-ingest-task-list` 为准 |
| `plugin-ingest-task-list` | 入库任务真源（排队/执行/完成） | 流程容器 · 任务态 | 有 `flow.tasksPath` 时按真源轮询；缺字段时用静态文案冒充完成即 FAIL |
| `plugin-ingest-done` | 本次流程的显式收尾 | 流程容器 · 动作 | 只有提交后出现；不等它就不算用户确认读完结果 |
| `plugins-registry-error` | 插件注册表**读取/解析失败**原因 | 设置 · 插件分区（BUG-856） | 与「已装插件为空」严格分开：注册表坏了必须直出 `parse plugin registry <path>: …`，不得呈现成「没有插件」（取不到 ≠ 没有） |
| `page-template-header` | 页面壳四件套容器（title/secondary/filter/primary） | 全站页面壳 · 顶部 | BUG-848：内置域由 `ContextBar` 提供、插件域由 `PageTemplate` 提供，同屏 `page-title` 只允许 1 个 |

## 存量补登记（BUG-857，一次性清零）

> 下列入口是基线快照（2026-10-23）之后陆续合入、但当时未登记的。此处按
> `check_ui_entries.py` 的未登记清单一次性补齐；补齐之后基线不再扩张，
> **新增入口必须在当次提交里登记**，否则门禁红。
> 标注「非入口」的是只读观测点 —— 门禁按 `data-testid` 取全集，
> 而「这个节点为什么该存在」与「这个动作该挂在哪」是同一个判断的两面。

### 转码页（domains/plugins/TranscodePanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `transcode-actions-row` | 整页动作（容器） | 转码页 · 首行 | 媒体详情 `series-actions-row` 同款：`h-7` icon+文字、竖线分组、`border-b`；页面动作只在这里出现（BUG-972） |
| `transcode-remediation` | ffmpeg 未就绪的处置块（容器） | 转码页 · 顶部阻断区 | 只在「未就绪且非检测中」渲染；就绪态不得存在（存在即噪音，DOM 不存在才是验牙锚点） |
| `transcode-open-settings` | ffmpeg 配置本体（在设置页） | 转码页 · 处置块 · 动作 | 跳转到设置页 ffmpeg 卡，不在本页复制第二份配置表单 |
| `transcode-recheck` | 工具探测结果（只读重测） | 转码页 · 处置块 · 动作 | 只重跑探测，不改配置、不入队；检测中禁用 |
| `transcode-remediation-reason` | 未就绪的真实原因（非入口） | 转码页 · 处置块 · 文本 | 优先直出 toolsError / readyReason，取不到才降级通用提示；不得泛化成「未知错误」 |
| `transcode-subbar` | 任务状态分段（一组 Tab） | 转码页 · 次栏 | 媒体详情 `series-view-tabs` 同款：`h-8`、下划线选中、`role=tablist`；只切筛选，不触发任何动作 |
| `transcode-concurrency` | 并发档位（读数） | 转码页 · 次栏 · 右端 | auto=探测推测、覆写=全局限量，带 data-mode 供断言；改档在设置页，本节点不承载点击 |
| `transcode-refresh` | 任务清单（手动重取一次） | 转码页 · 次栏 · 右端 | 页面级唯一手动刷新入口（BUG-505 口径）：触发同一条 poll lane，不新建定时器、不改任何配置 |
| `transcode-job-error-report-*` | 该任务的错误报告（复制入口，非阅读位） | 任务行 · 行尾图标 | 点一下把原始报告写进剪贴板，零文字；行内不陈述错误内容（BUG-975） |
| `ingest-group-error-report` | 该批次入库的错误报告（复制入口） | 入库行 · 行尾图标 | 仅 `failed`/`interrupted` 态出现；行内不陈述错误内容，要读原因走明细 Sheet（BUG-975） |
| `download-item-error-report` | 该下载的错误报告（复制入口） | 引擎行 · 行尾图标 | 同上：仅 `error`/`interrupted` 态出现，历史残留 error 不给入口（BUG-975） |
| `transcode-clear-finished` | 已完成/失败的任务记录（一批） | 转码页 · 动作行 · 动作 | 只清列表记录，不删任何产物字节；无已完成任务时不渲染 |
| `transcode-pick-source` | 待转码的源（一批） | 转码页 · 动作行 · 主操作 | 打开源选择弹窗；ffmpeg 未就绪时禁用（阻断入队而不是入队后失败） |
| `transcode-error` | 本次动作的失败原因（非入口） | 转码页 · 任务栏内 | 只报动作级错误（入队/清理）；任务自身失败在行内，两者不得混用同一节点 |
| `transcode-queue` | 转码任务队列（容器/清单） | 转码页 · 主栏 · 清单 | 空队列渲染 transcode-queue-empty，不伪造行 |
| `transcode-queue-empty` | 空队列（非入口） | 转码页 · 清单 · 空态 | 只说明还没有任务，不放「立刻开始」类动作（动作统一在栏头） |
| `transcode-presets` | 转码预设（一组单选） | 设置项弹窗 · 首行 | 点选即换参数模板，不立即入队；只有 custom 才展开高级项。**页面内不存在**（BUG-972：配置收进单个设置项） |
| `transcode-settings-open` | 全部转换配置（单个入口） | 转码页 · 动作行 · 末位 | 打开设置弹窗；页面不再常驻任何参数控件 —— 弹窗内才有 preset/编码器/命令预览 |
| `transcode-settings-dialog` | 设置弹窗（遮罩根） | 全局 · 模态 | `DialogShell` 统一外壳；关闭三条路（✕ / Esc / 显式按钮） |
| `transcode-settings-close` | 关闭设置（动作） | 设置弹窗 · 底部 | 只关闭，不提交、不入队（参数即时生效语义见 settingsHint） |
| `transcode-filter-*` | 任务清单的筛选器（三档：all / active / finished） | 转码页 · 次栏 · Tab | 只改变列表视图；计数来自同一份 jobs 快照（`counts`），不另发请求 |
| `transcode-command` | 当前参数展开出的 ffmpeg 命令（非入口） | 设置项弹窗 · 只读 | 同一组值的展开，不是第二份参数源；出现与预设不一致的命令即缺陷 |
| `transcode-ffmpeg-version` | ffmpeg 版本（读数） | 设置项弹窗 · 灰字 | 仅就绪时渲染；版本真源在设置页 ffmpeg 卡，这里不承载配置 |
| `transcode-ffmpeg-path` | ffmpeg 落盘路径（读数） | 设置项弹窗 · 灰字 | 仅就绪时渲染，完整路径进 title；不提供任何修改入口 |
| `transcode-source-search` | 源候选的过滤条件（浏览） | 源选择弹窗 · 筛选条 | 只过滤候选集合，不改选择集 |
| `transcode-source-select-all` | 当前过滤结果（一批） | 源选择弹窗 · 筛选条 · 动作 | 只选可见项，不选被过滤掉的；无可选项时禁用 |
| `transcode-source-confirm` | 选中的源（提交入队） | 源选择弹窗 · 底部 · 主动作 | 入队动作的唯一出口；未选中或正在入队时禁用 |

### 剧集详情（components/media/SeriesDetail.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `series-detail-layout` | 详情两栏布局（容器） | 剧集详情 · 主区 | minmax(0,1fr) 必留，缺则宽屏下右栏撑破容器 |
| `series-fav-toggle` | 这部剧的收藏标记 | 详情 · 标题行右端 | 标记而非内容字节：data-fav 同步，点击不改任何文件与播放状态 |
| `series-cover-frame` | 剧集主图（展示） | 详情 · 封面框 | 只展示；加载失败必须由 series-cover-fallback 直出原因，不得静默留白 |
| `series-cover-fallback` | 主图缺失/加载失败的原因（非入口） | 详情 · 封面框 · 空态 | data-reason 区分「没有」与「取不到」，两者不得同文案 |
| `series-pack-collection` | 整部剧的成员（一批字节） | 详情 · 工具栏 · 动作 | 打包集合固定为整部，不受行选中影响；只生成 .ohc，不动原文件 |
| `series-organize-open` | 整部剧的落盘结构 | 详情 · 工具栏 · 动作 | 只打开整理向导（先预览后应用），按钮本身不落盘 |
| `series-move-selected` | 选中的集（位置槽） | 详情 · 选集器 · 批量动作 | 只改 media_episode 位置，不改标题与文件；未选时不渲染 |
| `series-pack-selected` | 选中的集（一批字节） | 详情 · 选集器 · 批量动作 | 打包集合 = 选中集；与「打包整部」共用弹窗但集合不同 |
| `series-transcode-notice` | 入队回执（非入口） | 详情 · 右下浮层 | 仅成功时的瞬时回执；失败走 onError，不得复用本节点 |
| `episode-row-transcode` | 这一集的源字节 | 选集行 · 行内动作 | 直接入转码队列，不改变集选中态；动作属于行而非页面 |
| `episode-extra-bucket` | 附带内容（PV/花絮）分组（容器） | 选集器 · 分桶 | 桶内成员不占正片集号；空桶不渲染 |
| `episode-extra-row` | 单个附带内容条目 | 选集器 · 附带桶 · 行 | 带 data-content-type 与 data-episode-id；点开该条内容，不参与正片集号计算 |
| `episode-poster-clear` | 这一集的挂图 | 选集行 · 封面角标 | 只清挂图引用，不删原图文件；无挂图时不渲染 |
| `episode-source-move` | 这个源的槽位归属 | 源列表 · 行内 | 只改 media_episode 位置，不复制字节 |
| `episode-image-series-filter` | 挂图候选集合（浏览） | 挂图选择弹窗 · 筛选 | 只按系列/归属过滤候选，不改已选 |
| `episode-source-browse-picker` | 这一集的备用源集合（弹窗） | 弹出确认层 | 只决定「播哪个源」，不改写 detail / sources |
| `episode-source-browse-option` | 单个备用源 | 选择弹窗 · 行 | 带 data-item-id；选中即播该源，不写库 |
| `series-normalize-renumber` | 集号重排计划（预览，非入口） | 整理预览 · 分节 | 带 data-count；只陈述将重排多少集，实际重排由 apply 执行 |
| `series-normalize-renumber-row` | 单集的槽位变更（非入口） | 整理预览 · 行 | 只展示 from→to，不就地编辑 |
| `series-move-dialog` | 选中的集（跨剧移动，弹窗） | 弹出确认层 | 点遮罩可关（移动中除外）；提交前不改任何槽位 |
| `series-move-hint` | 移动规则说明（非入口） | 移动弹窗 | 只陈述规则（源剧留墓碑、自动路径不回编），不承载动作 |
| `series-move-target-series` | 目标剧（单选） | 移动弹窗 · 选择 | 列表排除当前剧自身；移动中禁用 |
| `series-move-target-season` | 目标季号 | 移动弹窗 · 输入 | 最小 1，非法输入回落到 1；与集号共同决定落点 |
| `series-move-target-episode` | 目标起始集号 | 移动弹窗 · 输入 | 最小 1；落点越界由后端拒绝，前端不得静默钳制后照常提交 |
| `series-move-count` | 本次移动条数（读数） | 移动弹窗 · 底部 | 必须与选中集数一致；为 0 时确认按钮禁用 |
| `series-move-confirm` | 选中集的位置（提交） | 移动弹窗 · 主动作 | 移动的唯一出口；移动中或空选中禁用 |

### 剧集整理向导（components/media/SeriesOrganizeWizard.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `series-organize-wizard` | 整部剧的落盘结构（向导容器） | 弹窗 | 先预览后应用，两步不可合并；关窗不改任何文件 |
| `series-organize-video-template` | 视频落盘命名模板 | 向导 · 模板 | 只改命名不改内容；{ext} 前必须带点（BUG-854） |
| `series-organize-image-template` | 图片落盘命名模板 | 向导 · 模板 | 同上，图片扩展名同样带点；缺分隔点即用户可见的坏文件名 |
| `series-organize-metafile` | 元数据文件名 | 向导 · 模板 | 只决定根 metadata 文件名，不改元数据内容 |
| `series-organize-target` | 整理目标目录 | 向导 · 落点 | 目标必须是下载根下子目录；越界由后端 403 拒绝，前端不得静默改写路径 |
| `series-organize-summary` | 本次预览的动作汇总（非入口） | 向导 · 汇总 | link/copy/write/skip/missing/blocked 六态计数只能来自预览结果，不得本地估算 |
| `series-organize-written` | 已落盘文件数（读数） | 向导 · 汇总 | 只在 apply 返回后出现，数字取自后端 summary.written |
| `series-organize-preview` | 整部剧（生成计划） | 向导 · 底部 · 次动作 | 只产计划不落盘；不可预览时禁用 |
| `series-organize-apply` | 预览确认过的文件（落盘） | 向导 · 底部 · 主动作 | 无预览或可动作数为 0 时禁用；重复执行必须幂等（skip 而非重写） |

### 区间编辑（components/media/SkipSegmentEditor.tsx / EpisodeEditPanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `skip-segment-editor` | 这一集的播放区间（容器） | 选集编辑 · 区间区 | 零行是显式状态（整集不播），默认态恒为一行「0 → 片尾」 |
| `episode-skip-track` | 区间时间轴（拖拽） | 区间编辑 · 时间轴 | 点空白把最近手柄移过去；带 data-duration，时长未知则不渲染（改走 episode-skip-no-duration） |
| `episode-skip-track-duration` | 总时长读数（非入口） | 时间轴 · 刻度 | 与 data-duration 同源，格式化只做展示 |
| `episode-skip-no-duration` | 时长未知的说明（非入口） | 时间轴 · 空态 | 无时长时替代时间轴出现，并说明可直接输入秒数或 mm:ss |
| `episode-play-empty-warning` | 零区间（整集不播）警示（非入口） | 区间编辑 · 警示 | 只在零行时出现；把它当默认态即缺陷 |
| `episode-skip-sources` | 这一集区间的数据来源（多源时） | 编辑面板 · 区间区 | 只在多源时出现；切换只换区间数据源，不改字节 |
| `episode-skip-preview` | 当前区间行的语义预览（非入口） | 编辑面板 · 区间区 | 带 data-range-semantics=play；行非法时同一 testid 直出「格式有误不可预览」，不得静默不渲染 |

### 合集与对比（CollectionPackDialog / CollectionPlayer / SourceCompareDialog）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `collection-pack-dialog` | 一批内容（打包为 .ohc，弹窗容器） | 弹出确认层 | 点遮罩关闭（提交中除外）；提交前不生成任何文件 |
| `collection-pack-title` | 合集标题 | 打包弹窗 · 输入 | 只决定合集元数据标题，不改成员文件名 |
| `collection-pack-segment-time` | 切片时长 | 打包弹窗 · 参数 | 仅切片模式出现；非法输入回落到默认段长 |
| `collection-pack-compress` | 是否先压缩 | 打包弹窗 · 参数 | 不勾=纯切片零转码；勾选才进入转码队列 |
| `collection-pack-cancel` | 本次打包（放弃） | 打包弹窗 · 次动作 | 只关弹窗；提交中禁用 |
| `collection-pack-confirm` | 选中的成员（生成合集） | 打包弹窗 · 主动作 | 成员数为 0 或提交中禁用；文案必须带真实条数 |
| `collection-player-close` | 合集播放视图（关闭） | 合集播放器 · 头部 | 只关视图，不删合集文件 |
| `collection-player-loop` | 合集段序列是否循环 | 合集播放器 · 头部 | BUG-996：`aria-pressed` 恒等于 `loopMode`；单段（`count===1`）交原生 `<video loop>`、不触发 `ended`；多段仅在**末尾** `onEnded` 时 `setSeg(0)`（重挂载 + `autoPlay` 从头播）。关循环时段间推进与改动前逐字一致 |
| `collection-player-error` | 索引错误原因（非入口） | 播放器 · 错误态 | 与 loading/empty 三态互斥；错误必须直出原因 |
| `collection-player-loading` | 索引导入中（非入口） | 播放器 · 加载态 | 只在 meta 未到时出现，不得与空态混用 |
| `collection-player-empty` | 零段合集（非入口） | 播放器 · 空态 | 与「加载中」「错误」严格区分 |
| `collection-player-video` | 当前段字节 | 播放器 · 播放面 | 播完自动进下一段；切段只改 src，不改索引文件 |
| `collection-player-segments` | 合集段列表（浏览） | 播放器 · 段选择 | 点段只切播放位置，不改合集本身 |
| `source-compare-dialog` | 同一集的两个源（取舍，弹窗） | 弹出确认层 | 点遮罩=取消，不默认代选任何一方 |
| `source-compare-keep-both` | 两个源（都留） | 对比弹窗 · 动作 | 保留双方，仅改主源标记 |
| `source-compare-use-main` | 候选源（升为主源） | 对比弹窗 · 主动作 | 只改主源指针，不复制也不删除字节 |

### Telegram（components/TgPanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `tg-tag-filter-bar` | 当前标签筛选态（非入口） | TG 面板 · 内容区顶 | 带 data-active-tag；只在有活动标签时渲染 |
| `tg-tag-filter-clear` | 标签筛选（清除） | 筛选项 · 动作 | 只清筛选条件，不改缓存与收藏 |
| `caption-tag` | 该条消息里的标签（跳到同标签筛选） | 内容气泡 · 行内 | 只接受 # 标识的标签（BUG-099 裁定）；点击改筛选不改消息 |

### 设置（components/SettingsPanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `plugins-engine` | 引擎/插件体系状态卡（容器） | 设置 · 插件分区 | 插件状态与动作的唯一家；「关于」不再并列同一功能（BUG-688） |
| `plugins-engine-note` | 引擎与统一下载的关系说明（非入口） | 插件分区 · 引擎卡 | 只陈述关系，不承载动作 |
| `plugins-engine-restart` | 引擎进程（重启） | 插件分区 · 引擎卡 · 动作 | 唯一重启入口，走 restartEngine；重启中禁用 |
| `plugins-engine-restart-error` | 重启失败原因（非入口） | 引擎卡 · 错误 | 失败必须直出原文，不得只说「重启失败」 |
| `local-plugin-import` | 本地 .ohplug 插件包（安装） | 插件分区 · 第三方卡（容器） | 装完刷新注册表；service 插件装完即启用拉起（M6，「默认 disabled」旧约定已作废） |
| `import-local-plugin` | 本地插件包（选择并安装） | 第三方卡 · 主动作 | 走 Tauri 原生文件对话框；导入中禁用 |
| `toggle-local-plugin-<id>` | 注册表插件启用/停用开关 | 第三方卡 · 动作 | M6/F7：仅 service 型渲染（F10：library/binary 无进程，点了必 422）；装后启动失败重试 + 用户主动停用 |
| `plugin-capability-badge-<id>` | 能力组件状态标记（非入口） | 第三方卡 · 状态 | M8/F10：library/binary 型不显示启停按钮，改标「能力组件·随包生效」，不提供会 422 的假动作 |
| `plugin-page-tabs` | 插件页多页面页签（容器） | 插件页 · 导航 | M8/F9：后端 pages≥2 时渲染；配置页保存后自动切回浏览页 |
| `plugin-page-tab-<id>` | 插件页单页页签 | 插件页 · 导航 | main=浏览 / config=配置；按后端声明的 pages 渲染，零逐插件硬编码 |
| `open-local-plugin-<id>` | 打开已装插件的浏览页 | 第三方卡 · 动作 | 仅 `enabled && (ui||hasService)` 的插件渲染；跳 `plugin:<id>`，装上即可用（2026-11-19） |
| `plugin-catalog` | 可安装插件目录（容器） | 第三方卡 · 目录区 | hub 管理列表指向官方 Release 直链，与「本地导入」并列 |
| `catalog-install-<id>` | 从目录点击安装一个插件 | 目录区 · 主动作 | URL 白名单 + 下载在 daemon（install-from-url）；已装则禁用 |
| `plugin-catalog-empty` | 目录为空（读数） | 目录区 · 空态 | 与「取不到」分开：取不到走 `plugin-catalog-error` |
| `plugin-catalog-error` | 目录读取失败原因（非入口） | 目录区 · 错误 | 直出原文，不呈现成「无可安装插件」 |
| `proxy-plugin-channels` | 插件代理通道区（容器） | 设置 · 网络与代理 | M10/M11：按注册表 `proxy_support!=none` 动态生成；全局/独立两种模式都显示，装了声明代理的插件就能看到它 |
| `proxy-plugin-<id>` | 单个插件代理通道卡 | 插件代理区 · 卡片 | 全局模式只读展示派生值，独立模式复用三档选择器；前端不认识具体插件 id |
| `proxy-plugin-<id>-effective-value` | 插件代理实际注入值（读数） | 插件代理区/有效值区 | daemon 回读 `ORIG_PLUGIN_PROXY` 同口径值；null 显示「无」，不让「配了」冒充「生效了」 |
| `proxy-plugin-apply-result` | 插件代理生效结论（读数） | 有效值区 · 结果 | 只认 `plugins.applied`；重启失败直出原因，不把「保存成功」说成「已生效」 |
| `ffmpeg-hwaccel-hint` | 硬件加速作用域说明（非入口） | 设置 · ffmpeg 卡 | 只陈述作用域与回退，不改配置（BUG-757 作用域必须显式） |
| `ytdlp-probe-status` | ytdlp 探测结果（读数） | 设置 · 工具卡 | 无版本时以 warning 呈现「未就绪」，不得显示成就绪 |

### 媒体库（components/MediaLibraryPanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `media-backend-retry-banner` | 媒体后端连接（重试） | 媒体库 · 连接失败横幅 · 动作 | 只重探连接，不改任何数据；重试中禁用 |
| `media-backend-retry-placeholder` | 媒体后端连接（重试，占位内） | 媒体库 · 列表占位 · 动作 | 与横幅同一动作；占位不得假装「没有内容」（取不到 ≠ 没有） |
| `nav-child-lib-favorites` | 剧集墙的收藏视图（只看收藏） | 侧栏 · 媒体库下子项（BUG-905） | 只切导航落点 `lib-favorites`（过滤由面板按落点驱动），不改收藏标记；父子排他——点亮时父行「媒体库」熄灭 |

### 播放器（components/media/VideoPlayer.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `debug-active-jobs` | 转码活动观测（非入口） | 播放器 · 调试面板 | 唯一观测面：陈述正在转哪个、几路、烤制还是实时（BUG-820） |
| `player-open-original` | 原始文件（外部打开） | 播放器 · 降级/错误态 · 动作 | 三处降级态复用同一 testid（唯一）；只调外部打开，不在应用内改源 |
| `player-decode-error-halted` | 解码失败的阻断原因（非入口） | 播放器 · 覆盖层 | 带 `data-reason=codec\|both`；出现即播放已停，不得继续伪装播放中。**BUG-951：在线流零帧预算耗尽（`budget-exhausted`）不停载**，改由 `player-decode-error-hint` 给中性提示；文案不得点名 HEVC/H.265 或要求打开从未落盘的原文件；`specs/feature-playback.md §6 / §7` |
| `player-decode-error-hint` | 解码异常提示（非入口） | 播放器 · 底栏上方 | 只在未 fatal 且未 halted 时出现，与 halted 覆盖层互斥；`data-reason` 可为 `codec` / `both` / `online-stalled`（BUG-951：在线流首帧等待属**非阻断**提示，不暂停、不卸载 src、不弹 halted 遮罩） |
| `player-btn-stats` | 调试面板开关（浏览） | 播放器 · 控制条 | 与 D 键等效，aria-pressed 同步；只切可见性 |

### 壳层原语与导航（shell / components/ui）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `item-edit-watermark` | 该条内容的类型标记（含/不含水印） | ItemEditDialog · 元数据 | 只改元数据标记，不处理画面 |
| `dialog-close` | 当前模态弹窗（关闭） | 弹窗原语 · 标题行 | 所有模态必现的唯一关闭按钮（BUG-560）；只关窗，不代替业务提交/回滚 |
| `page-filter` | 页面级浏览条件（插槽） | 页面壳 · 标题行 | 只放过滤控件，不放页面主操作（主操作走 primaryAction） |
| `nav-transcode` | 当前视图（切到格式转换） | 侧栏 · 一级导航 | 只切视图，不触发转码；与 plugin 前缀的插件入口分组不混 |
| `engine-status-contract` | 引擎端点契约一致性（读数） | 引擎状态弹层 | data-ok=unknown 按「不可判定」降级且不阻断启动；不得并列两个编译期 hash 让用户猜（BUG-802） |
| `engine-status-contract-missing` | 缺失的端点名（非入口） | 契约块 · 错误行 | 缺哪个直出哪个；ok 时该节点不存在 |
| `engine-status-identity` | 三类标识（壳 exe / 引擎 exe / UI 源码） | 状态弹层 · 标识区 | 三类分开陈述；dev 栈 UI 不得标成「界面构建」 |
| `plugin-status-pill` | 单个插件服务的状态（读数） | 侧栏/标题栏 · 徽标 | 只读呈现运行态与 lastError，不承载重启（重启在 restart-plugin-action） |
| `restart-plugin-action` | 该插件服务进程（重启） | 徽标 · 行内动作 | 只重启该插件；busy 时禁用 |
| `ingest-popover-empty` | 插件状态不可得（非入口） | 入库弹层 · 空态 | 「暂无插件状态」不等于「没有插件」；加载中另有文案，二者不混 |


## 增量登记（BUG-862 起）

> 存量补登记之后的**新**入口按批追加在此，每批一节。基线（`ui-entry-baseline.txt`）
> 不扩张 —— 新入口的唯一合法归宿就是本表，缺一行门禁即红。

### 导入本地目录（components/media/ImportDialog.tsx，BUG-862）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `import-dialog` | 导入本地目录弹窗（容器） | 媒体库 · 导入弹窗 | 只做「扫描目录 → 勾选 → 登记入库」；内容类型等剧集维度不在此处（BUG-862），出现即越权 |
| `import-dir` | 待扫描的磁盘目录（输入） | 导入弹窗 · 首行 | 只填路径，不触发扫描；不预填开发期残留路径（BUG-143） |
| `import-scan` | 该目录的文件清单（读取） | 导入弹窗 · 首行 · 动作 | 只读扫描、不入库；扫描中禁用，空路径禁用 |
| `import-confirm` | 勾选的这批文件（登记入库） | 导入弹窗 · 底栏 · 主操作 | 只写库不搬字节；类型固定 main，改类型走条目编辑；零勾选时禁用 |

### 存量补登记（2026-11-11：合并格式失效 + 历史漏登，32 行）

> 起因：`python scripts/check_ui_entries.py` 在 HEAD 已红 39 项。其中 7 项是上节三组
> **合并格式登记行**静默失效（已拆成单行），另 32 项从未登记。这里按「受体 / 层 / 可反驳判据」
> 补齐，不以 `--update-baseline` 把新入口塞进历史豁免名单（那会让门禁失去意义）。

#### 播放器错误态（components/media/VideoPlayer.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `player-open-original-fatal` | 当前播放条目的原始字节文件 | 播放页 · 致命解码错误遮罩 · 动作 | 只在 fatal 分支出现；点击只打开原文件，不重试播放、不改播放源（BUG-716 软/硬解回落已穷尽） |
| `player-open-original-halted` | 同上 | 播放页 · 停滞遮罩 · 动作 | 只在 halted 分支出现；同一时刻至多一个「打开原文件」按钮，两个态不得同屏 |

#### 移动对话框落位预览（components/media/SeriesDetail.tsx，BUG-771 切片 D）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `series-move-preview` | 提交前的落位预览（容器，非入口） | 剧集详情 · 移动对话框 · 确认前 | 只读目标剧分集表；不写库、不触发移动 |
| `series-move-preview-title` | 预览标题（非入口） | 移动对话框 · 预览头 | 固定「落位预览（提交前）」文案，不含集号 |
| `series-move-preview-slot` | 目标槽位（剧 / 季 / 集） | 移动对话框 · 预览头 | 集号原样取 `moveTargetEpisodeNo`；出现 `+1` / `+i` 累加即 FAIL |
| `series-move-preview-landing` | 目标槽位占用结论 | 移动对话框 · 预览主体 | 本剧直用 `detail.episodes`、跨剧 `getSeries(moveTargetSeriesId)`；按 `episodeNo..episodeNoEnd` 判占用，只比等号漏合集即 FAIL |
| `series-move-preview-unknown` | 目标剧分集未读到的未知态 | 移动对话框 · 预览主体 | 与 `landing` 互斥；未读到绝不画成「槽位为空」 |
| `series-move-preview-rule` | 不累加 / 不后移的规则说明（非入口） | 移动对话框 · 预览底 | 明写不累加集号、不后移原有集；文案消失即 FAIL |

#### TG 频道 / 缓存入库弹窗（components/TgPanel.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `tg-channel-pinned-badge` | 频道置顶标记（读数，非入口） | TG 面板 · 频道行 · 徽标 | 只在置顶频道渲染；不承担置顶/取消置顶动作 |
| `tg-filter-cache-header` | 缓存入库弹窗固定头（容器） | 弹窗 · 三段式头 | `shrink-0` 不滚动；不含可变高度列表（BUG-900） |
| `tg-filter-cache-body` | 弹窗唯一滚动区 | 弹窗 · 三段式中段 | `min-h-0 flex-1 overflow-y-auto`；内容再长也不裁切底栏 |
| `tg-filter-cache-footer` | 弹窗固定底栏（提交动作所在） | 弹窗 · 三段式底 | 恒定可达，不随 body 滚动消失 |
| `tg-filter-cache-rule-edit` | 该条收集规则关键词（进入编辑） | 缓存入库弹窗 · 规则区 · 展示态 | 只切编辑态，不新建第二条规则；编辑态时自身不渲染 |
| `tg-filter-cache-rule-keyword-display` | 当前规则关键词读数（非入口） | 缓存入库弹窗 · 规则区 | 有值 / 空两态三元互斥，同时只渲染一处；空 = 不建规则 |
| `tg-filter-cache-rule-done` | 关键词编辑完成 | 缓存入库弹窗 · 规则区 · 编辑态 | 只收起编辑态、保留 draft，不直接入库 |
| `tg-filter-cache-rule-clear` | 清空规则关键词 | 缓存入库弹窗 · 规则区 · 编辑态 | 清空 draft 并退出编辑态 = 不建规则；不删除已入库内容 |
| `tg-link-ingest` | 链接卡片指向的内容（直接入库） | 浏览面 · 链接气泡 · 行内动作 | 复用 `FilterCacheDialog` 走缓存入库、零播放（BUG-769 处置 2）；被引用内容是组/相册时只入当前预览这一条，文案如实告知 |

#### 已完成收集规则历史弹层（components/TgPanel.tsx · shell/ContextBar.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `tg-history-menu` | 已完成规则历史弹层（开关） | 顶栏 ContextBar · 徽标 | 只展开/收起历史，不新建规则、不重新监听；`aria-expanded` 与实际开合一致 |
| `tg-history-count` | 已完成规则条数（读数） | 顶栏 ContextBar · 徽标 | 数字与历史列表行数一致；无已完成规则时不渲染徽标 |
| `tg-history-overlay` | 历史弹层遮罩 | 浏览面 · 遮罩 | 点击外部关闭；遮罩本身不承载确认/删除动作 |
| `tg-history-close` | 关闭历史弹层 | 历史弹层 · 头部 | 只关闭，不改任何规则状态 |
| `tg-history-empty` | 无已完成规则的空态 | 历史弹层 · 内容区 | 与 `tg-history-row` 列表互斥，不与空态文案并列渲染行 |
| `tg-history-row` | 一条收起的收集规则（可点开看命中） | 历史弹层 · 列表行 | 带 `data-filter-id`；BUG-1257/M9：整行 `role=button` 可点开进入该规则命中工作台（Enter/Space 同效），「收起是状态不是清除」；行内「重新监听」独立动作 `stopPropagation` |
| `tg-history-relisten` | 该条规则重新启用监听 | 历史弹层 · 列表行 · 动作 | 只作用于本行的 `data-filter-id`，不批量重启全部规则 |

#### 虚拟合集播放（domains/plugins/TranscodePanel.tsx · components/media/VirtualOhcPlayer.tsx）

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `transcode-source-virtual-play` | 勾选的这批源（生成虚拟 .ohc 并播放） | 转码面板 · 源列表 · 底部动作 | 零勾选 / 启动中禁用；走 `createOhc` + `VirtualOhcPlayer`，不触发服务端重编码 |
| `virtual-ohc-player-close` | 关闭虚拟合集播放层 | 播放层 · 头部 | 只关闭，不改 `.ohc` 索引文件 |
| `virtual-ohc-player-loop` | 虚拟合集集序列是否循环 | 播放层 · 头部 | BUG-996：`aria-pressed` 恒等于 `loopMode`；单集交原生 `loop`、多集仅末尾 `onEnded` 回 `seg=0`；`onError` 跳集兜底（spec §4.6）不变且**末尾解码失败不回绕** —— 否则失败集会被无限重播 |
| `virtual-ohc-player-error` | 索引读取 / 播放错误（非入口） | 播放层 · 错误区 | 与 loading / empty / video 互斥 |
| `virtual-ohc-player-loading` | 读取 `.ohc` 索引中（非入口） | 播放层 · 内容区 | `meta` 未到时显示，不与 `<video>` 同屏 |
| `virtual-ohc-player-empty` | 合集无可播放集（非入口） | 播放层 · 内容区 | `count === 0` 时显示，不渲染 `<video>` |
| `virtual-ohc-player-video` | 当前一集的原生 `<video>` | 播放层 · 主体 | `src` 为按集 Range 直投地址；切源禁 `v.src=` 直改（BUG-715），一律 `setActiveSrc`；`ended` 才连播下一集 |
| `virtual-ohc-player-segments` | 合集分集按钮组 | 播放层 · 底部 | 一段一按钮、与 `meta.items` 等长；解码失败项标红 |
| `virtual-ohc-player-failed-note` | 解码失败计数（非入口） | 播放层 · 底部 | 只在 `failed.size > 0` 出现；数字与标红项数一致 |

## 已下线入口（存档；不参与 P8/P9 门禁）

> 2026-11-11 清理 `check_ui_entries.py` 的 stale warn 时逐条核对：以下 5 个登记项在
> `tauri-shell/src/**/*.tsx|jsx` **零命中**（只留在 BUG 档或验收脚本的历史文字里），
> 说明对应 UI 已下线或从未落地。按门禁「入口被删就从登记表移除」的要求从上方表格摘除；
> **判据原文保留在此存档**——它们是当时的设计约束，不是可以丢弃的历史垃圾。
> 本节用列表而非表格，`load_registry()` 不会解析，因此不再触发 stale warn。
> 若其中任一入口重新启用，必须重新登记回上方表格并补齐「受体 / 层 / 判据」。

- `ingest-popover-row`（底栏 · 浮层内）：一档里的某个入库对象（非入口）。只陈述内容名 + 条目进度（+ 重复入库次数 `×N`）；不得印 TG 内部坐标（`#messageId`）、不得带行内动作。见 BUG-701。
- `ingest-cancelled-note`（底栏 · 浮层内底部）：已取消的项数（非入口）。只报数；`cancelled` 不占三档（用户主动结束，不冒充待办）。见 BUG-701。
- `ingest-bucket-*`（底栏 · 浮层内）：在传 / 待处理 / 已完成三档的计数（非入口）。`data-count` 取自 `IngestOverview` 同名字段；三档互斥，`cancelled` 归脚注 ⇒ 并集 = 全部对象 − 已取消。**这是前缀登记**：若该前缀的模板串重新出现，须重新登记。见 BUG-701。
- `playback-window-refusal`（剧集详情 · 播放区顶）：预烤被拒的原因（非入口）。预算闸 / 工具缺失时必须直出原因，绝不伪装成「正在生成缓存」。见 BUG-844；预烤下线后播放窗口内每条均为 `retired`、拒绝态已不存在，故该横幅不再渲染。
- `episode-source-extract`（源列表 · 行内）：把这个备用源独立成集。为新集建条目并复用同一字节，不得二次下载。见 BUG-738；当前 `SeriesDetail.tsx` 无此按钮，仅 `tauri-shell/verify/verify_zero_named_features.cjs` 与 BUG 档留有断言文字。
- `series-fav-filter`（媒体库 · 剧集墙顶部）：剧集列表的浏览条件（只看收藏）。只过滤浏览，不改收藏标记；data-active 与之同步。见 BUG-613；**2026-11-11 BUG-905 用户裁定「收藏是TAB」后下线**——入口改为侧栏「媒体库」下常驻子项 `nav-child-lib-favorites`（落点 `lib-favorites`），过滤态由面板 mode effect 驱动，内容区不再有第二颗收藏开关。验收脚本已随迁（`accept_p0_queue_fav_word.cjs` 改驱动侧栏 TAB）。

## 存量补登记（2026-11-11：间接 `testId` / `testid` 字面量入口，40 项）

> `check_ui_entries.py` 原扫描器只认 `data-testid="..."`，漏掉了以组件 prop
> （`testId="x"`）或配置对象（`testid: 'x'`）传入、由公共组件渲染成 `data-testid` 的入口。
> 本轮给扫描器加 `INDIRECT_RE` 后，这些入口纳入 P8/P9 强制登记，并顺带消除了
> `media-dedupe`（`ContextBarSeriesActions.tsx:58`）与 `series-move-target-series`
> （`SeriesDetail.tsx:4743`）两条「明明存在却被报 stale」的误报。以下逐条写出受体 / 层 / 判据。

| testid | 受体 | 层 | 判据 |
|---|---|---|---|
| `collection-pack-preset` | 合集打包的切片预设 | 合集打包弹窗 · 预设选择 | 只改打包参数、不启动任务；选项与 `SLICE_PRESETS` 对齐 |
| `dl-batch-bar` | 选中的这批下载任务 | 下载页 · 右栏底部动作条 | BUG-1367：仅 `selected.size > 0` 出现；相对 `PageTemplate` 根（`relative`）`absolute bottom-4` 居中，不跨侧栏、不压状态栏；**只放真实动作按钮**，无计数/选择控件 |
| `dl-batch-cancel` | 对选中集执行「取消」动作 | 下载页 · 右栏底部动作条 | BUG-976：数字 = 实际可取消条数，与 `disabled` 同源（N=0 不可点）；可取消集 = 后端 `actions` 含 `cancel`（活跃 + `failed`/`interrupted`），终态不可取消。BUG-1367 后浮条只保留此动作与 `dl-batch-retry` |
| `dl-group-list` | 下载任务组列表（虚拟滚动容器） | 下载页 · 主区 | `VirtualList` 渲染；滚动不得重建整页，容器自身不带写动作 |
| `dl-page` | 下载域整页（容器） | 下载页 · 根 | `PageTemplate` 实例；承载选择/批量/列表，自身无写动作 |
| `download-item` | 单个下载任务行 | 下载页 · 任务行 | `TaskRow` 承载状态/选择/动作；整行可点（BUG-327） |
| `download-retry` | 停住的任务（错误/已取消/已中断） | 下载页 · 任务行 · 动作 | 重试 = **整任务重跑**（BUG-322），title 必须明说，不冒充单条续传 |
| `ffmpeg-hwaccel` | ffmpeg 硬解能力选项 | 设置页 · 工具诊断 | 值取自 `tgTools.ffmpeg.probe.hwaccels` 实测，不硬编码；探测到 ≠ 能用（BUG-714） |
| `file-list-scroll` | 文件域列表（虚拟滚动容器） | 文件域 · 主区 | 只承载滚动、不承载写动作；`scrollbar-gutter:stable` 防宽度抖动 |
| `file-sort-date` | 文件列表按时间排序 | 文件域 · 表头 | recent ↔ oldest 切换；箭头方向与当前序一致 |
| `file-sort-size` | 文件列表按体积排序 | 文件域 · 表头 | 单击切到 size；与 title/date 三态互斥 |
| `file-sort-title` | 文件列表按标题排序 | 文件域 · 表头 | 单击切到 title；与 size/date 三态互斥 |
| `items-files-delete` | 选中的受管成品文件本体 | 文件域 · 选择条 · 动作 | 仅删除文件本体（danger 变体）；计数 = 选中 ∩ 当前可见行；确认走 DialogShell，不挂媒体库动作 |
| `item-detail-fact-icon` | 该受管成品的类型 | 文件域 · 详情弹窗 · 封面 | 按六类 kind 渲染 lucide 图标（非 emoji），与列表行图标同源 |
| `item-detail-open-reason` | 打开按钮的禁用原因 | 文件域 · 详情弹窗 · footer | 仅 0 字节成品出现，直出「无本地字节」原因，不静默禁用 |
| `item-detail-overlay` | 详情弹窗遮罩壳 | 文件域 · 详情弹窗 | DialogShell 遮罩：禁点外关闭、Esc 可关、单一 ✕ 关闭 |
| `media-confirm-overlay` | 删除确认遮罩壳 | 媒体库/文件域 · 确认弹窗 | DialogShell 遮罩：禁点外关闭、Esc 可关 |
| `media-confirm-dialog` | 删除确认面板 | 媒体库/文件域 · 确认弹窗 | D7 三段式；主按钮 destructive；批量删文件列出文件名 |
| `confirm-delete-file-list` | 批量将删文件清单 | 文件域 · 确认弹窗 · body | 仅批量（>1）时渲染，列出 basename 供核对 |
| `confirm-delete-file-item` | 单个将删文件 | 文件域 · 确认弹窗 · 清单行 | 只读行，title 为完整路径 |
| `image-picker-shell` | 图片选择 / 大图查看弹层外壳 | 弹层 · 遮罩与面板 | `panelTestId` 指定内部面板；`overlayClosable` 决定能否点外关闭，遵循 dialog 关闭门禁 |
| `ingest-group-golibrary` | 该入库组对应的库内内容 | 入库详情单 · 组行 · 动作 | 跨域出口 = 导航到媒体库；不在浮层里复制一份库视图 |
| `ingest-group-remove` | 该入库组 | 入库详情单 · 组行 · 动作 | 只作用于本组 `latest`，不批量清全部任务 |
| `ingest-group-row` | 单个入库任务组 | 下载页 · 入库列表行 | `TaskRow` 承载状态/选择/动作；整行可点 |
| `ingest-sheet-entry-checkbox` | 组内单条入库对象 | 入库详情单 · 条目行 · 复选框 | 活跃中 / 不可下载时禁用；复选框 ≥16px、整行可点（BUG-327） |
| `ingest-sheet-select-all-box` | 本单内全部可选条目 | 入库详情单 · 表头 · 全选框 | 无可选项或活跃中禁用；只全选「可选」集合，不把已禁用项算进来 |
| `item-edit-content-type` | 条目的内容类型 | 条目编辑弹窗 · 字段 | 选项来自 `CONTENT_TYPES`；只改类型，不改字节 |
| `item-edit-kind` | 条目的 kind（只读） | 条目编辑弹窗 · 字段 | 注册后不可变（BUG-190）；下拉只列当前值，`onChange` 为空实现 |
| `items-selection-bar` | 选中的这批媒体条目 | 媒体库 · 条目视图 · 批量条 | `countTestId` 同源计数；只承载批量动作，不新增重复入口 |
| `media-content-type-select` | 媒体库内容类型筛选 | 媒体库 · 工具栏 | 只改筛选、不写库；`NativeSelect` 统一样式，不另配尺寸/配色 |
| `media-empty-clear-filter` | 无结果时清空全部筛选 | 媒体库 · 剧集墙空态 | 只在 `filterActive` 且结果为空时渲染；它是「清空筛选」在**空态**这一场景的表达，工具条与剧集墙顶部不再有独立按钮（BUG-1028：一个语义一个入口，清除归标题栏输入框的 X） |
| `files-search-chips` | 标题栏输入框内的筛选标记（标签 / 内容类型 / 收藏） | 媒体库 · 标题栏搜索框 | 任一筛选生效即渲染（**含「只点了标签、没输搜索词」**）；最多内联 2 枚，其余以 `+N` 收起。筛选必须在框里有体现 —— 否则用户以为没筛（BUG-1028） |
| `files-filter-chip-remove-*` | 移除**单枚**筛选（`*` = tag / type / favorites） | 媒体库 · 标题栏搜索框 · 每枚标记尾部 | 只移除该维度，不动搜索词；全部移除后 chips 消失、输入框的 X 随之消失（X 的可见条件是「有搜索词 **或** 有筛选」） |
| `media-search-input` | 搜索框 placeholder 提示（「搜索标题…」） | 媒体库 · 标题栏搜索框 | **只在完全无输入、无筛选时显示**：`value` 非空或任一 chip 生效即隐藏（BUG-1129）。placeholder 只提示「这里还没内容」；点标签后 chip 已显示却仍留 placeholder，会被读成「填了内容但状态是未输入」，判红 |
| `media-no-match-clear-filter` | 条目视图无结果时清空全部筛选 | 媒体库 · 条目空态 | 只在 `filterActive` 且结果为空时渲染；与 `media-empty-clear-filter`（剧集墙空态）是同一语义的两个空态落点，工具条上不再有常驻按钮（BUG-1028） |
| `media-sort-select` | 媒体库排序方式 | 媒体库 · 工具栏 | 只改展示顺序；与内容类型筛选同排，不独占一整行 |
| `page-template` | 通用页面骨架（默认 testId） | 全站 · 页面根 | `PageTemplate` 的 `testId` 默认值，可被各域覆盖；自身无写动作 |
| `plugin-error` | 插件模板加载失败 | 插件页 · 错误态 | 直出 `error` 原因 + 重试；不得渲染成空页 |
| `plugin-config-cta` | 插件 422 且声明了 config 页时的「去配置」按钮 | 插件页 · 错误态 | BUG-1098：只按 `pages` 元数据与 `^422` 判定，零逐插件分支；无 config 页时不得出现 |
| `plugin-render-error` | 不支持的模板 layout | 插件页 · 错误态 | 明列允许的 layout（table/detail/form/dashboard），不静默降级 |
| `series-selection-bar` | 选中的这批剧集 | 媒体库 · 剧集视图 · 批量条 | `countTestId` 同源计数；与条目视图批量条互斥，不同时出现 |
| `series-split-select` | 拆剧时选中的这一集 | 剧集详情 · 拆分层 · 复选框 | 拆分中禁用；整行可点（BUG-327） |
| `tag-token` | 可点击的标签（点它按该标签筛媒体库） | 媒体库 · 卡片 / 剧集卡 · 标签行 | 只渲染可点击态（`onClick` 存在时才是按钮）；不可点击态是纯文本，不带本 testid |
| `tg-channel-monitor-select` | 当前频道的监听状态 | TG 面板 · 频道行 · 下拉 | 与搜索框 / 返回按钮 / 头像共用 32px 高度 token（BUG-594） |
| `tg-filter-cache-content-type-select` | 缓存入库规则的内容类型 | TG 面板 · 缓存入库弹窗 · 规则编辑 | 只改规则条件；与其他筛选同一行，不独占整行 |
| `transcode-audio` | 转码音频编码器 | 转码面板 · 参数区 | 只改参数，不启动任务 |
| `transcode-audio-bitrate` | 转码音频码率 | 转码面板 · 参数区 | 值以 kbps 字符串绑定；只改参数 |
| `transcode-container` | 输出容器 | 转码面板 · 参数区 | 只改参数；容器与编码器组合须可播（BUG-122） |
| `transcode-encoder` | 转码视频编码器 | 转码面板 · 参数区 | 无硬编码器时给 `hwUnavailable` 提示，不放行不可用选项（BUG-714） |
| `transcode-hw-decode` | 硬件解码开关 / 档位 | 转码面板 · 参数区 | 能力探测必须真跑；硬解失败回落软解重试一次（BUG-716） |
| `transcode-panel` | 转码面板整页（容器） | 转码面板 · 根 | 内滚动只作用于内容区、不含弹窗；自身无写动作 |
| `transcode-scale` | 输出缩放高度 | 转码面板 · 参数区 | `null` = orig；只改参数 |
| `transcode-source-dialog` | 转码源选择弹层 | 转码面板 · 源选择弹层 | 关闭只收起；遮罩遵循 dialog 关闭门禁 |
| `transcode-source-res-filter` | 源列表按分辨率筛选 | 转码面板 · 源选择弹层 · 筛选条 | 与「全选过滤结果」联动，全选只作用于过滤后的集合（BUG-759） |
| `transcode-source-size-filter` | 源列表按体积筛选 | 转码面板 · 源选择弹层 · 筛选条 | 与分辨率筛选并列；编码维待 ffprobe 字段，不假装已支持（BUG-759） |
| `transcode-speed` | 转码速度预设 | 转码面板 · 参数区 | 只改参数；预设影响 `r_p`，须按内容实测（BUG-273） |
| `series-card-favorite` | 这一部剧的收藏态 | 媒体库 · 剧集墙 · 卡片角标/动作 | 唯一真源 `media_series.favorite`；已收藏常显琥珀实心星、未收藏 hover 显形；`data-fav` 与库内真值一致，点击乐观更新失败必须回滚（BUG-998） |
| `tg-bubble-shell` | 浏览面聊天气泡外壳（容器，非入口） | TG 面板 · 浏览面 · 气泡根 | 验收脚本只准按此 testid 定位气泡，不得以 `rounded-2xl` 等样式类判定；`MessageBubble` / `AlbumBubble` 两处都必须带（BUG-1003 P0） |
| `tg-hit-view-in-tg` | 这一条命中消息在 TG 内的定位 | 入库面 · 命中详情 · 行内动作 | 复用宿主 `onBubbleOpenLink` 切频道 + 定位消息；收集规则命中未接 `onOpenContent` 时按钮不渲染即 FAIL（BUG-1002） |
| `tg-link-group-tag` | 被引用帖子所属相册组（读数，非入口） | 浏览面 · 链接卡 · 头部 | 仅当 `item.groupId` 非空才渲染，且链接卡必须带同值 `data-group-id`；后端 `group_id: None` 时不得伪造（BUG-1001） |

### 局域网共享 M5（2026-11-15，feature-share.md；2026-11-16 BUG-1038 信息层级重构）

> 全部是「服务级」动作的受体：共享服务本身 / 它的配置与令牌 / 访问记录，
> 不是某条媒体内容的字节。第二级「共享目标」（M6 / BUG-303）未实现，
> 因此这一组里**不得**出现任何目标级开关、二维码或有效期入口。
>
> **BUG-1038（用户裁定 2026-11-16）信息层级**：开/关唯一控制面在**设置·共享的一枚开关**
> （开关本身即状态，不再渲染第二处状态徽标）；除开关外的一切配置——网卡/端口/地址/
> 访问链接/防火墙/令牌/访问记录——全部收拢到**共享页**。设置·共享只保留开关 + 跳转出口。
> 判据：设置·共享区块内代表 enabled 的可见元素恰好一个（开关）。

| `sidebar-nav` | 侧栏导航滚动容器（容器，非入口） | 外壳 · 侧栏 · 导航区 | 承载激活行滚入视口（`block:'nearest'`）与 `pb-2` 底部留白；压短窗口时激活的「共享」仍须完整可见，被底栏 `border-t` 拦腰裁切即 FAIL（BUG-1012 复报 / feature-share.md §6.3） |
| `share-status-badge` | 共享服务当前开关态（读数，非入口） | 共享页 · 标题行 | 只投影 `GET /api/share/status.enabled`；读数失败时不渲染徽标并走错误态，绝不把「读不到」画成「已关闭」。共享页不再自称「只读仪表盘」——它承载配置，但开/关仍只在设置 |
| `share-error` | 共享状态读取失败（读数，非入口） | 共享页 · 错误态 | daemon 不可达 ≠ 已关闭；此块与关闭态 onboarding 互斥，同时出现即 FAIL |
| `share-retry` | 同上这一次重取 | 共享页 · 错误态 | 只重试读数，不改任何配置 |
| `share-action-error` | 某次写操作失败的原因（读数，非入口） | 共享页 · 错误条 | 写失败保留当前读数、就地报错；不得清空界面或回滚显示成「已关闭」 |
| `share-go-settings` | 去「设置 → 共享」开启服务 | 共享页 · 关闭态 onboarding | 服务开关只有一个家（设置页）；关闭态不得渲染任何本地假开关或目标级假控件 |
| `share-interface` | 共享绑定的网卡 | 共享页 · 网卡/端口卡 | 候选只来自 `/api/interfaces` 的「已连接且有 IPv4」项；不得出现 `0.0.0.0` / 全网卡选项。读取失败必须显示「读取失败 + 重试」，**不许**画成「没有可用的网卡」（取不到 ≠ 没有） |
| `share-iface-retry` | 网卡列表这次读数 | 共享页 · 网卡/端口卡 | 只在读取失败时渲染；重读 `/api/interfaces`，不改任何配置 |
| `share-port` | 共享监听端口 | 共享页 · 网卡/端口卡 | 1–65535 整数；越界就地报错，不发请求 |
| `share-save` | 待生效的网卡 / 端口配置 | 共享页 · 网卡/端口卡 | `PUT` 不带 `enabled` ⇒ 保存不自动启用；写后回读 status，不做本地乐观更新。启用前必须在此选中网卡并保存 |
| `share-copy-url` | 唯一服务地址这串文本 | 共享页 · 服务地址行 | 只复制 `status.url`（指向**访客页面** `/s/`，不是 JSON 接口），不改配置；`url=null` 时按钮不渲染（BUG-1026） |
| `share-copy-invite` | 带令牌的直达访问链接 | 共享页 · 服务地址行 | 点击才向 `POST /api/share/invite` 取一次（status 里只有掩码）；未监听时不得复制出空白地址 |
| `share-url` | 唯一对外地址（读数，非入口） | 共享页 · 服务地址行 | 只投影 `status.url`（`http://<网卡IP>:<端口>/s/`）；**只有一个地址**，本机与局域网共用同一个（BUG-1026） |
| `share-token-value` | 当前令牌：掩码 / 完整值是**同一个元素**的两种内容（读数） | 共享页 · 令牌区 | 未展开渲染 `status.token_mask`；展开后换成完整值。不并列两行 |
| `share-reveal-token` | 显示 / 隐藏完整令牌 | 共享页 · 令牌区 | `GET /api/share/token` 是**只读**读取，不换新；与「重置令牌」是两个独立动作（BUG-1027） |
| `share-token-note` | 当前展示的令牌属于哪种情形（读数，非入口） | 共享页 · 令牌区 | 来源 `rotate` ⇒ 旧令牌已立即失效；来源 `read` ⇒ 已发出链接照旧可用，要作废请点重置 |
| `share-firewall` | Windows 入站放行读数 + 动作（必要时 UAC） | 共享页 · 服务地址行 | 只投影 `status.firewall.state/rule/port`：`not_needed`/`allowed`/`denied`/`failed`/`unsupported`；`denied`/`failed` 才渲染放行按钮，被拒不得显示成已放行（BUG-1023） |
| `share-firewall-allow` | 入站放行（重试） | 共享页 · 服务地址行 | 只在 `denied`/`failed` 时渲染；点击让 daemon 提权跑一次 `netsh advfirewall firewall add rule`（一次 UAC） |
| `share-rotate-token` | 服务级访问令牌（重置） | 共享页 · 令牌区 | 必须二次确认；旧令牌立即失效，完整新令牌只在本次响应回显一次 |
| `share-copy-token` | 同上这串文本 | 共享页 · 令牌区 | 只复制本次回显值；不得把令牌写进日志或 status |
| `share-refresh-events` | 访问记录这一次读数 | 共享页 · 访问记录区 | 用户触发才取；无轮询；空数组走空态而非报错 |
| `share-empty-events` | 访问记录为空（读数，非入口） | 共享页 · 访问记录区 | 「没有记录」与「读取失败」必须分开表达；仅在启用态渲染 |
| `share-confirm` | 停用 / 重置这一危险动作的确认层 | 弹窗 · 共享域 | 遮罩不可点关闭（DialogShell 统一契约）；取消与 ✕ 都不改变任何状态 |
| `share-confirm-panel` | 同上这张面板（容器，非入口） | 弹窗 · 共享域 | 标题、正文与两个按钮必须**同在这一个**背景不透明的面板内；按钮悬在面板外即 FAIL（BUG-1022） |
| `share-confirm-accept` | 同上（提交） | 弹窗 · 底栏 · 主操作 | 只有这里真正下发写请求；失败时弹层不关闭、原因就地可见 |
| `share-confirm-cancel` | 同上（放弃） | 弹窗 · 底栏 | 只收起弹层，零请求、零状态变化 |
| `share-settings-switch` | 共享服务总开关（**唯一**控制面；开关本身即状态） | 设置 · 共享 · 唯一控制行 | 与共享页状态徽标同源（都读 `/api/share/status`）；写 `{enabled}` 用后端已存网卡/端口，缺配置时后端回错并就地提示去共享页配置。**同区块禁止第二处状态徽标/文字**（BUG-1038：双状态即 FAIL） |
| `share-settings-go-share` | 打开共享设置（跳转共享域） | 设置 · 共享 · 唯一控制行下方 | 唯一出口：去共享页配置网卡/端口/地址/令牌/防火墙/记录；设置页不放任何配置项 |
| `share-settings-row` | 开关所在控制行（容器，非入口） | 设置 · 共享 | 承载标题+描述+开关；代表 enabled 的可见元素恰好一个 |
| `share-settings-error` | 共享状态读取失败（读数，非入口） | 设置 · 共享 · 错误态 | 读数失败时不得把「读不到」渲染成「已关闭」；与开关共存但开关禁用 |
| `share-settings-retry` | 同上这一次重取 | 设置 · 共享 · 错误态 | 只重试读数，不改配置 |
| `share-settings-action-error` | 写操作失败（读数，非入口） | 设置 · 共享 · 错误条 | 就地陈述原因 + 指路共享页配置；不得静默吞掉 |

### 存量补登记（2026-11-15：门禁已红的 7 个 TG 入口，与共享改动无因果关系）

> `check_ui_entries.py` 在本次改动**之前**就因这 7 项 FAIL；这里只补「受体 / 层」陈述，
> 不改任何组件行为，也不用 `--update-baseline` 把它们塞进历史豁免名单。

> BUG-1267：共享出口 `TgCardReingestButton` 的缺省锚点是 `tg-card-reingest`；六面均传面专属锚点，故缺省值不单列入表。所有面 `reingestTestId` 只是验收锚点，不换外观/写路径。

| `tg-tag-chip` | 消息标签 / 话题这一个筛选词 | TG · 内容卡 · 芯片（可点时是筛选入口） | 三面 caption 段 / 派生标签 / 组标签共用 `TgTagChips` 唯一组件；`onTag` 存在才是按钮，否则只是读数标签；点击只改筛选，不改内容字节 |
| `tg-album-chip` | 这条消息所属相册的条数（读数，非入口） | TG · 内容卡 · 芯片 | `n` 为空或 ≤0 时不渲染；入库面 / 浏览面计数 / 链接卡组标签同源，不得各自手写一份芯片 |
| `tg-album-watermark-probes` | 相册内每个视频成员的水印探测段（读数容器 + 按钮，非入库动作） | TG · 频道流 · 相册 · 展开详情 | BUG-1376 复报：相册不因「不是单条」丢失水印检测；每个视频成员单独挂 `TgWatermarkProbe`，以 `#messageId` 标签区分 |
| `tg-channel-watermark-probe-label` | 多视频探测成员的消息号标签（读数，非入口） | TG · 内容详情 · 水印探测段 | 仅相册多视频时渲染，避免多个「检测水印候选」无法区分；单条详情零标签，不产生第二颗动作按钮 |
| `tg-filter-member-row` | 相册组里的这一条命中消息 | 收集规则 · 命中详情 · 成员行 | 与组行、频道流卡片同槽同集（`TgCardRow`）；热区是整行，点击只展开详情 |
| `tg-filter-member-detail` | 同上这条消息的详情（读数，非入口） | 收集规则 · 命中详情 · 展开区 | 只在成员行展开时渲染；APP 内定位走行尾按钮，详情本身不另开网页外跳 |
| `tg-link-row` | 被引用帖子的折叠行 | TG · 链接卡 · 折叠行 | 与三面折叠行逐字同构；来源芯片不进折叠行，只开合详情 |
| `tg-link-detail` | 被引用帖子的详情（读数，非入口） | TG · 链接卡 · 展开区 | 来源标识只进详情；跳转唯一出口是 APP 内定位，不得复活 `<a target="_blank">` 网页外跳 |
| `tg-link-ingest-group` | 这一整个相册组（整组入库） | TG · 链接卡 · 详情 · 动作区 | 仅当后端解出 `album` 才渲染；走 `onIngestGroup` 的 album 入队链路，成员归属取 `preview.chatId` |
| `tg-link-reingest` | 这条链接卡所指 TG ref/组的归属（剧集/季/集槽位） | TG · 链接卡 · 折叠行 · 尾槽（共享模板） | BUG-1263 / BUG-1267：恒定渲染，绑定 TG ref/组，不因登记/字节/异步结果消失；与 `tg-filter-reingest` 同一目标弹窗，已登记成员只改归属/槽位，未登记成员在同一目标补登记；同一单元只渲染一颗纠错入口 |
| `tg-hit-reingest` | 查询命中展开卡这条 TG 消息的归属 | TG · 查询命中 · 折叠行 · 尾槽 | BUG-1267：此前整卡缺失；现走共享模板恒定出口，写路径 = `onLinkReingest`，展开后仍只有一颗 |
| `tg-bubble-reingest` | 频道流单条气泡这条 TG 消息的归属 | TG · 频道流 · 折叠行 · 尾槽 | BUG-1267：此前气泡本体缺失；现走共享模板恒定出口，写路径 = `onLinkReingest` |
| `tg-album-reingest` | 相册气泡整组 TG ref/组的归属 | TG · 频道流 · 相册 · 折叠行 · 尾槽 | BUG-1267：整组绑定同一目标弹窗，走 `onLinkReingest`，与其他面同模板同外观 |
| `tg-filter-member-reingest` | 相册组里这一条预览成员的归属 | 收集规则 · 命中详情 · 成员行 · 尾槽 | BUG-1267：成员行与组行同模板同动作集；写路径仍绑定同一 TG 组，不因「只是预览」少一颗入口 |
| `guest-token-input` | 访客令牌输入框 | 访客页 · 令牌门 | 无令牌时唯一入口；从 URL `?token=` 捕获到 localStorage 后不再出现；密码框、8 位字母数字、`maxLength=8` |
| `guest-token-submit` | 提交令牌进入 | 访客页 · 令牌门 | 空输入不提交；Enter 与点击同效；格式错误就地提示，不发请求 |
| `guest-token-error` | 令牌门错误提示 | 访客页 · 令牌门 | 仅在格式错或 401 后出现；文案为可读中文，不陈述系统错误原文 |
| `guest-token-clear` | 退出（清令牌） | 访客页 · 页头 | 只清 localStorage 的令牌并回到令牌门，不碰任何管理面状态 |
| `guest-cat-series` | 剧集分类入口 | 访客页 · 分类导航 | 五分类之一；计数由后端 `counts.series` 驱动；分类之间不重叠 |
| `guest-cat-video` | 视频分类入口 | 访客页 · 分类导航 | 只收未归入剧集的散片；计数 `counts.video` |
| `guest-cat-photo` | 图片分类入口 | 访客页 · 分类导航 | 只收未归入剧集的散片；计数 `counts.photo` |
| `guest-cat-audio` | 音频分类入口 | 访客页 · 分类导航 | 只收未归入剧集的散片；计数 `counts.audio` |
| `guest-cat-file` | 其他分类入口 | 访客页 · 分类导航 | `kind NOT IN (video,photo,audio)` 含历史脏 kind；计数 `counts.file` = 总数减前三类 |
| `guest-search` | 访客搜索词输入 | 访客页 · 工具行 | Enter 或点搜索提交；只按当前分类过滤 |
| `guest-search-submit` | 提交搜索 | 访客页 · 工具行 | 与 Enter 同效；空词等于清空搜索 |
| `guest-sort` | 访客排序下拉 | 访客页 · 工具行 | 按读法走白名单（剧集 title/episodes/recent、分集 episode/title/size/duration、散片 recent/title/size/duration/oldest）；默认序恒等于白名单首项，切分类重置 |
| `guest-grid` | 访客结果网格 | 访客页 · 列表 | 只追加不整块重建（BUG-1033）；切分类/搜索/排序才重置 |
| `guest-series-card` | 剧集卡片 | 访客页 · 剧集墙 | 剧集本身是浏览入口（BUG-1032）；上半就地播、下半进分集；无打包下载（BUG-1046） |
| `guest-series-play` | 剧集就地浏览 | 访客页 · 剧集卡 | 点开进分集读法并首选可播项 |
| `tg-batch-order` | 批量入库的编排区宿主（非入口） | TG · 批量弹窗 | BUG-965：仅在 `ingestGroups` 存在时渲染；排序对象=组只有组级箭头、=组内视频只有组内箭头，两套物理互斥 |
| `tg-batch-sort-scope-group` | 切到「按组」排序 | TG · 批量弹窗 | 切后只渲染组级箭头，组内箭头必须消失；`data-active` 反映当前 scope |
| `tg-batch-sort-scope-video` | 切到「组内视频」排序 | TG · 批量弹窗 | 切后只渲染组内箭头，组级箭头必须消失；`data-active` 反映当前 scope |
| `tg-batch-group-preview` | 该组的组内序只读预览（非入口） | TG · 批量弹窗组行 | 只呈现当前组内顺序文本，不承载点击；组级移动后同步刷新 |
| `tg-batch-group-row` | 一个入库组（非入口） | TG · 批量弹窗组行 | 承载组级上/下移与组内序预览，不碰视频行判据 |
| `tg-batch-video-group-select` | 选择组内排序的目标组 | TG · 批量弹窗组内视图 | 仅决定 `moveGroupVideo` 作用于哪一组，不改组间顺序 |
| `tg-batch-video-row` | 组内一条视频（非入口） | TG · 批量弹窗组内视图 | 承载组内上/下移箭头，不复用 `moveItem(i,±1)` 的组间判据 |
| `tg-batch-video-move-up` | 组内视频上移一位 | TG · 批量弹窗组内视图 | 只改当前组 `groupVideoOrder`，不改 `groupOrder`；首行禁用 |
| `tg-batch-video-move-down` | 组内视频下移一位 | TG · 批量弹窗组内视图 | 只改当前组 `groupVideoOrder`，不改 `groupOrder`；末行禁用 |
| `guest-series-open` | 查看该剧分集 | 访客页 · 剧集卡 | 进 `view=items&series=` 读法，排序回落分集白名单首项 |
| `guest-item` | 散片/分集条目 | 访客页 · 列表 | 可预览三类（video/photo/audio）渲染成 button 就地看；file 只显示元数据，零下载入口（BUG-1046） |
| `guest-sentinel` | 滚到底自动续哨兵 | 访客页 · 列表底 | 进入视口即续页；到底不再发请求；一屏填不满由 topUp 主动补；reqSeq 丢晚到响应 |
| `guest-load-state` | 已加载/共 读数 | 访客页 · 工具行 | 常显「已加载 N / 共 M 项」，到底追加「已全部加载 · 共 M 项」；数字由后端 total 驱动 |
| `guest-loading` | 加载中提示 | 访客页 · 列表底 | 仅在真有在途请求时显示；请求结束即消失，不得常驻 |
| `guest-error` | 加载错误提示 | 访客页 · 列表 | 只陈述错误、不伪装成数据；令牌失效单独走令牌门，不在这里显示 |
| `guest-viewer` | 就地浏览浮层宿主 | 访客页 · 浮层 | 可见性判据用 `getComputedStyle(el).display`，禁读 `hidden` 属性（BUG-1030）；Esc 关闭、←→ 翻项 |
| `guest-viewer-stage` | 浮层内容区 | 访客页 · 浮层 | 按 kind 渲染 video/photo/audio；媒体「能看」必须真解码（readyState≥2 && videoWidth>0 / naturalWidth>0，BUG-1031） |
| `guest-viewer-media` | 浮层媒体元素 | 访客页 · 浮层 | 真解码判据见 viewer-stage；不得只断言 src 正确就算能看 |
| `guest-viewer-prev` | 上一项 | 访客页 · 浮层 | 只在可预览链内推进，不改浏览分类 |
| `guest-viewer-next` | 下一项 | 访客页 · 浮层 | 只在可预览链内推进，不改浏览分类 |
| `guest-viewer-close` | 关闭浮层 | 访客页 · 浮层 | 与 Esc 同效；只收起浮层，不重置列表 |
| `episode-source-count` | 本集来源数量（元信息，非动作） | 剧集详情 · 右栏来源区 | 来源区恒显数量，0/1/多都必须可辨；不以控件 absence 暗示「没有备用源」 |
| `lightbox-nobytes` | 该图片的字节状态 | 灯箱 · 承载者 | 无字节时显示占位，不裸 `<img>`、不发 `/raw` 404；有字节才渲染真实图 |
| `series-unassigned-images` | 归入该剧但未挂集的图片集合 | 剧集详情 · 左栏图片区 | 只收 `unassignedImages`，不进任何 episode、不进播放序列 |
| `series-unassigned-hint` | 同上（说明文字，非入口） | 剧集详情 · 左栏图片区 | 明确「入剧不入集、不参与播放」，避免用户误以为漏挂 |
| `series-unassigned-image` | 单张剧级图片 | 剧集详情 · 左栏图片区 | 可点开独立灯箱；无字节走占位；点击不改变归属 |
| `notification-toast` | 右下角瞬时通知卡片（非删除入口） | 右下角通知 · 弹窗栈 | 按 ttl 自动消失、卡片本体无 onClick；store 仍保留供铃铛查询 |
| `notification-toast-close` | 关闭这一张右下角通知卡片 | 右下角通知 · 卡片首行右上角 | BUG-1074：只从 toast 视图移出、不删 store（铃铛列表仍可查）；与面板「删除/清除全部」分工 |
| `notification-toast-time` | 通知发生时刻（非入口） | 右下角通知 · 卡片第二行 | BUG-384：HH:MM:SS 常驻可跟踪；诊断串在铃铛列表常驻可查 |
| `notification-toast-copy` | 复制这条通知的诊断串 | 右下角通知 · 卡片操作行 | BUG-384：复制 `[ISO 时间] message`；操作行不与消息同排 |
| `notification-bell` | 打开通知中心面板 | 状态栏 · 铃铛 | BUG-1053：未读角标；清除/删除入口只在面板内 |
| `notification-list` | 通知历史面板 | 铃铛展开 · 浮层 | 含全部通知（含已自动消失的 toast），不进布局流 |
| `notification-clear` | 清除全部通知 | 铃铛面板 · 头部 | BUG-1053：文案「清除全部」，一次清空 store 集合 |
| `notification-panel-close` | 关闭通知面板 | 铃铛面板 · 头部 | BUG-1055：X 图标 + aria-label「关闭」，只关面板不清通知，与「清除全部」严格分工 |
| `notification-row-dismiss` | 删除单条通知 | 铃铛面板 · 列表行 | BUG-1053：文案「删除」，只删本条；与「清除全部」作用域分层 |
| `settings-cors-card` | WEB 访问源清单（容器，非入口） | 设置 · 网络 | BUG-1065：只容纳可增删的用户源与只读内置基线；内置源不得出现删除按钮 |
| `settings-cors-origin-input` | 待添加的 WEB 访问源 | 设置 · 网络 · 输入 | BUG-1065：输入完整 `scheme://host[:port]`，空值/路径/通配符在提交前即拒绝 |
| `settings-cors-origin-add` | 添加一个 WEB 访问源 | 设置 · 网络 · 动作 | BUG-1065：写入 `PUT /api/config/cors` 整表；成功才清空输入并回读真源，失败就地报错 |
| `settings-cors-origin-list` | 用户可增删的 WEB 访问源列表 | 设置 · 网络 · 清单 | BUG-1065：空用户源显示空态，不伪装成「没有默认源」；每行各带一颗删除 |
| `settings-cors-origin-remove` | 删除该行 WEB 访问源 | 设置 · 网络 · 行内 | BUG-1065：只删这一行用户源，内置默认源不受影响；删除后立即失效 |
| `episode-detach-cancel` | 取消摘除来源 | 剧集详情 · 摘除确认弹窗 | BUG-1087：取消只关弹窗，不改关联、不删字节 |
| `episode-detach-confirm` | 确认摘除来源 | 剧集详情 · 摘除确认弹窗 | BUG-1087：确认期间 disabled 防重复提交；默认只摘关联、勾选项才删字节 |
| `episode-detach-delete-local` | 同时删除本地文件的勾选项 | 剧集详情 · 摘除确认弹窗 | BUG-1087：默认不勾；勾中后后端按引用计数受控删除，仍被别集引用则 422 |
| `episode-detach-dialog` | 摘除确认弹窗宿主 | 剧集详情 · 浮层 | BUG-1087：确认/取消齐备，禁止无确认直删 |
| `episode-detach-hint` | 摘除后果说明（非入口） | 剧集详情 · 摘除确认弹窗 | BUG-1087：明说默认只解关联、内容与文件保留 |
| `episode-detach-local-row` | 本地删除勾选项容器 | 剧集详情 · 摘除确认弹窗 | BUG-1087：勾选态与说明同屏，不让破坏性动作无提示 |
| `episode-detach-local-warning` | 本地删除警示（非入口） | 剧集详情 · 摘除确认弹窗 | BUG-1087：只在勾选后出现，明说不可撤销与引用守门 |
| `episode-edit-content-type` | 修改本集内容类型 | 剧集详情 · 编辑本集面板 | BUG-1080：唯一真源 CONTENT_TYPES，写穿 media_item.content_type |
| `plugins-builtin-no-uninstall` | 内置组件不可卸载的说明（非入口） | 设置 · 插件管理 · 空态 | BUG-1090：空列表也须解释为什么没有删除按钮 |
| `plugins-no-uninstallable-hint` | 无可卸载插件的空态容器 | 设置 · 插件管理 | BUG-1090：取不到≠没有；空态不等于「没有插件这回事」 |
| `tg-filter-all-done` | 所有规则已完成的空态（非入口） | TG · 收集规则 | BUG-1084：与「没有匹配」分开，引导去历史查看 |
| `tg-filter-reingest` | 打开「修正归属」入口（TG ref/组恒定绑定） | TG · 筛选结果行 · 折叠行 · 尾槽（共享模板） | BUG-1263 / BUG-1267：每个可见单元恒定渲染；不按 `ingestedCount` / `downloaded` / `pickable` 切成第二种按钮；已登记成员 move-to-slot，未登记成员在同一目标弹窗内补登记 |
| `tg-filter-repair-ingest`（已退役） | 原「修复入库」第二按钮 | — | BUG-1263：与修正归属同模板二选一造成显示混乱；能力合并进唯一 `tg-filter-reingest` 写路径，不得再渲染 |
| `tg-filter-reingest-target` | 修正弹窗里选定的目标剧集 | TG · 修正归属弹窗 | BUG-1109：显示当次选定的真标题；先证明条目存在，再创建/读取目标剧集，零写入空剧集 |
| `tg-filter-reingest-confirm` | 确认重归到目标剧集 | TG · 修正归属弹窗 | BUG-1109：全部消息按 ref 查 itemId 逐个 moveItemToSlot；按 TG 发布序落位，零字节重下、标题禁止回退 |
| `tg-filter-reingest-panel-body` | 修正归属确认弹窗的面板主体 | TG · 修正归属弹窗 | BUG-1162/1022：children 自己就是面板（bg-surface + border + rounded + shadow），杜绝弹窗透明 |
| `tg-plugin-no-uninstall` | 服务插件不可卸载的说明（非入口） | 设置 · 插件管理 · TG 卡 | BUG-1090：可关停但不可删，原因就地说明 |
| `cache-refresh` | 重新拉取入库任务列表 | 设置 · 入库流水线弹窗 · 头部 | BUG-1094：刷新按钮必须有 testid，与唯一关闭 X 严格分工 |
| `settings-playback-compat-card` | 设置里的本机播放兼容性卡（容器，非入口） | 设置 · 通用 | BUG-1089：只承载真解码结论与重新检测，不改写后端 directPlayable |
| `settings-playback-compat-probe` | 检测 / 重新检测播放兼容性 | 设置 · 通用 · 动作 | BUG-1089：5 个内置样本并发真解码，<2s；未检测显示「检测」，已检测显示「重新检测」 |
| `settings-playback-compat-result` | 本机兼容性结论（读数，非入口） | 设置 · 通用 | BUG-1089：`data-direct` / `data-transcode` / `data-checked-at` 可核，结论按机器持久化 |
| `add-dialog-cdn-builtin-source` | 内置加速源来源说明（非入口） | 下载 · 新建中弹窗 · CDN 加速 | BUG-1100：直出「来自引擎内置清单、与插件无关」，不把内置能力误判为插件残留 |
| `add-download-dialog` | 新建下载弹窗面板（容器） | 下载 · 新建中弹窗 | M6-1：三段式面板，自身限高 `max-h-[calc(100vh-48px)]` + `flex flex-col overflow-hidden` |
| `add-download-dialog-body` | 新建下载弹窗唯一滚动体 | 下载 · 新建中弹窗 · 中段 | M6-1：`min-h-0 flex-1 overflow-y-auto`；所有表单块都在此内，长内容不裁 footer |
| `add-download-dialog-footer` | 新建下载弹窗固定底栏（容器） | 下载 · 新建中弹窗 · 底栏 | M6-1：`shrink-0`；`add-dialog-start` 位于其中，滚动 body 时恒定可达 |
| `tg-filter-row-label` | 收集规则行的标题文字（读数，非入口） | TG · 收集规则行 | M6-2：动作层可见时必须让位，`label.right <= actions.left + 2px`；常态不占位（BUG-668 不回退） |
| `proxy-save-result` | 代理保存后的生效结论（读数，非入口） | 设置 · 网络 · 代理 | BUG-1101：区分「回读未响应」与「运行值/期望值错配」，禁止笼统重试文案 |
| `nav-plugins-row` | 插件父行容器（承载 rowCls 通栏背景，非入口） | 侧栏 · 插件主 Navi · 父行容器 | BUG-1185：与 `nav-files-row` / `nav-download-row` / `nav-series-row` 同原语——外层承载背景、内容与 chevron 为兄弟 button，禁止胶囊+外挂箭头第二套样式 |
| `nav-plugins` | 展开/收缩插件主 Navi（不切内容视图） | 侧栏 · 插件主 Navi · 父行 | 九点第4点：父行只管开合；子项（Telegram/格式转换/注册表插件）才切视图，父子不双亮（P8：受体是这一次浏览） |
| `plugins-chevron` | 展开/收缩插件主 Navi（与父行同状态） | 侧栏 · 插件主 Navi · 指示器 | 九点第4点：`aria-expanded` 与 `nav-plugins` 同步；唯一开合态，不新增第二处控制 |
| `plugin-card-grid` | 源站视频展览卡片墙（容器，非入口） | 插件页 · 卡片布局 | 九点第1点：源列表从文本表格改海报卡片墙，与媒体库视觉一致；仍由声明式模板驱动，零插件视觉代码 |
| `plugin-card` | 打开/操作这一部剧（卡片承载者） | 插件页 · 卡片 | 九点第1点：卡片是内容承载者，动作挂卡片底部（P8）；受体是这条内容的字节 ⇒ 只能在这里，不在清单外 |
| `plugin-card-cover` | 该剧海报（读数，非入口） | 插件页 · 卡片 · 海报 | 九点第1点：只接受 `/api/plugin/` 代理路径（BUG-1116），外链不渲染成宿主代理 |
| `plugin-card-cover-slot` | 卡片封面位（容器，非入口） | 插件页 · 卡片 · 封面 | BUG-1245 C1：仅在列声明含 `type=image` 时渲染；无 image 列不得留固定高度空洞 |
| `plugin-top-search` | 顶栏全局搜索容器（非入口） | 插件页 · tree-stream · 顶栏 | BUG-1385 续报：跨三栏搜索行，仅当 treeStream.topSearch 声明存在时渲染 |
| `plugin-top-search-input` | 顶栏全局搜索框 | 插件页 · tree-stream · 顶栏 | BUG-1385 续报：回车把 keyword 注入 topSearch.path 走源站 /search，受体是当前频道的消息清单 |
| `plugin-card-cover-fallback` | 封面加载失败占位（读数，非入口） | 插件页 · 卡片 · 封面 | BUG-1245 C8：`img.onError` 统一切到占位，零原始破图/外链兜底 |
| `plugin-card-title` | 该剧标题（读数，非入口） | 插件页 · 卡片 | 九点第1点：标题截断给 `title` 属性全量，符合节头预算规则 |
| `plugin-card-empty` | 空列表提示（非入口） | 插件页 · 卡片布局 | 九点第1点：无数据时明确说「暂无数据」，不留空白墙 |
| `plugin-pagination` | 列表翻页条（table/card 共用容器） | 插件页 · 列表布局 · 共用 | BUG-1131：分页条是列表类布局的共用控件，不隶属 table；card 页同样可翻页 |
| `plugin-page-status` | 当前页码/条数（读数，非入口） | 插件页 · 列表布局 · 共用 | BUG-1131：显示第 N 页/本页条数/总数，供用户核对翻页结果 |
| `plugin-page-prev` | 翻上一页 | 插件页 · 列表布局 · 共用 | BUG-1131：受控于页码>1，受体是当前列表的分页状态 |
| `plugin-page-next` | 翻下一页 | 插件页 · 列表布局 · 共用 | BUG-1131：受控于 hasMore；BUG-1140 起 table 保留本按钮、card 改由无限滚动接管（本按钮在 card 隐藏） |
| `plugin-infinite-sentinel` | 无限滚动触底哨兵（非入口，不可点） | 插件页 · card 布局 · **`plugin-card-grid` 内部最后一项** | BUG-1140/1141：1px 观察点，必须住在真正滚动的 grid 内（放在外壳末尾时内部滚动不会让它移动，观察器失效）；进入视口（含 200px 预取）即追加下一页；hasMore=false 时不渲染，服务端 hasMore 是终止真源 |
| `media-watermark-verdict-select` | 按**内容源标记**筛选（全部内容源 / 未标注 / 原厂·优质 / 第三方脏水印，四选项固定） | **媒体库全域工具条**（`view==='items' && !fileDomain`，含默认「全部」分类）；文件域零工具条 | **M16（2026-12-02）用户裁定：文件管理零需求、零功能，本控件只有媒体库这一份**；BUG-1085；BUG-1198 复报纠正：选项必须一次给全且真收敛行集，四选项共用 `WATERMARK_VERDICTS` 单一真源；不得删成死按钮。**M14（2026-12-02「红框部分错误筛选仍然存在」）撤销文件管理 Explorer 那一处**：该处按路径对齐 `media_item` 判三态，但归仓（BUG-1160）后 `file_path` 是 `.blobs/<hash>` 而 `/api/files` 跳过一切 `.` 开头目录 ⇒ 恒对不上、判定恒 0 ⇒「未标注」≡「全部」、另两态恒 0 行（真栈 2210 条仅 3 条非零且全在 `.blobs`）。**M15（用户第 5 次纠正「这是媒体库,内容源标记的功能…反复提出不下5次」）**：字段归属被说清——内容源标记是媒体库字段，工具条可见性必须按**域**（`fileDomain`）判而不是按 `tab` 判；旧条件 `tab !== 'all'` 让媒体库默认「全部」分类永远看不到此筛选。现在媒体库所有分类都出内容类型 + 内容源标记，排序仍只在网格视图（`tab !== 'all'`，避免 Explorer 列头与下拉两个排序入口）。判据 `tauri-shell/verify/verify_media_filter_surface.cjs`（11/11 + teeth 6/6） |
| `item-edit-watermark-verdict` | 单条内容的人工水印判定 | ItemEditDialog · 元数据 | BUG-1085：三态显式可回退；只写 media_item.watermark_verdict，不碰标题 |
| `item-watermark-verdict` | 卡片上的水印判定徽标（读数，非入口） | 媒体卡片 · 文本区来源徽标旁 | BUG-1085：仅 1/2 渲染，一眼见真；未标不显示，禁止暗示已确认优质 |
| `items-mark-original` | 把选中条目标为「仅原厂水印·优质」 | 媒体库 · 批量选择条 | BUG-1085：复用 selected + patch，人工标注；不改标题/来源 |
| `items-mark-dirty` | 把选中条目标为「第三方脏水印」 | 媒体库 · 批量选择条 | BUG-1085：复用 selected + patch，人工标注；不改标题/来源 |
| `episode-source-verdict` | 来源行徽标位（读数，非入口） | 剧集详情 · 来源 · 主备行 L1 | BUG-1085：主行原名、备行自动 `-alt` 后缀；未标不渲染。BUG-1279/WM14：有自定义标记时该位 1:1 显示标记名（`data-mark-ids`），不再显示「原厂·优质」；无标记回落内置三态徽标 |
| `settings-episode-patterns` | 缓存入库集号识别规则整卡（容器，非入口） | 设置 · 插件管理 | BUG-1192：内置只读清单 + 启用开关 + 自定义正则编辑同卡；解析规则唯一真源，不得在弹窗里另设一套 |
| `settings-episode-patterns-builtin-toggle` | 是否启用内置识别规则 | 设置 · 插件管理 · 规则卡 | BUG-1192：关闭后仅自定义规则参与解析；点开关只改草稿，显式应用后才落盘 |
| `settings-episode-patterns-builtin` | 内置识别规则只读清单（非入口） | 设置 · 插件管理 · 规则卡 | BUG-1192：展示 label 与正则原文；只读，改规则只能动自定义框或开关 |
| `settings-episode-patterns-custom` | 自定义识别规则（每行一条正则） | 设置 · 插件管理 · 输入 | BUG-1192：捕获组 1 = 起始集、捕获组 2 = 可选结束集；自定义优先于内置 |
| `settings-episode-patterns-error` | 规则校验失败原因（非入口） | 设置 · 插件管理 · 规则卡 | BUG-1192：编译不过 / 条数超限就地报错，原设置保持不变 |
| `settings-episode-patterns-saved` | 规则落盘回执（非入口） | 设置 · 插件管理 · 规则卡 | BUG-1192：只在设置真正写入后出现，禁止点按钮就假报成功 |
| `settings-episode-patterns-apply` | 应用本次规则编辑 | 设置 · 插件管理 · 规则卡 · 动作 | BUG-1192：显式提交，不自动保存；落盘后缓存入库解析立即读新规则 |
| `media-preview-settings` | 媒体库预览图质量配置整卡（容器，非入口） | 设置 · 插件管理 · FFmpeg 同区 | BUG-1302 M2：单格长边、雪碧图质量、浏览图质量、采样间隔四项同源；ffmpeg 未启用/不可解析时全部禁用并显示原因 |
| `media-preview-gate-reason` | ffmpeg 未就绪原因（读数，非入口） | 设置 · 插件管理 · 媒体预览卡 | BUG-1302 M2：必须显示「已停用」或「可执行文件不可用」的原文；只有灰控件没有原因即 FAIL |
| `media-preview-error` | 配置保存失败原因（读数，非入口） | 设置 · 插件管理 · 媒体预览卡 | BUG-1302 M2：409/422 原文回显，禁止把失败显示成已生效 |
| `media-preview-unavailable` | 配置端点不可达（读数，非入口） | 设置 · 插件管理 · 媒体预览卡 | BUG-1302 M2：与「ffmpeg 未就绪」分开；端点读不到时不能假装默认值已生效 |
| `episode-skip-sprite-strip` | 当前播放区间的只读时间轴帧条 | 剧集详情 · 区间编辑 · 只读浏览 | BUG-1302 M3：只请求 `/sprite/meta` + `/sprite.jpg`；调用生成端点 `/sprite` 即 FAIL。点帧只写秒数，不另存帧号 |
| `episode-skip-sprite-missing` | 雪碧图未生成（读数，非入口） | 剧集详情 · 区间编辑 · 只读浏览 | BUG-1302 M3：明确说未生成；本组件绝不触发生成，避免编辑区间时偷偷起 ffmpeg |
| `preview-frames-generate-background` | 把本剧视频集提交为图片生成后台任务 | 预览图面板 · 主按钮 | BUG-1302 M4/M5：只入队，不在面板内等 ffmpeg；浏览图先落库、雪碧图随后，逐条进度在转码页「媒体图片」区 |
| `preview-frames-job-notice` | 后台任务入队回执 / 失败原文（读数，非入口） | 预览图面板 · 按钮行下方 | BUG-1302 M5：显示「已入队 N 集」或后端 409/422 原文，不能静默提交 |
| `preview-jobs-section` | 媒体图片后台任务整区（容器，非入口） | 转码插件页 · 内容区之后 | BUG-1302 M5：逐条明细在这里，底栏不常驻 ffmpeg 进程字；与转码任务共用唯一轮询 lane |
| `preview-jobs-count` | 媒体图片任务条数（读数，非入口） | 转码插件页 · 媒体图片区头 | BUG-1302 M5：与列表实际条数同源，禁止把历史任务隐藏后仍显示旧计数 |
| `preview-jobs-empty` | 媒体图片任务空态（读数，非入口） | 转码插件页 · 媒体图片区 | BUG-1302 M5：明确「暂无」，不把转码任务空态文案复用到这里 |
| `tg-saved-shortcut` | TG 收藏（Saved Messages）的单条快捷入口 | TG 面板 · 左栏第二区节头右侧（原「重新扫描订阅」按钮位，`#tg-channel-list` 之外） | BUG-1364 / M37（覆盖 M36 的节头下方行）：不是分组、不显示计数；chatId 只取 `/api/tg/session.user_id`，拿不到就不渲染；点击直接进 `channel:<user_id>` 内容流，不进 group 模式；左栏恒 2 节不变。M38 视觉形态：共享 `Button` + `subtle`（有底有框）+ `Bookmark` 图标前缀，可见文字与点击路径不变。M40 高度修正：节头小按钮用 `xs`/`h-7`（28px），所在节头固定 `h-8`（32px）且去 `py-1.5`；M38 的 `sm`/`h-8` 高度口径作废 |
