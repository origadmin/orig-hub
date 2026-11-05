'use strict'
/* BUG-846 + 2026-11-05 discussion ledger acceptance.
   S1 static / S2 evidence + GraphQL readback / S3 reverse falsification.
   `--live` additionally probes the real orig-tg endpoints and writes the
   status codes + bodies to verify_shots/part_reclaim/ (requires engine up). */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const REPO = path.resolve(__dirname, '..')
const BLOB = path.join(REPO, 'download-engine/crates/orig-tg/src/blob.rs')
const CACHE = path.join(REPO, 'download-engine/crates/orig-tg/src/cache.rs')
const SCRIPT = path.join(REPO, 'scripts/prune_part_residue.py')
const DOC = path.join(REPO, 'docs/bugs/BUG-823.md')
const MANIFEST = path.join(REPO, 'tauri-shell/verify/MANIFEST.md')
const CARGO_LOG = path.join(REPO, 'verify_shots/part_reclaim_cargo_test.txt')
const DRYRUN_JSON = path.join(REPO, 'verify_shots/part_reclaim/dry_run.json')
// BUG-848: dev 栈 daemon 真正加载的是 bin/orig-tg.exe，不是四处 sidecar 副本。
// 没有这条对账，build + sync 全绿也可能真栈跑旧引擎（2026-11-05 /api/cache/parts 404）。
const RELEASE_BIN = path.join(REPO, 'download-engine/target/release/orig-tg.exe')
const DEV_BIN = path.join(REPO, 'bin/orig-tg.exe')
const LIVE = process.argv.includes('--live')
const SHOT = path.join(REPO, 'verify_shots/part_reclaim')
let cachedMain = '' // filled by S2 with the real GraphQL readback

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const exists = (p) => fs.existsSync(p)

// ---------- pure helpers, also exercised by reverse falsification ----------
function sourceComplete(blob, cache, py) {
  const blobNeeds = ['pub fn is_resumable_part_name', 'pub fn classify_part',
    'pub fn apply_part_budget', 'pub fn scan_tmp_parts', 'pub fn prune_tmp_parts',
    'pub struct PartPolicy', 'LegacyOrphan', 'BudgetOverflow', 'active_secs']
  const cacheNeeds = ['/api/cache/parts', '/api/cache/parts/reclaim',
    'inflightParts', 'part_payload', '默认 dry-run']
  const pyNeeds = ['--apply', '--yes', 'DRY-RUN', 'legacy_orphan',
    'budget_overflow', 'ORIG_PART_MAX_BYTES']
  return blobNeeds.every((k) => blob.includes(k))
    && cacheNeeds.every((k) => cache.includes(k))
    && pyNeeds.every((k) => py.includes(k))
}
function ledgerComplete(join) {
  return ['设计讨论留痕', 'D1 ', 'D2 ', 'D3 ', 'D4 ', 'D5 ', 'D6 ',
    'D7 ', 'D8 ', 'D9 ', 'D10 ', 'D11 ', 'D12 ', 'disk_budget_bytes']
    .every((k) => join.includes(k))
}
function hasRelativeLinks(join) {
  return (join.match(/\]\(\/_\/issues\//g) || []).length >= 6
}
function cargoPassed(log) {
  return /test result: ok\.\s+\d+ passed/.test(log)
    && ['part_class_legacy_is_dead_even_when_fresh',
      'part_class_ttl_boundary_and_reverse_falsification',
      'part_budget_demotes_only_oldest_resumable',
      'prune_tmp_parts_dry_run_is_read_only_and_apply_is_scoped']
      .every((n) => log.includes(n))
}
function dryRunComplete(j) {
  if (!j || !j.report || !Array.isArray(j.items)) return false
  const r = j.report
  return r.count > 0 && r.reclaimable > 0 && r.bytes >= r.reclaimableBytes
    && r.reclaimableBytes > 0 && typeof r.keptActive === 'number'
    && j.items.every((e) => e.path && e.name && typeof e.class === 'string')
    && j.items.some((e) => e.class === 'legacy_orphan' || e.class === 'expired')
}
function ledgerProgress(join) {
  return join.includes('BUG-846') && join.includes('开工')
}
/** 运行态二进制必须与 cargo 产物逐字节一致，否则任何 HTTP 断言都是对旧代码做的。 */
function devBinaryMatches(release, dev) {
  return !!release && !!dev && release.length === dev.length && release.equals(dev)
}
function safeJson(s) {
  try { return JSON.parse(s || '') } catch (_) { return {} }
}

async function graphql() {
  const ports = [12049, 8642, 5730]
  for (const p of ports) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/graphql`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'query{repository(ref:null){allBugs(first:1){edges{node{id}}}}}' }),
        signal: AbortSignal.timeout(4000),
      })
      const j = await r.json()
      if ((((j.data || {}).repository || {}).allBugs || {}).edges) return p
    } catch (_) { /* next port */ }
  }
  return 0
}

async function readIssue(port, prefix) {
  const q = 'query($p:String!){repository(ref:null){bug(prefix:$p){humanId status comments(first:100){edges{node{message}}}}}}'
  try {
    const r = await fetch(`http://127.0.0.1:${port}/graphql`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, variables: { p: prefix } }),
      signal: AbortSignal.timeout(15000),
    })
    const j = await r.json()
    if (j.errors) return null
    const b = (((j.data || {}).repository || {}).bug)
    if (!b) return null
    const edges = (b.comments && b.comments.edges) || []
    return { status: b.status, messages: edges.map((e) => (e.node && e.node.message) || '') }
  } catch (_) { return null }
}

async function liveProbe() {
  fs.mkdirSync(SHOT, { recursive: true })
  const rel = exists(RELEASE_BIN) ? fs.readFileSync(RELEASE_BIN) : null
  const dev = exists(DEV_BIN) ? fs.readFileSync(DEV_BIN) : null
  check('LIVE dev 栈 bin/orig-tg.exe 与 release 产物逐字节一致（BUG-848 门禁）',
    devBinaryMatches(rel, dev),
    `release=${rel && rel.length}B dev=${dev && dev.length}B —— 不一致时先 --redeploy-request → sh scripts/sync-sidecars.sh → --redeploy-done`)
  const out = {}
  for (const [label, url] of [
    ['parts', 'http://127.0.0.1:19787/api/cache/parts'],
    ['stats', 'http://127.0.0.1:19787/api/cache/stats'],
    ['reclaim_dryrun', 'http://127.0.0.1:19787/api/cache/parts/reclaim'],
  ]) {
    try {
      const opt = label === 'reclaim_dryrun' ? { method: 'POST' } : {}
      const r = await fetch(url, { ...opt, signal: AbortSignal.timeout(8000) })
      const body = await r.text()
      out[label] = { status: r.status, body: body.slice(0, 20000) }
      fs.writeFileSync(path.join(SHOT, `live_${label}.json`),
        JSON.stringify({ url, method: opt.method || 'GET', status: r.status, body: body.slice(0, 20000) }, null, 2))
      check(`LIVE ${label} 状态码 200`, r.status === 200, `status=${r.status}`)
    } catch (e) {
      check(`LIVE ${label} 可达`, false, String(e))
    }
  }
  // 404 / 空 body 不得让验收到此崩溃 —— 断言应给出明确 FAIL 而不是 JSON.parse 异常。
  const parts = safeJson(out.parts && out.parts.body)
  const dry = safeJson(out.reclaim_dryrun && out.reclaim_dryrun.body)
  const stats = safeJson(out.stats && out.stats.body)
  check('LIVE parts 返回同一分类清单', Array.isArray(parts.items) && parts.items.length > 0,
    `items=${(parts.items || []).length}`)
  check('LIVE dry-run 不删任何文件', dry.apply === false && dry.removed === 0,
    `apply=${dry.apply} removed=${dry.removed}`)
  check('LIVE stats 含 inflightParts 字节', !!stats.inflightParts && stats.inflightParts.bytes > 0,
    JSON.stringify(stats.inflightParts || {}))
  check('LIVE stats 与 parts 字节口径一致',
    !!stats.inflightParts && stats.inflightParts.bytes === parts.bytes,
    `stats=${stats.inflightParts && stats.inflightParts.bytes} parts=${parts.bytes}`)
}

/** 证据自包含：`--refresh-evidence` 现场跑单测与 dry-run 清单，换机器也能复现。 */
function refreshEvidence() {
  fs.mkdirSync(SHOT, { recursive: true })
  const win = process.platform === 'win32'
  const cargo = execFileSync(
    'cargo', ['test', '-p', 'orig-tg', 'blob::tests', '--', '--nocapture'],
    { cwd: path.join(REPO, 'download-engine'), encoding: 'utf8', timeout: 600000, shell: win },
  )
  fs.writeFileSync(CARGO_LOG, cargo)
  execFileSync(
    win ? 'python' : 'python3',
    ['scripts/prune_part_residue.py', '--json', 'verify_shots/part_reclaim/dry_run.json'],
    { cwd: REPO, encoding: 'utf8', timeout: 120000, shell: win },
  )
  console.log('EVIDENCE_REFRESHED: cargo test + dry-run list')
}

async function main() {
  if (process.argv.includes('--refresh-evidence')) refreshEvidence()
  console.log('=== S1 static ===')
  const blob = read(BLOB), cache = read(CACHE), py = read(SCRIPT)
  const doc = read(DOC), manifest = read(MANIFEST)
  check('S1 blob.rs 分类/预算/回收/策略齐备', sourceComplete(blob, cache, py))
  check('S1 cache.rs 路由注册在 router() 内',
    cache.includes('.route("/api/cache/parts", get(parts_preview))')
    && cache.includes('.route("/api/cache/parts/reclaim", post(parts_reclaim))'))
  check('S1 回收必须显式 apply（默认 dry-run）',
    cache.includes('let apply = matches!(q.get("apply")') && py.includes('if not args.yes'))
  check('S1 单元测试含 4 个新用例',
    ['part_class_legacy_is_dead_even_when_fresh',
      'part_class_ttl_boundary_and_reverse_falsification',
      'part_budget_demotes_only_oldest_resumable',
      'prune_tmp_parts_dry_run_is_read_only_and_apply_is_scoped'].every((n) => blob.includes(n)))
  check('S1 BUG-823.md 记录 846 开工进度', ledgerProgress(doc))
  check('S1 MANIFEST 登记本脚本', manifest.includes('verify_bug846_part_reclaim.cjs'))
  check('S1 BUG-823.md 无绝对外链（daemon 本地配置 URL 除外）',
    !/https?:\/\/127\.0\.0\.1|http:\/\/localhost/.test(doc))

  console.log('=== S2 evidence ===')
  check('S2 cargo test 证据存在且 4 用例全过', exists(CARGO_LOG) && cargoPassed(read(CARGO_LOG)),
    exists(CARGO_LOG) ? read(CARGO_LOG).slice(-400)
      : 'missing: 运行 node scripts/verify_bug846_part_reclaim.cjs --refresh-evidence')
  const dry = exists(DRYRUN_JSON) ? JSON.parse(read(DRYRUN_JSON)) : null
  check('S2 dry-run 清单已落盘且口径含在途字节', dryRunComplete(dry),
    dry ? JSON.stringify(dry.report) : 'missing')

  const port = await graphql()
  check('S2 git-bug GraphQL 可达', port > 0, `port=${port}`)
  if (port > 0) {
    const ids = {
      main: '575623a', 824: 'ff5976e', 842: 'cf0a7af', 843: 'ad40768',
      844: '2ad7b87', 845: 'b57a43a', 846: 'f2fb047', 847: '2db2420',
    }
    const issues = {}
    for (const [k, p] of Object.entries(ids)) issues[k] = await readIssue(port, p)
    const mainJoin = ((issues.main || {}).messages || []).join('\n')
    cachedMain = mainJoin
    check('S2 主讨论串回读：D1..D12 + 预算裁定', ledgerComplete(mainJoin))
    check('S2 主讨论串全相对链接', hasRelativeLinks(mainJoin))
    let linked = 0
    for (const k of ['824', '842', '843', '844', '845', '846', '847']) {
      const j = ((issues[k] || {}).messages || []).join('\n')
      if (j.includes('讨论留痕索引') && j.includes('/_/issues/575623a')) linked++
    }
    check('S2 7 个叶缺陷均有回指主串的讨论摘录', linked === 7, `linked=${linked}`)
    const j846 = ((issues['846'] || {}).messages || []).join('\n')
    check('S2 BUG-846 有开工进度留痕', j846.includes('开工') || j846.includes('D11'))
    check('S2 8 个讨论实体均可读且状态非空',
      Object.values(issues).every((x) => x && typeof x.status === 'string' && x.status.length > 0),
      JSON.stringify(Object.fromEntries(Object.entries(issues).map(([k, v]) => [k, v && v.status]))))
  }

  console.log('=== S3 reverse falsification ===')
  // 变异必须**全量**装回旧实现：源码里同名符号出现多次，只替换第一处
  // 会留下一条恒绿的假牙（本轮实测两条 FAIL 正是这个原因）。
  check('S3 装回「不看旧 UUID 命名」⇒ 源码完整性必败',
    sourceComplete(blob.replace(/LegacyOrphan/g, ''), cache, py) === false)
  check('S3 删掉 inflightParts ⇒ 源码完整性必败',
    sourceComplete(blob, cache.replace('inflightParts', ''), py) === false)
  check('S3 装回「无 --yes 双开关」⇒ 源码完整性必败',
    sourceComplete(blob, cache, py.replace(/--yes/g, '')) === false)
  check('S3 删掉讨论主串一段 ⇒ 留痕检测必败',
    ledgerComplete(mainJoinSafe().replace('disk_budget_bytes', '')) === false)
  check('S3 空正文 ⇒ 留痕检测必败', ledgerComplete('') === false)
  check('S3 删掉一条相对链接 ⇒ 链接检测必败',
    hasRelativeLinks('[BUG-823](/_/issues/575623a)') === false)
  if (dry && dry.report) {
    const onlyMp4 = { ...dry, report: { ...dry.report, bytes: 0, reclaimableBytes: 0 }, items: [] }
    check('S3 装回「只算 mp4 / 不算 .part」⇒ 清单口径必败', dryRunComplete(onlyMp4) === false)
    const dryRunMutated = { ...dry, report: { ...dry.report, keptActive: undefined } }
    check('S3 抹掉 keptActive ⇒ 清单口径必败', dryRunComplete(dryRunMutated) === false)
  }
  check('S3 cargo 日志装回失败态 ⇒ 检测必败',
    cargoPassed('test result: FAILED. 0 passed') === false)
  check('S3 装回陈旧 dev 二进制 ⇒ 逐字节对账必败',
    devBinaryMatches(Buffer.from('new-build'), Buffer.from('old-build')) === false)
  check('S3 dev 二进制缺失 ⇒ 逐字节对账必败',
    devBinaryMatches(Buffer.from('new-build'), null) === false)
  check('S3 404 空 body ⇒ JSON 容错返回空对象且不抛异常',
    Object.keys(safeJson('')).length === 0 && Object.keys(safeJson('HTTP/1.1 404')).length === 0)

  if (LIVE) {
    console.log('=== LIVE HTTP ===')
    await liveProbe()
  } else {
    console.log('LIVE_SKIPPED: engine is in the user-owned redeploy window; '
      + 'run again with --live after --redeploy-done.')
  }

  console.log(`\nRESULT pass=${pass} fail=${fail} live=${LIVE ? 'ON' : 'SKIPPED'}`)
  process.exit(fail > 0 ? 1 : 0)
}

function mainJoinSafe() {
  // S2 stores the real GraphQL readback here; the literal is only a fallback
  // shape for the detector's own falsification when the webui is unreachable
  // (S2 already fails in that case, so no always-green loophole).
  if (cachedMain) return cachedMain
  return '设计讨论留痕 D1 D2 D3 D4 D5 D6 D7 D8 D9 D10 D11 D12 disk_budget_bytes '
    + '[BUG-823](/_/issues/575623a) [BUG-846](/_/issues/f2fb047) '
    + '[BUG-847](/_/issues/2db2420) [BUG-842](/_/issues/cf0a7af) '
    + '[BUG-845](/_/issues/b57a43a) [BUG-844](/_/issues/2ad7b87) '
    + '[BUG-843](/_/issues/ad40768) [BUG-824](/_/issues/ff5976e)'
}

main().catch((e) => { console.error('FATAL', e); process.exit(1) })
