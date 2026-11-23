#!/usr/bin/env node
'use strict'
/**
 * BUG-1137 / 1138 / 1140 静态 conformance（前端共通渲染器）。
 *
 * 锁住本轮三项修复，防止回退：
 *   S1 BUG-1137 插件页签统一走 TabRow 原语（零手写 button 页签）；
 *   S2 BUG-1140 card 布局启用无限滚动（IntersectionObserver + append + 哨兵）；
 *   S3 BUG-1140 追加模式 hasMore 不靠累积行数误判；
 *   S4 BUG-1135 标题唯一落工具栏（无 plugin-page-title / 工具栏有 page-title）。
 *   S5 BUG-1141 哨兵在真正滚动的 grid 内部（不是外壳末尾的死观察点）；
 *   S6 BUG-1141 卡片封面用显式高度，不把可见性全押在 aspect-ratio 上。
 *
 * 反向证伪：--self-test 用变异串喂给每条判据，必须判红。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const PAGE = path.join(ROOT, 'tauri-shell/src/shell/PluginPage.tsx')
const RENDERER = path.join(ROOT, 'tauri-shell/src/shell/TemplateRenderer.tsx')
const CTX = path.join(ROOT, 'tauri-shell/src/shell/ContextBar.tsx')

const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

// 每条判据 = (src) => pass。src = { page, renderer, ctx }
const RULES = {
  'S1 TAB 统一 TabRow 原语': (s) => /<TabRow\b/.test(s.page) && /plugin-page-tab-\$\{p\.id\}/.test(s.page),
  'S1b TAB 无手写 button 页签': (s) => !/<button[\s\S]{0,160}plugin-page-tab/.test(s.page),
  'S2 无限滚动观察者': (s) => /IntersectionObserver/.test(s.renderer) && /plugin-infinite-sentinel/.test(s.renderer) && /infiniteScroll/.test(s.renderer),
  'S2b 追加模式 load(append)': (s) => /load\(page,\s*append\)/.test(s.renderer) && /merged\.items\s*=\s*\[\.\.\.prevItems/.test(s.renderer),
  'S3 hasMore 追加不误判': (s) => /infiniteScroll\s*\?\s*false\s*:\s*rows\.length/.test(s.renderer),
  'S4 标题归位': (s) => !/data-testid="plugin-page-title"/.test(s.renderer) && /data-testid="page-title"/.test(s.ctx),
  'S5 哨兵在滚动容器内部': (s) => {
    const refs = (s.renderer.match(/ref=\{sentinelRef\}/g) || []).length
    return refs === 1
      && /sentinel=\{infiniteSentinel\}/.test(s.renderer)
      && /\n\s*\{sentinel\}\s*\n\s*<\/div>/.test(s.renderer)
      && /gridColumn:\s*'1 \/ -1'/.test(s.renderer)
  },
  'S6 封面显式高度': (s) => /className="relative h-\[220px\][^"]*h-\[260px\]"/.test(s.renderer),
  'S7 网格行按内容取高': (s) => /gridAutoRows:\s*'max-content'/.test(s.renderer),
}

function liveSrc() {
  return {
    page: stripComments(read(PAGE)),
    renderer: stripComments(read(RENDERER)),
    ctx: stripComments(read(CTX)),
  }
}

function selfTest() {
  const src = liveSrc()
  let ok = true
  // 每个变异必须让对应判据从 pass 变 fail。
  const mutants = [
    ['S1 TAB 统一 TabRow 原语', 'page', (x) => x.replace(/<TabRow\b/, '<NotTabRow')],
    ['S2 无限滚动观察者', 'renderer', (x) => x.replace(/IntersectionObserver/g, 'NoObserver')],
    ['S2b 追加模式 load(append)', 'renderer', (x) => x.replace(/merged\.items\s*=\s*\[\.\.\.prevItems[^\]]*\]/, 'merged.items = nextItems')],
    ['S3 hasMore 追加不误判', 'renderer', (x) => x.replace(/infiniteScroll\s*\?\s*false\s*:\s*rows\.length/, 'rows.length')],
    ['S4 标题归位', 'renderer', (x) => x + '\nconst x = <h2 data-testid="plugin-page-title">back</h2>'],
    ['S5 哨兵在滚动容器内部', 'renderer', (x) => x.replace(/\n\s*\{sentinel\}\s*\n\s*<\/div>/, '\n    </div>')],
    ['S6 封面显式高度', 'renderer', (x) => x.replace('relative h-[220px]', 'relative aspect-[3/4]')],
    ['S7 网格行按内容取高', 'renderer', (x) => x.replace("gridAutoRows: 'max-content'", "gridAutoRows: 'auto'")],
  ]
  for (const [rule, field, mutate] of mutants) {
    const before = RULES[rule](src)
    const after = RULES[rule]({ ...src, [field]: mutate(src[field]) })
    const pass = before && !after
    console.log(`${pass ? 'PASS' : 'FAIL'}  self-test ${rule} 判红`)
    ok = ok && pass
  }
  return ok
}

if (process.argv.includes('--self-test')) process.exit(selfTest() ? 0 : 1)

const src = liveSrc()
let failed = 0
for (const [id, rule] of Object.entries(RULES)) {
  const pass = rule(src)
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}`)
  if (!pass) failed++
}
console.log(`verify_bug1137_1138_1140: ${failed === 0 ? 'OK' : 'FAIL'} (${Object.keys(RULES).length - failed}/${Object.keys(RULES).length})`)
process.exit(failed ? 1 : 0)
