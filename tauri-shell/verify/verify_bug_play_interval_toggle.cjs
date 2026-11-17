#!/usr/bin/env node
/**
 * 播放区间应用开关：静态契约 + 反向证伪（有牙）。
 *
 * 守的是代码级不变量（feature-play-interval-toggle.md §4/§6）：
 *   - 开关默认 true（应用区间，零回归）
 *   - 播放器 skipSegments 与连播 timeline 同源派生（关时都 null）—— 防"进度条按高潮拼接但整集全播"
 *   - 无区间按钮 disabled 置灰、data-active 仍反映真实状态
 *   - 本次整体一个值（无 localStorage 持久化、无逐集状态）
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug_play_interval_toggle.cjs           常态全绿 exit 0
 *   node tauri-shell/verify/verify_bug_play_interval_toggle.cjs --teeth   变异必红，全被抓到 exit 0
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  mv: 'tauri-shell/src/components/MediaViewer.tsx',
  vp: 'tauri-shell/src/components/media/VideoPlayer.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  ui: 'docs/standards/ui-entries.md',
  spec: 'docs/design/specs/feature-play-interval-toggle.md',
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const load = () => Object.fromEntries(Object.values(REL).map((r) => [r, read(r)]))
function code(rel, f) {
  return f[rel]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n')
}

const CHECKS = [
  {
    id: 'P1',
    name: '开关默认应用（playIntervalApplied 默认 true）+ 本次整体一个 useState、无持久化',
    test: (f) => {
      const s = code(REL.mv, f)
      if (!/useState\(true\)/.test((s.match(/playIntervalApplied[^;]*useState\(true\)/g) || []).join(''))) {
        // 兼容 `const [playIntervalApplied, setPlayIntervalApplied] = useState(true)`
        if (!/\[playIntervalApplied,\s*setPlayIntervalApplied\]\s*=\s*useState\(true\)/.test(s)) return false
      }
      if (!/onTogglePlayInterval/.test(s)) return false
      // 无持久化：MediaViewer 不得为开关写 localStorage
      if (/playIntervalApplied[\s\S]{0,120}localStorage/.test(s)) return false
      return true
    },
  },
  {
    id: 'P2',
    name: '同源派生：播放器 skipSegments 与连播 timeline 都读 skipFor（关时 null = 全播）',
    test: (f) => {
      const s = code(REL.mv, f)
      // skipFor 定义为 playIntervalApplied ? episodeSkipSegments : null
      if (!/playIntervalApplied\s*\?\s*episodeSkipSegments\([^)]*\)\s*:\s*null/.test(s)) return false
      // 时间轴构造用它
      if (!/computePlayedSegments\(skipFor\(ep, it\.messageId\), dur\)/.test(s)) return false
      // 播放器 prop 用它（不得再直接 episodeSkipSegments）
      if (!/skipSegments=\{skipFor\(focusedEpisode, cur\.messageId\)\}/.test(s)) return false
      // timeline useMemo 依赖含 skipFor
      const tl = s.slice(s.indexOf('const timeline'), s.indexOf('const timeline') + 4000)
      if (tl && !/skipFor/.test(tl)) return false
      return true
    },
  },
  {
    id: 'P3',
    name: '无区间按钮始终显示但禁用：disabled + data-disabled + 置灰，data-active 仍反映真实状态',
    test: (f) => {
      const s = code(REL.vp, f)
      if (!/data-testid="player-play-interval"/.test(s)) return false
      if (!/disabled=\{!hasPlayInterval\}/.test(s)) return false
      if (!/data-disabled=\{hasPlayInterval \? '0' : '1'\}/.test(s)) return false
      if (!/data-active=\{playIntervalApplied \? '1' : '0'\}/.test(s)) return false
      if (!/opacity-40/.test(s) || !/cursor-not-allowed/.test(s)) return false
      if (!/onTogglePlayInterval \? \(/.test(s)) return false
      return true
    },
  },
  {
    id: 'P5',
    name: '切换即重挂载：togglePlayInterval 翻状态同时递增 replayNonce（否则点了没反应）',
    test: (f) => {
      const s = code(REL.mv, f)
      const m = s.match(/const togglePlayInterval = useCallback\(\(\) => \{[\s\S]*?\}, \[([^\]]*)\]\)/)
      if (!m) return false
      if (!/setPlayIntervalApplied\(\(v\) => !v\)/.test(m[0])) return false
      if (!/replaySelf\(\)/.test(m[0])) return false
      if (!/replaySelf/.test(m[1])) return false
      return true
    },
  },
  {
    id: 'P4',
    name: '三 props 缺省零回归 + i18n 双语 + ui-entries 登记',
    test: (f) => {
      const vp = code(REL.vp, f)
      if (!/playIntervalApplied = true/.test(vp)) return false
      if (!/hasPlayInterval = false/.test(vp)) return false
      if (!/onTogglePlayInterval,/.test(vp) && !/onTogglePlayInterval$/.test(vp)) return false
      const zh = JSON.parse(f[REL.zh]); const en = JSON.parse(f[REL.en])
      if (!zh['player.playInterval'] || !en['player.playInterval']) return false
      if (!/`player-play-interval`/.test(f[REL.ui])) return false
      return true
    },
  },
]

const MUTATIONS = [
  {
    name: 'M1 关时不再全播（skipFor 恒返回真实区间）—— 时间轴与全播画面对不齐',
    rel: REL.mv,
    from: 'playIntervalApplied ? episodeSkipSegments(ep, itemId) : null',
    to: 'episodeSkipSegments(ep, itemId)',
    mustRed: ['P2'],
  },
  {
    name: 'M2 播放器绕过同源派生（直接读 raw skipSegments）',
    rel: REL.mv,
    from: 'skipSegments={skipFor(focusedEpisode, cur.messageId)}',
    to: 'skipSegments={episodeSkipSegments(focusedEpisode, cur.messageId)}',
    mustRed: ['P2'],
  },
  {
    name: 'M3 去掉无区间禁用（disabled 恒 false）',
    rel: REL.vp,
    from: "disabled={!hasPlayInterval}",
    to: 'disabled={false}',
    mustRed: ['P3'],
  },
  {
    name: 'M4 默认态翻转（默认全播）',
    rel: REL.mv,
    from: '[playIntervalApplied, setPlayIntervalApplied] = useState(true)',
    to: '[playIntervalApplied, setPlayIntervalApplied] = useState(false)',
    mustRed: ['P1'],
  },
  {
    name: 'M5 切换不重挂载（点了没反应）',
    rel: REL.mv,
    from: 'setPlayIntervalApplied((v) => !v)\n    replaySelf()',
    to: 'setPlayIntervalApplied((v) => !v)',
    mustRed: ['P5'],
  },
]

function runChecks(files) {
  return CHECKS.filter((c) => !c.test(files)).map((c) => c.id)
}

function main() {
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : load()
  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    console.log(`verify_play_interval_toggle: ${CHECKS.length - failed.length}/${CHECKS.length}`)
    if (failed.length) { console.log('verify_play_interval_toggle: FAIL'); process.exit(1) }
    console.log('verify_play_interval_toggle: OK')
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
      console.log(`FAIL ${m.name} — 未判红 ${missed.join(',')}`)
      bad++
    } else {
      console.log(`ok   ${m.name} → 判红 [${m.mustRed.join(',')}]`)
    }
  }
  console.log(`verify_play_interval_toggle --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_play_interval_toggle --teeth: FAIL'); process.exit(1) }
  console.log('verify_play_interval_toggle --teeth: OK')
}

main()
