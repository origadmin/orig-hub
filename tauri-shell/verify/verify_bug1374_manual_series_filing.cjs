#!/usr/bin/env node
/**
 * BUG-1374：缓存入库无法归入手动创建的已有剧集（source_key IS NULL）。
 * 用户裁定：媒体库里**存在**的剧集都必须能作为入库目标；手动创建不是拒绝理由。
 *
 * 判据（静态 + 反向变异）：
 *   F1 剧集选择列表不再按 filingKey 禁用按钮
 *   F2 列表不再出现「手动创建 · 不可归入 / not filable」文案
 *   F3 预选（记忆/同名）不再过滤掉无 filingKey 的剧集
 *   F4 submit 不再以 `!chosen.filingKey` 拒绝提交
 *   F5 列表行对任何剧集都显示集数与更新时间（不再用手动创建文案顶掉）
 *   B1 后端入队不再对手动剧集返回 422（no filing key）
 *   B2 手动剧集按 id 钉住归档目标（series-id:<id>）
 *   B3 worker ensure_series 识别按 id 钉住的目标：存在即直接用，缺失即阻断不另建
 *   B4 有 filingKey 的剧集仍走 source_key 反查（旧路径不得被删）
 *   ST 反向变异：装回旧实现（disabled/不可归入/预选过滤/submit 守卫/422）必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
const TG = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
const ROUTES = path.join(ROOT, 'download-engine', 'crates', 'orig-media', 'src', 'routes.rs')
let pass = 0
const fails = []
const ok = (n, c, d) => { if (c) { pass++; console.log(`  PASS ${n}`) } else { fails.push(n); console.log(`  FAIL ${n}${d ? ' :: ' + d : ''}`) } }
function strip(s) {
  // 只去 JSX 块注释与整行注释，绝不用非贪婪跨行块注释吞掉代码（曾把整个 impl 吞没）。
  return s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

function seriesBlock(src) {
  const c = strip(src)
  const i = c.indexOf('data-testid="tg-filter-cache-series"')
  if (i < 0) return ''
  return c.slice(Math.max(0, i - 1200), i + 1600)
}
function judgeFront(src) {
  const c = strip(src)
  const b = seriesBlock(src)
  const pre = c.slice(c.indexOf('loadSeriesCatalog()'), c.indexOf('loadSeriesCatalog()') + 900)
  const submitAt = c.indexOf('const submit = async')
  const sub = submitAt >= 0 ? c.slice(submitAt, submitAt + 2200) : ''
  return {
    f1: b !== '' && !/disabled=\{[^}]*filingKey[^}]*\}/.test(b) && !/notFilable\s*=\s*!s\.filingKey/.test(b),
    f2: b !== '' && !/手动创建\s*·\s*不可归入|不可归入|not filable|cannot be filed|Manually created series has no filing key/.test(b),
    f3: pre !== '' && !/filter\(\(r\)\s*=>\s*!!r\.filingKey\)/.test(pre) && /const pick = mem \?\? same/.test(pre),
    f4: sub !== '' && !/if\s*\(\s*!chosen\.filingKey\s*\)/.test(sub) && /seriesId:\s*chosen\.id/.test(sub),
    f5: b !== '' && !/\{notFilable \?/.test(b) && /episodeCount/.test(b) && /fmtTime\(s\.updatedAt\)/.test(b),
  }
}
function judgeBack(src) {
  const c = strip(src)
  const enqAt = c.indexOf('pub(crate) async fn enqueue_cache_task_core')
  const enq = enqAt >= 0 ? c.slice(enqAt, enqAt + 6500) : ''
  const ensAt = c.indexOf('async fn ensure_series(&mut self')
  const ens = ensAt >= 0 ? c.slice(ensAt, ensAt + 5000) : ''
  return {
    b1: enq !== '' && !/has no filing key \(created manually\)/.test(enq) && !/StatusCode::UNPROCESSABLE_ENTITY,\s*&format!\(\s*"series \{sid\} has no filing key/.test(enq),
    b2: /series-id:/.test(c) && /series_filing_key\(sid\)/.test(enq)
      && /Ok\(Some\(_\)\)\s*=>\s*filing_key\s*=\s*Some\(pinned_series_key\(sid\)\)/.test(enq),
    b3: ens !== '' && /(series-id:|PINNED_SERIES_ID_PREFIX)/.test(ens)
      && /parse_pinned_series_key\(/.test(ens) && /series_filing_key\(/.test(ens)
      && /series_blocked\s*=\s*true/.test(ens),
    b4: /find_series_by_source_key\(filing\)/.test(ens),
  }
}
function staticGates() {
  console.log('\n[S] 静态契约')
  const jf = judgeFront(fs.readFileSync(TG, 'utf8'))
  ok('F1 列表不再按 filingKey 禁用按钮', jf.f1)
  ok('F2 列表无「手动创建 · 不可归入」文案', jf.f2)
  ok('F3 预选不再过滤无 filingKey 剧集', jf.f3)
  ok('F4 submit 不再以 !chosen.filingKey 拒绝', jf.f4)
  ok('F5 行信息对任意剧集都显示集数/时间', jf.f5)
  const jb = judgeBack(fs.readFileSync(ROUTES, 'utf8'))
  ok('B1 后端入队不再对手动剧集 422', jb.b1)
  ok('B2 手动剧集按 series-id:<id> 钉住目标', jb.b2)
  ok('B3 worker 按 id 钉住目标并缺失阻断', jb.b3)
  ok('B4 有 filingKey 仍走 source_key 反查', jb.b4)
}
function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const oldFront = `
    loadSeriesCatalog().then((rows) => { const filing = rows.filter((r) => !!r.filingKey); const mem = memoryTitle ? filing.find((r) => r.title === memoryTitle) : undefined; const same = filing.find((r) => r.title === defaultName.trim()); const pick = mem ?? same })
    visible.map((s) => { const notFilable = !s.filingKey; return <button disabled={notFilable} data-testid="tg-filter-cache-series" title="手动创建的剧集，没有可归档的键，无法归入">
      <span>{notFilable ? '手动创建 · 不可归入' : <>{s.episodeCount} 集 · {fmtTime(s.updatedAt)}</>}</span></button> })
    const submit = async () => { if (!chosen.filingKey) { setErr('该剧集是手动创建的，没有可归档的键，无法归入'); return } props.onSubmit({ seriesId: chosen.id }) }`
  const newFront = `
    loadSeriesCatalog().then((rows) => { const mem = memoryTitle ? rows.find((r) => r.title === memoryTitle) : undefined; const same = rows.find((r) => r.title === defaultName.trim()); const pick = mem ?? same })
    visible.map((s) => <button data-testid="tg-filter-cache-series">
      <span>{s.episodeCount} 集 · {fmtTime(s.updatedAt)}</span></button>)
    const submit = async () => { props.onSubmit({ seriesId: chosen.id }) }`
  const oldBack = `
    pub(crate) async fn enqueue_cache_task_core() { match st.store.series_filing_key(sid).await { Ok(Some(None)) => return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &format!("series {sid} has no filing key (created manually)"))) } }
    async fn ensure_series(&mut self) { if let Some(filing) = self.series_key { match st.store.find_series_by_source_key(filing).await { ... } } }`
  const newBack = `
    pub(crate) async fn enqueue_cache_task_core() { match st.store.series_filing_key(sid).await { Ok(Some(Some(k))) => filing_key = Some(k), Ok(Some(_)) => filing_key = Some(pinned_series_key(sid)) } }
    async fn ensure_series(&mut self) { if let Some(filing) = self.series_key { if filing.starts_with("series-id:") { let Some(sid) = parse_pinned_series_key(filing) else { self.series_blocked = true; return None }; match st.store.series_filing_key(sid).await { Ok(Some(_)) => return Some(sid), _ => { self.series_blocked = true; return None } } } match st.store.find_series_by_source_key(filing).await { ... } } }`
  const jOldF = judgeFront(oldFront), jNewF = judgeFront(newFront)
  const jOldB = judgeBack(oldBack), jNewB = judgeBack(newBack)
  ok('ST0 新实现全绿', Object.values(jNewF).every(Boolean) && Object.values(jNewB).every(Boolean))
  ok('ST1 旧前端（disabled/不可归入/预选过滤/submit 守卫）必红',
    !jOldF.f1 && !jOldF.f2 && !jOldF.f3 && !jOldF.f4 && !jOldF.f5)
  ok('ST2 旧后端（422 拒绝/无按 id 目标）必红',
    !jOldB.b1 && !jOldB.b2 && !jOldB.b3 && jOldB.b4)
  ok('ST3 只删旧路径（无 source_key 反查）也必红', !judgeBack(newBack.replace(/find_series_by_source_key\(filing\)[^}]*\}/, '')).b4)
}
function main() {
  if (process.argv[2] === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
