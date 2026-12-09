---
status: decided
topic: media-library
module: shell
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「这个格式我记得可以播放的啊」；同意先诊断再修播放降级）
decided-at: 2026-12-09
landed-in: 2026-12-09（BUG-1328 探测失败 fail-open；探测在途仍等）
superseded-by: —
scope: format probe 明确失败/超时后播放器不得停在空源等待；未知 ≠ 不可直投
enforced-by: 判据先行；只有「探测已结束且失败」才 fail-open 到 /raw，探测在途仍保持等待
ref: BUG-1078；BUG-1075；docs/design/specs/format-probe-diagnostics.md
---

# Format Probe 失败时播放 Fail-Open（设计书）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| FP4 | `/format` 返回 `available:false` 或请求超时/取消 = **取不到信息**，不是「格式不可直投」；播放器必须放行 `/raw` 试播，不能停在 `initialSource=''` | 本文件 §1/§3 | 用户「这个格式我记得可以播放的啊」 |
| FP5 | fail-open 只在**探测已结束**后生效；探测在途仍 `nativePlayable===undefined`，不得抢跑（BUG-1075 不回退） | 本文件 §3 | Bug 1075 已裁定约束 |
| FP6 | 失败不进 `itemFormatCache`（成功才进），但记一份「本次探测已失败」状态，避免 MEDIAViewer 把失败当永久 pending | 本文件 §2 | 现有 `fetchItemFormat` 只缓存 available:true 导致失败不可观测 |

## 1. 问题

`itemFormatCache` 只存 `available:true`。`/format` 失败或 4s 超时后 `peekItemFormat()` 仍返回 `undefined`，
`nativePlayable` 保持 `undefined`，`VideoPlayer` 的 `formatPending=true` 使 `initialSource=''`，
用户看到的是「有条目、有源、但一直不播」。这与「未知 ≠ 解不动」的既有裁定相反。

## 2. 数据模型（进程内）

```ts
const itemFormatProbeFailed = new Set<number>()
export function hasItemFormatProbeFailed(id: number | null | undefined): boolean
```

- `fetchItemFormat` 在 `available:false`、网络错误、AbortError 时标记失败；
- 在 `available:true` 时清掉失败标记并写 `itemFormatCache`；
- 失败**不写** `itemFormatCache`：下一次打开仍会重试探测，不会把一次失败永久化。

## 3. 选源判据

```ts
const fmt = peekItemFormat(fmtId)
const nativePlayable = fmt !== undefined
  ? isBrowserNativePlayable(fmt)
  : hasItemFormatProbeFailed(fmtId)
    ? true
    : undefined
```

- `undefined`：探测在途 ⇒ VideoPlayer 继续等待（BUG-1075）；
- `true`：探测失败/超时后未知 ⇒ `/raw` 直出试播，失败再走显式兼容副本出口；
- `false`：后端明确不可直投 ⇒ 保持 BUG-1075 的 `/stream` 与副本出口，不放行 `/raw`。

## 4. 防止决策

1. 不把 HEVC 拉回黑名单；HEVC 可播已由 BUG-1078 真栈证明。
2. 不用 `canPlayType` 代替真探测；它只是参考，不作判据。
3. 不让失败结果进成功缓存；恢复探测后立刻回到真实格式结论。
4. UI 不改 `VideoPlayer` 的 copy gate 语义，只在调用方把「失败后的未知」显式映射为 true。

## 5. 判据

- L2 静态：失败集合/导出/标记与清理、MediaViewer 映射、VideoPlayer 门控未改。
- L3 反向：删集合、删导出、删失败标记、删清理、删 MediaViewer 映射、把 fallback 改回 undefined ⇒ 必红。
- L4 真栈：用返回 `available:false` 的条目打开 viewer，断言 `<video>.src` 非空且指向 `/raw`；探测在途阶段保持空源。
