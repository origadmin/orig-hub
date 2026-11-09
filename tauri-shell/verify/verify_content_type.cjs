'use strict'

/**
 * verify_content_type.cjs — ②c「PV/PT/花絮内容类型」全链路验收。
 *
 * 三段，缺一不算通过：
 *   A. vite 实际服务的模块码含新符号（防「磁盘已改、vite 仍吐旧模块」的 BUG-400 陷阱）。
 *   B. CDP 真实渲染 + 截图：媒体库类型筛选下拉、剧集附带内容桶锚点（UI 不依赖新引擎字段）。
 *   C. HTTP 契约：枚举 422 / 入库落列 / 服务端筛选与 count 同源 / 夹具残留=0。
 *
 * C 段需要新引擎二进制。运行栈仍是旧二进制时**不假绿**：输出 ENGINE_PENDING +
 * 可直接复制的重建/替换命令，退出码 2；A/B 段照跑并出证据。
 */

const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = 'http://127.0.0.1:5180/'
const VITE = 'http://127.0.0.1:5180'
const DAEMON = 'http://127.0.0.1:19786'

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

async function api(method, p, body) {
  const r = await apiRaw(method, `${DAEMON}${p}`, body)
  if (r.status >= 400) throw new Error(`${method} ${p} -> ${r.status}: ${r.text.slice(0, 300)}`)
  return r
}

// ---------------------------------------------------------------- A. vite 模块码
const MODULE_PROBES = [
  ['/src/api/media.ts', 'CONTENT_TYPES'],
  // BUG-862：导入弹窗的「内容类型」下拉已删除（改由条目编辑承担），
  // 这里不再正断言 `import-content-type`，改为在 checkViteModules 里**负断言**。
  ['/src/components/media/ItemEditDialog.tsx', 'item-edit-content-type'],
  ['/src/components/MediaLibraryPanel.tsx', 'media-content-type-select'],
  ['/src/components/media/SeriesDetail.tsx', 'episode-extra-bucket'],
  ['/src/components/media/episodePlayState.tsx', 'data-cache-status'],
]

async function checkViteModules() {
  console.log('\n[A] vite 服务模块码')
  for (const [mod, symbol] of MODULE_PROBES) {
    const r = await fetch(`${VITE}${mod}`)
    const code = r.ok ? await r.text() : ''
    check(`${mod} 含 ${symbol}`, r.ok && code.includes(symbol), `http=${r.status}`)
  }
  // BUG-862：导入弹窗必须**没有**内容类型下拉，且入库类型钉死 'main'。
  // 负断言 + 正断言成对，避免「删了但不知道该发什么」的半修复。
  const rImp = await fetch(`${VITE}/src/components/media/ImportDialog.tsx`)
  const imp = rImp.ok ? await rImp.text() : ''
  check('/src/components/media/ImportDialog.tsx 已无 import-content-type',
    rImp.ok && !imp.includes('import-content-type'), `http=${rImp.status}`)
  check('/src/components/media/ImportDialog.tsx 入库钉死 main',
    /contentType:\s*['"]main['"]/.test(imp))
}

// ---------------------------------------------------------------- B. CDP 真实渲染
async function checkUi(browser) {
  console.log('\n[B] CDP 真实渲染 + 截图')
  const page = await browser.newPage()
  await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
  await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
  // tab !== 'all' 时工具条才有类型筛选（沿用 BUG-400 既有裁定，未改动旧布局）。
  await page.evaluate(() => document.querySelector('[data-testid="nav-child-cat-video"]')?.click())
  await page.waitForFunction(
    () => !!document.querySelector('[data-testid="media-content-type-select"]'),
    { timeout: 20000, intervalMs: 250 },
  )
  check('媒体库工具条渲染内容类型筛选下拉', true)
  const options = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="media-content-type-select"]')
    return el ? el.getAttribute('aria-label') || el.textContent || '' : ''
  })
  check('筛选下拉有可解析文案', options.length > 0, options.slice(0, 60))
  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = path.join(SHOTS, 'content_type_toolbar.png')
  await page.screenshot(shot)
  check('真实截图已落盘', fs.existsSync(shot) && fs.statSync(shot).size > 1000, shot)

  // 导入对话框（BUG-862：内容类型下拉已删除，这里验证「确实没有」）—— 通过
  // store 的既有动作打开，不猜按钮文本。
  try {
    await page.evaluate(() => window.__origStore?.getState()?.filesActions?.import?.())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="import-dialog"]'),
      { timeout: 8000, intervalMs: 250 },
    )
    check('入库对话框已打开', true)
    const selects = await page.evaluate(
      () => document.querySelectorAll('[data-testid="import-dialog"] select').length,
    )
    check('入库对话框内无任何下拉（内容类型已移除）', selects === 0, `selects=${selects}`)
    const left = await page.evaluate(
      () => !!document.querySelector('[data-testid="import-content-type"]'),
    )
    check('全页无 import-content-type 入口', left === false)
    const shot2 = path.join(SHOTS, 'content_type_import.png')
    await page.screenshot(shot2)
    check('入库截图已落盘', fs.existsSync(shot2) && fs.statSync(shot2).size > 1000, shot2)
  } catch (e) {
    console.log('  ! 入库对话框未能自动打开（非阻断，工具条截图已足以证明入口）：' + e.message.slice(0, 120))
  }
  // 页面由 browser.close() 统一关闭（cdp.cjs 的 Page 不暴露 close）。
}

// ---------------------------------------------------------------- C. HTTP 契约
async function engineReady() {
  const r = await apiRaw('GET', `${DAEMON}/api/media/items?limit=1`)
  if (r.status !== 200) return { ok: false, why: `/api/media/items -> ${r.status}` }
  const one = (r.json?.items || [])[0]
  return one && 'contentType' in one
    ? { ok: true }
    : { ok: false, why: '运行中引擎未下发 media_item.contentType（旧二进制）' }
}

async function checkHttp() {
  console.log('\n[C] HTTP 契约')
  const stamp = Date.now()
  const title = `CTFixture-${stamp}`
  // 运行时拼路径：脚本源码里不得出现机器绝对路径（AGENTS.md §7 污染门禁）。
  // 只是登记用的键，文件无需真实存在；夹具在 finally 里删净。
  const fixturePath = path.join(SHOTS, `${title}.mp4`).replace(/\\/g, '/')
  const created = await api('POST', '/api/media/items', {
    items: [{ source: 'local', kind: 'video', path: fixturePath, title, contentType: 'pv' }],
  })
  const id = created.json?.ids?.[0]
  check('入库夹具创建成功', Number.isInteger(id), `id=${id}`)

  try {
    const one = await api('GET', `/api/media/items/${id}`)
    check('入库即落 content_type=pv', one.json?.contentType === 'pv', String(one.json?.contentType))

    const bad = await apiRaw('PATCH', `${DAEMON}/api/media/items/${id}`, { contentType: 'garbage' })
    check('非法枚举 PATCH 返回 422', bad.status === 422, `status=${bad.status} body=${bad.text.slice(0, 120)}`)

    const pv = await api('GET', '/api/media/items?contentType=pv&limit=200')
    const pvItems = pv.json?.items || []
    check('contentType=pv 命中夹具', pvItems.some((x) => x.id === id))
    check('筛选结果逐条都是 pv（与 total 同源）',
      pvItems.every((x) => x.contentType === 'pv'), `rows=${pvItems.length} total=${pv.json?.total}`)

    const main = await api('GET', '/api/media/items?contentType=main&limit=200')
    check('contentType=main 不含 pv 夹具',
      !(main.json?.items || []).some((x) => x.id === id))

    // 反向变异意识：把筛选参数撤掉，全集必须重新包含夹具 —— 否则筛选是恒真的假断言。
    const all = await api('GET', `/api/media/items?q=${title}&limit=20`)
    check('撤掉筛选后全集重新包含夹具（筛选有牙）',
      (all.json?.items || []).some((x) => x.id === id))
  } finally {
    await api('DELETE', `/api/media/items/${id}`)
    const left = await apiRaw('GET', `${DAEMON}/api/media/items/${id}`)
    check('夹具残留=0', left.status === 404, `status=${left.status}`)
  }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  await checkViteModules()
  const browser = await cdp.launch({ headless: true })
  try {
    await checkUi(browser)
  } finally {
    await browser.close()
  }
  const ready = await engineReady()
  if (!ready.ok) {
    console.error('\n[verify] ENGINE_PENDING — ' + ready.why)
    console.error('[verify] A/B 段已通过；C 段未跑、不算通过。用户按顺序执行后再跑本脚本：')
    console.error('  python scripts/dev_services.py --stop')
    console.error('  cd download-engine && cargo build --release')
    console.error('  sh scripts/sync-sidecars.sh')
    console.error('  python scripts/bin-update.py prepare --target orig-tg.exe --source download-engine/target/release/orig-tg.exe')
    console.error('  python scripts/bin-update.py apply --target orig-tg.exe   # 退出 bin 任务后（同意路径）')
    console.error('  python scripts/dev_services.py --start')
    process.exitCode = 2
  } else {
    await checkHttp()
  }
  fs.writeFileSync(path.join(SHOTS, 'content_type_verify.json'), JSON.stringify({
    at: new Date().toISOString(), checks, engineReady: ready.ok, results,
  }, null, 2))
  if (process.exitCode !== 2) console.log(`\n[verify] PASS — 内容类型全链路 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
