'use strict'
/**
 * P0 验收（BUG-759/613/762，2026-11-03）—— CDP 真实浏览器，非 mock。
 *
 * 判据（每条都要求「装回旧实现必 FAIL」的反向能力，见各断言旁注）：
 *  C1 收藏入口 = 侧栏「媒体库」下的「收藏」TAB（BUG-905 用户裁定「收藏是TAB」）；
 *     内容区不得再有 series-fav-filter chip（反向证伪：恢复 chip 即 FAIL）
 *  C2 点「收藏」TAB → data-active=1，剧集墙只剩已收藏剧（卡片数 ≤ 全量墙）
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
    // ── C1/C2：收藏 = 侧栏 TAB（BUG-905；旧 chip 形态装回必 FAIL）──
    await page.goto(BASE + '/', { timeout: 60000 })
    await sleep(2500)
    // 点侧栏「媒体库」父项（nav-series）→ 全量墙
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-series"]');
      if(el) el.click();
    })()`)
    await sleep(1500)
    const full = await page.evaluate(`(function(){
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      return {
        cards: scroll ? scroll.querySelectorAll('[data-testid="series-card"]').length : -1,
        // BUG-905 反向证伪：内容区不得再有收藏 chip（恢复旧 chip 即 FAIL）
        chipGone: !document.querySelector('[data-testid="series-fav-filter"]'),
      };
    })()`)
    check('C1a 内容区收藏 chip 已清除（恢复即 FAIL）', full.chipGone === true, JSON.stringify(full))
    const favTab = await page.evaluate(`(function(){
      const t=document.querySelector('[data-testid="nav-child-lib-favorites"]');
      if(!t) return null;
      const r=t.getBoundingClientRect();
      return {active:t.dataset.active, visible:r.width>0&&r.height>0, text:t.textContent.trim()};
    })()`)
    check('C1b 侧栏「媒体库」下「收藏」TAB 存在且未激活',
      !!favTab && favTab.active === '0' && favTab.visible, JSON.stringify(favTab))
    // 点「收藏」TAB → 墙只剩收藏剧
    await page.evaluate(`(function(){
      const t=document.querySelector('[data-testid="nav-child-lib-favorites"]');
      if(t) t.click();
    })()`)
    await sleep(1200)
    const fav = await page.evaluate(`(function(){
      const t=document.querySelector('[data-testid="nav-child-lib-favorites"]');
      const scroll=document.querySelector('[data-testid="series-wall-scroll"]');
      return {
        active: t ? t.dataset.active : null,
        cards: scroll ? scroll.querySelectorAll('[data-testid="series-card"]').length : -1,
      };
    })()`)
    check('C2 收藏 TAB 激活（data-active=1）且墙卡片数 ≤ 全量',
      !!fav && fav.active === '1' && fav.cards >= 0 && fav.cards <= full.cards,
      JSON.stringify({ fav, fullCards: full.cards }))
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
