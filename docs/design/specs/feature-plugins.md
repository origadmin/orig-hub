---
status: draft
topic: governance
module: engine+shell
date: 2026-11-23
decided-by: 部分已裁定（见 §0 依据）；本文收口 + 待拍板项在 §9
decided-at: —
landed-in: 无（本次只出设计，不改产品代码）
superseded-by: —
scope: 共通插件模块——把「插件」从一组特化页面/字段收口为 抽象→接口→实现→注册 四层通用契约；任何来源类插件零 hub 改动即可接入
enforced-by: 待本文拍板后由 conformance 套件 + 静态门禁落地
ref: decisions/module-restructure-2026-10-13/08-plugin-architecture.md；decisions/cdn-accel-plugin-2026-11-14.md §5；decisions/tg-plugin-reference-migration-plan-2026-11-19.md §3；decisions/plugin-system-roadmap-2026-10-29.md；standards/interfaces.md §1.6/§1.7
---

# 共通插件模块规格（抽象 / 接口 / 实现 / 注册）

## 0. 为什么有本文（起因与依据）

用户 2026-11-23 裁定：

> 插件是外挂的。如何做成共通、抽象、接口、实现、注册，整个逻辑需要设计共通插件模块，而不是 TG 插件版专用。

这是否定上一轮 `workbench` 方案（在宿主 `TemplateRenderer` 里 `<TgPanel/>` 寄生内置工作台）之后的**建设性要求**：不是把 TG 特殊化，而是把插件系统本身做成通用模块。

> **分工（2026-11-26）**：本文是插件共通模块的规格与反推基线；开发现状、四类状态与 R0–R4 排期在 [`decisions/plugin-development-status-roadmap-2026-11-26.md`](../decisions/plugin-development-status-roadmap-2026-11-26.md) 维护；第三方插件作者的 `how` 入口是 `docs/PLUGIN_DEV_GUIDE.md`。本文 §11.3 关于 `capabilities()`「不存在」的结论已过期（现见 `plugins.rs:349`），以状态档 §3.2 为准。

**这不是新方针，是补落地。** 项目早已裁定过同样的方向，只是没实现：

| 已裁定真源 | 内容 | 落地状态 |
|---|---|---|
| `08-plugin-architecture.md` §1/§5/§7 | 进程隔离、版本化契约、`capabilities` 枚举、标准槽位、标准媒体描述符、插件零 JS | 部分（清单/注册表/代理有，能力级消费无） |
| `cdn-accel-plugin-2026-11-14.md` §5 | 通用能力/Hook 模型：`PluginRegistry::capabilities(cap)`、按 `provides` 通用拾取、"同类插件零 hub 改动" | **T02 未落地**（档 §6.5 自述：有声明没消费） |
| `plugin-page-template-and-transcode-redesign-2026-11-08.md` §3 | `PageTemplate` 页面壳 + `TemplateRenderer` 声明式布局 | 已落地（5 布局 / 16 组件白名单 / 路径白名单） |
| `tg-plugin-reference-migration-plan-2026-11-19.md` §3 G1–G10 | TG 工作台能力→宿主标准能力的缺口台账 | 未落地 |
| `INDEX.md:62` | `specs/feature-plugins.md` ❌ 待补 | **本文补上** |

**一句话结论**：宿主的"注册/页面壳/代理"三层已有，缺的是中间两层——**能力抽象**（把"频道树/消息流/筛选/入库"表达为与业务无关的标准能力）和**通用消费层**（宿主按 `provides` 拾取插件贡献，不为某插件写分支）。补上这两层，TG 只是第一个消费者。

## 1. 术语与四层分工

用户问的四个词对应四个明确层次，缺一不可：

| 层 | 回答的问题 | 载体 | 现状 |
|---|---|---|---|
| **抽象** | 插件能贡献什么"能力种类" | `capabilities` 枚举 + 每类的标准数据结构 | 半有（枚举在 08 档，代码只有 `provides` 字符串） |
| **接口** | 宿主与插件之间怎么说话 | manifest 字段 + `capabilities/<cap>.json` schema + `/plugin/v1/*` + `/api/plugin/:id/*` | 半有（页面/代理有，能力接口无） |
| **实现** | 宿主拿能力怎么渲染/消费 | 标准槽位组件（PageTemplate + Source 面板家族） | 半有（页面壳有，Source 家族无） |
| **注册** | 插件怎么被发现/启用/失效 | `plugins.toml` 注册表 + install/enable/restart 端点 + `PluginRegistry::capabilities()` | 前三有，**capabilities() 无** |

**关键纪律**：四层全部**能力无关（capability-agnostic）**。宿主代码里不允许出现 `pluginId === 'tg-ref'` 或 `if (plugin === 'stream-ingest')` 这类分支；只允许 `cap == 'source.tree'` 这类**能力名**分支。判断标准：新增一个"频道类来源插件"，hub 的 `.rs`/`.tsx` 改动必须为 0（只加插件包）。

## 2. 抽象层：能力目录（capability catalog）

### 2.1 能力 = 一个名字 + 一份标准数据形状 + 一组标准槽位

能力不是自由描述，是**宿主认识的有限枚举**（08 档 §3）：

| 能力名 | 标准数据形状 | 标准槽位（宿主渲染位） | 首个消费者 |
|---|---|---|---|
| `source.tree` | `{ nodes: [{id,title,badge,parent,children?}] }` | 次栏·来源树 | TG 频道组 |
| `source.items` | `{ items: [标准媒体项], next_cursor }` | 详情栏·媒体流 | TG 相册组 / 在线流剧集 |
| `source.search` | 同上（带 `scope`） | 标题栏·全局搜索结果分区 | TG 全局搜索 |
| `source.monitor` | `{ channels: [{id,title,unread,active}] }` | 标题栏·监控动作 + 监控面板 | TG 监控频道 |
| `filter` | `{ filters: [{id,label,keywords}] }` | 次栏·筛选节 | TG 收集规则 |
| `batch.ingest` | 选择集 → 入库请求 | 列表/网格的 selection 绑定 | TG/在线流批量入库 |
| `cache.tasks` | 标准 CacheTask（done/total/priority/status） | 底栏·入库流水线 + 缓存 dialog | 所有采集插件 |
| `account.flow` | 账号对象 + 流程状态机 | 设置·账号分区标准组件 | TG phone-code |
| `config.schema` | JSON Schema + 宿主渲染注解 | 设置·插件卡自动表单 | 所有插件 |
| `preview.ticket` | `{url, expires_at}` | 唯一播放器 `<video src>` | 未归仓字节预览 |

> 这些就是 G1–G10 的"能力化"表达。TG 工作台 = 上述能力的一个**组合实例**，不是它自己的一套 UI。

### 2.2 标准媒体项描述符（抽象的核心数据契约）

08 档 §6 已定义，本文收录为唯一真源：

```json
{
  "source_ref": "<插件内唯一>",
  "kind": "video|photo|audio|doc|archive|other",
  "title": "首行标题（插件侧切好）",
  "caption": "正文",
  "size": 482133912,
  "duration_ms": 3612000,
  "thumbnail_ref": "<换 ticket 用，不是直链>",
  "group": { "id": "77", "count": 10 },
  "created_at": 1728700000000,
  "actions": ["preview", "enqueue", "enqueue_group"],
  "ingest_state": "none|queued|cached|in_library",
  "library_item_id": null
}
```

**要点**：插件返回数据，不返回渲染指令；动作是**枚举**（不是插件自定义字符串）；缩略图走宿主 ticket（前端不拼插件地址）。

## 3. 接口层：manifest + 能力数据 + 两套 HTTP 面

### 3.1 插件侧声明（`plugin.toml` + `capabilities/<cap>.json`）

沿用现有 `PluginManifest`（`plugins.rs:40`），扩展 `provides` 从 `{tasks,health,control,resolver}` 纳入 §2.1 的能力名；**不新增第二份清单**（08 档 §3、cdn 档 §6.3 都禁止双真源）。

```
<plugin>/
  plugin.toml                       # id/label/version/kind/provides/ui/service
  capabilities/
    source.tree.json                # 该插件贡献的频道树数据（层 1：声明式）
    source.items.json               # 媒体项（或由 service 动态提供）
    filter.json                     # 筛选词
    resolver.json                   # CDN 实例已有
  ui/
    <page>.json                     # 声明式页面（layout + panels + actions）
    config.json                     # 配置表单
  README.md
```

- 能力数据文件按**能力名**索引（`capabilities/<cap>.json`），宿主拼路径，不认识插件名（cdn 档 §5.1）。
- 插件数据里**不放 `from`**，来源标记由宿主填 `'plugin'`，防伪造（cdn 档 §5.1）。
- `version` 字段缺省 1，未知版本**优雅忽略**（向后兼容，08 档 §3）。

### 3.2 两套 HTTP 面（已裁定，08 档 §5）

| 方向 | 面 | 作用 |
|---|---|---|
| 宿主 → 插件 | `/plugin/v1/health|register|sources/tree|sources/items|sources/search|monitor/*|cache/*|preview/*|config` | 标准能力数据（层 2 动态 service） |
| 插件 → 宿主 | `/host/v1/ingest|cache/report|logs|notify|paths` | 唯一入库通道 + 归集；插件拿不到 library.db |

- 控制面（小报文）经 daemon 代理 `/api/plugin/:id/*`；字节面（未归仓预览）走短时 ticket 直连，不经过宿主代理（07 性能红线）。
- 分页统一 cursor+limit；时间 Unix ms；错误体 `{error:{code,message_key,retryable}}`（08 档 §5.1）。

## 4. 实现层：宿主标准组件 + 通用消费层

### 4.1 页面壳（已有）

`PageTemplate` + `TemplateRenderer`（5 布局 / 16 组件白名单 / 路径白名单）+ 动态导航 `plugin:<id>`——已落地，复用，不改。

### 4.2 Source 面板家族（待建，G1–G4）

把 `TgPanel` 里的**渲染逻辑**下沉为宿主标准组件，插件只做数据映射：

| 标准组件 | 消费能力 | 取代 TgPanel 的哪段 |
|---|---|---|
| `SourceTreePanel` | `source.tree` | 次栏·频道组 |
| `SourceItemGrid`（基于 `SourceItemCard`） | `source.items` | 详情栏·相册网格 |
| `SourceFilterPanel` | `filter` | 次栏·收集规则 |
| `SourceMonitorMenu` | `source.monitor` | 标题栏·监控按钮 |
| `BatchIngestBar` | `batch.ingest` | 批量入库 |

**这些组件槽位由布局声明驱动**（如新布局 `tree-stream` 的 `panels[]`），不是被某个插件 import。

### 4.3 通用消费层（待建，cdn 档 §5.2 T02 的核心）

```
PluginRegistry::capabilities(cap: &str) -> Vec<CapabilityContribution>
```
- 遍历 `provides.contains(cap)` 且 `enabled` 的插件；
- 读 `<plugin_dir>/capabilities/<cap>.json`，按 schema 校验；
- 返回带 `plugin_id` 命名空间的贡献集合；
- 注册表变更（装/卸/启停）→ 缓存失效，无重启；
- 插件未提供该能力 → 返回空，形状不变。

宿主子系统（resolver / 来源面板 / 搜索聚合 / 缓存态）统一调这个入口，**没有第二套按插件名的分支**。

## 5. 注册层：发现 → 安装 → 启用 → 消费 → 失效

沿用现有注册表（唯一真相源 `plugins.toml`，绝不扫盘——`plugins.rs:193`）：

| 阶段 | 现有实现 | 能力层补充 |
|---|---|---|
| 安装 | `POST /api/plugins/install` 校验 sha256 + 解包 + 写注册表 | 安装时校验 `capabilities/*.json` schema，未知能力名忽略并标 compat |
| 启用 | `PUT /api/plugins/:id/enabled` + 进程拉起 | 启用后 `capabilities()` 缓存失效，能力立即进入消费层 |
| 停用/卸载 | 撤进程 + 改注册表 | 能力缓存失效，UI 自动撤槽位 |
| 消费 | 页面按 `plugin:<id>` 渲染声明式模板 | 全局能力（搜索/缓存/监控）按 `provides` 聚合，与页面无关 |
| 失效 | 插件故障/令牌失效 | 标准四态（未启用/未登录/故障/需升级宿主）由能力层统一呈现 |

## 6. "功能一致"为什么必须走这条路（回答用户第 2 问）

用户问：强绑定的内置 TG 和完全脱离的参考插件，怎么做到"功能一致"？答案是**通过能力组合，不是通过组件复用**：

- 内置 TG 的每一项能力（频道树、消息流、筛选、监控、批量入库、缓存态、账号、配置、预览）都在 §2 能力目录里有对应项；
- 插件按同一能力目录声明自己的数据（`capabilities/*.json` 或 `/plugin/v1/*`），宿主用**同一套标准槽位**渲染；
- 于是内置与插件"功能一致"= 两者都填满同一组能力槽位，而不是 DOM 一模一样；
- 上一轮 `<TgPanel/>` 寄生做到 DOM 一样，跳过了能力抽象，所以脱离性为零——那是假的一致。

**判据**：`conformance` 逐能力断言（G1–G10）；任一能力只在内置存在而插件缺失 → FAIL。

## 7. 反模式（明确禁止）

1. 宿主代码按插件名分支（`pluginId === 'tg-ref'`）：判红。
2. 插件页 import 宿主业务组件（`<TgPanel/>` 类）：判红。
3. 插件自带 JS / 自定义渲染指令 / 自定义动作类型：判红（08 档 §7 禁止清单）。
4. 能力数据里出现 `from` 字段或跨插件裸 id（必须命名空间）：判红。
5. 新插件接入需要改 hub 源码：判红（cdn 档 R5）。
6. 把"能装能开"当成"能力一致"验收（BUG-1132 旧判据）：判红。

## 8. 分阶段实施（沿用已裁定路线，不重排）

| 阶段 | 内容 | 依据 |
|---|---|---|
| P0 | 落地 `PluginRegistry::capabilities(cap)` + resolver 改用它（cdn 档 T02） | cdn §5.2 |
| P1 | 定义 §2 能力 schema（先 `source.tree`/`source.items`/`filter`/`batch.ingest`），建 demo 插件验证 | 08 §6 / migration Phase 1 |
| P2 | 实现 Source 面板家族 + `tree-stream` 声明式布局 | G1–G4 |
| P3 | TG service 暴露标准端点，作为一个普通插件接入；内置特判保留兼容窗口后删除 | migration Phase 2→3 |
| P4 | conformance 扩到 G1–G10，以 TG 报告为第三方基线 | migration §6 |

## 9. 待拍板项（三段式）

- **因果**：四层骨架里"注册/页面壳/代理"已有，"能力抽象/通用消费/Source 面板"三块虽在 08 档与 cdn 档裁定过，但从未落地（档内自述 T02 未做、G1–G10 未做）。用户本轮要求"设计共通模块"即指补齐这三块。若只修 tg-ref 文案或换个布局，下一批来源插件仍要改 hub，问题复发。
- **处置**：按 §8 P0→P4 施工，先做能力消费层（P0，一次性的通用投入），再定义能力 schema（P1），再建标准面板（P2），TG 作为第一个消费者接入（P3）。全程零逐插件分支；本轮只出设计，不改产品代码、不重建 release。
- **请求**：请裁定「**按 P0→P4 分阶段落地共通插件模块**」或「**先只做 P0（通用能力消费层）+ P1（能力 schema），Source 面板与 TG 接入另排**」。

## 10. 反向证伪（判据）

1. 新增一个与 TG 无关的频道类 demo 插件，hub `.rs`/`.tsx` 改动必须为 0，且侧栏/能力消费自动出现（反模式 1/5）。
2. 静态扫描：宿主 `TemplateRenderer`/`PluginPage` 中 `TgPanel` import 计数为 0（反模式 2）。
3. 能力数据注入 `from` 字段 / 未知能力名 → conformance 必须 FAIL（反模式 4）。
4. 停用插件后其能力槽位消失、其他插件能力不受影响（§5 失效）。
5. conformance 对 G1–G10 逐项断言，缺一 FAIL（§6）。

## 11. 反推基线（2026-11-23 用户裁定：从已实现插件反推，不从架构理想出发）

> 用户原话：「插件先通过各个已经实现的插件，反推接口、共通、界面标准和规范。然后出计划再实现。」
> 本节是对 §0–§10 的**取证校正**：上面那些四层设计哪些在已实现插件里真实存在、哪些只是纸面目标，
> 全部以代码为准重列。**计划必须从这里出发**，不能从 §2 的理想能力目录直接施工。

### 11.1 已实现插件的真实形态（逐个取证）

| 插件 | manifest（`plugin.toml`） | 能力文件 | UI 声明 | 真实跑起来的布局 |
|---|---|---|---|---|
| `orig-hub-stream-ingest`（在线流） | `kind=service` / `provides=[tasks,health]` / `proxy_support=optional` / `base_url=127.0.0.1:19814` | `capabilities/tasks.json`：`{version,kind,capabilities,notes}` | `ui/list.json=card`、`ui/config.json=form` | **card + form** |
| `orig-hub-tg-ref`（TG 参考） | `kind=service` / `provides=[health]` / `proxy_support=none` / `base_url=127.0.0.1:19831` | `capabilities/tasks.json`（无实际能力数据） | `ui/list.json=card`，4 文本列，`actions=[]` | **card**（只读卡片墙） |
| `orig-hub-cdn-accel`（CDN） | `kind=library` / `provides=[resolver]` / `proxy_support=none` | `capabilities/resolver.json`：`{version,sources:[{id,label,prefix}]}` | **无 ui 声明** | 无界面（resolver 数据） |

### 11.2 事实标准：什么已经"共通且能工作"

从上面三个插件归纳，**已经存在、代码可证**的共通面只有这五项：

1. **manifest 六字段**：`id/label/version/kind/provides/proxy_support`，Rust 解析见 `plugins.rs:40-70,408`。
2. **统一打包**：主项目 `scripts/pack_plugin.py`，必打 `plugin.toml`/`README.md`，选打 `capabilities/ui/bin/lib`。
3. **注册表唯一真相源**：运行期 `<data>/plugins/plugins.toml`，只认注册表、不扫盘（`plugins.rs:193-233,209`）。
4. **代理转发**：`/api/plugin/:id/*`，path 必须以 `/api/plugin/<id>/` 开头（`plugins.rs:538,569`）；代理值由 daemon 注入 `ORIG_PLUGIN_PROXY`（`state.rs:1259-1261`），插件只声明 `proxy_support`。
5. **5 布局模板**：`TemplateRenderer` 的 `table/detail/form/dashboard/card`（`isLayout()` :417-419），但实际**只有 card/form 被插件用到**，其余三种零实例。

### 11.3 纸面目标：反推后发现"不存在"的部分（关键校正）

| §0–§10 的设计项 | 反推结果 | 证据 |
|---|---|---|
| `/plugin/v1/*`、`/host/v1/*` 两套 HTTP 面 | **纯文档，零代码** | grep 命中全在 `docs/`，无 Rust/JS 实现 |
| `PluginRegistry::capabilities(cap)` 通用消费层 | **不存在**（cdn 档 §6.5 自承 T02 未落地） | `plugins.rs` 无该方法；cdn-accel README:45-48 自承"装上也还不会被消费" |
| `source.tree`/`source.items` 等 10 类能力 | **不存在**，只有 `resolver`/`tasks`/`health` 三种字符串 | 三个插件的 `provides` 与 capability 文件名 |
| 标准媒体项描述符（§2.2） | **不存在**，各插件自造数据形状 | resolver 用 `sources[]`、tasks 用 `capabilities[]`，schema 互不统一 |
| Source 面板家族 / `tree-stream` 布局 | **不存在**，白名单只有 5 布局 | `plugins.rs:470` UI_LAYOUTS、`daemon.ts:1012` |
| 插件工具栏分层 | **不存在**：`TemplateRenderer.tsx:308-414` 只有 title + 布局 + actions，actions 直接进卡片/表格 | 三个 `ui/*.json` 无 toolbar 字段；见 `standards/toolbar-content-standard.md` V5 |

### 11.4 反推得出的界面事实规范（低风险、已跑通，应优先固化）

从三个插件与 `TemplateRenderer` 的实际渲染归纳，**已经成立**的界面规范：

- **标题**：**BUG-1135 起**唯一落工具栏（`ContextBar > ViewTitle`，文案取 `pluginNav` 注册表 label，与侧栏同源）；内容区不再渲染 `plugin-page-title`，`PageTemplate title=` 亦禁用。旧口径「标题来自 ui/*.json title 渲染为 plugin-page-title」已作废（那是把标题画进内容区的违规形态）。
- **Tab**：不由插件声明，daemon 探测 `ui/config.json` 自动生成 `config` 项（`routes.rs:3191-3200`），`pages>=2` 才渲染（`daemon.ts:1071`）。**BUG-1137 起页签统一走 `TabRow` 原语**（`PluginPage.tsx`），与格式转换/媒体详情逐 px 同款，零手写 button 页签；testid `plugin-page-tabs` / `plugin-page-tab-<id>` 不变。
- **动作**：`actions[]{id,label,method,path,body,intent}`（`daemon.ts:1029-1040`）→ `plugin-action-{id}`（`TemplateRenderer.tsx`）；`body` 用 `$row.<key>` 取值；`intent=preview/notify`。
- **数据来源**：`dataSource:{path,pagination}`，`{page}` 由宿主替换（`TemplateRenderer.tsx`）。**BUG-1140 起** card 布局 `pagination:true` 走无限滚动（IntersectionObserver 触底 append，hasMore 服务端真源终止）；table 布局保留传统上一页/下一页。**BUG-1141**：哨兵必须渲染在真正滚动的 `plugin-card-grid` 内部最后一项；放在 grid 之外的外壳末尾时，网格内部滚动不会移动哨兵，界面显示「滚动加载更多」却永远停在第一页（真机复现：100/538 条）。
- **卡片几何**（BUG-1141）：`plugin-card-grid` 必须设 `grid-auto-rows: max-content`。隐式 `auto` 行在定高网格里会被压缩到容器高度：40 卡/5 列实测每张只剩 94px（100 卡约 7px），封面、标题、按钮被卡片自身 `overflow-hidden` 裁成截图中的细条；改 `max-content` 实测卡高恢复 254px、scrollHeight 2129px。封面另给显式高度（`h-[220px] sm:h-[260px]`），不把可见性全押在 `aspect-ratio` 上。判据 `scripts/verify_plugin_card_geometry.cjs`：用**发布产物 CSS** 在真浏览器跑 100 卡 A/B，旧结构必须复现 cardH=24px 细条且 scrollTop=0（牙齿），修复后 cardH≥200、按钮高≥20、scrollHeight 溢出且哨兵初始不可见、滚到底才触发（7/7 PASS）。
- **tree-stream 几何**（BUG-1385 P3，用户看截图「排版肯定有问题」续报）：`tree-stream` 布局禁止任一输入控件全宽独占整行。`topSearch` 必须渲染在 `plugin-stream-pane` 头部下方（内容栏宽度内，实测 655px ≤ 657px），不得用 `col-span-3` 挂在三栏 grid 内被 `flex-1` 拉伸成 231px 空洞把三栏挤到屏幕下半；筛选/搜索收进一条 `plugin-toolbar-row`；消息行拆 `plugin-stream-row-main`（勾选 + 标题 + 类型徽标）与 `plugin-stream-row-meta`（元信息左 + 动作右）两行，禁止把所有列与三个动作塞进同一 `flex-wrap`；入库弹窗字段 label 用 `grid-cols-[minmax(7rem,auto)_minmax(0,1fr)]` + `min-w-0 break-words`，禁用旧 `w-24 shrink-0`（长标签「回溯天数（1-3650）」被截断）。静态判据 `scripts/verify_bug1385_tg_ref_geometry.py`（旧实现 0/5 红、fixture 3/3），真栈判据 `tauri-shell/verify/verify_bug1385_tg_ref_geometry.cjs`（旧 topSearch 高 231/宽 1216 → 修复后高 39/宽 655，8/8 PASS，60 行真实数据下主/次行 y 分离）。
- **缺口**：这套事实规范仍**没有工具栏分层**（V5），所有动作平铺在布局内（待拍板）。

### 11.5 由反推重排的实施计划（替代 §8 的 P0→P4，**待用户拍板**）

反推改变了优先级：**先固化已跑通的事实标准，再补缺失的通用层**，而不是一上来做 §2 的 10 类理想能力。

| 阶段 | 内容 | 依据（反推条目） | 不动的产品代码 |
|---|---|---|---|
| **R0 固化事实** | 把 §11.2 五项共通面 + §11.4 界面事实规范写成 conformance 断言；补齐插件工具栏分层（V5） | §11.2 / §11.4 | 只加断言与 `SecondaryToolbar` 原语，不改现有插件数据形状 |
| **R1 消费层** | 落地 `PluginRegistry::capabilities(cap)`，先只服务已存在的 `resolver`/`tasks`/`health` 三种字符串，不引入 §2 的 10 类 | §11.3（cdn README 自承"装上不被消费"） | 只加通用消费入口，零逐插件分支 |
| **R2 schema 归拢** | 把 `resolver.json`（`sources[]`）与 `tasks.json`（`capabilities[]`）归拢到统一 `capabilities/<cap>.json` 约定；插件按需迁移 | §11.1 / §11.3 schema 互不统一 | 插件包小版本升级，hub 零改动 |
| **R3 能力扩展** | 此时才评估是否引入 §2 的 `source.tree`/`source.items` 与 Source 面板家族；TG 参考插件按这些能力重做数据适配（**非寄生 TgPanel**） | §11.3 缺口 + G1–G10 | 视图层改造，需单独拍板 |
| **R4 conformance** | 扩到 G1–G10，以真实插件为基线逐项断言 | §11.3 | 验收脚本 |

**与上一轮方案的区别**：上一轮 §8 从"理想能力目录"自上而下施工（P0 直接做通用消费层），用户裁定后改为**从已实现插件自下而上**：R0 先承认并固化现状（card/form + 五项共通面），R1 再补最小消费层，理想能力降到 R3 且需重新拍板。这避免了"按纸面标准改一堆代码、结果真实插件一样没接上"的复发。

### 11.6 待拍板（三段式）

- **现象**：反推证明"共通插件模块"目前只有 5 项事实标准在跑，§2 的 10 类能力 / 两套 HTTP 面 / Source 面板全是纸面；此前 workbench 方案失败正是因为跳过了这一步。
- **处置**：按 R0→R4 施工，先固化事实（含插件工具栏分层 V5），再做最小消费层；本轮只出反推与计划，不改产品代码、不重建 release、不重装用户端插件。
- **请求**：请裁定「**按 R0→R4 反推路线落地**」或「**只做 R0（固化事实标准 + 插件工具栏分层）**」。

## 12. 标准动作能力：`intent=ingest`（BUG-1143，2026-11-23 缺陷修复）

> 本节是缺陷修复所需的**最小宿主标准能力**，不是 §8/R0–R4 的重新拍板。缺陷事实：插件把「入库」声明成 `intent=notify`，宿主只回一行结果条（`TemplateRenderer.tsx` 的 `plugin-action-result`），选择/确认/任务态全缺，用户判定「完全无法工作」。

### 12.1 契约（零插件 JS；宿主只认 intent 与声明字段）

`actions[]` 新增 `intent: 'ingest'`，并必须自带 `flow`：

| 字段 | 含义 | 必填 |
|---|---|---|
| `flow.title` | 流程容器标题（**不是页面标题**，页面标题仍归工具栏 L1） | 否 |
| `flow.detailPath` | GET 详情模板；支持 `$row.<key>` 占位；失败直出原因 | 否 |
| `flow.fields[]` | `{key,label,type:'text'\|'number',from?,default?}`；`from` 是详情响应内的点分路径（`episodes.-1.ep` 表示数组末项） | 是 |
| `flow.submitPath` / `submitBody` | 确认后的 POST；`submitBody` 支持 `$row.*` 与 `$form.*` | 是 |
| `flow.tasksPath` | GET 任务列表（`{rows:[{id,status,progress,note}]}`）；轮询真源，不猜状态 | 否 |
| `flow.pollMs` | 轮询间隔，默认 1000ms；上限 60 轮 | 否 |

### 12.2 宿主行为判据

1. 点击后**先打开流程容器**（`DialogShell`），不立即提交、不显示「已提交」一行提示。
2. 容器内有详情摘要、可编辑字段、显式「确认入库」与关闭路径；遮罩不关闭（继承 BUG-560）。
3. 提交后容器内出现结果与任务表（有 `tasksPath` 时按真源轮询），直到 `done/error` 或用户显式关闭；失败原因可处置。
4. `intent=notify/preview` 行为逐字节不变（P3：未声明新能力的插件零回归）。
5. 反向证伪：`intent` 退回 `notify` 或删掉 `flow` 时，新断言必须 FAIL。

### 12.3 真源与边界

- 详情/任务数据都经 `pluginRequest(pluginId, path)`（`/api/plugin/<id>/*` 白名单代理），插件不得给宿主绝对 URL。
- 宿主不等同于插件业务：不写死插件 id、端点名或集数字段；一切从 `flow` 声明取。
- 与 G4（`selection` 批量绑定）的边界：本期只做**单行入库流程**；批量编排仍是 G4 独立能力，不用本能力冒充。

## 13. 标准动作能力：`intent=drill`（BUG-1142，2026-11-23 缺陷修复）

### 13.1 契约

- 插件 `plugin.toml` 用 `[[ui_page]] { id, label, path }` 声明附加声明式页；`main` / `config` 是保留 id，路径仍由 `read_ui_template` 做目录穿越校验。未知 `?page=` 一律 422，不回退主页。
- 行级动作 `intent:'drill'` 带 `drill:{ page, params }`；`params` 只支持 `$row.<key>` 取值引用。
- 宿主 `PluginPage` 持有页面上下文并下传给 `TemplateRenderer`，`dataSource.path` 的 `{key}` 占位由上下文替换；切页即清空，不进 URL / localStorage。

### 13.2 判据

1. 参考插件首屏是频道目录，点「查看内容」进入**频道内容页**（消息流，非目录卡片），数据来自消息端点。
2. 内容页行级具备真实操作（详情 / 入库流程），不是零动作只读墙。
3. 附加页必须由插件 manifest 声明；新增同类页面时宿主 `git diff = 0`。
4. 禁止在宿主导入/挂载内置 `TgPanel` 伪造「完全一样」（2026-11-23 M6 裁定）；判据是功能相似与独立契约。
5. 反向证伪：删掉 `[[ui_page]]` 或把 drill 退回 notify 时，静态断言必须 FAIL。

### 13.3 核心流程可用性（BUG-1385，2026-12-17 用户 NG 复报）

用户裁定「消息监听、列出、入库流程全都有问题，完全是一个不能用的东西」，因此 §13.2 的页面/下钻判据只是入场券，不代表参考插件可用。tg-ref 必须把内置 TG 的三条核心链搬进自己的声明式契约：

| 链 | 必须落到插件契约的判据 |
|---|---|
| 消息监听 | manifest 声明 `monitor`/`ingest` 能力；插件 service 提供频道增删、暂停/恢复、已读、回填、同步、文字筛选与搜索端点，不借内置 TG 面板完成这些动作 |
| 消息列出 | 消息游标由调用方传入并跨进程复现；消息行保留 `caption`、`fileName`、`hasMedia` 等上游事实，不让 `title = caption || fileName` 把详情与入库提示所需字段吞掉 |
| 入库流程 | `flow.fields` 与 `submitBody` 覆盖 `seriesId`、`numberingMode`、`seasonNo`、`landingRows`，POST 把这些字段原样转到 `/api/tg/cache/tasks`；任务表给出失败原因而不只给进度 |

验收命令：`python scripts/verify_bug1385_tg_ref_core_flows.py`（修复前红灯 `1/8`，修复后 `8/8`）+ `node scripts/verify_bug1142_1143_plugin_flows.cjs`（旧 11 项不回归）。两判据的反向证伪均要求 `exit 1`。

2026-12-17 20:01 用户补充「对比TG插件,功能,流程,完全不对. 所以提出NG」：核心三项只是下限，真正验收对象是内置 TG 工作台的 G1–G10 全量能力与流程。对照基线见 `docs/design/decisions/tg-plugin-reference-migration-plan-2026-11-19.md` §8；不得用「插件形态差异」豁免缺项。新增 `python scripts/verify_bug1385_tg_ref_parity.py`：修复前 `FAIL 1/10`（仅 G9 通过）、`--self-test 10/10`；修复后实测 `OK 10/10`，且与核心流程判据 `OK 8/8`、旧 11 项同时绿。

宿主侧通用能力落点（零 `tg-ref` 分支）：`UI_LAYOUTS` 增加 `tree-stream` / `account`，`TemplateRenderer` 实现三栏树流（频道树/内容流/详情）、账号 phone-code 流程、`settings.schema` 表单、selection 与 `$selected.*`、源站 filters；daemon 新增 `GET/PUT /api/plugins/:id/config`、子进程注入 `ORIG_PLUGIN_DIR`、插件代理透传 `Range` 并流式回传。判据 `python scripts/verify_bug1385_host_plugin_capabilities.py`：修复后 `OK 7/7`、`--self-test 7/7`。真栈：`verify_bug1132_tg_ref_coexist.cjs --phase installed` `7/7`（tree-stream 选频道后内容流真实加载）。

**BUG-1386（2026-12-17，用户裁定方案 A）—— G7 凭证口径修正**：APP_ID/APP_HASH 的唯一真源是内置 TG 的 `download-engine` 配置（对外 `/api/config.tgCredentialSource` 掩码 + `/api/tg/session.api_configured`）；tg-ref 不得再持有插件私有配置写入。实现：`ui/config.json` 改为只读 `detail` 布局，展示 `/credential-status`（service 从上游 `/api/config` 读 `tgCredentialSource` 掩码与已配置态）；移除私有 `config-schema` 与 `config.schema` 能力声明。通用 `settings.schema` / `GET/PUT /api/plugins/:id/config` 能力本身保留（给真正需要私有配置的插件），不是本次移除对象。`verify_bug1385_tg_ref_parity.py` 的 G7 改判为「凭证只读展示共享真源、无私有写入」；`--self-test 10/10`、旧实现 `FAIL 8/10`（G7+G10 红）。

**BUG-1386 C4（同轮复报）—— 未解析占位符不得发请求**：用户再报「该插件尚未完成必要配置」，精确定位为从侧栏直接打开「频道内容」tab（无下钻上下文），`messages.json` 的 `{chatId}` 未替换 → 请求 `messages?chatId={chatId}` → 422 → 宿主把任意 422 误读成 needsConfig。修复在宿主通用 `TemplateRenderer.load()`：`pluginRequest` 前检测未解析 `{...}` 占位符则短路，清 `errorStatus`、不发请求、提示「请先从「浏览」页选择频道」；零 `pluginId` 业务分支。`needsConfig = configAvailable && onOpenConfig && errorStatus === 422` 判据保留（BUG-1097/1098/1099 契约不回归）。判据 `tauri-shell/verify/verify_bug1386_placeholder_cta.cjs`：静态 S1–S3 + 真栈 R0–R3，`--self-test 3/3`；旧实现 `2/7`、修复后 `7/7`；S5 移除守卫 → 真栈红（真实 422 请求重现）→ 逐字节还原复绿。

**BUG-1386 续（用户对 C4 交互裁定 NG）—— 下钻页不暴露裸 tab**：用户原话「如果不能直接进入,为什么放TAB? 不能前面入口直接进去吗?」。C4 的占位符守卫只把误报改成提示，未消除矛盾；裁定为 `messages` / `message` 这类依赖 `{chatId}` / `{messageId}` 的页只从频道行 / 消息行下钻进入，不作为 tab 暴露；`account` 无上下文，保留 tab。契约扩展 `[[ui_page]]` 的 `tab = false`（缺省 `true`，旧插件包行为不变）：daemon `pages` 响应下发 `tab`，宿主 `PluginPage` 仅用它过滤 tab 条，`?page=<id>` 与 `intent:'drill'` 一律不受影响；零 `pluginId` 分支。tg-ref 的 `open-messages`（频道树顶部）与 `detail`（消息行）是进入这两个页的唯一入口，两者在修复前已可用。判据 `tauri-shell/verify/verify_bug1386_drill_page_tabs.cjs`：旧实现 `7/13`（S1–S5 + R1 红）、`--self-test 4/4`，修复后须 `13/13`；C4 的占位符守卫仍保留为宿主通用防御，但其真栈判据随本次交互裁定改为「从下钻入口进入」，不再点裸 tab。

**BUG-1385 P1 再报（2026-12-18，用户量化 NG）—— 判据覆盖不足，功能相似度约 1/3**：用户原话「大致有1/3的功能相似度了. 但还是差别很大。」此前 `verify_bug1385_tg_ref_parity.py` 的 G1–G10 `OK 10/10` 与用户体感冲突，根因是判据只验「能力域存在」（字段/端点/布局名），不验「内置 TG 的每条操作链在插件里可操作」。实证基线：`tauri-shell/src/components/TgPanel.tsx` 共 146 个 `data-testid`，其中监控 25、筛选 75（缓存入库弹窗 49）、批量 9；tg-ref 的 5 个 UI JSON 合计仅覆盖频道树 + 消息流 + 预览/详情/入库主链 + 账号 + 凭证状态，未覆盖下列功能域。判据缺陷本身按 verifier-first 处理：新增细粒度判据必须先让旧实现红，禁止再用「G1–G10 全绿」作为对等证据。

| 功能域（内置 TG 证据） | tg-ref 现状（2026-12-18） |
|---|---|
| 监控列表 / 暂停 / 未读徽标 / 统计重置（`tg-monitor-list` 等 25 项） | service 有 `/channels/:id/read`、`/pause`，声明式 UI 无任何监控写面 |
| 回溯补库：目标日期 / 天数 / 进度 / 取消 / 上次回溯痕迹（`tg-monitor-backfill-*` 17 项） | service 与 UI 均无 |
| 订阅分组：全部订阅 / 未分组 / 自定义 folder / pin 排序 / 添加移除（`tg-group-*`） | `/tree` 平铺频道；已补 Saved Messages 收藏快捷（G12，`matchKey/matchValue` 通用契约），自定义 folder / pin 排序仍无 |
| 筛选规则：新建 / 编辑 / 删除 / 搜索范围 / 已读态 / 标签 chip（`tg-filter-*` 75 项） | service 有 `/filters` CRUD 与 `/search`，UI 只有一个 `keyword` 文本框 |
| 缓存入库弹窗：剧集 / 季集 / 编号 / token 规则 / 重命名 / 水印标记 / 预览帧 / forecast（`tg-filter-cache-*` 49 项） | 已补 seriesHint（标题纠错）/ episodeOverrides（EP 覆盖）/ watermarkVerdict（水印判定）+ 水印探测三态结果（G11/G14）；token 规则 / 重命名 / 预览帧 / forecast 仍无 |
| 批量排序 / 组选择 / 上移下移（`tg-batch-*` 9 项） | 只有 selection + 批量入库，无排序 |
| 相册网格：进度 / 排队 / 已入库标记（`album-grid` 等） | 只有 groupText 文本，无网格与逐组状态 |
| 历史 / 回听（`tg-history-*` 6 项） | 无 |
| 深链展开 / 无媒体提示（`tg-link-embed`、`tg-link-no-media`） | 无 |
| 定位高亮 / 跨频道查找（`tg-locating`、`tg-located-pin`） | 无 |
| 连接错误语义与重试（`tg-panel-broken`、`tg-retry-*`） | 只有宿主通用错误态，无 TG 语义归因 |

修复顺序按「挡住日常动线」优先：监控与筛选写面（service 已有端点，宿主需扩展声明式能力）→ 缓存入库弹窗对齐 → 分组/收藏 → 回溯与批量排序 → 相册/历史/深链/定位。每一域都必须先有独立判据且旧实现红，再改实现；不把「字段存在」当「链可用」。

**第一批已落地（2026-12-18，G11/G12/G14）**：判据 `scripts/verify_bug1385_tg_ref_gaps.py`（旧实现 `2/8`、`--self-test 3/3`）+ `tauri-shell/verify/verify_bug1385_tg_ref_gaps.cjs`（真栈 `6/6`），S5 把 `intent === 'probe'` 装回 `if (false)` → 静态 `7/8` 红、逐字节还原 `8/8`，证据 `verify/evidence/BUG-1385/s5-gaps-evidence.txt`。宿主契约新增：`PluginTemplateAction.intent='probe'`（调插件声明端点，展示 0 未确认 / 1 官方水印 / 2 污染水印与候选文字，不写「已提交」）、`treeStream.shortcuts[]`（宿主按 `matchKey/matchValue` 从 tree 节点找目标，收藏 chatId 来自会话 `user_id`，不写死账号）、`DetailLayout.actions`（详情页也可挂动作）。tg-ref 新增 `/watermark/probe`（转发 `/api/tg/monitor/probe` 并按同源纯函数折算 verdict），入库表单暴露 `seriesHint` / `episodeOverrides` / `watermarkVerdict` 并透传到 `/api/tg/cache/tasks`；零 `pluginId` 分支。剩余差距按上表逐域推进，不用 G1–G10 全绿替代本矩阵判据。

**第三批已落地（2026-12-18，用户「布局和显示 + 功能仍有问题」续报）**：真栈 CDP 对照内置 TG 定位四个可见缺口并补齐。宿主新增通用声明能力（零 `pluginId` 分支）：`treeStream.groups`（订阅分组轨，按 `channelIdsKey` 过滤树）+ `treeStream.topSearch`（顶栏搜索，keyword 注入源站 `/search`）+ `tree.tree.switch`（频道节点监控开关，intent=notify）+ `PluginTemplateAction.intent='backfill'`（复用 ingest 流程容器，先填目标日期/天数再提交）。tg-ref 声明 `groups.path=/folders`（转发 `/api/tg/folders`，失败降级 [] 与内置同义）、`backfill` POST 开始 / DELETE 取消（转发 `/api/tg/monitor/backfill`，天数服务端折算 UTC untilDate）。判据 `scripts/verify_bug1385_tg_ref_layout.py`（三要素静态，旧实现 `1/5`、`--self-test 3/3`、反向变异 6/6 全红且字节还原）+ `tauri-shell/verify/verify_bug1385_tg_ref_layout.cjs`（真栈 `7/7`，插件 service 502 时开关数据断言按环境态降级不伪装）。剩余 D6–D11（入库弹窗 token/rename/forecast、批量排序、相册网格、历史回听、深链、定位）继续按矩阵推进。

**第二批已落地（2026-12-18，D1/D2/D3 写面）**：判据 `scripts/verify_bug1385_tg_ref_write_surfaces.py`（旧实现 `5/10`、`--self-test 3/3`）+ `tauri-shell/verify/verify_bug1385_tg_ref_write_surfaces.cjs`（真栈 `7/7`）。三要素：service 端点（已存在）+ 声明式 UI 入口 + 宿主可渲染。宿主新增通用能力：`resolveActionPath(path,row)` 把 action path 里的 `$row.key` 与 `{key}` 按当前行替换（只作用于 action path，不改 ingest/detail/tasks 既有语义），`PluginTemplateAction.method` 白名单补 `PATCH`，`notify` intent 显式分支——零 `pluginId` 业务分支。tg-ref：`list.json` 增 `mark-read` / `pause-toggle`（path 带 `{chatId}`）；新增 `ui/filters.json`（筛选规则 CRUD：新建/编辑 ingest 表单 + 删除 DELETE）与 `ui/search.json`（跨频道搜索，keyword 走源站筛选注入 `/search?q={keyword}`）；两者作为无上下文 tab 注册进 `plugin.toml`。S5 把两处 `resolveActionPath(a.path,row)` 改回 `a.path` → 静态 `9/10` 红、逐字节还原 `10/10` 指纹一致，证据 `verify/evidence/BUG-1385/s5-write-surfaces-evidence.txt`。`parity_deep.py` 的 D1–D3 由红转绿（`0/11`→`3/11`）；D4–D11 仍为剩余差距。
