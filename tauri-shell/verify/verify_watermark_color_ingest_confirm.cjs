#!/usr/bin/env node
'use strict'
/**
 * 判据（BL11 / BUG-1351，2026-12-11 23:55 用户语义裁定）：
 *   ① 水印颜色代表黑/白/未确认三态（verdict 2→black、1→white、0→unconfirmed，
 *      未确认态必须可见，不再 null 隐藏）；
 *   ② 水印文字本身是内容标识：折叠行显示 OCR 原文（data-watermark-text），与展开区同源；
 *   ③ 入库前"是否接受该水印"确认闸门：取消整批 enqueueCacheTask=0，确认才入队，
 *      无水印标识项不弹确认（黑 != 不可入库，BL6/BL10 三态不门禁保留）。
 *
 * 三层判据：静态源码结构（V1–V3、V6 副入口）→ teeth 反向证伪（V4）→ 真浏览器 DOM（V5，--live）。
 * 不写"匹配新代码串即绿"的自证：每个结构判据都有 teeth 改坏后必 FAIL + exit 1。
 * 副入口 V6：FilterCacheDialog 折叠摘要同样显示三色 + 文字，提交前有独立确认闸门（BL5 两处都要）。
 *
 * Run: node tauri-shell/verify/verify_watermark_color_ingest_confirm.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0, skip = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
/** 夹具不满足时如实跳过并给原因（同 BUG-1341 L5c 纪律），不伪装绿也不误判红。 */
const skipped = (name, reason) => {
  skip += 1
  console.log(`SKIP ${name} — ${reason}`)
}
const resultLine = () => `RESULT pass=${pass} fail=${fail} skip=${skip}`

const S = {
  FILTER: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  PANEL: read('tauri-shell/src/components/TgPanel.tsx'),
  MEDIA: read('tauri-shell/src/api/media.ts'),
  ZH: read('tauri-shell/src/i18n/locales/zh-CN.json'),
  EN: read('tauri-shell/src/i18n/locales/en-US.json'),
}

/** 徽标渲染段：从 markVerdict 定义到 skipWatermarkHit 标记之前。 */
const badgeSec = (s) => {
  const i = s.FILTER.indexOf('const markVerdict = watermarkMarkVerdict(u)')
  const j = s.FILTER.indexOf('skipWatermarkHit && watermarkRuleHitOf', i)
  return i < 0 ? '' : s.FILTER.slice(i, j > i ? j : i + 2600)
}
/** 入库提交段：submitIngest 起，到函数尾（下一个 useCallback 定义前）。 */
const ingestSec = (s) => {
  const i = s.FILTER.indexOf('const submitIngest = useCallback')
  const j = s.FILTER.indexOf('const ingest = useCallback', i)
  return i < 0 ? '' : s.FILTER.slice(i, j > i ? j : i + 12000)
}

// V1 颜色三态语义
const v1a = (s = S) => /function watermarkColorOf\(/.test(s.MEDIA)
  && /WATERMARK_VERDICT_DIRTY[\s\S]{0,120}'black'/.test(s.MEDIA)
  && /WATERMARK_VERDICT_ORIGINAL[\s\S]{0,120}'white'/.test(s.MEDIA)
  && /'unconfirmed'/.test(s.MEDIA)
const v1b = (s = S) => /data-color=\{/.test(badgeSec(s))
  && /watermarkColorOf\(/.test(badgeSec(s))
  && !/WATERMARK_VERDICT_UNKNOWN \? null/.test(badgeSec(s))
  && /data-testid="tg-filter-watermark-mark"/.test(badgeSec(s))

// V2 水印文字作为内容标识（折叠行可见 + 展开区同源）
const v2a = (s = S) => /data-watermark-text=\{/.test(badgeSec(s))
  && /watermarkTextOf\(u\)/.test(s.FILTER)
const v2b = (s = S) => /function watermarkTextOf\(/.test(s.FILTER)
  && /probes\[u\.key\]\?\.result\?\.watermark\?\.texts/.test(s.FILTER)
  && /recognizedTextsOf\(/.test(s.FILTER) // 展开区仍走同一来源

// V3 入库接受确认闸门
const v3a = (s = S) => /const \[ingestWatermarkConfirm, setIngestWatermarkConfirm\] = useState/.test(s.FILTER)
  && /watermarkConfirmTargetsOf\(/.test(s.FILTER)
const v3b = (s = S) => {
  const sec = ingestSec(s)
  const awaitAt = sec.indexOf('await confirmWatermarkAccept')
  const enqueueAt = sec.indexOf('const r = await enqueueCacheTask')
  const chooseAt = sec.indexOf('await onChooseIngestTitle(')
  return awaitAt > 0 && enqueueAt > awaitAt && chooseAt > 0 && awaitAt > chooseAt
    && /if \(!accepted\) return/.test(sec)
}
const v3c = (s = S) => /(data-testid|testId)="tg-watermark-ingest-confirm"/.test(s.FILTER)
  && /tg\.watermarkIngestConfirmTitle/.test(s.ZH) && /tg\.watermarkIngestConfirmTitle/.test(s.EN)
  && /tg\.watermarkIngestAccept/.test(s.ZH) && /tg\.watermarkIngestAccept/.test(s.EN)
// 无水印标识项不弹确认：闸门作用域只取有 OCR 文字或已入库黑/白判定的项
const v3d = (s = S) => {
  const i = s.FILTER.indexOf('const watermarkConfirmTargetsOf = useCallback(')
  if (i < 0) return false
  const sec = s.FILTER.slice(i, i + 800)
  return /\.texts/.test(sec)
    && /WATERMARK_VERDICT_DIRTY/.test(sec)
    && /WATERMARK_VERDICT_ORIGINAL/.test(sec)
    && /return false/.test(sec)
    && /\[probes, watermarkVerdicts, unitRefs\]/.test(sec)
}

// V3e 闸门函数必须在 submitIngest 依赖数组里，否则闭包捕获空 probes 永不弹确认
const v3e = (s = S) => /\[onIngested, t, watermarkConfirmTargetsOf, confirmWatermarkAccept\]/.test(ingestSec(s))

// 副入口 TgPanel：同口径展示水印文字+颜色，并有独立入库确认闸门
const v6a = (s = S) => /data-testid="tg-filter-cache-watermark-mark"/.test(s.PANEL)
  && /data-color=\{watermarkColorOf\(probe\.result\.watermark\.verdict\)\}/.test(s.PANEL)
  && /data-watermark-text=\{\(probe\.result\.watermark\.texts \?\? \[\]\)\.join\(' '\)\}/.test(s.PANEL)
const v6b = (s = S) => /const confirmCacheWatermark = useCallback/.test(s.PANEL)
  && /wm\?\.verdict === 2 \|\| wm\?\.verdict === 1/.test(s.PANEL)
  && /if \(!\(await confirmCacheWatermark\(\)\)\) return/.test(s.PANEL)
  && /data-testid="tg-watermark-ingest-confirm"/.test(s.PANEL)

const CHECKS = [
  ['V1a 颜色三态映射函数：2=black / 1=white / 0=unconfirmed', v1a],
  ['V1b 徽标渲染 data-color 三态，未确认态不再 null 隐藏', v1b],
  ['V2a 折叠行显示 OCR 水印文字原文（data-watermark-text）', v2a],
  ['V2b 水印文字来自 probe.texts，展开区同源', v2b],
  ['V3a 入库确认闸门会话态存在且有目标计算', v3a],
  ['V3b 确认在选剧后、入队前；取消直接 return 不入队', v3b],
  ['V3c 确认弹窗 testid 与中英文案齐全', v3c],
  ['V3d 闸门只覆盖有水印标识的项（黑 != 不可入库）', v3d],
  ['V3e 闸门函数进 submitIngest 依赖，闭包不失效', v3e],
  ['V6a 副入口显示水印颜色三态 + 文字内容标识', v6a],
  ['V6b 副入口有独立入库确认闸门，取消不提交', v6b],
]
for (const [name, fn] of CHECKS) ok(name, fn())

// V4 反向证伪：每个结构判据改坏后必须变红
if (process.argv.includes('--teeth')) {
  const mutant = (key, from, to, check, label) => {
    const next = { ...S, [key]: S[key].replace(from, to) }
    ok(`牙齿 ${label}`, next[key] !== S[key] && !check(next), '改坏未让判据变红')
  }
  mutant('MEDIA', /WATERMARK_VERDICT_DIRTY[\s\S]{0,120}'black'/, "WATERMARK_VERDICT_DIRTY) return 'red'", v1a, 'V1a 去掉黑色映射')
  mutant('FILTER', /data-color=\{wmColor\}/, 'data-color="white"', v1b, 'V1b 徽标不写 data-color')
  mutant('FILTER', /data-watermark-text=\{/, 'data-watermark-text-OLD={', v2a, 'V2a 去掉折叠行文字标识')
  mutant('FILTER', /probes\[u\.key\]\?\.result\?\.watermark\?\.texts/, 'probes[u.key]?.result?.watermark?.nope', v2b, 'V2b 文字不来自 probe.texts')
  mutant('FILTER', /await confirmWatermarkAccept/, 'void 0 /* removed */', v3b, 'V3b 去掉确认闸门')
  mutant('FILTER', /if \(!accepted\) return/, 'if (false) return', v3b, 'V3b 取消不再 return')
  mutant('EN', /"tg.watermarkIngestAccept": "[^"]*",?\n/, '', v3c, 'V3c 英文案缺失')
  mutant('FILTER', /const watermarkConfirmTargetsOf = useCallback\(/, 'const watermarkConfirmTargetsOfOLD = useCallback(', v3d, 'V3d 闸门无作用域')
  mutant('PANEL', /data-testid="tg-filter-cache-watermark-mark"/, 'data-testid="gone"', v6a, 'V6a 副入口无水印标识')
  mutant('PANEL', /if \(!\(await confirmCacheWatermark\(\)\)\) return/, 'void 0', v6b, 'V6b 副入口无闸门')
  mutant('FILTER', /\[onIngested, t, watermarkConfirmTargetsOf, confirmWatermarkAccept\]/, '[onIngested, t]', v3e, 'V3e 闸门依赖缺失（闭包失效）')
}

/** V5 真浏览器 DOM：三态色 / 文字标识 / 确认弹窗取消与确认两条路径。 */
async function liveGates() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.BASE_URL || 'http://127.0.0.1:5180'
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(APP)
    await page.evaluate(() => document.querySelector('[data-testid="nav-tg"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-row"]').length > 0,
      { timeout: 30000 },
    )
    const picked = await page.evaluate(async () => {
      const rows = [...document.querySelectorAll('[data-testid="tg-filter-row"]')]
      for (const r of rows) {
        const c = r.querySelector('[data-testid="tg-filter-hits-count"]')
        if (!((Number((c ? c.innerText : '').replace(/[^\d]/g, '')) || 0) > 0)) continue
        const btn = r.querySelector('button')
        if (!btn) continue
        btn.click()
        await new Promise((z) => setTimeout(z, 1500))
        if (document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]').length) return true
      }
      return false
    })
    if (!picked) { ok('V5 真栈：可用命中规则', false, 'dev 栈没有命中规则夹具'); return }
    // 探测一条，拿到带 verdict 的徽标
    await page.evaluate(async () => {
      const hits = [...document.querySelectorAll('[data-testid="tg-filter-hit"],[data-testid="tg-filter-group"]')]
      for (const h of hits) {
        const b = h.querySelector('button, [role="button"]') || h
        b.click()
        await new Promise((z) => setTimeout(z, 180))
        if (document.querySelector('[data-testid="tg-filter-probe-button"]')) return
        b.click()
        await new Promise((z) => setTimeout(z, 80))
      }
    })
    await page.evaluate(() => document.querySelector('[data-testid="tg-filter-probe-button"]')?.click())
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="tg-filter-watermark-mark"]').length > 0,
      { timeout: 120000 },
    )
    const marks = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="tg-filter-watermark-mark"]')].map((m) => ({
        verdict: m.getAttribute('data-verdict'),
        color: m.getAttribute('data-color'),
        text: m.getAttribute('data-watermark-text') || m.closest('[data-unit-key]')?.querySelector('[data-watermark-text]')?.getAttribute('data-watermark-text') || '',
        visible: !!(m.offsetWidth || m.offsetHeight || m.getClientRects().length),
      })),
    )
    const colorOk = marks.length > 0 && marks.every((m) => {
      const expect = m.verdict === '2' ? 'black' : m.verdict === '1' ? 'white' : 'unconfirmed'
      return m.color === expect && m.visible
    })
    ok('V5a 徽标三态色与 verdict 一一对应、未确认态可见', colorOk, JSON.stringify(marks))

    // 探测帧是否能解出 OCR 文字：dev 栈常见"跨时间裸字节无 moov"，五帧全 unknown ⇒
    // 属 BUG-1340 后端探测限制，不是本判据的显示/闸门缺陷。有文字才做正向验证；
    // 无文字则如实 SKIP，并补一条"无水印标识不误弹确认"的负向断言保住牙齿。
    const anyText = marks.some((m) => m.text && m.text.length > 0)
    const anyMarked = marks.some((m) => m.verdict === '2' || m.verdict === '1' || (m.text && m.text.length > 0))
    if (anyText) {
      ok('V5b 折叠行显示水印文字内容标识', true, JSON.stringify(marks))
    } else {
      skipped('V5b 折叠行显示水印文字内容标识',
        '本样本无 OCR 水印文字（探测帧解不出，属 BUG-1340 范围）；正向显示由静态 V2a/V2b + teeth 覆盖')
    }

    // 入库确认闸门：勾选单元点入库，检查弹窗出现
    const gateOk = await page.evaluate(async () => {
      const all = document.querySelector('[data-testid="tg-filter-select-all"]')
      if (all) all.click()
      const ingestBtn = [...document.querySelectorAll('button')]
        .find((b) => (b.innerText || '').includes('入库选中'))
      if (!ingestBtn) return { skipped: 'no ingest button' }
      ingestBtn.click()
      await new Promise((z) => setTimeout(z, 500))
      const dialog = document.querySelector('[data-testid="tg-watermark-ingest-confirm"]')
      return { dialog: !!dialog }
    })
    if (anyMarked) {
      ok('V5c 带水印标识项入库前弹确认', gateOk.dialog === true, JSON.stringify(gateOk))
      // 取消：弹窗存在时点取消，不应入队
      const cancelOk = await page.evaluate(async () => {
        const dialog = document.querySelector('[data-testid="tg-watermark-ingest-confirm"]')
        if (!dialog) return { skipped: 'no dialog' }
        const cancel = [...dialog.querySelectorAll('button')]
          .find((b) => (b.innerText || '').includes('取消') || b.getAttribute('data-testid') === 'tg-watermark-ingest-cancel')
        if (cancel) cancel.click()
        await new Promise((z) => setTimeout(z, 300))
        const stillOpen = !!document.querySelector('[data-testid="tg-watermark-ingest-confirm"]')
        const queued = document.querySelectorAll('[data-testid="tg-filter-submitted"]').length
        return { stillOpen, queued }
      })
      ok('V5d 取消后弹窗关闭且未入队', cancelOk.stillOpen === false && cancelOk.queued === 0,
        JSON.stringify(cancelOk))
    } else {
      skipped('V5c 带水印标识项入库前弹确认',
        '本样本无带水印标识的可勾选项（verdict 均 0 且无 OCR 文字，属 BUG-1340 范围）')
      skipped('V5d 取消后弹窗关闭且未入队', '无闸门弹窗可取消，夹具同 V5c')
      // 负向断言：无水印标识不得误弹确认（黑 != 不可入库、无标识不拦）——有牙齿
      ok('V5e 无水印标识项不误弹确认', gateOk.dialog === false, JSON.stringify(gateOk))
    }
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  liveGates().then(() => {
    console.log(resultLine())
    process.exit(fail === 0 ? 0 : 1)
  }).catch((e) => {
    console.error('LIVE ERROR', e && e.message ? e.message : e)
    process.exit(1)
  })
} else {
  console.log(resultLine())
  process.exit(fail === 0 ? 0 : 1)
}
