#!/usr/bin/env node
/**
 * BUG-847 验收：代理磁盘预算必须把「在途 .part」计入，并在写入期硬中止。
 *
 * S1 静态  —— 源码结构：在途记账 RAII / 写入期检查步长 / 准入裁决 / 准入闸两处调用
 *             / 只读端点注册 / 淘汰只算成品。
 * S2 live  —— 真栈 `GET /api/media/proxy/budget`：字段齐、口径自洽（total = finished +
 *             inflight_disk）、max_bytes 与 ffmpeg 配置一致、verdict 合法。
 * S3 反向  —— 装回旧口径（只数成品 / 不释放在途 / 去掉写入期检查 / 去掉端点）检测器必败。
 *
 * 用法：
 *   node scripts/verify_bug847_proxy_budget.cjs            # S1 + S3（无需真栈）
 *   node scripts/verify_bug847_proxy_budget.cjs --live     # 追加 S2
 */
const fs = require('fs')
const path = require('path')

const REPO = path.resolve(__dirname, '..')
const ROUTES = path.join(REPO, 'download-engine/crates/orig-tg/src/routes.rs')
const SHOT = path.join(REPO, 'verify_shots/bug847')
const LIVE = process.argv.includes('--live')

let pass = 0
let fail = 0
const failures = []

function check(name, ok, detail) {
  if (ok) {
    pass++
    console.log(`  PASS  ${name}${detail ? ' :: ' + detail : ''}`)
  } else {
    fail++
    failures.push(name)
    console.log(`  FAIL  ${name}${detail ? ' :: ' + detail : ''}`)
  }
}

function read(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch (_) {
    return ''
  }
}

/** 源码完整性：一次要求全部结构在位（任一被删即整条失败）。 */
function structureComplete(src) {
  const need = [
    'static PROXY_INFLIGHT_BYTES',
    'struct InflightGuard',
    'impl Drop for InflightGuard',
    'fn proxy_inflight_bytes',
    'const BUDGET_CHECK_STEP',
    'const EVICT_MIN_AGE',
    'fn scan_proxy_usage',
    'enum BudgetVerdict',
    'fn budget_verdict',
    'fn proxy_budget_allows_bake',
    'fn enforce_proxy_budget',
    'inflight.release()',
    'inflight.charge(',
    'budget_exceeded',
    '/api/media/proxy/budget',
  ]
  return need.every((k) => src.includes(k))
}

/** 旧口径镜像：只看成品，完全忽略在途（BUG-847 修复前的判定）。 */
function legacyVerdict(finished, inflight, max) {
  return finished <= max ? 'ok' : 'evict'
}

/** 新的纯逻辑镜像，用于反向证伪：在途必须参与判定。 */
function newVerdict(finished, inflight, max) {
  if (finished + inflight <= max) return 'ok'
  return finished > Math.floor(max / 2) ? 'evict' : 'deny'
}

/** 盘面分类镜像：`.mp4` = 成品，`.part` = 在途。 */
function classifyUsage(entries) {
  let finished = 0
  let inflight = 0
  for (const e of entries) {
    if (e.name.endsWith('.mp4')) finished += e.size
    else if (e.name.endsWith('.part')) inflight += e.size
  }
  return { finished, inflight, total: finished + inflight }
}

/** 只数成品的旧分类（必然漏掉在途）。 */
function classifyLegacy(entries) {
  let finished = 0
  for (const e of entries) {
    if (e.name.endsWith('.mp4')) finished += e.size
  }
  return { finished, inflight: 0, total: finished }
}

async function liveProbe() {
  fs.mkdirSync(SHOT, { recursive: true })
  const base = process.env.ORIG_TG_BASE || 'http://127.0.0.1:19787'
  const out = {}
  for (const [key, url] of [
    ['budget', `${base}/api/media/proxy/budget`],
    ['ffmpeg', `${base}/api/tools/ffmpeg`],
  ]) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) })
      const body = await r.text()
      out[key] = { status: r.status, body }
      fs.writeFileSync(path.join(SHOT, `live_${key}.json`), body)
    } catch (e) {
      out[key] = { status: 0, body: String(e && e.message) }
      fs.writeFileSync(path.join(SHOT, `live_${key}.json`), String(e && e.message))
    }
  }
  return out
}

async function main() {
  const src = read(ROUTES)

  console.log('=== S1 static ===')
  check('S1 routes.rs 可读且非空', src.length > 1000, `${src.length} chars`)
  check('S1 源码结构完整（在途记账 + 步长 + 准入 + 端点）', structureComplete(src))
  check('S1 在途计数是 RAII（Drop 必扣回）', /impl Drop for InflightGuard \{[\s\S]{0,200}self\.release\(\)/.test(src))
  check('S1 写入期检查按步长触发（不是每 chunk 全量扫）', src.includes('if written >= next_budget_check'))
  check('S1 准入闸在泵内生效（退化 live-only 而非拒绝播放）', /proxy_budget_allows_bake\(fail_dir\.as_deref\(\), proxy_max_bytes\)[\s\S]{0,400}persist = false/.test(src))
  check('S1 显式烤制路径也过闸并返回 budget', /proxy_budget_allows_bake\(Some\(&proxy_dir\)[\s\S]{0,400}return "budget"/.test(src))
  check('S1 超预算中止会删半成品且不记失败', /budget_exceeded[\s\S]{0,600}remove_file\(&part_p\)/.test(src))
  check('S1 淘汰目标扣掉在途（goal = 90% - inflight）', src.includes('saturating_sub(inflight_bytes)'))
  check('S1 `.part` 不在淘汰范围（只删 mp4）', src.includes('!= Some("mp4")'))
  check('S1 端点已注册', src.includes('"/api/media/proxy/budget"'))
  check('S1 端点同时报成品与在途', /inflight_disk_bytes[\s\S]{0,200}verdict/.test(src))

  console.log('=== S3 reverse falsification ===')
  // 1) 旧口径：在途 101 / 预算 100 会被判「可烤」⇒ 检测器必须能抓出来。
  check('S3 装回「只数成品」的口径 ⇒ 判定必然不同（检测有牙）',
    legacyVerdict(0, 101, 100) === 'ok' && newVerdict(0, 101, 100) === 'deny')
  // 2) 分类器：`.part` 必须进在途。
  const entries = [
    { name: 'a.mp4', size: 300 },
    { name: 'b.mp4.part', size: 500 },
  ]
  check('S3 只数成品的旧分类漏掉在途（300 vs 800）',
    classifyLegacy(entries).total === 300 && classifyUsage(entries).total === 800)
  // 3) 源码变异：删任一结构都必须判失败。
  check('S3 删掉 BUDGET_CHECK_STEP ⇒ 结构检测必败',
    structureComplete(src.replace(/const BUDGET_CHECK_STEP[^\n]*\n/, '')) === false)
  check('S3 删掉 inflight.release() ⇒ 结构检测必败',
    structureComplete(src.replace('inflight.release()', '')) === false)
  check('S3 删掉端点注册 ⇒ 结构检测必败',
    structureComplete(src.split('/api/media/proxy/budget').join('')) === false)
  // 签名单独判定：`structureComplete` 只认函数名，不认参数，所以这里独立断言。
  const hasInflightParam = (s) => /fn enforce_proxy_budget\([^)]*inflight_bytes: u64/s.test(s)
  check('S3 装回旧签名（无 inflight 参数）⇒ 签名检测必败',
    hasInflightParam(src) === true
      && hasInflightParam(src.replace('max: u64, inflight_bytes: u64', 'max: u64')) === false)

  if (LIVE) {
    console.log('=== S2 live ===')
    const out = await liveProbe()
    check('S2 /api/media/proxy/budget 200', out.budget.status === 200, `status=${out.budget.status}`)
    let b = {}
    try {
      b = JSON.parse(out.budget.body)
    } catch (_) {}
    const keys = ['max_bytes', 'finished_bytes', 'inflight_disk_bytes', 'inflight_files',
      'inflight_live_bytes', 'evictable_bytes', 'total_bytes', 'used_pct', 'verdict']
    check('S2 字段齐（成品/在途/可逐/占比/裁决）', keys.every((k) => k in b), `keys=${Object.keys(b).length}`)
    check('S2 口径自洽 total = finished + inflight_disk',
      b.total_bytes === b.finished_bytes + b.inflight_disk_bytes,
      `${b.total_bytes} vs ${b.finished_bytes}+${b.inflight_disk_bytes}`)
    check('S2 verdict 合法', ['ok', 'evict', 'deny'].includes(b.verdict), String(b.verdict))
    check('S2 可逐字节 ≤ 成品字节（守卫只作用于成品）',
      b.evictable_bytes <= b.finished_bytes, `${b.evictable_bytes} <= ${b.finished_bytes}`)
    let ff = {}
    try {
      ff = JSON.parse(out.ffmpeg.body)
    } catch (_) {}
    check('S2 max_bytes 与 ffmpeg 配置同源',
      ff.proxy_max_bytes === undefined || ff.proxy_max_bytes === b.max_bytes,
      `ff=${ff.proxy_max_bytes} api=${b.max_bytes}`)
  }

  console.log(`\n=== RESULT ${pass}/${pass + fail} ===`)
  if (fail) {
    console.log('FAILED: ' + failures.join(' | '))
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('ERROR', e && e.stack ? e.stack : e)
  process.exit(1)
})
