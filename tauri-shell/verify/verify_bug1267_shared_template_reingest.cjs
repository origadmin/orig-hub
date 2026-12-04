#!/usr/bin/env node
'use strict'
/**
 * BUG-1267 验收：修正归属是 TG 卡片共享模板的恒定动作。
 *
 * 用户裁定：「同一模板不存在任何 2 种显示结果」「它属于谁，绑定谁？谁必定需要显示？」
 * 旧实现把按钮按面分别挂在 TgFilterPanel / LinkEmbeds，搜索命中、频道流气泡、
 * 相册气泡整卡缺失。本脚本同时验：
 *   - 唯一渲染出口在共享模板 TgCardRow 固定尾槽，onReingest 必填；
 *   - A/B/C 五面都要传写路径，媒体详情禁入；
 *   - 反向变异（删共享出口/恢复手写按钮/删某一面/详情重导入）必须 FAIL；
 *   - 真栈 CDP：搜索命中、频道流单条、相册气泡都出现唯一「修正归属」。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1267')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function sources() {
  return {
    spec: read('tauri-shell/src/components/tg/TgCardSpec.tsx'),
    card: read('tauri-shell/src/components/tg/TgMediaCard.tsx'),
    hitUnit: read('tauri-shell/src/components/tg/TgHitUnit.tsx'),
    filter: read('tauri-shell/src/components/TgFilterPanel.tsx'),
    panel: read('tauri-shell/src/components/TgPanel.tsx'),
    detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
    feature: read('docs/design/specs/feature-tg.md'),
    entries: read('docs/standards/ui-entries.md'),
    rule: read('docs/rules/tg-card-standard.md'),
  }
}

function staticChecks(d) {
  const detailFn = d.card.slice(d.card.indexOf('export function TgCardDetail'))
  const reingestWrites = [d.filter, d.panel, d.hitUnit]
    .reduce((n, s) => n + (s.match(/action="reingest"/g) || []).length, 0)

  check('S1 共享出口唯一：TgCardSpec 提供 TgCardReingestButton',
    /export function TgCardReingestButton/.test(d.spec) &&
    /action="reingest"/.test(d.spec) &&
    /disabled=\{props\.disabled\}/.test(d.spec))

  check('S2 TgCardRow 固定尾槽渲染共享出口，onReingest 必填',
    /TgCardReingestButton/.test(d.card) &&
    /onReingest: \(\) => void/.test(d.card) &&
    /<TgCardReingestButton[\s\S]*?onClick=\{onReingest\}/.test(d.card) &&
    /flex shrink-0 items-center gap-2/.test(d.card) &&
    !/reingest/i.test(detailFn))

  check('S3 TgHitUnit 透传必填回调与验收锚点',
    /onReingest: \(\) => void/.test(d.hitUnit) &&
    /onReingest=\{onReingest\}/.test(d.hitUnit) &&
    /reingestTestId=\{reingestTestId\}/.test(d.hitUnit))

  check('S4 五面全覆盖：规则行/成员行/命中/链接卡/气泡/相册都有锚点',
    /reingestTestId="tg-filter-reingest"/.test(d.filter) &&
    /reingestTestId="tg-filter-member-reingest"/.test(d.filter) &&
    /reingestTestId="tg-hit-reingest"/.test(d.panel) &&
    /reingestTestId="tg-link-reingest"/.test(d.panel) &&
    /reingestTestId="tg-bubble-reingest"/.test(d.panel) &&
    /reingestTestId="tg-album-reingest"/.test(d.panel))

  check('S5 各面零手写 reingest 按钮（外观不可能分叉）',
    reingestWrites === 0 &&
    !/\{onReingest \? \(/.test(d.panel) &&
    !/data-testid="tg-filter-repair-ingest"/.test(d.filter))

  check('S6 同一写路径仍在 TG 域：规则面板 executeReingest + 频道 onLinkReingest',
    /const executeReingest = useCallback/.test(d.filter) &&
    /planReingestByKind\(/.test(d.filter) &&
    /if \(plan\.unknown\.length > 0\)/.test(d.filter) &&
    /const onLinkReingest = useEvent/.test(d.panel) &&
    /chooseIngestTitle\(title, ordered\.length, groups, 'reingest'\)/.test(d.panel))

  check('S7 媒体详情仍禁入 TG 修正归属',
    !/from '\.\.\/TgPanel'/.test(d.detail) &&
    !/from '\.\.\/TgFilterPanel'/.test(d.detail) &&
    !/episode-source-reingest/.test(d.detail))

  check('S8 规格/入口台账/卡片规则同步到共享模板',
    /BUG-1267/.test(d.feature) && /共享模板/.test(d.feature) && /恒定/.test(d.feature) &&
    /TgCardReingestButton/.test(d.entries) && /reingestTestId/.test(d.entries) &&
    /BUG-1267/.test(d.rule) && /固定尾槽/.test(d.rule))
}

function teeth() {
  const d = sources()
  const mutations = [
    ['删掉共享模板出口', () => staticChecks({ ...d,
      card: d.card.replace('<TgCardReingestButton', '<TgCardNoReingestButton') }), 2],
    ['把 onReingest 改回可选', () => staticChecks({ ...d,
      card: d.card.replace('onReingest: () => void', 'onReingest?: () => void') }), 2],
    ['把按钮写回详情动作区', () => staticChecks({ ...d,
      card: d.card.replace('export function TgCardDetail(props: {',
        'export function TgCardDetail(props: {\n  reingestProbe?: ReactNode') }), 2],
    ['规则面手写第二颗按钮', () => staticChecks({ ...d,
      filter: d.filter.replace('                  onReingest={() => { void openReingest(u) }}',
        '                  <TgCardActionButton action="reingest" label="修正归属" onClick={() => {}} />\n' +
        '                  onReingest={() => { void openReingest(u) }}') }), 5],
    ['删掉搜索命中面锚点', () => staticChecks({ ...d,
      panel: d.panel.replace('reingestTestId="tg-hit-reingest"',
        'reingestTestId="tg-hit-reingest-removed"') }), 4],
    ['删掉相册面锚点', () => staticChecks({ ...d,
      panel: d.panel.replace('reingestTestId="tg-album-reingest"',
        'reingestTestId="tg-album-reingest-removed"') }), 4],
    ['媒体详情重新导入 TG 面板', () => staticChecks({ ...d,
      detail: d.detail.replace("import { cleanTitle } from '../../lib/titleClean'",
        "import { FilterCacheDialog } from '../TgPanel'\nimport { cleanTitle } from '../../lib/titleClean'") }), 7],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function waitFor(page, fn, timeoutMs = 15000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    const json = (b, status = 200) => new Response(JSON.stringify(b), {
      status,
      headers: { 'content-type': 'application/json' },
    })
    /* BUG-1284 M19：feed 同源带出 registered；已登记才显示修正归属。 */
    const feedItems = [
      {
        id: 1001, caption: 'BUG1267 单条视频', mimeType: 'video/mp4',
        size: 1024, date: 1733220001, duration: 60, type: 'video',
        registered: true,
      },
      {
        id: 1002, caption: 'BUG1267 相册首图', mimeType: 'image/jpeg',
        groupId: 'bug1267-album', size: 512, date: 1733220002, type: 'photo',
        registered: true,
      },
      {
        id: 1003, caption: '', mimeType: 'image/jpeg',
        groupId: 'bug1267-album', size: 512, date: 1733220003, type: 'photo',
        registered: true,
      },
    ]
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method, body: (init && init.body) || null })
      if (/\/api\/tg\/messages\/[^/?]+/.test(url) && method === 'GET') {
        return json({ items: feedItems, hasMore: false })
      }
      /* BUG-1284：频道流排他判据取 feed 同源 registered，必须选中**已监控**频道；
         真实 dialogs 列表不含夹具频道，这里显式造一条，避免误落到 live 回补路径。 */
      if (url.includes('/api/tg/dialogs') && method === 'GET') {
        return json({ items: [{
          id: -1001267, title: 'BUG1267 验收频道', username: 'bug1267',
        }], total: 1, hasMore: false, scanning: false })
      }
      if (url.includes('/api/tg/monitor/channels') && method === 'GET') {
        return json([{
          channelId: -1001267, title: 'BUG1267 验收频道', username: 'bug1267',
          ingestTarget: 0, paused: false, backfillUntil: 0,
        }])
      }
      if (url.includes('/api/tg/monitor/filters') && method === 'GET') return json({ items: [] })
      if (url.includes('/api/tg/monitor/search') && method === 'GET') {
        return json({ items: [{
          channelId: -1001267, messageId: 2001, caption: 'BUG1267 #黄豆版 EP16',
          mimeType: 'video/mp4', size: 820 * 1024 * 1024, duration: 661,
          downloaded: true, createdAt: 1733220000, date: 1733220000, type: 'video',
          channelTitle: 'BUG1267 验收频道',
        }] })
      }
      if (url.includes('/api/tg/monitor/messages') && method === 'GET') {
        return json({ items: [
          {
            channelId: -1001267, messageId: 1001, caption: 'BUG1267 单条视频',
            mimeType: 'video/mp4', size: 1024, downloaded: false, createdAt: 1733220001,
            type: 'video',
            /* BUG-1284：登记态由 feed 同源带出；已登记 ⇒ 显示修正归属。 */
            registered: true,
          },
          {
            channelId: -1001267, messageId: 1002, caption: 'BUG1267 相册首图',
            mimeType: 'image/jpeg', groupId: 'bug1267-album', size: 512,
            downloaded: false, createdAt: 1733220002, type: 'photo',
            registered: true,
          },
          {
            channelId: -1001267, messageId: 1003, caption: '',
            mimeType: 'image/jpeg', groupId: 'bug1267-album', size: 512,
            downloaded: false, createdAt: 1733220003, type: 'photo',
            registered: true,
          },
        ], hasMore: false })
      }
      return native(input, init)
    }
  })
}

async function setSearch(page, text) {
  await page.evaluate((value) => {
    const input = document.querySelector('[data-testid="tg-global-search-input"]')
    if (!input) throw new Error('tg-global-search-input missing')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
}

const countReingest = () => {
  const rows = [...document.querySelectorAll('[data-card-shell="row"]')]
  const perRow = rows.map((r) => r.querySelectorAll('[data-card-action="reingest"]').length)
  const buttons = [...document.querySelectorAll('[data-card-action="reingest"]')]
  return {
    rows: rows.length,
    perRow,
    buttons: buttons.length,
    labels: buttons.map((b) => (b.textContent || '').trim()),
    testIds: buttons.map((b) => b.getAttribute('data-testid')),
  }
}

async function live() {
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="nav-tg"]'))) {
      throw new Error('nav-tg missing')
    }
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-global-search-input"]'))) {
      throw new Error('tg global search input missing')
    }
    await sleep(400)

    // ① 搜索命中展开卡：用户最新截图的精确面。
    await setSearch(page, '黄豆版')
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-hit-row"]').length > 0)) {
      throw new Error('tg-hit-row missing')
    }
    // testid 落在模板自己的标题按钮上（不是外层容器），点它即触发 onToggle。
    await page.evaluate(() =>
      document.querySelector('[data-testid="tg-hit-row"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-hit-detail"]'), 8000)) {
      await page.evaluate(() =>
        document.querySelector('[data-testid="tg-hit-row"]')?.click())
    }
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-hit-detail"]'), 8000)) {
      throw new Error('tg-hit-detail missing after expand')
    }
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="tg-hit-reingest"]'))) {
      throw new Error('tg-hit-reingest missing in expanded hit')
    }
    const hit = await page.evaluate(countReingest)
    check('R1 搜索命中展开卡出现唯一修正归属且文案正确',
      hit.buttons === 1 && hit.testIds[0] === 'tg-hit-reingest' &&
      hit.labels[0] === '修正归属' && hit.perRow.every((n) => n === 1),
      JSON.stringify(hit))
    await page.screenshot(path.join(SHOTS, '01-hit-reingest.png'))

    // ② 频道流：单条气泡 + 相册气泡各自恒定一颗。
    await page.evaluate(() => {
      const clear = document.querySelector('[data-testid="tg-global-search-clear"]')
      clear?.click()
    })
    if (!await waitFor(page,
      () => document.querySelectorAll('[data-testid="tg-group-channel-open"]').length > 0, 12000)) {
      const preFeed = await page.evaluate(() => ({
        channels: document.querySelectorAll('[data-testid="tg-group-channel-open"]').length,
        calls: window.__calls.filter((c) => /api\/tg\//.test(c.url))
          .map((c) => `${c.method} ${c.url}`).slice(-12),
        head: document.body.innerText.slice(0, 300),
      }))
      throw new Error(`tg-group-channel-open missing ${JSON.stringify(preFeed)}`)
    }
    await page.evaluate(() =>
      document.querySelector('[data-testid="tg-group-channel-open"][data-channel-id="-1001267"]')?.click())
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-bubble-shell"]').length >= 2, 15000)) {
      const post = await page.evaluate(() => ({
        calls: window.__calls.filter((c) => /api\/tg\//.test(c.url))
          .map((c) => `${c.method} ${c.url}`).slice(-12),
        head: document.body.innerText.slice(0, 400),
      }))
      throw new Error(`channel feed bubbles missing ${JSON.stringify(post)}`)
    }
    const feed = await page.evaluate(() => {
      const shells = [...document.querySelectorAll('[data-testid="tg-bubble-shell"]')]
      const byShell = shells.map((s) => ({
        bubble: s.querySelectorAll('[data-testid="tg-bubble-reingest"]').length,
        album: s.querySelectorAll('[data-testid="tg-album-reingest"]').length,
        reingest: s.querySelectorAll('[data-card-action="reingest"]').length,
      }))
      return {
        shells: shells.length,
        byShell,
        bubbleTotal: document.querySelectorAll('[data-testid="tg-bubble-reingest"]').length,
        albumTotal: document.querySelectorAll('[data-testid="tg-album-reingest"]').length,
      }
    })
    check('R2 频道流单条与相册都有且仅有一颗修正归属',
      feed.bubbleTotal === 1 && feed.albumTotal === 1 &&
      feed.byShell.every((s) => s.reingest === 1),
      JSON.stringify(feed))
    await page.screenshot(path.join(SHOTS, '02-feed-reingest.png'))

    // ③ 点击相册面入口：必须走宿主同一目标弹窗，不是第二套 UI。
    await page.evaluate(() => document.querySelector('[data-testid="tg-album-reingest"]')?.click())
    const dialogOpen = await waitFor(page,
      () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), 8000)
    check('R3 相册面修正归属打开同一个目标弹窗', dialogOpen)
    if (dialogOpen) await page.screenshot(path.join(SHOTS, '03-reingest-dialog.png'))
  } finally {
    await browser.close()
  }
}

staticChecks(sources())
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
