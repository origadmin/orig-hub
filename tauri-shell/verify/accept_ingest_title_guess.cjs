#!/usr/bin/env node
'use strict'

/**
 * BUG-1201 / M6-3 验收：多组缓存入库的标题猜测必须走清理后的公共标题。
 *
 * 判据（docs/design/specs/ui-regression-fixes-2026-11-30.md §5）：
 *   1. 纯集号 caption（`EP23` / `EP23 原档`）不得当剧名；有 fallback 就回落。
 *   2. 显式筛选词优先，不能被组内出现频次更高的标题覆盖。
 *   3. 无筛选词时按多组清理标题多数投票；平票取首次出现；全空返回 ''。
 *   4. 组数 / 每组条数变化不得改变同一 caption 的清理结果。
 *
 * Run:      node verify/accept_ingest_title_guess.cjs
 * Falsify:  node verify/accept_ingest_title_guess.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestTitle.ts')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-m6-title-')),
    'ingestTitle.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const mod = loadModule()

/** 缺陷版：直接取 caption 首行，不清理集号（M6-3 改前行为）。 */
function legacyGuess(raw, fallback = '') {
  const line = String(raw ?? '').split(/\r?\n/)[0].trim()
  return line || fallback
}

function guess(raw, fallback = '') {
  return TEETH ? legacyGuess(raw, fallback) : mod.guessIngestTitle(raw, fallback)
}
function batch(fallback, candidates) {
  if (TEETH) {
    const explicit = String(fallback ?? '').trim()
    if (explicit) return explicit
    return candidates.length > 0 ? legacyGuess(candidates[0]) : ''
  }
  return mod.guessBatchTitle(fallback, candidates)
}

const results = []
function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail: detail || '' })
}

// F1：纯集号 caption 不得当剧名
{
  const got = guess('EP23', '老妇人走后，我成了一家之主')
  check(
    'F1',
    '纯集号 caption 回落筛选词，不返回 EP23',
    got === '老妇人走后，我成了一家之主' && got !== 'EP23',
    `got=${JSON.stringify(got)}`,
  )
}

// F2：带装饰器 / 推广语的 caption 清出公共标题
{
  const got = guess('《A剧》 EP23 原档', '')
  check('F2', '《A剧》 EP23 原档 ⇒ A剧', got === 'A剧', `got=${JSON.stringify(got)}`)
}

// F3：显式筛选词优先
{
  const got = batch('显式剧名', ['A剧 EP1', 'A剧 EP2', 'B剧 EP3'])
  check('F3', '显式筛选词优先级最高', got === '显式剧名', `got=${JSON.stringify(got)}`)
}

// F4：无筛选词时多数投票
{
  const got = batch('', ['A剧 EP1', 'EP2', 'A剧 EP3', 'B剧 EP4'])
  check('F4', '多组按清理后标题多数投票 ⇒ A剧', got === 'A剧', `got=${JSON.stringify(got)}`)
}

// F5：全是纯集号且无筛选词 ⇒ 不编造标题
{
  const got = batch('', ['EP23', 'EP22', 'EP21'])
  check('F5', '全纯集号且无筛选词 ⇒ 空标题', got === '', `got=${JSON.stringify(got)}`)
}

// F6：平票取首次出现
{
  const got = batch('', ['B剧 EP1', 'A剧 EP2'])
  check('F6', '平票取首次出现的标题', got === 'B剧', `got=${JSON.stringify(got)}`)
}

// F7：组数 / 每组条数变化不影响同一 caption 的清理结果
{
  const one = guess('《A剧》 EP5 抢先更新', '')
  const many = ['《A剧》 EP5 抢先更新', '《A剧》 EP6 抢先更新', '《A剧》 EP7 抢先更新'].map(
    (x) => guess(x, ''),
  )
  check(
    'F7',
    '单组单条 / 多组多条下同一公共标题稳定',
    one === 'A剧' && many.every((x) => x === 'A剧'),
    `one=${JSON.stringify(one)} many=${JSON.stringify(many)}`,
  )
}

// F8：空 caption 回落 fallback，且不以消息号 / 组号编标题
{
  const got = guess('', '显式剧名')
  check('F8', '空 caption 回落显式剧名', got === '显式剧名', `got=${JSON.stringify(got)}`)
}

let failed = 0
for (const r of results) {
  console.log(`[verify] ${r.ok ? 'PASS' : 'FAIL'} - ${r.id} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`)
  if (!r.ok) failed += 1
}
console.log(`\n[verify] ${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${results.length} checks)`)
process.exit(failed === 0 ? 0 : 1)
