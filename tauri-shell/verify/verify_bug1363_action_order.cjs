#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1363）：同一动作集在同一张列表里只能有一种顺序。
 *
 * 用户 2026-12-14 原话：「为什么同样的按钮有2种布局? 顺序都不一样.」
 * 截图两张卡片：上「取消 重试 删除」（引擎行，push 顺序）、下「重试 取消 删除」
 * （入库行，daemon 数组顺序）。
 *
 * ## 判据
 *
 *   S1 `actionOrder.ts` 是唯一排序真源（导出 orderActions / actionPhase）
 *   S2 `DownloadItem` 走 orderActions（不再让 push 顺序直接进渲染）
 *   S3 `IngestGroupRow` 走 orderActions（不再让 daemon 数组顺序直接进渲染）
 *   S4 `TaskRow` 不含排序（顺序只在装配处派生一次，骨架保持纯渲染）
 *   B1 引擎行 error 输入 `[cancel, retry, remove]` → `retry,cancel,remove`
 *   B2 入库行 failed 输入 `[retry, cancel, remove]` → `retry,cancel,remove`
 *   B3 B1 与 B2 **逐字相同**（同集同序，这就是用户要的那一条）
 *   B4 downloading `[pause, cancel]` 保持 `pause,cancel`
 *   B5 paused `[resume, cancel]` 保持 `resume,cancel`
 *   B6 completed `[redownload, open, opendir, remove]` 保持（本单不改这一行）
 *   B7 未知动词落推进段，不落销毁段
 *   B8 同段内保持传入顺序（稳定，不按字母重排）
 *   B9 不改入参
 *
 * ## 真栈（--live）
 *
 *   L1 页面上每组动作按钮的段位 rank 单调不减
 *   L2 删除恒在该组最右
 *   L3 同组同时出现重试与取消时，重试在前
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1363_action_order.cjs [--teeth] [--live]
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const ORDER_REL = 'tauri-shell/src/domains/download/actionOrder.ts'
const ITEM_REL = 'tauri-shell/src/domains/download/DownloadItem.tsx'
const INGEST_REL = 'tauri-shell/src/domains/download/IngestGroupRow.tsx'
const ROW_REL = 'tauri-shell/src/domains/download/TaskRow.tsx'

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log('PASS ' + name)
  } else {
    fail += 1
    console.log('FAIL ' + name + (detail ? ' — ' + detail : ''))
  }
}

// ---------------------------------------------------------------------------
// 真跑纯函数（不是匹配新代码串）：TS 转 CJS 后在隔离沙箱执行。
// ---------------------------------------------------------------------------
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}

const orderSrc = read(ORDER_REL)
const mod = loadModule(orderSrc)
const keysOf = (list) => mod.orderActions(list).map((a) => a.key).join(',')

// --- S：结构 ---------------------------------------------------------------
ok('S1 actionOrder.ts 导出 orderActions / actionPhase',
  typeof mod.orderActions === 'function' && typeof mod.actionPhase === 'function')

const itemSrc = read(ITEM_REL)
const ingestSrc = read(INGEST_REL)
const rowSrc = read(ROW_REL)

const callsIn = (s) => (s.match(/\borderActions\s*\(/g) || []).length
ok('S2 DownloadItem 走 orderActions（恰好 1 处）',
  callsIn(itemSrc) === 1 && /const\s+actions\s*=\s*orderActions\(rawActions\)/.test(itemSrc),
  'calls=' + callsIn(itemSrc))
ok('S3 IngestGroupRow 走 orderActions（恰好 1 处）',
  callsIn(ingestSrc) === 1 && /const\s+actions\s*=\s*orderActions\(rawActions\)/.test(ingestSrc),
  'calls=' + callsIn(ingestSrc))
ok('S4 TaskRow 不含排序（顺序只在装配处派生一次）',
  callsIn(rowSrc) === 0 && !/actionPhase|\.sort\(/.test(rowSrc))

// --- B：行为 ---------------------------------------------------------------
const engineError = [{ key: 'cancel' }, { key: 'retry' }, { key: 'remove' }]
const ingestFailed = [{ key: 'retry' }, { key: 'cancel' }, { key: 'remove' }]

ok('B1 引擎行 error [cancel,retry,remove] → retry,cancel,remove',
  keysOf(engineError) === 'retry,cancel,remove', keysOf(engineError))
ok('B2 入库行 failed [retry,cancel,remove] → retry,cancel,remove',
  keysOf(ingestFailed) === 'retry,cancel,remove', keysOf(ingestFailed))
ok('B3 同一动作集两路逐字同序（用户要的就是这一条）',
  keysOf(engineError) === keysOf(ingestFailed))
ok('B4 downloading [pause,cancel] 保持 pause,cancel',
  keysOf([{ key: 'pause' }, { key: 'cancel' }]) === 'pause,cancel')
ok('B5 paused [resume,cancel] 保持 resume,cancel',
  keysOf([{ key: 'resume' }, { key: 'cancel' }]) === 'resume,cancel')
ok('B6 completed [redownload,open,opendir,remove] 保持不变',
  keysOf([{ key: 'redownload' }, { key: 'open' }, { key: 'opendir' }, { key: 'remove' }])
    === 'redownload,open,opendir,remove')
ok('B7 未知动词落推进段（不落销毁段）',
  keysOf([{ key: 'remove' }, { key: 'weird' }]) === 'weird,remove',
  keysOf([{ key: 'remove' }, { key: 'weird' }]))
ok('B8 同段内保持传入顺序（稳定，不按字母重排）',
  keysOf([{ key: 'opendir' }, { key: 'open' }]) === 'opendir,open',
  keysOf([{ key: 'opendir' }, { key: 'open' }]))
const frozen = [{ key: 'cancel' }, { key: 'retry' }]
mod.orderActions(frozen)
ok('B9 不改入参', frozen.map((a) => a.key).join(',') === 'cancel,retry')

// --- 牙齿 -------------------------------------------------------------------
if (process.argv.includes('--teeth')) {
  // 极性：broken = true 表示「改坏之后原判据会失败」= 这颗牙有牙。
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')

  const noOrderInItem = itemSrc.replace(
    'const actions = orderActions(rawActions)',
    'const actions = rawActions',
  )
  mutant('S2 引擎行退回 push 顺序',
    noOrderInItem !== itemSrc && !(callsIn(noOrderInItem) === 1
      && /const\s+actions\s*=\s*orderActions\(rawActions\)/.test(noOrderInItem)))

  const noOrderInIngest = ingestSrc.replace(
    'const actions = orderActions(rawActions)',
    'const actions = rawActions',
  )
  mutant('S3 入库行退回 daemon 数组顺序',
    noOrderInIngest !== ingestSrc && !(callsIn(noOrderInIngest) === 1
      && /const\s+actions\s*=\s*orderActions\(rawActions\)/.test(noOrderInIngest)))

  const removeFirst = orderSrc.replace('remove: 2,', 'remove: 0,')
  let redB1 = false
  try {
    redB1 = loadModule(removeFirst).orderActions(engineError).map((a) => a.key).join(',')
      !== 'retry,cancel,remove'
  } catch { redB1 = true }
  mutant('B1/B2 删除排到推进段', removeFirst !== orderSrc && redB1)

  const unknownToTail = orderSrc.replace('const DEFAULT_PHASE: ActionPhase = 0', 'const DEFAULT_PHASE: ActionPhase = 2')
  let redB7 = false
  try {
    redB7 = loadModule(unknownToTail).orderActions([{ key: 'remove' }, { key: 'weird' }])
      .map((a) => a.key).join(',') !== 'weird,remove'
  } catch { redB7 = true }
  mutant('B7 未知动词落销毁段', unknownToTail !== orderSrc && redB7)

  // 用「按 key 字母序」冒充段序：B8 必须红（opendir 会排到 open 之后）。
  const alphabetical = orderSrc.replace(
    '.sort((a, b) => a.phase - b.phase || a.index - b.index)',
    '.sort((a, b) => a.action.key.localeCompare(b.action.key))',
  )
  let redB8 = false
  try {
    redB8 = loadModule(alphabetical).orderActions([{ key: 'opendir' }, { key: 'open' }])
      .map((a) => a.key).join(',') !== 'opendir,open'
  } catch { redB8 = true }
  mutant('B8 段序被字母序顶替', alphabetical !== orderSrc && redB8)
}

console.log(`\n${pass} passed, ${fail} failed, 0 skipped`)

// ---------------------------------------------------------------------------
// --live：真栈页面上每一组动作按钮的段位必须单调不减。
// ---------------------------------------------------------------------------
async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))
  // resolve() 会读 /api/config 解析漂移端口，是 async；漏 await 会让 ep.app
  // 变成 undefined，拼出 "undefined/" 被 CDP 判为非法 URL（导航根本没开始）。
  const ep = await endpoints.resolve()

  // 文案 → 动词 key：从语言包反查，不写死中文（换语言也成立）。
  const ACTION_KEYS = [
    'download.item.pause', 'download.item.resume', 'download.item.cancel',
    'download.item.retry', 'download.item.redownload', 'download.item.delete',
    'download.item.openFile', 'download.item.openDir',
    'download.ingest.remove', 'download.ingest.goLibrary',
  ]
  const labelToKey = new Map()
  const localeDir = path.join(ROOT, 'tauri-shell/src/i18n/locales')
  for (const file of fs.readdirSync(localeDir)) {
    if (!file.endsWith('.json')) continue
    const dict = JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8'))
    for (const key of ACTION_KEYS) {
      const label = dict[key]
      if (typeof label === 'string' && label.trim()) {
        const verb = key.split('.').pop()
        const norm = verb === 'delete' || verb === 'remove' ? 'remove'
          : verb === 'goLibrary' ? 'golibrary'
            : verb === 'openFile' ? 'open'
              : verb === 'openDir' ? 'opendir'
                : verb
        labelToKey.set(label.trim(), norm)
      }
    }
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1200, height: 780 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', waitForRoot: true, settleMs: 1500, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-download"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]').click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="download-item"], [data-testid="ingest-group-actions"]'),
      { timeout: 30000 },
    )

    // 每组按钮的可见文本（排除纯图标按钮：无 textContent）。
    const groups = await page.evaluate(() => {
      const out = []
      const roots = [
        ...document.querySelectorAll('[data-testid="download-item"]'),
        ...document.querySelectorAll('[data-testid="ingest-group-actions"]'),
      ]
      for (const root of roots) {
        const holder = root.matches('[data-testid="ingest-group-actions"]')
          ? root
          : root.querySelector('.flex.shrink-0.items-center') || root
        const labels = [...holder.querySelectorAll('button')]
          .map((b) => (b.textContent || '').trim())
          .filter(Boolean)
        if (labels.length) out.push(labels)
      }
      return out
    })

    const mapped = groups.map((labels) => labels.map((l) => labelToKey.get(l) || null))
    const resolvable = mapped.filter((keys) => keys.every(Boolean))
    const multi = resolvable.filter((keys) => keys.length >= 2)

    if (!multi.length) {
      console.log('SKIP L1 无可判定的多按钮动作组（数据条件不足，不冒充失败）')
      console.log('SKIP L2 同上')
      console.log('SKIP L3 同上')
    } else {
      const bad = []
      for (const keys of multi) {
        const ranks = keys.map((k) => mod.actionPhase(k))
        for (let i = 1; i < ranks.length; i += 1) {
          if (ranks[i] < ranks[i - 1]) { bad.push(keys.join(' > ')); break }
        }
      }
      ok(`L1 真栈 ${multi.length} 组动作按钮段位单调不减`, bad.length === 0, bad.slice(0, 3).join(' | '))

      const removeNotLast = multi.filter((keys) => keys.includes('remove') && keys[keys.length - 1] !== 'remove')
      ok('L2 真栈删除恒在该组最右', removeNotLast.length === 0,
        removeNotLast.slice(0, 3).map((k) => k.join(' > ')).join(' | '))

      const both = multi.filter((k) => k.includes('retry') && k.includes('cancel'))
      if (!both.length) {
        console.log('SKIP L3 无同时含重试与取消的组（数据条件不足）')
      } else {
        const inverted = both.filter((k) => k.indexOf('retry') > k.indexOf('cancel'))
        ok(`L3 真栈 ${both.length} 组重试在取消之前`, inverted.length === 0,
          inverted.slice(0, 3).map((k) => k.join(' > ')).join(' | '))
      }
    }
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  process.exit(fail ? 1 : 0)
}
