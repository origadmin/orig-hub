#!/usr/bin/env node
'use strict'
/**
 * BUG-1297 判据：下载行的状态徽标与右侧动作按钮**中线对齐**，
 * 且徽标保持自身「紧凑胶囊」契约（不得从外部拉高成圆角大框）。
 *
 * 两轮修复史：
 *  - v1（用户第一轮：「完成」高度不对、与右侧三按钮不在一条水平线）
 *    用 `<Badge className="h-8">` 从外部把 22px 胶囊拉到 32px。中线对齐了，
 *    但 `rounded-full` 随之把紧凑胶囊撑成大圆角外框 —— 用户第二轮判「破坏样式」。
 *  - v2（本判据）：徽标保留自身尺寸（badge.tsx M15 定尺寸原子，禁止外部覆盖）；
 *    由**容器** `h-8 items-center` 与 Button(size="sm"=h-8) 等高，徽标在行内
 *    垂直居中 —— 中线重合，且徽标视觉不变。
 *
 * 静态 S1–S4 / 牙齿 T1–T3：
 *   S1 Badge 无外部 className（尺寸由 badge.tsx 内部契约持有）
 *   S2 标题行容器带 h-8 + items-center（对齐责任在容器）
 *   S3 动作按钮仍是 size="sm"（判据不被改按钮绕过）
 *   S4 badge.tsx 仍为 rounded-full 定尺寸原子（防从组件内部破坏契约）
 *   T1 给 Badge 加回 className="h-8" 必红（v1 错误修法）
 *   T2 去掉容器 h-8 必红
 *   T3 去掉容器 items-center 必红
 *
 * 真栈 R0–R3（--live）：
 *   R0 找到含完成徽标 + 三按钮的下载行
 *   R1 徽标高度在 18–26px（保留紧凑胶囊，未被拉成 32px）
 *   R2 按钮高度 30–34px（size=sm h-8）
 *   R3 徽标与每个按钮的垂直中线差 <= 1px
 *
 * 用法：node verify_bug1297_taskrow_badge_alignment.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/domains/download/TaskRow.tsx')
const BADGE = path.join(REPO, 'tauri-shell/src/components/ui/badge.tsx')
const raw = fs.readFileSync(FILE, 'utf8')
const badgeRaw = fs.readFileSync(BADGE, 'utf8')
const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// S1：Badge 无外部 className —— 尺寸由 badge.tsx 内部契约持有，禁止外部拉伸。
const s1 = (c) => /<Badge variant=\{badge\.variant\}>\{badge\.text\}<\/Badge>/.test(c)
// S2：标题行容器 h-8 + items-center —— 对齐责任在容器，不在原子。
const s2 = (c) => /className="flex h-8 min-w-0 items-center gap-2"/.test(c)
// S3：动作按钮仍是 size="sm"。
const s3 = (c) => /<Button key=\{a\.key\} size="sm"/.test(c)
// S4：badge.tsx 仍是 rounded-full 定尺寸原子。
const s4 = (b) => /rounded-full/.test(b) && /whitespace-nowrap/.test(b) && /shrink-0/.test(b)

check('S1 Badge 无外部 className（尺寸由内部契约持有）', s1(code))
check('S2 标题行容器 h-8 + items-center（对齐责任在容器）', s2(code))
check('S3 动作按钮仍是 size=sm（未被改按钮绕过）', s3(code))
check('S4 badge.tsx 仍是 rounded-full 定尺寸原子', s4(badgeRaw))
if (process.argv.includes('--teeth')) {
  check('T1 给 Badge 加回 className="h-8"（v1 错误修法）必红',
    s1(code.replace('<Badge variant={badge.variant}>{badge.text}</Badge>',
      '<Badge variant={badge.variant} className="h-8">{badge.text}</Badge>')) === false)
  check('T2 去掉容器 h-8 必红',
    s2(code.replace('className="flex h-8 min-w-0 items-center gap-2"',
      'className="flex min-w-0 items-center gap-2"')) === false)
  check('T3 去掉容器 items-center 必红',
    s2(code.replace('className="flex h-8 min-w-0 items-center gap-2"',
      'className="flex h-8 min-w-0 gap-2"')) === false)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function live() {
  const cdp = require('./lib/cdp.cjs')
  const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-download"]')?.click())

    let geo = null
    for (let i = 0; i < 80; i++) {
      geo = await page.evaluate(() => {
        const row = [...document.querySelectorAll('[data-testid="ingest-group-row"]')]
          .find((r) => r.getAttribute('data-status') === 'done' &&
            r.querySelector('[data-testid="ingest-group-golibrary"]'))
        if (!row) return null
        const badge = [...row.querySelectorAll('span')].find((e) => (e.textContent || '').trim() === '完成')
        const btns = [...row.querySelectorAll('button')].filter((b) =>
          ['重试', '去媒体库查看', '删除'].includes((b.textContent || '').trim()),
        )
        if (!badge || btns.length < 3) return null
        const box = (e) => {
          const r = e.getBoundingClientRect()
          return { h: Math.round(r.height * 10) / 10, mid: Math.round((r.top + r.height / 2) * 10) / 10 }
        }
        return { badge: box(badge), buttons: btns.map((b) => ({ label: b.textContent.trim(), ...box(b) })) }
      })
      if (geo) break
      await sleep(200)
    }
    check('R0 找到含完成徽标 + 三按钮的下载行', !!geo)
    if (!geo) return
    check('R1 徽标保留紧凑胶囊（18–26px，未被拉成 32px）',
      geo.badge.h >= 18 && geo.badge.h <= 26, `badge=${geo.badge.h}`)
    check('R2 按钮为 size=sm（30–34px）',
      geo.buttons.every((b) => b.h >= 30 && b.h <= 34),
      `buttons=${geo.buttons.map((b) => b.h).join(',')}`)
    const dm = geo.buttons.map((b) => Math.abs(b.mid - geo.badge.mid))
    check('R3 徽标与按钮中线一致（<=1px）', Math.max(...dm) <= 1,
      `badgeMid=${geo.badge.mid} buttonsMid=${geo.buttons.map((b) => b.mid).join(',')}`)
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live().catch((e) => check('live execution', false, String(e))).finally(summary)
} else {
  summary()
}
