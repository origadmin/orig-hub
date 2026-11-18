---
status: decided
topic: deployment
module: engine+shell
date: 2026-11-19
decided-by: 用户（2026-11-19 明确「不仅仅是本地，远程后续可能也需要」，要求增加删除支持地址逻辑）
decided-at: 2026-11-19
landed-in: download-engine/crates/orig-daemon/src/{config.rs,main.rs,routes.rs}; tauri-shell/src/{api/daemon.ts,components/SettingsPanel.tsx,i18n/locales/*}
superseded-by: —
scope: WEB 访问源的 CORS 允许清单：默认源、用户源、运行期增删、持久化与自动验收
enforced-by: tauri-shell/verify/verify_bug1065_cors_origins.cjs；cargo test -p orig-daemon --lib
ref: BUG-1065；BUG-1062；BUG-869；docs/deploy/docker.md
---

# WEB 访问源允许清单（BUG-1065，2026-11-19）

## 1. 裁定

- WEB 访问源不固定为 `127.0.0.1:5180`；远程 LAN / 后续远程部署源也必须能加入允许清单。
- 允许清单必须支持**增加**与**删除**，入口落在现有「设置 → 网络」区块，不新增一级导航。
- 默认桌面 / 本机源（vite 5180、tauri 1420、`tauri://localhost` 等）是内置基线，用户删除操作只作用于用户源，不能把内置基线清空。

## 2. 唯一真源

1. **内置默认源**：由 daemon 常量 `DEFAULT_CORS_ORIGINS` 定义，只读。
2. **用户源**：`Config::cors_origins`，持久化在 `download-engine.toml` 顶层 `cors_origins`（逗号分隔字符串）；`ORIG_CORS_ORIGINS` 只在没有 toml 用户清单时提供初始值，一旦界面保存过清单，toml 优先，避免远程源被 env 重复灌回。
3. **运行期有效集** = 内置默认源 ∪ 用户源。CORS 层用共享配置快照的 predicate 每次请求求值，写完配置即时生效，不要求重启。
4. `GET /api/config` 下发 `cors_origins`（用户源）与 `default_cors_origins`（内置基线），UI 只编辑前者。

## 3. 契约

### `PUT /api/config/cors`

- 请求：`{"origins": ["http://192.168.28.81:5180"]}`；数组整体替换用户源。
- 成功：`{"ok": true, "cors_origins": [...], "default_cors_origins": [...]}`，并广播 config changed 事件。
- 校验：只接受 `http` / `https` / `tauri` scheme，必须带 host，可选端口必须是 `u16`，不接受路径 / 查询 / 片段 / 通配符 / 逗号 / 空白；空数组 = 清空用户源。
- 失败：非法 origin → 422；持久化失败 → 500；两者都不得改动运行内存中的清单。

### 浏览器判据

- 预检 `OPTIONS /api/config` 带 `Origin: <源>`：在清单内回 `Access-Control-Allow-Origin: <源>`；不在清单内不回该头。
- 普通 `GET /api/config` 同样按清单放行。
- 添加后立即生效；删除后立即失效；重启后持久化结果保持。

## 4. 界面

- 设置 → 网络区块新增「WEB 访问源」卡片：
  - 输入框 `data-testid="settings-cors-origin-input"`；
  - 添加按钮 `data-testid="settings-cors-origin-add"`；
  - 用户源列表 `data-testid="settings-cors-origin-list"`；
  - 每行删除按钮 `data-testid="settings-cors-origin-remove"`。
- 内置默认源只读展示，不提供删除按钮；空用户源显示空态，不伪装成「没有默认源」。
- 添加 / 删除直接写 `PUT /api/config/cors`，不做 localStorage 镜像；失败就地显示原因并回退编辑态。

## 5. 验收

- Rust 单测覆盖 origin 归一化与持久化往返。
- `verify_bug1065_cors_origins.cjs` 启动临时 daemon（独立端口、独立 cwd、关闭 TG），真实发预检：
  1. 未加入的 LAN 源被拒；
  2. `PUT` 加入后同一源被放行；
  3. `PUT` 清空后同一源再次被拒；
  4. toml 持久化含该源；
  5. 内置本机源始终可用。
- 脚本必须支持 `--teeth`：临时装回「静态白名单」实现时断言判红。
