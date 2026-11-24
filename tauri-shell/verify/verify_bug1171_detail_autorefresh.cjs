#!/usr/bin/env node
'use strict'
/**
 * BUG-1171 验收：写成功后，已打开的剧集详情视图必须靠 media-changed 自动重取，
 * 不依赖用户手动切走再点回来。
 *
 * 与 BUG-1169 恒绿验收的区别（关键）：
 *  - 1169 用 mock fetch + 虚构剧 900，且最后靠「点卡片重新打开」才看到 EP7，
 *    恰好走唯一能刷新的那条路，真实用户路径一次没测。
 *  - 本脚本打真栈 19786 + 真实剧 1124「有五个姐姐的我」，用真实 REST PATCH
 *    改 favorite（可逆：末尾还原为原值），通过前端真实广播 notifyMediaChanged
 *    触发 media-changed，断言「详情不切走、不重开，data-fav 自动跟随」。
 *
 * 判据：
 *  A 静态：TgFilterPanel 写后广播；MediaLibraryPanel 详情视图订阅 media-changed
 *          并重取 setDetail；反向突变删订阅后静态门必须判红。
 *  B 真机：真栈打开剧 1124 → 详情 data-fav=原值 → 真 REST PATCH 翻转 favorite
 *          → 真广播 media-changed → 不切走/不重开，data-fav 自动翻转 + 详情端点被
 *          再次 GET；末尾 PATCH 还原，真库归零。
 *  T 反向突变：删掉详情订阅 effect，B 的自动刷新必须不发生（用源码突变 + 静态门
 *          证明判据有牙）。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const UI = process.env.BUG1171_UI || 'http://127.0.0.1:5180/'
const SERIES_ID = 1124
const PANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')
const LIB = path.join(ROOT, 'src/components/MediaLibraryPanel.tsx')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function staticGate() {
  console.log('\n[A 静态门：写后广播 + 详情订阅]')
  const panel = fs.readFileSync(PANEL, 'utf8')
  const lib = fs.readFileSync(LIB, 'utf8')
  ok('A1 TgFilterPanel 写后调 notifyMediaChanged（前端自身写路径广播）',
    /notifyMediaChanged\(\)/.test(panel) && /import \{ notifyMediaChanged \} from '\.\.\/api\/daemon'/.test(panel))
  ok('A2 广播在 invalidateCache 之后（先失效后分发）',
    /invalidateCache\(cacheKey\.mediaListPrefix\(\)\)[\s\S]{0,400}notifyMediaChanged\(\)/.test(panel))
  ok('A3 MediaLibraryPanel 详情视图订阅 media-changed',
    /view !== 'seriesDetail' \|\| activeSeriesId == null.*?return[\s\S]{0,400}subscribeEvents/.test(lib)
    && /event !== 'media-changed'/.test(lib))
  // 订阅块单独切出，避免 openSeries 里的同形 loadSeriesDetail+setDetail 干扰判据。
  const subscribeBlock = lib.slice(
    lib.indexOf("if (view !== 'seriesDetail'"), lib.indexOf('// 剧集列表跟随标签筛选'))
  ok('A4 订阅块收到后重取当前剧并 setDetail（不是只清缓存）',
    /loadSeriesDetail\(id\)[\s\S]{0,200}setDetail\(d\)/.test(subscribeBlock))
  ok('A5 订阅随 activeSeriesId/view 变化重建（闭包不陈旧）',
    /\}, \[view, activeSeriesId\]\)/.test(lib))
  // T：删掉详情订阅块的核心重取，A4 必须判红。
  const brokenBlock = subscribeBlock.replace('loadSeriesDetail(id)', 'Promise.resolve(null as never)')
  ok('T1 反向突变「删详情重取」被 A4 判红',
    brokenBlock !== subscribeBlock && !/loadSeriesDetail\(id\)[\s\S]{0,200}setDetail\(d\)/.test(brokenBlock))
}

async function uiGate() {
  console.log('\n[B 真机门：真栈 19786 + 真实剧 1124，写后详情自动刷新]')
  let b, p, originalFav = null
  try {
    b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1280, height: 900 } })
    p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: true, settleMs: 900 })

    // 探针：统计真实剧详情 GET 次数（不改响应，纯透传 native fetch）。
    await p.evaluate(() => {
      window.__detailGets = 0
      const native = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url
        if (/api\/media\/series\/1124(?:\?|$)/.test(url) && (!init || !init.method || init.method === 'GET')) {
          window.__detailGets += 1
        }
        return native(input, init)
      }
    })

    // 打开真实剧集域 → 点真实剧 1124 卡片 → 详情在场。
    await p.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await new Promise((r) => setTimeout(r, 1200))
    const hasCard = await p.evaluate((id) => Boolean(
      document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)), SERIES_ID)
    ok('B0 真栈剧集墙含真实剧 1124（非 mock）', hasCard, `seriesId=${SERIES_ID}`)
    if (!hasCard) return
    await p.evaluate((id) => document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)?.click(), SERIES_ID)
    await p.waitForFunction(() => Boolean(document.querySelector('[data-testid="series-fav-toggle"]')),
      { timeout: 20000, intervalMs: 200 })

    const before = await p.evaluate(() => ({
      fav: document.querySelector('[data-testid="series-fav-toggle"]')?.getAttribute('data-fav'),
      gets: window.__detailGets,
      title: document.querySelector('h3')?.textContent || '',
    }))
    originalFav = before.fav
    ok('B1 真栈详情在场，读到真实收藏态', before.fav === '0' || before.fav === '1', JSON.stringify(before))

    // 真栈写路径：页面内调用真实 patchSeries（自带 daemon 基址 + 真 REST PATCH
    // + invalidateCache + notifyMediaChanged）。不点前端星标按钮 ⇒ 无乐观更新干扰，
    // data-fav 若变化只能来自详情订阅收到 media-changed 后重取真栈。
    const targetFav = before.fav === '1' ? 0 : 1
    const patched = await p.evaluate(async ({ id, fav }) => {
      try {
        const m = await import('/src/api/media.ts')
        await m.patchSeries(id, { favorite: fav === 1 })
        return { status: 200, body: 'patchSeries ok' }
      } catch (e) { return { status: 0, body: String(e) } }
    }, { id: SERIES_ID, fav: targetFav })
    ok('B2 真栈 patchSeries 写 favorite 成功', patched.status === 200, `HTTP ${patched.status} ${String(patched.body).slice(0, 80)}`)

    // 关键：不切走、不点卡片、不重开详情，等详情 state 自动跟随。
    let after
    try {
      await p.waitForFunction((want) =>
        document.querySelector('[data-testid="series-fav-toggle"]')?.getAttribute('data-fav') === want,
        { timeout: 12000, intervalMs: 150, args: [String(targetFav)] })
      after = await p.evaluate(() => ({
        fav: document.querySelector('[data-testid="series-fav-toggle"]')?.getAttribute('data-fav'),
        gets: window.__detailGets,
      }))
    } catch (e) {
      after = await p.evaluate(() => ({
        fav: document.querySelector('[data-testid="series-fav-toggle"]')?.getAttribute('data-fav'),
        gets: window.__detailGets,
      }))
      console.log('  DIAG wait auto-refresh timeout', String(e).slice(0, 120))
    }
    ok('B3 详情不切走/不重开，data-fav 自动跟随真栈新值',
      after.fav === String(targetFav), `before=${before.fav} target=${targetFav} after=${after.fav}`)
    ok('B4 详情端点被真实重取（不是本地 state 假变）',
      after.gets > before.gets, `gets ${before.gets} -> ${after.gets}`)

    const SHOTS = path.join(ROOT, 'verify_shots', 'bug1171-detail-autorefresh')
    fs.mkdirSync(SHOTS, { recursive: true })
    await p.screenshot(path.join(SHOTS, 'detail-autorefresh.png'))
    ok('B5 真机截图落盘', true, SHOTS)
  } catch (e) {
    try { console.log('  DIAG pageErrors=', JSON.stringify(p.pageErrors().slice(-5))) } catch {}
    ok('B 真机链路', false, String(e))
  } finally {
    // 真库归零：把 favorite 还原为打开时的原值（真栈 patchSeries）。
    if (p && originalFav !== null) {
      try {
        await p.evaluate(async ({ id, fav }) => {
          const m = await import('/src/api/media.ts')
          await m.patchSeries(id, { favorite: fav === 1 })
        }, { id: SERIES_ID, fav: Number(originalFav) })
        console.log(`  CLEANUP favorite restored to ${originalFav}`)
      } catch (e) { console.log('  CLEANUP WARN', String(e)) }
    }
    if (b) await b.close()
  }
}

staticGate()
uiGate().finally(() => {
  console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
})
