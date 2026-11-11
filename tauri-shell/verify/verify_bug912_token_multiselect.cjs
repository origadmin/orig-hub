#!/usr/bin/env node
'use strict'
/**
 * verify_bug912_token_multiselect.cjs — 缓存入库弹窗：拆分 chip 多选 = 标题（空格连接），
 * 筛选永远按标题自动拆词。
 *
 * 规则来源（用户两次裁定，第二次为修正）：
 *   BUG-912（2026-11-11 首判）：「缓存入库 筛选实现违规,我自己说过拆分内容是多选
 *     (你无法知道筛选的内容是否被错误拆分) 这个需求明确提过,仍然实现错误.」
 *   BUG-926（2026-11-11 再判）：「这里选中了2个,这时候标题应该是这2个A+B,带空格.
 *     筛选的实现也完全不对了,根据标题筛选是最初规则,从来没有变更过需求,
 *     现在属于回退错误,或者说错误修改.」
 *
 * 因此本脚本守护两条**同时**成立的规则：
 *   ① 勾选 chip → 标题 = 选中片段 `A B`（取消即移除，全清 = 回到打开时标题）；
 *   ② `visible` 只由标题拆词决定 —— 勾选不另立筛选口径。
 *
 * 三段（真实运行栈）：
 *   A vite 服务模块码：chip 写标题、筛选由 `splitTitleTokens(trimmed)` 派生、无 `pickedTokens`；
 *     两组反向变异（装回勾选当筛选 / 删掉 setQuery）判红。
 *   B CDP 真弹窗：点第 1 个 chip ⇒ 标题 = 该词；第 2 个 ⇒ `A B`（含空格）；取消 ⇒ `B`；
 *     清除 ⇒ 回到打开时标题；**勾选 A 但把标题改成无关词 ⇒ 列表 0 命中**（证明筛选跟标题，不跟勾选）。
 *   C 真 DOM 反向变异：把勾选态与标题改到不一致，证明「标题=勾选拼接」谓词有牙（非恒真）。
 *
 * 无 TG 夹具 `NO_FIXTURE` exit 2（不假绿）。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name)
  fs.writeFileSync(p, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${p}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 20000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

/* ---------------- A. 模块码契约 ---------------- */

function contract(code) {
  return {
    // ① chip 必须写标题（多选 → join(' ')）
    // ★ 不咬引号：vite/esbuild 转译会把 ' ' 归一成 " "，咬引号的谓词会假红。
    chipWritesTitle: /setQuery\(next\.join\(\s*['"]\s['"]\s*\)/.test(code),
    // ② 全清回到打开时标题
    clearRestoresTitle: /setQuery\(defaultName\)/.test(code),
    // ③ 筛选由标题派生
    filterFromTitle: /const tokens = splitTitleTokens\(trimmed\)/.test(code),
    // ④ 不得再有「勾选集合当筛选真源」
    noPickedFilter: !/pickedTokens/.test(code) &&
      !/splitTitleTokens\(pickedSegments\.join/.test(code),
    // ⑤ chip 行的静态标签是「拆分」（受体是标题片段，不是筛选词）
    chipLabelIsSplit: /'拆分'|"拆分"|'Split'/.test(code),
    // ⑥ 拆分候选来自 splitBase（手写标题），不是当前标题 —— 否则勾一个就抹掉其余候选，
    //    多选在物理上不成立（用户截图里"选中 2 个"永远做不到）。
    splitBaseSeparate: /splitTitleSegments\(splitBase\.trim\(\)\)/.test(code),
    noSplitFromQuery: !/splitTitleSegments\(trimmed\)/.test(code),
  }
}

async function segmentA() {
  console.log('[A] vite 服务模块码契约 + 反向变异验牙')
  const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
  check('A:模块可取', r.status === 200, `status=${r.status}`)
  check('A:模块非空壳', r.body.length > 100000, `bytes=${r.body.length}`)
  const c = contract(r.body)
  for (const [k, v] of Object.entries(c)) check(`A:${k}`, v)

  // 反向变异 1：筛选换回「勾选集合」
  const legacyFilter = r.body.replace(
    'const tokens = splitTitleTokens(trimmed)',
    'const tokens = splitTitleTokens(pickedSegments.join(" "))')
  check('A:reverse:筛选换回勾选集合使 filterFromTitle 判红',
    legacyFilter !== r.body && contract(legacyFilter).filterFromTitle === false)

  // 反向变异 2：删掉「chip 写标题」
  // ★ 变异锚点只咬 token `next.join`（不含空白/换行），避免 vite 转译形态漂移导致"变异没生效"
  //   却把断言判成假绿/假红。先证明锚点确实存在，再做变异。
  const JOIN_TOKEN = 'next.join'
  check('A:reverse:变异锚点 next.join 存在', r.body.split(JOIN_TOKEN).length > 1,
    `occurrences=${r.body.split(JOIN_TOKEN).length - 1}`)
  const legacyNoWrite = r.body.split(JOIN_TOKEN).join('void 0')
  check('A:reverse:删掉 chip 写标题使 chipWritesTitle 判红',
    legacyNoWrite !== r.body && contract(legacyNoWrite).chipWritesTitle === false)

  // 反向变异 3：把「勾选当筛选」装回去（模拟 BUG-912 的错误实现）
  const legacyPicked = r.body + '\nfunction _mut(){ const pickedTokens = splitTitleTokens(pickedSegments.join(" ")) }'
  check('A:reverse:装回 pickedTokens 使 noPickedFilter 判红',
    contract(legacyPicked).noPickedFilter === false)

  // 反向变异 4：候选片段退回「从当前标题拆词」——多选会被自身收缩，必须判红
  const legacyShrink = r.body.split('splitTitleSegments(splitBase.trim())')
    .join('splitTitleSegments(trimmed)')
  check('A:reverse:候选退回从当前标题拆词使 splitBaseSeparate 判红',
    legacyShrink !== r.body &&
    contract(legacyShrink).splitBaseSeparate === false &&
    contract(legacyShrink).noSplitFromQuery === false)

  evidence('bug912_module_contract.json', { contract: c, bytes: r.body.length })
}

/* ---------------- 打开真实弹窗 ---------------- */

async function openCacheDialog(page) {
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(APP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'),
    { timeout: 40000, intervalMs: 250 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!has) {
    const menu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!menu) return false
    const row = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 }).then(() => true).catch(() => false)
    if (!row) return false
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    has = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!has) return false
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  return await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 20000, intervalMs: 200 }).then(() => true).catch(() => false)
}

/* ---------------- B. 真 DOM ---------------- */

function measure(page) {
  return page.evaluate(() => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    const wrap = document.querySelector('[data-testid="tg-filter-cache-tokens"]')
    const chips = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-token"]'))
    const series = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-series"]'))
    const empty = document.querySelector('[data-testid="tg-filter-cache-empty"]')
    return {
      title: input ? input.value : null,
      chips: chips.map((el) => ({
        text: (el.textContent || '').trim(),
        picked: el.getAttribute('data-picked') === 'true',
        fontSize: parseFloat(getComputedStyle(el).fontSize),
      })),
      pickedCount: wrap ? Number(wrap.getAttribute('data-picked-count')) : null,
      hasClear: !!document.querySelector('[data-testid="tg-filter-cache-token-clear"]'),
      ids: series.map((el) => el.getAttribute('data-series-id')),
      titlesNorm: series.map((el) =>
        (el.querySelector('.truncate')?.textContent || '')
          .normalize('NFKC').replace(/\s+/g, '').toLowerCase()),
      emptyText: empty ? (empty.textContent || '').trim() : null,
    }
  })
}

async function setTitle(page, text) {
  await page.evaluate((t) => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, t)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, text)
  await page.waitForFunction(
    (t) => document.querySelector('[data-testid="tg-filter-cache-name"]')?.value === t,
    { timeout: 5000, intervalMs: 100, args: [text] })
  await new Promise((r) => setTimeout(r, 200))
}

async function clickChip(page, text) {
  const ok = await page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll('[data-testid="tg-filter-cache-token"]'))
      .find((n) => (n.textContent || '').trim() === t)
    if (!el) return false
    el.click()
    return true
  }, text)
  check(`B:chip「${text}」可点到`, ok)
  await new Promise((r) => setTimeout(r, 250))
}

async function segmentB(page) {
  console.log('\n[B] CDP 真弹窗：多选 = 标题（A B），筛选按标题')
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-series"]') ||
      !!document.querySelector('[data-testid="tg-filter-cache-empty"]'),
    { timeout: 20000, intervalMs: 200 }).catch(() => {})
  const base = await measure(page)
  check('B:剧集列表非空壳', base.ids.length > 0, `series=${base.ids.length}`)
  check('B:标题拆分出 ≥2 个 chip', base.chips.length >= 2,
    JSON.stringify(base.chips.map((c) => c.text)))
  check('B:chip 字号 ≥12px', base.chips.every((c) => c.fontSize >= 12),
    JSON.stringify(base.chips.map((c) => c.fontSize)))

  const title0 = base.title
  const [a, b] = [base.chips[0].text, base.chips[1].text]
  check('B:两个片段不同', a !== b, `${a} / ${b}`)

  await clickChip(page, a)
  const m1 = await measure(page)
  check('B:★ 勾第 1 个 ⇒ 标题 = 该片段', m1.title === a, JSON.stringify(m1.title))
  check('B:勾选计数 = 1', m1.pickedCount === 1, `picked=${m1.pickedCount}`)
  // ★ 真牙口（用户"选中 2 个"做不到的根因）：勾掉一个不能让其余候选消失。
  check('B:★ 勾第 1 个后候选片段不缩水（多选才可能）',
    m1.chips.length === base.chips.length,
    `chips ${base.chips.length} → ${m1.chips.length}`)

  await clickChip(page, b)
  const m2 = await measure(page)
  check('B:★ 勾第 2 个 ⇒ 标题 = A B（空格连接）', m2.title === `${a} ${b}`, JSON.stringify(m2.title))
  check('B:勾选计数 = 2', m2.pickedCount === 2, `picked=${m2.pickedCount}`)
  const an = a.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  const bn = b.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  check('B:★ 列表命中 = 按标题拆词（每个命中项含 A 或 B）',
    m2.titlesNorm.length > 0 && m2.titlesNorm.every((t) => t.includes(an) || t.includes(bn)),
    JSON.stringify(m2.titlesNorm.slice(0, 4)))
  // 证据：用户抱怨的现场（勾 2 个 ⇒ 标题 = A B）—— 当场截图，而不是最后状态
  await page.screenshot(path.join(SHOTS, 'bug912_chip_title_pair.png'))
  console.log(`  screenshot -> ${path.join(SHOTS, 'bug912_chip_title_pair.png')}`)

  await clickChip(page, a)
  const m3 = await measure(page)
  check('B:★ 取消第 1 个 ⇒ 标题 = B', m3.title === b, JSON.stringify(m3.title))
  check('B:取消后勾选计数 = 1', m3.pickedCount === 1, `picked=${m3.pickedCount}`)

  await page.click('[data-testid="tg-filter-cache-token-clear"]')
  await new Promise((r) => setTimeout(r, 250))
  const m4 = await measure(page)
  check('B:★ 清除 ⇒ 标题回到打开时的标题', m4.title === title0, JSON.stringify(m4.title))
  check('B:清除后勾选计数 = 0', m4.pickedCount === 0, `picked=${m4.pickedCount}`)

  // ★ 关键牙口：勾选 A，却把标题改成无关词 ⇒ 列表必须按标题变空。
  //   若实现仍是「按勾选集合筛选」（BUG-912 的错误版本），这里仍会有命中 ⇒ 判红。
  await clickChip(page, a)
  await setTitle(page, 'ZZQNOISE')
  const m5 = await measure(page)
  check('B:★ 勾选 A 但标题改成无关词 ⇒ 0 命中（筛选跟标题，不跟勾选）',
    m5.ids.length === 0, `rows=${m5.ids.length} picked=${m5.pickedCount}`)
  check('B:此时空态说明与「没有匹配」一致', /没有匹配|No matching/.test(m5.emptyText || ''),
    m5.emptyText)

  // 标题改成一个确实存在于库里的片段 ⇒ 又命中（证明就是标题在驱动命中集）
  // 注：用 `a`（"🌟"）而不是 `b`——`b` 带【】括号，库内标题不含它，天然 0 命中，不是牙口。
  await setTitle(page, a)
  const m6 = await measure(page)
  check('B:★ 标题改成命中片段 ⇒ 重新命中', m6.ids.length >= 1, `rows=${m6.ids.length}`)
  check('B:命中项都含该片段', m6.titlesNorm.every((t) => t.includes(an)),
    JSON.stringify(m6.titlesNorm.slice(0, 4)))

  return { base, a, b, title0, m1, m2, m3, m4, m5, m6 }
}

/* ---------------- C. 真 DOM 反向变异 ---------------- */

async function segmentC(page, snap) {
  console.log('\n[C] 真 DOM 反向变异：谓词必须有牙')
  const pairPredicate = async () => {
    const m = await measure(page)
    const picked = m.chips.filter((c) => c.picked).map((c) => c.text)
    return { titleEqualsPicked: picked.length > 0 && m.title === picked.join(' '), picked, title: m.title }
  }
  await setTitle(page, `${snap.a} ${snap.b}`)
  await clickChip(page, snap.a)
  await clickChip(page, snap.b)
  const ok = await pairPredicate()
  check('C:基线:标题 = 勾选拼接', ok.titleEqualsPicked, JSON.stringify(ok))

  // 牙：把标题改成别的值 ⇒ 谓词判红（证明它读的是活值）
  await setTitle(page, 'TAINT')
  const bad = await pairPredicate()
  check('C:改标题后「标题 = 勾选拼接」判红', bad.titleEqualsPicked === false, JSON.stringify(bad))
  // 规则本身：手写标题 ⇒ 旧勾选不再描述标题，必须清空（否则会出现两个口径）
  check('C:手写标题 ⇒ 勾选集合清空', bad.picked.length === 0 && bad.title === 'TAINT',
    JSON.stringify(bad))

  // 恢复：重新手写完整标题 → 再点两个 chip ⇒ 谓词重新为真
  await setTitle(page, `${snap.a} ${snap.b}`)
  await clickChip(page, snap.a)
  await clickChip(page, snap.b)
  const restored = await pairPredicate()
  check('C:重新手写 + 重选后谓词重新为真', restored.titleEqualsPicked === true,
    JSON.stringify(restored))
}

async function main() {
  const t0 = Date.now()
  let browser
  try {
    await segmentA()
    browser = await cdp.launch()
    const page = await browser.newPage()
    const opened = await openCacheDialog(page)
    if (!opened) {
      console.log('\nNO_FIXTURE: 真实栈没有可用的 TG 缓存入库入口，UI 段未验收（不假绿）。')
      evidence('bug912_no_fixture.json', { state: 'NO_FIXTURE', checks })
      await browser.close()
      process.exitCode = 2
      return
    }
    const snap = await segmentB(page)
    await segmentC(page, snap)
    evidence('bug912_measurements.json', snap)
    await page.dispose()
    await browser.close()
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug912_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug912_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    if (browser) await browser.close().catch(() => {})
    process.exitCode = 1
  }
}
main()
