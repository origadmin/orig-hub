'use strict'
/**
 * BUG-754 / BUG-755 验收（真实栈 + 真实截图 + 真实转码）。
 *
 * 判据（界面一律走 `data-testid`，不用模糊文本）：
 *   1. 侧栏插件分组名为「插件」（不再是「采集插件」），组内 `nav-transcode` 可见；
 *   2. 点进「格式转换」→ `transcode-panel` 挂载，ffmpeg 状态卡 `data-ready="1"`
 *      且版本/路径非空（插件必须先检查 ffmpeg）；
 *   3. 参数绑定是真的：切「压缩」预设 → 命令预览出现 `-crf 28` + `scale=-2:720`，
 *      切「高画质」→ 变成 MKV + `-c:a copy` 且**没有** `faststart`
 *      （反向证伪：若预览是写死的，两次输出就会相同）；
 *   4. 素材选择器能列出已落盘视频、可勾选、确认按钮被解锁；
 *   5. 引擎端到端：挑一个 ≤60s 的条目真跑一次转码 → `done` + 产物字节存在 +
 *      注册为新条目（源条目仍在），随后清理（删任务 / 删新条目 / 删产物字节）。
 *
 * 用法：node tauri-shell/verify/verify_bug754_transcode_plugin.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '../..')
const SHOTS = path.join(ROOT, 'verify_shots', 'bug754')
fs.mkdirSync(SHOTS, { recursive: true })

let checks = 0
function check(name, ok, extra = '') {
  checks += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' :: ' + extra : ''}`)
  if (!ok) process.exitCode = 1
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function clickTestId(page, id, { timeout = 8000 } = {}) {
  const sel = `[data-testid="${id}"]`
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      el.click()
      return true
    }, sel)
    if (hit) return true
    await sleep(250)
  }
  return false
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

/** orig-tg 端口从 daemon 配置解析（禁止硬编码运维知识：端口可能顺延）。 */
async function resolveTgBase() {
  try {
    const res = await fetch('http://127.0.0.1:19786/api/config')
    const cfg = await res.json()
    const port = Number(cfg.tg_port || cfg.tgPort || 0)
    if (port > 0) return `http://127.0.0.1:${port}`
  } catch {
    /* daemon 不可达时回退默认端口 */
  }
  return 'http://127.0.0.1:19787'
}

/**
 * 媒体库端点的宿主是 **daemon（19786）**，不是 orig-tg（BUG-805 定案）。
 *
 * 本脚本第 5 步曾复用 `resolveTgBase()`（orig-tg 的 tg_port）去拉 `/api/media/*`，
 * 于是每次都在 404 上把整条端到端链路判成「异常」—— 假红。两个基址分开解析。
 */
async function resolveDaemonBase() {
  const env = process.env.ORIG_DAEMON_URL
  if (env) return env.replace(/\/$/, '')
  return 'http://127.0.0.1:19786'
}

async function api(base, p, method = 'GET', body = null) {
  const res = await fetch(base + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* 非 JSON 响应：保留 status */
  }
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 200)}`)
  return json
}

;(async () => {
  const browser = await cdp.launch()
  const page = await browser.newPage()
  const cleanup = { jobIds: [], itemIds: [], seriesIds: [] }
  try {
    await page.goto('http://127.0.0.1:5180/', { timeout: 60000 })
    await page.evaluate(() => document.readyState).catch(() => null)

    const navs = await waitFor(page, '[data-testid^="nav-"]', 30000)
    check('app mounted (nav items present)', navs > 0, `nav=${navs}`)

    // 1) 插件分组改名（BUG-755）：分组标签必须是「插件」，且不再出现「采集插件」。
    const groupInfo = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('nav *'))
        .filter((el) => el.children.length === 0)
        .map((el) => (el.textContent || '').trim())
        .filter(Boolean)
      return {
        hasPlugins: labels.includes('插件'),
        hasCollectPlugin: labels.includes('采集插件'),
        hasTranscodeNav: !!document.querySelector('[data-testid="nav-transcode"]'),
      }
    })
    check('sidebar group renamed to 插件', groupInfo.hasPlugins, JSON.stringify(groupInfo))
    check('旧名「采集插件」不再出现', !groupInfo.hasCollectPlugin)
    check('nav-transcode present', groupInfo.hasTranscodeNav)
    await page.screenshot(path.join(SHOTS, '01-sidebar-plugins.png'))

    // 2) 进入格式转换插件
    check('open transcode plugin', await clickTestId(page, 'nav-transcode'))
    const panel = await waitFor(page, '[data-testid="transcode-panel"]', 15000)
    check('transcode panel visible', panel > 0)

    // BUG-760（2026-11-03）：就绪态不渲染任何 ffmpeg 状态卡 —— 就绪信号改为
    // 「处置框不出现 + 主按钮可点」。检测是异步的，最多等 20s。
    let ready = false
    for (let i = 0; i < 40; i++) {
      ready = await page.evaluate(
        () =>
          !document.querySelector('[data-testid="transcode-remediation"]') &&
          (() => {
            const pick = document.querySelector('[data-testid="transcode-pick-source"]')
            return !!pick && pick.disabled === false
          })(),
      )
      if (ready) break
      await sleep(500)
    }
    check('ffmpeg ready (no remediation, pick enabled)', ready)
    // 反向证伪（BUG-760 验牙锚点）：就绪态下旧状态卡必须不存在 —— 装回旧实现必败。
    const statusCard = await page.evaluate(
      () => !!document.querySelector('[data-testid="transcode-ffmpeg-status"]'),
    )
    check('no ffmpeg status card in ready state', !statusCard)

    // BUG-972（2026-11-13）：版本/路径/预设/命令全部收进**单个设置项** —— 先打开弹窗再读。
    check('open settings dialog', await clickTestId(page, 'transcode-settings-open'))
    await sleep(400)
    const advOpen = await page.evaluate(
      () => !!document.querySelector('[data-testid="transcode-settings-panel"]'),
    )
    check('settings dialog open', advOpen)
    const ffmpegInfo = await page.evaluate(() => ({
      version: document.querySelector('[data-testid="transcode-ffmpeg-version"]')?.textContent || '',
      path: document.querySelector('[data-testid="transcode-ffmpeg-path"]')?.textContent || '',
      remediation: !!document.querySelector('[data-testid="transcode-remediation"]'),
    }))
    check('ffmpeg version shown (advanced grey line)', /ffmpeg v\d/.test(ffmpegInfo.version.trim()), ffmpegInfo.version)
    check('ffmpeg path shown (advanced)', /ffmpeg/i.test(ffmpegInfo.path), ffmpegInfo.path)
    check('no remediation banner when ready', !ffmpegInfo.remediation)

    // 3) 参数 → 命令预览（真绑定，非写死）
    check('apply compress preset', await clickTestId(page, 'transcode-preset-compress'))
    await sleep(400)
    const cmdCompress = await page.evaluate(
      () => document.querySelector('[data-testid="transcode-command"]')?.textContent || '',
    )
    check(
      'compress preset reflected in command (-crf 28 + scale 720)',
      cmdCompress.includes('-crf 28') && cmdCompress.includes('scale=-2:720'),
      cmdCompress.slice(0, 160),
    )
    check('command starts with resolved ffmpeg path', /ffmpeg/i.test(cmdCompress.slice(0, 120)))

    check('apply quality preset', await clickTestId(page, 'transcode-preset-quality'))
    await sleep(400)
    const cmdQuality = await page.evaluate(
      () => document.querySelector('[data-testid="transcode-command"]')?.textContent || '',
    )
    check(
      'quality preset switches audio to copy',
      cmdQuality.includes('-c:a copy'),
      cmdQuality.slice(0, 160),
    )
    // 反向证伪：高画质预设用 MKV ⇒ 不得出现 mp4 的 faststart；若两段命令相同则预览是假的。
    check('quality preset is mkv (no faststart)', !cmdQuality.includes('faststart'))
    check('two presets produce different commands', cmdCompress !== cmdQuality)
    await page.screenshot(path.join(SHOTS, '02-transcode-panel.png'))

    // BUG-972：弹窗是模态的（遮罩 fixed z-50）—— 后续素材选择器必须先关掉它，
    // 否则点击落在遮罩上，脚本会红在「dialog 打不开」这种假因上。
    check('close settings dialog', await clickTestId(page, 'transcode-settings-close'))
    await sleep(300)

    // 4) 素材选择器
    check('open source picker', await clickTestId(page, 'transcode-pick-source'))
    const dialog = await waitFor(page, '[data-testid="transcode-source-dialog"]', 15000)
    check('source dialog open', dialog > 0)
    const rows = await waitFor(page, '[data-testid^="transcode-source-item-"]', 20000)
    check('source rows listed', rows > 0, `rows=${rows}`)
    const first = await page.evaluate(() => {
      const el = document.querySelector('[data-testid^="transcode-source-item-"]')
      if (!el) return null
      const id = el.getAttribute('data-testid')
      el.click()
      return id
    })
    check('select one source', Boolean(first), String(first))
    await sleep(300)
    const confirm = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="transcode-source-confirm"]')
      return el ? { exists: true, disabled: el.disabled === true } : { exists: false, disabled: true }
    })
    check('confirm enabled after selection', confirm.exists && !confirm.disabled, JSON.stringify(confirm))
    await page.screenshot(path.join(SHOTS, '03-source-picker.png'))
    // 关掉对话框：本次不从这里入队（下面的引擎端到端挑最短素材，避免长时间占用）。
    await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('[data-testid="transcode-source-dialog"] button'))
      const cancel = btns.find((b) => (b.textContent || '').trim() === '取消')
      if (cancel) cancel.click()
    })
    await sleep(300)

    // 5) 引擎端到端：挑 ≤60s 的条目真跑一次，然后清理。
    const base = await resolveDaemonBase()
    const list = await api(base, '/api/media/items?kind=video&hasBytes=true&limit=200')
    const candidates = (list.items || [])
      .filter((it) => (it.duration || 0) > 0 && (it.duration || 0) <= 60 && it.size > 0)
      /*
       * `hasBytes=true` 是 DB 字段，不等于字节还在盘上（BUG-961 同源：历史条目
       * 仍被引用、file_path 指向的文件已不存在）。不过滤就会挑到这种条目，
       * 入队被引擎 422 `source file missing` 拒掉，把整条端到端链路误判成异常。
       */
      .filter((it) => it.filePath && fs.existsSync(it.filePath))
      .sort((a, b) => a.size - b.size)
    check('short video candidate found', candidates.length > 0, `n=${candidates.length}`)
    if (candidates.length > 0) {
      const item = candidates[0]
      const params = {
        videoEncoder: 'libx264',
        quality: 30,
        speedPreset: 'ultrafast',
        scaleHeight: 360,
        container: 'mp4',
        audioEncoder: 'none',
        audioBitrateKbps: 96,
      }
      const created = await api(base, '/api/media/transcode/jobs', 'POST', {
        itemId: item.id,
        params,
      })
      const job = created.job
      cleanup.jobIds.push(job.id)
      // BUG-759/P0 调度器语义：POST 只入队（queued），调度器负责起跑 ——
      // 创建即 running 是旧语义；queued 由随后 wait-for-done 链路兑现。
      check('job created (queued, scheduler-owned)', job.status === 'queued', `id=${job.id} item=${item.id} status=${job.status}`)

      let cur = job
      for (let i = 0; i < 90; i++) {
        await sleep(1000)
        const all = await api(base, '/api/media/transcode/jobs')
        cur = (all.jobs || []).find((j) => j.id === job.id) || cur
        if (['done', 'failed', 'canceled'].includes(cur.status)) break
      }
      check('job finished done', cur.status === 'done', `status=${cur.status} err=${cur.error || ''}`)
      check('output bytes exist', (cur.outBytes || 0) > 0, `bytes=${cur.outBytes}`)
      check('progress reached 100%', Math.round(cur.progress * 100) === 100)
      check('output registered as new item', (cur.newItemId || 0) > 0, `newItem=${cur.newItemId}`)

      if (cur.newItemId) {
        cleanup.itemIds.push(cur.newItemId)
        const it = await api(base, `/api/media/items/${cur.newItemId}`)
        check('new item is a video with bytes', it.kind === 'video' && it.bytesPresence === 'present',
          `kind=${it.kind} bytes=${it.bytesPresence}`)
        check('new item title carries 转换 suffix', String(it.title || '').includes('（转换）'), it.title)
        if (it.seriesId) cleanup.seriesIds.push(it.seriesId)
        // 源条目必须仍在（转码不改源）。
        const src = await api(base, `/api/media/items/${item.id}`)
        check('source item untouched', src.id === item.id && src.bytesPresence === 'present')
      }

      // 队列里要能看到这条任务（界面与引擎同一真源）。
      /*
       * BUG-973：这条任务是**脚本直连 API** 建的，不是本页动作 ⇒ 页面没有
       * `runPollLaneNow` 的离散事件；空任务流下 lane 走 30s 兜底。所以这里点一次
       * 页面级「刷新」（`transcode-refresh`）—— 既让断言在秒级内成立，又顺带
       * 验这个唯一手动刷新入口真的接到了同一条 lane。
       */
      await page.evaluate(() => {
        document.querySelector('[data-testid="transcode-refresh"]')?.click()
      })
      /*
       * 刷新走 lane（异步 fetch + 签名比对 + 渲染），固定 1500ms 在机器繁忙时会假红
       * （2026-11-13 实测：同一代码两次跑，一次 FAIL 一次 PASS —— 判据没错，等待点错）。
       * 改成轮询等待（上限 10s）：判据仍是「任务行必须在 DOM」，只是等在正确的时间点上。
       */
      let shown = false
      for (let k = 0; k < 20; k++) {
        shown = await page.evaluate(
          (jid) => !!document.querySelector(`[data-testid="transcode-job-${jid}"]`),
          job.id,
        )
        if (shown) break
        await sleep(500)
      }
      check('queue renders the finished job', shown, `job=${job.id}`)
      await page.screenshot(path.join(SHOTS, '04-queue-done.png'))
    }

    if (process.exitCode) console.log('（存在 FAIL，见上）')
    console.log(`checks=${checks}`)
  } catch (e) {
    check('no exception', false, String((e && e.message) || e))
  } finally {
    // 夹具清理：删任务 → 删新条目（连带删字节）→ 删自动创建的剧集。
    try {
      const base = await resolveDaemonBase()
      for (const id of cleanup.jobIds) {
        await api(base, `/api/media/transcode/jobs/${id}`, 'DELETE').catch(() => {})
      }
      for (const id of cleanup.itemIds) {
        await api(base, `/api/media/items/${id}`, 'DELETE').catch(() => {})
      }
      for (const id of cleanup.seriesIds) {
        await api(base, `/api/media/series/${id}`, 'DELETE').catch(() => {})
      }
    } catch {
      /* 清理失败不改变结论 */
    }
    await browser.close().catch(() => {})
  }
})()
