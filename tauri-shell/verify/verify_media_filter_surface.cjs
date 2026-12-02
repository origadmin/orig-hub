'use strict'

/**
 * verify_media_filter_surface.cjs — 水印判定筛选的**唯一合法落点**（M14）。
 *
 * 用户 2026-12-02 原话：「红框部分错误筛选仍然存在. 规则缺陷,BUG 没有确认页面,
 * 固定页面,定点修复. 分析报告中前端问题必须锁定界面.」
 *
 * 红框 = 文件管理页顶部唯一控件「全部水印判定」。它不是筛选器，是恒空壳：
 *
 *   | 事实 | 值 |
 *   |---|---|
 *   | `media_item` 总数 | 2210 |
 *   | `watermark_verdict` 非零 | **3**（全部 =2，无一条 =1） |
 *   | 这 3 条的 `file_path` | 全是 `<download_dir>/.blobs/<hash>` |
 *   | `/api/files` 的 `walk()` | 跳过一切 `.` 开头目录 ⇒ 永不枚举 `.blobs` |
 *
 * ⇒ 文件域每一行 `verdictOf()` 恒 0 ⇒ 「未标注」≡「全部」、「原厂·优质」恒 0 行、
 *   「第三方脏水印」恒 0 行（全库 0 条 verdict=1）。
 *
 * 三条既有规则同向否决它：
 *   1. 域界限裁定（2026-11-14）：「文件管理和媒体库没有任何关系，每一个模块的
 *      界限限制在自己，不要侵权了。」
 *   2. 存在≠可用（BUG-327）：一个四选项筛选里两个恒空、一个等于不过滤。
 *   3. BUG-467：只剩一个控件的整行是多余的栏（零控件更不该存在）。
 *
 * 本脚本锁定的是**界面归属**，不是配色：文件域不得出现水印判定筛选；
 * 网格分类视图必须保留且四选项来自单一真源。
 *
 * 用法：node tauri-shell/verify/verify_media_filter_surface.cjs [--teeth]
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'MediaLibraryPanel.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

/** 去掉注释，避免把解释文字里的 testid / filter 当成实现。 */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 文件域分支：`view === 'items' && tab === 'all' && fileDomain` 之后的一段 JSX。 */
function fileDomainBranch(code) {
  const m = code.match(
    /\{\s*view === 'items' && tab === 'all' && fileDomain \? \(([\s\S]*?)\) : null\s*\}/,
  )
  return m ? m[1] : null
}

/** `catAllRows` 的 useMemo 体（文件域行集派生）。 */
function catAllRowsBody(code) {
  const start = code.indexOf('const catAllRows = useMemo')
  if (start < 0) return ''
  const end = code.indexOf('const selectedMediaItemIds', start)
  return end > start ? code.slice(start, end) : code.slice(start, start + 6000)
}

/** 媒体库工具条（M15 起条件为 `!fileDomain`，含「全部」分类）。 */
function gridBranch(code) {
  const m = code.match(/\{\s*view === 'items' && !fileDomain \? \(([\s\S]*?)<\/header>/)
  return m ? m[1] : null
}

function inspect(code) {
  const fileBranch = fileDomainBranch(code)
  const rows = catAllRowsBody(code)
  const grid = gridBranch(code)

  const selectCount = (code.match(/testId="media-watermark-verdict-select"/g) || []).length
  const optionSource = /WATERMARK_VERDICTS\.map\(/.test(code)
  const optionAll = /t\('media\.watermark\.all'\)/.test(code)

  /* M14 px 对齐：本文件不得再用 `triggerClassName` 覆写下拉刻度。
   * `style.md` §3 的字号只有 13/12/10 三档，`text-[11px]` 不在刻度里；
   * `toolbar-content-standard.md` §3 L5 要求同排控件同高（h-8 = 32px）。
   * 统一回 `NativeSelect` 默认刻度（`h-8` + `text-xs` = 12px）即两者同时满足。 */
  const overrides = [...code.matchAll(/triggerClassName="([^"]*)"/g)].map((m) => m[1])

  return {
    fileBranch,
    grid,
    selectCount,
    optionSource,
    optionAll,
    overrides,
    fileHasSelect: Boolean(fileBranch && fileBranch.includes('media-watermark-verdict-select')),
    fileHasHeader: Boolean(fileBranch && /<header/.test(fileBranch)),
    rowsFilterByVerdict: /watermarkVerdict === ''\s*\|\|\s*verdictOf/.test(rows),
    gridHasSelect: Boolean(grid && grid.includes('media-watermark-verdict-select')),
    ok:
      fileBranch === null &&
      selectCount === 1 &&
      !/watermarkVerdict === ''\s*\|\|\s*verdictOf/.test(rows) &&
      optionSource &&
      optionAll &&
      overrides.length === 0 &&
      Boolean(grid && grid.includes('media-watermark-verdict-select')),
  }
}

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const code = stripComments(raw)
const got = inspect(code)

check('文件管理页不再渲染次工具栏（红框整行撤销）', got.fileBranch === null, got.fileBranch === null ? 'branch absent' : 'branch still present')
check('文件域分支内没有内容源筛选', got.fileHasSelect === false)
check('文件域分支内没有空 header 残留', got.fileHasHeader === false)
check('文件域行集不再按内容源过滤（防跨视图污染成 0 行）', got.rowsFilterByVerdict === false)
check('media-watermark-verdict-select 全文件只出现 1 次（唯一落点）', got.selectCount === 1, `count=${got.selectCount}`)
check('工具条条件是 !fileDomain（媒体库全域，含「全部」分类）', got.grid !== null)
check('唯一落点在媒体库工具条内', got.gridHasSelect === true)
check('四选项来自 WATERMARK_VERDICTS 单一真源', got.optionSource === true)
check('首个选项是「全部」（不过滤）', got.optionAll === true)
check(
  '工具栏下拉统一用 NativeSelect 默认刻度（无 triggerClassName 覆写）',
  got.overrides.length === 0,
  got.overrides.length === 0 ? 'no override' : got.overrides.join(' | '),
)
check(
  '「全部」分类不重复出排序下拉（排序在列头）',
  /tab !== 'all' \? \(\s*<NativeSelect\s+testId="media-sort-select"/.test(got.grid ?? ''),
)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪：把缺陷装回去必须 FAIL ----
const teeth = [
  [
    '装回文件域内容源筛选栏',
    (s) =>
      s.replace(
        /\{\s*view === 'items' && !fileDomain \? \(/,
        `{view === 'items' && tab === 'all' && fileDomain ? (<header><NativeSelect testId="media-watermark-verdict-select" /></header>) : null}\n        {view === 'items' && !fileDomain ? (`,
      ),
  ],
  [
    '把工具条条件退回 tab !== all（媒体库「全部」看不到筛选）',
    (s) => s.replace('view === \'items\' && !fileDomain ? (', 'view === \'items\' && tab !== \'all\' ? ('),
  ],
  [
    '装回文件域按判定过滤行集',
    (s) => s.replace('.filter((f) => fileCat === null || f.kind === FILE_CAT_KIND[fileCat])', ".filter((f) => fileCat === null || f.kind === FILE_CAT_KIND[fileCat])\n      .filter((f) => watermarkVerdict === '' || verdictOf(f.path) === watermarkVerdict)"),
  ],
  [
    '删掉媒体库的内容源筛选',
    (s) => s.replace(/\s*<NativeSelect\s+testId="media-watermark-verdict-select"[\s\S]*?options=\{watermarkVerdictOptions\}\s*\/>/, ''),
  ],
  [
    '把四选项拆成写死两态（丢单一真源）',
    (s) => s.replace('WATERMARK_VERDICTS.map(', '([0, 2]).map('),
  ],
  [
    '装回 h-7 text-[11px] 覆写（11px 不在 style.md 刻度内）',
    (s) => s.replace('testId="media-sort-select"', 'testId="media-sort-select" triggerClassName="h-7 text-[11px]"'),
  ],
]

let teethOk = 0
for (const [name, mutate] of teeth) {
  const mutated = mutate(code)
  if (mutated === code) {
    console.log(`  FAIL tooth: ${name} → 变异未生效（脚本自身失效）`)
    process.exitCode = 1
    continue
  }
  const r = inspect(mutated)
  if (r.ok) {
    console.log(`  FAIL tooth: ${name} → 变异后仍 PASS（判据无牙）`)
    process.exitCode = 1
  } else {
    teethOk += 1
    console.log(`  PASS tooth: ${name} → FAIL`)
  }
}
console.log(`PASS teeth ${teethOk}/${teeth.length}`)
if (teethOk !== teeth.length) process.exitCode = 1
