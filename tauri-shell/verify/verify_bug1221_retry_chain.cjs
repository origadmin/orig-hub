'use strict'
/**
 * BUG-1221 判据：重试链不再被探测阻断，状态/错误一次落库，前端不吞失败。
 *
 * B1–B4：后端 requeue 的降级、单写与句柄顺序。
 * B5–B7：两个调用方的目标状态语义（retry=清错误 / recover=留原因），无二次写。
 * B8–B9：前端失败可见 + i18n 文案落地。
 * --teeth：把旧形态装回内存副本，对应判据必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const F = {
  routes: path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs'),
  store: path.join(ROOT, 'tauri-shell/src/store/useStore.ts'),
  zh: path.join(ROOT, 'tauri-shell/src/i18n/locales/zh-CN.json'),
  en: path.join(ROOT, 'tauri-shell/src/i18n/locales/en-US.json'),
}
const raw = Object.fromEntries(Object.entries(F).map(([k, v]) => [k, fs.readFileSync(v, 'utf8')]))

/** 只截取 requeue 函数体，避免同名模式误命中别处。 */
function requeueBody(s) {
  const i = s.indexOf('async fn requeue(')
  if (i < 0) return ''
  const tail = s.slice(i)
  const end = tail.indexOf('\n}\n')
  return end < 0 ? tail : tail.slice(0, end)
}

function retryBody(s) {
  const i = s.indexOf('async fn retry_one(')
  if (i < 0) return ''
  const tail = s.slice(i)
  const end = tail.indexOf('\n}\n')
  return end < 0 ? tail : tail.slice(0, end)
}

const checks = [
  {
    id: 'B1',
    name: 'requeue 由调用方传目标状态与清错标记（不再内部回写 rec.status）',
    ok: () => {
      const b = requeueBody(raw.routes)
      return /target_status:\s*&str/.test(b)
        && /clear_error:\s*bool/.test(b)
        && !/set_task_status\(&rec\.id,\s*&rec\.status\)/.test(b)
    },
  },
  {
    id: 'B2',
    name: 'probe 失败降级：保留 scheme 校验，用保守 metadata 继续入队',
    ok: () => {
      const b = requeueBody(raw.routes)
      return /match probe_url\(st,\s*&rec\.url, proxy\.as_ref\(\)\)\.await/.test(b)
        && /Err\(e\)\s*=>\s*\{/.test(b)
        && /find_by_scheme\(&scheme\)/.test(b)
        && /supports_range:\s*false/.test(b)
        && /continue with conservative metadata/.test(b)
        && /probe_url\(st,\s*&rec\.url, proxy\.as_ref\(\)\)\.await\?/.test(b) === false
    },
  },
  {
    id: 'B3',
    name: '状态与 error 一次落库：retry 清旧错误，恢复保留中断原因',
    ok: () => {
      const b = requeueBody(raw.routes)
      return /let mut persisted = rec\.clone\(\)/.test(b)
        && /persisted\.status = target_status\.to_string\(\)/.test(b)
        && /if clear_error \{\s*persisted\.error = None;\s*\}/.test(b)
        && /st\.persist\(&persisted\)\.await/.test(b)
    },
  },
  {
    id: 'B4',
    name: '句柄先插后 spawn：终态写入必须认得出自己的任务',
    ok: () => {
      const b = requeueBody(raw.routes)
      const insert = b.indexOf('st.tasks.lock().await.insert(rec.id.clone(), dt)')
      const spawn = b.indexOf('spawn_task(st, rec.id.clone(), task)')
      return insert >= 0 && spawn >= 0 && insert < spawn
    },
  },
  {
    id: 'B5',
    name: 'retry_one 传 downloading + true，且不再二次写状态',
    ok: () => {
      const b = retryBody(raw.routes)
      return /requeue\(&st,\s*&rec,\s*crate::task_store::ST_DOWNLOADING,\s*true\)/.test(b)
        && !/set_task_status\(/.test(b)
    },
  },
  {
    id: 'B6',
    name: '恢复路径传 rec.status + false（中断原因不被抹掉）',
    ok: () => /requeue\(st,\s*&rec,\s*&rec\.status,\s*false\)/.test(raw.routes),
  },
  {
    id: 'B7',
    name: 'retry_one 在 requeue 前保留「活体任务不重复入队」闸',
    ok: () => /contains_key\(&id\)/.test(retryBody(raw.routes)),
  },
  {
    id: 'B8',
    name: '前端 retry 捕获失败并上报真实原因，不再静默吞 502',
    ok: () => {
      const m = raw.store.match(/retry:\s*async \(id\) => \{[\s\S]*?\n  \},/)
      if (!m) return false
      const b = m[0]
      return /try \{/.test(b)
        && /catch \(e\)/.test(b)
        && /setError\(t\('download\.retryFailed', \{ reason:/.test(b)
        && /apiRetryDownload\(id\)/.test(b)
    },
  },
  {
    id: 'B9',
    name: '两种语言都有 download.retryFailed 文案',
    ok: () => /"download\.retryFailed":/.test(raw.zh) && /"download\.retryFailed":/.test(raw.en),
  },
]

const teeth = [
  {
    id: 'T-B1', target: 'B1', mutate: (c) => ({
      ...c,
      routes: c.routes
        .replace('    target_status: &str,\n    clear_error: bool,\n', '')
        .replace('    // BUG-1221：状态与 error 一次落库', '    st.set_task_status(&rec.id, &rec.status).await;\n    // BUG-1221：状态与 error 一次落库'),
    }),
  },
  {
    id: 'T-B2', target: 'B2', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('let (proto, parsed, meta) = match probe_url(st, &rec.url, proxy.as_ref()).await {', 'let (proto, parsed, meta) = probe_url(st, &rec.url, proxy.as_ref()).await?; let _unused = 0; if false {'),
    }),
  },
  {
    id: 'T-B3', target: 'B3', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('        persisted.error = None;', '        persisted.error = rec.error.clone();'),
    }),
  },
  {
    id: 'T-B4', target: 'B4', mutate: (c) => ({
      ...c,
      routes: c.routes
        .replace('    st.tasks.lock().await.insert(rec.id.clone(), dt);\n    spawn_task(st, rec.id.clone(), task);', '    spawn_task(st, rec.id.clone(), task);\n    st.tasks.lock().await.insert(rec.id.clone(), dt);'),
    }),
  },
  {
    id: 'T-B5', target: 'B5', mutate: (c) => ({
      ...c,
      routes: c.routes
        .replace('requeue(&st, &rec, crate::task_store::ST_DOWNLOADING, true)', 'requeue(&st, &rec)')
        .replace('    // `resume: false` 不是冗余', '    st.set_task_status(&rec.id, crate::task_store::ST_DOWNLOADING).await;\n    // `resume: false` 不是冗余'),
    }),
  },
  {
    id: 'T-B6', target: 'B6', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('requeue(st, &rec, &rec.status, false)', 'requeue(st, &rec)'),
    }),
  },
  {
    id: 'T-B8', target: 'B8', mutate: (c) => ({
      ...c,
      store: c.store.replace("      get().setError(t('download.retryFailed', { reason: e instanceof Error ? e.message : String(e) }))", "      console.warn(e)"),
    }),
  },
  {
    id: 'T-B9', target: 'B9', mutate: (c) => ({
      ...c,
      en: c.en.replace(/  "download\.retryFailed":[^\n]*\n/, ''),
    }),
  },
]

function run() {
  return checks.map((c) => {
    let ok = false
    try { ok = c.ok() } catch { ok = false }
    return { id: c.id, name: c.name, ok }
  })
}

if (!process.argv.includes('--teeth')) {
  const results = run()
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1221_retry_chain: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let all = true
for (const t of teeth) {
  const backup = { ...raw }
  let ok = false
  try {
    Object.assign(raw, t.mutate({ ...raw }))
    const check = checks.find((c) => c.id === t.target)
    ok = !check.ok()
  } catch { ok = true }
  Object.assign(raw, backup)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
  if (!ok) all = false
}
console.log(`verify_bug1221_retry_chain teeth: ${all ? 'all teeth pass' : 'toothless'}`)
process.exit(all ? 0 : 1)
