'use strict'
/**
 * verify_bug1192_episode_patterns.cjs — 缓存入库「按标题集号」识别规则可配置（BUG-1192）。
 *
 * 用户原话（2026-11-26）：
 *   「TG插件入库的 缓存入库 按标题集号 的解析有点问题 第6集 EP6这种无法识别.
 *      这个识别规则能不在配置中展示编辑,修改? 这样不用每次动代码了.」
 *
 * 判据（每项都必须过）：
 *   A. 设置 → 插件管理有「缓存入库集号识别」卡：内置规则只读清单 + 启用开关 + 自定义正则框。
 *   B. 自定义规则优先：写入 `EPISODE#(\d+)(?:#(\d+))?` 后，同一 `parseEpisodeRange` 真源
 *      对 `EPISODE#7#9` 给出 7 / 9；内置规则 `第6集 EP6` 仍给 6。
 *   C. 关闭内置后：`第6集 EP6` 必须解析不出，自定义格式照旧生效。
 *   D. 非法正则不落盘：错误就地显示，localStorage 中规则不变。
 *   E. 刷新页面后规则与开关仍在（持久化），解析结果不变。
 *   F. 反向证伪：把规则换成旧实现（无自定义、内置开）后，同一 `EPISODE#7#9` 必须读不出 ——
 *      证明 A–E 不是空转，旧代码跑本脚本会判红。
 *
 * 前置：dev 5180。脚本会备份并恢复 localStorage 的 `orig-hub:settings`，不改用户真设置。
 * 用法：node tauri-shell/verify/verify_bug1192_episode_patterns.cjs
 * 产物：verify_shots/bug1192-episode-patterns/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1192-episode-patterns')
const SETTINGS_KEY = 'orig-hub:settings'
const CUSTOM = String.raw`EPISODE#(\d+)(?:#(\d+))?`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function realClick(page, selector) {
  const deadline = Date.now() + 15000
  let pt = null
  while (Date.now() < deadline) {
    pt = await page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      el.scrollIntoView({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      const x = Math.round(r.left + r.width / 2)
      const y = Math.round(r.top + r.height / 2)
      const hit = document.elementFromPoint(x, y)
      return { x, y, hitOk: !!hit && (el === hit || el.contains(hit)) }
    }, selector)
    if (pt && pt.hitOk) break
    await sleep(200)
  }
  if (!pt || !pt.hitOk) throw new Error(`realClick: 不可点 ${selector} — ${JSON.stringify(pt)}`)
  const conn = page.conn || page._conn
  for (const type of ['mousePressed', 'mouseReleased']) {
    await conn.send(
      'Input.dispatchMouseEvent',
      { type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 },
      { sessionId: page.sessionId },
    )
  }
  await sleep(250)
}

const readStored = (page, key) =>
  page.evaluate((k) => {
    const raw = localStorage.getItem(k)
    if (!raw) return null
    try { return JSON.parse(raw) } catch { return null }
  }, key)

const writeStored = (page, key, value) =>
  page.evaluate(
    (k, v) => localStorage.setItem(k, JSON.stringify(v)),
    key, value,
  )

/** 页面内真读解析函数（Vite 同源模块，不复制一份实现）。 */
const parseInPage = (page, text, rules) =>
  page.evaluate(
    async (t, r) => {
      const mod = await import('/src/domains/tg/ingestLanding.ts')
      return mod.parseEpisodeRange(t, r)
    },
    text,
    rules,
  )

const rulesOf = (s) => ({ patterns: s?.episodePatterns ?? [], useBuiltin: s?.useBuiltinEpisodePatterns ?? true })

async function openSettingsPlugins(page) {
  await realClick(page, '[data-testid="nav-settings"]')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="settings-tab-plugins"]'),
    { timeout: 15000 },
  )
  await realClick(page, '[data-testid="settings-tab-plugins"]')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="settings-episode-patterns"]'),
    { timeout: 15000 },
  )
}

async function setTextarea(page, value) {
  await page.evaluate(
    (v) => {
      const el = document.querySelector('[data-testid="settings-episode-patterns-custom"]')
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value',
      ).set
      setter.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    },
    value,
  )
  await sleep(150)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await cdp.launch({ headless: true })
  let pageRef = null
  let original = null
  try {
    const page = await browser.newPage()
    pageRef = page
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    original = await readStored(page, SETTINGS_KEY)

    console.log('\n[A] 设置页规则卡（先归零到旧实现基线）')
    const baseline = { ...(original || {}), episodePatterns: [], useBuiltinEpisodePatterns: true }
    await writeStored(page, SETTINGS_KEY, baseline)
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await openSettingsPlugins(page)
    const builtins = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="settings-episode-patterns-builtin"] li').length,
    )
    check('内置规则只读清单 ≥6 条', builtins >= 6, `count=${builtins}`)
    const toggleChecked = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns-builtin-toggle"]')?.getAttribute('aria-checked'),
    )
    check('内置规则开关默认开启', toggleChecked === 'true', `aria-checked=${toggleChecked}`)
    const baseParsed = await parseInPage(page, '第6集 EP6', rulesOf(baseline))
    check('基线：内置规则能解析「第6集 EP6」', baseParsed.hint === 6, JSON.stringify(baseParsed))
    const baseCustom = await parseInPage(page, 'EPISODE#7#9', rulesOf(baseline))
    check('基线：自定义格式尚不能解析（样本未被内置误命中）', baseCustom.hint === null, JSON.stringify(baseCustom))

    console.log('\n[B] 自定义规则优先')
    await setTextarea(page, CUSTOM)
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="settings-episode-patterns-saved"]'),
      { timeout: 10000 },
    )
    const s1 = await readStored(page, SETTINGS_KEY)
    check('自定义正则已落盘', s1?.episodePatterns?.[0] === CUSTOM, JSON.stringify(s1?.episodePatterns))
    const customParsed = await parseInPage(page, 'EPISODE#7#9', rulesOf(s1))
    check('自定义规则解析起始集 = 7', customParsed.hint === 7, JSON.stringify(customParsed))
    check('自定义规则解析结束集 = 9', customParsed.hintEnd === 9, JSON.stringify(customParsed))
    const stillBuiltin = await parseInPage(page, '第6集 EP6', rulesOf(s1))
    check('内置规则仍开启时照常解析', stillBuiltin.hint === 6, JSON.stringify(stillBuiltin))

    console.log('\n[C] 关闭内置规则')
    await realClick(page, '[data-testid="settings-episode-patterns-builtin-toggle"]')
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    const s2 = await readStored(page, SETTINGS_KEY)
    check('内置开关已落盘为关闭', s2?.useBuiltinEpisodePatterns === false, String(s2?.useBuiltinEpisodePatterns))
    const offBuiltin = await parseInPage(page, '第6集 EP6', rulesOf(s2))
    check('关闭内置后内置格式不再解析', offBuiltin.hint === null, JSON.stringify(offBuiltin))
    const offCustom = await parseInPage(page, 'EPISODE#7#9', rulesOf(s2))
    check('关闭内置后自定义格式仍解析', offCustom.hint === 7 && offCustom.hintEnd === 9, JSON.stringify(offCustom))

    console.log('\n[D] 非法正则不落盘')
    await setTextarea(page, '[')
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="settings-episode-patterns-error"]'),
      { timeout: 10000 },
    )
    const s3 = await readStored(page, SETTINGS_KEY)
    check('非法正则被拒绝，原规则保持不变',
      s3?.episodePatterns?.[0] === CUSTOM && s3?.useBuiltinEpisodePatterns === false,
      JSON.stringify({ patterns: s3?.episodePatterns, builtin: s3?.useBuiltinEpisodePatterns }))

    console.log('\n[E] 刷新后持久化')
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await openSettingsPlugins(page)
    const restoredToggle = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns-builtin-toggle"]')?.getAttribute('aria-checked'),
    )
    const restoredText = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns-custom"]')?.value,
    )
    check('刷新后开关保持关闭', restoredToggle === 'false', `aria-checked=${restoredToggle}`)
    check('刷新后自定义正则保持', restoredText === CUSTOM, String(restoredText))
    const s4 = await readStored(page, SETTINGS_KEY)
    const afterReload = await parseInPage(page, 'EPISODE#7#9', rulesOf(s4))
    check('刷新后解析结果不变', afterReload.hint === 7 && afterReload.hintEnd === 9, JSON.stringify(afterReload))

    console.log('\n[F] 反向证伪：装回旧实现必须判红')
    const legacy = await parseInPage(page, 'EPISODE#7#9', { patterns: [], useBuiltin: true })
    check('旧实现（无自定义、内置开）读不出 EPISODE#7#9', legacy.hint === null, JSON.stringify(legacy))
    const noRules = await parseInPage(page, 'EPISODE#7#9', { patterns: [], useBuiltin: false })
    check('空规则集同样读不出（检测器非空转）', noRules.hint === null, JSON.stringify(noRules))

    await page.screenshot(path.join(OUT, 'settings-episode-patterns.png'))
    fs.writeFileSync(
      path.join(OUT, 'result.json'),
      JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
    )
    console.log(`\n[verify] PASS — BUG-1192 ${checks}/${checks}`)
  } finally {
    if (pageRef) {
      await pageRef.evaluate(
        (k, v) => { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)) },
        SETTINGS_KEY,
        original,
      ).catch(() => {})
    }
    await browser.close()
  }
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
