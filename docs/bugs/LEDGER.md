# BUG 统一台账（机器生成，勿手改）

> 生成：`python scripts/bug_ledger.py audit` · 2026-11-09 17:51
> 真源 = `docs/bugs/BUG-*.md` 档头 `- 状态:` + `docs/bugs/README.md` 索引行；本表只做口径归一与跨档核算。
> 用户 2026-11-09 裁定：**Open 必须为 0 才算一次小修复完成**；本表是达标读数，不是达标声明。

## 1. 状态口径（消除「未管理」）

- 档总数 **852**；非终态 **246**（其中严格 `open` 178、`partial` 12、`in_progress` 8）。
- 状态字段缺失 / 带括号说明 / 非枚举值 ⇒ 归一为 `UNMANAGED`：**48** 档。这些档此前不进任何门禁计数，是「大量未管理」的量化。
- 终态：fixed 592 / closed 12 / wontfix 2。

## 2. 反复提交同一 BUG（用户复报链实证）

- 检出 **114** 档、共 **194** 处用户复报原话；其中 **78** 档仍标 fixed/closed。
- 判据 = 档内含「复报 / 仍然没改 / 没修复 / 完全没修 / N 次报同一现象」等原话；
  不用标题相似度（同一现象的历次登记标题完全不同，聚类既会糊成一组也会漏光）。
- 流程病读数：同一现象每复报一次就开一个新档、标一次 fixed，旧档从不回查，
  于是档号越堆越多、现象始终没被结构性消灭 —— 与用户 2026-11-09 指认一致。
- **用户点名案例（跳过区间，人工核对档内关联）**：BUG-496、BUG-657、BUG-753、BUG-778、BUG-785、BUG-791、BUG-814 ——
  同一现象 7 次登记、历次标 fixed；`BUG-791:105-106` 记用户 2026-11-07 原话
  「跳过区间 问题仍然没改…但是你完全没有修复」，`BUG-785:131` 记「用户三次报同一现象…没有被结构性消灭」。

| 档 | 状态 | 用户复报原话（截断） | 同题引用 |
| --- | --- | --- | --- |
| BUG-031 | UNMANAGED | BUG-028 修完 TG 在线拉流后，用户复测「已缓存」条目仍报三条： | BUG-028 |
| BUG-051 | UNMANAGED | 用户裁定「单删、全删、清除记录、关闭窗口，问题一个都没修复」。逐项取证 + 修复： |  |
| BUG-086 | fixed | 用户报告「容器验证失败，调试阶段失败 = 没有修复任何问题」。实际排查结论与「前端坏了」相反： |  |
| BUG-110 | fixed | **发现方式**：用户反复报「TG 功能显示 `400 Bad Request: {"error":"request error: dropped (cancelled)"}`」， |  |
| BUG-155 | fixed | 「全选本页 导入目录 新建剧集 标签管理 依然是全局过滤,有提出BUG,又丢失,没修复, |  |
| BUG-164 | fixed | 用户报「三个角落实时已连接问题没修复」。实测（后端 daemon(9876)/tg(9877) 真实连接， |  |
| BUG-169 | fixed | 用户重申「"实时已连接" 3 个状态点仍然没修复」并定性为严重事故。 |  |
| BUG-173 | open | 本轮未改代码、未建新实体、未跑 S2、未提交代码 commit、未 push、未代关。本档保持 `open`。完整证据链与终态判据见 `docs/bugs/BUG-807.md` 同日复报节。 | BUG-807 |
| BUG-178 | open | **用户本轮裁定**：「在 bin 事实存在的情况下，daemon 预示着 TG 可用，当前不可用本身就是逻辑问题」。即「daemon 正常 / Telegram 完全不可用」**不是两个可以并存的事实，而是本档可用性契约的缺陷**。此前把它分层解释成「两件事」的答复方向错误，本条按缺陷复报归档。 |  |
| BUG-178 | open | - **未修**：本轮只读取证 + 复报建档。改 `tg_supervise`（hold 超时 / 持久化标志 / 对外状态）与 `/health` 语义属引擎代码改动，按「默认只做文档、点名才动」不擅动。 |  |
| BUG-214 | fixed | 用户复报（原话）：「多选批量操作问题也没有修复，批量不应该只有合并，删除，等等其他基础功能也必须支持。」 |  |
| BUG-214 | fixed | - 本条自 2026-10-08 登记后**一直未修**（状态 open 至今）——复报成立， |  |
| BUG-227 | fixed | daemon（`TG_START_WAIT_TIMEOUT=5s`，`download-engine/crates/orig-daemon/src/state.rs:45`）反复报 |  |
| BUG-229 | fixed | 复报前的修复针对的是 TG 域流。两处是否**共用同一份**「倍速 ⇒ 换源」判据待核 —— |  |
| BUG-233 | fixed | - 登记: 用户报告「设置中关于的 telegram 插件状态仍然没有修复」（此前已提出过 tg 状态 |  |
| BUG-237 | open | **本条不新开号**：同一诉求（ffmpeg 设置未实现）已登记于本条，按「复报不新开号」并入。 |  |
| BUG-237 | open | 用户原话（BUG-238 复报内）：「ffmpeg插件功能也没做完,提过好几次了,提升到最高优先级.」 | BUG-238 |
| BUG-238 | open | 用户复报「ffmpeg 插件和 yt 插件仍未修复，配置里没有任何反应」⇒ 当轮落地**可见地基**： |  |
| BUG-238 | open | 用户复报附截图：**配置 → 播放引擎**仍显示「本区块将在 M5 填充…不做任何控件」占位 |  |
| BUG-239 | fixed | **C. 播放卡顿（用户复报）**：网格仍挂载（40 条无封面候选在队列）并打开播放器后 |  |
| BUG-253 | fixed | 用户复报（原话）：「播放时间问题仍然未解决：0:32 / 0:01」 |  |
| BUG-253 | fixed | 注：报告与取证记录的「真值 242s / 0:07/0:08」为 QA 复报的另一条目原始读数；本轮验收脚本自校准选取实时可用条目（id=57，1802s）做端到端断言，结论同样适用（总数恒等于 `item.duration`，与 live 管道瞬时时长绝缘）。 |  |
| BUG-259 | open | 用户原话：「媒体库列表也出问题了，现在变成双重滚动了，之前有提过BUG，应该显示有一个上限的，为什么没有修复?」 |  |
| BUG-259 | open | 本条 = **BUG-259 的复报**（同一根因的 UI 后果首次被用户感知）。按 `bug-registry.md` §六 |  |
| BUG-269 | fixed | 本条 = **BUG-269 的复报**（同一根因「同一语义两种形态」的新实例）。按 |  |
| BUG-269 | fixed | `docs/rules/bug-registry.md` §六「复报不新开号」追加本节，**不新开编号**， |  |
| BUG-271 | fixed | - **BUG-276**（open, high, 2026-10-10）：**本条的覆盖缺口**，非复报。 | BUG-276 |
| BUG-273 | open | 已向 git-bug `a957606` 追加自包含复报评论并同步本档；状态不变（仍 open），未改 README 索引。 |  |
| BUG-273 | open | 「当前缓存播放完才会进行下一段缓存，这就造成了每个缓存点会卡顿」；BUG-582 2026-10-30 复报； | BUG-582 |
| BUG-276 | open | 计时**只活在进程内**。**本条是该修复的覆盖缺口**——不是复报（BUG-271 治的「慢流不触发空闲看门狗」 | BUG-271 |
| BUG-281 | fixed | 剧集级文案在左栏有唯一权威展示位；右栏再贴一份就是纯冗余。用户 2026-10-24 复报 |  |
| BUG-281 | fixed | 「剧集详情所有问题都没修复」点名此重复 ⇒ 裁定改为：**右栏聚焦面只在「分集独有介绍」时渲染 |  |
| BUG-282 | fixed | 本条 = **BUG-282 的复报**（同一失效模式第二次被用户感知）。按 `docs/rules/bug-registry.md` §六 |  |
| BUG-282 | fixed | 「复报不新开号」追加本节，**不新开编号**，**不改写本档任何既有正文**。 |  |
| BUG-283 | open | 这是**同一编号的第二次复报**（首次 2026-10-12，见「取证补充」）。 |  |
| BUG-285 | fixed | 「在 TG 中查看 的逻辑没有修复,是不能修复还是没有记录? 插件->对应频道对应内容.」 |  |
| BUG-285 | fixed | ⇒ 用户感知「没有修复」对**应用内跳转**这一语义成立；本修订厘清边界。 |  |
| BUG-293 | fixed | **与 BUG-273 / BUG-288 的关系（本档不是复报）**： | BUG-273, BUG-288 |
| BUG-294 | open | **它没有、也不打算交付逐条事实**。本条是它的**覆盖缺口**，不是复报。 |  |
| BUG-295 | open | - **BUG-277**（fixed）：优先级能力**已交付**。本条是「该被置顶的集合漏了一类 + 无分区」，**非复报**（见根因 ④）。 | BUG-277 |
| BUG-296 | fixed | ⇒ **复报不新开号**（本档即该案例的登记）。 |  |
| BUG-296 | fixed | 单组数据任何情况下都不应该被剧集分开丢失。」**复报不新开号**（同域问题在本档扩范围）。 |  |
| BUG-297 | open | 该纠正成立，且**把缺陷定义从「呈现层」上移到了「模型层」**：上一轮（BUG-283 复报）把落点找对了 | BUG-283 |
| BUG-297 | open | **占位名剧集**（`TG <chat_id> · <日期>`）⇒ 用户看到「丢失信息的视频」（BUG-283 复报的可见形态）； | BUG-283 |
| BUG-298 | in_progress | 规划包 M0-M7 共 8 个里程碑，其中两个在登记时发现**已有对应缺陷档**，按「复报不新开号」不另立编号： |  |
| BUG-299 | partial | **⑫ M2-T00a 读端点落地 + 下载↔文件域联动（2026-10-15）**：用户复报「入库流水线和下载仍然没有联动，没有修复」——兑现「HTTP 下载完成即自动进入文件域」的读通路。 |  |
| BUG-300 | in_progress | D7/D21 早已锁定「下载=全局任务监控（含 TG 入库）」，但下载域至复报时仍只消费引擎 |  |
| BUG-300 | in_progress | - **第三次复报（2026-10-15 晚）**：用户原话「几个逻辑问题, 下载中的TG没有状态控制. |  |
| BUG-302 | open | 用户原话（BUG-238 复报内）：「ffmpeg插件功能也没做完,提过好几次了,提升到最高优先级.」 | BUG-238 |
| BUG-305 | fixed | 来源：用户 2026-10-14 追问「在 TG 中查看 的逻辑没有修复,是不能修复还是没有记录? 插件->对应频道对应内容.」 |  |
| BUG-305 | fixed | ⇒ 用户感知「逻辑没有修复」成立：**对「应用内跳转」这一语义，确实没有修复**； |  |
| BUG-314 | fixed | BUG-300 复报③「取消不消失」修复中，我方自行把 `cancelled` 加进 `DL_FILTERS` | BUG-300 |
| BUG-314 | fixed | - BUG-300（复报③ 引入点，其「取消不消失」诉求由「全部档 + 概览计数」继续承担）、 | BUG-300 |
| BUG-315 | fixed | BUG-300 复报③ 补齐过，但**条目级没有任何干预手段** —— 一批 10 条里 1 条失败， | BUG-300 |
| BUG-315 | fixed | - 明细层从未被当作**任务监控界面**设计：BUG-300 复报③ 的补齐全部落在组行层 | BUG-300 |
| BUG-318 | fixed | —— 与 BUG-315 复报同款，已在该条跟踪，本条不重复展开。 | BUG-315 |
| BUG-318 | fixed | - BUG-315（用户复报「子的控制」= 条目明细无控制/状态/信息，在该条跟踪） | BUG-315 |
| BUG-320 | fixed | 用户同句追问的「展开内容下载、停止、控制」= **BUG-315（条目明细无控制）复报**： | BUG-315 |
| BUG-320 | fixed | BUG-300 复报③ 的补齐（按钮常驻、优先徽标、去媒体库查看）全部落在**组行层**， | BUG-300 |
| BUG-323 | fixed | - **旧落点是两处，不止库根**（同日复报补测）：`<TG 数据目录>/library`（旧库根）与 |  |
| BUG-323 | fixed | 前四轮复报都在修「路径语义」，没有一条规则说「内容不得落系统盘」。 |  |
| BUG-324 | fixed | **用户复报**：「按钮有了,但是功能全部没有实现」。 |  |
| BUG-325 | fixed | BUG-323 复报（下载路径选择无效）修到一半时跑 `cargo test -p orig-tg store::`， | BUG-323 |
| BUG-340 | fixed | 3. **此前的修错方向**：BUG-330 第三次复报只修了「频道 (524)」塞在 truncate 标题里被截 | BUG-330 |
| BUG-340 | fixed | 第三次复报中按「无授权元素」撤除，本 BUG 把节头计数/监控数/扫描状态一并撤除。 |  |
| BUG-344 | fixed | 两个方向相反的反馈（第三次复报：28px 纯图标被当成「什么都没有的空白」⇒ 放大加字； |  |
| BUG-356 | fixed | 用户复报（2026-10-21，第二次强调）：设置页 / 下载域展示的**默认下载目录**路径为 `/`，且「问题依然」。裸根 `/` 意味着下载落点退化成文件系统根，所有下载失败、UI 把 `/` 当生效路径显示。 |  |
| BUG-357 | fixed | 用户 2026-10-21 复报（原话）：「`/api/config` 请求也发现了严重问题。**一个是路径，返回的路径混乱错误**」。 |  |
| BUG-359 | fixed | 用户 2026-10-21 复报（原话）： |  |
| BUG-360 | fixed | 用户 2026-10-21 复报（原话）：「TG筛选下载逻辑混乱……展示的内容也是混乱的」「不清楚用途」。 |  |
| BUG-361 | fixed | 用户 2026-10-21 复报（原话）： |  |
| BUG-362 | fixed | 用户 2026-10-21 复报（原话）： |  |
| BUG-363 | fixed | 用户 2026-10-21 复报（原话）：「大量各种这种基础逻辑,基础排版问题,导致项目完全无法推进」。 |  |
| BUG-364 | fixed | - **R3 定位成功且高亮键 = 期望键**：`hit=s--1003969766003-4837`，`stop=hit`，`elapsed=38.4s`（复报时该条为 `hit=null stop=timeout elapsed=120.2s` ⇒ FAIL）； |  |
| BUG-364 | fixed | **复报期发现并已修的两处过程问题**（不属本缺陷本体，但曾让本档的证据恒空）： |  |
| BUG-365 | fixed | 用户 2026-10-22 复报（原话）： |  |
| BUG-365 | fixed | **附带澄清（不构成缺陷）**：item 1259 的 `bytesPresence: missing` 是 **BUG-049 的设计**——「图片 = 浏览条目（`media_item` kind=photo，`file_path=NULL`），永不下载落盘；浏览字节由 raw 端点现场代理 T | BUG-049, BUG-296 |
| BUG-366 | fixed | 用户 2026-10-22 复报（原话）： |  |
| BUG-366 | fixed | - BUG-300：TG 入库并入下载域，概览口径的复报修正来源（supersede 范围同上，`overview` 数据与侧栏徽标保留）； | BUG-300 |
| BUG-367 | open | 用户 2026-10-22 复报（原话，标注「多次提出未解决」）： |  |
| BUG-368 | open | 用户 2026-10-22 复报（原话，标注「多次提出未解决」）： |  |
| BUG-368 | open | 复报没有说清是**哪个面**（文件列表 / 入库明细 Sheet / TG 缓存管理面板 / 剧集挂图选择器），也没有说清是**哪种图片**（TG 浏览条目 / 历史落盘图片 / 集级挂图）。四个面的准入判据各不相同（已在上表列了两个），猜一个去改，改完大概率不是用户看到的那一个 —— 这正是 BU | BUG-320 |
| BUG-369 | fixed | 「播放按钮位置不对,第五次提出!仍未修复.」 |  |
| BUG-369 | fixed | - **无字节 / 无来源 ⇒ `return null`**（不做假按钮，BUG-324 复报的教训）。 | BUG-324 |
| BUG-370 | in_progress | 用户 2026-10-22 复报（原话）： |  |
| BUG-370 | in_progress | 复报时实测（`git status --short`）： |  |
| BUG-371 | fixed | 用户 2026-10-22 复报第 1 条（原话，标注「多次提出未解决」）： |  |
| BUG-371 | fixed | - BUG-367：同一次复报的第 1 条另一面（文件列表命名不统一）—— 用户这次拨回基础层，指的是本登记； | BUG-367 |
| BUG-379 | fixed | 用户 2026-10-22 报：「接口返回的内容路径也有问题，"/"和"\"的错误没有修复， |  |
| BUG-379 | fixed | 用户视角就是「提出无数遍也没修复」：每一遍都只落在源码里，没有一次 |  |
| BUG-387 | fixed | 用户 2026-10-23 报（对订阅浏览/TG 消息流的三点复报）： |  |
| BUG-387 | fixed | - 首轮修复由并发写者落于工作树（注释署「2026-10-23 复报」），本轮在其上 |  |
| BUG-392 | fixed | - 报告: 用户 2026-10-23 04:25 原话「为什么下载/downloads还是返回bug322ui.bin一个数据? 和之前确定的完全不一样,不论插件下载,原生下载,BT下载,最终体现的都是统一的一个API接口,状态另一个接口,这是之前确定的共识吧. 为什么没修复」。 |  |
| BUG-403 | fixed | 用户 2026-10-26 复报「下面这些BUG我感觉全部丢失了」，本条在名单内。 |  |
| BUG-403 | fixed | 故状态保持 `fixed`（不退回 open，避免用「用户复报」当证据把已修的条目反复打开）： |  |
| BUG-406 | fixed | 用户 2026-10-26 复报「下面这些BUG我感觉全部丢失了」，本条在名单内。 |  |
| BUG-406 | fixed | 故状态保持 `fixed`（不退回 open，避免用「用户复报」当证据把已修的条目反复打开）： |  |
| BUG-411 | fixed | 用户 2026-10-26 复报「下面这些BUG我感觉全部丢失了」，本条在名单内。 |  |
| BUG-411 | fixed | 故状态保持 `fixed`（不退回 open，避免用「用户复报」当证据把已修的条目反复打开）： |  |
| BUG-412 | fixed | 用户 2026-10-26 再次复报（原话）：「视频内容编辑后图片和介绍位置完全相反.无限次提出了! |  |
| BUG-412 | fixed | 用户 2026-10-26 复报「下面这些BUG我感觉全部丢失了」，本条在名单内。 |  |
| BUG-422 | fixed | 用户 2026-10-23 投诉：「文件管理的问题没有修复，BUG 丢失了，大量这种丢失，且没有跟踪」。 |  |
| BUG-426 | fixed | 用户 2026-10-24 复报「剧集详情所有问题都没修复」，点名「编辑顺序」：剧集详情头部有**两颗 |  |
| BUG-431 | fixed | 用户 2026-10-26 截图复报（原话）： |  |

## 3. 假 fixed（验收证据引用不存在的仓内路径）

- 检出 **103** 处。模块从 `orig-tg` 迁入 `orig-media` 后档内引用没跟着改，
  「跨机器可核」于是形同虚设：换台机器连被验收的文件都找不到。

| 档 | 失效路径 |
| --- | --- |
| BUG-016 | `download-engine/crates/orig-tg/src/config.rs` |
| BUG-018 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-019 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-020 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-022 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-023 | `download-engine/crates/orig-tg/src/state.rs` |
| BUG-024 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-026 | `download-engine/crates/orig-tg/src/state.rs` |
| BUG-027 | `download-engine/crates/orig-tg/src/state.rs` |
| BUG-027 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-028 | `download-engine/crates/orig-tg/src/lru.rs` |
| BUG-029 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-031 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-035 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-037 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-039 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-041 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-044 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-045 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-052 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-054 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-054 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-056 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-071 | `download-engine/crates/orig-tg/src/config.rs` |
| BUG-078 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-078 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-080 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-096 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-103 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-104 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-105 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-109 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-112 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-113 | `verify_shots/bug113-sources-quality.png` |
| BUG-124 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-126 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-129 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-132 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-132 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-133 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-133 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-154 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-156 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-174 | `download-engine/crates/orig-protocol-bittorrent/src/lib.rs` |
| BUG-174 | `download-engine/verify/bt_seed_policy.py` |
| BUG-200 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-205 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-232 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-255 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-275 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-280 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-307 | `tauri-shell/verify/verify_bug307_sidebar_split.cjs` |
| BUG-325 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-338 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-341 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-345 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-354 | `verify_shots/bug354-fixed.png` |
| BUG-355 | `verify_shots/bug355-scope.png` |
| BUG-368 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-378 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-394 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-399 | `verify_shots/bug399-before.png` |
| BUG-407 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-408 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-411 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-418 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-419 | `download-engine/crates/orig-tg/src/cache.rs` |
| BUG-421 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-436 | `download-engine/crates/orig-tg/src/store.rs` |
| BUG-438 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-441 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-449 | `download-engine/crates/orig-tg/src/ffmpeg_caps.rs` |
| BUG-457 | `tauri-shell/src/shell/StatusBarMonitor.tsx` |
| BUG-475 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-490 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-528 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-537 | `download-engine/crates/orig-tg/src/media.rs` |
| BUG-565 | `verify_shots/BUG-565-566-failed-tree.png` |
| BUG-566 | `verify_shots/BUG-565-566-failed-tree.png` |
| BUG-570 | `verify_shots/rows_unified_570.png` |

## 4. 交付链（「修了又报没修」的机制性根因）

- 最新源码：`tauri-shell/src/nav/index.ts` @ 2026-11-09 17:21
- `用户 dev/bin 加载的 ../../download-engine/target/release/orig-daemon` @ MISSING — **过期：源码改动未进二进制**
- `用户 dev/bin 加载的 ../../download-engine/target/release/orig-tg` @ MISSING — **过期：源码改动未进二进制**

- 判定：**STALE**。Tauri `externalBin` 指向上述 release 二进制；
  源码修完若不同步，用户在 dev/bin 里看到的永远是修复前的行为 ⇒ 复报 ⇒ 再开新档 ⇒ 再标 fixed，循环不止。
- 同步由 `scripts/sync-sidecars.sh` 负责；常驻服务 start/stop/restart 归用户，本脚本只读、不重建、不重启。

## 5. 复报 / 新登记准入（五原则 + 自审 + 遗漏原因 + 评估）

每条新档或复报必须先备齐六段，缺一不得建号、不得开修：

| 段 | 必答 |
| --- | --- |
| `## 现象` | 用户原话 + 真实运行栈截图/响应体 |
| `## 根因` | 定位到真源，不用「环境问题」对抗用户事实 |
| `## 遗漏原因` | 上一轮为什么没修掉：验收证据失效 / 二进制未同步 / 同题开新档 / 断言恒绿 |
| `## 五原则自审` | 1 唯一真源 / 2 唯一状态点 / 3 无恒绿断言 / 4 真实运行栈验收 / 5 证据跨机器可核 |
| `## 评估` | 改动面、回归风险、是否属核心设计变更（核心变更必须少量且有计划） |
| `## 验收证据` | 真实状态码/响应体/日志，跨机器可核的入库路径或提交 hash，断言验牙记录 |

## 6. 达标读数

- **Open = 246（未达标）**。目标 0；每批按域全清（含修复中新增），清空后才报一次小修复完成。
- 本表由 `gate` 模式校验；任何硬项违反即阻断交付。
