#!/usr/bin/env node
'use strict'
/**
 * BUG-1202 验收：新增播放区间必须追加到尾部，不补前面的空缺。
 *
 * 用户截图：已有区间在中后段（暗红跳过段在右侧），点新增却把新区间插到最左。
 * 根因：SkipSegmentEditor.add() 取 gaps[0]（第一个跳过段）来补 ⇒ 插到前面。
 * 修复：nextAppendSegment() 取现有区间按时间的最大 end 作为新段起点。
 *
 * A 静态：add() 不再读 gaps[0]；新增经 nextAppendSegment；纯函数按时间 max 而非数组末项。
 * B 纯函数：CDP 页面 import 生产模块，逐 case 验 nextAppendSegment（含乱序/空 end/到片尾）。
 * T 反向突变：装回 gaps[0] 补空缺、改成数组末项，静态门必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1202_append_segment.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1202_UI || 'http://127.0.0.1:5180/'
const FILE = path.join(ROOT, 'src/components/media/SkipSegmentEditor.tsx')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}
const src = () => fs.readFileSync(FILE, 'utf8')
function fnBody(s) {
  const m = s.match(/export function nextAppendSegment[\s\S]*?\n\}/)
  return m ? m[0] : ''
}

function staticGate() {
  console.log('\n[A 静态门]')
  const s = src()
  const body = fnBody(s)
  ok('A1 纯函数 nextAppendSegment 已导出', /export function nextAppendSegment/.test(s))
  ok('A2 add() 经 nextAppendSegment，不再读 gaps[0]',
    /nextAppendSegment\(segments,\s*endOf,\s*D\)/.test(s) && !/const g = gaps\[0\]/.test(s))
  ok('A3 gaps 已移除（不再有补空缺逻辑）', !/const gaps\s*:/.test(s))
  ok('A4 纯函数按时间取 max（reduce/max），非数组末项',
    /reduce\(/.test(body) && /Math\.max/.test(body) && !/segments\.at\(-1\)/.test(body))
  ok('A5 零段默认整集全播', /if \(!segments\.length\) return \{ start: '', end: '' \}/.test(body))
}

const CASES = [
  // name, segments, endOf 映射, duration, expStart, expEnd
  ['零段 ⇒ 整集全播', [], {}, 916, '', ''],
  ['单段 0→300 ⇒ 新段起点 300',
    [{ start: '0', end: '300' }], { 300: 300 }, 916, '300', ''],
  ['两段顺序 0→120 / 120→400 ⇒ 起点 400',
    [{ start: '0', end: '120' }, { start: '120', end: '400' }], { 120: 120, 400: 400 }, 916, '400', ''],
  ['乱序段 0→120 / 400→600 / 120→400 ⇒ 按时间 max=600（非数组末项 400）',
    [{ start: '0', end: '120' }, { start: '400', end: '600' }, { start: '120', end: '400' }],
    { 120: 120, 600: 600, 400: 400 }, 916, '600', ''],
  ['末段 end 空 ⇒ 取片尾 D，已到片尾 ⇒ 给空段',
    [{ start: '0', end: '' }], { '': 916 }, 916, '', ''],
  ['无时长(D=null) + 末段 end=90 ⇒ 起点 90',
    [{ start: '0', end: '90' }], { 90: 90 }, null, '90', ''],
]

async function pureGate() {
  console.log('\n[B 纯函数门]')
  let b
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1000, height: 700 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 800 })
    const rows = await p.evaluate(async (cases) => {
      const mod = await import('/src/components/media/SkipSegmentEditor.tsx')
      const fn = mod.nextAppendSegment
      if (typeof fn !== 'function') return { err: 'nextAppendSegment not exported' }
      return {
        rows: cases.map((c) => {
          const [name, segs, endMap, D, expStart, expEnd] = c
          const endOf = (g) => endMap[g.end] ?? 0
          const got = fn(segs, endOf, D)
          return {
            name,
            pass: got.start === expStart && got.end === expEnd,
            got, exp: { start: expStart, end: expEnd },
          }
        }),
      }
    }, CASES)
    if (rows.err) { ok('B0 纯函数可导入', false, rows.err); return }
    for (const r of rows.rows) {
      ok('B ' + r.name, r.pass,
        `got ${JSON.stringify(r.got)} / exp ${JSON.stringify(r.exp)}`)
    }
  } catch (e) {
    ok('B 真机可达', false, String(e))
  } finally { if (b) await b.close() }
}

function teeth() {
  console.log('\n[T 反向突变门]')
  const s = src()
  const oldGaps = s.replace(
    /onChange\(\[\.\.\.segments, nextAppendSegment\(segments, endOf, D\)\]\)/,
    'onChange([...segments, { start: String(gaps[0].start), end: String(gaps[0].end) }])')
  ok('T1 装回 gaps[0] 补空缺会被 A2 判红',
    oldGaps !== s && /const g = gaps\[0\]|gaps\[0\]\.start/.test(oldGaps)
      && !/nextAppendSegment\(segments, endOf, D\)/.test(oldGaps))
  const oldLast = fnBody(s).replace(
    /segments\.reduce\([\s\S]*?\), 0\)/,
    'segments[segments.length - 1]')
  ok('T2 改成数组末项（而非时间 max）会被 A4 判红',
    oldLast !== fnBody(s) && !/reduce\(/.test(oldLast))
}

staticGate()
pureGate().then(() => teeth()).then(() => {
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} ===`)
  if (fail) process.exitCode = 1
})
