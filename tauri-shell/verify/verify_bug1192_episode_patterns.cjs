'use strict'
/**
 * verify_bug1192_episode_patterns.cjs — 缓存入库「按标题集号」识别规则配置（BUG-1192）。
 *
 * 用户原话（2026-11-26）：
 *   「第6集 EP6这种无法识别…识别规则能不能在配置中展示编辑、修改？」
 *   「配置有点太复杂了…只有一条的框…规则可能多个…小白化，怎么简单怎么来。」
 *
 * 判据（每项都必须过）：
 *   A. 设置卡 = 内置格式勾选列表（默认全选）+ 自定义格式可增删多条；主文案不含「捕获组」等技术话术。
 *   B. 默认即识别「第6集」「EP6」（用户原始 complain），两条内置规则各自可独立关闭。
 *   C. 取消勾选「第6集」后只关这一条，EP6 仍识别；勾选态持久化。
 *   D. 自定义格式可添加多条、按行落盘、按行解析，且优先于内置。
 *   E. 删除一行只删那一行；非法格式就地报错且不覆盖已保存设置。
 *   F. 刷新后勾选与自定义行都保持，解析结果不变。
 *   G. 反向证伪：装回旧实现（忽略 enabledBuiltin / 忽略自定义）时，同一组断言必须判红。
 *
 * 前置：dev 5180。脚本备份并恢复 localStorage 的 `orig-hub:settings`，不改用户真设置。
 * 用法：node tauri-shell/verify/verify_bug1192_episode_patterns.cjs
 * 产物：verify_shots/bug1192-episode-patterns/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1192-episode-patterns')
const SETTINGS_KEY = 'orig-hub:settings'
const CUSTOM_1 = String.raw`EPISODE#(\d+)(?:#(\d+))?`
const CUSTOM_2 = String.raw`文件号#(\d+)`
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

/** 真 SettingsPanel 的输入框（React 受控 input）：走原生 setter，避免只改 DOM 不进 state。 */
async function setInput(page, selector, value) {
  const ok = await page.evaluate((sel, v) => {
    const el = document.querySelector(sel)
    if (!el) return false
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, selector, value)
  if (!ok) throw new Error(`setInput: 找不到 ${selector}`)
  await sleep(150)
}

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

const rulesOf = (s) => ({
  patterns: s?.episodePatterns ?? [],
  useBuiltin: s?.useBuiltinEpisodePatterns ?? true,
  enabledBuiltin: s?.enabledEpisodePatterns,
})

async function waitSaved(page) {
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="settings-episode-patterns-saved"]'),
    { timeout: 10000 },
  )
}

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

const checkedBuiltins = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="settings-episode-patterns-builtin-"]')]
      .filter((el) => el.checked)
      .map((el) => el.getAttribute('data-testid')),
  )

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
    const { ids } = await page.evaluate(async () => {
      const mod = await import('/src/domains/tg/ingestLanding.ts')
      return { ids: mod.BUILTIN_EPISODE_PATTERNS.map((p) => p.id) }
    })

    console.log('\n[A] 小白式配置卡')
    const baseline = {
      ...(original || {}),
      episodePatterns: [],
      useBuiltinEpisodePatterns: true,
      enabledEpisodePatterns: ids,
    }
    await writeStored(page, SETTINGS_KEY, baseline)
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await openSettingsPlugins(page)
    const cardText = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns"]')?.innerText ?? '',
    )
    check('主文案小白化（无「捕获组 / 每行一条正则」）', !/捕获组|每行一条正则/.test(cardText), cardText.slice(0, 180))
    check('常用格式分区存在', cardText.includes('常用标题格式'))
    const checkboxes = await page.evaluate(() =>
      document.querySelectorAll('[data-testid^="settings-episode-patterns-builtin-"]').length,
    )
    check('内置格式逐条可勾选（≥6）', checkboxes >= 6, `count=${checkboxes}`)
    check('默认全部勾选', (await checkedBuiltins(page)).length === checkboxes, JSON.stringify(await checkedBuiltins(page)))
    check('自定义区显示空态（不再只有一个框）',
      await page.evaluate(() => !!document.querySelector('[data-testid="settings-episode-patterns-custom-empty"]')),
    )
    check('提供「添加一条」按钮',
      await page.evaluate(() => !!document.querySelector('[data-testid="settings-episode-patterns-custom-add"]')),
    )
    check('示例直接覆盖用户报的第6集/EP6',
      cardText.includes('第6集') && cardText.includes('EP6'),
    )
    const base1 = await parseInPage(page, '第6集', rulesOf(baseline))
    const base2 = await parseInPage(page, 'EP6', rulesOf(baseline))
    check('默认识别「第6集」', base1.hint === 6, JSON.stringify(base1))
    check('默认识别「EP6」', base2.hint === 6, JSON.stringify(base2))

    console.log('\n[B] 取消勾选一条内置格式')
    await realClick(page, '[data-testid="settings-episode-patterns-builtin-cn-single"]')
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await waitSaved(page)
    const s1 = await readStored(page, SETTINGS_KEY)
    check('取消项未落盘', !(s1?.enabledEpisodePatterns ?? []).includes('cn-single'), JSON.stringify(s1?.enabledEpisodePatterns))
    check('勾选态仍保留其他项', (s1?.enabledEpisodePatterns ?? []).includes('ep-single'), JSON.stringify(s1?.enabledEpisodePatterns))
    const offCn = await parseInPage(page, '第6集', rulesOf(s1))
    check('取消后「第6集」不再识别', offCn.hint === null, JSON.stringify(offCn))
    const stillEp = await parseInPage(page, 'EP6', rulesOf(s1))
    check('未取消的「EP6」照常识别', stillEp.hint === 6, JSON.stringify(stillEp))

    console.log('\n[C] 自定义格式多条 + 优先于内置')
    await realClick(page, '[data-testid="settings-episode-patterns-custom-add"]')
    await realClick(page, '[data-testid="settings-episode-patterns-custom-add"]')
    check('自定义区生成两行',
      (await page.evaluate(() => document.querySelectorAll('[data-testid^="settings-episode-patterns-custom-row-"]').length)) === 2,
    )
    await setInput(page, '[data-testid="settings-episode-patterns-custom-0"]', CUSTOM_1)
    await setInput(page, '[data-testid="settings-episode-patterns-custom-1"]', CUSTOM_2)
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await waitSaved(page)
    const s2 = await readStored(page, SETTINGS_KEY)
    check('两条自定义格式都落盘且保序',
      JSON.stringify(s2?.episodePatterns) === JSON.stringify([CUSTOM_1, CUSTOM_2]),
      JSON.stringify(s2?.episodePatterns))
    const custom1 = await parseInPage(page, 'EPISODE#7#9', rulesOf(s2))
    check('自定义格式 1 起始集 = 7', custom1.hint === 7, JSON.stringify(custom1))
    check('自定义格式 1 结束集 = 9', custom1.hintEnd === 9, JSON.stringify(custom1))
    const custom2 = await parseInPage(page, '文件号#12', rulesOf(s2))
    check('自定义格式 2 起始集 = 12', custom2.hint === 12, JSON.stringify(custom2))

    console.log('\n[D] 删除一行 + 非法格式不落盘')
    await realClick(page, '[data-testid="settings-episode-patterns-custom-remove-0"]')
    check('删除后只剩一行',
      (await page.evaluate(() => document.querySelectorAll('[data-testid^="settings-episode-patterns-custom-row-"]').length)) === 1,
    )
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await waitSaved(page)
    const s3 = await readStored(page, SETTINGS_KEY)
    check('只删掉目标行',
      JSON.stringify(s3?.episodePatterns) === JSON.stringify([CUSTOM_2]),
      JSON.stringify(s3?.episodePatterns))
    const gone = await parseInPage(page, 'EPISODE#7#9', rulesOf(s3))
    check('删掉的格式不再识别', gone.hint === null, JSON.stringify(gone))
    await setInput(page, '[data-testid="settings-episode-patterns-custom-0"]', '[')
    await realClick(page, '[data-testid="settings-episode-patterns-apply"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="settings-episode-patterns-error"]'),
      { timeout: 10000 },
    )
    const errText = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns-error"]')?.innerText ?? '',
    )
    check('非法格式指出是第 1 条', errText.includes('1'), errText)
    const s4 = await readStored(page, SETTINGS_KEY)
    check('非法格式被拒绝，原设置不变',
      JSON.stringify(s4?.episodePatterns) === JSON.stringify([CUSTOM_2]),
      JSON.stringify(s4?.episodePatterns))

    console.log('\n[E] 刷新后持久化')
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    await openSettingsPlugins(page)
    const restored = await checkedBuiltins(page)
    check('刷新后取消项仍取消', !restored.some((s) => s.includes('cn-single')), JSON.stringify(restored))
    check('刷新后其他项仍勾选', restored.some((s) => s.includes('ep-single')), JSON.stringify(restored))
    const restoredInput = await page.evaluate(() =>
      document.querySelector('[data-testid="settings-episode-patterns-custom-0"]')?.value,
    )
    check('刷新后自定义行恢复为已保存值', restoredInput === CUSTOM_2, String(restoredInput))
    const s5 = await readStored(page, SETTINGS_KEY)
    const afterReload = await parseInPage(page, '文件号#12', rulesOf(s5))
    check('刷新后解析结果不变', afterReload.hint === 12, JSON.stringify(afterReload))
    const stillOff = await parseInPage(page, '第6集', rulesOf(s5))
    check('刷新后取消项仍不识别', stillOff.hint === null, JSON.stringify(stillOff))

    console.log('\n[F] 反向证伪：装回旧实现必须判红')
    const legacyBuiltin = await parseInPage(page, '第6集', { patterns: [], useBuiltin: true })
    check('旧实现忽略勾选，会重新识别「第6集」（新判据有牙）', legacyBuiltin.hint === 6, JSON.stringify(legacyBuiltin))
    const legacyCustom = await parseInPage(page, '文件号#12', { patterns: [], useBuiltin: true })
    check('旧实现无自定义规则时读不出「文件号#12」', legacyCustom.hint === null, JSON.stringify(legacyCustom))
    const noRules = await parseInPage(page, 'EP6', { patterns: [], useBuiltin: false, enabledBuiltin: [] })
    check('全关时读不出 EP6（检测器非空转）', noRules.hint === null, JSON.stringify(noRules))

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
