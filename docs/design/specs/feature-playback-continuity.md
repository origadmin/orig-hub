---
status: decided
topic: delivery
module: shell
date: 2026-11-17
decided-by: 用户（2026-11-17「这种连播应该要有完善的连播机制吧？中间怎么能卡顿呢？」+ 三方案选择「双播放器接管（推荐）」）
decided-at: 2026-11-17
landed-in: tauri-shell/src/components/media/VideoPlayer.tsx、tauri-shell/src/components/MediaViewer.tsx、tauri-shell/verify/verify_bug1042_preload_handoff.cjs
superseded-by: —
scope: 连播换集与循环回绕时，把已预载的下一集 DOM 元素接管为主播放器，消除冷启动空窗；不改区间/循环/投递语义
enforced-by: 换集前后主播放器 readyState / buffered / paused 窗口的真栈量化 + 反向证伪
ref: docs/standards/module-spec.md；docs/design/specs/feature-playback-loop.md；docs/design/specs/feature-play-interval-toggle.md；git-bug BUG-1042（20c5071）/ BUG-488（预载 URL 对齐）/ BUG-996（循环）
---

# 连播预载接管（模块规格）

## 0. 一句话

两个 `<video>` 槽位 A/B 轮换：**空闲槽按 `preloadSrc` 预载下一集，换集时把已缓冲的空闲槽提升为主播放器**，旧主槽降级为新的预载槽；不再让主元素冷启动。

## 1. 用户裁定与问题边界

- 用户裁定（2026-11-17）：选"双播放器接管"，不要"延迟换源"的小修。
- 现象：连播换集 / 循环回绕时停约 3 秒。真栈证据（`.scratch/diag_segment_stall.cjs`）：切集前预载元素 `buffered.end=750.29s / readyState=1`；切集瞬间主播放器 `readyState=0 / buffered=0 / paused=true`，暂停采样 690ms→3598ms。
- **反证**：同集内区间跳段（item 2315：378s→572s）0 个 paused 采样，114ms 内 `readyState 1→4`。所以卡顿在"换元素"，不在 seek / 播放区间。
- 本规格不修：区间跳段、循环语义、切源链、服务端转码。

## 2. 唯一真源与数据流

```
MediaViewer.preloadSrc（下一集"播放器真正会请求"的 URL，BUG-488 规则不变）
   └─> VideoPlayer props.preloadSrc
          ├─ slot[A].src / slot[B].src（两者之一 = activeSrc，另一 = preloadSrc）
          └─ activeSlot = src === activeSrc 的那个槽
                 ├─ ref=videoRef（既有 60 处 videoRef.current 全部仍指主元素）
                 ├─ 主元素可见 + 挂全部事件/控制条
                 └─ 另一元素 data-testid="next-episode-preload" + display:none + 无事件
```

- `MediaViewer` 删除原隐藏 `<video data-testid="next-episode-preload">` JSX；只传 `preloadSrc` prop。
- 主 `<video>` 的 `data-testid="next-episode-preload"` 由**非活动槽**继承，既有验收选择器 `video:not([data-testid="next-episode-preload"])` 不改即继续选中主播放器。

## 3. 切换状态机（不变量）

| 事件 | 动作 |
|---|---|
| 初次挂载 | A = `activeSrc`，B = `preloadSrc`（可空）；active=A |
| `activeSrc` 变化且命中某槽现有 src | **只翻 activeSlot**，不写任何 src；主元素从已有缓冲续播 |
| `activeSrc` 变化且两槽都不命中 | 旧主槽改写为 `activeSrc`，另一槽改写为 `preloadSrc`；这是 cold-start 唯一残留路径，须留痕 |
| activeSlot 翻转后 | 新主元素 `paused=true` 且 `currentTime < firstPlay` 时按既有 `startAtSec` / `firstPlay` 落点；`autoPlay` 或切换前在播 ⇒ 调 `play()`（Promise 接住，失败走 `onReplaySelf`） |
| 循环回绕到链首 | 与换集同路径；**末集没有 `autoNext`，预载目标改取 `playChain[0]`**（`preloadTarget`），否则链首永远是冷启动。回绕只 `goTo(first)`，**不再递增 `replayNonce` 重挂载**——重挂载会丢弃 A/B 两槽缓冲（实测回绕 `readyState=0`、约 2.9s）。`play()` 被拒仍由播放器内部 `onReplaySelf` 兜底。 |

不变量：

1. 任意时刻 `videoRef.current === 主槽 DOM 元素`；非活动槽不挂播放器事件（避免预载触发 `onPlay`/`onEnded` 误改状态）。
2. 两槽 `src` 不得同时等于 `activeSrc`（避免双份解码）；预载目标为空时非活动槽 `src` 置空。
3. 既有交互（控制条、快捷键、PiP、倍速、换源、区间跳段）只读 `videoRef.current`，语义逐字不变。

## 4. 验收判据

- 真栈（dev 5180 + daemon 19786）：连续 3 次换集 + 1 次循环回绕，主元素切换窗口 `paused=true` **< 300ms**，切换瞬间 `readyState >= 2` 且缓冲覆盖首个可播起点。
- `verify_bug1042_preload_handoff.cjs` 9 条判据：H1–H4 换集接管（预载下一集、首采样有缓冲、paused < 300ms）；H5–H8 回绕接管（index→0、末集预载目标 = 链首且已缓冲、首采样 `readyState>0` 且落 `429s` 可播起点、未重挂载、paused < 300ms）；H9 零控制台错误。`--teeth` 清空槽位 src 强制冷启动 ⇒ 判红 + exit 1。
- 对照不回归：段内跳段 0 paused 采样；循环回绕仍落首条可播起点（BUG-996/1041）；区间开关两态不变（BUG-1042 不触碰）。
- 反向证伪：关掉槽位命中（强制走 cold-start）必须判红 + 子进程 FAIL + exit 1。
- 零控制台错误；`tsc` 通过；静态验收登记 `verify/MANIFEST.md`。

## 5. 交付顺序

规格 → 代码（VideoPlayer 槽位 + MediaViewer 传参）→ 验收脚本 → 真栈四场景 → 静态/tsc → release build。GUI 终验由用户双击 `bin/orig-hub.exe`。
