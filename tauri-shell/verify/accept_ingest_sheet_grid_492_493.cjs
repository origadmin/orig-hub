'use strict'

/**
 * 验收 BUG-492 / BUG-493 —— 入库明细 Sheet 的列模板归一 + 剧集槽位码去污。
 *
 * 判据（全部数值或 DOM 事实，无"元素存在"充数）：
 *   1. 明细 Sheet 全文不得出现 `S<数字>E<数字>`（BUG-493：下载不许理解剧集槽位）；
 *   2. 每一行都必须渲染勾选框（含"已入库"行）—— 旧实现整块不渲染 ⇒ 列整体左移；
 *   3. 内容列左缘在**所有行**（含禁用行）逐像素相等 ⇒ 列模板真正归一（BUG-492 ③⑤）；
 *   4. 表头存在且与行李**同一份轨道**：每列左缘逐像素对齐（BUG-492 ①）；
 *   5. 大小列右缘逐行相等；日期 / 状态 / 进度各自落到自己的轨道。
 *
 * 变异对照（禁恒绿）：临时给某一行的勾选框加 `display:none`，第 3 / 4 条必须失败。
 *
 * 用法：node tauri-shell/verify/accept_ingest_sheet_grid_492_493.cjs [--mutation]
 */
const os = require('os')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const MUTATE = process.argv.includes('--mutation')
/** 脚本内短等待（轮询/渲染窗口），只用于「关一下再开」这类 UI 时序。 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`)
  } else {
    fail += 1
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

/**
 * 点击：只按 data-testid 定位（BUG-394 禁止用文本正则点目标 —— 曾误点「取消监控」
 * 真删了监控频道）。
 *
 * **必须传函数**：`evaluate` 对字符串形式执行的是 `return (字符串)`，对
 * `(function(){…})` 这种写法返回的是**函数对象本身**（truthy），DOM 一次都没被
 * 点过 —— 上一版脚本因此「点了但什么也没发生」，报成一串坐标空值。
 */
async function clickTestId(page, testId, index = 0) {
  const ok = await page.evaluate(
    (id, idx) => {
      const els = document.querySelectorAll(`[data-testid="${id}"]`)
      const el = els[idx]
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    },
    testId,
    index,
  )
  if (!ok) throw new Error(`未找到可点击目标 [data-testid="${testId}"] #${index}`)
  await new Promise((r) => setTimeout(r, 300))
}

/**
 * 等待：**函数形式**必须传（字符串形式在 CDP 里会被当成普通表达式，恒真 → 立刻
 * 返回，导致后面的测量跑在「清单还没回来」的空 DOM 上：一次 0 行的假失败）。
 */
async function waitText(page, testId, timeoutMs = 30000) {
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      return !!el && !!el.textContent && el.textContent.trim().length > 0
    },
    { timeout: timeoutMs, args: [testId] },
  )
}

/** 等某个 testid 的元素数量 ≥ n。同样用函数形式（见 waitText 注释）。 */
async function waitCount(page, testId, n, timeoutMs = 30000) {
  await page.waitForFunction(
    (id, want) => document.querySelectorAll(`[data-testid="${id}"]`).length >= want,
    { timeout: timeoutMs, args: [testId, n] },
  )
}

async function main() {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { timeout: 60000 })
    await waitCount(page, 'nav-download', 1, 60000)
    await clickTestId(page, 'nav-download')

    await waitCount(page, 'ingest-group-header', 1, 60000)

    /**
     * 先找「确有在传条目」的那一组：条目级字节（BUG-492 ②）只在这一组有读数。
     * 找到就停在该组做后面的几何测量（同一组行数够），找不到则退回第 0 组
     * —— 那时进度断言改判「没有在传 = 确实没有读数」，不静默跳过。
     */
    const headerCount = await page.evaluate(
      () => document.querySelectorAll('[data-testid="ingest-group-header"]').length,
    )
    let inflightProbe = null
    for (let i = 0; i < Math.min(headerCount, 10); i += 1) {
      await page.evaluate(() => {
        const c = document.querySelector('[data-testid="ingest-detail-sheet-close"]')
        if (c) c.click()
        return true
      })
      await sleep(350)
      await clickTestId(page, 'ingest-group-header', i)
      await waitCount(page, 'ingest-detail-sheet', 1, 20000)
      await waitCount(page, 'ingest-sheet-entry', 1, 20000)
      const info = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry"]'))
        return {
          rows: rows.length,
          flying: rows.filter((r) => r.dataset.inflight === '1').length,
          prog: rows.map((r) => {
            const c = r.querySelector('[data-testid="ingest-sheet-entry-progress"]')
            return c ? c.textContent.trim() : ''
          }),
        }
      })
      if (info.flying === 1) {
        inflightProbe = info
        console.log(`  [probe] 在传组 = 第 ${i} 组（${info.rows} 行，在传 1 条）`)
        break
      }
      if (i === headerCount - 1 || i === 9) {
        await page.evaluate(() => {
          const c = document.querySelector('[data-testid="ingest-detail-sheet-close"]')
          if (c) c.click()
          return true
        })
        await sleep(350)
        await clickTestId(page, 'ingest-group-header', 0)
        await waitCount(page, 'ingest-detail-sheet', 1, 20000)
        await waitCount(page, 'ingest-sheet-entry', 2, 40000)
      }
    }
    // 兜底：一个在传组都没找到时，仍要保证 sheet 打开且有行
    await waitCount(page, 'ingest-sheet-entry', 2, 40000)

    if (MUTATE) {
      // 变异：还原旧 bug —— 把第一条"已入库（不可选）"行的勾选框藏掉，
      // 复刻 {downloadable && <input/>} 的行为。若 attendance 判据仍通过 = 恒绿。
      const mutated = await page.evaluate(() => {
        const rows = document.querySelectorAll('[data-testid="ingest-sheet-entry"]')
        for (const r of rows) {
          const box = r.querySelector('[data-testid="ingest-sheet-entry-checkbox"]')
          if (box && box.disabled && !box.checked) {
            box.style.display = 'none'
            return true
          }
        }
        return false
      })
      console.log('  [mutation] 已藏掉一条禁用勾选框: ' + mutated)
    }

    const m = await page.evaluate(() => {
      const sheet = document.querySelector('[data-testid="ingest-detail-sheet"]')
      const rows = Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry"]'))
      const header = document.querySelector('[data-testid="ingest-sheet-entry-header"]')
      const left = (el) => (el ? Math.round(el.getBoundingClientRect().left * 100) / 100 : null)
      const right = (el) => (el ? Math.round(el.getBoundingClientRect().right * 100) / 100 : null)
      return {
        text: sheet ? sheet.innerText : '',
        rowCount: rows.length,
        /** 勾选槽**必须真的占位**：元素在 ≠ 占位。`display:none` / 0×0 会让后续
         *  整排左移，而这正是「取消勾选即错位」的真机制（旧实现整块不渲染）。
         *  所以判据是渲染盒尺寸，不是 querySelector 命中。 */
        checkbox: rows.map((r) => {
          const box = r.querySelector('[data-testid="ingest-sheet-entry-checkbox"]')
          if (!box) return false
          const b = box.getBoundingClientRect()
          return b.width > 0 && b.height > 0
        }),
        kindLeft: rows.map((r) => left(r.querySelector('[data-testid="ingest-sheet-entry-kind"]'))),
        titleLeft: rows.map((r) => left(r.querySelector('[data-testid="ingest-sheet-entry-title"]'))),
        progressLeft: rows.map((r) => left(r.querySelector('[data-testid="ingest-sheet-entry-progress"]'))),
        progressText: rows.map((r) => {
          const el = r.querySelector('[data-testid="ingest-sheet-entry-progress"]')
          return el ? el.textContent.trim() : ''
        }),
        // 第 4 个子节点 = 大小列（勾选 / 类型 / 内容 / 大小 / 进度 / 日期 / 状态）
        sizeRight: rows.map((r) => right(r.children[3])),
        headLefts: header ? Array.from(header.children).map(left) : [],
        rowLefts: rows.length ? Array.from(rows[0].children).map(left) : [],
      }
    })

    const slotMatches = m.text.match(/S\d+E\d+/g) || []
    check(
      'BUG-493 明细 Sheet 全文无 SxEy 槽位码',
      slotMatches.length === 0,
      slotMatches.length ? '命中 ' + slotMatches.slice(0, 5).join(',') : '0 处（共 ' + m.rowCount + ' 行）',
    )

    const missingBox = m.checkbox.filter((v) => !v).length
    check(
      '每行都有勾选槽（含已入库行）',
      missingBox === 0,
      missingBox ? missingBox + ' 行缺勾选框' : m.rowCount + '/' + m.rowCount + ' 行齐备',
    )

    const uniq = (arr) => Array.from(new Set(arr))
    const titleLefts = uniq(m.titleLeft)
    const kindLefts = uniq(m.kindLeft)
    const progLefts = uniq(m.progressLeft)
    check('内容列左缘逐行一致', titleLefts.length === 1, 'distinct=' + JSON.stringify(titleLefts))
    check('类型列左缘逐行一致', kindLefts.length === 1, 'distinct=' + JSON.stringify(kindLefts))
    check('进度列左缘逐行一致', progLefts.length === 1, 'distinct=' + JSON.stringify(progLefts))

    const sizeRights = uniq(m.sizeRight)
    check('大小列右缘逐行一致', sizeRights.length === 1, 'distinct=' + JSON.stringify(sizeRights))

    const nCols = Math.min(m.headLefts.length, m.rowLefts.length)
    let misaligned = 0
    let worst = 0
    for (let i = 0; i < nCols; i += 1) {
      const d = Math.abs(m.headLefts[i] - m.rowLefts[i])
      if (d > 2) misaligned += 1
      if (d > worst) worst = d
    }
    check(
      '表头与行李同轨道（每列 ±2px）',
      misaligned === 0 && nCols === 7,
      '列数=' + nCols + ' 越界=' + misaligned + ' 最大偏差=' + worst + 'px',
    )

    await page.screenshot(path.join(os.tmpdir(), 'ingest_sheet_grid.png'))

    /*
     * BUG-492 ②：**逐条下载进度**必须可见，且数字与真值同源。
     *
     * 判据分三种情形，各自如实（禁恒绿也禁假红）：
     *   ① 确有在传条目 ⇒ 那一行必须出现百分比，且与 `/api/activity` 的
     *      `itemBytes/itemBytesTotal` 相差 ≤5pp（读取时刻差几百毫秒，容差内）；
     *   ② 没有在传条目 ⇒ 任何行都不许出现百分比（没读数就不许造数）；
     *   ③ 在传行数 > 1 ⇒ 直接判失败（worker 单飞，正常至多一条）。
     *
     * 这条断言存在的理由：上一轮改了消费端却漏了供给端（daemon 不透传 +
     * 白名单映射漏抄 + 签名短路），界面永远显示「在途/—」而脚本全绿。
     */
    const byteTruth = await page.evaluate(async () => {
      const r = await fetch('http://127.0.0.1:19786/api/activity?scope=all')
      const j = await r.json()
      return (j.tasks || [])
        .filter(
          (t) =>
            t.kind === 'cache' &&
            t.status === 'running' &&
            typeof t.itemBytes === 'number' &&
            t.itemBytesTotal > 0,
        )
        .map((t) => ({ bytes: t.itemBytes, total: t.itemBytesTotal }))
    })
    const progNow = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="ingest-sheet-entry"]'))
      return rows.map((r) => ({
        inflight: r.dataset.inflight === '1',
        text: (r.querySelector('[data-testid="ingest-sheet-entry-progress"]') || {}).textContent || '',
      }))
    })
    const flyRows = progNow.filter((r) => r.inflight)
    check(
      '在传行至多一条（worker 单飞）',
      flyRows.length <= 1,
      `${flyRows.length} 行 data-inflight=1`,
    )
    if (byteTruth.length > 0 && flyRows.length === 1) {
      const pctText = (flyRows[0].text.match(/(\d+(?:\.\d+)?)%/) || [])[1]
      const domPct = pctText == null ? null : Number(pctText)
      const apiPct = (byteTruth[0].bytes / byteTruth[0].total) * 100
      check(
        '在传行显示条目内百分比',
        domPct != null,
        domPct == null ? `进度列文本="${flyRows[0].text.trim()}"` : `${domPct}% (DOM)`,
      )
      if (domPct != null) {
        check(
          '百分比与 /api/activity 真值一致（±5pp）',
          Math.abs(domPct - apiPct) <= 5,
          `DOM=${domPct}% API=${apiPct.toFixed(2)}%（${byteTruth[0].bytes}/${byteTruth[0].total}）`,
        )
      }
    } else {
      const anyPct = progNow.filter((r) => /\d+%/.test(r.text))
      check(
        '无在传读数时不得伪造百分比',
        anyPct.length === 0,
        `在传任务=${byteTruth.length}，含 % 的行=${anyPct.length}`,
      )
    }
    const fatal = page.pageErrors()
    check('无未捕获页面异常', fatal.length === 0, fatal.slice(0, 2).join(' | ') || 'none')
  } finally {
    await browser.close()
  }

  console.log(`\n  ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('FATAL', e)
  process.exit(2)
})
