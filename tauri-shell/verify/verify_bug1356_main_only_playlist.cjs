#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1356）：播放序列只装「正片 + 有字节」。
 * P1–P4 真跑过滤纯函数（不是文本匹配）；S1/S2 两个播放入口共用该函数；
 * 牙齿：去掉 content_type 过滤 / 把缺省当附带 / 只在一个入口生效，必红。
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const MOD = 'tauri-shell/src/domains/media/playlist.ts'
const PANEL = 'tauri-shell/src/components/MediaLibraryPanel.tsx'
const modSrc = read(MOD)
const panel = read(PANEL)

function load(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const box = { exports: {} }
  new Function('exports', 'module', js)(box.exports, { exports: box.exports })
  return box.exports
}
const fn = load(modSrc).playableEpisodes
const cases = [
  { id: 1, contentType: 'main', bytesPresence: 'present' },
  { id: 2, contentType: 'pt', bytesPresence: 'present' },
  { id: 3, contentType: 'main', bytesPresence: 'missing' },
  { id: 4, bytesPresence: 'present' },
]
const got = fn(cases).map((x) => x.id)
ok('P1 附带内容有字节也不进播放列表', !got.includes(2), JSON.stringify(got))
ok('P2 无字节正片不进播放列表', !got.includes(3), JSON.stringify(got))
ok('P3 老库无 contentType 按正片保留', got.includes(4), JSON.stringify(got))
ok('P4 只剩正片且有字节', got.join(',') === '1,4', JSON.stringify(got))

const wired = (s) =>
  /playableEpisodes\(episodesToItems\(d\)\)/.test(s)
  && /playableEpisodes\(episodesToItems\(detail\)\)/.test(s)
  && !/\.filter\(\(x\) => x\.bytesPresence === 'present'\)/.test(s)
ok('S1 点集播放与多选播放共用同一过滤', wired(panel))

if (process.argv.includes('--teeth')) {
  const mutant = modSrc.replace('isMainPlaylistItem(x) && x.bytesPresence', 'x.bytesPresence')
  ok('牙齿 P 去掉正片过滤必红', mutant !== modSrc && load(mutant).playableEpisodes(cases).some((x) => x.id === 2))
  const missingDefault = modSrc.replace("(item.contentType ?? 'main')", "item.contentType")
  ok('牙齿 P 缺省不再当正片必红', missingDefault !== modSrc
    && !load(missingDefault).playableEpisodes(cases).some((x) => x.id === 4))
  ok('牙齿 S 只在一个入口生效必红',
    !wired(panel.replace('playableEpisodes(episodesToItems(detail))', 'episodesToItems(detail)')))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
process.exit(fail ? 1 : 0)
