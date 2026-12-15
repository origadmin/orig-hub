---
status: decided
topic: delivery
module: engine+shell
date: 2026-11-13
decided-by: 用户（2026-11-13「媒体库 hevc 可以直出的，这个之前测试过，没用 ffmpeg 转码。所以分析是不对的」；同日「你继续修复」授权落地）
decided-at: 2026-11-13
landed-in: tauri-shell/src/lib/decodeHealth.ts、tauri-shell/src/lib/playbackCompat.ts、tauri-shell/src/components/PlaybackCompatStatus.tsx、tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/components/MediaViewer.tsx、tauri-shell/src/components/SettingsPanel.tsx、tauri-shell/src/components/MediaLibraryPanel.tsx、tauri-shell/public/samples/compat/、i18n/locales/{zh-CN,en-US}.json
superseded-by: —
scope: 全局播放器「解不出来」判定、在线流首帧口径、解码失败归因与文案（BUG-951）
enforced-by: 改 zeroFrameVerdict / useDecodeHealth / 停载遮罩 / 解码文案前先对齐本文件 §6 / §7
ref: docs/standards/module-spec.md；docs/standards/ui-entries.md:353；docs/design/specs/feature-tg.md §4.3；docs/design/decisions/playback-compat-machine-probe-2026-11-19.md；git-bug BUG-951 / BUG-224 / BUG-866 / BUG-434 / BUG-1078 / BUG-1089
---

# 播放 / 投递域 · 解码判定与在线流首帧（模块规格）

> **已确认事实（用户实测 + 代码证据，2026-11-18 BUG-1047 A 勘误）**：
> **2026-11-17 用户拍板 BUG-1044 A**：播放会话存活期 ffmpeg 恒 0，自动 compatSrc / live /
> 深位锚点 / FRC / 雪碧图抽帧全部停用；仅用户显式「生成可播放副本」才允许起 ffmpeg
> （另存兼容副本条目，BUG-982），产物落盘后回放仍 0 ffmpeg。
> **2026-11-18 BUG-1047 A 收敛**：可播性判据唯一真源 = 后端 `derive_direct_playable`
> 从已落库 `format_json` 派生的 `directPlayable` 布尔，经 `/format` 下发；前端不再自带
> 黑名单、不再运行时试错自动切源。
> **2026-11-19 BUG-1078 证据纠正**：BUG-978 的「HEVC 零帧」来自 `cdp.launch()` 默认
> headless（`lib/cdp.cjs` 明确 headless 下 `videoWidth` 恒 0），是测量假象。以
> `headless:false` 在真栈 Edge 157 复测 12 个 HEVC/mov 样本，12/12 真实出帧
> （首帧 0.12–0.92s，含 BUG-978 的 item 2374：0.18s / 1920x1080）。因此
> `hevc/hev1/hvc1` 已移出后端 `DENY_CODEC`，**HEVC 可直投**；可播性判据是真实解码
> `readyState>=2 && videoWidth>0`，不是 codec 名或 `canPlayType`。真解不了的形式
> （MPEG-TS 容器、mpeg4 等老编码）继续禁用，并由运行时零帧兜底 + 手动生成副本出口处理。
> 因此「TG 缺兼容转码流」**不是**缺陷，BUG-434「TG 不填 `streamSrc`」仍是正确裁定。
> 本规格处理**投递形态差异导致的误判**；编码是否可直解一律读 `directPlayable`。
> **2026-11-19 BUG-1089 方案 A**：追加「按机器检测播放兼容性」。内置 5 个极小样本
> （H.264/HEVC/AV1/MP4/MPEG-TS），以 `readyState>=2 && videoWidth>0` 真解码判定，
> 结果存 localStorage `orighub_playback_compat_v1`，检测入口只在设置页；媒体库只做一次性首入提醒，不渲染检测卡片或结果。
> 它是**本机内核能力**旁证，不覆盖后端 `directPlayable`；完整裁定见
> `docs/design/decisions/playback-compat-machine-probe-2026-11-19.md`。
> **2026-11-18 BUG-1048 收敛**：`directPlayable` 的取得只允许作为**后台非阻塞修正**——
> 格式结论按 item id 缓存，播放器跨段恒挂载、A/B 槽不因探测卸载；`/format` 在途请求
> 可取消但不能挡挂载。预载 URL 按下一站实际首次选源派生（默认 `/raw`，仅 `false`
> 走 `streamSrc`），进度圈统一延迟 300ms，避免把热槽接管的瞬时 `waiting` 显示成卡顿。
> **2026-11-18 BUG-1049 收敛**：「生成可播放副本」只能由用户在停载遮罩上显式点击触发。
> 深位落点不可达、冷缓存跳过窗口、解码不支持停载、拖动重锚四条自动路径一律不得调用
> `createTranscodeJob`；`MediaViewer` 再以 `nativePlayable === false` 作二次门槛，
> 可直投项播放/切段/回绕产生转换任务一律判红。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 解码健康判定 / 停载遮罩 |
| 入口组件 | `tauri-shell/src/components/media/VideoPlayer.tsx` |
| 关联文件 | `decodeHealth.ts`、`VideoPlayer.tsx`、`MediaViewer.tsx`、`types.ts`、`i18n/locales/*.json`、`download-engine/crates/orig-media/src/routes.rs` |
| 关联 BUG / 决策档 | BUG-951、BUG-224（零帧预算 3000→12000）、BUG-866（直投默认）、BUG-434、BUG-715、BUG-207/208 |

## 1. 模块定位与边界

- **职责**：把 `<video>` 的两类静默失败（零帧 / 解码吃力）变成可感知状态；在**证据充分**时切兼容流或停载；给出与事实一致的归因文案。
- **不做什么**：不把「还没出首帧」命名为「浏览器不支持这个编码」；不点名 HEVC/H.265，除非 ffprobe 实测编码 **且** 浏览器明确 `MEDIA_ERR_SRC_NOT_SUPPORTED`；不要求用户「用系统播放器打开原文件」——在线直流条目从未落盘，`onOpenOriginal` 也不渲染（`MediaViewer.tsx:997`）。
- **单一真源**：`zeroFrameVerdict()` 是零帧裁决唯一入口；`useDecodeHealth()` 返回 `{ state, unsupportedReason }`；停载文案由 `decodeStateKey()` + `unsupportedReason` 共同决定。
- **分层归属**：`src/lib/decodeHealth.ts`（纯判定）+ `components/media/VideoPlayer.tsx`（呈现 / 停载）+ `i18n/`（文案）。

## 2. 状态显示清单

| # | 显示项 | 含义 | 数据来源 | 显示/隐藏条件 | 空 / 异常态处理 |
|---|---|---|---|---|---|
| 1 | `player-decode-error-hint` | 非阻断提示（吃力 / 在线流首帧未到） | `useDecodeHealth` + `decodeStateKey` | `!fatal && !halted && state!=='ok'` | 无 key ⇒ `tg.decodeFail` 兜底 |
| 2 | `player-decode-error-halted` | 已停载的阻断原因 | 同上 + `fellBack` | `halted && !noContent` | 音频条目 `hasVideoTrack=false` 绝不出现（BUG-207） |
| 3 | `data-reason` | `codec` / `both` / `online-stalled` | `fellBack` + `unsupportedReason` + `delivery` | 停载遮罩与非阻断提示**都**带 | 缺省 `codec` 为兼容旧断言 |
| 4 | `player-open-original-halted` | 打开原文件 | `MediaViewer.onOpenOriginal` | **仅** `cur.localPath` 存在时渲染 | 在线直流不渲染（回归判据，不是待修项） |

## 3. 渲染规范

- **容器与布局**：停载遮罩 `absolute inset-0 z-40`，`role="alert"`；非阻断提示 `absolute bottom-20`（`VideoPlayer.tsx:3060-3102`）。本规格不改版式。
- **视觉密度**：沿用既有 `text-sm` / `text-xs` / `bg-black/85` token。
- **交互**：在线流零帧态**不阻断**播放，遮罩不出现，控制条与加载态保持可用。
- **交叉引用**：`docs/standards/ui-entries.md:353`（`player-decode-error-halted`）。

## 4. 数据来源与接口

### 4.1 `zeroFrameVerdict(input)` 纯函数

| 字段 | 类型 | 含义 | 缺失语义 |
|---|---|---|---|
| `readyState` | `number` | `HTMLMediaElement.readyState` | 必填 |
| `videoWidth` | `number` | 0 = 未出帧 | 必填 |
| `mediaErrorCode` | `number \| null` | `el.error?.code` | `null` = 浏览器没报错 |
| `zeroFrameSince` / `now` | `number` | 零帧起点 / 当前 `performance.now()` | 必填 |
| `budgetMs` | `number?` | 显式预算（验收脚本用） | 缺省按 `onlineStream` 选常量 |
| `onlineStream` | `boolean?` | 字节来自远程在线流而非本地静态文件 | 缺省 `false` |
| `hasBufferedBytes` | `boolean?` | 媒体元素已缓冲到字节 | 缺省 `true`（本地语义） |

- **返回**：`{ unsupported: boolean; reason: ZeroFrameReason }`。
- **失败语义**：`awaiting-bytes` = 事实不足，**不得**判死；`budget-exhausted` = 计时结论，**不等于**编码不支持。

### 4.2 `useDecodeHealth(ref, resetKey, opts?)`

- `opts.onlineStream?: boolean`，来源 = `VideoPlayer.delivery === 'online'`（`ViewerItem.delivery`，见 `feature-tg.md §4.3`）。
- 返回 `{ state: DecodeState; unsupportedReason: 'media-error' | 'budget-exhausted' | null }`。
- 采样 `SAMPLE_MS=500`；`REBASE_EVENTS` / `WARMUP_MS` / 迟滞逻辑保持 BUG-212/053 裁定不变。

### 4.3 投递形态（事实，不是推断）

| 形态 | 端点 | 首帧约束 |
|---|---|---|
| 本地静态直投 | `/raw`、`/api/tg/local/...` | Range / Content-Length 齐全，首帧 0.6–0.9s |
| 服务端转码 / 代理 | `/api/media/items/<id>/stream` | **播放会话内只允许命中已落盘的 `proxy` / `.part` 产物**；无产物不再 spawn ffmpeg（BUG-1044 A），冷流 `live` 在播放期禁用。手动生成副本属非播放会话动作 |
| 远程在线流 | `/api/tg/file/...` | `routes.rs::media_file` → `throttle_remote_body` MTProto 边拉边投、按 `delivery_bps` 限速；首字节需等远程取数，moov 在文件尾时还要 Range 回跳 |

**投递形态的声明链**（禁止靠 URL / `chatId` 猜）：`ViewerItem.delivery` 描述**首选源**；
`ViewerItem.fallbackDelivery` 描述 `fallbackSrc` 那条降级源。`VideoPlayer` 在 `fellBack` 之后
改读 `fallbackDelivery`。已缓存 TG 条目首选 `/api/tg/local/...`（`local`）、降级却是
`/api/tg/file/...`（`online`）—— 少了 `fallbackDelivery` 就会在降级后把等远程字节重新
算进本地 12s 预算，BUG-951 从后门复发。媒体库条目不填 `fallbackDelivery`，降级读缺省 `local`。

## 5. 更新频率与刷新模型

- **通道**：`setInterval` 500ms 采样（既有），无网络轮询。
- **节奏**：在线流零帧起点在**首个缓冲字节到达之后**才建立；此前每拍把 `zeroFrameSince` 归零，不累计预算。
- **门控条件**：`hasVideoTrack=false` 一律不进零帧判定；`videoWidth>0` 立即撤销 `unsupported`。
- **性能判据**：在线流不因等待字节而触发 `removeAttribute('src')` + `load()` 重载，避免 BUG-207 的请求风暴复发。

## 6. 状态语义与判据

判定顺序（`zeroFrameVerdict`，自上而下短路）：

1. `videoWidth > 0` → `{false, 'playing'}`（已有画面永不判死）。
2. `mediaErrorCode === MEDIA_ERR_SRC_NOT_SUPPORTED` → `{true, 'media-error'}`（浏览器下的定论，与投递形态无关）。
3. `readyState < 2` → `{false, 'metadata-pending'}`（元数据未就绪，谈不上解不出来）。
4. `onlineStream && !hasBufferedBytes` → `{false, 'awaiting-bytes'}`（**BUG-951 新增**：等远程字节不是解码失败）。
5. 预算耗尽 → `{true, 'budget-exhausted'}`；预算 = `onlineStream ? NO_FRAME_ONLINE_MS(45000) : NO_FRAME_MS(12000)`，且在线流从首字节起算。
6. 否则 → `{false, 'metadata-pending'}`。

停载分流（`VideoPlayer.tsx`）：

| `unsupportedReason` | `delivery` | 处置 |
|---|---|---|
| `media-error` | 任意 | **BUG-1044 A：停载 + 中性文案 + 手动「生成可播放副本」入口；自动 `setActiveSrc(compatSrc)` 停用。**旧行为（有 compatSrc 且未试过即自动切）已被用户 2026-11-17 明确推翻，不再作为兜底 |
| `budget-exhausted` | `online` | **不停载**，保留 src 继续等待；给非阻断中性提示 `tg.decodeOnlineStalled` |
| `budget-exhausted` | `local` | 沿用既有停载（BUG-207 风暴终止判据不变） |
| `nativePlayable=false` + `/stream` 410 / `readyState=0` 超时 | `local` | **BUG-1075：probe 先判有无副本；明确无副本时零媒体请求直接停载**（`stream-unavailable`），遮罩露出「生成可播放副本」；若已有副本但首 error / 12s 无首帧，同样进 halted；绝不把已判不可直投的 `/raw` 当回退 |

**文案口径**：`tg.decodeUnsupported` 改为中性描述（编码/容器或源不可在本机建立播放），**不点名 HEVC、不要求打开原文件**；`tg.decodeOnlineStalled` 明确「在线流首帧尚未到达，仍在等待，可先缓存入库」。

**HEVC 口径（BUG-1073，BUG-1078 终裁）**：HEVC 可直投。唯一真源仍是后端 `derive_direct_playable()` 经 `/format` 下发的 `directPlayable`，但 `hevc/hev1/hvc1` 已移出黑名单；可播性只认真实解码（`readyState>=2 && videoWidth>0`），不认 codec 名、`canPlayType` 或测量工具的声称。仅对真不可直投项（MPEG-TS 容器、mpeg4 等）保留 `/stream` 410 → halted「生成可播放副本」出口（BUG-1075）；播放期仍恒 0 ffmpeg（BUG-1044 A），不按 UA 分流。完整裁定见 `docs/design/decisions/hevc-support-ruling-2026-11-19.md`。

**归因边界**：`decodeStateKey('unsupported')` 不再单点映射；`fellBack` 只表达「是否降级过」，不表达原因。`data-reason` 由 `fellBack` 与 `unsupportedReason` 共同给出：`both` / `online-stalled` / `codec`；BUG-1075 新增 `stream-unavailable` / `copy-required` 两个精确值，专指「后端已判无原生可播能力且没有可播放副本」，文案只用 `player.playableCopyRequired`，不再泛化成「浏览器不支持该编码」。

### 6.1 播放期零 ffmpeg（BUG-1044 A，2026-11-17 用户拍板）

播放会话从打开播放器到关闭播放器，ffmpeg 进程数恒为 0。禁用五条自动通路：

1. 解码判死后自动切 `compatSrc`；
2. `.part` 播到已转码末尾时重建 `?t=` 锚点；
3. 深位落点不可达时 `?t=` 深位起转；
4. 非 1x 派生 `?speed=N` FRC 变体；
5. 播放中进度条悬停触发雪碧图抽帧。

服务端 `/stream` 无产物分支直接返回明确失败 + `x-orig-stream: unavailable`，不再 spawn live ffmpeg。
用户显式点击「生成可播放副本」才允许转码，转码属于非播放会话动作；产物落盘后回放走 `proxy` 直投，仍 0 ffmpeg。
`part` / `live` 只在手动转码期和服务端诊断中出现，不作为播放期投递态（见 `cache-delivery-status-evaluation.md`）。

### 6.2 按机器播放兼容性自检（BUG-1089 方案 A，2026-11-19 用户拍板）

**目的**：消除「能播却提示转码」。`canPlayType` 在 BUG-1078 的 12 个 HEVC 样本上全部返回空字符串，但真实解码 12/12 出帧；能力结论必须来自真解码，并按机器持久化。

- **样本**：`tauri-shell/public/samples/compat/` 下 5 个 <100KB 样本：`h264.mp4`、`hevc.mp4`、`av1.mp4`、`h264.ts`、`hevc.mov`。URL 固定 `/samples/compat/<file>`，dev 与打包同路径。
- **判据**：每个隐藏 `<video muted preload="auto">` 以 `readyState >= 2 && videoWidth > 0` 为真解码成功；`error` 或 1800ms 超时记 `transcode`。`canPlayType` 只可记录，不得决定结果。
- **持久化**：`orighub_playback_compat_v1`，结构 `{ version, checkedAt, results }`；`results` 为 5 个样本 id 到 `direct | transcode` 的映射。读取逐字段校验，脏数据当未检测。localStorage = 本机 + 当前 profile + 当前 origin 的最小可用口径。首次自动检测成功后结论即持久化复用，后续启动/进入媒体库/设置页不再重复探测或提醒（BUG-1372）。
- **入口**：设置页「检测播放兼容性 / 重新检测」是唯一手动检测与结果展示入口。应用首次启动且无本机报告时自动运行一次检测并持久化（`MainLayout` 挂载调用 `ensurePlaybackCompatReport()`）；媒体库进入时等待同一次探测，检测成功即复用结论、不再提醒。媒体库只做一次性提醒（仅自动检测失败兜底）：自动检测失败且从未提醒时，才通过通知中心推一条提醒，提示「设置 → 通用」。媒体库不渲染兼容性卡片、检测按钮、结果行或样本 badge；提醒是固定定位覆盖层，不进入布局流、不改变媒体库既有渲染。两处若需读结论，只共用 `lib/playbackCompat.ts` 这一份报告，不各写判据。
- **边界**：本机报告只回答「这台机器能否真解码这类样本」，不覆盖、不改写后端 `directPlayable`；不触发 ffmpeg、不改播放选源、不把能力结论外推到具体 item。
- **重测**：设置页按钮常驻；每次成功检测刷新 `checkedAt`，写入后广播同步事件，设置页立即读到同一份结论。媒体库不提供重测入口。
- **测量**：产品为 headful；验收脚本必须 `headless:false`，否则 `videoWidth` 恒 0 会复现 BUG-978 的假阴性。

### 6.3 可见状态词：废弃「已缓存」（BUG-1056，2026-11-19 用户裁定）

- **可见状态一律「可直放」**：媒体库分集灯、播放页右栏选集灯、剧集概览的「可直放 N/总」、播放底栏「可直放（字节在盘）」以及 `title` 诊断串，均不得再出现「已缓存」。
- **内部字段不改**：后端 `cache_status=cached`、DB `downloaded`、缓存清理与任务语义继续保留；废弃的只是用户可见状态词，不是字节事实。
- **投递形态仍只作诊断**：`deliveryState` 只进 `title` / `data-*`，不进常驻可见位（BUG-1047 A）；「已缓存 · 可直放」同义重复属于 FAIL。
- **不可播放单列**：`directPlayable=false` 的集显示「无法播放 · 格式需转码副本」，不得与可直放词混拼。

### 6.4 一键生成雪碧图 / 视频抽帧浏览图（需求，未实现）

- **用户澄清（2026-11-27）**：用户问「那个一键生成浏览图的BUG修复了吗? 可以说是需求.」，在范围追问中明确为「雪碧图,视频抽帧等等」。这是**显式生成入口需求**，不是「底层抽帧能力坏了」：git-bug 无同名实体，产品代码无 `一键生成浏览图` 入口，i18n 只有未被引用的 `media.episodeBrowse: 浏览图片`。
- **用户复报纠正（2026-11-27 21:48，必须留痕）**：原话「视频详情换图加载卡死,都在这个需求的延伸,还有大量的.我之前提过,你又忘记记录了.」。此前把换图器请求风暴、抽帧候选、候选加载性能分散记成 BUG-1057 / 1059 / 1157 / 1161 / 1158 / 960 等独立缺陷，没有并入本需求簇，是记录偏差。现裁定：**视频详情换图加载卡死属于本需求延伸面**，不是另起炉灶的孤立问题；「还有大量的」指同一条雪碧图/抽帧浏览链上的候选数量、加载节奏、失败退避、入口可见性整组问题。
- **现状事实**：底层 `ensure_sprite_manifest()`（`orig-media/routes.rs`）已能按需生成 manifest + jpg，换图器 `SpriteThumb` 会用 `/api/media/items/:id/sprite` 取视频抽帧候选；播放器悬停取帧被 BUG-1044 A 的播放期零 ffmpeg 判据停掉（`VideoPlayer.ensureSprite()` 直接 `PLAYBACK_ZERO_FFMPEG` 早退）。因此：能力在、显式入口没有、播放中不能自动触发。
- **静态回归现状（不等于真栈终验）**：`verify_bug1057_sprite_loop.cjs` 5/5（回调 ref、单依赖、AbortController）、`verify_bug1157_series_sprite.cjs --static-only` 8/8（视频抽帧候选仍走 SpriteThumb）、`verify_bug1059_cover_paginate.cjs` 5/5（分批渲染 + 触底追加）均绿。用户仍报「换图加载卡死」，故这些绿只能证明旧防线未被静态改坏，**不能当成复现已消失**；实施前必须在真栈量请求数、候选渲染数与耗时。
- **需求边界（簇，不是单按钮）**：覆盖显式生成/刷新入口、帧格浏览，以及换图器里同一雪碧图/抽帧链上的候选加载卡死、请求洪峰、失败退避和大候选量分页。单条视频入口是首个落地切片；批量生成、全剧预生成是本簇延伸项，必须挂在 BUG-1201 下登记，不再拆成互相看不见的孤立单。
- **落地判据**：
  1. 必须复用 `ensure_sprite_manifest()` 作为**唯一生成真源**，不得新增第二套 ffmpeg 拼图逻辑；产物仍按 content key 失效，沿用 `SPRITE_LOCKS` 单飞和 `SPRITE_FAIL_SUFFIX` 退避。
  2. 按钮必须属于**非播放会话**。若放在播放器内，点击时先结束/退出播放会话再进入显式生成期；播放会话内存活期 ffmpeg 仍恒 0（BUG-1044 A 不退让）。
  3. 显式生成期允许起 ffmpeg，但仍受 BUG-780 全局闸门和 BUG-997/1044 的上界约束；生成结束立即回 0。
  4. 可生成条件与失败原因必须如实可见：无本地字节 / 无时长 / 非视频 / 无 ffmpeg / 解码失败退避，各自给出可行动文案，不能统一折叠成「生成失败」。
  5. 成功后展示真实 manifest + jpg 帧格；再次点击同内容键应读缓存，不重复 spawn；内容键变化必须重新生成并展示新图。
- **模块规格（2026-11-27 补齐）**：入口落媒体库详情、批量显式生成、逐条状态分型、帧格浏览与换图候选打通的完整契约见 [`feature-preview-frames.md`](feature-preview-frames.md)。本节继续作为**需求簇索引**，模块细节不在此重复。
- **本轮状态**：规格已补齐，按 `feature-preview-frames.md §4–§7` 实施；用户复报的换图加载卡死按该规格的「先显式生成、换图器只读缓存」两段式节奏处置，不能凭静态绿结案。

### 6.5 调试叠层零逐帧合成 + A/B 换槽 PiP 归位（BUG-1277 / BUG-1278，2026-12-04 NG 复报）

用户 2026-12-04 复报两条播放器 NG 并明确「是之前的 NG，有改进，但是仍然存在问题」，
选择题确认「切视频仍有残留声音」「调试面板持续卡顿」两条为真（另两条「起播慢/缓冲圈」
「解码失败仍黑屏」用户答「可能有」，不在本轮范围）。

**BUG-1277 持续卡顿 ≠ 点击瞬间卡顿**。首轮只把 `trace()` 整环重写降为 O(1)（`memBuf`
内存真源 + `LAST_KEY` 单条同步写 + 节流落盘），消除点调试 ICON 约 5s 的同步阻塞；
真栈复测发现面板**开着**就持续掉帧，说明还有第二个成本源。真栈 rVFC 取证（series 956，
headful Edge，8s 窗口）：OFF 481 帧 / p50 16.7 p90 16.8 p99 50.1ms / longtask 0；
ON 61 帧 / p99 666.7ms / longtask 1。定位为叠层 `bg-black/80` 半透明 + `shadow-xl`
压在播放中的 `<video>` 上，WebView2 逐帧重算 alpha 合成与阴影。裁定：

- 叠层背景改**不透明** `bg-black`、去 `shadow-xl`（BUG-1112 已去 `backdrop-blur`，本轮补完）
  ——信息量、几何、开关方式全部不变，只去掉逐帧合成负担。
- rVFC 帧样本只进 `frameStamps.current` ref，1s tick 快照读，不进任何 effect 依赖；
  隐藏时只低频复查可见性，不发 probe / 不采 heap / 不触发重渲染（BUG-1112/L8 既有纪律不退让）。
- 禁止在叠层引入 `backdrop-filter`、半透明模糊或动画阴影；任何新增视觉层必须以「视频上方
  逐帧合成成本为零」为准入。

**BUG-1278 残留声 ≠ 普通空闲槽未暂停**。首轮 `attachIdleVideo` 已对非活动槽做
`muted=true` + `pause()`，真栈普通 A/B 切换取证显示空闲槽确实 `paused:true muted:true`，
残留来自**未覆盖的第二条路径**：画中画绑定的是 DOM 元素而非逻辑剧集。A/B 换槽后旧槽
被 pause+muted，但 PiP 小窗仍挂在旧元素上，出现「页面在播新集、小窗/音频指向旧集」。
裁定：

- 换槽 effect 检测到 `document.pictureInPictureElement` 存在且不等于新活动元素时，
  必须 `exitPictureInPicture()`（catch 静默，不阻断换槽）——让音频跟活动槽走，
  不允许 PiP 在换槽后留在旧槽。
- `attachIdleVideo` 的静音/暂停与 `applyPrefs` 依赖 `activeSlot` 两条首轮纪律保留，
  共同覆盖「普通切换」与「PiP 中切换」两条路径。

**讨论节点台账**

| 节点 | 时机 / 用户原话 | 结论与落点 |
|---|---|---|
| N1 | 2026-12-04 第四轮 NG 原话「播放器仍然有严重问题，调试 ICON 点击后会卡顿(5S左右)。多视频播放切换视频后台会有前视屏后台播放声音(这是最不能容忍的)」 | 新开 BUG-1277 / BUG-1278；首轮按 trace 热路径 + 空闲槽静音处置 |
| N2 | 2026-12-04 交付后复报「播放器两条（新开 BUG-1277/1278）也是之前的NG，有改进，但是仍然存在问题」 | 首轮根因只覆盖一条路径，判为不完整，退回分析；不新开号 |
| N3 | 选择题用户确认「切视频仍有残留声音，调试面板持续卡顿，前2条确定，后2条不确定，可能有」 | 收敛为真栈两条确定项：半透明叠层逐帧合成、PiP 绑定旧槽；「起播慢/解码黑屏」本轮不纳入 |
| N4 | 真栈取证 ON/OFF 帧数与 long task 对比 | 定位持续卡顿为叠层合成成本（非 trace 热路径、非 probe 请求）；落点 `VideoPlayer.tsx` 叠层 className + `verify_bug1277` S7/T4 |
| N5 | 真栈取证普通切换空闲槽已正确静音 | 推翻「空闲槽漏 pause」的初判，残留改为 PiP 换槽路径；落点换槽 effect + `verify_bug1278` S5/T4 |
| N6 | 用户裁定 A/B 绝对关联、不接受删槽退预载 | 根因从「多槽设计」收敛为「槽位归属异步追认 + fallback 'a' 的竞态」；改渲染期同步派生，落点 `VideoPlayer.slotPlanRef` + `verify_bug1295` |

### 6.6 A/B 槽位绝对关联：切集不留旧集中间帧（BUG-1295，2026-12-07 用户裁定）

**用户裁定（基础逻辑，不可协商）**：A/B 双槽与当前集**绝对关联** —— 点击第 N 集就加载第 N 集、预载第 N+1 集；不存在「点击 3 却加载 2」。跳点（如在 1、2 之后直接点 5）允许加载延迟：加载 5、预载 6。**不接受删除双槽回退预载**的方案。

**根因**：旧实现 `activeSlot = slots.x === slotTarget ? ... : 'a'` 是渲染期字符串反查 + fallback `'a'`，`slots` 却在 effect 里异步追认。点击下一集那一帧 `props.src` 已变、`slots` 还是旧的，反查落空 ⇒ fallback 到旧集所在槽，该帧活动槽仍指向旧集。高频采样实证（点击第 3 集 2279）：修复前点击后 1–2 帧活动槽仍是第 1 集 3891（约 50–170ms），Webview2 解码慢时窗口更长，用户体感「点了第二集、第一集还在后台播」。

**契约**：
1. 槽位归属在**渲染期同步派生**（`slotPlanRef` 以 `slotTarget + nextPreloadSrc` 为计划键），不允许活动槽指向旧源的中间帧。
2. 目标命中已有槽 ⇒ 翻到该槽**热接管**（保留 `readyState`，沿用预载）；未命中 ⇒ 翻到当前活动槽的**对面槽**，旧活动槽立即降级为空闲并 `pause()+muted`。
3. `activeSlot` 只读派生结果，**禁止**字符串反查 + fallback。
4. 任何时刻：活动槽 = 当前集，空闲槽 = 严格下一集（A/B 绝对关联）；跳点延迟允许，但目标一旦命中，活动槽恒为目标。
5. 空闲槽 `pause()+muted` 不回退（BUG-1278）；PiP 换槽归位不回退。

### 6.7 播放序列只装正片：附带内容无选择权就不进列表（BUG-1356，2026-12-12）

**用户报障**：「媒体库播放 已经在附带内容 且没有选择播放的视频会被加入播放列表（附带根本没有选择功能）」。

**根因**：点集播放与多选播放都直接把该集的全部 `media_item` 丢进列表；附带内容（`contentType != main`）既没有勾选入口，也没有「不播」出口，却因为「有字节」被一起塞进播放序列。用户没有选择权的东西不应成为播放对象。

**契约**：
1. 唯一过滤真源 `domains/media/playlist.ts::playableEpisodes()`：`contentType` 缺省按 `main`（老库兼容），只保留 `bytesPresence === 'present'`；附带内容即使有字节也不进。
2. 两个播放入口（点集播放、多选播放）必须共用该函数，不允许任一入口自带平行过滤条件。
3. 过滤只影响「播放列表内容」，不改入库、不改集内来源列表、不删任何条目或字节 —— 附带内容仍可在剧集详情页单独查看。

**判据**：`verify_bug1356_main_only_playlist.cjs` 真跑纯函数 P1–P4（附带不进 / 无字节不进 / 老库缺省保留 / 结果只剩正片）、S1 两入口接线；`--teeth` 三组变异（去正片过滤 / 缺省不再当正片 / 只在一个入口生效）必红且 exit 1。

## 7. 验收判据

- **可核验探针**：`player-decode-error-halted[data-reason]`、`player-decode-error-hint` 文案 key、`viewer-sequence` 计数（见 `feature-tg.md §7`）。
- **调试叠层零逐帧合成**（BUG-1277 NG）：`verify_bug1277_trace_hotpath.cjs --teeth` 常态 S1–S7 + T1–T4 全绿；S7 断言 `player-debug-overlay` 段内 `bg-black` 不透明且无 `shadow-xl`，装回 `bg-black/80 + shadow-xl` 必红。真栈 `verify_bug1277_debug_panel_live.cjs --live` 4/4：叠层常驻挂载、`bg=rgb(0,0,0)` 无阴影无模糊、播放器存活、无面板逻辑错误。
- **★ 帧率不作硬判据（2026-12-04 方法论教训，写进来防复发）**：`headless:false` 自动化窗口失焦时 Chromium 节流/暂停 rAF，帧间隔出现 7–11s gap（远超测量窗口）；同期 CPU profile 主线程采样绝大多数在 `(idle)`，无 JS 同步热点。交替测量 ON-2 稳态帧率与 OFF 同量级（125 vs 241 帧）。曾据此误判「持续卡顿未修」，实为窗口焦点状态不是产品代码。以后播放器卡顿判据一律：根因用静态 teeth 锁死（trace 热路径 / 叠层合成），真栈只判可确定事实（叠层样式 / 播放器存活 / 无异常），**禁止**用自动化窗口的 rAF 帧率当代码质量硬判据。
- **A/B 换槽 PiP 归位**（BUG-1278 NG）：`verify_bug1278_player_idle_slot.cjs --teeth` 常态 S1–S5 + T1–T4 全绿；S5 断言换槽 effect 含 `pictureInPictureElement` 判定与 `exitPictureInPicture`，删掉必红。`--live` 断言同一时刻最多 1 个 `<video>` 未暂停、无非活动槽「未静音仍在播」。
- **A/B 槽位绝对关联**（BUG-1295）：`verify_bug1295_slot_switch_race.cjs` 静态 S1–S5（渲染期 slotPlan 双条件派生 / activeSlot 只读计划 / 旧异步 effect 已移除 / 未命中翻对面槽 / 空闲槽 pause+muted 不回退）+ 牙齿 T1–T3（activeSlot 改回字符串反查、删 slotPlanRef、删 idle pause 必红）。真栈 `--live` 高频采样点击第 3 集后 600ms：R0 活动槽命中目标、R1 点击后零「旧集占活动槽」帧、R2 目标起播后活动槽恒为目标且仅一个在播。修复版 5/5 + 8/8 + 8/8；装回旧实现 S2/S3 与 R1 必红（已反向证伪）。
- **播放期零 ffmpeg**：解不动样本 / 倍速 / 悬停进度条 / 深位拖动四场景全过程 `ffmpeg.exe` 恒 0，`/api/media/transcode/active.count` 恒 0；手动生成副本期间允许转码，回放仍 0。反向装回自动 compatSrc 必须判红（BUG-1044 A）。
- **反向证伪**（必须 FAIL+exit1）：① 装回「在线流也用 12s 一律判死」⇒ 远程首字节慢的用例被判 unsupported；② 装回 `tg.decodeUnsupported` 旧文案（含 HEVC/H.265）⇒ 归因检查判红。脚本 `tauri-shell/verify/accept_online_zero_frame_bug951.cjs --teeth`（从源码副本剥掉三处补丁重新编译成旧模块，并剥掉产品侧接线）。**实测：常态 17/17 exit 0；teeth 11 红（P2/P3/P7/S1–S6/S8/S10）exit 1**。
- **回归**：BUG-224 的 6 条判据（`verify_bug_224_decode_verdict.cjs`）全部仍通过；真 `MEDIA_ERR_SRC_NOT_SUPPORTED` 仍立即判死；本地文件零帧预算仍为 12000ms。
- **无副本死路**（BUG-1075）：`verify_bug1075_unplayable_copy_halt.cjs` 真栈断言 `/stream` 410 后不再请求已知不可直投的 `/raw`，停在 `player-decode-error-halted[data-reason="stream-unavailable"]` 且「生成可播放副本」可见；反向装回隐式 `/raw` 回退或 fatal 终态必须判红。
- **按机器兼容性自检**（BUG-1089）：`verify_bug1089_machine_playback_probe.cjs` 常态检查 5 样本 <100KB、真解码判据、无 `canPlayType` 判据、localStorage 读写与校验、设置页入口、媒体库无常驻卡片且仅一次性通知提醒、双语键、UI 入口登记、规格落点；`--teeth` 各变异必须判红且 exit 1。真机需 headful 点击检测 <2s、刷新后结论保留；媒体库几何与提醒前一致，右下角只出现一次提醒。
- **门禁归属**：`npx tsc --noEmit`、`scripts/check-i18n-keys.py`、`scripts/check-docs.py`、`tauri-shell/verify/MANIFEST.md`。
- **可见状态词**（BUG-1056）：`verify_bug1047_visible_state.cjs --teeth` 常态静态 9/9（含双语 i18n 断言）、反向证伪 2/2；`verify_bug1043_delivery_semantics.cjs` 静态 + 真栈 HTTP 16/16；`verify_cache_status.cjs` 14/14；`verify_bug979_playable_without_proxy.cjs` 静态 5/5；`verify_episode_state_stable.cjs` 12/12。任何可见 DOM / `title` / 验收断言复现「已缓存」即 FAIL。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-13 | 初版：在线流零帧按首字节计时、区分 `media-error` / `budget-exhausted`、文案去 HEVC 归因、`data-reason` 增加 `online-stalled` | BUG-951；用户 2026-11-13 纠正 + 授权 |
| 2026-11-13 | 新增带牙验收脚本（纯判定 + 产品接线静态链 + 双语文案）并登记 MANIFEST；BUG-224 六条判据回归实测 6/6 | `accept_online_zero_frame_bug951.cjs` 常态 17/17 / teeth 11 红 exit 1；`verify_bug_224_decode_verdict.cjs` exit 0 |
| 2026-11-13 | 补 `fallbackDelivery`：已缓存 TG 条目降级到在线流后改读在线口径，堵住误判后门 | 验收 S1/S4/S10 三条静态链；`types.ts` → `TgPanel.toViewerItems` → `MediaViewer` → `VideoPlayer.onlineStream` |
| 2026-11-17 | BUG-1044 A：播放会话 ffmpeg 恒 0；自动 compatSrc / 深位 / FRC / 雪碧图通路停用，新增手动「生成可播放副本」；§4.3 / §6 / §6.1 / §7 同步勘误 | 用户 2026-11-17 19:25 拍板；`BUG-1044`（448f10c）|
| 2026-11-19 | BUG-1075：`directPlayable=false` 时禁止把 `/raw` 当 `/stream 410` 的回退；probe 确认无副本则零媒体请求直接停载，跨集 stale 槽也不得偷发；首 error / `readyState=0` 有界超时都进 halted + 生成副本出口；§6 / §7 同步 | 用户 2026-11-19 报「播放窗口卡死崩溃」；真栈 item 2374 `/format=false`、`/stream=410` |
| 2026-11-19 | BUG-1089 方案 A：5 个内置极小样本真解码、本机 localStorage 持久化、设置页与媒体库共用入口；§6.2 / §7 同步 | 用户 2026-11-19「按照方案A最小样本处置」；`playback-compat-machine-probe-2026-11-19.md` |
| 2026-11-19 | BUG-1089 复报修正：撤回媒体库常驻卡片；设置页保留唯一检测入口，媒体库只发一次性无布局占用提醒；§6.2 / §7 同步 | 用户复报「破坏媒体库样式…提醒不应该有任何占用」；BUG-1089 `## 复报记录` |
| 2026-11-19 | BUG-1056：「已缓存」作为可见状态词绝对废弃，主状态与聚合统一改「可直放」；内部 cached 字段保留；§6.3 / §7 同步 | 用户复报「播放又出现了已缓存,可直放…严重回退」；BUG-1056 复报记录 |
| 2026-11-27 | 登记「一键生成雪碧图/视频抽帧浏览图」需求：明确底层能力在、显式入口没有、播放期不触发；§6.4 写判据，**本轮不改产品代码** | 用户「那个一键生成浏览图的BUG修复了吗? 可以说是需求.」+ 澄清「雪碧图,视频抽帧等等」 |
| 2026-11-27 | 用户纠正漏记：视频详情换图加载卡死及大量相关项属于本需求延伸面；§6.4 补记录偏差、静态回归现状与簇边界，禁止用静态绿冒充真栈已修 | 用户「视频详情换图加载卡死,都在这个需求的延伸,还有大量的.我之前提过,你又忘记记录了.」；BUG-1057/1059/1157/1161/1158/960 不再作为孤立单看待 |
| 2026-11-27 | 用户定位功能范围（媒体库详情 + 从视频生成所有浏览图），补完整模块规格 `feature-preview-frames.md`；§6.4 收敛为需求簇索引 | 用户「首先是功能位置,我定位是在媒体库或者媒体库详情...评估并补充完整功能,模块和设计,然后修复添加这个问题」；BUG-1201 |
| 2026-12-04 | BUG-1277 NG：trace 热路径 O(1) 只解决点击卡顿；真栈定位持续卡顿为叠层 `bg-black/80 + shadow-xl` 逐帧合成，改不透明去阴影；§6.5 / §7 / 台账 N1/N2/N3/N4 | 用户「调试面板持续卡顿」确认；真栈 ON 61 帧 p99 666ms vs OFF 481 帧 p99 50ms；`verify_bug1277` S7/T4 |
| 2026-12-04 | BUG-1278 NG：普通空闲槽已静音，推翻初判；残留来自 PiP 绑定旧 A/B 槽，换槽时若 PiP 不在新活动元素则退出；§6.5 / §7 / 台账 N5 | 用户「切视频仍有残留声音」确认；`verify_bug1278` S5/T4 |
| 2026-12-07 | BUG-1295：用户裁定 A/B 绝对关联、保留预载；根因是槽位归属用渲染期字符串反查 + fallback 'a'、effect 异步追认，点击下一集那一帧活动槽仍指向旧集。改渲染期同步派生 slotPlan，删旧异步 effect；§6.6 / §7 / 台账 N6 | 用户「点了第二集第一集还在后台播」「点击3加载4，不存在点击3加载2」；`verify_bug1295` 5/5+8/8+8/8，反向证伪 R1 红 |
