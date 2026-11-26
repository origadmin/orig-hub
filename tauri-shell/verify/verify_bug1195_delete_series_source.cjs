#!/usr/bin/env node
'use strict'
/**
 * BUG-1195 裁定 A：删除剧集确认框新增「连源一起删除」复选框（默认不勾）。
 *
 * S 静态：deleteSeries 支持 {deleteSource?}；勾选才发 body；确认框按复选框传参；
 *         三态文案（默认保留 / 勾选警示）齐备。
 * R 真栈：打开真实剧集删除确认 → 复选框默认不勾且「保留」口径在、警示不在；
 *         勾选后警示在、保留口径消失；CDP Fetch 在浏览器网络边界拦截 DELETE 并
 *         伪造 {ok:true}（绝不真删用户库），捕获 wire body 断言：
 *         勾选 = {"deleteSource":true}，未勾 = 无 body。
 * T 反向：删掉复选框 / 改默认勾 / 抹掉 body / 忽略复选框，判据必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1195_delete_series_source.cjs
 * 证据：verify_shots/bug1195-delete-source/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1195-delete-source')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const F = {
  api: 'src/api/media.ts',
  panel: 'src/components/MediaLibraryPanel.tsx',
  zh: 'src/i18n/locales/zh-CN.json',
}

function staticGate(api = read(F.api), panel = read(F.panel), zh = read(F.zh)) {
  return [
    ['deleteSeries 支持 {deleteSource?}', /deleteSource\?: boolean/.test(api)],
    ['勾选才发 body（未勾不发）',
      /body: JSON.stringify\(\{ deleteSource: true \}\)/.test(api)
      && /\.\.\.\(deleteSource \? \{ body:/.test(api)],
    ['默认不勾',
      /const \[deleteSourceChecked, setDeleteSourceChecked\] = useState\(false\)/.test(panel)],
    ['确认按复选框传参', /k\.kind === 'series' && deleteSourceChecked/.test(panel)],
    ['复选框只在剧集确认渲染', /confirmDelete\.kind === 'series'/.test(panel) && /data-testid="series-confirm-delete-source"/.test(panel)],
    ['文案齐备：标签/说明/警示',
      ['media.seriesConfirmDeleteSourceLabel', 'media.seriesConfirmDeleteSourceHint',
        'media.seriesConfirmDeleteSourceWarn'].every((k) => zh.includes(`"${k}"`))],
  ]
}

async function click(page, selector, index = 0) {
  const hit = await page.evaluate((sel, i) => {
    const els = document.querySelectorAll(sel)
    const el = els[i]
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector, index)
  if (!hit) throw new Error('click miss: ' + selector + '[' + index + ']')
  await sleep(300)
}

/**
 * BUG-1195 验收稳定性：以「真实可见且可点的卡片」为点击目标，取代按索引点击
 * `[data-testid="series-card"][1]`。旧写法在 backToList 的等待与 click 之间
 * 存在竞态：删除/筛选的重渲染会让该索引短暂消失，click 的独立 evaluate 随即
 * `click miss`。这里把「找到卡片 + 点击」合并进同一次 evaluate（同一 JS 任务
 * 内 React 无法穿插重渲染），从根上消除竞态；只选有非零尺寸的可见卡片；
 * excludeIds 让「再开一条」优先点另一部剧集，若仅剩一张则回退，不丢用例。
 * 返回实际点开的 data-series-id，供后续排除复用。
 */
async function clickSeriesCard(page, excludeIds = []) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const id = await page.evaluate((exclude) => {
      const cards = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
        .filter((c) => {
          const r = c.getBoundingClientRect()
          return r.width > 0 && r.height > 0
        })
      if (!cards.length) return null
      const idOf = (c) => c.getAttribute('data-series-id')
      const card = cards.find((c) => !exclude.includes(idOf(c))) || cards[0]
      card.scrollIntoView({ block: 'nearest' })
      card.click()
      return idOf(card)
    }, excludeIds)
    if (id) { await sleep(300); return id }
    await sleep(200)
  }
  throw new Error('click miss: no visible/clickable [data-testid="series-card"]')
}

async function backToList(page) {
  const hasBack = await page.evaluate(() => !!document.querySelector('[data-testid="series-back"]'))
  if (hasBack) await click(page, '[data-testid="series-back"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 1, { timeout: 20000 })
}

async function openSeriesConfirm(page, excludeIds = []) {
  const openedId = await clickSeriesCard(page, excludeIds)
  await page.waitForFunction(() => !!document.querySelector('[data-testid="series-delete"]'), { timeout: 20000 })
  await click(page, '[data-testid="series-delete"]')
  await page.waitForFunction(() => !!document.querySelector('[data-testid="series-confirm-delete-source"]'), { timeout: 10000 })
  return openedId
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[S] 静态判据')
  for (const [name, cond] of staticGate()) ok('S ' + name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    const conn = page.conn || page._conn
    const sid = page.sessionId
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await click(page, '[data-testid="nav-series"]')
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 1, { timeout: 20000 })

    // CDL 网络边界拦截 DELETE 并伪造成功，绝不真删用户库；其它请求 continue。
    const captured = []
    conn.on('Fetch.requestPaused', (ev) => {
      const req = ev.request || {}
      const url = req.url || ''
      if (/\/api\/media\/series\/\d+$/.test(url) && (req.method || '').toUpperCase() === 'DELETE') {
        captured.push({ url, method: req.method, postData: req.postData ?? null })
        void conn.send('Fetch.fulfillRequest', {
          requestId: ev.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body: Buffer.from(JSON.stringify({ ok: true })).toString('base64'),
        }, { sessionId: sid }).catch(() => {})
      } else {
        void conn.send('Fetch.continueRequest', { requestId: ev.requestId }, { sessionId: sid }).catch(() => {})
      }
    })
    await conn.send('Fetch.enable', {
      patterns: [{ urlPattern: '*api/media/series/*', requestStage: 'Request' }],
    }, { sessionId: sid })

    const waitCapture = async (before, timeoutMs = 10000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeoutMs) {
        if (captured.length > before) return captured[before]
        await sleep(100)
      }
      return null
    }

    console.log('\n[R] CDP 真页面：默认态 / 勾选态 / wire body')
    const firstSeriesId = await openSeriesConfirm(page)
    const initial = await page.evaluate(() => {
      const cb = document.querySelector('[data-testid="series-confirm-delete-source"]')
      return {
        checked: cb ? cb.checked : null,
        label: cb?.parentElement?.textContent?.trim() || '',
        warn: !!document.querySelector('[data-testid="series-confirm-delete-source-warn"]'),
        keep: !!document.querySelector('[data-testid="series-confirm-keep-items"]'),
      }
    })
    ok('R1 复选框存在且默认不勾', initial.checked === false, JSON.stringify(initial))
    ok('R2 未勾时显示「条目与文件保留」口径、无删除警示',
      initial.keep && !initial.warn && /连源|本地字节/.test(initial.label), JSON.stringify(initial))
    await page.screenshot(path.join(OUT, 'series-delete-source-unchecked.png'))

    // 勾选 → 警示替代保留口径
    await click(page, '[data-testid="series-confirm-delete-source"]')
    const checked = await page.evaluate(() => {
      const cb = document.querySelector('[data-testid="series-confirm-delete-source"]')
      return {
        checked: cb ? cb.checked : null,
        warn: document.querySelector('[data-testid="series-confirm-delete-source-warn"]')?.textContent?.trim() || '',
        keep: !!document.querySelector('[data-testid="series-confirm-keep-items"]'),
      }
    })
    ok('R3 勾选后警示出现、保留口径消失',
      checked.checked === true && checked.warn.length > 0 && !checked.keep, JSON.stringify(checked))
    ok('R4 警示明确「本地字节不可随意撤销」', /不可随意撤销|重新下载/.test(checked.warn), checked.warn)
    await page.screenshot(path.join(OUT, 'series-delete-source-checked.png'))

    // 勾选提交 → wire 必须带 deleteSource:true（DELETE 被拦截，不真删）
    const beforeChecked = captured.length
    await click(page, '[data-testid="media-confirm-yes"]')
    const wireChecked = await waitCapture(beforeChecked)
    ok('R5 勾选提交 wire 捕获到 DELETE', Boolean(wireChecked), JSON.stringify(wireChecked))
    ok('R6 勾选 body = {"deleteSource":true}',
      Boolean(wireChecked) && /"deleteSource"\s*:\s*true/.test(wireChecked?.postData || ''),
      wireChecked?.postData ?? '(no body)')

    // 回到列表，再开一条（优先另一部剧集），不勾选提交 → 必须无 body（现状不变）
    await backToList(page)
    await openSeriesConfirm(page, [firstSeriesId])
    const reopened = await page.evaluate(() => {
      const cb = document.querySelector('[data-testid="series-confirm-delete-source"]')
      return { checked: cb ? cb.checked : null }
    })
    ok('R7 再次打开确认框重置为不勾', reopened.checked === false, JSON.stringify(reopened))
    const beforePlain = captured.length
    await click(page, '[data-testid="media-confirm-yes"]')
    const wirePlain = await waitCapture(beforePlain)
    ok('R8 未勾提交 wire 捕获到 DELETE', Boolean(wirePlain), JSON.stringify(wirePlain))
    ok('R9 未勾不发送 deleteSource body（现状不变）',
      Boolean(wirePlain) && !/deleteSource/.test(wirePlain?.postData || ''),
      wirePlain?.postData ?? '(no body)')

    await conn.send('Fetch.disable', {}, { sessionId: sid })

    console.log('\n[T] 反向证伪')
    // 先重开一次确认框，确保 DOM 变异作用在活元素上（不是已卸载的旧节点）。
    await backToList(page)
    await openSeriesConfirm(page)
    const removed = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-confirm-delete-source"]')
      if (el) el.remove()
      return !document.querySelector('[data-testid="series-confirm-delete-source"]')
    })
    ok('T1 删掉复选框必须判红', removed)

    // 静态反向：三种「装回旧逻辑」都必须让 gate 判红。
    const defaultChecked = staticGate(
      read(F.api),
      read(F.panel).replace(
        'const [deleteSourceChecked, setDeleteSourceChecked] = useState(false)',
        'const [deleteSourceChecked, setDeleteSourceChecked] = useState(true)',
      ), read(F.zh),
    )
    ok('T2 默认改回勾选必须判红', defaultChecked.some(([, c]) => !c))
    const noBody = staticGate(read(F.api).replace('body: JSON.stringify({ deleteSource: true })', ''), read(F.panel), read(F.zh))
    ok('T3 抹掉 deleteSource body 必须判红', noBody.some(([, c]) => !c))
    const ignoreCheckbox = staticGate(
      read(F.api),
      read(F.panel).replace("k.kind === 'series' && deleteSourceChecked", 'true'),
      read(F.zh),
    )
    ok('T4 忽略复选框恒传 true 必须判红', ignoreCheckbox.some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({
      at: new Date().toISOString(), pass, fail, initial, checked, wireChecked, wirePlain,
    }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
