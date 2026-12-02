#!/usr/bin/env node
/**
 * BUG-1213 下载失败态：静态契约 + 反向证伪（有牙）。
 *
 * 守四条不变量（用户 2026-12-01 裁定）：
 * - 进度条颜色跟随结果状态（失败红 / 停住琥珀 / 在途绿），唯一真源 taskProgressTone；
 * - 列表行与明细 Sheet 用同一派生，禁止各自写死绿条；
 * - 失败原因在主动索取的明细里可读（复用 TaskError 原语），行内仍零错误内容；
 * - 新建下载弹窗三项设置收进同一行，旧卡片堆叠不再表达。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1213_download_failure.cjs
 *   node tauri-shell/verify/verify_bug1213_download_failure.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  progress: 'tauri-shell/src/components/ui/progress.tsx',
  row: 'tauri-shell/src/domains/download/TaskRow.tsx',
  sheet: 'tauri-shell/src/domains/download/DownloadDetailSheet.tsx',
  ingestSheet: 'tauri-shell/src/domains/download/IngestDetailSheet.tsx',
  dialog: 'tauri-shell/src/domains/download/AddDownloadDialog.tsx',
  progDoc: 'docs/standards/download-progress.md',
  rowDoc: 'docs/standards/download-row.md',
}

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

function codeStrip(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

const CHECKS = [
  {
    id: 'C1',
    name: '进度条四档 tone + 状态→tone 单一真源',
    test: (f) => {
      const p = codeStrip(f[REL.progress])
      return /tone\?: 'accent' \| 'success' \| 'warning' \| 'danger'/.test(p)
        && /if \(tone === 'warning'\) return 'bg-warning'/.test(p)
        && /if \(tone === 'danger'\) return 'bg-danger'/.test(p)
        && /if \(status === 'error' \|\| status === 'failed'\) return 'danger'/.test(p)
        && /if \(status === 'interrupted' \|\| status === 'cancelled'\) return 'warning'/.test(p)
    },
  },
  {
    id: 'C2',
    name: '列表行 status 派生 tone 且不再写死绿条',
    test: (f) => {
      const tr = codeStrip(f[REL.row])
      return /const progressTone = taskProgressTone\(status\)/.test(tr)
        && /data-progress-tone=\{progressTone\}/.test(tr)
        && /tone=\{progressTone\}/.test(tr)
        && !/tone="success"/.test(tr)
    },
  },
  {
    id: 'C3',
    name: '下载明细：失败原因可读 + 进度条同源 tone',
    test: (f) => {
      const ds = codeStrip(f[REL.sheet])
      return /<TaskError[\s\S]{0,320}variant="block"/.test(ds)
        && /testId="download-detail-error-summary"/.test(ds)
        && /data-testid="download-detail-progress-fill"/.test(ds)
        && /progressToneClass\(taskProgressTone\(item\.status\)\)/.test(ds)
    },
  },
  {
    id: 'C4',
    name: '两个明细共用 TaskError 原语（禁止第二套错误渲染）',
    test: (f) => /<TaskError/.test(codeStrip(f[REL.ingestSheet]))
      && /<TaskError/.test(codeStrip(f[REL.sheet])),
  },
  {
    id: 'C5',
    name: '新建下载弹窗三项设置收进同一行（testid 保留）',
    test: (f) => {
      const ad = codeStrip(f[REL.dialog])
      const at = ad.indexOf('data-testid="add-dialog-settings-row"')
      if (at < 0) return false
      const block = ad.slice(at, at + 3000)
      return /add-dialog-proxy-source/.test(block)
        && /add-dialog-proxy-badge/.test(block)
        && /checked=\{classify\}/.test(block)
        && /checked=\{overwrite\}/.test(block)
    },
  },
  {
    id: 'C6',
    name: '两份规范同步废掉「固定绿条」旧条款',
    test: (f) => /taskProgressTone/.test(f[REL.progDoc])
      && /旧条款已作废/.test(f[REL.progDoc])
      && /颜色跟随结果状态/.test(f[REL.rowDoc])
      && !/填充色固定 `bg-success`/.test(f[REL.rowDoc]),
  },
]

function runChecks(files) {
  const failed = []
  for (const c of CHECKS) {
    let ok = false
    try { ok = !!c.test(files) } catch (_) { ok = false }
    if (!ok) failed.push(c.id)
  }
  return failed
}

/** 装回旧实现必须判红；锚点不存在也算红（防止 teeth 假绿）。 */
const MUTATIONS = [
  {
    name: 'M1 装回「失败也绿」的填充色映射',
    rel: REL.progress,
    from: "  if (tone === 'danger') return 'bg-danger'",
    to: "  if (tone === 'danger') return 'bg-success'",
    mustRed: ['C1'],
  },
  {
    name: 'M2 列表行写死绿条（回到旧实现）',
    rel: REL.row,
    from: '  const progressTone = taskProgressTone(status)',
    to: "  const progressTone = 'success'",
    mustRed: ['C2'],
  },
  {
    name: 'M3 明细删掉失败原因渲染',
    rel: REL.sheet,
    from: '<TaskError\n              error={item.error}',
    to: '<NoSuchError\n              error={item.error}',
    mustRed: ['C3', 'C4'],
  },
  {
    name: 'M4 明细进度条写死绿条',
    rel: REL.sheet,
    from: 'progressToneClass(taskProgressTone(item.status))',
    to: "'bg-success'",
    mustRed: ['C3'],
  },
  {
    name: 'M5 弹窗退回四块卡片堆叠',
    rel: REL.dialog,
    from: 'data-testid="add-dialog-settings-row"',
    to: 'data-testid="add-dialog-settings-removed"',
    mustRed: ['C5'],
  },
  {
    name: 'M6 规范恢复「固定绿条」条款',
    rel: REL.rowDoc,
    from: '## 2. 下载进度条：颜色跟随结果状态（BUG-1213，2026-12-01 用户裁定）',
    to: '## 2. 下载进度条：绿色（tone="success"）\n\n- 下载/入库传输进度条填充色固定 `bg-success`（绿），**不是** `bg-accent`。',
    mustRed: ['C6'],
  },
]

function main() {
  const teeth = process.argv.includes('--teeth')
  const files = loadFiles()
  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    if (failed.length) { console.log('verify_bug1213_download_failure: FAIL'); process.exit(1) }
    console.log('verify_bug1213_download_failure: OK')
    return
  }
  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点不存在（teeth 假绿）`)
      bad++
      continue
    }
    const mutated = { ...files, [m.rel]: files[m.rel].replace(m.from, m.to) }
    const failed = runChecks(mutated)
    const caught = m.mustRed.every((id) => failed.includes(id))
    console.log(`${caught ? 'ok  ' : 'FAIL'} ${m.name} → 命中 ${failed.join(',') || '无'}`)
    if (!caught) bad++
  }
  console.log(`verify_bug1213_download_failure --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1213_download_failure --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1213_download_failure --teeth: OK')
}

main()
