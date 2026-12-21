# UI 原型资产（从项目反推，Penpot 原生文件为准）

> 本目录由 BUG-1154 建立。目的：把“改界面前先有可评审原型”从口头要求变成可打开、可编辑、可对照源码的资产。
> 产物是**反推目标态**：以仓内代码与已裁定文档为事实源，不凭空发明新设计。
>
> **目标态（用户 2026-11-24 裁定）：完整迁移到 Penpot，原型资产以 Penpot 原生设计文件（`.penpot`）为唯一形态，不留 HTML/SVG 过渡形态。**

## 1. 工具选型

| 工具 | 结论 | 依据 |
|---|---|---|
| **Penpot** | 选为唯一原型工具（完整迁移） | MPL 2.0、可自托管、开放文件格式（zip + JSON）、原生可编辑；自托管实例与 RPC 导入链已在本机跑通（见 §5） |
| Excalidraw | 不用 | 快速草图备选，不是完整原型工具 |
| Canva / Designkit 类连接器 | 不用 | 不是从代码反推 UI 的工具，不能作为项目前期依据 |

## 2. 当前资产（唯一原型资产）

| 文件 | 用途 | Penpot 文件 ID |
|---|---|---|
| [`tg-channel-content.penpot`](tg-channel-content.penpot) | TG 频道内容线框（59 个 shape：侧栏/三大模块/频道内容/看图与相册） | `c28a6905-2f7e-817d-8008-fe99764d77ca` |
| [`stream-ingest-card.penpot`](stream-ingest-card.penpot) | 在线流入库线框（69 个 shape：卡片列表/搜索/入库流程/任务进度） | `c28a6905-2f7e-817d-8008-fe9976fe679d` |
| [`taskbar-status-plugin.penpot`](taskbar-status-plugin.penpot) | 任务栏目标态（84 个 shape：全局底栏 7 槽 / 插件与引擎总览 / 播放栏 3 槽 / 评审锚点） | 待导入后回填 |
| [`../scripts/penpot/docker-compose.yml`](../scripts/penpot/docker-compose.yml) | 本地自托管 Penpot 实例编排 | — |

前两个 `.penpot` 文件已通过 `import-binfile` RPC **导入本地 Penpot 实例**（`http://localhost:9090`，项目 `Drafts`），并做过导出往返验证：导出 zip 含 59/69 个 shape 片段，Penpot 真实解析并持久化了全部对象。任务栏原型为新增评审资产，须在用户确认前就地导入并回填文件 ID。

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
| 全局底栏 7 槽固定序与真实文本 | `docs/design/specs/taskbar.md` §4.1；`docs/standards/taskbar-slots.json`；真 DOM 取证 `footer[data-testid=statusbar]` | 原型中的 7 槽顺序、文本和动作位均从真 DOM 反推，不靠文字猜测 |
| 插件支持：TG 常驻槽 + 连接点插件总览 | `tauri-shell/src/shell/PluginStatusPill.tsx`；`tauri-shell/src/shell/EngineStatusPopover.tsx`；`docs/design/specs/taskbar.md` §2 | 常驻只放 TG 状态与重启，完整插件状态在连接点展开面板中确认 |
| 播放栏 3 槽 | `docs/design/specs/taskbar.md` §4.2；`tauri-shell/src/components/media/PlaybackStatusBar.tsx` | 播放文件 / 缓存进度 / 缓存字节态固定三栏 |
| 内容级预检态不进底栏 | `docs/design/specs/feature-tg-precheck.md` §2 硬规则 4；`docs/design/decisions/tg-precheck-filter-numbering-assessment-2026-12-21.md` D2 | 原型边界锚点明确禁止把筛选探测态塞进底栏 |

## 4. 怎么用

1. 启动本地实例：`docker compose -f scripts/penpot/docker-compose.yml up -d`，打开 `http://localhost:9090`。
2. 登录后进入项目 `Drafts`，打开 `TG 频道内容` 或 `在线流入库`，即可在画布上评审/编辑。
3. 需要改原型时**只改 Penpot 设计文件**；改完用 `export-binfile` RPC（或 Penpot UI「导出 → 下载 .penpot」）覆盖仓内同名文件，保持仓内与实例双向一致。
4. 任何 TG / 插件页 / 在线流 UI 改动，若与本目录目标态冲突，必须先按 `AGENTS.md §3` 走冲突裁定，不得直接改代码。
5. AI 读写设计文件有两条路：① RPC 直连（`import-binfile` / `export-binfile` / `get-file`，已验证可用）；② 官方 MCP Server + 设计文件内插件连接（见 §5）。

## 5. 环境与接入状态（2026-11-24 实测）

- **自托管实例已跑通**：`scripts/penpot/docker-compose.yml` 起五容器（backend/frontend/exporter/postgres/redis），UI `http://localhost:9090` 返回 200，backend workers 全部 started。
  - 根因修复：本地 backend 镜像的 PG JDBC 拒绝 URL userinfo（`penpot:penpot@host` 被误当端口），改为 URI 不含凭据 + `PENPOT_DATABASE_USERNAME/PASSWORD` 独立字段。
  - 两个已知坑：frontend nginx 的 `PENPOT_MCP_URI_WS` 不能写 `ws://`（用 Upgrade 头）；exporter 必须有 `PENPOT_SECRET_KEY`。
- **RPC 直连可用（迁移主路径）**：`POST /api/main/methods/login-with-password` → cookie；`import-binfile` / `export-binfile` 为 SSE 流；原生 `.penpot` = zip（manifest + file + page + 每 shape 一个 JSON 片段）。前两张文件已通过导出往返验证（59/69 个 shape 片段完整保留）；任务栏原型待用户确认前就地导入。
- 官方 MCP Server：`http://localhost:4401/mcp`，合法握手须 `POST` + `Accept: application/json, text/event-stream`；manifest `http://localhost:4400/manifest.json` 返回 200。配置已从无效的 `~/.workbuddy-ai/mcp.json` 合并到生效路径 `~/.workbuddy/mcp.json`（需在连接器页信任 + 会话重启后工具才出现）。
- MCP 工具 `execute_code` 依赖**设计文件内加载插件并点「Connect to MCP server」**（GUI 操作）；RPC 直连路径不受此限制。
- **资产可见性**：本目录 `.penpot` 与 README 已在 `.gitignore` 显式放行，`scripts/verify_prototypes.py` 常态校验原生文件 zip/shape 完整性与 text 渲染字段，`--teeth` 注入 16 组反向变异全部判红。
- **文字渲染字段铁律（2026-11-24 用户两次截图事故，最终定稿）**：Penpot 2.x 的 text shape 必须同时满足四项，缺一画布就只剩占位块、文字全空：
  1. 文字内容在顶层 `content`（root → paragraph-set → paragraph → run），**不是** `text` 字段；
  2. run 的 typography 用 camelCase 且带 `fontId=sourcesanspro` + `fontVariantId` + `fontFamily`（内置字体；实例无 Arial）；
  3. **决定性**：顶层 `positionData` —— 每行文字的定位 + fill 颜色，canvas 靠它实际绘制。只补 content+fontId 而缺 positionData 时画布仍全空；
  4. `growType=auto-height`，paragraph 含 key/type/children/fills 四字段（不要加 `text-align`/自造键，见 §5 BUG-1173 撤回说明）。
  - 权威格式取自 Penpot 官方 Wireframing kit 模板导出的 text shape；重建脚本 `scripts/penpot/rebuild_text_shapes.py` 按此把旧 `text` 字段一次性重建为权威结构（含 positionData），TG 27/27、在线流 44/44。已用 CDP 截图亲见画布显示全部文字（OrigHub/主导航/下载/封面/相册等）。
  - 门禁须校验 content 树 + fontId + positionData + growType，缺一即红。
- **视觉体系（BUG-1155，2026-11-24 用户反馈「文字正常但样式丑陋割裂」后定稿）**：`rebuild_text_shapes.py` 只解决了「能显示」，但把 `positionData.fills` 写死 `#000000`（canvas 只认它⇒蓝底按钮黑字）、行高写死 31.5px（文字下沉溢出）、rect 圆角全 0；stream 文件三张卡片坐标全 (0,0) 重叠。`scripts/penpot/restyle_prototypes.py` 按 shape name 查样式表重排：8px 栅格、5 级字号（20/16/14/12/11）、统一 token 配色（`#111827/#374151/#6B7280/#9CA3AF` + 主色 `#2563EB`）、卡片/按钮圆角 6–12px、positionData 颜色取 run fills 且行高=字号×1.3、文字按容器居中。已从可恢复基线重跑并就地导入 Penpot 实例（`import-binfile` 带 `file-id`，保留实例 file ID）。
  - **判据（`verify_prototype_style.py --teeth`）**：positionData 颜色必须等于 run fills、行高随字号、rect 圆角 ≥6（结构性通栏 rect-1/2/16/13 豁免）、stream 三张卡片 x 不得重复；7 组反向变异全红。
- **UI 配置规范（BUG-1173，2026-11-25，经真实画布两轮纠偏后定稿）**：BUG-1155 只修颜色/圆角；用户反馈「字和框割裂、样式非常丑」。
  - **已撤回的 v2**：曾把居中字 width 设成容器宽 + 双写 `text-align` + 4pt 网格 + 字号层级，静态门禁 15/15 全绿；但用用户会话 CDP 打开真实画布后，文字出现横向拖影条纹，**比基线更糟**。该方案及其 align/grid/size 判据整体撤回，见 `docs/rules/prototype-flow.md §6` 撤回说明。
  - **当前生效版**：回到 BUG-1155 可显示基线（`width = text_width()+4` 贴合内容，居中靠 x 偏移而非拉伸 width），仅叠加 U1——承载内容的 rect 写 `inner/solid` 1px `#D1D5DB` 描边（背景/通栏侧顶栏 rect-1/2/16/13 豁免）。真实画布截图（`.workbuddy-ai/penpot_user_canvas.png`）确认：条纹消失、文字正常、卡片/按钮/输入框有可见边框。
  - **落地域**：必须用**用户账号会话**经 `import-binfile` 带 `file-id=<GUI 中文件 id>` 就地覆盖；用临时账号导入新副本用户画布不会变化（2026-11-25 实测教训）。
  - **判据**：`verify_prototype_style.py` 保留 stroke 断言，teeth 9/9 全红；真实画布截图为最终判据，静态字段不等于渲染。
  - **实例往返**：新字段经 `import-binfile` 导入本地 Penpot 实例，manifest/file/page 各段均被解析、无字段校验错误；导出侧 `export-binfile` 返回 asset URI，但本机 nginx 的 `/assets/by-id/*` 路由返回 404（导出链路问题，不影响导入解析判据）。
- **方法论纠偏（记取）**：曾三次误判——①只补 fontId/camelCase 就以为修好；②把 `content` 迁移判为「渲染死循环」并回退；③用 `#render text` 元素数当判据（Penpot 2.x 用 WASM/canvas 绘制，DOM 里根本没有 `<text>`）。真正有效的判据是 **CDP 截图 + ViewImage 亲眼确认**，导出往返只能证明文件结构、不能证明渲染。第四次：只让文字显示不等于样式合格，必须再过配色/圆角/行高/重叠四道文案判据（BUG-1155）。

## 6. 流程变更与门禁

- 流程规格：`docs/rules/prototype-flow.md`（UI 改动的评审闸门，映射缺陷生命周期 `stage:方案评审 → 确定`）。
- 原型真源：`docs/rules/bug-lifecycle.md §三` 已改为指向 `docs/prototypes/` 与本流程文档。
- 门禁：`scripts/verify_prototypes.py`（zip 结构 + shape 数 + text 字体字段，15 组反向变异）+ `scripts/verify_prototype_style.py`（颜色/行高/圆角/卡片几何 + BUG-1173 的 stroke，13 组反向变异），两者 `--teeth` 均须全红；**最终判据是用户会话就地覆盖后的真实画布截图**。
- 既有资产：`index.html` / 两张 SVG 已按完整迁移裁定删除，不再作为过渡形态保留。

## 7. 验收判据

- 已登记的每个 `.penpot` 必须是合法 zip：manifest 指向真实 file，每页有 shape 片段且数量达标、每片段 JSON 合法。
- 前两个文件已在本地 Penpot 实例中打开（导出往返 shape 数一致；text 的 fontId/fontVariantId 持久化 100%）；任务栏原型须在用户确认前就地导入并回填 ID。
- 映射表每行都指向真实仓内文件或已裁定文档，不出现无来源设计。
- 后续任何 UI 改动若与原型冲突，先按 `AGENTS.md §3` 走冲突裁定。

## 8. 历史决策留痕

- 2026-11-24 早段：环境事实曾记录「Docker daemon 未启动」「MCP 配置在 `~/.workbuddy-ai/mcp.json`」，均已更正（见 §5）。
- 2026-11-24 用户裁定「完整迁移到 Penpot，怎么还有临时文件？」⇒ 废弃 HTML/SVG 过渡方案，改为 `.penpot` 唯一形态，并经 RPC 导入真实实例。
- 流程评估的三段方案（A 零依赖 HTML/SVG、B MCP、C 自托管）已被「完整迁移」覆盖；C 段已执行，A 段资产已删除，B 段为可选增强。
