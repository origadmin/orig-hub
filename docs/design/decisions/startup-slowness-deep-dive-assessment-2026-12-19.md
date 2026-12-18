---
status: implemented
topic: governance
module: engine+shell
date: 2026-12-19
decided-by: 用户裁定 M1–M4；AI 按 A 方案实施
decided-at: 2026-12-19
landed-in: download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_startup_migration_gate.cjs；tauri-shell/verify/MANIFEST.md；docs/design/specs/boot-stage-timing.md
superseded-by: —
scope: daemon 冷启动 30.464s 的具体归因、可拆/可移/可改边界与判据；承接 `startup-flow-assessment-2026-12-19.md`，不改 TG/ffmpeg 启动语义
enforced-by: scripts/check-multi-review.py；后续实施须由 boot-stage-timing 规格与 verifier-first 判据守卫
ref: docs/design/decisions/startup-flow-assessment-2026-12-19.md；docs/design/specs/boot-stage-timing.md；docs/design/specs/daemon-keepalive.md；docs/standards/multi-review.md；download-engine/crates/orig-media/src/media.rs:1929-1940；download-engine/crates/orig-media/src/store.rs:1366-1605
created: 2026-12-19
---

# 启动慢的深度归因与可拆/可移/可改评审（2026-12-19）

> 实证结论：`schema migrations done` 单步 30464ms 中，至少 17139.7ms 来自一条**零行更新**的 `album_group` 回填。它每次启动都把 `media_item.ref` 拼成字符串，再对 127266 行 `media_message` 做两次相关全表扫。根因不是数据量，而是「幂等回填没有一次性收口 + 连接表达式使索引失效」。

## 1. 触发

用户原话：「细化调查具体"慢"的原因,能不能拆,能不能移,能不能改. 多人Review需要加入」。命中多人评审规则 T4（显式要求多人 Review）与 T3 的同型风险（旧判据只查日志字面量，不查真实耗时）。

真实现场（`%APPDATA%\com.origadmin.orighub\daemon.console.log` 最近一次冷启动段）：

| 阶段 | 实测 | 判读 |
|---|---:|---|
| `[store][boot] conn opened` | +0ms | 基准 |
| `[store][boot] schema migrations done` | +30464ms | 单一大桶，占 31.551s 的 96.6% |
| `BUG-304 reconcile done` | +30608ms | 144ms |
| `BUG-1076 index reconcile done` | +30899ms | 291ms |
| `BUG-309 recount done` | +31033ms | 134ms |
| `media handler state built` | +31080ms | 47ms |
| `registry plugins restore queued` | +31549ms | 469ms |
| `state built; serving /health from here` | +31551ms | 对齐桌面日志 |

补充取证：

- `schema.rs::CORE_DDL` 23 条语句在库副本上逐条执行共 **0.3ms**，不是建表批慢。
- `media.rs:1929-1940` 的 `album_group` 回填在库副本上 **17139.7ms**，`changed=0`；候选行数为 0，但 `media_message` 中 `group_id IS NOT NULL` 有 127266 行。
- 该 SQL 的 `EXPLAIN QUERY PLAN` 是 `SEARCH i USING INDEX sqlite_autoindex_media_item_1 (source=?)` + 两个 `CORRELATED SCALAR SUBQUERY` + 两次 `SCAN m`，索引完全没用上。
- `backfill_item_dims_from_messages`（`media.rs:1208-1250`）1654 行待查、46ms，不是瓶颈。
- 9 个 `mig.*` 一次性标记全部存在，v1–v4 标题回填链已跳过；旧日志中的 `database is locked` 不在本次 30.464s 段内。

## 2. 多视角评估结论

### 2.1 V1 领域 / 性能设计视角

- **最慢语句已被实证**：`media.rs:1929-1940` 的 `UPDATE media_item AS i SET album_group = (SELECT m.group_id FROM media_message m WHERE m.channel_id || ':' || m.message_id = i.ref AND m.group_id IS NOT NULL LIMIT 1) WHERE i.source='tg' AND i.album_group IS NULL AND EXISTS (...)`。库副本单条 17139.7ms、改 0 行；`||` 连接表达式让 `media_message` 主键 `(channel_id,message_id)` 无法参与查找，每个候选条目触发两次 127266 行扫描。
- **剩余约 13.3s 仍在同一桶**：现有打点只在 `store.rs:1599` 记一个 `schema migrations done`，桶内包含 `store.rs:1537-1598` 的 20+ 个迁移与 `media.rs:1581` 起的整条迁移链。按「已排除 CORE_DDL / 三个对账 / 标题回填标记 / 尺寸回填」后的代码，剩余候选是旧库补列/重建与仍无条件执行的回填；不先拆打点，不能把 13.3s 归给具体函数。
- **能否拆**：能。把 `schema migrations` 拆成 `core_ddl / album_group_backfill / dims_backfill / legacy_alter_chain / media_migrate_rebuild / marker_backfills` 六个子阶段；`album_group` 自身再拆成「一次性构建 ref→group_id 映射」+「只更新 pending id」两步。收益是把 30s 黑盒变成可归因、把 O(N×M) 变 O(N+M)。
- **能否移**：`album_group` 回填本身**不能简单移到 ready 之后**，因为详情/相册归属查询依赖该列；但可以加一次性标记后从「每次启动」移为「旧库升级首启」。BUG-304/1076/309 可移后台（幂等、非致命，`main.rs:372` 已有 spawn 范式），但本次合计仅 569ms，收益低、不应抢占首修。TG（`main.rs:372-380`）与 ffmpeg（`main.rs:413-421`）已经异步，不是优化对象。
- **能否改**：最小改法是给回填加 `app_setting` 一次性标记，并把相关子查询改为 Rust 侧一次扫描建 `HashMap<ref,group_id>` 后按 id 更新；备选是建 `(channel_id || ':' || message_id)` 表达式索引。必须保持「只填空、不覆盖」与 `ref` 身份语义；不可把 `group_id IS NULL` 的存量行凭空赋值。

### 2.2 V2 规则 / 契约视角

- **缺的是「迁移收口」契约**：`boot-stage-timing.md §4.2` 只要求 5 个 store stage，`store.rs:1599` 把 20+ 个动作塞进一个 `schema migrations done`。没有字段说明「哪条迁移是一次性、幂等键是什么、是否必须 ready 前完成、失败是否阻断」，所以 `album_group` 这种零行空转可以长期存在且无人察觉。
- **不能移的边界有规则依据**：旧库补列/重建与 `BUG-032` 纪律要求先于任何读写（`media.rs:1542`、`schema.rs:279-308`）；`media_episode` 四元组唯一键（`schema.rs:128`、`media.rs:1669`）必须在服务前成立；`daemon-keepalive.md:47-54` 的 ready 真源不可降格为「端口能连」。
- **可以移的边界**：BUG-304/1076/309 在 `store.rs:1625/1641/1660` 明示失败不阻断，且 recount 是派生值；若后台化，必须保留幂等与失败留痕。不要提前 serve `/health`：BootGate 的 `init()` 依赖 `/api/downloads` 与 `/api/config`，提前放行会把「慢」换成 `Failed to fetch`（`boot-time-regression-analysis-2026-12-01.md:89`）。
- **最小契约落点**：在 `docs/design/specs/boot-stage-timing.md` 扩 subsection，而不是新建 FCL feature 契约。FCL 管 display/actions/data_sources（`00-STANDARD.md:11-13,70-83`），启动链没有 UI 字段，硬塞会造幽灵字段。契约字段至少含 `stage_id / baseline / must_precede_ready / idempotency_key / blocking / expected_budget_ms`。
- **存量冲突**：`boot-time-regression-analysis-2026-12-01.md:2` 仍是 `draft`，但 P0 已 implemented（`boot-stage-timing.md:2`）；首份 startup assessment 已指出 `hub.py:191-210/304-314` 的弱判据，两档应交叉引用而非各自漂移。

### 2.3 V3 验收判据视角

- **现判据不能定位**：`verify_bug1217_boot_stage_timing.cjs` 只做源码字面量存在检查，`teeth` 只删同名字面量或改 prefix；它不打真实日志、不验毫秒、不验 stage 顺序与次数。因此 `t_open` 被挪到迁移之后、所有差值≈0，仍可能 PASS。
- **不改产品代码已完成的实证方法**：用 SQLite backup API 复制库到 `.workbuddy-ai/tmp/`，原件只读；对 `media.rs:1929` 跑 `EXPLAIN QUERY PLAN` 与 `BEGIN; UPDATE; ROLLBACK` 单条计时；查 `app_setting` 的 `mig.*` 标记排除已收口链；对 `backfill_item_dims` 做 1654 行点查计时。本次输出已给出 17139.7ms / changed=0 / plan / 46ms / 9 markers 五个实数。
- **后续 L1–L4 判据**：L1 纯函数校验「ref→group 映射」只填空、冲突取既定优先级；L2 静态断言 6 个子 stage 唯一且顺序固定、`t_open` 在迁移前；L3 反向牙齿至少三条：① 去掉一次性标记守卫必须 FAIL；② 把映射改回 `||` 相关子查询必须 FAIL；③ 删任一 `boot()` 打点必须 FAIL；L4 真栈冷启日志六个子 stage 各一次、单调、`album_group` 子阶段 <200ms。无 DOM 变更，不需要 L5。
- **必须锁定的数据不变量**：一集恒一行 `UNIQUE(series_id,season,episode_no,episode_part)`；`album_group` 只填空不覆盖；`media_blob.refcount` 只数 `.blobs` 字节且 0 行也留痕（`store.rs:1657-1662`）；旧库升级用例 `legacy_db_migrates_without_failing_open`（`media.rs:14871`）必须继续通过。

## 3. 根因归一

唯一根因是「幂等回填缺少一次性收口，且事实连接用字符串表达式绕过索引」：`album_group` 回填在库已收口后仍无条件执行，把 `ref` 拼接后对 127266 行流水做两次相关全表扫，实测空转 17.14s；同类重活又被统一塞进 `schema migrations done` 单一打点，导致判据只能证明「有日志」而不能证明「具体到哪条、耗时多少」。

## 4. 整体方案

| 层 | 动作 | 落点 | 验收口径 |
|---|---|---|---|
| 领域 / 性能 | 给 `album_group` 回填加 `mig.album_group_backfill_v1` 一次性标记；把相关子查询改为一次扫描建映射 + 按 id 只填空更新；保留失败不阻断 | `media.rs:1928-1945` | 副本 warm 库单条 <200ms、changed=0；旧库首次仍能回填 |
| 可观测 | 把 `schema migrations` 拆成六个子 stage，分别记 `baseline / ms / blocking`；`t_open` 保持在迁移前 | `store.rs:1537-1599`、`boot-stage-timing.md §4.2` | 六个子 stage 各一次、单调；`unattributed_ms=0` |
| 契约 | 在 `boot-stage-timing.md` 写清一次性迁移的 `idempotency_key`、`must_precede_ready`、`expected_budget_ms`；不改 FCL | `docs/design/specs/boot-stage-timing.md` | 每个迁移函数有且仅有一个契约条目 |
| 判据 | 按 L1–L4 建判据；先拿当前代码跑红，再实现跑绿；S5 三牙变异与指纹还原；每个 stage 带 `expected_budget_ms`，超预算打 SLOW | 新 verifier + `tauri-shell/verify/MANIFEST.md` | self 全绿；teeth 三条必红；真栈 `album_group` 子阶段 <200ms；warm 启动 `skipped=1` |
| 可移项 | BUG-304/1076/309 后台化单列后续项，不与本次首修捆绑；必须带幂等与失败留痕判据 | `store.rs:1625-1668`、`main.rs:372` 范式 | 合计 569ms 低优先，先不动 |
| 文档 | 本档链接回首份 startup assessment；两档 `status` 与台账同步 | `docs/design/decisions/`、`docs/README.md` | check-docs / check-multi-review PASS |

## 5. 待拍板项

| 选项 | 内容 | 取舍 |
|---|---|---|
| **A（推荐）** | 按 §4 先修 `album_group` 空转 + 拆六个子 stage + 补 L1–L4 判据与超预算 SLOW 检测；不改 BUG-304/1076/309 顺序 | 直接消掉已证实的 17.14s；首次迁移可慢、后续 warm 必须快；剩余 13.3s 与任何未来超预算都有具名信号 |
| **B** | 只加 `app_setting` 一次性标记，暂不拆子 stage、不写新判据 | 最小 diff、最快降时；但剩余 13.3s 仍不可归因，旧判据仍假绿 |
| **C** | A + 把 BUG-304/1076/309 一并后台化 | 理论最彻底；本次合计仅 569ms，且引入后台一致性风险，不建议与首修同轮 |

推荐执行 A：先让 17.14s 空转消失，再用同轮新增的子 stage 打点拿下一次冷启动的真实分布，随后才决定是否进入 C。

## 6. 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | `schema migrations` 名字误导：真正建表批 `CORE_DDL` 每次执行但仅 0.3ms；30.464s 是一次性回填被放在同一桶里且没有收口标记 | 本文 §1/§2.1；`boot-stage-timing.md §6 I3` | 2026-12-19 用户「schema migrations 这是建表吧?」 |
| `M2` | 用户裁定：首次迁移可慢，后续必须快；超预算必须被检测，不能静默等 30s | `boot-stage-timing.md` M4 / I3 / I4 / §7；本文 §4/§5 A | 2026-12-19 用户「第一次慢->后续不需要快,这样不行吗? 出问题检测慢.」 |
| `M3` | 项目已有 `app_setting.mig.*` 收口范式（`media.rs:420-427/477-479`），9 个标记已生效；缺标记的是 `album_group`（`media.rs:1928-1940`），所以修法是补标记而不是改“幂等”定义 | 本文 §2.1/§4；`media.rs:319-356` | 2026-12-19 库副本实证与标记查询 |
| `M4` | 建议 A 执行顺序：一次性标记 + 映射改写 + 六子 stage + SLOW 预算；BUG-304/1076/309 后台化单列后续 | 本文 §5；`boot-stage-timing.md §7` | 三视角评审合并 |

## 7. 实施结果与实证

| 层 | 结果 | 证据 |
|---|---|---|
| 一次性收口 | `mig.album_group_backfill_v1` 写入 `app_setting`；pending 为空也写标记；二次调用直接 `skipped=1` | `media.rs::backfill_item_album_group_once`；单测 `album_group_backfill_is_one_shot_and_only_fills_blanks_m4` / `album_group_backfill_marks_done_without_pending_rows_m4` |
| 索引友好 | 去掉 `channel_id || ':' || message_id` 相关子查询，改为「待填 id/ref → 一次扫流水建映射 → 按 id 只填空」 | `verify_startup_migration_gate.cjs` A4/A5/A6；`--teeth` T2 装回旧 SQL 必红 |
| 子 stage / SLOW | 六个具名 stage 各有 200ms 预算；超预算打 `[store][boot][SLOW] stage/actual_ms/budget_ms/baseline` | `verify_startup_migration_gate.cjs` 常态 15/15 + teeth 6/6；旧 `verify_bug1217_boot_stage_timing.cjs --teeth` 15/15 |
| 编译 / 单测 | `cargo check -p orig-daemon -p orig-media` PASS；`cargo test -p orig-media --lib -- --test-threads=4` 578 passed / 0 failed / 1 ignored | `.workbuddy-ai/evidence/orig-media-full-tests-final-2026-12-19.txt` |
| 库副本首次打开 | `album_group_backfill elapsed_ms=423 budget_ms=200 skipped=0 changed=0`，SLOW 行实际出现，证明预算检测有牙 | `.workbuddy-ai/evidence/startup-warm-profile-2026-12-19.txt` |
| 库副本 warm 复开 | `album_group_backfill elapsed_ms=0 skipped=1 changed=0`；`schema migrations done` 从 30464ms 降到 86ms，无 SLOW | `.workbuddy-ai/evidence/startup-warm-profile-second-open-2026-12-19.txt` |
| 真 release bin | `bin/orig-hub.exe` 39fa204c…；`health.build=b9a59792bbe8` 且 `buildMatch=true`；真库 `album_group_backfill 0ms skipped=1`、`schema migrations done +44ms`；`19786/api/config=200`、`19786/health=200`、`19787/health=200` | `docs/bugs/CONFIRM.md` §七十；`.workbuddy-ai/evidence/bin-delivery-final-2026-12-19.txt` |

首次打开 423ms 属「一次性迁移可慢」，SLOW 是预期信号；warm 复开 0ms 是本次用户裁定的硬判据。BUG-304/1076/309 仍保持原顺序，未与首修捆绑。
