---
status: draft
author: AI（架构整理）
date: 2026-11-26
topic: download
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
scope: 下载模块（含daemon引擎、TG缓存入库、stream-ingest在线流三套）的开发现状、四类状态、优化重构方向与优先级
---

# 下载模块 · 开发现状与路线图（2026-11-26）

> **本文定位**：跨三套下载执行链路的**内部维护档（draft）**，回答「做到哪了、统一面为什么停、下一步先做什么」。
> **功能检索主线仍是** `docs/design/specs/feature-download.md`（条目 → 按钮 → 展示 → 组件 → 接口 → 频率 → 字段），单域标准在 `docs/standards/download-{api,status,progress,row}.md`。本文不复制字段表与端点契约。
> **最新前置裁定**：BUG-1186 `1681e91` 选 C「暂停实现，三份文档当输入」（M1）；复核结论见 `decisions/download-unification-blocker-evaluation-2026-11-26.md`（下称「复核档」）。

---

## 0. 一屏速查（我要查 X → 去哪）

| 我要… | 去哪 |
|---|---|
| 看下载域端到端检索链路 | `docs/design/specs/feature-download.md §0` |
| 看接口/状态/进度/行契约 | `docs/standards/download-api.md` / `download-status.md` / `download-progress.md` / `download-row.md` |
| 看三套下载模块的 CASE 全表 | `docs/design/architecture/three-download-modules-flow-analysis.md §3`（A01–A13 / B01–B14 / C01–C14） |
| 看统一面为什么暂停、14 项阻断 | `docs/design/specs/download-unified-view-implementation-2026-11-25.md` 头部 + BUG-1186 |
| 看复核后的隐藏问题 H1–H10 与修复路径 | `docs/design/decisions/download-unification-blocker-evaluation-2026-11-26.md §11` |
| 看 L/D/E 完整性裁定 | `docs/design/decisions/download-integrity-verification-2026-11-13.md` |
| 看 aria2 / BT / CDN 后端裁定 | `docs/design/decisions/aria2-backend-and-cdn-accel-2026-11-14.md` |
| 看本文的状态与排期 | 下文 §2 / §6 |

---

## 1. 模块边界与维护约定

### 1.1 本文覆盖 / 不覆盖

- **覆盖**：三套链路（① daemon 原生引擎任务；② TG 缓存入库 `cache_task`；③ stream-ingest 在线流插件任务）的**展示统一面、状态/档位真源、可靠性与完整性**现状和排期。
- **不覆盖**：单套链路的业务细节（→ `feature-download.md` / `feature-tg.md` / `feature-stream-ingest.md`）、插件系统自身的能力与生命周期（→ 插件模块文档）、OHC 写入与播放（→ OHC 模块文档）、下载弹窗的视觉标准（→ `docs/standards/`）。
- **与另两模块的交界**：① 插件任务是统一面的第三路来源，插件契约真源归插件模块、任务映射真源归下载模块；② OHC 创建入口虽在转码面板，但不产生下载任务，两条链路不合并。

### 1.2 状态口径

本文四类状态描述**产品代码/交付物**，与文档 front-matter 的 `draft/decided/blocked/implemented` 无关。注意：`download-unified-view-implementation-2026-11-25.md` 的 `blocked` 是**文档状态**，其 §0「遍历制强于注册制」的推论已被复核档撤回（M3），不能当现行结论执行。

| 分类 | 判据 |
|---|---|
| **已完成** | 有代码/规格可指认且有判据，含已落地的统一面局部与后端能力 |
| **待评估优化** | 已跑但性能/体验/覆盖有余量，未裁定动工 |
| **待重构** | 协议/状态/真源层需改造，通常牵涉多文件与语义等价验收 |
| **计划未实现** | 已列 T/DLU/L 任务表但代码零实现或明确暂不开工 |

### 1.3 维护约定

1. 条目状态只在 §2 改；进度/结论变化追加 §8 变更记录，不在正文别处另写状态。
2. 稳定编号沿用源档：`DLU-T01~T06`（10-16 统一评估）、`T01~T10`（复核档）、`H1~H10`（隐藏问题）、`A1~A5`（完整性）、`L0~L5`（BT 施工序）；新增事项用 `DL-N`。
3. **三份输入档的「有效 / 作废」关系只在本文 §3.2 与复核档 §13 维护**；不改写输入档正文（`design-doc-standard.md §3.2` 勘误纪律）。
4. 代码行号标「截至 2026-11-26 实测」。`engine.rs`、`grammers.rs` 已有明显漂移（例：`finish_into_blob` 文档标约 1299、实测约 2199），改证据前先复核。
5. 缺陷状态以 git-bug 为准（BUG-949 / BUG-1186 等）；本文只引用编号，**不建 `BUG-*.md` 镜像**。

---

## 2. 当前实现状态（四类）

### 2.1 已完成

| # | 项 | 证据（截至 2026-11-26） | 判据 |
|---|---|---|---|
| D-01 | 下载域检索主线与横向标准 | `feature-download.md`（status: decided，§0 速查表）；`download-api.md` / `download-status.md` / `download-progress.md` / `download-row.md` 均为 enforced/active | 按 §0 能一路查到字段与频率 |
| D-02 | 六状态词与行视觉契约 | `download-status.md §1`（六状态词）；`download-row.md §1/§2.1`（选择框四态、双面同源） | 状态/行渲染不再各写一套 |
| D-03 | 普通下载长度闸门 + sha256 落库 | `orig-core/src/engine.rs::mark_done_by_len`（约 435）、`OrigError::Integrity("length mismatch…")`（约 476-477）、sha256 failed（约 486）、`compute_sha256`（约 666） | 短文件不得判完成；BUG-711 已落地 |
| D-04 | 2s 活动节拍 + SSE 差分（单一同步通道） | `state.rs::activity_watch`（约 915，仅订阅者在场时 `collect(All)`）；`routes.rs::events`（约 1204-1236）；前端 `useStore.ts` 约 640-697 统一消费 | 不需要第二套回调/注册通道 |
| D-05 | CDN 后端与 aria2 过渡施工 | `aria2-…2026-11-14.md` §7.5 先 aria2、原生 BT 暂不开工；§变更记录载 BUG-991/992 已落地 | CDN 后端可用；HTTP 永不走 Mode B |
| D-06 | 代理面板 | `feature-proxy-panel.md`（decided，BUG-948 实现）；`SettingsPanel.tsx` / `api/daemon.ts` / daemon config+routes | 启动/关闭、归属三类可见 |
| D-07 | 下载显示统一的前端部分 | `download-unification-assessment-2026-10-16.md` 的 DLU-T01~T04 已落地（10-16 档 `landed-in`） | 行结构/明细 Sheet/按钮组三统一（前端侧） |
| D-08 | 动作真源集中 | `activity.rs::actions_for`（约 857-890）与 `is_in_transit`（约 900） | 动作按 kind/状态集中判定，不散写在 UI |
| D-09 | 完整性裁定规格 | `download-integrity-verification-2026-11-13.md` L/D/E 三正交判据 §1；A1/A2/A5 必做、A3 可选、A4 不做 | 规格已定（代码缺口另见 §2.4） |

### 2.2 待评估优化

| # | 项 | 问题与证据 | 关联 |
|---|---|---|---|
| E-01 | 自适应分片与慢段救援 | `download-managers-comparison-2026-11-13.md §7.2`；`download-landing-decoupling §1` R8 | 需基准 harness 先行（P0 前置） |
| E-02 | CDN 六抓手（边缘即 Source / HTTP2 / 连接轮换） | `download-landing-decoupling §1` R9 裁定「Surge 内核恒定、HTTP 永不走 Mode B」，当前仅部分覆盖 | 同上 |
| E-03 | 基准 harness | `download-landing-decoupling` §83/:111 标记为 P0 前置，尚未建 | 未建前不做性能结论 |
| E-04 | 扩展形态 | 浏览器扩展 / MCP / Headless / CLI（`download-managers-comparison §8`） | 需求驱动 |
| E-05 | 条目级排除后端能力 | DLU-T05（10-16 档 §四），前端已统一但 orig-tg 无条目级排除标记与 total 重算 | 另档实现 |
| E-06 | 计划项口径校准 | `three-download-modules-flow-analysis.md` 的 41 CASE 是 proposed 模型，头部已暂停实现；P1-7「插件重启后 id 从 1 重来」与现网插件不符（真实 id = `ingest-<内容id>-<Date.now()>`），须改写而非照抄 | 复核档 §14 |

### 2.3 待重构

| # | 项 | 改造范围与证据 | 关联 |
|---|---|---|---|
| R-01 | 下载统一面（第三路来源接入） | `download-unified-view-implementation-2026-11-25.md` 状态 `blocked`：6×P0 + 8×P1/P2；BUILD 暂停 | BUG-1186；本文 §5 |
| R-02 | 真相源从「拉取」改为「账本 + 对账」 | 插件任务只在进程内存 Map（`lib/ingest.js:237`），插件重启即失；`capabilities()` 只返回 enabled 插件（`plugins.rs:357`）；遍历只解决发现，不解决任务完备性（M3） | 复核档 H1/H9；路线 A |
| R-03 | 状态/档位单一真源 | `api/daemon.ts::toEngineStatus`（约 214-225）把任意 `ActivityTask.status` 强转成 `DownloadStatusValue`；`dlBuckets.ts` 以 `DownloadStatusValue` 为约束；侧栏计数只看 `downloads` 投影 | T05；H6 |
| R-04 | TG 第二套进度源 | `TgPanel.tsx:1346-1366` 直连 `getCacheTask()` → `/api/tg/cache/tasks`，与 `activityRows` 并发两套；`albumProgressHoldRef` 过渡窗有语义差，不能一句「删 HTTP 拉取」替代 | T08；H7 |
| R-05 | last-known 泛化 | `useStore.ts` 约 653-669 只对 `kind==='cache'` 保留最后已知行；插件不可达时整批 removed | T07；H5 |
| R-06 | 读路径共性抽取 | `routes.rs::any_plugin_data`（约 3386）的 base_url 校验 + HTTP 转发与 `activity.rs` 的插件拉取必须共用内部函数，禁止第二套；插件 `[service] timeout_ms=600000` 不能继承到 2s 节拍 | T06；H4 |
| R-07 | 三套「插件」注册表桥接 | `aria2-…2026-11-14.md` §0/:72 提到的多套注册来源需归一 | 评估档 |

### 2.4 计划中未实现

| # | 项 | 任务编号 / 前置 |
|---|---|---|
| N-01 | 原生 BT 后端 | aria2 档 §7.5 P3「暂不开工」；`bt_backend=aria2|native` 中 `native` 未就绪返回 422 |
| N-02 | BUG-949 完整性两处代码缺口 | 普通下载 E（源侧摘要）措辞越界；TG `grammers.rs::finish_into_blob`（实测约 2199）缺 `bytes == total` 闸门；A1/A2/A5 已裁定，代码未改 |
| N-03 | DLU-T05/T06：条目级排除与后端 total 重算 | 10-16 档 §四，另档实现 |
| N-04 | BT 引擎 D1/D2/D3 与 L0–L5 施工序 | `bittorrent-extension-assessment-2026-09-29.md §5/§6.1` |
| N-05 | Mode A 双向推送 + 持久 bitfield | aria2 档 §63 判 ❌ 未落地 |
| N-06 | BUG-1186 T01–T10 全链（含 daemon 任务账本、验收夹具） | 复核档 §11.4；D1/D2/D3 待裁定 |
| N-07 | 端到端流程/原型、插件行字段槽位示意 | `feature-download.md §12`；`blocker-evaluation §12`（D1 裁定后再画） |
| N-08 | 插件进程看门狗与 last-known 提示 | H8/T09（与插件模块 §5.2 联动） |

---

## 3. 现状说明与存在的问题

### 3.1 三套链路与统一面现状

1. **daemon 原生引擎任务**（A01–A13）：`orig-core/engine.rs` 执行，daemon 路由 `routes.rs::add`（约 633）/`do_action`（约 1080）/`bulk_action`（约 1019）管理；有长度闸门与 sha256。
2. **TG 缓存入库**（B01–B14）：`orig-tg` 的 `cache_task`，`grammers.rs::finish_into_blob`（实测约 2199）flush → hash → rename；**缺 `bytes == total` 完成闸门**（BUG-949）。
3. **stream-ingest 在线流任务**（C01–C14）：插件进程内存 `Map`（`lib/ingest.js:237`），经 `GET /api/plugin/<id>/tasks`（回环代理 `routes.rs:3386`）暴露；真实载荷 `{rows:[{id,kind,title,status,progress,note}]}`，没有 `refId`/`verbs`/`tasksPath`/`createdAt`。
4. **聚合层**：`activity.rs::collect`（约 438）/`merge`（约 584）产出 `TaskView` 与 `SourceCounts`，`activity_watch` 2s 推 SSE 差分；前端 `useStore.ts` 消费，但只投影 `kind==='download'` 到 `downloads`，插件行需留在 `activityRows` 并按 kind 分派。

统一面**未实现**：`download-unified-view-implementation-2026-11-25.md` 状态 `blocked`，其 S1/S2/S3 的分期判据仍有效方向，但 §0 的「遍历制强于注册制」已被复核档撤回（M3）。

### 3.2 输入档的有效 / 作废关系（必读）

| 文档 | 仍有效 | 已作废 / 需改写 |
|---|---|---|
| `three-download-modules-flow-analysis.md`（`model-proposed`） | 三套链路定义与 41 CASE（A/B/C）作为取证地图 | 头部「暂停实现」；不得把 proposed 模型当施工规格 |
| `download-unification-evaluation-2026-11-25.md`（`superseded-input`） | 「协议/展现层统合、执行层不统合」的方向 | §3 推荐的 B 路线（被推翻）；只作历史输入 |
| `download-unified-view-implementation-2026-11-25.md`（`blocked`） | S1/S2/S3 分期思路、部分落点表 | §0「遍历强于注册」推论、`refId`/`tasksPath` 字段猜测、新建 `PluginTaskRow`（违反 BUG-1185） |

### 3.3 问题清单（按严重度）

| 级别 | 问题 | 证据 / 后果 |
|---|---|---|
| P0-1 | 任务真相源缺口 | 插件内存任务重启即失、停用即被过滤（H1/H9）；「绝对全部」不能靠遍历保证 |
| P0-2 | 契约字段臆测 | 实现档按 `refId`/`tasksPath`/`total=100` 写映射；与 `taskRows()` 真实载荷不符（H3） |
| P0-3 | 回调两层含义被压缩成一条 | 同步机制 vs 归属方向未拆（M4/H2）；T02 无法定稿 |
| P0-4 | 类型层谎言与计数漏项 | `status as DownloadStatusValue`；侧栏计数不含插件行（H6） |
| P1-1 | 超时/阻塞/并发 | 复用 `proxy_plugin_get` 继承 600s 超时，2s 节拍被拖死；同步磁盘 IO 进 async（H4） |
| P1-2 | 降级保留只认 cache | 插件不可达时行被 removed（H5） |
| P1-3 | TG 双进度源语义差 | `activeTask + queuedTasks` 是单飞语义，不等于 `activityRows` 全量；hold 过渡窗需保留（H7） |
| P1-4 | 插件进程无看门狗 | 进程死亡无提示、任务全失（H8） |
| P1-5 | 完整性缺口 | BUG-949：TG 短文件可能被判完成；普通下载 E 语义越界 |
| P2-1 | 灰度兼容边界未定 | 现网插件 v0.2.1 无新字段；未知 verb 可能变假按钮（H10/D3） |
| P2-2 | SSE 噪声与 scope 双口径 | P2-12/P1-11；`scope=active` 是否从统一列表移除未定 |

---

## 4. 优化与重构的目标和方向

### 4.1 目标（可度量）

| 目标 | 判据（反向证伪） |
|---|---|
| 「全部下载」绝对全部 | 插件重启、停用、进程死亡三种故障下任务行仍可见（最后已知 + 来源标记）；任一消失 ⇒ FAIL（复核档 §13.1） |
| 单一进度源 | 注入两条不同进度，界面只显示 `activityRows` 那条；TG 面板与下载面板同源（T08/H7） |
| 不新建第三套行组件 | 复用既有 `DownloadItem` 行，按 kind 选择字段槽；出现 `PluginTaskRow` 之类新组件 ⇒ FAIL（BUG-1185） |
| 故障不扩散 | 注入 hang 插件服务，2s 节拍仍产出 download/cache 两路；否则 H4 成立 |
| 类型诚实 | 插件状态不翻译成引擎状态、不 `as DownloadStatusValue`；`tsc --noEmit` 通过且计数含插件行 |
| 完整性口径 | 只有 L∧D∧E 全成立才叫「已校验」；TG 短文件不得判完成（BUG-949） |
| 装配可回滚 | 任一反向夹具 FAIL 必须 exit 1；不污染 `%LOCALAPPDATA%\OrigHub\tg\plugins` |

### 4.2 方向与红线

- **协议/展现层统合，执行层不统合**：三套字节获取引擎（引擎原生 / TG / 在线流）跨进程且参数零重合，不合并执行（`download-unification-evaluation §0` 仍有效部分）。
- **单一真相源 = daemon 账本 + 轮询对账**（推荐 A）：HTTP 回调只作可选加速，不是唯一同步通道；已有 2s `activity_watch` + SSE 差分不能再加第二套通道。
- **回调拆两问**（M4）：①同步机制（内部回调 vs HTTP 端点）；②归属方向（模块申报 vs daemon 拉取）。两问分别裁定，未定不写读路径。
- **插件声明不可信**：`verbs` 映射进本地 `Action` 白名单；未知状态归「待处理」不消失；插件 PILL 名称取 manifest `label`，不回退裸 id。
- **短超时 + 隔离**：插件读路径独立 800ms–2s 客户端，按实例建 `SourceHealth`，失败按插件隔离；禁止继承 `[service] timeout_ms=600000`。
- **先条款、再代码、再反向验收**：BUG-1186 三闸顺序不可颠倒；解除暂停前不动产品代码。

---

## 5. 尚未实现部分的设计思路与预期方案

### 5.1 路线 A vs B（推荐 A）

| | A. daemon 侧持久任务账本 + 可选回调（推荐） | B. 纯遍历 + 插件侧持久化 |
|---|---|---|
| 做法 | daemon 存 `plugin_tasks`（最近已知 TaskView + 来源 + 失效标记）；插件提交时登记，2s 轮询对账；HTTP 回调可选加速 | daemon 每次现拉插件 `/tasks`；插件把任务写 `<root>/data/tasks.json` 恢复 |
| 绝对全部 | 成立：来源不可达/停用仍显示 last-known | 不成立：停用或未升级插件时行消失 |
| 跨仓改动 | 插件侧可后置（先登记视图） | 必须同时改插件并要求用户重装 `.ohplug` |
| 代价 | 新增表与失效语义，账本与插件态需对账 | hub 改动小，可靠性外包给插件版本 |
| 判据 | 重启/停用/进程死亡三态下行不消失 | 同样三判据必然 FAIL |

**建议**：选 A；B 只作为插件未升级期的降级兼容路径，不作为终态。D1 未裁定前不写 daemon 账本表结构。

### 5.2 契约、字段与状态

1. **契约真源**：以 `stream-ingest.ohplug` v0.2.1 实包解析为准，不再手写猜测。路径真源统一（建议 capabilities 增 `tasksPath`，`ui/list.json` 引用同一约定）；capability `version` 作闸门。
2. **全字段映射**：`TaskView` 30+ 字段逐项写「来源或显式 `None`」，含 `group_key`/`updated_at`/`itemBytes*`；禁止把 `total=100`/`done=progress` 伪装成条目数。
3. **状态词表**：插件原生 `running/done/error` 原样进 `TaskView.status`，不翻译；在途判定按 kind 分派——`running` 与 `error` 均算「停滞在途」，`done` 为终态；新 `taskBucket(kind,status)` 是档位唯一真源，不靠强转。
4. **动作**：S1 `actions=[]`（v0.2.1 无 cancel/retry，禁止假按钮）；S2 按 verbs 白名单映射，插件声明不原样下发。
5. **降级**：来源不可达时行保留 last-known + 横幅直出原因；插件 PILL 名称取 manifest `label`。
6. **看门狗**：`state.rs` 巡检纳入 `plugin_children`，进程退出 15s 内提示；不恢复外部守护、不与 daemon 保活共用主人。

### 5.3 分期与反向证伪

| 阶段 | 交付 | 反向判据 |
|---|---|---|
| T01–T04 前提与规格 | 复核入 BUG-1186 评论；三档头部标有效/作废；任务契约 spec；全字段映射 | 映射表每字段可指到真实载荷；违反即 FAIL |
| T05–T07 hub 接入（S1） | `taskBucket` + 短超时读路径 + 前端行复用/降级保留 | hanged 插件不拖死节拍；停用/不可达行不消失；无第三种行组件 |
| T08 TG 单进度源 | 以 `activityRows` 派生 `activeTask/queuedTasks`，保留 hold 语义 | 注入两条不同进度只显示同源那条；改前/改后 UI 逐字段一致 |
| T09–T10 账本与验收 | daemon `plugin_tasks` 账本 + `ORIG_TG_DATA` 隔离夹具 | 重启/停用/进程死亡三态行不消失；夹具 FAIL exit 1；不污染真实插件目录 |
| 插件侧 S2/S3（跨仓） | `capabilities/tasks.json` 补 `tasksPath`/verbs；任务持久化；cancel/retry 端点 | 需插件发版 + 用户重装 `.ohplug`，不升级时 hub 仍能 S1 只读展示 |

### 5.4 完整性（BUG-949）预期方案

- 普通下载：L（长度）与 D（本地指纹）已覆盖，但 UI 措辞不得越界成「已校验」；E（源侧期望摘要）按 A1/A2/A5 最小改动补齐口径。
- TG：`finish_into_blob` 在 flush/hash/rename 前加 `bytes == total` 完成闸门；短文件不得判完成。
- 判据：只有 L∧D∧E 全成立才显示「已校验」；只有 L∧D 显示「已记录指纹」（`download-integrity-verification §1/§5`）。

---

## 6. 后续开发计划与优先级

### 6.1 优先级判据

- **P0**：解封前提（契约 + 三档有效/作废关系）与完整性安全缺口（BUG-949）——不做这些，后面代码必然返工或口径失真。
- **P1**：状态档位与读路径（S1 可独立先做，hub 内约 5 文件、不改插件），随后降级保留与行复用。
- **P2**：TG 单进度源等价替换（语义置换，回归面大）、账本与验收夹具。
- **P3**：跨仓插件发版（S2/S3）、原生 BT、DLU-T05/T06、Mode A、扩展形态。

### 6.2 路线表

| 批次 | 优先级 | 事项（稳定编号） | 前置依赖 | 退出条件 |
|---|---|---|---|---|
| 1 前提校准 | P0 | T01（复核入评论 + 三档标有效/作废）；BUG-949 A1/A2/A5（可并行） | 无（文档 + 小改动） | 14 项 + H1–H10 逐条标「已消/不适用 + 理由」；完整性口径不再越界 |
| 2 契约定稿 | P0 | T02 + T04（任务契约 spec + 全字段映射）；D1/D2/D3 裁定 | 批次 1；BUG-1186 拍板 | spec 定稿；字段逐项有真实来源或 `None`；两问裁定分别落契约 |
| 3 状态与读路径 | P1 | T05 + T06（taskBucket/档位 + 短超时独立读路径）；H1 账本规格（T03） | 批次 2 | 插件行进入 activityRows；hanged 插件不拖节拍；档位同源 |
| 4 前端接入（S1） | P1 | T07（泛化 last-known + 复用行 + PILL 按实例）；R-04 计数入口 | 批次 3 | 无第三种行组件；计数含插件行；来源不可达时行不消失 |
| 5 单进度源 | P2 | T08（TG 同源替换 + hold 语义）；T09（看门狗 + 提示） | 批次 4 | 改前/改后 UI 逐字段一致；进程死亡 15s 内提示 |
| 6 账本与验收 | P2 | T09 账本（`plugin_tasks`）+ T10 反向夹具 | D1 裁定为 A | 三故障态行不消失；夹具 FAIL exit 1；`ORIG_TG_DATA` 隔离 |
| 7 跨仓与扩展 | P3 | 插件 S2/S3（发版 + 重装）；BT 原生；DLU-T05/T06；Mode A | 用户确认升级前置；各独立裁定 | 插件升级可回滚；BT `native` 就绪后才启用 |

> **改动面（M5，按消费点实读）**：hub 内约 12–15 个文件，中等偏大；核心在 `activity.rs` 与前端投影层，真正大头是账本语义、跨仓发版与反向夹具，不是代码行数。T01–T04 纯文档 0 产品代码；S1 约 5 个 hub 文件可独立先做。

### 6.3 未决项（待拍板，三段式）

- **D1 · 任务真相源**
  - 现象：实现档用遍历代替注册，插件重启/停用后任务行消失，与「绝对全部」冲突。
  - 处置：推荐 A（daemon 账本 + 轮询对账，回调可选加速）；B（纯遍历 + 插件持久化）仅作未升级期兼容。
  - 请求：是否裁定 daemon 侧建持久任务账本？
- **D2 · 回调的两层含义**（与插件模块 §6.3 同一项）
  - 现象：「回调针对各模块同步需求」被删；注册方向也未定。
  - 处置：①内部同步 + HTTP 可选加速；②模块申报为准、轮询兜底。
  - 请求：确认两问各自答案；未确认前 T02 不定稿。
- **D3 · 插件未升级兼容边界**
  - 现象：现网 v0.2.1 无新字段，S2/S3 需插件改版并重装。
  - 处置：S1 先按旧包可运行（只读 `rows`、无按钮）；S2/S3 要求插件发版并记录最低版本。
  - 请求：是否接受「S2/S3 必须升级 `.ohplug`」作为上线前置？

---

## 7. 跨模块边界与依赖

| 相关模块 | 交界点 | 纪律 |
|---|---|---|
| 插件 | `/tasks` 契约、capabilities 路径真源、verbs 白名单、进程看门狗 | 契约由本文批次 2 定稿（D2 前置）；能力/生命周期真源归插件模块文档；未知 verb 不生成按钮 |
| OHC | 转码面板同时承载 OHC 创建与插件页；无共享下载任务 | 不为 `.ohc` 新建下载执行引擎；OHC 写入不进入 `activityRows` |
| TG | TG 缓存入库是第二路来源，单进度源替换影响 TG 面板 | `albumProgressHoldRef` 过渡窗语义保留；改前/改后 UI 逐字段等价才准替换 |

---

## 8. 验收与证据索引

- 判据真源：复核档 §13（解除暂停五门槛）、`download-integrity-verification §5`（10 条反向判据）、`feature-download.md §13`。
- 验证脚本：`scripts/verify_bug1186_*.py|cjs`（待建，T10）；`ORIG_TG_DATA=<tmp>` 装/卸/启停插件隔离；`activity_watch` 节拍注入 hang 插件测试。
- 缺陷编号（仅引用，**不建镜像档**）：BUG-1186（`1681e91`，OPEN / stage:分析，暂停实现）、BUG-1185（一功能一样式）、BUG-949（完整性）、BUG-711（长度闸门）、BUG-948（代理面板）、BUG-991/992（CDN/aria2 施工）、BUG-176/318（来源不可达保留语义）。
- 三份输入档路径见复核档头部；本文 §3.2 维护其有效/作废关系。

## 讨论节点台账

> 本表代号取自 `download-unification-blocker-evaluation-2026-11-26.md` 台账（M1–M5）。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M1` | 实现暂停，三份文档只作输入 | BUG-1186 `1681e91` 现象段、三档头部；本文 §0/§6 | 用户 2026-11-26「选 C，暂停实现」 |
| `M2` | P0-1「无源码」前提部分推翻：源码与 `.ohplug` 在本机兄弟目录，但契约与猜测不符 | 复核档 §11.1/§14；本文 §3.3 | 本轮实读 `projects/orig-hub-stream-ingest` 与 ohplug 解包 |
| `M3` | AI 撤回实现档 §0「遍历制强于注册制」在任务完备性上的推论；遍历只解决发现，不解决真相源 | 复核档 §1/§11.3；本文 §3.2/§5.1 | 对照 `lib/ingest.js:237` 与 `plugins.rs:357` 后 |
| `M4` | 回调疑问拆成「同步机制」与「归属方向」两问，不再合并为一条待拍板 | 复核档 D2；本文 §6.3 | 复核 P0-2 时发现两层语义被压缩 |
| `M5` | 改动面按消费点实读：hub 内中等偏大（12–15 文件），大头是账本语义与跨仓发版 | 复核档 §16；本文 §6.2 | 用户 2026-11-26「改动哪些地方？改动大不大？」 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-26 | 初版：按四类状态梳理下载三链路现状，登记三份输入档有效/作废关系，汇编 T01–T10 为分级路线 | 本文 §2/§3.2/§6；真源档见 §0 |
