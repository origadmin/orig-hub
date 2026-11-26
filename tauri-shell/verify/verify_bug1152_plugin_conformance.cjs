#!/usr/bin/env node
'use strict'
/**
 * BUG-1152 R0（仅本仓）：五项共通事实 conformance + 工具栏分层原语。
 *
 * F1 manifest 六字段 / F2 统一打包 / F3 注册表唯一真源 / F4 代理转发 / F5 五布局；
 * V5 次级工具栏唯一原语 SecondaryToolbar + 分层白名单断言；
 * 零逐插件 if/分支、TG 不迁 TemplateRenderer、不新增第三套行样式。
 * 反向注入：逐项把事实/原语破坏，断言必须判红。
 *
 * 用法：node tauri-shell/verify/verify_bug1152_plugin_conformance.cjs
 * 证据：verify_shots/bug1152-conformance/
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const OUT = path.resolve(__dirname, '..', '..', 'verify_shots', 'bug1152-conformance')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`) }
}
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const F = {
  manifest: '../download-engine/crates/orig-daemon/src/plugins.rs',
  pack: '../scripts/pack_plugin.py',
  routes: '../download-engine/crates/orig-daemon/src/routes.rs',
  renderer: 'src/shell/TemplateRenderer.tsx',
  primitive: 'src/components/ui/secondary-toolbar.tsx',
  series: 'src/components/media/SeriesDetail.tsx',
  transcode: 'src/domains/plugins/TranscodePanel.tsx',
  pluginPage: 'src/shell/PluginPage.tsx',
}

function facts(src = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)]))) {
  const out = []
  const manifest = src.manifest.slice(src.manifest.indexOf('pub struct PluginManifest'), src.manifest.indexOf('pub struct PluginManifest') + 1800)
  out.push(['F1 manifest 六字段（id/label/version/kind/provides/proxy_support）',
    ['id:', 'label:', 'version:', 'kind:', 'provides:', 'proxy_support:'].every((k) => manifest.includes(k))])
  out.push(['F2 统一打包必打 plugin.toml + README.md',
    /REQUIRED_FILES\s*=\s*\("plugin\.toml",\s*"README\.md"\)/.test(src.pack)])
  out.push(['F3 注册表唯一真源 plugins.toml（不扫盘）',
    /唯一真相源是 `plugins\.toml`，\*\*绝不扫盘\*\*/.test(src.manifest)
    && /root\.join\("plugins\.toml"\)/.test(src.manifest)])
  out.push(['F4 插件数据代理 /api/plugin/:id/*',
    /\/api\/plugin\/:id\/\*/.test(src.routes)])
  out.push(['F5 五布局（table/detail/form/dashboard/card）',
    /v === 'table' \|\| v === 'detail' \|\| v === 'form' \|\| v === 'dashboard' \|\| v === 'card'/.test(src.renderer)])
  out.push(['V5a 唯一原语存在', /export function SecondaryToolbar/.test(src.primitive)
    && /data-secondary-toolbar="1"/.test(src.primitive)])
  out.push(['V5b 两个既有动作行都改用原语（testid 不变）',
    /<SecondaryToolbar[\s\S]{0,300}testId="series-actions-row"/.test(src.series)
    && /<SecondaryToolbar[\s\S]{0,300}testId="transcode-actions-row"/.test(src.transcode)])
  out.push(['零逐插件分支：TemplateRenderer 不认插件 id、不 import TgPanel',
    !/TgPanel|TG_PLUGIN_ID|pluginId\s*===/.test(src.renderer)])
  out.push(['不新增第三套行样式：原语不含布局 class',
    !/className=\{cn\('flex/.test(src.primitive)])
  out.push(['插件页标题仍在工具栏（内容区无 page-title）',
    !/title=\{/.test(src.pluginPage) || !/PageTemplate[\s\S]{0,200}title=/.test(src.pluginPage)])
  return out
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  console.log('\n[F] 五项事实 + V5 conformance')
  for (const [name, cond] of facts()) ok(name, cond)

  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 900 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-transcode"]')?.click())
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="transcode-actions-row"]'),
      { timeout: 15000 },
    )
    console.log('\n[R] 真栈层级判据')
    const dom = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="transcode-actions-row"]')
      return {
        isPrimitive: row?.getAttribute('data-secondary-toolbar') === '1',
        hasTitle: !!row?.querySelector('[data-testid="page-title"]'),
        hasInput: !!row?.querySelector('input'),
        buttons: row?.querySelectorAll('button').length || 0,
      }
    })
    ok('R1 动作行由 SecondaryToolbar 承载', dom.isPrimitive, JSON.stringify(dom))
    ok('R2 次级工具栏无标题/输入框', !dom.hasTitle && !dom.hasInput, JSON.stringify(dom))
    ok('R3 次级工具栏确有功能按钮', dom.buttons >= 2, JSON.stringify(dom))
    await page.screenshot(path.join(OUT, 'transcode-secondary-toolbar.png'))

    console.log('\n[T] 反向注入判红')
    const broken = { ...Object.fromEntries(Object.entries(F).map(([k, p]) => [k, read(p)])) }
    broken.manifest = broken.manifest.replace('pub proxy_support: ProxySupport,', 'pub proxy: String,')
    ok('T1 砍掉 manifest 字段判红', facts(broken).some(([, c]) => !c))
    broken.pack = broken.pack.replace('REQUIRED_FILES = ("plugin.toml", "README.md")', 'REQUIRED_FILES = ()')
    ok('T2 砍掉统一打包必打文件判红', facts(broken).some(([, c]) => !c))
    broken.routes = broken.routes.replace('/api/plugin/:id/*', '/api/plugin/nope')
    ok('T3 砍掉插件代理路由判红', facts(broken).some(([, c]) => !c))
    broken.renderer = broken.renderer.replace("v === 'card'", "v === 'bogus'")
    ok('T4 改造布局白名单判红', facts(broken).some(([, c]) => !c))
    broken.series = broken.series.replace('<SecondaryToolbar\n          testId="series-actions-row"', '<div\n          data-testid="series-actions-row"')
    ok('T5 退回裸 actions-row 判红', facts(broken).some(([, c]) => !c))
    broken.primitive = broken.primitive.replace("className={cn(className)}", "className={cn('flex h-9 border', className)}")
    ok('T6 新增第三套行样式判红', facts(broken).some(([, c]) => !c))

    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ at: new Date().toISOString(), pass, fail, dom }, null, 2))
    console.log(`\nRESULT ${pass}/${pass + fail} PASS`)
  } finally {
    await browser.close()
  }
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('VERIFY_FAILED', e && e.stack ? e.stack : e); process.exit(1) })
