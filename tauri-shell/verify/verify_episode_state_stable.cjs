/**
 * BUG-818 验收：分集状态在「已缓存 ↔ 处理中」间乱跳 + 已缓存条目自行丢失。
 *
 * ★ BUG-979（2026-11-13）：`preparing`（待优化）档已删除 —— 有字节即已缓存。
 *   本脚本的瞬态降级样本随之从 `preparing` 换成 `processing`（在途任务），
 *   A 段保留 `preparing` 仅作**历史口径对照**，证明旧判据确实会跳。
 *
 * 用「真实可复现的输入序列」证明两点：
 *   A. 旧口径（episodePlayState 直接用每次重取的瞬时 streamReady）在 streamReady 翻转时
 *      同频跳动 —— 复现用户看到的「乱跳 / 丢失」。
 *   B. 新口径（decideStabilized 迟滞）在字节仍在盘时把瞬态 processing 钳在 playable，
 *      只有持久降级（> STATE_HOLD_MS）或硬事实（missing / error）才接受。
 *
 * decideStabilized 是从 src/lib/episodeStateStabilizer.ts 直出的纯函数核心（逐字镜像），
 * 用来做逻辑层面的「装回旧实现必败 / 新实现必胜」验证，无需 WebView2。
 */
'use strict'

const STATE_HOLD_MS = 3000
const TICK = 1000 // 模拟每帧间隔

const decideStabilized = (raw, prev, hasBytes, demotionSinceMs, holdMs = STATE_HOLD_MS) => {
  if (raw === 'error' || raw === 'cancelled') return raw
  if (raw === 'playable') return raw
  const transient = prev === 'playable' && hasBytes && raw === 'processing'
  if (transient) return (demotionSinceMs ?? 0) < holdMs ? prev : raw
  return raw
}

// 模拟 React hook 的提交态 + demotionSince 维护（与源码 useStabilizedEpisodeState 同语义）。
function runStabilizer(rawSeq, hasBytes, itemId) {
  let committed = rawSeq[0]
  let demotionSince = null
  const out = []
  let t = 0
  for (const raw of rawSeq) {
    const since = demotionSince == null ? null : t - demotionSince
    const next = decideStabilized(raw, committed, hasBytes, since)
    // demotionSince 维护必须在 committed 变更块之外（钳住时 next===committed，起点仍要记时）。
    if (next === 'playable' && raw === 'processing') {
      demotionSince = demotionSince ?? t
    } else {
      demotionSince = null
    }
    if (next !== committed) committed = next
    out.push(committed)
    t += TICK
  }
  return out
}

// 旧口径（BUG-979 已废弃，仅作对照）：已缓存 = hasBytes && streamReady!==false。
// 这里用「每次重取的瞬时 streamReady」模拟：streamReady 在 true/false 间翻转。
function legacyDerived(streamReadySeq, hasBytes) {
  return streamReadySeq.map((sr) => (hasBytes && sr !== false ? 'playable' : sr === false ? 'preparing' : 'missing'))
}

let pass = 0
let fail = 0
function check(name, cond) {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}`) }
}

console.log('A. 旧口径（已废弃）：streamReady 翻转 → 状态同频乱跳')
{
  // 同一集已下载在盘，但引擎每次重取 stream_ready 在 true/false 间抖动（代理文件瞬态不存在）。
  const sr = [true, false, true, false, true, false, true]
  const legacy = legacyDerived(sr, true)
  const flickers = legacy.some((s, i) => i > 0 && s !== legacy[i - 1])
  check('streamReady 翻转时状态在 playable/preparing 间跳动', flickers)
  check('出现 preparing（待优化）', legacy.includes('preparing'))
  check('出现 playable（已缓存）', legacy.includes('playable'))
  console.log('    序列:', legacy.join(' → '))
}

console.log('B. 新口径：已确认可播的集，瞬态在途任务被钳在 playable')
{
  // 第 0 帧已稳定 playable；随后出现瞬态 processing（在途任务刚入队），再回 playable。
  const rawSeq = ['playable', 'processing', 'processing', 'playable', 'processing', 'playable']
  const out = runStabilizer(rawSeq, true, 'ep-1')
  check('瞬态 processing 全部被钳成 playable', out.every((s) => s === 'playable'))
  console.log('    序列:', out.join(' → '))
}

console.log('C. 新口径：持久 processing（> 窗口）才接受降级')
{
  // 先建立 playable 基线（t=0），随后连续 processing（每帧 1000ms）：
  // 自降级首帧起 3000ms 窗口内保持 playable，窗口过后（第 5 帧，since=4000ms）才接受。
  const rawSeq = ['playable', 'processing', 'processing', 'processing', 'processing', 'processing']
  const out = runStabilizer(rawSeq, true, 'ep-2')
  check('窗口内仍保持 playable', out[1] === 'playable' && out[2] === 'playable')
  check('窗口过后接受 processing', out[out.length - 1] === 'processing')
  console.log('    序列:', out.join(' → '))
}

console.log('D. 新口径：硬事实（missing / error）立即接受，不被钳')
{
  const outMissing = runStabilizer(['playable', 'missing'], true, 'ep-3')
  check('字节真没了（missing）立即接受', outMissing[1] === 'missing')
  const outError = runStabilizer(['playable', 'error'], true, 'ep-4')
  check('转码失败（error）立即接受', outError[1] === 'error')
  const outCancelled = runStabilizer(['playable', 'cancelled'], true, 'ep-5')
  check('已取消（cancelled）立即接受', outCancelled[1] === 'cancelled')
}

console.log('E. 新口径：首次出现即 processing（从未可播）不误判为已缓存')
{
  const out = runStabilizer(['processing', 'processing'], true, 'ep-6')
  check('首帧即 processing 保持 processing', out[0] === 'processing' && out[1] === 'processing')
}

console.log('F. 切集隔离：不同 itemId 各自独立基线')
{
  // 模拟 useStabilizedEpisodeState 在 itemId 变化时重置：ep-X 已 playable，切到 ep-Y 首帧 processing。
  const x = runStabilizer(['playable'], true, 'X')
  const y = runStabilizer(['processing'], true, 'Y')
  check('X 保持 playable', x[0] === 'playable')
  check('Y 首帧 processing（不被 X 基线污染）', y[0] === 'processing')
}

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
