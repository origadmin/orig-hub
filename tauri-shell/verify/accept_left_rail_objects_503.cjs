'use strict'
/**
 * BUG-503 验收（BUG-507 后重写）：**节名 = 该节行里对象的类型**，且监控布尔
 * 控件在**监控行上**。
 *
 * 结构变更（BUG-507，用户 2026-10-29 裁定「次TAB可以留2个」「监控放右上角最root标题」）：
 * 监控不再是左栏第三节，而是 root 标题右槽 `tg-monitor-menu` 打开的面板（portal 到 body）。
 * 因此本脚本守的判据跟着改，但**每条仍对应一个可观察事实**：
 *
 *   ① 左栏两个节名分别是 收集规则 / 订阅分组 —— 节名即对象类型；
 *   ② 「订阅分组」节里全是**分组行**（tg-group-row），没有频道实体行；
 *      监控面板里全是**频道实体行**（tg-monitor-row，带 data-channel-id）；
 *   ③ 监控面板里每行都有可点的 Switch（取消监控可达），不是只能看不能改；
 *   ④ 对象唯一：左栏内分组行不重复、左栏内**不出现**频道行（频道只在一处：
 *      监控面板 / 分组内的频道列表）。
 *
 * 变异对照（禁恒绿）：`--mutation` 删掉面板里监控行的 Switch 槽（还原「行尾 ✕ 已撤」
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
    '503-⓪ zh：左栏两节名是对象类型 + root 入口名是「监控频道」',
    zh['tg.filterHeading'] === '收集规则' &&
      zh['tg.navChannels'] === '订阅分组' &&
      zh['tg.navMonitor'] === '监控频道',
    `规则=${JSON.stringify(zh['tg.filterHeading'])} 分组=${JSON.stringify(zh['tg.navChannels'])} 监控=${JSON.stringify(zh['tg.navMonitor'])}`,
  )
  check(
    '503-⓪ en：同上（逐字比对，不是 typeof 恒真）',
    en['tg.filterHeading'] === 'Collection rules' &&
      en['tg.navChannels'] === 'Subscription groups' &&
      en['tg.navMonitor'] === 'Monitored channels',
    JSON.stringify([en['tg.filterHeading'], en['tg.navChannels'], en['tg.navMonitor']]),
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

    // 订阅分组默认折叠：按需展开（看有没有行，不看就点会反向收起）
    await page.evaluate(() => {
      if (!document.querySelector('#tg-section-channels [data-testid="tg-group-row"]')) {
        document.querySelector('[data-testid="channel-collapse-toggle"]')?.click()
      }
    })
    const okGrp = await waitFor(
      page,
      () => !!document.querySelector('#tg-section-channels [data-testid="tg-group-row"]'),
    )

    // 监控面板：从 root 标题右槽打开
    await page.evaluate(() => {
      document.querySelector('[data-testid="tg-monitor-menu"]')?.click()
    })
    const okMon = await waitFor(
      page,
      () => !!document.querySelector('[data-testid="tg-monitor-list"] [data-testid="tg-monitor-row"]'),
    )

    if (MUTATE) {
      // 还原旧实现：监控行只剩「看」没有「改」（行尾 ✕ 已撤且无 Switch）
      await page.evaluate(() => {
        document
          .querySelectorAll('[data-testid="tg-monitor-row-switch-slot"]')
          .forEach((n) => n.remove())
      })
      console.log('  [mutation] 已删除监控行的 Switch 槽（还原「只能看不能改」）')
    }

    // ── ① 左栏节名 = 对象类型（只有两节） ──
    const titles = await page.evaluate(() => {
      const h = (id) => {
        const s = document.querySelector(id)
        const n = s && s.querySelector('h3')
        return n ? (n.innerText || '').trim() : null
      }
      const rail = document.querySelector('#tg-section-filter')?.closest('aside') ?? null
      const ids = rail ? Array.from(rail.querySelectorAll('[id^="tg-section-"]')).map((s) => s.id) : []
      return {
        filter: h('#tg-section-filter'),
        channels: h('#tg-section-channels'),
        railIds: ids,
        menuTitle: (document.querySelector('[data-testid="tg-monitor-menu"]')?.innerText || '').trim(),
      }
    })
    check(
      '503-① 左栏两节名 = 收集规则 / 订阅分组，且不多不少',
      titles.filter === '收集规则' &&
        titles.channels === '订阅分组' &&
        titles.railIds.length === 2,
      JSON.stringify(titles),
    )

    // ── ② 节内容类型与节名一致 ──
    const shapes = await page.evaluate(() => {
      const mon = document.querySelector('[data-testid="tg-monitor-list"]')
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
      '503-②a 监控面板里全是频道实体行、没有分组行',
      okMon && shapes.okMon && shapes.monRows > 0 && shapes.monGroups === 0,
      `rows=${shapes.monRows} groups=${shapes.monGroups}`,
    )
    check(
      '503-②b 「订阅分组」节里全是分组行、没有频道实体行',
      okGrp && shapes.okGrp && shapes.grpRows > 0 && shapes.grpChannelRows === 0,
      `groups=${shapes.grpRows} channelRows=${shapes.grpChannelRows}`,
    )

    // ── ③ 监控行上必须有可用的写面（取消监控可达） ──
    const sw = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="tg-monitor-list"]')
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

    // ── ④ 对象唯一性 ──
    const uniq = await page.evaluate(() => {
      /*
       * 不能写 `document.querySelector('aside')` —— 外壳一级导航也是 <aside>
       * （192px），选错容器会让 total=0、dup=[] 恒绿。从左栏自己的节往上找。
       *
       * 也不数所有 `[data-channel-id]`：同一行里「行」与「开关槽」都带 id，
       * 按元素数会把一行算两次。口径 = **行**。
       */
      const anchor = document.querySelector('#tg-section-filter')
      const rail = anchor ? anchor.closest('aside') : null
      const tally = (arr) => {
        const seen = new Map()
        for (const id of arr) if (id) seen.set(id, (seen.get(id) || 0) + 1)
        return {
          total: arr.filter(Boolean).length,
          unique: seen.size,
          dup: [...seen.entries()].filter(([, n]) => n > 1).slice(0, 5),
        }
      }
      const railGroupRows = rail
        ? Array.from(rail.querySelectorAll('[data-testid="tg-group-row"]'))
        : []
      const railChannelRows = rail
        ? Array.from(
            rail.querySelectorAll(
              '[data-testid="tg-monitor-row"], [data-testid="tg-group-channel-open"]',
            ),
          )
        : []
      const panel = document.querySelector('[data-testid="tg-monitor-list"]')
      const panelChannelRows = panel
        ? Array.from(panel.querySelectorAll('[data-testid="tg-monitor-row"]'))
        : []
      return {
        groups: tally(railGroupRows.map((n) => n.getAttribute('data-group-key'))),
        railChannels: tally(railChannelRows.map((n) => n.getAttribute('data-channel-id'))),
        panelChannels: tally(panelChannelRows.map((n) => n.getAttribute('data-channel-id'))),
      }
    })
    check(
      '503-④a 左栏不出现频道行（频道只在监控面板 / 分组内出现，不重复占一节）',
      !!uniq && uniq.railChannels.total === 0,
      JSON.stringify(uniq?.railChannels),
    )
    check(
      '503-④b 左栏分组行唯一 + 监控面板内频道行唯一',
      !!uniq &&
        uniq.groups.total > 0 &&
        uniq.groups.dup.length === 0 &&
        uniq.panelChannels.total > 0 &&
        uniq.panelChannels.dup.length === 0,
      JSON.stringify({ groups: uniq?.groups, panel: uniq?.panelChannels }),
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
          panelClosed: !document.querySelector('[data-testid="tg-monitor-list"]'),
        }
      })
      check(
        '503-⑤ 点面板行进频道后：状态是纯文本 span、无取消/添加按钮、面板已收',
        head.state === '监控中' &&
          head.stateTag === 'span' &&
          !head.stateInButton &&
          head.actionButtons.length === 0 &&
          head.panelClosed,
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
