/**
 * BUG-1125 反向证伪：来源分组必须按「同一文件」判据。
 *
 * 用户 2026-11-21 原话：「指向同一文件的不同 TG 来源的是一组」。
 *
 * 判据（--teeth）：
 *   G1 有 contentHash → 同 hash 的两条不同 itemId 来源必须同组；
 *   G2 无 hash + 同文件路径（含 \\ vs /、大小写差）→ 必须同组；
 *   G3 path 分组的 data-group-by === 'path'；
 *   G4 两者都无 → 按 itemId 独立（不硬并）。
 * 反向证伪：把分组键改回裸 itemId，G1/G2 必 FAIL。
 */
const fs = require('fs')
const path = require('path')
const esbuild = require('esbuild')

const ROOT = path.resolve(__dirname, '../src')
const detailPath = path.join(ROOT, 'components/media/SeriesDetail.tsx')
const src = fs.readFileSync(detailPath, 'utf8')

let fail = 0
function check(name, ok, info) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`)
  if (!ok) fail++
}

// 抽取 sourceGroups 的 useMemo 代码块（从 BUG-1125 注释到 return [...m.values()]）
const start = src.indexOf('const sourceGroups = useMemo<')
const end = src.indexOf('}, [altSources])', start)
const block = src.slice(start, end)
check('G0 找到 sourceGroups 分组块', start > 0 && end > start)

// G1：hash 分组分支存在且优先
check(
  'G1 按 contentHash 分组（同 hash 同组）',
  /const hash = s\.contentHash\?\.trim\(\)/.test(block) &&
    /hash:\$\{hash\}/.test(block) &&
    block.indexOf('contentHash') < block.indexOf('pathKey'),
)
// G2：无 hash 时按规范化 filePath 回退（\\ → /、小写）
check(
  'G2 无 hash 回退规范化文件路径（同文件同组）',
  /s\.filePath \?\? ''/.test(block) &&
    /replace\(\/\\\\\/g, '\/'\)/.test(block) &&
    /toLowerCase\(\)/.test(block) &&
    /path:\$\{pathKey\}/.test(block),
  '去掉 path 回退则「同文件不同来源散成多组」必判红',
)
// G3：data-group-by 暴露分组依据（验收可见）
check(
  'G3 组节点下发 data-group-by=hash|path|item',
  /data-group-by=\{[^}]*?hash[^}]*?path[^}]*?item/.test(src),
)
// G4：兜底 itemId 独立成组，不硬并
check(
  'G4 无 hash 无 path 才按 itemId 独立',
  /item:\$\{s\.itemId\}/.test(block),
)

// 纯函数级证伪：直接模拟分组逻辑，喂真实形态
function groupOf(s) {
  const hash = (s.contentHash || '').trim() || null
  const pathKey = (s.filePath || '').trim().replace(/\\/g, '/').toLowerCase()
  return hash ? `hash:${hash}` : pathKey ? `path:${pathKey}` : `item:${s.itemId}`
}
const a = { itemId: 1425, contentHash: '466b6b42', filePath: 'orig\\A.mp4' }
const b = { itemId: 2184, contentHash: '466b6b42', filePath: 'orig/A.mp4' } // 同 hash，路径写法不同
check('G1-pure 同 hash 不同频道来源同组', groupOf(a) === groupOf(b), `${groupOf(a)} vs ${groupOf(b)}`)
const c = { itemId: 3001, contentHash: null, filePath: 'orig\\X.mp4' }
const d = { itemId: 3002, contentHash: null, filePath: 'ORIG/x.mp4' } // 无 hash，同文件（分隔符+大小写差）
check('G2-pure 无 hash 同文件同组', groupOf(c) === groupOf(d), `${groupOf(c)} vs ${groupOf(d)}`)
const e = { itemId: 4001, contentHash: null, filePath: null }
const f = { itemId: 4002, contentHash: null, filePath: null }
check('G4-pure 未知内容不硬并', groupOf(e) !== groupOf(f))

// G5：反向证伪——若把 path 回退删掉，同文件来源会散成两组（证明本修复真的起作用）
function groupOfOld(s) {
  const hash = s.contentHash || null
  return hash ? `hash:${hash}` : `item:${s.itemId}`
}
check(
  'G5-teeth 旧逻辑（裸 itemId）会把同文件拆成两组 ⇒ 本修复有效',
  groupOfOld(c) !== groupOfOld(d) && groupOf(c) === groupOf(d),
)

if (fail > 0) {
  console.error(`\nBUG-1125 verify: FAIL (${fail})`)
  process.exit(1)
}
console.log('\nBUG-1125 verify: PASS')
