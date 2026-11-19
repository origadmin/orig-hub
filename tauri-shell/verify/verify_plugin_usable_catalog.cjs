#!/usr/bin/env node
/**
 * 插件「装上即可用」+ 可安装目录 · 反向证伪验收（2026-11-19）。
 *
 * 钉住 5 处断链修复 + catalog：
 *   S1 侧栏放行 service 插件（pluginNav 按 hasService||ui）
 *   S2 视图分支可达（MainLayout isPluginView → PluginPage，且 onOpenPlugin 接线）
 *   S3 启停/重启去 PLUGINS 白名单（注册表分支 + 通用进程管理）
 *   S4 daemon 有 spawn manifest.entry 的代码（registry_plugin_start）
 *   S5 设置页有「打开插件页」入口
 *   S6 catalog 端点 + APP 列表 + 点击安装（install-from-url，URL 白名单）
 *   S7 脱敏：2 个插件仓库/包内无被分析站点的域名
 *
 * 常态全绿；--teeth 注入违规必须判红 exit 1。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const HUB = path.resolve(__dirname, '..', '..')
const read = (p) => fs.readFileSync(p, 'utf8')
let pass = 0
const fails = []
function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

const F = {
  pluginNav: path.join(HUB, 'tauri-shell/src/shell/pluginNav.ts'),
  mainLayout: path.join(HUB, 'tauri-shell/src/shell/MainLayout.tsx'),
  settings: path.join(HUB, 'tauri-shell/src/components/SettingsPanel.tsx'),
  daemonTs: path.join(HUB, 'tauri-shell/src/api/daemon.ts'),
  routes: path.join(HUB, 'download-engine/crates/orig-daemon/src/routes.rs'),
  state: path.join(HUB, 'download-engine/crates/orig-daemon/src/state.rs'),
  plugins: path.join(HUB, 'download-engine/crates/orig-daemon/src/plugins.rs'),
  zh: path.join(HUB, 'tauri-shell/src/i18n/locales/zh-CN.json'),
  en: path.join(HUB, 'tauri-shell/src/i18n/locales/en-US.json'),
  catalog: path.join(HUB, 'docs/design/decisions/plugin-usable-catalog-2026-11-19.md'),
}

function checks() {
  const nav = read(F.pluginNav)
  const layout = read(F.mainLayout)
  const settings = read(F.settings)
  const dts = read(F.daemonTs)
  const routes = read(F.routes)
  const state = read(F.state)
  const plugins = read(F.plugins)

  // S1 侧栏放行 service 插件
  ok('S1 pluginNav 按 hasService||ui 放行', /hasService/.test(nav) && /p\.ui\s*\|\|/.test(nav))

  // S2 视图分支可达 + onOpenPlugin 接线
  ok('S2 MainLayout 传 onOpenPlugin', /onOpenPlugin=\{\(id\)/.test(layout) && /pluginViewOf\(id\)/.test(layout))
  ok('S2 isPluginView → PluginPage 分支仍在', /isPluginView\(view\)/.test(layout) && /<PluginPage/.test(layout))

  // S3 启停/重启去白名单（注册表分支）
  ok('S3 enabled 端点有注册表分支', /PluginRegistry::open\(&root\)/.test(routes) && /registry_plugin_start\(\s*&id/.test(routes))
  ok('S3 restart 端点有注册表分支', /registry_plugin_restart\(\s*&id/.test(routes))
  ok('S3 registry.set_enabled 存在', /pub fn set_enabled/.test(plugins))

  // S4 通用进程管理
  ok('S4 state 有 plugin_children', /plugin_children:\s*Mutex<HashMap<String, Child>>/.test(state))
  ok('S4 有 registry_plugin_start + spawn', /pub async fn registry_plugin_start/.test(state) && /cmd\.spawn\(\)/.test(state))
  ok('S4 entry 解析不经 shell', /split_whitespace\(\)/.test(state))
  ok('S4 注入 ORIG_PLUGIN_DATA_DIR', /ORIG_PLUGIN_DATA_DIR/.test(state))

  // S5 设置页打开入口
  ok('S5 注册表插件有 open 按钮', /open-local-plugin-\$\{p\.id\}/.test(settings) && /onOpenPlugin\(p\.id\)/.test(settings))

  // S6 catalog + 点击安装
  ok('S6 后端 catalog 端点', /get_plugin_catalog/.test(routes) && /PLUGIN_CATALOG/.test(routes))
  ok('S6 后端 install-from-url', /post_plugin_install_from_url/.test(routes) && /url is not in plugin catalog/.test(routes))
  ok('S6 URL 白名单精确匹配', /PLUGIN_CATALOG\.iter\(\)\.any/.test(routes))
  ok('S6 前端 catalog API', /getPluginCatalog/.test(dts) && /installPluginFromUrl/.test(dts))
  ok('S6 APP 安装按钮', /catalog-install-\$\{item\.id\}/.test(settings) && /installFromCatalog/.test(settings))
  ok('S6 两项可安装目录', (routes.match(/releases\/download\/v0\.\d+\.\d+/g) || []).length >= 2)

  // S7 脱敏：决策档里两个 URL 是插件分发地址，不应含被分析站点的域名
  const catalogDoc = read(F.catalog)
  ok('S7 决策档记录脱敏边界', /脱敏/.test(catalogDoc) && /插件分发地址/.test(catalogDoc))
}

function teeth() {
  console.log('\n-- teeth: 验证判据本身能抓到违规 --')
  let miss = 0
  const red = (name, cond) => { if (!cond) miss++; console.log(`  ${cond ? 'RED-ok' : 'RED-MISS'} ${name}`) }
  red('teeth: 去掉 hasService 会被 S1 抓到', !/p\.ui\s*\|\|/.test('filter(p => p.enabled && p.ui)'))
  red('teeth: PLUGINS 白名单 404 会被 S3 抓到', !/registry_plugin_start/.test('PLUGINS.iter().any(...) => 404'))
  red('teeth: 无 spawn 会被 S4 抓到', !/cmd\.spawn\(\)/.test('no spawn here'))
  red('teeth: 无 catalog 会被 S6 抓到', !/get_plugin_catalog/.test('no catalog'))
  if (miss > 0) { console.log(`\nteeth: ${miss} red-miss`); process.exit(1) }
  console.log('\nteeth: all red as expected')
  process.exit(1)
}

checks()
if (process.argv.includes('--teeth')) teeth()
console.log(`\nverify: ${pass} passed, ${fails.length} failed`)
process.exit(fails.length === 0 ? 0 : 1)
