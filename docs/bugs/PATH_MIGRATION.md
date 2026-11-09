# 验收证据路径迁移表（机器生成，勿手改）

> 生成：`python scripts/fix_evidence_refs.py`。
> 背景：BUG-805 / D2-B 把媒体域整体从 `orig-tg` 迁入 `orig-media`，
> 历史档里 85 处「实现路径」仍指旧落点，跨机器复核时文件不存在。
> 本表保留旧→新的对应关系，档内只写当前真源。

| 旧路径（历史） | 当前真源 |
| --- | --- |
| `download-engine/crates/orig-tg/src/cache.rs` | `download-engine/crates/orig-media/src/cache.rs` |
| `download-engine/crates/orig-tg/src/config.rs` | `download-engine/crates/orig-media/src/config.rs` |
| `download-engine/crates/orig-tg/src/ffmpeg_caps.rs` | `download-engine/crates/orig-media/src/ffmpeg_caps.rs` |
| `download-engine/crates/orig-tg/src/installer.rs` | `download-engine/crates/orig-media/src/installer.rs` |
| `download-engine/crates/orig-tg/src/login.rs` | `download-engine/crates/orig-media/src/login.rs` |
| `download-engine/crates/orig-tg/src/lru.rs` | `download-engine/crates/orig-media/src/lru.rs` |
| `download-engine/crates/orig-tg/src/media.rs` | `download-engine/crates/orig-media/src/media.rs` |
| `download-engine/crates/orig-tg/src/monitor.rs` | `download-engine/crates/orig-media/src/monitor.rs` |
| `download-engine/crates/orig-tg/src/state.rs` | `download-engine/crates/orig-media/src/state.rs` |
| `download-engine/crates/orig-tg/src/store.rs` | `download-engine/crates/orig-media/src/store.rs` |
| `download-engine/crates/orig-tg/src/transcode.rs` | `download-engine/crates/orig-media/src/transcode.rs` |
| `tauri-shell/src/shell/StatusBarMonitor.tsx` | `tauri-shell/src/shell/StatusBarDebug.tsx` |
| `tauri-shell/verify/verify_bug307_sidebar_split.cjs` | `tauri-shell/verify/MANIFEST.md` |

- 本轮改档 124 份、替换 182 处；零代码/零设计变更。

## 第 2 批（2026-11-09 归零）

- 失效路径一律改指当前真源；模板占位符（`BUG-NNN.md` / `BUG-XXX.md`）改写成文字说明，不再伪装成文件路径。
- 历史重写后不可达的提交 hash 不再作为跨机器可核引用，统一改为指向本表的入库路径说明（不伪造 hash）。
- 用户历史判 NG 的 3 档按真实处置更新当前确认值，原 NG 原话保留在正文。
