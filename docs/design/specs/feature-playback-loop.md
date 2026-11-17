---
status: decided
topic: delivery
module: shell
date: 2026-11-14
decided-by: 用户（2026-11-14「这不冲突,循环播放按照模式如果是单独进入,循环当前单个视频,如果是多选进入,那就是整个多选段循环」）
decided-at: 2026-11-14
landed-in: tauri-shell/src/components/media/VideoPlayer.tsx、MediaViewer.tsx、CollectionPlayer.tsx、VirtualOhcPlayer.tsx、i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md
superseded-by: —
scope: 播放器循环模式（BUG-996）；不改 `ui-entries.md 的段间契约两行（collection-player-video / virtual-ohc-player-video）` 的段间推进契约
enforced-by: 改任何 `ended` 链路 / 循环开关前先对齐本文件 §6 / §7
ref: docs/standards/module-spec.md；docs/design/specs/feature-playback.md §4.3 / §6；docs/design/specs/feature-tg.md §4.2 / §6；docs/standards/ui-entries.md（段间契约两行：collection-player-video / virtual-ohc-player-video）；git-bug BUG-996 / BUG-488 / BUG-837 / BUG-428 / BUG-768
---

# 播放循环模式（模块规格）

> **用户裁定（2026-11-14）**：循环是**播放序列末尾的边界行为**，不是 `ended` 的替代语义。
> 单独进入 ⇒ 循环当前单个视频；多选进入 ⇒ 段间照旧连播、序列末尾回到第 1 条循环整段。
> 与 `ui-entries.md 的段间契约两行（collection-player-video / virtual-ohc-player-video）`（「播完自动进下一段」「`ended` 才连播下一集」）**不冲突**：
> 那两行描述的是**段间**推进，本规格只定义**序列末尾**行为，作用在不同事件边界上。
> 建档时的「冲突 / A-B 待拍板」判定已由用户撤销，见 BUG-996 阶段评论。

## 0. 元数据

| 项 | 值 |
|---|---|
| 模块名 | 播放循环模式 |
| 入口组件 | `tauri-shell/src/components/media/VideoPlayer.tsx`（主播放器控制条） |
| 关联文件 | `MediaViewer.tsx`、`CollectionPlayer.tsx`、`VirtualOhcPlayer.tsx`、`i18n/locales/{zh-CN,en-US}.json`、`ui-entries.md` |
| 关联 BUG / 决策档 | BUG-996、BUG-488（播完立即推进）、BUG-837（播完写 `cache_status`）、BUG-428（`ended` 兜底）、BUG-768（动作集由面决定） |

## 1. 模块定位与边界

- **职责**：给「本次打开的播放」加一个可切换的循环模式，按**本次是否多选进入**决定粒度：
  非多选 = 当前这一条重复；多选 = 队列推进 + 末尾回队列首。
- **不做什么**：不改投递形态（`/raw` 仍默认）、不改 `setActiveSrc` 切源链（BUG-715）、
  不新增播放入口、不改写 `ui-entries.md 的段间契约两行（collection-player-video / virtual-ohc-player-video）` 的段间契约、不引入第二个序列真源。
- **单一真源**：
  - **粒度**（是否序列循环）= `viewer.continuous`（`store.openViewer` 字段）。它是产品里
    **唯一**的「多选播放」信号：只有 `MediaLibraryPanel.playSelectedEpisodes`（勾选多集后播放）
    传 `true`，且该函数注释明确「这里传进来的 `itemIds` 就是播放序列，不再经 `playItems` 扩容」。
  - **回绕目标**（多选时才用到）= `MediaViewer` 派生的**同类可播链**
    `group.filter(hasBytes !== false)`（与 `autoNext` 同源，见 `MediaViewer.tsx:341-364`）；
    两个合集播放器各自以 `count`（段/集数）为同源等价物。
  - 粒度**不靠开关类型、不靠 URL、不靠 `chatId` 猜、不靠范围长度推断**。
  - **为什么不取 `items.length`**（2026-11-14 实现前复核）：`items` 是调用方给的浏览范围，各入口含义不同 ——
    媒体库「查看」是 `[item]`、剧集页 `playItems` 是整部剧集可播项、TG `openPlayable` 是
    `playbackSequence` 的相册单元；且可能混入图片（`modeOf` 分流）与无字节项（BUG-540/444）。
    拿它当序列长度会把「单独进入」误判成多选、把循环回绕目标指向一个根本不会播放的条目。
  - **为什么也不能取「同类可播链长度」**（BUG-1036，2026-11-15 用户实证）：`playItems`
    点**单个**剧集卡片时会把播放序列**扩容成整部剧集**的可播项，于是「单条播放」的链长 = N（几十集）。
    用链长当「是否多选」⇒ 非多选点循环被判成序列循环 ⇒ 播完 `onPlayNext()` 跳下一集，
    「循环」被实现成「连播」。**判据必须读「本次怎么进来的」，不能读「范围有多大」。**
- **分层归属**：shell 表现层，无 engine 改动、无新增端点、无持久化。

## 2. 状态显示清单（四要件之一）

| # | 显示项 | 数据来源 | 显示 / 隐藏条件 | 空 / 异常态 |
|---|---|---|---|---|
| 1 | `player-loop` 控制条按钮 | `loopMode` prop | 主播放器控制条常显；`onToggleLoop` 未传则不渲染 | 不可用时禁用而非隐藏 |
| 2 | `data-active` / `aria-pressed` | 同一 `loopMode` | 恒与真实模式同步，不得靠「点过按钮」推断 | — |
| 3 | `collection-player-loop` / `virtual-ohc-player-loop` | 各组件自持 `loopMode` | 合集视图头部常显 | — |
| 4 | 循环模式无文字读数 | — | 不新增角标 / 徽标 / 第二根进度条 | — |

## 3. 渲染规范（四要件之一）

- 主播放器按钮沿用控制条既有 token：`h-10 w-10`（40px ≥ 36px 按钮下限）、
  `rounded-full`、激活态 `bg-accent/25 text-accent`，与 `player-pip` / `player-btn-stats` 同级同式。
- 图标 `Repeat`（lucide）；`aria-label` 取 `t('player.loop')`，双语键齐备。
- 两个合集播放器用既有 `Button variant="ghost" size="xs"`，放在「关闭」左侧，不新增浮层。
- **禁止点击框外关闭**契约（`docs/standards/dialog.md`）不变；本改动不触碰遮罩。

## 4. 数据来源与接口（四要件之一）

### 4.1 `VideoPlayer` 新增 props

| 字段 | 类型 | 含义 | 缺省语义 |
|---|---|---|---|
| `loopMode?` | `boolean` | 循环模式是否开启 | `false` ⇒ **现行 `ended` 链一字不改** |
| `sequenceLength?` | `number` | 本次**播放队列**长度（多选 = 所选条数；非多选 = 1） | `1` ⇒ 非多选进入（循环 = 回本条） |
| `onToggleLoop?` | `() => void` | 控制条开关回调 | 未传 ⇒ 不渲染开关 |
| `onReplaySelf?` | `() => void` | `play()` 被拒时的重挂载兜底 | 未传 ⇒ 只记失败，不强制重挂载 |

### 4.2 `ended` 判定顺序（`onVideoEnded`，`VideoPlayer.tsx:2724-2734`）

1. `setIsPlaying(false)` + `markMediaCacheStatus(itemId)`（BUG-837 落点**保持不变**）。
2. `loopMode && sequenceLength <= 1` ⇒ `currentTime = 0` + `play()`，**直接 return**（不进
   `nextUp` / `onEnded`）。这里的 `sequenceLength === 1` 语义是「**非多选进入**」
   （含「点单个剧集卡片被 `playItems` 扩容成整部可播链」这种范围很长但仍是单条进入的场景，BUG-1036），
   不是「浏览链只有一条」。`play()` 的 Promise **必须接 `.catch`**：拒绝或抛错时调
   `onReplaySelf()` 让父组件改 `key` 重挂载（`autoPlay` 起播）。裸 `void v.play()` 在
   WebView2 的 `ended` 处理器里被拒会静默停在 0:00，即用户复报的「停止了」。
3. `nextUp && (autoPlayNext || loopMode)` ⇒ `onPlayNext()`。**只在多选序列可达**
   （非多选已在第 2 步 return）：多选开循环 = 段间照旧推进，循环优先于 `autoPlayNext`。
4. 否则 `onEnded()`：只属多选序列末尾，`MediaViewer` 在 `loopMode` 时**先递增 `replayNonce`
   强制重挂载**，再按需 `goTo(playChain[0])`。
   **★ BUG-1041（2026-11-17 复报，第二条 `ended` 出口）**：带 `duration` / `skipSegments`
   的真实条目，`played` 是有限区间，`VideoPlayer` 的 `onTime`（BUG-657A 可播区间推进）
   会在越过末端时先于原生 `ended` 触发。该分支**必须同样接回上述判定**：`loopMode` 为真
   时经 `onContentEndRef.current()`（TDZ-safe 桥，指向最新 `onVideoEnded`）走单集回本条 /
   连播末尾回链首；为假时保留原 `pause()+onPlayNext()` 逐字不变。**根因**：旧实现这条分支
   无条件 `pause()+onPlayNext()`，绕过循环判定；验收脚本用裸数据（无 `duration`）使
   `played=[{0,Infinity}]`，末端走"跨段推进 seek 回 0"的假续播，把真 bug 掩盖成全绿。
   **为什么不能只 `goTo`**（2026-11-14 复报实测）：`goTo` 只写 store 的 `index`，
   换源 / 起播依赖整棵子树提交；CDP 真栈 B 场景实测 `viewer.index` 1→0 成功，
   但 `<video>` 仍是旧源、`currentTime=0`、`paused=true` ⇒ 用户看到「停止」。
   `key={`${cur.key}:${replayNonce}`}` 变化 ⇒ 全新 `<video>` + `autoPlay`，
   不依赖父组件切集是否提交成功；即便当前已是链首（`goTo` 空操作）也能重播。

### 4.3 两个合集播放器

- `count === 1`：`loop={loopMode}` 交给原生 `<video loop>`，`ended` 不触发，天然单段循环。
- `count > 1`：`onEnded` 仍是「`seg < count-1` 就推进」，仅在**末尾**追加 `loopMode ⇒ setSeg(0)`
  （`key={seg}` 变化 ⇒ 重挂载 + `autoPlay` 从头播）。`onError` 跳集兜底（`.ohc` §4.6）不变。
- **失败不回绕**：`VirtualOhcPlayer.onError` 在末尾保持原样（只标记、不推进、不回绕）。
  若末尾解码失败也 `setSeg(0)`，会重播一遍失败集并再次失败 ⇒ 无限循环；循环只在正常
  `ended` 边界生效，解码失败即停，符合「探到 ≠ 能用」（BUG-714）。
- **换源自愈兜底（2026-11-14 复报）**：两个合集播放器原本只有原生 `<video autoPlay>` +
  `key={seg}`，**没有** `VideoPlayer.tsx` 里那套 `tryAutoplay` 补播。`VideoPlayer.tsx:1728`
  的注释已明确「`autoPlay` 属性在 WebView2 上并不总能在换源后自愈（实测换集后 canplay）」。
  故二者各加 `onCanPlay` 补播：`replayPendingRef` + `canplay` 时若仍 `paused` 主动
  `play().catch`，消费后关掉；用户 `onPause` 时不抢占（不抢用户意图）；
  `useEffect(..., [seg])` 在每次换段 / 回绕时重置 pending。该兜底是 UA 行为差异防御，
  本机 Chromium 因 autoPlay 宽松看不出差异，靠 GUI 终验（WebView2）确认（见 §7）。

## 5. 更新频率与刷新模型（四要件之一）

- 无轮询、无定时器、无订阅：纯事件驱动（`ended`）+ 组件本地 state。
- 不改 `useStreamReadiness` 的 4s probe 预算，不改任何网络请求频率。

## 6. 状态语义与判据

1. **粒度判据**：`MediaViewer` 传 `sequenceLength = continuous ? playChain.length : 1`。
   `continuous`（多选播放）是**唯一**判据；非多选 ⇒ `1` ⇒ 回本条 `currentTime=0`，
   **永不 `onPlayNext`**（浏览范围多长都一样）；多选 ⇒ 段间照旧推进、末尾回 `playChain[0]`。
2. **优先级**：循环开启 > `autoPlayNext`（显式用户选择优先）；循环关闭时 `autoPlayNext` 语义完全不变。
3. **默认关闭**：不开启时所有 `ended` 分支与改动前逐字等价 ⇒ BUG-488 / 837 / 428 零回归。
4. **不变量**：播放唯一入口 `store.openViewer` → `MediaViewer` → `media/VideoPlayer`；
   切源禁 `v.src=...`（BUG-715），一律 `setActiveSrc` + `compatTriedRef`；
   动作集由「面」决定并带显式 `surface`（BUG-768）。
5. **不冲突再确认**：`ui-entries.md 的段间契约两行（collection-player-video / virtual-ohc-player-video）` 只描述段间推进，本规格只定义序列末尾行为；
   实现时**不改写这两行**，只新增循环开关条目。
6. **存在 ≠ 可用（BUG-327 同型）**：循环回绕的验收判据是「`<video>` 换源 / `currentTime≈0`
   且 `paused=false`」，**不是**「`viewer.index` 变回 0」。只写 index 不算修好。
7. **默认零回归**：`loopMode=false` 时 `replayNonce` 不递增、`<VideoPlayer>` 的 `key`
   恒为 `${cur.key}:0`，所有 `ended` 分支与改动前逐字等价。

## 7. 验收判据

- **正向 1（非多选）**：打开 1 个视频（`continuous` 缺省）、开启循环、播到 `ended` ⇒
  `currentTime ≈ 0` 且继续播放，不触发 `onPlayNext`，`markMediaCacheStatus` 仍被调用。
  **同类必须一起算**（BUG-1036）：从媒体库点**单个**剧集卡片（`playItems` 把序列扩容成整部
  N 集可播链、但不传 `continuous`）也是非多选 ⇒ 播完必须留在本条，`viewer.index` 不变、
  `<video>` 的 `currentSrc` 不变、不换集。
- **正向 2（多选，`continuous: true`）**：打开 N>1 条可播项、开启循环 ⇒ 第 1..N-1 条播完照旧进下一条，
  第 N 条播完回到**可播链第 1 条**从头播；混入的图片 / 无字节项不进循环序列。
- **正向 3（默认关）**：不开循环时 `ended` 行为与改动前逐项一致。
- **反向证伪（必须 FAIL + exit 1）**：
  - 静态（有牙，见 `verify_bug996_loop.cjs --teeth`）：① 删 `loopMode && sequenceLength<=1`
    分支 ⇒ 正向 1 必红；② 末尾 `goTo(playChain[0])` 改回空 ⇒ 正向 2 必红；③
    `autoPlayNext || loopMode` 改回 `autoPlayNext` ⇒ 「关连播、开循环」多选必红；
    ④ 撤销 `NO_PLAYED_SEGMENTS` ⇒ 渲染风暴回归必红（见下）；⑤ 撤销两合集播放器的
    `onCanPlay` 补播 ⇒ 该契约判据必红；⑥ 撤销单条 `play().catch(() => onReplaySelf?.())`
    ⇒ 该判据必红。
  - **CDP 真栈反证（已实测，诚实结论）**：把生产源码还原到 HEAD（首轮实现，去掉本轮
    `replayNonce` / `.catch` / `NO_PLAYED_SEGMENTS` / 两合集 `onCanPlay`）后，在 dev 5180
    真实 `<video>` 上跑同一三场景探针 —— **三场景都 `resumed=true`**（Chromium 上
    `autoPlay` 宽松，首轮实现也能续播）。即「停住」现象**在 Chromium 上不可复现**，
    故无法在沙箱真栈把「停住」证伪。唯一**真栈可证实**的差异是渲染风暴：HEAD 控制台报
    `Maximum update depth exceeded` 为 **A 2 次 / B 28 次 / C 54 次**，修复版归零（0/0/0）。
    本轮在 Chromium 上能确认的是「消除渲染风暴」；`play().catch` + `replayNonce` +
    两合集 `onCanPlay` 属针对 **WebView2 行为差异**的防御性加固，效果**交 GUI 终验确认**
    （沙箱跑不起 WebView2）。
- **回归**：BUG-488 立即连播、BUG-837 播完写 `cache_status`、BUG-428 `ended` 兜底、
  BUG-715 切源链、`npx tsc --noEmit`、`scripts/check-i18n-keys.py`（不得新增违规）、
  `scripts/check-docs.py`、`scripts/check_ui_entries.py`、`tauri-shell/verify/MANIFEST.md`。
- **静态验收脚本**：`tauri-shell/verify/verify_bug996_loop.cjs` —— 常态 C1–C13 全绿；
  `--teeth` 八组变异各起真实子进程实测 `FAIL + exit 1`（含上述 ①②③④⑤⑥），
  任何一组仍全绿即脚本自身 exit 1。已登记 `MANIFEST.md`（S2）。
- **CDP 真栈判据（2026-11-14 复报后新增，必须真跑）**：dev 5180 + 真实 `<video>` +
  **自然 `ended`**（把 `currentTime` 推到 `duration-0.6`，有界等待「等它发生」而非固定
  sleep），四场景各自断言：**排除**隐藏的下一集预载 `<video data-testid="next-episode-preload">`
  （它排在真实播放器前，选错元素会把「回绕后正在播」误判成「停住」）：
  A `items=1, continuous 缺省` ⇒ `currentTime<0.5` 且 `paused=false`、`index` 不变；
  B `items=2, index=1, continuous: true` ⇒ 回绕后真实 `<video>` 的 `src` 变为链首条目、
  `paused=false`、`index` 回 0（**不是**只看 `viewer.index`）；
  C `items=2, index=0, continuous: true` ⇒ 段间推进到 `index=1` 且 `paused=false`；
  D `items=2, index=0, **continuous 缺省**` ⇒ **留在本条**：`index` 仍 0、`currentSrc` 不变、
  `paused=false` 且 `currentTime>0`（BUG-1036 的判据 —— 这一条在旧判据下必红）。
  多选场景必须**显式传 `continuous: true`**：用 `items.length` 冒充「多选」正是 BUG-1036 的成因。
  本判据已抽成 `tauri-shell/verify/verify_bug996_loop_runtime.cjs`（常态三场景 PASS + exit 0；
  `--teeth` 不开循环 ⇒ `resumed=false` ⇒ FAIL + exit 1），已登记 `MANIFEST.md`。
- **本轮门禁实测**：`npx tsc --noEmit` exit 0；`check-docs.py --fix` `design=75 fail=0`；
  `check-ui-entries` 未登记集合与 HEAD 逐项相等（存量 45 / 新增 0，三个新入口均已登记）；
  `check-i18n-keys.py` 存量 14 项不变、新增 `player.loop` 双 locale 齐备且无 dangling；
  `check_i18n_hardcoded.py` 四个改动文件硬编码计数未增加（新增中文全在注释里）。
- **GUI 终验**：release 产物由用户双击 `bin/orig-hub.exe` 复核（沙箱跑不起 WebView2 GUI）。

## 8. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-17 | **复报修复（BUG-1041）**：带 `duration`/`skipSegments` 的真实条目播到可播区间末端走 `onTime` 分支，旧实现直接 `pause()+onPlayNext()` 绕过循环判定 ⇒ 开循环仍停住；改为循环开启时经 `onContentEndRef` 桥（TDZ-safe）走 `onVideoEnded` 统一出口，关闭时逐字原行为。验收裸数据补齐真实 `duration`，新增静态 C15 + 变异 M11 | git-bug BUG-1041（id `b511d3b`）；CDP 真栈诊断三场景（单集回本条 / 连播末条回链首 / 关循环停住）；`verify_bug996_loop.cjs` 15/15 + teeth 11/11；`verify_bug996_loop_runtime.cjs` 4/4 + teeth OK |
| 2026-11-14 | 初版：按用户裁定把循环定义为序列末尾边界行为；默认关、循环优先于 `autoPlayNext` | BUG-996 阶段评论（撤销冲突判定）；`VideoPlayer.tsx:2724-2734`、`CollectionPlayer.tsx:91-93`、`VirtualOhcPlayer.tsx:94-96` |
| 2026-11-14 | **判据勘误**：粒度真源由 `items.length` 改为 `MediaViewer` 派生的同类可播链（与 `autoNext` 同源），回绕目标由 `items[0]` 改为 `playChain[0]`；补「失败不回绕」边界 | 实现前复核各 `openViewer` 调用：`MediaLibraryPanel.tsx:1077/:1083/:1265/:2051`、`TgPanel.tsx:1770/:1777` —— `items` 是浏览范围，含图片与无字节项（BUG-540 / BUG-444） |
| 2026-11-15 | **判据二次勘误（BUG-1036）**：粒度真源由「同类可播链长度」改为 `viewer.continuous`（多选播放的唯一信号）；`MediaViewer` 传 `sequenceLength={continuous ? playChain.length : 1}`。旧判据会把「点单个剧集卡片（`playItems` 扩容成整部）」误判成多选 ⇒ 点循环播完跳下一集 = 把循环实现成连播。运行期验收扩为四场景（新增 D：`items=2` 但 `continuous` 缺省 ⇒ 必须留在本条），B/C 显式传 `continuous: true` 并补 `index` 断言 | 用户 2026-11-15「非多选播放情况下,点击循环播放,播完后跳到了下一步视频,这个讨论的规范需求完全不同」；`verify_bug996_loop_runtime.cjs` 四场景、`verify_bug996_loop.cjs` 静态断言同步 |
| 2026-11-14 | 落地：主播放器 / `MediaViewer` / 两个合集播放器接线、双语文案、三个 UI 入口登记、静态验收脚本入 `MANIFEST.md` | `verify_bug996_loop.cjs` 常态 10/10、`--teeth` 6/6 真实子进程 FAIL + exit 1；`npx tsc --noEmit` exit 0 |
| 2026-11-14 | **复报修复（收尾）**：① MediaViewer 回绕 `replayNonce` 强制重挂载 + `key` 变化；② 单条 `play()` 接 `.catch` → `onReplaySelf` 重挂载兜底；③ `NO_PLAYED_SEGMENTS` 稳定空数组消除 `Maximum update depth exceeded` 渲染风暴（HEAD 实测 A2/B28/C54 → 修复 0/0/0）；④ 两合集播放器补 `onCanPlay` 换源自愈兜底（`VideoPlayer.tryAutoplay` 同源）；⑤ 抽 CDP 真栈判据为 `verify_bug996_loop_runtime.cjs`，静态脚本扩 C1–C13 + 八组 teeth | 用户「开循环,播放完成后停止了」；CDP 真栈三场景在「等它发生」判据下 resumed=true（含排除预载 `<video>` 误判）；**诚实结论**：HEAD 在 Chromium 三场景亦 resumed=true，「停住」不可在 Chromium 复现，真栈唯一可证差异为渲染风暴；WebView2 兜底层交 GUI 终验 |
