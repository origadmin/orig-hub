'use strict'
/**
 * BUG-1201 验收：媒体库详情「生成浏览图」需求簇。
 *
 * 常态判据（静态，可在任何环境跑）：
 *  P1 详情入口存在，且不在播放器内渲染
 *  P2 面板走 DialogShell，关闭契约完整
 *  P3 前端 API 用 POST 批量端点 + 纯读 status/meta，jpg 端点导出
 *  P4 后端批量端点逐条调 ensure_sprite_manifest，无第二套 ffmpeg spawn
 *  P5 daemon 注册了生成 / 纯读状态 / 纯读清单端点
 *  P6 播放期零 ffmpeg 防线未被绕过
 *  P7 换图候选仍走 SpriteThumb，重挂载靠 key，且候选只读 /sprite/meta
 *  P8 data-ready=0 不可点
 *  P9 双语键齐全且占位符一致
 *  P10 新入口全部登记 ui-entries.md
 *  P11 模块规格 §1–§7 + M5 讨论节点台账存在
 *  P12 前后端状态枚举一致（前端多 missing/pending）
 *  P13 生成完成存储：ensure 成功后落 media_item.poster + 完成标记
 *  P14 面板逐条 POST、逐条回填、关闭即取消；状态端点纯读不生成
 *
 * --teeth：逐项反向变异，以上对应判据必须判红；每段都在 finally 里按原字节 +
 * mtime 还原，避免污染工作树 / check-delivery。
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const F = {
  detail: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  player: 'tauri-shell/src/components/media/VideoPlayer.tsx',
  api: 'tauri-shell/src/api/media.ts',
  mediaRoutes: 'download-engine/crates/orig-media/src/routes.rs',
  daemonRoutes: 'download-engine/crates/orig-daemon/src/routes.rs',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  entries: 'docs/standards/ui-entries.md',
  spec: 'docs/design/specs/feature-preview-frames.md',
}
const abs = (k) => path.join(ROOT, F[k])
const read = (k) => fs.readFileSync(abs(k), 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

function block(src, startRe, endRe) {
  const m = startRe.exec(src)
  if (!m) return ''
  const rest = src.slice(m.index)
  const e = endRe.exec(rest)
  return e ? rest.slice(0, e.index) : rest
}

function gate() {
  const detail = read('detail')
  const player = read('player')
  const api = read('api')
  const mr = read('mediaRoutes')
  const dr = read('daemonRoutes')
  const zh = JSON.parse(read('zh'))
  const en = JSON.parse(read('en'))
  const entries = read('entries')
  const spec = read('spec')

  ok('P1 详情级入口存在', /data-testid="series-preview-frames"/.test(detail))
  ok('P1 入口不在播放器内', !/series-preview-frames/.test(player))
  ok('P2 面板走 DialogShell',
    /data-testid="preview-frames-dialog"/.test(detail) &&
    /closeTestId="preview-frames-dialog-close"/.test(detail))
  ok('P3 API 用 POST 批量端点',
    /export async function generateSprites[\s\S]{0,500}?method:\s*'POST'/.test(api) &&
    /\/api\/media\/items\/sprite\/generate/.test(api))
  ok('P3 jpg 端点导出', /export function mediaItemSpriteJpgUrl/.test(api))
  ok('P3 纯读 status/meta 端点导出',
    /export function mediaItemSpriteMetaUrl/.test(api) &&
    /export async function loadSpriteStatus/.test(api) &&
    /\/api\/media\/items\/sprite\/status/.test(api))

  const batch = block(mr, /pub async fn generate_sprite_batch/, /\n\}/)
  ok('P4 唯一生成真源 ensure_sprite_manifest',
    /ensure_sprite_manifest\(&st, id\)/.test(batch) &&
    !/Command::new|hidden_tokio_command/.test(batch),
    'batch handler must not spawn its own ffmpeg')
  ok('P4 错误分型保留原文',
    /fn classify_sprite_error/.test(mr) && /\(status, err\.to_string\(\)\)/.test(mr))
  ok('P5 daemon 注册生成端点',
    /\/api\/media\/items\/sprite\/generate[\s\S]{0,200}?generate_sprite_batch/.test(dr))
  ok('P5 daemon 注册纯读端点',
    /\/api\/media\/items\/sprite\/status[\s\S]{0,200}?sprite_status_batch/.test(dr) &&
    /\/api\/media\/items\/:id\/sprite\/meta[\s\S]{0,200}?media_item_sprite_meta/.test(dr))
  ok('P6 播放期零 ffmpeg 防线仍在',
    /PLAYBACK_ZERO_FFMPEG/.test(player) &&
    /if \(PLAYBACK_ZERO_FFMPEG\) return/.test(player) &&
    !/series-preview-frames|generateSprites/.test(player))

  ok('P7 换图候选仍走 SpriteThumb 且靠 key 重挂载',
    /<SpriteThumb\s*\n\s*key=\{`\$\{c\.itemId\}-\$\{previewNonce\}`\}/.test(detail))
  const lines = detail.split('\n')
  const spriteStart = lines.findIndex((l) => l.startsWith('function SpriteThumb'))
  let spriteEnd = lines.length
  for (let i = spriteStart + 1; i < lines.length; i++) {
    if (lines[i].startsWith('function ') || lines[i].startsWith('export function')) { spriteEnd = i; break }
  }
  const sprite = lines.slice(spriteStart, spriteEnd).join('\n')
  ok('P7 effect 依赖仍只有 itemId', /\},\s*\[itemId\]\)/.test(sprite))
  ok('P7 换图候选纯读不生成',
    /fetch\(mediaItemSpriteMetaUrl\(itemId\)/.test(sprite) &&
    !/fetch\(mediaItemSpriteUrl\(itemId\)/.test(sprite))
  ok('P8 data-ready=0 不可点', /disabled=\{coverSaving \|\| !ready\}/.test(detail))

  const keys = Object.keys(zh).filter((k) => k.startsWith('media.previewFrames.'))
  ok('P9 双语键齐全（≥20）',
    keys.length >= 20 && keys.every((k) => Object.prototype.hasOwnProperty.call(en, k)),
    'zh=' + keys.length)
  const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',')
  ok('P9 占位符一致', keys.every((k) => placeholders(zh[k]) === placeholders(en[k])))

  const tids = [
    'series-preview-frames', 'series-cover-generate', 'preview-frames-dialog',
    'preview-frames-dialog-close', 'preview-frames-hint', 'preview-frames-generate',
    'preview-frames-retry', 'preview-frames-progress', 'preview-frames-open-picker',
    'preview-frames-close', 'preview-frames-empty', 'preview-frames-row',
    'preview-frames-jpg', 'preview-frames-poster', 'preview-frames-no-image', 'preview-frames-status',
    'preview-frames-reason',
  ]
  ok('P10 新入口全部登记',
    tids.every((t) => entries.includes('`' + t + '`')),
    tids.filter((t) => !entries.includes('`' + t + '`')).join(','))

  ok('P11 模块规格完整',
    /^## 1\. 模块定位与边界/m.test(spec) && /^## 7\. 验收判据/m.test(spec) &&
    /^## 讨论节点台账/m.test(spec) && /`M1`[\s\S]*?`M3`/.test(spec) && /`M5`/.test(spec))

  const classify = block(mr, /fn classify_sprite_error/, /\n\}/)
  const statusBlock = block(mr, /pub async fn sprite_status_batch/, /\n\}/)
  const beStates = new Set([
    ...(classify.match(/"(?:exhausted|throttled|disabled|no_ffmpeg|not_found|failed)"/g) || [])
      .map((s) => s.replace(/"/g, '')),
    ...(batch.match(/"(?:ready|not_applicable)"/g) || []).map((s) => s.replace(/"/g, '')),
    ...(statusBlock.match(/"missing"/g) || []).map((s) => s.replace(/"/g, '')),
  ])
  const feKeys = block(detail, /const PREVIEW_STATUS_KEYS/, /\n\}\n/)
  const feStates = new Set((feKeys.match(/^\s{2}(\w+):/gm) || []).map((s) => s.trim().replace(':', '')))
  feStates.delete('pending')
  ok('P12 前后端状态枚举一致',
    beStates.size === 9 && feStates.size === 9 &&
    [...beStates].every((s) => feStates.has(s)),
    'be=' + [...beStates].join('/') + ' fe=' + [...feStates].join('/'))

  const persist = block(mr, /async fn persist_browse_poster/, /\n\}/)
  const ensure = block(mr, /pub async fn ensure_sprite_manifest/, /\n\}/)
  ok('P13 生成完成落浏览图存储',
    /update_media_item\(id, &patch\)/.test(persist) &&
    /imageops::crop_imm/.test(persist) &&
    /poster\.done|sprite_poster_marker/.test(persist) &&
    /persist_browse_poster\(st, id, &manifest\)/.test(ensure) &&
    !/hidden_tokio_command|Command::new/.test(persist),
    'poster must be cropped from sprite and persisted, no second ffmpeg')

  const meta = block(mr, /pub async fn media_item_sprite_meta/, /\n\}/)
  ok('P14 纯读端点不生成',
    !/ensure_sprite_manifest|hidden_tokio_command|Command::new|update_media_item/.test(statusBlock) &&
    /sprite_artifacts_ready/.test(statusBlock) &&
    !/ensure_sprite_manifest|hidden_tokio_command|Command::new|update_media_item/.test(meta))
  ok('P14 逐条可取消 + 关闭不被 busy 挡住',
    /for \(const id of ids\)/.test(detail) &&
    /generateSprites\(\[id\], ctrl\.signal\)/.test(detail) &&
    /onClose=\{\(\) => \{ cancelSpriteGenerate\(\); setPreviewOpen\(false\) \}\}/.test(detail) &&
    !/if \(!previewBusy\) setPreviewOpen\(false\)/.test(detail) &&
    /data-testid="preview-frames-poster"/.test(detail))
}

function mutate(key, replacements, check) {
  const before = fs.statSync(abs(key))
  const orig = fs.readFileSync(abs(key), 'utf8')
  let bad = orig
  for (const [from, to] of replacements) {
    if (!bad.includes(from)) {
      ok('T 变异点存在（' + key + '）', false, from)
      return
    }
    // 全局替换：同名守卫 / 真源调用可能在多个 handler 出现，只改第一处会留下假绿。
    bad = bad.split(from).join(to)
  }
  try {
    fs.writeFileSync(abs(key), bad, 'utf8')
    check()
  } finally {
    fs.writeFileSync(abs(key), orig, 'utf8')
    fs.utimesSync(abs(key), new Date(before.atimeMs), new Date(before.mtimeMs))
  }
}

function teeth() {
  mutate('mediaRoutes',
    [['ensure_sprite_manifest(&st, id).await', '/* TEETH: bypass source */ Ok(Some(dummy))']],
    () => {
      const b = block(read('mediaRoutes'), /pub async fn generate_sprite_batch/, /\n\}/)
      ok('T1 绕开唯一生成真源必须判红', !/ensure_sprite_manifest\(&st, id\)/.test(b))
    })

  mutate('detail',
    [['disabled={coverSaving || !ready}', 'disabled={false}']],
    () => ok('T2 data-ready=0 可点必须判红', !/disabled=\{coverSaving \|\| !ready\}/.test(read('detail'))))

  mutate('player',
    [['if (PLAYBACK_ZERO_FFMPEG) return', '/* TEETH: playback ffmpeg restored */']],
    () => ok('T3 播放期自动抽帧复活必须判红', !/if \(PLAYBACK_ZERO_FFMPEG\) return/.test(read('player'))))

  mutate('detail',
    [["throttled: 'media.previewFrames.throttled'", "throttled: 'media.previewFrames.failed'"]],
    () => ok('T4 失败状态折叠必须判红',
      !/throttled: 'media\.previewFrames\.throttled'/.test(read('detail'))))

  mutate('api',
    [["method: 'POST',\n    body: JSON.stringify({ item_ids: itemIds })", 'method: \'GET\'']],
    () => ok('T5 批量端点改 GET 必须判红',
      !/export async function generateSprites[\s\S]{0,500}?method:\s*'POST'/.test(read('api'))))

  mutate('detail',
    [['<SpriteThumb\n                key={`${c.itemId}-${previewNonce}`}', '<SpriteThumb']],
    () => ok('T6 移除重挂载 key 必须判红',
      !/<SpriteThumb\s*\n\s*key=\{`\$\{c\.itemId\}-\$\{previewNonce\}`\}/.test(read('detail'))))

  mutate('mediaRoutes',
    [['persist_browse_poster(st, id, &manifest).await?;', '/* TEETH: poster not persisted */']],
    () => ok('T7 只产雪碧图不落浏览图必须判红',
      !/persist_browse_poster\(st, id, &manifest\)/.test(
        block(read('mediaRoutes'), /pub async fn ensure_sprite_manifest/, /\n\}/))))

  mutate('mediaRoutes',
    [['let (sprite_ready, poster_ready) = sprite_artifacts_ready(&st, &item).await;',
      'let _ = ensure_sprite_manifest(&st, id).await; let (sprite_ready, poster_ready) = (false, false);']],
    () => ok('T8 只读状态端点改回生成必须判红',
      /ensure_sprite_manifest/.test(
        block(read('mediaRoutes'), /pub async fn sprite_status_batch/, /\n\}/))))

  mutate('detail',
    [['generateSprites([id], ctrl.signal)', 'generateSprites(ids)']],
    () => ok('T9 退回整批 POST 必须判红',
      !/generateSprites\(\[id\], ctrl\.signal\)/.test(read('detail'))))

  mutate('detail',
    [['onClose={() => { cancelSpriteGenerate(); setPreviewOpen(false) }}',
      'onClose={() => { if (!previewBusy) setPreviewOpen(false) }}']],
    () => ok('T10 生成期禁关闭必须判红',
      /if \(!previewBusy\) setPreviewOpen\(false\)/.test(read('detail'))))

  mutate('detail',
    [['fetch(mediaItemSpriteMetaUrl(itemId)', 'fetch(mediaItemSpriteUrl(itemId)']],
    () => ok('T11 换图候选改回触发生成必须判红',
      !/fetch\(mediaItemSpriteMetaUrl\(itemId\)/.test(read('detail'))))
}

;(async () => {
  console.log('--- BUG-1201 preview-frame gate ---')
  gate()
  if (process.argv.includes('--teeth')) {
    console.log('--- teeth (reverse mutation) ---')
    teeth()
  }
  console.log('\nBUG-1201 ' + pass + ' passed / ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('BUG-1201 verify aborted:', e && e.message ? e.message : e)
  process.exit(1)
})
