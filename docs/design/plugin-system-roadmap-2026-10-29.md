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

## 变更记录

- 2026-10-29：首次成文（用户四分类认知统一 + BUG-521 立项）。
