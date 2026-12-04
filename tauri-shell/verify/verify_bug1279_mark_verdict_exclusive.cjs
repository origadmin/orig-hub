#!/usr/bin/env node
'use strict'
/**
 * BUG-1279 / WM12 判据：verdict 三态（内置）与自定义标记**互斥**。
 *
 * 用户 2026-12-04「无法正确显示自定义标记,无法和内置排他」+ 确认「内置=原厂/脏/清除三态」。
 * 推翻规格原「正交可共存」：勾任一自定义标记 ⇒ verdict=UNKNOWN(0)；
 * 点任一 verdict 三态 ⇒ 清空本条所有自定义标记。两类仍走各自真源字段。
 *
 * 静态：
 *   S1 markVerdict 写 verdict 成功后清 marks（setItemMarks(itemId, [])）
 *   S2 toggleMark 从 0→≥1 勾第一个时清 verdict（patchMediaItem UNKNOWN）
 *   S3 addMark 新建自动勾选同语义清 verdict
 *   S4 取消到 0 不动 verdict（无恢复原判定的写）
 *   S5 两类仍各走 patchMediaItem / setItemMarks（不合并成 tag）
 *   S6 来源行常驻摘要：浮层关闭且已挂标记时显示标记名（WM12 第一症状）
 *   S7 按钮 textContent 恒为「功能标记」，标记名只在摘要/列表，不污染按钮
 *   牙齿：
 *   T1 删 markVerdict 的清 marks 必红
 *   T2 删 toggleMark 的清 verdict 必红
 *   T3 删 addMark 的清 verdict 必红
 *   T4 删常驻摘要必红
 *   T5 把标记名拼进按钮 textContent 必红
 *
 * 真栈（--live）：
 *   R1 勾自定义标记 ⇒ 读回 verdict=0
 *   R2 点「标脏」⇒ 读回 marks=[]
 *   R3 浮层列表正确显示自定义标记名（用户第一症状）
 *   R4 关浮层后来源行常驻摘要显示同一标记名
 *   R5 点标脏后摘要消失（互斥后两类不同屏残留）
 *
 * 用法：node verify_bug1279_mark_verdict_exclusive.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const REPO = path.resolve(__dirname, '../..')
const SRC = fs.readFileSync(
  path.join(REPO, 'tauri-shell/src/components/media/SourceFunctionMarks.tsx'),
  'utf8',
)
const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? `  ${info}` : ''}`)
  ok ? pass++ : fail++
}

/** 取函数体到下一个顶层 }。 */
function body(sig) {
  const i = code.indexOf(sig)
  if (i < 0) return ''
  const open = code.indexOf('{', i)
  let d = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '{') d++
    else if (code[j] === '}') {
      d--
      if (d === 0) return code.slice(open, j + 1)
    }
  }
  return code.slice(open)
}

const verdictFn = body('const markVerdict = useCallback(')
const toggleFn = body('const toggleMark = useCallback(')
const addFn = body('const addMark = useCallback(')

const s1 = (c) => /setItemMarks\(itemId, \[\]\)/.test(bodyFrom(c, 'const markVerdict = useCallback('))
const s2 = (c) =>
  /prev\.length === 0 && next\.length > 0/.test(bodyFrom(c, 'const toggleMark = useCallback(')) &&
  /patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/.test(
    bodyFrom(c, 'const toggleMark = useCallback('),
  )
const s3 = (c) =>
  /picked\.length === 0 && next\.length > 0/.test(bodyFrom(c, 'const addMark = useCallback(')) &&
  /patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/.test(
    bodyFrom(c, 'const addMark = useCallback('),
  )
const s4 = (c) => {
  const t = bodyFrom(c, 'const toggleMark = useCallback(')
  // 取消到 0 时不得有「恢复原 verdict」的写：UNKNOWN 只出现在 0→≥1 分支里
  const unknownIdx = t.indexOf('WATERMARK_VERDICT_UNKNOWN')
  const guardIdx = t.indexOf('next.length > 0')
  return unknownIdx < 0 || (guardIdx >= 0 && unknownIdx > guardIdx)
}
const s5 = (c) =>
  /patchMediaItem/.test(c) && /setItemMarks/.test(c) && !/setItemTags|listTags/.test(c)

/** 按钮自身不含 pickedMarks——防止标记名被拼进 textContent 破坏旧判据与几何。 */
function triggerButton(c) {
  const i = c.indexOf('data-testid={base}')
  if (i < 0) return ''
  const j = c.indexOf('</button>', i)
  return c.slice(i, j < 0 ? c.length : j)
}
const s6 = (c) =>
  /!open && pickedMarks\.length > 0/.test(c) &&
  /data-testid=\{tid\('mark-picked-inline'\)\}/.test(c) &&
  /pickedMarks\.map\(\(m\) => m\.name\)\.join/.test(c)
const s7 = (c) => {
  const b = triggerButton(c)
  return /\{t\('media\.watermark\.functionMarks'\)\}/.test(b) && !/pickedMarks/.test(b)
}

function bodyFrom(c, sig) {
  const i = c.indexOf(sig)
  if (i < 0) return ''
  const open = c.indexOf('{', i)
  let d = 0
  for (let j = open; j < c.length; j++) {
    if (c[j] === '{') d++
    else if (c[j] === '}') {
      d--
      if (d === 0) return c.slice(open, j + 1)
    }
  }
  return c.slice(open)
}

check('S1 markVerdict 成功后清 marks', s1(code))
check('S2 toggleMark 0→≥1 清 verdict', s2(code))
check('S3 addMark 新建勾选清 verdict', s3(code))
check('S4 取消到 0 不恢复旧 verdict', s4(code))
check('S5 两类各走真源、不碰 tag', s5(code))
check('S6 来源行常驻摘要显示已挂标记名', s6(code))
check('S7 入口按钮 textContent 恒为功能标记', s7(code))

if (process.argv.includes('--teeth')) {
  check(
    'T1 删 markVerdict 清 marks 必红',
    s1(code.replace(/await setItemMarks\(itemId, \[\]\)\n\s*setPicked\(\[\]\)/, '')) === false,
  )
  check(
    'T2 删 toggleMark 清 verdict 必红',
    s2(code.replace(/await patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/g, '')) ===
      false,
  )
  check(
    'T3 删 addMark 清 verdict 必红',
    s3(code.replace(/await patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/g, '')) ===
      false,
  )
  check(
    'T4 删来源行常驻摘要必红',
    s6(code.replace(/\{!open && pickedMarks\.length > 0 \? \([\s\S]*?\) : null\}/, '')) === false,
  )
  check(
    'T5 标记名拼进按钮必红',
    s7(code.replace("{t('media.watermark.functionMarks')}", "{t('media.watermark.functionMarks') + pickedMarks}")) ===
      false,
  )
}

// ---- 真栈 ----
const API = process.env.BUG1279_API || 'http://127.0.0.1:19786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES = Number(process.env.BUG1279_SERIES || 956)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function jget(p) {
  const r = await fetch(API + p)
  if (!r.ok) throw new Error(`GET ${p} -> ${r.status}`)
  return r.json()
}

async function jreq(p, method, body) {
  const r = await fetch(API + p, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}`)
  return r.json()
}

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const series = await jget(`/api/media/series/${SERIES}`)
  const itemId = series.episodes.find((e) => e.itemId)?.itemId
  if (!itemId) throw new Error('series has no itemId')
  // 保存初始态，结束后恢复，不污染用户数据
  const before = await jget(`/api/media/items/${itemId}`)
  const beforeMarks = await jget(`/api/media/items/${itemId}/marks`)
  // 判据自带一次性标记，不依赖用户库里恰好已有标记项；结束自清。
  const testName = `bug1279-check-${Date.now()}`
  const created = await jreq('/api/media/marks', 'POST', { name: testName })
  const targetMarkId = created.id
  const targetName = testName

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    const waitListLoaded = async () => {
      for (let i = 0; i < 80; i += 1) {
        const loading = await page.evaluate(
          () => document.querySelector('[data-testid="episode-source-mark-list"]')?.getAttribute('data-loading'),
        )
        if (loading === '0') return
        await sleep(150)
      }
    }
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break
      await sleep(150)
    }
    await page.evaluate((s) => window.__origPanel.openSeries(s), SERIES)
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-toggle"]')))
        break
      await sleep(150)
    }
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-function-marks"]')))
        break
      await sleep(150)
    }
    await page.evaluate(() =>
      document.querySelector('[data-testid="episode-source-function-marks"]')?.scrollIntoView({ block: 'center' }),
    )
    await sleep(300)
    await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
    for (let i = 0; i < 80; i++) {
      if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-mark-float"]'))) break
      await sleep(150)
    }

    // R3 列表显示已有自定义标记（用户第一症状）；等只读列表回填完再断言。
    await waitListLoaded()
    const markRows = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="episode-source-mark-item-"]')].map((e) => ({
        id: e.getAttribute('data-mark-id'),
        name: (e.querySelector('span')?.textContent || e.textContent || '').trim(),
      })),
    )
    const targetRow = markRows.find((r) => Number(r.id) === Number(targetMarkId))
    check(
      'R3 浮层列表正确显示自定义标记',
      !!targetRow && targetRow.name === targetName,
      JSON.stringify({ targetMarkId, targetName, markRows }),
    )

    if (targetRow) {
      const markId = Number(targetMarkId)
      // 先确保 verdict 非 0（点标脏），再勾自定义标记看是否清为 0
      await page.evaluate(() =>
        document.querySelector('[data-testid="episode-source-verdict-dirty"]')?.click(),
      )
      await sleep(600)
      // 重新打开浮层（点 verdict 会关）
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
      await waitListLoaded()
      await page.evaluate(
        (id) => document.querySelector(`[data-testid="episode-source-mark-item-${id}"]`)?.click(),
        markId,
      )
      await sleep(700)
      const afterMark = await jget(`/api/media/items/${itemId}`)
      check('R1 勾自定义标记 ⇒ verdict=0', afterMark.watermarkVerdict === 0, `verdict=${afterMark.watermarkVerdict}`)

      // R4：关掉浮层后，来源行常驻摘要必须显示同一个标记（用户第一症状的常驻面）。
      await page.evaluate(() =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      )
      await sleep(300)
      const inline = await page.evaluate(() => {
        const e = document.querySelector('[data-testid="episode-source-mark-picked-inline"]')
        return e ? { text: e.textContent.trim(), ids: e.getAttribute('data-mark-ids') || '' } : null
      })
      check(
        'R4 关浮层后来源行常驻显示自定义标记',
        !!inline && inline.ids.split(',').includes(String(markId)) && inline.text.includes(targetName),
        JSON.stringify({ markId, inline }),
      )

      // 再点标脏，看自定义标记是否被清空、摘要是否随互斥消失。
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-function-marks"]')?.click())
      await sleep(400)
      await page.evaluate(() =>
        document.querySelector('[data-testid="episode-source-verdict-dirty"]')?.click(),
      )
      await sleep(700)
      const afterVerdict = await jget(`/api/media/items/${itemId}/marks`)
      check('R2 点标脏 ⇒ marks=[]', (afterVerdict.markIds || []).length === 0, JSON.stringify(afterVerdict))
      const inlineAfter = await page.evaluate(
        () => !!document.querySelector('[data-testid="episode-source-mark-picked-inline"]'),
      )
      check('R5 点标脏后来源行摘要消失', inlineAfter === false)
    }
  } finally {
    await browser.close()
    // 恢复初始 verdict 与 marks，不污染用户数据
    try {
      await fetch(`${API}/api/media/items/${itemId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ watermarkVerdict: before.watermarkVerdict ?? 0 }),
      })
      await fetch(`${API}/api/media/items/${itemId}/marks`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ markIds: beforeMarks.markIds || [] }),
      })
      await fetch(`${API}/api/media/marks/${targetMarkId}`, { method: 'DELETE' })
    } catch {}
  }
}

;(async () => {
  if (process.argv.includes('--live')) {
    try {
      await live()
    } catch (e) {
      fail++
      console.error('FAIL live error', e)
    }
  }
  console.log(`\n${pass} PASS / ${fail} FAIL`)
  process.exitCode = fail ? 1 : 0
})()
