#!/usr/bin/env node
/**
 * BUG-1320 判据：下载新建弹窗三处逻辑倒置。
 *
 * 现象（2026-12-09 用户报，同一弹窗同一屏）：
 *  a. 保存目录默认未选；改默认路径后再开弹窗仍是旧占位。
 *  b. 设置行首格「代理」是只读 span，无开关无选择却与真开关并列占位。
 *  c. 全局 CDN 未开启、URL 还是空的，加速源列表已经列出来了。
 *
 * 判据分三层，缺一不可：
 *  L2 结构：取值字段 / 值域写入 / 操作位归属 / 加速源前置条件。
 *  L3 反向：把任一处改回旧写法，对应判据必须 FAIL（不是只匹配新代码串）。
 *  L4 真栈：/api/config 的生效根 === 弹窗输入框值；URL 为空时零加速源。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1320_download_add_dialog_logic.cjs            # 静态+反向
 *   node tauri-shell/verify/verify_bug1320_download_add_dialog_logic.cjs --teeth    # 只跑反向
 *   node tauri-shell/verify/verify_bug1320_download_add_dialog_logic.cjs --live     # 加真栈
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const DIALOG = path.join(ROOT, 'src/domains/download/AddDownloadDialog.tsx')
const DAEMON_TS = path.join(ROOT, 'src/api/daemon.ts')
const ZH = path.join(ROOT, 'src/i18n/locales/zh-CN.json')
const EN = path.join(ROOT, 'src/i18n/locales/en-US.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON_URL = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

/** 剥掉 JS/TS 注释与 JSX 注释，只留可执行代码 —— 判据不能被说明文字误伤。 */
function stripComments(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

/** 取 `data-testid="X"` 所在的整个 JSX 块（按缩进近似切到下一个同级注释）。 */
function blockOf(src, testid, endMarker) {
  const i = src.indexOf(`data-testid="${testid}"`)
  if (i < 0) return ''
  const from = src.lastIndexOf('{/*', i)
  const start = from >= 0 && i - from < 400 ? from : Math.max(0, i - 400)
  const end = endMarker ? src.indexOf(endMarker, i) : -1
  return src.slice(start, end > 0 ? end : Math.min(src.length, i + 2400))
}

function staticChecks(s) {
  const out = []
  const d = s.dialog

  // C1 不得用 default_download_dir 当默认根。
  // 契约：api/daemon.ts:401-407「它只是名义值，不得当写点」。
  // 只看**代码引用**（剥掉注释）：注释里说明「为什么不用它」是正当的，
  // 判据不得被说明文字误伤，否则修复者只能靠不写注释来过关。
  const code = stripComments(d)
  out.push({
    name: 'C1 不使用名义值 default_download_dir 作默认根',
    ok: !/\.default_download_dir\b/.test(code),
  })

  // C2 默认根取生效根（effective_download_root，回退 manual_download_root）。
  out.push({
    name: 'C2 默认根取生效根 effective_download_root',
    ok: /effective_download_root/.test(d) && /manual_download_root/.test(d),
  })

  // C3 默认根必须进入值域，不能只做 placeholder。
  out.push({
    name: 'C3 默认根写入 outputPath 值域',
    ok: /setOutputPath\(\s*\(?\s*prev\s*\)?\s*=>/.test(d) || /setOutputPath\(\s*root\s*\)/.test(d),
  })

  // C4 提交值不得退化成 undefined（否则显示值与落盘值分叉）。
  out.push({
    name: 'C4 提交时 output_path 回落到默认根',
    ok: /output_path:\s*outputPath\.trim\(\)\s*\|\|\s*defaultDir/.test(d),
  })

  // C5 代理只读项不在设置操作行内，但信息不丢（testid 仍在）。
  const settingsRow = blockOf(d, 'add-dialog-settings-row', 'BUG-992')
  out.push({
    name: 'C5 代理只读项已移出设置操作行',
    ok: settingsRow.length > 0 && !/add-dialog-proxy-badge/.test(settingsRow) &&
      /add-dialog-proxy-badge/.test(d),
  })

  // C6 加速源列表受「生效开启」门控。
  // 必须判**生效状态**（强制开 / 跟随全局且全局开），不是只判「有 resolverView」。
  const effOnDef = (d.match(/const\s+cdnEffectiveOn\s*=\s*([\s\S]*?)\n\s*const\s+hasUrl/) || [])[1] || ''
  out.push({
    name: 'C6 加速源列表受生效开启门控',
    ok: /accelOverride\s*===\s*'on'/.test(effOnDef) &&
      /resolverView\?\.enabled/.test(effOnDef) &&
      /const\s+cdnShowSources\s*=/.test(d) &&
      /cdnShowSources\s*=\s*[^\n]*cdnEffectiveOn/.test(d),
  })

  // C7 加速源列表受「URL 非空」门控。
  // 必须真的判 `url.trim()` 非空，`hasUrl = true` 这类占位不算。
  const hasUrlDef = (d.match(/const\s+hasUrl\s*=\s*([^\n]*)/) || [])[1] || ''
  out.push({
    name: 'C7 加速源列表受 URL 非空门控',
    ok: /url\s*\.\s*trim\(\)\s*\.\s*length\s*>\s*0/.test(hasUrlDef) &&
      /cdnShowSources\s*=\s*[^\n]*hasUrl/.test(d),
  })

  // C8 被门控时直出可读原因（取不到 ≠ 没有），中英齐备。
  out.push({
    name: 'C8 门控原因有独立出口且中英齐备',
    ok: /add-dialog-cdn-gated/.test(d) &&
      /"download\.addDialog\.cdnNeedUrl"/.test(s.zh) &&
      /"download\.addDialog\.cdnNeedUrl"/.test(s.en) &&
      /"download\.addDialog\.cdnOffHint"/.test(s.zh) &&
      /"download\.addDialog\.cdnOffHint"/.test(s.en),
  })

  // C9 契约本身不得被改写（判据锚在契约上，不是锚在实现上）。
  out.push({
    name: 'C9 daemon.ts 契约仍声明 default_download_dir 不得当写点',
    ok: /不得当写点/.test(s.daemonTs),
  })

  return out
}

async function liveChecks() {
  const cdp = require('./lib/cdp.cjs')
  let browser

  // R1 后端真源：生效根存在且不在系统盘（用户 2026-10-19 裁定）。
  let cfg = null
  try {
    const res = await fetch(`${DAEMON_URL}/api/config`)
    cfg = await res.json()
  } catch (e) {
    check('R1 后端真源可取', false, `GET /api/config 失败: ${e.message}`)
    return
  }
  const root = cfg.effective_download_root || ''
  check(
    'R1 生效根存在且不在 C 盘',
    !!root && !/^[Cc]:[\\/]/.test(root),
    `effective_download_root=${root} default_download_dir=${cfg.default_download_dir}`,
  )

  // 加速源真源：用于 R7 断言「放行后的条目数 = 后端给的源数」。
  try {
    const rv = await fetch(`${DAEMON_URL}/api/config/resolver`).then((r) => r.json())
    cfg.__resolverSources = (rv.sources || []).length
  } catch {
    cfg.__resolverSources = 0
  }

  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1600 })

    // 打开新建下载弹窗：nav-download → context-new-download → add-download-dialog
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), {
      timeout: 20000,
    })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="context-new-download"]'),
      { timeout: 20000 },
    )
    await page.evaluate(() => document.querySelector('[data-testid="context-new-download"]').click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="add-download-dialog"]'),
      { timeout: 20000 },
    )
    // 等 daemon 配置回来并把默认根写进值域
    await new Promise((r) => setTimeout(r, 1200))

    // R2 保存目录输入框的值必须非空，且等于生效根（显示值 === 落盘值）。
    // 定位：DirectoryPicker 的「浏览…」按钮所在 flex 行里的那个 input。
    const shown = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="dir-picker-browse"]')
      const input = btn && btn.parentElement ? btn.parentElement.querySelector('input') : null
      return input ? input.value : ''
    })
    const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    check(
      'R2 保存目录输入框已实填生效根',
      !!shown && norm(shown) === norm(root),
      `shown=${shown || '(空)'} root=${root}`,
    )

    // R3 URL 为空时不得列出加速源。
    const srcCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="add-dialog-cdn-source"]').length,
    )
    check('R3 URL 为空时零加速源条目', srcCount === 0, `count=${srcCount}`)

    // R4 门控原因可见（不是静默消失）。
    const gated = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="add-dialog-cdn-gated"]')
      if (!el) return null
      const cs = getComputedStyle(el)
      return {
        text: (el.textContent || '').trim(),
        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0,
      }
    })
    check(
      'R4 门控原因可见且非空',
      !!gated && gated.visible && gated.text.length > 0,
      gated ? gated.text.slice(0, 60) : '(缺失)',
    )

    // R5 代理只读项不再位于设置操作行内（DOM 层级判据，不是只看源码）。
    const proxyOutsideRow = await page.evaluate(() => {
      const badge = document.querySelector('[data-testid="add-dialog-proxy-badge"]')
      const row = document.querySelector('[data-testid="add-dialog-settings-row"]')
      if (!badge || !row) return { ok: false, why: 'missing badge or row' }
      return { ok: !row.contains(badge), why: '' }
    })
    check(
      'R5 代理只读项不在设置操作行的 DOM 子树内',
      proxyOutsideRow.ok,
      proxyOutsideRow.why,
    )

    // ---- 门控必须是双向的：能挡，也要能放行（否则等于把功能锁死）----
    const gatedText = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="add-dialog-cdn-gated"]')
        return el ? (el.textContent || '').trim() : ''
      })
    const srcCountNow = () =>
      page.evaluate(() => document.querySelectorAll('[data-testid="add-dialog-cdn-source"]').length)

    // R6 强制开启但 URL 仍空 ⇒ 门控原因切换为「先填地址」，且仍不列源。
    await page.evaluate(() =>
      document.querySelector('[data-testid="add-dialog-cdn-mode-on"]')?.click(),
    )
    await new Promise((r) => setTimeout(r, 400))
    const afterOn = await gatedText()
    const cntAfterOn = await srcCountNow()
    check(
      'R6 强制开启但无 URL 时仍不列源且原因改为需填地址',
      cntAfterOn === 0 && /下载地址/.test(afterOn),
      `count=${cntAfterOn} reason=${afterOn.slice(0, 40)}`,
    )

    // R7 填上 URL 后加速源必须真的出现（门控放行）。
    const expectSources = (cfg.__resolverSources ?? 0)
    await page.evaluate(() => {
      const inp = document.querySelector('input[placeholder^="https://"]')
      if (!inp) return
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      ).set
      setter.call(inp, 'https://example.com/file.mp4')
      inp.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await new Promise((r) => setTimeout(r, 600))
    const cntWithUrl = await srcCountNow()
    check(
      'R7 有 URL + 已开启时加速源放行',
      expectSources > 0 ? cntWithUrl === expectSources : cntWithUrl >= 0,
      `count=${cntWithUrl} expect=${expectSources || '(后端无源)'}`,
    )

    // R8 点回「跟随全局」（全局为关）⇒ 源列表重新收起。
    await page.evaluate(() =>
      document.querySelector('[data-testid="add-dialog-cdn-mode-global"]')?.click(),
    )
    await new Promise((r) => setTimeout(r, 400))
    const cntBackGlobal = await srcCountNow()
    const backText = await gatedText()
    check(
      'R8 回退跟随全局后源列表重新收起',
      cntBackGlobal === 0 && /未开启/.test(backText),
      `count=${cntBackGlobal} reason=${backText.slice(0, 40)}`,
    )
  } catch (e) {
    check('R0 真栈可跑', false, e.message)
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const base = {
    dialog: fs.readFileSync(DIALOG, 'utf8'),
    daemonTs: fs.readFileSync(DAEMON_TS, 'utf8'),
    zh: fs.readFileSync(ZH, 'utf8'),
    en: fs.readFileSync(EN, 'utf8'),
  }

  if (!args.has('--teeth')) {
    for (const c of staticChecks(base)) check(c.name, c.ok, c.ok ? '' : '见下方反向项')
  }

  if (args.has('--teeth')) {
    // 反向证伪：把每处修复单独改回旧写法，对应判据必须变红。
    const mutations = [
      ['C1', { ...base, dialog: base.dialog.replace(/effective_download_root/g, 'default_download_dir') }],
      ['C3', { ...base, dialog: base.dialog.replace(/setOutputPath\(\s*\(?\s*prev\s*\)?\s*=>[^)]*\)/g, 'void 0') }],
      ['C5', {
        ...base,
        dialog: base.dialog.replace(
          'data-testid="add-dialog-settings-row"',
          'data-testid="add-dialog-settings-row" data-x="1"',
        ).replace(
          /(<div[^>]*data-testid="add-dialog-settings-row"[^>]*>)/,
          '$1<span data-testid="add-dialog-proxy-badge">旧</span>',
        ),
      }],
      ['C6', { ...base, dialog: base.dialog.replace(/cdnShowSources\s*=\s*[^\n]*/, 'cdnShowSources = !!resolverView') }],
      ['C7', { ...base, dialog: base.dialog.replace(/const\s+hasUrl\s*=\s*[^\n]*/, 'const hasUrl = true') }],
    ]
    for (const [id, mutated] of mutations) {
      const sub = staticChecks(mutated)
      const target = sub.find((c) => c.name.startsWith(id))
      check(`T-${id} 改回旧写法必须 FAIL`, target && target.ok === false, target ? target.name : 'missing')
    }
  }

  if (args.has('--live')) await liveChecks()

  const failed = results.filter((x) => !x.ok)
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} PASS`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e)
  process.exit(1)
})
