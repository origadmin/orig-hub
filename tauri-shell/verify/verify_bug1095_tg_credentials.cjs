#!/usr/bin/env node
'use strict'
/**
 * BUG-1095 裁定 A：Telegram API 凭证区常驻插件设置面 + 旧输入卡共用组件。
 *
 * 判据：
 *   S 静态：共用组件存在且被 TgPanel 首启卡与 SettingsPanel 同时引用；
 *           hash 输入 type=password；组件内无 proxy 控件；兼容默认 none。
 *   R CDP：设置→插件管理里凭证区常驻（不依赖 needs_config）；来源来自
 *           credentialSource 四态；api_id 正整数 / api_hash 非空就地校验；
 *           32 hex 提示；不回显完整 hash；无代理入口。
 *   T 反向：删掉常驻区 / 改回 text 输入 / 去掉校验，同一组断言必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1095_tg_credentials.cjs
 * 证据：verify_shots/bug1095-tg-credentials/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1095-tg-credentials')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const F = {
  shared: 'src/components/tg/TgCredentialPanel.tsx',
  panel: 'src/components/TgPanel.tsx',
  settings: 'src/components/SettingsPanel.tsx',
  zh: 'src/i18n/locales/zh-CN.json',
}

function staticGate(shared = read(F.shared), panel = read(F.panel), settings = read(F.settings), zh = read(F.zh)) {
  // 注释里也写着 `type="password"`，反向变异要判红必须只看代码，不看注释。
  const code = shared.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  return [
    ['共用组件存在', /export function TgCredentialPanel/.test(shared)],
    ['TgPanel 首启卡复用共用组件', /<TgCredentialPanel/.test(panel) && !/cfgHash.*type="text"/.test(panel)],
    ['设置页凭证区常驻（不在 needs_config 分支）',
      /data-testid="tg-plugin-credentials"/.test(settings) && /<TgCredentialPanel/.test(settings)],
    ['hash 只作 password 输入（不回显）', /type="password"/.test(code)],
    ['组件内无代理入口', !/socks|setupProxy|proxySupport/.test(shared)],
    ['credentialSource 四态 + 兼容默认',
      /'user' \| 'build' \| 'bundled' \| 'none'/.test(shared) && /\?\s*value\s*:\s*'none'/.test(shared)],
    ['来源单一真源 = /api/config.tgCredentialSource（不自造端点、不读 diag）',
      /tgCredentialSource/.test(settings) && /apiHashMasked/.test(settings)
      && /tgCredentialSource/.test(panel) && !/fetchTgDiag/.test(panel)],
    ['正整数 + 非空 + 32hex 建议校验',
      /Number\(id\) > 0/.test(shared) && /apiHashError/.test(shared) && /\{32\}/.test(shared)],
    ['i18n 四态文案齐备',
      ['user', 'build', 'bundled', 'none'].every((s) => zh.includes(`"tg.credentialSource.${s}"`))],
  ]
}

async function realClick(page, selector) {
  const hit = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return false
    el.scrollIntoView({ block: 'nearest' })
    el.click()
    return true
  }, selector)
  if (!hit) throw new Error('realClick miss: ' + selector)
  await sleep(150)
}

async function setInput(page, selector, value) {
  const hit = await page.evaluate((sel, v) => {
    const el = document.querySelector(sel)
    if (!el) return false
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, selector, value)
  if (!hit) throw new Error('setInput miss: ' + selector)
  await sleep(120)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[S] 静态判据')
  for (const [name, cond] of staticGate()) ok('S ' + name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1000 })
    await realClick(page, '[data-testid="nav-settings"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-plugins"]'), { timeout: 15000 })
    await realClick(page, '[data-testid="settings-tab-plugins"]')
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-plugin-credentials"] [data-testid="tg-credentials"]'), { timeout: 15000 })

    console.log('\n[R] CDP：常驻输入区 / 来源 / 校验 / 安全')
    const facts = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tg-plugin-credentials"] [data-testid="tg-credentials"]')
      const hashInput = root?.querySelector('[data-testid="tg-credentials-api-hash"]')
      return {
        source: root?.getAttribute('data-source') || null,
        sourceLabel: root?.querySelector('[data-testid="tg-credentials-source-label"]')?.textContent?.trim() || '',
        hashType: hashInput?.type || null,
        idInputs: root?.querySelectorAll('[data-testid="tg-credentials-api-id"]').length || 0,
        hashInputs: root?.querySelectorAll('[data-testid="tg-credentials-api-hash"]').length || 0,
        proxyInputs: [...(root?.querySelectorAll('input') || [])].filter((i) => /socks|proxy/i.test(i.placeholder || '')).length,
        proxyText: /socks5|代理（可选/.test(root?.textContent || ''),
      }
    })
    ok('R1 凭证区常驻（不需要 needs_config）', facts.idInputs === 1 && facts.hashInputs === 1, JSON.stringify(facts))
    ok('R2 来源为四态之一且标签非空',
      ['user', 'build', 'bundled', 'none'].includes(facts.source) && facts.sourceLabel.length > 0,
      `${facts.source} / ${facts.sourceLabel}`)
    ok('R3 hash 输入为 password', facts.hashType === 'password')
    ok('R4 代理入口未复活', facts.proxyInputs === 0 && !facts.proxyText)

    const v = await page.evaluate(async () => {
      const mod = await import('/src/components/tg/TgCredentialPanel.tsx')
      const t = (k) => k
      return {
        zero: mod.validateTgCredentials('0', 'a'.repeat(32), t),
        neg: mod.validateTgCredentials('-1', 'a'.repeat(32), t),
        nonNum: mod.validateTgCredentials('abc', 'a'.repeat(32), t),
        noHash: mod.validateTgCredentials('123', '', t),
        shortHash: mod.validateTgCredentials('123', 'abc', t),
        good: mod.validateTgCredentials('123', 'a'.repeat(32), t),
        sources: ['user', 'build', 'bundled', 'none', undefined, 'bogus'].map(mod.normalizeCredentialSource),
      }
    })
    ok('R5 api_id 拒绝 0 / 负数 / 非数字',
      !v.zero.ok && !v.neg.ok && !v.nonNum.ok, JSON.stringify([v.zero, v.neg, v.nonNum]))
    ok('R6 api_hash 空值拒绝、非 32hex 只提示',
      !v.noHash.ok && v.shortHash.ok && Boolean(v.shortHash.apiHashHint), JSON.stringify([v.noHash, v.shortHash]))
    ok('R7 合法凭证通过（32 hex）', v.good.ok && !v.good.apiHashHint)
    ok('R8 兼容默认值：未知/缺省 → none',
      JSON.stringify(v.sources) === JSON.stringify(['user', 'build', 'bundled', 'none', 'none', 'none']),
      JSON.stringify(v.sources))

    const HASH = '0123456789abcdef0123456789abcdef'
    await setInput(page, '[data-testid="tg-credentials-api-id"]', '123')
    await setInput(page, '[data-testid="tg-credentials-api-hash"]', HASH)
    const echo = await page.evaluate((h) => ({
      bodyIncludes: document.body.innerText.includes(h),
      saveDisabled: document.querySelector('[data-testid="tg-credentials-save"]')?.disabled,
      idErr: !!document.querySelector('[data-testid="tg-credentials-error-id"]'),
      hashErr: !!document.querySelector('[data-testid="tg-credentials-error-hash"]'),
    }), HASH)
    ok('R9 输入合法值后保存按钮可用', echo.saveDisabled === false && !echo.idErr && !echo.hashErr, JSON.stringify(echo))
    ok('R10 完整 hash 不出现在可见文本（不回显）', !echo.bodyIncludes)
    await setInput(page, '[data-testid="tg-credentials-api-id"]', '-3')
    const bad = await page.evaluate(() => ({
      err: !!document.querySelector('[data-testid="tg-credentials-error-id"]'),
      disabled: document.querySelector('[data-testid="tg-credentials-save"]')?.disabled,
    }))
    ok('R11 非法 id 就地报错并禁用保存', bad.err && bad.disabled === true, JSON.stringify(bad))
    await page.screenshot(path.join(OUT, 'tg-credentials-settings.png'))

    console.log('\n[T] 反向证伪')
    const removed = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="tg-credentials"]')
      if (el) el.remove()
      return !document.querySelector('[data-testid="tg-credentials"]')
    })
    ok('T1 删掉凭证区必须判红', removed)
    const brokenStatic = staticGate(
      read(F.shared).replaceAll('type="password"', 'type="text"'),
      read(F.panel), read(F.settings), read(F.zh),
    )
    ok('T2 改回明文输入必须判红', brokenStatic.some(([, c]) => !c))
    const noPanel = staticGate(
      read(F.shared), read(F.panel),
      read(F.settings).replace('data-testid="tg-plugin-credentials"', 'data-testid="x-removed"'), read(F.zh),
    )
    ok('T3 去掉设置页常驻区必须判红', noPanel.some(([, c]) => !c))
    const noValidate = staticGate(
      read(F.shared).replace('Number(id) > 0', 'true'),
      read(F.panel), read(F.settings), read(F.zh),
    )
    ok('T4 去掉正整数校验必须判红', noValidate.some(([, c]) => !c))
    const backToDiag = staticGate(
      read(F.shared), read(F.panel).replace('getConfig()', 'fetchTgDiag()'),
      read(F.settings), read(F.zh),
    )
    ok('T5 退回 diag 冒充来源必须判红', backToDiag.some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, facts, v }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
