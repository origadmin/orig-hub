# 缺陷追踪（索引）

> **★ 维护边界（2026-11-05 用户裁定）：存量继续维护，新增全走 git-bug。**
> 本索引与已创建的 840 份 `BUG-*.md` **继续维护**（状态／对策／验收证据／复报记录／
> 索引行照旧同步）——git-bug 侧大量存量实体内容全空、管理与数据不到位，
> 这里是这些缺陷目前唯一完整的可核内容源。**新缺陷一律只在 git-bug 建自包含实体**：
> 不新建 md 档、不追加本表索引行；`BUG-NNN` 只作 git-bug 标题前缀／提交引用。
> 旧档随缺陷关闭逐渐退出。登记规格见 `docs/rules/bug-registry.md`。

速览：每缺陷一个 `BUG-<编号>.md`，编号自 1 起自增；状态机
`open → in_progress → fixed / wontfix → closed`；`fixed` 必须带 `## 验收证据`
（含至少一条跨机器可核验的引用）；`fix` 类提交必须引用 `BUG-<编号>`。

## 进行中 / 待办

| 编号 | 标题 | 状态 | 模块 |
|---|---|---|---|
| BUG-051 | BUG-051 三模块边界失守：展示/缓存/媒体库互相侵入（设计已定稿，P0–P4 实施） | closed | engine+shell |
| BUG-060 | 图片（分集）没有归属建模，剧集图册只能在一条平铺行里浏览 | fixed | engine+shell |
| BUG-085 | TG 全量缓存任务端点被轮询时读 SQLite，且每次多算一条无用 count | fixed | engine |
| BUG-095 | TG 开关无状态建模（不可用/关闭/开启/连接异常）+ 代理恢复后无重试或重启插件机制 | closed | engine+shell |
| BUG-098 | TG 入库流水线 → 媒体库端到端流程：媒体库无资产生命周期状态，来源不可跳转、清理不可分层 | closed | engine+shell |
| BUG-099 | TG 消息流内容 `#标签` 不高亮、不支持频道内筛选 | fixed | engine+shell |
| BUG-101 | 监控列表折叠控件不可辨识且与标题耦合 + 「立即同步」按钮语义冗余 | fixed | engine+shell |
| BUG-102 | 增量同步有三个并发触发源而 `sync_once` 全程无单飞（RPC 预算叠加） | closed | engine+shell |
| BUG-113 | 单集多视频**缺「质量」与「主版本」语义** —— 多源结构其实**已经存在**（`media_episode_source`，BUG-039），attach / switch-primary / detach 三个 API 与前端同名函数都在。真正的缺口四条：无质量字段（只有 `size/width/height`，无码率、无 `quality`）；主源仍是**隐式**的 `media_episode.item_id`（无 `is_primary` 列）；备用源按 `created_at ASC` 排序 → **先来的是主**，与质量无关；UI 只有一个「N 源」按钮**盲目把 `sources[0]` 提为主**（`SeriesDetail.tsx:692-709`），用户看不到质量差异也无从选择。**更正**：评审文档 `media-tg-review-2026-09-22.md` 第 20/67-69/204-209 行断言「单集多视频在数据模型上不可能」**是错的** —— 只看了 `episode.item_id` 是 1:1，忽略了已存在的 `media_episode_source`。改造须守住：BUG-044 触发器（备用源只收 video）、`item_id` 全表 UNIQUE、建表批只许新旧库共有列（BUG-032） | fixed | engine+shell |
| BUG-114 | 在线流零背压 —— `media_file()` 直透下载流，未缓存内容播放卡顿 | fixed | engine |
| BUG-116 | 入库与落盘行为不一致 —— 4 条图片入库后没有本地字节 | fixed | engine |
| BUG-117 | 图片的「大图」实际是 Telegram 缩略图，且内容域越界调用传输域 | fixed | engine |
| BUG-118 | 封面与内容同级 —— `poster` 与 `file_path` 并列，生命周期无法定义 | transferred | engine |
| BUG-119 | 图片没有归属层级 —— 只能挂在剧集上，无法表达「某一集下某个视频的图片」 | fixed | engine |
| BUG-120 | 「编辑」与「改名」割裂 —— 实现视角的拆分，改标题要找两个地方 | fixed | shell |
| BUG-122 | 没有转码 / remux，也没有可播性探测 —— 部分容器下完也播不了（实测 27.6%） | fixed | engine |
| BUG-125 | 媒体库面板的「占用」是元数据之和，不是磁盘占用 | fixed | engine+shell |
| BUG-130 | **合集（一个视频含多集）缺时间偏移，且与「单集多源」无法共存** —— 用户 2026-09-22 指出 D1（同集多源归并）隐含了「1 个条目 = 1 集」的假设，对合集不成立。**先说清现状，避免误判成「完全不支持」**：合集链路**是通的** —— `parse_episode_range`（`media.rs:2951`）能解析 `EP01-02`/`第3~4集`/`10-20集合集`，`ranged_items`（`routes.rs:2158`，读 **TG 消息 caption**）已接在自动成剧上，`media_episode.episode_no_end` 存储，占用快照按 `COALESCE(episode_no_end, episode_no)` 展开（注释写明「合集不会被打成单集」），UI 也渲染 `S1E1-2`。**但从未被真实数据走过**：库里 43 个分集**带区间 = 0**，标题含区间的两条（item 355/356）**根本不在任何剧集里** ⇒ 整条链路「通了但空转」，只在单测里走过。**两处真缺口**：① **播放无时间偏移**（全仓零命中 `start_sec`/offset）—— 点合集就是**从头播整个文件**，进度条时间轴是整个文件，想看第 4 集只能手动拖；② **合集与「单独的第 4 集文件」无法共存为多源** —— 合集占着 3、4 槽位，单独的 EP4 会被推到**第 5 集**，而按用户拍板它本该是「第 4 集的另一个源」；更麻烦的是**模型里没有「第 4 集」这一行可挂**（合集是一行 `E3-4`），要支持得展开成 N 行或引入「段」层，且需放宽 `media_episode_source.item_id` 全表 UNIQUE（BUG-039 不变量）。**关键未知：时间区间从哪来** —— 章节元数据最自然但本仓无探测能力（BUG-122 实测无 ffmpeg），手动标注一定能做但要逐条标，按时长等分不可靠；**在拿到时间区间前两条缺口都无法真修**，只能把语义做诚实。取证纪律：我用 `grep` 接 `head` 得出「无生产调用点」是**错的**（`head` 截断 10 行截掉了 `routes.rs:2169`）——**存在性判断不能用 `head`** | closed | engine+shell |
| BUG-133 | 媒体库「占用空间」展示登记值——清缓存后数字不变，答不出磁盘真值 | fixed | engine+shell |
| BUG-139 | 「打开已下载」= 系统默认播放器、「预览」= 内置播放器——同一「打开」动词两种行为 | fixed | shell |
| BUG-141 | i18n 硬编码中文文案 253 行分布 25 文件——en-US 界面混中文（BUG-128 同病新实例） | fixed | shell |
| BUG-142 | i18n 孤儿 key 42 个——历史收敛的文案残骸误导维护 | fixed | shell |
| BUG-158 | 所有 git 钩子在本仓**恒不生效** —— 外层 `core.hooksPath=NUL` 把钩子目录指向不存在的路径，且 `install-hooks.sh` 与 BUG-157 同因装错仓 | fixed | build |
| BUG-172 | 媒体库被错误部署在 TG 进程内——一个来源插件的生死决定了一等公民功能的可用性 | closed | engine |
| BUG-173 | 共享 `store.db` 拆分的前置阻塞——5 处跨域耦合不先改造，拆库即制造数据损伤 | closed | engine |
| BUG-174 | 无 BitTorrent 支持——协议抽象层已预留（`SourceKind::Bittorrent` / `DHT` / `PINNING` 全部未实现），但入口与任务模型未就绪… | closed | engine |
| BUG-176 | 媒体库整页依赖 TG 服务进程 —— TG 不可达时库「整页失明」，且界面无法区分「没有内容」与「取不到内容」 | fixed | shell |
| BUG-187 | BUG-187 本地 pre-commit 只跑污染门禁：安装路径写死旧内容，缺陷登记门禁在本地静默不执行 | fixed | build |
| BUG-190 | `media_item.kind` 可被三条生产路径改写，而挂载表不变量只在 INSERT 侧守护 | fixed | engine |
| BUG-192 | BUG-192 Telegram 置顶（pinned）频道在应用频道列表里既排不到前面、也认不出来 | fixed | engine+shell |
| BUG-194 | BUG-194 会话缓存里 156 条 title 为空串：列表渲染成认不出的空白行 | fixed | engine+shell |
| BUG-218 | 4x 倍速控件层可见期（前约 3 秒）上屏节拍劣化 —— BUG-217 残余 | fixed | shell |
| BUG-219 | 播放读量爆炸 + 卡顿：no-store 误改把 6× 预读冗余放大到服务端（orig-tg /raw） | fixed | engine |
| BUG-220 | 入库流水线只显示频道不显示内容，无法知道入库的是什么 | fixed | shell |
| BUG-222 | 回收临时文件页签选择模型混乱：分档按钮静默丢弃「按频道选定」，且单频道时频道选择整块消失 | fixed | shell |
| BUG-228 | 外部实例占用端口 + link 断 ⇒ tg_reselect_port 每次重启把端口迁走，形成端口漂移风暴、前端跟着配置来回跳 | fixed | engine |
| BUG-234 | 下载目录修改完全无效——设置只写 localStorage，引擎无运行时更新链路 | fixed | engine+shell |
| BUG-235 | 库根目录与下载路径/子目录分类体系脱节——两个互不相干的真实目录树 | closed | engine+shell |
| BUG-236 | 语言设置仅中英两个语种，i18n 无语种扩展设计 | fixed | shell |
| BUG-237 | ffmpeg 设置未实现——引擎有解析链、壳层零呈现，参考项目未分析 | fixed | engine+shell |
| BUG-238 | 插件化管理框架缺失——TG 开关是孤例，ffmpeg/外置播放器/未来功能无统一模型 | fixed | engine+shell |
| BUG-240 | 媒体库「大量重复数据」实为不可辨识条目 —— 86/320 条空标题 + 80/320 条无字节，卡片外形一致；**不是**重复行、**不是**重复渲染 | fixed | engine+shell |
| BUG-241 | TG 面板进入频道即请求爆炸 —— by-ref 逐条 N+1 + 每瓦片一缩略图 + GET 带 `Content-Type` 触发 CORS 预检翻倍；实测 4s 内 90 请求、峰值 78 req/s | transferred | shell |
| BUG-248 | 入库顺序倒置——「先入信息、再入字节」未兑现：入队只写任务行，媒体库条目要等 worker 轮到才登记 | fixed | engine |
| BUG-249 | 入库流水线缺少批量合规操作——大量失败无法批量重试，不合规/残留文件无法批量清理 | fixed | engine+shell |
| BUG-250 | 媒体库主页在「无字节/无图」时仍发起 raw 请求（video 必 404），且主页不体现内容存在性 | fixed | engine+shell |
| BUG-259 | 标签编辑入口分散在 5 处、其中 2 处对同一件事等价；标签在数据库/接口/渲染三层都没有任何数量与长度上限，全量渲染无虚拟化，规模上千后单次刷新退化到秒级 | transferred | engine+shell |
| BUG-262 | 剧集内页没有「整季开播」入口 —— 左栏零播放入口、封面不可点、唯一入口是右栏逐集 ▶；而新增左栏入口与右栏 ▶ 会构成「同一命令的两个主按钮」 | fixed | shell |
| BUG-264 | 标题携带频道装饰与下载器内部名 —— 8 类污染命中 373 条目中的 156 条（41.8%），而三处编辑入口只做 trim、无任何自动清理 | fixed | engine+shell |
| BUG-266 | 播放器没有「显示 / 隐藏控件」的常驻入口 —— 控件自动隐藏后整层被移出 DOM，只能靠「在画面上移动指针」叫回 | fixed | shell |
| BUG-267 | 「视频入口出现图片」—— 图片可成为剧集分集（第 4 轮裁定）与 BUG-044 原始裁定冲突，且落地文档至今相反 | closed | engine+shell |
| BUG-268 | 续播（播放进度记忆）—— 全仓无进度存储，属**新能力立项**（非缺陷），用户已点头 | closed | engine+shell |
| BUG-269 | 按钮外观割裂 —— 同一语义在不同页面得到「有背景 / 有边框」与「无背景 / 无边框」两种形态 | fixed | shell |
| BUG-270 | 本集图组**无条件堆叠** —— 用户原裁定是「超出显示才用跑马灯」，实现把前提条件整个漏掉；且堆叠态**没有跑马**（只有逐次点击翻页） | fixed | shell |
| BUG-272 | 剧集「年份」全库 46/46 为空 —— 字段**没有来源、没有默认、也没有定义语义**（发行年还是收录年？），新增与编辑两端都初始化为空 | closed | engine+shell |
| BUG-273 | 播放卡顿（再报）：段级「读写入」串行只存在于**转码代理的增长 `.part`**… | transferred | engine |
| BUG-274 | 每次新的缓存写入时卡顿一下 —— 缓存记账与播放读**共用一条 SQLite 连接**，且库处于 rollback journal 模式（每次提交都独占 + fsync） | fixed | engine |
| BUG-276 | 单条目墙钟是**进程内 per-attempt 计时**，orig-tg 重启即清零 ⇒ 慢条目永不判失败、队首被无限占住（实测同一任务占队首 21 小时） | fixed | engine |
| BUG-278 | `media_item_stream` 把 `proxy_dir` 当成 `tg_data_dir` 传给 ffmpeg 解析链 —— 文档承诺的「`<TG数据目录>/bin/`」落点实为 `proxies/bin/`（死路） | fixed | engine |
| BUG-279 | 媒体库「未缓存」条目与入库队列任务**无关系联动** —— 看不到它到底在不在队列、是不是失败、还是压根没状态 | fixed | engine+shell |
| BUG-282 | 后端未启动时前端持续发失败请求 + 资源占用爆炸（无失败退避、无熔断、无请求取消） | fixed | shell |
| BUG-283 | 存量剧集标题退化成占位名 `TG <chat_id> · <日期>` 且无「按 source_key 重算」通道 —— 同频道多个剧集不可分辨，破坏剧集管理与文件管理 | closed | engine |
| BUG-284 | 剧集合并把「同一集的内容」续编成新集号，而非按槽位归并为多源 —— 两条第 1 集合并后变成第 1、2 集，「一集多源」在合并场景永远不可达 | fixed | engine+shell |
| BUG-287 | 网页模式（非 Tauri 运行时）下「选择目录」能力缺失 —— BUG-072 只消除了报错（改禁用），未解决可用性；「两模式都要支持」目标下需网页可用的目录选择方案 | fixed | shell |
| BUG-288 | `/stream` 兼容流「单飞表条目泄漏」—— 一次异常终止的转码会把该变体**永久**钉死在 503（重启 orig-tg 才解） | fixed | engine |
| BUG-289 | 倍速播放「上屏节拍抖动」与倍速**非单调** —— 3x/4x 稳态即一顿一顿，已排除供数与解码，机制指向「呈现节奏 vs 刷新率」（**未定论**） | fixed | shell |
| BUG-290 | FRC 变体转码**并发无上限** —— 用户在转码窗口内多点几个倍速即在后台堆起 N 路 ffmpeg，期间 CPU 打满拖慢一切播放 | fixed | engine |
| BUG-292 | 同一相册被建成**两个剧集**（正常标题 + 占位名标题各一个），同一个 `media_item` 被两条 `media_episode` 同时认领 —— 媒体库同一片子出现两次、文件挂双份 | fixed | engine |
| BUG-294 | 入库任务**没有逐条状态** —— `done` 是计数器而非事实、`interrupted` 不记「哪几条已完成」、重试把 `done` 归零 ⇒ 任务内的「后续 N 个」是未知黑盒，无法管控、无法补档 | fixed | engine+shell |
| BUG-295 | 「下载中」任务**找不到** —— `interrupted` 不在「活跃」概念里因而不置顶，116 行扁平列表无分区；且重启会把「下载中」**静默变成「已中断」**（实测复现） | fixed | engine+shell |
| BUG-296 | 条目已登记但**未编入剧集**（`media_item` 有行、`media_episode` 无槽位）⇒ 媒体库剧集视图查不到、任务不告知、无补档入口 —— 「命名 10 个、入了 2 个、说完成了」的真正机制 | fixed | engine+shell |
| BUG-297 | 条目（`media_item`）**不承载自己的定位** —— 入库按组、组 id 在手… | fixed | engine |
| BUG-298 | 前端信息架构失配——一级导航三项（全/TG/设置）与「文件 = 媒体库」的旧心智不符，下载与文件共用一张任务表、无树状分组（模块重整 M0） | fixed | shell |
| BUG-299 | 文件域只认媒体库——HTTP 下载完成、导入完成与 TG 缓存完成三类成品不自动进入文件域，且成品浏览器不含非媒体文件与无字节「在线」条目（模块重整 M2） | fixed | engine+shell |
| BUG-300 | 下载页不是全局任务监控——daemon `/api/activity` 五铁律俱备而前端零消费，来源遍历写死引擎+TG，无控制代理，TG 运行行渲染假暂停按钮（模块重整 M3） | fixed | engine+shell |
| BUG-301 | TG 面板三级钻取过深且账号控件混在工作区——「文件夹→频道→消息」栈式导航易迷路，多文件夹时文件夹行挤成两行，账号 CRUD 与频道监控点击区相邻易误触（模块重整 M4） | fixed | shell |
| BUG-302 | ffmpeg 不可诊断不可设置——路径/版本/能力无观测面，硬解选择无持久化，缺失时调起转码直出 5xx 而非可行动文案，无受管安装（模块重整 M5） | closed | engine+shell |
| BUG-303 | 无局域网只读共享——库内容无法在局域网内安全只读浏览，daemon 无可选独立绑定面，无令牌鉴权与限速证明（模块重整 M6） | closed | engine+shell |
| BUG-307 | 撤回「视频/剧集」合并，恢复两者为独立入口；修复标签筛选样式 | fixed | shell |
| BUG-308 | 入库去重窗口只覆盖活跃任务——任务结束后同一 TG 消息可重复入队（重复下载字节 + 重复入库索引） | fixed | engine |
| BUG-312 | 下载页「清空历史」将误删 TG 入库记录（前瞻风险：M3 来源合并后逐条 DELETE 不区分来源） | fixed | shell |
| BUG-316 | 所有页面访问卡顿——前端侧卡顿，根因未定（请求设计/渲染逻辑/dev 未打包三嫌疑并列） | fixed | shell |
| BUG-317 | 页面设计无统一标准——下载页为标准样式（顶部标题/主按钮/次级信息/三级筛选），大部分页面违反，需重新制定与全站收敛 | fixed | shell |
| BUG-331 | 验收跑范围外 bug——「只验收当前 BUG」无对照表、无工具裁剪，范围外回归混入本回合结论 | fixed | docs |
| BUG-332 | 路径显示用正斜杠——Windows 下应显示 `\`，存储妥协（BUG-234 写正斜杠）原样漏给用户 | fixed | shell |
| BUG-333 | 下载设置三概念主次不明——受管目录/库根目录/默认下载目录平铺并列，用户分不清该改哪个 | fixed | shell |
| BUG-334 | 文件管理内容混乱——内部库条目流出到成品列表、非受管/无字节条目被显示 | fixed | shell |
| BUG-335 | 设置保存模式不清楚——同一页两套提交语义（即时 vs 显式保存）并存且无标识，底部保存键管什么不可见 | fixed | shell |
| BUG-336 | 调试日志路径分隔符混用——同一条路径里 `/` 与 `\` 并存（ORIG_TG_DATA 原样入 PathBuf，join 后混用，原样下发原样展示） | fixed | engine+shell |
| BUG-337 | 设置「通用」区块命名两套文案、默认优先级倒挂——点进去是「常规设置」，且「通用」高居「下载」之上 | fixed | shell |
| BUG-339 | 时序用例 `wall_clock_accumulates_across_restarts_instead_of_resetting` 全量并行必然假红（测试基础设施） | fixed | engine |
| BUG-363 | TG 面板 101 个文字节点 < 12px（70 个 10px、25 个 9px、6 个 11px），低于项目自订可读性阈值 | fixed | shell |
| BUG-367 | 文件列表同一列里五种命名方式并排，且 `未命名视频 #1574` 在四行上重复 | fixed | shell |
| BUG-368 | 下载条目「图片无法选择」—— 两个选择面对图片的准入判据不同，缺一个可复现定位点 | fixed | shell |
| BUG-370 | 过程缺陷 —— 8 份缺陷档 + 13 个验证脚本长期只在工作区，版本控制里查不到；BUG-364 标 fixed 而验收章节为空 | closed | docs |
| BUG-373 | TG 重启风暴：daemon TG supervisor（BUG-178）每 15s 探 orig-tg session，3 连败即杀重启（BUG-351 抖动期 5 分钟冷却）——实测 `%TEMP%/orighub-dev-daemon.log` 555 次重启 / 643 次探针失败（BUG-351 修时实测 477 次，现更严重且 02:00–03:00 仍在继续）。每次重启=会话重建+在传队列全变「应用重启：传输被中断」+down 窗口内 `/api/activity` cache 源 available=false ⇒ 下载域 ingest 行整片消失（同时是 BUG-372①「不滚」的触发条件）⇒ 用户侧「TG 完全无效」「进度完全不动」「卡顿」。数据安全原理：任务账与文件在 daemon 存储+D:\OrigDown，orig-tg 只是传输通道 ⇒「系统坏了但数据还在」。触发器未定位（两候选）：① 本机企业代理（HrAppStorePac 设 http_proxy=127.0.0.1:6762）对环回间歇抽风（20 连探 10 次 000 vs 直连 15/15）——但 daemon 探针走 no_proxy 直连，解释不了 daemon 侧 3 连败，它打穿的是尊重 env 代理的消费者；② orig-tg 运行时 stall（down 窗口进程活着但 19787 拒连、无 recovered 行）——候选：dialogs 合并 519 对话+67 频道逐个重试的 CPU 占用、store 同步段。未修，待用户点名后抓 down 窗口进程态定案 | closed | engine |
| BUG-382 | 频道回溯「取消」找不到、回溯点不可见——用户无法确认上次回溯到哪 | fixed | shell |
| BUG-383 | 频道消息流「图/文上下堆叠」占空间，应改左右布局 | fixed | shell |
| BUG-384 | 错误提示不带数据——不可说明、不可调试、不可跟踪（第 5 次） | fixed | shell |
| BUG-386 | cat-all 行集口径分裂——下载成品行不参与搜索过滤、按日期混排挤占媒体行 | fixed | shell |
| BUG-389 | 服务全灭时界面只说「Telegram 正在启动」——不可达被渲染成启动中 | fixed | shell |
| BUG-403 | 文件管理点击内容应显示详情与可操作功能，而非选中 | fixed | shell |
| BUG-404 | 剧集子标题缺乏层次，应体现层级而非直接堆叠 | fixed | shell |
| BUG-405 | 标签过滤分两组件布局无整体感，功能按钮位置突兀需重设计 | fixed | shell |
| BUG-406 | 剧集合并底部选中数量「2」语义不明、显示突兀 | fixed | shell |
| BUG-409 | 内容详情标题缺层级——缺「剧集→内容」面包屑层次感 | fixed | shell |
| BUG-410 | 内容详情主卡片功能错位——导出浏览应为当前视频剧集而非总浏览 | fixed | shell |
| BUG-412 | 视频编辑与显示排版冲突——切换后布局不一致、图文相反 | fixed | shell |
| BUG-413 | 主卡片播放按钮加时间后排版错乱，需重评估设计 | fixed | shell |
| BUG-414 | 主卡片「删除剧集」与次卡片「从剧集删除」逻辑混乱 | fixed | shell |
| BUG-415 | 缺少错误单集多源的拆分功能（含多源视频浏览） | fixed | shell |
| BUG-416 | 缺少合并播放入口——多集连播不断档（去切换重载） | fixed | shell |
| BUG-417 | 缺少视频跳帧功能——每段前/后跳固定秒数 | fixed | shell |
| BUG-418 | 缓存任务重跑不幂等——重跑后多出重复条目与分集（单测红灯） | fixed | engine |
| BUG-419 | 「终态任务取消置顶 422」并非缺陷——单测期望与 BUG-396 裁定冲突，改的是期望与错误文案 | fixed | engine |
| BUG-439 | 筛选节两套输入框形态打架——检索框常驻占位，新建却在「+」里 | fixed | shell |
| BUG-442 | 清/删条目不回收平铺布局存量字节——清缓存后文件残留磁盘 | fixed | engine |
| BUG-443 | serve_local_file 的 ETag/Last-Modified 全由 mtime 派生——LRU 触摸即失效、跨盘迁移击穿缓存 | fixed | engine |
| BUG-444 | 「播放全部」起点取可播子集但播放序列是全量集序列——自动连播遍历非可播集 | fixed | shell |
| BUG-453 | dev 与 release 互相干扰、无统一控制脚本，dev 进程每次构建都被杀（dev-stack 副本隔离 + 统一 hub.py） | fixed | shell |
| BUG-454 | TG 频道行 ICON 未取真实头像，fallback 成标题首字母（types.ts 无 photo 字段） | fixed | shell |
| BUG-455 | 下载域「全部下载」页文案丢失：DownloadPanel 引用的 download.panel.*/list.* key 在 zh-CN/en-US 均缺失（已补 key，待 GUI 复验） | fixed | shell |
| BUG-456 | 文件管理侧栏分类子项无状态数字：counts 无 per-category 计数源 | fixed | shell |
| BUG-457 | 频道回溯无进度、未按天分配、读取进度不可见（状态栏监控下拉按天显示 doneDays/totalDays + reading 态） | fixed | engine+shell |
| BUG-458 | 文件管理主操作「导入目录」语义错——应为「目录管理」（受管根集合登记/移除/设主目录/手动对账），目录下媒体直接进文件管理（现状只登记勾选的文件，目录不被记住） | fixed | shell |
| BUG-459 | 播放界面右侧恒为 300px 分集列表、介绍被压在底部 96px 窄条——播放态应可切到「介绍」（初版误写为剧集详情左栏，已更正） | fixed | shell |
| BUG-466 | 下载主列表误用 /api/downloads/native（引擎单源，系统一改造时自造的分裂端点）而非统一 /api/downloads；已删端点并合并引擎字段 | fixed | engine+shell |
| BUG-460 | 季号 / 集号 / 多集编辑不人性化——三个裸数字框 + 逐集单点保存，无序列视角与批量应用 | fixed | shell |
| BUG-461 | 常驻占位说明应改为带圈功能按钮——点击后短时高亮，不常驻（优先级低） | fixed | shell |
| BUG-462 | 本集介绍输入框只有 2 行（应 ≥3 行），本集标题保持 2 行 | fixed | shell |
| BUG-463 | 详情态工具条整行只放一个「← 返回」，与上下文栏面包屑重复且白占一行 | fixed | shell |
| BUG-464 | 本集图组瓦片尺寸硬编码（88×120 / 编辑态 80×112），宽容器右侧留大片空白 | fixed | shell |
| BUG-465 | 文件管理按钮入口混乱——库级与剧集级动作同屏混排、同义入口重复（标签/导出各 2 个）、播放类落位缺失 | fixed | shell |
| BUG-467 | 文件管理与正式内容之间有一条空白条（剧集墙态 header 零控件仍渲染）；过滤标签在无内容可筛时仍占位 | fixed | shell |
| BUG-468 | 文件位置变更是否需要与库关联——下载 / 管理路径 / 库存储 / 位置移动整链路评估 | closed | engine+shell |
| BUG-469 | 缺「剧集文件整理」——以剧集为单位把内容（文字）/ 视频（多集）/ 图片按需求归位；已按选项 A 落地剧集级整理：`/api/media/organize/series/preview|apply`（三资产组各自子模板、可整组关、metadata.json 派生导出）+ `SeriesOrganizeWizard` + 剧集详情入口 | fixed | engine+shell |
| BUG-470 | 单条 / 整组数据缺「加入筛选 + 缓存入库」合并快捷入口（核心逻辑不变：筛选名 = 标题 = 剧集名；仅壳层加入口，引擎零改动） | fixed | shell |
| BUG-471 | 目录管理缺第三个动词「迁移」——清盘场景下无法把旧根字节堆入主目录（只能丢库或永不清盘）；含「不写用户磁盘」红线的唯一例外条件 | closed | engine+shell |
| BUG-472 | 「一条命令起 dev 栈」后前端仍连默认 19786/19787——vite 未下发 VITE_DAEMON_PORT/VITE_TG_PORT，界面显示「媒体服务未运行」而服务正常 | fixed | build |
| BUG-473 | 「用系统播放器打开」在网页调试模式静默降级为复制路径——点了没有任何可见反馈（无 toast/无错误），无本地路径时也静默 return | fixed | shell |
| BUG-474 | TG 服务挂了却显示「未绑定」引导卡——daemon 不可达时 tgService 留 stale running=true，废掉 BUG-094「unreachable 才隐藏」规则，dead 服务被渲染成 unbound | fixed | engine+shell |
| BUG-479 | 导出流程重设计——「导出预览 + 完备性校验」对话框作用不明、范围不明（导出什么/导到哪/缺什么三问皆答不出）；完备性校验须改为流程内呈现（BUG-478 内容级移交） | closed | shell |
| BUG-480 | 剧集标签选择器重设计——弹出标签堆无组织逻辑（无分组/无搜索/已选态弱）；对齐 BUG-259/068/405 三条既有标签规则（BUG-478 内容级移交） | closed | shell |
| BUG-481 | dev_services 在 release 栈共存时静默漂移（29786）、free_port 静默杀用户壳后端、status 把 release daemon 误报成 dev 就绪（tg 全 null）——整条 dev 流程跑不通；改为排他+拒绝(exit 3)+启动后自证(exit 6)+状态归属(owner/exit 7) | fixed | build |
| BUG-482 | release 壳栈退化出双 daemon+双 tg（单壳跑出 19786/19787 双 daemon、tg 漂 19789），占死双规范端口；壳侧 spawn 监督逻辑待查 | closed | shell |
| BUG-483 | 挂载把历史 failed 缓存任务重放成全局 toast——库里 10 条历史 failed 恒在「最近一条已结束」候选，每次进 TG 插件都弹「下载过慢」旧失败；修复=失败告知加事件新鲜度判据（updatedAt vs 挂载时刻），新鲜失败照常提示（反向变异验证） | fixed | shell |
| BUG-484 | 「加入筛选并缓存」伪概念——筛选按标题匹配、标题已在消息上，「新建/已有筛选」模式让用户反复加入已存在的东西；修复=对话框砍成单标题输入（预填 caption），提交按标题精确匹配复用同名筛选（不重复建）、无同名才落新规则，入口改名「缓存入库」，无名入库的重复入口合并 | fixed | shell |
| BUG-485 | 筛选面板入库无终态——提交成功后选中集不清、已提交单元仍可勾/再提交，可无限重复（后端 alreadyIngested 幂等是唯一防线）；修复=会话内 submitted 终态：提交成功即移出选中与可选集、翻页/全选/新命中并入均不得勾回、行级「已提交」徽标 | fixed | shell |
| BUG-486 | 剧集详情动作区三轮回归：播放全部被做成封面覆盖圆钮（用户两次明示「放下面、挨着单集播放」）、剧集编辑成标题行 7x7 孤框（无文字无语境）、从剧集移除本集仍 w-full 独占一行；修复=播放全部落到选集器列表下方、编辑入口迁介绍块小字钮（series-desc-edit）、移除本集并入右栏工具带行（danger 文字钮 ml-auto） | fixed | shell |

## 已完成

| 编号 | 标题 | 状态 | 模块 |
|---|---|---|---|
| BUG-001 | 下载文件不自动嗅探 / 不按实际文件类型命名 | fixed | engine |
| BUG-002 | 无法查看每连接状态与分块进度 | fixed | engine+shell |
| BUG-003 | 速度统计失准（完成后仍显示 / 进行中不准） | fixed | engine+shell |
| BUG-004 | 无全局进度状态，状态栏仅计数无实时速度 | fixed | shell |
| BUG-005 | 「打开文件 / 打开目录」按钮无效且样式为纯文字 | closed | shell |
| BUG-006 | 侧边栏「全部文件」展开/收起交互行为不纯 | fixed | shell |
| BUG-007 | 内置分类标签不支持多语言设置 | fixed | shell |
| BUG-008 | 自动分类「新增分类行」布局错乱 | fixed | shell |
| BUG-009 | 自动分类编辑器内置分类名未翻译 | fixed | shell |
| BUG-010 | 前端 BUILTIN_CLASSIFY 与 daemon 规范分类键不一致 | fixed | shell |
| BUG-011 | 运行中反复弹出 Terminal 小窗 | fixed | engine+shell |
| BUG-012 | 无法拉取应用（TG 频道列表失败）且显示已登录但实际会话失效 | fixed | engine |
| BUG-013 | 分组（TG 频道列表）加载极慢、分组缺失、分页停在 50 条 | fixed | engine+shell |
| BUG-014 | 入库媒体看不到图片/视频，无法选择下载/浏览 | fixed | engine+shell |
| BUG-015 | TG 面板交互结构错误：订阅/监控混排、内容无历史分页、非聊天式时序 | fixed | engine+shell |
| BUG-016 | TG api_id/api_hash lost — credentials only lived in process memory and were destroyed by repeated process kills | fixed | engine |
| BUG-017 | Group view missing members — dialog_cache.folder covered only 37/510 channels | fixed | engine |
| BUG-018 | 媒体库长期空白——只显示「TG 已缓存」媒体且无任何管理能力 | fixed | engine+shell |
| BUG-019 | 内容归入多个剧集时，列表出现重复条目（JOIN 扇出） | fixed | engine |
| BUG-020 | 剧集卡片无封面；首集为视频时把视频地址当图片 src，卡片被压扁遮挡标题 | fixed | engine+shell |
| BUG-021 | CORS 未允许 PATCH/PUT —— 封面与元数据保存静默失败 | fixed | engine |
| BUG-022 | PATCH 请求体强制要求 id —— 前端局部更新全部 422 | fixed | engine |
| BUG-023 | TG 连接失败静默退化为 dummy —— 登录态/发码/client id 全体「消失」，且端口冲突直接 panic | fixed | engine+shell |
| BUG-024 | 缓存状态完全丢失 —— 下载任务只活在浏览器内存里，刷新即归零且无法续传 | fixed | engine+shell |
| BUG-025 | `/api/tg/code` 在未登录（含服务不可用）时回「已授权」—— 交验证码即伪造出登录态 | fixed | engine |
| BUG-026 | 缓存任务轮询导致页面卡顿 —— 每秒全量重渲染 + 高频读打 SQLite | fixed | engine+shell |
| BUG-027 | 缓存任务多请求并发 + 派生重取链 —— 1s 多次请求导致页面卡死 | fixed | engine+shell |
| BUG-028 | TG 在线播放视频严重卡顿（单连接串行拉流 + 每 Range 1.2s RPC） | fixed | engine |
| BUG-029 | BUG-029 缓存不入媒体库 + 缓存任务无可观测面 | fixed | engine+shell |
| BUG-030 | task 轮询过频致页面卡顿 | fixed | shell |
| BUG-031 | 已缓存播放仍卡顿 + 组消息缓存不成剧 | fixed | engine+shell |
| BUG-032 | 旧库 + 新代码 → 服务健康但媒体库「全空」 | fixed | engine |
| BUG-033 | 倍速播放触发投递请求风暴 —— 同一块数据被反复重取，页面卡死 | fixed | engine+shell |
| BUG-034 | 播放「非常卡」与倍速失效 —— 解码异常全程静默，播放器不告知也不降级 | fixed | shell |
| BUG-035 | 播放器沿用原生控件、播放时无分集列表；移植参照实现时暴露两处缺陷 | fixed | shell |
| BUG-036 | 剧集里图片被当成视频播——播放序列未按媒体类型分流 | fixed | shell |
| BUG-037 | 分批加入的内容裂成两个剧集，且没有合并能力 | fixed | engine+shell |
| BUG-038 | 监控频道内容在面板内永不更新 | fixed | shell |
| BUG-039 | 媒体库无冲突模型——同集多缓存来源与合集视频无法表达 | fixed | engine+shell |
| BUG-040 | 窄窗口媒体库整体出界裁剪——右侧按钮全消失且无滚动 | fixed | shell |
| BUG-041 | 介绍无法显式清空——PATCH null 语义缺失 | fixed | engine+shell |
| BUG-042 | 筛选空态伪装成「资料库是空的」——误导用户以为数据丢失 | fixed | shell |
| BUG-043 | cache worker 对「已落盘但从未入库」的条目静默跳过 | fixed | engine |
| BUG-044 | 图片混入剧集 —— 「图片不入剧集」规则级缺失 | fixed | engine+shell |
| BUG-045 | TG 内容标签未进入标签收集 | fixed | engine |
| BUG-046 | BUG-046 单视频气泡没有缓存按钮，图片反而有 | fixed | shell |
| BUG-047 | BUG-047 监控搜索框位置错误（应在标题栏标题与按钮之间） | fixed | shell |
| BUG-048 | BUG-048 混编相册（1 封面图 + 1 视频）不成剧 —— 「缓存不入库」 | fixed | engine |
| BUG-049 | BUG-049 图片不需要缓存 —— 最多加入媒体库（缓存/入库语义区分） | fixed | engine+shell |
| BUG-050 | BUG-050 规则失联：无需求模型导致功能互相破坏 | fixed | engine |
| BUG-052 | BUG-052 退役触发器未 DROP：升级库上图片分集被拒 → 剧集建成却 0 分集（静默数据丢失） | fixed | engine+shell |
| BUG-053 | BUG-053 解码提示是「只会置位的闩锁」：不论是否卡顿都常驻「解码吃力」 | fixed | shell |
| BUG-054 | BUG-054 条目没有「介绍位」→ 正文被塞进标题；且标题/介绍无编辑入口、缓存删除无确认无选择 | fixed | engine+shell |
| BUG-055 | BUG-055 Tauri 壳消费的 sidecar 副本从不随 `cargo build` 更新 → 用户启动的 app 跑旧引擎 | fixed | build |
| BUG-056 | 剧集合并丢弃合集范围，且槽位规则与批量追加不一致 | fixed | engine |
| BUG-057 | 媒体库条目卡片没有逐条删除入口，只能「先勾选再批量移除」 | fixed | shell |
| BUG-058 | 导航标签不保证单行 —— 计 0 未省略、长名未截断、计数无界 | fixed | shell |
| BUG-059 | 设置页「清除缓存文件」直达全量清理，无范围选择 | fixed | engine+shell |
| BUG-061 | 引擎产物在仓库里有四处副本，构建不刷新「壳自己的那份」也无陈旧检测 | fixed | build |
| BUG-062 | TG 提交验证码缺 `phone` 字段被 422 拒绝 | fixed | shell |
| BUG-063 | 代理自检误报「不可达」 | fixed | engine |
| BUG-064 | Vite dev server 未监听 0.0.0.0，Tauri webview 连不上（connection refused） | fixed | shell |
| BUG-065 | TG 页签可见性由「插件开关」驱动而非「绑定态」 | fixed | shell |
| BUG-066 | 媒体覆盖层不可 Esc 关闭，且状态色块与按钮样式不统一 | fixed | shell |
| BUG-067 | 缺陷登记与修复提交互不追溯且无门禁 —— 修复只活在 git 历史里 | fixed | docs |
| BUG-068 | 媒体库左栏标签：计数 0 仍渲染 + chip 不保证单行 + 显示的数 ≠ 筛出条数 | fixed | shell |
| BUG-069 | 「剧集里的视频」文案与视频不同源 —— 分集标题改不了、条目介绍在剧集里不显示 | fixed | engine+shell |
| BUG-070 | 播放页不是只读的（有标题编辑按钮）+ 右侧列表装饰性播放图标 + 进播放页重复拉同一部剧集 | fixed | shell |
| BUG-071 | 默认下载目录在 Windows 下解析出 `~`/依赖 `$HOME`，路径不可靠 | fixed | engine |
| BUG-072 | 网页调试模式下「浏览…」选择目录报错（Cannot read properties of undefined (reading 'invoke')） | fixed | shell |
| BUG-073 | 自动分类落盘键/展示名未解耦（手动添加只有名称+类型，无独立磁盘键） | wontfix | engine+shell |
| BUG-074 | 网页调试阶段 orig-tg 离线态未真正生效，且离线在 UI 上表现为红色错误环境 | fixed | engine+shell |
| BUG-075 | `/src/components/TgPanel.tsx?t=...` 直连 .tsx 请求——Vite 开发服务器行为（非缺陷） | wontfix | shell |
| BUG-076 | 剧集分集标题编辑另起一行，且编辑态会被截断导致存错内容 | fixed | shell |
| BUG-077 | 缓存是否应与下载功能结合（TG 缓存路径与普通下载路径的关系） | closed | engine+shell |
| BUG-078 | 缓存任务「重试」新建一条任务 +「删除」确认框出现在面板顶部而非当前任务下 | fixed | engine+shell |
| BUG-079 | 缓存字节面板按频道选择凌乱 +「预计释放」显示全量而非选中内容 | fixed | shell |
| BUG-080 | 缓存清理后媒体库条目仍在但无法播放（字节已删、条目未同步状态） | fixed | engine+shell |
| BUG-081 | 「清理入口在本面板的『缓存字节』页签」提示在本页签自己也显示 | fixed | shell |
| BUG-082 | 左侧 Navi 缺下载队列状态筛选（全部 / 下载中 / 已完成 被开关隐藏，且无替代入口） | fixed | shell |
| BUG-083 | 顶部下载工具栏仅在下载视图渲染，媒体库/TG 下整组消失（是否常显与占位） | fixed | shell |
| BUG-084 | 提交信息混入 CR（`\r`）→ 同内容提交哈希不同、全后代历史整体偏移 | fixed | build |
| BUG-086 | UI 验收通道自身不可执行 —— verify 脚本 require('playwright') 而依赖未声明，且无零依赖替代 | fixed | shell |
| BUG-087 | 连接态指示三处各写各的 —— 上下文栏读 store，底部状态栏/侧栏底部硬编码「已连接/运行中」+恒绿点 | fixed | shell |
| BUG-088 | 「传输中」面板把后端原始 HTTP 报文（404 Not Found）直接渲染进正文 | closed | shell |
| BUG-089 | 分类下钻时「全部文件」行不点亮，顶行失去「我在哪」指示 | fixed | shell |
| BUG-090 | 浏览器开发模式下连接态恒为 offline —— Tauri `invoke` 不可用时失败被静默吞掉，指示器与事实相反 | fixed | shell |
| BUG-091 | tg_start 只看子进程句柄不探端口，会 spawn 出第二个 orig-tg | fixed | engine |
| BUG-092 | /api/interfaces 单次约 1s 阻塞，新建下载弹窗开合卡顿 | fixed | engine |
| BUG-093 | 侧栏 Telegram 导航项消失——9877 上残留着验收脚本以离线模式拉起的 orig-tg | fixed | shell |
| BUG-094 | daemon 拉起 orig-tg 时用错数据目录且拿不到凭据，冷启动必然掉登录态 | fixed | engine |
| BUG-096 | AGENTS.md §5 的「双向删除联动」与代码实际分家（缓存清理规约 vs 实现） | fixed | docs |
| BUG-097 | TG 状态是一次性快照 —— 已登录且服务正常，Navi 却不显示、状态永远「启动中」 | fixed | shell |
| BUG-100 | 监控内容搜索框位于频道标题栏，位置暗示「频道内」而行为是「跨频道」 | fixed | shell |
| BUG-104 | 落盘文件名不含 chat/message 标识 → 两个 media_item 共享同一 file_path，清一条即打掉另一条的字节 | fixed | engine |
| BUG-105 | 「能不能播」判数据库字段不判磁盘 —— 字节被删后仍显示已缓存，且没有重新缓存入口 | fixed | engine |
| BUG-106 | orig-tg 的 sender runner 静默死亡后，所有实时 RPC 恒失败且健康态谎报 ok | fixed | engine |
| BUG-107 | `sync-sidecars.sh` 对缺失目标静默跳过并照旧报 OK（假绿） | fixed | build |
| BUG-108 | 批量操作（全部暂停 / 全部开始 / 清除已完成）失败被双重静默，点击无反应也无提示 | fixed | shell |
| BUG-109 | 清缓存无论成败都报 `removed`，删除失败被静默吞掉 | fixed | engine |
| BUG-110 | 链路已断的 RPC 失败被归类成 400 并裸漏传输层原文 | fixed | engine+shell |
| BUG-111 | 任务失败原因（持久化在 DB）在界面上原样直出传输层原文 | fixed | shell |
| BUG-112 | 剧集里的图片无法从剧集中移除（图册区没有移除入口） | fixed | shell |
| BUG-115 | 「加入媒体库」只入库、不落盘 —— 断网后打不开 | closed | engine+shell |
| BUG-121 | 按钮语义重叠 —— 同一按钮按内容类型变文案，被用户当成两个不同入口 | closed | shell |
| BUG-123 | 点击前没有类型信号 —— 点图片却进入视频播放器 | fixed | shell |
| BUG-124 | 另外三个删除入口同样制造孤儿备用源行 —— 条目被永久锁死（BUG-103 只覆盖合并入口） | fixed | engine |
| BUG-126 | 从剧集移除的分集会被「重新编回」—— 缺 tombstone 负向记录 | fixed | engine |
| BUG-127 | `aria-label` 用了从未落地的 i18n 键 —— 读屏念出 `tg.monitorCollapse` | fixed | shell |
| BUG-128 | 类型徽标文案硬编码中文 —— 英文界面会显示「视频」「图片」 | fixed | shell |
| BUG-129 | `addEpisode` 默认按槽位 upsert —— 静默覆盖该槽位已有条目 | fixed | engine |
| BUG-131 | 媒体库工具条搜索/排序仅 items 视图生效却恒渲染，series 视图产生假筛选态 | fixed | shell |
| BUG-132 | 条目「有无字节」判据分叉——MediaItem 无 has_bytes 恒走 file_path 判定，三态探测未接线 | fixed | engine+shell |
| BUG-134 | 连接态三处重复渲染 + 速度双实现（一处绕过 selectors）+ 灯尺寸不齐 | fixed | shell |
| BUG-135 | 删除媒体条目时文件删除与 clear_downloaded 失败被静默吞——接口假成功 | fixed | engine |
| BUG-136 | cache 接口 external 字段双形状双口径——stats 返数字、clear/preview 返对象 | fixed | engine |
| BUG-137 | TG 内置播放器三入口只传单条/单相册——TG 侧无上一条/下一条 | fixed | shell |
| BUG-138 | media:list 无读缓存——cacheKey 未覆盖条目列表，与既有列表缓存策略不一致 | fixed | shell |
| BUG-140 | TG 分组模式频道过滤搜索框与全局消息搜索并存，无作用域标注 | fixed | shell |
| BUG-143 | ImportDialog 默认目录硬编码 D:\test_videos——开发残留进了生产 UI | fixed | shell |
| BUG-144 | 设计外「视频库」独立导航入口（S4）——挤占 TG 导航并造成回归 | fixed | shell |
| BUG-145 | 媒体库不展示来源名 / 来源离线时无明路（PM 评估 S2/S3 落地） | fixed | shell |
| BUG-146 | 缺陷登记门禁 §13.3 规则冲突——未识别字段名静默失效 + 轻量档减免验收证据 | fixed | docs |
| BUG-147 | 来源可用性探活用了「进程存活」判据——TG 不可用仍给可用的重新缓存按钮 | fixed | shell |
| BUG-148 | 能力限制说明被做成常驻核心元素——搜索框作用域 chip 占据主视觉 | fixed | shell |
| BUG-149 | 入库流水线记录只增不减——已验收的批量清理入口被无编号重构撤掉，且全库无保留策略 | fixed | shell |
| BUG-150 | 图片被当视频播放——播放序列按「可播」而非「同型」构造，图片被编进视频连播 | fixed | shell |
| BUG-151 | 搜索结果点击没有内容浏览，直接进播放器 | fixed | shell |
| BUG-152 | 剧集标题取「首个批次第一条 caption」——后续追加永不更新，首条决定全剧名 | fixed | engine |
| BUG-153 | 合集分集的「结束集号」不可编辑 —— 后端支持全集，前端只传起点 | fixed | shell |
| BUG-154 | 条目 title 为空或原始文件名 —— 分集展示兜底成 `#<itemId>` | fixed | engine+shell |
| BUG-155 | 媒体库工具条四个操作按钮零 view 守卫 —— items 专用选中集合跨视图泄漏 | fixed | shell |
| BUG-156 | 首行以 `#` 开头的 caption 被 `split_caption` 整行吞掉 —— 剧名丢失退化成「频道名 · 日期」 | fixed | engine |
| BUG-157 | 污染门禁的「仓库根白名单」在**外层仓视角下完全失效** —— 仓库根积了 46 个探针残留而门禁恒 PASS | fixed | build |
| BUG-159 | 删除/合并剧集后客户端陈旧 series 引用未失效 + 404 无语义化展示（series not found） | fixed | shell |
| BUG-160 | 相册宫格上限写死 9 —— 满员（10 条）TG 相册的第 10 个内容被折进 `+N` 而从宫格消失 | fixed | shell |
| BUG-161 | 验收/诊断脚本默认直连生产 orig-tg(9877) 写入用户真实库且无守卫、不清理 —— 媒体库留下 `DiagCard_<ms>` 孤儿剧集残留 | fixed | build |
| BUG-162 | `delete_media_item` 在破坏性动作之后才中止 —— 500 文案自称「nothing was deleted」却已把字节删掉 | fixed | engine |
| BUG-163 | 本地投递节流配额每请求从 0 起算 —— body 首块被扣住 440–725 ms，播放与浏览双重卡顿 | fixed | engine |
| BUG-164 | 下载类视图顶栏无连接灯 —— 三角落连接态指示在半数视图缺一 | fixed | shell |
| BUG-165 | 进度条拖拽期每个 pointermove 都提交 seek —— 请求风暴（未松手=未确认态却发请求） | fixed | shell |
| BUG-166 | 「解码吃力」把数据晚到型丢帧误判为解码吞吐不足 —— 无可见卡顿却常驻误导提示 | fixed | shell |
| BUG-167 | 瞬时 TG 传输错误升级为全局「无法连接到 Telegram」toast —— 与三处「实时已连接」灯同屏矛盾的第二真相源 | fixed | shell |
| BUG-168 | 媒体库图片与剧集无集级关联 —— 一集无法挂自己的图，图片只能独立占集 | fixed | engine+shell |
| BUG-169 | 「实时已连接」三处渲染点被用户裁定为「三个状态点未收敛」—— 唯一状态点 = 唯一渲染点 | fixed | shell |
| BUG-170 | 入库过渡窗「缓存→不见了→完成→出现了」—— 条目登记推迟（P1 已修）+ 前端三源状态拼接（本阶段修） | fixed | shell |
| BUG-171 | 剧集详情页同一段简介出现两次 + Hero 海报比例被 flex stretch 顶掉 | fixed | shell |
| BUG-175 | 设置页「默认下载目录」显示 Unix 风格路径（`~/Downloads`），Windows 上完全不可用 | fixed | shell |
| BUG-177 | 「已开启却未连接」被当成合法产品状态 —— TG 入口门控只认开关不认服务 | fixed | shell |
| BUG-178 | TG 进程有两个主人、三套「可用性」—— 同一次会话里「插件运行中」与「Telegram 不可用」并存 | fixed | engine |
| BUG-179 | 调试模式下 TG 与媒体库服务不正常 —— 数据目录分叉 + 离线短路连本地数据一起拒绝 | fixed | engine |
| BUG-180 | 缓存单飞队列被停滞下载饿死 —— 无字节超时看门狗缺失，「添加一个后,后续无法添加」 | fixed | engine |
| BUG-181 | BUG-181 缓存队列「任务1添加，任务2就完全无法添加」——排队任务零呈现 + 条目内进度冻结 | fixed | engine |
| BUG-182 | BUG-182 多源区「摘除备用源」接错端点：按钮在、文案对、testid 在，但能力事实不存在 | fixed | shell |
| BUG-183 | BUG-183 剧集介绍展示位缺失：活的剧集内页不渲染剧集介绍，唯一承载它的 `SeriesHero` 是零 importer 孤儿 | fixed | shell |
| BUG-184 | BUG-184 TG 相册「继续 N/M」在没有任何缓存任务时出现：TG 图片被无条件判为已缓存 | fixed | shell |
| BUG-185 | BUG-185 相册缓存完成后操作行整行消失：完成态零入口、零状态提示 | fixed | shell |
| BUG-186 | BUG-186 剧集合并入口仅存在于剧集内页：媒体库剧集墙无法多选剧集进行合并 | fixed | shell |
| BUG-188 | BUG-188 纯图组的「加入媒体库」排在传输队列里：不需要字节的编目动作被落盘队列延迟 | fixed | shell |
| BUG-189 | 并发下取新行 id 的竞态（**三处**）—— 连接级 `last_insert_rowid()` 被别的请求抢走 | fixed | engine |
| BUG-191 | BUG-191 「在媒体库中查看该内容」打开的是编辑面板：文案承诺「查看」，行为是「编辑」 | fixed | shell |
| BUG-193 | BUG-193 归档（非主文件夹）对话永不进入会话缓存：66 个分组内频道在列表里根本不存在 | fixed | engine |
| BUG-195 | BUG-195 分组成员只读 `include_peers`，丢弃 `pinned_peers`：文件夹内置顶的频道整批丢失 | fixed | engine |
| BUG-196 | BUG-196 分组频道列表：筛选框无 × 清空、pin 频道未置顶 | fixed | shell |
| BUG-197 | BUG-197 剧集内页默认进入编辑态：打开剧集就直接看见编辑表单，主次颠倒 | fixed | shell |
| BUG-198 | BUG-198 剧集内页「来源」是信息展板而非播放来源切换器：塞了 ref/路径/内部 id 噪声 | fixed | shell |
| BUG-199 | BUG-199 播放卡顿：本地播放器流畅而 WEB 卡死、HLS 流畅而当前不流畅 —— 根因是环回口上的全局投递节流 | fixed | engine |
| BUG-200 | BUG-200 集不能没有标题：空标题在后端「不可表达」，清空后保存表现为「保存了但没变」 | fixed | engine+shell |
| BUG-201 | BUG-201 单集有两个编辑入口：「编辑介绍」与「编辑本集」打开的是同一个面板 | fixed | shell |
| BUG-202 | BUG-202 单集编辑入口与标题脱节：唯一入口被埋在右栏底部，用户误判「标题不能改 / 编辑被分开」 | fixed | shell |
| BUG-203 | BUG-203 本集编辑态与静态展示同屏渲染：标题等文本重复两行 | fixed | shell |
| BUG-204 | BUG-204 「编辑所有内容」名实不符：统一编辑面板没有图片管理，图无法增删替 | fixed | shell |
| BUG-205 | BUG-205 自动入库把单集误判为合集（caption 集号范围）：单集优先，合集仅手动编辑 | fixed | engine |
| BUG-206 | BUG-206 播放界面把内部 id 当「无标题」兜底显示：消费面不漏内部主键 | fixed | shell |
| BUG-207 | BUG-207 播放「还是不流畅」的定位与止损：重量级条目为 HEVC，Chromium 0 帧可解却无限风暴拉流 | fixed | shell |
| BUG-208 | BUG-208 HEVC 条目浏览器永远播不了（0 帧解码）——兼容流：按需实时转码 H.264 自动切换 | fixed | engine |
| BUG-209 | BUG-209 倍速播放丢帧：转码档未限帧率 + UI 倍速封顶 2x | fixed | engine |
| BUG-210 | BUG-210 剧集内页主任务错位：播放被埋在「操作」区末行、与描边按钮同尺寸；无备用源时「来源」块仍整块渲染 | fixed | shell |
| BUG-211 | BUG-211 分集移除按钮文案与真实动作相反：可见文案「移出资料库」，实际语义为「内容保留、仅解除归属」 | fixed | shell |
| BUG-212 | BUG-212 倍速下「解码吃力」误报：把呈现丢帧错归因为解码不足 | fixed | shell |
| BUG-213 | BUG-213 验收封装 launch() 恒 headless：意图 headful 的取证脚本静默跑在无 GPU 的 headless 下 | fixed | shell |
| BUG-214 | 剧集墙多选只有「合并/清空」，缺基础批量操作（批量删除必须补），选择条固定顶部随滚动丢失 | fixed | shell |
| BUG-215 | 图片灯箱顶部两按钮（关闭/摘除）被自绘标题栏裁切 —— `fixed inset-0` 锚错参照系 | fixed | shell |
| BUG-216 | BUG-216 播放器 `timeupdate` 触发整棵控件树重渲染 —— 进度条/缓冲段/时间文案状态下沉到叶子组件 | fixed | shell |
| BUG-217 | BUG-217 播放器控件层隐藏态仍参与合成 —— `showControls=false` 时整层 `opacity-0` 控件把 2x/4x 上屏节拍拉到裸 `<video>` 以下 | fixed | shell |
| BUG-221 | 入库流水线看不到进度：单条大文件全程 0%，且无从判断「在下载 / 卡死 / 已恢复」 | fixed | engine+shell |
| BUG-223 | 非 1x 倍速卡顿 —— 服务端 30fps FRC 降低浏览器解码负载 | fixed | engine+shell |
| BUG-224 | 浏览器报「无法解码该格式」——本机明明能放 / 服务端明明能救，两条救生索都没被拉 | fixed | shell |
| BUG-225 | FRC 流上「播放时间不对」—— live fMP4 的 NaN duration 让位置恢复/跳转全部钳回 0:00 | fixed | shell |
| BUG-226 | 冷缓存换档/深位续播「卡」—— live 转码从 0:00 起必须追平全部已播内容；新增 `?t=` 锚点起转 + `?probe=1` 探针 | fixed | engine+shell |
| BUG-227 | daemon 拉 orig-tg 用 5s 全程连通窗口，代理链路慢时把本可成功的启动系统性否决（"exited without listening" 假象） | fixed | engine |
| BUG-229 | 非 1x 倍速无条件切 FRC 转码流 ⇒ 浏览器对 fMP4 代理发起乱序 range 风暴 + 全片转码缓存，用户报「同时几十个 request、缓存差不多整部、不是前面优先」 | fixed | engine+shell |
| BUG-230 | raw 直解路径在本机环境全程卡顿（1x 卡 / 2x 非常卡 / 4x 无法播放），stream 转码流流畅 ⇒ 播放主路径翻转为 stream-first，raw 退役为下载/导出端点 | fixed | shell |
| BUG-231 | TG 侧播放器标题显示**频道名**而非内容标题 —— 用户完全不知道在看什么内容 | fixed | shell |
| BUG-232 | 入库流水线行标题是频道名/裸频道 ID，没有入库内容的标题 | fixed | engine+shell |
| BUG-233 | 设置-关于只有下载引擎（daemon）状态，没有 Telegram 插件状态 | fixed | shell |
| BUG-239 | 进入媒体库请求成倍放大 —— `stats`/`diag` 各发 4 次、`tags`/`series` 各 2 次，且封面抽帧按缺封面条目数线性发 `items/{id}/raw`；切走再回必重发 | fixed | shell |
| BUG-242 | 门禁无作用域 —— 一次纯文档改动被迫跑全量缺陷门禁 6 分 39 秒（399 s），与改动零因果 | fixed | docs |
| BUG-243 | 无「可查的调试日志」—— 引擎把子进程输出丢进 DEVNULL，出错只剩一句「未能启动」 | fixed | engine+shell |
| BUG-244 | 永久失败（二进制缺失）不受 spawn 冷却约束 —— 巡检每 15s 重试一次并追加一行错误 | fixed | engine |
| BUG-245 | 播放器常驻「已切换实时转码兼容流」横幅——stream-first 成为默认路径后，UI 仍把「走转码流」当异常播报 | fixed | shell |
| BUG-246 | 入库流水线「排队中」行标题退回频道名——消息行只在任务**启动时**才落 `media_message`，排队阶段查不到 | fixed | engine |
| BUG-247 | 缺陷门禁逐次 spawn git —— 全量跑 916 次子进程、399 s（最慢 7 分 0.8 秒），而候选集合有限且可预先枚举 | fixed | docs |
| BUG-251 | 剧名已自带书名号时渲染层再套一层，近半数剧集显示成 `《《…》》` | fixed | shell |
| BUG-252 | MergeSeriesDialog 中文硬编码 —— 英文界面里混排中文 | fixed | shell |
| BUG-253 | 播放器总时长取的是实时转码管道的瞬时 duration —— 实测显示 0:07 / 0:08，而真值 4:02 | fixed | shell |
| BUG-254 | 无字节内容在剧集墙/分集列表/播放器三处不可辨 —— 播放器还把「没有视频内容」误诊成「浏览器无法解码」 | fixed | shell |
| BUG-255 | 媒体库剧集集数统计错误 —— 大量多集内容显示为 1 集 | fixed | engine |
| BUG-256 | 临时文件回收页签信息架构失衡 —— 列表上方堆叠 9 个构件（含与本页签无关的「入库统计条」），明细行直接渲染内部标识 `doc--…` 导致不可辨识 | fixed | engine+shell |
| BUG-257 | 入库队列三处缺陷 —— 卡住的条目无法中断（只有 90s 空闲看门狗，且它会把整个任务判失败、放弃剩余条目）；重启把 queued+running 整批降级为 interrupted 且无任何恢复；失败原因被折叠成通用网络文案 | fixed | engine+shell |
| BUG-258 | 剧集「类型」的选择在每次启动后被静默改回「剧集」（3 个选项里 2 个实际不可达）；「年份」全库为空且一旦填入就无法清空；内容编辑弹窗里的同名「类型」是只读且未本地化的原始枚举 | fixed | engine+shell |
| BUG-260 | 分集行把槽位标签渲染两遍 —— `S1E3 S1E3 未缓存` | fixed | shell |
| BUG-261 | 「未缓存」状态没有配套动作 —— 标记不可点、无剧集级批量缓存入口、重缓存判据绑在「当前主源」而非「可用来源」 | fixed | engine+shell |
| BUG-263 | 内容编辑弹窗整体未接 i18n —— 整窗硬编码中文，同窗中英混排 | fixed | shell |
| BUG-265 | 剧集内页「来源」块对所有剧集彻底消失 —— BUG-210 把「信息（正在从哪播）」与「控件（切换备用源）」合并成同一个门控 | fixed | shell |
| BUG-271 | 入库队列缺「慢流」档 —— 90s 空闲看门狗只治「死」不治「慢」，一个每 89s 来一小块的流可无限期占住队首 | fixed | engine |
| BUG-275 | media.rs 事务错误路径的 `ROLLBACK` 漏 `.await` —— Future 从未被 poll，回滚从未发生，失败后事务悬挂持写锁 | fixed | engine |
| BUG-277 | 入库流水线队列**无优先级能力** —— 无法置顶 / 切换 / 提前下载，顺序只能是严格 FIFO（`ORDER BY id ASC`） | fixed | engine+shell |
| BUG-280 | 入库队列任务标题被**无意义文件名**遮蔽 —— 组内靠前的 `file_name` 抢在靠后消息的真 `caption` 之前 | fixed | engine |
| BUG-281 | 相册组的分集内容**不共享组级 caption** —— 每个分集只取「该消息自己的 caption」，组内只有带 caption 的那一条分集有标题/介绍（实测 149 个分集仅 31 个有介绍） | fixed | engine+shell |
| BUG-285 | 媒体库条目/剧集无「跳回 TG 源消息」入口 —— 数据层已存 `(source, ref)` / `source_key` 可精确定位，前端零入口，无标条目无法人工识别与纠正 | fixed | shell |
| BUG-286 | 纯浏览器（网页调试模式）下 Tauri 原生调用缺 `isTauri()` 守卫… | fixed | shell |
| BUG-291 | 转码代理文件名**无编码版本键** —— 改编码档位后**陈旧代理被永久沿用**（实测 4x 代理仍是旧档的 30 fps） | fixed | engine |
| BUG-293 | 转码泵**回压死锁**下「防饿死」守卫**不可达** —— 客户端停读 ⇒ 泵阻塞在 `resp_tx.send()` ⇒ ffmpeg 0% CPU + `.part` 冻结 + 该 `(item, speed)` 变体**永久卡死**… | fixed | engine |
| BUG-304 | 文件域归集不变量与信息层级错位——「未归档」状态本不该存在（视频=剧集）、标签不应有独立 TAB、成品列表混入无字节条目、标签筛选框置于标签列表下方 | fixed | engine+shell |
| BUG-305 | 媒体库「在 TG 中查看」仅落 t.me 外链，缺应用内跳转（插件→对应频道→对应内容） | fixed | shell |
| BUG-306 | 侧栏导航信息架构修正（删冗余组标签 + 父行重命名 + 父子排他选中） | fixed | shell |
| BUG-309 | 无内容 hash 去重——多源/跨频道相同字节视频必然重复占盘，且多源共享字节缺引用计数（重蹈 BUG-100 风险） | fixed | engine |
| BUG-310 | 视频显示名无唯一规则——caption 缺失即空标题，item/episode/series 三层各写各的，同一视频多处名字不一致 | fixed | engine+shell |
| BUG-311 | 缺少批量整理命名能力（mp3tag 式模板命名/归位）——库内改名不动物理文件后，用户无可读命名的对外交付手段 | fixed | engine+shell |
| BUG-313 | 设置页排版规范缺失——区块卡/标题/间距/字号无单一真源，M0 合并后全页不一致 | fixed | shell |
| BUG-314 | 下载侧栏违规新增「已取消」树档——主 NAVI 标准化被破坏（BUG-300 复报③ 引入的回归） | fixed | shell |
| BUG-315 | 条目明细层无控制、无状态、无信息——组清单展开后每行只有「S1E29 / 已登记未编入 / 有字节」 | fixed | engine+shell |
| BUG-318 | 下载域数据丢失——orig-tg 不可用时静默空列表 + daemon 引擎下载纯内存重启全丢 + 聚合层活跃任务被掩蔽 + 聚合拉取用常量端口 | fixed | engine+shell |
| BUG-319 | daemon 引擎下载任务纯内存——进程死亡/重启即全部丢失且不可恢复 | fixed | engine |
| BUG-320 | 入库行「展开/收缩」入口不可见——只有一个装饰性 ▸ 字符，用户找不到明细入口 | fixed | shell |
| BUG-321 | 引擎栈非用户操作地整树消失（daemon+orig-tg 一起没），且无任何退出痕迹可查 | fixed | engine |
| BUG-322 | 引擎下载「来源无关重试」契约未履约 + 双面对齐缺失（下载页栈重启空白）+ 重排队身份错乱（重试后状态回退成 cancelled） | fixed | engine+shell |
| BUG-323 | BUG-323 下载设置「目录路径」无逻辑：默认根=库根（内部 AppData 隐藏路径），WEB 下无法挑目录 | fixed | engine+shell |
| BUG-324 | TG 侧入库入口「编入」术语外泄 + 全应用无下载域跳转出口 + 与下载域重复一份条目级明细 | fixed | shell |
| BUG-325 | 单测把用户真实媒体搬出 `~/Downloads`（27.5 GB 落进 %TEMP% 夹具） | fixed | engine |
| BUG-326 | release APP 启动会杀掉健康的 daemon（wmic 弃用导致 owner 判定恒 false）+ 端口漂移，APP 与 dev 栈同时不可用 | fixed | shell |
| BUG-327 | 入库明细底部面板「看得见却用不了」——默认零选中、全选与行复选框相距 1371px、批量按钮像装饰、正文 10–11px | fixed | shell |
| BUG-328 | 剧集墙与视频网格卡片过小——7 列 163px 卡 + 10px 正文，内容看不清 | fixed | shell |
| BUG-329 | TG 监控增强——频道未读条数 + 文字筛选（每条规则 = 一条虚拟监控） | fixed | engine+shell |
| BUG-330 | TG 面板「频道→监控→筛选」三层逻辑失载——筛选命中无内容信息、规则列表不扩展、进筛选后监控/分组点击无效 | fixed | engine+shell |
| BUG-338 | 纯图片入口仍写「加入媒体库」——违反「图片永不进剧集」硬规则的文案残留（行为本身正确，错在文案） | fixed | shell |
| BUG-340 | TG 二级菜单节头污染——原始计数/监控数文案/后台扫描状态破坏样式，数据未就绪时渲染 "—" | fixed | shell |
| BUG-341 | 筛选命中未按相册组呈现——组结构丢失、组内内容入库缺失 | fixed | engine+shell |
| BUG-342 | 标题入库未清洗特殊符号与书名号——《》、emoji、# 标签原样进标题 | fixed | engine |
| BUG-343 | `/api/activity` 无谓轮询——请求不停、数据不更新、语义不清 | fixed | engine+shell |
| BUG-344 | TG 面板控件无统一尺寸规范——按钮过大、节头右侧文字、搜索/标题/按钮各自为政 | fixed | shell |
| BUG-345 | 相册 group_id 过 JSON 边界被 JS 精度损失污染（item_key/去重键与真值差 1） | fixed | engine+shell |
| BUG-346 | 勾选无行级视觉反馈——选中态在界面上不可表达（点是选非） | fixed | shell |
| BUG-347 | 入库计数恒 0——后端已砍 `counts` 字段，前端仍在按它会存在的方式读取 | fixed | shell |
| BUG-348 | 入库流水线用「下载进度」的语言表达「入库状态」——语义错配 + 排版错乱 | fixed | shell |
| BUG-349 | 同源数据双轮询——TG 视图起两条链各拉一遍全量任务（请求爆炸、页面卡死） | fixed | shell |
| BUG-350 | 剧集详情右栏主次颠倒——核心播放夹在展示流中间，「在 TG 中查看」高亮抢主位且与左栏重复 | fixed | shell |
| BUG-351 | TG 链路瞬时 down 即重启进程 ⇒ 5 分钟一次重启风暴（477 次），而重启事实对外不可见、「关于」页两项恒绿 | fixed | engine+shell |
| BUG-352 | BUG-352 图片静默不下载 —— 「BUG-049 图片不缓存」规则在入口上无从表达 | fixed | engine+shell |
| BUG-353 | 下载域无「选中」控制面 —— 在传内容无法选中、无法批量过滤取消 | fixed | shell |
| BUG-354 | Telegram「采集未启用」逻辑不自恰 —— 服务未启动被误判为用户禁用，且「启用」按钮启动不了服务 | fixed | shell |
| BUG-355 | 下载域横幅谎报——全 outage 下仍写「普通下载不受影响」，把全栈失败渲染成下载正常 | fixed | engine+shell |
| BUG-356 | 默认下载目录显示为裸根「/」——解析链不拒退化路径，下载落点变成文件系统根 | fixed | engine |
| BUG-357 | `/api/config` 下发的路径形态混乱——同一响应里三种斜杠，前端按字符串比较必然误判 | fixed | engine |
| BUG-358 | `/api/config` 契约把插件名写死（`tg_enabled`/`tg_running`/`tg_port`/`tg_last_error`/`tg_link`），违背「插件化、即插即用」 | fixed | engine+shell |
| BUG-359 | TG 图片气泡上压着一个半透明黑框「⬇ 缓存」按钮，与操作行的「缓存」是同一个动作的两个入口 | fixed | shell |
| BUG-360 | TG 筛选行可访问名粘连（"琼明神女录14 条"）、命中计数无分隔、删除钮命中区 28×28 低于阈值 | fixed | shell |
| BUG-361 | `cn()` 是裸 join，尺寸类冲突由**样式表源序**定胜负 ⇒ 同一按钮在不同构建下高/字号不一致 | fixed | shell |
| BUG-362 | TG 无 caption 图片的兜底标题是 `TG 图片 #{msg_id}`，抹掉了「来自哪个 TG 会话」 | fixed | engine |
| BUG-364 | 剧集「在 TG 中查看」冷面板定位竞赛误报 + 入口重复 + 播放按钮不按 kind 分支 | fixed | shell |
| BUG-365 | 剧集详情页「N 集」把集级挂图算进集数，与剧集卡口径互相矛盾 ⇒ 用户判定「1 个文件丢失」 | fixed | engine+shell |
| BUG-366 | 下载域顶部两块常驻占位（概览 + 来源切片）挤压列表，用户报「上面死占 2 垃圾」 | fixed | shell |
| BUG-369 | 剧集详情「播放位置」—— 第五次复报，根因是判据把错误形态钉成了正确形态 | fixed | shell |
| BUG-371 | 弹窗标题两套规格并存 —— 3 个 `h2`/16px、6 个 `h4`/13px，标签级别与字号都不一致 | fixed | shell |
| BUG-372 | 下载域界面缺陷批（滚动不滚 / 标题不在第一行 / 图片无法选择 / 「未知文件」） | fixed | shell |
| BUG-374 | 下载域两个详情 Sheet 外壳漂移（标题不在第一行·第四次 / 顶框有的有有的没有） | fixed | shell |
| BUG-375 | `/api/tg/cache/tasks/all` 读路径打库等锁（用户：「获取现在进度这是毫秒级的需求」） | fixed | engine |
| BUG-376 | TG 相册折叠封面「点击展开」间歇性完全无反应 | fixed | shell |
| BUG-377 | 「已暂停」档不含停止项（失败/取消/错误/中断全不可见） | fixed | shell |
| BUG-378 | 《时停手表》EP1-3 三集裂成两个剧集，EP3「丢失视频」 | fixed | engine |
| BUG-379 | 出网路径 `/` 与 `\` 混用——代码修了（a525bc7），二进制没上线 | fixed | engine |
| BUG-380 | `/api/downloads` 只回一条已完成数据——接口口径没有说明 | fixed | engine |
| BUG-381 | 媒体库方格图偏小且没有可看清的浏览方式 | fixed | shell |
| BUG-385 | 剧集链路没有「跳入 TG 对应消息」的入口（BUG-364 撤档后归零） | fixed | shell |
| BUG-387 | 订阅浏览排版三连——图小文高、上下左右混杂、展开缺收起 | fixed | shell |
| BUG-388 | 新监控频道无 sync_cursor 行时 list_channels 报「Null value」——监控列表整体不可用 | fixed | engine |
| BUG-390 | 文字筛选命中数在无监控频道时全 0，被读成「数据全没了」 | fixed | shell |
| BUG-391 | 相册封面被等高拉伸破坏；展开宫格应在底部纵向拉伸而非分列左右 | fixed | shell |
| BUG-392 | 下载域未按共识统一——列表两个端点、状态变更两个域，`/api/downloads` 只剩遗留 mock 夹具 | fixed | engine+shell |
| BUG-393 | 选择态形态不统一——下载域选择条与剧集墙两套样式，且缺「全选/全不选」 | fixed | shell |
| BUG-394 | 回溯表单日期默认空白——不基于库内已有数据给默认值 | fixed | engine+shell |
| BUG-395 | 下载列表端点混装进程级全局状态——`sources` 不是下载数据，`count` 还随查询参数变 | fixed | engine+shell |
| BUG-396 | 入库流水线「优先」状态可作用于已完成/已取消的任务 | fixed | engine+shell |
| BUG-397 | 频道展示的内容图片被截断（上下丢失） | fixed | shell |
| BUG-398 | 回溯表单无显式「关闭」入口（"无法关闭"） | fixed | shell |
| BUG-399 | 文件列表列头与行内容横向错位（"标题和内容完全不对齐"） | fixed | shell |
| BUG-400 | 文件页工具条信息架构错误（搜索/读数/排序位置） | fixed | shell |
| BUG-401 | 播放已缓存内容回跳仍重新拉流 —— `/stream` 无视 Range、无缓存验证头 | fixed | engine |
| BUG-402 | 验收脚本无分级与索引 —— 开发完成后陷入「未知流程处置」，验证耗时不可预期 | fixed | docs |
| BUG-411 | 集统计错误——多集视频未按区间计数、重叠未去重 | fixed | engine+shell |
| BUG-103 | 合并剧集丢失分集备用源，且孤儿行永久阻塞该条目再挂载 | fixed | engine |
| BUG-407 | 剧集合并逻辑错误——合并后剧集累加、视频集出错 | fixed | engine+shell |
| BUG-408 | 剧集合并保留/删除提示逻辑错误——标题/介绍/视频/图片三种处置混乱 | fixed | engine+shell |
| BUG-420 | 内容 hash 只覆盖 7.9% 的条目——`hash_file` 是死代码，「存量懒纳入」从未实现 | fixed | engine |
| BUG-421 | 旧库根搬迁漏改写 72 条 `file_path`——文件已在新根下，条目却永远播不了、也拿不到 hash | fixed | engine |
| BUG-422 | 14 个已修缺陷的验收脚本被 M0 重构与 BUG-304 双双打烂——夹具 500、导航选择器过期，「fixed」只剩一句话 | fixed | shell |
| BUG-423 | 16 个验收脚本仍直读 `/api/config` 旧键 `tg_port`——BUG-358 改插件契约后恒得 undefined，环境探测假红 | fixed | shell |
| BUG-424 | 合并剧集弹窗「集号规则」段英文缺空格——`fromafter` / `numberonward` 黏连 | fixed | shell |
| BUG-425 | `invalidateCache(prefix)` 不清在途请求——写前数据在失效后落回缓存，「改完又看到旧值」 | fixed | shell |
| BUG-426 | 剧集详情头部两颗逐字同文案、功能重叠的「编辑」按钮（介绍块冗余入口 + 动作条入口开同一面板） | fixed | shell |
| BUG-427 | 左栏选集器「▶ 播放入口」整列不齐——行尾右对齐使图标 x 随右侧时长文本宽度漂移 5.78px | fixed | shell |
| BUG-428 | 自动连播依赖浏览器 `ended`，而播放一律走 live 转码流 ⇒ 播完浮不出「下一集」 | fixed | shell |
| BUG-429 | 本集图组平铺露边太薄（后卡只露 26px、后 3 帧完全叠住）+ 编辑态缩略图按图标尺寸渲染 | fixed | shell |
| BUG-430 | 分集动作条「上移/下移」纯图标无文案、与「删除」相邻，且同一动作在两个组件各渲染一份同名 testid | fixed | shell |
| BUG-431 | 回溯进度块三处硬伤——取消按钮裸出键名、状态自相矛盾、进度不可见 | fixed | shell |
| BUG-432 | TG 视频块「未缓存」分支只开始下载、不进播放态——做了播放动作却没有播放行为 | fixed | shell |
| BUG-433 | 相册组内首条没有任何预览入口——首条是视频时「整组的视频都无法播放」 | fixed | shell |
| BUG-434 | TG 视频被拼成库域转码流地址——播放器先起在必然 404 的死链上，白等一轮才回退 | fixed | shell |
| BUG-435 | 回溯把历史补进库之后，筛选/已存列表不自动刷新——要手动重进才看得到新内容 | fixed | shell |
| BUG-436 | 筛选入库后整组只剩一条有标题，其余落成「未命名视频」 | fixed | engine+shell |
| BUG-437 | 文字筛选不随监控内容更新——停在规则视图里连增量同步都不跑 | fixed | shell |
| BUG-438 | 入库不随筛选标题归馆——同一批筛选内容散落成「每个相册一部剧」 | fixed | engine+shell |
| BUG-440 | 新建筛选关键字输入框应「收缩到 + 边上 展开收起」——浮层改行内卡片 | fixed | shell |
| BUG-441 | `cache_task_msg_index` 去重忽略 `series_key`，无归档轴任务遮蔽筛选归档轴，同相册裂成两部剧（BUG-438 回归） | fixed | engine |
| BUG-445 | 缺陷登记册无排期/延期机制——93 条 open 单向棘轮积压，46 条 high/critical 无计划 | fixed | build |
| BUG-446 | release 壳打开即无响应（Application Hang），WebView2 进程从未创建 | transferred | shell |
| BUG-447 | i18n 引用不存在的 key，界面显示原始 key；门禁只校验双语对齐 | fixed | shell |
| BUG-448 | 启动时 daemon 就绪被 TG 插件阻塞（10.4s→0.36s）、壳 5s 误判超时、超时不杀子进程留孤儿、`ensure_daemon` 同步命令冻结 UI 5 秒 | fixed | engine+shell |
| BUG-449 | 点播放弹出一串后端控制台黑窗——硬解探测 4 条子进程缺 `CREATE_NO_WINDOW` | fixed | engine |
| BUG-450 | 进度条走「分段轴」、时间文本走「内容轴」——10:30 的视频播到 1:14 条面就满（真源时长只写 ref 不重渲染，prop 永久停在 null） | fixed | shell |
| BUG-451 | 文件域上下文栏「搜索输入框 × 库级动作组（导入目录/新建剧集/导出/标签管理）」重叠——`gridCls` 窄窗修复只给了 `view==='tg'`，文件域右槽 4 按钮≈358px 溢出压住 `w-80` 搜索框（1200/1100/1000/900px 重叠 30/80/130/180px） | fixed | shell |
| BUG-452 | 关闭 APP 后右下角托盘（Daemon 图标）消失、下载随之停止——`lib.rs` 缺 `CloseRequested` 处理，点 X 即 `app.exit`、托盘销毁、daemon 变孤儿（下载工具常理：关窗应最小化到托盘、下载继续）；代码已落盘，**行为级验收阻塞于 BUG-446**（release 壳打不开） | fixed | shell |
| BUG-475 | 用户显式删剧后 monitor 重启按 source_key 自动重建，剧集「删了又回来」 | fixed | engine |
| BUG-476 | 「自本集起顺延」整季批量重编号控件错置于单集编辑面板（职责错位、UI 污染、误点改写整季）—— 移除该错位控件、恢复单集面板只编辑本集的契约；批量重编号能力以 BUG-460 选项 A 独立序列面板正确实现（待拍板） | fixed | shell |
| BUG-477 | 底栏常驻「监控」按钮 + 下拉（含零确认「取消监控」）是与 TG 视图频道开关重复的错误入口——「频道属于监控，改的是频道」，整体拆除 StatusBarMonitor + 24 个 i18n 键 | fixed | shell |
| BUG-478 | 详情页动作区 IA 整体错误（四轮重排均否）：二次裁决按**归属**重裁——播放→封面覆盖钮、编辑→标题行、卡片级导出/标签**重复入口拆除**（导出=右上角库级唯一入口；标签=编辑面板唯一入口，原顶部标签条「保存」从未提交）、合并/拆分/删除→底部安静行；导出对话框与标签选择器两个内容级问题另行立项 | fixed | shell |
| BUG-487 | 首屏即弹「Failed to fetch / 404」；文件管理 404 无横幅无重试、错误串无端点——默认落地页是文件管理，后台加载失败走 `setError` 重复弹 toast；404 被误判「业务拒绝」⇒ 无横幅、无重试；`request()` 错误串不含端点。改为：后台失败只走面板横幅（不再弹 toast）、404 归「取不到」触发自动续轮、三类 `request()` 补 method+URL、`tg_link_probe` 带端口/状态/响应片段 | fixed | shell |
| BUG-488 | 合并播放（连播）中间夹 5 秒「即将播放」倒计时浮层（整屏遮罩+海报卡+立即播放/✕），与「连续播放」方向相反；且预载的下一集是 `src`（原文件）而播放器 stream-first 实际播 `streamSrc`（转码流）⇒ 预载白做、下一集仍冷启动。改为：删除整块倒计时浮层、`onVideoEnded` 直接推进；预载按 `streamSrc ?? src` + 非 1x 拼 FRC 变体，与播放器选源逐条对齐 | fixed | shell |
| BUG-489 | 「打开日志目录 / 打开库根 / 导出目录 / 打开已下载文件」一律报 `Not allowed to open path <path>`——capability 里 `opener:allow-open-path` 只放行命令、**未配任何 allow scope** ⇒ 允许集合为空 ⇒ 插件 IPC 层恒判 `ForbiddenPath`；且错误串无任何可操作信息（用户原话「一头雾水」）。改为：新增壳侧命令 `open_path_trusted`（不收 `with` 程序参数、要求路径存在、失败带原路径+OS 原因）+ 前端唯一出口 `lib/reveal.ts::openPathInSystem`，5 处裸调 `openPath` 全部收口 | fixed | shell |
| BUG-490 | 播放页设计缺陷六连：①前跳/后跳秒数是播放期临时值（每集重设、换集即丢）而非剧集设置；②画面右上角 ⌄ 收的是播放控件、用户读成收右栏（一个位置两种语义）；③「3/5」徽标占着开关位、与右栏冲突；④TAB 顺序「选集→介绍」与默认档「介绍」相反；⑤跨集切换是画面两侧 ‹ › 翻图形态而非控制条按钮；⑥**TG 的 `VideoBlock` 自建一套内联播放器**（原生 `<video controls>` + 自绘倍速），与 `MediaViewer`+`VideoPlayer` 两套并存。改为：剪辑设置迁到剧集编辑（`media_series.skip_start_sec/skip_end_sec` 两列 + 迁移 + PATCH 三态）；⌄ 移到顶部行只收右栏、播放控件改由指针进出驱动；跨集按钮进控制条；TAB 顺序调正；TG 内联播放器整体拆除，**播放入口唯一** `openViewer → MediaViewer → VideoPlayer` | fixed | shell |
| BUG-491 | 连播不是「一个视频」——无统一时间轴与分段进度条，换集仍是卸载重建。BUG-488 只修掉倒计时浮层与预载错位，未实现需求原点「多视频作为一个视频播放」。改为：虚拟全局时间轴（总长 = Σ 各段裁掉片头片尾后的长度、段起点累计成 `marks`），`PlayerProgressBar` 增加 `timelineTotal/timelineMarks/timelineOffset/onTimelineSeek`（未传时行为与现状逐字一致），跨段拖动 = 定位目标段 + `initialSeekSec` 在新挂载时落到段内秒；缺 `duration` 的段不计入总长也不画边界。文件级 ffmpeg 拼接不做（实测静默失败 + 5× 实时重编码 + 管道不可 seek） | fixed | shell |
| BUG-492 | 下载选择弹窗布局混乱：列头与内容错位/右栏无表头/取消勾选即错位/缺下载进度与预估剩余时间 | fixed | shell |
| BUG-493 | 下载（缓存入库）路径染指剧集槽位 S1EXXX，违反「下载与剧集管理是两功能」职责边界 | fixed | engine |
| BUG-494 | UI 组件语法缺失：无框样式禁令 + 按钮变体规范 + 内部槽位码(S1E)禁止泄漏到界面标题/面包屑/选集列表 | fixed | shell |
| BUG-495 | 主卡/编辑面板控件布局错位：播放全部应在主卡右上角绿色、编辑与剧集介绍平级右上、保存/取消右对齐 | fixed | shell |
| BUG-496 | 跳帧/剪辑设置放错层：BUG-490 迁到剧集级，用户裁定应属单集级，需反转 | fixed | shell |
| BUG-497 | 来源区缺浏览/播放入口与单视频确认选择，主版本切换须显式标注当前播放源 | fixed | shell |
| BUG-498 | 图片管理缺系列级视图与过滤：默认应呈现当前剧集全部图片分配并支持按集/未分配过滤 | fixed | shell |
| BUG-499 | 季号/集号/结束集号数字控件破坏样式：原生步进器破坏布局，改用带框输入 + `~` 区间记法 | fixed | shell |
| BUG-500 | 下载面板按「来源」区分任务：批量取消误报「选中的是入库任务 / 请去 Telegram 面板」，且分区标题栏（可重试/已中断/重试 N）属冗余错误设计（已有状态档 + 全部开始 + 选中条） | fixed | shell |
| BUG-501 | 入库流水线被归属为 TG 域：入口可用性判据错绑 tgService.running（非 TG 即消失），同一件事三套呈现面（TG 面板弹窗/设置弹窗/下载域入库行）+ 两套后端 api/cache/* 与 api/tg/cache/* | closed | shell |
| BUG-502 | 监控这一个布尔有三处写面：频道头部「监控中 Chip + 取消监控」相邻两控件再加实体行 Switch，违反 BUG-477「频道属于监控，改的是频道」 | fixed | shell |
| BUG-503 | 频道/分组/筛选规则三类对象在左栏混排：名为「频道」的节列的是分组，频道实体却在第二列；规则行长得与频道行一样，只能靠节名区分 | fixed | shell |
| BUG-504 | TG 面板术语不合实际功能：tg.monitoring 与 tg.navMonitor 中文同为「监控中」（状态/导航同词两义）；「文字筛选」实为保存的关键词规则与命中工作台；同步/回溯/刷新三动词无语义差 | fixed | shell |
| BUG-505 | 「立即同步」问题明显：一件事三个驱动者（引擎 30s tick + 前端 60s 轮询 + 手工按钮），而手工 doSync() 丢弃 syncTgMonitor 的 {started,added} 返回值、无结果反馈、不联动左栏数字 | fixed | shell |
| BUG-506 | 连播链缺作品边界：单个视频被画成无数段、时间错乱——链=当前列表全部同类型条目（无作品边界），且跳过窗口取聚焦那一集的值套给全链 | fixed | shell |
| BUG-507 | 左栏把「状态」当「导航」：监控是订阅关系上的布尔汇总，却被做成与导航并列的第三个次 TAB；同一批频道实体在「监控频道」与「订阅分组」两节各出现一次，192px 内挤到标题全截断 | fixed | shell |
| BUG-508 | 底部状态栏被文本撑破：`footer` 定高 `h-8` 却从未约束换行，左侧状态串实测排成两行（span `h=33`，比栏底多 1px）；同一时段运行栈处于停止态（最后一次构建后未重启） | fixed | shell |
| BUG-509 | 下载页永久「加载中…」：BUG-505 事件驱动的 `inFlight` 防重入闩被「作废那一拍」留在 `true`，StrictMode 重挂的第二拍被自己挡死，且作废拍跳过 `setLoading(false)` ⇒ 开发栈下载域零内容，验收脚本 60s 超时 | fixed | shell |
| BUG-510 | 入库流水线在非 TG 视图点入口没反应：开关走 store，宿主却在 `TgPanel`（只在 TG 视图挂载）里，设置页还有第二份宿主+局部开关 —— 入口早是全局的、宿主一直是局部的 | fixed | shell |
| BUG-511 | 「播放全部」掉到封面右上角（第二行），返回那一行右端空着：`absolute` 挂在 `series-cover` 里注定在第二行；旧断言把「在封面容器内」写成通过条件 | fixed | shell |
| BUG-512 | 剧集页动作按钮无框：`从剧集移除本集`/`删除剧集` 四边 0 + 透明底（只靠红字表危险），`合并到…`/`拆分剧集` 同样无框 —— 违反按钮显式变体禁令与危隖→destructive 映射 | fixed | shell |
| BUG-513 | 右栏焦点标题「剧名 S1E2」旁再叠一颗 S1E2 徽标：BUG-367 的后缀规则与 BUG-494 允许的 pill 撞在同一行 | fixed | shell |
| BUG-514 | 「来源」区把主版本再列一遍：`cur.sources` 含当前条目自己，清单语义却是「别的来源」⇒ 同一条来源两行，一行给「切为主版本」一行给「摘除」 | fixed | shell |
| BUG-515 | 存量条目分辨率仍缺 681/715：分辨率只在同步窗口与下载回填时写入，滚出窗口的旧内容永远补不上 —— 两条通道（历史回溯同步 / 本地 ffprobe 后台探测）见档 | fixed | engine |
| BUG-516 | 语句计数型单测偶发假失败（全量并行下实测一次 351 passed / 1 failed，单跑恒过）：`list_tags_statement_count_constant_and_zero_count_kept_bug259`。已按「`tracing` callsite 兴趣进程级缓存」加防御（`Interest::always` + `rebuild_interest_cache`），但回退态连跑 4 次未复现 ⇒ 根因未证实，不标 fixed | fixed | engine |
| BUG-517 | 文件管理面包屑回退：标题栏出现超 3 级 + 绝对禁止内容「成人短剧 ai短」外露（三写入点未过 cleanTitle、聚焦集链式拼接成 4 级、PROMO 漏禁止词） | fixed | shell |
| BUG-518 | 下载行视觉契约反复回退：选择框灰=选/未选分不清、已下载显示成取消态、进度条不绿、大小格式乱、左余白不足（缺书面契约，凭感觉增量改导致来回破坏；接口层 native/sources 横跳同因） | fixed | engine+shell |
| BUG-519 | 接口契约无统一标准文档：各域端点散落代码注释，无全域真源 ⇒ native/sources 横跳、tg_enabled 写死键、前端直连 TG 控制面等反复回退死循环 | fixed | standards |
| BUG-520 | `api/downloads?scope=all` 与 `api/sources` 反复循环请求：activity 空载荷脏信号驱动全量回拉，缺「A 列表单次 + B 差分更新」刷新模型标准 | closed | engine+shell |
| BUG-521 | 插件类型模型未建立：PluginSpec 缺 kind 字段，四分类（binary/library/script/service）无契约，ffmpeg 接入被迫套 service 型或再写硬编码 | closed | engine+shell |
| BUG-522 | 合并溯源「合并自{剧名} 原 E<n>」用绿色（text-accent）渲染被感知为「日志污染」：规格要求 muted 小字，实现三处（SeriesDetail/EpisodeExpanded/EpisodeList）却用 accent 绿 | fixed | shell |
| BUG-523 | 剧集详情「来源」块缺逐源视频预览/播放入口：无法先确认内容就选主版本（BUG-415 只落地拆分对话框，主详情来源块无预览） | fixed | shell |
| BUG-524 | 下载明细 Sheet 五项：选择框非三态（仍原生 input）、大小缺「已下载/总大小」、进度仅 in-flight 显示、条数统计错、无速度/ETA（BUG-518 只修了下载行，Sheet 未跟） | fixed | shell |
| BUG-525 | 缺按钮规范文档（标题与按钮同行、文案≤4字/上限6字、他语言另定、必须有框有字）；标题区 global-refresh 纯图标无框无文字 | fixed | shell |
| BUG-526 | 剧集介绍入口是「＋ 添加剧集介绍」按钮，语义应为「编辑」——应在介绍区就地编辑，而非独立按钮 | fixed | shell |
| BUG-527 | 分集/单集显示「剧名 第N集 连载中」长标题，应为固定槽位号 S1E1/S1E1-3；标题归剧集、在标题栏；视频本身无标题（supersede BUG-367 分集合并口径） | fixed | shell |
| BUG-528 | 剧集详情「来源」栏显示标题，应显示 content hash + 文件信息（视频无标题；EpisodeSourceRef 需补 contentHash） | fixed | shell |
| BUG-529 | 剧集详情「播放全部」位置（复报）：封面覆盖钮是**错误回退**（用户当场否决），正解 = 顶栏紧邻返回右侧、有字有框（supersede BUG-511 两端分居） | fixed | shell |
| BUG-530 | 下载明细弹窗列与状态词不对齐「下载清单」语义（参考迅雷 BT 三列：文件名称/大小/进度）；两套自造状态词并存；缺「下载组件状态标准」文档 | fixed | shell |
| BUG-531 | 下载明细弹窗的使用说明常驻正文（idleNote/activeNote），应收入「带圈的 ?」帮助按钮，默认收起 | fixed | shell |
| BUG-532 | 「播放全部」样式与位置被改坏（第 3 次回归）：正确形态 = 实心主按钮（primary）+ 顶栏两端；上轮改成的 outline + 紧邻返回即破坏 | fixed | shell |
| BUG-533 | 详情来源行内容重复：`sourceFingerprint` 与 `sourceQualityText` 各输出一遍分辨率/码率/时长，且 hash 被 `text-fg-strong` 强调 | fixed | shell |
| BUG-534 | 详情标题逻辑回退：只剩槽位号 S1E1，单集标题应为「主标题 + 集」（BUG-527 删剧名删过头） | fixed | shell |
| BUG-535 | 剧集介绍块「编辑/展开」与正文同行占位：介绍内容必须单列（整行），禁止任何按钮同行 | fixed | shell |
| BUG-536 | 剧集详情页仍渲染「图册」区块——用户多次判定为错误实现，要求显示必删（不是折叠/隐藏） | fixed | shell |
| BUG-537 | 剧集主图（封面）无法切换：全仓无写入入口，后端亦无写端点（`cover_item_id` 只读，永远 NULL） | fixed | engine+shell |
| BUG-538 | 右栏「本集介绍」标签 11px vs 右侧编辑按钮 12px，同行字号不一致导致视觉割裂 | fixed | shell |
| BUG-539 | 「去媒体库查看」进入播放页（先起播再切视图）——应进入剧集详情界面，不打开播放器 | fixed | shell |
| BUG-540 | 播放序列含无字节分集：10 条视频进入播放出现 23 条（`episodesToItems` 全量喂给播放器，未过滤 `bytesPresence`） | fixed | shell |
| BUG-541 | 文件管理刷新按钮三项不一致：尺寸 `xs` vs 同排 `sm`、`outline` 无底色 vs 有底、与动作组间距 0（缺统一标准） | fixed | shell |
| BUG-542 | TG 监控入口按钮违反标题行按钮规则：手写 `<button>`、`h-7`、无底无边框，与同排 `sm` 有底按钮不一致 | fixed | shell |
| BUG-543 | 详情栏监控状态在标题行内且为纯文本——应在 header 右端，形态为下拉选中（可写） | fixed | shell |
| BUG-544 | 收藏（Saved Messages）内容不可见（`bot_api_dialog_id()` 对 self user 返回 None 被误杀）；t.me 帖子链接无法详情内嵌 | fixed | engine+shell |
| BUG-545 | 监控状态缺第三态「自动入库」：`monitored_channel` 无去向列、`monitor.rs` 无入库调用点（目标暂定收藏） | fixed | engine+shell |
| BUG-546 | TG 入库重试 502：`tg_control` 把上游 404/409 折叠成 502 且响应体为空；错误提示暴露 `tg%3A230` 编码 | fixed | engine+shell |
| BUG-547 | 入库弹窗把列删了（7 列→3 列，日期/状态进 title）——用户要的是状态词标准化，不是删列；已完成行仍画进度条 | fixed | shell |
| BUG-548 | 已入库图片（hasBytes + registered_unslotted）仍可勾选下载；语义应为「入库后不可选，删除走剧集详情」 | fixed | shell |
| BUG-549 | 来源块缺 hash（存量 content_hash 为空）/ 文件路径 / 文件信息；同 hash 多来源无标注，无法判断一致性 | fixed | engine+shell |
| BUG-550 | 下载列表行卡两套样式：正常行有链接尾行，TG 入库行缺「TG 入库 + 链接跳转（来源标识）」 | fixed | shell |
| BUG-551 | 原生 select 无共享封装（全仓 8 处）：箭头余白不对称、弹出列表不限宽、无法过滤 | fixed | shell |
| BUG-552 | 合并剧集对话框：源列表缺过滤、大段规则说明应带圈 ?、「(N集)」未右对齐 | fixed | shell |
| BUG-553 | 全部下载入库后「去媒体库查看」无法跳转到对应内容详情页 | fixed | shell |
| BUG-554 | 一组入库视频集序颠倒；多条入库合并缺「按集数对位/后补信息手工整理」规则 | fixed | engine |
| BUG-555 | 「本集图组」右侧大量空白：Deck 宽度被写死 maxW/peek 封顶 | fixed | shell |
| BUG-556 | 下载列表动作按钮样式不一致：引擎行带图标前缀、TG 入库行纯文字 | fixed | shell |
| BUG-557 | 剧集详情「返回」未进标题行：独立一行占位，与标题分居两处 | fixed | shell |
| BUG-558 | 下载页 TG 入库行无真实频道/消息外链（BUG-550 只落应用内跳转半边） | fixed | shell |
| BUG-559 | 四条 S2 验收探针与现行实现漂移（恒败）：511-①/514-①/bug350 M2+M6/bug353 F1 | fixed | shell |
| BUG-560 | 弹窗缺可见关闭按钮；遮罩层点击即关闭 ⇒ 大量误触关闭 | fixed | shell |
| BUG-561 | 入库明细状态词矛盾：在传/排队条目显示「不下载」且选择面锁死，实际在下载 | fixed | shell |
| BUG-562 | yt-dlp 组件已接入下载流程（ELT-T08）：tg `POST /api/tools/ytdlp/resolve`（--dump-json → 直链，Unsupported→409 不适用，失败 422 fail-closed 保留原因）+ daemon 阶段 B fetcher 调用点 + 设置卡已就绪/未安装如实探测 | fixed | engine+shell |
| BUG-563 | 收集规则命中行无源链接、时长错用「{n} 条」键、组 caption 内容不显示 | fixed | shell |
| BUG-564 | 全部下载引擎行/TG 行由两次独立请求灌入；scope=all 未成端点缺省、列表被轮询 | fixed | engine+shell |
| BUG-565 | 全部下载缺「失败」树档（参照 FluxDown 状态组，与已暂停互斥） | fixed | shell |
| BUG-566 | 普通下载行动作按钮全消失（toEngineStatus 漏映射 actions） | fixed | shell |
| BUG-567 | 添加下载流程时序反了：应「先落记录 → 解析 → 更新文件名/大小」 | fixed | engine+shell |
| BUG-568 | /api/downloads 请求爆炸（短时间 1w+）：兜底拉取自激成环 | fixed | shell |
| BUG-569 | TG 行 control 转发打废弃路由前缀：`tg:*?action=retry` 恒 404 | fixed | engine |
| BUG-570 | 下载列表两来源行走不同渲染组件（视觉形态不一致） | fixed | shell |
| BUG-571 | 入库丢弃组内 caption 首行：剧集内 N-1 条视频标题被压成筛选词/空 | fixed | engine |


## 历史欠账

登记册建立之前的修复提交（19 条 `fix` 无 `BUG-<编号>`）在
`docs/bugs/ARCHIVE-pre-registry.md` 逐条对账。
| BUG-572 | 兼容流 501：ffmpeg 解析依赖 LOCALAPPDATA env，被裁剪进程树找不到已装 ffmpeg | fixed | engine |
| BUG-573 | 剧集详情来源无视频数据：容器/编码未采集（ffprobe 可选降级），UI 未展示 | fixed | engine+shell |
| BUG-574 | 在传条目显示「不下载」+ 剧集详情任务态快照冻结：状态推导优先级错误 + 呈现面不同拍 | fixed | shell |
| BUG-575 | 大小读数 X MB / Y MB 列宽截断且双单位形态过肥：共享单位压缩 + 列宽核算 | fixed | shell |
| BUG-576 | 剧集详情返回按钮不在页面标题行最左侧、未用标题按钮标准（BUG-541/542 先例） | fixed | shell |
| BUG-577 | 已缓存 HEVC MOV 播放卡顿而部分视频不卡：播放模式（代理/冷转码/raw）呈现不可见，raw 可解性判定按 profile 粗粒度 | fixed | engine+shell |
| BUG-578 | 插件管理分散三处（设置→播放引擎 / Telegram 插件 / 关于），无统一插件管理入口（参考 FluxDown 单一组件页） | fixed | shell |
| BUG-579 | FFmpeg 基础配置面零落地而报告完成：ELT-T05/T06（设置 schema+持久化+失效重探+UI）未实施 | fixed | engine+shell |
| BUG-580 | 播放卡顿根因（无后台预烤，首播实时冷转码）+ deliver 误判 client_gone 秒删预烤；补 YouTube 式调试叠层 | fixed | engine+shell |
| BUG-581 | ffmpeg / yt-dlp 受管安装缺失（无 fluxdown 式点击安装→自动下载）；落点复用解析链第 4 位 OrigHub/bin | fixed | engine+shell |
| BUG-585 | TG 行「取消」与「删除」同端点（tg_control 把 cancel 映到 delete_task），取消=删记录→无法重试再开 | fixed | engine |
| BUG-582 | 播放卡顿复报：投递形态三因（live 簇供给/缓存逐出/高倍速降帧率），D1/D2 未落地；含运行产物过期风险 | closed | engine+shell |
| BUG-583 | yt-dlp 安装/下载期间页面卡顿（1s 轮询 benign，疑引擎 IPC/IO 争用；渲染机制见 BUG-588） | transferred | engine+shell |
| BUG-584 | 播放调试叠层升级为完整 YouTube Stats for Nerds（实时 fps/缓冲区间/供给速率/丢帧时间线/x-orig-stream 原值） | fixed | shell |
| BUG-586 | 引擎静默退出：daemon/tg 双端口下线、无错误日志、壳层无提示 | fixed | engine |
| BUG-590 | 同 hash 多源不共享转码代理（按条目 id 各存一份）⇒ 一源秒开一源冷转/挂死；代理与单飞键改挂内容 hash | fixed | engine |
| BUG-587 | shell 接口层无域边界：api/daemon.ts、api/tg.ts 神模块被各页面跨域直调，需按数据域强模块化 | closed | shell |
| BUG-588 | 裸 useStore() 整店订阅 ×10（含 MainLayout/TgPanel/SettingsPanel）：SSE 每拍差分触发整壳+整面板重渲染，数据无更新也重画全页卡死 | fixed | shell |
| BUG-589 | 交付链无守门：bin/ 产物陈旧无检测（壳内嵌 dist，dev 页生效≠应用生效），改动静默不达用户 | fixed | shell |
| BUG-598 | `/api/config` 无变更仍反复请求：被 refreshTgState 的 SSE onConnect + probeTg 退避环反复拉；daemon 无 config 变更 SSE 事件，前端只能探测兜底 | closed | shell+daemon |
| BUG-599 | 设置页底部「保存 / 恢复默认」无作用且破坏即时性：恢复默认只改本地 state、保存一次提交全部区块、默认值前端硬编码 | fixed | shell |
| BUG-600 | 数据库分离：媒体库/核心数据迁出 tg store.db、daemon TaskStore 移出 tg_data_dir、每插件独占数据 | closed | engine |
| BUG-601 | TG 完全剥离为独立插件项目：独立 build artifact + daemon 消 tg: 硬编码 + 前端 api/tg.ts→插件客户端工厂 + TgPanel 经 nav 描述符挂载 | closed | engine+shell |
| BUG-602 | 插件通用前端标准：manifest uiEntry/navDescriptor/uiKind + 宿主 PluginHost 通用容器 + 动态加载，前端零改动支持插件扩展 | closed | shell |
| BUG-603 | `/api/events` 与 `/api/config` 双接口请求爆炸（根因在服务端：daemon 两端点零字节断连 + 端口漂移/僵尸实例）；实测 16s 内 events 32 次、config 24 次 | fixed | engine+shell |
| BUG-604 | 剧集没有独立入口：只是文件树子项（诉求有设计文档但无 BUG 编号承接 ⇒ 任务丢失）；独立为第六个一级域 | fixed | shell |
| BUG-591 | 无可用启动入口：README 与真实入口（hub.py/hub.cmd）脱节，hub.cmd 无参只打 status 就退出，用户无从启动或验证 | fixed | build |
| BUG-592 | 拖到未缓存位置后画面卡在同一帧循环、进度条不更新（对不可 seek 位置反复写 currentTime 自激） | fixed | shell |
| BUG-593 | 剧集详情页在 1200×780 基准下排版不成立：竖版图组吃掉半屏，来源/剧集列表被推到折叠线以下 | fixed | shell |
| BUG-594 | TG 频道头部工具栏控件不统一：搜索框 h-7、返回列表 ghost/xs、频道名撑高行、监控状态多挂说明文字 | fixed | shell |
| BUG-595 | 批量入库只给自由输入框：列表名不能当标题、无法选已有标题、二次入库要重打（2026-11-02 复报后按规格重做：记忆/筛选/选择/新建/重命名/近似同名拦截） | fixed | shell |
| BUG-596 | 收集规则批量入库把多部作品并成一个剧集（series 959 实证 9+4+10=23），集号跨作品连续追加 | fixed | engine+shell |
| BUG-597 | 组内图片未挂到剧集：photoCount 恒为 0，图片入库后无人引用 | fixed | engine |
| BUG-605 | 剧集详情左栏：标题未独立（与封面同行 194px 宽）、竖版剧集图仅 110×196、右侧数据区 195×145 空白（框 1、2） | fixed | shell |
| BUG-606 | 「播放全部」90×32 挂在 Tab 行右端，与左侧 Tab 高 26 不匹配（框 3） | fixed | shell |
| BUG-607 | 剧集级动作组 5 键在左栏底部被 flex-wrap 折成 2 行（314×69），应在顶部右下角横向一致（框 5） | fixed | shell |
| BUG-608 | 右栏预览框渲染浏览图（poster/挂图）而非视频抽帧图，且不随主源切换（框 6） | fixed | engine+shell |
| BUG-609 | 右栏视频框右侧 481×28 之外 y147–250 全空，本集内容未填充其右侧（框 8、9） | fixed | shell |
| BUG-610 | 右栏详情标题渲染「剧名 + 派生集号」（妈妈我爱你 S1E1），应为入库标题（框 7） | fixed | shell |
| BUG-611 | 来源主版本行违反 §5.2 三段式：右上角挂两个跳转按钮 + 渲染「最高质量」徽标（框 10） | fixed | shell |
| BUG-612 | 选集行渲染来源数据（剧名 + 时长），集只应负责排序输出、显示「集」（框 4） | fixed | shell |
| BUG-613 | 剧集改名媒体库 + 新增收藏入口 + 详情五角星标记收藏（新需求） | fixed | engine+shell |
| BUG-614 | daemon 配置锁污染：`/api/config` `/api/downloads` `/api/activity` 三端点 5ms 内 panic 断连（`/health`、`/api/fs/dirs` 仍 200） | fixed | engine |
| BUG-615 | 源失效时把 431 字节错误页当成文件下完（「无限重试」经实证为误判） | fixed | engine |
| BUG-616 | 「播放全部」h32 与剧名 h24.75 不同高，撑高标题行并压到下方区块（图1-1） | fixed | shell |
| BUG-617 | Tab 行动作组按钮（28px）底边压住行分隔线，实测重叠 1.5px（图1-2） | fixed | shell |
| BUG-618 | 本集介绍位置错：在底部长条、标签与正文分居两处，应移到动作条下方「3」位置（图1-3） | fixed | shell |
| BUG-619 | 右栏预览框未用视频抽帧（误判「引擎无端点」），改用 lib/poster 抽帧并随主源切换（图1-4，supersede 608） | fixed | shell |
| BUG-620 | 选集行高 40px 与仅剩「第 N 集」的内容不匹配，整列表空隙过大（图1-5） | fixed | shell |
| BUG-621 | 剧集编辑按钮位置（「两颗编辑合并」为误读；实测已在图 2.1 位置，无需改动） | fixed | shell |
| BUG-622 | 右栏预览框偏小且框形 16:9 与竖版素材不符，画面只剩 133px 宽（图2.2） | fixed | shell |
| BUG-623 | 右栏按钮文案超 6 字规范（「在媒体库中查看该内容」9 字）（图2.3） | fixed | shell |
| BUG-624 | 分集「入库标题」本身即 TG 相册组数据：10 集 title 全同「妈妈我爱你 EP1-10」（图2.4） | fixed | engine |
| BUG-625 | 剧集需支持「特别影像」（PV / PT / 花絮）：设计稿已出（`docs/design/decisions/media-special-videos-design-2026-10-31.md`），待拍板方案与范围 | closed | engine+shell |
| BUG-626 | `/api/config` 每 30 秒被二进制插件探测阻塞 ~4s（前端请求堆叠的隐藏一半），改 stale-while-revalidate | fixed | engine |
| BUG-627 | APP 播放视频时崩溃且全机无痕迹（无 dmp / 无 panic / 无退出日志）⇒ 壳侧 panic+退出留痕 + 前端面包屑与「异常结束」回放 | fixed | shell |
| BUG-628 | 有的视频右栏「编辑本集」不显示：编辑入口长在条件渲染的 `episode-desc-zone` 里，剧集级介绍时整块消失 | fixed | shell |
| BUG-629 | 右栏预览图太大：固定 300 高推出的宽度在横版素材下占右栏 70%，改为宽度 ≤1/3、高 ≤300 | fixed | shell |
| BUG-630 | 剧集元信息「一项一行」：8 条事实占 143px，改为横向流式 chip（横屏下 2 行） | fixed | shell |
| BUG-631 | 剧集功能图标 24px 键 / 14px 图标且挤在 TAB 行右端：移到 TAB 上方独立一行并加大到 32/16 | fixed | shell |
| BUG-632 | TAG 标签排在类型说明之后（下方），改为图片右/下方、类型说明之上的横向布局 | fixed | shell |
| BUG-633 | 剧集编辑弹窗点击弹窗外即关闭，正在编辑的内容静默丢失 | fixed | shell |
| BUG-634 | 年份 / 集号输入框的数字上下箭头破坏布局，且年份默认空着 | fixed | shell |
| BUG-635 | 剧集头「标签」与「说明」上下颠倒（标签压住说明） | fixed | shell |
| BUG-636 | 播放页侧栏列表图标多余、收起按钮用箭头而非菜单图标 | fixed | shell |
| BUG-637 | 某集转码中途失败后永久不可播，界面上无任何状态与修复入口 | fixed | engine+shell |
| BUG-638 | 单列布局下横版封面按整宽 16:9 铺满主栏，图片框过大 | fixed | shell |
| BUG-639 | 详情页内容区无宽度上限，窗口越宽主栏越铺满（右栏预览框可把动作区挤成一字一行） | fixed | shell |
| BUG-640 | 来源面板：展开开关管到别人、底部「合并自…」是噪声、6 个动作挤成一行 | fixed | shell |
| BUG-641 | 本集介绍不限高，长文案把右栏布局顶穿 | fixed | shell |
| BUG-642 | 播放追上转码末端时「跳点循环」；用户要求到无缓存处直接进下一集 | fixed | shell |
| BUG-643 | 媒体库 `bakeMediaItem` / `resetMediaStream` 把 base 拼了两次，后台预烤从未生效 | fixed | shell |

| BUG-644 | BUG 修完即 fixed，用户从未逐条确认（漏验/漏记无兜底） | fixed | docs |
| BUG-645 | 更换主图只列有 poster 的分集，选不到想要的集与图 | fixed | shell |
| BUG-646 | TG 跳转因本地历史过老失败：定位只会翻页，不会按 id 回源 | fixed | engine+shell |
| BUG-647 | 横版主图在竖槽内不居中、空余无底色（两套几何随方向跳） | fixed | shell |
| BUG-648 | 本集介绍折起按钮带「…」前缀 | fixed | shell |
| BUG-649 | 筛选缺「完成」态：片子更新完了仍继续收新命中 | fixed | engine+shell |
| BUG-650 | 订阅分组默认折叠 | fixed | shell |
| BUG-651 | 频道头部「监控状态」文字标签未删 | fixed | shell |
| BUG-652 | 二进制探测 3s 超时 + 每 60s 重跑 ⇒ version 恒 null、0xc0000142 弹窗 | fixed | engine |
| BUG-653 | 转码失败是终态：只留红点、不自愈，同一命令重试永远同结果 | fixed | engine+shell |
| BUG-654 | daemon 启动被前端挂载扣为人质：HUB 开了 22s 后端才起（本体只要 0.3s） | fixed | shell+engine |
| BUG-655 | TG 下载中断后从零重来：确定性 .part 续传载体 + Drop 保留半成品 + 按连续前缀偏移续拉 | fixed | engine |
| BUG-656 | 跳集点击后不是缓冲转圈而是「暂停在开头」：冷流不发 waiting+autoPlay 不自愈+冷流窗口落点不可达 | fixed | shell |
| BUG-657 | 前跳/后跳 ±10s 盲猜：多段跳过（截取式）+ 进度条位置帧预览可行性已析（B 期帧图预览已落地，A 期后端+前端+CDP 验收已完成） | fixed | engine+shell |
| BUG-658 | 冷集跳过窗口锚定在换集路径上从未生效（换档 effect sameStreamTarget 早退 + 656 A4 热夹具假阳性）：挂载期冷/热裁决 effect 修复 | fixed | shell |
| BUG-659 | verify_playback_642 三处断言依赖代理烤态 / 采样时点（C2a isBuffering 闪烁 + 3.6s 擦边错过文案 / C6 冷态 2.5s）：钉住 isBuffering + C2a/C6 改为轮询 | fixed | verify |
| BUG-660 | sidecar 子进程缺 CREATE_NO_WINDOW ⇒ 每次探测新开一个终端标签，重启后堆满一屏 | fixed | engine |
| BUG-661 | 竖屏视频左贴边、右侧 676px 纯黑（应左右对称居中）；实测与仓库代码/构建 CSS 不一致 | fixed | shell |
| BUG-662 | 引擎死了没人管：无运行期自愈、无重启入口、状态与日志路径单点依赖 daemon | closed | engine+shell |
| BUG-663 | 遗留 OrigHubDaemonWatchdog 计划任务指向错误目录，每分钟报错且构成第二个进程所有者 | fixed | engine |
| BUG-664 | 本集详情卡四项：标题行未横跨整卡 / 视频图未居中 / 编辑本集独占一行 / 来源跳转折叠态常驻 | fixed | shell |
| BUG-665 | 搜索结果视图头部无主体（整条空白 + 裸计数 + 清除）、同一计数两处输出、清除入口三颗（原生 ✕ / 11px 文本 x / 头部清除） | fixed | shell |
| BUG-666 | 弹窗点击遮罩即关闭（缓存入库为报障实例），全仓 21 处，其中 19 处无 Esc | fixed | shell |
| BUG-667 | 搜索结果气泡下方悬浮「播放」：搜索清单不该承载播放（二报后整颗删除，含专用通路与指向它的失败文案） | fixed | shell |
| BUG-668 | 收集规则行两颗 36×36 常驻字形钮占行宽 29%，规则名被挤到约 3 个汉字 | fixed | shell |
| BUG-669 | 跳转落点错在「TG 消息流」而非「库内记录」：已入库旧数据必然跳不过去，且反向无「在库中查看」出口 | transferred | engine+shell |
| BUG-670 | 过滤视图下顶部搜索框是死的：输入有文字、查询照发、界面无反应（渲染分支与 effect 双重守卫，无任何提示） | fixed | shell |
| BUG-671 | 引擎无法常驻：随壳退出而死、`/health` 无身份、无「重启引擎」入口（常驻后换引擎无路可走） | fixed | engine+shell |
| BUG-672 | 「应用下载目录（会停止当前任务）」：文案声称的后果从未实现，真实中断是 orig-tg 全量搬库 | fixed | engine+shell |
| BUG-673 | 搜索结果按消息而非内容单元归类：相册混排图片+视频时左侧只显示单一类型，缓存入库只入队一张 | fixed | engine+shell |
| BUG-674 | JSX 子节点写了裸块注释：整段 BUG-656 说明被当文本渲染到播放页上（tsc / vite build 全绿） | fixed | shell |
| BUG-675 | 第三栏来源区备用源整行动作常驻：折叠态也挂着「切为主版本 / 移除」，BUG-664 C4 的判据只数了两颗跳转钮 | fixed | shell |
| BUG-676 | 多集播放改为「多选播放」：标题行主按钮从「播放全部」换成「选择序列」，只播选中集 | fixed | shell |
| BUG-677 | 「更换主图」挂在外部动作行：改图的受体是那张图，按钮却在图外 | fixed | shell |
| BUG-678 | 本集标题行 `7:06 · TG · #1587`：时长归播放栏、编号删、来源改徽标 | fixed | shell |
| BUG-679 | TG 插件挂掉后没有重启入口、也没有常驻状态监控，任务读作「全丢」 | fixed | engine+shell |
| BUG-680 | 三套「路径」语义重叠：重设计为「下载落点（下载模块）/ 导入目录（媒体库）/ 库根（派生值）」，受管目录概念取消 | closed | engine+shell |
| BUG-681 | 顶栏按钮没按模块职责重划：归属已裁定（新建剧集归剧集域、导出与标签管理归媒体库、全局顶栏不留模块私有动作） | fixed | shell |
| BUG-682 | 底栏跨模块开弹窗：入库流水线是 TG 面板却挂在全局层；连接状态点不可点、看不到插件与 daemon | fixed | shell |
| BUG-683 | 媒体库全 NG（总档）：328 个面按区域清零，其中 61 行已判 NG（子档 686/687/690/666） | closed | shell |
| BUG-684 | 设置全 NG（总档）：55 个面按区域清零，其中 14 行已判 NG（子档 688/690） | closed | shell |
| BUG-685 | TG 插件全 NG（总档）：163 个面按区域清零，其中 38 行已判 NG（子档 682） | closed | shell |
| BUG-686 | 五个零挂载文件仍占着 43 个入口：台账里的幽灵面（tsc / vite 全绿） | fixed | shell |
| BUG-687 | 主源与备用源共用 7 个 testid：展开后同一身份两个元素，验收只能命中主源 | fixed | shell |
| BUG-688 | 引擎是 service 型插件，状态与重启动作却挂在「关于」而非「插件管理」 | fixed | shell |
| BUG-689 | 字号标准自相矛盾：10/11px 一处判「一律不合格」、一处允许「微标签」，438 处无法判定 | closed | docs |
| BUG-690 | 受管目录两份实现：两处入口全删、概念取消（读范围改为自动登记），能力由「导入目录」承接 | closed | shell |
| BUG-691 | 同文件内重复 testid 19 处：12 处没有裁定是「互斥分支」还是「漂移」 | fixed | shell |
| BUG-692 | 构建不更新 `bin/`：`tauri build` 只写 target/release，用户双击的是 1.5 小时前的 exe ⇒「bin 下没有任何修复」 | fixed | build |
| BUG-693 | 上移 / 下移 = 集号 ±1（断层落号、有占用才对调），边界置灰 | fixed | shell |
| BUG-694 | 多选播放移到 Tab 行右端；Tab 另立标准（`docs/standards/tabs.md`），不复用按钮标准 | fixed | shell |
| BUG-695 | 封面槽随主图方向换形：横图整宽 16:9（用图自身比例），不再塞进 9:16 竖槽 | fixed | shell |
| BUG-696 | 选集行没有时间：分集行补时长（BUG-612 的时长部分 supersede） | fixed | shell |
| BUG-697 | 播放状态灯四档（可直接播放 / 处理中 / 出问题 / 待处理），替代单颗红点 | fixed | shell |
| BUG-698 | 缓存入库弹窗：主按钮文案不得来自标题（≤6 字），溢出源全部封住 | fixed | shell |
| BUG-699 | 收集规则 √/× 紧凑化：36→28px，Unicode 字形换 lucide | fixed | shell |
| BUG-700 | 顶栏按域重新划分：逐域一张表、零继承；监控入口搬回 TG 域 | fixed | shell |
| BUG-701 | 底栏不再开模块模态：入库三档改上部右侧浮层；连接状态点可点出插件/引擎三档 | fixed | shell |
| BUG-702 | 合并按 hash 判同一集 ⇒ 1~7 与 1~2 合并出 1~9，同集号被续编成 8、9 | fixed | engine |
| BUG-703 | 入库去重只认「聊天+消息号」⇒ 同一份内容换条消息再入库就重下（已修：同集同内容收敛 + 库级清理入口） | fixed | engine+shell |
| BUG-704 | 媒体库没有「整理」——标题/图片/信息/路径无统一标准，也不能一键规范化 | fixed | engine+shell |
| BUG-705 | 收集规则打错字无法修改 —— 行内只有「完成/删除」，后端没有更新端点 | fixed | engine+shell |
| BUG-706 | 下载前判不了重 ⇒ 同一张图被完整下载 18 次（TG 文件 id 没被用上） | fixed | engine |
| BUG-707 | daemon 启动流程两处错 —— 先扫 64 个死端口白等 20s，且前端在它起来之前就发请求 | fixed | shell |
| BUG-708 | 监控频道入口回退：定案的「root 标题右槽」被搬回左栏第三节（fd531fb 自己改的） | fixed | shell |
| BUG-709 | 更换主图把「集」当候选图，且没有「每一集各自的主图」（只有剧集级 cover_item_id） | fixed | engine+shell |
| BUG-710 | 转码失败无限重试、原因看不见，而播放被 stream-first 绑死无降级 | fixed | engine+shell |
| BUG-711 | 文件完整性无法确认 —— sha256 只发事件不落库，完成判据只看块写完 | fixed | engine |
| BUG-712 | 续传单测恒红 —— 非空 `.part` 被 Drop 当空文件删掉，续传偏移恒 0 | fixed | engine |
| BUG-713 | 换图必失败 —— 后端只收「本剧分集条目」，候选里的其他剧集/管理路径图全被拒 | fixed | engine+shell |
| BUG-714 | 硬编码器「探测到」≠「能用」—— nvenc API 版本不够，所有转码 0 字节 | fixed | engine |
| BUG-715 | 降级绕过唯一真源 —— decodeHealth 预算不重置，转码失败被误报成「浏览器解不了 HEVC」 | fixed | shell |
| BUG-716 | 设计写着「硬解失败回落软解重试一次」，而 `fallback()` 零生产调用点 | fixed | engine |
| BUG-717 | 换图候选把「其他剧集（不分类）」与「管理路径」拆成两层 —— 二者本是一类 | fixed | shell |
| BUG-718 | 多选播放按钮与 Tab 不同款（实心绿、高度与基线不齐） | fixed | shell |
| BUG-719 | 转码失败徽标挤在标题行里 —— ffmpeg 原文一长就把标题行撑成两行 | fixed | shell |
| BUG-720 | 改集号撞号被「对调」—— 系统替用户改了他没编辑的那一条（撞号应拒绝并 409） | fixed | engine+shell |
| BUG-721 | 播放页分集列表没有「可播放状态」—— 同一事实两个出口两个答案 | fixed | shell |
| BUG-722 | 画中画小窗与播放器生命周期脱钩 —— 关播放页后留孤儿小窗、点返回回不来、两路音轨 | fixed | shell |
| BUG-723 | 关闭播放页就结束画中画 —— 小窗唯一的用途被取消了 | fixed | shell |
| BUG-724 | 播放状态「看不见」—— 一颗 6px 圆点不构成状态（播放页右上角当前集转码/播放态芯片，与列表同判据） | fixed | shell |
| BUG-725 | 多选播放进入多选态默认空选 | fixed | shell |
| BUG-726 | 频道内「纯链接」消息根本不显示 —— 无附件被当成「不是内容」 | fixed | engine+shell |
| BUG-727 | 搜索命中展开详情右侧空出一条 —— 聊天流的 88% 上限被搬进独占一行的详情 | fixed | shell |
| BUG-728 | 媒体库过滤实现不对 —— 输入框在内容区，且只有「标签」一档 | fixed | shell |
| BUG-729 | 「整理本剧集」的归并规则是事实错误 —— 没有任何数据源说那些集是错的 | fixed | engine |
| BUG-730 | 换主图「其他图片」层显示全库所有图片（标签像集），且大量卡片点不动 | fixed | engine+shell |
| BUG-731 | 画中画小窗进度条与 APP 进度条不同分母（1:20/5:25 vs 0:40/0:42） | fixed | shell |
| BUG-732 | 右栏缓存/状态过小、缺档、且「出问题」没有处置出口 | fixed | shell |
| BUG-733 | 画中画模式下画面/背景被拉伸，形状被改变 | fixed | shell |
| BUG-734 | 媒体库卡片不显示「剧集里选中的那张图」 | fixed | shell |
| BUG-735 | TG 查询/筛选缺内容浏览，图与视频框小到无法观看 | fixed | shell |
| BUG-736 | 启动期间「中间一个框、四周一片黑」 | fixed | shell |
| BUG-737 | 合并剧集提示「全是删除」，而合并逻辑不删任何内容 | fixed | shell |
| BUG-738 | 单集多源无法拆出为独立集（备用源缺「拆出为新集」出口） | fixed | shell |
| BUG-739 | 本集图组混入视频原始帧且点击灯箱错位一帧 | fixed | shell |
| BUG-740 | 回溯日期输入占位符本地化不一致（yyyy/mm/日 英中混排） | fixed | shell |
| BUG-741 | 媒体库详情视频框缺「清除主图」入口，人定主图无法取消 | fixed | shell |
| BUG-742 | 媒体库浏览墙（剧集卡/内容卡）竖版封面被 object-cover 裁切变形 | fixed | shell |
| BUG-743 | 雪碧图/帧图服务跳帧（纠正作用域：核心目的已由 BUG-657B 实现，编辑器痛点并入 BUG-753） | closed | shell |
| BUG-744 | 下载中 TG 选中任务无法取消（取消闸 isCacheActive 对 TG 口径过窄） | fixed | shell |
| BUG-745 | 下载「去媒体库查看」无法跳正确详情页（ref 契约写入/读取漂移） | fixed | shell |
| BUG-746 | 入库流水线插件通用化（底栏浮层改插件枚举，去硬编码三档） | fixed | shell |
| BUG-747 | 媒体库集序被弄乱：整理按内容集号重排槽位（非破坏性，严格判据） | fixed | shell+engine |
| BUG-748 | 关于页展示插件与引擎状态（复用 /api/activity.sources） | fixed | shell |
| BUG-749 | 插件管理按插件划分+安装钮（开关只切 enabled，状态只读在关于） | fixed | shell |
| BUG-750 | ffmpeg 硬解探测一次缓存而非每次探测（探调用点） | fixed | engine |
| BUG-751 | 视频大小/码流优化（预览帧已设上限并取证；原视频转码转 BUG-754） | fixed | engine+shell |
| BUG-752 | 调试面板折叠+限高（底栏上方弹出，不压顶栏） | fixed | shell |
| BUG-753 | 跳过区间按播放来源存 + 时长标尺/分:秒读数（per-(episode,item) 根治） | fixed | shell+engine |
| BUG-754 | 格式转换插件（原视频转码 + ffmpeg 检查门禁，参考 3FUI，产物为新条目） | fixed | engine+shell |
| BUG-755 | 导航分组「采集插件」改名「插件」并由单插件状态解绑（分组常显） | fixed | shell |
| BUG-756 | 格式转换页 IA 颠倒：设置为主、转换被淹没（核心是转换不是设置） | fixed | shell |
| BUG-757 | 硬件编/解双头控制：设置开关作用域不透明（仅播放泵）+ 批转码不继承硬解 | fixed | shell+engine |
| BUG-758 | 转码推导缺失：最佳配置推荐 + 转后体积/码率预估（采样试编码） | closed | engine+shell |
| BUG-759 | 转码队列名不副实：无并发调度、无 ETA、无媒体库直转、选择器简陋 | fixed | engine+shell |
| BUG-760 | ffmpeg 状态卡常驻噪音：就绪不该占卡，未就绪未走 TG 同款处置框 | closed | shell |
| BUG-761 | 架构债：转码作业落在 orig-tg 内违反 BUG-600 定稿（越界/命名摇摆/重复治理/易失队列） | closed | engine |
| BUG-762 | 「可直接播放」词越权：芯片只知字节在盘，冒充播放能力（词改「已缓存」） | fixed | shell |
| BUG-763 | 转码子系统以轮询端点 GET /jobs + GET /queue 违反 data-refresh A/B 裁定（重复请求） | closed | engine+shell |
| BUG-764 | 格式转换绕过插件路径：orig-tg 自建轮询端点+独立面板+自管队列，未走 §1.6 插件数据供给与共享行渲染 | closed | engine+shell |
| BUG-765 | 收集规则行 +N 徽标与 hover 动作层重叠（徽标未让位） | fixed | shell |
| BUG-766 | 入库编号三方案缺失（追加/从1覆盖/自定义起始号）＋第二季归属与弹窗编号区评估 | fixed | engine+shell |
| BUG-767 | 订阅分组被收集规则推出视口（左栏改两段式：规则自滚、分组底部占位） | fixed | shell |
| BUG-768 | 样式统一化未完成：收集行缺缩略图/详情留白；**动作集按「面」分层**（入库面零播放、浏览面带播放） | fixed | shell |
| BUG-769 | 链接卡片第 4 套缩略渲染并入 TgThumb；缺直接入库按钮（待接线） | transferred | shell |
| BUG-770 | 底栏流水线三档状态被 BUG-746 连带撤除；恢复三档＋监控频道数/有无更新补充行 | closed | shell |
| BUG-771 | 编排动作违反常识：同一「放进另一部剧」四种落位语义（#3 顺延/#4 409 vs #1/#2/#5 归并）；缺源级移动到指定集；拆分无目的地（B 已落地并按用户 2026-11-07 裁定**替换**掉 C 的「拆到已有剧集」分支：源级「移到指定集」单源+批量入口；A/D 未做） | transferred | engine+shell |
| BUG-772 | 下载锁只在 Drop 释放：进程被杀 ⇒ 锁残留，24h 内该消息永远 already in progress，中断无法恢复 | fixed | engine |
| BUG-773 | 全部暂停/开始只覆盖引擎行：TG 入库行不在 downloads，activeCount 不计 ⇒ 形同虚设 | fixed | shell |
| BUG-774 | 清空按钮条件渲染：仅已完成档一处显示、右槽布局跳动、ghost 样式脱离按钮组 | fixed | shell |
| BUG-775 | 入库编号实测有效（248 实证 S1E8）：混编组弹窗不标注类型/挂图预期，9 行只编 1 行致「参数无效」观感 | fixed | shell |
| BUG-776 | 入库行速度/剩余双横线：progress 读数依赖链脆弱 + 任务级剩余无数据源，恒「—」无原因标注 | fixed | shell |
| BUG-777 | TgPanel cacheRev 驱动全量回拉 cache/tasks：活跃期 1 req/s，违反 data-refresh §0.2/§0.3（第五处同型残留） | fixed | shell |
| BUG-778 | 跳过区间编辑器「输入/拖拽不持久」：EpisodeEditPanel 陈旧闭包 clobber，每次键入/拖拽被还原成初始值（形同虚设） | fixed | shell |
| BUG-779 | 视频播放窗口文本可被鼠标选中（影响观看）：MediaViewer 根容器缺 user-select 约束，加 select-none 级联全窗 | fixed | shell |
| BUG-780 | ffmpeg 后台无限调起导致系统崩溃：transcode_slots 闸门只覆盖 persist=true 补完型，锚点直播流/雪碧图裸 spawn 无上限，叠加 BUG-122 解不动源反复触发 | closed | engine |
| BUG-781 | 播放页返回行右端常驻「已缓存」标签（红框区域禁止存在项目）：芯片改为仅 processing 渲染 | fixed | shell |
| BUG-782 | 详情栏本集预览框底部圆角被「更换本集主图」黑条压断＋框尺寸随素材方向变（应定尺、横版居中） | fixed | shell |
| BUG-783 | 「已缓存」说假话：字节在盘即标已缓存，实际播放卡顿；判据须含可直放性（推翻 BUG-762 结论） | fixed | engine+shell |
| BUG-784 | 进度条位置帧预览雪碧图竖版被压成 16:9（tile 写死 160×90 强制拉伸）；tile 改按素材宽高比推出 + 旧产物 v2 失效 | fixed | engine+shell |
| BUG-785 | 编辑集号保存失败（资料库服务不可达/Failed to fetch）：引擎重启窗口内的一次网络失败即作废整次编辑；`request()` 加网络层重试 | fixed | shell |
| BUG-786 | 合并播放向前落点卡段头等缓存（BUG-491 阶段1 限制）：落点不可达即 `?t=` 深位起转，点击直跳正确位置 | fixed | shell |
| BUG-787 | PV/PT/花絮类视频入库需求：入库弹窗与详情展示需设计评估（待拍板再实现） | closed | shell+engine |
| BUG-788 | 「正在优化视频」播放态是全黑区+居中黑框卡片，影响观感（应为画面打底+加载/文字） | fixed | shell |
| BUG-789 | 点击「待优化」集后切换到「已缓存」集无法播放、卡死（readiness/src 生命周期） | fixed | shell |
| BUG-790 | 选集列表第 4 集没有状态点：这是什么状态？（空白档不可判读） | fixed | shell |
| BUG-791 | 跳过区间编辑器「默认全部时间段」与「缩小段」逻辑相反 → 拍板改成**播放区间**语义（全选=全播、零行=整集跳过；存储仍写 skipSegments，补集换算） | fixed | shell |
| BUG-792 | 跳过区间选点是盲选：需显示这一帧画面 / 视频内容浏览 | closed | shell |
| BUG-793 | 底栏速度槽「-排队中」双状态；「已下载 8」与下载总览「0/9」不一致 | fixed | shell |
| BUG-794 | 设置页违规显示状态；「下载引擎 / TG 入库」分列违反统一下载管理 | fixed | shell |
| BUG-795 | 视频之间多次切换（含待优化）后所有视频无法播放（BUG-789 复发升级） | fixed | shell |
| BUG-796 | 加载提示「加载+文字+文字」：多余小字违反明确需求的强制禁止项 | fixed | shell |
| BUG-797 | 「更换本集主图」与「更换主图」两颗按钮样式不一致（基准＝「更换主图」全宽黑条） | fixed | shell |
| BUG-798 | 两颗「更换主图」按钮改为光标进入图才显示（默认不显示） | fixed | shell |
| BUG-799 | 无播放时后台 ffmpeg 脱管、野线程爆炸，杀掉后自动再启动（系统卡死，止血） | transferred | engine |
| BUG-800 | 媒体库详情页固定宽度居中，窗口改变时不适配（其余模块均 100% 宽度） | fixed | shell |
| BUG-801 | 支持第三方 resolver 插件安装 / 制定 OrigHub 自己的插件标准 | fixed | engine+shell |
| BUG-802 | 界面/引擎构建号不一致的口径错位（编译期烙印被误读为契约不一致，非插件位置问题） | fixed | shell+engine |
| BUG-803 | 职责越权：媒体库与 ffmpeg 挂在 TG 插件进程下（结构性剥离的落地触发器） | fixed | engine |
| BUG-804 | 定策项不得只给编号：引用即自带材料（规则违反） | fixed | docs |
| BUG-805 | 剥离批次 1：媒体库 store 与 /api/media/* 路由归属迁出 orig-tg | fixed | engine |
| BUG-806 | GitHub 加速能力：provides=["resolver"] 扩展点（承接 BUG-801 裁定 ②） | fixed | engine |
| BUG-807 | 剥离批次 2：ffmpeg 所有权归 daemon 媒体服务 + 前端 apiBase / TgPanel 收口 | fixed | engine+shell |
| BUG-808 | 插件标准 P1/P2 实现批次：plugins.toml + .ohplug install/uninstall | fixed | engine+shell |
| BUG-809 | 插件管理 UI：本地 .ohplug 导入入口（承接 BUG-808 影响面） | fixed | shell |
| BUG-810 | 错集多源归并遗漏——同一作品裂成多部剧（转换产物按 `item:{id}` 自建垃圾剧） | fixed | engine |
| BUG-811 | git-bug 正文必须自包含：对策完成须回填对策内容（关闭须用户按编号确认） | fixed | process |
| BUG-812 | 孤儿 ffmpeg 未被回收（退出 / 非退出两种情形，Job Object 修复） | closed | engine |
| BUG-813 | 缓存状态误报 —— streamReady 缺失即冒称「已缓存」（门控旁路） | fixed | shell |
| BUG-814 | 跳过区间「逻辑反转」报障 —— 真因是「跳过区间」与「全选＝全播」两套心智模型同处一控件，已由 BUG-791 拍板改为播放区间语义 | fixed | shell |
| BUG-815 | 缓存不可观测 —— 看不到缓存哪个/多少/是否缓存，待优化播放卡死 | fixed | shell |
| BUG-816 | BUG-812 孤儿 ffmpeg 修复仅 Windows 生效 —— 非 Windows 无父死回收 | fixed | engine |
| BUG-817 | 合并连播时间显示「当前 > 总时长」—— 时间轴分子/分母轴不一致（跳过区间导致） | fixed | shell |
| BUG-818 | 已缓存↔待优化无规则乱跳 + 已缓存条目自行「丢失」—— 引擎判定失败被当事实翻转（stream_ready 二元 stat / Unknown 压成 has_bytes=false），presence oracle（last-known TTL30s）根治 + 前端迟滞防御纵深 | fixed | engine |
| BUG-819 | ffmpeg 无限重烤/野进程——断连裁定杀烤制（BUG-799 persist 路径接替）+ 收容 Job 类常量 7≠9 与结构体双错从未生效 + 预算 thrash（2GiB 装不下一部剧）+ 全程静默无日志；断连续烤/Job 双修/15min 驻留守卫/20GiB 预算/留痕 | closed | engine |
| BUG-820 | 状态监测无可发现入口（调试面板只有 D 键/右键）+ 播放侧 ffmpeg（预烤/实时流）不进任何注册表无端点——「转码在转哪个」无处可看；工具栏 ⓘ「播放统计」按钮 + 引擎 `GET /api/media/transcode/active`（RAII 注册/注销）+ 面板「转码活动」区块（标题/烤制|实时/锚点/倍速/年龄） | closed | shell+engine |
| BUG-821 | 下载引擎 统合清理（合并 54 个重叠 open 缺陷） | closed | engine |
| BUG-822 | TG 统合清理（合并 27 个重叠 open 缺陷） | closed | engine |
| BUG-823 | 播放 统合清理（合并 21 个重叠 open 缺陷） | closed | shell |
| BUG-824 | 全量 open 缺陷统合台账（76 项 · 按域分组 · 唯一索引入口） | closed | engine |
| BUG-825 | UI 统合清理（合并 6 个重叠 open 缺陷） | closed | shell |
| BUG-826 | 配置 统合清理（合并 5 个重叠 open 缺陷） | closed | engine |
| BUG-827 | 剧集 统合清理（合并 16 个重叠 open 缺陷） | closed | shell |
| BUG-828 | 契约 统合清理（合并 1 个重叠 open 缺陷） | closed | engine |
| BUG-829 | 插件 统合清理（合并 4 个重叠 open 缺陷） | closed | engine |
| BUG-830 | 数据 统合清理（合并 1 个重叠 open 缺陷） | closed | engine |
| BUG-831 | i18n 统合清理（合并 2 个重叠 open 缺陷） | closed | shell |
| BUG-832 | 搜索 统合清理（合并 3 个重叠 open 缺陷） | closed | shell |
| BUG-833 | (未归类) 统合清理（合并 40 个重叠 open 缺陷） | closed | shell |
| BUG-834 | 进入播放页未起播即刷屏 stream?probe=1（2.5s 无限轮询 + 多真源并发） | fixed | shell |
| BUG-835 | 播放页统一渲染未完成——从视频点击进入仍在底部留剧情介绍位 | fixed | shell |
| BUG-836 | 播放页缺状态底栏（播放文件位置 / 缓存进度 / 缓存文件） | fixed | shell |
| BUG-837 | 视频整段放完仍显示「待缓存/未缓存」——播放路径零痕迹、状态字段从未写入 | fixed | engine |
| BUG-838 | 后端未下发转码代理 / 缓存文件路径，状态底栏无法显示「正在播放的文件」 | fixed | engine |
| BUG-839 | git-bug 站内跳转把 host:port 写进数据，端口漂移后 420 条链接全失效 | fixed | docs |
| BUG-840 | md ↔ git-bug 迁移未完成——4 档无实体、追踪行断链、同步工具端口写死 | fixed | docs |
| BUG-841 | 剧集域 S2 脚本 verify_series_detail_633 7 项红——断言未跟上 BUG-695/675/710/800 四次裁定（无一是产品回归），已改语义级判据 + 6 条变异自检 + 跑批入口 | fixed | shell |
| BUG-842 | 剧集域另有 4 个 S2 脚本不可用——失效夹具（series 5）/ 已删 testid（episode-slot）/ 未起隔离栈（18761） | fixed | shell |
| BUG-843 | cdp.cjs goto 对首次整页加载有 30s 硬超时——同脚本重跑即过，S2 门禁被环境瞬态污染（判据改为「页面可用」+ 就绪窗口 60s 可配置 + DOM 探针诊断，17/17 含两条反向变异） | fixed | shell |
| BUG-844 | 播放下一集等待久——预烤调度下沉引擎：一次播放窗口声明 + 优先级队列 + 播放中预留 1 槽 + 拒绝态可见（28/28 真实栈验收，含 3 条反向变异） | fixed | engine+shell |
| BUG-845 | 验收脚本把 orig-tg 当媒体域宿主并硬编码端口——端口必须取启动时登记真源（`/api/config.port` + `plugins[tg].port` + `daemon.endpoint`，会顺延）；已修公共库端点解析与 4 条播放域脚本零硬编码（19/19 含 3 条反向变异），余 `/raw` 语义断言与 2 条夹具端点待拍板；不在 GATE，不阻塞交付 | fixed | shell |
| BUG-846 | 播放选源用静态 codec 矩阵把 HEVC 一律判死，与本机运行时硬件解码能力相悖（headful Edge 156 实测 item 2198 `/raw` 1920×1080 首帧 429ms、1x/2x/4x 零丢帧；headless `--disable-gpu` 才是假阴性）；引擎对原生可播的 H.264 条目也照烤永不消费的代理；`raw` 与已烤代理静态直投无性能差，冷转码 47× 吞吐差；本档只登记事实，处置待拍板 | closed | engine+shell |
| BUG-847 | 入库后需「可播性归一化」而非统一重编码：headful Edge 实测 9 种格式（1x 全零丢帧、格式不是瓶颈；预烤代理首帧 552ms/4x 丢 50%/IO 892% 最差）；MPEG-TS 条目 488 `-c copy` remux 0.18s 逐帧无损即可播，重编码 41.6× 耗时；全库 403 条有字节/26.17h/45.98GiB，统一 H.264 需 2.2h@3槽 + 画质降 5.6 倍，remux 全库仅 167s；WASM 结论更正为「编译进 WASM 的解码器只能软解，硬解入口是 WebCodecs/`<video>`」 | closed | engine+shell |
| BUG-848 | 插件前端「共通页面模板」已拍板两次却零实现——2026-10-30 裁定 P1 的 TemplateRenderer/四布局/动态导航全仓 0 命中，转码页自写样式且引用未定义 token `bg-surface-0/1`；与 BUG-604 同型的任务丢失，承接页面壳 + 渲染器代码实体与首消费者验收 | fixed | shell |
| BUG-849 | 转码页样式与下载页不同款（13 处不一致 + 私有 JobRow/Field + 裸 button）、配置与任务流混页——需按 BUG-848 共通模板重设计，设置单独拆到设置页 plugins 分区（不新增一级导航），端点契约不变；v4 §3.14「全部在 transcode-panel 内」已撤回 | closed | shell |
| BUG-850 | 「压缩存储 + 播放时解压传输 + 分片」实测否决：已编码视频二次压缩 ratio 0.9639–1.0043（净荷 0/负，rawvideo 对照 0.0469），解压吞吐 390–768 MB/s 非瓶颈但破坏 `/raw` 的 seek/Range 字节契约；全仓无 HLS/MSE/分片索引，单文件假设与跳过区间时间域语义不可破。采纳有效内核：新增可配置「关键帧间隔 / +faststart」作为可寻址粒度 | closed | engine+shell |
| BUG-851 | 剧集合集专有格式 .ohc（多短视频打包单文件、零转码切片 + 逐段 byte-range 播放）；T1 打包器 / T2 端点 / T4 段直出 / T5 UI 半部均已落地，默认不自动触发、剧集详情手动打包；界面存留待用户 dev/bin 验证 | closed | engine+shell |
| BUG-852 | 选中未入传输队的入库任务无法取消——daemon `actions_for` 对 cache `queued`/`running` 错误返回空动作，与引擎 `CANCELLABLE_STATES` 真源冲突；已对齐暴露 Cancel，并修正把错误行为锁成不变量的测试断言 | fixed | engine+shell |
| BUG-853 | 归零全量单测挂死：`urgent_item_jumps_the_queue_when_a_slot_frees` 硬编码占 3 槽与 BUG-780 容量钳 2 冲突（第三个 blocker 永不获准），且挂死进程锁 exe 致后续编译 LNK1104；测试改按 bake_capacity() 实际容量铺满 | fixed | engine |
| BUG-854 | 剧集整理默认模板 `{ext}` 缺分隔点——真栈落盘成 `S01E01mp4`（无扩展名）、预设 label 与产物不符；引擎两处默认值 + 三条预设 + 向导 i18n 预填值补 `.` 并加渲染断言 | fixed | engine+shell |
| BUG-855 | `/api/plugin/:id/*` 数据代理未实现——声明式插件页四布局可渲染但 dataSource 恒 404，daemon 侧该前缀路由数为 0；缺的是「插件服务寻址契约」（plugin.toml 无 port 字段），先定契约再实现代理 | fixed | engine |
| BUG-856 | 插件注册表 `plugins.toml` 解析失败被 `unwrap_or_default()` 吞成空表，界面把「读不出来」呈现成「插件不存在」；需区分缺失/解析失败/读取失败三态并直出原因 | fixed | engine |
| BUG-857 | `check_ui_entries.py` 存量 109 个未登记 testid ⇒ 门禁长期红形同失效（BUG-604 同型防护失效）；本次只压平自身 delta，存量待一次性清零 | fixed | shell |
| BUG-858 | 前端改动只验 vite(5180) 未重打壳 ⇒ `bin/orig-hub.exe` 停在 2026-11-07 产物、用户看到「完全没有更新」；`deliver.sh`/`check-delivery.py` 一次未跑（BUG-589 同型再犯） | fixed | shell |
| BUG-859 | 文件管理域越权：内容区整体是媒体库（`FilesPanel` 只渲染 `MediaLibraryPanel`），标题栏动作是媒体库的（导入目录/导出/标签管理/重复内容，testid 前缀 `media-`），数据源只有 `media_item` ⇒ zip/exe/pdf 不可见；用户裁定「文件管理不应有任何其他模块信息」 | fixed | shell |
| BUG-863 | 侧栏「媒体库」在代码里叫 `series`：同一域三个名字（label / view id / 目录），新增「媒体库」概念的人找不到它 | transferred | shell |
| BUG-864 | 下载域主动读写 TG 域（`getCacheTaskItems` 读明细 / `enqueueCacheTask` 下发缓存）——方向是「下载域→插件」，不在用户允许的「插件回调」内 | transferred | shell |
| BUG-860 | 顶部搜索框「叠影」：模板 `Input` 自带 `border + bg-surface`，`ClearableInput` 外层容器又画一层 `border + bg-surface-2/40` ⇒ 框里套框（CDP 实测内层比外层上下各内缩 1px） | fixed | shell |
| BUG-861 | TG 收集规则的「+N 条规则 ▾」K 折叠在节内可滚动之后已多余（`FILTER_FOLD_K=8` 的理由「首屏预算」不再成立） | fixed | shell |
| BUG-862 | 「导入本地目录」弹窗挂着 正片/PV/PT/花絮 内容类型：剧集域维度被塞进库级入库动作（正确落点是条目编辑），三处越权叠加 | fixed | shell |
| BUG-865 | 边界门禁只数「路由条数 + ffmpeg 行数」，不数媒体库 store 归属 ⇒ `orig-tg/main.rs:208` 仍 `Store::open` 也判 PASS，803/805 因此假绿 | fixed | engine |
| BUG-866 | 播放卡顿：代理已就绪的集仍被锁 1x 并请求 `?speed=` 实时转码；HEVC 集（165/510）被白名单强行赶进转码路 | fixed | shell |
| BUG-867 | 重复入库同集号被排到尾部累加（EP8-14）而非并入主源/次源（×2）：Append 内核撞号只退尾部不并入；caption 无集号时不看 file_name 与前端提示相悖 | closed | engine+shell |
| BUG-868 | 缓存入库对话框精简（顶部 chips 多选拼接、季默认当前季、底部规则词收口）+ 收集规则历史列表与重新监听（右上角入口）；项 b 单独立项 | fixed | shell |
| BUG-903 | recache-gap/recache-missing 注册在无 MTProto 的 daemon 上结构性 503 —— TG 来源导入能力越权挂在媒体域路由（已按 R1 落地：daemon 算缺口 + 转发 orig-tg 入队，taskKey 契约；真栈终验待用户） | fixed | engine |
| BUG-904 | 媒体库标题行四颗工具按钮（新建剧集/导出/标签管理/重复内容）被 BUG-882 平铺提交从 subtle 回退成 toolbar(ghost) 裸文字 —— 批量违反 BUG-269/541 语义→variant 映射表（已改回 subtle；真栈样式终验待用户） | fixed | shell |
| BUG-905 | 收藏入口形态错误：用户裁定「收藏是TAB」（侧栏媒体库下方），实现成剧集墙顶部 chip（series-fav-filter）孤悬标签云下 —— 按裁定改侧栏子项 nav-child-lib-favorites（lib-favorites）并清除 chip（已落地：97 卡→收藏 TAB 激活后剩 2；真栈样式终验待用户） | fixed | shell |
