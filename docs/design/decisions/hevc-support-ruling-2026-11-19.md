---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-19
decided-by: AI 依据代码唯一真源与真栈实测裁定（用户要求「核心准确，不要靠猜测」）
decided-at: 2026-11-19
landed-in: docs/design/specs/feature-playback.md；download-engine/crates/orig-media/src/media.rs；tauri-shell/src/api/media.ts；tauri-shell/src/components/MediaViewer.tsx；tauri-shell/src/components/media/VideoPlayer.tsx
superseded-by: —
scope: HEVC 在本产品中的支持口径：浏览器内核能力、应用可播性判据、无副本时的失败出口，以及未来放开 HEVC 直投的前置条件
enforced-by: verify_bug978_playable_first_frame.cjs；verify_bug1075_unplayable_copy_halt.cjs；accept_online_zero_frame_bug951.cjs
ref: docs/design/decisions/playback-delivery-choice-2026-11-09.md §2.3/§7.1；docs/design/specs/feature-playback.md §6；BUG-978；BUG-1044 A；BUG-1047 A；BUG-1073；BUG-1075
---

# HEVC 到底支不支持：核心准确裁定（BUG-1073）

## 1. 结论

**分两层回答，混为一谈就是过去口径反复的根因：**

1. **浏览器内核层：某些 HEVC 样本能解。** 2026-11-09 的干净短样本在 Edge 156 / Chrome 156 上实测 `hev1` 可播；BUG-951 时期 `items/415`（720p HEVC）首帧 0.63s、`items/673`（1080p HEVC）首帧 0.92s。这是**特定样本 + 特定投递结构**下的事实，不代表所有 HEVC 字节都能解。
2. **当前应用层：HEVC 默认不可直投。** 唯一判据是后端 `derive_direct_playable()`；`hevc/hev1/hvc1` 与 mpegts、mpeg4 等一起进 `DENY_CODEC`，`/format` 下发 `directPlayable=false`。前端只读这个布尔，不再自带黑名单，也不按扩展名 / `canPlayType` / UA 猜。
3. **当前保证可播的唯一路径：** 用户显式点击「生成可播放副本」，生成 H.264/mp4 兼容副本；回放命中 `/stream` 的 `proxy` 或 `part` 产物。**未生成副本时 `/stream` 返回 410，播放器不回退 `/raw`，停在 halted 遮罩并露出生成出口。**

一句话：**内核可能能解；本产品当前不承诺 HEVC 直投；要稳定播放必须生成兼容副本。**

## 2. 为什么「之前说支持，现在又不支持」

| 时间 / 证据 | 当时结论 | 现在如何看待 |
|---|---|---|
| 2026-11-09 短样本实测（Edge/Chrome 156） | HEVC/AV1/VP9/H.264 均可解，`canPlayType` 与真实解码一致 | 证明内核能力存在；该文档 §7.1 已明确**不得外推**为 codec 不再是约束 |
| BUG-951：`items/415`、`items/673` 首帧 0.63s / 0.92s | 本机 HEVC 可直投 `/raw` | 样本事实成立；它证明的是**那两条字节**，不是所有 HEVC |
| BUG-978：`item 2374`（1080p HEVC/mov，737,617,897 B） | 直投 `/raw` 时 `readyState=4`、时间轴在走、`videoWidth=0` 持续 8–12s | 推翻「看 codec 名即可直投」；大文件 / 容器 / 索引结构会让同一 codec 零帧 |
| BUG-1044 A（2026-11-17 用户拍板） | 播放期 ffmpeg 恒 0，禁止 live 冷转码兜底 | `/stream` 无产物必须显式 410，不能靠播放时现转「救回来」 |
| BUG-1047 A（2026-11-18） | 可播性真源收进后端 `derive_direct_playable()` | 前端删除本地黑名单与运行时试错；`hevc/hev1/hvc1` 一律 false |
| BUG-1075（2026-11-19） | 无副本时 `/stream` 410 → 隐式回退 `/raw` → 二次 error → 无出口 fatal，表现为卡死/崩溃 | 已在 probe 阶段阻断：无副本零媒体请求，直接 halted + 生成副本出口 |

口径不是「从支持改成不支持」，而是**判定层级从样本级外推升级到字节级真源**：只看 codec 名会撒谎，只有落库 `format_json` + 真实投递结构 + 落盘副本能作为承诺。

## 3. 当前代码事实（唯一可引用真源）

- `download-engine/crates/orig-media/src/media.rs::derive_direct_playable()`：`DENY_CODEC` 含 `hevc/hev1/hvc1`，返回 `Some(false)`。
- `GET /api/media/items/2374/format`：`available:true, directPlayable:false, codec:"hevc", container:"mov"`。
- `GET /api/media/items/2374/stream`：`410 Gone`，`x-orig-stream: unavailable`，body 明确要求先生成可播放副本。
- `tauri-shell/src/api/media.ts::isBrowserNativePlayable(fmt)`：仅 `fmt?.directPlayable !== false`；无本地 codec 黑名单。
- `tauri-shell/src/components/media/useStreamReadiness.ts`：`copyAvailable` 由 `/stream?probe=1` 的 `mode` 派生，只有 `proxy` / `part` 为真。
- `tauri-shell/src/components/media/VideoPlayer.tsx`：非 native 且无副本时不挂视频源；首 error 或本地 `/stream` 12s 无首帧进 `halted[data-reason="stream-unavailable"]`，渲染 `player-generate-playable-copy`。

## 4. 什么情况下能支持

| 场景 | 结论 | 依据 |
|---|---|---|
| H.264/mp4 或不在 `DENY_CODEC` 的编码 | 可直投 `/raw`（仍以真实解码为准） | `directPlayable !== false` |
| HEVC 且已有 H.264/mp4 兼容副本 | 可从 `/stream` 的 `proxy` / `part` 播放 | probe `copyAvailable=true` |
| HEVC 且无兼容副本 | **不可播**；halted + 生成副本按钮；不发 `/raw` | `/format=false` + `/stream 410` + BUG-1075 |
| 浏览器内核对某 HEVC 样本能解 | 只是能力事实，**不作为产品准入判据** | 2026-11-09 实测范围收窄 |
| 未来要放开 HEVC 直投 | 只允许改后端唯一真源，且必须先对真实大文件 / moov 位置 / 分片结构做复测；不得只删 codec 字符串，不得恢复播放期 live ffmpeg，不得按 UA 分流 | BUG-978 / BUG-1044 A / BUG-1047 A |

## 5. 验收证据

- `node tauri-shell/verify/verify_bug978_playable_first_frame.cjs`：`ALL PASS（8 checks）`；静态 4/4 + 真栈 item 2374 的 `/format=false`、`/stream=410`、零 `/raw`、halted 与按钮可见。
- `node tauri-shell/verify/verify_bug978_playable_first_frame.cjs --teeth`：`4/4 判红`。
- `node tauri-shell/verify/verify_bug1075_unplayable_copy_halt.cjs`：`ALL PASS（13 checks）`，`--teeth 6/6 判红`。
- `node tauri-shell/verify/accept_online_zero_frame_bug951.cjs`：`17/17 PASS`，`--teeth 11 判红`。

## 6. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-19 | 首版裁定：拆开内核能力与产品可播性，钉住「无副本必须生成兼容副本」，修正过时验收判据 | BUG-1073；真栈 item 2374 |
