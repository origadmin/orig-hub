---
status: implemented
topic: governance
module: engine
date: 2026-12-02
decided-by: AI（BUG-1217 分析档 §5 P0 推荐；用户 2026-12-02「继续处理你的任务」授权推进）
decided-at: 2026-12-02
landed-in: download-engine/crates/orig-daemon/src/main.rs；download-engine/crates/orig-media/src/store.rs；download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_startup_migration_gate.cjs
superseded-by: —
scope: BUG-1217 P0：daemon 启动分段计时日志；2026-12-19 增一次性迁移收口与超预算慢检测规则，不改业务数据语义
enforced-by: 规格先行于代码；判据必须反向证伪（删任一 stage 打点必 FAIL + exit 1）；warm 启动跳过已完成迁移；超预算必须 SLOW 留痕
ref: BUG-1217(4a26029)；docs/design/decisions/boot-time-regression-analysis-2026-12-01.md §3/§5 P0；docs/design/decisions/startup-slowness-deep-dive-assessment-2026-12-19.md；AGENTS.md §5
---

# 启动分段计时（功能设计书）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | daemon 启动分段计时 |
| 入口组件 | 无 UI；日志出口 `[daemon][boot]` / `[store][boot]` |
| 关联文件 | `download-engine/crates/orig-daemon/src/main.rs`、`download-engine/crates/orig-media/src/store.rs` |
| 关联 BUG / 决策档 | BUG-1217 / `boot-time-regression-analysis-2026-12-01.md` |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 启动慢 = daemon `state built` 从 306ms 涨到 8–15s，非 webview | 分析档 §2；本文件 §1 | 2026-12-01 用户「之前速度很快，现在变得很慢」 |
| `M2` | 现有日志只有 4 个 stage，state 内部无分段 ⇒ 先补计时再优化 | 分析档 §3/§5 P0；本文件 §4 | 2026-12-01 用户「这部分是否有日志记录？」 |
| `M3` | ffmpeg warm-up 已异步且不在启动关键路径，撤回为启动优化项 | 分析档 §6；本文件 §1 不做 | 2026-12-01 用户「ffmpeg 预热异步化是什么？」 |
| `M4` | 首次迁移可慢，后续必须快；已完成迁移靠 `app_setting.mig.*` 收口，超预算必须被检测 | 本文件 §6/§7；深度评审档 §1/§4 | 2026-12-19 用户「schema migrations 这是建表吧? … 第一次慢->后续不需要快,这样不行吗? 出问题检测慢.」 |

## 1. 模块定位与边界

- **职责**：在 daemon 冷启动链路上打印可机器读取的分段耗时，回答「8–15 秒到底花在哪」。
- **不做什么**：
  - 不改 `state built` 的串行顺序，不把重活挪到后台（那是 P1/P2，需另立规格）。
  - 不碰 ffmpeg warm-up（M3：已 `tokio::spawn` + 3s 延时，不在关键路径）。
  - 不改变 `/health` 放行条件、BootGate 判据或任何产品行为。
- **单一真源**：daemon 侧 `main.rs` 的 `stage()` 闭包；媒体库内部 `Store::open` 的 `[store][boot]` 计时器。
- **分层归属**：engine（orig-daemon + orig-media），零前端改动。

## 2. 状态显示清单

本轮无 UI，只有日志状态行：

| # | 显示项 | 含义 | 来源 | 条件 | 异常 |
|---|---|---|---|---|---|
| 1 | `[daemon][boot] +NNNms <stage>` | 相对进程起点的 daemon 阶段耗时 | `main.rs::stage` | 每次冷启动 | 打印失败不影响启动 |
| 2 | `[store][boot] +NNNms <stage>` | 相对 Store::open 起点的内部阶段耗时 | `store.rs::Store::open` | 媒体库打开时 | 非致命，不抛错 |

## 3. 渲染规范

不适用（无 UI）。日志文本硬约束：

- 前缀固定 `[daemon][boot]` / `[store][boot]`，毫秒字段固定 `+{:>6}ms` 右对齐，便于 diff 与 grep；
- 阶段名固定英文短串，不改既有 4 个 daemon stage 名（`process start` / `config loaded` / `bound …` / `state built; serving /health from here`）；
- 新增 stage 名见 §4.3，禁止同义多名。

## 4. 数据来源与接口

### 4.1 daemon 主链（`main.rs`）

沿用现有 `let t0 = Instant::now(); let stage = |name| …`，在下列既有步骤之后补打点：

1. `engine task store opened`（`TaskStore::open` 之后）；
2. `daemon media store opened`（`MediaStore::open` 之后）；
3. `media handler state built`（`Store::open` 构建 `AppState` 之后）；
4. `share listener restored`（`state.share.restore` 之后）；
5. `registry plugins restore queued`（`restore_registry_plugins` 之后）；
6. `transcode scheduler started`（`init_scheduler` + repair loop 之后）。

### 4.2 媒体库内部（`store.rs::Store::open`）

以 `Store::open` 入口为 `t_open`，在下列点打印 `[store][boot]`：

1. `conn opened`（连接建立后）；
2. `schema migrations done`（`crate::media::migrate` 之后）；
3. `BUG-304 reconcile done`（`reconcile_unfiled_items` 之后）；
4. `BUG-1076 index reconcile done`（`reconcile_ingested_index_rows` 之后）；
5. `BUG-309 recount done`（`recount_blobs` 之后）。

### 4.3 stage 名清单（唯一口径）

`process start` / `cwd anchored to data root` / `config loaded` / `bound …` /
`engine task store opened` / `daemon media store opened` / `media handler state built` /
`share listener restored` / `registry plugins restore queued` / `transcode scheduler started` /
`state built; serving /health from here` /
`conn opened` / `schema migrations done` / `BUG-304 reconcile done` /
`BUG-1076 index reconcile done` / `BUG-309 recount done`。

### 4.4 M4 迁移子阶段契约（唯一口径）

- 子阶段在 `media::migrate()` 内打点，日志前缀 `[store][boot][stage]`，基准字段固定 `baseline=migrate`；与 `Store::open` 的 `[store][boot] +NNNms`（基准 `t_open`）**不混算差值**。
- 执行顺序固定：`core_ddl` → `media_migrate_rebuild` → `legacy_alter_chain` → `album_group_backfill` → `marker_backfills` → `dims_backfill`。`expected_budget_ms` 唯一真源是 `BOOT_STAGE_BUDGETS`。
- 常规行字段：`stage / elapsed_ms / budget_ms / baseline`，可附子阶段事实（如 `filled`）；SLOW 行字段：`stage / actual_ms / budget_ms / baseline`，前缀 `[store][boot][SLOW]`，只留痕不改控制流。
- `album_group_backfill` 行必须带 `skipped=<0|1> changed=<n>`；warm 库命中一次性标记时 `skipped=1`、`changed=0`，预算 200ms。
- 原有外层 `boot("schema migrations done")` 保留，代表整个 `crate::media::migrate()` 桶；子阶段不是它的同义替代。

## 5. 更新频率与刷新模型

- 每个 daemon 进程**启动一次**，日志一次性输出，不轮询、不持久化到 DB。
- 计时器是纯观测：`Instant::elapsed()` 不算失败路径；任何打点失败（eprintln 失败）不改变控制流。

## 6. 状态语义与判据

- 同一进程内 `+NNNms` 必须单调不减；不同进程的绝对值可直接比较。
- `[store][boot]` 的阶段从 Store::open 起算，**不得**与 `[daemon][boot]` 混算差值为「某阶段耗时」而不注明基准。
- 不变量 I1：stage 只打印，不改业务分支、不改 `/health`、不新增等待。
- 不变量 I2：ffmpeg warm-up 仍只在 spawn 分支打印既有 tracing INFO，不进本清单。
- 不变量 I3（M4）：一次性回填必须有 `app_setting.mig.*` 标记；首次迁移可慢，warm 启动必须跳过已完成迁移。没有标记且每次都执行的回填视为缺陷，不用“幂等”替代收口。
- 不变量 I4（M4）：每个 stage 必须有 `expected_budget_ms`；超预算打 `[store][boot][SLOW]` / `[daemon][boot][SLOW]` 行，字段含 `stage / actual_ms / budget_ms / baseline`。SLOW 是可观测信号，不改控制流、不吞掉成功启动。

## 7. 验收判据

- 静态判据 `tauri-shell/verify/verify_bug1217_boot_stage_timing.cjs`：
  - 11 个 daemon stage 锚点 + 5 个 store stage 锚点存在；
  - 既有 4 个 stage 名未被改名；
  - stage 只出现在 `eprintln!`/闭包内，不在 `if`/`await` 控制分支里。
- 反向证伪（teeth）：删任一新增 stage 打点、把 `[store][boot]` 改成别的 prefix、把 `stage` 变成同步等待 ⇒ 各自 FAIL + exit 1。
- M4 判据 `tauri-shell/verify/verify_startup_migration_gate.cjs`：静态核一次性标记、旧相关子查询消失、六子 stage 与正预算、SLOW 字段、warm `skipped=1` 明细；`--self-test` 与 `--teeth` 反向证伪。
- warm 库二次启动时 `album_group_backfill` 子 stage 必须 `skipped=1` 且 `<200ms`；删除一次性标记守卫必须 FAIL；stage 超预算必须出现 SLOW 行且字段齐全。
- `cargo check --manifest-path download-engine/Cargo.toml -p orig-daemon -p orig-media` PASS。
- 真机冷启动日志取样交用户 dev 栈；沙箱不代起 daemon。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-02 | 初版：按 BUG-1217 P0 定义 11+5 个分段打点与反向证伪 | 本文件；`verify_bug1217_boot_stage_timing.cjs` |
| 2026-12-02 | 落地：main.rs 补 6 个 daemon stage；store.rs 补 5 个 `[store][boot]` 计时；判据 15/15 PASS | `verify_bug1217_boot_stage_timing.cjs --teeth`；`cargo check -p orig-daemon -p orig-media` PASS |
| 2026-12-19 | M4：新增一次性迁移收口、六子 stage、SLOW 预算与 verifier-first 判据 | `docs/design/decisions/startup-slowness-deep-dive-assessment-2026-12-19.md`；`verify_startup_migration_gate.cjs` |
