'use strict'
/**
 * BUG-853 验收：入库明细「文件名称」列必须呈现真实文件名，而非消息文案（caption）。
 *
 * ## 根因（修复前）
 *
 * `IngestDetailSheet.tsx` 中该列的取值是
 *   `const title = e.caption ?? e.fileName ?? undefined`
 * —— caption（入库消息内容）优先级高于 fileName（真实文件名），于是列头写着「文件名称」、
 * 实际却显示消息内容。
 *
 * ## 修复后
 *
 *   displayName = e.fileName（trim） || `#${messageId}`   ← 列内正文（文件名 / 消息号锚点）
 *   hover(title) = caption?.trim() || fileName || undefined  ← caption 仅作悬停提示
 *
 * ## 判据（纯 DOM，无需 API）
 *
 *   每个 `ingest-sheet-entry-title` 单元格：正文 textContent 与其悬停属性 title 应**不同**
 *   （正文是文件名 / #消息号，悬停是 caption）。若两者相等且悬停非空，说明 caption 仍被当作
 *   文件名呈现 ⇒ 回归。
 *
 *   A1 下载域能列出入库组；
 *   A2 至少开一组明细且含条目；
 *   A3 所有「悬停非空」的条目的 正文 ≠ 悬停（caption 未冒充文件名）；
 *   A4 无 console error。
 *
 * ## 反向证伪（必须在正确构建上 FAIL）
 *
 *   `BUG853_NEGATE=1 node verify/bug853_filename_col.cjs`
 *   ⇒ 反取「存在 正文 === 悬停 的条目」，在修复后代码上必须 FAIL。
 *
 * 用法：node tauri-shell/verify/bug853_filename_col.cjs [baseURL]
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.argv[2] || process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const NEGATE = process.env.BUG853_NEGATE === '1'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug853-filename-col')
const MAX_GROUPS = 12

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`PASS - ${name}`)
  } else {
    fail += 1
    console.log(`FAIL - ${name}${detail ? ` | ${detail}` : ''}`)
  }
}

async function main() {
  const fs = require('node:fs')
  fs.mkdirSync(OUT, { recursive: true })

  const browser = await cdp.launch()
  const page = await browser.newPage()
  await page.goto(APP)

  // ── A1：下载域列出入库组 ──
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="nav-download"]')
    if (el) el.click()
  })
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="ingest-group-row"]').length > 0,
    { timeout: 20000 },
  ).catch(() => {})
  const groupCount = await page.evaluate(
    () => document.querySelectorAll('[data-testid="ingest-group-row"]').length,
  )
  check(`A1 下载域列出入库组（${groupCount} 组）`, groupCount > 0, `count=${groupCount}`)

  // ── A2/A3：逐组开明细 ──
  let anyDetail = false
  let offending = 0 // 正文 === 悬停（caption 冒充文件名）的条目数
  let hinted = 0 // 悬停非空的条目数
  const sampled = []
  for (let i = 0; i < Math.min(groupCount, MAX_GROUPS); i += 1) {
    const opened = await page.evaluate((idx) => {
      const toggles = document.querySelectorAll('[data-testid="ingest-group-toggle"]')
      const el = toggles[idx]
      if (!el) return false
      el.click()
      return true
    }, i)
    if (!opened) continue
    let entries = []
    try {
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="ingest-detail-sheet"]'),
        { timeout: 6000 },
      )
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid="ingest-sheet-entry"]').length > 0,
        { timeout: 6000 },
      )
      entries = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry-title"]')).map((el) => ({
          text: (el.textContent || '').trim(),
          hint: (el.getAttribute('title') || '').trim(),
        })),
      )
    } catch {
      await page.evaluate(() => {
        const c = document.querySelector('[data-testid="ingest-detail-sheet-close"]')
        if (c) c.click()
      })
      continue
    }
    if (entries.length) anyDetail = true
    for (const e of entries) {
      if (e.hint) {
        hinted += 1
        if (e.text === e.hint) offending += 1
      }
    }
    sampled.push({ group: i, entries: entries.length, offending, hinted })
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="ingest-detail-sheet-close"]')
      if (c) c.click()
    })
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="ingest-detail-sheet"]'),
      { timeout: 6000 },
    ).catch(() => {})
  }

  await page.screenshot(path.join(OUT, 'bug853_filename_col.png'))
  const errors = page.consoleErrors().filter((e) => !/favicon|DevTools/i.test(e))
  const pageErrs = page.pageErrors()
  console.log('--- 扫描过的组 ---')
  sampled.forEach((s) => console.log(JSON.stringify(s)))
  console.log('--- 判据 ---')
  console.log(`明细含条目: ${anyDetail}`)
  console.log(`悬停非空条目: ${hinted}`)
  console.log(`正文===悬停（caption 冒充文件名）: ${offending}`)
  console.log(`console errors: ${errors.length}`)
  if (pageErrs.length) console.log(`page errors: ${pageErrs.slice(0, 3).join(' | ')}`)

  const okA2 = anyDetail
  const okA3 = hinted === 0 ? true : offending === 0 // 无可比条目时放行
  const okA4 = errors.length === 0 && pageErrs.length === 0

  if (NEGATE) {
    // 修复后必须全红：要求「存在正文===悬停的条目」
    check('NEGATE 反取：要求存在 caption 冒充文件名的条目（修复后必须 FAIL）', offending > 0)
  } else {
    check(`A2 至少开一组明细且含条目`, okA2)
    check(`A3 无 caption 冒充文件名（offending=${offending} / hinted=${hinted}）`, okA3)
    check(`A4 无 console error（${errors.length}）`, okA4)
  }

  await browser.close()
  console.log(
    `\n${fail === 0 ? 'PASS' : 'FAIL'} - BUG-853 文件名称列呈现真实文件名${NEGATE ? '（反向证伪）' : ''}：${pass} pass / ${fail} fail`,
  )
  if (fail > 0) process.exit(1)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
