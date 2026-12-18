#!/usr/bin/env node
/**
 * M4 verifier-first gate for startup migration closure.
 *
 * Locks the contract already frozen in docs/design/specs/boot-stage-timing.md:
 * - album_group backfill has an app_setting one-time marker;
 * - the old correlated `channel_id || ':' || message_id` scan is gone;
 * - six named migrate sub-stages carry positive budgets;
 * - over-budget stages emit SLOW with stage/actual_ms/budget_ms/baseline;
 * - Store::open keeps t_open before media::migrate and the legacy bucket marker.
 *
 * Usage:
 *   node verify_startup_migration_gate.cjs            # static gate
 *   node verify_startup_migration_gate.cjs --self-test
 *   node verify_startup_migration_gate.cjs --teeth
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '../..')
const MEDIA_PATH = path.join(ROOT, 'download-engine/crates/orig-media/src/media.rs')
const STORE_PATH = path.join(ROOT, 'download-engine/crates/orig-media/src/store.rs')
const SPEC_PATH = path.join(ROOT, 'docs/design/specs/boot-stage-timing.md')
const MANIFEST_PATH = path.join(ROOT, 'tauri-shell/verify/MANIFEST.md')

const STAGES = [
  'core_ddl',
  'album_group_backfill',
  'dims_backfill',
  'legacy_alter_chain',
  'media_migrate_rebuild',
  'marker_backfills',
]
const SLOW_FIELDS = ['stage=', 'actual_ms=', 'budget_ms=', 'baseline=']

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

function sliceFrom(src, startToken, endToken) {
  const start = src.indexOf(startToken)
  if (start < 0) return ''
  const bodyStart = start + startToken.length
  const end = src.indexOf(endToken, bodyStart)
  return end < 0 ? src.slice(bodyStart) : src.slice(bodyStart, end)
}

function extractFn(src, fnName) {
  const re = new RegExp('(?:pub\\s+)?(?:async\\s+)?fn\\s+' + fnName + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  const open = src.indexOf('{', m.index)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    if (c === '}') {
      depth--
      if (depth === 0) return src.slice(open, i + 1)
    }
  }
  return ''
}

function hasCorrelatedBackfill(body) {
  return /m\.channel_id\s*\|\|\s*':'?\s*\|\|\s*m\.message_id/i.test(body)
    || /EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+media_message/i.test(body)
}

function budgetBlock(media) {
  return sliceFrom(media, 'const BOOT_STAGE_BUDGETS', '];')
}

function contract(media, store, spec, manifest) {
  const helper = extractFn(media, 'backfill_item_album_group_once')
  const markerFn = extractFn(media, 'mark_mig_flag_done')
  const stageFn = extractFn(media, 'boot_migrate_stage')
  const budgets = budgetBlock(media)
  const storeOpen = extractFn(store, 'open')
  const tOpen = storeOpen.indexOf('let t_open = std::time::Instant::now()')
  const migrateCall = storeOpen.indexOf('crate::media::migrate(&conn).await?')
  const legacyDone = storeOpen.indexOf('boot("schema migrations done")')
  const albumStageCall = /boot_migrate_stage\(\s*"album_group_backfill"/.test(media)

  return {
    A1: /const\s+ALBUM_GROUP_BACKFILL_MIG:\s*&str\s*=\s*"mig\.album_group_backfill_v1"/.test(media),
    A2: helper.length > 0,
    A3: helper.includes('ALBUM_GROUP_BACKFILL_MIG') && /\breturn\s+Ok\(/.test(helper),
    A4: !hasCorrelatedBackfill(helper),
    A5: /SELECT\s+id,\s*ref\s+FROM\s+media_item/i.test(helper)
      && /FROM\s+media_message/i.test(helper)
      && /HashMap/.test(helper),
    A6: /UPDATE\s+media_item\s+SET\s+album_group\s*=\s*\?2[\s\S]*WHERE\s+id\s*=\s*\?1\s+AND\s+album_group\s+IS\s+NULL/i.test(helper),
    A7: /mark_mig_flag_done\(conn,\s*ALBUM_GROUP_BACKFILL_MIG\)/.test(helper)
      && /INSERT\s+OR\s+REPLACE\s+INTO\s+app_setting/i.test(markerFn),
    B1: STAGES.every((s) => budgets.includes('"' + s + '"')),
    B2: STAGES.every((s) => {
      const m = new RegExp('\\("' + s + '",\\s*(\\d+)\\)').exec(budgets)
      return !!m && Number(m[1]) > 0
    }),
    B3: stageFn.includes('[store][boot][stage]') && stageFn.includes('elapsed_ms=')
      && stageFn.includes('budget_ms='),
    B4: stageFn.includes('[store][boot][SLOW]') && SLOW_FIELDS.every((f) => stageFn.includes(f)),
    B5: tOpen >= 0 && migrateCall > tOpen && legacyDone > migrateCall,
    B6: albumStageCall && /skipped\s*=\s*\{/.test(media),
    C1: spec.includes('不变量 I3（M4）') && spec.includes('不变量 I4（M4）')
      && spec.includes('album_group_backfill') && spec.includes('skipped=1'),
    C2: manifest.includes('verify_startup_migration_gate.cjs'),
  }
}

function runGate(checks) {
  let pass = 0
  let fail = 0
  for (const [id, value] of Object.entries(checks)) {
    if (value) {
      pass++
      console.log('PASS ' + id)
    } else {
      fail++
      console.log('FAIL ' + id)
    }
  }
  return { pass, fail }
}

function selfTest() {
  console.log('--- self-test: contract checker against synthetic source ---')
  const goodMedia = `
const ALBUM_GROUP_BACKFILL_MIG: &str = "mig.album_group_backfill_v1";
const BOOT_STAGE_BUDGETS: &[(&str, u64)] = &[
  ("core_ddl", 200), ("album_group_backfill", 200), ("dims_backfill", 200),
  ("legacy_alter_chain", 200), ("media_migrate_rebuild", 200), ("marker_backfills", 200),
];
async fn boot_migrate_stage(stage: &str, started: Instant, detail: String) -> u64 {
  let actual_ms = started.elapsed().as_millis() as u64;
  let budget_ms = 200;
  eprintln!("[store][boot][stage] stage={stage} elapsed_ms={actual_ms} budget_ms={budget_ms} {detail}");
  if actual_ms > budget_ms {
    eprintln!("[store][boot][SLOW] stage={stage} actual_ms={actual_ms} budget_ms={budget_ms} baseline=migrate");
  }
  actual_ms
}
async fn mark_mig_flag_done(conn: &Connection, key: &str) -> libsql::Result<()> {
  conn.execute("INSERT OR REPLACE INTO app_setting (key, value) VALUES (?1, '1')", params![key]).await?;
  Ok(())
}
async fn backfill_item_album_group_once(conn: &Connection) -> libsql::Result<(bool, u64)> {
  let mut rows = stmt.query(params![ALBUM_GROUP_BACKFILL_MIG]).await?;
  if rows.next().await?.is_some() { return Ok((true, 0)); }
  let mut map: HashMap<String, i64> = HashMap::new();
  let stmt = conn.prepare("SELECT id, ref FROM media_item WHERE source = 'tg' AND album_group IS NULL").await?;
  let msg = conn.prepare("SELECT channel_id, message_id, group_id FROM media_message WHERE group_id IS NOT NULL").await?;
  conn.execute("UPDATE media_item SET album_group = ?2 WHERE id = ?1 AND album_group IS NULL", params![id, group]).await?;
  mark_mig_flag_done(conn, ALBUM_GROUP_BACKFILL_MIG).await?;
  Ok((false, 1))
}
fn migrate() {
  boot_migrate_stage(
    "album_group_backfill",
    t,
    format!("skipped={}", skipped),
  );
}
`
  const goodStore = `
fn open() {
  let t_open = std::time::Instant::now();
  crate::media::migrate(&conn).await?;
  boot("schema migrations done");
}
`
  const goodSpec = `不变量 I3（M4）\n不变量 I4（M4）\nalbum_group_backfill skipped=1`
  const goodManifest = 'verify_startup_migration_gate.cjs'

  const checks = contract(goodMedia, goodStore, goodSpec, goodManifest)
  const badCorrelated = goodMedia.replace('let mut map: HashMap<String, i64> = HashMap::new();', `let sql = "WHERE m.channel_id || ':' || m.message_id = i.ref AND EXISTS (SELECT 1 FROM media_message m)";`)
  const mutations = [
    ['S1 删除一次性标记键', goodMedia.replace('"mig.album_group_backfill_v1"', '"mig.wrong"'), 'A1'],
    ['S2 恢复相关子查询', badCorrelated, 'A4'],
    ['S3 删除 SLOW 行', goodMedia.replace('[store][boot][SLOW]', '[store][boot][INFO]'), 'B4'],
    ['S4 删除一个 stage 预算', goodMedia.replace('("marker_backfills", 200)', ''), 'B1'],
    ['S5 删除 skipped 明细', goodMedia.replace('format!("skipped={}", skipped)', 'String::new()'), 'B6'],
  ]
  let pass = 0
  let fail = 0
  const base = runGate(checks)
  if (base.fail === 0) {
    pass++
    console.log('PASS S0 synthetic good contract')
  } else {
    fail++
    console.log('FAIL S0 synthetic good contract')
  }
  for (const [name, media, key] of mutations) {
    const mutated = contract(media, goodStore, goodSpec, goodManifest)
    if (mutated[key] === false) {
      pass++
      console.log('PASS ' + name)
    } else {
      fail++
      console.log('FAIL ' + name)
    }
  }
  console.log('\nSELF-TEST ' + pass + '/' + (pass + fail) + ' PASS')
  return fail ? 1 : 0
}

function teeth(media, store, spec, manifest) {
  console.log('\n--- 反向变异：回退旧实现/删预算/删 SLOW 必须 FAIL ---')
  const cases = []
  const marker = /const\s+ALBUM_GROUP_BACKFILL_MIG:\s*&str\s*=\s*"mig\.album_group_backfill_v1"/.exec(media)
  if (marker) cases.push(['T1 一次性标记键被改回旧口径', contract(media.replace(marker[0], 'const ALBUM_GROUP_BACKFILL_MIG: &str = "mig.wrong"'), store, spec, manifest), 'A1'])
  const helper = extractFn(media, 'backfill_item_album_group_once')
  const oldSqlInjected = helper.replace(
    'let mut ref_groups: HashMap<String, i64> = HashMap::new();',
    'let _ = "m.channel_id || \':\' || m.message_id = i.ref AND EXISTS (SELECT 1 FROM media_message m)";',
  )
  cases.push(['T2 回填回退到相关子查询', contract(media.replace(helper, oldSqlInjected), store, spec, manifest), 'A4'])
  cases.push(['T3 删除 SLOW 检测', contract(media.replace('[store][boot][SLOW]', '[store][boot][INFO]'), store, spec, manifest), 'B4'])
  cases.push(['T4 删除子 stage 预算', contract(media.replace('("marker_backfills"', '("removed"'), store, spec, manifest), 'B1'])
  cases.push(['T5 删除 skipped 明细', contract(media.replace('skipped={} changed={}', 'changed={}'), store, spec, manifest), 'B6'])
  cases.push(['T6 把 t_open 挪到迁移之后', contract(media, store.replace('let t_open = std::time::Instant::now();\n', '').replace('boot("schema migrations done");', 'let t_open = std::time::Instant::now();\n        boot("schema migrations done");'), spec, manifest), 'B5'])

  let pass = 0
  let fail = 0
  for (const [name, mutated, key] of cases) {
    if (mutated[key] === false) {
      pass++
      console.log('PASS ' + name)
    } else {
      fail++
      console.log('FAIL ' + name)
    }
  }
  console.log('\nTEETH ' + pass + '/' + (pass + fail) + ' PASS')
  return fail ? 1 : 0
}

function main() {
  if (process.argv.includes('--self-test')) process.exit(selfTest())
  const media = read(MEDIA_PATH)
  const store = read(STORE_PATH)
  const spec = read(SPEC_PATH)
  const manifest = fs.existsSync(MANIFEST_PATH) ? read(MANIFEST_PATH) : ''
  const checks = contract(media, store, spec, manifest)
  const result = runGate(checks)
  let teethResult = { pass: 0, fail: 0 }
  if (process.argv.includes('--teeth')) {
    const rc = teeth(media, store, spec, manifest)
    process.exit(rc || (result.fail ? 1 : 0))
  }
  console.log('\nRESULT ' + result.pass + '/' + (result.pass + result.fail) + ' PASS')
  process.exit(result.fail ? 1 : 0)
}

main()
