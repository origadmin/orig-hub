---
status: decided
topic: governance
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19 三项裁定：主页地址可变不绑定、按 C 方案实现、脱敏）
decided-at: 2026-11-19
landed-in: projects/orig-hub-stream-ingest（独立插件项目）；hub 侧零改动（复用 `/api/media/ohc`、`/ohc/meta`、`/ohc/segment` 与声明式 `PluginPage`）
superseded-by: —
scope: 新增一个通用「网页 HLS 流 → 本地视频 → .ohc 合集」的 service 型插件；站点主页地址由用户手动输入，不绑定任何具体站点；项目内不出现任何具体域名与站点品牌。
enforced-by: 改 projects/orig-hub-stream-ingest 或对接 /ohc 链路前先对齐本档 §4 / §5；「主页地址可变」与「脱敏」两条为硬约束，任何把域名/品牌写进代码或文档的做法判红。
ref: docs/standards/interfaces.md §1.6/§1.7；docs/standards/ohc-format.md；docs/design/specs/feature-ohc.md；docs/design/decisions/playback-delivery-choice-2026-11-09.md（A′）；docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md；BUG 号待 git-bug webui 可达后补（本轮服务未启动，禁手填）。
---

# 通用 HLS 流入库插件 · 架构裁定（stream-ingest）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 站点主页地址**可变、不绑定**；需要时由用户手动输入变更。插件做成通用适配器，禁止硬编码任何具体域名/品牌 | 本档 §1 / §4.1；`plugin.toml` 无站点字段；配置由用户在设置页录入 | 「主页地址是可变的，不绑定。需要的地址手动输入变更（针对4）」 |
| `M2` | 按 **C 方案**实现：在线播放 + 离线入库两条链路并存 | 本档 §4.3 / §4.4；specs §3 | 「其他按照 C 方案实现」 |
| `M3` | **脱敏**：项目内不写入具体域名与站点标识；站点特征只作为运行时用户输入存在 | 全项目（代码 / 文档 / 配置 / 测试夹具）零具体域名，唯一例外是用户运行期输入 | 「注意脱敏，不要把4相关的内容写入项目」 |
| `M4` | C 方案「在线播放」收敛：前端无 MSE/hls.js，A′ 明令不引入 MSE 栈；在线分支改为「准备期 `-c copy` 洗成 seekable MP4 → 原生 `<video>` + Range」，播放期 ffmpeg=0（BUG-1044 A） | 本档 §4.3；specs §4 / §6 | 本轮代码前置取证：`TemplateRenderer.tsx` 组件白名单、`VideoPlayer.tsx` 无 hls 通道、`playback-delivery-choice` A′ |
| `M5` | hub 声明式插件页是**单页单布局**（`plugin.toml.ui` 只指向一个模板；action 只发请求+重载、不能导航）⇒ 插件 UI 收敛为单页 `table`（浏览），「播放/入库」为行动作；`baseUrl` 由用户手动编辑插件数据目录 `config.json`（或经 `POST /config`），不经独立配置页 | 本档 §4.5；specs §2 / §4；`ui/list.json` 为唯一 `ui`，`ui/config.json` 仅作 `POST /config` 契约样例不挂载 | 本轮代码前置取证：`PluginPage.tsx`、`TemplateRenderer.tsx:148-255`（四布局按 `template.layout` 单一渲染）、`api/daemon.ts:966`（action path 约束） |
| `M6` | **代理不在插件私有配置里**：用户裁定「插件需要代理、注册支持、插件一切动态、没有后端由 daemon 支持」，推翻本档初版的 `proxyUrl` 私有字段。插件只声明 `proxy_support="optional"`，值由 daemon 代理面板动态通道持有并注入 `ORIG_PLUGIN_PROXY` | 本档 §4.1；`decisions/plugin-usable-catalog-2026-11-19.md §4.7`；`ui/config.json` 删除 proxyUrl，`lib/hls.js` 读注入值 | 「不是新增,是插件需要代理,注册支持...插件一切都是动态的.」「没有后端应该通过daemon支持.」 |

## 1. 触发诉求与边界

用户诉求：把一个「网页短剧站」做成 orig-hub 插件，链路为「**展示 → 播放（带切片转视频，支持 ohc 格式）**」。经本轮与上一轮取证，固化为三条硬约束：

1. **主页地址可变不绑定**（M1）：站点会换域名/镜像，插件不认具体地址。用户在插件设置页录入 `baseUrl`（可带路径前缀）与若干**路径模板**，插件仅按模板拼请求。任何把某一站点域名写进仓库的行为违反 M3。
2. **切片转视频**：源站投递 HLS（m3u8 + AES-128 加密 TS 分片）。插件负责拉取 → 解密 → `ffmpeg -c copy` 合并 remux 成自含 `moov`、faststart、可随机定位的单集 MP4。
3. **ohc 格式**：入库链路把多集 MP4 交给 hub 既有 `/api/media/ohc` 生成 schema=2 虚拟索引；之后播放走 hub 原生 `/ohc/meta` + `/ohc/segment/:id/:n` 206 直投 + `ended` 连播。

明确不做：
- 不在插件或 hub 引入 hls.js / MSE / 任何浏览器端 HLS 栈（A′ 红线）。
- 不在播放会话内跑 ffmpeg（BUG-1044 A）；转码/remux 只在「准备期」（入库或点播预处理）发生。
- 不绑定、不内置、不猜测任何具体站点地址；不把运行时抓包得到的域名/品牌写入仓库。

## 2. 现状取证（决定方案的事实）

| # | 事实 | 证据 |
|---|---|---|
| F1 | `.ohc` 后端三端点已实现：`POST /api/media/ohc`（schema=2 虚拟索引）、`GET /ohc/meta?id=`、`GET /ohc/segment/:id/:n`（206 Range） | `orig-media/src/routes.rs:10398/10481/10496`，`serve_local_subrange:12041` |
| F2 | 声明式插件页宿主已落地：`PluginPage.tsx` → `TemplateRenderer.tsx`，四布局 `table/detail/form/dashboard`，组件白名单 15 项 | `tauri-shell/src/shell/PluginPage.tsx`、`TemplateRenderer.tsx:36-52` |
| F3 | 插件动作只能发 HTTP 请求（`pluginRequest` 强制 `/api/plugin/<id>/` 前缀），**无打开全局播放器的通道** | `api/daemon.ts:966-976`、`TemplateRenderer.tsx:177-195` |
| F4 | 前端无 hls.js / MSE；播放器只有原生 `<video>` 直投 | `package.json` 无 hls 依赖；`VideoPlayer.tsx` 仅注释提及 hlsSrc |
| F5 | service 型插件契约：`plugin.toml` 的 `[service] base_url` 仅回环、`timeout_ms`；daemon 代理 `/api/plugin/:id/*rest` | `orig-daemon/src/plugins.rs:79-95`、`routes.rs:2848` |
| F6 | `provides` 合法集为 `{tasks,health,control,resolver}`（代码侧 `Vec<String>` 无强校验，文档侧窄集） | `plugins.rs:50`、`interfaces.md:144-145` |
| F7 | git-bug webui 本轮未启动（8787/9876 均拒连），无法自动取号；项目禁令「禁手填编号」 | 本轮端口探活；`scripts/gb_create.py` 报 `URLError 10061` |

**诊断**：hub 已具备「插件页展示 + service 代理 + ohc 生成 + 原生播放」全部零件，缺口只在**插件侧**：一个可配置主页地址、能解密 HLS 并产出 seekable MP4、能驱动 ohc 入库的独立 service。本轮只补这一件，hub 侧零改动（符合「新增插件前端 diff=0」硬指标）。

## 3. 选项对比与裁定

### D1. 在线播放链路形态

请求: 让 HLS 加密流在 orig-hub 里可播，且「带切片转视频、支持 ohc」。

设计锚点: `playback-delivery-choice-2026-11-09.md` A′（不引入 MSE/HLS 栈）；`feature-playback.md §6.1`（播放期 ffmpeg=0）；F3/F4（插件页无播放器通道、前端无 hls.js）。

**A. 插件吐 m3u8 / 插件做 MSE 代理**：需浏览器端 hls.js 或 MSE，违反 A′、F4，且 `TemplateRenderer` 无播放器通道 → 不做。

**B. 准备期 `-c copy` 洗成 seekable MP4，交原生 `<video>` + Range（采纳）**：插件把单集 HLS 解密合并成 faststart MP4，落 hub 媒体库 → `/ohc/meta` + `/ohc/segment` 或 `/raw` 直投；播放期 ffmpeg=0；与入库共用同一内核。

裁定：**B**。理由：唯一同时满足「无 MSE」「播放 ffmpeg=0」「切片转视频」「支持 ohc」的方案；hub 侧零改动。

### D2. 站点地址来源

请求: 站点会换域名/镜像，插件不能绑定具体地址，地址要能手动变更。

设计锚点: 用户裁定 M1（主页地址可变不绑定）、M3（脱敏）；插件声明式 `config` 页可录入。

**A. 内置站点清单/默认域名**：违反 M1/M3；域名一换即失效 → 不做。

**B. 用户手动输入 baseUrl + 路径模板，运行时配置（采纳）**：仓库零站点特征；换站只改配置。

裁定：**B**。

### D3. 插件实现语言

请求: 插件作为独立 service 进程，自带 HTTP + AES 解密 + ffmpeg 调用，可安装可跑。

设计锚点: `interfaces.md §1.7` service 型（独立进程 + 自有端口 + 回环代理）；F5（`plugin.toml [service]` 契约）。

**A. Rust 独立 crate**：与内核同栈，但需独立二进制、编译链与分发，插件进程自带 HTTP + AES + ffmpeg 调用成本高于收益 → 不做。

**B. Node.js 单文件 service（采纳）**：`node server.js` 即可；内置 `crypto`（AES-128-CBC）、`fetch`、`child_process`（ffmpeg），零 npm 依赖，跨平台，符合 service 型契约（F5）。

裁定：**B**（MVP 目标 = 可安装、可跑、可验；后续若要单文件 exe 可再包一层，不改契约）。

## 4. 设计要点

### 4.1 配置模型（M1 / M3 核心）

插件数据目录（由 hub 注入的 `ORIG_PLUGIN_DATA_DIR`，缺省 `./.stream-ingest-data`）下 `config.json`：

```jsonc
{
  "baseUrl": "",                 // 用户手动输入，可含路径前缀；空 = 未配置，插件页引导配置
  "paths": {                     // 路径模板，默认值是通用 REST 形状，可被用户覆盖
    "list": "/api/home/latest",
    "detail": "/api/videos/{id}",
    "playback": "/api/videos/{id}/episodes/{ep}/playback"
  },
  "headers": {},                 // 可选附加请求头
  "outputDir": ""                // 空 = 插件数据目录/output
}
```

- **代理不在本配置里（M6 裁定，推翻本档初版的 `proxyUrl`）**：插件只声明 `plugin.toml: proxy_support="optional"`，代理值由 daemon 统一持有（代理面板动态生成的插件通道）并在 spawn 时注入 `ORIG_PLUGIN_PROXY` / `ORIG_PLUGIN_PROXY_SOURCE`；插件读注入值出网，不预设、不私存任何代理地址。详见 `decisions/plugin-usable-catalog-2026-11-19.md §4.7`。
- 仓库内**只**出现上述通用模板键与占位符 `{id}/{ep}`，不出现任何具体站点的 host / 品牌 / 专有路径值。
- `baseUrl` 仅在运行时由用户输入并写入其本机数据目录，**不进版本库**；`.gitignore` 忽略 `*.data/`、`config.json` 的运行期副本。

### 4.2 HLS 解密内核（切片转视频）

1. `POST {playback}` → 解析响应，取流地址（主/HLS 兼容流）与 CDN 鉴权头（键名/值由响应给出，不写死）。
2. `GET` m3u8 → 解析 `#EXT-X-KEY`（METHOD/URI/IV）、`#EXTINF`、分片 URL（相对 URL 按 m3u8 基址解析）。
3. 下载 `crypt.key` 与每个 TS 分片（支持并发有界，默认 4）；AES-128-CBC 用 key + IV 解密（IV 缺省用媒体序号大端）。
4. 解密后的 TS 落临时目录，生成 `concat` 列表，`ffmpeg -f concat -safe 0 -i list.txt -c copy -movflags +faststart out.mp4`（零重编码）。
5. 产出校验：`ffprobe` 读 `duration` / 视频流 / 音频流，写进 ohc 的 `codec` 字段；任一步失败 → 该集标 `playable=false` + `note`，不让整批入库失败。

### 4.3 在线播放链路（M2 / M4）

- 插件端点 `POST /api/plugin/stream-ingest/prepare`：入参 `{id, ep}` → 解密 remux 成单集 MP4 → 落入 hub 媒体库受管根（经 hub 已有导入端点或写 `outputDir`）→ 返回可播 item。播放由 hub 原生播放器承接（D1-B）。
- 准备期允许 ffmpeg；播放会话内 ffmpeg=0。

### 4.4 入库链路（M2，ohc）

- 插件端点 `POST /api/plugin/stream-ingest/ingest`：入参 `{id, fromEp, toEp}` → 逐集解密 remux → 每集作为 media_item 落库 → 调 `POST /api/media/ohc` 生成 `.ohc` → 返回 `{ ohcId }`。
- 之后走 hub 原生 `/ohc/meta` + `/ohc/segment/:id/:n`（Range 206、ffmpeg=0、ended 连播），符合 `feature-ohc.md` 与 A′。
- 一集恒一文件（BUG-720 / 1051），集序按 `ep_num`，不静默删集/重排。

### 4.5 插件页（声明式）

hub 声明式插件页是**单页单布局**（M5：`plugin.toml.ui` 只指向一个模板，`TemplateRenderer` 按 `template.layout` 单一渲染，action 只发请求+重载、不能导航）。因此实际挂载**一个** `table` 页，前端零改动：

| 页 | layout | dataSource | 作用 |
|---|---|---|---|
| 浏览（唯一挂载，`ui/list.json`） | `table` | `GET /api/plugin/stream-ingest/list?page=1` | 展示列表；行动作「播放」（`POST /prepare`）、「入库」（`POST /ingest`） |

配置入口（M1/M5）：`baseUrl` 由用户在插件数据目录手动编辑 `config.json`，或经 `POST /config` 写入（后者由 `ui/config.json` 这个**契约样例**描述，当前不挂载为独立页）。`/detail` 端点保留供行动作或未来多页扩展调用，不在当前单页内呈现分集列表。

## 5. 接口清单（插件侧，经 daemon 代理 `/api/plugin/stream-ingest/*`）

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/config` | — | 当前配置（baseUrl 可能为空） |
| POST | `/config` | config 对象 | `{ok:true}` |
| GET | `/health` | — | `{available, configured}`（供 `provides:["health"]` 聚合） |
| GET | `/list` | `page` | `{items:[{id,title,cover,score,episodeCount,desc}...]}` |
| GET | `/detail` | `id` | `{id,title,desc,cover,episodes:[{ep,title,duration}]}` |
| GET | `/tasks` | — | `{rows:[ActivityTask]}`（`provides:["tasks"]`，入库进度） |
| POST | `/prepare` | `{id,ep}` | `{itemId}`（单集可播 item） |
| POST | `/ingest` | `{id,fromEp,toEp}` | `{ohcId}` |

入站路径一律经 daemon 代理；插件 service 只绑回环（F5）。

## 6. 反向证伪判据（必须 FAIL + exit 1）

1. 仓库内（`projects/orig-hub-stream-ingest/**` 与本设计档）出现任一具体站点域名或品牌字样 → 验收脚本判红（M3）。
2. `config.json` 出现非空的预置 `baseUrl` → 判红（M1：必须用户手动输入）。
3. `plugin.toml` 缺省 `baseUrl` 写死任何 host → 判红。
4. 插件代码出现 hls.js / MSE / `MediaSource` / `SourceBuffer` → 判红（A′）。
5. 播放链路出现 ffmpeg spawn → 判红（BUG-1044 A）。
6. ohc manifest `schema != 2` 或缺 `base/total/seekable/playable` → 判红（`ohc-format.md §4.5`）。
7. 删除 `/api/plugin/stream-ingest/config` 或改为固定地址 → 判红（M1）。

## 7. 落地任务表

| # | 任务 | 产物 | 状态 |
|---|---|---|---|
| T1 | 本决策档 + 功能设计书 | `decisions/stream-ingest-plugin-2026-11-19.md`、`specs/feature-stream-ingest.md` | 本轮 |
| T2 | 插件脚手架（脱敏命名） | `projects/orig-hub-stream-ingest/{plugin.toml,capabilities/,ui/,scripts/,server.js}` | 本轮 |
| T3 | 配置层 + HLS 解密内核 | `server.js`（config / crypto / hls / remux 模块） | 本轮 |
| T4 | 入库 + 在线准备链路 | `server.js`（ingest / prepare / tasks） | 本轮 |
| T5 | 声明式 UI 三页 + `.ohplug` 打包 | `ui/*.json`、`scripts/package.cjs`、`stream-ingest.ohplug` | 本轮 |
| T6 | 反向证伪脚本 + 文档门禁 | `scripts/verify_stream_ingest.cjs` | 本轮 |
| T7 | git-bug 取号并回填（服务可达后） | BUG-NNN | 待环境 |

## 8. 红线

- 不写具体域名/品牌（M3）；不预置 baseUrl（M1）。
- 不引入 MSE/hls.js；不在播放期跑 ffmpeg。
- 不改 hub 前端（新增插件 `git diff --stat` 前端 = 0）。
- 不手填 BUG 号；git-bug 服务未起时如实标注，不臆造。

## 9. 关联

- `docs/standards/ohc-format.md`（ohc 格式真源）
- `docs/design/specs/feature-ohc.md`（端到端检索主线）
- `docs/design/decisions/playback-delivery-choice-2026-11-09.md`（A′）
- `docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md`（插件独立化）
- `docs/standards/interfaces.md §1.6/§1.7`（数据供给与类型模型）
