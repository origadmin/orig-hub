#!/usr/bin/env node
'use strict'
/**
 * BUG-1388：TG 卡片 meta 原子块真栈判据。
 *
 * 与旧 harness 的根本区别：不再手工构造「所有字段都 shrink-0」的替身 DOM。
 * 本脚本在 dev Vite 页面里动态 import 真实 TgCard.tsx / TgMediaCard.tsx，
 * 用 React 渲染真实 TgMetaLine + cardMetaFields，再在 900/375/320/190 宽度下量：
 *   - 每个字段 getClientRects().length === 1、white-space:nowrap；
 *   - 事实字段 flex-shrink:0；channel 是唯一收缩且截断的槽；
 *   - 所有字段 top 差 <2px、meta 块高恒定且 <=24px；
 *   - status 恒为末位且贴块尾；DOM class 与源码常量逐字一致。
 *
 * Run: node verify_bug1388_status_slot.cjs [--live|--self-test|--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const CARD_SRC = path.join(ROOT, 'tauri-shell/src/components/tg/TgCard.tsx')
const SELF_SRC = __filename
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

function sourceContract() {
  const card = fs.readFileSync(CARD_SRC, 'utf8')
  const pick = (name) => {
    const m = card.match(new RegExp("export const " + name + "\\s*=\\s*'([^']*)'"))
    return m ? m[1] : ''
  }
  return {
    line: pick('TG_META_LINE_CLASS'),
    atom: pick('TG_META_ATOM_CLASS'),
    channel: pick('TG_META_CHANNEL_CLASS'),
  }
}

function tokens(cls) {
  return String(cls || '').split(/\s+/).filter(Boolean)
}
function hasTokens(cls, wanted) {
  const have = new Set(tokens(cls))
  return tokens(wanted).every((t) => have.has(t))
}
function fieldOk(f, isChannel) {
  if (!f) return false
  if (f.rects !== 1) return false
  if (f.whiteSpace !== 'nowrap') return false
  if (f.clientHeight > (f.lineHeight || 20) + 1) return false
  if (isChannel) {
    return f.flexShrink === '1' && f.overflow.includes('hidden')
  }
  return f.flexShrink === '0' && f.scrollWidth <= f.clientWidth + 1
}

function selfTest() {
  const c = sourceContract()
  ok('SELF 源码导出真实 meta 行契约',
    c.line.includes('flex-nowrap') && c.line.includes('w-fit') && !c.line.includes('max-w-full'),
    JSON.stringify(c))
  ok('SELF 源码导出事实原子契约',
    c.atom.includes('shrink-0') && c.atom.includes('whitespace-nowrap'), c.atom)
  ok('SELF 源码导出 channel 唯一收缩契约',
    c.channel.includes('min-w-0') && c.channel.includes('truncate'), c.channel)
  const fakeFieldLiteral = "'shrink-" + "0 tabular-nums'"
  ok('SELF harness 不手工给替身字段补 shrink-0',
    !fs.readFileSync(SELF_SRC, 'utf8').includes(fakeFieldLiteral), '')

  const good = { rects: 1, whiteSpace: 'nowrap', flexShrink: '0', clientHeight: 16, lineHeight: 16, scrollWidth: 48, clientWidth: 48, overflow: 'visible' }
  const wrapped = Object.assign({}, good, { rects: 2, clientHeight: 32 })
  const splittable = Object.assign({}, good, { whiteSpace: 'normal', scrollWidth: 72, clientWidth: 48 })
  ok('SELF 字段双行替身必红', fieldOk(wrapped, false) === false, '')
  ok('SELF 真实失败模式：nowrap 下可断行替身必红', fieldOk(splittable, false) === false, '')
  ok('SELF 合法原子字段通过', fieldOk(good, false) === true, '')
}

function teeth() {
  const c = sourceContract()
  ok('TEETH 源码 atom 常量存在且有牙', hasTokens(c.atom, 'shrink-0 whitespace-nowrap'), c.atom)
  ok('TEETH 源码 channel 常量存在且有牙', hasTokens(c.channel, 'min-w-0 truncate'), c.channel)
  ok('TEETH 源码 meta 块自包含且不被钳制',
    hasTokens(c.line, 'w-fit flex-nowrap') && !c.line.includes('max-w-full'), c.line)
  const mutated = { rects: 1, whiteSpace: 'nowrap', flexShrink: '0', clientHeight: 32, lineHeight: 16, scrollWidth: 48, clientWidth: 48, overflow: 'visible' }
  ok('TEETH 字段内部断行变异必红', fieldOk(mutated, false) === false, '')
}

async function loadDeps(page) {
  return page.evaluate(async () => {
    async function first(specs) {
      let last = ''
      for (const s of specs) {
        try { return await import(s) } catch (e) { last = String(e) }
      }
      throw new Error('no dep candidate: ' + last)
    }
    const React = await first(['/node_modules/.vite/deps/react.js', '/@id/react'])
    const ReactDOM = await first([
      '/node_modules/.vite/deps/react-dom_client.js',
      '/node_modules/.vite/deps/react-dom.js',
      '/@id/react-dom/client',
    ])
    return {
      createElement: (React.default || React).createElement,
      createRoot: (ReactDOM.default || ReactDOM).createRoot,
    }
  })
}

async function live() {
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const c = sourceContract()
  // 本判据只用 Vite 页面里的真实 React 组件，不读任何 TG 数据；
  // 不走 _lib_endpoints.resolve()，避免无关 TG 探活失败挡住 DOM 几何验收。
  const app = String(process.env.APP_URL || process.env.ORIG_APP_API || 'http://127.0.0.1:5180').replace(/\/+$/, '')
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(app + '/', { waitUntil: 'domcontentloaded', settleMs: 1000, timeout: 90000, attempts: 3 })
    await loadDeps(page)

    const data = await page.evaluate(async ({ contract }) => {
      async function first(specs) {
        let last = ''
        for (const s of specs) {
          try { return await import(s) } catch (e) { last = String(e) }
        }
        throw new Error('no module candidate: ' + last)
      }
      const React = await first(['/node_modules/.vite/deps/react.js', '/@id/react'])
      const ReactDOM = await first([
        '/node_modules/.vite/deps/react-dom_client.js',
        '/node_modules/.vite/deps/react-dom.js',
        '/@id/react-dom/client',
      ])
      const R = React.default || React
      const RD = ReactDOM.default || ReactDOM
      const cardMod = await import('/src/components/tg/TgCard.tsx')
      const mediaMod = await import('/src/components/tg/TgMediaCard.tsx')
      const TgMetaLine = cardMod.TgMetaLine
      const cardMetaFields = mediaMod.cardMetaFields
      if (typeof TgMetaLine !== 'function' || typeof cardMetaFields !== 'function') {
        throw new Error('真实组件导出缺失：TgMetaLine/cardMetaFields')
      }
      const e = R.createElement
      const dict = {
        'tg.downloaded': '已缓存',
        'media.kindVideo': '视频',
      }
      const t = (k) => dict[k] || k
      const view = {
        channelId: -100123456,
        messageId: 456789,
        type: 'video',
        title: 'A短剧',
        channelTitle: '一个非常非常非常长的频道名称用于触发截断',
        size: 239 * 1024 * 1024,
        duration: 271,
        date: Date.parse('2026-12-17T08:56:00Z'),
        downloaded: true,
      }
      const fields = cardMetaFields(view, {
        t,
        status: e('span', { className: 'text-success' }, '已缓存'),
      })
      const out = { widths: {}, contract }
      for (const width of [900, 375, 320, 190]) {
        const host = document.createElement('div')
        host.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;width:' + width + 'px;background:#fff'
        document.body.appendChild(host)
        const root = RD.createRoot(host)
        await new Promise((resolve) => {
          root.render(e(TgMetaLine, { fields }))
          setTimeout(resolve, 80)
        })
        const p = host.querySelector('[data-testid="tg-meta-line"]') || host.querySelector('p')
        if (!p) {
          out.widths[width] = { error: 'meta element missing' }
          root.unmount()
          host.remove()
          continue
        }
        const pr = p.getBoundingClientRect()
        const pcs = getComputedStyle(p)
        const fieldNodes = [...p.children]
        const rows = fieldNodes.map((el) => {
          const cs = getComputedStyle(el)
          const r = el.getBoundingClientRect()
          return {
            text: (el.textContent || '').trim(),
            cls: el.className,
            left: +r.left.toFixed(1),
            rects: el.getClientRects().length,
            whiteSpace: cs.whiteSpace,
            flexShrink: cs.flexShrink,
            overflow: cs.overflow,
            clientHeight: el.clientHeight,
            lineHeight: parseFloat(cs.lineHeight) || 0,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            top: +r.top.toFixed(1),
            right: +r.right.toFixed(1),
          }
        })
        out.widths[width] = {
          pClass: p.className,
          pCss: { width: pcs.width, maxWidth: pcs.maxWidth, display: pcs.display, flexWrap: pcs.flexWrap },
          pLeft: +pr.left.toFixed(1),
          pWidth: +pr.width.toFixed(1),
          pHeight: +pr.height.toFixed(1),
          pRight: +pr.right.toFixed(1),
          fields: rows,
          lastIsStatus: rows.length > 0 && rows[rows.length - 1].text.includes('已缓存'),
        }
        root.unmount()
        host.remove()
      }
      out.loaded = true
      return out
    }, { contract: c })

    ok('L0 真实组件模块加载', data.loaded === true, data.error || '')
    if (process.env.BUG1388_DEBUG) console.log(JSON.stringify(data.widths, null, 2))
    if (!data.loaded) return
    const widths = [900, 375, 320, 190]
    for (const w of widths) {
      ok(`L1-${w} meta 块 class 与源码常量逐字一致`,
        data.widths[w] && data.widths[w].pClass === c.line,
        data.widths[w] && data.widths[w].pClass)
    }
    const baseline = data.widths[900]
    ok('L2 字段集合存在', baseline.fields && baseline.fields.length >= 5, JSON.stringify(baseline && baseline.fields && baseline.fields.map((f) => f.text)))
    if (!baseline.fields) return

    const channelText = '一个非常非常非常长的频道名称用于触发截断'
    for (const w of widths) {
      const m = data.widths[w]
      if (!m || !m.fields) { ok(`L3-${w} 宽度样本可用`, false, JSON.stringify(m)); continue }
      const tops = m.fields.map((f) => f.top)
      const topSpread = Math.max(...tops) - Math.min(...tops)
      ok(`L3-${w} 所有字段 top 差 <2px`, topSpread < 2, 'spread=' + topSpread)
      ok(`L4-${w} meta 块高恒定且 <=24px`,
        Math.abs(m.pHeight - baseline.pHeight) < 2 && m.pHeight <= 24,
        'height=' + m.pHeight + ' baseline=' + baseline.pHeight)
      ok(`L5-${w} status 恒为末位`, m.lastIsStatus === true, JSON.stringify(m.fields.map((f) => f.text)))
      ok(`L6-${w} status 贴块尾 Δ<=1px`,
        Math.abs(m.pRight - m.fields[m.fields.length - 1].right) <= 1,
        'p=' + JSON.stringify({ left: m.pLeft, right: m.pRight, width: m.pWidth, css: m.pCss }) +
          ' status=' + JSON.stringify(m.fields[m.fields.length - 1]))
      ok(`L7-${w} 字段文本集合不随宽度漂移`,
        JSON.stringify(m.fields.map((f) => f.text)) === JSON.stringify(baseline.fields.map((f) => f.text)),
        JSON.stringify(m.fields.map((f) => f.text)))

      for (const f of m.fields) {
        const isChannel = f.text === channelText
        ok(`L8-${w} ${f.text} 单行/nowrap/收缩契约`,
          fieldOk(f, isChannel) === true,
          JSON.stringify(f))
        ok(`L9-${w} ${f.text} DOM class 与源码槽一致`,
          hasTokens(f.cls, isChannel ? c.channel : c.atom),
          'cls=' + f.cls)
      }
    }
    const narrow = data.widths[190]
    const nf = narrow.fields || []
    const ch = nf.find((f) => f.text === channelText)
    ok('L10-190 窄容器 channel 真截断', !!ch && ch.scrollWidth > ch.clientWidth + 1, JSON.stringify(ch))
    ok('L11-190 体积字段仍是完整单行文本', nf.some((f) => f.text === '239 MB'),
      JSON.stringify(nf.map((f) => f.text)))
    ok('L12-190 日期字段仍是完整单行文本',
      nf.some((f) => /^\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}$/.test(f.text)),
      JSON.stringify(nf.map((f) => f.text)))
  } finally {
    await browser.close()
  }
}

async function main() {
  const arg = process.argv[2]
  if (arg === '--self-test') selfTest()
  else if (arg === '--teeth') teeth()
  else if (arg === '--live') await live()
  else selfTest()
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
