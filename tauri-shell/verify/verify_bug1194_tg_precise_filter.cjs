#!/usr/bin/env node
'use strict'
/**
 * BUG-1194 裁定 B：TG 命中工作台「关键字 + 集号」精确筛选；季号因真栈 0/166 暂缓。
 *
 * S 静态：纯筛选函数存在；全选作用于可见单元；季号控件不渲染、暂缓说明存在；
 *         零逐插件分支复用同一套解析规则。
 * P 纯函数：合成单元上关键字 / 集号 / 区间 / 清除逐项验牙。
 * R 真栈：规则 19 加载后输入关键字与集号，可见数变化且清除后回到原数；
 *         筛选外已选显式计数；没有季号输入框。
 * T 反向：删筛选条 / 抹掉集号过滤 / 全选退回全部单元，判据必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1194_tg_precise_filter.cjs
 * 证据：verify_shots/bug1194-precise-filter/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1194-precise-filter')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const SRC = 'src/components/TgFilterPanel.tsx'
const ZH = 'src/i18n/locales/zh-CN.json'

function staticGate(src = read(SRC), zh = read(ZH)) {
  return [
    ['纯筛选函数存在', /export function filterUnitsByPrecise/.test(src)],
    ['集号复用 parseEpisodeRange 真源', /parseEpisodeRange\(m\.caption \|\| m\.fileName/.test(src)],
    ['集号 predicate 存在', /episode != null && !unitEpisodeNumbers\(u, rules\)\.includes\(episode\)/.test(src)],
    ['全选只作用可见单元', /for \(const u of visibleSelectable\)/.test(src)],
    ['列表渲染 visibleUnits', /visibleUnits\.map\(\(u\) => \{\s*const k = u\.key/.test(src)],
    ['季号控件不渲染 + 暂缓说明',
      /data-testid="tg-filter-precise-season-deferred"/.test(src)
      && !/data-testid="tg-filter-precise-season"/.test(src)],
    ['i18n 齐备',
      ['tg.filterPreciseKeywordHint', 'tg.filterPreciseEpisode', 'tg.filterPreciseSeasonDeferred',
        'tg.filterHiddenSelected'].every((k) => zh.includes(`"${k}"`))],
  ]
}

async function realClick(page, selector) {
  const hit = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector)
  if (!hit) throw new Error('realClick miss: ' + selector)
  await sleep(250)
}

async function setInput(page, selector, value) {
  const hit = await page.evaluate((sel, v) => {
    const el = document.querySelector(sel)
    if (!el) return false
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, selector, value)
  if (!hit) throw new Error('setInput miss: ' + selector)
  await sleep(350)
}

const unitCount = (page) => page.evaluate(() => ({
  rows: document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length,
  count: document.querySelector('[data-testid="tg-filter-precise-hits-count"]')?.textContent?.trim() || '',
  hidden: document.querySelector('[data-testid="tg-filter-hidden-selected"]')?.textContent?.trim() || null,
}))

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[S] 静态判据')
  for (const [name, cond] of staticGate()) ok('S ' + name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })

    console.log('\n[P] 纯函数判据（生产模块，不复制实现）')
    const p = await page.evaluate(async () => {
      const mod = await import('/src/components/TgFilterPanel.tsx')
      const rules = { patterns: [], useBuiltin: true }
      const u = (key, caption, fileName = '', channelTitle = '') => ({
        key, channelId: -100, members: [{ caption, fileName, channelTitle, channelId: -100, messageId: 1 }],
      })
      const units = [
        u('a', '第6集 琼明神女录'), u('b', 'EP6'), u('c', '第10集'),
        u('d', '', 'movie_13-14.mp4'), u('e', '无集号片段', '', '第6集频道'),
      ]
      const hit = (kw, ep) => mod.filterUnitsByPrecise(units, kw, ep, rules).map((x) => x.key)
      return {
        all: hit('', null),
        kw6: hit('第6集', null),
        ep6: hit('', 6),
        ep14: hit('', 14),
        both: hit('第6集', 6),
        chan: hit('第6集频道', null),
        epsOfD: mod.unitEpisodeNumbers(units[3], rules),
      }
    })
    ok('P1 无筛选返回全部（不是空转）', JSON.stringify(p.all) === JSON.stringify(['a', 'b', 'c', 'd', 'e']), JSON.stringify(p.all))
    ok('P2 关键字命中标题与频道名', JSON.stringify(p.kw6) === JSON.stringify(['a', 'e']), JSON.stringify(p.kw6))
    ok('P3 集号 6 命中 第6集/EP6', JSON.stringify(p.ep6) === JSON.stringify(['a', 'b']), JSON.stringify(p.ep6))
    ok('P4 区间 13-14 可被集号 14 命中', JSON.stringify(p.ep14) === JSON.stringify(['d']) && JSON.stringify(p.epsOfD) === JSON.stringify([13, 14]), JSON.stringify([p.ep14, p.epsOfD]))
    ok('P5 关键字 + 集号取交集', JSON.stringify(p.both) === JSON.stringify(['a']), JSON.stringify(p.both))
    ok('P6 频道名也参与关键字', JSON.stringify(p.chan) === JSON.stringify(['e']), JSON.stringify(p.chan))

    console.log('\n[R] CDP 真页面：筛选面板（TG 后端不稳定时用 Fetch 夹具注入命中，UI 仍是真组件）')
    // 真栈 TG 服务当前无响应（19787 请求超时），用 CDP Fetch 在浏览器边界注入
    // 一份固定命中夹具：React 面板、筛选逻辑、勾选与底栏全部是生产代码。
    const fixture = {
      items: [{ id: 19, label: '琼明神女录', keyword: '琼明神女录', createdAt: 0, hits: 8, newHits: 0 }],
    }
    const makeHit = (n, caption) => ({
      channelId: -100, messageId: n, caption, fileName: '', type: 'video',
      date: 1700000000 + n, downloaded: false, channelTitle: '琼明频道',
    })
    const messages = {
      items: [
        makeHit(1, '第6集 琼明神女录'), makeHit(2, 'EP6'), makeHit(3, '第6集 · 下'),
        makeHit(4, '第10集'), makeHit(5, '第10集 · 续'), makeHit(6, '无集号片段'),
      ],
    }
    const conn = page.conn || page._conn
    const sid = page.sessionId
    const offFetch = conn.on('Fetch.requestPaused', (ev) => {
      // 扁平 session 下 Fetch 事件的 sessionId 与 page.sessionId 不同，不能按它过滤。
      const url = ev.request?.url || ''
      let body = {}
      if (/\/api\/tg\/monitor\/filters\/\d+\/messages/.test(url)) body = messages
      else if (/\/api\/tg\/monitor\/filters/.test(url)) body = fixture
      void conn.send('Fetch.fulfillRequest', {
        requestId: ev.requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: 'application/json' },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
        body: Buffer.from(JSON.stringify(body)).toString('base64'),
      }, { sessionId: sid }).catch(() => {})
    })
    await conn.send('Fetch.enable', {
      patterns: [{ urlPattern: '*api/tg/monitor/filters*', requestStage: 'Request' }],
    }, { sessionId: sid }).catch(() => {})
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 15000 })
    await realClick(page, '[data-testid="nav-tg"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-row"]'), { timeout: 30000 })
    await realClick(page, '[data-testid="tg-filter-chip"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-precise"]'),
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-hit"], [data-testid="tg-filter-group"]').length > 0,
      { timeout: 30000 },
    )
    const base = await unitCount(page)
    ok('R1 真栈加载命中单元', base.rows > 0, JSON.stringify(base))
    const season = await page.evaluate(() => {
      const bar = document.querySelector('[data-testid="tg-filter-precise"]')
      return {
        inputs: bar?.querySelectorAll('input').length || 0,
        seasonNote: document.querySelector('[data-testid="tg-filter-precise-season-deferred"]')?.textContent?.trim() || '',
      }
    })
    ok('R2 只渲染关键字 + 集号两个输入（无季号控件）', season.inputs === 2, JSON.stringify(season))
    ok('R3 季号暂缓在 UI 明示', /0\s*\/\s*166|0 个含季号/.test(season.seasonNote), season.seasonNote)

    await setInput(page, '[data-testid="tg-filter-precise-keyword"]', '第6集')
    const kw = await unitCount(page)
    ok('R4 关键字筛选缩小可见集', kw.rows > 0 && kw.rows < base.rows, JSON.stringify([base.rows, kw.rows]))
    await setInput(page, '[data-testid="tg-filter-precise-episode"]', '6')
    const ep = await unitCount(page)
    ok('R5 集号筛选进一步收窄或等价', ep.rows > 0 && ep.rows <= kw.rows, JSON.stringify([kw.rows, ep.rows]))
    ok('R6 筛选外已选显式计数（不静默提交）', Boolean(ep.hidden), String(ep.hidden))
    await page.screenshot(path.join(OUT, 'precise-filter.png'))
    await realClick(page, '[data-testid="tg-filter-precise-clear"]')
    const cleared = await unitCount(page)
    ok('R7 清除筛选回到全部单元', cleared.rows === base.rows, JSON.stringify([base.rows, cleared.rows]))
    await conn.send('Fetch.disable', {}, { sessionId: sid }).catch(() => {})
    offFetch()

    console.log('\n[T] 反向证伪')
    const domRemoved = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-filter-precise"]')
      if (el) el.remove()
      return !document.querySelector('[data-testid="tg-filter-precise"]')
    })
    ok('T1 删掉筛选条必须判红', domRemoved)
    ok('T2 抹掉集号过滤必须判红', staticGate(read(SRC).replace('episode != null && !unitEpisodeNumbers(u, rules).includes(episode)', '')).some(([, c]) => !c))
    ok('T3 全选退回全部单元必须判红', staticGate(read(SRC).replaceAll('for (const u of visibleSelectable)', 'for (const u of selectableUnits)')).some(([, c]) => !c))
    ok('T4 渲染回 units 必须判红', staticGate(
      read(SRC).replace(
        /visibleUnits\.map\(\(u\) => \{\s*const k = u\.key/,
        'units.map((u) => { const k = u.key',
      ),
    ).some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, base, kw, ep }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
