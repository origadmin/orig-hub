#!/usr/bin/env node
'use strict'
/**
 * BUG-1296 判据：「去媒体库查看」必须落到剧集详情，而不是只切到剧集墙。
 *
 * 根因：MediaLibraryPanel 消费 pendingMediaFocus 的 effect 在 body 里同步
 * `setPendingMediaFocus(null)`（该值正是自己的依赖）⇒ 依赖突变触发 cleanup，
 * `alive` 置 false ⇒ by-ref / getMediaItem / openSeries 的异步结果全被丢弃。
 * 域切换重挂载 + dev StrictMode 双挂载会重复同一撤销。
 *
 * 静态 S1–S4 / 牙齿 T1–T4：
 *   S1 模块级消费标记（跨实例）
 *   S2 消费 effect 不在 body 清信号、不做 alive 门控
 *   S3 信号只在异步结束后清，且仅当本轮仍是消费者
 *   S4 详情内容由 view + activeSeriesId 真源独立补齐
 *
 * 真栈 R0–R3（--live）：
 *   R0 从下载域点第一行「去媒体库查看」
 *   R1 剧集墙消失、出现分集行（落到剧集详情而非列表）
 *   R2 详情文本含被点那部的集号（行名可解析时）
 *   R3 跳转过程没有视频在播（跳转不该起播）
 *
 * 用法：node verify_bug1296_go_library_landing.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/MediaLibraryPanel.tsx')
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

// 消费 effect：从 openSeriesRef 声明到依赖数组结束；prelude = 异步启动之前
function consumeBody(c) {
  const i = c.indexOf('const openSeriesRef = useRef(openSeries)')
  if (i < 0) return ''
  const end = c.indexOf('}, [pendingMediaFocus, setPendingMediaFocus])', i)
  return c.slice(i, end < 0 ? undefined : end)
}
function prelude(c) {
  const b = consumeBody(c)
  const t = b.indexOf('void (async () => {')
  return t < 0 ? b : b.slice(0, t)
}
const s1 = (c) => /let consumedFocusToken: string \| null = null/.test(c)
const s2 = (c) => {
  const b = consumeBody(c)
  const p = prelude(c)
  return !!b && !/setPendingMediaFocus\(null\)/.test(p) && !/alive/.test(b)
}
const s3 = (c) => /if \(consumedFocusToken === ref\)/.test(consumeBody(c))
const s4 = (c) =>
  /view !== 'seriesDetail' \|\| activeSeriesId == null/.test(c) &&
  /loadSeriesDetail\(activeSeriesId\)/.test(c)

check('S1 模块级跳转焦点消费标记', s1(code))
check('S2 消费 effect 不在 body 清依赖、无 alive 门控', s2(code), prelude(code).replace(/\s+/g, ' ').slice(0, 90))
check('S3 信号仅异步结束后由本轮消费者清', s3(code))
check('S4 详情内容由 view + activeSeriesId 真源补齐', s4(code))

if (process.argv.includes('--teeth')) {
  check('T1 消费标记改回组件 ref 必红',
    s1(code.replace('let consumedFocusToken: string | null = null', 'const consumedFocusRef = useRef<string | null>(null)')) === false)
  check('T2 effect body 恢复同步清信号必红',
    s2(code.replace('    consumedFocusToken = ref\n', '    consumedFocusToken = ref\n    setPendingMediaFocus(null)\n')) === false)
  check('T3 恢复 alive 门控必红',
    s2(code.replace('    consumedFocusToken = ref\n', '    consumedFocusToken = ref\n    let alive = true\n')) === false)
  check('T4 删掉详情真源 effect 必红',
    s4(code.replace('    void loadSeriesDetail(activeSeriesId)\n', '    void Promise.resolve()\n')) === false)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]')?.click())
    let ready = false
    for (let i = 0; i < 80; i++) {
      ready = await page.evaluate(() => !!document.querySelector('[data-testid="ingest-group-golibrary"]'))
      if (ready) break
      await sleep(200)
    }
    check('R0 下载域存在可跳转的入库行', ready)
    if (!ready) return

    const name = await page.evaluate(() =>
      (document.querySelector('[data-testid="ingest-group-name"]')?.textContent || '').trim(),
    )
    await page.evaluate(() => document.querySelector('[data-testid="ingest-group-golibrary"]')?.click())

    let landed = false
    for (let i = 0; i < 80; i++) {
      landed = await page.evaluate(() => {
        const wall = document.querySelector('[data-testid="series-wall-scroll"]')
        const ep = document.querySelectorAll('[data-testid="episode-row-play"]').length
        return !wall && ep > 0
      })
      if (landed) break
      await sleep(200)
    }
    const end = await page.evaluate(() => ({
      wall: !!document.querySelector('[data-testid="series-wall-scroll"]'),
      ep: document.querySelectorAll('[data-testid="episode-row-play"]').length,
      text: (document.body.innerText || '').replace(/\s+/g, ' '),
      playing: [...document.querySelectorAll('video')].filter((v) => !v.paused).length,
    }))
    check('R1 墙消失且落到剧集详情分集', landed, `wall=${end.wall} ep=${end.ep}`)

    const m = (name || '').match(/(?:EP|第)\s*(\d+)/i)
    check('R2 详情聚焦到被点那集', !m || end.text.includes(`第 ${m[1]} 集`),
      m ? `name="${name}" expect=第 ${m[1]} 集` : `name="${name}" 无可解析集号，跳过`)
    check('R3 跳转过程没有视频在播', end.playing === 0, `playing=${end.playing}`)
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live().catch((e) => check('live execution', false, String(e))).finally(summary)
} else {
  summary()
}
