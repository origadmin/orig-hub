#!/usr/bin/env node
'use strict'

/**
 * BUG-857 验收：`check_ui_entries.py` 必须真的绿，而且必须**证明它会红**。
 *
 * 缺陷形态（修复前实测）：门禁长期红 —— 「773 个入口 / 未登记 109 / FAIL」。
 * 长期红 ⇒ 提交者只能选择忽略它 ⇒ 「新增未登记 testid」这个唯一要拦的行为不再被拦
 * （BUG-604 曾因 testid 改名未迁移验收脚本造成 106 个脚本失效，正是这条门禁要防的场景）。
 *
 * 断言：
 *   S1 门禁真实绿：`check_ui_entries.py` 退出码 0 且输出「未登记 0」+ OK 文案
 *   S2 门禁自检绿：`--self-test` 四种情形各自结论正确（存量豁免/已登记/模板前缀/未登记）
 *   S3 存量补登记真的在表里：BUG-857 段落存在且行数 = 109（不是「数字对但表是空的」）
 *   S4 反向证伪：临时删掉一条登记行 ⇒ 门禁必须退出码 1 且「未登记 1」（禁恒绿）
 *   S5 夹具自清：复原后门禁重新为绿、文件与运行前逐字节一致（残留 = 0）
 *
 * 用法：node tauri-shell/verify/verify_bug857_ui_entries.cjs
 * 退出码：0 = 全过；1 = 有 FAIL；2 = 运行错误
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const SCRIPT = path.join('scripts', 'check_ui_entries.py')
const REGISTRY = path.join(ROOT, 'docs', 'standards', 'ui-entries.md')
const PY = process.env.PYTHON || 'python'

let checks = 0
let failed = 0
function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

function runGate(extra = []) {
  const r = spawnSync(PY, [SCRIPT, ...extra], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
  })
  return {
    status: r.status,
    out: `${r.stdout || ''}${r.stderr || ''}`.trim(),
  }
}

function digest(buf) {
  return require('node:crypto').createHash('sha256').update(buf).digest('hex')
}

function main() {
  // ── S1：门禁真实绿 ────────────────────────────────────────────────
  const base = runGate()
  ok(
    'S1 门禁退出码 0 且「未登记 0」',
    base.status === 0 && /未登记 0/.test(base.out),
    `status=${base.status} tail=${base.out.split('\n').slice(-2).join(' | ')}`,
  )
  ok(
    'S1b 门禁给出 OK 文案（不是只靠退出码）',
    /check_ui_entries: OK/.test(base.out),
    '',
  )

  // ── S2：门禁自检 ──────────────────────────────────────────────────
  const st = runGate(['--self-test'])
  ok(
    'S2 门禁 --self-test 全过（四种情形结论正确）',
    st.status === 0 && /self-test: OK/.test(st.out),
    `status=${st.status}`,
  )

  // ── S3：存量补登记真的在表里 ──────────────────────────────────────
  const text = fs.readFileSync(REGISTRY, 'utf8')
  const marker = '## 存量补登记（BUG-857，一次性清零）'
  const at = text.indexOf(marker)
  ok('S3 BUG-857 补登记段落存在', at >= 0, at >= 0 ? `offset=${at}` : 'missing')
  let rows = 0
  if (at >= 0) {
    // 只数本段：原先 `text.slice(at)` 一直数到 EOF，任何后续批次的登记都会把
    // 计数顶高、让本断言假红（BUG-862 加 4 行时即命中）。段落边界 = 下一个
    // 二级标题 `## `（各批 `### ` 小节仍是本段内部）。
    const tail = text.slice(at)
    const nextH2 = tail.indexOf('\n## ', 1)
    const section = nextH2 >= 0 ? tail.slice(0, nextH2) : tail
    for (const line of section.split('\n')) {
      const m = line.match(/^\|\s*`([^`]+)`\s*\|/)
      if (m) rows += 1
    }
  }
  ok('S3b 补登记行数 = 109', rows === 109, `rows=${rows}`)
  const m = base.out.match(/登记 (\d+)/)
  ok(
    'S3c 门禁统计的登记数 ≥ 250（基线 141 + 补登记 109）',
    m && Number(m[1]) >= 250,
    `登记=${m ? m[1] : 'n/a'}`,
  )

  // ── S4：反向证伪（临时删一行 ⇒ 必须红）─────────────────────────────
  const original = fs.readFileSync(REGISTRY)
  const before = digest(original)
  const victim = 'episode-skip-track'
  let mutated = false
  try {
    const keep = original
      .toString('utf8')
      .split('\n')
      .filter((l) => !l.includes('`' + victim + '`'))
      .join('\n')
    if (keep === original.toString('utf8')) {
      ok('S4 反向证伪（找不到要删的登记行，无法验牙）', false, `victim=${victim}`)
    } else {
      fs.writeFileSync(REGISTRY, keep, 'utf8')
      mutated = true
      const red = runGate()
      ok(
        `S4 删掉 \`${victim}\` 的登记行 ⇒ 门禁必须红（未登记 1）`,
        red.status === 1 && /未登记 1/.test(red.out),
        `status=${red.status}`,
      )
    }
  } finally {
    if (mutated || digest(fs.readFileSync(REGISTRY)) !== before) {
      fs.writeFileSync(REGISTRY, original)
    }
  }

  // ── S5：夹具自清 ──────────────────────────────────────────────────
  ok(
    'S5 复原后文件逐字节一致（sha256）',
    digest(fs.readFileSync(REGISTRY)) === before,
    '',
  )
  const after = runGate()
  ok(
    'S5b 复原后门禁重新为绿（残留 = 0）',
    after.status === 0 && /未登记 0/.test(after.out),
    `status=${after.status}`,
  )

  console.log(`\n${checks - failed}/${checks} checks passed`)
  process.exit(failed === 0 ? 0 : 1)
}

try {
  main()
} catch (e) {
  console.error('ERR', e)
  process.exit(2)
}
