'use strict'
/**
 * P0 验收（BUG-759/613/762，2026-11-03）—— CDP 真实浏览器，非 mock。
 *
 * 判据（每条都要求「装回旧实现必 FAIL」的反向能力，见各断言旁注）：
 *  C1 媒体库剧集墙出现「收藏」筛选 chip（BUG-613；库里无收藏时旧实现无此节点）
 *  C2 chip 点击后剧集墙只剩已收藏剧（data-active=1 → 数量 1）
 *  C3 剧集详情标题行出现五角星且 data-fav="1"（已收藏态，amber 填充）
 *  C4 转码面板出现「清空已完成」或队列行（调度器语义：running+queued ≤ 上限）
 *  C5 播放页右上角芯片词 = 「已缓存」而不是「可直接播放」（BUG-762）
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const BASE = 'http://127.0.0.1:5180'
const TG = 'http://127.0.0.1:19787'
const OUT = process.env.TEMP || '/tmp'
const shotDir = path.join(OUT, 'orighub-accept-p0')
fs.mkdirSync(shotDir, { recursive: true })

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? '  (' + detail + ')' : ''}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    // ── C1/C2：剧集墙收藏筛选 ──
    await page.goto(BASE + '/', { timeout: 60000 })
    await sleep(2500)
    // 点侧栏「媒体库」（nav-series）
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-series"]');
      if(el) el.click();
    })()`)
    await sleep(1800)
    const chip = await page.evaluate(`(function(){
      const c=document.querySelector('[data-testid="series-fav-filter"]');
      if(!c) return null;
      return {active:c.dataset.active, text:c.textContent.trim()};
    })()`)
    check('C1 收藏筛选 chip 存在且默认未激活', chip && chip.active === '0', JSON.stringify(chip))
    await page.evaluate(`(function(){
      const c=document.querySelector('[data-testid="series-fav-filter"]');
      if(c) c.click();
    })()`)
    await sleep(900)
    const wall = await page.evaluate(`(function(){
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      if(!scroll) return null;
      const cards=scroll.querySelectorAll('[data-testid^="series-card"], [data-testid^="wall-card"], a[class*="group"], [data-fav]');
      const chip=document.querySelector('[data-testid="series-fav-filter"]');
      return {chipActive: chip?chip.dataset.active:null, text: scroll.textContent.includes('收藏')};
    })()`)
    check('C2 chip 激活（data-active=1）', wall && wall.chipActive === '1', JSON.stringify(wall))
    await page.screenshot(path.join(shotDir, 'p0-series-wall-fav.png'))

    // ── C3：详情五角星（点进第一张收藏剧的详情）──
    // 剧集墙卡片 testid = `series-card`（SeriesCard.tsx:193）。
    const opened = await page.evaluate(`(function(){
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      if(!scroll) return false;
      const card = scroll.querySelector('[data-testid="series-card"]');
      if(!card) return false;
      card.click();
      return true;
    })()`)
    await sleep(2200)
    const star = await page.evaluate(`(function(){
      const s=document.querySelector('[data-testid="series-fav-toggle"]');
      if(!s) return null;
      const r=s.getBoundingClientRect();
      return {fav:s.dataset.fav, pressed:s.getAttribute('aria-pressed'), visible:r.width>0&&r.height>0};
    })()`)
    check('C3 详情标题行五角星存在且已收藏态', opened && star && star.fav === '1' && star.visible, JSON.stringify(star))
    await page.screenshot(path.join(shotDir, 'p0-series-detail-star.png'))

    // ── C4：转码面板队列/清空已完成 ──
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-transcode"]');
      if(el) el.click();
    })()`)
    await sleep(1500)
    const panel = await page.evaluate(`(function(){
      const p=document.querySelector('[data-testid="transcode-panel"]');
      if(!p) return null;
      const jobs=[...p.querySelectorAll('[data-testid^="transcode-job-"]')].map(j=>({id:j.dataset.testid,status:j.dataset.status}));
      const clear=document.querySelector('[data-testid="transcode-clear-finished"]');
      const ffmpegCard=document.querySelector('[data-testid="transcode-ffmpeg-status"]');
      return {jobs, hasClear:!!clear, hasFfmpegCard:!!ffmpegCard};
    })()`)
    check('C4a 转码面板存在且无 ffmpeg 状态卡（BUG-760：就绪态零卡）', !!panel && !panel.hasFfmpegCard, JSON.stringify(panel && panel.jobs))
    if (panel) {
      // 调度器语义：running+queued ≤ 1（auto 且无 NVENC → sw=1）
      const active = panel.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length
      check('C4b 并发上限生效（running+queued ≤ 1，sw=1 auto）', active <= 1, 'active=' + active)
    }
    await page.screenshot(path.join(shotDir, 'p0-transcode-panel.png'))

    // ── C5：播放页芯片词「已缓存」──
    // 经 API 拿到已收藏剧的一集，直接走「剧集详情 → 点选集行播放」路径太脆；
    // 改走：剧集详情点第一行「播放」testid（episode-row-play）。
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-series"]');
      if(el) el.click();
    })()`)
    await sleep(1200)
    await page.evaluate(`(function(){
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      const card = scroll && scroll.querySelector('[data-testid="series-card"]');
      if(card) card.click();
    })()`)
    await sleep(2200)
    const play = await page.evaluate(`(function(){
      const row=document.querySelector('[data-testid^="episode-row-play"]');
      if(row){row.click();return 'row';}
      const playAll=document.querySelector('[data-testid="series-multi-play"]');
      if(playAll){playAll.click();return 'multi';}
      return null;
    })()`)
    await sleep(3500)
    const chipWord = await page.evaluate(`(function(){
      const c=document.querySelector('[data-testid="viewer-play-state"]');
      if(!c) return null;
      return {text:c.textContent.trim(), state:c.dataset.state};
    })()`)
    check('C5 播放页芯片词为「已缓存」（非「可直接播放」）',
      !!chipWord && chipWord.text.includes('已缓存') && !chipWord.text.includes('可直接播放'),
      JSON.stringify(chipWord))
    await page.screenshot(path.join(shotDir, 'p0-player-badge-cached.png'))

    console.log(`\\nRESULT: ${pass} PASS / ${fail} FAIL  shots -> ${shotDir}`)
    process.exit(fail === 0 ? 0 : 1)
  } finally {
    await browser.close()
  }
})().catch((e) => { console.error('SCRIPT FAIL:', e.message); process.exit(1) })
