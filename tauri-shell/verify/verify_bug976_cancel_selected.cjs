#!/usr/bin/env node
'use strict'
/**
 * BUG-976 验收：下载页「选中 → 取消选中」必须真的能取消。
 *
 * 用户报障（2026-11-13）：「选中的任务当前不可取消（未在传输队列中）选中内容无法
 * 取消问题仍然未修复。」复现路径：勾选一条失败/已中断的入库任务 → 点「取消选中」
 * → 只回一句推责文案，任务状态不变。
 *
 * 判据分两层（静态必跑，运行时需真栈）：
 *
 *   S 段（静态，任何环境都跑）：
 *     S1  store.rs 有 `CACHE_TASK_CANCELLABLE_STATES` 且含 failed/interrupted，
 *         `cancel_cache_task()` 用它可以命中停住态；
 *     S2  activity.rs `actions_for(Cache, failed|interrupted)` 返回 Retry + Cancel；
 *     S3  activity.rs `actions_for(Download, error|interrupted)` 返回 Retry + Cancel；
 *     S4  前端 `CacheManagerDialog` 的 `CANCELLABLE` 与后端同源（四态）；
 *     S5  选中条取消按钮**前置表达可作用集**：`disabled` 绑 `cancellableSelected.length`，
 *         按钮文案直出可取消条数；
 *     S6  推责文案 `download.panel.cancelNothing` 已从代码与两份语言包删除
 *         ——「点了才告诉你不可取消」这种承载方式不可再出现。
 *
 * ★ BUG-1367（2026-12-14）口径修正：浮条改为纯动作条，独立的
 *   `dl-batch-cancelable`「可取消 N / 已选 M」统计 span 被用户裁定移除；
 *   BUG-976 的核心（数字=可作用集、disabled 同源、真能取消）不变，只是读数
 *   落到按钮文案上。S5b / R1 / R2 按按钮断言，不再依赖统计 span。
 *
 *   R 段（`--runtime`，真栈 + 新引擎）：
 *     R1  勾选一条 `failed` 行 ⇒ 取消按钮文案含「1」、`disabled === false`、
 *         行内出现 `ingest-group-action-cancel`；
 *     R2  勾选一条 `done` 行（先清空选择）⇒ 取消按钮 disabled === true；
 *     R3  `--destructive` 才执行：对 `failed` 行点取消 ⇒ 该行 `data-status` 变
 *         `cancelled` 且选中条消失。会改数据，只在隔离实例（dev-sandbox）跑。
 *
 * 反向变异（脚本必须因此变红）：把 `CACHE_TASK_CANCELLABLE_STATES` 改回
 * `('queued','running')` ⇒ R1 红；把 `disabled` 去掉 ⇒ R2 红；恢复推责文案 ⇒ S6 红。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const RUNTIME = process.argv.includes('--runtime')
const DESTRUCTIVE = process.argv.includes('--destructive')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const fails = []
function check(name, ok, detail) {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} — ${detail || ''}`)
  if (!ok) fails.push(name)
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function staticChecks() {
  const store = read('download-engine/crates/orig-media/src/store.rs')
  const m = store.match(/pub const CACHE_TASK_CANCELLABLE_STATES[^;]*;/)
  check('S1a 可取消状态集存在', !!m, m ? m[0].replace(/\s+/g, ' ') : 'missing')
  const set = m ? m[0] : ''
  check('S1b 含 failed / interrupted', /'failed'/.test(set) && /'interrupted'/.test(set), set)
  check(
    'S1c cancel_cache_task 用可取消集（不是活跃集）',
    /WHERE id = \?1 AND status IN \{CACHE_TASK_CANCELLABLE_STATES\}/.test(store),
    'cancel_cache_task 的 WHERE 子句',
  )

  const activity = read('download-engine/crates/orig-daemon/src/activity.rs')
  const cacheBlock = activity.match(/TaskKind::Cache => match status \{[\s\S]*?\n        \},/)
  check(
    'S2 cache 停住态给 重试+取消',
    !!cacheBlock &&
      /"failed" \| "interrupted" => vec!\[Action::Retry, Action::Cancel\]/.test(cacheBlock[0]),
    cacheBlock ? 'TaskKind::Cache 分支' : 'missing',
  )
  check(
    'S3 download 停住态给 重试+取消',
    /"interrupted" \| "error" => vec!\[Action::Retry, Action::Cancel\]/.test(activity),
    'TaskKind::Download 分支',
  )

  const cacheDialog = read('tauri-shell/src/components/CacheManagerDialog.tsx')
  const cset = cacheDialog.match(/const CANCELLABLE = new Set<[^>]*>\(\[[\s\S]*?\]\)/)
  check(
    'S4 缓存管理面板可取消集为四态',
    !!cset && ['queued', 'running', 'failed', 'interrupted'].every((s) => cset[0].includes(`'${s}'`)),
    cset ? cset[0].replace(/\s+/g, ' ').slice(0, 120) : 'missing',
  )

  const panel = read('tauri-shell/src/domains/download/DownloadPanel.tsx')
  check(
    'S5a 取消按钮 disabled 绑可取消计数',
    /onClick=\{\(\) => void cancelSelected\(\)\}\s*disabled=\{cancellableSelected\.length === 0\}/.test(
      panel,
    ),
    'dl-batch-cancel',
  )
  check(
    'S5b 取消按钮文案直出可取消条数（BUG-1367 后统计 span 移除）',
    /\}\s*\{cancellableSelected\.length\}/.test(panel)
    && !/data-testid="dl-batch-cancelable"/.test(panel),
    'dl-batch-cancel button text',
  )
  check(
    'S5c 可取消子集查全量 items（不因切档丢失）',
    /const it = items\.find\(\(d\) => d\.id === k\.slice\(2\)\)/.test(panel),
    'cancellableSelected',
  )

  const zh = read('tauri-shell/src/i18n/locales/zh-CN.json')
  const en = read('tauri-shell/src/i18n/locales/en-US.json')
  check(
    'S6 推责文案已删除（代码 + 双语包）',
    !panel.includes('cancelNothing') && !zh.includes('cancelNothing') && !en.includes('cancelNothing'),
    '没有任何路径再回「未在传输队列中」',
  )
}

async function runtimeChecks() {
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    for (let i = 0; i < 3; i++) {
      try {
        await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
        break
      } catch (e) {
        if (i === 2) throw e
        await delay(2000)
      }
    }
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="nav-download"]')
      if (el) el.click()
    })
    await delay(3000)

    const pickRow = (status, action) =>
      page.evaluate(
        (s, act) => {
          // `clear` 不依赖某行存在（清空选择是全局动作），必须先于行查找执行 ——
          // 否则「先清空再选下一行」会因为当前档里没有目标状态的行而静默跳过清空，
          // 选择集累积成「已选 2」，把 R2 判成假红（本脚本第一版就这么错过）。
          if (act === 'clear') {
            const b = document.querySelector('[data-testid="dl-batch-clear"]')
            if (b) b.click()
            return { ok: true, key: null }
          }
          const row = document.querySelector(`[data-testid="ingest-group-row"][data-status="${s}"]`)
          if (!row) return { ok: false, why: `no ${s} row` }
          if (act === 'select') {
            const cb = row.querySelector('[data-testid="ingest-group-select"]')
            if (!cb) return { ok: false, why: 'no checkbox' }
            cb.click()
          }
          return { ok: true, key: row.getAttribute('data-key') }
        },
        status,
        action,
      )

    const readBar = () =>
      page.evaluate(() => {
        const b = document.querySelector('[data-testid="dl-batch-cancel"]')
        const row = document.querySelector('[data-testid="ingest-group-row"][data-selected="1"]')
        return {
          // BUG-1367：统计 span 已移除，可作用条数直出在按钮文案上。
          cancelable: b ? (b.textContent || '').trim() : null,
          cancelDisabled: b ? b.disabled : 'missing',
          cancelText: b ? (b.textContent || '').trim() : null,
          rowStatus: row ? row.getAttribute('data-status') : null,
          rowHasCancelAction: row
            ? !!row.querySelector('[data-testid="ingest-group-action-cancel"]')
            : null,
        }
      })

    // R1：失败行可取消
    const r1pick = await pickRow('failed', 'select')
    await delay(500)
    const r1 = await readBar()
    console.log('R1 bar:', JSON.stringify(r1), 'pick:', JSON.stringify(r1pick))
    // 证据留档：选中失败行时的选中条读数（「可取消 1 / 已选 1」+ 按钮可点）
    const shots = path.join(ROOT, 'verify_shots', 'bug976')
    fs.mkdirSync(shots, { recursive: true })
    await page.screenshot(path.join(shots, '01-failed-row-selected.png'))
    check('R1a 失败行勾选后取消按钮出现且带可作用数', r1.cancelable != null, r1.cancelable)
    check(
      'R1b 取消按钮文案含 1 且可点',
      !!r1.cancelable && /\b1\b/.test(r1.cancelable) && r1.cancelDisabled === false,
      `${r1.cancelable} disabled=${r1.cancelDisabled}`,
    )
    check('R1c 失败行行内出现取消按钮', r1.rowHasCancelAction === true, String(r1.rowHasCancelAction))

    // R2：终态行不可取消（按钮必须不可点）—— `done` 或 `cancelled` 任一条即可，
    // 两者都在「不可取消」这一侧（当前档可能只显示停止项，故不写死 done）。
    await pickRow('done', 'clear')
    await delay(400)
    const terminalStatus = await page.evaluate(() => {
      for (const s of ['done', 'cancelled']) {
        if (document.querySelector(`[data-testid="ingest-group-row"][data-status="${s}"]`)) return s
      }
      return null
    })
    const r2pick = terminalStatus ? await pickRow(terminalStatus, 'select') : { ok: false, why: 'no terminal row' }
    await delay(500)
    const r2 = await readBar()
    console.log('R2 bar:', JSON.stringify(r2), 'pick:', JSON.stringify(r2pick))
    await page.screenshot(path.join(shots, '02-terminal-row-disabled.png'))
    check(
      'R2 终态行按钮文案含 0 且 disabled',
      r2pick.ok === true &&
        r2.rowStatus === terminalStatus &&
        !!r2.cancelable &&
        /\b0\b/.test(r2.cancelable) &&
        r2.cancelDisabled === true,
      `${terminalStatus} ${r2.cancelable} disabled=${r2.cancelDisabled}`,
    )

    // R3（破坏性）：失败行取消后落到 cancelled
    if (DESTRUCTIVE) {
      await pickRow('done', 'clear')
      await delay(400)
      const key = (await pickRow('failed', 'select')).key
      await delay(500)
      await page.evaluate(() => document.querySelector('[data-testid="dl-batch-cancel"]')?.click())
      await delay(2500)
      const after = await page.evaluate(
        (k) =>
          document.querySelector(`[data-testid="ingest-group-row"][data-key="${k}"]`)?.getAttribute(
            'data-status',
          ) ?? null,
        key,
      )
      const barGone = await page.evaluate(
        () => !document.querySelector('[data-testid="dl-batch-bar"]'),
      )
      check('R3a 目标行落到 cancelled', after === 'cancelled', `data-status=${after}`)
      check('R3b 取消后选中条消失', barGone, `bar gone=${barGone}`)
      await page.screenshot(path.join(shots, '03-after-cancel.png'))
    } else {
      console.log('[SKIP] R3（破坏性，需 --destructive 且在隔离实例跑）')
    }
  } finally {
    await browser.close()
  }
}

async function main() {
  staticChecks()
  if (RUNTIME) {
    await runtimeChecks()
  } else {
    console.log('[SKIP] R 段（加 --runtime 在真栈上跑）')
  }
  console.log('RESULT:', fails.length ? `${fails.length} FAIL: ${fails.join(', ')}` : 'ALL PASS')
  process.exit(fails.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY ERROR', e)
  process.exit(1)
})
