/**
 * BUG-578 验收：插件管理统一入口（用户 2026-10-30 报障「插件管理混乱…都不在一起」，
 * 参考 FluxDown 单一组件页）。
 *
 * 结构裁定：设置分区 `engine` + `telegram` 收敛为 `plugins`；全部插件
 * （tg service / ffmpeg binary / ytdlp binary）的状态与动作只在「插件管理」一处；
 * 「关于」回归版本与日志。账号区随 TG 服务插件同住。
 *
 * 判据（真实栈，headless Edge + CDP）：
 *   P1 分区列表恰好 6 项，含 settings-tab-plugins，不含 engine/telegram；
 *   P2 插件管理页同屏：TG 服务卡（tg-toggle-status）+ ffmpeg 卡（已安装/绿点）
 *      + ytdlp 卡（读值断言不恒绿）；
 *   P3 账号区随迁（tg-account-card 在插件管理分区 DOM 内）；
 *   P4 TG 服务层 + 链路层分开呈现（BUG-233 语义随迁：服务在跑 ⇒ tg-link-state 在场）；
 *   P5 「关于」不再渲染插件状态（反向证伪：about-tg / about-binary-* 消失）；
 *   P6 旧分区 DOM（div[data-sec=engine|telegram]）不存在（反向证伪）。
 *
 * 反向证伪（验牙）：旧前端分区列表 7 项 ⇒ P1 必败；binary 卡留在关于页 ⇒ P5 必败。
 *
 * Usage: node verify_bug578_unified_plugins.cjs
 * Exit:  0 = 全通过；1 = 环境/白屏失败；2 = 断言失败
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT || path.join(__dirname, '..', '..', 'verify_shots', 'bug578')

const checks = []
function ok(name, cond, detail) {
  checks.push({ name, pass: Boolean(cond), detail: detail ?? '' })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const b = await cdp.launch()
  const p = await b.newPage()

  for (let i = 0; i < 3; i++) {
    try {
      await p.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
      break
    } catch (e) {
      if (i === 2) throw e
    }
  }

  await p.evaluate(() => document.querySelector('[data-testid="nav-settings"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-plugins"]'), {
    timeout: 20000,
  })

  // P1 —— 分区列表（单一真源 = SettingsPanel SECTIONS 渲染出的 tab 按钮）
  const tabs = await p.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid^="settings-tab-"]')).map(
      (el) => el.getAttribute('data-testid').replace('settings-tab-', ''),
    ),
  )
  ok(
    'P1a 分区恰好 6 项',
    tabs.length === 6 && new Set(tabs).size === 6,
    `tabs=${tabs.join(',')}`,
  )
  ok(
    'P1b 列表含 plugins 且不含 engine/telegram',
    tabs.includes('plugins') && !tabs.includes('engine') && !tabs.includes('telegram'),
    `tabs=${tabs.join(',')}`,
  )

  // 进插件管理页
  await p.evaluate(() => document.querySelector('[data-testid="settings-tab-plugins"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="tg-toggle-status"]'), {
    timeout: 20000,
  })
  await p.waitForFunction(
    () => !!document.querySelector('[data-testid="plugins-binary-ffmpeg"]'),
    { timeout: 20000 },
  )
  await new Promise((r) => setTimeout(r, 500))

  // P2 —— 三种插件同屏
  const sec = await p.evaluate(() => {
    const root = document.querySelector('div[data-sec="plugins"]')
    const status = document.querySelector('[data-testid="tg-toggle-status"]')
    const link = document.querySelector('[data-testid="tg-link-state"]')
    const readBinary = (id) => {
      const card = root?.querySelector(`[data-testid="plugins-binary-${id}"]`)
      if (!card) return null
      const dot = card.querySelector(`[data-testid="plugins-binary-${id}-dot"]`)
      const st = card.querySelector(`[data-testid="plugins-binary-${id}-status"]`)
      return {
        status: st ? st.textContent.trim() : null,
        dotCls: dot ? dot.className : null,
        inSection: root ? root.contains(card) : false,
      }
    }
    return {
      inSection: Boolean(root),
      tgStatus: status ? status.textContent.trim() : null,
      tgIn: root && status ? root.contains(status) : false,
      tgLink: link ? link.textContent.trim() : null,
      tgLinkIn: root && link ? root.contains(link) : false,
      ffmpeg: readBinary('ffmpeg'),
      ytdlp: readBinary('ytdlp'),
      accountCardIn: root ? Boolean(root.querySelector('[data-testid="tg-account-card"]')) : false,
    }
  })

  ok('P2a data-sec=plugins 区块在场', sec.inSection)
  ok(
    'P2b TG 服务卡在插件管理分区（状态词非空）',
    sec.tgIn && Boolean(sec.tgStatus),
    sec.tgStatus,
  )
  ok(
    'P2c ffmpeg 卡在场且状态词=「已安装」+ 绿点',
    sec.ffmpeg?.status === '已安装' && /bg-success/.test(sec.ffmpeg?.dotCls ?? ''),
    `${sec.ffmpeg?.status} ${sec.ffmpeg?.dotCls?.slice(0, 40)}`,
  )
  ok(
    'P2d ytdlp 卡在场且状态词 ∈ {已安装, 未安装}（读值断言，不恒绿）',
    sec.ytdlp?.status === '未安装' || sec.ytdlp?.status === '已安装',
    sec.ytdlp?.status,
  )
  ok(
    'P2e ytdlp 点色与状态一致（未装=红 / 已装=绿）',
    sec.ytdlp?.status === '未安装'
      ? /bg-danger/.test(sec.ytdlp?.dotCls ?? '')
      : /bg-success/.test(sec.ytdlp?.dotCls ?? ''),
  )

  // P3 —— 账号区随迁
  ok('P3 账号区（tg-account-card）在插件管理分区 DOM 内', sec.accountCardIn)

  // P4 —— 服务层 + 链路层（服务在跑时链路状态必须可见；停用时允许缺席）
  ok(
    'P4 服务运行中 ⇒ 链路层状态在场（BUG-233 语义随迁）',
    sec.tgStatus === '运行中' ? Boolean(sec.tgLink) : true,
    `tg=${sec.tgStatus} link=${sec.tgLink ?? '(absent)'}`,
  )

  await p.screenshot(path.join(OUT_DIR, 'bug578_plugins_unified.png'))

  // P5/P6 —— 反向证伪：关于页无插件状态卡；旧分区 DOM 不存在
  await p.evaluate(() => document.querySelector('[data-testid="settings-tab-about"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="about-logs"]'), {
    timeout: 20000,
  })
  await new Promise((r) => setTimeout(r, 400))
  const about = await p.evaluate(() => ({
    tg: Boolean(document.querySelector('[data-testid="about-tg"]')),
    binary: document.querySelectorAll('[data-testid^="about-binary-"]').length,
  }))
  ok('P5a 关于页不再渲染 TG 状态卡（about-tg 消失）', !about.tg)
  ok('P5b 关于页不再渲染 binary 卡（about-binary-* 消失）', about.binary === 0)
  await p.screenshot(path.join(OUT_DIR, 'bug578_about_clean.png'))

  await p.evaluate(() => document.querySelector('[data-testid="settings-tab-downloads"]').click())
  await new Promise((r) => setTimeout(r, 300))
  const oldSecs = await p.evaluate(() => ({
    engine: Boolean(document.querySelector('div[data-sec="engine"]')),
    telegram: Boolean(document.querySelector('div[data-sec="telegram"]')),
  }))
  ok('P6 旧分区 DOM（engine/telegram）不存在', !oldSecs.engine && !oldSecs.telegram)

  await b.close()

  const failed = checks.filter((c) => !c.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length > 0) process.exit(2)
}

main().catch((e) => {
  console.error('ENV FAIL', e.message)
  process.exit(1)
})
