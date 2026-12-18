#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1364 / M36）：订阅分组区恒「全部订阅 + 真实 folder」，收藏是左栏第二区
 * 节头下方的独立常驻行，不混进 folder 列表；「全部订阅 / 未分组」不再并列。
 *
 * 用户 2026-12-14 原话：「4组改为3组+收藏, 全部/未分组逻辑冲突未修复. 这个提过好几次了.」
 * 补裁：删「未分组」行；收藏不是分组、不显示计数，是 TG 收藏的单条快捷入口。
 * M36（2026-12-16）：用户复报「收藏不见了 / 不同于订阅分组」，拍板收藏独立常驻层。
 * M37（2026-12-16）：用户复报「重新扫描订阅与刷新重复 / 收藏不契合布局」，拍板 A：
 *   顶部刷新补订阅列表重扫、删节头「重新扫描订阅」按钮、收藏上移节头右侧按钮位。
 * M38（2026-12-17）：用户复报「收藏作为按钮不够明显」，拍板 A：共享 Button + subtle
 *   （有底有框）+ Bookmark 图标前缀；语义、位置、点击路径与无计数约束不变。
 * M40（2026-12-18）：用户提示小按钮高度标准，覆盖 M38 的 sm/h-8 高度口径：收藏用
 *   xs/h-7（28px），所在节头固定 h-8（32px）并去掉 py-1.5；形态与路径不变。
 * M41（2026-12-18 / BUG-1387）：用户复报分隔线上下挤压；过滤节底 pb-1、订阅节顶
 *   pt-1 各留 4px，收藏与节头尺寸口径不变。
 *
 * ## 判据
 *   S1 未分组专用通路全删（常量 / group:__ungrouped__ / i18n tg.ungrouped）
 *   S2 分组由 deriveSubscriptionSections 单一派生，无本地 folderGroups/ungroupedCount
 *   S3 收藏独立 testid + deriveSavedShortcut + 两语种登记，且在 folder 列表之外
 *   S4 count 可选：folder 列表保留计数，收藏块无数字节点、没有 `—` 兜底
 *   S5 savedChatId 只取 getTgSession().user_id，源码无硬编码 523058983
 *   S6 收藏点击进 channel:<savedChatId>，不进 group 模式
 *   S7 收藏行不带 data-group-key，不由 groupSections.map 渲染
 *   S8 M37 节头无独立「重新扫描订阅」按钮（无 tg.refresh 按钮 consumer）
 *   S9 M37 页面级刷新覆盖订阅重扫：MainLayout bump rev + TgPanel 消费 rev → fetchDialogs(true)
 *   S10 共享 Button + subtle + Bookmark + 可见文字（M38 保留项）
 *   S11 M40 节头小按钮：收藏 xs/h-7（28px），节头 h-8（32px）且无 py-1.5
 *   S12 M41 分隔线上下各留 4px（过滤节 pb-1 / 订阅节 pt-1）
 *   D1–D5 真跑纯函数：三组、收藏单独派生、无计数、稳定序、无未分组
 *
 * ## 真栈（--live）
 *   L1 folder 分组行恰好三条且无「未分组」
 *   L2 收藏在 #tg-channel-list 之外、文案正确、右侧无数字、无 data-group-key
 *   L3 点收藏进入频道内容流（tg-channel-header），不激活任何 group 行
 *
 * 用法：node tauri-shell/verify/verify_bug1364_subscription_groups.cjs [--self-test] [--teeth] [--live]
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
const skip = (name) => console.log('SKIP ' + name)

const PANEL_REL = 'tauri-shell/src/components/TgPanel.tsx'
const MODULE_REL = 'tauri-shell/src/domains/tg/subscriptionGroups.ts'
const LAYOUT_REL = 'tauri-shell/src/shell/MainLayout.tsx'
const STORE_REL = 'tauri-shell/src/store/useStore.ts'
const ZH_REL = 'tauri-shell/src/i18n/locales/zh-CN.json'
const EN_REL = 'tauri-shell/src/i18n/locales/en-US.json'
const panel = read(PANEL_REL)
const layout = read(LAYOUT_REL)
const store = read(STORE_REL)
const zh = read(ZH_REL)
const en = read(EN_REL)
const savedAt = panel.indexOf('data-testid="tg-saved-shortcut"')
const listAt = panel.indexOf('id="tg-channel-list"')
const savedTagAt = savedAt >= 0
  ? Math.max(panel.lastIndexOf('<Button', savedAt), panel.lastIndexOf('<button', savedAt))
  : -1
const savedBlock = savedTagAt >= 0 && listAt > savedTagAt ? panel.slice(savedTagAt, listAt) : ''
const sectionAt = panel.indexOf('id="tg-section-channels"')
const headerOpenAt = sectionAt >= 0 ? panel.indexOf('<div className=', sectionAt) : -1
const headerCloseAt = headerOpenAt >= 0 ? panel.indexOf('>', headerOpenAt) : -1
const channelHeaderClass = headerOpenAt >= 0 && headerCloseAt > headerOpenAt
  ? panel.slice(headerOpenAt, headerCloseAt + 1)
  : ''

// M38 保留项 + M40 高度修正：共享 Button 的 xs token + subtle（有底有框）+ 书签图标前缀。
// 这里只判用户可见结果（有文字 / 有边框 / 有图标 / h-7），不把 testid 存在性当通过条件。
function savedShape(block) {
  return /<Button\b[\s\S]{0,700}data-testid="tg-saved-shortcut"[\s\S]{0,700}size="xs"/.test(block)
    && /variant=\{TONE_VARIANT\.subtle\}/.test(block)
    && /<Bookmark\b/.test(block)
    && /<span[^>]*>\s*\{savedSection\.title\}\s*<\/span>/.test(block)
}

// M40：节头固定 h-8（32px），收藏 28px 不再叠加 py-1.5 把整节撑到 44px。
function channelHeaderShape(cls) {
  return /<div className="flex h-8 items-center gap-1\.5 px-3"/.test(cls)
    && !/py-1\.5/.test(cls)
}

// M41：分隔线上下留白，不能靠加高节头（M40 的 h-8 仍成立）。
function sectionSpacingShape(src) {
  const f = src.indexOf('id="tg-section-filter"')
  const c = src.indexOf('id="tg-section-channels"')
  if (f < 0 || c < 0) return false
  const fa = src.lastIndexOf('<section', f)
  const ca = src.lastIndexOf('<section', c)
  const fcls = fa >= 0 ? src.slice(fa, src.indexOf('>', f) + 1) : ''
  const ccls = ca >= 0 ? src.slice(ca, src.indexOf('>', c) + 1) : ''
  return /pb-1/.test(fcls) && /pt-1/.test(ccls)
}

// 真跑纯函数：TS 转 CJS 后在隔离沙箱执行，不靠匹配新代码串判行为。
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}

let mod = null
try { mod = loadModule(read(MODULE_REL)) } catch { /* S2 会报红 */ }

// --- 判据自身验牙：--self-test 用合成形态跑四组反例，判据错就必须红 ----------
if (process.argv.includes('--self-test')) {
  const valid = [
    '<Button key={savedSection.key} data-testid="tg-saved-shortcut"',
    'variant={TONE_VARIANT.subtle} size="xs" className="shrink-0">',
    '<Bookmark className="h-3.5 w-3.5" aria-hidden="true" />',
    '<span className="truncate">{savedSection.title}</span></Button>',
  ].join('')
  const validHeader = '<div className="flex h-8 items-center gap-1.5 px-3">'
  ok('SELF-1 合法收藏小按钮形态', savedShape(valid) === true)
  ok('SELF-2 去掉图标必红', savedShape(valid.replace(/<Bookmark[^>]*\/>/, '')) === false)
  ok('SELF-3 去掉边框必红', savedShape(valid.replace('variant={TONE_VARIANT.subtle}', 'variant="ghost"')) === false)
  ok('SELF-4 换成 sm/h-8 必红', savedShape(valid.replace('size="xs"', 'size="sm"')) === false)
  ok('SELF-5 退回手写 button 必红',
    savedShape(valid.replace('<Button', '<button').replace('</Button>', '</button>')) === false)
  ok('SELF-6 合法节头 h-8 形态', channelHeaderShape(validHeader) === true)
  ok('SELF-7 节头恢复 py-1.5 必红',
    channelHeaderShape(validHeader.replace('px-3', 'px-3 py-1.5')) === false)
  const validSections = '<section id="tg-section-filter" className="flex pb-1"><section id="tg-section-channels" className="shrink-0 pt-1">'
  ok('SELF-8 分隔线上下留白合法形态', sectionSpacingShape(validSections) === true)
  ok('SELF-9 去掉上留白必红', sectionSpacingShape(validSections.replace(' pb-1', '')) === false)
  ok('SELF-10 去掉下留白必红', sectionSpacingShape(validSections.replace(' pt-1', '')) === false)
  console.log(`\nSELF ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

// --- S：结构 ---------------------------------------------------------------
ok('S1 未分组专用通路全部删除',
  !/UNGROUNDED|__ungrouped__/.test(panel)
  && !/"tg\.ungrouped"/.test(zh) && !/"tg\.ungrouped"/.test(en),
  'panel=' + /UNGROUNDED|__ungrouped__/.test(panel) + ' i18n=' + /"tg\.ungrouped"/.test(zh))
ok('S2 分组由 deriveSubscriptionSections 单一派生',
  !!mod && typeof mod.deriveSubscriptionSections === 'function'
  && /deriveSubscriptionSections\(/.test(panel)
  && !/folderGroups|ungroupedCount/.test(panel),
  'hasFolderGroups=' + /folderGroups/.test(panel))
ok('S3 收藏独立入口且两语种登记',
  savedAt >= 0 && listAt > savedAt
  && /deriveSavedShortcut\(/.test(panel)
  && !!mod && typeof mod.deriveSavedShortcut === 'function'
  && /"tg\.savedMessages"\s*:\s*"收藏"/.test(zh)
  && /"tg\.savedMessages"\s*:\s*"Saved Messages"/.test(en),
  'savedAt=' + savedAt + ' listAt=' + listAt)
ok('S4 folder 计数保留且收藏块无占位计数',
  /sec\.count\s*!==\s*undefined/.test(panel)
  && (panel.match(/\{sec\.count\}/g) || []).length === 1
  && !/—/.test(savedBlock))
ok('S5 savedChatId 只取 session.user_id（无硬编码）',
  /getTgSession\(\)/.test(panel) && /user_id/.test(panel) && !/523058983/.test(panel))
ok('S6 收藏点击进 channel:<savedChatId>',
  /onTgModeChange\(`channel:\$\{savedChatId\}`\)/.test(panel)
  && !/group:\$\{savedChatId\}/.test(panel))
ok('S7 收藏行不带 group 语义且不由 groupSections.map 渲染',
  !!savedBlock && !/data-group-key/.test(savedBlock)
  && savedAt >= 0 && savedAt < panel.indexOf('groupSections.map'),
  savedBlock.slice(0, 200))
// --- S8/S9：M37 三入口收敛 --------------------------------------------------
ok('S8 M37 节头无独立「重新扫描订阅」按钮（tg.refresh 无 consumer）',
  !/t\('tg\.refresh'\)/.test(panel)
  && !/"tg\.refresh"\s*:/.test(zh) && !/"tg\.refresh"\s*:/.test(en),
  'panel=' + /t\('tg\.refresh'\)/.test(panel) + ' zh=' + /"tg\.refresh"\s*:/.test(zh))
const h = layout.slice(layout.indexOf('const handleRefreshAll'), layout.indexOf('/** 概览 ='))
ok('S9 M37 页面级刷新覆盖订阅重扫（bump rev → TgPanel 消费 → fetchDialogs(true)）',
  /bumpTgDialogsRefreshRev\(\)/.test(h)
  && /tgDialogsRefreshRev:\s*number/.test(store)
  && /bumpTgDialogsRefreshRev/.test(store)
  && /tgDialogsRefreshRev/.test(panel)
  && /fetchDialogs\(true\)/.test(panel),
  'layoutBump=' + /bumpTgDialogsRefreshRev\(\)/.test(h) + ' store=' + /tgDialogsRefreshRev/.test(store))

// --- M38 保留项 + M40 节头小按钮高度 ---------------------------------------
ok('M38/S10 收藏入口是共享 Button 的有框带图标可见文字按钮',
  savedShape(savedBlock) && /TONE_VARIANT/.test(panel) && !/523058983/.test(panel),
  savedBlock.slice(0, 260))
ok('M40/S11 收藏是 xs/h-7 小按钮且节头固定 h-8（无 py-1.5）',
  channelHeaderShape(channelHeaderClass),
  channelHeaderClass)
ok('M41/S12 分隔线上下留白（过滤节 pb-1 / 订阅节 pt-1）',
  sectionSpacingShape(panel) && channelHeaderShape(channelHeaderClass))

// --- D：真跑派生 -----------------------------------------------------------
const channels = [
  { folder: 'A' }, { folder: 'A' }, { folder: 'B' },
  { folder: undefined }, { folder: null },
]
const labels = { all: 'ALL', saved: 'SAVED' }
let sections = []
if (mod && typeof mod.deriveSubscriptionSections === 'function'
  && typeof mod.deriveSavedShortcut === 'function') {
  sections = mod.deriveSubscriptionSections(channels, labels)
  const saved = mod.deriveSavedShortcut(4242, 'SAVED')
  ok('D1 三组订阅且无收藏 / 未分组行',
    sections.length === 3
    && sections[0].key === '__all__' && sections[0].count === 5
    && sections[1].key === 'f:A' && sections[1].count === 2
    && sections[2].key === 'f:B' && sections[2].count === 1
    && !sections.some((s) => s.key === '__saved__' || s.key === '__ungrouped__'),
    JSON.stringify(sections))
  ok('D2 收藏由独立真源派生且无计数',
    !!saved && saved.key === '__saved__' && saved.title === 'SAVED'
    && saved.count === undefined && saved.kind === 'saved',
    JSON.stringify(saved))
  ok('D3 无 savedChatId 时不渲染收藏行',
    mod.deriveSavedShortcut(null, 'SAVED') === null
    && mod.deriveSavedShortcut(0, 'SAVED') === null)
  const noFolder = mod.deriveSubscriptionSections(
    [{ folder: undefined }, { folder: null }], labels,
  )
  ok('D4 无 folder 的频道只计进全部订阅',
    noFolder.length === 1 && noFolder[0].count === 2,
    JSON.stringify(noFolder))
  const again = mod.deriveSubscriptionSections(channels, labels)
  ok('D5 同输入同序（稳定）', JSON.stringify(again) === JSON.stringify(sections))
} else {
  for (const n of ['D1', 'D2', 'D3', 'D4', 'D5']) ok(n + ' 纯函数可真跑', false, '模块缺失或导出错误')
}

// --- 牙齿：极性 = broken 表示「变异后原判据会失败」 -------------------------
if (process.argv.includes('--teeth')) {
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')

  const backUngrouped = panel.replace(
    /const groupSections = useMemo\(/,
    'const UNGROUPED = "__ungrouped__"\n  const groupSections = useMemo(',
  )
  mutant('S1 未分组常量复活', backUngrouped !== panel && /UNGROUNDED|__ungrouped__/.test(backUngrouped))

  const hardcoded = panel.replace('user_id ?? null', '523058983')
  mutant('S5 收藏 chatId 硬编码', hardcoded !== panel && /523058983/.test(hardcoded))

  const badCount = panel.replace('{sec.count !== undefined ?', '{true ?')
  mutant('S4 收藏行显示占位计数', badCount !== panel && /\{true \?/.test(badCount))

  const badClick = panel.replace('onTgModeChange(`channel:${savedChatId}`)', 'onTgModeChange(`group:${savedChatId}`)')
  mutant('S6 收藏改进 group 模式', badClick !== panel && /group:\$\{savedChatId\}/.test(badClick))

  const backInList = panel.replace(
    "deriveSavedShortcut(savedChatId, t('tg.savedMessages'))",
    "deriveSubscriptionSections(channels, labels, savedChatId).find((s) => s.key === SAVED_KEY)",
  )
  mutant('S3/S7 收藏塞回 groupSections',
    backInList !== panel && !/deriveSavedShortcut\(savedChatId/.test(backInList)
    && /groupSections/.test(backInList))

  // M37 牙齿：装回节头「重新扫描订阅」按钮，S8 必须判无 consumer 失败。
  const rescanBtn = panel.replace(
    '            </h3>\n',
    "            </h3>\n              <Button onClick={() => void refreshWithFeedback(t('tg.refresh'), () => fetchDialogs(true))}>{t('tg.refresh')}</Button>\n",
  )
  const s8Red = rescanBtn !== panel && /t\('tg\.refresh'\)/.test(rescanBtn)
  mutant('S8 节头重扫按钮装回', s8Red)

  // M37 牙齿：删掉全局刷新的 rev bump，S9 必须判缺 bump 失败。
  const noBump = layout.replace('      bumpTgDialogsRefreshRev()\n', '')
  const hNoBump = noBump.slice(noBump.indexOf('const handleRefreshAll'), noBump.indexOf('/** 概览 ='))
  mutant('S9 全局刷新摘掉订阅重扫', noBump !== layout && !/bumpTgDialogsRefreshRev\(\)/.test(hNoBump))

  // M37 牙齿：收藏退回 folder 同级行（塞进 groupSections.map），S7 必红。
  const savedToFolder = panel.replace(
    'data-testid="tg-saved-shortcut"',
    'data-testid="tg-group-row" data-group-key="__saved__"',
  )
  mutant('S7 收藏退回 folder 同级行', savedToFolder !== panel && /data-group-key="__saved__"/.test(savedToFolder))

  // M38/M40 牙齿：视觉降级与高度回退都必须让 S10/S11 变红。
  const m38NoIcon = savedBlock.replace(/<Bookmark[^>]*\/>/, '')
  mutant('M38 去掉书签图标', m38NoIcon !== savedBlock && !savedShape(m38NoIcon))
  const m38Ghost = savedBlock.replace('variant={TONE_VARIANT.subtle}', 'variant="ghost"')
  mutant('M38 抹掉边框与底色', m38Ghost !== savedBlock && !savedShape(m38Ghost))
  const m40Sm = savedBlock.replace('size="xs"', 'size="sm"')
  mutant('M40 放大收藏到 sm/h-8', m40Sm !== savedBlock && !savedShape(m40Sm))
  const m38Plain = savedBlock.replace('<Button', '<button').replace('</Button>', '</button>')
  mutant('M38 退回手写裸按钮', m38Plain !== savedBlock && !savedShape(m38Plain))
  const m40HeaderPy = channelHeaderClass.replace('px-3', 'px-3 py-1.5')
  mutant('M40 节头恢复 py-1.5 撑高', m40HeaderPy !== channelHeaderClass && !channelHeaderShape(m40HeaderPy))
  mutant('M41 去掉分隔线上留白',
    !sectionSpacingShape(panel.replace(' border-b border-border-subtle/60 pb-1', ' border-b border-border-subtle/60')))
  mutant('M41 去掉分隔线下留白',
    !sectionSpacingShape(panel.replace('className="shrink-0 pt-1"', 'className="shrink-0"')))

  if (mod && typeof mod.deriveSubscriptionSections === 'function') {
    const src = read(MODULE_REL)
    const resurrect = src.replace(
      'return out',
      'out.splice(1, 0, { key: "__ungrouped__", title: "UNG", count: channels.filter(c => !c.folder).length, kind: "folder" })\n  return out',
    )
    let red = false
    try {
      const m2 = loadModule(resurrect)
      const r = m2.deriveSubscriptionSections(channels, labels)
      red = r.length !== 3 || r.some((x) => x.key === '__ungrouped__')
    } catch { red = true }
    mutant('D1 未分组行复活必红', resurrect !== src && red)

    const savedInGroups = src.replace(
      'return out',
      'out.push({ key: SAVED_KEY, title: labels.saved || "SAVED", kind: "saved" })\n  return out',
    )
    let savedRed = false
    try {
      const m3 = loadModule(savedInGroups)
      const r = m3.deriveSubscriptionSections(channels, labels)
      savedRed = r.some((x) => x.key === '__saved__')
    } catch { savedRed = true }
    mutant('D1/D2 收藏塞回分组列表必红', savedInGroups !== src && savedRed)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)

// --- --live：真栈 DOM -------------------------------------------------------
async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1200, height: 780 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1500, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-tg"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]').click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-group-row"]').length > 0, { timeout: 30000 })
    // 频道目录是异步翻页加载的：只等「有行」会读到 `全部订阅0` 的中间态。
    const foldersReady = await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-group-row"][data-group-key^="f:"]').length >= 2,
      { timeout: 30000 },
    ).then(() => true).catch(() => false)

    const groups = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-group-row"]')].map((e) => (e.textContent || '').trim()))
    if (!foldersReady) {
      skip('L1 真栈三条分组行（当前账号无两个真实 folder，数据条件不足）')
    } else {
      ok('L1 真栈恰好三条分组行且无未分组',
        groups.length === 3 && !groups.some((s) => s.includes('未分组')),
        JSON.stringify(groups))
    }

    const saved = await page.evaluate(() => {
      const e = document.querySelector('[data-testid="tg-saved-shortcut"]')
      if (!e) return null
      const cs = getComputedStyle(e)
      const r = e.getBoundingClientRect()
      const header = e.parentElement
      const hr = header ? header.getBoundingClientRect() : null
      const collapse = header?.querySelector('[data-testid="channel-collapse-toggle"]')
      return {
        text: (e.textContent || '').trim(),
        spans: e.querySelectorAll('span').length,
        insideList: !!e.closest('#tg-channel-list'),
        groupKey: e.getAttribute('data-group-key'),
        tag: e.tagName,
        height: Math.round(r.height),
        border: parseFloat(cs.borderTopWidth) || 0,
        bg: cs.backgroundColor,
        iconCount: e.querySelectorAll('svg[aria-hidden="true"]').length,
        headerHeight: hr ? Math.round(hr.height) : null,
        headerClass: header ? header.className : '',
        collapseHeight: collapse ? Math.round(collapse.getBoundingClientRect().height) : null,
      }
    })
    if (!saved) {
      skip('L2 真栈收藏快捷入口（无 user_id，收藏行按设计不渲染）')
      skip('L3 真栈点收藏进入内容流（同上）')
      skip('M38/M40/L5 真栈收藏按钮与节头几何（无 user_id，收藏行按设计不渲染）')
    } else {
      ok('L2 真栈收藏入口独立于列表、文案正确且无计数',
        saved.text.includes('收藏') && saved.spans === 1
        && saved.insideList === false && saved.groupKey === null,
        JSON.stringify(saved))
      await page.evaluate(() => document.querySelector('[data-testid="tg-saved-shortcut"]').click())
      const entered = await page.waitForFunction(
        () => !!document.querySelector('[data-testid="tg-channel-header"]'),
        { timeout: 20000 },
      ).then(() => true).catch(() => false)
      const activeGroup = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="tg-group-row"]')]
          .filter((e) => (e.className || '').includes('bg-accent')).length)
      ok('L3 真栈点收藏进入频道内容流且不激活分组行', entered && activeGroup === 0,
        'entered=' + entered + ' activeGroup=' + activeGroup)
      ok('M38/M40/L5 真栈收藏 h-7 小按钮、节头 h-8 且带图标边框',
        saved.tag === 'BUTTON' && saved.height >= 27 && saved.height <= 30
        && saved.headerHeight >= 31 && saved.headerHeight <= 33
        && saved.headerHeight > saved.height && saved.collapseHeight === 24
        && saved.border >= 1 && saved.iconCount === 1 && saved.text.includes('收藏'),
        JSON.stringify(saved))
    }

    // L4（M37）：页面级「刷新」必须真的触发订阅列表强制重扫（refresh=1），
    // 这是静态判据 S9 证明不了的行为证据。底层 request() 走全局 fetch，可拦截。
    await page.evaluate(() => {
      window.__dialogsRefreshHits = 0
      const native = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || ''
        if (/api\/tg\/dialogs\?/.test(url) && /[?&]refresh=1(?:&|$)/.test(url)) {
          window.__dialogsRefreshHits += 1
        }
        return native(input, init)
      }
    })
    const refreshBtn = await page.evaluate(() => !!document.querySelector('[data-testid="global-refresh"]'))
    if (!refreshBtn) {
      ok('L4 真栈顶部刷新触发订阅重扫（refresh=1）', false, 'global-refresh 按钮不存在')
    } else {
      await page.evaluate(() => document.querySelector('[data-testid="global-refresh"]').click())
      const hit = await page.waitForFunction(
        () => window.__dialogsRefreshHits > 0,
        { timeout: 15000, intervalMs: 150 },
      ).then(() => true).catch(() => false)
      const hits = await page.evaluate(() => window.__dialogsRefreshHits)
      ok('L4 真栈顶部刷新触发订阅重扫（refresh=1）', hit, 'refresh=1 hits=' + hits)
    }

    const spacing = await page.evaluate(() => {
      const filter = document.querySelector('#tg-section-filter')
      const body = document.querySelector('#tg-filter-list-body')
      const channel = document.querySelector('#tg-section-channels')
      const header = channel && channel.querySelector('.h-8')
      if (!filter || !body || !channel || !header) return null
      const border = parseFloat(getComputedStyle(filter).borderBottomWidth) || 0
      return {
        above: Math.round(filter.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom - border),
        below: Math.round(header.getBoundingClientRect().top - channel.getBoundingClientRect().top),
      }
    })
    ok('M41/L5 真栈分隔线上下各留 ≥3px',
      !!spacing && spacing.above >= 3 && spacing.below >= 3, JSON.stringify(spacing))
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  process.exit(fail ? 1 : 0)
}
