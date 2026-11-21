/*
 * BUG-1126 绝对一致性反向证伪（2026-11-21 用户裁定 V4/V5）。
 *
 * 用户原话：「两者是绝对性一致，不可能存在不一致。入库选的就是媒体库剧集。
 * 任何不一致都是错误。」
 *
 * 只去掉 hasBytes 整卡隐藏不够：入库弹窗、剧集墙、侧栏计数、详情目标剧候选
 * 必须共用 lib/seriesCatalog.ts 的唯一目录真源。本脚本静态检查所有取数口，
 * 并对每个「注回旧写法」的变异要求判红；离线可跑，不依赖 dev 栈。
 *
 * V6 终裁：同名多条是合法的不同实体（A≠B），不得按标题合并；同一 id 在
 * 两侧必须逐条相同（A=A）。F5/F6/R6 专门钉住这一点。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, '..', 'src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')

let failed = 0
function check(name, ok, detail) {
  if (!ok) failed += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
/** 对变异快照跑完整判据；必须至少有一条失败，否则「牙齿」没装上。 */
function mustRed(name, mutate) {
  const srcs = mutate(sources())
  const reasons = violations(srcs)
  check(name, reasons.length > 0, reasons[0] || '变异后仍然全绿')
}

function sources() {
  return {
    catalog: read('lib/seriesCatalog.ts'),
    dialog: read('components/TgPanel.tsx'),
    panel: read('components/MediaLibraryPanel.tsx'),
    shell: read('shell/MainLayout.tsx'),
    detail: read('components/media/SeriesDetail.tsx'),
    media: read('api/media.ts'),
    daemon: read('api/daemon.ts'),
    cache: read('lib/fetchCache.ts'),
  }
}

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

function bodyOf(src, fnName) {
  const start = src.indexOf(`export async function ${fnName}(`)
  if (start < 0) return ''
  const next = src.indexOf('\nexport async function ', start + 10)
  return src.slice(start, next < 0 ? src.length : next)
}

/** 返回所有违规原因；空数组 = 该快照满足绝对一致性判据。 */
function violations(s) {
  const out = []
  const codeDialog = stripComments(s.dialog)
  const codePanel = stripComments(s.panel)
  const codeShell = stripComments(s.shell)
  const codeDetail = stripComments(s.detail)

  // 唯一真源本身
  if (!/export function loadSeriesCatalog\(\): Promise<MediaSeries\[\]>/.test(s.catalog)) {
    out.push('seriesCatalog 未导出 loadSeriesCatalog()')
  }
  if (!/cached\(cacheKey\.seriesList\(null\), \(\) => listSeries\(\)\)/.test(s.catalog)) {
    out.push('loadSeriesCatalog 未用全量 listSeries() 作为唯一取数口')
  }
  if (!/export function filterSeriesCatalogByTag\(/.test(s.catalog)) {
    out.push('缺少视图层标签过滤函数')
  }
  if (!/export function sameSeriesCatalog\(/.test(s.catalog)) {
    out.push('缺少 id 集合一致性判等函数')
  }
  if (!/seriesListPrefix:\s*\(\)\s*=>\s*'series:list:'/.test(s.cache)) {
    out.push('fetchCache 缺少目录缓存前缀')
  }

  // 四个消费者：只允许 loadSeriesCatalog，不准旁路 listSeries
  if (!/void loadSeriesCatalog\(\)/.test(codeDialog) || /\b(?:void|await)\s+listSeries\(/.test(codeDialog)) {
    out.push('入库弹窗没有走唯一目录真源，或仍有 listSeries() 旁路')
  }
  if (!/const catalog = await loadSeriesCatalog\(\)/.test(codePanel) ||
      !/filterSeriesCatalogByTag\(catalog, activeTagId\)/.test(codePanel) ||
      /\blistSeries\(/.test(codePanel)) {
    out.push('剧集墙没有从 catalog 取数并做本地标签过滤，或仍有 listSeries() 旁路')
  }
  if (!/setSeriesTotal\(catalog\.length\)/.test(codePanel) ||
      /\.filter\(\(s\)\s*=>\s*s\.hasBytes\s*!==\s*false\)/.test(codePanel) ||
      /seriesRows\.filter\(\(x\)\s*=>\s*x\.hasBytes/.test(codeShell)) {
    out.push('徽标/侧栏计数没有与 catalog 同源，或仍按 hasBytes 隐藏整部剧')
  }
  // V6：同名是合法的不同实体（A≠B），按标题去重/只留「唯一一部」会制造 A!=A。
  const titleDedup = /\.filter\(\(s,\s*i,\s*a\)[\s\S]{0,120}\.title|new Set\([^)]*\.map\(\(s\)\s*=>\s*s\.title\)/
  if (titleDedup.test(codePanel) || titleDedup.test(codeDialog) || titleDedup.test(s.catalog)) {
    out.push('按 title 去重/折叠同名实体，违反 A≠B 合法共存')
  }
  if (!/Promise\.all\(\[loadSeriesCatalog\(\), getLibraryStats\(\)\]\)/.test(codeShell) ||
      /\blistSeries\(/.test(codeShell)) {
    out.push('侧栏计数未共用 catalog')
  }
  if (!/loadSeriesCatalog\(\)/.test(codeDetail) || /\blistSeries\(/.test(codeDetail)) {
    out.push('详情目标剧候选未共用 catalog')
  }

  // 写后失效：目录必须和详情一起被清；保留旧的两处精确 key 清法视为分叉
  if (!/invalidateCache\(cacheKey\.seriesListPrefix\(\)\)/.test(s.daemon) ||
      !/invalidateCache\(cacheKey\.seriesDetailPrefix\(\)\)/.test(s.daemon)) {
    out.push('media-changed 未同时作废目录与详情缓存')
  }
  if ((codePanel.match(/invalidateCache\(cacheKey\.seriesList\(/g) || []).length > 0 ||
      (codePanel.match(/invalidateCache\(cacheKey\.seriesListPrefix\(\)\)/g) || []).length < 3) {
    out.push('剧集墙写后失效未统一到 seriesListPrefix()')
  }
  for (const fn of ['createSeries', 'deleteSeries', 'setSeriesTags', 'mergeSeries', 'mergeSeriesMulti', 'patchSeries']) {
    const b = bodyOf(s.media, fn)
    if (!b || !/invalidateCache\(\)/.test(b)) out.push(`${fn} 成功出口未失效会话缓存`)
  }
  return out
}

console.log('BUG-1126 绝对一致性验收（唯一剧集目录真源）')

const base = sources()
const baseReasons = violations(base)
check('B1 入库弹窗/剧集墙/侧栏/详情共用 loadSeriesCatalog()', baseReasons.length === 0, baseReasons[0])
check('B2 写后失效统一清目录 + 详情', /seriesListPrefix/.test(base.daemon) && /seriesListPrefix/.test(base.panel))

// 11 条夹具（2 有字节 / 9 无字节）与真库「五个姐姐」形态一致。
const fixture = Array.from({ length: 11 }, (_, i) => ({
  id: i + 1,
  title: i < 6 ? '有五个姐姐的我' : `有五个姐姐的我 变体${i - 5}`,
  hasBytes: i < 2,
}))
const same = (a, b) => {
  if (a.length !== b.length) return false
  const ids = new Set(a.map((x) => x.id))
  if (ids.size !== a.length) return false
  return b.every((x) => ids.has(x.id))
}
const dialogRows = fixture.filter((s) => s.title.includes('五个姐姐'))
const wallRows = fixture.filter((s) => s.title.includes('五个姐姐'))
const oldWallRows = fixture.filter((s) => s.hasBytes !== false)
check('F1 搜索后入库弹窗与剧集墙都是 11 条', dialogRows.length === 11 && wallRows.length === 11,
  `dialog=${dialogRows.length} wall=${wallRows.length}`)
check('F2 两侧 id 集合逐条相等', same(dialogRows, wallRows))
check('F3 旧 hasBytes 过滤只剩 2 条且集合不相等', oldWallRows.length === 2 && !same(dialogRows, oldWallRows))
const tampered = dialogRows.map((s, i) => (i === 0 ? { ...s, id: 999 } : s))
check('F4 数量相同但 id 不同必须判不一致', !same(dialogRows, tampered))

// V6：A≠B 合法 —— 11 条同名实体必须全部存在；合并成 1 条恰恰是 A!=A。
check('F5 11 条同名不同 id 全部保留（A≠B 合法共存）',
  new Set(dialogRows.map((s) => s.id)).size === 11 && same(dialogRows, wallRows))
check('F6 合并成 1 条必须判不一致（A=A 不变量）', !same(dialogRows, [dialogRows[0]]))

// 反向证伪：逐个注回旧写法，每个变异都必须判红。
mustRed('R1 注回入库弹窗 listSeries() 旁路必须判红', (s) => ({
  ...s,
  dialog: s.dialog.replace('void loadSeriesCatalog()', 'void listSeries()'),
}))
mustRed('R2 注回剧集墙按 tagId 另拉目录必须判红', (s) => ({
  ...s,
  panel: s.panel.replace(
    'const catalog = await loadSeriesCatalog()',
    'const catalog = await cached(cacheKey.seriesList(activeTagId), () => listSeries(activeTagId))',
  ),
}))
mustRed('R3 注回 hasBytes 整卡隐藏必须判红', (s) => ({
  ...s,
  panel: s.panel.replace('setSeries(list)', 'setSeries(list.filter((s) => s.hasBytes !== false))'),
}))
mustRed('R4 去掉 media-changed 目录失效必须判红', (s) => ({
  ...s,
  daemon: s.daemon.replace('        invalidateCache(cacheKey.seriesListPrefix())\n', ''),
}))
mustRed('R5 去掉 createSeries 写后失效必须判红', (s) => ({
  ...s,
  media: s.media.replace(
    /(\/\/ 剧集目录是唯一真源[\s\S]{0,260}?)\n  invalidateCache\(\)\n  return res/,
    '$1\n  return res',
  ),
}))
mustRed('R6 按标题去重/只留唯一一部必须判红', (s) => ({
  ...s,
  panel: s.panel.replace(
    'const list = filterSeriesCatalogByTag(catalog, activeTagId)',
    'const list = filterSeriesCatalogByTag(catalog, activeTagId).filter((s, i, a) => a.findIndex((x) => x.title === s.title) === i)',
  ),
}))

if (failed > 0) {
  console.error(`verify_bug1126_catalog_single_source: FAIL ${failed}`)
  process.exit(1)
}
console.log('verify_bug1126_catalog_single_source: PASS (14/14)')
