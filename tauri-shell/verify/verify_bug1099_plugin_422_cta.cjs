#!/usr/bin/env node
/**
 * BUG-1099：插件 422 必须给出「去配置」引导，不能被折成通用重试文案。
 *
 * 根因：入库动作的错误串会加「入库: 」前缀，旧判据 /^422/ 必然判丢。
 * 修复：HTTP 状态码随 Error 结构化传递，UI 只读 errorStatus===422。
 * 真栈：CDP 注入 list=422 与 ingest=422 两条路径，抓真实 DOM 断言 CTA。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const API = path.join(ROOT, 'src', 'api', 'daemon.ts')
const RENDERER = path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const PLUGIN_ID = 'stream-ingest'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(s) {
  ok('S1 daemon 错误带结构化 status', /\(err as Error & \{ status\?: number \}\)\.status = res\.status/.test(s.api))
  ok('S2 导出 httpStatusOf', /export function httpStatusOf\(/.test(s.api))
  ok('S3 UI 按 errorStatus 判 422', /errorStatus === 422/.test(s.renderer))
  ok('S4 两个错误入口都读结构化状态', (s.renderer.match(/httpStatusOf\(e\)/g) || []).length >= 2)
  ok('S5 不再靠错误串开头正则', !/\^422\\b/.test(s.renderer))
  ok('S6 CTA 与文案仍在', /plugin-config-cta/.test(s.renderer) && /plugin\.error\.needsConfig/.test(s.renderer) && /plugin\.error\.openConfig/.test(s.zh))
  return fails.length === 0
}

function ctaState(page) {
  return page.evaluate(() => {
    const box = document.querySelector('[data-testid="plugin-error"]')
    const cta = document.querySelector('[data-testid="plugin-config-cta"]')
    return {
      error: box ? (box.textContent || '').trim() : null,
      cta: !!cta,
      ctaLabel: cta ? (cta.textContent || '').trim() : null,
    }
  })
}

async function runtime() {
  let browser
  let stop = async () => {}
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    const mode = { value: 'list422' }
    const counts = { list: 0, action: 0, preflight: 0 }
    await page.conn.send('Fetch.enable', {
      patterns: [{ urlPattern: `*api/plugin/${PLUGIN_ID}/*`, requestStage: 'Response' }],
    }, { sessionId: page.sessionId })
    const off = page.conn.on('Fetch.requestPaused', async (p) => {
      if (p.sessionId && p.sessionId !== page.sessionId) return
      try {
        const url = String(p.request.url || '')
        const headers = [
          { name: 'content-type', value: 'application/json' },
          { name: 'access-control-allow-origin', value: '*' },
          { name: 'access-control-allow-headers', value: '*' },
          { name: 'access-control-allow-methods', value: 'GET,POST,OPTIONS' },
        ]
        if (p.request.method === 'OPTIONS') {
          await page.conn.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204, responseHeaders: headers, body: '' }, { sessionId: page.sessionId })
          counts.preflight++
          return
        }
        let code = 200
        let payload = { items: [] }
        if (/\/(list)(\?|$)/.test(url)) {
          counts.list++
          if (mode.value === 'list422') { code = 422; payload = { error: 'baseUrl not configured' } }
          // 动作路径要给表格一行可点数据，否则没有动作按钮，断言会假红。
          else payload = { items: [{ id: 'probe-1100', title: 'probe' }] }
        } else if (/\/(ingest|prepare)(\?|$)/.test(url)) {
          counts.action++
          code = 422
          payload = { error: 'baseUrl not configured' }
        }
        await page.conn.send('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: code,
          responseHeaders: headers,
          body: Buffer.from(JSON.stringify(payload), 'utf8').toString('base64'),
        }, { sessionId: page.sessionId })
      } catch (e) {
        console.error('[bug1099] fulfill failed:', e && e.message)
      }
    })
    stop = async () => {
      off()
      try { await page.conn.send('Fetch.disable', {}, { sessionId: page.sessionId }) } catch (_) {}
    }

    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
    await page.evaluate((id) => document.querySelector(`[data-testid="nav-plugin-${id}"]`)?.click(), PLUGIN_ID)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-config-cta"]'), { timeout: 20000 })
    const s1 = await ctaState(page)
    ok('R1 列表 422 显示去配置 CTA', s1.cta && /配置/.test(s1.ctaLabel || ''), JSON.stringify(s1))
    ok('R2 列表 422 不显示通用重试文案', !/服务返回错误/.test(s1.error || ''), JSON.stringify(s1))
    ok('R3 拦截真实发生（非空跑）', counts.list > 0, JSON.stringify(counts))

    mode.value = 'action422'
    await page.evaluate(() => document.querySelector('[data-testid="plugin-config-cta"]')?.click())
    await sleep(400)
    // 配置页保存按钮会误触发注入，这里直接切回浏览页并点「入库」动作。
    await page.evaluate(() => document.querySelector('[data-testid="plugin-page-tab-main"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-action-ingest"]'), { timeout: 20000 })
    await page.evaluate(() => document.querySelector('[data-testid="plugin-action-ingest"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-config-cta"]'), { timeout: 20000 })
    const s2 = await ctaState(page)
    ok('R4 入库动作 422 仍显示去配置 CTA', s2.cta && /配置/.test(s2.ctaLabel || ''), JSON.stringify(s2))
    ok('R5 入库动作 422 不显示通用重试文案', !/服务返回错误/.test(s2.error || ''), JSON.stringify(s2))
    ok('R6 动作端点拦截真实发生', counts.action > 0, JSON.stringify(counts))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    await stop()
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const mutants = [
    ['去掉结构化 status', { ...s, api: s.api.replace(';(err as Error & { status?: number }).status = res.status', '') }],
    ['去掉 errorStatus 判据', { ...s, renderer: s.renderer.replace('errorStatus === 422', 'false') }],
    ['动作入口不读状态码', { ...s, renderer: s.renderer.replace('setError(`${a.label ?? a.id}: ${e instanceof Error ? e.message : String(e)}`)\n        setErrorStatus(httpStatusOf(e))', 'setError(`${a.label ?? a.id}: ${e instanceof Error ? e.message : String(e)}`)') }],
  ]
  let all = true
  for (const [name, m] of mutants) {
    const before = fails.length
    staticChecks(m)
    const red = fails.length > before
    ok(`TEETH ${name}`, red)
    all = all && red
  }
  return all
}

async function main() {
  const s = { api: read(API), renderer: read(RENDERER), zh: read(ZH) }
  console.log('[S] 静态判据')
  staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
