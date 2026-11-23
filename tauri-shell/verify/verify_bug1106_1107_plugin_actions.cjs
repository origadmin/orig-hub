#!/usr/bin/env node
'use strict'
/**
 * BUG-1106/1107：插件声明式动作必须有可见结果。
 *  - preview intent → 打开宿主唯一播放器（不是点了没反应）；
 *  - ingest intent  → 进入标准流程容器（详情预填→确认→任务态），BUG-1143 起不再是一行 toast；
 *  - 插件 service 必须能解析宿主 ffmpeg，并直出可 Range 的预览字节。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const PLUGIN = path.resolve(ROOT, '..', '..', 'orig-hub-stream-ingest')
const APP = 'http://127.0.0.1:5180/'
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}
const read = (p) => fs.readFileSync(p, 'utf8')

function staticChecks(s) {
  check('S1 宿主按 intent=preview 打开播放器', /a\.intent === 'preview'/.test(s.renderer) && /onOpenViewer\(viewer as/.test(s.renderer))
  check('S2 动作结果有独立可见出口', /data-testid="plugin-action-result"/.test(s.renderer))
  check('S3 插件页把播放器入口接进宿主 store', /onOpenViewer=\{openViewer\}/.test(s.mainLayout) && /onOpenViewer=\{onOpenViewer\}/.test(s.pluginPage))
  check('S4 UI 入口已登记', /plugin-action-result/.test(s.uiEntries))
  // BUG-1143：入库已从 notify 一行提示升级为 intent=ingest 标准流程容器。
  check('S5 在线流模板声明 preview/ingest 流程', /"intent": "preview"/.test(s.uiList) && /"intent": "ingest"/.test(s.uiList) && /"tasksPath"/.test(s.uiList))
  check('S6 插件用宿主 ffmpeg 解析链', /require\('\.\/tools'\)/.test(s.hls) && /resolveTool\('ffmpeg'\)/.test(s.hls) && /resolveTool\('ffprobe'\)/.test(s.hls))
  check('S7 tools.js 覆盖 LOCALAPPDATA/OrigHub/bin', /OrigHub', 'bin'/.test(s.tools) || /OrigHub.*bin/.test(s.tools))
  check('S8 插件直出 Range 预览', /p\.startsWith\('\/preview\/'\)/.test(s.server) && /content-range/.test(s.server))
  check('S9 prepare 返回 viewer，ingest 返回 message', /viewer:\s*\{/.test(s.server) && /message: `已入库/.test(s.server))
}

function sources() {
  return {
    renderer: read(path.join(ROOT, 'src', 'shell', 'TemplateRenderer.tsx')),
    daemon: read(path.join(ROOT, 'src', 'api', 'daemon.ts')),
    mainLayout: read(path.join(ROOT, 'src', 'shell', 'MainLayout.tsx')),
    pluginPage: read(path.join(ROOT, 'src', 'shell', 'PluginPage.tsx')),
    uiEntries: read(path.resolve(ROOT, '..', 'docs', 'standards', 'ui-entries.md')),
    uiList: read(path.join(PLUGIN, 'ui', 'list.json')),
    hls: read(path.join(PLUGIN, 'lib', 'hls.js')),
    tools: read(path.join(PLUGIN, 'lib', 'tools.js')),
    server: read(path.join(PLUGIN, 'server.js')),
  }
}

async function installFetchStub(page) {
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    window.__stubCalls = []
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url
      const method = (init && init.method) || (input && input.method) || 'GET'
      window.__stubCalls.push({ url, method })
      const json = (body) => new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
      if (url.includes('/api/plugin/stream-ingest/list')) {
        return json({ items: [{ id: 'stub-1', title: '验收条目', score: 9, episodeCount: 1, playAt: '-' }] })
      }
      if (url.includes('/api/plugin/stream-ingest/prepare')) {
        return json({
          message: '第1集已准备，正在打开播放器',
          viewer: {
            title: '验收条目 · 第1集',
            index: 0,
            items: [{
              key: 'stub-1:ep1', chatId: 0, messageId: 0, kind: 'video',
              caption: '', description: '验收条目', src: 'http://127.0.0.1:19814/preview/stub-1/ep-1.mp4',
              delivery: 'local', hasBytes: true, source: 'plugin:stream-ingest',
            }],
          },
        })
      }
      if (url.includes('/api/plugin/stream-ingest/detail')) {
        return json({ id: 'stub-1', title: '验收条目', episodes: [{ ep: 1 }, { ep: 2 }] })
      }
      if (url.includes('/api/plugin/stream-ingest/ingest')) {
        return json({ ohcId: 'stub-1', message: '已入库：1 集' })
      }
      if (url.includes('/api/plugin/stream-ingest/tasks')) {
        return json({ rows: [{ id: 'stub-task', status: 'done', progress: 100, note: '验收任务完成' }] })
      }
      return original(input, init)
    }
  })
}

;(async () => {
  const s = sources()
  staticChecks(s)
  if (process.argv.includes('--teeth')) {
    const badRenderer = s.renderer.replace(/a\.intent === 'preview'/g, 'false')
    const badList = s.uiList.replace(/"intent": "preview"/g, '').replace(/"intent": "notify"/g, '')
    const badHls = s.hls.replace(/resolveTool\('ffmpeg'\)/g, "'ffmpeg'").replace(/resolveTool\('ffprobe'\)/g, "'ffprobe'")
    const badServer = s.server.replace(/p\.startsWith\('\/preview\/'\)/g, 'false')
    let teethFail = 0
    const t = (name, ok) => { if (ok) console.log(`PASS ${name}`); else { teethFail += 1; console.log(`FAIL ${name}`) } }
    t('T1 剥掉 preview intent 后宿主分支判红', !/a\.intent === 'preview'/.test(badRenderer))
    t('T2 剥掉模板 intent 后声明判红', !/"intent": "preview"/.test(badList))
    t('T3 剥掉 ffmpeg 解析后工具判红', !/resolveTool\('ffmpeg'\)/.test(badHls))
    t('T4 剥掉 preview 路由后字节判红', !/p\.startsWith\('\/preview\/'\)/.test(badServer))
    console.log(`\n${teethFail === 0 ? 'PASS' : 'FAIL'} teeth - ${teethFail} failed`)
    process.exit(teethFail === 0 ? 0 : 1)
  }

  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await installFetchStub(page)
    await page.click('[data-testid="nav-plugin-stream-ingest"]')
    // BUG-1143：在线流从 table 迁到 card 布局，行出口是 plugin-card/action（不再有 plugin-row）。
    await page.waitForFunction(() => !!document.querySelector('[data-testid="plugin-action-prepare"]'), {
      timeout: 15000,
      intervalMs: 200,
    })

    await page.click('[data-testid="plugin-action-prepare"]')
    let opened = false
    try {
      await page.waitForFunction(() => !!document.querySelector('[data-testid="media-viewer"] video'), {
        timeout: 8000,
        intervalMs: 200,
      })
      opened = true
    } catch { /* 判红 */ }
    check('R1 播放动作打开唯一播放器', opened)
    const previewSrc = opened ? await page.evaluate(() => {
      const v = document.querySelector('[data-testid="media-viewer"] video')
      return v ? (v.currentSrc || v.src) : ''
    }) : ''
    check('R2 播放器拿到插件预览字节地址', previewSrc.includes('/preview/'), previewSrc)
    await page.evaluate(() => window.__origStore.getState().closeViewer())
    await delay(400)

    // BUG-1143：入库不再是点击即 POST + 一行 toast，而是标准流程容器（详情预填→确认→任务态）。
    await page.click('[data-testid="plugin-action-ingest"]')
    let flowVisible = false
    try {
      await page.waitForFunction((sel) => {
        const el = document.querySelector(sel)
        return !!el && getComputedStyle(el).display !== 'none'
      }, { timeout: 8000, intervalMs: 200, args: ['[data-testid="plugin-ingest-dialog"]'] })
      flowVisible = true
    } catch { /* 判红 */ }
    check('R3 入库动作进入流程容器而非一行提示', flowVisible, '')

    await page.waitForFunction(() => {
      const a = document.querySelector('[data-testid="plugin-ingest-field-fromEp"]')
      const b = document.querySelector('[data-testid="plugin-ingest-field-toEp"]')
      return !!a && !!b && String(a.value).length > 0 && String(b.value).length > 0
    }, { timeout: 8000, intervalMs: 200 })
    await page.click('[data-testid="plugin-ingest-submit"]')
    let taskVisible = false
    try {
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="plugin-ingest-task-list"]')
        return !!el && /done/.test(el.textContent || '')
      }, { timeout: 8000, intervalMs: 200 })
      taskVisible = true
    } catch { /* 判红 */ }
    const taskText = taskVisible ? await page.evaluate(() => document.querySelector('[data-testid="plugin-ingest-task-list"]').textContent.trim()) : ''
    check('R3b 确认后出现任务真源', taskVisible, taskText.slice(0, 80))

    const calls = await page.evaluate(() => window.__stubCalls.map((x) => ({ url: x.url, method: x.method })))
    check('R4 prepare/ingest 都真实发起 POST', calls.some((x) => x.url.includes('/prepare') && x.method === 'POST') && calls.some((x) => x.url.includes('/ingest') && x.method === 'POST'), JSON.stringify(calls))
  } finally {
    await browser.close().catch(() => {})
  }
  console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} - ${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error('verify_bug1106_1107_plugin_actions: crashed', e && e.stack ? e.stack : e)
  process.exit(1)
})
