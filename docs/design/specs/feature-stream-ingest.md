---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19 C 方案 + 2026-11-20 九点反馈第 1/5 点：在线流入库列表按视频展览卡片墙，制定统一模板标准）
decided-at: 2026-11-19
landed-in: projects/orig-hub-stream-ingest；hub 侧零改动（复用 /api/media/ohc、/ohc/meta、/ohc/segment 与 PluginPage/TemplateRenderer）
superseded-by: —
scope: 通用网页 HLS 流 → 本地视频 → .ohc 合集的 service 型插件。检索主线；格式真源见 docs/standards/ohc-format.md，架构裁定见 decisions/stream-ingest-plugin-2026-11-19.md；列表视觉判据见 decisions/nine-point-ux-and-logic-ruling-2026-11-20.md §1/§3（宿主统一卡片模板），全局视口见 standards/page-structure-standard.md §0（1200×780）；封面入库见 BUG-1151 §6.4。
enforced-by: 改 projects/orig-hub-stream-ingest 或 ohc 对接前先对齐本文 §6 / §8；M1（地址可变不绑定）/ M3（脱敏）为硬约束；列表页必须走宿主 CardLayout（BUG-1130），禁止退回 table 文本表格。
ref: docs/standards/design-doc-standard.md §4；docs/standards/ohc-format.md；docs/design/decisions/stream-ingest-plugin-2026-11-19.md；docs/design/specs/feature-ohc.md；git-bug 号待 webui 可达后补（禁手填）。
---

# 通用 HLS 流入库插件（stream-ingest）· 功能设计书

## 0. 一屏速查（我要查 X → 去哪）

| 我要查 | 看这里 |
|---|---|
| 为什么主页地址不绑定、在哪输入 | §1 / §7.1；决策档 M1 |
| 展示页长什么样、有哪些按钮 | §2 / §4 / §12 |
| 「切片转视频」怎么做（解密 + remux） | §6.2 |
| 入库怎么生成 .ohc、播放走哪 | §6.3 / §9 |
| 为什么不用 MSE / 为什么播放期无 ffmpeg | §8（M4）/ 决策档 §3 D1 |
| 脱敏边界与验收 | §8 / §13 |
| 格式字段真源 | `docs/standards/ohc-format.md §4.5`（schema=2 兼容读字段；schema=3 写入格式见 §2–§4，本文不复制字节表） |

## 1. 功能定位与边界

- **做什么**：作为 service 型插件接入 orig-hub，让用户手动输入一个站点主页地址与少量路径模板；插件浏览该站的短剧列表/详情，把 HLS 加密流切片下载、解密、`-c copy` remux 成 seekable MP4，并生成 hub 原生可播的 `.ohc` 合集。
- **明确不做**：
  - 不绑定任何具体站点；不内置/不预置域名与品牌（M1/M3）。
  - 不引入 hls.js / MSE / 浏览器端 HLS 栈（A′）。
  - 不在播放会话内跑 ffmpeg（BUG-1044 A）；remux 只在准备期。
  - 不改 hub 前端代码（新增插件 `git diff --stat` 前端 = 0）。

## 2. 入口与导航

| 入口 | 位置 | 行为 |
|---|---|---|
| 侧栏 `plugin:stream-ingest` | 插件域一级页（注册表数据驱动） | 打开唯一的浏览 `card` 页（视频展览卡片墙）；未配置 `baseUrl` 时列表请求返回明确错误 |
| 浏览卡动作 | `card` 页「播放」「入库」 | 调 `/prepare`（单集洗流）/ `/ingest`（批量入库） |
| 配置页 | `ui/config.json`（form 布局） | 用户输入/变更 `baseUrl`、路径模板；保存走 `POST /config`（BUG-1130：配置页已挂载，旧档"非独立页"表述作废） |

hub 声明式插件页为多页（浏览 card + 配置 form），视觉由宿主 `TemplateRenderer` 统一提供；插件只声明 `pages[].title/layout/dataSource/columns/actions`，零前端代码。

## 3. 用户流程

1. 首次使用 → 用户在插件数据目录 `config.json` 手动输入站点主页地址（可带路径前缀）与路径模板，或经 `POST /config` 写入；保存后 `/health` 变 configured。
2. 浏览页拉取 `GET /list` → 显示最近剧集**视频展览卡片墙**（海报主导 + 评分 + 集数 + 标签 + 更新；与其他功能模块卡片排版一致）。
3. 点「播放」→ `POST /prepare {id,ep}` → 解密 remux 成单集 MP4 落库 → 用户从媒体库/原生播放器观看（走 Range 直投、ffmpeg=0）。
4. 点「入库」→ `POST /ingest {id,fromEp,toEp}` → 逐集 remux + 生成 `.ohc` → 之后 `/ohc/meta` 打开即见剧集列表，`ended` 连播。

## 4. 动作与按钮清单

| 按钮 | 页面 | 去向 | testid |
|---|---|---|---|
| 播放 | 浏览(card) 卡动作 | `POST /prepare`，`body:{id:$row.id, ep:1}` | `plugin-action-prepare` |
| 入库 | 浏览(card) 卡动作 | `POST /ingest`，`body:{id:$row.id}` | `plugin-action-ingest` |
| 保存配置 | 配置(form) 页 | `POST /config` | `plugin-action-save` |

配置有独立 form 页（`ui/config.json`，BUG-1130 起生效；旧档"配置无独立按钮"表述作废）。

动作只用声明式模板的 `$row.<key>` 取值引用，不含表达式/脚本。

## 5. 展示说明

- 页面复用 hub 既有 `PageTemplate` 壳（四件套 + page-title）+ 宿主 `TemplateRenderer` 统一渲染，零插件前端视觉代码；浏览页走 `CardLayout` 视频展览卡片墙，配置页走 `form`（九点档 §3「插件页模板契约」+ `standards/page-structure-standard.md §0` 的 1200×780 基准，BUG-1130）。
- 列表字段：封面（海报主导）、标题、评分、集数、标签、更新时间。`cover` 兼作入库素材：展示走插件同源图片代理，入库时另下载字节登记本地 photo item（BUG-1151 §6.4），不再「仅展示不落库」。禁止退回 8 列文本 `table`（BUG-1130）。
- 详情字段：标题、剧情简介、分集表（集号/标题/时长）。
- 空态：未配置 `baseUrl` 时 `/list` 返回明确错误（422 "baseUrl not configured"），由宿主显示原因，不渲染成空页（BUG-176 教训）。
- 不可解集：入库时 `playable=false` + `note`，列表显式标记，不静默丢弃。

## 6. 组件排布与前端逻辑

### 6.1 配置层

- 配置落插件数据目录 `config.json`；字段见决策档 §4.1。
- `baseUrl` 可含路径前缀；路径模板支持 `{id}` / `{ep}` 占位符，默认通用 REST 形状，用户可覆盖。
- 代理：用户运行时输入（形如 `http://127.0.0.1:<port>`）；插件对源站请求与资源下载统一走该代理（若配置）。
- 安全：`baseUrl` 仅作运行时请求前缀；不做 SSRF 白名单（插件进程在用户本机、非 daemon），但禁止把值写进仓库。

### 6.2 HLS 解密内核（切片转视频）

- `POST` 播放端点（路径模板 `playback`）→ 解析出流 URL + CDN 鉴权头（键/值来自响应，不写死具体头名）。
- `GET` m3u8 → 解析 `#EXT-X-KEY`（METHOD=AES-128 / URI / IV）、分片 URL（相对按基址解析）、`#EXTINF` 时长。
- AES-128-CBC 解密：key 来自 `crypt.key`（带签名 URL），IV 来自 m3u8 属性或缺省媒体序号大端 16 字节。
- 分片下载并发有界（默认 4）；重试有界（默认 2 次）；失败则整集失败并标 `note`。
- 解密 TS 落临时目录 → `ffmpeg -f concat -safe 0 -i list -c copy -movflags +faststart out.mp4`（零重编码，产出自含 moov、seekable）。

### 6.3 入库与 ohc 生成

- 每集 remux 成独立 MP4 文件，作为 media_item 落 hub 媒体库（经 hub 既有导入端点）；一集一文件（BUG-720/1051）。
- 调 `POST /api/media/ohc`（body 按 `CreateOhcReq`：`{title, items:[{itemId, season, episode, base?, total?}]}`）生成 schema=2 虚拟索引。
- `base=0`、`total=文件大小`（单集整文件）；hub 写 `file/base/total/seekable=true`，`codec/playable` 由准备期 `ffprobe` 实测回填（真源 ohc-format.md §4.5）。
- 之后 hub 原生 `/ohc/meta` + `/ohc/segment/:id/:n` 206 直投 + `ended` 连播；插件不参与播放。

### 6.4 封面入库与离线可见（BUG-1151）

- 入库任务从 `detail.cover` 取源站封面，经通用 `image-proxy` 发现式取字节（与 `/image` 展示链路同一套，不硬编码图床），写到 daemon 下载根内的 `<out>/<id>/cover.<ext>`；固定文件名 + `source:local` 的 `source+path` 幂等键保证重复入库不产生重复 photo 项。
- 字节写盘后经 `POST /api/media/items` 登记 `kind:'photo'`（内容 hash 由 daemon 当场计算）；再 `PATCH /api/media/series/:id` 写 `coverItemId` 为剧级封面，并对本批每集 `POST /api/media/episodes/:id/images` 挂同一 photo item 作为集级图片位。插件不得直写 `library.db`。
- 封面失败（无 cover / 解码失败 / 登记失败）只写任务 note 与结果 `coverState`（`missing` / `failed` / `ok`），**不阻断视频入库**；再次入库即封面重试入口，不得静默当成功。
- 宿主已有封面回退链 `resolveSeriesCover`：`coverKind==='photo'` 时直接读本地 photo item 的 raw 字节，源站 `poster` 仅兜底（见 `tauri-shell/src/lib/episodePresentation.ts`）；因此显式写 `coverItemId` 后，断网刷新仍可显示本地封面，不需要新增前端分支。

## 7. 展示内容与字段

### 7.1 配置字段（用户手动输入）

| 字段 | 来源 | 用途 |
|---|---|---|
| `baseUrl` | 用户手动编辑 `config.json` / `POST /config` | 站点主页地址（可变，不绑定） |
| `paths.list/detail/playback` | 默认模板 + 用户可改 | 请求路径拼装 |
| `proxyUrl`（**已废弃**） | ~~插件私有配置~~ → daemon 注入 | 代理**不是**插件私有字段。插件只声明 `proxy_support="optional"`；值在代理面板动态通道保存于 daemon，spawn 时注入 `ORIG_PLUGIN_PROXY` 供插件出网（裁定见 `decisions/plugin-usable-catalog-2026-11-19.md §4.7`） |
| `headers` | 用户输入 | 附加请求头（可选） |

### 7.2 列表/详情字段

| 字段 | 映射 | 用途 |
|---|---|---|
| `id` | 源站视频 id | 详情/playback 入参占位 |
| `title` / `desc` / `cover` / `score` | 源站列表/详情字段归一化 | 展示；`cover` 同时在入库时转成本地 photo item（§6.4） |
| `episodes[].ep/title/duration` | 源站分集 | 选集、入库范围 |
| `codec.{video,audio,width,height,duration_ms}` | `ffprobe` 实测 | ohc 逐集字段（ohc-format.md §4.5 / schema=3 记录字段见 §4.2） |

## 8. 状态定义（硬判据）

| 代号 | 结论 | 判据 |
|---|---|---|
| **M1** | 主页地址可变不绑定 | 仓库零预置 baseUrl；用户手动输入；换站只改配置不改代码 |
| **M2** | C 方案双链路 | `/prepare`（在线准备）+ `/ingest`（入库 ohc）均实现 |
| **M3** | 脱敏 | 仓库内零具体站点域名/品牌；站点特征仅运行期存在于用户本机 |
| **M4** | 在线播放收敛为「准备期洗流 + 原生直投」 | 无 hls.js/MSE/SourceBuffer；播放期 ffmpeg=0；remux 仅在准备期 |
| **O1** | ohc 合规 | `schema=2`、`items[].file/base/total/seekable/playable` 齐备；`seekable=true` |
| **M7** | 图片与数据同入库 | 封面下载并登记为本地 photo item，写剧级 `coverItemId` 与集级图片位；失败显式 `coverState`，不静默降级为「仅展示」 |

## 9. 接口请求

- 插件侧对外仅经 daemon 代理：`/api/plugin/stream-ingest/{config,health,list,detail,tasks,prepare,ingest}`（方法见决策档 §5）。
- 插件对源站：`baseUrl + paths.*` 拼装，带可选代理与附加头；响应字段做容错归一化（缺失按默认，不整包失败）。
- 插件对 hub：`POST /api/media/ohc` 生成索引；媒体落库走 hub 既有导入端点（不经插件私有写库）。
- 站点地址、代理、鉴权头值均为运行期用户输入/源站响应，不落仓库。

## 10. 刷新频率

- 插件页 `dataSource` 每次打开拉一次（无轮询）。
- 入库进度：插件以 `provides:["tasks"]` 暴露 `GET /tasks`，daemon 既有 2s activity 节拍聚合；离散完成事件可 push（interfaces.md §1.6）。
- 无 SSE / 无插件内部定时器轮询源站。

## 11. 后端逻辑

- 插件 service（Node.js 单文件 + 内部分模块）：配置、HTTP 客户端（代理）、m3u8 解析、AES-128 解密、分片并发下载、`concat` + `ffmpeg -c copy` remux、`ffprobe` 探测、hub 导入与 ohc 生成编排、任务进度。
- hub 侧零改动：ohc 三端点、媒体库导入、原生播放器均为既有能力（F1）。

## 12. 原型与视觉稿

- 无新增视觉；挂载页复用 hub `PageTemplate` + `TemplateRenderer` 的 **`card` 展览卡片布局**（浏览）+ `form`（配置）。宿主提供的卡片视觉即其它功能模块的标准排版，插件零前端代码（BUG-1130；旧档"复用 table 布局"已作废）。
- 字段/按钮见 §4/§5；视觉 token 由 hub 统一提供，视口基准 1200×780（`standards/page-structure-standard.md §0`）。

## 13. 验收判据（反向证伪必须 FAIL + exit 1）

1. `node scripts/verify_stream_ingest.cjs` 常态全绿。
2. `--teeth`：①写入具体域名/品牌 → 红；②预置非空 baseUrl → 红；③加 `MediaSource`/hls.js → 红；④播放期 ffmpeg → 红；⑤ohc schema≠2 或缺字段 → 红；⑥删 `/config` → 红；⑦删除 cover 下载/photo 登记/剧级封面写入任一分支 → 红（BUG-1151）。
3. 打包：`node scripts/package.cjs` 产出 `stream-ingest.ohplug`，内含 `plugin.toml` + `capabilities/` + `ui/` + `server.js` + README；可读回。
4. 文档门禁：`check-docs.py --changed-only docs/design/decisions/stream-ingest-plugin-2026-11-19.md,docs/design/specs/feature-stream-ingest.md` 通过。
5. 用户 dev/bin 验收（真机）：手动输入地址到 `config.json`（或 `POST /config`）→ 插件页浏览出列表 → 点「播放」单集 `/prepare` 可播 → 点「入库」`/ingest` 生成 ohc → `/ohc/meta` 打开即见剧集列表且 `ended` 连播。
6. **布局规格/交付一致（BUG-1130，牙齿）**：`node ../orig-hub/tauri-shell/verify/verify_bug1130_stream_ingest_card.cjs` 全绿——①本文与插件 `ui/list.json` 均不得出现 `layout:"table"`（写回 table 必判红）；②用户端 `<app_data>/plugins/stream-ingest/ui/list.json` 必须 `layout=card` 且 `plugin.toml version==0.2.1`（残留 table/0.2.0 必判红）；③`GET /api/plugins/stream-ingest/ui` 返回 card 布局；④宿主 `PluginUiQuery` 走 card 分支渲染卡片墙。用户 GUI：浏览页为海报主导的展览卡片墙，与其它模块排版一致。
7. **封面入库（BUG-1151）**：`node scripts/verify_stream_ingest.cjs --teeth` 覆盖下载/登记/剧级封面/集级挂图/失败不阻断五类牙齿；`node scripts/verify_bug1151_cover.cjs` 用本地假 daemon 真跑 `ingestCover()`，14/14 验字节写盘、photo 登记、`coverItemId`、集级挂图、幂等与显式失败。真实入库后媒体库有 `kind:'photo'` 行与本地字节，`GET /api/media/series/:id` 的 `coverKind='photo'`、`coverItemId` 指向该行，断网刷新封面仍可见。

## 14. 已知缺口与冲突

| 项 | 状态 |
|---|---|
| git-bug 号未取 | webui 本轮未启动，禁手填；服务可达后由 `scripts/gb_create.py` 自动取号回填（T7） |
| 站点 API 结构差异 | 通过 `paths.*` 模板 + 响应归一化适配；个别站点需用户调模板，不写死 |
| 站点鉴权/登录态 | 超出 MVP；`headers` 提供手动入口，后续如需要另立档 |
| 沙箱不能跑 WebView2 GUI | 真实插件页与播放终验交用户双击 bin |
| 具体站点特征 | 永远不进仓库（M3）；运行期由用户输入，符合 M1 |

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 主页地址可变不绑定；用户手动输入，仓库零预置 baseUrl、零具体域名 | §1 / §7.1 / §8；决策档 §4.1 | 「主页地址是可变的，不绑定。需要的地址手动输入变更」 |
| `M2` | 按 C 方案双链路：`/prepare` 在线准备 + `/ingest` 入库 ohc | §3 步骤 4/5 / §6.3 | 「其他按照 C 方案实现」 |
| `M3` | 脱敏：仓库零站点域名/品牌；站点特征仅运行期在用户本机 | §8 / §14；验收 §13.2 | 「注意脱敏，不要把4相关的内容写入项目」 |
| `M4` | 在线播放收敛为「准备期 `-c copy` 洗流 + 原生 Range 直投」，无 MSE、播放期 ffmpeg=0 | §6.2 / §6.3 / §8 | 本轮代码前置取证（A′ + 前端无 hls 栈） |
| `M5` | hub 插件页由宿主统一模板渲染，插件零前端代码；浏览页为 `card` 视频展览卡片墙、配置页为 `form`（2026-11-20 九点反馈第 1/5 点升级；原「单页单布局 table」已被 BUG-1130 作废） | §2 / §4 / §5 / §12；`ui/list.json`(card) + `ui/config.json`(form) | 初版「hub 插件页单页单布局 ⇒ UI 收敛为一个 table」；2026-11-20「列表在源页面像文本，不像视频展览页面，请重新设计」+「在线流入库的标题,TAB,列表都不符合APP设计」；2026-11-21 BUG-1130 修规格过期与用户端旧包 |
| `M6` | 规格与交付一致：文档写 card，用户端实际安装版本就必须 card（0 容忍 table/旧包残留） | §12 / §13.6；BUG-1130 处置 | 「在线流入库的样式问题还没修复，规范没有吗？其他功能模块的排版就是标准」——规格过期 + 用户端 v0.2.0 旧包未升级 |
| `M7` | 封面不是纯展示字段：入库即下载字节、登记 photo item、写剧级封面与集级图片位；失败显式且不阻断视频 | §5 / §6.4 / §7.2 / §8 / §13.7；BUG-1151 处置计划 | 「在线流入库 1. 图片和数据没有入库媒体库」——旧规格写 `cover 仅为展示，不落库`，与用户诉求冲突，本次以用户诉求修订 |
