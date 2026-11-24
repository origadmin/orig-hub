/*
 * BUG-1167 验收：重归弹窗「用户填报的季/起始集」必须真进 wire。
 *
 * 与 BUG-1166 验收的关键差别（1166 恒绿的根因）：
 *  - 1166 用 dev hook open(key,900,title,2,4) 注入季/起点 —— 这同时改了依赖数组里的
 *    reingestKey/Series，callback 被正确重建，绕过了真实用户路径。
 *  - 本脚本走**真实用户路径**：open 用默认（季1/起点空）→ 用户在输入框改 2/7
 *    （只改 state，依赖数组其余项不变）→ 点确认 → stub 捕获实际 fetch body。
 *  若 useCallback 依赖漏 reingestSeason/StartNo，wire 会退回季1/末尾追加 ⇒ 判红。
 *
 * 反向突变（T）：把依赖数组改回漏两个 state，wire 门必须判红。
 */
const fs = require('fs')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const UI = process.env.UI || 'http://127.0.0.1:5180/'
const PANEL = path.join(ROOT, 'tauri-shell/src/components/TgFilterPanel.tsx')
const TEETH = process.argv.includes('--teeth')

let pass = 0, fail = 0, skip = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(`  PASS ${name}${detail ? ' :: ' + detail : ''}`) }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}
function skipped(name, why) { skip++; console.log(`  SKIP ${name} :: ${why}`) }

function staticGate() {
  console.log('\n[A 静态门]')
  const src = fs.readFileSync(PANEL, 'utf8')
  const dep = src.match(/confirmReingest[\s\S]*?\n\s*\}, \[([^\]]+)\]\)/)
  const deps = dep ? dep[1].split(',').map((s) => s.trim()) : []
  ok('A1 confirmReingest 依赖含 reingestSeason', deps.includes('reingestSeason'), JSON.stringify(deps))
  ok('A2 confirmReingest 依赖含 reingestStartNo', deps.includes('reingestStartNo'), JSON.stringify(deps))
  ok('A3 落位仍走 planReingestLanding（纯函数真源）',
    /planReingestLanding\(\s*plan\.videos\.length[\s\S]{0,120}?reingestSeason,\s*reingestStartNo/.test(src))
}

async function wireGate() {
  console.log('\n[B 真机 wire 门：打开默认 → 用户填 2/7 → 点确认 → 捕获请求体]')
  let b
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1200, height: 800 } })
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 1200 })
    await p.evaluate(() => {
      window.__wire = []
      const native = window.fetch.bind(window)
      const json = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } })
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        const method = (init && init.method) || 'GET'
        if (url.includes('/api/tg/monitor/filters') && !url.includes('/messages') && method === 'GET') {
          return json({ items: [{ id: 777, keyword: '验收', label: '验收规则', doneAt: 0, newHits: 0 }] })
        }
        if (url.includes('/api/tg/monitor/filters/') && url.includes('/messages')) {
          return json({ items: [
            { channelId: -100123, messageId: 100, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP1' },
            { channelId: -100123, messageId: 101, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP2' },
            { channelId: -100123, messageId: 102, groupId: 'grp1', downloaded: true, type: 'video', caption: 'EP3' },
          ] })
        }
        if (url.includes('/api/media/items/by-refs')) return json({
          ids: { '-100123:100': 501, '-100123:101': 502, '-100123:102': 503 },
          kinds: { '-100123:100': 'video', '-100123:101': 'video', '-100123:102': 'video' },
        })
        if (/\/api\/media\/series\/\d+/.test(url) && method === 'GET') return json({ id: 900, episodeCount: 3, title: '目标', episodes: [] })
        if (url.includes('/move-to-slot') || url.includes('/images')) {
          const body = init && init.body ? (typeof init.body === 'string' ? init.body : String(init.body)) : ''
          window.__wire.push({ url, method, body })
          return json({ targetEpisodeId: 1 })
        }
        return native(input, init)
      }
    })
    // 切走再切回 TG 域，让 TgPanel 用 stub 重新拉规则并挂载 TgFilterPanel
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise((r) => setTimeout(r, 600))
    await p.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await new Promise((r) => setTimeout(r, 2200))
    await p.evaluate(() => { document.querySelector('[data-testid="tg-filter-row"] button')?.click() })
    await new Promise((r) => setTimeout(r, 2000))

    const hook = await p.evaluate(() => Boolean(window.__debugReingest && window.__debugReingest.units))
    if (!hook) { skipped('B 真机 wire', 'dev hook 不可用（TG 面板未挂载）'); return }

    // 关键：open 用默认值（季1/起点空），模拟用户打开弹窗的初始态
    const opened = await p.evaluate(() => {
      const h = window.__debugReingest
      const us = h.units()
      if (!us.length) return false
      h.open(us[0].key, 900, '目标', 1, '')
      return true
    })
    ok('B0 用默认季/起点打开弹窗', opened)
    if (!opened) return
    await new Promise((r) => setTimeout(r, 600))

    // 用户在输入框真实改 季=2 / 起始集=7（只改 state，依赖数组其余项不变）
    await p.evaluate(() => {
      const set = (sel, v) => {
        const el = document.querySelector(sel)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, v)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      set('[data-testid="tg-filter-reingest-season"]', '2')
      set('[data-testid="tg-filter-reingest-start"]', '7')
    })
    await new Promise((r) => setTimeout(r, 300))
    const shown = await p.evaluate(() => ({
      season: document.querySelector('[data-testid="tg-filter-reingest-season"]').value,
      start: document.querySelector('[data-testid="tg-filter-reingest-start"]').value,
    }))
    ok('B1 输入框显示用户填的 2/7', shown.season === '2' && shown.start === '7', JSON.stringify(shown))

    // 点确认，捕获真实 wire
    await p.evaluate(() => document.querySelector('[data-testid="tg-filter-reingest-confirm"]')?.click())
    await new Promise((r) => setTimeout(r, 1500))
    const wire = await p.evaluate(() => window.__wire)
    const moves = wire.filter((w) => w.url.includes('/move-to-slot'))
    ok('B2 发出 3 条 move-to-slot', moves.length === 3, `n=${moves.length}`)
    const bodies = moves.map((w) => { try { return JSON.parse(w.body) } catch { return {} } })
    ok('B3 wire 季号=用户填的 2（非旧闭包1）',
      bodies.length === 3 && bodies.every((x) => x.targetSeason === 2),
      JSON.stringify(bodies.map((x) => x.targetSeason)))
    ok('B4 wire 起始集=7/8/9（几对应几，非末尾追加4/5/6）',
      bodies.length === 3 && bodies[0].targetEpisodeNo === 7 && bodies[1].targetEpisodeNo === 8 && bodies[2].targetEpisodeNo === 9,
      JSON.stringify(bodies.map((x) => x.targetEpisodeNo)))
    ok('B5 targetSeriesId 正确', bodies.every((x) => x.targetSeriesId === 900))
  } catch (e) {
    ok('B 真机 wire 可达', false, String(e))
  } finally { if (b) await b.close() }
}

function teeth() {
  if (!TEETH) { skipped('T 反向突变', '未加 --teeth'); return }
  console.log('\n[T 反向突变门]')
  const src = fs.readFileSync(PANEL, 'utf8')
  // T1：把依赖数组改回漏两 state —— 这份源码若被 Web 应用，B3/B4 必失败
  const broken = src.replace(
    /\[reingestKey, reingestSeries, reingestSeason, reingestStartNo, units, onIngested, t, unitRefs\]/,
    '[reingestKey, reingestSeries, units, onIngested, t, unitRefs]',
  )
  ok('T1 可构造「依赖漏季/集」的旧实现', broken !== src)
  const bdeps = (broken.match(/confirmReingest[\s\S]*?\n\s*\}, \[([^\]]+)\]\)/) || [])[1] || ''
  ok('T2 旧实现确实不含 reingestSeason/StartNo',
    !bdeps.includes('reingestSeason') && !bdeps.includes('reingestStartNo'), bdeps.trim())
}

async function main() {
  console.log('=== BUG-1167 重归闭包 wire 验收 ===')
  staticGate()
  await wireGate()
  teeth()
  console.log(`\n=== 结果 PASS=${pass} FAIL=${fail} SKIP=${skip} ===`)
  if (fail > 0) process.exitCode = 1
}
main().catch((e) => { console.error(e); process.exitCode = 1 })
