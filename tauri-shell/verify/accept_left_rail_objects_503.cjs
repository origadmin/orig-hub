'use strict'
/**
 * BUG-503 验收：左栏「节名 = 该节行里对象的类型」，且监控布尔控件在**监控行上**。
 *
 * 被验的三件事实（都可在真实渲染上读出来，不靠代码推断）：
 *   ① 三个节名分别是 收集规则 / 监控频道 / 订阅分组 —— 节名即对象类型；
 *   ② 「订阅分组」节里全是**分组行**（tg-group-row），没有频道实体行；
 *      「监控频道」节里全是**频道实体行**（tg-monitor-row，带 data-channel-id）；
 *   ③ 每个监控行都有可点的 Switch（取消监控可达），不是只能看不能改。
 *
 * 另加对象唯一性：左栏内同一个 channel id 只出现一次（否则「这一行是什么」
 * 又变成靠猜 —— 那正是 BUG-503 的原始症状）。
 *
 * 变异对照（禁恒绿）：\`--mutation\` 会把监控节的 Switch 槽删掉（还原「行尾 ✕ 已撤」
 * 的旧实现），503-③ 必须失败。
 *
 * 用法：node tauri-shell/verify/accept_left_rail_objects_503.cjs [--mutation]
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const cdp = require(path.resolve(__dirname, 'lib/cdp.cjs'))

const APP = process.env.APP_URL || 'http://127.0.0.1:5180'
const MUTATE = process.argv.includes('--mutation')
const LOCALES = path.resolve(__dirname, '..', 'src', 'i18n', 'locales')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const checks = []
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  |  ' + detail : ''}`)
}

const waitFor = async (page, fn, timeout = 30000, step = 400) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (await page.evaluate(fn)) return true
    await sleep(step)
  }
  return false
}

;(async () => {
  // ── 文件事实先行：节名字面（双语一致，避免只改中文留下英文旧义） ──
  const zh = JSON.parse(fs.readFileSync(path.join(LOCALES, 'zh-CN.json'), 'utf8'))
  const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en-US.json'), 'utf8'))
  check(
    '503-⓪ zh：三个节名都是对象类型（不含「文字筛选」「频道」这种错位词）',
    zh['tg.filterHeading'] === '收集规则' &&
      zh['tg.navMonitor'] === '监控频道' &&
      zh['tg.navChannels'] === '订阅分组',
    `规则=${JSON.stringify(zh['tg.filterHeading'])} 监控=${JSON.stringify(zh['tg.navMonitor'])} 分组=${JSON.stringify(zh['tg.navChannels'])}`,
  )
  check(
    '503-⓪ en：同上（不是恒真的 typeof 检查，逐字比对）',
    en['tg.filterHeading'] === 'Collection rules' &&
      en['tg.navMonitor'] === 'Monitored channels' &&
      en['tg.navChannels'] === 'Subscription groups',
    JSON.stringify([en['tg.filterHeading'], en['tg.navMonitor'], en['tg.navChannels']]),
  )

  const browser = await cdp.launch()
  const page = await browser.newPage()
  try {
    await page.goto(APP, { waitUntil: 'domcontentloaded' })
    await sleep(3500)
    await page.evaluate(() => {
      document.querySelector('[data-testid="nav-tg"]')?.click()
    })
    await sleep(2500)

    // 两节都可能处于收起态：先按需展开（看 aria-expanded，不看就点会反向收起）
    await page.evaluate(() => {
      if (!document.querySelector('#tg-section-monitor [data-testid="tg-monitor-row"]')) {
        document.querySelector('[data-testid="monitor-collapse-toggle"]')?.click()
      }
    })
    await page.evaluate(() => {
      if (!document.querySelector('#tg-section-channels [data-testid="tg-group-row"]')) {
        document.querySelector('[data-testid="channel-collapse-toggle"]')?.click()
      }
    })
    const okMon = await waitFor(
      page,
      () => !!document.querySelector('#tg-section-monitor [data-testid="tg-monitor-row"]'),
    )
    const okGrp = await waitFor(
      page,
      () => !!document.querySelector('#tg-section-channels [data-testid="tg-group-row"]'),
    )

    if (MUTATE) {
      // 还原旧实现：监控行只剩「看」没有「改」（行尾 ✕ 已撤且无 Switch）
      await page.evaluate(() => {
        document
          .querySelectorAll('#tg-section-monitor [data-testid="tg-monitor-row-switch-slot"]')
          .forEach((n) => n.remove())
      })
      console.log('  [mutation] 已删除监控行的 Switch 槽（还原「只能看不能改」）')
    }

    // ── ① 节名 = 对象类型 ──
    const titles = await page.evaluate(() => {
      const h = (id) => {
        const s = document.querySelector(id)
        const n = s && s.querySelector('h3')
        return n ? (n.innerText || '').trim() : null
      }
      return {
        filter: h('#tg-section-filter'),
        monitor: h('#tg-section-monitor'),
        channels: h('#tg-section-channels'),
      }
    })
    check(
      '503-① 三个节名 = 收集规则 / 监控频道 / 订阅分组',
      titles.filter === '收集规则' &&
        titles.monitor === '监控频道' &&
        titles.channels === '订阅分组',
      JSON.stringify(titles),
    )

    // ── ② 节内容类型与节名一致 ──
    const shapes = await page.evaluate(() => {
      const mon = document.querySelector('#tg-section-monitor')
      const grp = document.querySelector('#tg-section-channels')
      const cnt = (root, sel) => (root ? root.querySelectorAll(sel).length : -1)
      return {
        okMon: !!mon,
        okGrp: !!grp,
        monRows: cnt(mon, '[data-testid="tg-monitor-row"]'),
        monGroups: cnt(mon, '[data-testid="tg-group-row"]'),
        grpRows: cnt(grp, '[data-testid="tg-group-row"]'),
        grpChannelRows: cnt(
          grp,
          '[data-testid="tg-monitor-row"], [data-testid="tg-group-channel-open"]',
        ),
      }
    })
    check(
      '503-②a 「监控频道」节里全是频道实体行、没有分组行',
      shapes.okMon && shapes.monRows > 0 && shapes.monGroups === 0,
      `rows=${shapes.monRows} groups=${shapes.monGroups}`,
    )
    check(
      '503-②b 「订阅分组」节里全是分组行、没有频道实体行',
      shapes.okGrp && shapes.grpRows > 0 && shapes.grpChannelRows === 0,
      `groups=${shapes.grpRows} channelRows=${shapes.grpChannelRows}`,
    )

    // ── ③ 监控行上必须有可用的写面（取消监控可达） ──
    const sw = await page.evaluate(() => {
      const root = document.querySelector('#tg-section-monitor')
      if (!root) return null
      const rows = Array.from(root.querySelectorAll('[data-testid="tg-monitor-row"]'))
      const slots = Array.from(
        root.querySelectorAll('[data-testid="tg-monitor-row-switch-slot"]'),
      )
      const usable = slots.filter((s) => {
        const r = s.getBoundingClientRect()
        const btn = s.querySelector('button[role="switch"]')
        return r.width > 0 && r.height > 0 && !!btn && !btn.disabled
      })
      return {
        rows: rows.length,
        slots: slots.length,
        usable: usable.length,
        titles: slots.map((s) => s.getAttribute('title') || ''),
      }
    })
    check(
      '503-③ 监控行数 = 可用 Switch 数（每行都能取消/开启监控）',
      !!sw && sw.rows > 0 && sw.slots === sw.rows && sw.usable === sw.rows,
      JSON.stringify({ rows: sw?.rows, slots: sw?.slots, usable: sw?.usable }),
    )
    check(
      '503-③b Switch 的 title 是双向动作提示（不是「监控中」状态词）',
      !!sw && sw.titles.length > 0 && sw.titles.every((t) => t && t !== '监控中'),
      JSON.stringify(sw?.titles?.[0] ?? null),
    )

    // ── ④ 对象唯一性：左栏内同一 channel id 只出现一次 ──
    const uniq = await page.evaluate(() => {
      /*
       * 不能写 `document.querySelector('aside')` —— 外壳布局里还有别的 aside，
       * 选错容器会让 total=0、dup=[] 恒绿（第一版就是这么假绿的）。
       * 从左栏自己的 section 往上找最近的 aside，才是这节所在的容器。
       *
       * 也不能数所有 `[data-channel-id]`：同一行里「行」与「开关槽」都带
       * channel id（为了验收能定位到具体那一行），按元素数会把一行算成两次，
       * 造出「对象重复」的假阳性。口径 = **行**。
       */
      const anchor = document.querySelector('#tg-section-monitor')
      const root = anchor ? anchor.closest('aside') : null
      if (!root) return null
      const channelRows = Array.from(
        root.querySelectorAll(
          '[data-testid="tg-monitor-row"], [data-testid="tg-group-channel-open"]',
        ),
      )
      const groupRows = Array.from(root.querySelectorAll('[data-testid="tg-group-row"]'))
      const tally = (arr) => {
        const seen = new Map()
        for (const id of arr) if (id) seen.set(id, (seen.get(id) || 0) + 1)
        return {
          total: arr.filter(Boolean).length,
          unique: seen.size,
          dup: [...seen.entries()].filter(([, n]) => n > 1).slice(0, 5),
        }
      }
      return {
        channels: tally(channelRows.map((n) => n.getAttribute('data-channel-id'))),
        groups: tally(groupRows.map((n) => n.getAttribute('data-group-key'))),
      }
    })
    check(
      '503-④a 左栏频道行唯一（同一频道不在两节各出现一次）',
      !!uniq && uniq.channels.total > 0 && uniq.channels.dup.length === 0,
      JSON.stringify(uniq?.channels),
    )
    check(
      '503-④b 左栏分组行唯一',
      !!uniq && uniq.groups.total > 0 && uniq.groups.dup.length === 0,
      JSON.stringify(uniq?.groups),
    )

    // ── ⑤ 进详情：状态是纯文本事实，不是写面 ──
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-monitor-row"]')?.click()
    })
    const gotHeader = await waitFor(
      page,
      () => !!document.querySelector('[data-testid="tg-channel-header"]'),
    )
    if (gotHeader) {
      const head = await page.evaluate(() => {
        const h = document.querySelector('[data-testid="tg-channel-header"]')
        const st = h.querySelector('[data-testid="tg-channel-monitored-state"]')
        return {
          state: st ? (st.innerText || '').trim() : null,
          stateTag: st ? st.tagName.toLowerCase() : null,
          stateInButton: !!st?.closest('button'),
          actionButtons: Array.from(h.querySelectorAll('button'))
            .map((b) => (b.innerText || '').trim())
            .filter((t) => /取消监控|添加监控/.test(t)),
        }
      })
      check(
        '503-⑤ 详情头：监控状态是纯文本（span，不可点），无取消/添加按钮',
        head.state === '监控中' &&
          head.stateTag === 'span' &&
          !head.stateInButton &&
          head.actionButtons.length === 0,
        JSON.stringify(head),
      )
    } else {
      check('503-⑤ 详情头可达', false, '点监控行后 30s 内没出现 tg-channel-header')
    }

    const fatals = page.pageErrors ? page.pageErrors() : []
    check('无未捕获页面异常', fatals.length === 0, fatals.slice(0, 2).join(' | ') || 'none')

    // 截图存档（人眼可核）
    const shot = path.join(os.tmpdir(), `bug503-leftrail-${MUTATE ? 'mutation' : 'fixed'}.png`)
    await page.screenshot(shot)
    console.log(`  [shot] ${shot}`)
  } finally {
    await browser.close()
  }

  const pass = checks.filter((c) => c.ok).length
  console.log(`\n合计 ${checks.length} 项，PASS ${pass}，FAIL ${checks.length - pass}`)
  process.exit(pass === checks.length ? 0 : 1)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(1)
})
