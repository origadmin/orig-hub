'use strict'
/**
 * BUG-1382 判据：相册封面 caption 的 EP 提示必须继承给同组视频。
 *
 * 常态：纯函数行为 + 批量/重归消费路径 + 规格落点全绿。
 * --teeth：把旧实现（仅解析视频自身 caption/fileName）装回内存副本，
 *          对应断言必须 FAIL 且 exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const P = {
  helper: path.join(ROOT, 'tauri-shell/src/domains/tg/ingestEpisodeHint.ts'),
  filter: path.join(ROOT, 'tauri-shell/src/components/TgFilterPanel.tsx'),
  standard: path.join(ROOT, 'docs/standards/ingest-dialog-standard.md'),
}

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '')
const src = Object.fromEntries(Object.entries(P).map(([k, v]) => [k, read(v)]))

function loadHelper(helperText) {
  const esbuild = require(path.join(ROOT, 'tauri-shell/node_modules/esbuild'))
  const built = esbuild.buildSync({
    stdin: {
      contents: helperText,
      resolveDir: path.dirname(P.helper),
      sourcefile: P.helper,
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

const checks = [
  {
    id: 'B1',
    name: '相册封面 caption 成为无 caption 视频的提示原文',
    ok: () => {
      const api = loadHelper(src.helper)
      const photo = hit(3897, 'photo', '#《韵母攻略》 EP9', undefined)
      const video = hit(3898, 'video', undefined, '12月12日(35).mp4')
      return api.episodeHintSourceOfUnit([photo, video], video) === '#《韵母攻略》 EP9'
    },
  },
  {
    id: 'B2',
    name: '视频自身 caption 优先于同组封面 caption',
    ok: () => {
      const api = loadHelper(src.helper)
      const photo = hit(3897, 'photo', '#《韵母攻略》 EP9', undefined)
      const video = hit(3898, 'video', '#《韵母攻略》 EP11', '12月12日(35).mp4')
      return api.episodeHintSourceOfUnit([photo, video], video) === '#《韵母攻略》 EP11'
    },
  },
  {
    id: 'B3',
    name: '无 EP 原文时回落到视频自身文件名，不凭空继承',
    ok: () => {
      const api = loadHelper(src.helper)
      const photo = hit(3897, 'photo', '封面无集号', undefined)
      const video = hit(3898, 'video', undefined, 'clip.mp4')
      return api.episodeHintSourceOfUnit([photo, video], video) === 'clip.mp4'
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
      && /hintSource:\s*\(videoMembers\[i\]\?\.caption \|\| videoMembers\[i\]\?\.fileName/.test(src.filter),
  },
  {
    id: 'P3',
    name: '重归路径也复用单元级提示派生',
    ok: () => /episodeHintSourceOfUnit\(u\.members,\s*hit,\s*episodeRules\)/.test(src.filter),
  },
  {
    id: 'D1',
    name: '标准先写 D7.1：封面 caption 可作视频提示供体',
    ok: () => /### D7\.1 .*相册封面 caption/.test(src.standard)
      && /photo 不得占据 LandingSeed 行/.test(src.standard),
  },
]

const teeth = [
  {
    id: 'T-B1', target: 'B1', mutate: (c) => ({
      ...c,
      helper: c.helper.replace(
        /  for \(const m of members\) \{[\s\S]*?\n  \}\n  return own/,
        '  return own',
      ),
    }),
  },
  { id: 'T-P1', target: 'P1', mutate: (c) => ({ ...c, filter: c.filter.replace(/episodeHintSourceOfUnit\(members,\s*m,\s*episodeRules\)/, 'ownHintSource(m)') }) },
  { id: 'T-P2', target: 'P2', mutate: (c) => ({ ...c, filter: c.filter.replace('parseEpisodeRange(m.caption || m.fileName, episodeRules)', 'parseEpisodeRange(m.caption, episodeRules)') }) },
  { id: 'T-P3', target: 'P3', mutate: (c) => ({ ...c, filter: c.filter.replace(/episodeHintSourceOfUnit\(u\.members,\s*hit,\s*episodeRules\)/, "hit?.caption ?? hit?.fileName ?? ''") }) },
  { id: 'T-D1', target: 'D1', mutate: (c) => ({ ...c, standard: c.standard.replace(/### D7\.1 [^\n]*\n[\s\S]*?(?=\n### D8)/, '') }) },
]

function run() {
  return checks.map((c) => {
    let ok = false
    try { ok = c.ok() } catch { ok = false }
    return { id: c.id, name: c.name, ok }
  })
}

if (!process.argv.includes('--teeth')) {
  const results = run()
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1382_album_ep_hint: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let all = true
for (const t of teeth) {
  const backup = { ...src }
  let ok = false
  try {
    Object.assign(src, t.mutate({ ...src }))
    const check = checks.find((c) => c.id === t.target)
    ok = !check.ok()
  } catch { ok = true }
  Object.assign(src, backup)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
  if (!ok) all = false
}
console.log(`verify_bug1382_album_ep_hint teeth: ${all ? 'all teeth pass' : 'toothless'}`)
process.exit(all ? 0 : 1)
