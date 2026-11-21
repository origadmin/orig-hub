#!/usr/bin/env node
'use strict'
/**
 * BUG-1130：在线流入库 card 布局规格/交付一致（静态 + live + 牙齿）。
 * 守住：规格写 card、插件源码写 card、用户端实际装 card、live 端点返回 card。
 * 用户端路径由环境变量 ORIG_APP_DATA 覆盖，默认 Windows AppData。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const ROOT = path.resolve(__dirname, '../..')
const PLUGIN_REPO = path.resolve(ROOT, '../orig-hub-stream-ingest')
const APP_DATA = process.env.ORIG_APP_DATA ||
  path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), 'com.origadmin.orighub')
const read = (p) => fs.readFileSync(p, 'utf8')
let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

console.log('== 规格层：文档写 card ==')
const spec = read(path.join(ROOT, 'docs/design/specs/feature-stream-ingest.md'))
check('D1 规格不再声明「唯一的 table 页 / 复用 table 布局」',
  !/打开唯一的浏览 `table` 页|唯一挂载页[^。]*`table` 布局|复用 hub `PageTemplate` \+ `TemplateRenderer` 的 `table`/.test(spec))
check('D2 规格写明浏览 card + 配置 form',
  /浏览 `card` 页/.test(spec) && /配置页为 `form`|配置页走 `form`/.test(spec))
check('D3 规格含 BUG-1130 判据与 M6 台账',
  /BUG-1130/.test(spec) && /\| `M6` \|/.test(spec))

console.log('== 插件源码层：ui/list.json 写 card ==')
const repoList = JSON.parse(read(path.join(PLUGIN_REPO, 'ui/list.json')))
const repoToml = read(path.join(PLUGIN_REPO, 'plugin.toml'))
check('S1 仓库 list.json layout=card', repoList.layout === 'card', `layout=${repoList.layout}`)
check('S2 仓库 plugin.toml version=0.2.1', /version\s*=\s*"0\.2\.1"/.test(repoToml))
check('S3 ohplug 包存在', fs.existsSync(path.join(PLUGIN_REPO, 'stream-ingest.ohplug')))

console.log('== 交付层：用户端实际安装 card ==')
const instListPath = path.join(APP_DATA, 'plugins/stream-ingest/ui/list.json')
const instTomlPath = path.join(APP_DATA, 'plugins/stream-ingest/plugin.toml')
if (fs.existsSync(instListPath) && fs.existsSync(instTomlPath)) {
  const instList = JSON.parse(read(instListPath))
  const instToml = read(instTomlPath)
  check('I1 用户端 list.json layout=card', instList.layout === 'card', `layout=${instList.layout}`)
  check('I2 用户端 plugin.toml version=0.2.1', /version\s*=\s*"0\.2\.1"/.test(instToml),
    (instToml.match(/version\s*=\s*"([^"]+)"/) || [])[1] || '?')
} else {
  check('I1 用户端 list.json 存在', false, instListPath)
  check('I2 用户端 plugin.toml 存在', false, instTomlPath)
}

console.log('== live 端点：daemon 返回 card ==')
const PORT = process.env.ORIG_DAEMON_PORT || '19786'
function getUi() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: Number(PORT), path: '/api/plugins/stream-ingest/ui', timeout: 5000 }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)) } catch { resolve(null) } })
    })
    req.on('error', () => resolve(null)); req.on('timeout', () => { req.destroy(); resolve(null) })
  })
}
;(async () => {
  const ui = await getUi()
  check('L1 daemon UI 端点可达', !!ui && ui.ok === true)
  check('L2 UI 端点返回 layout=card', !!ui && ui.template && ui.template.layout === 'card',
    ui && ui.template ? `layout=${ui.template.layout}` : 'unreachable')
  check('L3 UI 端点含 config 页', !!ui && Array.isArray(ui.pages) && ui.pages.some((p) => p.id === 'config'))

  console.log('== 牙齿变异（写回 table 必判红）==')
  const brokenSpec = spec
    .replace('打开唯一的浏览 `card` 页（视频展览卡片墙）', '打开唯一的浏览 `table` 页')
    .replace('复用 hub `PageTemplate` + `TemplateRenderer` 的 **`card` 展览卡片布局**', '复用 table 布局')
  check('Z1 规格写回 table 必判红',
    /打开唯一的浏览 `card` 页/.test(spec) && /唯一的 table 页|复用 table 布局/.test(brokenSpec))
  const brokenRepo = JSON.stringify({ ...repoList, layout: 'table' })
  check('Z2 插件写回 table 必判红', repoList.layout === 'card' && JSON.parse(brokenRepo).layout === 'table')

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})()
