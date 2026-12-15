#!/usr/bin/env node
/**
 * BUG-1089 按机器播放兼容性：静态契约 + 反向证伪。
 *
 * 沙箱跑不起 WebView2 GUI，这里守代码级不变量：5 个内置样本、真解码判据、
 * localStorage 持久化、设置/媒体库双入口、双语键、UI 入口登记、规格落点。
 * 真机 headful 结论交用户 dev/bin 验收。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1089_machine_playback_probe.cjs
 *   node tauri-shell/verify/verify_bug1089_machine_playback_probe.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  lib: 'tauri-shell/src/lib/playbackCompat.ts',
  comp: 'tauri-shell/src/components/PlaybackCompatStatus.tsx',
  settings: 'tauri-shell/src/components/SettingsPanel.tsx',
  library: 'tauri-shell/src/components/MediaLibraryPanel.tsx',
  state: 'tauri-shell/src/components/media/episodePlayState.tsx',
  main: 'tauri-shell/src/shell/MainLayout.tsx',
  center: 'tauri-shell/src/shell/NotificationCenter.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  ui: 'docs/standards/ui-entries.md',
  spec: 'docs/design/specs/feature-playback.md',
  decision: 'docs/design/decisions/playback-compat-machine-probe-2026-11-19.md',
}

const SAMPLES = ['h264.mp4', 'hevc.mp4', 'av1.mp4', 'h264.ts', 'hevc.mov']
const TIDS = [
  'settings-playback-compat-card',
  'settings-playback-compat-probe',
  'settings-playback-compat-result',
]
const I18N_KEYS = [
  'settings.playbackCompat.title',
  'settings.playbackCompat.hint',
  'settings.playbackCompat.probe',
  'settings.playbackCompat.reprobe',
  'settings.playbackCompat.running',
  'settings.playbackCompat.unchecked',
  'settings.playbackCompat.result',
  'settings.playbackCompat.transcodeHint',
  'settings.playbackCompat.failed',
  'settings.playbackCompat.direct',
  'settings.playbackCompat.transcode',
  'settings.playbackCompat.sampleH264Mp4',
  'settings.playbackCompat.sampleHevcMp4',
  'settings.playbackCompat.sampleAv1Mp4',
  'settings.playbackCompat.sampleH264Ts',
  'settings.playbackCompat.sampleHevcMov',
  'library.playbackCompatReminder.message',
  'library.playbackCompatReminder.detail',
]

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function code(rel, files) {
  return files[rel]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n')
}

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = read(rel)
  return out
}

const CHECKS = [
  {
    id: 'C1',
    name: '5 个内置样本存在、<100KB、URL 与清单逐字一致',
    test: (f) => {
      const s = code(REL.lib, f)
      for (const file of SAMPLES) {
        if (!s.includes(`/samples/compat/${file}`)) return false
        const p = path.join(ROOT, 'tauri-shell/public/samples/compat', file)
        if (!fs.existsSync(p) || fs.statSync(p).size >= 100 * 1024) return false
      }
      return true
    },
  },
  {
    id: 'C2',
    name: '真解码判据 readyState>=2 && videoWidth>0；无 canPlayType 判据',
    test: (f) => {
      const s = code(REL.lib, f)
      return /if \(v\.readyState >= 2 && v\.videoWidth > 0\)/.test(s)
        && !/canPlayType\(/.test(s)
        && /addEventListener\('loadeddata', onReady\)/.test(s)
        && /addEventListener\('error', onError\)/.test(s)
    },
  },
  {
    id: 'C3',
    name: '按机器持久化：版本化 localStorage、逐字段校验、写入广播',
    test: (f) => {
      const s = code(REL.lib, f)
      return /const PLAYBACK_COMPAT_STORAGE_KEY = 'orighub_playback_compat_v1'/.test(s)
        && /r\.version !== 1/.test(s)
        && /localStorage\.setItem\(PLAYBACK_COMPAT_STORAGE_KEY, JSON\.stringify\(report\)\)/.test(s)
        && /window\.dispatchEvent\(new CustomEvent\(PLAYBACK_COMPAT_EVENT\)\)/.test(s)
    },
  },
  {
    id: 'C4',
    name: '设置页入口：卡片 / 检测按钮 / 结果三锚点齐备',
    test: (f) => {
      const s = f[REL.comp]
      return /data-testid="settings-playback-compat-card"/.test(s)
        && /data-testid="settings-playback-compat-probe"/.test(s)
        && /data-testid="settings-playback-compat-result"/.test(s)
        && /<PlaybackCompatStatus \/>/.test(f[REL.settings])
    },
  },
  {
    id: 'C5',
    name: '媒体库无常驻兼容性卡片；首入提醒走通知中心且不进布局流',
    test: (f) => {
      const lib = code(REL.library, f)
      const comp = code(REL.comp, f)
      const ui = f[REL.ui]
      return !/PlaybackCompatStatus/.test(lib)
        && !/library-playback-compat-(card|probe|result)/.test(lib + comp + ui)
        && !/shrink-0 border-b border-border-subtle\/60 px-3 py-2[\s\S]{0,120}PlaybackCompat/.test(lib)
        && /PLAYBACK_COMPAT_REMINDER_KEY/.test(lib)
        && /id: 'playback-compat-first-entry'/.test(lib)
        && /pushNotification\(\{/.test(lib)
        && /library\.playbackCompatReminder\.message/.test(lib)
    },
  },
  {
    id: 'C6',
    name: '18 个 i18n 键双语齐备，结果占位符一致',
    test: (f) => {
      for (const rel of [REL.zh, REL.en]) {
        for (const k of I18N_KEYS) {
          if (!new RegExp('"' + k.replace(/\./g, '\\.') + '"\\s*:\\s*".+"').test(f[rel])) return false
        }
      }
      return /"settings\.playbackCompat\.result": "[^"]*\{direct\}[^"]*\{transcode\}/.test(f[REL.zh])
        && /"settings\.playbackCompat\.result": "\{direct\}[^"]*\{transcode\}/.test(f[REL.en])
    },
  },
  {
    id: 'C7',
    name: '3 个设置入口已登记 ui-entries.md；媒体库卡片入口不得登记',
    test: (f) => TIDS.every((id) =>
      new RegExp('^\\| `' + id + '` \\|[^|]+\\|[^|]+\\|', 'm').test(f[REL.ui])),
  },
  {
    id: 'C8',
    name: '规格与裁定落档：§6.2、版本号、M1/M2/M3/M4 台账，媒体库无常驻入口',
    test: (f) => {
      const spec = f[REL.spec]
      const dec = f[REL.decision]
      return /### 6\.2 按机器播放兼容性自检/.test(spec)
        && /orighub_playback_compat_v1/.test(spec)
        && /readyState >= 2 && videoWidth > 0/.test(dec)
        && /媒体库只做一次性提醒/.test(spec)
        && !/媒体库未检测时显示同功能入口/.test(spec)
        && /## 讨论节点台账/.test(dec)
        && /\|\s*`M1`\s*\|/.test(dec)
        && /\|\s*`M2`\s*\|/.test(dec)
        && /\|\s*`M3`\s*\|/.test(dec)
        && /\|\s*`M4`\s*\|/.test(dec)
    },
  },
  {
    id: 'C9',
    name: '不覆盖后端 directPlayable；本机探测不起 ffmpeg',
    test: (f) => {
      const lib = code(REL.lib, f)
      return /ep\.directPlayable === false \? 'unplayable' : 'playable'/.test(f[REL.state])
        && !/ffmpeg/.test(lib)
        && !/createTranscodeJob/.test(lib)
        && !/mediaItem/.test(lib)
    },
  },
  {
    id: 'C10',
    name: '检测预算 <2s：1800ms 超时 + 5 样本并发',
    test: (f) => {
      const s = code(REL.lib, f)
      return /PLAYBACK_COMPAT_SAMPLE_TIMEOUT_MS = 1800/.test(s)
        && /await Promise\.all\(/.test(s)
        && !/timeoutMs = 2000/.test(s)
    },
  },
  {
    id: 'C11',
    name: '首次自动检测一次并持久化：ensure 共享单飞、MainLayout 挂载触发、媒体库等待同一次',
    test: (f) => {
      const lib = code(REL.lib, f)
      const main = code(REL.main, f)
      const panel = code(REL.library, f)
      return /export function ensurePlaybackCompatReport\(\)/.test(lib)
        && /compatProbeInFlight/.test(lib)
        && /writePlaybackCompatReport\(report\)/.test(lib)
        && /import \{ ensurePlaybackCompatReport \} from '\.\.\/lib\/playbackCompat'/.test(main)
        && /void ensurePlaybackCompatReport\(\)/.test(main)
        && /await ensurePlaybackCompatReport\(\)/.test(panel)
    },
  },
  {
    id: 'C12',
    name: '通知中心重挂载不重弹既有通知：seenIds 以 store 现有通知初始化',
    test: (f) => {
      const center = code(REL.center, f)
      return /seenIds\.current = new Set\(notifications\.map\(\(n\) => n\.id\)\)/.test(center)
        && /const seen = seenIds\.current \?\? \(seenIds\.current = new Set\(\)\)/.test(center)
    },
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

const MUTATIONS = [
  {
    name: 'M1 样本 URL 指向不存在文件',
    rel: REL.lib,
    from: "url: '/samples/compat/h264.mp4'",
    to: "url: '/samples/compat/h264-missing.mp4'",
    mustRed: ['C1'],
  },
  {
    name: 'M2 把真解码判据换成 canPlayType',
    rel: REL.lib,
    from: 'if (v.readyState >= 2 && v.videoWidth > 0) finish(\'direct\')',
    to: 'if (v.canPlayType("video/mp4")) finish(\'direct\')',
    mustRed: ['C2'],
  },
  {
    name: 'M3 去掉版本化 localStorage 键',
    rel: REL.lib,
    from: "export const PLAYBACK_COMPAT_STORAGE_KEY = 'orighub_playback_compat_v1'",
    to: "export const PLAYBACK_COMPAT_STORAGE_KEY = 'orighub_playback_compat_v0'",
    mustRed: ['C3'],
  },
  {
    name: 'M4 检测预算放宽到 3 秒',
    rel: REL.lib,
    from: 'export const PLAYBACK_COMPAT_SAMPLE_TIMEOUT_MS = 1800',
    to: 'export const PLAYBACK_COMPAT_SAMPLE_TIMEOUT_MS = 3000',
    mustRed: ['C10'],
  },
  {
    name: 'M5 删除设置页检测按钮',
    rel: REL.comp,
    from: 'data-testid="settings-playback-compat-probe"',
    to: 'data-testid="settings-playback-compat-probe-removed"',
    mustRed: ['C4'],
  },
  {
    name: 'M6 媒体库恢复常驻兼容性卡片',
    rel: REL.library,
    from: 'PLAYBACK_COMPAT_REMINDER_KEY',
    to: 'library-playback-compat-card',
    mustRed: ['C5'],
  },
  {
    name: 'M7 删除一条双语键',
    rel: REL.zh,
    from: '"settings.playbackCompat.reprobe": "重新检测",',
    to: '"settings.playbackCompat.reprobe-removed": "重新检测",',
    mustRed: ['C6'],
  },
  {
    name: 'M8 删除 UI 入口登记',
    rel: REL.ui,
    from: '| `settings-playback-compat-probe` |',
    to: '| `settings-playback-compat-probe-removed` |',
    mustRed: ['C7'],
  },
  {
    name: 'M9 删除裁定文档讨论台账',
    rel: REL.decision,
    from: '## 讨论节点台账',
    to: '## 讨论节点（已删除）',
    mustRed: ['C8'],
  },
  {
    name: 'M10 本机结论覆盖后端 directPlayable',
    rel: REL.state,
    from: "if (hasMediaBytes(ep)) return ep.directPlayable === false ? 'unplayable' : 'playable'",
    to: "if (hasMediaBytes(ep)) return 'playable'",
    mustRed: ['C9'],
  },
  {
    name: 'M11 删除媒体库首入提醒文案',
    rel: REL.zh,
    from: '"library.playbackCompatReminder.message": "尚未检测本机播放兼容性；可到 设置 → 通用 检测。",',
    to: '"library.playbackCompatReminder.message-removed": "尚未检测本机播放兼容性；可到 设置 → 通用 检测。",',
    mustRed: ['C6'],
  },
  {
    name: 'M12 删除首次自动检测调用',
    rel: REL.main,
    from: 'void ensurePlaybackCompatReport()',
    to: 'void Promise.resolve()',
    mustRed: ['C11'],
  },
  {
    name: 'M13 通知中心重挂载重新弹旧通知',
    rel: REL.center,
    from: 'seenIds.current = new Set(notifications.map((n) => n.id))',
    to: 'seenIds.current = new Set()',
    mustRed: ['C12'],
  },
]

function main() {
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : loadFiles()

  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    console.log(`verify_bug1089_machine_playback_probe: ${CHECKS.length - failed.length}/${CHECKS.length}`)
    if (failed.length) { console.log('verify_bug1089_machine_playback_probe: FAIL'); process.exit(1) }
    console.log('verify_bug1089_machine_playback_probe: OK')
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
    const missed = m.mustRed.filter((id) => !failed.includes(id))
    if (missed.length) {
      console.log(`FAIL ${m.name} — 期望判红 ${m.mustRed.join(',')}，实际未红 ${missed.join(',')}`)
      bad++
      continue
    }
    const proc = spawnSync(process.execPath, [__filename, '--from-stdin'], {
      cwd: ROOT,
      input: JSON.stringify(mutated),
      encoding: 'utf8',
    })
    const hasFail = /verify_bug1089_machine_playback_probe: FAIL/.test(proc.stdout || '')
    if (proc.status !== 1 || !hasFail) {
      console.log(`FAIL ${m.name} — 子进程 status=${proc.status} / FAIL 文案=${hasFail}`)
      bad++
    } else {
      console.log(`ok   ${m.name} → 判红 [${failed.join(', ')}]；真实子进程 FAIL + exit ${proc.status}`)
    }
  }
  console.log(`verify_bug1089_machine_playback_probe --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1089_machine_playback_probe --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1089_machine_playback_probe --teeth: OK')
}

main()
