#!/usr/bin/env node
'use strict'
/**
 * BUG-1394 复报判据：播放器右栏 EpisodeList 只显示正片主条目，pt 附带内容不再作为集行出现。
 *
 * 症状（2026-12-22 复报）：剧集详情第 4 行 `神王：淫座 S1E3 · E3-10:08 · 不在播放列表`，
 * 真栈 item4476 (pt, 608s=10:08) 仍作为独立集行显示在右栏选集列表。
 * 根因：SeriesDetail 的 mainEps 已用 aggregateEpisodeSlots 过滤 main，
 *       但 MediaViewer 右栏 EpisodeList 仍直接吃 detail.episodes（全量含 pt）。
 *
 * 静态：
 *   S1 MediaViewer 导入 aggregateEpisodeSlots
 *   S2 存在 mainEpisodes 派生（filter primary contentType==='main'）
 *   S3 EpisodeList 的 episodes 用 mainEpisodes（非 detail.episodes）
 *   S4 选集动作/可选性仍按 items（BUG-1394 既有纪律不回退）
 *   牙齿：
 *   T1 EpisodeList 改回 detail.episodes 必红
 *   T2 删掉 mainEpisodes 的 main 过滤必红
 *
 * 用法：node verify_bug1394_sidebar_main_only.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/MediaViewer.tsx')
const src = fs.readFileSync(FILE, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

const s1 = (c) => /import\s*\{[^}]*aggregateEpisodeSlots[^}]*\}\s*from/.test(c)
const s2 = (c) => /const mainEpisodes\s*=/.test(c) &&
  /mainEpisodes[\s\S]{0,300}contentType/.test(c) &&
  /aggregateEpisodeSlots\(detail\?\.episodes/.test(c)
const s3 = (c) => {
  const i = c.indexOf('<EpisodeList')
  const tail = c.slice(i, i + 400)
  return /episodes=\{mainEpisodes\}/.test(tail)
}
const s4 = (c) => /const selectEpisode\s*=/.test(c) &&
  /items\.findIndex\(/.test(c) &&
  /const isSelectable\s*=/.test(c) && /items\.some\(/.test(c)

check('S1 MediaViewer 导入 aggregateEpisodeSlots', s1(code))
check('S2 mainEpisodes 按 primary main 过滤派生', s2(code))
check('S3 EpisodeList episodes 用 mainEpisodes', s3(code))
check('S4 选集动作/可选性仍按 items（不回退）', s4(code))

if (process.argv.includes('--teeth')) {
  console.log('--- 反向变异牙齿 ---')
  const t1 = code.replace(/episodes=\{mainEpisodes\}/, 'episodes={detail?.episodes ?? []}')
  check('T1 EpisodeList 改回 detail.episodes 必红', !s3(t1) && s3(code))
  const t2 = code.replace(/const mainEpisodes\s*=[^;]*;/, 'const mainEpisodes = detail?.episodes ?? [];')
  check('T2 删掉 main 过滤必红', !s2(t2) && s2(code))
}

console.log(`RESULT ${pass} passed / ${fail} failed`)
process.exit(fail ? 1 : 0)
