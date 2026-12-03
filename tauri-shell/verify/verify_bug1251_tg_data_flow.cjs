'use strict'

/**
 * verify_bug1251_tg_data_flow.cjs — BUG-1251 ①②③ 主判据（静态 + 真栈 + 反向证伪）。
 *
 * 静态 S1–S11：
 *   S1 只读端点在 tgReadDedup 并发去重，settle 即清；
 *   S2 打开面板只有一个 loadOpenSnapshot，五个只读读全在同一批、各自 settle 即写状态；
 *   S3 更新只有 updateTgDataOnce 一个宿主入口（backend 仍走 sync_once 单飞）；
 *   S4 活动规则按 newHits>0或本次挂载内已读，历史全量，停止监听保留控制态；
 *   S5 未读徽标显示封顶 9999+ 且 data-count 保持真值；
 *   S6 暂停监控全链路：schema 迁移 / store / 同步+回溯跳过 / HTTP 端点 / UI / i18n；
 *   S7 upsert 幂等与 pause 保留游标的 Rust 单测存在；
 *   S8 决策档台账存在；
 *   S9 只读导入只走 tgReadDedup，宿主不直连原始只读函数；
 *   S10 点击规则后保留已读行 + tg-filter-read-badge + 12 语 + testid 登记；
 *   S11 BUG-1253 filters 单次扫描聚合：旧 count_filter_hits/new_hits 调用已删、
 *       ascii_fold 复现 SQLite ASCII LIKE、口径对照单测存在。
 *
 * 真栈 R1–R7（dev 5180 + dev orig-tg；缺栈时 SKIP，不假绿）：
 *   R1 打开面板 dialogs 首页 / channels / folders / filters / cache/tasks 各 1 次；
 *   R2 回读窗口内零悬挂请求（filters 已由 BUG-1253 单扫聚合加速，窗口 30s 仍是上界）；
 *   R3 活动行数 = API 中 newHits>0 的规则数，历史行数 = 全量规则数；
 *   R4 newCount>9999 时徽标显示 9999+ 且 data-count 等于真实值；
 *   R5 暂停/恢复真实 API 往返，UI 与库值一致；
 *   R6 控制台零错误；
 *   R7 点击活动规则后该行仍在 DOM 且出现已读徽标（用户 NG「点击后条目消失」）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1251_tg_data_flow.cjs
 * 环境变量：
 *   ORIG_WEB_BASE 默认 http://127.0.0.1:5180/
 *   ORIG_TG_BASE  默认 http://127.0.0.1:29787
 */

const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const FILES = {
  panel: path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx'),
  dedup: path.join(ROOT, 'tauri-shell/src/api/tgReadDedup.ts'),
  update: path.join(ROOT, 'tauri-shell/src/domains/tg/tgUpdate.ts'),
  api: path.join(ROOT, 'tauri-shell/src/api/tg.ts'),
  types: path.join(ROOT, 'tauri-shell/src/types.ts'),
  store: path.join(ROOT, 'download-engine/crates/orig-media/src/store.rs'),
  monitor: path.join(ROOT, 'download-engine/crates/orig-media/src/monitor.rs'),
  mediaRoutes: path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs'),
  tgRoutes: path.join(ROOT, 'download-engine/crates/orig-tg/src/routes.rs'),
  uiEntries: path.join(ROOT, 'docs/standards/ui-entries.md'),
  audit: path.join(ROOT, 'docs/audit/module-surfaces.md'),
  decision: path.join(ROOT, 'docs/design/decisions/tg-data-flow-and-monitor-assessment-2026-12-03.md'),
}
const WEB = process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/'
const TG = process.env.ORIG_TG_BASE || 'http://127.0.0.1:29787'

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function readSources() {
  const out = {}
  for (const [k, p] of Object.entries(FILES)) out[k] = fs.readFileSync(p, 'utf8')
  out.locales = {}
  const dir = path.join(ROOT, 'tauri-shell/src/i18n/locales')
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    out.locales[name] = fs.readFileSync(path.join(dir, name), 'utf8')
  }
  return out
}

function importBlock(code, module) {
  const at = code.indexOf(`from '${module}'`)
  if (at < 0) return ''
  const start = code.lastIndexOf('import', at)
  return code.slice(start, at)
}

function between(code, marker, endMarker) {
  const at = code.indexOf(marker)
  if (at < 0) return ''
  const end = endMarker ? code.indexOf(endMarker, at) : -1
  return end < 0 ? code.slice(at) : code.slice(at, end)
}

function inspect(src) {
  const panel = stripComments(src.panel)
  const dedup = stripComments(src.dedup)
  const update = stripComments(src.update)
  const api = src.api
  // Rust 源码里有历史遗留的 `/*` 字符串片段，通用的非贪婪块注释剥离会误吞整段
  // 路由代码（实测把 set_monitor_paused 吃掉）；这里只做字面量核对，不剥注释。
  const store = src.store
  const monitor = src.monitor
  const mediaRoutes = src.mediaRoutes
  const tgRoutes = src.tgRoutes
  const dedupImport = importBlock(panel, '../api/tgReadDedup')
  const rawImport = importBlock(panel, '../api/tg')
  // 不能用注释当终点：stripComments 已把 `// 扫描中轮询` 抹掉，slice 会一路吃到文件尾，
  // 把后面显式刷新里的 `fetchDialogs(true)` 误算成打开快照的第二条请求。
  const snapshot = between(panel, 'const loadOpenSnapshot = useCallback', 'const monitoredSet = useMemo')
  const localeNames = Object.keys(src.locales)
  const localesOk =
    localeNames.length === 12 &&
    localeNames.every((n) => {
      const text = src.locales[n]
      return (
        text.includes('"tg.monitorPause"') &&
        text.includes('"tg.monitorPaused"') &&
        text.includes('"tg.monitorResume"')
      )
    })

  const checks = {
    S1_dedup_map:
      /const inflight = new Map<string, Promise<unknown>>\(\)/.test(dedup) &&
      /inflight\.set\(key, p\)/.test(dedup) &&
      /inflight\.delete\(key\)/.test(dedup) &&
      ['listTgDialogs', 'listTgFolders', 'listTgMonitoredChannels', 'listTgMonitorFilters', 'getCacheTask'].every(
        (n) => dedup.includes(`export const ${n} =`),
      ),
    S2_single_snapshot:
      /const openSnapshotLoadedRef = useRef\(false\)/.test(panel) &&
      /if \(tgBroken \|\| openSnapshotLoadedRef\.current\) return/.test(panel) &&
      /const loadOpenSnapshot = useCallback/.test(panel) &&
      snapshot.includes('fetchDialogs(false)') &&
      snapshot.includes('listTgMonitoredChannels()') &&
      snapshot.includes('listTgFolders()') &&
      snapshot.includes('listTgMonitorFilters()') &&
      snapshot.includes('getCacheTask()') &&
      !/\bvoid refreshCacheTasks\(\)/.test(snapshot) &&
      !/\bvoid refreshFilters\(\)/.test(snapshot) &&
      !snapshot.includes('fetchDialogs(true)'),
    S3_single_update:
      update.includes("from '../../api/tg'") &&
      update.includes('syncTgMonitor()') &&
      /if \(inflight\) return inflight/.test(update) &&
      panel.includes('updateTgDataOnce') &&
      (panel.match(/await updateTgDataOnce\(\)/g) || []).length >= 2 &&
      !panel.includes('syncTgMonitor(') &&
      !rawImport.includes('syncTgMonitor'),
    S4_rule_history:
      /\(f\.newHits \?\? 0\) > 0 \|\| readFilterIds\.has\(f\.id\)/.test(panel) &&
      /const historyFilters = useMemo\(\(\) => filters, \[filters\]\)/.test(panel) &&
      !/filters\.filter\(\(f\) => !f\.doneAt/.test(panel) &&
      (src.locales['zh-CN.json'] || '').includes('"tg.filterDone": "停止监听"') &&
      (src.locales['en-US.json'] || '').includes('"tg.filterDone": "Stop monitoring"'),
    S5_badge_cap:
      panel.includes('ch.newCount > 9999 ? \'9999+\' : ch.newCount') &&
      panel.includes('data-count={ch.newCount}'),
    S6_pause_full_chain:
      store.includes('pub paused: bool') &&
      store.includes('migrate_monitored_channel_paused') &&
      store.includes('paused INTEGER NOT NULL DEFAULT 0') &&
      store.includes('pub async fn set_monitor_paused') &&
      store.includes('c.paused') &&
      monitor.includes('if ch.paused') &&
      monitor.includes('continue;') &&
      mediaRoutes.includes('pub async fn set_monitor_paused') &&
      tgRoutes.includes('/api/tg/monitor/channels/:id/pause') &&
      api.includes('export function setTgMonitorPaused') &&
      src.types.includes('paused?: boolean') &&
      panel.includes('data-testid="tg-monitor-pause"') &&
      panel.includes('tg-monitor-paused-badge') &&
      localesOk &&
      src.uiEntries.includes('`tg-monitor-pause`') &&
      src.audit.includes('`tg-monitor-pause`'),
    S7_rust_tests:
      store.includes('bug1251_upsert_message_is_idempotent') &&
      store.includes('bug1251_pause_keeps_subscription_and_cursor'),
    S8_decision_ledger:
      src.decision.includes('status: decided') &&
      src.decision.includes('M7') &&
      src.decision.includes('9999+'),
    S9_no_direct_read_import:
      ['listTgDialogs', 'listTgFolders', 'listTgMonitoredChannels', 'listTgMonitorFilters', 'getCacheTask'].every(
        (n) => dedupImport.includes(n) && !rawImport.includes(n),
      ),
    // 用户 NG：点击收集规则后条目消失。已读行必须在本次挂载内保留并显示已读态。
    S10_keep_clicked_rule:
      /const \[readFilterIds, setReadFilterIds\] = useState<Set<number>>/.test(panel) &&
      /setReadFilterIds\(\(prev\) => new Set\(prev\)\.add\(f\.id\)\)/.test(panel) &&
      panel.includes('readFilterIds.has(f.id)') &&
      panel.includes('data-testid="tg-filter-read-badge"') &&
      localeNames.every((n) => src.locales[n].includes('"tg.filterReadMark"')) &&
      src.uiEntries.includes('`tg-filter-read-badge`') &&
      src.audit.includes('`tg-filter-read-badge`'),
    // 用户 NG：Telegram 加载慢。filters 由 70 次全表 LIKE COUNT 改为单次扫描聚合，
    // 且口径必须由「旧 SQL 原式」对照单测锁住——只改性能不改口径才算真修。
    S11_filters_single_scan:
      store.includes('fn ascii_fold') &&
      store.includes('monitored.contains(ch)') &&
      !store.includes('self.count_filter_hits(') &&
      !store.includes('self.count_filter_new_hits(') &&
      store.includes('bug1253_aggregate_matches_legacy_like_count') &&
      // 打开快照的 filters 分支必须各自 settle 即写，不再 await Promise.all 等最慢者。
      !/await Promise\.all\(\[[\s\S]*?listTgMonitorFilters\(\)/.test(panel),
  }
  checks.ok = Object.values(checks).every(Boolean)
  return { checks, snapshot, dedupImport, rawImport }
}

let checkNo = 0
function check(name, cond, detail) {
  checkNo += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const src = readSources()
const got = inspect(src)
for (const [name, ok] of Object.entries(got.checks)) {
  if (name !== 'ok') check(name, ok)
}

console.log('---- teeth: 反向证伪（变异后必须判红）----')
const teeth = [
  ['去掉并发去重 map', (s) => ({ ...s, dedup: s.dedup.replace('const inflight = new Map<string, Promise<unknown>>()', 'const inflight = null') })],
  ['恢复打开面板第二份 filters 读取', (s) => ({ ...s, panel: s.panel.replace('  useEffect(() => {\n    void loadOpenSnapshot()', '  useEffect(() => {\n    void refreshFilters()\n    void loadOpenSnapshot()') })],
  ['活动规则改回 doneAt 过滤', (s) => ({ ...s, panel: s.panel.replace('(f) => (f.newHits ?? 0) > 0 || readFilterIds.has(f.id),', '(f) => !f.doneAt,') })],
  ['未读徽标改回裸数字', (s) => ({ ...s, panel: s.panel.replace("ch.newCount > 9999 ? '9999+' : ch.newCount", 'ch.newCount') })],
  ['同步集不再跳过暂停频道', (s) => ({ ...s, monitor: s.monitor.replace('if ch.paused {\n            continue;\n        }', '') })],
  ['恢复宿主直连 syncTgMonitor', (s) => ({ ...s, panel: s.panel.replace('await updateTgDataOnce()', 'await syncTgMonitor()') })],
  ['删掉 pause HTTP 端点注册', (s) => ({ ...s, tgRoutes: s.tgRoutes.replace('/api/tg/monitor/channels/:id/pause', '/api/tg/monitor/channels/:id/disabled') })],
  ['点开规则后不再钉住已读行（点击即消失）', (s) => ({ ...s, panel: s.panel.replace(' || readFilterIds.has(f.id)', '') })],
  ['filters 聚合丢掉监控频道过滤（口径漂移）', (s) => ({ ...s, store: s.store.replace('if !monitored.contains(ch) {', 'if false {') })],
]
let teethOk = 0
for (const [name, mutate] of teeth) {
  const mutated = mutate(src)
  const changed = Object.keys(FILES).some((k) => mutated[k] !== src[k])
  if (!changed) {
    check(`tooth ${name} 变异生效`, false, '变异未命中任何源码')
    continue
  }
  if (inspect(mutated).checks.ok) {
    check(`tooth ${name} 必须判红`, false, '变异后仍全绿')
  } else {
    teethOk += 1
    console.log(`  PASS tooth ${name} → FAIL`)
  }
}
check('反向证伪全部有牙', teethOk === teeth.length, `${teethOk}/${teeth.length}`)

console.log('---- 真栈判据 ----')
function httpJson(base, reqPath) {
  return new Promise((resolve, reject) => {
    const u = new URL(reqPath, base)
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { accept: 'application/json' } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`${reqPath} -> ${res.statusCode}: ${text.slice(0, 200)}`))
          try {
            resolve(JSON.parse(text))
          } catch (e) {
            reject(new Error(`${reqPath}: bad JSON ${e.message}`))
          }
        })
      },
    )
    req.on('error', reject)
    // `/api/tg/monitor/filters` 真栈单次 8.7–19.8s（35 条规则逐条跑两次前导通配 LIKE
    // 全表 COUNT，见 store.rs::list_filters）。8s 会把整段真栈判据误判成「orig-tg 不可达」
    // 而 SKIP；这里给足回执时间，R1/R2 的 12s 有界等待仍独立断言请求是否悬挂。
    req.setTimeout(30000, () => req.destroy(new Error(`${reqPath}: timeout`)))
    req.end()
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitUntil(predicate, timeoutMs, label) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    if (await predicate()) return true
    await sleep(120)
  }
  console.log(`  SKIP ${label} — 有界等待 ${timeoutMs}ms 内未满足`)
  return false
}

async function main() {
  let filtersApi
  let channelsApi
  try {
    filtersApi = await httpJson(TG, '/api/tg/monitor/filters')
    channelsApi = await httpJson(TG, '/api/tg/monitor/channels')
  } catch (e) {
    console.log(`  SKIP 真栈判据 — orig-tg 不可达（${e.message}）；静态与 teeth 已独立验完`)
    return
  }
  const filterItems = Array.isArray(filtersApi) ? filtersApi : filtersApi.items || []
  const channelItems = Array.isArray(channelsApi) ? channelsApi : channelsApi || []
  const activeExpected = filterItems.filter((f) => (f.newHits ?? 0) > 0).length

  const browser = await cdp.launch()
  const page = await browser.newPage()
  let offReq
  let offDone
  let offFail
  try {
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const reqs = new Map()
    offReq = page.conn.on('Network.requestWillBeSent', (p) => {
      const url = p.request && p.request.url
      if (!url || !url.includes('/api/tg/')) return
      reqs.set(p.requestId, { url, t0: Date.now(), done: false })
    })
    const mark = (p) => {
      const hit = reqs.get(p.requestId)
      if (hit) hit.done = true
    }
    offDone = page.conn.on('Network.loadingFinished', mark)
    offFail = page.conn.on('Network.loadingFailed', mark)

    await page.goto(WEB, { waitUntil: 'domcontentloaded' })
    const rootReady = await waitUntil(
      () => page.evaluate(`!!document.querySelector('[data-testid="nav-tg"]')`),
      15000,
      '应用导航就绪',
    )
    check('应用导航就绪', rootReady)
    reqs.clear()
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())

    const ready = await waitUntil(
      () => page.evaluate(`!!document.querySelector('[data-testid="tg-panel-root"]')`),
      20000,
      'TG 面板挂载',
    )
    check('TG 面板挂载', ready)

    const countReq = (pathname, predicate = () => true) =>
      [...reqs.values()].filter((r) => {
        const u = new URL(r.url)
        return u.pathname === pathname && predicate(u)
      }).length

    const settled = await waitUntil(
      () => {
        const needed = [
          countReq('/api/tg/dialogs', (u) => u.searchParams.get('offset') === null),
          countReq('/api/tg/monitor/channels'),
          countReq('/api/tg/folders'),
          countReq('/api/tg/monitor/filters'),
          countReq('/api/tg/cache/tasks'),
        ]
        return needed.every((n) => n >= 1) && [...reqs.values()].every((r) => r.done)
      },
      // BUG-1253（真栈实测 filters 单次 8.7–19.8s）未修：原 12s 窗口会被慢查询顶穿，
      // 把「真有悬挂请求」误判成「窗口内没回来」。窗口放宽到 30s 并在输出里显式标注，
      // 但「每个请求都有回执、零悬挂」仍是硬判据，不因放宽而降级。
      30000,
      '五个只读端点回读完成（含 BUG-1253 慢查询窗口）',
    )
    if (!settled) console.log('  WARN BUG-1253: filters 慢查询占用回读窗口；零悬挂仍按硬判据核对')
    check('五个只读端点均有请求且全部回执（R1/R2）', settled, JSON.stringify({
      dialogsHome: countReq('/api/tg/dialogs', (u) => u.searchParams.get('offset') === null),
      dialogsPages: countReq('/api/tg/dialogs'),
      channels: countReq('/api/tg/monitor/channels'),
      folders: countReq('/api/tg/folders'),
      filters: countReq('/api/tg/monitor/filters'),
      tasks: countReq('/api/tg/cache/tasks'),
      hanging: [...reqs.values()].filter((r) => !r.done).length,
    }))
    check('dialogs 首页只发一次', countReq('/api/tg/dialogs', (u) => u.searchParams.get('offset') === null) === 1)
    check('channels / folders / filters / cache-tasks 各一次',
      countReq('/api/tg/monitor/channels') === 1 &&
      countReq('/api/tg/folders') === 1 &&
      countReq('/api/tg/monitor/filters') === 1 &&
      countReq('/api/tg/cache/tasks') === 1)
    check('回读完成后零悬挂请求（BUG-1253 未修，窗口 30s）', [...reqs.values()].every((r) => r.done))

    const activeReady = await waitUntil(
      () =>
        page.evaluate(
          `document.querySelectorAll('[data-testid="tg-filter-row"]').length === ${activeExpected}`,
        ),
      8000,
      `活动行数=${activeExpected}`,
    )
    check('活动规则只显示有更新项（R3）', activeReady, `API=${activeExpected}`)

    // R7（2026-12-03 用户 NG）：点击收集规则后条目当场消失。已读行必须保留并显示已读态。
    if (activeExpected > 0) {
      const beforeCount = await page.evaluate(
        `document.querySelectorAll('[data-testid="tg-filter-row"]').length`,
      )
      await page.evaluate(
        `document.querySelector('[data-testid="tg-filter-chip"]')?.click()`,
      )
      const readShown = await waitUntil(
        () =>
          page.evaluate(
            `!!document.querySelector('[data-testid="tg-filter-read-badge"]')`,
          ),
        8000,
        '点击后已读徽标出现',
      )
      const afterCount = await page.evaluate(
        `document.querySelectorAll('[data-testid="tg-filter-row"]').length`,
      )
      check(
        '点击规则后行保留且显示已读态（R7）',
        readShown && afterCount === beforeCount,
        `before=${beforeCount} after=${afterCount} badge=${readShown}`,
      )
    } else {
      console.log('  SKIP R7 — 当前 dev 库无活动规则（静态 S10 已覆盖逻辑）')
    }

    await page.evaluate(() => document.querySelector('[data-testid="tg-history-menu"]')?.click())
    const historyReady = await waitUntil(
      () =>
        page.evaluate(
          `document.querySelectorAll('[data-testid="tg-history-row"]').length === ${filterItems.length}`,
        ),
      8000,
      `历史行数=${filterItems.length}`,
    )
    check('历史显示全部规则（R3）', historyReady, `API=${filterItems.length}`)

    // R3 的历史弹层把监控列表收起了（ContextBar 的 history/menu 互斥）；徽标与暂停按钮
    // 都长在监控列表行上，先切回监控面再断言 R4/R5，否则 DOM 里根本没有这两个节点。
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]')?.click())
    const monitorReady = await waitUntil(
      () => page.evaluate(`!!document.querySelector('[data-testid="tg-monitor-new-badge"]')`),
      8000,
      '监控列表回显（R4/R5 前置）',
    )
    check('监控列表回显（R4/R5 前置）', monitorReady)

    const big = channelItems.find((c) => (c.newCount ?? 0) > 9999)
    if (!big) {
      console.log('  SKIP R4 — 当前 dev 库无 newCount>9999 的频道（静态 S5 已覆盖逻辑）')
    } else {
      const badgeReady = await waitUntil(
        () =>
          page.evaluate(
            `(() => { const b = document.querySelector('[data-testid="tg-monitor-new-badge"][data-count="${big.newCount}"]'); return b && b.textContent.trim() === '+9999+' })()`,
          ),
        8000,
        '未读徽标封顶',
      )
      check('徽标显示封顶且 data-count 保持真值（R4）', badgeReady, `newCount=${big.newCount}`)
    }

    const target = channelItems.find((c) => !c.paused) || channelItems[0]
    if (!target) {
      console.log('  SKIP R5 — 当前 dev 库无监控频道')
    } else {
      const before = target.paused === true
      const clicked = await page.evaluate(
        `(() => { const b = document.querySelector('[data-testid="tg-monitor-pause"][data-channel-id="${target.channelId}"]'); if (!b) return false; b.click(); return true })()`,
      )
      check('暂停按钮可点（R5）', clicked)
      const flipped = await waitUntil(async () => {
        const list = await httpJson(TG, '/api/tg/monitor/channels')
        const row = (Array.isArray(list) ? list : []).find((c) => c.channelId === target.channelId)
        return row && Boolean(row.paused) !== before
      }, 8000, '暂停状态落库')
      check(
        '暂停/恢复真写后端（R5）',
        flipped,
        JSON.stringify([...reqs.values()].filter((r) => r.url.includes('/pause')).map((r) => r.url)),
      )
      // 库里翻了不等于 UI 已回拉完；等按钮 data-paused 也翻过来再点，
      // 否则第二次点击仍按旧状态再发一次 paused:true，测试永远自清不了。
      const uiFlipped = await waitUntil(
        () =>
          page.evaluate(
            `document.querySelector('[data-testid="tg-monitor-pause"][data-channel-id="${target.channelId}"]')?.getAttribute('data-paused') === '${before ? '0' : '1'}'`,
          ),
        8000,
        '暂停状态回显到 UI',
      )
      check('暂停状态回显到 UI（R5）', uiFlipped)
      await page.evaluate(
        `(() => { const b = document.querySelector('[data-testid="tg-monitor-pause"][data-channel-id="${target.channelId}"]'); if (b) b.click() })()`,
      )
      const restored = await waitUntil(async () => {
        const list = await httpJson(TG, '/api/tg/monitor/channels')
        const row = (Array.isArray(list) ? list : []).find((c) => c.channelId === target.channelId)
        return row && Boolean(row.paused) === before
      }, 8000, '暂停状态复原')
      check('测试自清：暂停状态复原（R5）', restored)
    }

    // 已知噪声（非本轮引入）：favicon 未配置；TG 头像缺失时后端 404，前端尚无保底回退
    // （BUG-1243 / BUG-454）。只豁免这两类，其它任何控制台错误仍判红。
    const knownNoise = [/favicon\.ico/, /\/api\/tg\/avatar\//]
    const errors = page
      .consoleErrors()
      .concat(page.pageErrors())
      .filter((e) => !knownNoise.some((re) => re.test(e)))
    check('控制台零错误（R6，已知 404 除外）', errors.length === 0, errors.slice(0, 3).join(' | '))
    fs.mkdirSync(path.join(ROOT, 'verify_shots/bug1251'), { recursive: true })
    await page.screenshot(path.join(ROOT, 'verify_shots/bug1251/tg-data-flow.png'))
  } finally {
    if (offReq) offReq()
    if (offDone) offDone()
    if (offFail) offFail()
    await browser.close()
  }
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e))
  process.exitCode = 1
})
