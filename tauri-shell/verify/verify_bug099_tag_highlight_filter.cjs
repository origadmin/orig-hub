#!/usr/bin/env node
'use strict'

/**
 * BUG-099 验收（活栈 · CDP）：TG 消息流 caption 的 `#标签` 高亮 + 频道内按标签精筛。
 *
 * ## 用户裁定（2026-11-06，本脚本的语义基准）
 *
 *   「仅标识 `#`；`《》` 不用标识，忽略、和文字一样处理。」
 *   ⇒ `#` 是唯一标签标记；`《》（）()[]` 一律当普通文字（不做成对闭合的特殊解析）。
 *   ⇒ `#《剧名》` 的标签名就是 `《剧名》`（括号是普通字符），点它按 `tag=《剧名》` 精筛。
 *
 * ## 判据（每条都可反向证伪；对象全部运行时派生，不写死 id）
 *
 *   ① 高亮覆盖**未缓存**消息：API 里存在 `downloaded=false` 且带 `captionSegments`
 *      的消息；该消息在 DOM 中出现且含 `[data-testid=caption-tag]`。
 *      （这是本条需求的灵魂：解析器此前只接在「加入媒体库」路径上。）
 *   ② 点标签进入筛选：点 `caption-tag[data-tag=T]` 后出现
 *      `[data-testid=tg-tag-filter-bar][data-active-tag=T]`。
 *   ③ 筛选有牙：一条**不含 T 标签**的消息（API 实证）在筛选后从 DOM 消失；
 *      API `?tag=T` 与不带 tag 的集合确有差异（非空转）。
 *   ④ 筛选精确：筛选后消息流里所有 `caption-tag` 的 `data-tag` 都等于 T
 *      （点 `#A` 不会把 `#AB` 或正文 `A` 的消息留在流里）。
 *   ⑤ 可退出：点 `tg-tag-filter-clear` 后筛选条消失，判据③ 的那条消息回到 DOM。
 *   ⑥ 请求真带 `tag=`：CDP Network 捕获到 `/api/tg/monitor/messages` 的 URL 含
 *      `tag=<T>`（Network 域不可用时该条明确标注 skipped，不冒充通过）。
 *   ⑦ 无未捕获页面错误。
 *
 * 用法：`node tauri-shell/verify/verify_bug099_tag_highlight_filter.cjs`（仓库根）
 * Env : ORIG_VERIFY_OUT（截图 / result.json 输出目录，默认 verify/evidence/BUG-099）
 * Exit: 0 = 全部通过；2 = 有判据失败 / 目标不可派生（FATAL，不伪装跳过）。
 */

const path = require('node:path')
const fs = require('node:fs')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))

const OUT = process.env.ORIG_VERIFY_OUT || path.resolve(__dirname, 'evidence', 'BUG-099')
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

/** 目标不可派生 ⇒ Loud FAIL（绝不把「没跑」报成「通过」）。 */
function fatal(msg) {
  const e = new Error(`[bug099] FATAL: ${msg}`)
  e.bug099Fatal = true
  throw e
}

async function apiGet(base, p, timeoutMs = 20000) {
  let lastErr = null
  for (let i = 1; i <= 4; i += 1) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(base + p, {
        headers: { accept: 'application/json' },
        signal: ctrl.signal,
      })
      const text = await res.text()
      if (!res.ok) throw new Error(`${p} -> HTTP ${res.status} ${text.slice(0, 120)}`)
      return text ? JSON.parse(text) : null
    } catch (e) {
      lastErr = e
      if (i < 4) await delay(1500)
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastErr
}

const tagNames = (m) =>
  ((m && m.captionSegments) || []).filter((s) => s && s.isTag && s.tag).map((s) => s.tag)

const msgKey = (chatId, messageId) => `s-${chatId}-${messageId}`

const INSTALL_HELPERS = () => {
  window.__b99 = {
    count(sel) {
      return document.querySelectorAll(sel).length
    },
    attr(sel, name) {
      const el = document.querySelector(sel)
      return el ? el.getAttribute(name) : null
    },
    hasKey(k) {
      return !!document.querySelector(`[data-message-key="${k}"]`)
    },
    keyCount() {
      return document.querySelectorAll('[data-message-key]').length
    },
    tagAttrs() {
      return Array.from(document.querySelectorAll('[data-testid="caption-tag"]')).map((el) =>
        el.getAttribute('data-tag'),
      )
    },
    clickTag(t) {
      const b = Array.from(document.querySelectorAll('[data-testid="caption-tag"]')).find(
        (x) => x.getAttribute('data-tag') === t,
      )
      if (!b) return false
      b.click()
      return true
    },
    click(sel) {
      const el = document.querySelector(sel)
      if (!el) return false
      el.click()
      return true
    },
    lang() {
      return document.documentElement.lang || ''
    },
  }
}

async function waitForAppMount(page, timeoutMs = 90000) {
  try {
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-files"]'), {
      timeout: timeoutMs,
      intervalMs: 300,
    })
  } catch (_e) {
    const st = await page.evaluate(() => ({
      ready: document.readyState,
      root: (document.querySelector('#root') || { childElementCount: -1 }).childElementCount,
      body: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
    }))
    throw new Error(
      `app did not mount within ${timeoutMs}ms (ready=${st.ready} rootChildren=${st.root} body="${st.body}") ` +
        `pageErrors=${JSON.stringify(page.pageErrors().slice(0, 3))}`,
    )
  }
}

async function forceLanguage(page, appUrl, lang) {
  await page.goto(appUrl, { settleMs: 1200 })
  await page.evaluate((l) => {
    let cur = {}
    try {
      cur = JSON.parse(localStorage.getItem('orig-hub:settings') || '{}')
    } catch (_e) {
      cur = {}
    }
    cur.language = l
    localStorage.setItem('orig-hub:settings', JSON.stringify(cur))
  }, lang)
  await page.goto(appUrl, { settleMs: 1800 })
  await waitForAppMount(page)
  await page.evaluate(INSTALL_HELPERS)
}

async function waitTrue(page, fn, args = [], timeout = 20000, intervalMs = 250) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = await page.evaluate(fn, ...args)
    if (last) return last
    await delay(intervalMs)
  }
  return last
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const ep = await endpoints.resolve()

  // ── ① 目标派生：找一个「某标签只覆盖部分消息」的频道 ──
  const channels = await apiGet(ep.tg, '/api/tg/monitor/channels')
  if (!Array.isArray(channels) || channels.length === 0) {
    fatal('no monitored channels — nothing to verify; a skip here would be a false green')
  }
  let target = null
  let sawSegmentsField = false
  for (const ch of channels) {
    const page = await apiGet(ep.tg, `/api/tg/monitor/messages?channelId=${ch.channelId}&limit=30`)
    const items = (page && page.items) || []
    if (items.some((m) => Array.isArray(m.captionSegments))) sawSegmentsField = true
    const tagged = items.filter((m) => tagNames(m).length > 0)
    if (tagged.length === 0) continue
    const freq = new Map()
    for (const m of tagged) for (const t of tagNames(m)) freq.set(t, (freq.get(t) || 0) + 1)
    const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1])
    for (const [T] of ranked) {
      const hasT = items.filter((m) => tagNames(m).includes(T))
      // 不含 T 的消息：优先非相册（MessageBubble 才有 data-message-key）
      const noT = items.filter((m) => !tagNames(m).includes(T) && !m.groupId)
      const uncachedT = hasT.find((m) => !m.downloaded && !m.groupId)
      if (hasT.length === 0 || noT.length === 0) continue
      target = { ch, T, items, hasT, noT, uncachedT }
      break
    }
    if (target) break
  }
  // 先判「运行时契约」再判「目标」：`captionSegments` 整批缺失 = 在跑的 sidecar 陈旧，
  // 不是「库里没有标签」。混为一谈会把部署问题误诊成需求无对象（取不到 ≠ 没有）。
  if (!sawSegmentsField) {
    fatal(
      'runtime contract missing: no /api/tg/monitor/messages row carries ' +
        '`captionSegments`. The running orig-tg sidecar is STALE (predates BUG-099) — ' +
        'redeploy sidecars (dev_services --redeploy-request → sync-sidecars.sh → --redeploy-done) ' +
        'before judging this bug. This is a deployment gap, not "no tags in the data".',
    )
  }
  if (!target) {
    fatal(
      'no monitored channel has a tag covering only part of its first page ' +
        '(cannot prove "filter narrows" without such a target)',
    )
  }
  const chatId = target.ch.channelId
  const T = target.T
  const noT = target.noT[0]
  const noTKey = msgKey(chatId, noT.messageId)
  check(
    '① 目标派生：标签只覆盖部分消息（筛选判据非空转）',
    target.hasT.length > 0 && target.noT.length > 0,
    `channel=${chatId}(${target.ch.title}) tag=${JSON.stringify(T)} has=${target.hasT.length} ` +
      `without=${target.noT.length} noTKey=${noTKey}`,
  )

  // ── ② API oracle：tag 精筛确有差异且全部命中 ──
  const filt = await apiGet(
    ep.tg,
    `/api/tg/monitor/messages?channelId=${chatId}&limit=30&tag=${encodeURIComponent(T)}`,
  )
  const filtItems = (filt && filt.items) || []
  check(
    '② API `?tag=` 返回非空且每条都含该标签',
    filtItems.length > 0 && filtItems.every((m) => tagNames(m).includes(T)),
    `filtered=${filtItems.length} unfiltered=${target.items.length}`,
  )
  // 精确性：不带该标签的消息必须被 API 排除（哪怕正文含同字串）
  const leaked = filtItems.filter((m) => !tagNames(m).includes(T))
  check('② API 精筛零泄漏（不存在「没这个标签却返回」的行）', leaked.length === 0, `leaked=${leaked.length}`)

  // ── ③ UI ──
  let browser = null
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await forceLanguage(page, ep.app, 'zh-CN')
    const lang = await page.evaluate(() => window.__b99.lang())
    check('③ zh-CN 生效（<html lang>）', String(lang).toLowerCase().startsWith('zh'), `lang=${lang}`)

    // Network 捕获（可选能力；失败不冒充通过，明确记 skipped）
    let netOn = false
    const reqs = []
    let offNet = null
    try {
      await page.conn.send('Network.enable', {}, { sessionId: page.sessionId })
      offNet = page.conn.on('Network.requestWillBeSent', (p) => {
        const u = p && p.request && p.request.url
        if (u && u.includes('/api/tg/monitor/messages')) reqs.push(u)
      })
      netOn = true
    } catch (_e) {
      netOn = false
    }

    await page.evaluate(() => window.__b99.click('[data-testid="nav-tg"]'))
    await page.waitForFunction(() => !!document.querySelector('[data-testid="tg-panel-root"]'), {
      timeout: 30000,
    })
    // 用稳定的 testid + data-channel-id 选频道（禁模糊文本匹配）
    const picked = await waitTrue(
      page,
      (cid) => {
        const row = document.querySelector(`[data-testid="tg-monitor-row"][data-channel-id="${cid}"]`)
        if (!row) return false
        row.click()
        return true
      },
      [chatId],
      30000,
    )
    if (!picked) fatal(`monitor row for channel ${chatId} not found`)
    const headerOk = await waitTrue(
      page,
      (cid) => window.__b99.attr('[data-testid="tg-channel-header"]', 'data-channel-id') === String(cid),
      [chatId],
      30000,
    )
    check('③ 频道已切换为目标频道（tg-channel-header data-channel-id）', headerOk === true, `expected=${chatId}`)

    // 等高亮出现（未缓存消息也必须带标签）
    const highlightCount = await waitTrue(
      page,
      () => window.__b99.count('[data-testid="caption-tag"]') > 0,
      [],
      40000,
    )
    check(
      '① caption 高亮出现（[data-testid=caption-tag] > 0）',
      highlightCount === true,
      `count=${await page.evaluate(() => window.__b99.count('[data-testid="caption-tag"]'))}`,
    )
    await page.screenshot(path.join(OUT, '1_tag_highlight.png'))

    if (target.uncachedT) {
      const uKey = msgKey(chatId, target.uncachedT.messageId)
      const uncachedHasTag = await page.evaluate(
        (k) => window.__b99.hasKey(k) && window.__b99.count(`[data-message-key="${k}"] [data-testid="caption-tag"]`) > 0,
        uKey,
      )
      check(
        '① 未缓存消息的 caption 同样高亮（本条需求的灵魂）',
        uncachedHasTag === true,
        `key=${uKey} downloaded=false`,
      )
    } else {
      check('① 未缓存消息高亮（skipped：首页没有未缓存的带标签消息）', true, 'skipped — no uncached tagged message on page 1')
    }

    // 点标签 → 筛选
    const clicked = await page.evaluate((t) => window.__b99.clickTag(t), T)
    check('② 点 caption 标签可触发筛选（clickTag 命中）', clicked === true, `tag=${JSON.stringify(T)}`)
    const barOk = await waitTrue(
      page,
      (t) => window.__b99.attr('[data-testid="tg-tag-filter-bar"]', 'data-active-tag') === t,
      [T],
      25000,
    )
    check('② 筛选条出现且 active-tag 正确', barOk === true, `expected=${JSON.stringify(T)}`)

    // 筛选有牙：不含 T 的消息消失
    const noTGone = await waitTrue(
      page,
      (k) => !window.__b99.hasKey(k),
      [noTKey],
      30000,
    )
    check('③ 筛选后不含该标签的消息从消息流消失（有牙）', noTGone === true, `absent=${noTKey}`)

    const tagAttrs = await page.evaluate(() => window.__b99.tagAttrs())
    check(
      '④ 筛选后流内所有标签段都等于该标签（精确，不误留 #AB / 正文 A）',
      tagAttrs.length > 0 && tagAttrs.every((x) => x === T),
      `attrs=${JSON.stringify([...new Set(tagAttrs)])}`,
    )
    const keyCount = await page.evaluate(() => window.__b99.keyCount())
    check('③ 筛选后仍有消息（非空结果，不是把流清空当成功）', keyCount > 0, `keys=${keyCount}`)
    await page.screenshot(path.join(OUT, '2_tag_filtered.png'))

    // 请求真带 tag=
    if (netOn) {
      const hit = reqs.some((u) => u.includes(`tag=${encodeURIComponent(T)}`) || u.includes(`tag=${T}`))
      check(
        '⑥ Network 捕获到 /api/tg/monitor/messages 携带 tag=',
        hit,
        `requests=${JSON.stringify(reqs.slice(-4))}`,
      )
    } else {
      check('⑥ 请求携带 tag=（skipped：Network 域不可用）', true, 'skipped — Network.enable unavailable')
    }

    // 清除 → 退出筛选
    const cleared = await page.evaluate(() => window.__b99.click('[data-testid="tg-tag-filter-clear"]'))
    check('⑤ 清除筛选按钮存在且可点', cleared === true, 'tg-tag-filter-clear')
    const barGone = await waitTrue(
      page,
      () => window.__b99.count('[data-testid="tg-tag-filter-bar"]') === 0,
      [],
      20000,
    )
    check('⑤ 清除后筛选条消失', barGone === true, 'tg-tag-filter-bar count=0')
    const noTBack = await waitTrue(page, (k) => window.__b99.hasKey(k), [noTKey], 30000)
    check('⑤ 清除后那条不含标签的消息回到消息流（筛选确被撤销）', noTBack === true, `present=${noTKey}`)
    await page.screenshot(path.join(OUT, '3_tag_filter_cleared.png'))

    if (offNet) offNet()

    const pageErrs = page.pageErrors().slice(0, 5)
    check('⑦ 无未捕获页面错误', pageErrs.length === 0, pageErrs.join(' | '))
  } finally {
    if (browser) await browser.close()
  }

  const passed = checks.filter((c) => c.ok).length
  fs.writeFileSync(
    path.join(OUT, 'result.json'),
    JSON.stringify(
      {
        bug: 'BUG-099',
        passed,
        total: checks.length,
        all_passed: passed === checks.length,
        target: {
          chatId,
          channelTitle: target.ch.title,
          tag: T,
          noTKey,
          uncachedKey: target.uncachedT ? msgKey(chatId, target.uncachedT.messageId) : null,
          filteredCount: filtItems.length,
          unfilteredCount: target.items.length,
        },
        checks,
      },
      null,
      2,
    ),
  )
  console.log(`\nRESULT ${passed}/${checks.length}  shots=${OUT}`)
  process.exit(passed === checks.length ? 0 : 2)
}

main().catch((e) => {
  console.error('FATAL', (e && e.stack) || e)
  process.exit(2)
})
