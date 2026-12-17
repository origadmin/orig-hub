#!/usr/bin/env node
'use strict'
/**
 * BUG-1386 续（C4）：模板路径里未解析的上下文占位符（如 `{chatId}`）不得原样发给插件。
 *
 * 根因：用户从侧栏直接打开「频道内容」tab 时没有下钻上下文，`messages.json` 的
 * `dataSource.path` 里 `{chatId}` 未被替换 → 请求 `messages?chatId={chatId}` →
 * 插件回 422 → 宿主 TemplateRenderer 把任何 422 都当成「该插件尚未完成必要配置」。
 * 缺上下文是宿主状态，不是插件配置缺失；宿主通用防御：未解析占位符不发请求。
 *
 * 判据：
 *   S1 load() 在 pluginRequest 前检测未解析 `{...}` 占位符并短路
 *   S2 短路时清 errorStatus（不落 422 分支）且不发请求
 *   S3 needsConfig 的 errorStatus===422 判据保留（BUG-1097/1098/1099 不回归）
 *   R0 用户裁定后续：「频道内容」不再作为裸 tab 暴露（下钻页只从入口进）
 *   R1 真栈从入口下钻不发含未解析占位符的请求
 *   R2 真栈不出现「尚未完成必要配置」
 *   R3 真栈下钻后正常渲染频道内容（C4 守卫保留为通用防御）
 *
 * --self-test 用内置 fixture 验证 S1 判据自身能反向判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const RENDERER = path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}

// 判据函数：对源码模式判定，不依赖当前实现是否已修（fixture 可独立自测）。
function guardOk(src) {
  return /const\s+unresolved\s*=\s*path\.match/.test(src)
    && /if\s*\(\s*unresolved\s*&&\s*unresolved\.length\s*>\s*0\s*\)/.test(src)
    && /setErrorStatus\(undefined\)/.test(src)
}
function needsConfigPreserved(src) {
  return /errorStatus === 422/.test(src) && /plugin-config-cta/.test(src)
}

const FIX_GOOD = `
const path = dataPath.replace(/\\{page\\}/g, String(targetPage))
const unresolved = path.match(/\\{[A-Za-z_][A-Za-z0-9_]*\\}/g)
if (unresolved && unresolved.length > 0) {
  setError('请先从「浏览」页选择频道')
  setErrorStatus(undefined)
  setData(null)
  setLoading(false)
  return
}
setLoading(true)
const body = await pluginRequest(pluginId, path)
`
const FIX_BAD = FIX_GOOD.replace(/const unresolved[\s\S]*?\n\}\n/, '')

function selfTest() {
  check('T1 fixture 好实现通过守卫判据', guardOk(FIX_GOOD))
  check('T2 fixture 去掉守卫必红（反向证伪）', !guardOk(FIX_BAD))
  check('T3 守卫判据不把 needsConfig 保留判定混进来', guardOk(FIX_GOOD) && !guardOk('setError("x")'))
  console.log(`\nBUG-1386 placeholder self-test: ${pass}/${pass + fail}`)
  return fail === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    const badReq = []
    await page.conn.send('Fetch.enable', {
      patterns: [{ urlPattern: '*api/plugin/*', requestStage: 'Response' }],
    }, { sessionId: page.sessionId })
    page.conn.on('Fetch.requestPaused', async (p) => {
      if (p.sessionId && p.sessionId !== page.sessionId) return
      try {
        const u = String(p.request?.url || '')
        const code = p.responseStatusCode || 0
        if (/%7B|\{chatId\}/i.test(u) || (code === 422 && /\/messages\?/.test(u))) {
          badReq.push(`${code} ${u.replace(APP_URL.replace(/\/$/, ''), '')}`)
        }
        await page.conn.send('Fetch.continueRequest', { requestId: p.requestId }, { sessionId: page.sessionId })
      } catch { /* ignore */ }
    })
    await page.goto(APP_URL, { waitForReady: true })
    await sleep(1500)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    await sleep(400)
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    await sleep(1800)
    // 用户裁定：下钻页不暴露裸 tab，入口是频道树顶部的「打开内容页」。
    const tabGone = await page.evaluate(() => !document.querySelector('[data-testid="plugin-page-tab-messages"]'))
    check('R0 「频道内容」不再作为裸 tab 暴露', tabGone)
    await page.evaluate(() => {
      const n = document.querySelector('[data-testid^="plugin-tree-node-"]')
      if (n) n.click()
    })
    await sleep(1400)
    await page.click('[data-testid="plugin-action-open-messages"]')
    await sleep(1800)
    const ui = await page.evaluate(() => {
      const errBox = document.querySelector('[data-testid="plugin-error"]')
      const text = errBox ? (errBox.textContent || '').trim() : document.body.innerText
      return {
        text: text.slice(0, 120),
        needsConfig: text.includes('尚未完成必要配置'),
        card: document.querySelectorAll('[data-testid="plugin-card"]').length,
        blocked: text.includes('请先从「浏览」页选择频道'),
      }
    })
    check('R1 无未解析占位符 / 参数类 422 请求', badReq.length === 0, JSON.stringify(badReq))
    check('R2 不出现「尚未完成必要配置」', !ui.needsConfig)
    check('R3 下钻后频道内容正常渲染', ui.card > 0 && !ui.blocked, JSON.stringify(ui))
  } finally {
    if (browser) await browser.close()
  }
}

async function main() {
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1)
  }
  const src = fs.readFileSync(RENDERER, 'utf8')
  check('S1 未解析占位符守卫在 pluginRequest 前', guardOk(src)
    && src.indexOf('if (unresolved') < src.indexOf('pluginRequest<unknown>(pluginId, path)'))
  check('S2 短路时清 errorStatus 且不发请求', /setErrorStatus\(undefined\)[\s\S]{0,120}return/.test(src))
  check('S3 needsConfig 422 判据保留（旧 BUG 不回归）', needsConfigPreserved(src))
  await runtime()
  console.log(`\nBUG-1386 placeholder: ${pass}/${pass + fail}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('ERR', e.message); process.exit(1) })
