#!/usr/bin/env node
'use strict'
/**
 * 判据（BL10，2026-12-11 用户功能层 NG 后的四项裁定）：
 *   ① 一组多个视频必须逐个探测（有界并发、verdict 取最脏、文字去重）；
 *   ② 探测结果默认折叠成一行，展开后才看五帧与文字；
 *   ③ 设置页必须有水印文字名单（黑/白/中间）配置，探测登记态不再硬编码 black；
 *   ④ 新增**独立、默认关闭**的水印命中筛选规则，可按集生效；名单仍是配置/提示，
 *      不推翻 BL6「黑 != 不可入库」，规则只做自动跳过，用户可逐集手动覆盖。
 *   BL12 / BUG-1352（2026-12-12）后 D3 改口径：规则只认人为配置的黑态名单，
 *   探测 OCR 得到的 verdict 不参与判定（旧断言「探测脏 verdict 或名单黑态」已作废）。
 *
 * Run: node tauri-shell/verify/verify_watermark_group_probe.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const S = {
  FILTER: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  PANEL: read('tauri-shell/src/components/TgPanel.tsx'),
  SETTINGS: read('tauri-shell/src/components/SettingsPanel.tsx'),
  TYPES: read('tauri-shell/src/types.ts'),
  STORE: read('tauri-shell/src/store/useStore.ts'),
  ZH: read('tauri-shell/src/i18n/locales/zh-CN.json'),
  EN: read('tauri-shell/src/i18n/locales/en-US.json'),
}
const fsec = (s) => {
  const i = s.FILTER.indexOf('const probeTargetsOf')
  const j = s.FILTER.indexOf('const recognizedTextsOf')
  return i < 0 ? '' : s.FILTER.slice(i, j > i ? j : i + 30000)
}

// A. 组内多视频探测
const a1 = (s = S) => /const probeTargetsOf = useCallback/.test(fsec(s))
  && /m\.type !== 'video' && !m\.mimeType\?\.startsWith\('video\/'\)/.test(fsec(s))
  && /const key = `\$\{m\.channelId\}:\$\{m\.messageId\}`/.test(fsec(s))
  && /seen\.has\(key\)/.test(fsec(s))
const a2 = (s = S) => /const PROBE_CONCURRENCY = 3/.test(s.FILTER)
  && /i \+= PROBE_CONCURRENCY/.test(fsec(s))
  && /Promise\.all\(/.test(fsec(s))
  && /probeSeqRef\.current\[u\.key\] !== seq\) return/.test(fsec(s))
const a3 = (s = S) => /function mergeProbeOutcomes\(/.test(s.FILTER)
  && /v === WATERMARK_VERDICT_DIRTY\) verdict = WATERMARK_VERDICT_DIRTY/.test(s.FILTER)
  && /if \(!texts\.includes\(text\)\) texts\.push\(text\)/.test(s.FILTER)
  && /x\.text === s\.text/.test(s.FILTER)

// B. 默认折叠成一行
const b1 = (s = S) => /const \[probeExpanded, setProbeExpanded\] = useState<Record<string, boolean>>\(\{\}\)/.test(s.FILTER)
  && /data-testid="tg-filter-probe-toggle"/.test(s.FILTER)
  && /data-expanded=\{probeExpanded\[u\.key\] === true\}/.test(s.FILTER)
const b2 = (s = S) => {
  const i = s.FILTER.indexOf('data-testid="tg-filter-probe-toggle"')
  if (i < 0) return false
  const tail = s.FILTER.slice(i, i + 11000)
  const openAt = tail.indexOf('probeExpanded[u.key] === true ? (')
  const framesAt = tail.indexOf("t('tg.probeFrames'")
  return openAt > 0 && framesAt > openAt && tail.includes(') : null}')
}

// B3. 副入口（缓存入库弹窗）同样默认折叠
const b3 = (s = S) => /const \[cacheProbeExpanded, setCacheProbeExpanded\] = useState\(false\)/.test(s.PANEL)
  && /data-testid="tg-filter-cache-probe-toggle"/.test(s.PANEL)
  && /data-expanded=\{cacheProbeExpanded \? '1' : '0'\}/.test(s.PANEL)
  && /\{cacheProbeExpanded \? \(/.test(s.PANEL)

// C. 名单配置 + 三态登记
const c1 = (s = S) => /data-testid="watermark-list-settings"/.test(s.SETTINGS)
  && /data-testid="watermark-list-input"/.test(s.SETTINGS)
  && /data-testid="watermark-list-add"/.test(s.SETTINGS)
  && /data-testid="watermark-list-items"/.test(s.SETTINGS)
  && s.SETTINGS.includes('testId={`watermark-list-state-${item.id}`}')
  && s.SETTINGS.includes('data-testid={`watermark-list-delete-${item.id}`}')
const c2 = (s = S) => /addBlacklist\(text, 'black'\)/.test(s.SETTINGS)
  && /patchWatermarkListState\(id, state\)/.test(s.SETTINGS)
  && /deleteBlacklist\(id\)/.test(s.SETTINGS)
const c3 = (s = S) => /const state = registerStateByText\[text\] \?\? 'black'/.test(s.FILTER)
  && /await addBlacklist\(text, state\)/.test(s.FILTER)
  && !/await addBlacklist\(text, 'black'\)/.test(s.FILTER)

// D. 默认关闭、按集生效的筛选规则
const d1 = (s = S) => /tgSkipWatermarkHit\?: boolean/.test(s.TYPES)
  && /tgSkipWatermarkHit: false/.test(s.STORE)
const d2 = (s = S) => /useStore\(\(s\) => s\.settings\.tgSkipWatermarkHit\)/.test(s.FILTER)
  && /data-testid="tg-filter-skip-watermark"/.test(s.FILTER)
  && /data-active=\{skipWatermarkHit \? '1' : '0'\}/.test(s.FILTER)
  && /updateSettings\(\{ tgSkipWatermarkHit: !skipWatermarkHit \}\)/.test(s.FILTER)
const d3 = (s = S) => {
  const i = s.FILTER.indexOf('function watermarkRuleHitOf(')
  if (i < 0) return false
  // 只看函数体，不全局否定 WATERMARK_VERDICT_DIRTY —— A3 的组级 verdict 仍要取最脏。
  const body = s.FILTER.slice(i, i + 260)
  return /\(mark\?\.listStates \?\? \[\]\)\.some\(\(s\) => s\.state === 'black'\)/.test(body)
    && !/WATERMARK_VERDICT_DIRTY/.test(body)
}
const d4 = (s = S) => /skipWatermarkHitRef\.current/.test(s.FILTER)
  && /watermarkRuleHitOf\(u[,\)]/.test(s.FILTER)
  && /setSelected\(\(prev\) =>[\s\S]{0,260}skipped\.has/.test(s.FILTER)
const d5 = (s = S) => {
  const i = s.FILTER.indexOf('const visibleSelectable')
  const j = s.FILTER.indexOf('const allChecked', i)
  return i > 0 && j > i
    && /!skipWatermarkHit/.test(s.FILTER.slice(i, j))
    && /watermarkRuleHitOf\(u[,\)]/.test(s.FILTER.slice(i, j))
}
// BUG-1360 / P3：状态与跳过数合成一个节点（`data-skipped` 挂在开关上），
// 不再有独立 `tg-filter-watermark-skip` span；卡片行的跳过标记仍在。
const d6 = (s = S) => /data-testid="tg-filter-skip-watermark"/.test(s.FILTER)
  && /data-skipped=\{skipWatermarkHit \? skippedKeys\.length/.test(s.FILTER)
  && /tg\.filterWatermarkSkipped/.test(s.FILTER)
const d7 = (s = S) => /chipFilteredUnits\.filter\(\(u\) => selected\.has\(u\.key\) && visibleKeys\.has\(u\.key\)\)/.test(s.FILTER)
const d8 = (s = S) => ['tg.filterSkipWatermark', 'tg.filterWatermarkSkipped', 'tg.filterSkipWatermarkHint',
  'tg.filterWatermarkRuleSource', 'tools.watermarkListTitle']
  .every((k) => s.ZH.includes(`"${k}"`) && s.EN.includes(`"${k}"`))

const CHECKS = [
  ['A1 组内所有 video 成员都是探测受体，按 channel:message 去重', a1],
  ['A2 有界并发 3 路 + 旧 seq 丢弃', a2],
  ['A3 组级 verdict 取最脏，识别文字/名单态按 text 去重', a3],
  ['B1 折叠态默认关闭 + 一行摘要开关', b1],
  ['B2 五帧与文字列表只在展开后渲染', b2],
  ['B3 副入口也默认折叠成一行', b3],
  ['C1 设置页水印名单三态配置入口齐全', c1],
  ['C2 名单增/改态/删除走既有 API', c2],
  ['C3 探测登记态可选，不再硬编码 black', c3],
  ['D1 筛选规则独立且默认关闭（持久化设置）', d1],
  ['D2 面板开关读设置、可切换、显式 active 态', d2],
  ['D3 规则来源只认人为配置的黑态名单，探测 verdict 不参与（BL12）', d3],
  ['D4 规则命中集自动从勾选态剔除', d4],
  ['D5 规则命中集不进全选作用域', d5],
  ['D6 命中集有可见跳过标记与计数', d6],
  ['D7 入库提交口径仍是勾选 ∩ 可见（不造全局门禁）', d7],
  ['D8 中英文案齐全', d8],
]
for (const [name, fn] of CHECKS) ok(name, fn())

if (process.argv.includes('--teeth')) {
  const mutant = (key, from, to, check, label) => {
    const next = { ...S, [key]: S[key].replace(from, to) }
    ok(`牙齿 ${label}`, next[key] !== S[key] && !check(next), '改坏未让判据变红')
  }
  mutant('FILTER', /const probeTargetsOf = useCallback/, 'const probeTargetsOfOLD = useCallback', a1, 'A1 只看第一成员')
  mutant('FILTER', /const PROBE_CONCURRENCY = 3/, 'const PROBE_CONCURRENCY = 99', a2, 'A2 取消并发上限')
  mutant('FILTER', /v === WATERMARK_VERDICT_DIRTY\) verdict = WATERMARK_VERDICT_DIRTY/, 'v === WATERMARK_VERDICT_DIRTY) verdict = 0', a3, 'A3 verdict 不取最脏')
  mutant('FILTER', /useState<Record<string, boolean>>\(\{\}\)/, 'useState<Record<string, boolean>>({ x: true })', b1, 'B1 默认展开')
  mutant('PANEL', /const \[cacheProbeExpanded, setCacheProbeExpanded\] = useState\(false\)/, 'const [cacheProbeExpanded, setCacheProbeExpanded] = useState(true)', b3, 'B3 副入口默认展开')
  mutant('SETTINGS', /data-testid="watermark-list-settings"/, 'data-testid="gone"', c1, 'C1 去掉名单配置区')
  mutant('SETTINGS', /patchWatermarkListState\(id, state\)/, 'patchWatermarkListState(id, "black")', c2, 'C2 去改态')
  mutant('FILTER', /await addBlacklist\(text, state\)/, "await addBlacklist(text, 'black')", c3, 'C3 登记硬编码 black')
  mutant('STORE', /tgSkipWatermarkHit: false/, 'tgSkipWatermarkHit: true', d1, 'D1 规则默认开启')
  mutant('FILTER', /s\.settings\.tgSkipWatermarkHit/, 's.settings.never', d2, 'D2 开关不读设置')
  mutant('FILTER', /state === 'black'/, "state === 'nope'", d3, 'D3 丢名单来源')
  mutant('FILTER', /for \(const k of prev\) if \(skipped\.has\(k\)\) next\.delete\(k\)/, 'for (const k of prev) void k', d4, 'D4 不做自动去选')
  mutant('FILTER', /&& \(!skipWatermarkHit \|\| !watermarkRuleHitOf\(u, probes\[u\.key\]\?\.result\?\.watermark\)\),/, '', d5, 'D5 全选仍含命中集')
  mutant('FILTER', /data-skipped=\{skipWatermarkHit \? skippedKeys\.length/, 'data-skipped={undefined}', d6, 'D6 隐藏跳过计数')
  mutant('FILTER', /chipFilteredUnits\.filter\(\(u\) => selected\.has\(u\.key\) && visibleKeys\.has\(u\.key\)\)/, 'chipFilteredUnits', d7, 'D7 入库绕过勾选/可见')
  mutant('EN', /"tg.filterSkipWatermark"/, '"tg.filterSkipWatermarkOLD"', d8, 'D8 英文案缺失')
}

/** L5 真浏览器：折叠态→展开态的 DOM 真值、规则开关持久化、设置页名单入口。 */
async function liveGates() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-tg"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      for (const r of rows) {
        const c = r.querySelector('[data-testid="tg-filter-hits-count"]')
        if (!((Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0) > 0)) continue
        const btn = r.querySelector('button')
        if (!btn) continue
        btn.click()
        await new Promise((z) => setTimeout(z, 1500))
        if (document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length) return true
      }
      return false
    })
    if (!picked) { ok('L5 真栈：可用命中规则', false, 'dev 栈没有命中规则夹具'); return }
    const expanded = await page.evaluate(async () => {
      const hits = [...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')]
      for (const h of hits) {
        const b = h.querySelector('button, [role="button"]') || h
        b.click()
        await new Promise((z) => setTimeout(z, 180))
        if (document.querySelector('[data-testid="tg-filter-probe-button"]')) return true
        b.click()
        await new Promise((z) => setTimeout(z, 80))
      }
      return false
    })
    if (!expanded) { ok('L5 真栈：可展开探测卡', false, '没有命中单元能展开探测入口'); return }
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-filter-probe-button"]')
      if (b) b.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-filter-probe-toggle"]'),
      { timeout: 120000 },
    )
    const collapsed = await page.evaluate(() => ({
      expanded: document.querySelector('[data-testid="tg-filter-probe-toggle"]')?.getAttribute('data-expanded'),
      frames: document.querySelectorAll('[data-testid="tg-filter-probe-frame"]').length,
    }))
    ok('L5a 默认折叠：摘要开关在、五帧未渲染', collapsed.expanded === 'false' && collapsed.frames === 0,
      JSON.stringify(collapsed))
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-probe-toggle"]')?.click())
    await page.evaluate(() => new Promise((z) => setTimeout(z, 400)))
    const opened = await page.evaluate(() => ({
      expanded: document.querySelector('[data-testid="tg-filter-probe-toggle"]')?.getAttribute('data-expanded'),
      frames: document.querySelectorAll('[data-testid="tg-filter-probe-frame"]').length,
    }))
    ok('L5b 展开后才渲染五帧', opened.expanded === 'true' && opened.frames === 5, JSON.stringify(opened))

    const before = await page.evaluate(() => {
      const raw = localStorage.getItem('orig-hub:settings')
      return raw ? JSON.parse(raw).tgSkipWatermarkHit : undefined
    })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-skip-watermark"]')?.click())
    await page.evaluate(() => new Promise((z) => setTimeout(z, 300)))
    const on = await page.evaluate(() => ({
      active: document.querySelector('[data-testid="tg-filter-skip-watermark"]')?.getAttribute('data-active'),
      badge: !!document.querySelector('[data-testid="tg-filter-watermark-skip"]'),
      saved: JSON.parse(localStorage.getItem('orig-hub:settings') || '{}').tgSkipWatermarkHit,
    }))
    ok('L5c 规则默认关闭、开启后持久化并显示计数', on.active === '1' && on.badge && on.saved === true,
      JSON.stringify(on))
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-skip-watermark"]')?.click())
    const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('orig-hub:settings') || '{}').tgSkipWatermarkHit)
    ok('L5d 规则可关闭，现场不留开启态', restored === (before === true), JSON.stringify({ before, restored }))

    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-settings"]')
      if (el) el.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="settings-tab-plugins"]'),
      { timeout: 30000 },
    )
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-plugins"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="watermark-list-settings"]'),
      { timeout: 30000 },
    )
    const settingsUi = await page.evaluate(() => ({
      section: !!document.querySelector('[data-testid="watermark-list-settings"]'),
      input: !!document.querySelector('[data-testid="watermark-list-input"]'),
      add: !!document.querySelector('[data-testid="watermark-list-add"]'),
    }))
    ok('L5e 设置页名单三态配置入口可见', settingsUi.section && settingsUi.input && settingsUi.add,
      JSON.stringify(settingsUi))
  } finally {
    await browser.close?.()
  }
}

function finish() {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}
if (process.argv.includes('--live')) {
  liveGates().then(finish).catch((e) => { ok('L5 真栈异常', false, String(e)); finish() })
} else finish()
