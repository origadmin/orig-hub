# UI 原型资产（从项目反推）

> 本目录由 BUG-1154 建立。目的：把“改界面前先有可评审原型”从口头要求变成可打开、可导入、可对照源码的资产。
> 当前产物是**反推目标态**：以仓内代码与已裁定文档为事实源，不凭空发明新设计。

## 1. 工具选型

| 工具 | 结论 | 依据 |
|---|---|---|
| **Penpot** | 选为 Figma 类目标工具 | MPL 2.0、可自托管、开放文件格式（SVG/CSS/JSON）、原生交互原型；官方 MCP Server 可让 AI 读写设计文件（`penpot/penpot` 仓库 `mcp/README.md`） |
| Excalidraw | 快速草图备选 | MIT；适合线框，不是完整交互原型工具 |
| Canva / Designkit 类连接器 | 不用 | 不是从代码反推 UI 的工具，不能作为项目前期依据 |

**目标态（用户 2026-11-24 裁定）：完整迁移到 Penpot，原型资产以 Penpot 原生设计文件为准，不留 HTML/SVG 过渡形态。**

- 本地自托管实例已跑通：`docker compose -f scripts/penpot/docker-compose.yml up -d`，UI `http://localhost:9090`（见 §6）。
- Penpot MCP Server（`http://localhost:4401/mcp`）可在设计文件内通过插件连接后，由 AI 读写设计文件。
- 当前仓库中的 `index.html` / 两张 SVG 是**待迁移的旧资产**，迁移完成后删除；在此之前门禁仍校验它们，避免过渡期无评审依据。

## 2. 当前资产

| 文件 | 用途 |
|---|---|
| [`index.html`](index.html) | 可点击原型：侧栏切换、TG 点图看图、相册单层展开、服务消息弱化、在线流本地搜索、入库流程弹窗与任务进度 |
| [`tg-channel-content.svg`](tg-channel-content.svg) | TG 频道内容线框，可导入 Penpot |
| [`stream-ingest-card.svg`](stream-ingest-card.svg) | 在线流入库卡片/搜索/入库弹窗线框，可导入 Penpot |

## 3. 反推映射表

| 原型元素 | 事实源 | 说明 |
|---|---|---|
| 三大模块：筛选 / 收集 / 频道内容 | `docs/design/decisions/tg-core-action-and-image-basics-2026-11-24.md` §2 | 用户钦定的模块边界，不是工作流三段 |
| 点缩略图进灯箱，不跳走 | 同上 §4；`tauri-shell/src/components/tg/TgMediaCard.tsx`；`docs/rules/tg-card-standard.md` §5 | 推翻旧 `onOpenContent` 劫持 |
| 入库按钮常驻主位 | 同上 §3；`tauri-shell/src/components/TgPanel.tsx` | 核心动作 = 入库；“在 TG 中查看”只是兜底 |
| 相册 10 图单层网格、无成员二级 | 同上 §5；`TgPanel.tsx` 的 `AlbumBubble` | 删除 `memberOpen` 二级展开 |
| 服务消息弱化不隐藏 | 同上 §6；`TgPanel.tsx` 的 `isServiceMessage` | 小字次要色，不挂入库动作 |
| 在线流卡片列表与搜索栏 | `docs/design/specs/feature-stream-ingest.md`；`tauri-shell/src/shell/TemplateRenderer.tsx`；`projects/orig-hub-stream-ingest/ui/list.json` | 本地过滤标题/标签/简介，不依赖源站搜索端点 |
| 入库流程容器与字段 | `docs/design/specs/feature-plugins.md` §12；`TemplateRenderer.tsx` | `intent=ingest` + `flow.detailPath/fields/submitPath/tasksPath` |
| 202 + taskId 后台任务 | `projects/orig-hub-stream-ingest/server.js`；`lib/ingest.js` | 提交立即返回，按 taskId 轮询；空分集显式失败 |
| 侧栏插件项动态生成 | `tauri-shell/src/shell/pluginNav.ts` | 内置项 ∪ 已启用且有页面的插件项，零逐插件分支 |
| 卡片几何与无限滚动 | `docs/design/specs/feature-plugins.md` §11.4 | card grid `max-content`、哨兵在网格内部；筛选态停追加 |

## 4. 怎么用

1. 直接用浏览器打开 `index.html`，点击侧栏在 TG / 在线流之间切换。
2. 在 TG 面点缩略图验证“看图不跳转”，点“展开相册”验证单层网格。
3. 在在线流面输入剧名或标签验证即时过滤与 `n/N` 计数。
4. 点“入库”验证流程容器、字段确认和 taskId 进度。
5. 需要 Figma 式编辑时，先启动 Penpot 实例，再把两张 SVG 导入为新页面或组件。
6. Penpot 起来后，把官方 MCP Server 接入客户端；我即可按这些线框直接创建/修改 Penpot 设计文件。

## 5. 验收判据

- 打开 HTML 原型可走完两条核心路径，无外部依赖。
- 两张 SVG 结构完整、可被 Penpot 导入。
- 映射表每行都指向真实仓内文件或已裁定文档，不出现无来源设计。
- 后续任何 TG / 插件页 / 在线流 UI 改动，若与本目录目标态冲突，必须先按 `AGENTS.md §3` 走冲突裁定，不得直接改代码。

## 6. 本机 MCP 接入状态（2026-11-24 实测）

- Penpot 官方 MCP Server 已在本机启动：`http://localhost:4401/mcp`，Streamable HTTP `initialize` 与 `tools/list` 均返回 200；可用工具含 `execute_code` / `high_level_overview` / `penpot_api_info` / `export_shape` / `import_image`。
- 插件 manifest 已在本机提供：`http://localhost:4400/manifest.json` 返回 200。
- **环境修复（2026-11-24 18:25 CST）**：MCP 配置原先误写到 `~/.workbuddy-ai/mcp.json`（客户端不读取，工具始终不出现），已合并到生效路径 `~/.workbuddy/mcp.json`（`penpot` → `type:http` + `url`）。新配置不在当前会话自动生效：需在连接器管理页右上角自定义连接器入口点击信任，并重启会话后工具才会出现。
- **自托管实例已跑通（2026-11-24 11:25 CST，用户裁定完整迁移后执行）**：`scripts/penpot/docker-compose.yml` 起五容器（backend/frontend/exporter/postgres:16/redis:7），UI `http://localhost:9090` 返回 200，backend workers 全部 started。根因修复：本地 backend 镜像的 PG JDBC 拒绝 URL userinfo（`penpot:penpot@host` 被误当端口），改为 URI 不含凭据 + `PENPOT_DATABASE_USERNAME/PASSWORD` 独立字段；另以 `run-backend.sh` 用 `-cp` 启动绕开 `-jar` 的 classloader 隔离。
- Penpot 插件必须在设计文件内通过开发 URL 加载并点“Connect to MCP server”；这一步是浏览器 GUI 操作，AI 不能代替点击。即使 MCP 服务端与配置都已就绪，`execute_code` 在插件未连接时仍返回 `No Penpot plugin instances are currently connected`。
- 复测补充（2026-11-24 18:01 CST）：普通 `GET http://localhost:4401/mcp` 返回 `406`，这是 Streamable HTTP 的正确协议拒绝；合法握手须 `POST` 且带 `Accept: application/json, text/event-stream`，实测返回 `200` 并分配 `mcp-session-id`。WorkBuddy 侧连接是否随会话重启生效，仍以工具列表出现 `penpot` 为准。
- 工具面实测：`tools/list` 返回 `execute_code` / `high_level_overview` / `penpot_api_info` / `export_shape` / `import_image`。调用 `execute_code` 返回 `Tool execution failed: Error: No Penpot plugin instances are currently connected. Please ensure the plugin is running and connected.`，证明服务端和工具链正常，缺口只在设计文件内的插件连接。
- 资产可见性：`docs/prototypes/` 历史大文件继续忽略；本目录四个交付资产（HTML、README、两张 SVG）已在 `.gitignore` 显式放行，并由 `scripts/verify_prototypes.py` 常态+`--teeth` 双向校验，避免换机器后 `docs/README.md` 入口断链。

## 7. 整体流程变更评估与优化方案（2026-11-24）

### 7.1 变更清单与影响面

| # | 变更 | 依据 | 影响面 | 状态 |
|---|---|---|---|---|
| C1 | 新增 `docs/rules/prototype-flow.md`：UI 改动的评审闸门，与缺陷生命周期阶段映射 | 用户「计划使用 Penpot 作为原型设计，并添加这部分流程」 | 涉及界面结构/交互/可见性的 BUG 多一道「方案评审前先有原型」；纯文案/i18n/后端/门禁脚本豁免 | 已落地 |
| C2 | 修正 `bug-lifecycle.md §三` 原型真源：从不存在的文件改为现行资产 + 流程文档 | 原指向 `tg-album-layout-spec.md`，仓库无此文件 ⇒ 前期文档依存判据悬空 | `## 关联` 现在可指向真实原型资产 | 已落地 |
| C3 | `docs/README.md` 新增流程入口，原型与流程各一跳可达 | 文档单一入口铁律 | 新会话无需猜流程在哪 | 已落地 |
| C4 | MCP 配置从 `~/.workbuddy-ai/mcp.json` 迁到生效路径 `~/.workbuddy/mcp.json` | 客户端不读前者 ⇒ 工具永不出现 | AI 侧 Penpot 工具接入的前提 | 已落地（需会话重启+信任方能生效） |
| C5 | `verify_prototypes.py` 常态增加流程/配置断言，`--teeth` 5 → 7 组反向变异 | 新断言必须有牙，禁恒绿 | 断流程入口、配置写回旧路径都会判红 | 已落地，7/7 全红 |

**未改边界（明确）**：不改 git-bug 阶段机、不新增登记字段、不改 `design-doc-standard.md` 章节矩阵、不动 `AGENTS.md §7` 门禁表、不启动任何容器。C1 是**流程细则**，与 `bug-lifecycle.md` 的机器语义并存，冲突时以后者既有条款为准。

### 7.2 优化方案（按依赖分三段）

- **A 段（已可用）**：HTML 可点击原型 + 两张 SVG，零外部依赖。作用 = 把「能不能在动工前评审」从环境解耦，换机器、无 Docker、无 Penpot 均可用。
- **B 段（待用户手势）**：在连接器管理页信任 `penpot` 并重启会话 → 工具列表出现 `penpot`；若要在 Penpot 文件内用 `execute_code`，还须在设计文件中加载插件并点「Connect to MCP server」（GUI 操作）。作用 = AI 可读写设计文件，SVG 线框升级为可编辑设计稿。
- **C 段（待拍板）**：自托管 Penpot 实例。Docker daemon 与四个镜像已就绪，启动会引入常驻服务、端口与数据卷，且属于变更本机运行态的动作 ⇒ 不经裁定不执行。

### 7.3 待拍板

1. **因果**：B 段完成后 AI 已能通过 MCP 操作 Penpot 文件，但 Penpot 服务端尚未自托管；若不启动实例，Penpot 原生文件只能落在云端实例，设计资产的存放位置与仓内「反推可追溯」原则之间缺少本地落点。不决定的代价 = B 段能力闲置，SVG 线框始终是导入源而非可编辑稿。
   **处置**：在本机用本地镜像启动 `penpotapp/backend` + `frontend` + `exporter` + `postgres`，落独立数据卷与固定端口；或在 `docs/prototypes/README.md` 明确改为「只用 HTML/SVG，不建 Penpot 原生文件」。前者引入常驻服务与端口占用，后者放弃原生交互原型。
   **请求**：是否批准启动本地自托管 Penpot 实例？

2. **因果**：Penpot 原生文件含二进制与版本历史，若入库会与「原型资产从代码反推、可 diff」的现行门禁模型冲突；不入库则可编辑稿只存在于本机或云端，换机器后需重新导入 SVG。不决定的代价 = 原生稿与仓内映射表可能各自漂移。
   **处置**：A. 只入库 SVG/HTML，原生稿留本机（现状）；B. 入库 Penpot 开放格式导出物并纳入门禁。A 牺牲可编辑稿的可移植性，B 增加二进制 diff 成本。
   **请求**：原生 Penpot 文件是否需要入库，还是维持「SVG 为准、原生稿留本机」？
