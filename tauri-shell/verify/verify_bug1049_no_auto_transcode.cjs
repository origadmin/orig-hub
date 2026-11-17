#!/usr/bin/env node
'use strict'
/**
 * BUG-1049 静态契约：播放链路不得自动把「生成可播放副本」入队。
 *
 * 判据：
 *   C1 VideoPlayer 内零自动调用 `onNeedPlayableCopy?.()`。
 *   C2 唯一调用点是 halt 遮罩上的显式按钮 onClick。
 *   C3 MediaViewer 回调再次拒绝 `nativePlayable !== false`。
 *   C4 播放器 prop 只在 `nativePlayable === false` 时下传。
 *   C5 真栈验收脚本有 H12/H13 零转码入队断言。
 *
 * 反向证伪在内存中装回旧实现，对应判据必须判红；不改磁盘、不碰 mtime。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const P = {
  viewer: path.join(ROOT, 'tauri-shell/src/components/MediaViewer.tsx'),
  player: path.join(ROOT, 'tauri-shell/src/components/media/VideoPlayer.tsx'),
  runtime: path.join(ROOT, 'tauri-shell/verify/verify_bug1042_preload_handoff.cjs'),
}
const read = (p) => fs.readFileSync(p, 'utf8')
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

function checks(src) {
  const viewer = code(src.viewer)
  const player = code(src.player)
  const runtime = src.runtime
  return {
    C1: (player.match(/onNeedPlayableCopy\?\.\(\)/g) || []).length === 0,
    C2: player.includes('data-testid="player-decode-error-halted"')
      && (player.match(/onClick=\{onNeedPlayableCopy\}/g) || []).length === 1,
    C3: viewer.includes('if (id == null || nativePlayable !== false) return'),
    C4: /onNeedPlayableCopy=\{\s*cur\.mediaItemId != null && nativePlayable === false \? needPlayableCopy : undefined\s*\}/.test(viewer),
    C5: runtime.includes('H12 换集窗口零转码入队（BUG-1049）')
      && runtime.includes('H13 回绕窗口零转码入队（BUG-1049）'),
  }
}

const src = {
  viewer: read(P.viewer),
  player: read(P.player),
  runtime: read(P.runtime),
}
let failed = 0
const out = checks(src)
for (const [name, ok] of Object.entries(out)) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failed++
}

const mutations = [
  ['restore-auto-call', { player: src.player + '\nonNeedPlayableCopy?.();\n' }, 'C1'],
  ['restore-unconditional-prop', { viewer: src.viewer.replace(
    /onNeedPlayableCopy=\{\s*cur\.mediaItemId != null && nativePlayable === false \? needPlayableCopy : undefined\s*\}/,
    'onNeedPlayableCopy={cur.mediaItemId != null ? needPlayableCopy : undefined}') }, 'C4'],
  ['drop-native-guard', { viewer: src.viewer.replace(
    'if (id == null || nativePlayable !== false) return',
    'if (id == null) return') }, 'C3'],
  ['drop-runtime-assert', { runtime: src.runtime.replace(
    /\['H1[23][^\n]*\n/g, '') }, 'C5'],
]
for (const [name, patch, mustRed] of mutations) {
  const r = checks({ ...src, ...patch })
  const ok = r[mustRed] === false
  console.log(`${ok ? 'PASS' : 'FAIL'} teeth:${name} ⇒ ${mustRed} 必红`)
  if (!ok) failed++
}

const total = Object.keys(out).length + mutations.length
console.log(`verify_bug1049_no_auto_transcode: ${total - failed}/${total}`)
process.exit(failed ? 1 : 0)
