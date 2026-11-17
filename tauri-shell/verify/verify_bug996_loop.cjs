#!/usr/bin/env node
/**
 * BUG-996 循环播放：静态契约 + 反向证伪（有牙）。
 *
 * 为什么是静态门而不是 CDP 真截图：沙箱跑不起 WebView2 GUI，GUI 终验交用户双击
 * `bin/orig-hub.exe`。这里守住的是「代码级不变量」—— 四条 ended 分支、序列真源、
 * 三个开关的登记与文案、以及旧契约两行不许被改写。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug996_loop.cjs            # 常态，全绿 exit 0
 *   node tauri-shell/verify/verify_bug996_loop.cjs --teeth    # 反向变异，每组必红；全被抓到 exit 0
 *
 * `--teeth` 不是「跑一遍看看没报错」：每组变异把**生产代码路径**装回旧实现，
 * 断言对应的契约必须判红。任何一组仍全绿 ⇒ 该断言是恒绿装饰 ⇒ 本脚本自己 exit 1。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src')
const REL = {
  vp: 'tauri-shell/src/components/media/VideoPlayer.tsx',
  mv: 'tauri-shell/src/components/MediaViewer.tsx',
  cp: 'tauri-shell/src/components/media/CollectionPlayer.tsx',
  vo: 'tauri-shell/src/components/media/VirtualOhcPlayer.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  ui: 'docs/standards/ui-entries.md',
  doc: 'docs/design/specs/feature-playback-loop.md',
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

/** 剥注释：只认「代码里的语句」，注释里写了同一句话不算实现。 */
function code(rel, files) {
  const raw = files[rel]
  return raw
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
    name: '单条循环：ended 回本条 currentTime=0 并 play()，play() 需接 .catch → onReplaySelf 兜底，且在 BUG-837 写回之后',
    test: (f) => {
      const s = code(REL.vp, f)
      const mark = s.indexOf('void markMediaCacheStatus(itemId)')
      const branch = s.indexOf('if (loopMode && sequenceLength <= 1)')
      if (mark < 0 || branch < 0 || branch < mark) return false
      const body = s.slice(branch, branch + 500)
      return /v\.currentTime = 0/.test(body)
        && /v\.play\(\)/.test(body)
        && /onReplaySelf\?\.\(\)/.test(body)
        && /return/.test(body)
        && !/void v\.play\(\)/.test(body)
    },
  },
  {
    id: 'C2',
    name: '多选段间推进：nextUp 分支为 (autoPlayNext || loopMode)（非多选已在 sequenceLength<=1 分支 return）',
    test: (f) => /if \(nextUp && \(autoPlayNext \|\| loopMode\)\)/.test(code(REL.vp, f)),
  },
  {
    id: 'C3',
    name: '默认关零回归：三个新 props 都有缺省，onToggleLoop 未传不渲染开关',
    test: (f) => {
      const s = code(REL.vp, f)
      return /loopMode = false/.test(s) && /sequenceLength = 1/.test(s) && /\{onToggleLoop \?/.test(s)
    },
  },
  {
    id: 'C4',
    name: '循环粒度 = 多选播放信号 continuous（非浏览链长度）；回绕目标 = 同类可播链；replayNonce 强制重挂载',
    test: (f) => {
      const s = code(REL.mv, f)
      return /group\.filter\(\(i\) => i\.hasBytes !== false\)/.test(s)
        && /sequenceLength=\{continuous \? playChain\.length : 1\}/.test(s)
        && /onEnded=\{onSequenceEnd\}/.test(s)
        && /if \(first && String\(first\.key\) !== curKey\) goTo\(first\)/.test(s)
        && /playChain\.length <= 1\) return/.test(s)
        && /setReplayNonce/.test(s)
        && /:\$\{replayNonce\}/.test(s)
    },
  },
  {
    id: 'C14',
    name: '不得拿范围长度冒充「多选播放」（BUG-1036：点单个剧集卡片会扩容成整部可播链）',
    test: (f) => !/sequenceLength=\{playChain\.length\}/.test(code(REL.mv, f)),
  },
  {
    id: 'C15',
    name: 'BUG-1041：带 duration 的真实条目在 onTime 可播区间末端必须接回循环判定（否则开循环仍停住）',
    test: (f) => {
      const s = code(REL.vp, f)
      // 末端分支（越过全部可播区间 / 最后区间到达末端）两处都必须：loopMode ⇒ onContentEndRef.current()，关时仍 onPlayNext。
      const loopCalls = (s.match(/if \(loopMode\) onContentEndRef\.current\(\)/g) || []).length
      if (loopCalls < 2) return false
      // else 分支保留原 onPlayNext（关循环零回归）。
      if (!/else if \(onPlayNext\) onPlayNext\(\)/.test(s)) return false
      // ref 桥接存在并在 onVideoEnded 定义后填入最新闭包。
      if (!/const onContentEndRef = useRef/.test(s)) return false
      if (!/onContentEndRef\.current = onVideoEnded/.test(s)) return false
      return true
    },
  },
  {
    id: 'C5',
    name: '两个合集播放器：单段原生 loop + 多段仅末尾回 seg=0',
    test: (f) => {
      for (const rel of [REL.cp, REL.vo]) {
        const s = code(rel, f)
        if (!/loop=\{count === 1 && loopMode\}/.test(s)) return false
        if (!/else if \(loopMode\) setSeg\(0\)/.test(s)) return false
      }
      return true
    },
  },
  {
    id: 'C6',
    name: '虚拟 .ohc 末尾解码失败不回绕（避免失败集无限重播）',
    test: (f) => {
      const s = code(REL.vo, f)
      const onErr = s.indexOf('onError={() => {')
      if (onErr < 0) return false
      const body = s.slice(onErr, onErr + 700)
      return !/loopMode/.test(body) && /if \(seg < count - 1\) advance\(\)/.test(body)
    },
  },
  {
    id: 'C7',
    name: '三个循环开关已登记 ui-entries.md（受体 / 层）',
    test: (f) => {
      const s = f[REL.ui]
      for (const id of ['player-loop', 'collection-player-loop', 'virtual-ohc-player-loop']) {
        if (!new RegExp('^\\| `' + id + '` \\|[^|]+\\|[^|]+\\|', 'm').test(s)) return false
      }
      return true
    },
  },
  {
    id: 'C8',
    name: '不改写段间推进契约两行（与 HEAD 逐字一致）',
    test: (f) => {
      const head = execFileSync('git', ['show', 'HEAD:' + REL.ui], { cwd: ROOT, encoding: 'utf8' })
      const lines = [
        '| `collection-player-video` | 当前段字节 | 播放器 · 播放面 | 播完自动进下一段；切段只改 src，不改索引文件 |',
        '| `virtual-ohc-player-video` | 当前一集的原生 `<video>` | 播放层 · 主体 | `src` 为按集 Range 直投地址；切源禁 `v.src=` 直改（BUG-715），一律 `setActiveSrc`；`ended` 才连播下一集 |',
      ]
      return lines.every((l) => head.includes(l) && f[REL.ui].includes(l))
    },
  },
  {
    id: 'C9',
    name: 'player.loop 双 locale 齐备且被三个组件真实引用',
    test: (f) => {
      for (const rel of [REL.zh, REL.en]) {
        if (!/"player\.loop"\s*:\s*".+"/.test(f[rel])) return false
      }
      for (const rel of [REL.vp, REL.cp, REL.vo]) {
        if (!/t\('player\.loop'\)/.test(code(rel, f))) return false
      }
      return true
    },
  },
  {
    id: 'C10',
    name: '控制条开关命中 40px 按钮下限 + data-active 同步真实模式',
    test: (f) => {
      const s = code(REL.vp, f)
      const at = s.indexOf('data-testid="player-loop"')
      if (at < 0) return false
      const block = s.slice(Math.max(0, at - 900), at + 120)
      return /h-10 w-10/.test(block) && /aria-pressed=\{loopMode\}/.test(block)
    },
  },
  {
    id: 'C11',
    name: '渲染风暴防护：模块级稳定空数组 NO_PLAYED_SEGMENTS（替代每次 render 的 []）',
    test: (f) => {
      const s = code(REL.vp, f)
      if (!/const NO_PLAYED_SEGMENTS/.test(s)) return false
      return /playedSegments: \{ start: number; end: number \}\[\] = NO_PLAYED_SEGMENTS/.test(s)
        && /playedSegments \?\? NO_PLAYED_SEGMENTS/.test(s)
    },
  },
  {
    id: 'C12',
    name: '两合集播放器 onCanPlay 换源自愈兜底（VideoPlayer.tryAutoplay 同源）',
    test: (f) => {
      for (const rel of [REL.cp, REL.vo]) {
        const s = code(rel, f)
        if (!/replayPendingRef = useRef\(true\)/.test(s)) return false
        if (!/onCanPlay=\{\(e\) =>/.test(s)) return false
        if (!/replayPendingRef\.current = false/.test(s)) return false
      }
      return true
    },
  },
  {
    id: 'C13',
    name: '规格 §7 反向证伪登记 onCanPlay / NO_PLAYED_SEGMENTS 两条变异',
    test: (f) => {
      const s = f[REL.doc]
      return /撤销 `NO_PLAYED_SEGMENTS`/.test(s)
        && /撤销两合集播放器的/.test(s)
        && /`onCanPlay`/.test(s)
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

/** 每组把生产代码路径装回旧实现；必须真的替换到，否则 teeth 是假绿。 */
const MUTATIONS = [
  {
    name: 'M1 删掉单条循环分支（规格 §7 ①）',
    rel: REL.vp,
    from: 'if (loopMode && sequenceLength <= 1) {',
    to: 'if (false) {',
    mustRed: ['C1'],
  },
  {
    name: 'M2 末尾回绕改回空操作（规格 §7 ②）',
    rel: REL.mv,
    from: 'if (first && String(first.key) !== curKey) goTo(first)',
    to: 'if (false) goTo(first)',
    mustRed: ['C4'],
  },
  {
    name: 'M7 撤销 NO_PLAYED_SEGMENTS 声明（渲染风暴回归，规格 §7 ④）',
    rel: REL.vp,
    from: 'const NO_PLAYED_SEGMENTS: { start: number; end: number }[] = []',
    to: '',
    mustRed: ['C11'],
  },
  {
    name: 'M8 合集播放器取消换源自愈兜底（规格 §7 ⑤）',
    rel: REL.cp,
    from: 'replayPendingRef = useRef(true)',
    to: 'replayPendingRef = useRef(false)',
    mustRed: ['C12'],
  },
  {
    name: 'M9 虚拟合集取消换源自愈兜底（规格 §7 ⑤）',
    rel: REL.vo,
    from: 'replayPendingRef = useRef(true)',
    to: 'replayPendingRef = useRef(false)',
    mustRed: ['C12'],
  },
  {
    name: 'M10 单条循环回退为裸 play()（规格 §7 ⑥）',
    rel: REL.vp,
    from: "if (p && typeof p.catch === 'function') p.catch(() => onReplaySelf?.())",
    to: 'void v.play()',
    mustRed: ['C1'],
  },
  {
    name: 'M3 循环不再优先于 autoPlayNext（规格 §7 ③）',
    rel: REL.vp,
    from: 'if (nextUp && (autoPlayNext || loopMode)) {',
    to: 'if (nextUp && autoPlayNext) {',
    mustRed: ['C2'],
  },
  {
    name: 'M4 循环粒度判据退回「同类可播链长度」（BUG-1036 复现：非多选播完跳下一集）',
    rel: REL.mv,
    from: 'sequenceLength={continuous ? playChain.length : 1}',
    to: 'sequenceLength={playChain.length}',
    mustRed: ['C4', 'C14'],
  },
  {
    name: 'M11 onTime 末端分支撤销循环判定（BUG-1041 复现：带 duration 的真实条目开循环仍停住）',
    rel: REL.vp,
    from: 'if (loopMode) onContentEndRef.current()\n        else if (onPlayNext) onPlayNext()',
    to: 'if (onPlayNext) onPlayNext()',
    mustRed: ['C15'],
  },
  {
    name: 'M5 合集单段不再原生循环',
    rel: REL.cp,
    from: 'loop={count === 1 && loopMode}',
    to: 'loop={false}',
    mustRed: ['C5'],
  },
  {
    name: 'M6 段间契约被改写（旧冲突解法）',
    rel: REL.ui,
    from: '播完自动进下一段；切段只改 src，不改索引文件',
    to: '播完回到当前段开头',
    mustRed: ['C8'],
  },
]

function main() {
  /* `--from-stdin` 供 teeth 起**真实子进程**：把变异后的源码喂进去走常态检查路径，
     实测它是否真的 FAIL + exit 1（不是只在内存里返回 failed 列表就算数）。 */
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : loadFiles()

  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    console.log(`verify_bug996_loop: ${CHECKS.length - failed.length}/${CHECKS.length}`)
    if (failed.length) { console.log('verify_bug996_loop: FAIL'); process.exit(1) }
    console.log('verify_bug996_loop: OK')
    return
  }

  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点在生产源码中不存在（teeth 假绿）`)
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
    const hasFail = /verify_bug996_loop: FAIL/.test(proc.stdout || '')
    if (proc.status !== 1 || !hasFail) {
      console.log(`FAIL ${m.name} — 子进程 status=${proc.status} / FAIL 文案=${hasFail}（要求 1 / true）`)
      bad++
    } else {
      console.log(`ok   ${m.name} → 判红 [${failed.join(', ')}]；真实子进程 FAIL + exit ${proc.status}`)
    }
  }
  console.log(`verify_bug996_loop --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug996_loop --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug996_loop --teeth: OK')
}

main()
