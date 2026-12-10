#!/usr/bin/env node
'use strict'
/**
 * 水印候选准入口径判据（2026-12-11 用户 A 裁定 + 归并口径裁定）。
 *
 * 现象：放大修复让 OCR 从 0 帧变成 5/100 帧读出真水印，但 original 判据
 *   `coverage = 命中帧/总帧 >= 0.6` 把 5 帧全滤 ⇒ candidates=0 ⇒
 *   黑名单标识 / 入库筛选永远拿不到数据。
 * 实测同一水印 `野果短剧 yeguodj.com` 在 100 帧里被 OCR 成 5 个变体：
 *   yeguodj.com / yeguodj. / yeguodpcom / 野栗短剧 / 野栗天茸剧，
 *   宿主按「文字精确 + bbox 精确」聚成 5 个单帧簇（span=0，coverage=0.01）。
 *
 * 判据（不随实现代码改写）：
 *   M1 准入常量 MIN_HITS=2 单一真源，T_min=30 保留，coverage 不再是准入条件。
 *   M2 文字变体归并纯函数存在（归一化 + 相似度），用于聚类而非 bbox 精确匹配。
 *   M3 准入 = 文字长度达标 + 归并后命中帧>=MIN_HITS + 首末跨度>=T_min。
 *   M4 WatermarkSpan 携带 frame_count；coverage 列保留仅为 DB 兼容。
 *   M5 机器不写 verdict / 不自动标脏（WM6/BL2 不变），归并只改候选形成。
 *
 * 反向证伪（--teeth）：去掉归并 / 去掉命中数判据 / 回退 coverage 准入 /
 *   放宽 T_min / 写 verdict ⇒ 对应判据必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_variant_merge.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const ROUTES = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs'), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
const slice = (src, start, end) => {
  const a = src.indexOf(start)
  if (a < 0) return ''
  const b = end ? src.indexOf(end, a) : -1
  return b < 0 ? src.slice(a) : src.slice(a, b)
}
// 不剥注释：Rust 源码里 URL/字符字面量含 // 与 /*，正则剥注释会误删大段代码。
// 改为直接对原文按「函数签名 → 下一个函数/文档注释」精确切片。
const admitFn = (s) => slice(s, 'pub fn watermark_candidate_admits', '/// OCR 文字归一化')
const clusterFn = (s) => slice(s, 'fn cluster_watermark_hits', 'async fn upsert_watermark_candidate')
const spanFn = (s) => slice(s, 'pub fn watermark_span', '/// 候选是否入选')

function checks(s) {
  const code = s
  const admit = admitFn(s)
  const cluster = clusterFn(s)
  const span = spanFn(s)
  return {
    minHits: /pub const WATERMARK_MIN_HITS:\s*usize\s*=\s*2/.test(code)
      && !/span\.coverage\s*>=\s*WATERMARK_C_MIN/.test(admit),
    tMin: /pub const WATERMARK_T_MIN_SEC:\s*i64\s*=\s*30/.test(code)
      && /span\.span_sec\s*>=\s*WATERMARK_T_MIN_SEC/.test(admit),
    mergeFn: /fn\s+watermark_text_key\s*\(/.test(code)
      && /fn\s+watermark_text_similar\s*\(/.test(code)
      && /common|lcs|longest_common|相似度|公共/.test(code),
    mergeUsed: /watermark_text_similar\s*\(/.test(cluster)
      && !/c\.text\s*==\s*text/.test(cluster),
    hitsAdmit: /span\.frame_count\s*>=\s*WATERMARK_MIN_HITS/.test(admit)
      && /text_len\s*>=\s*WATERMARK_MIN_TEXT_LEN/.test(admit),
    // 字段在 WatermarkSpan 结构体（函数之前），赋值在函数体内，分别查。
    frameCount: /pub frame_count:\s*usize/.test(s)
      && /frame_count:\s*frame_indices\.len\(\)/.test(span),
    noVerdict: !/\bverdict\s*:/.test(admit) && !/\.verdict\s*=/.test(admit)
      && !/update_media_item/.test(admit) && !/INSERT\s+INTO/.test(admit),
  }
}

function run() {
  const c = checks(ROUTES)
  ok('M1 准入常量 MIN_HITS=2，coverage 不再是准入条件', c.minHits)
  ok('M1b T_min=30 保留且参与准入', c.tMin)
  ok('M2 文字变体归并纯函数存在（归一化+相似度）', c.mergeFn)
  ok('M2b 聚类用归并函数而非文字精确匹配', c.mergeUsed)
  ok('M3 准入 = 文字长度 + 命中帧>=MIN_HITS + 跨度>=T_min', c.hitsAdmit)
  ok('M4 WatermarkSpan 携带 frame_count', c.frameCount)
  ok('M5 归并只改候选形成，机器不写 verdict', c.noVerdict)

  if (process.argv.includes('--teeth')) {
    const mutations = [
      ['回退 coverage 准入', (s) => s.replace(
        'span.frame_count >= WATERMARK_MIN_HITS',
        'span.coverage >= WATERMARK_C_MIN'), 'hitsAdmit'],
      ['去掉命中数判据', (s) => s.replace(
        '&& span.frame_count >= WATERMARK_MIN_HITS', ''), 'hitsAdmit'],
      ['聚类改回文字精确匹配', (s) => s.replace(
        'watermark_text_similar(&c.text, &text)', 'c.text == text'), 'mergeUsed'],
      ['放宽 T_min', (s) => s.replace(
        'pub const WATERMARK_T_MIN_SEC: i64 = 30',
        'pub const WATERMARK_T_MIN_SEC: i64 = 0'), 'tMin'],
      ['准入写 verdict', (s) => s.replace(
        'let text_len = text.trim().chars().count();',
        'let _ = update_media_item(); let text_len = text.trim().chars().count();'), 'noVerdict'],
    ]
    for (const [name, mutate, key] of mutations) {
      const mutated = mutate(ROUTES)
      const changed = mutated !== ROUTES
      const m = checks(mutated)
      ok(`L3 ${name} ⇒ 判据必须变红`, changed && m[key] === false,
        changed ? `判据仍为 ${m[key]}` : '变异未生效')
    }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
}
run()
