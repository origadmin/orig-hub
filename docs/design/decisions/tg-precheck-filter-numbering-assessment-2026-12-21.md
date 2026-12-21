---
status: decided
topic: tg
module: engine+shell
date: 2026-12-21
author: AI（V1 领域设计 / V2 规则契约 / V3 验收判据三视角独立评审）＋主理人汇编
decided-by: 用户 2026-12-21 20:17「ok」（确认 D1-A / D2-A / D3-A；D4 维持现状）
decided-at: 2026-12-21
landed-in: docs/design/specs/feature-tg-precheck.md；docs/standards/feature-contract/examples/tg-filter.contract.json；docs/standards/feature-contract/examples/tg-ingest.contract.json；tauri-shell/src/domains/tg/filterMedia.ts；tauri-shell/src/components/TgFilterPanel.tsx
scope: TG 筛选命中工作台的预检受体、批量预检态、纯文本命中过滤、入库自动编号第一顺位；不含播放/下载任务栏改版
enforced-by: scripts/check-multi-review.py、scripts/check-docs.py、scripts/check-fcs.py
ref: docs/design/specs/feature-tg-precheck.md；docs/design/specs/feature-ingest.md；docs/design/specs/taskbar.md；docs/standards/feature-contract/examples/tg-filter.contract.json；docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md
created: 2026-12-21
---

# TG 预检、筛选与入库编号四点需求评审（2026-12-21）

> 用户原话：「1. 无内容，纯图片的无法预检，这部分没有考虑。2. 探测当前筛选没有锁，按下后没有状态，底部状态栏部分有没有考虑这部分，是否需要考虑？3. 大量列表部分被加入筛选，这部分能不能过滤掉？这个纯列表，不存在入库可能，但是修复不能复杂化，破坏当前既有规则。4. 入库规则，自动计算，按标题集号始终是第一顺位，现在是不是？还是追加是第一顺位？」
>
> 截图事实：TG 命中详情标题为「今日群内更新日历」，正文是大量剧名 + EP 号的纯文本列表，控件显示「入库前预检」，列表没有视频受体。该截图证明纯文本命中会进入当前工作台并暴露预检入口。
>
> 本轮命中 `multi-review.md` T2（跨预检 / 筛选 / 编号的整体需求裁定）与 T3（既有判据无法覆盖用户仍可复现的破坏）。三视角独立评审。**本档只交付评审、判据草案与缺陷归档建议，不改产品代码。**
>
> **2026-12-21 20:17 四点裁定**：用户「ok」确认 D1-A / D2-A / D3-A，D4 维持 `byTitle` 现状。任务栏前置冻结已于 20:10 解除，本轮按判据先行实施；底栏槽位与 `taskbar.contract.json` 不改。详见 `docs/design/decisions/taskbar-prototype-gate-ng-assessment-2026-12-21.md`。

---

## 1. 触发

| 项 | 内容 |
|---|---|
| 触发类型 | T2 整体设计裁定 + T3 判据假绿风险 |
| 用户原话 | 见文首四点；第 2 点明确问底栏是否需要考虑，第 3 点明确要求「修复不能复杂化，破坏当前既有规则」 |
| 本轮口径 | 从「单元是否含可入库媒体」这一领域边界重评四点，不从当前按钮补丁出发 |
| 取证基线 | `feature-tg-precheck.md`、`feature-ingest.md`、`tg-filter.contract.json`、`taskbar.contract.json`、`TgFilterPanel.tsx`、`store.rs`、`ingestLanding.ts`、`verify_bug1310*`、`verify_bug1341*`、`verify_taskbar_slots*` |
| 查重结论 | 不新建重复缺陷；追加到 `BUG-1310`、`BUG-1354`、`BUG-1194`、`BUG-1288`，底栏问题关联 `BUG-1305` |

---

## 2. 多视角评估结论

### 2.1 V1 领域设计视角（单元边界先于按钮）

- 预检规格只围绕 video 定义 T1/T2：`POST /api/tg/monitor/probe` 取前 1MB、跑 `ffprobe_format`、按 `size` 取 10/30/50/70/90% 五帧（`docs/design/specs/feature-tg-precheck.md:32-44`）。全文没有 photo/text 受体语义，也没有「不可预检」这一结果。
- 当前主入口 `probeTargetOf` 先找 video，再找非 photo，最后取第一个成员（`tauri-shell/src/components/TgFilterPanel.tsx:666-672`）；批量入口 `probeTargetsOf` 只收 video，没有 video 时仍兜底探第一个成员（`TgFilterPanel.tsx:674-690`）。纯图片与纯文本因此必然进入 probe 链，并落成 `unknown`。
- 筛选 SQL 只按 `caption LIKE` 命中：`download-engine/crates/orig-media/src/store.rs:2892`、`:2910`，注释也明确「匹配条件只有 caption」（`store.rs:2801-2815` 附近）。截图中的「更新日历」正文含标题与集号，所以命中不是 SQL 错，而是命中单元缺少「可入库媒体」边界。
- 自动编号当前不是「追加第一顺位」：`resolveAutoRule()` 先判 `rangeOk` 与空季连续 → `byTitle`，然后才判撞号 → `append`（`tauri-shell/src/domains/tg/ingestLanding.ts:226-251`）。全无标题号且有已选剧 / 非空季才回退 `append`，全新建空季才 `fromStart`。

### 2.2 V2 规则 / 契约视角（契约没写，门禁就守不住）

- `feature-tg-precheck.md:36` 的 `status` 只有 `ok|unknown`，没有「非视频不适用」；`:57` 明确禁止底栏放预检入口。用户问的是「底栏是否需要考虑状态」，这与入口不同，但不能借状态名义在底栏放入口。
- `docs/standards/feature-contract/examples/tg-filter.contract.json` 的 D3/S4 已有 probe 结果与 provides 契约，但没有 `mediaKind` / `not_applicable`，批量探测的 precondition 也没有「同 key 在途单飞」。
- 任务栏刚完成固定槽位：`docs/design/specs/taskbar.md:81-93` 与 `docs/standards/taskbar-slots.json` 钉死全局底栏 7 槽、播放栏 3 槽；`docs/standards/feature-contract/examples/taskbar.contract.json` 的 `display.layout.meta_order` 固定了顺序。新增探测态槽会改固定序，属于契约变更，不是 UI 小改。
- 筛选的既有裁定是 caption-only 与前端有界本地过滤：`docs/design/decisions/tg-filter-precise-filter-evaluation-2026-11-26.md:55`、`:79-83`。最小修复必须在 `visibleUnits` 层做本地可见性过滤，不能改 SQL 匹配列，也不能从 `fileName` 扩匹配（那会撞 `BUG-1309` 已裁定的 caption-only 口径）。
- 编号已有 decided 裁定：`docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md:80-88` 的 1/2 顺位是 `byTitle`，3 才是撞号 `append`。用户第 4 点是求证，不是新拍板；如果要把 `append` 变第一顺位，属于推翻既有 decided，必须另开裁定，不得借本轮悄悄回退。

### 2.3 V3 验收判据视角（现有判据测不到四点）

- `tauri-shell/verify/verify_bug1310_pre_download_precheck.cjs` 与 `verify_bug1341_precheck_frames_viewable.cjs` 只核入口、testId、五帧与同源，不构造 photo-only / 纯文本 fixture，也不核「不调用 probe」。把 `probeTargetsOf` 的兜底删掉或装回，现有判据都不会红。
- 批量按钮 `tg-filter-probe-all` 当前没有 `disabled` / `aria-busy` / 聚合进度（`TgFilterPanel.tsx:1762-1772`）；`probeVisibleUnits()` 直接 `for (const u of pool) probeOne(u)`（`TgFilterPanel.tsx:828-836`），重复点击会重发请求。现有判据无「两次点击只产生一次真探测」断言。
- `visibleUnits` 只叠 chip、登记态、字节态（`TgFilterPanel.tsx:800-812`），没有媒体类别过滤；`verify_bug1309` 类判据只锁 caption-only，不证明纯文本单元默认不可见。
- `verify_bug1219` / `verify_bug1066` 类编号判据锁的是「唯一生效值」与绝对落位，不锁 `resolveAutoRule()` 分支顺序；把 `if (collision) return 'append'` 提到 `rangeOk` 之前，现有判据仍可能绿。
- 判据必须分五层：L1 纯函数、L2 静态契约、L3 改坏必 FAIL、L4 真 daemon、L5 真 DOM。禁止自证 mock，禁止只匹配新代码字符串。

---

## 3. 根因归一

三视角共识的唯一根因：**「筛选命中单元」缺少一个领域谓词 `hasIngestableMedia(unit)`，导致规则层按 caption 文本驱动、执行层按 video 媒体驱动，而预检、批量态、筛选可见性和自动编号都各自假定对方已经给出答案。**

具体表现：photo/text 被兜底送进 video 探测链而得到无解释的 `unknown`；批量探测是操作级动作却把状态只挂在单元级；纯文本列表因 caption 命中进入工作台却没有入库出口；自动编号虽有明确的第一顺位，却没有判据锁住分支顺序，因而每次需求变化都可能被误改成 `append` 优先。

根治不是分别给四个按钮打补丁，而是先定义单元边界，再补契约与判据，最后才动代码。

---

## 4. 整体方案

| 层 | 处置 | 代码 / 文档落点 | 不做什么 |
|---|---|---|---|
| 领域 | 新增唯一谓词 `hasIngestableMedia(unit)`：单元内至少一条 video 才参与预检与默认入库；photo 只作挂图，不建集 | `TgFilterPanel.tsx` 的 `probeTargetsOf` / `visibleUnits`；`docs/design/specs/feature-ingest.md` 补单元边界 | 不为 photo/text 伪造帧、不写 watermark verdict |
| 契约 | `tg-filter.contract.json` 增 `mediaKind`、`not_applicable`、批量 precondition；`tg-ingest.contract.json` 锁 `resolveAutoRule` 顺序 | `docs/standards/feature-contract/examples/tg-filter.contract.json`、同目录 `tg-ingest.contract.json` | 不新增底栏槽、不改 `taskbar.contract.json` 固定序 |
| 状态 | 批量探测新增操作级在途计数与完成计数；`probes[k].pending` 继续只做单元展示态，不进提交集 | `TgFilterPanel.tsx::probeVisibleUnits`、`probeOne`；`docs/rules/interaction-change-gate.md §2 闸 4` | 不复活「跳过入库」第三态，不改 `selected` 唯一决策出口 |
| 筛选 | 在 `visibleUnits` 本地叠加「仅含有可入库媒体」开关，默认开；caption-only SQL 不动 | `store.rs::filter_messages_inner` 保持不变；`TgFilterPanel.tsx::visibleUnits` | 不改 SQL 匹配列、不从 `fileName` 扩匹配 |
| 编号 | 明确 `byTitle` 为第一顺位，`append` 是撞号 / 无标题号回退；把这一点写成判据 | `ingestLanding.ts::resolveAutoRule`；`docs/design/decisions/ingest-numbering-auto-evaluation-2026-11-25.md` | 不把「追加第一顺位」当新建议重提 |
| 验证 | L1 纯函数 + L2 静态 + L3 改坏 + L4 真 daemon + L5 真 DOM，逐条反向证伪 | `tauri-shell/verify/` 下新增或扩展判据并注册 `MANIFEST.md` | 不接受自证 mock 或只匹配新代码字符串 |

---

## 5. 待拍板项

### D1. 无视频单元应跳过预检，还是返回可解释的不可用结果？

- **问题**：纯图片 / 纯文本命中单元在预检入口上应显示什么？
- **现状与代价**：当前兜底探测返回无解释 `unknown`，与「探测失败」同值；用户无法区分「没有视频」和「探测坏了」。不定就会继续把纯列表当视频探测，并让判据无法判红。
- **设计锚点**：`docs/design/specs/feature-tg-precheck.md:32-44`、`:57`；`docs/standards/feature-contract/examples/tg-filter.contract.json` D3/S4。
- **请求**：选 A、B 还是 C？推荐 A。
- **裁定**：用户 2026-12-21 20:17「ok」⇒ **A 已确认**。

**A. 本地跳过 + 原因态（推荐，已确认）**
- 涉及: `tauri-shell/src/components/TgFilterPanel.tsx`、同目录 `TgPanel.tsx`、`tg-filter.contract.json`
- 量化: 改 2 个入口 + 1 份契约；`probeTgHit` 调用数从「photo/text 至少 1 次」降为 0
- 回归风险: 低 — 不改后端端点，只把无视频单元从探测链排除
- 后果: 用户看到「无视频不可预检」，不再与失败混淆；可逆（删除本地判定即回退）

**B. 后端返回 `not_applicable`**
- 涉及: `download-engine/crates/orig-daemon/src/routes.rs`、`api/tg.ts`、`tg-filter.contract.json`
- 量化: 新增 1 个结果状态 + 2 个入口分支；后端仍收到无意义请求
- 回归风险: 中 — 扩大 `/api/tg/monitor/probe` 契约，影响所有调用方与缓存键
- 后果: 语义更完整，但为没有视频的内容付一次网络与后端成本；可逆但改动面大

**C. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（既有问题保留）
- 后果: 纯图片 / 纯文本继续 unknown，用户第 1 点不被解决；下次遇到同类截图仍会复报

### D2. 批量预检态放工作台本地，还是扩展到底栏？

- **问题**：探测中 / 完成 / 在途数应在哪里显示？
- **现状与代价**：批量按钮无锁、无聚合态；底栏 7 槽固定，`feature-tg-precheck.md:57` 禁止底栏入口。若把状态塞进底栏，会动摇刚落地的固定序契约。
- **设计锚点**：`docs/design/specs/taskbar.md:81-93`、`docs/standards/taskbar-slots.json`、`docs/standards/feature-contract/examples/taskbar.contract.json`、`docs/design/specs/feature-error-feedback.md`。
- **请求**：选 A、B 还是 C？推荐 A。
- **裁定**：用户 2026-12-21 20:17「ok」⇒ **A 已确认**；底栏不加槽。

**A. 工作台本地操作级锁 + 进度（推荐，已确认）**
- 涉及: `tauri-shell/src/components/TgFilterPanel.tsx`、`tg-filter.contract.json`
- 量化: 1 个按钮 + 1 组计数状态；底栏槽位改 0
- 回归风险: 低 — 状态只读、不进勾选集，不碰 `selected` 唯一决策出口
- 后果: 连点不发重复请求，按钮显示「探测中 N/M」；底栏保持只读任务事实，不接受内容级探测态

**B. 底栏新增只读探测态槽**
- 涉及: `docs/design/specs/taskbar.md`、`docs/standards/taskbar-slots.json`、`taskbar.contract.json`、`tauri-shell/src/shell/MainLayout.tsx`
- 量化: 固定序从 7 槽变 8 槽；静态与真 DOM 判据均需同步重写
- 回归风险: 高 — 刚钉死的固定序与「底栏禁预检入口」会同时被触碰，易被误读为入口回潮
- 后果: 全局可见，但把内容级操作态提升至全局事实层；可逆但代价大

**C. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（既有问题保留）
- 后果: 批量按钮继续可连点、按下无反馈，用户第 2 点不被解决

### D3. 无媒体纯文本命中默认隐藏，还是保留但禁入库？

- **问题**：截图里的「更新日历」这类纯文本列表在工作台默认如何呈现？
- **现状与代价**：caption-only 命中让纯文本进入列表；它们没有视频、没有可入库可能，却占列表、可被勾选。不定就会继续把大量纯文本混入筛选结果。
- **设计锚点**：`docs/design/decisions/tg-filter-precise-filter-evaluation-2026-11-26.md:55`、`:79-83`；`download-engine/crates/orig-media/src/store.rs:2892`、`:2910`。
- **请求**：选 A、B 还是 C？推荐 A。
- **裁定**：用户 2026-12-21 20:17「ok」⇒ **A 已确认**；SQL 匹配列不动。

**A. 本地默认隐藏 + 显式查看（推荐，已确认）**
- 涉及: `tauri-shell/src/components/TgFilterPanel.tsx::visibleUnits`、`tg-filter.contract.json`、`docs/design/specs/feature-ingest.md`
- 量化: 1 个本地过滤谓词 + 1 个开关；SQL 匹配列改 0，端点改 0
- 回归风险: 低 — 不改服务端 `filter.hits` 总数与复合游标，caption-only 规则不动
- 后果: 纯文本默认不进可见列表，用户可显式开启查看但不能勾选入库；可逆

**B. 保留可见但灰显并禁勾选**
- 涉及: `TgFilterPanel.tsx` 行渲染、勾选逻辑、i18n、`tg-filter.contract.json`
- 量化: 增加 1 类不可选单元 + 文案 + 判据；列表仍被纯文本占用
- 回归风险: 中 — 需要区分「可见 / 可选 / 可入库」三套口径，容易再造状态分叉
- 后果: 用户能看到原始命中，但列表噪音仍在；可逆

**C. 后端 SQL 直接过滤**
- 涉及: `download-engine/crates/orig-media/src/store.rs::filter_messages_inner`、`routes.rs`
- 量化: 改 2 条 SQL + 计数逻辑；影响 `filter.hits` 总数与分页游标
- 回归风险: 高 — 直接触碰 caption-only 既有裁定与 `BUG-1309` 口径
- 后果: 列表最干净，但破坏用户明确要求「不破坏既有规则」；不推荐

**D. 不做（维持现状）**
- 涉及: 无
- 量化: 0
- 回归风险: 无新增（既有问题保留）
- 后果: 截图里的纯文本列表继续混入筛选结果，可被误勾选；用户第 3 点不被解决

---

## 6. 四点逐条结论（当前事实）

1. **纯图片 / 无内容**：当前设计确实没考虑。代码把无 video 的单元兜底送进 probe（`TgFilterPanel.tsx:684-688`），规格也没有 `not_applicable`（`feature-tg-precheck.md:36`）。已定 D1-A。
2. **批量探测锁与状态**：当前确实没有全局锁与聚合态（`TgFilterPanel.tsx:1762-1772`、`:828-836`）。底栏**不承载**；状态留在筛选工作台，入口禁令与固定槽位都不动。已定 D2-A。
3. **纯文本列表**：当前 caption-only SQL 会命中纯文本（`store.rs:2892`、`:2910`），最小修复是在 `visibleUnits` 本地过滤，SQL 与 `filter.hits` 不动。已定 D3-A。
4. **自动编号**：当前第一顺位就是**按标题集号**，`append` 只在撞号 / 全无标题号且已有剧或非空季时回退（`ingestLanding.ts:237-247`）。不是「追加第一顺位」；已有 decided 裁定也写在同一口径。本轮不改。

---

## 7. 判据草案（verifier-first，先证红再实现）

| ID | 层 | 断言 | 反向证伪 |
|---|---|---|---|
| P1 | L1 纯函数 | 构造 photo-only 与纯文本单元，探测受体数 = 0，且返回原因态 `no_video` | 把 `probeTargetsOf` 兜底改成取首成员，判据必须 FAIL + exit 1 |
| P2 | L1 纯函数 | 同 key 连续两次 `probeOne` 只产生一次真 `probeTgHit` 调用 | 删除 `probeSeqRef` 比较或去掉操作级锁，判据必须 FAIL |
| P3 | L2 静态 | `visibleUnits` 含 `hasIngestableMedia` 谓词；`store.rs` 的 `filter_messages_inner` 仍只有 `caption LIKE` | 给 SQL 加 `media_type` 条件，或删本地谓词，判据必须 FAIL |
| P4 | L1 纯函数 | `resolveAutoRule`：空季连续 / 单组区间 → `byTitle`；撞号 → `append`；全无号已选剧 → `append` | 把 `collision` 分支提到 `rangeOk` 前，判据必须 FAIL |
| P5 | L3 改坏 | 分别注入 P1/P2/P3/P4 四种旧实现，每个都必须红，不接受只匹配新代码字符串 | 任一变异仍绿即判据无效 |
| P6 | L4 真 daemon | 真 `/api/tg/monitor/probe` 对无 video 请求返回非 5xx 且给出可解释原因，不写 `cache_task` / `media_item` | 后端把 text 当 video 抽帧或写库，判据必须 FAIL |
| P7 | L5 真 DOM | 真筛选工作台：纯文本默认不可见；批量按钮按下后 disabled + 进度文案；底栏不出现探测入口 | 真 DOM 去掉 disabled 或底栏出现预检按钮，判据必须 FAIL |

---

## 8. 查重与缺陷归档

- `BUG-1310`（`a45711e`，open）：预检受体与无视频语义，追加本轮第 1 点取证与 D1 推荐。
- `BUG-1354`（`a25d088`，open）：批量水印探测与聚合态，追加本轮第 2 点取证与 D2 推荐。
- `BUG-1194`（`80dac98`，open）：筛选命中精确定位，追加本轮第 3 点取证与 D3 推荐。
- `BUG-1288`（`13ab9ca`，open）：自动编号第五模式，追加本轮第 4 点「当前 byTitle 第一顺位」的确认结论，不新建重复编号。
- `BUG-1305`（`e8eb72d`，open）：底栏状态与任务控制面，关联 D2 的「不上底栏」结论。
- 不写 `docs/bugs/BUG-*.md`；缺陷唯一事实来源仍是 git-bug。

---

## 9. 红线与不做什么

1. 不为 photo/text 伪造帧、不写 watermark verdict、不输出「无水印」结论。
2. 不复活「跳过入库」第三态；入库决策只由勾选框表达。
3. 不把探测态塞进底栏，不新增任务栏槽，不改固定序。
4. 不改 `caption LIKE` 匹配列，不从 `fileName` 扩匹配，不动服务端 `filter.hits` 分页。
5. 不把 `append` 说成第一顺位；若要推翻既有 decided 编号裁定，必须另开裁定。
6. 不接受只匹配新代码字符串的判据；每个新判据必须有反向证伪变异。

---

## 10. 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `PRE-1` | 无视频单元不进 probe，显示「无视频不可预检」原因态 | 本文 D1-A、判据 P1/P6 | 用户 2026-12-21「无内容，纯图片的无法预检」 |
| `PRE-2` | 批量预检加操作级锁与本地进度，底栏不新增槽 | 本文 D2-A、判据 P2/P7 | 用户 2026-12-21「探测当前筛选没有锁，按下后没有状态」 |
| `PRE-3` | 纯文本命中在 `visibleUnits` 本地默认隐藏，SQL 不动 | 本文 D3-A、判据 P3/P7 | 用户 2026-12-21「大量列表部分被加入筛选…不能复杂化，破坏当前既有规则」 |
| `PRE-4` | 自动编号第一顺位维持 `byTitle`，`append` 是回退 | 本文 §6.4、判据 P4 | 用户 2026-12-21「按标题集号始终是第一顺位，现在是不是？」 |

---

## 11. 落地任务表（已裁定，按判据先行执行）

| 任务 | 前置 | 动作 | 验收 |
|---|---|---|---|
| T01 | D1 拍板 | 改 `probeTargetsOf` / `probeTargetOf`，补 `mediaKind` 与原因态 | P1、P6、P7 绿且反向红 |
| T02 | D2 拍板 | 批量探测操作级锁、计数、按钮态 | P2、P7 绿且反向红 |
| T03 | D3 拍板 | `visibleUnits` 本地过滤与显式查看开关 | P3、P7 绿且 SQL 不变 |
| T04 | PRE-4 已定 | 不改编号代码，仅补 `resolveAutoRule` 顺序判据 | P4、P5 绿且反向红 |
| T05 | T01–T04 | 同步 FCL 契约、`MANIFEST.md`、缺陷评论与交付门禁 | `check-fcs.py`、`check-multi-review.py`、`check-docs.py` 全绿 |
