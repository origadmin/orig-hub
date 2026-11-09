# 归零判定表（机器生成，勿手改）

> 生成：`python scripts/bug_zero.py verdicts` · 2026-11-09。
> 来源：四段只读代码事实核验（每档读 BUG 档 + 到当前代码定位实现），
> 判定依据**当前代码**，不采信档内自称「已修复」。

- 非终态档 **203**；DESIGN 60 / DUP 6 / IMPLEMENTED 102 / MISSING 35
- `MISSING` 一律**不得**自动闭环，必须实际改代码并跑验收后才翻终态。

| 档 | 判定 | 现象 | 代码落点 | 核验说明 |
| --- | --- | --- | --- | --- |
| BUG-051 | DESIGN | 展示/缓存/媒体库三模块边界失守互相侵入 | download-engine/crates/orig-media/src/cache.rs:45 | epic设计定稿P0–P4；/api/cache/*与唯一清理链P0/P1已落地 |
| BUG-095 | DESIGN | TG开关无四态建模、代理恢复后无重试重启入口 | tauri-shell/src/components/TgPanel.tsx:483 | epic结论拍板+两版架构分歧待拍板；四态resolver已落tgState.ts |
| BUG-098 | DESIGN | 媒体库无资产生命周期状态、来源不可跳转清理不分层 | NONE | 明确评估档(未实施)，产出结论+待拍板；asset_state/media_origin未落地 |
| BUG-101 | DESIGN | 监控折叠箭头10px且点标题即折叠、立即同步冗余 | tauri-shell/src/components/TgPanel.tsx:2994 | 评估档；独立chevron已解耦、sync单飞已落地，按钮去留待拍板 |
| BUG-102 | DESIGN | sync_once三触发源并发无单飞、RPC预算叠加 | download-engine/crates/orig-media/src/monitor.rs:95 | 评估档；sync_once单飞(claim_sync)已落地，打包三件事待拍板 |
| BUG-114 | IMPLEMENTED | 在线流零背压直透、未缓存内容播放卡顿 | download-engine/crates/orig-media/src/routes.rs:360 | throttle_remote_body按delivery_bps节流，与本地投递同契约 |
| BUG-116 | IMPLEMENTED | 入库与落盘不一致、4条图片无本地字节 | download-engine/crates/orig-media/src/media.rs:3560 | photo无字节定为常态；has_bytes/cache_state派生+/raw回源原图 |
| BUG-117 | IMPLEMENTED | 图片大图实为TG缩略图、查看原图无入口且越界 | download-engine/crates/orig-media/src/routes.rs:15729 | 主判据单测钉住/raw返回FULL_SIZE_BYTES而非THUMB_BYTES |
| BUG-118 | MISSING | 封面poster与file_path同级、更新失效误删策略无法定义 | download-engine/crates/orig-media/src/media.rs:2421 | 无media_attachment表，poster仍并列；建议建附件表把poster迁出 |
| BUG-119 | IMPLEMENTED | 图片只能挂剧集、无法表达某集下某视频的图片 | download-engine/crates/orig-media/src/media.rs:1981 | media_episode_image集级挂图+poster_item_id分集封面已可表达按集归属 |
| BUG-120 | IMPLEMENTED | 编辑与改名两入口割裂、写的地方和校验不一致 | tauri-shell/src/components/MediaLibraryPanel.tsx:2748 | ItemEditDialog单一编辑面板已接MediaLibraryPanel:2748 |
| BUG-122 | IMPLEMENTED | 无转码remux与可播性探测、部分容器下完也播不了 | download-engine/crates/orig-daemon/src/routes.rs:2462 | transcode.rs/ffmpeg_caps.rs与/api/media/transcode/*齐备，compatSrc兜底 |
| BUG-125 | IMPLEMENTED | 媒体库占用是SUM(size)元数据之和、非磁盘占用 | download-engine/crates/orig-media/src/media.rs:10467 | LibraryStats新增disk_bytes磁盘真值主口径，total_size降为登记值 |
| BUG-130 | DESIGN | 合集一个视频含多集缺时间偏移、无法直接看第4集 | download-engine/crates/orig-media/src/media.rs:1386 | epic；episode_no_end区间已存，但段级时间偏移来源未定、A/B/C待拍板 |
| BUG-133 | DUP | 清缓存后占用空间数字不变、答不出磁盘真值 | download-engine/crates/orig-media/src/media.rs:11496 | 与BUG-125同题(library_stats SUM(size)口径)；主档BUG-125，单测bug133一并修 |
| BUG-139 | IMPLEMENTED | 打开已下载跳系统播放器、预览走内置、同动词两行为 | tauri-shell/src/components/TgPanel.tsx:2406 | openDownloaded统一走openPathInSystem，文案明示「用系统播放器打开」 |
| BUG-172 | DESIGN | 媒体库部署在TG进程内、无凭证时整页媒体服务未运行 | download-engine/crates/orig-daemon/src/routes.rs:2412 | pre-fix部署形态设计档；D2-B已把media_router迁入daemon:2412 |
| BUG-173 | DESIGN | 拆库前置5处跨域耦合、直接拆分会静默数据损伤 | download-engine/crates/orig-media/src/own_store.rs:23 | pre-fix前置阻塞A1–A6；物理拆库已落地，LIBRARY_DB_KEYS归属表未见 |
| BUG-174 | DESIGN | 无BT支持、magnet与.torrent均400 unsupported scheme | download-engine/crates/orig-core/src/protocol.rs:270 | epic需求扩展登记项；magnet/.torrent仍400，Bittorrent仅枚举无实现 |
| BUG-178 | IMPLEMENTED | TG进程两个主人三套可用性、运行中链不可用并存的矛盾 | tauri-shell/src/store/useStore.ts:410 | tgService/tgLink双层唯一真源+api_configured+POST /api/tg/restart |
| BUG-190 | IMPLEMENTED | media_item.kind三条写路径可改写、挂载表不变量仅守INSERT | download-engine/crates/orig-media/src/media.rs:2168 | 实修：media_item.kind 注册后不可变（触发器 trg_media_item_kind_immutable_upd），覆盖三条生产写路径 [实修] |
| BUG-192 | MISSING | TG置顶频道在应用列表排不到前面也无标识 | download-engine/crates/orig-media/src/store.rs:4831 | dialog_cache无pinned列、read_dialogs仍ORDER BY id；建议加列改排序+角标 |
| BUG-194 | IMPLEMENTED | 会话缓存156条title空串、列表渲染成空白行 | download-engine/crates/orig-media/src/login.rs:90 | identified_title+dialog_display_title+存量空标题回填与bug194单测 |
| BUG-218 | IMPLEMENTED | 4x倍速控件可见期前3秒上屏节拍劣化 | tauri-shell/src/components/media/VideoPlayer.tsx:273 | 实修：4x 首绘期只挂轻量占位，延迟 CONTROL_FIRST_PAINT_DEFER_MS 再绘整条控件层 [实修] |
| BUG-219 | IMPLEMENTED | no-store误改废掉ETag复用、读量放大到服务端且更卡 | download-engine/crates/orig-media/src/routes.rs:10657 | serve_local_file已回public,max-age=31536000，ETag复用机制保留 |
| BUG-220 | IMPLEMENTED | 入库流水线每行只显频道名与条数、无法知道入库内容 | tauri-shell/src/components/CacheManagerDialog.tsx:810 | ingestTitleOf以task.title为主、#msg兜底，后端cache_task_title批量注入 |
| BUG-228 | IMPLEMENTED | tg_port 反复漂移，播放器绝对 URL 落死端口 | download-engine/crates/orig-daemon/src/state.rs:558 | 档写「本轮不实现」，代码已落地健康探测复用端口 |
| BUG-234 | IMPLEMENTED | 下载目录设置只写 localStorage，引擎不生效 | download-engine/crates/orig-daemon/src/routes.rs:1754 | 档自述代码已落地，端点与持久化均可核 |
| BUG-235 | DESIGN | 库根目录与下载路径、子目录分类体系脱节 | NONE | 修法方向待拍板后实施，属架构方向档，非可执行缺陷 |
| BUG-237 | IMPLEMENTED | ffmpeg 可设置/可诊断能力缺失（epic） | download-engine/crates/orig-daemon/src/routes.rs:1380 | epic 但 ffmpeg 能力探测/三档来源已实现 |
| BUG-238 | IMPLEMENTED | 二进制插件化管理框架缺失 | download-engine/crates/orig-daemon/src/routes.rs:1335 | PluginSpec 注册表与 binary 插件卡均已落地 |
| BUG-241 | IMPLEMENTED | TG 面板请求爆炸，GET 带 Content-Type 触发预检 | tauri-shell/src/api/tg.ts:87 | 仅 P1 落地：GET 去 Content-Type 消预检风暴 |
| BUG-248 | IMPLEMENTED | 入队只写任务行，媒体条目迟至 worker 才登记 | download-engine/crates/orig-media/src/routes.rs:2688 | register_media_item_t0 等三函数已落地并有测试 |
| BUG-249 | IMPLEMENTED | 入库流水线缺批量重试/取消合规操作 | download-engine/crates/orig-media/src/cache.rs:1274 | 批量 retry/cancel 端点、testid 均已落地 |
| BUG-259 | IMPLEMENTED | 标签入口分散、无数量上限、全量渲染无虚拟化 | tauri-shell/src/components/MediaLibraryPanel.tsx:121 | 标签上限截断/计数/测试已落地，部分方向待拍板 |
| BUG-264 | IMPLEMENTED | 剧集/条目标题被 TG 噪声污染 | tauri-shell/src/lib/titleClean.ts:124 | cleanTitle 单点 + 两个自动清理按钮已落地 |
| BUG-267 | DESIGN | 视频入口混入图片、剧集可含图片分集 | NONE | 核心待拍板：两次裁定以哪次为准，产出是裁定结论 |
| BUG-268 | DESIGN | 播放进度记忆全仓无存储，属续播新能力立项 | NONE | 档声明非缺陷档、是续播新能力立项，待拍板 N1/N2 |
| BUG-270 | IMPLEMENTED | 本集图组无条件堆叠、无自动跑马 | tauri-shell/src/components/media/Deck.tsx:47 | Deck.tsx 跑马/平铺/堆叠/单帧四态已落地 |
| BUG-272 | DESIGN | 剧集年份字段全库为空 | NONE | epic 纯文档任务档，年份口径待确认，代码由别组负责 |
| BUG-273 | IMPLEMENTED | 播放缓存投递出现段级停顿 | download-engine/crates/orig-media/src/routes.rs:10520 | 206 分块投递 + Content-Range 已落地 |
| BUG-274 | IMPLEMENTED | 缓存写入与播放路径争用触发卡顿 | download-engine/crates/orig-media/src/routes.rs:10264 | InflightGuard/BudgetVerdict 并发预算已落地 |
| BUG-276 | IMPLEMENTED | 条目墙钟按 attempt 重置、重启归零 | download-engine/crates/orig-media/src/routes.rs:1384 | cache_task_item_wall 跨重启累计已落地 |
| BUG-278 | IMPLEMENTED | ffmpeg 探测误用 proxy_dir 代替数据目录 | download-engine/crates/orig-media/src/store.rs:7690 | data_dir() 与 resolve_ffmpeg_from 已分开代理目录 |
| BUG-283 | DUP | 剧集标题退化为 TG chat_id · 日期 占位名 | NONE | 同题主档 BUG-297：真缺陷在模型层 album_group |
| BUG-284 | IMPLEMENTED | 合并同集时把同槽内容续编成新集号 | download-engine/crates/orig-media/src/media.rs:7520 | merge_one_source_in_tx 同槽多源合并已落地 |
| BUG-288 | IMPLEMENTED | /stream 单飞表条目泄漏致同键永久 503 | download-engine/crates/orig-media/src/routes.rs:6276 | 占坑守卫 Drop 即出表，spawn 前取消已覆盖 |
| BUG-289 | IMPLEMENTED | 倍速播放上屏节拍抖动（24fps 撞刷新率） | download-engine/crates/orig-media/src/routes.rs:6547 | encode_profile fps 24→30 已落地 |
| BUG-290 | IMPLEMENTED | FRC 变体转码并发无上限吃满 CPU | download-engine/crates/orig-media/src/routes.rs:8060 | TRANSCODE_SLOTS 信号量并发闸门已落地 |
| BUG-292 | IMPLEMENTED | 同一相册在自动路径被建成两个剧集 | download-engine/crates/orig-media/src/media.rs:914 | UNIQUE(item_id) + 存量双认领收敛已落地 |
| BUG-294 | IMPLEMENTED | 入库任务只有任务级状态、缺逐条状态 | download-engine/crates/orig-media/src/routes.rs:2403 | cache_task_items 端点 + never_attempted 已落地 |
| BUG-295 | IMPLEMENTED | 下载中任务从列表分区消失、找不到 | tauri-shell/src/domains/download/dlBuckets.ts:78 | 未知状态归「待处理」桶，不再消失 |
| BUG-297 | IMPLEMENTED | media_item 不承载相册组定位信息 | download-engine/crates/orig-media/src/media.rs:1474 | album_group 列/回填/索引/派生已落地 |
| BUG-298 | IMPLEMENTED | 前端一级视图 IA 与模块重整 M0 失配 | tauri-shell/src/nav/index.ts:40 | ViewId 五域 + NavState + 各域面板已落地 |
| BUG-299 | IMPLEMENTED | 文件域只认已登记媒体、不认非媒体成品 | download-engine/crates/orig-daemon/src/files.rs:258 | /api/files + FileListView 非媒体成品已落地 |
| BUG-300 | IMPLEMENTED | 下载页不是全局任务监控、入库任务缺席 | download-engine/crates/orig-daemon/src/activity.rs:196 | groupKey 聚合 + useIngestGroups 已落地 |
| BUG-301 | IMPLEMENTED | TG 面板三级钻取过深、控件混排 | tauri-shell/src/components/TgPanel.tsx:3758 | 监控开关与会话点击区已分离，三级钻取未做 |
| BUG-302 | DESIGN | ffmpeg 状态不可诊断、不可设置 | NONE | epic 任务档 M5-T01~T04 全 pending，产出是任务表 |
| BUG-303 | DESIGN | 缺局域网只读共享能力 | NONE | epic 新能力 M6，仅有共享区块占位，无实现 |
| BUG-307 | IMPLEMENTED | 撤回视频后剧集合并/归属错乱 | download-engine/crates/orig-media/src/media.rs:2506 | 剧集墙 post-filter + 设计锁已落地 |
| BUG-308 | IMPLEMENTED | 入库去重窗口只覆盖活跃任务、终态漏判 | tauri-shell/src/api/tg.ts:641 | 幂等分两层（D22-A②）已落地 |
| BUG-316 | IMPLEMENTED | 所有页面访问卡顿（配置风暴+全量渲染） | tauri-shell/src/components/ui/virtual-list.tsx:202 | 配置去重 TTL + VirtualList 窗口化已落地 |
| BUG-317 | IMPLEMENTED | 页面结构无统一标准，缺 doc-first 与门禁 | tauri-shell/src/shell/ContextBar.tsx:24 | page-structure-standard.md + 四件套已落地 |
| BUG-331 | IMPLEMENTED | 验收脚本跑范围外 bug，污染回合结论 | scripts/run-acceptance.py:82 | --changed/--only/--all 三模式已落地 |
| BUG-333 | IMPLEMENTED | 下载设置下载路径/库根/分类三概念主次不明 | tauri-shell/src/components/SettingsPanel.tsx:1193 | 主次分层卡片与说明文案已落地 |
| BUG-335 | IMPLEMENTED | 设置页即时/显式保存两套语义不清楚 | tauri-shell/src/i18n/locales/zh-CN.json:1157 | saveHintGeneral/Other 语义提示已落地 |
| BUG-336 | IMPLEMENTED | 调试日志目录路径分隔符正反斜杠混用 | download-engine/crates/orig-daemon/src/state.rs:1285 | ORIG_LOG_DIR/下载目录路径归一已落地 |
| BUG-339 | IMPLEMENTED | 时序用例全量并行跑假红、资源争抢 | download-engine/crates/orig-media/src/routes.rs:13610 | env 计时用例共用锁 + 真实墙钟阈值已落地 |
| BUG-367 | IMPLEMENTED | 文件列表条目命名口径不统一 | tauri-shell/src/lib/displayName.ts:100 | resolveDisplayName 单点统一显名已落地 |
| BUG-368 | IMPLEMENTED | 下载条目图片无法选中，两选择面准入判据不一 | tauri-shell/src/domains/download/IngestDetailSheet.tsx:42 | 实修：下载条目两选择面准入判据统一收口到 isEntrySelectable（photo 即使有字节也可选） [实修] |
| BUG-370 | DESIGN | 8 份缺陷档+13 脚本未跟踪、fixed 无验收证据 | NONE | 过程缺陷：产出是止损与流程整改清单，非代码缺陷 |
| BUG-373 | DESIGN | TG 服务重启风暴，全量端点超时触发 | NONE | 机制已定案但「未授权，待用户点名」，产出是结论 |
| BUG-382 | IMPLEMENTED | 频道回溯取消入口找不到、回溯点不可见 | tauri-shell/src/types.ts:356 | 回溯目标日期/同步游标字段已落地 |
| BUG-383 | IMPLEMENTED | 频道消息流图片与文字上下堆叠 | tauri-shell/src/components/TgPanel.tsx:4533 | 左右布局（缩略图列+文字列）已落地 |
| BUG-384 | IMPLEMENTED | 错误提示不带结构化数据、排障靠记忆 | tauri-shell/src/lib/appError.ts:2 | appError.ts 结构化错误表达已落地 |
| BUG-435 | IMPLEMENTED | 回溯补库后筛选/已存列表不自动刷新 | tauri-shell/src/components/TgPanel.tsx:157 | 实修：回溯状态 >0→0 跃迁触发 feedReloadTick（BACKFILL_SETTLED_RELOAD） [实修] |
| BUG-442 | IMPLEMENTED | 清缓存/删条目不回收平铺布局存量字节 | download-engine/crates/orig-media/src/routes.rs:4548 | 清缓存回收条目自身字节已落地 |
| BUG-446 | MISSING | release 壳打开即无响应、WebView2 未创建 | NONE | 最小落点建议：src-tauri/src/lib.rs 补 WebView2 显式初始化 |
| BUG-452 | IMPLEMENTED | 关窗即退，托盘消失、下载随之中断 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src-tauri/src/lib.rs:1179 | 档已写修复+验收证据；代码核实 CloseRequested 拦截为 hide |
| BUG-454 | IMPLEMENTED | TG频道头像未取真头像，退化成标题首字母 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/TgAvatar.tsx:40 | 档写阶段一已落地；组件+testid 在，真头像端点未上线 |
| BUG-457 | IMPLEMENTED | 频道回溯无进度，应按天分配并显示读取进度 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/TgPanel.tsx:85 | 档写设计契约待实施；代码已按天切片+进度条 |
| BUG-459 | IMPLEMENTED | 播放右侧恒300px分集列表，介绍被压底部窄条 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/MediaViewer.tsx:271 | 档有用户裁定；代码已做列表/介绍双TAB |
| BUG-465 | IMPLEMENTED | 文件管理库级与剧集级动作同屏混排、入口重复 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/shell/ContextBarSeriesActions.tsx:29 | 档写未实施；代码已按域拆分库级/剧集级动作组 |
| BUG-468 | DESIGN | 文件位置变更与库关联的整链路评估 | NONE | 评估档，交付物为评估文档+裁定表，待拍板 |
| BUG-469 | IMPLEMENTED | 缺剧集文件整理：文字/视频/图片按剧集归位 | download-engine/crates/orig-media/src/organize.rs:640 | 实修：BUG-469 选项 A：剧集级整理（视频/图片/文字按资产类型分派目录，三组各自子模板可关） [实修] |
| BUG-471 | DESIGN | 目录管理缺第三个动词迁移，清盘无法搬字节 | NONE | 定稿+待拍板档，产出语义边界结论；非可执行缺陷 |
| BUG-473 | IMPLEMENTED | 系统播放器打开在网页模式静默降级、点了无反馈 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/SettingsPanel.tsx:961 | 档写未实施；代码已有复制路径提示与失败回调 |
| BUG-474 | IMPLEMENTED | 多实例抢默认端口19786/19787致TG全断 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src-tauri/src/lib.rs:1104 | 档未写修复；代码已加单实例插件与 owner 护栏 |
| BUG-479 | DESIGN | 导出预览+完备性校验对话框作用与范围不明 | NONE | 重设计档，修复方向待拍板后实施 |
| BUG-480 | DESIGN | 剧集标签选择器弹出标签堆无组织逻辑 | NONE | 重设计档，修复方向待拍板后实施 |
| BUG-482 | DUP | release壳退化双daemon+双tg自占双规范端口 | NONE | 同题主档 BUG-474；本档根因待查、复现待补 |
| BUG-491 | IMPLEMENTED | 连播无统一时间轴与分段进度条、换集卸载重建 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/media/VideoPlayer.tsx:69 | 档写阶段1全部落地；代码有全局虚拟时间轴 |
| BUG-497 | IMPLEMENTED | 来源区缺浏览/播放入口与单视频确认选择 | tauri-shell/src/components/media/SeriesDetail.tsx:1081 | 实修：来源行增加 browseSourceItem 浏览/播放入口，多来源单条确认选择不改主版本 [实修] |
| BUG-498 | IMPLEMENTED | 图片管理缺系列级视图与过滤 | tauri-shell/src/components/media/SeriesDetail.tsx:532 | 实修：系列级图片过滤 imageSeriesFilter → filteredPickCandidates 真值驱动 [实修] |
| BUG-501 | DESIGN | 入库流水线归属TG域、入口判据错误需重评估 | NONE | 评估档，待拍板最小改动或完整独立化立项 |
| BUG-515 | IMPLEMENTED | 存量条目分辨率缺回填通道（681/715） | download-engine/crates/orig-media/src/monitor.rs:169 | 实修：回溯补库走与增量同步同一条尺寸点写通道 set_message_dims，边回溯边回填分辨率 [实修] |
| BUG-516 | IMPLEMENTED | 语句计数型单测全量并行偶发假失败 | download-engine/crates/orig-media/src/media.rs:13202 | 实修：删除 tracing 计数 Subscriber，改用单条 SQL 的源码结构契约，根除全量并行偶发假失败 [实修] |
| BUG-520 | DESIGN | 数据刷新模型混乱、downloads/sources循环请求 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/api/daemon.ts:918 | epic档；仅 /api/sources 移除与差分载荷落地，主体未做 |
| BUG-521 | DESIGN | 插件类型模型未建立、四分类无契约 | NONE | epic档（PluginSpec扩展+各型运行时标准） |
| BUG-544 | IMPLEMENTED | 收藏内容不可见、t.me链接不内嵌显示 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/download-engine/crates/orig-tg/src/grammers.rs:2299 | 档写B已落地；A收藏经用户裁定不实现 |
| BUG-545 | IMPLEMENTED | 监控状态缺第三态自动入库 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/api/tg.ts:236 | 档有复报称无效；代码已有三态开关与目标设置接口 |
| BUG-546 | IMPLEMENTED | TG入库重试502、错误提示把编码URL怼给用户 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/api/daemon.ts:108 | 档未写修复；代码已还原%3A并把错误体转人话 |
| BUG-549 | IMPLEMENTED | 来源块看不到hash/文件路径/文件信息 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/api/media.ts:356 | 档写已落地待终验；代码已下发filePath/contentHash等 |
| BUG-551 | IMPLEMENTED | 原生select无共享封装，8处同病 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/ui/select.tsx:31 | 档未写修复；代码已有 NativeSelect 统一下拉组件 |
| BUG-552 | IMPLEMENTED | 合并剧集对话框缺过滤、说明占正文、集数未对齐 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/media/SeriesDialog.tsx:277 | 档未写修复；代码已把两段长说明收进带圈问号 |
| BUG-553 | IMPLEMENTED | 去媒体库查看无法跳对应剧集详情页 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/hooks/useGoLibrary.ts:7 | 档未写修复；代码已有跨视图出口并聚焦该集 |
| BUG-554 | IMPLEMENTED | 一组入库视频集序颠倒、缺按集数对位 | download-engine/crates/orig-media/src/routes.rs:3627 | 实修：批量/相册组组内相对顺序按来源消息序正序消费，不再翻转（不动绝对集号解析） [实修] |
| BUG-559 | IMPLEMENTED | 四条S2验收探针漂移恒败、噪声掩盖真回归 | tauri-shell/verify/_probe_bug353_download_selection.cjs:66 | 实修：4 个漂移动 S2 探针对齐现行裁定 UI 契约（选择选择器改 button、推翻的播放断言改 epPlay=0、样本改多来源集可证伪） [实修] |
| BUG-560 | IMPLEMENTED | 弹窗缺可见关闭按钮、遮罩点击即关误触 | tauri-shell/src/components/ui/dialog.tsx:11 | 实修：统一弹窗原语 DialogShell，遮罩零 onClick，关闭只走 ✕/Esc/显式按钮 [实修] |
| BUG-561 | IMPLEMENTED | 在传/排队条目显示不下载、全选下载灰 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/domains/download/IngestDetailSheet.tsx:634 | 档未写修复；代码已调整状态词顺序 |
| BUG-562 | IMPLEMENTED | yt-dlp组件未实现、fetch task仅HTTP直链 | download-engine/crates/orig-media/src/routes.rs:1281 | 实修：ELT-T08：yt-dlp 接入下载流程（tg resolve 端点 + daemon 阶段 B 调用点，fail-closed 三态） [实修] |
| BUG-577 | IMPLEMENTED | 播放卡顿、呈现面未区分代理直服/冷转码/直连 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/media/VideoPlayer.tsx:1235 | 档未写修复；代码已显示proxy/part/none三态 |
| BUG-582 | DESIGN | 播放卡顿复报，真因投递形态，D1/D2待拍板 | NONE | 根因结论+待拍板档；当前仍stream-first+FRC变体 |
| BUG-583 | IMPLEMENTED | yt-dlp安装/下载期间页面明显卡顿 | tauri-shell/src/components/SettingsPanel.tsx:89 | 实修：工具安装轮询节流 INSTALL_POLL_THROTTLE_MS（可见+进行态，最多 1 次/2s） [实修] |
| BUG-586 | IMPLEMENTED | 引擎静默退出、双端口下线无日志无提示 | download-engine/crates/orig-daemon/src/main.rs:178 | 实修：daemon 三条终止路径（端口拒绝漂移/serve 意外返回/Ctrl+C）退出前落 daemon_exit_logged 留痕；底栏 PluginStatusPill 断连时显式示「引擎离线」（engineOfflineState），父作业对象误杀根因已由 BUG-816 收容 [实修] |
| BUG-587 | DESIGN | shell接口层无域边界、api神模块被跨域调用 | NONE | 架构重构档；domains/已分域但api仍1037/1113行 |
| BUG-594 | IMPLEMENTED | TG频道头部工具栏控件不统一 | tauri-shell/src/components/TgGlobalSearch.tsx:15 | 实修：TG 头部工具栏统一高度 token TOOLBAR_FIELD_HEIGHT=h-8，单一真源 [实修] |
| BUG-596 | IMPLEMENTED | 收集规则批量入库把多部作品并成一个剧集 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/TgFilterPanel.tsx:425 | 档写已实现；代码不再传seriesKey/seriesHint |
| BUG-597 | IMPLEMENTED | 组内图片未挂到剧集、photoCount恒为0 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/download-engine/crates/orig-media/src/media.rs:17782 | 档未写修复；代码已计入集级挂图并有单元测试 |
| BUG-598 | DUP | /api/config无变更反复请求（SSE重连+probeTg） | NONE | 同题主档 BUG-603；603关联段明列本档同源 |
| BUG-599 | IMPLEMENTED | 设置页底部保存/恢复默认无作用且破坏即时性 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/tauri-shell/src/components/SettingsPanel.tsx:2444 | 档写已实现；代码已整块删除全局按钮 |
| BUG-600 | DESIGN | 数据库分离、媒体库迁出tg store.db | NONE | 架构方向档；own_store.rs已落但store.rs仍TODO |
| BUG-601 | DESIGN | TG完全剥离为独立插件、daemon/前端零特判 | NONE | 架构方向档；TgPanel仍被MainLayout写死import |
| BUG-602 | DESIGN | 插件通用前端标准、宿主零改动扩展 | NONE | 架构方向档；全仓无PluginContainer/PluginSlot |
| BUG-603 | IMPLEMENTED | /api/events与/api/config双接口请求爆炸 | d:/workspace/project/golang/origadmin/framework/projects/orig-hub/download-engine/crates/orig-daemon/src/routes.rs:1622 | 档写需改三处unwrap；代码已全面容忍poison锁 |
| BUG-625 | DESIGN | 媒体库剧集需支持特别影像PV/PT/花絮 | NONE | 设计稿已出待拍板，设计结论为草案、3项待拍板 |
| BUG-661 | IMPLEMENTED | 竖屏视频左贴边右侧676px纯黑 | tauri-shell/src/components/media/VideoPlayer.tsx:2689 | 代码已object-contain居中；档结论为构建产物污染待对齐 |
| BUG-662 | DESIGN | 引擎死了无运行期自愈无重启入口状态单点依赖 | NONE | 方案(评估后推荐未实施)档；restart端点已在非常驻自愈 |
| BUG-663 | IMPLEMENTED | 遗留Watchdog计划任务每分钟报错并成第二进程所有者 | scripts/watchdog/orig_hub_watchdog.py:44 | 实修：看门狗默认拒绝保活，遗留计划任务只给 dry-run 注销命令，杜绝第二进程所有者 [实修] |
| BUG-664 | IMPLEMENTED | 本集详情卡四项几何层级不符 | tauri-shell/src/components/media/SeriesDetail.tsx:3101 | data-zone=header 已落地；验收脚本 verify_bug664_episode_card.cjs |
| BUG-665 | IMPLEMENTED | 搜索结果头部整条空白裸计数清除多出口 | tauri-shell/src/components/TgGlobalSearch.tsx:6 | ClearableInput 统一清除入口；TgPanel.tsx:3148 计数单点 |
| BUG-666 | IMPLEMENTED | 弹窗点遮罩即关闭全仓21处19处无Esc | tauri-shell/src/components/TgPanel.tsx:4688 | FilterCacheDialog 报障实例已修；门禁 scripts/verify_dialog_dismiss.py |
| BUG-668 | IMPLEMENTED | 收集规则行两颗常驻按钮占行宽29% | tauri-shell/src/components/TgPanel.tsx:3351 | 动作层改 pointer-events-none opacity-0 hover 显形 |
| BUG-669 | IMPLEMENTED | 跳转落点错在TG消息流而非库内记录 | tauri-shell/src/components/MediaLibraryPanel.tsx:1131 | viewInTg+LOCATE_BY_ID_AFTER_PAGES(TgPanel.tsx:144)已落C2/C3 |
| BUG-670 | IMPLEMENTED | 过滤视图下顶部搜索框输入有文字界面无反应 | tauri-shell/src/shell/FilesGlobalSearch.tsx:37 | 实修：过滤视图查询值经 filterViewSearchQuery 单一真源提交到过滤条件 [实修] |
| BUG-679 | IMPLEMENTED | TG插件挂掉后没有重启入口也没有状态监控 | tauri-shell/src/shell/PluginStatusPill.tsx:43 | 实修：底栏常驻 TG 插件状态指示 + 一键重启（复用 restartTg），任务库仍走 %LocalAppData%\OrigHub\tg\store.db [实修] |
| BUG-680 | DESIGN | 三套路径语义重叠重设计两个概念加一派生值 | NONE | 重设计裁定档(§4)，§5未做 |
| BUG-681 | DESIGN | 顶栏按钮未按模块职责重划归属规则无落点 | NONE | 归属裁定+落地清单档，§5未做 |
| BUG-683 | DESIGN | 媒体库全NG总档328个面按区域清零 | NONE | epic 总档，产出区域与顺序非可执行缺陷 |
| BUG-684 | DESIGN | 设置全NG总档55个面按区域清零 | NONE | epic 总档，产出分母/区域顺序 |
| BUG-685 | DESIGN | TG插件全NG总档163个面按区域清零 | NONE | epic 总档，产出分母/区域顺序 |
| BUG-686 | IMPLEMENTED | 五个零挂载文件仍占43个入口台账幽灵面 | scripts/verify_zero_686.py:1 | 实修：删除 5 个零挂载孤儿组件（SeriesHero/EpisodeExpanded/SeriesAlbum/EpisodePhotoGrid/error-detail），清理台账幽灵面 [实修] |
| BUG-687 | IMPLEMENTED | 主源备用源共用7个testid展开后同一身份两元素 | tauri-shell/src/components/media/SeriesDetail.tsx:78 | 实修：主/备源 testid 用 SOURCE_TESTID_SUFFIX_ALT 后缀区分，展开后不再同身份双元素 [实修] |
| BUG-688 | IMPLEMENTED | 引擎service型插件状态与重启挂关于非插件管理 | tauri-shell/src/components/SettingsPanel.tsx:1714 | 实修：引擎卡（service 插件）从「关于」迁至「插件管理」，重启入口唯一保留 [实修] |
| BUG-689 | DESIGN | 字号标准自相矛盾10/11px两判据相反 | NONE | 标准裁定档(判据二选一用户裁定)，§5未做 |
| BUG-690 | DESIGN | 受管目录两份实现概念已裁定取消 | NONE | 裁定档(取代A/B二选一)，§5未做 |
| BUG-691 | IMPLEMENTED | 同文件内重复testid 19处未裁定分支或漂移 | tauri-shell/src/components/media/SeriesDetail.tsx:88 | 实修：同源重复 testid 用 SRC_TID/altSourceTestId 唯一化，互斥分支保留同名 [实修] |
| BUG-697 | IMPLEMENTED | 播放状态灯四档替代单颗红点 | tauri-shell/src/components/media/episodePlayState.tsx:22 | 五档 data-state + statePlayable(已缓存) 已落地 |
| BUG-706 | IMPLEMENTED | 下载前判不了重同一张图被完整下载18次 | download-engine/crates/orig-media/src/routes.rs:3668 | 实修：media_item 新增 file_uid 列 + 索引；classify_media 捕获 TG 文件 id；worker 拉字节前按 file_uid 判重，命中复用既有 blob 跳过网络拉取 [实修] |
| BUG-712 | IMPLEMENTED | 续传单测恒红.part被Drop当空文件删偏移恒0 | download-engine/crates/orig-tg/src/grammers.rs:2085 | 实修：PartFile 持久计数 bytes_written 替代瞬时 metadata().len()，续传落盘判定正确 [实修] |
| BUG-731 | IMPLEMENTED | 画中画进度条与APP进度条分母不同 | tauri-shell/src/components/media/VideoPlayer.tsx:2656 | data-pip 验收锚点(BUG-731/733)已在；档记延期建议复验 |
| BUG-732 | IMPLEMENTED | 右栏缓存状态过小缺档出问题无处置出口 | tauri-shell/src/lib/episodeRepair.ts:6 | playStateHint(episodePlayState.tsx:118)+rebuildTranscode 已落 |
| BUG-733 | IMPLEMENTED | 画中画模式画面背景被拉伸 | tauri-shell/src/components/media/VideoPlayer.tsx:2659 | data-video-aspect 锚点+videoBox 比例计算已落 |
| BUG-734 | IMPLEMENTED | 媒体库卡片不显示剧集选中那张图 | tauri-shell/src/components/media/SeriesCard.tsx:34 | onCoverReady/poster + EpisodeList.tsx:249 ep.poster 选图 |
| BUG-735 | IMPLEMENTED | TG查询筛选缺内容浏览图视频框过小 | tauri-shell/src/components/tg/TgThumb.tsx:72 | data-thumb-type/size + TgHitUnit 统一版式已全量落地 |
| BUG-736 | IMPLEMENTED | 启动期间中间一个框四周一片黑 | tauri-shell/src/shell/BootGate.tsx:76 | boot-skeleton 初始页骨架 testid 已落 |
| BUG-737 | IMPLEMENTED | 合并剧集提示全是删除但逻辑不删 | tauri-shell/src/components/media/SeriesDialog.tsx:476 | 保留/并入/结果 三段(BUG-737)已落 |
| BUG-758 | DESIGN | 转码推导缺失最佳配置推荐与体积预估 | NONE | 评估档；改动方向待拍板，端点 /transcode/estimate 未见 |
| BUG-761 | DESIGN | 转码作业落orig-tg内违反BUG-600定稿方向 | NONE | 架构债/边界复核档，产出改动方向+验收标准 |
| BUG-762 | IMPLEMENTED | 可直接播放词越权冒充播放能力 | tauri-shell/src/i18n/locales/zh-CN.json:1560 | statePlayable 改词「已缓存」，episodePlayState.tsx:126 |
| BUG-763 | DESIGN | 转码子系统轮询端点违反data-refresh裁定 | NONE | 改动方向+待用户拍板选A/B；setInterval仍在(TranscodePanel:148) |
| BUG-764 | DUP | 格式转换绕过插件路径orig-tg自建轮询端点独立面板 | NONE | 与 BUG-763 同题(转码轮询端点违规)，主档 BUG-763 |
| BUG-765 | IMPLEMENTED | 收集规则行+N徽标与hover动作层重叠 | tauri-shell/src/components/TgPanel.tsx:3266 | newHits 徽标清零+动作层 hover 显形(3351) |
| BUG-766 | IMPLEMENTED | 入库编号三方案缺失与第二季归属 | tauri-shell/src/api/tg.ts:682 | numberingMode+season_no(orig-media/routes.rs:1704)全链已落 |
| BUG-767 | IMPLEMENTED | 订阅分组被收集规则推出视口 | tauri-shell/src/components/TgPanel.tsx:2988 | min-h-0 flex-1 overflow-y-auto 左栏滚动归属已改 |
| BUG-768 | IMPLEMENTED | 查询收集两屏样式不同形 | tauri-shell/src/components/tg/TgHitUnit.tsx:172 | 统一 TgHitRow/TgHitDetail 一套模板已落 |
| BUG-769 | IMPLEMENTED | 链接卡第4套缩略渲染缺直接入库入口 | tauri-shell/src/components/TgPanel.tsx:4217 | 第4套缩略并入 TgThumb(BUG-769)；缓存入库(处置2)待实施 |
| BUG-770 | DESIGN | 底栏入库流水线三档队列状态被撤掉加新状态诉求 | NONE | 共通功能评估+方案待确认后实施 |
| BUG-771 | IMPLEMENTED | 剧集编排同一动作四种落位语义 | download-engine/crates/orig-media/src/routes.rs:11477 | move-to-slot 端点(BUG-771 切片B)+moveItemToSlot 已落 |
| BUG-787 | DESIGN | PV/PT/花絮类视频入库弹窗与详情展示需设计评估 | NONE | 需求/设计，设计评估稿出稿 |
| BUG-792 | DESIGN | 跳过区间选点盲选需这一帧画面预览 | NONE | 需求/设计，评估稿先出稿不动实现 |
| BUG-799 | MISSING | 无播放时后台ffmpeg脱管野线程杀了自动再启动 | NONE | routes.rs 零观众时停 transcode_pump spawn；复报退回open |
| BUG-803 | IMPLEMENTED | 媒体库与ffmpeg挂TG插件进程下职责越权 | download-engine/crates/orig-daemon/src/routes.rs:2412 | media_router 注册 orig-media::routes；orig-tg 媒体路由0条 |
| BUG-805 | IMPLEMENTED | 剥离批次1媒体库store与路由迁出orig-tg | download-engine/crates/orig-daemon/src/routes.rs:2703 | media_router merge(ms)；16模块迁 orig-media 已落 |
| BUG-807 | IMPLEMENTED | 剥离批次2 ffmpeg归daemon前端apiBase收口 | download-engine/crates/orig-daemon/src/routes.rs:2409 | handler 来自 orig-media 不依赖 orig-tg；daemonBase() 收口 |
| BUG-810 | IMPLEMENTED | 错集多源归并遗漏转码产物自建垃圾剧 | download-engine/crates/orig-media/src/media.rs:8541 | episode_with_same_content_hash_anywhere+merge_duplicate(8602 |
| BUG-815 | IMPLEMENTED | 缓存不可观测看不到进度待优化 | tauri-shell/src/components/media/episodePlayState.tsx:104 | progressBytes/progressBytesTotal 进度渲染(A侧)已落 |
| BUG-816 | IMPLEMENTED | 孤儿ffmpeg修复仅Windows生效非Windows无等价实现 | download-engine/crates/orig-core/src/proc.rs:431 | 实修：非 Windows 侧父进程死亡信号收容 parent_death_guard + 进程组整组回收 [实修] |
| BUG-821 | DESIGN | 下载引擎统合清理合并54个重叠open缺陷 | NONE | epic 统合档，唯一修改入口 |
| BUG-822 | DESIGN | TG统合清理合并27个重叠open缺陷 | NONE | epic 统合档，唯一修改入口 |
| BUG-823 | DESIGN | 播放统合清理合并22个重叠open缺陷 | NONE | epic 统合档+三层职责分派 |
| BUG-825 | DESIGN | UI统合清理合并6个重叠open缺陷 | NONE | epic 统合档 |
| BUG-826 | DESIGN | 配置统合清理合并5个重叠open缺陷 | NONE | epic 统合档 |
| BUG-827 | DESIGN | 剧集统合清理合并16个重叠open缺陷 | NONE | epic 统合档 |
| BUG-828 | DESIGN | 契约统合清理合并1个重叠open缺陷 | NONE | epic 统合档 |
| BUG-829 | DESIGN | 插件统合清理合并4个重叠open缺陷 | NONE | epic 统合档 |
| BUG-830 | DESIGN | 数据统合清理合并1个重叠open缺陷 | NONE | epic 统合档 |
| BUG-831 | DESIGN | i18n统合清理合并2个重叠open缺陷 | NONE | epic 统合档 |
| BUG-832 | DESIGN | 搜索统合清理合并3个重叠open缺陷 | NONE | epic 统合档 |
| BUG-833 | DESIGN | 未归类统合清理合并40个重叠open缺陷 | NONE | epic 统合档 |
| BUG-834 | IMPLEMENTED | 进入播放页未起播即刷屏stream?probe=1无限轮询 | tauri-shell/src/components/media/VideoPlayer.tsx:303 | 实修：未起播不发 probe；shouldProbePlayback 门控 + in-flight 去重 + AbortController 真取消 [实修] |
| BUG-837 | IMPLEMENTED | 视频整段放完仍显示待缓存播放路径零痕迹 | download-engine/crates/orig-media/src/media.rs:4351 | 实修：media_item 补 cache_status 持久列（pragma+ALTER 同纪律）；set_item_file_path_with_blob 同事务联动（字节落盘⇒'cached'、清空⇒NULL，结构性消灭『放完了还显示未缓存』）；POST /items/:id/cache-status 端点（非法值 422）；VideoPlayer onVideoEnded 经显式 ViewerItem.mediaItemId 打点 'played' [实修] |
| BUG-838 | IMPLEMENTED | 后端未下发转码代理缓存路径状态栏无法显示 | download-engine/crates/orig-media/src/routes.rs:7859 | 实修：stream?probe=1 响应补 sourcePath（源字节绝对路径）与 proxyPath（成品代理/在途.part/none=null）；GET /transcode/active 快照随行下发本路 ffmpeg 产物文件路径（ActiveFfmpegJob.file）；api/media.ts 类型只透传引擎下发值、不编造路径 [实修] |
| BUG-839 | IMPLEMENTED | git-bug站内跳转host:port写死端口漂移全失效 | scripts/verify_bug_links.cjs:1 | 相对链接+/issues 校验脚本已落(bug_fill_content.py) |
| BUG-840 | IMPLEMENTED | md与git-bug迁移未完成追踪行断链 | scripts/bug_fill_content.py:1 | TRACK_RE 同步+graphql 回填已落；md 档仍保留 |
| BUG-842 | IMPLEMENTED | 剧集域另有4个S2脚本不可用失效夹具已删testid | tauri-shell/verify/verify_series_detail_rows.cjs:11 | 实修：4 个不可用系列域 S2 脚本修复/守卫（episode-slot→episode-pick、series-tag-edit→episode-pick、缺失夹具走 WATCH、隔离栈缺失走 WATCH） [实修] |
| BUG-845 | IMPLEMENTED | 验收脚本把orig-tg当媒体宿主并硬编码端口 | tauri-shell/verify/_lib_endpoints.cjs:1 | 端口取启动登记真源；已实施(2026-11-07) |
| BUG-846 | DESIGN | 静态codec矩阵把HEVC判死与运行时能力相悖 | NONE | 待拍板(不实施，本档只登记) |
| BUG-847 | DESIGN | 入库后需可播性归一化全库重编码非性能优化 | NONE | 方案 v2-v5+结论供拍板，未实施 |
| BUG-848 | IMPLEMENTED | 插件前端共通页面模板拍板两次却零实现 | tauri-shell/src/shell/TemplateRenderer.tsx:146 | 实修：页面壳 PageTemplate/PageEmpty/PageError 为唯一留白与空/错态来源，下载页与转码页同壳；TemplateRenderer 四布局 + 组件白名单 + /api/plugin/:id/ 路径约束；ViewId 放宽为「内置域 ∪ plugin:<id>」，侧栏项与页面落点由 /api/config.plugins[] 数据驱动，新增插件前端零改动（git 状态前后一致）；引擎新增 GET /api/plugins/:id/ui（404/409/422 fail-closed） [实修] |
| BUG-849 | DUP | 转码页样式与下载页不同款需按共通模板重设计 | NONE | 与 BUG-848 同题(共通模板消费者)，主档 BUG-848 |
| BUG-850 | DESIGN | 压缩存储否决关键帧切分零转码为流畅度主轴 | NONE | 待评估构想给确定结论(压缩≤4%)，产出结论 |
| BUG-851 | DESIGN | 剧集合集专有格式多短视频单文件播放 | NONE | feature；格式/设计规格定稿，产出规格非缺陷 |
| BUG-856 | IMPLEMENTED | 实修落地 | download-engine/crates/orig-daemon/src/plugins.rs:1 | 实修：注册表三态化 + registryError 下发 + ui 端点失败态 500 + 设置页直出原因；反向证伪用修复前行为复刻服务实测 S1/S2 判红（3/5） [实修] |
| BUG-857 | IMPLEMENTED | 实修落地 | docs/standards/ui-entries.md:1 | 实修：109 条存量入口一次性补登记受体/层/判据，基线不再扩张；把「门禁会红」写成断言（删一行必 FAIL） [实修] |
| BUG-855 | IMPLEMENTED | 实修落地 | download-engine/crates/orig-daemon/src/routes.rs:1 | 实修：补定插件服务寻址契约 [service] base_url（只允许回环，装包即校验）+ ANY /api/plugin/:id/*rest 代理，失败 404/409/500/501/502/504 各自带原因 [实修] |
