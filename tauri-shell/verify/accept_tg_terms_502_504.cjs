'use strict'
/**
 * 真实渲染验收：BUG-502（监控布尔三处写面 → 频道头只剩身份）+ BUG-504（术语名实不符）
 *
 * 为什么这两条要一起验：它们都在**同一屏**上 —— 用户在频道页看到的「监控中 Chip +
 * 取消监控按钮 + 左栏『监控中』节名 + 『文字筛选』标题」是一整套语义混乱，
 * 分开验会各自绿、合起来仍旧糊。
 *
 * 判据：
 *   502-③ 频道实体行仍有 Switch（写面没被删掉，只是回到它该在的那一层）；
 *   502-① 频道头 `tg-channel-header` 内**没有任何**监控写面（Chip / 取消 / 添加）；
 *   502-② 头部按钮数 = 返回按钮个数（不允许悄悄长出第二个按钮）；
 *   504-① 双语 locale：`tg.monitoring` ≠ `tg.navMonitor`（同词两义必须拆开）；
 *   504-② 左栏节名 =「监控频道」；Switch 的 title 是动作提示而非状态词；
 *   504-③ 「文字筛选」不再出现（改为「收集规则」），同步/回溯动词改成人话。
 *
 * 变异对照（禁恒绿）：把 Chip + 「取消监控」临时注入头部，502-① 必须失败。
 *
 * 用法：node tauri-shell/verify/accept_tg_terms_502_504.cjs [--mutation]
 */
const fs = require('fs')
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const MUTATE = process.argv.includes('--mutation')
const LOCALES = path.resolve(__dirname, '..', 'src', 'i18n', 'locales')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

const readLocale = (lang) =>
  JSON.parse(fs.readFileSync(path.join(LOCALES, `${lang}.json`), 'utf8'))

;(async () => {
  // ── 504-①：双语键值必须分化（纯文件事实，先跑） ──
  const zh = readLocale('zh-CN')
  const en = readLocale('en-US')
  check(
    '504-① zh：tg.monitoring ≠ tg.navMonitor',
    zh['tg.monitoring'] !== zh['tg.navMonitor'],
    `monitoring=${JSON.stringify(zh['tg.monitoring'])} navMonitor=${JSON.stringify(zh['tg.navMonitor'])}`,
  )
  check(
    '504-① en：tg.monitoring ≠ tg.navMonitor',
    en['tg.monitoring'] !== en['tg.navMonitor'],
    `monitoring=${JSON.stringify(en['tg.monitoring'])} navMonitor=${JSON.stringify(en['tg.navMonitor'])}`,
  )
  check(
    '504-③ 「文字筛选」已改名（zh）',
    zh['tg.filterHeading'] !== '文字筛选' && /规则/.test(zh['tg.filterHeading'] || ''),
    `tg.filterHeading=${JSON.stringify(zh['tg.filterHeading'])}`,
  )
  check(
    '504-③ 同步/回溯动词已改成人话',
    zh['tg.sync'] !== '立即同步' && zh['tg.backfill'] !== '回溯',
    `sync=${JSON.stringify(zh['tg.sync'])} backfill=${JSON.stringify(zh['tg.backfill'])}`,
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-tg"]')?.click()
    })
    await sleep(2500)

    /*
     * 走「分组频道列表」这条路：它是唯一同时具备
     * 「频道实体行 Switch（写面）」和「频道头部（502 要验的那块）」的视图 ——
     * 先进列表验写面，再点进详情验头部。
     */
    /*
     * 「频道」节默认是收起的：分组行只在展开后才渲染。这里按 aria-expanded
     * 决定要不要点 —— 不看状态就点，等于把「本来就是展开的」点成收起，
     * 后面等 tg-group-row 会白等 30s（第一版脚本就这么挂的）。
     */
    const needExpand = await page.evaluate(() => {
      if (document.querySelector('[data-testid="tg-group-row"]')) return false
      const t = document.querySelector('[data-testid="channel-collapse-toggle"]')
      if (!t) return false
      t.click()
      return true
    })
    if (needExpand) await sleep(1500)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-group-row"]'), {
      timeout: 30000,
    })
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-group-row"]')?.click()
    })
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-channel-monitor-switch-slot"]'),
      { timeout: 30000 },
    )

    /*
     * ── 502-③ + 504-②：写面仍在「频道实体行」那一层 ──
     *
     * 判据是「可见可点」而非「存在」—— 撤掉头部两颗按钮时最容易犯的错是把写面
     * 一起删了，那会变成「能看不能改」。
     */
    const switchInfo = await page.evaluate(() => {
      const slot = document.querySelector('[data-testid="tg-channel-monitor-switch-slot"]')
      if (!slot) return { found: false }
      const sw = slot.querySelector('button[role="switch"], input[type="checkbox"], button')
      const r = slot.getBoundingClientRect()
      return {
        found: true,
        visible: r.width > 0 && r.height > 0,
        clickable: !!sw,
        title: slot.getAttribute('title') || '',
      }
    })
    check(
      '502-③ 监控写面回到频道实体行（Switch 可见可点）',
      switchInfo.found && switchInfo.visible && switchInfo.clickable,
      JSON.stringify(switchInfo),
    )
    check(
      '504-② Switch 的 title 是动作提示而非状态词',
      switchInfo.found && switchInfo.title !== '' && switchInfo.title !== '监控中',
      `title=${JSON.stringify(switchInfo.title)}`,
    )

    // ── 进频道详情（头部区域） ──
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-group-channel-open"]')?.click()
    })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-channel-header"]'), {
      timeout: 30000,
    })
    await sleep(1500)

    if (MUTATE) {
      // 还原旧实现：头部塞回 Chip + 「取消监控」两颗相邻件
      await page.evaluate(() => {
        const h = document.querySelector('[data-testid="tg-channel-header"]')
        if (!h) return false
        const chip = document.createElement('span')
        chip.textContent = '监控中'
        const btn = document.createElement('button')
        btn.textContent = '取消监控'
        h.appendChild(chip)
        h.appendChild(btn)
        return true
      })
      console.log('  [mutation] 已把「监控中 Chip + 取消监控」注入频道头')
    }

    const head = await page.evaluate(() => {
      const h = document.querySelector('[data-testid="tg-channel-header"]')
      if (!h) return null
      const txt = (h.innerText || '').replace(/\s+/g, ' ')
      const buttons = Array.from(h.querySelectorAll('button')).map((b) => ({
        text: (b.innerText || '').trim(),
        aria: b.getAttribute('aria-label') || '',
      }))
      const clickables = Array.from(h.querySelectorAll('button, a, [role="button"]')).map((b) =>
        (b.innerText || '').replace(/\s+/g, ' ').trim(),
      )
      const stateEl = h.querySelector('[data-testid="tg-channel-monitored-state"]')
      return {
        txt,
        buttons,
        clickables,
        stateTag: stateEl ? stateEl.tagName.toLowerCase() : null,
        stateInButton: !!stateEl?.closest('button'),
      }
    })
    if (!head) throw new Error('找不到 tg-channel-header')

    /*
     * BUG-503 修正判据（原来只查「头部文本不含监控中」）：
     * 状态**陈述**与状态**控件**是两件事。BUG-502 禁止的是「状态件占动作位」
     * ——颗只读 Chip 与颗命令按钮并排，读起来是两颗按钮。
     * 标题行里一个纯文本「监控中」（span，不可点、无边框、与 @username 同排）
     * 不构成写面，且回答「这个频道在不在监控里」。所以判据改为：
     *   ① 头部不存在任何监控**动作**可点件；
     *   ② 若出现状态词，必须是不可点的纯文本，且不得包在 button 里。
     */
    const banned = /取消监控|添加监控/
    const hits = head.clickables.filter((t) => banned.test(t))
    const stateIsText = head.stateTag === null || (head.stateTag === 'span' && !head.stateInButton)
    check(
      '502-① 频道头内不存在任何监控写面（取消/添加按钮）',
      hits.length === 0 && stateIsText,
      hits.length || !stateIsText
        ? `命中=${JSON.stringify(hits)} 状态件标签=${head.stateTag} 包在按钮里=${head.stateInButton}`
        : `头部文本=${JSON.stringify(head.txt)}`,
    )

    const backBtn = head.buttons.filter((b) => /←|返回|back/i.test(b.text)).length
    check(
      '502-② 头部按钮数 = 返回键个数（没有第二个写面）',
      head.buttons.length === backBtn,
      `buttons=${head.buttons.length} 其中返回=${backBtn} 明细=${JSON.stringify(head.buttons.map((b) => b.text))}`,
    )

    // ── 504-②：左栏节名与状态义已分开 ──
    const nav = await page.evaluate(() => {
      const main = document.querySelector('main') || document.body
      const txt = main.innerText || ''
      const navLabel =
        Array.from(document.querySelectorAll('button, a, span, h2, h3, h4'))
          .map((e) => (e.innerText || '').trim())
          .find((t) => t === '监控频道') || ''
      return { navLabel, monitorWordCount: (txt.match(/监控中/g) || []).length }
    })
    check(
      '504-② 左栏节名 =「监控频道」（导航义与状态义已分开）',
      nav.navLabel === '监控频道',
      `节名=${JSON.stringify(nav.navLabel)} 全屏「监控中」出现=${nav.monitorWordCount} 次`,
    )

    const pageTxt = await page.evaluate(
      () => (document.querySelector('main') || document.body).innerText || '',
    )
    check(
      '504-③ 界面不再出现「文字筛选」',
      !/文字筛选/.test(pageTxt),
      /文字筛选/.test(pageTxt) ? '仍命中「文字筛选」' : '0 处',
    )

    const fatal = page.pageErrors ? page.pageErrors() : []
    check('无未捕获页面异常', fatal.length === 0, fatal.slice(0, 2).join(' | ') || 'none')
  } finally {
    await browser.close()
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
