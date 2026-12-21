---
status: decided
author: AI 落地（BUG-1154 延伸）
date: 2026-11-24
topic: ux
module: docs
decided-by: 用户 2026-11-24（「计划使用 Penpot 作为原型设计，并添加这部分流程」）
decided-at: 2026-11-24
landed-in: docs/prototypes/README.md · scripts/verify_prototypes.py · scripts/verify_prototype_style.py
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
| 资产形态 | **Penpot 原生文件（`.penpot`）为唯一原型资产**（用户 2026-11-24 完整迁移裁定）；HTML/SVG 过渡形态已删除 |
| 原型存放 | 仓内 `.penpot`（可 diff、换机器可导入）+ 本地自托管实例（打开即评审/编辑）双向一致 |
| 真源关系 | 原型**从项目反推**（代码 + 已裁定文档），不是凭空新设计；每行元素必须有映射表来源 |
| 生效条件 | 原型经用户按编号确认后，才可作为 `所改必有所依` 的前期依据；未确认时改动一律挂在 `WAIT:USER` |

## 2. 流程（与缺陷生命周期的阶段映射）

| 阶段 | 动作 | 产物 | 判据 |
|---|---|---|---|
| 记录 / 分析 | 读出涉及界面的位置与交互；查 `docs/prototypes/README.md` 映射表有无现成目标态 | BUG `## 现象` 列清位置 | 命中现有原型 → 直接引用；无 → 进「讨论」 |
| 讨论 / 方案评审 | 若需新界面：从代码与裁定文档反推，在 Penpot 实例内更新设计文件并用 `export-binfile` 导出覆盖仓内 `.penpot`；改 `docs/prototypes/README.md` 映射表 | `docs/prototypes/*.penpot`、映射表新行 | 映射表每行指到真实仓内文件或已裁定文档，禁止无来源设计 |
| 确定 | 用户按编号确认原型表达；冲突走 `AGENTS.md §3` 裁定，不改旧档 | BUG 评论记确认结论 | 未确认 ⇒ `WAIT:USER`，代码不动 |
| 执行 | 代码改动只实现已确认原型；几何改动另按 `ui-change-protocol.md` P1–P5 先红后绿 | 提交体引 BUG 号 | 改动与原型冲突 ⇒ 回「讨论」，不得自行改原型 |
| 完成 / 关闭 | 跑 `scripts/verify_prototypes.py` 与 `scripts/verify_prototype_style.py` 常态 + `--teeth`，截图/点击路径入验收证据 | 门禁 PASS 记录 | 断言无牙（teeth 非全红）⇒ 不放行关闭 |

## 3. 资产形态与选用

| 形态 | 文件 | 用途 | 依赖 |
|---|---|---|---|
| Penpot 原生文件（唯一） | `docs/prototypes/tg-channel-content.penpot`、`stream-ingest-card.penpot`、`taskbar-status-plugin.penpot` | **唯一评审/编辑入口**：可编辑设计稿、组件复用、版本历史 | 自托管实例（打开即评审）；仓内文件换机器可导入 |
| 实例编排 | `scripts/penpot/docker-compose.yml` | 本地自托管实例（backend/frontend/exporter/postgres/redis） | Docker |

**规则**：任何原型改动必须同步更新 `.penpot` 与映射表；`.penpot` 是唯一资产，不再保留 HTML/SVG 过渡形态。AI 可通过 RPC（`import-binfile`/`export-binfile`/`get-file`）直连实例读写，不依赖浏览器插件连接。

## 4. 工具链与环境（2026-11-24 实测）

| 项 | 生效值 | 说明 |
|---|---|---|
| MCP 客户端配置 | `~/.workbuddy/mcp.json` | **唯一生效路径**；`~/.workbuddy-ai/mcp.json` 不被客户端读取，禁止再写那里 |
| Penpot MCP Server | `http://localhost:4401/mcp` | Streamable HTTP；`GET` 返 406 是正常的协议拒绝，握手须 `POST` + `Accept: application/json, text/event-stream` |
| 插件 manifest | `http://localhost:4400/manifest.json` | vite preview 提供，200 |
| 工具面 | `execute_code` / `high_level_overview` / `penpot_api_info` / `export_shape` / `import_image` | `execute_code` 在插件未连接时返回 `No Penpot plugin instances are currently connected` |
| Docker daemon | 已运行（`Server Version 29.7.2`） | 五容器由 `scripts/penpot/docker-compose.yml` 编排 |
| 自托管实例 | **已跑通**（`http://localhost:9090`） | 用户裁定完整迁移后启动；`import-binfile` RPC 已把前两张 `.penpot` 导入并做导出往返验证；任务栏原型待用户确认前就地导入 |
| RPC 直连 | `POST /api/main/methods/<method>` | `login-with-password` / `import-binfile` / `export-binfile` / `get-file` 已验证；不依赖插件连接 |

**新配置生效条件**：连接器管理页右上角自定义连接器入口点「信任」，并重启会话后工具列表出现 `penpot` 才算接入成功。
**插件连接条件**：在设计文件内通过开发 URL 加载插件并点「Connect to MCP server」，此为浏览器 GUI 操作，AI 不代替点击。

## 5. 门禁

| 门禁 | 判据 |
|---|---|
| `python scripts/verify_prototypes.py` | 常态：已登记的三张 `.penpot` 为合法 zip（manifest+file+page+shape 片段齐全、shape 数达标、每片段 JSON 合法）、每个 text 的 `content` 树 + `fontId/fontVariantId` + `positionData` + `growType=auto-height` 齐全（缺一画布文字为空白，BUG-1154）、映射表来源、`docs/README.md` 入口、`.gitignore` 放行、本流程文档入口与配置路径 |
| `python scripts/verify_prototypes.py --teeth` | 十六种反向变异全红：断入口 / 删映射行 / 删任务栏映射行 / 删 Penpot 格式声明 / 资产仍被忽略 / 断流程入口 / 配置写回旧路径 / shape 清空 / 任务栏 shape 清空 / 文件损坏 / text 全缺 fontId / text 部分缺 fontVariantId / text 缺 positionData / 内容退回 text 字段 / 任务栏 text 字体与定位缺项；缺一即 FAIL |
| `python scripts/verify_prototype_style.py` | 常态：每个 text 的 `positionData.fills` 颜色 == `content` run fills（BUG-1155：canvas 只认 positionData，写死黑色 ⇒ 蓝底黑字）、`positionData.height ≈ fontSize×1.3`（写死 31.5px ⇒ 文字下沉）、非结构性 rect 圆角 ≥6、stream 三张卡片 x 不重复（曾全 (0,0) 重叠）；结构性 rect-1/2/16/13 贴边豁免 |
| `python scripts/verify_prototype_style.py --teeth` | BUG-1155 七种 + BUG-1173 八种反向变异全红（已登记三文件各 color / lineheight / radius / nostroke + stream 专属 overlap，共 13 组）；缺一即 FAIL |
| `python scripts/check-bug-lifecycle.py --check` | 本批 BUG `## 关联` 须指向 `docs/prototypes/` 或本文件（`docs/rules/prototype-flow.md`）等真实前期文档 |

## 6. Penpot 原型的 UI 配置规范（BUG-1173 用户裁定）

> 立项事实：BUG-1155 只校正了颜色 / 圆角 / 行高，用户打开实例后仍反馈「样式非常丑，字和框都是割裂的」。
> 实读 `.penpot` 确认：所有 rect `strokes=[]`，文字没有 `text-align`，靠 `text_width()` 估算字宽写死 x 坐标，
> 68 个 shape 全部平铺。这是线框堆叠，不是 UI。本节是"配 UI"的强制判据，不是风格建议。

### 6.1 四条硬规则

| # | 规则 | 强制值 | 反例（判红） |
|---|---|---|---|
| U1 | **框必须有边界**：承载内容的卡片/面板/输入/按钮必须有可见 stroke | `strokes=[{strokeAlignment:"inner",strokeStyle:"solid",strokeColor:<token>,strokeOpacity:1,strokeWidth:1}]`；全画布背景与通栏侧/顶栏豁免 | `strokes=[]` 的纯填充"色块当框" |
| U2 | **字宽必须贴合内容**：Penpot 2.x canvas 按 `positionData.width` 绘制文字，宽度取容器宽会导致字距被拉伸成横向条纹 | `width = text_width(text,size)+4`；居中靠 `x = 容器x+(容器宽-tw)/2`，不靠拉伸 width | 把居中字的 width 设成容器宽（2026-11-25 实测画布出现拖影，已撤回） |
| U3 | **视觉改善必须用真实画布判据**：静态字段全绿不代表渲染正确 | CDP 打开目标文件截图 + ViewImage 亲眼确认；并用用户会话的 `import-binfile` 带 `file-id` **就地覆盖用户正在看的那份** | 用临时账号导入新副本就宣布完成（用户画布毫无变化，2026-11-25 实测） |
| U4 | **字号/间距改动须单独截图验证**：字号层级与 token 是目标，但不是靠改字段就能达成 | 颜色只用 token 表；字号/间距调整后必须重新截图确认无文字溢出 | 凭静态断言宣布字号层级合格 |

> **已撤回（2026-11-25 真实画布证伪）**：初版 U2 曾规定「paragraph + positionData 双写 `text-align`、居中字 width 取容器宽」，据此做的 v2 让 canvas 文字出现横向条纹，比基线更糟。该规则与其静态判据（align/grid/size）已整体撤回，改为上表 U2/U3/U4。判据以真实截图为准，不以字段为准。

### 6.2 验收判据

1. `python scripts/verify_prototype_style.py` 常态 PASS：每张非豁免 rect 有 stroke；文字字段（content/fontId/positionData/growType）完整、行高随字号、卡片不重叠。
2. `--teeth`（去 stroke / 去颜色 / 改行高 / 改圆角 / 卡片重叠等）全部判红。
3. **必须用用户会话把 `.penpot` 以 `file-id` 就地覆盖用户 GUI 中的目标文件**，再用 CDP 双击打开该文件截图，ViewImage 亲见文字无拖影、框有边界、对齐规整；用户按编号确认后才可作为 UI 改动前置依据。仅静态门禁 PASS 或临时账号导入新副本，一律不算完成。

## 7. 关联

- `AGENTS.md` §3（所改必有所依：原型是合法前期依据）、§8（待拍板项可处置）
- `docs/rules/bug-lifecycle.md` §三（前期文档依存：原型真源）
- `docs/rules/doc-first.md` §3.1（T1–T5 门槛）
- `docs/standards/ui-change-protocol.md` P1–P5（几何改动先红后绿）
- `docs/standards/design-doc-standard.md` §2 第 12 章（原型与视觉稿为功能设计书必填章）
- `docs/prototypes/README.md`（资产清单与反推映射表）
- BUG-1154（UI 原型资产缺失，本流程的立项 BUG）
