#!/usr/bin/env node
'use strict'
/**
 * BUG-1116/1118 真栈验收：
 *  1. 在线流列表从宿主页码状态发真请求（page=1 → 下一页 page=2），不是写死第一页；
 *  2. 远端全字段（标题、封面、标签、简介、raw）保留且封面经插件同源代理真解码；
 *  3. prepare/viewer 的每集文案唯一为「第N集」，远端标题只留 remoteTitle。
 *
 * 无 stub：真 UI 点击、真 CDP 网络响应体、真图片 naturalWidth、真截图。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.resolve(ROOT, '..', '..', 'orig-hub-stream-ingest')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = { host: '127.0.0.1', port: 19786 }
const OUT = path.resolve(ROOT, '..', 'verify_shots', 'bug1116_1118')
fs.mkdirSync(OUT, { recursive: true })

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function getJson(urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ ...DAEMON, path: urlPath, timeout: 30000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (e) { reject(new Error(`bad JSON from ${urlPath}: ${e.message}`)) }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error(`timeout: ${urlPath}`)))
  })
}

function staticChecks() {
  const renderer = read(path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx'))
  const daemon = read(path.join(ROOT, '..', 'download-engine', 'crates', 'orig-daemon', 'src', 'plugins.rs'))
  const server = read(path.join(PLUGIN, 'server.js'))
  const site = read(path.join(PLUGIN, 'lib', 'site.js'))
  const tpl = JSON.parse(read(path.join(PLUGIN, 'ui', 'list.json')))

  check('S1 宿主按页码替换路径', /replace\(\/\\\{page\\\}\/g, String\(targetPage\)\)/.test(renderer))
  check('S2 宿主渲染分页控件', /data-testid="plugin-pagination"/.test(renderer) && /data-testid="plugin-page-next"/.test(renderer))
  check('S3 图片类型白名单（宿主）', /'image',/.test(renderer) && /data-testid="plugin-card-cover"/.test(renderer))
  check('S4 宿主拒绝任意 URL 图片', /!src\.startsWith\('\/api\/plugin\/'\)/.test(renderer))
  check('S5 daemon 白名单含 image', /"image",/.test(daemon))
  check('S6 模板路径带 {page} 且声明分页', String(tpl.dataSource?.path || '').includes('{page}') && tpl.dataSource?.pagination === true)
  check('S7 模板保留标题/封面/标签/简介', ['cover', 'title', 'tagsText', 'desc'].every((k) => tpl.columns?.some((c) => c.key === k)))
  check('S8 site.list 保留分页事实与原始字段', ['total', 'page', 'pageSize', 'hasMore', 'tags', 'raw'].every((k) => new RegExp(`\\b${k}\\b`).test(site)))
  check('S8b 无占位符模板也补 page', /searchParams\.set\('page', String\(safePage\)\)/.test(site))
  check('S9 封面改走插件代理', /cover:\s*imageUrl\(it\.cover\)/.test(server) && /\/api\/plugin\/stream-ingest\/image\?path=/.test(server))
  check('S10 图片代理只接受同源站点', /target\.origin !== base\.origin/.test(server))
  check('S11 集号文案统一第N集', /title:\s*`第\$\{/.test(site) && /remoteTitle/.test(site))
}

if (process.argv.includes('--teeth')) {
  staticChecks()
  const renderer = read(path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx'))
  const daemon = read(path.join(ROOT, '..', 'download-engine', 'crates', 'orig-daemon', 'src', 'plugins.rs'))
  const server = read(path.join(PLUGIN, 'server.js'))
  const site = read(path.join(PLUGIN, 'lib', 'site.js'))
  const oldRenderer = renderer.replace('String(targetPage)', 'String(1)')
  const oldDaemon = daemon.replace('    "image",\n', '')
  const oldServer = server.replace('cover: imageUrl(it.cover)', 'cover: it.cover')
  const oldSite = site.replace(/title:\s*`第\$\{[^`]*`/, 'title: remoteTitle')
  const oldFallback = site.replace("u.searchParams.set('page', String(safePage))", '// no page fallback')
  check('T1 固定第一页必判红', !/replace\(\/\\\{page\\\}\/g, String\(targetPage\)\)/.test(oldRenderer))
  check('T2 daemon 缺 image 白名单必判红', !/"image",/.test(oldDaemon))
  check('T3 裸远端封面 URL 必判红', !/cover:\s*imageUrl\(it\.cover\)/.test(oldServer))
  check('T4 远端集号标题必判红', !/title:\s*`第\$\{/.test(oldSite))
  check('T5 存量模板不补 page 必判红', !/searchParams\.set\('page', String\(safePage\)\)/.test(oldFallback))
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} teeth - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

function bodyOf(page, requestId) {
  return page.conn.send('Network.getResponseBody', { requestId }, { sessionId: page.sessionId })
    .then((r) => {
      if (!r || !r.body) return {}
      if (r.base64Encoded) return JSON.parse(Buffer.from(r.body, 'base64').toString('utf8'))
      return JSON.parse(r.body)
    })
}

;(async () => {
  staticChecks()
  const browser = await cdp.launch({ headless: false })
  const evidence = { startedAt: new Date().toISOString() }
  let page
  try {
    page = await browser.newPage()
    await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
    const listReqs = []
    const imageResps = []
    const prepareReqs = []
    page.conn.on('Network.requestWillBeSent', (p) => {
      const r = p.request || {}
      const url = String(r.url || '')
      if (url.includes('/api/plugin/stream-ingest/list')) {
        listReqs.push({ requestId: p.requestId, url, method: r.method, status: 0 })
      } else if (url.includes('/api/plugin/stream-ingest/image')) {
        listReqs.push({ requestId: p.requestId, url, method: r.method, status: 0, image: true })
      } else if (url.includes('/api/plugin/stream-ingest/prepare')) {
        prepareReqs.push({ requestId: p.requestId, url, method: r.method, status: 0 })
      }
    })
    page.conn.on('Network.responseReceived', (p) => {
      const response = p.response || {}
      const rec = listReqs.find((x) => x.requestId === p.requestId)
      if (rec) rec.status = response.status || 0
      if (rec && rec.image) imageResps.push({ url: response.url, status: response.status || 0, contentType: response.headers?.['content-type'] || '' })
      const prep = prepareReqs.find((x) => x.requestId === p.requestId)
      if (prep) prep.status = response.status || 0
    })

    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="plugin-card"]').length > 0, {
      timeout: 30000, intervalMs: 200,
    })

    const deadline = Date.now() + 60000
    while (!listReqs.some((r) => !r.image && r.status >= 200 && r.status < 300) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200))
    }
    const first = listReqs.find((r) => !r.image && r.status >= 200 && r.status < 300)
    check('R0 第一页真请求 2xx', !!first, first ? `${first.status} ${first.url}` : 'no 2xx list response')
    if (!first) throw new Error('first list response not observed')
    const page1 = await bodyOf(page, first.requestId)
    evidence.page1 = page1
    const u1 = new URL(first.url)
    check('R1 第一页 URL 的 page=1', u1.searchParams.get('page') === '1', first.url)
    check('R2 第一页响应声明 page=1', page1.page === 1)
    check('R3 第一页有更多数据', page1.hasMore === true && Number(page1.total || 0) > Number(page1.pageSize || 0),
      JSON.stringify({ total: page1.total, pageSize: page1.pageSize, hasMore: page1.hasMore }))
    check('R4 第一页至少 10 条真实数据', Array.isArray(page1.items) && page1.items.length >= 10, `${page1.items?.length}`)
    check('R5 远端字段保留', Array.isArray(page1.items) && page1.items.every((x) =>
      typeof x.id === 'string' && typeof x.title === 'string' && typeof x.desc === 'string'
      && typeof x.coverSource === 'string' && Array.isArray(x.tags) && typeof x.tagsText === 'string' && x.raw && typeof x.raw === 'object'))
    check('R6 封面只走插件代理路径', Array.isArray(page1.items) && page1.items.every((x) =>
      !x.cover || x.cover.startsWith('/api/plugin/stream-ingest/image?path=')))

    // UI 图片必须真解码（src 正确但 401/非媒体时 naturalWidth=0 就是黑图）。
    const imgDeadline = Date.now() + 30000
    let imgState = null
    while (Date.now() < imgDeadline) {
      imgState = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll('[data-testid="plugin-card-cover"]')]
        const good = imgs.find((i) => i.complete && i.naturalWidth > 0)
        return { total: imgs.length, good: !!good, src: good ? good.getAttribute('src') : '' }
      })
      if (imgState.good) break
      await new Promise((r) => setTimeout(r, 300))
    }
    check('R7 封面真解码（naturalWidth>0）', imgState && imgState.good, JSON.stringify(imgState))
    check('R8 图片请求 2xx 且为 image/*', imageResps.length > 0 && imageResps.some((x) =>
      x.status >= 200 && x.status < 300 && String(x.contentType).startsWith('image/')), JSON.stringify(imageResps.slice(0, 3)))
    check('R9 标题/标签/简介列在 UI 可见', await page.evaluate(() => {
      const card = document.querySelector('[data-testid="plugin-card"]')
      const title = card?.querySelector('[data-testid="plugin-card-title"]')?.textContent?.trim() || ''
      const tags = card?.querySelector('[data-testid="plugin-card-meta-tagsText"]')?.textContent?.trim() || ''
      const desc = card?.querySelector('[data-testid="plugin-card-meta-desc"]')?.textContent?.trim() || ''
      return title.length > 0 && tags.length > 0 && desc.length > 0
    }))
    await page.screenshot(path.join(OUT, '01-list-page1.png'))

    // 真点击下一页，必须发出新请求、URL page=2、响应体 page=2、行内容变化。
    const hasNext = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="plugin-page-next"]')
      if (!el) return false
      const cs = getComputedStyle(el)
      return cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled
    })
    check('R10 下一页按钮可见', hasNext)
    if (!hasNext) throw new Error('pagination next button missing')
    await page.click('[data-testid="plugin-page-next"]')
    const p2deadline = Date.now() + 60000
    while (!listReqs.some((r) => !r.image && new URL(r.url).searchParams.get('page') === '2' && r.status >= 200 && r.status < 300)
      && Date.now() < p2deadline) {
      await new Promise((r) => setTimeout(r, 200))
    }
    const second = listReqs.find((r) => !r.image && new URL(r.url).searchParams.get('page') === '2' && r.status >= 200 && r.status < 300)
    check('R11 第二页真请求 2xx', !!second, second ? `${second.status} ${second.url}` : 'no 2xx page=2 response')
    if (!second) throw new Error('page=2 response not observed')
    const page2 = await bodyOf(page, second.requestId)
    evidence.page2 = page2
    check('R12 第二页响应声明 page=2', page2.page === 2)
    const ids1 = (page1.items || []).map((x) => x.id).join(',')
    const ids2 = (page2.items || []).map((x) => x.id).join(',')
    check('R13 两页内容不同（不是重复第一页）', ids1 !== ids2 && ids2.length > 0)
    await page.waitForFunction(() => {
      const s = document.querySelector('[data-testid="plugin-page-status"]')?.textContent || ''
      return s.includes('第 2 页')
    }, { timeout: 30000, intervalMs: 200 })
    check('R14 分页状态回读第 2 页', true)
    // 第二页也必须真出图；不能只靠第一页的解码结果替第二页背书。
    const p2imgDeadline = Date.now() + 30000
    let img2State = null
    while (Date.now() < p2imgDeadline) {
      img2State = await page.evaluate(() => {
        const imgs = [...document.querySelectorAll('[data-testid="plugin-card-cover"]')]
        const good = imgs.find((i) => i.complete && i.naturalWidth > 0)
        return { total: imgs.length, good: !!good, src: good ? good.getAttribute('src') : '' }
      })
      if (img2State.good) break
      await new Promise((r) => setTimeout(r, 300))
    }
    check('R14b 第二页封面真解码', img2State && img2State.good, JSON.stringify(img2State))
    await page.screenshot(path.join(OUT, '02-list-page2.png'))

    // BUG-1118：真详情页响应里，集号文案唯一；远端标题只落在 remoteTitle。
    const detail = await getJson(`/api/plugin/stream-ingest/detail?id=${encodeURIComponent(page1.items[0].id)}`)
    evidence.detail = detail
    const eps = detail.episodes || []
    check('R15 详情有多集', eps.length > 1, `${eps.length} 集`)
    check('R16 每集文案为第N集且匹配集号', eps.length > 0 && eps.every((e) => e.title === `第${e.ep}集`),
      JSON.stringify(eps.slice(0, 3).map((e) => ({ ep: e.ep, title: e.title, remoteTitle: e.remoteTitle }))))
    check('R17 远端标题不替代集号', eps.every((e) => typeof e.remoteTitle === 'string'))

    const errors = [...page.consoleErrors(), ...page.pageErrors()].filter((x) => !x.includes('/favicon.ico'))
    evidence.consoleErrors = errors
    check('R18 无页面脚本错误', errors.length === 0, JSON.stringify(errors))
  } finally {
    await browser.close().catch(() => {})
    evidence.finishedAt = new Date().toISOString()
    evidence.pass = pass
    evidence.fail = fail
    fs.writeFileSync(path.join(OUT, 'acceptance.json'), JSON.stringify(evidence, null, 2))
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} verify_bug1116_1118 - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e && e.stack ? e.stack : e)
  process.exit(1)
})
