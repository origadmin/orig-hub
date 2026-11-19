---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-19
decided-by: AI 依据真栈 headless:false 实测与代码唯一真源裁定（BUG-1078 终裁）
decided-at: 2026-11-19
landed-in: docs/design/specs/feature-playback.md；download-engine/crates/orig-media/src/media.rs；tauri-shell/verify/verify_bug978_playable_first_frame.cjs；tauri-shell/verify/verify_hevc_direct_capability.cjs
superseded-by: —
scope: HEVC 在本产品中的支持口径：浏览器内核能力、应用可播性判据、测量方法、不可播形式的出口
enforced-by: verify_bug978_playable_first_frame.cjs；verify_hevc_direct_capability.cjs；verify_bug1075_unplayable_copy_halt.cjs；accept_online_zero_frame_bug951.cjs
ref: docs/design/decisions/playback-delivery-choice-2026-11-09.md §2.3/§7.1；docs/design/specs/feature-playback.md §6；BUG-978；BUG-1044 A；BUG-1047 A；BUG-951；BUG-1044；BUG-1073；BUG-1075；BUG-1078
---

# HEVC 到底支不支持：核心准确终裁（BUG-1073 / BUG-1078）

## 1. 结论

**HEVC 能直投。** 当前真栈 + Edge 157 上，12/12 个 HEVC/mov 样本真实出帧，首帧 0.12–0.92 秒；`canPlayType('video/mp4; codecs="hvc1"/"hev1"/"hevc"')` 全部返回空字符串，但它与真实解码结果相反，**不得作为判据**。

唯一可播判据：`readyState>=2 && videoWidth>0`（真实解码）。唯一真源：后端 `derive_direct_playable()` 经 `/format` 下发的 `directPlayable`。`hevc/hev1/hvc1` 已移出 `DENY_CODEC`。

真不可直投的形式（裸 MPEG-TS/m2ts/ts 容器、mpeg4/mpeg2video/mpeg1video/prores/ffv1/vc1）继续 `directPlayable=false`，`/stream` 无产物时 410 → halted + 「生成可播放副本」出口。播放期恒 0 ffmpeg（BUG-1044 A），不恢复 live 冷转码，不按 UA 分流。

## 2. 为什么口径反复了好几轮（逐条对齐）

| 时间 / 结论 | 当时的证据 | 现在裁定 |
|---|---|---|
| BUG-951：本机可直解 HEVC，首帧 0.6–0.9s | 在线流样本 `items/415`、`673` 的真实解码 | 事实成立；被 BUG-978 错误推翻 |
| BUG-978：HEVC 原文件零帧，必须转码 | `cdp.launch()` 默认 **headless**，item 2374 `readyState=4/currentTime=7.6/videoWidth=0x0`（8–12s） | **证据无效**：`verify/lib/cdp.cjs:830` 明确默认 headless，且 headless 下 `videoWidth` 恒 0。据此写入黑名单是误判 |
| BUG-1047 A：判据收敛到后端唯一真源 | 把前端黑名单原样搬到 `derive_direct_playable()` | 架构收敛正确，但**继承了 BUG-978 的错误数据**；错误从前端扩散到后端 |
| BUG-1075：无副本时 `/stream` 410 → halted | 真实不可播项需要的出口 | 出口本身正确；但 HEVC 被错误归入「不可播」，用户侧直投被封死 |
| BUG-1073：区分内核能力 vs 产品承诺 | 基于当时（错误的）黑名单 | 分层方法正确，结论受污染；已由 BUG-1078 终裁替代 |
| **BUG-1078：HEVC 可直投** | `headless:false` 真栈实测 12/12 出帧；同一 item 2374 首帧 0.18s / 1920x1080 / 48 帧 | **终裁**：判据 = 真实解码；测量必须 headless:false |

反复的三个根因：①测量方法不统一（headless 与有头混用，`videoWidth` 判据在 headless 下恒假）；②样本级外推（720p/1080p/大文件被推广成全族结论）；③把 `canPlayType` 的「声称不支持」当成真实解码结论。

## 3. 当前代码事实

- `download-engine/crates/orig-media/src/media.rs::derive_direct_playable()`：`DENY_CODEC = ["mpeg4","mpeg2video","mpeg1video","prores","ffv1","vc1"]`，`DENY_CONTAINER = ["mpegts","m2ts","ts"]`；hevc 族不在其中。
- 单测 `derive_direct_playable_allows_hevc_and_denies_only_real_failures_bug1078()` 钉住 hevc→true、真实不可解码族→false、mpegts 容器→false、大小写/空白归一化。
- `GET /api/media/items/415/format`：`available:true, directPlayable:true, codec:"hevc", container:"mov"`。
- `tauri-shell/src/api/media.ts::isBrowserNativePlayable(fmt)`：仅 `fmt?.directPlayable !== false`；无本地黑名单。
- `tauri-shell/verify/verify_hevc_direct_capability.cjs`：`cdp.launch({headless:false})`，判据 `readyState>=2 && videoWidth>0`。
- `tauri-shell/verify/verify_bug1075_unplayable_copy_halt.cjs`：不可播样本改用 item 488（h264/mpegts，`format=false`、`/stream=410`）。

## 4. 实测证据（BUG-1078，可复现）

命令：`node tauri-shell/verify/verify_hevc_direct_capability.cjs 415 2374 354 357 404 416 426 427 435 436 445 446`

- 浏览器：`Chrome/157.0.0.0 ... Edg/157.0.0.0`；`canPlayType` hvc1/hev1/hevc 均为 `""`。
- `decoded`：item 415（首帧 0.92s / 720p / 63 帧）、2374（**0.18s / 1920x1080 / 48 帧**）、354、357、404、416、426、427、435、436、445、446；`notDecoded=[]`。
- 全部 `readyState=4`，`currentTime` 持续推进，`videoWidth` 720/1280/1920。

## 5. 判据边界（不再外推）

| 场景 | 结论 |
|---|---|
| HEVC/hev1/hvc1（mov/mp4） | 可直投 `/raw`；以真实出帧为准 |
| H.264/AV1/VP9 等 | 可直投 `/raw` |
| MPEG-TS/m2ts/ts 容器（含伪装 .mp4） | 不可直投；halted + 生成副本出口 |
| mpeg4/mpeg2video/mpeg1video/prores/ffv1/vc1 | 不可直投；同上 |
| 任何编码的真实解码失败 | 运行时零帧预算兜底 → halted + 生成副本出口；不归因 codec 名 |
| 未来要改判据 | 只允许改后端唯一真源；测量必须 headless:false；不得用 canPlayType；不得恢复播放期 live ffmpeg |

## 6. 验收证据

- `node tauri-shell/verify/verify_bug978_playable_first_frame.cjs`：静态判据 + 真栈 `/format` + 有头 CDP 真实出帧；`--teeth` 4/4 判红。
- `node tauri-shell/verify/verify_hevc_direct_capability.cjs`：12/12 HEVC 样本出帧。
- `node tauri-shell/verify/verify_bug1075_unplayable_copy_halt.cjs`：mpegts 样本 halted 出口仍成立（13 checks + teeth）。
- `python download-engine/verify/verify_bug1047_convergence.py`：架构收敛契约（含 HEVC 放开后的新判据）。

## 7. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-19 | 首版裁定：分层内核能力 vs 产品承诺、HEVC 判 false | BUG-1073 |
| 2026-11-19 | **终裁**：查明 BUG-978 为 headless 测量假象，HEVC 恢复可直投；判据钉死为真实解码 + headless:false | BUG-1078；12/12 真栈实测；item 2374 0.18s |
