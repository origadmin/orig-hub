'use strict'
/**
 * BUG-505 验收：「立即同步问题明显」的根 —— 同一件事被多个驱动者重复触发。
 *
 * 用户原话：「为什么那么多轮询，后台一个，前端等通知不行吗？手动请求应该页面
 * 整体提供一个刷新按钮就行了。」
 *
 * 这条脚本要证明的是**三件可观察的事实**，不是「代码看起来改了」：
 *
 *   ① **后台只有一个**：daemon 的 `/api/events` 真的会广播 `activity` 事件
 *      （订阅 3s 内必到一次 —— 探测任务启动后第一次指纹一定算「变化」）。
 *   ② **前端等通知，不空转**：进入 TG 域后静置 20s，页面自身发出的
 *      `/api/activity`、`/api/tg/cache/tasks` 请求数 ≤ 1（只允许首拉）。
 *      旧实现这里是 4-7 次（5s / 60s / 自调度三套定时器叠加）。
 *   ③ **手动刷新有且只有一处**：`global-refresh` 存在、可点，点一次真的发请求。
 *
 * 判据全部读真实运行栈（`performance.getEntriesByType('resource')` 是浏览器自己
 * 记的网络事实，不依赖被测代码自报）。
 *
 * 变异对照（禁恒绿）：`--mutation` 会在页面里塞一条 3s 定时器打 `/api/activity`
 * —— 复现「前端自己轮询」的旧行为，② 必须失败。
 *
 * 用法：node tauri-shell/verify/accept_event_driven_505.cjs [--mutation]
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'
const MUTATE = process.argv.includes('--mutation')
const SRC = path.resolve(__dirname, '..', 'src')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

/** 静态事实：这三个文件里不该再有 setInterval（数据轮询已由事件取代）。 */
const STATIC_FILES = [
  'components/TgPanel.tsx',
  'domains/download/useIngestGroups.ts',
  'components/CacheManagerDialog.tsx',
]

;(async () => {
  // ── ① 静态：数据轮询定时器归零（保留的只有纯 UI 定时，如定位 tick / 播放进度） ──
  const offenders = []
  for (const rel of STATIC_FILES) {
    const code = fs.readFileSync(path.join(SRC, rel), 'utf8')
    const hits = code
      .split('\n')
      .map((line, i) => ({ line: line.trim(), no: i + 1 }))
      .filter((x) => /setInterval|setTimeout\(/.test(x.line) && !/^\s*\/\//.test(x.line))
    /*
     * 只关心「周期性打数据接口」的定时器。TgPanel 里还留着一个 setInterval：
     * 消息定位的 tick（`LOCATE_TICK_MS`）—— 它是有界等待循环（等面板就绪后翻页，
     * 找到就停），既不读网络也不用固定节奏刷新数据，不属于本 BUG 的范围。
     * 允许它，但**只允许这一种**：出现第二个 setInterval 或换了用途就失败。
     */
    const intervals = hits.filter(
      (x) => /setInterval/.test(x.line) && !/LOCATE_TICK_MS/.test(x.line),
    )
    if (intervals.length) offenders.push(`${rel}:${intervals.map((x) => x.no).join(',')}`)
  }
  check(
    '505-① 三个数据面文件里 setInterval 归零（前端不再自排轮询）',
    offenders.length === 0,
    offenders.length ? offenders.join(' | ') : '0 处',
  )

  // ── ② 后台唯一驱动：daemon SSE 真的广播 activity ──
  let sseActivity = 0
  let sseErr = null
  let ac = null
  try {
    ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 8000)
    const res = await fetch(`${DAEMON}/api/events`, {
      headers: { Accept: 'text/event-stream' },
      signal: ac.signal,
    })
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      if (/event:\s*activity/.test(buf)) {
        sseActivity += 1
        break
      }
    }
    clearTimeout(timer)
    ac.abort()
  } catch (e) {
    sseErr = e instanceof Error ? e.message : String(e)
  }
  check(
    '505-② daemon 通过 /api/events 广播 activity 事件（后台唯一驱动）',
    sseActivity > 0,
    sseActivity > 0 ? `收到 ${sseActivity} 次` : `5s 内未收到 (${sseErr ?? 'no event'})`,
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(4000)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-tg"]')?.click()
    })
    await sleep(3000)

    if (MUTATE) {
      // 还原旧行为：页面自己每 3s 拉一次活动快照
      await page.evaluate(() => {
        window.__mut = setInterval(() => {
          void fetch('http://127.0.0.1:19786/api/activity?scope=all').catch(() => {})
        }, 3000)
      })
      console.log('  [mutation] 已在页面里注入 3s 定时器打 /api/activity')
    }

    // ── ③ 静置 20s：页面自身发出的数据请求数 ──
    await page.evaluate(() => performance.clearResourceTimings())
    await sleep(20_000)
    const counts = await page.evaluate(() => {
      const urls = performance.getEntriesByType('resource').map((e) => e.name)
      const count = (re) => urls.filter((u) => re.test(u)).length
      return {
        activity: count(/\/api\/activity/),
        cacheTasks: count(/\/api\/tg\/cache\/tasks/),
        downloads: count(/\/api\/downloads/),
        events: count(/\/api\/events/),
        total: urls.length,
      }
    })
    check(
      '505-③ 静置 20s：页面零轮询（/api/activity ≤1）',
      counts.activity <= 1,
      `activity=${counts.activity} cacheTasks=${counts.cacheTasks} downloads=${counts.downloads} events=${counts.events}`,
    )
    check(
      '505-③b 静置 20s：TG 缓存任务端点零轮询（≤1）',
      counts.cacheTasks <= 1,
      `cacheTasks=${counts.cacheTasks}`,
    )

    // ── ④ 页面级刷新按钮存在且真的发请求 ──
    const btn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="global-refresh"]')
      if (!b) return { found: false }
      const r = b.getBoundingClientRect()
      return {
        found: true,
        visible: r.width > 0 && r.height > 0,
        label: b.getAttribute('aria-label') || b.getAttribute('title') || '',
      }
    })
    check(
      '505-④ 页面级刷新按钮存在且可见',
      btn.found && btn.visible,
      JSON.stringify(btn),
    )

    if (btn.found) {
      await page.evaluate(() => performance.clearResourceTimings())
      await page.evaluate(() => {
        document.querySelector('[data-testid="global-refresh"]')?.click()
      })
      await sleep(2500)
      const after = await page.evaluate(() => {
        const urls = performance.getEntriesByType('resource').map((e) => e.name)
        return {
          activity: urls.filter((u) => /\/api\/activity/.test(u)).length,
          downloads: urls.filter((u) => /\/api\/downloads/.test(u)).length,
        }
      })
      check(
        '505-④b 点一次刷新真的重取（activity 或 downloads ≥1）',
        after.activity + after.downloads >= 1,
        JSON.stringify(after),
      )
    }

    const fatals = page.pageErrors ? page.pageErrors() : []
    check('无未捕获页面异常', fatals.length === 0, fatals.slice(0, 2).join(' | ') || 'none')

    const shot = path.join(
      os.tmpdir(),
      `bug505-eventdriven-${MUTATE ? 'mutation' : 'fixed'}.png`,
    )
    await page.screenshot(shot)
    console.log(`  [shot] ${shot}`)
  } finally {
    await browser.close()
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
