'use strict'

/**
 * BUG-1147 运行时验收（不写库）：写完成事件必须清剧集目录会话缓存。
 *
 * 与 verify_bug1147_series_cache.cjs（静态契约+反向变异）互补：本脚本在真实
 * 运行的页面里，通过 dev store 注入一条 cache 任务 activity 行的 running→done
 * 跃迁，观察 `series:list:all` 这份无 TTL 会话缓存是否被清 —— 证明终态钩子不是
 * 只在源码里"看起来对"，而是真的在运行时执行。
 *
 * 不写真库、不发入库请求：activityRows 是 store 的聚合面，SSE 差分与本地注入
 * 走同一条派生链（TgPanel useEffect → cacheTask → terminalInPlace）。
 *
 * 判据：
 *   R1 进 TG 域成功（nav-tg 高亮）
 *   R2 预填 series:list:all 缓存后 peek 有值
 *   R3 注入 running 任务（无缓存失效）：peek 仍有值（证明 progress 不误清）
 *   R4 同 id 注入 done（写完成）：peek 变 undefined（核心）
 *   R5 series:detail:* 缓存同样被清
 *   R6 新任务 id 的首次终态（无 running 前序）不误触发——prev.id 同 id 判据
 *
 * Run: node verify/verify_bug1147_runtime.cjs
 */
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SHOTS = path.resolve(__dirname, '..', '..', 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) {
    pass++
    console.log(`PASS ${name}${detail ? '  ' + detail : ''}`)
  } else {
    fail++
    console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`)
  }
}

const taskRow = (id, status) => ({
  id: `tg:${id}`,
  kind: 'cache',
  name: 'BUG1147验收剧',
  groupKey: `g:0:${id}`,
  messageIds: [id],
  priority: 0,
  unit: 'item',
  total: 1,
  done: status === 'done' ? 1 : 0,
  speed: null,
  progress: status === 'done' ? 100 : 0,
  status,
  actions: [],
  control: {},
  updated_at: Date.now() / 1000,
  error: null,
})

;(async () => {
  const browser = await cdp.launch({ headless: true })
  const page = await browser.newPage()
  const errors = []
  try {
    await page.goto(APP, { timeout: 30000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), {
      timeout: 20000,
    })
    await page.click('[data-testid="nav-tg"]')
    await page.waitForFunction(() => !!window.__origStore, { timeout: 20000 })
    check('R1 进 TG 域 + dev store 可用', true)

    // 在页面里动态 import 真实的 fetchCache 模块，并用它预填缓存 + 读回。
    const setup = await page.evaluate(async () => {
      const fc = await import('/src/lib/fetchCache.ts')
      window.__fc = fc
      fc.invalidateCache() // 干净起点
      await fc.cached(fc.cacheKey.seriesList(null), async () => [{ id: 999999, title: '预填哨兵' }])
      await fc.cached(fc.cacheKey.seriesDetail(999999), async () => ({ id: 999999, title: '预填详情' }))
      window.__origStore.setState({ activityRows: {} })
      return {
        listBefore: !!fc.peek(fc.cacheKey.seriesList(null)),
        detailBefore: !!fc.peek(fc.cacheKey.seriesDetail(999999)),
      }
    })
    check('R2 预填目录/详情缓存', setup.listBefore && setup.detailBefore, JSON.stringify(setup))

    // running 阶段：进度变化不得清缓存。
    await page.evaluate((row) => {
      window.__origStore.setState({ activityRows: { [row.id]: row } })
    }, taskRow(880001, 'running'))
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)))
    const afterRunning = await page.evaluate(() => ({
      list: !!window.__fc.peek(window.__fc.cacheKey.seriesList(null)),
    }))
    check('R3 running 阶段不误清缓存', afterRunning.list)

    // done 阶段：同 id 写完成 ⇒ 终态钩子必须清目录 + 详情缓存。
    await page.evaluate((row) => {
      window.__origStore.setState({ activityRows: { [row.id]: row } })
    }, taskRow(880001, 'done'))
    await page.waitForFunction(() => !window.__fc.peek(window.__fc.cacheKey.seriesList(null)), {
      timeout: 8000,
    })
    const afterDone = await page.evaluate(() => ({
      list: !!window.__fc.peek(window.__fc.cacheKey.seriesList(null)),
      detail: !!window.__fc.peek(window.__fc.cacheKey.seriesDetail(999999)),
    }))
    check('R4 同 id running→done 清目录缓存', !afterDone.list)
    check('R5 同 id running→done 清详情缓存', !afterDone.detail)
    await page.screenshot(path.join(SHOTS, 'bug1147_runtime_cache_invalidated.png'))

    // R6：新 id 直接以终态出现（无 running 前序）不误触发 —— prev.id 同 id 判据。
    const r6 = await page.evaluate(async () => {
      const fc = window.__fc
      await fc.cached(fc.cacheKey.seriesList(null), async () => [{ id: 999998, title: '哨兵2' }])
      const before = !!fc.peek(fc.cacheKey.seriesList(null))
      return { before }
    })
    await page.evaluate((row) => {
      window.__origStore.setState({ activityRows: { [row.id]: row } })
    }, taskRow(880002, 'done'))
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)))
    const r6After = await page.evaluate(() => !!window.__fc.peek(window.__fc.cacheKey.seriesList(null)))
    check('R6 新任务首次终态（无 running 前序）不误清', r6.before && r6After, JSON.stringify({ ...r6, after: r6After }))

    // 只认真正的 JS 异常（pageErrors）；console 里的资源 404（favicon / TG 头像）
    // 是无关数据源噪声，不属于本次改动引入的回归。
    const jsErrors = errors.concat(await page.pageErrors())
    check('R7 页面无 JS 异常', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '))
  } catch (e) {
    fail++
    console.log('FAIL 运行时异常 — ' + (e && e.stack ? e.stack : String(e)))
    try {
      await page.screenshot(path.join(SHOTS, 'bug1147_runtime_error.png'))
    } catch {}
  } finally {
    await browser.close()
  }
  console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  process.exit(fail > 0 ? 1 : 0)
})()
