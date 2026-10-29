#!/usr/bin/env node
/**
 * BUG-570 验收：下载列表两来源行走**同一个渲染骨架**（视觉/几何/结构一致）。
 *
 * 真源约束见 `src/domains/download/TaskRow.tsx` —— 行形态只有这一份，
 * `DownloadItem`（引擎下载）与 `IngestGroupRow`（TG 入库）各自只喂数据。
 *
 * 断言取自 Live DOM（computed style + 几何），不是「组件名看起来一样」：
 *   S1 两来源行各自至少存在一行
 *   S2 行容器外观等价：padding / border-radius / background / border 计算值逐项相等
 *   S3 DOM 骨架等价：直接子元素序列的 tag+className 归一后一致（sheet 未开时）
 *   S4 名称区同形：字号 / 字重 / 行高 / 颜色相等
 *   S5 次级来源行字号与颜色相等
 *   S6 动作按钮盒模型相等（高度 / padding / 字号）
 *   S7 进度条存在且几何一致（条容器高度相等）
 *
 * 用法：node verify/accept_row_uniform_570.cjs
 */
const path = require('path')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const PAGE = process.env.ORIG_PAGE || 'http://127.0.0.1:5180/'
let checks = 0
let failed = 0

function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

async function main() {
  const browser = await cdp.launch({ headless: true })
  const page = await browser.newPage()
  await page.goto(PAGE, { waitForRoot: true, settleMs: 4000 })
  await page.evaluate(() => {
    document.querySelector('[data-testid="nav-download"]')?.click()
  })
  await new Promise((r) => setTimeout(r, 2500))

  const data = await page.evaluate(() => {
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) }
    }
    /** 让 Chromium 真的把属性放行：getComputedStyle 已经是 computed 值。 */
    const pick = (el, keys) => {
      const s = cs(el)
      if (!s) return null
      const out = {}
      for (const k of keys) out[k] = s.getPropertyValue(k)
      return out
    }

    const engineRows = [...document.querySelectorAll('[data-testid="download-item"]')]
    const ingestRows = [...document.querySelectorAll('[data-testid="ingest-group-row"]')]

    const describeRow = (row) => {
      if (!row) return null
      const s = cs(row)
      const children = [...row.children].map((c) => ({
        tag: c.tagName.toLowerCase(),
        cls: (c.className || '').toString().replace(/\s+/g, ' ').trim(),
      }))
      const name = row.querySelector('p.truncate')
      // 次级行：骨架内的固定第二行 meta 容器（flex, text-xs）
      const sourceLine = [...row.querySelectorAll('div.flex.min-w-0.items-center.gap-1\\.5')][0]
      const btn = row.querySelector('button')
      const progressTrack = row.querySelector('[role="progressbar"]') || row.querySelector('div[class*="rounded-full"]')
      const headerFlex = row.querySelector(':scope > div.flex.items-start')
      return {
        style: {
          paddingTop: s.getPropertyValue('padding-top'),
          paddingBottom: s.getPropertyValue('padding-bottom'),
          paddingLeft: s.getPropertyValue('padding-left'),
          borderRadius: s.getPropertyValue('border-radius'),
          backgroundColor: s.getPropertyValue('background-color'),
          borderTopWidth: s.getPropertyValue('border-top-width'),
          borderTopColor: s.getPropertyValue('border-top-color'),
          cursor: s.getPropertyValue('cursor'),
        },
        children: children.filter((c) => !c.cls.includes('fixed')),
        name: {
          font: pick(name, ['font-size', 'font-weight', 'line-height', 'color']),
        },
        sourcePresent: !!sourceLine,
        source: pick(sourceLine, ['font-size', 'color', 'display', 'margin-top']),
        buttonBox: box(btn),
        buttonFont: pick(btn, ['font-size', 'padding-left', 'border-radius', 'background-color']),
        progressBox: box(progressTrack),
        headerPresent: !!headerFlex,
        rect: box(row),
      }
    }

    const engine = engineRows.map(describeRow)
    const ingest = ingestRows.map(describeRow)
    return {
      counts: { engine: engineRows.length, ingest: ingestRows.length },
      engine: engine.slice(0, 3),
      ingest: ingest.slice(0, 3),
    }
  })

  console.log('counts:', JSON.stringify(data.counts))
  ok('S1 two sources present', data.counts.engine > 0 && data.counts.ingest > 0, JSON.stringify(data.counts))
  if (!data.engine[0] || !data.ingest[0]) {
    console.log('FAIL S1 abort: need at least one row of each source')
    await browser.close()
    process.exit(1)
  }

  const a = data.engine[0]
  const b = data.ingest[0]

  const styleKeys = ['paddingTop', 'paddingBottom', 'paddingLeft', 'borderRadius', 'backgroundColor', 'borderTopWidth', 'cursor']
  const styleDiffs = styleKeys.filter((k) => a.style[k] !== b.style[k])
  ok('S2 container computed style equal', styleDiffs.length === 0,
    styleDiffs.length ? JSON.stringify(styleDiffs.map((k) => [k, a.style[k], b.style[k]])) : '')

  const skeleton = (r) => JSON.stringify(r.children.map((c) => `${c.tag}.${c.cls}`))
  ok('S3 DOM skeleton equal', skeleton(a) === skeleton(b),
    skeleton(a) === skeleton(b) ? '' : `\n  engine: ${skeleton(a)}\n  ingest: ${skeleton(b)}`)

  const nameKeys = ['font-size', 'font-weight', 'line-height', 'color']
  const nameDiffs = nameKeys.filter((k) => a.name.font[k] !== b.name.font[k])
  ok('S4 name typography equal', nameDiffs.length === 0,
    nameDiffs.length ? JSON.stringify(nameDiffs.map((k) => [k, a.name.font[k], b.name.font[k]])) : '')

  ok('S5 source line present both', a.sourcePresent && b.sourcePresent,
    `engine=${a.sourcePresent} ingest=${b.sourcePresent}`)
  const srcKeys = a.source ? Object.keys(a.source) : []
  const srcDiffs = srcKeys.filter((k) => a.source[k] !== b.source[k])
  ok('S6 source line style equal', a.source && b.source && srcDiffs.length === 0,
    srcDiffs.length ? JSON.stringify(srcDiffs.map((k) => [k, a.source[k], b.source[k]])) : '')

  const btnKeys = ['font-size', 'padding-left', 'border-radius']
  const btnDiffs = btnKeys.filter((k) => a.buttonFont[k] !== b.buttonFont[k])
  const hEqual = a.buttonBox && b.buttonBox && a.buttonBox.h === b.buttonBox.h
  ok('S7 action button box equal', btnDiffs.length === 0 && hEqual,
    `${JSON.stringify(btnDiffs.map((k) => [k, a.buttonFont[k], b.buttonFont[k]]))} heights=${JSON.stringify([a.buttonBox && a.buttonBox.h, b.buttonBox && b.buttonBox.h])}`)

  const pEqual = a.progressBox && b.progressBox && a.progressBox.h === b.progressBox.h
  ok('S8 progress track geometry equal', !!pEqual,
    `heights=${JSON.stringify([a.progressBox && a.progressBox.h, b.progressBox && b.progressBox.h])}`)

  console.log(`\n${checks - failed}/${checks} checks passed`)
  await browser.close()
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(2)
})
