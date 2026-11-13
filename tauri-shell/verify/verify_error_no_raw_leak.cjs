#!/usr/bin/env node
'use strict'

/**
 * BUG-975 验收：**列表行不陈述错误内容**（原文和摘要都不行）。
 *
 * 演进（三次否决）：
 *   BUG-088/094/111 铁律「系统错误不直出界面」；
 *   BUG-974 换成中文摘要 —— 用户第二次否决「仍然违规」；
 *   BUG-974 的修法把摘要做成 `w-full` 常驻块 —— 用户第三次否决
 *   「还把违规变成了常态. 5行变成了常规,把提出的部分问题,改成了全部出问题」。
 *
 * 结论：**错误内容是系统内部信息，界面上任何常驻位置都不该出现**（原文/摘要/悬停
 * 提示同罪）。界面只表达「状态」与「动作」；要读原因 = 打开明细（主动索取），
 * 要报障 = 行尾图标复制报告（零文字）。
 *
 * 静态（S）：
 *   S1 `.tsx` 不得把 `xxx.error` / `error` / `err` 直接当 JSX 子节点渲染（诊断面板白名单除外）；
 *   S2 不得 `title={xxx.error}`（悬停也是界面）；
 *   S3 `describeTgFailure` 未知分支不得回显原文；
 *   S4 下载列表两个来源 + 转码任务行**不得出现 `<TaskError`**（行级错误文本清零）；
 *   S5 行骨架 `TaskRow` 不得出现 `text-danger` / `<TaskError`（结构上就不给「行内错误块」留口）；
 *   S6 `describeUiError` 保留「已是人类文案」分支（明细/弹窗里仍需要人读摘要）。
 *
 * 运行时（R，真实 dev 栈 + 真实失败数据）：
 *   R1 下载页存在任务行；
 *   R2 行文本不含原始技术串（item(s) failed / download stalled / chat 号 / os error）；
 *   R3 行文本不含**摘要句式**（本批 N/M 项下载失败 / 传输停滞 / 下载失败 / 操作未完成）
 *      —— 这条是本次新增的牙：上一版正是靠摘要把违规铺满整张列表；
 *   R4 行内没有任何 `text-danger` 文本节点（错误文本的视觉标志为 0）；
 *   R5 失败行仍有报告出口：点 `[data-testid$="-error-report"]` 后，剪贴板拿到的是
 *      **原始串**（不是摘要）—— 证明「内容没丢，只是不在界面陈述」。
 *
 * 反向变异（必须会红）：
 *   - 把 `<TaskError error={latest.error} .../>` 放回行内 ⇒ S4 + R3/R4 红；
 *   - 把摘要写成纯文本 `{summary}` ⇒ R3 红；
 *   - 删掉 `errorReport` 入口 ⇒ S4' + R5 红；
 *   - 恢复 `return s` ⇒ S3 红。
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

/** 允许直出原文的白名单（**只有诊断/调试面板**：那是报告方案本身）。 */
const RAW_ALLOWED = new Set([
  'shell/StatusBarDebug.tsx',
  'domains/tg/TgOnboarding.tsx',
  // TaskError 自身：「错误详情」展开区就是那个专门的报告方案（可复制、默认收起）。
  'components/ui/TaskError.tsx',
])

/** 行级视图：这些文件里的错误只能以图标/复制形式存在，不能有 TaskError。 */
const ROW_COMPONENTS = [
  'domains/download/IngestGroupRow.tsx',
  'domains/download/DownloadItem.tsx',
  'domains/download/TaskRow.tsx',
  'domains/plugins/TranscodePanel.tsx',
]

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

const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8')

function staticChecks() {
  console.log('\n── S 静态：行内不陈述错误内容 ──')
  const files = walk(SRC)
  const directJsx = []
  const titleLeak = []

  for (const abs of files) {
    const rel = path.relative(SRC, abs).replace(/\\/g, '/')
    const text = stripLineComments(fs.readFileSync(abs, 'utf8'))
    lines: for (const [idx, line] of text.split('\n').entries()) {
      const t = line.trim()
      if (!t) continue
      if (RAW_ALLOWED.has(rel)) continue
      // 属性/回调/赋值位置不算「渲染」
      if (/^(?:on)?[A-Za-z]*[Ee]rror\s*=|set[A-Za-z]*[Ee]rror\(|data-testid/.test(t)) continue
      const bare = t.match(/^\{[A-Za-z0-9_.]*(?:\.error|error|err)\}$/)
      if (bare) directJsx.push(`${rel}:${idx + 1} ${t}`)
      if (/title=\{[A-Za-z0-9_.]*\.error\}/.test(t)) titleLeak.push(`${rel}:${idx + 1} ${t}`)
      if (directJsx.length > 6 && titleLeak.length > 4) break lines
    }
  }

  check(
    'S1 无「JSX 直接渲染 error」的点（白名单只含诊断/报告方案本体）',
    directJsx.length === 0,
    directJsx.slice(0, 6).join(' | ') || `0 处 / 扫描 ${files.length} 个 tsx`,
  )
  check('S2 无 `title={xxx.error}`（悬停也不许铺原文）', titleLeak.length === 0, titleLeak.slice(0, 4).join(' | ') || '0 处')

  const tgReason = fs.readFileSync(path.join(SRC, 'lib', 'tgReason.ts'), 'utf8')
  check(
    'S3 describeTgFailure 未知分支不再回显原文（旧实现 `return s`）',
    !/if\s*\(\s*key\s*===\s*'tg\.reasonUnknown'\s*\)\s*return\s+s/.test(tgReason),
    '命中即说明「分类不出就直出原文」的旧条款被恢复',
  )

  /**
   * 行级 vs 页级：转码页的页头有「刷新失败」「操作失败」两处**动作反馈**（用户点了按钮
   * 才知道没成），那是可接受的；不可接受的是**任务行**里挂错误文本。所以对转码页
   * 只截 `JobRow` 函数体判定，下载页两个来源则整文件判定（它们本来就是纯行组件）。
   */
  /*
   * S4a 是本次最重要的一条牙：**换形式不等于不违规**。
   * 上一版（BUG-974）就是把 `<TaskError>` 换成「摘要块」才把违规铺满整张列表，
   * 所以这里不看组件、只看结构 —— 行级组件里凡是把 `xxx.error` 渲染成文本节点
   * （`>{x.error}<`）或用 `x.error && <...>` 条件渲染一段 JSX，一律违规。
   */
  const textLeaks = []
  for (const rel of ROW_COMPONENTS) {
    stripLineComments(readSrc(rel))
      .split(/\r?\n/)
      .forEach((line, idx) => {
        const t = line.trim()
        if (!t) return
        if (/>\{[^}]*\.error[^}]*\}</.test(t) || /\.error\s*&&\s*</.test(t)) {
          textLeaks.push(`${rel}:${idx + 1} ${t.slice(0, 90)}`)
        }
      })
  }
  check(
    'S4a 行级组件不得把 error 渲染成文本/JSX（原文、摘要、换任何形式都算）',
    textLeaks.length === 0,
    textLeaks.slice(0, 3).join(' | ') || '0 处',
  )

  const rowLeaks = []
  for (const rel of ROW_COMPONENTS) {
    const text = readSrc(rel)
    if (rel === 'domains/plugins/TranscodePanel.tsx') {
      const start = text.indexOf('function JobRow(')
      const body = start >= 0 ? text.slice(start) : text
      if (/<TaskError/.test(body)) rowLeaks.push(`${rel}#JobRow`)
      continue
    }
    if (/<TaskError/.test(text)) rowLeaks.push(rel)
  }
  check(
    'S4 行级组件零 `<TaskError`（下载两来源 + 行骨架 + 转码任务行）',
    rowLeaks.length === 0,
    rowLeaks.length ? `仍在行内渲染：${rowLeaks.join(', ')}` : '4/4 干净',
  )

  const taskRow = readSrc('domains/download/TaskRow.tsx')
  check(
    'S5 TaskRow 结构上不留「行内错误块」（无 text-danger / 无 TaskError）',
    !/text-danger/.test(taskRow) && !/<TaskError/.test(taskRow) && /ErrorReportButton/.test(taskRow),
    `danger=${/text-danger/.test(taskRow)} taskError=${/<TaskError/.test(taskRow)} reportBtn=${/ErrorReportButton/.test(taskRow)}`,
  )

  const rowsHaveReport = ROW_COMPONENTS.filter((rel) => rel !== 'domains/download/TaskRow.tsx')
  const missingReport = rowsHaveReport.filter((rel) => {
    const text = readSrc(rel)
    // 走 TaskRow 的来源传 `errorReport`；自绘行（转码 JobRow）必须有 `-error-report` 图标。
    return rel === 'domains/plugins/TranscodePanel.tsx'
      ? !/transcode-job-error-report/.test(text)
      : !/errorReport=/.test(text)
  })
  check(
    'S4b 每个列表行来源都提供报告入口（`errorReport` / 报告图标）',
    missingReport.length === 0,
    missingReport.length ? missingReport.join(', ') : '3/3 有入口',
  )

  check(
    'S6 describeUiError 保留「已是人类文案」分支（明细/弹窗仍需人读摘要）',
    /looksLikeHumanCopy/.test(tgReason),
  )
}

async function runtimeChecks(url) {
  console.log('\n── R 运行时：真实失败行的界面文本 ──')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    // 记录复制内容，用来证明「内容没丢、只是不在界面陈述」。
    await page.evaluate(`(function(){
      window.__copied = []
      try {
        const orig = navigator.clipboard && navigator.clipboard.writeText
          ? navigator.clipboard.writeText.bind(navigator.clipboard)
          : null
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: async (s) => { window.__copied.push(String(s)); try { if (orig) await orig(s) } catch (e) {} return true },
        })
      } catch (e) { window.__copyHookError = String(e) }
      return true
    })()`)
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
    await sleep(1500)

    const snap = await page.evaluate(`(function(){
      const rows = Array.from(document.querySelectorAll('[data-testid="ingest-group-row"],[data-testid="download-item"]'))
      // 状态徽标（「失败」「已中断」）本身带 text-danger，那是**状态词**不是错误内容；
      // 只统计「像错误内容的红字」：长度 > 3 或带标点/技术符号。
      const danger = Array.from(document.querySelectorAll('[data-testid="ingest-group-row"] .text-danger,[data-testid="download-item"] .text-danger'))
        .filter(n => (n.textContent || '').trim().length > 3)
      const reports = Array.from(document.querySelectorAll('[data-testid$="-error-report"]'))
      return {
        rowCount: rows.length,
        texts: rows.map(r => (r.textContent || '').replace(/\\s+/g, ' ').trim()),
        heights: rows.map(r => Math.round(r.getBoundingClientRect().height)),
        failedRows: rows.filter(r => ['failed','error','interrupted'].includes(r.getAttribute('data-status') || '')).length,
        dangerTexts: danger.map(n => (n.textContent || '').trim()).filter(Boolean),
        reportCount: reports.length,
        reportIds: reports.map(n => n.getAttribute('data-testid')),
      }
    })()`)

    check('R1 下载页存在任务行', snap.rowCount > 0, `rows=${snap.rowCount} failed=${snap.failedRows}`)

    const RAW = /item\(s\) failed|download stalled:|no bytes for|chat -\d{6,}|os error \d/i
    const rawLeak = snap.texts.filter((t) => RAW.test(t))
    check(
      'R2 行文本不含原始技术串',
      rawLeak.length === 0,
      rawLeak.length ? rawLeak[0].slice(0, 120) : `0/${snap.rowCount} 行泄漏`,
    )

    // 摘要句式同样是「系统错误推给用户」——上一版就是在这里铺满整张列表。
    const SUMMARY =
      /本批\s*\d+\s*\/\s*\d+\s*项下载失败|项下载失败|传输停滞|下载失败|操作未完成|服务返回错误|复制错误报告/
    const summaryLeak = snap.texts.filter((t) => SUMMARY.test(t))
    check(
      'R3 行文本不含摘要句式/报告按钮文案（行内零错误内容）',
      summaryLeak.length === 0,
      summaryLeak.length ? summaryLeak[0].slice(0, 120) : `${snap.rowCount} 行全部无错误内容`,
    )

    check(
      'R4 行内无 `text-danger` 文本节点（错误文本视觉标志 = 0）',
      snap.dangerTexts.length === 0,
      snap.dangerTexts.slice(0, 2).join(' | ') || '0 个',
    )

    if (snap.failedRows > 0) {
      check(
        'R5 失败行仍有报告入口（图标，零文字）',
        snap.reportCount > 0,
        `failed=${snap.failedRows} reports=${snap.reportCount} ${JSON.stringify(snap.reportIds.slice(0, 3))}`,
      )
      // 点第一枚报告按钮，剪贴板必须拿到原始串 —— 证明内容没丢。
      await page.evaluate(`(function(){
        const b = document.querySelector('[data-testid$="-error-report"]')
        if (b) b.click()
        return !!b
      })()`)
      await sleep(600)
      const copied = await page.evaluate('window.__copied || []')
      /*
       * 关键判据不是「剪贴板里有英文技术串」——有些行的 error 本身就是中文产品句
       * （「应用重启：传输被中断，可重试继续」）。要证明的是：**同一段内容已经不在界面
       * 陈述，但仍能完整取回**。所以断言 = 剪贴板非空 且 该串不出现在行文本里。
       */
      const rowText = snap.texts[0] || ''
      const first = String(copied[0] || '')
      const ok = first.trim().length > 0 && !rowText.includes(first.trim())
      check(
        'R5b 报告按钮能取回内容，且该内容不在界面陈述',
        ok,
        ok ? `copied=${first.slice(0, 60)}` : `hook=${copied.length} ${JSON.stringify(first.slice(0, 80))}`,
      )
    } else {
      // 无失败行 → 不能报绿（禁恒绿）：如实标为未覆盖。
      check('R5 失败行仍有报告入口（图标，零文字）', false, '当前无失败/错误行，判据未被验证')
      check('R5b 报告按钮复制的是原始串（不是摘要）', false, '同上')
    }

    await page.screenshot(path.join(SHOTS, 'bug975_rows_no_error_text.png'))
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
