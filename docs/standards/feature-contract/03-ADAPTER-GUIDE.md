# 功能契约 adapter 接入规范（跨项目）

> **文档 ID** : ENG-FCL-ADAPTER
> **版本**    : v1.0.0
> **状态**    : adopted（2026-12-16 用户批准）
> **依赖**    : `00-STANDARD.md`、`01-SCHEMA.schema.json`

---

## 0. 设计原则

标准与 Schema **项目无关**；差异全部收敛到一个 `fcs.adapter.json`。任何项目（cms-ee / hub / fate）接入只需：写 adapter → 建一个样板契约 → 挂守卫。不改标准、不改 Schema、不改守卫脚本。

## 0.5 共通分发集（临时方案：直接复制）

临时阶段**不设中间层**：从 cms-ee 共通集逐字复制到目标项目，不经任何其他流程项目。

| 类别 | 文件 | 处理 |
|---|---|---|
| 共通（复制） | `00-STANDARD.md`、`01-SCHEMA.schema.json`、`02-TEMPLATE.contract.json`、`03-ADAPTER-GUIDE.md`、`04-ENUMERATION.md`、`scripts/check-fcs.py`、`scripts/scan-features.py`、`fcs.adapter.template.json` | 逐字复制，不改内容；`scan-features.py` 的端点前缀从目标项目 adapter 的 `endpoint_contract.prefix` 注入，脚本内不写死 |
| 项目自有（禁止复制） | `examples/<feature>.contract.json`、`fcs.adapter.json`、`fcs.deviations.json`、`fcs.registry.json`、`fcs.registry.baseline.json`、`FEATURE_REGISTRY.md`、构建链挂载 | 各项目实测后用扫描器生成，禁止沿用源项目的值 |

复制时在目标项目 `fcs.adapter.json` 顶层写入 `_bundle` 印记：

```json
"_bundle": {
  "source": "orig-cms-ee",
  "source_commit": "<复制时的源提交 hash>",
  "scope": "common",
  "expiry": "<回收或重新评估日期>",
  "direction": "ee->project"
}
```

- **单向**：只允许 EE → 项目；禁止在目标项目改共通文件后反向写回 EE。
- **到期**：`expiry` 到达后须重新评估来源，未重新评估不得继续复制。
- **禁止带值复制**：adapter 中的路径、端点前缀、偏差基线必须按目标项目实测重写，不得沿用 cms-ee 的值。

## 1. adapter 文件

放在项目根 `fcs.adapter.json`：

```json
{
  "project": "<project-id>",
  "contract_roots": ["<contract-root>"],
  "path_base": ".",
  "endpoint_contract": {
    "file": "<generated-endpoint-types>",
    "prefix": "<endpoint-prefix>",
    "note": "该项目生成的端点契约产物；端点是否在契约中据此判定"
  },
  "source_roots": {
    "frontend": "<frontend-root>",
    "backend": "<backend-root>",
    "acceptance": "<acceptance-root>"
  },
  "checks": ["schema", "fields-provided", "paths-exist", "deviations-ratchet"]
}
```

所有 `<...>` 占位符必须由目标项目实测填入，禁止沿用其他项目的值；cms-ee 的实值见其项目自有的 `fcs.adapter.json`（不随共通集复制）。

字段说明：

| 字段 | 含义 |
|---|---|
| `contract_roots` | 契约 JSON 所在目录（可多个） |
| `path_base` | 契约内相对路径的解析基准（相对项目根） |
| `endpoint_contract.file` | 该项目"传输契约"生成物；cms-ee 是 `api.d.ts`，hub 可能是 `bindings/` 或 Rust 生成的 OpenAPI 客户端 |
| `source_roots` | 前端/后端/验收代码根，用于校验 `impl.file` / `entrypoints[].file` / `acceptance.script` 存在 |
| `checks` | 启用哪些守卫项 |

## 2. 各项目差异对照（接入清单）

| 项目 | 传输契约源 | 前端根 | 后端根 | 验收根 | 状态 |
|---|---|---|---|---|---|
| orig-cms-ee | `api/proto/v1` → `api.d.ts` | `web/src` | `internal` | `tests/acceptance` | 样板已建（dashboard） |
| orig-hub | 待定（Rust sidecar / Go download engine，需确认 OpenAPI 或 bindings 产物） | 待定 | 待定 | 待定 | 未接入 |
| babyname/fate | 待定（Go 单仓，需确认是否有 openapi 产物） | 待定 | 待定 | 待定 | 未接入 |

> hub / fate 的 adapter 值**不得凭猜测填写**——须在该项目实测确认传输契约产物与目录后写入。这是接入的前置条件，不是可选项。

## 3. 接入四步（每项目）

1. **实测**：复制 `fcs.adapter.template.json` 为 `fcs.adapter.json`，按该项目实测填入所有 `<...>` 占位符（传输契约产物、端点前缀、前端/后端/验收代码根、各枚举正则），写 `_bundle` 印记。**禁止猜测或沿用源项目的值。**
2. **建样板**：选一个高频功能，按 `02-TEMPLATE.contract.json` 填真实契约；把已知偏差登记进 `deviations`（棘轮起点）。
3. **跑普查**：运行 `python scripts/scan-features.py --root . --adapter fcs.adapter.json --write-baseline`，生成 `fcs.registry.json`、人读总账与 HARD 棘轮基线。逐条审视涌现的断链，把暂不修的 HARD 确认为基线债。
4. **挂守卫**：把 `scripts/check-fcs.py` 与 `scripts/scan-features.py` 加入该项目的检查链（cms-ee 即 `make lint` 的 `check-fcs` / `check-feature-registry`）；首次运行应绿（偏差与 HARD 均已登记），之后新增偏离或新增 HARD 断链立红。复制来源按 §0.5 记录 `_bundle` 印记。

## 4. 与现有体系的关系

- **不取代** proto / ent / token / file-routes 四类已有的源；FCL 在它们之上补"功能语义"这一层。
- **不重复** FEATURE_DOSSIER：后者是散文投影，契约 JSON 是源；二者并存时以 JSON 为准。
- **不修改** `AGENTS.md`：本层已转 adopted，但治理入口仍由用户裁定是否纳入，不擅自改。

## 变更历史

| 版本 | 日期 | 变更摘要 |
|------|------|----------|
| v1.0.0 | 2026-12-16 | 初版：adapter 字段定义、三项目接入对照、三步接入流程 |
| v1.0.1 | 2026-12-16 | 新增 §0.5 共通分发集：直接复制（不设中间层）、禁止复制清单、`_bundle` 印记与单向约束；修正守卫脚本文件名 |
| v1.1.0 | 2026-12-16 | 用户批准转 adopted |
| v1.1.1 | 2026-12-16 | 复制清单纳入 `04-ENUMERATION.md` / `scan-features.py` / adapter 模板；接入流程扩为四步（加普查基线） |
