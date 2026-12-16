#!/usr/bin/env node
'use strict'
/**
 * BUG-1380 判据：失败入库任务不得把存储定位键当标题、不得把消息号当文件名。
 *
 * 原话：「下载为什么只认出一个莫名奇妙的标题，连基础的文件名都识别不了吗？那下载了个什么？」
 * 真源：tauri-shell/src/domains/download/ingestGroups.ts
 * 验收：
 *   S 结构：定位键识别、行 hover 同源、Sheet 无 `#<msgId>` 文件名、i18n 键齐备
 *   D 真跑：m: / g: / b: 三类键回落人话；真实标题不变；条目无名称走 i18n 兜底
 *   T 反向证伪：装回旧逻辑必须红（--teeth）
 *
 * 用法：node tauri-shell/verify/verify_bug1380_failed_task_display.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const GROUPS_REL = 'tauri-shell/src/domains/download/ingestGroups.ts'
const ROW_REL = 'tauri-shell/src/domains/download/IngestGroupRow.tsx'
const SHEET_REL = 'tauri-shell/src/domains/download/IngestDetailSheet.tsx'
const ZH_REL = 'tauri-shell/src/i18n/locales/zh-CN.json'
const EN_REL = 'tauri-shell/src/i18n/locales/en-US.json'
const DOC_REL = 'docs/design/decisions/failed-ingest-task-display-2026-12-16.md'

const groups = read(GROUPS_REL)
const row = read(ROW_REL)
const sheet = read(SHEET_REL)
const zh = read(ZH_REL)
const en = read(EN_REL)
const doc = read(DOC_REL)

function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const fakeRequire = (rel) => {
    if (rel.includes('i18n')) {
      return { t: (key, vars) => (vars ? key + ':' + JSON.stringify(vars) : key) }
    }
    if (rel.includes('cacheStatus')) return { isCacheActive: () => false }
    return {}
  }
  const sandbox = { exports: {} }
  new Function('exports', 'module', 'require', js)(sandbox.exports, { exports: sandbox.exports }, fakeRequire)
  return sandbox.exports
}

const mod = loadModule(groups)
const RAW_KEY = 'm:86420000:8642000041'

// --- S：结构 ---------------------------------------------------------------
ok('S1 纯函数真源导出定位键识别与两级兜底',
  typeof mod.isStorageLocatorKey === 'function'
  && typeof mod.ingestDisplayName === 'function'
  && typeof mod.ingestEntryTitle === 'function')
ok('S2 组行 hover 与可见标题同源，不再单独暴露裸 itemKey',
  /nameTitle=\{ingestDisplayName\(latest\)\}/.test(row)
  && !/nameTitle=\{latest\.title \|\| latest\.itemKey\}/.test(row))
ok('S3 明细表不再用 #<messageId> 冒充文件名',
  !/#\$\{e\.messageId\}/.test(sheet) && /ingestEntryTitle\(e\.caption, e\.fileName\)/.test(sheet))
ok('S4 兜底文案进 zh-CN / en-US',
  /"download\.ingest\.entryNoName"/.test(zh) && /"download\.ingest\.entryNoName"/.test(en))
ok('S5 决策档锚定 BUG-1380 与两条判据',
  /BUG-1380/.test(doc) && /存储定位键/.test(doc) && /未获取到文件名/.test(doc))

// --- D：纯函数真跑 ---------------------------------------------------------
if (typeof mod.isStorageLocatorKey === 'function') {
  ok('D1 三类存储键都被识别为定位键',
    ['m:1:2', 'g:-100:42', 'b:7:8'].every((k) => mod.isStorageLocatorKey(k))
    && !mod.isStorageLocatorKey('真实标题') && !mod.isStorageLocatorKey(''))
  const hidden = mod.ingestDisplayName({ title: RAW_KEY, itemKey: RAW_KEY })
  ok('D2 裸键标题回落人话定位行，不再原样显示',
    !hidden.includes('m:') && hidden.includes('itemKeyLine'), hidden)
  const titled = mod.ingestDisplayName({ title: '  第一集  ', itemKey: RAW_KEY })
  ok('D3 真实标题不变且只 trim', titled === '第一集', titled)
} else {
  for (const n of ['D1', 'D2', 'D3']) ok(n + ' 定位键纯函数可真跑', false, '模块缺失')
}

if (typeof mod.ingestEntryTitle === 'function') {
  const none = mod.ingestEntryTitle(null, null)
  ok('D4 无 caption / fileName 时走 i18n 兜底，无 #<id>',
    none === 'download.ingest.entryNoName', none)
  const byFile = mod.ingestEntryTitle('', '  S1E1.mp4  ')
  ok('D5 caption 空白时回落 fileName 且 trim', byFile === 'S1E1.mp4', byFile)
} else {
  for (const n of ['D4', 'D5']) ok(n + ' 条目标题纯函数可真跑', false, '模块缺失')
}

// --- T：装回旧实现必须红 ---------------------------------------------------
if (process.argv.includes('--teeth')) {
  const teeth = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')
  teeth('标题非空即返回（裸键重现）', (() => {
    try {
      const m = loadModule(groups.replace('if (title && !isStorageLocatorKey(title)) return title',
        'if (title) return title'))
      return m.ingestDisplayName({ title: RAW_KEY, itemKey: RAW_KEY }) === RAW_KEY
    } catch { return true }
  })())
  teeth('定位键正则失效', (() => {
    try {
      const m = loadModule(groups.replace(/\^\[gmb\]:-\?\\d\+:\.\+\$/, '^never$'))
      return m.ingestDisplayName({ title: RAW_KEY, itemKey: RAW_KEY }) === RAW_KEY
    } catch { return true }
  })())
  teeth('条目兜底改回 #id', (() => {
    try {
      const m = loadModule(groups.replace("return t('download.ingest.entryNoName')", "return '#8642000041'"))
      return m.ingestEntryTitle(null, null).includes('8642000041')
    } catch { return true }
  })())
  teeth('明细表装回 #<messageId>',
    /#\$\{e\.messageId\}/.test(sheet.replace(
      '{/* BUG-1380：无 caption / fileName 就是没有文件名，不拿消息号冒充。 */}\n                        {title}',
      '{title ?? `#${e.messageId}`}')))
}

console.log(`SUMMARY ${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
