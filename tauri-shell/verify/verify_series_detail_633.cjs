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
 *   · C4e/C4f 把槽几何推离声明值（按方向选变异方向，相对比例作阈值）
 *     —— 证明 C4a/C4a2 量的是槽的真几何与真声明比例，不是恒绿；
 *   · C5b 把 `max-width:1240px` 装回去，宽度必被压缩 —— 证明 C5 量的是真宽度；
 *   · C6 主版本 toggle 只能改自己那一行（`data-open` 不动）—— 旧实现一颗 state 管全部；
 *   · C8b/C8c 折起有限高且被裁、展开后 max-height 变 none 且不再裁
 *     —— 旧实现无上限 ⇒ 折起态 `max-height` 恒 `none`，必败；
 *   · C9 徽标与标记文件同生同灭（先植入标记、点重建、再读盘），原因必须**直出**。
 *
 * ## 判据的契约版本（改断言前先看这里，别把已推翻的旧裁定当回归）
 *   · C4 → BUG-695（2026-11-02「默认应该也是横向」）：槽随主图方向换形，
 *     横素材整宽、竖素材 150 窄栏；**不是** BUG-647 的「槽恒 9:16」。
 *   · C5 → BUG-800（2026-11-04「本页不该固定宽度居中」）：主栏铺满，
 *     **不是** BUG-639 的 `max-w-[1240px] + mx-auto`。
 *   · C6 → BUG-675（2026-11-02「第三栏所有功能都在展开中」）：备用源第三栏
 *     仅展开态渲染 ⇒ 展开态只能从 `<li data-open>` 读，不能从 actions 元素读。
 *   · C9 → BUG-710 C2（「原因必须直出，不能只藏在 title 里」）：原因在独立 span。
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
  /**
   * BUG-841：主栏容器 BUG-800 已从 `max-w-[1240px] + mx-auto` 改为
   * `w-full` 铺满（用户 2026-11-04 裁定：本页不该固定宽度居中）。旧选择器
   * `[data-testid="series-detail"] .grid` / `.max-w-[1240px]` 已取不到任何元素，
   * `grid.w` 恒 undefined —— 断言因此在测量一个不存在的容器。
   */
  const layout = q('[data-testid="series-detail-layout"]')
  return {
    vw: window.innerWidth,
    layout: rect(layout),
    // 「不套固定上限」的唯一直接证据：计算样式里没有 max-width。
    layoutMaxW: layout ? getComputedStyle(layout).maxWidth : '',
    cover: rect(cover),
    coverOrientation: overview?.getAttribute('data-cover-orientation'),
    // 槽的声明比例（BUG-695：槽形随主图方向变，比例由组件写在 `data-cover-ratio`）。
    coverRatioAttr: cover ? Number(cover.getAttribute('data-cover-ratio')) || 0 : 0,
    coverRatioStyle: cover ? getComputedStyle(cover).aspectRatio : '',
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
    // BUG-841：展开/折起要量的不是「涨了多少像素」，而是「限高裁切有没有解除」。
    descClientH: desc ? desc.clientHeight : 0,
    descScrollH: desc ? desc.scrollHeight : 0,
    descMaxH: desc ? getComputedStyle(desc).maxHeight : '',
    sourceToggles: document.querySelectorAll('[data-testid="episode-source-toggle"]').length,
    altToggles: document.querySelectorAll('[data-testid="episode-source-alt-toggle"]').length,
    sourceText: (q('[data-testid="episode-source-info"]')?.textContent || '').trim(),
    /**
     * BUG-841：备用源行的展开态必须从 **toggle（恒渲染）** 所在的 `<li data-open>`
     * 去读，不能从 `episode-source-alt-actions` 去读 —— BUG-675（用户 2026-11-02
     * 「第三栏所有功能都在展开中，这是强制要求的」）规定那一栏只在展开态渲染，
     * 于是折叠态下旧载体恒为空数组，C6a 变成恒红（且测不到任何东西）。
     */
    altRowOpenFlags: [
      ...document.querySelectorAll('[data-testid="episode-source-alt-toggle"]'),
    ].map((n) => n.closest('li')?.getAttribute('data-open')),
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

    /**
     * C5 的契约在 BUG-800 变了（用户 2026-11-04 裁定 supersede）：
     * 「其他所有功能模块页面都是 100% 宽度适配，本页不该固定宽度居中」
     * ⇒ 撤除 BUG-639 的 `max-w-[1240px] + mx-auto`。BUG-639 仍然有效的部分
     * （「正文别被拉成火车轨」）已下沉到文本层限宽（`episode-desc-zone`），
     * 不该再用整块布局的固定宽度来守护。
     *
     * 所以判据改为量两件与像素无关的事实：① 主栏真的随窗口铺满；
     * ② 计算样式里**不存在** max-width 上限。旧断言（≤1240 且居中）在当前
     * 实现下必红，且它量的 `.grid` 容器在 BUG-800 后已不存在（恒 undefined）。
     */
    add(
      'C5 主栏随窗口铺满、无固定宽度上限（BUG-800 已撤销居中限宽）',
      Boolean(wide.layout) && wide.layout.w >= wide.vw * 0.6 && wide.layoutMaxW === 'none',
      `layout.w=${wide.layout?.w} vw=${wide.vw} max-width=${wide.layoutMaxW}`,
    )

    /* C5 反向证伪：把上限装回去，宽度必须真的被压到 1240 —— 证明 C5 量的是真几何，
       而不是「容器只要存在就绿」。旧实现本来就有 max-w ⇒ 变异前后同宽 ⇒ 必红。 */
    const limitMut = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="series-detail-layout"]')
      if (!el) return null
      const before = Math.round(el.getBoundingClientRect().width)
      const keep = el.getAttribute('style') || ''
      el.style.maxWidth = '1240px'
      const after = Math.round(el.getBoundingClientRect().width)
      if (keep) el.setAttribute('style', keep)
      else el.removeAttribute('style')
      return { before, after }
    })
    if (!limitMut || limitMut.before <= 1241) {
      notes.push(
        `C5b 跳过：窗口太窄，装回 1240 上限不会压缩布局（before=${limitMut?.before}）`,
      )
    } else {
      add(
        'C5b 反向变异：装回 max-w:1240px 必被压到 ≤1241（C5 判据有牙）',
        limitMut.after <= 1241 && limitMut.after < limitMut.before - 20,
        `w ${limitMut.before}->${limitMut.after}`,
      )
    }

    add(
      'C3 标签行在说明之下（两者仍横向排列）',
      Boolean(wide.tags && wide.meta && wide.tags.y >= wide.meta.bottom - 1),
      `meta.bottom=${wide.meta?.bottom} tags.y=${wide.tags?.y}`,
    )

    if (!wide.cover) {
      notes.push(`C4 跳过：未找到封面槽（series-cover），剧集 ${SERIES_ID}`)
    } else {
      /**
       * C4 的契约在 BUG-695 又变了一次（用户 2026-11-02 第 3 条原话：
       * 「主栏横向图片 … 这不符合需求. 是没有识别到还是什么? 默认应该也是横向.」）。
       *
       * BUG-647 曾把槽**恒钉**成 150 宽的 9:16（为「换图不跳」），横图只能
       * `object-contain` 塞进去 ⇒ 上下两条底色空条，用户判「一张横图被塞进竖相框」。
       * BUG-695 推翻它，改为**槽随主图方向换形**：
       *   · 竖素材（h > w）⇒ 槽 150×267 在左、信息在右；
       *   · 横素材 ⇒ 槽整宽 16:9 在上、信息在下，图铺满无黑边。
       *
       * 因此判据不能再写死 150×267（那是 BUG-647 的值，横素材下必红 —— 本轮 7 红之一）。
       * 现在量的是两件与具体像素无关的事实：
       *   ① 槽形与该方向应有的形态一致（横 ⇒ 整宽；竖 ⇒ 150 窄栏）；
       *   ② 槽的实测宽高比 == 组件声明的 `data-cover-ratio`（声明了没生效也会被抓）。
       */
      const coverW = wide.cover.w
      const coverH = wide.cover.h
      const ratio = wide.coverRatioAttr
      const ratioErr = ratio > 0 && coverH > 0 ? Math.abs(coverW / coverH - ratio) / ratio : 1
      const isLandscape = wide.coverOrientation === 'landscape'

      add(
        isLandscape
          ? 'C4a 横素材封面槽整宽（BUG-695：槽随方向换形，不再塞进竖相框）'
          : 'C4a 竖素材封面槽为 150 窄栏（左侧竖形）',
        isLandscape
          ? coverW >= (wide.overview?.w ?? Infinity) - 2
          : coverW >= 148 && coverW <= 152,
        `cover=${coverW}x${coverH} overview.w=${wide.overview?.w} orientation=${wide.coverOrientation}`,
      )
      add(
        'C4a2 槽的实测宽高比 == 声明比例 data-cover-ratio（未被内容撑开）',
        ratio > 0 && ratioErr <= 0.02,
        `ratioAttr=${ratio} actual=${(coverH > 0 ? coverW / coverH : 0).toFixed(3)} err=${(ratioErr * 100).toFixed(1)}%`,
      )
      // 图在槽内双向居中（横图上下居中、竖图填满）—— 横向与纵向都 ±2px
      const dx = wide.coverImg
        ? Math.abs(wide.coverImg.x + wide.coverImg.w / 2 - (wide.cover.x + wide.cover.w / 2))
        : 999
      const dy = wide.coverImg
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

    /* ── C4 反向证伪：把槽的几何推离声明值，实测必须跟着变 ──
       BUG-841：旧的两条变异（width:100% 必超 160 / 换 16:9 必塌到 84）是 BUG-647
       「槽恒 9:16」时代的判据，槽改随方向换形后它们**变异都不再生效**
       （横槽本来就整宽、本来就不是 16:9 ⇒ 改前改后同值），于是变成恒红/恒绿。
       现在按方向挑变异方向，且用**相对比例**而非绝对像素做阈值：
         · 横槽：宽改 150px ⇒ 必缩到 <70%；比例改 9:16 ⇒ 高必涨 >1.5 倍；
         · 竖槽：宽改 100% ⇒ 必涨 >1.5 倍；比例改 16:9 ⇒ 高必跌 <80%。
       旧实现（槽恒 150×267 却报横素材）下两条变异都无变化 ⇒ 必红，牙齿仍在。 */
    const mutated = await page.evaluate((landscape) => {
      const el = document.querySelector('[data-testid="series-cover"]')
      if (!el) return null
      const keep = el.getAttribute('style') || ''
      const restore = () => {
        if (keep) el.setAttribute('style', keep)
        else el.removeAttribute('style')
      }
      const r0 = el.getBoundingClientRect()
      const before = Math.round(r0.width)
      const beforeH = Math.round(r0.height)
      let after
      let afterH
      if (landscape) {
        // ① 整宽的横槽改成 150 窄栏 ⇒ 宽度必须缩
        el.style.width = '150px'
        after = Math.round(el.getBoundingClientRect().width)
        restore()
        // ② 横比例改成 9:16 ⇒ 高度必须涨（314 宽 ⇒ ≈558）
        el.style.aspectRatio = '9 / 16'
        afterH = Math.round(el.getBoundingClientRect().height)
        restore()
      } else {
        el.style.width = '100%'
        after = Math.round(el.getBoundingClientRect().width)
        restore()
        el.style.aspectRatio = '16 / 9'
        afterH = Math.round(el.getBoundingClientRect().height)
        restore()
      }
      return { before, after, beforeH, afterH, landscape }
    }, wide.coverOrientation === 'landscape')
    add(
      wide.coverOrientation === 'landscape'
        ? 'C4e 反向变异：横槽写死 150px 必缩到 <70% 宽（C4a 量的是真几何）'
        : 'C4e 反向变异：竖槽写回 width:100% 必胀到 >1.5 倍（C4a 量的是真几何）',
      Boolean(mutated) &&
        mutated.after > 0 &&
        (mutated.landscape
          ? mutated.after < mutated.before * 0.7
          : mutated.after > mutated.before * 1.5),
      `w ${mutated?.before}->${mutated?.after}（${mutated?.landscape ? '横槽' : '竖槽'}）`,
    )
    add(
      wide.coverOrientation === 'landscape'
        ? 'C4f 反向变异：横槽比例改 9:16 高度必涨 >1.5 倍（C4a2 量的是声明比例）'
        : 'C4f 反向变异：竖槽比例改 16:9 高度必跌到 <80%（C4a2 量的是声明比例）',
      Boolean(mutated) &&
        mutated.afterH > 0 &&
        (mutated.landscape
          ? mutated.afterH > mutated.beforeH * 1.5
          : mutated.afterH < mutated.beforeH * 0.8),
      `h ${mutated?.beforeH}->${mutated?.afterH}（${mutated?.landscape ? '横槽' : '竖槽'}）`,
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
            // BUG-841：判断「真的被限高裁掉了」不能只看高度 —— 要看限高是否生效
            // （computed max-height 有限值）且内容确实超出（scrollHeight > clientHeight）。
            clientH: el.clientHeight,
            scrollH: el.scrollHeight,
            maxH: getComputedStyle(el).maxHeight,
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
      return el
        ? {
            h: Math.round(el.getBoundingClientRect().height),
            clientH: el.clientHeight,
            scrollH: el.scrollHeight,
            maxH: getComputedStyle(el).maxHeight,
          }
        : null
    })
    /**
     * BUG-841：「展开」要断的语义是**限高裁切被解除**，不是「高度涨了 20px」。
     * 旧断言（`expanded > collapsed.h + 20`）把「介绍必然明显被裁」当成了前提：
     * 本机实测该集介绍 135 字、scrollHeight 只比 clamp 多 6px（96 → 102），
     * 于是展开只涨 6px —— 功能完全正确，断言却红。
     * 现在量三件与文案长度无关的事实：折叠态确实有限高且确实被裁；
     * 展开后 max-height 变 none、且 clientHeight == scrollHeight（不再裁）。
     */
    const clampPx = collapsed ? parseFloat(collapsed.maxH) : NaN
    add(
      'C8b 折起态：限高生效且内容确实被裁（max-height 有限值 + scrollHeight 溢出）',
      Boolean(collapsed) &&
        Number.isFinite(clampPx) &&
        clampPx <= 100 &&
        collapsed.scrollH > collapsed.clientH,
      `max-height=${collapsed?.maxH} client=${collapsed?.clientH} scroll=${collapsed?.scrollH}`,
    )
    add(
      'C8c 点「展开」后限高被移除且不再裁切（旧实现无上限 ⇒ max-height 恒 none，必红）',
      Boolean(expanded) &&
        expanded.maxH === 'none' &&
        Math.abs(expanded.scrollH - expanded.clientH) <= 2 &&
        expanded.h >= (collapsed?.h ?? Infinity) - 1,
      `max-height=${expanded?.maxH} client=${expanded?.clientH} scroll=${expanded?.scrollH} h=${collapsed?.h}->${expanded?.h}`,
    )

    /* C8d 判据自检：折回后再把限高摘掉（= 旧实现「介绍无上限」），C8b 必须不再成立。
       这条让「C8b 有牙」成为每次跑批都自证的事实，而不是写在注释里的说法。 */
    await page.evaluate(() =>
      document.querySelector('[data-testid="episode-desc-toggle"]')?.click(),
    )
    await delay(250)
    const noClamp = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="episode-focus-desc"]')
      if (!el) return null
      const keep = el.getAttribute('style') || ''
      el.style.maxHeight = 'none'
      const out = {
        maxH: getComputedStyle(el).maxHeight,
        clientH: el.clientHeight,
        scrollH: el.scrollHeight,
      }
      if (keep) el.setAttribute('style', keep)
      else el.removeAttribute('style')
      return out
    })
    const noClampPx = noClamp ? parseFloat(noClamp.maxH) : NaN
    add(
      'C8d 判据自检：摘掉限高（等于旧实现无上限）后 C8b 必失败（有牙）',
      !(
        Boolean(noClamp) &&
        Number.isFinite(noClampPx) &&
        noClampPx <= 100 &&
        noClamp.scrollH > noClamp.clientH
      ),
      `max-height=${noClamp?.maxH} client=${noClamp?.clientH} scroll=${noClamp?.scrollH}`,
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
      /**
       * BUG-841：展开态载体换成 `episode-source-alt-toggle` 所在的 `<li data-open>`。
       * 旧载体 `episode-source-alt-actions` 受 BUG-675 约束（用户 2026-11-02
       * 「第三栏所有功能都在展开中，这是强制要求的」）只在展开态渲染，
       * 于是折叠态下它恒为空数组 ⇒ 这条断言恒红，且根本没在测「连带展开」。
       */
      add(
        'C6a 展开主版本不会连带展开备用源',
        after.altRowOpenFlags.length > 0 && after.altRowOpenFlags.every((f) => f === '0'),
        `altOpen=${JSON.stringify(after.altRowOpenFlags)}`,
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
        perAlt.altRowOpenFlags[0] === '1' &&
          perAlt.altRowOpenFlags.slice(1).every((f) => f === '0'),
        `altOpen=${JSON.stringify(perAlt.altRowOpenFlags)}`,
      )

      /* C6d 判据自检：把一条备用源强置为展开（= 旧实现「一颗 state 管全部」的后果），
         C6a 必须不再成立 —— 让 C6a 的牙齿每次跑批自证。 */
      const c6d = await page.evaluate(() => {
        const li = document.querySelector('[data-testid="episode-source-alt-toggle"]')?.closest('li')
        if (!li) return null
        const keep = li.getAttribute('data-open')
        li.setAttribute('data-open', '1')
        const flags = [
          ...document.querySelectorAll('[data-testid="episode-source-alt-toggle"]'),
        ].map((n) => n.closest('li')?.getAttribute('data-open'))
        if (keep === null) li.removeAttribute('data-open')
        else li.setAttribute('data-open', keep)
        return { flags }
      })
      add(
        'C6d 判据自检：把备用源置为展开后 C6a 必失败（有牙）',
        Boolean(c6d) && !(c6d.flags.length > 0 && c6d.flags.every((f) => f === '0')),
        `altOpen=${JSON.stringify(c6d?.flags)}`,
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
        const reason = document.querySelector('[data-testid="episode-transcode-reason"]')
        return {
          present: !!el,
          text: (el?.textContent || '').trim(),
          title: el?.getAttribute('title') || '',
          // BUG-841：原因在 BUG-710 C2 之后是**独立直出的 span**（`episode-transcode-reason`），
          // 不再挂在徽标的 `title` 上 —— 用户原话那条要求是「原因必须直出，不能只藏在
          // title 里」。旧断言查 badge.title 因此恒空，属判据过期，不是功能缺失。
          reason: (reason?.textContent || '').trim(),
          reasonTitle: reason?.getAttribute('title') || '',
          rowDot: document.querySelectorAll('[data-testid="episode-play-state"][data-state="error"]').length,
        }
      })
      add(
        'C9a 转码失败在右栏标出（徽标 + 原因直出，BUG-710 C2）',
        badge.present && badge.text.includes('转码失败') && badge.reason.includes('exit status'),
        `text="${badge.text}" reason="${badge.reason.slice(0, 40)}" title="${badge.title.slice(0, 40)}"`,
      )
      /* C9e 判据自检：原因必须**不在** `title` 上（BUG-710 C2 明令「不能只藏在 title 里」）。
         若哪天有人把原因挪回 title、去掉直出 span，C9a 会红，这条也会红 —— 双向钉死形态。 */
      add(
        'C9e 判据自检：原因确实不在徽标 title 上（回退成「只藏 title」必红）',
        badge.present && badge.title === '' && badge.reason !== '',
        `title="${badge.title}" reasonLen=${badge.reason.length}`,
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
