'use strict'
/**
 * P1 验收（BUG-756/757/760，2026-11-03）—— CDP 真实浏览器，非 mock。
 *
 * 判据（每条都要求「装回旧实现必 FAIL」的反向能力，见各断言旁注）：
 *  C1 BUG-760：就绪态 DOM 无 transcode-ffmpeg-status（旧实现常驻该卡必 FAIL）；
 *     停用 ffmpeg 后出现处置框（原因 + 打开设置 + 重新检测），恢复后消失。
 *  C2 BUG-756：任务流主栏全宽（宽度 ≈ 面板内容宽；旧实现右栏 300–380px 必 FAIL）；
 *     「高级」默认收起（旧实现参数平铺必 FAIL），展开后参数/命令出现。
 *  C3 BUG-756：并发徽标存在，auto 语义文本（旧实现无徽标必 FAIL）。
 *  C4 BUG-757：预览命令 inherit 时含 -hwaccel、覆写 off 后不含（双向切换反向证伪）。
 *  C5 BUG-757：真实任务 job.command 同规则（off 无硬解参数 / inherit 有），夹具自清。
 *  C6 BUG-757：设置页 hwaccel 文案含「播放」作用域字样。
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const BASE = 'http://127.0.0.1:5180'
const OUT = process.env.TEMP || '/tmp'
const shotDir = path.join(OUT, 'orighub-accept-p1')
fs.mkdirSync(shotDir, { recursive: true })

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? '  (' + detail + ')' : ''}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? '  (' + detail + ')' : ''}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** orig-tg 端口从 daemon 配置解析（禁止硬编码：端口可能顺延）。 */
async function resolveTgBase() {
  try {
    const res = await fetch('http://127.0.0.1:19786/api/config')
    const cfg = await res.json()
    const port = Number(cfg.tg_port || cfg.tgPort || 0)
    if (port > 0) return `http://127.0.0.1:${port}`
  } catch { /* 回退默认 */ }
  return 'http://127.0.0.1:19787'
}

async function api(base, p, method = 'GET', body = null) {
  const res = await fetch(base + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* keep text */ }
  return { status: res.status, data, text }
}

async function waitFor(page, sel, timeout = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const n = await page.evaluate((s) => document.querySelectorAll(s).length, sel)
    if (n > 0) return n
    await sleep(300)
  }
  return 0
}

/** NativeSelect 是 combobox（button + listbox），不是原生 select：点开 → 按文本选项点击。 */
async function pickOption(page, testid, labelNeedle) {
  await page.evaluate(`(function(){
    document.querySelector('[data-testid="${testid}"]')?.click()
  })()`)
  await sleep(350)
  const ok = await page.evaluate(`(function(){
    const opts = Array.from(document.querySelectorAll('[role="option"]'))
    const target = opts.find((o) => (o.textContent || '').includes('${labelNeedle}'))
    if (!target) return false
    target.click()
    return true
  })()`)
  await sleep(350)
  return ok
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  const TG = await resolveTgBase()
  try {
    await page.goto(BASE + '/', { timeout: 60000 })
    await sleep(2500)
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-transcode"]');
      if(el) el.click();
    })()`)
    await waitFor(page, '[data-testid="transcode-panel"]', 15000)

    // 等 ffmpeg 探测落定：处置框消失 + 主按钮可点。
    let ready = false
    for (let i = 0; i < 40; i++) {
      ready = await page.evaluate(`(function(){
        const rem = document.querySelector('[data-testid="transcode-remediation"]')
        const pick = document.querySelector('[data-testid="transcode-pick-source"]')
        return !rem && !!pick && pick.disabled === false
      })()`)
      if (ready) break
      await sleep(500)
    }
    check('前置：ffmpeg 就绪（无处置框 + 主按钮可点）', ready)

    // ── C1（BUG-760）：就绪态无状态卡；停用 → 处置框；恢复 → 消失 ──
    const hasCard = await page.evaluate(
      `!!document.querySelector('[data-testid="transcode-ffmpeg-status"]')`,
    )
    check('C1a 就绪态无 ffmpeg 状态卡（装回旧实现必 FAIL）', !hasCard)

    // 制造不可用：停用 ffmpeg 组件（PUT /api/tools/ffmpeg），导航离开再回来触发重探。
    const dis = await api(TG, '/api/tools/ffmpeg', 'PUT', { enabled: false })
    check('C1b 前置：停用 ffmpeg 成功', dis.status === 200, `status=${dis.status}`)
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-download"]');
      if(el) el.click();
    })()`)
    await sleep(600)
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-transcode"]');
      if(el) el.click();
    })()`)
    // 探测是异步的（重挂载 + /api/tools 往返）：轮询等处置框出现，不做固定 sleep 猜测。
    let rem = null
    for (let i = 0; i < 40 && !rem; i++) {
      await sleep(500)
      rem = await page.evaluate(`(function(){
        const r = document.querySelector('[data-testid="transcode-remediation"]')
        if (!r) return null
        const pick = document.querySelector('[data-testid="transcode-pick-source"]')
        return {
          reason: (document.querySelector('[data-testid="transcode-remediation-reason"]')||{}).textContent || '',
          hasOpenSettings: !!document.querySelector('[data-testid="transcode-open-settings"]'),
          hasRecheck: !!document.querySelector('[data-testid="transcode-recheck"]'),
          pickDisabled: pick ? pick.disabled : null,
        }
      })()`)
    }
    check('C1c 未就绪出现处置框（反向证伪：旧实现只是黄卡无处置）',
      !!rem && rem.hasOpenSettings && rem.hasRecheck && rem.pickDisabled === true,
      JSON.stringify(rem && { hasOpenSettings: rem.hasOpenSettings, hasRecheck: rem.hasRecheck, pickDisabled: rem.pickDisabled }))
    await page.screenshot(path.join(shotDir, 'p1-remediation.png'))

    const en = await api(TG, '/api/tools/ffmpeg', 'PUT', { enabled: true })
    check('C1d 前置：恢复 ffmpeg 成功', en.status === 200, `status=${en.status}`)
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-download"]');
      if(el) el.click();
    })()`)
    await sleep(600)
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-transcode"]');
      if(el) el.click();
    })()`)
    let ready2 = false
    for (let i = 0; i < 40; i++) {
      ready2 = await page.evaluate(`(function(){
        const rem = document.querySelector('[data-testid="transcode-remediation"]')
        const pick = document.querySelector('[data-testid="transcode-pick-source"]')
        return !rem && !!pick && pick.disabled === false
      })()`)
      if (ready2) break
      await sleep(500)
    }
    check('C1e 恢复就绪后处置框消失', ready2)

    // ── C2（BUG-756）：主栏全宽 + 高级默认收起 ──
    const ia = await page.evaluate(`(function(){
      const panel = document.querySelector('[data-testid="transcode-panel"]')
      const main = document.querySelector('[data-testid="transcode-main"]')
      const adv = document.querySelector('[data-testid="transcode-advanced"]')
      const encoderInDom = !!document.querySelector('[data-testid="transcode-encoder"]')
      if (!panel || !main || !adv) return null
      const pr = panel.getBoundingClientRect()
      const mr = main.getBoundingClientRect()
      // 视口相对教训（BUG-321）：直接量两元素 rect，不做父容器换算。
      return {
        ratio: mr.width / pr.width,
        advExpanded: adv.getAttribute('aria-expanded'),
        encoderInDom,
      }
    })()`)
    check('C2a 任务流主栏全宽（宽度 ≈ 面板宽）', !!ia && ia.ratio > 0.95, ia && `ratio=${ia.ratio.toFixed(3)}`)
    check('C2b 「高级」默认收起（旧实现参数平铺必 FAIL）',
      !!ia && ia.advExpanded === 'false' && !ia.encoderInDom,
      ia && `aria-expanded=${ia.advExpanded}`)
    await page.evaluate(`document.querySelector('[data-testid="transcode-advanced"]').click()`)
    await sleep(400)
    const advOpen = await page.evaluate(`(function(){
      return {
        expanded: document.querySelector('[data-testid="transcode-advanced"]')?.getAttribute('aria-expanded') === 'true',
        hasEncoder: !!document.querySelector('[data-testid="transcode-encoder"]'),
        hasCommand: !!document.querySelector('[data-testid="transcode-command"]'),
        hasHwDecode: !!document.querySelector('[data-testid="transcode-hw-decode"]'),
      }
    })()`)
    check('C2c 展开后参数/命令/硬解覆写出现',
      advOpen.expanded && advOpen.hasEncoder && advOpen.hasCommand && advOpen.hasHwDecode,
      JSON.stringify(advOpen))

    // ── C3（BUG-756）：并发徽标 ──
    const badge = await page.evaluate(`(function(){
      const b = document.querySelector('[data-testid="transcode-concurrency"]')
      return b ? { mode: b.dataset.mode, text: b.textContent.trim() } : null
    })()`)
    check('C3 并发徽标存在且 auto 文本（旧实现无徽标必 FAIL）',
      !!badge && badge.mode === 'auto' && /自动/.test(badge.text),
      JSON.stringify(badge))

    // ── C4（BUG-757）：预览命令 inherit 含 -hwaccel / off 不含（双向切换）──
    const cmdInherit = await page.evaluate(
      `document.querySelector('[data-testid="transcode-command"]')?.textContent || ''`,
    )
    check('C4a inherit（active_hwaccel 非 null）预览含 -hwaccel',
      cmdInherit.includes('-hwaccel'), cmdInherit.slice(0, 110))
    check('C4b 前置：覆写「纯软解」可选', await pickOption(page, 'transcode-hw-decode', '纯软解'))
    await sleep(400)
    const cmdOff = await page.evaluate(
      `document.querySelector('[data-testid="transcode-command"]')?.textContent || ''`,
    )
    check('C4b 覆写纯软解后预览不含 -hwaccel（反向证伪）',
      !cmdOff.includes('-hwaccel') && cmdOff.includes('-i'), cmdOff.slice(0, 110))
    await pickOption(page, 'transcode-hw-decode', '继承设置')
    await sleep(400)
    const cmdBack = await page.evaluate(
      `document.querySelector('[data-testid="transcode-command"]')?.textContent || ''`,
    )
    check('C4c 切回 inherit 后 -hwaccel 恢复出现',
      cmdBack.includes('-hwaccel') && cmdBack !== cmdOff)
    await page.screenshot(path.join(shotDir, 'p1-advanced-open.png'))

    // ── C5（BUG-757）：真实任务 job.command 同规则，夹具自清 ──
    const list = await api(TG, '/api/media/items?kind=video&hasBytes=true&limit=200')
    const cand = (list.data?.items || [])
      .filter((it) => (it.duration || 0) > 0 && (it.duration || 0) <= 40 && it.size > 0)
      .sort((a, b) => a.size - b.size)[0]
    if (cand) {
      const mk = (hw) => ({
        itemId: cand.id,
        params: {
          videoEncoder: 'libx264', quality: 28, speedPreset: 'veryfast',
          scaleHeight: null, container: 'mkv', audioEncoder: 'copy',
          audioBitrateKbps: 128, hwDecode: hw,
        },
      })
      const j1 = await api(TG, '/api/media/transcode/jobs', 'POST', mk('off'))
      check('C5a 前置：off 作业入队', j1.status === 200 && j1.data?.job?.id, `status=${j1.status}`)
      await sleep(2500) // 调度器 50ms 合并 + launch 覆写 command
      const g1 = j1.data?.job?.id ? await api(TG, `/api/media/transcode/jobs`) : null
      const row1 = g1?.data?.jobs?.find((x) => x.id === j1.data.job.id)
      const cmd1 = row1?.command || ''
      const noHw = !cmd1.includes('-hwaccel')
      check('C5a off 作业真命令无硬解参数（引擎侧反向证伪）', noHw,
        noHw ? '' : cmd1.slice(0, 140))
      // 终结 + 清理夹具（验收夹具自己清干净）
      if (row1 && (row1.status === 'running' || row1.status === 'queued')) {
        await api(TG, `/api/media/transcode/jobs/${row1.id}/cancel`, 'POST')
      }
      await api(TG, `/api/media/transcode/jobs/${row1?.id}`, 'DELETE')

      const j2 = await api(TG, '/api/media/transcode/jobs', 'POST', mk('inherit'))
      check('C5b 前置：inherit 作业入队', j2.status === 200 && j2.data?.job?.id, `status=${j2.status}`)
      await sleep(2500)
      const g2 = j2.data?.job?.id ? await api(TG, `/api/media/transcode/jobs`) : null
      const row2 = g2?.data?.jobs?.find((x) => x.id === j2.data.job.id)
      const cmd2 = row2?.command || ''
      check('C5b inherit 作业真命令含 -hwaccel（设置页生效配置穿透到批量转码）',
        cmd2.includes('-hwaccel'), cmd2.includes('-hwaccel') ? '' : cmd2.slice(0, 140))
      if (row2 && (row2.status === 'running' || row2.status === 'queued')) {
        await api(TG, `/api/media/transcode/jobs/${row2.id}/cancel`, 'POST')
      }
      await api(TG, `/api/media/transcode/jobs/${row2?.id}`, 'DELETE')
      const after = await api(TG, '/api/media/transcode/jobs')
      const residue = (after.data?.jobs || []).filter((x) => x.itemId === cand.id && x.status !== 'running')
      check('C5c 夹具清理：无本脚本遗留任务', residue.length === 0, `residue=${residue.length}`)
    } else {
      check('C5 跳过：无 ≤40s 短素材', false, 'no candidate')
    }

    // ── C6（BUG-757）：设置页 hwaccel 文案含「播放」作用域 ──
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="nav-settings"]');
      if(el) el.click();
    })()`)
    await sleep(1200)
    // ffmpeg 卡在「插件」分区（M0 分区锚点），tgTools 异步加载后才渲染真实控件。
    await page.evaluate(`(function(){
      const el=document.querySelector('[data-testid="settings-tab-plugins"]');
      if(el) el.click();
    })()`)
    let scope = null
    for (let i = 0; i < 40 && !scope; i++) {
      await sleep(500)
      scope = await page.evaluate(`(function(){
        const hint = document.querySelector('[data-testid="ffmpeg-hwaccel-hint"]')
        return hint ? { hint: hint.textContent || '' } : null
      })()`)
    }
    check('C6 设置页 hwaccel 文案含「播放」作用域字样（旧文案无播放必 FAIL）',
      !!scope && scope.hint.includes('硬件解码') === false && scope.hint.includes('播放'),
      scope && scope.hint.slice(0, 80))
    await page.screenshot(path.join(shotDir, 'p1-settings-scope.png'))

    console.log(`\\nRESULT: ${pass} PASS / ${fail} FAIL  shots -> ${shotDir}`)
    process.exitCode = fail === 0 ? 0 : 1
  } catch (e) {
    console.error('SCRIPT ERROR:', e && e.stack ? e.stack : e)
    process.exitCode = 2
  } finally {
    await browser.close().catch(() => {})
  }
})()
