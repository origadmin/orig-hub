#!/usr/bin/env node
'use strict'
/**
 * BUG-1280 验收：命中工作台「只看已入库」过滤。
 *
 * 判据真源：docs/design/specs/feature-tg.md §5.4（用户 2026-12-04 22:16 原话 +
 * 两项选择题裁定）。核心不变量：
 *   1. 登记态（media_item source=tg + ref=<chat>:<msg>）与字节态（downloaded）正交；
 *   2. 服务端一条 EXISTS/IN 过滤，零 N+1，返回 registered 字段同源；
 *   3. 标题栏开关不塞副条、不撑高布局；隐藏计数可见不静默丢提交；
 *   4. 修正归属入口恒定（BUG-1263/1267），不随本开关切换显示。
 *
 * 静态 + 反向证伪（teeth）+ 真栈 CDP（stub 拦截验 wire/DOM）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1280')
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

function inputs(over = {}) {
  return {
    store: read('download-engine/crates/orig-media/src/store.rs'),
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    panel: read('tauri-shell/src/components/TgFilterPanel.tsx'),
    tpanel: read('tauri-shell/src/components/TgPanel.tsx'),
    api: read('tauri-shell/src/api/tg.ts'),
    types: read('tauri-shell/src/types.ts'),
    feature: read('docs/design/specs/feature-tg.md'),
    zh: read('tauri-shell/src/i18n/locales/zh-CN.json'),
    en: read('tauri-shell/src/i18n/locales/en-US.json'),
    ...over,
  }
}

function staticChecks(d) {
  const { store, routes, panel, tpanel, api, types, feature, zh, en } = d

  // S1 登记态判据真源是 media_item source=tg + ref=<chat>:<msg>，不是 downloaded。
  check('S1 登记态判据=media_item source=tg + ref，非字节态',
    /mi\.source = 'tg'/.test(store) &&
    /mi\.ref = m\.channel_id \|\| ':' \|\| m\.message_id/.test(store) &&
    /registered:\s*r\.get::<i64>\(13\)\? != 0/.test(store))

  // S2（M18）服务端单元级 EXISTS(有成员) + NOT EXISTS(未登记成员)，全成员登记才可见，零 N+1。
  check('S2 服务端全成员登记过滤（EXISTS + NOT EXISTS），一条子查询零 N+1',
    /filter_messages_inner/.test(store) &&
    /only_registered: bool/.test(store) &&
    /let registered_sql = if only_registered/.test(store) &&
    /\{cursor_sql\}\{registered_sql\}/.test(store) &&
    /EXISTS \(\s*SELECT 1 FROM media_message rm/.test(store) &&
    /NOT EXISTS \(\s*SELECT 1 FROM media_message rm/.test(store) &&
    /NOT EXISTS \(\s*SELECT 1 FROM media_item mi/.test(store))

  // S3 薄包装保持旧签名，测试调用点不破；routes 走带参 inner。
  check('S3 薄包装保留旧签名 + routes 传 onlyRegistered',
    /pub async fn filter_messages\(\s*&self,\s*filter_id: i64,\s*limit: u32,\s*before: Option<\(i64, i64, i64\)>,\s*\)[\s\S]{0,120}filter_messages_inner\([^)]*false\)/.test(store) &&
    /only_registered: bool/.test(routes) &&
    /filter_messages_inner\(id, q\.limit, cursor, q\.only_registered\)/.test(routes))

  // S4 前端 wire 同源：API 带 onlyRegistered 参数，类型带 registered，不二次推断 by-refs。
  check('S4 wire 同源：API 传参 + 类型带 registered + 前端不二次推断',
    /onlyRegistered\?: boolean/.test(api) &&
    /q\.set\('onlyRegistered', 'true'\)/.test(api) &&
    /registered: boolean/.test(types) &&
    !/findMediaItemsByRefs[^)]*\)\s*[\s\S]{0,80}onlyRegistered/.test(panel))

  // S5 标题栏开关，不塞副条；与只看缺失并排；data 属性明确。
  const headerSeg = panel.slice(panel.indexOf('<header'), panel.indexOf('</header>'))
  check('S5 开关在标题栏、不塞副条、与只看缺失并排',
    /data-testid="tg-filter-only-registered"/.test(headerSeg) &&
    /data-testid="tg-filter-only-missing"/.test(headerSeg) &&
    /shrink-0/.test(headerSeg) &&
    !/tg-filter-only-registered/.test(panel.slice(panel.indexOf('M15：副条恢复原样'), panel.indexOf('<div className="min-h-0 flex-1 overflow-y-auto'))))

  // S6 可见集正交叠加 + 计数同源（隐藏可见不静默丢提交）。
  check('S6 字段缺失守卫下本地过滤 + 隐藏计数可见',
    /if \(onlyRegistered && !registeredUnsupported\) \{\s*out = out\.filter\(\(u\) => u\.members\.every\(\(m\) => m\.registered === true\)\)/.test(panel) &&
    /if \(onlyMissing\) out = out\.filter\(\(u\) => u\.members\.some\(\(m\) => !m\.downloaded\)\)/.test(panel) &&
    /data-hidden-registered=/.test(panel) &&
    /data-testid="tg-filter-hit-count"/.test(panel))

  // S7 修正归属入口恒定，不随 onlyRegistered 切换。
  check('S7 修正归属入口恒定（BUG-1263/1267 不被本开关污染）',
    /reingestTestId="tg-filter-reingest"/.test(panel) &&
    !/onlyRegistered[^)]*reingestTestId/.test(panel) &&
    !/reingestDisabled=\{[^}]*onlyRegistered/.test(panel))

  // S8 切换开关重拉首屏（服务端过滤才覆盖几万条），三处调用都传参。
  const calls = panel.match(/listTgMonitorFilterMessages\([^)]*\)/g) || []
  check('S8 三处调用均带 onlyRegistered（首屏/翻页/增量）',
    calls.length >= 3 &&
    calls.every((c) => /onlyRegistered/.test(c)) &&
    /\[filter\.id, onlyRegistered\]/.test(panel))

  // S10 后端真跑单测：登记态/字节态正交 + only_registered 过滤 + 薄包装契约。
  check('S10 后端单测真跑 SQL 正交性与过滤',
    /async fn filter_registered_state_orthogonal_to_downloaded\(\)/.test(store) &&
    /by_mid\.get\(&2\), Some\(&\(false, true\)\)/.test(store) &&
    /filter_messages_inner\(id, 100, None, true\)/.test(store) &&
    /assert_eq!\(plain\.len\(\), 3/.test(store))

  // S14（M18）：后端库级单测覆盖部分登记相册整组排除（真跑 SQL，非静态字符串）。
  check('S14 M18 单测覆盖部分登记相册整组排除',
    /async fn filter_registered_requires_all_album_members\(\)/.test(store) &&
    /部分登记相册整组不得出现/.test(store) &&
    /全登记相册必须完整出现/.test(store))

  // S11（M17）：两开关互斥排他——handler 互相清对方，不允许同时 true。
  check('S11 M17 两开关互斥排他（点一个关另一个）',
    /const toggleOnlyMissing = \(\) => \{[\s\S]{0,200}setOnlyRegistered\(false\)/.test(panel) &&
    /const toggleOnlyRegistered = \(\) => \{[\s\S]{0,200}setOnlyMissing\(false\)/.test(panel) &&
    /onClick=\{toggleOnlyMissing\}/.test(panel) &&
    /onClick=\{toggleOnlyRegistered\}/.test(panel) &&
    /M17/.test(feature) && /互斥排他/.test(feature))

  // S12（M17）：后端缺 registered 字段时显式提示，禁止 undefined 当 false 静默筛空。
  check('S12 M17 字段缺失守卫（不静默筛空 + 显式告警）',
    /registeredUnsupported/.test(panel) &&
    /typeof h\.registered === 'boolean'/.test(panel) &&
    /if \(onlyRegistered && !registeredUnsupported\)/.test(panel) &&
    /data-testid="tg-filter-registered-unsupported"/.test(panel) &&
    /tg\.filterRegisteredUnsupported/.test(zh) && /tg\.filterRegisteredUnsupported/.test(en))

  // S13（M18）状态唯一：未入库不可修正——入口守门 + by-refs 拒绝 + 禁止补登记/先建剧集。
  const reingestBlock = panel.slice(panel.indexOf('const executeReingest'), panel.indexOf('const openReingest'))
  const reingestGuard = reingestBlock.indexOf("if (plan.unknown.length > 0)")
  const reingestCreate = reingestBlock.indexOf('createSeries(')
  const linkBlock = tpanel.slice(tpanel.indexOf('const onLinkReingest'), tpanel.indexOf('const onAlbumCancel'))
  const linkGuard = linkBlock.indexOf('if (plan.unknown.length > 0)')
  const linkCreate = linkBlock.indexOf('createSeries(')
  check('S13 M18 状态唯一：未入库不可修正、不补登记、不先建剧集',
    /const unregistered = u\.members\.filter\(\(m\) => m\.registered === false\)\.length/.test(panel) &&
    /setNotice\(t\('tg\.filterReingestPartialMissing', \{ n: unregistered \}\)\)/.test(panel) &&
    reingestGuard >= 0 && reingestCreate > reingestGuard &&
    !/enqueueCacheTask\(/.test(reingestBlock) &&
    linkGuard >= 0 && linkCreate > linkGuard &&
    !/enqueueCacheTask\(/.test(linkBlock) &&
    /M18/.test(feature) && /状态唯一/.test(feature) &&
    /"tg\.filterReingestPartialMissing"/.test(zh) && /"tg\.filterReingestPartialMissing"/.test(en))

  // S9 空态区分两开关，规格有台账，i18n 双语齐。
  check('S9 空态区分 + 规格台账 + 双语 i18n',
    /onlyRegistered\s*\n\s*\? t\('tg\.filterAllRegistered'/.test(panel.replace(/\s+/g, ' ').replace(/\? t\('tg\.filterAllRegistered'/, "? t('tg.filterAllRegistered'")) ||
      /tg\.filterAllRegistered/.test(panel) &&
    /M13/.test(feature) && /§5\.4/.test(feature) &&
    /"tg\.filterOnlyRegistered"/.test(zh) && /"tg\.filterOnlyRegistered"/.test(en) &&
    /"tg\.filterOnlyRegisteredHint"/.test(zh) && /"tg\.filterOnlyRegisteredHint"/.test(en))
}

function teeth() {
  const base = inputs()
  const mutations = [
    ['登记态判据换成字节态', () => staticChecks(inputs({
      store: base.store.replace(/mi\.ref = m\.channel_id \|\| ':' \|\| m\.message_id/, 'm.downloaded = 1'),
    })), 1],
    ['移除服务端 registered_sql', () => staticChecks(inputs({
      store: base.store.replace('{cursor_sql}{registered_sql}', '{cursor_sql}'),
    })), 2],
    ['routes 退回旧 filter_messages', () => staticChecks(inputs({
      routes: base.routes.replace('filter_messages_inner(id, q.limit, cursor, q.only_registered)', 'filter_messages(id, q.limit, cursor)'),
    })), 3],
    ['前端改用 by-refs 二次推断', () => staticChecks(inputs({
      api: base.api.replace("q.set('onlyRegistered', 'true')", ''),
    })), 4],
    ['开关塞回副条', () => staticChecks(inputs({
      panel: base.panel.replace('data-testid="tg-filter-only-registered"', 'data-testid="tg-filter-only-registered-subbar"'),
    })), 5],
    ['删隐藏计数（静默丢提交）', () => staticChecks(inputs({
      panel: base.panel.replace('data-hidden-registered={onlyRegistered ? units.length - visibleUnits.length : 0}', ''),
    })), 6],
    ['修正归属入口随开关切换', () => staticChecks(inputs({
      panel: base.panel.replace('reingestTestId="tg-filter-reingest"', 'reingestTestId="tg-filter-reingest"\n reingestDisabled={onlyRegistered}'),
    })), 7],
    ['翻页调用漏传开关', () => staticChecks(inputs({
      panel: base.panel.replace('}, { onlyRegistered })', '})'),
    })), 8],
    ['删后端正交单测', () => staticChecks(inputs({
      store: base.store.replace('async fn filter_registered_state_orthogonal_to_downloaded()', 'async fn removed_test()'),
    })), 10],
    ['恢复可叠加（M17 互斥被推翻）', () => staticChecks(inputs({
      panel: base.panel.replace('if (!v) setOnlyRegistered(false) // 开启「只看缺失」⇒ 关掉「只看已入库」', ''),
    })), 11],
    ['删字段缺失守卫（静默筛空）', () => staticChecks(inputs({
      panel: base.panel.replace('if (onlyRegistered && !registeredUnsupported) {', 'if (onlyRegistered) {'),
    })), 12],
    ['单元判据退回 some()（部分登记相册重现）', () => staticChecks(inputs({
      panel: base.panel.replace('u.members.every((m) => m.registered === true)', 'u.members.some((m) => m.registered)'),
    })), 6],
    ['后端 NOT EXISTS 退回 EXISTS（部分登记相册重现）', () => staticChecks(inputs({
      store: base.store.replace(' AND NOT EXISTS (\n                    SELECT 1 FROM media_message rm', ' AND EXISTS (\n                    SELECT 1 FROM media_message rm'),
    })), 2],
    ['删入口守门（未入库可进目标弹窗）', () => staticChecks(inputs({
      panel: base.panel.replace("if (unregistered > 0) {\n      setNotice(t('tg.filterReingestPartialMissing', { n: unregistered }))\n      return\n    }", ''),
    })), 13],
    ['删写路径 unknown 拒绝（可为未入库建剧集）', () => staticChecks(inputs({
      panel: base.panel.replace("if (plan.unknown.length > 0) {\n        throw new Error(t('tg.filterReingestPartialMissing', { n: plan.unknown.length }))\n      }", ''),
    })), 13],
    ['恢复修正路径补登记（TgFilterPanel）', () => staticChecks(inputs({
      panel: base.panel.replace('/* BUG-1280 NG：未登记成员不在此补登记', 'await enqueueCacheTask({ chatId: u.channelId })\n      /* BUG-1280 NG：未登记成员不在此补登记'),
    })), 13],
    ['恢复修正路径补登记（TgPanel）', () => staticChecks(inputs({
      tpanel: base.tpanel.replace('/* BUG-1280 NG：未入库成员不在此补登记', 'await enqueueCacheTask({ chatId: first.chatId })\n    /* BUG-1280 NG：未入库成员不在此补登记'),
    })), 13],
    ['删部分登记相册单测', () => staticChecks(inputs({
      store: base.store.replace('async fn filter_registered_requires_all_album_members()', 'async fn removed_partial_test()'),
    })), 14],
  ]
  for (const [name, run, expect] of mutations) {
    const before = fail
    run()
    check(`T 牙齿：${name} ⇒ S${expect} 必红`, fail > before, `before=${before} after=${fail}`)
    fail = before
  }
}

async function waitFor(page, fn, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn)) return true
    await sleep(150)
  }
  return false
}

async function installStub(page) {
  await page.evaluate(() => {
    const native = window.fetch.bind(window)
    window.__calls = []
    window.__registered = false
    const json = (b, status = 200) => new Response(JSON.stringify(b), {
      status, headers: { 'content-type': 'application/json' },
    })
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || 'GET'
      window.__calls.push({ url, method })
      if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
        return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 1 }] })
      }
      if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
        const only = /onlyRegistered=true/.test(url)
        // M18：grp1280partial 是「部分登记相册」（101 已登记 / 102 未登记），
        // 旧后端按成员过滤会把它整体带进来；前端 every 必须把整组筛掉。
        const all = [
          { channelId: -100123, messageId: 100, groupId: 'grp1280a', downloaded: true, registered: true, type: 'video', caption: 'EP1 ingested' },
          { channelId: -100123, messageId: 101, groupId: 'grp1280partial', downloaded: true, registered: true, type: 'video', caption: 'EP2 partial ingested' },
          { channelId: -100123, messageId: 102, groupId: 'grp1280partial', downloaded: false, registered: false, type: 'video', caption: 'EP3 partial missing' },
          { channelId: -100123, messageId: 103, groupId: 'grp1280c', downloaded: false, registered: false, type: 'video', caption: 'EP4 not ingested' },
        ]
        // 故意返回**超集**（不按 registered 裁成员）：真后端新 SQL 按单元整组排除，
        // 这里用超集专门验前端 every 的幂等守门；后端语义由 S2 + S14 库级单测覆盖。
        // 若按成员裁，partial 组会只剩已登记成员，前端无从得知组内有未入库项。
        void only
        return json({ items: all })
      }
      // 其它端点一律走真后端（与 verify_bug1263 同一纪律）——假数据会让
      // resolveTgFeatureReady 判假，规则区整块不渲染。
      return native(input, init)
    }
  })
}

async function live() {
  if (process.argv.includes('--static')) return
  let browser
  try {
    browser = await cdp.launch({ headless: false })
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installStub(page)
    // 复用 verify_bug1263 的导航链：nav-files → nav-tg → 规则行 button。
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="nav-tg"]'))) throw new Error('nav-tg missing')
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0)) throw new Error('filter rows missing')
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
    const sw = await waitFor(page, () => !!document.querySelector('[data-testid="tg-filter-only-registered"]'))
    check('R0 真栈渲染「只看已入库」开关', sw)

    const before = await page.evaluate(() => ({
      visible: document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-visible'),
      total: document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-total'),
      headerH: document.querySelector('[data-testid="tg-filter-panel"] header')?.getBoundingClientRect().height,
    }))
    check('R1 默认全部可见（3 单元：含部分登记相册）',
      before.visible === '3' && before.total === '3', JSON.stringify(before))

    await page.click('[data-testid="tg-filter-only-registered"]')
    await sleep(300)
    const after = await page.evaluate(() => ({
      active: document.querySelector('[data-testid="tg-filter-only-registered"]')?.getAttribute('data-active'),
      visible: document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-visible'),
      hidden: document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-hidden-registered'),
      headerH: document.querySelector('[data-testid="tg-filter-panel"] header')?.getBoundingClientRect().height,
      wire: window.__calls.filter((c) => /onlyRegistered=true/.test(c.url)).length,
      partialVisible: document.body.innerText.includes('EP2 partial'),
    }))
    check('R2 开关切换发 onlyRegistered=true wire', after.wire > 0, JSON.stringify(after))
    // stub 故意返回超集（3 单元）；真后端按单元过滤时 total 会是 1。
    // 此处验前端 every 幂等：visible=1，且 data-hidden-registered 报出被本地筛掉的 2 组。
    check('R3 只显示已登记单元（前端幂等守门，visible=1）',
      after.active === '1' && after.visible === '1' && after.wire > 0, JSON.stringify(after))
    check('R8 M18 部分登记相册整组不出现（状态唯一）',
      after.partialVisible === false, JSON.stringify(after))
    check('R4 标题栏高度不因新增开关变化',
      Math.abs((after.headerH || 0) - (before.headerH || 0)) <= 1,
      `before=${before.headerH} after=${after.headerH}`)
    check('R5 修正归属入口仍常驻（逐条点不变）',
      await page.evaluate(() => !!document.querySelector('[data-testid="tg-filter-reingest"]')))

    // R6（M17）：互斥排他——当前 onlyRegistered=on，点「只看缺失」后它必须自动 off。
    await page.click('[data-testid="tg-filter-only-missing"]')
    await sleep(350)
    const excl = await page.evaluate(() => ({
      reg: document.querySelector('[data-testid="tg-filter-only-registered"]')?.getAttribute('data-active'),
      miss: document.querySelector('[data-testid="tg-filter-only-missing"]')?.getAttribute('data-active'),
    }))
    check('R6 M17 互斥：点「只看缺失」自动关「只看已入库」',
      excl.reg === '0' && excl.miss === '1', JSON.stringify(excl))
    await page.screenshot(path.join(SHOTS, '01-only-registered.png'))

    // R7（M17）：旧后端（无 registered 字段）不得静默筛空——显式告警 + 保留单元。
    const p2 = await browser.newPage()
    await p2.setViewport({ width: 1440, height: 1000 })
    await p2.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await p2.evaluate(() => {
      const native = window.fetch.bind(window)
      const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
          return json({ items: [{ id: 778, keyword: '验收', label: '旧后端规则', doneAt: 0, newHits: 1 }] })
        }
        if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
          // 旧后端：完全没有 registered 字段（模拟 12/3 旧 TG sidecar）。
          return json({ items: [
            { channelId: -100123, messageId: 100, groupId: 'g1', downloaded: true, type: 'video', caption: 'old EP1' },
          ] })
        }
        return native(input, init)
      }
    })
    await p2.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    if (!await waitFor(p2, () => !!document.querySelector('[data-testid="nav-tg"]'))) throw new Error('p2 nav-tg missing')
    await p2.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    if (!await waitFor(p2, () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0)) throw new Error('p2 filter rows missing')
    await p2.evaluate(() => document.querySelector('[data-testid="tg-filter-row"] button')?.click())
    if (!await waitFor(p2, () => !!document.querySelector('[data-testid="tg-filter-only-registered"]'))) throw new Error('p2 switch missing')
    await p2.click('[data-testid="tg-filter-only-registered"]')
    await sleep(400)
    const legacy = await p2.evaluate(() => ({
      warn: !!document.querySelector('[data-testid="tg-filter-registered-unsupported"]'),
      visible: document.querySelector('[data-testid="tg-filter-hit-count"]')?.getAttribute('data-visible'),
      hasRow: !!document.querySelector('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]'),
    }))
    check('R7 M17 旧后端缺字段：显式告警 + 不静默筛空',
      legacy.warn && Number(legacy.visible) >= 1 && legacy.hasRow, JSON.stringify(legacy))
    await p2.screenshot(path.join(SHOTS, '02-legacy-backend-warning.png'))
  } finally {
    if (browser) await browser.close()
  }
}

staticChecks(inputs())
teeth()
live().catch((e) => {
  fail += 1
  console.error('FAIL live error', e)
}).finally(() => {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})
