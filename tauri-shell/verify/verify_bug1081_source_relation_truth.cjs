#!/usr/bin/env node
/**
 * BUG-1081 验收（判据按 BUG-1187 / R8 更新）：来源区不得陈述未发生的合并动作。
 *
 * 原判据要求「relation 三态标题必须按 hash 证据渲染」，但用户 2026-11-26 裁定
 * 「标题根本不需要、卡片之间不要突兀插入内容」（BUG-1187 / R8）——
 * relation 标题已整体删除。本脚本保留 BUG-1081 的**真实内核**：
 * 不出现「重复内容已并入来源」这类陈述未发生动作的假提示。
 *
 * 静态判据：
 *   S1 源码无 episode-source-relation 标题 testid（R8：标题不需要）
 *   S2 无 duplicateMerged 假提示（BUG-1081 内核：不陈述未发生的合并）
 *   S3 无 sourceRelation 三态渲染残留（死代码已清）
 * 真机判据：
 *   R0 真栈可读剧集列表
 *   R1 页面不出现「重复内容已并入来源」假提示
 *   R2 页面无 episode-source-relation 元素（R8）
 *   R3 无页面/控制台错误
 * 反向证伪（--teeth）：装回 duplicateMerged 假提示标题 ⇒ S1/S2 判红。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src', 'components', 'media', 'SeriesDetail.tsx')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const read = (p) => fs.readFileSync(p, 'utf8')
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

function staticChecks(src) {
  ok('S1 R8: 源码无 episode-source-relation 标题',
    !src.includes('data-testid="episode-source-relation"'))
  // 只看会实际渲染的 t(...) 调用，不把历史说明注释里的「已并入」算作回归。
  ok('S2 BUG-1081 内核: 无 duplicateMerged 假提示渲染',
    !/t\(['"]media\.series\.duplicateMerged['"]\)/.test(src) &&
    !/t\([^)]*已并入/.test(src))
  ok('S3 sourceRelation 三态渲染死代码已清',
    !/function sourceRelation\(/.test(src))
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

    const probe = await page.evaluate(() => {
      const rel = document.querySelector('[data-testid="episode-source-relation"]')
      const allText = document.body.innerText || ''
      return { relationPresent: !!rel, fakeMerge: allText.includes('重复内容已并入来源') }
    })
    ok('R1 页面不出现「重复内容已并入来源」假提示', probe.fakeMerge === false, JSON.stringify(probe))
    ok('R2 页面无 episode-source-relation 元素（R8）', probe.relationPresent === false, JSON.stringify(probe))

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

function teeth(src) {
  const before = fails.length
  // 装回旧假提示：无条件挂「重复内容已并入来源」
  const mutated = src + `\n<p data-testid="episode-source-relation">{t('media.series.duplicateMerged')}</p>\n`
  staticChecks(mutated)
  const red = fails.length > before
  console.log(`  TEETH 装回 duplicateMerged 假提示 ⇒ ${red ? '判红(OK)' : '未判红(BAD)'}`)
  return red
}

async function main() {
  const src = read(SRC)
  console.log('[S] 静态判据')
  staticChecks(src)
  if (process.argv.includes('--teeth')) {
    const t = teeth(src)
    console.log(`\nRESULT teeth=${t ? 'OK' : 'FAIL'}`)
    process.exit(t ? 0 : 1)
  }
  console.log('\n[C] 真栈判据')
  await runtime()
  console.log(`\nRESULT ${pass} passed, ${fails.length} failed`)
  process.exit(fails.length === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
