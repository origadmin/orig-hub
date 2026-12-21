'use strict'
/**
 * BUG-1391：TG 过滤后统计口径同源判据（2026-12-22）。
 *
 * 常态：L1 纯函数行为 + L2 组件接线 + L3 规格契约 + L4 反向 teeth。
 * 纯函数 `resolveFilterCounts` 是统计读数唯一真源：剧集条 count / 工具行
 * data-visible·data-total / 空态原因都从它派生，不再各读过滤前 units。
 *
 * --teeth：把任一读数改回过滤前 units 派生，必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const COUNTS = path.join(ROOT, 'src/domains/tg/filterCounts.ts')
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
const SPEC = path.join(REPO, 'docs/design/specs/feature-tg.md')
const CONTRACT = path.join(REPO, 'docs/standards/feature-contract/examples/tg-filter.contract.json')
const ZH = path.join(ROOT, 'src/i18n/locales/zh-CN.json')

function read(file, override) {
  if (typeof override === 'string') return override
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function loadTs(file, source, extraModules = {}) {
  const ts = require(path.join(ROOT, 'node_modules/typescript'))
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const mod = { exports: {} }
  const localRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(extraModules, id)) return extraModules[id]
    return require(id)
  }
  new Function('module', 'exports', 'require', js)(mod, mod.exports, localRequire)
  return mod.exports
}

function loadFilterMedia() {
  const file = path.join(ROOT, 'src/domains/tg/filterMedia.ts')
  const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  return loadTs(file, src)
}

function assert(cond, message, fails) {
  if (!cond) fails.push(message)
}

/** 截图同款夹具：15 单元，13 video / 2 noVideo，2 全下载；S1E3 有 2 个单元。 */
function screenshotFixture() {
  const units = []
  for (let i = 1; i <= 13; i += 1) {
    const downloaded = i <= 2 // 2 个全下载
    units.push({
      key: `u${i}`,
      slots: ['1:1'],
      members: [{ type: 'video', channelId: 485, messageId: i, downloaded }],
    })
  }
  // S1E3 的 2 个单元：1 个 video（1:3 槽）+ 1 个 noVideo（1:3 槽）
  units.push({ key: 'e3a', slots: ['1:3'], members: [{ type: 'video', channelId: 485, messageId: 90, downloaded: false }] })
  units.push({ key: 'e3b', slots: ['1:3'], members: [{ type: 'photo', channelId: 485, messageId: 91, downloaded: false }] })
  return units
}

function check(overrides = {}) {
  const fails = []
  const countsSrc = read(COUNTS, overrides.counts)
  const panelSrc = read(PANEL, overrides.panel)
  const specSrc = read(SPEC, overrides.spec)
  const contractSrc = read(CONTRACT, overrides.contract)
  const zhSrc = read(ZH, overrides.zh)

  // L1: 纯函数必须存在且行为正确
  let counts = null
  try {
    counts = loadTs(COUNTS, countsSrc, { './filterMedia': loadFilterMedia() })
  } catch (e) {
    fails.push(`L1 filterCounts 不可加载: ${e.message}`)
  }
  if (counts && typeof counts.resolveFilterCounts !== 'function') {
    fails.push('L1 filterCounts 缺 resolveFilterCounts')
  }
  if (counts && typeof counts.resolveFilterCounts === 'function') {
    const units = screenshotFixture()
    // 默认（showNoMediaUnits=false）：noVideo 单元 e3b 退出可见集与统计基准集。
    const base = counts.resolveFilterCounts({ units, episodeChip: null, showNoMediaUnits: false })
    assert(base.visible === 14, `L1 默认可见应为 14（13 video + e3a），实为 ${base.visible}`, fails)
    assert(base.scope === 14, `L1 统计基准集应为 14，实为 ${base.scope}`, fails)
    assert(base.emptyReason === null, `L1 非空态 reason 应为 null，实为 ${base.emptyReason}`, fails)
    // 剧集条计数必须来自统计基准集，不含 noVideo 单元 e3b：槽 1:3 应只有 1 个。
    const e3 = base.episodeCounts.find((x) => x.key === '1:3')
    assert(!!e3 && e3.count === 1, `L1 剧集条 1:3 应为 1（不含 noVideo），实为 ${JSON.stringify(e3)}`, fails)
    const e1 = base.episodeCounts.find((x) => x.key === '1:1')
    assert(!!e1 && e1.count === 13, `L1 剧集条 1:1 应为 13，实为 ${JSON.stringify(e1)}`, fails)
    // BUG-1387 二次 NG（2026-12-21 用户截图）：槽键必须按 season/episode 数值序，
    // 不得用字符串 localeCompare（否则 1:10 排到 1:2 前、1:9 排最后）。
    const sortUnits = [
      ...[1, 2, 9, 10, 11, 12, 13, 14, 15].map((n) => ({
        key: `u${n}`, slots: [`1:${n}`], members: [{ type: 'video', downloaded: false }],
      })),
    ]
    const sorted = counts.resolveFilterCounts({ units: sortUnits, episodeChip: null, showNoMediaUnits: false })
    const gotOrder = sorted.episodeCounts.map((x) => x.key).join(',')
    const wantOrder = ['1:1', '1:2', '1:9', '1:10', '1:11', '1:12', '1:13', '1:14', '1:15'].join(',')
    assert(gotOrder === wantOrder, `L1 剧集槽必须按数值序（1:2 在 1:10 前），实为 ${gotOrder}`, fails)
    // 选中 1:3 后：可见行数必须等于剧集条承诺的 1，不能是 0。
    const picked = counts.resolveFilterCounts({ units, episodeChip: '1:3', showNoMediaUnits: false })
    assert(picked.visible === 1, `L1 选中 1:3 后可见应为 1，实为 ${picked.visible}`, fails)
    assert(picked.visible === e3.count, `L1 选中槽可见数必须等于剧集条 count：${picked.visible} vs ${e3.count}`, fails)
    // 显式查看无媒体：scope 与 1:3 计数都 +1，可见 +1。
    const shown = counts.resolveFilterCounts({ units, episodeChip: null, showNoMediaUnits: true })
    assert(shown.scope === 15, `L1 显式查看后 scope 应为 15，实为 ${shown.scope}`, fails)
    const e3Shown = shown.episodeCounts.find((x) => x.key === '1:3')
    assert(!!e3Shown && e3Shown.count === 2, `L1 显式查看后 1:3 应为 2，实为 ${JSON.stringify(e3Shown)}`, fails)
    // 空态原因必须按真实过滤状态分支，不得把「全下载」当万能理由。
    const chipEmpty = counts.resolveFilterCounts({ units, episodeChip: '1:9', showNoMediaUnits: false })
    assert(chipEmpty.emptyReason === 'filtered_empty', `L1 季集筛空应 filtered_empty，实为 ${chipEmpty.emptyReason}`, fails)
    const allDownloaded = counts.resolveFilterCounts({ units: units.slice(0, 2), episodeChip: null, showNoMediaUnits: false, onlyMissing: true })
    assert(allDownloaded.emptyReason === 'all_present', `L1 全下载应 all_present，实为 ${allDownloaded.emptyReason}`, fails)
    const noHits = counts.resolveFilterCounts({ units: [], episodeChip: null, showNoMediaUnits: false })
    assert(noHits.emptyReason === 'no_hits', `L1 无命中应 no_hits，实为 ${noHits.emptyReason}`, fails)
  }

  // L2: 组件接线——三处读数必须走 resolveFilterCounts，不得直读过滤前 units。
  assert(panelSrc.includes('resolveFilterCounts'), 'L2 组件未接 resolveFilterCounts', fails)
  assert(/data-visible=\{visibleUnits\.length\}/.test(panelSrc), 'L2 data-visible 未同源 visibleUnits', fails)
  // visibleUnits 与 filterCounts.visible 必须同链：组件把 filterCounts 结果用于计数分母与空态。
  assert(/filterCounts\.scope - filterCounts\.visible/.test(panelSrc), 'L2 hiddenByMissing 未同源 filterCounts', fails)
  assert(!/data-total=\{units\.length\}/.test(panelSrc), 'L2 data-total 仍直读过滤前 units.length', fails)
  assert(/data-total=\{filterCounts\.scope\}/.test(panelSrc), 'L2 data-total 未同源统计基准集', fails)
  assert(!/t\('tg\.filterAllPresent',\s*\{\s*n\s*:\s*units\.length/.test(panelSrc), 'L2 空态仍直读 units.length', fails)
  assert(panelSrc.includes("emptyReason === 'filtered_empty'"), 'L2 空态未按 filtered_empty 分支', fails)
  assert(panelSrc.includes("t('tg.filterFilteredEmpty'"), 'L2 空态未接 filterFilteredEmpty 文案', fails)
  // 剧集条必须从统计基准集派生，不得再 for-of units。
  assert(!/for \(const u of units\)[\s\S]{0,240}episodeSlotsOfUnit/.test(panelSrc), 'L2 剧集条仍从过滤前 units 派生', fails)
  assert(panelSrc.includes('filterCounts.episodeCounts.map'), 'L2 剧集条未从 filterCounts.episodeCounts 派生', fails)

  // L3: 规格与契约同步
  assert(specSrc.includes('countSource') || specSrc.includes('统计基准集'), 'L3 规格未写统计基准集', fails)
  let contract = null
  try {
    contract = JSON.parse(contractSrc)
  } catch (e) {
    fails.push(`L3 契约 JSON 非法: ${e.message}`)
  }
  if (contract) {
    const text = JSON.stringify(contract)
    assert(text.includes('countSource'), 'L3 契约缺 countSource', fails)
    assert(text.includes('filtered_empty'), 'L3 契约缺 filtered_empty 空态原因', fails)
  }
  try {
    const zh = JSON.parse(zhSrc)
    assert(!!zh['tg.filterFilteredEmpty'], 'L3 中文文案缺 tg.filterFilteredEmpty', fails)
    assert(!!zh['tg.filterFilteredEmptyNoHits'] || !!zh['tg.filterNoHits'], 'L3 中文文案缺无命中分支', fails)
  } catch (e) {
    fails.push(`L3 中文文案 JSON 非法: ${e.message}`)
  }

  return fails
}

function teeth() {
  const counts = fs.existsSync(COUNTS) ? fs.readFileSync(COUNTS, 'utf8') : ''
  const panel = fs.existsSync(PANEL) ? fs.readFileSync(PANEL, 'utf8') : ''
  const cases = [
    ['剧集条改回过滤前 units', { panel: panel.replace('filterCounts.episodeCounts.map', 'units.map') }],
    ['data-total 改回 units.length', { panel: panel.replace(/data-total=\{[^}]*\}/, 'data-total={units.length}') }],
    ['空态改回 units.length', { panel: panel.replace(/emptyReason === 'filtered_empty'/g, "emptyReason === 'all_present'") }],
    ['无媒体过滤从基准集移除', { counts: counts.replace('if (!showNoMediaUnits && !hasIngestableMedia(u as never)) return false', '// removed') }],
    // BUG-1387 二次 NG：排序回退成字符串 localeCompare 必须红（用户截图 S1E10 排 S1E2 前）。
    ['剧集槽排序回退字符串序', { counts: counts.replace(/\.sort\(\(a, b\) => \{[\s\S]*?\n    \}\)/, '.sort((a, b) => a.key.localeCompare(b.key))') }],
  ]
  return cases.map(([name, o]) => [name, check(o).length > 0])
}

function main() {
  const failures = check()
  if (failures.length) {
    for (const f of failures) console.log(`FAIL ${f}`)
    process.exit(1)
  }
  console.log('PASS: TG filter count source verifier — L1 behavior + L2 wiring + L3 spec/contract')
  if (process.argv.includes('--teeth')) {
    const red = teeth()
    for (const [name, isRed] of red) console.log(`  ${isRed ? 'RED-ok' : 'GREEN-BAD'} ${name}`)
    if (!red.every(([, isRed]) => isRed)) {
      console.log('teeth: NOT ALL RED')
      process.exit(1)
    }
    console.log(`teeth: all red (${red.length}/${red.length})`)
  }
}

main()
