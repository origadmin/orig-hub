#!/usr/bin/env node
/**
 * 归零验收：用户 2026-11-09 点名的前两项（跳过区间 / 拆出为新集）。
 *
 * 「完全没有修复」的机制性根因是交付链断裂：源码里有实现，用户 dev/bin 加载的
 * 却是 11-07 的旧二进制。本探针在**归位后的真实运行栈**上同时取三类证据：
 *   ① 静态契约（实现链在源码里闭合，不靠档内自称）
 *   ② 真实 HTTP 状态码 + 响应体（只读，不动用户数据）
 *   ③ 真实 CDP 渲染（集编辑面板里的跳过区间编辑器 / 备用源上的拆集按钮）
 *
 * 用法：node tauri-shell/verify/verify_zero_named_features.cjs
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const cdp = require('./lib/cdp.cjs')

const OUT = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-zero-named-features')
const APP = process.env.ORIG_APP_URL || 'http://127.0.0.1:5180/'
const ROOT = path.resolve(__dirname, '..', '..')
const SRC = (p) => fs.readFileSync(path.join(ROOT, 'tauri-shell', 'src', p), 'utf8')

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  console.log(`[zero] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
async function poll(page, fn, timeout = 15000, interval = 250) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await page.evaluate(fn)
    if (v) return v
    await delay(interval)
  }
  return null
}
async function click(page, tid) {
  return page.evaluate((t) => {
    const el = document.querySelector(`[data-testid="${t}"]`)
    if (!el) return false
    el.click()
    return true
  }, tid)
}

async function main() {
  if (path.resolve(OUT).toLowerCase().includes(path.resolve(ROOT).toLowerCase())) {
    console.error('[zero] 证据不得写入仓库')
    process.exit(2)
  }
  fs.mkdirSync(OUT, { recursive: true })
  const evidence = { ts: new Date().toISOString(), http: {} }

  // ① 静态契约
  const edit = SRC('components/media/EpisodeEditPanel.tsx')
  const player = SRC('components/media/VideoPlayer.tsx')
  const detail = SRC('components/media/SeriesDetail.tsx')
  const api = SRC('api/media.ts')
  check('A1 跳过区间编辑器挂在单集编辑面板',
    /import\s*\{[^}]*SkipSegmentEditor/.test(edit) && /<SkipSegmentEditor/.test(edit))
  check('A2 播放器执行补集时间轴（唯一真源）',
    /computePlayedSegments/.test(api) && /computePlayedSegments/.test(player))
  check('A3 写路径写穿到 skipSegments 字段',
    /skipSegments/.test(edit) && /patchEpisode/.test(edit))
  check('B1 拆出为新集已删除（源码不再有 detach→append 串联）',
    !( /detachEpisodeSource\(epId, itemId\)/.test(detail)
      && /appendEpisodes\(detail\.id/.test(detail)
      && detail.indexOf('detachEpisodeSource(epId, itemId)') < detail.indexOf('appendEpisodes(detail.id')) )
  check('B2 拆集按钮 testid 已从源码移除',
    !/data-testid="episode-source-extract"/.test(detail)
    && !/media\.episode\.extractSource/.test(detail))

  // ② 真实 HTTP（只读）
  const cfg = await fetch('http://127.0.0.1:19786/api/config')
  const cfgBody = await cfg.json().catch(() => ({}))
  evidence.http.config = { status: cfg.status, tg_port: cfgBody.tg_port }
  check('H1 daemon /api/config 真实 200', cfg.status === 200, `status=${cfg.status}`)
  const series = await fetch('http://127.0.0.1:19786/api/media/series?limit=1')
  const sBody = await series.json().catch(() => ({}))
  evidence.http.series = { status: series.status, count: (sBody.items || []).length }
  check('H2 媒体库剧集端点真实 200 且有数据',
    series.status === 200 && (sBody.items || []).length > 0,
    `status=${series.status} count=${(sBody.items || []).length}`)

  // ③ 真实 CDP 渲染
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
    await poll(page, () => !!document.querySelector('[data-testid="nav-series"]'), 30000)
    await click(page, 'nav-series')
    const cards = await poll(page, () => document.querySelectorAll('[data-testid="series-card"]').length, 20000)
    if (!cards) throw new Error('no series-card（数据前提不成立）')
    // B3 先做：必须先把「备用来源行真的渲染了」钉死，否则「extract 按钮数 = 0」
    // 只是「没渲染到」，是恒绿断言。装回 0cbc646f 旧实现时本组断言必红。
    // 夹具从引擎只读取一个含多源集的剧集，按 id 打开（标题可重复，禁按标题点卡片）。
    const engine = 'http://127.0.0.1:19786'
    const listBody = await fetch(`${engine}/api/media/series?limit=200`)
      .then((r) => r.json()).catch(() => ({}))
    const items = Array.isArray(listBody) ? listBody : listBody.items || []
    let fixture = null
    for (const s of items) {
      const d = await fetch(`${engine}/api/media/series/${s.id}`)
        .then((r) => r.json()).catch(() => null)
      if (d && (d.episodes || []).some((e) => (e.sources || []).length > 1)) {
        fixture = { id: s.id, title: s.title || '' }
        break
      }
    }
    check('B3 多源剧集夹具存在', !!fixture, fixture ? `id=${fixture.id} "${fixture.title}"` : 'none')
    if (!fixture) throw new Error('no multi-source series: B3 cannot be verified')
    const opened = await page.evaluate((sid) => {
      const hook = window.__origPanel
      if (!hook || typeof hook.openSeries !== 'function') return false
      hook.openSeries(sid)
      return true
    }, fixture.id)
    check('B3 按 id 打开剧集详情', opened === true, `opened=${opened}`)
    const picks = await poll(page, () => document.querySelectorAll('[data-testid="episode-pick"]').length, 20000)
    check('B3 集选择器已渲染', picks > 0, `picks=${picks}`)
    let multiIdx = -1
    for (let i = 0; i < (picks || 0); i += 1) {
      const hit = await page.evaluate((n) => {
        const els = document.querySelectorAll('[data-testid="episode-pick"]')
        if (!els[n]) return false
        els[n].click()
        return true
      }, i)
      if (!hit) break
      await delay(400)
      const n = await page.evaluate(() =>
        document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length)
      if (n > 0) { multiIdx = i; break }
    }
    check('B3 聚焦到含备用来源的集', multiIdx >= 0, `index=${multiIdx}/${picks}`)
    if (multiIdx < 0) throw new Error('no episode with extra sources: B3 prerequisite failed')
    check('B3 展开备用来源行', await click(page, 'episode-source-alt-toggle'))
    await delay(500)
    const move = await poll(page, () =>
      document.querySelectorAll('[data-testid="episode-source-move"]').length, 10000)
    check('B3 备用来源行前置成立（「移到…」可见）', move > 0, `move=${move}`)
    const extract = await page.evaluate(() =>
      document.querySelectorAll('[data-testid="episode-source-extract"]').length)
    check('B3 备用源行已移除「拆出为新集」按钮', move > 0 && extract === 0, `buttons=${extract}`)
    await page.screenshot(path.join(OUT, 'zero-extract-source-removed.png'))
    evidence.http.extractButtons = extract

    // A4 集编辑面板（跳过区间编辑器）
    await click(page, 'episode-edit')
    const editor = await poll(page, () => !!document.querySelector('[data-testid="skip-segment-editor"]'), 15000)
    check('A4 集编辑面板真实渲染跳过区间编辑器', !!editor,
      editor ? 'skip-segment-editor=1' : '未挂载')
    await page.screenshot(path.join(OUT, 'zero-skip-segment-editor.png'))
    evidence.http.skipEditorMounted = !!editor
  } finally {
    await browser.close()
  }

  const verdict = checks.every((c) => c.pass) ? 'PASS' : 'FAIL'
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ ...evidence, checks, verdict }, null, 2))
  console.log('[zero] verdict =', verdict, '| evidence ->', OUT)
  process.exitCode = verdict === 'PASS' ? 0 : 1
}
main().catch((e) => { console.error('[zero] ERROR', e.message); process.exit(1) })
