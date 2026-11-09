---
status: draft
author: 主理人（补标，未考据）
date: 2026-10-30
topic: governance
module: docs
decided-by: —
decided-at: —
landed-in: 无
superseded-by: —
---
# 插件独立化 / 安装标准 / 统一模板渲染 / 数据归属 —— 方案与处置（定稿）

- 状态: 已拍板（2026-10-30），交接实施
- 日期: 2026-10-30
- 关联: BUG-238（插件 epic）、BUG-521（type model）、BUG-358（注册表契约）、BUG-581（binary tool 安装器，与本档区分）、M-P0～M-P4（plugin-system-roadmap）、interfaces.md §1.6/§1.7。
- 参考实现: FluxDown v0.6.0（declarative host-rendered UI / manifest / 内容寻址包）、Motrix v2（capability 权限 / 两步安装 / settings schema）。

---

## 移交说明（给实施者，一两句话）

**按本档 §7 的优先级批次执行：第一批让 TG 变成「注册表里的一个插件」（删探库 → 注册表化 → 去 `tg:` 硬编码），第二批做「新插件装上即用、前端零改动」（模板渲染 + 安装标准），每阶段以 §8 判据验收；唯一不可省的前端改动是 §3.4 的动态导航 + `TemplateRenderer` 一次性改造。**

交付纪律：改动完成走 `bash scripts/deliver.sh`（前端-only 不加 `--engine`），`python scripts/check-delivery.py` 必须 PASS 才算交付；不 push。

---

## 0. 结论

1. **「统一模板渲染」好做**，而且是四条路里成本最低、最安全的一条：插件只出**声明式 JSON 模板**，宿主一套 `TemplateRenderer` 渲染（admin 表数据统一化同构），**前端代码零改动**。
2. **「为什么探测 TG 的库」——逻辑确实错**。根因不是路径，是**归属倒置**：daemon 用插件的数据文件存在性决定 daemon 自己的数据目录。正确做法：daemon 数据目录无条件自持；插件就绪由**插件自己的接口自报**，daemon 永不读/探插件数据。
3. **「插件是独立 APP，为什么混入」——对**。当前有 4 处把插件编进宿主代码（编译期注册表、`tg:` 硬编码、探库选目录、前端固定 tg 域）。本档的目标就是把插件从「代码」降为「配置 + 进程」，宿主只认契约。
4. **不引入 QuickJS/iframe**：前端编译期内嵌，插件 JS 要被沙箱解释器执行（FluxDown 走的就是 QuickJS），成本与安全面都大；orig-hub 选 **JSON 模板 + 宿主渲染**，零沙箱、跨端天然一致。

---

## 1. 拍板记录（2026-10-30，逐条定稿）

| # | 议题 | 定稿 | 说明 |
|---|---|---|---|
| D1 | 插件发现 | **A：统一 `<app_data_dir>/plugins/` 路径 + 注册表配置文件，不扫盘** | daemon 只读注册表文件，不遍历目录；安装=写注册表 + 落目录 |
| D2 | 前端形态 | **A：统一插件模板渲染（声明式 JSON → 宿主渲染），前端零改动** | 与「统一插件模板」同义，不冲突（见 §3） |
| D3 | 数据/DB | **A：拆 `app_data_dir()` / `plugin_data_dir(id)`；daemon 不探测插件数据，就绪由插件自报** | 归属边界优先于目录搬家（见 §5） |
| D4 | 安装器 | **A：独立插件安装器，参考 FluxDown + Motrix** | 与 BUG-581（工具下载器）语义分开（见 §4.4） |

---

## 2. 三点纠偏（回答用户提问）

### 2.1 「为什么探测 TG 的库？逻辑有问题」——根因是归属倒置

**错误写法（我上一版）**：把重心放在「把 `tg/store.db` 搬到 `plugins/tg/data/`」，把搬目录当成了 DB 分离。

**真实缺陷（代码实证）**：
- `orig-daemon/src/state.rs:1216 tg_data_dir()`：在 `%APPDATA%/com.origadmin.orighub` 与 `%LOCALAPPDATA%/OrigHub` 两个候选里，**用 `tg/store.db` 是否存在来选目录**（`:1235` 同类判断）。
- 即：**daemon 自己的数据目录，由插件的数据文件决定**。TG 一剥走，daemon 选目录就直接错。

**正确原则（数据归属 = 谁产生谁拥有）**：
- daemon 拥有 `engine_tasks.db` 与 `app_data_dir()`，**无条件**，不探测任何插件文件；
- 插件拥有自己的全部数据（DB / 会话 / 配置），**自己打开、自己判断就绪**；
- daemon 需要知道插件「能不能用」时，只读插件 `/api/plugin/health`（或 service 型 `/api/tg/session`）自报的 `SourceHealth{available,…}`，**不看文件、不读库**。

**结论**：TG 的数据在插件之外确实不需要——daemon 现有的 TG 相关行为只有「HTTP 代理 + 把数据目录路径注入子进程」，`store.db` 的存在性探测是唯一越界处，删掉即可，不丢任何能力。

### 2.2 「插件是独立 APP，为什么混入」——混入点清单

| 混入点 | 位置 | 性质 |
|---|---|---|
| 插件身份编进 daemon 代码 | `routes.rs:1144 const PLUGINS` | 编译期 const，装新插件要改 Rust 重编译 |
| daemon 认识插件名 | `collect()` / `tg_control()` / `source_health()` / `tg_supervise()` 四处 `tg:` 硬编码 | 换成第二个插件要复制这四处 |
| daemon 用插件数据决定自身路径 | `state.rs:1216/1235` 探 `tg/store.db` | 归属倒置 |
| 前端认识插件 | `nav/index.ts:22` 固定 `tg` 域 + `MainLayout` 静态挂 `TgPanel` | 插件页面写死在前端 |

**去混入后的边界**：
- 插件 = 独立进程（bin）+ 独立 `plugin.toml`（能力声明）+ 独立 data 目录 + 独立就绪判定；
- daemon = 注册表（读配置）、生命周期（spawn/health/restart）、代理（`/api/plugin/:id/*`）、聚合（activity）——**不读插件数据、不写插件名分支**；
- 前端 = 动态 TAB（来自注册表）+ 模板渲染（来自插件 JSON）——**不认识任何具体插件**。

### 2.3 「统一模板好做不好做」——好做，见 §3

---

## 3. 统一模板渲染（D2 落地，回答「好做不好做」）

### 3.1 你描述的流程 = 标准四步

```
插件 enabled → 注册表出现 TAB 项 → 点 TAB → GET /api/plugin/:id/ui/{page}
            → 返回 JSON 模板 → 宿主 TemplateRenderer 渲染（表格/详情/表单/看板）
```

### 3.2 为什么好做

- 壳前端已有完整组件库（Tailwind + Radix/shadcn），`TemplateRenderer` 只是**类型 → 现有组件**的映射，不新建视觉体系；
- 「admin 表数据渲染统一化」本质就是 schema 驱动表格，业界成熟（ProTable / Ant Design Table 的 `columns + dataSource + actions` 同构）；
- 不需要插件 JS 运行时（省掉 QuickJS 沙箱、SSRF、熔断那一整套），安全面最小。

### 3.3 模板 Schema（最小集）

```jsonc
{
  "id": "main",
  "title": "Telegram",
  "layout": "table",                       // table | detail | form | dashboard
  "dataSource": { "path": "/api/plugin/tg/tasks", "pagination": true },
  "columns": [
    { "key": "name",   "label": "名称", "type": "text" },
    { "key": "status", "label": "状态", "type": "badge" },
    { "key": "progress", "label": "进度", "type": "progress" },
    { "key": "size",   "label": "大小", "type": "bytes" }
  ],
  "actions": [
    { "id": "retry", "label": "重试", "method": "POST",
      "path": "/api/plugin/tg/control", "body": { "native_id": "$row.id", "action": "retry" } }
  ],
  "settings": { "schema": "ui/settings.json" }   // 可选：设置页签，同 schema 渲染
}
```

**四个内置布局渲染器**（同一份 schema 驱动）：
- `table`（列表/表格 + 行动作，admin 同构）
- `detail`（键值详情 + 分组）
- `form`（设置/提交表单，字段类型 text/password/select/toggle/number）
- `dashboard`（卡片/tiles + 统计 + 进度）

**约束（保证前端零改动仍安全）**：
- `dataSource.path` / `actions.path` 只允许 `/api/plugin/:id/*`（daemon 代理），不暴露任意 URL；
- 组件白名单固定（title/badge/progress/callout/table/form/markdown/code/list/link/button），**不接受可执行 JS**；
- 超出白名单的展示需求 → 走 `markdown`/`code` 兜底，或后续另批 iframe 降级（非本期）。

**寻址契约（BUG-855 补定，2026-11-09）**：上面那条「daemon 代理」原先没写**转发到哪**，
于是路由一直是空的（插件页能渲染、数据恒 404）。现定为：

```toml
# plugins/<id>/plugin.toml
[service]
base_url = "http://127.0.0.1:19801"   # 只允许回环；不带路径/查询/userinfo
timeout_ms = 5000                      # 1..120000，默认 5000
```

- 无 `[service]` = 该插件**不提供数据服务**（`library` / `binary` 型常态）：
  其声明式页面不得声明 `dataSource`，或由宿主侧数据回答；请求该前缀回 **501 + 原因**。
- daemon 侧 `ANY /api/plugin/:id/*rest` 透传方法/查询/请求体/content-type；
  失败一律直出原因：未注册 404 / 停用 409 / 非回环 500 / 连不上 502 / 超时 504。
- **只允许回环**是硬约束（与 §「远程 URL 默认禁」同族）：daemon 是本地编排进程，
  代理到外网等于在这个端口上开 SSRF 面；装包时即校验（422 带原因），手改 toml 也拦得住。

### 3.4 动态导航（前端唯一改动，一次性）

- `nav/index.ts` 的 `ViewId` 放宽为 `string`，内置域保留常量，插件域用 `plugin:<id>`；
- 侧栏 = 内置项 ∪ 注册表里 `enabled=true` 且 `ui.nav` 存在的插件项（按 `order`）；
- `MainLayout` 增加一个兜底分支 `<PluginPage pluginId pageId />`，渲染 `TemplateRenderer`；
- **这是一次性的前端改造，之后新增插件 `git diff = 0`**。

---

## 4. 插件包与安装标准（D1 + D4）

### 4.1 统一路径 + 注册表配置（不扫盘）

```
<app_data_dir>/plugins/
├── plugins.toml                 # 唯一注册表（daemon 只读它，不遍历目录）
├── tg/
│   ├── plugin.toml              # 清单（身份/能力/UI 声明）
│   ├── bin/orig-tg.exe
│   └── data/                    # 运行时数据（插件自己开）
└── <other>/...
```

`plugins.toml`（注册表 = 已安装集合 + 启停状态，**不含能力声明**）：

```toml
[[plugin]]
id = "tg"
path = "tg"            # 相对 plugins/ 的目录名
version = "0.3.0"
enabled = true
sha256 = "…"           # 安装包内容哈希（来源可核）

[[plugin]]
id = "ffmpeg"
path = "ffmpeg"
version = "7.1"
enabled = true
```

**纪律**：
- daemon 启动只读 `plugins.toml`，按 `path` 读对应 `plugin.toml`；**不遍历 `plugins/` 目录**（用户裁定：不扫盘）；
- 内置首方插件（tg/ffmpeg/yt-dlp）首次启动 **seed** 进 `plugins/` + 注册表，此后与第三方插件同一机制，不再有编译期特权；
- 注册表是唯一真相源；目录里存在但注册表没有的，视为未安装（不自动发现）。

### 4.2 清单 `plugin.toml`

```toml
id = "tg"
label = "Telegram"
version = "0.3.0"
kind = "service"                         # service | binary | library | script（interfaces §1.7）
provides = ["tasks", "health", "control"]# interfaces §1.6

[entry]                                  # kind=service/binary
type = "exe"
path = "bin/orig-tg.exe"
args = ["--port", "{port}", "--data", "{data_dir}"]
health = { path = "/api/tg/session", timeout_ms = 3000 }
port = { mode = "fallback", preferred = 19787 }

[ui]
nav = { icon = "telegram", order = 30, label = "Telegram" }

[[ui.pages]]
id = "main"
title = "Telegram"
template = "ui/main.json"                # 声明式模板（§3.3）
```

### 4.3 安装 / 卸载 / 更新

| 动作 | 端点 | 流程 |
|---|---|---|
| 安装 | `POST /api/plugins/install`（本地包 `.ohplug`） | 校验清单 + id 合法 + sha256 → 解压到 `plugins/<id>/` → **追加注册表**（默认 `enabled=false`）→ 待授权 |
| 启用 | `PUT /api/plugins/:id/enabled`（既有） | 首启用授权（能力清单）→ spawn → 探活 |
| 卸载 | `DELETE /api/plugins/:id` | 停进程 → **删注册表项** → 删 `plugin.toml`+`bin/` → `data/` 询问保留 |
| 更新 | `POST /api/plugins/:id/update` | 校验新包 → 停 → 替换 → 更新注册表 version/sha → 重启；新增权限重问 |

**包格式**：`.ohplug` = zip（`plugin.toml` + `bin/` + `ui/*.json`），整包 sha256 内容寻址（FluxDown `.fxplug` 同构）；仅本地导入 + 来源/哈希展示（S3 已定），远程市场默认禁。

### 4.4 与 BUG-581 的边界

- BUG-581 的 `installer.rs` = **binary tool 下载器**（ffmpeg/yt-dlp 从分发源拉 exe）；
- 本档 = **插件包装器**（校验 + 落目录 + 注册表 + 授权）；
- 两者复用「安装态机（idle/downloading/extracting/verifying/done/error）」但不合并，语义分开。

---

## 5. 数据归属与 DB 分离（D3）

### 5.1 归属表

| 数据 | 归属 | 位置 | daemon 可否读 |
|---|---|---|---|
| daemon 任务库 | daemon | `<app_data_dir>/engine_tasks.db` | 是（自己的） |
| 插件数据（store.db/会话/配置） | **插件** | `<app_data_dir>/plugins/<id>/data/` | **否**（永不打开、永不探测） |
| 媒体库根 | 下载域（派生） | `<下载根>/.orighub/library` | 不受本档影响（BUG-323 规则） |

### 5.2 改动清单

| 现症 | 改动 |
|---|---|
| `state.rs:1216 tg_data_dir()` 探 `tg/store.db` 选目录 | 新增 `app_data_dir()`（**无条件**，不探测任何插件文件）；`tg_data_dir()` 降级为 `plugin_data_dir("tg")` 或删除 |
| `state.rs:1235 c.join("tg").join("store.db").exists()` | **删除**（归属倒置的根因） |
| `TaskStore::open(tg_data_dir())` | 改 `TaskStore::open(app_data_dir())` |
| daemon 计算 tg 的 db/session 路径并 env 注入 | 改为注入 `plugin_data_dir("tg")` 根（`ORIG_PLUGIN_DATA`）；插件内部自己布局（`store.db`/`session.session`/`config.json`） |
| 迁移 | `<app_data_dir>/tg/*` → `<app_data_dir>/plugins/tg/data/*`；幂等、备份、失败不删源、可回滚 |

### 5.3 就绪判定（替代探库）

- 插件自检（配置可读、会话存在、DB 可打开）→ 通过 `/api/plugin/health` 返回 `SourceHealth{available, reason}`；
- daemon 聚合只看 health（`activity.rs` 五铁律⑤：不可达 ⇒ `available=false`，聚合端点恒 200）；
- **不引入任何「daemon 检查插件文件」的旁路**。

---

## 6. 参考实现（FluxDown / Motrix 对照）

| 维度 | FluxDown v0.6.0 | Motrix v2 | orig-hub 采纳 |
|---|---|---|---|
| 清单 | `manifest.json` | `motrix-plugin.json` | `plugin.toml`（Rust serde 原生） |
| 包 | `.fxplug`（zip，sha256 整包） | `.moext`（zip） | `.ohplug`（zip + sha256） |
| 发现 | registry 扫 plugins + builtin | registry 扫 plugins + builtin | **注册表配置文件，不扫盘**（用户裁定） |
| 安装 | 检查 → 同意 → 装 | 检查 → 同意 → 装（两步） | 校验 → 默认停用 → 授权启用（两步） |
| 权限 | 基础面 + 逐项授权 + 风险三档 | required/optional capabilities + 主机访问范围 | service/bin 首方受信；script 型按 M-P4/S2 逐项授权 |
| UI | **JSX 由 QuickJS 执行，产出组件树交宿主渲染**（标题/徽标/进度/callout/表格/表单/Markdown/代码块） | settings schema 由宿主渲染 | **JSON 模板交宿主渲染**（不引入 QuickJS，见 §0.4） |
| 设置 | manifest `settings` 声明式字段 | configuration schema | `ui/settings.json` 同 schema 渲染 |
| 安全 | QuickJS 沙箱/预算/熔断/SSRF/fail-closed | QuickJS in Node Worker + capability bridge | 进程隔离（service/bin）；script 型后置 |
| 市场 | GitHub 版本化 JSON 索引，多镜像 | 官方 registry + GitHub/URL/本地 | 仅本地导入（S3），市场远期 |

**关键取舍**：FluxDown 能做「JSX 插件界面」是因为它自带 QuickJS 运行时；orig-hub 不必付这个成本——**JSON 模板 + 宿主渲染**即可覆盖 TG/下载类插件的展示需求，且天然跨 APP/WEB/API 多端一致。

---

## 7. 工作分解与优先级

### 7.1 优先级批次（交付顺序）

| 批次 | 目标 | 含阶段 | 完成标志 |
|---|---|---|---|
| **第一批（P0，立即）** | TG 从「代码里的特例」变成「注册表里的一个插件」 | P4 → P1 → P5 | `grep '"tg:'` 零命中；删掉 `tg/` 目录后 daemon 正常起；TG 仍可用 |
| **第二批（P1，核心）** | 新插件装上即用、前端零改动 | P3 → P2 | 前端 `git diff=0` 下新插件出 TAB + 出页面；装/卸/更全链路 |
| **第三批（P2，收尾）** | 演练验证 | P6 | 试验桩 BB 插件跑通；TG 剥离演练通过 |

**为什么这个顺序**：P4 是唯一的具体缺陷（归属倒置），小改动、不依赖他人，先做立消风险；P1 是 P2/P3/P5 的共同地基，必须紧随；P5 与 P1 同批做，回归面一致；P3 是用户核心诉求（零改动扩展）但依赖 P1，排第二批；P2 与 P3 同批（装上才能用）。

### 7.2 阶段明细

| 阶段 | 优先级 | 内容 | 判据 | 依赖 |
|---|---|---|---|---|
| P4 数据归属 | **P0** | `app_data_dir()`/`plugin_data_dir(id)`；删探库；TG 目录迁移 | TG 剥走后 daemon 目录正确；存量一致 | 无 |
| P1 注册表与清单 | **P0** | `plugins.toml` + `plugin.toml` schema；daemon 改读注册表（不扫盘）；内置插件 seed | 改注册表即改插件集，不改 Rust | 无 |
| P5 去硬编码/端口 | **P0** | `collect/control/health/supervise` 按 `provides` 路由；tg 端口顺延兜底 | `grep '"tg:'` 零命中 | P1 |
| P3 模板渲染 | **P1** | `TemplateRenderer` + 4 布局 + 动态导航 + `/api/plugin/:id/ui/{page}` 代理 | 前端 `git diff=0` 下新插件出 TAB + 出页面 | P1 |
| P2 安装标准 | **P1** | install/uninstall/update + `.ohplug` 校验 + 默认停用/授权 | 装/卸/更全链路，重装幂等 | P1 |
| P6 演练 | **P2** | 试验桩 BB 插件 + TG 剥离演练 | M-P3 判据 + 前端零改动判据 | P1–P5 |

### 7.3 每个阶段的完成定义（Definition of Done）

1. 代码改动 + 对应 verify 脚本（新增脚本入 `tauri-shell/verify/MANIFEST.md`）；
2. `bash scripts/deliver.sh` 通过（引擎改动加 `--engine`）；
3. `python scripts/check-delivery.py` PASS（bin 产物已刷新）；
4. 按 §8 判据取证，回填 BUG 档 `## 验收证据`（含 commit hash）；
5. 英文 commit message，不 push。

---

## 8. 验收判据（非恒绿）

1. **不扫盘**：删掉 `plugins/` 下某目录但保留注册表项 → 该插件报「缺失」而非静默消失；删注册表项但保留目录 → 视为未安装。
2. **零改动**：新增插件后前端 `git diff --stat` = 0，侧栏出现 TAB、页面可渲染、数据经 daemon 代理。
3. **归属**：`grep -rn "store.db" download-engine/crates/orig-daemon/src` 不再出现「探测插件库」用法；daemon 源码无 `Store::open(plugin_data_dir(...))`。
4. **自报就绪**：把插件进程杀掉 → `sources` 里 `available=false`（而非 daemon 报错）；插件恢复 → 自动回 `available=true`。
5. **反证**：装回一处 `tg:` 硬编码 / 一处探库 → 判据 3 必须 FAIL（禁恒绿）。
