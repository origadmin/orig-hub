---
status: blocked
date: 2026-11-25
topic: download
decided-by: 暂停实施
landed-in: 本档（实现设计草案，含 14 项阻断，不可直接转代码）
blocked-by: BUG-1186 / 1681e91
---

> **状态（2026-11-26 用户裁定 C）：暂停实现，本档仅作输入。**
> 反向验证发现 6 项 P0 + 8 项 P1/P2 阻断：插件侧源码不在本仓（第 78-84 行为空想）、回调语义被删（第 108-109 行）、状态词表自相矛盾（第 46 vs 59 行）、新建第三套行组件违反 BUG-1185（第 92 行）、`TaskView` 30+ 字段只映射 10 个、多插件按 `kind` 聚合撞车。
> 逐条证据、接手步骤与解除暂停判据见 **BUG-1186 / `1681e91`**。接手人须先逐条消项再动产品代码；本档任何函数落点不得在未消项前执行。
---

# 下载统一面 · 实现设计（代码符号级）

## 0. 决定性判断：不做「注册 + 回调」，复用现有 poll 聚合

代码事实推翻了上一版评估的默认路径：

1. **同步通道已经存在**。`state.rs:915-956 activity_watch()` 每 2s `collect(All)` → `diff_snapshot` → `st.events.send`；`routes.rs:1204-1236 events()` 推 SSE `activity` 差分。全前端（`useStore.ts:640-697`）已统一消费这一条。再加「回调」= 第二套同步通道，正是要消灭的「同功能两套」。
2. **拉插件任务和拉 TG 任务完全同构**。`activity.rs:723-751 fetch_cache_views()` 就是 HTTP GET 对侧端点 `127.0.0.1:{tg_port}/api/tg/cache/tasks/all`。插件任务经现成的 `routes.rs:3386-3495 any_plugin_data` 代理 GET `<plugin>/tasks` 即可，映射逻辑照抄 `cache_view()`（`activity.rs:774-836`）。
3. **消费入口现成且已验证**。`plugins.rs:349-382 capabilities("tasks")` 读 `<root>/<id>/capabilities/tasks.json`；同款 `capabilities("resolver")` 已在 `routes.rs:746/1758` 消费。全仓唯一没做的就是把 `"tasks"` 接进 `collect()`。

**结论**：不建注册表、不建回调端点。改为——daemon 按**插件注册表遍历**所有 `provides=["tasks"]` 的启用插件，主动拉其 `tasksPath`，映射成 `TaskView`。

**这比「注册制」更强**：注册制仍依赖每个插件记得注册（会漏）；遍历制由 daemon 按注册表保证，插件只要声明 `provides` 就自动纳入——这才是「绝对全部」的正确实现。

## 1. 数据结构变更（Rust，精确 diff）

文件 `download-engine/crates/orig-daemon/src/activity.rs`

```rust
// L138-143
pub enum TaskKind { Download, Cache, Plugin }        // +Plugin

// L169-174
pub enum ControlSide { Daemon, Tg, Plugin }           // +Plugin

// L178-182
pub struct ControlRef {
    pub side: ControlSide,
    pub native_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,                    // + 仅 side==Plugin 时有值
}

// L321-324
pub struct SourceCounts { download: usize, cache: usize, plugin: usize }  // +plugin

// L900-905 is_in_transit
TaskKind::Plugin => matches!(status, "running" | "queued" | "pending"),
```

`TaskView`（L186-298）字段全部复用，不新增。插件映射约定：

| TaskView 字段 | 来源（`IngestTaskRow` = `{id,status,progress,note}`） |
|---|---|
| `id` | `format!("plugin:{}:{}", plugin_id, row.id)` |
| `kind` | `Plugin` |
| `name` | `row.note` 非空取 note，否则 `format!("{}:{}", kind, refId)` |
| `unit` | `Items`（插件任务是集/项口径，不是字节；诚实缺省） |
| `total` / `done` | `100` / `row.progress`（progress 本身是百分比） |
| `progress` | `row.progress` |
| `status` | `row.status`（running/done/error） |
| `actions` | S1 为空数组（在线流无 cancel/retry，禁止假按钮）；S2 按 tasks.json `verbs` 给 |
| `control` | `{side: Plugin, native_id: row.id, plugin_id: Some(plugin_id)}` |
| `item_bytes` / `speed` / `eta` | `None`（该侧无此读数，不造假） |

## 2. 函数与文件落点（逐项可执行）

### daemon 侧

| 落点 | 改动 |
|---|---|
| `activity.rs:349-382 capabilities()` | 不改（现成）。新增 `tasks_path_from(cap.data) -> String`，默认 `/tasks`，缺失字段回落。 |
| `activity.rs` 新增 `proxy_plugin_get(st, plugin_id, path)` | 抽出 `routes.rs:3395-3434` 的 base_url 校验+HTTP 转发为内部函数，供代理 handler 与 activity 共用。**禁止写第二套 HTTP 转发**。 |
| `activity.rs` 新增 `fetch_plugin_views(st)` | 遍历 `reg.capabilities("tasks")` → `proxy_plugin_get` → `plugin_view` 映射；单个插件失败返回 `SourceHealth{available:false,error}`，不整包失败。 |
| `activity.rs:438-466 collect()` | 在 `downloads`/`cache` 之后插入 `plugins = fetch_plugin_views(st).await`；`merge` 接收第三路；`sources` 追加 plugin health。 |
| `activity.rs:584-646 merge()` | `tasks.extend(plugins)`；`counts.plugin` 累加。 |
| `routes.rs:3386-3495 any_plugin_data()` | 把内部 GET 转发替换为 `proxy_plugin_get` 调用（消除重复）。 |
| `routes.rs:1080-1094 do_action()`（S2） | 加 `if let Some(rest)=id.strip_prefix("plugin:")` → 拆 `plugin_id/native` → `plugin_control()` 经 `proxy_plugin_post` 转发。 |

### 插件侧（兄弟项目 `orig-hub-stream-ingest`）

| 落点 | 改动 |
|---|---|
| `capabilities/tasks.json` | 由 notes-only 补 `{"tasksPath":"/tasks","verbs":[]}`；S2 补 `verbs:["cancel","retry"]` 且 `provides` 加 `"control"`。 |
| `lib/ingest.js:237-247` | tasks Map 持久化：启动加载 `<root>/stream-ingest/tasks.json`，终态写回。 |
| `server.js:319-322`（S2） | 补 `POST /tasks/:id/cancel`、`POST /tasks/:id/retry`。 |

### 前端

| 落点 | 改动 |
|---|---|
| `api/daemon.ts:1213 ActivityKind` | 加 `'plugin'`；`1217-1220 ActivityControl.side` 加 `'plugin'`；`ActivityControl` 加 `pluginId?`。 |
| `store/useStore.ts:640-697` | delta.rows 已按 id upsert，无需按 kind 分支；仅 L690 downloads 投影保持只认 `download`（不变）。 |
| `domains/download/DownloadPanel.tsx:94-96` | `DLRow` 加 `{kind:'plugin'}` 分支；新组件 `PluginTaskRow` 渲染 name/status/progress/note，复用 `Badge`。 |
| `domains/download/useIngestGroups.ts:216-222` | **不动**——`kind==='cache'` 是 TG 专用投影（含 chat/messageId 语义），插件任务不塞进去。 |
| `components/TgPanel.tsx:1346-1360, 1266-1298`（S2） | 删 HTTP 拉取分支，进度只读 `activityRows` 中对应 cache 行；渲染 testid 不变。 |
| `shell/TemplateRenderer.tsx:719-750`（S2） | 弹窗轮询改定位为「详情视图」，后台任务由全局面承载。 |
| `shell/MainLayout.tsx:481` | 侧栏计数纳入 plugin running（经 `dlBuckets`/`pluginStatus.ts:61-66`）。 |

## 3. 分阶段实施 + 每阶段反向可证伪验收

| 阶段 | 交付 | 验收判据（必须能反向判红） |
|---|---|---|
| S1 绝对全部 | 数据结构 + `fetch_plugin_views` + 前端 plugin 行 | `GET /api/downloads?scope=all` 出现 `plugin:stream-ingest:*` 行；装卸插件后自动增减。**反向**：停用插件 → 行消失；删 `provides:["tasks"]` → 行消失。 |
| S2 单一进度源 | 砍 TG 面板自算 + 插件 verbs | TgPanel 与 DownloadPanel 进度同源。**反向**：注入两条不同进度 → 只显示 activityRows 那条；插件不声明 verb → 无按钮。 |
| S3 可靠性 | 插件任务持久化 | 杀插件进程重启 → 任务恢复、daemon 重新 collect 到。**反向**：清空 tasks.json → 任务不恢复。 |

## 4. 明确不做（防止扩散）

- 不建 `POST /api/downloads/register`：daemon 主动遍历，无需插件登记。
- 不建 `POST /api/downloads/:id/progress`：2s poll + SSE 差分已满足同步需求，避免第二套通道。
- 不把插件任务塞进 `useIngestGroups` 的 cache 投影：那是 TG 专用语义（chat/messageId/prefer），污染会造出假字段。
- 不把三种字节获取引擎合并：跨进程、参数零重合，统合执行层在架构上不成立。

## 5. 风险与处置

| 风险 | 处置 |
|---|---|
| 每 2s 多一次插件 HTTP 调用 | 复用 `activity_watch` 单节拍，无新增定时器；插件不可达时 short-circuit 并记 SourceHealth。 |
| `capabilities("tasks")` 读不到 tasksPath | 回落 `/tasks`；同时在 `SourceHealth.error` 显式报出，不静默成空列表（BUG-176 教训）。 |
| 插件 id/native 含 `:` 破坏 `plugin:id:native` 编码 | manifest id 已在 `plugins.rs:352` 限安全字符；native id 用 `split_once(':')` 只拆第一段。 |
| 假能力按钮 | S1 `actions=[]`；S2 按钮由 tasks.json `verbs` 驱动，daemon 侧 `actions_for(Plugin,status)` 只给 verbs 交集。 |
