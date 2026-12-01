#!/usr/bin/env node
/**
 * 逐帧选择（BUG-1215 L2）静态判据。
 *
 * 用户诉求「帧图无法选择」的根因不是 UI 缺按钮，而是**契约缺口**：
 * `poster_item_id` 只表达「哪条视频」，没有「第几帧」，所以每集主图恒等于
 * 雪碧图中间帧。本判据检查三层是否闭合：
 *
 *   B1 数据层：media_episode 有 poster_frame_index 幂等迁移 + 出入映射
 *   B2 写入层：PATCH 接受 posterFrameIndex，换条目时旧帧号失效
 *   B3 读取层：纯读帧端点存在，且**不调用** ensure_sprite_manifest（零 ffmpeg）
 *   B4 路由层：daemon 注册了 /sprite/frame/:index
 *   B5 前端：URL 函数 + 帧网格 + 选帧写入 + 主图渲染走帧端点
 *
 * 为什么不用纯动态判据：daemon 里没有新端点时前端必然全红，但反过来
 * 「静态有代码」也可能根本没接进渲染链（典型假绿）。因此静态判据只作为
 * 构建前的快门，真栈 HTTP + 真实 DOM 由 `probe` 在交付后补。
 *
 * `--teeth` 必须全红（反向证伪）。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const TEETH = process.argv.includes('--teeth')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const routes = read('download-engine/crates/orig-media/src/routes.rs')
const daemon = read('download-engine/crates/orig-daemon/src/routes.rs')
const media = read('download-engine/crates/orig-media/src/media.rs')
const api = read('tauri-shell/src/api/media.ts')
const detail = read('tauri-shell/src/components/media/SeriesDetail.tsx')

const results = []
function check(name, ok, detailText = '') {
  results.push({ name, ok })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detailText ? ` — ${detailText}` : ''}`)
}

/** teeth 下用空串替身，所有断言必然红。 */
const S = (x) => (TEETH ? '' : x)

/* ── B1 数据层 ─────────────────────────────────────────────────────── */
check(
  'B1a media_episode 补 poster_frame_index 列（幂等迁移）',
  /ALTER TABLE media_episode ADD COLUMN poster_frame_index INTEGER/.test(S(media)) &&
    /pragma_table_info\('media_episode'\).*poster_frame_index/s.test(S(media)),
)
check(
  'B1b EpisodeView 出入映射带 poster_frame_index',
  /pub poster_frame_index: Option<i64>/.test(S(media)) &&
    /poster_frame_index: r\.get::<Option<i64>>\(27\)/.test(S(media)) &&
    /e\.poster_frame_index/.test(S(media)),
)

/* ── B2 写入层 ─────────────────────────────────────────────────────── */
check(
  'B2a PATCH 接受 posterFrameIndex（双层 Option 契约）',
  /pub poster_frame_index: Option<Option<i64>>/.test(S(media)) &&
    /deserialize_with = "nullable"/.test(S(media)),
)
check(
  'B2b 换条目时旧帧号失效（poster_changed ⇒ None）',
  /None if poster_changed => None/.test(S(media)) &&
    /poster_frame_index = \?3/.test(S(media)),
)

/* ── B3 读取层：纯读，不生成 ────────────────────────────────────────── */
const frameFn = (S(routes).match(/pub async fn media_item_sprite_frame\([\s\S]*?\n}/) || [''])[0]
check(
  'B3a 帧端点存在且校验 index < count',
  frameFn.length > 0 && /index >= manifest\.count/.test(frameFn),
)
check(
  'B3b 帧端点零 ffmpeg（不调用 ensure_sprite_manifest / 不 spawn）',
  frameFn.length > 0 &&
    !/ensure_sprite_manifest/.test(frameFn) &&
    !/Command::new/.test(frameFn) &&
    /encode_poster_jpeg\(&tile\)/.test(frameFn),
)
check(
  'B3c 帧端点复用唯一生成真源的产物（sprite_files + manifest）',
  /sprite_files\(&dir, &key\)/.test(frameFn) &&
    (/serde_json::from_str::<SpriteManifest>/.test(frameFn) ||
      /let manifest: SpriteManifest = serde_json::from_str/.test(frameFn)),
)

/* ── B4 路由层 ─────────────────────────────────────────────────────── */
check(
  'B4 daemon 注册 /sprite/frame/:index',
  /\/api\/media\/items\/:id\/sprite\/frame\/:index/.test(S(daemon)) &&
    /media_item_sprite_frame/.test(S(daemon)),
)

/* ── B5 前端 ───────────────────────────────────────────────────────── */
check(
  'B5a 前端有帧端点 URL 函数',
  /export function mediaItemSpriteFrameUrl\(id: number, index: number\)/.test(S(api)) &&
    /\/api\/media\/items\/\$\{id\}\/sprite\/frame\/\$\{index\}/.test(S(api)),
)
check(
  'B5b MediaEpisode 与 PATCH 两处都声明 posterFrameIndex',
  (S(api).match(/posterFrameIndex\?: number \| null/g) || []).length >= 2,
)
check(
  'B5c 帧网格渲染每格可点且带 index',
  /data-testid="frame-pick-grid"/.test(S(detail)) &&
    /data-testid="frame-pick-cell"/.test(S(detail)) &&
    /data-index=\{i\}/.test(S(detail)),
)
check(
  'B5d 选帧写入 posterItemId + posterFrameIndex',
  /posterItemId: framePickItemId,[\s\S]{0,80}?posterFrameIndex: i/.test(S(detail)),
)
check(
  'B5e 主图指定帧时读纯读端点，不再 spawn ffmpeg',
  /focusPosterFrame != null/.test(S(detail)) &&
    /setPosterVideoProbe\(mediaItemSpriteFrameUrl\(focusPosterItem, focusPosterFrame\)\)/.test(S(detail)),
)
check(
  'B5f 未生成集不出现选帧入口（只在 pickLoaded=true 时渲染）',
  /pickLoaded\[pickEp\.itemId\] === true[\s\S]{0,900}?series-cover-pick-frame/.test(S(detail)),
)

/* ── B6 L3：批量能力存在但按需，不自动 ──────────────────────────────── */
check(
  'B6a 详情页有显式「生成浏览图」入口（非自动）',
  /data-testid="series-preview-frames"/.test(S(detail)) &&
    /data-testid="preview-frames-generate"/.test(S(detail)),
)
check(
  'B6b 批量仍逐条 POST + AbortController 可取消',
  /for \(const id of ids\)/.test(S(detail)) &&
    /generateSprites\(\[id\], ctrl\.signal\)/.test(S(detail)) &&
    /ctrl\.abort\(\)/.test(S(detail)),
)
/* 剥注释再判：文件头/函数注释里会引用 `ensure_sprite_manifest()` 说明生成真源，
   不剥的话「换图器不生成」这条判据永远假红（BUG-1214 已踩过同一个坑）。 */
const detailCode = S(detail)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
check(
  'B6c 进入详情/打开换图器不触发生成（纯读 meta）',
  /fetch\(mediaItemSpriteMetaUrl\(/.test(detailCode) &&
    !/ensure_sprite_manifest/.test(detailCode),
)

const passed = results.filter((r) => r.ok).length
console.log(`\n${TEETH ? 'TEETH ' : ''}PASS: ${passed}/${results.length}`)
if (TEETH) {
  const red = results.filter((r) => !r.ok).length
  console.log(`TEETH_EXPECTED_FAILURES: ${red}（必须 > 0）`)
  process.exit(red > 0 ? 0 : 1)
}
process.exit(passed === results.length ? 0 : 1)
