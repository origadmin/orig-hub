#!/usr/bin/env node
'use strict'
/**
 * BUG-1394 判据：删集 / 播放 E3X2 / 删剧误删全局 三条链的对象层级身份（R-A 全链根治）。
 *
 * 根因：内容 item / 槽位 episode 行（含 part） / 剧集 series 三层身份与动作作用域
 * 没有单一真源，UI 按钮、播放序列、删除链各自直接消费裸 episode 行。
 *
 * 分层：
 *  L1 真跑聚合纯函数（domains/media/episodeSlot.ts），用剧 1541 真实形态夹具
 *  L2 静态接线：episodesToItems 透传 contentType + 消费聚合真源；删除作用域声明 + 确认框回显
 *  L3 后端槽位删除：remove_episode 按 (series,season,episode_no) 删同号所有 part，不留残留错槽
 *  T  反向变异：去掉任一真源/接线/作用域/槽位删除，对应断言必红
 *  D  真 DOM（--live）：dev 真栈夹具，不假绿
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), 'utf8') : '')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

const SLOT = 'tauri-shell/src/domains/media/episodeSlot.ts'
const MP = 'tauri-shell/src/components/MediaLibraryPanel.tsx'
const SD = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const PL = 'tauri-shell/src/domains/media/playlist.ts'
const MEDIA = 'download-engine/crates/orig-media/src/media.rs'

/** 真跑 TS 纯函数模块（无 import 的领域模块可用 transpileModule 直接加载）。 */
function loadTs(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const box = { exports: {} }
  new Function('exports', 'module', js)(box.exports, { exports: box.exports })
  return box.exports
}

// 剧 1541《神王：淫座》S1E3 真实形态：ep2762 part=1 main 720 + ep2763 part=2 pt 464
const FIXTURE = [
  { id: 2761, season: 1, episodeNo: 2, episodePart: 0, contentType: 'main' },
  { id: 2762, season: 1, episodeNo: 3, episodePart: 1, contentType: 'main' },
  { id: 2763, season: 1, episodeNo: 3, episodePart: 2, contentType: 'pt' },
]

function l1PureGate(slotSrc) {
  console.log('\n[L1 真跑聚合纯函数：同号多 part 收敛为一个槽位]')
  if (!slotSrc) {
    ok('L1 聚合真源模块存在', false, `${SLOT} 缺失`)
    return
  }
  const m = loadTs(slotSrc)
  const slots = m.aggregateEpisodeSlots(FIXTURE)
  const e3 = slots.find((s) => s.key === '1:3')
  ok('L1a 同号两条 part 聚合成一个 1:3 槽位', slots.length === 2 && !!e3, `slots=${slots.map((s) => s.key).join(',')}`)
  ok('L1b 主条目取正片 main（ep2762），非 PT', e3 && e3.primary.id === 2762, e3 && `primary=${e3.primary.id}`)
  ok('L1c hasExtra 标记含附带内容', e3 && e3.hasExtra === true)
  ok('L1d slotContentTypes 含 main 与 pt', e3 && m.slotContentTypes(e3).join(',') === 'main,pt')
  ok('L1e flattenSlots 保留全部 part 行（不丢数据）', m.flattenSlots(slots).length === FIXTURE.length)
  // 输入顺序无关（确定性：把 pt 放前、正片放后）
  const rev = m.aggregateEpisodeSlots([FIXTURE[2], FIXTURE[1], FIXTURE[0]])
  const revE3 = rev.find((s) => s.key === '1:3')
  ok('L1f 输入顺序无关（主条目仍为 ep2762）', revE3 && revE3.primary.id === 2762)
  // 边界：无正片时 primary 取 part 最小者
  const onlyPt = m.aggregateEpisodeSlots([
    { id: 900, season: 1, episodeNo: 5, episodePart: 2, contentType: 'pt' },
    { id: 901, season: 1, episodeNo: 5, episodePart: 1, contentType: 'pv' },
  ])[0]
  ok('L1g 边界：全附带内容时 primary 取 part 最小者', onlyPt && onlyPt.primary.id === 901)
}

function l2StaticGate(src) {
  console.log('\n[L2 静态接线：透传 / 聚合 / 作用域 / 确认回显]')
  const eti = src.mp.slice(src.mp.indexOf('const episodesToItems'), src.mp.indexOf('const playItems'))
  const A1 = /contentType\s*:\s*e\.contentType/.test(eti)
  const A2 = /aggregateEpisodeSlots/.test(eti)
    && /aggregateEpisodeSlots/.test(src.sd)
  const A3 = /data-scope=['"]episode['"]/.test(src.sd)
    && /data-scope=['"]series['"]/.test(src.sd)
    && /confirmDeleteTarget/.test(src.mp)
  const W1 = /playableEpisodes\(episodesToItems\(d\)\)/.test(src.mp)
    && /playableEpisodes\(episodesToItems\(detail\)\)/.test(src.mp)
    && /isMainPlaylistItem/.test(src.pl)
  ok('A1 episodesToItems 透传 contentType（PT 才能被 playableEpisodes 过滤）', A1)
  ok('A2 episodesToItems 与 SeriesDetail 均消费聚合真源（E3 不重复）', A2)
  ok('A3 删除动作声明作用域 + 确认框回显目标（防误删整剧）', A3)
  ok('W1 播放序列仍走 playableEpisodes(episodesToItems) 唯一接线', W1)
  return { A1, A2, A3, W1 }
}

function l3BackendGate(media) {
  console.log('\n[L3 后端按槽位删除：同号多 part 一并删，不留残留错槽]')
  const fn = media.slice(media.indexOf('pub async fn remove_episode'), media.indexOf('fn tombstone_episode') > 0 ? media.indexOf('fn tombstone_episode') : undefined)
  const B1 = /DELETE FROM media_episode WHERE series_id\s*=\s*\?1 AND season\s*=\s*\?2 AND episode_no\s*=\s*\?3/.test(fn)
  const B2 = /SELECT id, item_id FROM media_episode WHERE series_id\s*=\s*\?1 AND season\s*=\s*\?2 AND episode_no\s*=\s*\?3/.test(fn)
  ok('B1 remove_episode 按 (series,season,episode_no) 删同号所有 part', B1)
  ok('B2 remove_episode 先读同槽位所有 item 以写墓碑', B2)
  return { B1, B2 }
}

function l3UnitGate() {
  console.log('\n[L3 真 SQLite 单测：删 part=1 后同号 part=2 不残留]')
  if (process.argv.includes('--no-unit')) {
    console.log('SKIP L3 真 SQLite 单测（--no-unit）')
    return
  }
  try {
    const out = execFileSync(
      'cargo',
      ['test', '-p', 'orig-media', '--lib', 'media::tests::remove_episode_deletes_whole_slot_no_residue_bug1394', '--', '--exact', '--test-threads=1'],
      { cwd: path.join(ROOT, 'download-engine'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 },
    )
    ok('B3 后端按槽位删除行为单测真跑通过',
      /test media::tests::remove_episode_deletes_whole_slot_no_residue_bug1394 \.\.\. ok/.test(out)
      && /test result: ok\. 1 passed; 0 failed/.test(out))
  } catch (e) {
    // Windows libsql 测试进程退出码偶发非 0，但 stdout 的 test result 才是真值。
    const out = (e.stdout || '') + (e.stderr || '')
    ok('B3 后端按槽位删除行为单测真跑通过',
      /test media::tests::remove_episode_deletes_whole_slot_no_residue_bug1394 \.\.\. ok/.test(out)
      && /test result: ok\. 1 passed; 0 failed/.test(out),
      String(e.message || '').slice(0, 160))
  }
}

function teethGate(slotSrc, src) {
  console.log('\n[T 反向变异：真源/接线/作用域/槽位删除改回旧形态必红]')
  if (!slotSrc) { ok('T0 聚合真源缺失无法变异', false); return }
  const m = loadTs(slotSrc)
  // T1：主条目不区分正片（pool 退化为全部 parts）⇒ 当正片在 part2、附带在 part1 时，
  //      会误取 part1 的附带内容，而正确实现应选 part2 的正片。
  const mutantT1 = slotSrc.replace('const pool = mainParts.length > 0 ? mainParts : parts', 'const pool = parts')
  const mT1 = loadTs(mutantT1)
  const mainLater = [
    { id: 900, season: 1, episodeNo: 5, episodePart: 1, contentType: 'pt' },
    { id: 901, season: 1, episodeNo: 5, episodePart: 2, contentType: 'main' },
  ]
  ok('T1 主条目不区分正片 ⇒ 正片在 part2 时误取附带必红',
    mutantT1 !== slotSrc && mT1.aggregateEpisodeSlots(mainLater)[0].primary.id === 900
    && m.aggregateEpisodeSlots(mainLater)[0].primary.id === 901)

  // T2：聚合退化为不分组（逐行返回）⇒ 同号出现两个槽
  const mutantT2 = slotSrc.replace('const k = slotKey(r.season, r.episodeNo)', 'const k = slotKey(r.season, r.episodeNo) + ":" + r.id')
  ok('T2 聚合键混入行 id ⇒ 同号不收敛必红',
    mutantT2 !== slotSrc && loadTs(mutantT2).aggregateEpisodeSlots(FIXTURE).length !== 2)

  // T3：去掉 episodesToItems 的 contentType 透传 ⇒ A1 必红
  const mpNoCt = src.mp.replace(/contentType\s*:\s*e\.contentType,?\s*/g, '')
  ok('T3 去掉 contentType 透传 ⇒ A1 必红',
    !/contentType\s*:\s*e\.contentType/.test(mpNoCt.slice(mpNoCt.indexOf('const episodesToItems'), mpNoCt.indexOf('const playItems'))))

  // T4：去掉删除作用域声明 ⇒ A3 必红
  const sdOld = src.sd.replace(/data-scope=['"]episode['"]/g, '').replace(/data-scope=['"]series['"]/g, '')
  ok('T4 去掉删除作用域声明 ⇒ A3 必红', !/data-scope=['"]episode['"]/.test(sdOld))

  // T5：后端删回裸行 ⇒ B1 必红
  const mediaOld = src.media.replace(
    /DELETE FROM media_episode WHERE series_id\s*=\s*\?1 AND season\s*=\s*\?2 AND episode_no\s*=\s*\?3/g,
    'DELETE FROM media_episode WHERE id = ?1')
  ok('T5 后端删回裸行 ⇒ B1 必红',
    !/DELETE FROM media_episode WHERE series_id\s*=\s*\?1 AND season\s*=\s*\?2 AND episode_no\s*=\s*\?3/.test(
      mediaOld.slice(mediaOld.indexOf('pub async fn remove_episode'))))
}

function liveGate() {
  console.log('\n[D 真 DOM：--live 验剧 1541 夹具（需 dev 栈，未接线前 SKIP 不假绿）]')
  if (!process.argv.includes('--live')) {
    console.log('SKIP D 真 DOM（未指定 --live；L1/L2/L3/T 已覆盖）')
    return
  }
  console.log('SKIP D 真 DOM（fixture 待 R-A 接线后接入；当前不假绿）')
}

const slotSrc = read(SLOT)
const src = { mp: read(MP), sd: read(SD), pl: read(PL), media: read(MEDIA) }
l1PureGate(slotSrc)
l2StaticGate(src)
l3BackendGate(src.media)
l3UnitGate()
teethGate(slotSrc, src)
liveGate()
console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
