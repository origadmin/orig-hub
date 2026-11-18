'use strict'

/**
 * BUG-952 acceptance: 缓存入库 fromStart 落位号口径必须统一 —— 徽标、集行预测、后端落点
 * 三处都必须等于「标题集号最小提示 minHint 起递推」，不得再出现「徽标 EP1 / 集行 EP2 / 标题第2集」
 * 这种内部不一致。
 *
 * 修复点（BUG-952）：
 *   - 纯函数 `domains/tg/ingestLanding.ts::ingestRowLanding` 抽出，fromStart 起点 = (hasHints?minHint:1)+index；
 *   - 弹窗顺序行徽标 `seqNo` 改用该纯函数（与集行 `epText` 同源）；
 *   - `submit` 在 fromStart 时按行下发 `episodeOverrides = minHint + i`，让后端 `append_slot` 的
 *     `override_no` 落到与徽标/集行一致的真值（手工改过的行保留）。
 *
 * 判定真源：
 *   - docs/standards/ingest-dialog-standard.md:181 反向证伪条款：「逐行集号改回纯行序 `i+1`」
 *     必须 FAIL，断言「标题含 EP3 的行落位号 = 3」。
 *   - docs/standards/ui-entries.md:152：顺序行徽标 = 真实落位号（`EP N`）。
 *
 * 为什么是纯模块测试：落位逻辑现收口在 `ingestLanding.ts`（无 React / 无 DOM）。
 * 验收脚本 bundle 产品同款模块，喂真实形状数据。`--teeth` 把 fromStart 路径换回旧实现
 * （纯行序 `i+1`，忽略 minHint），必须让 F1/F6 转红；否则判据没牙。
 *
 * Run:      node verify/accept_ingest_landing_bug952.cjs
 * Falsify:  node verify/accept_ingest_landing_bug952.cjs --teeth   (expect exit 1)
 */

const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'ingestLanding.ts')
const TSPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug952-')),
    'ingestLanding.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const mod = loadModule()
const { ingestRowLanding } = mod

/**
 * 旧实现（BUG-952 修复前）：fromStart 无视标题集号提示，纯行序 `i + 1`；
 * append / custom 与修复后一致（这两条路径不在本次缺陷范围内）。
 */
function legacyIngestRowLanding(p) {
  const base =
    p.numbering === 'append'
      ? p.chosenEpisodeCount + p.index + 1
      : p.numbering === 'custom'
        ? p.effStartNoNum + p.index
        : p.index + 1 // BUG-952 缺陷点：忽略 hasHints / minHint
  return p.override ?? base
}

/** 真实接线路径；teeth 下把「fromStart 且有标题提示」这条换成旧实现，制造红。 */
function land(p) {
  if (TEETH && p.numbering === 'fromStart' && p.hasHints) {
    return legacyIngestRowLanding(p)
  }
  return ingestRowLanding(p)
}

const results = []
function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail: detail || '' })
}

// --- F1: fromStart + 标题含 EP3 提示 → 首行落位 = minHint(3) -----------------
{
  const rows = [0, 1, 2].map((i) =>
    land({ numbering: 'fromStart', index: i, hasHints: true, minHint: 3, effStartNoNum: 1, epMaxInSeason: 0, chosenEpisodeCount: 0 }),
  )
  check('F1', 'fromStart 标题含 EP3 提示：首行落位=3，逐行 3/4/5（非 1/2/3）',
    rows[0] === 3 && rows[1] === 4 && rows[2] === 5,
    `rows=[${rows.join(',')}]`)
}

// --- F2: fromStart 无标题提示 → 退化为 1 起递推（与旧行为兼容） ---------------
{
  const rows = [0, 1, 2].map((i) =>
    land({ numbering: 'fromStart', index: i, hasHints: false, minHint: 1, effStartNoNum: 1, epMaxInSeason: 0, chosenEpisodeCount: 0 }),
  )
  check('F2', 'fromStart 无标题提示：落位 1/2/3（退化行为不变）',
    rows[0] === 1 && rows[1] === 2 && rows[2] === 3,
    `rows=[${rows.join(',')}]`)
}

// --- F3: append 接在已有最大集号之后 ----------------------------------------
{
  const rows = [0, 1, 2].map((i) =>
    land({ numbering: 'append', index: i, hasHints: false, minHint: 1, effStartNoNum: 1, epMaxInSeason: 7, chosenEpisodeCount: 7 }),
  )
  check('F3', 'append 模式（已 7 集）：落位 8/9/10（接在末尾之后）',
    rows[0] === 8 && rows[1] === 9 && rows[2] === 10,
    `rows=[${rows.join(',')}]`)
}

// --- F4: custom 从自定义起始号递推 ------------------------------------------
{
  const rows = [0, 1, 2].map((i) =>
    land({ numbering: 'custom', index: i, hasHints: false, minHint: 1, effStartNoNum: 5, epMaxInSeason: 0, chosenEpisodeCount: 0 }),
  )
  check('F4', 'custom 模式（起始 5）：落位 5/6/7',
    rows[0] === 5 && rows[1] === 6 && rows[2] === 7,
    `rows=[${rows.join(',')}]`)
}

// --- F5: 逐行 override 永远优先于递推（BUG-902-B 不回归） --------------------
{
  const got = land({ numbering: 'fromStart', index: 0, hasHints: true, minHint: 3, effStartNoNum: 1, epMaxInSeason: 0, chosenEpisodeCount: 0, override: 9 })
  check('F5', 'fromStart 手工改过的行 override=9 优先（不随递推变 3）',
    got === 9,
    `got=${got}`)
}

// --- F6: 标准反向证伪条款（ingest-dialog-standard.md:181） ------------------
// 「标题含 EP3 的行落位号 = 3」：修复后成立；teeth 下旧实现给 1 → 必败。
{
  const got = land({ numbering: 'fromStart', index: 0, hasHints: true, minHint: 3, effStartNoNum: 1, epMaxInSeason: 0, chosenEpisodeCount: 0 })
  check('F6', '标准:181 反向证伪断言「标题含 EP3 的行落位号 = 3」',
    got === 3,
    `got=${got}`)
}

// --- S1/S2/S3: 静态接线 ----------------------------------------------------
// BUG-1051 起徽标/落点真源从 `ingestRowLanding/seqNo/mergedOverrides` 迁到
// `buildLandingRows → landingRows[].episodeNo → landingOverrides` 单一真源（更早的重构，
// 本脚本旧判据钉死已删除的实现细节而存量 FAIL）。BUG-1052 后集行/forecast/help 也从同一
// previewEps 派生。判据更新为「语义等价的新真源」，继续守住 BUG-952：徽标=集行=后端落点。
{
  const src = fs.readFileSync(TSPANEL, 'utf8')
  const imported = /from ['"]\.\.\/domains\/tg\/ingestLanding['"]/.test(src) &&
    /buildLandingRows/.test(src) && /landingOverrides/.test(src)
  check('S1', 'TgPanel 从 ingestLanding 导入 buildLandingRows + landingOverrides（新真源）',
    imported, imported ? 'ok' : 'import missing')
}
{
  const src = fs.readFileSync(TSPANEL, 'utf8')
  const noHardcode = !/effNumbering === 'fromStart' \? i \+ 1/.test(src) // 旧硬编码写法
  const usesRows = /landNo = r\.episodeNo/.test(src) && /r\.kind === 'video'/.test(src)
  check('S2', '徽标读 landingRows[].episodeNo（单一真源），无 fromStart 硬编码 i+1 残留',
    noHardcode && usesRows, `noHardcode=${noHardcode} usesRows=${usesRows}`)
}
{
  const src = fs.readFileSync(TSPANEL, 'utf8')
  const hasOverride = /const episodeOverrides = landingOverrides\(landingRows\)/.test(src)
  const usesRows = /landingRows,/.test(src) && /explicitNumbering:\s*true/.test(src)
  check('S3', 'submit 下发 landingRows + landingOverrides（让后端落点与徽标一致）',
    hasOverride && usesRows, `hasOverride=${hasOverride} usesRows=${usesRows}`)
}

// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.id}] ${r.name}${r.detail ? '  <- ' + r.detail : ''}`)
}
console.log(`\nSUMMARY checks=${results.length} failed=${failed.length}${TEETH ? ' (teeth mode)' : ''}`)

if (TEETH) {
  const redIds = failed.map((f) => f.id)
  // BUG-952 的牙：至少 F1（首行落位）+ F6（标准反向证伪）必须转红。
  const requiredRed = ['F1', 'F6'].filter((id) => redIds.includes(id))
  if (requiredRed.length >= 2) {
    console.log(`FALSIFY OK: restoring the legacy pure-row-seq landing turns ${redIds.length} criteria red ` +
      `(${redIds.join(',')}); the criteria have teeth`)
    process.exit(1) // 预期红：反向证伪必须 FAIL+exit1
  }
  console.error(`FALSIFY FAILED: legacy landing still passed required criteria (failed=${failed.length}); criteria lost their teeth`)
  process.exit(3)
}
if (failed.length) process.exit(1)
console.log('OK - BUG-952 fromStart landing number is unified across badge / row forecast / backend override')
