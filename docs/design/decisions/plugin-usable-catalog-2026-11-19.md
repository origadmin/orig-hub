---
status: decided
topic: governance
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19「发现问题在线流入库安装了，但是设置没有对应设置，插件Navi也没对应的浏览，那么入口呢？整体设计有严重缺陷」+「hub管理列表指向2个插件可安装地址，APP显示列表点击可安装」）
decided-at: 2026-11-19
landed-in: download-engine/crates/orig-daemon/src/{state.rs,plugins.rs,routes.rs}、tauri-shell/src/shell/pluginNav.ts、tauri-shell/src/components/SettingsPanel.tsx；2 个 GitHub 仓库 origadmin/orig-hub-plugin-{cdn-accel,stream-ingest}
superseded-by: —
scope: 修复 .ohplug 注册表插件「装上即死条目」的 5 处断链（侧栏入口 / 视图可达 / 启停白名单 / 进程拉起 / 代理放行），并新增 hub 管理列表指向 2 个可安装地址、APP 点击安装。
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

## 2. 修什么、不修什么

- **修**：5 处断链全修；新增可安装目录与 APP 点击安装；补规格与验收。
- **不修**：不改播放投递 A′ / 播放期 ffmpeg=0 等既有裁定；不动 TG 单主人语义（通用进程管理沿用「daemon 唯一主人」）；不把具体站点域名写进任何仓库（延续脱敏 M3）。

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

## 4. 前端设计（shell）

### 4.1 侧栏入口放行
- `shell/pluginNav.ts:47`：过滤条件从 `(p) => p.ui && p.enabled` 改为 `(p) => p.enabled && (p.ui || p.hasService)`——有声明式 UI **或** 有 service 的已启用插件都生成 `plugin:<id>` 侧栏项，label 用 manifest.label。

### 4.2 设置页动态设置区 + 打开插件页
- `SettingsPanel.tsx` 注册表插件区（`:2099-2129`）：每项增加「打开插件页」按钮（导航到 `plugin:<id>`）；若 `ui` 存在可渲染 `PluginPage` 链接。设置项由插件页的声明式 form 承载（stream-ingest 的 `config.json` 契约样例），不新增静态表单。

### 4.3 视图分支
- `MainLayout.tsx:596-605` 的 `isPluginView → PluginPage` 已就绪，无需改；F1 修好后可达。

### 4.4 可安装目录 + 点击安装
- daemon 新增静态可安装目录（构建期常量，指向 2 个 GitHub Release 的 .ohplug 直链），经 `GET /api/plugins/catalog` 暴露：`[{id,label,url,version,desc}]`。
- APP 设置页插件区新增「可安装插件」列表，点击某项的「安装」→ 前端先下载 .ohplug 到临时文件（Tauri fs/download 或 HTTP fetch 落盘），再复用既有 `installPlugin(localPath)` 走本地安装契约（BUG-808/801 裁定 B：daemon 只接受本地包路径）。
- 安全：下载走 HTTPS Release 直链；安装仍走 sha256 校验 + 默认 enabled=false（既有安装契约不变）。

## 5. 可安装目录（2 个仓库，均已建仓推送 + Release）

| id | label | 仓库 | .ohplug 直链 |
|---|---|---|---|
| cdn-accel | CDN 加速 | `https://github.com/origadmin/orig-hub-plugin-cdn-accel` | `https://github.com/origadmin/orig-hub-plugin-cdn-accel/releases/download/v0.1.0/cdn-accel.ohplug` |
| stream-ingest | 在线流入库 | `https://github.com/origadmin/orig-hub-plugin-stream-ingest` | `https://github.com/origadmin/orig-hub-plugin-stream-ingest/releases/download/v0.1.0/stream-ingest.ohplug` |

注：这两个 URL 是**插件分发地址**（运行期数据），不是站点域名，不违反脱敏约束（脱敏针对的是上一轮分析的具体短剧站点）。

## 6. 反向证伪判据（必须 FAIL + exit 1）

1. 新装 service 插件侧栏**无**入口 → 判红（F1）。
2. 注册表插件 enabled 仍被 `PLUGINS` 白名单 404 → 判红（F3）。
3. daemon 不 spawn `manifest.entry` → 判红（F4）。
4. `PUT .../enabled` 启用注册表插件后 `/api/plugin/<id>/health` 仍不可达 → 判红（F3/F4/F5 综合）。
5. 设置页注册表插件只有装/卸、无「打开插件页」→ 判红（F5）。
6. `GET /api/plugins/catalog` 不含 2 项 / APP 无可安装列表 → 判红（M3）。
7. 任何具体短剧站点域名进仓库 → 判红（脱敏）。

## 7. 落地任务表

| # | 任务 | 状态 |
|---|---|---|
| T1 | 2 个 GitHub 仓库建仓推送 + Release .ohplug | 完成 |
| T2 | 本决策档（含讨论台账） | 本轮 |
| T3 | 后端：registry.set_enabled + AppState 通用进程表 + 启停去白名单 + catalog 端点 | 本轮 |
| T4 | 前端：侧栏放行 + 设置页打开入口 + 可安装列表点击安装 | 本轮 |
| T5 | 验证 + deliver（bin 更新）+ 文档门禁 | 本轮 |
| T6 | git-bug 取号回填（webui 可达后） | 待环境 |

## 8. 红线

- daemon 是插件进程唯一主人；不恢复外部看门狗，不手工 taskkill。
- 启停去白名单不得破坏 TG 静态分支（兼容旧路径 `PUT /api/config/tg`）。
- 安装契约不变（本地包 + sha256 + 默认 disabled）；APP 下载后走既有 `installPlugin`。
- 脱敏只针对具体短剧站点；插件分发 URL 属运行期数据，可入库。
- 不手填 BUG 号。
