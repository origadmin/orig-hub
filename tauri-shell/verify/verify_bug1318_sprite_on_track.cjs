#!/usr/bin/env node
'use strict'
/**
 * BUG-1318 判据：雪碧图按时间比铺到播放区间轨道 + 悬停放大当前帧 + 端点可见确认。
 *
 * 用户拍板 A（2026-12-09）：「绿条按照比率上面显示雪碧图，就和播放的进度条一样」+
 * 「悬停放大当前帧」。旧实现把「浏览帧」与「时间锚点」拆成两套坐标系：
 * 上面 16 列小格每格叠「插入终点」，下面轨道另画绿带 —— 单格 37px 看不清，
 * 点格只写文本框、端点无可见确认。
 *
 * 契约（方案 A）：
 *  - S1 帧铺在 episode-skip-track 内，按 sec/D 百分比定位，暴露 data-seconds 与 data-testid；
 *  - S2 移除格子网格 episode-skip-sprite-strip；
 *  - S3 绿带半透明覆盖在帧层之上，手柄保留且 left% 同源；
 *  - S4 悬停卡 createPortal 到 body，暴露 episode-skip-hover-card，含放大帧与时码；
 *  - S5 悬停卡位置按 innerWidth/innerHeight 双向钳制（多视口可见）；
 *  - S6 点帧（悬停卡的起/终按钮）写同一份 segments，不新增状态；
 *  - S7 轨道上起/终点有可见端点标记（episode-skip-endpoint-*），点帧后能肉眼确认。
 *
 * Run: node tauri-shell/verify/verify_bug1318_sprite_on_track.cjs --static-only
 *      node tauri-shell/verify/verify_bug1318_sprite_on_track.cjs --self-test
 *      node tauri-shell/verify/verify_bug1318_sprite_on_track.cjs --teeth
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'tauri-shell/src/components/media/SkipSegmentEditor.tsx')

let pass = 0; let fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) } }
const read = () => fs.readFileSync(SRC, 'utf8')

/** 静态契约：源码锚。返回 bool，便于反向变异逐条验牙。 */
function contract(src) {
  const frameInTrack =
    /data-testid=\{`episode-skip-track-frame-\$\{i\}`\}/.test(src) &&
    /data-seconds=\{sec\}/.test(src) &&
    /left: `\$\{\(sec \/ D\) \* 100\}%`/.test(src) &&
    /width: `\$\{\(sprite\.interval \/ D\) \* 100\}%`/.test(src)
  const noGrid = !/(data-testid="episode-skip-sprite-strip"|data-testid=\{`episode-skip-sprite-strip`\})/.test(src)
  const bandOverFrames =
    /data-testid="episode-skip-track-sprite"/.test(src) &&
    /bg-accent\/35/.test(src) &&
    /data-testid=\{`episode-play-band-\$\{i\}`\}/.test(src)
  const hoverPortal =
    /import \{ createPortal \} from 'react-dom'/.test(src) &&
    /createPortal\(/.test(src) &&
    /data-testid="episode-skip-hover-card"/.test(src) &&
    /spriteTileBackground\(mediaItemSpriteJpgUrl\(itemId\), sprite\.cols, hoverIdx\)/.test(src)
  const viewportClamp =
    /Math\.min\(Math\.max\([\s\S]{0,120}?window\.innerWidth/.test(src) &&
    /Math\.min\(Math\.max\([\s\S]{0,120}?window\.innerHeight/.test(src)
  const sameSource =
    /fillFromFrame\('start', hoverIdx\)/.test(src) &&
    /fillFromFrame\('end', hoverIdx\)/.test(src)
  const endpointMarks =
    /data-testid=\{`episode-skip-endpoint-\$\{edge\}-\$\{i\}`\}/.test(src) &&
    /\['start', 'end'\] as const/.test(src) &&
    /edge === 'start' \? '起' : '终'/.test(src)
  return {
    frameInTrack, noGrid, bandOverFrames, hoverPortal,
    viewportClamp, sameSource, endpointMarks,
    all: frameInTrack && noGrid && bandOverFrames && hoverPortal &&
      viewportClamp && sameSource && endpointMarks,
  }
}

function staticGate() {
  const c = contract(read())
  ok('S1 帧按 sec/D 铺在轨道内', c.frameInTrack)
  ok('S2 格子网格已移除', c.noGrid)
  ok('S3 绿带半透明覆盖帧层且手柄同源', c.bandOverFrames)
  ok('S4 悬停卡 portal 到 body 且放大当前帧', c.hoverPortal)
  ok('S5 悬停卡按 innerWidth/innerHeight 双向钳制', c.viewportClamp)
  ok('S6 点帧写同一份 segments', c.sameSource)
  ok('S7 起/终点有可见端点标记', c.endpointMarks)
}

/** 反向变异：装回旧实现/去掉任一契约，必须判红。 */
function teeth() {
  const base = read()
  const mut = (from, to) => {
    if (!base.includes(from)) return null
    return base.replace(from, to)
  }
  const cases = [
    ['T1 恢复 16 列格子网格', mut('data-testid={`episode-skip-track-frame-${i}`}', 'data-testid={`episode-skip-sprite-strip`}'), 'noGrid'],
    ['T2 帧按索引均分而非 sec/D', mut('left: `${(sec / D) * 100}%`', 'left: `${(i / sprite.count) * 100}%`'), 'frameInTrack'],
    ['T3 去掉 createPortal', mut("import { createPortal } from 'react-dom'", "import { useState } from 'react'"), 'hoverPortal'],
    ['T4 去掉视口钳制', mut('Math.min(Math.max(hoverX + 12, 8), window.innerWidth - 208)', 'hoverX + 12'), 'viewportClamp'],
    ['T5 点帧不写 segments', mut("fillFromFrame('start', hoverIdx)", "console.log(hoverIdx)"), 'sameSource'],
    ['T6 去掉端点标记', mut('data-testid={`episode-skip-endpoint-${edge}-${i}`}', 'data-testid={`episode-skip-old-${edge}-${i}`}'), 'endpointMarks'],
  ]
  for (const [name, src, key] of cases) {
    if (src == null) { ok(name + ' (变异锚存在)', false, 'anchor missing'); continue }
    ok(name, !contract(src)[key], '装回旧实现后 ' + key + ' 仍为绿')
  }
}

/** 判据自身验牙：未变异源码必须全绿，防止契约恒 false 的假红。 */
function selfTest() {
  const c = contract(read())
  ok('ST1 未变异源码七项全绿', c.all, JSON.stringify(c))
}

async function main() {
  if (process.argv.includes('--self-test')) selfTest()
  else if (process.argv.includes('--teeth')) teeth()
  else staticGate()
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exitCode = fail ? 1 : 0
}
void main().catch((e) => { console.error(e); process.exitCode = 1 })
