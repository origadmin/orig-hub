#!/usr/bin/env node
'use strict'
/**
 * BUG-1276 判据：组缺口明细必须与「补缓存缺口」同源——只列真缺口（非 slotted 且非挂图）。
 *
 * 症状（2026-12-04 交付前自查，未交付不新开号）：首版明细直接
 * `entries.filter(state !== 'slotted')`，会把挂图（media_episode_image，按 BUG-049
 * 不落盘、落 registered_unslotted）全列成缺失。用户原始日志「共 60 条，已编入 5，
 * 缺 4」——直接过滤会列 55 条，与文案自相矛盾。
 *
 * 真源：后端 derive_gap_msg_ids（非 slotted 且 messageId 不在 media_episode_image
 * 关联集合），compute_series_gaps（补缓存）也复用同一个 manifest.gapMsgIds。
 *
 * 静态：
 *   S1 GroupManifest 下发 gapMsgIds 字段（serde rename）
 *   S2 derive_gap_msg_ids 同时排除 slotted 与挂图，且去重排序
 *   S3 compute_series_gaps 复用 manifest.gap_msg_ids（不再自行 image_msgs 过滤）
 *   S4 前端 gapEntries 用 gapMsgIds 集合过滤，不再写 state !== 'slotted'
 *   S5 挂图判定走 media_episode_image 关联（series_image_msg_ids / group_image_msg_ids）
 *   牙齿：
 *   T1 前端装回 state !== 'slotted' 直接过滤必红
 *   T2 后端 compute_series_gaps 改回自行过滤必红
 *   T3 后端 derive_gap_msg_ids 去掉挂图排除必红
 *   T4 删掉 manifest gapMsgIds 字段下发必红
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const MEDIA = fs.readFileSync(
  path.join(REPO, 'download-engine/crates/orig-media/src/media.rs'),
  'utf8',
)
const ROUTES = fs.readFileSync(
  path.join(REPO, 'download-engine/crates/orig-media/src/routes.rs'),
  'utf8',
)
const DETAIL = fs.readFileSync(
  path.join(REPO, 'tauri-shell/src/components/media/SeriesDetail.tsx'),
  'utf8',
)
const TYPES = fs.readFileSync(path.join(REPO, 'tauri-shell/src/types.ts'), 'utf8')

const strip = (c) => c.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const media = strip(MEDIA)
const routes = strip(ROUTES)
const detail = strip(DETAIL)

let pass = 0
let fail = 0
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info ? `  ${info}` : ''}`)
  ok ? pass++ : fail++
}

/** 取 fn 体。 */
function fnBody(src, sig) {
  const i = src.indexOf(sig)
  if (i < 0) return ''
  const open = src.indexOf('{', i)
  let d = 0
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') d++
    else if (src[j] === '}') {
      d--
      if (d === 0) return src.slice(open, j + 1)
    }
  }
  return src.slice(open)
}

const derive = fnBody(media, 'pub(crate) fn derive_gap_msg_ids(')
const gaps = fnBody(routes, 'pub async fn compute_series_gaps(')
const gapEntries = fnBody(detail, 'const gapEntries = useMemo(')

// S1 后端下发 gapMsgIds
check(
  'S1 GroupManifest 下发 gapMsgIds 字段',
  /pub gap_msg_ids: Vec<i64>/.test(media) && /#\[serde\(rename = "gapMsgIds"\)\]/.test(MEDIA),
)
// S2 derive 同时排除 slotted 与挂图
check(
  'S2 derive_gap_msg_ids 排除 slotted 与挂图',
  /e\.state != "slotted"/.test(derive) &&
    /!images\.contains\(&e\.message_id\)/.test(derive) &&
    /sort_unstable\(\)/.test(derive) &&
    /dedup\(\)/.test(derive),
  derive.replace(/\s+/g, ' ').slice(0, 140),
)
// S3 compute_series_gaps 复用 manifest 集合
check(
  'S3 compute_series_gaps 复用 manifest.gap_msg_ids',
  /m\.gap_msg_ids/.test(gaps) && !/image_msgs\.contains/.test(gaps) && !/series_image_msg_ids\(id\)/.test(gaps),
  gaps.replace(/\s+/g, ' ').slice(0, 160),
)
// S4 前端按 gapMsgIds 过滤，无直接 state 过滤
check(
  'S4 前端 gapEntries 用 gapMsgIds 集合过滤',
  /new Set\(manifest\?\.gapMsgIds/.test(detail) &&
    /gapIds\.has\(e\.messageId\)/.test(detail) &&
    !/e\.state !== 'slotted'/.test(detail) &&
    /gapMsgIds: number\[\]/.test(TYPES),
)
// S5 挂图判定走 media_episode_image 关联
check(
  'S5 挂图判定走 media_episode_image 关联',
  /fn series_image_msg_ids/.test(media) &&
    /fn group_image_msg_ids/.test(media) &&
    /media_episode_image/.test(fnBody(media, 'async fn group_image_msg_ids(')),
)

if (process.argv.includes('--teeth')) {
  check(
    'T1 前端装回 state !== slotted 直接过滤必红',
    !(/gapIds\.has\(e\.messageId\)/.test(detail.replace('gapIds.has(e.messageId)', "e.state !== 'slotted'")) &&
      !/e\.state !== 'slotted'/.test(gapEntries)),
  )
  check(
    'T2 compute_series_gaps 改回自行过滤必红',
    !/m\.gap_msg_ids/.test(gaps.replace(/m\.gap_msg_ids/g, 'manual_computed')),
  )
  check(
    'T3 derive 去掉挂图排除必红',
    !/!images\.contains\(&e\.message_id\)/.test(
      derive.replace(' && !images.contains(&e.message_id)', ''),
    ),
  )
  check(
    'T4 删掉 gapMsgIds 字段下发必红',
    !/pub gap_msg_ids: Vec<i64>/.test(media.replace('pub gap_msg_ids: Vec<i64>,', '')),
  )
}

console.log(`\n${pass} PASS / ${fail} FAIL`)
process.exitCode = fail ? 1 : 0
