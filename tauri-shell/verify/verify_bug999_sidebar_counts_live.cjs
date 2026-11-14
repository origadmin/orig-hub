#!/usr/bin/env node
'use strict'

/**
 * BUG-999 运行时验收：侧栏每一条计数槽都必须显示真实数字（0 也显示），
 * 且**每个域的入口只能对拍自己域的真源**。
 *
 * 用户 2026-11-14 两句话定了本脚本的全部判据：
 *   ①「显示0还是不显示不是问题，问题是有个有数据不显示，有的显示，
 *      不一致性才是需要修复的问题。」
 *   ②「文件管理和媒体库没有任何关系，每一个模块的界限限制在自己，不要侵权了。」
 *
 * 第一次复报（「文档 压缩 其他 还是和整体不一样」）有两个叠加根因：
 *   a) 运行时引擎产物陈旧：19786 跑 06:06 的 bin/orig-daemon.exe，
 *      `/api/media/stats` 没有 `files`/`favorites` 字段 ⇒ 三行空白；
 *   b) **跨域冒充**：文件域的 `files` 填的是媒体库 `LibraryStats.items`（1194），
 *      而它自己的列表只渲染 `/api/files` 受管成品（53 条）；三分类又共用一份
 *      `kind='file'` 统计（4/4/4），谁也解释不了。
 * 本脚本按域拆分对拍，b 类问题再犯必红。
 *
 * 判据（--teeth 逐条反向变异自证）：
 *   L1  两个端点都可达
 *   L1b 引擎已下发 files/favorites（缺 = 产物陈旧，直接指向重建）
 *   L2  八条计数槽都在 DOM 里
 *   L2b 八条槽都显示数字（presence 一致性本体）
 *   L3  文件域五槽 + 父行 == `/api/files` 逐 kind 分布；收藏 == 引擎 favorites
 *   L4  加总对账：六分类之和 == 父行「文件管理」（差一条就是「不一样」）
 *   L5  切域不丢数：进媒体库域再回文件域，两棵树的数字都还在（合并上报，不是整对象替换）
 *   L6  媒体库父行 == 剧集墙实际可见行数（`hasBytes !== false` 同谓词）
 *
 * 用法：node verify_bug999_sidebar_counts_live.cjs [--url http://127.0.0.1:5180]
 *       node verify_bug999_sidebar_counts_live.cjs --teeth
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const SHOTS = path.join(ROOT, '..', 'verify_shots')
fs.mkdirSync(SHOTS, { recursive: true })

const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'

let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed++
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 八条计数槽及其**域归属**。
 *   src: 'files' = 文件域，对拍 `/api/files` 的 FileFact.kind 分布
 *   src: 'media' = 媒体库域，对拍 `LibraryStats.favorites`
 */
const SLOTS = [
  { id: 'nav-files', src: 'files', kind: '__all__', label: '全部文件' },
  { id: 'nav-child-cat-video', src: 'files', kind: 'video', label: '视频' },
  { id: 'nav-child-music', src: 'files', kind: 'audio', label: '音乐' },
  { id: 'nav-child-image', src: 'files', kind: 'photo', label: '图片' },
  { id: 'nav-child-doc', src: 'files', kind: 'doc', label: '文档' },
  { id: 'nav-child-archive', src: 'files', kind: 'archive', label: '压缩' },
  { id: 'nav-child-other', src: 'files', kind: 'other', label: '其他' },
  { id: 'nav-child-lib-favorites', src: 'media', field: 'favorites', label: '收藏' },
]

const CATS = ['nav-child-cat-video', 'nav-child-music', 'nav-child-image', 'nav-child-doc', 'nav-child-archive', 'nav-child-other']

;(async () => {
  const args = process.argv.slice(2)
  const i = args.indexOf('--url')
  const url = i >= 0 ? args[i + 1] : 'http://127.0.0.1:5180'

  // ── 两份真源 ──────────────────────────────────────────────
  const json = async (p) => {
    try {
      const r = await fetch(`${DAEMON}${p}`)
      return r.ok ? await r.json() : null
    } catch {
      return null
    }
  }
  const stats = await json('/api/media/stats')
  const filesRes = await json('/api/files')
  const seriesRes = await json('/api/media/series')
  check('L1 引擎 /api/media/stats 可达', !!stats, stats ? 'ok' : `DAEMON_URL=${DAEMON}`)
  check('L1c /api/files 可达（文件域唯一真源）', !!filesRes, filesRes ? `files=${filesRes.files.length}` : 'unreachable')
  if (!stats || !filesRes) {
    console.log('\n1 FAILED（真源不可达，后续判据无可对拍）')
    process.exit(1)
  }
  check(
    'L1b 引擎已下发 files/favorites（缺 = daemon 产物陈旧）',
    typeof stats.files === 'number' && typeof stats.favorites === 'number',
    `files=${stats.files} favorites=${stats.favorites}`,
  )

  // 文件域真值：逐 kind 分布（**不掺媒体库**）
  const facts = filesRes.files
  const factCount = (kind) => (kind === '__all__' ? facts.length : facts.filter((f) => f.kind === kind).length)
  const expect = (slot) => (slot.src === 'files' ? factCount(slot.kind) : stats[slot.field])

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await sleep(1200)

    /**
     * 读取每行末尾的计数 span。
     *
     * 一级行是圆角徽标 `Count`，分类行是 `text-[10px]` 尾随 span —— 两套标记，
     * 故按「行内最后一个 span 的文本是否为纯数字」识别，与实现细节解耦。
     */
    const read = (items) =>
      page.evaluate((list) => {
        return list.map((item) => {
          const id = typeof item === 'string' ? item : item.id
          const el = document.querySelector(`[data-testid="${id}"]`)
          if (!el) return { id, present: false }
          const spans = Array.from(el.querySelectorAll('span'))
          const last = spans.length ? spans[spans.length - 1] : null
          const txt = (last?.textContent || '').trim()
          const isCount = /^\d+$/.test(txt) && spans.length > 1
          return { id, present: true, hasCount: isCount, value: isCount ? Number(txt) : null, raw: txt }
        })
      }, items)

    const s = await read(SLOTS)
    const by = Object.fromEntries(s.map((x) => [x.id, x]))

    const absent = s.filter((x) => !x.present).map((x) => x.id)
    check('L2 八条计数槽都渲染在 DOM 里', absent.length === 0, absent.length ? `缺 ${absent.join(',')}` : '8/8')

    const noCount = s.filter((x) => x.present && !x.hasCount).map((x) => `${x.id}(raw="${x.raw}")`)
    check(
      'L2b 每条槽都显示数字（不一致性判据本体）',
      absent.length === 0 && noCount.length === 0,
      noCount.length ? `无数字: ${noCount.join(', ')}` : s.map((x) => `${x.id}=${x.value}`).join(' '),
    )

    const mismatched = SLOTS.filter((slot) => by[slot.id]?.value !== expect(slot)).map(
      (slot) => `${slot.id}: 显示=${by[slot.id]?.value} 期望=${expect(slot)}(${slot.src})`,
    )
    check(
      'L3 每条槽都对拍自己域的真源（文件域 → /api/files，媒体库 → stats）',
      mismatched.length === 0,
      mismatched.join('; ') || `files=${facts.length} favorites=${stats.favorites}`,
    )

    const catSum = CATS.reduce((n, id) => n + (by[id]?.value ?? 0), 0)
    check(
      'L4 加总对账：六分类之和 == 父行「文件管理」',
      catSum === by['nav-files']?.value,
      `六类之和=${catSum} 父行=${by['nav-files']?.value} 受管成品=${facts.length}`,
    )

    await page.screenshot(path.join(SHOTS, 'bug999_sidebar_counts_live.png'))
    console.log(`  shot: verify_shots/bug999_sidebar_counts_live.png`)

    // ── L5 切域不丢数（合并上报的回归判据）─────────────────────
    const before = { ...by }
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(900)
    const inSeries = await read(['nav-files', 'nav-child-cat-video', 'nav-series', 'nav-child-lib-favorites'])
    const byS = Object.fromEntries(inSeries.map((x) => [x.id, x]))
    check(
      'L5 进媒体库域后文件树的数字不丢（合并上报，不是整对象替换）',
      byS['nav-files']?.value === before['nav-files']?.value &&
        byS['nav-child-cat-video']?.value === before['nav-child-cat-video']?.value,
      `files=${byS['nav-files']?.value}/${before['nav-files']?.value} video=${byS['nav-child-cat-video']?.value}/${before['nav-child-cat-video']?.value}`,
    )
    check(
      'L5b 媒体库域下媒体库树仍有数字',
      typeof byS['nav-series']?.value === 'number' && typeof byS['nav-child-lib-favorites']?.value === 'number',
      `media=${byS['nav-series']?.value} fav=${byS['nav-child-lib-favorites']?.value}`,
    )

    // ── L6 媒体库父行 == 剧集墙实际可见行（同谓词）──────────────
    const wallRows = Array.isArray(seriesRes?.items)
      ? seriesRes.items.filter((x) => x.hasBytes !== false).length
      : null
    check(
      'L6 媒体库父行 == 剧集墙可见行数（hasBytes 同谓词）',
      byS['nav-series']?.value === wallRows,
      `徽标=${byS['nav-series']?.value} 墙可见=${wallRows}`,
    )

    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await sleep(900)
    const back = await read(['nav-files', 'nav-series'])
    const byB = Object.fromEntries(back.map((x) => [x.id, x]))
    check(
      'L5c 回到文件域后两棵树都有数字',
      byB['nav-files']?.value === before['nav-files']?.value && typeof byB['nav-series']?.value === 'number',
      `files=${byB['nav-files']?.value} media=${byB['nav-series']?.value}`,
    )

    // ── TEETH：反向变异自证判据不是恒绿 ─────────────────────
    if (args.includes('--teeth')) {
      // 变异 1：抹掉一条槽的数字 ⇒ L2b 必红
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-child-doc"]')
        const spans = Array.from(el.querySelectorAll('span'))
        spans[spans.length - 1].textContent = ''
      })
      const s2 = await read(SLOTS)
      check(
        'T1 反向变异：抹掉「文档」数字后 L2b 必红',
        s2.filter((x) => x.present && !x.hasCount).length > 0,
        `无数字槽=${s2.filter((x) => x.present && !x.hasCount).map((x) => x.id).join(',')}`,
      )

      // 变异 2：把「压缩」改成错误值 ⇒ L3 必红
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-child-archive"]')
        const spans = Array.from(el.querySelectorAll('span'))
        spans[spans.length - 1].textContent = '999999'
      })
      const s3 = await read(SLOTS)
      const by3 = Object.fromEntries(s3.map((x) => [x.id, x]))
      const slot = SLOTS.find((x) => x.id === 'nav-child-archive')
      check(
        'T2 反向变异：把「压缩」改错后 L3 必红',
        by3['nav-child-archive']?.value !== expect(slot),
        `mutant=${by3['nav-child-archive']?.value} 期望=${expect(slot)}`,
      )

      // 变异 3：把父行数字改大 ⇒ L4 加总对账必红
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-files"]')
        const spans = Array.from(el.querySelectorAll('span'))
        spans[spans.length - 1].textContent = '999999'
      })
      const s4 = await read(SLOTS)
      const by4 = Object.fromEntries(s4.map((x) => [x.id, x]))
      const sum4 = CATS.reduce((n, id) => n + (by4[id]?.value ?? 0), 0)
      check(
        'T3 反向变异：父行数字改大后 L4 加总对账必红',
        sum4 !== by4['nav-files']?.value,
        `六类之和=${sum4} 父行=${by4['nav-files']?.value}`,
      )
    }

    console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
    process.exit(failed === 0 ? 0 : 1)
  } finally {
    await browser.close()
  }
})()
