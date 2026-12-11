#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1358）：单视频移动集不得让用户误读为整集迁移。
 * S1 单源入口只传一个 itemId、批量入口按 pickedEp 主源；
 * S2 弹窗逐条列出将移动的具体来源；
 * S3 scope 徽标区分「仅此一个视频」/「N 集主源，不含备用源」；
 * S4 主源移动时明示「备用源继任」；
 * S5 主源移动时明示「原集挂图随迁」；
 * S6 中英 i18n 齐备。
 * 牙齿：删来源清单 / 删 scope / 删继任提示 / 删挂图提示 / 把单源入口换成整集 itemIds，必红且 exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log('PASS ' + name)
  } else {
    fail += 1
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''))
  }
}

const DETAIL = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const ZH = 'tauri-shell/src/i18n/locales/zh-CN.json'
const EN = 'tauri-shell/src/i18n/locales/en-US.json'
const src = read(DETAIL)
const zh = read(ZH)
const en = read(EN)

const checks = (s, z, e) => ({
  s1:
    /openMove\(\[cur\.itemId\]\)/.test(s) &&
    /openMove\(\[s\.itemId\]\)/.test(s) &&
    /openMove\(detail\.episodes\.filter\(\(e\) => pickedEp\.has\(e\.id\)\)\.map\(\(e\) => e\.itemId\)\)/.test(s),
  s2:
    /data-testid="series-move-source-list"/.test(s) &&
    /data-testid="series-move-source-item"/.test(s) &&
    /moveSourceLabels/.test(s),
  s3:
    /data-testid="series-move-scope"/.test(s) &&
    /media\.series\.moveSlotScopeSingle/.test(s) &&
    /media\.series\.moveSlotScopeBatch/.test(s) &&
    /moveScope/.test(s),
  s4:
    /data-testid="series-move-succession-hint"/.test(s) &&
    /altSources\.length > 0/.test(s) &&
    /media\.series\.moveSlotSuccessionHint/.test(s),
  s5:
    /data-testid="series-move-image-hint"/.test(s) &&
    /cur\.images/.test(s) &&
    /media\.series\.moveSlotImageHint/.test(s),
  s6:
    ['media.series.moveSlotScopeSingle', 'media.series.moveSlotScopeBatch',
      'media.series.moveSlotSuccessionHint', 'media.series.moveSlotImageHint',
      'media.series.moveSlotSourceLine'].every((k) => z.includes(`"${k}"`) && e.includes(`"${k}"`)),
})

const c = checks(src, zh, en)
ok('S1 单源入口只传一个 itemId，批量入口按 pickedEp 主源', c.s1)
ok('S2 弹窗逐条列出将移动的具体来源', c.s2)
ok('S3 scope 徽标区分单源与批量且声明不含备用源', c.s3)
ok('S4 主源移动明示备用源继任', c.s4)
ok('S5 主源移动明示原集挂图随迁', c.s5)
ok('S6 中英 i18n 齐备', c.s6)

if (process.argv.includes('--teeth')) {
  const cases = [
    ['删来源清单', src.replace('data-testid="series-move-source-list"', ''), 's2'],
    ['删 scope 徽标', src.replace('data-testid="series-move-scope"', ''), 's3'],
    ['删继任提示', src.replace('data-testid="series-move-succession-hint"', ''), 's4'],
    ['删挂图提示', src.replace('data-testid="series-move-image-hint"', ''), 's5'],
    ['单源入口换成整集 itemIds', src.replace('openMove([cur.itemId])', 'openMove(detail.episodes.map((e) => e.itemId))'), 's1'],
  ]
  for (const [name, mutant, key] of cases) {
    const next = checks(mutant, zh, en)
    ok('牙齿 ' + name, mutant !== src && !next[key], '改坏未让判据变红')
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
