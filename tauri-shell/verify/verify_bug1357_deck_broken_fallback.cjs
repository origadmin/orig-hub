#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1357）：本集图组坏图必须有兜底占位 + 摘除入口。
 * S1–S4 静态锚：onError 切占位、占位不再开灯箱、移除按钮调用 onRemove、
 *              SeriesDetail 把 detachImage 接到每张挂图；
 * 牙齿：删 onError / 删占位 testid / 删移除按钮 / 断 detachImage 接线，必红。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const DECK = 'tauri-shell/src/components/media/Deck.tsx'
const DETAIL = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const deck = read(DECK)
const detail = read(DETAIL)

const checks = (d, s) => ({
  s1: /onError=\{\(\) => setFailed\(true\)\}/.test(d) && /const \[failed, setFailed\]/.test(d),
  s2: /data-testid="episode-deck-broken"/.test(d) && /图片不可用/.test(d),
  s3: /data-testid="episode-deck-remove"/.test(d)
    && /props\.onRemove\?\.\(\)/.test(d)
    && /onClick=\{\(e\) => e\.stopPropagation\(\)\}/.test(d),
  s4: /onRemove:\s*\(\) => detachImage\(cur\.id, img\.itemId\)/.test(s)
    && /removeLabel: t\('media\.episode\.deckRemoveBroken'\)/.test(s),
})
const c = checks(deck, detail)
ok('S1 img onError 切到失败态', c.s1)
ok('S2 中性占位替代浏览器碎图', c.s2)
ok('S3 占位带摘除按钮且不误开灯箱', c.s3)
ok('S4 图组每张挂图接上 detachImage', c.s4)

if (process.argv.includes('--teeth')) {
  const cases = [
    ['删 onError', () => checks(deck.replace('onError={() => setFailed(true)}', ''), detail), 's1'],
    ['删占位 testid', () => checks(deck.replace('data-testid="episode-deck-broken"', ''), detail), 's2'],
    ['删摘除按钮', () => checks(deck.replace('data-testid="episode-deck-remove"', ''), detail), 's3'],
    ['断开 detachImage 接线', () => checks(deck, detail.replace('onRemove: () => detachImage(cur.id, img.itemId),', '')), 's4'],
  ]
  for (const [name, run, key] of cases) {
    const next = run()
    ok('牙齿 ' + name, !next[key], '改坏未让判据变红')
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
