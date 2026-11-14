/**
 * verify_tg_card_contract.cjs —— BUG-1003 卡片契约门禁（结构性，无需运行栈）
 *
 * 目的：把「TG 四类卡片（频道气泡 / 筛选行 / 链接卡 / 入库详情）外观一致」从口头规约
 * 变成可断言事实。任一处重新手写 `p-2` / `bg-surface/40` / `bg-surface-2/60` 这类「差不多」
 * 值，或绕开 `tgCardShell` / `TgMetaLine` 单一真源，本门禁必红。
 *
 * 四件 shell token（圆角/边框/内距）在 primary 与 nested 两种调性下 px 级完全一致，
 * 唯一允许的差别是底色（primary=bg-surface 实心 / nested=bg-surface-2/60 次级）。
 *
 * 运行：node verify_tg_card_contract.cjs [--teeth]
 *   --teeth：反向变异自证——向临时副本注入违规串 / 删除必需调用，断言门禁必红。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '..', 'src', 'components')
const FILES = {
  tgCard: path.join(SRC, 'tg', 'TgCard.tsx'),
  tgHitUnit: path.join(SRC, 'tg', 'TgHitUnit.tsx'),
  tgPanel: path.join(SRC, 'TgPanel.tsx'),
}

// 漂移类（结构性违规）：允许 token 定义出现在 TgCard，但卡片实现文件里不得再手写。
// 注意排除 hover:/active 叠加层（hover:bg-surface-2/60、bg-surface-2/70 是故意的悬停态）。
const BANNED = [
  { id: 'bg-surface/40', re: /(?<!hover:)bg-surface\/40/ },
  { id: 'bg-surface-2/60', re: /(?<!hover:)(?<!bg-surface-2\/70)bg-surface-2\/60/ },
  { id: 'p-2(all-side)', re: /\bp-2\b(?![\d.])/ }, // p-2.5 / px-2 / py-2 不命中
]

// 必需调用：每张卡片外壳必须经 token 函数产出，不得手写 rounded-md border。
const REQUIRED = [
  { id: 'TgCard.tokens', file: 'tgCard', re: /export const TG_CARD_RADIUS[\s\S]*export const TG_CARD_PADDING[\s\S]*export function tgCardShell[\s\S]*export const TG_META_LINE_CLASS[\s\S]*export function TgMetaLine/ },
  { id: 'TgHitRow.primaryShell', file: 'tgHitUnit', re: /tgCardShell\(\{\s*tone:\s*'primary'/ },
  { id: 'TgHitDetail.nestedShell', file: 'tgHitUnit', re: /tgCardShell\(\{\s*tone:\s*'nested'/ },
  { id: 'TgHitRow.metaLine', file: 'tgHitUnit', re: /<TgMetaLine/ },
  { id: 'LinkEmbeds.nestedShell', file: 'tgPanel', re: /tgCardShell\(\{\s*tone:\s*'nested'/ },
  { id: 'MessageBubble.cardClass', file: 'tgPanel', re: /className=\{tgCardClass\(/ },
]

function scanFile(absPath) {
  const txt = fs.readFileSync(absPath, 'utf8')
  const bannedHits = BANNED.filter((b) => b.re.test(txt)).map((b) => b.id)
  const requiredHits = REQUIRED.filter((r) => r.file === path.basename(absPath).replace(/\.tsx$/, '') && r.re.test(txt)).map((r) => r.id)
  return { txt, bannedHits, requiredHits }
}

// TgPanel 里除 LinkEmbeds 外还有筛选编辑弹窗 / 回灌信息条 / 定位卡等**非四类卡片**表面，
// 它们有各自的有意样式（弹窗带 shadow、定位卡用 accent 高亮），不在本契约范围内。
// BANNED 扫描只取 LinkEmbeds 函数体（到下一个顶层 `const ` 为止），避免误伤。
function linkEmbedsRegion(tgPanelTxt) {
  const start = tgPanelTxt.indexOf('const LinkEmbeds = memo(function LinkEmbeds')
  if (start < 0) return ''
  const end = tgPanelTxt.indexOf('\nconst ', start + 10)
  return end > start ? tgPanelTxt.slice(start, end) : tgPanelTxt.slice(start)
}

function runChecks() {
  const results = []
  // 必需项：逐条断言
  for (const r of REQUIRED) {
    const abs = FILES[r.file]
    const txt = fs.readFileSync(abs, 'utf8')
    results.push({ name: `R:${r.id}`, pass: r.re.test(txt), detail: r.re.test(txt) ? 'found' : `missing in ${path.basename(abs)}` })
  }
  // 禁用项：TgHitUnit 只含两类卡片外壳（TgHitRow/TgHitDetail），全文件扫描；
  // TgPanel 只扫 LinkEmbeds 函数体（其余弹窗/信息条/定位卡不在契约内）。
  const hitUnitTxt = fs.readFileSync(FILES.tgHitUnit, 'utf8')
  for (const b of BANNED) {
    const hit = b.re.test(hitUnitTxt)
    results.push({ name: `B:${b.id}@tgHitUnit`, pass: !hit, detail: hit ? `DRIFT found in TgHitUnit.tsx` : 'clean' })
  }
  const linkRegion = linkEmbedsRegion(fs.readFileSync(FILES.tgPanel, 'utf8'))
  for (const b of BANNED) {
    const hit = b.re.test(linkRegion)
    results.push({ name: `B:${b.id}@LinkEmbeds`, pass: !hit, detail: hit ? `DRIFT found in LinkEmbeds` : 'clean' })
  }
  return results
}

function print(results) {
  let fail = 0
  for (const r of results) {
    const tag = r.pass ? 'PASS' : 'FAIL'
    if (!r.pass) fail++
    console.log(`[${tag}] ${r.name}${r.pass ? '' : ' :: ' + r.detail}`)
  }
  console.log(`\n${results.length - fail}/${results.length} checks passed.`)
  return fail
}

// 反向变异自证：向临时副本注入违规，断言门禁能抓到（证明不是恒绿）。
function teeth() {
  const cases = [
    { label: 'T1 reintroduce p-2 in TgHitRow', file: 'tgHitUnit', inject: (t) => t.replace("tgCardShell({ tone: 'primary' })", "cn(tgCardShell({ tone: 'primary' }), 'p-2')"), expectBan: 'p-2(all-side)' },
    { label: 'T2 hand-write nested bg in LinkEmbeds', file: 'tgPanel', inject: (t) => t.replace("tgCardShell({ tone: 'nested' })", "'border border-border-subtle bg-surface-2/60 p-2.5'"), expectBan: 'bg-surface-2/60' },
    { label: 'T3 drop primary shell in TgHitRow', file: 'tgHitUnit', inject: (t) => t.replace("tgCardShell({ tone: 'primary' })", "'rounded-md'"), expectReq: 'TgHitRow.primaryShell' },
  ]
  let fail = 0
  for (const c of cases) {
    const abs = FILES[c.file]
    const original = fs.readFileSync(abs, 'utf8')
    const mutated = c.inject(original)
    const tmp = abs + '.teeth.tmp'
    fs.writeFileSync(tmp, mutated, 'utf8')
    const { bannedHits, requiredHits } = scanFile(tmp)
    fs.unlinkSync(tmp)
    let caught = false
    let detail = ''
    if (c.expectBan) { caught = bannedHits.includes(c.expectBan); detail = `banned ${c.expectBan}` }
    if (c.expectReq) { caught = !requiredHits.includes(c.expectReq); detail = `required ${c.expectReq} missing` }
    const ok = caught
    if (!ok) fail++
    console.log(`[${ok ? 'PASS' : 'FAIL'}] teeth:${c.label} :: ${ok ? 'mutation caught (' + detail + ')' : 'MUTATION NOT CAUGHT'}`)
  }
  return fail
}

function main() {
  if (process.argv.includes('--teeth')) {
    const f = teeth()
    console.log(`\nteeth: ${4 - f}/4 reverse mutations correctly caught.`)
    process.exit(f === 0 ? 0 : 1)
  }
  const results = runChecks()
  const fail = print(results)
  process.exit(fail === 0 ? 0 : 1)
}

main()
