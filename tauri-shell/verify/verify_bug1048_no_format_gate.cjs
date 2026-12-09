#!/usr/bin/env node
'use strict'
/**
 * BUG-1048 静态契约：把「格式探测不得挡住切段」钉成机器可判事实。
 *
 * 动态证据由 verify_bug1042_preload_handoff.cjs（换集/回绕）与
 * accept_fast_switch_format_bug795.cjs（快速连切）负责；本脚本只锁结构性判据，
 * 并在内存里装回旧实现证明每条判据都有牙（不污染磁盘、不改 mtime）。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const P = {
  viewer: path.join(ROOT, 'tauri-shell/src/components/MediaViewer.tsx'),
  player: path.join(ROOT, 'tauri-shell/src/components/media/VideoPlayer.tsx'),
  api: path.join(ROOT, 'tauri-shell/src/api/media.ts'),
}
const read = (p) => fs.readFileSync(p, 'utf8')
/** 去注释，避免勘误说明里的旧字符串把判据自己判红。 */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

function checks(src) {
  const viewer = code(src.viewer)
  const player = code(src.player)
  const api = code(src.api)
  return {
    C1: !viewer.includes('viewer-stream-preparing')
      && !viewer.includes('!needsFormat || fmt !== undefined'),
    C2: viewer.includes('const fmt = fmtId != null ? peekItemFormat(fmtId) : void 0')
      || viewer.includes('const fmt = fmtId != null ? peekItemFormat(fmtId) : undefined'),
    C3: /return\s+targetNative\s*\?\s*preloadTarget\.src\s*:\s*\(preloadTarget\.streamSrc\s*\?\?\s*preloadTarget\.src\)/.test(viewer),
    // 切段选源不得受 format 探测门控；允许前置 copy 门（BUG-1075），但选源核心保持 streamFirst。
    C4: (() => {
      const line = player.split('\n').find((l) => l.includes('const desiredSlotSrc ='))
      return Boolean(line)
        && /streamFirst\s*&&\s*compatSrc\s*\?\s*compatSrc\s*:\s*src/.test(line)
        && !/formatPending|nativePlayable/.test(line)
    })(),
    C5: /const spinnerActive = isBuffering \|\| \(Boolean\(autoPlay\) && !hasStarted && !autoplayBlocked\)/.test(player)
      && /setShowBuffering\(true\), 300/.test(player),
    C6: player.includes('pendingRateSwitchRef.current = null'),
    C7: /const itemFormatCache = new Map<number, ItemFormat>\(\)/.test(api)
      && api.includes('export function peekItemFormat'),
  }
}

const src = { viewer: read(P.viewer), player: read(P.player), api: read(P.api) }
let failed = 0
const out = checks(src)
for (const [name, ok] of Object.entries(out)) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`)
  if (!ok) failed++
}

/** 反向证伪：装回旧实现，对应判据必须立即判红。 */
const mutations = [
  ['restore-format-gate', { viewer: src.viewer + '\nconst legacy = (!needsFormat || fmt !== undefined);\n<div data-testid="viewer-stream-preparing" />\n' }, 'C1'],
  ['restore-stream-first-preload', { viewer: src.viewer.replace(
    /return\s+targetNative\s*\?\s*preloadTarget\.src\s*:\s*\(preloadTarget\.streamSrc\s*\?\?\s*preloadTarget\.src\)/,
    'return preloadTarget.streamSrc ?? preloadTarget.src') }, 'C3'],
  ['format-gate-slot-src', { player: src.player.replace(
    "const desiredSlotSrc = copyUnavailable || copyPending ? '' : (streamFirst && compatSrc ? compatSrc : src)",
    "const desiredSlotSrc = formatPending ? '' : (streamFirst && compatSrc ? compatSrc : src)") }, 'C4'],
  ['restore-immediate-spinner', { player: src.player.replace(
    /const spinnerActive = isBuffering \|\| \(Boolean\(autoPlay\) && !hasStarted && !autoplayBlocked\)/,
    'const spinnerActive = isBuffering') }, 'C5'],
  ['drop-format-cache', { api: src.api.replace(/const itemFormatCache = new Map<number, ItemFormat>\(\)/, 'const itemFormatCache = null') }, 'C7'],
]
for (const [name, patch, mustRed] of mutations) {
  const r = checks({ ...src, ...patch })
  const ok = r[mustRed] === false
  console.log(`${ok ? 'PASS' : 'FAIL'} teeth:${name} ⇒ ${mustRed} 必红`)
  if (!ok) failed++
}

console.log(`verify_bug1048_no_format_gate: ${Object.keys(out).length + mutations.length - failed}/${Object.keys(out).length + mutations.length}`)
process.exit(failed ? 1 : 0)
