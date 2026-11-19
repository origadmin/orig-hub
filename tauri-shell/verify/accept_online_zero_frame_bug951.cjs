'use strict'

/**
 * BUG-951 acceptance: a TG online stream that has not produced its first frame
 * is NOT a codec verdict. The media library plays HEVC straight off `/raw`
 * (measured 0.63s / 0.92s first frame, no ffmpeg transcode -- see
 * `verify/verify_bug_224_decode_verdict.cjs`), so "TG has no compat stream" was
 * never the defect. The defect was: remote byte-waiting / late moov was counted
 * against the LOCAL 12s zero-frame budget, mapped to a HEVC-naming string, and
 * then halted.
 *
 * Criteria source of truth: docs/design/specs/feature-playback.md §4 / §6 / §7.
 *
 * Run:      node verify/accept_online_zero_frame_bug951.cjs
 * Falsify:  node verify/accept_online_zero_frame_bug951.cjs --teeth   (expect exit 1)
 *
 * `--teeth` rebuilds `decodeHealth.ts` from a source copy with the three
 * BUG-951 patches removed (no awaiting-bytes guard, local 12s budget for every
 * delivery form, single HEVC-naming i18n key), and evaluates the static wiring
 * checks against copies with the product-side patches stripped. If that still
 * passes, the criteria have no teeth.
 */

const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'lib', 'decodeHealth.ts')
const TEETH = process.argv.includes('--teeth')

const rel = (p) => path.join(REPO, p)
const read = (p) => fs.readFileSync(rel(p), 'utf8')

/** 反变异锚点：装回旧实现的每一处替换都必须命中，否则脚本已与源码脱节。 */
function stripAnchors(src, anchors, label) {
  let out = src
  const missing = []
  for (const a of anchors) {
    if (!out.includes(a)) missing.push(a.slice(0, 60))
    else out = out.replace(a, '')
  }
  if (missing.length) {
    throw new Error(`teeth 反变异锚点缺失 @ ${label}: ${missing.join(' | ')}（源码形状变了，脚本必须同步更新）`)
  }
  return out
}

/** [旧实现锚点, 装回的旧代码]：装回后仍是一份可编译、可执行的真模块。 */
const LEGACY_DECODE_PATCHES = [
  [
    "  if (onlineStream && !hasBufferedBytes) return { unsupported: false, reason: 'awaiting-bytes' }",
    '  // [teeth] legacy: byte-waiting was counted as zero-frame time',
  ],
  [
    '  const budgetMs = input.budgetMs ?? (onlineStream ? NO_FRAME_ONLINE_MS : NO_FRAME_MS)',
    '  const budgetMs = input.budgetMs ?? NO_FRAME_MS',
  ],
  [
    "    if (onlineStream && reason === 'budget-exhausted') return 'tg.decodeOnlineStalled'",
    "    // [teeth] legacy: one HEVC-naming key for every unsupported verdict",
  ],
]

function applyPatches(src, patches, label) {
  let out = src
  const missing = []
  for (const [from, to] of patches) {
    if (!out.includes(from)) missing.push(from.slice(0, 60))
    else out = out.replace(from, to)
  }
  if (missing.length) {
    throw new Error(`teeth 反变异锚点缺失 @ ${label}: ${missing.join(' | ')}（源码形状变了，脚本必须同步更新）`)
  }
  return out
}

function loadModule() {
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug951-')),
    'decodeHealth.cjs',
  )
  if (!TEETH) {
    esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  } else {
    // 旧实现 = 所有投递形态共用本地 12s 预算、无 awaiting-bytes、单一文案。
    const src = applyPatches(read('src/lib/decodeHealth.ts'), LEGACY_DECODE_PATCHES, 'decodeHealth.ts')
    esbuild.buildSync({
      stdin: {
        contents: src,
        resolveDir: path.dirname(SRC),
        sourcefile: 'decodeHealth.ts',
        loader: 'ts',
      },
      bundle: true, format: 'cjs', platform: 'node', outfile: out,
    })
  }
  return require(out)
}

/** 产品侧静态接线：teeth 时从内存副本里剥掉 BUG-951 的补丁。 */
const LEGACY_STRIP = {
  'src/types.ts': ["  delivery?: 'local' | 'online'", '  fallbackDelivery?: \'local\' | \'online\''],
  'src/components/TgPanel.tsx': ["          delivery: (local ? 'local' : 'online') as 'local' | 'online',", "          fallbackDelivery: (local ? 'online' : undefined) as 'online' | undefined,"],
  'src/components/MediaViewer.tsx': ["              delivery={cur.delivery ?? 'local'}", '              fallbackDelivery={cur.fallbackDelivery}'],
  'src/components/media/VideoPlayer.tsx': [
    '  const onlineStream = fellBack && fallbackDelivery != null',
    '  const decodeHealth = useDecodeHealth(videoRef, `${activeSrc}|${playbackRate}`, { onlineStream })',
    "    if (onlineStream && decodeHealth.unsupportedReason === 'budget-exhausted') {",
  ],
}
const S = {}
for (const [p, anchors] of Object.entries(LEGACY_STRIP)) {
  const src = read(p)
  S[p] = TEETH ? stripAnchors(src, anchors, p) : src
}

const zh = JSON.parse(read('src/i18n/locales/zh-CN.json'))
const en = JSON.parse(read('src/i18n/locales/en-US.json'))
if (TEETH) {
  delete zh['tg.decodeOnlineStalled']
  delete en['tg.decodeOnlineStalled']
  zh['tg.decodeUnsupported'] = 'HEVC/H.265 无法解码，请用系统播放器打开原文件'
  en['tg.decodeUnsupported'] = 'HEVC/H.265 cannot be decoded, open the original file with the system player'
}

const mod = loadModule()
const { zeroFrameVerdict, decodeStateKey, MEDIA_ERR_SRC_NOT_SUPPORTED } = mod

const results = []
function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail: detail || '' })
}
const at = (ms, extra) => zeroFrameVerdict({
  readyState: 4,
  videoWidth: 0,
  mediaErrorCode: null,
  zeroFrameSince: 0,
  now: ms,
  ...(extra || {}),
})

// --- P1: 本地 12s 预算保持（BUG-224 回归） --------------------------------
{
  const inside = at(11999)
  const outside = at(12001)
  check('P1', '本地文件仍用 12s 预算，预算外仍判死（BUG-224 兜底未被取消）',
    inside.unsupported === false && outside.unsupported === true && outside.reason === 'budget-exhausted',
    `11999=${inside.reason} 12001=${outside.reason}`)
}

// --- P2: 在线流等字节不判死 ----------------------------------------------
{
  const v = at(60000, { onlineStream: true, hasBufferedBytes: false })
  check('P2', '在线流尚未缓冲到字节：等 60s 也不判死，理由是 awaiting-bytes',
    v.unsupported === false && v.reason === 'awaiting-bytes',
    `unsupported=${v.unsupported} reason=${v.reason}`)
}

// --- P3: 在线流 45s 预算且有别于本地 ------------------------------------
{
  const inside = at(44999, { onlineStream: true, hasBufferedBytes: true })
  const outside = at(45001, { onlineStream: true, hasBufferedBytes: true })
  const localSameTime = at(13000)
  check('P3', '在线流已有字节后按 45s 预算，且明显长于本地 12s（不是同一把尺子）',
    inside.unsupported === false && outside.unsupported === true &&
    outside.reason === 'budget-exhausted' && localSameTime.unsupported === true,
    `44999=${inside.reason} 45001=${outside.reason} local13000=${localSameTime.reason}`)
}

// --- P4: 浏览器明确报错仍然是硬事实 --------------------------------------
{
  const online = zeroFrameVerdict({
    readyState: 1, videoWidth: 0,
    mediaErrorCode: MEDIA_ERR_SRC_NOT_SUPPORTED,
    zeroFrameSince: 0, now: 0,
    onlineStream: true, hasBufferedBytes: false,
  })
  const local = zeroFrameVerdict({
    readyState: 1, videoWidth: 0,
    mediaErrorCode: MEDIA_ERR_SRC_NOT_SUPPORTED,
    zeroFrameSince: 0, now: 0,
  })
  check('P4', 'MEDIA_ERR_SRC_NOT_SUPPORTED 在任何投递形态下都立即判死（media-error）',
    online.unsupported && online.reason === 'media-error' &&
    local.unsupported && local.reason === 'media-error',
    `online=${online.reason} local=${local.reason}`)
}

// --- P5: 有画面 / 元数据未就绪 -------------------------------------------
{
  const playing = zeroFrameVerdict({
    readyState: 4, videoWidth: 1920, mediaErrorCode: null,
    zeroFrameSince: 0, now: 999999, onlineStream: true,
  })
  const pending = at(999999, { readyState: 1 })
  check('P5', '已有画面尺寸永不判死；元数据未就绪不判死',
    playing.unsupported === false && playing.reason === 'playing' &&
    pending.unsupported === false && pending.reason === 'metadata-pending',
    `playing=${playing.reason} pending=${pending.reason}`)
}

// --- P6: 本地停载兜底（BUG-207）仍在 --------------------------------------
{
  const v = at(12001)
  check('P6', '本地预算耗尽的理由仍是 budget-exhausted（VideoPlayer 停载路径不变）',
    v.reason === 'budget-exhausted',
    v.reason)
}

// --- P7: 文案按理由 + 投递形态分流 ---------------------------------------
{
  const stalled = decodeStateKey('unsupported', 'budget-exhausted', true)
  const hard = decodeStateKey('unsupported', 'media-error', true)
  const local = decodeStateKey('unsupported', 'budget-exhausted', false)
  const strained = decodeStateKey('strained')
  check('P7', '在线流计时结论走中性文案；明确错误 / 本地仍走 decodeUnsupported',
    stalled === 'tg.decodeOnlineStalled' &&
    hard === 'tg.decodeUnsupported' && local === 'tg.decodeUnsupported' &&
    strained === 'tg.decodeStrained',
    `stalled=${stalled} hard=${hard} local=${local}`)
}

// --- S1–S7: 产品接线（delivery 显式声明 → 解码健康 → 不停载） -------------
{
  const types = S['src/types.ts']
  const tg = S['src/components/TgPanel.tsx']
  const mv = S['src/components/MediaViewer.tsx']
  const vp = S['src/components/media/VideoPlayer.tsx']

  check('S1', 'ViewerItem 显式声明 delivery / fallbackDelivery 契约',
    types.includes("delivery?: 'local' | 'online'") &&
    types.includes("fallbackDelivery?: 'local' | 'online'"),
    `types.ts line=${types.split('\n').findIndex((l) => l.includes("delivery?: 'local'")) + 1}`)
  check('S2', 'TG 入口按是否已缓存显式填 local / online（不靠 URL 猜）',
    tg.includes("delivery: (local ? 'local' : 'online') as 'local' | 'online',"),
    'TgPanel.tsx toViewerItems')
  check('S3', 'MediaViewer 把 delivery 透传给 VideoPlayer',
    mv.includes('delivery={cur.delivery ?? \'local\'}'), 'MediaViewer.tsx')
  check('S4', 'VideoPlayer 接收 delivery 并派生 onlineStream',
    vp.includes("delivery?: 'local' | 'online'") &&
    vp.includes('const onlineStream = fellBack && fallbackDelivery != null') &&
    vp.includes('fallbackDelivery?: \'local\' | \'online\''),
    'VideoPlayer.tsx props')
  check('S5', '解码健康判定拿到 { onlineStream }（不是默认本地语义）',
    vp.includes('useDecodeHealth(videoRef, `${activeSrc}|${playbackRate}`, { onlineStream })'),
    'VideoPlayer.tsx useDecodeHealth')
  check('S6', '在线流 budget-exhausted 提前返回：不 pause / 不卸载 src / 不 halted',
    vp.includes("if (onlineStream && decodeHealth.unsupportedReason === 'budget-exhausted') {") &&
    vp.indexOf("if (onlineStream && decodeHealth.unsupportedReason === 'budget-exhausted') {") <
      vp.indexOf('data-testid="player-decode-error-halted"'),
    'VideoPlayer.tsx halt effect')
  check('S7', '遮罩与非阻断提示都按 (decode, reason, onlineStream) 取文案',
    (vp.match(/decodeStateKey\(decode, decodeHealth\.unsupportedReason, onlineStream\)/g) || []).length >= 2 &&
    vp.includes('player-decode-error-hint'),
    'VideoPlayer.tsx render')
}

// --- S8: i18n 双语中性化 --------------------------------------------------
{
  const badRe = /HEVC|H\.265|hvc1|原文件|original file/i
  const zhU = zh['tg.decodeUnsupported'] || ''
  const enU = en['tg.decodeUnsupported'] || ''
  const hasStalled = !!zh['tg.decodeOnlineStalled'] && !!en['tg.decodeOnlineStalled']
  check('S8', '双语新增中性提示，且 decodeUnsupported 不再点名 HEVC / 要求打开原文件',
    hasStalled && !badRe.test(zhU) && !badRe.test(enU),
    `zhStalled=${!!zh['tg.decodeOnlineStalled']} enStalled=${!!en['tg.decodeOnlineStalled']} zhBad=${badRe.test(zhU)} enBad=${badRe.test(enU)}`)
}

// --- S9: 兜底链路未被这次修复破坏 ----------------------------------------
/*
 * ★ 2026-11-19（BUG-1078）判据再纠正：
 *   BUG-978 的「大文件 HEVC 零帧」证据来自 cdp.launch() 默认 headless（videoWidth 恒 0），
 *   已被 headless:false 真栈实测推翻：12/12 HEVC 样本真实出帧，首帧 0.12–0.92s。
 *   后端 DENY_CODEC 不得再收录 hevc/hev1/hvc1；前端仍只读 /format.directPlayable，
 *   compatSrc 兜底保留（用于真不可播项）。
 */
{
  const mv = S['src/components/MediaViewer.tsx']
  const api = read('src/api/media.ts')
  const engine = read('../download-engine/crates/orig-media/src/media.rs')
  const denyAt = engine.indexOf('const DENY_CODEC')
  const denyBlock = denyAt >= 0 ? engine.slice(denyAt, engine.indexOf('];', denyAt)) : ''
  check('S9', 'compatSrc 兜底仍在；HEVC 不再被后端黑名单禁用',
    mv.includes('compatSrc={cur.kind === \'video\' ? cur.streamSrc : undefined}') &&
    /derive_direct_playable/.test(engine) &&
    !/"(hevc|hev1|hvc1)"/.test(denyBlock) &&
    !/NATIVE_DENY_CODEC/.test(api) &&
    /return fmt\?\.directPlayable !== false/.test(api),
    'MediaViewer compatSrc + orig-media DENY_CODEC(no HEVC) + api/media.ts directPlayable')
}

// --- S10: 已缓存 TG 条目降级到在线流时，投递声明必须跟着换 -----------------
{
  const types = S['src/types.ts']
  const tg = S['src/components/TgPanel.tsx']
  const mv = S['src/components/MediaViewer.tsx']
  const vp = S['src/components/media/VideoPlayer.tsx']
  check('S10', '本地文件 → 在线流降级路径全程显式声明，不靠 URL 猜',
    types.includes("fallbackDelivery?: 'local' | 'online'") &&
    tg.includes("fallbackDelivery: (local ? 'online' : undefined) as 'online' | undefined,") &&
    mv.includes('fallbackDelivery={cur.fallbackDelivery}') &&
    vp.includes('fellBack && fallbackDelivery != null') &&
    vp.includes(': delivery === \'online\''),
    'types.ts → TgPanel.tsx → MediaViewer.tsx → VideoPlayer.tsx（降级后改读 fallbackDelivery）')
}

// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.id}] ${r.name}${r.detail ? '  <- ' + r.detail : ''}`)
}
console.log(`\nSUMMARY checks=${results.length} failed=${failed.length}${TEETH ? ' (teeth mode)' : ''}`)

if (TEETH) {
  if (failed.length >= 3) {
    console.log(`FALSIFY OK: restoring the pre-fix decode verdict turns ${failed.length} criteria red ` +
      `(${failed.map((f) => f.id).join(',')}); the criteria have teeth`)
    process.exit(1) // 预期红：反向证伪必须 FAIL+exit1
  }
  console.error(`FALSIFY FAILED: legacy decode verdict still passed (failed=${failed.length}); criteria lost their teeth`)
  process.exit(3)
}
if (failed.length) process.exit(1)
console.log('OK - BUG-951 online-stream zero-frame is a delivery fact, not a codec verdict')
