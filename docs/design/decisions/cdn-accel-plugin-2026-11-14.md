---
status: decided
author: 架构评估（AI 协作者）
date: 2026-11-14
topic: governance
module: engine+shell
decided-by: 用户（2026-11-14 方向裁定：hub 一次性建通用能力/Hook 模型；插件按通用契约声明 provides + 数据；同类插件后续零 hub 改动）
decided-at: 2026-11-14
landed-in: projects/orig-hub-cdn-accel 脚手架对齐（capabilities/resolver.json + plugin.toml + package.cjs + README，本轮）；hub 通用消费层 PluginRegistry::capabilities() 未落地（T02）
superseded-by: —
---

# 通用插件能力 / Hook 模型 + CDN 加速插件（BUG-988）

> **重写稿（2026-11-14 第三轮）**。相对无 front-matter 的 v2 草案：① 补齐 `decisions/` 文档契约（front-matter / 触发诉求 / 现状取证 / 选项对比 / 裁定 / 反向证伪判据 / 落地任务表 / 红线 / 关联）；② 把「通用消费层」落到可施工的接口与任务表，不再停在原则句；③ 把脚手架从特化源清单对齐到通用能力数据。
> **讨论演进记录全部保留**（用户裁定：结论可能被推翻，讨论点与分析过程比某一刻的快照更重要）。

---

## 0. 讨论演进记录（每轮问题点 / 分析 / 结论变化）

| 轮次 | 问题点 | 分析 | 结论变化 |
|---|---|---|---|
| R1 | v1 设计写了 `resolver_sources_from_registry()`，硬编 `provides.contains("resolver")` 并特化映射成 `ResolverSource` | 该函数**只存在于被否定的文稿**，Rust 代码里从未实现（全仓零命中），无调用者、无 `ResolverSource` Rust 类型 | v1 仅文稿，未污染代码 |
| R2 | 评审否定 | 这正是「每加一个插件就要改 hub Rust」的反模式：能力名写死在 hub、结构体专用于 resolver | **v1 已否定** |
| R3 | 根因是什么 | hub 缺的不是「多写一个 resolver 专用聚合」，而是**通用能力消费层** | 根因定位 |
| R4 | 「是当初没设计吗」 | **半设计**：有声明、没通用消费。详见 §2 | 诊断定型 |
| R5 | 方向 | hub **一次性**建通用能力/Hook 模型；插件按通用契约声明 `provides` + 数据；同类插件后续**零 hub 改动** | **架构裁定（本档 §4）** |
| R6 | 脚手架 | 源数据改用通用 `capabilities/resolver.json`，去掉特化的 `sources.default.json` | 本轮落地（§6）；并额外修正清单格式偏差（§6.3） |

---

## 1. 触发诉求（用户原话，2026-11-14）

> 「988 设计是错的——`resolver_sources_from_registry()` 硬编 `provides.contains("resolver")` 并特化映射，正是「每加一个插件就要改 hub Rust」的反模式。已否定。这恰恰是你指出的根因：hub 缺的是通用能力消费层，不是多写一个 resolver 专用聚合。」

> 「先回答「是当初没设计吗」：半设计。orig-hub 已有通用能力声明字段 `PluginManifest.provides`（{tasks,health,control,resolver} 都是合法值）+ `PluginRegistry` 能读本地注册表——但通用消费层从未落地：resolver 等子系统仍硬连 builtin 配置（`resolver_config_value` 只读 `cfg.mirror_prefixes`），不按 provides 通用拾取插件贡献。所以缺口是「有声明、没通用消费」。」

> 「我现在按你的方向重做设计：hub 一次性建通用能力/Hook 模型；插件按通用契约声明 provides + 数据；同类插件后续零 hub 改动。重写设计文档。现在把脚手架对齐到通用契约（源数据改用通用 `capabilities/resolver.json`，去掉特化的 `sources.default.json`）。」

---

## 2. 现状取证（可复核，代码前置）

| # | 事实 | 证据 |
|---|---|---|
| F1 | 已有通用**能力声明**：`PluginManifest.provides`，注释合法集含 `resolver`；`RegistryEntry` 含 `provides` | `download-engine/crates/orig-daemon/src/plugins.rs:38-70`、`:155-187` |
| F2 | `PluginRegistry` 能读本地注册表 `plugins.toml`（不扫盘），有 `open/load_error/entries/find/save/install/uninstall` | `plugins.rs:189-348` |
| F3 | **通用消费层从未落地**：`PluginRegistry` 无 `capabilities()` / 任何按 `provides` 的通用查询 | `plugins.rs:202-348`；全仓 `capabilities/resolver.json` 零实体 |
| F4 | resolver 子系统硬连 builtin：`resolver_config_value` 只把 `cfg.mirror_prefixes` 映射成 `from:"builtin"`，`from` 恒 `builtin`，不查注册表 | `routes.rs:1520-1549`；单测 `routes.rs:3563-3581` 断言 `sources[0]["from"]=="builtin"` |
| F5 | 「插件优先」的**意图**早已写在注释里，代码从未实现 | `config.rs:88`（`ResConfig.mirror_prefixes` 注释「按 `provides=["resolver"]` 插件优先」） |
| F6 | 前端已为通用来源预留： `ResolverSource.from: 'builtin' \| 'plugin'`，零硬编码 | `tauri-shell/src/api/daemon.ts:278-313` |
| F7 | 执行路径边界已裁定：插件只作候选源清单来源扩展，不改写执行路径 | `resolver.rs:8-10`；`aria2-backend-and-cdn-accel-2026-11-14.md:180` |
| F8 | **契约漂移**：`provides` 合法集三处不一致 —— `plugins.rs:50` 为 4 值含 `resolver`，`interfaces.md:144-145` 与 `routes.rs:1577` 为 3 值 | 见 T03 |
| F9 | **脚手架清单格式偏差**：hub 解包器从 zip 只读 `plugin.toml`（`toml::from_str::<PluginManifest>`），而脚手架产出 `manifest.json`（JSON） | `plugins.rs:377-397`；`architecture/plugin-standalone-and-db-separation-2026-10-30.md:219-228` |
| F10 | 脚手架：`sources.default.json` **实体已不存在**，仅 3 处残留文本引用；`capabilities/` 与 `ui/` 为空目录；`package.cjs` 仍把它列入打包条目且不含 `capabilities/` | `orig-hub-cdn-accel/README.md:15,:31`、`scripts/package.cjs:16` |

**诊断**：不是「没有插件模型」，而是**有声明、没通用消费**；v1 会把这个半设计再固化一层反模式。另有 F8/F9 两处契约漂移，本轮一并登记（F9 在脚手架侧修正，F8 列为 T03，不擅改产品代码/标准）。

---

## 3. 选项对比与裁定

### D1. 如何补齐「插件能力 → 下载子系统」的通路

- 请求: 让插件贡献的候选源被 resolver 通用拾取，且此后新增同能力插件不需要改 hub Rust。
- 设计锚点: `docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md`、`docs/design/decisions/aria2-backend-and-cdn-accel-2026-11-14.md`

**A. resolver 专用聚合（v1，已否定）**
- 涉及: `download-engine/crates/orig-daemon/src/routes.rs`（新增专用函数 + `ResolverSource` 映射）
- 量化: 本次 1 处 hub 改动；此后每加一个能力 ≈ 1 处 hub 改动 + 1 套专用结构体
- 回归风险: 能力名与插件形态写死在 hub，注册表 `provides` 继续是死字段
- 后果: 反模式固化，与用户方向直接冲突

**B. 通用能力 / Hook 消费层（采纳）**
- 涉及: `download-engine/crates/orig-daemon/src/plugins.rs`（新增 `capabilities(cap)`）、`routes.rs:1520-1549`（改为通用消费）
- 量化: **一次性 2 处** hub 改动；此后每加同能力插件 **0 处** hub 改动
- 回归风险: 必须保证「无插件 / 未知能力」时 builtin 路径与现有 `/api/config/resolver` 形状不变（BUG-991/992 回归面）
- 后果: `provides` 从死字段变为真契约；CDN 加速只是第一个落地实例

**C. 不做 / 维持现状（builtin 硬编码）**
- 涉及: 无
- 量化: 0 处改动
- 回归风险: 无
- 后果: `config.rs:88` 的「插件优先」注释继续是空头承诺；`daemon.ts` 预留的 `from:'plugin'` 永远不出现

**已裁定**: B（用户 2026-11-14，§4）

---

## 4. 裁定（架构）

> **hub 只建一次通用能力消费层（一次性、能力无关）；插件按通用契约声明 `provides` + 数据 / Hook；同类（同能力）插件后续零 hub 改动。**

三条不变量：

1. **hub 通用层能力无关**：`capabilities(cap: &str)` 只按 `provides` 收集贡献，代码里**不出现任何具体插件 id，也不出现写死的能力名常量**——能力名由消费子系统以参数传入（如 `registry.capabilities("resolver")`，此处 `"resolver"` 是参数值，不是 hub 的分支判断）。
2. **能力 schema 归消费子系统**：hub 只做通用收集 + 校验 + 命名空间，不解释 `sources[]` 的字段含义。
3. **只有「定义新扩展点」才需 hub 工作**（正当的一次性投入）；「加同能力插件」= 丢一个插件包，零 hub 改动。

CDN 加速插件是这个模型的**第一个落地实例**，不是模型本身；`aria2-backend-and-cdn-accel-2026-11-14.md §3.3` 的具名插件口径（`github-accel` / `cdn-edge`）与之互斥，按 T06 追加勘误节（正文不改写、不动其 `decided` 状态）。

---

## 5. 通用能力 / Hook 模型（契约）

### 5.1 插件侧（通用，无 Rust）

包结构（约定，非 hub 定制）：

```
<plugin>/
  plugin.toml                    # PluginManifest：id / label / version / kind / provides / proxy_support
  capabilities/
    <cap>.json                  # 该插件为 <cap> 能力提供的数据；CDN 实例即 resolver.json
  ui/settings.json              # 可选：声明式设置描述符（本版未落，见 §6.4）
  README.md
```

- `plugin.toml` 只声明 `provides = ["resolver"]`（能力名），**不携带任何 resolver 专属逻辑**。文件名与格式跟随 hub 唯一解包契约（`plugins.rs:388` 只认 `plugin.toml`），不引入 JSON 清单或 hub 改动。
- `capabilities/<cap>.json` 契约（层 1 声明式能力数据）：

| 字段 | 类型 | 消费者 | 说明 |
|---|---|---|---|
| `version` | int，缺省 `1` | hub 通用层 | 能力 schema 版本；未知版本优雅忽略，不报错崩 |
| `sources[]` | array | 消费子系统（resolver） | 该能力的贡献项 |
| `sources[].id` | string | hub 通用层 | 命名空间后成为 `<plugin-id>:<id>`，跨插件不碰撞 |
| `sources[].label` | string | 消费子系统 | 展示文案唯一来源 |
| `sources[].prefix` | string | 消费子系统 | 映射进 `MirrorSource.mirror_prefixes` / `derive_candidates` |
| `sources[].health_path` | string，**可选、本版预留** | T02 通用层定义 | 独立健康锚点；当前 `probe_candidates` 用候选 URL 的 `Range` 探测，故本字段**本版不进执行路径** |

- **插件数据里不放 `from`**：`sources[].from` 由 hub 通用层填充（`'plugin'`），不让插件伪造来源（`daemon.ts:290` 已预留该值）。
- **CDN 源（静态前缀 + 锚点）属层 1**：全数据驱动、零插件代码执行、最安全。

### 5.2 hub 侧通用层（一次性、能力无关）

- `plugins.rs`：`PluginRegistry::capabilities(cap: &str) -> serde_json::Value` —— 对每个 `provides.contains(cap)` 且 `enabled` 的注册插件，读 `<插件目录>/capabilities/<cap>.json` 并合并；**不认识任何具体插件**。
- `routes.rs::resolver_config_value`：不再特化 resolver，改为 `registry.capabilities("resolver").sources` 合并 builtin `mirror_prefixes`；`"resolver"` 是**能力名参数**。
- `resolver.rs::effective_mirror_source` 已支持按 `accel_sources` 子集限定（BUG-992 已落地），插件源一并纳入（多选 = 限定候选集，非并发 N 路）。
- **生命周期无重启**：安装 / 卸载 / 启用停用必须动态刷新能力缓存（注册表变更 → 缓存失效），**不能改 hub**。
- **缓存失效**：resolver 改写缓存按「当前源集合」做键，插件变动后不命中旧缓存。
- **向后兼容**：对未提供该能力的插件返回空；无插件时 `/api/config/resolver` 形状与现在逐字一致（F4 单测不回归）。
- **安全**：层 1 零执行面；层 2 可执行 Hook（`service` 型 / `entry` 的 `script`/`binary`）需签名 / 校验和 + 允许名单 + 沙箱 + 超时，与 remote 拉取闸门同族，本版不开。

### 5.3 两层 Hook

| 层 | 形态 | 何时用 | 本版 |
|---|---|---|---|
| 层 1 | 声明式能力数据 `capabilities/<cap>.json` | 静态清单 / 配置贡献（CDN 源） | ✅ 采用 |
| 层 2 | 可执行 Hook（`PluginService` 仅本机回环 + 超时，`entry` 的 script/binary） | 声明式不够：实时查镜像 API、按地区算最优 | ⏸ 模型预留，不开工 |

两层共用同一份 `provides` 注册表，hub 代码不变。

### 5.4 能力 schema 归属（为什么这不算「改 hub」）

能力 schema（如 `id/label/prefix/health_path`）由**该能力的消费子系统拥有**：resolver 已知道如何把源映射成 `ResolverSource`。hub 只做通用收集 + 校验；加新插件不改 hub。**只有定义「新能力类型」才需 hub 工作**——那是定义新扩展点，属正当的一次性投入，不是反模式。

---

## 6. 脚手架对齐（本轮实际落地）

目标路径：`projects/orig-hub-cdn-accel`（与 orig-hub 同级，未跟踪目录，未来独立仓库）。

### 6.1 源数据通用化
新增 `capabilities/resolver.json`：顶层 `version: 1` + `sources[]`，字段契约见 §5.1。文件名按**能力名**索引（`resolver`），不再按插件用途命名——这是「通用契约」的实质：hub 用 `capabilities/<cap>.json` 拼接路径，不需要知道插件叫什么。

### 6.2 去掉特化路径
- `sources.default.json` 实体本就不存在；清掉 `README.md:15`、`:31`、`scripts/package.cjs:16` 三处残留引用。
- `package.cjs` 打包条目改为 `plugin.toml` / `capabilities` / `README.md`，**纳入 `capabilities/`**——否则数据文件即使存在也进不了 `.ohplug`（F10 的真实坑）。

### 6.3 额外修正：清单格式偏差（F9）
- **现象**：脚手架原为 `manifest.json`（JSON），而 `plugins.rs:377-397` 的 `read_manifest_from_zip` 只认 `plugin.toml`，`toml::from_str::<PluginManifest>`；照原样打包会得到 `422 "package has no plugin.toml"`，插件根本装不上，`capabilities/` 也就没有消费者——又是一次「有声明、没消费」。
- **处置（本轮已做，待用户确认保留）**：改为 `plugin.toml`（字段与 `PluginManifest` 逐字段对齐，`proxy_support = "none"` 与 `ProxySupport` 的 `rename_all="lowercase"` 一致），移除 `manifest.json`；**不改 hub**，符合「零 hub 改动」不变量。
- **范围说明**：用户括号里点名的是「源数据改 `capabilities/resolver.json` + 去掉 `sources.default.json`」；清单格式属于额外发现的偏差修正，**超出点名范围**，故单列待确认，一句话即可回退。
- **回退**：恢复 `manifest.json`（JSON，`id/label/version/kind/provides/proxy_support`）、删 `plugin.toml`、`package.cjs` 条目换回 `manifest.json`、README 文件表同步。若最终要让 hub 支持 JSON 清单，需先在 `plugins.rs` 加通用解析分支（这是「定义新扩展点」，一次性 hub 工作）；本轮不引入双清单（避免两个真源）。

### 6.4 `ui/settings.json` 未落地（如实标注）
`ui/` 为空目录。hub 的声明式 UI 描述符 schema 尚未在本轮对齐，故**不编造**该 JSON，且 `package.cjs` 暂不打包空 `ui/`（避免 `Compress-Archive` 对空目录的行为差异）。对齐后按 T04 加入。

### 6.5 安装后的真实状态（不夸大）
**当前 T02 未落地**：插件可打包，但 hub 通用消费层尚未实现，安装后 `/api/config/resolver` **仍只返回 builtin 源**，`from:'plugin'` 不会出现。只有 T02 完成后才按 §5.2 生效。原 README 承诺「安装后即出现 plugin 条目」与代码不符，本轮已改为如实表述。

### 6.6 打包实测（本轮验证，Windows）
`node scripts/package.cjs` 已跑通，产物 `cdn-accel.ohplug` 的 zip 条目恰为三项：`capabilities/resolver.json`、`plugin.toml`、`README.md`（均为顶层相对路径）。`plugin.toml` 命中 `plugins.rs:388` 的 `name == "plugin.toml"` 匹配规则，`PluginManifest` 必填字段 `id / label` 齐备，其余字段均有 `#[serde(default)]`，`proxy_support = "none"` 与 `ProxySupport` 的 `rename_all="lowercase"` 一致 ⇒ §8 判据 7 的正向侧成立。反向探针确认包内**不含** `manifest.json`、`sources.default.json`；脚手架全目录已无这两个文件名的残留引用。

过程中修掉 `package.cjs` 两处 Windows 打包缺陷（均是本轮改条目后暴露，非 hub 问题）：
- 多源用空格拼接 ⇒ PowerShell 解析成多个位置参数，报 `PositionalParameterNotFound`；改为逗号分隔的 PowerShell 数组 + 逐项单引号 + `-LiteralPath`。
- `Compress-Archive` 的 `-DestinationPath` 写 `.ohplug` ⇒ 报 `NotSupportedArchiveFileExtension`（PS 5.1 只认 `.zip`）；改为先落临时 `cdn-accel.zip` 再 `renameSync` 成 `.ohplug`，无临时文件残留。

Unix 分支仍依赖系统 `zip`（`zip -r -q`）；**本机 Git Bash 无 `zip` 可执行文件，该分支本轮未实测**，仅按与 Windows 产物等价的相对路径语义保留。四个脚手架文件均 LF、无 BOM。

---

## 7. 落地任务表

| 任务 | 内容 | 落点 | 状态 |
|---|---|---|---|
| T01 | 脚手架对齐通用契约（§6.1–6.3） | `projects/orig-hub-cdn-accel/` | ✅ 本轮完成 |
| T02 | **hub 一次性通用层**：`PluginRegistry::capabilities()` + `resolver_config_value` 通用消费 + 动态缓存失效 | `plugins.rs`、`routes.rs:1520-1549` | ⏳ 未开工（产品代码未动） |
| T03 | 契约漂移同步：`provides` 合法集统一为 4 值（含 `resolver`），并补运行时校验（当前代码无任何枚举约束） | `interfaces.md:144-145`、`routes.rs:1577`、`plugins.rs:50` | ⏳ 未开工（标准/产品代码，须单独授权） |
| T04 | 前端安装入口 + registry 联动；`ui/settings.json` schema 对齐 | `SettingsPanel.tsx`、`ui/` | ⏳ 未开工 |
| T05 | 验收脚本：装/卸 → 源出现/消失；第二个 CDN 插件 → 源合并；反向变异（见 §8） | `tauri-shell/verify/` | ⏳ 未开工 |
| T06 | `aria2-backend-and-cdn-accel-2026-11-14.md §3.3` 具名插件口径冲突 → 追加勘误节（正文不改写、不动 front-matter） | 该档文末 | ⏳ 未开工 |
| T07 | 立项 / 阶段标签：git-bug 988 实体（`.workbuddy/memory/2026-11-14.md:126` 记「已登记、stage:分析」，本档 v2 曾写「待立项」，口径待核） | git-bug | ⏳ 待用户起 webui |

---

## 8. 可反向证伪判据

1. 装/卸插件 → `/api/config/resolver` 的 `sources[]` 出现 / 消失 `from:'plugin'` 条目，**全程零 hub 改动**。
2. 再丢**第二个** `provides=["resolver"]` 插件 → 其源被通用层合并，且源 id 带各自插件命名空间（验证「同类插件零 hub 改动」）。
3. 反向变异 A：移除 `capabilities()` 的通用收集（改回只读 builtin）⇒ 判据 1/2 必红。
4. 反向变异 B：把 `capabilities/resolver.json` 改回 `sources.default.json` ⇒ 打包解包后通用层读不到 ⇒ 判据 1 必红。
5. 反向变异 C：把某个能力名硬编回 hub 通用层（如 `if cap == "resolver"` 分支）⇒ 加第二个能力的用例必红。
6. 回归兜底：卸载全部插件 ⇒ `/api/config/resolver` 形状与 `routes.rs:3563-3581` 单测逐字一致，`sources[0]["from"] == "builtin"`（不回归 BUG-991/992）。
7. 契约门禁：`plugin.toml` 缺失 ⇒ 安装返回 422（与 `plugins.rs:396` 一致），不出现「装上了但不生效」。

---

## 9. 红线

- 禁止 `provides.contains("<具体能力>")` 作为 **hub 通用层**的分支判断（能力名只能作参数传入）。
- 禁止为单个插件新增 hub 专用函数 / 专用结构体（v1 反模式）。
- 禁止层 2 可执行 Hook 无签名 / 校验和 / 沙箱 / 超时。
- 插件**只供清单，不改执行路径**（`resolver.rs:8-10`）；不为 resolver 引入 JS 运行时。
- 任何探测失败都回退直连、绝不阻断下载（BUG-806 牙齿）。
- 不改 `aria2-backend-and-cdn-accel-2026-11-14.md` 正文与 `decided` 状态；只按 T06 追加勘误节。
- `sources[].from` 只能由 hub 填充，插件数据不得声明。

---

## 10. 关联

- **缺陷**：BUG-988（本档主体）、BUG-991（共享 HTTP 策略，已落地）、BUG-992（弹窗选择块，已落地）、BUG-989（插件契约漂移，对应 T03）、BUG-806（回退直连牙齿）。
- **文档**：`aria2-backend-and-cdn-accel-2026-11-14.md §3.3/§7.4`（施工契约；§3.3 口径冲突见 T06）、`architecture/plugin-standalone-and-db-separation-2026-10-30.md §4.1–4.3`（`.ohplug` = zip + `plugin.toml`）、`docs/standards/interfaces.md §1.6`（`provides`，待 T03 同步）、`docs/design/INDEX.md §0`（插件域 `specs/feature-plugins.md` 仍 ❌ 待补）。
- **代码锚点**：`plugins.rs:38-70/189-348/377-397`、`routes.rs:1520-1549/3563-3581`、`config.rs:78-107`、`resolver.rs:8-10`、`http_resolve.rs:19-53`、`daemon.ts:278-313`。
- **插件项目**：`projects/orig-hub-cdn-accel`（本轮 T01）。

---

## 11. 开放项（每项自带现象 / 处置 / 请求，不写「留待后续讨论」）

1. **层 1 是否够 / 层 2 何时开工**
   - 现象：CDN 源是静态前缀，层 1 已覆盖；实时算最优源需要层 2。
   - 处置：层 2 模型已在 §5.3 定义，安全闸门（签名 + 沙箱 + 超时）为开工硬前置。
   - 请求：需要你点名才开工；不开工不影响 T02。
2. **能力数据落点**：`capabilities/<cap>.json` 文件 vs manifest 内联字段
   - 现象：v2 曾列为待拍板。
   - 处置：**本轮已裁定取前者**（零 `PluginManifest` schema 改动、脚手架已落地 §6.1）；后者需一次性加通用字段，收益不抵改动。
   - 请求：无需再拍板；若改用后者请明确，会连带改 T01/T02。
3. **remote 拉取闸门**
   - 现象：MVP 只走本地 `.ohplug` 安装（hub 已支持），远程市场需签名 / 校验和 + 允许名单。
   - 处置：闸门设计与层 2 安全闸门同族，T02 不含此项。
   - 请求：需要远程分发时点名，我出独立安全设计。
4. **插件仓库 git init / push**
   - 现象：`orig-hub-cdn-accel` 当前是外层 monorepo 下的未跟踪目录。
   - 处置：可独立 `git init` 并推 GitHub；不影响本轮文件契约。
   - 请求：需要时点名，我不擅自 init / push。
5. **T07 的 988 立项口径**
   - 现象：`.workbuddy/memory/2026-11-14.md:126` 记「988 已登记、stage:分析」，本档 v2 旧稿写「实体待立项」。
   - 处置：以 git-bug 为唯一事实来源；起 webui 后回读 988 实体再统一表述。
   - 请求：需你起 webui（agent 不擅起守护）。

---

## 12. 变更记录

| 日期 | 版本 | 改了什么 | 为什么 |
|---|---|---|---|
| 2026-11-14 | v1 | `resolver_sources_from_registry()` 专用聚合 | — |
| 2026-11-14 | v2 | 评审否定 v1；改为通用能力 / Hook 模型（原则层） | 每加一个插件就要改 hub Rust 的反模式 |
| 2026-11-14 | **本稿（重写）** | 补 front-matter 与 `decisions/` 全部必填项；保留 R1–R6 讨论演进；把通用层落到 §5 接口契约 + §7 任务表 + §8 反向证伪判据；脚手架按通用契约对齐（§6）；登记 F8/F9 契约漂移 | 用户裁定「重写设计文档」+「把脚手架对齐到通用契约」 |
| 2026-11-14 | 本稿补录（§6.6） | 打包实测通过；修 `package.cjs` 的 PowerShell 数组传参与 `.ohplug` 扩展名限制；记录 zip 条目、清单可识别性、反向探针与 Unix 分支未实测 | 「已修 + 证据」纪律；打包失败是本轮收尾的唯一阻塞项 |
