'use strict'

/**
 * verify_statusbar_no_progress_strip.cjs — 底栏上方不得有第二套进度横条（M15）。
 *
 * 用户 2026-12-02 原话：「底部状态栏上面出现了莫名绿线,没有任何需求要求添加修改这个」
 *
 * 那条绿线是 BUG-004 的**全局聚合进度条**：`h-0.5 w-full` 灰底 + `bg-accent`
 * 填充，进度 = 已完成数 / 列表任务总数。真栈 304 个任务全部完成 ⇒ 100% 铺满，
 * 在深色底上就是一条悬空亮绿横线。它还是重复信息：底栏左侧 `main.status`
 * 已经逐个报出「下载中 / 已暂停 / 已完成 / 失败」四个数字，同源同值。
 *
 * 裁定：整条删除，不改成别的颜色/高度。状态栏只保留定高单行文字。
 *
 * 用法：node tauri-shell/verify/verify_statusbar_no_progress_strip.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'shell', 'MainLayout.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** footer 之前的一段（状态栏上方的区域）。 */
function aboveFooter(code) {
  const at = code.indexOf('data-testid="statusbar"')
  if (at < 0) return null
  return code.slice(Math.max(0, at - 1600), at)
}

function inspect(code) {
  const above = aboveFooter(code)
  return {
    above,
    hasDerived: /const (totalTasks|doneTasks|globalProgress|hasProgressTasks)/.test(code),
    hasStrip: Boolean(above && /bg-accent/.test(above)),
    hasH05: Boolean(above && /h-0\.5/.test(above)),
    ok:
      Boolean(above) &&
      !/const (totalTasks|doneTasks|globalProgress|hasProgressTasks)/.test(code) &&
      !/bg-accent/.test(above) &&
      !/h-0\.5/.test(above),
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

check('状态栏元素存在', got.above !== null)
check('全局进度派生量已删除（totalTasks/doneTasks/globalProgress/hasProgressTasks）', got.hasDerived === false)
check('状态栏上方没有 bg-accent 横条', got.hasStrip === false)
check('状态栏上方没有 h-0.5 的 2px 条', got.hasH05 === false)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '装回 h-0.5 bg-accent 全局进度条',
    (s) =>
      s.replace(
        '<footer',
        '<div className="h-0.5 w-full bg-border-subtle"><div className="h-full bg-accent" style={{ width: "100%" }} /></div>\n          <footer',
      ),
  ],
  [
    '装回 globalProgress 派生量',
    (s) => s.replace('const failed = downloads.filter(', 'const globalProgress = 100\n  const failed = downloads.filter('),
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
