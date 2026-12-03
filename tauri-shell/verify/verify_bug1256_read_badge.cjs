'use strict'
/**
 * BUG-1256 静态契约门（复报后改为几何隔离方案）：
 * 「已读」徽标必须放在标题文本区内，与右端绝对定位动作层（编辑/✓/✗）物理隔离。
 *
 * 判据：
 *  A1 已读徽标在 tg-filter-row-label 的 <p> 内、用 inline-flex 小徽标
 *  A2 动作层与三颗按钮的 testid 保留（零功能删除）
 *  A3 已读徽标不再依赖 opacity 让位（不接 group-hover/active opacity-0）
 *  C  反向变异：把徽标装回右端常驻让位形态必须判红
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

const ISOLATED_RE = /data-testid="tg-filter-row-label"[\s\S]{0,900}?data-testid="tg-filter-read-badge"/
const OLD_BLOCK = `data-testid="tg-filter-read-badge"
                                data-filter-id={f.id}
                                className={cn(
                                  'shrink-0 rounded-md border border-border-subtle px-1.5 py-0.5 text-[12px] text-muted transition-opacity',
                                  'group-hover:opacity-0 group-focus-within:opacity-0',
                                  active && 'opacity-0',
                                )}`
const NEW_BLOCK = `data-testid="tg-filter-read-badge"
                                    data-filter-id={f.id}
                                    className="ml-1.5 inline-flex shrink-0 items-center rounded border border-border-subtle px-1 py-0 text-[10px] align-middle text-muted"`

function labelSeg(d) {
  const i = d.indexOf('data-testid="tg-filter-row-label"')
  if (i < 0) return ''
  const j = d.indexOf('data-testid="tg-filter-hits-count"', i)
  return d.slice(i, j < 0 ? i + 1500 : j)
}
function badgeSeg(d) {
  const i = d.indexOf('data-testid="tg-filter-read-badge"')
  return i < 0 ? '' : d.slice(i, d.indexOf('</span>', i) + 7)
}
function inspect(d) {
  const badge = badgeSeg(d)
  return {
    isolated: ISOLATED_RE.test(d) && labelSeg(d).includes('tg-filter-read-badge') && badge.includes('inline-flex'),
    actionsIntact:
      d.includes('data-testid="tg-filter-row-actions"') &&
      d.includes('absolute right-0 top-0') &&
      ['tg-filter-edit', 'tg-filter-done', 'tg-filter-remove']
        .every((id) => d.includes(`data-testid="${id}"`)),
    noOpacityGating: !badge.includes('group-hover:opacity-0') && !badge.includes("active && 'opacity-0'"),
  }
}

function teeth() {
  console.log('=== C 反向变异（装回右端常驻徽标必须判红）===')
  const src = read(F)
  const crlf = src.includes('\r\n')
  const norm = crlf ? src.replace(/\r\n/g, '\n') : src
  if (!norm.includes(NEW_BLOCK)) {
    ok('C0 变异锚点存在', false, 'isolated badge anchor missing')
    return
  }
  const mutant = norm.replace(NEW_BLOCK, OLD_BLOCK)
  fs.writeFileSync(path.join(ROOT, F), crlf ? mutant.replace(/\n/g, '\r\n') : mutant)
  const red = []
  try {
    const g = inspect(read(F))
    if (!g.isolated) red.push('A1')
    if (!g.noOpacityGating) red.push('A3')
  } finally {
    fs.writeFileSync(path.join(ROOT, F), src)
  }
  ok('C1 装回右端徽标 → A1/A3 判红', red.includes('A1') && red.includes('A3'), 'red=' + JSON.stringify(red))
}

const g = inspect(read(F))
ok('A1 已读徽标在标题文本区内（几何隔离）', g.isolated)
ok('A2 动作层与三颗按钮完整', g.actionsIntact)
ok('A3 已读徽标不依赖 opacity 让位', g.noOpacityGating)
if (TEETH) teeth()
console.log(`总计: PASS=${pass} FAIL=${fail}`)
if (fail) process.exitCode = 1
