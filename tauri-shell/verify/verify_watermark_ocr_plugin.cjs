#!/usr/bin/env node
/**
 * BUG-1250 / WM8 判据：水印识别必须是一条能产出候选、能被人工裁定的闭环。
 *
 * 旧实现状态（本判据建立时）：
 *   - 候选表、GET/PATCH/DELETE 三端点已实现；
 *   - POST .../watermark/detect 恒 503，候选表永远 0 条；
 *   - 于是「筛选 / 人工标记」有控件但日常路径无对象，用户体感=做了一半。
 *
 * 判据分层：
 *   L2 静态：插件契约、宿主 detector 注入、检测函数真调用插件、聚类落候选、
 *            前端四端点 + 候选区三个动作。
 *   L3 反向：删插件调用 / DTO 暴露 verdict / 检测函数写 verdict / UI 删候选区 /
 *            PATCH 改假写，对应判据必须 FAIL。
 *   L4 真栈：显式测试插件下跑「检测 → 候选 >0 → 裁定 → 筛选收敛」；
 *            无插件时 503 code 稳定，绝不静默空候选。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const FILES = {
  spec: path.join(ROOT, 'docs/design/specs/feature-watermark-detect-plugin.md'),
  state: path.join(ROOT, 'download-engine/crates/orig-media/src/state.rs'),
  mediaRoutes: path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs'),
  daemonMain: path.join(ROOT, 'download-engine/crates/orig-daemon/src/main.rs'),
  api: path.join(ROOT, 'tauri-shell/src/api/media.ts'),
  ui: path.join(ROOT, 'tauri-shell/src/components/media/ItemEditDialog.tsx'),
  verifier: __filename,
}

const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
const TEST_ITEM = Number(process.env.ORIG_WATERMARK_TEST_ITEM || 0)

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
function stripComments(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, '')
    .replace(/^[ \t]*\/\*[\s\S]*?\*\/$/gm, '')
}
function detectFn(s) {
  const start = s.indexOf('pub async fn detect_media_watermark_candidates(')
  if (start < 0) return ''
  const end = s.indexOf('pub struct WatermarkCandidatePatch', start)
  return end > start ? s.slice(start, end) : s.slice(start, start + 5000)
}
function structBody(s, marker) {
  const start = s.indexOf(marker)
  if (start < 0) return ''
  const brace = s.indexOf('{', start)
  const end = s.indexOf('\n}', brace)
  return end > brace ? s.slice(brace, end + 2) : ''
}
function tsFn(s, name) {
  const start = s.indexOf(`export async function ${name}(`)
  if (start < 0) return ''
  const end = s.indexOf('\n}', start)
  return end > start ? s.slice(start, end + 2) : ''
}

function staticChecks(src) {
  const spec = stripComments(src.spec)
  const state = stripComments(src.state)
  const routes = stripComments(src.mediaRoutes)
  const daemonMain = stripComments(src.daemonMain)
  const api = stripComments(src.api)
  const ui = stripComments(src.ui)
  const verifier = stripComments(src.verifier)
  const fn = detectFn(routes)
  const hitDto = structBody(state, 'pub struct WatermarkOcrHit')
  const decideApi = tsFn(api, 'decideWatermarkCandidate')
  const ignoreApi = tsFn(api, 'ignoreWatermarkCandidate')

  const out = []
  out.push({
    name: 'C1 插件契约声明 watermark-detect 与固定回环端点',
    ok: spec.includes('provides = ["watermark-detect"]') && spec.includes('POST {base_url}/watermark/detect'),
  })
  out.push({
    name: 'C2 宿主侧定义 detector trait/OCR DTO/可注入字段',
    ok: /pub trait WatermarkDetectProvider/.test(state) &&
      /pub struct WatermarkOcrHit/.test(state) &&
      /watermark_detector:\s*Option<Arc<dyn WatermarkDetectProvider>>/.test(state) &&
      /with_watermark_detector/.test(state),
  })
  out.push({
    name: 'C3 daemon 安装插件 detector（不按插件名分支）',
    ok: /PluginWatermarkDetector/.test(daemonMain) && /with_watermark_detector/.test(daemonMain),
  })
  out.push({
    name: 'C4 检测函数真调用 detector，不再恒 503 骨架',
    ok: fn.length > 500 && /st\.watermark_detector\s*\.as_ref\(\)/.test(fn) && /\.detect\(/.test(fn),
  })
  out.push({
    name: 'C5 OCR 响应 DTO 不暴露 verdict',
    ok: hitDto.length > 100 && !/\bverdict\b/.test(hitDto),
  })
  out.push({
    name: 'C6 检测函数不写 item verdict',
    ok: fn.length > 500 && !/watermark_verdict/.test(fn) && !/update_media_item/.test(fn),
  })
  out.push({
    name: 'C7 检测函数用时间判据聚类后才落候选',
    ok: /watermark_span\(/.test(fn) && /watermark_candidate_admits\(/.test(fn) &&
      /(INSERT|upsert_watermark_candidate)/.test(fn),
  })
  out.push({
    name: 'C8 前端四端点齐备且裁定真发 PATCH',
    ok: /function listWatermarkCandidates/.test(api) &&
      /function detectWatermarkCandidates/.test(api) &&
      /function decideWatermarkCandidate/.test(api) &&
      /function ignoreWatermarkCandidate/.test(api) &&
      /watermark\/candidates\/\$\{cid\}/.test(api) &&
      /method:\s*'PATCH'/.test(decideApi) &&
      /method:\s*'DELETE'/.test(ignoreApi),
  })
  out.push({
    name: 'C9 日常路径候选区与三个裁定动作存在',
    ok: /data-testid="watermark-candidates-panel"/.test(ui) &&
      /data-testid="watermark-detect-button"/.test(ui) &&
      /data-testid="watermark-candidate-decide"/.test(ui) &&
      /data-testid="watermark-candidate-ignore"/.test(ui),
  })
  out.push({
    name: 'C10 真栈判据锚在候选 >0 / 裁定收敛 / 503 code',
    ok: /candidates\.length\s*>\s*0/.test(verifier) &&
      /watermarkVerdict/.test(verifier) &&
      /watermark-ocr-engine-unavailable/.test(verifier),
  })
  return out
}

async function liveChecks() {
  if (!TEST_ITEM) {
    console.log('SKIP live — set ORIG_WATERMARK_TEST_ITEM and ORIG_DAEMON_URL to run L4')
    return
  }
  const base = `${DAEMON}/api/media/items/${TEST_ITEM}/watermark`
  try {
    const before = await fetch(`${DAEMON}/api/media/items/${TEST_ITEM}`).then((r) => r.json())
    const detected = await fetch(`${base}/detect`, { method: 'POST' })
    const d = await detected.json().catch(() => ({}))
    if (detected.status === 503) {
      check('R0 无插件时 503 code 稳定', d.code === 'watermark-ocr-engine-unavailable', JSON.stringify(d))
      return
    }
    check('R1 检测返回 200', detected.ok, `HTTP ${detected.status}`)
    const listed = await fetch(`${base}/candidates`).then((r) => r.json())
    const candidates = listed.candidates || []
    check('R2 检测后候选 >0', candidates.length > 0, `count=${candidates.length}`)
    if (!candidates.length) return
    const cid = candidates[0].id
    const decided = await fetch(`${base}/candidates/${cid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verdict: 2 }),
    }).then((r) => r.json())
    check('R3 裁定回写 item', decided.itemVerdictWritten === true, JSON.stringify(decided))
    const after = await fetch(`${DAEMON}/api/media/items/${TEST_ITEM}`).then((r) => r.json())
    check(
      'R4 item 筛选真值收敛',
      Number(after.watermarkVerdict ?? after.item?.watermarkVerdict ?? 0) === 2 &&
        (after.hasWatermark ?? after.item?.hasWatermark) === true,
      `before=${before.watermarkVerdict ?? before.item?.watermarkVerdict} after=${after.watermarkVerdict ?? after.item?.watermarkVerdict}`,
    )
    const filtered = await fetch(`${DAEMON}/api/media/items?watermarkVerdict=2&limit=500`).then((r) => r.json())
    const ids = (filtered.items || []).map((x) => Number(x.id))
    check('R5 服务端筛选包含该条', ids.includes(TEST_ITEM), `ids=${ids.length}`)
  } catch (e) {
    check('R-LIVE 真栈可跑', false, e.message)
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const src = Object.fromEntries(
    Object.entries(FILES).map(([k, p]) => [k, fs.readFileSync(p, 'utf8')]),
  )

  if (!args.has('--teeth')) {
    for (const c of staticChecks(src)) check(c.name, c.ok, c.ok ? '' : '旧实现必然红')
  }

  if (args.has('--teeth')) {
    const byName = (s, prefix) => staticChecks(s).find((c) => c.name.startsWith(prefix))

    const noCall = { ...src, mediaRoutes: src.mediaRoutes.replace('st.watermark_detector', 'st.detector_removed') }
    const t1 = byName(noCall, 'C4 ')
    check('T-C1 删插件调用必须 FAIL', !!t1 && t1.ok === false, t1 ? t1.name : 'missing')

    const withVerdict = { ...src, state: src.state.replace('pub struct WatermarkOcrHit {', 'pub struct WatermarkOcrHit {\n    pub verdict: Option<i64>,') }
    const t2 = byName(withVerdict, 'C5 ')
    check('T-C2 DTO 暴露 verdict 必须 FAIL', !!t2 && t2.ok === false, t2 ? t2.name : 'missing')

    const writesVerdict = { ...src, mediaRoutes: src.mediaRoutes.replace(
      'pub async fn detect_media_watermark_candidates(',
      'pub async fn detect_media_watermark_candidates() { let _ = "watermark_verdict"; }\npub async fn detect_media_watermark_candidates_inner(',
    ) }
    const t3 = byName(writesVerdict, 'C6 ')
    check('T-C3 检测函数写 verdict 必须 FAIL', !!t3 && t3.ok === false, t3 ? t3.name : 'missing')

    const noUi = { ...src, ui: src.ui.replace('data-testid="watermark-candidates-panel"', 'data-testid="watermark-candidates-old"') }
    const t4 = byName(noUi, 'C9 ')
    check('T-C4 删候选区必须 FAIL', !!t4 && t4.ok === false, t4 ? t4.name : 'missing')

    const fakePatch = { ...src, api: src.api.replace("method: 'PATCH', body: JSON.stringify({ verdict })", "method: 'GET'") }
    const t5 = byName(fakePatch, 'C8 ')
    check('T-C5 裁定不改 PATCH 必须 FAIL', !!t5 && t5.ok === false, t5 ? t5.name : 'missing')
  }

  if (args.has('--live')) await liveChecks()

  const failed = results.filter((x) => !x.ok)
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} PASS`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e)
  process.exit(1)
})
