# docs 索引（全仓文档入口）

> **为什么有这个文件**：本目录有 60+ 篇设计文档 + 规则 + 标准。缺陷已全部迁入 git-bug。此前**没有可用索引**，
> 新会话只能 `ls docs/design/` 靠文件名猜哪份是当前真源、哪份已作废、哪份还在等裁定。
>
> **本文件是入口，不是全量清单**。查东西只走两条路线：
>
> | 你要… | 走哪 |
> |---|---|
> | **看某个功能怎么实现**（例：下载的设计与实现逻辑） | [`docs/design/INDEX.md §0`](design/INDEX.md) → 该域 [`specs/feature-<域>.md`](design/specs/feature-download.md) → §0 一屏速查表按章下钻 |
> | **写第一个第三方插件 / 找开发文档** | [`docs/PLUGIN_DEV_GUIDE.md`](PLUGIN_DEV_GUIDE.md) —— 唯一入口：目录约定 → manifest → capabilities → ui 模板 → 打包 → 安装启用 → 代理与配置 → 自检；其余插件文档按下钻状态矩阵使用 |
> | **看 / 改 UI 原型**（改界面前的可评审依据） | [`docs/prototypes/README.md`](prototypes/README.md) → [`tg-channel-content.html`](prototypes/tg-channel-content.html) + [`stream-ingest-card.html`](prototypes/stream-ingest-card.html) + [`taskbar-status-plugin.html`](prototypes/taskbar-status-plugin.html) 三份 HTML-in-Git 静态原型（唯一原型资产，浏览器直接打开）；每行元素都映射回代码 / 裁定 |
> | **HTML-in-Git 原型流程**（何时建 / 怎么评审 / 门禁） | [`docs/rules/prototype-flow.md`](rules/prototype-flow.md) —— UI 改动的评审闸门，与缺陷生命周期阶段映射 |
> | 看**文档该写哪些** / 全部文档清单 | [`docs/standards/design-doc-standard.md`](standards/design-doc-standard.md)（写作元标准：14 章矩阵 + 四类模板）→ [`docs/design/INDEX.md`](design/INDEX.md)（分类清单） |
>
> - 设计文档的分类清单与模块映射：[`docs/design/INDEX.md`](docs/design/INDEX.md)（`architecture / decisions / prd / specs` 四桶 = **归档维度**）。
> - 强制标准集中在 [`docs/standards/`](standards/)：[`design-doc-standard.md`](standards/design-doc-standard.md) 管「文档该写哪些」，[`module-spec.md`](standards/module-spec.md) 管单模块规格模板，[`toolbar-content-standard.md`](standards/toolbar-content-standard.md) 管「工具栏只放标题+输入框+固定按钮、功能/可变按钮归次级工具栏」（门禁 `scripts/check_toolbar_content.py`），[`verification-preconditions.md`](standards/verification-preconditions.md) 管「verify 入口先探端口/依赖，不可达只 SKIP+exit 0，环境就绪后的断言失败才 FAIL」，[`feature-contract/00-STANDARD.md`](standards/feature-contract/00-STANDARD.md) 管功能契约层（FCL：显示/动作/数据源/流程的机器可读真源 + 功能普查总账，实测分诊见 `feature-contract/ADAPTER-NOTES.md`）。
> - 缺陷索引在 git-bug（缺陷唯一事实来源）。
>
> **★ 四桶是「文件放哪」，功能设计书是「怎么查一个功能」**——2026-11-09 用户质询
> 「整理之后更乱了」后补上的检索维度，判据见 `design-doc-standard.md §0`。
> 下方 §三 的导读表是**历史快照**，不是检索入口；查功能请走 `INDEX.md §0`。
>
> **★ 格式 / 协议类规格**由 `docs/standards/` 横向标准承载，功能设计书只链过去、不复制字节表。
> **`.ohc` 核心裁定**：[`design/decisions/ohc-core-ruling-2026-11-09.md`](design/decisions/ohc-core-ruling-2026-11-09.md)
> —— 核心是**剧集合并播放 / 单集播放这个实现点**：去掉 ffmpeg 中间转码层的资源占用，把多个散列文件
> 统一管理成单文件、直接支持多集播放。
> **播放投递方案已由两轮实测定案**：[`design/decisions/playback-delivery-choice-2026-11-09.md`](design/decisions/playback-delivery-choice-2026-11-09.md)
> —— 选 **A′「`.ohc` 虚拟索引（manifest 指向已有集文件 + 字节偏移，不复制字节）+ 按集 Range 直投 + 原生 `<video src>` + `ended` 连播」**；
> 四条强制约束：每集片段可随机定位、逐集实际探测视频/音频可解性并给不可解集降级、不建物理字节副本、`error` 兜底跳过。
> 备选 B 为同一索引派生 fMP4 分片视图（MSE / m3u8 连续时间轴，须预先 `endOfStream()`）；现状 `/stream` live 转码淘汰。
> 依据：Edge / Chrome 双内核 22 组用例 + 三轮复测（该档 §2 六个硬事实、§3 三方案对比）＋ 第二轮补测
> （§7 不可解格式 / 音轨跨内核分歧 / 解码器切换损耗 / 空间占用：物理拼接 +100% 磁盘 vs 虚拟索引 +0.0093%）。
> 上一轮 [`ohc-carrier-redesign-2026-11-09.md`](design/decisions/ohc-carrier-redesign-2026-11-09.md)
> 因把「`<video src>` 入口限制」误当作「浏览器播放核心能力」、并据此禁 MSE/HLS，**已整体撤回**（`superseded`）；
> 其 §8 任务表、§12 三项待拍板全部作废。[`standards/ohc-format.md`](standards/ohc-format.md) 是 `.ohc`
> **实质规格（格式定义 + 读取方式 + 格式）的唯一真源**（已 `decided`）；[`design/specs/feature-ohc.md`](design/specs/feature-ohc.md)
> 是端到端检索主线（已 `decided`）。查「`.ohc` 设计在哪」从 `INDEX.md §0` 起，**改代码前先对齐 `ohc-format.md`**。
>
> **已接入 `AGENTS.md §0`**（2026-11-09 用户授权全量整理）：新会话会自动触达本入口。

---

## 一、新会话开工必读（4 份，按序）

| # | 文档 | 作用 |
|---|---|---|
| 1 | `AGENTS.md` | 协作约定（提交格式、分支铁律、代码约束、目录归属、门禁） |
| 2 | **`docs/README.md`**（本文件） | 文档地图 —— 不读它就会重判已有结论 |
| 3 | `docs/rules/decision-spec.md` | 待拍板项的强制结构（六段 + 9 条） |
| 4 | `docs/rules/bug-registry.md` | 缺陷登记规格 + 索引行规格 + 门禁行为 |

> 缺陷索引不在仓内：git-bug 是缺陷唯一事实来源，操作手册见 `docs/rules/gitbug-ops.md`。

> ✅ **本入口已接入 `AGENTS.md §0`**（2026-11-09 授权），新会话会自动加载本索引。

---

## 二、状态列怎么读

| 值 | 含义 |
|---|---|
| `draft` | 有 front-matter 且标为 draft，或**尚未裁定** |
| `decided` | 已拍板，未落地 |
| `implemented` | 已落地（`landed-in` 应给出 commit 或代码位置） |
| `superseded` | 已被后续文档取代（`superseded-by` 指新文档） |
| **`未标注`** | **该文档没有状态字段** —— 既不能视为生效，也不能视为作废。**用前必须人工核实** |

> 全量扫描实测（2026-09-29 起，2026-11-09 复核）：60+ 篇设计文档中，多数**仍无 `status:` 字段**，
> 不能视为生效也不能视为作废，用前必须翻正文核实结论是否被后续文档取代（见 `docs/design/INDEX.md` §二）。
> **这不是本文件的缺陷，是文档缺元数据的现状** —— 补标需逐篇核实，不许猜。

---

## 三、设计文档（`docs/design/`，59 篇，已按类型重归档）

> **2026-11-09 重归档**：原 `docs/design/` 平铺 59 篇按类型移入
> `architecture/`（架构/模型/契约）、`decisions/`（评估/裁定/提案）、`prd/`（需求）、
> `specs/`（现行模块规格）四个子目录，分类规则与完整清单见
> [`docs/design/INDEX.md`](docs/design/INDEX.md)。下方 §3.1–§3.11 的「一句话说明」保留为
> 各文档的导读；**权威的功能/模块 → 文档映射以 `INDEX.md §0 / §一` 为准**。
>
> **★ 本节是历史导读表，不是检索入口**（2026-11-09 定位修正）：查一个功能请走
> [`INDEX.md §0`](design/INDEX.md) → `specs/feature-<域>.md`。本节表格内的**路径相对 `docs/design/`**
> （已从重归档后的裸文件名补齐分桶前缀，共 44 处）；状态列是历史快照，用前按 `INDEX.md §二` 核实。

### 3.1 媒体库 · 剧集内页（**改这里之前必读**）

| 文档 | 主题 | 日期 | 状态 |
|---|---|---|---|
| `decisions/media-episode-image-handover-2026-09-28.md` | **当前剧集内页形态的规范真源**（左右主从 + 跑马灯 + 标题单行） | 09-28 | 未标注 |
| `decisions/media-library-layout-design-2026-09-28.md` | 媒体库整体布局设计 | 09-28 | 未标注 |
| `prd/media-library-layout-prd-2026-09-28.md` | 媒体库布局 PRD | 09-28 | 未标注 |
| `prd/media-library-management-prd-2026-09-22.md` | 媒体库管理 PRD | 09-22 | 未标注 |
| `decisions/episode-multi-source-design-2026-09-22.md` | 单集多视频源（多版本/主次/选主/归并）**未落地** | 09-22 | draft |
| `architecture/episode-segment-model-2026-09-29.md` | 一集 = N 个顺序片段（新需求，待裁定） | 09-29 | draft |
| `decisions/episode-internal-ia.md` | 剧集内页信息架构 PRD（问题池 + 分层） | 09-29 | 未标注 |
| `decisions/episode-internal-ia-v2-2026-09-29.md` | 剧集内页增量 PRD v2（左栏封面编辑 + 右栏主次重排；**冲突处以 v2 为准**） | 09-29 | 未标注 |
| `decisions/episode-cover-and-layout-2026-09-29.md` | 剧集封面替换 + 内页布局收敛增量设计（上游 = ia-v2；§6 待明确 X1–X3） | 09-29 | draft |
| `architecture/episode-binding-model-decision-2026-09-29.md` | 挂载模型重估：选「新增独立表」是否在堆债务（回答 segment-model §2.3 的 A） | 09-29 | 未标注 |
| `decisions/episode-source-and-library-ux-2026-09-29.md` | 来源区语义收敛 + 卡片可读性 + 选集器 N+更多 + 跳过片头（含 D1–D3 待拍板） | 09-29 | draft |

### 3.2 TG · 来源域

| 文档 | 主题 | 日期 | 状态 |
|---|---|---|---|
| `decisions/tg-media-ux-confusion-assessment-2026-09-22.md` | TG 媒体 UX 混乱评估（症状清单） | 09-22 | 未标注 |
| `decisions/tg-media-confusion-assessment-handover-2026-09-22.md` | 同上，交接版 | 09-22 | 未标注 |
| `decisions/tg-ux-assessment-summary.md` | TG UX 评估汇总 | — | 未标注 |
| `prd/tg-ux-requirements.md` | TG UX 需求 | — | 未标注 |
| `decisions/tg-ux-tech-assessment.md` | TG UX 技术评估 | — | 未标注 |
| `decisions/tg-ux-implementation-plan.md` | TG UX 实施计划 | — | 未标注 |
| `architecture/telegram-cache-storage-redesign.md` | TG 缓存存储重设计 | — | 未标注 |
| `decisions/ingest-pipeline-boundary-2026-10-17.md` | **入库流水线归位 + 插件宿主落地**（模块边界锁定；TG 面板专业划分；IPB-P1~P4 分期） | 10-17 | draft |

### 3.3 存储 · 数据

| 文档 | 主题 | 日期 | 状态 |
|---|---|---|---|
| `architecture/blob-store-design.md` | blob 存储设计 | — | 未标注 |
| `architecture/store-db-split-design-2026-09-29.md` | store.db 拆分设计 | 09-29 | 未标注 |
| `architecture/byte-ownership-amendment-2026-09-24.md` | 字节归属修正 | 09-24 | 未标注 |
| `architecture/cache-root-unification-2026-09-28.md` | 缓存根统一 | 09-28 | 未标注 |

### 3.4 入库 · 播放 · 部署

| 文档 | 主题 | 日期 | 状态 |
|---|---|---|---|
| `architecture/play-to-ingest-design.md` | 播放转入库设计 | — | 未标注 |
| `decisions/ingest-pipeline-assessment.md` | 入库流水线评估 | — | 未标注 |
| `decisions/ingest-pipeline-redesign-assessment.md` | 入库流水线重设计评估 | — | 未标注 |
| `architecture/media-service-deployment-decision-2026-09-28.md` | 媒体服务部署决策 | 09-28 | 未标注 |

### 3.5 其他

| 文档 | 主题 | 日期 | 状态 |
|---|---|---|---|
| `decisions/bittorrent-extension-assessment-2026-09-29.md` | BT 扩展评估（对应 BUG-174） | 09-29 | 未标注 |
| `decisions/ROUND9-DESIGN-EVAL.md` | 第 9 轮设计评估 | — | 未标注 |
| `decisions/ee-export-p6-2026-09-25.md` | EE 导出 P6 | 09-25 | 未标注 |

### 3.6 产品方向 · 依赖组件（**本节列格式 = `docs/rules/doc-first.md` §1.2 模板**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `decisions/product-direction-and-ffmpeg-2026-10-09.md` | governance | docs | draft | 2026-10-09 | 否 | 无（任务表 `PD-T01`~`PD-T05` 均未开工，见该文 §4.2；`decided-by: —`） |

> **本节与 §3.1~§3.5 的列不同是刻意的**：§3.1~§3.5（30 行）是补标前建的旧表（4 列，`主题` 列写的是自由描述），
> 尚未授权统一；**自 2026-10-09 起，本文所有新建/新改的表（§3.6、§四、§六）一律用 `doc-first.md` §1.2 的 7 列模板**
> （`主题`/`模块` 取 §1.1 的受控枚举）。存量 §3.1~§3.5 待 `doc-first.md` §7 的补标授权后一次性统一
> （避免一次改动 30 行引发与并行会话的冲突）。
>
> 本节现有文档一句话说明：
> - `decisions/product-direction-and-ffmpeg-2026-10-09.md` —— 产品主体重定位评估 + ffmpeg 组件化（安装/设置/提供服务）+ **可执行任务表 §4.2（`PD-T01`~`PD-T05`）** + 里程碑 M0–M4；含 3 条待拍板。

### 3.7 播放投递 · 性能架构（**改播放路径之前必读**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `architecture/playback-delivery-optimal-2026-10-13.md` | delivery | engine+shell | draft | 2026-10-13 | 否 | 无（任务表 `PBD-T01`~`PBD-T05` 均未开工，见该文 §5；`decided-by: —`） |

> 一句话说明：`architecture/playback-delivery-optimal-2026-10-13.md` —— 以本机实测（投递 TTFB/吞吐、编码吞吐、源编码分布、刷新率）
> 定位「全都卡」的结构性根因：**编码被放在了播放路径上**；提出「直解优先 + 编码类别闸门 + 帧率保真 + 原生倍速」的最优形态，
> 含可反向证伪的 A/B（PB-P1~P5）与 2 条待拍板。**与 BUG-230 的关系见其 §2.3（补前提，不改写旧结论）。**

### 3.8 引擎 · 锁 / 线程 / ffmpeg 插件化设置（**改引擎并发或 ffmpeg 配置之前必读**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `architecture/engine-lock-thread-ffmpeg-2026-10-13.md` | delivery | engine+shell | draft | 2026-10-13 | 部分 | 部分（**`ELT-T01` / `ELT-T03` 已于 2026-10-13 实施并实测**，见 `BUG-293`；`ELT-T02` / `T04`~`T07` 未开工，见该文 §5） |

> 一句话说明：`architecture/engine-lock-thread-ffmpeg-2026-10-13.md` —— 用户 2026-10-13 点名三条（**锁 / 线程（像 TG 一样不卡线程）/ ffmpeg 插件化设置**）
> 的现状实测与规格：①两处真实锁缺陷（单飞表 `.expect("poisoned")` ⇒ 一处 panic 让**全部播放**请求 panic；`peer_cache` 锁跨网络 `.await`）；
> ②**先纠正「我们卡的不是线程」**（转码是子进程，卡的是**任务模型**：编码器在播放路径上 + 消费者阻塞反压死锁生产者，见 `BUG-293`）；
> ③ffmpeg **能力探测与硬解默认开启已实现**（PD-T06），缺的是**可设置**（UI / 持久化 / 显式后端 / 缓存可失效）。
> 含判据 `EL-P1`~`EL-P7`；**无新增待拍板** —— 用户已给方向（「插件模式 / 参数经设置 / 硬解可选 / 默认开启」），
> 依 `decision-spec.md` §四「目的已定 ⇒ 结论已定」不得回抛；§6 记「用户已定 + 工程师自决」，
> 唯一触及既有裁定（BUG-230 stream-first）的议题**指向** `architecture/playback-delivery-optimal-2026-10-13.md` §6，不另开。

### 3.9 入库流水线 · 事实层（**改入库状态/进度/补档之前必读**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `architecture/ingest-fact-layer-2026-10-13.md` | tg | engine+shell | draft | 2026-10-13 | 否 | 无（任务表 `IFL-T01`~`IFL-T07` 均未开工，见该文 §4；`decided-by: —`） |

> 一句话说明：`architecture/ingest-fact-layer-2026-10-13.md` —— 把用户 2026-10-13 的抱怨
> （**找不到下载中 / 命名 10 个入 2 个说完成 / 后续 N 个丢失状态 / 媒体库和 TG 整体逻辑混乱**）收成**一处**判断：
> **入库流水线缺的不是「状态」而是「事实」**（`total`/`done`/`error` 三个标量 + 一个裸 id 数组，
> 混了「缓存命中 / 图片不落盘 / 真下载」三种语义）。给出**一处增量**：**只读派生事实层**
> （`cache_task_items` + `series_declaration_gap` + 派生排序常量），
> **不新建表、不改状态机、不改 `CACHE_TASK_ACTIVE_STATES`**；含 `IFL-T01`~`IFL-T07` 任务表、
> 12 条可反向证伪判据、15 条红线。对应缺陷 `BUG-294` / `BUG-295` / `BUG-296`，
> 取证工具 `scripts/ingest_forensics.py`（A~I 九节）。**与 `decisions/ingest-pipeline-redesign-assessment.md`
> 的 `asset_state`（资产侧）互补不重叠**（见其 §7）。
>
> **同日修正（勘误）**：初版据 `total = 4` 推出「软件没有丢 8 个」，**已被用户纠正并撤回** ——
> 错因是拿应用自己的 `media_message` 当独立真值（被审系统的产物**结构上无法证伪丢失**）。
> 修正后新增 §2.5「状态词汇表 + 三个实测矛盾」（回应「整体逻辑混乱、基础使用无法流程」）、
> §3.1 两个新 state（`registered_unslotted` / `slotted_no_bytes`）、§3.5 媒体库侧出口、
> `IFL-T06`/`IFL-T07`、判据 9~12、红线 11~15。详见 `BUG-296.md` 的 `## 勘误`。

### 3.10 TG 源消息跳转（**改「在 TG 中查看」之前必读**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `decisions/tg-source-jump-2026-10-13.md` | tg | shell | draft | 2026-10-13 | 否 | 无（任务表 `TGJ-T01`~`TGJ-T04` 均未开工，见该文 §4；`decided-by: —`） |

> 一句话说明：`decisions/tg-source-jump-2026-10-13.md` —— 把用户 2026-10-13 报障
> （「**在 TG 中查看的实现有严重问题**，应**插件感知**：开启则应用内跳频道定位，未开启则**外部打开**」）
> 收成一处设计。取证：当前实现是**裸 `<a href target="_blank">`**（全仓仅 2 处，
> `SeriesDetail.tsx:1011-1022` / `:1052-1063`），而 `lib.rs` **无 `on_navigation`/`on_new_window`**
> ⇒ **桌面壳内没有可达通道**；外部打开**零新增权限**（`opener:default` 已含 `allow-open-url`）；
> 门控真源 = `store/selectors.ts::resolveTgFeatureReady`。设计 = **一处 store 增量**
> `pendingTgFocus`（与 `pendingMediaFocus` 同构）+ **一个判别式** `sourceJumpTarget`
> + 两个消费点（`SeriesDetail` 入口改 `<button>` / `TgPanel` 消费焦点）。
> 7 条可反向证伪判据、10 条红线。**是 `BUG-285` 的复报**（不新开号：285 的入口已落地但形态不成立）。

### 3.11 下载域显示统一（**改下载中列表/明细展开之前必读**）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `decisions/download-unification-assessment-2026-10-16.md` | download | engine+shell | decided | 2026-10-16 | 部分（DLU-T01~T03 随本批改动落地；T04 前端先行、后端另开档；T05/T06 未开工） | 见任务清单 DLU-T01~T06 |

> 一句话说明：`decisions/download-unification-assessment-2026-10-16.md` —— 把用户 2026-10-16
> 报障（「mock 测试和 TG 入库在下载中的显示完全不一样，违反统一设计逻辑；后续 BT
> 也需要多文件选择下载；TG 无法单独选择哪些我不要下载」）收成统一范式：
> **下载任务 = 任务组（1..N 条目）**（引擎单文件是 N=1 特例，BT 是 N 文件组），
> 行结构/明细入口（底部 Sheet）/按钮组三统一；条目三态（待下/已排除/已完成）；
> 后端缺口（orig-tg 无条目级排除标记与 total 重算）登记另开档。

### 3.12 三大模块开发现状与路线图（2026-11-26 新增，均只汇编不改真源）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `decisions/ohc-development-status-roadmap-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 无（维护档；四类状态见该档 §2，字节真源仍是 `standards/ohc-format.md §2–§4`） |
| `decisions/ohc-fast-insert-evaluation-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 无（评估档；补 + 修 + 一次做完方向已定，1000 集 2048 槽，C1–C3 具体值待确认，字节真源未改） |
| `decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 无（设计档；打包设置、界面、插件可选引擎与未安装降级、播放链路；不改产品代码） |
| `decisions/plugin-development-status-roadmap-2026-11-26.md` | governance | engine+shell | draft | 2026-11-26 | 否 | 无（维护档；作者入口仍是 `PLUGIN_DEV_GUIDE.md`，R 阶段真源是 `feature-plugins.md §11.5`） |
| `decisions/download-development-status-roadmap-2026-11-26.md` | download | engine+shell | draft | 2026-11-26 | 否 | 无（维护档；检索主线仍是 `specs/feature-download.md`，统一面仍 blocked 于 BUG-1186） |

> 三档统一结构：`§0` 速查 → `§1` 边界与维护约定 → `§2` 四类状态（已完成 / 待评估优化 / 待重构 / 计划未实现）→ `§3` 现状与问题 → `§4` 优化重构目标 → `§5` 未实现部分设计 → `§6` 计划与优先级 → 讨论节点台账 + 变更记录。
> 状态或结论变化时只改对应档 `§2`/`§6` 并追加变更记录；真源裁定变动先回写真源档，再同步本文，不复制规格内容。

---

## 四、规则（`docs/rules/`）

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `bug-flow-standard.md` | governance | docs | active | 2026-11-18 | 是 | BUG 处理八阶段职责标准（人读唯一入口；新增「梳理」闸门 + 用户 3 介入点） |
| `code-constraints.md` | governance | docs | 未标注 | — | 否 | 无 |
| `bug-registry.md` | governance | docs | 未标注 | — | 否 | 无 |
| `decision-spec.md` | governance | docs | 未标注 | — | 否 | 无 |
| `doc-first.md` | governance | docs | draft | 2026-09-29 | 否 | 无（`scripts/check-docs.py` 尚未创建，见该文 §8） |
| `gate-scope.md` | governance | docs | draft | 2026-10-09 | 否 | 工具侧已落地：`scripts/check-bugs.py` 的 `--changed` / `--base`（见该文 §3）；规则侧待主理人确认 |
| `test-matrix.md` | governance | engine | active | 2026-12-22 | 是 | `scripts/check-test-matrix.py` + `media.rs::ISOLATION_MATRIX`（90 格矩阵，七类变异自测） |
| `episode-delete-identity.md` | governance | engine | active | 2026-12-22 | 是 | `scripts/check-episode-delete-identity.py` + `media.rs::remove_episode`（读 id / 写 id 同身份，两类变异自测） |

---

## 五、顶层文档（`docs/*.md`，11 份）

> **身份界定（`design-doc-standard.md §3.6`）**：根级 `.md` **不属于四桶**，不受
> `check-docs.py::design_files()` 扫描，无 `status:` 元数据。**新文档一律禁止再放根级**；
> 现有文件只维护不新增，其导航作用逐步由功能设计书取代。
> 下表「身份」据各文件抬头核出，**未核实现行性的一律标待核实**，不得当成现行真源直接照做。

| 文档 | 主题 | 身份 / 处置 |
|---|---|---|
| `ACCEPTANCE.md` | 二进制强制自动化验收规范（2026-08-27 生效） | 现行规则（独立体系，不属四桶） |
| `GIT-SAFETY.md` | Git 安全铁律（2026-09-24 确立，机制级强制） | 现行规则（与 `AGENTS.md §2` 并行） |
| `MEDIA-DESIGN.md` | 媒体域最终设计（三模块分离） | ⚠️ **自称「单一真源」但无 `status:`**；与 `architecture/series-module-boundary.md` 等的关系**待核实**，用前勿直接照做 |
| `MEDIA-RULES.md` | 核心流水线定稿 TG → 缓存 → 媒体库 → 剧集 | ⚠️ 同上，自称「单一真源」，**待核实** |
| `TG_CHANNEL_AGGREGATOR_DESIGN.md` | TG 频道内容汇总设计草案（v0.1.4 accepted, 2026-09-15） | 历史设计（基线 commit `256e5a1`），**待核实**是否被 `decisions/tg-*` 取代 |
| `TG_MEDIA_LIFECYCLE_DESIGN.md` | 频道分组拉取 + 在线预览设计（v0.4.0） | 历史设计，**待核实** |
| `DESIGN_BRIEF.md` | Google Stitch 设计需求文档 | 历史草案：**写于 Wails(Go) 时代**，与现行 Tauri v2 双舱架构不符，不可作实现依据 |
| `DELIVERY_OVERVIEW.md` | 分类菜单功能交付概述 | 交付记录（单次） |
| `EVALUATION-2026-08-26.md` | 项目评估与整治方案（对标 orig-cms-ee） | 历史评估 |
| `overview.md` | 本轮交付：编辑器报错归因 + 门禁失效修复 | ⚠️ **是某一次交付的交付记录，不是文档地图**（历史误用为地图的成因之一） |

---

## 六、评审 · 事故

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据（commit / 代码位置） |
|---|---|---|---|---|---|---|
| `docs/review/media-tg-review-2026-09-22.md` | governance | docs | 未标注 | 2026-09-22 | 否 | 无 |
| `docs/review/pending-decisions-2026-09-22.md` | governance | docs | 未标注 | 2026-09-22 | 否 | 无（**早于 `doc-first.md`，缺 front-matter**） |
| `docs/review/product-direction-decisions-2026-10-09.md` | governance | docs | draft | 2026-10-09 | 否 | 无（D1/D2/D3 **三条均未裁定**，`decided-by: —`；阻塞 `PD-T03`/`PD-T04`/`PD-T05`） |
| `docs/incidents/INC-001-git-total-loss.md` | governance | docs | 未标注 | 2026-09-23 | 否 | 无（**事故取证档，不适用落地语义**） |

---

## 七、本文件的维护约定

- **不配门禁脚本，不加 CI job。** 理由：本仓已有 3 个 CI job，其中 `check-bugs.py`
  单项实测即需数十分钟；再加全量扫描型门禁会拖慢每一次提交，收益远小于成本。
  本索引的价值在「存在」而非「被强制校验」。
- **新建 `docs/design/*.md` 或 `docs/review/*.md` 时，两件事必须同时做**：
  ① 文件顶部写 `docs/rules/doc-first.md` §2.1 规定的**完整 front-matter**（不是只写 `status` 一行）；
  ② 在本文第三节（或第六节）按 **7 列模板**加一行，`状态` 取自该文件 front-matter、`已落地` 由 `status` 推出、
  `落地证据` 抄 `landed-in` 原文。**两处不一致即视为登记未完成。**
- **给存量文档补状态时，用 front-matter**，并把本表对应行的 `未标注` 换成真实值。
  补标只插 front-matter，**正文一字不改**；**疑义一律标 `draft`**
  （标一个不实的 `decided` 比不标更坏）。
- 本文件与 `docs/design/*` 的**双向一致性不做强制校验** —— 宁可索引偶尔滞后，
  也不要为了「索引永不漂移」而引入一个每次提交都跑的重量级门禁。

<!-- INDEX:BEGIN (generated by scripts/check-docs.py --fix; do not edit by hand) -->

机器索引（`--fix` 生成；人工章节见上文各节，本节不覆盖人工内容）。

| 文档 | 主题 | 模块 | 状态 | 日期 | 已落地 | 落地证据 |
|---|---|---|---|---|---|---|
| `docs/design/architecture/PATH-WIRE-CONTRACT.md` | governance | docs | draft | — | 否 | 无 |
| `docs/design/architecture/TG-BACKFILL.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/architecture/blob-store-design.md` | storage | docs | draft | — | 否 | 无 |
| `docs/design/architecture/byte-ownership-amendment-2026-09-24.md` | governance | docs | draft | 2026-09-24 | 否 | 无 |
| `docs/design/architecture/cache-delivery-status-evaluation.md` | media-library | engine+shell | decided | 2026-11-17 | 否 | docs/design/architecture/cache-delivery-status-evaluation.md（本文为字段契约真源） |
| `docs/design/architecture/cache-root-unification-2026-09-28.md` | storage | docs | draft | 2026-09-28 | 否 | 无 |
| `docs/design/architecture/content-type-and-cache-status.md` | media-library | engine+shell | decided | 2026-11-06 | 否 | download-engine/crates/orig-media/src/media.rs · routes.rs · tauri-shell/src/api/media.ts · tauri-shell/src/components/media/* |
| `docs/design/architecture/download-activity-api-contract-2026-10-22.md` | download | engine+shell | superseded | 2026-10-22 | 否 | docs/design/architecture/download-activity-api-contract-2026-10-22.md（本文档）；产品代码无改动（口径澄清，非缺陷修复） |
| `docs/design/architecture/engine-lock-thread-ffmpeg-2026-10-13.md` | delivery | engine+shell | draft | 2026-10-13 | 否 | 部分（**ELT-T01 / ELT-T03 已于 2026-10-13 实施并实测**，见 `BUG-293`；ELT-T02 / T04~T07 未开工） |
| `docs/design/architecture/episode-binding-model-decision-2026-09-29.md` | media-episode | engine+shell | draft | 2026-09-29 | 否 | 无 |
| `docs/design/architecture/episode-segment-model-2026-09-29.md` | media-episode | engine+shell | draft | 2026-09-29 | 否 | 无（本文不改动任何代码） |
| `docs/design/architecture/frontend-perf-modularization-2026-10-30.md` | governance | docs | draft | 2026-10-30 | 否 | 无 |
| `docs/design/architecture/ingest-fact-layer-2026-10-13.md` | tg | engine+shell | draft | 2026-10-13 | 否 | 无（`IFL-T01`~`IFL-T05` 均未开工；缺陷已登记 `BUG-294` / `BUG-295` / `BUG-296`） |
| `docs/design/architecture/media-service-deployment-decision-2026-09-28.md` | deployment | docs | draft | 2026-09-28 | 否 | 无 |
| `docs/design/architecture/play-to-ingest-design.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/architecture/playback-delivery-optimal-2026-10-13.md` | delivery | engine+shell | draft | 2026-10-13 | 否 | 无（本文为评估与方案，PBD-T01~PBD-T05 均未开工） |
| `docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md` | governance | docs | draft | 2026-10-30 | 否 | 无 |
| `docs/design/architecture/series-module-boundary.md` | media-episode | engine+shell | draft | — | 否 | 无 |
| `docs/design/architecture/storage-layout.md` | media-library | engine+shell | superseded | 2026-10-30 | 否 | organize.rs（BUG-311，已落地）；house_downloaded_bytes（方案 A 自动归仓，默认） |
| `docs/design/architecture/store-db-split-design-2026-09-29.md` | storage | docs | draft | 2026-09-29 | 否 | 无 |
| `docs/design/architecture/telegram-cache-storage-redesign.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/architecture/tg-ingest-flow-analysis.md` | tg | engine+shell | draft | 2026-11-18 | 否 | — |
| `docs/design/architecture/tg-plugin-decoupling-2026-10-30.md` | tg | engine+shell | draft | 2026-10-30 | 否 | 无 |
| `docs/design/architecture/three-download-modules-flow-analysis.md` | download | engine+shell | decided | 2026-11-25 | 否 | 本档（只梳理，不改产品代码） |
| `docs/design/decisions/ROUND9-DESIGN-EVAL.md` | governance | docs | draft | — | 否 | 无 |
| `docs/design/decisions/TG-FILTER-DOWNLOAD-EVAL.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/TG-GROUP-COVER.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/api-boundary-and-data-consistency-audit-2026-11-20.md` | governance | engine+shell | decided | 2026-11-20 | 否 | 评估档（本轮只读评估，不改代码；修复项分级列入 §5） |
| `docs/design/decisions/architecture-and-shell-standard-recheck-2026-12-08.md` | governance | engine+shell | draft | 2026-12-08 | 否 | 建档 BUG-1304 ~ BUG-1308；BUG-1306 组缺口撤档已实施并出 bin，动作条契约仍 OPEN |
| `docs/design/decisions/aria2-backend-and-cdn-accel-2026-11-14.md` | delivery | engine+shell | decided | 2026-11-14 | 否 | 引擎与后端产品代码未动（评估/施工契约）；前端 UI 缺陷由 BUG-993 / BUG-994 单独落地 |
| `docs/design/decisions/base-logic-contract-gate-2026-12-08.md` | media-library | engine+shell | decided | 2026-12-08 | 否 | BUG-1300 入库面动作契约 + cover_frame_index 全链 + 基础契约门禁（反向证伪 + 真栈 API/URL） |
| `docs/design/decisions/bin-acceptance-four-regressions-assessment-2026-12-22.md` | ux | shell | draft | 2026-12-22 | 否 | 无 |
| `docs/design/decisions/bittorrent-extension-assessment-2026-09-29.md` | download | docs | draft | 2026-09-29 | 否 | 无 |
| `docs/design/decisions/boot-gate-tg-nonblocking-2026-11-20.md` | tg | shell | decided | 2026-11-20 | 否 | tauri-shell/src/store/useStore.ts、tauri-shell/src/api/tg.ts、tauri-shell/verify/verify_bug1096_boot_gate_tg_timeout.cjs |
| `docs/design/decisions/boot-time-regression-analysis-2026-12-01.md` | governance | engine+shell | draft | 2026-12-01 | 否 | 无（本轮只做查证 + 方案，未改产品代码） |
| `docs/design/decisions/cdn-accel-plugin-2026-11-14.md` | governance | engine+shell | decided | 2026-11-14 | 否 | projects/orig-hub-cdn-accel 脚手架对齐（capabilities/resolver.json + plugin.toml + package.cjs + README，本轮）；hub 通用消费层 PluginRegistry::capabilities() 未落地（T02） |
| `docs/design/decisions/config-status-boundary-2026-12-03.md` | governance | engine+shell | decided | 2026-12-03 | 否 | 已建档（BUG-1252），未实施；不在 BUG-1251 ①②③ 范围 |
| `docs/design/decisions/dev-efficiency.md` | governance | docs | decided | 2026-11-06 | 否 | scripts/bin-update.py · scripts/dev-sandbox.py · scripts/dev_services.py · scripts/sync-sidecars.sh · docs/rules/dev-efficiency.md |
| `docs/design/decisions/download-development-status-roadmap-2026-11-26.md` | download | engine+shell | draft | 2026-11-26 | 否 | 无 |
| `docs/design/decisions/download-integrity-verification-2026-11-13.md` | download | engine+shell | decided | 2026-11-13 | 否 | 裁定档不落地；两条缺口已建 git-bug BUG-949，2026-11-16 用户裁定作废（见该 BUG 作废评论） |
| `docs/design/decisions/download-landing-decoupling-2026-11-13.md` | download | docs | draft | 2026-11-13 | 否 | 无 |
| `docs/design/decisions/download-unification-assessment-2026-10-16.md` | download | engine+shell | decided | 2026-10-16 | 否 | 前端统一部分随 BUG-316 段②后续改动落地（任务 DLU-T01~T04）；条目级排除后端能力待补（另开档） |
| `docs/design/decisions/download-unification-blocker-evaluation-2026-11-26.md` | download | engine+shell | draft | 2026-11-26 | 否 | 本档（评估与修复方案，不改产品代码） |
| `docs/design/decisions/download-unification-evaluation-2026-11-25.md` | download | — | superseded | 2026-11-25 | 否 | 本档（评估，不改产品代码） |
| `docs/design/decisions/ee-export-p6-2026-09-25.md` | governance | docs | draft | 2026-09-25 | 否 | 无 |
| `docs/design/decisions/empty-series-selfheal-gate-2026-12-07.md` | media-library | engine | decided | 2026-12-07 | 否 | 活库清理（44 剧集 / 24 死分集）+ 墓碑补齐 + 启动自愈字节闸 + 行为判据；dev 真栈验证四部复活剧集删除后不再出现 |
| `docs/design/decisions/episode-cover-and-layout-2026-09-29.md` | media-episode | shell | draft | 2026-09-29 | 否 | 无（本文不改动任何源码） |
| `docs/design/decisions/episode-delete-play-ingest-logic-chain-assessment-2026-12-22.md` | media-library | engine+shell | decided | 2026-12-22 | 否 | tauri-shell/src/domains/media/episodeSlot.ts；tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/components/media/SeriesDetail.tsx；docs/standards/feature-contract/examples/media-episode-slot.contract.json；tauri-shell/verify/verify_episode_slot_logic_chain.cjs |
| `docs/design/decisions/episode-frame-poster.md` | media-library | shell | decided | 2026-11-06 | 否 | tauri-shell/src/lib/seriesFrame.ts · tauri-shell/src/components/media/SeriesDetail.tsx |
| `docs/design/decisions/episode-internal-ia-v2-2026-09-29.md` | media-episode | engine+shell | draft | 2026-09-29 | 否 | 无 |
| `docs/design/decisions/episode-internal-ia.md` | media-episode | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/episode-multi-source-design-2026-09-22.md` | media-episode | engine+shell | draft | 2026-09-22 | 否 | 无（截至 2026-09-29 未落地：活的 `tauri-shell/src/components/media/SeriesDetail.tsx:542-593` 仍是两个裸按钮、无质量信息、无锁定态 —— 与本文 §5.1「改动后」形态完全不符。注：`EpisodeExpanded.tsx:153-196` 同形态，但它是**零 importer 的孤儿代码**，不能作为落地判据） |
| `docs/design/decisions/episode-source-and-library-ux-2026-09-29.md` | governance | shell | draft | 2026-09-29 | 否 | 无 |
| `docs/design/decisions/episode-source-preview-direct-assessment-2026-12-22.md` | media-episode | shell | decided | 2026-12-22 | 否 | tauri-shell/src/components/media/SeriesDetail.tsx；tauri-shell/verify/verify_episode_source_preview_direct.cjs；tauri-shell/verify/verify_bug1069_1071_media_detail.cjs；docs/standards/ui-entries.md；docs/standards/ui-entry-baseline.txt |
| `docs/design/decisions/failed-ingest-task-display-2026-12-16.md` | download | shell | decided | 2026-12-16 | 否 | BUG-1380 b4ce911 |
| `docs/design/decisions/files-managed-content-assessment-2026-12-21.md` | ux | engine+shell | superseded | 2026-12-21 | 否 | BUG-1389（files.rs 枚举/权限、FileListView/MediaLibraryPanel/ItemDetailDialog、verify_bug1389_files_managed_content.cjs、check-files-fixture-isolation.py） |
| `docs/design/decisions/files-managed-redesign-assessment-2026-12-21.md` | ux | engine+shell | implemented | 2026-12-21 | 是 | BUG-1389（3311b1be 评审档 / eb0f85e1 规则与 UI 门禁 / 17b1dc76 实现重写 / feb3ed68 判据重写；本轮陈旧判据对齐） |
| `docs/design/decisions/hevc-support-ruling-2026-11-19.md` | delivery | engine+shell | decided | 2026-11-19 | 否 | docs/design/specs/feature-playback.md；download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_bug978_playable_first_frame.cjs；tauri-shell/verify/verify_hevc_direct_capability.cjs |
| `docs/design/decisions/hub-ee-third-party-oauth-2026-12-21.md` | delivery | engine+shell | decided | 2026-12-21 | 否 | 方案已定稿；实现落点见 §3 两侧改动清单（EE 侧 orig-cms-ee 授权端点/后台设置页 + hub 侧 orig-hub 设置分区/授权面板/上传改造），待建 BUG 跟踪 |
| `docs/design/decisions/hub-studio-upload-plan-2026-12-16.md` | delivery | engine | decided | 2026-12-16 | 否 | BUG-1379：本期 G4 上传计划纯决策函数；G6 编排实现待用户授权 |
| `docs/design/decisions/ingest-and-bottom-taskbar-redesign-assessment-2026-12-21.md` | ux | engine+shell | superseded | 2026-12-21 | 否 | 无（本档只做设计与逐项对应，未改产品代码） |
| `docs/design/decisions/ingest-decision-tree-current-2026-11-21.md` | tg | engine+shell | decided | 2026-11-21 | 否 | "现状决策树档案；只描述代码当前行为，不改代码、不提修复、不做产品拍板" |
| `docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md` | tg | engine+shell | decided | 2026-11-25 | 否 | 评估/裁定档 + 2026-12-07 BUG-1288 用户选 A 后 T1–T5 落地（实现见 §9） |
| `docs/design/decisions/ingest-pipeline-assessment.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/ingest-pipeline-boundary-2026-10-17.md` | tg | engine+shell | draft | 2026-10-17 | 否 | 无（IPB-T01~T14 均未开工） |
| `docs/design/decisions/ingest-pipeline-redesign-assessment.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/log-first-forensics-six-issues-2026-11-21.md` | governance | engine+shell | decided | 2026-11-21 | 否 | 取证档（本轮先只做日志取证与根因锚定；修复项按 BUG 分条推进，逐条写「已修+证据 / 未修+原因」） |
| `docs/design/decisions/m15-five-reports-2026-12-02.md` | ux | shell | decided | 2026-12-02 | 否 | tauri-shell/src/shell/MainLayout.tsx,tauri-shell/src/components/ui/badge.tsx,tauri-shell/src/domains/download/TaskRow.tsx,tauri-shell/src/components/tg/TgCredentialPanel.tsx,tauri-shell/src/components/TgFilterPanel.tsx,tauri-shell/src/components/MediaLibraryPanel.tsx |
| `docs/design/decisions/media-episode-image-handover-2026-09-28.md` | media-episode | engine+shell | draft | 2026-09-28 | 否 | 无 |
| `docs/design/decisions/media-library-layout-design-2026-09-28.md` | media-library | engine+shell | draft | 2026-09-28 | 否 | 无 |
| `docs/design/decisions/media-preview-quality-and-background-jobs-2026-12-08.md` | media-library | engine+shell | decided | 2026-12-08 | 否 | BUG-1302；媒体库预览图质量配置 / 播放区间雪碧图浏览 / 浏览图优先生成 / 后台任务列表 |
| `docs/design/decisions/media-special-videos-design-2026-10-31.md` | governance | docs | draft | 2026-10-31 | 否 | 无 |
| `docs/design/decisions/monitor-counter-disk-io-and-poster-forensics-2026-12-07.md` | governance | engine+shell | decided | 2026-12-07 | 否 | 取证档 + §4.1（P1 已按用户裁定 A 落地到 BUG-1292：`stat_from_at` 双游标 + `POST /api/tg/monitor/stat-reset` + 节头「重新统计」+ 判据 10/10、teeth 6/6）；P2 方向已定、参数待确认；P3 归 BUG-1268/1240 |
| `docs/design/decisions/nine-point-ux-and-logic-ruling-2026-11-20.md` | ux | shell | decided | 2026-11-20 | 否 | 2026-11-21 复审撤回「全部 9 点已落地」——M2/M3 可证落地；M1/M5 卡片布局最初「源码已改但用户端旧插件未重装」，已于同日 BUG-1130 重装 v0.2.1 到用户端并对齐过期规格（待 GUI 终验）；M4/M6/M7 需 CDP 真渲染复核；M8 防新增只堵精确同名，存量 11 条未并、标题变体未覆盖，属未修复。详见 §8。 |
| `docs/design/decisions/ohc-binary-layout-ruling-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 规格已落入 docs/standards/ohc-format.md §2–§4；M12/M13 已改为自包含多视频容器（完整可播 payload 必在 .ohc 内，音视频格式字段在 80 B 记录里，不存标题/来源/路径）；代码未实现 |
| `docs/design/decisions/ohc-capability-evaluation-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 本档（需求评估，不改产品代码） |
| `docs/design/decisions/ohc-carrier-redesign-2026-11-09.md` | delivery | engine+shell | superseded | 2026-11-09 | 否 | 无（本档已撤回；未落地、也不得落地） |
| `docs/design/decisions/ohc-core-ruling-2026-11-09.md` | delivery | engine+shell | decided | 2026-11-09 | 否 | docs/standards/ohc-format.md（字节契约）；docs/design/specs/feature-ohc.md（检索主线）；2026-11-27 schema=3 主链落地于 orig-media/src/ohc.rs 与 routes.rs |
| `docs/design/decisions/ohc-design-freeze-review-2026-11-27.md` | delivery | engine+shell | draft | 2026-11-27 | 否 | 本文；三处检索主线互斥与一处 A′ 覆盖注已同步修正；产品代码未改 |
| `docs/design/decisions/ohc-development-status-roadmap-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 无 |
| `docs/design/decisions/ohc-fast-insert-evaluation-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 本档（可行性/难度/必要性/替换与容量评估；不改产品代码，不改已 decided 的字节规格） |
| `docs/design/decisions/ohc-four-issue-root-cause-forensics-2026-12-07.md` | delivery | engine+shell | decided | 2026-12-07 | 否 | 取证档（本轮只定位四条根因、按查重结果决定建号/追加，不补丁、不选边；修复逐条走规格先行 + 判据先行 + 反向证伪） |
| `docs/design/decisions/ohc-packaging-ui-and-plugin-integration-design-2026-11-26.md` | delivery | engine+shell | draft | 2026-11-26 | 否 | 本文（打包配置 / 界面 / 插件集成的设计提案；不改产品代码，不改字节真源） |
| `docs/design/decisions/ohc-visible-layer-recovery-2026-11-30.md` | delivery | engine+shell | decided | 2026-11-30 | 否 | 本文定方案；产品代码落地见各 BUG 的提交锚点 |
| `docs/design/decisions/pipeline-e2e-audit-2026-11-21.md` | ux | engine+shell | superseded | 2026-11-21 | 否 | 真库取证事实保留；修复方案与拍板项已撤回，不再作为执行依据 |
| `docs/design/decisions/playback-compat-machine-probe-2026-11-19.md` | delivery | shell | decided | 2026-11-19 | 否 | docs/design/specs/feature-playback.md §6.2；tauri-shell/src/lib/playbackCompat.ts；tauri-shell/src/components/PlaybackCompatStatus.tsx；tauri-shell/src/components/SettingsPanel.tsx；tauri-shell/src/components/MediaLibraryPanel.tsx（一次性提醒，无媒体库 UI）；tauri-shell/public/samples/compat/ |
| `docs/design/decisions/playback-delivery-choice-2026-11-09.md` | delivery | engine+shell | decided | 2026-11-09 | 否 | 裁定档不落地；A′ 虚拟索引结论已承接于 docs/standards/ohc-format.md §2–§4 与 docs/design/specs/feature-ohc.md；实测数据在 .workbuddy-ai/probe-ohc/（gitignored） |
| `docs/design/decisions/plugin-development-status-roadmap-2026-11-26.md` | governance | engine+shell | draft | 2026-11-26 | 否 | 无 |
| `docs/design/decisions/plugin-lifecycle-full-assessment-2026-11-23.md` | governance | engine+shell | draft | 2026-11-23 | 否 | 无（本轮只出文档） |
| `docs/design/decisions/plugin-page-template-and-transcode-redesign-2026-11-08.md` | ux | shell | draft | 2026-11-08 | 否 | 无（评估与计划待拍板；未改产品代码） |
| `docs/design/decisions/plugin-system-roadmap-2026-10-29.md` | — | — | draft | 2026-10-29 | 否 | 无 |
| `docs/design/decisions/plugin-usable-catalog-2026-11-19.md` | governance | engine+shell | decided | 2026-11-19 | 否 | download-engine/crates/orig-daemon/src/{state.rs,plugins.rs,routes.rs,main.rs}、tauri-shell/src/shell/pluginNav.ts、tauri-shell/src/components/SettingsPanel.tsx；2 个 GitHub 仓库 origadmin/orig-hub-plugin-{cdn-accel,stream-ingest} |
| `docs/design/decisions/process-lifecycle-containerization-assessment-2026-12-05.md` | deployment | engine+shell | draft | 2026-12-05 | 否 | 未落地（决策档；改代码前须先由用户裁定方向） |
| `docs/design/decisions/product-direction-and-ffmpeg-2026-10-09.md` | governance | docs | draft | 2026-10-09 | 否 | D3 取证见 `docs/review/shared-d3-forensics-2026-10-11.md`（本文为评估与计划；PD-T01~PD-T06 均未开工） |
| `docs/design/decisions/regression-freeze-expansion-2026-12-04.md` | governance | engine+shell | draft | 2026-12-04 | 否 | BUG-1265 复报证据 + BUG-1268/1269/1270 建档；代码未动 |
| `docs/design/decisions/remaining-bugs-plan-2026-11-27.md` | governance | docs | draft | 2026-11-27 | 否 | 无 |
| `docs/design/decisions/series-detail-ia-revision-proposal-2026-10-29.md` | media-episode | engine+shell | draft | 2026-10-29 | 否 | 无 |
| `docs/design/decisions/share-core-boundary-2026-11-16.md` | governance | engine+shell | decided | 2026-11-16 | 否 | docs/design/specs/feature-share.md §1（不做什么 / 边界硬约束） |
| `docs/design/decisions/sprite-frame-clarity-2026-12-08.md` | media-library | engine+shell | decided | 2026-12-08 | 否 | BUG-1301；单格背景百分比映射 + 单格长边 384 + JPEG 高质量编码 + SPRITE_REV v4 |
| `docs/design/decisions/startup-flow-assessment-2026-12-19.md` | governance | engine+shell | draft | 2026-12-19 | 否 | 无（本次只做评审与方案，不改启动链代码） |
| `docs/design/decisions/startup-slowness-deep-dive-assessment-2026-12-19.md` | governance | engine+shell | implemented | 2026-12-19 | 是 | download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_startup_migration_gate.cjs；tauri-shell/verify/MANIFEST.md；docs/design/specs/boot-stage-timing.md |
| `docs/design/decisions/stream-ingest-plugin-2026-11-19.md` | governance | engine+shell | decided | 2026-11-19 | 否 | projects/orig-hub-stream-ingest（独立插件项目）；hub 侧零改动（复用 `/api/media/ohc`、`/ohc/meta`、`/ohc/segment` 与声明式 `PluginPage`） |
| `docs/design/decisions/studio-upload-decouple-from-export-2026-12-23.md` | delivery | engine+shell | decided | 2026-12-23 | 否 | BUG-1401（039c1f7）：上传直连媒体库字节，导出退为独立「导出到本地」，待实施 |
| `docs/design/decisions/studio-upload-orchestration-2026-12-16.md` | delivery | engine+shell | decided | 2026-12-16 | 否 | BUG-1379（7c86f7e）G6 |
| `docs/design/decisions/tag-filter-back-lock-assessment-2026-12-22.md` | media-library | shell | decided | 2026-12-22 | 否 | tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/shell/FilesGlobalSearch.tsx；tauri-shell/verify/verify_bug1392_tag_filter_back.cjs |
| `docs/design/decisions/taskbar-prototype-gate-ng-assessment-2026-12-21.md` | ux | shell | decided | 2026-12-21 | 否 | 原型资产 docs/prototypes/taskbar-status-plugin.html（用户已确认，作为任务栏唯一目标态） |
| `docs/design/decisions/taskbar-requirements-assessment-2026-12-21.md` | ux | engine+shell | implemented | 2026-12-21 | 是 | commit A 方案实施；docs/design/specs/taskbar.md；docs/standards/taskbar-slots.json（10 槽，与 status-slots.json 的 1:1 替换语义分离）；feature-contract/examples/taskbar.contract.json；tauri-shell/verify/verify_taskbar_slots.cjs + verify_taskbar_slots_live.cjs |
| `docs/design/decisions/tg-card-meta-layout-assessment-2026-12-19.md` | ux | shell | implemented | 2026-12-19 | 是 | d7ae42fe（布局根治 + 判据重写）；FCL 布局契约与多人评审规则见 3daf901f；bin e9a8d1fc 已交付，用户双击验证 config/health/tg_health 全 200（CONFIRM §六十九） |
| `docs/design/decisions/tg-clean-source-preference-design-2026-12-11.md` | tg | engine+shell | decided | 2026-12-11 | 否 | 本档与移交档；落地代码由单一 BUG 承载（规格先行、判据同批） |
| `docs/design/decisions/tg-clean-source-preference-handoff-2026-12-11.md` | tg | engine+shell | decided | 2026-12-11 | 否 | 设计档 + 移交档；落地代码由单一 BUG 承载，规格先行、判据同批 |
| `docs/design/decisions/tg-core-action-and-image-basics-2026-11-24.md` | tg | shell | decided | 2026-11-24 | 否 | tauri-shell/src/components/tg/TgCardSpec.tsx（viewMedia/primaryAction）、tauri-shell/src/components/tg/TgMediaCard.tsx（onMediaActivate/primaryAction）、tauri-shell/src/components/TgPanel.tsx（入库主位/相册单层网格/服务消息弱化）、docs/rules/tg-card-standard.md §5、tauri-shell/verify/verify_tg_card_standard.cjs（+2 牙） |
| `docs/design/decisions/tg-data-flow-and-monitor-assessment-2026-12-03.md` | tg | engine+shell | decided | 2026-12-03 | 否 | 已实施（BUG-1251 ①②③；判据 verify_bug1251_tg_data_flow.cjs） |
| `docs/design/decisions/tg-db-capability-and-plugin-security-review-2026-11-26.md` | tg | engine+shell | draft | 2026-11-26 | 否 | 无（本轮只出文档） |
| `docs/design/decisions/tg-episode-bar-ghost-scrollbar-assessment-2026-12-22.md` | tg | shell | decided | 2026-12-22 | 否 | tauri-shell/verify/verify_bug1387_tg_panel_capacity.cjs；docs/design/specs/feature-tg.md；bin/orig-hub.exe |
| `docs/design/decisions/tg-episode-bar-width-assessment-2026-12-21.md` | tg | shell | decided | 2026-12-21 | 否 | tauri-shell/src/components/TgFilterPanel.tsx；tauri-shell/verify/verify_bug1387_tg_panel_capacity.cjs；docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json |
| `docs/design/decisions/tg-filter-count-source-assessment-2026-12-22.md` | tg | shell | decided | 2026-12-22 | 否 | docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json；tauri-shell/src/domains/tg/filterCounts.ts；tauri-shell/src/components/TgFilterPanel.tsx；tauri-shell/src/i18n/locales/{zh-CN,en-US}.json；tauri-shell/verify/verify_tg_filter_count_source.cjs；tauri-shell/verify/verify_tg_filter_count_source_live.cjs |
| `docs/design/decisions/tg-filter-precise-filter-evaluation-2026-11-26.md` | tg | engine+shell | draft | 2026-11-26 | 否 | 本档（问题评估与方案对比，不改产品代码） |
| `docs/design/decisions/tg-five-issue-root-cause-forensics-2026-12-07.md` | tg | engine+shell | decided | 2026-12-07 | 否 | 取证档（本轮只定位五条根因并建 BUG-1284~1288，不补丁、不选边；修复逐条走规格先行 + 判据） |
| `docs/design/decisions/tg-ingest-surface-unification-2026-11-03.md` | tg | engine+shell | draft | 2026-11-03 | 否 | 无 |
| `docs/design/decisions/tg-ingest-watermark-ui-unification-2026-12-15.md` | ux | shell | decided | 2026-12-15 | 否 | 代码位置（见 §5：TgPanel.tsx / TgMediaCard.tsx / domains/tg/ingestActionSelection.ts / components/tg/TgWatermarkProbe.tsx） |
| `docs/design/decisions/tg-media-confusion-assessment-handover-2026-09-22.md` | tg | engine+shell | draft | 2026-09-22 | 否 | 无 |
| `docs/design/decisions/tg-media-unified-style-2026-11-03.md` | tg | engine+shell | draft | 2026-11-03 | 否 | 无 |
| `docs/design/decisions/tg-media-ux-confusion-assessment-2026-09-22.md` | tg | engine+shell | draft | 2026-09-22 | 否 | 无 |
| `docs/design/decisions/tg-plugin-parity-assessment-2026-12-03.md` | tg | engine+shell | draft | 2026-12-03 | 否 | — |
| `docs/design/decisions/tg-plugin-reference-assessment-2026-12-01.md` | governance | engine+shell | draft | 2026-12-01 | 否 | 无（本轮只做查证 + 评估 + 完整方案，未改产品代码） |
| `docs/design/decisions/tg-plugin-reference-migration-correction-2026-11-19.md` | governance | engine+shell | decided | 2026-11-19 | 否 | docs/design/decisions/module-restructure-2026-10-13/08-plugin-architecture.md；BUG-1095 |
| `docs/design/decisions/tg-plugin-reference-migration-plan-2026-11-19.md` | governance | engine+shell | draft | 2026-11-19 | 否 | 待落地：orig-daemon plugins/routes/state、shell TemplateRenderer/PluginPage/api/daemon、orig-tg 适配层 |
| `docs/design/decisions/tg-pre-download-media-inspection-2026-12-08.md` | tg | engine+shell | draft | 2026-12-08 | 否 | 本档（方案评估，不改产品代码） |
| `docs/design/decisions/tg-precheck-filter-numbering-assessment-2026-12-21.md` | tg | engine+shell | decided | 2026-12-21 | 否 | docs/design/specs/feature-tg-precheck.md；docs/standards/feature-contract/examples/tg-filter.contract.json；docs/standards/feature-contract/examples/tg-ingest.contract.json；tauri-shell/src/domains/tg/filterMedia.ts；tauri-shell/src/components/TgFilterPanel.tsx |
| `docs/design/decisions/tg-rescan-refresh-consolidation-2026-12-16.md` | tg | shell | decided | 2026-12-16 | 否 | BUG-1364 / M37：顶部刷新补订阅列表重扫，删节头「重新扫描订阅」，收藏上移到该按钮位 |
| `docs/design/decisions/tg-saved-link-deep-ingest-forensics-2026-12-08.md` | tg | engine+shell | decided | 2026-12-08 | 否 | BUG-1269 证据追加 + 方案裁定「一步到位优先，触发明确失败条件才折中」；代码按 Full 方案开工 |
| `docs/design/decisions/tg-saved-shortcut-layout-reassessment-2026-12-16.md` | tg | shell | decided | 2026-12-16 | 否 | BUG-1364 / M36：收藏由订阅分组末行改为左栏第二区节头下方独立常驻行；A 方案已实施 |
| `docs/design/decisions/tg-secondary-menu-2026-10-20.md` | tg | shell | draft | 2026-10-20 | 否 | TGM-01 起分批实施（每批一个 BUG 范围内验收，BUG-331 纪律） |
| `docs/design/decisions/tg-source-jump-2026-10-13.md` | tg | shell | draft | 2026-10-13 | 否 | 无（`TGJ-T01`~`TGJ-T04` 均未开工） |
| `docs/design/decisions/tg-ux-assessment-summary.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/tg-ux-implementation-plan.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/tg-ux-tech-assessment.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/decisions/tg-workbench-layout-regression-ng-assessment-2026-12-21.md` | tg | shell | decided | 2026-12-21 | 否 | tauri-shell/src/domains/tg/filterCounts.ts；tauri-shell/verify/verify_tg_filter_count_source.cjs；docs/design/specs/feature-tg.md；docs/standards/feature-contract/examples/tg-filter.contract.json |
| `docs/design/decisions/transcode-conversion-redesign-2026-11-03.md` | governance | docs | draft | 2026-11-03 | 否 | 无 |
| `docs/design/decisions/transcode-jobs-boundary-review-2026-11-03.md` | governance | docs | draft | 2026-11-03 | 否 | 无 |
| `docs/design/decisions/unified-format-retention-2026-11-08.md` | media-library | engine+shell | draft | 2026-11-08 | 否 | 无（方案待拍板；未改产品代码） |
| `docs/design/decisions/watermark-candidate-frontend-assessment-2026-12-02.md` | media-library | shell | draft | 2026-12-02 | 否 | — |
| `docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md` | media-library | engine+shell | draft | 2026-12-02 | 否 | — |
| `docs/design/decisions/watermark-manual-candidate-correction-2026-12-15.md` | media-library | engine+shell | decided | 2026-12-15 | 否 | 代码位置（见 §5：schema.rs / routes.rs / api/media.ts / ItemEditDialog.tsx / domains/media/watermarkCorrection.ts） |
| `docs/design/decisions/web-origin-allowlist-2026-11-19.md` | deployment | engine+shell | decided | 2026-11-19 | 否 | download-engine/crates/orig-daemon/src/{config.rs,main.rs,routes.rs}; tauri-shell/src/{api/daemon.ts,components/SettingsPanel.tsx,i18n/locales/*} |
| `docs/design/prd/media-library-layout-prd-2026-09-28.md` | media-library | engine+shell | draft | 2026-09-28 | 否 | 无 |
| `docs/design/prd/media-library-management-prd-2026-09-22.md` | media-library | engine+shell | draft | 2026-09-22 | 否 | 无 |
| `docs/design/prd/tg-ux-requirements.md` | tg | engine+shell | draft | — | 否 | 无 |
| `docs/design/specs/boot-stage-timing.md` | governance | engine | implemented | 2026-12-02 | 是 | download-engine/crates/orig-daemon/src/main.rs；download-engine/crates/orig-media/src/store.rs；download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_startup_migration_gate.cjs |
| `docs/design/specs/config-layering-release-artifacts.md` | storage | engine+shell | decided | 2026-12-01 | 否 | tauri-shell/src-tauri/src/lib.rs,download-engine/crates/orig-daemon/src/main.rs,download-engine/crates/orig-daemon/src/config.rs,download-engine/crates/orig-daemon/src/routes.rs |
| `docs/design/specs/daemon-keepalive.md` | ux | shell | implemented | 2026-11-16 | 是 | tauri-shell/src-tauri/src/lib.rs（DaemonState.watchdog_pause_until、spawn_daemon_watchdog、watchdog_should_recover、stop/restart 暂停）；tauri-shell/src/api/useDaemonWatchdog.ts；i18n daemon.autoRestarted |
| `docs/design/specs/download-path-lifecycle.md` | — | — | draft | — | 否 | 无 |
| `docs/design/specs/download-unified-view-implementation-2026-11-25.md` | download | — | draft | 2026-11-25 | 否 | 本档（实现设计草案，含 14 项阻断，不可直接转代码） |
| `docs/design/specs/feature-content-types.md` | media-library | engine+shell | decided | 2026-12-05 | 否 | download-engine/crates/orig-media/src/{schema.rs,media.rs,routes.rs}；download-engine/crates/orig-daemon/src/routes.rs；tauri-shell/src/api/media.ts；tauri-shell/src/components/ContentTypeSettings.tsx；tauri-shell/src/components/{SettingsPanel.tsx,MediaLibraryPanel.tsx,TgPanel.tsx}；tauri-shell/src/components/media/{EpisodeEditPanel.tsx,ItemEditDialog.tsx,SeriesDetail.tsx}；tauri-shell/verify/verify_bug1283_content_types.cjs |
| `docs/design/specs/feature-download.md` | download | engine+shell | decided | 2026-11-09 | 否 | docs/design/specs/feature-download.md（本文档，汇编导航；所链实现见 §6 / §11） |
| `docs/design/specs/feature-episode-slot.md` | media-episode | engine+shell | decided | 2026-12-22 | 否 | tauri-shell/src/domains/media/episodeSlot.ts；tauri-shell/src/components/MediaLibraryPanel.tsx；tauri-shell/src/components/media/SeriesDetail.tsx；download-engine/crates/orig-media/src/media.rs；docs/standards/feature-contract/examples/media-episode-slot.contract.json；tauri-shell/verify/verify_episode_slot_logic_chain.cjs |
| `docs/design/specs/feature-error-feedback.md` | ux | shell | decided | 2026-11-18 | 否 | tauri-shell/src/store/useStore.ts、tauri-shell/src/shell/MainLayout.tsx、tauri-shell/src/shell/NotificationCenter.tsx、tauri-shell/src/store/notifications.ts、tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/i18n/locales/{zh-CN,en-US}.json |
| `docs/design/specs/feature-ingest.md` | tg | engine+shell | decided | 2026-12-04 | 否 | tauri-shell/src/components/media/SeriesDetail.tsx（series-gap-detail）、download-engine/crates/orig-media/src/media.rs（derive_gap_msg_ids / gapMsgIds）、download-engine/crates/orig-media/src/routes.rs（compute_series_gaps 复用）、tauri-shell/verify/verify_bug1276_gap_detail.cjs |
| `docs/design/specs/feature-media-ingest-title.md` | media-library | engine+shell | decided | 2026-11-19 | 否 | download-engine/crates/orig-media/src/routes.rs（item_title_from_facts / import_cached_file / register_media_item_t0 / strengthen_registered_item） |
| `docs/design/specs/feature-media-library-visibility.md` | media-library | shell | decided | 2026-11-21 | 否 | "规格前置；代码落点 lib/seriesCatalog.ts + MediaLibraryPanel.loadSeries + TgPanel.FilterCacheDialog + MainLayout 计数，交付以 bin/ 更新为准" |
| `docs/design/specs/feature-media-sources.md` | media-episode | shell | decided | 2026-11-19 | 否 | tauri-shell/src/components/media/SeriesDetail.tsx、tauri-shell/src/i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md、tauri-shell/verify/verify_bug1082_1083_sources.cjs |
| `docs/design/specs/feature-ohc.md` | delivery | engine+shell | decided | 2026-11-09 | 否 | schema=2 虚拟索引链路已实现（兼容读）；M12/M13 已把写入规格纠正为 schema=3 自包含多视频容器（完整可播 payload/多集/技术基础信息在同一文件，音视频格式字段在 80 B 记录，不存标题/来源/路径），代码未实现；差距见 docs/design/decisions/ohc-capability-evaluation-2026-11-26.md |
| `docs/design/specs/feature-play-interval-toggle.md` | delivery | shell | decided | 2026-11-17 | 否 | tauri-shell/src/components/MediaViewer.tsx、tauri-shell/src/components/media/VideoPlayer.tsx、i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md |
| `docs/design/specs/feature-playback-continuity.md` | delivery | shell | decided | 2026-11-17 | 否 | tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/components/MediaViewer.tsx、tauri-shell/verify/verify_bug1042_preload_handoff.cjs |
| `docs/design/specs/feature-playback-loop.md` | delivery | shell | decided | 2026-11-14 | 否 | tauri-shell/src/components/media/VideoPlayer.tsx、MediaViewer.tsx、CollectionPlayer.tsx、VirtualOhcPlayer.tsx、i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md |
| `docs/design/specs/feature-playback.md` | delivery | engine+shell | decided | 2026-11-13 | 否 | tauri-shell/src/lib/decodeHealth.ts、tauri-shell/src/lib/playbackCompat.ts、tauri-shell/src/components/PlaybackCompatStatus.tsx、tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/components/MediaViewer.tsx、tauri-shell/src/components/SettingsPanel.tsx、tauri-shell/src/components/MediaLibraryPanel.tsx、tauri-shell/public/samples/compat/、i18n/locales/{zh-CN,en-US}.json |
| `docs/design/specs/feature-plugins.md` | governance | engine+shell | draft | 2026-11-23 | 否 | 无（本次只出设计，不改产品代码） |
| `docs/design/specs/feature-preview-frames.md` | media-library | engine+shell | implemented | 2026-11-27 | 是 | tauri-shell/src/components/media/SeriesDetail.tsx,tauri-shell/src/components/media/Lightbox.tsx,tauri-shell/src/components/media/SkipSegmentEditor.tsx,tauri-shell/src/components/SettingsPanel.tsx,tauri-shell/src/api/media.ts,download-engine/crates/orig-media/src/routes.rs,download-engine/crates/orig-media/Cargo.toml,download-engine/crates/orig-daemon/src/routes.rs |
| `docs/design/specs/feature-primary-source-relocate.md` | media-episode | shell | decided | 2026-12-09 | 否 | 2026-12-09（BUG-1259 回归支线：主版本展开区复用 openMove 的跨剧集改归入口） |
| `docs/design/specs/feature-proxy-panel.md` | download | shell | decided | 2026-11-13 | 否 | tauri-shell/src/components/SettingsPanel.tsx + src/types.ts + src/api/daemon.ts + download-engine/crates/orig-daemon/src/{config,routes}.rs（BUG-948 实现提交） |
| `docs/design/specs/feature-share.md` | delivery | engine+shell | decided | 2026-11-15 | 否 | download-engine/crates/orig-daemon/src/{share,zip_stream,share_page.html,routes,state,main}.rs；tauri-shell/src/api/{daemon,share}.ts、domains/share/{SharePanel,ShareIcon,ShareConfirmDialog}.tsx、domains/share/useShare.ts、components/{SettingsPanel,ShareSettings}.tsx、shell/{MainLayout,Sidebar}.tsx、i18n/locales/{zh-CN,en-US}.json；docs/standards/ui-entries.md、docs/audit/module-surfaces.md |
| `docs/design/specs/feature-stream-ingest.md` | delivery | engine+shell | decided | 2026-11-19 | 否 | projects/orig-hub-stream-ingest；hub 侧零改动（复用 /api/media/ohc、/ohc/meta、/ohc/segment 与 PluginPage/TemplateRenderer） |
| `docs/design/specs/feature-tg-precheck.md` | tg | engine+shell | decided | 2026-12-08 | 否 | routes.rs / store.rs / TgFilterPanel.tsx / TgPanel.tsx / api/tg.ts |
| `docs/design/specs/feature-tg.md` | tg | engine+shell | decided | 2026-11-13 | 否 | tauri-shell/src/domains/tg/playbackSequence.ts（序列判据纯函数真源）、tauri-shell/src/components/TgPanel.tsx（openPlayable / toViewerItems）、tauri-shell/src/types.ts（ViewerItem.delivery） |
| `docs/design/specs/feature-transcode-budget.md` | delivery | engine | decided | 2026-11-14 | 否 | download-engine/crates/orig-media/src/routes.rs（transcode_concurrency_limit / live_concurrency_limit；播放期 spawn 停用见 feature-playback.md §6.1）；tauri-shell/src/components/media/VideoPlayer.tsx |
| `docs/design/specs/feature-watermark-blacklist.md` | media-library | engine+shell | decided | 2026-12-09 | 否 | 2026-12-09（BUG-1250 黑名单标识）；2026-12-11 扩为三态名单；2026-12-11 终局标记改 verdict 真源（BL5）；2026-12-11 半透明水印 OCR 能力修复（BL7）；2026-12-11 OCR 后端终局换 PP-OCRv5（BL8）；2026-12-15 组合判定（BL15 / BUG-1373） |
| `docs/design/specs/feature-watermark-candidate-backend.md` | media-library | engine | implemented | 2026-12-02 | 是 | BUG-1230 候选表与三端点；BUG-1250 插件接入见 feature-watermark-detect-plugin.md |
| `docs/design/specs/feature-watermark-detect-plugin.md` | media-library | engine+plugin | decided | 2026-12-09 | 否 | pending |
| `docs/design/specs/feature-watermark-function-marks.md` | media-library | shell | decided | 2026-12-03 | 否 | — |
| `docs/design/specs/feature-watermark-ocr-runtime.md` | media-library | engine+plugin | decided | 2026-12-09 | 否 | download-engine/crates/orig-watermark-detect + orig-media/src/installer.rs + scripts/install-watermark-plugin.py（代码层已落地；L4 真栈全链待 OCR 运行时可安装后执行） |
| `docs/design/specs/format-probe-diagnostics.md` | media-library | engine | decided | 2026-12-09 | 否 | 2026-12-09（BUG-1328 诊断日志；对外契约不变） |
| `docs/design/specs/format-probe-fail-open.md` | media-library | shell | decided | 2026-12-09 | 否 | 2026-12-09（BUG-1328 探测失败 fail-open；探测在途仍等） |
| `docs/design/specs/locale-expansion-12.md` | ux | shell | implemented | 2026-12-03 | 是 | tauri-shell/src/i18n/index.ts；tauri-shell/src/i18n/locales/{ja-JP,ko-KR,zh-TW,de-DE,fr-FR,es-ES,ru-RU,zh-HK,th-TH,vi-VN}.json；scripts/check-i18n-keys.py；scripts/gen_locale_skeleton.py；tauri-shell/verify/verify_bug1239_locale_detection.cjs |
| `docs/design/specs/media-library-organize-2026-11-20.md` | media-library | engine+shell | draft | 2026-11-20 | 否 | 无 |
| `docs/design/specs/plugin-ingest-host-owned-write-2026-11-26.md` | governance | engine+shell | draft | 2026-11-26 | 否 | 无（本轮只出文档） |
| `docs/design/specs/plugin-packaging.md` | governance | docs | decided | 2026-11-20 | 否 | 待实现（本文为代码前置规格；落地动作见 §9 T 表） |
| `docs/design/specs/release-child-spawn-diagnostics.md` | architecture | engine+daemon | decided | 2026-12-08 | 否 | download-engine/crates/orig-daemon/src/state.rs；tauri-shell/verify/verify_bug1311_release_child_spawn.cjs |
| `docs/design/specs/series-detail-layout-standard.md` | media-episode | engine+shell | draft | — | 否 | 无 |
| `docs/design/specs/shell-statusbar.md` | ux | shell | implemented | 2026-11-09 | 是 | tauri-shell/src/shell/MainLayout.tsx（footer data-testid=statusbar） |
| `docs/design/specs/taskbar.md` | ux | shell | implemented | 2026-12-21 | 是 | docs/standards/taskbar-slots.json（槽位登记）；docs/standards/feature-contract/examples/taskbar.contract.json（FCL）；tauri-shell/verify/verify_taskbar_slots.cjs（判据） |
| `docs/design/specs/tg-panel-layout-regression-2026-11-30.md` | ux | shell | decided | 2026-11-30 | 否 | tauri-shell/src/components/TgPanel.tsx, tauri-shell/src/components/tg/TgMediaCard.tsx, tauri-shell/src/components/tg/TgHitUnit.tsx, tauri-shell/src/components/TgFilterPanel.tsx, tauri-shell/src/components/ui/input.tsx, tauri-shell/verify/verify_bug1211_tg_layout.cjs |
| `docs/design/specs/tg-range-and-precheck-index.md` | tg | engine | decided | 2026-12-09 | 否 | download-engine/crates/orig-tg；download-engine/crates/orig-media |
| `docs/design/specs/ui-regression-fixes-2026-11-30.md` | ux | shell | decided | 2026-11-30 | 否 | tauri-shell/src/domains/download/AddDownloadDialog.tsx,tauri-shell/src/components/TgPanel.tsx,tauri-shell/src/components/TgFilterPanel.tsx,tauri-shell/src/domains/tg/ingestTitle.ts,tauri-shell/verify/accept_ingest_title_guess.cjs,tauri-shell/verify/verify_add_download_dialog_scroll.cjs,tauri-shell/verify/verify_bug668_filter_row_space.cjs |

<!-- INDEX:END -->
