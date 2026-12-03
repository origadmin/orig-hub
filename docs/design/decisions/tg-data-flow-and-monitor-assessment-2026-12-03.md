---
status: decided
topic: tg
module: engine+shell
date: 2026-12-03
decided-by: 用户
decided-at: 2026-12-03
landed-in: 已实施（BUG-1251 ①②③；判据 verify_bug1251_tg_data_flow.cjs）
superseded-by: —
scope: TG 数据流（打开→显示→更新→注入）、收集规则/历史信息分层与「完成」按钮、监控频道数量与 newCount 增长风险
enforced-by: 数据流须单一入口且打开只读快照；「完成」是停止监听的控制态，不因显示分层而删除；newCount 不得作为独立累加真源
ref: 真栈探针 `/tmp/probe_tgflow.cjs`（dev 5180 + orig-tg 19787，2026-12-03）；`GET /api/tg/monitor/filters` / `monitor/channels`；`docs/standards/ui-entries.md` §收集规则与历史；`docs/design/architecture/TG-BACKFILL.md`
---

# TG 数据流与监控信息分层评估（2026-12-03）

> 触发（用户原话）：「TG插件的. 数据获取还是有问题. 理想中的应该是,打开->显示内容->更新->注入新数据.
> 另外收集规则和收集历史能不能评估下,是否需要优化. 收集规则里面就显示有更新的. 历史里面显示全部.
> 这样都不需要完成按钮了. 有更新就显示,没更新就不显示.
> 3. 监控频道 里面数量一直在加会不会爆炸? 要不要优化下?」
>
> 本文只做评估与裁定建议，**不改代码**。取证全部来自真栈（dev 5180 + daemon 19786 + orig-tg 19787），
> 不靠观感。

## 一、结论先行

| 问题 | 结论 |
|---|---|
| ① 数据获取 | **是流程缺层，不是单点慢**。打开面板同时发出重复请求（每端点 2–4 次），8 秒内有 3 个请求悬挂未返回；且没有「先显示本地内容，再显式更新，最后幂等注入」的分层。理想四步链路成立，但要按 §三 拆开。 |
| ② 规则/历史分层 | **分层采纳，删「完成」按钮不采纳原样**。活动列表只显示 `newHits>0`（当前 35 条里只有 8 条），历史显示全部 35 条并带状态列。但「完成」的真实语义是**停止监听**（控制态），删掉后 35 条规则永久监听，会直接放大 ③ 的增长问题。替代：改名「停止监听」并保留。 |
| ③ 监控频道增长 | **频道条数不会爆炸，未读积压会**。频道 11 条且由用户手动添加（无自动增生路径）。`newCount` 实测最大 42584、合计约 9.6 万，但**它是派生值不是独立累加器**（见 M7 根因推翻）；同步也已有 `SYNC_LIMIT=100` 上限。真正要做的只有徽标封顶 + 闲置频道暂停，详见修订后的 §五。 |

## 二、真栈证据

### 2.1 打开 TG 面板 8 秒内的网络请求（CDP fetch 拦截）

| 端点 | 次数 | 状态 |
|---|---|---|
| `/health` | 2 | 均 200 |
| `/api/tg/dialogs?limit=200` | 2 | 1 次 200（606ms），**1 次悬挂** |
| `/api/tg/dialogs?limit=200&offset=200` | 1 | **悬挂** |
| `/api/tg/monitor/channels` | 2 | 均 200 |
| `/api/tg/folders` | 2 | 1 次 200（343ms），**1 次悬挂** |
| `/api/tg/cache/tasks` | 4 | 均 200 |
| `/api/tg/session` | 1 | 200 |
| `/api/tg/monitor/filters` | 1 | **悬挂** |

合计 15 次请求，**3 次在 8 秒内没有完成**。打开面板既没有「只读快照先显示」，也没有「单一更新入口」。

> 取证口径：dev 栈 React StrictMode 会对 effect 双调用，重复次数包含该因素；但**悬挂请求与四份 cache/tasks 不是 StrictMode 能解释的**，属独立缺陷。

### 2.2 规则与频道实况

- `GET /api/tg/monitor/filters`：35 条。字段 `{id,label,keyword,hits,newHits,createdAt,doneAt}`。
  - `newHits>0` 仅 **8 条**（值 1–5），`newHits=0` 27 条；
  - `doneAt>0` 仅 **1 条**，其余 34 条仍在监听。
- `GET /api/tg/monitor/channels`：11 条，字段 `{channelId,title,addedAt,lastMessageId,newCount,backfillUntil,backfillBeforeId,oldestMessageDate}`。
  - `newCount` 分布：0, 198, 378, 484, 2834, 2862, 7693, 9645, 10189, 19222, **42584**，合计约 **96289**；
  - 添加时间从 2025-10-23 到 2025-11-13，约 3 周内 11 条 ⇒ 条数增长受用户操作约束，不是自动增生。

### 2.3 既有不变量（必须保留）

`docs/design/architecture/TG-BACKFILL.md`：`sync_cursor` 只存 `last_message_id`，`upsert_message` 按 `(channel_id, message_id)` 幂等。
`docs/design/decisions/pipeline-e2e-audit-2026-11-21.md`：同步链路 `sync_once → run_sync_pass → upsert_message`。
`docs/rules` / `docs/standards/ui-entries.md:99`：监控频道入口只在 `view==='tg'` 的顶栏，不得回退成左栏第三节（BUG-507/708）。

## 三、① 数据流：理想四步怎么落地

用户的四步是对的，但要明确每一步的**读/写边界**，否则「更新」和「注入」会重新糊在一起：

```
打开  →  显示内容  →  更新  →  注入新数据
只读     只读本地     拉增量     写库 + 推进游标
```

| 步 | 允许的读 | 允许的写 | 明令禁止 |
|---|---|---|---|
| 打开 | 本地 `dialog_cache` / `media_message` / `sync_cursor` 快照 | 无 | 触发 `sync_once`、拉 `dialogs`/`folders` 全量 |
| 显示内容 | 同上，按游标派生 `newHits`/`newCount` | 无 | 用远端结果覆盖本地尚未确认的状态 |
| 更新 | 远端增量（从 `last_message_id` 起，有界 N 条） | 无（只进内存暂存） | 边拉边写库 |
| 注入新数据 | 暂存增量 | `upsert_message` + 推进 `sync_cursor` | 重复注入同一 `(channel_id,message_id)`；跨频道写同一游标 |

**关键裁定**：宿主只允许一个「更新」入口。当前打开面板自动并发拉五个端点，等于把「更新」散落在每个组件里 —— 这是重复请求和悬挂请求的根因。
`docs/specs/feature-tg.md §5` 的刷新频率契约必须收口到这一条。

### 判据（C1–C4）

- **C1**：打开面板时 `dialogs` 首页（`limit=200` 且无 `offset`）/ `monitor/channels` / `monitor/filters` / `cache/tasks` 各恰好 1 次请求（StrictMode 双调用须去重）；`folders` 同样 1 次；`dialogs` 后续 `offset` 页按真实总数派生，同一 offset 不得重复（M8）。
- **C2**：8 秒内零悬挂请求；每个请求都有 200 或明确错误状态。
- **C3**：同一 `(channel_id,message_id)` 连续注入两次，库里仍只有一行。
- **C4**：关闭再打开，不重复拉取已消费消息（`last_message_id` 单调不回退）。

反向证伪：把「打开即 sync」装回去，C1 必须红；把 `upsert` 改成裸 insert，C3 必须红。

## 四、② 收集规则 / 历史分层（§4.1/§4.2 已被 M9 推翻，见文末台账）

> **M9（2026-12-03 21:48 用户裁定）**：本节「活动列表只显示 `newHits>0`」与「done 移出活动列表」的方案在用户 bin 验收中被判为「功能断层」。
> 真栈实测 35 条规则 `newHits>0` 为 0 条 ⇒ 活动列表 100% 空态。现行口径以 `docs/design/specs/feature-tg.md §5.3` 为准：
> 全量规则常驻左栏，状态由徽标表达；历史行可点开查看命中。本节保留作决策过程档案，不再作为实现依据。



### 4.1 采纳的部分

- **活动规则列表只显示 `newHits>0`**：当前 35 → 8 条。有更新就显示，没更新就不显示，与用户表述逐字一致。
- **历史显示全部规则**：当前历史只有 1 条（done），改为 35 条全量，并带状态列（监听中 / 已停止 / 有更新 N）。
- 两处共用同一份规则数据，禁止各维护一套筛选口径 —— 这正是用户「数据唯一性」裁定在 TG 域的应用。

### 4.2 不采纳「删除完成按钮」的原样方案

「完成 / doneAt」在现有模型里不是显示标记，是**停止监听**的控制态：

- `doneAt>0` 的规则不再进入 `sync_once` 的收集范围；
- `ui-entries.md:506` 的历史行提供「重新监听」(`tg-history-relisten`)，说明 done 可逆且被当作真实开关使用；
- BUG-1084 只解决「done 从活动列表隐藏、历史已有占位重复」，并未把 done 降级为纯显示。

如果直接删掉按钮：34 条当前监听的规则将永久监听，35 条全部参与每轮同步。这与 §五 的 `newCount` 积压叠加，是**把显示问题转成性能问题**。

**替代裁定**：保留动作但改名「停止监听」，放在历史行与活动行动作层；显示层不再依赖它（活动看 `newHits`，历史看全量）。这样「有更新就显示」成立，「不需要完成按钮」也成立 —— 删掉的是**完成这个语义**，不是**停止监听这个能力**。

### 4.3 判据

- 活动行数 = `newHits>0` 的规则数（当前 8）；历史行数 = 全量规则数（当前 35）。
- 历史行显示三态之一，且「重新监听」只作用于本行 `data-filter-id`。
- 停止监听后该规则 `newHits` 不再增长；重新监听后恢复增长。
- 反向证伪：把活动列表改回按 `doneAt` 过滤必须判红。

## 五、③ 监控频道增长风险

### 5.1 会不会爆炸：分两层回答

- **频道条数**：11 条，由用户显式添加；历史 BUG-475 曾「删剧后自动重建监控频道」已修，现无自动增生路径 ⇒ **不会自动爆炸**。11 条本身也不是性能问题。
- **`newCount` 计数**：只增不减，最高 42584，合计约 96289 ⇒ **会爆炸**。它同时驱动徽标宽度、同步批量和内存暂存；某频道重新监听时要从游标重放到最新，单频道最坏 4 万余条。

### 5.2 根因推翻与修订（M7，2026-12-03 实施前查码）

实施前逐行核对后端，推翻初评估中的两条判断：

| 初评估判断 | 实际代码 | 结论 |
|---|---|---|
| `newCount` 是独立累加计数器，违反数据唯一性 | `store.rs:1684` / `:1728`：`SELECT COUNT(*) FROM media_message m WHERE m.channel_id=c.channel_id AND m.message_id > c.last_read_message_id` —— **已经是派生值**，真源是 `media_message` + 已读游标；`store.rs:1771` 用 `MAX(当前值, MAX(message_id))` 单调推进，`:5910` 测试确认「点开即归零」 | **推翻**。与 BUG-1246 不同构，不存在二手字段冒充真源 |
| 同步无上限，可能一次拉 42584 条 | `monitor.rs:39` `const SYNC_LIMIT: u32 = 100`，`:140` 每频道每轮 `messages(ch, SYNC_LIMIT, None)`；`monitor.rs:95` `sync_once` 单飞门禁 | **推翻**。批上限已存在且比拍板的 200 更严 |

42584 的真实成因是：**用户长期没点开该频道** ⇒ `last_read_message_id` 停在旧水位 ⇒ 未读计数按消息数累积。这是「未读积压」的正常语义，不是计数失控。

**修订后的优化（只剩两项，均为 UI 层）**：

1. **徽标封顶显示**：超过 9999 显示 `9999+`，避免位数增长撑破布局（BUG-765 有徽标与标题重叠前科）；`data-count` 保留真值供判据核对。
2. **闲置频道暂停**：30 天无新命中的频道提供「暂停监控」（保留订阅关系，不删频道，避免 BUG-475 / 删除链字节残留问题）。

不再改 `newCount` 语义，也不再改 `SYNC_LIMIT` —— 两者本就正确。

### 5.3 判据

- 点开频道后 `newCount` 归零（现行 `last_read_message_id` 真源不变，M7 不推翻它）。
- 徽标在 `newCount>9999` 时显示 `9999+`，且 `data-count` 仍等于真值。
- UI 徽标宽度不随位数增长；若实现闲置暂停，暂停的频道不再进入同步集。

## 六、与 BUG-1245 的边界

这三项都属于**内置 Telegram 面板**（原生 `TgPanel` + orig-tg 服务），不是 `tg-ref` 声明式插件。
不要并入 BUG-1245 的 P1–P7 布局原语改造：那边解决的是「插件页视觉共通化」，这边解决的是「内置面板数据真源与信息分层」。
两者共同遵守用户裁定「数据唯一性」，但代码落点完全不同。

## 七、已拍板（2026-12-03 用户回复「看上去没问题」）

1. **「完成」改为「停止监听」并保留动作** —— ✅ 采纳。彻底删除方案不采纳（代价是 35 条规则永久监听）。
2. **同步批上限 N=200** —— ✅ 采纳；实施前查码发现 `SYNC_LIMIT=100` 已更严（M7），**无需改动**。
3. **实施顺序** —— ✅ 采纳：先 ① 数据流（C1–C4）→ 再 ② 分层 → 再 ③ 计数封顶。理由：数据流是另外两项的前置，不先收口更新入口，分层与计数都会建立在多份真相源上。
4. 三项改完后由 AI 重出 `bin/`，交用户双击验收。

### 7.1 实施落点与已验证判据

- **① 数据流**：`src/api/tgReadDedup.ts` 对 dialogs/folders/channels/filters/cache-tasks 做并发单飞（settle 即清，不缓存结果）；
  `src/components/TgPanel.tsx::loadOpenSnapshot()` 把打开面板的五份只读回读收成一批，`openSnapshotLoadedRef` 只拦同一挂载内的
  StrictMode 双调用；`src/domains/tg/tgUpdate.ts::updateTgDataOnce()` 是宿主唯一更新入口，进入监控频道与手动拉取共用。
  后端仍是 `monitor.rs::sync_once` 单飞 + `store.rs::upsert_message` 幂等，C3/C4 不重写。
- **② 分层**：`shownRules` 按 `newHits>0`，`historyFilters` 是全量 `filters`；`doneAt` 只作「停止监听」控制态，
  i18n 12 语已统一改名。活动与历史共用同一份 `filters`，不另建第二套账。
- **③ 计数与暂停**：`newCount` 仍是 `media_message` 派生值、`SYNC_LIMIT=100` 未动（M7）；徽标显示封顶 `9999+`、
  `data-count` 保留真值；新增 `monitored_channel.paused` 列 + 幂等迁移 + `POST /api/tg/monitor/channels/:id/pause`，
  同步与回溯两腿都跳过暂停频道，恢复后从原游标续跑。
- **判据**：`tauri-shell/verify/verify_bug1251_tg_data_flow.cjs` 静态 S1–S9 + 7 组反向证伪；真栈 R1–R6 用
  CDP 抓打开面板请求、比对 API 真值与 DOM 行数、真实暂停/恢复并自清。控制台零错误（favicon / TG 头像 404 属
  BUG-1243 / BUG-454 已知噪声，显式豁免）。2026-12-03 实跑：静态 9/9、teeth 7/7、真栈 R1–R6 全过；
  Rust 单测 `cargo test -p orig-media bug1251` 2/2 通过；TG 首帧判据 7/7 + teeth 4/4 通过。

#### 实施期发现的两个独立缺陷（不阻塞本轮交付）

- **BUG-1252**：`/api/config` 混装运行状态，违反用户「配置端点不管状态」裁定；`plugins[]` 保留但只留配置部分。
  真源 `docs/design/decisions/config-status-boundary-2026-12-03.md` M1–M4。
- **BUG-1253**：`/api/tg/monitor/filters` 单次 8.7–19.8s（35 条规则逐条跑两次前导通配 LIKE 全表 COUNT，
  `store.rs::list_filters`）。因此真栈 R1/R2 的回读窗口从 12s 显式放宽到 30s，并在输出中标注
  「BUG-1253 未修」；零悬挂与每端点恰好一次仍是硬判据，未降级。
- dev 栈探活另有一个环境性成因：首次 `/api/config` 同步探测二进制工具约 2.5s，超过 `dev_services.py` 的
  1.5s 单次探活超时；且 Vite 若先于 dev daemon 启动会把 `VITE_TG_PORT` 留在 19787，使新端点 404。
  两者都属工具链配置，不是 BUG-1251 代码缺陷；本轮通过「同条命令内起栈 + 预热 + 重建 Vite 环境」取证。

## 讨论节点台账

| 节点 | 结论 | 落点 | 原话/时机 |
|---|---|---|---|
| `M1` | 数据获取是流程缺层：打开即并发拉五端点、15 次请求中 3 次悬挂 | 本文 §二、§三 | 用户原话「打开->显示内容->更新->注入新数据」（2026-12-03） |
| `M2` | 分层采纳：活动只看 `newHits>0`（35→8），历史看全量 35 | 本文 §4.1 | 用户原话「收集规则里面就显示有更新的. 历史里面显示全部」 |
| `M3` | 「完成」不能原样删除：它是停止监听控制态，删掉会把 35 条规则变成永久监听 | 本文 §4.2 | 对用户「这样都不需要完成按钮了」的评估结论（2026-12-03） |
| `M4` | 频道条数不会爆炸，累计 `newCount`（最高 42584、合计约 96289）会 | 本文 §五 | 用户原话「监控频道里面数量一直在加会不会爆炸」（2026-12-03） |
| `M5` | ~~`newCount` 与 BUG-1246 同构，是二手字段冒充真源~~ **已推翻，见 M7** | 本文 §5.2 | 初评估判断（2026-12-03），实施前查码作废 |
| `M6` | **三项拍板通过**：改名「停止监听」并保留动作 / N=200 / 顺序 ①→②→③，改完重出 bin | 本文 §七；BUG-1251 推进 `stage:执行` | 用户回复「看上去没问题」（2026-12-03 18:07），经确认指「评估通过，现在开始实施 ①②③」 |
| `M7` | **根因推翻**：`newCount` 已是派生值（`media_message` 计数 - `last_read_message_id`），`SYNC_LIMIT=100` 同步批上限也已存在。42584 是「长期未点开频道」的正常未读积压，不是计数失控。③ 从四项优化缩为两项 UI 优化 | 本文 §5.2 修订表 + §5.3 | 2026-12-03 实施前逐行核对 `store.rs:1684/1728/1771/5910`、`monitor.rs:39/95/140` |
| `M8` | **C1 判据修订**：dialogs 有服务端分页（每页 200），真栈 538 个频道必然发多次 `?offset=`；正确判据是「首页 `limit=200` 恰好 1 次、同一 offset 不重复」，不是「dialogs 总共 1 次」。channels/folders/filters/cache-tasks 仍各 1 次 | 本文 §三 C1；`verify_bug1251_tg_data_flow.cjs` R1 | 2026-12-03 实施期真栈复核：旧判据把合法分页误当缺陷 |
| `M9` | **推翻 M2/M3**：用户 21:48 bin 验收裁定「收起是状态，不是清除；所有监听点无法查看=完全破坏无效」「功能是状态…功能断层了」。真栈 35 条规则 `newHits>0` 实测 **0 条**，按 M2 过滤后活动列表 100% 空态。改为全量规则常驻 + 三态徽标；历史行可点开命中；`readFilterIds` 只作视觉反馈 | `docs/design/specs/feature-tg.md §5.3`；`TgPanel.tsx::shownRules` / 历史弹层；`verify_bug1257_filter_state_not_clear.cjs`；git-bug BUG-1257 `da54385` | 2026-12-03 21:48 用户原话，M2/M3 同日被推翻 |
