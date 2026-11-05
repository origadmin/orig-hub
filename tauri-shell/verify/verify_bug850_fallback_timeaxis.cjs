#!/usr/bin/env node
'use strict'
/**
 * BUG-850 S2（playback）：**播放中流断降级后，画面 / 进度条 / 拖动必须落在同一条时间轴**。
 *
 * 用户 2026-11-06 原话：
 *   「当某视频播放到一半,后续无缓存卡死(也许没有缓存),然后自动跳转从头播放,
 *     但是进度条没变. 拖动一半后进度是根据从开头的时间点算的. 从新拖到开头,
 *     再拖回来好像就好了. 但这是BUG.」
 *
 * 根因（不是「缓存没做完」，是结构）：`onError` 里同时留着两份降级实现 ——
 * 旧的 `v.src = effectiveFallback; v.load()` 先 return，把后补的正确分支
 * （BUG-715 要求走 `setActiveSrc` 唯一真源）变成永远跑不到的死代码。于是：
 *   · activeSrc 仍指 /stream ⇒ 拖动时 contentSeek 又重锚回旧流；
 *   · contentOffsetRef 仍是锚点（?t=600）⇒ 新源从 0 播，条面却按旧基准叠加；
 *   · streamSeekableRef 仍 false ⇒ skip 按 live 流钳制。
 *
 * 判据分两层（防「半成品 + 假完成」）：
 *   S2-静态：播放器内 `v.src =` 直写数 == 0；`effectiveFallback && !fellBack`
 *            分支数 == 1；该分支必须**同时**提交 5 个轴状态 + setActiveSrc；
 *            换档 effect 必须有 fallback 源护栏（防回落弹跳）。
 *   S2-运行时：真实 React + 真实 DOM（headless Edge/CDP，vite 5180），
 *            受控媒体时钟。冷流拖到 50% 得 ?t=600 锚点 → 播到内容 700s →
 *            触发 error → 断言 A1/A2/A3/B1/B2/B3。
 *
 * 牙齿（`--teeth`）：把当前源码反向变异成**旧实现**（装回 `v.src =` 直写 +
 * 不清轴）写成临时 legacy 组件，同一个夹具跑一遍必须 FAIL；删除临时文件后
 * 再跑一遍必须复绿。这样「只留一份实现」不是靠人眼，而是有门禁的。
 *
 * 数据安全：fetch 在夹具内被拦下，不发任何写库请求；临时组件在 finally 删除。
 * Exit: 0 = 全部通过；1 = 任一判据失败（含「牙齿不红」）。
 */

const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLAYER = path.join(ROOT, 'src', 'components', 'media', 'VideoPlayer.tsx')
const LEGACY = path.join(ROOT, 'src', 'components', 'media', '__bug850_legacy.tsx')
const UI = process.env.BUG850_UI || 'http://127.0.0.1:5180/'
const HARNESS = UI.replace(/\/$/, '') + '/verify/bug850_harness.html'
const TEETH = process.argv.includes('--teeth')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- S2 静态契约：把「修了一半」挡在提交之前 ----------
function staticChecks(source) {
  const directSrcWrites = (source.match(/\bv\.src\s*=/g) || []).length
  const fallbackBranches = (source.match(/effectiveFallback\s*&&\s*!fellBack/g) || []).length
  const branchStart = source.indexOf('if (effectiveFallback && !fellBack) {')
  const branchEnd = branchStart >= 0 ? source.indexOf('\n    }', branchStart) : -1
  const branch = branchStart >= 0 && branchEnd > branchStart
    ? source.slice(branchStart, branchEnd)
    : ''
  const axisWrites = [
    'activeContentSpeedRef.current = 1',
    'contentOffsetRef.current = 0',
    'streamSeekableRef.current = true',
    'pendingRateSwitchRef.current = { contentTime, wasPlaying, offset: 0 }',
    'fallbackSrcRef.current = effectiveFallback',
  ]
  return {
    C1: { ok: directSrcWrites === 0, detail: `v.src= 直写 ${directSrcWrites} 处（BUG-715 唯一真源）` },
    C2: { ok: fallbackBranches === 1, detail: `降级分支 ${fallbackBranches} 处（必须唯一，禁止死代码）` },
    C3: {
      ok: axisWrites.every((s) => branch.includes(s)) && branch.includes('setActiveSrc(effectiveFallback)'),
      detail: `轴状态 ${axisWrites.filter((s) => branch.includes(s)).length}/${axisWrites.length} + setActiveSrc`,
    },
    C4: {
      ok: source.includes('fallbackSrcRef.current != null && activeSrc === fallbackSrcRef.current'),
      detail: '换档 effect 的降级源护栏',
    },
  }
}

// ---------- 反向变异：装回旧实现 ----------
function makeLegacy(source) {
  const startMark = '    /*\n     * BUG-710 C3'
  const endMark = '    setFatal(true)'
  const start = source.indexOf(startMark)
  const end = start >= 0 ? source.indexOf(endMark, start) : -1
  if (start < 0 || end < 0) throw new Error('BUG-850 teeth: reverse-patch anchor missing')
  const oldBranch = [
    '    /* [BUG-850 teeth] 装回 2026-11-06 之前的旧实现：直写 v.src，不清时间轴基准。 */',
    '    if (effectiveFallback && !fellBack) {',
    '      setFellBack(true)',
    '      v.src = effectiveFallback',
    '      v.load()',
    '      void v.play().catch(() => {})',
    '      return',
    '    }',
    '    /* 下方按 BUG-715 写下的 setActiveSrc 分支因此成为死代码。 */',
    '    if (effectiveFallback && !fellBack) {',
    '      setFellBack(true)',
    '      compatTriedRef.current = true',
    '      setActiveSrc(effectiveFallback)',
    '      return',
    '    }',
    '',
  ].join('\n')
  return source.slice(0, start) + oldBranch + source.slice(end)
}

// ---------- 运行时夹具 ----------
async function runHarness(page, url) {
  await page.goto(url, { waitUntil: 'load', settleMs: 300 })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => ({
      ready: !!(window.__bug850 && window.__bug850.ready),
      error: window.__bug850 && window.__bug850.error,
      results: window.__bug850 && window.__bug850.results,
    }))
    if (state.ready) return state
    await delay(200)
  }
  throw new Error('BUG-850 harness did not finish in 20s')
}

async function main() {
  const source = fs.readFileSync(PLAYER, 'utf8')
  const sc = staticChecks(source)
  for (const key of ['C1', 'C2', 'C3', 'C4']) {
    check(`S2-static ${key}`, sc[key].ok, sc[key].detail)
  }

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    const fixed = await runHarness(page, HARNESS)
    if (fixed.error) check('S2-runtime 夹具无异常', false, String(fixed.error).slice(0, 300))
    const rows = (fixed.results && fixed.results.checks) || []
    for (const r of rows) check(`S2-fixed ${r.name}`, r.ok, r.detail)
    check('S2-fixed 判据条数', rows.length >= 9, `实际 ${rows.length} 条`)

    if (TEETH) {
      const legacySource = makeLegacy(source)
      const legacyStatic = staticChecks(legacySource)
      check('S2-teeth 静态契约对旧实现有牙（C1/C2 必红）',
        !legacyStatic.C1.ok && !legacyStatic.C2.ok,
        `C1=${legacyStatic.C1.ok} C2=${legacyStatic.C2.ok}`)

      fs.writeFileSync(LEGACY, legacySource, 'utf8')
      const legacy = await runHarness(page, HARNESS + '?legacy=1&v=' + Date.now())
      const lrows = (legacy.results && legacy.results.checks) || []
      // 旧实现下必然变红的是「轴基准」与「拖动落点」两条行为判据；
      // 「唯一真源」由 S2-static C1/C2 咬住，运行时 DOM 读不出写入方。
      const mustFail = ['A2', 'B1']
      const red = lrows.filter((r) => mustFail.some((k) => r.name.startsWith(k)) && !r.ok)
      for (const r of lrows) {
        if (mustFail.some((k) => r.name.startsWith(k))) {
          console.log(`  teeth ${r.ok ? 'PASS' : 'FAIL'} ${r.name} :: ${r.detail}`)
        }
      }
      check('S2-teeth 装回旧实现后运行时判据必红', red.length >= 2,
        `变红 ${red.length} 条 / 共 ${lrows.length} 条`)

      fs.unlinkSync(LEGACY)
      const restored = await runHarness(page, HARNESS + '?v=' + Date.now())
      const rrows = (restored.results && restored.results.checks) || []
      const restoredOk = rrows.length >= 9 && rrows.every((r) => r.ok)
      check('S2-teeth 还原后复绿', restoredOk, `${rrows.filter((r) => r.ok).length}/${rrows.length}`)
    }
  } finally {
    if (fs.existsSync(LEGACY)) fs.unlinkSync(LEGACY)
    await browser.close()
  }

  console.log(`\nBUG-850 verdict: ${failed === 0 ? 'PASS' : 'FAIL'} (${checks - failed}/${checks})`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((e) => {
  console.error('BUG-850 verify crashed:', e && (e.stack || e.message || e))
  if (fs.existsSync(LEGACY)) fs.unlinkSync(LEGACY)
  process.exitCode = 1
})
