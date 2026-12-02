# 待用户确认清单（方案 B · 流程补录 2026-12-02）

> 生成时间：2026-12-02
> 唯一事实来源：git-bug（webui `127.0.0.1:4631`）。本文件只是**本轮 9 条 + BUG-1230 后端实现的人读索引**，不是缺陷镜像档。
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

> 未列入本清单的历史项（BUG-1213 进度语义、BUG-1217 P1/P2、BUG-1218 P1–P5）属于未完成工作，不是「fixed 待确认」，需另开执行轮次，本轮不动。
