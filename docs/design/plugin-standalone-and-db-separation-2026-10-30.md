# 插件独立化 / 插件安装标准 / DB 分离 —— 方案与处置

- 状态: 待拍板（设计定稿候选）
- 日期: 2026-10-30
- 触发: 用户提出「接口分离是一点，还有数据库分离，准备把 TG 插件完全剥离开，要做些什么？插件安装需要标准，相当于插件是单独的项目，后端是 bin，前端采用通用标准方式，所有插件同一套，前端不需要改任何就能支持扩展，规避单页前端扩展问题。」
- 关联: BUG-238（插件化 epic）、BUG-521（type model）、BUG-358（插件注册表契约）、BUG-581（binary tool 安装器，与本档区分）、M-P0～M-P4（plugin-system-roadmap）、interfaces.md §1.6/§1.7。

---

## 0. 结论先给

1. **方向正确且已有地基**：`PluginSpec{id,label,kind,provides}` + `PLUGINS` 注册表 + `/api/plugins/:id/{enabled,restart}` + `/api/config.plugins[]` + 前端按 `id` 泛化（BUG-358）已存在；interfaces §1.6（pull/push）、§1.7（四 kind）已定契约。
2. **还差三块才能达到「插件是独立项目、装上即用、前端零改动」**：
   - 注册表是**编译期 `const PLUGINS`**（`routes.rs:1144`）→ 装新插件必须改 Rust 重编译；
   - **无插件包/清单标准**（无 `plugin.toml`、无磁盘发现、无安装/卸载端点）；
   - **前端导航是封闭枚举**（`nav/index.ts:22` 固定 `files|download|tg|share|settings`）+ MainLayout 静态挂组件 + **无声明式渲染器** → 插件无法自带页面。
3. **DB 物理已分，但语义耦合**：daemon 自有 `engine_tasks.db` 在 `<data_dir>/`，TG 在 `<data_dir>/tg/store.db`；错在 `tg_data_dir()`（`state.rs:1216`）**靠探测 `tg/store.db` 存在性来选数据目录**——TG 剥走后 daemon 数据目录会选错。
4. **硬约束（决定前端标准形态）**：壳前端编译期内嵌（`tauri.conf.json frontendDist=../dist`），插件自带 JS/HTML/DOM 在「前端零改动」下**不可能生效**。所以「通用前端标准」唯一可行形态 = **声明式 UI schema（插件出 JSON，宿主通用渲染器渲染）**，即 M-P4/S1 已拍板的 FluxDown 同构；iframe 仅在未来「必须真实 DOM」时降级启用，届时另批。

---

## 1. 现状盘点（已有什么，避免重复造）

| 能力 | 位置 | 状态 |
|---|---|---|
| 插件注册表 | `orig-daemon/src/routes.rs:1129` `PluginSpec`，`:1144` `PLUGINS` | 存在，但**编译期 const** |
| 插件启停/重启 | `/api/plugins/:id/enabled`、`/api/plugins/:id/restart`（routes.rs:2010） | 存在 |
| 插件态下发前端 | `/api/config.plugins[]`（id/label/enabled/kind） | 存在，前端按 id 泛化（BUG-358） |
| 数据供给契约 | interfaces.md §1.6 pull（`/api/plugin/{tasks,health,control}`）/ push（`/api/plugins/:id/push`） | 已定契约，M-P1 待落地 |
| 四类型模型 | interfaces.md §1.7 `service/binary/library/script` | 已定 |
| TG 监督自愈 | `tg_supervise`（daemon） | 存在，硬编码 tg（M-P1 待泛化） |
| binary tool 安装 | `orig-tg/src/installer.rs`（ffmpeg/yt-dlp） | 存在（**这是「工具」安装，不是「插件」安装**） |
| daemon 自有 DB | `task_store.rs` → `<data_dir>/engine_tasks.db` | 存在 |
| TG 自有 DB | `<data_dir>/tg/store.db`、`session.session`、`config.json` | 存在，路径由 daemon 经 env 传给 tg |
| 前端导航 | `nav/index.ts:22` 固定 5 域枚举 + MainLayout 静态挂组件 | **静态，是零改动障碍** |
| 声明式渲染器 | 无 | **缺失** |

---

## 2. 插件包与清单标准（新增，核心）

### 2.1 插件项目形态（用户要的「单独项目」）

一个插件 = 一个独立项目/仓库，构建产物固定为：

```
plugins/<id>/
├── plugin.toml          # 清单（唯一权威声明，daemon 只读它）
├── bin/
│   └── <entry>.exe      # 后端 bin（kind=service/binary 必填；library 为 .dll）
└── data/                # 运行时数据目录（首次启用时创建，卸载默认保留）
    ├── store.db         # 插件自有 DB（插件自己开，daemon 不读）
    └── ...
```

> `data/` 是**运行时生成**，不随包分发；分发物只含 `plugin.toml + bin/`（+ 可选 `assets/`）。

### 2.2 清单 `plugin.toml`（Schema 草案，字段即契约）

```toml
id = "tg"                     # 稳定标识，全局唯一，前端按它取
label = "Telegram"            # 展示名（界面文案唯一来源）
version = "0.3.0"
kind = "service"              # service | binary | library | script（interfaces §1.7）
provides = ["tasks", "health", "control"]   # interfaces §1.6

# --- 后端启动（kind=service）---
[entry]
type = "exe"                  # exe | dll | script
path = "bin/orig-tg.exe"
args = ["--port", "{port}"]   # {port} / {data_dir} 由 daemon 注入
health = { path = "/api/tg/session", timeout_ms = 3000, interval_ms = 2000 }
port = { mode = "fallback", preferred = 19787 }   # 无兜底→改顺延，见 §5.3

# --- 数据供给（pull 端点由插件实现，daemon 代理）---
[provides.tasks]
path = "/api/plugin/tasks"

# --- 前端声明式 UI（宿主通用渲染器消费，见 §3）---
[ui]
nav = { icon = "telegram", order = 30, label_key = "plugin.tg.label" }

[[ui.pages]]
id = "main"
title = "Telegram"
schema = "ui/main.json"       # 页面组件树（声明式，非可执行 JS）
```

**字段纪律**：
- `id` 一旦发布不可改（DB 目录、插件行 `kind` 都按它绑定）。
- `kind` 决定装载方式（§1.7 表），未知 kind 拒绝启用并回 `{error}`（M-P1 已定）。
- `ui.*` 只允许**声明式 JSON**（组件树），**不允许**可执行 JS/DOM——这是前端零改动的前提（见 §3.1）。
- 权限（script 型）按 M-P4/S2 的「基础面 + 逐项授权」写入清单，装上默认停用。

### 2.3 安装 / 卸载 / 更新（标准流程）

| 动作 | 端点 | 流程 |
|---|---|---|
| 安装 | `POST /api/plugins/install`（body=本地包路径或上传 zip） | 解压到临时→校验 `plugin.toml` + `id` 合法性 + 文件哈希→落 `plugins/<id>/`→登记注册表（**默认 `enabled=false`**）→返回待授权 |
| 授权启用 | `PUT /api/plugins/:id/enabled`（既有） | 首次启用弹权限清单（S2），用户确认→spawn→探活 |
| 卸载 | `DELETE /api/plugins/:id` | 停进程→反注册→删 `bin/` + `plugin.toml`→`data/` 询问保留/删除 |
| 更新 | `POST /api/plugins/:id/update` | 校验新版本→停→换 `bin/`→迁移（如需要）→重启→权限新增重问（S2） |

**信任模型（沿用 S3 已拍板）**：仅本地导入 + 来源/哈希展示；远程市场默认禁。**与 BUG-581 区分**：BUG-581 的 installer 是「binary tool（ffmpeg/yt-dlp）下载器」，本档是「插件包安装器」，两者不合并、复用安装态机但语义分开。

### 2.4 daemon 运行时发现（替换编译期 const）

- `PLUGINS` 由「**内置静态表 ∪ `plugins/` 目录扫描**」合并而成；内置表保留 TG/ffmpeg/yt-dlp 作为随应用分发的第一方插件（迁移期），第三方插件走磁盘。
- 扫描时机：启动时 + `POST /api/plugins/reload`（安装/卸载后触发）。
- 注册表结构体从 `&'static str` 改为拥有所有权的 `String`（磁盘来源无法 `'static`）；编译期 const 仅作为种子。
- **验收判据（沿用 M-P3）**：装一个新插件只放 `plugins/<id>/`，不改任何 Rust/前端代码，`/api/plugins` 自动出现、前端导航自动出现、页面可渲染。

---

## 3. 前端通用标准（零改动扩展，核心）

### 3.1 硬约束（必须先接受）

壳前端编译期内嵌（`frontendDist=../dist`）。**插件无法向前端注入可执行代码**（无 plugin JS/DOM 加载通道，且不应开）。因此：

- ✅ 允许：插件提供**声明式组件树 JSON**（标题/徽标/进度条/callout/表格/表单/Markdown/代码块…），由宿主通用渲染器渲染。
- ❌ 禁止：插件自带 React 组件 / HTML / iframe 注入（除非未来另批 iframe 降级方案）。

> 这不是限制，是「前端零改动」的唯一实现路径：只有数据化 UI 才能在编译期固定的前端里被通用渲染。

### 3.2 两块改造

**① 动态导航（替换固定枚举）**
- 现状：`nav/index.ts:22` `ViewId = 'files'|'download'|'tg'|'share'|'settings'`，MainLayout 静态 `switch` 挂组件。
- 改造：`ViewId` 放宽为 `string`（内置域保留常量，插件域用 `plugin:<id>`）；侧栏项 = 内置项 ∪ `plugins[].ui.nav`（按 `order` 排序）；`MainLayout` 增加 `<PluginPage pluginId=… pageId=… />` 兜底分支，从注册表取 schema 渲染。
- 纪律：主 NAVI 数量标准化（BUG-314）不破——插件项归「插件」分组下，不混入下载/文件树。

**② 声明式渲染器（新增 `components/plugin/PluginPage.tsx` + `SchemaRenderer.tsx`）**
- 输入：`GET /api/plugin/:id/ui/{pageId}` 返回的组件树 JSON。
- 组件白名单（先做最小集）：`title / badge / progress / stats / callout / table / form / markdown / code / list / link / button`。
- 事件：`button` / `form.submit` 绑定到 `POST /api/plugin/:id/control`（标准动作端点），**不暴露任意 URL**。
- 数据绑定：组件树内的 `dataSource` 只能引用 `/api/plugin/:id/*` 标准端点（daemon 代理），前端不拼任意后端地址。

### 3.3 「前端零改动」判据（可执行断言）

1. 新插件 `plugins/<id>/` 放好 → `POST /api/plugins/reload` → `/api/plugins` 出现该 id；
2. 前端代码 `git diff --stat` = 0；
3. 侧栏出现插件项，点击渲染出 `ui/main.json` 的组件树；
4. 数据来自该插件 `/api/plugin/*` 并经 daemon 代理；
5. 把 TG 换成试验桩 BB（M-P3）同样成立。

---

## 4. 数据库分离（要做的事）

### 4.1 目标布局

```
<app_data_dir>/                    # 应用级（daemon 自有，TG 剥走不受影响）
├── engine_tasks.db                # daemon 任务库（不动，留根）
└── plugins/                       # 所有插件数据，一插件一目录
    ├── tg/
    │   ├── data/
    │   │   ├── store.db           # TG 媒体库（TG 自己开）
    │   │   ├── session.session
    │   │   └── config.json
    │   └── plugin.toml / bin/
    └── <other>/data/...
```

### 4.2 去耦合（关键改动）

| 现症 | 改动 |
|---|---|
| `tg_data_dir()`（`state.rs:1216`）靠探测 `<c>/tg/store.db` 存在性选目录 | 拆为 `app_data_dir()`（应用级，**不探测任何插件库**）+ `plugin_data_dir(id)`（`<app_data_dir>/plugins/<id>`）。`tg_data_dir()` 仅在 TG 插件内部使用或删除。 |
| daemon `TaskStore::open(tg_data_dir())` → `engine_tasks.db` 落在**以 tg 命名语义**的目录 | 改为 `TaskStore::open(app_data_dir())`，与 TG 无关。 |
| `tg_db_path`/`tg_session_path` 由 daemon 计算并 env 传给 tg | 改为 `plugin_data_dir("tg")` 派生，继续经 `ORIG_TG_DB`/`ORIG_TG_SESSION` 注入（**daemon 仍不打开 TG 的库**，只传路径——此纪律保持）。 |
| daemon 存在 `c.join("tg").join("store.db").exists()` 目录选择探测（state.rs:1235） | 删除（正是 TG 剥走后选错目录的根因）。 |

### 4.3 迁移（存量）

- 一次性迁移：`<app_data_dir>/tg/{store.db,session.session,config.json}` → `<app_data_dir>/plugins/tg/data/`。
- 幂等 + 可回滚：目标已存在则跳过；迁移前 `copy` 备份；失败不删源。
- 与 BUG-323 库根派生规则不冲突（`store.db` 是插件元数据库，**不是**媒体库根；媒体库根仍派生自下载根 `<下载根>/.orighub/library`，不动）。
- 迁移判据：迁移后 TG 媒体条数、会话、配置一致；daemon 重启后选中同一 `app_data_dir`。

### 4.4 跨库纪律

- **禁止 daemon 直接打开任何插件 DB**（现状已满足：daemon 对 TG 只 HTTP 代理 + env 传路径）。保持并写成断言：daemon 源码中不得出现 `Store::open(plugin_data_dir(...))`。
- 插件间禁止 DB join——跨插件数据只能经 daemon 的 `activity` 聚合（§1.6 已定）。

---

## 5. 工作分解与排期（要做些什么）

| 阶段 | 内容 | 判据 | 前置 |
|---|---|---|---|
| **P1 清单与发现** | `plugin.toml` schema + 磁盘扫描 + `PLUGINS` 内置∪磁盘合并 + `/api/plugins/reload` | 放目录即出现在 `/api/plugins`，不改 Rust | 无 |
| **P2 安装标准** | `POST /api/plugins/install`、`DELETE /api/plugins/:id`、`POST /api/plugins/:id/update` + 默认停用/授权 + 哈希 | 装/卸/更 全链路可跑，重装幂等 | P1 |
| **P3 前端通用渲染** | 动态导航（`plugin:<id>`）+ `PluginPage`/`SchemaRenderer` + `/api/plugin/:id/ui/{page}` 代理 + 组件白名单 | 前端 `git diff`=0 下新插件可显示页 | P1 |
| **P4 DB 分离与迁移** | `app_data_dir()`/`plugin_data_dir(id)` + 去探测 + TG 目录迁移脚本 | TG 剥走后 daemon 数据目录正确；存量迁移一致 | 可与 P1 并行 |
| **P5 端口与监督泛化** | tg 固定端口→顺延兜底；`tg_supervise`→按 `PLUGINS` 泛化 | `grep '"tg:' 零命中`（M-P1 判据） | P1 |
| **P6 handoff 验收** | 试验桩 BB 插件 + TG 剥离演练 | M-P3 判据 + §3.3 零改动判据 | P1-P5 |

> 与既有 roadmap 对齐：P1/P5 即 M-P1；P3 是 M-P3 的「前端零改动」落地；P2 是新增（roadmap 未覆盖安装标准）。

---

## 6. 待拍板

| # | 因果 | 处置 | 请求 |
|---|---|---|---|
| 1 | 注册表是编译期 const，装新插件必须改 Rust 重编译，与「插件=独立项目」直接冲突 | A. 磁盘扫描 + 内置表兜底（推荐，本档 §2.4）；B. 维持编译期注册（放弃即装即用） | 拍板 A/B |
| 2 | 前端内嵌，插件只能给声明式 JSON，不能自带 JS/DOM | A. 声明式渲染器 + 动态导航（推荐，M-P4/S1 已定）；B. iframe 降级（未来「必须真实 DOM」时另批） | 拍板 A/B |
| 3 | DB 已物理分，但 `tg_data_dir()` 探测 tg 库选目录，TG 剥走会选错 | A. 拆 `app_data_dir`/`plugin_data_dir` + 迁移（推荐）；B. 暂不动（TG 不剥则无感） | 拍板 A/B |
| 4 | 安装标准新增，与 BUG-581（工具下载器）边界 | A. 独立插件安装器，复用安装态机（推荐）；B. 合并（语义混淆） | 拍板 A/B |
