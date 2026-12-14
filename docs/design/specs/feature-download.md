---
status: decided
topic: download
module: engine+shell
date: 2026-11-09
decided-by: 用户（2026-11-09 质询「我要看下载的设计和实现逻辑，文档在哪里」）
decided-at: 2026-11-09
landed-in: docs/design/specs/feature-download.md（本文档，汇编导航；所链实现见 §6 / §11）
superseded-by: —
scope: 下载 / 任务列表功能域（侧栏入口 → 顶栏动作 → 列表展示 → 前后端 → 接口 → 频率 → 字段）
enforced-by: 本文件是下载域的检索主线；改下载域任何行为前先查本文件 §0，再按 §1–§14 打开对应权威文档
ref: docs/standards/design-doc-standard.md（14 章模板）；docs/design/INDEX.md §0（功能导航）
---

# 下载域 · 功能设计书

> **这份文档回答什么**：用户 2026-11-09 的质询——「理论上是入口 → 点击哪个按钮 →
> 展示方式 → 后端逻辑 → 前端逻辑 → 组件排布 → 展示内容 → 接口请求、频率、字段等等，现在怎么查？」
>
> **用法**：本文件是**汇编导航**，不复制各标准的字段表。每一章给「去哪看 + 一句话结论」，
> 并在 §14 明确登记冲突与缺口。**先看 §0 速查表**，再按编号下钻。

---

## 0. 一屏速查：我要查 X → 去哪

| 我要查… | 第一站 | 状态 |
|---|---|---|
| 下载域整体逻辑（就是本页） | **本文件 §1–§14** | ✅ |
| 从哪点进去、侧栏三档怎么分 | `tauri-shell/src/shell/Sidebar.tsx:317-330`（`data-testid="nav-download"`）+ `tauri-shell/src/nav/index.ts:40,43`；台账 `docs/standards/ui-entries.md` | ✅ |
| 顶栏有哪些按钮、按钮长什么样 | `docs/standards/context-actions.md:35`（动作集）+ `docs/standards/buttons.md`（通用标准）+ `docs/standards/page-structure-standard.md`（位置） | ✅ |
| 页面怎么排、空/错/降级显示什么 | `tauri-shell/src/domains/download/DownloadPanel.tsx` + `docs/standards/download-status.md §3` | ✅ |
| 有哪些组件、谁是真源 | `tauri-shell/src/domains/download/`（10 文件）+ `docs/standards/module.md`（分层） | ✅ |
| 一行显示哪些列、什么字段 | `docs/standards/download-status.md §3`（列集合）+ `docs/standards/download-row.md`（视觉契约） | ✅ |
| 状态词有哪些 | `docs/standards/download-status.md §1`（**只允许 6 个词**） | ✅ |
| 调哪个接口、参数与响应 | **`docs/standards/download-api.md`（唯一真源）** + `tauri-shell/src/api/daemon.ts` | ✅ 但有冲突档，见 §9 / §14 |
| 多久刷一次、什么时候不请求 | `docs/standards/data-refresh.md`（A/B 模型）+ 本文件 §10 | ✅ |
| 字段含义（字节 / 条目 / 速度 / ETA） | `docs/standards/download-api.md §2` + `docs/standards/download-progress.md §3.1` | ✅ |
| 后端怎么归集、写操作怎么分流 | `download-engine/crates/orig-daemon/src/activity.rs` 模块头五铁律 + `docs/design/architecture/download-activity-api-contract-2026-10-22.md §一` | ⚠️ 五铁律有效，端点口径已过时（§14） |
| 用户主流程 / 异常流程 | **❌ 待补**：全仓无端到端流程文档 | ❌ |
| 原型 / 视觉稿 | **❌ 待补**：`decisions/module-restructure-2026-10-13/prototype/` 是模块重构原型，非下载原型 | ❌ |
| 验收怎么判 | `docs/standards/download-status.md §4`、`download-progress.md §5`、`data-refresh.md §9` | ✅ 分散，无汇总 |

> **一句话结论**：下载域**不是没文档，是文档很多但没有目录**——8 份横向标准 + 1 份架构契约
> + 1 份决策档，散在 `docs/standards/` 与 `docs/design/{architecture,decisions}/`，
> 且其中一份与现行实现互斥（§14 第 1 项）。本文件就是补上那个目录。

---

## 1. 功能定位与边界

- **做什么**：把**引擎原生下载任务**与 **TG 入库（缓存）任务**合并成一个下载域视图，
  提供浏览、筛选、批量控制、明细展开、重试与删除。
- **明确不做什么**（`docs/design/architecture/download-activity-api-contract-2026-10-22.md §一` 五铁律）：
  ① 聚合面只读，不写任何一侧存储；② 不造统一删除（缓存删副本 vs 下载删用户资产，误删不可逆）；
  ③ 不造假暂停/继续（TG 无真续传）；④ 两侧存储与引擎**不统一**，只统一**呈现**；
  ⑤ orig-tg 不可达时端点恒 200，降级为 `sources` 记录，不报整页失败。
- **相邻域**：媒体库（`feature-media-library.md` ❌ 待补）、TG 来源（`feature-tg.md` ❌ 待补）、
  入库流水线（`feature-ingest.md` ❌ 待补）。

## 2. 入口与导航

| 项 | 事实 | 证据 |
|---|---|---|
| 视图 id | `ViewId` 含 `'download'` | `tauri-shell/src/nav/index.ts:40` |
| 侧栏入口 | `nav-download` / `nav-download-row`，`onNavigate('download', {dlFilter:'all'})` | `tauri-shell/src/shell/Sidebar.tsx:317-330` |
| 下载树三档 | `running`（含 downloading\|queued\|idle，BUG-082 口径）/ `paused` / `done` 等，父行「全部任务」 | `tauri-shell/src/nav/index.ts:43`；分桶真源 `tauri-shell/src/domains/download/dlBuckets.ts` |
| 选中态 | `dlFilter` 相等时点亮，父行排他熄灭 | `tauri-shell/src/nav/index.ts:337-352` |
| 跨域出口 | 入库浮层底部「查看下载」导航到 `dlFilter=running`，**一颗入口级按钮**，不得改成「在 TG 查看」 | `docs/standards/ui-entries.md:66` |
| 入口台账 | 两套台账必须同步 | `docs/standards/ui-entries.md`（手写）+ `docs/audit/module-surfaces.md`（`scripts/audit_surfaces.py` 生成） |

## 3. 用户流程

**❌ 待补**：全仓无端到端主流程 / 分支流 / 异常流文档。现有材料只覆盖局部：
- 任务组统一范式（下载任务 = 任务组 1..N 条目）：`docs/design/decisions/download-unification-assessment-2026-10-16.md`。
- 状态/完整性相关异常（BUG-711）：校验期间仍是「进行中」，不得造第 7 个状态词。
- 来源不可用异常：`sources[].available=false` 必须渲染 banner，**不许**渲染成「没有任务」。

> 待补内容：新建下载 → 落点解析 → 任务入列 → 进度更新 → 完成/失败 → 重试/删除 的完整时序，
> 以及 TG 入库侧的分支。负责人：下载域 owner；原因：历史文档按「报障→裁定」增量写成，从未汇总。

## 4. 动作与按钮清单

| 层 | 动作 | 证据 |
|---|---|---|
| 顶栏 | 速度 / 新建下载 / 全部暂停 / 全部开始 /（已完成档）清空；**全是任务级动作** | `docs/standards/context-actions.md:35` |
| 批量动作条（BUG-1367） | `SelectionBar`（只 children，不传 count）+ 两个真实动作 `dl-batch-retry` / `dl-batch-cancel`（数字=可作用集，disabled 同源）；**不含**全选/全不选/清除/计数/统计。浮条相对右栏内容区底部（非视口）。选择由行复选框逐条完成 | `tauri-shell/src/domains/download/DownloadPanel.tsx` `selection` 槽；`docs/standards/style.md §2`；判据 `verify_bug1367_batch_action_bar.cjs` |
| 行级 | 选择框 4 态（含半选）、暂停/继续/重试/删除、明细展开（底部 Sheet） | `docs/standards/download-row.md §1`；`docs/design/decisions/download-unification-assessment-2026-10-16.md` |
| 写操作唯一入口 | `POST /api/downloads/:id` + body `{action:pause\|resume\|cancel\|retry\|prefer\|unprefer}`，按 id 前缀 `dl:`/`tg:` 由服务端分流；**前端不得直连 orig-tg**，路径段禁止整体转码（BUG-929） | `docs/standards/interfaces.md §0.5`、`download-api.md §0.5` |

**通用约束**（不在本功能重述，直接引用）：
`docs/standards/buttons.md`（按钮必须有可见文字 + 边框、禁纯图标裸按钮、标题行动作组同尺寸同底色 12px 间距）、
`docs/standards/style.md`、`docs/standards/dialog.md`（浮层禁点框外关闭）、
`docs/standards/context-actions.md`（顶栏动作归属表）。

**新建下载弹窗几何（M6 / 2026-11-30）**：`AddDownloadDialog.tsx` 采用 header `shrink-0` / body`min-h-0 flex-1 overflow-y-auto` / footer `shrink-0` 三段式；`max-h-[calc(100vh-48px)]`，长内容下
`add-dialog-start` 必须仍可达。判据与反向证伪见
[`specs/ui-regression-fixes-2026-11-30.md §3`](ui-regression-fixes-2026-11-30.md)。

## 5. 展示说明

- **容器**：`tauri-shell/src/domains/download/DownloadPanel.tsx` → `VirtualList<DLRow>`（虚拟列表，行型由 `DLRow` 判别）。
- **三阶段分区 + 阶段内时间倒序**（2026-12-01 用户裁定 / BUG-1214）：
  - 阶段固定为 `downloading`（下载中）→ `waiting`（等待中）→ `stopped`（暂停/错误/已完成/已取消），
    顺序由 `dlBuckets.ts::DL_SECTION_ORDER` 唯一定义；`engineSection()` 做状态归阶段：
    `downloading`/`resolving` → 下载中，`queued`/`idle` → 等待中，其余（含未知状态）→ 停止/结束。
  - **每阶段内按「最后更新时间」倒序**：引擎 `updated_at ?? added_at`（`engineSortTime()`），
    入库 `latest.updatedAt`；同一时刻用稳定键定序（引擎 `id` / 入库 `key`），
    否则轮询返回顺序一变界面就自己跳。排序由 `dlBuckets.ts::sortSection()` 统一实现。
  - **engine 行与 ingest 行同阶段混排**，不按来源分块 —— 对用户都是「一个下载任务」。
  - **三阶段只体现在排序上，不渲染任何标题行**。BUG-500 已撤销分区标题行（它把计数
    与批量重试在侧栏状态档、上下文栏、底部 SelectionBar 之外第三遍重实现）；BUG-1214
    恢复排序时误把标题行一并加回，用户 2026-12-01 以截图「暂停 / 错误 16」二次点名
    「违反规则样式设计、不符合逻辑的胡乱修改、破坏性操作回退」，故标题行彻底移除。
    阶段由行序表达，任务状态由每行自己的状态徽标表达。
  - 判据：`tauri-shell/verify/verify_dl_sort_three_phases.mjs`（S1–S7，含 `--teeth` 反向证伪；
    S7 专判「只有排序、无标题行」）；`accept_download_panel_500.cjs` 真栈断言无 `dl-section-*` 节点。
- **活体进度单一真源（BUG-1222）**：`DownloadTask.updated_at` / `progress_bytes` 是活体时间与字节哨兵；
  `activity.rs` 的活体行取前者，**不得**再用 `added_at` 冒充更新时间。`spawn_task` 的 2s 哨兵只在字节真增长、
  且未暂停/未取消/句柄仍属自己时写 `downloading + error=None`，终态写入前 abort + await。
  解析服务「读超时」与外层超时同口径回退原生直连，非超时解析失败仍 fail-closed（BUG-562 边界不动）。
  判据：`verify_bug1222_progress_state.cjs` P1–P7 + `--teeth`。
- **状态位**：`dl-empty`（空）/ `dl-error`（错误）/ `dl-tg-unavailable`（来源不可用 banner）。
  **无** `dl-section-<section>` / `dl-section-count-<section>`（阶段标题已撤销）。
- **重试链（BUG-1221）**：`POST /api/downloads/:id/retry` → `requeue()` 重建同一 id 的任务。
  - **探测失败不阻断**：源站暂时不通（超时 / 连接失败）时用保守 metadata
    （`supports_range=false`、`total_size` 取记录值）继续入队；只有 scheme 不支持才是真错。
    与「源改写失败一律回退原直连、绝不阻断下载」同源。
  - **状态与错误一次落库**：`requeue` 接收调用方目标状态 —— 恢复=`rec.status` 且保留中断原因，
    重试=`downloading` 且**清 `error` 字段**；不再由 `retry_one` 二次写状态。
    内存句柄**先插后 spawn**，保证秒级失败的任务终态能被认领并落库。
  - **失败必须可见**：前端 `retry` 捕获错误并上报真实原因，不允许 502/409 变成静默 rejection。
  - 判据：`tauri-shell/verify/verify_bug1221_retry_chain.cjs`（B1–B9，含 `--teeth` 反向证伪）。
- **侧栏树档 ≠ 列表阶段**：侧栏 `nav.dlFilter` 的 `running/paused/failed/done/all` 是**筛选维度**
  （`engineInBucket`），与列表三阶段（`engineSection`）是两件事，不要合并 ——
  合并会让「已暂停」档同时表达「筛选」和「排序」，改一处塌一片。
- **页面结构**：标题区四件套、节头空间预算、行级动作预算 → `docs/standards/page-structure-standard.md`；
  区域术语 → `docs/standards/ui-regions.md`；面包屑 → `docs/standards/breadcrumb.md`。
- **明细展开**：底部 Sheet（`tauri-shell/src/domains/download/DownloadDetailSheet.tsx` / `tauri-shell/src/domains/download/IngestDetailSheet.tsx`），
  列集合恰为 `文件名称 / 大小 / 进度` 三节（`download-status.md §3`）。

## 6. 组件排布与前端逻辑

```
tauri-shell/src/domains/download/
  DownloadPanel.tsx        # 容器 / 分桶 / 批量动作 / 虚拟列表
  DownloadList.tsx         # 列表组织
  DownloadItem.tsx         # 引擎任务行
  IngestGroupRow.tsx       # TG 入库组行
  DownloadDetailSheet.tsx  # 引擎任务明细
  IngestDetailSheet.tsx    # 入库明细（BT 式三列）
  AddDownloadDialog.tsx    # 新建下载
  dlBuckets.ts             # 分桶真源（单一真源清单成员）
  ingestGroups.ts          # 归组真源
  useIngestGroups.ts       # 单一数据源 + 单一轮询点
tauri-shell/src/shell/IngestPopover.tsx   # 底栏入库浮层（跨域出口）
tauri-shell/src/store/useStore.ts         # activityRev / 单点合并
```

- **分层依赖**：`components/ui ← components/* ← domains/* ← shell/*`（`docs/standards/module.md`）。
- **单一真源纪律**：`tauri-shell/src/domains/download/dlBuckets.ts` / `tauri-shell/src/domains/download/ingestGroups.ts` / `tauri-shell/src/components/ui/selection-bar.tsx` 不得出现第二份实现
  （`docs/standards/module.md` 单一真源清单）。
- **前端合并点**：`tauri-shell/src/domains/download/useIngestGroups.ts` 读统一快照，`groupKey` 合并同一内容多次入库为一行；
  `control` 分流写操作；轮询三律（有活才轮 / 等值短路 / 来源不可用续轮）。
- **在场门控**：hook 只在下载视图在场时拉起，否则任何视图都会每 3s 读一次全量快照
  （`tauri-shell/src/shell/MainLayout.tsx:189-199`）。

## 7. 展示内容与字段

**唯一真源：`docs/standards/download-api.md §2`**（本文件不复制字段表）。

| 要查什么 | 去哪 |
|---|---|
| `ActivityTask` / `DownloadStatus` / `SourceAdapter` 形状 | `docs/standards/download-api.md §2.1–2.3` |
| 字段命名铁律（禁同义反复：`size/length/bytes`、`src/origin`） | `docs/standards/download-api.md §4` |
| 速度 / ETA **必须存在**（未知给 `—`，不得整块不渲染） | `download-progress.md §3.1` |
| 进度与状态必须 DOM 分离、速度 ETA 独立一行 | `download-progress.md §2`、`docs/standards/download-row.md §4` |
| 列集合与「不进列」的次级信息 | `download-status.md §3` |
| 大小格式、完成行只给文件大小 | `docs/standards/download-row.md §3` |
| 完整性校验结论（只在 completed 行、前 12 位 hash） | `docs/standards/ui-entries.md:130`（`download-integrity`） |
| **完整性三态判据（L 长度 / D 本地指纹 / E 源侧期望摘要）与两条链路现状、缺口** | [`docs/design/decisions/download-integrity-verification-2026-11-13.md`](../decisions/download-integrity-verification-2026-11-13.md)（2026-11-13 裁定）+ `download-status.md §1`；实现缺口 git-bug `BUG-949` |

## 8. 状态定义

**唯一真源：`docs/standards/download-status.md §1`——只允许 6 个词**：
已完成 / 进行中 / 未开始 / 失败 / 已取消 / 不下载（中英各一套 `download.status.*`）。

- 允许复合：`进行中 32%`；禁止第 7 个词（「校验中」「入库中」「在途」一律 FAIL，见 §4 反向证伪）。
- **事实优先于意图**：已下载的行即使被勾选也是「已完成」。
- 编入/组织类状态（`已入位 / 缺字节`）**不进状态列**，收进行 `title`。
- 引擎原生词（`downloading|queued|idle|paused|completed|interrupted|error|cancelled`）
  是 API 层词，与 UI 6 词是**两层**，映射在 `listDownloads()`；两侧 `status` **刻意不跨侧归一化**。

## 9. 接口请求

> **当前真源：`docs/standards/download-api.md`（2026-10-29, `status: enforced`）+ `tauri-shell/src/api/daemon.ts`。**
> 历史档 `docs/design/architecture/download-activity-api-contract-2026-10-22.md` 的端点口径**已被取代**，见 §14 第 1 项。

| 路径 | 方法 | 作用 | 响应 |
|---|---|---|---|
| `/api/downloads?scope=active\|all` | GET | **统一列表（唯一）**，全来源快照 | `ActivitySnapshot { tasks, sources, counts, generated_at }` |
| `/api/downloads/:id` | GET | 单任务详情 | `DownloadStatus` |
| `/api/downloads` | POST | 新增下载 | `{ id }` |
| `/api/downloads/:id` | POST | 状态变更；body `{action}` | `DownloadStatus` |
| `/api/downloads/:id/retry` | POST | 重试停住的行 | `{ status, id, resume }` |
| `/api/downloads/:id` | DELETE | 删除任务 | `void` |
| `/api/events` | SSE | 进度/状态事件流（具名事件） | 差分载荷 |
| `/api/activity` | GET | **已废弃别名**，仅遗留探针依赖，产品代码不得调用 | 同上 |

**不可违反清单（`docs/standards/download-api.md §0`）**：① 列表只有一个端点，禁 `…/native`、`…/tg` 等分裂端点；
② `native` 端点已永久删除；③ `sources` 是快照字段不是独立端点；④ `/api/activity` 废弃；
⑤ 写操作只有一个入口，按 id 前缀服务端分流。
出网路径一律 `/`（`orig_core::paths::to_wire`，`docs/design/architecture/PATH-WIRE-CONTRACT.md`）。

## 10. 刷新频率

**唯一真源：`docs/standards/data-refresh.md`（A/B 模型）**。

| 项 | 结论 | 证据 |
|---|---|---|
| A 通道 | 进入域**单次全量拉取**；全量回拉仅三种合法触发（SSE 重连 / needBackfill / 用户显式刷新·跨视图切回） | `data-refresh.md §0/§4` |
| B 通道 | SSE `/api/events` 差分载荷承载进度；「有人告诉变了」必须同时给「变成了什么」 | `data-refresh.md §0.2` |
| 服务端唯一节拍 | daemon `activity_watch` **2s**（进度条跟手的人眼阈值 2–3s） | `data-refresh.md §1/§9` |
| 轮询 | **仅兜底**，上限 5s、失败退避、单一轮询源；旧引擎兼容兜底 `LEGACY_PULL_INTERVAL_MS = 3000` | `data-refresh.md §0.4`；`tauri-shell/src/domains/download/useIngestGroups.ts:202` |
| 空闲判据 | 无任务无操作 30s：除 SSE 长连接外 **HTTP 请求 = 0** | `data-refresh.md §9` |
| SSE 断连退避 | 5→10→20→40→60s（`min(5000·2ⁿ, 60000)`） | `docs/design/specs/shell-statusbar.md` |

## 11. 后端逻辑

- **聚合面五铁律**：`download-engine/crates/orig-daemon/src/activity.rs` 模块头
  （只读聚合不写存储 / 写操作各走原路径按 `control` 分流 / 不造统一删除 / 不造假暂停 / 跨进程容错恒 200）。
- **快照生成**：`download-engine/crates/orig-daemon/src/state.rs` `activity_watch` 2s 算指纹并广播；`sources[]` 恒含 download / cache 两条，
  不可达时 `available=false` + `error`，**端点仍 200**。
- **在途判定跨侧故意不同口径**：`download` = `downloading|queued|idle`；
  `cache` = `queued|running|failed|interrupted`（停滞的在途必须让用户看见）。
- **缓存队列归属与重启恢复（BUG-1200，2026-11-27 用户裁定）**：`/api/cache/*` 过程态归 M2，当前宿主仍是 orig-tg 进程；daemon 只读聚合、写回 TG 原端点。启动时 `queued` 与**本轮被降级的 running** 都必须自动回队一次；回队只能改 `status`，**不得清 `done`、`cache_task_item_wall`、`_tmp/*.part`**。历史 `interrupted` 不自动复活，仍走用户显式重试（`retry_cache_task` 会清累计墙钟，不能复用为启动恢复）。判据：`cargo test -p orig-media restart_recovers_only_current_running_with_progress_and_wall_bug1200` + `python download-engine/verify/verify_bug1200_cache_restart_recovery.py`；后者内建反向变异，装回旧实现必须判红。
- **持久化 / 字节位置**：内容身份 `content_hash` 与字节位置解耦；判「有没有文件」用
  `cache::resolve_item_path`，路径走 `Store::download_root()` 解析链，**不得用 `config.download_dir` 直拼**。
- **完整性**：落盘后算长度 + sha256 期间任务仍是「进行中」，校验通过才发「已完成」（BUG-711）。

> ⚠️ 本节引用的端点名以 §9 为准；架构档 §一/§三 的端点口径已过时，只保留其**五铁律与在途口径**。

## 12. 原型与视觉稿

**❌ 待补**：无下载域原型。`docs/design/decisions/module-restructure-2026-10-13/prototype/`
（`index.html` / `app.js` / `styles.css`）是 2026-10-13 **模块重构提案**的原型，不是下载域原型，
不能作为下载界面依据。可用的替代证据只有截图类 BUG 档与 `docs/standards/download-row.md` 的视觉契约文字。
待补内容：下载主界面 / 明细 Sheet / 空态与降级态三张视觉稿 + 与现实现的差异清单。

## 13. 验收判据

分散在四份标准，本域汇总索引（**不复制判据原文**）：

| 面 | 判据出处 |
|---|---|
| 状态词集合、明细表头三节、未勾选/有字节行文案、反向证伪 | `download-status.md §4` |
| 子进度、速度在传可见、条数单一口径 | `download-progress.md §5` |
| 网络面（空闲 0 请求）+ CPU 面（无订阅者无 collect）双断言 | `data-refresh.md §9` |
| 按钮可见文字/边框、位置、尺寸基线 | `buttons.md §6`；`docs/standards/page-structure-standard.md` |
| 浮层关闭契约 | `scripts/verify_dialog_dismiss.py`（0 ERROR） |
| **下载完成后完整性（普通下载短读 / TG 提前 EOF / 三态文案 / 反向证伪共 10 条）** | [`docs/design/decisions/download-integrity-verification-2026-11-13.md §5`](../decisions/download-integrity-verification-2026-11-13.md)（**规格已定，实现由 git-bug `BUG-949` 跟踪**） |

通用纪律：判据须可反向证伪（FAIL + exit 1）、带被测前提、用有界等待而非固定 sleep。

## 14. 已知缺口与冲突

| # | 类型 | 事实 | 处置 |
|---|---|---|---|
| 1 | **文档互斥（最影响查询）** | `docs/design/architecture/download-activity-api-contract-2026-10-22.md`（`status: draft`）写「`/api/downloads` 原生面 + `/api/activity` 聚合面并存分工」；`docs/standards/download-api.md`（2026-10-29, `status: enforced`）写「两端口合流，`/api/activity` 已废弃别名，产品代码不得调用」。`tauri-shell/src/api/daemon.ts:866-874` 实证走后者。 | 旧档 front-matter 已标 `superseded` + `superseded-by`（正文不动）；**以 `docs/standards/download-api.md` 为真源**，旧档仅保留五铁律/在途口径 |
| 2 | **代码注释漂移** | `tauri-shell/src/domains/download/useIngestGroups.ts:19,58,67,152`、`tauri-shell/src/domains/download/DownloadPanel.tsx:45`、`tauri-shell/src/components/TgCacheEntry.tsx:20`、`tauri-shell/src/shell/MainLayout.tsx:189-199` 注释仍写 `GET /api/activity`；实现 `fetchDownloads()` 走 `/api/downloads`。 | **登记，不在写文档时改代码**（需用户点名授权）。读注释时以 §9 为准 |
| 3 | 导航误标 | `docs/design/INDEX.md §一` 曾把「下载域」标 `❌ 待补`，实际有 8 份横向标准 + 本功能设计书。 | 已在本轮改为「✅ 有功能设计书」，并区分「模块规格待补」与「文档缺失」 |
| 4 | 重归档遗留 | `docs/README.md §3.1–3.11` 导读表用裸文件名（如 `docs/design/decisions/download-unification-assessment-2026-10-16.md`），文件已移入分桶目录，按名找不到。 | 已在本轮补分桶前缀 |
| 5 | 流程 / 原型缺失 | §3 用户流程、§12 原型与视觉稿全仓无档。 | 保持 `❌ 待补`，按 `docs/standards/design-doc-standard.md §5` 顺序补，不用占位文档充数 |
| 6 | 根级散档身份 | `docs/MEDIA-DESIGN.md`、`docs/TG_MEDIA_LIFECYCLE_DESIGN.md` 等 11 份根级文档不属四桶、无身份标注。 | `docs/README.md §五` 标身份；不移动、不新增根级文档 |
| 7 | **完整性判据缺口（2026-11-13 新增）** | 普通下载 `orig-core/engine.rs` 已有长度闸门 + sha256 落库，但 `download-integrity` 把「算出了本地指纹」写成「已校验」，全仓无源侧期望摘要概念；TG 侧 `grammers.rs:1299` 在 `finish_into_blob` 前**没有** `bytes == total` 断言，流提前 EOF 会把短 `.part` rename 成正式 blob 并判 `downloaded`（续传落地后风险升级）。注：`grammers.rs:1299` 为文档旧行号，截至 2026-11-26 实测 `finish_into_blob` 约 2199。 | 判据与 A1–A5 最小改动清单见 [`decisions/download-integrity-verification-2026-11-13.md`](../decisions/download-integrity-verification-2026-11-13.md)；`download-status.md §1` 已写三态规格；**实现由 git-bug `BUG-949` 跟踪，本轮不改产品代码**（规格＝代码前置） |
| 8 | 开发状态与排期（2026-11-26 新增） | 本文是单域检索主线，不维护跨三链路（daemon 引擎 / TG 缓存 / stream-ingest）的状态与优先级；统一面处于 `blocked`（BUG-1186）。 | 四类状态、输入档有效/作废关系、T01–T10 分级路线见 [`decisions/download-development-status-roadmap-2026-11-26.md`](../decisions/download-development-status-roadmap-2026-11-26.md)；本文不复制其内容 |
| 9 | **本地消息快照 vs 实时 TG 可用性分叉（2026-11-27 新增，BUG-1199；2026-12-02 用户拍板 A 并扩展）** | `monitor.rs::run_sync_pass()` 只 upsert、不删除 TG 不再返回的消息；`/api/tg/stored` 仍把这些历史行列给用户选择，而下载走实时 TG。任务 453 的 `54139` 在本地是 988MB 视频行，实时 `/api/tg/message` 404、`/api/tg/messages` 空、`/api/tg/file` 404；强制刷新 dialog 扫描后仍如此。`download_limited()` 又把 `resolve_peer` 失败、消息无结果、非媒体三类都压成 `media not found`，错误不可行动。 | **已定 A（2026-12-02 用户「其余全案推荐方案走」）**：① `ClientError` 新增 `tg_peer_unavailable` / `tg_message_unavailable` / `tg_non_media` 三型，`download_limited` 与在线 `media()` 四分支分型，ApiError 保留 typed 串走 404；② 前端 `classifyTgReason` 三 token 专属 reason + 短标签（汇总不再退化成 Unknown）；③ 内容区缩略图失败有**专门的加载失败占位图** + 可见「已删除/不可取」徽标（用户扩展「内容区部分图片视频加载失败……如果删除消息需要标识出来」）。**安全裁定：原 A 的「扫描完成清理已不可见历史行」不执行** —— `run_sync_pass` 只同步最新 100 条，`54139` 所在频道有 19605 行，物理删除会误删全部历史；改为「标识」而非「删除」，零本地行删除，保留已下载字节。备选 B/C 不采用。半下载边界同前：源仍在时断流/墙钟走 `download stalled` / `download too slow`，非空 `.part` 保留续传；源消失时 `get_messages_by_id()` 返回 None 在打开 `.part` 前映射为 typed 错误。判据 `tauri-shell/verify/verify_bug1199_tg_unavailable.cjs`（10 静态 + 7 变异全红）。 |
| 10 | **缓存任务归属与重启恢复割裂（2026-11-27 新增，BUG-1200）** | `docs/MEDIA-DESIGN.md §0` 裁定过程态归独立 M2，但实现把 `/api/cache/*` 注册在 orig-tg；daemon 只读聚合。启动时 `queued` 自动回队，`running` 只被 `mark_stale_cache_tasks()` 降级为 `interrupted`，已有 `.part` 断点续传能力没接到恢复链；用户观感是“TG 管着下载，重启后状态丢了”。 | 采用 A：只把**本轮重启被降级**的 running 任务复位 `queued` 并交回唯一 `spawn_cache_task()`，保留 `done` / 累计墙钟 / `.part`；历史 interrupted 不自动复活。判据见 §11 新增条目。B 只补可观测读数，C 迁出进程改动过大，均不采用。 |

---

## 关联

- 元标准 / 模板：`docs/standards/design-doc-standard.md`（14 章矩阵）、`docs/standards/module-spec.md`。
- 入口：`docs/README.md` → `docs/design/INDEX.md §0`（功能导航表）。
- 同域模块规格：`docs/design/specs/shell-statusbar.md`（底栏是下载链路上的状态呈现模块）。
- 相邻功能设计书：`feature-media-library.md` / `feature-tg.md` / `feature-ingest.md`（均 ❌ 待补）。
- 决策溯源：`docs/design/decisions/download-unification-assessment-2026-10-16.md`、
  `docs/design/decisions/TG-FILTER-DOWNLOAD-EVAL.md`、`BUG-077 / 300 / 318 / 319 / 377 / 379 / 466 / 520 / 524 / 711`。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M2` | `docs/MEDIA-DESIGN.md` 把缓存过程态归独立 M2 模块；本轮确认实现宿主仍是 orig-tg，不迁进程，只补重启恢复不变量：本轮 running 自动回队、历史 interrupted 不复活、done / 墙钟 / `.part` 保留 | 本文 §11 缓存队列归属与重启恢复、§14 缺口 #10；`docs/MEDIA-DESIGN.md §0`；git-bug `BUG-1200` | 2026-11-27「重试机制,下载当前属于TG. 那么谁管理? 管理着为什么没有缓存状态? 重启APP为什么会丢失? 这是很严重的逻辑问题和BUG」 |
| `M3` | 列表排序改为**三阶段**：下载中 → 等待中 → 暂停/错误（已完成、已取消并入第三阶段同级）；**每阶段内按最后更新时间倒序**。旧 `active/action/settled` 三档废弃：`queued`/`idle` 不能再算「在传」，`completed`/`cancelled` 不再独立成第三组。**三阶段只排序、不出标题行** —— BUG-500 的撤销决定继续有效，BUG-1214 误加回的标题行已移除 | 本文 §5「三阶段分区 + 阶段内时间倒序」；`dlBuckets.ts`（`DlSection` / `DL_SECTION_ORDER` / `engineSection` / `engineSortTime` / `sortSection`）、`ingestGroups.ts::rank`、`DownloadPanel.tsx::dlRows`；判据 `verify_dl_sort_three_phases.mjs` S1–S7；git-bug `BUG-1214` | 2026-12-01「现在排序逻辑存在严重问题和错误. 3阶段: 下载中,等待中,暂停/错误. 每阶段按照时间倒序排列.」；追问裁定「已完成/已取消并入第三阶段同级」「用最后更新时间」；同日截图「暂停 / 错误 16」二次裁定「违反规则样式设计. 不符合逻辑的胡乱修改. 无数次这种破坏性操作回退」 |
| `M4` | 重试链：probe 失败降级不阻断（只有 scheme 不支持才是真错）；目标状态由调用方一次落库，retry=`downloading` 且清 error、recover 保留原状态与中断原因；句柄先插后 spawn；前端失败可见 | 本文 §5「重试链（BUG-1221）」；`routes.rs::requeue` / `retry_one` / `recover_engine_tasks`；`useStore.ts::retry`；判据 `verify_bug1221_retry_chain.cjs` B1–B9；git-bug `BUG-1221` | 2026-12-01 截图「WinRust.exe 红色错误徽标 + 重试无效」原话「重试无效,绿标错误仍然存在」；实读 `engine_tasks.db` 该行 updated_at 与 added_at 仅差 23s，证明点击重试零写回 |
| `M5` | 活体时间真源 = `DownloadTask.updated_at`（字节增长才 bump），活体进度每 2s 可控频率落库且清旧 error；解析超时回退原生直连、非超时仍 fail-closed | 本文 §5「活体进度单一真源」；`state.rs::DownloadTask` / `activity.rs::engine_rows` / `routes.rs::spawn_task` / `classify_ytdlp_resolve_response`；判据 `verify_bug1222_progress_state.cjs` P1–P7；git-bug `BUG-1222` | 2026-12-01 两张截图（数秒内 `下载中 2 → 1`、`失败 3 → 4`；WinRust 时间戳恒 `16:20`、速度 `-`）；运行中 DB 行 `downloaded=0/total=0` 且带旧 yt-dlp 超时错误，而 API 显示 11,011,136/12,476,928 |
| `M6` | 新建下载弹窗改三段式几何：header `shrink-0` / body `min-h-0 flex-1 overflow-y-auto` / footer `shrink-0`，长内容下「开始下载」仍可达 | 本文 §6「新建下载弹窗几何」；`AddDownloadDialog.tsx` | 2026-11-30 弹窗内容撑破视口、footer 被挤出（用户报「开始下载点不到」） |
| `M7` | BUG-1199 采纳推荐方案 A + 用户扩展：下载失败分三型（`tg_peer_unavailable`/`tg_message_unavailable`/`tg_non_media`）各自可行动；内容区缩略图失败有专门占位图 + 可见「已删除/不可取」徽标。**原 A 的「清理不可见历史行」改为「标识不删除」**——增量同步只看最新 100 条，物理删除会误删历史；判据含 monitor 零 DELETE 安全不变量 | 本文 §14 #9；`login.rs` / `grammers.rs` / `routes.rs` / `tgReason.ts` / `TgCard.tsx`；`verify_bug1199_tg_unavailable.cjs`；git-bug `BUG-1199` | 2026-12-02「内容区有部分图片视频加载失败……需要有专门的加载失败图片. 如果删除消息需要标识出来. 其余如果没什么问题全案推荐方案走」 |
| `M8` | 「重新下载」与「重试」正交：retry 复活同一任务并靠长度/身份票续传；redownload 显式作废旧字节 + 清续传身份票、同 URL 从头重下，供损坏文件恢复。`Action` 新增 `Redownload`，`actions_for(Download,completed)=[Redownload]`（completed 仍不给 retry）；后端 `POST /api/downloads/:id/redownload` 作用于记录（活体行 409），删 output + 调 core `clear_resume_ticket` + 字节归零后 requeue；前端按 `actions` 契约在 completed 行渲染按钮 | 本文 §5「重新下载」；`activity.rs::Action/actions_for`、`routes.rs::redownload_one`、`orig-core/engine.rs::clear_resume_ticket`、`api/daemon.ts::redownloadDownload`、`useStore.ts::redownload`、`DownloadItem.tsx`；判据 `verify_bug1325_redownload.cjs` S1–S7 + T1–T7；git-bug `BUG-1325` | 2026-12-09「下载缺少重新下载按钮」+ 损坏文件 WinRust.exe 需从头重下、BUG-1323 身份票禁止在损坏文件上续传 |
| `M9` | 新建任务目标文件已存在必须**提交前用户可见**：后端 `POST /api/downloads/probe-path` 复用 add 的落点解析（`resolve_output[_classified]`）与改名规则（`next_free_path`），返回 `exists/resolved/suggested`，纯读无副作用；前端 AddDownloadDialog 防抖预检，存在时显示「将覆盖 / 将保存为 name (1).ext」并联动既有 overwrite 开关。禁止静默改名不告知 | 本文 §6「重名处理」；`routes.rs::probe_path`、`config.rs::resolve_output[_classified]`、`api/daemon.ts::probeDownloadPath`、`AddDownloadDialog.tsx`；判据 `verify_bug1327_rename_prompt.cjs` S1–S6 + T1–T6；git-bug `BUG-1327` | 2026-12-09「新建任务缺少文件存在重名问题处理」；后端本就有 overwrite/自动改名，缺的是提交前用户可见 |
| `M10` | **任务→文件绑定是下载任务域，与 BUG-299（媒体库文件管理页）无关**——两者不是一个域，禁止再互相引用。绑定在后端本就存在：`engine_task.output` 经 `activity.rs::engine_rows` 下发为 `DownloadStatus.dest_path`，阶段 B 自动改名后整条 upsert 最终路径。缺口只在用户可见层：详情 Sheet 不展示 `dest_path`，任务行的打开动作按 `isTauri()` 整块隐藏（WEB 下变成「任务没有文件」的假象）。处置：抽 `useFileActions` 为打开动作**单一实现**（plugin-shell `open` / plugin-opener `revealItemInDir`），任务行与详情共用；详情增「落盘文件」区展示完整路径 + 打开文件/打开目录两颗动作；WEB/无路径不吞按钮，点击给可见原因（纪律：取不到 ≠ 没有）。禁止两处各写一套 IPC | 本文 §5「任务→文件绑定」；`useFileActions.ts`、`DownloadItem.tsx`、`DownloadDetailSheet.tsx`、`activity.rs::engine_rows`；判据 `verify_bug1326_task_file_binding.cjs` S1–S6 + T1–T6；git-bug `BUG-1326` | 2026-12-09「下载缺少任务→文件绑定」；用户纠正「一个是媒体库的错误，一个是下载任务的 BUG，你是怎么关联在一起的？」——撤回此前误联 BUG-299 的裁定 |
| `M11` | CDN 加速语义随任务记录持久化并在 retry/redownload 复活：yt-dlp 会把 GitHub release 换成带签名的 `release-assets` 直链，CDN 前缀代理不了那条长 URL，旧实现在解析后 URL 上派生候选且只存改写后 `url` ⇒ 用户看到直连、重下复用旧直链。新增 `source_url`（用户原始 URL）/ `direct_url`（yt-dlp 直连）/ `accel` / `accel_sources` 四列与老库补列；新建先用原始 URL 派生 CDN 候选、再试解析直链；requeue 从 `source_url` 重解析，探测失败回落 `direct_url` 而非上次 CDN URL；插件仍走通用 `capabilities("resolver")`，零按插件名分支 | 本文 §5「重试链」；`task_store.rs::EngineTaskRecord/ensure_column`、`state.rs::DownloadTask`、`routes.rs::resolve_task_url/retry_url_candidates/requeue/add`；判据 `verify_cdn_retry_semantics.cjs` S1–S4 + L4；git-bug `BUG-992/1325`（同链 NG 复报） | 2026-12-10「这是测试 CDN 代理的解析和下载的，开启 CDN 就完全违背初衷了」「点击后数据不更新」——拒绝系统代理绕过，要求应用内解析/下载链成立 |
| `M12` | 批量浮条从「视口底部居中的选择控制面」改为「右栏内容区底部的动作条」：`SelectionBar` 由 `fixed` 改 `absolute`，锚点由调用方 `relative` 内容区提供（下载域 = `PageTemplate` 根，剧集墙 = `MediaLibraryPanel` 主区）；下载域浮条只保留 `dl-batch-retry` / `dl-batch-cancel` 两个真实动作（数字=可作用集、disabled 同源，BUG-249/976 不变），全选/全不选/清除/计数/统计全部移除；`count` 改为可选 prop（剧集墙/items 仍传、下载域不传）。推翻 BUG-393 的「视口 bottomGap + 必须有全选」口径 | 本文 §4「批量动作条」；`docs/standards/style.md §2`、`context-actions.md` A1/A2；`ui/selection-bar.tsx`、`shell/PageTemplate.tsx`、`DownloadPanel.tsx`；判据 `verify_bug1367_batch_action_bar.cjs` S1–S6 + T1–T5 + `--live`；旧 `verify_bug393_selection_standard.cjs` 口径作废；git-bug `BUG-1367` | 2026-12-14「弹出位置不对，功能不对。是右栏正下方，不是 APP 正下方。是操作按钮，不是选择，然后是无效的操作。没有一个和动作相关的实际操作。设计有问题。」；确认框锁定「只留真实动作按钮」「贴右栏内容区底部」 |

## 变更记录

- 2026-11-09 初版：按 `docs/standards/design-doc-standard.md` 14 章模板建立下载域检索主线，标注真源与 6 项已知缺口。
  起因是用户质询「整理之后更乱了 / 我要看下载，文档在哪里」。不改任何产品代码。
- 2026-11-13：用户第 4 条问询「下载完成后是否需要完整性检查、怎么检查（含普通下载）」。
  在 §7 / §13 挂接 [`decisions/download-integrity-verification-2026-11-13.md`](../decisions/download-integrity-verification-2026-11-13.md)
  （L/D/E 三判据 + 两条链路现状 + A1–A5 改动清单 + 10 条可反向证伪判据），§14 增缺口 #7，
  `download-status.md §1` 补三态规格。实现登记为 git-bug `BUG-949`，**本轮不改产品代码**。
- 2026-11-27：用户复报任务 453 `download failed: media not found` 并追问「重启下APP就不能下了? 这是逻辑问题吧」。真栈比对确认本地 `media_message` 保留 2026-11-09 的视频行、实时 TG 已返回 404/空历史，刷新 dialog 扫描后仍失败；根因是本地快照与实时可用性分叉 + 三类失败被统一映射成 `MediaNotFound`。§14 增缺口 #9，git-bug `BUG-1199` 建档；按用户「点名才动代码」约定，本轮不改产品代码，处置选项 A/B/C 已写入缺口表。同日补充半下载边界：`download_limited()` 在打开 `.part` 前先取消息，源仍在时断流只走续传/慢速原因串，源消失时重试才落到本错误；任务 453 无 `.part`，非半途失败。
- 2026-11-27：用户追问缓存队列归属「下载当前属于TG，谁管理？为什么没有缓存状态？重启APP为什么会丢失？」并判为严重逻辑 BUG。§11 新增缓存队列归属与重启恢复不变量，§14 增缺口 #10，git-bug `BUG-1200` 建档；按 A 方案实现“只恢复本轮被降级的 running，保留墙钟与 `.part`”。
- 2026-12-01：用户报「排序逻辑存在严重问题和错误. 3阶段: 下载中,等待中,暂停/错误. 每阶段按照时间倒序排列.」。
  取证确认旧实现 `dlRows` **只拼桶、桶内一条排序都没有**（行序 = daemon JSON 顺序），且旧三档把 `queued`/`idle`
  与 `downloading` 并列算「在传」、把 `completed`/`cancelled` 摘成独立的 `settled` 组。§5 改写为三阶段 +
  阶段内时间倒序，`dlBuckets.ts` / `ingestGroups.ts::rank` / `DownloadPanel.tsx` 同步落地，新增判据
  `verify_dl_sort_three_phases.mjs`（7 条，含 `--teeth` 反向证伪）。git-bug `BUG-1214`。
- 2026-12-01（同日二次修复）：用户截图「暂停 / 错误 16」判为「违反规则样式设计、不符合逻辑的
  胡乱修改、无数次这种破坏性操作回退」。根因：BUG-500 已撤销的分区标题行在 BUG-1214 恢复
  排序时被一并加回。处置：从 `DownloadPanel.tsx` 移除 `kind:'section'` 行型、`TaskRow`、
  `dl-section-*` testid 与 `download.section.*` 文案调用，三阶段排序原样保留；判据增 S7
  专判「无标题行」， locales 删除三个失效键。BUG-500 撤销决定继续有效。
- 2026-12-01：用户截图 `WinRust.exe`（红色「错误」徽标、GitHub release 直链、取消/重试/删除）
  报「重试无效,绿标错误仍然存在」。实读 `engine_tasks.db` 该行 error 为 yt-dlp 20s 读超时、
  updated_at 仅比 added_at 晚 23s（重试零写回）。根因链：新建时 yt-dlp 对直链抓网页超时 fail-closed；
  重试时 `requeue → probe_url` 重新探测同一源站，超时即 502，前端裸 `await` 吞掉异常；
  即便 probe 成功，`error` 字段不清、`spawn_task` 早于句柄插入造成终态竞态。
  处置：probe 降级、状态/错误一次落库、句柄先插后 spawn、重试失败显式上报。
  git-bug `BUG-1221`；判据 `verify_bug1221_retry_chain.cjs`。
- 2026-12-01：用户两张截图报「下载状态乱跳不稳定 / 下载高频率失败,无法正常处理,完成」。
  实证：活体 API 显示 11 MB 进度而库行仍 0/0 + 旧 yt-dlp 错误；活体 `updated_at` 恒等于 `added_at`；
  TG 组 `tg:479` 8/9 条完成后单条 503 拉整组失败。处置：活体时间/字节哨兵、2s 可控频率落库、
  解析超时回退直连（非超时仍 fail-closed）。git-bug `BUG-1222`；判据 `verify_bug1222_progress_state.cjs` P1–P7；
  真栈隔离 daemon 回读 + CDP 活体截图（`verify_shots` 外，证据仅本地）。
- 2026-12-02：用户「BUG-1199 这点有扩展……内容区有部分图片视频加载失败……需要有专门的加载失败图片. 如果删除消息需要标识出来. 其余如果没什么问题全案推荐方案走」拍板方案 A。实现：三类 typed `ClientError` + `download_limited`/`media()` 四分支分型 + ApiError 保留 typed 串；前端 `classifyTgReason` 三 token 专属 reason 与短标签；内容区缩略图 `onError` 熔断 → 专门失败占位图 + 可见「已删除/不可取」徽标。**安全裁定：不物理删除本地行**——增量同步只取最新 100 条，物理删除会误删历史；改为 UI 标识（C10 安全不变量钉死）。判据 `verify_bug1199_tg_unavailable.cjs`（10 静态 + 7 变异全红）、`cargo test -p orig-media --lib` 新增单测、tsc PASS。顺带修复 BUG-1215 遗留的 `EpisodeEdit` 夹具缺 `poster_frame_index`（pre-existing，阻塞整个 lib test 目标）。

- 2026-12-09：用户报「下载缺少重新下载按钮 / 任务→文件绑定 / 新建任务重名处理」三项。裁定 M8（重新下载）：重试与重新下载是两个正交动作，不得合并；重下必须显式丢弃身份票（BUG-1323），禁止在损坏文件上续传。任务→文件绑定（BUG-1326）、重名处理（BUG-1327）另单跟踪，按各自规格闭环。
- 2026-12-09：裁定 M9（重名处理）。后端本就有 overwrite 与自动改名，唯一缺口是提交前用户不可见。处置为纯读预检端点 + 弹窗提示；预检与 add 共用落点/改名规则（单一真源），禁止两套算法各算各的。真栈 19795 隔离 daemon 验证：`probe-test.bin` 存在 → `suggested=probe-test (1).bin`；不存在 → `suggested=null`。判据 12/12，反向 6/6 全红。
- 2026-12-09：裁定 M10（任务→文件绑定）。**撤回此前把它误联 BUG-299 的裁定**——用户明确指出「一个是媒体库的错误，一个是下载任务的 BUG」。重查确认后端 `engine_task.output` → `DownloadStatus.dest_path` 早已绑定，真正缺口是详情不展示 + 行动作被 `isTauri()` 门控吞掉。处置为共享 `useFileActions` 单一实现 + 详情「落盘文件」区；WEB/无路径保留按钮并给可见原因。判据 12/12、反向 6/6 全红，tsc + vite build PASS；12 个语言包文案补齐（含 zh-HK/zh-TW 此前漏掉的 M8/M9 四条）。
- 2026-12-14：裁定 M12（批量动作条）。用户截图「已暂停」档浮条横跨左导航、压状态栏，且 8 个元素里 6 个是选择/统计控件。确认框锁定两点：只留真实动作按钮、贴右栏内容区底部。推翻 BUG-393 的视口锚点与「必须有全选」口径（对应旧判据改为作废声明）；`SelectionBar` 改 `absolute` + 调用方 relative 锚点，`count` 变可选；下载浮条只留重试/取消。判据 7/7 + 牙齿 5/5。
