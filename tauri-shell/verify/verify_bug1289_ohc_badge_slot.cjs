#!/usr/bin/env node
/**
 * BUG-1289 OHC 归属标固定状态位：可见形态 + 登记 + 属性 + 反向证伪。
 *
 * BUG-1208 的判据只查 testid / i18n key 存在，装回「已入 OHC 合集 · N」仍然 7/7 绿。
 * 本判据按 status-presentation.md §4.1 读**槽位文本**，不只数入口是否存在：
 * - 槽位必须先登记在 docs/standards/status-slots.json；
 * - 槽位可见文本恒为产品标 `OHC`，长文案与计数不得进入；
 * - 归属数量只落 data-ohc-count 属性，无归属不渲染；
 * - 禁止旁路摘要（状态搬家）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1289_ohc_badge_slot.cjs
 *   node tauri-shell/verify/verify_bug1289_ohc_badge_slot.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  sd: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  slots: 'docs/standards/status-slots.json',
}
const SLOT_TESTID = 'series-ohc-packed-badge'
const SLOT_TOKEN = `data-testid="${SLOT_TESTID}"`
const COUNT_TOKEN = 'data-ohc-count={ohcIds.size}'

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

/** 取槽位可见文本（只取 <span …> 与 </span> 之间的 children）。 */
function slotText(files) {
  const m = files[REL.sd].match(/data-testid="series-ohc-packed-badge"[\s\S]*?>([\s\S]*?)<\/span>/)
  return m ? m[1].trim() : null
}

const CHECKS = [
  {
    id: 'S1',
    name: '状态位先登记：status-slots.json 有 series-ohc-ownership 且渲染锚点一致',
    test: (f) => {
      let cfg
      try { cfg = JSON.parse(f[REL.slots]) } catch { return false }
      const s = (cfg.slots || []).find((x) => x.id === 'series-ohc-ownership')
      if (!s) return false
      return s.renderer === REL.sd
        && s.rendererSlotToken === SLOT_TOKEN
        && s.rendererIdsToken === COUNT_TOKEN
        && s.verifier === 'tauri-shell/verify/verify_bug1289_ohc_badge_slot.cjs'
        && f[REL.sd].includes(s.rendererSlotToken)
        && f[REL.sd].includes(s.rendererIdsToken)
    },
  },
  {
    id: 'S2',
    name: '槽位可见文本恒为产品标 OHC（长文案/计数不得进入 children）',
    test: (f) => slotText(f) === 'OHC',
  },
  {
    id: 'S3',
    name: '归属计数只在 data-ohc-count 属性，不泄漏到可见文本',
    test: (f) => {
      const txt = slotText(f)
      return f[REL.sd].includes(COUNT_TOKEN) && txt !== null && !/\{|ohcIds|\d/.test(txt)
    },
  },
  {
    id: 'S4',
    name: '说明句只留 tooltip，不占用槽位文本',
    test: (f) => /title=\{[^}]*media\.series\.packedInOhc[^}]*\}/.test(f[REL.sd]),
  },
  {
    id: 'S5',
    name: '无旁路摘要（同一状态不得状态搬家）',
    test: (f) => !f[REL.sd].includes('ohc-badge-bypass-summary'),
  },
  {
    id: 'S6',
    name: '无归属不渲染（零视觉回归）',
    test: (f) => /if \(ohcIds\.size === 0\) return null/.test(f[REL.sd]),
  },
  {
    id: 'S7',
    name: '判据读槽位文本与 id，而非只数存在',
    test: () => {
      const self = fs.readFileSync(__filename, 'utf8')
      return ['series-ohc-packed-badge', 'data-ohc-count', 'OHC'].every((t) => self.includes(t))
        && /slotText\(f\) === 'OHC'/.test(self)
    },
  },
]

/** 反向证伪：装回旧实现必须 FAIL + exit 1。 */
const MUTATIONS = [
  {
    name: 'T1 装回「已入 OHC 合集 · N」长文案',
    rel: REL.sd,
    from: '                  OHC\n',
    to: "                  {t('media.series.packedInOhc')} · {ohcIds.size}\n",
    mustRed: ['S2', 'S3'],
  },
  {
    name: 'T2 删状态位登记',
    rel: REL.slots,
    from: '"id": "series-ohc-ownership"',
    to: '"id": "series-ohc-ownership-retired"',
    mustRed: ['S1'],
  },
  {
    name: 'T3 把计数写进可见文本',
    rel: REL.sd,
    from: '                  OHC\n',
    to: '                  OHC · {ohcIds.size}\n',
    mustRed: ['S2', 'S3'],
  },
  {
    name: 'T4 加旁路摘要（状态搬家）',
    rel: REL.sd,
    from: '                  OHC\n',
    to: '                  OHC\n                  <span data-testid="ohc-badge-bypass-summary" />\n',
    mustRed: ['S5'],
  },
  {
    name: 'T5 删 data-ohc-count 属性',
    rel: REL.sd,
    from: 'data-ohc-count={ohcIds.size}',
    to: 'data-ohc-count-legacy={ohcIds.size}',
    mustRed: ['S1', 'S3'],
  },
]

function runChecks(files) {
  return CHECKS.filter((c) => !c.test(files)).map((c) => c.id)
}

function main() {
  const teeth = process.argv.includes('--teeth')
  const files = loadFiles()
  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    if (failed.length) { console.log('verify_bug1289_ohc_badge_slot: FAIL'); process.exit(1) }
    console.log('verify_bug1289_ohc_badge_slot: OK')
    return
  }
  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点不存在（teeth 假绿）`)
      bad++
      continue
    }
    const mutated = { ...files, [m.rel]: files[m.rel].replace(m.from, m.to) }
    const failed = runChecks(mutated)
    const caught = m.mustRed.every((id) => failed.includes(id))
    console.log(`${caught ? 'ok  ' : 'FAIL'} ${m.name} → 命中 ${failed.join(',') || '无'}`)
    if (!caught) bad++
  }
  console.log(`verify_bug1289_ohc_badge_slot --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1289_ohc_badge_slot --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1289_ohc_badge_slot --teeth: OK')
}

main()
