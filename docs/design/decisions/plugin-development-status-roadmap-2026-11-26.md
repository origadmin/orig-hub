---
status: draft
author: AI（架构整理）
date: 2026-11-26
topic: governance
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
scope: 插件模块的开发现状、四类状态、优化重构方向与后续优先级；不替代第三方作者入口与既有能力裁定
---

# 插件模块 · 开发现状与路线图（2026-11-26）

> **本文定位**：内部维护档（draft），回答「插件系统做到哪了、哪些是纸面、下一步先做什么」。
> **第三方插件作者的唯一 `how` 入口**是 `docs/PLUGIN_DEV_GUIDE.md`（§0–§3 一跳开始）；本文只做 `why + 现状 + 路线`，不复制 manifest 字段、目录约定、UI 模板参数。
> **契约与裁定真源**：`docs/design/specs/feature-plugins.md`（反推基线与 R0–R4）、`docs/design/specs/plugin-packaging.md`（打包规格）、
> `docs/design/decisions/plugin-usable-catalog-2026-11-19.md`（可用目录 / 代理注册支持）、`docs/design/decisions/plugin-lifecycle-full-assessment-2026-11-23.md`（生命周期评估）、
> `docs/design/decisions/cdn-accel-plugin-2026-11-14.md` 与 `stream-ingest-plugin-2026-11-19.md`（能力消费与插件实例）。

---

## 0. 一屏速查（我要查 X → 去哪）

| 我要… | 去哪 |
|---|---|
| 从零写/打包/安装一个插件 | `docs/PLUGIN_DEV_GUIDE.md`（唯一作者入口） |
| 看真实插件的 manifest / ui 声明 / 能力形状 | `feature-plugins.md §11.1–§11.4` |
| 看 R0–R4 反推路线与待拍板 | `feature-plugins.md §11.5/§11.6` |
| 看代理注册支持（M10/M11） | `plugin-usable-catalog-2026-11-19.md §1d/§4.7/§6` |
| 看生命周期缺口 L1–L12 与 S0–S4 | `plugin-lifecycle-full-assessment-2026-11-23.md §4/§8` |
| 看 BUG-1152 跟踪的 R0/R2/R3/R4 | 本文 §2 / §6 |
| 看插件任务如何进入下载统一面 | 下载模块文档 §5/§7；BUG-1186 |

---

## 1. 模块边界与维护约定

### 1.1 本文覆盖 / 不覆盖

- **覆盖**：宿主的插件发现/注册/安装/启停/升级缺口/代理注入、能力消费层、声明式页面与动作、打包工具、生命周期与 conformance 的状态和排期。
- **不覆盖**：第三方作者开发步骤（`PLUGIN_DEV_GUIDE.md`）、插件业务实现（各插件仓库）、TG 来源域自身行为（→ `feature-tg.md`）、下载统一面的任务契约裁定（→ 下载模块文档）、OHC 格式（→ OHC 模块文档）。
- **与另两模块的交界**：① stream-ingest 插件是下载统一面的任务提供方（`/tasks`），其契约未定是 BUG-1186 的阻断项；② 同一插件复用 `/api/media/ohc` 等端点，OHC schema=3 的字节变更对插件透明（`/ohc/meta` 对外仍 JSON）。

### 1.2 状态口径

本文四类状态描述**产品代码/交付物**，与文档 front-matter 的 `draft/decided/implemented` 无关。特别注意：多份上游档写于能力层落地之前，正文中的「不存在」结论**已过期**，本文以当前代码为准并在 §3.2 列出过期点。

| 分类 | 判据 |
|---|---|
| **已完成** | 能在 daemon / shell / 插件仓库指认代码与判据；有真源档或 BUG 证据 |
| **待评估优化** | 能跑但口径、体验、可靠性或安全有余量，尚无动工裁定 |
| **待重构** | 契约/结构层需改造，通常跨多文件且需要 conformance 固化为先 |
| **计划未实现** | 已列入 R/L/S/T 任务表但代码零实现或仅停留在纸面 |

### 1.3 维护约定

1. 条目状态只在 §2 改，进度/结论变化追加 §9 变更记录；不在正文多处维护第二份状态。
2. 稳定编号不重排：`R0–R4`（`feature-plugins §11.5`）、`L1–L12`（生命周期评估）、`S0–S4`（生命周期阶段）、`T1–T13`（catalog）/ `T4`（打包）按源档使用；新增事项用 `PLG-N`。
3. **先改真源再改本文**：能力契约、代理链路、R 阶段范围若被重新裁定，先回写源档（必要时建新裁定档），再同步本文；不靠改本文造成「多个真源」。
4. 已过期结论**不改写旧档正文**：只在本文 §3.2 与 §8 登记，符合 `design-doc-standard.md §3.2` 的勘误纪律。
5. 讨论节点代号有命名空间：本文 `M6/M10/M11` 指 `plugin-usable-catalog-2026-11-19.md` 台账中的同名代号；其他文档中的 `M6`（如 `feature-plugins §13` 的「禁止寄生 TgPanel」）含义不同，引用时写清来源档。

---

## 2. 当前实现状态（四类）

### 2.1 已完成

| # | 项 | 证据（截至 2026-11-26） | 判据 |
|---|---|---|---|
| D-01 | manifest 解析与运行期注册表 | `orig-daemon/src/plugins.rs`：结构 `PluginManifest` 约 40-78；`PluginRegistry::open` 约 267-307 只读 `<data>/plugins/plugins.toml`（不扫盘）；`min_hub_version` 校验约 206/439 | 安装后注册表可见；非注册目录不被发现 |
| D-02 | 通用能力消费层（R1） | `plugins.rs::capabilities(cap)` 约 349-382（按 `enabled && provides` 过滤、`sources[].id` 命名空间化），单测约 754-815；BUG-1134 S1 | 不再需要逐插件分支 |
| D-03 | resolver 能力端到端消费 | `routes.rs::merge_plugin_sources` 约 1678、`resolve_accel_prefixes` 约 1716、`get_config_resolver` 约 1751-1759；端到端测试约 4247-4272（BUG-1134 S2） | 装 CDN 插件 ⇒ resolver `sources[]` 多出 `from:'plugin'`，卸载后消失 |
| D-04 | 装上即启用 + daemon 重启恢复（M6） | `state.rs::activate_registry_plugin` 约 1312、`restore_registry_plugins` 约 1346；`main.rs:312`；`feature-plugins` 之外的 catalog 档 §3.5/§3.6 | 重启 APP 后已启用插件进程恢复，不再成死条目 |
| D-05 | 启停/卸载生命周期骨架 | `state.rs::registry_plugin_start` 约 1220（注入 `ORIG_PLUGIN_DATA_DIR` / `ORIG_PLUGIN_PORT`）、`stop` 约 1283、`restart` 约 1293；`routes.rs` enable 约 3039 / restart 约 3125 / delete 约 3498（先停进程约 3505） | 卸载后无孤儿进程 |
| D-06 | 代理注册支持（M10/M11） | `config.rs` 前缀解析 `[proxy-plugin.<id>]` 约 509-536、`effective_plugin_url` 约 1110、`effective_plugin_source` 约 1125；`routes.rs::proxy_plugin_entries` 约 1417 / `plugin_proxies_out` 约 1427 / `pluginProxies` 约 1479；`state.rs` 按 Global/Independent 注入 `ORIG_PLUGIN_PROXY`/`_SOURCE` 约 1253-1263；保存后唯一重启入口 `routes.rs` 约 2880-2925 + `plugins.applied` 约 2931 | 代理面板按注册表动态显示派生值；`proxy_support=none` 不注入；真 daemon HTTP 端到端（`verify_plugin_runtime_usable.cjs --teeth-proxy`） |
| D-07 | 页面壳与声明式渲染 | `shell/PluginPage.tsx` 约 27-138（标题归工具栏、`TabRow` 页签、drill 上下文）；`shell/TemplateRenderer.tsx` 五布局 `isLayout` 约 654-655，card 无限滚动约 444-468、`grid-auto-rows:max-content` 约 894-899、`intent=ingest/drill` 约 345-356 | BUG-1135/1137/1140/1141/1142/1143 逐条有判据；实际插件只用 card/form |
| D-08 | 统一打包工具 | `scripts/pack_plugin.py`（zipfile + sha256 + --verify），`--self-test` 4/4；`plugin-packaging.md §9` 的 T1/T2/T3/T5 完成（T4 待验） | `.ohplug` 合规、空目录/data 不入包、sha256 一致 |
| D-09 | API 边界审计 P0/P1 闭合 | `api-boundary-and-data-consistency-audit-2026-11-20.md §5.2/§5.3`（F3 写后失效由 BUG-1123 闭合） | 写后重取生效 |
| D-10 | 插件目录项可安装/启停 UI | `SettingsPanel.tsx` 约 2225 启停开关、约 2276/2297 可安装列表；`api/daemon.ts` 约 946/974/991/1103/1115/1129 | 用户可在设置页完成安装/启停/卸载 |

### 2.2 待评估优化

| # | 项 | 问题与证据 | 关联 |
|---|---|---|---|
| E-01 | catalog 编译期硬编码、无签名/完整性 | `routes.rs` 约 2210-2219 写死 `cdn-accel@0.1.0` / `stream-ingest@0.2.1`；无远程清单、无签名、`min_hub_version` 之外的完整性校验 | 生命周期评估 §4 L1/L2；S3 |
| E-02 | 无升级端点 | 全仓只有安装与 `delete_plugin`（`routes.rs` 约 3498），`plugin-standalone-and-db-separation §4.3` 的更新流程未实现 | `PLG-N1` |
| E-03 | `plugins.applied` 判据偏弱 | 现为 `applyError.is_none()`（`routes.rs` 约 2932），即「无重启报错」，不是子进程环境回读；对比 `tg.applied` 的 diag 回读（约 2870-2877）较弱 | 本文 §4.1 |
| E-04 | viewer URL 白名单 | 插件 viewer 的 `src` 无白名单，`api-boundary §4.1 F1 / §5 P2` 未闭合 | P2 待点名 |
| E-05 | tasks 契约双声明 | `capabilities/tasks.json` 只有 `{version,kind,capabilities,notes}`，`ui/list.json` 另有 `flow.tasksPath` + `pollMs`；实现档猜 `tasksPath` 在 capabilities 中是错的 | 下载 BUG-1186 H3/T02 |
| E-06 | verbs 白名单映射 | 插件声明的 verb 不得原样变按钮，须映射进本地 `Action` 枚举；插件 v0.2.1 无 cancel/retry 端点 | 下载 H10 / D2 |
| E-07 | UI 与体验细节 | 转码页样式与配置拆出（`plugin-page §2.2/§4`，BUG-849）；本地过滤替代 `source.search`（BUG-1150）；封面/图集入库（BUG-1151）；node PATH 依赖（`plugin-usable-catalog §9`） | 各 BUG 编号 |
| E-08 | 事实标准的零实例布局 | `table/detail/dashboard` 三种布局有实现但三个真实插件零实例；`PLUGIN_DEV_GUIDE.md §0` 已声明 | 不需要改代码，验收断言即可 |

### 2.3 待重构

| # | 项 | 改造范围与证据 | 关联 |
|---|---|---|---|
| R-01 | R0 固化事实 + 工具栏分层 | 把 `feature-plugins §11.2/§11.4` 的五项共通面与界面事实写成 conformance 断言；补 `SecondaryToolbar` 原语（`toolbar-content-standard.md` V5）；只加断言与原语，不改现有插件数据形状 | BUG-1152 跟踪 R0 |
| R-02 | R2 schema 归拢 | `resolver.json` 用 `sources[]`、`tasks.json` 用 `capabilities[]`（`feature-plugins §11.1/§11.3`），统一到 `capabilities/<cap>.json` 约定；插件包小版本升级、hub 零改动 | BUG-1152 跟踪 R2 |
| R-03 | TG 插件化、去寄生 | 宿主 `MainLayout.tsx:10` 仍直接 import `TgPanel`，插件页兜底约 611-618；`feature-plugins:327` 禁止用挂载内置 TgPanel 伪造「完全一样」；`routes.rs` 约 1769/3045/3129 有 `PLUGINS` 静态白名单与 `tg:` 硬编码 | BUG-600/601/602；M-P1 |
| R-04 | provides 合法集合漂移 | `cdn-accel` 档 F8/T03 与 `plugins.rs:50` 的 4 值/3 值不一致，统一前 conformance 会误判 | cdn 档 T03 |
| R-05 | 插件任务读路径与状态档位 | daemon 侧 `activity.rs` 的 `TaskKind`/`SourceCounts`/`is_in_transit` 需接纳插件行；`DLRow`/`dlBuckets.ts` 需按 kind 分派，不能 `as DownloadStatusValue` | 下载 T05/T06/T07；本文 §7 |

### 2.4 计划中未实现

| # | 项 | 任务编号 / 前置 |
|---|---|---|
| N-01 | BUG-1152 跟踪的 R0 / R2 / R3 / R4（R1 已完成） | `PLUGIN_DEV_GUIDE.md:23/219/228`；`feature-plugins.md §11.5` |
| N-02 | `/plugin/v1/*`、`/host/v1/*` 两套 HTTP 面与 10 类能力 | `feature-plugins §11.3`：全为纸面，grep 只命中 docs |
| N-03 | 层 2 可执行 Hook：`url.resolve`（yt-dlp 迁移推迟 S4）、`ingest.filter`、`source.items` | cdn 档 §5.3/§11；生命周期 §8 S4 |
| N-04 | cdn 档 T02–T07（通用消费层的后续槽位、契约漂移修正、`ui/settings.json`） | cdn 档 §7/§11 |
| N-05 | `plugin-packaging.md §9` T4：真 daemon 安装端点验 | 需 dev 栈，agent 不擅起守护 |
| N-06 | 生命周期 S3 catalog 分层 / S4 能力扩展 | `plugin-lifecycle-full-assessment §8/§9` |
| N-07 | G1–G10 conformance 基线 | `feature-plugins §10`；`tg-plugin-reference-migration-plan §3` |
| N-08 | 插件升级（update）端点 | `plugin-standalone §4.3` |
| N-09 | 插件进程看门狗（死亡提示 + last-known） | 下载 BUG-1186 H8/T09 |

---

## 3. 现状说明与存在的问题

### 3.1 实际架构（已从代码复核）

四层骨架中，**注册、页面壳、代理三层已工作**，能力层只落地了最小子集：

1. **注册层**：`plugin.toml` 唯一身份 → 安装入 `<data>/plugins/plugins.toml` → 装上即启用（service 型）→ daemon 重启恢复。注册表是运行期唯一真相源，旧 `PLUGINS` 编译期常量只剩历史残留。
2. **代理层（M10/M11）**：manifest `proxy_support` 三态 → 代理面板按注册表动态生成 per-plugin 通道（Global 模式显示只读派生值，Independent 模式三档可编辑）→ daemon 按策略解析有效值并注入 `ORIG_PLUGIN_PROXY`/`_SOURCE` → 插件只读注入值。插件私有 `proxyUrl` 已作废，stream-ingest v0.2.1 起删除该字段。
3. **页面层**：`PluginPage` + `TemplateRenderer` 的 card/form（事实标准）+ `TabRow` + `intent=ingest/drill`；标题归工具栏、页面上下文不进 URL/localStorage。
4. **能力层**：`capabilities()` 已实现但目前只服务 `resolver`（CDN，端到端已通）、`tasks` / `health` 仍是字符串声明，`source.tree` 等 10 类能力与两套 `/v1/*` HTTP 面为零代码。

真实插件三个：`stream-ingest`（service / `provides=[tasks,health]` / `proxy_support=optional`）、`tg-ref`（service / `[health]` / `none`）、`cdn-accel`（library / `[resolver]` / `none`）。

### 3.2 上游档过期结论（必须以代码为准，禁止照抄）

| 过期说法 | 来源 | 当前事实 |
|---|---|---|
| `PluginRegistry::capabilities(cap)` 不存在 | `feature-plugins.md:246`（§11.3）、`plugin-lifecycle §3`、`cdn-accel §6.5` | 已实现于 `plugins.rs:349` 并用于 resolver（`routes.rs:1751`），见 `INDEX.md:62` |
| 模板零实现 | `plugin-page-template-and-transcode-redesign-2026-11-08.md §2.3` | `PluginPage.tsx` / `TemplateRenderer.tsx` 已落地，多个 BUG 判据已验 |
| 代理可放插件私有 `config.json` / 代理面板新增第四渠道 | `plugin-usable-catalog §1c/§4.5/§4.6`（已被 M10 推翻） | 注册支持 + daemon 注入，见该档 §4.7 |
| `[纸面]` 能力可直接开发 | 早期架构档 | `PLUGIN_DEV_GUIDE.md` 已逐项标注，作者入口以该档为准 |

### 3.3 问题清单（按严重度）

| 级别 | 问题 | 证据 / 后果 |
|---|---|---|
| P0-1 | 任务契约未定，卡住下载统一面 | `capabilities/tasks.json` 与 `ui/list.json` 双声明；BUG-1186 D2 未裁定前 T02 不得定稿；插件 `/tasks` 真实载荷是 `{rows:[{id,kind,title,status,progress,note}]}`，无 `refId`/`verbs`/`tasksPath` |
| P0-2 | R0/R2/R4 未完成 | BUG-1152 跟踪；工具栏无分层、schema 不统一、conformance 未覆盖 G1–G10，下一批插件仍可能要改 hub |
| P1-1 | catalog 编译期硬编码、无签名/完整性、无 update 端点 | `routes.rs` 约 2210-2219；`plugin-standalone §4.3` 未实现 |
| P1-2 | 插件进程无看门狗 | `state.rs:1346-1378` 只启动恢复；`plugin_children` 不在巡检循环；进程死了任务全失且无提示（下载 H8） |
| P1-3 | viewer URL 无白名单；plugins.applied 判据偏弱 | 见 §2.2 E-03/E-04 |
| P2-1 | `provides` 集合漂移、`tg:` 硬编码与静态白名单残留 | cdn 档 F8/T03；`routes.rs` 约 1769/3045/3129 |
| P2-2 | 三布局零实例、node PATH 依赖、转码页样式待拆 | `PLUGIN_DEV_GUIDE.md §0`；catalog §9 |

---

## 4. 优化与重构的目标和方向

### 4.1 目标（可度量）

| 目标 | 判据（反向证伪） |
|---|---|
| 新插件零 hub 改动 | 新增与 TG 无关的 demo 插件，hub `.rs`/`.tsx` diff = 0 且能力自动出现（`feature-plugins §10.1`） |
| 禁用插件即能力槽位消失、其他插件不受影响 | `feature-plugins §10.4`；插件 id 出现在业务分支中即 FAIL（`catalog §6` 判据 18） |
| 代理链路真生效而非字符串静态 | 子进程环境读得到注入值 / `none` 插件未被注入 / 保存后 service 真重启（真 daemon HTTP + `--teeth-proxy`） |
| 插件缺席 = 行为等价 | 不装插件时下载弹窗 DOM 与基线逐节点相同（P3） |
| 安装/启停/卸载闭环 | 卸载先停进程，无孤儿；重启 APP 后已启用插件恢复（M6） |
| 任务契约可证 | 映射表每个字段能在真实 `taskRows()` 载荷中指到；未知 verb 不生成假按钮 |

### 4.2 方向与红线

- **自下而上反推（用户 2026-11-23 裁定）**：先固化已跑通的事实标准（R0），再补最小消费层（R1 已完成），理想能力降到 R3 且需另拍板；不从 §2 的 10 类能力自上而下施工。
- **注册表唯一真相源**：运行期只认 `plugins.toml`，按 `id` 识别，禁按插件名写业务分支；`proxy_support` 是声明，不是私有配置。
- **能力输入不可信**：capability JSON 的 `from` 字段、未知能力名、未知 verb 必须 conformance FAIL；按钮只从本地 `Action` 白名单映射。
- **插件不直写 `library.db`**：宿主负责数据边界；插件只经 `/api/plugin/<id>/*` 白名单代理通信。
- **不寄生内置面板**：禁止宿主导入 `TgPanel` 伪造插件页面「完全一样」（`feature-plugins:327`），判据是功能相似 + 独立契约。
- **先文档后代码**：R 阶段、契约、待拍板项的前置文档未定稿前不动产品代码；打包 T4 需真 daemon 栈，由 agent 按 `hub.py` 管理，不手工起守护。

---

## 5. 尚未实现部分的设计思路与预期方案

### 5.1 R0–R4 反推路线（`feature-plugins §11.5`）

| 阶段 | 设计思路 | 退出条件 | 状态 |
|---|---|---|---|
| **R0 固化事实** | 把五项共通面（manifest 六字段 / 统一打包 / 注册表唯一真相源 / 代理转发 / 五布局）与 §11.4 界面事实写成 conformance 断言；补 `SecondaryToolbar` 原语 | 断言覆盖事实标准且现有插件零回归；工具栏分层判据绿灯 | 未实现（BUG-1152） |
| **R1 消费层** | `capabilities(cap)` 只服务已存在的 `resolver`/`tasks`/`health` 三种字符串，零逐插件分支 | 已实现（§2.1 D-02/D-03） | ✅ 已完成 |
| **R2 schema 归拢** | 统一 `capabilities/<cap>.json` 约定，消掉 `resolver.sources[]` 与 `tasks.capabilities[]` 的形状漂移；插件小版本升级，hub 零改动 | 三个真实插件的 capability 文件同约定；hub 无兼容分支 | 未实现（BUG-1152） |
| **R3 能力扩展** | 此时才评估 `source.tree`/`source.items` 与 Source 面板家族、TG 参考插件按新能力做数据适配（非寄生 TgPanel） | 需单独拍板；未拍板不施工 | 计划中 |
| **R4 conformance** | G1–G10 逐项以真实插件为基线断言 | 缺一项 FAIL | 未实现（BUG-1152） |

### 5.2 生命周期与升级（S0–S4 / update）

- **S0/S1/S2 的实际落地情况**：生命周期档 §8 的 S0 主体已由 catalog 与 BUG-1134 落地（卸载先停进程、`min_hub_version` 守卫、`capabilities()`、CDN resolver 闭环）；`url.resolve`/yt-dlp 迁移按档内裁定推迟到 S4，原因见该档 §6.2（避免插件未声明时丢失解析能力）。
- **S3 catalog 分层**（未实现）：远程清单可选、签名、`minHubVersion` 与内置层保底；签名方案属安全拍板，未拍板不实现。
- **update 端点**（未实现）：在现有 `install` / `activate_registry_plugin` / `registry_plugin_stop` 之上定义「下载新包 → 校验 → 停旧进程 → 原子替换 → 启新进程 → 失败回滚」，禁止对 `plugins.toml` 做非原子写。
- **进程看门狗**（未实现，与下载 H8 联动）：在 `state.rs` 的巡检循环里纳入 `plugin_children`，进程退出 15s 内出横幅并保留 last-known 任务行；不得与 daemon 保活（`daemon-keepalive.md`）共用主人或自设守护。

### 5.3 插件任务契约（与下载模块联动）

- **路径真源**：先定一处（建议 capabilities 增 `tasksPath`，`ui/list.json` 引用同一约定），未定前不写 daemon 读取逻辑。
- **载荷真源**：以 `stream-ingest.ohplug` v0.2.1 实包解析为准，`{rows:[{id,kind,title,status,progress,note}]}`；禁止按猜测写 `refId`/`verbs`。
- **读路径**：抽出 `proxy_plugin_get` 公共函数供 `any_plugin_data` 与 `activity` 共用（禁止第二套 HTTP 转发）；独立短超时 800ms–2s，按插件实例隔离失败；同步磁盘 IO 移出 2s 异步节拍。
- **verbs 白名单**：S1 `actions=[]`；S2 只把声明的 verb 映射进本地 `Action` 枚举，未知 verb 不出按钮。
- **反向证伪**：hang 住的插件服务不得拖死下载/TG 两路；停用插件后其未完成任务仍可见（标「来源已停用」）；插件进程死亡后 last-known 仍在。

---

## 6. 后续开发计划与优先级

### 6.1 优先级判据

- **P0**：解除跨模块阻断（任务契约）与 R0 事实固化——它们是 BUG-1186 解封与后续插件零 hub 改动的前提。
- **P1**：R2 schema 归拢、catalog 真源/签名方向、看门狗与代理强判据——影响可靠性与安全边界。
- **P2**：R3/R4 能力扩展、update 端点、UI 体验项——有前置裁定后才排。
- **P3**：S4 / 纸面 HTTP 面 / 10 类能力——仅在新需求驱动下启动。

### 6.2 路线表

| 批次 | 优先级 | 事项 | 前置依赖 | 退出条件 |
|---|---|---|---|---|
| 1 契约解封 | P0 | 插件任务契约规格（T02）：真实载荷、路径真源、`version` 闸门、status 词表、verbs 白名单 | BUG-1186 D2 两问裁定 | spec 定稿，映射表逐字段可指到真实载荷 |
| 2 事实固化 | P0 | R0：conformance 断言 + `SecondaryToolbar`（V5） | 批次 1 不阻断本文 R0 的断言部分 | 五项共通面 + §11.4 界面事实逐条有断言 |
| 3 可靠性 | P1 | R2 schema 归拢；plugins.applied 强判据（diag 回读）；看门狗 + last-known | 插件包小版本可发 | hub 零逐插件分支；故障三态（重启/停用/进程死）行不消失 |
| 4 目录与升级 | P1 | catalog 真源与签名方向（S3，需安全拍板）；update 端点；viewer 白名单（P2） | 安全拍板 | 升级原子可回滚；无签名不接远程清单 |
| 5 能力扩展 | P2 | R3 Source 面板家族；R4 G1–G10；cdn T02–T07；S4 `url.resolve`/`ingest.filter` | 新拍板 + 批次 1–4 | 新增频道类 demo 插件 hub 改动为 0 |
| 6 收尾验证 | P2 | 打包 T4 真安装端点验；布局零实例清理；转码页样式拆分 | dev daemon 栈 | 真 daemon 安装端点 PASS；`--self-test` 与端到端均绿 |

> 本表是建议排期，不是已授权施工。动产品代码前仍须按 BUG 流程取号、对齐真源、用户点名。

### 6.3 未决项（待拍板，三段式）

- **D2（BUG-1186）· 回调的两层含义**
  - 现象：用户「回调针对各模块同步需求」在实现档被整句删掉；「任务由模块申报还是 daemon 拉取」也悬空。
  - 处置：拆成两问分别写入契约：①回调是模块内部同步机制还是跨进程 HTTP 端点（建议内部同步 + HTTP 可选加速）；②任务由模块申报还是 daemon 拉取（建议申报为准、轮询兜底）。
  - 请求：确认两问各自的答案；未确认前 T02 不得定稿，本文批次 1 不进入代码阶段。
- **S3 签名方案**：远程 catalog 是否启用、签名算法与信任根未定（生命周期 §9），未拍板不实现。
- **R3 范围**：是否引入 Source 面板家族与 `source.tree` 等能力，需独立拍板（`feature-plugins §11.6`），本文只列为候选。

---

## 7. 跨模块边界与依赖

| 相关模块 | 交界点 | 纪律 |
|---|---|---|
| 下载 | stream-ingest 是 `/tasks` 提供方；插件行进入「全部下载」统一面 | 契约由下载 BUG-1186 T02 定稿；hub 侧不新建第三套行组件（BUG-1185），未知状态归「待处理」不消失；短超时、故障隔离 |
| OHC | 同一插件复用 `/api/media/ohc` 等端点；创建入口在转码面板 | OHC schema=3 改字节布局时保持 `/ohc/meta` 对外 JSON 契约；插件不感知字节格式 |
| TG | TG 参考插件（tg-ref）是 conformance 基线；宿主仍直接 import `TgPanel` | P3 目标功能等价但禁止寄生；宿主零 `tg:` 硬编码后才能宣告 R3 完成 |

---

## 8. 缺口登记与证据索引

- 上游过期结论：见 §3.2；只登记不改旧档正文。
- 判据真源：`feature-plugins.md §10`（反模式反向证伪）、`plugin-usable-catalog §6`（F1–F13 判据 1–18）、`plugin-lifecycle §10`、`plugin-packaging §8`。
- 验证脚本：`scripts/pack_plugin.py --self-test`（4/4 PASS）、`verify_plugin_runtime_usable.cjs --teeth-proxy`（真 daemon 端到端）、`verify_plugin_card_geometry.cjs`（100 卡 A/B 牙齿）。
- 缺陷编号（仅引用，**不建镜像档**）：BUG-1142/1143（intent=drill/ingest）、BUG-1134/1135/1137/1140/1141（resolver 与页面事实）、BUG-1150/1151/1152/1153（过滤、封面、R0–R4、作者入口）、BUG-600/601/602（TG 插件化）、BUG-988（CDN 插件供给源）、BUG-1123（写后失效）、BUG-1186（下载统一面，跨模块阻断）。

## 讨论节点台账

> 本表代号取自 `plugin-usable-catalog-2026-11-19.md` 台账；同名代号在其他档含义可能不同，以来源档为准。

| 代号 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M6` | 推翻「默认 enabled=false」：service 插件装上即启用并拉起，daemon 重启须恢复；`enabled=false` 只来自用户显式停用 | `plugin-usable-catalog §3.5/§3.6/§4.5`；本文 §2.1 D-04 | 该档根因推导；旧前提「用户去设置页启用」不成立 |
| `M10` | 用户验收全 NG 否定「插件私有 proxyUrl / 代理面板新增第四渠道」；正解是「插件需要代理、注册支持、插件一切动态、无后端由 daemon 支持」 | `plugin-usable-catalog §1d/§4.7`；本文 §3.1/§4.2 | 用户「代理配置没有'在线流入库'配置……正确率0」「不是新增，是插件需要代理，注册支持」 |
| `M11` | 代理真链路 = manifest `proxy_support` 三态 → 注册表 → 面板按注册表动态生成 → daemon 按 Global/Independent 解析并注入 `ORIG_PLUGIN_PROXY` → 插件只读注入值；`none` 不注入；保存后须重启在跑 service 插件 | `plugin-usable-catalog §4.7/§6`；`config.rs`/`state.rs`/`routes.rs`；本文 §2.1 D-06 | BUG-907 原始定义 + M10 用户裁定 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-26 | 初版：按四类状态梳理插件现状，标注上游过期结论，汇编 R0–R4 / S0–S4 / BUG-1152 为分级路线 | 本文 §2/§3.2/§6；真源档见 §0 |
