#!/usr/bin/env node
'use strict'
/**
 * BUG-1269 Full 方案判据：TG 收藏里的单条 t.me 帖子链接
 *  1) 外层「缓存入库」入队被引用媒体的消息号（不是链接消息自身）；
 *  2) 展开一步到深内容，浅层 URL 只出现一次；
 *  3) 普通纯文本与私有/邀请/预览链接不触发窄例外（BUG-726 原义不变）；
 *  4) 反向证伪：改回浅层入口 / 恢复嵌套展开 / 删掉自动归档窄分支必须 FAIL。
 *
 * 静态 + 牙齿 + 真栈 CDP（桩 only 外部载荷，真组件/真 fetch/真 DOM）。
 * Run: node tauri-shell/verify/verify_bug1269_deep_link_ingest.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.resolve(__dirname, '../../verify_shots/bug1269')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SOURCE_URL = 'https://t.me/bug1269src/100'
const DEEP_CAPTION = 'BUG1269 深内容标题\n这是被引用帖子的正文'

let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(page, fn, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn)) return true
    await sleep(150)
  }
  return false
}

/* ---- 判据函数（原样复用于牙齿：同一谓词必须翻红） ---- */
const hasDeepOuter = (s) =>
  /const handleCacheIngest = \(\) =>/.test(s) &&
  /onClick=\{handleCacheIngest\}/.test(s) &&
  /void deep\.resolve\(\)\.then/.test(s) &&
  !/onClick=\{\(\) => onCacheIngest\(m\)\}/.test(s)
const hasReplacement = (s) =>
  /variant="replacement"/.test(s) &&
  /data-variant=\{variant === 'replacement'/.test(s) &&
  /sourceUrl \? \(/.test(s)
const hasMediaFilter = (s) =>
  /filter\(\(m\) => m\.hasMedia === true \|\| Boolean\(m\.type\)\)/.test(s) &&
  /function previewCacheSingle/.test(s)
const hasBackendNarrow = (m) =>
  /if ch\.ingest_target != 0 \{\s*if it\.has_media/.test(m) &&
  /else if let Some\(link\)/.test(m) &&
  /p\.chat_id == ch\.channel_id && p\.message_id == it\.id/.test(m) &&
  /filter\(\|m\| m\.has_media\)/.test(m) &&
  /no media member/.test(m)
const hasParserNarrow = (l) =>
  /pub fn first_tme_deep_link/.test(l) &&
  /"c" \| "s" \| "joinchat" \| "addstickers"/.test(l) &&
  /digits\.parse\(\)\.ok\(\)\?/.test(l)
const hasRuleKeyword = (s) =>
  /sourceLinkUrl\?: string/.test(s) &&
  /previewCacheItems\(p, sourceUrl\)/.test(s) &&
  /ruleKeywordSource\?: string/.test(s) &&
  /const ruleKeywordDefault = props\.ruleKeywordSource\?\.trim\(\)/.test(s) &&
  /ruleKeywordSource=\{/.test(s)
const hasRuleFace = (s) => {
  const start = s.indexOf('const HitDetailPane = memo')
  const block = start >= 0 ? s.slice(start, start + 4200) : ''
  return /<HitDetailPane/.test(s) &&
    /useDeepLinkIngestTarget\(caption, item\.chatId, item\.messageId\)/.test(block) &&
    /variant="replacement"/.test(block) &&
    /testId="tg-hit-cache-ingest"/.test(block) &&
    /onClick=\{handleIngest\}/.test(block)
}

function staticChecks() {
  const panel = read('src/components/TgPanel.tsx')
  const monitor = read('../download-engine/crates/orig-media/src/monitor.rs')
  const login = read('../download-engine/crates/orig-media/src/login.rs')
  const specs = read('../docs/design/decisions/tg-saved-link-deep-ingest-forensics-2026-12-08.md')
  const locales = [
    'de-DE', 'en-US', 'es-ES', 'fr-FR', 'ja-JP', 'ko-KR',
    'ru-RU', 'th-TH', 'vi-VN', 'zh-CN', 'zh-HK', 'zh-TW',
  ]

  check('S1 外层入库入口已改写入队被引用媒体',
    hasDeepOuter(panel) && /function singleTmeLinkOf/.test(panel))
  check('S2 单链接展开走 replacement，浅 URL 只在深卡出一次',
    hasReplacement(panel) && /links=\{deep\.links\}/.test(panel) &&
    /previews=\{deep\.previews\}/.test(panel))
  check('S3 无媒体成员不入队，单条优先被引用帖子本身', hasMediaFilter(panel))
  check('S4 自指链接不产任务；既有五面动作 testid 保留',
    /p\.chatId === selfChatId && p\.messageId === selfMessageId/.test(panel) &&
    /reingestTestId="tg-bubble-reingest"/.test(panel) &&
    /testId="tg-link-ingest"/.test(panel) &&
    /testId="tg-link-ingest-group"/.test(panel) &&
    /testId="tg-link-open-app"/.test(panel))
  check('S5 自动归档窄例外只吃可解析深链，其余 has_media=false 不放行',
    hasBackendNarrow(monitor) && hasParserNarrow(login))
  check('S6 i18n 十二语种齐备 + 决策档登记 Full/失败条件',
    locales.every((l) => /"tg\.linkNoMedia"/.test(read(`src/i18n/locales/${l}.json`))) &&
    /### Full（首选/.test(specs) && /退化条件/.test(specs))
  check('S7 收集规则命中面复用同一深链目标（不是第二套浅层入库）',
    hasRuleFace(panel))
  check('S8 深链入库的默认规则关键词取原收藏链接（规则只匹配正文）',
    hasRuleKeyword(panel))

  /* 反向证伪：同一谓词必须翻红，否则判据只是字符串游戏。 */
  const shallowOuter = panel.replace('onClick={handleCacheIngest}',
    'onClick={() => onCacheIngest(m)}')
  check('T1 牙齿：外层退回浅层入口 ⇒ S1 必红', !hasDeepOuter(shallowOuter))
  const nested = panel.split('variant="replacement"').join('variant="nested"')
    .split('data-variant={variant === \'replacement\'').join('data-variant={variant === \'nested\'')
  check('T2 牙齿：展开退回 belowCaption 嵌套 ⇒ S2 必红', !hasReplacement(nested))
  const noFilter = panel.replace(
    'filter((m) => m.hasMedia === true || Boolean(m.type))', '')
  check('T3 牙齿：删掉媒体成员过滤 ⇒ S3 必红', !hasMediaFilter(noFilter))
  const noBranch = monitor.replace('} else if let Some(link) =', '} else if false { let link =')
  check('T4 牙齿：删掉自动归档深链分支 ⇒ S5 必红', !hasBackendNarrow(noBranch))
  const legacyHit = panel.replace('<HitDetailPane', '<LegacyHitDetail')
  check('T5 牙齿：规则面退回旧命中详情 ⇒ S7 必红', !hasRuleFace(legacyHit))
  const legacyKeyword = panel.replace(
    'const ruleKeywordDefault = props.ruleKeywordSource?.trim() ||',
    'const ruleKeywordDefault = (')
  check('T6 牙齿：规则关键词退回深内容标题 ⇒ S8 必红', !hasRuleKeyword(legacyKeyword))
}

function installStub(page) {
  return page.evaluate((sourceUrl, deepCaption) => {
    const native = window.fetch.bind(window)
    window.__bug1269 = { calls: [] }
    const json = (body, status = 200) => new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
    const message = {
      channelId: 424242,
      messageId: 9001,
      caption: sourceUrl,
      type: 'text',
      hasMedia: false,
      date: 1765000000,
      createdAt: 1765000000,
      downloaded: false,
    }
    const album = [100, 101].map((id, i) => ({
      id,
      type: 'video',
      hasMedia: true,
      caption: `${deepCaption} 成员${i + 1}`,
      mimeType: 'video/mp4',
      size: 2048,
      groupId: 'bug1269-group',
    }))
    const preview = {
      chatId: -100777,
      messageId: 100,
      title: 'BUG1269 被引用频道',
      username: 'bug1269src',
      hasThumb: false,
      url: sourceUrl,
      item: album[0],
      album,
    }
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = ((init && init.method) || 'GET').toUpperCase()
      window.__bug1269.calls.push({ url, method, body: (init && init.body) || null })
      if (method === 'GET' && /\/api\/tg\/monitor\/channels(?:\?|$)/.test(url)) {
        return json([{ id: 424242, channelId: 424242, title: 'BUG1269 收藏夹', addedAt: 0, newCount: 1 }])
      }
      if (method === 'GET' && /\/api\/tg\/monitor\/filters(?:\?|$)/.test(url)) return json([])
      if (method === 'GET' && /\/api\/tg\/monitor\/messages(?:\?|$)/.test(url)) {
        return json({ items: [message], hasMore: false })
      }
      if (method === 'GET' && /\/api\/tg\/monitor\/search(?:\?|$)/.test(url)) {
        return json({
          items: [{
            ...message,
            id: 9102,
            messageId: 9002,
            caption: sourceUrl,
          }],
          hasMore: false,
        })
      }
      if (method === 'GET' && /\/api\/tg\/downloaded\/424242(?:\?|$)/.test(url)) {
        return json({ downloaded: {} })
      }
      if (method === 'GET' && /\/api\/tg\/link(?:\?|$)/.test(url)) return json({ preview })
      if (method === 'POST' && /\/api\/tg\/cache\/tasks(?:\?|$)/.test(url)) {
        return json({ id: 99001, status: 'queued', alreadyIngested: false })
      }
      if (method === 'GET' && /\/api\/tg\/cache\/tasks(?:\?|$)/.test(url)) {
        return json({ items: [] })
      }
      return native(input, init)
    }
  }, SOURCE_URL, DEEP_CAPTION)
}

async function openChannel(page) {
  await page.setViewport({ width: 1440, height: 1000 })
  await page.goto(APP, { waitForRoot: true, settleMs: 900 })
  await installStub(page)
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-monitor-menu"]'))) {
    throw new Error('TG monitor menu not found')
  }
  await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-menu"]')?.click())
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-monitor-row"]'))) {
    throw new Error('TG monitor row not found')
  }
  await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
  if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-bubble-shell"]'))) {
    throw new Error('channel bubble not rendered')
  }
}

async function runLive() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await openChannel(page)
    /* 折叠态先确认外层入口存在，且没有抢先产生任何入队任务。 */
    const collapsed = await page.evaluate(() => ({
      ingest: !!document.querySelector('[data-testid="bubble-cache-ingest"]'),
      posts: window.__bug1269.calls.filter(
        (c) => c.method === 'POST' && c.url.includes('/api/tg/cache/tasks')).length,
    }))
    check('R1 折叠态已有缓存入库入口且零任务', collapsed.ingest && collapsed.posts === 0,
      JSON.stringify(collapsed))

    await page.evaluate(() => {
      const shell = document.querySelector('[data-testid="tg-bubble-shell"]')
      const toggle = Array.from(shell?.querySelectorAll('button') ?? [])
        .find((b) => b.hasAttribute('aria-expanded'))
      toggle?.click()
    })
    if (!await waitFor(page, () =>
      !!document.querySelector('[data-testid="tg-link-embed"][data-variant="replacement"]'))) {
      throw new Error('replacement deep card not rendered')
    }
    const dom = await page.evaluate((url, caption) => {
      const text = document.body.innerText || ''
      const detail = document.querySelector('[data-testid="tg-link-detail"]')
      const count = (needle) => text.split(needle).length - 1
      return {
        detailCount: document.querySelectorAll('[data-testid="tg-link-detail"]').length,
        deepInDetail: (detail?.innerText || '').includes(caption.split('\n')[0]),
        shallowCount: count(url),
        nestedReplacement: document.querySelectorAll(
          '[data-testid="tg-link-detail"] [data-variant="replacement"]').length,
        ingestGroup: !!document.querySelector('[data-testid="tg-link-ingest-group"]'),
        openInApp: !!document.querySelector('[data-testid="tg-link-open-app"]'),
      }
    }, SOURCE_URL, DEEP_CAPTION)
    check('R2 展开一步到深内容，浅 URL 只出现一次',
      dom.detailCount === 1 && dom.deepInDetail && dom.shallowCount === 1 &&
      dom.nestedReplacement === 0, JSON.stringify(dom))
    check('R3 深卡既有动作仍在（整组入库 / 应用内定位）',
      dom.ingestGroup && dom.openInApp, JSON.stringify(dom))
    await page.screenshot(path.join(SHOTS, '01-deep-expansion.png'))

    /* 外层「缓存入库」提交：捕获真实 POST body。 */
    await page.evaluate(() => document.querySelector('[data-testid="bubble-cache-ingest"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))) {
      throw new Error('ingest dialog not opened')
    }
    const ruleKeyword = await page.evaluate(() =>
      (document.querySelector('[data-testid="tg-filter-cache-rule-keyword-display"]')?.textContent || '').trim())
    check('R7 深链入库默认规则关键词 = 原收藏链接（规则只匹配正文）',
      ruleKeyword.includes(SOURCE_URL), ruleKeyword)
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
      if (!input || input.value.trim()) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'BUG1269 深链入库')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    if (!await waitFor(page, () => window.__bug1269.calls.some(
      (c) => c.method === 'POST' && c.url.includes('/api/tg/cache/tasks')))) {
      throw new Error('no cache task POST captured')
    }
    const posts = await page.evaluate(() => window.__bug1269.calls.filter(
      (c) => c.method === 'POST' && c.url.includes('/api/tg/cache/tasks')))
    const bodies = posts.map((c) => JSON.parse(c.body))
    check('R4 外层入库入队被引用 album 全体成员，非收藏消息自身',
      bodies.length === 1 &&
      bodies[0].chatId === -100777 &&
      JSON.stringify([...bodies[0].messageIds].sort((a, b) => a - b)) === '[100,101]' &&
      !bodies[0].messageIds.includes(9001) && bodies[0].chatId !== 424242,
      JSON.stringify(bodies))
    await page.screenshot(path.join(SHOTS, '02-deep-ingest.png'))

    /* 规则命中面（收集规则 / 查询命中共用 TgHitDetail）：同一条单链接必须同形态、同目标。 */
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-global-search-input"]')
      if (!el) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, 'BUG1269')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-hit-row"]').length > 0, 12000)) {
      throw new Error('rule/search hit rows not rendered')
    }
    await page.evaluate(() => document.querySelector('[data-testid="tg-hit-row"]')?.click())
    if (!await waitFor(page, () =>
      !!document.querySelector('[data-testid="tg-hit-detail"][data-card-variant="replacement"]'))) {
      throw new Error('rule face replacement deep card not rendered')
    }
    const ruleDom = await page.evaluate((url, caption) => {
      const text = document.body.innerText || ''
      const detail = document.querySelector('[data-testid="tg-hit-detail"]')
      return {
        shallowCount: text.split(url).length - 1,
        deepInDetail: (detail?.innerText || '').includes(caption.split('\n')[0]),
        nestedReplacement: document.querySelectorAll(
          '[data-testid="tg-link-detail"] [data-variant="replacement"]').length,
        ingest: !!document.querySelector('[data-testid="tg-hit-cache-ingest"]'),
      }
    }, SOURCE_URL, DEEP_CAPTION)
    check('R5 规则命中面单链接一步展开，浅 URL 一次、深内容一次',
      ruleDom.shallowCount === 1 && ruleDom.deepInDetail &&
      ruleDom.nestedReplacement === 0 && ruleDom.ingest, JSON.stringify(ruleDom))
    await page.evaluate(() => document.querySelector('[data-testid="tg-hit-cache-ingest"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'))) {
      throw new Error('rule face ingest dialog not opened')
    }
    await page.evaluate(() => {
      const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
      if (!input || input.value.trim()) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'BUG1269 规则面深链入库')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    if (!await waitFor(page, () => window.__bug1269.calls.filter(
      (c) => c.method === 'POST' && c.url.includes('/api/tg/cache/tasks')).length > 1)) {
      throw new Error('no rule face cache task POST captured')
    }
    const allPosts = await page.evaluate(() => window.__bug1269.calls.filter(
      (c) => c.method === 'POST' && c.url.includes('/api/tg/cache/tasks')))
    const ruleBody = JSON.parse(allPosts[allPosts.length - 1].body)
    check('R6 规则面缓存入库同样入队被引用媒体，不是命中消息自身',
      allPosts.length === 2 && ruleBody.chatId === -100777 &&
      JSON.stringify([...ruleBody.messageIds].sort((a, b) => a - b)) === '[100,101]' &&
      !ruleBody.messageIds.includes(9002), JSON.stringify(ruleBody))
    await page.screenshot(path.join(SHOTS, '03-rule-face-deep-ingest.png'))
  } finally {
    await browser.close()
  }
}

staticChecks()
const live = process.env.STATIC_ONLY === '1' ? Promise.resolve() : runLive()
live.catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
