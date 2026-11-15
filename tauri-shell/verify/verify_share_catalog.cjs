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
 * 九段，缺一不算通过：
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
 *   G. 分类（BUG-1029）：剧集独立一类，其余按文件类型（视频/图片/音频/其他）分列；
 *      `counts` 与列表 `total` 同源、四类之和 == 散片总数、分集不漏进文件分类、
 *      非法/互斥参数 422。
 *   H. 分类导航渲染：五枚分类都在、计数与接口同源、0 计数禁用、切换后是文件列表
 *      而不是剧集墙、搜索占位随分类变化。
 *   I. 就地浏览（BUG-1031）：raw 支持 Range（206）；可预览条目名字是按钮、点开浮层里
 *      出现对应媒体且 src 指向该条目；Esc 关闭并清空舞台；「下一个」跟随；
 *      不可预览的条目仍是下载链接（分支真的在判类型）；切分类浮层不残留。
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
    const wall = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      return {
        cards: document.querySelectorAll('#grid .serie').length,
        // 可见性一律读计算样式（BUG-1030：hidden 会被 display 规则覆盖）
        pagerVisible: shown('pager'),
        info: (document.getElementById('page-info').textContent || '').trim(),
      }
    })
    check('剧集墙有卡片', wall.cards > 0, JSON.stringify(wall))
    await page.screenshot(path.join(SHOTS, 'share_catalog_wall.png'))

    if (!series) {
      console.log('  · 没有剧集，跳过分集视图断言')
      return
    }

    // 点第一张卡 → 分集视图（crumb + 打包下载入口）
    await page.evaluate(() => document.querySelector('#grid .serie')?.click())
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('crumb')).display !== 'none',
      { timeout: 15000, intervalMs: 200 },
    )
    const detail = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      return {
        crumbTitle: (document.getElementById('crumb-title').textContent || '').trim(),
        zipHref: document.getElementById('zip-link').getAttribute('href') || '',
        zipVisible: shown('zip-link'),
        rows: document.querySelectorAll('#list li').length,
        // 判据必须读**计算样式**：`hidden` 属性会被 `display:grid` 覆盖（BUG-1030）
        wallShown: shown('grid'),
      }
    })
    check('进入剧集详情（crumb 显示剧名）', detail.crumbTitle.length > 0, detail.crumbTitle)
    check('详情列出分集行，且剧集墙真的不显示',
      detail.rows > 0 && detail.wallShown === false, JSON.stringify(detail))
    check('打包下载入口指向 /s/series/:id/zip',
      detail.zipVisible && /\/s\/series\/\d+\/zip\?token=/.test(detail.zipHref), detail.zipHref)
    await page.screenshot(path.join(SHOTS, 'share_catalog_detail.png'))

    // 返回剧集墙
    await page.evaluate(() => document.getElementById('crumb-back')?.click())
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('grid')).display !== 'none',
      { timeout: 15000, intervalMs: 200 },
    )
    const back = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      return {
        cards: document.querySelectorAll('#grid .serie').length,
        wallShown: shown('grid'),
        crumbShown: shown('crumb'),
      }
    })
    check('返回后回到剧集墙', back.cards > 0 && back.wallShown === true && back.crumbShown === false,
      JSON.stringify(back))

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

// ------------------------------------------------------------ G. 分类（BUG-1029）
/**
 * 共享的对象是**剧集**（第一等公民），其余内容按**文件类型**分类全部列出。
 *
 * 判据全部是可重放的接口相等关系：
 *   - 每个视图都带 `counts`；
 *   - `counts.<cat>` == 该分类列表的 `total`（同源，不是两套算法）；
 *   - 四类之和 == 散片总数（不重不漏）；
 *   - 剧集分集不出现在任何文件分类里（分类不重叠）；
 *   - 非法/互斥参数 422（静默忽略会变成「选了视频却看到全部」）。
 */
async function checkCategories(url, token, series) {
  console.log('\n[G] 分类：剧集独立 + 其余按文件类型（BUG-1029）')
  const wall = await browse(url, `view=series&page_size=100&token=${token}`)
  check('剧集视图带 counts', !!wall.json?.counts, JSON.stringify(wall.json?.counts))
  const counts = wall.json.counts
  check('counts.series == 剧集墙 total（同源，不是两套算法）',
    counts.series === wall.json.total, `counts=${counts.series} total=${wall.json.total}`)

  const cats = ['video', 'photo', 'audio', 'file']
  const got = {}
  for (const c of cats) {
    const r = await browse(url, `view=items&kind=${c}&page_size=1&token=${token}`)
    check(`view=items&kind=${c} 200`, r.status === 200, `status=${r.status}`)
    check(`kind=${c}: 列表 total == counts.${c}`,
      r.json.total === counts[c], `total=${r.json.total} counts=${counts[c]}`)
    got[c] = r.json.total
  }

  const loose = await browse(url, `view=items&page_size=1&token=${token}`)
  const sum = cats.reduce((n, c) => n + got[c], 0)
  check('四类之和 == 散片总数（不重不漏）', sum === loose.json.total,
    `sum=${sum} loose=${loose.json.total}`)
  check('items 视图（无 series/kind）就是散片口径，不含剧集分集',
    loose.json.total === sum, `loose=${loose.json.total} sum=${sum}`)

  // 剧集分集不得漏进文件分类
  if (series) {
    const eps = await browse(url, `view=items&series=${series.id}&page_size=100&token=${token}`)
    const entries = eps.json?.entries || []
    check('该剧有分集', entries.length > 0, `eps=${entries.length}`)
    check('每集都回带 series_id（证明它们属于剧集分类）',
      entries.every((e) => e.series_id === series.id))
    const epIds = entries.map((e) => e.id)
    const allLoose = await browse(url, `view=items&page_size=100&token=${token}`)
    const leak = (allLoose.json?.entries || []).filter((e) => epIds.includes(e.id))
    check('分集不出现在散片列表里（分类不重叠）', leak.length === 0, `leak=${leak.length}`)
    const k = entries[0].kind
    if (cats.includes(k)) {
      const inCat = await browse(url, `view=items&kind=${k}&page_size=100&token=${token}`)
      check(`分集也不在 kind=${k} 分类里`,
        !(inCat.json?.entries || []).some((e) => epIds.includes(e.id)))
    }
  }

  const bad = await browse(url, `view=items&kind=movie&token=${token}`)
  check('未知 kind → 422（不静默忽略）', bad.status === 422, `status=${bad.status}`)
  const clash = await browse(url, `view=items&kind=video&series=1&token=${token}`)
  check('kind 与 series 同给 → 422（两者互斥）', clash.status === 422, `status=${clash.status}`)
  return counts
}

// ------------------------------------------------------------ H. 分类导航渲染
async function checkCategoryUi(invite, counts) {
  console.log('\n[H] 真实渲染：五个分类可切换、计数可见（BUG-1029）')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1600 })
    const nav = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('.tabs .tab'))
      return {
        cats: tabs.map((b) => b.getAttribute('data-cat')),
        counts: tabs.map((b) => (b.querySelector('.n')?.textContent || '').trim()),
        disabled: tabs.map((b) => b.disabled),
        active: tabs.filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.getAttribute('data-cat')),
      }
    })
    check('五个分类都在（剧集 + 视频/图片/音频/其他）',
      nav.cats.join(',') === 'series,video,photo,audio,file', nav.cats.join(','))
    check('同时只有一个分类被选中', nav.active.length === 1, JSON.stringify(nav.active))
    check('剧集计数与接口 counts 同源',
      Number(nav.counts[0] || 0) === counts.series, `ui=${nav.counts[0]} api=${counts.series}`)

    // 0 计数的分类不是入口（点了必然是空页）
    const zeroIdx = nav.cats.findIndex((c) => counts[c] === 0)
    if (zeroIdx >= 0 && nav.active[0] !== nav.cats[zeroIdx]) {
      check(`0 计数的分类被禁用（${nav.cats[zeroIdx]}）`, nav.disabled[zeroIdx] === true,
        JSON.stringify(nav.disabled))
    } else {
      console.log('  · 所有分类都有内容，跳过「0 计数禁用」断言')
    }

    const target = ['video', 'photo', 'audio', 'file'].find((c) => counts[c] > 0)
    if (!target) {
      console.log('  · 没有散片，跳过分类切换断言（剧集分类已验）')
      await page.screenshot(path.join(SHOTS, 'share_catalog_categories.png'))
      return
    }
    await page.evaluate((c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.click(), target)
    await page.waitForFunction(
      (c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.getAttribute('aria-selected') === 'true',
      { timeout: 15000, intervalMs: 200, args: [target] },
    )
    const inCat = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      return {
        rows: document.querySelectorAll('#list li').length,
        // 计算样式而非 `hidden` 属性：`display:grid` 会覆盖 hidden（BUG-1030）
        gridShown: shown('grid'),
        listShown: shown('list'),
        placeholder: document.getElementById('search-input').placeholder,
        crumbShown: shown('crumb'),
        zipShown: shown('zip-link'),
        emptyShown: shown('empty'),
        info: (document.getElementById('page-info').textContent || '').trim(),
      }
    })
    check(`切到「${target}」后是文件列表（剧集墙真的收起）`,
      inCat.gridShown === false && inCat.listShown === true && (inCat.rows > 0 || inCat.emptyShown),
      JSON.stringify(inCat))
    check('文件分类里没有剧集面包屑 / 打包入口',
      inCat.crumbShown === false && inCat.zipShown === false)
    check('搜索占位随分类变化（不再是「搜索剧集」）',
      inCat.placeholder.includes('搜索') && !inCat.placeholder.includes('剧集'), inCat.placeholder)
    check('该分类列表条数受 page_size 约束（服务端分页）',
      inCat.rows <= 24, `rows=${inCat.rows}`)
    // 切分类后分页条不得残留上一个分类的读数（hidden 也要清文本，否则 DOM 在撒谎）
    check('分页读数属于当前分类（无残留）',
      inCat.info === '' || inCat.info.includes(String(counts[target])),
      `info=${JSON.stringify(inCat.info)} counts=${counts[target]}`)
    await page.screenshot(path.join(SHOTS, `share_catalog_cat_${target}.png`))

    await page.evaluate(() => document.querySelector('.tabs .tab[data-cat="series"]')?.click())
    await page.waitForFunction(
      () =>
        getComputedStyle(document.getElementById('grid')).display !== 'none' ||
        getComputedStyle(document.getElementById('empty')).display !== 'none',
      { timeout: 15000, intervalMs: 200 },
    )
    const backWall = await page.evaluate(() => document.querySelectorAll('#grid .serie').length)
    if (counts.series > 0) {
      check('切回剧集分类后剧集墙回来', backWall > 0, `cards=${backWall}`)
    }

    // 反向验牙（BUG-1030）：可见性判据若只是读 DOM 属性，下面这步改不掉它。
    if (counts.series > 0 && backWall > 0) {
      await page.evaluate(() => document.querySelector('#grid .serie')?.click())
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('grid')).display === 'none',
        { timeout: 15000, intervalMs: 200 },
      )
      console.log('  · 分集页：剧集墙计算样式为 none')
      await page.evaluate(() => {
        const st = document.createElement('style')
        // 顶掉兜底规则：判据若真的读计算样式，这里必须读到非 none。
        st.textContent = '[hidden]{display:grid !important}'
        document.head.appendChild(st)
      })
      const spoiled = await page.evaluate(() =>
        getComputedStyle(document.getElementById('grid')).display,
      )
      check('反向验牙：顶掉 [hidden] 兜底后同一判据不再为 none', spoiled !== 'none', spoiled)
    }
  } finally {
    await browser.close()
  }
}

// ------------------------------------------- I. 就地浏览（BUG-1031）
/**
 * 访客站的「浏览」必须是真的浏览：点条目就地打开（图片放大 / 视频播放 / 音频播放），
 * 不离开列表；下载是另一个入口。旧实现把名字写成 `<a href=raw>`，点一下整页跳走。
 *
 * 判据分三层，缺一不可：
 *  1. 字节端点层：`Range` → 206 + `Accept-Ranges` + `Content-Range`（`<video>` 拖进度条的前提，
 *     没有它「能播」只是「能开始播」）；
 *  2. 结构层：可预览条目的名字是 `<button>`，不可预览的仍是 `<a download>` ——
 *     证明分支真的在判类型，而不是「全都做成了按钮」；
 *  3. 行为层：点开 → 浮层里出现对应媒体且 `src` 指向该条目 raw；Esc 关闭；
 *     翻下一个标题跟着变；切分类浮层自动收起。
 */
async function checkBrowseInPlace(st, invite, counts) {
  console.log('\n[I] 就地浏览：点内容就地播放/放大，下载另走一条（BUG-1031）')
  const token = invite.token
  // `invite.url` 是带 `?token=` 的**落地链接**（给浏览器用）；接口基址必须用 `st.url`，
  // 拿落地链接去拼 `…/s/?token=xxxbrowse?…` 只会取回页面 HTML（json 为 null）。
  const url = st.url

  const kind = ['video', 'photo', 'audio'].find((c) => counts[c] > 0)
  check('库里有可预览的内容（视频/图片/音频至少一类非空）', !!kind, JSON.stringify(counts))
  const list = await browse(url, `view=items&kind=${kind}&page_size=24&token=${token}`)
  const entry = (list.json?.entries || [])[0]
  check('该分类第一页有条目', !!entry, `kind=${kind} total=${list.json?.total}`)

  // ① 字节端点层
  const rawUrl = `${url}items/${entry.id}/raw?token=${token}`
  const r206 = await fetch(rawUrl, { headers: { Range: 'bytes=0-99' } })
  check('raw 支持 Range → 206（视频能拖进度条的前提）', r206.status === 206, `status=${r206.status}`)
  check('raw 回 Accept-Ranges: bytes',
    r206.headers.get('accept-ranges') === 'bytes', String(r206.headers.get('accept-ranges')))
  const cr = r206.headers.get('content-range') || ''
  check('raw 回自洽的 Content-Range', /^bytes 0-99\/\d+$/.test(cr), cr)
  await r206.arrayBuffer()

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1600 })

    await page.evaluate((c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.click(), kind)
    // 等的是「这一类的行」而不是「有行」：切分类的瞬间旧列表还在 DOM 里，
    // 只看 rows>0 会立刻为真 ⇒ 点到上一类的行，后面的断言全在验错对象。
    await page.waitForFunction(
      (label) => {
        const b = document.querySelector('#list li .kind')
        return !!b && (b.textContent || '').trim() === label
      },
      { timeout: 20000, intervalMs: 200, args: ['视频'] },
    )

    // ② 结构层：可预览 → 按钮
    const rows = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#list li')).map((li) => {
        const n = li.querySelector('.name')
        return {
          id: Number(li.getAttribute('data-item-id')),
          title: (n?.textContent || '').trim(),
          tag: n?.tagName || '',
          download: n?.hasAttribute('download') || false,
        }
      }),
    )
    check('可预览条目的名字是 <button>（点了就地打开，不是整页跳走）',
      rows[0]?.tag === 'BUTTON', `${rows[0]?.tag} / rows=${rows.length}`)
    check('列表里每条都带 data-item-id（浮层与列表同一身份）',
      rows.every((r) => Number.isFinite(r.id) && r.id > 0), `${rows.length} rows`)

    // ③ 行为层：点开 → 浮层里是对应媒体
    const wantTag = kind === 'video' ? 'VIDEO' : kind === 'photo' ? 'IMG' : 'AUDIO'
    await page.evaluate(() => document.querySelector('#list li .name').click())
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('viewer')).display !== 'none',
      { timeout: 15000, intervalMs: 100 },
    )
    const opened = await page.evaluate(() => {
      const media = document.querySelector('#viewer-stage video, #viewer-stage img, #viewer-stage audio')
      return {
        tag: media ? media.tagName : null,
        src: media?.getAttribute('src') || '',
        title: (document.getElementById('viewer-title').textContent || '').trim(),
        dl: document.getElementById('viewer-download').getAttribute('href') || '',
        locked: document.body.classList.contains('locked'),
      }
    })
    check(`浮层里是 ${wantTag}（按类型选媒体元素）`, opened.tag === wantTag, String(opened.tag))
    check('浮层媒体 src 指向该条目 raw',
      opened.src.includes(`/s/items/${rows[0].id}/raw`), opened.src)
    check('浮层标题 == 列表行标题', opened.title === rows[0].title, `${opened.title} vs ${rows[0].title}`)
    check('浮层「下载」指向同一条目（浏览与下载同一字节）',
      opened.dl.includes(`/s/items/${rows[0].id}/raw`), opened.dl)
    check('浮层打开时页面不滚动（body.locked）', opened.locked === true)
    // 真的解码出画面才算「能看」：src 对但 401/非媒体流时 readyState 永远停在 0，
    // 屏幕上只有一块黑——只断言 src 会放过这种情况。
    await page.waitForFunction(
      () => {
        const v = document.querySelector('#viewer-stage video')
        return !!v && v.readyState >= 2 && v.videoWidth > 0
      },
      { timeout: 30000, intervalMs: 200 },
    )
    const vready = await page.evaluate(() => {
      const v = document.querySelector('#viewer-stage video')
      return { rs: v.readyState, w: v.videoWidth, h: v.videoHeight, dur: Math.round(v.duration || 0) }
    })
    check('视频真的解码出画面（readyState≥2 且 videoWidth>0）',
      vready.w > 0 && vready.h > 0, JSON.stringify(vready))
    await page.screenshot(path.join(SHOTS, 'share_catalog_viewer.png'))

    // Esc 关闭
    await page.pressKey('Escape')
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('viewer')).display === 'none',
      { timeout: 10000, intervalMs: 100 },
    )
    const afterEsc = await page.evaluate(() => ({
      display: getComputedStyle(document.getElementById('viewer')).display,
      locked: document.body.classList.contains('locked'),
      stageEmpty: document.querySelectorAll('#viewer-stage *').length === 0,
    }))
    check('Esc 关闭浮层', afterEsc.display === 'none', afterEsc.display)
    check('关闭后解除滚动锁并清空舞台（不留后台播放）',
      afterEsc.locked === false && afterEsc.stageEmpty === true, JSON.stringify(afterEsc))

    // 翻下一个：标题与 src 必须跟随
    const names = rows.map((r) => r.title)
    if (rows.length > 1) {
      await page.evaluate(() => document.querySelector('#list li .name').click())
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('viewer')).display !== 'none',
        { timeout: 15000, intervalMs: 100 },
      )
      await page.evaluate(() => document.getElementById('viewer-next').click())
      const stepped = await page.evaluate(() => ({
        title: (document.getElementById('viewer-title').textContent || '').trim(),
        src: document.querySelector('#viewer-stage video, #viewer-stage img, #viewer-stage audio')
          ?.getAttribute('src') || '',
      }))
      check('「下一个」换成下一行（标题变了）', stepped.title !== names[0], stepped.title)
      check('「下一个」的 src 指向下一行条目', stepped.src.includes(`/s/items/${rows[1].id}/raw`), stepped.src)
      await page.pressKey('Escape')
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('viewer')).display === 'none',
        { timeout: 10000, intervalMs: 100 },
      )
    } else {
      console.log('  · 该分类本页只有 1 条，跳过「下一个」断言')
    }

    // 图片分类：打开的是 <img>，而且真的解码出来了（src 对但 401/404 时是破图，
    // 只看 src 断言不出来 —— 必须等 naturalWidth）
    if (counts.photo > 0) {
      await page.evaluate(() => document.querySelector('.tabs .tab[data-cat="photo"]')?.click())
      await page.waitForFunction(
        () => {
          const b = document.querySelector('#list li .kind')
          return !!b && (b.textContent || '').trim() === '图片'
        },
        { timeout: 20000, intervalMs: 200 },
      )
      await page.evaluate(() => document.querySelector('#list li .name').click())
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('viewer')).display !== 'none',
        { timeout: 15000, intervalMs: 100 },
      )
      const photoTag = await page.evaluate(() => {
        const m = document.querySelector('#viewer-stage img')
        return { tag: m ? m.tagName : null, src: m?.getAttribute('src') || '' }
      })
      check('图片条目打开的是 <img>（就地放大）', photoTag.tag === 'IMG', String(photoTag.tag))
      check('图片 src 指向 raw 端点', photoTag.src.includes('/s/items/'), photoTag.src)
      await page.waitForFunction(
        () => {
          const m = document.querySelector('#viewer-stage img')
          return !!m && m.complete && m.naturalWidth > 0
        },
        { timeout: 20000, intervalMs: 200 },
      )
      const decoded = await page.evaluate(() => {
        const m = document.querySelector('#viewer-stage img')
        return { w: m.naturalWidth, h: m.naturalHeight }
      })
      check('图片真的解码出来（naturalWidth > 0，不是破图）', decoded.w > 0, JSON.stringify(decoded))
      await page.screenshot(path.join(SHOTS, 'share_catalog_viewer_photo.png'))
      await page.pressKey('Escape')
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('viewer')).display === 'none',
        { timeout: 10000, intervalMs: 100 },
      )
    } else {
      console.log('  · 图片分类为空，跳过图片预览断言')
    }

    // 结构层反证：不可预览的分类仍是下载链接（分支真的在判类型）
    if (counts.file > 0) {
      await page.evaluate(() => document.querySelector('.tabs .tab[data-cat="file"]')?.click())
      await page.waitForFunction(
        () => {
          const b = document.querySelector('#list li .kind')
          return !!b && (b.textContent || '').trim() === '文件'
        },
        { timeout: 20000, intervalMs: 200 },
      )
      const fileRow = await page.evaluate(() => {
        const n = document.querySelector('#list li .name')
        return { tag: n?.tagName || '', download: n?.hasAttribute('download') || false }
      })
      check('不可预览的条目仍是下载链接（不是空按钮）',
        fileRow.tag === 'A' && fileRow.download === true, JSON.stringify(fileRow))
      const viewerAfterSwitch = await page.evaluate(
        () => getComputedStyle(document.getElementById('viewer')).display,
      )
      check('切分类后浮层不残留', viewerAfterSwitch === 'none', viewerAfterSwitch)
    } else {
      console.log('  · 「其他」分类为空，跳过不可预览分支断言')
    }
  } finally {
    await browser.close()
  }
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
    const counts = await checkCategories(st.url, invite.token, series)
    await checkCategoryUi(invite, counts)
    await checkBrowseInPlace(st, invite, counts)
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
