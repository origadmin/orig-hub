'use strict'
/**
 * BUG-1223 判据：下载完成后，媒体库详情必须重读真实字节态，不得停在「未缓存」快照。
 *
 * 常态：静态刷新链 + 真实纯函数运行时判据全绿。
 * --teeth：把旧形态（组件内失效 / 删广播 / 删失效 / 删终态判据）装回内存副本，
 *          对应判据必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')

const ROOT = path.resolve(__dirname, '..', '..')
const FILES = {
  cacheStatus: path.join(ROOT, 'tauri-shell/src/lib/cacheStatus.ts'),
  store: path.join(ROOT, 'tauri-shell/src/store/useStore.ts'),
  tgPanel: path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx'),
  mediaPanel: path.join(ROOT, 'tauri-shell/src/components/MediaLibraryPanel.tsx'),
  tgmedia: path.join(ROOT, 'tauri-shell/src/lib/tgmedia.ts'),
  spec: path.join(ROOT, 'docs/design/specs/feature-media-library-visibility.md'),
}

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

const raw = Object.fromEntries(Object.entries(FILES).map(([k, v]) => [k, read(v)]))

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n')
}

let code = Object.fromEntries(
  Object.entries(raw).map(([k, v]) => [k, k === 'spec' ? v : stripComments(v)]),
)

/** 用应用自带 esbuild 把真实 cacheStatus.ts 转成 CJS；该文件只有 type-only import。 */
function loadCacheStatus() {
  const js = esbuild.transformSync(raw.cacheStatus, {
    loader: 'ts',
    format: 'cjs',
    target: 'node18',
  }).code
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require)
  return mod.exports
}

const checks = [
  {
    id: 'S1',
    name: '活跃态/终态判据是单一真源且只依赖 type-only import',
    ok: () =>
      code.cacheStatus.includes('export function isCacheActive(status: string): boolean')
      && code.cacheStatus.includes('export function cacheTaskJustFinished(')
      && code.cacheStatus.includes("return isCacheActive(prev.status) && !isCacheActive(next.status)")
      && !/(?:^|\n)\s*import\s+(?!type)[^\n]*from\s+['"]/.test(code.cacheStatus),
  },
  {
    id: 'S2',
    name: '常驻 SSE 消费者在缓存任务活跃→终态时先失效再广播',
    ok: () =>
      code.store.includes('import { cacheTaskJustFinished } from')
      && code.store.includes('const prevRows = get().activityRows')
      && code.store.includes('cacheTaskJustFinished(prevRows[row.id], row)')
      && /if \(cacheTaskFinished\)\s*\{[\s\S]{0,240}invalidateCache\(\)[\s\S]{0,120}notifyMediaChanged\(\)/.test(
        code.store,
      ),
  },
  {
    id: 'S3',
    name: '失效/广播不在按视图挂载的 TgPanel 内，避免媒体库视图无人处理',
    ok: () =>
      !code.tgPanel.includes('invalidateCache(')
      && !code.tgPanel.includes("from '../lib/fetchCache'")
      && code.tgPanel.includes('store 的常驻 activity 消费者') === false, // 注释已剥掉，代码中不应残留旧职责
  },
  {
    id: 'S4',
    name: '详情订阅者收到 media-changed 后重取当前剧集',
    ok: () =>
      code.mediaPanel.includes("if (event !== 'media-changed') return")
      && code.mediaPanel.includes('invalidateCache(cacheKey.seriesDetail(id))')
      && code.mediaPanel.includes('loadSeriesDetail(id)'),
  },
  {
    id: 'S5',
    name: '前端字节判据只读 bytesPresence/hasBytes，不看任务状态',
    ok: () =>
      code.tgmedia.includes("if (item.bytesPresence != null) return item.bytesPresence === 'present'")
      && code.tgmedia.includes('if (item.hasBytes != null) return item.hasBytes')
      && !/cacheTask|task\.status/.test(code.tgmedia),
  },
  {
    id: 'S6',
    name: '规格档冻结 V7 裁定、刷新判据与反向证伪',
    ok: () =>
      raw.spec.includes('V7')
      && raw.spec.includes('### 5.1 下载完成后的详情字节态')
      && raw.spec.includes('任务活跃→终态')
      && raw.spec.includes('verify_bug1223_detail_bytes_refresh.cjs'),
  },
  {
    id: 'R1',
    name: '真实纯函数：仅 cache 活跃→终态为真，其它组合全假',
    ok: () => {
      const m = loadCacheStatus()
      const fn = m.cacheTaskJustFinished
      return typeof fn === 'function'
        && fn({ kind: 'cache', status: 'running' }, { kind: 'cache', status: 'done' }) === true
        && fn({ kind: 'cache', status: 'queued' }, { kind: 'cache', status: 'failed' }) === true
        && fn({ kind: 'cache', status: 'cancelled' }, { kind: 'cache', status: 'done' }) === false
        && fn({ kind: 'cache', status: 'running' }, { kind: 'cache', status: 'running' }) === false
        && fn(undefined, { kind: 'cache', status: 'done' }) === false
        && fn({ kind: 'download', status: 'downloading' }, { kind: 'download', status: 'completed' }) === false
    },
  },
]

const teeth = [
  {
    id: 'T-S2a',
    target: 'S2',
    mutate: (m) => ({
      ...m,
      store: m.store.replace('cacheTaskJustFinished(prevRows[row.id], row)', 'false'),
    }),
  },
  {
    id: 'T-S2b',
    target: 'S2',
    mutate: (m) => ({ ...m, store: m.store.replace('            notifyMediaChanged()\n', '') }),
  },
  {
    id: 'T-S2c',
    target: 'S2',
    mutate: (m) => ({ ...m, store: m.store.replace('            invalidateCache()\n', '') }),
  },
  {
    id: 'T-S3',
    target: 'S3',
    mutate: (m) => ({
      ...m,
      tgPanel: m.tgPanel + '\ninvalidateCache(cacheKey.seriesListPrefix())\n',
    }),
  },
  {
    id: 'T-S5',
    target: 'S5',
    mutate: (m) => ({
      ...m,
      tgmedia: m.tgmedia.replace(
        "if (item.bytesPresence != null) return item.bytesPresence === 'present'",
        "if (item.bytesPresence != null) return Boolean(item.filePath)",
      ),
    }),
  },
  {
    id: 'T-R1',
    target: 'R1',
    mutate: (m) => ({
      ...m,
      cacheStatus: m.cacheStatus.replace(
        'return isCacheActive(prev.status) && !isCacheActive(next.status)',
        'return false',
      ),
    }),
  },
]

function recode() {
  code = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, k === 'spec' ? v : stripComments(v)]),
  )
}

function run() {
  recode()
  return checks.map((check) => {
    let ok = false
    try {
      ok = check.ok()
    } catch {
      ok = false
    }
    return { id: check.id, name: check.name, ok }
  })
}

const isTeeth = process.argv.includes('--teeth')
if (!isTeeth) {
  const results = run()
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1223_detail_bytes_refresh: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let allTeethPass = true
for (const tooth of teeth) {
  const savedRaw = { ...raw }
  const savedCode = { ...code }
  Object.assign(raw, tooth.mutate(raw))
  recode()
  const check = checks.find((c) => c.id === tooth.target)
  let ok = false
  try {
    ok = !check.ok()
  } catch {
    ok = true
  }
  Object.assign(raw, savedRaw)
  Object.assign(code, savedCode)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${tooth.id} -> ${tooth.target} must fail`)
  if (!ok) allTeethPass = false
}
console.log(
  `verify_bug1223_detail_bytes_refresh teeth: ${allTeethPass ? 'all teeth pass' : 'toothless'}`,
)
process.exit(allTeethPass ? 0 : 1)
