#!/usr/bin/env node
/**
 * BUG-1230 后端判据：水印候选表 + 时间判据 + 候选/裁定端点 + 不变量 I1–I4。
 * 静态判据直读源码；反向变异（--teeth）装回旧实现必须 FAIL + exit 1。
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const SCHEMA = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-media/src/schema.rs'), 'utf8')
const ROUTES = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs'), 'utf8')
const DAEMON = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs'), 'utf8')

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

const PATCH_START = 'pub async fn decide_media_watermark_candidate('
const PATCH_END = '/// DELETE /api/media/items/:id/watermark/candidates/:cid'
const DELETE_START = 'pub async fn ignore_media_watermark_candidate('
const DELETE_END = '// ---- BUG-1201'
const DETECT_START = 'pub async fn detect_media_watermark_candidates('
const DETECT_END = '#[derive(Debug, Deserialize)]\npub struct WatermarkCandidatePatch'
const GET_START = 'pub async fn media_watermark_candidates('
const GET_END = '/// POST /api/media/items/:id/watermark/detect'

function staticGate() {
  // 表 DDL + 白名单
  ok('A1 候选表 DDL 在 CORE_DDL',
    /CREATE TABLE IF NOT EXISTS media_watermark_candidate\s*\(/.test(SCHEMA))
  ok('A2 证据列齐全（时间/覆盖/裁定）',
    /span_sec\s+INTEGER NOT NULL/.test(SCHEMA)
    && /coverage\s+REAL NOT NULL/.test(SCHEMA)
    && /frame_indices\s+TEXT NOT NULL/.test(SCHEMA)
    && /verdict\s+INTEGER NOT NULL DEFAULT 0/.test(SCHEMA)
    && /decided_by\s+TEXT/.test(SCHEMA))
  ok('A3 登记进 MEDIA_RUNTIME_TABLES（随库复制不清零）',
    /MEDIA_RUNTIME_TABLES[^;]*media_watermark_candidate/s.test(SCHEMA))
  ok('A4 不进 MEDIA_TABLES 历史迁移校验清单（新表不打破核心表数量断言）',
    !/pub const MEDIA_TABLES[^;]*media_watermark_candidate/s.test(SCHEMA))

  // 时间判据常量 + 纯函数
  ok('A5 阈值常量单一真源（T_min=30 / C_min=0.6 / 最小文字 2）',
    /pub const WATERMARK_T_MIN_SEC:\s*i64\s*=\s*30/.test(ROUTES)
    && /pub const WATERMARK_C_MIN:\s*f64\s*=\s*0\.6/.test(ROUTES)
    && /pub const WATERMARK_MIN_TEXT_LEN:\s*usize\s*=\s*2/.test(ROUTES))
  ok('A6 时间判据纯函数存在且不碰 DB/ffmpeg',
    /pub fn watermark_span\(/.test(ROUTES)
    && /pub fn watermark_candidate_admits\(/.test(ROUTES))
  ok('A7 spanSec = (max-min)*interval，coverage = 命中数/count',
    /span_sec:\s*last_t\s*-\s*first_t/.test(ROUTES)
    && /coverage:\s*frame_indices\.len\(\)\s+as\s+f64\s*\/\s*count\s+as\s+f64/.test(ROUTES))
  // 2026-12-11 A 裁定：coverage 不再是准入条件，改为命中帧数>=MIN_HITS + 首末跨度>=T_min。
  ok('A8 入选需 span>=T_min 且命中帧>=MIN_HITS 且文字长度达标（A 口径）',
    /text_len\s*>=\s*WATERMARK_MIN_TEXT_LEN/.test(ROUTES)
    && /span\.span_sec\s*>=\s*WATERMARK_T_MIN_SEC/.test(ROUTES)
    && /span\.frame_count\s*>=\s*WATERMARK_MIN_HITS/.test(ROUTES)
    && !/span\.coverage\s*>=\s*WATERMARK_C_MIN/.test(
      slice(ROUTES, 'pub fn watermark_candidate_admits', '/// OCR 文字归一化')))

  // I1 机器不写 verdict
  const admitFn = slice(ROUTES, 'pub fn watermark_candidate_admits', '/// 每条目雪碧图')
  ok('I1 机器不自动写 watermarkVerdict（纯判据函数不写 item/候选表）',
    !/update_media_item|watermark_verdict\s*:\s*Some|INSERT\s+INTO|UPDATE\s+media_/s.test(admitFn))
  // I2 检测不碰 ffmpeg
  const spanFn = slice(ROUTES, 'pub fn watermark_span', '/// 候选是否入选')
  ok('I2 时间判据函数不 spawn ffmpeg / 不调 ensure_sprite_manifest',
    !/ensure_sprite_manifest|Command::new|\.spawn\(/.test(spanFn))

  // 端点注册
  ok('A10 daemon 注册四个候选端点（GET/POST/PATCH/DELETE）',
    /\/api\/media\/items\/:id\/watermark\/candidates[^\n]*get\(orig_media::routes::media_watermark_candidates\)/.test(DAEMON)
    && /\/api\/media\/items\/:id\/watermark\/detect[^\n]*post\(orig_media::routes::detect_media_watermark_candidates\)/.test(DAEMON)
    && /patch\(orig_media::routes::decide_media_watermark_candidate\)/.test(DAEMON)
    && /delete\(orig_media::routes::ignore_media_watermark_candidate\)/.test(DAEMON))

  // GET 只读候选表，不接进筛选谓词（I3）
  const getFn = slice(ROUTES, GET_START, GET_END)
  ok('A11 GET 只查候选表，不读 media_item.watermark_verdict 筛选谓词（I3）',
    /FROM media_watermark_candidate/.test(getFn)
    && !/watermark_verdict/.test(getFn))

  // 忽略态与三态正交
  ok('A14 忽略态=3，与人工裁定 0/1/2 正交且默认不返回',
    /const WATERMARK_CANDIDATE_IGNORED:\s*i64\s*=\s*3/.test(ROUTES)
    && /\?2\s*=\s*1 OR verdict\s*<>\s*\?3/.test(getFn))

  // PATCH：唯一人工裁定写入口，同事务
  const patchFn = slice(ROUTES, PATCH_START, PATCH_END)
  ok('A12 PATCH 校验三态 + 同事务写候选与 media_item（唯一人工裁定入口）',
    /is_valid_watermark_verdict\(body\.verdict\)/.test(patchFn)
    && /watermark_verdict:\s*Some\(body\.verdict\)/.test(patchFn)
    && /BEGIN IMMEDIATE/.test(patchFn)
    && /COMMIT/.test(patchFn)
    && /ROLLBACK/.test(patchFn))

  // DELETE：只忽略候选，不写 item
  const deleteFn = slice(ROUTES, DELETE_START, DELETE_END)
  ok('A13 DELETE 忽略候选只写候选表，不写 media_item 判定',
    /WATERMARK_CANDIDATE_IGNORED/.test(deleteFn)
    && /"itemVerdictWritten":\s*false/.test(deleteFn)
    && !/update_media_item/.test(deleteFn))

  // I4 无引擎明确报错；检测不静默空候选、不调生成
  const detectFn = slice(ROUTES, DETECT_START, DETECT_END)
  ok('I4 无 OCR 引擎返回稳定 code，不静默空候选、不 spawn ffmpeg',
    /"watermark-ocr-engine-unavailable"/.test(detectFn)
    && /read_sprite_manifest_pure\(/.test(detectFn)
    && !/"candidates":\s*\[\]/.test(detectFn)
    && !/ensure_sprite_manifest|Command::new|\.spawn\(/.test(detectFn)
    && !/update_media_item|watermark_verdict:\s*Some/.test(detectFn))

  // A 口径：单帧字幕排除、稀疏但跨时长准入、OCR 变体归并、真实 5 帧跨度。
  ok('A9 判据单测覆盖单帧字幕排除 / 稀疏跨时准入 / 变体归并（A 口径）',
    /single_frame_subtitle_is_excluded_by_hits_a/.test(ROUTES)
    && /sparse_long_text_is_admitted_by_span_and_hits_a/.test(ROUTES)
    && /ocr_text_variants_merge_into_one_cluster_a/.test(ROUTES))
}

function teeth() {
  console.log('\n--- 反向变异：装回旧实现必须 FAIL ---')
  // T1 改 T_min=0 ⇒ A5 必 FAIL
  const zeroT = ROUTES.replace('pub const WATERMARK_T_MIN_SEC: i64 = 30', 'pub const WATERMARK_T_MIN_SEC: i64 = 0')
  ok('T1 放宽 T_min 被抓', !/pub const WATERMARK_T_MIN_SEC:\s*i64\s*=\s*30/.test(zeroT))
  // T2 去掉命中帧数判据（回退成 coverage 口径）⇒ A8 必 FAIL
  const noHits = ROUTES.replace('&& span.frame_count >= WATERMARK_MIN_HITS', '')
  ok('T2 去掉命中帧数判据被抓',
    !/span\.frame_count\s*>=\s*WATERMARK_MIN_HITS/.test(
      slice(noHits, 'pub fn watermark_candidate_admits', '/// OCR 文字归一化')))
  // T3 把表登记进 MEDIA_TABLES ⇒ A4 必 FAIL
  const wrongList = SCHEMA.replace(
    'pub const MEDIA_RUNTIME_TABLES: &[&str] = &[\n    "app_setting",',
    'pub const MEDIA_TABLES: &[&str] = &[\n    "media_watermark_candidate",\n    "app_setting",')
  ok('T3 错登进 MEDIA_TABLES 被抓',
    /pub const MEDIA_TABLES[^;]*media_watermark_candidate/s.test(wrongList))
  // T4 删表 DDL ⇒ A1 必 FAIL
  const noTable = SCHEMA.replace(/CREATE TABLE IF NOT EXISTS media_watermark_candidate\s*\([^;]*\);/s, '')
  ok('T4 删候选表 DDL 被抓', !/CREATE TABLE IF NOT EXISTS media_watermark_candidate/.test(noTable))
  // T5 让机器写 verdict ⇒ I1 必 FAIL
  const autoWrite = ROUTES.replace(
    'text_len >= WATERMARK_MIN_TEXT_LEN',
    'text_len >= WATERMARK_MIN_TEXT_LEN; let _ = update_media_item')
  ok('T5 机器自动写 verdict 被抓',
    /update_media_item/.test(slice(autoWrite, 'pub fn watermark_candidate_admits', '/// 每条目雪碧图')))
  // T6 摘掉 PATCH 注册 ⇒ A10 必 FAIL
  const noPatchRoute = DAEMON.replace(
    'axum::routing::patch(orig_media::routes::decide_media_watermark_candidate)\n                .delete(orig_media::routes::ignore_media_watermark_candidate),',
    'axum::routing::delete(orig_media::routes::ignore_media_watermark_candidate),')
  ok('T6 摘掉人工裁定端点被抓',
    !/patch\(orig_media::routes::decide_media_watermark_candidate\)/.test(noPatchRoute))
  // T7 无引擎静默空候选 ⇒ I4 必 FAIL
  // 503 是 `detector.as_ref().ok_or_else(|| ApiError::with_code(...))?`；
  // 变异成静默空候选 = 把 ok_or_else 整段换成直接构造空 candidates 返回。
  const silentEmpty = ROUTES.replace(
    'let detector = st.watermark_detector.as_ref().ok_or_else(|| {',
    'return Ok(Json(json!({"ok": true, "candidates": []})));\n    let detector = st.watermark_detector.as_ref().ok_or_else(|| {')
  ok('T7 无引擎静默空候选被抓',
    silentEmpty !== ROUTES
    && /"candidates":\s*\[\]/.test(slice(silentEmpty, DETECT_START, DETECT_END)))
  // T8 检测端点调生成 ⇒ I4 必 FAIL
  const callGenerate = ROUTES.replace(
    'let manifest = read_sprite_manifest_pure(&st, id).await?;',
    'let manifest = read_sprite_manifest_pure(&st, id).await?; let _ = ensure_sprite_manifest(&st, id).await;')
  ok('T8 检测端点触发生成被抓',
    /ensure_sprite_manifest/.test(slice(callGenerate, DETECT_START, DETECT_END)))
  // T9 PATCH 不校验 verdict ⇒ A12 必 FAIL
  const noVerdictGuard = ROUTES.replace(
    'if !crate::media::is_valid_watermark_verdict(body.verdict) {',
    'if false {')
  ok('T9 人工裁定放过非法 verdict 被抓',
    !/is_valid_watermark_verdict\(body\.verdict\)/.test(slice(noVerdictGuard, PATCH_START, PATCH_END)))
  // T10 DELETE 写回 item ⇒ A13 必 FAIL
  const ignoreWritesItem = ROUTES.replace(
    'pub async fn ignore_media_watermark_candidate(\n    State(st): State<Arc<AppState>>,\n    Path((id, cid)): Path<(i64, i64)>,\n) -> Result<Json<serde_json::Value>, ApiError> {\n    st.store',
    'pub async fn ignore_media_watermark_candidate(\n    State(st): State<Arc<AppState>>,\n    Path((id, cid)): Path<(i64, i64)>,\n) -> Result<Json<serde_json::Value>, ApiError> {\n    let _ = st.store.update_media_item(id, &ItemPatch::default()).await;\n    st.store')
  ok('T10 忽略候选写回媒体判定被抓',
    /update_media_item/.test(slice(ignoreWritesItem, DELETE_START, DELETE_END)))
  // T11 GET 接进筛选谓词 ⇒ A11 必 FAIL
  const joinFilter = ROUTES.replace(
    'FROM media_watermark_candidate\n              WHERE item_id = ?1',
    'FROM media_watermark_candidate JOIN media_item ON media_item.id = media_watermark_candidate.item_id\n              WHERE item_id = ?1 AND media_item.watermark_verdict = 2')
  ok('T11 候选表接进筛选谓词被抓',
    /watermark_verdict/.test(slice(joinFilter, GET_START, GET_END)))
  // T12 忽略态退回 0 ⇒ A14 必 FAIL
  const ignoredZero = ROUTES.replace(
    'const WATERMARK_CANDIDATE_IGNORED: i64 = 3;',
    'const WATERMARK_CANDIDATE_IGNORED: i64 = 0;')
  ok('T12 忽略态与未裁定混同被抓',
    !/const WATERMARK_CANDIDATE_IGNORED:\s*i64\s*=\s*3/.test(ignoredZero))
}

staticGate()
if (process.argv.includes('--teeth')) teeth()
console.log('\nRESULT ' + pass + '/' + (pass + fail) + ' PASS')
process.exit(fail ? 1 : 0)
