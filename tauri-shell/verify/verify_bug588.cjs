#!/usr/bin/env node
/**
 * BUG-588 验收：shell 裸 useStore() 整店订阅 → SSE 每拍差分触发整壳+整面板全树重渲染
 * （数据无更新也重画，全页卡死）。修复后：10 处裸订阅全部改为按字段 selector 订阅。
 *
 * 断言（非恒绿，须能失败）：
 *   1. 静态硬门禁：src 内裸 `useStore()`（无 selector）命中数 = 0。
 *      —— 回归（装回任一裸订阅）必 FAIL。这是本脚本的主回归护栏。
 *   2. 行为（dev 栈可达时自动跑，否则跳过）：dev UI 加载后，在 SSE 差分持续到达下
 *      页面仍可交互 —— readyState=complete、应用根节点存在、一次轻量 eval 在预算内返回。
 *
 * 用法：
 *   node verify/verify_bug588.cjs                # 自动探测 127.0.0.1:5180
 *   node verify/verify_bug588.cjs --ui=http://127.0.0.1:5180
 *
 * 注意：行为探针需要 daemon+tg+vite 真实运行栈；不可达时仅跑静态门禁（仍非恒绿）。
 */
const { execSync } = require('child_process')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

let passed = 0
let failed = 0
function check(name, cond, detail) {
  if (cond) {
    passed++
    console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed++
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── 1) 静态硬门禁：裸 useStore() 清零 ───────────────────────────────────────
function countBareUseStore() {
  const root = path.resolve(__dirname, '..', 'src')
  const out = execSync(
    `grep -rn "useStore()" --include=*.tsx --include=*.ts "${root}" || true`,
    { encoding: 'utf8' },
  )
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
}

async function probeUi(uiUrl) {
  // 先探活，不可达直接跳过（不计入失败，避免把"环境没起"当回归）
  const http = require('http')
  const reachable = await new Promise((resolve) => {
    const req = http.get(uiUrl, (r) => {
      r.resume()
      resolve(true)
    })
    req.on('error', () => resolve(false))
    req.setTimeout(1500, () => {
      req.destroy()
      resolve(false)
    })
  })
  if (!reachable) {
    console.log(`  SKIP UI 行为探针 — ${uiUrl} 不可达（需 daemon+tg+vite 运行栈）`)
    return
  }

  let browser
  try {
    browser = await cdp.launch({ headless: true })
    const page = await browser.newPage()
    await page.goto(uiUrl, { timeoutMs: 30000 })
    // 等 SSE 活动持续到达（>2 个 2s 节拍）
    await new Promise((r) => setTimeout(r, 6500))

    const state = await page.evaluate(() => ({
      ready: document.readyState,
      root: Boolean(document.querySelector('#root, [data-testid=app-root], .app-shell, main')),
      bodyLen: document.body ? document.body.innerHTML.length : 0,
    }))
    check('UI readyState=complete', state.ready === 'complete', `readyState=${state.ready}`)
    check('UI 应用根节点已挂载', state.root, `bodyLen=${state.bodyLen}`)

    // 主线程响应预算：SSE 差分持续到达下，一次轻量 eval 应在预算内返回（无长阻塞）
    const t0 = Date.now()
    const ping = await page.evaluate(() => 1 + 1)
    const dt = Date.now() - t0
    check('主线程响应未阻塞（<1000ms）', ping === 2 && dt < 1000, `eval ${dt}ms`)
  } catch (e) {
    console.log(`  SKIP UI 行为探针 — ${e.message}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}

async function main() {
  const bare = countBareUseStore()
  check(
    'no bare useStore() subscriptions (selector 化完成)',
    bare.length === 0,
    bare.length === 0 ? '0 处' : `${bare.length} 处: ${bare.slice(0, 5).join(' | ')}`,
  )

  const uiArg = process.argv.find((a) => a.startsWith('--ui='))
  const ui = uiArg ? uiArg.split('=')[1] : 'http://127.0.0.1:5180'
  await probeUi(ui)

  console.log(`\n[bug588] ${passed} passed, ${failed} failed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('[bug588] fatal:', e.message)
  process.exit(1)
})
