#!/usr/bin/env node
'use strict'
/**
 * BUG-1164 复报（用户截图 NG，二次）：多行「未下载 · 无字节」+「1 个来源」+ TG ref
 * + 两按钮，无 HASH、无文件路径，却仍作为可见来源行常驻。
 *
 * 根因：`hasSourceEvidence` 曾把 `size > 0` / `hasBytes === true` 当证据；真库有 25 条
 * 挂到分集的 TG 来源是 size>0、file_path/content_hash 全空，后端 hasBytes 由路径
 * 派生必为 false，于是界面照旧画「未下载 · 无字节」的来源卡。
 *
 * S 静态：判据只认 hash / filePath，size / hasBytes 不得进函数；altSources 过滤；
 *         主来源行按 curHasEvidence 门控；空态徽标 + 主动索取容器入口；计数不虚报。
 * P 纯函数：直接调用生产导出的 hasSourceEvidence；size-only / hasBytes-only 必假。
 * R 真栈：CDP Fetch 注入**由真实详情 JSON 派生**的夹具 —— 20 条 size>0 但无
 *         hash/文件路径的 TG 来源（复刻截图）。断言：零来源组、零「未下载 · 无字节」、
 *         显式状态徽标（零错误文案）、索取容器可点开。
 * L 真数据：复现截图对应剧集 1124，真实 wire 下必须零无证据来源组。
 * T 反向：恢复 size-only / hasBytes-only / 旧放行逻辑 / 去主源门控，判据必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1164_source_evidence.cjs
 * 证据：verify_shots/bug1164-source-evidence/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')
const { requireOrSkip } = require('./lib/preflight.cjs')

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

function evidenceBody(src) {
  const m = src.match(/export function hasSourceEvidence[\s\S]*?\n\}/)
  return m ? m[0] : ''
}

function staticGate(src = read(SRC), zh = read(ZH)) {
  const body = evidenceBody(src)
  return [
    ['判据只认 hash / filePath，size / hasBytes 不得当证据',
      /export function hasSourceEvidence/.test(src)
      && /String\(s\.contentHash \?\? ''\)\.trim\(\)/.test(body)
      && /String\(s\.filePath \?\? ''\)\.trim\(\)/.test(body)
      && !/s\.hasBytes/.test(body)
      && !/s\.size/.test(body)],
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

/** 在剧集墙里按 data-series-id 点卡片；找不到就滚动加载，直到超时。 */
async function clickSeries(page, seriesId) {
  for (let i = 0; i < 40; i++) {
    const hit = await page.evaluate((sid) => {
      const card = [...document.querySelectorAll('[data-testid="series-card"]')]
        .find((x) => x.getAttribute('data-series-id') === String(sid))
      if (card) {
        card.scrollIntoView({ block: 'center', inline: 'nearest' })
        card.click()
        return true
      }
      const scroller = document.querySelector('[data-testid="series-wall-scroll"]')
      if (scroller) scroller.scrollTop = scroller.scrollHeight
      return false
    }, seriesId)
    if (hit) return true
    await sleep(500)
  }
  return false
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const pf = await requireOrSkip(
    [APP, process.env.ORIG_DAEMON_CONFIG_URL || 'http://127.0.0.1:19786/api/config'],
    { env: 'bug1164' },
  )
  if (!pf.reachable) return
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
        path: f({ filePath: '  ./x.mp4  ' }),
        bytesOnly: f({ hasBytes: true }),
        sizeOnly: f({ size: 123456 }),
        empty: f({ contentHash: null, hasBytes: false, size: 0, filePath: null }),
        nothing: f({}),
        nullish: f(null),
      }
    })
    ok('P1 hash / 文件路径判为有证据',
      v.hash && v.path, JSON.stringify(v))
    ok('P2 hasBytes-only / size-only / 全空 / null 判为无证据',
      !v.bytesOnly && !v.sizeOnly && !v.empty && !v.nothing && !v.nullish, JSON.stringify(v))

    console.log('\n[R] CDP 真页面：复刻截图的 size-only 无证据来源')
    // 取真实详情 JSON 作底，派生出「首集 + 20 条 size>0 但无 hash/文件路径」夹具。
    const fixture = await page.evaluate(async () => {
      const id = document.querySelector('[data-testid="series-card"]')?.getAttribute('data-series-id')
      const { daemonBase } = await import('/src/api/daemon.ts')
      const d = await (await fetch(`${daemonBase()}/api/media/series/${id}`)).json()
      const ep = d.episodes?.[0]
      if (!ep) return { id, ok: false }
      // 首集清空身份 ⇒ 旧实现画「未下载 · 无字节」主来源行。
      ep.contentHash = null; ep.hasBytes = false; ep.size = 0; ep.filePath = null
      // size-only 来源 ⇒ 旧实现（size>0 算证据）画 20 张来源卡，正是用户截图。
      ep.sources = Array.from({ length: 20 }, (_, i) => ({
        itemId: 900001 + i, kind: 'video', source: 'tg',
        ref: `-1002557878594:${83462 + i}`, contentHash: null, hasBytes: false,
        size: 100000000 + i, filePath: null, chatTitle: '无证据频道', chatId: -1002557878594,
        messageId: 83462 + i, width: null, height: null, bitrateKbps: null,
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
      ghost: (document.querySelector('[data-testid="episode-source-info"]')?.innerText.match(/未下载\s*·\s*无字节/g) || []).length,
    }))
    ok('R1 零可见来源卡（主行 + 20 组都不在 DOM）',
      !facts.primary && facts.groups === 0, JSON.stringify({ primary: facts.primary, groups: facts.groups }))
    ok('R1b size-only 来源不产生「未下载 · 无字节」文案',
      facts.ghost === 0, String(facts.ghost))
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

    console.log('\n[L] 真栈真数据：截图对应剧集 1124')
    // R 段 Fetch 夹具会被 useSeriesDetail 的会话缓存留住；整页重载才拿到真 wire。
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await click(page, '[data-testid="nav-series"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 20000 })
    const realHit = await clickSeries(page, 1124)
    ok('L0 真数据剧集 1124 可打开', realHit)
    if (realHit) {
      await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-source-info"]'), { timeout: 15000 })
      await sleep(500)
      const real = await page.evaluate(() => ({
        primary: document.querySelectorAll('[data-testid="episode-source-primary-row"]').length,
        groups: document.querySelectorAll('[data-testid="episode-source-group"]').length,
        ghost: (document.querySelector('[data-testid="episode-source-info"]')?.innerText.match(/未下载\s*·\s*无字节/g) || []).length,
        count: document.querySelector('[data-testid="episode-source-count"]')?.textContent?.trim() || '',
      }))
      ok('L1 真数据零无证据来源组', real.groups === 0 && real.ghost === 0, JSON.stringify(real))
      ok('L2 真数据保留有证据主来源', real.primary === 1, JSON.stringify(real))
      ok('L3 真数据计数不虚报', /^1\b/.test(real.count), real.count)
      await page.screenshot(path.join(OUT, 'source-evidence-real-1124.png'))
    }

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
    // T3：把 size>0 重新算证据 → 静态判据必须判红（本轮根因）。
    const sizeBack = staticGate(read(SRC).replace(
      "  return Boolean(String(s.filePath ?? '').trim())",
      "  if ((s.size ?? 0) > 0) return true\n  return Boolean(String(s.filePath ?? '').trim())",
    ))
    ok('T3 size>0 重新算证据必须判红', sizeBack.some(([, c]) => !c))
    // T4：把 hasBytes=true 重新算证据 → 静态判据必须判红。
    const bytesBack = staticGate(read(SRC).replace(
      "  return Boolean(String(s.filePath ?? '').trim())",
      "  if (s.hasBytes === true) return true\n  return Boolean(String(s.filePath ?? '').trim())",
    ))
    ok('T4 hasBytes 重新算证据必须判红', bytesBack.some(([, c]) => !c))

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
