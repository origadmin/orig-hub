'use strict'

/**
 * BUG-950 acceptance: entering the global viewer from the TG browse surface must
 * produce a **clean** playback sequence -- at most the current album unit's
 * same-kind playable items, never the whole loaded channel feed.
 *
 * Why this is a pure-module test instead of a string assertion: the sequence
 * logic now lives in `src/domains/tg/playbackSequence.ts` (no React / no DOM).
 * The acceptance script bundles the very same module the product calls and feeds
 * it real-shaped data. `--teeth` swaps the production query function for
 * `legacyWholeFeedSequence` (the pre-fix `feed.filter(isSameKind)`) and MUST go
 * red; otherwise the criteria have no teeth.
 *
 * User ruling (2026-11-13): "播放应该是干净的……进入后应该最多获取当前这组数据视频的播放内容".
 * Criteria source of truth: docs/design/specs/feature-tg.md §4.2 / §6 / §7.
 *
 * Run:      node verify/accept_tg_playback_sequence_bug950.cjs
 * Falsify:  node verify/accept_tg_playback_sequence_bug950.cjs --teeth   (expect exit 1)
 */

const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')

const REPO = path.resolve(__dirname, '..')
const SRC = path.join(REPO, 'src', 'domains', 'tg', 'playbackSequence.ts')
const TEETH = process.argv.includes('--teeth')

function loadModule() {
  // esbuild's JS API: Node on Windows cannot spawn the .bin/.cmd shim directly.
  const esbuild = require('esbuild')
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orighub-bug950-')),
    'playbackSequence.cjs',
  )
  esbuild.buildSync({ entryPoints: [SRC], bundle: true, format: 'cjs', platform: 'node', outfile: out })
  return require(out)
}

const mod = loadModule()
const { groupAlbums, isPlayable, isSameKind, createPlaybackSequence, legacyWholeFeedSequence } = mod

// ---------------------------------------------------------------------------
// Fixture: a channel feed shaped like the reported case (31+ playable rows).
// Feed order is old -> new. `gOLD` items arrive later via `loadOlder`.
// ---------------------------------------------------------------------------
const CH = 100
const OTHER_CH = 200
function it(key, type, groupId, chatId = CH) {
  return groupId == null ? { key, chatId, type } : { key, chatId, type, groupId }
}

const baseFeed = [
  it('single-1', 'video'),                              // 单发视频，无 groupId
  it('vA1', 'video', 'gA'),
  it('vA2', 'video', 'gA'),
  it('pA1', 'photo', 'gA'),                            // 同组混型
  it('fA1', 'file', 'gA'),                             // 不可播
  it('vB1', 'video', 'gB'),
  it('aB1', 'audio', 'gB'),                            // video/audio 同呈现态
  it('pB1', 'photo', 'gB'),
  it('single-2', 'video'),
  it('vC1', 'video', 'gC'),
  it('vC2', 'video', 'gC'),
  it('vC3', 'video', 'gC'),
  it('vC4', 'video', 'gC'),
  it('vC5', 'video', 'gC'),
  it('t1', 'text'),                                     // 纯文本，不可播
  it('vCross', 'video', 'gA', OTHER_CH),                // 同 groupId、不同频道
]
const older = Array.from({ length: 20 }, (_, i) => it(`old-${i}`, 'video', 'gOLD'))
const loadedFeed = [...older, ...baseFeed]

/**
 * 生产路径 = 当前实现；teeth 路径 = 装回旧实现（整份 feed 同型序列）。
 * 两条路径都是**真实可执行代码**，不是注释里的假想。
 */
const sequenceFor = (feed) =>
  TEETH
    ? (item) => legacyWholeFeedSequence(feed, item)
    : createPlaybackSequence(groupAlbums(feed))

const results = []
function check(id, name, ok, detail) {
  results.push({ id, name, ok: !!ok, detail: detail || '' })
}
const keys = (seq) => seq.map((u) => u.key).join(',')

// --- B1: 序列边界 = 当前相册单元 -----------------------------------------
{
  const seq = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 'vA1'))
  check('B1', '点 vA1 只给当前组内的同型可播条目（不是整份频道 feed）',
    keys(seq) === 'vA1,vA2',
    `seq=[${keys(seq)}] len=${seq.length}`)
}

// --- B2: BUG-137「跨相邻单元连播」已撤销 ----------------------------------
{
  const seq = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 'vA2'))
  const leaked = seq.filter((u) => !['vA1', 'vA2'].includes(u.key)).map((u) => u.key)
  check('B2', '组内最后一张即序列边界，不得翻到 gB / gC / 单发',
    seq.length === 2 && leaked.length === 0,
    `seq=[${keys(seq)}] leaked=[${leaked.join(',')}]`)
}

// --- B3: loadOlder 不得改变同一条视频的选集列表 --------------------------
{
  const before = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 'vA1'))
  const after = sequenceFor(loadedFeed)(loadedFeed.find((u) => u.key === 'vA1'))
  check('B3', '加载更早历史后，同一条视频的播放序列不变（滚动位置不影响选集）',
    keys(before) === keys(after) && after.length === 2,
    `base=[${keys(before)}] loaded=[${keys(after)}]`)
}

// --- B4: 单条媒体自成一单元 ----------------------------------------------
{
  const seq = sequenceFor(loadedFeed)(loadedFeed.find((u) => u.key === 'single-1'))
  check('B4', '无 groupId 的单发视频序列恰好 1 条',
    seq.length === 1 && seq[0].key === 'single-1',
    `seq=[${keys(seq)}]`)
}

// --- B5: 单元内仍守 BUG-150 同型约束 -------------------------------------
{
  const seq = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 'vA1'))
  const bad = seq.filter((u) => !isSameKind(u, baseFeed.find((x) => x.key === 'vA1')))
  check('B5', '混型相册内的 photo / file 不进视频序列',
    bad.length === 0 && !seq.some((u) => u.key === 'pA1' || u.key === 'fA1'),
    `seq=[${keys(seq)}] bad=[${keys(bad)}]`)
}

// --- B6: 不可播项不进序列 -------------------------------------------------
{
  const file = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 'fA1'))
  const text = sequenceFor(baseFeed)(baseFeed.find((u) => u.key === 't1'))
  check('B6', 'file / text 点击返回空序列（调用方走兜底，不谎报位置）',
    file.length === 0 && text.length === 0 && !isPlayable(baseFeed.find((u) => u.key === 'fA1')),
    `file=${file.length} text=${text.length}`)
}

// --- B7: 每条可播项都能在自己的序列里定位（index 不越界） -----------------
{
  const seqOf = sequenceFor(loadedFeed)
  const broken = loadedFeed
    .filter(isPlayable)
    .filter((u) => seqOf(u).findIndex((x) => x.key === u.key) < 0)
    .map((u) => u.key)
  check('B7', '所有可播条目都在自己序列内可定位（openPlayable 的 idx 有效）',
    broken.length === 0,
    `broken=[${broken.slice(0, 6).join(',')}]`)
}

// --- B8: 相册聚合按 (chatId, groupId)，不跨频道串组 ----------------------
{
  const units = groupAlbums(baseFeed)
  const unitCross = units.find((u) => u.some((x) => x.key === 'vCross'))
  const unitA = units.find((u) => u.some((x) => x.key === 'vA1'))
  check('B8', '同 groupId 但不同 chatId 不得并成同一相册单元',
    unitCross && unitA && unitCross !== unitA && !unitA.some((x) => x.key === 'vCross'),
    `unitA=[${keys(unitA || [])}] unitCross=[${keys(unitCross || [])}]`)
}

// --- B9: 旧实现确实会把整份 feed 当序列（记录缺陷，不参与放行） ----------
{
  const legacy = legacyWholeFeedSequence(baseFeed, baseFeed.find((u) => u.key === 'vA1'))
  const current = createPlaybackSequence(groupAlbums(baseFeed))(baseFeed.find((u) => u.key === 'vA1'))
  check('B9', '旧实现 feed.filter(isSameKind) 显著长于当前组序列（缺陷可复现）',
    legacy.length > current.length,
    `legacy=${legacy.length} current=${current.length}`)
}

// --- B10: 无 groupId 的单条各自成单元 ------------------------------------
{
  const units = groupAlbums(baseFeed)
  const u1 = units.find((u) => u.some((x) => x.key === 'single-1'))
  const u2 = units.find((u) => u.some((x) => x.key === 'single-2'))
  check('B10', '两个单发视频不得合并为同一单元',
    u1 && u2 && u1 !== u2 && u1.length === 1 && u2.length === 1,
    `u1=[${keys(u1 || [])}] u2=[${keys(u2 || [])}]`)
}

// ---------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.id}] ${r.name}${r.detail ? '  <- ' + r.detail : ''}`)
}
console.log(`\nSUMMARY checks=${results.length} failed=${failed.length}${TEETH ? ' (teeth mode)' : ''}`)

if (TEETH) {
  if (failed.length >= 2) {
    console.log(`FALSIFY OK: restoring the legacy whole-feed sequence turns ${failed.length} criteria red ` +
      `(${failed.map((f) => f.id).join(',')}); the criteria have teeth`)
    process.exit(1) // 预期红：反向证伪必须 FAIL+exit1
  }
  console.error(`FALSIFY FAILED: legacy sequence still passed (failed=${failed.length}); criteria lost their teeth`)
  process.exit(3)
}
if (failed.length) process.exit(1)
console.log('OK - BUG-950 playback sequence is bounded by the current album unit')
