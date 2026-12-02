'use strict'

/**
 * verify_tg_filter_only_missing.cjs — TG 筛选「只看缺失」（M14）。
 *
 * 用户 2026-12-02 原话：「TG插件整体筛选逻辑优化. 当前功能正常了,但是整体流程从
 * 用户角度上来讲是比较繁琐的. 比如某个剧集->1,3,5存在,我需要下载2,4. 但是显示的
 * 是全部. 这条逻辑链目前比较繁琐.」
 *
 * 已确认事实（不是猜）：`ingest()` 下发的 messageIds 本来就只取
 *   `u.members.filter((m) => !m.downloaded)`
 * 也就是说「实际只下缺失」这件事**提交层早就做对了**，唯一的问题是**列表显示全部**：
 * 用户要在 10 条里肉眼找 2 条，而且看不出哪几条会被跳过。
 *
 * 修法：加 `onlyMissing` 开关，让**显示口径**收敛到与提交口径同一个判据
 * （`!m.downloaded`）。它不改提交内容、不改勾选语义、不改任何后端。
 *
 * 判据要点：
 *   1. `visibleUnits` 的过滤条件必须是 `!m.downloaded`（与 ingest 同源，不能另立一套）；
 *   2. 列表渲染必须用 `visibleUnits`（否则开关是死的）；
 *   3. 「全都有字节」的空态必须与「没有命中」分开（BUG-389 纪律）。
 *
 * 用法：node tauri-shell/verify/verify_tg_filter_only_missing.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgFilterPanel.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function visibleUnitsBody(code) {
  const at = code.indexOf('const visibleUnits = useMemo')
  if (at < 0) return null
  const end = code.indexOf('const hiddenByMissing', at)
  return end > at ? code.slice(at, end) : code.slice(at, at + 500)
}

function ingestMissingBody(code) {
  const at = code.indexOf('const groupDescs: IngestGroupDesc[]')
  if (at < 0) return null
  return code.slice(at, at + 600)
}

/** rawTitleOf 函数体——标题原文真源，不得含任何清洗/改写调用。 */
function rawTitleBody(code) {
  const at = code.indexOf('function rawTitleOf(')
  if (at < 0) return null
  const end = code.indexOf('}', at)
  return end > at ? code.slice(at, end + 1) : null
}

function inspect(code) {
  const vu = visibleUnitsBody(code)
  const rawBody = rawTitleBody(code)
  const ing = ingestMissingBody(code)
  /** 标题栏片段（从 `<header` 到 `</header>`）—— 开关必须落在这里。 */
  const headerAt = code.indexOf('tg-filter-back')
  const headerSeg = headerAt < 0 ? '' : code.slice(code.lastIndexOf('<header', headerAt), code.indexOf('</header>', headerAt) + 9)
  /** 副条片段（匹配说明那一条）—— 开关不得落在这里（会撑高整条）。 */
  const matchOnAt = code.indexOf("t('tg.filterMatchOn')")
  const subSeg = matchOnAt < 0 ? '' : code.slice(Math.max(0, code.lastIndexOf('<div', matchOnAt)), matchOnAt + 200)
  return {
    vu,
    ing,
    headerSeg,
    subSeg,
    hasToggle: /data-testid="tg-filter-only-missing"/.test(code),
    hasState: /const \[onlyMissing, setOnlyMissing\]/.test(code),
    filterSameRule: Boolean(vu && /m\.downloaded/.test(vu)),
    listUsesVisible: /visibleUnits\.map\(\(u\)/.test(code),
    emptySplit: /data-testid="tg-filter-all-present"/.test(code),
    ingestSameRule: Boolean(ing && /!m\.downloaded/.test(ing)),
    toggleInHeader: /data-testid="tg-filter-only-missing"/.test(headerSeg),
    toggleInSub: /data-testid="tg-filter-only-missing"/.test(subSeg),
    // BUG-1231：标题 = TG 内容标题原文；折叠行 unitRawTitle 与展开行 hitTitle
    // 共用 rawTitleOf 单一真源；不得存在 M15 的拼接/清洗/集号未知注入。
    rawTitle:
      Boolean(rawBody) &&
      !/guessIngestTitle|cleanTitle|unitTitle|toUpperCase|\.replace\(/.test(rawBody) &&
      /function rawTitleOf\(/.test(code) &&
      /function unitRawTitle\(/.test(code) &&
      /return rawTitleOf\(h\) \?\? `#\$\{h\.messageId\}`/.test(code) &&
      /title: unitRawTitle\(u\)/.test(code) &&
      !/function unitDisplayTitle\(/.test(code) &&
      !/unitDisplayTitle\(u,/.test(code) &&
      !/filterEpisodeUnknown/.test(code),
    ok:
      Boolean(vu && /m\.downloaded/.test(vu)) &&
      /const \[onlyMissing, setOnlyMissing\]/.test(code) &&
      /data-testid="tg-filter-only-missing"/.test(headerSeg) &&
      !/data-testid="tg-filter-only-missing"/.test(subSeg) &&
      /visibleUnits\.map\(\(u\)/.test(code) &&
      /data-testid="tg-filter-all-present"/.test(code) &&
      Boolean(ing && /!m\.downloaded/.test(ing)) &&
      Boolean(rawBody) &&
      !/guessIngestTitle|cleanTitle|unitTitle|toUpperCase|\.replace\(/.test(rawBody) &&
      /function rawTitleOf\(/.test(code) &&
      /function unitRawTitle\(/.test(code) &&
      /title: unitRawTitle\(u\)/.test(code) &&
      !/function unitDisplayTitle\(/.test(code) &&
      !/filterEpisodeUnknown/.test(code),
  }
}

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const code = stripComments(raw)
const got = inspect(code)

check('存在 onlyMissing 状态', got.hasState)
check('存在「只看缺失」开关（tg-filter-only-missing）', got.hasToggle)
check('开关落在标题栏，不占副条（不破坏布局）', got.toggleInHeader && !got.toggleInSub, got.toggleInHeader ? (got.toggleInSub ? 'also in sub bar' : 'header only') : 'not in header')
check('visibleUnits 过滤判据用 m.downloaded', got.filterSameRule, got.vu ? got.vu.replace(/\s+/g, ' ').trim().slice(0, 120) : 'missing')
check('提交侧仍只下发 !m.downloaded（两边同源）', got.ingestSameRule)
check('命中列表渲染走 visibleUnits（开关不是死的）', got.listUsesVisible)
check('「全都有字节」空态与「没有命中」分开', got.emptySplit)
check('单元标题 = TG 原文（hitTitle 唯一出口，零清洗零集号拼接）', got.rawTitle)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '把 visibleUnits 改成不过滤（开关变死按钮）',
    (s) => s.replace(/\(\) => \(onlyMissing \? units\.filter\(\(u\) => u\.members\.some\(\(m\) => !m\.downloaded\)\) : units\)/, '() => units'),
  ],
  [
    '把列表改回 units.map（开关不影响显示）',
    (s) => s.replace('visibleUnits.map((u) => {', 'units.map((u) => {'),
  ],
  [
    '把空态合并回「没有命中」',
    (s) => s.replace('data-testid="tg-filter-all-present"', 'data-testid="tg-filter-no-hits-merged"'),
  ],
  [
    '把开关挪回副条（撑高匹配说明那一条）',
    (s) =>
      s.replace(
        /<button[\s\S]{0,600}?data-testid="tg-filter-only-missing"[\s\S]{0,200}?<\/button>/,
        '',
      ).replace(
        "{filter.label === filter.keyword",
        '<label data-testid="tg-filter-only-missing" />{filter.label === filter.keyword',
      ),
  ],
  [
    'BUG-1231：把标题改回 M15 的清洗剧名+集号拼接（越权改写 TG 原文）',
    (s) => s.replace('title: unitRawTitle(u),', "title: unitDisplayTitle(u, episodeRules, t('tg.filterEpisodeUnknown')),"),
  ],
  [
    'BUG-1231：用 cleanTitle 清洗后的剧名替换原文标题',
    (s) => s.replace('title: unitRawTitle(u),', 'title: unitTitle(u),'),
  ],
  [
    'BUG-1231：让 rawTitleOf 经 guessIngestTitle 清洗（破坏唯一真源）',
    (s) => s.replace('const cap = (h.caption ?? \'\').split(\'\\n\')[0].trim()', 'const cap = guessIngestTitle(h.caption)'),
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
  if (inspect(mutated).ok) {
    console.log(`  FAIL tooth: ${name} → 变异后仍 PASS（判据无牙）`)
    process.exitCode = 1
  } else {
    teethOk += 1
    console.log(`  PASS tooth: ${name} → FAIL`)
  }
}
console.log(`PASS teeth ${teethOk}/${teeth.length}`)
if (teethOk !== teeth.length) process.exitCode = 1
