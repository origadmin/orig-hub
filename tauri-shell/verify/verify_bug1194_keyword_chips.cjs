#!/usr/bin/env node
'use strict'
/**
 * BUG-1194 / M3（2026-12-08）关键词 chip 判据。
 *
 * 裁定源：docs/design/decisions/tg-filter-precise-filter-evaluation-2026-11-26.md M3/V8
 *          docs/design/specs/feature-tg.md §9.5
 * 用户原话：「筛选: XXX 这里应该是XXX的输入框,相当于标签一样带X,后续可以+自定义文字,
 *   比如 第五集,YYY. 更精细化.」
 *
 * 契约：chip 初值=规则关键词；X 可删；可追加（逗号分隔多片）；多片 AND；
 *       只匹配 caption；可见计数/全选/提交都按 chip 后可见单元；旧常驻条不恢复。
 *
 * L1 纯函数：matchChips / chipContract / scopeContract（自测与牙齿共用）。
 * L2 静态：TgFilterPanel 结构 + 禁旧精确筛选条 + i18n 文案。
 * L3 反向：旧条、file_name 匹配、全选越界各自必红。
 * L5 真 DOM：chip 文本、删除 X、追加「第五集,YYY」、可见数收敛、旧控件零存在。
 *
 * Run: node tauri-shell/verify/verify_bug1194_keyword_chips.cjs [--static-only] [--self-test] [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.BUG1194_UI || 'http://127.0.0.1:5180/'
const STATIC_ONLY = process.argv.includes('--static-only')
const SELF_TEST = process.argv.includes('--self-test')
const TEETH = process.argv.includes('--teeth')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0, skipped = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name, why) => { skipped += 1; console.log('SKIP ' + name + ' — ' + why) }
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/* ---------- L1：口径函数 ---------- */
const fold = (s) => String(s ?? '').replace(/[A-Z]/g, (c) => c.toLowerCase())

/** 多 chip AND；每条 chip 只要在该单元任一成员的 caption 中出现即算命中。 */
function matchChips(chips, members) {
  const text = (members || []).map((m) => fold(m.caption)).join('\n')
  return chips.every((chip) => text.includes(fold(chip)))
}

const LEGACY = [
  'tg-filter-precise', 'tg-filter-precise-keyword', 'tg-filter-precise-episode',
  'tg-filter-precise-season-deferred', 'preciseKeyword', 'preciseEpisode',
  'filterUnitsByPrecise', 'tg.filterPrecise', 'tg.filterHiddenSelected',
  'tg-filter-hidden-selected',
]

function chipContract(src) {
  const must = [
    /keywordChips/, /setKeywordChips/, /chipMatchesUnit/, /chipFilteredUnits/,
    /data-testid="tg-filter-keyword-chip"/, /data-testid="tg-filter-chip-remove"/,
    /data-testid="tg-filter-chip-add"/, /data-testid="tg-filter-chip-input"/,
    /data-visible=\{visibleUnits\.length\}/,
  ]
  if (!must.every((r) => r.test(src))) return false
  if (LEGACY.some((s) => src.includes(s))) return false
  const m = src.match(/function chipMatchesUnit[\s\S]*?\n}\n/)
  if (!m) return false
  const body = m[0]
  return /\.caption/.test(body) && !/fileName|file_name/.test(body)
}

function scopeContract(src) {
  const toggle = src.match(/const toggleAll = useCallback\([\s\S]*?\n\s*\}, \[/)
  if (!toggle || !/chipFilteredUnits/.test(toggle[0])) return false
  const ingest = src.match(/const ingest = useCallback\([\s\S]*?\n\s*\}, \[/)
  return !!ingest && /chipFilteredUnits/.test(ingest[0])
}

function i18nContract(zh, en) {
  const z = JSON.parse(zh), e = JSON.parse(en)
  return typeof z['tg.filterKeywordChipAdd'] === 'string'
    && typeof z['tg.filterKeywordChipHint'] === 'string'
    && typeof e['tg.filterKeywordChipAdd'] === 'string'
    && typeof e['tg.filterKeywordChipHint'] === 'string'
}

/* ---------- L2 ---------- */
function staticGate() {
  const src = read('tauri-shell/src/components/TgFilterPanel.tsx')
  const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
  const en = read('tauri-shell/src/i18n/locales/en-US.json')
  const spec = read('docs/design/specs/feature-tg.md')
  const decision = read('docs/design/decisions/tg-filter-precise-filter-evaluation-2026-11-26.md')
  ok('S1 chip UI 与 caption-only 匹配函数齐备', chipContract(src))
  ok('S2 全选/提交只作用 chip 后可见单元', scopeContract(src))
  ok('S3 中英文案有 chip 入口', i18nContract(zh, en))
  ok('S4 规格 §9.5 与裁定 M3/V8 已落档',
    /### 9\.5 命中工作台：关键词 chip/.test(spec) && /\| `M3` \|/.test(decision) && /V8/.test(decision))
  ok('S5 旧精确筛选条零残留', !LEGACY.some((s) => src.includes(s)))
}

/* ---------- L3 反向证伪 ---------- */
function teeth() {
  const clean = [
    'const [keywordChips, setKeywordChips] = useState<string[]>([])',
    'function chipMatchesUnit(chips: string[], members: HitUnit["members"]) {',
    '  return chips.every((c) => members.some((m) => String(m.caption ?? "").includes(c)))',
    '}',
    'const chipFilteredUnits = units.filter((u) => chipMatchesUnit(keywordChips, u.members))',
    'data-testid="tg-filter-keyword-chip"',
    'data-testid="tg-filter-chip-remove"',
    'data-testid="tg-filter-chip-add"',
    'data-testid="tg-filter-chip-input"',
    'data-visible={visibleUnits.length}',
    'const toggleAll = useCallback(() => {',
    '  setSelected(new Set(chipFilteredUnits.filter((u) => !u.downloaded).map((u) => u.key)))',
    '}, [chipFilteredUnits])',
    'const ingest = useCallback(async () => {',
    '  const picked = chipFilteredUnits.filter((u) => selected.has(u.key))',
    '}, [chipFilteredUnits, selected])',
  ].join('\n')
  ok('T1 chipContract 吃干净夹具', chipContract(clean))
  ok('T2 scopeContract 吃干净夹具', scopeContract(clean))
  ok('T3 装回旧精确筛选条必红',
    !chipContract(clean + '\ndata-testid="tg-filter-precise"\nconst [preciseKeyword, setPreciseKeyword] = useState("")'))
  ok('T4 chip 匹配退回 file_name 必红', !chipContract(clean.replace(
    'members.some((m) => String(m.caption ?? "").includes(c))',
    'members.some((m) => String(m.caption ?? "").includes(c) || String(m.fileName ?? "").includes(c))',
  )))
  ok('T5 全选退回全部单元必红', !scopeContract(clean.replace(
    'chipFilteredUnits.filter((u) => !u.downloaded)',
    'units.filter((u) => !u.downloaded)',
  )))
  ok('T6 提交退回全部已选必红', !scopeContract(clean.replace(
    'const picked = chipFilteredUnits.filter((u) => selected.has(u.key))',
    'const picked = units.filter((u) => selected.has(u.key))',
  )))
}

/* ---------- 判据自身验牙 ---------- */
function selfTest() {
  const members = [
    { caption: '第五集 前篇', fileName: 'random.mp4' },
    { caption: '后篇 YYY', fileName: 'archive.mp4' },
  ]
  ok('ST1 多 chip AND 跨成员命中', matchChips(['第五集', '后篇'], members))
  ok('ST2 少一片必红', !matchChips(['第五集', '不存在'], members))
  ok('ST3 只命中文件名必红', !matchChips(['random.mp4'], members))
  ok('ST4 空 chip 列表放行全部', matchChips([], members))
  ok('ST5 ASCII 折叠与 SQLite LIKE 同语义', matchChips(['yyy'], members) && matchChips(['YYY'], members))
  ok('ST6 文案缺键必红', !i18nContract('{}', '{ "tg.filterKeywordChipAdd": "+" }'))
}

/* ---------- L5 真 DOM ---------- */
async function domGate() {
  if (STATIC_ONLY) { skip('L5 真 DOM', '--static-only'); return }
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const { requireOrSkip } = require(path.join(ROOT, 'tauri-shell/verify/lib/preflight.cjs'))
  const pf = await requireOrSkip(['http://127.0.0.1:29786/', 'http://127.0.0.1:29787/'], { env: 'dev-backend' })
  if (!pf.reachable) { skip('L5 真 DOM', 'dev backend 不可达（BUG-1182 前置契约）'); return }
  const browser = await cdp.launch({ viewport: { width: 1400, height: 950 } })
  try {
    const page = await browser.newPage()
    await page.goto(UI, { timeout: 60000, waitForRoot: false })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    const ruleLabel = await page.evaluate(() =>
      document.querySelector('[data-testid="tg-filter-row-label"]')?.textContent?.trim() || '')
    await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="tg-filter-row"]')?.querySelector('button')
      btn?.scrollIntoView({ block: 'nearest' })
      btn?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-panel"]'), { timeout: 30000 })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
      { timeout: 30000 },
    )
    const snap = () => page.evaluate(() => {
      const panel = document.querySelector('[data-testid="tg-filter-panel"]')
      const chips = Array.from(panel.querySelectorAll('[data-testid="tg-filter-keyword-chip"]'))
      const count = panel.querySelector('[data-testid="tg-filter-hit-count"]')
      return {
        chips: chips.map((c) => c.textContent.replace(/×/g, '').trim()),
        hasRemove: chips.every((c) => !!c.querySelector('[data-testid="tg-filter-chip-remove"]')),
        rows: panel.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
        visible: Number(count?.getAttribute('data-visible') || -1),
        total: Number(count?.getAttribute('data-total') || -1),
        legacy: panel.querySelectorAll('[data-testid="tg-filter-precise"], [data-testid="tg-filter-precise-keyword"], [data-testid="tg-filter-precise-episode"]').length,
      }
    })
    const before = await snap()
    ok('R0 规则关键词成为 chip', before.chips.length === 1 && ruleLabel.length > 0 && before.chips[0] === ruleLabel,
      `label=${ruleLabel}, chips=${JSON.stringify(before.chips)}`)
    ok('R1 每片都有 X 删除', before.chips.length > 0 && before.hasRemove, JSON.stringify(before))
    ok('R2 无旧常驻精确筛选条', before.legacy === 0)
    ok('R3 可见计数与已加载行数同源', before.visible === before.rows && before.total >= before.visible,
      JSON.stringify(before))

    // 删除初始 chip：列表只应放宽，不得变窄。
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-chip-remove"]')?.click())
    await sleep(500)
    const removed = await snap()
    ok('R4 X 删除后 chip 为空且列表放宽', removed.chips.length === 0 && removed.visible >= before.visible,
      JSON.stringify(removed))

    // 追加「第五集,YYY」：一次输入应拆成两个 chip。
    // 旧实现没有追加入口时按 SKIP 处理，避免用超时噪声盖住 R0 的真实红。
    const hasAdd = await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-chip-add"]'))
    let added = removed
    if (!hasAdd) {
      skip('R5/R6/R7 chip 追加', '旧实现无 chip 追加入口')
    } else {
      await page.evaluate(() => document.querySelector('[data-testid="tg-filter-chip-add"]')?.click())
      await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-chip-input"]'), { timeout: 5000 })
      await page.evaluate(() => {
        const input = document.querySelector('[data-testid="tg-filter-chip-input"]')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, '第五集,YYY')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.focus()
      })
      await page.pressKey('Enter')
      await sleep(600)
      added = await snap()
      ok('R5 逗号分隔一次输入拆成两片', added.chips.length === 2 && added.chips.includes('第五集') && added.chips.includes('YYY'),
        JSON.stringify(added.chips))
      ok('R6 追加后可见集收敛且计数一致', added.visible <= removed.visible && added.visible === added.rows,
        JSON.stringify(added))
      ok('R7 追加后每片仍可删', added.hasRemove)
    }

    const out = path.join(ROOT, 'verify_shots', 'bug1194-keyword-chips')
    fs.mkdirSync(out, { recursive: true })
    await page.screenshot(path.join(out, 'chips.png'))
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, skipped, before, removed, added,
    }, null, 2))
  } finally {
    await browser.close()
  }
}

async function main() {
  if (SELF_TEST) selfTest()
  else { staticGate(); if (TEETH) teeth() }
  if (!SELF_TEST) await domGate()
  console.log(`\nRESULT ${pass}/${pass + fail} PASS${skipped ? `, ${skipped} SKIP` : ''}`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
