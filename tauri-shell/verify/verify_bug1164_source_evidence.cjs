#!/usr/bin/env node
'use strict'
/**
 * BUG-1164 复报（用户截图 NG）：11 行「未下载 · 无字节」+「1 个来源」+ TG ref + 两按钮，
 * 无 HASH、无文件名/规格/字节，却仍作为可见来源行常驻。
 *
 * S 静态：hasSourceEvidence 四判据存在；altSources 过滤无证据项；主来源行按
 *         curHasEvidence 门控；空态徽标 + 主动索取容器入口存在；计数不再虚报。
 * P 纯函数：直接调用生产导出的 hasSourceEvidence，正反例逐项验牙。
 * R 真栈：CDP Fetch 注入一份**由真实详情 JSON 派生**的夹具 —— 首集清空
 *         hash/字节/文件路径，并塞 11 条同样无证据的 TG 来源（复刻截图）。
 *         断言：零来源卡、显式状态徽标（零错误文案）、索取容器可点开。
 * T 反向：恢复旧放行逻辑 / 去掉主源门控 / 放宽判据，判据必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1164_source_evidence.cjs
 * 证据：verify_shots/bug1164-source-evidence/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1164-source-evidence')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const SRC = 'src/components/media/SeriesDetail.tsx'
const ZH = 'src/i18n/locales/zh-CN.json'

function staticGate(src = read(SRC), zh = read(ZH)) {
  return [
    ['判据函数存在且四判据齐备',
      /export function hasSourceEvidence/.test(src)
      && /String\(s\.contentHash \?\? ''\)\.trim\(\)/.test(src)
      && /s\.hasBytes === true/.test(src)
      && /\(s\.size \?\? 0\) > 0/.test(src)
      && /String\(s\.filePath \?\? ''\)\.trim\(\)/.test(src)],
    ['备用源过滤无证据项',
      /s\.itemId !== cur\?\.itemId && hasSourceEvidence\(s\)/.test(src)],
    ['主来源行按 curHasEvidence 门控',
      /\{curHasEvidence \? \(/.test(src) && /data-testid="episode-source-primary-row"/.test(src)],
    ['空态徽标 + 主动索取容器入口',
      /data-testid="episode-source-evidence-empty"/.test(src)
      && /data-testid="episode-source-evidence-badge"/.test(src)
      && /data-testid="episode-source-evidence-request"/.test(src)],
    ['计数不再把无证据项算进来源数',
      /altSources\.length \+ \(curHasEvidence \? 1 : 0\)/.test(src)],
    ['i18n 空态文案齐备', zh.includes('"media.episode.sourceNoEvidence"')],
  ]
}

async function click(page, selector, index = 0) {
  const hit = await page.evaluate((sel, i) => {
    const el = document.querySelectorAll(sel)[i]
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector, index)
  if (!hit) throw new Error('click miss: ' + selector + '[' + index + ']')
  await sleep(250)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[S] 静态判据')
  for (const [name, cond] of staticGate()) ok('S ' + name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await click(page, '[data-testid="nav-series"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 20000 })

    console.log('\n[P] 纯函数判据（生产导出，不复制实现）')
    const v = await page.evaluate(async () => {
      const mod = await import('/src/components/media/SeriesDetail.tsx')
      const f = mod.hasSourceEvidence
      return {
        hash: f({ contentHash: '  abc  ' }),
        bytes: f({ hasBytes: true }),
        size: f({ size: 123 }),
        path: f({ filePath: '  ./x.mp4  ' }),
        empty: f({ contentHash: null, hasBytes: false, size: 0, filePath: null }),
        nothing: f({}),
        nullish: f(null),
      }
    })
    ok('P1 四类事实都判为有证据',
      v.hash && v.bytes && v.size && v.path, JSON.stringify(v))
    ok('P2 全空 / 空对象 / null 判为无证据',
      !v.empty && !v.nothing && !v.nullish, JSON.stringify(v))

    console.log('\n[R] CDP 真页面：复刻截图的 11 条无证据来源')
    // 取真实详情 JSON 作底，派生出「首集 + 11 条无证据 TG 来源」夹具。
    const fixture = await page.evaluate(async () => {
      const id = document.querySelector('[data-testid="series-card"]')?.getAttribute('data-series-id')
      const { daemonBase } = await import('/src/api/daemon.ts')
      const d = await (await fetch(`${daemonBase()}/api/media/series/${id}`)).json()
      const ep = d.episodes?.[0]
      if (!ep) return { id, ok: false }
      // 首集本身清空四类事实 ⇒ 旧实现会画「未下载 · 无字节」主来源行。
      ep.contentHash = null; ep.hasBytes = false; ep.size = 0; ep.filePath = null
      // 11 条无证据 TG 来源 ⇒ 旧实现会画 11 张来源卡（截图里的重复行）。
      ep.sources = Array.from({ length: 11 }, (_, i) => ({
        itemId: 900001 + i, kind: 'video', source: 'tg',
        ref: `-1001234:${456 + i}`, contentHash: null, hasBytes: false,
        size: 0, filePath: null, chatTitle: '无证据频道', chatId: -1001234,
        messageId: 456 + i, width: null, height: null, bitrateKbps: null,
      }))
      return { id, ok: true, data: d }
    })
    ok('R0 夹具由真实详情派生', fixture.ok && fixture.data?.episodes?.length > 0, JSON.stringify({ id: fixture.id, ok: fixture.ok }))

    const conn = page.conn || page._conn
    const sid = page.sessionId
    const detailRe = new RegExp(`/api/media/series/${fixture.id}$`)
    conn.on('Fetch.requestPaused', (ev) => {
      const req = ev.request || {}
      const url = req.url || ''
      if ((req.method || 'GET').toUpperCase() === 'GET' && detailRe.test(url)) {
        void conn.send('Fetch.fulfillRequest', {
          requestId: ev.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body: Buffer.from(JSON.stringify(fixture.data)).toString('base64'),
        }, { sessionId: sid }).catch(() => {})
      } else {
        void conn.send('Fetch.continueRequest', { requestId: ev.requestId }, { sessionId: sid }).catch(() => {})
      }
    })
    await conn.send('Fetch.enable', {
      patterns: [{ urlPattern: '*api/media/series/*', requestStage: 'Request' }],
    }, { sessionId: sid })

    await click(page, '[data-testid="series-card"]', 0)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-source-info"]'), { timeout: 15000 })
    await sleep(400)
    const facts = await page.evaluate(() => ({
      primary: !!document.querySelector('[data-testid="episode-source-primary-row"]'),
      groups: document.querySelectorAll('[data-testid="episode-source-group"]').length,
      empty: !!document.querySelector('[data-testid="episode-source-evidence-empty"]'),
      badge: document.querySelector('[data-testid="episode-source-evidence-badge"]')?.textContent?.trim() || '',
      count: document.querySelector('[data-testid="episode-source-count"]')?.textContent?.trim() || '',
      request: !!document.querySelector('[data-testid="episode-source-evidence-request"]'),
      text: document.querySelector('[data-testid="episode-source-info"]')?.textContent || '',
    }))
    ok('R1 零可见来源卡（主行 + 11 组都不在 DOM）',
      !facts.primary && facts.groups === 0, JSON.stringify({ primary: facts.primary, groups: facts.groups }))
    ok('R2 显式状态徽标常驻（非来源卡）', facts.empty && facts.badge.length > 0, JSON.stringify(facts))
    ok('R3 徽标零错误内容（不写未下载/无字节/错误）',
      !/未下载|无字节|错误|失败/.test(facts.badge), facts.badge)
    ok('R4 来源计数不虚报（无证据不计入）', /^0\b/.test(facts.count), facts.count)
    ok('R5 主动索取容器入口存在', facts.request)
    await click(page, '[data-testid="episode-source-evidence-request"]')
    const attachOpened = await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-attach-list"]'))
    ok('R6 入口可打开既有挂载容器', attachOpened)
    await page.screenshot(path.join(OUT, 'source-evidence-empty.png'))
    await conn.send('Fetch.disable', {}, { sessionId: sid })

    console.log('\n[T] 反向证伪')
    // T1：装回旧放行逻辑（altSources 不再过滤）→ 静态判据必须判红。
    const permissive = staticGate(read(SRC).replace(
      's.itemId !== cur?.itemId && hasSourceEvidence(s)',
      's.itemId !== cur?.itemId',
    ))
    ok('T1 装回旧放行逻辑必须判红', permissive.some(([, c]) => !c))
    // T2：去掉主来源行门控 → 必须判红。
    const noGate = staticGate(read(SRC).replace('{curHasEvidence ? (', '{true ? ('))
    ok('T2 去掉主来源行门控必须判红', noGate.some(([, c]) => !c))
    // T3：判据放宽到「恒真」→ 静态四判据之一消失，判红。
    const loose = staticGate(read(SRC).replace("if (s.hasBytes === true) return true", "if (s) return true"))
    ok('T3 放宽字节判据必须判红', loose.some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, fixtureId: fixture.id, facts, v,
    }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
