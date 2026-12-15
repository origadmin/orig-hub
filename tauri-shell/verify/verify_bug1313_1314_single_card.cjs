#!/usr/bin/env node
'use strict'
/**
 * BUG-1313 / BUG-1314：收藏深链卡片单外壳 + 功能按钮固定位置。
 * 静态锚 + 真栈 CDP（只桩外部 t.me 载荷，真组件/真 DOM）+ 截图；--teeth 验牙。
 * Run: node tauri-shell/verify/verify_bug1313_1314_single_card.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '../../verify_shots/bug1313_1314')
const TEETH = process.argv.includes('--teeth')
fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const URL = 'https://t.me/bug1313src/100'
const CAPTION = 'BUG1313收藏说明 EP3\n' + URL
const DEEP = '剧情简介：\n🌟《BUG1313深内容剧名》EP7 ⭐⭐⭐'
const TITLE = 'BUG1313收藏说明 EP3'

function predicates(src, media) {
  const embeds = src.slice(src.indexOf('const LinkEmbeds = memo'), src.indexOf('/**\n * BUG-1269：收集规则命中'))
  const bubble = src.slice(src.indexOf('const MessageBubble'), src.indexOf('/**\n * BUG-1269：收集规则命中, 入'))
  const card = src.slice(src.indexOf('const MessageBubble'), src.indexOf('const MessageBubble') + 6500)
  return {
    // BUG-1313：深卡内联，不在外层卡里再画一张带边框的卡。
    inlineDeep: /variant=\{replacement \? 'inline' : 'card'\}/.test(embeds),
    // BUG-1314：展开详情不再画动作行；固定行承担全部动作。
    detailSilent: /hideActionRow/.test(media) && /hideActionRow=\{replacement\}/.test(embeds),
    fixedActions: /const replacement = useMemo/.test(card) &&
      /previewCacheItems\(p\)/.test(card) &&
      /primaryAction=\{fixedIngest\}/.test(card) &&
      /tail=\{fixedTail\}/.test(card) &&
      /testId="tg-link-ingest"/.test(card) &&
      /testId="tg-link-ingest-group"/.test(card) &&
      /testId="tg-link-open-app"/.test(card),
    oldDuplicate: /actions=\{\s*<>/m.test(embeds) && !/hideActionRow/.test(media),
  }
}

function staticChecks() {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/TgPanel.tsx'), 'utf8')
  const media = fs.readFileSync(path.join(ROOT, 'src/components/tg/TgMediaCard.tsx'), 'utf8')
  const p = predicates(src, media)
  check('S1 深链卡内联呈现（零第二张带边框卡）', p.inlineDeep)
  check('S2 展开详情不重复渲染动作行', p.detailSilent)
  check('S3 单条/整组入库与应用内打开固定在行槽', p.fixedActions)
  return { src, media, p }
}

function installStub(page) {
  return page.evaluate((url, deepCaption, sourceCaption) => {
    const native = window.fetch.bind(window)
    window.__bug1313 = { calls: [] }
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json' },
    })
    const message = {
      channelId: 424242, messageId: 9001, caption: sourceCaption, type: 'text',
      hasMedia: false, date: 1765000000, createdAt: 1765000000, downloaded: false,
    }
    const album = [100, 101].map((id, i) => ({
      id, type: 'video', hasMedia: true,
      caption: deepCaption.replace('EP7', `EP${7 + i}`),
      mimeType: 'video/mp4', size: 2048, groupId: 'bug1313-group',
    }))
    const preview = {
      chatId: -100777, messageId: 100, title: 'BUG1313 被引用频道',
      username: 'bug1313src', hasThumb: false, url, item: album[0], album,
    }
    window.fetch = async (input, init) => {
      const u = typeof input === 'string' ? input : input.url
      const method = ((init && init.method) || 'GET').toUpperCase()
      window.__bug1313.calls.push({ url: u, method })
      if (method === 'GET' && /\/api\/tg\/monitor\/channels(?:\?|$)/.test(u))
        return json([{ id: 424242, channelId: 424242, title: 'BUG1313 收藏夹', addedAt: 0, newCount: 1 }])
      if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(u)) return json([])
      if (method === 'GET' && /\/api\/tg\/monitor\/messages(?:\?|$)/.test(u))
        return json({ items: [message], hasMore: false })
      if (method === 'GET' && /\/api\/tg\/monitor\/search(?:\?|$)/.test(u))
        return json({ items: [{ ...message, id: 9102, messageId: 9002, caption: sourceCaption }], hasMore: false })
      if (method === 'GET' && /\/api\/tg\/downloaded\/424242(?:\?|$)/.test(u))
        return json({ downloaded: {} })
      if (method === 'GET' && /\/api\/tg\/link(?:\?|$)/.test(u)) return json({ preview })
      if (method === 'POST' && /\/api\/tg\/cache\/tasks(?:\?|$)/.test(u))
        return json({ id: 99001, status: 'queued', alreadyIngested: false })
      if (method === 'GET' && /\/api\/tg\/cache\/tasks(?:\?|$)/.test(u)) return json({ items: [] })
      return native(input, init)
    }
  }, URL, DEEP, CAPTION)
}

const snapshot = () => {
  const bubble = document.querySelector('[data-testid="tg-bubble-shell"]')
  const shells = [...(bubble?.querySelectorAll('[data-card-shell]') ?? [])]
  const bordered = shells.filter((el) => {
    const cs = getComputedStyle(el)
    return parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0
  })
  const actions = [...(bubble?.querySelectorAll('[data-card-action]') ?? [])]
  const rect = (el) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width) }
  }
  return {
    shells: shells.length,
    bordered: bordered.length,
    titles: bubble?.querySelectorAll('[data-testid="tg-card-title"]').length ?? 0,
    actions: actions.map((a) => a.getAttribute('data-card-action')),
    detailActions: bubble?.querySelectorAll('[data-card-shell="detail"] [data-card-action]').length ?? 0,
    ingest: rect(bubble?.querySelector('[data-testid="tg-link-ingest"]')),
    group: rect(bubble?.querySelector('[data-testid="tg-link-ingest-group"]')),
    open: rect(bubble?.querySelector('[data-testid="tg-link-open-app"]')),
    embed: bubble?.querySelector('[data-testid="tg-link-embed"]')?.getAttribute('data-variant') ?? null,
  }
}

async function liveChecks() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await installStub(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-menu"]'), { timeout: 30000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-row"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-bubble-shell"]'), { timeout: 20000 })
    const before = await page.evaluate(snapshot)
    await page.evaluate(() => {
      const shell = document.querySelector('[data-testid="tg-bubble-shell"]')
      const toggle = [...(shell?.querySelectorAll('button') ?? [])].find((b) => b.hasAttribute('aria-expanded'))
      toggle?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-link-embed"][data-variant="replacement"]'), { timeout: 15000 })
    await sleep(400)
    const after = await page.evaluate(snapshot)
    await page.screenshot(path.join(OUT, 'single-card-fixed-actions.png'))
    check('R1 展开后仅一层带边框卡壳', after.bordered === 1, JSON.stringify({ bordered: after.bordered, shells: after.shells }))
    check('R2 深内容只有一份标题', after.titles === 1, `titles=${after.titles}`)
    /* BUG-1376：主入库动作合计一次（相册只留 ingestGroup，单条只留 ingest），
       BUG-1313/1314 的单外壳与固定槽 constraint 保持不变。 */
    const primaryCount = after.actions.filter((x) => x === 'ingest' || x === 'ingestGroup').length
    check('R3 主入库动作合计一次且跳转一次',
      primaryCount === 1 && after.actions.filter((x) => x === 'openInApp').length === 1,
      JSON.stringify(after.actions))
    check('R4 展开详情零按钮', after.detailActions === 0, `detailActions=${after.detailActions}`)
    const same = (a, b) => !!a && !!b && Math.abs(a.cx - b.cx) <= 2 && Math.abs(a.cy - b.cy) <= 2
    const primaryBefore = before.ingest ?? before.group
    const primaryAfter = after.ingest ?? after.group
    check('R5 主入库按钮展开前后位置不变', same(primaryBefore, primaryAfter), JSON.stringify([primaryBefore, primaryAfter]))
    check('R6 应用内打开展开前后位置不变', same(before.open, after.open), JSON.stringify([before.open, after.open]))
    check('R7 整组入库展开前后位置不变', same(before.group, after.group), JSON.stringify([before.group, after.group]))
  } finally {
    await browser.close()
  }
}

async function main() {
  const { src, media, p } = staticChecks()
  if (TEETH) {
    const oldSrc = src
      .replace("variant={replacement ? 'inline' : 'card'}", 'variant="card"')
      .replace('hideActionRow={replacement}', 'hideActionRow={false}')
      .replace('primaryAction={fixedIngest}', 'primaryAction={ingestPrimary}')
      .replace('tail={fixedTail}', 'tail={undefined}')
    const oldMedia = media
      .replace('hideActionRow?: boolean', '')
      .replace('hideActionRow = false,', '')
    const q = predicates(oldSrc, oldMedia)
    check('T1 装回旧形态后 S1/S2/S3 必红', !q.inlineDeep && !q.detailSilent && !q.fixedActions,
      JSON.stringify(q))
    check('T2 未突变源码 S1/S2/S3 复绿', p.inlineDeep && p.detailSilent && p.fixedActions)
    console.log(`RESULT ${pass}/${pass + fail}`)
    if (fail) process.exitCode = 1
    return
  }
  await liveChecks()
  console.log(`RESULT ${pass}/${pass + fail}`)
  if (fail) process.exitCode = 1
}
main().catch((e) => { console.error('FATAL', e); process.exitCode = 1 })
