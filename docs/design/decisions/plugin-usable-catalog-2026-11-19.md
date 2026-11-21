---
status: decided
topic: governance
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19「发现问题在线流入库安装了，但是设置没有对应设置，插件Navi也没对应的浏览，那么入口呢？整体设计有严重缺陷」+「hub管理列表指向2个插件可安装地址，APP显示列表点击可安装」+「在线流入库 v0.1.0 仍然异常,没有浏览,没有入口,完全不可用. 完全NG」）
decided-at: 2026-11-19
landed-in: download-engine/crates/orig-daemon/src/{state.rs,plugins.rs,routes.rs,main.rs}、tauri-shell/src/shell/pluginNav.ts、tauri-shell/src/components/SettingsPanel.tsx；2 个 GitHub 仓库 origadmin/orig-hub-plugin-{cdn-accel,stream-ingest}
superseded-by: —
scope: 修复 .ohplug 注册表插件「装上即死条目」的断链（侧栏入口 / 视图可达 / 启停白名单 / 进程拉起 / 代理放行 / 安装即启用 / daemon 重启恢复），并新增 hub 管理列表指向 2 个可安装地址、APP 点击安装。
enforced-by: 改插件启停/进程/侧栏/设置页前先对齐本文 §3 / §4；「装上必须可用」为硬判据——新装 service 插件必须能侧栏可见、可点开、进程可拉起、代理可用，否则判红。
ref: docs/standards/interfaces.md §1.1-§1.7；docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md；docs/design/decisions/stream-ingest-plugin-2026-11-19.md；git-bug 号待 webui 可达后补（禁手填）。
---

# 插件「装上即可用」修复 + 可安装目录 · 架构裁定

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 用户实测发现「在线流入库装上了但设置没对应项、侧栏 Navi 没浏览、没有入口」——判定为**严重设计缺陷**，推翻我上一轮「hub 零改动即可用」的结论 | 本档 §1 / §2 | 「发现问题'在线流入库'安装了，但是设置没有对应设置，插件Navi也没对应的浏览，那么入口呢？整体设计有严重缺陷」 |
| `M2` | 2 个插件项目 = cdn-accel + stream-ingest；在 GitHub 组织 origadmin 下建 2 个独立 public 仓库，Release 提供 .ohplug 附件 | 本档 §5；仓库已建并推送 | 「就是你说的1的两个」「组织下 2 个独立 public 仓库」 |
| `M3` | hub 侧维护可安装目录（指向 2 个 Release 的 .ohplug 直链），APP 显示列表并点击安装 | 本档 §4.4 / §5 | 「hub管理列表->指向2个插件的可安装地址，APP需要显示列表并点击可以按照」 |
| `M4` | 修复必须覆盖全部 5 处断链，不能只修侧栏显示；单主人纪律不变（daemon 是进程唯一主人） | 本档 §2 / §4 | 本轮代码前置取证（Explore 诊断） |
| `M5` | 用户按编号验收回「**完全 NG**：没有浏览、没有入口、完全不可用」——推翻上一轮「全绿」结论。根因：静态字符串检查只证明「代码里有这段字」，不证明运行时状态。真实断链是**安装后 `enabled=false` 且无人置位**：两条安装路径都只 install + notify，设置页对注册表插件无启用开关，`get_plugin_ui` 在 `!enabled` 返回 409 ⇒ 侧栏无入口 / 插件页 409 / 进程未起 / 代理 403 同时成立 | 本档 §1b / §3.5 / §4.5 / §6 | 「在线流入库 v0.1.0 仍然异常,没有浏览,没有入口,完全不可用. 完全NG」 |
| `M6` | **推翻 §4.4/§8「默认 enabled=false、安装契约不变」的旧裁定**：对注册表 service 插件，「装上即可用」要求安装即启用并拉起进程；`enabled=false` 只保留给用户**显式停用**后的状态。daemon 重启须恢复已启用插件进程，否则重启 APP 又变死条目 | 本档 §3.5 / §3.6 / §4.5 | M5 根因推导；原裁定「装完用户去设置页启用」的前提（设置页有启用开关）根本不成立 |
| `M7` | 验收从静态字符串检查升级为**真实 daemon HTTP 端到端探测**：起独立端口的 daemon，实测 install → enabled → ui 非 409 → 侧栏字段 → service 起 → 代理通；`--teeth` 注入「安装后不启用」必须判红 exit 1。静态检查仅作补充，不得作为「可用」的唯一证据 | 本档 §6 / §7 | M5：上一轮 18/18 静态全绿但用户实测完全不可用 |
| `M8` | 用户二次验收报 3 症状：① CDN 加速 422（我给 library 型显示了它不该有的启用按钮，后端正确拒绝非 service 启停）；② 在线流入库 422 `baseUrl not configured`（配置表单 `ui/config.json` 在包里存在但 hub 无打开入口，用户无处填站点地址）；③ 疑代理、问代理为何不可配。裁定：**422 不是代理问题**（实测 `/api/plugin/<id>/list` 因 baseUrl 空主动返回）；插件 proxyUrl 在配置表单按需填，hub 全局/独立代理设计（BUG-935）不变；library 型不显示启停按钮而是如实标注能力组件状态 | 本档 §1c / §4.6 / §9 | 「CDN 加速 422…」「在线流入库 422…检测是不是代理导致的,而且代理为什么没法配置?」「不需要启用吗?这是正常功能啊」「现在不都是按需配置吗? 核心设计不变啊」 |
| `M9` | 用户对配置入口「1 和 3 讲的不是一回事吗？都是配置里的？2 个都可以」⇒ 不纠结入口形态，采用**通用声明式多 UI 页**：插件 `ui/` 下存在 `config.json` 即自动获得「配置」页签，零逐插件硬编码；hub 按约定探测，不改插件包 | 本档 §4.6 | 「1和3讲的不是一回事吗? 都是配置里的? 2个感觉都可以」 |
| `M10` | 用户第三次验收 **全部 NG / 正确率 0**，直接否定 M8 的代理处置与 M9 的承载方式：`proxyUrl` 放插件私有 `config.json`、以及把它理解成代理面板新增第四渠道，**都是错的**。正解是「插件需要代理，注册支持」——这是早就确定的核心设计，插件一切动态，缺后端就由 daemon 支持 | 本档 §1d / §4.7 / §6 判据 14–17 | 「全部NG,代理配置没有'在线流入库'配置. 违反核心设计,实现混乱全部NG. 正确率0」+「不是新增,是插件需要代理,注册支持. 这是早就讨论确定的核心设计.你到底理解没有? 插件一切都是动态的.」+「明确1点,这个有没有后端? 没有后端应该通过daemon支持.」 |
| `M11` | 代理真链路定为：manifest `proxy_support` 三态声明 → 安装入注册表 → 代理面板按注册表动态生成 per-plugin 通道（不按插件名硬编码、不新增固定第四卡）→ daemon 按全局/独立策略解析有效值并注入 `ORIG_PLUGIN_PROXY` → 插件进程读取注入值出网。`proxy_support=none` 的插件绝不注入；Global 模式通道锁定派生，Independent 模式三档可编辑；改配置须重启在跑的 service 插件才算真生效 | 本档 §4.7；`config.rs` / `state.rs` / `routes.rs` | BUG-907 原始定义（插件元数据代理字段 + 每插件独立开关 + 全局统一 + 细节覆盖）+ M10 用户裁定 |
| `M12` | 用户实测「可安装目录」点安装报 502，质疑「你都不验证的吗?」。真实取证：GitHub 直链 200，但会话 `HTTPS_PROXY=127.0.0.1:7001` 的 CONNECT 隧道 502；`reqwest::Client::new()` 继承 env 代理，而 hub 配置的全局代理是关闭的（httpEffective=null）。裁定：**daemon 出网代理真源只能是 daemon 配置**，未配置就 `no_proxy()` 显式直连（BUG-1097） | 本档 §1e / §4.8；`routes.rs::post_plugin_install_from_url` | 「CDN 加速: 502 Bad Gateway: download plugin: error sending request for url…」+「你都不验证的吗?」 |
| `M13` | 同一轮第二个症状「服务返回错误（422），请稍后重试」= stream-ingest 未填 `baseUrl` 时 `/list` 的 422 被 `describeUiError` 压成通用文案，页面无任何配置引导。裁定：宿主按声明式 `pages` 元数据（含 config 页）+ 原始 `^422` 给通用「去配置」CTA，**零逐插件分支**（BUG-1098） | 本档 §1e / §4.9；`TemplateRenderer` / `PageError` / `PluginPage` | 「服务返回错误（422），请稍后重试」+「你都不验证的吗?」 |

## 1. 触发诉求与现状取证

用户安装 `stream-ingest` `.ohplug` 后，APP 呈现为一个**死条目**：设置页无对应设置、侧栏无浏览入口、点不开、进程不跑。诊断为 5 处断链（均为本轮只读取证，证据精确到行）：

| # | 断链 | 证据 |
|---|---|---|
| F1 | 侧栏过滤 `(p) => p.ui && p.enabled`（`shell/pluginNav.ts:47`），service 型无 `ui` 字段被剔除；且 `enabled` 对注册表插件根本置不了（F3） | `pluginNav.ts:47`、`Sidebar.tsx:583-597`、`MainLayout.tsx:259` |
| F2 | 视图分支其实存在（`MainLayout.tsx:596-605` 的 `isPluginView → PluginPage`），但因 F1 无入口而永远到不了 | `MainLayout.tsx:543-615`、`PluginPage.tsx:21` |
| F3 | 启停/重启端点卡在 `PLUGINS.iter().any(|p| p.id == id)` 编译期白名单 → 注册表 id（如 stream-ingest）返回 404，无法 enabled；且启用逻辑硬编码 `st.tg_start()`，无通用 spawn | `routes.rs:2636/2644/2691/2659/2711` |
| F4 | daemon 无任何 spawn `manifest.entry` 的代码（`Command::new` 仅见 `firewall.rs:90` 测试），service 插件装上不能跑 | 全仓 grep；`state.rs:704-880` 只有 tg 专用 |
| F5 | 代理 `any_plugin_data` 要求 `entry.enabled`（`routes.rs:2872`），但 F3 置不了 → 代理不可用；设置页对注册表插件只有装/卸（`SettingsPanel.tsx:2099-2129`），无设置区 | `routes.rs:2860-2884`、`SettingsPanel.tsx:907/2099-2129` |

**结论**：我上一轮把「hub 零改动」当交付目标，却没验证插件装上后能否被访问/拉起——这是根本错误。本轮修正以「装上必须可用」为唯一判据。

## 1b. 上一轮交付后的真实断链（M5，用户实测完全 NG）

上一轮静态检查 18/18 全绿，但用户双击 APP 后 `stream-ingest` 仍「没有浏览、没有入口、完全不可用」。逐行复核运行时状态，发现 F1–F5 之外还有 3 处**更靠前**的断链——插件在装上那一刻就是 disabled，后面所有修复都到不了：

| # | 断链 | 证据（精确到行） |
|---|---|---|
| F6 | 两条安装路径（本地 `post_plugin_install` `:2894`、目录 `post_plugin_install_from_url` `:2084`）装完只 `install` + `notify_config_changed`，**从不置 `enabled=true`**；`PluginRegistry::install` 默认 `enabled=false`（`plugins.rs:279`） | `routes.rs:2112-2126`、`routes.rs:2900-2920`、`plugins.rs:279` |
| F7 | 设置页对注册表插件**只有「打开/卸载」，没有启用开关**（`SettingsPanel.tsx` 注册表行无 enabled toggle），用户装完无处可点启用 | `SettingsPanel.tsx` 注册表插件行 |
| F8 | daemon 启动不恢复注册表插件进程（`plugin_children` 初始化为空，全仓无「按注册表 enabled 重新 spawn」的代码），即便手动启用，重启 APP 后又变死条目 | `state.rs:425`、`plugin_children` 仅 `put_plugin_enabled` 一处写入 |

**根因定性**：错误在 §4.4/§8 的旧裁定「安装默认 disabled、契约不变」，它假设「用户装完会去设置页启用」，而该启用开关从未存在（F7）。静态检查查的是「`set_enabled` 函数存在」「安装按钮存在」，没有查「安装后端到端 `enabled` 是否为 true」，所以全绿却完全不可用（M7）。

## 1c. 装上可用后的二次验收症状（M8，用户实测）

装后启用问题修复、用户二次双击后报 3 个症状，逐条真实探测（运行栈 `127.0.0.1:19786`，只读）取证：

| 症状 | 真实响应 / 状态 | 定性 |
|---|---|---|
| CDN 加速 422 `plugin cdn-accel is not start/stop-able (kind != service)` | `/api/config` 显示 cdn-accel `kind=library`、`proxySupport=none`、`enabled=false`；后端 `put_plugin_enabled` 对非 service 返回 422 是**正确契约**（它没有进程可启停） | 我上一轮给所有注册表插件都渲染了启用开关（§4.2），library 型点了必 422 —— UI 呈现错误，非后端错误 |
| 在线流入库 422 `服务返回错误（422）` | `GET /api/plugin/stream-ingest/list` → 422 `{"error":"baseUrl not configured"}`；`/health` → `configured:false`；`/config` → `baseUrl:""` | **不是代理导致**（M8）：插件因站点地址为空主动拒绝。深层因：`ui/config.json`（form 含 baseUrl/proxyUrl）在包内存在，但 manifest 只挂 `ui/list.json`，hub 无入口打开配置表单 ⇒ 用户无处填 |
| 代理为何没法配置 | 全局代理 `socks5://127.0.0.1:7897` 已启用；`channelsEditable=false` 因 `strategy=global`（BUG-935「全局/独立互斥」裁定，全局模式下通道派生、不许单配） | hub 出口代理是「按需」设计：全局模式共用一个地址，独立模式才可分通道——设计不变。插件访问站点用的 `proxyUrl` 是**另一套**，在插件配置表单里按需填（随配置入口解决） |

**结论（M8 当时定性，代理一条已被 M10 推翻）**：三个症状中，仅「在线流入库配置入口缺失」是真缺陷（F9）；CDN 是我引入的 UI 错误（F10）；代理当时被我误判为「用户对两套代理的混淆、设计无需改」——M10 明确否定，见 §1d。

| # | 断链 | 证据 |
|---|---|---|
| F9 | 插件 `ui/config.json` 存在但 manifest 只挂 `ui/list.json`，hub 无打开入口 ⇒ baseUrl 永远空 ⇒ `/list` 恒 422 | `orig-hub-stream-ingest/ui/config.json`、`plugin.toml:8`、`get_plugin_ui` 只读 `manifest.ui` |
| F10 | 设置页对所有注册表插件显示启用/停用开关（我上一轮 §4.2），library 型点击 → 后端 422 | `SettingsPanel.tsx` `toggle-local-plugin-<id>`、`routes.rs put_plugin_enabled` 非 service 分支 |

## 1d. 第三次 NG：代理不是插件私有表单，是注册支持（M10，用户实测正确率 0）

用户装好插件后打开「网络与代理」，**看不到「在线流入库」这一项**；我此前两轮处置分别是「把 `proxyUrl` 塞进插件私有 `config.json`」和「把它当成代理面板新增第四渠道卡」，都被用户直接否定：

| # | 错误处置 | 为什么错（M10） |
|---|---|---|
| F11 | stream-ingest 私有 `ui/config.json` 里的 `proxyUrl` 字段 + `lib/hls.js` 自行 CONNECT | 代理配置**不属于插件私有数据**；插件只声明「我需不需要代理」，值由宿主统一持有并注入。私有表单违背「插件一切动态」和集中代理治理 |
| F12 | 把诉求理解为「代理面板新增一个固定第四渠道卡」并来问是不是 | 插件是**动态注册**的，渠道数随已装插件声明变化；固定第四卡等于硬编码一个插件名，正是用户说的「不是新增」 |
| F13 | `ProxySupport` 只驱动 UI 上一句「支持代理」文案，`proxy_support` 从不参与后端取值 | 声明了却不注入 = 声明无用；没有后端支持等于没实现（用户明确：没有后端就由 daemon 支持） |

**用户原话锚点**（逐字可回看）：

> `全部NG,代理配置没有"在线流入库"配置. 违反核心设计,实现混乱全部NG. 正确率0`

> `不是新增,是插件需要代理,注册支持. 这是早就讨论确定的核心设计.你到底理解没有? 插件一切都是动态的.`

> `明确1点,这个有没有后端? 没有后端应该通过daemon支持.`

**核心设计出处**（只读取证，非本轮新发明）：

- BUG-907：插件 = 本地能力包（TG/ffmpeg 都是）；每个插件独立开关代理、互不影响；工具读取插件元数据里的代理支持字段决定是否显示/禁用；全局统一代理 + 每插件/任务细节覆盖；`PluginManifest.proxy_support` 三态 `none | optional | required`。
- `docs/design/architecture/plugin-standalone-and-db-separation-2026-10-30.md`：daemon 管注册表、生命周期、代理、聚合；前端动态 TAB + 模板渲染，不认识任何具体插件。
- `docs/design/decisions/cdn-accel-plugin-2026-11-14.md`：hub 只建一次通用能力/Hook 消费层，同类插件零 hub 改动；服务端禁止按插件名写分支。
- `docs/standards/interfaces.md §1.6`：所有插件通过注册支持请求捕获或主动推送，服务端不得按插件名分支。

## 1e. 第四次实测：安装 502 与 422 通用文案（M12/M13）

用户第四次按编号验收直接给两个红：① CDN 加速安装 502；② 在线流入库 422 只给通用文案。用户质问「你都不验证的吗?」——此前验收只覆盖本地 `.ohplug` 安装，没真打目录直链，这是验收面缺口，本轮补真实 HTTP 复现与反向证伪。

| 症状 | 真实探测 | 定性 |
|---|---|---|
| 安装 CDN 加速 502 | 直链 `curl --noproxy '*'` = 200（5.3s）、7897 代理 = 200（1.7s）、会话代理 7001 = CONNECT 502；`POST /api/plugins/install-from-url` 真复现 502/21s。`/api/config` 的 `globalEnabled=false`、`httpEffective=null` | `reqwest::Client::new()` 继承 GUI 进程 env 代理（BUG-1097）。**代理真源必须是 daemon 配置**，没配就 `no_proxy()` 直连；配了就用 `effective_http_url()`（socks5→socks5h 远端 DNS），与 `verify_proxy()` 同口径 |
| 在线流入库 422 | `/api/plugins/stream-ingest/ui?page=main` = 200 且 `pages=[main,config]`；`dataSource=/api/plugin/stream-ingest/list` → 422 `baseUrl not configured`；`PageError` 经 `describeUiError` 只显示 `服务返回错误（422），请稍后重试` | 声明式页面的**前置条件未满足**，不是不可恢复错误（BUG-1098）。宿主已有 `pages` 元数据 ⇒ 按 `^422 + config 页存在` 给通用「去配置」按钮，零逐插件硬编码；没有 config 页时不许造按钮 |

**判据补充**：安装链路必须在“坏 env 代理 + hub 未配代理”下真实返回成功；422 引导必须能被反向证伪（删 CTA/删 422 分支判红）。两者都进 verifier，不再用静态字符串当结论。

## 2. 修什么、不修什么

- **修**：F1–F13 全部断链（含 M5 安装即启用/重启恢复、M8 配置入口/library 呈现、M10 插件代理注册支持）；新增可安装目录与 APP 点击安装；补规格与运行时验收。
- **不修**：不改播放投递 A′ / 播放期 ffmpeg=0 等既有裁定；不动 TG 单主人语义（通用进程管理沿用「daemon 唯一主人」）；不把具体站点域名写进任何仓库（延续脱敏 M3）；**不改 hub 全局/独立代理的顶层互斥设计（BUG-935）**——插件代理作为**按注册表动态生成的通道**接入同一策略，而不是新造第四套代理形态；不实现 cdn-accel 的 resolver 能力消费层（T02 另案，本轮只如实标注其脚手架状态）。

## 3. 后端设计（engine）

### 3.1 PluginRegistry 增 `set_enabled`
- `plugins.rs::PluginRegistry::set_enabled(id, bool) -> Result<(), InstallError>`：改 `entries` 中对应项的 `enabled`，写回 `plugins.toml`（复用 install 的 save 逻辑）。未知 id 返回 404 语义。

### 3.2 AppState 增通用注册表插件进程表
- 新增 `plugin_children: Mutex<HashMap<String, Child>>`（id → 子进程句柄），`new()` 初始化为空。
- 新增方法：
  - `registry_plugin_start(id, entry: &RegistryEntry) -> io::Result<bool>`：解析 `manifest.entry`（形如 `node server.js`）为程序 + 参数；程序是相对路径时相对插件目录 `<plugins_root>/<id>/` 解析；注入 `ORIG_PLUGIN_DATA_DIR=<plugin_data_dir(id)>` 与 `ORIG_PLUGIN_PORT`（从 `service.base_url` 取端口）；`hidden_tokio_command` 无窗口拉起、`kill_on_drop(true)`；输出落 `logs/plugin-<id>.log`；已监听则不重复拉起。
  - `registry_plugin_stop(id)`：从表取 Child 并 kill + wait，移除。
  - `registry_plugin_restart(id, entry)`：stop 后 start。
- 插件目录/data 目录来源：`plugins_dir()` / `plugin_data_dir(id)`（沿用 `plugin-standalone-and-db-separation` D3：`app_data_dir()/plugins/<id>`）。

### 3.3 启停/重启端点去白名单分派
- `put_plugin_enabled`（`routes.rs:2631`）：先查 `PLUGINS` 静态表；**未命中则查注册表**：`registry.find(id)`。注册表 service 插件走 `st.registry_plugin_start/stop` + `registry.set_enabled`；静态 TG 分支保持不变（兼容）。
- `post_plugin_restart`（`routes.rs:2687`）同理：注册表分支走通用 restart；静态分支保持不变。
- 两者均在成功后 `notify_config_changed("plugin_enabled")`。

### 3.4 代理放行
- `any_plugin_data`（`routes.rs:2860`）已按注册表 `service.base_url` 转发（F5 部分正确）；保持 `entry.enabled` 校验不变——F3 修好后 enabled 可置位，代理自然可用。

### 3.5 安装即启用（M6，推翻 §4.4/§8 旧裁定）
- 新增纯函数 `AppState::activate_registry_plugin(id) -> Result<bool, String>`（放 `state.rs`，复用 `registry_plugin_start`）：读注册表 → 若 `kind=="service"` 且有 `[service]`/`entry` → spawn 进程 + `set_enabled(true)` + 广播。失败原因（如 node 不在 PATH）**带回响应**，不让安装「表面成功、实际死条目」。
- 两条安装路径（`post_plugin_install` `:2894`、`post_plugin_install_from_url` `:2084`）在 `install` 成功后**必须调用**该函数；响应新增 `activated: bool` 与 `activateError`（若有）。
- 保留 `enabled=false` 仅用于用户**显式停用**后的持久化状态；安装路径不再产生 disabled 条目。
- 安装即启用失败 ≠ 安装失败：包已落盘、注册表已登记，用户可在设置页点「启用」重试（§4.5），错误原因如实显示。

### 3.6 daemon 启动恢复（M6，F8）
- daemon 初始化完成、`server` 起监听前，遍历注册表 `entries()`：`enabled && kind=="service"` 的插件逐个 `registry_plugin_start`（幂等，进程表为空时拉起）。
- 恢复失败只记日志 + `lastError`，不阻断 daemon 启动；下次 `PUT .../enabled` 或重启端点可重试。

## 4. 前端设计（shell）

### 4.1 侧栏入口放行
- `shell/pluginNav.ts:47`：过滤条件从 `(p) => p.ui && p.enabled` 改为 `(p) => p.enabled && (p.ui || p.hasService)`——有声明式 UI **或** 有 service 的已启用插件都生成 `plugin:<id>` 侧栏项，label 用 manifest.label。

### 4.2 设置页动态设置区 + 打开插件页 + 启停开关
- `SettingsPanel.tsx` 注册表插件区（`:2099-2129`）：每项增加「打开插件页」按钮（导航到 `plugin:<id>`）；若 `ui` 存在可渲染 `PluginPage` 链接。设置项由插件页的声明式 form 承载（stream-ingest 的 `config.json` 契约样例），不新增静态表单。
- **仅 `kind=service` 的注册表插件增加「启用 / 停用」开关**（M6/F7/F10）：调 `setPluginEnabled(id, {enabled})`，用于安装即启用失败后的重试、以及用户主动停用。非 service（library/binary）**不渲染此开关**——它们没有进程可启停，渲染出来点了必 422（F10）。library 型卡片如实标注「能力组件 · 随包生效」，不提供会 422 的动作。

### 4.3 视图分支
- `MainLayout.tsx:596-605` 的 `isPluginView → PluginPage` 已就绪，无需改；F1 修好后可达。

### 4.4 可安装目录 + 点击安装
- daemon 新增静态可安装目录（构建期常量，指向 2 个 GitHub Release 的 .ohplug 直链），经 `GET /api/plugins/catalog` 暴露：`[{id,label,url,version,desc}]`。
- APP 设置页插件区新增「可安装插件」列表，点击某项的「安装」→ 前端先下载 .ohplug 到临时文件（Tauri fs/download 或 HTTP fetch 落盘），再复用既有 `installPlugin(localPath)` 走本地安装契约（BUG-808/801 裁定 B：daemon 只接受本地包路径）。
- 安全：下载走 HTTPS Release 直链；安装仍走 sha256 校验。**但 default enabled=false 旧裁定已作废（M6）**：对 service 插件，daemon 装完即调用 `activate_registry_plugin` 启用并拉起；前端安装响应回来后 `loadCatalog()` + 等待 config 事件刷新侧栏即可，不再需要（也不存在）手动启用开关。

### 4.5 声明式多 UI 页：配置入口（M8/F9/M9）
- **约定探测，零插件改动**：插件 `ui/` 目录下若存在 `config.json`（合法 UI 模板，layout=form），hub 自动为它生成「配置」页签；不要求插件 manifest 增加字段，不放宽现有 `get_plugin_ui` 的路径校验（`read_ui_template` 的 `sanitize` + 白名单仍逐页生效）。
- 后端 `GET /api/plugins/:id/ui?page=<name>`：`page` 缺省 = `manifest.ui`（主浏览页）；`page=config` 且 `ui/config.json` 存在 → 返回该表单模板。响应新增 `pages: [{id,label,path}]`（主页 + 配置页，仅列出真实存在的模板），供前端渲染页签。任一页缺失/非法不伪造——只列真实存在的。
- 前端 `PluginPage`：按 `pages` 渲染页签（单页则不显示页签条，保持原样）；切页重新 `fetchPluginUi(id, page)`。form 页由现有 `TemplateRenderer` 的 `form` 布局渲染，保存走 `actions[0].path` → 插件 `POST /config`。保存成功后自动切回主浏览页并刷新（baseUrl 生效后 `/list` 不再 422）。
- 空态引导：主浏览页数据源返回 `baseUrl not configured` 一类「未配置」错误时，直接给出「去配置」入口跳配置页签（不让用户对着通用 422 文案猜）。
- 安全：配置页路径仍受 `validate_ui_template` 约束（所有 path 必须以 `/api/plugin/<id>/` 开头）。**上一句「插件 proxyUrl 由插件自身使用、不经 daemon」已被 M10 推翻，见 §4.7。**

### 4.7 插件代理注册支持（M10/M11，**取代 §4.5/§4.6 中的代理处置**）

**唯一链路**（缺任何一环都判 NG）：

```txt
plugin.toml: proxy_support = none|optional|required
  → 安装入注册表（plugins.toml，唯一真相源）
  → GET /api/config.proxy.pluginProxies 按注册表动态生成（支持代理的插件自动出现）
  → PUT /api/config/proxy 的 pluginProxies{id:{mode,url}} 保存（与全局/独立策略一致）
  → daemon registry_plugin_start 解析有效值并注入 ORIG_PLUGIN_PROXY / ORIG_PLUGIN_PROXY_SOURCE
  → 插件进程读取注入值出网（stream-ingest 不再有私有 proxyUrl）
```

**判据**：

1. **动态注册**：代理面板的插件通道集合 = `registry.entries().filter(proxy_support!=none)`。新增一个声明代理的插件 = 丢一个包，代理面板自动多一项；`routes.rs` / `SettingsPanel.tsx` 里**不得出现任何具体插件 id 分支**。固定第四渠道卡、按名字特判都判红（F12）。
2. **不私有持有**：插件清单里不写代理地址，插件私有 `config.json` 不含 `proxyUrl`；代理值只存 daemon 配置 `[proxy-plugin.<id>]`（F11）。
3. **策略一致**：Global 模式所有插件通道锁定为派生值（`channelsEditable=false`，携带 per-plugin 字段 400）；Independent 模式每插件三档 `direct/global/custom`，`custom` 必须有本通道地址，`global` 必须有统一地址。缺插件配置时缺省**跟随全局**（BUG-907「optional 默认跟随全局」），不是静默直连。
4. **真注入**：`proxy_support=none` 的插件（如 cdn-accel、ffmpeg）**绝不注入**代理环境变量；`optional/required` 的 service 插件在 spawn 时按有效值注入 `ORIG_PLUGIN_PROXY`，直连时不注入（让「配了」和「实际走了」能分开）。
5. **真生效**：保存代理后，对有效值发生变化且**正在运行**的 service 插件，daemon 走唯一重启入口重启并回报 `applied/restarted/applyError`；没在跑的如实说「下次启动生效」，不谎报。
6. **声明有用**：`proxy_support` 必须同时驱动 UI 显隐与后端注入；只显示文案不注入 = 声明无用（F13）。

**与 §4.5/§4.6 的关系**：多 UI 页配置入口只承载插件**自身业务配置**（如站点 `baseUrl`），**不承载代理**；`ui/config.json` 必须删除 `proxyUrl` 字段。§4.6 中「proxyUrl 由插件自身使用」一句作废。

## 5. 可安装目录（2 个仓库，均已建仓推送 + Release）

| id | label | 仓库 | .ohplug 直链 |
|---|---|---|---|
| cdn-accel | CDN 加速 | `https://github.com/origadmin/orig-hub-plugin-cdn-accel` | `https://github.com/origadmin/orig-hub-plugin-cdn-accel/releases/download/v0.1.0/cdn-accel.ohplug` |
| stream-ingest | 在线流入库 | `https://github.com/origadmin/orig-hub-plugin-stream-ingest` | `https://github.com/origadmin/orig-hub-plugin-stream-ingest/releases/download/v0.2.1/stream-ingest.ohplug`（v0.2.1：浏览页 `layout: card` 视频展览卡片墙；v0.2.0：代理改为 daemon 注入，删私有 proxyUrl，读 ORIG_PLUGIN_PORT） |

注：这两个 URL 是**插件分发地址**（运行期数据），不是站点域名，不违反脱敏约束（脱敏针对的是上一轮分析的具体短剧站点）。

## 6. 反向证伪判据（必须 FAIL + exit 1）

**主判据 = 真实 daemon HTTP 端到端（M7）**：以独立端口 + 独立数据根起 daemon，实测 `install → enabled==true → GET .../ui 非 409 → config.plugins[] 含 hasService 且 enabled → service /health 可达 → 代理 /api/plugin/<id>/list 通`；另测 restart daemon 后进程恢复。静态源码检查只作补充，不得单独作为「可用」结论。

1. 新装 service 插件侧栏**无**入口 → 判红（F1）。
2. 注册表插件 enabled 仍被 `PLUGINS` 白名单 404 → 判红（F3）。
3. daemon 不 spawn `manifest.entry` → 判红（F4）。
4. `PUT .../enabled` 启用注册表插件后 `/api/plugin/<id>/health` 仍不可达 → 判红（F3/F4/F5 综合）。
5. 设置页注册表插件只有装/卸、无「打开插件页」→ 判红（F5）。
6. `GET /api/plugins/catalog` 不含 2 项 / APP 无可安装列表 → 判红（M3）。
7. 任何具体短剧站点域名进仓库 → 判红（脱敏）。
8. **安装后 `enabled` 仍为 false** / 安装不调 `activate_registry_plugin` → 判红（F6/M6）。
9. 设置页注册表插件无启用/停用开关 → 判红（F7）。
10. daemon 重启后已启用插件进程未恢复 → 判红（F8）。
11. **仅靠静态字符串检查通过就宣布可用** → 判红（M7：`--teeth` 必须能注入「装后不启用」并判红 exit 1）。
12. 插件存在 `ui/config.json` 但 hub 无入口读取/无页签 → 判红（F9/M9：`GET .../ui?page=config` 必须返回 form 模板）。
13. library/binary 型插件渲染出「启用/停用」开关（点了必 422）→ 判红（F10）。
14. 代理面板不随注册表动态显示已声明 `proxy_support!=none` 的插件（如装了 stream-ingest 却看不到它）→ 判红（M10/F12；须真实 HTTP 断言 `proxy.pluginProxies` 含该 id）。
15. 代理值出现在插件私有 `config.json` / `lib/hls.js` 的 `proxyUrl` 里，而不是 daemon 配置 → 判红（F11）。
16. 声明支持代理的 service 插件 spawn 后进程环境**没有** `ORIG_PLUGIN_PROXY`（或 `proxy_support=none` 的插件被注入了）→ 判红（F13/M11；验收须读子进程环境/插件自检端点，不能只看源码字符串）。
17. Global 模式能提交 per-plugin 字段、Independent 模式 `custom` 无地址仍保存成功、或保存代理后在跑的 service 插件没重启 → 判红（M11 判据 3/5）。
18. 插件 id 出现在 `routes.rs` / `SettingsPanel.tsx` 的业务分支里（除 catalog 分发 URL 表）→ 判红（M11 判据 1：「插件一切动态」）。

## 7. 落地任务表

| # | 任务 | 状态 |
|---|---|---|
| T1 | 2 个 GitHub 仓库建仓推送 + Release .ohplug | 完成 |
| T2 | 本决策档（含讨论台账） | 本轮 |
| T3 | 后端：registry.set_enabled + AppState 通用进程表 + 启停去白名单 + catalog 端点 | 本轮 |
| T4 | 前端：侧栏放行 + 设置页打开入口 + 可安装列表点击安装 | 本轮 |
| T5 | 验证 + deliver（bin 更新）+ 文档门禁 | 本轮 |
| T6 | git-bug 取号回填（webui 可达后） | 待环境 |
| T7 | M5 修复：安装即启用 `activate_registry_plugin`（两条安装路径）+ daemon 重启恢复 + 设置页启停开关 | 本轮 |
| T8 | M7 运行时验收：独立端口 daemon 端到端探测 + `--teeth` 反向证伪 | 本轮 |
| T9 | M8 配置入口：`?page=config` + 页签 + 保存后刷新 + library 不启停 | 本轮 |
| T10 | M10 后端：`config.rs` 动态 per-plugin 通道 + `state.rs` 注入 `ORIG_PLUGIN_PROXY` + `routes.rs` 暴露/保存/重启生效 | 本轮 |
| T11 | M10 前端：`ProxyView.pluginProxies` + 代理面板按注册表动态渲染 + 编辑器接入 persist/reset + i18n/ui-entries | 本轮 |
| T12 | M10 插件：stream-ingest 删私有 `proxyUrl`、读注入值；重打包发布 + 目录 sha256/版本同步 | 本轮 |
| T13 | M10 验收：运行时端到端含真实插件声明/注入/动态 UI + `--teeth` 反向证伪；release build + check-delivery | 本轮 |

## 8. 红线

- daemon 是插件进程唯一主人；不恢复外部看门狗，不手工 taskkill。
- 启停去白名单不得破坏 TG 静态分支（兼容旧路径 `PUT /api/config/tg`）。
- 安装契约：本地包 + sha256 校验不变；**「默认 disabled」旧约束已作废（M6）**——service 插件装完即启用拉起，`enabled=false` 只来自用户显式停用。
- 脱敏只针对具体短剧站点；插件分发 URL 属运行期数据，可入库。
- 不手填 BUG 号。
- **不得再用纯静态字符串检查宣布插件「可用」**（M7）；必须有真实 HTTP 端到端证据。

## 9. 已知约束与后续（非本轮 NG 主因，如实登记）

- **node 运行时依赖**：stream-ingest 的 `entry = "node server.js"` 依赖用户机器 PATH 有 node。开发机满足；纯桌面发行环境若缺 node，`activate_registry_plugin` 会失败——响应 `activated=false` + `activateError` 如实返回，设置页「启用」按钮可重试，但不会静默伪装成功。彻底解法（随包 node runtime 或改无依赖实现）另案，不在本轮范围。
- **端口环境变量不一致**：daemon 注入 `ORIG_PLUGIN_PORT`（`state.rs`），而 stream-ingest `server.js` 读 `STREAM_INGEST_PORT`（固定 19814）。当前单插件、端口无冲突，功能不受影响；多插件并行时会撞端口。属插件包侧修复（改读 `ORIG_PLUGIN_PORT` 并重新发 Release），不在 hub 本轮范围。
- 上述两项均**不是**用户本轮「没有浏览/没有入口/完全不可用」的根因——根因是 F6/F7/F8（装后不启用），已在本轮修复并以运行时端到端验收钉死。
- **已作废（M10）**：§1c 表格里「插件 proxyUrl 是另一套，在插件配置表单里按需填」以及 §4.6「proxyUrl 由插件自身使用、不经 daemon」两句。正确设计是 §4.7 的注册支持 + daemon 注入；`ui/config.json` 的 `proxyUrl` 字段随 T12 删除。
- **端口环境变量不一致随 T12 一并修**：stream-ingest `server.js` 改读 `ORIG_PLUGIN_PORT`（保留 `STREAM_INGEST_PORT` 兜底），重发 Release 后 hub 目录 sha256 同步；不再作为「另案」长期挂着。
