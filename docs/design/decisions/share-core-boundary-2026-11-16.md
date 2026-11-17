---
status: decided
topic: governance
module: engine+shell
date: 2026-11-16
decided-by: 用户（2026-11-16「共享功能是否插件化？或者是内部功能？这点需要着重讨论，防止模块侵占」；同日拍板「核心模块·写死边界」）
decided-at: 2026-11-16
landed-in: docs/design/specs/feature-share.md §1（不做什么 / 边界硬约束）
superseded-by: —
scope: 共享服务（M5）的架构归属裁定——永远是 daemon 内部核心能力，不插件化；定义插件层不得侵占的信任边界
enforced-by: 改 /api/share/* 或 /s/* 端点、或把共享能力下沉到 plugins.toml / PluginManifest 前，须对齐本文与 feature-share.md §1
ref: docs/design/specs/feature-share.md；download-engine/crates/orig-daemon/src/{routes.rs:3542,plugins.rs}；BUG-1039
---

# 共享服务的架构边界：核心模块，不插件化（2026-11-16）

> **定案**：共享服务是 `orig-daemon` 的**内部核心能力**，永不插件化。它不进 `plugins.toml`、
> 不实现 `PluginManifest`，不通过插件注册表装载或配置。插件系统（service/binary/library/script 四类）
> 只承载「可替换、失败可隔离」的周边能力（当前 = orig-tg / ffmpeg），不得接管共享。

## 1. 取证：共享现在是什么

- 管理面端点由 `routes.rs:3542` 直接 `merge(crate::share::management_routes(...))` 挂进主 router，
  位于 `auth_middleware` 之内，走主 token 鉴权；与主下载/媒体链同一进程、同一信任域。
- `PluginRegistry` 的唯一真源是 `plugins.toml`（`plugins.rs:189`），共享不在其中，也不是
  `PluginManifest`（`plugins.rs:40`）。插件层当前只有 `orig-tg`（service 型子进程）与 ffmpeg
  （binary 型按任务 spawn）。
- 结论：代码事实已经是「核心模块」。本裁定把它从**默认实现**升格为**写死的架构约束**，
  防止后续以「插件化」之名把它搬出信任域（用户原话「防止模块侵占」）。

## 2. 为什么不插件化（能力属性决定，不是偏好）

共享独占三项**进程级信任操作**，每一项都要求它在 daemon 主进程与环回管理面内：

1. **Windows 入站防火墙放行**：`POST /api/share/firewall/allow` 需要 UAC 提权执行 `netsh`，
   这是宿主级特权动作，交给插件等于把提权面外包。
2. **令牌签发与轮换**：主 token + 访客令牌（`GET/POST /api/share/token`、`/token/rotate`）是
   整个局域网可见性的信任根，轮换必须原子、必须只在环回可控面发生。
3. **独立 listener + 边界守卫**：只读面只绑用户显式选中的网卡 IP，禁止默认 `0.0.0.0`/`::`；
   `allowed_roots` 把路径解析锁在受管根内。这两项决定了共享必须是能直接持有 sockets 与
   路径规范化的核心进程能力，而不是经 IPC 往返的插件。

任何把上述任一项下沉到插件层的改动，都会破坏「管理面只在环回 + 单一信任域」的安全模型。

## 3. 硬约束（写死，违反即模块侵占）

- 共享服务**必须**留在 `orig-daemon` 进程内，管理面挂主 router、走主 token。
- **daemon 保持 UI-free（BUG-1045 B，2026-11-17）**：访客页 UI 归 WEB 前端独立静态站点，
  daemon 不得内嵌 HTML（删 `include_str!("share_page.html")` 与 `/s`、`/s/` HTML 路由），
  只读面只暴露 `/s/browse` / `/s/items/:id/raw` 两个 API（BUG-1046 删去原
  `/s/series/:id/zip`：共享仅提供内容浏览，不提供打包/下载）。
  **本条不动摇下面四项信任操作留在 daemon 的边界** —— UI 走哪套前端与信任域在哪是两件事。
- **禁止**为共享创建 `PluginManifest`、写进 `plugins.toml`、或经 `PluginRegistry` 装载。
- 防火墙 UAC / 令牌 / 独立 listener / `allowed_roots` 四项**禁止**下沉到插件层或暴露给插件 API。
- 插件层可以提供「被共享的媒体来源」等内容侧能力，但**不得**提供「共享服务本身」的
  启停、监听、鉴权、放行能力。
- 评审判据：出现任一上述违规即为模块侵占，须回退并引用本文。

## 4. 边界示意

```text
orig-daemon 进程（核心信任域）
├── 下载引擎 / 媒体库 / 转码调度
└── 共享服务  ← 永在此层：管理面主 router + 主 token + 独立 listener + allowed_roots
插件层（外部扩展，可替换 / 可隔离）
├── orig-tg (service)      └─ 提供 TG 媒体来源
└── ffmpeg (binary)        └─ 提供转码执行
    ↑ 只提供内容，不碰共享的启停 / 监听 / 鉴权 / 放行
```

## 5. 变更记录

- 2026-11-17：BUG-1045 B 用户拍板，§3 增补 daemon UI-free 约束（访客页归 WEB 前端静态站点），
  防火墙 / 令牌 / 独立 listener / `allowed_roots` 四项信任边界不变、不插件化。
- 2026-11-16：用户拍板「核心模块·写死边界」，本文成文；BUG-1039。
