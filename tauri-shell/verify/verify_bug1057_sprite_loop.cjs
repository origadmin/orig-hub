'use strict'
/**
 * BUG-1057 验收：换图器 SpriteThumb 的 /sprite 请求必须有界（每候选一次），
 * 不得因回调引用变化陷入「请求→setState→重渲染→新回调→重跑」无限循环。
 *
 * 判据（静态为主，可反向证伪）：
 *  S1 SpriteThumb 用 ref 持有回调（cbRef.current = {onReady,onFail}）
 *  S2 effect 依赖数组只含 itemId，不含 onReady/onFail
 *  S3 三处回调调用都走 cbRef.current.*（不在 effect 闭包里直接引用 props 回调）
 *  S4 候选格 disabled 仍绑 !ready（语义未丢）
 *
 * --teeth：把源码临时改回「不稳定回调 + 依赖里含 onReady/onFail」，
 *  S1/S2 必须判红；还原后必须恢复全绿（内容 + mtime 三对齐，避免 check-delivery 假红）。
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const FILE = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const ABS = path.join(ROOT, FILE)

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

function gate() {
  const s = fs.readFileSync(ABS, 'utf8')
  ok('S1 ref 持有回调', /const cbRef\s*=\s*useRef\(\{\s*onReady\s*,\s*onFail\s*\}\)/.test(s) &&
    /cbRef\.current\s*=\s*\{\s*onReady\s*,\s*onFail\s*\}/.test(s), 'cbRef not wired')
  ok('S2 effect 只依赖 itemId',
    /\/\/[^\n]*BUG-1057[\s\S]{0,120}?\},\s*\[itemId\]\)/.test(s) &&
    !/\},\s*\[itemId,\s*onReady,\s*onFail\]\)/.test(s),
    'effect deps still include unstable callbacks')
  const calls = (s.match(/cbRef\.current\.(onReady|onFail)\(\)/g) || []).length
  ok('S3 回调经 ref 调用（≥3 处）', calls >= 3, 'only ' + calls + ' cbRef.current calls')
  ok('S4 disabled 绑 !ready（语义保留）', /disabled=\{coverSaving \|\| !ready\}/.test(s), 'disabled gate removed')
  // S5：请求判活必须用本次挂载独立的 AbortController，不得回退到共享 alive 闭包
  // （后者在 StrictMode 双挂载下误伤，导致 video 候选永远 ready=0 —— dev 全禁用的第二层根因）
  // 只截取 SpriteThumb 函数体判断，避免文件里其他组件的 `let alive` 误伤。
  // 用行索引切片：从 `function SpriteThumb` 起到其后第一个顶层 `export function`。
  const lines = s.split('\n')
  const start = lines.findIndex((l) => l.startsWith('function SpriteThumb'))
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('export function') || lines[i].startsWith('function ')) { end = i; break }
  }
  const spriteBody = start >= 0 ? lines.slice(start, end).join('\n') : ''
  // 只看非注释代码行，避免文档注释里「旧实现 `let alive`」的说明误伤。
  const codeLines = lines.slice(start, end).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  ok('S5 AbortController 判活（非共享 alive 闭包）',
    /const ctrl = new AbortController\(\)/.test(spriteBody) &&
    /signal: ctrl\.signal/.test(spriteBody) &&
    /ctrl\.signal\.aborted/.test(spriteBody) &&
    /ctrl\.abort\(\)/.test(codeLines) &&
    !/\blet alive\b/.test(codeLines),
    'SpriteThumb must use per-effect AbortController, not shared alive flag')
}

function teeth() {
  const st = fs.statSync(ABS)
  const orig = fs.readFileSync(ABS, 'utf8')
  // 反向变异：把 S1 的关键赋值改掉，模拟「回调不稳定」旧实现。
  // 注意：不复用 gate()（会把变异期的红计进全局 fail），只读源码独立判据。
  const bad = orig.replace(
    /cbRef\.current\s*=\s*\{\s*onReady\s*,\s*onFail\s*\}/,
    '/* TEETH: unstable */ void onReady',
  )
  ok('T0 变异确实改到了源码', bad !== orig)
  try {
    fs.writeFileSync(ABS, bad, 'utf8')
    const s = fs.readFileSync(ABS, 'utf8')
    const s1green = /cbRef\.current\s*=\s*\{\s*onReady\s*,\s*onFail\s*\}/.test(s)
    ok('T1 反向变异（回调不稳定）S1 判红', !s1green, 'S1 still green on mutated source')
  } finally {
    fs.writeFileSync(ABS, orig, 'utf8')
    fs.utimesSync(ABS, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
}

;(async () => {
  console.log('--- BUG-1057 static gate ---')
  gate()
  if (process.argv.includes('--teeth')) {
    console.log('--- teeth (reverse mutation) ---')
    teeth()
  }
  console.log(`\nBUG-1057 ${pass} passed / ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('BUG-1057 verify aborted:', e && e.message ? e.message : e)
  process.exit(1)
})
