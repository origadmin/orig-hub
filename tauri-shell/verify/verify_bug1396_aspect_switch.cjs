#!/usr/bin/env node
'use strict'
/**
 * BUG-1396 判据：竖屏→横屏顺序播放，横屏盒子必须按新源比例重算并填满容器。
 *
 * 根因：videoBox 的重算 effect 只依赖 [videoAspect]，而 videoAspect 靠
 *       onLoadedMetadata 更新。A/B 双槽预载时下一集（横屏）在 idle 槽阶段
 *       metadata 已加载，切 active 后 loadedmetadata 事件不再触发 ⇒
 *       videoAspect 停留在上一集竖屏值 ⇒ videoBox 沿用竖屏窄盒 ⇒ 横屏缩小化。
 *
 * 修法（单一真源）：换源即复位 aspect 并让盒子 effect 依赖 activeSrc/activeSlot，
 *       compute 从当前活动 <video> 元素直读 videoWidth/videoHeight。
 *
 * 静态：
 *   S1 videoBox effect 依赖包含 activeSrc（不能只 [videoAspect]）
 *   S2 compute 内同步 setVideoAspect(vw/vh)（比例与盒子同源，覆盖热接管路径）
 *   S3 compute 从 videoRef.current 直读 videoWidth/videoHeight（非陈旧 state）
 *   S4 盒子仍按 min(容器/画面) 缩放（BUG-733 不回退）
 *   牙齿：
 *   T1 把 effect 依赖改回 [videoAspect] 必红
 *   T2 删掉 compute 内的 setVideoAspect(vw/vh) 必红
 *
 * 用法：node verify_bug1396_aspect_switch.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FILE = path.join(REPO, 'tauri-shell/src/components/media/VideoPlayer.tsx')
const src = fs.readFileSync(FILE, 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

// 抓取 videoBox 的 effect 块（依赖数组）
const boxEffect = (c) => {
  const i = c.indexOf('const compute = () => {')
  if (i < 0) return ''
  // 从 compute 起找到 }); 依赖数组
  const tail = c.slice(i, i + 1400)
  const m = tail.match(/\},\s*\[([^\]]*)\]\s*\)/)
  return m ? m[0] : ''
}
const deps = (c) => {
  const b = boxEffect(c)
  const m = b.match(/\[([^\]]*)\]/)
  return m ? m[1] : ''
}

const s1 = (c) => {
  const d = deps(c)
  return /activeSrc/.test(d) && /videoAspect/.test(d)
}
const computeBody = (c) => {
  const i = c.indexOf('const compute = () => {')
  const tail = c.slice(i, i + 900)
  const open = tail.indexOf('{')
  let d = 0
  for (let j = open; j < tail.length; j += 1) {
    if (tail[j] === '{') d += 1
    else if (tail[j] === '}') { d -= 1; if (d === 0) return tail.slice(0, j + 1) }
  }
  return tail
}
const s2 = (c) => /setVideoAspect\(\s*vw\s*\/\s*vh\s*\)/.test(computeBody(c))
const s3 = (c) => {
  const b = computeBody(c)
  return /v\?\.videoWidth/.test(b) && /v\?\.videoHeight/.test(b)
}
const s4 = (c) => /Math\.min\(cw \/ vw, ch \/ vh\)/.test(c)

check('S1 videoBox effect 依赖含 activeSrc + videoAspect', s1(code), deps(code))
check('S2 compute 内同步 videoAspect（比例与盒子同源）', s2(code))
check('S3 compute 直读活动 video 的 videoWidth/videoHeight', s3(code))
check('S4 盒子按 min(容器/画面) 缩放（BUG-733 不回退）', s4(code))

if (process.argv.includes('--teeth')) {
  console.log('--- 反向变异牙齿 ---')
  const t1 = code.replace(/\},\s*\[activeSrc, videoAspect\]\)/, '}, [videoAspect])')
  check('T1 依赖改回 [videoAspect] 必红', !s1(t1) && s1(code))
  const t2 = code.replace(/setVideoAspect\(\s*vw\s*\/\s*vh\s*\)/, '')
  check('T2 删掉 compute 内 setVideoAspect 必红', !s2(t2) && s2(code))
  const t3 = code.replace(/Math\.min\(cw \/ vw, ch \/ vh\)/, 'Math.max(cw / vw, ch / vh)')
  check('T3 缩放改 Math.max 必红', !s4(t3) && s4(code))
}

console.log(`RESULT ${pass} passed / ${fail} failed`)
process.exit(fail ? 1 : 0)
