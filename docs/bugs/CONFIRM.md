# 待用户确认清单（方案 B · 流程补录 2026-12-02）

> 生成时间：2026-12-02
> 唯一事实来源：git-bug（webui `127.0.0.1:3658`，端口会漂移，运行时探测；旧 4631 已失效）。本文件只是**本轮 9 条 + BUG-1230 后端实现的人读索引**，不是缺陷镜像档。
> `scripts/bug-confirm.py ok|ng` 读写的是 legacy `docs/bugs/BUG-*.md`，对下列 git-bug issue **无效**。
> 请直接按编号回 OK / NG；我方用 GraphQL 把判定写回 git-bug 的评论与标签。

本轮背景：M14/M15 十一条复报直接改了产品代码，建号 / 页面定位 / 分析 / 冲突提醒 / 逐条确认五步被绕过。用户 2026-12-02 裁定按 **B** 处理：代码冻结，只补缺陷档案、冲突提醒和本清单；既有判据不擅改。

## 零、异步确认队列（2026-12-02 清理结果）

用户裁定：WAIT:USER 里有的会给答复、有的不会；后续还可能有新 BUG 或确认。这部分改走**异步确认关闭**，专开流程、平时不做、有空一起确认。规则真源 `docs/rules/bug-registry.md §七.6` / `docs/rules/continuous-flow.md §三`。

- 一次性清理：`python scripts/bug_async_confirm.py park --apply` 已把 **48 条** `WAIT:USER*` / 裸 `stage:完成` 转入 `WAIT:ASYNC`，全部保持 `OPEN`；`WAIT:USER` 即时队列清零，我方 active 剩 19 条。
- 分桶：`CLOSE-READY` **41 条**（`stage:完成` 32 + `stage:验证` 9），具备按编号 OK 关闭资格；`DECIDE-ONLY` **7 条**（分析 1 / 执行 5 / 记录 1），只给方向不关闭。
- 唯一真相：git-bug 标签 `WAIT:ASYNC`；清单用 `python scripts/bug_async_confirm.py session` 现取，**本文件不是缺陷镜像**。
- **触发词**：只有用户说「批量确认 / 开始批量确认 / 有空一起确认」才跑会话。AI 平时不跑 `session` / `close`，不把沉默当 OK，不在普通交付里顺手关闭异步条目。
- 会话出口：`close --ok BUG-NNN --ng BUG-NNN=原因 --apply`；脚本硬拒 `--all` 与不在异步队列的条目。OK → 评论 + CLOSED + `stage:关闭`；NG → 评论 + OPEN + `WAIT:USER` + `stage:分析`。新报现象另立 BUG-NNN，不并入关闭。
- 四栏硬要求不变：每条关前必须能从该 bug 评论读到现象 / 对策内容 / 判据 / 判定；缺栏先补证据，不得进 OK 列表。

## 一、逐条待确认（9 条 + BUG-1230，现已挂 `WAIT:ASYNC`）

| # | BUG | 页面 · 控件定位 | 你报的现象 | 对策内容（实际改动 + 证据） | 判据 | 判定 |
|---|---|---|---|---|---|---|
| 1 | BUG-1095 | 设置 · Telegram 凭证区 `tg-credentials-api-id` / `api-hash` 与掩码行 | 有内置凭证却报必填；已有值没有脱敏呈现 | `TgCredentialPanel.tsx`：`validateTgCredentials` 增 `source` 参数与 `hasActive`；空 + hasActive = 沿用生效值；掩码行 `data-active`；两框全空禁用保存。行为变化：有内置凭证时不再误报必填。commit `bddccdba` | `verify_tg_credential_active_source.cjs` 8/8 + teeth 4/4；旧 `verify_bug1095_tg_credentials.cjs` 静态 9/9（CDP 段因 dev 栈未起未跑） | ☐ OK ☐ NG |
| 2 | BUG-1198 | 媒体库 · 分类视图工具条 `media-watermark-verdict-select`；文件管理页同控件已撤 | 红框筛选是媒体库**内容源标记**，不是文件管理页水印判定；反复提出不下 5 次 | `MediaLibraryPanel.tsx`：文件域整行撤销，工具条条件 `tab !== 'all'` → `!fileDomain`，排序仍限 `tab !== 'all'`；i18n 改「内容源 / 全部内容源 / 内容源标记」。行为变化：媒体库默认「全部」分类也出内容源标记，文件域零入口。commit `835e792f` / `bddccdba`；本轮按 M16 纠正规格 `feature-media-sources.md` S5/M4/§6.4 + 判据 A4/A15/T7/T9，CDP 验证目标移到媒体库网格。详见 §二 | `verify_bug1085_watermark_verdict.cjs --static-only --teeth` 25/25 PASS + 1 SKIP（C 真机门因 daemon 未起未跑）；T7/T9 反向证伪有牙 | ☐ OK ☐ NG |
| 3 | BUG-1215 | 媒体库详情 · 换图器逐帧入口 `series-cover-pick-frame` / `frame-pick-cell` | 两个换图入口一有效一无效；换图模块逻辑问题 | `SeriesDetail.tsx`：逐帧入口加 `pickTarget === 'episode'` 条件，onClick 再加受体守卫。行为变化：从「更换主图」进逐帧面板不再误写本集主图。commit `2deb1be0`。未做：`media_series` 无 `cover_frame_index`，完整方案需 DB 迁移 | `verify_poster_pick_target.cjs` 5/5 + teeth 2/2 | ☐ OK ☐ NG |
| 4 | BUG-1224 | 媒体库详情 · 生成浏览图面板 `preview-frames-jpg` / `preview-frames-poster` | 同排雪碧图 96px、浏览图 40px，且宽度随源比例漂移（第 3 次报） | `SeriesDetail.tsx`：两类图外框统一 `h-24 w-24` 固定槽、内图 `h-full w-full object-contain`。行为变化：96×96 槽恒定，横竖屏与两类图外框一致、不拉伸不裁切。commit `2deb1be0`。未做：「补足 N 张」——`media_item.poster` 是单张标量无落点 | `verify_preview_frame_slots.cjs` 6/6 + teeth 3/3 | ☐ OK ☐ NG |
| 5 | BUG-1225 | 媒体库网格分类视图 · 三个 `NativeSelect` | 次工具栏 px 不统一，要求长宽高、样式、每个字母 px 级对齐 | `MediaLibraryPanel.tsx`：三个下拉去掉 `triggerClassName="h-7 text-[11px]"`，回 `NativeSelect` 默认 `h-8` + `text-xs`。行为变化：28px/11px → 32px/12px，与同屏标题栏一致。commit `835e792f` | `verify_media_filter_surface.cjs` 含「无 triggerClassName 覆写」断言 + teeth | ☐ OK ☐ NG |
| 6 | BUG-1226 | Telegram 插件页 · `TgPanel` 挂载首屏 | 点击卡死、首屏空白，应先显示之前的内容 | `TgPanel.tsx`：三个 state 用模块级 last-known 快照初始化并回写；数据 effect 删 `if (!alive) return`。行为变化：切回 TG 先出上次内容，health 往返不再阻塞读缓存。commit `5f703f0f` | `verify_tg_panel_first_paint.cjs` 7/7 + teeth 3/3 | ☐ OK ☐ NG |
| 7 | BUG-1227 | Telegram 筛选命中列表 · `tg-filter-only-missing` 与单元标题 | 只看缺失标题乱、有的有集有的没有；按钮塞副条撑高布局 | `TgFilterPanel.tsx`：新增 `unitDisplayTitle()` 走与入库同一 `parseEpisodeRange`，解析不出写「集号未知」；开关从副条移到标题栏 `aria-pressed`；`visibleUnits` 与提交同用 `!m.downloaded`。行为变化：标题显示「剧名 · E2–E4」，副条恢复 20px 不撑高。commit `5f703f0f` / `bddccdba` | `verify_tg_filter_only_missing.cjs` 8/8 + teeth 5/5 | ☐ OK ☐ NG |
| 8 | BUG-1228 | 全局 · `<footer data-testid="statusbar">` 正上方 | 底部状态栏上方出现莫名绿线，无需求依据 | `MainLayout.tsx`：删聚合进度条整段 JSX 与 `totalTasks` / `doneTasks` / `globalProgress` / `hasProgressTasks` 四个派生量。行为变化：状态栏上方无悬空绿线，底栏四个数字仍是唯一进度读数。commit `bddccdba` | `verify_statusbar_no_progress_strip.cjs` 4/4 + teeth 2/2 | ☐ OK ☐ NG |
| 9 | BUG-1229 | 下载列表 · `domains/download/TaskRow.tsx` 状态徽标 | 标题过长把「完成」挤成竖排两行，胶囊撑成椭圆 | `TaskRow.tsx` 标题 `<p>` 改 `min-w-0 flex-1 truncate`；`ui/badge.tsx` 基础类加 `shrink-0 whitespace-nowrap`。行为变化：长标题自己截断，徽标恒为单行胶囊。commit `bddccdba` | `verify_download_badge_no_squish.cjs` 6/6 + teeth 3/3 | ☐ OK ☐ NG |

## 二、BUG-1198 冲突的准确落点（按三段式）

> 2026-12-02 澄清：原表述「旧裁定与新诉求正面冲突」是**误导**。本单标题「文件管理不该挂载水印判定筛选（应只属媒体库详情·来源）」语义一直没错，用户前后诉求一致。冲突不在用户之间，在**11-27 处置写下的规格/判据**与这句原话之间。

- **现象**：BUG-1198 评论 3（11-27）把复报「功能阉割了，截图是多少选项?」判成「文件域入口必须恢复」，据此写进 `docs/design/specs/feature-media-sources.md` §0 S5 / M4（「文件管理 Explorer 工具条与媒体库网格分类视图**各**渲染一份」）与 `tauri-shell/verify/verify_bug1085_watermark_verdict.cjs` A4（`panelFilter === 2`）、A15（文件域行集真收敛）、T7（删控件必判红）。按标题语义文件域应**零入口**，按旧规格/判据文件域**必须有一份**——这是冲突的全部范围。
- **处置**：用户 2026-12-02 裁定「文件管理0需求，不应有任何功能对应，全部都是媒体库的需求和功能」⇒ M16。已纠正规格 S5/M4/§6.4：`M4` 标为被 `M16` 推翻，文件管理零入口零功能，媒体库全域工具条一份内容源标记；已纠正 `ui-entries.md` 登记；已纠正判据 A4（`=== 1`）、A15（文件域零 verdict 过滤）、T7/T9（删控件 / 装回文件域过滤各自必 FAIL），CDP 真机验证目标从文件域移到媒体库网格。代码沿用 M14/M15 已落地的 `!fileDomain`。**产品代码零改动**。真栈补充：文件域按路径对齐 `media_item` 恒失败（2210 条仅 3 条非零判定且全在 `.blobs/<hash>`，`/api/files` 跳过 `.` 目录），旧 A15 在现数据模型下本就无解。
- **证据**：`node tauri-shell/verify/verify_bug1085_watermark_verdict.cjs --static-only --teeth` = **25/25 PASS + 1 SKIP**（C 真机门因 daemon 未起未跑）；方向变化：A4/A15 由 FAIL 转 PASS，T9 改为「装回文件域过滤必 FAIL」。`check-docs.py --changed-only docs/design/specs/feature-media-sources.md` 回到存量 8 FAIL / 18 WARN，新增文档 C7 零 FAIL。真机 CDP 待用户起 dev 栈后补验。
- **请求**：请按编号签收 BUG-1198（OK / NG）。NG 请指出具体是哪一条：文件域零入口的判定、媒体库工具条归属、还是判据改法。

## 三、回执方式

- 回 `BUG-1224 OK`（可多条）⇒ 若你说「批量确认」，我方走 §零 的批量会话，在对应 git-bug 写确认评论、去 `WAIT:ASYNC`，按编号关闭；不是批量会话时只记录回复，不擅自关。
- 回 `BUG-1227 NG：只显示命中集号，不要剧名前缀` ⇒ 我方写 NG 评论、退回 OPEN、追加复报；**不改判据**，等新裁定。
- BUG-1198 已按 M16 纠正规格与判据（25/25 PASS），请按编号 OK / NG 签收；NG 请写明具体条目。

## 四、BUG-1230 后端实现（新增待确认，零前端改动）

- **现象**：BUG-1085 的自动检测分支在 2026-12-02 重新激活；用户判据为「水印长时间存在 / 字幕短期出现、原厂与第三方人工判、插件只做候选列表化」。后端原缺候选表、时间判据与裁定端点。
- **对策内容（实际改动 + 证据）**：
  - `download-engine/crates/orig-media/src/schema.rs`：新增 `media_watermark_candidate`（文字、包围盒、首末秒、跨度、覆盖率、JSON 帧序列、裁定人/时间、verdict）与 `(item_id, span_sec DESC)` 索引；登记进 `MEDIA_RUNTIME_TABLES`，**不进** `MEDIA_TABLES` 历史迁移清单。
  - `orig-media/src/routes.rs`：新增常量 `T_min=30s` / `C_min=0.6` / `MIN_TEXT_LEN=2`、纯函数 `watermark_span()` 与 `watermark_candidate_admits()`、6 个时间判据单测；新增候选列表 GET、检测 POST 骨架、人工裁定 PATCH、忽略 DELETE 四个 handler。PATCH 校验 0/1/2 后**同事务**写候选表与 `media_item.watermarkVerdict`，写后广播 `MediaChanged`；DELETE 用候选表独立态 3（IMPL-1）表示忽略，不写 item、不进筛选；检测端点纯读 manifest 后以 `watermark-ocr-engine-unavailable` 503 明确报错，不静默空候选、不 spawn ffmpeg。
  - `orig-daemon/src/routes.rs`：注册上述四个端点。
  - 规格先行：`docs/design/specs/feature-watermark-candidate-backend.md`（含 `## 讨论节点台账`）；前端仅更新评估档 `watermark-candidate-frontend-assessment-2026-12-02.md` 的操作语义，**未改任何前端代码**。
- **判据**：`node tauri-shell/verify/verify_bug1230_watermark_candidate_backend.cjs --teeth` **29/29 PASS**（17 常态 + 12 组反向变异全红）；`cargo check -p orig-media -p orig-daemon` PASS。`cargo test --lib watermark_candidate_tests` 被**存量** `media.rs:14681 EpisodeEdit` 缺 `poster_frame_index` 编译错误阻断，`git diff -- media.rs` 为空，非本轮改动；时间判据由 6 个单测源码 + teeth 静态证伪覆盖。
- **判定**：☐ OK ☐ NG。NG 请写明是「时间判据阈值 / 忽略态与三态关系 / PATCH 写 item 口径 / 检测端点 503 文案」哪一条。
- **未闭合项（不是黑洞，是明确下一步）**：OCR 引擎路线 A（插件回环）/ B（内嵌库）/ C（夹具注入）仍待拍板；当前按 C 的边界只落骨架 + 明确 503。用户选 A 则扩 `PluginManifest.provides` 与后端回环调用契约；选 B 则引入 OCR 依赖并接 `detect` 端点；两种情况下候选表、时间判据、PATCH/DELETE 契约均可直接复用。
- **git-bug 回填状态**：已通过 webui GraphQL 写回 BUG-1230（`2327de3`）评论；2026-12-02 异步清理后标签为 `WAIT:ASYNC,stage:完成`，`stage:记录` 已移除，状态仍 `OPEN`，按编号等批量会话 OK/NG，不关闭。

## 五、2026-12-02 深夜新报 4 条（建档 + 页面定位，零产品代码改动）

| BUG | 页面 · 控件定位 | 现象 | 已查明根因 / 裁定 | 当前 stage | 判定 |
|---|---|---|---|---|---|
| BUG-1237 (`a0e72d8`) | 全局 toast `daemon.autoRestarted`；shell trace `[daemon_report] stale` | 没停引擎却弹「下载引擎曾意外中断，已自动恢复」 | 真恢复事件，非 watchdog 误报；`ensure_daemon`（`lib.rs:685-701`）只读 `owner` 漏读 `stale`，启动期 `stale=true` 仍复用旧 daemon（19786），约 924s 后失联才拉起 19788 | `stage:分析` | 待方案评审，不进 OK |
| BUG-1238 (`bbccd02`) | 媒体库详情 · 浏览图生成面板 `preview-frames-dialog` / `preview-frames-reason` | 说明中英混搭、内容重复、逻辑混乱；「未生成 sprite not generated yet」 | 后端 `routes.rs` 多处 `sprite not generated yet` → `SeriesDetail.tsx:2313` `e.message` 裸传 → `:5884` 直渲染，绕过已有 i18n `media.previewFrames.notGenerated`；`openHint` 重复挂两处 | `stage:分析` | 待方案评审，不进 OK |
| BUG-1239 (`f61b8fc`) | 设置 · 通用 · 语言卡片 `SettingsPanel.tsx:3573-3590` | 配置只有中英切换，没有列表多语言切换 | **用户裁定读法 A＋三组语种都要（合并去重 12）＋英语为基础（只做翻译源、默认仍中文）**。已落地：10 个新语言包（ja/ko/zh-TW/de/fr/es/ru/zh-HK/th/vi）、`REFERENCE=en-US`、`detectLanguage` 精确匹配+繁简分流、`LANGUAGE_LABELS` 12 语种。规格 `locale-expansion-12.md`；判据 `verify_bug1239_locale_detection.cjs` 22/22 + i18n 门禁 12 locales/2105 keys + tsc exit 0 | `stage:验证` | 真机切 12 语种 GUI 终验交用户；**骨架中间态**：17 核心词真译、其余暂继承英语，补译只改 JSON 值 |
| BUG-1236 (`0c93ae9`) | 媒体库详情 · 更换主图弹窗四行工具/菜单 | 仍然 4 行工具+菜单 | **用户二次报障「完全没法点，不是点了没反应」**。真因：photo 候选 `disabled` 退化为 `!ready`，靠 `<img onLoad>` 回填，缩略图加载失败即永久禁点。已修 `SeriesDetail.tsx`：`blocked` 只由 coverSaving / previewBusy&&canGenerate / isVideo&&failed 决定，photo 可点性与加载状态解耦；判据 A2/A3 同步修（旧判据把 bug 固化成"正确"）+ C3 装回 photo 门槛必红。`verify_bug1236_cover_pick.cjs --static-only --teeth` 8/8 + tsc exit 0 | `stage:验证`+`WAIT:USER` | 真栈 B 段（写库/画面变化/重开持久）因 dev 栈未起 SKIP，交用户 dev 栈终验；**4 行工具+菜单 ≤2 行收敛仍未做**，属首报第 4 项另案 |

> 4 条的处理节奏：1237/1238 停在 `stage:分析`（待方案评审）；1236/1239 已实修推进 `stage:验证`（真机终验交用户）。`bug_reopen_ng.py`（单条 NG 退回）/ `bug_comment.py`（纯追加评论）/ `bug_search.py`（全量查重）/ `gen_locale_skeleton.py`（语种骨架）已落 `scripts/` 与 `.workbuddy-ai/`，均带反向自测。1236 的 4 行工具+菜单收敛（≤2 行）尚未实施，是明确的下一步，不是黑洞。

> 未列入本清单的历史项（BUG-1213 进度语义、BUG-1217 P1/P2、BUG-1218 P1–P5）属于未完成工作，不是「fixed 待确认」，需另开执行轮次，本轮不动。

## 六、2026-12-03 五条新报（3 新档 + 1 NG 复报 + 1 评估）

> 用户原话：「1. 继续评估Telegram插件和Telegram · 参考插件（对照），插件化需要做的修改。
> 2. dev测试流程有问题，整体规则需要重新评估修正。dev是你测试负责的任务，bin才是我验收的，
> 编译都是你负责。这是任务职责不允许越权，我不编译。3. 坏图，无法加载的图没有保底回退。
> 4. 生成浏览图 脱裤子放屁式说明仍然存在…『未生成 未生成浏览图』二次说明。
> 5. 更换主图 逻辑问题最严重…4栏冗余设计仍然存在…3栏位置更是1个按钮占了一行。」

| BUG | 页面 · 控件定位 | 现象 | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1236 (`0c93ae9`) **第四次 NG** | 媒体库详情 · 更换主图弹窗 `series-cover-picker` | 4 栏冗余 + 「这个好了那个坏」死循环 | 删受体切换行（入口即受体，标题写明）；四行收口为一行 `series-cover-toolbar`；搜索框只在「其他图片」层；`ownImageIds` 补 `ep.itemId` 排除本剧视频；后端归属改 `COALESCE(挂图, 视频)`；新增「本层只有当前图」切层引导 | `verify_bug1236_cover_pick.cjs` 静态+牙齿 17/17、真栈 27/27（含 B9a–B9e 本集主图入口独立写库）；`cargo check` PASS | `stage:验证`+`WAIT:USER` |
| BUG-1242 (`4cf7da7`) | 生成图面板 `preview-frames-status`/`-reason`；换图 hint；共享设置 hint | 「未生成 未生成浏览图」二次说明，项目大量存在 | `REDUNDANT_REASON_KEYS` 状态同义 reason 不渲染；`coverPickHint`/空态/`share.saveHint` 去掉复述 UI 的句子（12 语种）；规则 `dev.md §7.6` | `check-copy-redundancy.py` 常态 OK、`--self-test` 9/9（三组反向必红） | `stage:验证` |
| BUG-1243 (`ac3d1a7`) | 媒体库卡片 `series-card`、剧集列表、条目详情 | 坏图裸露浏览器破图 ICON | `CoverImage` 内置失败占位（按 kind 给图标）+ `src` 变化复位；`EpisodeList`/`ItemDetailDialog` 改用 `CoverImage` | `verify_bug1243_image_fallback.cjs` 静态+牙齿 11/11、真栈 8/8（注入 404 必现占位） | `stage:验证` |
| BUG-1244 (`ed2739e`) | 规则层（无 UI） | dev 栈启动/编译/真栈验证被写成用户职责 | `bug-lifecycle.md` 边界纪律第 0 条 + B 类改名「bin UAT」；`bug-flow-standard.md` 介入点② 改「bin 验收」+「不起 dev、不编译」；`AGENTS.md` 写用户原话；其余 4 档 `dev/bin 验收`→`bin/ 验收` | `check-dev-bin-boundary.py` 常态 OK、`--self-test` 7/7 | `stage:验证` |
| BUG-1245 (`d8f808f`) | 设置 · 插件（内置 Telegram vs tg-ref）；插件页布局（追加） | ①插件化未达功能对等；②**插件页界面布局「完全不可用」**（追加） | ①评估档：35 vs 8 端点差异矩阵；宿主需补 H1 mutate / H2 queue / H3 session / H4 事件 / H5 返回栈；P0–P3 改造清单。②§七：真栈实测 L1 封面区无条件渲染（tg-ref 卡 232×366 中 220px 是 `▣` 空洞）/ L2 card 布局绕过列类型渲染器（时间渲染成 1795420990）/ L3 元信息 10px + `pinned` 直出布尔 / L4 加载态与空态同现 / L5 drill 页混进一级页签且无返回 / L6 空态不区分服务未运行；对策 = 下沉 P1–P7 宿主原语，不做单点修复 | ①评估档 §一–§六；②同档 §七 + 探针 `_probe_bug1245_plugin_layout.cjs`（4 张真栈截图 + 几何 JSON）；判据 C1–C8（L0 可先绿 C1–C4/C7/C8） | `stage:方案评审`（待拍板：P0 顺序 / H1 权限边界 / 布局是否按 L0→L3 顺序） |

> **职责纠偏（BUG-1244 的直接后果）**：本轮 dev 栈 5180 已由 AI 自起并跑完真栈 CDP（27/27 + 8/8），
> 不再把「起 dev / 编译 / 看 5180」写给你。你只需在 `bin/` 上验收观感。


## 七、2026-12-03 傍晚媒体库五条（用户口述，已查重建档）

> 用户原话：「你说的缺陷有一个核心问题。我说过数据唯一性，你这个缺陷就是违反的最好例子。
> 这个稍后处理，这些先入 BUG。先处理媒体库问题，视频重复，异常，花絮等视频无法浏览.
> 水印功能没有等等问题。然后我确认下 bin。」
> 查重结论：相关历史条目 BUG-309 / 703 / 1121 / 625 / 787 / 854 / 883 / 1080 / 1085 / 1184 / 1198 / 1230 / 358 / 1163 **全部 CLOSED**，本批为复报/回归，不是重复建号。全部走 `gb_create.py` 自动编号。

| BUG | 页面 · 控件定位 | 现象（真栈实测） | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1246 (`d95316f`) | daemon `/api/config` `plugins[].running`；插件页空态、底栏插件灯；TG 启动态 | ①首报：tg-ref 报 `running:false` 而 19831 `/health` 200 且能拉 538 条。②**22:21:54 复报启动失败**：用户诊断串 `on_error / running=false / port=19789 / lastError:-`；日志证实孤儿 daemon@19788+tg@19787 占位且 `/health` 不应答 → 新 daemon@19786 迁移 19789，启动窗口 `running` 未回写；同期 10 条 session 失败未进 `lastError`。调查时 19789 已健康、`running=true` | **用户裁定稍后处理**：同一事实三处真相源（注册表 running / 插件 health / 端口占用），必须收敛为单一真相源，其余只是投影；复报追加诊断可见性（启动失败必须留可读原因）与 BUG-1252 状态端点一起收口 | kill/拉起后 `running` 与 `/health` 有界一致；注入假 `running=true` 而进程不存在界面仍须显示未运行；启动窗口 session 失败必须写入 `lastError` | `stage:分析`（复报调查完成，待用户签收） |
| BUG-1247 (`e9afb95`) | 媒体库卡片墙 / 剧集详情 · 视频条目 | 按 `(title,size,duration)` 分组 **39 组重复、多 46 条**；最大组「有五个姐姐的我2」4 条来自两个聊天，3 条有字节 ⇒ 真占盘；`(source,ref)` 重复 0 组 ⇒ 同字节换 ref 重复入库 | 以内容 hash / 字节位置为唯一身份（`cache::resolve_item_path`），命中挂别名不建新条目；存量一次性对账归并，保留有字节者 | 归组后只剩 1 条；同 hash 不同 ref 插入必须被拒/归为别名 | `stage:记录` |
| BUG-1248 (`d548ee4`) | `/api/media/items` 空标题条目；水印字段 | `id=2722` 空标题 `kind=file` `ref=0:0` 无字节；3 条 `watermarkVerdict=2` 却 `hasWatermark=false`（3669/3390/3130），同内容判定还跨归档态分裂 | 明确 `has_watermark` 与 `watermark_verdict` 唯一真源关系；`ref=0:0` 空标题无字节实体不得进媒体库列表 | 列表无 `0:0` 空实体；注入 verdict=2+hasWatermark=false 必被拒/归一 | `stage:记录` |
| BUG-1249 (`16f9429`) | 剧集详情 · 正片列表 /「其他影像」桶；媒体库 contentType 筛选 | `contentType` 仅 main=2231 / pt=2 / omake=1；有字节的 omake item 1938 所在剧集 951 只有 1 集且就是 omake ⇒ 正片列表空；pt item 2746 不在剧集 1124 的 15 集里 | 非正片不得从浏览路径消失：一等入口直达播放器，或媒体库默认包含全部并显式标类型；整剧只有 omake 时也须可播 | series 951 详情不切筛选即可播 1938；隐藏 extra 桶必判红 | `stage:记录` |
| BUG-1250 (`938cf6d`) | 媒体库详情 · 来源行水印裁定；`MediaLibraryPanel` 筛选 | `hasWatermark=true` **0/2234**，`watermarkVerdict` 1=0 条、2=3 条；前端仅 `ItemEditDialog` 下拉 + `FileListView` 只读徽标，日常浏览路径摸不到 | 裁定入口下沉到媒体库详情/来源行；候选检测结果必须给出可确认/驳回动作；与 BUG-1248 分别跟踪「功能可达性」与「字段矛盾」 | 有字节视频详情可见 verdict 且可改，改后筛选结果变化；移除入口必判红 | `stage:记录` |

> 处置顺序（用户指定）：**媒体库优先**（1247/1248/1249/1250），BUG-1246 稍后。本轮先出 bin 供用户确认。

## 八、2026-12-03 TG 数据流三问（1 新档 + 2 评估）

> 用户原话：「TG插件的. 数据获取还是有问题. 理想中的应该是,打开->显示内容->更新->注入新数据.
> 另外收集规则和收集历史能不能评估下,是否需要优化. 收集规则里面就显示有更新的. 历史里面显示全部.
> 这样都不需要完成按钮了. 有更新就显示,没更新就不显示.
> 3. 监控频道 里面数量一直在加会不会爆炸? 要不要优化下?」
> 查重：相关历史 BUG-038 / 520 / 911 / 1175 / 1084 / 475 全 CLOSED，本批是复报 + 新评估。

| BUG / 议题 | 页面 · 控件定位 | 现象 / 实测 | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1251 (`ed40284`) | 内置 Telegram 面板 · 打开即拉数 | CDP 实测 15 次请求中 3 次 8 秒内悬挂；dialogs/channels/folders/cache tasks 各重复 2–4 次 | 打开只读本地快照 → 显示 → 单一「更新」入口拉有界增量 → `upsert_message` 幂等注入并推进 `sync_cursor`；禁止打开即 sync | C1 四端点各 1 次请求；C2 零悬挂；C3 同 `(channel_id,message_id)` 注入两次仍一行；C4 重开不重拉 | `stage:记录` |
| 议题② 收集规则 / 历史分层 | TG 左栏收集规则节、顶栏 `tg-history-menu` | 35 条规则中 `newHits>0` 仅 8 条、`doneAt>0` 仅 1 条；历史当前只显示 1 条 done | **采纳**：活动只看 `newHits>0`（35→8），历史看全量 35 且带状态列。**不采纳原样删「完成」**：它是停止监听控制态，删掉 34 条规则永久监听；改为「停止监听」保留动作 | 活动行数 = newHits>0 数；历史行数 = 全量；停止后不再增长、可重新监听 | 评估档 §四（待用户拍板是否接受改名） |
| 议题③ 监控频道增长 | 顶栏 `tg-monitor-menu` / 频道 `newCount` 徽标 | 11 个频道（用户手动加，无自动增生）；`newCount` 最大 42584、合计约 96289，只增不减 | 条数不会爆炸；计数会。游标唯一真源 + `newCount` 改派生/注入后清零；同步批上限 200；徽标 9999+ 封顶；30 天闲置提供「暂停监控」不删频道 | 7 天 newCount 不单调增长；单批 ≤200；徽标宽度不随位数增长 | 评估档 §五（待用户拍板 N=200 与实施顺序） |

> **M9 推翻（2026-12-03 21:48）**：表中「议题② 收集规则 / 历史分层」的「活动只看 `newHits>0`」已被用户 bin 验收判为功能断层并作废。真栈 35 条规则 `newHits>0` 实测 **0 条**，活动列表 100% 空态。现行口径见 §九 BUG-1257 与 `docs/design/specs/feature-tg.md §5.3`。

> 三项同属**内置 Telegram 面板**，不并入 BUG-1245 的 `tg-ref` 声明式插件布局改造；共同遵守用户「数据唯一性」裁定。
> 评估档：`docs/design/decisions/tg-data-flow-and-monitor-assessment-2026-12-03.md`（含 M1–M5 讨论节点台账）。

## 九、2026-12-03 夜间：配置边界 / 性能债 / WM4 / 重叠 / 状态断层

> 本段只登记已发生的事实与当前阶段，不替用户签收。`fixed` ≠ `closed`，所有条目仍 OPEN 等用户按编号验收。

| BUG | 页面 · 控件定位 | 现象（真栈 / 源码实测） | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1252 (`01b6e2c`) | daemon `/api/config`；`plugins[]` | `/api/config` 首次同步跑 ffmpeg/yt-dlp 探测约 2.5s，超过 dev 探活 1.5s 超时；`plugins[].running` 与真实进程不一致（BUG-1246 同源） | **用户裁定**：`/api/config` 只管配置不管状态；`plugins[]` 保留但只留配置/安装事实，运行字段移出。决策档 `config-status-boundary-2026-12-03.md` M1–M4。当前探活调宽只是过渡措施，不是修复 | 配置端点零状态字段；探活不再依赖二进制探测 | `stage:记录`（代码未实施） |
| BUG-1253 (`5130c42`) | `/api/tg/monitor/filters` | 单次 8.7–19.8s：35 条规则逐条两次前导通配 LIKE 全表 COUNT | `store.rs::list_filters()` 改 3 次查询 + 内存聚合；新增 `ascii_fold()` 复现 SQLite ASCII-only LIKE；旧 `count_filter_hits/new_hits` 删除；旧 SQL 原式搬进单测对照 | Rust 21/21 + 对照单测；真栈 filters 不再拖首屏；口径漂移必红 | `stage:验证`（用户 bin 待签收） |
| BUG-1254 (`0aed19d`) | 剧集详情 · 主源/备用源标记入口 | 写死「标为第三方脏水印」单按钮，缺多配置功能标记（WM4） | 用户拍板「完整多配置功能标记」：复用 `media_tag` 不另建表；新组件 `SourceFunctionMarks` 主备共用，三态 + 自定义 tag；verdict 与 tag 两条写入路径正交 | `verify_bug1254_wm4_function_marks.cjs` 16/16；BUG-1184 判据迁移；真栈正交复核 | `stage:完成`（用户 bin 待签收） |
| BUG-1255 (`bf6a069`) | 剧集详情 · 分集行 | `episode-prefer-download` 嵌在 `episode-pick` 的 `<button>` 内，HTML 非法嵌套 + React hydration warning；非本轮 diff 引入 | 已建档，判据 B17 显式豁免并引用编号；真正修复后须移除豁免并补牙齿 | 移除 B17 豁免后判据仍全绿 | `stage:记录`（未修） |
| BUG-1256 (`0485673`) | TG 收集规则行 ·「已读」徽标 / 动作层 | 用户 bin 复报「重叠好几个版本还没解决」，明确答「重启了新 bin 仍重叠」。首轮 `d2943b23` 靠 CSS `:hover` + React `active` 同步做 opacity 让位，Chromium CDP 11/11 过但 WebView2 实跑仍重叠 | **二轮改几何隔离**：「已读」徽标移到标题文本区前缀 `inline-flex`，与右端动作层物理不相交，不依赖 hover/transition 时序。判据改口径：静态 A1–A3 + teeth（装回右端必红）；真栈各态断言矩形永不相交 | `verify_bug1256_read_badge.cjs --teeth` 4/4；`verify_bug1256_live_overlap.cjs` 11/11 | `stage:分析`（复报退回，用户 bin 待签收） |
| BUG-1257 (`da54385`) | TG 左栏收集规则 / 历史弹层行 | 用户原话「这是收集规则的收起，不是清除…所有见监听点无法查看=完全破坏无效」「功能是状态…功能断层了」。真栈 35 条规则 `newHits>0` **0 条** ⇒ 活动列表 100% 空态；历史行只有「重新监听」按钮、点不进命中 | **M9 推翻 M2/M3**：`newHits=0`/`doneAt>0` 是状态不是清除条件；全量规则常驻 + 三态徽标（新增 `tg-filter-listening-badge`），`readFilterIds` 只作视觉反馈；历史行 `role=button` 可点开进命中工作台 | `verify_bug1257_filter_state_not_clear.cjs` 静态 S1–S7 + teeth 4 + 真栈 R1–R6 共 13/13 | `stage:完成`（用户 bin 待签收） |

> BUG-1256 与 BUG-1257 同批交付：提交 `cbcde32b`（功能）+ `00ace893`（文档同步），bin 三件套 22:17:43 重出，`check-delivery.py` PASS。
> 截图证据 `.bugs/BUG-1256/shot-reopen-2026-12-03.png`、`.bugs/BUG-1257/shot-2026-12-03.png`。

## 十、2026-12-04 凌晨：回退链复报与冻结扩面

> 本段只登记已发生事实与当前阶段，不替用户签收；`fixed` ≠ `closed`。三条新报障均发生在 BUG-1265 冻结令交付 bin（02:36 `dc166adc`）之后。

| BUG | 页面 · 控件定位 | 现象（源码 / 真栈实测） | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1268 (`b86fe50`) | 媒体库剧集封面 / 换图器「选择图片」 | 雪碧图生成后 `persist_browse_poster()` 把中间帧写 `media_item.poster`；无 `cover_item_id` 时 `list_series_filtered()` 取该 `poster` 当剧集封面；换图候选只列 `media_item` 实体，data-URI 浏览图不是实体 ⇒ 看不见也选不到 | 未改代码。字段双语义（浏览缓存 / 用户封面）需规格先行；决策档 `regression-freeze-expansion-2026-12-04.md` M2 | 候选列表必须解释并覆盖当前实际封面来源；派生浏览图不得静默改写 `cover_item_id`；装回旧行为必红 | `stage:记录`（待规格） |
| BUG-1269 (`5f358e1`) | TG 收藏（Saved Messages）· t.me 链接卡 | `GET /api/tg/link` 真栈 200 且解出 album；`LinkEmbeds` 的 `缓存入库/整组入库` 接线在且 `dc166adc` 未碰；自动归档 `has_media=false` 纯链接不入队（BUG-726 起） | 未改代码。先分清 A 自动透传缺失 / B 手动按钮失效；需用户补一条「自动还是点击」事实 | A：只入队预览解出的媒体成员，不得入队链接消息本身；B：点击必须捕获唯一入队端点与任务 id；两者都要 presence + absence + 牙齿 | `stage:记录`（待事实） |
| BUG-1270 (`9230fbe`) | 下载行 ·「入库中」/ 取消 / 删除 | `TaskRow.tsx` 头部 `items-start`，徽标在标题行 `items-center`，动作按钮在右侧块 `items-center`，垂直上下文不同 ⇒ 三枚不在同一基线；截图 `.bugs/BUG-1270/shot-2026-12-04-01.png` | 未改代码。只动 `TaskRow.tsx`，把徽标并入同一视觉动作行；禁用 CSS 位移硬凑 | CDP 量徽标与首枚动作按钮中心 Y 差 ≤ 2px；引擎行 / TG 行 / 长标题各测；装回旧结构必红 | `stage:记录`（待规格） |

> 治理：BUG-1265（`1d824f0`）已追加复报评论，冻结范围从「跨模块搬移」扩到「跨语义复用字段 / 同骨架多对齐容器」；判据最小集新增「同域既有能力 presence」；上一提交触及域再出新 BUG 时先 revert 再修。决策档 `docs/design/decisions/regression-freeze-expansion-2026-12-04.md`（M1–M5，draft，待用户按编号确认扩面）。

## 十一、2026-12-04 04:04：功能标记高度 / 标记与标签混层 / 状态重复显示

> 本段只登记已发生事实与当前阶段，不替用户签收；`fixed` ≠ `closed`。三项均来自用户 04:04 截图与原话「标记按钮违规看不出来吗?」「标记和标签没关系」「状态多处显示…脱裤子放屁」。截图 `.bugs/BUG-1271/shot-2026-12-04-01.png`、`.bugs/BUG-1273/shot-2026-12-04-01.png`。本批提交 `6b1ce60d`（LF-only）。
>
> **NG 回填**：1272 原「待选 A/B」与 1273 原 `stage:完成` 均被用户二次 NG 推翻。1272 原话「标记 和标签 没有任何关系!!! 说了多少遍了,还在往里面怼标签! NG」⇒ WM9 彻底拆开标记与标签；1273 原话「收集规则 中的全部都是监听中的,这是常识需要你加一个按钮吗? 还在进行脱裤子放屁开发! NG」⇒ M11 默认监听态零文字。两条已按 NG 重做代码/规格/判据，git-bug 分别退回 `stage:分析` 与 `WAIT:USER,stage:分析`，不自动 close。

| BUG | 页面 · 控件定位 | 现象（源码 / 真栈实测） | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1271 (`d622fe3`) | 媒体库剧集详情 · 来源行「功能标记」触发按钮 | `SourceFunctionMarks.tsx` 触发按钮单独写 `min-h-9 px-2 py-1 text-[12px]`，截图量得 36px；同排「在 TG 中查看 / 在浏览器打开」21px | 已改触发按钮为同排 token `px-1.5 py-0.5 text-[10px]`；三态只改配色不改几何；规格 WM8 撤销「本组件 ≥36px」例外 | `verify_bug1254_wm4_function_marks.cjs --teeth --ui`：S9 静态 token + 浏览器内装回 36px 必红；D1/D2 真渲染量 `getBoundingClientRect().height` 差 ≤2px（series 956）→ 19 PASS / 0 FAIL | `stage:完成`（fixed，待用户 bin 验收） |
| BUG-1272 (`dbee57b`) | 媒体库剧集详情 · 来源行「功能标记」浮层 | 功能标记（verdict 三态）与自定义 tag 混在同一浮层，保存语义混乱；二者无语义关系。用户二次 NG「标记 和标签 没有任何关系!!! 说了多少遍了,还在往里面怼标签! NG」 | WM9 推翻 WM7 同入口范围：`SourceFunctionMarks.tsx` 删除全部标签 imports/state/effect/UI/写入，浮层只保留三态 verdict → `PATCH watermarkVerdict`；标签编辑仍在 `ItemEditDialog` / `SeriesEditPanel` 独立入口；`episode-source-tags-apply` 标退役 | `verify_bug1254 --teeth` 11 PASS（S3 零标签 + S10 独立入口 + 两组装回必红）；`verify_bug1264` 23 PASS；`verify_bug1266` 真栈 8 PASS（PATCH body 只含 verdict、落库跟随、浮层零标签控件） | `stage:分析`（NG 退回重做，fixed，待用户 bin 验收） |
| BUG-1273 (`3b37d5b`) | Telegram 插件 · 收集规则列表 / 历史弹层 | 活动行有「监听中 / 有更新 / 已停止」胶囊，历史行同屏再把同一状态渲染一次；用户二次 NG「收集规则 中的全部都是监听中的,这是常识需要你加一个按钮吗? 还在进行脱裤子放屁开发! NG」——M10 只删历史重复还不够，活动行默认监听态也是冗余复述 | M11：活动行只显示异常态 `有更新 N` / `已停止`；`newHits=0 && doneAt=0` 时只保留 `data-status="listening"`，零文字徽标、零按钮；M9 全量常驻不动；历史行 M10 去重保持 | `verify_bug1257 --teeth` 15 PASS（S9 + T6 装回默认监听徽标必红）；真栈 17 PASS（R8 活动行零默认监听徽标） | `WAIT:USER,stage:分析`（NG 退回重做，fixed，待用户 bin 验收） |

## 十二、2026-12-04 16:46：标记自定义缺失（推翻复用 media_tag）/ 状态徽标几何割裂

> 用户 16:46 三条 + 16:48 一条数据层裁定。只登记事实，不替用户签收；`fixed` ≠ `closed`。

| BUG | 页面 · 控件定位 | 现象 | 对策内容 | 判据 | 当前 stage |
|---|---|---|---|---|---|
| BUG-1274 (`e5a652b`) | 媒体库 · 剧集详情 · 来源行功能标记浮层 | 浮层只有「原厂 / 脏 / 清除」两枚可选预设，无输入框、无自定义标记列表、无已挂显示；三枚按钮 36px/12px、总宽 270px > 内容宽 240px 必换行。用户原话「标记自定义呢? 输入->列表->显示,现在列表只有2个,而且按钮排版大得离谱」；16:48 裁定「（复用 media_tag，不另建表）这是错误的. 完全不一样的功能需求」 | WM10 推翻 WM4「复用 media_tag」：新建独立表 `media_mark` + `media_item_mark` 与 5 个端点；浮层三段（判定三态 / 标记输入 / 标记列表 + chips），按钮 h-7(28px)/11px；与 `media_tag` 零共享。规格 `feature-watermark-function-marks.md` §4.3 | `verify_bug1274_marks_custom.cjs --teeth` 11 PASS；`--live` 真栈 14 PASS（输入→列表→勾选→落库→标签入口不可见→重开保持→28px） | `stage:分析`（fixed，待用户 bin 验收） |
| BUG-1275 (`4a06798`) | Telegram · 收集规则活动行 | M11 删默认「监听中」后，「已停止」仍在且与「有更新」几何不一致（12px vs 11px、配色体系不同）；用户原话「「监听中」没了,已停止还在…现在连样式的割裂了,这是规则还是流程的问题?」 | 新建 `docs/standards/status-presentation.md`：同列同几何 / 默认态零视觉重量 / 异常态只换色与文字 / 状态只表达一次；`TgPanel.tsx` 两枚徽标统一 11px + py-0.5 + leading-4 + rounded-md | `verify_bug1275_status_geometry.cjs --teeth` 8 PASS；`--live` 真栈 6 PASS（fontSize 11px、高度差 ≤2px） | `stage:分析`（fixed，待用户 bin 验收） |

## 十三、2026-12-10 17:20：AGENTS.md 结构失序（BUG-1338，文档治理）

> 用户裁定「一步到位，全部修复」。只登记事实，不替用户签收；`fixed` ≠ `closed`。提交 `8ef6562b`（LF-only）。

| BUG | 对象 · 位置 | 现象 | 对策内容 | 判据 | 修复前 | 修复后 | 当前 stage |
| --- | --- | --- | --- | --- | --- | --- |
| BUG-1338 (`42f9a7d`) | 仓库根 `AGENTS.md` + `docs/README.md §一` | 423 行/3.0 万字；必读第 5 项 `docs/bugs/README.md` 已不存在；`§3`「一缺陷一 md」与 `§3.1`「新缺陷不建 md」互斥；「840 份 md 档继续维护」实际 0 份；crate 列 4 个实际 9 个；根白名单 4 项实际 5 项；`§7` 把已空转的 `check-bugs.py` 标为必需闸门 | 重写为 0–8 九节入口契约（423→140 行 / 30,107→7,547 字，最长行 196）；细则搬迁 5 份（`docs/standards/gates.md`、`docs/rules/gitbug-ops.md`、`docs/rules/git-recovery.md`、`docs/rules/bug-evidence.md`、`docs/incidents/INC-003-gitbug-orphan-lock.md`）；`docs/README.md` 必读集 5→4；新增 `check-docs.py C8` + `verify_doc_first.py V10a–d` | `verify_doc_first.py` 13/13 PASS（C8 三个反例各自必红 + 一个正例零报错）；`check-docs.py` C8 零 FAIL、C3 已转绿；`check-pollution.sh` PASS；`check-bug-create.py --self-test` 4/4 PASS | OK | `stage:完成`（待用户 bin/文档验收） |

## 十四、2026-12-10 17:55：检查清单可勾选化（BUG-1339，缺陷治理）

> 用户三条裁定：① 清单必须可勾选（确认前/确认后双态 + OK/NG 双向 + NG 出口 + 全绿异常）；② 待拍板按 A；③ 规则同步升级防 AGENTS 再被破坏。只登记事实，不替用户签收。

| BUG | 对象 · 位置 | 现象 | 对策内容 | 判据 | 修复前 | 修复后 | 当前 stage |
| --- | --- | --- | --- | --- | --- | --- |
| BUG-1339 (`1045956`) | `scripts/bug_create.py::validate_checklist` + git-bug 实体正文 + `docs/bugs/CONFIRM.md` | 清单只有四列、无判定列，能写不能勾；无「确认前/确认后」双态，AI 自检与用户验收混同；无 NG 分支要求与出口，也无全绿守卫。实测 1340 条实体中判定行 0、旧口径不可判定行 20 | 版本化校验：`number≥1339` 要求 `确认前/确认后/证据` 三列 + 三态勾选（`未判`/`☑OK`/`☑NG`），`确认后` 建档必须未判、`☑OK` 必带证据、`☑NG` 必须在 `## 限制与 NG` 给出口；新增 `bug_checklist_audit.py`（≥100 判定行且 NG=0 判 ANOMALY 退出 1，并报旧口径覆盖率）；`check_bug_content` V9 走版本化 + T37–T39；`bug-registry.md §一·五` 落规格；`AGENTS.md §4/§8` 加判据（146 行） | `bug_checklist_audit --self-test` 9/9；`check_bug_content --self-test` 全 PASS（含 T38 自签必红、T39 NG 无出口必红）；`verify_doc_first` 14/14（V10e 退役表述必红）；`check-docs` fail=0 | OK | `stage:完成`（待用户验收） |
| BUG-1338 待拍板 A (`42f9a7d`) | `scripts/check-docs.py` 枚举 + 4 篇 `docs/design/specs/*` front-matter | 8 条存量 C1a/C1d 红：topic `architecture`/`engine`、module `engine+plugin+shell`/`engine+plugin+installer`/`engine/daemon`/`engine/tg + engine/media` 不在枚举内；`tg-range-and-precheck-index.md` 缺 decided-by/at | 按 A 扩枚举：`TOPICS` 增 `architecture`/`plugin`，`MODULES` 增 `engine+plugin`/`engine+daemon`；4 篇归一化（plugin 两篇 → `engine+plugin`；daemon → `engine+daemon`；tg-range topic→`tg`、module→`engine`）并补 `decided-by`/`decided-at`/`landed-in` | `python scripts/check-docs.py` → **fail=0**（原 8 条全清） | OK | `stage:完成`（待用户验收） |

## 十五、2026-12-10 17:30：BUG-1329 复报与预检链路四条缺陷（均未修复，待拍板/待修）

> 用户 17:19 复报：BUG-1329 方案不合理，且预检链路多处不可用。只登记事实，**没有任何代码改动**，不替用户签收。

| BUG | 对象 · 位置 | 现象 | 当前处置 | 修复前 | 修复后 |
| --- | --- | --- | --- | --- |
| BUG-1329 (`5720e06`) | `TgFilterPanel.tsx` 预检卡片「跳过入库」`tg-filter-probe-skip` | 「跳过」与勾选抢同一个 `selected` 状态位（删除 key + 写 `status=unknown`），单条/多条同构冲突；原 A/B/C 三选项被用户否决 | 已重定义：行级三态 `待定/入库/不入库`，删除「跳过入库」按钮，组行聚合；stage:方案评审，**未改代码** | 未判 |
| BUG-1340 (`915e2ce`) | `orig-watermark-detect` 插件 OCR 执行段 | `POST /watermark/detect` 实测 502 `watermark-detect-plugin-failed`（插件回 `ok=false`）；雪碧图 370s 视频首生成 66s | 待定位插件 error（宿主未透出）；先让 502 带原文 + 启动自检 tesseract/chi_sim | 未判 |
| BUG-1341 (`f037e2f`) | `TgFilterPanel.tsx` 帧渲染 + `probe_unknown_frame` | 帧仅当 `status==='ok' && dataUrl` 才出图，否则渲染裸 `?`；稀疏探测中段解不出即 `unknown + dataUrl:null` | 待改：透出 reason、`unknown` 给可读占位与「拉取该帧」动作 | 未判 |
| BUG-1342 (`229638b`) | 黑名单配置面 | 后端 `GET/POST/DELETE /api/media/watermark-blacklist` 实测 200 且可写；前端仅 `ItemEditDialog.tsx:546` 内嵌，预检与全局设置零入口，列表为空 | 待加：预检卡片入口 + 全局管理面 + 空态说明 | 未判 |

## 十六、2026-12-10 18:07：BUG-1329 二次复报 · 重新评估（状态模型冲突）

> 用户再次指出 BUG-1329 未修、方案不合理、六个问题被忽略或错改。本轮**只评估 + 回填实体，不改产品代码**；
> 工作树里另一会话的引擎改动（`orig-daemon/src/main.rs`、`orig-watermark-detect/src/main.rs`）不在本轮范围，未触碰。

| # | 用户指出 | 实读结论 | 落点 / 证据 |
|---|---|---|---|
| 1 | 单条 / 多条入库与「不入库此条」冲突 | **成立**：`selected: Set` 同时是勾选、跳过、组选、提交四方的状态源 | `TgFilterPanel.tsx:484/600/933/945/1152` |
| 2 | 水印识别仍有问题 | **成立**：detector 缺失即 503；工作树未提交改动不算修复 | `orig-media/src/routes.rs:8978`；BUG-1340 OPEN |
| 3 | 版本提示修复完成 | **未找到来源**：无文案/标签称 1329 已修，实体 OPEN + `stage:方案评审` | 需用户提供版本号 + 截图 |
| 4 | 预检生成内容图片无法查看 | **部分改善未验收**：`cd725ab8` 加了灯箱，但 1341 仍 OPEN，`dataUrl:null` 仍存在 | BUG-1341 OPEN |
| 5 | 水印标识认证无效 | **成立**：502 不产标识；候选命中只标识不写 verdict，标识不可行动 | `routes.rs:8212`；BUG-1340 OPEN |
| 6 | 黑名单配置根本没实现 | **部分成立**：后端端点已注册，UI 仅条目弹窗内嵌，预检与全局零入口 | BUG-1342 OPEN；`ItemEditDialog.tsx:546` |

**重新评估结论**：上一轮 A/B/C 与我方上一版「三态」提案均不合格 —— 后者仍双写 `selected` + `probes.status`。
新方案为**单一 `decision[key] ∈ {待定, 入库, 不入库}`**，删 `tg-filter-probe-skip`，探测只读不写决策，
组行只由成员聚合，提交集 = `decision === 入库`。依赖顺序改为 **1329 → 1341 → 1340 → 1342**（状态模型不依赖识别能力）。

| BUG | 修复前 | 修复后 | 当前 stage |
| --- | --- | --- |
| BUG-1329 (`5720e06`) | 未判（方案已 NG 退回，代码未动） | `stage:分析` |

> 待拍板：A（推荐）按单一 decision 字段重做；B 保留二态另建独立表（两处状态仍需同步，不推荐）。
> 请求：回「按 A」即先改 1329 状态模型，不动识别链；另请补「版本提示修复完成」的版本号与截图。

## 十七、2026-12-10 18:28：BUG-1329 自我审核 · 撤回三态提案

> 用户裁定「完全错误：入库/不入库之前从来没有逻辑问题，新的状态按钮引入了 NG 态」。本轮只做逻辑审核与档案纠正，**未改产品代码**。

| 审核项 | 我的错误 | 实读证据 |
|---|---|---|
| 「勾选与探测状态双写同一状态位」 | **虚构**。`probes` 只在 `TgFilterPanel.tsx:1556` 用于展示，提交集只由 `selected.has` 派生 | `:1150-1154` |
| 「原有二态模型有逻辑冲突」 | **错误**。单条与组行共用 `selected` Set，原本无冲突 | `:484/:933/:945` |
| 「三态 decision 取代 selected」 | **自相矛盾且引入 NG 态**：一面取代，一面保留勾选框 + 三态选择器，一个决策两个控件 | 我上一轮提案本身 |
| 「状态模型须排在识别修复之后」 | **多余推理**，识别失败是独立缺陷 | BUG-1340/1341/1342 |

**问题答案**：保留原有二态（`selected.has` = 入库，不勾 = 不入库）；BUG-1329 唯一真实缺陷是探测结果区「跳过入库」按钮字面像第三个入库模式。正确处置是**删除该按钮与 `skipUnitProbe`**（`TgFilterPanel.tsx:596/1604`、`TgPanel.tsx:6750`），探测区只呈现证据，勾选框独占决策。三态提案撤回，不进代码。

| BUG | 修复前 | 修复后 | 当前 stage |
| --- | --- | --- |
| BUG-1329 (`5720e06`) | 未判（三态提案已 NG 撤回，代码未动） | `stage:方案评审` |

## 十八、2026-12-10 18:47：状态判据缺失（BUG-1343，方法性缺陷）

> 用户追问错误概念的来源并要求规范化避免。已建档 BUG-1343 并落机器判据，**产品代码未改**。

| BUG | 错误概念来源 | 规范化处置 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| BUG-1343 (`3dff4f4`) | ① 以界面字面（`入库` 与 `跳过入库` 并排）反推内部有两个状态源；② 未追踪字段读取者，把仅展示的 `probes.status` 当决策状态；③ 把用户「语义冲突」报告当重新设计授权，新增第三态反而引入 NG 态；④ 既有 `interaction-change-gate.md` 闸 1/闸 2 只在文档里，没有建号拒收 | 闸 1/2 扩为四闸，新增闸 4「状态三查」（字段/写入点/读取点/提交派生）；`bug_create.py::validate_state_triad` 命中状态词汇缺表即拒收。自审结论：原二态无冲突，`selected` 是唯一提交派生源（`TgFilterPanel.tsx:1152`），`probes` 仅展示（`:1556`） | OK |

> 复测实数：`bug_create.py --self-test` 48/48（T39/T40/T41）；`check-docs.py` fail=0；`verify_doc_first.py` 14/14；`AGENTS.md` 147 行、最长 196 字。

## 十九、2026-12-10 18:55：插件页 404 与重新下载真机崩溃（两张截图已转文字）

> 截图路径：`C:/Users/godcong/.workbuddy-ai/clipboard-images/clipboard-2026-12-10T10-55-52-786Z-1d45d4a1.png`（插件页）、
> `C:/Users/godcong/.workbuddy-ai/clipboard-images/clipboard-2026-12-10T10-55-52-793Z-14513593.png`（下载详情）。
> 本轮只建档 + 取证，**未改产品代码**；另一会话的引擎未提交改动未触碰。

| BUG | 截图转文字（关键） | 实测 / 代码证据 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| BUG-1344 (`b147c1c`) | 侧栏「插件 → 水印文字检测」绿色选中；主区红字 `服务返回错误（404），请稍后重试` + `重试` | 真栈 `/api/config`：`watermark-detect` `running:true`、无 `ui` 字段；`GET /api/plugins/watermark-detect/ui` → **404** `plugin declares no declarative ui: watermark-detect`。插件在跑，是无 UI 却被列成页面 | 未判 |
| BUG-1345 (`5592fdf`) | `WinRust.exe` 行 `已完成`、`0 B`；详情 `已校验 e3b0c44298fc…`、`D:/origDown/WinRust.exe`、两枚高按钮；块区 `单块模式…`、`无源信息` | `e3b0c442…` 是空输入 SHA-256；`DownloadDetailSheet.tsx:198-212` 只凭 hash 非空判「已校验」；`redownload_one` 清零 `total/hash` 再 requeue；`Button.tsx` 默认 h-9 vs 行内 sm h-8；`verify_bug1325_redownload.cjs` 15/15 全为源码正则，零行为断言 | 未判 |

> 现有判据边界：`node tauri-shell/verify/verify_bug1325_redownload.cjs --teeth` → **15 passed / 0 failed**，但只证明源码形状，不能证明重下后文件非空、状态不抖、按钮几何一致。

## 二十、2026-12-10 19:02：检查清单 v2 四不像（BUG-1346，判据设计）

> 用户裁定「两列都没勾，到底是确认了还是没确认，是 NG 还是 OK?」——v2 把「谁确认」与「判定结果」塞进同一格，且没有整单终态。已撤回 v2，新建 v3 判据；**产品代码未改**。

| BUG | 错误设计 | v3 修正 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| BUG-1346 (`40aee6e`) | `确认前`/`确认后` 两列都写 `未判`，两格全空时既无确认信息、也无结果、也无整单结论；用户称「四不像」 | 拆为：`确认前`/`确认后` = 纯 `☐`/`☑`（谁确认）；`结果` = **单一** `OK`/`NG`/`未判`；正文 `- 清单结论:` 由逐行派生（任一 NG ⇒ NG 退回；全 OK 且全 ☑ ⇒ 已确认通过；否则待确认）。`未判` 双选项并置一律拒收 | OK |

> 复测实数：`bug_create.py --self-test` 54/54（T42–T47）；`bug_checklist_audit.py --self-test` 10/10（T10 只认结果列）；`check-docs.py` fail=0；`verify_doc_first.py` 14/14；`check_bug_content.py --self-test` 40/40。1339–1345 的 v2 正文不追溯改写，自 1346 起强制 v3。

## 二十一、2026-12-10 19:14：清单两列的正确语义（BUG-1347，v4）

> 用户拒绝了我的澄清提问，要求先做逻辑推导。逐句推出：确认前/确认后是同一检查项的修复前/修复后两个时点，各自单选 OK/NG；确认前 NG 即修复项，不需额外注明；确认后就是检查结果。签字人语义、自签禁令、独立结果列、派生结论、强制 NG 段全部是自行叠加，已删除。

| BUG | 对象 | 结论 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| BUG-1347 (`c430cbf`) | `scripts/bug_create.py::validate_checklist_v4`、`docs/rules/bug-registry.md §一·五`、`AGENTS.md §4` | v4 清单列 = `# / 分支 / 做什么 / 怎么检查 / 确认前 / 确认后 / 证据`；两列各填单一 OK/NG；不派生结论、不设 NG 段 | OK |

> 复测：`bug_create.py --self-test` 58/58（T48–T51）；`bug_checklist_audit.py --self-test` 11/11；`check-docs.py` fail=0；`verify_doc_first.py` 14/14。1337/1339/1346 正文不追溯改写。

## 二十二、2026-12-10 19:41：清单最终判据（v5，一票否决）

> 用户原话：「NG\不用看了 确认前 | 确认后 同时出现我就知道肯定不对。」不再推导，直接执行这一条。

| BUG | 判据 | 落地 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| BUG-1347 (`c430cbf`) | 同一个检查项只有一个检查结果，随阶段更新；`确认前` 与 `确认后` 同时作为列出现 ⇒ 直接 NG，不读内容 | `bug_create.py::validate_checklist` 前置一票否决；清单仅一列 `检查结果`（单一 OK/NG）；v2/v3/v4 自证用例删除；`check_bug_content.py`、`bug_checklist_audit.py` 同步 | OK |

> 复测：`bug_create.py --self-test` 49/49；`check_bug_content.py --self-test` 40/40；`bug_checklist_audit.py --self-test` 12/12；`check-docs.py` fail=0；`verify_doc_first.py` 14/14。提交 `ad957c79`。

## 二十三、2026-12-10 19:48：交付清单自身残留双列（一票否决补全）

> 用户「NG 仍然这样」指向的不是 BUG 正文，而是本文件每轮的确认表仍写 `确认前 | 确认后` 与双选项并置写法。
> 已把全部确认表合并为单列 `检查结果`（单一 `OK` / `NG` / `未判`）；表头两列并列或双选项并置，均直接判 NG。
> 机器判据：`scripts/check-docs.py::check_c9`；反向证伪：临时插入双列表头 → C9a FAIL，恢复后 fail=0。

## 二十四、2026-12-10 19:57：实体正文残留双列表（BUG-1348）

> 用户截图逐字：`确认前 | 确认后` 两列表头，三行双选项并置。前几轮只改判据与本地文档，未回写 git-bug 事实源。

| BUG | 对象 | 处置 | 修复前 | 修复后 |
|---|---|---|---|
| BUG-1348 (`049b944`) | 11 条实体正文（BUG-1329/1339–1347） | 备份全部 3130 条评论后，用 `bugEditComment` 合并双列为单列 `检查结果`；11/11 成功；回读复扫 0 条双列表 | OK |

> 门禁：`bug_create.py`（建号拒收双列）、`check-docs.py C9`（交付物拒收双列）；`check-docs.py` fail=0。

## 二十五、2026-12-10 20:04：列名语义纠正——修复前 / 修复后（BUG-1349）

> 用户裁定：「确认前 / 确认后」是**确认动作**的前后，不是修改状态描述，写成 OK / NG 勾选格违反逻辑。
> 正确列名为「修复前 / 修复后」，内容是**状态描述文字**。

| BUG | 错误 | 正确 | 检查结果 |
|---|---|---|---|
| BUG-1349 | 列名 `确认前 / 确认后`，格内 OK / NG | 列名 `修复前 / 修复后`，格内状态描述（如「无结果返回」→「命中该条」）；`确认前/后` 同时出现仍一票否决 | OK |

> 实体回写：12 条含单列 `检查结果` 的表已改为 `修复前 / 修复后` 两列状态描述；复扫旧表 0 条。
> 门禁：`bug_create.py` self-test 47/47；`check_bug_content.py` 40/40；`bug_checklist_audit.py` 12/12；`check-docs.py` fail=0。

## 二十六、2026-12-10 20:16：BUG-1344/1345 真修复（用户二次发同组截图）

> 18:55 只建档未修；20:16 用户再发同组截图。本轮**实际改代码**，不再只登记。

| BUG | 根因 | 修复落点 | 检查结果 |
|---|---|---|---|
| BUG-1344 (`b147c1c`) | `pluginNav.ts` 把 `hasService` 当页面入口；水印插件 `hasService=true / ui=undefined` ⇒ 侧栏有入口、后端必 404（实测 `plugin declares no declarative ui`） | `tauri-shell/src/shell/pluginNav.ts` 过滤器改 `p.enabled && !!p.ui`，与 `DaemonPlugin.ui` 类型注释「无 ui 不产生导航位」一致 | OK |
| BUG-1345 (`5592fdf`) a | 详情按钮无 `size` ⇒ 默认 h-9，行内 sm ⇒ h-8，差 4px | `DownloadDetailSheet.tsx` 两枚按钮加 `size="sm"` | OK |
| BUG-1345 b/c/d | `redownload_one` 清零 `total` ⇒ probe 失败回退 `total=0` ⇒ `all_done()` 对空块集恒 true ⇒ 立刻 Completed + 空哈希 `e3b0…`；详情只凭 hash 非空显示「已校验」 | `routes.rs` 重下保留原 `total`；`DownloadDetailSheet.tsx` 增 `integrityVerified`（`total_size>0` 且 hash 非 `EMPTY_SHA256`） | OK |

> 判据：`tauri-shell/verify/verify_bug1344_1345.cjs` **11 passed / 0 failed**（S1–S11）；反向证伪装回 `hasService` 或 + `clean.total=0` ⇒ **4 条必红**，恢复后 11/11。
> 编译：`cargo check -p orig-daemon -p orig-core` **Finished**（仅既有 warning）；`npx tsc --noEmit` **0 error**。未改另一会话的引擎文件。

## 二十七、2026-12-11：水印标记终局裁定 BL5（推翻 BL4 分类徽标）

> 用户连报「标记没有，一个都没实现，初始空名单没有任何名单设置过」+ 截图 `watermarkBadge : null`，随后三项拍板（#38 两处都要 / #39 标记一条、配置名单不是一条 / #40 只有脏水印标记和正常标记，哪来的新/旧标记）。

| BUG / 代号 | 修复前 | 修复后 | 检查结果 |
|---|---|---|---|
| BL4 分类徽标作标记 | TG 行靠 `by-refs` 的 `state=new/black/white/middle` 派生徽标；空名单/未检测时恒 `watermarkBadge=null`，初始界面零标记 | 行级标记唯一真源改 `watermark_verdict`（0 未标注 / 1 正常 / 2 脏水印）；入库前探测帧 OCR + 入库后 by-refs 同源，单条与组同路径；空名单也出标记 | OK |
| #40 分类语义 | new/old/黑/白/中间分类徽标 | 只显示脏水印(2)/正常(1) 两态，`tg-filter-watermark-badge` 删除，改 `tg-filter-watermark-mark` | OK |
| #39 标记 ≠ 配置 | 标记依赖名单 state | 名单三态退为候选面板配置注释；增删名单不改行级 verdict | OK |
| #38 两处识别 | 只在入库后 detect | 入库前 probe 抽样帧 OCR 出 verdict（未入库行）+ 入库后 detect 写 verdict（已入库行） | OK |

> 判据：`verify_watermark_verdict_mark.cjs` 旧实现 0/7 全红 → 实现后 teeth **13/13**（反向七组必掉）；`verify_watermark_three_state_list.cjs` T6 已 supersede，teeth **10/10**；全量水印判据（variant_merge / ocr_upsample / bug1340 / bug1310 static+teeth / plugin_entry）全绿。规格 `feature-watermark-blacklist.md` BL5 台账与 §5/§6 已收口。

## 二十八、2026-12-11：明显水印却报「未识别出水印文字」（BL7）

> 用户截图有 `2048ai.vip` / `万部短剧，免费观看` / `观看完整视频` / `TG搜：@MXvip5`，界面显示「本帧未识别出水印文字」。这不是名单/标记问题，是 OCR **识别能力 + 错误文案**问题。

| 项 | 修复前 | 修复后 | 检查结果 |
|---|---|---|---|
| 识别能力 | 4× 放大后 OCR / 放大后做亮色通行 + psm11，真实帧只回 `叶`/`4831`/`2048a!` 碎片 | 原生尺寸亮色通行（BT.601 灰度 − 局部高斯模糊，半径≈格宽/107，gain5/base100）+ psm6；原放大图仍走 psm11，两路 hits 并集 | OK（真插件 frame0 8 条候选，含 `观肴完堕砚颊` / `侧xv童p5`） |
| bbox 口径 | 两路共用 upsample | 每路 TSV 自带倍率：原图 `upsample`、亮色通行 `1` | OK |
| 噪音 | `‖` / `「` / `'_'` 等纯符号进 hits 与 probe.texts | `is_text_char` 过滤：至少 2 个字母/数字/汉字，与 media `watermark_text_key` 同口径 | OK（frame0 29→8 条） |
| 文案 | 中文「本帧未识别出水印文字」 | 中/英均改「OCR 未读出文字（**不代表无水印**，请看上方抽样帧）」 | OK（P5a/P5b） |

> 判据：`verify_watermark_brightpass_preprocess.cjs` 常态 13/13、`--teeth` 22/22（9 组反向证伪，含 BT.709 回退 / psm11 回退 / 放大图口径回退 / 倍率错位 / 删碎片过滤 / 文案回退）；插件单测 7/7；水印判据全集除需真栈 CDP 的 `verify_bug1310_pre_download_precheck` 外全绿。规格 `feature-watermark-blacklist.md` BL7 台账与 §8 已收口。

## 二十九、2026-12-11：OCR 后端换系统 OCR（BL8，tesseract 判为错引擎）

> **已被 §30 取代**：系统 OCR 实测仍缺字，用户裁定改 PP-OCRv5。本节保留为决策过程档案，不再是当前落点。

用户复报同一句文案并追问「有没有更好的 ocr 工具? 或者更好的算法和方案? 当前AI可以识别内容,但是OCR连基础的都认不出来.」

裁定：**不是参数问题，是引擎选错。** 证据（同一张带 `黄豆短剧` / `hddj41.com` 的真实 720p 帧）：

- tesseract 5 + `chi_sim+eng`：灰度 / BT.601 / 亮色通行 r2–r40（多组 gain/base）/ 暗描边 /
  Otsu / 自适应阈值 / 单通道与通道差 / 颜色距离掩膜 / 3–8 倍放大 / psm 6/7/11，**20 余种组合全部只回碎片**；
  连 8 倍放大后仍读不出，说明瓶颈是信息量 + 引擎先验。
- `Windows.Media.Ocr`（zh-Hans，语言包随系统 `%SystemRoot%\OCR\zh-cn`）：真实帧读出
  `野《剧` + `yeguodj.com` + 整行字幕；真实 5 帧雪碧图第 1/2/3/4 帧稳定给出 `野果短剧` / `yeguodj.com`。

落地：系统 OCR 作主后端（`src/winocr.rs`），tesseract 降为「系统 OCR 无结果」兜底；
行级输出（中文逐字成词，按词过滤会丢整条）、中文空格压缩、原生格尺寸送识别（放大反而掉识别率）、
无语言包/非 Windows 优雅降级。

判据：`verify_watermark_system_ocr.cjs` W1–W6 常态 6/6，`--teeth` 14/14（8 组反向必红）。
规格 `feature-watermark-blacklist.md` BL8 台账 + §9 已收口。

## 三十、2026-12-11：OCR 后端终局改 PP-OCRv5（BL8 收口）

用户裁定原话：「如果Paddle好,那就移除系统的. 测一下才能决定.」按此做真实帧对照，不按文档偏好选边。

**三引擎同帧实测**（同一张真实 720p 帧）：

| 引擎 | `野果短剧` 帧 | `黄豆短剧` 帧 |
|---|---|---|
| tesseract 5 | 碎片 | 20 余种预处理全碎片 |
| Windows.Media.Ocr | `》野《剧`（缺字） | `hddi41 工 0 m`（缺字） |
| **PP-OCRv5** | **`野果短剧` 0.98** | **`黄豆魔改短剧` + `hddj30.com`** |

**落地**：删 `src/winocr.rs`、Cargo 去 `Media_Ocr`/`windows-future`/`pollster`；新增 `src/ppocr.rs`
（det → 连通域行框 → rec → CTC 贪心 + 18383 条字典），`ort = "=2.0.0-rc.9"` 静态链接 onnxruntime，
模型 det 4.8MB + rec 16.6MB + dict 随仓库落 `download-engine/models/ppocr/`，运行时零 DLL。
`tesseract` 仅在模型不可用时兜底；两者皆无返回真错误，不静默空候选。

**第二个根因（同轮发现）**：换引擎后 384×216 雪碧图格仍把 `黄豆魔改短剧` 读成 `简豆隔改短期`。
同帧逐级实测：1920/960/768 读出原文，640 错 1 字，512 漏 1 字，384 全乱。
rec 输入高固定 48px，384 格字高只有 ~12px。故：
① 小格按整数倍放大到短边 ≥640（有界 ×6），bbox 除以倍率还原格内坐标；
② 雪碧图默认 `tile_long` 384→768（已允许档位中的最小达标档），旧 384 产物按版本键自然失效重建。

**验证**：插件单测 9/9；`verify_watermark_ppocr_engine.cjs` P1–P9 常态 9/9、`--teeth` 18/18。
真 ffmpeg q4 768 雪碧图直连真实插件 `/watermark/detect`，4/4 帧稳定给出 `黄豆魔改短剧`；
4332 真实雪碧图给出 `野果短剧` 90.2 分。规格 `feature-watermark-blacklist.md` §9 + BL8、
`feature-preview-frames.md` 默认值、`feature-watermark-ocr-runtime.md` OR8/OR9 已收口。

## 三十一、2026-12-11：入库前探测缺插件 provider（BL9）

用户第三次复报同一句文案并附更清晰截图：顶部 `黄豆魔改短剧` / `hddj42.com`，中部
`黄豆短剧` / `hddi48.com`，底部 `观看完整视频` / `TG搜：@MXvip5`。

先排除引擎：把用户那一帧直连**部署后的**插件，`--ocr-file` 七行全中，中文与域名都读对。
再打真端点 `POST /api/tg/monitor/probe`（chatId=-1002557878594, messageId=81366）：
`watermark:{ocrOk:false,reason:"watermark-ocr-engine-unavailable",texts:[],verdict:0}`。

裁定：**不是 OCR 能力问题，是宿主装配缺口**。provider 此前只注入 orig-daemon 的
AppState；`/api/tg/monitor/probe` 注册在 orig-tg 进程，那里 `watermark_detector=None`，
探测在入口就返回不可用，所以界面永远显示「OCR 未读出文字」。

落地：HTTP provider 提到 `orig-media::watermark_plugin::HttpPluginWatermarkDetector`，
daemon 与 orig-tg 共用同一实现；`data_root_from_db_path()` 从 `<root>/tg/store.db`
归一到 `<root>`，注册表仍只读 `<data_root>/plugins/plugins.toml`，选插件仍只看
`provides`，不按插件名分支。回环基址校验与超时口径沿用 daemon 原实现。

判据：`verify_probe_detector_wiring.cjs` D1–D7 常态 7/7、`--teeth` 15/15（8 组反向必红）。
规格 `feature-watermark-blacklist.md` BL9 + §10 已收口。

## 三十二、2026-12-11：水印功能面补齐（BL10，待用户按项确认）

用户对 OCR 结果回复「识别OK. 但是功能布局,功能对象有点问题,当前针对单个视频,一组有多个视频,且整个识别组件在卡片中占位太大. 还有水印在配置中的黑/白名单设置呢? 水印入是入哪里? 下次直接失败规则从哪里来? 这些都没有配置. 这些都是之前讨论确定的内容,为什么一直NG,无数次NG」。
用户三项裁定：**探测组内全部视频（推荐）** / **2,3 可以针对集做规则水印验证，设计大量视频需要优化好** / **默认折叠一行（推荐）**。

**现象与根因**：前几轮只把 OCR 能力修到可用，功能面四条缺口没落地——探测只取组内第一视频、
结果区五帧常驻撑高卡片、设置页无名单配置入口、识别文字登记硬编码 black、没有可配置的「下次跳过」规则。

**处置**：
- 组内全部 video 成员逐个探测（`PROBE_CONCURRENCY=3` 批内并发/批间串行、旧 seq 丢弃），
  verdict 取最脏、识别文字与名单态按 text 去重；单条视频行为不变。
- 主入口 `TgFilterPanel` 与副入口 `TgPanel` 的探测结果都默认折叠成一行摘要，展开后才渲染五帧与登记区。
- 设置页新增水印文字名单三态配置（增/改态/删走既有 API）；探测结果登记态可选 black/white/middle。
- 新增独立、默认关闭的 `tgSkipWatermarkHit` 规则：来源 = 探测脏 verdict 或名单黑态；按集自动去选、
  显示跳过计数与逐集标记，用户可手动勾选覆盖；名单仍是配置/提示，不推翻 BL6「黑 != 不可入库」。
  入库提交仍是「勾选 ∩ 可见」，不造不可拒绝的全局门禁。

**验收证据**：`verify_watermark_group_probe.cjs` 常态 17/17、`--teeth` 16 组反向合计 33/33；
`tsc --noEmit` 0 error；`verify_watermark_probe_recognized_texts.cjs` 12/12、
`verify_watermark_three_state_list.cjs` 6/6 无回归；五帧判据先展开再读，仍验 1:1 渲染。

**前提，不再请求确认**：「OCR 识别已可用后继续 NG」已经在 BL8/BL9 定案；本单只确认 BL10 的四项功能面增量。

**请填的确认表（只填最后一列）**：

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| A1 | 组内多个视频时，探测覆盖全部 video，而不是只探第一条；结果并成一条 verdict/文字摘要 | `verify_watermark_group_probe.cjs` A1–A3 | `OK` 或 `NG: ...` |
| A2 | 主入口和副入口的探测结果默认只占一行；点开后才显示五帧与识别文字 | `verify_watermark_group_probe.cjs` B1–B3 / `--live` L5a/L5b | `OK` 或 `NG: ...` |
| A3 | 设置页能加水印文字、改成 black/white/middle、删除；探测结果登记时可选状态 | `verify_watermark_group_probe.cjs` C1–C3 | `OK` 或 `NG: ...` |
| A4 | 按集跳过水印命中规则默认关闭；打开后命中集自动去选、可手动勾回；提交仍是勾选 ∩ 可见 | `verify_watermark_group_probe.cjs` D1–D8 | `OK` 或 `NG: ...` |

**复制模板**：
```text
BUG-1349 A1=OK A2=OK A3=OK A4=OK
```
任一项不接受就写成 `A2=NG: 展开后仍不是五帧`，不用解释其它列。

**建档 / 交付回填**：git-bug `BUG-1349`（`/_/issues/c3692d2`，OPEN，待用户按四项确认）；源码提交 `18dbd448`；
`bash scripts/deliver.sh --engine` 已把前端与引擎送到 `bin/`（22:25，check-delivery PASS，sidecars 三副本一致）；
交付后真栈复验：BL10 `--live` 22/22、BL9 接线 `--teeth` 15/15、daemon `POST /api/tg/monitor/probe(81366)` 回
`ocrOk=true / verdict=2`，texts 含 `hddj48.com`。

## 三十三、2026-12-11：TG 干净源择优 S1–S4（BUG-1350，待原子验收）

用户 NG「需求实现不完整，看下 `tg-clean-source-preference-handoff-2026-12-11.md` 一起评估」，
三项裁定：**干净 > 未标 > 脏（未标居中）** / **本轮全做 S1–S4** / **owner 与时限按建议值**。

**现象与根因**：BL10 只补水印支；第三栏没有按集聚合与同集来源对比，库内也没有把
`watermark_verdict` 接到选主：真实库 157 组同集多源仍按旧主/挂源顺序决定主版本，
脏水印高清版可能压住干净低清版。

**处置**：
- 第三栏只增两处：chip 下单行剧集聚合条（`E<n>(count)`，与 chip 共用 `parseEpisodeRange`
  且中文集号归一），点选后展开同集来源对比区，跨 `onlyMissing`/`onlyRegistered` 取全集只读展示。
- 后端新增 `auto_pick_primary_on()`：三档只读 `media_item.watermark_verdict`，同档 `height` 降序，
  脏版只排后不删除；`primary_locked=1` 整体短路，严格更优才切，事务内旧主转备用留痕可撤销。
- 写路径收尾重算：手动挂源、TG 入库撞号并入、批量归档、转码产物挂回、用户改 verdict/height；
  人工切主置 `primary_locked=1`，摘到备用源表为空复位 0。机器不写 verdict。

**验收证据**：Rust 单测 `cargo test -p orig-media --lib` 560/560（有界并发 4），
其中本轮新增 3/3；`verify_tg_clean_source.cjs` 静态 6/6、`--teeth` 21/21、`--live` 15/15
（含 V7 真 API 回读与证据落盘 `verify_shots/bug1350/clean_source_live.json`，ignored）；
`smoke.cjs` PASS；`verify_watermark_group_probe.cjs` 17/17+33/33；
`verify_bug1341_precheck_frames_viewable.cjs --live` 13 PASS / 1 有理由 SKIP / 0 FAIL。

**交付证据**：源码提交 `88507c01`；`python scripts/hub.py release build` 成功，
`bin/` 与 `target/release/` 五个产物逐字节一致；`python scripts/check-delivery.py` PASS
（`orig-hub.exe` 2026-12-11 23:42:12、`orig-daemon.exe` 23:36:55、`orig-tg.exe` 23:36:47，均新于源码）。

**前提，不再请求确认**：「需求实现不完整，要连移交档一起评估」与三项裁定（未标居中 / 本轮全做 / owner 时限按建议值）已经由你拍板；本单只确认下面三个用户可见结果。

**请填的确认表（只填最后一列）**：

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| B1 | 第三栏只在 chip 下多一条紧凑的剧集聚合行；点 `E<n>` 后出现同集来源对比区；没有恢复旧常驻条 | `verify_tg_clean_source.cjs` V1/V2/V5 + `--live` L5a–L5c | `OK` 或 `NG: ...` |
| B2 | 同集多源按干净 > 未标 > 脏选主，同档按高度；脏高清版仍在来源列表可切，不被删除 | `verify_tg_clean_source.cjs` V3 + `--live` L7a/L7b/L7d | `OK` 或 `NG: ...` |
| B3 | 你手动切过的集，后续即使出现更高清/更干净的源也不自动切；旧主仍可切回 | `verify_tg_clean_source.cjs` V4 + `--live` L7c | `OK` 或 `NG: ...` |

**复制模板**：
```text
BUG-1350 B1=OK B2=OK B3=OK
```
任一项不接受就写成 `B2=NG: 脏版被删了`，不用解释其它列。

## 三十四、2026-12-12：水印三色语义 + 水印文字内容标识 + 入库接受确认（BUG-1351，待原子验收）

用户截图（红字「第三方脏水印」）裁定原话：「水印颜色代表黑/白/未确认. 水印本身标识内容,确认是什么水印. 用户入库需要确认是否能接受该水印」。

**现象与根因**：旧实现颜色是「红=脏 / 绿=正常 / 未标=隐藏」，不是黑/白/未确认三态；未标态隐藏会被误读成「没有水印」；徽标只有抽象标签「第三方脏水印」，OCR 文字只在展开区看得到；入库直接 `enqueueCacheTask`，对带水印标识的条目不弹任何接受确认。

**处置**：
- `watermarkColorOf()` 三态映射 verdict 2→black、1→white、0→unconfirmed；徽标加 `data-color`，未确认态不再隐藏（`media.watermark.verdict` 唯一真源不变）。
- 折叠行加 `data-watermark-text`，直接显示 OCR 水印原文作为「是什么水印」标识，与展开区同源。
- 主入口 `submitIngest()` 与副入口 `FilterCacheDialog` 各加会话确认闸门：带水印标识才弹，取消整批不入队、确认才入库；闸门是会话态，不写 verdict、不改名单、不新增 DB 列（黑 != 不可入库保留）。
- 规格 `feature-watermark-blacklist.md` §12 / BL11；判据 `verify_watermark_color_ingest_confirm.cjs`；i18n 中英双语。

**验收证据**：判据静态 11/11、teeth 22/22；真栈 `--live` 13 PASS / 0 FAIL / 3 SKIP；`tsc --noEmit` 干净；`cargo test -p orig-media --lib` 560/560；回归 BL10 17/17+33/33、BUG-1350 6/6+21/21、BUG-1341 13 PASS/1 SKIP。

**限制（如实，非实现缺陷）**：真栈 V5b/V5c/V5d 三项 SKIP —— 本机 dev 栈探测帧全 `unknown`（真 API 回 `frames[i].status=unknown`、`reason=no container header (moov)`、`ocrOk=false`、`texts=[]`），属 BUG-1340 后端探测限制，拿不到带 OCR 文字的水印夹具。正向显示/闸门由静态 + teeth 覆盖（改坏即红），一旦有 `ocrOk=true` 且 `texts` 非空的探测样本，真栈正向断言自动启用。V5e 负向断言已在真栈通过：无水印标识项不误弹确认。

**前提，不再请求确认**：颜色三态语义、水印文字作为内容标识、入库前接受确认三条已由你拍板；本单只确认下面三个用户可见结果。

**请填的确认表（只填最后一列）**：

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| A1 | 命中行水印徽标按黑/白/未确认三色显示；未判定（未标）的也显示「未确认」，不再消失、不再被当成没有水印 | `verify_watermark_color_ingest_confirm.cjs` V1 + `--live` V5a | `OK` 或 `NG: ...` |
| A2 | 有 OCR 水印文字的条目，折叠行上就能看到具体水印原文（如 `hddj41.com`），不必展开才看到 | `verify_watermark_color_ingest_confirm.cjs` V2（静态+teeth；本机真栈 SKIP，见限制） | `OK` 或 `NG: ...` |
| A3 | 选中带水印标识的条目入库时先弹「是否接受该水印」；点取消整批不入队，点接受才入库；无水印标识的条目不弹 | `verify_watermark_color_ingest_confirm.cjs` V3/V6（静态+teeth）+ `--live` V5e 负向 | `OK` 或 `NG: ...` |

**复制模板**：
```text
BUG-1351 A1=OK A2=OK A3=OK
```
任一项不接受就写成 `A2=NG: 折叠行还是看不到水印文字`，不用解释其它列。

## 三十五、2026-12-12：判据夹具污染真实媒体库（BUG-1355，已清理待确认）

用户截图报「出现了莫名其妙的视频」：`择优真乾 1797003082716` / `17970035497` / `1797002981659` 三张卡片。真 API 定位为 BUG-1350 V7 判据用 `Date.now()` 造的 `990001:*` 夹具（6 条目 + 3 剧），判据没有清理逻辑，多次运行叠加留在真实库。

**处置**：删前证据备份后，用 `DELETE /api/media/series/<id> {"deleteSource":true}` 清三部剧、`DELETE /api/media/items/<id>` 清四个残留备用源；`verify_tg_clean_source.cjs` V7 增加 `removeFixtures()`（成功/异常都清）+ L7f 零残留判据 + 证据 `fixtureCleanup`。

**验收证据**：`--teeth` 21/21，`--live` 16/16 含 `PASS L7f`；真 API 两次回读 `fixture items left: 0 []`、`fixture series left: 0`；git-bug `BUG-1355`（`/_/issues/0458163`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| F1 | 打开媒体库不再出现 `择优真乾 / 择优真栈 / 择优脏高清 / 择优干净低清` 这些卡片 | 真 API 回读夹具条目/剧为 0，`/_/issues/0458163` 正文 | `OK` 或 `NG: ...` |
| F2 | 再跑一次择优判据后回媒体库，也没有新增这类测试视频 | `verify_tg_clean_source.cjs --live` L7f + `fixtureCleanup` 证据 | `OK` 或 `NG: ...` |

```text
BUG-1355 F1=OK F2=OK
```

## 三十六、2026-12-12 三项裁定回填（BUG-1352 / 1353 / 1354，实现待验收）

用户原话与裁定：
- D1（BUG-1352）：「配置中人为标示,不然为什么要3个选项,而不是黑/白?」→ 配置三态由人标，OCR 只提供文字证据，不机器写脏。
- D2（BUG-1354）：「A A(是否需要配合选择处理?) 对比区 问题很大…完全脱离整体空假实现」→ 季维度 A、批量入口 A；批量需与勾选配合；只读对比区必须变成可入库动作或移除。
- D3（BUG-1353）：「需要考虑是否会出现 点击->当前条目消失」→ 动态绿标置顶，但点击已读后当前行不得消失/跳出可视区。

三条实体均已追加裁定评论（`f39006f` / `434cc87` / `a25d088`），状态保持 OPEN。**已确认前提不再请求确认**：上面三项口径已由你拍板；下表只请你核对改完后的用户可见结果。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| C1（1352） | OCR 认出水印但配置没人为标示时，条目仍显示「未确认」，不会被机器自动标成脏水印 | 机器不写 verdict 判据 + 真 API 回读 | `OK` 或 `NG: ...` |
| C2（1352） | 配置里把水印标黑/标正常后，条目显示对应颜色，选主按你标的结果走 | verdict 只读选主判据 + 真栈回读 | `OK` 或 `NG: ...` |
| C3（1353） | 规则来了新绿标会浮到活动列表顶部；点已读后该行仍留在原位可见，不会消失 | 动态排序 + 点击锚点判据、真栈 DOM | `OK` 或 `NG: ...` |
| C4（1354） | 剧集聚合按季分开，S1E1 与 S2E1 不会并成一条 | 季维度判据、真栈 DOM | `OK` 或 `NG: ...` |
| C5（1354） | 有「探测当前筛选」批量入口；勾选了条目时只探勾选，未勾选时探筛选全集 | 批量+勾选判据、真栈 DOM | `OK` 或 `NG: ...` |
| C6（1354） | 同集对比区不再是只读摆设：要么能直接对某来源执行入库/切主，要么不占位；与卡片入库不冲突 | 对比区动作判据、真栈 DOM | `OK` 或 `NG: ...` |

```text
BUG-1352 C1=OK C2=OK
BUG-1353 C3=OK
BUG-1354 C4=OK C5=OK C6=OK

## 三十七、2026-12-12 播放列表与坏图兜底（BUG-1356 / BUG-1357，实现待验收）

用户原话：
- BUG-1356：「媒体库播放 已经在附带内容 且没有选择播放的视频会被加入播放列表（附带根本没有选择功能）」。
- BUG-1357（附截图）：「大量错误图片,无法删除,没有回退保底」。

**处置**：
- BUG-1356：新增唯一过滤真源 `tauri-shell/src/domains/media/playlist.ts::playableEpisodes()`，只保留 `contentType=main`（缺省按 main，兼容老库）且 `bytesPresence=present` 的条目；`MediaLibraryPanel.tsx` 点集播放与多选播放两个入口都改走该函数。附带内容仍留在剧集详情页，只是不再被无声塞进播放列表；不改入库与字节。
- BUG-1357：`Deck.tsx::DeckImage` 加载失败切 `episode-deck-broken` 中性占位，带 `episode-deck-remove` 摘除按钮且不进灯箱；`SeriesDetail.tsx::focusFrames` 把每张挂图接上既有 `detachImage(cur.id, img.itemId)`；中英双语补 `media.episode.deckRemoveBroken`。

**验收证据**：`verify_bug1356_main_only_playlist.cjs` 常态 5/5、teeth 8/8；`verify_bug1357_deck_broken_fallback.cjs` 常态 4/4、teeth 8/8；`tsc --noEmit` 干净；规格 `feature-playback.md §6.7`、`feature-preview-frames.md §11`；git-bug `BUG-1356`（`/_/issues/db6ec49`）/ `BUG-1357`（`/_/issues/ffc5fbf`）均 OPEN。

**前提，不再请求确认**：「附带无选择权就不进播放列表」「坏图必须可摘除且有回退保底」两条口径由用户报障直接给出；下表只请你核对改完后的用户可见结果。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| P1（1356） | 点某一集播放或勾选多条播放时，播放列表只剩正片；附带内容即使有文件也不会混进来，也没有凭空多出的不可选条目 | `verify_bug1356_main_only_playlist.cjs` P1–P4 + 两入口接线 S1、teeth 3 组 | `OK` 或 `NG: ...` |
| P2（1357） | 本集图组里加载失败的图片不再显示浏览器碎图，也不再点开坏图灯箱；每张坏图上有「移除此图」可直接摘掉，其它好图不受影响 | `verify_bug1357_deck_broken_fallback.cjs` S1–S4 + teeth 4 组 | `OK` 或 `NG: ...` |

```text
BUG-1356 P1=OK
BUG-1357 P2=OK
```

## 三十八、2026-12-12 单视频移动作用域（BUG-1358，实现待验收）

用户原话：「单个视频移动集,会变成集全部视频迁移」。

**已核实事实（与你的判断有一处需要对齐）**：写路径本身只动一个视频——主版本与备用源两个「移到指定集」入口各只传一个 `itemId`，后端 `move_item_to_slot` 一次只改这一个条目的挂位。你看到的「整集变化」来自两项既有连带后果：移走主条目后原集主位由备用源继任；原集无备用被清行时，该集挂图随迁到目标集（BUG-956 的裁定，防内容不可达）。旧确认弹窗只写「共 N 个来源」，既没告诉你会移哪一条，也没说明这两项后果。

**处置**：移动确认弹窗新增逐条来源清单（可核对具体是哪一部/哪一集/哪条 id）、作用域徽标（单源＝只移这 1 个视频、其他备用源不动；批量＝N 集主源、备用源不动）；仅当移的是当前集主条目时，按事实显示「备用源继任」与「挂图随迁」两条提示，无备用/无挂图时不显示。中英双语补齐。

**明确不改**：后端移动事务、备用继任、挂图随迁、入库与字节都不动，没有删条目或新增状态字段。若你要的是「主视频移动时挂图不要随迁」或「备用源不要继任」，那是另一项语义裁定，需单独拍板（会影响 BUG-956 的既有防丢失判据）。

**验收证据**：`verify_bug1358_single_source_move_scope.cjs` 常态 6/6、teeth 11/11（删清单/删作用域/删继任提示/删挂图提示/单源入口改成整集 itemIds 必红且 exit 1）；`tsc --noEmit` 干净；规格 `feature-primary-source-relocate.md §8`；git-bug `BUG-1358`（`/_/issues/73407e3`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| P3 | 点单个视频的「移到指定集」，弹窗列出的是这一条具体来源并写明「只移动这 1 个视频」；若它是本集主视频，还会明确提示备用源继任与挂图随迁，不再出现「移一条却像整集搬家」的困惑 | `verify_bug1358_single_source_move_scope.cjs` S1–S6 + teeth 5 组 | `OK` 或 `NG: ...` |

```text
BUG-1358 P3=OK
```

## 三十九、2026-12-12 TG 来源服务未连接根因补齐（BUG-1311 复报，实现待验收）

用户原话：「来源服务未连接（TG）：库内内容照常可播可管理，仅「重新缓存」暂不可用。插件启动有问题,可能插件本身启动时间存在问题(这是之前发现的).」

**已核实事实**：`daemon.console.log` 在 1814~1823 条 blob 的真实库上记录 schema 迁移耗时 +17s / +18s / +23s；而 `orig-media::store::Store::open()` 设 `busy_timeout=5000`（5s），短于迁移窗口。dev 与 release 按 `scripts/dev/dev_stack.py` 刻意共用同一数据根，启动期并发打开同一 `media_library.db` 时，后到者等不到写锁即 Err → orig-tg `exit 5 = EXIT_STORE_FAILED`，用户看到「来源服务未连接」。失败时子进程 stderr 尚无字节，故 `stderr=<empty>` 是结果、不是「没有错误」。这不是插件启动窗口长度问题（BUG-1336 的 120s 已修）。

**处置**：`download-engine/crates/orig-media/src/store.rs` 把 `busy_timeout` 5000 → 60000（有界覆盖最坏迁移窗口并留余量）；保留 WAL（读不被写阻塞）、WAL 设置失败只 warn 不阻断、orig-tg 失败仍硬退出不回落空库、daemon 诊断带本次注入的 DB/SESSION/PORT 与 stderr。规格 `release-child-spawn-diagnostics.md §7`。

**验收证据**：`verify_bug1311_store_open_busy.cjs` 旧实现 4 passed / 1 failed + exit 1，修复后 9/9（含 4 组牙齿）；全量单测与交付验收见本轮交付回执。

**限制（如实）**：本机 agent 沙箱把 `orig-hub.exe` 置于 job 约束内，shell 拉起 daemon 后约 930ms 收到 exit code 5；同一 daemon.exe 从交互式 shell 手工运行可正常启动。因此沙箱里无法复现 release 正例（19787 真监听），不用它判产品红。请按你双击 `bin/orig-hub.exe` 的可见结果填写。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| G1 | 双击 bin 启动后，左侧「来源服务（TG）」显示已连接；库内内容照常可播可管理，且「重新缓存」可用 | `verify_bug1311_store_open_busy.cjs` B1–B5 + teeth 4 组；`bin/` 交付 PASS | `OK` 或 `NG: ...` |
| G2 | 若仍显示未连接，状态区的错误说明能指出具体失败原因（含 DB / 会话 / 端口路径），不再只有一句「未能启动」 | `release-child-spawn-diagnostics.md §2/§3/§4` 与 `verify_bug1311_release_child_spawn.cjs` C2/C3 | `OK` 或 `NG: ...` |

```text
BUG-1311 G1=OK G2=OK
```

## 四十、2026-12-14 收集规则点击后顺序变更（BUG-1359，实现待验收）

用户原话：「收集规则 内容点击后顺序变更. 这行之前讨论的进入->点击->不变顺序的讨论完全违背,这是严重回退.」

**已核实事实**：上一轮 BUG-1353 把排序改成「未读绿标 → 本次挂载已读 → 其余」三档 `rank()`，`useMemo` 依赖 `readFilterIds`；点击处理同时把该行 `newHits` 乐观置 0。两者叠加，点一下就让该行从第一档沉到第二/三档，整表重排。更糟的是两条判据把「已读下沉第二档」写成了断言，等于把回退判成合法。

**处置**：顺序改为「本次挂载内稳定 + 新绿标前插」。新增纯函数 `deriveRuleOrder`（`src/domains/tg/ruleOrder.ts`）：只有规则增删与 `newHits` 由 0 变 >0 会改顺序；点击只写 `readFilterIds`（影响绿点/已读态），不参与排序键。`greenSeen` 记住本次挂载内曾为绿标的 id，所以点击后即使服务端回拉 `newHits=0` 也不下沉，直到离开面板。

**明确不改**：活动列表与历史列表按 `doneAt` 的分区、`newHits` 后端游标、徽标计数口径都不动；没有新增状态字段或后端接口。

**验收证据**：`verify_bug1359_rule_order_stable.cjs` 旧实现 2 passed / 10 failed + exit 1，修复后 16/16（含 4 组牙齿）；`verify_green_badge_dynamic_top.cjs` 8/8 + 真栈只读 5/5；`verify_bug1286_new_hits_sort.cjs` 7/7；`tsc --noEmit` 干净；规格 `feature-tg.md §9.11` + 台账 `M32`；git-bug `BUG-1359`（`/_/issues/67b22eb`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Q1 | 打开收集规则，绿标规则在最前；点开任意一条后，该行**停在原位不动**，只有绿点消失，列表不重排 | `verify_bug1359_rule_order_stable.cjs` S1–S5 + B2/B6 + teeth | `OK` 或 `NG: ...` |
| Q2 | 停留在面板期间新到一条绿标，它浮到最前，其余规则相对顺序不变 | 同上 B3 + `verify_green_badge_dynamic_top.cjs` G1 | `OK` 或 `NG: ...` |

```text
BUG-1359 Q1=OK Q2=OK
```

## 四十一、2026-12-14 收集规则标题栏布局（BUG-1360，实现待验收）

用户原话：「布局内容不合理」，截图：标题栏一行并排 `← 返回内容`、`食色假面 >`、`缺失`、`已入库`、`探测当前筛选`、`跳过命中水印的集`、`按水印规则跳过 0 集`、`16 条`。

**违反的既有标准（不是我新定的）**：
- `docs/standards/page-structure-standard.md` **P3**「同一属性只输出一次……同一数值的渲染节点数 = 1」——「跳过命中水印的集」与「按水印规则跳过 0 集」是同一功能的状态与结果，占两个位置。
- `docs/standards/context-actions.md` **A1**「一个动作只有一个家」——批量动作与筛选开关同排同形态，无法区分「切换筛选」与「执行动作」。
- `page-structure-standard.md §2` 空间预算——8 个元素挤一条动作行，检索框被压窄。

**处置**：标题栏只留 导航 + 检索 + 两个筛选开关；批量探测与水印开关下沉到列表工具行 `tg-filter-list-tools`；水印状态与跳过数合成一个节点（`data-skipped` 挂在开关上）；列表计数只在工具行出现一次。

**明确不改**：筛选/探测/水印规则的语义、后端接口、入库链路都不动，只重排位置与合并重复节点。

**验收证据**：`verify_bug1360_toolbar_density.cjs` 旧实现 0/4 + exit 1 → 8/8（含 4 组牙齿）；`--live` 真栈 7/7；`tsc --noEmit` 干净；规格 `feature-tg.md §9.13` + 台账 `M33`；git-bug `BUG-1360`（`/_/issues/f0529bf`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| R1 | 标题栏只剩「返回 / 搜索框 / 缺失 / 已入库」四项，不再挤成一排；搜索框有正常输入宽度 | `verify_bug1360_toolbar_density.cjs` T1 + L1 | `OK` 或 `NG: ...` |
| R2 | 「跳过命中水印」只剩一个开关，跳过数量显示在开关上（如「跳过命中水印的集 · 0」），没有第二个「按水印规则跳过 N 集」胶囊 | 同上 T2 + L3 | `OK` 或 `NG: ...` |

```text
BUG-1360 R1=OK R2=OK
```

### M39（2026-12-17，用户复报「次工具栏,第一行和2,3行占用高度标准不一致,文档规则,和样式审核都有问题.」+ 拍板 B）

**处置**：不把三行统一加高，保持视觉紧凑；在标题栏返回/两个开关、剧集聚合条集号按钮与清除、列表工具行探测/水印开关上统一加 `.tg-compact-hit`。样式表用透明 `::after`（`inset: -10px -3px`）把可点区外扩到 ≥36px，视觉边框与布局行高不变。标准登记例外：`docs/standards/toolbar-content-standard.md` §3 L6、`docs/standards/style.md` §3；设计锚点 `tg-clean-source-preference-design-2026-12-11.md` §6.1；规格台账 `feature-tg.md` §9.13 / M39。筛选/探测/水印语义与行内元素归属不变。

**验收证据**：`verify_bug1360_toolbar_density.cjs` 旧实现静态 **5 passed / 4 failed + exit 1**（G1 已绿证明视觉行高未动；G2–G5 红在命中区缺口）→ 实现后 **9 passed / 0 failed**；`--self-test` **5/5**；`--teeth` **18/18**（G1–G5 五组牙齿）；`--live` **14/14**，真栈量到 header 53px / tools 33px / episode 未渲染时跳过，且每颗控件在中心上下 ±18px 都命中自身。S5 反向突变：突变前 `sha256sum tauri-shell/src/styles.css = 563d7c422a212ebeca913c82ce0d1a35f66aec915ac1d8d32fc0f006836ad42f`，把 `inset: -10px -3px` 改为 `0` 后同一判据 **8/1 + exit 1**（仅 G5 红），原子还原后指纹逐字节一致并复绿 9/0。`npm --prefix tauri-shell run build` PASS；`check-docs.py` fail=0；`check-decisions.py` OK；`check_eol.py --all` OK；`check-pollution.sh` OK。提交 `51d192ee`。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| R3 | 标题栏、剧集聚合条、列表工具行看起来仍是原来的紧凑高度，没有被统一加高成一排 36/48px 大按钮 | `verify_bug1360_toolbar_density.cjs` G1 + G/L6 | `OK` 或 `NG: ...` |
| R4 | 返回、两个筛选开关、集号/清除、探测、水印开关用鼠标点在文字上下约 18px 仍能命中，不再需要精确点到 20px 的细按钮 | 同上 G2–G5 + G/L7（真实 `elementFromPoint` ±18px） | `OK` 或 `NG: ...` |

```text
BUG-1360 R3=OK R4=OK
```

## 四十二、2026-12-14 同集来源唯一性（BUG-1361，实现待验收）

用户原话：「来源唯一性,现在出现双来源,双标准,双显示问题」，截图选中 S1E4：标题写「3 个来源」，对比区只列 2 行，卡片区列 3 张；对比区 `121613 KB / 639s`，卡片区 `1.3 GB / 32:22`。

**违反的既有标准（不是我新定的）**：
- `docs/standards/context-actions.md` **A2**「出现两处就是一处错的，必须删掉一处，不许补文字说明」——同一批来源在对比区与卡片区各渲染一遍。
- `page-structure-standard.md` **P3**「同一数值的渲染节点数 = 1」——来源数在三处不一致。
- 格式化唯一真源——对比区手写 `Math.round(size/1024) KB` 与 `${duration}s`，卡片区走 `lib/tgmedia.ts::fmtSize/fmtDuration`。

**根因**：对比区用第二次请求 `onlyRegistered:false` 只取首屏一页，与列表 `hits` 是两份独立数据，成员与条数天然不一致。

**处置**：按 A2 整块删除对比区、`compareHits` 第二数据源、`compareUnits` 与 6 个专用 i18n 键（P10 不留只服务它的通路）。该集来源只在卡片列表出现一次，格式化走唯一真源；跨开关查看全集由「缺失 / 已入库」开关承担。

**明确不改**：卡片列表结构、`groupHits` 分组、verdict 三档、入库勾选口径、后端接口都不动。

**验收证据**：`verify_bug1361_source_single_display.cjs` 旧实现 2/5 + exit 1 → 10/10（含 5 组牙齿）；`--live` 6 PASS / 0 FAIL / 1 SKIP（当前规则无集槽位，按 L5c SKIP，并保留「未选集时无对比区」负向断言）；`verify_tg_clean_source.cjs` 22/22、`verify_tg_season_batch_compare.cjs` 12/12 已按新口径改写；`tsc --noEmit` 干净；规格 `feature-tg.md §9.10.3` + 台账 `M34`；git-bug `BUG-1361`（`/_/issues/bfbadd0`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| S1 | 选中某一集后，下方只有一处来源列表，不再有独立的「对比区」重复列一遍 | `verify_bug1361_source_single_display.cjs` S1 + L1 | `OK` 或 `NG: ...` |
| S2 | 来源数量只有一处读数，且与实际列出的条数一致；体积/时长只有一套写法（如 `1.3 GB / 32:22`），不再出现 `121613 KB / 639s` | 同上 S2/S3/S5 + L2 | `OK` 或 `NG: ...` |

```text
BUG-1361 S1=OK S2=OK
```

## 四十三、2026-12-14 未入库行水印展示与入库语义（BUG-1362，实现待验收）

用户原话：「没入库的水印不应该展示. 这里不是展示你解析出来水印的地方,而是展示黑水印的地方. 水印是否黑入库时也不影响! 但是入库后对应的水印标识(媒体库)中需要正确标识.」（截图行内文本 `未标注 hddj42.comwb 黄豆短剧`）

**已核实事实**：上一轮 BL11 把三件事绑在一起——三色全渲染、OCR 文字当内容标识、入库前弹「是否接受该水印」。第三条实际打断了入库流程，第二条把未入库的解析文字直接摊在行上，第一条让「未标注」也占位。你这次把后两件推翻了。

**处置**：
- 未入库行**只展示黑水印**：`verdict=2` 才渲染「黑水印」，未标注/干净不占位。
- 删除 `watermarkTextOf` / `tg-filter-watermark-text` / `data-watermark-text`，未入库行不再出现 OCR 原文（探测结果区仍可看，那是你主动点开的证据区）。
- 删除入库确认闸门（主入口 `confirmWatermarkAccept` 与副入口 `confirmCacheWatermark`），入库不再读水印状态。
- 媒体库三处（`MediaCard` / `FileListView` / `SeriesDetail`）的三态标识保留不动。

**明确不改**：`media_item.watermark_verdict` 仍是行级标记唯一真源；`watermarkColorOf` 三态映射保留（媒体库复用）；BL10 的「跳过命中水印」规则开关保留（那是你显式开启的筛选，不是门禁）；「黑 != 不可入库」不变。

**验收证据**：`verify_bug1362_unregistered_watermark_hidden.cjs` 旧实现 1 passed / 4 failed + exit 1 → 9/9；`--live` 7/7（命中行无 `tg-filter-watermark-text`、mark 只 verdict=2）；`verify_watermark_color_ingest_confirm.cjs` 重写为 W1–W6 + 8 组牙齿 = 14/14；`verify_watermark_verdict_mark.cjs` 15/15、`verify_watermark_manual_verdict_source.cjs` 12/12 同步改口径；`tsc --noEmit` 干净；规格 `feature-watermark-blacklist.md §12` + 台账 `BL13`；git-bug `BUG-1362`（`/_/issues/6d4967e`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| T1 | 未入库命中行不再显示 `hddj42.comwb 黄豆短剧` 这类解析文字；只有确实标黑的水印才显示「黑水印」，未标注/干净不占位 | `verify_bug1362_unregistered_watermark_hidden.cjs` W1/W2 + L1/L2 | `OK` 或 `NG: ...` |
| T2 | 勾选带水印的条目入库时不再弹「是否接受该水印」，直接入库；入库后到媒体库看该条目，水印标识（黑/白/未标注）仍正确 | 同上 W3/W4/W5 | `OK` 或 `NG: ...` |

```text
BUG-1362 T1=OK T2=OK
```

## 四十四、2026-12-14 同一动作集两种按钮顺序（BUG-1363，实现待验收）

用户原话：「为什么同样的按钮有2种布局? 顺序都不一样.」（截图：同一张下载列表上下两张卡片，上「取消 重试 删除」、下「重试 取消 删除」，下方都有 `速度 -` 值槽）

**已核实事实**：`TaskRow` 只做 `actions.map`，不含排序。引擎行 `DownloadItem` 按代码 push 顺序（`retry` 是 BUG-322 追加到 transport 块尾部，故排在 `cancel` 之后）；入库行 `IngestGroupRow` 直接继承 daemon 下发的 `actions` 数组顺序（`interrupted|error` 给 `[Retry, Cancel]`）。同一渲染器、同一动作集，两个调用方各有一个局部顺序真源，必然分叉。

**违反 / 缺口条款**：`context-actions.md` A1/A2（同一语义的顺序只能有一个家，出现两处必删一处，不是补说明）；`buttons.md §1.2`「不得简单追加到队尾」（BUG-1188）当时只覆盖标题行，行内无成文条款。

**处置**：
- 新增 `tauri-shell/src/domains/download/actionOrder.ts` 为行内顺序唯一真源，三段律「推进(0) → 停止(1) → 销毁(2)」；同段稳定、不改入参、未知动词落推进段、删除恒最右。
- `DownloadItem` / `IngestGroupRow` 只装配 `rawActions`，各自渲染前调用 `orderActions()` 恰好一次；`TaskRow` 保持纯渲染，不引入第三处排序。
- `docs/standards/buttons.md` 新增 §1.3，把 §1.2 三原则推广到行内动作组并钉死唯一真源。

**明确不改**：动作集合本身（`actions` 契约、删除按状态判定）、按钮文案与显隐（BUG-570/556 已统一）、速度槽恒在（BUG-922）、`completed` 行既有顺序。

**验收证据**：`verify_bug1363_action_order.cjs` S1–S4 结构 + B1–B9 真跑纯函数（引擎行与入库行逐字同序）+ 5 组牙齿 = 18/18；`--live` 15 PASS / 0 FAIL / 1 SKIP（无同组含重试+取消按 L5c SKIP）；真跑中发现并修正判据自身 `endpoints.resolve()` 漏 `await` 导致 CDP 导航非法 URL 的问题；`tsc --noEmit` 干净；条款 `buttons.md §1.3`；git-bug `BUG-1363`（`/_/issues/d22c5f7`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| U1 | 同一张列表里引擎行与入库行的「重试 / 取消 / 删除」顺序完全一致，重试在取消前、删除恒最右 | `verify_bug1363_action_order.cjs` B1/B2/B3 + L1/L2 | `OK` 或 `NG: ...` |
| U2 | `downloading` / `paused` / `completed` 行的按钮顺序和位置没有因为这次修复被改乱 | 同上 B4/B5/B6 | `OK` 或 `NG: ...` |

```text
BUG-1363 U1=OK U2=OK
```

## 四十五、2026-12-14 订阅分组四行与全部/未分组逻辑冲突 + 2026-12-16 收藏独立布局 NG 复报（BUG-1364 / M36，A 方案待验收）

首报原话：「4组改为3组+收藏, 全部/未分组逻辑冲突未修复. 这个提过好几次了.」补裁：**删「未分组」行；收藏不是分组、不显示计数，就是 TG 的收藏作为单条快捷入口。**

M36 NG 原话：「TG插件的收藏怎么不见了? 他不同于订阅分组,怎么分配功能布局,请重新评估下.」决策档给出 A/B/C/D 后，用户拍板：「按 A 实施（推荐）」——收藏改为左栏第二区节头下方的独立常驻行。

**已核实事实**：真栈四行 `全部订阅 538 / 未分组 488 / MyTop 30 / ‼️全网分组中心A‼️ 20`，`488 = 538 − 30 − 20` —— 未分组是全部订阅的子集，与真实 folder 并列本身就是逻辑冲突。`groupSections` 把两个派生伪分组和 folder 同级输出；`groupChannels` 还有 `group:__ungrouped__` 专用分支。后端 `/api/tg/folders` 只有两个真实分组。

M36 复核：收藏 DOM 一直存在，但被渲染为订阅分组列表第四行，与 folder 共用 `groupSections.map()` 与行样式；用户按独立功能寻找时读作「不见了」。这是视觉分层问题，不是数据缺失。

**处置**：
- 首轮：新增 `src/domains/tg/subscriptionGroups.ts::deriveSubscriptionSections()` 作唯一派生真源；删除 `UNGROUNDED` 常量、`ungroupedCount`、`folderGroups`、`group:__ungrouped__` 映射与 `tg.ungrouped` 两语种键（P10 连专用通路一起删）。
- M36：`deriveSubscriptionSections()` 收窄为「全部订阅 + 真实 folder」；新增 `deriveSavedShortcut()` 单独派生收藏行。`TgPanel.tsx` 把 `tg-saved-shortcut` 移到左栏第二区节头下方、`#tg-channel-list` 之外；收藏无 `data-group-key`、无计数，不再由 `groupSections.map()` 渲染；folder 列表计数保持不变。
- 收藏行 chatId 只取 `getTgSession()` 的 `user_id`；拿不到就不渲染，不硬编码、不显示占位计数；点击直接进 `channel:<user_id>` 内容流，不新增 tgMode。
- 文档：`ui-entries.md` 登记新位置；`feature-tg.md` §9.14 + 台账 M35/M36；决策档 `tg-saved-shortcut-layout-reassessment-2026-12-16.md` 标记 `decided` + §7 裁定结果。

**明确不改**：默认落点「全部订阅」（BUG-1190）、真实 folder 的 pin 顺序与计数口径（BUG-196）、订阅节头不输出二手计数（BUG-340）、左栏恒 2 节、`tgMode` 五值、点击收藏进 `channel:<user_id>`。

**验收证据**：首轮 `verify_bug1364_subscription_groups.cjs` 旧实现 1 passed / 14 failed + exit 1 → 16/16；`--live` 14 PASS / 0 FAIL。M36 重写判据后 `--teeth` **19 passed / 0 failed**（含 7 组反向牙齿，收藏塞回 `groupSections` / folder 列表必红），`--live` **RESULT pass=15 fail=0**（真栈确认三条分组行、收藏在 `#tg-channel-list` 外且无计数与 `data-group-key`、点击进内容且不激活分组行）。`npm --prefix tauri-shell run build` PASS；`python scripts/check-docs.py` OK（fail=0）；`python scripts/check-decisions.py` OK（warn 0）；提交 `81a603ed`；git-bug `BUG-1364` 保持 OPEN / `stage:完成`（`/_/issues/c5fb8ea`）。用户已授权出 bin；2026-12-16 00:39 已重建桌面端壳并替换 `bin/orig-hub.exe`（sha256 `b5c8716638aa6f5acb071d102d0cf183334c8020ae3dc823190e448f46074992`）；`probe` 无占用无 pending，`check-delivery.py PASS`。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| V1 | 订阅分组滚动列表只有「全部订阅 / MyTop / ‼️全网分组中心A‼️」三行，不再出现「未分组」 | `verify_bug1364_subscription_groups.cjs` S1/D1 + L1 | `OK` 或 `NG: ...` |
| V2 | 「收藏」显示在左栏第二区**节头右侧**（M37 覆盖 M36 的「节头下方」），不在订阅分组滚动列表内；没有计数，点进去直接是 TG 收藏（Saved Messages）内容；未登录/拿不到账号时不显示这一行 | 同上 S3–S5/S7 + D2 + L2/L3 | `OK` 或 `NG: ...` |
| V3 | 点收藏不激活任何订阅分组行，左栏仍只有「收集规则 / 订阅分组→频道」两节 | 同上 S6/S7 + L3 | `OK` 或 `NG: ...` |

```text
BUG-1364 V1=OK V2=OK V3=OK
```

### M37（2026-12-16，用户复报「重新扫描订阅与刷新重复 / 收藏不契合布局」+ 拍板 A）

**处置**：顶部「刷新」补订阅频道列表重扫（`MainLayout::handleRefreshAll` → `bumpTgDialogsRefreshRev()` → `TgPanel` rev effect → `fetchDialogs(true)`）；删除节头独立「重新扫描订阅」按钮，收藏从节头下方上移到该按钮位（节头右侧）。重扫能力不丢，只消除「两个刷新按钮」的重复感；收藏语义（不是分组 / 无计数 / `channel:<id>`）不变。全 12 语种删去无 consumer 的 `tg.refresh` 键。

**验收证据**：`verify_bug1364_subscription_groups.cjs --teeth` **24/24**（含 M37 三组反向牙齿：节头重扫装回 / 全局刷新摘掉订阅重扫 / 收藏退回 folder 同级行）；`--live` **18/18**，L4 真栈拦截 fetch 确认顶部刷新产生 `dialogs?refresh=1`（行为证据）。`verify_bug1175_refresh_contract.cjs` **13/13**（新增 A3b rev bump / A5 无节头重扫钮）。`npm build PASS`；`check-docs.py` fail=0。提交 `63219759`；git-bug `c5fb8ea` 保持 OPEN / `stage:完成`，已回填 M37 证据与状态三查。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| V4 | TG 左栏节头右侧不再有「重新扫描订阅」按钮，只有「收藏」；界面上不再出现两个刷新类按钮 | `verify_bug1364_subscription_groups.cjs` S8 + L2 | `OK` 或 `NG: ...` |
| V5 | 点顶部「刷新」后，订阅频道列表被真实重扫（新订阅的频道会出现），且仍有「已刷新」反馈 | 同上 S9 + L4（真栈 `dialogs?refresh=1`） | `OK` 或 `NG: ...` |

```text
BUG-1364 V4=OK V5=OK
```

桌面端 bin 已替换（用户授权）：`python scripts/hub.py release stop` 停 release 后 `bash scripts/deliver.sh` 重打壳，`check-delivery.py PASS`（bin/orig-hub.exe 2026-12-16 13:49:23 ≥ 最新源码 13:38:33）；`bin/orig-hub.exe` sha256 `20a56f3ca17641a6f1187960ac891e7bd67ff2b8e22a1be36f95ab968f6f392f`，probe 无占用无 pending，sidecar 哈希未变（`3111caa7` / `49d0d086`）。release 当前 DOWN，双击 `bin/orig-hub.exe` 验收。

### M38（2026-12-17，用户复报「收藏作为按钮不够明显.」+ 拍板 A）

**处置**：保留 M37 的位置与语义，只改视觉权重。`TgPanel.tsx` 把收藏从手写 `<button>` + `px-1.5 py-0.5 text-[12px]` 改为共享 `Button`：`size="sm"`（h-8）+ `TONE_VARIANT.subtle`（有底有框）+ `Bookmark` 前缀图标，保留可见文字、无计数、`data-testid="tg-saved-shortcut"` 与 `channel:<savedChatId>` 点击路径。决策档 `tg-saved-shortcut-layout-reassessment-2026-12-16.md` §8、台账 M38、`ui-entries.md` 与 `feature-tg.md` §9.14 同步。

**验收证据**：`verify_bug1364_subscription_groups.cjs` 旧实现静态 **14 passed / 1 failed + exit 1**（红在 `M38/S10`）→ 实现后 **15 passed / 0 failed**；`--self-test` **5/5**（去图标 / 去边框 / 缩 xs / 退回裸按钮各自必红）；`--teeth` **29/29**（含 4 组 M38 牙齿）；`--live` **RESULT pass=20 fail=0**，M38/L5 真栈量到 `BUTTON` + 高度 32px + 边框 ≥1px + 1 个 `aria-hidden` 图标。S5 反向突变：突变前指纹 `e8435672ada9976512319fa09e4db11b9292557638d40dc39a658bc9c6af4242`，删 `Bookmark` 后同一判据 **14/1 + exit 1**，原子还原后指纹逐字节一致并复绿 15/0。`npm --prefix tauri-shell run build` PASS；`verify_bug1175_refresh_contract.cjs` 13/13；`check-docs.py` fail=0、`check-decisions.py` OK、`check_eol.py --all` OK、`check-pollution.sh` OK。`check_ui_entries.py` 仍报存量 187 条未登记（本轮未新增 testid），`check_toolbar_content.py` 仍报存量 `transcode` T2；两项与本轮 diff 无关。提交 `43d1ec69`。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| V6 | TG 左栏节头右侧的「收藏」现在是带图标、边框与底色的按钮，文字仍可见，不再像一行淡文字 | `verify_bug1364_subscription_groups.cjs` M38/S10 + M38/L5 | `OK` 或 `NG: ...` |
| V7 | 点收藏仍直接进 TG 收藏内容流，不激活任何订阅分组行、没有计数；顶部刷新仍只有一颗 | 同上 S3–S7 + L2/L3/L4；`verify_bug1175_refresh_contract.cjs` 13/13 | `OK` 或 `NG: ...` |

```text
BUG-1364 V6=OK V7=OK
```

### M40（2026-12-18，用户提示小按钮高度标准）

**用户原话**：「收藏按钮的高度配置感觉有问题,为什么?」→「我记得有个小按钮高度的标准,可以参考那个.」

**处置**：以 `docs/standards/page-structure-standard.md` §2 P4 的「节级动作 ≤1 个 28px 钮」与 `docs/design/decisions/tg-secondary-menu-2026-10-20.md` §2.1 的「节头 h-8、节头动作 h-7 且不得 ≥32px」为准，覆盖 M38 的 `sm`/`h-8` 高度口径；保留 M38 的共享 `Button` + `subtle` + `Bookmark` + 可见文字。`TgPanel.tsx` 收藏改 `size="xs"`（28px），节头固定 `h-8` 并去掉 `py-1.5`；语义、位置、chatId 真源与点击路径不变。

**验收证据**：`verify_bug1364_subscription_groups.cjs` 旧实现静态 **14 passed / 2 failed + exit 1**（红在 M38/S10 与 M40/S11）→ 实现后 **16 passed / 0 failed**；`--self-test` **7/7**；`--teeth` **31/31**；`--live` **RESULT pass=21 fail=0**，真栈量到收藏 28px、节头 32px、折叠 24px、边框与书签图标齐备，且点击仍进收藏内容流。S5 反向突变：突变前指纹 `996f56296554f649072820c6afd6127e8dc5664c54c4062363f5e02563eb407b`，把节头恢复 `py-1.5`、收藏恢复 `size="sm"` 后 **14/2 + exit 1**，原子还原后指纹逐字节一致并复绿 16/0；证据 `tauri-shell/verify/evidence/BUG-1364/s5-m40-evidence.txt`。`npm --prefix tauri-shell run build` PASS；`check-docs.py` fail=0、`check-decisions.py` OK、`check_eol.py --all` OK、`check-pollution.sh` OK；`verify_bug1360_toolbar_density.cjs` 静态 9/9 + `--live` 14/14。

桌面端 bin 已替换（用户 2026-12-18 回「OK」）：`python scripts/hub.py release stop` 后 `bash scripts/deliver.sh`，`check-delivery.py PASS`（`bin/orig-hub.exe` 2026-12-18 02:26:10 ≥ 最新源码 01:37:52）；`bin/orig-hub.exe` sha256 `8db1adc18ae4f020dde4beb443398d613a393f956e0f86e4a6d8daa40cf7b43b`，sidecar 哈希未变（`orig-daemon` `d6a53935…`、`orig-tg` `cfd24211…`）。交壳输入 `tauri-shell/dist/assets/main-C0gALGgh.js` 明文命中 `data-testid:"tg-saved-shortcut"` 与 `size:"xs"`。release 从新 bin 正规拉起后 19786 `/api/config` 200、19787 `/health` 200；release 壳不提供 HTTP 前端入口（根路径 404），UI 真栈几何仍以 dev 5180 的 21/0 为证。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| V8 | TG 左栏「频道」节头恢复单行紧凑高度，收藏按钮明显但不再比同排控件高出一截 | `verify_bug1364_subscription_groups.cjs` M40/S11 + M38/M40/L5 | `OK` 或 `NG: ...` |
| V9 | 点收藏仍直接进 TG 收藏内容流，按钮仍有边框、书签图标和「收藏」文字 | 同上 S10/L2/L3 + 真栈 21/0 | `OK` 或 `NG: ...` |

```text
BUG-1364 V8= V9=
```

## 四十六、2026-12-14 选择浮条位置与功能设计错误（BUG-1367，实现待验收）

用户原话：「弹出位置不对,功能不对. 是右栏正下方,不是APP正下方. 是操作按钮,不是选择,然后是无效的操作. 没有一个和动作相关的实际操作. 设计有问题.」确认框锁定两点：**只留真实动作按钮**、**贴右栏内容区底部**。

**已核实事实**：截图浮条用 `fixed bottom-4 left-1/2 -translate-x-1/2` 锚定整个视口，横跨左侧导航、压住底部状态栏；8 个元素里 6 个是选择/统计控件（已选 N 项 / 本页全选 / 本页全不选 / 清除 / 可重试统计 / 可取消统计），只有「重试」「取消选中」两个是真实动作。`style.md §2` 的「视口底部居中 + 必须有全选」正是被推翻的旧标准（BUG-393）。

**处置**：
- `SelectionBar` 由 `fixed` 改 `absolute bottom-4 left-1/2`，锚点由调用方 `relative` 内容区提供：下载域 = `PageTemplate` 根（本次加 `relative`），剧集墙/items = `MediaLibraryPanel` 已有主区锚点。
- 下载浮条只保留 `dl-batch-retry` / `dl-batch-cancel` 两个真实动作（数字=可作用集、disabled 同源，BUG-249/976 不变）；删除 `SelectAllButtons` / 清除 / 计数 / 两处统计与对应 testid，`count` 改可选 prop（剧集墙/items 仍传，不受影响）。
- 同步改写 `style.md §2`、旧 `verify_bug393_selection_standard.cjs`（作废声明 + S2 反断言）、`ui-entries.md`、`feature-download.md` §4 + 台账 M12；i18n 已无引用的选择/统计键按最小 diff 保留（全语种门禁为存量红，不扩大范围）。

**明确不改**：行级复选框（选择由它逐条完成）、两个动作的可作用集口径与写端点、剧集墙/items 的浮条内容（用户本次点名下载域）。

**验收证据**：`verify_bug1367_batch_action_bar.cjs` 旧实现 2 passed / 5 failed + exit 1 → 常态 7/7 + 牙齿 5/5；`--live` 真栈几何判据（相对 `<main>` 中心 ±6px、底距 ≤24px 不压状态栏、不跨侧栏、只有两个动作按钮）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| W1 | 勾选下载行后，浮条贴在**右栏内容区正下方**，不再横跨左侧导航、不再压住底部状态栏 | `verify_bug1367_batch_action_bar.cjs` L1/L2/L3 | `OK` 或 `NG: ...` |
| W2 | 浮条里只有「重试 / 取消选中」两个按钮，没有已选计数、本页全选、本页全不选、清除、可重试/可取消统计；点重试或取消仍然真的执行 | 同上 S3/S4/S5 + L4 | `OK` 或 `NG: ...` |

```text
BUG-1367 W1=OK W2=OK
```

## 四十七、2026-12-14 剧集详情标签数量挤占下方内容（BUG-1368，实现待验收）

用户原话：「标签的数量问题,需要限制标签数量,控制标签高度,占位2行/3行(?). 不然会造成下面内容被占用,影响正常功能.」确认框锁定：**固定 2 行 +「+N」就地展开**，超出上限的标签通过展开入口可见。

**已核实事实**：用户截图详情标签区约 14–15 个标签铺满 5 行，把下方「选集 14 / 简介」Tab 与剧集列表顶下去。真栈确认最高 15 标签作品「有五个姐姐的我」，折起态标签容器 `h=40px`（2 行）而完整内容 `scrollHeight=99px`（5 行）。历史 V11 早已裁定「最多显示 N 个 +「+M」，完整集合在展开后可见」，本次按用户裁定落到固定 2 行。

**处置**：
- 新增 `src/domains/media/tagOverflow.ts::visibleCountInRows()/hiddenCount()/needsExpand()` 作纯计算唯一真源，按 DOM `offsetTop` 真实分行（标签名长短差异大，不能按标签数硬算行数）。
- `SeriesDetail.tsx` 标签容器折起态 `maxHeight=TAG_ROW_CLAMP_PX(40px≈2行)` + `overflow-hidden`；「+N」按钮放容器**外**（否则被裁剪且参与换行）；展开态取消限高、按钮变「收起」；切剧集 `tagsExpanded/hiddenTags` 归零防泄漏。
- 标签仍走唯一原语 `TagToken`（BUG-963 纯文字口径），只给原语加 `data-tag-token="1"` 供测量识别，不改视觉、不引入第二套彩色胶囊。
- `ui-entries.md` 登记 `series-tags-expand`；V11 决策档追加落地记录。

**明确不改**：标签文案/配色与 `TagToken` 视觉（BUG-963）、选集 Tab 与简介互斥结构（BUG-593）、标签区在总览块中的位置（BUG-635 上下互换）、展开文案复用现有 disclosure i18n 键。

**验收证据**：`verify_bug1368_tag_overflow.cjs` 旧实现 6 passed / 5 failed + exit 1 → 静态 11/11；B1–B5 真跑纯函数；5 组牙齿（去限高/去展开按钮/恒挂按钮/复制第二套渲染/篡改计数）16/16；`--live` 15 PASS / 0 FAIL（折起 ≤44px、Tab 相对外层容器间距 12px≤24px 且在视口内、+8 展开后 99px 全部可见且按钮变收起）。`tsc --noEmit` 干净；git-bug `BUG-1368`（`/_/issues/e2ea68e`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| X1 | 剧集详情标签区最多占 2 行，下方「选集 / 简介」Tab 和剧集列表不再被顶下去；标签仍是原来的纯文字样式 | `verify_bug1368_tag_overflow.cjs` S1/S3 + L1/L2 | `OK` 或 `NG: ...` |
| X2 | 标签多时末尾出现「+N」，点开就地显示全部标签、按钮变「收起」；切到标签少的剧集不出现该按钮 | 同上 S2/S4 + B1–B5 + L3a/L3b | `OK` 或 `NG: ...` |

```text
BUG-1368 X1=OK X2=OK
```

## 四十八、2026-12-15 识别出的脏水印按源在入库时标示（BUG-1370，实现待验收）

用户原话：「水印和入库水印对应，如果有黑名单水印，入库的时候直接标示出来，这个做了吗？测试验收过没有？」补裁：「自己评估，我只要正确的标示状态(不需要详细,需要认识视频态)。记住数据绑定的是源，不是笼统的集。」

**先纠正我此前的错**：上一轮把 TG 插件域的两条裁定错套到媒体库域——BUG-1352 D1「配置三态由人标，不替人标正常」、BUG-1362 W4「入库不被水印拦截」。这两条管的是 A 域，不是 B 域「把识别到的脏标到源上」。本次按域边界重做。

**已核实事实**：探测已能产出 `probes[key].result.watermark.verdict`（0/1/2），但 `submitIngest` 只发 `chatId/messageIds`，`enqueueCacheTask` 契约无 verdict 字段；后端 `EnqueueCacheReq` 也无该字段，T0 登记（`routes.rs:2541`）建的 `media_item` 恒为默认 0。verdict 当时只有入库后人工裁定（`PATCH .../watermark/candidates/:cid`）一个写入口。

**处置**：
- 新增纯函数 `domains/tg/ingestWatermarkVerdict.ts::ingestWatermarkVerdicts()`：按 `unit.key` 取探测 verdict，严格 `===2` 才算命中，按成员 messageId（源）映射；0/1/null/非法/未探测都不写；同集多源互不扩散。
- `submitIngest` 收集后经 `enqueueCacheTask.watermarkVerdicts` 按批切片下发；后端 `EnqueueCacheReq::watermark_verdicts` 接收，T0 登记循环在**该源条目**建好后用同一个 `update_media_item` 内核写 `media_item.watermark_verdict=2`（写失败只记日志、不阻断入库）。
- 规格 `feature-watermark-blacklist.md §12.3` BL14 落地记录。

**明确不改**：BUG-1352 D1（0/1 不自动写，"正常/原厂"仍由人在媒体库裁定）、BUG-1362 W4（入库不弹确认、不按水印拦截）、黑名单配置三态与候选 `listState` 派生、媒体库三处渲染（写入即自动显示）、verdict 真源字段仍是 `media_item.watermark_verdict`。

**验收证据**：`verify_bug1370_ingest_watermark_by_source.cjs` 旧实现 1 passed / 13 failed + exit 1 → 静态 14/14 + 牙齿 20/20 + `--live` 22/22（L0a/L0/L0b/L1–L5：入队成功、T0 已落库、脏源 verdict=2、同批未标源保持 0、清理后假 ref 无残留）。Rust 单测 `ingest_source_is_dirty_only_accepts_exact_two_bug1370` 1 passed；水印旧判据回归 5+6+7+8 全绿（BUG-1362 W4 未被推翻）。git-bug `BUG-1370`（`/_/issues/a68f4a9`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Y1 | 探测识别为脏水印的视频，点入库后到媒体库看该条目，「内容源判定」直接显示「第三方脏水印」（不用再手动标） | `verify_bug1370` S5/S6 + B1 + L2 | `OK` 或 `NG: ...` |
| Y2 | 探测为正常/未探测的视频入库后仍是未标注，不会被自动标成「优质/正常」；同一集里另一个脏源不受影响 | 同上 B2/B3/B4/B5 + L3 | `OK` 或 `NG: ...` |

```text
BUG-1370 Y1=OK Y2=OK
```

## 四十九、2026-12-15 水印组合判定与黑水印行标记（BUG-1373，实现待验收）

用户原话：「黑水印被检出,但是原标示位没有标示. 错误死循环…」「水印逻辑也是脑残, 黑->污染水印,白名单->官方水印无法去除,剩下的是未筛选的水印,没选择不清楚什么水印,我给你个水印你能直接告诉我是不是官方水印吗? 什么乱七八糟的逻辑. 如果一个视频有黑+白->污染视频,如果一个视频全白->官方视频,如果一个视频白+未知->???」

**已核实事实**：① `TgFilterPanel.tsx::watermarkMarkVerdict` 只读已入库 `media_item.watermark_verdict`，未入库探测 verdict 被丢弃 ⇒ 探测出黑水印行上标示位仍为空；② 后端 `probe_mark_verdict(admitted_texts, ocr_ok)` 只要 OCR 有准入文字就判脏 2，白名单文字与未登记文字一视同仁；③ 名单态文案是「黑（水印）/白（非水印）/新」，与用户语义相反。

**处置**（BL15，规格 `feature-watermark-blacklist.md §14`）：
- 语义：黑名单=污染水印、白名单=官方水印、未登记=未知；视频态组合推导：有黑（含黑+白）→污染 2；全白（非空）→官方 1；白+未知 / 仅未知 / 中间态 / 无识别文字→未定 0；OCR 不可用→未标注 0。
- 后端 `probe_mark_verdict(list_states, ocr_ok)` 按组合推导，`probe_frames_watermark_mark` 先查 `probe_list_states_for_texts()` 再判 verdict；前端 `deriveWatermarkVerdictFromStates()` 同口径。
- 前端 `watermarkMarkVerdict` 组合已入库 verdict 与未入库探测派生 verdict（`Math.max`），未入库行渲染层仍只展示黑水印（BL13 保留）；登记黑/白后即时重算探测 verdict；组级聚合按组合语义；按集跳过规则命中污染判定。
- 入库透传只写确定态 1/2（`ingestWatermarkVerdicts` / 后端 `ingest_source_verdict` 按源写入）。
- 文案：黑=污染水印、白=官方水印、未登记=未知（媒体库 verdict 文案同步为 官方水印/污染水印）。

**明确不改**：未入库行不展示 OCR 原文、水印不拦截入库（BL6/BL13）、名单三态配置与候选派生、verdict 真源字段 `media_item.watermark_verdict`。

**验收证据**：`verify_bug1373_watermark_combination_verdict.cjs` 常态 6/6 + `--teeth` 14/14；`verify_watermark_manual_verdict_source.cjs` 17/17；`verify_watermark_verdict_mark.cjs` 15/15；`verify_watermark_group_probe.cjs` 33/33；`verify_bug1370_ingest_watermark_by_source.cjs` 20/20；`verify_watermark_probe_recognized_texts.cjs` 16/16；`verify_watermark_color_ingest_confirm.cjs` 14/14；Rust 单测 `watermark_candidate_tests` 14/14。`npm run build` 通过。git-bug `BUG-1373`（`/_/issues/49ec1dd`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z1 | 探测检出黑名单水印后，TG 命中行原标示位直接出现「污染水印」标记（不用先入库） | `verify_bug1373` C3 + `verify_watermark_verdict_mark` V4 | `OK` 或 `NG: ...` |
| Z2 | 探测结果每条水印文字直接显示态：黑名单=污染水印、白名单=官方水印、未登记=未知；登记为黑/白后行标记即时刷新 | 同上 C2/C4/C6 | `OK` 或 `NG: ...` |
| Z3 | 视频组合判定：黑+白=污染、全白=官方、白+未知或仅未知=未定；入库后媒体库按源显示对应状态 | 同上 C1/C5 + `verify_bug1370` B2/B3 | `OK` 或 `NG: ...` |

```text
BUG-1373 Z1=OK Z2=OK Z3=OK
```

## 五十、2026-12-15 手动创建的已有剧集无法入库（BUG-1374，实现待验收）

用户原话：「该剧集是手动创建的，没有可归档的键，无法归入；请选择由 TG 入库创建的剧集，或新建一个。存在且绝对存在的媒体库剧集，无法入库，这是连基础逻辑都不遵守了吗？什么逻辑？」

**已核实事实**：① 入库弹窗剧集列表对 `filingKey` 为空的手动剧集 `disabled` 并标注「手动创建 · 不可归入」，预选也跳过它（`TgPanel.tsx` BUG-1330 修复）；② 后端 `enqueue_cache_task_core` 对 `seriesId` 指向手动剧集（`source_key IS NULL`）返回 422；③ worker `ensure_series` 只按 `source_key` 反查，没有按剧集 id 定位目标的路径。

**处置**（推翻 BUG-1330 的「手动剧集不可选」，规格 `feature-ingest.md §2` 判据 7 / `ING-6`）：
- 前端：预选不再按 `filingKey` 过滤；列表任何剧集都可点选并显示集数/更新时间；submit 带 `seriesId`，不再以 `!chosen.filingKey` 拒绝。
- 后端：`seriesId` 指向存在的手动剧集时钉 `series-id:<id>` 到 `cache_task.series_key`（保留键，与 `tg:*` / `item:*` 键空间不相交）；worker `ensure_series` 见该前缀即按 id 命中既有剧集，不改标题、不参与 caption 推导与同名去重；目标已删/键非法 ⇒ 阻断，不另建同名剧；id 不存在 ⇒ 404。有 `filingKey` 的剧集仍走 `source_key` 反查。

**明确不改**：手工剧不参与自动同名的 `find_series_by_canonical_title`（MEDIA-RULES V6）、入库编号与季逻辑、未选剧时的新建路径。

**验收证据**：`verify_bug1374_manual_series_filing.cjs` 常态 9/9 + teeth 4/4 = 13/13；`verify_bug1330_filing_target_guard.cjs` 改口径后 6/6；Rust 单测 `bug1374_manual_series_is_valid_filing_target` 1/1（入队成功 + 按 id 钉住 + worker 命中 + 目标已删阻断 + 不存在 id 404）。git-bug `BUG-1374`（`/_/issues/afa7684`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z1 | 入库弹窗里手动创建的剧集可点选，不再显示「不可归入」，行上显示集数与更新时间 | `verify_bug1374` F1/F2/F5 | `OK` 或 `NG: ...` |
| Z2 | 选手动剧集后点入库：本批内容归入该剧对应季/集，不新建同名剧、不报 422 | 同上 F4 + Rust C1/C2 | `OK` 或 `NG: ...` |
| Z3 | 记忆/同名预选可命中手动剧集；有归档键的剧集仍按原口径归入；目标剧被删则不另建 | 同上 F3/B3/B4 + Rust C3 | `OK` 或 `NG: ...` |

```text
BUG-1374 Z1=OK Z2=OK Z3=OK
```

## 五十一、2026-12-15 摘除来源时本地字节已不存在误报失败（BUG-1375，实现待验收）

用户原文（日志）：「[2026-12-15T10:54:14.460Z] 来源已摘除，但本地字节删除失败：系统找不到指定的文件。 (os error 2)」

**已核实事实**：`delete_media_item_core` 的 `std::fs::remove_file` 分支把所有错误（含 `ErrorKind::NotFound`）记成 `bytes_error`，前端 `SeriesDetail.confirmDetach` 见 `bytesError` 就弹失败提示；来源本身已成功摘除。

**处置**：`NotFound` = 字节已不在盘上、删除目标已达成（幂等），不记 `bytes_error`、不 warn、不弹失败；其余真实 IO 错误保持原样（如实 `bytesError` + warn + 兜底回收提示）。规格 `feature-ingest.md §2` 判据 8。

**验收证据**：`verify_bug1375_missing_bytes_idempotent.cjs` 常态 3/3 + teeth 2/2 = 5/5；Rust 单测 `bug1375_missing_bytes_are_idempotent_success` / `bug1375_real_io_error_still_reports_bytes_error` 2/2。git-bug `BUG-1375`（`/_/issues/89f3c39`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z1 | 摘除来源且文件已不存在时，不再弹「删除失败 os error 2」 | `verify_bug1375` B1/B2 + Rust C1 | `OK` 或 `NG: ...` |
| Z2 | 真实删除失败（如路径是目录/权限不足）仍弹出失败原因 | 同上 B3 + Rust C2 | `OK` 或 `NG: ...` |

```text
BUG-1375 Z1=OK Z2=OK
```

## 五十二、2026-12-15 一个视频两颗入库按钮且频道详情缺水印检测（BUG-1376，实现待验收）

用户原话：「一个视频为什么出现2个入库按钮? 这什么逻辑? 还有普通频道->数据点进去为什么就没有水印检测了? 水印检测的逻辑大致正确,但是功能布局,显示,都有问题. 这些都需要重新评估,设计.」

**已核实事实**：① 深链相册场景 `MessageBubble.fixedIngest` 与 `LinkEmbeds.actions` 同时渲染 `ingest` / `ingestGroup`，同卡最多出现两颗主入库按钮；② 旧「缓存入库」在 `replacement.group` 存在时实际调用 `onLinkIngestGroup(group)`，与「整组入库」写同一组消息号；③ 水印探测入口只存在于 `FilterCacheDialog` / `ItemEditDialog`，普通频道视频详情 `TgCardDetail` 没有承载面。

**处置**（设计档 `docs/design/decisions/tg-ingest-watermark-ui-unification-2026-12-15.md`，规格 `docs/rules/tg-card-standard.md`）：
- 新增纯函数 `selectIngestActions({ hasSingle, groupSize })` 作为唯一选择器：相册（groupSize>1）只出 `ingestGroup`，单条只出 `ingest`，无目标两颗都不出。TgPanel 两处渲染点共用该函数；深链相册删除「缓存入库」隐式入队整组的分支。
- `TgCardDetail` 新增 `watermarkProbe` 承载槽，不进 `data-card-action` 白名单；普通频道视频详情挂载 `TgWatermarkProbe`，复用 `/api/tg/monitor/probe` 与 BL15 `deriveWatermarkVerdictFromStates()`，显示三态判定与逐条名单态，探测失败不影响入库动作。
- 不改水印名单读写、入库目标选择、BL15 组合语义与既有按钮顺序。

**验收证据**：`verify_bug1376_tg_ingest_watermark_ui.cjs` 常态静态 9/9 + teeth 12/12 + `--live` 12/12；`verify_bug1313_1314_single_card.cjs` teeth 5/5 + live 10/10（主入库动作合计一次）；`verify_bug1269_deep_link_ingest.cjs` 静态+牙齿 18/18 + live 27/27；`verify_bug1373_watermark_combination_verdict.cjs` 6/6、`verify_bug1362_unregistered_watermark_hidden.cjs` 5/5、`verify_tg_card_standard.cjs` 与 `verify_bug1363_action_order.cjs` 均 PASS。`npm run build`（tsc+vite）通过；`check-docs.py` fail=0。交付：`bin/orig-hub.exe` 于 2026-12-15 19:55:59 更新（sha256 `1b7f770d…d6cd1a2f`，可回退备份 `bin/orig-hub.exe.retired-20261215-195624`），两个 sidecar 未变更；`check-delivery.py` PASS。git-bug `BUG-1376`（`/_/issues/0af60ab`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z1 | 同一条视频/相册只显示一颗主入库按钮：单条为「缓存入库」，相册为「整组入库」，展开前后位置不变 | `verify_bug1376` P1–P3/S2/S3/R1 + `verify_bug1313_1314` R3/R5 | `OK` 或 `NG: ...` |
| Z2 | 普通频道 → 数据 → 视频详情内出现「检测水印」，点后显示未确认/官方水印/污染水印与逐条名单态 | `verify_bug1376` S4–S6/R2/R3 | `OK` 或 `NG: ...` |
| Z3 | 原有「应用内打开」、深链入库、水印判定与入库目标选择未被改动 | `verify_bug1269` 全量 + `verify_bug1373` 6/6 + `verify_tg_card_standard` | `OK` 或 `NG: ...` |

```text
BUG-1376 Z1=OK Z2=OK Z3=OK
```

**2026-12-17 二次复报事实**：用户补充「频道->内容,视频,链接都有. 链接也是指向视频.」真栈审计发现普通频道消息缩略图带负 chatId（实测 `-1001102281440`），视频详情已展开却没有 `tg-channel-watermark-probe`。首轮覆盖判定漏掉的数字守卫是 `view.channelId > 0`：它把 Telegram 频道/群的负数 id 判成无会话 id。

**二次处置**（规格 §9.15 / 判据 §5.2 / 卡片标准 §4）：承载守卫固定为 `view.channelId !== 0 && view.messageId > 0`；零值仍不探测，负 id 正常探测。唯一承载模板、BL15 判定、动作白名单与后端写路径不变。

**二次验收证据**：修复前静态 11/13（S7/S10 红）、真栈超时 12/15；修复后静态 13/13、teeth 16/16（装回 `view.channelId > 0` 与无入口旧形态必红）、`--live` 负 chatId 夹具 18/18。S5 指纹 `1174930efd0196ec751e717197c16834931917363a5ca0777a6ee78f02d26779` → 突变 `8b4f6c3cea20b0e7dce18e0fed22d42c3b81501744c833f1d328132af3027a47` → 原位恢复同指纹并复绿。尚未出 bin，用户可见结果待本机验收。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z4 | 真实频道（chatId 为负，如 `-100…`）→ 内容 → 视频、以及指向视频的链接，展开后都有「检测水印」；点击后显示三态判定与 OCR 逐条名单态 | `verify_bug1376` S10/T2/R2/R3 | `OK` 或 `NG: ...` |
| Z5 | 收藏/深链替换卡的水印入口与普通频道同源，不重复按钮、不丢探测；原有入库按钮仍一颗 | `verify_bug1376` S7/S8/R4/R5 + `verify_bug1313_1314` | `OK` 或 `NG: ...` |

```text
BUG-1376 Z4= Z5=
```

## 五十三、2026-12-15 OCR 漏检 xunse.org 且候选无法人工纠正（BUG-1377，实现待验收）

用户原话：「现在识别度还有问题. xunse.org没识别出来,能不能手动纠正对应文字的正确率的?」截图里右下 `xunse.org` 人眼可读，但 OCR 候选列表没有该文字；原候选面板只能裁定官方/污染/忽略，不能补录漏检文字、不能纠正错字，也没有可信度展示。

**已核实事实**：① `media_watermark_candidate` 只有 OCR 文字与 verdict，没有人工证据字段；② PATCH `WatermarkCandidatePatch` 只有必填 verdict，任何补录/改字都只能走「裁定」语义，且无法把证据写入与 `media_item.watermark_verdict` 写入分开；③ TG 入库前探测没有 item id，本轮不落人工候选。

**处置**（设计档 `docs/design/decisions/watermark-manual-candidate-correction-2026-12-15.md`，规格 `feature-watermark-candidate-backend.md §10`）：
- 候选表新增 `source` / `confidence` / `original_text`，旧库按列探测幂等 ALTER；OCR 候选默认 `source='ocr'`、`confidence=0`。
- 新增 `POST /api/media/items/:id/watermark/candidates/manual` 补录漏检文字；PATCH 契约改为可选 `text` / `confidence` / `verdict`，原位纠正只写候选表，只有显式带 `verdict` 才写 `media_item.watermark_verdict`。人工候选按 `blacklist_fold(text)` 幂等合并，纠正保留 `original_text`。
- 媒体库条目编辑框新增补录输入（文字 + 0–100 可信度）、逐条「纠正文字」及来源/可信度/原识别展示；`normalizeWatermarkCorrection()` 是前后端同源的可见字符 + 数值范围门禁。人工可信度只作展示与排序，不作机器判定阈值。

**明确不改**：不改 OCR 模型/阈值；不自动写 verdict；判定权仍 100% 在人；不改 BL15 黑白未知组合语义；不在 TG 入库前探测持久化人工候选。

**验收证据**：`verify_bug1377_manual_watermark_correction.cjs` 常态 `--live` 18/18（静态 9 + 纯函数 5 + 真浏览器 R0–R3，含补录 `xunse.org`/95%、纠正 `xuns e.org`→`xunse.org`/90% 保留原识别、登记黑名单后候选即时命中，全程 verdict 仍为 0）、`--teeth` 16/16；`cargo test --manifest-path download-engine/Cargo.toml -p orig-media --lib -- --test-threads=4` 568 passed / 0 failed；`npm --prefix tauri-shell run build` 通过；`check-docs.py` fail=0 warn=4 skip=2。交付：用户授权后由 `hub.py` 停 release，`deliver.sh --engine` 重建并落 `bin/`；`orig-hub.exe` 22:19:36（sha256 `99255942…dcb388`），`orig-daemon.exe` 22:12:16（sha256 `3111caa7…bf59`），`orig-tg.exe` 22:12:07（sha256 `49d0d086…fb3d`）；pending sidecar 已 apply、无残留占用，最终 `check-delivery.py` PASS。git-bug `BUG-1377`（`/_/issues/4ed59ea`，OPEN）。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| Z1 | 媒体库条目编辑框的水印候选区可输入 `xunse.org` 与可信度 95，补录后列表出现「人工 95%」 | `verify_bug1377` R1 + S1/S7/S8 | `OK` 或 `NG: ...` |
| Z2 | 已识别错字可原位纠正文字与可信度，列表显示「原识别」，条目的官方/污染判定不被自动改写 | 同上 R2 + S3/S5 | `OK` 或 `NG: ...` |
| Z3 | 老库升级后原 OCR 候选仍可见，补录/纠正重复文字不产生第二行；登记黑名单后候选即时命中，人工可信度只显示不参与自动裁定 | `verify_bug1377` S2/R3/T1/T2 + Rust 迁移与幂等单测 | `OK` 或 `NG: ...` |

```text
BUG-1377 Z1=OK Z2=OK Z3=OK
```

## 五十四、2026-12-16 筛选入库目标被上次剧集记忆覆盖（BUG-1378，实现待验收）

用户原话：「数据无法正确入库. 15集->入库->其他. 这什么逻辑?」，澄清：「回复错误. 可能是没进正确的剧集,但是这不应该,因为是从筛选->入库的? 反正检查一下,找不到问题就延期.」

**已核实事实**：真栈 `/api/tg/monitor/filters` 有多条 `hits=15` 规则，确认「15集」来自筛选命中数；`series 967` 有 15 集且全 `main`，今日仅新增 1 条，故不把具体错归目标认定为它。代码链坐实缺陷：筛选入库弹窗仍传 `memoryTitle`，预选优先级 `mem ?? same` 让 localStorage 的上次剧集压过筛选名同名剧；提交 `seriesId: chosen.id` 后后端按 id 钉住 `cache_task.series_key`，筛选名同名剧失去优先权。

**处置**（规格 `feature-ingest.md §2.4` + `ING-7`）：
- 新增 `domains/tg/ingestTarget.ts::pickIngestTarget()`，目标预选收敛为「默认标题/筛选名精确同名 > 上次记忆 > 不选」；`trim` 后比较，不改入参。
- `TgPanel.tsx` 挂载预选改调纯函数，删除 `mem ?? same`；BUG-595 记忆写入与非筛选路径无同名时的回落保留。
- 后端 `seriesId → cache_task.series_key` 与 `contentType` 语义不动。

**明确不改**：不改后端归档键、不改 worker 落位、不改内容类型、不清理用户历史记忆；只改预选优先级。

**验收证据**：`verify_bug1378_filter_ingest_target.cjs --teeth` 12/12（常态 S1–S5 + D1–D4 共 9/9，3 组牙齿装回记忆优先/旧优先级/去精确匹配必红）；`npm --prefix tauri-shell run build` PASS；`check-docs.py` fail=0；`check-decisions.py` warn 0；`git diff --check` clean；提交 `24bebdfc`。git-bug `BUG-1378`（`/_/issues/b37da38`，OPEN / `stage:完成`）。用户已授权出 bin；2026-12-16 03:06 已停 release 并重打壳替换 `bin/orig-hub.exe`（sha256 `3546eeefc12e4abf26b50c97e3807faa2ff5554c3c47b6c856846e9a45586b74`）；`check-delivery.py PASS`，probe 无占用无 pending。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| W1 | 同 chat+组有上次入库记忆时，从筛选命中点「缓存入库」，弹窗预选的是筛选名同名剧 | `verify_bug1378` S2 + D1 + 牙齿 T1/T2 | `OK` 或 `NG: ...` |
| W2 | 筛选名在剧集目录无同名剧时，仍预选上次剧集，记忆便利不丢 | 同上 D2 | `OK` 或 `NG: ...` |
| W3 | 提交后只归入预选剧，不另建同名剧；内容类型与原来一致 | S4 + 后端 `seriesId` 钉住判据不变 | `OK` 或 `NG: ...` |

```text
BUG-1378 W1=OK W2=OK W3=OK
```

## 五十五、2026-12-16 失败入库任务把内部键当标题、消息号当文件名（BUG-1380，实现待验收）

用户原话：「下载为什么只认出一个莫名奇妙的标题,连基础的文件名都识别不了吗? 那下载了个什么?」截图任务 `m:86420000:8642000041` 为失败任务：`done=0`、大小未知、频道不可访问，**没有拿到字节，也就没有真实文件名**。

**已核实事实**：① daemon `cache_view()` 无标题时把 `item_key` 填进 `TaskView.name`，前端 `toCacheTask()` 抄成 `TgCacheTask.title`；② `ingestDisplayName()` 只判「标题非空」，于是把裸键当人类标题，绕过既有 `describeItemKey()`；③ `IngestDetailSheet` 无 caption/fileName 时用 `#<messageId>` 兜底，把消息锚点放进文件名列。

**处置**（决策档 `docs/design/decisions/failed-ingest-task-display-2026-12-16.md`）：
- 新增 `isStorageLocatorKey()`，识别 `m:` / `g:` / `b:` 三类存储键；`ingestDisplayName()` 遇到这类「标题」回落人话定位行，真实标题行为不变。
- 行 hover 与可见标题同源，不再单独暴露裸 `itemKey`；来源坐标仍由「查看来源」按钮承载。
- 新增 `ingestEntryTitle()`：有 caption/fileName 时展示它们（空白 caption 回落 fileName），两者全缺时显示 i18n「未获取到文件名」，不再拿 `#<id>` 冒充文件名。

**明确不改**：不改 `cache_task` schema、`itemKey` 聚合语义、`groupKey == itemKey` 契约；不改 daemon 字段形状；不改失败任务重试/取消动作集。

**验收证据**：`verify_bug1380_failed_task_display.cjs --teeth` 14/14（S1–S5 + D1–D5 + 4 组牙齿）；`verify_bug1378_filter_ingest_target.cjs --teeth` 12/12；前端 `tsc --noEmit` PASS；`check-docs.py` fail=0 warn=4 skip=2；`check-decisions.py` OK；`check-i18n-keys.py` 922（与本轮前基线一致，未新增违规）；`git diff --check` clean。git-bug `BUG-1380`（`/_/issues/b4ce911`，OPEN）。

**bin 交付**（2026-12-16，用户授权后随 BUG-1379 G6 同批）：`hub.py release stop` → `deliver.sh --engine` 重建 release 引擎 → 单独 `npm run tauri:build` 成功 → `bin-update.py apply` 两个 sidecar（`matches_source: true`，未杀进程）→ 拷入新壳 → `check-delivery.py PASS`（三产物时间戳均新于源码）。`bin/orig-hub.exe` sha256 `3b54704f49a0f2e7799a5f42514b69a7a9d61fa2f1f6e97b955d311000c987c6`、`bin/orig-daemon.exe` sha256 `cea53ef5d3b3665e8993a1d330c6d9d8929f9fc655666e4fba259e73629e734f`、`bin/orig-tg.exe` sha256 `cfd24211ed9fa8215bbeb532506898a0150b1cf0f94b657e60bebff0de9d5e2a`；probe 无占用、无 pending 残留。当前 release 为 DOWN，双击 `bin/orig-hub.exe` 即可验收。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| V1 | 失败任务行不再显示 `m:86420000:8642000041`，改为「消息 8642000041 · 频道 86420000」一类人话定位 | `verify_bug1380` D1/D2 + S2 | `OK` 或 `NG: ...` |
| V2 | 点开明细，缺 caption/fileName 的条目显示「未获取到文件名」，不再显示 `#8642000041`；「查看来源」仍能定位到原消息 | `verify_bug1380` D4/D5 + S3 | `OK` 或 `NG: ...` |
| V3 | 有真实标题的入库行与有文件名的明细条目显示不变；重试/取消动作未丢 | `verify_bug1380` D3 + `verify_bug1378` 全量 | `OK` 或 `NG: ...` |

```text
BUG-1380 V1=OK V2=OK V3=OK
```

## 五十六、2026-12-16 BUG-1379 / G6 Studio 上传编排（实现待验收）

用户 2026-12-16 在 G4 落地后选择「做 G6 后一起出 bin」，授权实现登录态承载 UI、逐片 HTTP 编排、上传结果回传与 bin 交付。精确契约来自 EE 交接稿 `28fbf2c7 §3/§4`，studio 侧零改动。

**已核实事实与形态差异**：EE 交接稿 §2 期望「hub 插件 + session 能力字段」，但本仓 `feature-plugins.md §4.3` 的通用能力消费层仍标「待建」、§7 反模式禁止「新插件接入需改 hub 源码」。本期在宿主内实现同一 HTTP 契约，凭据按请求传入，不新建插件能力、不改注册表；判据不变（决策档 `studio-upload-orchestration-2026-12-16.md`）。

**处置**：

- `orig-media/src/studio_upload.rs` 新增 `run_upload()`：一批只登录一次；每个 `episode.video` initiate → 按**响应下发的 `chunk_size`** 流式切片 → base64 逐片上传并收 etag → complete 传全部片 + 原始文件 sha256；单文件失败进结果列表，整批继续。
- 新增 `POST /api/media/studio/upload`：从 P6 导出目录读 manifest/content 并复用 G4 计划；凭据只在请求内存，不写配置、不进日志。
- 导出成功视图新增 Studio 上传面板（地址 / 账号 / 密码 + 开始上传）与逐文件结果面板；发送后立即清密码。
- 结果回传为本次请求的逐文件面板，**未接入全局活动中心**；全局任务类型需扩 `TaskView` 与 SSE 契约，属后续独立范围。

**明确不改**：不改 studio 接口、不改 EE BUG-467 去重、不改 G4 纯函数契约、不改 P6 导出本体与字节归属。

**验收证据**：`verify_bug1379_studio_upload_orchestration.py` 6/6（含 5 组反向证伪）；`studio_upload` 单测 8/8，其中 `run_upload_streams_by_server_chunk_and_collects_etags` 真起本地 stub HTTP：服务端下发 `chunk_size=4`，6 字节源片切成 `abcd`/`ef` 两片，两片 etag 全部进 complete，sha256 用源文件值；`tsc --noEmit` PASS；`check-docs.py` fail=0、`check-decisions.py` OK、i18n 922 存量基线未增加。

**bin 交付**（2026-12-16，用户「做 G6 后一起出 bin」授权）：`deliver.sh --engine` 因 G6 改 daemon 路由先拒绝旧引擎（`sync-sidecars` 检出产物比源码旧），已按门禁重建 release 引擎；单独 `npm run tauri:build` 成功后拷入新壳。`check-delivery.py PASS`，三产物哈希同 BUG-1380 段（壳 `3b54704f…987c6`、daemon `cea53ef5…e734f`、tg `cfd24211…d5e2a`）。release 当前 DOWN，双击 `bin/orig-hub.exe` 验收。

**待用户提供的必要条件**：studio 测试账号（建议 editor，免审便于验证前台可见）与网关地址；未提供前不做真 studio UAT，只有本地 stub 契约验收。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| U1 | 导出成功后出现「上传到 Studio」面板，填地址/账号/密码可启动；密码发送后被清空 | `verify_bug1379` A15/A16 + 前端 `studio-upload-*` testid | `OK` 或 `NG: ...` |
| U2 | 一个 P6 导出目录逐视频上传，结果面板逐文件显示已上传/失败与片数；服务端下发多大分片就按多大传 | `studio_upload` mock HTTP 真跑 + `verify_bug1379` A9/A10 | `OK` 或 `NG: ...` |
| U3 | 某个文件失败不影响同批其他文件；hub 不重复造去重，studio 前台可见性由 studio 审核策略决定 | `verify_bug1379` A11–A13 + EE BUG-467 契约不变 | `OK` 或 `NG: ...` |

```text
BUG-1379 U1=OK U2=OK U3=OK
```

## 五十七、2026-12-16 相册封面 EP 提示继承到全部入库入口（BUG-1382，实现待验收）

用户原话：「入库标题识别问题. 命名有 EP 了,为什么没有识别,多集入库从 1 开始了？」并追问「应该还有遗漏的吧? 我记得之前单个入库也有好几次有问题.多个应该更多.」

**已核实事实**：同一 TG 单元中 photo caption 带 `#《韵母攻略》 EP9`～`EP13`，配对 video 的 caption 为空、文件名只是 `12月12日(35).mp4` 一类通用串。组徽标遍历全单元成员，能看到 EP；原入库种子只解析 video 自身，提示在进入 `buildLandingRows()` 前丢失。扩展审计确认不只筛选批量：频道单条、频道整组、深链单条/整组、链接卡重归也只读视频自身。

**处置**：新增 `domains/tg/ingestEpisodeHint.ts::episodeHintSourceOfUnit()` 与 `withUnitEpisodeHints()`，统一「自身 caption/fileName > 同单元 caption 供体 > 自身原文」；多供体同号合并、异号回落自身原文交 `resolveAutoRule()` 判歧义，photo 只作供体不占 `LandingSeed` 行。五个 TgPanel 入口与批量/重归共用同一 `episodeHintSource`，不改 `parseEpisodeRange()` 和 `buildLandingRows()` 算法，不改展示标题语义。

**验收证据**：`verify_bug1382_album_ep_hint.cjs` 常态 18/18、`--teeth` 13/13、`--self-test` 6/6；入口扩展前先跑出 13/18、失败项 U1–U5 的红灯。回归：BUG-1219 8/8、BUG-1288 21/21、BUG-1332 17/17 + 13/13；`tsc --noEmit` PASS；`check-docs.py` fail=0（4 存量 warn）、`check-pollution.sh` OK、`check-fcs.py` 21/0、`check-eol.py --all` OK、`verify_jsx_text.cjs` OK。提交 `00f4befe`、`486ba703`。git-bug `/_/issues/025526e` 保持 OPEN / `stage:完成`，首评已回填 C13–C17 与 TDD 证据。

**bin 交付**（2026-12-16，用户确认「同意出 bin」）：`hub.py release stop` 停掉占用壳后，`bin-update.py probe` 显示 sidecar occupied=false / pending=null；`deliver.sh` 仅重建前端壳（引擎跳过，`sync-sidecars` OK），`check-delivery.py PASS`。`bin/orig-hub.exe` sha256 `abca974b1f21257082beab11e4d17e02eb1bd22c5f1b5dce3994ccb3365d5084`；`bin/orig-daemon.exe` sha256 `cea53ef5d3b3665e8993a1d330c6d9d8929f9fc655666e4fba259e73629e734f`（未变）；`bin/orig-tg.exe` sha256 `cfd24211ed9fa8215bbeb532506898a0150b1cf0f94b657e60bebff0de9d5e2a`（未变）；NSIS 安装包 `6aba47cd85fbe2feab1d1ca51e4fbd87c696fc21e1f4d61ea7cee788c7917915`、MSI `8a30a41489a5cb73d51516aac060969596be30c944124f48718bb918c562453e`。交付后 probe 仍 occupied=false、无 pending；release 保持 DOWN，双击 `bin/orig-hub.exe` 按 E1–E5 验收。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| E1 | 从筛选命中点相册「缓存入库」，弹窗落位按封面 EP9/10/11，不再是 EP1/2/3；已有季撞号时按确认的规则追加 | `verify_bug1382` B1/B7/B8 + P1 | `OK` 或 `NG: ...` |
| E2 | 从普通频道单条视频气泡点入库，弹窗也能带出同单元封面的 EP 提示 | `verify_bug1382` U2 + B9 | `OK` 或 `NG: ...` |
| E3 | 从频道整组相册入库，每条视频逐行带自己的 EP，不出现整组都从 1 起 | `verify_bug1382` U3 | `OK` 或 `NG: ...` |
| E4 | 深链入库与链接卡「修正归属」都读到同一 EP 提示，重归后落到原集号 | `verify_bug1382` U4/U5 + P3 | `OK` 或 `NG: ...` |
| E5 | 视频自身文件名有 EP 时优先；两张封面写了不同 EP 时不静默挑第一张，弹窗转为歧义确认 | `verify_bug1382` B2/B3/B5 | `OK` 或 `NG: ...` |

```text
BUG-1382 E1=OK E2=OK E3=OK E4=OK E5=OK
```

## 五十八、2026-12-17 git-bug 标签工具幂等迁移丢 stage（BUG-1384，实现待验收）

用户未直接报此缺陷；在 BUG-1360 / BUG-1376 处置中实测发现：`bug_reopen_ng.py` 与 `bug_stage_advance.py` 的 `label_delta()` 把同一个 `stage:*` 同时写进 `added` 与 `Removed`，webui 执行后目标 stage 被删掉，只留下 WAIT 标签。BUG-1360 退回后手工补回 `stage:分析`，BUG-1376 推进后手工补回 `stage:完成`。

**处置**：两个纯函数统一为「目标已存在则不 added、不 removed」，并断言 `added ∩ removed = ∅`；`WAIT:USER` / `WAIT:ASYNC` 也按存在性做幂等。不改 git-bug 服务端、不改用户签收口径。规则落点 `docs/rules/gitbug-ops.md` §二，判据 `scripts/verify_bug1384_label_delta.py`。

**验收证据**：判据先行红灯——旧实现常态 5/11（幂等分支 R2/R3/R4、A2/A3/A5 失败）；修后两脚本 self-test 各 6/6、判据常态 11/11、`--self-test` 3/3、`--teeth` 3/3（装回旧函数必红且 exit 1）。指纹 `bug_reopen_ng.py e51a6353…d53b3cff → 3142b867…24f03593`、`bug_stage_advance.py 5b78cc85…0bb79d → e2fc6c69…d688f14d`；反向突变只写临时副本，源文件指纹未变。git-bug `2c17b0a` OPEN / `stage:分析`。

| 填写位 | 你核对的用户可见结果 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| L1 | 已完成条目报 NG 退回后，git-bug 实体仍恰好一个 `stage:分析`，并带 `WAIT:USER` | `verify_bug1384_label_delta` R1–R5 + `bug_reopen_ng --self-test` | `OK` 或 `NG: ...` |
| L2 | 已完成条目转异步确认后，git-bug 实体仍恰好一个 `stage:完成`，并带 `WAIT:ASYNC` | `verify_bug1384_label_delta` A1–A6 + `bug_stage_advance --self-test` | `OK` 或 `NG: ...` |
| L3 | 重复执行同一迁移不删 stage、不动自定义标签 | `verify_bug1384_label_delta --teeth` + `--self-test` | `OK` 或 `NG: ...` |

```text
BUG-1384 L1= L2= L3=
```

## 五十九、2026-12-17 tg-ref 参考插件核心流程 NG 首报（BUG-1385，判据待确认）

用户原话：「最核心的消息监听、列出、入库流程全都有问题 … 完全是一个不能用的东西。」随后澄清 NG 口径：「对比TG插件,功能,流程,完全不对. 所以提出NG」。因此验收对象是内置 TG 工作台的功能与流程，不是页面能打开、也不是只跑通核心三项。现象与证据已写入 git-bug `a78e99f`；规格落 `docs/design/specs/feature-plugins.md` §13.3 与迁移裁定档 §8；判据落 `scripts/verify_bug1385_tg_ref_core_flows.py`、`scripts/verify_bug1385_tg_ref_parity.py`、`scripts/verify_bug1385_host_plugin_capabilities.py`。修复后实测：核心判据 `OK 8/8`、全量对照 `OK 10/10`、宿主能力 `OK 7/7`，自测分别 `8/8`、`10/10`、`7/7`；真栈 `verify_bug1132_tg_ref_coexist.cjs --phase installed` `7/7`。旧判据 `11/11 PASS` 只作不回归，不能代替功能/流程对等验收。

| 填写位 | 你核对的判据覆盖面 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| P1 | NG 对照组＝内置 TG 插件；功能/流程按 G1–G10 全量对照，禁止用「插件形态差异」豁免缺项 | `verify_bug1385_tg_ref_core_flows.py` + `verify_bug1385_tg_ref_parity.py` + `verify_bug1385_host_plugin_capabilities.py`，修复后 `OK 8/8` / `OK 10/10` / `OK 7/7`，自测 `8/8` / `10/10` / `7/7`；真栈 installed `7/7` | `OK` 或 `NG: ...` |
| P2 | 第一批差距补齐：水印探测三态、收藏快捷、入库标题/EP/水印纠正三项可见可用 | `verify_bug1385_tg_ref_gaps.py`（旧 `2/8` → 修复 `8/8`、`--self-test 3/3`、S5 装回 `if(false)` 红且字节级还原复绿）+ `verify_bug1385_tg_ref_gaps.cjs` 真栈 `6/6`；原 1385/1386 判据全绿不回归 | `OK` 或 `NG: ...` |

```text
BUG-1385 P1=NG: 对比TG插件,功能,流程,完全不对. 所以提出NG
BUG-1385 P1=NG: 怎么说呢,大致有1/3的功能相似度了. 但还是差别很大.
BUG-1385 P2=
```

2026-12-18 量化 NG 的实证差距（判据缺陷已登记，原 G1–G10 `10/10` 不再作为对等证据）：内置 TG `TgPanel.tsx` 146 个 `data-testid`（监控 25 / 筛选 75 / 缓存入库弹窗 49 / 批量 9），tg-ref 声明式 UI 只覆盖频道树 + 消息流 + 预览/详情/入库主链 + 账号 + 凭证状态。缺项按动线优先级：监控写面（service 已有 `/channels/:id/read`、`/pause`）→ 筛选规则写面（service 已有 `/filters` CRUD、`/search`）→ 缓存入库弹窗字段（token/重命名/水印标记/forecast）→ 订阅分组与收藏 → 回溯补库与批量排序 → 相册网格/历史/深链/定位。逐域判据先红后绿，细节见 `feature-plugins.md` §13.3「BUG-1385 P1 再报（2026-12-18）」与 git-bug `a78e99f` 评论。

2026-12-18 第二批写面落地（D1/D2/D3）：监控标记已读/暂停、筛选规则 CRUD、跨频道搜索三域从「只有 service 端点」变为声明式 UI 可操作。宿主新增通用 `resolveActionPath(path,row)`（action path 的 `{key}` / `$row.key` 行值替换）+ `PATCH` method + 显式 `notify` 分支，零插件分支。判据 `verify_bug1385_tg_ref_write_surfaces.py` 旧实现 `5/10` → `10/10`（self 3/3）、`.cjs` 真栈 `7/7`，S5 摘除行值替换 → `9/10` 红+还原指纹一致；`parity_deep.py` D1–D3 转绿（`0/11`→`3/11`）。剩余 D4–D11（回溯/分组/入库弹窗字段/批量排序/相册/历史/深链/定位）继续逐域推进。

2026-12-18 05:09 D1–D3 已出 bin 交付：用户「同意出 bin」后 `probe` 无占用 → `hub.py release stop` → `bash scripts/deliver.sh`（`check-delivery PASS`）→ 从新 bin 正规拉起 release。新 `bin/orig-hub.exe` sha256 `58e2616c2c83a51e555440a519526237c267a497e0fe9fb93acc1f20a38d3fb4`；sidecar `orig-daemon.exe` = `d6a539353e1ade61409f7fcaef69f8070be268697de479f91dc39acd9fc6340f`、`orig-tg.exe` = `cfd24211ed9fa8215bbeb532506898a0150b1cf0f94b657e60bebff0de9d5e2a`（源码未变、哈希与交付前一致）。交壳前端产物 `main-J8APfQ21.js` 明文命中 PATCH / 花括号占位正则 / encodeURIComponent / `plugin-action-` / `plugin-page-tab-`。release daemon 19786 / tg 19787 均 200（TG 首次未起系 dev 栈共数据根占用 + daemon 句柄滞留，停 dev + 完整 release stop/run 后恢复）。

## 六十、2026-12-17 tg-ref 配置与内置 TG 凭证不同源（BUG-1386，方案 A 修复）

用户报「该插件尚未完成必要配置，请填写后重试」，并质疑「应该延用TG插件的配置吧？为什么显示会不一样？tg二进制插件应该是两个插件前端公用的吧？」取证确认用户理解成立：tg-ref 共用内置 TG session（account 页已登录 uid=523058983），但 BUG-1385 修复时为 G7 造了插件私有 APP_ID/APP_HASH 配置页，与内置 TG 凭证真源（`/api/config.tgCredentialSource`）不同源，导致配置页要求重填、账号页已登录的显示冲突。按用户裁定的方案 A 修复：配置页改只读 detail 展示内置 TG 凭证掩码与已配置态，移除私有 `config.schema` 与写入端点；`needsConfig` 通用 422 兜底保持不动（非权限判定）。git-bug `bf1e890`。

| 填写位 | 你核对的判据覆盖面 | AI 侧判据（不用你填） | 请填 |
|---|---|---|---|
| A1 | 配置页只读展示内置 TG 凭证、不再要求重填；账号页与配置页显示一致 | `verify_bug1385_tg_ref_parity.py` G7（`OK 10/10`、`--self-test 10/10`、S5 退回旧口径红）；真栈 CDP 4/4（无私有表单、无 needsConfig、掩码 021/d5e5、账号已登录） | `OK` 或 `NG: ...` |
| A2 | 「频道内容」不再作为裸 tab 暴露，改从频道树「打开内容页」进入；不再误报「该插件尚未完成必要配置」 | `verify_bug1386_drill_page_tabs.cjs`（S1–S5 + 真栈 R1–R5，`13/13`、`--self-test 4/4`、旧实现 `7/13`、S5 移除过滤红且字节级还原复绿）；`verify_bug1386_placeholder_cta.cjs` `7/7`；BUG-1099 静态 S1–S6 与真栈 R1/R2/R3 不回归 | `OK` 或 `NG: ...` |
| A3 | 「浏览 → 打开内容页 → 消息详情」下钻链仍可用，账号/配置 tab 保留 | 真栈 R2/R3/R4：`13/13`；`verify_bug1132_tg_ref_coexist.cjs --phase installed` `7/7`、`node scripts/verify_bug1142_1143_plugin_flows.cjs` `11/11`、`verify_bug1385_tg_ref_core_flows.py` `8/8` / `parity` `10/10` / `host` `7/7` | `OK` 或 `NG: ...` |

用户对 C4 初版交互 NG 原话：「请先从「浏览」页选择频道（缺少上下文 {chatId}） ??? 如果不能直接进入,为什么放TAB? 不能前面入口直接进去吗?」。已按裁定改为 `[[ui_page]] tab = false`（缺省 true），宿主只过滤 tab 条，不影响 `?page=` 与 `drill`；判据与规格同步落在 `feature-plugins.md` §13.3。

```text
BUG-1386 A1= A2= A3=
```

## 六十一、2026-12-18 TG 三处布局回归修复后出 bin（BUG-1387）

用户三张截图首报：①订阅分组节头分隔线上下挤压；②筛选命中工作台第一行高于第二、三行且剧集条出现上下箭头；③「监控频道 / 收集规则历史」两枚可变按钮占标题栏右槽，1000+ 历史计数会继续膨胀。已按 BUG-1387 修复并提交 `00349649`：节头上下各留 4px；筛选三行统一 `h-10` 且剧集条无纵向滚动；两枚按钮下沉 `TgDomainActions`（`tg-actions-row`），计数封顶 `999+`（精确值保留 `data-exact` / `title`）。

2026-12-18 20:37 出 bin：先停 dev 栈避免共数据根占用，`hub.py release stop` → `bash scripts/deliver.sh`（`check-delivery PASS`）→ 从新 bin 正规拉起 release。新 `bin/orig-hub.exe` sha256 `f4e60e231c2acd90af7ff66b0ec4c02e58a5eac714e625eabe5b03a905da8b61`；sidecar `orig-daemon.exe` = `d6a539353e1ade61409f7fcaef69f8070be268697de479f91dc39acd9fc6340f`、`orig-tg.exe` = `cfd24211ed9fa8215bbeb532506898a0150b1cf0f94b657e60bebff0de9d5e2a`（源码未变、哈希与交付前一致）。首次拉起后 TG `exit 5`（stderr `<empty>`）；受控复现证明同一 DB/会话/端口可被 orig-tg 打开并监听，随后经 daemon 唯一入口 `POST /api/tg/restart` 恢复。最终 `19786/api/config = 200`、`19787/health = 200`，`hub.py release status` 显示 daemon 与 app 均 UP。git-bug `f1f7242` 评论并回读，阶段 `stage:验证`。


## 六十二、2026-12-18 BUG-1387 返工：按钮留在标题栏，只修面板容量（用户 NG 上一版方向）

用户对 `00349649` NG 原话：「错误修复. 我说的是按钮功能, 结果布局完全被破坏了.」——第 3 条本意是「监控频道 / 收集规则历史」**点开面板在 1000+ 下卡顿/加载不全**，上一版却把按钮从标题栏下沉到 `TgDomainActions`、多出一整行次级工具栏并改了三行高度，属于改错对象。已用 `66b2eb2a` 整体 revert 恢复布局，再按确认范围重做。

本轮修复严格限定：① 按钮仍在 `ContextBar` 标题栏右槽（真栈断言 `context-bar-header` 子树含两枚按钮、TgPanel 无下沉组件）；② 监控面板列表容器加 `min-h-0 flex-1 overflow-y-auto`（旧实现只有 `p-1.5`，外层 `overflow-hidden` 把超出行直接裁掉）；③ 监控/历史列表都用 `windowRows(rows, visible)` 截断 + 「显示更多」按页追加（纯函数 `panelCapacity.ts`，首屏/步长 100），徽标 `formatTgHistoryCount` 封顶 `999+` 且 `data-exact` 保留精确值；④ 第 1/2 条行内修复保留：订阅节 `pb-1`/`pt-1`、筛选三行 `h-10`、剧集条 `overflow-y-hidden` 与作用域命中区 `-8px`。

判据：`verify_bug1387_tg_panel_capacity.py` 静态 18/18（旧实现 6/18 红）、self 4/4、teeth 4/4；`verify_bug1387_tg_panel_capacity.cjs` 纯函数边界 10/10、teeth 5/5、真栈 L1 位置 2/2 + L3 几何 3/3（三行 40px、留白、剧集条无纵向滚动）；dev 栈 TG 数据未就绪（`tg_running=None`）时容量真栈项明示 SKIP，不假绿。S5：`windowRows→monitoredRows.map` 变异 exit 1、字节还原 sha256 一致、复绿 18/18。回归 BUG-1360 self 6/6 + teeth 18/18、BUG-1364 self 10/10 + teeth 34/34；`tsc --noEmit` 通过。证据 `tauri-shell/verify/evidence/BUG-1387/{red-baseline,s5-panel-capacity-evidence}.txt`。尚未出 bin。


## 六十三、2026-12-18 按钮位置破坏返工出 bin（BUG-1387）

用户对上一版 bin（`f4e60e231...`）连续 NG「仍然NG,破坏没被修复.」，并确认「破坏」指**按钮位置**——那一版把「监控频道 / 收集规则历史」从标题栏下沉到了内容区新行。根因不是代码：`ce786bd2` 的 rework 代码里按钮已回到 `ContextBar` 标题栏（dev 真栈 `headerMonitor/headerHistory=true`、`actionsRow=false`），但 rework 后未出 bin，用户双击的仍是旧包。

2026-12-18 23:09 出 bin：停 dev + release → `bash scripts/deliver.sh`（`check-delivery PASS`）→ 新 `bin/orig-hub.exe` sha256 `e6dabb29186a7e8d8092b4c41e23132f52319442898eded8793ece5ca8624251`（旧包 `f4e60e231...`）；sidecar 未变（daemon `d6a53935...`、tg `cfd24211...`）。新前端产物 `main-CgyOedQI.js`。首次拉起 TG 再遇 `exit 5`（stderr `<empty>`，`/api/tg/restart` 返回 500），完整 `release stop` + `release run` 后恢复：config 200 / tg health 200，`hub.py release status` daemon 61652 + app 52104 均 UP。


## 六十四、2026-12-19 BUG-1388「已缓存」状态位置固定尾槽（用户两图复报）

用户给两张命中列表截图：「内容位置的不确定性，『已缓存』位置两个不一致」。第一张（相册行）「已缓存」独占下一行，第二张（单条命中行）「已缓存」收在元信息行尾。根因：`TgCard.tsx::TG_META_LINE_CLASS` 是 `flex flex-wrap`，状态段是 `TG_META_ORDER` 末位平铺字段，窄容器 / 长标题下被 flex-wrap 单独挤到下一行。用户裁定基础规则＝内容固定位置；允许「整体显示排他」（标签行顶替、原本整体换到第二行），但不允许单个状态字段拆散漂移。

修复（只改共享模板，不动三面结构）：`TG_META_LINE_CLASS` 改 `flex flex-nowrap`；`TgMetaLine` 内 `status` 段固定 `shrink-0 whitespace-nowrap` 尾槽；`cardMetaFields` 的频道名加 `min-w-0` 与既有 `max-w-[45%] truncate` 一起承担收缩。真栈几何（app 编译 Tailwind class + 等价 DOM）：nowrap 在 320/190px 下 status 与 date 恒同行、行高 18px；旧 flex-wrap 在 190px 下 dTop=20px、行高 58px，精确复现漂移。判据静态 11/11（旧 6/11 红）+ self 5/5 + teeth 3/3 + live 6/6；S5 flex-nowrap→flex-wrap 变异 exit 1、字节还原 sha256 一致、复绿。卡片契约 21/21、标准三面零差异、tsc 通过；face_identity/unified_card 的未过项是 dev TG 无数据导致的既有 live 跳过，与本次无关。未出 bin。


## 六十五、2026-12-19 BUG-1388 出 bin（已缓存状态固定尾槽）

用户「出bin」。停 dev + release → `bash scripts/deliver.sh`（`check-delivery PASS`，verify_status_slot_rules PASS、模块边界 PASS）→ 新 `bin/orig-hub.exe` sha256 `8b9b972f33e9c7c8451de9e543a24f442241f2f6973d22dcc9dea8ccbb1eb833`（旧包 `e6dabb29...`）；sidecar 未变（daemon `d6a53935...`、tg `cfd24211...`）。首次拉起再遇 TG `exit 5`（stderr `<empty>`），完整 `release stop` + `release run` 后恢复：config 200 / tg health 200，daemon 39160 + app 14088 UP，TG lastError 清空。前端产物随本次源码重建。


## 六十六、2026-12-19 BUG-1388 判 NG 退回 + 多人评估（EE 新规 FCL）

用户对 bin `8b9b972f` 判 NG：`9eb2abb7` 的 nowrap 修复引入新破坏——截图见 `239 MB` 压成上下两行、`12/17 08:56` 拆成两行。用户裁定为整体布局设计问题，要求学 EE 新规（FCL）并多人评估。按三视角独立评审（布局/FCL/判据），结论落 `docs/design/decisions/tg-card-meta-layout-assessment-2026-12-19.md`：① 布局根因＝nowrap 只禁 item 跨行、不禁 item 内文字断行，事实字段缺 shrink-0/whitespace-nowrap；② FCL 缺口＝display[] 无 order/slot/wrap/narrow，无机器布局契约（违反 R1），建议既有 tg 契约补四字段 + check_layout；③ 判据假绿（核心）＝`verify_bug1388_status_slot.cjs` harness 手工给每个字段加了 shrink-0，测的是不可能坏的替身，全绿却漏真破坏，须重写用真实字段 class + per-field 单行/nowrap/块高断言 + DOM 等价守卫。BUG-1388 已 NG 退回 OPEN / stage:分析 + WAIT:USER，待用户从决策档 §6 三选项（A 全套推荐 / B 仅布局+判据 / C 仅当前截图）拍板后重做。本轮未改代码、未再出 bin。


## 六十七、2026-12-19 BUG-1388 用户选 A：布局根治 + 判据重写落地

用户原话：「多人Review规则也一样使用. A」。已将多人独立评审制度化（`docs/standards/multi-review.md` + `scripts/check-multi-review.py`，self 5/5、真实档 9/9），FCL display 增 `layout` 四字段与 `check_layout()` 守卫（self PASS、真实 21 contracts PASS），两件先行提交 `7024aafe`。

判据先行：`scripts/verify_bug1388_status_slot.py` 重写为 23 项静态判据，旧实现 `6/23` 红；`tauri-shell/verify/verify_bug1388_status_slot.cjs` 改为 dev Vite 页动态 import 真实 `TgCard.tsx`/`TgMediaCard.tsx`，React 渲染真实 `TgMetaLine` + `cardMetaFields`，不再手工给替身字段补类。判据提交 `1e84fcf1`。

根治实现 `0c457c2e`：`TG_META_LINE_CLASS = flex w-fit flex-nowrap`（不写 `max-w-full`，否则 status 被钳到块外）、`TG_META_ATOM_CLASS = shrink-0 whitespace-nowrap` 包住所有非 channel 事实字段、`TG_META_CHANNEL_CLASS = inline-block min-w-0 max-w-[180px] truncate` 作为唯一收缩点（固定 px，不用百分比，避免与 `w-fit` 循环依赖留下 32px 尾隙）；`TgCardDetail` 改用同一 `TgMetaLine(cardMetaFields(... includeMessageId))`，不再手写第二套 meta p。

验收实数：静态 `23/23`、self `8/8`、teeth `7/7`；真 DOM `self 7/7`、`teeth 4/4`、`live 77/77`（900/375/320/190 四宽度逐字段单行、top 一致、块高 18px、status 末位贴块尾、channel 窄容器真截断）；卡片标准三面零差异、契约 21/21、BUG-1387 静态 18/18 + 纯函数 10/10、`tsc --noEmit` 通过；`cargo test -p orig-media --lib -- --test-threads=2` 为 576 passed / 0 failed。规则文档 `docs/rules/tg-card-standard.md`、决策档与 `tauri-shell/verify/MANIFEST.md` 已同步。尚未出 bin，下一步按交付链更新 `bin/orig-hub.exe` 后交用户双击验收。


## 六十八、2026-12-19 BUG-1388 A 方案出 bin 与 release 启动故障记录

按 A 方案完成交付链：`bin-update.py probe` 显示 bin 未占用；停 dev + release；`bash scripts/deliver.sh` 重建前端与 Tauri 壳，`check-delivery PASS`。新 `bin/orig-hub.exe` sha256 `e9a8d1fc142e63965a23a92f3597959577cc2eec52291b7b26fb5dea03c579c3`（旧包 `8b9b972f33e9c7c8451de9e543a24f442241f2f6973d22dcc9dea8ccbb1eb833`）；sidecar 未变（daemon `d6a539353e1ade61409f7fcaef69f8070be268697de479f91dc39acd9fc6340f`、tg `cfd24211ed9fa8215bbeb532506898a0150b1cf0f94b657e60bebff0de9d5e2a`），前端产物 `main-NcRncnzs.js`。

release 自动拉起未完成健康验证：壳进程 UP，但 `/api/config` 与 `/api/tg/health` 均 000；`orighub-release.log` 连续记录 `[spawn_daemon] pid=... exited early: exit code: 5 after ~930ms`，`daemon.console.log` 没有新增启动记录。按既有流程完整 `release stop` + `release run` 两次仍未恢复；没有手工 `taskkill`，没有绕过 `scripts/hub.py` 管理进程。

对照取证：同一份 daemon 二进制经 `scripts/hub.py dev start --no-vite` 可在 dev 端口 29786 正常启动并自愈 orig-tg；release 内嵌 daemon 与 bin 副本 sha256 完全一致。由此把故障限定在 **release 壳拉起 daemon 的启动路径/运行环境**，不是本次 TG 卡片布局改动，也不是 exe 哈希漂移。已停止反复重试的 release 壳，避免残留孤儿进程。下一步：用户双击新 `bin/orig-hub.exe` 做桌面态验收；若仍无后端，取 `daemon.console.log`/`daemon.endpoint` 与 `orighub-release.log` 的 exit 5 段做 release 启动链专项修复（独立编号，不并入 BUG-1388 的布局判据）。


## 六十九、2026-12-19 release 启动链 exit 5 闭环：用户双击验证健康

用户按 exit 5 提示在桌面态双击新 `bin/orig-hub.exe` 后，release 栈完整起来：app pid `44756`、daemon pid `46180`、orig-tg pid `47492`；`hub.py status` 显示 `[UP] release(orig-hub.exe) :19786 daemon_pid=46180 app_pid=44756`，`curl --noproxy '*'` 实测 `/api/config=200`、`/health=200`、`/api/tg/health=200`。`daemon.console.log` 同时出现完整启动记录：`[daemon][boot] +31551ms state built`、`[orig-daemon] pid=46180 listening on 127.0.0.1:19786`、`[tg][boot] orig-tg listening on 127.0.0.1:19787 after 612ms`。

根因收敛：agent 会话内由 `hub.py release run` 拉起的壳处于沙箱 job 环境，`spawn_detached` 的 `CREATE_BREAKAWAY_FROM_JOB` 路径让 daemon 在写入任何启动记录前以 `exit code: 5` 退出；用户桌面双击（脱离 agent job）用同一份 `bin/orig-hub.exe`、同一哈希 daemon 即可正常启动。故障属于自动化启动环境，不是 BUG-1388 布局改动、不是 exe 哈希漂移、不是产品 bin 缺陷。任务 #93 以该证据闭环，不再另立产品缺陷；BUG-1388 仍保持 `OPEN / stage:验证 / WAIT:USER`，等用户按编号确认 OK 后才关闭。


## 七十、2026-12-19 启动迁移一次性收口修复出 bin（BUG-1217 规格承接）

用户「出 bin」。本轮代码提交 `b9a59792 fix(startup): close one-time album_group migration gate`（正文 `Refs: BUG-1217`）：新增 `mig.album_group_backfill_v1`，`album_group` 回填改为待填 id/ref → 一次扫流水建映射 → 按 id 只填空；六个迁移子 stage 带 200ms 预算与 `[store][boot][SLOW]` 留痕。全量 `cargo test -p orig-media --lib -- --test-threads=4` = 578 passed / 0 failed / 1 ignored。

交付链：`bin-update.py probe` 先显示 release 占用两个目标 exe；`python scripts/hub.py release stop` 释放后 `bash scripts/deliver.sh --engine`（`check-delivery PASS`）。首次拉起发现壳内 daemon `/health.build=9ebd1adf1a7b`、`buildMatch=false`：sidecar 文件哈希虽新，但 Cargo 复用了 daemon build script 的旧提交号。用该脚本自声明的 `ORIG_BUILD_COMMIT` 触发重跑，强制重编 daemon 得到内嵌 `c200f638`，再 `bash scripts/sync-sidecars.sh` + 不重启引擎的 `bash scripts/deliver.sh` 重打壳，`check-delivery PASS`；`bin-update.py probe` 无占用、无残留 pending。

最终 sha256：`bin/orig-hub.exe` = `39fa204cdd283efabd414f261ef01f68fbc2d3460863e0c858d6e24425591e08`；`bin/orig-daemon.exe` = `11211b176c843db6f67d82378e95e74774b6a68dc09f163d36643b31016d153b`；`bin/orig-tg.exe` = `7650dbe340396c1903ff033147b74f9ad5fbcfac898d0381653050bc2b3f839c`。三份与 cargo / 壳 target sidecar 逐字节一致。

`hub.py release run` 后 app pid 28084、daemon pid 53988、orig-tg pid 44432；`orighub-release.log` 记录 `buildMatch=true`、`shellBuild=b9a59792bbe8`。`curl --noproxy '*'` 实测 daemon `19786/api/config=200`、`19786/health=200`，`health.build=b9a59792bbe8`；TG 健康按真实端点直连 `19787/health=200`（各段早先写的 `/api/tg/health` 是简写口径，源码中并无该 daemon 路由）。`daemon.console.log` 本轮真栈分段：`album_group_backfill elapsed_ms=0 budget_ms=200 skipped=1 changed=0`、`schema migrations done +44ms`，六个子 stage 各一次，无 SLOW。此前库副本首次打开 `423ms` 触发 SLOW、warm 复开 `0ms skipped=1`，说明预算检测有牙且收口生效。交付完成，用户双击 `bin/orig-hub.exe` 即可验收。


## 七十一、2026-12-21 BUG-1389 文件管理列表混入非下载文件：评估与重新设计落地

用户截图报「文件管理 中大量的非下载文件在列表中显示，评估权限、内容、操作、布局，重新设计优化，实现」。命中多人评审 T2（整体设计裁定）+ T4（显式要求），评审档 `docs/design/decisions/files-managed-content-assessment-2026-12-21.md`（V1 领域设计 / V2 契约 / V3 判据三视角，结论取 A 并已执行）。git-bug 建档 BUG-1389（`4e0d838`，v6 检查清单 C1–C6）。

根因归一：① daemon `files.rs::walk()` 只排除 `.` 开头、根层 `library/.orighub` 与 `stream-ingest/output`，未排除根层 `transcode/`、`stream-ingest/` 与续传身份票 `*.orighub-resume`；② `delete_file()` 只校验根边界，根内引擎内部路径仍可删；③ 前端 `catAllRows` 把媒体库水印判定/路径对齐带进文件域、来源列硬编码「下载」、非媒体成品类型落成「文档」、文件域复用媒体库批量动作条与水印徽标；④ 验收脚本把下载夹具写进受管下载根，异常退出即永久残留。真栈 `/api/files` 原 80 条中根层 22（21 条残留 + `WinRust.exe`）、`legacy-downloads/` 37（33 真实 + 4 夹具）、`transcode/` 21。

实现（提交 `d79e73e1`）：daemon 增 `ENGINE_OWNED_SUBDIRS`（`library/.orighub/transcode/stream-ingest`，仅根层）、`TEMP_EXTS` 增 `orighub-resume`、`FileFact.origin`（`managed`/`legacy`）、删除守卫 `check_delete_target()`（根外/根内首段 `.` 或引擎目录/任一段 `.` 开头/`*.orighub-resume` 一律 403；`legacy-downloads/` 放行），删除成品时联动清 `<target>.orighub-resume`；前端 `FileFact` 增 `origin`、新增 `fileKindIcon()`，列表与详情按 `fileFact.kind/origin` 渲染图标/类型/来源，移除文件行水印徽标与媒体库 verdict 映射，文件域选择条只保留 `items-files-delete`（媒体库选择条原样保留），12 个 locale 同步 3 个新 key；`files-managed-outputs.contract.json`、`ui-entries.md` 同步。测试夹具改为 `os.tmpdir()` + `output_path` 并在 finally 清理，新增 `scripts/check-files-fixture-isolation.py`（750 个 verify 脚本零违规）；受管根 24 个测试残留迁入 `.workbuddy-ai/quarantine/2026-12-21/` 并留 manifest（sha256 校验，原件已删；`WinRust.exe`、33 个真实旧下载与 `transcode/` 21 个保留，后者靠枚举排除）。

验收实数：`cargo test -p orig-daemon files::` 8 passed；`verify_bug1389 --static-only --teeth` 18/18（含 6 个反向牙齿）；dev 真栈 `VERIFY_DAEMON_BASE=http://127.0.0.1:29786` 跑 `verify_bug1389` 23/23（L0–L2g：API 34 条零内部物、origin 合法、页面行集与 API 一致、行内类型/来源与 locale 一致、零水印徽标、文件域选择条仅删除、详情图标/origin 正确、无页面错误）；`verify_bug334` 11/11（含新增「续传身份票不得当成品显示」与注入反证）、`verify_bug400` PASS、`verify_bug859` 15/15、`verify_bug1367` 7/7、`verify_bug399` PASS；`verify_bug1085 --static-only --teeth` 25/25 + 1 SKIP；`check-docs` OK、`check-fcs` 21 contracts 0 violations、`check-multi-review` 36/36、`check-files-fixture-isolation` self-test 3/3 + 扫描 750 脚本 PASS、`npm run build` 通过。判据修正提交 `04ce4208`（`verify_bug1389` 按点击行 title 回查 API、`verify_bug334` 对齐现行单源结构并使用配置 daemon 基址、`verify_bug400` 先展开文件树再点视频分类）。已知既有陈旧判据（非本轮引入，git diff 证明未触碰其逻辑）：`verify_bug299` ⑦/⑨ 与 `verify_bug403` 仍按域分离前「cat:video=媒体网格 / 文件域含媒体行」断言，`verify_bug1085` 真机 C 段仍点 `nav-child-cat-video` 找媒体网格水印筛选（域分离后该分类已是文件列表）；本轮未改动这些既有判据，未出 bin。


## 七十二、2026-12-21 BUG-1389 二次 NG：按规则自主发现并重写设计/实现/判据

用户对首轮实现判 NG：「按钮设计重复、布局问题、功能问题；摆脱当前实现，从需求入手重新评估；规则/文档必须遵守，大量违规直接 PASS 或没发现，要验证能否自主按规则发现」。命中 `multi-review.md` T1+T2+T3，评审档 `docs/design/decisions/files-managed-redesign-assessment-2026-12-21.md`（V1 需求设计 / V2 规则合规 / V3 规则自身缺陷 / V4 判据假绿）已落，旧档标 `superseded`。

**自主发现（有规则、有代码落点、有实测）**：行内 3 颗裸 `<button>`（11px、21px 高）违反 `buttons.md` §0/§4 与 `page-structure-standard.md` P6/P8；详情双关闭违反 `dialog.md` D3；确认弹窗裸 `fixed inset-0` 无 Esc/无 role 违反 D1/D2/D7；emoji 冒充图标、10/11px 文本违反 `page-structure-standard.md` §4 与 `style.md` §3；选择条 `h-7 text-[11px]` + `secondary+text-destructive` 违反 `style.md` §2；切分类后选择泄漏（显示「已选 2 项」但只剩 1 行可见）违反 §2 选择生命周期；文件域仍发 `/api/media/*`、页脚显示媒体库在线读数、搜索 placeholder「搜索标题…」、死入口 `file-list-view-tg-*` 违反 `context-actions.md` A1/A2 与 BUG-859 域界限；`verify_bug1389` 23/23 全绿只做存在性断言、视口 1440×900 而非 1200×780，属判据假绿。

**规则自身缺陷**（不只是实现错）：`buttons.md` 的 `sm/xs` 视觉高度与「命中区 ≥36×36」无统一实现；`dialog.md` D3 的 ✕ 例外与 `buttons.md` §3 冲突；P6/P8 与 BUG-299/305/403 旧判据冲突；字号档位分散在四份文档；选择生命周期无规则；`check_ui_entries.py` 存量 238 未登记长期 FAIL、`audit_surfaces.py --check` 324 不在台账、`verify_dialog_dismiss.py` 仅 WARN 且对 `DialogShell` 误报，且无 emoji/11px/手写 button/命中区/入口唯一性门禁。已在 `buttons.md`/`dialog.md`/`page-structure-standard.md`/`style.md`/`status-presentation.md`/`gates.md`/`gate-scope.md` 补订规则，新增 `scripts/check_ui_rules.py`（self-test 四类反向证伪 PASS）并在门禁清单登记。

**实现重写**（`fe05e1a4` 评审档 → `05fe8203` 规则与共享组件 → `68a47a92` 实现 → `958b3131` 判据 → 本轮陈旧判据对齐）：列表行零常驻动作按钮，改共享 `RowCheckbox` + lucide 16px 类型图标 + 12px 文本 + 36px 行高 + 7 列统一模板 + STATUS_BADGE_BASE 缺字节徽标；详情成为单条动作唯一承载者（打开/打开目录/删除），只用共享 `Button`、单一 `DialogShell ✕`、D7 三段式、0 字节禁开并给原因，删除死入口 TG/编辑；选择条只放删除所选（danger、无尺寸覆盖、计数=将删集），补全选/全不选与切分类清选择；确认删除改 `DialogShell`（Esc/✕/role=dialog/destructive/批量列文件名/部分失败刷新）；文件域零 `/api/media/*` 请求、页脚零媒体库读数、来源用 `origin` 真源。

**验收实数**：重写后的 `verify_bug1389` 静态 21/21 + 17 个反向牙齿、真栈（1200×780）26/26，共 `RESULT pass=47 fail=0`（几何、字号、lucide、零媒体请求、选择生命周期、D7/Esc、0 字节、取消不误删逐项实测）；`verify_bug299` / `verify_bug334` / `verify_bug400` / `verify_bug403` 按域界限更新后均 ALL PASS；`verify_bug399`、BUG-859、BUG-1367 回归通过；`check_ui_rules --self-test`、`check-files-fixture-isolation` self-test、`check-docs`、`check-fcs` 21 contracts 0 violations、`check-multi-review` 45/45、`cargo test -p orig-daemon files::` 8/8、`tauri-shell npm run build` 通过。期间 dev 与 release 同开导致 media store 只读、媒体路由未注册（`/api/media/stats` 404），按 `hub.py` 停 release 后 dev 路由恢复，验证结束需恢复 release。

**仍未清的既有债（非本轮引入，逐项可查）**：`check_ui_entries.py` 仍有 238 个存量未登记入口（本轮新增 8 个全部已登记）；`verify_dialog_dismiss.py` 8 项存量 WARN；`check_ui_entries.py` 与 `audit_surfaces.py` 的基线化尚未做。未出 bin。

## 七十三、2026-12-21 用户纠正：水印→标记是定稿需求，不是已否入口恢复

上一条把 `verify_bug1085` 真机 C 段说成「入口不可达，建议恢复媒体库内可达入口」，用户当场判错：「水印->标记，这是定稿需求；方案是已否的拒绝方案，如果没有详细理由推翻，这就是功能回退」。按 `docs/design/specs/feature-media-sources.md` S5/M4/M16、`docs/design/specs/feature-watermark-function-marks.md` WM10–WM14 与 `docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md` WM5/WM6 回查：用户链路是「视频 → 水印识别候选 → 人工判定/标记 → 徽标/筛选读数」，不是恢复文件域筛选；M4 的「文件域入口必须恢复」已被 M16 推翻。

**真正的问题只有一个**：`verify_bug1085` C 段仍从 `nav-files → files-chevron → nav-child-cat-video` 找 `media-watermark-verdict-select`，把旧媒体网格筛选落点冒充水印→标记链路；该导航落在文件域，与 S5/M16「文件管理零需求」直接冲突。产品需求没有被推翻，已否方案也不得重新包装成建议。

**处置**：`tauri-shell/verify/verify_bug1085_watermark_verdict.cjs` C 段退役旧网格断言，保留文件域零筛选实测（含 `nav-child-cat-video` 分类仍为零入口），改到媒体域剧集详情来源行验证功能标记入口与三态一次给全；服务层可写/可筛/回读由 B 段与静态牙齿继续约束。dev 真栈（`BUG1085_DAEMON=http://127.0.0.1:29786`、`BUG1085_UI=http://127.0.0.1:5180/`）跑 `verify_bug1085 --teeth` = **51/51 PASS，0 SKIP**。未改产品功能入口，未恢复已否文件域方案。

## 七十四、2026-12-21 入库全流程对应 + 底部任务栏重设：设计评审（待拍板）

用户提两条：「1. 设计整个入库流程，我需要看到对应。2. 底部任务栏需要重新设计，功能划分、模块、显示内容、显示方式，都需要重新设计，当前的实现非常乱，缺陷很大。」命中多人评审 T2（整体设计裁定）+ T4（显式要求全量重评），按 `multi-review.md` 做三视角独立评审。本轮**只交付设计，不改产品代码、不出 bin**。

查重：底栏诉求已由 open `BUG-1305`（`e8eb72d`）C1–C6 覆盖；入库链由 `BUG-1276`/`feature-ingest.md` 成文、失败显示由 `BUG-1380` 覆盖。**不重复开号**，评审档作 BUG-1305 设计附件，已追加评论（状态/标签未动）。

评审档：`docs/design/decisions/ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md`（`status: draft`，待用户从 §7 三选项裁定）。三视角：V1 领域设计（链在但映射不可见、错误链散落四端点、底栏混两类语义、任务动词无真源约束）；V2 规则契约（底栏/任务控制面无 FCL 契约、`tg-ingest.contract.json` flow 止于落库未覆盖可见性、`actions_for()` 是现成最小契约种子）；V3 验收判据（只测存在性不测职责边界、入库链缺映射实值断言、`BUG-1305` C6 反向牙齿未落地）。

根因归一：入库链与底栏任务面都缺「机器可读的映射 / 能力契约 + 对应判据」，事实存在但用户看不到对应，职责边界只写在散文里、不进 FCL 也不进门禁；三层同构缺失（映射层 / 契约层 / 判据层）。不是「按钮太多 / 布局没调好」的单点症状。

交付的两张对应表：① §4.1 入库全流程逐项对应（三入口→统一面板→`cache_task`→下载域分组行→底栏→媒体库→`data-diagnosis`，逐行列控件 testid/前端模块/接口真源/状态/结果/失败可见性/出口，并定位 #7 断链三处处置）；② §4.3 底栏常驻区重设表 + 任务能力矩阵表（镜像 `activity.rs::actions_for()`：download 五态 / cache 三态 / 全局批量，两侧无 delete、cache 无 pause/resume）。设计处置：调试入口移入连接浮层诊断页签、TG 插件重启移回插件域（消除与 `EngineStatusPopover`「底栏不提供重启」冲突）。

待拍板三选项：A（推荐）保留 5 类全局读数+3 入口、调试与重启移出、三契约三判据全落；B 只删重启按钮+补浮层映射（半修）；C 常驻只留连接+进度+通知（改动面最大）。推荐 A：同时补映射层/契约层/判据层三处根因，且不挪用户已习惯的常驻入口。

门禁实数：`check-multi-review` 54/54、`check-docs` OK（fail=0，4 存量 WARN 非本轮）、`check-fcs` 21 contracts 0 violations。索引块已由 `check-docs.py --fix` 刷新。下一步待用户拍板选项后按 §5 顺序实施（先判据证红→契约→实现→门禁→提交）。

> **本段已作废（2026-12-21 二次 NG）**：用户判「全错」，上一档的方向（把插件重启/调试移出底栏）与用户定义相反。以 §七十五为准，本档 `ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md` 已标 `superseded`。

## 七十五、2026-12-21 任务栏需求评估二次 NG：从需求重做，钉基础需求+固定位置+逐类评估

用户判上一条「全错」，原话三条：①「插件支持、显示支持、状态支持、功能划分，这些是任务栏基础需求。当前混乱、重复、划分不清晰、该显示的没显示」；②「位置占用固定，什么在哪个位置，需要固定。现在非常乱」；③「评估任务栏需求，下载工具任务栏、播放工具任务栏等等，评估任务到底需要什么，而不是受到当前实现影响」。命中 multi-review T1 二次 NG + T2 + T4，三视角独立评审重做。

**上一档错在哪**：把插件重启/调试入口当"错位模块动作"要移出底栏，方向反了——用户定义它们是任务栏基础需求；且没做位置固定；且只评估全局底栏，未按逐类任务栏从需求评估。旧档 `ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md` 已标 `status: superseded`。

新评审档：`docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md`（`status: draft`，待用户从 §8 三选项裁定）。三视角：V1 领域设计（任务栏是"任务运行环境面板"非"状态读数栏"；存在全局底栏/播放栏/下载域/标题栏四类宿主；"该显示的没显示"有具体落点）；V2 规则契约（位置机制 `status-slots.json` 已有先例但未用于任务栏；四能力散在四份文档无统一层；无 `taskbar.contract.json`）；V3 验收判据（只测存在与几何，不测基础能力齐全/位置固定/无重复，位置漂移与缺显示都能全绿）。

根因归一：任务栏没有一份「基础需求 + 逐类需求 + 固定位置」的单一真相源与判据，四项基础能力散落各处、由每个实现各自决定放哪/显示什么/叫什么，导致混乱、重复、划分不清、该显示没显示、位置漂移。不是"按钮太多/布局没调好"，也不是"插件重启不该在底栏"。

交付三件：① §4 基础需求矩阵（插件/显示/状态/功能划分四类，逐类给当前代码落点与缺口）；② §5 逐类任务栏需求评估（全局底栏、播放栏 `viewer-status-bar`、下载域工具栏、标题栏/次级工具栏，每类先问任务需要什么再对照实现）；③ §6 固定位置槽位（全局底栏 8 槽 + 播放栏 4 槽，沿用 `status-slots.json` 机制，每项 `data-slot`/`data-slot-order`，挪位/删项/加旁路摘要必 FAIL+exit1）。

待拍板（§8）：A（推荐）完整落四类基础能力+四类任务栏评估+全部槽位固定+FCL 契约+三判据牙齿；B 只做全局底栏+播放栏槽位固定（分治非根治）；C 只补显示缺口不做位置固定（仍会漂移）。推荐 A：三条纠正指向同一根因，只做一层会再次回退。

门禁实数：`check-multi-review` 63/63、`check-docs` OK（fail=0，4 存量 WARN 非本轮）、`check-fcs` 21 contracts 0 violations；README 索引已刷新。已追加 BUG-1305（`e8eb72d`）二次 NG 纠正评论（状态/标签未动）。本轮只交付评估与设计，未改产品代码、未出 bin。

## 七十六、2026-12-21 用户选 A：任务栏固定槽位与四类基础能力落地

用户回复「A」，确认按 `taskbar-requirements-assessment-2026-12-21.md` §8 推荐项实施。评审档状态升 `implemented`。

**需求/槽位/契约层**：新建 `docs/design/specs/taskbar.md`（代码前置规格：四类基础能力矩阵、四类任务栏逐项需求、固定槽位）；新建 `docs/standards/taskbar-slots.json` 登记 10 槽（底栏 7 + 播放栏 3，各含 id/testIds/renderer/承载锚点/verifier）。**关键修正（出 bin 时暴露）**：初版把 10 槽塞进 `status-slots.json`，触发 `verify_status_slot_rules.py` 的 `valueSource` KeyError——该门禁语义是「1:1 替换 + 唯一确认 + 写入广播」，强制 valueSource/writeSource/notifier，而任务栏槽多为只读展示位、无写入广播，硬填即假绿。故拆出专用 `taskbar-slots.json`（机制同源、语义分离，由 `verify_taskbar_slots.cjs` 守），`status-slots.json` 恢复原 2 条标记位、门禁回到 PASS。新增 FCL 契约 `feature-contract/examples/taskbar.contract.json`（4 display + 4 data_sources + 2 actions，display.layout 钉固定序）。

**实现层（最小 diff，原位 1:1）**：给底栏 7 项与播放栏 3 项各加 `data-slot` + `data-slot-order`（MainLayout status span/conn button、LibraryReadout、PluginStatusPill、TgCacheEntry、StatusBarDebug、NotificationCenter、PlaybackStatusBar 三栏）。真 DOM 验证发现 `LibraryReadout` 在 `stats===null` 时 `return null` 导致 `slot.library.readout` 槽位消失（found=6/7）——按"位置固定 + 该显示的没显示"改为槽位恒在、缺数据显 `—`（取不到≠没有，不呈现死读数也不让槽位跳动），同步修订 `shell-statusbar.md §2` 旧裁定。未恢复 M15 进度横条，未新增旁路摘要。

**verifier-first 留痕**：先写 `verify_taskbar_slots.cjs`（静态）对未改实现跑 = 常态 2/8 红（S2–S7 全红）留证；实现后常态 9/9 + 牙齿 4/4（挪位/删项/旁路摘要/砍插件能力必 FAIL+exit1）。再写 `verify_taskbar_slots_live.cjs`（真 CDP DOM）实测底栏 7 槽固定序 1..7，修复 LibraryReadout 前 5 项里 4 项红（槽位消失/图标槽误判/内部动作误判），修正判据与实现后常态 5/5 + 牙齿 3/3（顺序漂移/删槽/旁路摘要真 DOM 注入必红）；播放栏默认视图未挂载记 SKIP 不假绿。

**验收实数**：`verify_taskbar_slots --teeth` 9/9 + 4/4；`verify_taskbar_slots_live --teeth` 5/5 + 3/3（真栈 dev 5180）；`verify_statusbar_no_progress_strip` 4/4 + 牙 2/2；`npm run build` 通过（9.45s，仅既有 chunk 警告）；`check-docs` OK、`check-multi-review` 63/63、`check-fcs` 22 contracts 0 violations、`git diff --check` 干净。两个判据已登记 `tauri-shell/verify/MANIFEST.md`。

**出 bin（2026-12-21 18:52，用户「出 bin」授权）**：`hub.py release stop` 后 `bash scripts/deliver.sh --engine` 全量重建（tsc+vite → cargo build --release → sync-sidecars → tauri 打壳 → bin 落盘 → prune）。因多个引擎/前端源文件比旧 bin 新（前序 BUG-1389 等未出 bin），走 `--engine` 而非仅前端。期间 `check-delivery` 一次 FAIL：初版把 10 槽塞进 `status-slots.json` 触发 `verify_status_slot_rules.py` 的 `valueSource` KeyError（见上文 registry 拆分修正）；拆出 `taskbar-slots.json` 后 `check-delivery` PASS。最终 sha256：`bin/orig-hub.exe` = `22dc97680ca66c2227bfb58a72170098328c9b3c023abe856688a8cf7a81fc0c`；`bin/orig-daemon.exe` = `9f00b5c8a88eb66f944c93a8c1401f4fbf223565665487e17c2de3e241ffe63d`；`bin/orig-tg.exe` = `07425ed9a57e40d552afaabfef3be7dea94e24f04220b8d79545f6ce5cbc4ea0`。release 拉起后 daemon pid 37280 指向新编 `download-engine/target/release/orig-daemon.exe`，`health.build=b3c5c7b07c87` = 当前 HEAD（build 一致，旧 commit 坑未复发），daemon console migrations 收口 74ms/44ms/58ms 无 SLOW。端点实测 `19786/health=200`、`/api/config=200`、`/api/activity=200`、`19787/health=200`。用户双击 `bin/orig-hub.exe` 验收。

## 七十七、2026-12-21 用户否定旧画布工具：原型路线迁移为 HTML-in-Git 静态原型

用户裁定：「去除旧画布工具，这个工具有问题，画面也是乱的，无法作为原型工具使用。需要寻找其他工具。」经工具对比，选定 HTML-in-Git：原生 HTML/CSS 直接入库、浏览器打开即评审、Git diff 可读、零外部服务 / 账号 / 导入往返。备选 Mokabook / Teal Lemur / HiDesign 因引入构建链或早期许可证 / 非 Git 版本树未采用；draw.io 只做流程状态图补充。

**已落地**：三份 HTML 原型（`tg-channel-content.html`、`stream-ingest-card.html`、`taskbar-status-plugin.html`）+ 共享 `prototype.css` 取代旧二进制资产；任务栏原型覆盖底栏 7 槽固定序、插件总览 6 项、播放栏 3 槽、评审锚点 A1–A4，占位读数与默认视图跳过判红。旧工具链、资产、端点与门禁引用整体退出；`prototype-flow.md`、`prototypes/README.md`、`docs/README.md`、`bug-lifecycle.md`、两个门禁脚本、`MANIFEST.md`、`bug_stage_bulk_push.py` 同步迁移。

**验收实数**：`verify_prototypes --teeth` 常态 PASS + 16/16 全红；`verify_prototype_style --teeth` 常态 PASS + 13/13 全红；`check-docs.py --fix` OK（fail=0）；`check-multi-review` 81/81；`check-fcs` 22 contracts 0 violations。已向 `BUG-1305`（`e8eb72d`）追加事实评论，状态 / 标签未动。本轮未改产品代码、未出 bin。

**用户裁定（2026-12-21 20:10「OK」）**：D1-A / D2-A 均确认。`taskbar-status-plugin.html` 成为任务栏后续 UI 改动的唯一目标态；既有槽位实现不回退，任务栏产品代码冻结解除。后续具体 UI 改动必须先对齐该原型，并另行点名范围。依据：`docs/design/decisions/taskbar-prototype-gate-ng-assessment-2026-12-21.md` §5。`BUG-1305` 状态 / 标签未动，不提前关闭。

## 七十八、2026-12-21 TG 四点裁定落地：媒体边界 + 批量锁 + 默认隐藏 + 编号顺序判据

用户回复「ok」确认 TG 四点推荐（D1-A / D2-A / D3-A；D4 维持现状）。评审档 `tg-precheck-filter-numbering-assessment-2026-12-21.md` 改 `decided`，本轮按 verifier-first 先写判据并对旧实现证红，再改最小 diff。

**根因归一**：筛选命中单元没有领域边界，导致纯文本/纯图片进入预检、批量探测无操作锁、caption-only 命中里的纯列表默认可见；自动编号第一顺位本来就是 byTitle，不需要改代码，缺的是顺序判据。

**实现层**：新增 `tauri-shell/src/domains/tg/filterMedia.ts` 作为纯函数真源，`hasIngestableMedia()` / `probeTargetOfUnit()` / `probeTargetsOfUnit()` 只认 video，去重并保留 mimeType/width/height。删除 `TgFilterPanel.tsx` 的 photo/text 兜底；无 video 单条预检 disabled + `no_video` 终态，不发 probe。批量探测改为工作台本地锁（disabled + aria-busy + data-busy/done/total +「探测中 N/M」），在途重复点击幂等；底栏不新增槽。无媒体单元默认隐藏，显式开关只查看、勾选框 disabled，不进入探测与入库；SQL 仍 caption-only。i18n 双语补齐；FCL 契约补 mediaKind/hasIngestableMedia/noVideoReason/probeBatch* 与 A8，入库契约补 byTitle 第一顺位断言。

**验收实数**：`verify_tg_precheck_boundaries.cjs --teeth` 常态 PASS + 11/11 全红（含受体丢免费元数据、无媒体恢复可勾、SQL 增媒体类型过滤、编号 append 优先）；`verify_tg_precheck_boundaries_live.cjs` 真 DOM 10/10（小夹具 5 个 video 受体 + 1 个无媒体单元；L3 底栏零 probe 入口、L4b 显式查看仍不可勾、L7 结束解锁、T1 去 aria-busy 必红）。回归：`verify_bug1341` 13/13、`verify_bug1194_keyword_chips` 13/13、`verify_bug1194_filter_input_placement` 2/2 + 1 SKIP、`verify_taskbar_slots --teeth` 9/9 + 4/4、`verify_taskbar_slots_live` 5/5；`verify_bug1310` 6/6 + 2 SKIP（脚本探 19786，dev 实际 daemon 29786，非本轮回归）。`npm run build` 通过；`check-docs` OK（fail=0，4 存量 WARN）；`check-fcs` 22 contracts 0 violations；`check-multi-review` 81/81。

**已回填**：BUG-1310（`a45711e`）、BUG-1354（`a25d088`）、BUG-1194（`80dac98`）、BUG-1288（`13ab9ca`）、BUG-1305（`e8eb72d`）各追加一条实现收口评论，状态 / 标签未动。新增两个判据已登记 `tauri-shell/verify/MANIFEST.md`。

**出 bin（2026-12-21 21:16，用户「出 bin」授权）**：`bin-update.py probe` 显示无占用后，`hub.py release stop` 再跑 `bash scripts/deliver.sh --engine` 全量重建（tsc+vite → cargo build --release → sync-sidecars → tauri 打壳 → bin 落盘 → prune）。`check-delivery: PASS`。sha256：`bin/orig-hub.exe` = `77cadc8b9ac44c9fa8f1dd20c58c69f1f66b7468912eb79d956e5913fa5ce7b0`；`bin/orig-daemon.exe` = `c25363d3193571255df6b57e630f4b213f39c2c078fd19a705d727820e67ea73`；`bin/orig-tg.exe` = `07425ed9a57e40d552afaabfef3be7dea94e24f04220b8d79545f6ce5cbc4ea0`。release 拉起后 `/health` 的 `build=d54feaa4f34e` 与当前 HEAD 一致，19786 `/health` `/api/config` `/api/activity` 与 19787 `/health` 全 200。用户双击 `bin/orig-hub.exe` 验收。

## 七十九、2026-12-22 BUG-1391：TG 过滤后统计口径同源（点进去 0 条 / 空态谎报全已下载）

用户截图报障：「之前的BUG，过滤了，但是统计还在，导致点进去没数据。」截图：规则「红尘之殇」左侧 15 条、工具行 `0 / 15 条`、空态「15 条命中都已有字节，无需再下载」、`S1E3(2)` 选中。三视角评审命中 `multi-review.md` T3 判据假绿 + T1 同主题复报；查重 BUG-1194/1307/1361/1280 主题均不同，新建 BUG-1391（`68365a2`）。评审档 `tg-filter-count-source-assessment-2026-12-22.md`，主理人自行定案 R1-A。

**根因归一**：剧集条 count、工具行 data-total、空态文案三处读数各读过滤前 `units`，只有 `visibleUnits` 是过滤后集合；D3-A 把 `hasIngestableMedia` 加进 visibleUnits 时未同步这条派生链。release 取证规则 485：15 单元里 video=13、noVideo=2、全下载=2，坐实空态谎报与「2 条点进去 0 条」。

**实现层**：新增纯函数 `filterCounts.ts::resolveFilterCounts`（唯一统计真源：units → scope 无媒体默认隐藏且不含 episodeChip → episodeCounts → visible → emptyReason 四分支）；`TgFilterPanel.tsx` 三处读数全接该函数，data-total 同源 scope、空态按真实原因分支，新增双语 `tg.filterFilteredEmpty`。规格增「统计基准集」纪律、契约增 display D5 + 数据源 S5 + 三条同源断言。不动 caption-only SQL、不动 D3-A、不动底栏槽位、不动入库编号。

**验收实数**：`verify_tg_filter_count_source.cjs` 常态 PASS + `--teeth` 4/4 全红；真 DOM `verify_tg_filter_count_source_live.cjs` 夹具「红尘之殇」6/6（data-visible=13/data-total=13，剧集条 S1E1(11)→可见 11、S1E2(4)→可见 4，截图「点进去 0 条」不再复现，data-total 篡改必红）。回归 `verify_bug1194_keyword_chips` 13/13、`verify_bug1309_caption_only_copy` 6/6、`verify_tg_precheck_boundaries` PASS；`npm run build` 通过；`check-docs` OK（fail=0）；`check-fcs` 22 契约 0 违规；`check-multi-review` 90/90；`git diff --check` 干净。已向 BUG-1391 追加修复评论，状态 / 标签未动（fixed ≠ closed，待用户按编号确认）。

**提交**：`5ba13ff1 fix(shell): unify tg filter count readouts with filtered scope`（Refs: BUG-1391，12 files changed），工作区已干净。

**出 bin（2026-12-21 22:49，用户「出 bin」授权）**：`bin-update.py probe` 无占用、无 pending 后，`hub.py release stop` → `bash scripts/deliver.sh`（本轮只改前端，无引擎改动，走前端交付模式）→ `check-delivery: PASS` → 恢复 release。sha256：`bin/orig-hub.exe` = `24d4e4ab7adfe7e4863c8a840349ec49bb3b1f49dc093e9ebccf4ef832ddc1df`（旧 `77cadc8b...`）；`bin/orig-daemon.exe` = `c25363d3193571255df6b57e630f4b213f39c2c078fd19a705d727820e67ea73`（与 cargo 产物一致，未改）；`bin/orig-tg.exe` = `07425ed9a57e40d552afaabfef3be7dea94e24f04220b8d79545f6ce5cbc4ea0`（与 cargo 产物一致，未改）。probe 复核无 pending 残留。

**release 拉起说明（agent 环境 exit 5，非 bin 缺陷）**：`hub.py release run` 后壳 watchdog 报引擎 exit 5（spawn 后 ~930ms 退出），`daemon.console.log` 无新段——这是评审档 `startup-flow-assessment-2026-12-19.md` 已定性的 agent job 无法拉起 detached 子进程问题；同一哈希 daemon 经 dev 栈 29786 健康监听（`/health` 200，build=`b2feee177e53`，引擎未改符合预期）。已停掉该不健康壳释放 19786，供用户双击 `bin/orig-hub.exe` 在真实桌面拉起。

**待确认**：BUG-1391 修复已出 bin，待用户双击 `bin/orig-hub.exe` 做桌面态验收并按编号确认 OK / NG。存量判据欠账（非本轮引入，HEAD 版本对比取证）：`verify_tg_filter_only_missing.cjs` 的 ingestSameRule 文本窗口、`verify_bug1194_filter_input_placement.cjs` 的 R5/R12 与 BUG-1350 定稿剧集条冲突，在 HEAD 版本同样失败，未扩大范围清理。

## 八十、2026-12-21 二次报「3 行高度、2 行宽度回退」：确认为剧集槽排序回退（BUG-1387 复报 / BUG-1391 引入）

用户截图报「3行高度,2行宽度都出现回退,问题了」，截图为 TG 命中工作台「为母则xz」，剧集槽 `S1E1(1) S1E10(6) S1E11(1) S1E12(2) S1E13(10) S1E14(10) S1E15(8) S1E9(1)`。命中 `multi-review.md` T1（BUG-1387 二次 NG）+ T3（判据假绿），三视角评审档 `tg-workbench-layout-regression-ng-assessment-2026-12-21.md`，主理人自行定案 R2-A。

**实测结论**：三行高度/宽度几何**未回退**——三行容器全 `h-10`，真栈量 40/40/40、同宽 960px，剧集条 `overflow-x-auto overflow-y-hidden` 无纵向箭头（BUG-1387 定稿），本轮 CSS diff 为空。确凿回退是**剧集槽排序**：BUG-1391 本轮把计数搬到 `filterCounts.ts`，`:89` 用 `localeCompare` 替代原 `season/n` 数值序，字典序输出与截图逐字一致。

**实现与验证**：`filterCounts.ts` 排序改回按 `season:episode` 两段数值升序；`verify_tg_filter_count_source.cjs` 加 L1 排序断言 + teeth 反向必红（常态 PASS + teeth 5/5）；规格 §9.13、契约 D5 补顺序口径。回归 `verify_bug1360` 9/9、`verify_bug1387_tg_panel_capacity` 10/10、`verify_bug1388` 7/7、`verify_bug1368` 11/11、`verify_bug1194` 13/13；`npm run build` 通过；`check-docs` OK、`check-fcs` 22 契约 0 违规、`check-multi-review` 99/99、`git diff --check` 干净。真 DOM `verify_tg_filter_count_source_live` 6/6。

**提交**：`e56dbeaa fix(shell): restore numeric order for tg episode slots`（Refs: BUG-1387 BUG-1391，7 files changed）。

**已回填**：BUG-1387（`f1f7242`）、BUG-1391（`68365a2`）各追加修复评论，状态 / 标签未动。判据已登记 MANIFEST。待用户双击 bin 桌面态验收并按编号确认 OK / NG；本轮改动**尚未出 bin**（排序修复只在 dev 源码 + 判据层，需用户出 bin 指令才进桌面）。

## 八十一、2026-12-21 23:34 出 bin：剧集槽排序修复（BUG-1387 / BUG-1391）

用户报「过滤规则10以后仍然有问题」并附截图（槽序 `S1E1 S1E10 … S1E18` 字典序，仍为旧 bin）。上一轮排序修复 `630d4df8` 只在源码层、未出 bin，故桌面看不到。本轮出 bin 让修复生效。

`bin-update.py probe` 初探 occupied=true（用户桌面实例 orig-hub pid 44764 + sidecar daemon 61460/tg 23020），经 `hub.py release stop` 停壳后 sidecar 一并退出、占用释放 → `bash scripts/deliver.sh`（前端交付模式，本轮无引擎改动）→ `check-delivery: PASS` → probe 复核无 pending。

sha256：`bin/orig-hub.exe` = `3e4eae0cea0f3aba355794b5aa93595ae1cf20fd9e5670dec6440afc8cbff3ce`（旧 `24d4e4ab...`）；`bin/orig-daemon.exe` = `c25363d3193571255df6b57e630f4b213f39c2c078fd19a705d727820e67ea73`（与 cargo 产物一致，未改）；`bin/orig-tg.exe` = `07425ed9a57e40d552afaabfef3be7dea94e24f04220b8d79545f6ce5cbc4ea0`（与 cargo 产物一致，未改）。

**验收**：源码排序判据 `verify_tg_filter_count_source.cjs` 常态 PASS + teeth 5/5 全红；真栈 dev 数据未就绪（命中 0），几何证据用截图 + 静态判据（三行 h-10 全绿）。请用户双击 `bin/orig-hub.exe` 验收剧集槽顺序应为 `S1E1 S1E2 … S1E9 S1E10 …`（数值序），并按编号确认 BUG-1387 / BUG-1391 OK / NG。release 未由 agent 拉起（agent 环境 exit 5 已定性环境问题），已停止避免端口占用。

## 八十二、2026-12-21 三次报「宽度没有撑满，收缩是错误样式」：剧集条内层滚动区撑满整行（BUG-1387 复报 / BUG-1391 关联）

用户截图报「宽度还是有问题,没有撑满,收缩是错误样式」，截图剧集条横向滚动条灰段止于 x≈611、整图 717px、右侧留白约 106px，剧集槽已按数值序排列。命中 `multi-review.md` T1（同一宽度问题第三次报障）+ T3（判据假绿：三行几何判据量了外层宽度 960px，从未量内层滚动区宽度）。三视角评审档 `tg-episode-bar-width-assessment-2026-12-21.md`，主理人自行定案 R3-A。

**根因归一**：`TgFilterPanel.tsx:1765` 剧集条内层 `overflow-x-auto` div 在父 flex 容器里是 `flex-grow:0` 的 shrink-to-fit 项，缺 `flex-1`（撑满父容器可用宽度）与 `min-w-0`（内容溢出时可收缩让滚动生效）。真 DOM 实测：viewport 1440 父容器可用 936px、内层仅 147px；900→396/147；717→213/147；宽度只随内容变化、不随父容器变化，滚动条也只画到内容宽度 ⇒ 右侧留白，与截图逐字吻合。上一轮「三行同宽」量的是外层容器，是判据盲点。

**实现与验证**：`TgFilterPanel.tsx:1765` 加 `flex-1 min-w-0`（最小 diff）。判据先行证红：`verify_bug1387_tg_panel_capacity.cjs` 加真 DOM 宽度撑满断言 + teeth 3 条反向（证红时 teeth 3 FAIL + exit 1、live 2 FAIL + exit 1），并修正其 `--live` 异步竞态、改用确定性夹具「红尘之殇」；修复后 teeth 8/8、live 20/20 全绿，另修「无纵向滚动」同时复绿。三档视口复核内层宽度 = 可用宽（936/396/213），多槽夹具「为母则淫」在 viewport 900 内层 `w=396=可用宽`、`scrollW=549` 走横向滚动、父容器 420px 未撑破。回归 `verify_tg_filter_count_source` PASS + teeth 5/5、`verify_bug1360` 9/9、`verify_bug1388` 7/7、`verify_bug1368` 11/11；`npm run build` 通过；`check-docs` OK、`check-fcs` 22 契约 0 违规、`check-multi-review` 108/108、`git diff --check` 干净。规格 §9.13、契约 D5 补内层宽度口径。

**回填与待确认**：BUG-1387（`f1f7242`）、BUG-1391（`68365a2`）各追加修复评论，状态 / 标签未动（fixed ≠ closed）。本轮改动**尚未出 bin**，待出 bin 后用户双击 `bin/orig-hub.exe` 桌面态验收剧集条是否撑满整行、右侧无留白，并按编号确认 OK / NG。

## 八十三、2026-12-22 BUG-1392：媒体库点 #标签筛选→下钻详情→返回后标签丢失、内容锁死

用户报「内容切换出问题了,点#标签过滤->点击过滤内容,返回->标签丢失,内容锁死,正常内容无法显示」。真栈复现（dev 5180，点 `#AI短剧`）：全量 `chips=[] cards=137` → 点标签 `chips=["AI短剧"] cards=42` → 下钻详情 `chips=[]` → 返回 `chips=[] cards=42`（标签与清除 X 消失，内容仍锁在过滤子集）。命中 `multi-review.md` T3 判据假绿 + AGENTS.md §4 双写，三视角评审档 `tag-filter-back-lock-assessment-2026-12-22.md`，主理人自行定案 R4-A，新建 BUG-1392（`394e961`）。

**根因归一**：标签筛选真源 `MediaLibraryPanel.tsx:591 activeTagId`（下钻不卸载）与投影 `useFilesSearch.chips` 有两个写入出口——面板推送 effect 按真源推、`FilesGlobalSearch.tsx:90` 卸载无条件 `setChips([], null)` 清；且推送 effect 依赖不含 `view`，下钻时搜索框卸载清空投影，返回时真源未变故不重推。于是真源锁在 42 条、标签 chip 与清除 X 消失，用户既看不到标签也无法清除回全量。

**实现与验证**：chips 唯一写入出口收敛到 `MediaLibraryPanel` 推送 effect，依赖加 `view`，`view === 'seriesDetail'` 推空并撤回调、返回 `series` 按真源重推；`FilesGlobalSearch` 卸载只 `clear()` input/committed，不写 chips。真源 `activeTagId` 不动。判据先行证红（`verify_bug1392_tag_filter_back.cjs --live` 旧实现 4 passed / 5 failed，L3 `chips=[] cards=42 hasClear=false`；`--teeth` 2 failed），修复后 static 4/4、`--teeth` 4/4、`--live` 9/9（L3 返回 chips 恢复同名标签、清除 X 存在、卡片=42；L4 点 X 恢复 137）。`npm run build` 通过；`check-docs` OK、`check-fcs` 22 契约 0 违规、`check-multi-review` 117/117、`git diff --check` 干净。回归 `verify_bug1334` 8/8；存量欠账（非本轮引入、HEAD 同失败，如实记录）：`verify_bug1028_filter_chips` 1 条断言 chip 以 `#` 开头与 BUG-1334 定稿冲突、`verify_bug1257_filter_state_not_clear` 4 条 TG 域欠账。

**回填与待确认**：BUG-1392（`394e961`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）。本轮改动**尚未出 bin**，待出 bin 后用户双击 `bin/orig-hub.exe` 验收「点标签→进详情→返回」标签仍在、可一键清除回全量，并按编号确认 OK / NG。

## 八十四、2026-12-22 四次报「内容没撑满，滚动条倒是出来了」：虚假滚动条判据 + 出 bin（BUG-1387 复报）

用户截图 717×42 剧集条：内容仅 `剧集 S1E1(12) S1E2(11) S1E3(8) S1E4(1) 取消按集` 占左侧一小段，下方灰段 y=33..38 x≈23..332（thumb 宽约 310px，仅占整行 43%），右侧大片空白。命中 T1（宽度问题第四次报障）+ T3（判据假绿），三视角评审档 `tg-episode-bar-ghost-scrollbar-assessment-2026-12-22.md`，主理人自行定案 R5-A。

**根因归一（两层叠加）**：桌面 `bin/orig-hub.exe` 仍是旧包 `3e4eae0c...`——上一轮 `5777902a` 的 `flex-1 min-w-0` 撑满修复**未出 bin**（违反 AGENTS.md §2 交付定义），内层仍处 `flex-grow:0` 收缩态；收缩态下 `.tg-compact-hit::after` 水平 `-3px` 命中区参与 `scrollWidth`，真 DOM 实测 `innerW=211 scrollW=213 overflowPx=2`——内容宽 211px < 可用 936px 本不该滚动，却凭空造出横向滚动条。源码层 `5777902a` 已根治（撑满态 `innerW=936 scrollW=936 overflowPx=0`），缺的是判据牙齿与出 bin 闭环。

**实现与验证**：产品代码不动（保留 `flex-1 min-w-0`，命中区尺寸不动）；`verify_bug1387_tg_panel_capacity.cjs` L3 加 `noGhostScrollbar` 真 DOM 断言 + teeth 反向（旧收缩态几何必红、撑满态必绿），规格 §9.13、契约 D5 `episodeBarNoGhostScrollbar` 同步。判据 `--teeth` 10/10、`--live` 21/21；`verify_bug1392 --live` 9/9、`verify_tg_filter_count_source` PASS + teeth 5/5；`npm run build` 通过；`check-docs` OK、`check-fcs` 22 契约 0 违规、`check-multi-review` 126/126、`git diff --check` 干净。提交 `059314c5 test(shell): guard tg episode bar against ghost scrollbar`。

**出 bin（2026-12-22 00:55，本轮桌面可见问题闭环）**：`bin-update.py probe` 初 occupied=true（release sidecar orig-tg pid 19636 / orig-daemon pid 47652），`hub.py release stop` 停壳后释放 → `bash scripts/deliver.sh`（前端交付模式，无引擎改动）→ `check-delivery: PASS` → probe 复核无 pending。sha256：`bin/orig-hub.exe` = `20a0cc3475ddec49dec68ad15fe404d36e26a79a1a0c76e926f91d8566aefd93`（旧 `3e4eae0c...`）；`bin/orig-daemon.exe` = `c25363d3193571255df6b57e630f4b213f39c2c078fd19a705d727820e67ea73`（未改）；`bin/orig-tg.exe` = `07425ed9a57e40d552afaabfef3be7dea94e24f04220b8d79545f6ce5cbc4ea0`（未改）。此 bin 同时含 `5777902a`（宽度撑满）、`de9bec6c`（标签返回）、`eb45917a`（虚假滚动条判据）三处前端修复。

**回填与待确认**：BUG-1387（`f1f7242`）、BUG-1391（`68365a2`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）；BUG-1392（`394e961`）同批出 bin。请用户双击 `bin/orig-hub.exe` 验收：剧集条内容撑满整行、内容未撑满时无虚假滚动条，「点标签→进详情→返回」标签仍在且可一键清除回全量，并按编号确认 OK / NG。release 未由 agent 拉起（agent 环境 exit 5 已定性环境问题），已停壳释放端口。

## 八十五、2026-12-22 BUG-1393：媒体库3改PT后按规则入库正片仍入PT（入库落位缺 content_type 升主）

用户报「入库异常, 1,2,3,4视频入库->PT」「这需要判断吗? 3改成了PT,然后正确的3全入PT了」「媒体库3改PT,入库按规则入库,不入3,入PT,PT带着3的错误信息!」。查重：BUG-1172（`aa1812d` CLOSED）已解决手动重归 `move_item_in_tx` 的 PT 占位升主，但入库落位路径未覆盖；其判据 `verify_bug1172_pt_primary_promotion.cjs` grep `add_episode_ranged|入库|landingRows` 为空。新建 BUG-1393（`a0f5b6d`）。

**根因归一**：BUG-1172 的「附带内容不得压住正片主位」升主只写在手动重归一条路径，未进入同集选主唯一真源 `auto_pick_primary_on`，入库落位路径（`append_episodes_ranged` 撞号并入 / `append_slot` 显式编号）无 `content_type` 维度 ⇒ 媒体库把 E3 改成 PT 后，按规则入库的 main 正片 3 撞号沦为备用、PT 继续占主位 ⇒ API 报 `pt` ⇒ 前端 `mainEps` 过滤掉 E3（「3 全入 PT」）。与 BUG-1172 同根因、不同入口漏路径，须归一到单一真源，不再逐路径打补丁。

**判据先行证红**：`cargo test -p orig-media --lib bug1393` 修复前 2 条全 FAIL（E3 主条目 item=1(pt)，期望 item=2(main)）。

**实现（最小 diff，单一真源）**：`media.rs::CleanSourceCandidate` 增 `is_extra = (content_type != 'main')`；`clean_source_key` 以 `is_extra` 为首键、`clean_source_strictly_better` 正片严格压过附带内容，其次 verdict 档位/height 降序；`auto_pick_primary_on` SQL 派生 `is_extra`。`append_episodes_ranged` 撞号并入后立即调 `auto_pick_primary`；显式编号路径本就调用，纳入 is_extra 后自动生效。BUG-1172 手动重归分流、BUG-1350 verdict/height/lock 语义均保留同口径。

**验证**：`verify_bug1393_ingest_promote.cjs` A 静态 8/8 + T 反向 3/3（装回旧键/去撞号选主/去 SQL content_type 派生必红）+ B 真 SQLite 单测 4/4（bug1393 两条 + bug1172 两条 + BUG-1350 两条 + 全量 585 passed / 0 failed）；`check-docs` OK、`check-fcs` 22 契约 0 违规、`check-multi-review` 126/126、`check-eol` LF-only。规格 `feature-tg.md §9.10.4`、判据 MANIFEST 同步。提交 `d2baf06f`。

**出 bin（2026-12-22 01:54，引擎改动全量重建）**：`bin-update.py probe` 初 occupied=true（release sidecar orig-tg pid 58816 / orig-daemon pid 19364），`hub.py release stop` 停壳后释放 → `bash scripts/deliver.sh --engine` → `check-delivery: PASS` → probe 复核无占用。sha256：`bin/orig-hub.exe` = `71c908548d8e5874cbda69c82319a930d2d069ab7a9f019b4f6ba14a9bc9e5ae`（旧 `20a0cc34...`）；`bin/orig-daemon.exe` = `f6adc68db429d662e4d17293948c1af69afc8aef60fda50d403752b5852f5dcf`（旧 `c25363d3...`，含引擎修复）；`bin/orig-tg.exe` = `c4abd824398c96cae0fb2694ad5e64e854bab6a68e5ff0261cc0e965e2ac54ab`（旧 `07425ed9...`）。`bin/*.pending` 为 dev/bin 副本待替换产物，不阻断交付。

**回填与待确认**：BUG-1393（`a0f5b6d`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）。请用户双击 `bin/orig-hub.exe` 验收「媒体库把 E3 改成 PT → 按规则入库 1,2,3,4 正片 → E3 显示 main 正片 3、原 PT 降备用、3 不再全入 PT」，并按编号确认 OK / NG。release 未由 agent 拉起（agent 环境 exit 5 已定性环境问题），已停壳释放端口。

## 八十六、2026-12-22 BUG-1394 R-A 全链根治：删集 / 播放 E3X2 / 删剧误删全局

用户报「1. 错误集无法删除. 2. 随上一条,播放出现了E3X2,仍然出现播放,入库逻辑错误,整条逻辑链错乱. 基础逻辑不完整,重新梳理检测. 3. 想删集,点了删除剧集,全局被错误删除了,这是设计逻辑不严谨和错误导致的用户操作流程导致的严重错误.」。命中 T2 整体设计裁定 + T3 判据假绿（BUG-1356 声称附带内容不进播放全绿，真库 PT 分集仍被实播）。三视角评审档 `episode-delete-play-ingest-logic-chain-assessment-2026-12-22.md`，新建 BUG-1394（`c55dea3`），主理人拍板 **R-A 全链根治**。

**根因归一**：内容 item / 槽位 episode 行（含 part）/ 剧集 series 三层身份与动作作用域无单一真源，UI 按钮、播放序列、删除链各自直接消费裸 episode 行。真库剧 1541 S1E3 有 `ep2762 part=1 item4707 main` + `ep2763 part=2 item4476 pt`；shell-client.log 18:00:17/18:00:21 两次实播 item4476(pt)。

**判据先行证红**：升级 `verify_episode_slot_logic_chain.cjs` 为 L1 真跑聚合纯函数 + L2 接线 + L3 后端槽位删除 + T 反向，先对当前实现证红 `13 pass / 5 fail`（A1/A2/A3/B1/B2 全红）。

**实现（R-A 全链）**：
- 领域层：新建 `tauri-shell/src/domains/media/episodeSlot.ts`（`aggregateEpisodeSlots` / `slotContentTypes` / `flattenSlots`），按 `(season, episode_no)` 收敛同号多 part，主条目正片 main 优先、否则 part 升序、id 升序兜底。
- 播放链：`MediaLibraryPanel.tsx::episodesToItems` 先消费聚合真源取主条目并透传 `contentType`，`playableEpisodes(episodesToItems(...))` 唯一接线不变，PT 不再被当 main 播放（E3X2 根因）。
- 选集器：`SeriesDetail.tsx::mainEps` 消费聚合真源，同号多 part 只出一个集行。
- 删除链：后端 `media.rs::remove_episode` 按 `(series_id, season, episode_no)` 删同号全部 part 行、写墓碑并重排后续集号（错误集无法删除根因）；前端 `episode-remove` 声明 `data-scope="episode"`、`series-delete` 声明 `data-scope="series"`，剧级确认框回显 `confirmDeleteTarget` 作用域与剧名/集数（`media.confirmDeleteScopeSeries`，zh-CN/en-US）。
- 契约 / 规格：新增 `media-episode-slot.contract.json`（D1/D2/D3 + `episodeAggregation`/`playlistContentTypeSource`/`deleteScope`/`deleteConfirmTarget`），新增 `feature-episode-slot.md`，`feature-content-types.md §9`、`feature-media-sources.md M18` 同步。

**验证**：`verify_episode_slot_logic_chain.cjs` 19 pass / 0 fail（L1 7 + L2 4 + L3 静态 2 + B3 真 SQLite 单测 1 + T 反向 5）；`verify_bug1356_main_only_playlist.cjs` 5/5；`cargo test -p orig-media --lib -- --test-threads=2` 586 passed / 0 failed；`npm run build` 通过；`check-docs` OK、`check-fcs` 23 契约 0 违规、`check-multi-review` 135/135、`check-pollution` 干净、`git diff --check` 干净。

**出 bin（2026-12-22 02:37，引擎改动全量重建）**：`bin-update.py probe` occupied=false → `bash scripts/deliver.sh --engine` → `check-delivery: PASS` → probe 无占用。sha256：`bin/orig-hub.exe` = `22fb0841f217312955055e97a8902f0879cef1d2c38ffc63610c61f2e186e3f5`（旧 `71c90854...`）；`bin/orig-daemon.exe` = `eab843b890ed08ad7e35d28f29f928fc84d41034ffdc32a36ab15f51fc0a0151`（旧 `f6adc68d...`，含引擎删除链修复）；`bin/orig-tg.exe` = `102f2f29e39edd4c2194d94bb5c5b9c157de4193a1552026e8ad9843bc5ef047`（旧 `c4abd824...`）。提交 `70c73f57`。

**回填与待确认**：BUG-1394（`c55dea3`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）。请用户双击 `bin/orig-hub.exe` 验收「错误集可整槽删除、不再出现 E3X2 播放、误点剧级删除时确认框回显作用域与剧名」，并按编号确认 OK / NG。release 未由 agent 拉起（agent 环境 exit 5 已定性环境问题），已停壳释放端口。

## 八十七、2026-12-22 BUG-1395：预览动作冲突（主版本预览弹「选择缓存来源」确认框）

用户报「预览->仍然弹出错误确认框,无直接播放. 各自源->预览->播放,没有任何弹窗需求,弹窗的错误逻辑如何加入的,为什么加入? 加入逻辑是什么? 导致了->冲突点,异常点->预览动作不一致,预览动作冲突.」。截图弹窗标题「选择缓存来源」，两条内容 `05db19c093d2 主版本`、`004af528b93d TG --100255785894:140277`。命中 T2 整体设计裁定（推翻已 CLOSED 的 BUG-1069 定稿），三视角评审档 `episode-source-preview-direct-assessment-2026-12-22.md`，新建 BUG-1395（`5fc78dc`）。

**弹窗溯源（用户四问）**：① BUG-497（`6d8abcc` / `25585280`）引入 `browsePickOpen` 与 `episode-source-browse-picker`，当时「预览」直调 `onPreviewSource(cur.itemId)`、第二颗「浏览/播放」才在多来源时弹选择层；② BUG-1069（`9fe16e8` / `00533a23`）为消掉折叠态 L1 三颗按钮（违反 BUG-593/675「单条只留 预览 + 收起」），删除「浏览/播放」并把 `altSources.length > 0 ? setBrowsePickOpen(true) : browseSourceItem(cur.itemId)` 并入「预览」——加入理由是按钮数量合规，不是「预览需要选择弹窗」。冲突点：主版本预览弹窗，备用源预览（`episode-source-preview-alt`）与拆分对话框预览（`series-split-source-preview`）均直播 ⇒ 同名「预览」动作三处不一致；父层 `previewSourceItem(itemId)` 本就按 itemId 直开查看器、零弹窗零改主版本，`browsePickOpen` 是多余二次选择且复用「选择缓存来源」标题（实为重缓存 `sourcePick` 标题）。

**判据先行证红**：新建 `verify_episode_source_preview_direct.cjs`，对当前实现证红 `4 pass / 5 fail`（S1/S3/S4/S5/S6 红），T 双向变异牙齿有效。

**实现（最小 diff）**：`SeriesDetail.tsx` 主版本预览 `onClick={() => browseSourceItem(cur.itemId)}`；删除 `browsePickOpen` state 与 `episode-source-browse-picker` 弹窗渲染；`ui-entries.md` / `ui-entry-baseline.txt` 移除两个退役入口；`verify_bug1069_1071_media_detail.cjs` S3 改为「预览直接播放」口径；重缓存 `sourcePick` 不动。规格 `feature-media-sources.md` M19 + 「预览动作一致性」小节同步。

**验证**：`verify_episode_source_preview_direct.cjs` S1–S6/W1/T 全绿 + `--live` 真 DOM 12/12（D0 找到多来源集、D1 点主版本预览无 picker、D2 直接打开查看器）；`verify_bug1069_1071_media_detail.cjs` 13/13；`verify_bug1259_source_regression.cjs` 34/0；`npm run build` 通过；`check-docs` OK、`check-multi-review` 144/144、`check-fcs` 23 契约 0 违规、`check-pollution` 干净、`git diff --check` 干净。

**出 bin（2026-12-22 02:51，前端改动）**：`bin-update.py probe` occupied=false（dev sidecar 持有但文件未锁）→ `bash scripts/deliver.sh` → `check-delivery: PASS`。sha256：`bin/orig-hub.exe` = `f0fad1d4ae77fdddeb3feee4711ee7377d6b9fab2e2ba4b9044f8a861e6bc498`（旧 `22fb0841...`）；`bin/orig-daemon.exe` = `eab843b890ed08ad7e35d28f29f928fc84d41034ffdc32a36ab15f51fc0a0151`（未改）；`bin/orig-tg.exe` = `102f2f29e39edd4c2194d94bb5c5b9c157de4193a1552026e8ad9843bc5ef047`（未改）。提交 `849b59e5`。

**回填与待确认**：BUG-1395（`5fc78dc`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）。请用户双击 `bin/orig-hub.exe` 验收「各自源 → 预览 → 直接播放，主版本预览不再弹『选择缓存来源』确认框，重缓存的多来源选择仍保留」，并按编号确认 OK / NG。

## 八十八、2026-12-22 BUG-1390 复报：EE 上传端到端不可用（HUB 侧 6 处断点修复）

用户报「看下EE上传能用吗? 没有插件入口.」「这是最初的案,从来没改过.哪里有问题? 该提BUG提,HUB该修,修!」。查重命中既有 OPEN BUG-1390（`8a5d95b`，stage:执行）——入口形态按 12-21 定案档不变（设置 → EE 授权 分区；EE 上传不是插件，`plugins[]` 无 EE 项属既定方案），复报为 HUB 侧实现未闭合。

**根因归一**：上一轮 6/6 静态判据只做字符串存在性匹配，真栈链路 6 处断点：① `EEConnectionPanel` 调 `eeConnect()` 后直接把响应当状态写入，从不打开 `authorizeUrl`；② `oauth_client.rs` `redirect_uri` 硬编码 `127.0.0.1:0`，无回环监听；③ token 只存进程内 `OnceLock`，重启即丢且 `base_url` 恒 None；④ 面板挂载不回读 `eeStatus()`；⑤ EE 契约路径错位：换 token 打 `{base}/oauth/token`（EE 实际 `/api/v1/oauth/token`）、后台页 `/admin/settings/oauth/clients`（EE 实际 `/admin/settings/oauth`）；⑥ 上传端点读不到 token 必 401。

**实现（HUB 侧）**：
- 引擎：`oauth_client.rs` 真绑 `127.0.0.1:0` 回环监听并返回带真实端口的 `authorizeUrl`/`redirectUri`；回调校验 state 后向 `{base}/api/v1/oauth/token` 换 token；token+base_url 落系统凭据库（新增 `cred_store.rs`，Windows Credential Manager），daemon 重启自动回读；`/api/ee/status` camelCase 返回 `connected/user/baseUrl/error`；`ee_disconnect` 调 `/api/v1/oauth/revoke` 并清凭据；`studio_upload` 优先使用已授权 base_url。
- 前端：`EEConnectionPanel` 挂载回读 `eeStatus()`、点连接用系统浏览器（opener）打开 `authorizeUrl`、有界轮询（1.5s×120s）直到已连接或拿到失败原因；`EE_ADMIN_CLIENTS_PATH` 改 `/admin/settings/oauth`；`ExportPreviewDialog` 挂载回填已授权地址；zh-CN/en-US 补 `ee.connected`/`ee.authorizing`/`ee.timeout`。
- 设计档 `hub-ee-third-party-oauth-2026-12-21.md §3` 对齐 EE 仓 BUG-493 实际路由。

**判据与验证**：
- 引擎单测 `cargo test -p orig-media --lib oauth_client::` **11/11**（含本地 stub EE 完整授权码流：真回环端口、PKCE S256 一致、`/api/v1/oauth/token`、状态转已连接 alice）；`cred_store::` **1/1**；`studio_upload::` **8/8**；全量 `orig-media --lib -- --test-threads=4` **600 passed / 0 failed / 1 ignored**；`cargo check -p orig-daemon` PASS。
- 新静态判据 `scripts/verify_bug1390_ee_upload_closure.py` **6/6** + `--self-test` 旧实现全红/新实现全绿；旧判据 `verify_bug1390_oauth_client.py` **6/6** + self-test（G2 路径改 EE 实际路由）。
- 真栈 CDP `tauri-shell/verify/verify_bug1390_ee_oauth_flow.cjs`（dev 栈 + 本地 stub EE）**13/13**：连接按钮打开带真实端口的 stub 授权页、PKCE 校验一致、回调 200、面板轮询显示「已连接 EE（alice）」、未连接上传 401 → 已连接 200 → 断开回 401；旧 CDP `verify_bug1390_oauth_client.cjs` **4/4**。另实测 dev daemon 重启后 `/api/ee/status` 仍返回 `connected:true`（凭据库回读），`POST /api/ee/disconnect` 清除后回到 `{"connected":false}`。
- BUG-1379 回归：`verify_bug1379_studio_upload_plan.py` 17/17、`verify_bug1379_studio_upload_orchestration.py` 6/6；`check-docs` OK、`check-delivery: PASS`、`check-pollution` 干净。

**出 bin（2026-12-22 16:57，引擎+前端全量重建）**：`bin-update.py probe` occupied=true（release sidecar orig-daemon pid 5016）→ `hub.py release stop` → `bash scripts/deliver.sh --engine` → `check-delivery: PASS` → probe 复核 occupied=false。sha256：`bin/orig-hub.exe` = `41983814a12512a9830124e010c783b82033c4d1e95b2b0497002c1bf3919cfb`（旧 `3b5b3f8e...`）；`bin/orig-daemon.exe` = `03af11d12649a11de562d6e780810acbdbb963899fd6750fefd31bacc418efea`（旧 `fa8e8f53...`，含引擎修复）；`bin/orig-tg.exe` = `d62fbdae5e10d6c5bad153fe47b122c2520ac84ed999815b6f8189e6d38a70a6`（旧 `7e0c060d...`）。提交 `1bd141f2`。

**回填与待确认**：BUG-1390（`8a5d95b`）已追加修复评论，状态 / 标签未动（fixed ≠ closed）。请用户双击 `bin/orig-hub.exe` 验收「设置 → EE 授权 填 EE 地址 → 前往 EE 后台设置跳到 `/admin/settings/oauth` → 连接 EE 打开系统浏览器授权 → 回到设置显示已连接（用户）→ 导出后上传到 Studio 可用；断开后上传恢复 401 提示」，并按编号确认 OK / NG。注意：EE 侧需已在后台注册 `orighub-desktop` 客户端（redirect_uri 白名单含 `http://127.0.0.1:` 前缀）且 EE 后端 `/api/v1/oauth/*` 可用。

## 八十九、2026-12-22 BUG-1398：UI 与公开协议文案泄露真实站点域名并使用内部代号 EE（脱敏与命名违规）

用户截图指出设置页「EE 站点地址」输入框占位符显示真实部署域名并质问「这是什么勾八网站? 为什么在项目里?」「这是一个公开化的同步协议,为什么会有域名,而且这也违反了脱敏协议,问题非常严重. EE是什么? 谁知道EE是什么玩意?」。

**根因**：EE 集成稿里的真实部署域名被直接抄进两处用户可见 `placeholder`（设置页连接面板、导出预览弹窗）；仓库内部代号 `EE` 被当成用户术语写入 i18n 文案与引擎回调页/错误串。

**处置**：两处占位符改为 RFC 2606 示例域 `https://example.com`；中英文 20 条用户可见文案改为「内容站 / Content site」（键名不变，键集 2302=2302）；`oauth_client.rs` 回调页/错误串与 `studio_upload.rs` 提示中性化；内部标识（`/api/ee/*`、`eeConnection`、`OrigHub/EE-OAuth`）保留兼容；设计档/规则新增「术语与脱敏」判据，新增 `scripts/verify_bug1398_privacy_naming.py`（N1–N5 + 反向证伪 T1–T4）。提交 `13fec3ec`。

**验证**：`verify_bug1398_privacy_naming.py` 5/5 + self-test；`verify_bug1390_ee_upload_closure.py` 6/6 + self-test 旧红新绿；`verify_bug1390_oauth_client.py` 6/6；`cargo test -p orig-media --lib oauth_client::` 11 passed、`studio_upload::` 8 passed；`tsc --noEmit` rc=0；`check-docs` OK；`check-delivery: PASS`。新 bin sha256：`bin/orig-hub.exe` = `efc265f547e74db8ca7031c25e631c14dbeffd93e2ded9aca0eab41a0d70024f`；`bin/orig-daemon.exe` = `ac38ae1a506f2f326424fb031b80d0470c0c8c4173fc2e85a7726db632ee9ee7`；`bin/orig-tg.exe` = `de524fdd27cd77c9c3a3cf449fe39f11791fc459e559bacfd8d6079467eb983b`。

**回填与待确认**：BUG-1398（`b12635c`）已追加修复评论并挂 `WAIT:USER` + `stage:完成`（未关闭）。请用户双击 `bin/orig-hub.exe` 验收「设置 → 内容站授权 占位符为 `https://example.com`、导出预览『上传到内容站』占位符同、界面文案无 EE、OAuth 回调页中文显示『已连接内容站…』」，并按编号确认 OK / NG。

## 九十、2026-12-22 BUG-1398 追加：GitHub 公开历史脱敏清除 + 防复发门禁

用户追加「我现在非常怀疑脱敏内容泄漏到了github了」「修复,防治,一点脱敏意识都没有」。经远端逐项核实：**确证已泄漏**——GitHub `main`（`e35a3a39`）与 tag `v0.2.0`（`d63d3dff`）的两份 TSX 含明文真实部署域名，引入提交 `ef4f1654`（12-16）、`f4dc0137`（12-21）已在 GitHub 历史；`go-backup` / `backup/main-pre-rust` 与所有提交信息、公开 issue 干净。

**清除（彻底档，非仅 HEAD 止血）**：
1. 隔离克隆 `git filter-repo --replace-text` 把 5 个含域名 blob 的域名替换为 `https://example.com`，全对象库 25627 → 0 命中；1400 个 `refs/bugs/*` 实体零引用代码提交 hash，全程未动。
2. 生成 commit-map（111 个提交 hash 变化），同步 52 处文档 hash 引用与 `FIX_RULE_BASELINE`（`14e161bc`→`1382be11`），隔离克隆全套门禁自洽后切回主库，`git push --force origin main`。
3. 删除污染 tag `v0.2.0` 并重建指向干净对应提交 `d49ddc44`；删除旧 Release，用干净 tag 重新触发 `release.yml` 发布新资产。
4. GitHub API 回读 `main` 两处文件 → 0 命中；本地 `main == origin/main`；`scripts/check-privacy.py` PASS。

**防治**：新增 `scripts/check-privacy.py`（P1 扫 HEAD 可达全历史 blob 无真实域名、P2 两处 placeholder 为示例域、`--self-test` T1–T4 反向证伪；检测串分段拼接、脚本自身不落地域名；只扫 HEAD 可达链，不碰含举报原文的 git-bug `refs/bugs/*`），接入 `scripts/hooks/pre-push` 与 `.github/workflows/ci.yml` registry job。规则 `docs/rules/code-constraints.md`、`docs/rules/bug-evidence.md` 补记「历史同受管辖、须重写而非只修 HEAD」。

**提交**：`80ca3ab5`（门禁）、`d5416a4e`（重写后 main）、`d4ed4a8a`（规则）；远端 main 现为 `d4ed4a8a`，tag `v0.2.0` 为 `d49ddc44`。Release 资产由干净 tag 重建中。

## 九十一、2026-12-22 BUG-1398 追加：全部 EE 项目限定命名改为通用 OAuth 协议命名

用户报「EEConnectionPanel X 不是EE,应该有通用协议的名称和名字,这不是项目限定死的,所有EE地方都需要检查」，并在选项中裁定「OAuth 授权」口径：界面文案与内部标识符全部统一为 OAuth 通用协议名，只保留跨仓契约值。

**根因**：BUG-1398 第一轮只改了用户可见文案（「内容站 / Content site」），刻意保留了内部标识 `EEConnectionPanel` / `eeConnection` / `ee.*` / `/api/ee/*` / `EE_CLIENT_ID` / `EE_SCOPE` / `EEStatus`/`EEToken` / `OrigHub/EE-OAuth`。用户指出授权是通用 OAuth 2.0 协议，不属于任何项目限定，内部命名同样不能绑定具体项目。

**处置（22 文件）**：
- 引擎：`EE_CLIENT_ID`→`OAUTH_CLIENT_ID`、`EE_SCOPE`→`OAUTH_SCOPE`、`EEToken`→`OAuthToken`、`EEStatus`→`OAuthStatus`、`EEConnectReq`/`EECallbackReq`→`OAuth*`、`ee_status/ee_connect/ee_disconnect/ee_callback`→`oauth_*`、`/api/ee/*`→`/api/oauth/*`、凭据目标 `OrigHub/EE-OAuth`→`OrigHub/OAuth`；对端仓注释中性化。
- 前端：`EEConnectionPanel.tsx`→`OAuthConnectionPanel.tsx`、`eeConnection`→`oauthConnection`、`ee.*`→`oauth.*`、`EEConnectionState`→`OAuthConnectionState`、`/api/ee/*`→`/api/oauth/*`、data-testid 前缀 `ee-`→`oauth-`；中英文案统一「OAuth 授权 / OAuth connection」「服务站点地址 / Service site address」。
- **跨仓契约值保留**：`orighub-desktop`、scope `media.upload media.read`、对端 `/oauth/authorize`、`/api/v1/oauth/*`、`/admin/settings/oauth`。
- 判据 `verify_bug1398_privacy_naming.py` 反转 N5（内部标识统一 OAuth 命名）、新增 N6（运行时源码无 EE 标识符回流）与 T5 反向证伪；`check-privacy.py` 面板路径同步；BUG-1390 四个判据/验证脚本同步新命名；`code-constraints.md`、`bug-evidence.md`、设计档术语段补记「通用 OAuth 命名，禁止 EE/项目限定词回流」。

**验证**：`verify_bug1398_privacy_naming.py` N1–N6 ALL PASS + self-test T1–T5；`verify_bug1390_ee_upload_closure.py` 6/6 + self-test 旧红新绿；`verify_bug1390_oauth_client.py` 6/6；`cargo test -p orig-media --lib` oauth_client 11 / cred_store 1 / studio_upload 8 passed；`cargo check -p orig-daemon` PASS；`npx tsc --noEmit` rc=0；`check-docs` OK；i18n 欠账仍 1122（未增长）；`check-privacy` PASS。提交 `e72afdd4`。

**待确认**：请按 BUG-1398 验收「设置 → OAuth 授权 分区、服务站点地址、连接 OAuth 服务、OAuth 客户端管理」，并按编号确认 OK / NG。注意本轮只改命名，client_id 仍需在对端后台按上一轮说明注册为 `orighub-desktop`、白名单 `http://127.0.0.1:`、scope 两项。

## 九十二、2026-12-23 REV-B 跨仓对接后续：两条独立 BUG 建档（未实施）

用户 2026-12-23 裁定按方案 B 在 hub 侧按规则开单，仅提供定位与判据。经只读核查，hub 客户端实现与 REV-B（对端 `docs/modules/auth/oauth/00-INDEX.md` §11：内置受保护 `orighub-desktop`、零 Client 配置）逐项对齐，三项判据（`verify_bug1390_oauth_client.py` 6/6、`verify_bug1390_ee_upload_closure.py` 6/6、`verify_bug1398_privacy_naming.py` ALL PASS）全绿。按 `AGENTS.md` §4 唯一建号通道开两条独立实体，均停 `stage:记录`，方案评审前不写实现代码：

- **BUG-1399**（`ae6f702`）：现象——`oauth_client.rs:158` 已持久化 `refresh_token`，但 `:252` `current_token()` 只返回 `access_token`，对端 `access_token_ttl=3600s` / `refresh_token_ttl=720h`，授权满 1 小时后上传 401 须重连。处置——按 §4 八阶段评审 `ensure_valid_token()` 续期、凭据轮换、并发单飞与失败提示，评审确定后实施。
- **BUG-1400**（`9ebb189`）：现象——决策档 §2/§3 与 `oauth.openSettings` 中英文案仍把「后台注册客户端」写成 hub 授权前置，与 REV-B 零配置契约冲突。处置——同步决策档与按钮文案为「内置受保护客户端 / OAuth 授权设置」，保持 `OAUTH_CLIENT_ID`、跳转路径与 `data-testid` 不变，补判据断言。

**待确认**：请按编号确认 BUG-1399、BUG-1400 的修复方案（或给出调整意见），确认后再进入确定与执行阶段；当前未改任何 hub 源码或文案。

## 九十三、2026-12-23 BUG-1399 / BUG-1400：用户对两条方案回「两条都通过，按方案通过」→ 实施闭环

用户 2026-12-23 按编号批准 REV-B 跨仓对接后续两条方案，进入确定与执行阶段。

### BUG-1399：OAuth access_token 过期自动续期（`ae6f702`）

**根因**：`oauth_client.rs` 已持久化 `refresh_token`，但 `current_token()` 原样返回 access_token，无过期判断与 refresh 消费路径；对端 `access_token_ttl=3600s`，授权满 1 小时上传必 401。

**处置**：
- `StoredSession` 增 `expires_at_secs`/`obtained_at_secs`（`#[serde(default)]` 兼容老凭据库），`REFRESH_MARGIN_SECS=60`、`should_refresh()` 纯判据；
- 新增 `pub async fn ensure_valid_token(force: bool)`：临近过期或 `force` 时用 `refresh_token` 调 `/api/v1/oauth/token`（`grant_type=refresh_token`、`client_id=OAUTH_CLIENT_ID`）轮换，回写内存会话与系统凭据库；
- `clear_session_error()`：续期失败清理会话与凭据库、写 `status().error` 明确原因引导重连，不静默、不回落账号密码；
- `refresh_lock()` = `tokio::sync::Mutex<()>` 单飞，分段持锁保证 future 为 Send，并发仅发一次 refresh；
- `studio_upload.rs`：`studio_upload()` 先 `ensure_valid_token(false)`，新增 `post_upload_json()` 在批次中途 401 时 `ensure_valid_token(true)` 强制续期重试；恢复中性错误串 `"Content site not connected or authorization expired: …"`。
- 判据先行：`scripts/verify_bug1399_token_refresh.py`（C1–C6 + self-test T1–T5 旧红新绿、改坏单点必 FAIL）；Rust 新增 5 个行为单测（真 stub 覆盖过期轮换/凭据回写/401 失败清理/并发单飞/提前量）。

**验证**：`verify_bug1399_token_refresh.py` 6/6 + self-test ALL PASS；`cargo test -p orig-media --lib` 604 passed（oauth_client 15 passed，含 5 个新增续期用例）；`cargo check -p orig-daemon` PASS。

### BUG-1400：零 Client 配置契约文案同步（`9ebb189`）

**根因**：决策档 §2/§3 与 `oauth.openSettings` 仍以「管理员后台注册客户端」为 hub 授权前置，与 REV-B §11.2 B1/B4「内置受保护公共客户端、零配置闭环」冲突。

**处置**：决策档 §2/§3 改为内置受保护公共客户端 `orighub-desktop` + 零配置闭环，说明「前往 OAuth 授权设置」按钮仅查看连接/授权状态与撤销、不注册客户端；`oauth.openSettings` 改「前往 OAuth 授权设置 / Open OAuth connection settings」；`OAUTH_CLIENT_ID`、`OAUTH_SCOPE`、`/admin/settings/oauth`、data-testid 全部不变。判据：`scripts/verify_bug1400_zero_config_copy.py`（C1–C3 + self-test T1–T4）＋ `verify_bug1398_privacy_naming.py` 新增 N7/T6；两条新判据接入 `pre-push` 与 `ci.yml` registry job。

**验证**：`verify_bug1400_zero_config_copy.py` 3/3 + self-test ALL PASS；`verify_bug1398_privacy_naming.py` ALL PASS（含 N7）+ self-test ALL PASS；`verify_bug1390_oauth_client.py` 6/6、`verify_bug1390_ee_upload_closure.py` 6/6；`check-privacy` PASS；`npx tsc --noEmit` rc=0；`check-docs` OK；i18n 欠账仍 1122（2302 键集一致，未增长）。

**提交**：`57ee318d`（实现 + 判据 + 门禁）。bin 与 git-bug 回填见下段。

## 九十四、2026-12-23 BUG-1401：导出/上传被焊成串行流水线，导出设计与实现缺陷（用户推翻，停 stage:记录）

用户「导出和上传有什么关系? 而且导出的设计和实现都有问题,完全是不同功能,甚至是异常功能,设计和实现完全有问题」。按 `AGENTS.md` §4 停 `stage:记录` 建档（`039c1f7`），未改任何代码。

**实证**（只读核查，非推断）：
- 设计档 `ee-export-p6-2026-09-25.md:14,78` 把导出定义为「供 studio 上传的临时包、库内字节不动」；`hub-studio-upload-plan-2026-12-16.md:9,40-65` 上传计划输入恒为 `export_dir` + `manifest.json`（schema `orighub-export/1`）+ `content.json`；`studio-upload-orchestration-2026-12-16.md:27,44` 上传入口嵌进导出成功视图。
- 代码 `studio_upload.rs:288-291,313,342,153,165,188`：`StudioUploadReq { base_url, export_dir }`，读导出副本拼接本地路径；`ExportPreviewDialog.tsx:264,161`：上传面板仅 `exportResult` 存在时渲染，`studioUpload({ exportDir: exportResult.exportDir })`；`routes.rs:6259` 完备性闸口挂在导出端点。
- 后果：上传前必须选空目录、`export_bundle` 全量复制视频字节到磁盘、写 manifest/content.json，再从副本读回逐片上传；库内已有 `cache::resolve_item_path` 可按 item 直取原始字节，导出中转是一次全量冗余复制 + 额外空目录约束。

**待拍板**：方向 A 解耦（上传直连媒体库字节，导出若保留则为独立「导出到本地」功能，上传另立入口与契约）；方向 B 保留导出前置但改为临时缓冲、去掉用户选空目录并明确文案；方向 C 用户另指定范围。裁定后按 §4 走设计档 → 建单 → 实施，当前不动代码。

## 九十五、2026-12-23 BUG-1401：用户裁定方向 A → 导出/上传解耦实施闭环

用户 2026-12-23 裁定 **A**（解耦）：上传按剧/分集直连媒体库原始字节，与导出彻底分开；导出若保留则退为独立「导出到本地」功能；上传另立独立入口与请求契约。

### 设计档先行 + 判据先行

- 新设计档 `docs/design/decisions/studio-upload-decouple-from-export-2026-12-23.md`（`status: decided`）：定义新 `POST /api/media/studio/upload` 契约 `{baseUrl?, seriesIds?, episodeIds?}`（无 `exportDir`），服务端按 id 查 `media_series JOIN media_episode JOIN media_item`，取 `file_path` 经 `cache::resolve_item_path(lib_root, ...)` 直取字节，sha256 现算，缺字节进 failures、无完备性闸口；导出端点保留、语义收窄为「导出到本地」；上传入口独立到媒体库上下文动作条 `data-testid="media-studio-upload"`。`check-docs.py --fix` 刷新 `docs/README.md` 索引。
- 判据 `scripts/verify_bug1401_upload_decoupling.py`（D1–D5 + self-test T1–T7 旧红新绿、改坏单点必 FAIL）先行；接入 `scripts/hooks/pre-push` 与 `.github/workflows/ci.yml` registry job。

### 引擎改造（`download-engine/crates/orig-media/src/studio_upload.rs`）

- `StudioUploadReq` 去 `export_dir`，改 `series_ids`/`episode_ids`（`#[serde(default)]`，均空 = 全库）。
- 新增 `LibraryVideoRow`、`library_video_rows(st, series_ids, episode_ids)`（直读 `st.store.conn`，标题/简介权威源取 `media_item`，BUG-848 后 `media_episode.title` 恒 NULL）、`build_upload_plan_from_library`（经 `resolve_item_path` 解析库根相对/绝对路径，sha256 现算，缺字节逐条进 `UploadFailure`）。
- `studio_upload()` 改库内直取：`lib_root = st.store.library_root().await`，零复制、不读任何导出清单；保留 `ensure_valid_token(false)`、Bearer、initiate→parts→complete、`post_upload_json` 401 强制续期。
- 旧 P6 纯决策 `build_upload_plan` + `Export*` 结构 + 5 个历史单测迁至 `#[cfg(test)] mod studio_upload_legacy`（`studio_upload_legacy.rs`），生产构建不含导出清单代码；`download-engine/verify/verify_bug1379_studio_upload_plan.py` 合并归档+主文件视图，17/17 保留不减牙。新增 3 个库内直取单测（按 id 解析路径零复制 / 缺字节进失败 / 绝对路径恒等）。

### 前端解耦

- 从 `ExportPreviewDialog.tsx` 移除上传面板、上传态、`studioUpload`/`oauthStatus` import 与 `doStudioUpload()`；导出弹窗只做预览 + 导出。
- 新增独立 `tauri-shell/src/components/media/StudioUploadDialog.tsx`（`data-testid="media-studio-upload"`）：勾选剧集（`seriesIds`，全选 ⇔ 全库）、站点地址（`https://example.com`，回读 OAuth 状态预填）、授权只读提示、逐文件结果；不要求选空目录、不收账号密码、复用既有 `media.studioUpload.*` i18n 键。
- `tauri-shell/src/api/media.ts` `studioUpload()` 请求体改 `{baseUrl?, seriesIds?, episodeIds?}`；`ContextBarSeriesActions.tsx` 在导出按钮旁新增常驻独立入口；`useStore.ts` `FilesActions` 增 `studioUpload`；`MediaLibraryPanel.tsx` 接线注册并渲染新弹窗。

### 验证与回归

- `verify_bug1401_upload_decoupling.py` 5/5 + self-test ALL PASS（T1–T7）；`verify_bug1379_studio_upload_plan.py` 17/17。
- `cargo test -p orig-media --lib -- --test-threads=2`：**607 passed / 0 failed / 1 ignored**；`cargo check -p orig-daemon` PASS；`npx tsc --noEmit` rc=0。
- 回归：`verify_bug1398_privacy_naming.py` ALL PASS（N3/P2 两处 placeholder 锚点随入口迁至 `StudioUploadDialog.tsx`）+ self-test ALL PASS；`check-privacy.py` PASS（P1 全历史无真实域名、P2 示例域）；`verify_bug1399_token_refresh.py` 6/6、`verify_bug1400_zero_config_copy.py` 3/3、`verify_bug1390_*` 全绿；`check-docs` OK；`check-eol --all` OK；i18n 欠账仍 1122（2302 键集一致，无新增违规）。
- `bash scripts/deliver.sh --engine`：`check-delivery: PASS`，`bin/orig-hub.exe`、`bin/orig-daemon.exe`、`bin/orig-tg.exe` 与安装包刷新（2026-12-23 04:34）。

## 九十六、2026-12-23 BUG-1402：选择条两行 wrap 导致 `rounded-full` 外框拉伸变形

用户「底框异常且变形」（截图实证：媒体库剧集墙底部绿色圆角选择条折成两行，第一行 已选1条/全选本页/全不选/合并剧集/整理媒体库/批量打标/批量导出，第二行 批量删除/清空选择；外框被拉伸成椭圆端帽、挤压边角按钮）。查重后自动建档 `678e22a`（`## 现象` 文字转述 + `## 首报种属` 四维 + v6 检查清单 C1/C2/C3）。

**根因**：`tauri-shell/src/components/ui/selection-bar.tsx:64` 容器同时带 `flex-wrap` 与 `rounded-full`。`rounded-full`（9999px）被 CSS 钳到高度一半：单行约 44px→22px 恰好胶囊，两行 82px→41px 膨胀成椭圆，两端半圆帽挤压边角按钮。`docs/standards/style.md` §2/§3 亦写死 `rounded-full`。

**判据先行 + 修复**：
- 先写 `scripts/verify_bug1402_selectionbar_no_wrap_deform.py`（C1–C4 + `--self-test` T1–T7 旧红新绿、改坏单点必红）与 `tauri-shell/verify/verify_selectionbar_no_wrap_deform.cjs --teeth --live`（真浏览器读本仓构建 CSS + 实际 class 量 computed 几何，含 CSS 层反向证伪），旧实现红 `EXIT=1`；接入 `scripts/hooks/pre-push` 与 `.github/workflows/ci.yml`。
- 修复 `selection-bar.tsx:64` `rounded-full` → `rounded-3xl`（有界 24px），保留 BUG-1367 定位、BUG-406 `countLabel`、`flex-wrap` 基线；同步 `docs/standards/style.md:39` §2 与 `:66` §3。

**验证与出 bin**：
- Python 判据 4/4 + self-test 7/7 ALL PASS；`.cjs --teeth --live` 9/9 + 真浏览器几何 L1/L2/L3 全绿，实测 `{"w":380,"h":82,"radius":"24px","rows":2}`（css=`styles-MTWSoZKC.css`），注入 `rounded-full` 量出 `3.35544e+07px`（约 41px 椭圆变形）。
- 回归：`verify_bug1367_batch_action_bar.cjs` 7/7；`npx tsc --noEmit` rc=0；`npm run build` rc=0；`check-docs.py` OK；`check-privacy.py` PASS。
- `bash scripts/deliver.sh`：`check-delivery: PASS`，`bin/orig-hub.exe` 刷新（05:32:17 ≥ 最新源码 05:20:36）。
- git-bug `678e22a` 回填 `## 栈帧` + `## 验收证据`、`stage:完成` + `WAIT:USER`。待用户按 BUG-1402 编号确认 OK/NG。

## 九十七、2026-12-23 BUG-1403：`.btn-hit` 覆盖 `absolute` 致模态关闭按钮消失

用户「弹窗的关闭按钮呢? 怎么关闭? 基础流程都没做好.」（截图实证：文件管理页详情弹窗 `f0c2577f174aca3fcba19b52c311062f--100445769759...`，内容 类型视频/大小 114 MB/日期 2026-09-24/来源旧版下载/字节已在本地/路径 `D:/OrigDown/legacy-downloads/...`，底部只有 打开/打开目录/删除，右上角无 ✕）。查重无精确重复（相关历史 BUG-560 确立可见 ✕ 契约、BUG-1389 引入 `.btn-hit`），自动建档 `5c46672`。

**根因**：BUG-1389 在 `tauri-shell/src/styles.css:15` Tailwind `@import` 之后的层外新增 `.btn-hit { position: relative; }`。构建 CSS `styles-MTWSoZKC.css` 中 `.btn-hit{position:relative}`（偏移 88257）位于 `.absolute{position:absolute}`（偏移 8198）之后，同为单类选择器，覆盖了 `dialog.tsx:36` `CLOSE_BTN` 的 `absolute right-3 top-3 z-30`。关闭按钮退化为面板前的流内元素，被挤到面板左上角外侧。真浏览器旧态量得 `position=relative`、按钮 `(292,268)` 在面板 `(304,288,512×156)` 外，`insidePanelTopRight=false`，截图复现孤立小 ✕。影响所有用 `DialogShell` 默认关闭按钮的弹窗。

**判据先行 + 修复**：
- `scripts/verify_bug1403_dialog_close_visible.py`（C1–C4 + `--self-test` T1–T7 旧红新绿、改坏单点必红）与 `tauri-shell/verify/verify_bug1403_dialog_close_visible.cjs --teeth --live`（读本仓构建 CSS 装 `DialogShell` fixture 量 computed 几何 + CSS 层牙齿）先行，旧实现 `EXIT=1`；接入 `scripts/hooks/pre-push` 与 `.github/workflows/ci.yml`。
- `styles.css:15` 改 `.btn-hit:not(.absolute):not(.fixed):not(.sticky)`；`::after` 36×36 命中扩展保留，`DialogShell` / `ItemDetailDialog` 未改。

**验证与出 bin**：
- Python 4/4 + self-test 7/7 ALL PASS；`.cjs --teeth --live` 5/5 + 真浏览器 L1–L4 全绿，修复后 `position=absolute`、`insideTopRight=true`、按钮 `(772,280)` 落在面板 `(304,268,512×164)` 右上角、`::after` 36×36、普通 Button 仍 `relative`；CSS 层注入无条件 `.btn-hit{position:relative}` 必量出脱离右上角。截图确认 ✕ 回到标题行右侧可见。
- 回归：BUG-1402 选择条判据 9/9 + 4/4、BUG-1367 7/7、`npx tsc --noEmit` rc=0、`npm run build` rc=0、`check-docs` OK、`check-privacy` PASS。
- `bash scripts/deliver.sh`：`check-delivery: PASS`，`bin/orig-hub.exe` 刷新（06:08:31 ≥ 最新源码 06:01:15）。
- git-bug `5c46672` 回填 `## 栈帧` + `## 验收证据`、`stage:完成` + `WAIT:USER`。待用户按 BUG-1403 编号确认 OK/NG。

## 九十八、2026-12-23 BUG-1404：选择条 `left-1/2` shrink-to-fit 导致两行孤儿按钮

用户 2026-12-23 截图反馈：「这个能不能放一行,或者排版合适点,下面就2个按钮」（截图：剧集墙底部选择条第一行 已选1条/全选本页/全不选/合并剧集/整理媒体库/批量打标/批量导出，第二行仅 批量删除/清空选择）。查重后自动建档 `8b245d5`。

**根因**：`selection-bar.tsx` 容器 `absolute bottom-4 left-1/2 -translate-x-1/2` 且宽度 auto，绝对定位 shrink-to-fit 可用宽度按包含块 50% 计算（760px 父容器 → 380px 条宽），9 个控件被迫折成两行、第二行只剩两个按钮；并非按钮总宽真的超出右栏（自然单行约 632px）。

**判据先行 + 修复**：
- `scripts/verify_bug1404_selectionbar_single_row.py`（3/3 + `--self-test` 4/4 旧红新绿、单点改坏必红）与 `tauri-shell/verify/verify_bug1404_selectionbar_single_row.cjs --teeth --live`（5/5 + 真浏览器 L1–L3 含 CSS 层牙齿）先行，旧实现 `EXIT=1`；接入 pre-push 与 CI registry。
- `selection-bar.tsx` 容器 class 增加 `w-max max-w-[calc(100%-2rem)]`，保留 BUG-1367 定位与 `flex-wrap`/`rounded-3xl`；`docs/standards/style.md` §2 同步宽度约束与单行/窄屏换行说明。BUG-1402 真浏览器 fixture 改为 480px 窄容器，继续验两行时圆角 24px 有界。

**验证与出 bin**：
- 真浏览器几何：760px 父容器 `w=702 h=46 rows=1 centerOffset=0 radius=24px`；窄容器 360px `rows=3 radius=24px`；旧 class 牙齿复现 `w=380 h=82 rows=2`。
- 回归：BUG-1402 9/9 + L1–L3（480px `w=448 h=82 rows=2 radius=24px`，`rounded-full` 牙齿 `3.35544e+07px`）、BUG-1367 7/7、BUG-1401 5/5 + self-test、BUG-1403 rc=0；`npx tsc --noEmit` rc=0；`npm run build` rc=0；`check-docs` OK；`check-privacy` PASS。
- `bash scripts/deliver.sh`：`check-delivery: PASS`，`bin/orig-hub.exe` 刷新（17:30:36 ≥ 最新源码 17:23:03）。
- git-bug `8b245d5` 回填 `## 栈帧` + `## 验收证据`、`stage:完成` + `WAIT:USER`。待用户按 BUG-1404 编号确认 OK/NG。

## 九十九、2026-12-23 BUG-1405：上传到 OAuth 弹窗自建剧集选择，未联动外层选择

用户 2026-12-23 反馈：「上传到 OAuth 服务 应该和外面的选择联动,而不是自己新开一个功能吧?」。查重后自动建档 `594d1ce`。

**根因**：`StudioUploadDialog` 接收全库 `series` 并在内部维护 `checked` Set 与 checkbox 列表 + 全选/取消全选，`MediaLibraryPanel` 传 `series={series}` 而非外层已选剧集，选择条没有上传动作；违反设计档 §2.3「复用库选择态」。

**判据先行 + 修复**：
- `scripts/verify_bug1405_upload_uses_selection.py`（3/3 + `--self-test` 5/5 旧红新绿、改坏单点必红）先行，旧实现 `EXIT=1`；接入 pre-push 与 CI registry。
- `StudioUploadDialog.tsx` 删除 `checked`/toggle/全选/checkbox 列表，只读展示外层已选剧集（`studio-upload-scope`），请求 `seriesIds: series.map((s) => s.id)`。
- `MediaLibraryPanel.tsx` 选择条新增「批量上传」动作（`series-bulk-upload`）以 `selectedSeriesList` 打开弹窗；上下文入口经 ref 读取最新外层选择，未选时提示 `media.studioUpload.selectSeriesFirst` 且不打开空弹窗；弹窗改为 `series={studioUploadSeries}` 快照。
- 12 个语言包补 `media.series.bulkUpload` / `media.studioUpload.selectSeriesFirst`（键集/占位符一致）；设计档 §2.3/§4 同步选择联动并记录用户修正原话。

**验证与出 bin**：
- Python 3/3 + self-test 5/5 ALL PASS；`npx tsc --noEmit` rc=0；`npm run build` rc=0；`check-docs` OK；`check-privacy` PASS；i18n 欠账保持 1122（2304 键集，无新增违规）。
- `bash scripts/deliver.sh`：`check-delivery: PASS`，`bin/orig-hub.exe` 刷新（17:30:36 ≥ 最新源码 17:23:03）。
- git-bug `594d1ce` 回填 `## 栈帧` + `## 验收证据`、`stage:完成` + `WAIT:USER`。待用户按 BUG-1405 编号确认 OK/NG。
