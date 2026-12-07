#!/usr/bin/env node
/* BUG-1284：命中卡唯一外框 + 新增态单槽位底纹判据（静态 + 牙齿反向证伪）。 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
const CARD = path.join(ROOT, 'src/components/tg/TgCard.tsx')
const panel = fs.readFileSync(PANEL, 'utf8')
const card = fs.readFileSync(CARD, 'utf8')

let passed = 0
let failed = 0
function check(name, cond, extra = '') {
  if (cond) {
    passed += 1
    console.log(`PASS ${name}${extra ? ' :: ' + extra : ''}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`)
  }
}

function hitsTagOf(s) {
  const i = s.indexOf('data-testid="tg-filter-hits"')
  return i < 0 ? '' : s.slice(Math.max(0, i - 160), i + 100)
}
function wrapperOf(s) {
  const i = s.indexOf('data-new-hit=')
  return i < 0 ? '' : s.slice(i, i + 1600)
}
const gapOk = (s) => /space-y-1/.test(hitsTagOf(s))
const noRingOk = (s) => !/ring-1|ring-accent|ring-amber/.test(wrapperOf(s))
const bgOk = (s) =>
  /isNew \? 'bg-accent\/5'/.test(wrapperOf(s)) &&
  /bg-amber-500\/5/.test(wrapperOf(s))

check('S1 命中列表有 4px 卡间距', gapOk(panel), hitsTagOf(panel).match(/className="[^"]+"/)?.[0] ?? '')
check('S2 单元外壳无 ring（单外框来源）', noRingOk(panel))
check('S3 新命中底纹在唯一槽位', bgOk(panel))
check('S4 data-new-hit / data-new-since-visit 保留供机器读', /data-new-hit=/.test(panel) && /data-new-since-visit=/.test(panel))
check('S5 内层统一卡片仍提供唯一 border', /border border-border-subtle/.test(card))
check('S6 外层不再按命中新旧切换外壳色', !/checked \? 'bg-accent\/5'[\s\S]{0,200}ring/.test(wrapperOf(panel)))

check('T1 装回无间距必须红', !gapOk(panel.replace('space-y-1 ', '')))
check('T2 装回 ring 必须红', !noRingOk(panel.replace("'bg-accent/5' : null,", "'ring-1 ring-accent/50' : null,")))
check('T3 去掉底纹必须红', !bgOk(panel.replace("'bg-accent/5' : null,", "'bg-transparent' : null,").replace("'bg-amber-500/5' : null,", "'bg-transparent' : null,")))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
