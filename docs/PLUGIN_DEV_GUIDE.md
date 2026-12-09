# OrigHub 第三方插件开发指南（唯一入口）

> 本文件是插件作者的 `how`：从零写一个可被 OrigHub 安装、启用、渲染、调用的插件，只读这一份即可开始。
> 其他文档是 `why`：保留作为裁定依据与下钻，不再充当入口。本轮由 BUG-1153 建号并收口。

## 0. 一屏结论

- 插件是一个**独立进程/独立目录**，身份由 `plugin.toml` 唯一确定，包是 `.ohplug`（实际是 zip）。
- 宿主是 orig-daemon：负责拉起、启停、健康检查、代理转发、配置与注册表；插件**不直写** `library.db`。
- 前端不执行插件 JS。插件用 `ui/*.json` 声明页面，宿主用 `TemplateRenderer` 渲染。
- 现在真实在跑的页面布局只有 `card` / `form`；`table` / `detail` / `dashboard` 有实现但插件零实例。
- 代理不是插件私有配置：插件只在 `plugin.toml` 声明 `proxy_support`，宿主注入 `ORIG_PLUGIN_PROXY` / `ORIG_PLUGIN_PROXY_SOURCE`，插件只读注入值。
- 本文档中凡标 `[纸面]` 的能力，**不得当作已实现接口来开发或验收**。

## 1. 上游文档状态矩阵

| 文档 | 角色 | 当前状态 | 作者该怎么用 |
|---|---|---|---|
| `design/decisions/module-restructure-2026-10-13/08-plugin-architecture.md` | 进程隔离、版本化契约、标准槽位、插件零 JS 的原始架构裁定 | `[部分]` | 读原则；其中 `manifest.json`、`/plugin/v1/*`、`/host/v1/*` 是历史/纸面口径，实际以 `plugin.toml` 与本文为准 |
| `design/architecture/plugin-standalone-and-db-separation-2026-10-30.md` | 独立进程、数据目录隔离、`.ohplug` 包格式 | `[部分]` | 包格式与隔离原则有效；具体字段以下载引擎现有代码与本文为准 |
| `standards/interfaces.md` §1 | 接口元规则：按 `id` 识别、`kind`、pull/push、`proxy_support` | `[部分]` | 规则有效；其中 `PLUGINS: &[PluginSpec]` 编译期注册表已被运行期 `plugins.toml` 取代 |
| `design/specs/plugin-packaging.md` | 统一打包工具、目录约定、脱敏规则 | `[已实现]` | 直接照做：`scripts/pack_plugin.py` 已实现，`--self-test` 4/4；T4 真安装端点验待补 |
| `design/specs/feature-plugins.md` | 反推基线与 R0–R4 共通层计划 | `[部分]` | 读 §11 反推；§11.3 旧结论「`capabilities()` 未实现」已过期，实读 `plugins.rs:349` 已实现；R0/R2/R3/R4 仍由 BUG-1152 跟踪 |
| `design/decisions/cdn-accel-plugin-2026-11-14.md` | 能力 / Hook 模型 | `[部分]` | resolver 通用消费已落地（BUG-1134 S1/S2）；其余 Hook 槽位仍属规划 |
| `design/decisions/plugin-lifecycle-full-assessment-2026-11-23.md` | 生命周期评估与遗漏扫描 | `[参考]` | 看缺口背景，不把 S3/S4 当已实现 |

## 2. 最小可安装目录

以真实插件 `projects/orig-hub-stream-ingest` 为基线：

```text
<plugin-root>/
├── plugin.toml              # 必填：唯一身份与能力声明
├── README.md                # 必填：作者说明 + 打包入口
├── capabilities/
│   └── <cap>.json           # 可选：按 provides 的能力名命名
├── ui/
│   ├── list.json            # 可选：主页面声明式布局
│   └── config.json          # 可选：配置页表单
├── data/                    # 运行期配置，禁止入包
├── server.js / lib/         # service 插件运行时
└── <id>.ohplug              # 产物，由主项目工具生成，不入 git
```

红线：

- 根目录必填文件只有 `plugin.toml` 和 `README.md`；daemon 读包只认 `plugin.toml`。
- `data/`、`.git/`、`node_modules/`、`target/`、`*.ohplug` 永不入包。
- 运行期用户配置写插件私有 `data/config.json`，**代理地址和模式不写这里**。

## 3. `plugin.toml`：身份与能力

真实示例：

```toml
id = "stream-ingest"
label = "在线流入库"
version = "0.2.1"
kind = "service"
provides = ["tasks", "health"]
proxy_support = "optional"
entry = "node server.js"
ui = "ui/list.json"

[service]
base_url = "http://127.0.0.1:19814"
timeout_ms = 600000
```

| 字段 | 必填 | 含义 |
|---|---|---|
| `id` | 是 | 插件唯一 id；注册表、代理路径、命名空间都以它为准 |
| `label` | 是 | 侧栏与设置页显示名，服务端下发，前端不硬编码 |
| `version` | 是 | 插件版本；升级时不要沿用旧号 |
| `kind` | 是 | 当前真实类型：`service` / `library`；其他值按插件类型模型预留 |
| `provides` | 是 | 能力声明，当前宿主认识 `tasks` / `health` / `resolver` / `control` / `watermark-detect` |
| `proxy_support` | 是 | `none` / `optional` / `required`；决定代理面板是否生成该插件通道 |
| `entry` | service 必填 | 启动命令，工作目录是插件安装目录 |
| `ui` | 有界面时必填 | 主页面模板路径，必须位于插件目录内 |
| `[service].base_url` | service 必填 | 宿主代理转发目标；只绑环回 |
| `[service].timeout_ms` | 否 | 请求超时 |

禁止：插件私有 `proxyUrl` 字段、把 id 写进宿主源码分支、插件直连 `library.db`。

## 4. 能力声明：真实可用的部分

- `provides = ["tasks"]`：插件暴露任务数据，宿主聚合进活动/任务流。
- `provides = ["health"]`：插件暴露健康状态，宿主统一呈现。
- `provides = ["resolver"]` + `capabilities/resolver.json`：宿主通过 `PluginRegistry::capabilities("resolver")` 按能力名拾取，`sources[].id` 自动加 `<plugin-id>:` 命名空间，未知能力名/坏 JSON 跳过，不影响其他插件。
- `provides = ["watermark-detect"]`：宿主在媒体库水印检测时按能力名拾取已启用 service 插件，调用固定 `POST <base_url>/watermark/detect`；请求带只读雪碧图路径与格号，响应只回逐格 OCR 命中，插件不得写 verdict。完整契约见 `docs/design/specs/feature-watermark-detect-plugin.md §4`。
- `capabilities/tasks.json` / `capabilities/health.json`：可继续按约定写，但宿主当前主要通过 `provides` 与插件端点聚合；不要据此假设存在通用 `/plugin/v1/*` 或 `/host/v1/*` 端点。

`capabilities/resolver.json` 实例：

```json
{
  "version": 1,
  "sources": [
    { "id": "fast", "label": "高速源", "prefix": ["cdn.example.com"] }
  ]
}
```

## 5. `ui/*.json`：声明式页面

`TemplateRenderer` 支持 `card` / `table` / `form` / `detail` / `dashboard` 五种布局；第三方插件当前只有 `card` 与 `form` 有真实实例。新增布局属于宿主改动，不是插件作者可自行添加。

### 5.1 列表模板（`ui/list.json`）

真实字段：

```json
{
  "id": "stream-ingest-list",
  "title": "在线流入库 · 浏览",
  "layout": "card",
  "dataSource": { "path": "/api/plugin/<id>/list?page={page}", "pagination": true },
  "columns": [
    { "key": "cover", "label": "", "type": "image" },
    { "key": "title", "label": "", "type": "title" },
    { "key": "tagsText", "label": "", "type": "text" },
    { "key": "desc", "label": "简介", "type": "text" }
  ],
  "actions": [
    { "id": "prepare", "label": "播放", "intent": "preview", "method": "POST",
      "path": "/api/plugin/<id>/prepare", "body": { "id": "$row.id" } }
  ]
}
```

约定：

- `dataSource.path` 里的 `{page}` 由宿主替换；`pagination:true` 的 card 布局走无限滚动，table 走上一页/下一页。
- 列 `key` 对应插件返回行的字段；`type` 常用 `image` / `title` / `text` / `number`。
- 动作路径必须是 `/api/plugin/<id>/...`，由 daemon 白名单代理；body 用 `$row.<key>` 取当前行值。
- `intent` 是宿主认识的枚举：`preview` / `notify` / `ingest` / `drill`。插件不得自定义渲染指令或动作类型。
- 列表查询由宿主本地过滤：可选声明 `"search": { "placeholder": "...", "fields": ["title", "tagsText"] }`；未声明时按 `title` / `tagsText` / `desc` 与所有列过滤。源站不需要搜索端点。

### 5.2 配置模板（`ui/config.json`）

```json
{
  "id": "<id>-config",
  "title": "站点配置",
  "layout": "form",
  "dataSource": { "path": "/api/plugin/<id>/config" },
  "fields": [
    { "key": "baseUrl", "label": "站点主页地址", "type": "text" }
  ],
  "actions": [
    { "id": "save", "label": "保存配置", "method": "POST", "path": "/api/plugin/<id>/config" }
  ]
}
```

配置存插件私有 `data/config.json`；卸载会连同 `data/` 删除，插件作者不要在这里放宿主级配置。

### 5.3 `intent=ingest` 最小流程

入库不是一行通知，必须声明完整流程。以在线流插件为例：

```json
{
  "id": "ingest",
  "label": "入库",
  "intent": "ingest",
  "path": "/api/plugin/<id>/ingest",
  "flow": {
    "title": "入库到媒体库",
    "detailPath": "/api/plugin/<id>/detail?id=$row.id",
    "fields": [
      { "key": "titleHint", "label": "片名", "type": "text", "from": "title" },
      { "key": "fromEp", "label": "起始集", "type": "number", "from": "episodes.0.ep" },
      { "key": "toEp", "label": "结束集", "type": "number", "from": "episodes.-1.ep" }
    ],
    "submitPath": "/api/plugin/<id>/ingest",
    "submitBody": { "id": "$row.id", "fromEp": "$form.fromEp", "toEp": "$form.toEp" },
    "tasksPath": "/api/plugin/<id>/tasks",
    "pollMs": 1000
  }
}
```

宿主会先打开流程容器，显示详情与可编辑字段，用户确认后才 POST；随后按 `tasksPath` 轮询真实任务状态。空分集等无可用范围必须显式报错，禁止静默落到第 1 集；重复提交由插件侧并发去重。

## 6. 运行、代理与配置

- daemon 是唯一进程管理者：安装后默认 `enabled=false`，启用才 spawn，停用即停进程。
- 插件拿到的运行期数据目录由 `ORIG_PLUGIN_DATA_DIR` 注入；代理由 `ORIG_PLUGIN_PROXY` / `ORIG_PLUGIN_PROXY_SOURCE` 注入。`proxy_support=none` 与直连都不注入。
- 代理配置只存宿主 `[proxy-plugin.<id>]`，面板按注册表动态生成；插件不得自带代理表单。
- 所有前端 → 插件请求走 `/api/plugin/<id>/*` 白名单代理；body 上限 8 MB；前端不得直连插件端口。
- 插件 → 宿主只允许文档化通道（活动/任务、日志、通知、入库交接）。插件不写宿主数据库，不访问其他插件数据。

## 7. 打包与安装

```bash
python scripts/pack_plugin.py <plugin-root> --verify
```

- 产物：`<id>.ohplug`（zip + 整包 sha256），不提交 git。
- 插件 README 保留一节「打包」，写明一条命令与产物位置；详细目录约定以 `design/specs/plugin-packaging.md` 和本文为准。
- 安装：设置页本地导入，或从插件目录安装；安装时校验 sha256 与 `plugin.toml`，落 `<data>/plugins/<id>/`，写运行期 `plugins.toml`，默认停用。
- 启用后页面出现在侧栏；卸载删除插件目录与注册表项，插件进程应先停止。

## 8. 自检清单

发布前逐条过：

1. `plugin.toml` 的 `id` 唯一，且 `provides` 只写宿主认识的能力名。
2. `data/`、`.git/`、`node_modules/`、旧 `.ohplug` 不在包内。
3. `python scripts/pack_plugin.py <root> --verify` PASS，sha256 与产物一致。
4. 安装 → 列表可见 → 启用 → 健康检查 → 页面渲染 → 动作成功 → 任务状态可达 → 停用/卸载清理，全链路真栈通过。
5. 页面动作全部走 `$row.*` / `$form.*` 声明，无插件 JS、无绝对 URL、无插件名分支。
6. 代理插件只声明 `proxy_support`，不出现私有 `proxyUrl`。
7. 同一包在安装两台机器时行为一致，不依赖作者本机的用户目录或全局代理。

## 9. 当前明确缺口（不要假装已实现）

- `source.search` / `/plugin/v1/*` / `/host/v1/*`：纸面契约，零代码。列表查询目前由宿主本地过滤（BUG-1150）。
- `SecondaryToolbar`、五项共通事实 conformance、schema 归拢、Source 面板家族、G1–G10 全量 conformance：由 BUG-1152 跟踪，未落地前不得作为第三方可用能力。
- 在线流封面/图集图片进入媒体库：由 BUG-1151 跟踪，当前 `cover` 仍是展示字段。
- 插件通用消费层 `capabilities()` 已实现，仅覆盖 resolver 等现有能力；不要再引用旧文档中「完全没有消费层」的结论。

## 10. 关联缺陷

- BUG-1149：在线流入库异步任务、空分集显式报错、并发去重。
- BUG-1150：在线流列表本地查询筛选。
- BUG-1151：封面/图片入库媒体库。
- BUG-1152：插件共通层剩余 R0/R2/R3/R4。
- BUG-1153：本指南与统一入口。
