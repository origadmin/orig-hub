'use strict'
/**
 * BUG-794 验收（真实栈 + 真实浏览器 + 牙齿）。
 *
 * 用户 2026-11-04 原文：「下载不区分任何. TG入库下载,普通下载,其他下载,所有的下载任务
 * 都是下载,统一下载管理. 这里说明明显有问题. 而且这里显示也有问题,这里禁止任何状态显示.
 * 状态监控在底栏,上面是按钮和标题位置,输入框,其他都是禁止的,暂时没想到有无其他特例.」
 * 图3：设置页「关于」有「下载引擎(orig-daemon) ● 运行中·端口 19786 / 构建 / 启动于 /
 * 两条橙色版本警告」「插件状态：下载引擎 可用 / TG 入库 可用 / 1/179 在传」「运行状态：
 * Telegram 插件 运行中 端口 19787 / FFmpeg / yt-dlp」，顶栏还有「进行中 1」。
 *
 * 判据（★ = 有牙，装回旧实现必红）：
 *   A0  关于视图真实渲染（settings-tab-about 可点 + about-logs 在场）—— 防「打到空气」恒绿
 *   A1 ★ 关于视图里所有状态卡 testid 全部消失（about-plugins / about-plugins-runtime /
 *        about-plugin-list / about-engine-build / about-engine-started / stale / mismatch）
 *   A2 ★ 关于视图可见文本不含任何状态监控词（运行中/可用/在传/端口/构建/启动于…）
 *   A3 ★ 顶栏右槽无 context-active / context-speed（设置页 + 下载页两处各验一次）
 *   A4  底栏 statusbar / statusbar-conn 仍在场 —— 证明状态没被删光，只是搬回唯一家
 *   A5 ★ 统一口径说明在场且含「统一下载管理」
 *   A6 ★ 不再出现「下载引擎 可用 / TG 入库 / 普通下载 / 其他下载」这类按来源分列
 *   A7 ★ 「关于」分区导航描述不再承诺「运行态 / 状态」（说明与内容一致，不谎报）
 *   牙齿 `--teeth`：goto 并切到「关于」后，往真实 DOM 注入旧实现的等价可观测结果
 *       （状态卡 + 分来源说明 + 顶栏状态读数 + 旧导航描述）⇒ A1/A2/A3/A5/A6/A7 必红、exit 1。
 *
 * 数据安全：只读 UI，不写库、不改服务端、不删用户数据。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug794')
fs.mkdirSync(SHOTS, { recursive: true })

const UI = process.env.BUG794_UI || 'http://127.0.0.1:5180/'
const TEETH = process.argv.includes('--teeth')

let checks = 0
let failed = 0
function check(name, ok, extra = '') {
  checks += 1
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickSel(page, sel, { timeout = 20000 } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await delay(250)
  }
  return false
}
async function waitFor(page, sel, timeout = 25000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await delay(300)
  }
  return 0
}

/** 旧实现遗留在「关于」页的状态卡锚点（BUG-748/749 时代）。 */
const LEGACY_STATUS_TESTIDS = [
  'about-plugins',
  'about-plugins-runtime',
  'about-plugin-list',
  'about-plugin-tg-service',
  'about-plugins-unknown',
  'about-engine-build',
  'about-engine-started',
  'about-engine-stale',
  'about-engine-build-mismatch',
]

/** 状态监控词：只要出现在「关于」可见文本里即违规（不是按钮/标题/输入框）。 */
const STATUS_RE = /运行中|未运行|可用|不可用|在传|端口|构建|启动于|已安装|未安装|实时已连接|进行中|已下载/g
/** 分来源说明词：用户裁定所有下载任务统一下载管理，不区分任何来源。 */
const SPLIT_RE = /下载引擎\s*可用|TG\s*入库|普通下载|其他下载/g

/** 采集一个渲染面的全部可判读事实。 */
async function collect(page) {
  return page.evaluate((legacy) => {
    const sec = document.querySelector('[data-sec="about"]')
    const aboutText = sec ? (sec.innerText || sec.textContent || '').trim() : ''
    const legacyHits = legacy.filter((id) => !!document.querySelector(`[data-testid="${id}"]`))
    const unified = document.querySelector('[data-testid="about-unified-downloads"]')
    return {
      hasAboutSec: !!sec,
      hasLogs: !!document.querySelector('[data-testid="about-logs"]'),
      hasTab: !!document.querySelector('[data-testid="settings-tab-about"]'),
      tabDesc: (() => {
        const el = document.querySelector('[data-testid="settings-tab-about"]')
        return el ? (el.innerText || el.textContent || '').trim() : ''
      })(),
      aboutText,
      legacyHits,
      unifiedText: unified ? (unified.textContent || '').trim() : null,
      topStatusCount: document.querySelectorAll(
        '[data-testid="context-active"], [data-testid="context-speed"]',
      ).length,
      statusbar: !!document.querySelector('[data-testid="statusbar"]'),
      statusbarConn: !!document.querySelector('[data-testid="statusbar-conn"]'),
    }
  }, LEGACY_STATUS_TESTIDS)
}

/** 牙齿：把旧实现的可观测结果装回真实 DOM（不是改代码，是反向变异）。 */
async function injectLegacy(page) {
  await page.evaluate(() => {
    const sec = document.querySelector('[data-sec="about"]')
    if (sec) {
      const card = document.createElement('div')
      card.setAttribute('data-testid', 'about-plugins')
      card.textContent =
        '插件状态 各插件与引擎的运行状态（只读） 下载引擎 可用 TG 入库 可用 1/179 在传 ' +
        '运行中 端口 19786 构建 8d9ca64cc2df 启动于 11-04 08:12'
      sec.appendChild(card)
    }
    const unified = document.querySelector('[data-testid="about-unified-downloads"]')
    if (unified) unified.textContent = '插件状态：下载引擎 可用 / TG 入库 可用（分来源显示）'
    const tab = document.querySelector('[data-testid="settings-tab-about"]')
    if (tab) {
      const p = tab.querySelector('p')
      if (p) p.textContent = '版本与运行态'
    }
    const bar = document.querySelector('[data-testid="context-bar"]')
    if (bar) {
      const active = document.createElement('span')
      active.setAttribute('data-testid', 'context-active')
      active.textContent = '进行中 1'
      const speed = document.createElement('span')
      speed.setAttribute('data-testid', 'context-speed')
      speed.textContent = '速度 1.0 MB/s'
      bar.appendChild(active)
      bar.appendChild(speed)
    }
  })
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(UI, { timeout: 60000 })
    await waitFor(page, '[data-testid="nav-settings"]', 30000)
    const entered = await clickSel(page, '[data-testid="nav-settings"]')
    check('A0a settings view reachable', entered)
    const tabbed = await clickSel(page, '[data-testid="settings-tab-about"]')
    check('A0b about tab reachable', tabbed)
    await waitFor(page, '[data-sec="about"]', 25000)
    await delay(500)

    if (TEETH) await injectLegacy(page)

    const a = await collect(page)
    check('A0 ★ about view really rendered (tab + about-logs anchors)',
      a.hasAboutSec && a.hasTab && a.hasLogs,
      `sec=${a.hasAboutSec} tab=${a.hasTab} logs=${a.hasLogs}`)

    check('A1 ★ no legacy status cards in about view',
      a.legacyHits.length === 0,
      `hits=${JSON.stringify(a.legacyHits)}`)

    const statusHits = a.aboutText.match(STATUS_RE) || []
    check('A2 ★ about view text contains no status-monitoring words',
      statusHits.length === 0,
      `hits=${JSON.stringify(statusHits.slice(0, 8))}`)

    check('A3a ★ top bar has no status chips (settings view)',
      a.topStatusCount === 0,
      `count=${a.topStatusCount}`)

    check('A4 status monitoring still lives in the bottom statusbar',
      a.statusbar && a.statusbarConn,
      `statusbar=${a.statusbar} conn=${a.statusbarConn}`)

    const unified = a.unifiedText || ''
    check('A5 ★ unified-download statement present',
      unified.includes('统一下载管理'),
      `text="${unified}"`)

    const splitHits = a.aboutText.match(SPLIT_RE) || []
    check('A6 ★ no per-source download split in about view',
      splitHits.length === 0,
      `hits=${JSON.stringify(splitHits.slice(0, 8))}`)

    check('A7 ★ about tab description no longer promises runtime status',
      !/运行态|状态|runtime/i.test(a.tabDesc),
      `desc="${a.tabDesc}"`)

    await page.screenshot(path.join(SHOTS, TEETH ? '01-about-teeth.png' : '01-about-clean.png'))

    /* 第二个渲染面：下载域顶栏（ContextBarActions 里的 SpeedChip 也已撤除）。 */
    const dl = await clickSel(page, '[data-testid="nav-download"]')
    if (dl) {
      await delay(600)
      const n = await page.evaluate(() => document.querySelectorAll(
        '[data-testid="context-active"], [data-testid="context-speed"]',
      ).length)
      check('A3b ★ download view top bar has no status chips', n === 0, `count=${n}`)
      await page.screenshot(path.join(SHOTS, TEETH ? '02-download-teeth.png' : '02-download-clean.png'))
    } else {
      check('A3b ★ download view reachable', false, 'nav-download not found')
    }
  } finally {
    await browser.close()
  }
  console.log(`SUMMARY checks=${checks} failed=${failed}${TEETH ? ' (teeth mode)' : ''}`)
  if (failed > 0) process.exit(1)
})().catch((e) => { console.error('VERIFY ERROR', e); process.exit(1) })
