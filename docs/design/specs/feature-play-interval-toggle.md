---
status: decided
topic: delivery
module: shell
date: 2026-11-17
decided-by: 用户（2026-11-17「播放的时候有时候希望只看高潮部分(播放区间设置),有时候希望全都看. 所以需要一个折中功能开关」+ 问答：默认应用区间 / 本次整体一个状态 / 控制条入口 / 无区间始终显示但禁用）
decided-at: 2026-11-17
landed-in: tauri-shell/src/components/MediaViewer.tsx、tauri-shell/src/components/media/VideoPlayer.tsx、i18n/locales/{zh-CN,en-US}.json、docs/standards/ui-entries.md
superseded-by: —
scope: 播放区间（skipSegments / BUG-791 编辑语义）的**播放期应用开关**；不改区间编辑/存储契约，不改循环语义（feature-playback-loop.md 独立）
enforced-by: 改播放区间数据来源 / 控制条开关 / 连播时间轴拼接前先对齐本文件 §4 / §6
ref: docs/standards/module-spec.md；docs/design/specs/feature-playback-loop.md；docs/design/specs/feature-playback.md；git-bug BUG-791（播放区间编辑语义）/ BUG-657A（可播区间推进）/ BUG-753（按来源取区间）/ BUG-996（循环开关范式）
---

# 播放区间应用开关（模块规格）

## 0. 一句话

播放区间（跳过片头片尾、只看高潮）在**播放期**可一键切换"应用 / 忽略"：默认应用（维持现状），关掉则整集从头到尾全播。状态是**本次播放整体一个值**（与循环开关同构），不存在逐集不同。

## 1. 用户裁定（2026-11-17）

| 项 | 裁定 |
|---|---|
| 默认态 | **默认应用区间**（配了区间就默认只看高潮；用户想全看才关） |
| 状态粒度 | **本次播放整体一个值**，进入即定；否定"这集开下集关"的逐集状态 |
| 入口 | 播放器**控制条**，与循环按钮并排（播放时随时可切） |
| 无区间剧集 | 按钮**始终显示但禁用**（置灰），不隐藏 |
| 优先级 | 界面干净、稳定优先——不在播放期引入新请求/轮询/异步重算 |

## 2. 模块定位与边界

- **做什么**：在播放页把"是否应用 skipSegments"做成一个开关；关时传给播放器与合并连播时间轴的区间一律视为空（全集可播）。
- **不做什么**：不改区间编辑 UI / `skipSegments` 存储契约（仍是"不播区间"，见 BUG-791）；不改循环模式；不新增持久化（无 localStorage，切集/重进播放回到默认）；不改投递形态与切源链。
- **单一真源**：开关值 = `MediaViewer` 自持 `playIntervalApplied`（默认 `true`）；"是否配了区间"= 当前条目所属分集 `episodeSkipSegments(focusedEpisode, cur.messageId)` 是否非空（TG 直流无分集 ⇒ 无区间 ⇒ 禁用）。

## 3. 数据流（唯一改动面）

```
focusedEpisode + cur.messageId  ── episodeSkipSegments() ──> rawSkip
playIntervalApplied = true  ⇒ effectiveSkip = rawSkip        （应用区间，现状）
playIntervalApplied = false ⇒ effectiveSkip = null            （全播，补集 = [{0,dur}]）
   ├─> VideoPlayer.skipSegments = effectiveSkip
   └─> 连播 timeline 构造里每段 computePlayedSegments(effectiveSkip_i, dur_i)
```

- 两处必须同源：播放器 `skipSegments`（`MediaViewer.tsx` 传给 `VideoPlayer`）与连播时间轴 `timeline` 的每段长度，都读同一个派生函数，否则"关了全播但进度条仍按高潮拼接" ⇒ 时间轴与画面对不上。
- 纯渲染期派生（useMemo / 内联计算），**无请求、无轮询、无异步重算**——直接回应用户"稳定优先"的裁定。

## 4. 状态语义与判据

1. **默认应用（零回归）**：`playIntervalApplied=true` 时，`effectiveSkip === rawSkip`，播放器与时间轴行为与改动前逐字一致。
2. **全播**：关时 `effectiveSkip=null`，`computePlayedSegments(null, dur)` ⇒ `played=[{0,dur}]` ⇒ 片头片尾都播；时间轴每段 `len=dur`、`skipStart=0`。
3. **本次整体**：状态在 `MediaViewer` 挂载期持有，所有分集共享；切集不重置也不逐集变化。重开播放页回到默认 `true`（无持久化，符合用户"没要记住"）。
   **切换即重挂载**：`togglePlayInterval` 翻状态的同时递增 `replayNonce`，挂出全新 `<video>` —— 关⇒立刻从 0 全播、开⇒落到区间起点。只翻状态不重挂载会让用户"点了没反应"（当前已跳过片头仍停原位），属必须避免的复报。
4. **无区间禁用**：`rawSkip` 为空 / 无分集（TG 直流）⇒ 按钮 `disabled` + 置灰，`data-active` 仍反映真实 `playIntervalApplied`；点击无效。
5. **可发现性**：按钮常显（含禁用态），`aria-label`/`aria-pressed` 齐备，`data-testid="player-play-interval"`；图标剪刀/裁剪语义（激活=应用区间=只看高潮）。
6. **不冲突**：与循环开关各自独立（循环=`ended` 末尾边界；本开关=区间是否应用），互不改写。

## 5. 更新频率与刷新模型

- 无轮询、无定时器、无网络：纯 `useState` + 渲染期 `useMemo` 派生，切换按钮只触发一次重渲染。

## 6. 验收判据

- **正向 1（默认/应用）**：配了区间的条目，开关 `data-active=1`，起播落在第一个可播段起点（跳过片头）；时间轴按可播总长拼接。
- **正向 2（关=全播）**：点开关 `data-active=0`，起播 `currentTime≈0`（不跳片头）、片尾也播；连播时间轴每段 `len=整集时长`、进度条与画面对齐。
- **正向 3（无区间）**：无 skipSegments / TG 直流条目，按钮 `disabled`、`data-active` 仍=1（默认值），点击不改变状态。
- **零回归**：`playIntervalApplied=true` 时所有链路与改动前逐字一致（BUG-791/657A/753/491 不受影响）。
- **反向证伪（FAIL+exit1）**：撤销同源派生（播放器读 raw、时间轴读 effective）⇒ 时间轴错位判据必红；删除 disabled 判据 ⇒ 无区间禁用必红。
- **门禁**：`npx tsc --noEmit`、`check-i18n-keys.py`、`check_ui_entries.py`、`check-docs.py`、循环验收脚本不回归。
- **GUI 终验**：用户双击 `bin/orig-hub.exe` 复核（沙箱跑不起 WebView2）。

## 7. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-11-17 | 初版：用户裁定播放区间应用开关（默认应用 / 本次整体 / 控制条 / 无区间禁用） | 用户 2026-11-17 问答 |

## 8. 有雪碧图时的时间轴浏览（BUG-1302 / M16）

- 用户 2026-12-08 16:28 问「设置播放区间的时候如果有雪碧图是不是可以浏览了?」⇒ 是，但只读增强：时间标尺仍是唯一真源，雪碧图帧条只做视觉定位。
- `SkipSegmentEditor` 收到 `itemId` 时纯读 `/sprite/meta` + `/sprite.jpg`，按 `interval` 渲染帧条；点帧只写当前区间起点或终点秒数，不存第二份帧状态。
- 无清单 / jpg 时只显示「未生成雪碧图」，禁止调用会生成的 `/sprite`，禁止在编辑面 spawn ffmpeg。
- 判据：帧条 DOM 与帧时间一致；无图时生成端点请求数恒 0；反向把帧条改回 `/sprite` 必须 FAIL + exit1。

## §9 BUG-1318：帧铺轨道 + 悬停放大（2026-12-09 用户拍板 A）

- **裁定**：用户原话「就按 A 来，悬停放大当前帧」。取代 §8 的 16 列格子网格（单格约 37×23px，画面看不清；每格叠「插入终点」；点格无可见端点确认）。
- **唯一时间轴**：`SkipSegmentEditor` 的 `episode-skip-track` 是真源。sprite 帧按 `left = sec/D`、`width = interval/D` 铺在轨道内（`episode-skip-track-sprite` 层）；绿带 `bg-accent/35` 半透明覆盖、手柄与端点标签仍在原处。格子网格（`episode-skip-sprite-strip`）整块移除。
- **悬停放大**：指针在轨道上移动时按 `sec/interval` 定位帧，`createPortal` 到 `document.body` 显示放大帧 + 时码 + 「填入起点/终点」两按钮（写同一份 `segments`，不新增帧状态）。fixed 卡用**视口坐标**并双向 `Math.min(Math.max(...))` 钳制，保证 1024×768 小窗也贴着指针且不出屏。
- **端点可见**：手柄旁常驻「起 mm:ss」「终 mm:ss」标签（`episode-skip-endpoint-{edge}-{i}`），点帧后肉眼可确认；保留 `fillFromFrame` 供 BUG-1302 只读语义。
- **判据**：`verify_bug1318_sprite_on_track.cjs` 静态 7/7 + 反向 6/6；`verify_bug1318_live_geometry.cjs` 真栈 18/18（1200×800 与 1024×768 两视口、帧 left 与 sec/D 误差 ≤2px、portal 到 body、卡贴指针 <160px、点帧写秒数）。截图 `verify_shots/bug1318/`。

## 讨论节点台账

| 节点 | 原话 / 时机 | 结论 | 落点 |
|---|---|---|---|
| `M16` | 2026-12-08 16:28「设置播放区间的时候如果有雪碧图是不是可以浏览了?」 | 只读帧条增强，时间标尺仍为真源；未生成不触发生成 | 本文 §8；`components/media/SkipSegmentEditor.tsx`；`decisions/media-preview-quality-and-background-jobs-2026-12-08.md` |
| `M18` | 2026-12-09 截图 +「媒体库详情编辑这样不行啊. 图片也看不清,点击也无法确认起始/终点. 我的设想是绿条按照比率上面显示雪碧图,就和播放的进度条一样」；随后拍板「就按 A 来，悬停放大当前帧」 | **推翻 §8 的格子网格**：帧按 sec/D 铺到绿条进度轨，绿带半透明覆盖、手柄保留；悬停放大当前帧且 portal 钳制；点帧写同一份 `segments`，端点标签可见 | 本文 §9；`SkipSegmentEditor.tsx`；`verify_bug1318_sprite_on_track.cjs` / `verify_bug1318_live_geometry.cjs`；git-bug BUG-1318 `0a8cae0` |
