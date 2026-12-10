#!/usr/bin/env node
'use strict'
/**
 * BUG-1340 判据：水印识别链路 502（`watermark-detect-plugin-failed`）。
 *
 * 2026-12-10 取证（真栈 daemon 19786 / 插件 19832 / tesseract v5.5.3）：
 *   宿主 `POST /api/media/items/4332/watermark/detect` → **502**
 *   `{"code":"watermark-detect-plugin-failed","error":"watermark plugin response must carry ok=true"}`；
 *   直连插件拿到真实原因（宿主把它丢了）：
 *     `tesseract exit 1: Error opening data file
 *      <bin>/tesseract/chi_sim.traineddata ... Failed loading language 'chi_sim'`
 *   磁盘上 `bin/tesseract/tessdata/{chi_sim,eng}.traineddata` 都在；
 *   差别只在 `TESSDATA_PREFIX`：
 *     =`<bin>/tesseract`          → 失败（现有代码 `dir.parent()` 的写法）
 *     =`<bin>/tesseract/tessdata` → 成功产出 TSV
 *   Tesseract 4/5 的 `TESSDATA_PREFIX` 必须**直接指向 tessdata 目录**；
 *   指向父目录是 Tesseract 3 时代的约定，5.5.3 已不再兼容。
 *
 * 判据（不随代码动）：
 *   T1 语言数据前缀必须是 tessdata 目录本身（静态：不得 `.parent()`）。
 *   T2 插件直连：真实雪碧图 + `-l chi_sim+eng` 必须 `ok:true` 且 hits 非空
 *      （样本画面肉眼可见「花魁短剧 / huakui.com」水印）。
 *   T3 宿主链路：`POST /api/media/items/:id/watermark/detect` 必须 200 且 `ok:true`。
 *   T4 失败可诊断：插件回 `ok!=true` 时，宿主错误消息必须携带插件的 `error` 正文
 *      —— 只写「must carry ok=true」等于把根因丢掉（本次就是这样多花了一轮）。
 *
 * 反向证伪（--teeth）：把前缀改回 `dir.parent()`，T1 必须变红。
 *
 * Run: node tauri-shell/verify/verify_bug1340_watermark_detect_chain.cjs
 *        [--static-only] [--teeth] [--item 4332]
 * 前置：daemon 19786 + 插件 19832（`/api/config` 里 watermark-detect running=true）。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const PLUGIN_SRC = path.join(ROOT, 'download-engine', 'crates', 'orig-watermark-detect', 'src', 'main.rs')
const DAEMON_SRC = path.join(ROOT, 'download-engine', 'crates', 'orig-daemon', 'src', 'main.rs')
const DAEMON = process.env.BUG1340_DAEMON || 'http://127.0.0.1:19786'
const PLUGIN = process.env.BUG1340_PLUGIN || 'http://127.0.0.1:19832'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')
const itemArg = process.argv.indexOf('--item')
const ITEM = itemArg > 0 ? Number(process.argv[itemArg + 1]) : 4332

let pass = 0
let fail = 0
let skipped = 0
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1
    console.log(`PASS ${name}`)
  } else {
    fail += 1
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const skip = (name, why) => {
  skipped += 1
  console.log(`SKIP ${name} — ${why}`)
}

/* ---------- L2 静态契约 ---------- */

/** 取出设置 TESSDATA_PREFIX 的那一行，判断实参是不是 tessdata 目录本身。 */
function tessdataPrefixContract(src) {
  const m = /env\(\s*"TESSDATA_PREFIX"\s*,\s*([^)]*(?:\)[^)]*)?)\)/.exec(src)
  if (!m) return { present: false, prefixIsDir: false, arg: null }
  const arg = m[1].trim()
  return {
    present: true,
    arg,
    /* 合法：直接给 dir / &dir。非法：dir.parent() 或 dir.parent().unwrap_or(...)。 */
    prefixIsDir: !/\.parent\s*\(/.test(arg),
  }
}

/** `ok != true` 分支必须把插件返回的 error 带进消息。 */
function pluginErrorContract(src) {
  /* 锚点用 `payload.get("ok")` 那个判定，**只向后看**：向前看会把上面
     「HTTP 非 2xx」分支里的 `.get("error")` 算进来，造成假绿（本条已踩过）。 */
  const anchor = src.indexOf('payload.get("ok")')
  if (anchor < 0) return { present: false, carriesError: false }
  /* 窗口要足够宽：该分支里有中文注释解释为什么透传，320 字会被注释吃满。 */
  const window = src.slice(anchor, anchor + 900)
  return {
    present: /must carry ok=true/.test(window),
    carriesError: /\.get\(\s*"error"\s*\)|payload\.error|error\.as_str/.test(window),
  }
}

/** BUG-1340 性能判据：93 帧串行 ≈120s 会撞插件超时，OCR 必须有界并发。 */
function boundedConcurrencyContract(src) {
  const m = /const OCR_CONCURRENCY:\s*usize\s*=\s*(\d+)/.exec(src)
  if (!m) return false
  const n = Number(m[1])
  return n >= 2 && n <= 8 && /Semaphore::new\(\s*OCR_CONCURRENCY\s*\)/.test(src)
}

/* ---------- 主流程 ---------- */

async function main() {
  const pluginSrc = fs.readFileSync(PLUGIN_SRC, 'utf8')
  const daemonSrc = fs.readFileSync(DAEMON_SRC, 'utf8')

  const t1 = tessdataPrefixContract(pluginSrc)
  ok('L2a 设置 TESSDATA_PREFIX 的代码存在', t1.present)
  ok(
    'L2b TESSDATA_PREFIX 必须是 tessdata 目录本身（Tesseract 4/5）',
    t1.prefixIsDir,
    `当前实参 ${t1.arg}`,
  )

  const t4 = pluginErrorContract(daemonSrc)
  ok('L2c ok!=true 分支存在', t4.present)
  ok('L2d 插件失败必须携带插件 error 正文（不得只说 must carry ok=true）', t4.carriesError)
  ok('L2e 逐格 OCR 必须有界并发（93 帧串行会撞 120s 超时）', boundedConcurrencyContract(pluginSrc))

  if (TEETH) {
    const mutated = pluginSrc.replace(/cmd\.env\("TESSDATA_PREFIX",\s*[^)]*\)/, 'cmd.env("TESSDATA_PREFIX", dir.parent().unwrap_or(&dir))')
    const changed = mutated !== pluginSrc
    const got = tessdataPrefixContract(mutated).prefixIsDir
    ok('L3 把前缀改回 dir.parent() ⇒ 判据必须变红', changed && got === false, changed ? `判据仍为 ${got}` : '变异未生效（锚点漂移）')

    const serial = pluginSrc.replace(/const OCR_CONCURRENCY: usize = \d+/, 'const OCR_CONCURRENCY: usize = 1')
    ok(
      'L3c 并发度改回 1 ⇒ 判据必须变红',
      serial !== pluginSrc && boundedConcurrencyContract(serial) === false,
      '变异未生效或判据仍绿',
    )

    /* 变异必须落在**当前**写法上：直接替换整句历史文案会因锚点不存在而静默不生效
       （本脚本第一版就是这样假绿的）。改为在该分支窗口内摘掉 error 取值。 */
    const a = daemonSrc.indexOf('payload.get("ok")')
    const mutDaemon =
      a < 0
        ? daemonSrc
        : daemonSrc.slice(0, a) +
          daemonSrc.slice(a, a + 900).replace(/\.get\(\s*"error"\s*\)/, '.get("message")') +
          daemonSrc.slice(a + 900)
    const daemonChanged = mutDaemon !== daemonSrc
    ok(
      'L3b 摘掉 error 透传 ⇒ 判据必须变红',
      daemonChanged && pluginErrorContract(mutDaemon).carriesError === false,
      daemonChanged ? '判据仍为 true' : '变异未生效（锚点漂移）',
    )
  }

  if (STATIC_ONLY) return finish()

  /* ---------- L5 真链路 ---------- */

  const metaRes = await fetch(`${DAEMON}/api/media/items/${ITEM}/sprite/meta`)
  if (!metaRes.ok) {
    skip('L5 水印链路', `sprite/meta HTTP ${metaRes.status}（item ${ITEM} 未生成雪碧图）`)
    return finish()
  }
  const meta = await metaRes.json()
  if (!meta.ready) {
    skip('L5 水印链路', `item ${ITEM} 雪碧图未就绪`)
    return finish()
  }

  const jpg = await fetch(`${DAEMON}/api/media/items/${ITEM}/sprite.jpg`)
  if (!jpg.ok) {
    skip('L5 水印链路', `sprite.jpg HTTP ${jpg.status}`)
    return finish()
  }
  const buf = Buffer.from(await jpg.arrayBuffer())
  const tmp = path.join(os.tmpdir(), `bug1340_sprite_${ITEM}.jpg`)
  fs.writeFileSync(tmp, buf)

  // T2：直连插件（判据与产品同源：同一份雪碧图、同一组参数）
  const frameIndices = Array.from({ length: Math.min(10, meta.count) }, (_, i) => i)
  const pluginResp = await fetch(`${PLUGIN}/watermark/detect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      itemId: ITEM,
      spritePath: tmp.replace(/\\/g, '/'),
      interval: meta.interval,
      cols: meta.cols,
      rows: meta.rows,
      count: meta.count,
      tileW: meta.tile_w,
      tileH: meta.tile_h,
      frameIndices,
    }),
  })
  const pluginJson = await pluginResp.json().catch(() => null)
  ok(
    'L5a 插件直连必须 ok:true（chi_sim+eng 能加载）',
    pluginJson && pluginJson.ok === true,
    pluginJson ? String(pluginJson.error || '').slice(0, 220) : 'non-json',
  )
  ok(
    'L5b 插件必须认出至少一处水印文字（样本画面带「花魁短剧」）',
    pluginJson && Array.isArray(pluginJson.hits) && pluginJson.hits.length > 0,
    pluginJson ? `hits=${(pluginJson.hits || []).length}` : 'non-json',
  )

  // T3：宿主链路
  const hostResp = await fetch(`${DAEMON}/api/media/items/${ITEM}/watermark/detect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  const hostJson = await hostResp.json().catch(() => null)
  ok(
    'L5c 宿主链路必须 200 且 ok:true',
    hostResp.status === 200 && hostJson && hostJson.ok === true,
    `HTTP ${hostResp.status} ${JSON.stringify(hostJson).slice(0, 220)}`,
  )

  fs.rmSync(tmp, { force: true })
  finish()
}

function finish() {
  console.log(`\nRESULT pass=${pass} fail=${fail} skip=${skipped}`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('VERIFY ERROR:', e.message)
  process.exit(1)
})
