---
status: draft
topic: governance
module: engine+shell
date: 2026-11-23
decided-by: 用户 2026-11-23 提出三点要求（原文见 §0）；本轮只评估+设计+计划，未拍板、未改产品代码
decided-at: —
landed-in: 无（本轮只出文档）
superseded-by: —
scope: 插件完整生命周期——安装列表来源、安装后开关/配置、功能介入（HOOK）与展示模式，含遗漏扫描
enforced-by: 待拍板后由 conformance + 静态门禁落地
ref: specs/feature-plugins.md §11 反推基线；decisions/cdn-accel-plugin-2026-11-14.md；standards/toolbar-content-standard.md
---

# 插件系统完整评估 / 设计 / 计划（2026-11-23）

## 0. 用户三点要求（原文）

> 1. 插件安装是基于列表，列表当前随 github 发布，集成默认版本。
> 2. 插件安装后支持：a. 开关，基础插件配置。b. 插件专有配置动作。c. 功能针对插件的支持和展示模式。比如 CDN，点击下载的时候安装了 CDN（可能多个针对不同地址），弹窗的展示，和没有安装的展示是完全不同的。各个动作的 HOOK 注册、支持，以及后续流程也是不同的。
> 3. 可能还有很多遗漏，详细评估、设计和计划。不要弄一个四不像。

本文是对这三点逐条取证后的**评估 + 设计 + 计划**。核心方法：先看代码里真实有什么（§1–§3），再列差距（§4），再给设计（§5–§7），最后给分阶段计划与拍板项（§8–§9）。**不把纸面设计当现实**（承接 `feature-plugins.md §11` 反推基线）。

## 1. 要求 1：安装基于列表 —— 现状

| 项 | 真实实现 | 证据 |
|---|---|---|
| 列表本体 | 后端**编译期硬常量** `PLUGIN_CATALOG`，不是远程拉取、不是 JSON 文件 | `routes.rs:2100-2104` `const PLUGIN_CATALOG: &[(&str,&str,&str,&str,&str)]` |
| 列表内容 | 2 项：`cdn-accel@0.1.0`、`stream-ingest@0.2.1`，各带 GitHub Release `.ohplug` 直链 | `routes.rs:2106-2111` |
| 对外接口 | `GET /api/plugins/catalog` → `{id,label,version,desc,url,installed}` | `routes.rs:2212-2226`；前端 `daemon.ts:961-973` |
| 「随 GitHub 发布」的真相 | 插件**包**在 GitHub Release，列表条目（含版本、URL）**写死在 App 二进制里** | catalog 常量 + 直链；`grep api.github.com / releases.json` 零命中 |
| 「默认版本」 | 就是常量里的版本字符串；没有 bundled/builtin 版本注入机制 | 未找到独立默认版本常量 |
| 安装通道 | ①列表安装 `install-from-url`（URL 必须在白名单 `PLUGIN_CATALOG` 内，下载到临时文件再走本地 install）②本地选包 `install` | `routes.rs:2132,2161-2200`、`:3104-3128` |
| 安装落盘 | sha256 整包校验 → 读 plugin.toml → 安全解压到 `<root>/<id>/` → 写 `plugins.toml`（`enabled:false`）→ 激活即 `enabled:true` + spawn | `plugins.rs:284-348`；`routes.rs:3118-3145` |
| 前端列表 UI | 设置页 `plugin-catalog`，逐项 `catalog-install-${id}` 按钮 | `SettingsPanel.tsx:2276,2297,988-1006` |

**评估**：要求 1 的「基于列表」已成立，但**列表是编译期常量**。这意味着：新增插件 / 升版本必须改 Rust 源码并重建 release，用户拿不到"动态更新的插件商店"。这是结构性限制，不是 bug——但它决定了后面所有设计的边界（见 §4 遗漏 L1、§5 D1）。

## 2. 要求 2a/2b：开关、基础配置、专有配置 —— 现状

### 2a 开关与基础配置（**已实现**）

| 能力 | 实现 | 证据 |
|---|---|---|
| enabled 开关 | `PUT /api/plugins/:id/enabled` → 写 `plugins.toml` 的 `RegistryEntry.enabled` → service 类 spawn/kill 进程 | `routes.rs:2933,2988-2999`；`plugins.rs:251-257`；`state.rs:1220-1289` |
| 开关前端 | 设置页 `toggle-local-plugin-${id}` | `SettingsPanel.tsx:2225,1113-1123` |
| 基础配置（代理） | hub 侧 `download-engine.toml [proxy-plugin.<id>]`（mode/url），变更已启用插件触发重启 | `config.rs:509-536,965-976,1110-1121`；`routes.rs:2552,2727-2819` |
| 代理注入 | daemon spawn 时注入 `ORIG_PLUGIN_PROXY` / `_SOURCE` | `state.rs:1245-1261` |
| base_url/timeout | 属于 plugin.toml 的 `[service]`，安装时校验，**hub 侧不可改** | `plugins.rs:317-330` |

### 2b 专有配置动作（**已实现**）

- 插件 `ui/config.json` 的 form 由 `FormLayout` 渲染（`TemplateRenderer.tsx:668-793`），提交走 `actions[0]?.path ?? submitPath` → `pluginRequest`（`TemplateRenderer.tsx:692-705`）。
- 请求经 daemon 透明代理 `/api/plugin/<id>/*` 转发到插件自己的 `[service].base_url`（`routes.rs:3263-3371`）。
- 配置存**插件私有目录** `<root>/<id>/data/config.json`（经 `ORIG_PLUGIN_DATA_DIR` 注入），stream-ingest 已这样落盘（`projects/orig-hub-stream-ingest/lib/config.js`）；代理配置明确不属于插件私有配置，由 hub 统一持有。
- 生命周期：安装即启用；restart 保留配置；**uninstall 连同 data/ 一起删**（`plugins.rs:352-367`），配置丢失。

**评估**：2a/2b 都已落地且职责清晰（hub 持开关/代理，插件持业务配置）。一个客观观察：`delete_plugin` handler（`routes.rs:3375-3397`）未显式停进程就清文件/注册表——需在实现阶段核实是否有孤儿进程风险。

## 3. 要求 2c：功能介入与展示模式 —— 现状（**核心缺口**）

用户举的 CDN 例子是最锋利的探针。逐项取证：

| 用户期望 | 代码现状 | 证据 |
|---|---|---|
| HOOK 注册与触发 | **零实现**。Rust 源码搜 `hook/interceptor/beforeDownload` 零命中；`PluginRegistry` 只有 open/install/enable 等方法，**无 `capabilities()`** | `plugins.rs:206-368`；cdn 档 `:9,199` 自承 T02 未开工 |
| 下载时询问插件 | 只有**一个硬编码特例**：yt-dlp 借 TG 解析（`ytdlp_resolve_via_tg`，`PLUGIN_TG` 常量），按 id 写死 | `routes.rs:714-721,1678,2011` |
| 插件 resolver 被消费 | **零实现**。`capabilities/resolver.json`（含两条 prefix）从不被读取；实际前缀来自写死的 `config.rs:139-143` | `plugins.rs:397-455` 只读 plugin.toml、解压不解析 capabilities；`resolver.rs:107-128` 纯 builtin |
| 多个 CDN 按地址区分 | **零实现**。无命名空间、无 prefix 作用域消费 | 同上；文档设计的 `<plugin-id>:<id>` 命名空间仅纸面 |
| 弹窗展示随安装态不同 | **零实现**。`from:'plugin'` 渲染分支已预留但无生产者；装/不装 CDN 插件，下载弹窗 DOM **完全相同** | `AddDownloadDialog.tsx:310,395-399`；`daemon.ts:325`；该组件零读取插件状态 |
| 后续流程随 HOOK 不同 | **零实现**。下载流程是固定管线：add → spawn → probe → resolve → 引擎 | `routes.rs:633,708,743-747` |

**评估**：2c 是整个要求里唯一没做的部分，而且不是"差一点"——HOOK 模型在 cdn 档写得完整（层 1 声明式能力 / 层 2 可执行 Hook / `capabilities()` 通用消费），但代码侧明确"层 2 模型预留不开工、T02 未开工"。前端甚至已经把 `from:'plugin'` 的展示分支写好了，只等数据源——这说明**方向早就定了，缺的是中间那层通用消费层**。这正是 `feature-plugins.md §11` 反推得出的 R1（最小消费层）。

## 4. 遗漏扫描（要求 3：把没想到的列全）

| # | 遗漏项 | 为什么是遗漏 | 严重度 |
|---|---|---|---|
| L1 | catalog 编译期硬编码：加插件/升版本要重建 App | 要求 1 说"列表随 github 发布"，但实际列表不随包更新 | 高（决定扩展成本） |
| L2 | catalog 无完整性/签名校验，只有安装时 sha256（且 hash 不落盘） | URL 在白名单、包有 hash 校验，但列表被篡改无检测 | 中 |
| L3 | `from:'plugin'` 有渲染分支无生产者，dead code 误导 | 前端看起来支持插件源，实际永远走 builtin | 中 |
| L4 | capabilities/*.json 从不解析，插件"能力声明"形同虚设 | 三个插件都写了能力文件，宿主一概不读 | 高 |
| L5 | yt-dlp 按 id 写死特例（`PLUGIN_TG`），是反模式的活样本 | 下一个需要介入的插件会催生第二个硬编码分支 | 高 |
| L6 | 卸载未显式停进程（取证观察） | 可能残留孤儿进程，需核实 | 中 |
| L7 | 插件介面的展示模式没有统一原语 | `AddDownloadDialog` 与插件 UI 是两套，装插件不会改变既有页面 | 高（=2c） |
| L8 | HOOK 的失败/回退语义未定义 | 插件挂了、探测超时、多个插件冲突时怎么办，无判据 | 高 |
| L9 | 插件进程生命周期与 hub 版本兼容矩阵缺失 | manifest 无 `minHubVersion`，hub 升级后旧插件可能崩 | 中 |
| L10 | 多插件同能力（两个 CDN）的选择/冲突规则未定义 | 用户明确提"可能多个针对不同地址" | 高（=2c 的多插件维） |
| L11 | 配置迁移：插件升级后旧 config.json 的兼容 | 无 schema 版本迁移逻辑 | 中 |
| L12 | 权限边界插件化：插件能调用哪些宿主 API 无约束 | `/api/plugin/:id/*` 是反向代理，插件调宿主 `/host/v1/*` 无鉴权设计 | 中 |

## 5. 设计目标与原则（先立规矩，再谈功能）

承接 `feature-plugins.md §11.5` 的 R0→R4 反推路线，本设计不新起炉灶，只补齐"功能介入"这条缺失的维度：

- **P1 契约先行**：任何插件介入功能（HOOK）必须先有"能力名 + 标准数据形状 + 触发点 + 回退语义"四件套，写进 `feature-plugins.md §2` 能力目录，才准写代码。
- **P2 零逐插件分支**：宿主代码只允许 `cap == 'xxx'` 的能力名分支，禁止 `pluginId == 'cdn-accel'`（反 L5）。
- **P3 插件缺席 = 行为等价**：没装插件时，功能走现有 builtin 路径，DOM 与流程完全不变；装了插件才叠加能力（这正是用户说的"展示完全不同"的实现方式）。
- **P4 失败不阻断**：插件探测超时/崩溃 → 回退 builtin 并给中性提示，不阻塞主流程（承接 BUG-951 零帧预算的教训）。
- **P5 证据分级**：每个能力的落地状态必须标「已实现/半实现/零实现」，不许把设计写成已完成（本档全程遵守）。

## 6. 详细设计

### 6.1 D1：catalog 来源分层（解决 L1/L2）

保持"编译期默认列表"作为**基线**，但把列表来源抽象为可叠加的两层：

```
catalog = 内置默认(PLUGIN_CATALOG, 编译期)  ⊕  远程清单(可选, 经签名校验)
```

- 内置层：现有 `PLUGIN_CATALOG` 保留，**始终可用**（离线也有默认版本）。
- 远程层：`GET <配置的地址>/plugins.json` 返回 `{id,label,version,url,sha256,minHubVersion}`；启动时拉取、失败静默用内置层；与内置层按 id 去重（远程版本覆盖需校验 `minHubVersion`）。
- 完整性：远程条目必须带 `sha256` 并校验签名（至少是维护者公钥签名，方案待安全拍板）；安装时仍做整包 sha256 双重校验。
- 兼容：前端 `PluginCatalogItem` 增补 `source:'builtin'|'remote'`、`sha256?`、`minHubVersion?`；UI 标注来源。
- **本阶段不做**：自动后台更新插件（涉及自动装包风险，另立）。

### 6.2 D2：能力注册与 HOOK 触发（解决 L4/L5/L8/L10 —— 2c 的核心）

这是全任务的心脏。设计成"声明式能力 + 单点通用消费者"：

**a. 能力声明**（插件侧，沿用已有文件）
- `capabilities/resolver.json` 已是现成载体：`{version, sources:[{id,label,prefix}]}`（`orig-hub-cdn-accel` 已有实例）。
- 安装时解析 `capabilities/*.json`（补 `plugins.rs` 当前缺失的解析），按 `provides` 存入注册表内存索引；**未知能力名忽略并标 compat**（向后兼容）。
- 命名空间：`source.id` 前缀化为 `<plugin-id>:<id>`，防止跨插件 id 碰撞（承接 cdn 档 §5.1）。

**b. 通用消费层**（宿主侧，一次性的通用投入）
```
PluginRegistry::capabilities(cap: &str) -> Vec<CapabilityContribution>
```
- 遍历 `enabled` 且 `provides.contains(cap)` 的插件，返回其 `capabilities/<cap>.json` 内容 + plugin_id 命名空间。
- 代理模式（用户提的 proxy_support）作为能力的**注入参数**，不单独造分支。

**c. HOOK 触发点（以 CDN 下载为例的真实数据流）**
```
用户点下载 (AddDownloadDialog)
  → GET /api/config/resolver  ── 现返回 builtin sources
  → 【改】合并 capabilities('resolver') 的插件 sources（from:'plugin', 带 plugin_id）
  → 弹窗按 sources 渲染：装了 CDN ⇒ 多出带徽标的源选项；没装 ⇒ 与今天完全相同（P3）
  → 用户选源 or 自动探测 → POST /api/downloads 带 accel_sources
  → 【改】routes.rs 解析 accel_sources 的 <plugin-id>:<id>，调 capabilities('resolver') 定位 prefix
  → 多插件针对性：按 URL host 匹配 prefix 作用域（L10）；冲突时按显式选择 > 优先级 > 内置 排序（L8）
  → 探测失败/插件无响应 → 回退 builtin 直连（P4）
```
- HOOK 不是通用"任意脚本执行"，而是**有限能力槽位**（resolver / filter / ingest 前处理…），每个槽位有固定触发点与回退——避免"四不像"的万能 HOOK。
- 现有 yt-dlp via TG 硬编码（`routes.rs:714`）作为第一个迁移对象：改成 `capabilities('url.resolve')` 消费者，验证 P2。

**d. 触发点清单（本期只做 resolver，其余留位）**
| 触发点 | 能力名 | 本期 |
|---|---|---|
| 下载源解析 | `resolver` | ✅ BUG-1134 S2a/S2b 已实现 |
| 新建下载 URL 解析 | `url.resolve` | ⏸ **推迟到 S4**（2026-11-23 实施裁定，见下） |
| 入库前内容过滤 | `ingest.filter` | ⏸ 留位 |
| 列表数据源 | `source.items` | ⏸ 留位（属 feature-plugins R3） |

> **yt-dlp 迁移推迟裁定（2026-11-23 实施时）**：原计划本期把 `ytdlp_resolve_via_tg`
> 硬编码特例迁移到 `url.resolve` 能力消费。实施取证发现该函数是**无条件调用**
> （连不上 TG 就 `Ok(None)`），且带 fail-closed 语义（422 → 任务翻 error）。迁移需要
> TG 插件新增 capabilities 声明 + 宿主能力门控，一旦 TG 插件未声明该能力就会**丢失
> yt-dlp 解析能力**（功能回退）。为守 P3「插件缺席=行为等价」与「不弄四不像」，
> 本次 S2 只打通 CDN resolver 闭环，yt-dlp 迁移列为 S4 独立项，需连 TG 插件包一起改。

### 6.3 D3：展示模式（解决 L3/L7 —— 用户明确要求的"弹窗不同"）

- **数据源统一**：`GET /api/config/resolver` 的 `sources[]` 成为下载弹窗的**唯一数据源**（现在已有此字段，只是从无 plugin 项）。插件源带 `from:'plugin'` + `pluginId` + `label` + `healthy/reason`。
- **弹窗渲染**（`AddDownloadDialog.tsx`）：按 `sources[]` 逐项渲染；`from:'plugin'` 显示徽标（分支 `395-399` 已预留，接上数据即可）；无插件时 sources 只有 builtin，DOM 与今天一致。
- **安装态变化即刷新**：插件安装/启停/卸载后，通知前端重新拉 resolver 配置（复用现有 `notify_config_changed`，`routes.rs:2193`），无需重启 App。
- **专有配置动作入口**：插件 `ui/config.json` 的 actions 已经在设置页 form 里工作（§2b）；另外一个插件若要影响下载弹窗内的展示，通过上述 `sources[]` 数据而非自绘 DOM（P2：插件不进主流程 DOM）。

### 6.4 D4：生命周期健壮性（解决 L6/L9/L11/L12）

- 卸载顺序修正：先 `registry_plugin_stop` 再清目录/注册表（消除孤儿进程）。
- manifest 增 `minHubVersion` / `maxHubVersion`（可选），安装与启用时校验，不兼容则拒绝并提示。
- 插件私有 `config.json` 带 `schemaVersion`，插件侧负责迁移；hub 不解析其内容。
- 插件调用宿主 API 的边界：本期先文档化允许清单（日志/通知/入库），后续加 token 鉴权；`/api/plugin/:id/*` 保持只做"宿主→插件"转发，不放开"插件→宿主"任意调用。

## 7. 与既有设计的关系（不重复造轮子）

- `cdn-accel-plugin-2026-11-14.md` 的分层模型（层 1 声明式 / 层 2 Hook）是本文 D2 的上游真源；本文只把它的 T02（通用消费层）和层 2 的**可用子集**（resolver, url.resolve）排进实施。
- `feature-plugins.md §11.5` 的 R0→R4 与本设计阶段对齐：D1≈R0 的 catalog 部分 / D2+D3≈R1 的功能介入 / D4 穿插在 R0–R2。
- `toolbar-content-standard.md` V5（插件页工具栏分层）属 R0 的固定项；本文不改它。

## 8. 分阶段计划（待拍板，本轮不实现）

| 阶段 | 内容 | 交付物 | 风险 |
|---|---|---|---|
| **S0 补洞** | D4 生命周期健壮性：卸载先停进程、minHubVersion 校验、`from:'plugin'` 死分支接真数据准备 | 小改动 + 单测 | 低 |
| **S1 消费层** | D2 的 capabilities() + capabilities/*.json 解析 + 命名空间；不接任何 UI | Rust 通用层 + 单测 | 中（一次性通用投入） |
| **S2 CDN 打通** | resolver / url.resolve 两槽位；`/api/config/resolver` 合并插件 sources；下载弹窗展示差异；迁移 yt-dlp 特例 | 端到端 + conformance | 中高（用户报障重灾区） |
| **S3 catalog 分层** | D1 远程清单（可选、签名、minHubVersion）；内置层保底 | 配置项 + 拉取模块 | 中（安全拍板） |
| **S4 扩展** | 其余能力槽位（ingest.filter / source.items）+ 多插件冲突规则细化 | 视需求 | 高（另拍板） |

**推荐起点**：S0→S1→S2 是一条最小闭环——做完就能让用户亲眼看到"装了 CDN 插件，下载弹窗多出插件源、没装则不变"，这正是要求 2c 的验收点。S3/S4 可后置。

## 9. 待拍板（三段式）

- **现象**：要求 1/2a/2b 已实现（列表/开关/配置），唯独 2c（功能介入与展示模式）是零实现——HOOK 只有设计文档、代码无一个字节；多个 CDN 按地址区分、弹窗随安装态变化都不存在。遗漏扫描另列 L1–L12 共 12 项。
- **处置**：按 S0→S4 分阶段落地，S0+S1+S2 为最小闭环；本轮只出评估/设计/计划，不改产品代码、不重建 release、不重装用户端插件。
- **请求**：请裁定「**按 S0→S4 全量落地**」或「**先做 S0+S1+S2 最小闭环（装 CDN ⇒ 弹窗变化），catalog 分层与其余能力后置**」。另请就 D1 远程清单的签名方案（L2）给一个方向。

## 10. 反向证伪（判据）

1. 装 CDN 插件后 `/api/config/resolver` 的 `sources[]` 出现 `from:'plugin'` 项，卸载后消失——否则 S2 FAIL。
2. 装/不装插件，下载弹窗 DOM 差异仅在 `sources[]` 驱动的选项区；无插件时与基线逐节点相同（P3）。
3. 宿主 `grep 'pluginId ==|PLUGIN_TG|cdn-accel'` 在下载流程文件里计数为 0（P2，yt-dlp 特例迁移后）。
4. capabilities/resolver.json 的 prefix 被解析并能在 POST /api/downloads 里定位到源——否则 L4 未解决。
5. 插件进程崩溃/探测超时 → 下载回退 builtin 成功且不阻塞（P4）。
6. 卸载插件后无孤儿进程（L6）、config 迁移不丢数据（L11）。
