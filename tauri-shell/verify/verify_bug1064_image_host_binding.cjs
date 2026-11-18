'use strict'

/**
 * BUG-1064 验收：图片归属 = 宿主视频落位，弹窗不得提供独立图片目标。
 *
 * 用户裁定 2026-11-19：「图片只归属视频，所以图片和视频的归属是完全一致的。」
 * 2026-11-18 演化出的 photoTargets（选剧 + 多选集 / 入剧不入集）整体作废。
 *
 * Run:     node verify/verify_bug1064_image_host_binding.cjs
 * Falsify: node verify/verify_bug1064_image_host_binding.cjs --teeth   (expect exit 1)
 */
const path = require('node:path')
const fs = require('node:fs')

const REPO = path.resolve(__dirname, '..')
const TSPANEL = path.join(REPO, 'src', 'components', 'TgPanel.tsx')
const TGFILTER = path.join(REPO, 'src', 'components', 'TgFilterPanel.tsx')
const API = path.join(REPO, 'src', 'api', 'tg.ts')
const DOC = path.join(REPO, '..', 'docs', 'design', 'architecture', 'tg-ingest-flow-analysis.md')
const RULES = path.join(REPO, '..', 'docs', 'MEDIA-RULES.md')
const ROUTES = path.join(REPO, '..', 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs')
const TEETH = process.argv.includes('--teeth')

let failures = 0
function check(name, ok, detail) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ' :: ' + detail : ''}`)
}

let tspanel = fs.readFileSync(TSPANEL, 'utf8')
const tgfilter = fs.readFileSync(TGFILTER, 'utf8')
const api = fs.readFileSync(API, 'utf8')
const doc = fs.readFileSync(DOC, 'utf8')
const rules = fs.readFileSync(RULES, 'utf8')
const routes = fs.readFileSync(ROUTES, 'utf8')

if (TEETH) {
  // 只在内存中装回旧 UI，证明判据不是恒绿；不改磁盘文件。
  tspanel += '\nconst legacyPhotoTargets = { seriesId: 1, episodeIds: [], messageIds: [] }\n' +
    '<div data-testid="tg-photo-target" />\n'
}

console.log('=== BUG-1064 图片宿主归属验收' + (TEETH ? '（反向证伪模式）' : '') + ' ===')

check('S1 弹窗不再有图片归属选择器 / photoTargets state',
  !/data-testid="tg-photo-target"/.test(tspanel) &&
    !/data-testid="tg-photo-series-select"/.test(tspanel) &&
    !/const \[photoSeriesId/.test(tspanel),
  '独立图片目标 UI 仍在')
check('S2 提交不再下发 photoTargets',
  !/photoTargets,/.test(tspanel) && !/\.\.\.choice\.photoTargets/.test(tspanel),
  '提交链路仍携带 photoTargets')
check('S3 组内图片消息号只用于绑定 / 下载，不是归属目标',
  /BUG-1064：组内图片消息号/.test(tgfilter) && /photos: photoMembers/.test(tgfilter),
  'TgFilterPanel 仍把 photos 当归属目标')
check('S4 API 字段仅标旧任务兼容，不再由新任务产生',
  /BUG-1064 起新任务不再产生 photoTargets/.test(api),
  'api/tg.ts 未标注退役')
check('D1 设计文档已按 F-8 / §8.4 重写图片归属',
  /F-8 图片归属 = 视频归属/.test(doc) &&
    /图片归属唯一真源 = 宿主视频/.test(doc) &&
    /每张图必须归属于同组发布序最近的前置视频/.test(doc),
  '设计文档未落新裁定')
check('D2 MEDIA-RULES 已同步图片宿主规则',
  /图片归属唯一真源 = 宿主视频/.test(rules) &&
    /新任务不再写入/.test(rules),
  'MEDIA-RULES 未同步')
check('E1 后端仍保留宿主视频挂图的实际路径',
  /async fn register_photo_slot/.test(routes) &&
    /filter\(\|m\| \*m < msg_id\)/.test(routes) &&
    /self\.attach_photo\(st, sid, target_item, msg_id, item_id\)/.test(routes),
  '宿主视频挂图路径缺失')
check('E2 后端不再让 photoTargets 短路宿主绑定',
  !/async fn route_explicit_photo/.test(routes) &&
    /legacy photoTargets ignored/.test(routes),
  'route_explicit_photo 仍在或 legacy 忽略日志缺失')
check('E3 新任务不再写 media_series_image，仅保留历史只读',
  !/add_series_image\(sid, photo_item\)/.test(routes),
  'routes.rs 仍有剧级挂图新写入')

if (TEETH) {
  check('T0 反向证伪：装回独立图片归属 UI 后 S1 必红',
    /data-testid="tg-photo-target"/.test(tspanel),
    'teeth 注入失败')
  console.log(`\nRESULT: FAIL expected in teeth mode (${failures} failures); criteria have teeth`)
  process.exit(1)
}

console.log(`\nRESULT: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`)
process.exit(failures === 0 ? 0 : 1)
