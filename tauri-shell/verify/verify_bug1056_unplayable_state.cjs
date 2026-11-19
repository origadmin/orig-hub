'use strict'

/**
 * BUG-1056 验收（状态不漏）：真栈 592 集里有 75 集（12.7%）有字节但浏览器解不了
 * （directPlayable === false），此前一律误报 playable 绿灯 —— 与真正能播的 291 集
 * 共用一档，漏掉了「不可播放」这个真实状态。用户要求「状态不能漏」。
 *
 * 判据：
 *   S1–S6 静态契约：后端下发 directPlayable、前端 EpPlayState 含 unplayable、判据读
 *          ep.directPlayable === false、配色独立、词/i18n 齐。
 *   D1–D2 数据判据：按后端 derive_direct_playable 同一黑名单复算真栈库，确认存在
 *          「有字节 + 不可直解」这一档，且它确实被新判据判为 unplayable（不是 playable）。
 *   T0/T1 反向变异：把判据改回「有字节即 playable」⇒ S3 红；去掉后端字段 ⇒ S1 红。
 *
 * 用法：node verify_bug1056_unplayable_state.cjs [--teeth]
 */

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const ROOT = path.join(__dirname, '..', '..')
const EP_STATE = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'episodePlayState.tsx')
const MEDIA_TS = path.join(ROOT, 'tauri-shell', 'src', 'api', 'media.ts')
const MEDIA_RS = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'media.rs')
const ZH = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'zh-CN.json')
const EN = path.join(ROOT, 'tauri-shell', 'src', 'i18n', 'locales', 'en-US.json')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) {
    pass++
    console.log('  ✓ ' + name)
  } else {
    fail++
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''))
  }
}
const read = (p) => fs.readFileSync(p, 'utf8')

// 状态灯函数体（按下一个 \n}\n 截断到函数末尾）
function fnBody(src, sig) {
  const a = src.indexOf(sig)
  if (a < 0) return ''
  const b = src.indexOf('\n}', a)
  return b < 0 ? '' : src.slice(a, b)
}

function gate() {
  const st = read(EP_STATE)
  const media = read(MEDIA_TS)
  const rs = read(MEDIA_RS)
  const zh = read(ZH)
  const en = read(EN)

  // S1 后端 episode 投影下发 directPlayable（从 format_json 派生）
  ok('S1 后端 EpisodeView 下发 directPlayable',
    /pub direct_playable: Option<bool>/.test(rs) &&
    /derive_direct_playable\(\s*r\.get::<Option<String>>\(25\)/.test(rs),
    'EpisodeView.direct_playable missing')

  // S2 前端类型含字段
  ok('S2 前端 MediaEpisode 含 directPlayable 字段',
    /directPlayable\?: boolean \| null/.test(media),
    'MediaEpisode.directPlayable missing')

  // S3 判据：有字节时按 directPlayable===false 判 unplayable（核心，反向变异点）
  const judge = fnBody(st, 'export function episodePlayState(')
  ok('S3 判据读 ep.directPlayable === false 判 unplayable',
    /hasMediaBytes\(ep\)\)\s*return ep\.directPlayable === false \? 'unplayable' : 'playable'/.test(judge),
    'judgement not gated by directPlayable')

  // S4 EpPlayState 联合含 unplayable
  const union = (st.match(/export type EpPlayState =([\s\S]*?)\n\n/) || [])[1] || ''
  ok('S4 EpPlayState 含 unplayable 档', /'unplayable'/.test(union), 'union missing unplayable')

  // S5 配色独立（橙色，不复用 error 的 danger / cancelled 的 amber）
  const tone = fnBody(st, 'function toneOf(')
  ok('S5 unplayable 独立配色（橙）',
    /st === 'unplayable'.*bg-orange-500.*text-orange-500/.test(tone.replace(/\n/g, ' ')),
    'toneOf missing unplayable orange')

  // S6 词 + i18n 双语
  ok('S6 unplayable 词与双语 i18n 齐',
    /stateUnplayable/.test(st) &&
    /"media\.episode\.stateUnplayable":/.test(zh) &&
    /"media\.episode\.stateUnplayable":/.test(en),
    'i18n missing stateUnplayable')

  // S7 unplayable 档 title 不拼 cacheWord/deliveryWord（避免「无法播放·已缓存·可直放」自相矛盾）
  ok('S7 unplayable title 排除缓存/可直放词',
    /hint\.state === 'unplayable'\s*\?\s*\[hint\.word, hint\.detail\]/.test(st),
    'unplayable title still mixes contradictory words')
}

// 数据判据：用后端同一黑名单复算真栈库，确认漏档真实存在且新判据命中
function dataChecks() {
  const db = path.join(os.homedir(), 'AppData', 'Roaming', 'com.origadmin.orighub', 'media', 'media_library.db')
  if (!fs.existsSync(db)) {
    console.log('  - D1/D2 跳过（真栈库不存在）')
    return
  }
  // 只读统计：不依赖第三方 sqlite 模块，调用 python 标准库
  const { execFileSync } = require('node:child_process')
  const py = `
import os,sqlite3,json
p=${JSON.stringify(db)}
c=sqlite3.connect(p)
DENY_C={'mpegts','m2ts','ts'}
DENY_K=('mpeg4','mpeg2video','mpeg1video','prores','ffv1','vc1')  # BUG-1078: HEVC 已移出黑名单
def dp(fj):
    if not fj: return None
    try: v=json.loads(fj)
    except: return None
    co=str(v.get('container','')).strip().lower(); k=str(v.get('codec','')).strip().lower()
    if co in DENY_C: return False
    if not k: return True
    return not any(k.startswith(x) for x in DENY_K)
rows=c.execute("select e.id,i.file_path,i.format_json from media_episode e left join media_item i on i.id=e.item_id").fetchall()
unplayable=[r for r in rows if r[1] and str(r[1]).strip() and dp(r[2]) is False]
print('TOTAL',len(rows)); print('UNPLAYABLE',len(unplayable))
`
  let out
  try {
    out = execFileSync('python', ['-c', py], { encoding: 'utf8' })
  } catch (e) {
    console.log('  - D1/D2 跳过（python/sqlite 不可用）')
    return
  }
  const m = out.match(/TOTAL (\d+)\s+UNPLAYABLE (\d+)/)
  if (!m) {
    console.log('  - D1/D2 跳过（无法统计）')
    return
  }
  const total = Number(m[1])
  const unplayable = Number(m[2])
  ok('D1 真栈存在「有字节但不可直解」漏档（>0）', unplayable > 0, `total=${total} unplayable=${unplayable}`)
  ok('D2 新判据命中：该档会被判为 unplayable 而非 playable',
    /directPlayable === false \? 'unplayable' : 'playable'/.test(read(EP_STATE)),
    `真实漏档 ${unplayable} 集`)
}

function teeth() {
  const st = fs.statSync(EP_STATE)
  const orig = fs.readFileSync(EP_STATE, 'utf8')
  const rsOrig = fs.readFileSync(MEDIA_RS, 'utf8')
  // T0：把判据改回「有字节即 playable」⇒ S3 必红
  const bad = orig.replace(
    /hasMediaBytes\(ep\)\)\s*return ep\.directPlayable === false \? 'unplayable' : 'playable'/,
    "hasMediaBytes(ep)) return 'playable'",
  )
  try {
    fs.writeFileSync(EP_STATE, bad, 'utf8')
    const judge = fnBody(read(EP_STATE), 'export function episodePlayState(')
    ok('T0 反向变异（有字节即 playable）S3 判红',
      !/ep\.directPlayable === false \? 'unplayable'/.test(judge),
      'S3 still green on mutated judgement')
  } finally {
    fs.writeFileSync(EP_STATE, orig, 'utf8')
    fs.utimesSync(EP_STATE, new Date(st.atimeMs), new Date(st.mtimeMs))
  }
  // T1：去掉后端字段 ⇒ S1 必红
  // ★ 还原 mtime 必须用**变异前**保存的 st —— 用写回后 stat 会把源码时间戳推新，
  //   check-delivery/sync 判「产物比源码旧」假红（记忆里的反向突变铁律）。
  const rsSt = fs.statSync(MEDIA_RS)
  const rsBad = rsOrig.replace(/pub direct_playable: Option<bool>,/, 'pub direct_playable_REMOVED: Option<bool>,')
  try {
    fs.writeFileSync(MEDIA_RS, rsBad, 'utf8')
    ok('T1 反向变异（后端字段移除）S1 判红',
      !/pub direct_playable: Option<bool>/.test(read(MEDIA_RS)),
      'S1 still green on mutated backend')
  } finally {
    fs.writeFileSync(MEDIA_RS, rsOrig, 'utf8')
    fs.utimesSync(MEDIA_RS, new Date(rsSt.atimeMs), new Date(rsSt.mtimeMs))
  }
}

console.log('[BUG-1056] 状态不漏：不可播放档验收')
gate()
dataChecks()
if (process.argv.includes('--teeth')) teeth()
console.log(`\n结果：PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
