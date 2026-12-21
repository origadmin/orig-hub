---
status: active
author: 高见远（架构师）
date: 2026-12-22
topic: governance
module: engine
decided-by: 主理人 2026-12-22 批准「按矩阵补判据并接入门禁」
decided-at: 2026-12-22
landed-in: scripts/check-test-matrix.py · download-engine/crates/orig-media/src/media.rs::ISOLATION_MATRIX
---

# 隔离维度测试矩阵（Test Matrix）

> **一句话**：身份隔离类逻辑不许按 BUG 编号补单点测试，必须按「**维度 × 动词 × 取值类**」矩阵固化；
> 新增分类列不登记矩阵，门禁直接拒绝。

---

## 0. 为什么需要这份规则（实测缺陷，可复核）

| 事实 | 实测 |
|---|---|
| `media.rs` 测试标注 | 180 处，非零覆盖 |
| 按 BUG 编号命名的测试 | 110 个唯一名（38.6%）——事故驱动，非契约驱动 |
| 测试模块内边界/中值关键词 | 2 处 |
| 门禁脚本 | 29 个，无一个检查代码测试覆盖或 CRUD 矩阵 |
| BUG-1394 / BUG-1397 | 同一个 invariant（身份隔离）在显示层与删除层分别漏掉；BUG-1394 曾 R-A 回退重做 |

**根因**：按 BUG 编号补测试只锁当次路径，换动词必然重漏。机制自激：
`补单点测试 → 同构路径继续漏 → 新 BUG → 再补`。本规则用矩阵切断该循环。

---

## 1. 矩阵定义

真源是 `download-engine/crates/orig-media/src/media.rs` 中
`// BEGIN ISOLATION_MATRIX` / `// END ISOLATION_MATRIX` 之间的常量；门禁脚本离线解析同一份声明。

| 轴 | 取值 | 含义 |
|---|---|---|
| 维度 | `content_type` / `kind` / `source` | `media_item` 上的身份隔离列；**新增列必须登记** |
| 动词 | `create` / `read` / `update` / `delete` / `reindex` | 每条维度都必须覆盖的五个动作 |
| 取值类 | `lower` / `middle` / `upper` / `empty` / `below_lower` / `above_upper` | 下限 / 中值 / 上限 / 空值 / **超下限** / **超上限** |

每个维度在源码里由 `values(dim, class)` 给出六类实际落库值；越界两类用枚举两端之外的哨兵串
（如 `!below-main` / `!above-other`），判据是非法值不得产生跨维度越界行为。
五个动词测试函数各自遍历全部维度 × 全部取值类，合计 3 × 5 × 6 = **90 格**。

---

## 2. 判据（G1–G6）

| 编号 | 判据 |
|---|---|
| G1 | 矩阵声明锚点存在且可解析 |
| G2 | 三个已知隔离维度齐全 |
| G3 | 每维度覆盖五个动词与六个取值类（含超下限 / 超上限） |
| G4 | 五个动词测试函数存在，且函数体必须引用 `ISOLATION_MATRIX`（禁空壳） |
| G5 | schema 反向核对：`media_item` 的列减去非隔离白名单后，剩余列必须全部登记进矩阵；新增列不登记即 FAIL |
| G6 | `--self-test` 六类反向变异（删维度 / 删动词 / 删取值类 / 删函数 / 测试空壳 / 新增未登记列）各自必须 FAIL |

**判据有牙**：G5 使「新增隔离维度却忘了补测试」在提交前变成硬失败，而不是靠人记得。

---

## 3. 新增隔离维度的流程

1. `media_item` 新增分类列 → 同时在 `ISOLATION_MATRIX` 登记该维度。
2. 在 `values(dim, class)` 补齐四类实际落库值。
3. 五个动词测试函数自动遍历新维度；若某动词无法表达语义，必须在测试里写明合法等价动作。
   现例：`source` 参与 `UNIQUE(source, ref)`、`kind` 注册后不可变（BUG-190 触发器），
   两者都禁止原地改，合法等价动作是「新 ref 重建」，并断言原行一字不动。
4. 若新列**不是**隔离维度，加入 `scripts/check-test-matrix.py::NON_ISOLATION_COLUMNS` 并写明理由。

---

## 4. 验证命令

```bash
python scripts/check-test-matrix.py --self-test
python scripts/check-test-matrix.py
cd download-engine && cargo test -p orig-media --lib isolation_matrix
```

门禁登记见 `docs/standards/gates.md`；本文件在 `docs/README.md` §四规则表登记。
