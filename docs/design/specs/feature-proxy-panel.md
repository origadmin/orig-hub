---
status: decided
topic: download
module: shell
date: 2026-11-13
decided-by: 用户（GUI 终验反馈 + 待拍板项裁定「协议明确、渠道明确」）
decided-at: 2026-11-13
landed-in: tauri-shell/src/components/SettingsPanel.tsx + src/types.ts + src/api/daemon.ts + download-engine/crates/orig-daemon/src/{config,routes}.rs（BUG-948 实现提交）
---

# 代理面板重做规格（feature-proxy-panel）

> 本规格是 BUG-948 的**代码前置文档**。当前代理配置散在 `SettingsPanel.tsx` 的「网络与代理」
> 分区（`proxy-strategy-section` / `proxy-address-section` / `proxy-channels-locked` 等），
> 用户 GUI 终验裁定 NG 并要求重做：**启动/关闭、归属 TG/下载/HTTP、下载显示粒度待评估**。
> 本档先定规格，待用户确认后再改代码。当前 `status: draft`，确认后转 `decided` 并填 `decided-by/at`。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 代理面板（网络出口代理配置） |
| 入口组件 | `tauri-shell/src/components/SettingsPanel.tsx`（「网络与代理」分区，`data-sec="network-proxy"`） |
| 关联文件 | `SettingsPanel.tsx`、`src/api/daemon.ts`（`saveProxyConfig` / `verifyProxy`）、`src/types.ts`（`ProxyConfig` / `ProxyStrategy` / `ProxyChannelMode`） |
| 关联 BUG / 决策档 | BUG-948（shortId `6eee58c`） |

---

## 1. 模块定位与边界

- **职责**：配置「网络出口代理」的**启用状态、出口地址、归属渠道**三件事。
  1. 全局 / 独立策略切换（`ProxyStrategy`：`global` | `independent`）。
  2. 各渠道（TG / 下载 / HTTP）的**启动-关闭**开关与模式（直连 / 全局 / 自定义）。
  3. 各渠道生效地址展示 + 连通性验证（「保存并应用」/「验证」）。
- **不做什么**：不改下载/转码/TG 同步逻辑本身，只决定「走不走代理、走哪个地址」；不新增代理协议实现。
- **单一真源**：`ProxyConfig`（`src/types.ts`）为配置真源；`saveProxyConfig` / `verifyProxy`（`src/api/daemon.ts`）为唯一写/验入口。渠道三态（启动/关闭 + 模式）以本规格 §2/§6 为准，禁止在 `SettingsPanel` 内散写硬编码。
- **分层归属**：shell 层（`SettingsPanel` UI + `api/daemon` 调用）；无新增 domains 层。

---

## 2. 状态显示清单（四要件之一）

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态 |
|---|---|---|---|---|---|
| 1 | 策略 | 全局 vs 独立 | `proxy.strategy` | 始终 | — |
| 2 | 全局代理开关 | 全局模式下代理总开关 | `proxy.globalEnabled` | 策略=全局 | 关时全局渠道显示「直连」 |
| 3 | 全局地址 | 全局代理 URL | `proxy.proxyUrl` | 策略=全局且开启 | 空时提示需填地址 |
| 4 | TG 渠道 · 启动/关闭 | TG 是否走代理 | `proxy.tgMode !== 'direct'` | 策略=独立 | 关（direct）时显示「直连」 |
| 5 | TG 渠道 · 地址 | TG 代理 URL | `proxy.tgUrl` / 继承全局 | 策略=独立且模式=自定义 | 模式=全局显示继承地址 |
| 6 | 下载渠道 · 启动/关闭 | 下载是否走代理 | `proxy.downloadMode !== 'direct'` | 策略=独立 | 关时显示「直连」 |
| 7 | 下载渠道 · 地址 | 下载代理 URL | `proxy.downloadUrl` / 继承全局 | 策略=独立且模式=自定义 | 见 §2 待拍板项 |
| 8 | HTTP 渠道 · 启动/关闭 | HTTP 出口是否走代理 | `proxy.httpMode !== 'direct'`（**新增**） | 策略=独立 | 关时显示「直连」 |
| 9 | HTTP 渠道 · 地址 | HTTP 代理 URL | `proxy.httpUrl`（**新增**） | 策略=独立且模式=自定义 | 模式=全局显示继承地址 |
| 10 | TG 生效地址 | 实际生效的 TG 出口 | `res.proxy.tgEffective` | 保存后 | 无 → `proxy.tg.none` |
| 11 | 下载生效地址 | 实际生效的下载出口 | `res.proxy.downloadEffective` | 保存后 | 无 → `proxy.tg.none` |
| 12 | TG 生效来源 | 该生效地址来自全局/自定义/直连 | `res.proxy.tgSource` | 保存后 | 无 → `proxy.tg.none` |
| 13 | 连通性验证结果 | 验证 ok/fail + 延迟 | `verifyProxy` 返回 | 点击验证后 | 失败标红 |

> **待拍板项（下载显示粒度）— 已裁定 B（2026-11-13）**：用户裁定「协议要明确」，下载渠道生效地址**展示具体协议**（`socks5://` / `http://` / `https://`），不退回通用「下载」语义词。同时裁定「插件/渠道要明确」——TG / 下载 / HTTP 三渠道在面板上**显式分卡、显式标注归属**，不得混为一行或靠上下文暗示。

---

## 3. 渲染规范（四要件之一）

- **容器与布局**：沿用「网络与代理」分区（`data-sec="network-proxy"`）。策略选择 → 地址输入 → **三渠道并列卡片**（TG / 下载 / HTTP），每张卡片含：启动-关闭开关、模式选择（直连/全局/自定义）、地址输入框（仅自定义时可用）、该渠道生效地址行。
- **视觉密度**：字号/字色/间距走 `docs/standards/style.md` 与 `buttons.md` 的 token；开关与 `ChannelProxyPicker` 复用既有样式。
- **响应式**：窄窗下三卡片改为竖向堆叠（`max-[1100px]` 断点，实测重叠余量同 `page-structure-standard.md`）。
- **交互**：渠道开关为受控 `aria-checked`；地址输入 `data-testid="*-proxy-url"`；生效区 `data-testid="*-proxy-effective"`（沿用 `download-proxy-effective` / `tg-proxy-effective`）。
- **交叉引用**：`buttons.md` §开关、`page-structure-standard.md` §分区。

---

## 4. 数据来源与接口（四要件之一）

### 4.1 保存代理配置

- **端点**：经 `src/api/daemon.ts::saveProxyConfig(payload: ProxyConfig)`（底层 daemon GraphQL mutation）。
- **请求参数（ProxyConfig 逐字段）**：

  | 字段 | 类型 | 含义 | 缺失语义 |
  |---|---|---|---|
  | `strategy` | `'global' \| 'independent'` | 全局/独立策略 | 缺省 `'global'` |
  | `globalEnabled` | `boolean` | 全局模式总开关 | `false` |
  | `proxyUrl` | `string \| null` | 全局代理地址 | `null` |
  | `downloadMode` | `ProxyChannelMode` | 下载渠道模式 | `'direct'` |
  | `downloadUrl` | `string \| null` | 下载自定义地址 | `null` |
  | `tgMode` | `ProxyChannelMode` | TG 渠道模式 | `'direct'` |
  | `tgUrl` | `string \| null` | TG 自定义地址 | `null` |
  | `httpMode` | `ProxyChannelMode` | **新增** HTTP 渠道模式 | `'direct'` |
  | `httpUrl` | `string \| null` | **新增** HTTP 自定义地址 | `null` |

  `ProxyChannelMode = 'direct' | 'global' | 'custom'`（沿用 `src/types.ts`）。

- **响应字段**：`res.proxy.downloadEffective` / `tgEffective` / `tgSource`（字符串；`null` ⇒ 无）。
- **失败语义**：422（地址非法/必填缺失）⇒ 标红 `proxyErrDanger`；非 422 ⇒ 原样 `proxyErr`（同既有 `loadProxy` 兜底）。
- **缓存**：无 SSE，单次拉取（`loadProxy`）+ 显式保存。

### 4.2 验证代理连通性

- **端点**：`src/api/daemon.ts::verifyProxy({...})`。
- **响应**：`{ ok: boolean, status: string, latency_ms: number }`；UI 显示 `proxy.verifyOk（status，latency_ms）` 或 `proxy.verifyFail`。

---

## 5. 更新频率与刷新模型（四要件之一）

- **通道**：单次拉（`loadProxy` 挂载时）+ 显式保存/验证（按钮），无 SSE、无轮询。
- **节奏**：用户动作驱动；保存后回填 `downloadEffective` / `tgEffective` / `tgSource`。
- **同源纪律**：生效地址以 `saveProxyConfig` 返回的 `res.proxy.*` 为唯一真源，禁止前端另算。
- **性能判据**：空闲零请求；仅本面板打开时交互。

---

## 6. 状态语义与判据（必填）

- **渠道启用判据（纯函数）**：`channelEnabled(mode) = mode !== 'direct'`。关闭 = `direct`，启动 = `global`/`custom`。
- **生效地址解析（沿用既有 `effectiveProxyUrl` 思路）**：
  - 策略=全局：`enabled ? proxyUrl : 直连`；
  - 策略=独立：渠道 `mode==='global' ? proxyUrl : mode==='custom' ? ownUrl : 直连`。
- **归属三渠道并列**：TG / 下载 / HTTP 互不继承（除「继承全局」模式显式指向全局地址外），改一渠道不影响其他两渠道的生效结果。
- **同态同色约束**：开关 on/off 视觉态、`direct` 文案集中在本规格 + i18n 键，禁止散写。

---

## 7. 验收判据（必填）

- **可核验探针**：`data-testid` 清单 —— `proxy-strategy-global` / `proxy-strategy-independent` / `global-proxy-toggle` / `download-proxy`（模式+地址+生效）/ `tg-proxy` / **`http-proxy`（新增）** / `*-proxy-effective*` / `proxy-save-apply` / `proxy-verify`。
- **反向证伪（必须 FAIL+exit1）**：
  1. 将某渠道模式置 `direct` 后，其 `*-proxy-effective` 必须显示直连/无，不得残留旧地址；
  2. 改 TG 渠道模式，下载/HTTP 渠道生效地址必须不变（三渠道隔离）；
  3. HTTP 渠道为新增字段，缺 `httpMode/httpUrl` 时保存不得破坏既有 TG/下载 配置。
- **门禁归属**：`tauri-shell/verify/accept_proxy_panel_bug948.cjs`（实现时补，参考 `verify_bug847_proxy_budget.cjs` 形态）；`scripts/check-docs.py` 守护本规格字段完整。

---

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-13 | 初版规格（draft）—— 按 BUG-948 用户裁定重做：启动/关闭、归属 TG/下载/HTTP、下载显示粒度待拍板 | BUG-948 `6eee58c` |
| 2026-11-13 | 裁定 → decided：下载显示粒度取 B（协议明确）；三渠道显式分卡、显式标注归属（「插件/渠道要明确」） | 用户裁定（GUI 终验反馈 + 待拍板项回复「按照我说的走.插件要明确,协议要明确」） |
