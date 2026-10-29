---
status: active
scope: 插件系统四类型（service/binary/library/script）落地里程碑
date: 2026-10-29
owner: BUG-238（插件化 epic）+ BUG-521（类型模型）
contract: docs/standards/interfaces.md §1.6（数据供给 pull/push）+ §1.7（类型模型 kind）
supersedes: 无（首次成文；与 module-restructure-2026-10-13/tasks.md §M7 的关系见下）
---

# 插件系统里程碑计划（M-P0 ～ M-P4）

> 立项（用户 2026-10-29）：「插件分 4 种：单体二进制（ffmpeg 这类外部程序）、库（lib 库，
> 程序可直接调用）、脚本（纯 WEB 脚本）、二进制服务（TG 这种支持服务）。把文档入库，
> 建立里程碑计划，BUG 追踪。」
>
> 类型模型已入库 `interfaces.md` §1.7（kind 维度）；数据供给契约在 §1.6（provides/pull/push）。
> 两维度正交：kind 决定装载/调用/隔离方式，provides 决定供什么数据。

## 里程碑总表

| 里程碑 | 内容 | 追踪 BUG | 排期 | 前置 | 状态 |
|---|---|---|---|---|---|
| **M-P0** | B 通道数据化：activity 事件带差分载荷 `{rev,rows,removed,sources}`（A/B 刷新模型地基） | BUG-520 | 2026-10-31 | 无（标准已批准） | pending |
| **M-P1** | 类型模型 + 注册表泛化：`PluginSpec {id,label,kind,provides}`；pull 路由与 push 端点落地；**清除 collect/tg_control/source_health/tg_supervise 四处 `tg:` 硬编码**（TG 以 service 型首个用例回归验证） | BUG-521 + BUG-238(M7-T01/T02) | 2026-11-05 | M-P0 | pending |
| **M-P2** | ffmpeg 以 **binary 型**接入（用户裁定最高优先级）：按任务 spawn、退出码/stdout 回报、转码开始/完成/失败走 push、产物进受管根；设置/安装面（BUG-237）+ 诊断面（BUG-302）+ 转码缺失修复（BUG-122 联动） | BUG-238 + BUG-237/302/122 | 2026-11-08 | M-P1 | pending |
| **M-P3** | 回归判据验收：「TG 改成 BB 还能用」——注册一个 drive 型试验桩插件（service 型第二例），前端与 daemon 代码零改动可用；§1.6/§1.7 判据全过 | BUG-238(M7 出口判据) | 2026-11-12 | M-P2 | pending |
| **M-P4** | script 型（web 壳沙箱能力清单+安全边界）与 library 型（FFI ABI 稳定边界+隔离方案，默认拒绝进程内直载）——**需先批设计再排期**，2027-Q1 前不开工 | 届时新建档 | 2027-Q1（待批） | M-P3 | blocked |

## 各里程碑验收判据（非恒绿）

- **M-P0**：空闲 30s 零 HTTP 请求；活动期单客户端 `scope=all` 请求 ≤1 次（进入时）；活动窗 wire 传输 <10KB（现状 ~3.5MB）。数据面判据，见 data-refresh.md §9。
- **M-P1**：`grep -rn '"tg:' crates/orig-daemon/src` 零命中（四处硬编码清除）；PluginSpec 无 kind 字段编译失败（类型进契约）；ffmpeg 桩以 binary kind 注册、不 spawn 常驻进程、不占端口。
- **M-P2**：转码任务在 `/api/downloads` 以 `kind:"ffmpeg"` 行可见（走 §1.6 pull 或 push 均可，离散事件 push）；HEVC 实时转码链路打通（BUG-122 的 27.6% MPEG-TS 误命名样本可播）；BUG-237 设置面有 ffmpeg 安装/路径配置。
- **M-P3**：试验桩插件只改 `PLUGINS` 注册一行 + 实现 `/api/plugin/*` 三端点，前端侧栏/下载监控/健康聚合全部自动出现——任何一处需要改前端代码即失败。
- **M-P4**：立项前无判据（先设计后排期）。

## 与既有计划的关系

- `docs/design/module-restructure-2026-10-13/tasks.md` §M7（T01–T04）是插件化框架的**首个**任务分解，其 T01/T02 被本计划 M-P1 吸收，T03（动态导航位）、T04（TG 多账户）保持原计划排期不变，不受本计划影响。
- ffmpeg 实施规格源 `docs/design/engine-lock-thread-ffmpeg-2026-10-13.md` §3（ELT-T05/ELT-T06）继续有效，M-P2 执行时以它为技术细节真源、以本文为排期与判据真源。
- B 通道载荷契约以 `docs/standards/data-refresh.md` §4.1 为准；本计划不重复定义载荷。

## M-P4 拍板清单（2026-10-29 入档，届时逐项拍板）

> M-P4（script/library 型）排期 2027-Q1 且「需先批设计再排期」。本节把届时要批的内容
> 枚举为六项，分两类：**【已定】**= 由 interfaces.md §1.7 的类型定义推导、届时只需追认；
> **【待拍】**= 真开放项，届时必须拍板。目的：避免「P4 拍板些什么」再次无据可依。

### script 型（S1–S3）

**S1 执行宿主【已定，请追认】**
- 因果：script 型定义 = 无进程/无端口/无文件系（§1.7）。若跑在主 frame 直载，脚本崩溃
  即拖垮壳、能力无法收敛 ⇒ 与定义自相矛盾。
- 处置：唯一满足定义的形态 = **sandboxed iframe**（无 same-origin，能力全部经 postMessage
  桥白名单下发）；Worker 不承载 UI，排除。
- 请求：追认「执行宿主 = sandboxed iframe + 桥白名单」写入 §1.7。

**S2 能力清单【待拍，届时拍】**
- 因果：能力模型已定（默认全拒 + 枚举白名单 + 全部经桥），但白名单**具体给什么**取决于
  首个 script 插件的用途——现在拍是空拍，不拍则届时无边界可审。
- 处置：两档——A 零能力纯展示（只读渲染，无存储无网络）；B 最小集（只读 KV 存储 +
  经 daemon 代理的受限数据读）。接入首个 script 插件时按用途选档。
- 请求：届时按用途拍 A/B；现在不拍。

**S3 分发与信任【已定，请追认】**
- 因果：远程 URL 拉脚本 = 供应链攻击面，且与私有自托管定位冲突。
- 处置：仅本地导入 + 展示来源与哈希；远程拉取默认禁（显式开启 + 告警）。
- 请求：追认。

### library 型（L1–L2）

**L1 存废形态【待拍，P4 核心拍板项】**
- 因果：§1.7 已裁定「默认拒绝进程内直载」。若坚持此裁定，进程内通道没有合法用户 ⇒
  library 型名存实亡——必须决定其最终形态，否则四分类里有一类永不可用。
- 处置：两案——
  **A 重定义为库宿主**：library 型 = daemon 子进程加载 .so 并暴露 `/api/plugin/*` 端点
  （运行语义 = service 型特例；FFI/ABI 问题消解为 IPC 契约，崩溃隔离天然成立）；
  **B 保留进程内直载**：仅第一方受信库 + C ABI + catch_unwind panic 边界（崩溃仍可能
  拖垮 daemon，隔离靠纪律不靠结构）。
- 请求：拍 A 或 B。**推荐 A**——与「删除安全优先」「让错误状态不可表达」同律：
  用结构隔离缺陷，而非用纪律防御缺陷。若拍 A，§1.7 library 行同步修订（kind 名保留，
  语义改为宿主型）。

**L2 信任模型【已定，请追认】**
- 因果：无论 L1 拍哪案，插件库代码都在daemon 信任边界内执行（进程内 = 直接；宿主进程 =
  经 IPC），第三方来源 = 任意代码执行。
- 处置：仅接受随应用分发的第一方编译产物；第三方 .so 一律拒绝。
- 请求：追认。

### 跨型（X1）

**X1 kind 枚举预留【已定，随 M-P1 执行，不等 P4】**
- 因果：M-P1（2026-11-05）就要改 PluginSpec；若只加 service/binary 两值，P4 届时补
  library/script = 契约二次变更、前端二次扰动。
- 处置：M-P1 的 PluginSpec 一次含四值枚举；运行时遇未知 kind 拒绝启用并回 `{error}`。
- 请求：批准随 M-P1 预留（本清单唯一影响近期排期的项）。

### 开工时点

维持「2027-Q1 前不开工、先批设计再排期」不变，本清单即届时设计评审的输入。
提前开工须同时满足两条件：本清单拍板完成 + 真实用例落地（首个 script 插件用途确定，
或 library 需求出现）——缺一不立。

## 变更记录

- 2026-10-29：首次成文（用户四分类认知统一 + BUG-521 立项）。
- 2026-10-29：新增 M-P4 拍板清单（六项：3 追认 + 2 待拍 + 1 随 M-P1 执行）。
