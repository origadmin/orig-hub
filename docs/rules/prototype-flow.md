---
status: decided
author: AI 落地（BUG-1154 延伸；2026-12-21 工具路线按用户裁定迁移）
date: 2026-11-24
topic: ux
module: docs
decided-by: 用户 2026-11-24 立项；用户 2026-12-21「去除旧画布工具，画面混乱，无法作为原型工具，寻找其他工具」
decided-at: 2026-12-21
landed-in: docs/prototypes/README.md · docs/prototypes/prototype.css · scripts/verify_prototypes.py · scripts/verify_prototype_style.py
superseded-by: —
---

# 细则：HTML-in-Git 静态原型流程（UI 改动的评审闸门）

> 立项原因：`AGENTS.md §3` 把「原型」列为合法前期依据，`bug-lifecycle.md §三` 也把
> `docs/prototypes/` 列为原型真源，但此前该目录不存在、工具链也没有可评审入口 ⇒
> UI 改动长期「先改代码、后用静态门禁追认」，用户无法在动工前评审界面方案（BUG-1154）。
> 本文件定义**原型何时产出、以什么形态产出、如何成为代码改动的前置依据**；不新增状态字段，
> 不改 git-bug 阶段机，与 `doc-first.md §3.1` / `bug-lifecycle.md §三` 衔接。
>
> 2026-12-21 用户否定旧画布工具：画面混乱、无法作为原型工具。现行原型工具改为
> **HTML-in-Git 静态原型**，旧工具链、资产、端点与门禁引用整体退出。

## 1. 一屏结论

| 问题 | 结论 |
|---|---|
| 工具 | **HTML-in-Git 静态原型**：原生 HTML + `prototype.css`，浏览器直接打开，零外部服务 / 账号 / 导入 |
| 何时必须建 | 改动涉及**界面结构 / 交互路径 / 控件可见性**的 BUG 或功能，在 `stage:方案评审 → 确定` 之间必须产出原型资产 |
| 何时豁免 | 纯文案 / i18n、纯后端、纯门禁脚本改动；豁免须在 BUG `## 关联` 写明理由 |
| 资产形态 | `docs/prototypes/*.html` 为**唯一原型资产**；`prototype.css` 为共享视觉 token，不另保留二进制设计文件 |
| 原型存放 | 仓内 HTML/CSS 直接入库，Git diff 可读；不依赖本地实例、远程服务或账号会话 |
| 真源关系 | 原型**从项目反推**（代码 + 已裁定文档），不是凭空新设计；每行元素必须有映射表来源 |
| 生效条件 | 原型经用户按编号确认后，才可作为「所改必有所依」的前期依据；未确认 ⇒ WAIT:USER，代码不动 |

## 2. 流程（与缺陷生命周期的阶段映射）

| 阶段 | 动作 | 产物 | 判据 |
|---|---|---|---|
| 记录 / 分析 | 读出涉及界面的位置与交互；查 `docs/prototypes/README.md` 映射表有无现成目标态 | BUG `## 现象` 列清位置 | 命中现有原型 → 直接引用；无 → 进「讨论」 |
| 讨论 / 方案评审 | 若需新界面：从代码与裁定文档反推，改对应 HTML 与 `prototype.css`，改 `docs/prototypes/README.md` 映射表 | `docs/prototypes/*.html`、映射表新行 | 映射表每行指到真实仓内文件或已裁定文档，禁止无来源设计 |
| 确定 | 用户按编号确认原型表达；冲突走 `AGENTS.md §3` 裁定，不改旧档 | BUG 评论记确认结论 | 未确认 ⇒ `WAIT:USER`，代码不动 |
| 执行 | 代码改动只实现已确认原型；几何改动另按 `ui-change-protocol.md` P1–P5 先红后绿 | 提交体引 BUG 号 | 改动与原型冲突 ⇒ 回「讨论」，不得自行改原型 |
| 完成 / 关闭 | 跑 `scripts/verify_prototypes.py` 与 `scripts/verify_prototype_style.py` 常态 + `--teeth`，用户打开 HTML 的确认记录入验收证据 | 门禁 PASS 记录 | 断言无牙（teeth 非全红）⇒ 不放行关闭 |

## 3. 资产形态与选用

| 形态 | 文件 | 用途 | 依赖 |
|---|---|---|---|
| 静态 HTML 原型（唯一） | `docs/prototypes/tg-channel-content.html`、`stream-ingest-card.html`、`taskbar-status-plugin.html` | 唯一评审入口：浏览器打开文件即评审；DOM 结构可机读、可 diff | 仅浏览器 |
| 共享样式 | `docs/prototypes/prototype.css` | 字号 / 间距 / 圆角 / 状态色统一 token | 由三份 HTML 相对引用 |

**规则**：任何原型改动必须同步更新 HTML / CSS 与映射表；每份 HTML 必须带 `data-prototype-root`、
`data-prototype-id`、`data-tool="html-in-git"`，并引用 `prototype.css`。禁止引入外部脚本、
远程字体、在线 CDN 或需要账号的设计服务。

## 4. 工具链与环境

| 项 | 生效值 | 说明 |
|---|---|---|
| 原型入口 | `docs/prototypes/*.html` | 直接双击 / 浏览器打开；预览面板可打开同一文件 |
| 共享样式 | `docs/prototypes/prototype.css` | 相对路径引用，不需构建 |
| 版本控制 | Git 原生 | HTML/CSS 文本 diff；PR 即评审；无二进制导入导出 |
| 门禁 | `scripts/verify_prototypes.py`、`scripts/verify_prototype_style.py` | 常态 + `--teeth` 双态，禁止恒绿 |

**确认条件**：用户直接打开 HTML 原型，按编号确认表达；静态门禁全绿只证明原型结构合格，不等同于设计已确认。

## 5. 门禁

| 门禁 | 判据 |
|---|---|
| `python scripts/verify_prototypes.py` | 常态：三份 HTML 为静态原型（根标记 / 工具标记 / 共享 CSS 链接 / 零外部依赖）、映射表来源、`docs/README.md` 入口、`.gitignore` 放行、本流程文档入口齐备；`--teeth` 16 组反向变异全红 |
| `python scripts/verify_prototype_style.py` | 常态：CSS token 齐备；任务栏 7 槽固定序、6 项插件总览、3 个播放槽、真实读数、评审锚点齐备；占位读数 / SKIP 假绿判红；`--teeth` 13 组反向变异全红 |
| `python scripts/check-bug-lifecycle.py --check` | 本批 BUG `## 关联` 须指向 `docs/prototypes/` 或本文件（`docs/rules/prototype-flow.md`）等真实前期文档 |

## 6. HTML 原型的 UI 配置规范（BUG-1173 用户裁定延续）

> 立项事实：旧画布曾出现文字与框割裂、颜色不一致、卡片重叠等问题。HTML 路线保留这些教训，但不再依赖画布字段修复；
> 用共享 CSS token、语义 DOM 与浏览器可见性直接约束。

### 6.1 四条硬规则

| # | 规则 | 强制值 | 反例（判红） |
|---|---|---|---|
| U1 | **框必须有边界**：承载内容的卡片 / 面板 / 输入 / 按钮必须有可见边框 | `border: 1px solid var(--line)` | 纯填充色块冒充框 |
| U2 | **文字必须贴合内容**：不靠拉伸容器宽度制造对齐 | 用 Flex / Grid 定位；`white-space` 与换行策略显式 | 居中字宽等于容器宽导致横向拖影 |
| U3 | **视觉改善必须用真实浏览器判据**：用户直接打开 HTML 原型确认 | 浏览器截图 / 预览面板亲见，无重叠、无空白、无溢出 | 只跑静态字段就宣布完成 |
| U4 | **字号 / 间距改动须单独验证**：token 是目标，但不靠改字段就合格 | 改 token 后重新打开原型确认溢出与层级 | 凭静态断言宣布层级合格 |

### 6.2 验收判据

1. `python scripts/verify_prototype_style.py` 常态 PASS：CSS token 齐备、槽位与锚点齐备、无占位读数、无 SKIP 假绿。
2. `--teeth`（挪位 / 删槽 / 删插件项 / 占位回流 / SKIP 回流 / 外部脚本等）全部判红。
3. **用户直接打开 HTML 原型并确认**：任务栏 7 槽、6 项插件总览、3 播放槽可读无重叠；未确认前产品代码冻结。

## 7. 关联

- `AGENTS.md §3`（所改必有所依：原型是合法前期依据）、§8（待拍板项可处置）
- `docs/rules/bug-lifecycle.md` §三（前期文档依存：原型真源）
- `docs/rules/doc-first.md` §3.1（T1–T5 门槛）
- `docs/standards/ui-change-protocol.md` P1–P5（几何改动先红后绿）
- `docs/standards/design-doc-standard.md` §2 第 12 章（原型与视觉稿为功能设计书必填章）
- `docs/prototypes/README.md`（资产清单与反推映射表）
- BUG-1154（UI 原型资产缺失，本流程的立项 BUG）
