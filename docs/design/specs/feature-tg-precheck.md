---
status: decided
date: 2026-12-08
topic: tg
module: engine+shell
decided-by: 用户 2026-12-08「BUG-1310 按 M2 推荐」「入口别漏」
decided-at: 2026-12-08
landed-in: routes.rs / store.rs / TgFilterPanel.tsx / TgPanel.tsx / api/tg.ts
superseded-by: —
---

# 规格：TG 入库前媒体预检（BUG-1310 / M2）

判据源：`docs/design/decisions/tg-pre-download-media-inspection-2026-12-08.md` M2 与 D1=C / D2=A / D3=B。
用户确认原话：「BUG-1310 按 M2 推荐」「入口别漏」。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M2` | 水印必须在入库前给判断依据：跨时间 5 段小 Range 抽帧；入口主在命中行/组行展开区、副在缓存入库弹窗 meta 区，两处共用同一 `probeTgHit()` | 本文 §2 两个入口、§4 V4；决策档 `tg-pre-download-media-inspection-2026-12-08.md` M2 | 用户 2026-12-08「BUG-1310 按 M2 推荐」「入口别漏」 |
| `M15` | BUG-1194 教训：标题栏与 chip 副条不新增按钮，避免再次撑高 | 本文 §2 硬规则 5 | 2026-11 BUG-1194 / M15 |
| `M3` | 推翻 M2 中的「跳过入库」：二态唯一，探测区只呈现证据，勾选框独占决策（勾 = 入库 / 不勾 = 不入库）；skip testid 与 `tg.probeSkip` 复活必红 | 本文 §2 硬规则 3、§4 V5；`verify_bug1310_pre_download_precheck.cjs` T7–T9；决策档 M3 | 用户 2026-12-11「跳过入库 异常设计仍然存在」 |
| `W1` | BUG-1341 首轮只修了主入口；副入口 `TgPanel.tsx` 五帧仍各 64×48、`cursor:auto`、点击无反应 ⇒ 用户再次判 NG。判据改为**两个 surface 同口径**：有画面的帧可点开统一 `media/Lightbox` 按原尺寸目检，unknown 帧给帧级原因且不伪造画面 | 本文 §2 硬规则 6、§4 V7；`TgFilterPanel.tsx`/`TgPanel.tsx`；判据 `verify_bug1341_precheck_frames_viewable.cjs` 扩展至主/副两入口 | 2026-12-10「跨时间抽样 5 帧（仅人工目检，不代表无水印）水印仍然无效。NG无数次了。」 |

## 1. 三个 tiers 的硬契约

### T0 免费元数据
- `Store::filter_messages*` 的命中行必须带出 `width`/`height`（`media_message` 已有列，由 TG 同步写入）。
- 前端命中行/组行与入库弹窗显示 `WIDTH×HEIGHT · 时长 · 大小 · MIME`；缺失字段显示「未知」，禁止当 0 或「无水印」。

### T1 有界探测
- 唯一端点：`POST /api/tg/monitor/probe`，请求体 `{chatId,messageId,budgetBytes?}`。
- 后端用现有 `Client::media(chat,msg,MediaRange::Closed(0,budget-1))` 取**前 1 MB**（默认，硬上限 4 MB），写临时文件后跑现有 `ffprobe_format`/`extract_format`。
- 临时字节在响应前删除；**不得**写 `cache_task` / `media_item` / `downloaded`；探测前后库行数相同。
- 结果：`{status:'ok'|'unknown', reason?, format:{container,codec,audioCodec,bitrate,width,height,durationSecs}|null, cached, cancelled}`。失败/超时/缺 ffprobe ⇒ `unknown` + 原因；`unknown` 与「干净/可播/高质量」互斥。
- `POST /api/tg/monitor/probe/cancel` 按 `(chatId,messageId)` 取消在途探测；结果标记 `cancelled=true`，不写部分成功。
- 同一 `(chatId,messageId,budget)` 在进程内缓存；重复点不重复请求。

### T2 入库前抽样水印预览
- 同一次 probe 响应还返回 `frames[]`：按已知 `size` 取约 10/30/50/70/90% 五个偏移，每段 `≤256 KB`（总 ≤1.25 MB），各抽 1 帧 JPEG data URL。
- 每段独立成功/失败；失败帧 `status:'unknown'` + 原因，**不得**用相邻帧顶替；五帧全失败只回 `unknown`，不回「无水印」。
- 抽样预览只支持人工目检；机器不写 watermark verdict、不输出「无水印」结论；OCR 候选另立 BUG。
- 单帧抽不出是允许结果，不许把 Range 改成整文件下载「顺手下完」。

## 2. 两个入口（用户点名「入口别漏」）

| 面 | 入口 | 位置 | 受体 |
|---|---|---|---|
| 主 | `tg-filter-probe-button` | TG 命中工作台**命中行 / 组行展开区**，紧挨缩略图与标题 | 这一条/这一组待入库内容 |
| 副 | `tg-filter-cache-probe-button` | 缓存入库弹窗 `tg-filter-cache-meta` 摘要区（条数/频道/组号旁） | 同一批待入库内容 |

硬规则：
1. 两个入口**都调用同一个** `api/tg.ts::probeTgHit()`；禁止各写一套请求、状态或缓存。
2. 结果区各自就地展开：主 `tg-filter-probe-result`、副 `tg-filter-cache-probe-result`；都渲染 `format` 摘要与 `frames[]` 五帧。
3. **二态唯一，无跳过入库**：探测区只呈现证据，入库决策只由勾选框表达（勾 = 入库，不勾 = 不入库）。BUG-1329 用户裁定删除 `tg-filter-probe-skip` / `tg-filter-cache-probe-skip`；任一 testid 或 `tg.probeSkip` 文案复活必红。
4. 禁止位置：全局工具栏、底栏、播放页、设置页（受体是内容，入口只能在承载它的行或入库弹窗，P8/P9）。
5. 标题栏与 chip 副条不新增按钮，避免再次撑高（M15 / BUG-1194 教训）。
6. 两处五帧都必须能**按原尺寸目检**：有画面的帧可点开统一 `media/Lightbox`，unknown 帧显示帧级原因且不得渲染 `<img>`。禁止「能出 JPEG 但 64×48 看不清水印」的假可见（W1）。
7. **无 video 单元不调用 probe**：`hasIngestableMedia(unit)` 为 false 时，入口按钮禁用并显示本地原因态 `no_video`；不得把 photo / text 兜底送进视频探测链，也不得与探测失败同为 `unknown`（2026-12-21 D1-A）。后端 `status` 枚举不变。
8. **批量探测是工作台本地操作**：按钮按下后 disabled + `aria-busy` + 「探测中 N/M」计数；同一批在途期间重复点击不再发请求。状态留在筛选工作台，不进底栏、不改 7 槽固定序（2026-12-21 D2-A）。
9. **无入库媒体单元默认隐藏**：`visibleUnits` 叠加 `hasIngestableMedia` 过滤；提供显式开关查看原始 caption 命中，但纯文本 / 纯图片单元不可勾选入库。服务端 `caption LIKE` 匹配列、`filter.hits` 总数与分页游标不变（2026-12-21 D3-A）。

## 3. 前端状态机

- 后端结果：`idle → probing → ok | unknown | cancelled`；`probing` 时按钮禁用并显示进度；再次点同一对象直接读缓存。
- 本地前置：`no_video` 是不调用后端的终态原因，只用于无 video 单元；它不是后端 `status`，不得写成探测失败或「无水印」。
- 切换规则/关闭弹窗不取消已缓存结果；切换条目重查缓存。
- `unknown` 显示原因，不得渲染成「无水印 / 可播 / 高质量」。

## 4. 验收判据

- V1 真 daemon 命中行带 `width`/`height`，真 DOM 显示 `1920×1080`；删字段必红。
- V2 请求体含 `chatId`/`messageId`/`budgetBytes`；探测后 `cache_task`/`media_item` 行数不变；把 Range 改成整文件下载必红。
- V3 五帧抽样按 10/30/50/70/90% 偏移、每段 ≤256 KB；某段失败只该帧 unknown；把失败帧写成「无水印」必红。
- V4 **两个入口都存在且共用同一 API 函数**；删任一入口、或任一入口另写请求函数，必红。
- V5 二态唯一：探测区无跳过入库按钮，勾选 = 入库 / 不勾 = 不入库；任一 skip testid 或 `tg.probeSkip` 复活必红（BUG-1329 用户裁定）。判据 `verify_bug1310_pre_download_precheck.cjs` T7–T9。
- V6 反向证伪：每个契约至少一组变异必 FAIL + exit 1；判据不随代码改写。
- V7 **两个入口的五帧都必须可放大目检**：静态核 onClick / cursor / title / 帧级 reason；点可看帧开统一灯箱且任一方向 ≥ 视口 50%、≥ 原帧位 4 倍宽；只修一个入口必红（W1 / BUG-1341 NG 复报）。判据 `verify_bug1341_precheck_frames_viewable.cjs`。
- V8 无 video 单元 `probeTgHit` 调用数 = 0，入口 disabled + `no_video` 可读；把兜底装回必红（D1-A）。
- V9 批量按钮在途 disabled + `aria-busy` + `N/M` 计数，两次点击只产生一批真探测；去掉锁必红（D2-A）。
- V10 纯文本 / 纯图片单元默认不在 `visibleUnits`，显式开关可查看但不可勾选；改 SQL 匹配列必红（D3-A）。
