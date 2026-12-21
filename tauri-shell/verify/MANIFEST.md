# verify 脚本清单（BUG-402）

> 档位：**S1 冒烟**=交付任何改动必跑（smoke.cjs，<60s）；**S2 域回归**=只跑被改域；**S3 全量**=发布前/用户点名。
> 新增脚本必须入表（本文件由人维护，域判错就地改）。生成基线 2026-10-23，共 221 个脚本。

| 脚本 | 域 | 档位 |
|---|---|---|
| smoke.cjs | 通用（三端口+文件域渲染+统一快照） | S1 |
| verify_plugin_usable_catalog.cjs | shell/plugin + engine/plugins（hub 插件「装上即可用」+ 可安装目录：S1–S7 **静态源码**核侧栏 `hasService` 放行、MainLayout 视图分支 + `onOpenPlugin` 接线、启停/重启去 `PLUGINS` 白名单并走注册表分支、daemon `registry_plugin_start` spawn `manifest.entry` 不经 shell、设置页「打开」入口、catalog + install-from-url URL 精确白名单、脱敏边界；常态 18/18、`--teeth` 4 例必红 exit 1。⚠ 此脚本仅静态匹配，不能单独证明「可用」——M5 NG 后以 `verify_plugin_runtime_usable.cjs` 为运行时主判据） | S2 |
| verify_plugin_runtime_usable.cjs | engine/plugins（M5/M6/M7/M8 运行时端到端主判据：起独立 daemon + 独立数据根/端口，真实 HTTP 走 install→activated→enabled/hasService/ui 字段→ui 非409→service /health→代理转发→**配置页 pages/form 可达 + 保存 baseUrl 后 list 从 422→200**→**插件代理注册支持 M10/M11：代理面板按注册表动态含支持插件 / none 插件不出现、Global 拒 per-plugin、未注册 id 拒写、Independent 保存后重启在跑插件并真注入 ORIG_PLUGIN_PROXY、none 插件零注入**→停用→daemon 重启恢复→library 不启停静态判据；`--teeth` 注入「装后不启用」、`--teeth-config` 注入「配置页缺失」、`--teeth-proxy` 注入「注册表未声明代理支持」实跑判据必红。常态 35/35；需 `VERIFY_DAEMON_BIN` 指向含修复的 daemon 二进制） | S2 |
| verify_bug1096_boot_gate_tg_timeout.cjs | shell/startup（BUG-1096 启动闸门不被 TG 会话阻塞：S1 `init()` 不 await `refreshTgState` 而交有界 `probeTg`；S2 `getTgSession` AbortController+signal+clearTimeout；S3 超时走既有 TG 原因分类；S4 BootGate 仍 await init 但不碰 TG 状态；S5 来源离线提示非致命且判 `available`；S6 决策档台账；`--teeth` 五组装回旧实现逐项必红 exit 1；常态 6/6 + teeth 5/5） | S2 |
| verify_bug1097_1098_plugin_install_and_config.cjs | engine/plugins + shell/plugin-page（BUG-1097 目录安装 502：daemon 出网只认自身配置，未配代理显式 no_proxy 忽略坏 env；BUG-1098 插件 422 按 pages 元数据给通用「去配置」CTA，零逐插件分支。静态 S1–S5 + `--teeth` 三组必红；`--runtime` 起独立 daemon 注入坏 env 代理真实 POST GitHub 目录直链，必须 2xx+ok） | S2 |
| verify_bug1099_plugin_422_cta.cjs | shell/plugin-page + api/daemon（BUG-1099 入库 422 只显示通用重试文案：错误串加「入库: 」前缀 ⇒ `/^422/` 判丢。改为 Error 携带结构化 `status`、`httpStatusOf()` 唯一读法、`errorStatus===422` 才给「去配置」CTA。静态 S1–S6 + CDP 注入 list/ingest 两条 422 路径真栈判据 12/12；`--teeth` 三组必红） | S2 |
| verify_bug1386_placeholder_cta.cjs | shell/TemplateRenderer（BUG-1386 C4 复报：从侧栏直接打开插件子页时模板路径 `{chatId}` 未解析，原样发请求得 422 被误读成「该插件尚未完成必要配置」。判据 S1 守卫在 pluginRequest 前 / S2 短路清 errorStatus 不发请求 / S3 needsConfig 422 契约保留 + 真栈 R0–R3；`--self-test 3/3` 含 fixture 反向；旧实现 `2/7`、修复后 `7/7`。用户裁定后续：下钻页不再有裸 tab，R0–R3 改走频道树入口） | S2 |
| verify_bug1386_drill_page_tabs.cjs | engine/daemon + shell/plugin-page + tg-ref（BUG-1386 续：依赖 `{chatId}` / `{messageId}` 的 `messages` / `message` 不作为裸 tab 暴露，只走频道行 / 消息行下钻；[[ui_page]] 新增 `tab=false`（缺省 true），daemon pages 下发、宿主仅过滤 tab 条不影响 drill。静态 S1–S5 + 真栈 R1–R5，`--self-test 4/4`；旧实现 `7/13`，修复后 `13/13`） | S2 |
| ../scripts/verify_bug1385_tg_ref_parity_deep.py | tg-ref + shell/template（BUG-1385 P1 量化 NG：G1–G10 只验能力域存在，本判据 11 域逐条验「service 端点 + 声明式 UI 入口 + 宿主可渲染」三者同时成立，覆盖监控写面/筛选规则/跨频道查找/回溯/分组收藏/入库弹窗字段/批量排序/相册网格/历史/深链/定位。旧实现 `0/11`，`--self-test 3/3`；任缺一域即 FAIL） | S2 |
| ../scripts/verify_bug1385_tg_ref_layout.py | tg-ref + shell/template（BUG-1385 2026-12-18「布局和显示 + 功能仍有问题」续报，真栈 CDP 对照内置 TG 定位四域：L1 订阅分组轨 `/folders`→`/api/tg/folders` + treeStream.groups + 宿主分组栏；L2 频道监控开关 tree.switch + tree 节点 paused；L3 顶栏全局搜索 topSearch + `/search` + 宿主搜索框；L4 回溯补库 `/backfill`→`/api/tg/monitor/backfill` + 动作 + 宿主 intent=backfill；G15 零 pluginId 分支。三要素静态判据，`--self-test` 反向证伪；旧实现全红） | S2 |
| verify_bug1100_plugin_uninstall_sync.cjs | settings/plugins + download/add（BUG-1100 卸载后目录卡仍「已安装」且无法重装：删除路径只刷 `/api/config`、从不重读 `/api/plugins/catalog`；安装路径对称修；后端卸载广播 `plugin_uninstall`；下载弹窗直出内置加速源来源。静态 S1–S6 + 真栈 4 项 10/10；`--teeth` 四组必红） | S2 |
| verify_bug1101_proxy_readback_truth.cjs | settings/proxy（BUG-1101「已保存但回读不一致」笼统警告：超时未读到 ≠ 字段错配。后端有界回读 3s→8s，前端三态分别显示「未响应」/「运行 mode+source vs 期望 mode+source」。静态 S1–S5 + 真栈读 daemon/tg diag + CDP 注入两种 PUT 响应 11/11；`--teeth` 三组必红） | S2 |
| 外部仓库 `orig-hub-stream-ingest/scripts/verify_bug1102_playback_header.cjs` 等三个 | engine/plugins（外部仓库 `orig-hub-stream-ingest/scripts/` 的三个判据入口：`verify_bug1102_playback_header.cjs` 15/15 管 POST playback + 合法 GET 重试头；`verify_bug1103_socks5_proxy.cjs` 9/9 管 SOCKS5 握手与非致命错误；`verify_bug1104_prepare_budget.cjs` 6/6 含 `--runtime` 真栈 prepare 不再 5s 504。另 `verify_stream_ingest.cjs` 106/106 含 V9「分片临时目录每次唯一 + 已准备可播文件直接复用」、V10「整部列表 / 按需 /play / 去重 / 不误报无字节」与 V11「分页占位 / 远端全字段 / 集号第N集 / 同源图片代理」、V12「图床与解密凭据运行时发现、按魔数验真图」、V13「存量模板无 {page} 也补 page=」、V14「prepare 不下载字节、首集由 /play 按需准备」，堵住并发互删 seg 导致 504；各自 `--teeth` 必红） | S2 |
| 外部仓库 `orig-hub-stream-ingest/scripts/verify_bug1151_cover.cjs` | engine/plugins（BUG-1151 封面入库调用级主判据：本地假 daemon 真跑 `ingestCover()`，断言封面字节写进下载根、登记 `kind:'photo'` item、PATCH 剧级 `coverItemId`、给每集挂图片位、重复入库沿用同一路径幂等、cover 缺失/解码失败只回 `missing`/`failed` 且不发额外写；常态 14/14，任一分支缺失即 FAIL + exit 1） | S2 |
| verify_bug1106_1107_real_stack.cjs | shell/plugin-page（BUG-1106/1107 真栈无 stub 点击链路：真 UI 点播放/入库，抓 `/api/plugin/stream-ingest/{prepare,ingest}` POST 与响应体；行级忙态只落被点行、两动作互不锁死、点击即出「已提交」反馈；prepare 后播放器 `readyState>=2 && videoWidth>0` 真解码、ingest 返回「已入库」且界面可见；静态 S1–S6 + 真栈 R0–R13，`--teeth` 三组旧实现必红；证据 `verify_shots/bug1106_1107_real/acceptance.json` 与两张截图） | S2 |
| verify_bug1115_playlist.cjs | shell/plugin-page + 外部插件 service（BUG-1115 播放必须是整部列表：真 UI 点多集剧「播放」，抓 prepare 真 2xx 响应体，断言 `viewer.items` 与 `detail.episodes` 同序同号；右栏显示全部集、每项 `/play` 入口；主播放槽排除 `next-episode-preload`，第 1/2 集真实解码且第 2 集 `/preview` 206；静态 S1–S6 + 真栈 R0–R8，`--teeth` 四组旧实现必红；证据 `verify_shots/bug1115/acceptance.json` 与两张截图） | S2 |
| verify_bug1116_1118_plugin_list.cjs | shell/plugin-page + 外部插件 service（BUG-1116/1118 真栈列表分页与集号口径：真 UI 点下一页，抓 page=1/page=2 两条 2xx 响应体与页码事实、两页 id 不同；封面前缀 `/api/plugin/` 且 `<img>` `naturalWidth>0`，标题/标签列可见，raw/tags/coverSource 全字段保留；详情页每集唯一显示 `第N集`，远端标题只落 `remoteTitle`；静态 S1–S11 + 真栈 R0–R18（含 R14b 第二页图真解码）共 32/32，`--teeth` 五组旧实现必红；证据 `verify_shots/bug1116_1118/acceptance.json` 与两张截图） | S2 |
| verify_bug1117_prepare_nonblocking.cjs | shell/plugin-page + 外部插件 service（BUG-1117 真 UI 点播放：prepare 响应 <8s、播放列表 10s 内出现，首集字节改由 `/play` 按需准备；随后主播放槽 `readyState>=2 && videoWidth>0` 真解码，不以「秒开」换黑屏；静态 S1–S4 + 真栈 R0–R6，`--teeth` 两组旧实现必红；证据 `verify_shots/bug1117/acceptance.json` 与两张截图） | S2 |
| verify_bug1119_library_consistency.cjs | shell/series + 外部插件 service + daemon/media（BUG-1119 在线流入库与媒体库两端不一致：真栈入库后 daemon items 可按剧名搜索、条目标题带剧名与真实集号、D18 便利剧合并为一部、分集槽位/虚拟合集集序与字节路径一致；产物根取 daemon `/api/config` 下载根，堵住 `/api/media/items/:id/raw` 403；`/ohc/meta` schema=2 与 `/ohc/segment`、item raw 均 206 且 MP4 魔数真字节；CDP 真搜索渲染目标剧集且无脚本错误。静态 S1–S10 + 真栈 R0–R18 共 36/36，`--teeth` 六组旧实现必红；证据 `verify_shots/bug1119/acceptance.json` 与截图） | S2 |
| verify_bug1120_library_organize.cjs | daemon/media + shell/series（BUG-1120 库内媒体库整理：静态 S1–S13 核三端点注册、planHash/409、单事务、复用 `merge_one_source_in_tx`、标题双条件、三态排序负临时槽、`cover_item_id`、快照、规格 `coverItemId`、UI 按钮/四态/i18n；真栈造 4 对临时剧集 → preview/apply 断言标题双路径、source 消失、集序三态含交换槽、挂图随集、主图写 `cover_item_id`、冲突如实呈现、条目/字节数不变、快照回读、422/409/SQLite 注入中途失败整体回滚；CDP 走 choose→preview→confirm→done 并核「我确认把标题改为 X」、勾选前提交禁用、`getComputedStyle` 可见性、跨视图标题一致。常态 53/53，`--teeth` 11 组装回旧实现必红；证据与四张截图落 `verify_shots/bug1120/`） | S2 |
| verify_bug1130_stream_ingest_card.cjs | shell/plugin-page（BUG-1130 在线流 card 布局规格/交付一致：规格档写 card、插件仓库 ui/list.json=card、用户端实际安装 card、daemon UI 端点返回 card 四层判据 + 牙齿写回 table 必红；常态 13/13） | S2 |
| verify_bug1131_card_pagination.cjs | shell/plugin-page + 外部插件 service（BUG-1131 card 布局分页可用 + 验收链迁 card：静态 S1–S9 核分页条在渲染器顶层对 table/card 共用、分组 testid 不变、card 封面/标题/元信息 testid 齐备、list.json 保留 desc 列、1116/1118 与 1117 验收脚本已迁 card、长文本截断防撑破；`--teeth` 三组（分页退回 table 专属 / 验收退回 table testid / 删 desc 列）必红 exit 1；真栈段需 daemon+vite+远端数据源可达，否则明确 SKIP 不伪装通过；静态 9/9、teeth 12/12） | S2 |
| verify_bug1132_tg_ref_coexist.cjs | shell/plugin-page + 外部参考插件 orig-hub-tg-ref（BUG-1132 TG 参考插件并存对照：`--phase installed` 真栈 CDP 断言 `nav-tg` 与 `nav-plugin-tg-ref` 在插件组并列可见（getComputedStyle 判可见，不读 hidden）、card 页 50 张真实频道卡且标题非空/分页条在/无错误态；`--phase removed` 断言插件入口消失而内置 `tg-panel-root` 可打开；`--teeth` 旧判据只验 nav-tg 必放过「插件入口缺失态」证明新判据有牙；装/卸/重装三态实测 installed 7/7、removed 4/4、teeth 3/3，截图落 `verify_shots/bug1132_*`） | S2 |
| verify_bug1218_plugin_lifecycle.cjs | engine/plugins + tg-ref（BUG-1218 P0：注册表插件 spawn 前回环端口预检、`lastError` 独立记录与 `/api/config` 回读、30s 冷却 watchdog、tg-ref manifest/tasks 声明对齐、C1–C17 与 L1–L6 操作链基线冻结；常态 9/9，`--teeth` 6 组旧形态必须 FAIL + exit 1） | S2 |
| verify_bug1245_plugin_layout_l0.cjs | shell/plugin-page（BUG-1245 L0 布局共通化：C1 无 image 列不渲染封面区、C2 card 元信息复用统一渲染器、C3 字号≥12px/按钮≥32px、C4 error/loading/empty/page-status 互斥、C7 空态带原因、C8 封面失败统一占位；静态 8/8 + `--teeth` 6 组反向变异，`--live` 真栈 CDP 几何与占位截图） | S2 |
| ../scripts/verify_bug1385_tg_ref_core_flows.py | engine/plugins + 外部参考插件 orig-hub-tg-ref（BUG-1385「最核心的消息监听、列出、入库流程都有问题」：M1 manifest 声明 monitor+ingest、M2 监听/筛选/同步端点、M3 游标由调用方传入且不依赖进程内存、M4 消息行保留原始标题与媒体事实、M5 入库流程收集剧集/季/编号/落位、M6 POST 转发完整落位契约、M7 任务表给出失败原因、M8 上游真源端点与字段锚点；修复后 `OK 8/8`，`--self-test 8/8`，S5 突变 M2 必红；与旧 11 项判据同时绿） | S2 |
| ../scripts/verify_bug1385_tg_ref_parity.py | engine/plugins + 外部参考插件 orig-hub-tg-ref（BUG-1385「对比TG插件,功能,流程,完全不对. 所以提出NG」：G1 频道树 / G2 相册多选 / G3 筛选搜索 / G4 批量组入库 / G5 缓存过程态 / G6 账号 flow / G7 凭证只读展示内置 TG 真源（BUG-1386 方案 A，原私有 config.schema 作废） / G8 preview ticket / G9 `.ohplug` 包 / G10 全量 conformance；修复后 `OK 10/10`，`--self-test 10/10`；与核心流程判据、旧 11 项同时绿） | S2 |
| ../scripts/verify_bug1385_host_plugin_capabilities.py | engine/daemon + shell/template（BUG-1385 宿主通用能力：H1 `UI_LAYOUTS` 含 tree-stream/account、H2 前端模板类型、H3 `TemplateRenderer` 真实现、H4 selection/`$selected.*`、H5 filters 路径替换、H6 通用插件配置端点与 `ORIG_PLUGIN_DIR`、H7 代理通用且宿主零 `tg-ref` 分支；修复后 `OK 7/7`，`--self-test 7/7`，S5 突变 H1 必红） | S2 |
| ../scripts/verify_bug1385_tg_ref_gaps.py | engine/plugins + shell/template + tg-ref（BUG-1385 用户量化 NG「1/3 功能相似度」：G11a `/watermark/probe` 转发宿主 monitor/probe、G11b 宿主通用 `intent=probe` 与三态结果、G11c 内容流/详情声明动作、G12a `treeStream.shortcuts` 按 matchKey 通用渲染、G12b tree 的 saved 收藏节点、G14a 入库表单 seriesHint/episodeOverrides/watermarkVerdict、G14b 透传缓存任务、G15 零 pluginId 分支；旧实现 `2/8`、`--self-test 3/3`、修复后 `8/8`，S5 装回 `if(false)` 必红） | S2 |
| verify_bug1385_tg_ref_gaps.cjs | shell/template（同上真栈判据：R1 收藏快捷入口可见、R2 内容流水印探测动作与三态结果、R3 入库弹窗三项纠正字段、R4 无 needsConfig；真栈 `6/6`） | S2 |
| ../scripts/verify_bug1385_tg_ref_write_surfaces.py | shell/template + tg-ref（BUG-1385 第二批写面 D1/D2/D3：三要素 = service 端点 + 声明式 UI 入口 + 宿主可渲染。D1 监控标记已读/暂停 path 带 `{chatId}`、D2 筛选 CRUD 与 DELETE/PATCH 声明、D3 独立搜索页 keyword 源站筛选、G15 零 pluginId 分支；旧实现 `5/10`、`--self-test 3/3`、修复后 `10/10`，S5 摘除 `resolveActionPath` → `9/10` 必红） | S2 |
| verify_bug1385_tg_ref_write_surfaces.cjs | shell/template + tg-ref（同上真栈判据：R1 筛选/搜索/账号 tab 可见且下钻页无裸 tab、R2 筛选页 CRUD 动作可见、R3 搜索页 keyword 筛选、R4 选中频道后监控写面动作可见且 path 行值解析无 422、R5 无 needsConfig；真栈 `7/7`，有界等待 daemon 重启后首屏） | S2 |
| verify_bug1219_ingest_numbering.cjs | shell/tg-ingest（BUG-1219 缓存入库编号单一真源：组预览与弹窗共用原始 caption/fileName 的 `hintSource`，`episodeHintSource` 一路带进弹窗；`numberingMode` 为唯一生效值、自动推断只做推荐；季集号未就绪禁止提交、标签区分推荐/已选；常态 8/8，`--teeth` 7 组旧形态必须 FAIL + exit 1） | S2 |
| verify_bug1221_retry_chain.cjs | engine/daemon + shell/download（BUG-1221 重试无效：B1–B4 核 `requeue` 探测降级、状态/错误一次落库、句柄先插后 spawn；B5–B7 核 retry=downloading+true / recover=rec.status+false / 活体闸保留；B8–B9 核前端失败可见与双语 i18n；常态 9/9，`--teeth` 8 组旧形态必须 FAIL + exit 1） | S2 |
| verify_bug1222_progress_state.cjs | engine/daemon（BUG-1222 状态乱跳/高频失败：P1–P2 活体 `updated_at`/`progress_bytes` 真源与活动视图不再用 `added_at`；P3–P5 2s 哨兵只认当前句柄、字节真增长才写 `downloading + error=None`、终态前 abort+await；P6 解析超时回退直连且 BUG-562 非超时边界不破；P7 两条构造路径都初始化；常态 7/7，`--teeth` 7 组旧形态必须 FAIL + exit 1） | S2 |
| verify_bug1223_detail_bytes_refresh.cjs | shell/media（BUG-1223 下载完成后详情仍显示未缓存：S1 活跃/终态判据单一真源在 `lib/cacheStatus.ts` 且无运行时 import；S2 常驻 SSE 消费者在 cache 活跃→终态时先 `invalidateCache()` 再 `notifyMediaChanged()`；S3 失效/广播不再藏在按视图挂载的 `TgPanel`；S4 详情订阅者收 `media-changed` 重取当前剧；S5 字节判据只读 `bytesPresence`/`hasBytes`；S6 规格 V7 台账冻结；R1 真纯函数六组正向/反向。常态 7/7，`--teeth` 6 组旧形态必须 FAIL + exit 1） | S2 |
| verify_poster_pick_geometry.cjs | shell/media（M13 换图底部贴片不越出图片框：S1 唯一 `POSTER_PICK_BTN_CLASS` 真源；S2 按钮自带 `rounded-b-lg` 与父框对齐；S3 去掉 `backdrop-blur` 避免合成层绕过父级圆角；S4 聚焦环 `ring-inset`；S5/S6 两个入口都走唯一 `PosterPickButton`、无裸 `<button>` 分叉；`--teeth` 去圆角 / 装回 backdrop-blur / 改回裸 button 必须 FAIL + exit 1；常态 7/7、teeth 3/3） | S2 |
| verify_media_filter_surface.cjs | shell/media（M14 水印判定筛选唯一合法落点；M15 内容源标记归属修正：工具条条件 `!fileDomain`（媒体库全域含「全部」分类），文件域零工具条；排序只在 `tab !== 'all'` 出，避免 Explorer 列头与下拉两个入口；S1 文件域不再渲染次工具栏、无 `media-watermark-verdict-select`、无空 header 残留；S2 文件域行集不再按 `watermarkVerdict` 过滤；S3 该 testid 全文件仅 1 次且在媒体库工具条；S4 四选项来自 `WATERMARK_VERDICTS` 单一真源；S5 三个下拉无 `triggerClassName` 覆写。teeth 6 组必须 FAIL + exit 1；常态 11/11、teeth 6/6） | S2 |
| verify_poster_pick_target.cjs | shell/media（M14 换图受体分流：S1 逐帧入口只对 `pickTarget==='episode'` 开放；S2 `frame-pick-cell` 写入前有 `pickTarget !== 'episode'` 守卫；S3 仍写 `media_episode` 的 posterItemId/posterFrameIndex。依据 `media_series` 无 `cover_frame_index`，cover 目标没有帧号可写；teeth 2 组：去掉入口条件 / 去掉守卫必须 FAIL + exit 1；常态 5/5、teeth 2/2） | S2 |
| verify_preview_frame_slots.cjs | shell/media（M14 预览帧固定显示槽：S1 雪碧图外框 `h-24 w-24` + 居中；S2 浏览图外框同一尺寸；S3 两张内图均 `h-full w-full object-contain`；S4 不再残留 `h-10 w-auto` / `h-24 w-auto`。teeth 3 组：浏览图改回 h-10 / 雪碧图改 w-auto / object-contain 换 object-cover 必须 FAIL + exit 1；常态 6/6、teeth 3/3） | S2 |
| verify_tg_panel_first_paint.cjs | shell/tg（M14 TG 面板首帧即有内容：S1 三个模块级 last-known 快照存在；S2 频道/分组/监控 state 均由快照初始化；S3 三个写入口都回写快照；S4 数据加载 effect 不再以 `alive` 为门槛。teeth 3 组：装回 alive 门槛 / state 改回空数组 / 删掉快照回写必须 FAIL + exit 1；常态 7/7、teeth 3/3） | S2 |
| verify_bug1251_tg_data_flow.cjs | shell/tg + engine/tg（BUG-1251 ①②③ 主判据：静态 S1–S11 核五只读端点并发去重且各自 settle 即写、单一快照、宿主唯一更新入口 `updateTgDataOnce`、活动规则按 `newHits>0` 或本次挂载已读 / 历史全量 / 完成改名停止监听、徽标封顶 9999+ 且 `data-count` 保真、暂停监控全链路 schema→store→同步/回溯跳过→HTTP→UI→12 语 i18n、Rust 幂等/暂停单测、BUG-1253 filters 单次扫描聚合（旧逐规则 COUNT 已删 + 口径对照单测）、决策档台账；teeth 9 组装回旧实现必红。真栈 R1–R7 核五端点首次各一次、零悬挂、DOM 行数对 API 真值、**点击规则后行保留且显示已读态**、大徽标封顶、暂停/恢复真写并自清、零控制台错误） | S2 |
| verify_bug1254_wm4_function_marks.cjs | shell/media + engine/media（BUG-1254/1264/1271/1272 功能标记入口：静态 S1–S10 验主备同组件、三态 verdict、功能标记零标签符号、标签端点仍走 `media_tag`、非模态浮层、12 语与台账、同排尺寸 token、独立标签入口仍在；`--teeth` 8 组删原厂态/主备异源/verdict 夹带 title/恢复 setItemTags/TagPicker 塞回浮层/另建表/退回写死按钮/装回 36px 必红；真栈验 GET/PUT tags 与 PATCH verdict 正交并自清；`--ui` 真渲染 D1/D2 量高度差 ≤2px 且浏览器内装回 min-h-9 必红） | S2 |
| verify_bug1109_reassign_series.cjs | shell/tg + engine/media（BUG-1109 → BUG-1263 终局口径：静态 S1–S8 核 `findMediaItemsByRefs` 按发布序查全量 id、目标剧用本次选定真标题、落位读唯一选择、恒定入口不依赖登记/字节/勾选、未登记成员同一动作补登记、结果可见且台账退役第二按钮；牙齿 4 组恢复登记门槛/恢复第二按钮/缺项整条中止/去掉补登记必红。真栈 CDP R1–R7 验三态 DOM 一致、全量只 move-to-slot、集号 [1,2]、无标题回写、部分/零登记同一入口补登记，19/19；BUG-1267 后写路径不变、入口统一由共享模板渲染） | S2 |
| verify_bug1258_link_reingest.cjs | shell/tg（BUG-1258 → BUG-1263 恒定入口口径：静态 S1–S5 核链接卡唯一 `tg-link-reingest` 恒定渲染，不受登记/字节态驱动，复用重归纯函数、同弹窗处理未登记成员、动作白名单与规格台账；牙齿 2 组删按钮 / 恢复字节态门槛必红。真栈 CDP R1–R6：链接卡展开即见按钮，点击打开重归弹窗且不建规则，捕获 by-refs → 两次 move-to-slot wire，body 无标题字段、季/集逐条落位；截图 `verify_shots/bug1258/`，13/13；BUG-1267 后入口位置改为共享模板尾槽，写路径口径不变） | S2 |
| verify_bug1259_source_regression.cjs | shell/media + engine/media（BUG-1259 详情来源区严重回退，BUG-1262/1264 收敛后口径：静态 S1–S6 核来源行无 reingest、功能标记主备恢复、查看动作默认可见、媒体详情不导入 TG 域、size→落盘字节回退、台账同步；牙齿 4 组装回按钮 / 恢复门控 / 恢复跨模块导入 / 去掉 size 回退必红。真栈 CDP R1–R4：主版本预览/展开可见、展开后功能标记可见、备用源显示大小与码率、来源区零 TG 修正归属入口；截图 `verify_shots/bug1259/`，34/34） | S2 |
| verify_bug1259_primary_source_relocate.cjs | shell/media（BUG-1259 回归支线：主版本跨剧集改归入口。静态 S1–S8 核主版本展开区 `episode-source-primary-move`、onClick=`openMove([cur.itemId])`、复用既有 moveToSlot 文案/提示、备用源 move 入口仍走同一写路径、展开门控未解、顶部常驻未增按钮、规格登记；牙齿 4 组删入口/改本地假写/解门控/断备用源写路径各自必红；`--live` 真栈 CDP L1–L3 验折叠态零按钮、展开后可见有文案、点击打开既有 `series-move-dialog`；11/11） | S2 |
| verify_bug1262_module_boundary.cjs | shell/media + shell/tg（BUG-1262/1264 边界终局：静态 S1–S5 核媒体详情不导入 `TgPanel`/`TgFilterPanel`、来源行零 reingest 且功能标记主备存在、TG 弹窗与类型不导出、TG 域 A/B 入口保留、规格台账标注 D 面禁入；牙齿 4 组恢复跨模块导入/详情按钮/弹窗导出/删 TG 链接卡入口必红。真栈 CDP R1 详情来源区零跨模块纠错入口；截图 `verify_shots/bug1262/`，26/26） | S2 |
| verify_bug1263_reingest_invariant.cjs | shell/tg + shell/media（BUG-1263 修正归属恒定入口：静态 S1–S6 核规则行/链接卡恒定唯一入口、同写路径按登记状态分流且未登记补登记、归属移动不写标题、媒体详情无 TG 域导入、规格台账写明恒定；牙齿 4 组恢复登记门槛/链接卡字节门槛/取消补登记/详情重导入必红。真栈 CDP R1–R3 验 all/partial/none 三态 DOM 完全一致、零登记POST补登记、全量只 move-to-slot 无补登记 POST；截图 `verify_shots/bug1263/`，33/33；BUG-1267 把入口下沉共享模板，六面恒定覆盖见 `verify_bug1267_shared_template_reingest.cjs`） | S2 |
| verify_bug1280_registered_filter.cjs | shell/tg + engine/media（BUG-1280 命中工作台「只看已入库」过滤：静态 S1–S10 核登记态判据=media_item source=tg+ref（非字节态）、服务端一条 EXISTS 单元级过滤零 N+1、薄包装旧签名 + routes 传 onlyRegistered、wire 同源不二次推断、标题栏开关不塞副条、登记态/字节态正交叠加 + 隐藏计数可见、修正归属入口恒定、三处调用均传参、空态区分 + M13 台账 + 双语 i18n、后端单测真跑正交性；牙齿 9 组换字节态/删 registered_sql/退回旧调用/前端二次推断/塞回副条/叠加改互斥/入口随开关/翻页漏传/删后端单测必红。后端单测 `filter_registered_state_orthogonal_to_downloaded` 真跑 SQL 验 registered 与 downloaded 正交（有字节未登记仍 false）+ only_registered 过滤 + 薄包装契约。真栈 CDP R0–R5：开关渲染、默认全可见、wire 带 onlyRegistered=true、服务端过滤后 visible=1、标题栏高度 53→53 不撑高、修正归属入口常驻；截图 `verify_shots/bug1280/`，106/106） | S2 |
| verify_bug1264_function_marks_restore.cjs | shell/media（BUG-1264/1272 功能标记恢复：静态 S1–S4 核主备均挂载 `SourceFunctionMarks`、三态 verdict 齐备且零标签控件、媒体详情无 TG 域、规格台账恢复；牙齿 4 组删除主源挂载/恢复 TG 导入/写死标脏/TagPicker 塞回必红。真栈 CDP R1–R3 验入口可见、浮层三态齐备且零标签控件、标脏 PATCH 只写 `watermarkVerdict`；截图 `verify_shots/bug1264/`） | S2 |
| verify_bug1266_function_marks_e2e.cjs | shell/media（BUG-1266/1272 功能标记浮层：真栈真实 fetch 不 stub，R1 初值对落库/R2 三视口浮层在视口内/R3 标脏 PATCH 只含 verdict/R4 落库真源/R5 UI 跟随/R6 重开选中态/R7–R9 浮层零标签控件/R10 备用源同口径；夹具 verdict 在 finally 还原；截图 `verify_shots/bug1266/`） | S1 |
| verify_bug1274_marks_custom.cjs | shell/media + engine/media（BUG-1274/WM10+WM11 标记自定义：静态 S1–S8 验 listMarks/createMark/setItemMarks/getItemMarks/deleteMark、组件与 media_tag/TagPicker 零共享、浮层四锚点（输入/提交/列表/删除）、**单一显示**（无 mark-picked/mark-chip 二次渲染）、后端 media_mark/media_item_mark 独立表与路由、h-7/11px 几何、误输入内联提示；`--teeth` 7 组删输入框/换回 setItemTags/装回 min-h-9/删 createMark/装回 chips 区/删删除按钮/删误输入提示必红；`--live` 真栈输入→列表→唯一渲染→落库→标签入口不可见→重开保持→28px→超长提示→删除标记项，自清测试标记） | S1 |
| verify_bug1275_status_geometry.cjs | shell/tg（BUG-1275 + BUG-1275 NG 复报：静态 S1–S5 有更新徽标 11px/py-0.5/leading-4/rounded-md、**活动列表不再渲染「已停止」徽标**、活动列表按 doneAt 分区到历史、无 12px、默认态零徽标；`--teeth` 5 组改回 12px/去 leading-4/改 padding/装回已停止徽标/历史过滤改回全量必红；`--live` 真栈断言活动列表无 done 徽标、有更新徽标 fontSize=11px） | S1 |
| verify_bug1277_trace_hotpath.cjs | shell/lib（BUG-1277 调试开关卡顿 + NG 持续卡顿：静态 S1–S6 `trace()` 热路径不再 readBuffer()/不再整环 writeJSON(BUFFER_KEY)、有 LAST_KEY 单条同步写、有 schedulePersist+persistNow、traceDump/`__orighubTrace` 读内存缓冲、有 memBuf 真源、S7 叠层 `bg-black` 不透明无 shadow-xl；`--teeth` 4 组装回整环重写/删 LAST_KEY/删 memBuf/叠层装回半透明+阴影必红） | S1 |
| verify_bug1277_debug_panel_live.cjs | shell/media（BUG-1277 真栈：叠层常驻挂载、`bg=rgb(0,0,0)` 无阴影无 backdrop-filter、播放器起播存活、无面板逻辑错误（排除 favicon/stream410 噪声）；**不用 rAF 帧率做硬判据**——自动化窗口失焦会节流到 7–11s gap，非产品代码，方法论教训见 `feature-playback.md` §7） | S2 |
| verify_bug1278_player_idle_slot.cjs | shell/media（BUG-1278 切换后前一个视频仍出声 + NG PiP 残留：静态 S1–S4 attachIdleVideo 同时 pause+muted、槽位 ref 绑定空闲回调、applyPrefs 依赖含 activeSlot、S5 换槽时 PiP 不在新活动元素则 exitPictureInPicture；`--teeth` 4 组 ref 改回 undefined/去 pause/去 muted/删 PiP 退场必红；`--live` 真栈 R0–R3 可观测 A/B 槽、非活动槽 paused+muted、同时最多 1 个在播、无「未静音仍在播」后台元素） | S1 |
| verify_bug1295_slot_switch_race.cjs | shell/media（BUG-1295 切集瞬间活动槽仍指向旧集：静态 S1–S5 渲染期 slotPlan 双条件派生 / activeSlot 只读计划 / 旧异步 effect 移除 / 未命中翻对面槽 / 空闲槽 pause+muted 不回退；`--teeth` 3 组 activeSlot 改回字符串反查 + fallback、删 slotPlanRef、删 idle pause 必红；`--live` 高频采样点击第 3 集后 600ms，R0 命中目标、R1 点击后零「旧集占活动槽」帧、R2 目标起播后活动槽恒为目标且仅 1 个在播。修复版 5/5+8/8+8/8，装回旧实现 S2/S3 与 R1 必红） | S1 |
| verify_bug1296_go_library_landing.cjs | shell/download+media（BUG-1296 去媒体库查看只到剧集墙：静态 S1 模块级消费标记 / S2 不在 body 清依赖且无 alive 门控 / S3 异步后清信号 / S4 详情由 view+activeSeriesId 真源补齐；`--teeth` 4 组改组件 ref、恢复同步清信号、恢复 alive 门控、删详情真源 effect 必红；`--live` 真点入库行「去媒体库查看」，R0 可跳转行、R1 墙消失且出现分集、R2 聚焦被点那集、R3 无视频起播。修复版 4/4+8/8+8/8，装回旧实现 S2/S3/S4 与 R1/R2 必红） | S1 |
| verify_bug1297_taskrow_badge_alignment.cjs | shell/download（BUG-1297 完成徽标与三按钮中线对齐，v1「拉伸 Badge 到 h-8」被用户判「外框变圆、破坏样式」后回滚：静态 S1 Badge 无外部 className（尺寸由 badge.tsx M15 定尺寸原子持有）/ S2 标题行容器 h-8 items-center（对齐责任在容器）/ S3 按钮仍 size=sm / S4 badge.tsx 仍 rounded-full；`--teeth` T1 加回 h-8、T2 去容器 h-8、T3 去 items-center 必红；`--live` 真栈量 getBoundingClientRect，徽标 18–26px 紧凑胶囊、按钮 30–34px、中线差≤1px。实测 badge=22/mid=149 对 buttons=32,32,32 / 149,149,149。元教训：v1 判据曾把错误实现写成 PASS 断言 = 给错误背书，新判据只断言可观察契约 + 反向证伪） | S1 |
| verify_bug1298_tg_focus_landing.cjs | shell/tg（BUG-1298「在 TG 中查看」跳转焦点被自身 effect 的依赖churn取消：与 BUG-1296 同构——effect body 清自身依赖 + `cancelled` 门控，且 channels/monitoredSet 变化时异步加监控必然触发 cleanup 丢弃落地。静态 S1 模块级 token / S2 token 判重占位 / S3 无 cancelled-cleanup / S4 落地三件套 / S5 channels 未加载不占 token；`--teeth` T1–T4 装回旧实现必红，实测旧实现 S3 变红） | S2 |
| verify_bug456_unfiled_go_library.cjs | shell/download+media（BUG-456「去媒体库查看」对已入库但 seriesId 空的剧集内容弹单项详情框：真源 item 4115 237MB bytesPresence=present 带剧集标题+`#老丈人走后` 标签，但 TG 普通缓存任务只入库不归档 ⇒ seriesId=null。静态 S1 token 模式不回退 / S2 原 seriesId 路径保留 / S3 空 seriesId + 标题唯一命中兜底 openSeries / S4 命中数===1 才跳否则 setDetailItem / S5 目录走 loadSeriesCatalog 唯一真源；`--teeth` T1–T5 装回旧实现必红；`--engine` E1 BUG-1294 无字节自愈闸保留（不靠自愈伪造归档）；`--live` dev hook 注入 4115 ref，R0 落剧集详情 ep=19 无单项框 / R1 标题正确 / R2 无残留；反向突变去掉兜底后 R0/R1/R2 全红 dialog=true。14/14。**刻意不改引擎**：补跑 file_items_into_series 会按 tg:named 键建重复剧集，正是 12-07 清理的问题；存量归到 1483 具体集号待用户拍板） | S1 |
| verify_bug1279_mark_verdict_exclusive.cjs | shell/media（BUG-1279/WM12+WM13 内置三态与自定义标记互斥 + 来源行常驻显示 + 存量共存自愈：静态 S1–S5 `markVerdict` 写 verdict 后清 marks、`toggleMark`/`addMark` **最终有标记即清 verdict**（WM13 推翻 0→≥1 窄判据）、取消到 0 不恢复旧 verdict、两类各走 `patchMediaItem`/`setItemMarks` 不碰 tag；S6 常驻摘要显示标记名、S7 按钮 textContent 恒为「功能标记」、S8 `repairedRef` 自愈存量冲突、S9 冲突态点已挂标记＝保留标记清 verdict；WM14 S10–S13 徽标位 1:1 替换（主备 `FunctionMarkBadge` + `useItemMarkLabels` 独立真源 + 写入广播 + 旁路摘要退役）；`--teeth` 9 组装回正交/删徽标位/污染按钮/删自愈/删保留分支/换 media_tag/装回旁路摘要必红；`--live` 自建一次性标记，R3 列表显示标记名、R1 勾选后 verdict=0、R4 **原 verdict 徽标位**显示标记名、R2 点标脏后 marks=[]、R5 徽标位不再显示该名、R6 构造 `marks=[V]+verdict=1` 存量冲突后打开详情 ⇒ 自动归 0 且徽标位原位显示 V；结束恢复初始态并删除测试标记） | S1 |
| verify_bug1208_ohc_marker.cjs | engine/media + shell/media（BUG-1208 OHC 归属事实出口 + BUG-1291 判据牙齿补强：C1 归属表双登记、C2 create_ohc 成功后非静默登记、C3 三出口附 `packedOhcIds`、C4 判据取落库事实禁用 size/contentType 替身、C5 双语法齐备、C6 方案档决策点、C7 登记失败如实报错；**C8 槽位可见文本恒为 `OHC`（BUG-1289 复报形态）、C9 状态位先在 status-slots.json 登记**；`--teeth` 七组装回旧实现逐项必红，含 M6 长文案 / M7 删登记） | S2 |
| verify_bug1292_monitor_stat_origin.cjs | shell/tg + engine/tg（BUG-1292 监控 +N 统计起点：静态 S1 两处计数 SQL 都带 `stat_from_at` 窗口、S2 迁移把存量起点推到库内最新而非留 0、S3 新库 schema 自带列、S4 重置 `MAX(stat_from_at, …)` 只进不退、S5 `POST /api/tg/monitor/stat-reset` 已注册、S6 徽标挂 `data-since` 且文案「自 X 起」、S7 节头「重新统计」动作且无监控禁用、S8 两 locale 键齐、S9 前端 API 同端点 + `statFromAt` 类型、S10 Rust 单测 `bug1292_stat_origin_resets_accumulated_count` 真跑窗口收窄；`--teeth` 6 组（去窗口条件/迁移不清欠账/重置直接赋值/徽标不挂起点/撤按钮/撤端点）必红，常态 10/10；`--runtime` 打真栈 5 项（字段在 / 端点 ok / 重置归零 / 起点落库 / 重复重置幂等）；`--shot` 真浏览器 6 项（按钮挂载 / 可见 / 文案 / 可用性 + 徽标 data-since 与 title，无徽标时记 SKIP 不冒充通过） | S2 |
| verify_bug1289_ohc_badge_slot.cjs | shell/media（BUG-1289 OHC 归属标固定状态位：静态 S1 状态位先登记 status-slots.json 且锚点一致、S2 槽位可见文本恒为产品标 `OHC`、S3 计数只在 `data-ohc-count` 属性、S4 说明句只留 tooltip、S5 无旁路摘要、S6 无归属不渲染、S7 判据读文本/id 而非只数存在；`--teeth` 5 组装回长文案/删登记/计数入文本/旁路摘要/删属性必红，常态 7/7） | S1 |
| verify_bug1267_shared_template_reingest.cjs | shell/tg（BUG-1267 修正归属下沉共享模板：静态 S1–S8 核唯一出口 `TgCardReingestButton`、TgCardRow 固定尾槽必填 `onReingest`、TgHitUnit 透传、规则行/成员行/命中/链接卡/单条气泡/相册六锚点齐全、各面零手写按钮、写路径仍在 TG 域、媒体详情禁入、规格台账同步；牙齿 7 组删共享出口/改可选/挪回详情/手写第二按钮/删命中或相册锚点/详情重导入必红。真栈 CDP R1 用户截图同款搜索命中展开卡唯一「修正归属」、R2 频道流单条与相册各一颗、R3 点击相册入口打开同一目标弹窗；截图 `verify_shots/bug1267/`，67/67） | S2 |
| verify_bug1261_notification_jitter.cjs | shell/media + spec（BUG-1261 → BUG-1276 → BUG-1306 收窄：静态 S1–S4 分集无字节仍走 `series-cache-missing`、**组缺口不再推通知**、组缺口详情提示已撤档、规格登记 BUG-1261/BUG-1276；牙齿 2 组装回 series-gap 通知/装回详情缺口 UI 必红。原真栈通知序列探针已无观测对象，随判决收窄下线） | S1 |
| verify_bug1260_daemon_identity.cjs | shell/daemon（BUG-1260 启动慢：静态 S1–S6 核 daemon `/health` 身份判据 status+version+build+startedAt、裸 200 不再是活体、spawn 就绪必须比对本次 spawn 时刻、旧 startedAt 判否、两条反向单测与规格；牙齿 4 组删身份字段/退回裸 200/spawn 退回 daemon_alive_on/startedAt 恒真必红。真栈探针 R1–R3 从 `daemon.endpoint` 与 `/api/config` 解析端口，捕获 daemon 19786 与 TG 19787 状态码+响应体，同判据能区分两者；证据 `verify_shots/bug1260/`） | S2 |
| verify_bug1257_filter_state_not_clear.cjs | shell/tg（BUG-1257/1273 M9–M11 收集规则状态不是清除且默认态不冗余：静态 S1–S9 核 `shownRules` 全量、异常态徽标、历史行可点开命中、历史零状态胶囊、活动行零「监听中」文字徽标；teeth 6 组装回 `newHits>0` 过滤 / 删历史 onClick / 删异常态徽标 / `readFilterIds` 当可见性 / 历史状态胶囊 / 活动行监听中徽标必红。真栈 R1–R8：全量规则进 DOM、历史全量可点开命中、历史零胶囊、活动行零监听中、零控制台错误） | S2 |
| verify_tg_filter_only_missing.cjs | shell/tg（M14 TG 筛选只看缺失 + M15 修正：S1 `onlyMissing` 状态与 `tg-filter-only-missing` 开关存在且**在标题栏不在副条**（副条只放匹配说明，塞复选框会撑高破坏布局）；S2 `visibleUnits` 过滤判据用 `m.downloaded`，与 `ingest()` 下发的 `!m.downloaded` 同源；S3 列表渲染走 `visibleUnits`；S4「全都有字节」空态与「没有命中」分开；S5（BUG-1231 反转）单元标题 = TG 内容标题原文：`rawTitleOf`（caption 首行→文件名）唯一真源，折叠行 `unitRawTitle` 与展开行 `hitTitle` 共用，零 `cleanTitle`/`unitDisplayTitle`/「集号未知」注入。teeth 7 组必须 FAIL + exit 1；常态 8/8、teeth 7/7） | S2 |
| verify_tg_precheck_boundaries.cjs | shell/tg（2026-12-21 D1-A/D2-A/D3-A/D4 静态主判据：L1 真跑 `filterMedia.ts` 纯函数，验 photo/text 零 probe 受体、video 去重、免费宽高/mime 不丢、批量计数不越界；L2 验组件本地媒体过滤、批量按钮锁/进度、无 video 禁用与契约字段，且 SQL 仍 caption-only；L4 验 `resolveAutoRule` 第一顺位 byTitle。`--teeth` 11 组旧实现/破坏变异全红 exit 1；常态 PASS） | S2 |
| verify_tg_precheck_boundaries_live.cjs | shell/tg（同上真 DOM 判据：依赖 dev 5180，默认夹具 `回复术士的重启人生`＝5 个 video 受体 + 1 个无媒体单元，覆盖无媒体默认隐藏、显式查看、底栏零预检入口、批量按钮 disabled/aria-busy/N-M、在途重复点击不二次请求、无媒体单元显式查看仍不可勾选、结束解锁与去 aria-busy 反向证伪；常态 10/10，浏览器必关闭） | S2 |
| verify_tg_filter_count_source.cjs | shell/tg（BUG-1391 统计读数同源静态主判据：L1 真跑 `filterCounts.ts::resolveFilterCounts` 纯函数，验截图同款 15 夹具下剧集条 count 不含 noVideo、选中槽可见数=槽 count、空态四原因分支；L2 验组件三处读数全走 filterCounts、data-total 不读 units.length；L3 验规格/契约/文案同步。`--teeth` 4 组改回过滤前 units 全红 exit 1；常态 PASS） | S2 |
| verify_tg_filter_count_source_live.cjs | shell/tg（同上真 DOM 判据：依赖 dev 5180，默认夹具 `红尘之殇`，逐槽点剧集条验 count=点击后可见行数、工具行 data-total 与可见集同源、空态文案按真实原因、data-total 篡改反向证伪；常态 6/6，浏览器必关闭） | S2 |
| verify_bug1231_filter_title_raw.cjs | shell/tg（真实运行栈 CDP：抓 `/api/tg/monitor/filters/{id}/messages` 原文 vs 面板 DOM 标题逐行比对，零清洗零拼接、无 M15 注入串；截图 `verify_shots/bug1231_filter_title_raw.png`） | S2 |
| verify_statusbar_no_progress_strip.cjs | shell/shell（M15 状态栏上方莫名绿线：那条线是 BUG-004 全局聚合进度条 `h-0.5` + `bg-accent` 在 100% 满宽时的形态，与底栏 `main.status` 四个数字重复。S1 状态栏存在；S2 `totalTasks/doneTasks/globalProgress/hasProgressTasks` 四个派生量已删；S3 footer 上方无 `bg-accent`；S4 无 `h-0.5` 条。teeth 2 组：装回横条 / 装回派生量必须 FAIL + exit 1；常态 4/4、teeth 2/2） | S2 |
| verify_download_badge_no_squish.cjs | shell/download（M15 长标题把「完成」徽标挤成竖排：S1 Badge 基础类带 `shrink-0` + `whitespace-nowrap`，仍是 `rounded-full`；S2 TaskRow 标题 `<p>` 是 `min-w-0 flex-1 truncate`（`min-width:auto` 会让 truncate 失效、改压右边徽标）。teeth 3 组：去 shrink-0 / 去 whitespace-nowrap / 去标题 min-w-0 必须 FAIL + exit 1；常态 6/6、teeth 3/3） | S2 |
| verify_tg_credential_active_source.cjs | shell/tg（M15 凭证内置值与脱敏：S1 `validateTgCredentials` 接收 `source`（默认 none）；S2 `hasActive = source !== 'none'`；S3 api_id/api_hash 空 + hasActive ⇒ 合法（留空 = 沿用当前值）；S4 掩码行 `data-active` 且 hash 仍是 `type="password"`；S5 两框都空且 hasActive ⇒ `nothingToSave`，保存按钮禁用并显示「当前已生效」。teeth 4 组：退回三参数 / 去掉任一 hasActive 豁免 / 允许空操作保存必须 FAIL + exit 1；常态 8/8、teeth 4/4） | S2 |
| verify_bug1082_1083_sources.cjs | media/series（BUG-1082/1083 手动方案：D1=B 只给「推荐切主」不自动改、零后端迁移；D2=A 同 `contentHash` 来源分组默认收起且子项 testid 不变；复报修正 C：组头常驻每条来源的跳转 TG / 查看入口。静态 C1–C9 核画质真源 `recommendPrimaryItemId` 短边>码率>字节、无自动 switch effect、分组键/hidden 契约、组头逐条快捷入口、ui-entries/i18n/规格台账；`--teeth` 10 组变异各必判红） | S2 |
| verify_bug1062_config_no_storm.cjs | shell/config（BUG-1062 /api/config 请求风暴：网络失败时 request() catch 每失败都触发端口自愈，旧实现拿 config 做 5 端口探活 ⇒ 实测 25 次/60s，打穿 BUG-985「稳态零 config」。静态 S1–S4 核广撒网只用 /health、config 只在 health 通过分支发一次（BUG-616 僵尸判据保留）、自愈仍触发、去重契约未坏；`--teeth` 去 health 前置 / 删 config 确认 ⇒ S1/S2 必红；常态 5/5、teeth 7/7） | S2 |
| verify_bug1061_favorite_sync.cjs | media/series（BUG-1061 收藏点击没有反应：SeriesCard.toggleFav 只翻本地 fav + PATCH，不回填父级 series，收藏 TAB 按 `series[].favorite` 过滤 ⇒ 星亮了但收藏页找不到。静态 S1–S4 核成功分支上报 onFavoriteChange、失败回滚保留、调用点 setSeries 回填 + 作废缓存、过滤真源不变；`--teeth` 删上报 / 删父级回填 ⇒ S1/S3 必红；常态 4/4、teeth 6/6） | S2 |
| verify_bug1063_range_landing.cjs | tg/ingest（BUG-1063 区间标题回归：组内序 EP14 EP14 / 底部 EP14–EP14。纯模块 P1/L1–L4 核 `parseEpisodeRange` 起点 13、终点 14，两视频展开 13/14 不切 13-1/13-2，单视频保留 episode_no_end；静态 S1–S4 核 parseEpisodeHint 委托共享解析器、min/max 由 collectHintSlots 派生、TgFilterPanel 组内序读 buildLandingRows、图片选择器已删；`--teeth` 旧四正则取尾 + 旧切分必须判红；常态 9/9） | S2 |
| verify_bug1064_image_host_binding.cjs | tg/ingest（BUG-1064 图片归属 = 宿主视频：S1–S4 核弹窗无 `tg-photo-target` / `photoTargets` 提交、TgFilterPanel photos 仅绑定、api/tg.ts 标退役；D1/D2 核设计文档与 MEDIA-RULES 新裁定；E1 核后端 `register_photo_slot` 宿主视频挂图路径仍在；`--teeth` 内存装回独立选择器 ⇒ S1 判红；常态 7/7） | S2 |
| verify_bug1065_cors_origins.cjs | api/cors + settings（BUG-1065 WEB 访问源动态增删：独立端口 + 独立 data 根启动真实 daemon，OPTIONS/GET 真发 Origin 头；未加入 LAN 源被拒 → PUT 加入后立即放行 → 内置本机源保留 → 非法 origin 422 → 清空后立即失效 → toml 持久化；`--teeth` 内存静态白名单桩装回旧实现，S3 必红；常态 10/10） | S2 |
| verify_bug1066_append_continuation.cjs | tg/ingest（BUG-1066 追加续号：已有 EP1–EP5 + 新批标题 1~5 + append ⇒ EP6–EP10；byTitle 保留旧绝对语义；单视频区间平移、多视频区间展开、同号切分保持、空季退化、custom 忽略绝对号；静态 S1–S5 核四模式互斥、标签/help/warning 读 effNumbering、后端映射、组内序仍 byTitle；`--teeth` 装回 append 按标题绝对号 ⇒ L1 必红；常态 16/16） | S2 |
| verify_bug1066_live.cjs | tg/ingest（BUG-1066 真栈 CDP：注入 5 条视频组 + S1E999 目标剧，真实弹窗默认推断 append、落位 EP1000–EP1004、TAB/help/warning 同说续排；切 byTitle 后落 EP1–EP5 且标签联动；截图 `verify_shots/bug1066/append.png`、`by-title.png`） | S2 |
| verify_bug1056_unplayable_state.cjs | media/series（BUG-1056 状态不漏：真栈 592 集有 75 集(12.7%)有字节但 directPlayable=false 误报绿灯。静态 S1–S7 核后端 EpisodeView 下发 directPlayable、前端 EpPlayState 含 unplayable、判据读 ep.directPlayable===false、橙色独立配色、双语 i18n、title 排除矛盾词；数据 D1/D2 按后端黑名单复算真栈库；`--teeth` 两组反向变异必红；常态 11/11） | S2 |
| verify_bug1059_cover_paginate.cjs | media/series（BUG-1059 换图器滚动加载：静态 S1–S5 核分批常量、slice 截断、触底 onScroll、hasMore 判据、后端 offset 参数；`--runtime` 真栈 CDP 首屏渲染 40 < 总数、滚动到 80、hasMore 正确；`--teeth` 去 slice 必红；常态 8/8） | S2 |
| verify_bug1060_episode_image_paginate.cjs | media/episode（BUG-1060 挂图选择器分批渲染：静态 S1–S5 核 RENDER_BATCH、slice、onScroll、hasMore、锚点；`--teeth` 去 slice 必红；常态 6/6） | S2 |
| verify_bug1057_sprite_loop.cjs | media/series（BUG-1057 换图器候选全禁用：SpriteThumb 静态 S1–S5 核回调用 ref 持有、effect 只依赖 itemId、三处经 cbRef.current、disabled 绑 !ready、每挂载独立 AbortController 判活（非共享 alive 闭包）；`--teeth` 把回调改回不稳定 ⇒ S1 判红；常态 5/5、teeth 2/2） | S2 |
| verify_bug1057_live.cjs | media/series（BUG-1057 真栈 CDP：L0 找含 video 候选剧集；L1 6s 内 /sprite 请求有界（无无限循环）；L2 video 候选 ready=1 且 disabled=false（用户能换图）；L3 稳态 3s 请求增量=0；截图 `verify_shots/bug1057/cover-picker-ready.png`） | S2 |
| verify_bug1201_preview_frames.cjs | media/series（BUG-1201 一键生成雪碧图 / 视频抽帧浏览图：静态 P1–P12 核详情入口、DialogShell 面板、POST 批量端点、唯一生成真源 `ensure_sprite_manifest`、无第二套 ffmpeg、daemon 注册、播放期零 ffmpeg、`SpriteThumb` key 重挂载且 effect 只依赖 itemId、`data-ready=0` 不可点、双语占位符、UI 登记、模块规格、前后端状态枚举一致；`--teeth` 六类反向变异（绕开真源 / 可点坏候选 / 播放期抽帧复活 / 状态折叠 / 端点改 GET / 去重挂载 key 删除）各必判红；常态 17/17、teeth 6/6） | S2 |
| verify_bug1050_error_feedback.cjs | shell/通用（BUG-1050 + BUG-1054 合并验收：错误浮层唯一宿主=右下角 `NotificationCenter`、E2 上下布局、E4 播放静默保留；**BUG-1054 用户新裁定推翻 E3**：右下角弹窗一律按 ttl 自动消失、无清除按钮，错误无 ttl 由 store 补 5s 默认值，「删除/清除全部」只在小铃铛面板。静态 S1–S6 + 真栈 R1–R4（错误 toast 60ms 在场→460ms 自动消失且 store 仍保留→铃铛单条删除/批量清除→viewer 内 setError 零通知）+ 七组内存反向变异各必判红；常态 22/22、teeth 7/7；截图 `verify_shots/bug1050/error-toast.png`） | S2 |
| verify_bug1055_panel_close.cjs | shell/通用（BUG-1055 小铃铛面板独立关闭按钮：静态 S1-S5 核「清除全部」与关闭按钮分离、关闭只 setOpen(false) 不调 clearAll、ui-entries 登记；真栈 R0-R7 开面板→点 `notification-panel-close`→面板消失且 store 通知仍在→铃铛可再开；`--teeth` 删按钮 testid 必判红；常态 13/13、teeth OK；截图 `verify_shots/bug1055/panel-open.png`） | S2 |
| verify_bug1052_ep_landing.cjs | shell/tg（BUG-1052「缓存入库 EP 计算黑洞」单一真源回归，BUG-1066 修订四模式语义：F1 `byTitle` 保留标题绝对号 1..5、F1b `append` 有标题号也从目标季尾部续 4..8、F2 无号续尾、F3 custom 从起点递推；S1–S5 核集行/forecast/help/mode/告警同源且 submit 下发 landingRows；`--teeth` 装回 append 按标题绝对号 ⇒ F1b 红 exit 1；常态 10/10、teeth 1/1） | S2 |
| accept_fast_switch_format_bug795.cjs | media/playback（BUG-795 + BUG-1048：格式结论按 item id 缓存、播放器恒挂载、预载 URL 与实际选源对齐。真栈 warm→hang CDP：A0/A1 第 1 集挂出；B1 ★ 快速切集播放器不卸载且不回退 seed 旧源；B1b ★ 两个进度圈恒 0；B2 在途 `/format` 真 abort；B3 当前集 src 且无圈。`--teeth` 装回「fmt 未定不渲染播放器」旧闸门 ⇒ A1/B1/B3 红 exit 1；常态 8/8。证据 `verify_shots/bug795/trace-fast.json` / `trace-fast-teeth.json`） | S2 |
| accept_tg_playback_sequence_bug950.cjs | shell/tg（BUG-950「播放应该是干净的」：直接 bundle 产品同款纯模块 `domains/tg/playbackSequence.ts`，用 36 条真实形状 feed（多相册单元 / 单发 / 混型 / 跨频道同 groupId / `loadOlder` 追加 20 条）断言 B1 点 vA1 只给 `[vA1,vA2]`、B2 组内末条不跨单元（BUG-137 连播已撤销）、B3 滚更早历史后序列不变、B4 单发恰好 1 条、B5 同型、B6 `file`/`text` 空序列、B7 每条可播项 index 有效、B8 `(chatId,groupId)` 不跨频道串组、B9 旧实现 12 条 vs 新实现 2 条、B10 单发不并组；`--teeth` 把生产查询器换回 `legacyWholeFeedSequence`（真代码路径，非注释）⇒ B1/B2/B3/B4 四红 exit 1；常态 10/10） | S2 |
| accept_online_zero_frame_bug951.cjs | shell/playback（BUG-951「媒体库 HEVC 直出、TG 直流首帧被误判成编码不支持并停载」：bundle `lib/decodeHealth.ts` 断言 P1 本地 12s 预算未动（BUG-224 回归）、P2 在线流未缓冲到字节等 60s 仍 `awaiting-bytes` 不判死、P3 已收到字节按 45s 预算、P4 `MEDIA_ERR_SRC_NOT_SUPPORTED` 任何形态立即判死、P5 有画面/元数据未就绪不判死、P6 本地停载兜底仍在、P7 文案按 `(decode, reason, onlineStream)` 分流；S1–S10 静态核 `ViewerItem.delivery`/`fallbackDelivery` 显式声明 → `TgPanel.toViewerItems` → `MediaViewer` → `VideoPlayer.useDecodeHealth({onlineStream})` → `budget-exhausted` 提前返回不停载 → 双 locale 中性文案，并确认 `compatSrc` 兜底仍在、HEVC 已移出黑名单（BUG-1078）；S10 专测「已缓存 TG 条目降级到在线流后投递声明跟着换」，堵住 12s 预算从后门复发的漏洞；`--teeth` 从源码副本剥掉三处 BUG-951 补丁重新编译成旧模块 + 剥掉产品侧接线 ⇒ P2/P3/P7/S1–S6/S8/S10 十一红 exit 1；常态 17/17） | S2 |
| accept_ingest_landing_bug952.cjs | shell/tg（BUG-952「缓存入库 fromStart 落位号口径不一：徽标 EP1 / 集行 EP2 / 标题第2集」：bundle `domains/tg/ingestLanding.ts::ingestRowLanding` 断言 F1 fromStart 标题含 EP3 提示首行落位=3 且逐行 3/4/5（非 1/2/3）、F2 无提示退化 1/2/3、F3 append 接末尾 8/9/10、F4 custom 5/6/7、F5 逐行 override 优先、F6 标准:181 反向证伪「标题含 EP3 的行落位号=3」；S1–S3 静态核 `TgPanel` import 纯函数 / 徽标 `seqNo` 走纯函数且无 `i+1` 硬编码 / `submit` 合并下发 `mergedOverrides`；`--teeth` 把 fromStart+有提示路径换回旧纯行序 `i+1`（忽略 minHint）⇒ F1/F6 两红 exit 1；常态 9/9） | S2 |
| ../../scripts/verify_bug935_proxy_split.py | engine/daemon + shell/settings（BUG-935 v5「**顶层全局 ⇄ 独立互斥排他**」：A0–A14 真栈 live —— 缺省 Global + 总开关关、全局开代理两通道统一走唯一地址、全局关代理统一直连、全局模式携带 per-channel 字段 400、独立模式每通道 direct/global/custom 三档（含 TG 走代理下载直连）、四类非法写 400 且零副作用、defaults 同形、夹具逐字段自清；B1–B14 静态门覆盖后端真源/拒绝路径/UI 模式二选一与通道锁定/前端 wire/文案/契约；`--self-test` C1–C14 装回旧实现必红） | S2 |
| ../../scripts/verify_zero_876_tg_proxy.py | engine/daemon + shell/settings（BUG-876「配置代理必须真生效」静态链：A1–A7 顶层策略/七键写盘/env/`channel_url()`/存量迁移；B1–B4 `resolve_tg_env()` 按策略分支 + 来源标签同源 + 无 `tg/config.json` 回落；C1–C8 请求体、全局模式 400、零副作用、同写锁前后 `resolve_tg_env()`、重启、diag 回读、`proxy_out()`；D1–D6 前端；E1–E2 契约；`--self-test` 7 项全量反向突变必红；27/27） | S2 |
| shot_bug935_proxy.cjs | shell/settings + shell/download（BUG-935 v5 CDP 真截图：全 testid 导航；结构断言模式二选一恒可见且互斥、缺省 Global、全局模式通道区锁定且无 per-channel 选择器、独立模式才出现两条三档；六张图 —— 全局缺省 / 全局开代理 / 切独立 / TG 走统一地址下载直连 / 下载独立设置才出现第二地址框 / 新建下载徽标由引擎 `strategy` 派生；证据 `verify_shots/bug935/01-global-default.png` … `06-add-dialog-badge.png`） | S2 |
| shot_bug953_notification.cjs | shell/通知中心（BUG-953 CDP 真截图：dev 钩子 `window.__origPanel.openSeries(<活库剧集>)` 打开有缺口剧集触发 BUG-942 warn toast；断言 toast `rect.bottom <= innerHeight-32`（不压 `h-8` 状态栏，装回旧 `bottom-3` 必红）+ toast 背景实底 alpha===1（旧 10% 透明底必红）+ 静态门 `NOTIFICATION_KIND_STYLE` 无透明 toast 底色；证据 `verify_shots/bug953/01-toast-above-statusbar.png`） | S2 |
| shot_bug955_move_inputs.cjs | shell/剧集（BUG-955 CDP 真截图：统一 Input 模板收敛 —— 移动弹窗季号/集号框断言 computed `appearance===textfield`（原生 spinner 已被模板抑制，装回裸 input 必红）+ 高度 32px（h-8）+ 边框 0px（禁手写框）+ 静态门 SeriesDetail/TemplateRenderer 无裸 `<input type="number">`、input.tsx 含 spinner 抑制类；证据 `verify_shots/bug955/01-move-dialog-template-inputs.png`） | S2 |
| shot_bug956_move_preview.cjs | shell/剧集 + engine/media（BUG-956 CDP 真截图：链 B 落位预览实时取数 —— 静态门禁 `setMoveTargetEpisodes(detail.episodes)` 复用捷径（装回旧实现必红）+ live 断言已占 S1E1 预览必须报「该集已有…」不得画成「该集当前为空」；链 A 随迁回归 `cargo test -p orig-media --lib bug956`（装回级联删光必红）；证据 `verify_shots/bug956/01-move-preview-live-occupied.png`） | S2 |
| verify_bug907_proxy_support.cjs | engine/plugins + shell/settings（BUG-907 `proxy_support` 三态：静态契约 + 三组反向变异、release 与 `bin/*.pending` sha256 对账、真实 `/api/config` 显式分状态；CDP `addScriptToEvaluateOnNewDocument` 注入 `/api/config` 数据夹具驱动真 React —— ffmpeg none 隐藏 / ytdlp optional 显示 / ffmpeg=optional 反向变异出现 / 全 none 消失，三张真截图；引擎未 apply 时 `ENGINE_PENDING` 不假绿，`BUG907_REQUIRE_ENGINE=1` 强制；33/33） | S2 |
| verify_bug908_recache_gap.cjs | engine/daemon（BUG-908 recache-gap 恒 503：零夹具探针 POST 不存在剧集 id —— 旧二进制任何 id 恒 503 `no MTProto client in daemon`，新 proxy 应 404 `series not found`；静态契约含 proxy 不调 `ensure_authorized` + 装回旧 handler 判红；产物 sha256 对账；未 apply 时 `ENGINE_PENDING`，`BUG908_REQUIRE_ENGINE=1` 强制；12/12） | S2 |
| verify_bug909_move_button_hitarea.cjs | shell/tg（BUG-909 缓存入库 ▲▼ 命中区：真实弹窗 14 颗按钮 `getBoundingClientRect` 全 28×28 ≥26；反向变异在真 DOM 装回**完整旧实现**（旧类 + Unicode 字形，BUG-914 后只换类会假绿）退化为 <20px 判红、恢复后再测；vite 模块码反向变异；真截图 2 张；无 TG 夹具 `NO_FIXTURE` exit 2 不假绿；15/15） | S2 |
| verify_bug914_move_icon_standard.cjs | shell/tg（BUG-914 ▲▼ 图标标准：vite 模块码断言 lucide `ArrowUp`/`ArrowDown` 16px + 无 `▲▼` + 热区 28×28 不回归，两组反向变异（缩到 12px / 装回 Unicode 字形）判红；CDP 真 DOM 量每颗按钮内 svg 16×16（±2px）、按钮 28×28、textContent 无字形、**所有 path 联合 bbox 可见笔画 ≥8px**（Chevron 细笔画 ~4.7px 必红）；真 DOM 反向变异换回字形使 `hasSvg` 判红、换回 Chevron 细笔画使 inkH 判红、恢复复测；真截图 2 张；无 TG 夹具 `NO_FIXTURE` exit 2；22/22） | S2 |
| verify_bug916_ingest_dialog_standard.cjs | shell/tg + docs/standards（BUG-916 页面三件套：`ingest-dialog-standard.md` 原型框图 / 设计标准 D1–D6 / 实现标准 px 级表 ≥15 行 / 页面模板 / 反向证伪清单；三组反向变异（删原型章 / 删实现章 / 抹掉 px 数值）判红；vite 服务模块码核对 `tg-filter-cache-dialog`/`-order`/`-numbering` 三个真实落点，证明标准非空文档；21/21） | S2 |
| verify_bug913_single_form.cjs | shell/tg（BUG-913「只允许标题 + 内容 + 带圈 ?」：A 段 vite 服务模块码断言两段违规整句消失、区块标题「顺序」+ 带圈 `?` + 「落位」标题值成对、季号/剧集目标同族整句一并收口，四组反向变异（装回两段旧句 / 删带圈 ? / 装回季落入句）判红；B 段 CDP 真弹窗实测 DOM 无七类违规整句、`tg-filter-cache-order-help` 为无边框圆形 `?` 且有说明、`tg-filter-cache-forecast` 为「落位 + 季 1 · EP1–EP7」两 span、顺序行 7 条；C 段真 DOM 写回旧句使断言判红并恢复复测；截图 `bug913_single_form.png`；无夹具 `NO_FIXTURE` exit 2；23/23） | S2 |
| verify_bug912_token_multiselect.cjs | shell/tg（BUG-926 拆分片段多选 = 标题 `A B` + **筛选永远按标题**：A 段 vite 模块码断言 `setQuery(next.join( 存 1 处、`splitTitleSegments(splitBase.trim())` 派生候选、无 `pickedTokens`、无 `splitTitleSegments(trimmed)`，四组反向变异（筛选换回勾选集合 / 删掉 chip 写标题 / 装回 pickedTokens / 候选退回从当前标题拆词）逐项判红；B 段 CDP 真弹窗：勾第 1 个 ⇒ 标题 = 该片段且**候选片段数不变**（8→8，旧实现塌成 1 个 ⇒「选中 2 个」物理不可能）、勾第 2 个 ⇒ `A B` 带空格、取消第 1 个 ⇒ `B`、清除 ⇒ 回打开时标题、**勾选 A 但标题改成无关词 ⇒ 0 命中**（证明筛选跟标题不跟勾选）、标题改回命中片段 ⇒ 重新命中；C 段真 DOM 反向变异：改标题后「标题 = 勾选拼接」判红、手写标题清空勾选、重选后复绿；真截图 `bug912_chip_title_pair.png`（两个 chip 高亮 + 标题 = 两段空格连接）；无夹具 `NO_FIXTURE` exit 2；44/44） | S2 |
| verify_bug915_season_episode_rows.cjs | shell/tg（BUG-915 季/集各一行 + 季号取集合最大值：A 段 vite 模块码断言 `maxSeasonNo = max(...seasonNos)`、无 `seasonCount + 1` 残留、季/集两行 testid 齐备、撞位按季内 `epMaxInSeason`、两行各带带圈 ?，三组反向变异（换回 seasonCount / 删集行 / 撞位改回全剧 episodeCount）判红；B 段 CDP 真弹窗 + 浏览器内拦截 `/api/media/series/<id>` 的季号夹具（季 {1,3}，零写入）：**当前最末季读数 3（计数法会给 2）**、**新建下一季 4（计数法会给 3，撞已有季）**、自定义手填 7 ⇒ 读数 7、季 3 已有 EP1–EP2 时 EP1–EP7 自动判「需确认」并展开、空季自动折叠、两行 `top` 不同且等高 28px、集行区间宽度 = 顺序区视频条数 7、模式 radio 与手填框 testid 不撞车；C 段真 DOM 三组反向变异（隐藏季行 / 集行拉到 52px / 季号文本改成计数法 2）逐项判红后恢复；真截图 `bug915_season_episode_rows.png`；无夹具 `NO_FIXTURE` exit 2；47/47） | S2 |
| verify_bug927_input_inline.cjs | shell/tg（BUG-927 行内小尺寸输入框与 `EP n` 徽标同盒模型：A 段断言 `INLINE_CONTROL_GEOMETRY` 已导出且带 `h-[19px]` / `px-1.5` / `py-0` / `text-[11px]` / `font-mono`、`stripSizing` 连 `h-[…]` 与 `text-[…]` 一起剥、徽标与季号输入框消费同一常量，四组反向变异（去掉显式高度 / 高度改 22px / stripSizing 收回 `^h-\d` / 徽标改回手写 class）判红；B 段 CDP 真弹窗：季号输入框 vs 顺序区 `EP n` 徽标**等高 19px、同 11px 字号、同 6px 内边距、同 4px 圆角、同 1px 边框、同 JetBrains Mono**，且不是模板标准 32px；C 段真 DOM 反向变异（撑回 32px/14px / 缩到 14px）判红、清内联样式复绿；真截图 `bug927_season_input_vs_ep_badge.png`；无夹具 `NO_FIXTURE` exit 2；36/36） | S2 |
| verify_bug928_help_dot.cjs | shell/tg（BUG-928 带圈 ? 点了必须有提示：A 段断言 HelpDot 是 `button` + `aria-expanded` + `role="tooltip"` + `position: fixed` + 浮层 testid `${testId}-tip`、弹窗三处 ? 全走 HelpDot 且无裸 `HelpCircle`，四组反向变异（改回 span / 删 aria-expanded / 浮层 testid 固定串 / 装回 role=note+title）判红；B 段 CDP 真弹窗逐颗验收 order/season/episode 三处 ?：点击出浮层、文本非空、`role=tooltip`、`position: fixed`、视口内、有实际尺寸、`aria-expanded=true`，**Esc 关浮层但弹窗仍在**、点浮层外面关闭；C 段真 DOM 反向变异（摘掉浮层 / 放回等价节点 / aria-expanded 与浮层不一致）判红；真截图 `bug928_help_dot_tip.png`；无夹具 `NO_FIXTURE` exit 2；60/60） | S2 |
| verify_bug918_920_engine.cjs | engine/tg（BUG-918 整组补齐 + BUG-920 通道可见，引擎侧复报）：起**端口/数据目录全隔离**的 orig-tg（`ORIG_TG_OFFLINE=1`，本地库照常服务），打真 HTTP + 读真 SQLite。A 段 `/api/tg/diag` 三件套 `proxy_mode`/`proxy_source`/`proxy_endpoint`（带凭据的 `socks5://alice:s3cr3t@…` 必须脱敏成 `socks5://127.0.0.1:7897`，整包不得出现 `alice`/`s3cr3t`/`@`）；B 段种子一条失败态 `g:` 任务（node:sqlite，启动前落库——任务行来自内存快照）后 `/cache/tasks` 与 `/tasks/all` 的**行**都带 `proxyMode`/`proxySource`/`proxyEndpoint`，另起不配代理的实例断言 `direct`/`none`/`null`；C 段**反向变异用真旧二进制**（`bin/orig-tg.exe` 只读复制，同一套 env）断言其 diag 无 `proxy_mode`/`proxy_source` ⇒ A 段断言对旧实现必败、非恒绿；D 段 `cargo test -p orig-media --lib bug918|bug920` 解析 `test result:` 断言 `passed>=1 && failed==0`（`--filter` 命中 0 条时 cargo 也退 0，只看退出码就是恒绿）；截图/证据 `verify_shots/bug918_920_*.json`；26/26） | S2 |
| verify_bug922_value_slot.cjs | shell/download + docs/standards（BUG-922/917/919/921 一轮闭环：固定值槽标准 `value-slot-standard.md`；A 段 vite 服务模块码断言 `ValueSlot` 恒在 / `SLOT_UNKNOWN` 兜底 / 无 `0 B /` / 无 accent 绿框 / 代理槽落点，四组反向变异装回旧实现必判红；B 段 CDP 受控 fixture 把明细置为非活跃，实测**速度 / 剩余 / TG 代理 / 折叠行速度 / 引擎行速度**五个槽仍存在且「静态标题 + 值」成对可见、非活跃给 `—`、代理取 `/api/tg/diag` 真值、大小列实测 `— / 501.8 MB`、`— / 未知`、`1.0 MB` 且无 `0 B /`、选中行中性色；C 段真 DOM 装回删标题 / 隐藏槽 / `0 B /` / `ring-accent` 逐项判红并恢复复测；真截图 `bug922_value_slots.png`；48/48） | S2 |
| verify_bug911_config_dedupe.cjs | shell/api（BUG-911 `/api/config` 请求爆炸：静态契约剥注释后断言 + 三组反向变异、vite 服务码版本防线；CDP 真实浏览器动态 import 模块，20 轮失败风暴现行实现 1 次 fetch vs 旧算法复刻 20 次（有牙）；宏观窗口 hook 非空壳探针 + 遍历导航后 ≤3 次；真截图 1 张；23/23） | S2 |
| verify_bug848_page_template.cjs | shell/plugin-page（BUG-848 页面壳唯一真源：CDP 实时 DOM 比对下载页 `dl-page` 与转码页 `transcode-panel` 的背景/卡片圆角与边框、按钮盒模型必须命中 Button 原子档、无未定义 token `bg-surface-0/1`、`bg-surface*` 背景非透明、无 <12px 可见文本、每屏 `page-title` 恰好 1；反向变异 `rounded-md`⇒12px 与 `bg-surface-1` 均实测判红。**BUG-1010 重订 S2**：旧的「两页 root padding 相等」在转码页去掉 gutter、改由动作行自带留白后失效 ⇒ 改断 `actsTop === panelTop` + `padT == padB == 4px`（与参考页 `pt-0`+`py-1` 等价）、S2b 行动作横向 inset == 内容区 inset、S2c 下载页仍走 PAGE_GUTTER（判据未空转）；14/14） | S2 |
| verify_bug848_renderer.cjs | shell/plugin-page（BUG-848 声明式渲染 + 动态导航：写注册表夹具后四布局 `table/detail/form/dashboard` 逐个 GET `/api/plugins/:id/ui` ⇒ 200 且 layout 回读一致、侧栏出现 `nav-plugin-<id>`、`plugin-page-<layout>` 与唯一 `page-title`；fail-closed 三态 404/409/422 带原因；夹具自清后残留 0；新增插件前端源码零改动（git 状态前后一致）；40/40） | S2 |
| verify_bug855_plugin_proxy.cjs | engine/plugins（BUG-855 插件数据代理：真实 HTTP 打 `/api/plugin/:id/*rest` —— GET/查询串/POST 体与 content-type 透传由插件侧复述、无 `[service]` ⇒ 501、未注册 ⇒ 404、超时 ⇒ 504、空端口 ⇒ 502、手改 toml 非回环 ⇒ 500、停用 ⇒ 409、`/api/config` 带 hasService；夹具自清且注册表逐字节复原；12/12） | S2 |
| verify_bug859_files_actions.cjs | shell/域边界（BUG-859 S1 文件域只剩导入目录：files 视图右槽子元素数=0 且五颗动作（含 `page-primary-action`）全 0、标题在位（证明顶栏渲染过，负断言不空转），媒体库域（`nav-series`）断言五颗各 1 且标题=媒体库；双向成对，15/15） | S2 |
| verify_bug1191_new_hit_marker.cjs | tg（BUG-1191 筛选结果「距上次访问新增」标识：首访只建 localStorage 基线不误标整页；从基线删一个单元键后重进，该行 `data-new-since-visit=1` + 琥珀描边且会话内 `data-new-hit` 不复用；基线补齐后标记归零作反向证伪；默认全选仍按 BUG-327 冻结待拍板；真栈 9/9 + 截图/result.json） | S2 |
| verify_bug1192_episode_patterns.cjs | settings/tg（BUG-1192 集号识别规则可配置且小白化：内置格式逐条勾选（默认全选、互斥覆盖面）+ 自定义格式多条增删；真栈取消「第6集」后只关该格式而 EP6 仍识别，两条自定义格式按行落盘/解析/删除，非法格式就地报错且不覆盖设置，刷新后勾选与自定义行保持；装回旧实现忽略 `enabledBuiltin`/自定义必判红；31/31 + 截图/result.json，自动备份恢复 localStorage） | S2 |
| verify_bug1194_precise_filter_deferred.cjs | tg（BUG-1194 二次筛选延后守卫：用户 2026-11-27 判 NG 后静态断言 `TgFilterPanel.tsx` 与两份 i18n 无 `filterUnitsByPrecise`/`preciseKeyword`/`tg-filter-precise`/`tg.filterPrecise*`，命中计数维持 `{n} 条`；真栈断言面板不渲染筛选条；把旧片段装回静态样本/真栈插回旧节点必须判红；dev 后端离线时真栈门按 BUG-1182 前置契约 SKIP；静态 5/5；**superseded-by `verify_bug1194_keyword_chips.cjs`**（M3 窄范围重启后 V7 降为历史判据，BUG-1280 的 `visibleUnits` 已使其静态门过期）） | S2 |
| verify_bug860_search_frame.cjs | shell/ui（BUG-860 搜索框叠影：两个搜索框逐个断言内层 input 边框 0/圆角 0/底色全透明、可见框计数=1 且那层是容器；反向变异注入 1px+12px ⇒ 计数变 2、圆角非 0，撤销回 1/0；BUG-1189 追加容器高度=32px 且两框同高，临时改回 28px 必须判红；真截图 2 张） | S2 |
| verify_bug861_no_rule_fold.cjs | tg（BUG-861 规则不再 K 折叠：模块码无 `tg-filter-fold-toggle`/`FILTER_FOLD_K`/`filterExpanded`；CDP 规则行数=服务端总数（当前 12>8，旧实现只画 8 ⇒ 有牙）、无折叠控件、`#tg-filter-list-body` overflow-y=auto；15/15） | S2 |
| verify_bug862_import_type.cjs | media（BUG-862 / BUG-883 导入目录不产生内容类型：模块码无 `import-content-type` 且无 `contentType:` 字段；CDP 弹窗 select=0；真链路扫临时目录→点 `import-confirm`→截获 `POST /api/media/items` 请求体断言 `items[0].contentType === undefined`（类型由入库动作产生，后端列缺省 main）；夹具自清（删条目+删自动建剧集+删临时目录，残留 0）；17/17） | S2 |
| verify_bug883_ingest_content_type.cjs | tg/media（BUG-883 内容类型是入库动作的选择项：A 段四模块码断言（入库弹窗 `tg-filter-cache-content-type` / `CONTENT_TYPES` / `api/tg.ts` 的 `opts.contentType` / 批量入库 `choice.contentType` / 导入目录无该字段）+ 非空壳前置；B 段真实栈 CDP 打开缓存入库弹窗，断言选择项存在、默认正片、选项含 PV·PT·花絮、选 PV 后触发器文案变化，真截图 `verify_shots/bug883_ingest_content_type.png`；C 段截获 `POST /api/tg/cache/tasks` 请求体断言 `contentType==='pv'`，所有写请求在浏览器内拦成空成功响应 ⇒ 零真实任务/规则/落盘；反向变异装回无选择项版本 A 段必红；无 TG 夹具时 NO_FIXTURE exit 2 不假绿；17/17。落库侧由 `cargo test -p orig-media bug883_ingest_content_type_reaches_media_item` 在真实 SQLite 上回读 pv 并用「不写类型的旧实现保持 main」反向证伪） | S2 |
| verify_bug857_ui_entries.cjs | 通用/门禁（BUG-857 `check_ui_entries.py` 必须真绿且必须会红：真实跑门禁断言退出码 0 + 「未登记 0」+ OK 文案、`--self-test` 四情形正确、BUG-857 补登记段在表且行数 = 109、临时删一行 ⇒ 必须退出码 1「未登记 1」（禁恒绿）、复原后 sha256 逐字节一致且重新为绿；9/9） | S2 |
| verify_bug996_loop.cjs | shell/playback（BUG-996 循环模式：静态契约 C1–C13 —— 单条 `ended` 回 `currentTime=0` 且仍在 BUG-837 写回之后 + `play()` 接 `.catch` → `onReplaySelf` 重挂载兜底 / 循环优先于 `autoPlayNext` / 三个新 props 缺省关闭 / 序列真源 = 同类可播链 + `replayNonce` 强制重挂载 + 末尾回链首 / 两个合集播放器单段原生 `loop` + 多段末尾 `setSeg(0)` / 虚拟 .ohc 末尾解码失败不回绕 / 三个开关登记 `ui-entries.md` / 段间契约两行与 HEAD 逐字一致 / `player.loop` 双 locale 且三组件真引用 / 控制条 40px + `data-active` / `NO_PLAYED_SEGMENTS` 稳定空数组消除渲染风暴 / 两合集播放器 `onCanPlay` 换源自愈兜底；`--teeth` 八组把生产代码装回旧实现（删单条分支 / 末尾回绕改空 / 退回 `autoPlayNext` / 序列真源退回 `items.length` / 合集去掉原生 loop / 改写段间契约 / 撤销 `NO_PLAYED_SEGMENTS` / 撤销两合集 `onCanPlay` 兜底 / 撤销单条 `play().catch`），每组起**真实子进程**实测 `verify_bug996_loop: FAIL` + `status===1`，任何一组仍全绿即脚本自身 exit 1。常态 13/13、teeth 8/8。GUI 终验交用户双击 `bin/orig-hub.exe`） | S2 |
| verify_bug1048_no_format_gate.cjs | shell/playback（BUG-1048 静态契约：C1 无格式闸门/角标、C2 格式结论按 item id 同步缓存、C3 预载 URL 按 `directPlayable` 对齐实际源、C4 槽位键取实际选源、C5 进度圈 300ms 延迟、C6 切段清 pending、C7 前端格式缓存入口；四组内存反向变异（装回闸门/stream-first 预载/立即转圈/删缓存）各自必红且不落盘。常态 11/11） | S2 |
| verify_bug1049_no_auto_transcode.cjs | shell/playback（BUG-1049 零自动转码：C1 `VideoPlayer` 无任何 `onNeedPlayableCopy?.()` 自动调用、C2 唯一调用点是 halt 遮罩显式按钮 onClick、C3 `MediaViewer` 回调二次拒绝 `nativePlayable !== false`、C4 prop 仅在 `nativePlayable === false` 下传、C5 真栈脚本含 H12/H13 零转码入队断言；四组内存反向变异（装回自动调用/无条件 prop/删可播性闸/删动态断言）各自必红且不落盘。常态 9/9。真栈证据由 `verify_bug1042_preload_handoff.cjs` H12/H13 提供） | S2 |
| verify_bug996_loop_runtime.cjs | shell/playback（BUG-996 循环模式 CDP 真栈三场景验收：需 dev 5180 + daemon 19786；A 单条开循环回本条 `currentTime≈0` 且 `paused=false` / B 多选末尾开循环回绕后真实 `<video>` src 变链首且 `paused=false` / C 多选首条开循环段间推进到 next 且 `paused=false`；选择器排除隐藏预载 `<video data-testid="next-episode-preload">`（否则把「回绕后正在播」误判成「停住」）；断言 `ended && resumed && 零控制台错误`，全过 exit 0；`--teeth` 子进程关循环须 `FAIL + exit 1`（有牙证明）；不在 dev 栈 SKIP exit 0，GUI 终验交用户双击 `bin/orig-hub.exe`。诚实结论：HEAD 还原在 Chromium 三场景亦 `resumed=true`，故「停住」在 Chromium 不可复现，真栈唯一可证差异为渲染风暴 A2/B28/C54→0/0/0，WebView2 兜底层交 GUI 终验） | S2 |
| verify_bug_play_interval_toggle.cjs | shell/playback（播放区间应用开关（feature-play-interval-toggle.md）：静态契约 P1 默认应用+本次整体一个 useState 无持久化 / P2 同源派生（播放器 skipSegments 与连播 timeline 都读 skipFor，关时 null=全播）/ P3 无区间按钮 disabled 置灰且 data-active 仍真实 / P5 切换即递增 replayNonce 重挂载 / P4 三 props 缺省零回归+i18n 双语+ui-entries 登记；`--teeth` 五组变异（关时不全播 / 播放器绕过同源 / 去禁用 / 默认翻转 / 切换不重挂载）各起真实子进程实测判红；常态 5/5、teeth 5/5。CDP 真栈三场景：默认应用起播落区间起点 t=56、关掉重挂载落 t≈0 全播、无区间 disabled；零控制台错误。GUI 终验交用户双击 `bin/orig-hub.exe`） | S2 |
| verify_bug1042_preload_handoff.cjs | shell/playback（BUG-1042 + BUG-1048 连播预载接管：真栈 CDP 两条路径 —— ①换集：预热空闲 A/B 槽后从第2集推进到第3集，主 `<video>` 首采样已持有覆盖可播起点 378s 的缓冲、paused <300ms；②循环回绕：末集预载目标改取链首、不递增 replayNonce 重挂载，回绕首采样 readyState>0 且落链首可播起点 429s、paused <300ms。BUG-1048 夹具带 `streamSrc` 走真实格式探测路径，H10/H11 断言两条路径 `player-buffering` 恒 0；BUG-1049 网络层计数字节 `POST /api/media/transcode/jobs`，H12/H13 断言两条路径转码入队恒 0；13 条判据 H1–H13，`--teeth` 子进程清空槽位 src 强制冷启动必判红 exit1；常态 13/13、teeth OK；dev 5180 未起 SKIP。规格 `specs/feature-playback-continuity.md`） | S2 |
| verify_bug1045_static_site.cjs | shell+engine/share（BUG-1045 B + BUG-1046：daemon 去 UI + WEB 前端独立静态站点 + 只读无下载。静态契约：daemon 无 HTML 内嵌/`/s` 路由、只读两 API（`browse`/`raw`）、zip 端点与 `zip_stream.rs` 已删、8 字符令牌生成 + 掩码末 2 位、guest.tsx 零下载锚点 + 原版令牌门 + `maxLength=8`、nginx 无 zip 反代、vite 多入口含 guest、dist 产出 guest.html；`--teeth` 内存装回 zip 路由/下载锚点/32 位令牌 ⇒ 三条判据必红。真栈 HTTP：share status / 令牌 / `/s/browse` 分页 / 无令牌 401 / 带令牌 `/s/` 与 `/s/series/:id/zip` 均 404。CDP：自起同源反代、注入 token 后 5 分类/读数/零下载锚点/截图 `guest_series.png`；无 token 出令牌门 + 截图 `guest_login.png` + 非 8 位就地报错。| S2 |
| verify_bug1043_delivery_semantics.cjs | engine+shell/media（BUG-1043 投递形态正交：后端 `derive_cache_status()` 一处只按源字节判 cached/uncached（旧的「无代理即 caching」已废），新增 `derive_delivery_status()` 一处派生 raw/proxy/unavailable（part/live 仅手动转码诊断），`MediaItem`/`MediaEpisode` 下发 `deliveryState`/`transcodeState`/`needsTranscode`；前端投递词按 BUG-1047 A 只进 `title` 诊断串 + `data-*` 锚点，常驻可见位 `episode-delivery-state` 已撤下（bug1047 脚本守此判据），不改灯色不锁播放器。静态 S1–S10 + 真栈 HTTP H1–H6 + CDP C1–C3 截图；`--teeth` 装回旧 caching 实现必须判红且还原源码 mtime。基址可 `ORIG_DAEMON_BASE`/`ORIG_WEB_BASE`/`ORIG_SERIES_ID` 覆盖，隔离栈验收用 19790/5181） | S2 |
| verify_bug1047_visible_state.cjs | shell/media（BUG-1047 状态语义收敛方案 A：投递词从常驻可见位撤下、只留 `title` 诊断串 + `data-*` 锚点，常驻视图只一颗主灯。静态 S1–S6（可见 span 消失 / 两 return 只渲染 body / title 诊断保留 / data-* 锚点保留 / data-state 未被投递态改写 / deliveryStateWord 保留供明细取用）+ CDP C1–C6（详情行无可见投递词且 title 含诊断、播放页右栏「可直放」真实可见且无「已缓存」、双截图）+ `--teeth` 装回可见 span ⇒ S1 判红且内容/mtime/size 三还原；常态 15/15。判据复用 visibleSpanAbsent/onlyBodyRendered 保证正反同源、禁恒绿。基址 `ORIG_WEB_BASE`/`ORIG_SERIES_ID` 可覆盖） | S2 |
| verify_bug965_batch_sort.cjs | shell/tg（BUG-965 批量入库双层排序：用户拍板 A「排序对象切换」+ 组级组内序预览。批量路径 `FilterCacheDialog` 收到 `ingestGroups` 时渲染「批量编排」区块，`sortScope` 二选一使两套箭头物理互斥；组级 `moveGroup`/组内 `moveGroupVideo` 独立函数 + h-6 w-6 独立几何，不碰 verify_bug909/914 钉死的 `moveItem(i,±1)`×2 / h-7 w-7×2 / ArrowUp/Down×1。静态 S1–S9 + 真栈 CDP C1–C10（dev 钩子 `__debugIngest.openBatch` 注入组数据，离线环境无需真实 TG 命中：验证互斥渲染/组级预览/两层排序/提交载荷 groupOrder+groupVideoOrder）+ 双视图截图；`--teeth` 去掉排序载荷 S4/C9/C10 必判红。规格 `standards/ingest-dialog-standard.md` §5；基址 `ORIG_WEB_BASE` 可覆盖） | S2 |
| verify_bug970_title_sync.cjs | shell/media（BUG-970 剧集标题同步回归门禁：真栈 CDP 真实 UI 交互 —— 点卡片进详情 → 点 `series-edit` → 原生 setter 改 `series-title-input` → `series-save` → 返回墙，断言后端详情/列表返回新标题 + 墙卡片 `title` 同步 + 截图；末尾再次走 UI 还原原标题，零测试污染。判据 A1–A7。现状：返回路径 `view==='series'` 的 effect 已自动 `loadSeries()`，`backFromSeriesRef` 亦显式重取（BUG-576 迁返回按钮时引入），缓存全清 + state 重取双层护栏 ⇒ 本现象在当前代码结构下已不复现，本脚本固化为回归门禁。基址可 `ORIG_DAEMON_BASE`/`ORIG_WEB_BASE`/`ORIG_SERIES_ID` 覆盖） | S2 |
| verify_polling_singleton.cjs | shell/通用（BUG-973「全局只存在一个更新循环」：S1 源代码级 `setInterval(` 只允许出现在 6 个白名单文件（poller 本体 / 播放节拍 / Deck 跑马 / TG 定位瞬态节拍 / trace 心跳 / 解码健康探测），注释行不算；S2 转码页零 `setInterval`；S3 转码页只注册一条 lane 且 key=`transcode-jobs`；S4 `fetchTranscodeQueue` 仅 1 处（配置不进轮询）；S5 全仓 `addPollLane` key 无重复。`--runtime` 追加 R1 心跳在跑、R1b 无重复注册、R2 lane key 唯一、R3 每条 periodMs ≥5000、R4 空任务流不进 5s 节奏（≥25s 兜底）；静态 6/6 + 运行时 11/11） | S2 |
| verify_transcode_toolbars.cjs | shell/plugin-page（BUG-972 转码页主次工具栏：T1 DOM 顺序 动作行→次栏→列表且同在 `transcode-panel`；T2 动作按钮高 28px（媒体详情 `series-actions` 同款）；T3 次栏 `role=tablist`+3 段+高 32px；T4 参数控件在页面上 0 个（装回旧常驻参数必红）；T5 点「设置」后 encoder/command/preset/hw-decode 全部在弹窗内、T5b 可关闭；T6 列表占满剩余高度（底部仅 `PAGE_GUTTER` 16px）；T7 面板无整页滚动；截图 `verify_shots/bug972_transcode_{page,settings}.png`；8/8。**BUG-993 追加**：T8 Tab 行全部控件同高 32px / 无底色 / 12px（tabs.md T4+T6+T8，旧门禁只量容器高度故恒绿）、T9 并发读数不进 Tab 行（检出后须归主工具栏）、T10 行内元素数 = Tab 数 + 1；`--teeth` 装回 28px 实心控件 ⇒ T8/T10 必红。**BUG-1010 追加**：T2b 动作行 `py-1` 对称且行高 37px（与 `series-actions-row` 同款）、T11 零公差几何（`tab.h === 32`、`tab.bottom === row.bottom`、行底那一像素命中 Tab、`lineHeight === 18px`）、T12 跨页 px 对账（进媒体详情量 `series-view-tabs`，与转码次栏逐项严格相等）；`--teeth` 去掉 `-mb-px` ⇒ T11 必红；16/16（含 `--teeth`）） | S2 |
| verify_bug994_sidebar_chevron.cjs | shell/sidebar（BUG-994 媒体库补 `>` 折叠：C1 `series-chevron` 存在且 `nav-series` / `nav-series-row` 既有锚点不丢、C2 三棵树 chevron 同尺寸/圆角/透明度、C2b aria-label 可读、C3 默认展开（aria-expanded=true + 箭头旋转 + 收藏子项在）、C4 折叠后子项消失且箭头回正、C4b 折叠只影响本树（下载/文件树子项仍在）、C5 再点可逆；`--teeth` 移除 chevron / 尺寸对拍不一致 / 折叠态强行恒显子项三路反向变异必红；截图 `verify_shots/bug994_sidebar_{expanded,collapsed}.png`；7/7（含 teeth 9/9）） | S2 |
| verify_error_no_raw_leak.cjs | shell/通用（BUG-975「列表行不陈述错误内容」门禁，替换 BUG-974 的旧判据：**原文与摘要同罪**。静态 S1 全部 `.tsx` 不得裸渲染 `{x.error}`（白名单只有 `StatusBarDebug`、`TgOnboarding` 诊断区、`TaskError` 展开区）；S2 不得 `title={x.error}`；S3 `describeTgFailure` 未知分支不得 `return s`；S4 行级组件（下载两来源 + 行骨架 + 转码 `JobRow`）零 `<TaskError`；**S4a 结构判据（最重要的牙）**：行级组件内出现 `>{x.error}<` 或 `x.error && <…>` 即违规 —— 换任何形式渲染都算；S4b 每个行来源都提供报告入口（`errorReport` / `-error-report` 图标）；S5 `TaskRow` 无 `text-danger`、无 `TaskError`、必有 `ErrorReportButton`；S6 保留「已是人类文案」分支。运行时 R1 有行、R2 行文本不含原始技术串、R3 行文本不含摘要句式（`本批 N/M 项下载失败`/`传输停滞`/`操作未完成`/`复制错误报告`）、R4 行内无 `text-danger` 错误文本节点（状态徽标的状态词除外）、R5 失败行仍有报告图标、R5b 点图标后剪贴板能取回内容且该内容不在行文本中；截图 `verify_shots/bug975_rows_no_error_text.png`；静态 8/8 + 运行时 6/6；无失败行时 R5/R5b 判红（禁恒绿）；反向变异已验：放回 `{latest.error && <div className="w-full text-danger">…}` ⇒ S4a 红，`errorReport` 改名 ⇒ S4b 红） | S2 |
| verify_bug856_registry_error.cjs | engine/plugins（BUG-856 注册表失败不得静默成空表：写同键冲突 `plugins = []` + `[[plugins]]` 后真实 HTTP 断言 `/api/config.registryError` 非空且含 `parse plugin registry`、`/api/plugins/:id/ui` 回 500 带原因而非 404、注册表缺失仍为 null（缺失 ≠ 读不出来）、恢复后归 null 且 `plugins[]` 可读、夹具自清残留 0；反向变异用修复前行为复刻服务实测 S1/S2 判红；5/5） | S2 |
| verify_zero_image_picker_unified.cjs | media-library（用户 2026-11-09 点名「更换主图/详情挂图两套实现」：静态断言两条路径 import 同一 `ImagePickerDialogShell`；真实 CDP 依次打开 `series-cover-picker` 与 `episode-image-picker`，断言二者同渲染 `image-picker-shell` + 可见关闭/确认；两张真实截图；6/6） | S2 |
| verify_zero_named_features.cjs | media-library（用户 2026-11-09 点名「跳过区间/拆出为新集完全没有修复」：静态契约三+A/B 两端点顺序、真实 HTTP `/api/config` 与 `/api/media/series` 状态码+响应体、真实 CDP 断言 `skip-segment-editor` 挂载；B3 从引擎只读取多源剧集夹具、按 id 打开并展开备用来源行，先断言「移到…」可见再断言「拆出为新集」为 0，装回 0cbc646f 旧实现时 B1/B2/B3 三条全红，杜绝「没渲染到=已删除」恒绿；15/15） | S2 |
| verify_bug099_tag_highlight_filter.cjs | tg（caption `#标签` 高亮 + 频道内 `?tag=` 精筛；未缓存消息覆盖、精确不误命中、可清除） | S2 |
| verify_bug863_tag_filter_local_only.cjs | tg（BUG-863 标签筛选=本地查询：真实标签 <400ms 且逐条真带标签、不存在的标签 0 命中 <400ms 且 hasMore=false、hasMore 与翻页一致） | S2 |
| verify_bug864_hw_pairing_first_byte.cjs | media/playback（BUG-864 硬解与硬编同厂商栈；冷条目首帧 <1.5s、3s 产出 >512KB；纯 API 零依赖，自动跳过已烘焙条目） | S2 |
| verify_bug869_cors_patch_preflight.cjs | api/cors（BUG-869 预检必须放行 PATCH：裸 OPTIONS 的 allow-methods 含 PATCH；:5180 页面里真实跨源 PATCH 不得 Failed to fetch、须回 404；反向证伪 PROPFIND 不在白名单） | S2 |
| verify_bug844_playback_window.cjs | media/playback（BUG-844 预烤调度唯一真源：HTTP 契约含去重/焦点优先级/跳看重排/逐条拒绝态/状态读口/旧 bake 动词；POST+content-type 预检放行并反向证伪 PROPFIND；CDP 真实打开剧集详情必须 1 次窗口声明 + 0 次 `?bake=1` —— 装回旧前端 C 段必红。需含新端点的引擎） | S2 |
| verify_bug853_cold_stream_realtime_headroom.cjs | media/playback（BUG-853 待缓存实时流必须真有实时余量：只挑 ≥6 Mbps 高码流条目、锚点 live 流、按 fMP4 `moof/tfdt` 最小二乘求「内容秒/墙钟秒」≥1.8x、分片间隔 ≤6s；旧 4 线程预算实测 1.43x 必 FAIL） | S2 |
| verify_bug866_native_rate.cjs | media/playback（BUG-866 首播直投 + 预烤下线：只挑**旧白名单会判死且代理不存在**的集（如 mov/hevc），C1 走 `/raw` / C2 首帧 ≤2.5s / C3 无 `?speed=` / C4 4x 达成率 ≥0.9 / C5 seekable 覆盖+seek 误差 ≤0.6s+`ended` / C6 播完仍无代理且无在途 `.part`；D1 `?bake=1` 必须 410 / D2/D3 播放窗口端点必须 404 / D4 试图预烤后仍无代理。牙齿：`isBrowserNativePlayable` 装回旧正向白名单 ⇒ C1/C3/C4/C5c/C6 五红（实测 `?speed=4` + 4x=0.99x + 落 163MiB 代理）；`BAKE_RETIRED` 改 false ⇒ D1/D2/D3 必红。常态 14/14） | S2 |
| verify_bug_import_conflict.cjs | media（入库冲突更优源对比选择） | S2 |
| verify_content_type.cjs | media（②c 内容类型全链路：vite 模块码 + CDP 截图 + HTTP 契约；旧引擎 ENGINE_PENDING 不假绿） | S2 |
| verify_share_dialog_panel.cjs | shell/共享（BUG-1022 确认弹层「面板边界」+ BUG-1016 回环可达：A 模块码断言确认层含 `share-confirm-panel`、`DialogShell` 已无 `footer` 插槽（面板外无落点）；B CDP 真渲染 + 真截图断言弹窗是**一张不透明面板**（bg alpha ≥0.95、有边框圆角）、标题与取消/确认两按钮矩形全在面板内、取消有边框、确认有实心底、两按钮同排，并把取消按钮**强行挪出面板**做反向变异 ⇒ 同一测量必须判「在外」（防恒绿）；C HTTP 契约 `status.local_url` 键存在、启用后 127.0.0.1 与网卡 IP 均返回 401（鉴权网关在工作）、停用后两者同时消失且 `local_url=null`；证据 `verify_shots/share_confirm_panel.png`） | S2 |
| verify_share_cross_instance.cjs | shell/共享（BUG-1018 设置页开启后共享页仍显示未开启：跨实例读数广播。esbuild 把 `shareRefreshBus.ts` 转 CJS 后在隔离 Module 直接跑——A 广播触达全部存活订阅者；B 退订（模拟页面卸载）后不再收到；C 新挂载实例也能收到；反向证伪把 `broadcast` 换成空实现 ⇒ A 必 FAIL（实测 a=0 b=0），证明有牙。纯逻辑零依赖、不需 dev 5180/WebView2） | S2 |
| verify_cache_status.cjs | media（缓存状态单字段 + 反向证伪；纯逻辑零依赖） | S2 |
| accept_stream_readiness_bug783.cjs / accept_preparing_switch_bug788_789.cjs / accept_multi_switch_no_deadlock_bug795.cjs / accept_ffmpeg_no_orphan_bug799.cjs | media/playback（**已知红，挂 BUG-845**：端口已改为运行时登记真源（`_lib_endpoints.resolve()`，零硬编码），但断言仍按 `/stream` 直播流写，未跟上 codec 感知 `/raw` 直出；跑绿前不得进 GATE，也不得降级成 WATCH 换绿） | S2 |
| verify_bug845_runtime_ports.cjs | 通用（**端口真源自证**，BUG-845：静态禁止 4 条播放域脚本出现规范端口字面量；`listen(0)` 假栈证明 daemonPort=config.port / tgPort=plugins[tg].port、`daemon.endpoint` 优先、锚点与登记不一致即 FATAL；真栈与 `dev_services.py --status` 登记值三方对账；A2 装回硬编码 / C1 tg 端口写死 / C3 去掉登记自证三条反向变异实测判红；19/19） | S2 |
| _b_keepalive.cjs | misc | S2 |
| _diag_20261022_dl_scroll.cjs | download | S2 |
| _diag_20261022_report.cjs | engine | S2 |
| _diag_20261022_why_no_scroll.cjs | misc | S2 |
| _diag_2xmount.cjs | misc | S2 |
| _diag_app_spawn.cjs | misc | S2 |
| _diag_bug364_highlight.cjs | misc | S2 |
| _diag_bug364_preload.cjs | misc | S2 |
| _diag_bug364_stall.cjs | misc | S2 |
| _diag_cn_effect.cjs | misc | S2 |
| _diag_files_rows.cjs | files | S2 |
| _diag_ingest_sheet_ux.cjs | download | S2 |
| _diag_media_cards_ux.cjs | files | S2 |
| _diag_request_storm.cjs | misc | S2 |
| _diag_round2.cjs | misc | S2 |
| _diag_smoke_stack.cjs | misc | S2 |
| _diag_tg_cover.cjs | tg | S2 |
| _diag_tg_geom.cjs | tg | S2 |
| _diag_tg_layout.cjs | tg | S2 |
| _diag_tg_state.cjs | tg | S2 |
| _lib_endpoints.cjs | misc | S2 |
| _probe_4x_trace.cjs | misc | S2 |
| _probe_album_click.cjs | tg | S2 |
| _probe_album_mutation.cjs | tg | S2 |
| _probe_app_loadsim.cjs | misc | S2 |
| _probe_app_playback.cjs | playback | S2 |
| _probe_app_realrate.cjs | misc | S2 |
| _probe_app_vs_bare.cjs | misc | S2 |
| _probe_blank.cjs | misc | S2 |
| _probe_bug1245_plugin_layout.cjs | plugin | S2 |
| _probe_bug1249_extra_browse.cjs | media | S2 |
| _probe_bug224_decode.cjs | playback | S2 |
| _probe_bug231_title.cjs | misc | S2 |
| _probe_bug324_hit_at_widths.cjs | misc | S2 |
| _probe_bug324_realclick_flow.cjs | misc | S2 |
| _probe_bug341_filter_groups.cjs | tg | S2 |
| _probe_bug343_polling.cjs | misc | S2 |
| _probe_bug348_pipeline.cjs | misc | S2 |
| _probe_bug350_series_detail.cjs | files | S2 |
| _probe_bug351_link_restarts.cjs | misc | S2 |
| _probe_bug353_download_selection.cjs | download | S2 |
| _probe_bug354_onboarding_mode.cjs | misc | S2 |
| _probe_bug355_download_scope.cjs | download | S2 |
| _probe_bug483_stale_failure.cjs | tg | S2 |
| _probe_bug484_ingest_by_title.cjs | tg | S2 |
| _probe_bug485_ingest_terminal_state.cjs | tg | S2 |
| _probe_bug556_558_download_rows.cjs | download | S2 |
| _probe_episode_actions.cjs | files | S2 |
| _probe_cache_dialog_geom.cjs | misc | S2 |
| _probe_cache_panel.cjs | misc | S2 |
| _probe_codec.cjs | misc | S2 |
| _probe_cover_observe.cjs | files | S2 |
| _probe_decode.cjs | playback | S2 |
| _probe_displays.cjs | playback | S2 |
| _probe_duration_rootcause.cjs | misc | S2 |
| _probe_libstorm.cjs | misc | S2 |
| _probe_libstorm_ids.cjs | misc | S2 |
| _probe_libstorm_p1.cjs | misc | S2 |
| _probe_libstorm_p3.cjs | misc | S2 |
| _probe_live_1x.cjs | misc | S2 |
| _probe_mediaflow_recon.cjs | files | S2 |
| _probe_mediaflow_runtime.cjs | files | S2 |
| _probe_pane_order.cjs | misc | S2 |
| _probe_raw_vs_stream_facts.cjs | playback（**只读事实取证，非门禁**，BUG-846：`/raw` vs `/stream` 的 bounded Range 1 MiB 实测 TTFB/吞吐/`x-orig-stream`；真实库格式与 `isBrowserNativePlayable` 独立复算；真实 Edge 的 `canPlayType`/`MediaSource.isTypeSupported`/`mediaCapabilities.decodingInfo` + `<video>` 挂源首帧与真 play；`RAW_FACTS_MODES=headless,headful` 双模式，headful 再测 1x/2x/4x 持续播放 decoded/dropped 帧；端口取自 `dev_services.py --status`；证据 `verify_shots/raw_facts/result.json`） | S2 |
| _probe_format_facts.cjs | playback（**只读事实取证，非门禁**，BUG-847：同一段 1080p30 源生成 6 种容器/编码变体 + 现行预烤代理 + 真实 MPEG-TS 条目及其 remux；headful Edge 实测 `canPlayType`/`MediaSource`/`mediaCapabilities.decodingInfo`/`VideoDecoder.isConfigSupported`/WebGPU adapter/WASM SIMD+SAB，9 样本首帧、三轮 seek 中位数、1x/2x/4x 帧统计、Range 实际写出字节；必中反例「TS 伪装必须不可播 + 至少一样本可播」；证据 `verify_shots/format_facts/result.json`） | S2 |
| _probe_playback_after_fix.cjs | playback | S2 |
| _probe_rate_switch.cjs | download | S2 |
| _probe_refresh.cjs | misc | S2 |
| _probe_render_churn.cjs | misc | S2 |
| _probe_render_churn_steady.cjs | misc | S2 |
| _probe_reqstorm.cjs | misc | S2 |
| _probe_tg_control.cjs | tg | S2 |
| _probe_tg_ingest_entry.cjs | tg | S2 |
| _probe_tg_reqstorm.cjs | tg | S2 |
| _probe_tg_reqstorm_scroll.cjs | tg | S2 |
| _probe_tgm02_left_column.cjs | tg | S2 |
| _probe_tgm03_mode_switch.cjs | tg（BUG-1190 默认落「全部订阅」列表；M1b 关筛选回列表、M4 走右上角监控菜单、9/9；`--expect-legacy` 旧行为必红） | S2 |
| _probe_tgm04_filter_section.cjs | tg | S2 |
| _probe_tgm07_filter_hits.cjs | tg | S2 |
| _probe_visible_window.cjs | misc | S2 |
| _verify_bug359_360.cjs | misc | S2 |
| _verify_bug364_locate_race.cjs | tg | S2 |
| _verify_bug365_series_count.cjs | files | S2 |
| _verify_bug368_sheet_select.cjs | misc | S2 |
| _verify_bug372_scroll.cjs | misc | S2 |
| _verify_bug372_sse_backfill.cjs | tg | S2 |
| _verify_bug374_sheet_spec.cjs | misc | S2 |
| bug274_e4_mtproto.cjs | misc | S2 |
| bug315_live_ui.cjs | misc | S2 |
| bug315_photo_label.cjs | misc | S2 |
| bug316_first_download_probe.cjs | download | S2 |
| bug316_locate_lag.cjs | tg | S2 |
| bug316_row_geometry.cjs | misc | S2 |
| bug316_segment2_probe.cjs | misc | S2 |
| diag_loopback.cjs | misc | S2 |
| shot_clear_center.cjs | misc | S2 |
| shot_context_bar.cjs | misc | S2 |
| shot_item_cache.cjs | misc | S2 |
| shot_media_delete.cjs | files | S2 |
| shot_media_tags.cjs | files | S2 | — 已废弃：媒体库标签云整块已移除（S2 不再适用）
| shot_series_text_edit.cjs | files | S2 |
| accept_event_driven_505.cjs | tg, download | S2 |
| accept_left_rail_objects_503.cjs | tg | S2 |
| accept_tg_rail_two_tabs_507.cjs | tg, shell | S2 |
| accept_ingest_sheet_grid_492_493.cjs | download | S2 |
| accept_player_segments_506.cjs | player | S2 |
| accept_skip_window_496.cjs | player（BUG-657A 退化档：单集 head gap {0,30} 只压缩自己那段连播轴；三态闭环+后端往返，契约已迁 skipSegments） | S2 |
| accept_tg_terms_502_504.cjs | tg | S2 |
| verify_album_action_row.cjs | tg | S2 |
| verify_album_cover.cjs | tg | S2 |
| verify_album_photo_import.cjs | tg | S2 |
| verify_bug396_397_398.cjs | download+tg | S2 |
| verify_bug404_405_415_416_417_live.cjs | files+playback | S2 |
| verify_bug437_monitor_sync_in_filter.cjs | tg | S2 |
| verify_bug101_monitor_collapse.cjs | tg | S2 |
| verify_bug138_media_list_cache.cjs | files（**已知红，挂 BUG-845**：夹具仍 `POST ${tg}/api/media/items`，BUG-805 后媒体域迁 daemon ⇒ 404；装回旧版公共库实测同样 404，非回归） | S2 |
| verify_bug171_status.cjs | misc | S2 |
| verify_bug212_rate_notice.cjs | download | S2 |
| verify_bug216_timeline.cjs | misc | S2 |
| verify_bug231_real_ui.cjs | misc | S2 |
| verify_bug232_ingest_title.cjs | download | S2 |
| verify_bug233_about_tg.cjs | tg | S2 |
| verify_bug234_download_dir.cjs | download | S2 |
| verify_bug243_debug_logs.cjs | misc | S2 |
| verify_bug259_media_double_scroll.cjs | files | S2 | — 已废弃：媒体库标签云整块已移除（S2 不再适用）
| verify_bug259_rail_collapse.cjs | misc | S2 | — 已废弃：媒体库标签云整块已移除（S2 不再适用）
| verify_bug259_rail_reachability.cjs | misc | S2 |
| verify_bug282_failure_storm.cjs | misc | S2 |
| verify_bug283_placeholder_card.cjs | misc | S2 |
| verify_bug285_tg_source_link.cjs | tg（**已知红，挂 BUG-845**：同 BUG-138，夹具端点仍指向 orig-tg ⇒ 404；非回归） | S2 |
| verify_bug286_webmode_guard.cjs | misc | S2 |
| verify_bug299_files_explorer_list.cjs | files | S2 |
| verify_bug300_ingest_aggregation.cjs | download | S2 |
| verify_bug304_files_domain.cjs | files | S2 | — 已废弃：媒体库标签云整块已移除（S2 不再适用）
| verify_bug305_tg_jump.cjs | tg | S2 |
| verify_bug306_sidebar_ia.cjs | misc | S2 |
| verify_bug313_layout_consistency.cjs | misc | S2 |
| verify_bug314_sidebar_tree.cjs | misc | S2 |
| verify_bug1038_settings_slim.cjs | shell（BUG-1038 设置·共享瘦身 DOM 门：enabled 控件恰 1 可见开关 + 唯一「前往共享」出口 + 无双状态徽标 + 无配置控件残留；反向证伪注入假「已开启」徽标 ⇒ 双状态判据必 FAIL；截图 bug1038-settings-slim.png） | S2 |
| verify_bug1012_sidebar_scroll.cjs | shell（BUG-1012 侧栏溢出可滚动几何门：overflowY=auto + 压缩视口 scrollHeight>clientHeight + 可 scrollTop + 滚到底 nav-settings 全在 viewport；反向证伪强制 hidden ⇒ 判据必 FAIL；截图 bug1012-sidebar-scroll.png） | S2 |
| verify_bug316_activity_gate.cjs | misc | S2 |
| verify_bug316_segment2_render.cjs | misc | S2 |
| verify_bug318_unavailable_window.cjs | misc | S2 |
| verify_bug320_expand_toggle.cjs | misc | S2 |
| verify_bug322_retry_ui.cjs | download | S2 |
| verify_bug976_cancel_selected.cjs | download + engine | （BUG-976「选中内容必须真的能取消」：S1 可取消状态集 `CACHE_TASK_CANCELLABLE_STATES` 含 `failed`/`interrupted` 且 `cancel_cache_task` 用它；S2/S3 daemon `actions_for` 两来源停住态都给 `Retry + Cancel`；S4 `CacheManagerDialog` 的 `CANCELLABLE` 四态同源；S5a/S5b 取消按钮 `disabled` 绑 `cancellableSelected.length` 并直出「可取消 N / 已选 M」；S5c 可取消子集查全量 `items`（切档不丢）；S6 推责文案 `cancelNothing` 从代码与双语包删除。R 段（`--runtime`）真栈勾选 `failed` 行 ⇒ 可取消 1 / 按钮可点 / 行内出现取消按钮，终态行 ⇒ 可取消 0 / `disabled`；`--destructive` 才点真取消并断言落到 `cancelled` + 选中条消失。反向变异：常量改回两态 ⇒ S1b 红） | S2 |
| verify_bug977_cache_state_truth.cjs | media（剧集详情状态灯） | （BUG-977「缓存了没法播放」：S1 任务态枚举无 `done-no-bytes`；S2 `done` 归 `no-task`；S3 `processing` 只由在途任务驱动；S4 选集行不再渲染该档；S5 双语键删除。R 段（`--runtime`）真栈打开剧集详情：R1 每行有灯；R2 行内零「缓存完成但无内容」；R3 静止态（有字节/无代理/无任务）必须是 `playable`（★ BUG-979 迁移：原要求 `preparing`，实测无代理照样流畅播放）；R4 无字节行不冒充 playable；R5 `preparing` 档彻底退场（不得以任何形式复活）。反向变异：装回 `done-no-bytes` ⇒ S1/S2 红；装回 `caching→processing` ⇒ S3/R3 红） | S2 |
| verify_hevc_direct_capability.cjs | media（HEVC 直投能力实测） | （BUG-1078：`headless:false` + 真栈 `/raw`，判据固定 `readyState>=2 && videoWidth>0`；记录 `canPlayType` 但不作结论。默认测 item 415/2374，可传任意 item id；12/12 HEVC 样本实测出帧、首帧 0.12–0.92s） | S2 |
| verify_bug978_playable_first_frame.cjs | media（HEVC 支持口径） | （BUG-978 历史文件名 / BUG-1078 终裁：S1 后端 `derive_direct_playable` 的 `DENY_CODEC` 不含 `hevc/hev1/hvc1`、仍含真实不可解码族与 `DENY_CONTAINER`；S2 前端只读 `/format.directPlayable`、无本地黑名单；S3 单测钉住 HEVC→true；S4 真不可播项 `/stream` 410 + halted + 生成副本出口；S5 探针必须 `headless:false`。R 段真栈：HEVC item 415 `/format=true`、mpegts item 488 `/format=false` + `/stream=410`，有头 CDP 加载 HEVC `/raw` 真实出帧。反向变异四选一必须判红） | S2 |
| verify_bug1075_unplayable_copy_halt.cjs | media（播放失败出口） | （BUG-1075「点无法播放的副本播放窗口卡死/崩溃」：S1 非 native 不再把 `/raw` 当隐式回退；S2 `nativePlayable===false` 的 error 进 halted；S3 `readyState=0` 有界超时；S4 halted 露出「生成可播放副本」；S6 probe 副本结论门控 `/stream`；S7 门控期间不渲染 stale 视频槽。R 段真栈：BUG-1078 后样本改用 item 488（h264/mpegts，`/format=false`、`/stream=410`；旧样本 2374 已证实可直投）；点开后既不发 `/stream` 媒体请求也不请求 `/raw`（只有 probe 200），停在 `player-decode-error-halted[data-reason="stream-unavailable"]` 且按钮可见；反向装回 `/raw` 回退、fatal 终态或 stale 槽渲染都必须判红） | S2 |
| verify_bug979_playable_without_proxy.cjs | media（剧集状态 + 播放） | （BUG-979「能放为什么要预烤?」：`preparing`（待优化）档整体删除 —— 有字节即有内容（可见词统一「可直放」，BUG-1056 另分「无法播放」）。S1 `EpPlayState` 联合类型不含 `preparing`；S2 有字节按 `directPlayable` 分 `playable`/`unplayable`、不得再读 `ep.streamReady` 决定状态；S3 结构判据：**代码体内**（去注释后）不得出现 `'preparing'` 字面量，换任何形式复活都算违规；S4 双语包无 `statePreparing` 键；S5 稳定器只把在途任务当瞬态降级。R 段（`--runtime`）自动挑一部「有字节 + 无代理」的真剧：R1 该集 `data-state=playable`/`data-cached=1`/title 含「可直放」；R2 行内不带任何「还不能用」的说法（待优化/缓存失败/转码失败/处理中/未就绪）；R3 点开 ≤20s 出画（双缓冲下取 `currentTime` 最大的那个 `<video>`，`querySelector('video')` 会取到预载元素造成假红）；R4 播放 6s 时间轴推进 ≥3s（能出画但卡住不算能放）。反向变异：改回 `ep.streamReady === false ? 'preparing' : 'playable'` ⇒ S1/S2/S3/R1 红（已实证 5 PASS/4 FAIL）） | S2 |
| verify_bug980_no_wait_for_proxy.cjs | media（播放门控） | （BUG-980「有字节却要等整集烤完才起播」：S1 门控在 `knownReady !== true` 时直接 `ready`、代码体内不再置 `preparing`；S2 播放器有 part 末尾续播（`contentSeek(contentOffsetRef.current + bEnd …)`）。R 段（`--runtime`）**自造现场**：优先挑 HEVC 且代理已在盘的集，把代理文件临时改名为 `.bak`，R1 probe 确认 `ready=false`；R2 点开后 2.5s 内不得出现「正在优化视频…」角标；R3 ≤12s 挂出 video 且 `videoWidth>0`（实测 1500ms）；R4 播放 6s 时间轴推进 ≥3s；R5 `finally` 还原代理文件（残留=0）。反向变异：门控改回 `phase='preparing'` ⇒ S1/R2 红（实测 5 PASS/2 FAIL）） | S2 |
| verify_bug982_video_info_dialog.cjs | media（剧集详情 · 视频信息弹窗） | （BUG-982「这里还有视频信息显示的作用,不仅仅是播放问题」：分集行那颗入口是「视频信息」，不是「转码」。S1 弹窗标题双语 = 视频信息 / Video info；S2 入口 title 不再含「转码」/「Convert」；S3/S4 信息项含容器/视频编码/音频/位深（键 + 行定义都验）；S5 处理按钮 = 「生成兼容副本」；S6 弹窗说明含「副本 / 原件 / 播放」三义；S7 弹窗信息行**代码体内**不读 `streamReady`（代理落盘不是用户状态，BUG-979 同源判据）；S8 死文案清理（`media.series.bakeRefused` 双语删除、`player.preparingStream` 不再说「优化」/「Preparing video」）；S9 引擎 `extract_format` 抽 `audioCodec`/`bitDepth` 且有 `FORMAT_SCHEMA` + 旧缓存重探；S10 `ItemFormat` 类型同步。R 段（`--runtime`）真栈：R1 入口数量 == 有字节集数（**不按可播性隐藏**）；R2 弹窗标题 = 视频信息；R3 容器/编码/音频/位深均有真实值（不是 `—`）；R4 位深形如 `N-bit`；R5「本机解码」直出「可直接播放 / 无法直接解码…」；R6 处理说明含「副本」且按钮不叫「转码」。反向变异：删掉 audio/bitdepth 行并把标题换回「视频处理」⇒ S1/S3 红；入口按 `isBrowserNativePlayable` 隐藏 ⇒ R1 红） | S2 |
| verify_bug983_only_processing_pulses.cjs | media（剧集状态灯动效） | （BUG-983「只有正在处理的才是动态效果,其他没有处理的都应该是静态的」：动效纪律 + 心跳。S1 `toneOf` 里 `animate-pulse` 只出现一次且该行是 `bg-blue-400`（processing）；S2 动画受 `alive` 约束、不是写死的 `bg-blue-400 animate-pulse`；S3 心跳 `progressAt ?? updatedAt` + `PULSE_STALE_MS` 常量（2 分钟无字节推进 = 已停滞，灯保持蓝但不脉冲）；S4 两处状态灯（行内 `episode-play-state` + 顶栏 `viewer-play-state`）都把心跳传进 `toneOf`。R 段（`--runtime`）真栈详情页逐行取 `data-state` + 圆点 class：R2 带 pulse 的行必须全是 `processing`；R4 静态档不得带任何 `animate-*`；R3 有处理中样本时验心跳（无样本 SKIP 不算过）。反向变异：给 `playable` 加 `animate-pulse` ⇒ S1/R2/R4 红（4/4）；把 `alive` 去掉写死 `bg-blue-400 animate-pulse` ⇒ S2 红） | S2 |
| verify_bug981_detail_probe_backfill.cjs | media（剧集详情 · 入库后探测） | （BUG-981「进入详情页面,后台请求数据时自动探测视频回填」：S1 探测集 = `props.detail.episodes` 里 `hasMediaBytes` 的集（并上当前集来源），**不是**只探当前集；S2 并发池 `CONCURRENCY ≤ 3`（每集一个 ffprobe 子进程，一屏几十集不能同时起）；S3 失败静默（探测块内不调 `onError`）。R 段（`--runtime`）真栈：`performance.clearResourceTimings()` 后进详情页等 12s，R1 页面确实对**每一集**发过 `/format`（缺一即红）；R2 再取这些条目的 `/format` 必须 `available:true` 且带 `codec`（真回填到 `format_json`）；R3 行状态仍是 979 之后的五档（探测**不新增状态档**）。反向变异：探测集改回只含当前集 ⇒ R1 红（probed=1 expected=3）） | S2 |
| verify_bug323_single_root.cjs | misc | S2 |
| verify_bug323_web_dir_browse.cjs | misc | S2 |
| verify_bug324_cache_entry_simplified.cjs | misc | S2 |
| verify_bug326_daemon_reuse.cjs | engine | S2 |
| verify_bug327_sheet_selection.cjs | misc | S2 |
| verify_bug328_media_card_size.cjs | files | S2 |
| verify_bug329_monitor_filters.cjs | tg | S2 |
| verify_bug330_tg_menu.cjs | tg | S2 |
| verify_bug379_path_sep.cjs | misc | S2 |
| verify_bug381_grid_legibility.cjs | files | S2 |
| verify_bug382_backfill_bounds.cjs | tg | S2 |
| verify_bug387_feed_layout.cjs | misc | S2 |
| verify_bug390_filter_scope.cjs | tg | S2 |
| verify_bug391_album_expand.cjs | tg | S2 |
| verify_bug392_unified_downloads.cjs | download | S2 |
| verify_bug393_selection_standard.cjs | misc | S2 |
| verify_bug394_backfill_default_date.cjs | tg | S2 |
| verify_bug399_column_alignment.cjs | misc | S2 |
| verify_bug447_i18n_keys.cjs | misc(i18n) | S2 |
| verify_bug454_avatar_initial.cjs | tg | S2 |
| verify_bug456_category_counts.cjs | files | S2 |
| verify_bug999_sidebar_counts_live.cjs | files+shell（BUG-999 运行时对拍：八条计数槽逐一 vs `/api/media/stats`，缺 `files`/`favorites` 即判引擎产物陈旧；`--teeth` 反向变异必红；截图 verify_shots/bug999_sidebar_counts_live.png） | S2 |
| verify_bug400_files_ia.cjs | files | S2 |
| verify_bug_121_action_labels.cjs | misc | S2 |
| verify_bug_133_disk_occupancy.cjs | misc | S2 |
| verify_bug_133_e2e_drop.cjs | misc | S2 |
| verify_bug_214_qa_independent.cjs | misc | S2 |
| verify_bug_214_series_bulk_ops.cjs | files | S2 |
| verify_bug_215_lightbox_titlebar.cjs | misc | S2 |
| verify_bug_221_ingest_progress.cjs | download | S2 |
| verify_bug_223_speed_stream.cjs | download | S2 |
| verify_bug_224_decode_verdict.cjs | playback | S2 |
| verify_bug_224_playback_fallback.cjs | playback | S2 |
| verify_bug_225_time_contract.cjs | misc | S2 |
| verify_bug_226_stream_anchor.cjs | playback | S2 |
| verify_bug_239_cover_frame_budget.cjs | files | S2 |
| verify_bug_245_no_compat_banner.cjs | misc | S2 |
| verify_bug_246_enqueue_title_live.cjs | download | S2 |
| verify_bug_246_queued_missing_rows.cjs | download | S2 |
| verify_bug_248_enqueue_item_live.cjs | download | S2 |
| verify_bug_249_batch_actions.cjs | misc | S2 |
| verify_bug_250_home_cover_requests.cjs | files | S2 |
| verify_bug_251_series_title_brackets.cjs | files | S2 |
| verify_bug_252_merge_dialog_i18n.cjs | files | S2 |
| verify_bug_253_stream_duration.cjs | playback | S2 |
| verify_bug_254_nobytes_visibility.cjs | misc | S2 |
| verify_bug_256_recycle_identity.cjs | misc | S2 |
| verify_bug_257_queue_control.cjs | download | S2 |
| verify_bug_258_series_kind_year.cjs | files | S2 |
| verify_bug_259_tag_i18n.cjs | files | S2 |
| verify_bug_260_slot_label_once.cjs | misc | S2 |
| verify_bug_261_cache_actions.cjs | misc | S2 |
| verify_bug_263_item_edit_i18n.cjs | misc | S2 |
| verify_bug_265_source_info.cjs | misc | S2 |
| verify_bug_271_slow_stream.cjs | playback | S2 |
| verify_bug_277_queue_priority.cjs | download | S2 |
| verify_bug_281_episode_desc.cjs | files | S2 |
| verify_bug448_startup_readiness.cjs | engine | S2 |
| verify_bug450_progress_denominator.cjs | playback | S2 |
| verify_bug450_real_stream.cjs | playback | S2 |
| verify_bug451_ctxbar_no_overlap.cjs | shell/media-library（BUG-451 搜索框×动作组不重叠 + BUG-882 删除「更多」按钮：7 个视口宽度下量 `media-search-input` 的 w-80 容器右边界 vs 右槽首按钮左边界 overlap≤0、末按钮 `media-dedupe` 右边界 vs 栏右 spillRight≤0；`media-more-actions` 计数=0、5 颗动作全常驻且有非零几何（flat=5/5）；反向变异装回折叠版实测 7 宽度全红（more=1、flat=1/5），还原后 7/7 全绿；截图 verify_shots/bug882_media_toolbar_1200.png） | S2 |
| verify_bug454_avatar_initial.cjs | tg | S2 |
| verify_bug456_category_counts.cjs | files | S2 |
| verify_bug999_sidebar_counts_live.cjs | files+shell | S2 |
| verify_bug573_format_badge.cjs | files | S2 |
| verify_bug574_state_consistency.cjs | download+files | S2 |
| verify_bug575_576.cjs | files+download | S2 |
| verify_bug238_binary_plugins.cjs | settings | S2 |
| verify_bug578_unified_plugins.cjs | settings | S2 |
| verify_bug579_ffmpeg_tools.cjs | settings+engine | S2 |
| verify_bug580_bake.cjs | playback+engine | S2 |
| verify_bug581_install.cjs | playback+engine | S2 |
| verify_bug585_cancel_delete.cjs | playback+engine | S2 |
| verify_bug588.cjs | shell | S2 |
| _diag_contextbar_overlap.cjs | files | S2 |
| _diag_ctxbar_candidates.cjs | files | S2 |
| verify_cache_queue_visibility.cjs | download | S2 |
| verify_cache_stall.cjs | misc | S2 |
| verify_card_kind_signal.cjs | misc | S2 |
| verify_compat_stream.cjs | playback | S2 |
| verify_debug_service_parity.cjs | engine | S2 |
| verify_default_download_dir.cjs | download | S2 |
| verify_dl_paused_visible.cjs | download | S2 |
| verify_entry_state.cjs | misc | S2 |
| verify_episode_source_actions.cjs | files | S2 |
| verify_episode_unified_edit.cjs | files | S2 |
| verify_ingest_no_blink.cjs | download | S2 |
| verify_ingest_pipeline.cjs | download | S2 |
| verify_media_library_backend_independence.cjs | files | S2 |
| verify_media_library_real.cjs | files | S2 |
| verify_merge_frontend.cjs | files | S2 |
| verify_p5_export_preview.cjs | files | S2 |
| verify_p6_export.cjs | files | S2 |
| verify_play_primary.cjs | playback | S2 |
| verify_playback_all.cjs | playback | S2 |
| verify_playback_cache.cjs | playback | S2 |
| verify_playback_io_contention.cjs | playback | S2 |
| verify_playback_rate_limit.cjs | download | S2 |
| verify_playback_rate_profile.cjs | download | S2 |
| verify_playback_stutter_probe.cjs | playback | S2 |
| verify_playback_untitled_label.cjs | playback | S2 |
| verify_rate_judder_sweep.cjs | download | S2 |
| verify_rate_real_display.cjs | download | S2 |
| verify_series_description_slot.cjs | files | S2 |
| verify_series_detail_layout.cjs | files | S2 |
| verify_bug593_layout.cjs | files | S2 |
| verify_series_tab_604.cjs | files | S2 |
| verify_series_detail_rows.cjs | files | S2 |
| verify_series_detail_605.cjs | files | S2 |
| verify_series_detail_616.cjs | files（剧集详情排版：按钮同高/动作组不压线/介绍归位/抽帧/行高/文案字数） | S2 |
| verify_series_master_detail.cjs | files | S2 |
| verify_series_merge_batch_contract.cjs | files | S2 |
| verify_series_merge_ui_wall.cjs | files | S2 |
| verify_series_multi_select_merge.cjs | files | S2 |
| verify_series_not_found.cjs | files | S2 |
| verify_tag_hash_mode.cjs | files | S2 | — 已废弃：媒体库标签云整块已移除（S2 不再适用）
| verify_tg_album10_tiles.cjs | tg | S2 |
| verify_tg_error_i18n.cjs | tg | S2 |
| verify_tg_gating.cjs | tg | S2 |
| verify_tg_ownership.cjs | tg | S2 |
| verify_tg_viewer_sequence.cjs | tg | S2 |
| verify_ui_render.cjs | misc | S2 |
| verify_unsupported_halt.cjs | engine | S2 |
| _probe_252_residue.cjs | misc | S2 |
| _probe_cat_switch.cjs | misc | S2 |
| _probe_cat_switch2.cjs | misc | S2 |
| _probe_cat_switch3.cjs | misc | S2 |
| _probe_inflight_race.cjs | misc | S2 |
| _probe_sd_audit.cjs | misc | S2 |
| _probe_series_detail.cjs | misc | S2 |
| _probe_series_ia.cjs | misc | S2 |
| _probe_tag_dialog.cjs | misc | S2 |
| _probe_untitled_where.cjs | misc | S2 |
| _probe_wall_scroll.cjs | misc | S2 |
| _shot_bug413_card.cjs | misc | S2 |
| _shot_series_album_060.cjs | misc | S2 |
| _shot_pages_eval.cjs | misc | S2 |
| verify_bug396_status.cjs | misc | S2 |
| accept_series_page_contract_510_514.cjs | shell | S2 |
| accept_series_sources_quality_113.cjs | shell+engine | S2 |
| accept_series_album_060.cjs | shell+engine | S2 |
| accept_single_snapshot_564.cjs | download+engine | S2 |
| accept_failed_tree_565_566.cjs | download | S2 |
| accept_row_uniform_570.cjs | download | S2 |
| verify_series_detail_628.cjs | files（剧集详情：编辑入口不被介绍区门控/预览框 ≤1/3/元信息非一行一个/动作行在 TAB 上/标签在类型说明上） | S2 |
| verify_playback_592.cjs | files（播放：未转码位置不产生 seek 自激，含 durationchange 反向证伪） | S2 |
| verify_bug627_crash_trace.cjs | 通用（崩溃留痕：面包屑/心跳/异常结束回放/播放期面包屑） | S2 |
| verify_series_detail_633.cjs | files（剧集详情语义级判据，**不写死像素**：弹窗点外部不误关、年份无 spinner 且默认当年、标签在说明下、封面槽形随主图方向且实测比例==声明比例、主栏铺满且无固定宽度上限、每源独立展开、无「合并自」、介绍限高可展开且展开后解除裁切、转码失败原因直出且重建缓存后标记消失；含 C4e/C4f/C5b/C8d/C6d/C9e 六条反向变异自证有牙。契约版本：C4→BUG-695、C5→BUG-800、C6→BUG-675、C9→BUG-710 C2） | S2 |
| run_series_domain_s2.cjs | files/series（**剧集域 S2 总入口**，BUG-841 处置第 3 条：两级门禁 —— `GATE` 为真实栈可跑且须全绿（阻塞，退出码 2），`WATCH` 为已知不可用、挂 BUG-842（只计数不阻塞）；`--gate-only` 只跑 GATE。把 WATCH 提到 GATE 的唯一方式 = 修好跑绿后改一行，降级必须在 BUG 档留证据） | S2 |
| verify_bug843_nav_ready.cjs | 通用（**验收资产自证**，BUG-843：导航判据必须是「页面可用」而非「load 事件在 30s 内发生」；自带首屏资源长尾 HTTP 夹具，不依赖 dev 栈；含就绪窗口默认 60s / `ORIG_VERIFY_NAV_TIMEOUT_MS` 可配置、超时后 `readyState`+`rootChildren` 诊断、死端口反向证伪；MUTANT-1 旧判据 / MUTANT-2 恒绿探针均实测被判红） | S2 |
| verify_player_menu_636.cjs | playback（播放页：侧栏开合用菜单图标、折叠展开同一图标、选集列表头无装饰图标，含 chevron 反向变异） | S2 |
| verify_playback_642.cjs | playback（播到无缓存进下一集：等待缓存文案 3s/放弃阈值 20s/源只换 1 次/切集后自动续播；附 BUG-643 预烤 `?bake=1` 200） | S2 |
| verify_cover_picker_645.cjs | files（换主图：候选含每集挂图/图册分组、标签非空、itemId 去重、缩略图 object-contain；含「只列 poster」反向证伪） | S2 |
| verify_locate_by_id_646.cjs | tg（TG 定点回源：message id 200 且 id 相等/不存在 404/UI 的 located-pin 与高亮/不出现「未能在 TG 面板定位」toast） | S2 |
| verify_tg_card_contract.cjs | tg（BUG-1003 终局卡片契约门禁：唯一模板 `TgMediaCard.tsx` 持有 shell/缩略图/meta/标签原语；`TgHitUnit`、`LinkEmbeds`、`MessageBubble`、`AlbumBubble` 全部只委托 `TgCardRow`+`TgCardDetail`，C 面必走 `TgCardViewAdapter`；禁手写 `p-2`/`bg-surface/40`/`bg-surface-2/60`；结构断言无需运行栈；21/21 + `--teeth` 5 例反向变异必红） | S2 |
| verify_filter_done_649.cjs | tg（筛选完成：doneAt 落库、命中数归零、历史命中仍可查、重复点不后推、置 0 重新开始） | S2 |
| verify_tg_card_unify.cjs | tg（BUG-1003 统一模型/行为契约门禁：两面共用 `TgCardView`+`TgCardRow`/`TgCardDetail`；禁 `target="_blank"`/`linkOpenOriginal`/`line-clamp-3`/散写芯片字面量；`--selftest` 注入外跳、删展开、去统一模型、散写芯片四例必红） | S2 |
| verify_bug1003_unified_card.cjs | tg（BUG-1003 真实运行态 CDP 验收：活库搜索命中行与详情内嵌链接卡同屏；断言外壳 token/标题/meta 逐字一致、链接卡可展开且出 caption 全文、唯一跳转出口 = APP 内定位、零网页外跳、无 button 嵌套警告；12/12，截图落 `evidence/BUG-1003/`） | S2 |
| verify_tg_card_standard.cjs | tg（**零差异规格门禁**，2026-11-24 用户裁定修订、2026-11-27 M4 复报扩充：以 `docs/rules/tg-card-standard.md` §0–§6 + `docs/design/decisions/tg-core-action-and-image-basics-2026-11-24.md` 为规则本体、`tg/TgCardSpec.tsx` 为可机读真源；三面零例外；断言媒体点击=看图（`viewMedia`、禁 onOpenContent 劫持）、入库主位 `primaryAction`、相册单层网格无 `memberOpen` 二级、成员行 `expandable={false}` 终止展开且无二级详情节点、展开区 `variant="inline"` 不画第二张卡片、§6 禁用结构绝迹、handler 全必填；`--teeth` 13 例反向变异必红含"劫持回跳转/恢复二级展开/成员行改回可展开/展开区恢复卡片外壳"） | S2 |
| verify_bug1003_card_standard.cjs | tg（**规格真实运行态验收**，2026-11-24 修订、2026-11-27 M4 同步：活栈收集规则命中面板；断言零外链图标/零外跳、`openInApp` 真定位、相册成员单层缩略图网格、成员行为同卡片内 inline 预览行（无 chevron/无二级详情/无第二张卡片）、媒体点击=开灯箱看图（M1，推翻旧"零灯箱"）、缩略图 72×72；截图 `evidence/BUG-1003/4_*.png`–`6_*.png`） | S2 |
| verify_tg_media_click_and_lightbox_close.cjs | tg（2026-11-27 M6 双门：静态门断言视频点击走唯一入口 `store.openViewer`、图片点击关闭监听、X 贴图片、字节状态透传；真栈门点筛选面板真视频断言 `media-viewer=true` 且灯箱不出现，点图片量 X 距离 ≤60px 并验证点图即关；`--teeth` 3 例反向变异必红；dev 不可达 SKIP 真栈门；证据 `evidence/TG-MEDIA-CLOSE/result.json`） | S2 |
| verify_bug1148_tg_ui.cjs | tg（BUG-1148 复报 M4/M5 双门：静态门断言「修正归属」在 `tail` 固定动作簇而非 meta 行、成员行 `expandable={false}` 且无二级详情节点、展开区走 `variant="inline"` 且成员容器不再是卡片外壳；真栈门量按钮与标题同一水平带（dy≤16）、位于标题右侧、相册展开后成员行无展开热区、缩略图/定位出口齐全、展开区带边框 shell=0、与组行间距 ≤-6px、成员行间有间隔不重叠；`--teeth` 5 例反向变异必红；dev 不可达时 SKIP 真栈门；证据 `evidence/BUG-1148/result.json`） | S2 |
| verify_bug1003_face_identity.cjs | tg（**真实运行态零差异验收**，2026-11-24 修订：活栈同批取 A 面入库行与 C 面频道流卡，逐字比对 §0 字段；动作集判据改为分面 —— A 面 `[openInApp]`（勾选+面板批量入库）、C 面含 `ingest` 核心动作主位（M3）；截图 `evidence/BUG-1003/7_face_A_ingest.png`、`8_face_C_feed.png`） | S2 |
| verify_tg_nav_650.cjs | tg（订阅分组默认展开 + 「监控状态」文字不再出现；含 aria-label 保留断言） | S2 |
| verify_bug652_binary_probe.cjs | engine（二进制探针：装了就有版本/不许静默 null/probeError 与 lastError 分离/跨 60s TTL 不重新 spawn⇒延迟 <1500ms） | S2 |
| verify_bug653_transcode_repair.cjs | engine（转码失败自愈：注入失败→循环消费+代理落盘→probe 恢复 / 退避不被提前消费 / 陈旧 .part 清扫而新鲜保留 / itemId=0 反向证伪 / failures+repair 两入口） | S2 |
| verify_bug653_badge_visual.cjs | shell（失败徽标实拍：含「第 N 次」「HH:MM 自动重试」且 title 是真 ffmpeg 原因；注入标记自清） | S2 |
| verify_bug654_startup_timing.cjs | engine+shell（启动全链路计时：daemon/tg 阶段行存在且 bind<3s、tg spawn→listen<15s；壳 early-ensure 行 <2s） | S2 |
| verify_bug647_cover_visual.cjs | files（横版主图视觉留档：剧集 325 的真实 480×270 poster 在 150×9:16 槽内 dx=dy=0、object-contain、底色 rgb(39,39,42)） | S2 |
| verify_bug656_diag.cjs | misc | S2 |
| verify_bug656_episode_switch.cjs | playback（跳集加载态：冷集转圈 3s 内出现/加载中无播放按钮/自动起播/落点=跳过窗口起点 ±3s/orig-tg.log 锚定行 wire 证据（BUG-658）；含转圈判据反向证伪） | S2 |
| verify_bug655_download_resume.cjs | engine（下载断点续传：中断后 .part 保留/重试 done 且 .part 收尾/字节到位/resume 日志行；含 Drop 旧行为反向证伪） | S2 |
| verify_bug657b_frame_preview.cjs | playback+engine（进度条位置帧悬停预览：雪碧图清单/图片 200/落盘缓存命中 <500ms/悬停前无预览/悬停后 data-sec 随位置变化；CDP 真实鼠标事件驱动） | S2 |
| verify_bug657a_multi_skip.cjs | playback（BUG-657A 多段跳过真实执行：A1 起播落首个可播起点/A2 播到段末跳下一段/A3 暗带数=跳过段数且位置正确/A4 seek 落缺口被钳出/A5 冷集锚定起转+服务端锚定日志/A6 写入读回闭环；含运行后端契约预检） | S2 |
| _diag_bug656_anchor.cjs | playback（诊断：换集 wire 抓包——probe/锚定/?bake 请求全记录，BUG-658 取证；夹具已迁 skipSegments head gap） | S2 |
| verify_bug753_skip_editor.cjs | episode+skip（BUG-753/747 界面验收：集编辑面板跳过区间编辑器存在/多来源切换器/标尺或时长未知回退/整理对话框新增重排区块；CDP 截图落 verify_shots/bug753） | S2 |
| accept_skip_editor_persist_bug778.cjs | episode+skip（BUG-778 回归：编辑器「输入/拖拽不持久」clobber 反向证伪——键入 "30" 持久化不回弹/C4 读数 0:30/拖拽 25% 值变 63s；CDP 真实栈 + data-testid，落 verify_shots/bug778） | S2 |
| verify_bug791_play_interval_semantics.cjs | episode+skip（BUG-791 拍板 B 验收：编辑器语义 = **播放区间**——C1 默认一行全段全播+绿带覆盖整轨+预览首行「将播放」；C2 起点改 90 ⇒ 将播放 1:30–结尾 / 将跳过 0:00–1:30（旧语义方向相反必红）；C3 保存 roundtrip；C4 还原全播 ⇒ 将跳过 `—`；测完还原区间不污染库数据；落 verify_shots/bug791） | S2 |
| accept_player_no_text_select_bug779.cjs | player（BUG-779：播放窗口文本可选中 → 根容器 select-none；CDP 真实栈断言 media-viewer/viewer-title 计算 userSelect=none + 程序化 selectAllChildren 返回空；落 verify_shots/bug779） | S2 |
| accept_move_to_slot_bug771.cjs | series+move（BUG-771 界面验收：源级「移到指定集」——备用来源行入口/对话框文案「指定第 X 集、不累加」且无「起点」/默认目标=本剧/集号输入 3 原样保留/取消不写库/**反向证伪：拆分对话框已无 `series-split-to-existing` 与 `series-split-target-*`**/多选态批量入口/按钮文案无 i18n key 泄漏；CDP 真实栈 + data-testid，落 verify_shots/bug771-move；并含 BUG-872「移到…」弹层不溢出视口几何断言：popupRight≤innerW、popupW≤triggerW、Escape 关闭弹层；反向变异弹层为 w-[600px] 时宽度断言实测判红（popupW=600 triggerW=298），还原后 31/31） | S2 |
| verify_bug754_transcode_plugin.cjs | plugins（格式转换插件 BUG-754/755：侧栏分组改名「插件」/ffmpeg 检查卡（版本+路径+缺失阻断）/预设→命令预览真绑定（含两预设反向证伪）/素材选择器勾选/引擎端到端转码→done+新条目+夹具自清并删字节） | S2 |
| accept_q1_viewer_tabs.cjs | playback（播放页右栏 TAB：选集在前/默认选集，含 DOM 顺序 + aria-pressed 反向证伪） | S2 |
| verify_bug835_unified_player.cjs | playback（BUG-835/836：播放页统一版式——无剧集视频路径右栏 300px 恒在/介绍+选集两档/底部 `viewer-text` 撤销断言/状态底栏三段同源事实/剧集路径同骨架；含 RF1 旧门控、RF2 撤底栏两组反向证伪 + 字节级还原；CDP 真实栈，落 verify_shots/bug835） | S2 |
| accept_p0_queue_fav_word.cjs | playback+plugins（P0：收藏筛选/五角星/转码队列并发上限/状态芯片不得复辟「已缓存」，CDP 真实栈 6 断言） | S2 |
| accept_p1_ia_remediation_hw.cjs | playback+plugins+settings（P1：就绪态零状态卡+未就绪处置框/任务流主栏全宽+高级折叠/并发徽标/硬解继承预览与真命令双向证伪/设置页作用域文案，CDP 真实栈） | S2 |
| accept_p1b_picker_direct.cjs | plugins+media（P1b：素材选择器体积降序+码率列+分辨率/体积筛选+全选结果/剧集分集行「转码」直转入队+成功回执+夹具自清，CDP 真实栈） | S2 |
| accept_viewer_header_no_cache_badge_bug781.cjs | playback（BUG-781：播放页返回行右端禁常驻「已缓存」——`viewer-play-state` 在该行数量=0 / 返回行文本不含「已缓存」/ 牙齿：同页选集列表仍渲染含「可直放」的稳态词/ 面板开关仍在；CDP 真实栈，落 verify_shots/bug781） | S2 |
| accept_episode_frame_fixed_size_bug782.cjs | series（BUG-782：详情栏本集预览框定尺 9:16（169×300）不随素材方向变 / C3 底部两角真圆角（角点 elementFromPoint 落到父容器）/ C4 贴片＝封面基准全宽直角 inset≈0/radius=0（BUG-797 用户裁定 supersede 旧「内缩 5px + 自带圆角」，避角改由框 overflow-hidden 承担）/ 横版剧集 1019 框尺寸差 0px 且 object-contain；CDP 真实栈常态 8/8，落 verify_shots/bug782） | S2 |
| accept_sprite_portrait_aspect_bug784.cjs | engine（BUG-784 引擎侧像素验收：竖版源 tile=90×160 且 tileAspect=源 0.563 / 内容包围盒占满格子 / 内容宽高比 0.570±0.10 / 牙齿：tile 宽高比必须≠16:9；ffmpeg 解像素直量产物，不靠命令字符串） | S2 |
| accept_stream_readiness_bug783.cjs | playback（BUG-783：可见状态词统一「可直放」。引擎逐集下发 streamReady；★ BUG-979 起 `streamReady=false` **不再改变状态**；★ BUG-980 起门控不再等代理（有字节即挂播放器），C 段样本走 `/raw` 直投路径：B1 断言该集仍是 `playable`「可直放」且 `data-cached=1`（代理缺席只影响起流几秒，由播放器内「正在优化视频…」瞬时面承接，**此时禁挂 video**）；就绪后自动起播并推进） | S2 |
| accept_forward_seek_direct_bug786.cjs | playback（BUG-786：合并轴向前落点必须**直跳**正确位置。冷落点走 `?t=` 深位起转（`t≈落点` 上网 + 6.9s 直落 + 无爬坡），热落点秒落；12s 直落上限把旧「卡段头等缓存扫爬」咬红；牙齿 --teeth 网络层剥 `t=` ⇒ B1/B3 必红） | S2 |
| diag_bug786_repro.cjs | playback 诊断（BUG-786 取证：单集首点路径门控→挂载→落点时间线；只读+播放，不作门禁） | diag |
| accept_frame_preview_portrait_bug784.cjs | playback（BUG-784 界面验收：竖版视频进度条悬停预览为竖版 90×160（h/w=1.78）、宽高比 0.563、真实鼠标事件驱动；截图落 verify_shots/bug784） | S2 |
| accept_ffmpeg_concurrency_cap_bug780.cjs | engine（BUG-780 复发黑盒进程验收：并发 8/20 路锚点流请求后，**真正在干活**的 ffmpeg 数 ≤2 / 每路线程 ≤60 / 总 RSS ≤1400MB / 断开后进程数回落到基线；牙齿：`measure.ps1` 同源 A/B（默认 937MB·116 线程 vs 限线程 451MB·35 线程），旧实现 4 路≈3.7GB；采样落 verify_shots/bug780-regress） | S2 |
| accept_write_retry_on_engine_restart_bug785.cjs | shell+engine（BUG-785：引擎重启窗口（引擎不在监听 ⇒ `fetch` 直接 reject）内保存集号必须自动重试成功并真落库。用 CDP `Fetch.failRequest` errorReason=ConnectionRefused 在网络层打断前 2 次 PATCH ⇒ 引擎侧集号变 10→11 且 PATCH 尝试数=3；牙齿：截断全部 PATCH ⇒ 5 次尝试封顶、界面报「资料库服务不可达」、服务端数据不被写、输入不丢；跑完把集号还原。装回零重试实现（`NET_RETRY_BACKOFF_MS=[]`）本脚本 C2/C3 必 FAIL，已实证） | S2 |
| accept_preparing_switch_bug788_789.cjs | playback（★ 2026-11-13 判据迁移：等待面早在 BUG-783 修订里就从全屏遮罩降级为右上角非阻塞角标，B1–B4 改按角标形态校验（小面积 <5% 视口、`pointer-events:none`、video 恒挂载），角标不在场记 SKIP；C1 不再绑死 `/stream`（`/raw` 同样是可播播放器）。BUG-788/789：等待面须**画面打底 + 轻量加载/文字**（backdrop naturalWidth>0、遮罩 border=0px 且背景透明、无可见 video）；「待优化→已缓存」切换在注入 probe ready=false 的两真源不一致窗口下仍须 4s 内挂出 `/stream` 播放器且 currentTime 持续推进；牙齿 --teeth 反向变异（隐藏 backdrop + 加回 1px 黑框）⇒ B2/B3 必红，把 series 的 streamReady 全改 false（等价旧实现不认列表真源）⇒ C1/C2/C3 必红；截图落 verify_shots/bug788-789） | S2 |
| diag_bug789_switch.cjs | playback 诊断（BUG-789 取证：真实点击「待优化→已缓存」，采样 preparing 遮罩 / video 状态 / probe 请求；`BUG789_FAKE_PROBE=1` 注入 ready=false 复现「高亮已变但 hold=1/videos=0 卡死」；只读+播放，不作门禁） | diag |
| accept_episode_state_dot_visible_bug790.cjs | shell（BUG-790：六档状态点 token 的 computed 背景色均非透明 + 旧 `bg-destructive`/`bg-border` 别名生效 + 真实详情行/播放页右栏每行可判读 + 带词行词色===点色；牙齿 --teeth 在 goto 后注入 CSS 把圆点与探针压成 transparent ⇒ B1/B2/B3/C1/C2 必红；截图落 verify_shots/bug790） | S2 |
| accept_download_counts_speed_bug793.cjs | download（BUG-793：真栈 `/api/downloads` 快照 + 浏览器内受控 fixture（queued / done=0 / total=9 / 9 条 entries 前 8 条 hasBytes）；速度槽只有一个状态、Sheet 条数 `[9,8,1]`、折叠行不含 done/total 且与 Sheet 总数一致；牙齿把「速度 - 排队中」与 `0/9` 装回必红；截图落 verify_shots/bug793） | S2 |
| accept_settings_no_status_bug794.cjs | settings（BUG-794：设置页「关于」无状态卡 / 无状态监控词 / 顶栏两视图无 context-active+context-speed / 底栏状态监控仍在 / 「统一下载管理」说明在场 / 不再分来源 / 导航描述不承诺运行态；牙齿 --teeth 装回旧状态卡 + 分来源说明 + 顶栏读数 ⇒ A1/A2/A3/A5/A6/A7 必红；截图落 verify_shots/bug794） | S2 |
| accept_ui_batch_bug796_800.cjs | shell（BUG-796/797/798/800：真栈详情页；多余小字从源码+双 locale+可见文本三处消失；两颗换图贴片 computed 形态一致**且以「更换主图」封面全宽黑条为基准 0px/32px/inset-x-0**（用户 2026-11-04 拍板，supersede BUG-782 内缩圆角）；默认 opacity=0/pointer-events=none + CDP 真实鼠标 hover 与键盘 focus 前后对比显形；D0 真栈逐个点开剧集卡直到找到真实渲染 80ch 正文节点的夹具（默认 967，可用 BUG800_SERIES 覆盖），D1/D2 在 900/1280/1600/1920 四档视口测布局右缘贴边、无固定 max-width 且正文限宽不随视口增长；常态 13/13，牙齿 --teeth 装回小字文案/「更换本集主图」内缩圆角形态/常驻可见/max-w-[1240px]+mx-auto ⇒ B2/C1/C2/C3/C4/D1/D2 必红 exit 1；截图落 verify_shots/bug796_800） | S2 |
| accept_ffmpeg_no_orphan_bug799.cjs | engine（BUG-799「无播放仍大量 ffmpeg、杀掉自动再启动」：真栈取真实视频 itemId，发起 `?speed=2` 变速流后**真的销毁客户端 socket**，10s 内 live ffmpeg（`-f mp4 pipe:1`）归零，再观察 10s 不回升（证明 `transcode_repair_tick` 未补 spawn）；牙齿 --teeth 保持连接不主动断开（等价旧实现「断开也继续转完整片」）⇒ A1/A2 必红，同时证明该请求确实会 spawn live ffmpeg，A1 常态的 0 不是恒绿；只读进程树、不 kill 任何用户进程；采样落 verify_shots/bug799/ffmpeg-trace.json） | S2 |
| accept_engine_contract_bug802.cjs | shell（BUG-802 构建号口径：底栏状态面板契约行 `data-ok/data-missing`；常态 5 个界面必需端点齐备且文本不含旧「界面与引擎不是同一次构建」；三类标识（壳 exe 烙印 / 引擎 exe 烙印 / vite 实时源码）分开且引擎提交与 `/health.build` 实测一致；双 locale 旧死 key 清除；B 用 CDP Fetch 把 `/api/activity` 变成 404 ⇒ 契约行必须直出 `/api/activity` 端点名（真 A/B）；常态 7/7，牙齿 --teeth 装回「只有两个 hash」旧提示并撤掉三类标识 ⇒ A2/A3/A4 必红；截图落 verify_shots/bug802） | S2 |
| accept_multi_switch_no_deadlock_bug795.cjs | playback（BUG-795「多次切换含待优化后所有视频无法播放」：受控故障窗口把 probe 挂成永不返回并把每集标为待优化，真栈连续切换 6 集后每一集 8s 内挂出目标 `/items/:id/stream` 可见 video 且 preparing 不残留、再切回引擎侧已就绪集后 currentTime 真的推进；slow 窗口下 bake 次数不随 probe tick 累积且 probe 间隔出现 ≥3.5s 退避档；牙齿 --teeth 用 CDP Fetch 在网络层把 vite 的 `useStreamReadiness.ts` 换成反变异旧实现（无超时 / 每 tick bake / 固定 2s），浏览器真跑旧门控 ⇒ B1/B2/C1/C2 必红；证据落 verify_shots/bug795/trace.json） | S2 |
| accept_plugins_ohplug_bug801.cjs | plugins（BUG-808/801：`.ohplug` 注册表安装/卸载、默认 `enabled=false`、sha256 不匹配 422、远程 URL 拒收、zip-slip 不逃逸、重装幂等；真栈 daemon 端点 + 牙齿装回「扫盘即发现」必红） | S2 |
| verify_bug809_ui.cjs | settings+plugins（BUG-809 本地 `.ohplug` 导入 UI：导入卡渲染 + 真栈安装后列表显示「已停用」+ 卸载清除；CDP 真实栈截图落 verify_shots/bug809） | S2 |
| resolver（orig-daemon/src/resolver.rs `#[cfg(test)]`） | download-resolver（BUG-806：`provides=["resolver"]` 扩展点；真栈集成测试：仅 GitHub 系派生候选、挑最快且支持断点镜像、拒收无断点镜像、全候选失败回退直连不阻断下载；`cargo test -p orig-daemon resolver` 4/4 PASS） | S2 |
| verify_episode_state_stable.cjs | shell（BUG-818 分集状态迟滞：A 组旧口径 streamReady 翻转必乱跳（playable↔preparing 交替，★ 该口径 BUG-979 已废弃，仅作对照）；B 组瞬态 processing 被钳在 playable；C 组持久 processing（>3s 窗口）才接受降级、窗口内保持（牙齿：demotionSince 维护装回 committed 变更块内 ⇒ C 必红=永久钳死，已实证）；D 组 missing/error/cancelled 硬事实立即接受；E 组首次 preparing 不误判；F 组切集基线隔离） | S2 |
| verify_bug584_stats_nerds.cjs | playback（BUG-584 Stats-for-Nerds 真栈 GUI 验收：按 D 唤出面板，实时 fps>0（rVFC 真采样）/帧间隔分位 ms/流模式解析非「…」/缓冲区间条/丢帧 sparkline/供给速率两级策略（大跳出已缓冲区→冷集 live 流，实测 7.8× 实时）/ffmpeg 五行；牙齿再按 D 消失、第三次恢复；截图落 verify_shots/bug584） | S2 |
| verify_bug820_transcode_visibility.cjs | playback+engine（BUG-820 状态监测入口+「转码在转哪个」：工具栏 ⓘ 按钮（点击非 D 键开关三连）/引擎 `/api/media/transcode/active` RAII 注册表（spawn 登记、任何退出路径 Drop 注销）/面板「转码活动」区块按 pid 锚定行+item 标题解析+「烤制」标注+路数与端点 count 对照；牙齿：烤制结束（proxy ready）ffmpeg 退出后 active 归零不泄漏；bake=1 才触发烤制（probe=1 不 spawn）；截图落 verify_shots/bug820） | S2 |
| scripts/verify_bug_links.cjs | 缺陷管理数据层（非 UI 域；BUG-839/840：站内链接端口无关 + md↔git-bug 对齐；S1 静态 0 处端口链接 / S2 GraphQL 回读 14 条评论 0 绝对链接、196 条相对链接 / S3 CDP 真实渲染 23 个相对 href、反向证伪装回旧绝对链接必败、点击清单链接后端口保持；13/13；截图 verify_shots/bug_links） | S2 |
| scripts/verify_media_registry.cjs | 缺陷管理层（非 UI 域；BUG-841/172/824：13 个统合档编号列不折行（不可断表头 + 13 条首评脏清单清理）、媒体库域 76 项全量清单/计划/状态对账、BUG-172 接口未抽出事实核查；S1 静态 13 档宽表头 + 76 行计划列 + 840 档水位，S2 GraphQL 回读 13 评论 + 首评清理 + 841 自包含实体 + 172 仍 OPEN，S3 CDP 真实渲染 7 张表编号全单行且列宽 ≥100px、反向证伪装回旧 3 列 56px 必折行；31/31；截图与日志 verify_shots/media_registry） | S2 |
| scripts/verify_ffmpeg_triage.cjs | 缺陷管理层（非 UI 域；BUG-823/842/843/844/845：ffmpeg 两进程模型与缓存状态机裁定的登记留痕；S1 静态四节裁定 + 五档状态机 + 三条相对链接 + 840 档水位与 README 无新增索引行，S2 GraphQL 回读 843/844/845 为 OPEN 自包含实体 + 823/842 评论含归口与真实编号，S3 反向证伪删节/删裁定/装回绝对链接/删相对链接/空正文必败；30/30） | S2 |
| scripts/verify_part_budget.cjs | 缺陷管理层（非 UI 域；BUG-823/845/846/847：.part 两类语义与统一磁盘预算裁定；S1 静态裁定节七项对策 + 实测盘面数字 + 代码事实（非空保留 / _tmp 剪枝 / 只算 mp4 / 断连续写）+ 新缺陷无 md 无索引行，S2 GraphQL 回读 846/847 为 OPEN 自包含实体 + 823/842/845 评论含相对链接 + 只读盘面报告，S3 反向证伪删节/删关键词/删相对链接/装回绝对链接/空正文/只算 mp4 必败；47/47） | S2 |
| scripts/verify_bug846_part_reclaim.cjs | 缺陷管理 + 引擎数据层（非 UI 域；BUG-846 开工与 2026-11-05 讨论留痕；S1 静态断言 blob.rs 分类/TTL/预算/回收与 cache.rs parts/reclaim 路由 + inflightParts + dry-run 双开关 + BUG-823.md 开工进度，S2 回读 cargo test 8/8 证据、dry-run 清单（59 个 / 7.61 GiB，判死 44 个旧 UUID / 6.42 GiB）与 GraphQL 主串 D1..D12 + 7 个叶缺陷回指，S3 反向证伪删 LegacyOrphan / 删 inflightParts / 删 --yes / 删留痕段 / 空正文 / 只算 mp4 / 抹 keptActive / cargo 失败态必败；`--refresh-evidence` 现场跑单测与 dry-run 清单以换机复现；`--live` 先对账 dev 栈 bin/orig-tg.exe 与 release 产物逐字节一致（BUG-848 门禁，陈旧必 FAIL），再探 /api/cache/parts、/api/cache/stats 与 dry-run reclaim 并落状态码+响应体到 verify_shots/part_reclaim；404 空 body 容错不抛异常；非 live 27/27，live 另 8 项） | S2 |
| ../../scripts/check_single_media_store.py | engine+data（BUG-807 批次 2 / D2-C 单一媒体库门禁：静态钉死 `orig-daemon/src/state.rs::tg_db_path()` 默认指向 `<data>/media/media_library.db` 且保留 ORIG_TG_DB 显式覆盖；实测逐表比对 7 张 TG 域行数、media_series 非空归集键、两库 download_dir 一致；`--teeth` 把默认路径变异回 tg/store.db 或别的库必 FAIL） | S2 |
| ../../scripts/merge_tg_into_media_store.py | engine+data（BUG-807 批次 2 / D2-C 一次性合库工具：默认只读且必须 FAIL，显式 `--apply` 才写；停机护栏（四端口在听即拒绝）、备份两侧库含 WAL、WAL checkpoint、只对 7 张 TG 域表 INSERT OR IGNORE、媒体表/app_setting 逐键值零改动、sqlite_sequence 上界跟进、失败整体 rollback；`--data-dir` 隔离副本彩排跳过端口护栏） | S2 |
| ../../scripts/verify_d2c_merge.py | engine+data（BUG-807 批次 2 / D2-C S2：真实库只读，用 SQLite backup API 做两份一致快照；R1 先红两门禁必 FAIL / R2 反向证伪旧库查 `series_filing_key(1021)` 无行必 404、新库有非空归集键 / G1 对副本合库 / G2 后绿两门禁必 PASS / C1 TG 域逐表合入、C2 媒体表零改动、C3 app_setting 零改动、C4 主键上界跟进；`--teeth` 少合一张 TG 表或清空归集键必重新判红；常态与含牙齿均 PASS） | S2 |
| verify_bug850_fallback_timeaxis.cjs | playback（BUG-850 播放中流断降级的时间轴一致性：静态 C1 播放器内 `v.src =` 直写 0 处 / C2 降级分支唯一（禁死代码）/ C3 五轴状态原子提交 + setActiveSrc / C4 换档 effect 降级源护栏；运行时 bug850_harness.html 真 React+真 DOM 受控媒体时钟，冷流拖到 ?t=600 → 内容 700s → error → A1 换源 / A2 offset 归零 / A3 位置恢复 700 / B1 拖 50% 落 600s（旧实现落 0s）/ B2 不重锚 / B3 不弹回；`--teeth` 反向变异装回旧实现 ⇒ A2/B1 与 C1/C2 必红、删除临时组件后复绿；常态 14/14，含牙齿 17/17） | S2 |
| bug850_harness.html | playback（BUG-850 受控夹具页：vite 5180 下真实挂载 VideoPlayer，src 写入改道 data-bug850-src 以避免浏览器抢先加载，fetch 全拦截不写库；被 verify_bug850_fallback_timeaxis.cjs 驱动，不单独作门禁） | S2 |
| scripts/verify_bug847_proxy_budget.cjs | 缺陷管理 + 引擎预算层（非 UI 域；BUG-847 代理预算计入在途 `.part`；S1 静态断言 routes.rs 的在途 RAII 记账 `InflightGuard`/`PROXY_INFLIGHT_BYTES`、写入期步长 `BUDGET_CHECK_STEP`、准入裁决 `BudgetVerdict`（Ok/EvictThenBake/Deny）、泵内降级 live-only、显式烤制返回 `budget`、超预算删半成品且不记失败、淘汰目标扣掉在途、`.part` 不在淘汰范围、只读端点注册，S2 `--live` 探 `/api/media/proxy/budget` 校验字段齐/total=finished+inflight/verdict 合法/evictable≤finished/max_bytes 与 `/api/tools/ffmpeg` 同源并落证到 verify_shots/bug847，S3 反向证伪装回「只数成品」口径（0 成品 + 101 在途必判 ok ⇒ 检测有牙）、旧分类漏在途（300 vs 800）、删步长/删 release/删端点/删 inflight 参数必败；非 live 17/17，live 另 6 项） | S2 |
| verify_series_frame_poster.cjs | media-library（剧集封面无图 ⇒ 抽视频帧；`lib/seriesFrame.ts` 唯一判据 + 反向变异装回「一律不抽帧」必红；vite 服务模块码断言两处抽帧都走 `mediaItemStreamUrl` 而非 `/raw`、防 BUG-400 陈旧模块；CDP 真实渲染 series 1021 断言 `series-cover-frame` 为 `data:image/*`、ICON 消失、canvas 采样亮度 >8 证明非黑帧（装回 /raw 或 seek 1s 必红）；截图 verify_shots/series_frame_poster.png；26/26；无夹具 → NO_FIXTURE exit 2 不假绿） | S2 |
| ../../scripts/verify_bug824.py | 缺陷管理（BUG-824 媒体库统合 epic 关闭判据；`--phase pre` 8 项验既有事实：76 行清单 / 编号唯一 / 链接与 live 实体 humanId 一致 / 实体存在 / daemon library-status serving+migrated+schemaComplete / daemon series 200 / orig-tg series 404；`--phase post` 8 项验收口动作：md 状态与用户确认日期 / `## 验收证据` 跨机器引用 / `## 收口对账` / 索引行同步 / 实体 CLOSED / `stage:关闭` / 自包含关闭评论；`--self-test` 用合成全绿正例做 15 个反向变异（删清单行 / 复制编号 / 链接漂移 / 服务未就绪 / 端点指回旧宿主 / 状态回 open / 索引不同步 / 实体仍 OPEN / 缺标签 / 缺评论）各自必败 + 正例零报错；端口从 dev_services 常量与 /api/config 解析，脚本内无端口字面量；证据 verify_shots/bug824_closure.json；pre 8/8、post 16/16、self-test 16/16） | S2 |
| ../../scripts/check_bug_content.py | 缺陷管理数据层（非 UI 域；BUG-824/856：域归属与自包含正文门禁。`--audit` 实读 git-bug 全量实体，检出指针 opener / 空壳统合档 / 编号重复 / 无编号 OPEN / 清单表格首列跨 epic 引用 / 已涉及却未填充的 md 档；`--next` 给唯一流程入口（编号 / 实体 / 站内链接 / 真实标题 / 阶段 / 下一步 / 验收命令）；`--backfill --apply` 把 13 个统合档首评由指针骨架回填为自包含清单并逐条回读，`--retitle-824` 同步正名；`--self-test` 19/19 含「域冲突必被抓」「正名后不冲突」「新增编号债务必阻断 / 已登记债务不阻断」反向变异。证据 verify_shots/bug_content_audit.json；`fix_gitbug_lamport.py --audit` 回填后 violations=0） | S2 |
| ../../download-engine/verify/verify_bug_1005_cache_worker_guard.py | engine/media（BUG-1005 删除在途缓存任务后单飞门禁焊死：A1–A8 静态契约核 `CacheWorkerGuard` 的 Drop 释放 / `spawn_cache_task` 挂 `_guard` 且无手写 `release_cache_worker()` / `delete_task` 删行前 `request_cache_cancel` / 三处注释无 `BUG-XXX` 占位；五组内存反向变异（摘 guard / 装回手写 release / 去 Drop / 去取消令牌 / 装回占位符）各自必判红且确认不污染磁盘；常态 11/11） | S2 |
| ../../download-engine/verify/verify_bug1047_convergence.py | engine+shell/playback（BUG-1047 架构收敛：可播性判据唯一真源 = 后端 `derive_direct_playable` 从已落库 format_json 派生并经 `/format` 下发 `directPlayable`，前端只读布尔、删本地黑名单与运行时试错切源、手动出口接线、底栏不再谎称「转码代理流」、伪三态 preparing 删除、文档勘误。静态 A1–A9 + 四组内存反向变异（装回黑名单/自动切源/proxy 标签/去掉下发）各自必判红且零磁盘污染；常态 10/10。配套单测 `derive_direct_playable` 1/1） | S2 |
| ../../download-engine/verify/verify_bug997_playback_budget.py | engine/playback（BUG-997 播放侧转码资源预算恒 ≤2 机器可判据：把用户主观「3 个 ffmpeg 一出现就卡」锚定为源码层契约。A1–A6 静态核后台池 `clamp(1,1)` / 前台 live 默认 1 且 env 覆盖在 / 单测牙齿 `assert_eq!(live,1)` 与装回旧值必红注释 / 规格 `feature-transcode-budget.md` status:decided 且 §6/§7 在场 / BUG-1044 A 播放期零 ffmpeg 前端契约仍在；四组内存反向变异（clamp 装回 1,2 / live 返回改 2 / 删单测断言 / 规格 status 改 draft）各自必判红且不污染磁盘，收尾比对磁盘零改写；常态 10/10。配套单测 `cargo test -p orig-media --lib bug780_transcode_limits_are_bounded` 1/1；当前 UAT daemon build 0f965520 已含方案 A + BUG-1044 A，真栈 `transcode/active.count=0`、无 ffmpeg。GUI 卡顿主观终验交用户） | S2 |
| ../../scripts/fix_gitbug_status_type.py | 缺陷管理数据层（非 UI 域；BUG-1006 `git bug webui` 建缓存报 `cannot unmarshal string into ... common.Status`：全量 plumbing 扫 4262 个 ops blob 定位字符串 `status`，默认 dry-run 给 commit/tree/ops 三层新 hash，`--apply` 带 refs→sha 备份 + update-ref CAS + 复扫归零；`--self-test` 在隔离临时仓库验 8 项 —— 检测器有牙、恰好 1 处替换、新 status 为 int、修复后归零、tree 只换 ops 条目 20 字节、commit 只换 tree 行、装回旧 ops 必红、正常 int status 不误报；实测 1004→1004 refs、changed_refs=2） | S2 |
| ../../scripts/fix_gitbug_root_clocks.py | 缺陷管理数据层（非 UI 域；BUG-1006 第二层 `creation lamport time not set`：按 git-bug `entity/dag/entity.go::readSince` 判据扫 1004 个根 commit 的树，检出缺 `create-clock-*` 的两条手工迁移档；默认 dry-run，`--apply` 只新增一个 `create-clock-N` 空 blob 条目（N 取根自身 `edit-clock-N`）并把空 `author.id` 字节级替换为仓库唯一 identity，重建 tree 与 commit 其余逐字节不变，带 refs→sha 备份 + update-ref CAS + 复扫归零；`--self-test` 11/11 含「装回缺 clock 树必红」「装回空 author 必红」「正常根不误报」） | S2 |
| ../../scripts/fix_gitbug_migrated_ops.py | 缺陷管理数据层（非 UI 域；BUG-1006 第三层 `NewBugExcerpt` 空指针：git-bug op 常量 1=CreateOp / 2=SetTitleOp / 6=EditCommentOp，检出首 op 写成 type 6 且第二个 SetTitle 误写 type 1 的两条迁移档；默认 dry-run，`--apply` 把首 op 归位为带 title/message/files 的 CreateOp、SetTitle 归位 type 2、其余 op 语义不变，重建 tree/commit 仅换 ops 条目与 tree 行，带备份 + CAS + 复扫归零；`--self-test` 9/9 含「装回 type 6 首 op 必红」「全链只剩一个 CreateOp」「最小差异」） | S2 |
| ../../scripts/check_gitbug_refs.py | 缺陷管理数据层（非 UI 域；BUG-1008 `ref file is empty` 导致 webui/CLI/GraphQL 全挂：`git for-each-ref` 对 0 字节 ref 只 warning 且退出 0，故逐文件看字节。L1 空 ref / L2 非 hex 内容 / L3 ref 名非 sha256（git-bug 派生规则）/ L4 悬空对象 任一即红；L5 loose 覆盖 packed 只记 note 不判红（git 正常语义）。一次 `cat-file --batch-check` 批量校验 1000+ ref；`--self-test` 10 项含反向证伪「同一空 ref 用例 for-each-ref 仍退出 0、本脚本必红」；实测 total=1005 / PROBLEMS 0） | S2 |
| verify_bug1217_boot_stage_timing.cjs | engine（BUG-1217 P0 启动分段计时：静态核 daemon 4 个旧 stage + 6 个新增 stage、store 5 个 `[store][boot]` 内部计时、两种前缀与 t_open 基准；I1 stage 只打印不 await、I2 ffmpeg warm-up 不混入启动清单；`--teeth` 5 组：删 daemon/store 打点 / 改前缀 / 改既有 stage 名 / 把打印改 await 必 FAIL + exit 1；常态+teeth 15/15） | S2 |
| verify_startup_migration_gate.cjs | engine/startup（M4 一次性迁移收口：静态核 `mig.album_group_backfill_v1` 标记、`album_group` 两步映射替代 `channel_id || ':' || message_id` 相关子查询、只按 id 填空、六个具名子 stage 与正预算、SLOW 行含 stage/actual_ms/budget_ms/baseline、warm `skipped=1` 明细；`--self-test` 6/6；`--teeth` 组回退旧 SQL / 删标记 / 删 SLOW / 删预算 / 删 skipped / 挪 t_open 必红；常态 15/15） | S2 |
| verify_format_probe_diagnostics.cjs | media/engine（BUG-1328 format probe 失败可诊断：S1 带 ToolSource 的 ffprobe 解析、S2 旧解析委托、S3 format 端点用带来源解析、S4 失败日志含 item/file/ffprobe/source、S5 失败日志含 status/stdout_bytes/stderr、S6 超时、S7 spawn、S8 JSON 解析三类静默分支各有日志、S9 对外仍是 probe failed；`--teeth` 九组改坏必红。静态 9/9 + teeth 9/9 = 18/18） | S2 |
| verify_format_probe_fail_open.cjs | shell/media（BUG-1328 失败后播放不空等：S1 失败探测集合、S2 导出失败状态、S3 available:false 标记、S4 available:true 清理、S5 viewer 读取、S6 探测结束后未知映射 nativePlayable=true、S7 VideoPlayer 在途门控未改；`--teeth` 七组改坏必红。静态 7/7 + teeth 7/7 = 14/14） | S2 |
| verify_bug1230_watermark_candidate_backend.cjs | media/engine（BUG-1230 水印候选后端：候选表 DDL 在 CORE_DDL 且只登记进 MEDIA_RUNTIME_TABLES（不进 MEDIA_TABLES 历史校验清单）；三阈值 T_min=30/C_min=0.6/MIN_TEXT_LEN=2 单一真源；时间判据 spanSec=(max-min)*interval、coverage=命中数/count，纯函数不碰 DB/ffmpeg；四个端点注册，PATCH 为唯一人工裁定写入口且同事务，DELETE 忽略态=3 不写 item；I1 机器不写 verdict、I2 不 spawn ffmpeg、I3 候选表不进筛选、I4 无引擎稳定 503 不静默空候选。teeth 12 组：放宽 T_min / 去覆盖率 / 错登记表 / 删 DDL / 机器写 verdict / 摘裁定端点 / 静默空候选 / 检测触发生成 / 放过非法 verdict / 忽略写回 item / 候选接进筛选 / 忽略态混同 0 必 FAIL + exit 1；常态+teeth 29/29） | S2 |
| verify_watermark_daily_path.cjs | media（BUG-1250 水印判定真值一致性：静态核 verdict 派生 has_watermark、筛选控件在媒体库全域可见、判据含真栈一致性断言；`--teeth` 去派生 / 控件退回子 tab 必红；静态 6/6 + teeth 2/2 + live 2/2） | S2 |
| verify_watermark_ocr_plugin.cjs | media/plugins（BUG-1250 / WM8 水印识别插件闭环：静态核 `provides=watermark-detect`、宿主 detector trait/注入/OCR DTO 无 verdict、检测函数真调插件且经时间判据落候选、前端四端点与候选区三动作；`--teeth` 删插件调用 / DTO 加 verdict / 检测写 verdict / 删候选区 / 裁定改假写必红；`--live` 检测→候选>0→裁定→筛选收敛，无插件时 503 code 稳定。静态 10/10 + teeth 5/5） | S2 |
| verify_bug1250_watermark_blacklist.cjs | media（BUG-1250 / BL1–BL3 水印黑名单标识：S1 独立 `watermark_blacklist` 表、S2 三端点、S3 daemon 注册、S4 候选 view 带 `blacklisted`/`matchedText`、S5 查询时实时派生、S6 候选面板命中徽标、S7 前端 API、S8 命中不写 verdict；`--teeth` 删表/删端点/删注册/删字段/改死 false/删徽标/删 API/命中写 verdict 八组必红。静态 8/8 + teeth 8/8 = 16/16；L4 隔离真栈 15/15，逐项证据回填 git-bug BUG-1250） | S2 |
| verify_bug1089_machine_playback_probe.cjs | settings+media-library（BUG-1089 方案 A：5 个内置极小样本按机器真解码检测；C1 样本存在且 <100KB / C2 `readyState>=2 && videoWidth>0` 且无 `canPlayType` 判据 / C3 版本化 localStorage + 校验 + 广播 / C4 设置页三锚点 / C5 媒体库三锚点 / C6 16 键双语 / C7 6 入口登记 / C8 规格与 M1/M2 台账 / C9 不覆盖后端 `directPlayable` 且不起 ffmpeg / C10 1800ms 并发预算；`--teeth` 10 组变异各必红；常态 10/10、teeth 10/10） | S2 |
| verify_bug1150_plugin_search.cjs | plugins（BUG-1150 在线流入库列表查询筛选：静态核 `PluginTemplate.search` 声明、`TemplateRenderer` card/table 本地 `filteredRows` 过滤（默认 title/tagsText/desc + 声明列）、`data-testid` 搜索框/清除/n·N 计数、筛选态停 infinite sentinel；不依赖源站搜索端点且零逐插件分支；`--teeth` 四组旧实现必红） | S2 |
| ../../scripts/verify_plugin_dev_guide.py | 缺陷管理 + 插件文档（BUG-1153 第三方开发文档统一入口门禁：常态核 `docs/PLUGIN_DEV_GUIDE.md` 存在、docs/README.md 与 design/INDEX.md 一跳可达、11 章节齐、7 份上游文档状态矩阵覆盖、how 链路关键约定与 §9 当前缺口；`--teeth` 删矩阵 / 删矩阵行 / 断 README 链接 / 抹掉 `source.search` 缺口四组必红） | S2 |
| ../../scripts/verify_prototypes.py | 前期依据 + UI 原型（BUG-1154 / 2026-12-21 工具迁移：常态核 `docs/prototypes/*.html` 静态原型根标记、共享 `prototype.css` 链接、零外部依赖、反推映射表含真实源码/裁定来源、docs/README.md 一跳入口；`--teeth` 16 组断入口 / 删映射行 / 去根标记 / 外部脚本回流必红） | S2 |
| verify_bug1239_locale_detection.cjs | shell/i18n（BUG-1239 8 国基础语种 + 英语基础 + 系统语言精确匹配：A1 12 语言包齐全（zh-CN/en-US + ja/ko/zh-TW/de/fr/es/ru/zh-HK/th/vi）；A2 LANGUAGE_LABELS 覆盖 12；A3 DEFAULT_LANGUAGE 仍 zh-CN（用户「默认仍中文」）；A4 翻译源 REFERENCE=en-US（用户「以英语为基础」=只做翻译源）；A5 无 `startsWith('zh')` 霸道硬编码；B 15 组系统语言映射（zh-TW/zh-HK/zh-MO 繁体分流、zh-SG→简体、de-AT→de-DE、es-MX→es-ES、it-IT→en-US 兜底）；`--teeth` 装回 zh 硬编码 / REFERENCE 改回 zh-CN 必红；常态+teeth 22/22） | S2 |
| verify_bug1236_cover_pick.cjs | shell/media（BUG-1236 换图器，含 2026-12-03 第四次 NG：A1 缓存失效、A2 coverSaving 可见反馈、A3 photo 不被 `!ready` 门槛吞点击、A4 渲染层 video 封面、A5 受体切换行已删（入口即受体，消除「切受体候选层不重算」死循环）、A6 层切换与生成按钮同一工具条（4 行→1 行）、A7 搜索框只在「其他图片」层、A8 本剧视频本体排除出「其他图片」层、A9 「本层只有当前图」切层引导；真栈 B1–B9e 两条入口（剧集封面 / 本集主图）各自写库+画面变化+重开持久+夹具清理，B3a–B3e 无受体行/单行/搜索框条件；`--teeth` C1–C8 八组旧实现必红；静态+teeth 17/17、真栈 27/27） | S2 |
| verify_bug1243_image_fallback.cjs | shell/media（BUG-1243 坏图保底回退：A1 CoverImage 失败落统一占位、A2 换源自动复位（不吞「404 回落原图」链路）、A3 onError 先外部再占位、A4 占位按 kind 给图标、A5 剧集列表/条目详情改用 CoverImage；真栈 B1–B3 注入 404 后必现 `cover-image-fallback` 且无可见破图；`--teeth` 删 broken 分支 / 换源不复位 / 退回裸 img 必红；静态+teeth 11/11、真栈 8/8） | S2 |
| ../../scripts/check-copy-redundancy.py | shell/i18n（BUG-1242 文案二次说明：R1 base/baseHint 值完全相同即红（刻意不判「包含关系」，避免把按钮+tooltip 误报）、R2 hint 复述 UI 结构黑名单（图来自/先选再选/点上方）、R3 渲染层 `REDUNDANT_REASON_KEYS` 与 `classifySpriteReason` 去重机制必须在位；`--self-test` 9/9 含三组反向必红） | S2 |
| ../../scripts/check-dev-bin-boundary.py | 治理/规则（BUG-1244 dev/bin 职责边界：D1 `docs/rules/`+`AGENTS.md` 不得出现「dev/bin 验收」「dev 或 bin」（引用块与原话豁免）；D2 `bug-lifecycle.md` 边界纪律第 0 条；D3 `bug-flow-standard.md §六` 介入点② 名为「bin 验收」且用户不做列含「不起 dev」；`--self-test` 7/7） | S2 |
| verify_bug1256_read_badge.cjs | shell/tg（BUG-1256 复报后改几何隔离：静态核 `tg-filter-read-badge` 在标题文本区内 `inline-flex` 小徽标、不接 opacity 让位、动作层与三颗按钮保留；`--teeth` 装回右端常驻徽标必红；常态 4/4） | S2 |
| verify_bug1256_live_overlap.cjs | shell/tg（BUG-1256 复报后改几何隔离：真栈 CDP 点开→已读徽标出现→active/常态/hover 各态断言徽标与动作层**矩形永不相交**，不依赖 WebView2 的 CSS `:hover` 时序；三颗按钮 28px 保留；常态 11/11） | S2 |

| verify_bug1284_hit_card_outline.cjs | shell/tg（BUG-1284 命中卡唯一外框：S1 列表 `space-y-1` 4px 间距；S2 单元外壳无 `ring`；S3 新命中底纹只在 `bg-accent/5` / `bg-amber-500/5` 一个槽位；S4 `data-new-hit` / `data-new-since-visit` 机器可读属性保留；S5 内层 `tgCardShell()` 仍提供唯一 `border`；S6 外壳不随命中新旧换色。牙齿 T1–T3 装回无间距/ring/去底纹各自必红 exit 1，常态 9/9） | S2 |
| verify_bug1285_sticky_filter_section.cjs | shell/tg（BUG-1285 收集规则节头/底栏固定：S1 左栏外层无 `overflow-y-auto`；S2 外层为 flex 列容器；S3 规则节 `border-b` 仍在；S4 `#tg-filter-list-body` 仍是唯一内层滚动体；S5 订阅节 `shrink-0` 恒在底部。牙齿 T1–T2 装回外层滚动/去内层滚动各自必红 exit 1，常态 7/7） | S2 |
| verify_bug1286_new_hits_sort.cjs | shell/tg（原 BUG-1286 快照口径：进入时按 newHits 置顶、已读后顺序稳定。2026-12-14 BUG-1359 / M32 恢复该语义并保留 BUG-1353 的新绿标浮顶：S1 顺序由 `deriveRuleOrder` 派生；S2 读集不进排序键；S3 新绿标前插；S4 点击仍写读集；S5 排序容器只写一次；T1/T2 改回 rank 重排/读集塞入排序各自必红，常态 7/7；完整行为判据见 `verify_bug1359_rule_order_stable.cjs`） | S2 |
| verify_bug1288_auto_numbering.cjs | shell/tg + standards（BUG-1288 自动计算第五模式：纯函数 `resolveAutoRule()` 覆盖 11-25 §4.3 七分支（B1 空季连续、B2 区间展开、B3 撞号追加、B3b 截图 EP10–EP110、B4 混合空槽、B5 全无号已有季、B6 全无号空季、B7 不连续歧义、forceAmbiguous）+ 静态 S1–S7（默认 auto、第五选项、规则名可见、歧义阻断、backend enum 映射、标准 D8 五模式）；牙齿 T1–T5 装回默认追加/删第五选项/隐藏推断/标准四选一/去掉区间短路各自必红 exit 1，常态 21/21） | S2 |
| verify_bug1302_media_preview_config.cjs | shell/settings + engine/media（BUG-1302 预览图质量配置 / 只读帧条 / 浏览图优先 / 后台任务：L1 cargo 真跑四项配置与时间轴纯函数；L2 静态核配置/任务端点、ffmpeg gate、编排顺序、只读 meta+jpg、唯一轮询 lane、灯箱 `z-[70]`；L3 五组反向证伪（去 gate / 倒序 / 区间调用生成端点 / 第二轮询 lane / 灯箱回退）必红；L4 真 daemon GET/PUT 往返与任务创建/列表/取消；L5 真浏览器 DOM 后台按钮、入队回执、computed z-index。实测 22/22；`--self-test` 六组（五组反向变异 + 未变异正例）全过，`--static-only` 可脱真栈） | S2 |
| verify_bug1303_preview_clarity_consistency.cjs | engine/media（BUG-1303 同视频同参数清晰度一致：L2 静态核 `ensure_sprite_manifest` 不再写 `media_item.poster`、浏览图唯一走 `ensure_browse_poster_first` 单帧直出、sprite/meta|jpg|frame 纯读；L3 四组装回雪碧图裁片落库/删单帧落库/倒序编排/只读端点触发生成必红；L4 真 daemon 临时污染当前版本雪碧图并删 poster marker 后命中 `/sprite`，断言 `media_item.poster` 字节不变，finally 还原 jpg/marker/poster；`--self-test` 五组不依赖实现状态） | S2 |
| verify_bug1306_remove_series_gap.cjs | shell/media + docs（BUG-1306 组缺口提示移除并撤档：L2 静态核详情实现、zh-CN/en-US 与全部 12 语言包零缺口文案、types 字段、规格移除记录、入口登记、MANIFEST 与旧判据文件全部撤尽；L3 六组装回 UI/文案/任一语言包/类型/旧规格/旧判据各自必红；L5 真浏览器 DOM 读详情零缺口标记与零缺口文案；`--self-test` 七组不依赖实现状态） | S2 |
| verify_bug1309_caption_only_copy.cjs | shell/tg + engine/media（BUG-1309 筛选口径文案回退：L1 纯函数核 zh-CN/en-US 文案、store.rs 匹配注释与筛选 SQL 均只说 caption；L2 静态；L3 四组装回旧文案/旧注释/`caption OR file_name` 必红；L5 真浏览器 DOM 读**筛选控件 title**（M20 删除可见副条）不含「文件名」且明示消息正文；`--self-test` 五组） | S2 |
| verify_bug1194_keyword_chips.cjs | shell/tg + docs（BUG-1194 / M3 关键词 chip 窄范围重启：L1 纯函数核 chip 初值/可删/可加/多片 AND/caption-only/可见计数与全选作用域；L2 静态禁旧常驻条与文件名匹配；L3 装回旧精确筛选条、file_name 匹配、全选越界必红；L5 真浏览器 DOM 读 chip 文本并实测删除与 `第五集,YYY` 追加后可见集收敛；`--self-test` ≥4 组。`supersedes` verify_bug1194_precise_filter_deferred.cjs 的 V7 历史静态门） | S2 |
| verify_bug1194_filter_input_placement.cjs | shell/tg（BUG-1194 / M20 用户 NG 位置与样式：L1 静态核 chip 控件在标题行、无静态「筛选命中」、单行横向滚动、无第二控件行；L3 四组装回第二行/静态标题/换行/丢 caption 提示必红；L5 真浏览器 DOM 视口相对几何——控件与返回按钮中心 Y 差 ≤18px、高 ≤44px、标签不换行、标题栏与列表间零交互行、输入框在标题行、逗号拆两片；M21 起接受共享 TokenSearchInput 形态；实测 19/19，`--self-test` 五组） | S2 |
| verify_bug1194_unified_search_input.cjs | shell/tg + shell/media（BUG-1194 / M21 统一搜索框：L1 静态核无「+ 添加文字」、输入常驻、草稿参与实时 AND、共享高度 token；L3 四组装回添加按钮/开关包裹/草稿脱钩/非共享高度必红；L5 真浏览器 DOM 点击容器即聚焦、输入不按回车即收敛可见数、回车固化标签、两域框同高/圆角/边框/底色、媒体库框在标题栏内单行不溢出、清除唯一入口；实测 17/17，`--self-test` 五组） | S2 |
| verify_bug1310_pre_download_precheck.cjs | shell/tg + engine/media + docs（BUG-1310 入库前媒体预检：L1 契约函数核 Tier0 宽高 DTO、有界 Range/五帧抽样、唯一 probe API、**命中行展开区主入口 + 缓存入库弹窗 meta 副入口**同源、unknown 互斥；BUG-1329/M3 后 entries/i18n 翻转为**无跳过入口、二态唯一**，L3 T7–T9 判 skip testid/`tg.probeSkip` 复活必红；L2 静态；L3 九组反向；L4 真 daemon probe 路由；L5 真 DOM 两个入口与结果；`--self-test` 六组） | S2 |
| verify_bug1311_release_child_spawn.cjs | engine/daemon + release（BUG-1311 release 子进程启动诊断：L1 纯函数核 `lastError` 必须含 exit status / `ORIG_TG_DB` / `ORIG_TG_SESSION` / `ORIG_TG_PORT` / stderr 且不得泄漏凭据；L2 静态核注入值与失败消息同源、stderr 单独捕获、成功清错、routes 原样下发；L3 五组源码变异必红；L4 隔离 daemon 注入坏 DB 触发失败并断言可行动 `lastError`；L5 真 release 19786/19787 正例；`--self-test` 十组） | S2 |
| verify_bug1319_range_and_index.cjs | engine/tg + engine/media（BUG-1319 区间读短与预检取帧：C1/C2 核 worker 总量必须 `take + skip_lead`、不得按裸 take 分配；C3 核 `mp4index` 模块与关键帧选择；C4 核预检走关键帧索引 + 稀疏文件；C5 核抽帧判据是「有像素」不是退出码；C6 失败结果不写缓存；C7 moov 定位带 `mvhd` 校验；`--teeth` 六组源码变异必红；`--live` 真 TG 断言尾部 256KB/头部 1MB 读满、预检给出真实格式与 5 张真 JPEG） | S2 |
| verify_bug1250_download_add_dialog_logic.cjs | shell/download（BUG-1250 下载保存目录路径生命周期 + 弹窗三处逻辑倒置：C1 默认根绑定来自生效根、不取名义值（锚在 `api/daemon.ts:378-407` 契约，剥注释后只看绑定与 setter 实参）、C2 取 `effective_download_root`、C3 默认根写入 `outputPath` 值域（不是只做 placeholder）、C4 提交 `output_path` 回落默认根、C5 代理只读项移出设置操作行且 testid 不丢、C6/C7 加速源列表受「生效开启」+「URL 非空」双门控、C8 门控原因独立出口且中英齐备、C9 契约本身不得被改写、C10 弹窗下拉注入「当前生效」+「系统默认」双锚点、C11 设置页默认根取 `manual_download_root` 且下拉同锚点、C12 下拉按钮不依赖历史非空（锚点对全新用户可达）；`--teeth` 八组源码变异必红（含 `hasUrl = true` 占位、删名义锚点、设置页取错字段、按钮退回 `recent.length`）；`--live` 真 DOM 断言保存目录 input 值 === 生效根、URL 空时零源、强制开启无 URL 仍不列源、有 URL 后放行 3 源、回退跟随全局重新收起、下拉双锚点带来源标注） | S2 |

## 随 BUG-866 A 案下线（2026-11-10，不得再作门禁）

用户裁定「直投是默认，ffmpeg 是兜底」后，预烤链路整体撤除：`GET /items/:id/stream?bake=1` 返回 **410**，
`GET|POST /api/media/playback-window` **不再注册（404）**，引擎侧单点熄火在 `BAKE_RETIRED`。
下列脚本断言的是**已撤掉的契约**，跑它必然是红 —— 不是回归，是缺了被测对象。**不要再列入 S2 清单**：

| 脚本 | 断言的是 | 现状 |
|---|---|---|
| verify_bug580_bake.cjs | `?bake=1` 触发落盘烤制 | 端点 410；预烤已下线 |
| verify_bug844_playback_window.cjs | 播放窗口声明的调度契约 | 端点 404；前端调用已删 |
| verify_bug820_transcode_visibility.cjs | 「bake=1 才触发烤制」的活动面板 | 触发源已删；面板语义待重定义 |
| accept_forward_seek_direct_bug786.cjs | 冷落点 `?t=` 起转（依赖 live 冷流被预烤改变） | 直投后冷流只在不可解格式出现 |
| accept_multi_switch_no_deadlock_bug795.cjs | 门控每 tick 补烤的退避档 | 门控不再补烤 |
| verify_playback_642.cjs | 附带的「BUG-643 预烤 `?bake=1` 200」 | 端点 410 |

替代覆盖：`verify_bug866_native_rate.cjs` 的 D1–D4（入口必须已撤）+ C1–C6（首播直投必须流畅）。
恢复预烤时按 BUG-866 记录的顺序还原（`BAKE_RETIRED=false` + 恢复两处注册 + 前端调用），上述脚本才重新有效。

## v3 代理 wire 历史脚本（2026-11-12 归档，不得再作门禁）

v5 顶层「全局 ⇄ 独立互斥排他」模型下，v3 的 `global_enabled` / `global_url` /
`mode/url` / `tgMode=inherit` 与 `tg/config.json proxy` 第四真源回落全部不再成立；
v5 虽复用 `strategy` 这个名字，但全局模式只收 `strategy/globalEnabled/proxyUrl`
三个字段，携带 per-channel 字段恒 400。
下列脚本断言的是**已撤掉的 wire**，跑它必然是红 —— 不是回归，是缺了被测对象；
它也从未进入 S2 清单，只作为 BUG-876/929 历史证据保留，**不要再列入清单**：

| 脚本 | 断言的是 | 现状 |
|---|---|---|
| verify_bug876_929_live_stack.cjs | `PUT /api/config/proxy` 的 `mode/url/tgMode`，`inherit` 回落 `tg/config.json proxy` | 端点只收 `{proxyUrl,downloadMode,downloadUrl,tgMode,tgUrl}`；`tg/config.json proxy` 退役 |

替代覆盖：`../../scripts/verify_bug935_proxy_split.py` A0–A14 真栈 live matrix（含四类非法写 400 零副作用）+ `--self-test` C1–C14；`../../scripts/verify_zero_876_tg_proxy.py` 27 项静态链；`shot_bug935_proxy.cjs` 六张 CDP 真截图。
`docs/standards/interfaces.md` §2.4 第 8 条的证据引用已同步从本历史脚本改指 `verify_bug935_proxy_split.py` A 组。
| verify_bug1312_subscription_search_one_row.cjs | shell/tg（BUG-1312 订阅搜索单行：静态核 flex items-center / shrink-0 / flex-1、无 `mb-1 block`；真栈视口相对中心 Y 差 ≤8px、容器高 ≤44px；反向突变两行布局必红；常态 5/5） | S2 |
| verify_bug1313_1314_single_card.cjs | shell/tg（BUG-1313/1314 深链单卡 + 固定动作：静态核 replacement 内联、`hideActionRow`、固定行入库/整组/定位出口；真栈桩深链载荷，断言一层带边框卡壳、标题一次、每类动作恰好一次、详情零动作、展开前后三按钮中心坐标差 ≤2px；反向突变四项必红；常态 10/10） | S2 |
| verify_bug1315_filter_default_unselected.cjs | shell/tg（BUG-1315 默认不选：静态核首屏 `setSelected(new Set())`；真栈桩两条缺字节命中，断言零勾选、全选框未选中非半选、入库按钮禁用、手选全选仍可选全部；反向突变装回默认全选必红；常态 5/5） | S2 |
| verify_bug1316_probe_timeout_and_frames.cjs | engine/daemon+media（BUG-1316 预检 502 与抽帧：静态核 120s `probe_http` 仅 probe 用、4s `http` 保留、超时/连接失败分型、头部+尾部 moov、首帧 ok；纯函数自测 5/5、反向变异 10/10；真栈 A/B 见 `verify_shots/bug1316/ab-evidence.json`：旧 4s→502、新 9s→200；常态静态 6/6） | S2 |
| verify_bug1317_delete_local_query.cjs | engine/media（BUG-1317 摘除备用源：静态核 `DetachSourceReq.delete_local` 为字符串、`parse_delete_local` 接 1/0/true/false、非法 422、BUG-1087 refs 422 保留；纯函数自测 5/5、反向变异 9/9；真栈 8/8 见 `verify_shots/bug1317/`：旧 400 → 新 422；Rust 端到端删字节单测） | S2 |
| verify_tg_single_open_badge_geometry.cjs | shell/tg+shell（TG 命中行展开后 open-in-app 动作唯一 + 状态栏铃铛角标不被底栏裁切：静态核 `hideOpenAction` 开关/门控/两处调用/透传、角标无越界负 top 且铃铛不裁切；真栈数每展开行 openInApp≤1、角标矩形完整落在 footer；反向突变五项必红；常态 10/10） | S2 |
| verify_bug1325_redownload.cjs | download（BUG-1325 重新下载：静态核 Action::Redownload、`actions_for(completed)=[Redownload]`、后端 redownload 端点删旧字节+清身份票+重建、core 公开清票函数、前端 API/store/completed 行按钮；反向突变七项必红；常态 15/15） | S2 |
| verify_bug1327_rename_prompt.cjs | download（BUG-1327 重名处理：静态核 probe-path 端点+路由、复用 add 落点解析与 next_free_path、返回 exists/resolved/suggested、前端 API+弹窗防抖预检+可见改名/覆盖提示；反向突变六项必红；常态 12/12；真栈隔离 daemon 验存在/不存在两分支） | S2 |
| verify_bug1326_task_file_binding.cjs | download（BUG-1326 任务→文件绑定，**下载任务域，与 BUG-299 媒体库无关**：S1 详情展示 `dest_path`、S2 详情有打开文件或目录、S3 行与详情共用 `useFileActions` 单一实现、S4 走 plugin-shell/plugin-opener、S5 WEB 不按环境隐藏打开动作、S6 无路径给可见原因；静态判据剥行注释避免措辞假红；反向 T1–T6 每项必红；常态 12/12） | S2 |
| verify_bug1250_ocr_runtime.cjs | engine/plugin（BUG-1250 OCR 运行时：静态核 installer tesseract id + NSIS + tessdata + sha 位、插件 provides/回环 service/裁格/camelCase 响应零 verdict、宿主按 provides 不按 id、随包注册 enabled=true；自测 6/6、反向 4/4、常态 7/7） | S2 |
| verify_bug1250_live_chain.cjs | engine/plugin（BUG-1250 L4 宿主链 mock OCR：隔离 daemon + 插件按 provides 拾取 → detect 非 503 → 候选 >0 → 人工裁定 → 筛选收敛；**mock 只验宿主链不验识别质量**，真实 tesseract 安装后同判据重跑） | S2 |
| verify_bug1250_ocr_reachable_sources.cjs | engine/installer（BUG-1250 可达源：tesseract 走 choco CDN 非 GitHub（实测 20s 163KB/26MB 不可达）、tessdata 走 npmmirror `@tessdata/*.tgz` 非 raw.github、nupkg zip 解 NSIS exe、tar+gzip 双层解压落 traineddata、注册脚本落点=daemon 真数据根 `%APPDATA%/com.origadmin.orighub`；自测 9/9、反向 7/7、常态 8/8、真下载 11/11） | S2 |
| verify_bug1318_sprite_on_track.cjs | shell/media（BUG-1318 方案 A：静态核帧按 sec/D 铺轨道、网格移除、绿带覆盖、悬停卡 portal 视口钳制、点帧写同源 segments、端点标记；自测 1/1、反向 6/6、常态 7/7） | S2 |
| verify_bug1318_live_geometry.cjs | shell/media（BUG-1318 真栈几何：series 1541 / item 4191 带 sprite，帧 left 与 sec/D 误差 ≤2px、1200×800 与 1024×768 两视口 portal 卡不出屏且贴指针 <160px、点帧写秒数端点可见；18/18；截图 `verify_shots/bug1318/`） | S2 |
| verify_bug1336_tg_restart.cjs | engine/daemon（BUG-1336 TG restart 500 exit 5：静态核 launch 诊断路径走 `to_wire()` 消除 `\/` 混用、启动窗口 ≥90s 覆盖 migrations 23s 实测、stderr 捕获设计仍在；纯函数路径归一；`--self-test` 三组反向变异（display()/30s/去 stderr 捕获）必红；常态 6/6 + teeth 4/4） | S2 |
| verify_bug1332_single_source.cjs | shell/tg（BUG-1332 批量入库单一真源：静态核 `orderBatchSeeds` 按 groupOrder→groupVideoOrder 双重展开、rowSeeds 按批量排序驱动、批量视图 EP 读 landingRows 派生 epOf 而非静态 v.ep、编号优先度链保留；纯函数排序驱动集号；反向变异 4/4 必红；常态 13/13） | S2 |
| verify_bug1332_live.cjs | shell/tg（BUG-1332 真栈 CDP：注入 2 组带 hintSource 视频，组下移后组视图 EP 预览重排 EP1-3↔EP4-6、组内下移后行序与 EP 跟随、提交载荷 landingRows 顺序与显示同源且集号唯一连续 1-6；8/8；截图 `verify_shots/bug1332/`） | S2 |
| verify_bug1332_branches.cjs | shell/tg（BUG-1337 CheckList 规则实例：BUG-1332 排序逐分支清单 C1-C11 对应 11 条断言，覆盖成功/歧义失败/断开集号/顺序连贯/区间分割/跨组传递/手改级联/manual 交换/单条零回归；静态锚 6 + 常态 17/17 + 反向 11/11 + 自检 5/5；支持 `--branch C<n>` 单分支复验） | S2 |
| verify_cdn_retry_semantics.cjs | engine/download（2026-12-10 CDN 解析/重试语义 NG 复报：任务记录保留 source_url/direct_url/accel/accel_sources 并补老库列；新建先按用户原始 URL 派生 CDN 再试 yt-dlp 直链；retry/redownload 从 source_url 重解析、失败回 direct_url；插件仍走通用 capabilities("resolver")，探测失败回 base；反向 5/5 必红；真栈验单层 CDN 前缀与重下语义） | S2 |
| verify_bug1341_precheck_frames_viewable.cjs | shell/tg（BUG-1341 NG 复报：判据扩展到主/副两个预检 surface，静态核 onClick / cursor / title / 帧级 reason 各 2 组，反向两组各 4 项必红；常态 18/18） | S2 |
| verify_watermark_ocr_upsample.cjs | media/plugin（水印识别可用=0 主链修复：抽帧雪碧图每格仅 384x216、水印字 ~15px，原尺寸 tesseract level5 零命中；裁格后放大超采样（默认4x，钳1..8）+ bbox 按倍率回缩到原格坐标；静态 S1–S3、反向 4 组必红、**L4 用真实 tesseract 验识别质量而非 mock**：原尺寸读不出 / 放大读出 `yeguodj` 特征串；常态 8/8） | S2 |
| verify_watermark_variant_merge.cjs | media（2026-12-11 A 裁定准入口径：coverage>=0.6 退役为 DB 证据，改为归并后命中>=2 帧 + 首末跨度>=30s；OCR 文字变体按归一化 LCS>=0.5 归并（`yeguodj.com`↔`yeguodpcom`、野栗短剧↔野栗天茸剧），不同水印不误并；M1–M5 静态 + 反向 5 组必红（回退 coverage / 去命中数 / 聚类回精确匹配 / 放宽 T_min / 写 verdict）；常态+teeth 12/12） | S2 |
| verify_plugin_entry_resolve.cjs | engine/daemon（2026-12-11「水印仍然 NG」真根因：manifest `entry="orig-watermark-detect.exe"` 无路径，Windows CreateProcess 不查 current_dir ⇒ `spawn failed: program not found`，用户双击 app 自动拉起永远失败；新增 `resolve_plugin_program()` 把相对 exe 解析成插件目录绝对路径（有路径/PATH 命令原样），拉起路径先解析再 spawn；静态 P1/P3/P4 + 单测三分支 + P5 发布同步必须把插件 exe 送到 `bin/` 与 daemon 实际拉起的 `<data>/plugins/watermark-detect/`（2026-12-11 实证两处都停在旧 exe，源码改了用户体感不变）；反向 3 组必红；常态+teeth 7/7） | S2 |
| verify_watermark_three_state_list.cjs | media/shell（2026-12-11「水印标识仍然NG」：识别→登记列表→配置黑/白/中间态名单；新→标识提示、旧→按态标注，重点是新。名单表加 state 列+旧库 migrate 补列；PATCH 原位改态；候选派生 listState(new/black/white/middle)，blacklisted 兼容；by-refs?withWatermark=true 一次给 TG 行徽标免 N+1（T6 已由 BL5 supersede 为 verdict 标记）；候选面板新徽标+待处理计数+三态编辑器仅为名单配置注释；只标识不拦截，BL2/WM6 不变。T1–T6 + 反向 4 组必红；常态+teeth 10/10） | S2 |
| verify_watermark_verdict_mark.cjs | media/shell（2026-12-11 用户终局裁定 #38–#40；2026-12-15 BUG-1373 改组合口径：`probe_mark_verdict(list_states, ocr_ok)` 有黑=污染2/全白=官方1/白+未知或仅未知或中间态或无文字=未定0/OCR 不可用=未标注0；探测先查名单态再判 verdict；前端 TG 行标记组合已入库 verdict 与探测派生 verdict，单条与组共用 status 槽渲染黑/白两态，未入库行仍只渲染黑（BL13）。V1–V7 + 反向 8 组必红；常态+teeth 15/15） | S2 |
| verify_watermark_manual_verdict_source.cjs | shell（BUG-1373 / BL15 组合判定：MV1 真跑 `deriveWatermarkVerdictFromStates()` 与 `manualWatermarkVerdict()` 纯函数验 黑+白→污染、全白→官方、白+未知/仅未知/中间态/无文字→未定、OCR 不可用→未标注；MV2 面板标记组合已入库 verdict 与探测派生 verdict；MV3 跳过规则命中污染判定（verdict=2 或名单黑态）；MV4 未入库行不展示 OCR 原文（BUG-1362）；反向 4 组必红，常态 13/13 + teeth 17/17） | S2 |
| verify_bug1373_watermark_combination_verdict.cjs | media/shell（BUG-1373 用户 2026-12-15 截图 NG「黑水印被检出但原标示位没有标示 / 黑=污染、白=官方、未知=未登记」：C1 后端 `probe_mark_verdict(list_states, ocr_ok)` 组合推导且探测先查名单态；C2 前端 `deriveWatermarkVerdictFromStates()` 真跑同口径；C3 行标记组合探测派生 verdict、未入库行只渲染黑；C4 登记黑/白即时重算探测 verdict + 组级按组合语义聚合；C5 入库透传只写确定态 1/2、后端按源写入；C6 文案 污染水印/官方水印/未知；C1–C6 常态 6/6 + 8 组反向全红 = 14/14） | S2 |
| verify_tg_row_jsx_text_leak.cjs | shell（2026-12-11 用户截图事故：`TgFilterPanel.tsx` status 插槽里 `submitted.has(k) ? (...)` 写在 `<>...</>` 子节点位置却没包 `{}`，JSX 把条件表达式当**字面文本**渲染 ⇒ 界面直接显示 `submitted.has(k) ? (` / `): !pickable ? (` / `): null`；加 `{...}` 包裹修复。T1–T5 + 反向证伪：修复前 1/5（T1/T2/T3/T5 红），修复后 5/5；teeth 6/6） | S2 |
| verify_watermark_probe_recognized_texts.cjs | media/shell（2026-12-11 用户 NG「识别了状态呢?」：探测结果只渲染 format+五帧+文案，后端已算出的 OCR 水印文字 texts 被前端全丢弃，看不见识别结果、不知道名单态、无登记入口。用户纠正「黑!=不可入库，这是选择不是门禁，标记是可视化的/识别的，不在于形式」。修复：probe watermark 加 listStates[{text,state,matchedText}]（取自 watermark_blacklist，黑>中>白），前端探测结果区渲染识别文字+名单态徽标+「加入名单」按钮（复用 addBlacklist，不写 verdict/不勾选入库）。R1–R6 + 反向 4 组；旧实现 2/12 红，修复+teeth 16/16） | S2 |
| verify_watermark_brightpass_preprocess.cjs | plugin/shell（2026-12-11 用户截图「明显的水印: 本帧未识别出水印文字」：半透明浅灰水印叠复杂暗背景，原图/4× 放大只回碎片。真实 tesseract 对照证明须在**原生格尺寸**做亮色通行（BT.601 灰度 − 局部高斯模糊，半径≈格宽/107，gain5/base100）+ psm6；4× 后再做通行+psm11 只回 `2048a!`。修复 `bright_pass_tile` / 双路径 TSV 自带倍率（放大=upsample、亮色=1）/ `is_text_char` 碎片过滤；中英文案改为「OCR 未读出文字（不代表无水印）」。P1/P1b/P2a–d/P3a–c/P4/P5a–b/P6 + 9 组反向证伪；常态 13/13、`--teeth` 22/22） | S2 |
| verify_watermark_ppocr_engine.cjs | plugin/media（2026-12-11 BL8 终局：用户裁定「Paddle 好就移除系统的」，三引擎同帧实测 PP-OCRv5 胜出——`野果短剧` 0.98、`黄豆魔改短剧` + `hddj30.com`；tesseract 碎片、Windows.Media.Ocr 缺字。移除 winocr.rs/Cargo Media_Ocr，主路径改进程内 det→行框→rec→CTC + 模型随仓库。另查明分辨率门槛：同一帧 768 格读出原文、384 格读成 `简豆隔改短期`，故小格按整数倍放大到短边 ≥640 且 bbox 还原倍率，并把雪碧图默认 tile_long 384→768。真 ffmpeg 768 雪碧图端到端 4/4 帧给出 `黄豆魔改短剧`。P1–P9 + 反向 9 组；常态+teeth 18/18；supersede `verify_watermark_system_ocr.cjs`） | S2 |
| verify_probe_detector_wiring.cjs | tg/daemon/media（2026-12-11 用户第三次复报同一句「OCR 未读出文字」并附清晰截图：直连部署插件读全 `黄豆魔改短剧`/`hddj42.com`/`黄豆短剧`/`hddi48.com`，引擎没问题；真 `/api/tg/monitor/probe` 却回 `watermark-ocr-engine-unavailable`。根因是 provider 只注入 orig-daemon，orig-tg 的 AppState 为 None。把 HTTP provider 提到 orig-media，两宿主共用；注册表真源与按 provides 选择不变。D1–D7 + 8 组反向；常态+teeth 15/15） | S2 |
| verify_watermark_group_probe.cjs | tg/shell（2026-12-11 BL10 用户功能层 NG「一组有多个视频 / 组件占位太大 / 名单没配置 / 下次失败规则从哪来」；2026-12-15 BUG-1373 改组合口径：A3 组级 verdict 按组合语义合并（有污染判污染/全官方才官方）+ 文字去重；B1–B3 主/副入口默认折叠一行、展开后才渲染五帧；C1–C3 设置页名单三态配置+探测登记态可选；D1–D8 独立默认关闭的按集跳过规则（D3 命中污染判定 verdict=2 或名单黑态），自动去选+全选排除+可见计数+手动覆盖，提交仍=勾选∩可见）。常态 17/17 + 反向 16 组 = 33/33；`--live` 真浏览器验折叠/展开/规则持久化/设置页入口 22/22） | S2 |
| verify_watermark_color_ingest_confirm.cjs | shell/tg+media（BUG-1362 推翻 BL11 后两项：W1 `watermarkColorOf` 三态映射仍在（媒体库复用）；W2 主入口折叠行只展示黑水印（`markVerdict === WATERMARK_VERDICT_DIRTY`）；W3 不展示 OCR 原文（无 `watermarkTextOf`/`data-watermark-text`）；W4 主入口无入库闸门；W5 副入口同口径；W6 媒体库三处仍渲染三态标识；W1–W6 + 8 组牙齿 = 14/14；`--live` 只读验命中行无原文、mark 只 verdict=2） | S2 |
| verify_tg_clean_source.cjs | shell/engine（BUG-1350 干净源择优 S1–S4：V1 剧集聚合条与 chip 共用 `parseEpisodeRange` 且中文集号归一；V2 同集来源单一渲染（BUG-1361 按 A2 删除对比区与 compareHits 第二数据源，列表计数唯一）；V3 verdict 三档映射（干净>未标>脏）、同档 height 降序、脏版永不淘汰；V4 五道闸（locked 短路、严格更优才切、事务留痕可撤销、写路径重算、摘空解锁）；V5 单行紧凑且旧常驻条未复活；V6 chip/互斥/默认不选/修正归属原位零改动；V7 `--live` 真 API 造两源→挂源切干净版→PATCH height 切主→人工切主锁定短路→verdict/height 回读。静态 6/6 + 反向 22/22 + 真栈 16/16（L7f 夹具零残留），证据 `verify_shots/bug1350/clean_source_live.json` 含 `fixtureCleanup`；BUG-1355 后 V7 成功/异常都自动清理夹具，不得再污染真实库；BUG-1354 后 V1/L5 改按季槽位 `S<n>E<m>`；BUG-1361 后 V2 改为单一渲染判据，对比区复活必红） | S2 |
| verify_tg_season_batch_compare.cjs | shell/tg（BUG-1354 / M31：S1–S5 真跑 `parseSeasonOf()` 纯函数（S2E3/第2季第3集/Season2EP3/无季归1、槽位键不撞号）；D2a 聚合键带季、D2b 批量探测入口有勾选→勾选∩可见/零勾选→筛选全集、D2c 同集来源只在列表一处渲染（BUG-1361 删对比区后改口径）；反向 4 组必红 = 12/12；`--live` 真栈只读验入口/点槽位后无对比区/计数与实际一致） | S2 |
| verify_green_badge_dynamic_top.cjs | shell/tg（收集规则顺序最终口径，BUG-1359 / M32 修正 BUG-1353：G1 进入置顶 + 新绿标前插（`deriveRuleOrder` 纯函数，`base.unshift`）；G2 点击后顺序不变（`readFilterIds` 不进排序键、`ruleSeqRef` 只在 shownRules 写一次）；G3 绿点读 `newHits` 且已读即隐藏；G1–G3 + 5 组牙齿 = 8/8；`--live` 只读比对真 API 绿标集合与 DOM 前 N 行，不改后端游标 = 5/5） | S2 |
| verify_bug1359_rule_order_stable.cjs | shell/tg（BUG-1359「收集规则点击后顺序变更」：S1–S5 结构断言；B1–B7 用 `typescript.transpileModule` 真跑 `src/domains/tg/ruleOrder.ts::deriveRuleOrder`——进入置顶、点击不变、新绿标前插、新规则追加、规则消失只移除自身、回拉归零不变、幂等；4 组牙齿（按 newHits 重排/去前插/不清消失 id/进入不置顶）必红且 exit 1；常态 12/12、teeth 16/16） | S2 |
| verify_bug1360_toolbar_density.cjs | shell/tg（BUG-1360「布局内容不合理」+ M39 复报拍板 B：T1 标题栏只剩导航+检索+两个筛选开关（直接子元素 ≤ 5）；T2 水印状态与跳过数合成 1 个节点、无独立 `tg-filter-watermark-skip`；T3 批量探测不在标题栏；T4 列表计数不在标题栏；G1 三行视觉行高仍紧凑 token；G2–G4 标题栏三控件/剧集条两按钮/列表工具两按钮均带 `tg-compact-hit`；G5 样式表用 `::after` inset -10px -3px 把命中区扩到 ≥36px；`--self-test` 5/5；9 组牙齿必红（含 G1–G5 五组）；`--teeth` 18/18；`--live` 14/14，G/L6 量三行高度仍紧凑、G/L7 对每颗控件做 ±18px 真实命中测试） | S2 |
| verify_bug1361_source_single_display.cjs | shell/tg（BUG-1361「双来源/双标准/双显示」：S1 对比区删除；S2 第二数据源 `compareHits` 删除；S3 无手写 `KB`/`s` 格式化；S4 卡片区走 `fmtSize`/`fmtDuration` 唯一真源；S5 列表计数唯一；5 组牙齿必红 = 10/10；`--live` 6 PASS/0 FAIL/1 SKIP（无集槽位按 L5c SKIP + 未选集无对比区负向断言）） | S2 |
| verify_bug1362_unregistered_watermark_hidden.cjs | shell/tg（BUG-1362「没入库的水印不应该展示」：W1 未入库行不展示 OCR 原文；W2 行上只渲染黑水印（verdict=2）；W3 入库无确认闸门；W4 submitIngest 不读水印；W5 媒体库三态标识仍在；4 组牙齿必红 = 9/9；`--live` 7/7 验命中行无 `tg-filter-watermark-text`、mark 只 verdict=2） | S2 |
| verify_bug1363_action_order.cjs | shell/download（BUG-1363「同样的按钮有2种布局/顺序都不一样」：S1–S4 顺序唯一真源 `actionOrder.ts::orderActions`、两行各调用恰好一次、`TaskRow` 不含排序；B1–B9 用 `typescript.transpileModule` 真跑纯函数——引擎行 `[cancel,retry,remove]` 与入库行 `[retry,cancel,remove]` 逐字同序、既有 downloading/paused/completed 顺序不变、未知动词落推进段、同段稳定、不改入参；5 组牙齿必红且 exit 1；常态 13/13、teeth 18/18；`--live` 15 PASS/0 FAIL/1 SKIP（无同组含重试+取消按 L5c SKIP，真栈段位单调 + 删除恒最右）） | S2 |
| verify_bug1356_main_only_playlist.cjs | shell/media（BUG-1356 附带内容无选择权却进播放列表：`domains/media/playlist.ts::playableEpisodes()` 唯一真源只留正片且有字节，老库 contentType 缺省按 main；`MediaLibraryPanel.tsx` 点集播放与多选播放两个入口共用；真跑纯函数 P1–P4 + 接线 S1，反向 3 组（去正片过滤/缺省不再当正片/只在一个入口生效）必红且 exit 1；常态 5/5、teeth 8/8） | S2 |
| verify_bug1357_deck_broken_fallback.cjs | shell/media（BUG-1357 本集图组大量坏图无法删除：`Deck.tsx::DeckImage` 加 `onError` 失败态、中性占位 `episode-deck-broken` 与 `episode-deck-remove` 摘除按钮，不进灯箱；`SeriesDetail.tsx::focusFrames` 每张挂图接 `detachImage`；flat/single/stack 三态共用；双语 i18n；静态 S1–S4 + 反向 4 组必红且 exit 1；常态 4/4、teeth 8/8） | S2 |
| verify_bug1358_single_source_move_scope.cjs | shell/media（BUG-1358「单个视频移动集,会变成集全部视频迁移」：写路径本就只处理一个 itemId，缺口在确认面——弹窗新增逐条来源清单 `series-move-source-list/item`、作用域徽标 `series-move-scope`（单源 / N 集主源且不含备用源）、主源移动时按事实显示备用继任 `series-move-succession-hint` 与挂图随迁 `series-move-image-hint`；后端 move_item_to_slot 语义不动，BUG-956 挂图随迁保留；静态 S1–S6 + 反向 5 组必红且 exit 1；常态 6/6、teeth 11/11） | S2 |
| verify_bug1311_store_open_busy.cjs | engine/media（BUG-1311 复报根因：真栈 `daemon.console.log` 记 schema migration +17s~+23s，而 `Store::open` 的 `busy_timeout=5000` 只有 5s；dev/release 刻意共用数据根，并发开同一 `media_library.db` 时后到者 5s 等不到写锁 → orig-tg exit 5 = EXIT_STORE_FAILED，stderr 为空是结果不是「无错」。修为 60000ms 有界等待，保留 WAL、warn 不阻断、硬退出不回落空库、诊断带注入路径+stderr；静态 B1–B5 + 反向 4 组必红且 exit 1；旧实现 4/5 红，修复后 9/9） | S2 |
| verify_bug1364_subscription_groups.cjs | shell/tg（BUG-1364 / M35–M37「4组改为3组+收藏 / 收藏布局 / 重扫与刷新重复」：S1 未分组专用通路全删（常量/group:__ungrouped__/i18n）；S2 唯一派生真源 `subscriptionGroups.ts::deriveSubscriptionSections`，面板无本地 folderGroups/ungroupedCount；S3 独立 `tg-saved-shortcut` + 两语种 `tg.savedMessages`，在 folder 列表之外；S4 count 可选且 undefined 不渲染数字节点、无 `—` 兜底；S5 savedChatId 只取 `/api/tg/session.user_id`、无硬编码 id；S6 收藏点击进 `channel:<savedChatId>`；S7 收藏不带 data-group-key、不由 groupSections.map 渲染；S8 M37 节头无独立「重新扫描订阅」按钮（`tg.refresh` 两语种无键、面板无 consumer）；S9 M37 页面级刷新覆盖订阅重扫（MainLayout `bumpTgDialogsRefreshRev()` → store rev → TgPanel effect → `fetchDialogs(true)`）；M38/S10 收藏入口为共享 `Button` + `subtle`（有底有框）+ `Bookmark` 图标前缀，保留可见文字与点击路径；M40/S11 按节头小按钮标准修正高度为 `xs`/`h-7`（28px），所在节头固定 `h-8`（32px）且去 `py-1.5`；D1–D5 真跑纯函数（三组+收藏、无 saved 不渲染、folder 计数、稳定序、不含未分组）；`--self-test` 7/7 判据自身验牙（去图标/去边框/放大 sm/退回裸按钮/节头恢复 py-1.5 各自必红）；13 组牙齿必红（含 M37 重扫装回 / 全局刷新摘掉订阅重扫 / 收藏退回 folder 同级行 / M38 视觉降级 / M40 高度回退）；`--teeth` 31/31；`--live` 21 PASS/0 FAIL（三条分组行、收藏在节头右侧且在 `#tg-channel-list` 外、无计数、无 `data-group-key`、点击进频道内容流、M38/M40/L5 真栈量到收藏 h-7 28px + 节头 h-8 32px + 边框 + 图标、L4 拦截真栈确认顶部刷新触发 `dialogs?refresh=1`）） | S2 |
| verify_bug1367_batch_action_bar.cjs | shell/download（BUG-1367「弹出位置不对/功能不对，是右栏正下方不是APP正下方，是操作按钮不是选择」：推翻 BUG-393 的视口锚点与全选口径。S1 SelectionBar fixed→absolute bottom-4 left-1/2；S2 调用方 relative 锚点（下载=PageTemplate 根、剧集墙=MediaLibraryPanel 主区）；S3 下载浮条只有 dl-batch-retry/dl-batch-cancel、无选择/计数/统计；S4 六类选择/统计 testid 全删；S5 动作实现未退化（写端点+refresh+清空selected）；S6 style.md §2 与旧 BUG-393 判据口径同步；5 组牙齿（回退 fixed/去锚点/加回全选/复活计数/篡改重试）必红；旧实现 2/5 exit 1 → 常态 7/7、teeth 12/12；`--live` 真栈几何相对 <main> 中心±6px、底距≤24px 不压状态栏、不跨侧栏、后代只有两个动作按钮） | S2 |
| verify_bug1368_tag_overflow.cjs | shell/media（BUG-1368「标签数量挤占下方内容」：S1 折起 maxHeight=TAG_ROW_CLAMP_PX(40px≈2行)+overflow-hidden/展开取消；S2 `series-tags-expand` +N/收起、按钮在容器外；S3 唯一原语 TagToken 加 data-tag-token 供测量、无第二套胶囊；S4 offsetTop 真实分行派生 hiddenTags + 切 detail.id 归零；S5 像素限高与 DESC_CLAMP_PX 同源；S6 V11 落地 + ui-entries；B1–B5 用 `typescript.transpileModule` 真跑 `tagOverflow.ts` 纯函数（2 行可见数/+N/边界/负数归零）；5 组牙齿必红；旧实现 6/5 exit 1 → 静态 11/11、teeth 16/16；`--live` 15 PASS/0 FAIL（折起≤44px；Tab 锚点取外层容器含 +N 行、间距 12px≤24px 且在视口内；等 hidden>0+按钮出现后读，避免初始 hidden=0 中间态误判；+8 展开后 99px 全显、按钮变收起）） | S2 |
| verify_bug1374_manual_series_filing.cjs | shell/engine（BUG-1374「存在且绝对存在的媒体库剧集无法入库」：用户裁定推翻 BUG-1330 的「手动剧集不可选」。F1–F5 静态核 TgPanel 不再按 `filingKey` 禁用/标注「不可归入」/过滤预选/submit 守卫，行信息统一显示集数+时间；B1–B4 核入队不再对手动剧 422、按 `series-id:<id>` 钉住目标、worker 按 id 命中且缺失阻断、有键剧仍走 source_key；反向 4 组必红；常态 9/9 + teeth 4/4 = 13/13。配套 Rust 单测 `bug1374_manual_series_is_valid_filing_target` 1/1） | S2 |
| verify_bug1375_missing_bytes_idempotent.cjs | engine（BUG-1375「来源已摘除，但本地字节删除失败：os error 2」：`delete_media_item_core` 把 `ErrorKind::NotFound` 当幂等成功，不记 `bytesError`、不 warn；真实 IO 错误仍上报。Rust 单测 `bug1375_missing_bytes_are_idempotent_success` / `bug1375_real_io_error_still_reports_bytes_error` 2/2；前端 `SeriesDetail.confirmDetach` 既有 bytesError 提示链不变） | S2 |
| verify_bug1376_tg_ingest_watermark_ui.cjs | shell/tg（BUG-1376「一个视频两个入库按钮 + 普通频道详情没有水印检测」；2026-12-17 二次复报扩到「频道→内容→视频/链接」与负 chatId：S1–S6 核 `ingestActionSelection` 共享选择器 + 两处动作互斥 + 详情探测承载槽 + 普通频道探测入口 + BL15 文案，S7–S9 核探测下沉到唯一 `TgCardDetail`、入口不再按分支传节点、相册视频成员有承载面，S10 核视频详情只用 `channelId !== 0` 守卫、负 chatId 不被 `> 0` 排除；P1–P3 真跑纯函数（单条 / 相册 / 无目标），T1–T3 装回并存选择器、无入口实现与 `channelId > 0` 旧守卫必红；`--live` 用负 chatId 夹具验 R1–R3 单条只一颗入库按钮、展开出现 `tg-channel-watermark-probe`、点探测后 verdict=2 且逐条名单态可见，R4–R5 收藏深链内容详情出现同一探测入口且 POST `/api/tg/monitor/probe` 后显示污染判定；常态 13/13、teeth 16/16、live 18/18） | S2 |
| verify_bug1377_manual_watermark_correction.cjs | shell/media + engine/media（BUG-1377「`xunse.org` 漏检，人工补录/纠正候选文字与可信度」：S1–S9 核三列 DDL/旧库迁移/PATCH 可选证据/补录只写候选/无 verdict 不写 item/daemon 路由/前端 API/UI 锚点/规格 §10；P0–P4 真跑 `watermarkCorrection.ts::normalizeWatermarkCorrection`（合法裁剪、空文字、越界/NaN、字符串数字）；T1/T2 装回旧契约静态判据必红；`--live` R0–R2 真浏览器补录 `xunse.org` + 95%、纠正 `xuns e.org` + 90%，保留原识别且 item verdict 恒 0） | S2 |
| verify_bug1378_filter_ingest_target.cjs | shell/tg（BUG-1378「筛选→入库被上次记忆劫持到别的剧集」：S1–S5 核 `ingestTarget.ts::pickIngestTarget` 真源、TgPanel 调用、旧 `mem ?? same` 退役、`seriesId` 提交与 ING-7 规格；D1–D4 真跑纯函数（同名优先 / 无同名回落记忆 / 无记忆不选 / trim 且不改入参）；3 组牙齿把记忆优先或旧优先级装回必红且 exit 1；常态 9/9、teeth 12/12） | S2 |
| verify_bug1382_album_ep_hint.cjs | shell/tg（BUG-1382「命名有 EP 却没识别、多集入库从 1 起」：B1–B6 真跑 `ingestEpisodeHint.ts::episodeHintSourceOfUnit` 全分支（封面继承 / 自身 caption 优先 / 自身文件名优先 / 多供体同号 / 多供体异号歧义 / 无 EP 回落）；B7–B8 真跑 `buildLandingRows` 空季按标题落 9/10/11 与撞号追加 12/13/14；B9 真跑 `withUnitEpisodeHints` 把原文写进 feed 行；P1–P3 核批量与重归共用单元级提示派生且 BUG-1219 的 `caption || fileName` 解析链与 `hintSource` 真源保留；U1–U5 核频道单条 / 频道整组 / 链接卡重归 / 深链单条与整组全部注入单元提示；D1 核 §7 D7.1 规格先行；常态 18/18、`--teeth` 13/13、`--self-test` 6/6，装回旧实现必 FAIL + exit 1） | S2 |
| ../../scripts/verify_bug1384_label_delta.py | 缺陷管理（BUG-1384「git-bug 标签工具幂等迁移丢 stage」：真跑 `bug_reopen_ng.py::label_delta` 与 `bug_stage_advance.py::label_delta` 共 11 例，覆盖完成+异步退回、已在分析幂等、目标 stage 已存在转异步、多 stage 替换、自定义标签保留；硬判据 `added ∩ removed = ∅`。`--teeth` 把两份旧函数装进临时副本，旧 reopen/advance 必红且 exit 1；`--self-test` 3/3 含同标签反例必红。常态 11/11、teeth 3/3） | S2 |
| verify_bug1387_tg_panel_capacity.cjs | shell/tg（BUG-1387 返工 M42「1000+ 是点开面板的容量，不是按钮层级」：纯函数真跑 `panelCapacity.ts` 的 windowRows/nextPageCount/formatTgHistoryCount 共 10 例，覆盖 1000/10000 行截断、0/-1/NaN、徽标 999+；`--teeth` 5/5 把截断/封顶/作用域命中区改坏必红；`--live` 钉死两枚按钮仍在 `context-bar-header`（不下沉）、监控列表有滚动容器、三行 40px 与节头留白；dev TG 无数据时容量项 SKIP 不假绿） | S2 |
| ../../scripts/verify_bug1387_tg_panel_capacity.py | 缺陷管理（BUG-1387 M42 静态 18/18：L1 按钮位置不动、L2 监控/历史 windowRows 截断 + 显示更多 + 徽标封顶、L3 节头留白与三行同高；旧实现 6/18 红、`--self-test 4/4`、`--teeth 4/4`） | S2 |
| verify_bug1388_status_slot.cjs | shell/tg（BUG-1388 二次 NG 根治：在 dev Vite 页动态 import 真实 `TgCard.tsx`/`TgMediaCard.tsx`，React 渲染真实 `TgMetaLine` + `cardMetaFields`，900/375/320/190 宽度逐字段验 `getClientRects().length===1`、`white-space:nowrap`、事实字段 `flex-shrink:0`、channel 唯一固定上限截断、块高恒定、status 末位贴块尾；DOM class 与源码常量逐字一致，禁止手工补类替身。`--self-test 7/7`、`--teeth 4/4`、`--live 77/77`，不依赖 TG 数据） | S2 |
| ../../scripts/verify_bug1388_status_slot.py | 缺陷管理（BUG-1388 静态 23/23：meta 块 `w-fit flex-nowrap` 且不被 `max-w-full` 钳制、事实字段统一 `shrink-0 whitespace-nowrap`、channel 固定 px 上限且唯一收缩、折叠行/详情都走 `TgMetaLine(cardMetaFields(...))`、status 仍末位且文案 `tg.downloaded`；旧实现 6/23 红、`--self-test 8/8`、`--teeth 7/7`，含「nowrap 下事实字段可断行」真实失败模式牙） | S2 |
| verify_taskbar_slots.cjs | shell（任务栏固定槽位 A 方案静态判据：四类基础能力（插件/显示/状态/功能划分）齐全 + 底栏 7 槽/播放栏 3 槽在 taskbar-slots.json 登记且 testId/verifier 锚点一致 + 每槽 data-slot/data-slot-order token + 固定序 + 无旁路摘要 + 未恢复 M15 进度横条。当前未改实现 2/8 红；常态 9/9、teeth 4/4（挪位/删项/旁路摘要/砍插件能力必红）） | S2 |
| verify_taskbar_slots_live.cjs | shell（任务栏固定槽位真 DOM 验证：CDP 读真 footer[data-testid=statusbar] 下 data-slot 元素，L1 七槽全渲染 / L2 固定序 1..7 / L3 文本槽非空且图标槽可见 / L4 无裸 testId 旁路摘要；播放栏未挂载记 SKIP 不假绿；--teeth 真 DOM 注入顺序漂移/删槽/旁路摘要必红。dev 真栈 5/5 + 牙 3/3） | S2 |
| verify_bug1392_tag_filter_back.cjs | shell/media（BUG-1392「点#标签→下钻详情→返回后标签丢失、内容锁死」：真源 activeTagId 与投影 useFilesSearch.chips 双写冲突。L2 静态 4 项钉死 chips 单一写入出口归 MediaLibraryPanel 推送 effect、依赖含 view、detail 视图推空、FilesGlobalSearch 卸载只 clear 不写 chips；`--teeth` 4/4 去 view 依赖 / 注入卸载双写必红；`--live` 真 DOM 五步「全量→点标签→下钻→返回→点清除 X」，断言返回后 chips 恢复同名标签、清除 X 存在、卡片数等于过滤子集、点 X 恢复全量，旧实现 4/5 红、修复后 9/9） | S2 |
| verify_bug1393_ingest_promote.cjs | engine/media（BUG-1393「媒体库3改PT，入库按规则不入3入PT，PT带着3的错误信息」：BUG-1172 升主只在手动重归 move_item_in_tx，入库落位路径缺 content_type 维度。把 `is_extra=(content_type!='main')` 纳入选主唯一真源 `auto_pick_primary_on::clean_source_key` 首键与 `clean_source_strictly_better`，正片严格压过附带内容，其次 verdict 档位/height 降序；`append_episodes_ranged` 撞号并入后立即 `auto_pick_primary`，显式编号路径本就调用自动生效。A 静态 8 + T 反向 3（装回旧键/去撞号选主/去 SQL content_type 派生必红）+ B 真 SQLite 单测 4（bug1393 两条证红→复绿 + bug1172/BUG-1350 回归 + 全量 585 passed/0 failed） | S2 |
| verify_episode_slot_logic_chain.cjs | shell+engine/media（BUG-1394「删集/播放E3X2/删剧误删全局整条逻辑链错乱」：三层身份真源缺失，R-A 全链根治。L1 真跑 `episodeSlot.ts::aggregateEpisodeSlots` 剧 1541 夹具 7 条（同号多 part 聚合成一槽、主条目正片 main 优先、输入顺序无关、全附带边界）；L2 静态 4 项（A1 episodesToItems 透传 contentType / A2 消费聚合真源 / A3 删除作用域+确认回显 / W1 播放唯一接线）；L3 后端按槽位删 2 项 + B3 真 SQLite 单测 `remove_episode_deletes_whole_slot_no_residue_bug1394`（删 part=1 后同号 part=2 不残留、原 E4 重排为 E3、两 item 写墓碑）；T 反向 5 组；实测 19 pass/0 fail。D 真 DOM `--live` 未接线前 SKIP 不假绿） | S2 |
| verify_episode_source_preview_direct.cjs | shell/media（BUG-1395「主版本预览弹『选择缓存来源』确认框，应各自源预览直接播放」：推翻 BUG-1069 把多来源选择并入预览的定稿。S1 主版本预览直调 browseSourceItem(cur.itemId) 无弹窗 / S2 备用源预览直播 / S3 browsePickOpen 状态机与渲染彻底移除 / S4 ui-entries 与基线同步移除 picker+option / S5 单来源无 altSources 分流 / S6 BUG-1069 判据 S3 口径同步 / W1 父层 previewSourceItem 按 itemId 直开查看器；T 双向变异直播态⇔弹窗态判别相反；证红 4 pass/5 fail、修复后 9 pass/0 fail） | S2 |
| verify_bug1391_chip_total.cjs | shell/tg（BUG-1391 二次 NG「空收集」：`resolveFilterCounts` 的 scope 漏施加 effectiveChips，data-total=全量 76 与 data-visible=chip 后 5 口径分裂。S1 CountInput 含 keywordChips / S2 scope 阶段 AND 匹配 caption / S3 调用处传 effectiveChips / S4 data-total 仍读统一真源；T1/T2 反向必红；纯函数真跑 scope 2→1→0。6/6+2/2） | S2 |
| verify_bug1394_sidebar_main_only.cjs | shell/media（BUG-1394 复报「错误视频仍在播放列表」：MediaViewer 右栏 EpisodeList 直吃 detail.episodes 全量含 pt，而 SeriesDetail.mainEps 已过滤。S1 导入 aggregateEpisodeSlots / S2 mainEpisodes 按 primary main 过滤 / S3 EpisodeList 用 mainEpisodes / S4 选集动作仍按 items；T1/T2 反向必红。6/6+2/2） | S2 |
| verify_bug1396_aspect_switch.cjs | shell/media（BUG-1396「竖屏→横屏缩小化」：videoBox effect 仅依赖 videoAspect，A/B 预载槽 metadata 已加载导致切 active 后 aspect 陈旧、盒子沿用竖屏窄盒。S1 依赖含 activeSrc / S2 compute 内同步 aspect / S3 直读活动 video 尺寸 / S4 min 缩放不回退；T1/T2/T3 反向必红。7/7+3/3） | S2 |
| verify_bug1396_next_episode.cjs | shell/media（BUG-1396 复报第 4 条「缩小化后下一部无法切换」：静态取证推翻 posInGroup=-1 初判——mode 由 cur 派生故 cur 必在 group、canNext=false 仅当组末项，控制条按钮在 videoBox 外不受缩放影响。静态 5 项（nextItem 源 group / canNext=Boolean(nextItem) / onNext 接 nextItem / 换源 effect 依赖 src / disabled 仅由 canNext+onNext）+ T1/T2 反向必红；`--live` 真栈 CDP（剧 1541 S1E1→S1E2，媒体端点走 daemon 19786）R1 播放中途 player-next 可点 R2 src 4191→4707 切换 R3 item id 前进，实测 8/8） | S2 |
