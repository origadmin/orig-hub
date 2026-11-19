#!/usr/bin/env node
/**
 * BUG-1096 验收：启动闸门不得被 TG 会话链路阻塞。
 *
 * 静态契约（常态 6/6）：
 *   S1 useStore.init() 不再 await refreshTgState，TG 状态交给有界 probeTg；
 *   S2 getTgSession() 真请求有 AbortController + signal + clearTimeout；
 *   S3 超时映射走既有 tgFailureMessage 分类，不新增裸英文文案；
 *   S4 BootGate 仍 await init，但不直接引用 TG 状态刷新；
 *   S5 来源离线提示仍是「只影响重新缓存」的非致命通知（判 available，不判进程存活）；
 *   S6 设计决策档已落 BUG-1096 与 M1/M2/M3 台账。
 *
 * 反向证伪（--teeth）：五组内存变异分别装回旧实现，必须各自判红且 exit 1；
 * 任一变异仍全绿 ⇒ 本脚本自身失败（禁恒绿）。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const FILES = {
  store: 'tauri-shell/src/store/useStore.ts',
  tg: 'tauri-shell/src/api/tg.ts',
  boot: 'tauri-shell/src/shell/BootGate.tsx',
  sources: 'tauri-shell/src/lib/mediaSources.ts',
  library: 'tauri-shell/src/components/MediaLibraryPanel.tsx',
  doc: 'docs/design/decisions/boot-gate-tg-nonblocking-2026-11-20.md',
}
const read = (k) => fs.readFileSync(path.join(ROOT, FILES[k]), 'utf8')

function slice(text, startMark, endMark) {
  const a = text.indexOf(startMark)
  if (a < 0) return ''
  const b = text.indexOf(endMark, a + startMark.length)
  return b < 0 ? text.slice(a) : text.slice(a, b)
}

function checks(src) {
  const init = slice(src.store, 'init: async () => {', 'refresh: async () => {')
  const session = slice(src.tg, 'export function getTgSession()', '/** POST /api/tg/start')
  const boot = src.boot
  const out = {}
  out.S1 =
    !!init &&
    /get\(\)\.probeTg\(\)/.test(init) &&
    !/await\s+get\(\)\.refreshTgState\(\)/.test(init)
  out.S2 =
    /TG_SESSION_TIMEOUT_MS/.test(session) &&
    /new AbortController\(\)/.test(session) &&
    /setTimeout\(\(\)\s*=>\s*controller\.abort\(\)/.test(session) &&
    /signal:\s*controller\.signal/.test(session) &&
    /clearTimeout\(timer\)/.test(session)
  out.S3 = /tgFailureMessage\(0,\s*'',\s*'tg session timeout'\)/.test(session)
  out.S4 = /await init\(\)/.test(boot) && !/refreshTgState/.test(boot)
  out.S5 =
    /d\.available/.test(src.sources) &&
    /media\.sourceOfflineHint/.test(src.library) &&
    /tg-offline/.test(src.library)
  out.S6 =
    /BUG-1096/.test(src.doc) &&
    /\|\s*`M1`\s*\|/.test(src.doc) &&
    /\|\s*`M2`\s*\|/.test(src.doc) &&
    /\|\s*`M3`\s*\|/.test(src.doc)
  return out
}

function mutate(kind, src) {
  const m = { ...src }
  if (kind === 'T1') {
    m.store = m.store.replace(
      'get().probeTg()\n  },',
      'await get().refreshTgState()\n    get().probeTg()\n  },',
    )
  } else if (kind === 'T2') {
    m.tg = m.tg
      .replace('const controller = new AbortController()', 'const controller = null')
      .replace('{ signal: controller.signal }', '{}')
  } else if (kind === 'T3') {
    m.tg = m.tg.replace(
      "throw new Error(tgFailureMessage(0, '', 'tg session timeout'))",
      "throw new Error('The operation was aborted')",
    )
  } else if (kind === 'T4') {
    m.sources = m.sources.replace('return Boolean(d.available)', 'return true')
  } else if (kind === 'T5') {
    m.boot = m.boot.replace('await init()', 'init()')
  }
  return m
}

function main() {
  const src = Object.fromEntries(Object.keys(FILES).map((k) => [k, read(k)]))
  const base = checks(src)
  const failed = []
  for (const [k, v] of Object.entries(base)) {
    console.log(`${v ? 'ok  ' : 'FAIL'} S ${k}`)
    if (!v) failed.push(k)
  }

  const teeth = process.argv.includes('--teeth')
  if (teeth) {
    const cases = [
      ['T1', 'S1'], ['T2', 'S2'], ['T3', 'S3'], ['T4', 'S5'], ['T5', 'S4'],
    ]
    for (const [kind, expectRed] of cases) {
      const c = checks(mutate(kind, src))
      const red = c[expectRed] === false
      console.log(`${red ? 'ok  ' : 'FAIL'} ${kind} ${expectRed} 必须判红`)
      if (!red) failed.push(kind)
    }
  }

  if (failed.length) {
    console.error(`verify_bug1096_boot_gate_tg_timeout: FAIL (${failed.join(', ')})`)
    process.exit(1)
  }
  console.log(`verify_bug1096_boot_gate_tg_timeout: PASS (${Object.keys(base).length}/${Object.keys(base).length}${teeth ? ' + teeth 5/5' : ''})`)
}

main()
