/* BUG-1299 播放时间分母跨集残留：切源必须复位真源 ref（静态 + 反向证伪）。 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const src = fs.readFileSync(path.join(ROOT, 'src/components/media/VideoPlayer.tsx'), 'utf8')
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

const hasReset = (s) =>
  /contentDurationRef\.current = duration \?\? null/.test(s) &&
  /contentOffsetRef\.current = 0/.test(s) &&
  /\}, \[src, duration\]\)/.test(s)

check('S1 切源复位时长真源与锚点', hasReset(src))
check('S2 播放器仍跨集存活（不按 item 重挂载）',
  /key=\{`viewer-player:\$\{replayNonce\}`\}/.test(
    fs.readFileSync(path.join(ROOT, 'src/components/MediaViewer.tsx'), 'utf8')))
check('S3 探针仍只在真源为空时写入',
  /probe\?\.duration != null && contentDurationRef\.current == null/.test(src))
const legacy = src.replace(
  /  useEffect\(\(\) => \{\n    contentDurationRef\.current = duration \?\? null\n    contentOffsetRef\.current = 0\n  \}, \[src, duration\]\)/,
  '')
check('T1 牙齿：删掉切源复位 ⇒ S1 必红', !hasReset(legacy))

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0
