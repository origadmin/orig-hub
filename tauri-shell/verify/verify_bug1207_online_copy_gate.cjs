#!/usr/bin/env node
'use strict'
/**
 * BUG-1207 第二轮验收：在线流不得进入本地副本门控（copy gate）。
 *
 * 根因：在线流字节来自插件远程 /play → /preview，没有本地 /stream 副本概念。
 * playableCopyAvailable 探测的是本地 /api/media/items/<id>/stream 的 proxy/part，
 * 对在线流是无关事实。旧实现把在线流也套上门控：probe 返回 false ⇒
 * copyUnavailable=true ⇒ haltMissingPlayableCopy() 的 removeAttribute('src')
 * ⇒ 空源与门控反复翻转（CDP 实测 4s 内 8643 次 src=''）⇒ 渲染进程卡死 / OOM。
 * 与 delivery:'local' 误标同源：远程字节不得进入本地副本门控。
 *
 * 判据：
 *   S1 copyGateActive 显式排除 onlineStream
 *   S2 在线流不因 copy gate 被停载：copyUnavailable/copyPending 依赖该门控
 *   S3 门控唯一裁定点仍在播放器（调用方只传事实，不预先裁掉在线流）
 *   T1 反向突变：去掉 !onlineStream，S1 必判红（有牙）
 *
 * Usage: node tauri-shell/verify/verify_bug1207_online_copy_gate.cjs
 * Exit 0=全绿; 2=失败
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..', '..')
const PLAYER = path.join(__dirname, '..', 'src', 'components', 'media', 'VideoPlayer.tsx')
const VIEWER = path.join(__dirname, '..', 'src', 'components', 'MediaViewer.tsx')
const checks = []
const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail })

const playerSrc = fs.readFileSync(PLAYER, 'utf8')
const viewerSrc = fs.readFileSync(VIEWER, 'utf8')

/* ── S1：copyGateActive 排除在线流 ────────────────────────────────── */
const gateLine = playerSrc.match(/const copyGateActive\s*=\s*([^\n]+)/)
add('S1 copyGateActive 显式排除 onlineStream',
  Boolean(gateLine) && /!onlineStream/.test(gateLine[1]) && /playableCopyAvailable\s*!==\s*undefined/.test(gateLine[1]),
  gateLine ? gateLine[1].trim() : '未找到 copyGateActive 定义')

/* ── S2：门控派生项全部基于 copyGateActive（无旁路） ───────────────── */
const derived = ['formatPending', 'copyUnavailable', 'copyPending']
  .map((n) => {
    // copyPending 跨两行（`formatPending ||\n (copyGateActive && ...)`），需匹配到分号。
    const m = playerSrc.match(new RegExp(`const ${n}\\s*=\\s*([\\s\\S]*?);`))
    return { n, line: m ? m[1].replace(/\s+/g, ' ').trim() : '' }
  })
add('S2 copyUnavailable/copyPending/formatPending 全部经 copyGateActive 派生',
  derived.every((d) => /copyGateActive/.test(d.line)),
  derived.map((d) => `${d.n}=${d.line.trim().slice(0, 40)}`).join(' | '))

/* ── S3：调用方仍只传事实（不在 MediaViewer 预先裁在线流） ─────────── */
const viewerPass = viewerSrc.match(/playableCopyAvailable=\{[\s\S]{0,180}?\}/)
add('S3 调用方传 streamReadiness.copyAvailable 事实，不在上层裁在线流',
  Boolean(viewerPass) && /streamReadiness\.copyAvailable/.test(viewerPass[0]),
  viewerPass ? 'fact passed to player' : '未找到传参')

/* ── T1：反向突变 ─────────────────────────────────────────────────── */
const mutant = playerSrc.replace(
  /const copyGateActive\s*=\s*!onlineStream\s*&&\s*playableCopyAvailable\s*!==\s*undefined/,
  'const copyGateActive = playableCopyAvailable !== undefined',
)
const mutantLine = mutant.match(/const copyGateActive\s*=\s*([^\n]+)/)
const teeth = Boolean(mutantLine) && !/!onlineStream/.test(mutantLine[1])
add('T1 去掉 !onlineStream 后 S1 判据必红（有牙）', teeth,
  teeth ? 'mutant S1=false' : 'mutant still true (no teeth)')

const fails = checks.filter((c) => !c.ok)
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.id}  ${c.detail}`)
console.log(`\n${checks.length - fails.length}/${checks.length} passed`)
process.exit(fails.length === 0 ? 0 : 2)
