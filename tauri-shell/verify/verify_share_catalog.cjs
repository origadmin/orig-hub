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
 * 十二段，缺一不算通过：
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
 *   J. 剧集卡片就地浏览（BUG-1032）：卡片上有独立浏览区（点开即播第一集、浮层带剧名/
 *      SxEy/i:N）、真解码、「下一个」跨集；浮层「N 集」与卡片底栏都能落到分集列表。
 *   K. 自动加载（BUG-1033）：没有翻页按钮，滚到底自动**追加**下一页（首条仍在）、
 *      读数走到「已全部加载 · 共 M」、到底后不再发请求、搜索重置回第一屏。
 *   L. 排序（BUG-1034）：剧集/散片/分集三处选项组不同；非法与跨读法 sort 一律 422；
 *      切排序后列表首项 == 接口同 sort 首项；搜索不清掉排序。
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
  console.log('\n[C] 真实渲染：剧集 → 分集 → 返回；搜索；无手点翻页')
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
        sentinelShown: shown('sentinel'),
        loadState: (document.getElementById('load-state').textContent || '').trim(),
        // 手点翻页必须真的不在 DOM 里（BUG-1033），不是藏起来
        pagerButtons: document.querySelectorAll('#prev, #next, #pager').length,
      }
    })
    check('剧集墙有卡片', wall.cards > 0, JSON.stringify(wall))
    check('没有「上一页 / 下一页」按钮（改由滚到底自动加载）',
      wall.pagerButtons === 0, `found=${wall.pagerButtons}`)
    await page.screenshot(path.join(SHOTS, 'share_catalog_wall.png'))

    if (!series) {
      console.log('  · 没有剧集，跳过分集视图断言')
      return
    }

    // 点第一张卡的「查看分集」→ 分集视图（crumb + 打包下载入口）
    await page.evaluate(() => document.querySelector('#grid .serie [data-serie-open]')?.click())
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

    // 进度读数：「已看到多少 / 一共多少」——滚动的行为本身在 K 段验。
    check('底部有进度读数（哨兵可见 + 文本带「共 N 项」）',
      wall.sentinelShown === true && wall.loadState.includes('共'),
      JSON.stringify({ shown: wall.sentinelShown, text: wall.loadState }))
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
        loadState: (document.getElementById('load-state').textContent || '').trim(),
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
    // 切分类后进度读数不得残留上一个分类的总数（旧实现在这里撒过谎）。
    check('进度读数属于当前分类（无残留）',
      inCat.loadState === '' || inCat.loadState.includes(String(counts[target])),
      `state=${JSON.stringify(inCat.loadState)} counts=${counts[target]}`)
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
      await page.evaluate(() => document.querySelector('#grid .serie [data-serie-open]')?.click())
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
    //
    // 库里存在「列表里有、字节取不到」的条目（如 #392：raw 404），也有编码不受支持的 mp4：
    // 所以**逐行往下试**，但「一条都解不了」必须 FAIL —— 那是字节没送到，不是源文件问题。
    const waitDecided = () =>
      page.waitForFunction(
        () => {
          const v = document.querySelector('#viewer-stage video')
          if (v) return v.readyState >= 2 || !!v.error
          const m = document.querySelector('#viewer-stage img')
          if (m) return m.complete
          const a = document.querySelector('#viewer-stage audio')
          if (a) return a.readyState >= 1 || !!a.error
          return false
        },
        { timeout: 30000, intervalMs: 200 },
      )
    const readStage = () =>
      page.evaluate(() => {
        const v = document.querySelector('#viewer-stage video')
        if (v) {
          return {
            kind: 'video',
            ok: v.readyState >= 2 && v.videoWidth > 0,
            detail: { rs: v.readyState, w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.code : null },
          }
        }
        const m = document.querySelector('#viewer-stage img')
        if (m) return { kind: 'photo', ok: m.naturalWidth > 0, detail: { w: m.naturalWidth } }
        const a = document.querySelector('#viewer-stage audio')
        if (a) return { kind: 'audio', ok: a.readyState >= 1, detail: { rs: a.readyState } }
        return { kind: null, ok: false, detail: null }
      })
    const triedRows = []
    let decodedRow = null
    for (let i = 0; i < Math.min(rows.length, 4); i++) {
      await waitDecided()
      const got = await readStage()
      triedRows.push({ id: rows[i]?.id, ...got })
      if (got.ok) { decodedRow = got; break }
      await page.evaluate(() => document.getElementById('viewer-next').click())
    }
    check('至少一条真的解码出画面（readyState≥2 且 videoWidth>0）', !!decodedRow,
      JSON.stringify(triedRows))
    const broken = triedRows.filter((t) => !t.ok)
    if (broken.length) {
      console.log(`  · 有 ${broken.length} 条打不开（字节缺失或编码不受支持，属数据问题）：` +
        JSON.stringify(broken.map((b) => ({ id: b.id, err: b.detail?.err }))))
    }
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

// ------------------------------------------- J. 剧集卡片就地浏览（BUG-1032）
/**
 * 剧集卡片本身就是浏览入口：点开就地打开浮层、第一集直接播，左右翻集不离开这一页；
 * 分集列表仍是独立入口（卡片底栏 + 浮层里的「N 集」）。
 *
 * 旧实现的卡片只有「进分集列表」一个动作，而 `openViewer` 只吃 `state.entries`
 * （剧集墙没有 entries）⇒ 剧集在结构上无法就地浏览，点一次只能到列表、再点一次才播。
 *
 * 判据（任一失败即未修好）：
 *  1. 结构：卡片里有独立浏览区（`data-serie-play`）与独立列表区（`data-serie-open`）；
 *  2. 行为：点浏览区 → 浮层出现，而 `#list` / `#crumb` 仍隐藏（没有先跳进列表）；
 *  3. 上下文：标题以剧名开头、meta 带 `SxEy` 与 `i/N`、栏里有「N 集」；
 *  4. 真解码：`readyState>=2 && videoWidth>0`（浮层开了但一片黑不算能看）；
 *  5. 翻集：「下一个」的 src 与标题都跟随第二集；
 *  6. 出口：浮层「N 集」与卡片底栏都能落到同一部剧的分集列表。
 */
async function checkSeriesInPlace(st, invite) {
  console.log('\n[J] 剧集卡片就地浏览：点开即看第一集（BUG-1032）')
  const token = invite.token
  const url = st.url

  // 挑一部「可预览分集 ≥ 2」的剧集：跨集翻页断言需要第二集。
  // 只在前几页里找（页内定位，不用搜索框）—— 搜索是 300ms 防抖触发的另一次 load，
  // 若在浮层打开期间才落地会把浮层收起；那是脚本自己的竞态，不该拿来当页面缺陷。
  let target = null
  let entries = []
  let targetPage = 1
  for (let p = 1; p <= 3 && !target; p++) {
    const wall = await browse(url, `view=series&page_size=24&page=${p}&token=${token}`)
    const candidates = (wall.json?.series || [])
      .filter((s) => s.episode_count >= 2)
      .sort((a, b) => a.episode_count - b.episode_count)
      .slice(0, 5)
    for (const s of candidates) {
      const d = await browse(url, `view=items&series=${s.id}&page_size=100&token=${token}`)
      const list = d.json?.entries || []
      if (list.filter((e) => ['video', 'photo', 'audio'].includes(e.kind)).length >= 2) {
        target = s
        entries = list
        targetPage = p
        break
      }
    }
  }
  if (!target) {
    console.log('  · 前三页里没有「≥2 集可预览」的剧集，跳过剧集就地浏览断言')
    return
  }
  const playable = entries.filter((e) => ['video', 'photo', 'audio'].includes(e.kind))
  console.log(`  · 目标剧集 #${target.id}「${target.title}」${target.episode_count} 集 / 可预览 ${playable.length}（第 ${targetPage} 页）`)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1600 })

    // 目标可能在第 N 屏：滚到底让自动加载把它带进来（BUG-1033 之后没有翻页按钮可点）。
    const ensureCard = async (id) => {
      for (let i = 0; i < 16; i++) {
        const has = await page.evaluate(
          (x) => !!document.querySelector(`#grid .serie [data-serie-play="${x}"]`), id)
        if (has) return true
        const done = await page.evaluate(
          () => document.getElementById('sentinel')?.getAttribute('data-done') === 'true')
        if (done) return false
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        await new Promise((r) => setTimeout(r, 700))
      }
      return false
    }
    check('滚动自动加载把目标剧集带进了 DOM', (await ensureCard(target.id)) === true,
      `card=${target.id}`)

    const card = await page.evaluate((id) => {
      const c = document.querySelector(`#grid .serie[data-series-id="${id}"]`)
      const play = c?.querySelector('[data-serie-play]')
      const open = c?.querySelector('[data-serie-open]')
      return {
        tag: c?.tagName || '',
        playTag: play?.tagName || '',
        openTag: open?.tagName || '',
        playText: (play?.textContent || '').trim(),
        openText: (open?.textContent || '').trim(),
      }
    }, target.id)
    check('剧集卡片有独立浏览区（`data-serie-play` 是按钮）',
      card.playTag === 'BUTTON', JSON.stringify(card))
    check('剧集卡片同时保留分集列表入口（`data-serie-open` 带集数）',
      card.openTag === 'BUTTON' && /\d+\s*集/.test(card.openText), card.openText)
    check('卡片上写明「点开即看」（浏览不是隐藏动作）', /看|播/.test(card.playText), card.playText)

    // 点浏览区 → 浮层，且**没有**先渲染分集列表
    await page.evaluate((id) =>
      document.querySelector(`#grid .serie [data-serie-play="${id}"]`).click(), target.id)
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('viewer')).display !== 'none',
      { timeout: 20000, intervalMs: 100 },
    )
    const opened = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      const media = document.querySelector('#viewer-stage video, #viewer-stage img, #viewer-stage audio')
      return {
        title: (document.getElementById('viewer-title').textContent || '').trim(),
        meta: (document.getElementById('viewer-meta').textContent || '').trim(),
        seriesBtn: (document.getElementById('viewer-series').textContent || '').trim(),
        seriesShown: shown('viewer-series'),
        stage: media ? media.tagName : '',
        src: media?.getAttribute('src') || '',
        listShown: shown('list'),
        crumbShown: shown('crumb'),
        locked: document.body.classList.contains('locked'),
      }
    })
    check('点卡片就地打开浮层，没有先跳进分集列表',
      opened.listShown === false && opened.crumbShown === false, JSON.stringify(opened))
    check('浮层标题以剧名开头（有剧集上下文，不是裸条目名）',
      opened.title.startsWith(target.title), `${opened.title} vs ${target.title}`)
    check('浮层 meta 带季/集号（SxEy）', /S\d+E\d+/.test(opened.meta), opened.meta)
    check('浮层 meta 带「i/N」集序', /\d+\/\d+/.test(opened.meta), opened.meta)
    check('浮层栏有「N 集」出口（落到分集列表）',
      opened.seriesShown && /\d+\s*集/.test(opened.seriesBtn), opened.seriesBtn)
    check('浮层里是第一集（src 指向接口第一条）',
      opened.src.includes(`/s/items/${playable[0].id}/raw`), opened.src)
    check('浮层打开时页面不滚动（body.locked）', opened.locked === true)

    // 翻集：「下一个」必须换到第二集（src / 标题 / 集序三者一起跟随）
    await page.evaluate(() => document.getElementById('viewer-next').click())
    const stepped = await page.evaluate(() => ({
      title: (document.getElementById('viewer-title').textContent || '').trim(),
      meta: (document.getElementById('viewer-meta').textContent || '').trim(),
      src: document.querySelector('#viewer-stage video, #viewer-stage img, #viewer-stage audio')
        ?.getAttribute('src') || '',
    }))
    check('「下一个」翻到第二集（src 跟随）',
      stepped.src.includes(`/s/items/${playable[1].id}/raw`), stepped.src)
    check('翻集后标题跟着变（不是第一集的标题）',
      stepped.title !== opened.title, stepped.title)
    check('翻集后集序变成 2/N', /2\/\d+/.test(stepped.meta), stepped.meta)
    await page.screenshot(path.join(SHOTS, 'share_series_viewer.png'))

    // 真解码：只看 src 会放过「浮层开了但一片黑」。
    //
    // 为什么允许「换一项再验」：库里有编码不受浏览器支持的 mp4（`error.code=4`，
    // 例如 HEVC/AV1 变体），那是源文件问题，不该让「这一集解不了」冒充
    // 「页面没把字节送到」。但如果**一项都解不了**，就是字节没到 —— 必须 FAIL。
    const waitDecided = () =>
      page.waitForFunction(
        () => {
          const v = document.querySelector('#viewer-stage video')
          if (v) return v.readyState >= 2 || !!v.error
          const m = document.querySelector('#viewer-stage img')
          if (m) return m.complete
          const a = document.querySelector('#viewer-stage audio')
          if (a) return a.readyState >= 1 || !!a.error
          return false
        },
        { timeout: 30000, intervalMs: 200 },
      )
    const readDecode = () =>
      page.evaluate(() => {
        const v = document.querySelector('#viewer-stage video')
        if (v) {
          return {
            kind: 'video',
            ok: v.readyState >= 2 && v.videoWidth > 0,
            detail: { rs: v.readyState, w: v.videoWidth, h: v.videoHeight, err: v.error ? v.error.code : null },
          }
        }
        const m = document.querySelector('#viewer-stage img')
        if (m) return { kind: 'photo', ok: m.naturalWidth > 0, detail: { w: m.naturalWidth } }
        const a = document.querySelector('#viewer-stage audio')
        if (a) return { kind: 'audio', ok: a.readyState >= 1, detail: { rs: a.readyState } }
        return { kind: null, ok: false, detail: null }
      })
    const tried = []
    let decoded = null
    for (let i = 0; i < Math.min(playable.length, 4); i++) {
      await waitDecided()
      const got = await readDecode()
      tried.push(got)
      if (got.ok) { decoded = got; break }
      // 这一项解不了：换下一项（最后一集则回绕到第一集）
      await page.evaluate(() => document.getElementById('viewer-next').click())
    }
    check('至少一项在浏览器里真的解码（视频出画面 / 图片出像素）', !!decoded,
      JSON.stringify(tried))
    if (decoded) console.log(`  · 真解码项：${decoded.kind} ${JSON.stringify(decoded.detail)}`)
    const brokenVideos = tried.filter((t) => t.kind === 'video' && !t.ok)
    if (brokenVideos.length) {
      console.log(`  · 有 ${brokenVideos.length} 集视频编码不受浏览器支持（源文件问题，非本页缺陷）：` +
        JSON.stringify(brokenVideos.map((t) => t.detail)))
    }

    // 出口一：浮层里的「N 集」→ 分集列表
    await page.evaluate(() => document.getElementById('viewer-series').click())
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('crumb')).display !== 'none',
      { timeout: 20000, intervalMs: 200 },
    )
    const fromViewer = await page.evaluate(() => {
      const shown = (id) => {
        const el = document.getElementById(id)
        return !!el && getComputedStyle(el).display !== 'none'
      }
      return {
        crumb: (document.getElementById('crumb-title').textContent || '').trim(),
        rows: document.querySelectorAll('#list li').length,
        viewerShown: shown('viewer'),
        zipShown: shown('zip-link'),
      }
    })
    check('浮层「N 集」落到这一部的分集列表（crumb 是剧名、条目 > 0）',
      fromViewer.crumb === target.title && fromViewer.rows > 0, JSON.stringify(fromViewer))
    check('跳列表时浮层已收起（不留遮挡）', fromViewer.viewerShown === false)
    check('分集列表仍有打包下载入口', fromViewer.zipShown === true)
    await page.screenshot(path.join(SHOTS, 'share_series_from_viewer.png'))

    // 出口二：卡片底栏的「查看分集」→ 同一个列表（两个入口都在）
    await page.evaluate(() => document.getElementById('crumb-back').click())
    // 返回剧集墙会重置到第一屏（`crumbBack` 里 page=1），目标在第 N 屏就让滚动再带回来一次。
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('grid')).display !== 'none',
      { timeout: 20000, intervalMs: 200 },
    )
    check('返回剧集墙后滚动仍能找到目标卡片（重置到第一屏是预期的）',
      (await ensureCard(target.id)) === true, `card=${target.id}`)
    await page.evaluate((id) =>
      document.querySelector(`#grid .serie [data-serie-open="${id}"]`).click(), target.id)
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('crumb')).display !== 'none',
      { timeout: 20000, intervalMs: 200 },
    )
    const fromCard = await page.evaluate(() => ({
      crumb: (document.getElementById('crumb-title').textContent || '').trim(),
      viewer: getComputedStyle(document.getElementById('viewer')).display,
    }))
    check('卡片底栏也能进分集列表（列表入口没被「点开即看」吃掉）',
      fromCard.crumb === target.title && fromCard.viewer === 'none', JSON.stringify(fromCard))
  } finally {
    await browser.close()
  }
}

// ------------------------------------------------------------ K. 自动加载
/**
 * K. 自动加载（BUG-1033）：滚到底自己续，页面里没有可点的翻页按钮。
 *
 * 判据（任一失败即未修好）：
 *  1. 结构：`#prev` / `#next` / `#pager` **不在 DOM 里**（藏起来不算）；
 *  2. 追加而非替换：续页后首屏第一条仍在 DOM，数量单调增加；
 *  3. 读数：从「已加载 N / 共 M」走到「已全部加载 · 共 M」，`data-done` 同时变 true；
 *  4. 到底后再滚**不再发请求**（否则就是滚一下重复拉同一页）；
 *  5. 搜索 = 重置回第一屏，不是把已加载的几百条继续留着。
 */
async function checkAutoLoad(invite, counts) {
  console.log('\n[K] 自动加载：滚到底自己续（BUG-1033）')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1600 })
    // 拦页面自己的 fetch：判断「到底之后还在不在发请求」
    await page.evaluate(() => {
      window.__req = []
      const of = window.fetch
      window.fetch = function (u, o) {
        window.__req.push(String(u))
        return of.call(this, u, o)
      }
    })

    const read = () =>
      page.evaluate(() => ({
        cards: document.querySelectorAll('#grid .serie').length,
        rows: document.querySelectorAll('#list li').length,
        firstCard: document.querySelector('#grid .serie')?.getAttribute('data-series-id') || '',
        firstRow: document.querySelector('#list li')?.getAttribute('data-item-id') || '',
        text: (document.getElementById('load-state').textContent || '').trim(),
        done: document.getElementById('sentinel')?.getAttribute('data-done') === 'true',
        pagerCount: document.querySelectorAll('#prev, #next, #pager').length,
      }))
    const countOf = (r) => (r.cards > 0 ? r.cards : r.rows)

    const target = ['series', 'video', 'photo', 'audio', 'file'].find((c) => counts[c] > 24)
    if (!target) {
      console.log('  · 没有超过一页（24）的分类，跳过自动加载断言')
      return
    }
    if (target !== 'series') {
      await page.evaluate(
        (c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.click(), target)
      await page.waitForFunction(
        (c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.getAttribute('aria-selected') === 'true',
        { timeout: 15000, intervalMs: 200, args: [target] },
      )
    }

    const start = await read()
    check('没有翻页按钮（自动加载的结构前提）', start.pagerCount === 0, `found=${start.pagerCount}`)
    // 首屏不必恰好一页：一屏填不满时页面会补（`topUp`），但**绝不该**把整库拉下来。
    check(`首屏只取前几页（${countOf(start)} 条 < 总数 ${counts[target]}）`,
      countOf(start) > 0 && countOf(start) <= 48 && countOf(start) < counts[target],
      `loaded=${countOf(start)} total=${counts[target]}`)

    // 滚到底 → 等到数量真的增加
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForFunction(
      (n) => Math.max(
        document.querySelectorAll('#grid .serie').length,
        document.querySelectorAll('#list li').length,
      ) > n,
      { timeout: 25000, intervalMs: 200, args: [countOf(start)] },
    )
    const grown = await read()
    check('滚到底自动续了下一页（数量增加）', countOf(grown) > countOf(start),
      `${countOf(start)} → ${countOf(grown)}`)
    check('续页是**追加**而不是替换（首屏第一条仍在 DOM）',
      target === 'series'
        ? grown.firstCard === start.firstCard && !!start.firstCard
        : grown.firstRow === start.firstRow && !!start.firstRow,
      JSON.stringify({ before: start.firstCard || start.firstRow, after: grown.firstCard || grown.firstRow }))
    check('读数随加载增长（已加载 N / 共 M）',
      /已加载\s*\d+\s*\/\s*共\s*\d+\s*项/.test(grown.text), grown.text)
    await page.screenshot(path.join(SHOTS, `share_autoload_${target}.png`))

    // 一路滚到底（197 条 ≈ 9 屏；上限 20 次足够）
    for (let i = 0; i < 20; i++) {
      const s = await read()
      if (s.done) break
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
      await new Promise((r) => setTimeout(r, 700))
    }
    const end = await read()
    check('滚到底后进入收尾态（data-done=true）', end.done === true,
      JSON.stringify({ done: end.done, text: end.text }))
    check('收尾读数写明总数（已全部加载 · 共 M 项）', /已全部加载/.test(end.text), end.text)
    const m = /共\s*(\d+)\s*项/.exec(end.text)
    check('已加载数等于总数（一页都不少）', !!m && countOf(end) === Number(m[1]),
      `loaded=${countOf(end)} total=${m && m[1]}`)

    // 到底之后不该再发请求
    const reqAtEnd = await page.evaluate(() => window.__req.length)
    await page.evaluate(() => window.scrollTo(0, 0))
    await new Promise((r) => setTimeout(r, 300))
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await new Promise((r) => setTimeout(r, 1500))
    const reqAfter = await page.evaluate(() => window.__req.length)
    check('到底后再滚不再发请求（不重复拉同一页）', reqAfter === reqAtEnd, `${reqAtEnd} → ${reqAfter}`)
    // 证据：滚到底时的收尾态与进度读数（用户验收看的就是这一屏）
    await page.screenshot(path.join(SHOTS, 'share_autoload_bottom.png'))

    // 搜索 = 重置到第一屏
    const sample = await page.evaluate(() =>
      (document.querySelector('#grid .serie .name, #list li .name')?.textContent || '').trim())
    const needle = sample.slice(0, 2)
    if (needle.length >= 2) {
      await page.evaluate((q) => {
        const el = document.getElementById('search-input')
        el.value = q
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }, needle)
      await new Promise((r) => setTimeout(r, 1500))
      const searched = await read()
      check('搜索把列表重置回第一屏（不是继续在已加载的几百条上筛）',
        countOf(searched) <= 48 && countOf(searched) < countOf(end),
        `${countOf(end)} → ${countOf(searched)}`)
    }
  } finally {
    await browser.close()
  }
}

// ------------------------------------------------------------ L. 排序
/**
 * L. 排序（BUG-1034）：剧集墙 / 散片 / 分集三处都能排，且排序在服务端。
 *
 * 判据（任一失败即未修好）：
 *  1. 非法 `sort` → 422（不静默落回默认序）；跨读法的排序（剧集墙要「文件大小」）同样 422；
 *  2. 接口按值真的换了顺序（集数降序 / 大小降序），并回显 `sort`；
 *  3. UI 三处的选项组不同（剧集无「文件最大」、分集无「集数最多」）；
 *  4. 切排序后列表首项 == 接口同 `sort` 的首项（下拉框不是装饰）；
 *  5. 搜索不清掉排序（同一分类内排序是用户的显式选择）。
 */
async function checkSort(st, invite, counts) {
  console.log('\n[L] 排序：剧集 / 散片 / 分集都能排（BUG-1034）')
  const token = invite.token
  const url = st.url

  // ---- 接口层 ----
  const bogus = await browse(url, `view=series&sort=bogus&token=${token}`)
  check('非法 sort → 422（不静默落回默认序）', bogus.status === 422, `status=${bogus.status}`)
  const cross = await browse(url, `view=series&sort=size&token=${token}`)
  check('剧集墙不接受「文件大小」（跨读法同样 422）', cross.status === 422, `status=${cross.status}`)

  const byTitle = await browse(url, `view=series&sort=title&page_size=10&token=${token}`)
  const byEp = await browse(url, `view=series&sort=episodes&page_size=10&token=${token}`)
  check('响应回显 sort（页面据此校对自己的下拉框）',
    byTitle.json?.sort === 'title' && byEp.json?.sort === 'episodes',
    `${byTitle.json?.sort} / ${byEp.json?.sort}`)
  const epCounts = (byEp.json?.series || []).map((s) => s.episode_count)
  check('剧集「集数最多」按集数降序',
    epCounts.length > 0 && epCounts.every((n, i) => i === 0 || epCounts[i - 1] >= n),
    JSON.stringify(epCounts.slice(0, 6)))
  check('剧集「集数最多」首项集数 ≥ 名称序首项集数',
    (epCounts[0] || 0) >= (byTitle.json?.series?.[0]?.episode_count || 0),
    `ep=${epCounts[0]} title=${byTitle.json?.series?.[0]?.episode_count}`)

  const kindCat = ['video', 'photo', 'audio', 'file'].find((c) => counts[c] > 1)
  let uiSizeFirst = null
  if (kindCat) {
    const bySize = await browse(url, `view=items&kind=${kindCat}&sort=size&page_size=10&token=${token}`)
    const sizes = (bySize.json?.entries || []).map((e) => e.size || 0)
    check(`散片「文件最大」按大小降序（${kindCat}）`,
      sizes.length > 0 && sizes.every((n, i) => i === 0 || sizes[i - 1] >= n),
      JSON.stringify(sizes.slice(0, 6)))
    uiSizeFirst = bySize.json?.entries?.[0]?.id ?? null
  }

  const wallTop = byEp.json?.series || []
  const multi = wallTop.find((s) => s.episode_count >= 2)
  let epsSortedById = null
  if (multi) {
    const epsBySize = await browse(url, `view=items&series=${multi.id}&sort=size&page_size=10&token=${token}`)
    const sizes = (epsBySize.json?.entries || []).map((e) => e.size || 0)
    check('分集也能按大小排（降序，且在 SQL 里排）',
      sizes.length > 0 && sizes.every((n, i) => i === 0 || sizes[i - 1] >= n),
      JSON.stringify(sizes.slice(0, 6)))
    check('分集响应的 sort 与请求一致', epsBySize.json?.sort === 'size', String(epsBySize.json?.sort))
    epsSortedById = multi.id
  }

  // ---- UI 层 ----
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(invite.url, { waitForRoot: false, settleMs: 1600 })
    await page.evaluate(() => {
      window.__req = []
      const of = window.fetch
      window.fetch = function (u, o) {
        window.__req.push(String(u))
        return of.call(this, u, o)
      }
    })
    const sortInfo = () =>
      page.evaluate(() => {
        const sel = document.getElementById('sort')
        return {
          exists: !!sel,
          value: sel?.value || '',
          labels: Array.from(sel?.options || []).map((o) => (o.textContent || '').trim()),
          firstCard: document.querySelector('#grid .serie')?.getAttribute('data-series-id') || '',
          firstRow: document.querySelector('#list li')?.getAttribute('data-item-id') || '',
          lastReq: (window.__req[window.__req.length - 1] || '').replace(/token=[0-9a-zA-Z]+/, 'token=***'),
        }
      })
    const pickSort = async (value) => {
      const before = await page.evaluate(() => window.__req.length)
      await page.evaluate((v) => {
        const sel = document.getElementById('sort')
        sel.value = v
        sel.dispatchEvent(new Event('change', { bubbles: true }))
      }, value)
      await page.waitForFunction(
        (n) => window.__req.length > n, { timeout: 20000, intervalMs: 100, args: [before] })
      await new Promise((r) => setTimeout(r, 900)) // 请求回来 → 渲染落地
    }

    const s0 = await sortInfo()
    check('剧集墙有排序控件，且是「名称 / 集数最多 / 最近更新」三档',
      s0.exists && s0.labels.length === 3 &&
        /名称/.test(s0.labels.join(' ')) && /集数/.test(s0.labels.join(' ')),
      JSON.stringify(s0.labels))
    check('剧集默认按名称（下拉框显示的就是实际用的）', s0.value === 'title', s0.value)

    await pickSort('episodes')
    const s1 = await sortInfo()
    check('切排序的请求带 sort=episodes', /sort=episodes/.test(s1.lastReq), s1.lastReq)
    check('剧集墙首张卡 = 接口 sort=episodes 的首项（下拉框不是装饰）',
      s1.firstCard === String(byEp.json?.series?.[0]?.id),
      `${s1.firstCard} vs ${byEp.json?.series?.[0]?.id}`)

    // 进某部剧看分集排序选项
    let inSeriesChecked = false
    if (epsSortedById) {
      await page.evaluate(
        (id) => document.querySelector(`#grid .serie [data-serie-open="${id}"]`)?.click(), epsSortedById)
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('crumb')).display !== 'none',
        { timeout: 20000, intervalMs: 200 },
      )
      const se = await sortInfo()
      check('分集页选项换成「按集号 / 名称 / 文件最大 / 时长最长」（没有「集数最多」）',
        /按集号/.test(se.labels.join(' ')) && !/集数最多/.test(se.labels.join(' ')),
        JSON.stringify(se.labels))
      await pickSort('size')
      const se2 = await sortInfo()
      check('分集切「文件最大」发出 sort=size', /sort=size/.test(se2.lastReq), se2.lastReq)
      inSeriesChecked = true
      await page.evaluate(() => document.getElementById('crumb-back').click())
      await page.waitForFunction(
        () => getComputedStyle(document.getElementById('grid')).display !== 'none',
        { timeout: 20000, intervalMs: 200 },
      )
      // 回剧集墙：分集的「按集号」不在剧集白名单里 ⇒ 必须回到该视图默认，而不是发 422
      const sBack = await sortInfo()
      check('从分集返回剧集墙时排序回落到该视图默认（不发非法 sort）',
        sBack.value === 'title', sBack.value)
    }
    if (!inSeriesChecked) console.log('  · 没有 ≥2 集的剧集，跳过分集排序 UI 断言')

    // 散片分类的排序 + 搜索保持
    if (kindCat) {
      await page.evaluate(
        (c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.click(), kindCat)
      await page.waitForFunction(
        (c) => document.querySelector(`.tabs .tab[data-cat="${c}"]`)?.getAttribute('aria-selected') === 'true',
        { timeout: 15000, intervalMs: 200, args: [kindCat] },
      )
      const s2 = await sortInfo()
      check(`散片分类的选项含「最近添加 / 文件最大」（${kindCat}）`,
        /最近添加/.test(s2.labels.join(' ')) && /文件最大/.test(s2.labels.join(' ')),
        JSON.stringify(s2.labels))
      await pickSort('size')
      const s3 = await sortInfo()
      check('散片切「文件最大」发出 sort=size', /sort=size/.test(s3.lastReq), s3.lastReq)
      if (uiSizeFirst !== null) {
        check('散片首行 = 接口 sort=size 的首项',
          s3.firstRow === String(uiSizeFirst), `${s3.firstRow} vs ${uiSizeFirst}`)
      }
      // 搜索不应清掉排序（同分类内排序是用户的显式选择）
      const needle = await page.evaluate(() =>
        (document.querySelector('#list li .name')?.textContent || '').trim().slice(0, 2))
      if (needle.length >= 2) {
        await page.evaluate((q) => {
          const el = document.getElementById('search-input')
          el.value = q
          el.dispatchEvent(new Event('input', { bubbles: true }))
        }, needle)
        await new Promise((r) => setTimeout(r, 1600))
        const s4 = await sortInfo()
        check('搜索后排序仍生效（请求继续带 sort=size）', /sort=size/.test(s4.lastReq), s4.lastReq)
        check('搜索后下拉框仍显示「文件最大」', s4.value === 'size', s4.value)
      }
    }
    await page.screenshot(path.join(SHOTS, 'share_sort_options.png'))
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
    await checkSeriesInPlace(st, invite)
    await checkAutoLoad(invite, counts)
    await checkSort(st, invite, counts)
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
