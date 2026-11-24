---
status: decided
author: AI 落地（BUG-1154 延伸）
date: 2026-11-24
topic: ux
module: docs
decided-by: 用户 2026-11-24（「计划使用 Penpot 作为原型设计，并添加这部分流程」）
decided-at: 2026-11-24
landed-in: docs/prototypes/README.md · scripts/verify_prototypes.py
superseded-by: —
---

# 细则：Penpot 原型设计流程（UI 改动的评审闸门）

> 立项原因：`AGENTS.md §3` 把「原型」列为合法前期依据，`bug-lifecycle.md §三` 也把
> `docs/prototypes/` 列为原型真源，但此前该目录不存在、工具链也没有 Figma 类入口 ⇒
> UI 改动长期「先改代码、后用静态门禁追认」，用户无法在动工前评审界面方案（BUG-1154）。
> 本文件定义**原型何时产出、以什么形态产出、如何成为代码改动的前置依据**；不新增状态字段，
> 不改 git-bug 阶段机，与 `doc-first.md §3.1` / `bug-lifecycle.md §三` 衔接。

## 1. 一屏结论

| 问题 | 结论 |
|---|---|
| 工具 | **Penpot**（MPL 2.0、自托管、SVG/CSS/JSON 开放格式、官方 MCP Server）；Excalidraw 仅草图备选 |
| 何时必须建 | 改动涉及**界面结构 / 交互路径 / 控件可见性**的 BUG 或功能，在 `stage:方案评审 → 确定` 之间必须产出原型资产 |
| 何时豁免 | 纯文案 / i18n、纯后端、纯门禁脚本改动；豁免须在 BUG `## 关联` 写明理由 |
| 资产分层 | ① `index.html` 可点击原型＝**用户评审入口（零依赖）**；② 两张 SVG 线框＝**Penpot 导入源**；③ Penpot 原生文件＝可选，需实例与插件连接 |
| 真源关系 | 原型**从项目反推**（代码 + 已裁定文档），不是凭空新设计；每行元素必须有映射表来源 |
| 生效条件 | 原型经用户按编号确认后，才可作为 `所改必有所依` 的前期依据；未确认时改动一律挂在 `WAIT:USER` |

## 2. 流程（与缺陷生命周期的阶段映射）

| 阶段 | 动作 | 产物 | 判据 |
|---|---|---|---|
| 记录 / 分析 | 读出涉及界面的位置与交互；查 `docs/prototypes/README.md` 映射表有无现成目标态 | BUG `## 现象` 列清位置 | 命中现有原型 → 直接引用；无 → 进「讨论」 |
| 讨论 / 方案评审 | 若需新界面：从代码与裁定文档反推，落 SVG 线框 + HTML 可点击路径；改 `docs/prototypes/README.md` 映射表 | `docs/prototypes/index.html`、两张 SVG、映射表新行 | 映射表每行指到真实仓内文件或已裁定文档，禁止无来源设计 |
| 确定 | 用户按编号确认原型表达；冲突走 `AGENTS.md §3` 裁定，不改旧档 | BUG 评论记确认结论 | 未确认 ⇒ `WAIT:USER`，代码不动 |
| 执行 | 代码改动只实现已确认原型；几何改动另按 `ui-change-protocol.md` P1–P5 先红后绿 | 提交体引 BUG 号 | 改动与原型冲突 ⇒ 回「讨论」，不得自行改原型 |
| 完成 / 关闭 | 跑 `scripts/verify_prototypes.py` 常态 + `--teeth`，截图/点击路径入验收证据 | 门禁 PASS 记录 | 断言无牙（teeth 非全红）⇒ 不放行关闭 |

## 3. 资产形态与选用

| 形态 | 文件 | 用途 | 依赖 |
|---|---|---|---|
| 可点击原型 | `docs/prototypes/index.html` | **默认评审入口**：侧栏切换、看图灯箱、相册单层展开、搜索计数、入库流程与任务进度 | 无，浏览器直接打开 |
| 导入线框 | `docs/prototypes/tg-channel-content.svg`、`stream-ingest-card.svg` | 供 Penpot 导入后继续编辑，作为可编辑设计稿的起点 | Penpot 实例 |
| Penpot 原生文件 | 用户实例内，不入库 | 交互原型 / 组件复用 / 版本历史 | 实例 + 插件连接 |

**规则**：任何原型改动必须同步更新 `index.html` 与映射表；SVG 是可选增强，**不得**因 Penpot 未启动而阻塞评审。

## 4. 工具链与环境（2026-11-24 实测）

| 项 | 生效值 | 说明 |
|---|---|---|
| MCP 客户端配置 | `~/.workbuddy/mcp.json` | **唯一生效路径**；`~/.workbuddy-ai/mcp.json` 不被客户端读取，禁止再写那里 |
| Penpot MCP Server | `http://localhost:4401/mcp` | Streamable HTTP；`GET` 返 406 是正常的协议拒绝，握手须 `POST` + `Accept: application/json, text/event-stream` |
| 插件 manifest | `http://localhost:4400/manifest.json` | vite preview 提供，200 |
| 工具面 | `execute_code` / `high_level_overview` / `penpot_api_info` / `export_shape` / `import_image` | `execute_code` 在插件未连接时返回 `No Penpot plugin instances are currently connected` |
| Docker daemon | 已运行（`Server Version 29.7.2`） | `penpotapp/backend`、`frontend`、`exporter`、`postgres` 镜像已在本地，尚无容器 |
| 自托管实例 | **未启动，待拍板** | 启动会引入常驻服务、端口与数据卷，不在无裁定情况下擅自执行 |

**新配置生效条件**：连接器管理页右上角自定义连接器入口点「信任」，并重启会话后工具列表出现 `penpot` 才算接入成功。
**插件连接条件**：在设计文件内通过开发 URL 加载插件并点「Connect to MCP server」，此为浏览器 GUI 操作，AI 不代替点击。

## 5. 门禁

| 门禁 | 判据 |
|---|---|
| `python scripts/verify_prototypes.py` | 常态：四类资产非空、HTML 关键控件、SVG 判据、映射表来源、`docs/README.md` 入口、`.gitignore` 放行、本流程文档入口与配置路径 |
| `python scripts/verify_prototypes.py --teeth` | 五种反向变异全红：断入口 / 删映射行 / 删搜索控件 / 删 SVG 判据 / 资产仍被忽略；缺一即 FAIL |
| `python scripts/check-bug-lifecycle.py --check` | 本批 BUG `## 关联` 须指向 `docs/prototypes/` 或本文件（`docs/rules/prototype-flow.md`）等真实前期文档 |

## 6. 关联

- `AGENTS.md` §3（所改必有所依：原型是合法前期依据）、§8（待拍板项可处置）
- `docs/rules/bug-lifecycle.md` §三（前期文档依存：原型真源）
- `docs/rules/doc-first.md` §3.1（T1–T5 门槛）
- `docs/standards/ui-change-protocol.md` P1–P5（几何改动先红后绿）
- `docs/standards/design-doc-standard.md` §2 第 12 章（原型与视觉稿为功能设计书必填章）
- `docs/prototypes/README.md`（资产清单与反推映射表）
- BUG-1154（UI 原型资产缺失，本流程的立项 BUG）
