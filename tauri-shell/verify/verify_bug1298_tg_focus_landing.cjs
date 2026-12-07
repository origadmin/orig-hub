#!/usr/bin/env node
'use strict'
/**
 * BUG-1298 判据：「在 TG 中查看」的跳转焦点消费不得被自身 effect 的
 * 依赖churn（channels / monitoredSet 加载）取消。
 *
 * 与 BUG-1296（pendingMediaFocus）同源同构：旧实现在 effect 的异步 body 里
 * `setPendingTgFocus(null)`（该值正是自身依赖），且 `cancelled` 门控会让
 * `addTgMonitoredChannel` + `refreshMonitored()` 改动 monitoredSet 后触发的
 * 重跑把落地语句丢弃 —— 「点了弹框按钮却没落到正确消息」。
 *
 * 静态 S1–S5 / 牙齿 T1–T4：
 *   S1 模块级一次性 token（跨实例/重挂载）
 *   S2 首行 token 判重（同坐标不重复消费）
 *   S3 effect 无 cancelled/cleanup（跳转不受依赖churn取消）
 *   S4 落地三件套存在（onTgModeChange + setLocateReq + setPendingTgFocus(null)）
 *   S5 channels 未加载时不占 token、不误报失败
 *   T1 恢复 cancelled 门控必红；T2 删 token 判重必红；T3 改回组件 ref 必红；
 *   T4 删 setLocateReq 落地必红
 *
 * 用法：node verify_bug1298_tg_focus_landing.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/TgPanel.tsx')
const raw = fs.readFileSync(FILE, 'utf8')
const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// 消费 effect：从 `const focus = pendingTgFocus` 到依赖数组结束
function consumeBody(c) {
  const i = c.indexOf('const focus = pendingTgFocus')
  if (i < 0) return ''
  const end = c.indexOf('}, [pendingTgFocus, monitoredSet, channels, refreshMonitored, setError, setPendingTgFocus, t])', i)
  return c.slice(i, end < 0 ? undefined : end)
}
const body = consumeBody(code)

const s1 = (c) => /let consumedTgFocusToken: string \| null = null/.test(c)
const s2 = (b) => /if \(consumedTgFocusToken === key\) return/.test(b) && /consumedTgFocusToken = key/.test(b)
const s3 = (b) => !!b && !/let cancelled = false/.test(b) && !/cancelled = true/.test(b) && !/if \(cancelled\) return/.test(b)
const s4 = (b) => /onTgModeChange\(`channel:\$\{chatId\}`\)/.test(b) &&
  /setLocateReq\(\{ chatId, messageId \}\)/.test(b) && /setPendingTgFocus\(null\)/.test(b)
const s5 = (b) => /if \(channels\.length > 0\)[\s\S]{0,80}consumedTgFocusToken = null/.test(b)

check('S1 模块级一次性 token（跨实例）', s1(code))
check('S2 token 判重 + 占位（同坐标不重复消费）', s2(body))
check('S3 effect 无 cancelled/cleanup（跳转不被依赖churn取消）', s3(body))
check('S4 落地三件套存在（切域 + 定位 + 清信号）', s4(body))
check('S5 channels 未加载时不占 token、不误报', s5(body))

if (process.argv.includes('--teeth')) {
  check('T1 恢复 cancelled 门控必红', s3(body.replace('    const { chatId, messageId } = focus',
    '    let cancelled = false\n    const { chatId, messageId } = focus')) === false)
  check('T2 删 token 判重必红', s2(body.replace('    if (consumedTgFocusToken === key) return\n', '')) === false)
  check('T3 token 改回组件 ref 必红',
    s1(code.replace('let consumedTgFocusToken: string | null = null', 'const consumedTgFocusRef = useRef<string | null>(null)')) === false)
  check('T4 删 setLocateReq 落地必红',
    s4(body.replace('      setLocateReq({ chatId, messageId })\n', '')) === false)
}

summary()
