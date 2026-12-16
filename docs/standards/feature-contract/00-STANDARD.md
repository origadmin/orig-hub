# 功能契约层（Feature Contract Layer, FCL）标准

> **文档 ID** : ENG-FCL
> **版本**    : v1.0.0
> **状态**    : adopted（2026-12-16 用户批准；功能开发/审查须遵循，存量偏差按棘轮收敛）
> **位置**    : `docs/modules/shared/engineering/feature-contract/`（横切工程规范，项目无关，可作 design_anchor 之外的通用标准）
> **适用**    : 任何需要"功能前置规格"的项目——cms-ee / hub / fate 等

---

## 0. 一句话定义

**功能契约** = 一个功能"显示什么、有哪些动作、数据从哪来、流程如何走"的**机器可读单一真相源**；下游（前端页面、后端实现、验收断言）必须从它派生或校验它，偏离即构建失败。

它补齐的是现有体系缺失的一层：

| 已有的源 | 覆盖什么 | 不覆盖什么 |
|---|---|---|
| `proto` → OpenAPI → `api.d.ts` | 前后端**传输**契约（字段/路径） | 功能语义（显示什么、按钮、流程） |
| `entity/schema/*.go` → ent 生成 | 后端**数据结构** | 业务动作与页面展示 |
| `tailwind.config.js` token | 前端**视觉变量** | 页面结构与数据源 |
| TanStack file routes | 前端**路由存在** | 页面该显示什么 |
| **功能契约 FCL（本层）** | **功能语义：显示 / 动作 / 数据源 / 流程** | 传输编码细节（交给 proto） |

---

## 1. 为什么需要这一层（问题实证）

现有文档分两类，长期被混为一谈：

- **契约型**：`proto` 链是唯一真正前置且生效的契约——生成源 → 派生代码 → 守卫偏离即红（`route-contract.test.ts` 由 jest 真实执行）。
- **台账型**：`STYLE_STANDARD.md`、`FEATURE_DOSSIER_*`、`AGENTS.md`、`page-contract-standard.md` 都是散文描述，不是任何生成链的输入；`check-page-contract.sh` 零契约 `SKIP` 放行。

后果：功能语义层（"这个功能该显示什么、数据从哪来"）**没有任何机器可读真相源**，只能靠人读散文、看代码猜。实测典型形态是：类型声明 20+ 字段、服务端只保证 6 个，其余靠 `data || {全 0}` 和 `?.` 空态兜底——没有契约就只能用兜底掩盖缺字段（具体案例见各项目 `examples/`）。

**结论**：文档要成为前置条件，前提它必须是"源"，而不是"描述"。反复加强散文与 grep 守卫只会增加假绿。

---

## 2. 三条规则（R1 / R2 / R3）

### R1 · 单一真相源
每个面向用户/管理员的功能**有且仅有一份**机器可读契约（`*.contract.json`）。散文文档（FEATURE_DOSSIER、PAGE_CONTRACT、STYLE_STANDARD）只能是这份契约的**投影**，不得与之冲突；冲突时以 JSON 契约为准。

- 判定：同一功能存在两份 JSON 契约 → 违规。
- 判定：JSON 契约声明的展示项在散文里找不到对应 → 散文过期，需同步。

### R2 · 派生不手写
消费端（前端展示字段、动作调用、后端实现、验收断言）应当从契约派生或校验：

- **强派生**（项目实现后可启用）：由契约生成前端类型/骨架、后端接口桩、验收断言模板。
- **最小校验**（v1 现状）：不生成代码，但守卫脚本校验消费端与契约一致——契约声明的展示字段必须在数据源 `provides` 中；契约声明的动作必须能在代码里定位到实现。

> v1 采用"最小校验"而非"强派生"，是为了不改变现有代码生成体系、降低接入成本。强派生是后续演进方向，不阻塞本层落地。

### R3 · 偏离即失败（ratchet）
守卫脚本 `scripts/check-fcs.py` 对以下情形判定失败：

1. 新增展示字段不在任何 `data_sources[].provides` 里（幽灵字段，等价于传输层的 phantom endpoint）；
2. 契约声明的 `entrypoints[].file` / `impl.file` / `acceptance.script` 路径不存在；
3. 新增动作没有 `endpoint` 或 `impl` 绑定；
4. 已登记的偏差（`deviations`）只能减不能增——修复一项须同时删除对应 `deviations` 条目（棘轮，对齐 `route-contract.test.ts` 的 baseline 机制）。

存量偏差一次性登记到 `deviations`，之后只许收敛。守卫禁止"零契约 SKIP"——没有任何契约仓库时直接失败（区别于 `check-page-contract.sh:9` 的空跑绿）。

---

## 3. 契约文件结构

一份契约 = 7 个必填块，字段级定义见 `01-SCHEMA.schema.json`：

| 块 | 回答的问题 | 关键字段 |
|---|---|---|
| `identity` | 这是哪个功能 | `id` / `name` / `domain` / `anchor` |
| `entrypoints` | 入口在哪、哪个是主入口 | `path` / `file` / `primary` |
| `display` | **显示哪些数据、如何展示** | `widget` / `fields[]` / `source` |
| `actions` | 有哪些按钮动作、前置条件、结果 | `label` / `precondition` / `endpoint` / `impl` / `result` |
| `data_sources` | **数据从哪来** | `endpoint` / `provider` / `provides[]` / `truth_source` |
| `flow` | 流程与异步边界 | `steps[]` / `async` / `state_machine` |
| `acceptance` | 如何验收 | `script` / `assertions[]` |
| `deviations` | 已知偏差（存量债，棘轮） | `what` / `why` / `cleanup` |

`display[].fields` 与 `data_sources[].provides` 的交叉校验是 R3 的核心——它把"显示什么"与"数据从哪来"绑成一个可机器判定的闭环。

---

## 4. 放置与命名

```
<可复制共通集>                       # 逐字复制到目标项目，不改内容
├── 00-STANDARD.md              # 本标准
├── 01-SCHEMA.schema.json       # JSON Schema（机器可读格式定义）
├── 02-TEMPLATE.contract.json   # 空白模板（路径为中性占位）
├── 03-ADAPTER-GUIDE.md         # 跨项目接入规范（含复制清单与印记格式）
└── scripts/check-fcs.py        # 零依赖守卫

<项目自有，禁止跨项目复制>
├── fcs.adapter.json            # 该项目实测的契约产物路径与代码根
├── fcs.deviations.json         # 该项目存量偏差基线（棘轮起点）
└── examples/<feature>.contract.json  # 该项目真实样板
```

- 目标项目把共通集放在自己约定的工程规范目录；功能契约统一放 `<project>/feature-contract/<feature>.contract.json`，具体路径由该项目 adapter 声明。
- **命名**：避开目标项目自身的文件名门禁；本包统一用 `.contract.json` / `.schema.json` 后缀，Markdown 用 `STANDARD` / `GUIDE` 等中性词，不内嵌任何项目的禁词清单。

---

## 5. 跨项目推广（最小接入）

本层设计成项目无关：标准与 Schema 不依赖任何语言/框架。每个项目只需写一份 **adapter** 声明：契约放哪、消费端代码在哪、端点契约文件是什么。临时阶段**不设中间层**，从本仓共通集直接复制到目标项目，不经任何其他流程项目。复制清单、印记格式与单向约束见 `03-ADAPTER-GUIDE.md` §0.5。

接入三步：① 写该项目的 `fcs.adapter.json`（含 `_bundle` 印记）；② 建一个样板功能的契约；③ 把 `scripts/check-fcs.py` 挂进该项目的检查链并注入存量偏差。

---

## 变更历史

| 版本 | 日期 | 变更摘要 |
|------|------|----------|
| v1.0.0 | 2026-12-16 | 初版：R1/R2/R3 三规则、8 块契约结构、跨项目 adapter 方案；Dashboard 真实样板 |
| v1.0.1 | 2026-12-16 | 共通集与项目事实分离：清除 cms-ee 专有的字段案例/禁词清单，模板路径中性化；修正守卫脚本文件名为 `check-fcs.py`；明确临时阶段不经中间层直接复制 |
| v1.1.0 | 2026-12-16 | 用户批准转 adopted；新增 `04-ENUMERATION.md` 普查层（E1–E7/B1–B7），FCL 从"契约校验"扩展为"规则驱动的功能发现" |
