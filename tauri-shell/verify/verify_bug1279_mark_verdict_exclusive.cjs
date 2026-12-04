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
 *   S2 toggleMark 最终有标记即清 verdict（WM13 推翻 0→≥1 窄判据）
 *   S3 addMark 新建自动勾选同语义清 verdict
 *   S4 取消到 0 不动 verdict（无恢复原判定的写）
 *   S5 两类仍各走 patchMediaItem / setItemMarks（不合并成 tag）
 *   S6 主备来源行 verdict 徽标位挂载 1:1 替换组件（WM14）
 *   S7 按钮 textContent 恒为「功能标记」，标记名不污染按钮
 *   S8 存量冲突（有标记 + verdict 非 0）打开时 repairedRef 自愈一次（WM13）
 *   S9 冲突态点已挂标记＝保留标记并清 verdict，不是取消（WM13）
 *   S10 徽标位名称来自独立标记真源 listMarks + getItemMarks（WM14）
 *   S11 写入后广播 notifyItemMarksChanged 刷新徽标位（WM14）
 *   S12 入口旁 mark-picked-inline 旁路摘要已退役（WM14）
 *   S13 有标记时不再渲染内置 verdict 徽标（WM14）
 *   牙齿：
 *   T1 删 markVerdict 的清 marks 必红
 *   T2 删 toggleMark 的清 verdict 必红
 *   T3 删 addMark 的清 verdict 必红
 *   T4 删常驻摘要必红
 *   T5 把标记名拼进按钮 textContent 必红
 *   T6 删存量冲突自愈必红
 *   T7 删冲突态保留标记分支必红
 *   T8 把徽标位真源换成 media_tag 必红
 *   T9 装回入口旁旁路摘要必红
 *
 * 真栈（--live）：
 *   R1 勾自定义标记 ⇒ 读回 verdict=0
 *   R2 点「标脏」⇒ 读回 marks=[]
 *   R3 浮层列表正确显示自定义标记名（用户第一症状）
 *   R4 关浮层后来源行常驻摘要显示同一标记名
 *   R5 点标脏后摘要消失（互斥后两类不同屏残留）
 *   R6 构造存量冲突 marks=[V] + verdict=1，打开详情 ⇒ 自动归 0、原厂徽标消失、摘要显示 V（用户 NG）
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
const DETAIL = fs.readFileSync(
  path.join(REPO, 'tauri-shell/src/components/media/SeriesDetail.tsx'),
  'utf8',
)
const BADGE = fs.readFileSync(
  path.join(REPO, 'tauri-shell/src/components/media/FunctionMarkBadge.tsx'),
  'utf8',
)
const HOOK = fs.readFileSync(
  path.join(REPO, 'tauri-shell/src/components/media/useItemMarkLabels.ts'),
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
// WM13：判据看最终态，不再只看 0→≥1。存量共存态点已挂标记也必须清 verdict。
const s2 = (c) => {
  const t = bodyFrom(c, 'const toggleMark = useCallback(')
  return (
    /next\.length > 0 && current !== WATERMARK_VERDICT_UNKNOWN/.test(t) &&
    /patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/.test(t)
  )
}
const s3 = (c) => {
  const a = bodyFrom(c, 'const addMark = useCallback(')
  return (
    /next\.length > 0 && current !== WATERMARK_VERDICT_UNKNOWN/.test(a) &&
    /patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/.test(a)
  )
}
const s4 = (c) => {
  const t = bodyFrom(c, 'const toggleMark = useCallback(')
  // 取消到 0 时不得有「恢复原 verdict」的写：PATCH UNKNOWN 必须在 next.length > 0 守卫之后
  const patchIdx = t.indexOf('patchMediaItem(itemId, { watermarkVerdict: WATERMARK_VERDICT_UNKNOWN })')
  const guardIdx = t.indexOf('if (next.length > 0 && current !== WATERMARK_VERDICT_UNKNOWN)')
  return patchIdx < 0 || (guardIdx >= 0 && patchIdx > guardIdx)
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
// WM14：显示位必须是原 verdict 徽标位的 1:1 替换，不是入口旁旁路摘要。
const s6 = (d = DETAIL) =>
  (d.match(/<FunctionMarkBadge/g) || []).length >= 2 &&
  /data-testid=\{props\.testId\}/.test(BADGE) &&
  /data-mark-ids=\{labels\.map/.test(BADGE)
const s7 = (c) => {
  const b = triggerButton(c)
  return /\{t\('media\.watermark\.functionMarks'\)\}/.test(b) && !/pickedMarks/.test(b)
}
/** WM13：打开来源行读到存量冲突（有标记 + verdict 非 0）时自愈一次。 */
const s8 = (c) =>
  /picked\.length === 0 \|\| current === WATERMARK_VERDICT_UNKNOWN/.test(c) &&
  /repairedRef\.current === itemId/.test(c) &&
  /patchMediaItem\(itemId, \{ watermarkVerdict: WATERMARK_VERDICT_UNKNOWN \}\)/.test(c)
/** WM13：冲突态点已挂标记＝保留标记并清 verdict，不是取消。 */
const s9 = (c) =>
  /const legacyConflict = prev\.includes\(markId\) && current !== WATERMARK_VERDICT_UNKNOWN/.test(c) &&
  /legacyConflict\s*\n\s*\? prev/.test(c) &&
  /if \(!picked\.includes\(dup\.id\) \|\| current !== WATERMARK_VERDICT_UNKNOWN\) toggleMark\(dup\.id\)/.test(c)
/** WM14：徽标位名称来自独立标记真源 listMarks + getItemMarks。 */
const s10 = (h = HOOK) =>
  /listMarks\(\)/.test(h) && /getItemMarks\(itemId\)/.test(h) && /cache\.set\(itemId, next\)/.test(h)
/** WM14：写入成功后广播刷新徽标位。 */
const s11 = (c) =>
  /notifyItemMarksChanged/.test(c) &&
  (c.match(/notifyItemMarksChanged\(\)/g) || []).length >= 5
/** WM14：旁路摘要彻底退役。 */
const s12 = (src = SRC, det = DETAIL) => !/mark-picked-inline/.test(src) && !/mark-picked-inline/.test(det)
/** WM14：有标记时不再渲染内置 verdict 徽标；无标记才回落。 */
const s13 = () =>
  BADGE.includes('if (labels.length === 0) return <>{props.verdictBadge}</>') &&
  !/watermarkVerdictBadge/.test(BADGE)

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
check('S2 toggleMark 最终有标记即清 verdict', s2(code))
check('S3 addMark 最终有标记即清 verdict', s3(code))
check('S4 取消到 0 不恢复旧 verdict', s4(code))
check('S5 两类各走真源、不碰 tag', s5(code))
check('S6 主备徽标位挂载 1:1 替换组件', s6())
check('S7 入口按钮 textContent 恒为功能标记', s7(code))
check('S8 存量冲突打开时自愈清 verdict', s8(code))
check('S9 冲突态点已挂标记＝保留并清 verdict', s9(code))
check('S10 徽标位名称来自独立标记真源', s10())
check('S11 写入后广播刷新徽标位', s11(code))
check('S12 旁路摘要已退役', s12())
check('S13 有标记时不再渲染 verdict 徽标', s13())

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
    'T4 删徽标位 1:1 替换组件必红',
    s6(DETAIL.replace(/<FunctionMarkBadge[\s\S]*?\/>/g, '')) === false,
  )
  check(
    'T5 标记名拼进按钮必红',
    s7(code.replace("{t('media.watermark.functionMarks')}", "{t('media.watermark.functionMarks') + pickedMarks}")) ===
      false,
  )
  check(
    'T6 删存量冲突自愈必红',
    s8(
      code.replace(
        /useEffect\(\(\) => \{\n\s*if \(loading \|\| picked\.length === 0[\s\S]*?\}, \[loading, picked, current, itemId\]\)/,
        '',
      ),
    ) === false,
  )
  check(
    'T7 删冲突态保留标记分支必红',
    s9(code.replace('const legacyConflict = prev.includes(markId) && current !== WATERMARK_VERDICT_UNKNOWN', 'const legacyConflict = false')) ===
      false,
  )
  check(
    'T8 删徽标位独立标记真源必红',
    s10(HOOK.replace(/listMarks\(\)/g, 'listTags()')) === false,
  )
  check(
    'T9 装回入口旁旁路摘要必红',
    s12(SRC + '\n<span data-testid={tid(\'mark-picked-inline\')} />') === false,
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
  // dev daemon 刚起时 SQLite 初始化未稳，POST 偶发 500；有界重试，业务 4xx 不重试。
  for (let i = 0; i < 6; i += 1) {
    const r = await fetch(API + p, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (r.ok) return r.json()
    if (r.status < 500 || i === 5) throw new Error(`${method} ${p} -> ${r.status}`)
    await sleep(300)
  }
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
        const e = document.querySelector('[data-testid="episode-source-verdict"]')
        return e ? { text: e.textContent.trim(), ids: e.getAttribute('data-mark-ids') || '' } : null
      })
      check(
        'R4 原 verdict 徽标位显示自定义标记名',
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
      const badgeAfter = await page.evaluate((name) => {
        const e = document.querySelector('[data-testid="episode-source-verdict"]')
        return !!e && e.textContent.includes(name)
      }, targetName)
      check('R5 点标脏后徽标位不再显示该标记名', badgeAfter === false)

      // R6：WM13 用户 NG——构造旧「正交可共存」遗留态 marks=[V] + verdict=1，
      // 重新加载详情后应自愈：verdict=0、原厂徽标消失、来源行摘要显示 V。
      await jreq(`/api/media/items/${itemId}/marks`, 'PUT', { markIds: [targetMarkId] })
      await jreq(`/api/media/items/${itemId}`, 'PATCH', { watermarkVerdict: 1 })
      const conflictBefore = await jget(`/api/media/items/${itemId}`)
      check('R6 前置：存量冲突态已构造', conflictBefore.watermarkVerdict === 1, `verdict=${conflictBefore.watermarkVerdict}`)

      await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
      for (let i = 0; i < 80; i += 1) {
        if (await page.evaluate(() => !!window.__origPanel?.openSeries)) break
        await sleep(150)
      }
      await page.evaluate((s) => window.__origPanel.openSeries(s), SERIES)
      for (let i = 0; i < 80; i += 1) {
        if (await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-toggle"]')))
          break
        await sleep(150)
      }
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())

      let healed = null
      let dom = null
      for (let i = 0; i < 80; i += 1) {
        healed = await jget(`/api/media/items/${itemId}`)
        dom = await page.evaluate(() => ({
          badge: document.querySelector('[data-testid="episode-source-verdict"]')?.textContent.trim() || '',
          inline: document.querySelector('[data-testid="episode-source-verdict"]')?.textContent.trim() || '',
        }))
        if (healed.watermarkVerdict === 0 && !dom.badge.includes('原厂') && dom.inline.includes(targetName)) break
        await sleep(150)
      }
      check(
        'R6 存量冲突打开后自愈且徽标消失',
        healed?.watermarkVerdict === 0 && !dom?.badge.includes('原厂') && dom?.inline.includes(targetName),
        JSON.stringify({ verdict: healed?.watermarkVerdict, dom }),
      )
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
