'use strict'

/**
 * verify_bug862_import_type.cjs — 「导入本地目录」不得携带剧集域维度（BUG-862）。
 *
 * 用户 2026-11-10 第 4 条原话：
 *   「文件管理的导入本地目录出现了奇怪的东西,我可以确定PT,PV,花絮等功能根源性设计错误.
 *     因为导入目录这个按钮绝对不可能出现这部分相关的设计.」
 *
 * 判据（缺一不算通过）：
 *   A. vite 服务的 ImportDialog 模块**不再含** `import-content-type`，且不再写
 *      `contentType` 字段（BUG-883：导入目录不产生内容类型，缺省由后端列 DEFAULT main 兜底）。
 *   B. 真实渲染：弹窗内 `select` 数 = 0；整页无 `import-content-type`。
 *   C. 真实链路：扫描一个真临时目录 → 点 `import-confirm` → 截获 `POST /api/media/items`
 *      的请求体，断言 `items[0].contentType === undefined`（不是"源码里看着没有"）；
 *      类型由入库动作的批级选择项产生，见 verify_bug883_ingest_content_type.cjs。
 *   D. 夹具自清：删掉导入的条目 + 删临时目录，残留断言 = 0。
 *
 * 反恒绿：
 *   - C 段的截获器在断言前先自检"截获到了至少一个请求"，且请求体带夹具路径，
 *     否则 `items[0]` 取空会静默变成 undefined === undefined —— 那种绿是假绿；
 *   - B 段同时断言弹窗**确实打开了**（`import-dialog` 存在），避免"弹窗没开所以没有
 *     select"这种恒绿通过。
 */

const fs = require('fs')
const os = require('os')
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

async function apiRaw(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch (_e) { /* non-json */ }
  return { status: res.status, text, json }
}

// ---------------------------------------------------------------- A. 模块码
async function checkModule(app) {
  console.log('\n[A] vite 服务模块码')
  const r = await fetch(`${app}/src/components/media/ImportDialog.tsx`)
  const code = r.ok ? await r.text() : ''
  check('ImportDialog 模块可取', r.ok && code.length > 0, `http=${r.status}`)
  check('已无 import-content-type', !code.includes('import-content-type'))
  check('导入链路不产生内容类型字段', !/contentType\s*:/.test(code))
  // 反向证伪：同一份模块里必须仍能读到"入库动作"，否则"没有下拉"可能只是文件变空。
  check('模块仍含入库调用（非空壳）', code.includes('importMediaItems(') && code.includes('scanDirectory('))
}

// ---------------------------------------------------------------- B/C. CDP
async function checkUi(browser, app, daemon, tmpDir, fixtureName) {
  console.log('\n[B] CDP 真实渲染')
  const page = await browser.newPage()
  await page.goto(app + '/', { waitForRoot: true, settleMs: 1500 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="media-search-input"]'),
    { timeout: 20000, intervalMs: 250 },
  )

  // 截获器：只记录 POST /api/media/items 的请求体（不改请求、不阻断）。
  await page.evaluate(() => {
    window.__cap862 = []
    const orig = window.fetch
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        const method = (init && init.method) || 'GET'
        if (method === 'POST' && url.indexOf('/api/media/items') >= 0 && init && init.body) {
          window.__cap862.push(String(init.body))
        }
      } catch (_e) { /* 记录失败不得影响产品请求 */ }
      return orig.apply(this, arguments)
    }
  })

  await page.evaluate(() => window.__origStore?.getState()?.filesActions?.import?.())
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="import-dialog"]'),
    { timeout: 15000, intervalMs: 250 },
  )
  check('导入弹窗已打开（否则下面的"没有下拉"是恒绿）', true)

  const selects = await page.evaluate(
    () => document.querySelectorAll('[data-testid="import-dialog"] select').length,
  )
  check('弹窗内下拉数 = 0', selects === 0, `selects=${selects}`)
  const legacy = await page.evaluate(
    () => !!document.querySelector('[data-testid="import-content-type"]'),
  )
  check('整页无 import-content-type', legacy === false)

  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'bug862_import_dialog.png')
  await page.screenshot(shot)
  check('弹窗截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000, shot)

  console.log('\n[C] 真实导入链路（扫描真目录 → 点确认 → 看请求体）')
  // React 受控输入：必须走原生 setter + input 事件，直接赋值不触发 onChange。
  await page.evaluate((dir) => {
    const el = document.querySelector('[data-testid="import-dir"]')
    if (!el) throw new Error('import-dir missing')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, dir)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, tmpDir)
  await page.click('[data-testid="import-scan"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="import-dialog"] li').length > 0,
    { timeout: 20000, intervalMs: 250 },
  )
  const listed = await page.evaluate(
    () => document.querySelectorAll('[data-testid="import-dialog"] li').length,
  )
  check('扫描出 1 个夹具文件', listed === 1, `rows=${listed}`)

  await page.click('[data-testid="import-confirm"]')
  await page.waitForFunction(() => (window.__cap862 || []).length > 0, {
    timeout: 20000,
    intervalMs: 250,
  })
  const bodies = await page.evaluate(() => window.__cap862 || [])
  check('截获到入库请求（否则后面的断言无意义）', bodies.length > 0, `n=${bodies.length}`)
  let payload = null
  try { payload = JSON.parse(bodies[0]) } catch (_e) { /* 报错留给断言 */ }
  check('请求体可解析', payload !== null && Array.isArray(payload.items), bodies[0].slice(0, 160))
  const item = payload && payload.items ? payload.items[0] : null
  check('请求体带路径', item && String(item.path).indexOf(fixtureName) >= 0, item && item.path)
  check("导入请求不携带 contentType（类型由入库动作产生）", item && item.contentType === undefined, item && item.contentType)
  return fixtureName
}

// ---------------------------------------------------------------- D. 清理
async function cleanup(daemon, prefix, tmpDir) {
  console.log('\n[D] 夹具自清')
  // 检索用**不含扩展名**的前缀：`q` 对带 `.mp4` 的整串不命中（实测），
  // 用它清理会 0 命中、把残留留给自己之后的批次（第一次跑就踩了）。
  const q = await apiRaw('GET', `${daemon}/api/media/items?q=${encodeURIComponent(prefix)}&limit=50`)
  const items = (q.json && q.json.items) || []
  // 先证明"导入真的写进了库"——否则下面的「残留=0」是空断言（什么都没发生也叫 0）。
  check('导入真的写库了（否则残留断言是空转）', items.length >= 1, `found=${items.length}`)
  const seriesIds = [...new Set(items.map((i) => i.seriesId).filter((n) => Number.isInteger(n)))]
  for (const it of items) await apiRaw('DELETE', `${daemon}/api/media/items/${it.id}`)
  const after = await apiRaw('GET', `${daemon}/api/media/items?q=${encodeURIComponent(prefix)}&limit=50`)
  const left = (after.json && after.json.items) || []
  check('媒体库残留 = 0', left.length === 0, `deleted=${items.length} left=${left.length}`)

  // 导入会自动建剧集（seriesTitle = 文件名）——测试夹具不许在用户媒体库里留一个空剧集。
  let seriesLeft = 0
  for (const sid of seriesIds) {
    await apiRaw('DELETE', `${daemon}/api/media/series/${sid}`)
    const one = await apiRaw('GET', `${daemon}/api/media/series/${sid}`)
    if (one.status !== 404) seriesLeft += 1
  }
  check('夹具自动建剧集残留 = 0', seriesLeft === 0, `series=${seriesIds.join(',') || '-'} left=${seriesLeft}`)

  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (_e) { /* ignore */ }
  check('临时目录已删', !fs.existsSync(tmpDir), tmpDir)
}

async function main() {
  const ep = await endpoints.resolve()
  const app = String(ep.app).replace(/\/$/, '')
  const daemon = String(ep.daemon).replace(/\/$/, '')

  const stamp = Date.now()
  const prefix = `bug862-fixture-${stamp}`
  const fixtureName = `${prefix}.mp4`
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig862-'))
  fs.writeFileSync(path.join(tmpDir, fixtureName), Buffer.alloc(2048, 7))

  await checkModule(app)
  const browser = await cdp.launch({ headless: true })
  try {
    await checkUi(browser, app, daemon, tmpDir.replace(/\\/g, '/'), fixtureName)
  } finally {
    await browser.close()
  }
  await cleanup(daemon, prefix, tmpDir)

  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(
    path.join(SHOTS, 'bug862_verify.json'),
    JSON.stringify({ at: new Date().toISOString(), checks, results }, null, 2),
  )
  console.log(`\n[verify] PASS — BUG-862 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
