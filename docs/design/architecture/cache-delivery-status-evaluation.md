---
status: decided
author: AI 取证（用户 2026-11-17 报障触发）
date: 2026-11-17
topic: media-library
module: engine+shell
decided-by: 用户（2026-11-17 19:25「BUG-1043 缓存状态语义：推荐 A」）
decided-at: 2026-11-17
landed-in: docs/design/architecture/cache-delivery-status-evaluation.md（本文为字段契约真源）
superseded-by: —
---

# 评估：缓存状态缺少「能否直放 / 需转码 / 已转码」投递形态

> 关联缺陷：git-bug `BUG-1043`（本轮新建，自包含正文）、`BUG-979`（有字节即已缓存）、
> `BUG-980`（有字节立即开播，`part` 模式可播）、`BUG-845`（缓存状态单一真源）、
> `BUG-820`（活动 ffmpeg 注册表）、`BUG-838`（下发正在播放的文件）。
> 本档是代码前置评估；**不重建「待优化」门控**，只补可观测维度。

## 一、用户原话与问题边界

用户 2026-11-17：「好像可以播放的还会后台专门转码。状态也是已缓存，这里感觉状态缺失。
应该要体现，是否能直接播放，需要转码，已经转码等等。详细的需要评估下。」

要回答的不是「这条缓存完了吗」一个问题，而是至少四个正交问题：

1. 源字节在不在盘（`hasBytes` / `bytesPresence`）。
2. 此刻浏览器拿到的投递形态是什么（`/raw` 直投、完整代理、增长中 `.part`、live 冷流、不可用）。
3. 这条内容是否需要 ffmpeg 才能被浏览器播（源解码失败 / 格式不支持 / 非 1x 变体）。
4. ffmpeg 此刻是否正在转码、转的是哪个产物、转完了没有。

用户看到「已缓存」却仍有后台转码，不是 BUG-979 回滚，而是**两个事实被压进一个词**：
源字节在盘（缓存成功）与投递形态（正在 `part`/`live` 转码）被同一个「已缓存」吞掉了。

## 二、现状取证（源码实读）

| 事实 | 代码 | 后果 |
|---|---|---|
| 后端只有三态派生 | `download-engine/crates/orig-media/src/media.rs:3651` `derive_cache_status(has_bytes, stream_ready)` | 有字节就只能在 `cached` / `caching` 之间二选一，没有「直投可播」「边转边播」「已转码代理」维度 |
| 条目出口恒传 `stream_ready=true` | `media.rs:3697` `derive_cache_status(file_path.is_some(), true)` | 媒体库条目只要 `file_path` 有值就是 `cached`，哪怕代理不存在、转码正在跑 |
| 分集出口才读真实 `stream_ready` | `media.rs:5401-5407` | 同一个 `CacheStatus` 字段在两个出口含义不同：条目=字节态，分集=代理态 |
| `streamReady` 注释已失真 | `tauri-shell/src/api/media.ts:312-322` | 注释仍写「此刻就能直放 = faststart 代理已落盘」；BUG-980 后 `.part` 也能播，`live` 也能播，注释与事实冲突 |
| 前端类型把「已缓存」写死成「可直放」 | `api/media.ts:63-69` | `cached` 的注释是「字节在且可直放」，实际后端只保证字节在 |
| 门控已降级为后台修正 | `useStreamReadiness.ts:18-24, 108-126` | 有字节即 `phase='ready'`；`staticReady` 只说明完整静态代理在不在，不说明能否播 |
| 服务端投递形态有四种真实响应头 | `routes.rs:8626` `proxy`、`:8717` `:8793` `part`、`:8834` `live` | 事实已在 HTTP 层存在，却没进入列表/详情状态字段 |
| 活动转码有现成快照 | `routes.rs:10654-10717` `/api/media/transcode/active` | 能回答「哪条正在转、pid、persist、产物路径」，但未与缓存状态同屏 |
| 预烤已下线 | `routes.rs:8593-8604` | 不再为了「以后可能看」提前转全库；当前转码来自播放/兼容流/抽帧等实际请求 |

结论：**缺的不是一条新文案，而是一组字段与一处派生真源**。当前把「字节事实 / 投递形态 / 转码状态」三层压成了用户可见的一个词，所以必然出现「已缓存但后台还在转码」。

## 三、判定模型（建议）

保持 BUG-979 的主状态不回退：有源字节，列表主状态仍是「已缓存」。
新增一个**不改变门控**的投递形态维度，回答「这条现在怎么播、要不要 ffmpeg、转完没有」。

### 3.1 三层正交字段

| 层 | 字段 | 取值 | 真源 |
|---|---|---|---|
| 字节态 | `cacheStatus`（保留兼容） | `uncached` / `queued` / `caching` / `cached` / `failed` | `file_path` + `bytesPresence` + `cache_task.status` |
| 投递态 | `deliveryState`（新增） | 播放会话：`raw` / `proxy` / `unavailable`；手动转码期与诊断：`part` / `live` | 后端 `/stream` 实际分支 + 前端观测到的 `x-orig-stream`；BUG-1044 A 后播放期不出现 `part` / `live` |
| 转码态 | `transcodeState`（新增） | `none` / `running` / `done` / `failed` | `/api/media/transcode/active` + 静态代理落盘 + `failed.json` |

`needsTranscode` 不是第四种并存状态，而是派生判据：
`deliveryState ∈ {part, live}`（仅手动转码期）或 `transcodeState = running` 或格式探测判「浏览器不可原生解」⇒ `true`。
BUG-1044 A 后，播放会话内 `needsTranscode=true` 不触发自动转码，只显示「需手动生成可播放副本」的可行动出口。

### 3.2 组合语义

| 场景 | 主状态 | 投递态 | 转码态 | 用户应看到 |
|---|---|---|---|---|
| 源在盘，浏览器直解 | 已缓存 | `raw` | `none` | 可直接播放（无 ffmpeg） |
| 完整静态代理在盘 | 已缓存 | `proxy` | `done` | 已转码，可拖动 |
| 手动转码生成中，`.part` 可播 | 已缓存 | `part`（非播放会话） | `running` | 可播放，边转边播；播放期不自动进入此态 |
| 手动转码冷流，chunked | 已缓存 | `live`（非播放会话） | `running` | 可播放，正在实时转码；播放期不自动进入此态 |
| ffmpeg 缺失 / 禁用 / 源解不出 | 已缓存 | `unavailable` | `failed` | 有字节但不能播，给「生成可播放副本」可行动出口 |
| 源字节不在盘 | 未缓存 | `unavailable` | `none` | 待缓存 |

禁止把 `deliveryState !== proxy` 重新渲染成「待优化」或锁住 `<video>`。
BUG-979 与 BUG-980 的硬约束继续生效：**有字节就能放，代理缺席不是门控**。

## 四、代码落点（最小改动面，尚未实施）

1. **后端一处派生**：在 `media.rs` 的 `derive_cache_status` 旁新增
   `derive_delivery_status(has_bytes, proxy_ready, part_ready, active_job, stream_header)`，
   列表出口与剧集详情出口共用；禁止前端从 `cacheTasks` 现拼。
2. **字段下发**：`MediaItem` / `MediaEpisode` 增
   `deliveryState` / `transcodeState` / `needsTranscode`；`CacheStatus` 保持兼容字段不动。
3. **活动快照合流**：播放页已有 `fetchActiveTranscodes()`（`VideoPlayer.tsx:1216-1270`），
   状态栏继续消费 `/api/media/transcode/active` 的 `file` / `persist` / `pid`，不要另起轮询。
4. **前端展示**：分集行保持「已缓存」主状态，追加一行次级投递文案；
   播放页状态底栏显示当前 `x-orig-stream` 形态与活动转码产物路径。
5. **口径修正**：改写 `api/media.ts:63-69`、`:312-322` 的注释，明确
   `streamReady = 完整静态代理在盘`，不是「能不能播」。

## 五、验收判据（实施时必须反向证伪）

- 构造四种真栈样本：`raw` / `proxy` / `part` / `live`，断言主状态均为「已缓存」，投递态逐一对上。
- `part` 样本必须同时有 `/api/media/transcode/active` 的活动记录与 `.part` 文件；`proxy` 样本活动数必须为 0。
- 把 `deliveryState !== proxy` 改回「待优化」门控 ⇒ 判红（BUG-979 / BUG-980 回归）。
- 删掉后端派生、改由前端现拼 ⇒ 判红（BUG-845 回归）。
- `ffmpeg` 禁用但源可直解 ⇒ 主状态仍「已缓存」、投递态 `raw`、`transcodeState=none`，不得误报失败。

## 六、当前处置状态

用户 2026-11-17 19:25 已拍板方案 A（后端一处派生、前端只读展示）；本文由评估档升格为字段契约真源。
执行顺序：BUG-1044 A 先完成播放期 0 ffmpeg 与冲突勘误，本条随后按上述代码落点实施；实施时不得把投递形态重新包装成播放闸门。
