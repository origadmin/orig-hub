'use strict'
/**
 * BUG-1382 判据：相册封面 caption 的 EP 提示必须继承给同组视频。
 *
 * 常态：纯函数全分支行为 + 批量/重归消费路径 + 落位结果 + 规格落点。
 * --teeth：把旧实现或错误分支装回内存副本，对应断言必须 FAIL 且 exit 1。
 * --self-test：判据自身验牙，四组反例必须各自命中目标断言。
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const P = {
  helper: path.join(ROOT, 'tauri-shell/src/domains/tg/ingestEpisodeHint.ts'),
  landing: path.join(ROOT, 'tauri-shell/src/domains/tg/ingestLanding.ts'),
  panel: path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx'),
  filter: path.join(ROOT, 'tauri-shell/src/components/TgFilterPanel.tsx'),
  standard: path.join(ROOT, 'docs/standards/ingest-dialog-standard.md'),
}

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '')
const src = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, read(v)]))

function fingerprint() {
  return Object.fromEntries(Object.entries(src).map(([k, text]) => [
    k, crypto.createHash('sha256').update(text).digest('hex'),
  ]))
}

function esbuild() {
  return require(path.join(ROOT, 'tauri-shell/node_modules/esbuild'))
}

function loadModule(entry) {
  const built = esbuild().buildSync({
    stdin: {
      contents: src[entry],
      resolveDir: path.dirname(P[entry]),
      sourcefile: P[entry],
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

function hit(messageId, type, caption, fileName) {
  return {
    channelId: -1002533442302,
    messageId,
    type,
    caption,
    fileName,
    downloaded: false,
    registered: false,
    groupId: '14379196801478261',
  }
}

function seed(messageId, hint, hintEnd = null) {
  return { messageId, kind: 'video', hint, hintEnd }
}

const checks = [
  {
    id: 'B1',
    name: '相册封面 caption 成为无 caption 视频的提示原文',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '#《韵母攻略》 EP9'), hit(3898, 'video', undefined, '12月12日(35).mp4')],
      hit(3898, 'video', undefined, '12月12日(35).mp4'),
    ) === '#《韵母攻略》 EP9',
  },
  {
    id: 'B2',
    name: '视频自身 caption 优先于同组封面 caption',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '#《韵母攻略》 EP9'), hit(3898, 'video', '#《韵母攻略》 EP11', 'clip.mp4')],
      hit(3898, 'video', '#《韵母攻略》 EP11', 'clip.mp4'),
    ) === '#《韵母攻略》 EP11',
  },
  {
    id: 'B3',
    name: '视频自身 fileName 有 EP 时优先于封面 caption',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '#《韵母攻略》 EP9'), hit(3898, 'video', undefined, 'EP12.mp4')],
      hit(3898, 'video', undefined, 'EP12.mp4'),
    ) === 'EP12.mp4',
  },
  {
    id: 'B4',
    name: '多个封面供体同号时合并为同一提示',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '#《韵母攻略》 EP9'), hit(3899, 'photo', '#《韵母攻略》 EP9'), hit(3898, 'video', undefined, 'clip.mp4')],
      hit(3898, 'video', undefined, 'clip.mp4'),
    ) === '#《韵母攻略》 EP9',
  },
  {
    id: 'B5',
    name: '多个封面供体不同 EP 属歧义，回落视频自身原文',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '#《韵母攻略》 EP9'), hit(3899, 'photo', '#《韵母攻略》 EP10'), hit(3898, 'video', undefined, 'clip.mp4')],
      hit(3898, 'video', undefined, 'clip.mp4'),
    ) === 'clip.mp4',
  },
  {
    id: 'B6',
    name: '无 EP 原文时回落到视频自身文件名，不凭空继承',
    ok: () => loadModule('helper').episodeHintSourceOfUnit(
      [hit(3897, 'photo', '封面无集号'), hit(3898, 'video', undefined, 'clip.mp4')],
      hit(3898, 'video', undefined, 'clip.mp4'),
    ) === 'clip.mp4',
  },
  {
    id: 'B7',
    name: '空季按标题提示落 9/10/11',
    ok: () => {
      const rows = loadModule('landing').buildLandingRows(
        [seed(1, 9), seed(2, 10), seed(3, 11)],
        { numbering: 'byTitle', startNo: 1, epMaxInSeason: 0, hasChosenSeries: false },
      )
      return rows.map((r) => r.episodeNo).join(',') === '9,10,11'
    },
  },
  {
    id: 'B8',
    name: '季内撞到 EP11 时按裁定追加 12/13/14',
    ok: () => {
      const rows = loadModule('landing').buildLandingRows(
        [seed(1, 9), seed(2, 10), seed(3, 11)],
        { numbering: 'append', startNo: 1, epMaxInSeason: 11, hasChosenSeries: true },
      )
      return rows.map((r) => r.episodeNo).join(',') === '12,13,14'
    },
  },
  {
    id: 'B9',
    name: 'feed 行经过单元提示注入后带 episodeHintSource',
    ok: () => {
      const api = loadModule('helper')
      const photo = hit(3897, 'photo', '#《韵母攻略》 EP9')
      const video = { ...hit(3898, 'video', undefined, undefined), filePath: 'tmp/12月12日(35).mp4' }
      const rows = api.withUnitEpisodeHints([photo, video])
      return rows[1].episodeHintSource === '#《韵母攻略》 EP9'
    },
  },
  {
    id: 'P1',
    name: '批量入库从单元成员派生视频提示原文',
    ok: () => /episodeHintSourceOfUnit\(members,\s*m,\s*episodeRules\)/.test(src.filter)
      && /const videoMembers = sourceVideoMembers\.map/.test(src.filter),
  },
  {
    id: 'P2',
    name: 'BUG-1219 的同一解析链与 hintSource 真源保留',
    ok: () => /parseEpisodeRange\(m\.caption \|\| m\.fileName, episodeRules\)/.test(src.filter)
      && /hintSource: \(videoMembers\[i\]\?\.caption \|\| videoMembers\[i\]\?\.fileName/.test(src.filter),
  },
  {
    id: 'P3',
    name: '重归路径也复用单元级提示派生',
    ok: () => /episodeHintSourceOfUnit\(u\.members,\s*hit,\s*episodeRules\)/.test(src.filter),
  },
  {
    id: 'U1',
    name: 'TgPanel 导入单元提示注入函数',
    ok: () => /withUnitEpisodeHints/.test(src.panel)
      && /from '\.\.\/domains\/tg\/ingestEpisodeHint'/.test(src.panel),
  },
  {
    id: 'U2',
    name: '频道单条入口注入单元提示',
    ok: () => /const onBubbleCacheIngest[\s\S]{0,900}const hintedItem = withUnitEpisodeHints\([\s\S]{0,200}?\)\s*\.find\(/.test(src.panel)
      && /item: hintedItem,/.test(src.panel),
  },
  {
    id: 'U3',
    name: '频道整组入口注入单元提示',
    ok: () => /const onAlbumCacheIngest[\s\S]{0,500}withUnitEpisodeHints/.test(src.panel),
  },
  {
    id: 'U4',
    name: '链接卡重归入口注入单元提示',
    ok: () => /const onLinkReingest[\s\S]{0,1200}withUnitEpisodeHints/.test(src.panel),
  },
  {
    id: 'U5',
    name: '深链单条/整组入口注入单元提示',
    ok: () => /function previewCacheItems[\s\S]{0,1200}withUnitEpisodeHints/.test(src.panel),
  },
  {
    id: 'D1',
    name: '标准先写 D7.1：封面 caption 可作视频提示供体',
    ok: () => /### D7\.1 .*相册封面 caption/.test(src.standard)
      && /photo 不得占据 LandingSeed 行/.test(src.standard)
      && /不同集号属歧义/.test(src.standard),
  },
]

const teeth = [
  {
    id: 'T-B1', target: 'B1', mutate: (c) => ({
      ...c,
      helper: c.helper.replace(
        /  const donors: HintDonor\[\] = \[\][\s\S]*?  return consistent \? first\.caption : own/,
        '  return own',
      ),
    }),
  },
  {
    id: 'T-B3', target: 'B3', mutate: (c) => ({
      ...c,
      helper: c.helper.replace('  if (parseEpisodeRange(own, rules).hint != null) return own\n', ''),
    }),
  },
  {
    id: 'T-B5', target: 'B5', mutate: (c) => ({
      ...c,
      helper: c.helper.replace('  return consistent ? first.caption : own', '  return first.caption'),
    }),
  },
  { id: 'T-P1', target: 'P1', mutate: (c) => ({ ...c, filter: c.filter.replace(/episodeHintSourceOfUnit\(members,\s*m,\s*episodeRules\)/, 'ownHintSource(m)') }) },
  { id: 'T-P2', target: 'P2', mutate: (c) => ({ ...c, filter: c.filter.replace('parseEpisodeRange(m.caption || m.fileName, episodeRules)', 'parseEpisodeRange(m.caption, episodeRules)') }) },
  { id: 'T-P3', target: 'P3', mutate: (c) => ({ ...c, filter: c.filter.replace(/episodeHintSourceOfUnit\(u\.members,\s*hit,\s*episodeRules\)/, "hit?.caption ?? hit?.fileName ?? ''") }) },
  { id: 'T-D1', target: 'D1', mutate: (c) => ({ ...c, standard: c.standard.replace(/### D7\.1 [^\n]*\n[\s\S]*?(?=\n### D8)/, '') }) },
  { id: 'T-B9', target: 'B9', mutate: (c) => ({ ...c, helper: c.helper.replace('export function withUnitEpisodeHints', 'export function withoutUnitHints') }) },
  { id: 'T-U1', target: 'U1', mutate: (c) => ({ ...c, panel: c.panel.replace(/import \{ withUnitEpisodeHints \} from '\.\.\/domains\/tg\/ingestEpisodeHint'\n/, '') }) },
  { id: 'T-U2', target: 'U2', mutate: (c) => ({ ...c, panel: c.panel.replace('const hintedItem = withUnitEpisodeHints', 'const hintedItem = identityHints') }) },
  { id: 'T-U3', target: 'U3', mutate: (c) => ({ ...c, panel: c.panel.replace(/(const onAlbumCacheIngest[\s\S]{0,500}?)withUnitEpisodeHints/, '$1identityHints') }) },
  { id: 'T-U4', target: 'U4', mutate: (c) => ({ ...c, panel: c.panel.replace(/(const onLinkReingest[\s\S]{0,1200}?)withUnitEpisodeHints/, '$1identityHints') }) },
  { id: 'T-U5', target: 'U5', mutate: (c) => ({ ...c, panel: c.panel.replace(/(function previewCacheItems[\s\S]{0,1200}?)withUnitEpisodeHints/, '$1identityHints') }) },
]

function run() {
  return checks.map((c) => {
    let ok = false
    try { ok = c.ok() } catch { ok = false }
    return { id: c.id, name: c.name, ok }
  })
}

function detect(t) {
  const backup = { ...src }
  let ok = false
  try {
    Object.assign(src, t.mutate({ ...src }))
    const check = checks.find((c) => c.id === t.target)
    ok = !check.ok()
  } catch { ok = true }
  Object.assign(src, backup)
  return ok
}

if (process.argv.includes('--self-test')) {
  const cases = teeth.filter((t) => ['T-B1', 'T-B3', 'T-B5', 'T-D1', 'T-B9', 'T-U2'].includes(t.id))
  let passed = 0
  for (const t of cases) {
    const ok = detect(t)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
    passed += Number(ok)
  }
  console.log(`verify_bug1382_album_ep_hint self-test: ${passed}/${cases.length}`)
  process.exit(passed === cases.length ? 0 : 1)
}

if (!process.argv.includes('--teeth')) {
  const results = run()
  console.log('fingerprint ' + JSON.stringify(fingerprint()))
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1382_album_ep_hint: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let all = true
console.log('fingerprint ' + JSON.stringify(fingerprint()))
for (const t of teeth) {
  const ok = detect(t)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
  if (!ok) all = false
}
console.log(`verify_bug1382_album_ep_hint teeth: ${all ? 'all teeth pass' : 'toothless'}`)
process.exit(all ? 0 : 1)
