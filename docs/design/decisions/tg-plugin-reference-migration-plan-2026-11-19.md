---
status: draft
topic: governance
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19「TG 应该也必须要能全量迁，这是最初设计就定下的方针」）
decided-at: 2026-11-19
landed-in: 待落地：orig-daemon plugins/routes/state、shell TemplateRenderer/PluginPage/api/daemon、orig-tg 适配层
superseded-by: —
scope: TG 作为第一个参考插件全量迁移到 .ohplug 形态的可执行方案；宿主标准能力补齐、conformance、切换顺序
enforced-by: 改插件宿主或 TG 工作台前先对齐本文 §4–§7；bug BUG-1095
ref: docs/design/decisions/tg-plugin-reference-migration-correction-2026-11-19.md；docs/design/decisions/module-restructure-2026-10-13/08-plugin-architecture.md；docs/design/specs/feature-stream-ingest.md；git-bug BUG-1095
---

# TG 参考插件全量迁移执行方案（2026-11-19）

## 0. 结论

TG 必须按原始设计 `08-plugin-architecture.md` 全量迁到 `.ohplug`。本方案不改方针，只解决「怎么迁而不砍功能」。

迁移判据不是「TG 能装成插件」，而是：**同一个 TG 工作台能力集合，在内置与外置两种部署形态下完全一致；外部插件能用同一套宿主能力复现，TG 的 conformance 报告就是第三方模板。**

A′（只共用凭证表单）与「C 另案重构」均已作废。BUG-1095 的 APP_ID/APP_HASH 运行时配置，是本文 Phase 1 的 `config_schema` 能力验收项。

## 1. 现状取证

| 面 | 当前实现 | 对全量插件化的影响 |
|---|---|---|
| 插件注册表 | `orig-daemon/src/plugins.rs`：`plugin.toml` manifest、`provides={tasks,health,control,resolver}`、本地 `.ohplug` 安装、sha256、默认停用 | 生命周期与安装基础设施已有，可复用；但 manifest 还没表达 tree/source/config flow |
| 插件页 | `shell/PluginPage.tsx` + `TemplateRenderer.tsx`：`table/detail/form/dashboard` 四布局、单一 `dataSource`、静态 actions | 不足以表达 TG 频道树 + 消息流 + 筛选 + 批量选择 |
| TG 工作台 | `TgPanel.tsx` / `TgFilterPanel.tsx`：频道列表、相册组、筛选词、批量入库、缓存过程态、在线预览、凭证链路 | 若直接迁会被砍成简单表单，正是用户明确反对的破坏实现 |
| 凭证 | 当前无编译期注入；链路 TOML > config.json > env > orig-tg | BUG-1095 需要运行时输入，内部版预置也只是默认值 |
| 播放边界 | 已归仓内容走 `/api/media/items/:id/raw|stream`；插件不参与播放热路径 | 符合原始设计红线，迁移时不得回退 |

## 2. 不变量（迁移中任何阶段都不许破）

1. **功能不删**：频道流、相册组、筛选、批量入库、缓存过程态、凭证配置、在线预览全部有插件契约落点。
2. **唯一播放器**：仍只有 `store.openViewer → MediaViewer → MediaViewer/VideoPlayer`，插件不得自带播放器或注入 JS。
3. **宿主唯一写库**：插件只通过宿主 ingest 接口归仓，不拿 library.db 路径。
4. **部署同能力**：内部版与公开版走同一 manifest / config_schema；编译期预置只是默认值，用户输入可覆盖。
5. **先宿主后 TG**：先在 demo 插件上验证标准能力与 conformance，再改 TG；不允许拿 TG 偶然形状直接定契约。

## 3. 宿主标准能力缺口台账

| # | TG 工作台能力 | 当前宿主能力 | 缺口判定 | 处置 |
|---|---|---|---|---|
| G1 | 频道树 / 当前频道切换 | `table` 单数据源，无树布局 | 宿主缺口 | 新增 `tree-stream` 布局：左树 + 中流 + 右详情，三个声明式 panel |
| G2 | 相册组消息流 / 组内多选 | 标准 `SourceItemCard` 尚未从 `TgCacheEntry` 抽出 | 宿主缺口 | 抽 `SourceItemCard`：标题、缩略图、来源状态、组标记、checkbox |
| G3 | 筛选词 / 搜索 | 无声明式 filter 控件 | 宿主缺口 | `filters[]` + `$form.keyword` 绑定，动作可把筛选词带入 `titleHint` |
| G4 | 批量入库 / 组入库 | actions 只支持静态 body / `$row` | 宿主缺口 | `selection` 绑定：`$selected.ids`、`$selected.groupIds` |
| G5 | 缓存过程态 | `provides:["tasks"]` 已有，2s activity 聚合已有 | 基本可用 | conformance 校验任务模型字段与 UI 归因，不为 TG 另开轮询 |
| G6 | 账号登录（phone-code） | 无标准账号流 | 宿主缺口 | 新增 `account.flow:phone-code` 标准组件：手机号 → 验证码 → 完成/错误 |
| G7 | APP_ID/APP_HASH 配置 | 设置页无通用 JSON Schema 表单 | 宿主缺口（BUG-1095） | `settings.schema` 落 JSON Schema；预置值写入 `default`，用户值写入插件 config 并覆盖 |
| G8 | 在线预览 / 未归仓字节 | 插件请求经 daemon 代理，无 ticket 契约 | 需标准化 | `POST /api/plugins/:id/preview-ticket` 返回短时 URL；已归仓播放仍走 daemon |
| G9 | 生命周期 / 启停 | `.ohplug` 通用 supervisor 已有；TG 仍内置特判 | 迁移缺口 | TG 打成 `.ohplug`；内置特判保留一个兼容窗口后删除 |
| G10 | conformance | 现有套件覆盖安装/代理/页面，不覆盖 TG 工作台能力 | 宿主缺口 | 扩充 G1–G9 的契约测试，以 TG 报告为第三方基线 |

## 4. 决策项

### D1. 宿主能力补齐方式

- 请求：TG 三栏工作台必须完整迁入插件，不允许砍成简单表单。
- 设计锚点：`08-plugin-architecture.md §1`（前端只有一套）、§7（扩展点清单）、`TemplateRenderer.tsx`。
**A. 扩展宿主标准能力，TG 只做数据适配（采用）**
- 涉及: `TemplateRenderer.tsx`、`PluginPage.tsx`、`api/daemon.ts`、`orig-daemon/plugins.rs`。
- 量化: 新增 1 个 `tree-stream` 布局、3 类绑定（filter/selection/account）、1 套 config_schema 表单；TG 前端定制渲染下降为数据映射。
- 回归风险: 宿主渲染器变更影响所有插件页；必须用现有四布局快照 + demo 插件回归守住。
- 后果: 第三方插件也能用同一能力，TG 成为真正参考实现。
**B. 插件自带前端 JS / iframe 复刻 TG 工作台（不采用）**
- 涉及: 插件包增加前端资源；宿主开放脚本或 iframe 沙箱。
- 量化: 等于新增一套 UI 运行时，v1 禁止清单要整体重写。
- 回归风险: 播放器被包裹、样式漂移、XSS 与版本兼容风险高。
- 后果: 违背「前端只有一套」，不可作为模板基线。
**C. 不做（不采用）**
- 涉及: TG 保持内置特例。
- 量化: 第三方插件没有可参考的工作台能力。
- 回归风险: 项目模板定位持续失守。
- 后果: 与用户本轮裁定冲突。

**结论**：采用 A。

### D2. 凭证配置边界（BUG-1095）

- 请求：公开版必须运行时输入 APP_ID/APP_HASH；内部版可预置，但也允许替换。
- 设计锚点：`08-plugin-architecture.md §3 config_schema`、本文 G7。
**A. 同契约不同预置，用户输入覆盖默认值（采用）**
- 涉及: `config_schema` 增加 `appId` / `appHash` 字段，orig-tg 读 config 的优先级改为 用户运行时值 > 编译期预置 > 环境变量链。
- 量化: 两份构建共用一份 schema 与一份设置 UI；新增 2 个配置字段、1 条覆盖判据。
- 回归风险: 已有 TOML/env 链路不能被打断；无配置时仍按旧链路启动。
- 后果: 内部/公开只是部署差异，不是能力差异。
**B. 预置即锁定，内部版不显示输入（不采用）**
- 涉及: 内部版单独 UI 分支。
- 量化: 至少两套设置渲染路径。
- 回归风险: 内外配置漂移，用户无法替换内置凭证。
- 后果: 与用户「内部也应该允许替换」冲突。
**C. 不做（不采用）**
- 涉及: APP_ID/HASH 仍只能改代码或环境变量。
- 量化: 公开版无法独立使用。
- 回归风险: 配置错误只能靠重编译修复。
- 后果: BUG-1095 未解决。

**结论**：采用 A。BUG-1095 在 Phase 1 完成，不单独另开「共通表单」路径。

### D3. 迁移与切换顺序

- 请求：直接迁 TG 容易变成砍功能换插件化。
- 设计锚点：`08-plugin-architecture.md §10`「先宿主与 conformance，再改 TG」。
**A. 四阶段切换（采用）**
- 涉及: Phase 0 冻结能力基线 → Phase 1 宿主能力 + demo conformance → Phase 2 TG 适配器与 `.ohplug` → Phase 3 双跑后删内置特判。
- 量化: 4 个阶段，每阶段有可独立失败的判据；TG 工作台能力 7 类逐条对齐。
- 回归风险: 双跑期需确保同一 ref 不重复入库；用 `(source,ref)` 幂等与只启用一份 TG 约束。
- 后果: 功能不回退，且能证明外部插件同能力。
**B. 直接把 TgPanel 搬进插件（不采用）**
- 涉及: 同时改宿主、插件、TG 三段。
- 量化: 一次性改动面最大。
- 回归风险: 出错时无法区分是宿主能力缺失还是 TG 适配错误。
- 后果: 与用户「流程没梳理清楚不要动手」的纠正冲突。
**C. 不做（不采用）**
- 涉及: TG 永久内置。
- 量化: 零迁移。
- 回归风险: 模板项目失去参考插件。
- 后果: 违反原始设计。

**结论**：采用 A。

### D4. 数据与播放边界

- 请求：插件化后不得让插件进程成为播放热路径或数据库第二写者。
- 设计锚点：`08-plugin-architecture.md §5.2 / §6.3`、`07-playback-performance-contract.md §6`。
**A. 插件只经宿主 ingest 归仓，播放与插件解耦（采用）**
- 涉及: `POST /host/v1/ingest`、preview-ticket、orig-tg 删除直写 library.db 的路径。
- 量化: 插件对宿主只保留 ingest / cache report / logs / notify / paths 五类调用；归仓后 kill 插件仍可播。
- 回归风险: 入库链路改动需 `(source,ref)` 幂等与删除联动双重验证。
- 后果: 插件崩溃不影响媒体库。
**B. 插件继续直写库，只包一层 .ohplug（不采用）**
- 涉及: 外部插件拿到 library.db 路径。
- 量化: 写者仲裁退化。
- 回归风险: 并发写坏库、删除联动失效。
- 后果: 违反宿主唯一写者。
**C. 不做（不采用）**
- 涉及: 插件无入库能力。
- 量化: 采集来源插件失去核心用途。
- 回归风险: 无。
- 后果: 不可用。

**结论**：采用 A。

## 5. 分阶段执行计划

### Phase 0 — 冻结 TG 工作台能力基线

- 输出 `verify_shots/plugin-tg-conformance/baseline.md`：逐项记录 G1–G10、现有 testid、按钮、错误态、截图。
- 冻结原则：后续任何「插件版没有」都判 NG，不解释成「插件形态差异」。
- 验收：基线清单与 `TgPanel.tsx` / `TgFilterPanel.tsx` 逐项对照，缺项 FAIL。

### Phase 1 — 宿主通用能力与 demo 验证

- 实现 G1–G8 的宿主标准能力；`PluginTemplate` 扩展 `panels[]` / `filters[]` / `selection` / `settings.schema`，仍禁止插件 JS。
- 用最小 demo 插件跑通 tree+stream、筛选、批量选择、账号 flow、config_schema、preview-ticket。
- BUG-1095 的 APP_ID/HASH 在这阶段落为 schema 字段与覆盖判据。
- 验收：demo 插件 conformance 全绿；现有四布局快照无回归；`config` 用户输入覆盖预置值。

### Phase 2 — TG 适配器与 `.ohplug` 打包

- orig-tg 增加标准端点适配：health/register/config/sources.tree/sources.items/sources.search/monitor/cache/events/preview。
- `TgPanel.tsx` 中渲染逻辑下沉到宿主 `SourcePanel`，只保留数据映射；旧 `/api/tg/*` 端点进入兼容窗口。
- 产出 `plugins/tg/tg.ohplug`；内部构建也安装同一包，只是预置凭证不同。
- 验收：TG 插件 conformance 与 Phase 0 基线逐项一致；同 ref 不重复入库；禁用插件后核心下载/媒体库/播放不受影响。

### Phase 3 — 双跑与内置特判退场

- 双跑期只允许一份 TG 生效（内置与插件互斥），默认切到插件；保留回退开关到用户完成 dev/bin 验收。
- 删除 daemon 中 `tg_enabled` 专用拉起分支、`TgPanel` 专属导航特判、`api/tg.ts` 私有通信模块。
- 验收：TG 作为普通 `.ohplug` 可安装/启用/停用/升级/回滚；conformance 报告成为第三方模板。

## 6. Conformance 判据（反向证伪必须 FAIL + exit 1）

1. 契约：health / register / shutdown / config / sources.* / cache.* / events 全通；令牌失效、版本不匹配、超时均给可行动错误。
2. 描述符：items/search 返回标准结构，无 HTML、无自定义动作枚举。
3. 能力：G1–G10 逐条有断言；任一条只在内置 TG 存在而插件版缺失即 FAIL。
4. 配置：内部版预置 APP_ID/HASH 时 UI 仍可输入并覆盖；公开版无预置时给出明确未配置原因。
5. 数据：重复 ingest 幂等；kill 插件后库内播放不中断；清缓存/删来源联动仍由宿主执行。
6. 前端：tree+stream 与现有四布局共用组件白名单；未知 layout/type 报错，不静默空页。

## 7. 验收与门禁

- `cargo test --manifest-path download-engine/Cargo.toml -p orig-daemon --lib`
- `npx tsc --noEmit`
- `python scripts/check-docs.py --changed-only <本文>,<纠正档>`
- `python scripts/check-decisions.py <本文>`
- conformance：`download-engine/verify/plugin-conformance/` 对 demo 与 TG 两轮，常态全绿；`--teeth` 对 G1–G10 各注入一处缺失，必须 FAIL + exit 1。
- 真机：用户 dev/bin 逐条对照 Phase 0 基线确认；`verify_shots/plugin-tg-conformance/` 留截图与 JSON。

## 8. 2026-12-17 NG 澄清：对照目标是内置 TG 的功能与流程（BUG-1385）

用户原话：「对比TG插件,功能,流程,完全不对. 所以提出NG」。这条澄清把 BUG-1385 的验收口径钉死在**与内置 TG 插件做功能/流程对照**，不是「tg-ref 页面能打开」「有下钻和流程容器」「核心三项能跑」就算通过。

- **对照基线**：仍以本文 G1–G10 与能力目录为准；此前 §5.1 已裁定「后续任何『插件版没有』都判 NG，不解释成『插件形态差异』」，本轮不新增豁免。
- **当前实测（修复后，2026-12-17）**：`scripts/verify_bug1385_tg_ref_core_flows.py` 为 `OK 8/8`；`scripts/verify_bug1385_tg_ref_parity.py` 为 `OK 10/10`；`scripts/verify_bug1385_host_plugin_capabilities.py` 为 `OK 7/7`。三套判据 `--self-test` 分别 `8/8`、`10/10`、`7/7`，不是恒绿空转；S5 反向突变两处（宿主布局白名单、插件 filters 端点）均命中目标断言并逐字节还原复绿。真栈：`verify_bug1132_tg_ref_coexist.cjs --phase installed` `7/7`（tree-stream 选频道后内容流 60 行），CDP 冒烟 5/5（勾选计数、批量入库流程、配置 schema、账号页）。
- **处置结果**：宿主通用能力（tree-stream/account 布局、selection、filters、配置读写端点、`ORIG_PLUGIN_DIR`、代理 Range 流式）与 tg-ref 全量流程适配已落地；任何「删掉参考插件入口」「把标签改成只读样例」都不属于修复；功能/流程不对等就是 NG。用户复验确认前，CONFIRM 的 P1 仍保留用户 NG 原话。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | TG 必须全量插件化；A′ 与「C 另案」作废 | 纠正档 §1；本文 §0 | 用户「TG 应该也必须要能全量迁」 |
| `M2` | 全量迁不等于砍功能；工作台能力逐条映射为宿主标准能力 | 本文 G1–G10 / D1 | 用户「偷懒,错误实现,混肴设计导致的项目性破坏」 |
| `M3` | 内部/公开只是部署边界；预置凭证只是默认值 | 本文 D2 | 用户「区别仅仅是项目内和项目外」 |
| `M4` | 先宿主与 demo conformance，再迁 TG；禁止边抽象边拿 TG 试 | 本文 D3 / Phase 1–2 | 原始设计 §10 + 用户「流程和设计的问题」纠正 |
| `M5` | 插件不得成为播放热路径或第二数据库写者 | 本文 D4 / §6.5 | 原始设计 §5.2 / §6.3 |
| `M6` | NG 对照目标是内置 TG 的功能/流程全量对等；禁止用「插件形态差异」豁免 G1–G10 缺项 | 本文 §8；BUG-1385；`verify_bug1385_tg_ref_parity.py` | 用户「对比TG插件,功能,流程,完全不对. 所以提出NG」 |

## 9. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-19 | 初版：把 TG 全量插件化方针落成宿主能力缺口、四阶段迁移与 conformance 判据 | BUG-1095；`08-plugin-architecture.md`；用户同日纠正 |
| 2026-12-17 | 新增 §8：明确 NG 的对照组是内置 TG 功能/流程，G1–G10 无「插件形态差异」豁免 | BUG-1385；用户「对比TG插件,功能,流程,完全不对」；`verify_bug1385_tg_ref_parity.py` |
