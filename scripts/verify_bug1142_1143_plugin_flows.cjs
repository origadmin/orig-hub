#!/usr/bin/env node
'use strict'
/**
 * BUG-1142 / BUG-1143 静态 conformance（声明式下钻 + 标准入库流程）。
 *
 * 锁住：参考插件从频道目录下钻到**频道内容**（独立 service + 声明式契约，
 * 禁止寄生内置 TgPanel），在线流入库从「一行 toast」升级为可见的入库流程容器。
 *
 * 反向证伪：--self-test 对每个判据注入变异串，必须从 PASS 变 FAIL。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SIB = path.resolve(ROOT, '..')
const P = {
  renderer: path.join(ROOT, 'tauri-shell/src/shell/TemplateRenderer.tsx'),
  page: path.join(ROOT, 'tauri-shell/src/shell/PluginPage.tsx'),
  api: path.join(ROOT, 'tauri-shell/src/api/daemon.ts'),
  plugins: path.join(ROOT, 'download-engine/crates/orig-daemon/src/plugins.rs'),
  routes: path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs'),
  tgList: path.join(SIB, 'orig-hub-tg-ref/ui/list.json'),
  tgMessages: path.join(SIB, 'orig-hub-tg-ref/ui/messages.json'),
  tgToml: path.join(SIB, 'orig-hub-tg-ref/plugin.toml'),
  tgServer: path.join(SIB, 'orig-hub-tg-ref/server.js'),
  siList: path.join(SIB, 'orig-hub-stream-ingest/ui/list.json'),
  siServer: path.join(SIB, 'orig-hub-stream-ingest/server.js'),
  siIngest: path.join(SIB, 'orig-hub-stream-ingest/lib/ingest.js'),
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const compact = (s) => s.replace(/\s+/g, '')

function live() {
  const s = {}
  // 不做全量注释剥离：Rust/TS 源码里的字符串常量含 `/*` `//`，贪心正则会吞掉大段代码，
  // 把判据变成「读不到就恒绿」。这里只读原文，判据写成只认结构不认注释的形态。
  for (const [k, p] of Object.entries(P)) s[k] = read(p)
  return s
}

const RULES = {
  'S1 宿主契约声明 drill/ingest/flow': (s) => /'preview'\s*\|\s*'notify'\s*\|\s*'drill'\s*\|\s*'ingest'/.test(s.api) && /flow\?: PluginIngestFlow/.test(s.api),
  'S2 插件页下钻上下文不落盘': (s) => /const \[context, setContext\]/.test(s.page) && /onNavigate=\{navigate\}/.test(s.page) && /context=\{context\}/.test(s.page),
  'S3 后端按 manifest 声明附加页': (s) => /rename = "ui_page"/.test(s.plugins) && /entry\.manifest\.ui_pages\.iter\(\)/.test(s.routes),
  'S4 参考插件首屏下钻到频道内容': (s) => /"intent": "drill"/.test(s.tgList) && /"page": "messages"/.test(s.tgList) && /"chatId": "\$row\.id"/.test(s.tgList),
  'S5 内容页不是频道目录': (s) => /\/messages\?chatId=\{chatId\}&page=\{page\}/.test(s.tgMessages) && !/\/dialogs/.test(compact(s.tgMessages)) && /"intent": "ingest"/.test(s.tgMessages),
  'S6 参考插件 service 提供内容端点': (s) => ['/messages', '/thumb', '/ingest', '/tasks'].every((x) => s.tgServer.includes(`pathname === '${x}'`)),
  'S7 在线流入库用标准流程而非 toast': (s) => {
    const a = JSON.parse(s.siList).actions.find((x) => x.id === 'ingest')
    return Boolean(a && a.intent === 'ingest' && a.flow && a.flow.submitPath
      && a.flow.fields.some((f) => f.key === 'fromEp') && a.flow.fields.some((f) => f.key === 'toEp')
      && a.flow.tasksPath && !/intent="notify"/.test(compact(s.siList)))
  },
  'S8 插件尊重用户确认值并回传任务 id': (s) => /body\.titleHint/.test(s.siServer) && /taskId: task\.id/.test(s.siIngest) && /titleHint \|\| d\.title/.test(s.siIngest),
  'S9 宿主流程容器有任务真源': (s) => /testId="plugin-ingest-dialog"/.test(s.renderer) && /data-testid="plugin-ingest-task-list"/.test(s.renderer) && /flow\.tasksPath/.test(s.renderer),
  'S10 禁止寄生内置 TgPanel': (s) => !/components\/TgPanel/.test(s.renderer) && !/<TgPanel\b/.test(s.renderer),
  'S11 ingest 点击不立即 POST': (s) => {
    const block = s.renderer.slice(s.renderer.indexOf("a.intent === 'ingest'"))
    return /setIngest\(\{ action: a, row, label \}\)/.test(block) && /return\s*\}\s*setBusyKeys/.test(block)
  },
}

function selfTest() {
  const s = live()
  const mutants = [
    ['S1 宿主契约声明 drill/ingest/flow', 'api', (x) => x.replace("'drill' | 'ingest'", "'drill' | 'notify'")],
    ['S2 插件页下钻上下文不落盘', 'page', (x) => x.replace('context={context}', '')],
    ['S3 后端按 manifest 声明附加页', 'routes', (x) => x.split('entry.manifest.ui_pages.iter()').join('std::iter::empty()')],
    ['S4 参考插件首屏下钻到频道内容', 'tgList', (x) => x.replace('"intent": "drill"', '"intent": "notify"')],
    ['S5 内容页不是频道目录', 'tgMessages', (x) => x.replace('/messages?chatId={chatId}&page={page}', '/dialogs?page={page}')],
    ['S6 参考插件 service 提供内容端点', 'tgServer', (x) => x.replace("pathname === '/messages'", "pathname === '/nope'")],
    ['S7 在线流入库用标准流程而非 toast', 'siList', (x) => x.replace('"intent": "ingest"', '"intent": "notify"')],
    ['S8 插件尊重用户确认值并回传任务 id', 'siServer', (x) => x.replace('body.titleHint', 'undefined')],
    ['S9 宿主流程容器有任务真源', 'renderer', (x) => x.replace('testId="plugin-ingest-dialog"', 'testId="none"')],
    ['S10 禁止寄生内置 TgPanel', 'renderer', (x) => x + '\nimport { TgPanel } from "../components/TgPanel"'],
    ['S11 ingest 点击不立即 POST', 'renderer', (x) => x.replace('setIngest({ action: a, row, label })', 'void pluginRequest(pluginId, a.path)')],
  ]
  let ok = true
  for (const [rule, field, mutate] of mutants) {
    const before = RULES[rule](s)
    const after = RULES[rule]({ ...s, [field]: mutate(s[field]) })
    const pass = before && !after
    console.log(`${pass ? 'PASS' : 'FAIL'}  self-test ${rule} 判红`)
    ok = ok && pass
  }
  return ok
}

if (process.argv.includes('--self-test')) process.exit(selfTest() ? 0 : 1)
const s = live()
let failed = 0
for (const [id, rule] of Object.entries(RULES)) {
  const pass = rule(s)
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}`)
  if (!pass) failed++
}
console.log(`verify_bug1142_1143_plugin_flows: ${failed === 0 ? 'OK' : 'FAIL'} (${Object.keys(RULES).length - failed}/${Object.keys(RULES).length})`)
process.exit(failed ? 1 : 0)
