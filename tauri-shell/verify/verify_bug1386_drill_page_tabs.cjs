#!/usr/bin/env node
'use strict'
/**
 * BUG-1386 续（用户裁定）：依赖下钻上下文的插件子页不得作为裸 tab 暴露。
 *
 * 事实：tg-ref 的 `messages` / `message` 由 [[ui_page]] 自动变成侧栏 tab，
 * 但两页的 dataSource 必须带 {chatId} / {messageId} 才有数据。直接点 tab
 * 只能提示「请先从浏览页选择频道」——用户裁定这是错误交互：
 *「如果不能直接进入,为什么放TAB? 不能前面入口直接进去吗?」
 *
 * 需求：下钻页仍可通过行级 drill / 入口动作进入，但不进 tab 列表。
 * 判据：
 *   S1 后端 ui_page 契约支持 `tab = false`，默认 true（向后兼容）
 *   S2 pages 响应把 tab 字段下发给宿主
 *   S3 前端 PluginUiPage 类型带 tab?: boolean
 *   S4 宿主只用 tab !== false 过滤 tab 条，不过滤下钻导航
 *   S5 tg-ref 的 messages / message 标记 tab=false；account 保持默认可见
 *   R1 真栈无「频道内容」「消息详情」裸 tab
 *   R2 真栈保留「浏览 / 配置 / 账号」tab
 *   R3 从频道树选中频道后「打开内容页」可进入 messages 且数据加载
 *   R4 从 messages 行「详情」可进入 message（隐藏 tab 不妨碍 drill）
 *   R5 全程无「尚未完成必要配置」（BUG-1386 C4 不回归）
 *
 * --self-test 反向证伪：旧实现（无 tab 契约 / 无过滤）必须判红。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const SHELL = path.resolve(__dirname, '..')
const ROOT = path.resolve(SHELL, '..')
const RUST_PLUGINS = path.join(ROOT, 'download-engine', 'crates', 'orig-daemon', 'src', 'plugins.rs')
const RUST_ROUTES = path.join(ROOT, 'download-engine', 'crates', 'orig-daemon', 'src', 'routes.rs')
const DAEMON_TS = path.join(SHELL, 'src', 'api', 'daemon.ts')
const PAGE_TSX = path.join(SHELL, 'src', 'shell', 'PluginPage.tsx')
const PLUGIN_TOML = path.join(ROOT, '..', 'orig-hub-tg-ref', 'plugin.toml')
const APP_URL = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (n, ok, d = '') => {
  if (ok) { pass++; console.log(`PASS ${n}${d ? '  ' + d : ''}`) }
  else { fail++; console.log(`FAIL ${n}${d ? '  ' + d : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function declHasTab(src) {
  return /serde\(default[^\]]*\)\]\s*\n\s*pub\s+tab:\s*bool/.test(src)
    && /fn\s+default_[a-z_]*tab[a-z_]*\(\)\s*->\s*bool\s*\{\s*true\s*\}/.test(src)
}
function pagesExposeTab(src) {
  return /"tab"\s*:\s*decl\.tab/.test(src)
}
function tsTypeHasTab(src) {
  return /interface\s+PluginUiPage\s*\{[\s\S]*?\btab\??\s*:\s*boolean/.test(src)
}
function filterOnlyTabs(src) {
  const m = src.match(/items=\{pages([\s\S]{0,180}?)\.map\(/)
  if (!m) return false
  const chain = m[1]
  return /\.filter\(/.test(chain) && /tab\s*!==\s*false/.test(chain)
}
function drillUnaffected(src) {
  const navigate = src.match(/const\s+navigate[\s\S]{0,500}?\n\s*\}, \[page\]\)/)
  return !!navigate && !/\.filter\(/.test(navigate[0]) && !/tab\s*!==/.test(navigate[0])
}
function tomlPageTab(src, id) {
  const blocks = src.split('[[').slice(1)
  const block = blocks.find((b) => b.startsWith('ui_page]]') && b.includes(`id = "${id}"`))
  return block ? `[[${block}` : ''
}

function selfTest() {
  const GOOD = `#[serde(default = "default_ui_page_tab")]
pub tab: bool
fn default_ui_page_tab() -> bool { true }`
  const BAD = `pub tab: bool`
  check('T1 fixture 新契约通过', declHasTab(GOOD))
  check('T2 fixture 旧契约判红（反向证伪）', !declHasTab(BAD))
  const GOOD_FILTER = `items={pages.filter((p) => p.tab !== false).map((p): TabRowItem => ({`
  const BAD_FILTER = `items={pages.map((p): TabRowItem => ({`
  check('T3 fixture tab 过滤判据可判绿', /\.filter\(/.test(GOOD_FILTER) && /tab\s*!==\s*false/.test(GOOD_FILTER))
  check('T4 fixture 旧无过滤判红', !/\.filter\(/.test(BAD_FILTER))
  console.log(`\nBUG-1386 drill-page-tabs self-test: ${pass}/${pass + fail}`)
  return fail === 0
}

async function runtime() {
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(APP_URL, { waitForReady: true })
    await sleep(1500)
    await page.evaluate(() => {
      const c = document.querySelector('[data-testid="plugins-chevron"]')
      if (c && c.getAttribute('aria-expanded') === 'false') c.click()
    })
    await sleep(400)
    await page.click('[data-testid="nav-plugin-tg-ref"]')
    await sleep(1800)

    const tabs = await page.evaluate(() => ({
      main: !!document.querySelector('[data-testid="plugin-page-tab-main"]'),
      config: !!document.querySelector('[data-testid="plugin-page-tab-config"]'),
      account: !!document.querySelector('[data-testid="plugin-page-tab-account"]'),
      messages: !!document.querySelector('[data-testid="plugin-page-tab-messages"]'),
      message: !!document.querySelector('[data-testid="plugin-page-tab-message"]'),
    }))
    check('R1 无「频道内容 / 消息详情」裸 tab', !tabs.messages && !tabs.message, JSON.stringify(tabs))
    check('R2 保留浏览 / 配置 / 账号 tab', tabs.main && tabs.config && tabs.account, JSON.stringify(tabs))

    // 从频道树选一个频道，再走「打开内容页」入口
    await page.evaluate(() => {
      const n = document.querySelector('[data-testid^="plugin-tree-node-"]')
      if (n) n.click()
    })
    await sleep(1400)
    const hasOpen = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-open-messages"]'))
    check('R3a 频道树入口「打开内容页」可见', hasOpen)
    if (hasOpen) {
      await page.click('[data-testid="plugin-action-open-messages"]')
      await sleep(1800)
    }
    const msg = await page.evaluate(() => {
      const text = document.body.innerText || ''
      return {
        card: !!document.querySelector('[data-testid="plugin-card"]'),
        pageCard: !!document.querySelector('[data-testid="plugin-page-card"]'),
        rows: document.querySelectorAll('[data-testid="plugin-card"]').length,
        blocked: text.includes('请先从「浏览」页选择频道'),
        needsConfig: text.includes('尚未完成必要配置'),
        title: text.includes('频道内容'),
      }
    })
    check('R3b 下钻进入 messages 页且列表渲染', msg.pageCard && msg.rows > 0 && !msg.blocked,
      JSON.stringify(msg))
    check('R5 无 needsConfig 误报', !msg.needsConfig)

    const hasDetail = await page.evaluate(() => !!document.querySelector('[data-testid="plugin-action-detail"]'))
    check('R4a messages 行级「详情」入口可见', hasDetail)
    if (hasDetail) {
      await page.click('[data-testid="plugin-action-detail"]')
      await sleep(1500)
    }
    const detail = await page.evaluate(() => ({
      pane: !!document.querySelector('[data-testid="plugin-detail"]'),
      tabStillThere: !!document.querySelector('[data-testid="plugin-page-tab-message"]'),
      text: (document.body.innerText || '').slice(0, 200),
      needsConfig: (document.body.innerText || '').includes('尚未完成必要配置'),
    }))
    check('R4b 隐藏 tab 不妨碍进入 message 详情',
      detail.pane && !detail.tabStillThere && !detail.text.includes('请先从「浏览」页选择频道'),
      JSON.stringify(detail))
    check('R5b 下钻详情无 needsConfig 误报', !detail.needsConfig)
  } finally {
    if (browser) await browser.close()
  }
}

async function main() {
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1)
  }
  const rustPlugins = read(RUST_PLUGINS)
  const rustRoutes = read(RUST_ROUTES)
  const ts = read(DAEMON_TS)
  const tsx = read(PAGE_TSX)
  const toml = fs.existsSync(PLUGIN_TOML) ? read(PLUGIN_TOML) : ''
  check('S1 ui_page 契约支持 tab=false 且默认 true', declHasTab(rustPlugins))
  check('S2 pages 响应下发 tab 字段', pagesExposeTab(rustRoutes))
  check('S3 PluginUiPage 类型带 tab', tsTypeHasTab(ts))
  check('S4 宿主仅过滤 tab 条、不影响下钻导航', filterOnlyTabs(tsx) && drillUnaffected(tsx))
  check('S5 tg-ref messages/message 为下钻页、account 仍是 tab',
    /tab\s*=\s*false/.test(tomlPageTab(toml, 'messages'))
    && /tab\s*=\s*false/.test(tomlPageTab(toml, 'message'))
    && !/tab\s*=\s*false/.test(tomlPageTab(toml, 'account')))
  await runtime()
  console.log(`\nBUG-1386 drill-page-tabs: ${pass}/${pass + fail}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('ERR', e.message); process.exit(1) })
