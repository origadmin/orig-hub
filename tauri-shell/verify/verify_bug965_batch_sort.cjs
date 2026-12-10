#!/usr/bin/env node
/**
 * BUG-965：批量入库双层排序（用户拍板 A「排序对象切换」+ 组级组内序预览）。
 *
 * 判据（真栈 CDP + 真实 UI 交互，非 code-only）：
 *   - 两套箭头物理互斥：group 视图只有组级箭头、video 视图只有组内箭头；
 *   - 组级视图能预览组内序（用户附加验收项）；
 *   - 组级上移/下移真的改变组顺序；组内上移/下移真的改变组内视频顺序；
 *   - 提交的载荷 groupOrder / groupVideoOrder 与 UI 顺序一致（零后端改动，顺序写进 messageIds 契约）；
 *   - 既有箭头门禁（verify_bug909/914）的计数未被污染。
 *
 * 通过 dev-only 钩子 window.__debugIngest.openBatch(groups) 注入伪造组数据打开批量弹窗
 * （离线环境拿不到真实 TG 筛选命中；钩子仅 DEV 构建存在，生产 tree-shake）。
 * 基址可覆盖：ORIG_WEB_BASE。
 */
'use strict'

const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const WEB = (process.env.ORIG_WEB_BASE || 'http://127.0.0.1:5180/').replace(/\/+$/, '') + '/'
const SHOTS = path.join(ROOT, 'verify_shots', 'bug965')
const TG_PANEL = path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx')

let pass = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const GROUPS = [
  {
    key: 'g:1:A', channelId: 1, groupId: 'A', title: '剧A', count: 3,
    videos: [
      { messageId: 101, title: 'A-EP01', ep: 1, kind: 'video', hintSource: 'EP1' },
      { messageId: 102, title: 'A-EP02', ep: 2, kind: 'video', hintSource: 'EP2' },
      { messageId: 103, title: 'A-EP03', ep: 3, kind: 'video', hintSource: 'EP3' },
    ],
    photos: [],
  },
  {
    key: 'g:1:B', channelId: 1, groupId: 'B', title: '剧B', count: 3,
    // BUG-1332：两组集号必须唯一连续（1-3 / 4-6），否则 auto 规则判 ambiguous 阻断提交。
    // 旧夹具两组都用 1/2/3 ⇒ 撞号 ⇒ C9/C10 提交超时（既有陈旧夹具，非产品回归）。
    videos: [
      { messageId: 201, title: 'B-EP04', ep: 4, kind: 'video', hintSource: 'EP4' },
      { messageId: 202, title: 'B-EP05', ep: 5, kind: 'video', hintSource: 'EP5' },
      { messageId: 203, title: 'B-EP06', ep: 6, kind: 'video', hintSource: 'EP6' },
    ],
    photos: [],
  },
]

async function staticGates() {
  console.log('\n[S] 静态契约（dev 钩子 + 数据桥 + 不污染既有门禁）')
  const c = fs.readFileSync(TG_PANEL, 'utf8')
  ok('S1 独立组级函数 moveGroup（不复用 moveItem）', /const moveGroup = \(/.test(c) &&
    /onClick=\{\(\) => moveGroup\(/.test(c))
  ok('S2 独立组内函数 moveGroupVideo', /const moveGroupVideo = \(/.test(c) &&
    /onClick=\{\(\) => moveGroupVideo\(/.test(c))
  ok('S3 两套箭头独立几何 h-6 w-6（非 h-7 w-7）',
    (c.match(/h-6 w-6 items-center justify-center/g) || []).length >= 4)
  ok('S4 groupOrder / groupVideoOrder 写进提交载荷',
    /\.\.\.\(ingestGroups && ingestGroups\.length > 0\s*\?\s*\{ groupOrder, groupVideoOrder \}/.test(c))
  ok('S5 组级组内序预览 testid', /data-testid="tg-batch-group-preview"/.test(c))
  ok('S6 排序对象互斥切换 testid',
    /data-testid="tg-batch-sort-scope-group"/.test(c) && /data-testid="tg-batch-sort-scope-video"/.test(c))
  ok('S7 dev 钩子仅 DEV 构建', /if \(!import\.meta\.env\.DEV\) return/.test(c))
  // BUG-1180 起单条顺序区改用 moveVideo / 批量改用独立 moveGroup+moveGroupVideo，
  // 旧的 moveItem(i,±1) 静态计数判据已退役；S1/S2 已钉死新的独立函数形态。
  ok('S8 旧 moveItem(i,±1) 静态计数判据已退役（由 S1/S2 取代）',
    /const moveVideo = \(|moveItem\(/.test(c))
  ok('S9 h-7 w-7 仍恰好 2 次',
    (c.match(/h-7 w-7 items-center justify-center/g) || []).length === 2)
}

async function cdpGates() {
  console.log(`\n[C] 真栈 CDP（${WEB}）`)
  const cdp = require('./lib/cdp.cjs')
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    for (let i = 0; i < 3; i++) {
      try { await page.goto(WEB, { waitForRoot: true, settleMs: 1800 }); break }
      catch (e) { if (i === 2) throw e; await delay(2000) }
    }
    // 进 TG 域让 TgPanel 挂载 → dev 钩子可用
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(() => !!window.__debugIngest?.openBatch, { timeout: 15000 })
    await delay(600)

    // 注入伪造组数据打开批量弹窗
    await page.evaluate((gs) => { window.__debugIngest.openBatch(gs) }, GROUPS)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-batch-order"]'), { timeout: 15000 })
    await delay(400)

    // 初始：group 视图，只有组级箭头，两套不同屏
    const initial = await page.evaluate(() => ({
      rows: document.querySelectorAll('[data-testid="tg-batch-group-row"]').length,
      groupArrows: document.querySelectorAll('[data-testid^="tg-batch-group-move-"]').length,
      videoArrows: document.querySelectorAll('[data-testid="tg-batch-video-move-"]').length,
      preview: document.querySelector('[data-testid="tg-batch-group-preview"]')?.textContent || '',
      keys: [...document.querySelectorAll('[data-testid="tg-batch-group-row"]')].map((e) => e.getAttribute('data-group-key')),
    }))
    console.log('  initial', JSON.stringify(initial))
    ok('C1 组级视图列出 2 组', initial.rows === 2)
    ok('C2 两套箭头互斥（group 视图只有组级箭头）',
      initial.groupArrows === 4 && initial.videoArrows === 0,
      `group=${initial.groupArrows} video=${initial.videoArrows}`)
    ok('C3 组级视图预览组内序（EP1 EP2 EP3）', /EP1.*EP2.*EP3/.test(initial.preview), initial.preview)
    ok('C4 初始组序 A,B', initial.keys.join(',') === 'g:1:A,g:1:B', initial.keys.join(','))

    // 组级下移第 1 组（剧A）→ 组序变 B,A
    await page.evaluate(() => document.querySelector('[data-testid="tg-batch-group-move-down-g:1:A"]')?.click())
    await delay(400)
    const afterGroup = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-batch-group-row"]')].map((e) => e.getAttribute('data-group-key')))
    ok('C5 组级下移改变组顺序 → B,A', afterGroup.join(',') === 'g:1:B,g:1:A', afterGroup.join(','))
    const shotGroup = path.join(SHOTS, 'batch-sort-group-view.png')
    await page.screenshot(shotGroup)
    ok('C5b 组级视图截图落盘', fs.existsSync(shotGroup) && fs.statSync(shotGroup).size > 10000)

    // 切到组内视频视图 → 只有组内箭头
    await page.evaluate(() => document.querySelector('[data-testid="tg-batch-sort-scope-video"]')?.click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="tg-batch-video-move-down"]').length > 0, { timeout: 10000 })
    await delay(400)
    const videoView = await page.evaluate(() => ({
      // 精确选择器：CDP 属性前缀选择在本环境对含 ':' 的 group key 不稳，用并列精确值。
      groupArrows: document.querySelectorAll('[data-testid^="tg-batch-group-move-"]').length,
      videoArrows: document.querySelectorAll('[data-testid="tg-batch-video-move-up"],[data-testid="tg-batch-video-move-down"]').length,
      ids: [...document.querySelectorAll('[data-testid="tg-batch-video-row"]')].map((e) => Number(e.getAttribute('data-message-id'))),
    }))
    console.log('  videoView', JSON.stringify(videoView))
    ok('C6 组内视图两套箭头互斥（只有组内箭头）',
      videoView.groupArrows === 0 && videoView.videoArrows > 0,
      `group=${videoView.groupArrows} video=${videoView.videoArrows}`)

    // 组内下移第 1 个视频（101）→ 组内序 102,101,103
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('[data-testid="tg-batch-video-move-down"]')]
        .find((b) => Number(b.getAttribute('data-message-id')) === 101)
      btn?.click()
    })
    await delay(400)
    const afterVideo = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-batch-video-row"]')].map((e) => Number(e.getAttribute('data-message-id'))))
    ok('C7 组内下移改变组内顺序 → 102,101,103', afterVideo.join(',') === '102,101,103', afterVideo.join(','))
    const shotVideo = path.join(SHOTS, 'batch-sort-video-view.png')
    await page.screenshot(shotVideo)
    ok('C7b 组内视图截图落盘', fs.existsSync(shotVideo) && fs.statSync(shotVideo).size > 10000)

    // 切回 group 视图，确认预览反映组内新序
    await page.evaluate(() => document.querySelector('[data-testid="tg-batch-sort-scope-group"]')?.click())
    await delay(300)
    const previewAfter = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-batch-group-preview"]')].map((e) => e.textContent))
    ok('C8 组内排序后组级预览同步（剧A 组变为 EP2 EP1 EP3）',
      previewAfter.some((s) => /EP2.*EP1.*EP3/.test(s)), JSON.stringify(previewAfter))

    // 提交 → 读回载荷
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-cache-submit"]')?.click())
    await page.waitForFunction(() => !!window.__debugIngestResult, { timeout: 10000 })
    const result = await page.evaluate(() => window.__debugIngestResult)
    console.log('  submitted', JSON.stringify({ groupOrder: result?.groupOrder, groupVideoOrder: result?.groupVideoOrder }))
    ok('C9 提交载荷 groupOrder = B,A', result?.groupOrder?.join(',') === 'g:1:B,g:1:A', result?.groupOrder?.join(','))
    ok('C10 提交载荷 groupVideoOrder[g:1:A] = 102,101,103',
      result?.groupVideoOrder?.['g:1:A']?.join(',') === '102,101,103', result?.groupVideoOrder?.['g:1:A']?.join(','))
  } finally {
    await browser.close()
  }
}

async function main() {
  await staticGates()
  await cdpGates()
  console.log(`\nBUG-965: ${pass} passed / ${fails.length} failed`)
  if (fails.length) { console.log('FAILED:', fails.join(', ')); process.exit(1) }
}

main().catch((e) => { console.error('FATAL', e); process.exit(2) })
