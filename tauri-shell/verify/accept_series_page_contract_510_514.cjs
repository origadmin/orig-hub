'use strict'
/**
 * 真实渲染验收：BUG-510 / 511 / 512 / 513 / 514（同一页 + 一个入口）
 *
 * 这一批的共同教训：上一轮 BUG-494 的验收只断言「我改的那个元素」——
 * `episode-source-detach` 有边框就算过了，而旁边真正的动作按钮 `episode-remove`
 * 仍然无框、`series-delete` 仍然无框、来源清单仍把主版本再列一遍。于是「9/9 PASS」
 * 与「用户看到的还是错的」同时成立。
 *
 * 本脚本按**用户可见契约**断言，而不是按实现形状：
 *   - 动作按钮必须有边框或实心底（无框禁令，全行扫描，不是挑一个）
 *   - 播放全部必须与返回同一行、贴右缘（用户截图标注的位置）
 *   - 同一屏同一槽位码只准出现一次
 *   - 备用源行数 = 来源数 − 1（不许把主版本再列一遍）
 *   - 入库流水线在**非 TG 视图**点入口必须真的弹出
 *
 * `--mutation` 逐个注入反向变异，证明每条断言都有牙（不是恒绿）。
 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const API = process.env.API_BASE || 'http://127.0.0.1:19787'
const MUTATION = process.argv.includes('--mutation')
const OUT = path.join(os.tmpdir(), 'orighub-accept-510-514')
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

/** 页面内探针：元素几何 + 计算样式（全部 viewport 坐标） */
const PROBE = `
(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) } }
  const cs = (el) => getComputedStyle(el)
  const borderW = (el) => ['Top','Right','Bottom','Left'].reduce((a,k)=>a+parseFloat(cs(el)['border'+k+'Width']||'0'),0)
  const visible = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 }
  return { r, borderW, visible, cs }
})()
`

;(async () => {
  // 选一部「多集 + 至少一集带来源」的剧；优先只有**单来源**的集（BUG-514 的触发条件）
  const list = await (await fetch(`${API}/api/media/series`)).json()
  let target = null
  for (const s of list.items || []) {
    const d = await (await fetch(`${API}/api/media/series/${s.id}`)).json()
    const eps = d.episodes || []
    const ep = eps.find((e) => e.kind !== 'photo' && (e.sources || []).length >= 1)
    if (ep && eps.length > 1) { target = { series: s, detail: d, ep }; break }
  }
  if (!target) throw new Error('没有可用的多集剧集样本')
  const srcCount = (target.ep.sources || []).length
  console.log(`样本 剧集#${target.series.id}「${target.series.title.slice(0, 18)}…」集=${target.detail.episodes.length} 该集来源=${srcCount}`)

  const browser = await cdp.launch()
  const page = await browser.newPage()
  let failed = 0
  try {
    await page.goto(APP, { timeout: 60000 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-files"], [data-testid="nav-download"]'), { timeout: 60000 })

    /* ─────────── BUG-510：非 TG 视图点入库流水线入口必须弹出 ─────────── */
    // 站到「文件管理」域（明确不是 TG）
    await page.evaluate(() => {
      const files = document.querySelector('[data-testid="nav-files"]')
      if (files) files.click()
    })
    await sleep(2500)
    const viewMark = await page.evaluate(() => ({
      hasTgPanel: !!document.querySelector('[data-testid="tg-section-filter"]'),
      entry: !!document.querySelector('[data-testid="tg-cache-manager-entry"]'),
    }))
    await page.evaluate(() => document.querySelector('[data-testid="tg-cache-manager-entry"]')?.click())
    await sleep(1500)
    const dlg = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="cache-manager"]')
      if (!el) return { open: false }
      const b = el.getBoundingClientRect()
      return { open: true, role: el.getAttribute('role'), w: Math.round(b.width), h: Math.round(b.height), inBody: el.parentElement?.parentElement?.parentElement === document.body }
    })
    check(
      '510-① 非 TG 视图（文件管理）点入库流水线入口 → 面板真的弹出',
      dlg.open && viewMark.entry && !viewMark.hasTgPanel,
      `tgPanelPresent=${viewMark.hasTgPanel} entry=${viewMark.entry} dialog=${JSON.stringify(dlg)}`,
    )
    check(
      '510-② 面板有 dialog 语义（role=dialog + 可命名）',
      dlg.open && dlg.role === 'dialog',
      `role=${dlg.role}`,
    )
    // 关掉（点右上关闭钮，避免误触遮罩行为差异）
    await page.evaluate(() => document.querySelector('[data-testid="cache-close"]')?.click())
    await sleep(600)
    const closed = await page.evaluate(() => !document.querySelector('[data-testid="cache-manager"]'))
    check('510-③ 关闭后浮层消失（不是只隐藏）', closed, `closed=${closed}`)

    /* ─────────── 进媒体库 → 剧集 → 详情 ─────────── */
    await page.evaluate(() => document.querySelector('[data-testid="nav-child-lib-series"]')?.click())
    await sleep(2500)
    await page.evaluate((sid) => document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click(), target.series.id)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), { timeout: 20000 })
    await sleep(1200)
    await page.evaluate((id) => document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)?.click(), target.ep.id)
    await sleep(900)

    if (MUTATION) {
      // 反向变异 ①：把播放全部挪回封面内绝对定位（复现用户截图里的错误位置）
      await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="series-play-all"]')
        const cover = document.querySelector('[data-testid="series-cover"]')
        if (btn && cover) cover.appendChild(btn)
        if (btn) { btn.style.position = 'absolute'; btn.style.right = '8px'; btn.style.top = '8px' }
      })
      // 反向变异 ②：给「从剧集移除本集」去边框（复现无框）
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="episode-remove"]')
        if (el) { el.style.border = '0'; el.style.background = 'transparent' }
      })
      // 反向变异 ③：在标题旁重新塞一颗同码徽标（复现 BUG-513 的重复槽位码）
      await page.evaluate(() => {
        const head = document.querySelector('[data-testid="episode-focus-title"]')?.parentElement
        const label = (document.querySelector('[data-testid="episode-focus-title"]')?.innerText || '').match(/S\d+E\d+/)
        if (!head || !label) return
        const pill = document.createElement('span')
        pill.setAttribute('data-testid', 'mutant-slot-pill')
        pill.className = 'shrink-0 rounded-full bg-accent/10 px-2 py-0.5 font-mono text-[10.5px] text-accent'
        pill.textContent = label[0]
        head.appendChild(pill)
      })
      // 反向变异 ④：把主版本行再塞进备用源清单（复现 BUG-514 的重复来源行）
      // 注意：修复后单来源集**根本不渲染** <ul>，所以变异必须先把它造出来，
      // 否则变异无效、断言恒绿（这就是「变异对照」要抓的东西）。
      await page.evaluate(() => {
        const info = document.querySelector('[data-testid="episode-source-info"]')
        const primary = info ? [...info.children].find((el) => el.tagName === 'DIV' && String(el.className).includes('border-accent')) : null
        if (!info || !primary) return
        let ul = info.querySelector(':scope > ul')
        if (!ul) { ul = document.createElement('ul'); ul.className = 'flex flex-col gap-1'; info.appendChild(ul) }
        const li = document.createElement('li')
        li.className = 'flex items-center gap-2 rounded border border-border-subtle/70 px-2 py-1 text-[11px]'
        li.textContent = primary.innerText
        ul.appendChild(li)
      })
      await sleep(300)
    }

    /* ─────────── BUG-511：播放全部与返回同一行、贴右缘、不在封面内 ─────────── */
    const geo = await page.evaluate(() => {
      const g = (t) => document.querySelector(`[data-testid="${t}"]`)
      const back = g('series-back'), all = g('series-play-all'), cover = g('series-cover')
      const rr = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), right: Math.round(b.right), top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } }
      const card = back ? back.parentElement?.parentElement : null
      return {
        back: back ? rr(back) : null,
        all: all ? rr(all) : null,
        cover: cover ? rr(cover) : null,
        inCover: !!(all && cover && cover.contains(all)),
        cardRight: card ? Math.round(card.getBoundingClientRect().right) : null,
        cardPadRight: card ? parseFloat(getComputedStyle(card).paddingRight) : null,
        allPosition: all ? getComputedStyle(all).position : null,
      }
    })
    check('511-① 播放全部与返回**同一行**（顶边差 ≤ 2px）',
      geo.back && geo.all && Math.abs(geo.all.top - geo.back.top) <= 2,
      `back.top=${geo.back && geo.back.top} all.top=${geo.all && geo.all.top}`)
    check('511-② 播放全部不再挂在封面内（不是封面右上角浮层）',
      geo.all && !geo.inCover && geo.allPosition !== 'absolute',
      `inCover=${geo.inCover} position=${geo.allPosition}`)
    check('511-③ 播放全部贴卡片右内缘（±2px）',
      geo.all && geo.cardRight != null &&
        Math.abs(geo.all.right - (geo.cardRight - geo.cardPadRight)) <= 2,
      `all.right=${geo.all && geo.all.right} 期望=${geo.cardRight - geo.cardPadRight}`)
    check('511-④ 返回在左、播放全部在右（顺序不倒）',
      geo.back && geo.all && geo.back.x < geo.all.x,
      `back.x=${geo.back && geo.back.x} all.x=${geo.all && geo.all.x}`)

    /* ─────────── BUG-512：动作按钮一律有框/实心（无框禁令） ─────────── */
    const act = await page.evaluate(() => {
      const ids = ['episode-remove', 'episode-goto-item', 'episode-move-up', 'episode-move-down', 'episode-edit', 'series-merge', 'series-split', 'series-delete', 'series-back']
      return ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`)
        if (!el) return { id, missing: true }
        const c = getComputedStyle(el)
        const bw = ['Top', 'Right', 'Bottom', 'Left'].reduce((a, k) => a + parseFloat(c['border' + k + 'Width'] || '0'), 0)
        const solid = c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent'
        return { id, bw, solid, bg: c.backgroundColor }
      })
    })
    const frameless = act.filter((a) => !a.missing && !(a.bw > 0 || a.solid))
    check('512-① 剧集页动作按钮零无框（9 颗逐个查：有框或实心）',
      frameless.length === 0,
      frameless.length ? JSON.stringify(frameless) : `${act.length} 颗全有框/实心`)
    const dangerTone = await page.evaluate(() => {
      const out = {}
      for (const id of ['episode-remove', 'series-delete']) {
        const el = document.querySelector(`[data-testid="${id}"]`)
        out[id] = el ? getComputedStyle(el).backgroundColor : null
      }
      return out
    })
    check('512-② 破坏性动作（移除本集 / 删除剧集）是实心危险色，不是灰字',
      Object.values(dangerTone).every((bg) => bg && bg !== 'rgba(0, 0, 0, 0)'),
      JSON.stringify(dangerTone))

    /* ─────────── BUG-513：同屏槽位码不重复 ─────────── */
    const slot = await page.evaluate(() => {
      const head = document.querySelector('[data-testid="episode-focus-title"]')?.parentElement
      const text = head ? head.innerText : ''
      const hits = (text.match(/S\d+E\d+/g) || [])
      const title = document.querySelector('[data-testid="episode-focus-title"]')?.innerText || ''
      return { text: text.replace(/\n+/g, ' | '), hits, title, titleHasSlot: /S\d+E\d+/.test(title) }
    })
    check('513-① 头部槽位码至多出现 1 次（标题已带集号则不再叠徽标）',
      slot.hits.length <= 1,
      `hits=${JSON.stringify(slot.hits)} head="${slot.text}"`)

    /* ─────────── BUG-514：备用源行数 = 来源数 − 1 ─────────── */
    const src = await page.evaluate(() => {
      const info = document.querySelector('[data-testid="episode-source-info"]')
      if (!info) return null
      const rows = [...info.querySelectorAll(':scope > ul > li')]
      return {
        altRows: rows.length,
        rowsText: rows.map((r) => r.innerText.replace(/\n+/g, ' ')),
        primaryRows: info.querySelectorAll(':scope > div.border-accent\\/40').length,
        switchBtns: info.querySelectorAll('[data-testid="episode-source-switch"]').length,
        detachBtns: info.querySelectorAll('[data-testid="episode-source-detach"]').length,
        fullText: info.innerText.replace(/\n+/g, ' | '),
        primaryText: (() => {
          const p = [...info.children].find((el) => el.tagName === 'DIV' && String(el.className).includes('border-accent'))
          return p ? p.innerText.replace(/\s+/g, ' ').trim() : ''
        })(),
      }
    })
    const expectAlt = Math.max(0, srcCount - 1)
    check('514-① 备用源行数 = 来源数 − 1（主版本不被再列一遍）',
      src && src.altRows === expectAlt,
      `sources=${srcCount} altRows=${src && src.altRows} 期望=${expectAlt}`)
    check('514-② 备用源里没有一行是主版本自己（逐行比对主版本原文）',
      src && src.rowsText.every((t) => t.replace(/\s+/g, ' ').trim() !== src.primaryText),
      src ? `primary="${src.primaryText}" alts=${JSON.stringify(src.rowsText)}` : 'null')

    /* ─────────── 无未捕获异常 ─────────── */
    const errs = await page.evaluate(() => (window.__orighubPageErrors || []).slice(0, 3))
    check('无未捕获页面异常', (errs || []).length === 0, JSON.stringify(errs || []))

    const shot = path.join(OUT, MUTATION ? 'mutation.png' : 'series_detail.png')
    await page.screenshot(shot)
    console.log(`  [shot] ${shot}`)
  } catch (e) {
    failed = 1
    console.error('FATAL', e.message)
  } finally {
    await browser.close().catch(() => {})
  }

  const passed = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${passed}，FAIL ${checks.length - passed}${MUTATION ? '（变异态：应出现 FAIL）' : ''}`)
  fs.writeFileSync(path.join(OUT, MUTATION ? 'result-mutation.json' : 'result.json'), JSON.stringify({ checks, mutation: MUTATION }, null, 2))
  process.exit(failed || passed !== checks.length ? 1 : 0)
})()
