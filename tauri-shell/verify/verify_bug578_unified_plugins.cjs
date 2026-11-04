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
 *   P2 插件管理页同屏：TG 服务开关（**不渲染状态词**，BUG-749 / BUG-794）
 *      + ffmpeg 卡 + ytdlp 卡（配置区组件登记，读值断言不恒绿）；
 *   P3 账号区随迁（tg-account-card 在插件管理分区 DOM 内）；
 *   P4 链路层状态不在设置页（BUG-794：状态监控唯一家是底栏）；
 *   P5 「关于」不再渲染插件状态（反向证伪：about-tg / about-binary-* /
 *      about-plugins / about-plugins-runtime / about-plugin-list 全部消失，BUG-794）；
 *   P6 旧分区 DOM（div[data-sec=engine|telegram]）不存在（反向证伪）。
 *
 * 2026-11-04 同步（BUG-794）：本脚本此前等待 `[data-testid="tg-toggle-status"]`，
 * 而该状态词已在 BUG-749 从插件管理页移除 ⇒ 脚本恒定超时（验收链整体失效，
 * 且失效表现为「脚本跑不动」而不是「功能坏了」，BUG-604 同型）。新裁定进一步
 * 把「设置页禁止状态显示」写成规则，故 P2/P4 改为**反向断言状态词缺席**，
 * 等待条件改为分区容器本身。反向证伪（验牙）：旧实现挂回 tg-toggle-status /
 * tg-link-state / about-plugin-* ⇒ P2b/P4/P5 必败。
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
  /* BUG-794：TG 状态词已从插件管理页移除，不能再拿它当「分区已渲染」的锚点。 */
  await p.waitForFunction(() => !!document.querySelector('div[data-sec="plugins"]'), {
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
    'P2b 插件管理页只留 TG 开关、不渲染状态词（BUG-749/794）',
    sec.tgStatus === null && sec.tgLink === null,
    `status=${sec.tgStatus ?? '(absent)'} link=${sec.tgLink ?? '(absent)'}`,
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

  // P4 —— BUG-794：链路层状态属于状态监控，设置页一律不渲染（唯一家是底栏）
  ok(
    'P4 链路层状态不在设置页（BUG-794：状态监控唯一家是底栏）',
    sec.tgLink === null,
    `link=${sec.tgLink ?? '(absent)'}`,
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
    legacyCards: [
      'about-plugins',
      'about-plugins-runtime',
      'about-plugin-list',
      'about-engine-build',
      'about-engine-started',
      'about-engine-stale',
      'about-engine-build-mismatch',
    ].filter((id) => !!document.querySelector(`[data-testid="${id}"]`)),
  }))
  ok('P5a 关于页不再渲染 TG 状态卡（about-tg 消失）', !about.tg)
  ok('P5b 关于页不再渲染 binary 卡（about-binary-* 消失）', about.binary === 0)
  ok('P5c 关于页不再渲染 BUG-794 撤除的状态卡', about.legacyCards.length === 0,
    `hits=${JSON.stringify(about.legacyCards)}`)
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
