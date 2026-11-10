'use strict'
/**
 * verify_bug883_ingest_content_type.cjs — 内容类型是**入库动作**的选择项（BUG-883）。
 *
 * 用户原话：「之前说的 PT PV 花絮等等是作为入库的选择项，结果实现到了导入目录。」
 * 判据（缺一不算通过）：
 *   A. 模块码：缓存入库弹窗有 `tg-filter-cache-content-type`，选项来自 `CONTENT_TYPES`；
 *      单条/相册入库与批量入库的请求契约都带 `contentType`；导入目录不写该字段。
 *   B. 真实渲染：打开真实缓存入库弹窗，选择项可见、默认正片、选项含 PV / PT / 花絮。
 *   C. 真实提交：选 PV → 点提交 → 截获 `POST /api/tg/cache/tasks` 请求体，
 *      断言 `contentType === 'pv'`（不是"源码里看着有"）。
 *   D. 零副作用：写请求在浏览器内被拦成空成功响应，验收不产生真实任务 / 监控规则 /
 *      落盘字节；夹具自清由「不写」保证。
 *
 * 反恒绿：
 *   - A 段同时断言模块非空壳、C 段先断言「截获到请求」再读 `contentType`；
 *   - 装回 HEAD 的无选择项版本时 A/B 断言必红（反向变异）。
 *   - 没有可用的 TG 监控夹具时输出 NO_FIXTURE 并以退出码 2 结束，绝不假绿。
 *
 * 运行：dev 栈在线时 `node verify_bug883_ingest_content_type.cjs`。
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
  console.log('\n[A] vite 服务模块码')
  const get = async (p) => {
    const r = await fetch(`${app}/src/${p}`)
    return r.ok ? await r.text() : ''
  }
  const tg = await get('components/TgPanel.tsx')
  const api = await get('api/tg.ts')
  const filter = await get('components/TgFilterPanel.tsx')
  const imp = await get('components/media/ImportDialog.tsx')
  check('四个模块都可取', tg.length > 0 && api.length > 0 && filter.length > 0 && imp.length > 0)
  check('缓存入库弹窗含内容类型选择项', tg.includes('tg-filter-cache-content-type'))
  check('选项来自唯一清单 CONTENT_TYPES', tg.includes('CONTENT_TYPES'))
  check('入队契约携带 contentType', api.includes('opts.contentType'))
  check('批量入库透传 contentType', filter.includes('choice.contentType'))
  check('导入目录不产生 contentType', !/contentType\s*:/.test(imp))
  // 非空壳：没有入队调用的模块会让上面几条负断言恒绿。
  check('入库模块仍含入队调用（非空壳）', tg.includes('enqueueCacheTask'))
}

async function runUi(browser, app) {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto(app + '/', { waitUntil: 'domcontentloaded' })

  // 页面就绪后才装截获器，避免拦掉启动期的写请求。
  await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), {
    timeout: 30000,
    intervalMs: 250,
  })
  await page.evaluate(() => {
    window.__cap883 = []
    const orig = window.fetch
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const method = (init && init.method) || 'GET'
        if (method === 'POST' && url.indexOf('/api/tg/cache/tasks') >= 0 && init && init.body) {
          window.__cap883.push(String(init.body))
        }
        if (method === 'POST' && url.indexOf('/api/') >= 0) {
          return Promise.resolve(
            new Response('{}', {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          )
        }
      } catch (_e) { /* 记录失败不得影响产品请求 */ }
      return orig.apply(this, arguments)
    }
  })

  console.log('\n[B] CDP 真实渲染：缓存入库弹窗')
  await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
  const ENTRY = () =>
    !!document.querySelector('[data-testid="album-cache-ingest"]') ||
    !!document.querySelector('[data-testid="bubble-cache-ingest"]')
  // 真实栈上频道内容默认展开 ⇒ 优先用现成的「缓存入库」按钮；没有再走监控频道菜单。
  let hasEntry = await page
    .waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
    .then(() => true)
    .catch(() => false)
  if (!hasEntry) {
    const hasMenu = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="tg-monitor-menu"]')
      if (b) b.click()
      return !!b
    })
    if (!hasMenu) return { noFixture: true, reason: 'no tg-monitor-menu' }
    const hasRow = await page
      .waitForFunction(() => !!document.querySelector('[data-testid="tg-monitor-row"]'), {
        timeout: 25000,
        intervalMs: 250,
      })
      .then(() => true)
      .catch(() => false)
    if (!hasRow) return { noFixture: true, reason: 'no tg-monitor-row' }
    await page.evaluate(() => document.querySelector('[data-testid="tg-monitor-row"]')?.click())
    hasEntry = await page
      .waitForFunction(ENTRY, { timeout: 25000, intervalMs: 250 })
      .then(() => true)
      .catch(() => false)
  }
  if (!hasEntry) return { noFixture: true, reason: 'no cache-ingest entry' }

  await page.evaluate(() => {
    const el =
      document.querySelector('[data-testid="album-cache-ingest"]') ||
      document.querySelector('[data-testid="bubble-cache-ingest"]')
    if (el) el.click()
  })
  await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'), {
    timeout: 15000,
    intervalMs: 200,
  })

  const shape = await page.evaluate(() => {
    const trigger = document.querySelector('[data-testid="tg-filter-cache-content-type-select"]')
    return {
      dialog: !!document.querySelector('[data-testid="tg-filter-cache-dialog"]'),
      row: !!document.querySelector('[data-testid="tg-filter-cache-content-type"]'),
      trigger: !!trigger,
      triggerText: trigger ? trigger.textContent.trim() : '',
      name: document.querySelector('[data-testid="tg-filter-cache-name"]')?.value ?? '',
    }
  })
  check('入库弹窗已打开（否则"没有选择项"会是恒绿）', shape.dialog)
  check('弹窗内有内容类型选择项', shape.row && shape.trigger)
  check('默认类型 = 正片 / Main', /正片|Main/.test(shape.triggerText), shape.triggerText)

  await page.click('[data-testid="tg-filter-cache-content-type-select"]')
  const opts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="option"]')).map((e) => e.textContent.trim()),
  )
  check(
    '选项含 PV / PT / 花絮',
    opts.includes('PV') && opts.includes('PT') && opts.some((x) => /花絮|Bonus/.test(x)),
    opts.join(','),
  )
  const picked = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('[role="option"]')).find(
      (e) => e.textContent.trim() === 'PV',
    )
    if (el) el.click()
    return !!el
  })
  check('PV 选项可点选', picked)
  const after = await page.evaluate(() =>
    document.querySelector('[data-testid="tg-filter-cache-content-type-select"]')?.textContent.trim(),
  )
  check('选择后触发器显示 PV', after === 'PV', after)

  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'bug883_ingest_content_type.png')
  await page.screenshot(shot)
  check('弹窗截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000)

  console.log('\n[C] 真实提交：截获入队请求体')
  // 标题为空时补一个（React 受控输入要 native setter + input 事件），否则 doSubmit 直接拦下。
  await page.evaluate(() => {
    const input = document.querySelector('[data-testid="tg-filter-cache-name"]')
    if (input && !input.value.trim()) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(input, 'BUG-883 验收入库')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  // 取消「添加到收集规则」，让提交路径尽量短；所有 POST 仍被截获器拦下，零真实写入。
  await page.evaluate(() => {
    const cb = document.querySelector('[data-testid="tg-filter-cache-add-rule"]')
    if (cb && cb.checked) cb.click()
  })
  await page.click('[data-testid="tg-filter-cache-submit"]')
  const captured = await page
    .waitForFunction(() => (window.__cap883 || []).length > 0, {
      timeout: 20000,
      intervalMs: 250,
    })
    .then(() => true)
    .catch(() => false)
  check('截获到入队请求（否则下面的断言无意义）', captured)
  const bodies = await page.evaluate(() => window.__cap883 || [])
  let payload = null
  try { payload = JSON.parse(bodies[0]) } catch (_e) { /* 留给断言 */ }
  check('请求体可解析', payload !== null && Array.isArray(payload.messageIds), bodies[0].slice(0, 200))
  check('请求体携带所选内容类型 PV', payload && payload.contentType === 'pv', payload && payload.contentType)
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
    path.join(SHOTS, 'bug883_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results, outcome }, null, 2),
  )
  if (outcome && outcome.noFixture) {
    console.log(`\n[verify] NO_FIXTURE — ${outcome.reason}（退出码 2，不假绿）`)
    process.exit(2)
  }
  console.log(`\n[verify] PASS — BUG-883 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
