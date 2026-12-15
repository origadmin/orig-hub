---
status: decided
topic: delivery
module: shell
date: 2026-11-19
decided-by: 用户（2026-11-19「按照方案A最小样本处置」）
decided-at: 2026-11-19
landed-in: docs/design/specs/feature-playback.md §6.2；tauri-shell/src/lib/playbackCompat.ts；tauri-shell/src/components/PlaybackCompatStatus.tsx；tauri-shell/src/components/SettingsPanel.tsx；tauri-shell/src/components/MediaLibraryPanel.tsx（一次性提醒，无媒体库 UI）；tauri-shell/public/samples/compat/
superseded-by: —
scope: BUG-1089 按机器播放兼容性检测：内置极小样本、真解码判据、本机持久化；检测入口只在设置，媒体库只做一次性无布局占用提醒
enforced-by: tauri-shell/verify/verify_bug1089_machine_playback_probe.cjs；scripts/check-i18n-keys.py；scripts/check_ui_entries.py；scripts/check-docs.py
ref: docs/design/decisions/hevc-support-ruling-2026-11-19.md；docs/design/specs/feature-playback.md §6；BUG-1078；BUG-1089
---

# 按机器检测播放兼容性（BUG-1089）

## 1. 结论

采用方案 A：**设置页提供「检测播放兼容性」入口，用 5 个内置极小样本做真实解码探测，结果按机器存 localStorage；媒体库首次进入且未检测时只发一条通知中心提醒，媒体库本身不渲染检测卡、按钮、结果或任何占位。**

判据唯一：`readyState >= 2 && videoWidth > 0`。`canPlayType` 只可作为旁证记录，**不得作为判据**。检测样本与结论均随前端分发，零后端改动。媒体库提醒必须走固定定位的右下角通知中心，不进入布局流、不挤压或重排媒体库既有渲染。

## 2. 为什么不用另外两条

| 方案 | 结论 | 原因 |
|---|---|---|
| B 用库内第一条视频 | 不采用 | 样本依赖用户库内容，恰好不可播或不是目标编码时会得出错误结论；BUG-1078 已证明样本外推会污染判据 |
| C 不做 | 不采用 | 「能播却提示转码」随机器反复出现，用户无法得到本机确定结论 |
| A 内置极小样本 | 采用 | 样本固定、可随版本分发、可 headful 真解码复测、结果按机器持久化 |

## 3. 样本集合

| id | 文件 | 期望 | 用途 |
|---|---|---|---|
| `h264Mp4` | `h264.mp4` | 可直投 | H.264 / MP4 基线 |
| `hevcMp4` | `hevc.mp4` | 可直投 | HEVC / MP4，钉住 BUG-1078 终裁 |
| `av1Mp4` | `av1.mp4` | 可直投 | AV1 / MP4 |
| `h264Ts` | `h264.ts` | 需转码 | MPEG-TS 容器不可直接投 |
| `hevcMov` | `hevc.mov` | 可直投 | HEVC / MOV 容器 |

每个样本约 6 帧、320×180、低于 100KB。样本 URL 固定为 `/samples/compat/<file>`，dev 与打包构建同路径。

## 4. 状态与边界

- 存储键：`orighub_playback_compat_v1`。localStorage 天然按「机器 + 浏览器 profile + origin」隔离，符合方案 A 的最小口径。
- 报告结构：`{ version, checkedAt, results }`，`results` 为 5 个样本 id 到 `direct | transcode` 的映射。读取时逐字段校验，脏数据一律当作未检测。
- 重新检测：设置页按钮常驻，文本为「重新检测」；媒体库不提供检测入口，只在未检测且首次进入时由通知中心提示「设置 → 通用」。
- 检测预算：单样本 1800ms 超时，整体 Promise 并发，**<2 秒**返回。
- 与后端 `directPlayable` 的关系：后端仍是格式事实唯一真源；本机报告只回答「这台机器的内核能否真解码这类样本」，不覆盖、不改写后端结论。
- headful：产品运行在真实窗口环境；验收脚本必须 `headless:false`，否则 `videoWidth` 恒 0 会复现 BUG-978 的假阴性。

## 5. 验收判据

- 常态：5 个样本存在且均 <100KB；真解码判据出现且无 `canPlayType` 作判据；设置页按钮与结果齐备；报告写入、读取、失效校验齐备；双语键与 UI 入口登记齐备。
- 反向证伪：把判据换成 `canPlayType`、删除样本、去掉持久化、把媒体库常驻卡片加回、把超时后结果写成 `direct`，各变异必须判红且 exit 1。
- 真机：点击检测后 <2 秒出现结论；重新打开应用结论仍在；媒体库不再出现检测卡/结果，首次进入只在右下角通知中心出现一次性提醒且媒体库几何不变；重新检测只在设置页进行。

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `M1` | 采用内置极小样本真解码 + 本机持久化，不用库内视频、不做后端 | 本文 §1 / §3；`feature-playback.md §6.2` | 「按照方案A最小样本处置」 |
| `M2` | `canPlayType` 不得成为判据，验收必须 headful | 本文 §1 / §4；验收脚本 C2 | BUG-1078 12/12 真解码与 headless 假阴性 |
| `M3` | 检测入口只在设置；媒体库常驻卡片是错误实现，必须撤回 | 本文 §1 / §4 / §5；`feature-playback.md §6.2` | 用户复报「检测功能在设置…媒体库只是首次进入提醒…当前完全违规」 |
| `M4` | 首入提醒走通知中心固定覆盖层，不进入媒体库布局流 | `MediaLibraryPanel.tsx` 一次性 `pushNotification`；验收 C5 | 用户强调「提醒功能不应该有任何占用、破坏、影响渲染」 |
| `M5` | 首次自动检测一次并持久化复用；提醒仅作自动检测失败兜底；通知中心挂载不重弹既有通知 | 本文 §1 / §4；`lib/playbackCompat.ts::ensurePlaybackCompatReport`；`MainLayout.tsx`；`NotificationCenter.tsx`；验收 C11/C12 | 用户 2026-12-15「这应该一次检查,后续可用.但是现在频繁弹出这个」；BUG-1372 |

## 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-19 | 首版裁定：方案 A，5 样本、localStorage、媒体库显示、重新检测 | BUG-1089 用户拍板；`hevc-support-ruling-2026-11-19.md` |
| 2026-11-19 | 复报修正：检测只在设置；媒体库常驻卡撤回，改为通知中心一次性首入提醒；新增 M3/M4 | BUG-1089 复报评论；用户「破坏媒体库样式…提醒不应有任何占用」 |
| 2026-12-15 | BUG-1372：首次启动自动检测一次并持久化，媒体库等待同一次探测；提醒降为失败兜底；通知中心挂载不重弹既有通知；新增 M5 | 用户 2026-12-15「这应该一次检查,后续可用.但是现在频繁弹出这个」；BUG-1372 |
