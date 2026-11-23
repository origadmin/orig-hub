# 2026-11-24 release/bin 替换对账结论

## 依据
- 用户授权关闭 OrigHub 桌面壳并跑替换对账。
- 交付铁律：`bin/` 产物必须逐字节等于 `target/release/` 产物，且 `scripts/check-delivery.py` 必须 PASS；前端改动必须编译进桌面壳（dev 页 5180 生效不算交付）。

## 版本清单（本次落 `bin/` 的产物）

| 产物 | 版本资源 | SHA-256 | 落盘时间 | 大小 |
| --- | --- | --- | --- | --- |
| `bin/orig-hub.exe` | FileVersion / ProductVersion = `0.1.0`，ProductName = `Orig Hub` | `4f23f8bf08bd41211c6820d008b5ebbfe62569ad106e7b75bf970bae32ca36f9` | 2026-11-24 01:44:56 +08:00 | 11,896,832 B |
| `bin/orig-daemon.exe` | 无版本资源（Rust 二进制） | `741b861e47f8a5752cf4bfca345019300001ae4cc1158c3e61e745401ef7c731` | 2026-11-24 01:44:56 +08:00 | 23,569,408 B |
| `bin/orig-tg.exe` | 无版本资源（Rust 二进制） | `343fb82110c023a8f4023f02597fe597ddf2eb382317f19cfe4df67244be5dd0` | 2026-11-24 01:44:56 +08:00 | 23,507,968 B |

- 应用版本配置：`tauri-shell/src-tauri/tauri.conf.json` 与 `tauri-shell/package.json` 均为 `0.1.0`。
- 安装包：`bin/Orig Hub_0.1.0_x64-setup.exe`（14,546,621 B）、`bin/Orig Hub_0.1.0_x64_en-US.msi`（21,590,016 B）。
- 对应源码 HEAD：`eb5c612a fix(ui): BUG-1147 invalidate series catalog on cache task terminal`（01:31:41），其父提交 `f6c81870 fix(engine): BUG-1146 self-heal interrupted ingest items`（00:48:47）。两者均未 push。
- 本壳包含的修复：BUG-1146（中断入库自愈）、BUG-1147（剧集目录缓存失效）。

## 执行经过

1. **关壳与释放占用**：probe 显示桌面壳 `orig-hub.exe`(60980) 已退出，但残留孤儿 sidecar `orig-daemon.exe`(13376) → `orig-tg.exe`(28084) 仍占用 `bin/` 二进制。先发 `CloseMainWindow()`，未退出再按 PID 精准 `Stop-Process`；未碰无关进程，`running_processes_killed: 0`。
2. **首轮替换暴露陈旧**：首轮 apply 后逐字节对账通过，但 `sync-sidecars.sh --check` 报 FAIL——`target/release/` 产物 mtime（00:41/00:42）早于源码 `store.rs`（00:46）。根因：BUG-1146 测试夹具追加后未重建 release。产物虽含 `ingest_intent` 符号，功能正确，但 mtime 判据不过。
3. **重建引擎**：在进程已关的窗口期执行 `cargo build --release -p orig-daemon -p orig-tg`（1m56s）。新产物 hash：tg `343fb821…`、daemon `741b861e…`。重新 `prepare → apply`，`matches_source: true`。
4. **重建桌面壳**：`bin/orig-hub.exe` 停在 22:27 旧版，BUG-1147 前端改动未进壳。完整跑 `bash scripts/deliver.sh`（约 4 分钟）：前端构建（tsc + vite build）→ 打壳（tauri build）→ 三产物落 `bin/` → 过期副本清理（每 exe 留 1 份 retired）。
5. **最终对账**：全绿（见下节）。

## 验收结果

| 检查 | 结果 |
| --- | --- |
| `bash scripts/sync-sidecars.sh --check` | `OK - sidecar 产物与源码同步（check only）`，exit 0 |
| 逐字节 `bin/orig-tg.exe` vs `download-engine/target/release/orig-tg.exe` | SHA-256 均为 `343fb821…`，一致 |
| 逐字节 `bin/orig-daemon.exe` vs `download-engine/target/release/orig-daemon.exe` | SHA-256 均为 `741b861e…`，一致 |
| `python scripts/check-delivery.py` | `check-delivery: PASS`，exit 0；hub/daemon/tg 三个产物 mtime 均 ≥ 最新源码 |
| `git status --short` | 干净（无未提交改动） |
| 端口 | 19786 / 19787 CLOSED（壳已关，未重启）；5180 OPEN（vite 归用户） |

## 关键坑点 / 防再发

- `bin-update.py` 的 apply 只覆盖 `orig-tg.exe` / `orig-daemon.exe`，**不覆盖 `orig-hub.exe`**；前端改动必须走 `scripts/deliver.sh` 重新打壳才算交付。
- 源码 mtime 晚于产物即判陈旧，与功能对错无关；BUG-1146 测试夹具追加后必须重建 release，不能只 apply 旧产物。
- `bash scripts/deliver.sh --help` 不被识别为帮助参数，会直接触发完整交付；用 `head` 截断其输出会因 SIGPIPE 中断打壳（本次踩过一次，壳 MISSING），应使用 `| tail -50` 并取 `${PIPESTATUS[0]}`。
- 关壳前先 `probe`；壳已退而 sidecar 成孤儿进程时，按 PID 精准关闭，不做无差别查杀。

## 待 UAT

- 用户重开桌面壳后确认：① 同一会话第二批入库弹窗能否选中刚建的剧集（BUG-1147）；② 中断入库的项重启后是否自愈、纯缓存下载是否被误登记（BUG-1146）。
- UAT 通过后由用户关闭 BUG-1146、BUG-1147。
