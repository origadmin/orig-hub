#!/usr/bin/env node
'use strict'
/**
 * BUG-456 判据：「去媒体库查看」对「已入库但 seriesId 为空」的剧集内容，
 * 必须落到对应剧集详情，而不是弹单项详情框（ItemDetailDialog）。
 *
 * 根因：item 4115（237MB，bytesPresence=present，带剧集标题 +
 * #老丈人走后 标签）seriesId=null；MediaLibraryPanel 消费 pendingMediaFocus
 * 时只认 `item.kind === 'video' && item.seriesId`，为空即走 setDetailItem
 * ⇒ 弹单项详情框。TG 缓存落字节链路未补归档，故 seriesId 永久为空。
 *
 * 静态 S1–S5 / 牙齿 T1–T5（--teeth）：
 *   S1 消费 effect 保留 module-level token + 异步后清信号（BUG-1296 不回退）
 *   S2 video 且 seriesId 命中 → 直接 openSeries（原路径保留）
 *   S3 seriesId 空 + video + 剧集标题唯一命中 → openSeries(匹配剧集, item.id)
 *   S4 唯一性判据：同名剧集命中数 === 1 才跳；0 或 >1 保持 setDetailItem
 *   S5 落点兜底必须使用 loadSeriesCatalog 唯一真源，不新起 listSeries 调用
 *   T1–T5 逐个把实现改回旧形态，对应 S 必红
 *
 * 引擎 E1（--engine）：reconcile_unfiled_items 的无字节闸仍在（BUG-1294 不回退）。
 *   注意：普通缓存任务「只入库不归档」是设计（seriesId 空是正常态），不补
 *   file_items_into_series —— 那会按 tg:named 键新建重复剧集，正是 12-07 清理的问题。
 *   落点正确由前端兜底解决，不靠伪造数据归属。
 *
 * 真栈 R0–R2（--live）：需要 19786 上存在 4115 形态的 item（已入库 +
 * seriesId 空 + 剧集标题唯一命中）。直接注入 pendingMediaFocus 走 UI 落点。
 *
 * 用法：node verify_bug456_unfiled_go_library.cjs [--teeth] [--engine] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const PANEL_FILE = path.join(REPO, 'tauri-shell/src/components/MediaLibraryPanel.tsx')
const MEDIA_FILE = path.join(REPO, 'download-engine/crates/orig-media/src/media.rs')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const panelRaw = fs.readFileSync(PANEL_FILE, 'utf8')
const panel = stripComments(panelRaw)

// 消费 effect：openSeriesRef 声明 → 依赖数组结束
function consumeBody(c) {
  const i = c.indexOf('const openSeriesRef = useRef(openSeries)')
  if (i < 0) return ''
  const end = c.indexOf('}, [pendingMediaFocus, setPendingMediaFocus])', i)
  return c.slice(i, end < 0 ? undefined : end)
}

const s1 = (c) =>
  /let consumedFocusToken: string \| null = null/.test(c) &&
  /if \(consumedFocusToken === ref\) \{/.test(consumeBody(c))
const s2 = (c) => /item\.kind === 'video' && item\.seriesId/.test(consumeBody(c))
const s3 = (c) => {
  const b = consumeBody(c)
  // 兜底：seriesId 空分支里调用 openSeriesRef.current，传入匹配到的剧集 id 与 item.id
  const fallback = /!item\.seriesId/.test(b) && /resolveUnfiledSeriesId/.test(b)
  const opens = /openSeriesRef\.current\(/.test(b)
  return fallback && opens
}
const s4 = (c) => {
  // 唯一性判据在模块级 resolveUnfiledSeriesId 里；setDetailItem 保留在 effect 里。
  return /length === 1/.test(c) && /setDetailItem\(item\)/.test(consumeBody(c))
}
const s5 = (c) => {
  // 剧集目录真源在模块级函数里调用；整个文件不得出现 listSeries() 直调。
  return /loadSeriesCatalog\(\)/.test(c) && !/listSeries\(\)/.test(c)
}

check('S1 跳转焦点 token 模式保留（BUG-1296 不回退）', s1(panel))
check('S2 seriesId 命中 → 直接 openSeries 原路径保留', s2(panel))
check('S3 seriesId 空 + 剧集标题唯一命中 → openSeries 兜底', s3(panel))
check('S4 唯一命中才跳，多条/零条保持单项详情', s4(panel))
check('S5 剧集目录走 loadSeriesCatalog 唯一真源', s5(panel))

if (process.argv.includes('--teeth')) {
  const t1 = panel.replace(/let consumedFocusToken: string \| null = null/, 'const consumedFocusRef = useRef<string | null>(null)')
  check('T1 token 改回组件 ref 必红', s1(stripComments(t1)) === false)

  const t2 = panel.replace("item.kind === 'video' && item.seriesId", "item.kind === 'video'")
  check('T2 去掉 seriesId 判据必红', s2(stripComments(t2)) === false)

  const t3 = panel.replace(/const sid = await resolveUnfiledSeriesId[\s\S]*?\n\s*\}\n/, '')
  check('T3 删掉未归档剧集解析调用必红', s3(stripComments(t3)) === false)

  const t4 = panel.split('length === 1').join('length >= 1')
  check('T4 放宽唯一性为 >=1 必红', s4(stripComments(t4)) === false)

  const t5 = panel.replace('loadSeriesCatalog()', 'listSeries()')
  check('T5 目录改走 listSeries 必红', s5(stripComments(t5)) === false)
}

if (process.argv.includes('--engine')) {
  const media = stripComments(fs.readFileSync(MEDIA_FILE, 'utf8'))
  // BUG-1294 自愈闸必须保留：普通缓存任务不归档是设计，不能靠自愈把它们编成空壳剧。
  const e1 =
    /file_path\.as_deref\(\)\.map\(str::is_empty\)/.test(media) &&
    /if kind != "video"/.test(media)
  check('E1 BUG-1294 无字节自愈闸保留（不靠自愈伪造归档）', e1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })

    // 用 app 级跳转信号直接走落点：ref 指向 4115（4115 已入库但 seriesId 空）
    const REF = process.env.ORIG_BUG456_REF || '523058983:67150'
    // 先切到剧集域让 MediaLibraryPanel 挂载（消费 effect 所在面板必须先挂载）
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    for (let i = 0; i < 40; i++) {
      const mounted = await page.evaluate(() => !!window.__origPanel || !!document.querySelector('[data-testid="series-wall-scroll"]'))
      if (mounted) break
      await sleep(200)
    }
    await page.evaluate((ref) => {
      window.__origStore.getState().setPendingMediaFocus(ref)
    }, REF)

    let landed = false
    for (let i = 0; i < 80; i++) {
      landed = await page.evaluate(() => {
        const wall = document.querySelector('[data-testid="series-wall-scroll"]')
        const ep = document.querySelectorAll('[data-testid="episode-row-play"]').length
        const dialog = !!document.querySelector('[data-testid="item-detail-open"]')
        return !wall && ep > 0 && !dialog
      })
      if (landed) break
      await sleep(200)
    }
    const end = await page.evaluate(() => ({
      wall: !!document.querySelector('[data-testid="series-wall-scroll"]'),
      ep: document.querySelectorAll('[data-testid="episode-row-play"]').length,
      dialog: !!document.querySelector('[data-testid="item-detail-open"]'),
      text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
    }))
    check('R0 未归档剧集内容落到剧集详情而非单项详情框', landed,
      `wall=${end.wall} ep=${end.ep} dialog=${end.dialog}`)
    check('R1 详情文本含剧集标题', end.text.includes('老丈人走后'),
      end.text.includes('老丈人走后') ? '' : end.text.slice(0, 120))
    check('R2 没有单项详情框残留', !end.dialog)
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live().catch((e) => check('live execution', false, String(e))).finally(summary)
} else {
  summary()
}
