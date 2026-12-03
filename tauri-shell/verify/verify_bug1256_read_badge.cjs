'use strict'
/**
 * BUG-1256 静态契约门：TG 采集规则行「已读」徽标必须与 +N / 命中条数 / 完成徽标
 * 同源代码的 hover 让位，不能被绝对定位动作层（编辑/✓/✗）压住。
 *
 * 判据：
 *  A1 已读徽标接 transition + group-hover/group-focus-within/active 三态 opacity-0
 *  A2 动作层与三颗按钮的 testid 保留（零功能删除）
 *  A3 内容区 pr-[100px] 让位与命中条数徽标让位不回退
 *  C  反向变异：把已读徽标装回纯静态 className 必须判红
 *
 * 用法：node tauri-shell/verify/verify_bug1256_read_badge.cjs [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const F = 'tauri-shell/src/components/TgPanel.tsx'
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function spanSeg(d, testid) {
  const i = d.indexOf(`data-testid="${testid}"`)
  if (i < 0) return ''
  const j = d.indexOf('</span>', i)
  return d.slice(i, j < 0 ? i + 600 : j + 7)
}

const OLD = 'className="shrink-0 rounded-md border border-border-subtle px-1.5 py-0.5 text-[12px] text-muted"'
// CRLF 兼容：先统一 \n 再做正则/替换，写回时按原 EOL 还原（Edit 写 CRLF 的坑）。
const YIELD_RE = /className=\{cn\(\s*'shrink-0 rounded-md border border-border-subtle px-1\.5 py-0\.5 text-\[12px\] text-muted transition-opacity',\s*'group-hover:opacity-0 group-focus-within:opacity-0',\s*active && 'opacity-0',\s*\)\}/

function inspect(d) {
  const readSeg = spanSeg(d, 'tg-filter-read-badge')
  const hitsSeg = spanSeg(d, 'tg-filter-hits-count')
  return {
    // A1：已读徽标从类字符串改为 cn(...) 且三态让位齐全
    readYields:
      readSeg.length > 0 &&
      YIELD_RE.test(readSeg) &&
      !readSeg.includes(OLD),
    // A2：动作层 + 三颗按钮仍在，不因修重叠而删功能
    actionsIntact:
      d.includes('data-testid="tg-filter-row-actions"') &&
      d.includes('absolute right-0 top-0') &&
      ['tg-filter-edit', 'tg-filter-done', 'tg-filter-remove']
        .every((id) => d.includes(`data-testid="${id}"`)),
    // A3：标题让位与命中条数徽标让位不回退
    noRegression:
      d.includes("'pr-[100px]'") &&
      hitsSeg.includes('group-hover:opacity-0') &&
      hitsSeg.includes('group-focus-within:opacity-0'),
  }
}

function teeth() {
  console.log('=== C 反向变异（装回旧实现必须判红）===')
  const src = read(F)
  const crlf = src.includes('\r\n')
  const norm = crlf ? src.replace(/\r\n/g, '\n') : src
  if (!YIELD_RE.test(norm)) {
    ok('C0 变异锚点存在', false, 'yield anchor missing')
    return
  }
  const mutant = norm.replace(YIELD_RE, OLD)
  fs.writeFileSync(path.join(ROOT, F), crlf ? mutant.replace(/\n/g, '\r\n') : mutant)
  let red = []
  try {
    const g = inspect(read(F))
    if (!g.readYields) red.push('A1')
  } finally {
    fs.writeFileSync(path.join(ROOT, F), src)
  }
  ok('C1 装回已读徽标常驻 → A1 判红', red.includes('A1'), 'red=' + JSON.stringify(red))
}

;(async () => {
  const g = inspect(read(F))
  ok('A1 已读徽标三态让位（hover/focus/active）', g.readYields)
  ok('A2 动作层与三颗按钮保留', g.actionsIntact)
  ok('A3 标题与命中条数让位不回退', g.noRegression)
  if (TEETH) teeth()
  console.log(`总计: PASS=${pass} FAIL=${fail}`)
  if (fail) process.exitCode = 1
})()
