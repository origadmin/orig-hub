#!/usr/bin/env node
'use strict'

/**
 * BUG-633 ~ 641 验收（剧集详情 / 编辑弹窗 2026-10-31 第三批复核意见）。
 *
 * 判据来源（用户 2026-10-31 原话编号）：
 *   第1条前 → BUG-633 编辑弹窗点外部即关闭
 *   第1条后 → BUG-634 年份 / 集号输入框的数字上下箭头 + 默认当前年
 *   第2条   → BUG-635 标签与说明上下互换（都横向）
 *   第3条后 → BUG-637 转码失败标出来 + 重建缓存
 *   第4条   → BUG-638 单列下横版封面缩小居中
 *   第5条   → BUG-640 来源：每源独立展开 / 删底部说明 / 按钮分区
 *   第6条   → BUG-639 主栏上限 + 冗余居中
 *   第6条后 → BUG-641 集介绍限高 + …展开
 *
 * 第3条前半（播放页图标）见 `verify_player_menu_636.cjs`；
 * 第7条（播到无缓存进下一集）见 `verify_playback_642.cjs`。
 *
 * ## 判据的牙齿（每条都做过反向证伪）
 *   · C1b 点遮罩后弹窗仍在 —— 旧实现 `onClick={onClose}` ⇒ 必败；
 *   · C2a `input.type === 'text'` —— 旧实现 `type="number"` ⇒ 必败；
 *   · C3 `tagsTop >= metaBottom` —— 旧实现标签在说明之上 ⇒ 必败；
 *   · C4e/C4f 反向变异：封面写回 `width:100%` 必 > 160、槽换回 16:9 高度必塌 ~100px
 *     —— 证明 C4a/C4b 量的是槽的真几何与真居中，不是恒绿（BUG-647 改写）；
 *   · C6 主版本 toggle 只能改自己那一行（`data-open` 不动）—— 旧实现一颗 state 管全部；
 *   · C8 展开前高度 ≤ 100、展开后 > 100 —— 旧实现无上限 ⇒ 展开前后同高，必败；
 *   · C9 徽标与标记文件同生同灭（先植入标记、点重建、再读盘）。
 *
 * Usage: APP_PORT(5180) DAEMON_PORT(19786) ORIG_VERIFY_OUT
 * Exit:  0 = 全通过；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_PORT = Number(process.env.APP_PORT || 5180)
const DAEMON_PORT = Number(process.env.DAEMON_PORT || 19786)
const APP_URL = `http://127.0.0.1:${APP_PORT}/`
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug633-shots')
/** 横版封面剧集（《为母则淫》，分集 1282×720）—— C4 靠它。 */
const SERIES_ID = Number(process.env.SERIES_ID || 967)
/** 有备用源的剧集（《时停手表》，ep1 有 2 个来源）—— C6 靠它。 */
const MULTI_SOURCE_SERIES = Number(process.env.MULTI_SOURCE_SERIES || 485)

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function openSeries(page, sid) {
  await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 20000 },
  )
  await delay(800)
  await page.evaluate((id) => {
    const hit = document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)
    hit?.click()
  }, sid)
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="episode-pick"]').length > 0,
    { timeout: 25000 },
  )
  await delay(1200)
}

/**
 * 媒体库端点的端口**必须从 `/api/config` 的 `tg_port` 解析**（AGENTS.md §5：
 * 端口可能因占用顺延，硬编码 19787 会在顺延后静默打到空气上）。
 */
let MEDIA_PORT = null
async function mediaPort() {
  if (MEDIA_PORT) return MEDIA_PORT
  // `/api/config` 当前只暴露 daemon 自身端口，不暴露 tg 端口 ⇒ 按区间探活：
  // 19786 起逐个试 `/api/media/stats`，第一个 200 的就是媒体库宿主。
  // 区间上限 8 个足够（daemon/tg 顺延不会超过这个量级），且不做任何写入。
  for (let p = DAEMON_PORT; p < DAEMON_PORT + 8; p += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/api/media/stats`)
      if (r.ok) {
        MEDIA_PORT = p
        return p
      }
    } catch {
      /* 端口没人应答，继续 */
    }
  }
  throw new Error('media api not found in port range')
}

/** 取剧集第一条分集的条目标识（C9 需要 item id + content hash）。 */
async function episodeItemInfo(sid) {
  const port = await mediaPort()
  const res = await fetch(`http://127.0.0.1:${port}/api/media/series/${sid}`)
  const d = await res.json()
  const ep = (d.episodes || []).find((e) => e.itemId)
  if (!ep) return null
  const r2 = await fetch(`http://127.0.0.1:${port}/api/media/items/${ep.itemId}`)
  const item = await r2.json()
  return { itemId: ep.itemId, hash: item.contentHash || null }
}

async function proxyDir() {
  const res = await fetch(`http://127.0.0.1:${DAEMON_PORT}/api/config`)
  const cfg = await res.json()
  const root = cfg.effective_download_root || cfg.manual_download_root
  if (!root) return null
  return path.join(root, '.orighub', 'proxies')
}

const MEASURE = () => {
  const rect = (el) => {
    if (!el) return null
    const b = el.getBoundingClientRect()
    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      w: Math.round(b.width),
      h: Math.round(b.height),
      bottom: Math.round(b.bottom),
      right: Math.round(b.right),
    }
  }
  const q = (s) => document.querySelector(s)
  const cover = q('[data-testid="series-cover"]')
  const overview = q('[data-testid="series-overview"]')
  const meta = q('[data-testid="series-meta"]')
  const tags = q('[data-testid="series-hero-tags"]')
  const desc = q('[data-testid="episode-focus-desc"]')
  const grid = document.querySelector('[data-testid="series-detail"] .grid') ||
    [...document.querySelectorAll('.grid')].find((n) => n.className.includes('max-w-[1240px]'))
  return {
    vw: window.innerWidth,
    grid: rect(grid),
    cover: rect(cover),
    coverOrientation: overview?.getAttribute('data-cover-orientation'),
    // BUG-647：封面槽是**恒定纵图几何**，所以要分别量「槽」与「槽里的图」——
    // 只量槽会漏掉「横图贴顶、下方留白」这个用户真正看到的问题。
    coverImg: rect(cover ? cover.querySelector('img') : null),
    coverImgClass: (cover ? cover.querySelector('img') : null)?.className || '',
    coverBg: cover ? getComputedStyle(cover).backgroundColor : '',
    overview: rect(overview),
    meta: rect(meta),
    tags: rect(tags),
    desc: rect(desc),
    descToggle: Boolean(q('[data-testid="episode-desc-toggle"]')),
    sourceToggles: document.querySelectorAll('[data-testid="episode-source-toggle"]').length,
    altToggles: document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length,
    sourceText: (q('[data-testid="episode-source-info"]')?.textContent || '').trim(),
    altOpenFlags: [...document.querySelectorAll('[data-testid="episode-source-alt-actions"]')].map(
      (n) => n.closest('li')?.getAttribute('data-open'),
    ),
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const browser = await cdp.launch()
  const checks = []
  const notes = []
  const add = (id, ok, detail) => checks.push({ id, ok, detail })
  const pdir = await proxyDir()
  let planted = null

  try {
    const page = await browser.newPage()
    await page.conn.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1603, height: 1203, deviceScaleFactor: 1, mobile: false },
      { sessionId: page.sessionId },
    )
    await delay(300)
    await page.goto(APP_URL, { waitForRoot: true, settleMs: 2000 })

    /* ═══ 大窗口：C5 主栏上限 / C3 标签顺序 / C4 封面 ═══════════════ */
    await openSeries(page, SERIES_ID)
    const wide = await page.evaluate(MEASURE)
    await page.screenshot(path.join(OUT_DIR, 'wide-633.png'))

    add(
      'C5 主栏宽度 ≤ 1240 且居中（超出部分作为两侧冗余）',
      Boolean(wide.grid && wide.grid.w <= 1240 + 1 && wide.grid.w < wide.vw - 100),
      `grid.w=${wide.grid?.w} vw=${wide.vw}`,
    )

    add(
      'C3 标签行在说明之下（两者仍横向排列）',
      Boolean(wide.tags && wide.meta && wide.tags.y >= wide.meta.bottom - 1),
      `meta.bottom=${wide.meta?.bottom} tags.y=${wide.tags?.y}`,
    )

    if (wide.coverOrientation !== 'landscape') {
      notes.push(`C4 跳过：剧集 ${SERIES_ID} 封面不是横版（${wide.coverOrientation}），前提不成立`)
    } else {
      /**
       * C4 的契约在 BUG-647 变了（用户 2026-10-31 第 4 条：
       * 「横图需要上下位置居中，按纵图方式显示。空余地方+背景色」）。
       *
       * 旧判据（150×84、16:9 缩略图、在总览块内居中）已作废 —— 那正是「贴顶留白」
       * 的成因：按图片方向写两套几何，横图那套天生比竖图矮，换主图就跳布局。
       * 新判据是**几何与方向无关**：槽恒定 150 宽 9:16（≈267 高），图在槽内
       * 双向居中 + `object-contain` + 槽有底色（剩下的空白由底色补，不是白洞）。
       */
      const expectH = Math.round(((wide.cover?.w ?? 0) * 16) / 9)
      add(
        'C4a 封面槽仍是纵图几何：宽 150、高 ≈ 9:16（≈267）',
        Boolean(wide.cover) && wide.cover.w <= 152 && wide.cover.w >= 148 &&
          Math.abs((wide.cover.h ?? 0) - expectH) <= 4,
        `cover=${wide.cover?.w}x${wide.cover?.h} expectH≈${expectH} orientation=${wide.coverOrientation}`,
      )
      // 图在槽内双向居中（横图上下居中、竖图填满）—— 横向与纵向都 ±2px
      const dx = wide.coverImg && wide.cover
        ? Math.abs(wide.coverImg.x + wide.coverImg.w / 2 - (wide.cover.x + wide.cover.w / 2))
        : 999
      const dy = wide.coverImg && wide.cover
        ? Math.abs(wide.coverImg.y + wide.coverImg.h / 2 - (wide.cover.y + wide.cover.h / 2))
        : 999
      add(
        'C4b 图在槽内双向居中（横图上下居中，不再贴顶）',
        dx <= 2 && dy <= 2,
        `dx=${Math.round(dx)}px dy=${Math.round(dy)}px img=${wide.coverImg?.w}x${wide.coverImg?.h}`,
      )
      add(
        'C4c 等比缩放 object-contain（不是 object-cover 裁切）',
        /object-contain/.test(wide.coverImgClass) && !/object-cover/.test(wide.coverImgClass),
        `class="${String(wide.coverImgClass).slice(0, 80)}"`,
      )
      add(
        'C4d 空余处有底色（不是白洞）',
        /rgba?\(/.test(wide.coverBg) &&
          !/rgba\(0, 0, 0, 0\)/.test(wide.coverBg),
        `bg=${wide.coverBg}`,
      )
    }

    /* ── C4 反向证伪：① 宽度写 100% 必超 160；② 槽换回 16:9 高度必须塌到 ≈84 ── */
    const mutated = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-cover"]')
      if (!el) return null
      const before = el.getBoundingClientRect().width
      const beforeH = el.getBoundingClientRect().height
      const keep = el.getAttribute('style') || ''
      el.style.width = '100%'
      const after = el.getBoundingClientRect().width
      if (keep) el.setAttribute('style', keep)
      else el.removeAttribute('style')
      // 反向变异②：把纵图几何换成横图几何，高度必须跟着塌 —— 证明 C4a 量的是槽的
      // 真几何，而不是「恰好图有这么高」。
      el.style.aspectRatio = '16 / 9'
      const afterH = el.getBoundingClientRect().height
      if (keep) el.setAttribute('style', keep)
      else el.removeAttribute('style')
      return {
        before: Math.round(before),
        after: Math.round(after),
        beforeH: Math.round(beforeH),
        afterH: Math.round(afterH),
      }
    })
    add(
      'C4e 反向变异：宽度写回 width:100% 必超 160（判据有牙）',
      Boolean(mutated && mutated.after > 160 && mutated.after > mutated.before),
      `before=${mutated?.before} after=${mutated?.after}`,
    )
    add(
      'C4f 反向变异：槽换回 16:9 高度必塌到 ≈84（C4a 量的是槽几何）',
      Boolean(mutated && mutated.afterH < mutated.beforeH - 100),
      `h ${mutated?.beforeH}->${mutated?.afterH}`,
    )

    /* ═══ C1 / C2：编辑弹窗 ═══════════════════════════════════════ */
    await page.evaluate(() => document.querySelector('[data-testid="series-edit"]')?.click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="series-edit-panel"]'), {
      timeout: 8000,
    })
    const year = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-year-input"]')
      return el
        ? { type: el.getAttribute('type'), value: el.value, spin: el.type, tag: el.tagName }
        : null
    })
    add(
      'C2a 年份输入框无原生数字箭头（type=text）',
      year?.tag === 'INPUT' && year?.type === 'text' && year?.spin === 'text',
      `input.type=${year?.type} value="${year?.value}"`,
    )
    add(
      'C2b 年份空值默认填当前年',
      Number(year?.value) === new Date().getFullYear(),
      `value="${year?.value}" expect=${new Date().getFullYear()}`,
    )

    // 点遮罩（左上角空白区）—— 弹窗必须还在
    await page.evaluate(() => {
      const el = document.elementFromPoint(8, 8)
      el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await delay(400)
    const stillOpen = await page.evaluate(
      () => !!document.querySelector('[data-testid="series-edit-panel"]'),
    )
    add('C1a 点击弹窗外部不会关闭（表单不再静默丢失）', stillOpen, `panelStillOpen=${stillOpen}`)

    // 正向对照：取消仍然能关（否则就是「关不掉了」）
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('[data-testid="series-edit-panel"] button')]
      const cancel = btns.find((b) => (b.textContent || '').trim() === '取消')
      cancel?.click()
    })
    await delay(400)
    const closed = await page.evaluate(
      () => !document.querySelector('[data-testid="series-edit-panel"]'),
    )
    add('C1b 正向对照：「取消」仍可关闭', closed, `closed=${closed}`)

    /* ═══ C8：集介绍限高 + 展开 ═══════════════════════════════════ */
    const collapsed = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-focus-desc"]')
      const toggle = document.querySelector('[data-testid="episode-desc-toggle"]')
      return el
        ? {
            h: Math.round(el.getBoundingClientRect().height),
            toggle: !!toggle,
            // BUG-648：按钮已经在介绍标题右边，文案不该再自带省略号前缀
            // （「…展开」在标题右侧读起来像半句话）。同时必须**非空**：
            // 切成纯文字后若 i18n 键取不到，会退化成空按钮，那是另一种坏。
            toggleText: (toggle?.textContent || '').trim(),
          }
        : null
    })
    add(
      'C8a 长介绍折起后高度 ≤ 100 且给展开按钮',
      Boolean(collapsed && collapsed.h <= 100 && collapsed.toggle),
      `h=${collapsed?.h} toggle=${collapsed?.toggle}`,
    )
    add(
      'C8a2 展开按钮是纯文字：非空且不带「…」前缀（BUG-648）',
      Boolean(collapsed?.toggleText) &&
        !collapsed.toggleText.startsWith('…') &&
        !collapsed.toggleText.startsWith('...'),
      `text="${collapsed?.toggleText}"`,
    )
    await page.evaluate(() =>
      document.querySelector('[data-testid="episode-desc-toggle"]')?.click(),
    )
    await delay(400)
    const expanded = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-focus-desc"]')
      return el ? Math.round(el.getBoundingClientRect().height) : null
    })
    add(
      'C8b 点「…展开」后高度必须增长（旧实现无上限 ⇒ 前后同高）',
      expanded != null && collapsed != null && expanded > collapsed.h + 20,
      `collapsed=${collapsed?.h} expanded=${expanded}`,
    )

    /* ═══ C6 / C7：来源区块（多源剧集） ═══════════════════════════ */
    await openSeries(page, MULTI_SOURCE_SERIES)
    const src = await page.evaluate(MEASURE)
    await page.screenshot(path.join(OUT_DIR, 'sources-633.png'))

    add(
      'C7 来源块底部不再出现「合并自…」说明',
      !/合并自/.test(src.sourceText || ''),
      `sourceText="${(src.sourceText || '').slice(0, 40)}"`,
    )

    if (src.altToggles === 0) {
      notes.push(`C6 跳过：剧集 ${MULTI_SOURCE_SERIES} 当前分集没有备用源（前提不成立）`)
    } else {
      // 展开主版本：备用源各自的 data-open 不得跟着变
      await page.evaluate(() =>
        document.querySelector('[data-testid="episode-source-toggle"]')?.click(),
      )
      await delay(300)
      const after = await page.evaluate(MEASURE)
      add(
        'C6a 展开主版本不会连带展开备用源',
        after.altOpenFlags.length > 0 && after.altOpenFlags.every((f) => f === '0'),
        `altOpen=${JSON.stringify(after.altOpenFlags)}`,
      )
      const gotPath = await page.evaluate(
        () => !!document.querySelector('[data-testid="episode-source-primary-row"] [data-testid="episode-source-path"]'),
      )
      add('C6b 主版本展开后出现自己的路径行', gotPath, `primaryPath=${gotPath}`)

      // 展开某一个备用源：只有它自己 data-open=1
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('[data-testid="episode-source-alt-toggle"]')]
        btns[0]?.click()
      })
      await delay(300)
      const perAlt = await page.evaluate(MEASURE)
      add(
        'C6c 备用源各自展开（只有被点的那条 data-open=1）',
        perAlt.altOpenFlags[0] === '1' &&
          perAlt.altOpenFlags.slice(1).every((f) => f === '0'),
        `altOpen=${JSON.stringify(perAlt.altOpenFlags)}`,
      )
    }

    /* ═══ C9：转码失败可见 + 重建缓存 ═════════════════════════════ */
    const info = await episodeItemInfo(MULTI_SOURCE_SERIES)
    if (!pdir || !info || !info.hash) {
      notes.push(`C9 跳过：取不到代理目录或内容 hash（pdir=${pdir} info=${JSON.stringify(info)}）`)
    } else {
      const marker = path.join(pdir, `${info.hash}.failed.json`)
      fs.mkdirSync(pdir, { recursive: true })
      fs.writeFileSync(
        marker,
        JSON.stringify({ at: 1793000000, reason: 'ffmpeg exited: exit status 1 (verify fixture)' }),
      )
      planted = marker
      // 重新进入详情让探针再跑一次
      await page.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
      await openSeries(page, MULTI_SOURCE_SERIES)
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="episode-transcode-failed"]'),
        { timeout: 10000 },
      ).catch(() => {})
      const badge = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="episode-transcode-failed"]')
        return {
          present: !!el,
          text: (el?.textContent || '').trim(),
          title: el?.getAttribute('title') || '',
          rowDot: document.querySelectorAll('[data-testid="episode-play-state"][data-state="error"]').length,
        }
      })
      add(
        'C9a 转码失败在右栏标出（徽标 + 原因）',
        badge.present && badge.text.includes('转码失败') && badge.title.includes('exit status'),
        `text="${badge.text}" title="${badge.title.slice(0, 40)}"`,
      )
      add('C9b 选集行同步出问题状态灯', badge.rowDot >= 1, `dots=${badge.rowDot}`)

      await page.evaluate(() =>
        document.querySelector('[data-testid="episode-transcode-reset"]')?.click(),
      )
      await delay(1200)
      const afterReset = await page.evaluate(() => ({
        badge: !!document.querySelector('[data-testid="episode-transcode-failed"]'),
        dot: document.querySelectorAll('[data-testid="episode-play-state"][data-state="error"]').length,
      }))
      add(
        'C9c 点「重建缓存」后徽标与红点消失',
        // 必须先确认徽标真的出现过，否则「从来没出现」也会被算成「消失」（恒绿）
        badge.present && !afterReset.badge && afterReset.dot === 0,
        `before=${badge.present} badge=${afterReset.badge} dots=${afterReset.dot}`,
      )
      add(
        'C9d 重建缓存真的清掉了引擎侧失败标记',
        !fs.existsSync(marker),
        `markerExists=${fs.existsSync(marker)} (${marker})`,
      )
      planted = null
    }
    await page.screenshot(path.join(OUT_DIR, 'after-633.png'))
  } finally {
    // 夹具自己清干净：断言失败也不能把假标记留在用户库里
    if (planted) {
      try {
        fs.rmSync(planted, { force: true })
      } catch {
        /* ignore */
      }
    }
    await browser.close?.()
  }

  const fails = checks.filter((c) => !c.ok)
  for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
  for (const n of notes) console.log(`NOTE  ${n}`)
  console.log(`\n${checks.length - fails.length}/${checks.length} passed; shots -> ${OUT_DIR}`)
  process.exit(fails.length === 0 ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
