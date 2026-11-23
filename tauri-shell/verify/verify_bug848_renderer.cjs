#!/usr/bin/env node
/**
 * BUG-848 验收②：**声明式模板渲染 + 动态导航**（`git diff = 0` 那条硬指标）
 *
 * 判据来自 BUG-848 档「验收判据」第二条：
 *   - 四布局由**同一份 schema** 渲染（`table` / `detail` / `form` / `dashboard`）；
 *   - `page-title` 每屏恰好 1 个（BUG-1135：须位于 context-bar-header 内，内容区不得再有标题）；
 *   - 新插件注册后侧栏出现 TAB 且页面可渲染 —— 且前端**零改动**（本脚本不改任何前端文件，
 *     只用注册表 + 模板 JSON 驱动，正是「装上即用」的机器证据）。
 *
 * 同时验三道 fail-closed 边界（取不到 ≠ 没有）：
 *   - 未注册 ⇒ 404；已停用 ⇒ 409；模板越界/非法 ⇒ 422 且带原因。
 *
 * 夹具自清：写注册表前先备份 `plugins.toml`，结束时恢复目录与注册表并断言「残留 = 0」。
 *
 * 用法：node tauri-shell/verify/verify_bug848_renderer.cjs
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const PAGE = process.env.ORIG_PAGE || 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIG_DAEMON || 'http://127.0.0.1:19786'
const PLUGIN_ID = 'demo848'

let checks = 0
let failed = 0
function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

/** daemon 的 `tg_data_dir()` 同款判定：优先含真实库数据的 APPDATA 目录。 */
function dataDir() {
  const cands = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'com.origadmin.orighub') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'OrigHub') : null,
  ].filter(Boolean)
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'tg', 'store.db'))) return c
  }
  return cands[cands.length - 1] || os.tmpdir()
}

const LAYOUTS = {
  table: {
    id: 'main',
    title: 'Demo848 Tasks',
    layout: 'table',
    dataSource: { path: `/api/plugin/${PLUGIN_ID}/tasks`, pagination: true },
    columns: [
      { key: 'name', label: '名称', type: 'text' },
      { key: 'status', label: '状态', type: 'badge' },
      { key: 'size', label: '大小', type: 'bytes' },
    ],
    actions: [{ id: 'retry', label: '重试', method: 'POST', path: `/api/plugin/${PLUGIN_ID}/control` }],
  },
  detail: {
    id: 'main',
    title: 'Demo848 Detail',
    layout: 'detail',
    dataSource: { path: `/api/plugin/${PLUGIN_ID}/detail` },
    groups: [{ title: '概况', items: [{ key: 'name', label: '名称', type: 'text' }] }],
  },
  form: {
    id: 'main',
    title: 'Demo848 Form',
    layout: 'form',
    dataSource: { path: `/api/plugin/${PLUGIN_ID}/settings` },
    fields: [
      { key: 'token', label: 'Token', type: 'text' },
      { key: 'quality', label: '质量', type: 'number' },
    ],
    actions: [{ id: 'save', label: '保存', method: 'POST', path: `/api/plugin/${PLUGIN_ID}/settings` }],
  },
  dashboard: {
    id: 'main',
    title: 'Demo848 Dashboard',
    layout: 'dashboard',
    dataSource: { path: `/api/plugin/${PLUGIN_ID}/stats` },
    tiles: [
      { key: 'active', label: '进行中', type: 'number' },
      { key: 'bytes', label: '总量', type: 'bytes' },
    ],
  },
}

/**
 * 从注册表文本里剔除本夹具的条目（`[[plugins]]` 表按表头切分）。
 * 前一次运行若崩在清理前，残留条目会被这里剔除，避免重复注册。
 */
function stripFixture(tomlText) {
  if (!tomlText) return ''
  return (
    tomlText
      // 顶层 `plugins = []` 是「空表」写法；它与后面的 `[[plugins]]` 表冲突
      // （TOML 里同一个键不能既定义为数组又定义为表数组），必须去掉，
      // 否则整个注册表解析失败 → daemon 静默当成空表（见 BUG-856）。
      .replace(/^\s*plugins\s*=\s*\[\s*\]\s*$/m, '')
      .split(/(?=\[\[plugins\]\])/)
      .filter((seg) => !/id = "demo848"/.test(seg))
      .join('')
  )
}

function registryBlock(enabled, uiRel = 'ui/main.json') {
  return [
    '[[plugins]]',
    `id = "${PLUGIN_ID}"`,
    'label = "Demo 848"',
    'version = "1.0"',
    'kind = "library"',
    'provides = []',
    `ui = "${uiRel}"`,
    `enabled = ${enabled ? 'true' : 'false'}`,
    'installed_at = 0',
    '',
  ].join('\n')
}

async function ui(id) {
  const res = await fetch(`${DAEMON}/api/plugins/${encodeURIComponent(id)}/ui`)
  const text = await res.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  return { status: res.status, body, text }
}

async function main() {
  const DATA = dataDir()
  const root = path.join(DATA, 'plugins')
  const tomlPath = path.join(root, 'plugins.toml')
  const pluginDir = path.join(root, PLUGIN_ID)
  const backup = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, 'utf8') : null

  console.log(`data dir: ${DATA}`)
  const cleanup = () => {
    try {
      if (fs.existsSync(pluginDir)) fs.rmSync(pluginDir, { recursive: true, force: true })
      if (backup === null) {
        if (fs.existsSync(tomlPath)) fs.rmSync(tomlPath, { force: true })
      } else {
        fs.writeFileSync(tomlPath, backup, 'utf8')
      }
    } catch (e) {
      console.error('CLEANUP ERR', e)
    }
  }

  try {
    // ── 0. 前置：未注册 ⇒ 404（fail-closed，不是「空页面」）────────────────
    cleanup()
    const pre = await ui(PLUGIN_ID)
    ok('S0 未注册 ⇒ 404（不伪装成空页）', pre.status === 404, `status=${pre.status}`)

    fs.mkdirSync(path.join(pluginDir, 'ui'), { recursive: true })
    fs.mkdirSync(root, { recursive: true })

    // ── 1. 四布局：同一 schema 家族驱动，逐个落盘 → HTTP → UI 渲染 ─────────
    const browser = await cdp.launch({ headless: true })
    const page = await browser.newPage()

    for (const [layout, tpl] of Object.entries(LAYOUTS)) {
      fs.writeFileSync(path.join(pluginDir, 'ui', 'main.json'), JSON.stringify(tpl, null, 2), 'utf8')
      fs.writeFileSync(tomlPath, `${stripFixture(backup)}${registryBlock(true)}`, 'utf8')

      const r = await ui(PLUGIN_ID)
      ok(`S1[${layout}] GET /api/plugins/:id/ui ⇒ 200`, r.status === 200, `status=${r.status} ${r.status !== 200 ? r.text.slice(0, 160) : ''}`)
      ok(
        `S2[${layout}] 模板 layout 回读一致`,
        !!r.body && r.body.template && r.body.template.layout === layout,
        r.body ? `got=${(r.body.template || {}).layout}` : '',
      )

      await page.goto(PAGE, { waitForRoot: true, settleMs: 3500 })
      const navBtn = await page.evaluate((id) => {
        const el = document.querySelector(`[data-testid="nav-plugin-${id}"]`)
        if (!el) return { present: false }
        el.click()
        return { present: true, label: (el.textContent || '').trim() }
      }, PLUGIN_ID)
      ok(`S3[${layout}] 侧栏出现插件 TAB（注册表驱动，无前端改动）`, navBtn.present, navBtn.label || '')
      await new Promise((r2) => setTimeout(r2, 1800))

      const dom = await page.evaluate((lay) => {
        const pageRoot = document.querySelector('[data-testid="plugin-page"]')
        const titleEl = document.querySelector('[data-testid="page-title"]')
        return {
          pageRoot: !!pageRoot,
          layoutRoot: !!document.querySelector(`[data-testid="plugin-page-${lay}"]`),
          // BUG-1135：plugin-page-title 已从内容区删除，存在即为回退违规。
          title: document.querySelectorAll('[data-testid="plugin-page-title"]').length,
          pageTitles: document.querySelectorAll('[data-testid="page-title"]').length,
          titleInBar: !!titleEl && !!titleEl.closest('[data-testid="context-bar-header"]'),
          titleText: (titleEl?.textContent || '').trim(),
          errorShown: !!document.querySelector('[data-testid="plugin-error"]'),
          errorText: (document.querySelector('[data-testid="plugin-error"]')?.textContent || '').trim(),
        }
      }, layout)

      ok(`S4[${layout}] 宿主渲染出 plugin-page 壳`, dom.pageRoot)
      ok(`S5[${layout}] 布局容器 plugin-page-${layout} 存在`, dom.layoutRoot)
      ok(`S6[${layout}] 内容区无重复标题 plugin-page-title`, dom.title === 0, `count=${dom.title}`)
      ok(`S7[${layout}] 屏幕 page-title 恰好 1 个`, dom.pageTitles === 1, `count=${dom.pageTitles}`)
      // BUG-1135：只数数量不够 —— 旧实现两个标题都在内容区、工具栏空白时 S6/S7 仍全绿。
      ok(`S7b[${layout}] page-title 位于工具栏 context-bar-header 内`, dom.titleInBar,
        `inBar=${dom.titleInBar} text=${JSON.stringify(dom.titleText)}`)
      ok(`S7c[${layout}] 工具栏标题文案非空`, dom.titleText.length > 0,
        `text=${JSON.stringify(dom.titleText)}`)
      // 数据端点尚无 /api/plugin/:id/* 代理：渲染器必须**直出原因**而不是空态。
      ok(
        `S8[${layout}] 数据取不到时直出原因（取不到 ≠ 没有）`,
        dom.errorShown && dom.errorText.length > 0,
        dom.errorText.slice(0, 80),
      )

      if (layout === 'table') {
        const tableDom = await page.evaluate(() => ({
          table: !!document.querySelector('[data-testid="plugin-table"]'),
          headers: [...document.querySelectorAll('[data-testid="plugin-table"] thead th')]
            .map((th) => (th.textContent || '').trim())
            .filter((x) => x !== ''),
          rows: document.querySelectorAll('[data-testid="plugin-row"]').length,
        }))
        // 表格壳与表头**只由 schema 的 columns 决定**（数据取不到时表头照样在）：
        // 这正是「插件只出声明、宿主渲染」的可观测形态。
        ok('S9[table] 表格壳由 columns 驱动渲染', tableDom.table)
        ok(
          'S9b[table] 表头由 schema columns 生成（3 列，中文 label 直出）',
          tableDom.headers.length === 3 && tableDom.headers[0] === '名称',
          `headers=${JSON.stringify(tableDom.headers)}`,
        )
        ok(
          'S9c[table] 数据取不到时不伪造行（行数 = 0，原因另处直出）',
          tableDom.rows === 0,
          `rows=${tableDom.rows}`,
        )
      }

    }
    await browser.close()

    // ── 2. 停用 ⇒ 409；模板越界 ⇒ 422（两条 fail-closed 边界）──────────────
    fs.writeFileSync(tomlPath, `${stripFixture(backup)}${registryBlock(false)}`, 'utf8')
    const disabled = await ui(PLUGIN_ID)
    ok('S10 已停用插件 ⇒ 409（停用不等于可渲染）', disabled.status === 409, `status=${disabled.status}`)

    fs.writeFileSync(
      path.join(pluginDir, 'ui', 'main.json'),
      JSON.stringify({ id: 'main', layout: 'table', dataSource: { path: 'https://example.com/x' } }, null, 2),
      'utf8',
    )
    fs.writeFileSync(tomlPath, `${stripFixture(backup)}${registryBlock(true)}`, 'utf8')
    const bad = await ui(PLUGIN_ID)
    ok(
      'S11 模板路径越出 /api/plugin/:id/ ⇒ 422 且带原因',
      bad.status === 422 && /outside|不在/.test(bad.text),
      `status=${bad.status} ${bad.text.slice(0, 120)}`,
    )

    // ── 3. 夹具自清 + 残留断言 ─────────────────────────────────────────────
    cleanup()
    const after = await ui(PLUGIN_ID)
    ok('S12 夹具清理后 ⇒ 404（残留 = 0）', after.status === 404, `status=${after.status}`)
    ok('S13 插件目录已删除', !fs.existsSync(pluginDir))
  } finally {
    cleanup()
  }

  console.log(`\n${checks - failed}/${checks} checks passed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(2)
})
