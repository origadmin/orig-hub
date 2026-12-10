# 设计文档地图（design/ 入口）

> **本文件是 `docs/design/` 的唯一导航入口**。配合 `docs/README.md`（全仓索引）与
> `docs/standards/`（强制标准）使用。
>
> **分类规则（可复现）**：设计文档按"是否现行可照做"分为四类，目录名即类型：
> - `architecture/` —— 跨模块架构 / 数据模型 / 接口契约 / 引擎机制（偏技术结构，长期有效）。
> - `decisions/` —— 评估 / 裁定 / PRD 增量 / 路线图 / 提案 / 交接（某一时刻的结论，可能已被取代）。
> - `prd/` —— 产品需求（用户视角的"要做什么"）。
> - `specs/` —— **现行模块规格**（代码前置文档，依 `standards/module-spec.md` 模板；
>   每行代码都要有标准可查）。这是新分类，旧文档未强制；**新模块必须先写 spec 再写代码**。
>
> **元规则**：旧文档（`architecture/`、`decisions/`、`prd/`）大多**缺 `status:` 字段**，
> 不能视为生效也不能视为作废，用前必须翻正文核实结论是否被后续文档取代。
>
> **两个维度（2026-11-09 补充，回应「整理之后更乱了」）**：四桶是**归档维度**（文件放哪），
> 功能设计书是**检索维度**（一个功能从入口到字段怎么串）。查功能**先开功能设计书**，
> 四桶只在被指过去时才打开；功能设计书不复制内容，它是带缺口标记的链路索引。

---

## 〇、我要看一个功能，从哪开始（**先读这里**）

> **★ 2026-11-09 `.ohc` 核心裁定**：现行唯一裁定是
> [`decisions/ohc-core-ruling-2026-11-09.md`](decisions/ohc-core-ruling-2026-11-09.md)
> —— 核心是**剧集合并播放 / 单集播放这个实现点**（不同格式无法作为一个整体播放 ⇒ 去 ffmpeg 中间转码层、
> 多个散列文件统一管理成单文件并直接支持多集播放）。
> **★ 播放投递方案已由两轮实测定案**：[`decisions/playback-delivery-choice-2026-11-09.md`](decisions/playback-delivery-choice-2026-11-09.md)
> —— 选 **A′「`.ohc` 虚拟索引（manifest 指向已有集文件 + 字节偏移，零字节副本）+ 按集 Range 直投 +
> 原生 `<video src>` + `ended` 连播」**；四条强制约束见该档 §4：每集片段可随机定位、逐集实际探测视频/音频可解性
> 并给不可解集降级、不建物理字节副本、`error` 兜底跳过。
> 备选 B 为同一索引派生 fMP4 分片视图（MSE / m3u8 连续时间轴，须预先 `endOfStream()`）；`/stream` live 转码淘汰。
> 依据：Edge / Chrome 双内核 22 组用例 + 三轮复测（§2 六个硬事实、§3 三方案对比、§4 定案理由、§5 代码落点）
> ＋ 第二轮补测（§7 不可解格式、音轨跨内核分歧、解码器切换 ≈40 ms、空间占用 +100% vs +0.0093%）。
> 上一轮 [`decisions/ohc-carrier-redesign-2026-11-09.md`](decisions/ohc-carrier-redesign-2026-11-09.md)
> 因「浏览器默认支持 = MP4/WebM 严格字面 / 禁 MSE-HLS」的错误取证与推论**已整体撤回**（`superseded`），
> 其 §8 T01–T08 与 §12 三项待拍板全部作废。已撤回的 `decisions/ohc-carrier-redesign-2026-11-09.md`
> 仍 `superseded`，**只作历史证据**；`.ohc` **实质规格已落成 `standards/ohc-format.md`（`status: decided`，
> 格式定义 + 读取方式 + 格式）**，端到端检索主线为 `specs/feature-ohc.md`（已 `decided`），二者为改代码前须对齐的唯一真源。

> 「文档该写哪些」的章节矩阵、四类文档各自的写作标准、功能设计书 14 章模板，见
> [`docs/standards/design-doc-standard.md`](../standards/design-doc-standard.md)。

| 功能域 | 功能设计书（检索主线） | 状态 | 入口 |
|---|---|---|---|
| **下载 / 任务列表** | [`specs/feature-download.md`](specs/feature-download.md) | ✅ **标杆** | §0 一屏速查：入口 → 按钮 → 展示 → 组件 → 接口 → 频率 → 字段 → 缺口 |
| **下载保存目录路径规则** | [`specs/download-path-lifecycle.md`](specs/download-path-lifecycle.md) | ✅ 已裁定（BUG-1320） | 三值分离（名义平台默认 / 生效根 / 手动默认根）+ 六段生命周期 + 四条不变量；判据 `verify_bug1320_download_add_dialog_logic.cjs` 静态 12 + 反向 8 + 真栈 11 = 23/23 |
| **2026-11-30 交付后回退三项** | [`specs/ui-regression-fixes-2026-11-30.md`](specs/ui-regression-fixes-2026-11-30.md) | ✅ 已裁定（M6） | 下载弹窗三段式 / 收集规则行动作层让位 / 多组入库标题猜测；三项均有反向证伪 |
| **2026-11-30 TG 面板两处排版回退** | [`specs/tg-panel-layout-regression-2026-11-30.md`](specs/tg-panel-layout-regression-2026-11-30.md) | ✅ 已裁定（BUG-1211） | 卡片动作行归位外壳内底部行 / 检索框完整 + 清空键；静态结构判据含 `--teeth` 反向证伪 |
| **下载 · 开发现状与路线图** | [`decisions/download-development-status-roadmap-2026-11-26.md`](decisions/download-development-status-roadmap-2026-11-26.md) | draft · 三链路（daemon 引擎 / TG 缓存 / stream-ingest）总览 | §2 四类状态 / §3.2 输入档有效·作废 / §6 T01–T10 优先级 |
| **OHC · 开发现状与路线图** | [`decisions/ohc-development-status-roadmap-2026-11-26.md`](decisions/ohc-development-status-roadmap-2026-11-26.md) | draft · schema=2 兼容读 / schema=3 字节层与主链已实现（2026-11-27，D-09），插入/列表/UI 待办 | §2 四类状态 / §6 O01–O07 + B01–B09 排期 / 讨论节点台账 |
| **OHC · 设计冻结复审** | [`decisions/ohc-design-freeze-review-2026-11-27.md`](decisions/ohc-design-freeze-review-2026-11-27.md) | draft · 8 参数分桶，主链解冻；修正 BUG-1196 误记 | §2 参数分桶 / §3 冻结范围 B02–B06/S4 / §4 V1–V5 判据 |
| **OHC · 快捷插入评估** | [`decisions/ohc-fast-insert-evaluation-2026-11-26.md`](decisions/ohc-fast-insert-evaluation-2026-11-26.md) | draft · 补 + 修 + 一次做完已裁定；1000 集 2048 槽，字节真源未改 | §2 结论 / §3 三条不变量 / §5 字节设计·替换·容量 / §11 方向已定 + C1–C3 |
| **OHC · 打包/界面/插件集成设计** | [`decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md`](decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md) | draft · 补齐格式之外的作业设置、UI、插件引擎与未安装降级 | §4 配置模型 / §5 界面流程 / §6 插件集成 / §7 播放链路 / §10 P1–P12 |
| **OHC · 四点报障根因取证** | [`decisions/ohc-four-issue-root-cause-forensics-2026-12-07.md`](decisions/ohc-four-issue-root-cause-forensics-2026-12-07.md) | ✅ 已裁定（2026-12-07）· P1 查重归 `BUG-1209` 不重开，P2–P4 新建；只定位不补丁 | §1 四点映射 / §2 逐条根因（打包入口 A/B 分叉、OHC 标形态、播放源两处分叉）/ §3 建号结论 / §4 自我证伪 |
| **监控计数 · 磁盘保护 · 换图对应性** | [`decisions/monitor-counter-disk-io-and-poster-forensics-2026-12-07.md`](decisions/monitor-counter-disk-io-and-poster-forensics-2026-12-07.md) | ✅ 已裁定（2026-12-07）· P1/P2 新建待拍板，P3 归 `BUG-1268`/`BUG-1240`；含判据漏覆盖表 | §2 逐条根因（单调累计 / 透传写盘 / 中间帧 1 张无映射）/ §3 判据为何没拦住 / §4 待拍板 A·B·C |
| **空壳剧集清理 · 启动自愈字节闸** | [`decisions/empty-series-selfheal-gate-2026-12-07.md`](decisions/empty-series-selfheal-gate-2026-12-07.md) | ✅ 已裁定（BUG-1294）· 数据已清 + 四部复活剧集已删且重启不再现；通用归档器字节闸撤回留痕 | §2 T0 与字节两件事 / §3 闸落点 / §4 判据推翻初判 / §5 真栈证据 |
| **TG 收藏链接 · 浅层入库与重复展开** | [`decisions/tg-saved-link-deep-ingest-forensics-2026-12-08.md`](decisions/tg-saved-link-deep-ingest-forensics-2026-12-08.md) | ✅ 事实已定（BUG-1269 同题不新建）· 方案 A/B/C 待拍板，代码未动 | §2 F1–F5 源码取证 / §3 查重 / §4 A·B·C / §5 判据最小集 |
| **基础逻辑回归 · 入库动作集与换图对应性** | [`decisions/base-logic-contract-gate-2026-12-08.md`](decisions/base-logic-contract-gate-2026-12-08.md) | ✅ 已裁定（BUG-1300）· 入库面必须有入库动作且未入库零修正；换图选中帧=落库帧=渲染帧 | §2 契约 A / §3 契约 B / §4 判据分层 L1–L5 / §5 判据与验收 |
| **选帧浏览图裁切与生成图清晰度** | [`decisions/sprite-frame-clarity-2026-12-08.md`](decisions/sprite-frame-clarity-2026-12-08.md) | ✅ 已裁定（BUG-1301）· 单格背景百分比映射；长边 384 / rev v4 / JPEG 88 | §2 显示几何 / §3 分辨率与编码 / §4 判据 |
| **媒体库预览图质量配置与时间轴任务化** | [`decisions/media-preview-quality-and-background-jobs-2026-12-08.md`](decisions/media-preview-quality-and-background-jobs-2026-12-08.md) | ✅ 已裁定（BUG-1302）· 灯箱层级 / 质量配置 gate / 区间雪碧图浏览 / 浏览图优先 / 后台任务列表 | §2 灯箱 / §3 配置 / §4 区间帧条 / §5 生成时序 / §6 任务与底栏 / §7 判据 |
| **配置 / 底栏 / 工具栏 / 筛选 / 搜索复核** | [`decisions/architecture-and-shell-standard-recheck-2026-12-08.md`](decisions/architecture-and-shell-standard-recheck-2026-12-08.md) | draft · 七点复报归并为 BUG-1304~1308；组缺口提示裁定移除并撤档（BUG-1306 `stage:执行`） | §1 五项结论 / §2 与旧设计关系 / §3 移除裁定 / §4 判据前置 |
| **插件 · 开发现状与路线图** | [`decisions/plugin-development-status-roadmap-2026-11-26.md`](decisions/plugin-development-status-roadmap-2026-11-26.md) | draft · 作者入口见 `PLUGIN_DEV_GUIDE.md`，本文只记 why + 现状 + 路线 | §2 四类状态 / §3.2 上游过期结论 / §6 R0–R4 排期 |
| **合集容器 / `.ohc`**（**核心 + 投递方案 + 实质规格均已裁定**） | [`standards/ohc-format.md`](../standards/ohc-format.md)（实质规格：格式定义 + 读取方式 + 格式，已 `decided`）＋ [`specs/feature-ohc.md`](specs/feature-ohc.md)（端到端检索主线，已 `decided`）＋ [`decisions/ohc-core-ruling-2026-11-09.md`](decisions/ohc-core-ruling-2026-11-09.md)（核心）＋ [`decisions/playback-delivery-choice-2026-11-09.md`](decisions/playback-delivery-choice-2026-11-09.md)（两轮实测方案定案） | ✅ 核心诉求 + 前端播放 **A′** + **实质规格 `ohc-format.md`（格式定义 / 读取方式 / 格式，已 `decided`）** + 检索主线 `feature-ohc.md`（已 `decided`）；**改代码前先对齐 `ohc-format.md`** | 核心档 §1 四条诉求 / §2 撤回范围 / §3.3 两轮实测勘误；定案档 §2 六个硬事实 / §3 A′·B·C 对比 / §4 定案与四条约束 / §5 代码落点 / §7 不可解格式·音轨·切换损耗·空间占用；**规格唯一真源 `standards/ohc-format.md`，检索主线 `specs/feature-ohc.md`** |
| 全局状态栏（底栏） | [`specs/shell-statusbar.md`](specs/shell-statusbar.md) | ✅ 模块规格 | 9 项状态 / 渲染 / 接口字段 / 频率（**单模块契约，非端到端链路**） |
| **daemon 运行期保活** | [`specs/daemon-keepalive.md`](specs/daemon-keepalive.md) | ✅ **APP 存活期可用性监管**（2026-11-16 裁定并落地，BUG-1037） | §5 巡检 5s / 连续失败 3 次（≈15s）才恢复 / 显式 stop·restart 暂停 30s；§6 恢复判据纯函数 `watchdog_should_recover`（含反向证伪）；恢复只走 `ensure_daemon`，单主人不误杀 |
| **水印检测插件链路** | [`specs/feature-watermark-detect-plugin.md`](specs/feature-watermark-detect-plugin.md) | ✅ **路线 A 已裁定（BUG-1250 / WM8）** | 插件 `provides=watermark-detect` + 纯读雪碧图 + 宿主聚类落候选 + 日常路径裁定；判据 `verify_watermark_ocr_plugin.cjs` |
| **水印候选黑名单标识** | [`specs/feature-watermark-blacklist.md`](specs/feature-watermark-blacklist.md) | ✅ **BL1–BL3 已裁定并落地（BUG-1250）** | 黑名单是识别后的辅助标识（非前提）；命中不写 verdict、不自动标脏；与 `media_mark`/`media_tag` 零共享；判据 `verify_bug1250_watermark_blacklist.cjs` |
| 媒体库 / 文件域 | `specs/feature-media-library.md` | ❌ 待补 | 暂查 `prd/media-library-*.md` + `standards/module.md` |
| 剧集域 | `specs/feature-media-episode.md` | ❌ 待补 | 暂查 `architecture/series-module-boundary.md` 等 3 份 |
| TG / 来源域 | [`specs/feature-tg.md`](specs/feature-tg.md) | ✅ **播放序列与投递声明**（2026-11-13 已裁定并落地） | §4.2 序列 = 当前相册单元（BUG-950）/ §4.3 `ViewerItem.delivery` / §6 撤销 BUG-137 跨相邻单元连播 / §7 反向证伪；其余 TG 行为仍暂查 `prd/tg-ux-requirements.md` + `decisions/tg-*` |
| 入库流水线 | [`specs/feature-ingest.md`](specs/feature-ingest.md) | ✅ **端到端流程已裁定**（2026-12-04，ING-1～4） | §1 三条入库入口 / §2 面板逻辑 / §3 cache_task→下载域关联 / §4 媒体库错误原因链（确认缺口+落点）/ §6 内容缺失标识（真缺口 `gapMsgIds` 与补缓存同源，排除挂图）；面板 px 仍以 [`standards/ingest-dialog-standard.md`](../standards/ingest-dialog-standard.md) 为准 |
| **内容类型（可管理列表）** | [`specs/feature-content-types.md`](specs/feature-content-types.md) | ✅ **方案 D 已裁定并落地**（2026-12-05，BUG-1283） | §1 四条用户裁定（番外独立 / 零代码扩展 / playable 显式 / 内置禁删）/ §2 表契约与七项种子 / §3 写路径校验真源 / §4 播放判据 / §6 删除语义 / §7 六条反向证伪 |
| 播放 / 投递 | [`specs/feature-playback.md`](specs/feature-playback.md) | ✅ **解码判定与在线流首帧**（2026-11-13 已裁定并落地） | §4.3 三种投递形态 / §6 零帧判定顺序与停载分流 / §7 反向证伪；**媒体库 HEVC 直出、不靠 ffmpeg 转码**（用户实测，`decodeHealth.ts:62-75`、`api/media.ts:774-780`）；其余投递链路仍暂查 `architecture/play-to-ingest-design.md` |
| **Format probe 失败诊断** | [`specs/format-probe-diagnostics.md`](specs/format-probe-diagnostics.md) | ✅ **FP1–FP3 已裁定并落地**（BUG-1328） | 失败日志必须给出 ffprobe 路径/ToolSource/status/stdout/stderr；对外 `available:false` 契约不变；判据 `verify_format_probe_diagnostics.cjs` |
| **Format probe 失败 Fail-Open** | [`specs/format-probe-fail-open.md`](specs/format-probe-fail-open.md) | ✅ **FP4–FP6 已裁定并落地**（BUG-1328） | 探测在途继续等；探测失败/超时按未知可直投放行 `/raw`；失败不写成功缓存；判据 `verify_format_probe_fail_open.cjs` |
| 转码资源预算 | [`specs/feature-transcode-budget.md`](specs/feature-transcode-budget.md) | ✅ **播放侧 ffmpeg 总量 ≤ 2**（2026-11-14 已裁定；源码已改、按用户要求未编译未生效） | §4 三条 spawn 通路 + 三个未过闸门的独立子系统（待办）/ §6 总量判据与显式取舍 / §7 进程数采样与反向证伪；触发 BUG-997，依据 `07-playback-performance-contract.md §4.3` |
| 播放循环模式 | [`specs/feature-playback-loop.md`](specs/feature-playback-loop.md) | ✅ **循环 = 播放序列末尾的边界行为**（2026-11-14 裁定并落地） | §1 序列真源 = `MediaViewer` 同类可播链（非 `items.length`）/ §4.2 `ended` 判定顺序 / §6 粒度与优先级 / §7 验收与反向证伪；触发 BUG-996，不改写 `ui-entries.md` 段间契约两行 |
| 播放区间应用开关 | [`specs/feature-play-interval-toggle.md`](specs/feature-play-interval-toggle.md) | ✅ **播放期切换"应用区间/全播"**（2026-11-17 裁定并落地） | §1 用户裁定（默认应用 / 本次整体一个值 / 控制条 / 无区间禁用）/ §3 数据源层同源派生（播放器+连播时间轴）/ §6 验收；区间编辑语义见 BUG-791 |
| 错误与通知反馈 | [`specs/feature-error-feedback.md`](specs/feature-error-feedback.md) | ✅ **浮层错误统一右下角 + 播放期静默**（2026-11-18 用户拍板，BUG-1050） | §1 保留页面内 TaskError、不推翻 BUG-971 / §6.2 旧 toast 入口兼容转发 / §6.3 右下角上下布局 + 错误不吃 ttl + 点击不清理 / §6.4 播放期无错误弹窗 / §13 反向证伪 |
| 媒体来源（推荐切主 + 同 hash 分组） | [`specs/feature-media-sources.md`](specs/feature-media-sources.md) | ✅ **手动方案：只推荐不自动改 + 同源折叠**（2026-11-19 用户拍板，BUG-1082/1083） | §1 零后端改动 / §6.1 画质比较真源 `recommendPrimaryItemId` / §6.2 分组折叠且子项 testid 不变 / §8 D1=B·D2=A 判据 / §13 反向证伪 |
| 主版本跨剧集改归 | [`specs/feature-primary-source-relocate.md`](specs/feature-primary-source-relocate.md) | ✅ **展开层复用 openMove，不增常驻按钮**（2026-12-09 用户裁定，BUG-1259 回归支线） | §0 PR1–PR4 根因（能力在、主版本卡缺入口）/ §3 入口与 testid / §4 主备同一写路径 / §6 防止决策（不恢复已消失的 reingest、不造摘除空槽） / §7 判据 |
| 水印 OCR 插件运行时 | [`specs/feature-watermark-ocr-runtime.md`](specs/feature-watermark-ocr-runtime.md) | 📐 **形态已锁定：复用 installer 按需下载，零 Node**（2026-12-09 技术侦察，BUG-1250 剩余死结） | §0 OR1–OR4 决断（不再抛选择题）/ §2 工程事实（installer 先例）/ §3 三段式处置 / §4 代码落点 / §5 已证伪路径 / §7 完成定义（五条同时满足才算闭环） |
| 缓存/投递状态语义 | [`architecture/cache-delivery-status-evaluation.md`](architecture/cache-delivery-status-evaluation.md) | ✅ **已定案（BUG-1043 A）**，按 BUG-1044 A 收窄播放期枚举后实施 | §2 三态 `cacheStatus` 与四种真实投递头的冲突 / §3 `deliveryState` × `transcodeState` 正交模型 / §4 代码落点 / §5 反向证伪；BUG-979 门控不回退 |
| 连播预载接管 | [`specs/feature-playback-continuity.md`](specs/feature-playback-continuity.md) | ✅ **A/B 双 video 槽位轮换，换集/回绕接管已缓冲元素**（2026-11-17 裁定） | §0 一句话 / §3 切换状态机与三条不变量 / §4 主元素切换窗口 <300ms 的真栈判据；触发 BUG-1042，反证区间跳段非因 |
| 插件 / 转码（共通插件模块） | [`specs/feature-plugins.md`](specs/feature-plugins.md) + [第三方插件开发指南](../PLUGIN_DEV_GUIDE.md) | draft · **第三方入口 = `docs/PLUGIN_DEV_GUIDE.md`；R1 `capabilities()` 已落地，R0/R2/R3/R4 由 BUG-1152 跟踪** | §11 反推基线是起点；`PluginRegistry::capabilities(cap)` 已在 `orig-daemon/src/plugins.rs:349` 实现并用于 resolver，旧「完全没有消费层」结论已过期；作者从 DEV_GUIDE 一跳开始，设计档负责 why |
| 设置 / 存储 | `specs/feature-settings.md` | ❌ 待补 | 暂查 `standards/context-actions.md` |
| **局域网共享**（M5 服务级） | [`specs/feature-share.md`](specs/feature-share.md) | ✅ **两级启用 + 只读面契约**（2026-11-15 裁定并落地） | §0 一屏速查：入口 → 两级 → 组件 → `/api/share/*` + `/s/*` → 频率 → 验收；§6 enabled 真判据（netstat LISTENING）/ 无令牌 401 / 关即不监听 / §6.3 侧栏溢出 BUG-1012 复报；**M6「共享目标」独立令牌归 BUG-303，不在本轮**；依据 `04-api-contracts.md §6` / `05-ui-wireframes.md §5` / `09-revision §4` / D12=A |

> **★ 2026-11-13 下载完成后完整性裁定**：
> [`decisions/download-integrity-verification-2026-11-13.md`](decisions/download-integrity-verification-2026-11-13.md)
> —— 完整性拆成 **L 长度 / D 本地指纹 / E 源侧期望摘要** 三条正交判据；只有三者全成立才能叫「已校验」，
> 只有 L∧D 时只能叫「已记录指纹」。普通下载 `orig-core/engine.rs` 已覆盖 L/D 但 UI 措辞越界；
> TG 侧 `grammers.rs` 在 `finish_into_blob` 前缺 `bytes == total` 完成闸门（续传落地后短文件可能被判完成）。
> A1–A5 最小改动清单与 10 条可反向证伪判据见该档 §4/§5；实现由 git-bug `BUG-949` 跟踪。
> 检索入口：`specs/feature-download.md §7 / §13 / §14`；状态侧约束：`standards/download-status.md §1`。

**示范 A：要查「下载的设计和实现逻辑」** → 打开 `specs/feature-download.md` → 读 §0 速查表 →
按行跳到 `standards/download-api.md`（接口）/ `download-status.md`（状态）/
`DownloadPanel.tsx`（组件）/ `data-refresh.md`（频率）。

**示范 B：要查「`.ohc` 格式设计在哪」** → 先开
[`decisions/ohc-core-ruling-2026-11-09.md`](decisions/ohc-core-ruling-2026-11-09.md) →
§1 看用户确认的核心诉求 → §2 看哪些结论已被撤回 → §3 看两个技术逻辑漏洞的取证；
再开 [`decisions/playback-delivery-choice-2026-11-09.md`](decisions/playback-delivery-choice-2026-11-09.md) →
§2 看实测六个硬事实 → §3 看 A / B / C 三方案对比 → §4 看定案与理由 → §5 看代码落点。
**`.ohc` 实质规格已落成 `standards/ohc-format.md`（格式定义 + 读取方式 + 格式，已 `decided`）**，
覆盖 manifest 字段（`path / base / total / codec / 分片边界`）、`/ohc/meta` 请求与响应、逐集可解性探测与
刷新频率（§2 / §4 / §7）。端到端检索主线为 `specs/feature-ohc.md`（已 `decided`）。已撤回的
`decisions/ohc-carrier-redesign-2026-11-09.md` 为历史证据，**只读、不得照做**；
`BUG-851.md` 只作原始裁定与实现进度证据。**改代码前先对齐 `ohc-format.md`。**
**不要**从四桶里按文件名猜，也**不要**拿 `docs/README.md §三` 的旧导读表当检索入口（那是历史快照）。

---

## 一、模块 → 权威文档 映射（"这个模块的标准在哪"）

> ✅ = 已有 `specs/` 现行规格；❌ = 仅有评估/架构/PRD，**待补 `specs/`**（即用户质疑的"缺标准"项）。
> **2026-11-09 勘误**：此前本表只按「有没有 `specs/`」判定，把**下载域误标为 ❌ 待补**——
> 实际该域有 5 份横向标准 + 1 份架构契约 + 1 份决策档，缺的是**目录**而非文档。
> 现已补功能设计书；「模块规格待补」与「文档缺失」是两件事，不得混为一谈。

| 模块 | 权威文档（新路径） | 类型 | 有无 spec |
|---|---|---|---|
| **全局状态栏（底栏）** | `specs/shell-statusbar.md` | 现行规格 | ✅ 有（标杆） |
| **下载 / 任务列表** | **`specs/feature-download.md`**（检索主线）+ `standards/download-api.md`（接口真源）+ `download-status.md` / `download-progress.md` / `download-row.md` / `data-refresh.md` + `context-actions.md` / `buttons.md` / `ui-entries.md`；开发现状/路线见 `decisions/download-development-status-roadmap-2026-11-26.md` | 功能设计书 + 8 份横向标准 + 开发路线档 | ✅ **功能设计书（标杆）**；单模块规格待补。注：`architecture/download-activity-api-contract-2026-10-22.md` 已标 `superseded`，端点口径以 `download-api.md` 为准 |
| **合集容器 / `.ohc`** | **`standards/ohc-format.md`**（实质规格：格式定义 + 读取方式 + 格式，已 `decided`）＋ **`specs/feature-ohc.md`**（端到端检索主线，已 `decided`）＋ `decisions/ohc-core-ruling-2026-11-09.md`（核心裁定）＋ `decisions/playback-delivery-choice-2026-11-09.md`（A′ 实测定案）＋ `decisions/ohc-binary-layout-ruling-2026-11-26.md`（schema=3 字节裁定）＋ `decisions/ohc-capability-evaluation-2026-11-26.md`（新需求评估）；开发现状/路线见 `decisions/ohc-development-status-roadmap-2026-11-26.md`＋ 已撤回的 `decisions/ohc-carrier-redesign-2026-11-09.md`（`superseded` 历史证据）+ `bugs/BUG-851.md`（原始裁定/进度）+ `bugs/BUG-850.md`（零转码实测基线） | 横向标准（格式）+ 功能设计书 + 决策档 | ✅ **实质规格已 `decided`**：schema=3 字节表 / `/ohc/meta` 契约 / 逐集可解性状态机与刷新频率见 `ohc-format.md` §2–§5 / §7；主链已于 2026-11-27 实现（`ohc.rs` + `routes.rs`），改字节语义仍须先对齐该档 |
| 数据刷新模型 | `standards/data-refresh.md` | 现行标准 | ❌ 待补 |
| 媒体库 / 文件域 | `prd/media-library-layout-prd-2026-09-28.md` + `prd/media-library-management-prd-2026-09-22.md` | PRD | ❌ 待补 |
| 剧集域 | `architecture/series-module-boundary.md` + `architecture/episode-binding-model-decision-2026-09-29.md` + `architecture/episode-segment-model-2026-09-29.md` | 架构 / 模型 | ❌ 待补 |
| TG / 来源域 | `prd/tg-ux-requirements.md` + `decisions/tg-media-ux-confusion-assessment-2026-09-22.md` + `architecture/tg-plugin-decoupling-2026-10-30.md` + `decisions/tg-five-issue-root-cause-forensics-2026-12-07.md`（五点报障根因：命中卡双描边 / 收集规则滚动 / 新消息排序 / 开关文案规则 / 自动计算模式悬空） | PRD + 评估 + 架构 + 取证档 | ⚠️ 取证档已定根因，修复项分列 BUG-1284~1288；改 TG 列表/编号前先对齐 |
| 入库流水线 | `specs/feature-ingest.md` + `architecture/ingest-fact-layer-2026-10-13.md` + `decisions/ingest-pipeline-boundary-2026-10-17.md` | 功能设计书 + 架构 + 边界 | ✅ 功能设计书已补；架构档仍有效 |
| 播放 / 投递 | `architecture/play-to-ingest-design.md` + `architecture/playback-delivery-optimal-2026-10-13.md` | 架构 | ❌ 待补 |
| 插件系统（含格式转换） | `architecture/plugin-standalone-and-db-separation-2026-10-30.md` + `decisions/plugin-system-roadmap-2026-10-29.md` + `decisions/plugin-page-template-and-transcode-redesign-2026-11-08.md`；开发现状/路线见 `decisions/plugin-development-status-roadmap-2026-11-26.md`，作者入口见 `docs/PLUGIN_DEV_GUIDE.md` | 架构 + 路线图 + 开发路线档 | ❌ 待补 |
| **进程生命周期 / 保活 / 容器化** | `decisions/process-lifecycle-containerization-assessment-2026-12-05.md`（draft·待拍板）+ `specs/daemon-keepalive.md`（桌面形态现行规格：单主人=壳） | 评估 + 现行规格 | ⚠️ draft：容器化下 Windows 进程树 watchdog 失效，保活须上移编排层；改 daemon/tg 生命周期前先对齐两档 |
| 存储 / 字节 / DB | `architecture/blob-store-design.md` + `architecture/store-db-split-design-2026-09-29.md` + `architecture/storage-layout.md` + `architecture/byte-ownership-amendment-2026-09-24.md` | 架构 | ❌ 待补 |
| 缓存 | `architecture/cache-root-unification-2026-09-28.md` + `architecture/content-type-and-cache-status.md` + `architecture/telegram-cache-storage-redesign.md` | 架构 | ❌ 待补 |
| 引擎 / ffmpeg | `architecture/engine-lock-thread-ffmpeg-2026-10-13.md` | 架构 | ❌ 待补 |
| 路径 / 出网契约 | `architecture/PATH-WIRE-CONTRACT.md` | 契约 | ❌ 待补 |
| 部署 | `architecture/media-service-deployment-decision-2026-09-28.md` | 决策 | ❌ 待补 |
| 前端性能 | `architecture/frontend-perf-modularization-2026-10-30.md` | 架构 | ❌ 待补 |

---

## 二、状态图例（旧文档缺 metadata，用前必核）

| 值 | 含义 |
|---|---|
| `draft` | 未裁定 / 草案 |
| `decided` | 已拍板未落地 |
| `implemented` | 已落地（应有 `landed-in` 证据） |
| `superseded` | 已被后续文档取代（`superseded-by` 指向新文档） |
| **`未标注`** | 文档无 `status:` 字段，**既不能视为生效也不能视为作废**，必须翻正文核实 |

---

## 三、现行强制标准（`docs/standards/`，所有模块共守）

| 标准 | 作用 |
|---|---|
| **`design-doc-standard.md`** | **文档写作元标准**：归档/检索双维度、14 章矩阵、四类文档各写什么、功能设计书模板与缺口纪律（**回答「文档该写哪些」**） |
| **`gates.md`** | **门禁与自动化清单**（`AGENTS.md §6` 的细则）：19 个门禁脚本 → 作用域 → 钩子 → CI、钩子分工、按变更范围选择、C8 对 `AGENTS.md` 的硬上限 |
| **`ohc-format.md`** | **现行字节唯一真源（`decided`）**：schema=3 自包含多视频容器（64 B 头 + 80 B/集记录 + 完整可播 payload）与 schema=2 兼容读；2026-11-27 主链已实现。旧 OHC1 16B header / ffmpeg 切片段只作历史证据，见 `BUG-851` |
| `module-spec.md` | **单模块设计规格模板**（代码前置文档；新增/改动模块先填） |
| `module.md` | 双舱边界 / 目录归属 / 分层依赖 |
| `module-interface-boundary.md` | 模块 ↔ 接口调用的横向归属边界 |
| `data-refresh.md` | A/B 数据刷新模型（何时请求 / 频率 / 同源纪律） |
| `interfaces.md` | 全域接口契约 |
| `download-api.md` / `download-status.md` / `download-progress.md` / `download-row.md` | 下载域端点 / 状态 / 进度 / 行 |
| `buttons.md` / `style.md` / `tabs.md` / `breadcrumb.md` / `dialog.md` | UI 视觉与交互标准 |
| `page-structure-standard.md` / `ui-regions.md` / `ui-change-protocol.md` / `ui-entries.md` | 页面结构 / 区域术语 / 改动流程 / 入口台账 |
| `context-actions.md` | 顶栏上下文动作表（与 `ContextBar.tsx` 逐行对应） |
| `dev.md` | 开发环境标准 |

---

## 四、完整文件清单

### 4.1 `specs/`（现行规格 · 检索主线）

**功能设计书**（依 `standards/design-doc-standard.md` 14 章模板，按功能域一份）：
- `feature-download.md` — **下载 / 任务列表**：入口→按钮→展示→组件→后端→接口→频率→字段→状态→原型→验收→缺口（标杆，2026-11-09）
- `feature-ohc.md` — **现行端到端检索主线（`decided`）**：入口 → `/ohc/meta` items[] → Range 直投 → 原生 `<video>` → `ended` 连播；字节真源不在此复制，见 `standards/ohc-format.md`。旧 OHC1 打包作业/逐段播放器只作历史证据（`BUG-851`）

**模块规格**（依 `standards/module-spec.md` §1–§7，按单模块一份）：
- `shell-statusbar.md` — 全局状态栏：状态显示 / 渲染 / 接口字段 / 更新频率（标杆，已实现）
- `feature-proxy-panel.md` — **代理面板重做（draft，BUG-948）**：启动/关闭、归属 TG/下载/HTTP、下载显示粒度待拍板；确认后转 decided 再改代码

### 4.2 `architecture/`（跨模块架构 / 模型 / 契约）
- `PATH-WIRE-CONTRACT.md` — 路径出网契约
- `blob-store-design.md` — blob 存储设计
- `byte-ownership-amendment-2026-09-24.md` — 字节归属修正
- `cache-root-unification-2026-09-28.md` — 缓存根统一
- `content-type-and-cache-status.md` — 内容类型与缓存状态
- `download-activity-api-contract-2026-10-22.md` — 下载活动 API 契约
- `engine-lock-thread-ffmpeg-2026-10-13.md` — 引擎锁线程与 ffmpeg
- `episode-binding-model-decision-2026-09-29.md` — 剧集挂载模型决策
- `episode-segment-model-2026-09-29.md` — 剧集分片模型
- `frontend-perf-modularization-2026-10-30.md` — 前端性能模块化
- `ingest-fact-layer-2026-10-13.md` — 入库事实层
- `media-service-deployment-decision-2026-09-28.md` — 媒体服务部署决策
- `play-to-ingest-design.md` — 播放转入库设计
- `playback-delivery-optimal-2026-10-13.md` — 播放投递最优设计
- `plugin-standalone-and-db-separation-2026-10-30.md` — 插件独立与 DB 分离
- `series-module-boundary.md` — 剧集模块边界
- `storage-layout.md` — 存储布局
- `store-db-split-design-2026-09-29.md` — store.db 拆分设计
- `telegram-cache-storage-redesign.md` — TG 缓存存储重设计
- `tg-plugin-decoupling-2026-10-30.md` — TG 插件解耦
- `TG-BACKFILL.md` — TG 回填机制

### 4.3 `prd/`（产品需求）
- `media-library-layout-prd-2026-09-28.md` — 媒体库布局 PRD
- `media-library-management-prd-2026-09-22.md` — 媒体库管理 PRD
- `tg-ux-requirements.md` — TG UX 需求

### 4.4 `decisions/`（评估 / 裁定 / 提案 / 交接 / 路线图）
- `ROUND9-DESIGN-EVAL.md` — 第 9 轮设计评估
- `TG-FILTER-DOWNLOAD-EVAL.md` — TG 过滤下载评估
- `TG-GROUP-COVER.md` — TG 群组封面
- `aria2-backend-and-cdn-accel-2026-11-14.md` — 下载后端双轨（aria2/原生 BT）与 CDN 加速评估 + 施工契约
- `bittorrent-extension-assessment-2026-09-29.md` — BT 扩展评估
- `cdn-accel-plugin-2026-11-14.md` — **通用插件能力 / Hook 模型 + CDN 加速插件（BUG-988）**（v1 resolver 专用聚合已否定；裁定 hub 一次性建通用消费层，同类插件零 hub 改动）
- `dev-efficiency.md` — 开发效率规则
- `download-unification-assessment-2026-10-16.md` — 下载统一评估
- `download-unification-blocker-evaluation-2026-11-26.md` — BUG-1186 复核：14 项阻断之外的隐藏问题（真相源 / 回调两层 / 契约字段）与修复路径；实现仍暂停
- `download-development-status-roadmap-2026-11-26.md` — 下载模块开发现状与路线图：三链路四类状态、输入档有效/作废关系、T01–T10 分级排期（只汇编不改真源）
- `ohc-capability-evaluation-2026-11-26.md` — OHC 新需求评估：多视频浏览 / 插入 / 逐项信息 / 直投兼容 / 格式统一三层路线；已按 M12/M13 重算「技术信息入文件、业务元数据回查资料库，AV1 只是举例不强制」
- `ohc-binary-layout-ruling-2026-11-26.md` — OHC schema=3 字节级裁定：M12/M13 收口为**自包含多视频容器**（完整可播 payload/多集/技术基础信息同文件，80 B 记录存音视频格式字段，不存标题/来源/路径；外部零复制撤回）；逐字节表落在 `docs/standards/ohc-format.md §2–§4`
- `ohc-development-status-roadmap-2026-11-26.md` — OHC 模块开发现状与路线图：schema=2 兼容读 / schema=3 主链已实现（2026-11-27 D-09）、插入/列表/UI 待办的四类状态，O01–O07 + B01–B09 分级排期（不复制字节表）
- `ohc-fast-insert-evaluation-2026-11-26.md` — OHC 快捷插入评估：追加/补档/重编码替换与 1000 集容量；方向已裁定，C1–C3 三个具体值待确认，字节真源未改
- `ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md` — OHC 打包配置/界面/插件集成设计：设置项、逐集覆盖、可用引擎发现、未安装降级、命令集成与端到端播放链路；只设计未改代码
- `ee-export-p6-2026-09-25.md` — EE 导出 P6
- `episode-cover-and-layout-2026-09-29.md` — 剧集封面与布局
- `episode-frame-poster.md` — 剧集帧海报
- `episode-internal-ia-v2-2026-09-29.md` — 剧集内页 IA v2
- `episode-internal-ia.md` — 剧集内页 IA
- `episode-multi-source-design-2026-09-22.md` — 单集多源设计（未落地）
- `episode-source-and-library-ux-2026-09-29.md` — 来源与库 UX
- `ingest-pipeline-assessment.md` — 入库流水线评估
- `ingest-pipeline-boundary-2026-10-17.md` — 入库流水线边界
- `ingest-pipeline-redesign-assessment.md` — 入库流水线重设计评估
- `media-episode-image-handover-2026-09-28.md` — 剧集内页图像交接（曾为规范真源）
- `media-library-layout-design-2026-09-28.md` — 媒体库布局设计
- `media-special-videos-design-2026-10-31.md` — 媒体特别视频设计
- `plugin-development-status-roadmap-2026-11-26.md` — 插件模块开发现状与路线图：四类状态、上游过期结论登记、BUG-1152 R0–R4 与 S0–S4 分级排期（作者入口仍为 `PLUGIN_DEV_GUIDE.md`）
- `plugin-page-template-and-transcode-redesign-2026-11-08.md` — 插件页模板与转码重设计
- `plugin-system-roadmap-2026-10-29.md` — 插件系统路线图
- `product-direction-and-ffmpeg-2026-10-09.md` — 产品方向与 ffmpeg
- `series-detail-ia-revision-proposal-2026-10-29.md` — 剧集详情 IA 修订提案
- `tg-filter-precise-filter-evaluation-2026-11-26.md` — BUG-1194 筛选命中上百条时如何精确选择：问题定性、D1–D3 方案对比与反向判据（只评估，未改代码）
- `tg-ingest-surface-unification-2026-11-03.md` — TG 入库面统一
- `tg-media-confusion-assessment-handover-2026-09-22.md` — TG 媒体混乱评估交接
- `tg-media-unified-style-2026-11-03.md` — TG 媒体统一样式
- `tg-media-ux-confusion-assessment-2026-09-22.md` — TG 媒体 UX 混乱评估
- `tg-secondary-menu-2026-10-20.md` — TG 次级菜单
- `tg-source-jump-2026-10-13.md` — TG 来源跳转
- `tg-ux-assessment-summary.md` — TG UX 评估汇总
- `tg-ux-implementation-plan.md` — TG UX 实施计划
- `tg-ux-tech-assessment.md` — TG UX 技术评估
- `transcode-conversion-redesign-2026-11-03.md` — 转码转换重设计
- `transcode-jobs-boundary-review-2026-11-03.md` — 转码任务边界评审
- `unified-format-retention-2026-11-08.md` — 统一格式保留
- `module-restructure-2026-10-13/` — 模块重构提案 + 原型（子目录）
