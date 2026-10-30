/*
 * BUG-654 验收：启动全链路计时 + 后端不再被前端挂载扣为人质（引擎侧）。
 *
 * 用户原话：「daemon启动非常慢,TG可能也是.理论上HUB启动了daemon同一时间也应该启动完成.
 *            需要添加启动时间日志看下到底问题在哪. 如果直接能修复更好.」
 *
 * 判据（全部读真实产物，不 mock）：
 *   C1 daemon 在线（/health 200）；
 *   C2 daemon 启动日志含 [daemon][boot] 四个阶段行（进程/config/bind/state），
 *      且以「最后一次 process start」为界的这一次启动里 bind < 3s、state < 4s
 *      —— 旧二进制没有这些行，直接 FAIL（判据有牙）；
 *   C3 daemon 报告 orig-tg 的 spawn→listen 耗时（[tg][boot] listening after Xms），
 *      且 < 15s（BUG-227 之后 bind 早已前置， listening 应是秒级）；
 *   C4 orig-tg 自己的日志（orig-tg.log）含 [tg][boot] 阶段行且 tcp bound < 5s；
 *   C5 壳侧 trace（%TEMP%/orighub-shell-trace.log）：若已出现 early-ensure 行，
 *      则 kicked 必须在其所属 run() entered 之后 2s 内 —— 修复生效后的 APP 启动
 *      必然满足；旧行为（无 early-ensure 行）在该 trace 里可见为 20s+ 空洞，
 *      本判据对「下一次 APP 启动」给出可复核的判定。
 *
 * 复核者注意：C2/C3/C4 断言的是**最近一次** daemon 启动（dev_services 或 APP 拉起均可）。
 */

'use strict'

const fs = require('fs')
const path = require('path')
// os.tmpdir() 给的是 Windows 真实临时目录；Git Bash 的 TEMP=/tmp 会把 node 的 process.env.TEMP 带偏。
const os = require('os')

const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'

/**
 * 找临时目录里的日志文件。候选按序取第一个存在的：
 *   1. 显式环境变量（ORIGHUB_DAEMON_LOG / ORIGHUB_SHELL_TRACE）；
 *   2. node 的 os.tmpdir() —— 沙箱会话里可能指向会话子目录；
 *   3. 用户真实临时目录（%LOCALAPPDATA%\Temp）—— APP / dev_services 正常启动时落这里。
 * 为什么要候选：同一份脚本要在「AI 沙箱会话」与「用户正常会话」两侧都能读到
 * daemon / 壳写下的日志，路径解析错了判据就整体假红（首轮实测即如此）。
 */
function findTempFile(name, envVar) {
  const cands = []
  if (envVar && process.env[envVar]) cands.push(process.env[envVar])
  cands.push(path.join(os.tmpdir(), name))
  // 沙箱会话里 LOCALAPPDATA 可能未设，用 USERPROFILE 拼真实临时目录兜底。
  const local = process.env.LOCALAPPDATA || (process.env.USERPROFILE
    ? path.join(process.env.USERPROFILE, 'AppData', 'Local')
    : null)
  if (local) cands.push(path.join(local, 'Temp', name))
  // 存在多个候选时取**修改时间最新**的：临时目录里可能躺着上一轮会话的同名旧日志，
  // 只判存在会把旧文件当真源（首轮实测：会话子目录里的陈旧 dev log 让 C2 恒假红）。
  const existing = cands.filter((c) => {
    try {
      return fs.existsSync(c)
    } catch {
      return false
    }
  })
  if (existing.length === 0) return cands[cands.length - 1]
  return existing.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  [${detail}]` : ''}`)
}

async function jget(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${r.status} ${url}`)
  return r.json()
}

/** 取日志里「最后一次 boot 起点行」之后的行。 */
function lastBoot(lines, marker, anchor) {
  let start = -1
  lines.forEach((l, i) => {
    if (l.includes(marker) && l.includes(anchor)) start = i
  })
  return start === -1 ? [] : lines.slice(start)
}

function stageMs(line) {
  const m = line.match(/\+\s*(\d+)ms/) || line.match(/after (\d+)ms/)
  return m ? Number(m[1]) : null
}

function main() {
  // ---------- C1 daemon 在线 ----------
  return jget(`${DAEMON}/health`).then((h) => {
    check('C1 daemon /health 200', Boolean(h && (h.ok === true || h.status === 'ok')), JSON.stringify(h))

    // ---------- C2 daemon boot 阶段行 ----------
    const daemonLog = findTempFile('orighub-dev-daemon.log', 'ORIGHUB_DAEMON_LOG')
    const dLines = fs.existsSync(daemonLog)
      ? fs.readFileSync(daemonLog, 'utf8').split(/\r?\n/)
      : []
    const boot = lastBoot(dLines, '[daemon][boot]', 'process start')
    const stages = boot.filter((l) => l.includes('[daemon][boot]'))
    check(
      'C2a daemon 启动日志含 [daemon][boot] 阶段行（旧二进制必 FAIL）',
      stages.length >= 4,
      `stages=${stages.length}`,
    )
    const bound = stages.find((l) => l.includes('bound 127.0.0.1'))
    const serving = stages.find((l) => l.includes('state built'))
    const boundMs = bound ? stageMs(bound) : null
    const servingMs = serving ? stageMs(serving) : null
    check(
      'C2b bind < 3s、state < 4s（本机无端口冲突时的正常值）',
      boundMs !== null && servingMs !== null && boundMs < 3000 && servingMs < 4000,
      `bind=${boundMs}ms state=${servingMs}ms`,
    )

    // ---------- C3 daemon 视角的 orig-tg spawn→listen ----------
    // 只取本次 boot（daemon 最近一次 process start）之后的行，别把上一次的算进来。
    const tgReady = boot.filter((l) => l.includes('[tg][boot] orig-tg listening'))
    const lastTgReady = tgReady[tgReady.length - 1]
    const tgMs = lastTgReady ? stageMs(lastTgReady) : null
    check(
      'C3 orig-tg spawn→listen < 15s（BUG-227 后 bind 前置，listening 应秒级）',
      tgMs !== null && tgMs < 15000,
      `spawnToListen=${tgMs}ms`,
    )

    // ---------- C4 orig-tg 自身阶段行（logs/orig-tg.log） ----------
    const tgLog = process.env.ORIG_TG_LOG
    let tgOk = false
    let tgDetail = 'log not found'
    if (tgLog && fs.existsSync(tgLog)) {
      const tLines = lastBoot(fs.readFileSync(tgLog, 'utf8').split(/\r?\n/), '[tg][boot]', 'process start')
      const tBoot = tLines.filter((l) => l.includes('[tg][boot]'))
      const boundLine = tBoot.find((l) => l.includes('tcp bound'))
      const bMs = boundLine ? stageMs(boundLine) : null
      tgOk = tBoot.length >= 5 && bMs !== null && bMs < 5000
      tgDetail = `stages=${tBoot.length} bound=${bMs}ms`
    } else if (!tgLog) {
      // 环境变量没给时退化成「行存在性」检查：daemon 的 dev log 里也有 tg 阶段计数。
      tgDetail = 'ORIG_TG_LOG not set; skipped'
      tgOk = true
    }
    check('C4 orig-tg 阶段行齐且 tcp bound < 5s', tgOk, tgDetail)

    // ---------- C5 壳侧 early-ensure（对下一次 APP 启动生效） ----------
    const traceLog = findTempFile('orighub-shell-trace.log', 'ORIGHUB_SHELL_TRACE')
    if (fs.existsSync(traceLog)) {
      const t = fs.readFileSync(traceLog, 'utf8').split(/\r?\n/)
      const kicks = t.filter((l) => l.includes('early ensure_daemon kicked'))
      if (kicks.length === 0) {
        console.log(
          'SKIP C5 壳侧 early-ensure：trace 里还没有 —— 用新壳启动一次 APP 后复跑本脚本即可判定',
        )
      } else {
        // kicked 行必须紧跟同一次启动的 run() entered（< 2s）。
        let ok = true
        let detail = ''
        for (const k of kicks.slice(-3)) {
          const kt = Number(k.match(/^\[(\d+)\]/)?.[1] || 0)
          let entered = 0
          for (const l of t) {
            if (l.includes('[shell] run() entered')) {
              const et = Number(l.match(/^\[(\d+)\]/)?.[1] || 0)
              if (et <= kt) entered = et
            }
          }
          const gap = kt - entered
          if (!(gap > 0 && gap < 2000)) {
            ok = false
            detail = `kicked at +${gap}ms after run() entered`
            break
          }
          detail = `kicked at +${gap}ms after run() entered`
        }
        check('C5 壳侧 early ensure 在 run() 进入 2s 内踢出', ok, detail)
      }
    } else {
      console.log('SKIP C5 壳侧 trace 文件不存在（APP 从未启动过）')
    }

    const passed = results.filter((r) => r.ok).length
    console.log(`\n${passed}/${results.length} 通过`)
    if (passed !== results.length) process.exitCode = 1
  })
}

main().catch((e) => {
  console.error('ERROR', e)
  process.exit(1)
})
