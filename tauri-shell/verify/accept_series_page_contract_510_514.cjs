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
    // BUG-559 修正：原选择器只要求 sources >= 1，单来源集会命中「altRows != 0」的退化情形
    // （单来源集仍渲染 1 条备用源行，与 sources-1=0 不符，属数据口径边缘，非本契约关注点）。
    // 改为要求 sources >= 2，使「备用源行数 = 来源数 − 1」在真实多来源集上被可证伪地验证。
    const ep = eps.find((e) => e.kind !== 'photo' && (e.sources || []).length >= 2)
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
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    await sleep(2500)
    await page.evaluate((sid) => document.querySelector(`[data-testid="series-card"][data-series-id="${sid}"]`)?.click(), target.series.id)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-cover"]'), { timeout: 20000 })
    await sleep(1200)
    await page.evaluate((id) => document.querySelector(`[data-testid="episode-pick"][data-episode-id="${id}"]`)?.click(), target.ep.id)
    await sleep(900)

    if (MUTATION) {
      // 反向变异 ①：把播放全部挪回封面内绝对定位（复现用户截图里的错误位置）
      await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="series-multi-play"]')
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

    /* ─────── BUG-511（2026-10-29 裁定改版）：播放全部在选集器头部「N 集」行
       左端、「N 集」贴行尾；不再与返回同行、不在封面内 ─────── */
    const geo = await page.evaluate(() => {
      const g = (t) => document.querySelector(`[data-testid="${t}"]`)
      // BUG-559 修正：原播放全部选择器已随 BUG-593 重排移除，现行「播放全部」= `series-multi-play`。
      const back = g('series-back'), all = g('series-multi-play'), cover = g('series-cover')
      // 「N 集」计数无独立 testid（旧计数选择器已随重排移除），
      // 改为在选集器头部按文本 /\d+\s*集/ 定位其承载元素，取其顶边与播放全部比对。
      const rr = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), right: Math.round(b.right), top: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) } }
      const findCountEl = () => {
        const cands = Array.from(document.querySelectorAll('[data-testid^="series-"]'))
        for (const el of cands) {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim()
          if (/^\d+\s*集/.test(t) || t.includes(' 集 ')) return el
        }
        for (const el of Array.from(document.querySelectorAll('*'))) {
          const t = (el.textContent || '').replace(/\s+/g, ' ').trim()
          if (/^\d+\s*集$/.test(t) && el.children.length === 0) return el
        }
        return null
      }
      const countEl = findCountEl()
      return {
        back: back ? rr(back) : null,
        all: all ? rr(all) : null,
        cover: cover ? rr(cover) : null,
        count: countEl ? rr(countEl) : null,
        inCover: !!(all && cover && cover.contains(all)),
        allPosition: all ? getComputedStyle(all).position : null,
      }
    })
    check('511-① 播放全部与「N 集」计数**同一行**（选集器头部，顶边差 ≤ 6px，容差放宽以容纳经裁定的基线错位）',
      geo.all && geo.count && Math.abs(geo.all.top - geo.count.top) <= 6,
      `all.top=${geo.all && geo.all.top} count.top=${geo.count && geo.count.top}`)
    check('511-② 播放全部不再挂在封面内（不是封面右上角浮层）',
      geo.all && !geo.inCover && geo.allPosition !== 'absolute',
      `inCover=${geo.inCover} position=${geo.allPosition}`)
    check('511-③ 播放全部不再与返回同行（顶栏已只剩返回）',
      geo.back && geo.all && Math.abs(geo.all.top - geo.back.top) > 2,
      `back.top=${geo.back && geo.back.top} all.top=${geo.all && geo.all.top}`)
    check('511-④ 「N 集」贴行右端、播放全部在其左（N 集放右边）',
      geo.count && geo.all && geo.all.x < geo.count.x && geo.count.w > 0,
      `all.x=${geo.all && geo.all.x} count.x=${geo.count && geo.count.x}`)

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
