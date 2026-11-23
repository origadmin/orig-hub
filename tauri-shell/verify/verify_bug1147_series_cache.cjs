'use strict'

/**
 * BUG-1147 验收：入库建成剧集后，剧集目录的会话缓存必须在「写完成事件」时失效。
 *
 * 用户 2026-11-24：「入库->下载，这个过程中数据应该属于入库媒体库了，后续新的
 * 视频要求加入同一剧集。但是筛选列表无法选中。」真库取证：第一批入库的
 * media_item/media_series/media_episode 已建成（T0 事实先登记），但同会话第二批
 * 入库弹窗仍拿写前目录 ⇒ 刚建的剧集不可见、无法归入。
 *
 * 架构事实（决定修复落点）：入库 worker 跑在 orig-tg(19787)，那一侧没有 SSE 广播口，
 * 前端只连 daemon(19786) 的 /api/events；所以无法在「建成剧集那一刻」推 media-changed。
 * 可靠的写完成事件是 TgPanel 已有的「活跃任务→终态」activity 差分钩子（非轮询）。
 *
 * 判据（对产品源码做结构判定，共用同一套 contract()）：
 *   S1 TgPanel 从 fetchCache 导入 invalidateCache + cacheKey
 *   S2 终态跃迁判据 terminalInPlace = wasActive && isTerminal && 同 id
 *   S3 终态分支内 invalidateCache(cacheKey.seriesListPrefix())
 *   S4 同分支内 seriesDetailPrefix()（与 daemon.ts 的 media-changed 动作同形）
 *   S5 失效位于 src（频道上下文）判据之前——写事件的全局后果不依赖当前视图
 *   S6 seriesCatalog 读的就是 seriesList(null) 这份无 TTL 会话缓存（证明必须失效）
 *   S7 fetchCache.invalidateCache 同时清 resolved + inflight（证明失效真有效）
 *   S8 daemon.ts 收到 media-changed 时清同一前缀（证明口径一致）
 *   S9 FilterCacheDialog 挂载时重读目录（证明失效后重开弹窗拿到新目录）
 *
 * 反向证伪（--teeth）：删掉 S3/S4 的失效调用、去掉同 id 判据 ⇒ 对应断言必红。
 *
 * Run:     node verify/verify_bug1147_series_cache.cjs
 * Falsify: node verify/verify_bug1147_series_cache.cjs --teeth   (expect exit 1)
 */
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '..')
const TGPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const SERIES_CATALOG = path.join(REPO, 'src', 'lib', 'seriesCatalog.ts')
const FETCH_CACHE = path.join(REPO, 'src', 'lib', 'fetchCache.ts')
const DAEMON = path.join(REPO, 'src', 'api', 'daemon.ts')

const TEETH = process.argv.includes('--teeth')
let pass = 0
let fail = 0

function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`PASS ${name}${detail ? ' — ' + detail : ''}`)
  } else {
    fail += 1
    console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const BLOCK_START = '    if (terminalInPlace) {'
const BLOCK_END = '    const src = feedSourceRef.current'

function extractBlock(src) {
  const a = src.indexOf(BLOCK_START)
  if (a < 0) return null
  const b = src.indexOf(BLOCK_END, a + BLOCK_START.length)
  if (b < 0) return null
  return src.slice(a, b)
}

/** 对给定 TgPanel 源码文本做全部结构判定。正向与反向共用，杜绝恒绿。 */
function contract(tg) {
  const block = extractBlock(tg)
  // S5：失效调用必须出现在**首个** `const src = feedSourceRef.current` 之前。
  // 若被挪到频道判据之后，首个 src 之前就不再有失效调用 ⇒ 判据红。
  const idxFirstSrc = tg.indexOf(BLOCK_END)
  const beforeSrc = idxFirstSrc < 0 ? '' : tg.slice(0, idxFirstSrc)
  return {
    s1: /import\s*\{\s*invalidateCache,\s*cacheKey\s*\}\s*from\s*'\.\.\/lib\/fetchCache'/.test(tg),
    s2:
      tg.includes('const terminalInPlace') &&
      tg.includes('wasActive') &&
      tg.includes('isTerminal') &&
      tg.includes('prev.id === cacheTask.id'),
    s3: !!block && block.includes('invalidateCache(cacheKey.seriesListPrefix())'),
    s4: !!block && block.includes('invalidateCache(cacheKey.seriesDetailPrefix())'),
    s5:
      idxFirstSrc >= 0 &&
      beforeSrc.includes('invalidateCache(cacheKey.seriesListPrefix())'),
    s9: /useEffect\(\(\)\s*=>\s*\{[\s\S]{0,600}?loadSeriesCatalog\(\)/.test(tg),
  }
}

function read(p) {
  return fs.readFileSync(p, 'utf8')
}

function mutate(tg, from, to, label) {
  if (!tg.includes(from)) throw new Error(`teeth ${label}: anchor not found`)
  return tg.replace(from, to)
}

const tg = read(TGPANEL)
const catalog = read(SERIES_CATALOG)
const fetchCache = read(FETCH_CACHE)
const daemon = read(DAEMON)

// ---- 支撑事实（非本修复引入，但证明「失效 → 重读 → 新目录」链路完整）----
check(
  'S6 seriesCatalog 读 seriesList(null) 无 TTL 会话缓存',
  catalog.includes('cached(cacheKey.seriesList(null), () => listSeries())'),
)
check(
  'S7 invalidateCache 同时清 resolved 与 inflight',
  fetchCache.includes('resolved.delete(k)') && fetchCache.includes('inflight.delete(k)'),
)
check(
  'S8 daemon media-changed 清同一目录前缀',
  daemon.includes("if (name === 'media-changed')") &&
    daemon.includes('invalidateCache(cacheKey.seriesListPrefix())'),
)

/** 跑一组正向契约判据；返回红掉的判据名列表。 */
function runContract(src, names) {
  const c = contract(src)
  const all = {
    S1: c.s1,
    S2: c.s2,
    S3: c.s3,
    S4: c.s4,
    S5: c.s5,
    S9: c.s9,
  }
  const red = []
  for (const n of names) {
    const ok = all[n]
    check(n, ok)
    if (!ok) red.push(n)
  }
  return red
}

const CONTRACT_NAMES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S9']

if (!TEETH) {
  // 正向：产品源码必须全绿。
  runContract(tg, CONTRACT_NAMES)
} else {
  // 证伪模式：逐个装回旧实现 / 错误位置，重跑同一组正向判据，期望对应判据变红。
  // 与 verify_bug1145 --teeth 同语义：旧实现被抓住 ⇒ 退出码 1。
  const scenarios = [
    {
      name: 'T1 删掉失效调用（BUG-1147 旧实现）',
      src: mutate(
        tg,
        '      invalidateCache(cacheKey.seriesListPrefix())\n      invalidateCache(cacheKey.seriesDetailPrefix())\n',
        '',
        'T1',
      ),
      expectRed: ['S3', 'S4'],
    },
    {
      name: 'T2 去掉「同 id」判据（新任务开始也误触发）',
      src: mutate(tg, '      prev.id === cacheTask.id\n', '', 'T2'),
      expectRed: ['S2'],
    },
    {
      name: 'T3 把失效挪到频道判据之后（依赖当前视图）',
      src: (() => {
        const block = extractBlock(tg)
        if (!block) throw new Error('T3: block not found')
        const srcLine =
          '    const src = feedSourceRef.current\n    if (!src || !cacheTask || !terminalInPlace) return\n'
        return tg.replace(block, '').replace(srcLine, srcLine + block)
      })(),
      expectRed: ['S5'],
    },
    {
      name: 'T4 旧「只刷筛选规则」冒充目录失效',
      src: mutate(tg, 'invalidateCache(cacheKey.seriesListPrefix())', 'void refreshFilters()', 'T4'),
      expectRed: ['S3'],
    },
  ]
  let anyGreen = false
  for (const s of scenarios) {
    console.log(`\n--- ${s.name} ---`)
    const red = runContract(s.src, CONTRACT_NAMES)
    const caught = s.expectRed.every((n) => red.includes(n))
    if (!caught) anyGreen = true
    check(`${s.name} ⇒ 期望 ${s.expectRed.join('/')} 变红`, caught, `实际红=${red.join('/') || '无'}`)
  }
  if (!anyGreen) {
    console.log('\n所有旧实现均被正向判据抓住（符合预期）—— 证伪成功，按惯例返回 1。')
  }
}

console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
process.exit(fail > 0 ? 1 : 0)
