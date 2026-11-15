---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-15
decided-by: 用户（2026-11-15「1. 把共享模块做了 2. 共享的 NAVI 溢出了显示框」）
decided-at: 2026-11-15
landed-in: download-engine/crates/orig-daemon/src/{share,routes,state,main}.rs；tauri-shell/src/api/{daemon,share}.ts、domains/share/{SharePanel,ShareIcon,ShareConfirmDialog}.tsx、domains/share/useShare.ts、components/{SettingsPanel,ShareSettings}.tsx、shell/{MainLayout,Sidebar}.tsx、i18n/locales/{zh-CN,en-US}.json；docs/standards/ui-entries.md、docs/audit/module-surfaces.md
superseded-by: —
scope: M5 局域网只读共享服务（服务级两级启用）；不含 M6/BUG-303「共享目标」粒度（库/剧集/标签/条目集各自独立开关·令牌·二维码·有效期）
enforced-by: 改任何 /api/share/* 或 /s/* 端点前先对齐本文件 §4 / §6 / §7
ref: docs/design/decisions/module-restructure-2026-10-13/04-api-contracts.md §6；05-ui-wireframes.md §5 / §6；09-revision-2026-10-13-v2.md §4（两级启用）；review/module-restructure-decisions-2026-10-13.md D12=A / D15=A；docs/standards/module-spec.md；docs/standards/data-refresh.md；docs/standards/dialog.md；docs/standards/page-structure-standard.md
---

# 局域网只读共享（M5 模块规格）

> **用户裁定（2026-11-15）**：共享域当前只有一张「即将推出」说明卡（M0 占位），
> 要求「把共享模块做了」。同批报「共享的 NAVI 溢出了显示框」＝侧栏最后一项被裁切
> （BUG-1012 复报，处置见 §6.3）。
>
> **规格前置依据**：本模块此前**没有** `specs/feature-share.md`。方案不是本次新裁，
> 而是收拢既有已拍板文档：`04-api-contracts.md §6`（端点契约）、
> `05-ui-wireframes.md §5`（关闭态/启用态线框）、`09-revision §4` 与 D12=A（两级启用）、
> D15=A（内容区 segmented，M6 才需要）。旧占位注释里「M0 只放说明卡」的约束随本规格落地而解除。

## 0. 一屏速查

| 层 | 落点 | 真源 / 判据 |
|---|---|---|
| 入口 | 侧栏「对外 → 共享」`nav-share`（`Sidebar.tsx:573-582`） | 一级域常驻；`view === 'share'` 点亮 |
| 一级（服务） | 设置 → 共享区块（`SettingsPanel.tsx` `data-sec="share"`） | **唯一控制面**：总开关 / 网卡 / 端口 / 主令牌；共享页仅只读展示启用态，不渲染开关/停用/刷新 |
| 二级（本轮范围） | 共享页关闭态 onboarding 卡 →「去设置开启共享服务」 | 同 TG 未启用态范式（`09-revision §4`） |
| 二级（启用态） | 服务地址 + 复制、网卡/端口、令牌显隐 + 重置、访问记录 | `05-ui-wireframes.md §5` 启用态线框（只读展示，无停用/刷新控件） |
| 前端 api | `tauri-shell/src/api/share.ts` | 唯一出口，经 `daemonBase()`；不硬编码端口 |
| 后端管理面 | `GET /api/share/status`、`GET/PUT /api/share/config`、`POST /api/share/token/rotate`、`GET /api/share/access-events` | 环回 19786 + 主 token（`04-api-contracts §6.1`） |
| 后端只读面 | `GET /s/browse?path=`、`GET/HEAD /s/items/:id/raw` | **独立 listener**：绑用户显式选择的网卡 IP（供局域网）+ 另绑 `127.0.0.1`（回环，仅本机可达，非网卡暴露） |
| 鉴权 | `Authorization: Bearer <share_token>` 或 `?token=` | 无/错令牌一律 401，且不泄露条目是否存在 |
| 投递 | 复用 `orig_media::routes::serve_local_file` | Range/206/ETag/MIME/背压全部同源（§5 代码层约束 D5） |
| 刷新 | 无轮询；进入页面读一次 + 写操作后读一次 | `data-refresh.md`：有变更才重取 |
| 验收 | `cargo check`（engine）+ `tsc --noEmit`（shell）+ dev 5180 真渲染 | 见 §7 |

## 1. 模块定位与边界

- **职责**：把本机媒体库以**只读**方式共享给局域网内设备；服务默认关闭，开启后
  仅在用户显式选定的网卡 IP 上监听，任何请求必须携带访问令牌。
- **两级启用（D12=A，`09-revision §4`）**：
  1. 设置 → 共享服务＝服务生命周期（总开关、网卡、端口、令牌根策略）；
  2. 共享域＝共享目标管理。**本轮只做第 1 级 + 第 2 级的服务状态呈现**；
     目标级（每个目标独立开关/令牌/二维码/有效期/访问记录）属 M6（BUG-303），
     不在本规格内，也不得在 UI 里画成可点的假控件。
- **不做什么**：不改播放器、不改下载/投递主链、不新增第二份媒体库真源、
  不写任何方法到 `/s/*`、不默认绑 `0.0.0.0`、不把管理面暴露到局域网。
- **单一真源**：共享配置的持久化真源是 `<data_dir>/share.json`；运行期真源是
  `ShareState`。`/api/share/status` 是二者合并后的唯一对外读数，前端不自行推导 enabled。

## 2. 状态显示清单（四要件之一）

| # | 显示项 | 数据来源 | 显示 / 隐藏条件 | 空 / 异常态 |
|---|---|---|---|---|
| 1 | 服务总开关 | `/api/share/status.enabled` | **唯一控制面在设置·共享**（Switch）；共享页仅只读展示启用态徽标，不渲染开关/停用/刷新 | daemon 不可达 → 禁用开关 + 明确错误提示，不假装「关」 |
| 2 | 服务地址 `lan_url` | `status.lan_url` | 仅 `enabled=true` 时显示 | `null` 时不渲染空串 |
| 2b | 本机地址 `local_url` | `status.local_url` | 仅 `enabled=true` 时显示（回环 127.0.0.1） | `null` 时不渲染空串；与 `lan_url` 并列，附「只绑回环、不对局域网暴露」说明 |
| 3 | 网卡 / 端口 | `status.listener` + `config.bind_interface/port` | 常显（未启用时显示待生效值） | 无网卡 → 显示「未选择」，不许默认 0.0.0.0 |
| 4 | 访问令牌 | `/api/share/token/rotate` 回显一次；`status` 只给掩码 | 掩码常显；完整令牌**仅在 rotate 当次**显示 | 绝不把完整令牌写进 status/日志 |
| 5 | 访问记录 | `GET /api/share/access-events?limit=100` | 启用态表格；无记录显示空态文案 | 空数组 ≠ 报错 |
| 6 | 关闭态 onboarding | `enabled=false` | 共享域整页一张卡 + 「去设置开启」跳转 | 不渲染任何假开关 |
| 7 | 停用二次确认 | 用户在**设置·共享**关闭总开关 | 弹窗，遵循 `dialog.md`（禁止点击遮罩关闭） | 取消不改变状态；共享页不再提供停用入口（避免与设置开关重复控制同一布尔态） |
| 8 | 可达性指引 | `status.enabled` + 本机网卡 IP | 启用态展示：若客户端设备无法访问，提示「确认与本机同子网 + Windows 防火墙放行 orig-hub 入站 TCP <port>」 | — |

## 3. 渲染规范（四要件之一）

- 区块沿用 `SettingsPanel` 既有 `SectionCard` / `SectionDesc` / 行控件（label 主 + 描述次行 + 右侧控件），
  不临场自拼一次性原子类组合（AGENTS.md §5 UI 一致性）。
- 开关/按钮/可点行必须有 hover 与 focus；按钮高度 ≥36px、正文 ≥13px、次级 ≥12px（BUG-327）。
- 行控件统一 switch 带状态标签；纯展示项不渲染保存按钮；危险操作（停用/重置令牌）二次确认。
- 全中文文案，zh-CN / en-US 双语同步；不写「即将推出 / 将在后续里程碑落地」这类占位文案
  （AGENTS.md §5 明令禁止）——不可用就不渲染。
- 新增 `data-testid` 必须登记 `docs/standards/ui-entries.md`（门禁 `check_ui_entries.py`）。

## 4. 数据来源与接口（四要件之一）

### 4.1 管理面（环回，主 router，随主 token 鉴权）

| 方法 / 路径 | 响应 / 语义 |
|---|---|
| `GET /api/share/status` | `{enabled, listener, lan_url, last_enabled_at, token_last_rotated_at, active_connections}`（`04-api-contracts §6.1`） |
| `GET /api/share/config` | `{bind_interface, port, allowed_roots}` |
| `PUT /api/share/config` | 写入后不自动启用；`enabled:true` **必须同时**带 interface 与 port，缺失 → 400（杜绝默认 0.0.0.0）。停用 → 立即关闭监听 |
| `POST /api/share/token/rotate` | `{token}` 仅完整回显一次；旧令牌立即失效 |
| `GET /api/share/access-events?limit=100` | 时间 / IP / 路径 / 结果（200 或 401） |

### 4.2 只读面（独立 listener，绑定显式网卡 IP）

| 方法 / 路径 | 语义 |
|---|---|
| `GET /s/browse?path=` | 浏览允许根内的目录与可播条目（JSON，不含设置/任务/TG 信息） |
| `GET` / `HEAD` `/s/items/:id/raw` | 文件投递，复用 `serve_local_file` 同一函数 |
| 其它方法 | 405；越出 `allowed_roots` → 404 |

- 认证 middleware：`Bearer` 或 `?token=`；失败 401 + 记一条 access event，**不泄露条目是否存在**。
- `allowed_roots` 默认 `["library"]`，路径解析走 `cache::resolve_managed_path`（BUG-323 边界守卫），
  绝不接收调用方传来的绝对路径。
- `status.lan_url` 必须指向**注册的**只读入口 `http://<选定网卡IP>:<port>/s/browse`（供局域网设备访问），
  不得指向 `/s/`（无端点的空地址，复制过去只会 404；存在 ≠ 可用）。另返回
  `status.local_url = http://127.0.0.1:<port>/s/browse`（回环，供本机浏览器直接验证，不暴露到局域网）。
- 首次启动时 `ShareState::new()` 会在内存里生成令牌但不回显；用户通过
  `POST /api/share/token/rotate` 获取**唯一一次**完整值。UI 必须把这一条讲清楚，
  否则「服务开着却拿不到令牌」是不可用的假完成态。

### 4.3 持久化

- `<data_dir>/share.json`：`{bind_interface, port, allowed_roots, token, enabled}`；
  写失败如实报错，不静默吞掉（启动期依赖失败必须显式失败，AGENTS.md §5 D7）。
- 令牌用加密安全随机源生成；rotate 后旧令牌立即失效（内存态即真源）。

## 5. 更新频率与刷新模型（四要件之一）

- **零轮询**：共享状态是低频离散变更，不进 1s 轮询链（`data-refresh.md` 轮询三律）。
- 触发重取仅三处：进入共享域 / 进入设置·共享区块 / 任何写操作（启停、改配置、rotate）成功后。
- 访问记录仅在启用态且进入页面时取一次；写操作后按需补取。
- 被轮询的读端点不碰 DB（内存快照优先）；`status` 只读 `ShareState` 内存态。

## 6. 状态语义与判据

- **enabled 的判据**：`listener` 真的在 `netstat` 里 LISTENING 才算开；`PUT` 返回 200
  但 bind 失败 → 必须回滚为 `enabled=false` 并如实报错，禁止假绿（存在 ≠ 可用，BUG-714/327）。
- **关 = 端口立即不监听**：`PUT {enabled:false}` 后 `netstat -ano | findstr :<port>` 无 LISTENING。
- **无令牌 401**：`/s/*` 任意路径（含不存在的 id）无/错令牌一律 401，
  且响应不区分「不存在」与「无权限」，避免探测。
- **只读**：`/s/*` 只注册 GET / HEAD；POST/PUT/DELETE/PATCH → 405。
- **6.3 侧栏溢出（BUG-1012 复报）**：侧栏新增「共享」一级项后导航总高超出可视区，
  最后一项被设置区 `border-t` 拦腰裁断。判据不是「可滚动」而是**当前激活项必须完整可见**：
  `Sidebar.tsx` 的 `nav` 在视图/展开态变化时把激活行滚入视口（`block:'nearest'`），
  并保留 `pb-2` 底部留白。反向证伪：把窗口压到内容超高时，激活的「共享」仍须完整可见。

## 7. 验收判据

1. `cargo check --workspace`（engine）与 `npx tsc --noEmit`（shell）零错误。
2. 默认 `GET /api/share/status` → `enabled=false`、`listener=null`、`lan_url=null`。
3. `PUT /api/share/config {"enabled":true}` 缺 interface/port → 400，且不产生监听。
4. 完整配置启用 → `netstat` 可见 LISTENING 于所选网卡 IP **且** `127.0.0.1`（回环）；停用 → 立即全部消失。
5. 无/错令牌访问 `/s/browse` 与 `/s/items/1/raw` → 401；正确令牌 → 200 且 Range 206 语义正确。
6. `POST` 到 `/s/*` → 405；`path` 越出 allowed_roots → 404。
7. rotate 后旧令牌 401、新令牌 200；`status` 永不含完整令牌。
8. 开/关控制**唯一**在设置·共享（Switch）；共享页仅只读展示（状态徽标 + 地址 + 令牌 + 记录），无开关/停用/刷新；关闭态无假控件；停用/重置走二次确认（设置内）。
9. dev 5180 真渲染：把窗口压短，激活「共享」仍完整可见（§6.3 反向证伪必须 FAIL+exit1）。
10. 门禁按 `gate-scope.md §1` 变更范围选择；新增 `data-testid` 已登记 `ui-entries.md`。

## 8. 变更记录

- 2026-11-15：建档并落地 M5 服务级共享（规格前置）。依据 `04-api-contracts.md §6` /
  `05-ui-wireframes.md §5` / `09-revision §4` / D12=A。同批修 BUG-1012 侧栏复报（§6.3）。
  M6 目标级（每个目标独立令牌/二维码/有效期）仍归 BUG-303，不在本轮。
