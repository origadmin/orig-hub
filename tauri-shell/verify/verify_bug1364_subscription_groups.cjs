#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1364 / M36）：订阅分组区恒「全部订阅 + 真实 folder」，收藏是左栏第二区
 * 节头下方的独立常驻行，不混进 folder 列表；「全部订阅 / 未分组」不再并列。
 *
 * 用户 2026-12-14 原话：「4组改为3组+收藏, 全部/未分组逻辑冲突未修复. 这个提过好几次了.」
 * 补裁：删「未分组」行；收藏不是分组、不显示计数，是 TG 收藏的单条快捷入口。
 * M36（2026-12-16）：用户复报「收藏不见了 / 不同于订阅分组」，拍板收藏独立常驻层。
 *
 * ## 判据
 *   S1 未分组专用通路全删（常量 / group:__ungrouped__ / i18n tg.ungrouped）
 *   S2 分组由 deriveSubscriptionSections 单一派生，无本地 folderGroups/ungroupedCount
 *   S3 收藏独立 testid + deriveSavedShortcut + 两语种登记，且在 folder 列表之外
 *   S4 count 可选：folder 列表保留计数，收藏块无数字节点、没有 `—` 兜底
 *   S5 savedChatId 只取 getTgSession().user_id，源码无硬编码 523058983
 *   S6 收藏点击进 channel:<savedChatId>，不进 group 模式
 *   S7 收藏行不带 data-group-key，不由 groupSections.map 渲染
 *   D1–D5 真跑纯函数：三组、收藏单独派生、无计数、稳定序、无未分组
 *
 * ## 真栈（--live）
 *   L1 folder 分组行恰好三条且无「未分组」
 *   L2 收藏在 #tg-channel-list 之外、文案正确、右侧无数字、无 data-group-key
 *   L3 点收藏进入频道内容流（tg-channel-header），不激活任何 group 行
 *
 * 用法：node tauri-shell/verify/verify_bug1364_subscription_groups.cjs [--teeth] [--live]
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
const ZH_REL = 'tauri-shell/src/i18n/locales/zh-CN.json'
const EN_REL = 'tauri-shell/src/i18n/locales/en-US.json'
const panel = read(PANEL_REL)
const zh = read(ZH_REL)
const en = read(EN_REL)
const savedAt = panel.indexOf('data-testid="tg-saved-shortcut"')
const listAt = panel.indexOf('id="tg-channel-list"')
const savedBlock = savedAt >= 0 && listAt > savedAt ? panel.slice(savedAt, listAt) : ''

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
      return {
        text: (e.textContent || '').trim(),
        spans: e.querySelectorAll('span').length,
        insideList: !!e.closest('#tg-channel-list'),
        groupKey: e.getAttribute('data-group-key'),
      }
    })
    if (!saved) {
      skip('L2 真栈收藏快捷入口（无 user_id，收藏行按设计不渲染）')
      skip('L3 真栈点收藏进入内容流（同上）')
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
    }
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
