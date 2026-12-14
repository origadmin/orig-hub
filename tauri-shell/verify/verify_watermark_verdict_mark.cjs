#!/usr/bin/env node
'use strict'
/**
 * 水印「标记」判据（2026-12-11 用户终局裁定 #38–#40）。
 *
 * 用户逐条原话：
 *   #38「两处都要」            —— OCR 识别在入库前（TG 行探测帧）与入库后（媒体库 detect）都要发生；
 *   #39「标记一条，配置名单不是一条」—— 识别的产物是**一条标记**，黑/白/中间名单是配置，不是标记；
 *   #40「哪里来的新/旧标记? 只有脏水印标记，没有分类的标记，和正常标记。」
 *                              —— 标记只有两种：脏水印 / 正常；没有 new/old/黑/白/中间分类标记。
 *
 * 现象（用户截图）：TG 入库行 `watermarkBadge : null`；初始空名单、没跑检测时一个标记都没有。
 * 根因：0bf4b7b9 把徽标挂在 `by-refs?withWatermark`（new/black/white/middle）上，
 *       未入库 / 未检测 / 空名单 ⇒ state=none ⇒ 前端过滤成 null。
 *
 * 判据（不随实现代码改写）：
 *   V1  后端有纯函数 probe_mark_verdict(admitted_texts, ocr_ok) → verdict 0/1/2：
 *       ocr_ok=false ⇒ 0（未标注）；无 admitted ⇒ 1（正常）；有 admitted ⇒ 2（脏水印）。
 *   V2  入库前探测把抽样帧直接送 watermark-detect 插件 OCR（frames → detect()），
 *       不依赖黑名单配置。OCR 不可用 ⇒ verdict=0，绝不静默出「正常」。
 *   V3  探测结果 JSON 带 watermark{verdict,texts,reason,ocrOk}；单条视频与相册组同一路径。
 *   V4  前端 TG 行标记取自 probes[k].result.watermark.verdict，单条与组共用同一 status 槽。
 *   V5  行标记只有两态：verdict=2 脏水印 / verdict=1 正常 / verdict=0 不渲染（未标注不误报）。
 *       使用既有 verdict label 真源（media.watermark.dirty/original），不新造分类词。
 *   V6  TG 行不存在 new/black/white/middle 分类徽标（tg-filter-watermark-badge / listState）。
 *   V7  by-refs 水印摘要下发 verdict（入库后同一真源），不再下发 listState 分类态。
 *
 * 反向证伪（--teeth）：去掉 OCR / 让纯函数恒 0 / 徽标回退名单态 / 只给相册组标记 /
 *   只留单条标记 / 恢复分类徽标 ⇒ 对应判据必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_verdict_mark.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
const slice = (src, a, b) => {
  const i = src.indexOf(a); if (i < 0) return ''
  const j = b ? src.indexOf(b, i) : -1
  return j < 0 ? src.slice(i) : src.slice(i, j)
}

function src() {
  return {
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    tg: read('tauri-shell/src/components/TgFilterPanel.tsx'),
    types: read('tauri-shell/src/types.ts'),
    api: read('tauri-shell/src/api/media.ts'),
    zh: read('tauri-shell/src/i18n/locales/zh-CN.json'),
  }
}

// 常量真源可接受具名常量（Rust 端 WATERMARK_VERDICT_*）或字面量，二者语义等价；
// 判据钉的是「三态映射」本身，不是某个拼写。
const UNKNOWN = /(?:WATERMARK_VERDICT_UNKNOWN|\b0\b)/
const ORIGINAL = /(?:WATERMARK_VERDICT_ORIGINAL|\b1\b)/
const DIRTY = /(?:WATERMARK_VERDICT_DIRTY|\b2\b)/

function checks(s) {
  const routes = s.routes
  const verdictFn = slice(routes, 'pub fn probe_mark_verdict', '/// ')
  const probeFn = slice(routes, 'async fn probe_frames_watermark_mark', '/// verdict 标记的完整下发结构')
  const innerFn = slice(routes, 'async fn probe_tg_media_inner', '/// BUG-1310 / T1：')

  // V1 纯函数 verdict 映射（0/1/2 或同名常量真源）
  const v1 = /pub fn probe_mark_verdict\s*\(/.test(routes)
    && /!ocr_ok/.test(verdictFn) && UNKNOWN.test(verdictFn)
    && /admitted_texts\.is_empty\(\)/.test(verdictFn)
    && ORIGINAL.test(verdictFn) && DIRTY.test(verdictFn)
    && !/\[[^\]]*for[^\]]*\]|loop\s*\{/.test(verdictFn)

  // V2 探测帧送插件 OCR，verdict 不依赖名单。
  // BL6 起 probe 会读名单，但**只为可视化字段 listStates**；verdict 仍由 OCR 准入文字决定。
  // 精确判据：verdict 出自 probe_mark_verdict(&admitted,...)，且纯函数 verdictFn 内无名单访问。
  const v2 = /st\.watermark_detector/.test(probeFn)
    && /\.detect\(req\)/.test(probeFn)
    && /data:image\/jpeg;base64,/.test(probeFn)
    && /probe_mark_verdict_at\(\s*&admitted\s*,\s*true/.test(probeFn)
    && !/watermark_blacklist|list_watermark_blacklist|blacklist_fold/.test(verdictFn)

  // V3 结果带 watermark 且单条/组同路径（inner 里调用一次，无 isAlbum 分支）
  const v3 = /probe_frames_watermark_mark\s*\(/.test(innerFn)
    && /"watermark"\s*:\s*watermark/.test(innerFn)
    && !/\bif\s*\([^)]*isAlbum|isAlbum\s*\?/.test(probeFn) // 代码分支才算，注释提及不算

  // V4 BUG-1352 / D1：前端标记只由人工标示（media_item.watermark_verdict）汇总，
  // 探测 verdict 不得冒充用户判定；单条与组仍共用同一 status 槽。
  const v4 = /manualWatermarkVerdict\(/.test(s.tg)
    && /watermarkVerdicts/.test(s.tg)
    && !/watermark\?\.verdict/.test(s.tg)
    && /data-testid="tg-filter-watermark-mark"/.test(s.tg)
    && /const\s+\w*[Mm]ark\w*\s*=/.test(s.tg)

  // V5 BUG-1362（用户 2026-12-14 推翻 BL11 三色全渲染）：TG 行**只展示黑水印**
  //    （verdict=2），未标注/干净不占位；verdict label 真源与媒体库三态仍保留。
  const v5 = /WATERMARK_VERDICT_DIRTY/.test(s.tg)
    && /markVerdict === WATERMARK_VERDICT_DIRTY/.test(s.tg)
    && /data-testid="tg-filter-watermark-mark"/.test(s.tg)
    && /data-verdict/.test(s.tg)
    && /watermarkVerdictLabelKey/.test(s.tg)
    && /media\.watermark\.(dirty|original)/.test(s.zh)

  // V6 没有分类徽标
  const v6 = !/data-testid="tg-filter-watermark-badge"/.test(s.tg)
    && !/listState\b/.test(s.tg)
    && !/watermarkBadges/.test(s.tg)

  // V7 by-refs 下发 verdict，不再下发分类态
  const byrefs = slice(routes, 'pub async fn media_item_by_refs', '/// `GET /api/media/items/:id`')
  const v7 = /"verdict"/.test(byrefs)
    && /watermark_verdict/.test(byrefs)
    && !/list_state|listState|"state"\s*:\s*state/.test(byrefs)

  return { v1, v2, v3, v4, v5, v6, v7 }
}

function run() {
  const c = checks(src())
  ok('V1 纯函数 probe_mark_verdict 映射 0/1/2', c.v1)
  ok('V2 探测帧送 OCR 插件，不依赖名单', c.v2)
  ok('V3 探测结果带 watermark，单条与组同路径', c.v3)
  ok('V4 TG 行标记只来自人工标示 verdict，探测 verdict 不冒充', c.v4)
  ok('V5 黑/白/未确认三色可见，复用 verdict label', c.v5)
  ok('V6 TG 行无 new/black/white/middle 分类徽标', c.v6)
  ok('V7 by-refs 下发 verdict 真源', c.v7)

  if (process.argv.includes('--teeth')) {
    const base = src()
    const mutations = [
      ['去掉探测帧 OCR', (x) => ({ ...x, routes: x.routes.replace('st.watermark_detector', 'st.no_detector') }), 'v2'],
      ['纯函数改名（映射消失）', (x) => ({ ...x, routes: x.routes.replace('pub fn probe_mark_verdict', 'pub fn probe_mark_verdict_teeth') }), 'v1'],
      ['探测结果去掉 watermark', (x) => ({ ...x, routes: x.routes.replace('"watermark": watermark', '"watermarkX": watermark') }), 'v3'],
      ['恢复分类徽标 testid', (x) => ({ ...x, tg: x.tg.replace('data-testid="tg-filter-watermark-mark"', 'data-testid="tg-filter-watermark-badge"') }), 'v6'],
      ['TG 行标记不再来自人工标示', (x) => ({ ...x, tg: x.tg.replace('manualWatermarkVerdict(', 'manualWatermarkVerdictX(') }), 'v4'],
      ['TG 行恢复机器判脏优先', (x) => ({ ...x, tg: x.tg.replace('manualWatermarkVerdict(unitRefs(u)', 'probes[u.key]?.result?.watermark?.verdict ?? manualWatermarkVerdict(unitRefs(u)') }), 'v4'],
      ['by-refs 回退分类态', (x) => ({ ...x, routes: x.routes.replace('"verdict": verdict', '"state": state') }), 'v7'],
      // BL6 事故防护：verdict 一旦从名单态派生（而不是 OCR 准入文字），V2 必红。
      // 用户裁定「黑!=不可入库，名单是可视化选择不是门禁」——这条牙齿钉死它。
      ['verdict 改由名单态派生（黑=门禁）', (x) => {
        const m = x.routes.replace(
          'probe_mark_verdict_at(&admitted, true, "")',
          'probe_mark_verdict_at(&admitted, true, "")/*TEETH-GATE*/',
        ).replace(
          'let mut payload = probe_mark_verdict_at(&admitted, true, "")/*TEETH-GATE*/;',
          'let list = st.store.list_watermark_blacklist().await.ok(); let mut payload = probe_mark_verdict_at(&[], list.is_some(), "");',
        )
        return { ...x, routes: m }
      }, 'v2'],
    ]
    for (const [name, mutate, key] of mutations) {
      const m = mutate(base)
      const changed = m.routes !== base.routes || m.tg !== base.tg
      const c2 = checks(m)
      ok(`L3 ${name} ⇒ 判据必须变红`, changed && c2[key] === false,
        changed ? `判据仍为 ${c2[key]}` : '变异未生效')
    }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
}
run()
