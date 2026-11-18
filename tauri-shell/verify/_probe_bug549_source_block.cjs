#!/usr/bin/env node
'use strict'
/**
 * BUG-549 探针（只读）：剧集详情右栏「来源块」四段信息是否齐全。
 *
 * 用户 2026-10-29（文件管理）：
 *   「来源hash仍然没有显示，文件唯一性证明无法判断，无法确认一致性，逻辑错误，
 *     实现错误，屡教不改。文件信息缺失，无法确认文件位置、文件数据。
 *     单文件多源支持不清楚是否完整，同一hash的文件来源可能不一样，
 *     可能不同频道被入库了，对应不同的消息。」
 *
 * 判据（与 docs/bugs/BUG-549.md 一致）：
 *   ① 有 hash 的来源行：`episode-source-fingerprint` 文本匹配 `^内容 [0-9a-f]{12}$`
 *   ② 无 hash 的行：文本 = 「hash 未计算」，且**任何**来源行都不出现 `#<纯数字>`
 *      冒充指纹
 *   ③ `episode-source-path` 存在，且与页面内 `GET /api/media/item/:id` 的
 *      `filePath` 逐字符相同（同一口径，不各算一份）
 *   ④ 画质串 `episode-source-quality` 只含大小/分辨率/码率/时长，缺项不补 0
 *   ⑤ TG 来源行 `episode-source-origin` 含 `#<消息号>`（频道名可能缺失，不强制）
 *   ⑥ 多源：同 hash 出现「同一内容 N 个来源」，异 hash 出现「不同内容」
 *   ⑦ 反向证伪：仍只显示 `#itemId` / 无路径 / 无来源坐标 ⇒ FAIL
 *
 * 前置：dev server（默认 5180）。若本机没有「有来源的剧集」，输出 skip 并 exit 0
 * —— 那不是 PASS，需用户在本机构造数据后重跑。
 *
 * 用法：
 *   node _probe_bug549_source_block.cjs            # 逐个剧集找第一个有来源的
 *   SERIES_INDEX=3 node _probe_bug549_source_block.cjs
 */
const path = require('node:path')
const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

/** 页面内读来源块四段（不碰网络，纯 DOM）。 */
function readSourceBlock() {
  const fp = (el) => (el ? (el.textContent || '').trim() : null)
  const rows = []
  const primary = document.querySelector('[data-testid="episode-source-info"] [data-item-id]')
  const altLis = [
    ...document.querySelectorAll('[data-testid="episode-source-info"] ul li[data-item-id]'),
  ]
  const push = (el, isPrimary) => {
    if (!el) return
    rows.push({
      isPrimary,
      itemId: Number(el.getAttribute('data-item-id')),
      fingerprint: fp(el.querySelector('[data-testid="episode-source-fingerprint"], [data-testid="episode-source-fingerprint-alt"]')),
      path: fp(el.querySelector('[data-testid="episode-source-path"], [data-testid="episode-source-path-alt"]')),
      pathTitle: (() => {
        const p = el.querySelector('[data-testid="episode-source-path"], [data-testid="episode-source-path-alt"]')
        return p ? p.getAttribute('title') : null
      })(),
      origin: fp(el.querySelector('[data-testid="episode-source-origin"], [data-testid="episode-source-origin-alt"]')),
      quality: fp(el.querySelector('[data-testid="episode-source-quality"], [data-testid="episode-source-quality-alt"]')),
    })
  }
  push(primary, true)
  for (const li of altLis) push(li, false)
  const rel = document.querySelector('[data-testid="episode-source-relation"]')
  return { rows, relation: fp(rel) }
}

async function openSeriesDetail(page) {
  for (let i = 0; i < 3; i++) {
    try {
      await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
      break
    } catch (e) {
      if (i === 2) throw e
      await delay(2000)
    }
  }
  const ok = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="nav-series"]')
    if (!el) return false
    el.click()
    return true
  })
  if (!ok) throw new Error('nav-series not found')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="series-card"]').length > 0,
    { timeout: 30000 },
  )
  await delay(1200)
}

async function main() {
  const browser = await cdp.launch()
  const fails = []
  const notes = []
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await openSeriesDetail(page)

    const total = await page.evaluate(
      () => document.querySelectorAll('[data-testid="series-card"]').length,
    )
    const forced = process.env.SERIES_INDEX != null ? Number(process.env.SERIES_INDEX) : null
    const order = forced != null ? [forced] : [...Array(total).keys()]

    let block = null
    let usedIndex = null
    for (const i of order) {
      await page.evaluate((idx) => {
        const cards = [...document.querySelectorAll('[data-testid="series-card"]')]
        cards[Math.min(idx, cards.length - 1)].click()
      }, i)
      // 有界等待：等到右栏出现（而不是固定 sleep）
      let ready = false
      for (let t = 0; t < 40; t++) {
        ready = await page.evaluate(
          () => !!document.querySelector('[data-testid="episode-source-fingerprint"]'),
        )
        if (ready) break
        await delay(250)
      }
      if (!ready) continue
      /**
       * BUG-640：主版本与每个备用源各有自己的展开开关，**路径行只在展开态出现**
       * （旧实现是一颗 `sourceOpen` 管全部、路径随其常显）。这里先逐条展开，
       * 否则 ③「路径与 API 一致」会在折叠态下判成「缺 episode-source-path」——
       * 那是把「没展开」误判成「没实现」。
       */
      await page.evaluate(() => {
        const clickAll = (sel) => {
          for (const b of document.querySelectorAll(sel)) {
            if (b.getAttribute('aria-expanded') !== 'true') b.click()
          }
        }
        clickAll('[data-testid="episode-source-toggle"]')
        clickAll('[data-testid="episode-source-alt-toggle"]')
      })
      await delay(400)
      const b = await page.evaluate(readSourceBlock)
      if (b.rows.length > 0) {
        block = b
        usedIndex = i
        break
      }
    }

    if (!block) {
      console.log(
        JSON.stringify(
          {
            skip: true,
            reason: `扫了 ${order.length} 部剧集都没有渲染出来源行 —— 本机无法构造前置条件，需用户构造数据后重跑`,
          },
          null,
          2,
        ),
      )
      return
    }

    // ③ 与 /api/media/items/:id 的 filePath 对齐。
    //    注意：页面相对路径的 /api 会被 5180 SPA 兜底（假 200 HTML），必须像应用
    //    一样打绝对地址（orig-tg，CORS 已放开 —— 应用本身就是跨源调它）。
    const TG_PORT = process.env.TG_PORT || '19787'
    const apiPaths = await page.evaluate(async ({ base, ids }) => {
      const out = {}
      for (const id of ids) {
        try {
          const r = await fetch(`${base}/api/media/items/${id}`)
          const ct = r.headers.get('content-type') || ''
          if (!ct.includes('json')) {
            out[id] = { ok: false, error: `non-json ${ct}` }
            continue
          }
          const j = await r.json()
          out[id] = { ok: r.ok, filePath: j && j.filePath != null ? j.filePath : null }
        } catch (e) {
          out[id] = { ok: false, error: String(e) }
        }
      }
      return out
    }, { base: `http://127.0.0.1:${TG_PORT}`, ids: block.rows.map((r) => r.itemId) })

    for (const row of block.rows) {
      const tag = row.isPrimary ? '主版本' : `备用源#${row.itemId}`

      // ①/② 指纹
      if (row.fingerprint == null) {
        fails.push(`${tag}: 缺 episode-source-fingerprint`)
      } else if (/^内容 [0-9a-f]{12}$/.test(row.fingerprint)) {
        // ok
      } else if (row.fingerprint === 'hash 未计算') {
        notes.push(`${tag}: hash 未计算（有字节、存量未回填，BUG-420 链路，非本档范围）`)
      } else if (row.fingerprint === '未下载 · 无字节') {
        // BUG-1071：只有 TG 消息引用、本地无字节 —— hash 无从算起，口径必须诚实。
        notes.push(`${tag}: 未下载 · 无字节（只有消息引用，hash 无从算起）`)
      } else {
        fails.push(`${tag}: 指纹文本非法「${row.fingerprint}」（应为「内容 <12位hex>」/「hash 未计算」/「未下载 · 无字节」）`)
      }
      // ⑦ 反向证伪：`#123` 冒充指纹
      if (row.fingerprint && /^#\d+$/.test(row.fingerprint)) {
        fails.push(`${tag}: 仍在用 #itemId 冒充指纹「${row.fingerprint}」`)
      }

      // ③ 路径 + 与 API 一致
      const api = apiPaths[row.itemId] || {}
      if (!row.path) {
        fails.push(`${tag}: 缺 episode-source-path`)
      } else if (row.path === '路径未知') {
        if (api.ok && api.filePath) {
          fails.push(`${tag}: 界面说「路径未知」但 API 有 filePath「${api.filePath}」`)
        } else {
          notes.push(`${tag}: 路径未知（条目未落盘 / 老 daemon 未下发 filePath）`)
        }
      } else if (
        api.ok &&
        api.filePath != null &&
        // 平台分隔符归一化后再比：界面把 Windows 路径规范成 `/`（URL/展示口径），
        // API 原样回 `\`。直接字面比较会把「同一路径」判成不一致（实测踩过）。
        String(row.path).replace(/\\/g, '/') !== String(api.filePath).replace(/\\/g, '/')
      ) {
        fails.push(
          `${tag}: 路径与 API 不一致 —— 界面「${row.path}」 vs API「${api.filePath}」`,
        )
      } else if (api.ok && api.filePath == null) {
        fails.push(`${tag}: 界面显示了路径「${row.path}」但 API filePath 为空（口径不一致）`)
      }

      // ④ 画质串：不出现 0 值占位
      if (row.quality && /(^|·\s*)0p(\s*·|$)|0 kbps|0 B$/.test(row.quality)) {
        fails.push(`${tag}: 画质串补了 0 值「${row.quality}」`)
      }

      // ⑤ 来源坐标
      if (row.origin == null) {
        fails.push(`${tag}: 缺 episode-source-origin`)
      } else if (!row.origin) {
        fails.push(`${tag}: 来源坐标为空`)
      } else if (
        // 坐标段允许三种合法形态（BUG-640 后信息行常显「来源词 · ref」）：
        //   ① 本地 ② 含 #消息号（展开态 detail）③ `TG · -100xxx:1349` 这种「渠道 · ref」
        !/#\d+/.test(row.origin) &&
        row.origin !== '本地' &&
        row.origin !== 'Local' &&
        !/·\s*-?\d/.test(row.origin)
      ) {
        fails.push(`${tag}: 来源坐标既无「#消息号」也不是「本地」/「渠道 · ref」——「${row.origin}」`)
      }
    }

    // ⑥ 多源关系
    if (block.rows.length >= 2) {
      const fps = block.rows.map((r) => r.fingerprint)
      const allHashed = fps.every((f) => /^内容 [0-9a-f]{12}$/.test(f || ''))
      if (allHashed) {
        const uniq = new Set(fps)
        if (uniq.size === 1 && !/^同一内容 \d+ 个来源$/.test(block.relation || '')) {
          fails.push(`多源同 hash 但未标「同一内容 N 个来源」（当前「${block.relation}」）`)
        }
        if (uniq.size > 1 && block.relation !== '不同内容') {
          fails.push(`多源异 hash 但未标「不同内容」（当前「${block.relation}」）`)
        }
      } else {
        notes.push('多源里有条目未算 hash ⇒ 关系标注按设计留空（不猜）')
      }
    } else {
      notes.push('本集只有 1 个来源 ⇒ 关系标注不适用')
    }

    console.log(
      JSON.stringify(
        { pass: fails.length === 0, seriesIndex: usedIndex, fails, notes, measured: block },
        null,
        2,
      ),
    )
    process.exitCode = fails.length === 0 ? 0 : 1
  } finally {
    await browser.close()
  }
}

main().catch((e) => {
  console.error('[probe] ERROR', e && e.stack ? e.stack : e)
  process.exitCode = 2
})
