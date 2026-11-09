---
status: active
scope: 每个 UI / 领域模块的强制设计规格（代码前置文档）
date: 2026-11-09
enforced-by: 模块代码改动前必须先改本规格；代码逐行对照本规格，冲突以本规格为准（先改规格再改代码并留痕）
ref: AGENTS.md §5–§8；docs/standards/data-refresh.md（刷新模型）；docs/standards/interfaces.md（全域契约）
---

# 模块设计规格模板（代码前置文档）

> **性质（用户 2026-11-09 裁定）**：本规格是模块的**代码前置文档**——不是事后补录，
> 而是改动该模块任何代码**之前**必须先对齐的契约。目标是「做到每行代码都有标准可查」。
> 规格与代码冲突时：**先改规格，再改代码**，并在 `## 8 变更记录` 留痕（日期 + 变更 + 证据）。
>
> **强制字段**：`## 1`–`## 7` 全部必填，不得省略。其中 `## 2 状态显示清单`、
> `## 3 渲染规范`、`## 4 数据来源与接口`、`## 5 更新频率与刷新模型` 为四要件，缺失即视为规格不成立。
> `## 6 状态语义与判据`、`## 7 验收判据` 是「判定对不对」的硬边界。
>
> **证据纪律**：每条论断必须指向**具体代码/配置位置**（文件:行 或 既有标准文档章节），
> 禁止「大概」「应该」「通常」这类无锚点表述。

---

## 0. 元数据（必填）

### 0.1 front-matter（强制，守 `docs/rules/doc-first.md §1.2` + `scripts/check-docs.py` C1）

> `specs/` 下的每份规格**必须**带可解析的 front-matter，否则门禁按 §2.2 视为
> `draft`（"从未被裁定、从未落地"），规格不成立。字段枚举见 `check-docs.py` 的
> `STATUSES` / `TOPICS` / `MODULES`。

```
---
status: <draft|decided|implemented|superseded>
topic: <media-episode|media-library|tg|storage|delivery|ux|governance|deployment|download>
module: <engine|shell|engine+shell|docs>
date: YYYY-MM-DD
decided-by: <谁拍板>          # status ∈ {decided, implemented, superseded} 时必填
decided-at: YYYY-MM-DD        # 同上
landed-in: <代码位置>          # status == implemented 时必填且不得为「无」
superseded-by: —              # status == superseded 时必填且目标必须存在
---
```

新建规格后须跑 `python scripts/check-docs.py --fix` 把新行写进 `docs/README.md`
的机器索引块（C3 会校验索引块与 `specs/` 逐行一致），否则门禁 FAIL。

### 0.2 正文元数据表

| 项 | 值 |
|---|---|
| 模块名 | `<模块名>` |
| 入口组件 | `<组件路径>` |
| 关联文件 | 组件 / store / api / 样式（逗号分隔的绝对或仓内相对路径） |
| 关联 BUG / 决策档 | `<BUG-NNN / 决策档路径>` |

---

## 1. 模块定位与边界（必填）

- **职责**：这个模块负责什么（一句话 + 不超过 3 条要点）。
- **不做什么**：明确边界，避免被别的模块越权解读（例：状态监控只在底栏，顶栏只放按钮/标题/输入框）。
- **单一真源**：状态 / 谓词 / 端点的唯一定义处（改这一处即全局生效）。
- **分层归属**：落在 `tauri-shell/src/{components,domains,store,api}` 的哪一层（见 `module.md` §2–§3）。

---

## 2. 状态显示清单（必填·四要件之一）

> 界面上**出现的所有状态 / 读数**逐项列出。漏项 = 规格缺失 = 代码可随意加读数而无人核对。

| # | 显示项 | 含义 | 数据来源（store/选择器/api） | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | `<项名>` | `<含义>` | `<selector/api>` | `<何时出现>` | `<null/失败怎么办>` |

- 每个显示项都要能在 `## 4` 找到其接口与字段，在 `## 5` 找到其刷新节奏。
- 状态串用 i18n 模板占位符的，写明占位符契约（例：`main.status` 的 `{active}{paused}{completed}{failed}`），
  并注明「占位符缺失不会报错、只显示空串，tsc 照样绿（假绿）」。

---

## 3. 渲染规范（必填·四要件之一）

- **容器与布局**：根元素形态（例：`<footer data-testid="statusbar">`、定高单行 `h-8`、
  `overflow-hidden`、`grid-cols-[...]`）；左右分组的切分。
- **视觉密度**：字号、字色 token（`text-muted` 等）、间距刻度、配色（引用 `style.md` / `buttons.md` 的 token）。
- **响应式断点**：窄窗行为（例：`max-[1100px]` 把右槽改 `auto`、中槽 `minmax(0,1fr)`）；
  断点数值的来历（实测重叠余量）。
- **交互**：是否可点开浮层；模态 / 非模态（BUG-701：状态类浮层用非模态，不上模态弹窗）；
  `aria-expanded` / `aria-controls` 等可达性属性。
- **交叉引用**：本模块的视觉约束落在哪些样式标准上（`buttons.md` §x / `page-structure-standard.md` §x / `style.md` §x）。

---

## 4. 数据来源与接口（必填·四要件之一）

> 对每个数据源，端点、方法、请求参数、响应字段**逐字段**写明。这是「代码必须完全遵守」的核心。

### 4.x `<数据源名>`（例：连接态 / 库占用 / 入库任务）

- **端点**：`METHOD /api/...`（REST 路径见 `interfaces.md` / `download-api.md`）。
- **客户端入口**：`src/api/<file>.ts` 的函数名（例：`getLibraryStats()`）。
- **请求参数**：`<参数名>: <类型> — <含义>`。
- **响应字段**（逐字段，含缺失语义）：

  | 字段 | 类型 | 含义 | 缺失语义（null/省缺时） |
  |---|---|---|---|
  | `<field>` | `number \| null` | `<含义>` | `<回退/不显示/last-known>` |

- **失败语义**：422 / 404 / 降级 200 / last-known 保留（引用 `data-refresh.md` §0.8「取不到≠没有」）。
- **缓存**：是否走 `fetchCache`（`cached(cacheKey.x(), () => api())`），失效时机。

---

## 5. 更新频率与刷新模型（必填·四要件之一）

- **通道**：SSE（B 通道）/ 轮询兜底 / 单次拉（A 列表）/ 显式刷新（按钮）。
- **节奏**：服务端节拍（例：`activity_watch` 2s）、轮询上限（5s）、断连退避（5→10→20→40→60s 封顶）。
- **门控条件**：在场视图才轮（「不在其位不谋其政」）、面板开时让位给专业面。
- **同源纪律**：三处同源（徽标/树档/列表）、单一轮询源（禁止两链各拉同一份全量）。
- **性能判据**：空闲零请求、活动期请求上界（引用 `data-refresh.md` §9 网络面 / CPU 面断言）。

---

## 6. 状态语义与判据（必填）

- **状态机 / 三态判定**：例：连接态 `resolveConnState(connected, daemonAlive) → live/degraded/offline` 的纯函数判定式。
- **同态同色 / 同义词源约束**：配色（例：`CONN_DOT`）与文案（例：`CONN_LABEL`）集中一处，禁止散写硬编码。
- **口径回退规则**：例：磁盘真值 `diskBytes` 缺失 ⇒ 回退登记值 `totalSize` 并改口径说明，不显示 0、不假装是磁盘占用。

---

## 7. 验收判据（必填）

- **可核验探针**：`data-testid` 清单、`tauri-shell/verify/` 脚本路径、网络面断言（DevTools/抓包）。
- **反向证伪**：必须 FAIL+exit1 的用例（例：底栏换行撑高、连接态两侧矛盾、SSE 断连后请求风暴）。
- **门禁归属**：落哪个脚本 / 由哪条 `scripts/check-*.py` 守护。

---

## 8. 变更记录（必填）

| 日期 | 变更 | 证据（commit / 代码位置 / BUG） |
|---|---|---|
| 2026-11-09 | 初版规格 | `<commit>` |
