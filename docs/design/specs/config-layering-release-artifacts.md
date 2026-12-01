---
status: decided
topic: storage
module: engine+shell
date: 2026-12-01
decided-by: 用户（2026-12-01「download-engine.toml文件也有问题,里面是配置,配置属于config. 默认支持属于内置,分类支持属于默认+Config等等」；2026-11-16 BUG-894 方案 A「收敛到数据目录」）
decided-at: 2026-12-01
landed-in: tauri-shell/src-tauri/src/lib.rs,download-engine/crates/orig-daemon/src/main.rs,download-engine/crates/orig-daemon/src/config.rs,download-engine/crates/orig-daemon/src/routes.rs
superseded-by: —
scope: daemon 运行期产物落点（CWD 固定）+ 配置三层模型（内置默认 / config 差异 / 合成），禁止发布目录 bin/ 再产生 thumb-cache 与 download-engine.toml
enforced-by: 改 daemon 启动 current_dir、Config::load/save 路径、分类配置读写、media thumb 缓存目录前先对齐本文件 §4–§7
ref: docs/standards/module-spec.md；git-bug BUG-894 / BUG-1216；docs/design/specs/feature-download.md
---

# 配置分层与发布目录产物规格（BUG-1216）

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | daemon 配置分层与运行期产物落点 |
| 入口组件 | `tauri-shell/src-tauri/src/lib.rs::spawn_daemon_detached`（CWD 注入） |
| 关联文件 | `download-engine/crates/orig-daemon/src/main.rs`（media Config 装配）、`config.rs`（ClassifyConfig / load / save）、`routes.rs`（PUT classify）、`orig-media/src/routes.rs::media_item_thumb`、`orig-tg/src/grammers.rs` |
| 关联 BUG / 决策档 | BUG-1216、BUG-894（方案 A）；`docs/standards/module-spec.md` |

## 1. 模块定位与边界

- **职责**：① 让 daemon 的相对路径产物落在**数据根**而非发布目录；② 把配置拆成三层，配置文件只存用户差异。
- **不做什么**：不改配置项本身的含义、不改 daemon 端口/鉴权、不迁移用户既有配置值、不删除已有数据。
- **单一真源**：
  - 数据根 = `orig-daemon::state::tg_data_dir()`（`<data_dir>`，绝对路径）。
  - 内置默认 = `ClassifyConfig::defaults()`（`config.rs:73`）。
  - 合成规则 = `ClassifyConfig::merged_map()`（`config.rs:99`）。
  - 缩略图落点 = `<data_dir>/media/thumb-cache` 与 `<data_dir>/tg/thumb-cache`（数据根内），**不是** `<CWD>/thumb-cache`。
- **分层归属**：`engine+shell`（壳负责 CWD 注入；引擎负责配置读写与缓存落点）。

## 2. 状态显示清单

本模块无新增 UI 读数；仅约束磁盘产物位置与配置内容形态。

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 异常态 |
|---|---|---|---|---|---|
| — | 无 | 无 UI 状态 | — | — | — |

## 3. 渲染规范

无 UI 变更。发布目录 `bin/` 只保留程序与动态库；数据目录只保留运行期产物与配置。

## 4. 数据来源与接口

### 4.1 CWD 注入（壳侧 + daemon 自锚定）

`spawn_daemon_detached`（`lib.rs:459`）拉起 daemon 前，对 `std::process::Command` 设 `current_dir(<data_dir>)`：
- `<data_dir>` 用 `daemon_tg_data_dir(app)` 的返回值，规则**必须与 daemon 侧 `state::tg_data_dir()` 一致**：优先 `%APPDATA%\com.origadmin.orighub`（且含 `tg/store.db`），否则回退 `app_path().app_data_dir()`。
  - **实测坑（2026-12-01）**：Windows 上 Tauri `app_data_dir()` 返回 `%LOCALAPPDATA%\com.origadmin.orighub`，而 daemon 真源在 `%APPDATA%\com.origadmin.orighub`。只注入裸 `app_data_dir()` 会让 CWD 指向另一份目录，配置再次分裂（`ORIG_TG_DATA` 同理）。
- daemon 侧 `main.rs` 在 `Config::load()` **之前**再 `std::env::set_current_dir(tg_data_dir())` 自锚定：无论谁拉起（壳 / dev / 直接跑二进制），相对路径都落到 daemon 认定的数据根，不依赖壳注入正确。
- daemon 侧 `daemon_endpoint_file()`（`state.rs:215` = `tg_data_dir()/daemon.endpoint`）与日志（`ORIG_LOG_DIR` / `daemon_console_log(app)`）均为绝对路径，不受 CWD 影响。
- 未设时 daemon 的 CWD 继承桌面壳 = `bin/`，是 BUG-894/BUG-1216 的根因。

### 4.2 Config 路径（引擎侧）

- `Config::load()` = `load_from("download-engine.toml")`（`config.rs:402-403`）；所有 `save_*("download-engine.toml")`（`routes.rs` 多处、`config.rs` 多处）用相对文件名。
- 相对文件名的解析基准必须是 4.1 注入的数据根 ⇒ 配置文件落到 `<data_dir>/download-engine.toml`。
- 数据根已有权威配置（proxy socks5、tg enabled、全量 classify），不得被迁移或覆盖。

### 4.3 缩略图缓存落点

- daemon 内嵌 media：`main.rs:260` 用 `MediaStore::open(orig_media::own_store::db_file(&data_dir))` 打开库（绝对路径），但给 `AppState::new` 传的 `orig_media::config::Config::default()`（`main.rs:270`）的 `db_path = ./tg_store.db`（`orig-media/src/config.rs:64`，相对）⇒ 相对路径 + CWD=bin ⇒ `bin/thumb-cache`。修复：注入 `db_path = <data_dir>/media/media_library.db`，使 `media_item_thumb`（`orig-media/src/routes.rs:7917-7921`）的 `db_path.parent()/thumb-cache` 落数据根。
- orig-tg 侧：`grammers.rs:356-364` 同样取 `cfg.db_path.parent()/thumb-cache`；其 `cfg.db_path` 由 `ORIG_TG_DB` 注入为绝对 `<data_dir>/tg/store.db`（`state.rs:751`）⇒ 落 `<data_dir>/tg/thumb-cache`，已是正确落点，**不改**。

### 4.4 配置三层模型（分类规则）

| 层 | 定义 | 落点 | 是否落盘 |
|---|---|---|---|
| 内置层 | `ClassifyConfig::defaults()`（`config.rs:73-96`）：mp4→Videos 等 55 条 | 代码常量 | 否 |
| 配置层 | `<data_dir>/download-engine.toml` 的 `[[classify.map]]`，只存用户显式差异 | 数据根文件 | 是 |
| 合成层 | `merged_map()` = defaults 覆盖后应用用户差异（`config.rs:99-105`） | 运行时内存 | 否 |

- **写入契约**（`put_config_classify`，`routes.rs:2486-2517`）：req.rules 为全量合并表；持久化前必须过滤掉与 `defaults()` 完全相同的项，只差异落盘；返回给前端的 `classify_rules` 仍是合成后全量（前端展示不变）。
- **读取契约**（`load_from`，`config.rs:455-467`）：toml 里的差异项载入 `cfg.classify.map`；`classify()` 经 `merged_map()` 合成后使用，行为不变。
- **存量兼容**：数据根既有全量默认表 toml 无需迁移；下次保存时按写入契约自动收敛为差异形态。

## 5. 更新频率与刷新模型

- CWD 注入：每次 `spawn_daemon_detached` 拉起 daemon 时一次。
- 配置写入：`PUT /api/config/*` 触发；分类走 4.4 差异过滤。
- 缩略图缓存：`media_item_thumb` 命中缺失时写一次，路径由 4.3 决定。

## 6. 状态语义与判据

### 6.1 落点判定

| 产物 | 正确落点 | 错误落点（FAIL） |
|---|---|---|
| `download-engine.toml` | `<data_dir>/download-engine.toml` | `<CWD>/download-engine.toml`（bin/） |
| media 缩略图 | `<data_dir>/media/thumb-cache/media_*_*.jpg` | `<CWD>/thumb-cache/media_*_*.jpg`（bin/） |
| TG 缩略图 | `<data_dir>/tg/thumb-cache/*` | bin/ 下任何 thumb-cache |

### 6.2 硬约束（违反即 FAIL）

1. 壳拉起 daemon 必须设 `current_dir`，且值与 daemon `tg_data_dir()` 同规则（Roaming + `tg/store.db` 探测），不是裸 `app_data_dir()`。
2. daemon 在 `Config::load()` 之前必须 `set_current_dir(tg_data_dir())` 自锚定；`Config::load/save` 继续用相对文件名 `download-engine.toml`（不得改成到处硬编码绝对路径），正确性由自锚定保证。
3. daemon 内嵌 media 的 `orig_media::config::Config` 的 `db_path` 必须注入绝对 `<data_dir>/media/media_library.db`。
4. `put_config_classify` 持久化前必须过滤与 `defaults()` 相同的项；配置层只含差异。
5. `merged_map()` 语义不变：内置默认 + 用户差异。
6. 反向证伪：`--teeth` 下判据必须全部 FAIL（断言的旧形态与修复后形态互斥）。

## 7. 验收判据

- S1：壳拉起 daemon 设 `current_dir` 为绝对数据根，且目录规则与 daemon 同款（源码判据 + 反向证伪）。
- S1b：daemon 在 `Config::load()` 前自锚定 CWD 到 `tg_data_dir()`（源码判据 + 反向证伪）。
- S2：daemon 内嵌 media `Config::db_path` 注入绝对路径（源码判据 + 反向证伪）。
- S3：配置写入按 `defaults()` 过滤差异（源码判据 + 反向证伪 + 行为单测）。
- S4：`download-engine.toml` 与 thumb-cache 落点规则（源码判据）。
- S5：真栈验收（用户双击 `bin/orig-hub.exe` 后 bin/ 不再产生这两个产物）——沙箱无法做 GUI 终验，交用户。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-01 | 初版，裁定三层模型与 CWD/落点契约 | BUG-1216；用户原话见 §讨论节点台账 |
| 2026-12-01 | 真栈验收发现壳 `app_data_dir()`=Local 与 daemon 真源 Roaming 分裂；补壳目录规则对齐 + daemon 自锚定 | `verify_bug1216_artifacts_live.cjs` 10/10；壳日志 `app_local_data_dir=Local` |

## 讨论节点台账

| 节点 | 结论 | 落点 | 时机 / 原话 |
|---|---|---|---|
| `M1` | bin 三产物（tg_store.db 空壳 / thumb-cache / download-engine.toml）按 896 模型收敛到数据目录；根因是相对 CWD + 壳拉起未固定 current_dir | `scripts/bug_review_round2.py:43-46`；本规格 §4.1/§4.3 | 2026-11-16 BUG-894 用户回复「A」 |
| `M2` | 复报 M1 未落地；新增三层模型裁定：内置默认 / config 差异 / 合成 | 本规格 §4.4、§6；BUG-1216 | 2026-12-01 用户原话「thumb-cache又产生了. download-engine.toml文件也有问题,里面是配置,配置属于config. 默认支持属于内置,分类支持属于默认+Config等等」 |
| `M3` | 用户质疑「你不删我怎么知道删除是否影响APP,这个测了吗?」⇒ 删 bin 产物 + 真栈验收；发现并修正壳 Local/daemon Roaming 目录分裂 | 本规格 §4.1；`verify_bug1216_artifacts_live.cjs`；commit 见 §8 | 2026-12-01 用户复报 |
