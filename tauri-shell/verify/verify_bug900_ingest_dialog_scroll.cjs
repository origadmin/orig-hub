'use strict'
/**
 * verify_bug900_ingest_dialog_scroll.cjs — 缓存入库弹窗纵向溢出：底部按钮必须恒定可达。
 *
 * 用户 2026-11-10 21:24 报障：「缓存入库 排版有问题，内容溢出后按钮无法选中」。
 *
 * 判据（缺一不算通过）：
 *   A. vite 模块码：弹窗为「header 固定 / body 唯一滚动 / footer 固定」两段式结构；
 *      旧结构（只有剧集列表 flex-1 可收缩）不得残留。
 *   B. 真实渲染：小视口 + 长内容夹具下，先证明 body **真的溢出**（否则按钮可见是恒绿），
 *      再断言取消/提交按钮矩形完全落在视口内、中心点 elementFromPoint 命中按钮本体、
 *      body 滚到最底后按钮仍可达、footer 不在滚动体内。
 *   C. 真交互：点击「取消」后弹窗关闭 —— 证明按钮不是「看得见点不着」。
 *   D. 截图落盘；无可用夹具时 NO_FIXTURE 退出码 2，绝不假绿；零写副作用（POST 拦截）。
 *
 * 反恒绿：装回 HEAD 的旧结构时 A 段必判红、B 段几何必判红（反向变异）。
 *
 * 运行：dev 栈在线时 `node verify_bug900_ingest_dialog_scroll.cjs`。
 */
const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')
const endpoints = require('./_lib_endpoints.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')

let checks = 0
const results = []
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  results.push({ name, ok, detail: detail ?? null })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function checkModules(app) {
  console.log('\n[A] vite 服务模块码（结构判据）')
  const r = await fetch(`${app}/src/components/TgPanel.tsx`)
  const code = r.ok ? await r.text() : ''
  check('TgPanel 模块可取', code.length > 0)
  // 非空壳：没有弹窗的模块会让下面所有负断言恒绿。
  check('模块仍含缓存入库弹窗（非空壳）', code.includes('tg-filter-cache-dialog'))
  check('存在唯一滚动体 tg-filter-cache-body', code.includes('tg-filter-cache-body'))
  check('存在固定 header', code.includes('tg-filter-cache-header'))
  check('存在固定 footer', code.includes('tg-filter-cache-footer'))
  check('footer 带 shrink-0', /tg-filter-cache-footer[\s\S]{0,220}shrink-0|shrink-0[\s\S]{0,220}tg-filter-cache-footer/.test(code))
  check('旧结构已移除（不再只有列表可收缩）',
    !code.includes('min-h-0 flex-1 overflow-y-auto rounded-md'))
  const iBody = code.indexOf('tg-filter-cache-body')
  const iFooter = code.indexOf('tg-filter-cache-footer')
  check('滚动体在操作区之前', iBody > 0 && iFooter > iBody, `body=${iBody} footer=${iFooter}`)
}

const LONG_TITLE =
  '九五至尊风云第三季 EP1-6 全集完整版 简介 妈妈的女大是大佬 ' +
  '#ai短剧 #母子 #熟女 #家庭伦理 #反转 #高能 #都市 #情感 #短剧推荐 #追剧 ' +
  '补番 合集 高清 无删减 网盘 资源 分享 精选 必看 完结 全集 连载 中字 原声'

async function openDialog(page, app) {
  await page.setViewport({ width: 900, height: 600 })
  await page.goto(app + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), {
    timeout: 30000, intervalMs: 250,
  })
  // 零写副作用：所有 POST 在页面内被空成功响应拦下。
  await page.evaluate(() => {
    const orig = window.fetch
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const method = (init && init.method) || 'GET'
        if (method === 'POST' && url.indexOf('/api/') >= 0) {
          return Promise.resolve(new Response('{}', {
            status: 200, headers: { 'content-type': 'application/json' },
          }))
        }
      } catch (_e) { /* 拦截失败不得影响产品请求 */ }
      return orig.apply(this, arguments)
    }
  })
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())

  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  let hasEntry = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true).catch(() => false)
  if (!hasEntry) {
    const hasMenu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!hasMenu) return { ok: false, reason: 'no tg-monitor-menu' }
    const hasRow = await page.waitForFunction(
      () => !!document.querySelector('[data-testid="tg-monitor-row"]'),
      { timeout: 25000, intervalMs: 250 },
    ).then(() => true).catch(() => false)
    if (!hasRow) return { ok: false, reason: 'no tg-monitor-row' }
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    hasEntry = await page.waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true).catch(() => false)
  }
  if (!hasEntry) return { ok: false, reason: 'no cache-ingest entry' }
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), {
    timeout: 15000, intervalMs: 200,
  })
  return { ok: true }
}

/** 制造真实长内容：长标题 → 多行关键词 chips；再展开收集规则编辑态。 */
async function inflateContent(page) {
  await page.evaluate((title) => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, title)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const cb = document.querySelector('[data-testid="tg-filter-cache-add-rule"]')
    if (cb && !cb.checked) cb.click()
  }, LONG_TITLE)
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="tg-filter-cache-rule-keywords"]'),
    { timeout: 8000, intervalMs: 150 },
  ).catch(() => {})
  const edit = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="tg-filter-cache-rule-edit"]')
    if (b) b.click()
    return !!b
  })
  return { edit }
}

function measure(page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[data-testid="tg-filter-cache-dialog"]')
    const body = document.querySelector('[data-testid="tg-filter-cache-body"]')
    const footer = document.querySelector('[data-testid="tg-filter-cache-footer"]')
    const submit = document.querySelector('[data-testid="tg-filter-cache-submit"]')
    const cancel = document.querySelector('[data-testid="tg-filter-cache-cancel"]')
    const geom = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      const cx = Math.round(r.left + r.width / 2)
      const cy = Math.round(r.top + r.height / 2)
      const hit = document.elementFromPoint(cx, cy)
      return {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        left: Math.round(r.left), right: Math.round(r.right),
        w: Math.round(r.width), h: Math.round(r.height),
        inViewport: r.top >= 0 && r.bottom <= window.innerHeight &&
          r.left >= 0 && r.right <= window.innerWidth && r.width > 0 && r.height > 0,
        hit: !!hit && (hit === el || el.contains(hit)),
      }
    }
    return {
      dialog: !!dialog, body: !!body, footer: !!footer,
      vw: window.innerWidth, vh: window.innerHeight,
      scrollHeight: body ? body.scrollHeight : 0,
      clientHeight: body ? body.clientHeight : 0,
      footerInsideBody: !!(body && footer && body.contains(footer)),
      submit: geom(submit), cancel: geom(cancel),
    }
  })
}

async function runUi(browser, app) {
  const page = await browser.newPage()
  const opened = await openDialog(page, app)
  if (!opened.ok) return { noFixture: true, reason: opened.reason }

  console.log('\n[B] CDP 真实渲染：小视口 + 长内容夹具')
  await inflateContent(page)
  let m = await measure(page)
  check('弹窗已打开（否则下面的几何断言恒绿）', m.dialog)
  check('header/body/footer 三段都在', m.body && m.footer)
  check('footer 不在滚动体内（结构独立）', !m.footerInsideBody)
  check('夹具确实造成溢出（否则按钮可见是假绿）',
    m.scrollHeight > m.clientHeight + 4,
    `scrollH=${m.scrollHeight} clientH=${m.clientHeight} vh=${m.vh}`)
  check('提交按钮矩形完全在视口内', m.submit && m.submit.inViewport,
    m.submit && `${m.submit.top}..${m.submit.bottom} / ${m.vh}`)
  check('取消按钮矩形完全在视口内', m.cancel && m.cancel.inViewport,
    m.cancel && `${m.cancel.top}..${m.cancel.bottom} / ${m.vh}`)
  check('提交按钮中心点命中按钮本体', m.submit && m.submit.hit)
  check('取消按钮中心点命中按钮本体', m.cancel && m.cancel.hit)

  // 滚到最底：内容变化也不许把操作区推走。
  await page.evaluate(() => {
    const b = document.querySelector('[data-testid="tg-filter-cache-body"]')
    if (b) b.scrollTop = b.scrollHeight
  })
  m = await measure(page)
  check('滚到底部后提交按钮仍在视口内且可命中', m.submit && m.submit.inViewport && m.submit.hit)
  check('滚到底部后取消按钮仍在视口内且可命中', m.cancel && m.cancel.inViewport && m.cancel.hit)

  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'bug900_ingest_dialog_scroll.png')
  await page.screenshot(shot)
  check('弹窗截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000)

  console.log('\n[C] 真交互：取消按钮必须点得动')
  await page.click('[data-testid="tg-filter-cache-cancel"]')
  const closed = await page.waitForFunction(
    () => !document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
    { timeout: 8000, intervalMs: 150 },
  ).then(() => true).catch(() => false)
  check('点击取消后弹窗关闭（不是看得见点不着）', closed)
  return { noFixture: false }
}

async function main() {
  const ep = await endpoints.resolve()
  const app = String(ep.app).replace(/\/$/, '')
  await checkModules(app)
  const browser = await cdp.launch({ headless: true })
  let outcome
  try {
    outcome = await runUi(browser, app)
  } finally {
    await browser.close()
  }
  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(
    path.join(SHOTS, 'bug900_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results, outcome }, null, 2),
  )
  if (outcome && outcome.noFixture) {
    console.log(`\n[verify] NO_FIXTURE — ${outcome.reason}（退出码 2，不假绿）`)
    process.exit(2)
  }
  console.log(`\n[verify] PASS — BUG-900 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
