#!/usr/bin/env node
/**
 * BUG-1081 验收：来源关系提示必须按 hash 证据三态渲染，不再无条件声称「已并入」。
 * 静态判据 + 真栈 CDP + 反向变异 teeth。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src', 'components', 'media', 'SeriesDetail.tsx')
const ZH = path.join(ROOT, 'src', 'i18n', 'locales', 'zh-CN.json')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const read = (p) => fs.readFileSync(p, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function relationBlock(src) {
  const i = src.indexOf('data-testid="episode-source-relation"')
  if (i < 0) return ''
  return src.slice(Math.max(0, i - 700), i + 400)
}

function staticChecks(s) {
  const block = relationBlock(s.src)
  ok('S1 提示按 relation!==null 条件渲染', /relation !== null \? \(/.test(block), block.slice(0, 120))
  ok('S2 三态：same 用 relationSame', /relation === 'same'[\s\S]{0,120}relationSame/.test(block))
  ok('S3 三态：diff 用 relationDiff', /relationDiff/.test(block))
  ok('S4 无条件 duplicateMerged 已移除', !/duplicateMerged/.test(block), block.slice(-200))
  ok('S5 same 计数 = cur+altSources', /n: 1 \+ altSources\.length/.test(block))
  ok('S6 i18n 保留 relationSame 且 duplicateMerged 不再被引用',
    /"media.source.relationSame"/.test(s.zh) && !/t\('media\.series\.duplicateMerged'\)/.test(s.src))
  return fails.length === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 1800 })

    const sample = await page.evaluate(async () => {
      // BUG-805：媒体库端点在 orig-daemon 19786，不在 orig-tg。
      const r = await fetch('http://127.0.0.1:19786/api/media/series?page=1&page_size=20')
      if (!r.ok) return { status: r.status }
      const j = await r.json()
      const items = Array.isArray(j) ? j : (j.items || [])
      return { status: r.status, n: items.length }
    })
    ok('R0 真栈可读剧集列表（详情页数据源）', sample.status === 200 && sample.n > 0, JSON.stringify(sample))

    // 真栈 UI：渲染后的 relation 段落若存在，文本必须是「同一内容 N 个来源」或「不同内容」，
    // 绝不能出现旧的「重复内容已并入来源」。
    const probe = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-source-relation"]')
      return { present: !!el, text: el?.textContent?.trim() || '' }
    })
    ok('R1 页面不出现「重复内容已并入来源」假提示',
      !probe.present || !probe.text.includes('已并入'), JSON.stringify(probe))
    ok('R2 relation 文本仅限三态白名单',
      !probe.present || /同一内容 \d+ 个来源|不同内容|Same content|Different content/.test(probe.text),
      JSON.stringify(probe))

    const errs = [
      ...(await page.consoleErrors()).filter((e) => !/favicon\.ico|DevTools|cannot be a descendant|cannot contain a nested|api\/tg\/avatar/i.test(String(e))),
      ...(await page.pageErrors()),
    ]
    ok('R3 无页面/控制台错误', errs.length === 0, errs.slice(0, 2).join(' | '))
  } catch (e) {
    ok('R-EXC 真栈执行未抛异常', false, e && e.message ? e.message : String(e))
  } finally {
    if (browser) await browser.close()
  }
}

function teeth(s) {
  const old = `                {relation !== null ? (`
  const mutated = {
    ...s,
    src: s.src.replace(old, `                <p className="text-[10px] text-muted" data-testid="episode-source-relation">{t('media.series.duplicateMerged')}</p>\n                {false ? (`),
  }
  const before = fails.length
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 退回无条件假提示 ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return red
}

async function main() {
  const s = { src: read(SRC), zh: read(ZH) }
  console.log('[S] 静态判据')
  const staticOk = staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const t = teeth(s)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(staticOk && fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
