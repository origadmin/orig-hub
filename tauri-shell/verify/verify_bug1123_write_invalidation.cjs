'use strict'

/**
 * verify_bug1123_write_invalidation.cjs — 剧集写后缓存失效单一出口验收（含反向证伪）。
 *
 * 判据：所有 patchSeries 成功后必须在同一出口先 invalidateCache() 再广播
 * media-changed；详情 hook 订阅该事件并重取。任一环缺失/顺序颠倒都要判红。
 * 离线可跑，不依赖 dev 栈。
 */

const fs = require('node:fs')
const path = require('node:path')

const SRC = path.join(__dirname, '..', 'src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')
let failed = 0
function check(name, ok, detail) {
  if (!ok) failed += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
}

const media = read('api/media.ts')
const daemon = read('api/daemon.ts')
const hook = read('hooks/useSeriesDetail.ts')

/** 截取 patchSeries 函数体到下一个顶层 export。 */
const patchBody = (src) => {
  const i = src.indexOf('export async function patchSeries(')
  if (i < 0) return ''
  const j = src.indexOf('\nexport async function ', i + 10)
  return src.slice(i, j < 0 ? src.length : j)
}

const body = patchBody(media)
const invalidateAt = body.indexOf('invalidateCache()')
const notifyAt = body.indexOf('notifyMediaChanged()')
const requestAt = body.indexOf('await request<')

console.log('BUG-1123 写后失效验收')
check('patchSeries 存在', body.length > 0)
check('写成功后 invalidateCache()', invalidateAt > requestAt && requestAt >= 0)
check('写成功后 notifyMediaChanged()', notifyAt > requestAt)
check('顺序正确：先失效再广播', invalidateAt >= 0 && notifyAt > invalidateAt,
  `request=${requestAt} invalidate=${invalidateAt} notify=${notifyAt}`)
check('notifyMediaChanged 走 media-changed 事件名',
  /export function notifyMediaChanged\(\)/.test(daemon) &&
  /event:\s*'media-changed'/.test(daemon))
check('notifyMediaChanged 遍历真实订阅者', /eventBus\.listeners\.values\(\)/.test(daemon))
check('详情 hook 订阅 media-changed 并重取',
  /evt\.event\s*!==\s*'media-changed'/.test(hook) && /loadSeriesDetail\(seriesId\)/.test(hook))

if (process.argv.includes('--teeth')) {
  console.log('反向证伪（每个变异都必须判红）')
  // 只对 patchSeries 的函数体做变异：media.ts 现在还有 createSeries/deleteSeries
  // 等写出口，全文第一次 invalidateCache() 已经不在 patchSeries 里（否则牙齿
  // 会变异错对象、误判绿）。
  const noInvalidateBody = body.replace('  invalidateCache()\n', '')
  const noInvalidate = noInvalidateBody === body ? media : media.replace(body, noInvalidateBody)
  const b1 = patchBody(noInvalidate)
  check('牙齿：去掉 invalidateCache 必判红',
    noInvalidate !== media && b1.indexOf('invalidateCache()') < 0)
  const swapped = media
    .replace(/\n  invalidateCache\(\)\n  notifyMediaChanged\(\)\n/, '\n  notifyMediaChanged()\n  invalidateCache()\n')
  const b2 = patchBody(swapped)
  check('牙齿：顺序颠倒必判红',
    swapped !== media && b2.indexOf('notifyMediaChanged()') < b2.indexOf('invalidateCache()'))
  const noEmit = daemon.replace("event: 'media-changed', data", "event: 'other', data")
  check('牙齿：广播事件名改错必判红',
    noEmit !== daemon && !/event:\s*'media-changed'/.test(noEmit))
}

if (failed > 0) {
  console.error(`FAIL ${failed} check(s)`)
  process.exit(1)
}
console.log(`PASS all (${failed} failed)`)
