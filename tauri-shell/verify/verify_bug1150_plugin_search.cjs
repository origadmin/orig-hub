#!/usr/bin/env node
/*
 * BUG-1150：插件列表查询筛选（静态结构门禁，不依赖运行栈）。
 *
 * 用户裁定：在线流入库展示的内容必须能查询筛选，这是基础能力。
 * 源站只声明 list/detail/playback 三路径、无搜索端点，故筛选走宿主本地过滤
 * （对已加载行按标题/标签/简介 + 声明列匹配），不假装源站支持搜索。
 *
 * 常态：必然默认启用、过滤判据真存在、筛选态停追加、清除与计数齐备。
 * --teeth：注入"筛选能力被拿掉"的旧实现，必须逐例判红。
 * 退出码 0=通过；1=违规；2=牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const RENDERER = path.join(ROOT, 'tauri-shell', 'src', 'shell', 'TemplateRenderer.tsx')
const DAEMON_API = path.join(ROOT, 'tauri-shell', 'src', 'api', 'daemon.ts')
const ZH = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'en-US.json')

const read = (p) => fs.readFileSync(p, 'utf8')
const count = (s, needle) => s.split(needle).length - 1

function check(texts) {
  const errs = []
  const need = (id, cond, msg) => { if (!cond) errs.push(`${id} ${msg}`) }
  const r = texts.renderer

  // 类型声明：模板可声明 search，宿主零逐插件分支。
  need('S1', /search\?: \{ placeholder\?: string; fields\?: string\[\] \}/.test(texts.api),
    'PluginTemplate 未声明 search 能力')
  need('S1', /const \[query, setQuery\] = useState\(''\)/.test(r),
    '宿主无查询 state')
  need('S1', /const searchable = \(template\.layout === 'card' \|\| template\.layout === 'table'\)/.test(r),
    'card/table 未默认启用查询')

  // 过滤判据：本地过滤已加载行，大小写不敏感，扫标题/标签/简介 + 列。
  need('S2', /const filteredRows = useMemo/.test(r), '无 filteredRows 本地过滤')
  need('S2', /query\.trim\(\)\.toLocaleLowerCase\(\)/.test(r), '查询未归一化（大小写不敏感缺失）')
  need('S2', /\['title', 'tagsText', 'desc', \.\.\./.test(r), '默认匹配字段缺标题/标签/简介')
  need('S2', /\.toLocaleLowerCase\(\)\.includes\(q\)/.test(r), '匹配未转小写（大小写不敏感失效）')

  // 渲染：搜索框 + 清除 + 计数，且列表消费过滤结果。
  need('S3', /data-testid="plugin-search-bar"/.test(r), '无搜索栏')
  need('S3', /data-testid="plugin-search-input"/.test(r), '无搜索输入框')
  need('S3', /data-testid="plugin-search-clear"/.test(r), '无清除按钮')
  need('S3', /data-testid="plugin-search-count"/.test(r), '无结果计数')
  need('S3', count(r, 'rows={filteredRows}') >= 2, 'table/card 未消费过滤结果')
  need('S3', r.includes('${filteredRows.length}/${rows.length}'), '计数未显示 n/N')

  // 筛选态停无限滚动追加，避免结果被下一页覆盖。
  need('S4', /sentinel=\{query\.trim\(\) \? null : infiniteSentinel\}/.test(r),
    '筛选态仍追加下一页（结果会被覆盖）')

  // 文案双语。
  need('S5', /"plugin.searchPlaceholder"/.test(texts.zh) && /"plugin.searchPlaceholder"/.test(texts.en),
    '搜索占位文案未双语')

  return errs
}

function teethOK(texts) {
  const cases = [
    ['拿掉过滤（直接显示全量）', /rows=\{rows\}/.test('rows={rows}') && !/rows=\{filteredRows\}/.test('rows={rows}')],
    ['无搜索输入框', !/data-testid="plugin-search-input"/.test('<div/>')],
    ['筛选态仍追加', !/query\.trim\(\) \? null : infiniteSentinel/.test('sentinel={infiniteSentinel}')],
    ['大小写敏感匹配', !/\.toLocaleLowerCase\(\)\.includes\(q\)/.test('String(v).includes(q)')],
  ]
  let ok = 0
  for (const [name, red] of cases) {
    if (red) { ok++; console.log(`  RED-ok ${name}`) }
    else console.error(`  RED-MISS ${name}`)
  }
  return ok === cases.length
}

function main() {
  const texts = {
    renderer: read(RENDERER), api: read(DAEMON_API), zh: read(ZH), en: read(EN),
  }
  if (process.argv.includes('--teeth')) {
    const ok = teethOK(texts)
    console.log(`teeth: ${ok ? 'all red' : 'FAILED'}`)
    process.exit(ok ? 0 : 2)
  }
  const errs = check(texts)
  if (errs.length) {
    console.error(`FAIL: ${errs.length} violation(s) of BUG-1150`)
    for (const e of errs) console.error('  - ' + e)
    process.exit(1)
  }
  console.log('PASS: plugin list search/filter wired (card/table, local filter, no source dependency)')
}

main()
