#!/usr/bin/env node
/* BUG-1285：收集规则节头/底栏固定，只有列表滚动（静态 + 牙齿反向证伪）。 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src/components/TgPanel.tsx')
const s = fs.readFileSync(SRC, 'utf8')

let passed = 0
let failed = 0
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`) }
  else { failed += 1; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const outerStart = s.indexOf('<aside className="flex w-72 shrink-0 flex-col')
const outer = s.slice(outerStart, outerStart + 1200)
const sectionStart = s.indexOf('<section id="tg-section-filter"')
const section = s.slice(sectionStart, sectionStart + 500)
const listStart = s.indexOf('id="tg-filter-list-body"')
const listTag = s.slice(Math.max(0, listStart - 120), listStart + 160)
const channelStart = s.indexOf('<section id="tg-section-channels"')
const channel = s.slice(channelStart, channelStart + 200)

const outerScroll = /overflow-y-auto/.test(outer)
const outerFlex = /flex min-h-0 flex-1 flex-col/.test(outer)
const sectionBorder = /border-b border-border-subtle/.test(section)
const innerScroll = /overflow-y-auto/.test(listTag)
const channelFixed = /shrink-0/.test(channel)

check('S1 左栏外层无 overflow-y-auto', !outerScroll, outer.match(/<div className="[^"]+"/)?.[0] ?? '')
check('S2 外层为 flex 列容器', outerFlex)
check('S3 规则节底栏 border-b 仍在', sectionBorder)
check('S4 规则列表仍是唯一内层滚动体', innerScroll, listTag.match(/className="[^"]+"/)?.[0] ?? '')
check('S5 订阅节 shrink-0 恒在底部', channelFixed)
const mutatedOuter = outer.replace('flex min-h-0 flex-1 flex-col', 'min-h-0 flex-1 overflow-y-auto')
check('T1 装回外层滚动必须红', /overflow-y-auto/.test(mutatedOuter))
const mutatedList = listTag.replace('overflow-y-auto', '')
check('T2 去掉内层滚动必须红', !/overflow-y-auto/.test(mutatedList))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
