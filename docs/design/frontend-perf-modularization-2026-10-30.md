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
# 前端性能与模块化重构设计（含统一通知架构）

- 状态: 已裁定（交接实施）
- 日期: 2026-10-30
- 触发: 用户报「页面卡顿严重，根因模块接口定义混乱、分割不完整」「刷新请求频繁导致全部页面卡顿」「config 反复请求」「底栏状态更新没考虑进去」。本档汇总已裁定决策 + 完整方案 + 处置排期，供接手工程师实施；AI 不再在本轮实现，问题回来再议。
- 关联 BUG: BUG-587（模块边界，待实施）、BUG-588（裸订阅重渲染，已修已交付）、BUG-589（交付守门，已修）、BUG-598（config 反复请求，待实施）。

---

## 0. 一句话定位

卡顿**不是单接口慢**，是「前端响应式扇出 + 模块边界缺失」把每次数据 tick 放大成全树重绘、把配置整份反复拉。性能极致优化的真源是 **BUG-588 + BUG-587 + BUG-598**，与 daemon↔tg 传输层无关（AF_UNIX 已裁定不做）。

---

## 1. 已裁定决策（不可 reopen）

| 编号 | 决策 | 理由（实锤） |
|---|---|---|
| D1 | **保持 daemon / hub / tg 三文件分离** | APP/WEB/API/Service 四模式要求引擎 UI-free 独立部署。`orig-daemon.exe` 本身即无头制品（无任何界面），WEB/API/Service 三模式都靠它；合并进壳 crate 会逼引擎背 Tauri/webview，直接杀死后三种模式。 |
| D2 | **AF_UNIX 不做** | 卡顿在响应式全树重绘（每次 SSE 2s 差分→整壳重绘），与 daemon↔tg 内部链差 5~6 数量级；且 `std::os::unix::net` 是 `#[cfg(unix)]`，原生 Windows 敌对，HTTP-over-UDS 在 Windows 无原生支持需重写传输层。 |
| D3 | **性能真源 = 588 + 587 + 598**，不在传输层 | 见 §2 根因。 |
| D4 | **实施顺序：先 588（已完成）→ 598 → 587** | 588 是小时级手术、立竿见影；598 解耦 config 反复拉；587 是半天级搬家，必须在干净基线上做。 |
| D5 | **交付定义 = `bin/` 产物更新**，不以 5180 dev 页生效为准 | 壳前端内嵌 `tauri.conf.json` frontendDist=`../dist`，dev 页生效≠应用生效。任何「已交付」汇报前 `check-delivery.py` 必须 PASS，FAIL 禁止汇报完成。 |

> 架构结论落档：daemon = 共享无头后端（被所有前端共用）；hub = 众多前端里的「桌面那一个」；tg = 被 daemon 编排的插件。三者仅经 HTTP（19786/19787）通信，hub 对 engine crate 零依赖。

---

## 2. 根因全景（卡顿从哪里来）

### 2.1 响应式扇出（BUG-588，已修已交付）

- `useStore()` 裸订阅（无 selector）= 订阅整店。SSE 每 2s 一拍差分（`activityRev+1`）→ **订阅整店的组件全部重渲染，连带各自整棵子树**，数据没变也照画。
- 实锤 10 处裸订阅（已改 selector）：`MainLayout:64`（整个壳）、`TgPanel:364`（3500 行组件）、`SettingsPanel:349`、`MediaLibraryPanel:221`、`AccountsPanel:38`、`AddDownloadDialog:23`、`DownloadDetailSheet:57`、`DownloadPanel:100`、`DownloadItem:45`、`useGoLibrary:41`。
- 修复：`d8d6030` + `543a327`（验收证据回填），`node verify/verify_bug588.cjs` 静态门禁 PASS，`deliver.sh` 重打壳 `bin/orig-hub.exe` 已刷新（2026-10-30 17:50）。

### 2.2 模块边界缺失（BUG-587，待实施）

- `api/daemon.ts` **763 行**神模块：下载任务、activity 聚合、SSE、`/api/config` 读写、插件启停、代理、分类、fs 目录、health 全在一个文件——下载/设置/插件/底栏四方都从它 import。
- `api/tg.ts` **1010 行**混装会话/登录/监控/缓存；设置页和媒体库都直接调。
- `store/useStore.ts` **1105 行**单店；`MediaLibraryPanel` 一个组件 import 全部 5 个 api 模块。
- 后果：组件被迫广订阅、跨域乱调，无法做到「改一个域不波及其他域」，是 588 之后重绘仍可能失控的结构性根。

### 2.3 config 反复整份拉（BUG-598，待实施）

- 链路（实锤）：`getConfig()` 正确语义只在 `init()` 拉一次，但 `refreshTgState()` 内部又调一次（`useStore.ts:993`）；`refreshTgState` 被 **SSE onConnect（:711）** 与 **`probeTg()` 退避环（:1067–1089，最多 `TG_PROBE_MAX_ATTEMPTS=5`、间隔 1500ms）** 反复触发 → 冷启动 7.5s 内 config 被拉约 6+ 次，**全程零配置变更**。
- `/api/events` 反复 = SSE 断线自动重连（正常保活）；dev HMR 重挂会累积连接（已被 `sseUnsub` 单例守护）。
- daemon **不广播 config 变更事件**（`protocol.rs:404` 的 `SseEvent` 枚举无 config 变体）→ 前端无法「订阅 config 变更」，只能靠重连/探测兜底整份拉，退化成轮询反模式。

### 2.4 交付链（BUG-589，已修）

- 守门 `scripts/check-delivery.py`：bin 三产物构建时间必须晚于全部源码改动，落后 FAIL。
- 一键交付 `scripts/deliver.sh`（前端-only 不加 `--engine`；引擎改才加）。

---

## 3. 统一通知与按需更新架构（核心设计）

### 3.1 用户原始设想（已确认方向）

> 一个总的消息接口，接收到通知，通知内含数据变更点（哪些需要更新），然后当前页面请求对应变更点。更新需要考虑当前显示模块。

### 3.2 现状基础（已落地，复用不新建）

- `/api/events` SSE：单例（BUG-520 落地），全应用一个连接。
- activity 差分 `{rev, rows, removed, sources}`：已做到「收到就合并、零额外 HTTP」。
- **缺口**：① config 无变更事件；② `getConfig` 绑死在 TG 探测环上；③ 前端无「当前显示模块」概念，无法「只对可见模块拉取」。

### 3.3 事件域模型（实施方案）

定义**事件域（domain）**：`download` / `media` / `files` / `config` / `tg-link` / `conn`。

每个 SSE 事件 payload 携带 `change_points: [...]`（受影响域列表），例如：
- activity 事件 → `change_points: [download, media, files]`（按实际变更收窄，不广播无关域）；
- **`ConfigChanged` 事件（新增）** → `change_points: [config]`；
- tg session 事件 → `change_points: [tg-link]`。

### 3.4 ⭐ 补充一：当前显示模块追踪机制（用户未想好，本档补全）

问题：如何知道「当前页面」显示的是哪个域，从而只对它拉取、后台页不白拉？

方案——**可见域注册表**（store 内轻量集合，不进重渲染热点）：

1. 每个域面板 `mount` 时 `registerVisibleDomain(domain)`，`unmount` 时 `unregisterVisibleDomain(domain)`；
2. **分发器（新增 store 动作 `dispatchEvent(event)`）**：SSE 事件到达 → 读 `event.change_points` → **仅对「已注册可见域」触发该域的 fetch**；
3. **未挂载域不 fetch**；该面板下次 `mount` 时主动 `catch-up` 一次（拉一次当前域快照），避免错过窗口期变更；
4. 窗口/标签页 `visibilitychange` 隐藏时视为不可见（注销），回到前台重新注册 + catch-up。

> 收益：彻底消除「后台页白拉」「全页轮询」；与 588 的 selector 化叠加，重渲染只发生在真正相关且可见的组件。

### 3.5 ⭐ 补充二：底栏（全局常驻模块）设计（用户指出遗漏，本档补全）

底栏是 `MainLayout` 全局 `<footer>`，**本身不轮询**，但有一处被 config 反复拉牵连：

| 底栏元素 | 数据真源 | 更新方式 | 现状 |
|---|---|---|---|
| 连接态点（`statusbar-conn`） | `connState` 派生 | 事件驱动（SSE 连通翻转） | 零请求 ✓ |
| 聚合速度 / 进行中数 | `ContextBarStatus` 标量选择器 | 事件驱动（activity 差分） | 零请求 ✓ |
| **TG 服务态（`tgService`）** | **`getConfig` 的 `plugins[]`** | `refreshTgState` 重算 | **随 config 反复拉 ✗（待修）** |
| 文件库读数 | `LibraryReadout` 页级 store | 面板写、底栏读 | 零请求 ✓ |
| 调试抽屉 | `StatusBarDebug` | 仅展开时按需拉 | 无轮询 ✓ |
| 连接兜底轮询 | `MainLayout:114–134` | 有界退避，**仅 `connected===false`（SSE 断线）才发 `refresh()`** | 健康时 no-op ✓ |

**处置**：
- 底栏列为**全局常驻模块例外**——永远挂载，注册为常驻消费者，但**只订阅轻量标量**（conn + config 轻量标量 + 库读数），**不订阅重域**（download 行、media 墙）。
- TG 服务态从「探测/重连拉」改为**订阅新增的 `ConfigChanged` SSE 事件**；连接态/速度已事件驱动不动。
- 修复后底栏唯一可能的请求源 = `ConfigChanged`（仅配置真变时）+ 断线兜底（仅 SSE 真断时），常态零请求。

### 3.6 daemon 侧契约补充（BUG-598 实施前提）

- `protocol.rs` `SseEvent` 枚举新增 `ConfigChanged` 变体；
- `PUT /api/config/*` 成功 **且** tg 监督态翻转时 `broadcast(ConfigChanged)`；
- 前端 `getConfig` 仅在 **`init` + 收到 `ConfigChanged`** 时拉；**删除 `refreshTgState` 内的 `getConfig`**；
- `refreshTgState` 的 TG 链路态改用轻量端点（`orig-tg /api/tg/session` 或 daemon `/api/tg/status`），不再整份拉 config。

---

## 4. 模块边界设计（BUG-587 实施）

### 4.1 api 按数据域切

目标文件：`download.ts` / `plugins.ts` / `settings.ts` / `tg.ts` / `media.ts`。
- **底栏、设置是消费视图不是数据源，不设 api**；改为订阅 store 的对应域切片。
- **api 模块之间零 import**（落成脚本断言，违反即 CI 红）。

### 4.2 store 按域拆

`store/useStore.ts`（1105 行单店）→ 按域切片：`downloadSlice` / `mediaSlice` / `tgSlice` / `configSlice` / `connSlice`，各自 selector 导出。

### 4.3 依赖方向规则（非绝对隔离）

- 设置页配下载引擎是**产品事实的合法跨域写**，必须走 `settings.ts`，禁止页面绕域直抓别的域的端点；
- 页面只能 import 自己域的 api + 跨域写经由对应域 api，不得 `import` 别域 api 直接调其端点。

### 4.4 落地断言（防回归）

- 脚本断言 api 模块零互相 import；
- `grep` 断言裸 `useStore()` = 0（verify_bug588.cjs 已落地）。

---

## 5. 处置 / 实施排期

| 阶段 | 内容 | 状态 | 交付动作 |
|---|---|---|---|
| Phase 1 | BUG-588 selector 化 10 处 + BUG-589 交付守门 | **完成** | 已 commit + `deliver.sh` 重打壳，bin 已刷新 |
| Phase 2 | BUG-598：daemon `ConfigChanged` 事件 + 前端解耦 `getConfig`/`refreshTgState` + 底栏 TG 指示订阅事件 + 可见域注册表/分发器骨架 | **待实施** | 改完走 `deliver.sh`（前端-only） |
| Phase 3 | BUG-587：api/store 模块边界 + 跨域 import 断言 + 全局重绘验证 | **待实施** | 改完走 `deliver.sh` |

> 每阶段交付必须 `bash scripts/deliver.sh`（前端-only 不加 `--engine`；仅引擎 crate 改动才加 `--engine`），`check-delivery.py` PASS 才算交付。

---

## 6. 验收标准

- **BUG-588（已）**：裸 `useStore()` = 0；下载进行中 MainLayout 与非 download 域面板**零重渲染**（数据未变时）；smoke PASS；`node verify/verify_bug588.cjs` PASS。
- **BUG-598（待）**：`grep -rn "getConfig()"` 调用点仅 `init` + `ConfigChanged` 处理两处；SSE 重连 / `probeTg` 不再触发 `getConfig`；底栏 TG 指示随 `ConfigChanged` 更新而非轮询；新增 `verify_bug598.cjs`（静态：getConfig 调用点断言 + ConfigChanged 枚举存在）。
- **BUG-587（待）**：api 模块零互相 import（脚本断言）；store 按域切片；smoke + 被改域 S2 verify PASS；无新增裸 `useStore()`。

---

## 7. 接手须知 / 坑（避免重蹈）

1. **cargo 位置**：本机 `C:/Users/godcong/.cargo/bin`，沙箱 shell 未加载 PATH，交付前需 `export PATH="$PATH:/c/Users/godcong/.cargo/bin"` 再跑 `deliver.sh`。
2. **deliver.sh 参数**：前端-only 不加 `--engine`；仅 `download-engine/crates/**.rs` 改动才加 `--engine`（会停栈→release 重建→sidecar 同步→起栈，顺序错会 os error 5）。
3. **TEMP 重定向陷阱**：沙箱 `TEMP=/tmp` 被重定向，`dev_services.py` 的 PID_FILE 在真实 `C:/Users/godcong/AppData/Local/Temp`；停栈用 `TEMP="C:/Users/godcong/AppData/Local/Temp" python scripts/dev_services.py --stop`。
4. **commit 规约**：EE 钩子拒中文 commit message，`commit-msg` 用英文；修改后必提交（不得留未提交工作树），push 才需批准。
5. **check-bugs 门禁**：`fixed` 须有非空 `## 验收证据` 且含跨机器可核 commit hash；`open` 须有排期；建档前先跑取最新号。
6. **不要碰 framework 目录**（submodule），AI 仅可对 framework 做 commit，禁止改内容。

---

## 8. 待拍板 / 开放项（若接手者需确认）

- 事件域模型 §3.3 的 `change_points` 收窄粒度（activity 是否每拍都带全部三域，还是按实际变更收窄）——建议按实际变更收窄，接手者可定稿。
- 可见域注册表 §3.4 的 `catch-up` 时机（mount 即拉 vs 首屏空闲拉）——建议 mount 即拉，接手者可调。
- 以上两项不影响开工，属实施细节，不在阻塞路径上。
