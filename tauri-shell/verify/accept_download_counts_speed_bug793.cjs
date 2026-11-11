'use strict'
/**
 * BUG-793 验收（真实栈 + 真实浏览器 + 受控故障窗口 + 牙齿）。
 *
 * 用户 2026-11-04 原文：
 *   「速度显示有问题: -排队中 ? 怎么2个状态? 还有这里显示已下载8条,
 *     但是下载总览中显示 0/9」
 *
 * 根因（真栈取证定稿）：
 *   ① 速度槽把「速度 -」（无读数占位）与「排队中」（队列状态）塞进同一个 span
 *      ⇒ 一个槽两个互斥状态。且 `useIngestGroups.toCacheTask` 白名单漏透传
 *      `progressAt/progressBytes/progressBytesTotal` ⇒ 速度恒算不出来，占位恒在。
 *   ② 明细 Sheet 用 `manifest.entries.hasBytes`（字节事实，8/9）报「已下载 8」，
 *      折叠行用 `cache_task.done/total`（本批次任务计数，排队时 0/9）报「0/9」，
 *      两个维度都叫「条数」⇒ 同一入库对象两处矛盾。
 *
 * 修复：条数收口到 `ingestEntryCounts` 唯一真源（折叠行只报总数）；速度槽
 *   互斥二选一（有速度显示速度，无速度只显示原因）；字节心跳补透传。
 *
 * 判据（★ = 有牙）：
 *   A0  真栈 `/api/downloads` 快照可读
 *   A1  受控 fixture 生效：下载页恰好一个入库组（queued / done=0 / total=9）
 *   B1 ★ 速度槽只有一个状态（不含「速度 - 排队中」这种双状态串）
 *   B2 ★ 明细 Sheet 条数 = [9, 8, 1]（总/已下载/待下载）
 *   B3 ★ 折叠行不含 `done/total` 形态，只报一个总数
 *   B4 ★ 折叠行总数与 Sheet 总数一致
 *   牙齿 `--teeth`：断言前把速度槽改回「速度 - 排队中」、折叠行改回「0 / 9 条」
 *       （装回旧实现的可观测输出）⇒ B1/B3/B4 必红。
 *
 * 数据安全：只读接口；网络层注入只在**本页浏览器**生效，不写库、不改服务端。
 */
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug793')
fs.mkdirSync(SHOTS, { recursive: true })

const ENGINE = process.env.BUG793_ENGINE || 'http://127.0.0.1:19786'
const UI = process.env.BUG793_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 15000 }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: buf ? JSON.parse(buf) : null }) }
        catch { resolve({ status: res.statusCode, json: null, raw: buf }) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('timeout')))
  })
}

async function clickSel(page, sel, { timeout = 25000, index = 0 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate(({ s, i }) => {
      const el = document.querySelectorAll(s)[i]
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, { s: sel, i: index })
    if (hit) return true
    await delay(250)
  }
  return false
}
async function waitFor(page, sel, timeout = 30000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

const numbersOf = (s) => (s.match(/\d+/g) || []).map(Number)

;(async () => {
  /* 以真栈快照为骨架造受控 fixture：字段齐全，只把目标行改造成用户截图的形态。 */
  const snap = await httpJson(`${ENGINE}/api/downloads`)
  check('A0 real /api/downloads snapshot readable', snap.status === 200 && snap.json != null,
    `status=${snap.status}`)
  if (!snap.json) { console.log('SUMMARY checks=1 failed=1 (no fixture)'); process.exit(1) }

  const fixture = JSON.parse(JSON.stringify(snap.json))
  const base = (fixture.tasks || []).find((t) => t.kind === 'cache')
  if (!base) { console.log('SUMMARY checks=1 failed=1 (no cache row)'); process.exit(1) }
  const row = {
    ...base,
    status: 'queued',
    done: 0,
    total: 9,
    error: undefined,
    /* 老读数：speedFresh=false，旧实现必然落到「速度 -」+「排队中」双状态 */
    progressAt: Date.now() - 60_000,
    progressBytes: 0,
    progressBytesTotal: null,
    itemBytes: undefined,
    itemBytesTotal: undefined,
  }
  fixture.tasks = [row]

  const nativeId = Number(row.control && row.control.native_id) || 230
  const items = {
    chatId: row.chatId,
    taskIds: [nativeId],
    total: 9,
    slotted: 0,
    registeredUnslotted: 9,
    missing: 0,
    imageCount: 0,
    entries: Array.from({ length: 9 }, (_, i) => ({
      messageId: (row.messageIds && row.messageIds[i]) || 90000 + i,
      state: 'registered_unslotted',
      hasBytes: i < 8,
      fileName: `item-${i}.mp4`,
      mediaType: 'video',
      size: 1024 * 1024,
      msgDate: Math.floor(Date.now() / 1000) - 3600,
    })),
  }

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.conn.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const FIXTURE = ${JSON.stringify(fixture)};
        const ITEMS = ${JSON.stringify(items)};
        /* SSE 差分会在快照之后覆盖 store ⇒ 用 stub 掐断事件源，让受控快照成为唯一真源。
           这是「故障窗口注入」，只在本次浏览器会话生效。 */
        window.EventSource = class {
          constructor(url) { this.url = url; this.readyState = 1; this.onopen = null; this.onmessage = null; this.onerror = null }
          addEventListener() {}
          removeEventListener() {}
          close() { this.readyState = 2 }
        };
        const of = window.fetch;
        window.fetch = async function (...a) {
          const u = String((a[0] && (a[0].url || a[0])) || '');
          if (u.includes('/api/downloads')) {
            return new Response(JSON.stringify(FIXTURE), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (/\\/api\\/tg\\/cache\\/tasks\\/\\d+\\/items/.test(u)) {
            return new Response(JSON.stringify(ITEMS), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return of.apply(this, a);
        };
      })();`,
    }, { sessionId: page.sessionId })

    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-download"]', 40000)
    await clickSel(page, '[data-testid="nav-download"]')
    /* 打开明细的锚点是整行 `ingest-group-row`（TaskRow 的 onClick=onOpenDetail）；
       旧脚本里的 `ingest-group-header` 早已不在 DOM 中，别照抄。 */
    const groups = await waitFor(page, '[data-testid="ingest-group-row"]', 40000)
    check('A1 controlled fixture drives exactly one ingest group', groups === 1, `groups=${groups}`)

    /* 点整行打开明细 Sheet。 */
    await clickSel(page, '[data-testid="ingest-group-row"]')
    await waitFor(page, '[data-testid="ingest-detail-sheet"]', 25000)
    await waitFor(page, '[data-testid="ingest-sheet-entry"]', 25000)

    if (TEETH) {
      /* 装回旧实现的可观测输出：速度槽双状态 + 折叠行 done/total。 */
      await page.evaluate(() => {
        const s = document.querySelector('[data-testid="ingest-sheet-speed"]')
        if (s) s.textContent = '速度 - 排队中'
        const g = document.querySelector('[data-testid="ingest-group-progress"]')
        if (g) g.textContent = '0 / 9 条'
      })
    }

    const dom = await page.evaluate(() => {
      const txt = (sel) => {
        const el = document.querySelector(sel)
        return el ? el.textContent.trim() : null
      }
      const slot = document.querySelector('[data-testid="ingest-sheet-speed"]')
      return {
        speed: txt('[data-testid="ingest-sheet-speed"]'),
        /* BUG-922：固定值槽 = 静态标题 + 一个值（data-value）。
           新的合法形态是「速度 排队中」，标题和值都出现不再是双状态。 */
        speedLabel: slot?.querySelector('span')?.textContent.trim() ?? null,
        speedValue: slot?.getAttribute('data-value') ?? null,
        count: txt('[data-testid="ingest-sheet-count"]'),
        group: txt('[data-testid="ingest-group-progress"]'),
        entries: document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length,
      }
    })

    /* B1：槽里只能有**一个状态**（标题 + 值）；不许「速度 - 排队中」把
       `—` 占位与队列原因拼成两个互斥状态（BUG-793 原病机）。
       2026-11-11 强制标准下「速度 —」是合法单状态，不能再用裸正则禁掉。 */
    const speedBad =
      !dom.speed || !dom.speedLabel || !dom.speedValue ||
      /[-—]\s*排队中/.test(dom.speed) ||
      /排队中\s*[-—]/.test(dom.speed) ||
      /速度\s*[-—]\s*排队中/.test(dom.speed)
    check('B1 ★ speed slot holds exactly one state (no "- 排队中" double state)',
      !speedBad, `speed=${JSON.stringify(dom.speed)} label=${JSON.stringify(dom.speedLabel)} value=${JSON.stringify(dom.speedValue)}`)
    check('B1b ★ fixed slot keeps static label + value pair',
      dom.speedLabel === '速度' && !!dom.speedValue,
      `label=${JSON.stringify(dom.speedLabel)} value=${JSON.stringify(dom.speedValue)}`)

    const sheetNums = dom.count ? numbersOf(dom.count) : []
    check('B2 ★ sheet count = total 9 / downloaded 8 / pending 1 (byte truth)',
      sheetNums.length === 3 && sheetNums[0] === 9 && sheetNums[1] === 8 && sheetNums[2] === 1,
      `count=${JSON.stringify(dom.count)} nums=${JSON.stringify(sheetNums)}`)

    const groupNums = dom.group ? numbersOf(dom.group) : []
    const hasDoneTotalForm = dom.group ? /\d+\s*\/\s*\d+/.test(dom.group) : true
    check('B3 ★ folded row reports only a total (no done/total second truth)',
      !hasDoneTotalForm && groupNums.length === 1 && groupNums[0] === 9,
      `group=${JSON.stringify(dom.group)} nums=${JSON.stringify(groupNums)}`)
    check('B4 ★ folded row total equals sheet total',
      groupNums.length === 1 && sheetNums.length === 3 && groupNums[0] === sheetNums[0],
      `row=${groupNums[0]} sheet=${sheetNums[0]}`)

    await page.screenshot(path.join(SHOTS, TEETH ? '01-sheet-teeth.png' : '01-sheet.png'))
    console.log(`fixture: nativeId=${nativeId} entries=${dom.entries} status=queued done=0 total=9`)
  } finally {
    await browser.close()
  }
  console.log(`SUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  if (failed > 0) process.exit(1)
})().catch((e) => { console.error('VERIFY ERROR', e); process.exit(1) })
