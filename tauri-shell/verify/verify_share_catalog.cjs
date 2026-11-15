'use strict'

/**
 * verify_share_catalog.cjs — 共享访客站「能用」验收（分页 / 搜索 / 按剧集浏览 /
 * 打包下载 / 单一地址 / 令牌可读）。
 *
 * 缺陷来源（用户 2026-11-15 四条里的三条）：
 *   BUG-1025  访客页只有一屏平铺列表：limit 硬编码 500、无搜索、不能按剧集浏览、不能打包下载。
 *   BUG-1026  同一个服务被拆成「局域网地址」与「本机地址」两个地址。
 *   BUG-1027  访问令牌无法查看 —— 只能靠「重置令牌」拿到值，而重置会让已发出的令牌失效。
 *
 * 六段，缺一不算通过：
 *   A. 目录契约：`view=series` 分页（total/pages/page 自洽）、`q` 搜索真的收窄、
 *      `view=items&series=` 按季/集号正序。
 *   B. 打包下载：`/s/series/:id/zip` 回 zip 字节（PK 头 + 中央目录条目数 ≥ 1），
 *      且不带令牌 401（不是公开下载）。
 *   C. 真实渲染：剧集墙 → 点卡片进分集（crumb + 打包下载入口）→ 返回；
 *      搜索框输入后卡片变少；分页按钮可用（有第二页时）。
 *   D. 令牌可读（BUG-1027）：`GET /api/share/token` 两次同值、与邀请链接同源、
 *      读它不换新（读后旧令牌仍 200）、`status` 仍只有掩码。
 *   E. UI 令牌显示：共享页「显示令牌」把掩码换成完整值，再点回掩码。
 *   F. 单一地址（BUG-1026）：`status.url` 只有一个字段，且本机用**这个地址**能打开。
 *
 * 前后自洽：开始前若共享关闭则启用，结束后还原（`lib/share_fixture.cjs`）。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')
const fx = require('./lib/share_fixture.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const DAEMON = 'http://127.0.0.1:19786'

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function api(method, p, body) {
  const res = await fetch(`${DAEMON}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch (_e) {
    /* non-json */
  }
  return { status: res.status, json, text }
}

async function browse(url, qs) {
  const res = await fetch(`${url}browse?${qs}`, { headers: { Accept: 'application/json' } })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch (_e) {
    /* non-json */
  }
  return { status: res.status, json }
}

/** 从 EOCD（必要时 ZIP64 EOCD）读中央目录条目数；读不到回 -1。 */
function zipEntryCount(buf) {
  const eocdSig = 0x06054b50
  let eocd = -1
  const floor = Math.max(0, buf.length - 65558)
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return -1
  const n = buf.readUInt16LE(eocd + 10)
  if (n !== 0xffff) return n
  // ZIP64：entries_total 在 zip64 EOCD 记录（sig 0x06064b50）偏移 +32。
  for (let i = eocd; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06064b50) {
      const big = buf.readBigUInt64LE(i + 32)
      return Number(big)
    }
  }
  return -1
}

// ------------------------------------------------------------ A. 目录契约
async function checkCatalog(url, token) {
  console.log('\n[A] 目录契约：分页 / 搜索 / 分集顺序')
  const p1 = await browse(url, `view=series&page=1&page_size=5&token=${token}`)
  check('view=series 200 且带分页元数据',
    p1.status === 200 && Number.isInteger(p1.json?.total) && Number.isInteger(p1.json?.pages),
    `total=${p1.json?.total} pages=${p1.json?.pages}`)
  check('每页条数受 page_size 约束', (p1.json?.series || []).length <= 5, `len=${p1.json?.series?.length}`)
  check('pages 与 total/page_size 自洽',
    p1.json.pages === Math.ceil(p1.json.total / 5) || p1.json.total === 0,
    `pages=${p1.json.pages} total=${p1.json.total}`)

  if (p1.json.total > 5) {
    const p2 = await browse(url, `view=series&page=2&page_size=5&token=${token}`)
    const a = p1.json.series[0]?.id
    const b = p2.json?.series?.[0]?.id
    check('第 2 页内容与第 1 页不同（分页真的翻页）', a !== b, `p1[0]=${a} p2[0]=${b}`)
  } else {
    console.log('  · 剧集不足 6 部，跳过分页翻页断言（分页元数据仍已校验）')
  }

  const title = p1.json.series[0]?.title || ''
  const needle = title.slice(0, 2)
  if (needle.length >= 1) {
    const s = await browse(url, `view=series&q=${encodeURIComponent(needle)}&token=${token}`)
    check('q 搜索收窄结果（total ≤ 未过滤）',
      s.status === 200 && s.json.total <= p1.json.total,
      `q=${needle} total=${s.json?.total} base=${p1.json.total}`)
    check('搜索结果确实匹配关键词',
      (s.json.series || []).every((x) => x.title.toLowerCase().includes(needle.toLowerCase())),
      JSON.stringify((s.json.series || []).slice(0, 3).map((x) => x.title)))
  }

  const firstSeries = p1.json.series[0]
  if (firstSeries && firstSeries.episode_count > 0) {
    const d = await browse(url, `view=items&series=${firstSeries.id}&token=${token}`)
    check('view=items&series 200 且有分集', d.status === 200 && (d.json?.entries || []).length > 0,
      `entries=${d.json?.entries?.length}`)
    check('分集标题回带剧名', typeof d.json?.series_title === 'string', String(d.json?.series_title))
    const eps = d.json.entries || []
    let sorted = true
    for (let i = 1; i < eps.length; i++) {
      const prev = [eps[i - 1].season || 0, eps[i - 1].episode_no || 0]
      const cur = [eps[i].season || 0, eps[i].episode_no || 0]
      if (prev[0] > cur[0] || (prev[0] === cur[0] && prev[1] > cur[1])) sorted = false
    }
    check('分集按季/集号正序（SQL 排序，不在前端补）', sorted,
      eps.slice(0, 4).map((e) => `S${e.season}E${e.episode_no}`).join(' '))
    return firstSeries
  }
  return firstSeries
}

// ------------------------------------------------------------ B. 打包下载
async function checkZip(url, token, series) {
  console.log('\n[B] 打包下载：整部剧一个文件')
  if (!series) {
    console.log('  · 库里没有剧集，跳过打包下载断言')
    return
  }
  const noToken = await fetch(`${url}series/${series.id}/zip`, { headers: { Accept: 'application/zip' } })
  check('不带令牌打包 → 401（不是公开下载）', noToken.status === 401, `status=${noToken.status}`)

  const res = await fetch(`${url}series/${series.id}/zip?token=${token}`, { headers: { Accept: 'application/zip' } })
  check('带令牌打包 200', res.status === 200, `status=${res.status}`)
  const ct = res.headers.get('content-type') || ''
  check('响应是 zip', ct.includes('application/zip'), ct)
  const cd = res.headers.get('content-disposition') || ''
  check('带 attachment 文件名（浏览器会存盘而不是渲染）',
    cd.includes('attachment') && cd.includes("filename*=UTF-8''"), cd)

  const buf = Buffer.from(await res.arrayBuffer())
  check('字节以 PK\\x03\\x04 开头（真的是 zip 流）',
    buf.length > 32 && buf.readUInt32LE(0) === 0x04034b50, `len=${buf.length}`)
  const entries = zipEntryCount(buf)
  check('中央目录条目数 ≥ 1（不是一个空包）', entries >= 1, `entries=${entries}`)
  check('字节末尾能找到 EOCD', buf.length >= 22 && buf.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) > 0)
  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(path.join(SHOTS, `share_zip_${series.id}.zip`), buf)
  console.log(`  · 已落证据 verify_shots/share_zip_${series.id}.zip（${buf.length} 字节 / ${entries} 条）`)
}

// ------------------------------------------------------------ C. 真实渲染
async function checkBrowser(st, invite, series) {
  console.log('\n[C] 真实渲染：剧集 → 分集 → 返回；搜索；分页')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1400 })
    const wall = await page.evaluate(() => ({
      cards: document.querySelectorAll('#grid .serie').length,
      pagerVisible: !document.getElementById('pager').hidden,
      info: (document.getElementById('page-info').textContent || '').trim(),
    }))
    check('剧集墙有卡片', wall.cards > 0, JSON.stringify(wall))
    await page.screenshot(path.join(SHOTS, 'share_catalog_wall.png'))

    if (!series) {
      console.log('  · 没有剧集，跳过分集视图断言')
      return
    }

    // 点第一张卡 → 分集视图（crumb + 打包下载入口）
    await page.evaluate(() => document.querySelector('#grid .serie')?.click())
    await page.waitForFunction(() => !document.getElementById('crumb').hidden, { timeout: 15000, intervalMs: 200 })
    const detail = await page.evaluate(() => ({
      crumbTitle: (document.getElementById('crumb-title').textContent || '').trim(),
      zipHref: document.getElementById('zip-link').getAttribute('href') || '',
      zipVisible: !document.getElementById('zip-link').hidden,
      rows: document.querySelectorAll('#list li').length,
      wallHidden: document.getElementById('grid').hidden,
    }))
    check('进入剧集详情（crumb 显示剧名）', detail.crumbTitle.length > 0, detail.crumbTitle)
    check('详情列出分集行', detail.rows > 0 && detail.wallHidden, JSON.stringify(detail))
    check('打包下载入口指向 /s/series/:id/zip',
      detail.zipVisible && /\/s\/series\/\d+\/zip\?token=/.test(detail.zipHref), detail.zipHref)
    await page.screenshot(path.join(SHOTS, 'share_catalog_detail.png'))

    // 返回剧集墙
    await page.evaluate(() => document.getElementById('crumb-back')?.click())
    await page.waitForFunction(() => !document.getElementById('grid').hidden, { timeout: 15000, intervalMs: 200 })
    const back = await page.evaluate(() => ({
      cards: document.querySelectorAll('#grid .serie').length,
      crumbHidden: document.getElementById('crumb').hidden,
    }))
    check('返回后回到剧集墙', back.cards > 0 && back.crumbHidden, JSON.stringify(back))

    // 搜索：输入剧名片段，卡片数应收窄
    const needle = series.title.slice(0, 2)
    await page.evaluate((q) => {
      const el = document.getElementById('search-input')
      el.value = q
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, needle)
    await new Promise((r) => setTimeout(r, 900))
    const searched = await page.evaluate(() => ({
      cards: document.querySelectorAll('#grid .serie').length,
      clearVisible: (() => {
        const b = document.getElementById('search-clear')
        return b ? getComputedStyle(b).display !== 'none' : false
      })(),
    }))
    check('搜索后结果收窄（或为空态）',
      searched.cards <= wall.cards, `before=${wall.cards} after=${searched.cards}`)
    check('搜索框出现清除钮（X）', searched.clearVisible === true)
    await page.screenshot(path.join(SHOTS, 'share_catalog_search.png'))

    // 清除 → 回到全量
    await page.evaluate(() => document.getElementById('search-clear')?.click())
    await new Promise((r) => setTimeout(r, 900))
    const cleared = await page.evaluate(() => document.querySelectorAll('#grid .serie').length)
    check('清除搜索后恢复全量', cleared === wall.cards, `cleared=${cleared} wall=${wall.cards}`)

    // 分页：有第二页时必须能翻
    if (wall.pagerVisible && wall.info.includes('/')) {
      const before = await page.evaluate(() =>
        (document.getElementById('page-info').textContent || '').trim(),
      )
      await page.evaluate(() => document.getElementById('next')?.click())
      await page.waitForFunction(
        (prev) => (document.getElementById('page-info').textContent || '').trim() !== prev,
        { timeout: 15000, intervalMs: 200, args: [before] },
      )
      const after = await page.evaluate(() =>
        (document.getElementById('page-info').textContent || '').trim(),
      )
      check('点下一页页码变化', after !== before, `${before} → ${after}`)
    } else {
      console.log('  · 只有一页，跳过分页点击断言（分页器不渲染是正确行为）')
    }
  } finally {
    await browser.close()
  }
}

// ------------------------------------------------------------ D. 令牌可读
async function checkTokenReadable(st, invite) {
  console.log('\n[D] 令牌可读（BUG-1027）')
  const t1 = await api('GET', '/api/share/token')
  check('GET /api/share/token 200', t1.status === 200 && typeof t1.json?.token === 'string', `status=${t1.status}`)
  check('返回 32 位十六进制令牌', /^[0-9a-f]{32}$/.test(t1.json.token), `len=${t1.json.token.length}`)
  const t2 = await api('GET', '/api/share/token')
  check('读两次同一个值（读令牌不换新）', t1.json.token === t2.json.token)
  check('与邀请链接里的令牌同源', invite.token === t1.json.token, `${invite.token.slice(0, 6)}… vs ${t1.json.token.slice(0, 6)}…`)

  const afterRead = await api('GET', '/api/share/status')
  check('status 仍只给掩码（完整值不进 status）',
    typeof afterRead.json.token_mask === 'string' && !afterRead.json.token_mask.includes(t1.json.token),
    String(afterRead.json.token_mask))

  const ok = await browse(st.url, `view=series&token=${t1.json.token}`)
  check('读出来的令牌可直接用（200）', ok.status === 200, `status=${ok.status}`)
  return t1.json.token
}

// ------------------------------------------------------------ E. UI 令牌显示
async function checkTokenUi(token) {
  console.log('\n[E] UI：显示令牌 / 收起')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-share"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="share-reveal-token"]'),
      { timeout: 20000, intervalMs: 250 },
    )
    const masked = await page.evaluate(() =>
      (document.querySelector('[data-testid="share-token-value"]').textContent || '').trim(),
    )
    check('默认是掩码（不含完整令牌）', masked.includes('•') && !masked.includes(token), masked)

    await page.evaluate(() => document.querySelector('[data-testid="share-reveal-token"]')?.click())
    await page.waitForFunction(
      (t) => (document.querySelector('[data-testid="share-token-value"]').textContent || '').trim() === t,
      { timeout: 15000, intervalMs: 200, args: [token] },
    )
    const shown = await page.evaluate(() =>
      (document.querySelector('[data-testid="share-token-value"]').textContent || '').trim(),
    )
    check('点「显示令牌」后是完整值', shown === token, shown)
    const note = await page.evaluate(() =>
      (document.querySelector('[data-testid="share-token-note"]').textContent || '').trim(),
    )
    check('同时给出「这是当前令牌」的说明', note.length > 0, note)
    await page.screenshot(path.join(SHOTS, 'share_token_reveal.png'))

    await page.evaluate(() => document.querySelector('[data-testid="share-reveal-token"]')?.click())
    await page.waitForFunction(
      (t) => (document.querySelector('[data-testid="share-token-value"]').textContent || '').trim() !== t,
      { timeout: 15000, intervalMs: 200, args: [token] },
    )
    const remasked = await page.evaluate(() =>
      (document.querySelector('[data-testid="share-token-value"]').textContent || '').trim(),
    )
    check('再点回到掩码', remasked.includes('•') && !remasked.includes(token), remasked)
  } finally {
    await browser.close()
  }
}

// ------------------------------------------------------------ F. 单一地址
async function checkSingleUrl(st) {
  console.log('\n[F] 单一地址（BUG-1026）')
  check('status 只有 url，没有 lan_url / local_url',
    typeof st.url === 'string' &&
      !Object.prototype.hasOwnProperty.call(st, 'lan_url') &&
      !Object.prototype.hasOwnProperty.call(st, 'local_url'),
    Object.keys(st).join(','))
  check('url 是网卡地址而不是回环（本机也用它）',
    /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/s\/$/.test(st.url) && !st.url.includes('127.0.0.1'), st.url)
  const res = await fetch(st.url, { headers: { Accept: 'text/html' } })
  const body = await res.text()
  check('本机用这个地址就能打开页面', res.status === 200 && body.includes('id="gate-form"'),
    `status=${res.status}`)
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  const snap = await fx.begin()
  try {
    const st = snap.status
    const inviteRes = await api('POST', '/api/share/invite')
    const invite = { url: inviteRes.json.url, token: inviteRes.json.url.split('token=')[1] }
    const series = await checkCatalog(st.url, invite.token)
    await checkZip(st.url, invite.token, series)
    await checkBrowser(st, invite, series)
    const token = await checkTokenReadable(st, invite)
    await checkTokenUi(token)
    await checkSingleUrl(st)
    console.log(`\nverify_share_catalog: ${checks}/${checks} PASS`)
  } finally {
    await fx.end(snap)
  }
}

main().catch((e) => {
  console.error('\nverify_share_catalog FAILED:', e.message)
  process.exitCode = 1
})
