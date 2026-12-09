#!/usr/bin/env node
/**
 * BUG-1333：TG 订阅/频道搜索框视觉高度过小（截图「频道 ww」）。
 * 根因：TgPanel:4446 的 ClearableInput 未套用 TOOLBAR_FIELD_HEIGHT（h-8=32px），
 * 内层 Input h-full 在父容器无固定高度时塌成 text-xs 行高（~20px）。
 * TgGlobalSearch 同组件已显式传 h-8 ⇒ 但订阅框漏传。
 *
 * 判据（静态 + 反向变异）：
 *   S1 订阅搜索框容器引用 TOOLBAR_FIELD_HEIGHT 常量
 *   S2 高度常量仍为 h-8（32px，BUG-1189 统一 token）
 *   S3 不破坏 verify_bug1312（范围标签与搜索框同一行）——该行结构仍在
 *   ST 反向变异：去掉高度传参必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const TGPANEL = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
const CLEAR = path.join(ROOT, 'tauri-shell', 'src', 'components', 'ui', 'clearable-input.tsx')

let pass = 0
const fails = []
const ok = (n, c, d) => { if (c) { pass++; console.log(`  PASS ${n}`) } else { fails.push(n); console.log(`  FAIL ${n}${d ? ' :: ' + d : ''}`) } }
function strip(s) { return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1') }

/** 取订阅搜索框那段（tg-group-search-clear 附近的 ClearableInput） */
function subscriptionBlock(src) {
  const c = strip(src)
  const i = c.indexOf('tg-group-search-clear')
  if (i < 0) return ''
  const start = c.lastIndexOf('<ClearableInput', i)
  return c.slice(start, i + 400)
}
function judge(tgp, clear) {
  const b = subscriptionBlock(tgp)
  return {
    s1: /TOOLBAR_FIELD_HEIGHT/.test(b) && /h-8|FIELD_HEIGHT/.test(b),
    s2: /TOOLBAR_FIELD_HEIGHT\s*=\s*['"]h-8['"]/.test(strip(clear)),
    s3: /tg-group-search-scope/.test(tgp) && /tg-group-search-clear/.test(tgp),
  }
}
function staticGates() {
  console.log('\n[S] 静态契约')
  const j = judge(fs.readFileSync(TGPANEL, 'utf8'), fs.readFileSync(CLEAR, 'utf8'))
  ok('S1 订阅搜索框容器引用 TOOLBAR_FIELD_HEIGHT', j.s1)
  ok('S2 高度常量为 h-8（32px）', j.s2)
  ok('S3 范围标签与搜索框仍同一行（BUG-1312 不回退）', j.s3)
}
function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const goodTg = `<ClearableInput value={search} clearTestid="tg-group-search-clear" containerClassName={\`relative flex \${TOOLBAR_FIELD_HEIGHT} min-w-0 flex-1\`} />`
  const goodClear = `export const TOOLBAR_FIELD_HEIGHT = 'h-8'`
  ok('ST0 正确实现为真', judge(goodTg, goodClear).s1)
  ok('ST1 去掉高度传参必红', !judge(goodTg.replace(/\$\{TOOLBAR_FIELD_HEIGHT\}\s*/, ''), goodClear).s1)
  ok('ST2 高度常量改 h-6 必红', !judge(goodTg, goodClear.replace('h-8', 'h-6')).s2)
}
function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
