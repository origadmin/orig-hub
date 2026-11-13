#!/usr/bin/env node
'use strict'

/**
 * BUG-974 验收：**系统错误不得直出界面**（BUG-088/094/111 + 用户 2026-11-13 二次裁定）。
 *
 * 用户原话：「红色文字仍然违规。核心问题没有任何修复。」—— 上次只改了缓存任务弹窗，
 * 而同一批 `N/M item(s) failed: -1004418016251:5526 download failed: download stalled:
 * no bytes for 90s (chat … msg …)` 原文还从下载列表行（TG 入库行 / 引擎行）、明细 Sheet、
 * 浮层、筛选面板、页面错误态直出。本脚本把「不许有第二条出口」变成机器判据。
 *
 * 静态（S）——扫源码，防止下一个渲染点再手写一遍：
 *   S1 `.tsx` 里不得把 `xxx.error` / `error` / `err` 直接当 JSX 子节点渲染；
 *   S2 `.tsx` 里不得用 `title={xxx.error}` 把原文塞进悬停提示（同样是界面）；
 *   S3 `describeTgFailure` 的未知分支**不再返回原文**（旧实现 `return s`）；
 *   S4 下载列表两个来源（`IngestGroupRow` / `DownloadItem`）都必须走 `TaskError`；
 *   S5 `TaskError` 默认摘要必须走 `describeUiError`（唯一出口）；
 *   S6 `describeUiError` 必须存在「人类文案原样保留」分支（否则会把本地化文案压成通用语）。
 *
 * 运行时（R）——真实 dev 栈 + 真实失败数据：
 *   R1 下载页存在行；
 *   R2 任一行文本都不含 `item(s) failed` / `download stalled:` / `chat -100…`（内部号）；
 *   R3 失败行渲染的是有界摘要（`本批 N/M 项下载失败 · …`），且节点 testid 为
 *      `ingest-group-error` / `download-item-error`；
 *   R4 该摘要旁有「复制错误报告」入口（专门的报告方案）；
 *   R5 摘要长度有界（≤ 80 字符），不会再把行宽撑爆。
 *
 * 反向变异（本脚本必须会红）：
 *   - 把 `IngestGroupRow` 的 `{latest.error}` 原样放回 ⇒ S1 + R2 红；
 *   - `title={latest.error}` 加回去 ⇒ S2 红；
 *   - `describeTgFailure` 恢复 `return s` ⇒ S3 红；
 *   - `TaskError` 改回 `describeCacheTaskError` ⇒ S5 红。
 *
 * 用法：node verify_error_no_raw_leak.cjs [--url http://127.0.0.1:5180] [--static-only]
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')
const SHOTS = path.join(ROOT, '..', 'verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 允许直出原文的白名单（**只有诊断/调试面板**：那是专门的报告方案本身，
 * 用户在这里就是要看原始串并复制）。任何业务界面都不在白名单里。
 */
const RAW_ALLOWED = new Set([
  'shell/StatusBarDebug.tsx',
  'domains/tg/TgOnboarding.tsx',
  // TaskError 自身：「错误详情」展开区就是那个专门的报告方案（可复制、默认收起）。
  'components/ui/TaskError.tsx',
])

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(abs, out)
    else if (/\.tsx$/.test(ent.name)) out.push(abs)
  }
  return out
}

/** 去掉行注释，避免注释里的示例代码被判成违规。 */
function stripLineComments(text) {
  return text
    .split('\n')
    .map((l) => (l.trimStart().startsWith('//') || l.trimStart().startsWith('*') ? '' : l))
    .join('\n')
}

function staticChecks() {
  console.log('\n── S 静态：错误只能从一个出口渲染 ──')
  const files = walk(SRC)
  const directJsx = []
  const titleLeak = []

  for (const abs of files) {
    const rel = path.relative(SRC, abs).replace(/\\/g, '/')
    const text = stripLineComments(fs.readFileSync(abs, 'utf8'))
    const lines = text.split('\n')
    lines.forEach((line, idx) => {
      const t = line.trim()
      if (!t) return
      if (RAW_ALLOWED.has(rel)) return
      // 属性/回调/赋值位置不算「渲染」：`error={x}`、`onError=`、`setError(`、`XX_ERROR:`
      if (/^(?:on)?[A-Za-z]*[Ee]rror\s*=|set[A-Za-z]*[Ee]rror\(|data-testid/.test(t)) return
      // S1：JSX 子节点里的裸变量 `{error}` / `{item.error}` / `{err}`
      const bare = t.match(/^\{[A-Za-z0-9_.]*(?:\.error|error|err)\}$/)
      if (bare) directJsx.push(`${rel}:${idx + 1} ${t}`)
      // S2：原文进 title（悬停提示同样是界面）
      if (/title=\{[A-Za-z0-9_.]*\.error\}/.test(t)) titleLeak.push(`${rel}:${idx + 1} ${t}`)
    })
  }

  check(
    'S1 无「JSX 直接渲染 error 原文」的点（白名单只含调试/诊断面板）',
    directJsx.length === 0,
    directJsx.slice(0, 6).join(' | ') || `0 处 / 扫描 ${files.length} 个 tsx`,
  )
  check('S2 无 `title={xxx.error}`（悬停也不许铺原文）', titleLeak.length === 0, titleLeak.slice(0, 4).join(' | ') || '0 处')

  const tgReason = fs.readFileSync(path.join(SRC, 'lib', 'tgReason.ts'), 'utf8')
  check(
    'S3 describeTgFailure 未知分支不再回显原文（旧实现 `return s`）',
    !/if\s*\(\s*key\s*===\s*'tg\.reasonUnknown'\s*\)\s*return\s+s/.test(tgReason),
    '命中即说明「分类不出就直出英文原文」的旧条款被恢复',
  )

  const ingestRow = fs.readFileSync(path.join(SRC, 'domains', 'download', 'IngestGroupRow.tsx'), 'utf8')
  const dlItem = fs.readFileSync(path.join(SRC, 'domains', 'download', 'DownloadItem.tsx'), 'utf8')
  check(
    'S4 下载列表两来源都走 TaskError（TG 入库行 + 引擎行）',
    /<TaskError/.test(ingestRow) && /<TaskError/.test(dlItem),
    `ingest=${/<TaskError/.test(ingestRow)} engine=${/<TaskError/.test(dlItem)}`,
  )

  const taskError = fs.readFileSync(path.join(SRC, 'components', 'ui', 'TaskError.tsx'), 'utf8')
  check(
    'S5 TaskError 默认摘要 = describeUiError（唯一出口）',
    /describeUiError\(error,\s*t\)/.test(taskError),
  )
  check(
    'S6 describeUiError 保留「已是人类文案」分支（不把本地化文案压成通用语）',
    /looksLikeHumanCopy/.test(tgReason),
  )
}

async function runtimeChecks(url) {
  console.log('\n── R 运行时：真实失败行的文本 ──')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-download"]')?.click()
    })
    for (let k = 0; k < 40; k++) {
      const n = await page.evaluate(
        () =>
          document.querySelectorAll('[data-testid="ingest-group-row"],[data-testid="download-item"]')
            .length,
      )
      if (n > 0) break
      await sleep(500)
    }
    await sleep(1200)

    const snap = await page.evaluate(`(function(){
      const rows = Array.from(document.querySelectorAll('[data-testid="ingest-group-row"],[data-testid="download-item"]'))
      const errNodes = Array.from(document.querySelectorAll('[data-testid="ingest-group-error"],[data-testid="download-item-error"]'))
      return {
        rowCount: rows.length,
        texts: rows.map(r => (r.textContent || '').replace(/\\s+/g, ' ').trim()),
        errCount: errNodes.length,
        errTexts: errNodes.map(n => (n.textContent || '').replace(/\\s+/g, ' ').trim()),
        errBoxes: errNodes.map(n => ({
          h: Math.round(n.getBoundingClientRect().height),
          w: Math.round(n.getBoundingClientRect().width),
        })),
        hasCopy: errNodes.every(n => {
          const box = n.parentElement
          return !!(box && box.querySelector('button[aria-label][data-testid$="-copy"]'))
        }),
      }
    })()`)

    check('R1 下载页存在任务行', snap.rowCount > 0, `rows=${snap.rowCount}`)

    const LEAK = /item\(s\) failed|download stalled:|no bytes for|chat -\d{6,}|os error \d/i
    const leaked = snap.texts.filter((t) => LEAK.test(t))
    check(
      'R2 行文本不含原始技术串（item(s) failed / download stalled / chat 号）',
      leaked.length === 0,
      leaked.length ? leaked[0].slice(0, 120) : `0/${snap.rowCount} 行泄漏`,
    )

    if (snap.errCount > 0) {
      const summaries = snap.errTexts
      const bounded = summaries.every((s) => s.length > 0 && s.length <= 80)
      const human = summaries.every((s) => !LEAK.test(s) && /[\u4e00-\u9fff]/.test(s))
      check('R3 失败行渲染有界人类摘要', human && bounded, summaries[0] && summaries[0].slice(0, 60))
      check(
        'R4 摘要旁有「复制错误报告」入口',
        snap.hasCopy,
        `errNodes=${snap.errCount} boxes=${JSON.stringify(snap.errBoxes[0] || null)}`,
      )
      check(
        'R5 摘要单行有界（高度 ≤ 40px，不撑破行）',
        snap.errBoxes.every((b) => b.h <= 40),
        JSON.stringify(snap.errBoxes.slice(0, 3)),
      )
    } else {
      // 没有失败行时不能报「绿」——那是恒绿。如实记为未覆盖并计入失败。
      check('R3 失败行渲染有界人类摘要', false, '当前无失败行，判据未被验证（禁恒绿）')
      check('R4 摘要旁有「复制错误报告」入口', false, '同上')
      check('R5 摘要单行有界', false, '同上')
    }

    await page.screenshot(path.join(SHOTS, 'bug974_error_display.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  const args = process.argv.slice(2)
  const ui = args.indexOf('--url')
  const url = ui >= 0 ? args[ui + 1] : 'http://127.0.0.1:5180'
  staticChecks()
  if (!args.includes('--static-only')) await runtimeChecks(url)

  const fail = results.filter((r) => !r.pass).length
  console.log(`\nRESULT ${results.length - fail}/${results.length} PASS`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
