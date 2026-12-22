---
status: decided
topic: delivery
module: engine+shell
date: 2026-12-21
decided-by: 用户 2026-12-21「OK,按规则设计. 1,2 把流程图和验收结果整理成一页评审材料」（确认协议形态与 EE 侧改动边界）
decided-at: 2026-12-21
landed-in: 方案已定稿；实现落点见 §3 两侧改动清单（EE 侧 orig-cms-ee 授权端点/后台设置页 + hub 侧 orig-hub 设置分区/授权面板/上传改造），待建 BUG 跟踪
supersedes: docs/design/decisions/studio-upload-orchestration-2026-12-16.md（账号密码直传形态）
---

# Hub → EE 第三方授权方案（协议形态 v1，2026-12-21）

## 术语与脱敏（2026-12-22，BUG-1398）

- **对外术语统一「OAuth 授权 / OAuth connection」**（用户 2026-12-22 追加裁定，覆盖此前「内容站」口径）：
  授权能力是通用 OAuth 2.0 协议，不属于任何项目限定；界面文案、占位符、回调页与错误提示一律使用该术语。
- `EE` / `orig-cms-ee` 仅为对端参考实现代号，不出现在用户可见文案、公开协议字段与代码命名中。
- **脱敏红线**：任何真实部署域名、内网地址不得进入代码、占位符、文档示例；示例地址统一使用 RFC 2606 保留域 `https://example.com`。
- **内部标识同受管辖**：组件 `OAuthConnectionPanel`、分区 `oauthConnection`、i18n 键 `oauth.*`、
  API 路由 `/api/oauth/*`、常量 `OAUTH_CLIENT_ID`/`OAUTH_SCOPE`、类型 `OAuthToken`/`OAuthStatus`、
  凭据目标 `OrigHub/OAuth`、data-testid 一律用通用 OAuth 命名；禁止 `EE`/项目限定词回流。
  跨仓契约值（`orighub-desktop`、scope、对端 `/oauth/authorize`、`/api/v1/oauth/*`、
  `/admin/settings/oauth`）不随命名改动。判据 `scripts/verify_bug1398_privacy_naming.py`。
- 本档文件名含 `ee` 是历史决策档锚点，不随命名改动；正文术语以本段为准。

## 0. 需求真源（用户原话）

> 设计有问题，采用第三方授权方案登录，EE 后台设置，要求可以跳转 EE 设置。整套流程连入口都没有。

四条不可退让的需求：

1. **第三方授权登录**：hub 访问 EE 资源（上传等）走标准第三方授权，不再由用户把 EE 账号密码交给 hub。
2. **EE 后台设置**：授权的客户端注册/授权范围等配置在 EE 后台完成。
3. **可跳转 EE 设置**：hub 界面提供入口，一键跳到 EE 后台对应设置处。
4. **整套流程有入口**：从 hub 设置页能走到授权、能走回上传，端到端用户路径闭合。

## 1. 协议选型：OAuth 2.0 Authorization Code + PKCE

选 OAuth 2.0 **授权码模式 + PKCE**（RFC 7636），这是桌面/本地应用对接第三方授权的**事实标准**，也是 Google/GitHub/微软等开放平台对桌面应用的推荐做法。

| 要素 | 取值 | 理由 |
|---|---|---|
| 授权类型 | Authorization Code + PKCE | 桌面应用无法安全持有 client_secret；PKCE 用 code_verifier 替代 secret，防授权码截获 |
| 客户端类型 | Public Client（ confidential=false ） | hub 是本地安装的桌面应用，不属于保密客户端 |
| 重定向 | 回环地址 `http://127.0.0.1:<随机端口>/oauth/callback` | RFC 8252 本地应用标准；端口运行时分配，不硬编码 |
| 授权范围 | `media.upload` `media.read`（最小权限） | 按 hub 实际需要申请，不申请全域 |
| 令牌 | access_token（短时）+ refresh_token（可轮换） | 遵循 EE 现有 JWT 体系；refresh 走 EE `/api/v1/auth/refresh` 同语义 |
| 凭据落盘 | 令牌入系统凭据存储（keychain/credential manager）；不写 hub 配置、不进日志 | 账号密码不再进入 hub 任何字段 |

### 为什么不是其它方案

| 方案 | 否决理由 |
|---|---|
| Resource Owner Password Credentials（账号密码直传，即旧方案） | 已废弃（OAuth 2.1 移除）；用户须把 EE 密码交给 hub，正是"设计有问题"的根 |
| Implicit / Token 模式 | 令牌暴露在 URL fragment，桌面应用不安全；已被标准废弃 |
| Device Code 模式 | 适用于无浏览器/输入受限设备；hub 有内嵌浏览器与回环重定向，非必需 |
| API Key / Service Account | EE 侧现无此能力，且无法表达"以哪个用户身份上传"，与审核策略（按角色免审，BUG-1365/1366）冲突 |

## 2. 端到端流程（四步闭合）

> **零 Client 配置契约（2026-12-23，REV-B §11.2 B1/B4 / BUG-1400 同步）**：
> hub 固定 `OAUTH_CLIENT_ID = "orighub-desktop"` 与 `OAUTH_SCOPE`，无任何 Client 输入控件；
> 该内置受保护公共客户端由授权站点随代码发布幂等提供（管理 API 禁止删除/停用）。
> 用户与 hub 均不填任何 Client ID / Secret，完整闭环为「点连接 → 浏览器授权登录 → 同意 → 回环取码 → token → 上传」。
> 「前往 OAuth 授权设置」按钮用途是查看连接/授权状态与撤销，不是注册客户端。

```
hub 设置页·OAuth 授权分区
  ├─ [配置服务站点地址]  → 指向授权站点网关
  ├─ [前往 OAuth 授权设置] → 浏览器打开授权站点后台的 OAuth 连接与授权管理页（需求3：跳转；仅查看状态与撤销）
  └─ [连接 OAuth 服务]  → 发起授权（零配置，无 Client ID/Secret 输入）
        ① hub 生成 code_verifier + code_challenge，随机端口起本地回调服务
        ② 浏览器打开 {base}/oauth/authorize?client_id=orighub-desktop&redirect_uri=127.0.0.1:<port>&code_challenge=...&scope=...
        ③ 用户在授权站点登录并同意授权（内置受保护公共客户端 orighub-desktop，由对端随代码发布提供）
        ④ 授权站点 302 回跳 127.0.0.1:<port>/oauth/callback?code=...
        ⑤ hub 用 code + code_verifier 换 token（POST /api/v1/oauth/token），存系统凭据库
        ⑥ hub 显示"已连接 OAuth 服务（用户 X）"，上传入口启用
P6 导出完成 → 上传到 Studio → 用已授权 token（临近过期经 refresh_token 续期）调 initiate→parts→complete
```

## 3. 两侧改动清单

### EE 侧（orig-cms-ee）

> 2026-12-22 对齐 EE 仓 BUG-493 实际路由：后端端点统一在 `/api/v1/oauth/*` 下，浏览器打开的同意页是 EE 前端 SPA 路由 `/oauth/authorize`（SPA 再调 `/api/v1/oauth/authorize` 校验、`/api/v1/oauth/consent` 签发 code），后台 OAuth 客户端管理页为 `/admin/settings/oauth`。

1. **授权端点**：新增 `GET /api/v1/oauth/authorize`（参数校验）、`POST /api/v1/oauth/consent`（签发 code）、`POST /api/v1/oauth/token`（授权码换 token 与 refresh_token 轮换，校验 PKCE）、`POST /api/v1/oauth/revoke`。
2. **内置受保护公共客户端 + 连接管理页**（2026-12-23 REV-B §11.2 B1/B4 纠偏，覆盖原「后台注册客户端作为 hub 前置」假设）：授权站点随代码发布幂等提供 `orighub-desktop`（Public，`enabled=true`，`redirect_uris=["http://127.0.0.1:/oauth/callback"]`，`scopes=["media.upload","media.read"]`），管理 API 以 409 `PROTECTED_CLIENT` 禁止删除/停用；后台 `/admin/settings/oauth` 改为「连接与授权管理」，展示内置客户端只读信息与授权/撤销状态，不再是 hub 闭环前置；通用第三方客户端 CRUD 作为平台能力保留。
3. **复用现有 JWT**：token 签发复用 `github.com/golang-jwt/jwt/v5`（已在 go.mod），不引入新依赖。
4. **scope 与审核**：token 携带用户身份与 scope，上传链路按 BUG-1365/1366 的 review_policy 判定可见性——授权用户即上传者身份，免审逻辑有据可依。

### hub 侧（orig-hub）

1. **设置分区**：`SettingsSection` 新增 `oauthConnection`（需求4：入口）。放在 `plugins` 与 `share` 之间。
2. **授权面板**：`OAuthConnectionPanel` 组件——服务站点地址输入、跳转 OAuth 授权设置按钮（`/admin/settings/oauth`，仅查看连接/授权状态与撤销，不注册客户端）、连接/断开按钮、连接状态与用户标识；无任何 Client ID/Secret 输入；点连接后用系统浏览器打开 `authorizeUrl` 并有界轮询状态。
3. **PKCE 实现**：引擎侧（Rust）生成 verifier/challenge、绑定 `127.0.0.1:<随机端口>` 回环监听、处理回调、向 `{base}/api/v1/oauth/token` 换 token；token 与会话 base_url 落系统凭据库（Windows Credential Manager），daemon 重启后回读。
4. **token 续期**（BUG-1399）：`ensure_valid_token()` 解析 `expires_at_secs`，临近过期或上传 401 时用已存 `refresh_token` 调 `/api/v1/oauth/token`（`grant_type=refresh_token`）轮换并回写凭据库；并发单飞；失败清理会话并由 `status().error` 给出明确原因。
5. **上传改造**：`POST /api/media/studio/upload` 从"请求体收 username/password"改为"读已授权 token"，站点地址优先取已授权会话 base_url；无 token 时返回 401 并提示去 OAuth 授权分区连接。
6. **保留兼容**：账号密码直传路径标记 deprecated，一个版本后移除（不为新代码)。

## 4. 判据（方案定稿后落成可执行验收）

- **入口闭合**：hub 设置页存在 `eeConnection` 分区，含跳转 EE 设置按钮与连接按钮（data-testid + 真栈 CDP 点击验证）。
- **授权码流**：真起本地 stub 模拟 EE 授权端点，验证 code_verifier/challenge 生成、回调收 code、换 token 全流程。
- **无凭据传递**：hub 代码与 wire 中不再出现 username/password 上传字段；静态扫描 + wire 捕获双验。
- **跳转可达**：点击"前往 EE 后台设置"打开的是 EE 后台 OAuth 客户端管理页（真浏览器打开看，不用 401 推断）。
- **失败分支**：用户拒绝授权 / redirect_uri 不在白名单 / code 过期 → hub 显示明确原因，不静默。

## 5. 评审结论（2026-12-21 用户裁定）

1. **协议形态 → 采纳**：OAuth 2.0 Authorization Code + PKCE 作为 v1。用户原话「协议形态你先按常见做法定一版，我再看」→「OK,按规则设计」，确认按本文档 §1 执行。
2. **EE 侧改动边界 → 接受**：用户确认接受 EE 侧新增授权端点与后台设置页（推翻旧"studio 零改动"假设）。§3 EE 侧四项改动进入实施范围。
3. **回环 vs 深链重定向 → 按 §1 默认值**：v1 采用回环 `127.0.0.1`（RFC 8252 标准）。用户未另行指定 ⇒ 按方案默认值定案，不回抛；`orig-hub://oauth/callback` 深链留待多实例/沙箱需求出现时再补。

以上三项均为已定案，不再是待拍板项。实施中的方案内执行细节（端点路径命名、scope 字符串、UI 文案）属工程师自决，按 `AGENTS.md §7` 不回抛。

## 6. 与原 BUG-1379 的关系

本方案**取代** BUG-1379 的账号密码直传形态（`studio-upload-orchestration-2026-12-16.md`）。BUG-1379 的 G4 上传计划纯函数、分片按 chunk_size、etag/sha256 契约仍然有效，继续复用；仅替换"登录态承载"一段。BUG-1379 保持 OPEN，待本方案落地后一并验收关闭。
