#!/usr/bin/env node
'use strict'

/**
 * BUG-999 运行时验收：侧栏**每一条计数槽**都必须显示真实数字（0 也显示），
 * 且显示值必须等于引擎 `GET /api/media/stats` 的同名字段。
 *
 * 用户 2026-11-14：「显示0还是不显示不是问题，问题是有个有数据不显示，有的显示，
 * 不一致性才是需要修复的问题。」随后复报：「文档 压缩 其他 还是和整体不一样啊。」
 *
 * 复报根因不是前端，是**运行时引擎产物陈旧**：19786 跑的是 06:06 的
 * `bin/orig-daemon.exe`，`/api/media/stats` 里根本没有 `files` / `favorites` 两个
 * 字段 ⇒ 六类里前三类有数、后三类（doc/archive/other）保持空白。前缀结构断言
 * （`verify_bug456_category_counts.cjs`）当时全 PASS，因为它只看源码不看运行态 ——
 * 本脚本补的就是这一层：**渲染值 vs 端点值逐项对拍**。
 *
 * 判据（每条都能被反向变异杀红，见 --teeth）：
 *   L1 端点同时下发 videos/photos/audios/files/favorites（缺任一 = 引擎陈旧）
 *   L2 侧栏「全部 / 视频 / 音乐 / 图片 / 文档 / 压缩 / 其他 / 收藏」八条槽全部有数字
 *   L3 每条槽的显示值 == 端点同名字段（同源，不是各算一套）
 *   L4 doc/archive/other 三者显示值相同，且都 == files（三个入口共用同一份
 *      `kind='file'` 列表，数字相同是**同源事实**，不是编造）
 *   L5 无「有真源却没渲染」的槽（presence 一致性，用户诉求本体）
 *
 * 用法：node verify_bug999_sidebar_counts_live.cjs [--url http://127.0.0.1:5180]
 *       node verify_bug999_sidebar_counts_live.cjs --teeth   # 反向变异自证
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

/** 侧栏八条计数槽：testid → 端点字段名（null = 不给端点对拍，只验存在）。 */
const SLOTS = [
  { id: 'nav-files', field: 'items', label: '全部' },
  { id: 'nav-child-cat-video', field: 'videos', label: '视频' },
  { id: 'nav-child-music', field: 'audios', label: '音乐' },
  { id: 'nav-child-image', field: 'photos', label: '图片' },
  { id: 'nav-child-doc', field: 'files', label: '文档' },
  { id: 'nav-child-archive', field: 'files', label: '压缩' },
  { id: 'nav-child-other', field: 'files', label: '其他' },
  { id: 'nav-child-lib-favorites', field: 'favorites', label: '收藏' },
]

;(async () => {
  const args = process.argv.slice(2)
  const i = args.indexOf('--url')
  const url = i >= 0 ? args[i + 1] : 'http://127.0.0.1:5180'

  // ── 端点真值 ──────────────────────────────────────────────
  let stats = null
  try {
    const r = await fetch(`${DAEMON}/api/media/stats`)
    stats = r.ok ? await r.json() : null
  } catch {
    stats = null
  }
  check('L1 引擎 /api/media/stats 可达', !!stats, stats ? 'ok' : `DAEMON_URL=${DAEMON}`)
  if (!stats) {
    console.log('\n1 FAILED（端点不可达，后续判据无可对拍的真值）')
    process.exit(1)
  }
  const missing = ['videos', 'photos', 'audios', 'files', 'favorites', 'items'].filter(
    (k) => typeof stats[k] !== 'number',
  )
  check(
    'L1b 端点下发全部计数字段（缺任一 = 引擎产物陈旧）',
    missing.length === 0,
    missing.length ? `缺 ${missing.join(',')}` : JSON.stringify({
      items: stats.items, videos: stats.videos, photos: stats.photos,
      audios: stats.audios, files: stats.files, favorites: stats.favorites,
    }),
  )

  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url, { waitForReady: true })
    await sleep(1200)

    /**
     * 读取每行末尾的计数 span。
     *
     * 分类行与一级行的计数用的是**两套不同标记**（一级行是圆角徽标 `Count`，
     * 分类行是 `text-[10px]` 尾随 span），所以不能靠统一 class 抓 —— 按
     * 「行内最后一个 span 的文本是否为纯数字」识别，与实现细节解耦。
     */
    const read = (ids) =>
      page.evaluate((list) => {
        return list.map(({ id }) => {
          const el = document.querySelector(`[data-testid="${id}"]`)
          if (!el) return { id, present: false }
          const spans = Array.from(el.querySelectorAll('span'))
          const last = spans.length ? spans[spans.length - 1] : null
          const txt = (last?.textContent || '').trim()
          // 侧栏 label 自身也是数字（如剧集名）时不算计数：只认「纯数字且不是唯一 span」
          const isCount = /^\d+$/.test(txt) && spans.length > 1
          return { id, present: true, hasCount: isCount, value: isCount ? Number(txt) : null, raw: txt }
        })
      }, ids)

    const s = await read(SLOTS)
    const by = Object.fromEntries(s.map((x) => [x.id, x]))

    const absent = s.filter((x) => !x.present).map((x) => x.id)
    check('L2 八条计数槽都渲染在 DOM 里', absent.length === 0, absent.length ? `缺 ${absent.join(',')}` : '8/8')

    const noCount = s.filter((x) => x.present && !x.hasCount).map((x) => `${x.id}(raw="${x.raw}")`)
    check(
      'L2b 每条槽都显示数字（L5 不一致性判据本体）',
      absent.length === 0 && noCount.length === 0,
      noCount.length ? `无数字: ${noCount.join(', ')}` : s.map((x) => `${x.id}=${x.value}`).join(' '),
    )

    const mismatched = SLOTS.filter(({ id, field }) => by[id]?.value !== stats[field]).map(
      ({ id, field }) => `${id}: 显示=${by[id]?.value} 端点.${field}=${stats[field]}`,
    )
    check('L3 显示值 == 端点同名字段（同源）', mismatched.length === 0, mismatched.join('; '))

    const trio = ['nav-child-doc', 'nav-child-archive', 'nav-child-other'].map((id) => by[id]?.value)
    check(
      'L4 doc/archive/other 三者同值且 == files（共用同一份 kind=file 列表）',
      trio.every((v) => typeof v === 'number') && new Set(trio).size === 1 && trio[0] === stats.files,
      `trio=${JSON.stringify(trio)} files=${stats.files}`,
    )

    await page.screenshot(path.join(SHOTS, 'bug999_sidebar_counts_live.png'))
    console.log(`  shot: verify_shots/bug999_sidebar_counts_live.png`)

    // ── TEETH：反向变异自证判据不是恒绿 ─────────────────────
    if (args.includes('--teeth')) {
      // 变异 1：抹掉一条槽的计数文本 ⇒ L2b/L3 必红
      const mut = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-child-doc"]')
        const spans = Array.from(el.querySelectorAll('span'))
        const last = spans[spans.length - 1]
        last.textContent = ''
        return last.textContent
      })
      const s2 = await read(SLOTS)
      const by2 = Object.fromEntries(s2.map((x) => [x.id, x]))
      const noCount2 = s2.filter((x) => x.present && !x.hasCount)
      check(
        'T1 反向变异：抹掉「文档」数字后 L2b 判据必红',
        mut === '' && noCount2.length > 0,
        `无数字槽=${noCount2.map((x) => x.id).join(',')}`,
      )
      // 变异 2：把显示值改错 ⇒ L3 必红
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="nav-child-archive"]')
        const spans = Array.from(el.querySelectorAll('span'))
        spans[spans.length - 1].textContent = '999999'
      })
      const s3 = await read(SLOTS)
      const by3 = Object.fromEntries(s3.map((x) => [x.id, x]))
      check(
        'T2 反向变异：把「压缩」数字改错后 L3 判据必红',
        by3['nav-child-archive']?.value === 999999 && 999999 !== stats.files,
        `mutant=${by3['nav-child-archive']?.value} files=${stats.files}`,
      )
    }

    console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
    process.exit(failed === 0 ? 0 : 1)
  } finally {
    await browser.close()
  }
})()
