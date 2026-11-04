'use strict'

/**
 * BUG-809 真栈 UI 验收：设置页「本地插件」导入卡（承接 BUG-808 影响面）。
 *
 * 判据：
 *  - 设置页 → 插件分区可见「导入 .ohplug」卡（`local-plugin-import`）；
 *  - 经 daemon 安装一个真实 `.ohplug`（与按钮同源端点 `POST /api/plugins/install`）
 *    后，UI 重读 `/api/config` 在注册表列表里渲染该项，并显示「已停用」(enabled=false)；
 *  - 点卸载（`uninstall-local-plugin-<id>`）后该项消失（目录+注册表双清由 daemon 集成测试覆盖）。
 *
 * 注：headless web 模式下无 Tauri 原生文件选择器，`importLocalPlugin` 会先判 `isTauri()`
 * 而走「需桌面端」分支；故安装动作由本脚本以同源 HTTP 端点代触发，等价于桌面端点选后的落库结果。
 *
 * 依赖：真实运行栈 daemon(19786) + vite(5180)。
 * Usage: node verify_bug809_ui.cjs
 * Exit:  0 通过 / 1 环境失败 / 2 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execSync } = require('node:child_process')
const cdp = require('./lib/cdp.cjs')

const DAEMON = 'http://127.0.0.1:19786'
const VITE = 'http://127.0.0.1:5180'
const SHOTS = path.resolve(__dirname, '..', 'verify_shots', 'bug809')
const PLUGIN_ID = 'bug809ui'

const checks = []
function ok(name, cond, detail) {
  checks.push({ name, pass: Boolean(cond), detail: detail || '' })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

function runPy(code) {
  const f = path.join(os.tmpdir(), `gen-${process.pid}-${Math.random().toString(36).slice(2)}.py`)
  fs.writeFileSync(f, code)
  const fcmd = f.replace(/\\/g, '/')
  return execSync(`python3 ${JSON.stringify(fcmd)}`).toString().trim()
}

function makePkg(id) {
  const pkg = path.join(os.tmpdir(), `${id}.ohplug`)
  const py =
    `import zipfile\n` +
    `z = zipfile.ZipFile(r'''${pkg}''', 'w')\n` +
    `z.writestr('plugin.toml', 'id = "${id}"\\nlabel = "BUG-809 Demo"\\nversion = "1.0"\\nkind = "library"\\nprovides = ["resolver"]\\n')\n` +
    `z.writestr('bin/run', 'x')\n` +
    `z.close()\n`
  runPy(py)
  if (!fs.existsSync(pkg)) throw new Error('makePkg: ' + pkg + ' not created')
  return pkg
}

async function daemonInstall(pkgPath) {
  const res = await fetch(`${DAEMON}/api/plugins/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: pkgPath, sha256: null }),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { code: res.status, json }
}

async function daemonUninstall(id) {
  try {
    const res = await fetch(`${DAEMON}/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' })
    return res.status
  } catch { return -1 }
}

// 清理可能残留的测试插件（避免污染空态与列表判据）
const LEFTOVER = ['py809', 'bug809ui', 'bug808demo', 'manual809']
async function cleanupLeftover() {
  for (const id of LEFTOVER) {
    try {
      const res = await fetch(`${DAEMON}/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (res.status === 200) console.log(`  [cleanup] removed leftover ${id}`)
    } catch {}
  }
}

async function clickTestid(page, tid) {
  return page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
}

async function existsTestid(page, tid) {
  return page.evaluate((t) => !!document.querySelector(`[data-testid="${t}"]`), tid)
}

async function textOfTestid(page, tid) {
  return page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    return el ? el.innerText : ''
  }, tid)
}

async function waitTestid(page, tid, timeout = 20000) {
  await page.waitForFunction(
    (t) => !!document.querySelector(`[data-testid="${t}"]`),
    { timeout, intervalMs: 250, args: [tid] },
  )
}

// 把元素滚入视口（设置页内容在内部滚动容器，viewport 截图需先定位）
async function scrollIntoView(page, tid) {
  await page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, tid)
  await new Promise((r) => setTimeout(r, 300))
}

// 浏览器侧直接读 daemon config（全 URL，绕开 UI 刷新时机），用于诊断
async function browserConfigPlugins(page) {
  return page.evaluate(async () => {
    try {
      const r = await fetch('http://127.0.0.1:19786/api/config', { cache: 'no-store' })
      if (!r.ok) return { err: 'status ' + r.status }
      const d = await r.json()
      return { ids: (d.plugins || []).map((p) => `${p.id}:reg=${!!p.registry}:en=${!!p.enabled}`) }
    } catch (e) {
      return { err: String(e) }
    }
  })
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true })
  let installed = false

  // 先清掉历史残留测试插件，保证空态判据准确
  await cleanupLeftover()

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    page.setViewport({ width: 1440, height: 900 })

    // 1) 打开 vite UI
    await page.goto(VITE + '/', { timeout: 90000, settleMs: 1500 })
    await waitTestid(page, 'nav-settings', 30000)
    ok('UI 加载且侧栏可见', true)

    // 2) 进入设置页 → 插件分区
    await clickTestid(page, 'nav-settings')
    await waitTestid(page, 'settings-tab-plugins', 15000)
    await clickTestid(page, 'settings-tab-plugins')
    await waitTestid(page, 'local-plugin-import', 15000)
    ok('插件分区渲染「本地插件」导入卡', true)

    // 3) 截图：导入卡 + 空态（先把卡滚入视口，viewport 截图才会含它）
    await scrollIntoView(page, 'local-plugin-import')
    const shotEmpty = path.join(SHOTS, '01-import-card-empty.png')
    await page.screenshot(shotEmpty)
    const emptyHint = await textOfTestid(page, 'local-plugin-import')
    ok('空态文案存在（尚未安装本地插件）', /尚未安装本地插件/.test(emptyHint), emptyHint.replace(/\n/g, ' ').slice(0, 40))

    // 4) 经 daemon 安装真实 .ohplug（与按钮同源端点），校验 ok:true
    const pkg = makePkg(PLUGIN_ID)
    const inst = await daemonInstall(pkg)
    installed = inst.json && inst.json.ok === true
    ok('daemon 安装 → 200 & ok:true', inst.code === 200 && installed, `code=${inst.code} ok=${inst.json && inst.json.ok}`)

    // 诊断：浏览器侧是否能看到刚装的插件
    const diagBefore = await browserConfigPlugins(page)
    console.log('  [diag] browser sees plugins:', JSON.stringify(diagBefore))

    // 5) 真实桌面流里 installPlugin 会 invalidateConfig + refreshPlugins；headless web 无法驱动
    //    原生文件选择器，故以「整页重载」强制 getConfig 重新拉取（绕过 4s TTL 缓存）来反映安装结果。
    await page.goto(VITE + '/', { timeout: 90000, settleMs: 1500 })
    await waitTestid(page, 'nav-settings', 30000)
    await clickTestid(page, 'nav-settings')
    await waitTestid(page, 'settings-tab-plugins', 15000)
    await clickTestid(page, 'settings-tab-plugins')
    await waitTestid(page, `uninstall-local-plugin-${PLUGIN_ID}`, 20000)
    ok('安装后 UI 注册表列表出现该项', true, `id=${PLUGIN_ID}`)

    // 6) 该项显示「已停用」（enabled=false 默认值）
    const cardText = await textOfTestid(page, 'local-plugin-import')
    ok('UI 显示「已停用」', /已停用/.test(cardText), cardText.replace(/\n/g, ' ').slice(0, 60))

    // 7) 截图：已安装态（滚入视口，确保含注册表列表项与「已停用」）
    await scrollIntoView(page, 'local-plugin-import')
    const shotInstalled = path.join(SHOTS, '02-import-card-installed.png')
    await page.screenshot(shotInstalled)

    // 8) 点卸载 → 项消失
    await clickTestid(page, `uninstall-local-plugin-${PLUGIN_ID}`)
    await page.waitForFunction(
      (t) => !document.querySelector(`[data-testid="${t}"]`),
      { timeout: 20000, intervalMs: 250, args: [`uninstall-local-plugin-${PLUGIN_ID}`] },
    ).catch(() => {})
    const stillThere = await existsTestid(page, `uninstall-local-plugin-${PLUGIN_ID}`)
    ok('卸载后注册表项从 UI 消失', !stillThere)

    // 9) 浏览器侧错误收集（favicon.ico 是浏览器自发探测，与功能无关，按 cdp.cjs 文档排除）
    const perr = page.pageErrors()
    const cerr = page.consoleErrors().filter((e) => !/favicon\.ico/.test(e))
    ok('无未捕获页面异常', perr.length === 0, perr.slice(0, 2).join(' | '))
    ok('无 console error', cerr.length === 0, cerr.slice(0, 2).join(' | '))

    const failed = checks.filter((c) => !c.pass)
    console.log(`\n${checks.length - failed.length}/${checks.length} passed`)
    console.log(`evidence: ${shotEmpty}`)
    console.log(`evidence: ${shotInstalled}`)
    await browser.close()
    process.exit(failed.length ? 2 : 0)
  } catch (e) {
    console.error('FATAL', e && e.message ? e.message : e)
    try { await browser.close() } catch {}
    process.exit(1)
  } finally {
    // 仅在确实装过、且尚未在 UI 卸载成功时清理残渣
    if (installed) {
      const st = await daemonUninstall(PLUGIN_ID)
      console.log(`[cleanup] uninstall ${PLUGIN_ID} -> ${st}`)
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
