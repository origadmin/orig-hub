'use strict'

/**
 * verify_bug_import_conflict.cjs — 入库冲突「更优源对比选择」验收（2026-11-06 新需求）。
 *
 * 验收点：
 *   1. 把一条「未归属视频」挂到**已有主版本视频**的分集时，弹出并排对比对话框
 *      （data-testid="source-compare-dialog"）。
 *   2. 对话框如实并排呈现用户点名的文字可对照维度：清晰度 / 码流 / 视频大小 /
 *      是否带水印 / 内容指纹，且两列取值不同（模拟一个明显更优的候选）。
 *   3. 点「用候选作主源」后：对话框关闭，且该集主版本切换为候选（API 复查 itemId 变化）。
 *
 * 自举：脚本通过媒体 API（orig-tg :19787）自行播种一个冲突场景
 *   （建系列 → 建两条视频条目，分别设不同 分辨率/水印 → 一条作为某集主版本 → 另一条留作未归属候选），
 *   不依赖任何手置数据。
 *
 * 运行前提（用户动作，AI 不代跑）：
 *   - 引擎已 `cargo build --release` + 五副本同步 + 重启（dev_services.py --stop → build → sync → --start）。
 *   - vite(:5180) 与 orig-tg(:19787) 均在线。
 *   - 本机有可用浏览器（CDP）。
 */

const cdp = require('./lib/cdp.cjs')
const fs = require('fs')
const os = require('os')
const path = require('path')
const APP = 'http://127.0.0.1:5180/'
// BUG-805 / D2-B：媒体库端点注册在 orig-daemon(19786)，**不是** orig-tg(19787)。
// 上一版写 19787 时所有 API 播种都吃 404，脚本根本没验到产品。
const DAEMON = 'http://127.0.0.1:19786'

const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(method, path, body) {
  const res = await fetch(`${DAEMON}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch (_e) { /* non-json */ }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`)
  return json
}

async function seedConflict() {
  // 本地导入**必须带绝对 path**：`import_media_items` 对 source=local 且 path 缺省的行走
  // `continue` 静默跳过（routes.rs:5064）⇒ 上一版只给 title/size/duration 时 `ids` 恒为空，
  // 后续 PATCH /api/media/items/undefined 直接 400。size 仍按脚本体量传入（文件本身只需存在，
  // 内容不同以保证 content hash 不同、不被 BUG-407 归并判据视为同一份）。
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-conflict-'))
  const mkFile = (name, bytes) => {
    const p = path.join(tmpDir, name)
    fs.writeFileSync(p, Buffer.alloc(bytes, name.length))
    return p
  }
  // 1) 两条视频条目（size/duration 经 import 落库；width/height/watermark 经 PATCH 补）
  const a = await api('POST', '/api/media/items', {
    items: [
      { source: 'local', kind: 'video', title: 'Seed-Main', path: mkFile('seed-main.mp4', 4096), size: 1024 * 1024 * 220, duration: 120 },
      { source: 'local', kind: 'video', title: 'Seed-Candidate', path: mkFile('seed-candidate.mp4', 2048), size: 1024 * 1024 * 85, duration: 120 },
    ],
  })
  const [idA, idB] = a.ids
  if (!idA || !idB) {
    throw new Error(`[seed] 导入未返回 ids（body=${JSON.stringify(a)}）—— 本地导入缺 path 会被静默跳过`)
  }
  // 2) 主版本：1080p + 带水印；候选：720p + 无水印（制造明显可对照差异）
  await api('PATCH', `/api/media/items/${idA}`, { width: 1920, height: 1080, hasWatermark: true, contentType: 'main' })
  await api('PATCH', `/api/media/items/${idB}`, { width: 1280, height: 720, hasWatermark: false, contentType: 'main' })
  // 3) 主版本所在剧集 = 导入时 BUG-304「导入即成剧」自动建的那一个。
  //    不能再「新建系列 + append」（旧写法）：条目已被自动归入自己的单集剧集，
  //    append 到别的剧集返回 `{"added":0}`，详情 episodes 恒空 ⇒ 详情页空态、
  //    永远等不到 `episode-source-attach`。
  // 候选列表 = `GET /api/media/items?kind=video&unassigned=1`；而 BUG-304「导入即成剧」
  // 会给每条本地导入自动建一个单集剧集 ⇒ 候选根本不出现。删掉候选自己的剧集即可解除归属
  // （`DELETE /api/media/series/:id` 只解绑、保留条目），主版本所在剧集不动。
  const itemB = await api('GET', `/api/media/items/${idB}`)
  if (itemB && itemB.seriesId) {
    await api('DELETE', `/api/media/series/${itemB.seriesId}`)
  }
  const itemA = await api('GET', `/api/media/items/${idA}`)
  const seriesId = itemA && itemA.seriesId
  if (!seriesId) {
    throw new Error(`[seed] item ${idA} 未自动归入剧集（BUG-304 自愈未生效），无法构造冲突场景`)
  }
  return { seriesId, idA, idB, tmpDir }
}

async function getPrimaryItemId(seriesId) {
  const s = await api('GET', `/api/media/series/${seriesId}`)
  const ep = s.episodes && s.episodes[0]
  return ep ? ep.itemId : null
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT_FAILED: ' + msg)
  console.log('  ✓ ' + msg)
}

/**
 * 引擎版本预检：新字段 `contentType` 由本轮 `media_item` 迁移 + ITEM_SELECT 投影下发。
 * 运行栈仍是旧二进制时它必然缺席 —— 此时**不假绿、不误报功能坏了**，
 * 明确输出 ENGINE_PENDING 并把重建/替换命令原样打印给用户。
 */
async function engineReady() {
  const r = await fetch(`${DAEMON}/api/media/items?limit=1`)
  if (!r.ok) return { ok: false, why: `daemon /api/media/items -> ${r.status}` }
  const j = await r.json()
  const one = (j.items || [])[0]
  if (one && 'contentType' in one) return { ok: true }
  return {
    ok: false,
    why: '运行中引擎未下发 media_item.contentType（旧二进制）',
  }
}

async function cleanup(seed) {
  for (const p of [
    `/api/media/series/${seed.seriesId}`,
    `/api/media/items/${seed.idA}`,
    `/api/media/items/${seed.idB}`,
  ]) {
    try {
      await api('DELETE', p)
    } catch (e) {
      console.warn('[cleanup] ' + p + ' -> ' + e.message)
    }
  }
  if (seed.tmpDir) fs.rmSync(seed.tmpDir, { recursive: true, force: true })
  // 夹具自己清干净 + 「残留=0」断言（验收铁律）。
  for (const id of [seed.idA, seed.idB]) {
    const r = await fetch(`${DAEMON}/api/media/items/${id}`)
    assert(r.status === 404, `夹具残留=0（item ${id} 已删）`)
  }
}

async function main() {
  // 旧引擎不假绿：明确挂起，并把可直接复制的重建/替换命令交给用户（dev/bin 归属用户）。
  const ready = await engineReady()
  if (!ready.ok) {
    console.error('[verify] ENGINE_PENDING — ' + ready.why)
    console.error('[verify] 本脚本未跑，也不算通过。用户按顺序执行后再跑：')
    console.error('  python scripts/dev_services.py --stop')
    console.error('  cd download-engine && cargo build --release')
    console.error('  sh scripts/sync-sidecars.sh')
    console.error('  python scripts/bin-update.py prepare --target orig-tg.exe --source download-engine/target/release/orig-tg.exe')
    console.error('  python scripts/bin-update.py apply --target orig-tg.exe   # 退出 bin 任务后（同意路径）')
    console.error('  python scripts/dev_services.py --start')
    process.exitCode = 2
    return
  }
  const browser = await cdp.launch({ headless: true })
  let seed
  try {
    console.log('[seed] creating conflict scenario via API...')
    seed = await seedConflict()
    console.log(`[seed] series=${seed.seriesId} main=${seed.idA} candidate=${seed.idB}`)

    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 1500 })
    await page.waitForFunction(() => !!window.__origStore, { timeout: 20000, intervalMs: 200 })

    // 打开该系列详情：系列墙分页且非创建序（实测 126 部只渲染 96 张卡片，刚播种的系列
    // 不在首屏）⇒ 点卡片无法稳定命中。dev 构建把面板内的 `openSeries` 挂到
    // `window.__origPanel`，暴露的就是卡片点击执行的同一个函数（含 detail 加载）。
    // 禁用标题/文案模糊匹配（BUG-394 教训）。
    await page.waitForFunction(() => Boolean(window.__origPanel), { timeout: 20000, intervalMs: 200 })
    await page.evaluate(sid => window.__origPanel.openSeries(sid), seed.seriesId)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-source-attach"]'),
      { timeout: 15000, intervalMs: 200 },
    )
    console.log('[ui] series detail open')

    // 展开「挂载备用源」面板
    await page.click('[data-testid="episode-source-attach"]')
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-source-attach-list"]'),
      { timeout: 8000, intervalMs: 200 },
    )
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="episode-source-attach-pick"]'),
      { timeout: 8000, intervalMs: 200 },
    )

    // 点**自己播种的那一条**候选的「挂入」→ 应触发冲突对比对话框（而非静默挂备源）。
    // 不能按顺序点第一个：候选列表最多 50 条，库里别人的条目会排在前面（实测点到 1920×1080
    // 的另一条，断言才炸）。按 data-item-id 精确定位（禁文案模糊匹配，BUG-394 教训）。
    await page.waitForFunction(
      id => !!document.querySelector(`[data-testid="episode-source-attach-pick"][data-item-id="${id}"]`),
      { timeout: 8000, intervalMs: 200, args: [seed.idB] },
    )
    await page.click(`[data-testid="episode-source-attach-pick"][data-item-id="${seed.idB}"]`)
    await page.waitForFunction(
      () => !!document.querySelector('[data-testid="source-compare-dialog"]'),
      { timeout: 8000, intervalMs: 200 },
    )
    assert(true, '冲突时弹出并排对比对话框 source-compare-dialog')

    // 校验两列文字对照维度齐全且取值不同
    const cmp = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="source-compare-dialog"]')
      return { text: dlg ? dlg.innerText : '' }
    })
    const t = cmp.text
    for (const label of ['清晰度', '码流', '视频大小', '是否带水印', '内容指纹']) {
      assert(t.includes(label), `对比表含维度：${label}`)
    }
    assert(t.includes('1920×1080') && t.includes('1280×720'), '两列分辨率不同 (1920×1080 vs 1280×720)')
    assert(t.includes('带水印') && t.includes('无水印'), '两列水印状态不同 (带水印 vs 无水印)')
    assert(t.includes('220') && t.includes('85'), '两列文件大小不同')

    // 选「用候选作主源」
    const before = await getPrimaryItemId(seed.seriesId)
    await page.click('[data-testid="source-compare-use-main"]')
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="source-compare-dialog"]'),
      { timeout: 8000, intervalMs: 200 },
    )
    await delay(800)
    const after = await getPrimaryItemId(seed.seriesId)
    assert(before === seed.idA, '切换前主版本为原主条目')
    assert(after === seed.idB, `切换后主版本变为候选条目 (${seed.idB})`)

    console.log('\n[verify] PASS — 入库冲突更优源对比选择 全验收点通过')
  } finally {
    if (seed) await cleanup(seed)
    await browser.close()
  }
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e && e.stack ? e.stack : e)
  process.exit(1)
})
