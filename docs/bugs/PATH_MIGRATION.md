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
| `tauri-shell/src/components/media/EpisodeExpanded.tsx` | `tauri-shell/src/components/media/SeriesDetail.tsx` |
| `tauri-shell/src/components/media/SeriesAlbum.tsx` | `tauri-shell/src/components/media/SeriesDetail.tsx` |
| `tauri-shell/src/components/media/SeriesHero.tsx` | `tauri-shell/src/components/media/SeriesDetail.tsx` |
| `tauri-shell/src/shell/StatusBarMonitor.tsx` | `tauri-shell/src/shell/StatusBarDebug.tsx` |
| `tauri-shell/verify/verify_bug307_sidebar_split.cjs` | `tauri-shell/verify/MANIFEST.md` |

- 本轮改档 5 份、替换 9 处；零代码/零设计变更。
