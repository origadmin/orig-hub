'use strict'
/**
 * TG 预检 / 筛选 / 编号四点边界判据（2026-12-21 D1-A / D2-A / D3-A / D4）。
 *
 * 常态：L1 纯函数 + L2 静态契约 + L3 改坏必红；不依赖自证 mock。
 * --teeth：注入旧实现 / 破坏变异，每一种都必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILTER_MEDIA = path.join(ROOT, 'src/domains/tg/filterMedia.ts')
const LANDING = path.join(ROOT, 'src/domains/tg/ingestLanding.ts')
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
const CONTRACT = path.join(REPO, 'docs/standards/feature-contract/examples/tg-filter.contract.json')
const STORE = path.join(REPO, 'download-engine/crates/orig-media/src/store.rs')

function read(file, override) {
  if (typeof override === 'string') return override
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function loadTs(file, source) {
  const ts = require(path.join(ROOT, 'node_modules/typescript'))
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require)
  return mod.exports
}

function assert(cond, message, fails) {
  if (!cond) fails.push(message)
}

function check(overrides = {}) {
  const fails = []
  const mediaSrc = read(FILTER_MEDIA, overrides.media)
  const landingSrc = read(LANDING, overrides.landing)
  const panelSrc = read(PANEL, overrides.panel)
  const contractSrc = read(CONTRACT, overrides.contract)
  const storeSrc = read(STORE, overrides.store)

  // L1: hasIngestableMedia / probeTargetsOfUnit / batch state
  let media = null
  try {
    media = loadTs(FILTER_MEDIA, mediaSrc)
  } catch (e) {
    fails.push(`L1 filterMedia 不可加载: ${e.message}`)
  }
  if (media) {
    for (const fn of ['hasIngestableMedia', 'probeTargetsOfUnit', 'probeTargetOfUnit', 'beginProbeBatch', 'settleProbeBatch']) {
      assert(typeof media[fn] === 'function', `L1 filterMedia 缺 ${fn}`, fails)
    }
  }
  if (media && ['hasIngestableMedia', 'probeTargetsOfUnit', 'probeTargetOfUnit', 'beginProbeBatch', 'settleProbeBatch'].every((fn) => typeof media[fn] === 'function')) {
    const photoOnly = { members: [{ type: 'photo', channelId: 1, messageId: 11 }] }
    const textOnly = { members: [{ type: 'text', mimeType: 'text/plain', channelId: 1, messageId: 12 }] }
    const mixed = {
      members: [
        { type: 'photo', channelId: 1, messageId: 13 },
        { type: 'video', channelId: 1, messageId: 14, mimeType: 'video/mp4', width: 1920, height: 1080 },
        { type: 'video', channelId: 1, messageId: 14, mimeType: 'video/mp4', width: 1920, height: 1080 },
      ],
    }
    assert(media.hasIngestableMedia(photoOnly) === false, 'L1 photo-only 被判为可入库', fails)
    assert(media.hasIngestableMedia(textOnly) === false, 'L1 text-only 被判为可入库', fails)
    assert(media.probeTargetsOfUnit(photoOnly).length === 0, 'L1 photo-only 仍产生 probe 受体', fails)
    assert(media.probeTargetsOfUnit(textOnly).length === 0, 'L1 text-only 仍产生 probe 受体', fails)
    assert(media.probeTargetOfUnit(mixed)?.messageId === 14, 'L1 单条受体不是 video', fails)
    assert(media.probeTargetOfUnit(mixed)?.mimeType === 'video/mp4', 'L1 受体丢 mimeType', fails)
    assert(media.probeTargetOfUnit(mixed)?.width === 1920 && media.probeTargetOfUnit(mixed)?.height === 1080, 'L1 受体丢免费宽高', fails)
    assert(media.probeTargetsOfUnit(mixed).length === 1, 'L1 同消息 video 未去重', fails)
    const b0 = media.beginProbeBatch(2)
    assert(b0.busy === true && b0.total === 2 && b0.done === 0, 'L1 beginProbeBatch 未锁住', fails)
    const b1 = media.settleProbeBatch(b0)
    const b2 = media.settleProbeBatch(b1)
    assert(b1.busy === true && b1.done === 1, 'L1 第一次 settle 状态错误', fails)
    assert(b2.busy === false && b2.done === 2, 'L1 第二次 settle 未解锁', fails)
    assert(media.settleProbeBatch(b2).done === 2, 'L1 settle 超过 total 仍计数', fails)
  }

  // L4: resolveAutoRule 第一顺位（纯函数，不依赖 DOM）
  let landing = null
  try {
    landing = loadTs(LANDING, landingSrc)
  } catch (e) {
    fails.push(`L4 ingestLanding 不可加载: ${e.message}`)
  }
  if (landing) {
    const base = { hintedVideoCount: 2, forceAmbiguous: false }
    assert(landing.resolveAutoRule({ ...base, hints: [3, 4], videoCount: 2, epMaxInSeason: 0, hasChosenSeries: false, hasRange: true }) === 'byTitle', 'L4 rangeOk 不是第一顺位 byTitle', fails)
    assert(landing.resolveAutoRule({ ...base, hints: [1, 2], videoCount: 2, epMaxInSeason: 0, hasChosenSeries: false, hasRange: false }) === 'byTitle', 'L4 空季连续不是 byTitle', fails)
    assert(landing.resolveAutoRule({ ...base, hints: [5, 6], videoCount: 2, epMaxInSeason: 5, hasChosenSeries: true, hasRange: false }) === 'append', 'L4 撞号未回退 append', fails)
    assert(landing.resolveAutoRule({ ...base, hints: [], hintedVideoCount: 0, videoCount: 2, epMaxInSeason: 0, hasChosenSeries: true, hasRange: false }) === 'append', 'L4 全无号已选剧未回退 append', fails)
  }

  // L2: 组件静态契约
  for (const token of [
    'hasIngestableMedia', 'probeTargetsOfUnit', 'probeTargetOfUnit',
    'beginProbeBatch', 'settleProbeBatch',
    'data-testid="tg-filter-probe-all"', 'disabled={probeBatch.busy}',
    'aria-busy={probeBatch.busy}', 'tg.filterProbeBatchProgress',
    'data-testid="tg-filter-show-no-media"', 'tg.filterShowNoMedia',
    'showNoMediaUnits', 'noVideoReason',
  ]) {
    assert(panelSrc.includes(token), `L2 组件缺 ${token}`, fails)
  }
  assert(!panelSrc.includes('const first = u.members[0]'), 'L2 无 video 兜底仍在', fails)
  assert(panelSrc.includes('if (!showNoMediaUnits && !hasIngestableMedia(u)) return false'), 'L2 visibleUnits 缺本地媒体过滤', fails)
  assert(panelSrc.includes('const pickable = hasIngestableMedia(u) && !submitted.has(k)'), 'L2 无媒体单元仍可勾选', fails)

  // L2: 契约与既有 caption-only 规则
  let contract = null
  try {
    contract = JSON.parse(contractSrc)
  } catch (e) {
    fails.push(`L2 契约 JSON 非法: ${e.message}`)
  }
  if (contract) {
    const text = JSON.stringify(contract)
    for (const token of ['mediaKind', 'hasIngestableMedia', 'noVideoReason', 'probeBatchBusy', 'probeBatchDone', 'probeBatchTotal', 'A8']) {
      assert(text.includes(token), `L2 契约缺 ${token}`, fails)
    }
  }
  assert(storeSrc.includes('caption LIKE'), 'L2 SQL 已丢 caption-only 匹配', fails)
  assert(!storeSrc.includes('AND m.media_type'), 'L2 SQL 被改成按媒体类型过滤', fails)

  return fails
}

function teeth() {
  const media = fs.existsSync(FILTER_MEDIA) ? fs.readFileSync(FILTER_MEDIA, 'utf8') : ''
  const panel = fs.existsSync(PANEL) ? fs.readFileSync(PANEL, 'utf8') : ''
  const contract = fs.existsSync(CONTRACT) ? fs.readFileSync(CONTRACT, 'utf8') : ''
  const store = fs.existsSync(STORE) ? fs.readFileSync(STORE, 'utf8') : ''
  const landing = fs.existsSync(LANDING) ? fs.readFileSync(LANDING, 'utf8') : ''
  const cases = [
    ['无 video 兜底回流', { media: media.replace('return out', 'if (out.length === 0 && unit.members[0]) out.push({ channelId: unit.members[0].channelId, messageId: unit.members[0].messageId })\n  return out') }],
    ['批量 settle 越过 total', { media: media.replace('const done = Math.min(state.done + 1, state.total)', 'const done = state.done + 1') }],
    ['受体丢免费元数据', { media: media.replace('messageId: m.messageId,\n        mimeType: m.mimeType,', 'messageId: m.messageId,') }],
    ['组件恢复旧兜底', { panel: panel.replace('const targets = probeTargetsOf(u)', 'const targets = probeTargetsOf(u)\n      const first = u.members[0]\n      if (targets.length === 0 && first) targets.push({ channelId: first.channelId, messageId: first.messageId })') }],
    ['批量按钮锁被删', { panel: panel.replace('disabled={probeBatch.busy}', 'disabled={false}') }],
    ['批量进度文案被删', { panel: panel.replace('tg.filterProbeBatchProgress', 'tg.filterProbeAll') }],
    ['本地媒体过滤被删', { panel: panel.replace('if (!showNoMediaUnits && !hasIngestableMedia(u)) return false', '// removed') }],
    ['无媒体单元恢复可勾', { panel: panel.replace('const pickable = hasIngestableMedia(u) && !submitted.has(k)', 'const pickable = !submitted.has(k)') }],
    ['契约删 noVideoReason', { contract: contract.replace(/,?\s*"noVideoReason"/g, '') }],
    ['SQL 增媒体类型过滤', { store: store.replace('AND m.caption LIKE', 'AND m.media_type = 2\n    AND m.caption LIKE') }],
    ['编号顺序被改成 append 优先', { landing: landing.replace("  if (rangeOk) return 'byTitle'", "  if (hints.length > 0) return 'append'\n  if (rangeOk) return 'byTitle'") }],
  ]
  return cases.map(([name, o]) => [name, check(o).length > 0])
}

function main() {
  const failures = check()
  if (failures.length) {
    for (const f of failures) console.log(`FAIL ${f}`)
    process.exit(1)
  }
  console.log('PASS: TG precheck boundary verifier — L1 pure + L2 contract + L4 numbering order')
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
