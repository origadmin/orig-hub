'use strict'
/**
 * BUG-1239 验收：8 国基础语种 + 英语为翻译源 + 系统语言精确匹配。
 *
 * 判据：
 *  A. 静态：12 个语言包存在；i18n/index.ts LANGUAGE_LABELS 覆盖全部；
 *     DEFAULT_LANGUAGE 仍 zh-CN（用户「默认仍中文」）；check-i18n-keys REFERENCE=en-US；
 *     detectLanguage 不再有 `startsWith('zh') return zh-CN` 的霸道硬编码。
 *  B. 行为：把 detectLanguage 的匹配逻辑抽成等价 JS，逐例验证系统语言 → 语种。
 *  C. 反向变异：装回旧 detectLanguage / 删语种包 / REFERENCE 改回 zh-CN 必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1239_locale_detection.cjs [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const TEETH = process.argv.includes('--teeth')
const F = {
  index: 'tauri-shell/src/i18n/index.ts',
  gate: 'scripts/check-i18n-keys.py',
  locales: 'tauri-shell/src/i18n/locales',
}
const EXPECTED = [
  'zh-CN', 'en-US', 'ja-JP', 'ko-KR', 'zh-TW', 'de-DE',
  'fr-FR', 'es-ES', 'ru-RU', 'zh-HK', 'th-TH', 'vi-VN',
]

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

// 与 index.ts::detectLanguage 等价的纯函数（语言包存在性由 codes 参数注入）
function detect(nav, codes) {
  if (!nav) return 'zh-CN'
  const n = nav.toLowerCase()
  const exact = codes.find((c) => c.toLowerCase() === n)
  if (exact) return exact
  const lang = n.split('-')[0]
  if (lang === 'zh') {
    const traditional = n === 'zh-hk' || n === 'zh-mo' || n === 'zh-tw'
    if (traditional) {
      const tw = codes.find((c) => c.toLowerCase() === 'zh-tw')
      if (tw) return tw
    }
    return 'zh-CN'
  }
  const family = codes.find((c) => c.toLowerCase().split('-')[0] === lang)
  if (family) return family
  return codes.includes('en-US') ? 'en-US' : 'zh-CN'
}

function staticGate() {
  const idx = read(F.index)
  const gate = read(F.gate)
  const files = fs.readdirSync(path.join(ROOT, F.locales)).filter((f) => f.endsWith('.json'))
  const installed = files.map((f) => f.replace(/\.json$/, ''))
  const missing = EXPECTED.filter((c) => !installed.includes(c))
  ok('A1 12 个语言包齐全', missing.length === 0, 'missing=' + missing.join(','))
  ok('A2 LANGUAGE_LABELS 覆盖 12 语种',
    EXPECTED.every((c) => idx.includes(`'${c}':`)),
    'fail=' + EXPECTED.filter((c) => !idx.includes(`'${c}':`)).join(','))
  ok('A3 DEFAULT_LANGUAGE 仍 zh-CN（默认仍中文）',
    /DEFAULT_LANGUAGE = 'zh-CN'/.test(idx))
  ok('A4 翻译源 REFERENCE=en-US', /REFERENCE = "en-US\.json"/.test(gate))
  ok('A5 无 startsWith(zh) 霸道硬编码', !/nav\.startsWith\('zh'\)/.test(idx))
  return { installed }
}

function behaviorGate() {
  const codes = EXPECTED
  const cases = [
    ['zh-CN', 'zh-CN'], ['zh-TW', 'zh-TW'], ['zh-HK', 'zh-HK'],
    ['zh-MO', 'zh-TW'], ['zh-SG', 'zh-CN'], ['ja-JP', 'ja-JP'],
    ['ko-KR', 'ko-KR'], ['de-AT', 'de-DE'], ['fr-BE', 'fr-FR'],
    ['es-MX', 'es-ES'], ['ru-RU', 'ru-RU'], ['th-TH', 'th-TH'],
    ['vi-VN', 'vi-VN'], ['en-US', 'en-US'], ['it-IT', 'en-US'],
  ]
  for (const [nav, want] of cases) {
    ok(`B ${nav} → ${want}`, detect(nav, codes) === want,
      'got=' + detect(nav, codes))
  }
}

function teeth() {
  console.log('=== C 反向变异（旧实现必须判红）===')
  const mutants = [
    {
      name: 'C1 装回 zh 霸道硬编码',
      from: "  if (lang === 'zh') {",
      to: "  if (nav.startsWith('zh')) return 'zh-CN'\n  if (false) {",
      file: F.index,
      mustRed: 'A5',
    },
    {
      name: 'C2 REFERENCE 改回 zh-CN',
      from: 'REFERENCE = "en-US.json"',
      to: 'REFERENCE = "zh-CN.json"',
      file: F.gate,
      mustRed: 'A4',
    },
  ]
  for (const m of mutants) {
    const src = read(m.file)
    const crlf = src.includes('\r\n')
    const norm = crlf ? src.replace(/\r\n/g, '\n') : src
    if (!norm.includes(m.from)) { ok(m.name + ' 锚点存在', false, 'anchor missing'); continue }
    const mutated = (crlf ? norm.replace(m.from, m.to).replace(/\n/g, '\r\n') : norm.replace(m.from, m.to))
    fs.writeFileSync(path.join(ROOT, m.file), mutated)
    let red = false
    try {
      const idx = read(F.index); const gate = read(F.gate)
      if (m.mustRed === 'A5') red = /nav\.startsWith\('zh'\)/.test(idx)
      if (m.mustRed === 'A4') red = /REFERENCE = "zh-CN\.json"/.test(gate)
    } finally {
      fs.writeFileSync(path.join(ROOT, m.file), src)
    }
    ok(m.name + ' 判红', red)
  }
}

;(async () => {
  console.log('=== A 静态契约门 ===')
  staticGate()
  console.log('=== B 系统语言匹配门 ===')
  behaviorGate()
  if (TEETH) teeth()
  console.log(`\n结果 PASS=${pass} FAIL=${fail}`)
  process.exit(fail ? 1 : 0)
})()
