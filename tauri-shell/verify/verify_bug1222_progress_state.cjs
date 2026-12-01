'use strict'
/**
 * BUG-1222 判据：活体进度不再有双真源。
 *
 * P1–P2：DownloadTask 持有真实「最近进度时点」，活动视图不再用 added_at 冒充。
 * P3–P5：2s 哨兵只在字节真增长时写 downloading + error=None，终态前退场。
 * P6–P7：解析超时回退原生直连，非超时失败仍 fail-closed（BUG-562 边界不破）。
 * --teeth：把旧形态装回内存副本，对应判据必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const F = {
  state: path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs'),
  activity: path.join(ROOT, 'download-engine/crates/orig-daemon/src/activity.rs'),
  routes: path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs'),
}
const raw = Object.fromEntries(Object.entries(F).map(([k, v]) => [k, fs.readFileSync(v, 'utf8')]))

/** 只截 spawn_task 函数体；同名模式可能在别处出现。 */
function spawnBody(s) {
  const i = s.indexOf('fn spawn_task(')
  if (i < 0) return ''
  const tail = s.slice(i)
  const end = tail.indexOf('\n}\n')
  return end < 0 ? tail : tail.slice(0, end)
}

/** 只截解析响应分类函数 + 超时助手。 */
function classifyBody(s) {
  const i = s.indexOf('fn classify_ytdlp_resolve_response(')
  if (i < 0) return ''
  return s.slice(i, s.indexOf('\nasync fn add(', i))
}

const checks = [
  {
    id: 'P1',
    name: 'DownloadTask 自带 updated_at / progress_bytes 两个原子真源',
    ok: () => {
      const s = raw.state
      const i = s.indexOf('pub struct DownloadTask {')
      const b = s.slice(i, i + 2200)
      return /updated_at:\s*Arc<AtomicI64>/.test(b)
        && /progress_bytes:\s*Arc<AtomicU64>/.test(b)
        && /AtomicI64, AtomicU32, AtomicU64/.test(s)
    },
  },
  {
    id: 'P2',
    name: '活动视图活体行用 dt.updated_at，不再拿 added_at 冒充更新时间',
    ok: () => {
      const s = raw.activity
      const i = s.indexOf('pub async fn engine_rows(')
      const b = s.slice(i, i + 2600)
      return /updated_at:\s*dt\.updated_at\.load\(/.test(b)
        && !/updated_at:\s*dt\.added_at/.test(b)
    },
  },
  {
    id: 'P3',
    name: 'spawn_task 有 2s 哨兵，且只认当前句柄（重试换句柄即退场）',
    ok: () => {
      const b = spawnBody(raw.routes)
      return /tokio::time::interval\(Duration::from_secs\(2\)\)/.test(b)
        && /Arc::ptr_eq\(&dt\.task,\s*&task_w\)/.test(b)
        && /_ => break/.test(b)
        && /prog\.downloaded <= dt\.progress_bytes\.load/.test(b)
    },
  },
  {
    id: 'P4',
    name: '哨兵写 downloading + 清旧 error + bump updated_at；暂停/取消不写',
    ok: () => {
      const b = spawnBody(raw.routes)
      return /AppState::record_of\(\s*dt,\s*ST_DOWNLOADING,/.test(b)
        && /task_w\.control\.paused\.load/.test(b)
        && /task_w\.control\.cancel\.is_cancelled\(\)/.test(b)
        && /dt\.updated_at\.store\(now, Ordering::Relaxed\)/.test(b)
        && /None,\s*None,\s*\)\s*\n\s*\}\;/.test(b)
    },
  },
  {
    id: 'P5',
    name: '哨兵在终态落库前 abort + await，不与终态写入竞态',
    ok: () => {
      const b = spawnBody(raw.routes)
      const ab = b.indexOf('watcher.abort()')
      const aw = b.indexOf('let _ = watcher.await')
      const terminal = b.indexOf('let terminal = {')
      return ab >= 0 && aw > ab && terminal > aw
    },
  },
  {
    id: 'P6',
    name: '超时解析回退原生直连，且保留 BUG-562 非超时 fail-closed 边界',
    ok: () => {
      const b = classifyBody(raw.routes)
      return /fn is_resolver_timeout\(/.test(b)
        && /lower\.contains\("timed out"\)/.test(b)
        && /if is_resolver_timeout\(&reason\) \{\s*Ok\(None\)/.test(b)
        && /Err\(reason\)/.test(b)
        && /resolver_read_timeout_falls_back_bug1222/.test(raw.routes)
    },
  },
  {
    id: 'P7',
    name: '两条任务构造路径都初始化活体时间（不回退到 added_at）',
    ok: () => {
      const b = raw.routes
      const n = (b.match(/updated_at:\s*Arc::new\(AtomicI64::new\((rec\.updated_at|added_at)\)\)/g) || []).length
      const m = (b.match(/progress_bytes:\s*Arc::new\(AtomicU64::new\(0\)\)/g) || []).length
      return n >= 2 && m >= 2
    },
  },
]

const teeth = [
  {
    id: 'T-P1', target: 'P1', mutate: (c) => ({
      ...c,
      state: c.state.replace('    pub updated_at: Arc<AtomicI64>,\n', ''),
    }),
  },
  {
    id: 'T-P2', target: 'P2', mutate: (c) => ({
      ...c,
      activity: c.activity.replace('updated_at: dt.updated_at.load(std::sync::atomic::Ordering::Relaxed),', 'updated_at: dt.added_at,'),
    }),
  },
  {
    id: 'T-P3', target: 'P3', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('Some(dt) if Arc::ptr_eq(&dt.task, &task_w) => dt,\n                        _ => break,', 'Some(dt) => dt,\n                        _ => break,'),
    }),
  },
  {
    id: 'T-P4', target: 'P4', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('                        ST_DOWNLOADING,\n                        prog.total,\n                        prog.downloaded,\n                        now,\n                        None,\n                        None,', '                        ST_PAUSED,\n                        prog.total,\n                        prog.downloaded,\n                        now,\n                        dt.error.lock().await.clone(),\n                        None,'),
    }),
  },
  {
    id: 'T-P5', target: 'P5', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('        watcher.abort();\n        let _ = watcher.await;\n', ''),
    }),
  },
  {
    id: 'T-P6', target: 'P6', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('            if is_resolver_timeout(&reason) {\n                Ok(None)\n            } else {\n                Err(reason)\n            }', '            Err(reason)'),
    }),
  },
  {
    id: 'T-P7', target: 'P7', mutate: (c) => ({
      ...c,
      routes: c.routes.replace('            updated_at: Arc::new(AtomicI64::new(added_at)),\n', '            updated_at: Arc::new(AtomicI64::new(0)),\n')
        .replace('        updated_at: Arc::new(AtomicI64::new(rec.updated_at)),\n', '        updated_at: Arc::new(AtomicI64::new(rec.added_at)),\n'),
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
  console.log(`verify_bug1222_progress_state: ${results.length - failed.length}/${results.length}`)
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
console.log(`verify_bug1222_progress_state teeth: ${all ? 'all teeth pass' : 'toothless'}`)
process.exit(all ? 0 : 1)
