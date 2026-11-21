'use strict'

/**
 * verify_bug1122_frame_single_source.cjs — 封面抽帧单一真源验收（含反向证伪）。
 *
 * 判据：卡片墙 / 内容卡 / 剧集详情的每一处 requestVideoPoster 都必须消费
 * `seriesFramePlan()` 给出的 key/src/seekTo/maxW，不得自拼端点或写死 1s。
 * `--teeth` 把任一消费点装回旧写法，断言必须判红（exit 1）。
 *
 * 本脚本离线可跑，不依赖 dev/release 栈；真渲染判据沿用
 * `verify_series_frame_poster.cjs` 的 CDP 段。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const S = path.join(ROOT, 'tauri-shell', 'src')
const CONSUMERS = [
  'components/media/SeriesCard.tsx',
  'components/media/MediaCard.tsx',
  'components/media/SeriesDetail.tsx',
]
const LIB = 'lib/seriesFrame.ts'

let failed = 0
function check(name, ok, detail) {
  if (!ok) failed += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
}

/** 每个 requestVideoPoster 调用是否都消费 plan 的四个字段。 */
function usesPlan(src) {
  const calls = [...src.matchAll(/requestVideoPoster\(([\s\S]{0,200}?)\)/g)].map((m) => m[1])
  if (calls.length === 0) return false
  return calls.every((c) =>
    /\b(?:plan|framePlan)\.key\b/.test(c) &&
    /\b(?:plan|framePlan)\.src\b/.test(c) &&
    /\b(?:plan|framePlan)\.seekTo\b/.test(c) &&
    /\b(?:plan|framePlan)\.maxW\b/.test(c))
}

const read = (rel) => fs.readFileSync(path.join(S, rel), 'utf8')
const base = Object.fromEntries(CONSUMERS.map((f) => [f, read(f)]))
const lib = read(LIB)

console.log('BUG-1122 单一真源验收')
for (const f of CONSUMERS) {
  check(`${f} 全部抽帧消费 seriesFramePlan`, usesPlan(base[f]),
    `${[...base[f].matchAll(/requestVideoPoster\(/g)].length} calls`)
}
check('seriesFramePlan 用 /stream（不是 /raw）',
  /src:\s*mediaItemStreamUrl\(itemId\)/.test(lib) && !/src:\s*mediaItemUrl\(/.test(lib))
check('seriesFramePlan 用 seriesFrameSeek + seriesFrameKey',
  /seekTo:\s*seriesFrameSeek\(durationSec\)/.test(lib) && /key:\s*seriesFrameKey\(itemId\)/.test(lib))
check('消费点无自造 v-<id> 视频抽帧 key',
  !CONSUMERS.some((f) => /`v-\$\{[^}]*\}`/.test(base[f])))

if (process.argv.includes('--teeth')) {
  console.log('反向证伪（每个变异都必须判红）')
  for (const f of ['components/media/SeriesCard.tsx', 'components/media/MediaCard.tsx']) {
    const mutated = base[f].replace(
      /requestVideoPoster\(plan\.key, plan\.src, plan\.seekTo, plan\.maxW\)/,
      "requestVideoPoster(`v-${plan.key}`, mediaItemUrl(plan.key), 1, 480)",
    )
    check(`牙齿：${f} 装回 /raw + 1s 必判红`, mutated !== base[f] && !usesPlan(mutated))
  }
  const libMutated = lib.replace('src: mediaItemStreamUrl(itemId),', 'src: mediaItemUrl(itemId),')
  check('牙齿：plan 装回 /raw 必判红',
    libMutated !== lib && !(/src:\s*mediaItemStreamUrl\(itemId\)/.test(libMutated)))
}

if (failed > 0) {
  console.error(`FAIL ${failed} check(s)`)
  process.exit(1)
}
console.log(`PASS all (${failed} failed)`)
