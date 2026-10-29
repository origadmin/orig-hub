/**
 * BUG-238 M-P2（binary 插件设置面）验收：ffmpeg / yt-dlp 从注册表渲染进设置-关于。
 *
 * 前提：daemon 已带新插件注册表（/api/config.plugins[] 含 kind=binary 条目）。
 * 判据（真实渲染，headless Edge + CDP）：
 *   C1 /api/config 契约：plugins[] 含 tg(service) + ffmpeg(binary) + ytdlp(binary)；
 *      ffmpeg.installed=true 且 source 合法（manual/managed/path）；ytdlp 如实（不恒绿）。
 *   C2 关于页渲染 about-binary-ffmpeg 卡：状态词「已安装」、点绿色（bg-success）。
 *   C3 关于页渲染 about-binary-ytdlp 卡：本机未装 ⇒ 「未安装」+ 红点——**缺席不隐藏**；
 *      若某天装了 yt-dlp，此断言自动切换为「已安装」（读值断言，不写死字面）。
 *   C4 binary 卡无端口/启停控件（§1.7：binary 无启停语义）。
 *   C5 ffmpeg 卡正文带版本与路径。
 *   E1 播放引擎页渲染 engine-binary-ffmpeg / engine-binary-ytdlp（用户 2026-10-30
 *      报障「配置里没有任何反应」根因 = 引擎页只剩 M5 占位 ⇒ 修复后此处必须有卡）。
 *   E2 旧 M5 占位文案（「本区块将在 M5 填充」）在引擎页**消失**（反向证伪）。
 *   E3 daemon 不可达时引擎页显示 engine-binary-unavailable 提示（「取不到 ≠ 没有」，
 *      不隐藏区块）—— 此检查仅代码审查保证，活体验证走 E1/E2。
 *
 * 反向证伪（验牙）：旧 daemon 的 plugins[] 只有 tg 一条 ⇒ C1 必败；旧前端无 binary 卡
 * ⇒ C2 必败。
 *
 * 环境变量：APP_URL（默认 http://127.0.0.1:5180/）、ORIG_VERIFY_OUT。
 * Usage: node verify_bug238_binary_plugins.cjs
 * Exit:  0 = 全通过；1 = 环境/白屏失败；2 = 断言失败
 */

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5180/'
const OUT_DIR =
  process.env.ORIG_VERIFY_OUT ||
  path.join(__dirname, '..', '..', 'verify_shots', 'bug238')

const checks = []
function ok(name, cond, detail) {
  checks.push({ name, pass: Boolean(cond), detail: detail ?? '' })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const b = await cdp.launch()
  const p = await b.newPage()

  // 先落壳页（真实 origin），再在页面上下文里打 daemon（与产品同一路径）
  for (let i = 0; i < 3; i++) {
    try {
      await p.goto(APP_URL, { waitForRoot: true, settleMs: 1500 })
      break
    } catch (e) {
      if (i === 2) throw e
    }
  }

  // C1 —— 契约层（页面上下文内 fetch，与前端同源路径）
  const cfg = await p.evaluate(async () => {
    const r = await fetch('http://127.0.0.1:19786/api/config')
    if (!r.ok) throw new Error(`config ${r.status}`)
    return r.json()
  })
  const plugins = cfg.plugins ?? []
  const byId = Object.fromEntries(plugins.map((x) => [x.id, x]))
  ok(
    'C1a plugins[] 含 tg/ffmpeg/ytdlp 三条',
    plugins.length >= 3 && byId.tg && byId.ffmpeg && byId.ytdlp,
    `ids=${plugins.map((x) => x.id).join(',')}`,
  )
  ok('C1b tg kind=service', byId.tg?.kind === 'service', `got ${byId.tg?.kind}`)
  ok(
    'C1c ffmpeg kind=binary 且 installed=true',
    byId.ffmpeg?.kind === 'binary' && byId.ffmpeg?.installed === true,
    `source=${byId.ffmpeg?.source} ver=${(byId.ffmpeg?.version || '').slice(0, 24)}`,
  )
  ok(
    'C1d ffmpeg.source ∈ {manual,managed,path}（三档来源如实下发）',
    ['manual', 'managed', 'path'].includes(byId.ffmpeg?.source),
    `got ${byId.ffmpeg?.source}`,
  )
  ok(
    'C1e ytdlp 如实呈现（未装 = installed:false，不恒绿）',
    byId.ytdlp?.kind === 'binary' && typeof byId.ytdlp?.installed === 'boolean',
    `installed=${byId.ytdlp?.installed}`,
  )

  // C2/C3/C4 —— 渲染层（壳已就位，直接进设置-关于）
  await p.evaluate(() => document.querySelector('[data-testid="nav-settings"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="settings-tab-about"]'), {
    timeout: 20000,
  })
  await p.evaluate(() => document.querySelector('[data-testid="settings-tab-about"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="about-tg"]'), {
    timeout: 20000,
  })
  // binary 卡的渲染依赖 getConfig()（挂载即拉），给一个节拍
  await p.waitForFunction(
    () => !!document.querySelector('[data-testid="about-binary-ffmpeg"]'),
    { timeout: 20000 },
  )
  await new Promise((r) => setTimeout(r, 500))

  const ui = await p.evaluate(() => {
    const read = (id) => {
      const card = document.querySelector(`[data-testid="about-binary-${id}"]`)
      if (!card) return null
      const dot = card.querySelector(`[data-testid="about-binary-${id}-dot"]`)
      const status = card.querySelector(`[data-testid="about-binary-${id}-status"]`)
      return {
        text: card.textContent,
        status: status ? status.textContent.trim() : null,
        dotCls: dot ? dot.className : null,
        hasButton: Boolean(card.querySelector('button')),
      }
    }
    return { ffmpeg: read('ffmpeg'), ytdlp: read('ytdlp') }
  })

  ok('C2 ffmpeg 卡在场且状态词=「已安装」', ui.ffmpeg?.status === '已安装', ui.ffmpeg?.status)
  ok(
    'C2b ffmpeg 点=绿（bg-success）',
    /bg-success/.test(ui.ffmpeg?.dotCls ?? ''),
    ui.ffmpeg?.dotCls?.slice(0, 60),
  )
  ok(
    'C3 ytdlp 卡在场且状态词 ∈ {已安装, 未安装}（读值断言，不恒绿）',
    ui.ytdlp?.status === '未安装' || ui.ytdlp?.status === '已安装',
    ui.ytdlp?.status,
  )
  ok(
    'C3b ytdlp 点色与状态一致（未装=红 bg-danger / 已装=绿 bg-success）',
    ui.ytdlp?.status === '未安装'
      ? /bg-danger/.test(ui.ytdlp?.dotCls ?? '')
      : /bg-success/.test(ui.ytdlp?.dotCls ?? ''),
    ui.ytdlp?.dotCls?.slice(0, 60),
  )
  ok(
    'C4 binary 卡无启停按钮（§1.7 binary 无启停语义）',
    ui.ffmpeg?.hasButton === false && ui.ytdlp?.hasButton === false,
  )
  ok(
    'C5 ffmpeg 卡正文带版本与路径（版本号/盘符在场）',
    /ffmpeg version|\d+\.\d+/.test(ui.ffmpeg?.text ?? '') && /[A-Za-z]:\\/.test(ui.ffmpeg?.text ?? ''),
    (ui.ffmpeg?.text ?? '').slice(0, 90),
  )

  await p.screenshot(path.join(OUT_DIR, 'bug238_about_binary_plugins.png'))

  // E1/E2 —— 播放引擎页（用户实际查看的位置）
  await p.evaluate(() => document.querySelector('[data-testid="settings-tab-engine"]').click())
  await p.waitForFunction(() => !!document.querySelector('[data-testid="engine-binary-ffmpeg"]'), {
    timeout: 20000,
  })
  await new Promise((r) => setTimeout(r, 400))

  const engineUi = await p.evaluate(() => {
    const read = (id) => {
      const card = document.querySelector(`[data-testid="engine-binary-${id}"]`)
      if (!card) return null
      const dot = card.querySelector(`[data-testid="engine-binary-${id}-dot"]`)
      const status = card.querySelector(`[data-testid="engine-binary-${id}-status"]`)
      return {
        text: card.textContent,
        status: status ? status.textContent.trim() : null,
        dotCls: dot ? dot.className : null,
        hasButton: Boolean(card.querySelector('button')),
      }
    }
    const sec = document.querySelector('[data-sec="engine"]')
    return {
      ffmpeg: read('ffmpeg'),
      ytdlp: read('ytdlp'),
      sectionText: sec ? sec.textContent : '',
    }
  })

  ok('E1a 引擎页渲染 engine-binary-ffmpeg 卡', Boolean(engineUi.ffmpeg))
  ok(
    'E1b 引擎页 ffmpeg 状态词=「已安装」且绿点',
    engineUi.ffmpeg?.status === '已安装' && /bg-success/.test(engineUi.ffmpeg?.dotCls ?? ''),
    `${engineUi.ffmpeg?.status} ${engineUi.ffmpeg?.dotCls?.slice(0, 40)}`,
  )
  ok(
    'E1c 引擎页 ytdlp 状态词 ∈ {已安装, 未安装}（读值断言，不恒绿）',
    engineUi.ytdlp?.status === '未安装' || engineUi.ytdlp?.status === '已安装',
    engineUi.ytdlp?.status,
  )
  ok('E1d 引擎页 binary 卡无启停按钮（不放不可用控件）', engineUi.ffmpeg?.hasButton === false)
  ok(
    'E2 旧 M5 占位文案已从引擎页消失（反向证伪）',
    !/本区块将在 M5 填充/.test(engineUi.sectionText ?? ''),
  )

  await p.screenshot(path.join(OUT_DIR, 'bug238_engine_binary_plugins.png'))

  await b.close()

  const failed = checks.filter((c) => !c.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length > 0) process.exit(2)
}

main().catch((e) => {
  console.error('ENV FAIL', e.message)
  process.exit(1)
})
