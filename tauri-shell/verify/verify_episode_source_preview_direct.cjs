#!/usr/bin/env node
'use strict'
/**
 * BUG-1395 判据：各自源 → 预览 → 直接播放，零弹窗。
 *
 * 历史：BUG-497 引入 browsePickOpen 弹窗（预览直播主版本 + 浏览/播放弹选择层）；
 * BUG-1069 把多来源选择并入「预览」，于是主版本预览在有备用源时弹「选择缓存来源」，
 * 而备用源预览、拆分预览仍直播 ⇒ 同名「预览」动作不一致。
 *
 * 用户裁定：各自源预览直接播放，没有任何弹窗需求，推翻 BUG-1069 S3。
 *
 * S1 主版本预览 onClick 直调 browseSourceItem(cur.itemId)，无 setBrowsePickOpen
 * S2 备用源预览直调 props.onPreviewSource?.(s.itemId)
 * S3 SeriesDetail 彻底移除 browsePickOpen 状态机与 episode-source-browse-picker 弹窗
 * S4 UI 入口登记与基线移除 episode-source-browse-picker / option
 * S5 单来源预览仍走同一条直播链（无 altSources 分支）
 * S6 BUG-1069 判据 S3 口径同步改为「无弹窗直播」
 * W1 父层 previewSourceItem 按 itemId 直开查看器
 * T  反向变异：把真实源码片段装回弹窗形态必红、改回直播形态必绿
 * D  真 DOM（--live）：dev 真栈点主版本预览无弹窗、查看器打开
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : '')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

const SD = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const MP = 'tauri-shell/src/components/MediaLibraryPanel.tsx'
const UI_ENTRIES = 'docs/standards/ui-entries.md'
const BASELINE = 'docs/standards/ui-entry-baseline.txt'
const BUG1069 = 'tauri-shell/verify/verify_bug1069_1071_media_detail.cjs'

const DIRECT_PREVIEW = /onClick=\{\(\) =>\s*browseSourceItem\(cur\.itemId\)\s*\}/
const POPUP_PREVIEW = /onClick=\{\(\) =>\s*altSources\.length > 0\s*\?\s*setBrowsePickOpen\(true\)\s*:\s*browseSourceItem\(cur\.itemId\)\s*\}/
const directPreview = (block) => DIRECT_PREVIEW.test(block) && !/setBrowsePickOpen/.test(block)
// BUG-1069 判据 S3 里断言写的是正则转义串，故按字面串匹配；
// 排除句是 `!/setBrowsePickOpen/`，弹窗形态标志则是 `setBrowsePickOpen(true)`。
const bug1069NoPopup = (s) => s.includes('browseSourceItem\\(cur\\.itemId\\)') && !s.includes('setBrowsePickOpen\\(true\\)')
const primaryBlock = (sd) => {
  const at = sd.indexOf('data-testid="episode-source-preview"')
  return at > 0 ? sd.slice(Math.max(0, at - 500), at + 120) : ''
}

function checks(sd, mp, ui, base, bug1069) {
  const pBlock = primaryBlock(sd)
  const S1 = directPreview(pBlock)
  const aAt = sd.indexOf('data-testid="episode-source-preview-alt"')
  const aBlock = aAt > 0 ? sd.slice(Math.max(0, aAt - 400), aAt) : ''
  const S2 = /props\.onPreviewSource\?\.\(s\.itemId\)/.test(aBlock)
  const S3 = !/setBrowsePickOpen/.test(sd)
    && !/browsePickOpen/.test(sd)
    && !/episode-source-browse-picker/.test(sd)
  const S4 = !/episode-source-browse-picker/.test(ui)
    && !/episode-source-browse-option/.test(ui)
    && !/^episode-source-browse-picker$/m.test(base)
    && !/^episode-source-browse-option$/m.test(base)
  const S5 = !/altSources\.length > 0/.test(pBlock)
  const S6 = bug1069NoPopup(bug1069)
  const W1 = /const previewSourceItem = useCallback/.test(mp)
    && /openViewer\(\{ items: \[toViewerItem\(item\)\], index: 0, title: item\.title \}\)/.test(mp)
  return { S1, S2, S3, S4, S5, S6, W1 }
}

function teethGate(sd, bug1069) {
  console.log('\n[T 反向变异：真实源码片段装回弹窗形态必红、直播形态必绿]')
  const pBlock = primaryBlock(sd)
  const toLive = pBlock.replace(POPUP_PREVIEW, 'onClick={() => browseSourceItem(cur.itemId)}')
  const toPopup = pBlock.replace(
    DIRECT_PREVIEW,
    'onClick={() => (altSources.length > 0 ? setBrowsePickOpen(true) : browseSourceItem(cur.itemId))}')
  ok('T1 预览直播态 ⇔ 弹窗态判别相反（牙齿有效）',
    pBlock.length > 0 && toLive !== toPopup && directPreview(toLive) && !directPreview(toPopup))
  const POPUP_LIT = 'setBrowsePickOpen\\(true\\)'
  const LIVE_LIT = 'browseSourceItem\\(cur\\.itemId\\)'
  const b1069Live = bug1069.split(POPUP_LIT).join(LIVE_LIT).split('setBrowsePickOpen').join('browseSourceItem')
  const b1069Popup = bug1069.split(LIVE_LIT).join(POPUP_LIT).split('browseSourceItem(cur.itemId)').join('setBrowsePickOpen(true)')
  ok('T2 BUG-1069 判据无弹窗态 ⇔ 弹窗态判别相反（牙齿有效）',
    bug1069.length > 0 && b1069Live !== b1069Popup && bug1069NoPopup(b1069Live) && !bug1069NoPopup(b1069Popup))
}

async function liveGate() {
  console.log('\n[D 真 DOM：--live 验多来源剧集点主版本预览无弹窗且查看器打开]')
  if (!process.argv.includes('--live')) {
    console.log('SKIP D 真 DOM（未指定 --live；S1–S6/W1/T 已覆盖）')
    return
  }
  const cdp = require('./lib/cdp.cjs')
  const APP_PORT = Number(process.env.APP_PORT || 5180)
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitForRoot: true, settleMs: 1200 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-series"]'), { timeout: 15000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]').click())
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 15000 })
    const cards = await page.evaluate(() => document.querySelectorAll('[data-testid="series-card"]').length)
    // 遍历剧集找一个含备用源（episode-source-preview-alt）的集，真实覆盖「原本会弹窗」场景
    let foundMulti = false
    for (let i = 0; i < cards && !foundMulti; i++) {
      await page.evaluate((idx) => {
        document.querySelectorAll('[data-testid="series-card"]')[idx]?.click()
      }, i)
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="episode-pick"]').length > 0, { timeout: 10000 })
      const eps = await page.evaluate(() => document.querySelectorAll('[data-testid="episode-pick"]').length)
      for (let j = 0; j < eps && !foundMulti; j++) {
        await page.evaluate((idx) => {
          document.querySelectorAll('[data-testid="episode-pick"]')[idx]?.click()
        }, j)
        await page.waitForFunction(() => !!document.querySelector('[data-testid="episode-source-preview"]'), { timeout: 10000 })
        foundMulti = await page.evaluate(() => !!document.querySelector('[data-testid="episode-source-preview-alt"]')
          || !!document.querySelector('[data-testid="episode-source-group-quick"]'))
        // 回到剧集卡片列表尝试下一部
        if (!foundMulti) {
          await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
          await page.waitForFunction(() => document.querySelectorAll('[data-testid="series-card"]').length > 0, { timeout: 10000 })
          break
        }
      }
    }
    ok('D0 真 DOM 找到含备用源的多来源集（覆盖原弹窗场景）', foundMulti)
    if (foundMulti) {
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-preview"]').click())
      await new Promise((r) => setTimeout(r, 800))
      const state = await page.evaluate(() => ({
        picker: !!document.querySelector('[data-testid="episode-source-browse-picker"]'),
        viewer: !!document.querySelector('[data-testid="media-viewer"]'),
      }))
      ok('D1 点主版本预览无「选择缓存来源」弹窗', state.picker === false, JSON.stringify(state))
      ok('D2 点主版本预览直接打开查看器', state.viewer === true, JSON.stringify(state))
    }
  } finally {
    await browser.close()
  }
}

async function main() {
  const src = {
    sd: read(SD), mp: read(MP), ui: read(UI_ENTRIES), base: read(BASELINE), bug1069: read(BUG1069),
  }
  const c = checks(src.sd, src.mp, src.ui, src.base, src.bug1069)
  console.log('[S 静态门：当前实现证红基线]')
  ok('S1 主版本预览直调 browseSourceItem(cur.itemId)，无弹窗', c.S1)
  ok('S2 备用源预览直调 onPreviewSource(s.itemId)', c.S2)
  ok('S3 browsePickOpen 状态机与 episode-source-browse-picker 弹窗彻底移除', c.S3)
  ok('S4 UI 入口登记与基线同步移除 picker/option', c.S4)
  ok('S5 单来源预览无 altSources 分流（单/多来源同一直播链）', c.S5)
  ok('S6 BUG-1069 判据 S3 口径同步为无弹窗直播', c.S6)
  ok('W1 父层 previewSourceItem 按 itemId 直开查看器', c.W1)
  teethGate(src.sd, src.bug1069)
  await liveGate()
  console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
  process.exit(fail === 0 ? 0 : 1)
}
main().catch((e) => {
  console.error('LIVE EXC', e && e.message ? e.message : String(e))
  process.exit(1)
})
