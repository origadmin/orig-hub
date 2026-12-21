#!/usr/bin/env node
'use strict'
/**
 * BUG-1394 判据：删集 / 播放 E3X2 / 删剧误删全局 三条链的对象层级身份。
 *
 * 根因：内容 item / 槽位 episode 行（含 part） / 剧集 series 三层身份与动作作用域
 * 没有单一真源，UI 按钮、播放序列、删除链各自直接消费裸 episode 行。
 *
 * A 静态门（当前实现必红，证红基线）：
 *  A1 episodesToItems 透传 contentType（否则 playableEpisodes 按 ?? main 兜底，PT 进播放）
 *  A2 同号多 part 聚合真源存在且被 mainEps/detail 消费（E3 不出现两次）
 *  A3 删除作用域声明（episode-remove=episode / series-delete=series）+ 确认框回显目标
 * T 反向：把修好的实现改回旧形态，对应断言必红。
 * L 真 DOM（--live）：剧 1541 夹具 E3 聚合唯一、播放序列不含 pt、确认框回显层级。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const MP = path.join(ROOT, 'src/components/MediaLibraryPanel.tsx')
const SD = path.join(ROOT, 'src/components/media/SeriesDetail.tsx')
const PL = path.join(ROOT, 'src/domains/media/playlist.ts')
const DOMAIN_DIR = path.join(ROOT, 'src/domains/media')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function read(p) { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '' }

function checks(src) {
  const mp = src.mp, sd = src.sd, pl = src.pl, domain = src.domain
  // A1: episodesToItems 的映射块内必须出现 contentType 透传
  const eti = mp.slice(mp.indexOf('const episodesToItems'), mp.indexOf('const playItems'))
  const A1 = /contentType\s*:\s*e\.contentType/.test(eti)
  // A2: 存在聚合真源（任意 media domain 文件导出 aggregateEpisodeSlots 之类），且 SeriesDetail 消费
  const A2 = /export function aggregateEpisodeSlots/.test(domain)
    && /aggregateEpisodeSlots/.test(sd)
  // A3: 两个删除动作各自声明作用域，确认框回显目标
  const A3 = /data-scope=['"]episode['"]/.test(sd)
    && /data-scope=['"]series['"]/.test(sd)
    && /confirmDeleteTarget/.test(mp)
  // 接线：播放序列仍走 playableEpisodes(episodesToItems)
  const W1 = /playableEpisodes\(episodesToItems\(/.test(mp)
    && /isMainPlaylistItem/.test(pl)
  return { A1, A2, A3, W1 }
}

function staticGate() {
  console.log('\n[A 静态门：三层身份真源（当前实现必红 = 证红基线）]')
  const src = {
    mp: read(MP), sd: read(SD), pl: read(PL),
    domain: fs.readdirSync(DOMAIN_DIR).map((f) => read(path.join(DOMAIN_DIR, f))).join('\n'),
  }
  const c = checks(src)
  ok('A1 episodesToItems 透传 contentType（PT 才能被 playableEpisodes 过滤）', c.A1)
  ok('A2 同号多 part 聚合真源存在且被 SeriesDetail 消费（E3 不重复）', c.A2)
  ok('A3 删除动作声明作用域 + 确认框回显目标（防误删整剧）', c.A3)
  ok('W1 播放序列仍走 playableEpisodes(episodesToItems) 唯一接线', c.W1)
  return { src, c }
}

function teethGate(src) {
  console.log('\n[T 反向变异：修好后装回旧形态必红]')
  // 这些变异针对「修复后」的代码；当前实现已红，此处只校验变异逻辑本身有效。
  const etiOld = src.mp.replace(/contentType\s*:\s*e\.contentType,?\s*/g, '')
  ok('T1 去掉 contentType 透传 ⇒ A1 必红',
    etiOld === src.mp || !/contentType\s*:\s*e\.contentType/.test(
      etiOld.slice(etiOld.indexOf('const episodesToItems'), etiOld.indexOf('const playItems'))))

  const sdOld = src.sd.replace(/data-scope=['"]episode['"]/g, '').replace(/data-scope=['"]series['"]/g, '')
  ok('T2 去掉删除作用域声明 ⇒ A3 必红',
    sdOld === src.sd || !/data-scope=['"]episode['"]/.test(sdOld))

  const domainOld = src.domain.replace(/export function aggregateEpisodeSlots/g, 'function aggregateEpisodeSlotsOld')
  ok('T3 去掉聚合真源导出 ⇒ A2 必红',
    domainOld === src.domain || !/export function aggregateEpisodeSlots/.test(domainOld))
}

function liveGate() {
  console.log('\n[L 真 DOM：--live 时验剧 1541 夹具（需 dev 栈，本轮先 SKIP 不假绿）]')
  if (!process.argv.includes('--live')) {
    console.log('SKIP L1 真 DOM（未指定 --live；静态 A/T 已覆盖证红基线）')
    return
  }
  console.log('SKIP L1 真 DOM（fixture 待 R-A 拍板后接线；当前不假绿）')
}

const { src } = staticGate()
teethGate(src)
liveGate()
console.log(`\nTOTAL ${pass} pass / ${fail} fail  (证红基线期望 fail>0)`)
process.exit(fail === 0 ? 0 : 1)
