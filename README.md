# Orig Hub

桌面端媒体 / 下载管理器。Rust 引擎（`download-engine/`）+ Tauri v2 壳（`tauri-shell/`）。

## 快速开始

前置：Python 3.9+、Rust stable（MSVC toolchain）、Node 18+。

**双击 `scripts\hub.cmd`**，出现菜单后按数字选择（`1` 启动应用，`2` 启动开发栈）。

命令行等价：

```bash
python scripts/hub.py release run     # 启动已构建的应用（tauri-shell/src-tauri/target/release/orig-hub.exe）
python scripts/hub.py dev start       # 启动开发栈，浏览器开 http://localhost:5180
python scripts/hub.py status          # 两个世界的总览
```

也可以直接双击 `bin\orig-hub.exe`。

> **`bin/` 与 `target/release` 里的产物不会自动更新。** 源码改了不重打壳，
> 改动只活在 dev 页 —— 双击的 app 还是旧界面。判据只有一条：
> `python scripts/check-delivery.py` 必须 PASS（详见「改了代码之后」）。

## 两个世界（端口刻意错开，不要同时跑）

| 世界 | 入口 | 端口 | 形态 |
|---|---|---|---|
| release（app） | `bin/orig-hub.exe` / `hub.py release run` | 19786 / 19787 | 打包后的桌面应用，sidecar 内嵌 |
| dev（web） | `hub.py dev start` | 29786 / 29787 / 5180 | 浏览器开发页，前端热更新 |

- 数据根**共用**：`%APPDATA%\com.origadmin.orighub`（`tg/store.db`、媒体文件、`download-engine.toml`）。
- 运行态**分离**：端点文件、任务库、日志各自独立。
- **不要同时跑两套**：同一份 TG 会话双连接会被 Telegram 互踢。
- dev 端口上移到 29786 的原因：release 壳从 19786 起扫 64 个端口，
  若 dev 也用 19786，壳的 `ensure_daemon` 会把 dev 的 daemon 认成自己的并复用，
  任一方被停都会让另一方失去后端。

## 命令一览

```bash
python scripts/hub.py status                  # dev + release 总览（含产物新旧判定）
python scripts/hub.py dev start [--force] [--no-vite]
python scripts/hub.py dev stop | restart | status
python scripts/hub.py dev build [build-tg]    # 重建引擎，dev 热更新不中断
python scripts/hub.py dev web start|stop|status
python scripts/hub.py release build           # cargo + sync-sidecars + tauri build
python scripts/hub.py release run | stop | status
python scripts/hub.py release version 1.2.1   # 版本号写进两处真源（不 commit/tag/push）
```

`hub.py` 是 dev / release 进程的**唯一管理者**，不要手工 `taskkill`。

## 改了代码之后

| 你改的是 | 要做什么 | 命令 |
|---|---|---|
| 只改前端，dev 栈在跑 | 不用重建，刷新页面 | — |
| 前端，要让双击的 app 生效 | 重打壳 + 更新 `bin/` | `bash scripts/deliver.sh` |
| 引擎（Rust） | 重建引擎 + 重打壳 + 更新 `bin/` | `bash scripts/deliver.sh --engine` |
| 只想确认改动送到没有 | 产物新鲜度检查 | `python scripts/check-delivery.py` |

`deliver.sh` 的顺序是固定的：`tsc + vite build` → （`--engine` 时）停栈 → `cargo build --release` →
`sync-sidecars` → `tauri build` → 拷贝产物到 `bin/` → `check-delivery.py` 必须 PASS。
运行中的 `.exe` 在 Windows 上被文件锁住，所以必须先停栈再构建。

## 常见故障

| 现象 | 处置 |
|---|---|
| 界面空白 / 一直连不上 | 引擎死了。`python scripts/hub.py status` 看端口，`dev restart` 或 `release run` |
| 双击 app 看到的是旧界面 | `check-delivery.py` 会直接指出产物落后于哪个源文件；跑 `deliver.sh` |
| `npm run build` 报「工作区删除守卫」 | 构建产物落仓内被拦。用 `deliver.sh`，它会走 `tauri build` 而不是裸 `vite build` |
| 起了两套栈后 TG 掉线 | 同一 auth key 双连接被互踢，停掉其中一套 |
| 排查「端口通不通」时 `curl` 返回 000 | 本机 `http_proxy` 接管了环回，加 `--noproxy '*'` |

## 目录

```
orig-hub/
├── download-engine/   # Rust 引擎（crates: orig-core / orig-net / orig-protocol-* / orig-daemon / orig-tg）
├── tauri-shell/       # Tauri v2 壳（src-tauri/ + src/）
├── scripts/           # 入口与门禁（hub.py / deliver.sh / check-*.py）
│   └── dev/           # dev 栈实现（dev_stack.py + dev-stack.cmd）
├── docs/              # 设计、标准、缺陷追踪（docs/bugs/BUG-NNN.md）
├── bin/               # 交付产物（gitignored，deliver.sh 生成）
├── verify_shots/      # 验收证据（gitignored）
├── .gitignore
├── AGENTS.md
├── README.md
└── download-engine.toml
```

## 工程约定

- 提交信息：`<type>(<scope>): <subject>`，**全英文、LF 行尾**；`fix` 必须引用 `BUG-<编号>`。
- 缺陷追踪：`docs/bugs/BUG-NNN.md`，状态机 `open → in_progress → fixed/wontfix → closed`，
  `fixed` 必须有可核的「## 验收证据」。
- 门禁：`check-bugs.py`（登记一致性）、`check-decisions.py`（决策项可拍板性）、
  `check-pollution.sh`（目录污染）、`sync-sidecars.sh --check`（sidecar 一致性）、
  `check-delivery.py`（产物新鲜度）。钩子安装：`bash scripts/install-hooks.sh`。
- 全部细则见 **`AGENTS.md`**；开发 / 样式 / 模块三份标准在 `docs/standards/`。
