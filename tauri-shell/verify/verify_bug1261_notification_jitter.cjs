#!/usr/bin/env node
'use strict'
/**
 * BUG-1261 / BUG-1276 验收：组缺口与缓存缺失不得互相顶替。
 *
 * ## 判决变更（2026-12-04 用户第四轮 NG）
 *
 * BUG-1261 当时的处置是「拆成两条通知」：`series-cache-missing`（分集无字节）
 * 与 `series-gap`（组清单未归位）。用户随后判定后者根本不该是通知：
 * 「组内共 60 条，已编入 5 条，缺 4 条 逻辑有严重问题。主版本完整，确实的应该是
 * 补充源，弹窗影响观感和流程……所有视频可播放且完整 → 弹窗告诉你视频有缺失？」
 *
 * 所以「两条通知互相顶替」这个缺陷**由构造消除**：只剩一条通知（真·不可播）。
 * 2026-12-08 BUG-1306 用户裁定组缺口提示「移除并撤档」，详情内联行也已删除。
 * 本判据随之改为「一条通知 + 零组缺口 UI」的静态守卫 —— 原真栈通知序列探针已无观测对象。
 *
 *   S1 分集无字节仍走通知（series-cache-missing）
 *   S2 组缺口**不再**推通知（无 series-gap / 无 gapBar 文案进 pushNotification）
 *   S3 组缺口详情提示已撤档（无 series-gap-inline / 无 series-recache-gap）
 *   S4 规格登记 BUG-1261 / BUG-1276 约束
 *   牙齿：把组缺口装回通知必红；装回详情缺口 UI 必红
 *
 * 用法：node verify_bug1261_notification_jitter.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

/** 去注释：源码里写着「不再推 series-gap 通知」这类说明，不能当违规证据。 */
const stripComments = (c) =>
  c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const s1 = (d) =>
  d.includes("id: 'series-cache-missing'") &&
  d.includes("store.dismissNotification('series-cache-missing')")
const s2 = (d) => !d.includes("id: 'series-gap'") && !/pushNotification\(\{[\s\S]{0,400}?gapBar/.test(d)
const s3 = (d) => !/data-testid="series-gap-inline"/.test(d) && !/series-recache-gap/.test(d)

function staticChecks(detail, spec) {
  check('S1 分集无字节仍走通知（series-cache-missing）', s1(detail))
  check('S2 组缺口不再推通知', s2(detail))
  check('S3 组缺口详情提示已撤档', s3(detail))
  check(
    'S4 规格登记 BUG-1261 / BUG-1276 约束',
    /BUG-1261/.test(spec) && /BUG-1276/.test(spec) && /不重置 TTL/.test(spec),
  )
}

function teeth(detail) {
  const withToast = detail.replace(
    'const missingCount =',
    "useStore.getState().pushNotification({ id: 'series-gap', kind: 'warn', message: t('media.series.gapBar', { gap: 1 }) })\n  const missingCount =",
  )
  check('T 牙齿：把组缺口装回通知 ⇒ S2 必红', s2(withToast) === false, '')
  const withInline = detail + '<div data-testid="series-gap-inline"><button data-testid="series-recache-gap">x</button></div>'
  check('T 牙齿：装回详情缺口 UI ⇒ S3 必红', s3(withInline) === false, '')
}

const detail = stripComments(read('tauri-shell/src/components/media/SeriesDetail.tsx'))
const spec = read('docs/design/specs/feature-error-feedback.md')

staticChecks(detail, spec)
if (process.argv.includes('--teeth')) teeth(detail)

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exitCode = fail ? 1 : 0
