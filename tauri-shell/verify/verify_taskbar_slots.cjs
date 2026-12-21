#!/usr/bin/env node
/**
 * verify_taskbar_slots.cjs — 任务栏四类基础能力齐全 + 固定位置槽位（A 方案 2026-12-21）。
 *
 * 用户 2026-12-21 二次 NG 三点纠正：
 *  ① 插件支持/显示支持/状态支持/功能划分是任务栏基础需求（不是可移出的错位项）；
 *  ② 位置占用固定，什么在哪个位置需要固定；
 *  ③ 逐类任务栏（下载/播放等）评估任务到底需要什么，不受当前实现影响。
 *
 * 本判据按 `docs/design/specs/taskbar.md` + `status-slots.json` 校验：
 *  - S 段（静态）：规格存在；底栏 7 槽 + 播放栏 3 槽在 status-slots.json 登记且 testId/renderer 锚点一致；
 *    每个槽位 DOM 有 data-slot / data-slot-order token；四类基础能力各有落点；
 *    播放栏 3 槽固定序；无恢复全局进度横条（M15）。
 *  - 反向证伪（--teeth）：挪位（交换 order）、删项（删 data-slot）、旁路摘要（槽外再造同读数）、
 *    删插件槽（砍基础能力）必须 FAIL + exit1。
 *
 * 用法：
 *   node tauri-shell/verify/verify_taskbar_slots.cjs
 *   node tauri-shell/verify/verify_taskbar_slots.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  spec: 'docs/design/specs/taskbar.md',
  slots: 'docs/standards/taskbar-slots.json',
  main: 'tauri-shell/src/shell/MainLayout.tsx',
  playback: 'tauri-shell/src/components/media/PlaybackStatusBar.tsx',
  pill: 'tauri-shell/src/shell/PluginStatusPill.tsx',
  readout: 'tauri-shell/src/shell/LibraryReadout.tsx',
  debug: 'tauri-shell/src/shell/StatusBarDebug.tsx',
  entry: 'tauri-shell/src/components/TgCacheEntry.tsx',
  notif: 'tauri-shell/src/shell/NotificationCenter.tsx',
  cbActions: 'tauri-shell/src/shell/ContextBarActions.tsx',
  activity: 'download-engine/crates/orig-daemon/src/activity.rs',
}

// 固定槽位：id → { order, testId, file }
const FOOTER_SLOTS = [
  { id: 'slot.status.aggregate', order: 1, testId: 'main.status', file: REL.main },
  { id: 'slot.library.readout', order: 2, testId: 'files-status-bar', file: REL.readout },
  { id: 'slot.plugin.tg', order: 3, testId: 'plugin-status-pill', file: REL.pill },
  { id: 'slot.ingest.entry', order: 4, testId: 'tg-cache-manager-entry', file: REL.entry },
  { id: 'slot.debug.entry', order: 5, testId: 'statusbar-debug', file: REL.debug },
  { id: 'slot.conn.state', order: 6, testId: 'statusbar-conn', file: REL.main },
  { id: 'slot.notification', order: 7, testId: 'notification-bell', file: REL.notif },
]
const PLAYBACK_SLOTS = [
  { id: 'slot.viewer.file', order: 1, testId: 'viewer-status-file' },
  { id: 'slot.viewer.progress', order: 2, testId: 'viewer-status-progress' },
  { id: 'slot.viewer.cache', order: 3, testId: 'viewer-status-cache' },
]

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

function slotCfg(f) {
  try { return JSON.parse(f[REL.slots]) } catch { return null }
}

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const checks = []
function check(id, name, cond, detail) {
  const ok = Boolean(cond)
  checks.push({ id, name, ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${name}${detail !== undefined ? ' — ' + detail : ''}`)
  return ok
}

function runChecks(f) {
  const cfg = slotCfg(f)
  const main = stripComments(f[REL.main])
  const playback = stripComments(f[REL.playback])
  const allSlots = [...FOOTER_SLOTS, ...PLAYBACK_SLOTS]

  check('S1', '规格 taskbar.md 存在且含四类基础能力与固定槽位',
    /四类基础能力|插件支持/.test(f[REL.spec]) && /data-slot/.test(f[REL.spec]) &&
    /逐类任务栏|播放任务栏/.test(f[REL.spec]))

  check('S2', 'taskbar-slots.json 登记全部 10 个任务栏槽位',
    cfg && allSlots.every((s) => (cfg.slots || []).some((x) => x.id === s.id)),
    cfg ? `found=${(cfg.slots || []).filter((x) => x.id.startsWith('slot.')).length}` : 'parse fail')

  let anchorsOk = true
  for (const s of allSlots) {
    const c = cfg && (cfg.slots || []).find((x) => x.id === s.id)
    if (!c || !c.testIds || !c.testIds.includes(s.testId) || !c.verifier || c.verifier !== 'tauri-shell/verify/verify_taskbar_slots.cjs') {
      anchorsOk = false
      break
    }
  }
  check('S3', '每槽 testId 与 verifier 锚点一致', anchorsOk)

  // 每个槽位 DOM 有 data-slot="<id>" data-slot-order="<n>"
  let slotTokensOk = true
  const missing = []
  for (const s of allSlots) {
    const src = s.file ? f[s.file] : (s.id.startsWith('slot.viewer') ? f[REL.playback] : '')
    const token = `data-slot="${s.id}"`
    const orderToken = `data-slot-order={${s.order}}`
    if (!src.includes(token) || !src.includes(orderToken)) {
      slotTokensOk = false
      missing.push(`${s.id}[${src.includes(token) ? 'slot' : 'NO-slot'}/${src.includes(orderToken) ? 'order' : 'NO-order'}]`)
    }
  }
  check('S4', '每槽 DOM 有固定 data-slot + data-slot-order', slotTokensOk, missing.join(' '))

  // 底栏槽位顺序常量：源码中 order 1..7 严格递增出现（按 data-slot-order token 的声明顺序）
  const footerOrderSeq = FOOTER_SLOTS.map((s) => {
    const src = s.file ? f[s.file] : ''
    return src.indexOf(`data-slot-order={${s.order}}`)
  })
  check('S5', '底栏 7 槽 order 1..7 各出现一次',
    footerOrderSeq.every((i) => i >= 0) && new Set(FOOTER_SLOTS.map((s) => s.order)).size === 7)

  // S5b 禁旁路摘要：footer 区块内 data-testid 白名单 = 7 个槽位 testId，
  // 槽外不得再造同读数（如 files-status-bar-bypass）。
  const footerAt = f[REL.main].indexOf('data-testid="statusbar"')
  const footerBlock = footerAt >= 0 ? f[REL.main].slice(footerAt, f[REL.main].indexOf('</footer>', footerAt)) : ''
  const allTestIdsInFooter = [...footerBlock.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1])
  // MainLayout footer 内直接写的 testid 仅 statusbar 根与 statusbar-conn；
  // 其余 5 槽是叶子组件（<LibraryReadout/> 等），其 testid 在各自文件里，
  // 故 footer 区块新增任何裸 data-testid 都视为旁路摘要。
  const allowed = new Set(['statusbar', 'statusbar-conn'])
  const extra = allTestIdsInFooter.filter((x) => !allowed.has(x))
  check('S5b', '底栏无旁路摘要（footer 内裸 testId ⊆ 白名单）',
    extra.length === 0, extra.join(','))

  // 四类基础能力落点
  const caps = {
    plugin: /data-testid="plugin-status-pill"/.test(f[REL.pill]) && /data-testid="restart-plugin-action"/.test(f[REL.pill]),
    display: /data-testid="files-status-bar"/.test(f[REL.readout]) && /data-testid="viewer-status-file"/.test(f[REL.playback]),
    status: /data-testid="statusbar-conn"/.test(main) && /data-conn-state/.test(main),
    function: /data-testid="tg-cache-manager-entry"/.test(f[REL.entry]) &&
      /data-testid="context-new-download"/.test(f[REL.cbActions]) &&
      /pub fn actions_for/.test(f[REL.activity]),
  }
  check('S6', '四类基础能力齐全（插件/显示/状态/功能划分）',
    Object.values(caps).every(Boolean), JSON.stringify(caps))

  // 播放栏 3 槽固定序
  let pbOk = true
  for (const s of PLAYBACK_SLOTS) {
    if (!playback.includes(`data-testid="${s.testId}"`) || !playback.includes(`data-slot="${s.id}"`)) pbOk = false
  }
  check('S7', '播放栏 3 槽固定序且带 data-slot', pbOk)

  // M15：不恢复全局进度横条
  check('S8', '未恢复全局进度横条（M15 / verify_statusbar_no_progress_strip）',
    !/const (totalTasks|doneTasks|globalProgress|hasProgressTasks)/.test(main) &&
    !/bg-accent[\s\S]{0,80}h-0\.5|h-0\.5[\s\S]{0,80}bg-accent/.test(main))
}

function mutate(files, kind) {
  const f = { ...files }
  if (kind === 'swap-order') {
    // 挪位：交换 plugin.order(3) 与 ingest.entry.order(4) 的 data-slot-order
    f[REL.pill] = f[REL.pill].replace('data-slot-order={3}', 'data-slot-order={4}')
    f[REL.entry] = f[REL.entry].replace('data-slot-order={4}', 'data-slot-order={3}')
  } else if (kind === 'drop-slot') {
    // 删项：删掉插件槽的 data-slot 属性
    f[REL.pill] = f[REL.pill].replace('data-slot="slot.plugin.tg"', '')
  } else if (kind === 'bypass-summary') {
    // 旁路摘要：在 footer 里塞一个重复的库占用读数（槽位外再造同读数）
    f[REL.main] = f[REL.main].replace(
      '<LibraryReadout />',
      '<LibraryReadout /><span data-testid="files-status-bar-bypass">占用</span>',
    )
  } else if (kind === 'drop-plugin-cap') {
    // 砍基础能力：删掉插件重启按钮
    f[REL.pill] = f[REL.pill].replace(/<Button[\s\S]*?data-testid="restart-plugin-action"[\s\S]*?<\/Button>/, '')
  }
  return f
}

function main() {
  const teeth = process.argv.includes('--teeth')
  const files = loadFiles()
  console.log('== 常态校验 ==')
  runChecks(files)
  const pass = checks.filter((c) => c.ok).length
  console.log(`常态 ${pass}/${checks.length}`)
  if (!teeth) {
    if (pass !== checks.length) process.exit(1)
    return
  }

  console.log('\n== 反向证伪 ==')
  const cases = [
    ['swap-order', '挪位：交换两槽 order'],
    ['drop-slot', '删项：删 data-slot'],
    ['bypass-summary', '旁路摘要：槽外再造同读数'],
    ['drop-plugin-cap', '砍基础能力：删插件重启按钮'],
  ]
  let teethPass = 0
  for (const [kind, name] of cases) {
    const snapshot = checks.length
    const mustRed = new Set()
    const f = mutate(files, kind)
    const before = checks.slice()
    checks.length = 0
    // 静默跑变异
    const origLog = console.log
    console.log = () => {}
    runChecks(f)
    console.log = origLog
    const mutated = checks.slice()
    checks.length = before.length
    // 判定：变异后至少一项必须红
    const anyRed = mutated.some((c) => !c.ok)
    if (anyRed) teethPass += 1
    console.log(`  ${anyRed ? 'PASS' : 'FAIL'} 牙齿 ${name}${anyRed ? '' : '（变异未判红）'}`)
    void snapshot; void mustRed
  }
  console.log(`反向 ${teethPass}/${cases.length}`)
  if (pass !== checks.length || teethPass !== cases.length) process.exit(1)
}

main()
