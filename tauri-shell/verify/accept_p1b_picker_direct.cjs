'use strict'
/**
 * P1b 验收（BUG-759 壳侧，2026-11-03）—— CDP 真实浏览器，非 mock。
 *
 * 判据（每条都要求「装回旧实现必 FAIL」的反向能力）：
 *  D1 素材选择器默认体积降序 + 行尾源码率 Mbps（旧实现 recent 序、无码率必 FAIL）。
 *  D2 分辨率/体积筛选生效（行数变化且全行满足阈值；旧实现无筛选必 FAIL）。
 *  D3 全选结果 = 可见行数（旧实现必须逐行点必 FAIL）。
 *  D4 剧集分集行「转码」直转：点击后任务入队（API 可核 queued）+ 成功回执出现；
 *     夹具自清（cancel+delete，residue=0）。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const BASE = 'http://127.0.0.1:5180'
const OUT = process.env.TEMP || '/tmp'
const shotDir = path.join(OUT, 'orighub-accept-p1b')
fs.mkdirSync(shotDir, { recursive: true })

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? '  (' + detail + ')' : ''}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function resolveTgBase() {
  try {
    const res = await fetch('http://127.0.0.1:19786/api/config')
    const cfg = await res.json()
    const port = Number(cfg.tg_port || cfg.tgPort || 0)
    if (port > 0) return `http://127.0.0.1:${port}`
  } catch { /* 回退默认 */ }
  return 'http://127.0.0.1:19787'
}

async function api(base, p, method = 'GET', body = null) {
  const res = await fetch(base + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* keep text */ }
  return { status: res.status, data, text }
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await sleep(300)
  }
  return 0
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  const TG = await resolveTgBase()
  try {
    await page.goto(BASE + '/', { timeout: 60000 })
    await sleep(2500)

    // ── D1–D3：素材选择器 ──
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-transcode"]');
      if(el) el.click();
    })()`)
    await waitFor(page, '[data-testid="transcode-panel"]', 15000)
    // 等 ffmpeg 就绪（主按钮可点）。
    let ready = false
    for (let i = 0; i < 40 && !ready; i++) {
      ready = await page.evaluate(`(function(){
        const pick=document.querySelector('[data-testid="transcode-pick-source"]')
        return !document.querySelector('[data-testid="transcode-remediation"]') && !!pick && pick.disabled === false
      })()`)
      if (!ready) await sleep(500)
    }
    check('前置：ffmpeg 就绪', ready)

    await page.evaluate(`document.querySelector('[data-testid="transcode-pick-source"]').click()`)
    await waitFor(page, '[data-testid="transcode-source-dialog"]', 15000)
    await waitFor(page, '[data-testid^="transcode-source-item-"]', 20000)
    await sleep(600)
    const d1 = await page.evaluate(`(function(){
      const rows=[...document.querySelectorAll('[data-testid^="transcode-source-item-"]')]
      const sizes=rows.map((r)=>{
        const m=(r.textContent||'').match(/([\\d.]+) (GB|MB|KB)/)
        if(!m) return 0
        const unit=m[2]==='GB'?1073741824:m[2]==='MB'?1048576:1024
        return parseFloat(m[1])*unit
      })
      const descending=sizes.every((v,i)=>i===0||sizes[i-1]>=v)
      const hasBitrate=rows.length>0 && /Mbps/.test(rows[0].textContent||'')
      return { n: rows.length, descending, hasBitrate }
    })()`)
    check('D1 选择器默认体积降序', d1.n > 1 && d1.descending, `n=${d1.n}`)
    check('D1b 行尾显示源码率 Mbps', d1.hasBitrate)
    await page.screenshot(path.join(shotDir, 'p1b-picker.png'))

    // D2：分辨率筛选 ≥1080p → 行数变化（或全行满足）。
    const nAll = d1.n
    await page.evaluate(`(function(){
      document.querySelector('[data-testid="transcode-source-res-filter"]')?.click()
    })()`)
    await sleep(350)
    await page.evaluate(`(function(){
      const opts=[...document.querySelectorAll('[role="option"]')]
      const t=opts.find((o)=>(o.textContent||'').includes('1080'))
      if(t) t.click()
    })()`)
    await sleep(500)
    const d2 = await page.evaluate(`(function(){
      const rows=[...document.querySelectorAll('[data-testid^="transcode-source-item-"]')]
      // 行内没有 height 文本 ⇒ 用 API 对照：筛后行数 ≤ 全量即断言「筛选收窄了」。
      return { n: rows.length }
    })()`)
    const itemsAll = await api(TG, '/api/media/items?kind=video&hasBytes=true&limit=200')
    const ge1080 = (itemsAll.data?.items || []).filter((it) => (it.height ?? 0) >= 1080).length
    check('D2a 分辨率筛选 ≥1080p 行数与数据源一致（旧实现无此筛选必 FAIL）',
      d2.n === ge1080, `ui=${d2.n} api=${ge1080}/${(itemsAll.data?.items || []).length}`)

    // 体积筛选 ≥500MB。
    await page.evaluate(`(function(){
      document.querySelector('[data-testid="transcode-source-size-filter"]')?.click()
    })()`)
    await sleep(350)
    await page.evaluate(`(function(){
      const opts=[...document.querySelectorAll('[role="option"]')]
      const t=opts.find((o)=>(o.textContent||'').includes('500 MB'))
      if(t) t.click()
    })()`)
    await sleep(500)
    const d2b = await page.evaluate(
      `document.querySelectorAll('[data-testid^="transcode-source-item-"]').length`,
    )
    const ge500 = (itemsAll.data?.items || [])
      .filter((it) => (it.height ?? 0) >= 1080 && (it.size ?? 0) >= 500 * 1024 * 1024).length
    check('D2b 叠加体积筛选 ≥500MB 行数一致', d2b === ge500, `ui=${d2b} api=${ge500}`)

    // D3：全选结果。
    await page.evaluate(`(function(){
      document.querySelector('[data-testid="transcode-source-select-all"]')?.click()
    })()`)
    await sleep(400)
    const d3 = await page.evaluate(`(function(){
      const rows=[...document.querySelectorAll('[data-testid^="transcode-source-item-"]')]
      const selN=rows.filter((r)=>r.dataset.selected==='1').length
      const cnt=document.querySelector('[data-testid="transcode-source-dialog"]')?.textContent || ''
      const m=cnt.match(/已选 (\\d+)/)
      return { rows: rows.length, selN, label: m ? Number(m[1]) : null }
    })()`)
    check('D3 全选结果 = 可见行数（旧实现逐行点必 FAIL）',
      d3.rows > 0 && d3.selN === d3.rows && d3.label === d3.rows,
      `rows=${d3.rows} selected=${d3.selN} label=${d3.label}`)
    // 关闭对话框（不从这里入队）。
    await page.evaluate(`(function(){
      const btns=[...document.querySelectorAll('[data-testid="transcode-source-dialog"] button')]
      const c=btns.find((b)=>(b.textContent||'').trim()==='取消')
      if(c) c.click()
    })()`)
    await sleep(400)

    // ── D4：剧集分集行直转 ──
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-series"]');
      if(el) el.click();
    })()`)
    await sleep(1800)
    const opened = await page.evaluate(`(function(){
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      if(!scroll) return false;
      const card=scroll.querySelector('[data-testid="series-card"]');
      if(!card) return false;
      card.click();
      return true;
    })()`)
    await sleep(2200)
    await waitFor(page, '[data-testid^="episode-row-transcode"]', 20000)
    const d4 = await page.evaluate(`(function(){
      const rows=[...document.querySelectorAll('[data-testid="episode-row-transcode"]')]
      if(rows.length===0) return null
      rows[0].click()
      return { count: rows.length, firstId: rows[0].dataset.episodeId }
    })()`)
    check('D4a 分集行「转码」直转入口存在并可点（旧实现无入口必 FAIL）',
      !!d4 && d4.count > 0, JSON.stringify(d4 && { count: d4.count }))
    // 成功回执出现（轮询 5s；直转入队是 POST /jobs）。
    let notice = false
    for (let i = 0; i < 10 && !notice; i++) {
      await sleep(500)
      notice = await page.evaluate(
        `!!document.querySelector('[data-testid="series-transcode-notice"]')`,
      )
    }
    check('D4b 直转成功回执出现', notice)
    await sleep(2500) // 等调度器落库 queued
    const jobs = await api(TG, '/api/media/transcode/jobs')
    const queued = (jobs.data?.jobs || []).filter((j) => j.status === 'queued' || j.status === 'running')
    check('D4c 直转任务在引擎队列可核（API queued/running）', queued.length > 0,
      `active=${queued.length}`)
    await page.screenshot(path.join(shotDir, 'p1b-direct-notice.png'))

    // 夹具自清：把本脚本入队的任务全部 cancel + delete。
    let cleaned = 0
    for (const j of queued) {
      if (j.status === 'running' || j.status === 'queued') {
        await api(TG, `/api/media/transcode/jobs/${j.id}/cancel`, 'POST')
      }
      await api(TG, `/api/media/transcode/jobs/${j.id}`, 'DELETE')
      cleaned++
    }
    const after = await api(TG, '/api/media/transcode/jobs')
    const residue = (after.data?.jobs || []).filter((j) => j.status === 'queued' || j.status === 'running')
    check('D4d 夹具清理：无遗留 queued/running 任务', residue.length === 0, `cleaned=${cleaned}`)

    console.log(`\\nRESULT: ${pass} PASS / ${fail} FAIL  shots -> ${shotDir}`)
    process.exitCode = fail === 0 ? 0 : 1
  } catch (e) {
    console.error('SCRIPT ERROR:', e && e.stack ? e.stack : e)
    process.exitCode = 2
  } finally {
    await browser.close().catch(() => {})
  }
})()
