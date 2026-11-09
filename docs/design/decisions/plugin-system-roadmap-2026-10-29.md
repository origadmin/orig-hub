---
status: draft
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

- `docs/design/decisions/module-restructure-2026-10-13/tasks.md` §M7（T01–T04）是插件化框架的**首个**任务分解，其 T01/T02 被本计划 M-P1 吸收，T03（动态导航位）、T04（TG 多账户）保持原计划排期不变，不受本计划影响。
- ffmpeg 实施规格源 `docs/design/architecture/engine-lock-thread-ffmpeg-2026-10-13.md` §3（ELT-T05/ELT-T06）继续有效，M-P2 执行时以它为技术细节真源、以本文为排期与判据真源。
- B 通道载荷契约以 `docs/standards/data-refresh.md` §4.1 为准；本计划不重复定义载荷。
- **插件包/安装标准与 DB 分离**见 `docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md`
  （补本计划未覆盖的：`plugin.toml` 清单、磁盘发现、安装/卸载端点、动态导航+声明式渲染器、
  `app_data_dir`/`plugin_data_dir` 去耦合与 TG 目录迁移）。

## M-P4 拍板清单（2026-10-29 入档，同日拍板完成，全部闭合）

> 立项时枚举六项开放项；2026-10-29 用户拍板（第 4 项点名 **FluxDown 扩展系统为参照**、
> 第 5 项拍 A + 默认不开启），其余随「清零代码前问题」指令闭合。下列为拍板后**定稿**，
> 原开放表述作废。

### script 型（S1–S3）

**S1 执行宿主【已拍板，原 iframe 主案作废】**
- 定稿：参照 FluxDown 同构——**嵌入式 JS 沙箱解释器（QuickJS 同类）**，脚本永远摸不到
  DOM/进程/文件系；UI 为**声明式组件树**（标题/徽标/进度条/callout/表格/表单/Markdown/
  代码块…）交宿主渲染，同一份脚本桌面端与 Web 端通用。iframe 仅当未来出现「必须真实
  DOM」的插件时降级启用，届时另批。
- 依据：FluxDown v0.6.0 插件系统实证该形态可承载下载器全部插件场景
  （github.com/zerx-lab/FluxDown discussions/945，2026-10-22）。

**S2 能力模型【已拍板，FluxDown 同构】**
- 原 A/B 两档作废。定稿：**基础面 + 逐项权限授权**——
  - 基础面（默认）：HTTP fetch（默认仅公网；内网仅开发模式插件）、KV 存储、临时文件、日志；
  - 逐项权限（申请制）：任务创建、下载拦截/resolver（分享页→直链）、站点登录态 auth
    （扫码/验证码，登录态复用）、订阅源、界面扩展（页面/页签/命令/右键菜单）、
    浏览器嗅探规则/页面脚本、后台常驻；
  - 授权纪律：装上默认**停用**，用户逐项看过并授权才启用；更新新增权限重新询问；
    风险三档（标准/较高权限/完全信任），完全信任须显式勾选确认；
  - 运行纪律：审计日志（授权/安装/网络/创建任务/写文件，可导出）；熔断（resolver/拦截器
    连续 3 次超时或超内存 → 自动禁用插件）；fail-closed（解析失败直接报错，绝不回退
    下载原始页面）。

**S3 分发与信任【追认通过】**
- 仅本地导入 + 来源/哈希展示；远程拉取默认禁。插件市场/索引仓 = 远期项，届时另立档
  （FluxDown 先例可参考：市场 + manifest 校验器与应用、索引仓共用同一套规则）。

### library 型（L1–L2）

**L1 存废形态【已拍板 A】**
- 定稿：**library 型重定义为库宿主**——一个专门服务 .so 类插件的宿主插件（daemon 子进程，
  加载 .so 并代为暴露 `/api/plugin/*` 端点，运行语义 = service 型特例；FFI/ABI 边界消解为
  IPC 契约，崩溃隔离天然成立）。
- **默认不开启**（enabled=false）：用户裁定当前 service 型（TG 模式）更优——TG 长驻+端口+
  监管自愈路径已成熟；库宿主是为 .so 类准备的结构储备，出现真实需求时再启用。
- 同步修订：interfaces.md §1.7 library 行已按此改写。

**L2 信任模型【追认通过】**
- 仅接受随应用分发的第一方编译产物；第三方 .so 一律拒绝（进程内/宿主 IPC 一体适用）。

### 跨型（X1）

**X1 kind 枚举预留【已批，随 M-P1 执行】**
- M-P1（2026-11-05）的 PluginSpec 一次含四值枚举 `{service, binary, library, script}`；
  运行时遇未知 kind 拒绝启用并回 `{error}`。P4 届时零契约变更。

### 开工时点

拍板已完成，原「2027-Q1 前不开工」的日历门槛取消，改为**单条件**：首个 script 插件需求
或 .so 库需求真实出现时直接立项开工，不再有设计评审前置（本清单即设计定稿）。

## 变更记录

- 2026-10-29：首次成文（用户四分类认知统一 + BUG-521 立项）。
- 2026-10-29：新增 M-P4 拍板清单（六项：3 追认 + 2 待拍 + 1 随 M-P1 执行）。
