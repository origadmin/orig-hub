---
status: draft
author: 主理人（补标，未考据）
date: 2026-10-30
topic: tg
module: engine+shell
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# TG 插件完全剥离 + 插件标准 + 数据库分离（设计）

- 状态: 设计定稿（待实施）
- 日期: 2026-10-30
- 触发: 用户「接口分离设计是一点，还有就是数据库分离，我准备把 TG 插件完全剥离开，要做些什么？插件支持安装需要一个标准。插件是单独的项目。后端是 bin，前端采用通用的标准方式，所有插件都可以用同一套，这样前端不需要改任何就能支持插件扩展。规避了单页前端的扩展问题。」
- 关联: `docs/design/decisions/plugin-system-roadmap-2026-10-29.md`（M-P0~M-P4，PluginSpec 契约真源）；`docs/standards/interfaces.md` §1.6（pull/push）+ §1.7（类型模型）；`docs/design/architecture/frontend-perf-modularization-2026-10-30.md`（前端性能/模块化，本档不重复）；BUG-600/601/602（本档派生的三个追踪档）。

---

## 0. 定位：本档是既有插件路线图的三个具体增量，不是另起炉灶

既有 `plugin-system-roadmap` 已裁定：

- 插件四类型 `{service, binary, library, script}`（§1.7）；
- 数据供给 **pull**（daemon 按注册表路由，禁写死插件名）/ **push**（`POST /api/plugins/:id/push`，**前端不感知插件存在**，未知 kind 行跳过不丢弃）（§1.6）；
- 控制面：`/api/plugins/:id/{enabled,restart}`，daemon 是唯一执行者；
- M-P1 清四处 `tg:` 硬编码、M-P3「TG 换成 BB 还能用、前端零改动（数据层）」。

本档补的是路线图**尚未覆盖或仅部分覆盖**的三块：

1. **数据库分离**——媒体库/核心数据不能躺在 tg 的 store.db 里随 tg 宕机失明；
2. **TG 完全剥离为独立项目**——build artifact 独立 + 消 daemon 内 `tg:` 硬编码 + 前端 `api/tg.ts`/TgPanel 走描述符；
3. **通用前端标准**——富 UI 也走「插件自带 UI bundle + 宿主通用容器」，前端零改动支持插件扩展，规避 SPA 扩展问题（M-P3 只解决了数据层零改动，本档补 UI 层零改动）。

---

## 1. 现状事实（代码实锤）

| 事实 | 依据 |
|---|---|
| TG 是 daemon 子进程，被 `tg_supervise` 监管自愈 | `download-engine/crates/orig-daemon/src/main.rs:178/215/221` |
| 媒体库（M3）由 orig-tg(19787) 托管，tg 宕机媒体库整页失明（BUG-176） | `interfaces.md:25`（tg provides 媒体资料库）；`verify_bug571` 从 `APPDATA/com.origadmin.orighub/tg/store.db` 读媒体/分组标题 |
| TG 的 `store.db` 同时装：媒体库 + TG 会话/缓存/消息 | `orig-tg/src/cache.rs:2250` `store.db`；`orig-tg/src/config.rs:57` `db_path:./tg_store.db` |
| daemon 的 TaskStore 也开在 `tg_data_dir()`（与 tg 同目录） | `orig-daemon/src/main.rs:148` `TaskStore::open(&tg_data_dir())` |
| 已有 DB 隔离缝：`ORIG_TG_DB` env 强制隔离库 | `orig-tg/Cargo.toml:23` 注释 |
| 前端 `TgPanel` 被 `MainLayout.tsx:9/454` 直接 import 写死，不走描述符 | grep 实锤 |
| 插件契约（PluginSpec/pull/push/控制端点）已落地 daemon 侧 | `orig-daemon/src/routes.rs:1670/1722` `put_plugin_enabled`/`post_plugin_restart`；`plugins_snapshot` |

---

## 2. 增量一：数据库分离（BUG-600）

**目标：每个插件拥有并独占自己的数据；核心域（下载任务、媒体库）归 daemon/第一方核心服务，不依赖任何插件存活。**

### 2.1 必须拆的耦合

- **媒体库迁出 tg store.db**：媒体库是核心功能，不能因 tg 宕机失明。落地选 A（推荐）：
  - **A（推荐）**：媒体库表迁移进 **daemon 自有 store**（或独立 media 服务），tg 只负责「TG 来源导入」（频道消息 → 媒体资产注册）；UI 的媒体库视图改读 daemon/media 端点。与「daemon=共享无头后端、被所有前端共享」架构一致——媒体库本就不该是 tg 的子产品。
  - B（备选）：媒体库作为「永远启用的第一方核心插件」独立 DB，与 tg 解绑。
- **daemon TaskStore 移出 `tg_data_dir()`**：开在 daemon 自有数据目录，不再与 tg 同目录。
- **tg 自有数据（会话/缓存/消息）留在 tg 插件项目内**，由 tg 独占；daemon/其他插件**只读 API（pull/push），绝不直读 tg 的 db 文件**。

### 2.2 迁移

- 升级时从旧 `tg/store.db` 抽取媒体库相关表 → 写入新核心媒体 store（一次性迁移脚本，落 verify 断言：迁移后旧库媒体行 = 0、新库媒体行 = 旧库全量）。
- `ORIG_TG_DB` 隔离缝保留为插件 DB 隔离标准（每插件一个独立 db，路径/env 规则统一）。

---

## 3. 增量二：TG 完全剥离为独立项目（BUG-601）

**目标：TG 成为按「插件标准」交付的独立制品，daemon 与前端对它零特判。**

### 3.1 构建/分发独立

- orig-tg 作为独立 build target（独立 repo 或 workspace 内独立 crate + 冻结插件 ABI 契约）；分发单元 = **`bin`（后端可执行）+ manifest（id/label/kind/version/provides/apiBase/navDescriptor/uiEntry）+ 可选 UI bundle**。
- daemon 经 manifest 发现并拉起 tg（沿用 tg_supervise，但按 `PluginSpec` 通用逻辑而非 `tg:` 特判）。

### 3.2 daemon 侧消 `tg:` 硬编码（路线图 M-P1 收口）

- `activity.rs` 的 `tg plugin disabled` 分支 → 通用 `plugin disabled`；
- `routes.rs:1764` 旧别名 `PUT /api/config/tg` → 仅留 `/api/plugins/:id/enabled`；
- `state.rs` 的 `tg_data_dir()`/`resolve_tg_env` → 通用插件数据目录/env 解析（按插件 id）；
- BUG-585 修的 `tg_control` cancel/delete 拆分保留语义，但 URL 映射改为按 `PluginSpec` 通用动作映射（不再 `tg:` 前缀）。

### 3.3 前端侧消 `api/tg.ts` 硬编码

- 现状：12+ 组件直连 `api/tg.ts`。改为 **插件客户端工厂**：`createPluginClient(pluginId)` 按 manifest 的 `apiBase`/端点组生成客户端；调用点只持有 `pluginId`，不 import 具体 `api/tg`。
- `TgPanel`（`MainLayout.tsx:9/454` 写死）改为经 **插件 nav 描述符** 挂载：manifest 声明 `navDescriptor`（入口槽位/图标/标签），宿主按描述符渲染入口与面板，新增插件不改宿主。

---

## 4. 增量三：通用前端标准（BUG-602）—— 规避单页前端扩展问题

**问题：打包 SPA 无法在运行时按插件加 UI，必须重打包。** 解决：宿主壳固定不变，插件自带 UI bundle，宿主按 manifest 通用加载。

### 4.1 标准形态（已定方向）

- 插件 manifest 含 `uiEntry`（UI bundle 地址）与 `navDescriptor`。
- 宿主提供**通用插件容器** `<PluginHost pluginId>`：读取 manifest → 动态 `import(manifest.uiEntry)`（原生 ESM 动态导入 / Module Federation remote）→ 渲染插件导出的标准 `PluginUI`（统一 props：`api`（插件客户端）、`nav`（宿主导航 API））。
- **宿主零改动支持新插件**：加插件 = 注册 manifest 一行 + 分发插件 bin + UI bundle。前端不 import 任何插件具体组件。
- 跨插件/宿主通信：统一经 daemon API（pull/push）+ 宿主暴露的标准 `nav`/`api` props，不直连 DOM。

### 4.2 两种 UI 交付形态（并存，由 manifest `uiKind` 区分）

- **富 UI 型（`uiKind: "remote"`，service 插件如 TG）**：独立构建的 UI bundle（远程 ESM / MF remote），宿主动态加载——承载 TgPanel 级复杂界面。
- **声明式组件树型（`uiKind: "declarative"`，script 型简单插件）**：按路线图 S1，插件交付 JSON/DSL 描述 UI，宿主渲染（无真实 DOM，安全沙箱）——适合轻量面板。
- 两者由 manifest 的 `uiKind` 区分，宿主分别走动态加载 / 声明式渲染，宿主代码仍只有一份通用容器。

### 4.3 与前端性能设计（frontend-perf-2026-10-30.md）的衔接

- 插件 UI 内部仍须遵守 §3 统一通知（事件域 + 可见域注册表 + 底栏常驻），否则富插件 UI 重蹈全局重绘。宿主容器只负责挂载/卸载与传 props，重绘隔离由插件 UI 自身遵守 selector 纪律 + 事件域订阅保证。

---

## 5. 要做些什么（工作分解）

| 编号 | 工作 | 前置 | 模块 |
|---|---|---|---|
| BUG-600 | 媒体库/核心数据迁出 tg store.db + daemon TaskStore 移出 tg_data_dir + 升级迁移脚本 | M-P1 | engine |
| BUG-601 | TG 独立 build artifact + daemon 消 `tg:` 硬编码 + 前端 `api/tg.ts`→插件客户端工厂 + TgPanel 经 nav 描述符挂载 | M-P1, M-P3 | engine+shell |
| BUG-602 | 插件 manifest `uiEntry`/`navDescriptor`/`uiKind` 标准 + 宿主 `<PluginHost>` 通用容器 + 动态加载 + 与 §3 事件域衔接 | M-P3, BUG-600/601 | shell |

> 依赖链：M-P1（消 `tg:` 硬编码，路线图既有）是 600/601 的共同前置；601 的「前端零改动」依赖 602 的通用容器；600/601 完成前 602 的 `<PluginHost>` 先用 TG 作首个适配用例回归（M-P3 判据升级为「TG 以远程 UI 插件接入，宿主零改动」）。

---

## 6. 验收判据（非恒绿）

- **BUG-600**：tg 进程 kill 后媒体库仍可读（不再失明）；`grep -rn "tg_data_dir" crates/orig-daemon` 零命中（daemon 不再依赖 tg 目录）；迁移脚本 verify 断言媒体行全量迁入、旧库清零。
- **BUG-601**：`grep -rn '"tg:' crates/orig-daemon/src` 零命中（M-P1 收口）；`grep -rn "api/tg" tauri-shell/src` 零命中（前端改插件客户端工厂）；TgPanel 不再被 MainLayout 直接 import（改 nav 描述符）。
- **BUG-602**：注册一个新 service 插件（或把 TG 改远程 UI 接入）只需 manifest + bin + UI bundle，**宿主 SPA 代码零改动**；任一需改宿主前端即失败。

---

## 7. 接手坑（同 frontend-perf 档 §7）

- cargo PATH（`C:/Users/godcong/.cargo/bin` 沙箱未加载需 export）、`deliver.sh` 参数（引擎改才加 `--engine`）、TEMP 重定向（dev_services PID 在真实 TEMP）、EE 钩子拒中文 commit、check-bugs 门禁。
- DB 迁移必须向前兼容：旧 `tg/store.db` 媒体行不得丢失（verify 断言）。
