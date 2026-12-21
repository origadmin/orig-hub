# UI 原型资产（从项目反推，HTML-in-Git 静态原型为准）

> 本目录由 BUG-1154 建立。目的：把“改界面前先有可评审原型”从口头要求变成可打开、可对照源码的资产。
> 产物是**反推目标态**：以仓内代码与已裁定文档为事实源，不凭空发明新设计。
>
> **现行口径（2026-12-21 用户裁定）：旧画布工具画面混乱且无法作为评审依据，整体退出；原型资产改为仓库内可直接打开的 HTML/CSS 静态页，零外部服务、零账号、零导入步骤。**

## 1. 工具选型与替代理由

| 工具 / 路线 | 结论 | 依据 |
|---|---|---|
| **HTML-in-Git 静态原型（选用）** | 唯一原型工具 | 原生 HTML/CSS 直接入库、Git diff 可读、浏览器打开即评审；无需后端 / 账号 / 导入往返，门禁可直接校验 DOM 结构与锚点 |
| Mokabook | 备选，不采用 | React 写 mockup 编译静态 HTML，适合已有组件体系；但引入构建链与额外依赖，当前原型只需只读评审 |
| Teal Lemur | 备选，不采用 | 纯 HTML/CSS 设计仓库理念一致，但项目早期、许可证 FSL-1.1-MIT，不引入治理风险 |
| HiDesign | 备选，不采用 | 本地 HTML 工作台有版本树与图钉评论，但版本树不在 Git，需额外导出，破坏单一真源 |
| Pencil Project | 不采用 | 低保真线框，`*.epz` 不可机读 diff |
| draw.io | 仅补充 | 适合流程 / 状态机图，不承载 UI 目标态 |
| 旧画布工具 | 已退出 | 用户裁定画面混乱、不可作为原型工具；仓内文件、脚本、端点与门禁引用全部移除 |

**结论**：原型 = `docs/prototypes/*.html` + `prototype.css`。任何 UI 结构 / 交互路径 / 控件可见性改动，先在 HTML 原型中表达并经用户确认，再改产品代码。

## 2. 当前资产（唯一原型资产）

| 文件 | 用途 | 评审入口 |
|---|---|---|
| [`tg-channel-content.html`](tg-channel-content.html) | TG 频道内容目标态（三大模块 / 单条看图 / 相册单层网格 / 服务消息） | 浏览器直接打开 |
| [`stream-ingest-card.html`](stream-ingest-card.html) | 在线流入库目标态（浏览 / 搜索 / 三卡片 / 入库流程 / 202 + taskId 后台任务） | 浏览器直接打开 |
| [`taskbar-status-plugin.html`](taskbar-status-plugin.html) | 任务栏目标态（全局底栏 7 槽 / 插件总览 6 项 / 播放栏 3 槽 / 评审锚点） | 浏览器直接打开 |
| [`prototype.css`](prototype.css) | 共享视觉 token 与布局样式；字号 / 间距 / 圆角 / 状态色统一 | 由三份 HTML 引用 |

三份 HTML 均带 `data-prototype-root` / `data-prototype-id` / `data-tool="html-in-git"`，映射表、评审锚点与门禁共用同一套机器可读标记。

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

1. 直接打开 `docs/prototypes/taskbar-status-plugin.html`（或另外两份）即可评审；无需服务、账号、导入、插件连接。
2. 需要改原型时只改对应 HTML / `prototype.css`，同步更新 §3 映射表，并跑 §5 门禁；不改产品代码。
3. 任何 UI 改动若与原型冲突，先按 `AGENTS.md §3` 走冲突裁定，不得直接改代码。
4. 用户按编号确认 HTML 原型表达后，原型才成为代码改动的前置依据；未确认一律 `WAIT:USER`。

## 5. 流程与门禁

- 流程规格：`docs/rules/prototype-flow.md`（UI 改动的评审闸门，映射缺陷生命周期 `stage:方案评审 → 确定`）。
- 原型真源：`docs/rules/bug-lifecycle.md §三` 指向 `docs/prototypes/` 与本流程文档。
- 结构门禁：`python scripts/verify_prototypes.py`：常态校验三份 HTML 的静态根标记、共享 CSS 链接、零外部依赖、映射表、docs 一跳入口、`.gitignore` 放行；`--teeth` 16 组反向变异全红。
- 语义门禁：`python scripts/verify_prototype_style.py`：常态校验 CSS token、任务栏 7 槽固定序、6 项插件总览、3 个播放槽、真实读数、评审锚点；`--teeth` 13 组反向变异全红。
- 最终判据是**用户直接打开 HTML 原型后的确认**；静态门禁全绿只证明原型可被评审，不证明设计已确认。

## 6. 任务栏原型专项锚点

| 锚点 | 内容 | 反例 |
|---|---|---|
| A1 | 全局底栏 7 槽固定序，文本真实可读 | `占用 —` / `登记 —` 占位；少槽；挪位 |
| A2 | 插件支持同时含 TG 常驻槽与连接点总览 6 项 | 只写“插件正常”；删项；状态不可读 |
| A3 | 静态浏览即本 HTML 原型；用户 2026-12-21 20:10「OK」已确认，产品代码冻结解除 | 用真 DOM 或截图代替原型；默认视图 SKIP 计入 PASS |
| A4 | 内容级预检态不进底栏，新增状态先改原型与映射表 | 旁路加槽；先改代码后补原型 |

## 7. 验收判据

- 三份 HTML 都能直接在浏览器打开，不依赖外部服务或运行时脚本。
- `verify_prototypes.py --teeth` 与 `verify_prototype_style.py --teeth` 全红，常态全绿。
- 映射表每行都指向真实仓内文件或已裁定文档，不出现无来源设计。
- 后续 UI 改动若与原型冲突，先按 `AGENTS.md §3` 走冲突裁定。

## 8. 历史口径更正

- 2026-11-24 曾裁定旧画布工具为唯一形态并删除 HTML/SVG；该裁定于 2026-12-21 被用户明确否定。
- 否定原因：工具画面混乱、无法作为评审依据、导入 / 实例 / 账号链路阻碍静态浏览。
- 现行方案不是“退回过渡形态”，而是把 HTML/CSS 提升为**正式原型工具与唯一真源**，并用 Git + 门禁保证可 diff、可反证、可确认。
