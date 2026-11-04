/**
 * BUG-817 验收：合并连播（timeline）模式下，时间显示分子必须与分母 `timeline.total`
 * （可播轴，跳过已压缩）同分母。
 *
 * 直接编译 `src/lib/playerTime.ts`（真实源码）后 require，验证：
 *   A. 旧口径（contentOffset + v.currentTime）在带跳过区间的集末尾会越过 total（复现 bug）；
 *   B. 新口径（displayCurrentSeconds，可播轴）在整段 [0,dur] 上恒 ≤ total，且末尾恰 = total。
 *
 * 不依赖 dev 栈 / WebView2，纯逻辑核验。
 */
const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const root = path.resolve(__dirname, '..')
const src = path.join(root, 'src', 'lib', 'playerTime.ts')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-'))
const out = path.join(tmp, 'playerTime.js')

// 编译真实源码（单文件、无外部依赖）
execSync(
  `npx tsc "${src}" --module commonjs --target es2019 --skipLibCheck --outDir "${tmp}"`,
  { cwd: root, stdio: 'pipe' },
)
const { displayCurrentSeconds, playedAxisElapsed } = require(out)

let failures = 0
function check(name, cond, detail) {
  if (cond) {
    console.log(`  PASS  ${name}`)
  } else {
    failures++
    console.log(`  FAIL  ${name}  ${detail ?? ''}`)
  }
}

// ---- 构造一个带片尾跳过区间的剧集链（仿 BUG-817 截图：末集 37:22，跳过尾部）----
const dur1 = 600 // 10:00，无跳过
const dur2 = 800 // 13:20，无跳过
const dur3 = 2242 // 37:22，片尾跳过 [2100,2242]（末 142s）
const skip3 = [{ start: 2100, end: 2242 }]
// computePlayedSegments 等价输出（末集可播区间）
const played3 = [{ start: 0, end: 2100 }]
const len1 = dur1
const len2 = dur2
const len3 = 2100
const total = len1 + len2 + len3 // 3500
const segStart3 = len1 + len2 // 1400
const timeScale = 1
const anchor = 0

console.log('A. 复现旧口径溢出（带跳过区间的集末尾）：')
{
  const oldShown = (curSegStart, vCurrentTime) =>
    curSegStart /* 旧 offset = curSeg.start - skipStart = 1400 */ + anchor + vCurrentTime * timeScale
  const atEndOld = oldShown(segStart3, dur3) // 1400 + 2242 = 3642
  check('旧口径末集末尾 3642 > total 3500（复现 40:36/37:22 类溢出）', atEndOld > total,
    `old=${atEndOld} total=${total}`)
}

console.log('B. 新口径（真实 displayCurrentSeconds）全程 ≤ total，末尾恰 = total：')
{
  const newShown = (vCurrentTime) =>
    displayCurrentSeconds({
      currentTime: vCurrentTime,
      timeScale,
      base: segStart3, // timeline.offset = curSeg.start（已修）
      anchor,
      played: played3,
      usePlayedAxis: true,
    })
  let maxShown = 0
  for (let t = 0; t <= dur3; t += 1) {
    const s = newShown(t)
    if (s > maxShown) maxShown = s
    if (s > total) {
      check(`全程 ≤ total（t=${t}s 时 s=${s.toFixed(1)} > ${total}）`, false)
      break
    }
  }
  check('整段 [0,dur] 分子恒 ≤ total', maxShown <= total, `maxShown=${maxShown} total=${total}`)
  check('末尾恰 = total（无溢出）', Math.abs(newShown(dur3) - total) < 1e-6,
    `end=${newShown(dur3)} total=${total}`)
  check('起播位置 = curSeg.start（片头跳过不计入已播）', Math.abs(newShown(0) - segStart3) < 1e-6,
    `start=${newShown(0)} segStart=${segStart3}`)
}

console.log('C. 非 timeline 模式（usePlayedAxis=false）保持旧口径（源内容轴）：')
{
  const s = displayCurrentSeconds({
    currentTime: 100,
    timeScale,
    base: anchor,
    anchor,
    played: played3,
    usePlayedAxis: false,
  })
  check('非 timeline：base + currentTime*timeScale', Math.abs(s - (anchor + 100 * timeScale)) < 1e-6,
    `s=${s}`)
}

console.log('D. playedAxisElapsed 单测：')
{
  check('落在可播段内累计正确', playedAxisElapsed([{ start: 10, end: 100 }], 50) === 40)
  check('跳过区间内不计入（gap 前累计）',
    playedAxisElapsed([{ start: 10, end: 100 }, { start: 200, end: 300 }], 250) === 90 + 50)
  check('内容秒 ≤ 段起点返回 0', playedAxisElapsed([{ start: 10, end: 100 }], 5) === 0)
  check('空区间返回 0', playedAxisElapsed([], 50) === 0)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
