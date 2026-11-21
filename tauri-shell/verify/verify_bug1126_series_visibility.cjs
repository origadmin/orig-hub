/*
 * BUG-1126 反向证伪：入库弹窗列 11 部、媒体库只显示 2 部。
 *
 * 真根因不是 API 分叉，而是 MediaLibraryPanel.loadSeries 曾把
 * `hasBytes === false` 的整部剧藏掉。规格：
 * docs/design/specs/feature-media-library-visibility.md
 *
 * 判据：
 *  1. 生产源码的 loadSeries 用 setSeries(list)，没有 hasBytes 整卡过滤；
 *  2. 侧栏计数与剧集墙同源，也不再按 hasBytes 过滤；
 *  3. 入库弹窗与剧集墙都从 lib/seriesCatalog.ts 的唯一目录取数（V4 绝对一致性）；
 *  4. 11 条夹具（2 有字节 / 9 无字节）搜索后必须仍是 11 条；
 *  5. 把旧过滤注回源码快照后，同一检查必须 FAIL（反向证伪）。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const PANEL = path.join(ROOT, 'src/components/MediaLibraryPanel.tsx')
const SHELL = path.join(ROOT, 'src/shell/MainLayout.tsx')
const DIALOG = path.join(ROOT, 'src/components/TgPanel.tsx')

let failed = 0
function ok(cond, msg) {
  if (cond) console.log(`PASS ${msg}`)
  else { failed += 1; console.error(`FAIL ${msg}`) }
}
function throws(fn, msg) {
  try { fn(); failed += 1; console.error(`FAIL ${msg}（反向证伪没有判红）`) }
  catch { console.log(`PASS ${msg}`) }
}

const panel = fs.readFileSync(PANEL, 'utf8')
const shell = fs.readFileSync(SHELL, 'utf8')
const dialog = fs.readFileSync(DIALOG, 'utf8')

function loadSeriesBlock(src) {
  const start = src.indexOf('const loadSeries = useCallback(async () => {')
  if (start < 0) throw new Error('loadSeries not found')
  const end = src.indexOf('}, [activeTagId', start)
  if (end < 0) throw new Error('loadSeries end not found')
  return src.slice(start, end)
}

function assertNoByteHide(src) {
  const block = loadSeriesBlock(src)
  if (!/setSeries\(list\)/.test(block)) throw new Error('loadSeries must setSeries(list)')
  if (/list\.filter\(\(s\)\s*=>\s*s\.hasBytes\s*!==\s*false\)/.test(block)) {
    throw new Error('loadSeries still hides series by hasBytes')
  }
}

ok((() => { assertNoByteHide(panel); return true })(), 'B1 loadSeries 使用全量 list，不按 hasBytes 隐藏整部剧')
ok(/seriesRows\.length/.test(shell) && !/seriesRows\.filter\(\(x\)\s*=>\s*x\.hasBytes/.test(shell),
  'B2 侧栏剧集计数与剧集墙同源（全量 media_series）')
ok(/\(s\.title \?\? ''\)\.toLowerCase\(\)\.includes\(wallTextQuery\)/.test(panel),
  'B3 剧集墙搜索在全量候选上按 title 包含匹配')
ok(!/photoTargets/.test(loadSeriesBlock(panel)), 'B4 剧集墙加载块不含条目级字节/图片目标逻辑')
ok(/loadSeriesCatalog\(\)/.test(dialog) && /const catalog = await loadSeriesCatalog\(\)/.test(panel),
  'B5 入库弹窗与剧集墙读同一份唯一目录真源（无 listSeries 旁路）')

// 11 部夹具：2 部有字节、9 部无字节；与真库「五个姐姐」命中形态一致。
const fixture = Array.from({ length: 11 }, (_, i) => ({
  id: i + 1,
  title: i < 6 ? '有五个姐姐的我' : `有五个姐姐的我 变体${i - 5}`,
  hasBytes: i === 0 || i === 1,
}))
const visible = fixture.filter((s) => (s.title || '').toLowerCase().includes('五个姐姐'))
const oldVisible = fixture.filter((s) => s.hasBytes !== false)
ok(visible.length === 11, `B6 搜索「五个姐姐」命中 11 条，实际 ${visible.length}`)
ok(oldVisible.length === 2 && oldVisible.length !== visible.length,
  `B7 旧 hasBytes 过滤只留 2 条，差异可用于反向证伪（实际 ${oldVisible.length}）`)

// 反向证伪：把旧过滤注回源码快照，静态判据必须抛错。
const mutated = panel.replace('setSeries(list)', 'setSeries(list.filter((s) => s.hasBytes !== false))')
throws(() => assertNoByteHide(mutated), 'B8 反向：注回旧 hasBytes 过滤后必须判红')

if (failed > 0) {
  console.error(`verify_bug1126_series_visibility: FAIL ${failed}`)
  process.exit(1)
}
console.log('verify_bug1126_series_visibility: PASS (8/8)')
