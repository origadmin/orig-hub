#!/usr/bin/env node
'use strict'
/**
 * BUG-1393 验收：媒体库把 E3 改成 PT 后，按规则入库正确的 main 正片 3，
 * 必须升主入 E3，原 PT 降备用；不得让 PT 继续占主位、正片沦为备用
 * （那样 API 报 pt ⇒ 前端 mainEps 过滤掉 E3 ⇒ 用户看到「3 全入 PT」）。
 *
 * 根因：BUG-1172 的 content_type 升主只写在手动重归 move_item_in_tx，
 * 入库落位路径（append_episodes_ranged 撞号并入 / append_slot 显式编号）
 * 没有 content_type 维度，auto_pick_primary_on 只看 verdict/height ⇒ 正片永不升主。
 *
 * 判据：
 *  A 静态：content_type 纳入选主唯一真源 auto_pick_primary_on（is_extra 首键）；
 *          append_episodes_ranged 撞号并入后立即 auto_pick_primary；
 *          BUG-1172 / BUG-1350 既有语义不回退。
 *  B 单测：cargo test -p orig-media --lib（有界并发）含 bug1393 两条证红→复绿
 *          + bug1172 / BUG-1350 回归 + 全量 0 失败。
 *  T 反向：装回旧选主键 / 去掉撞号后 auto_pick_primary / 去掉 SQL content_type 派生
 *          ⇒ A 静态门必红。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const ENGINE = path.resolve(ROOT, '..', 'download-engine')
const MEDIA_RS = path.join(ENGINE, 'crates/orig-media/src/media.rs')
const ROUTES_RS = path.join(ENGINE, 'crates/orig-media/src/routes.rs')
let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS ${name}${detail ? '  ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? '  ' + detail : ''}`) }
}

function checks(media, routes) {
  const mergeBody = media.slice(
    media.indexOf('BUG-867：单集声明区间'),
    media.indexOf('声明区间完整空闲才落声明位'))
  const onBody = media.slice(
    media.indexOf('pub async fn auto_pick_primary_on'),
    media.indexOf('impl Store {'))
  return {
    A1: /pub struct CleanSourceCandidate \{[\s\S]{0,400}pub is_extra: bool/.test(media),
    A2: /fn clean_source_key\(c: &CleanSourceCandidate\) -> \(u8, u8, i64, i64, i64\) \{[\s\S]{0,120}\(c\.is_extra as u8, clean_source_tier\(c\.verdict\)/.test(media),
    A3: /pub fn clean_source_strictly_better\(a: &CleanSourceCandidate, b: &CleanSourceCandidate\) -> bool \{[\s\S]{0,120}if a\.is_extra != b\.is_extra \{\s*return !a\.is_extra;\s*\}/.test(media),
    A4: /COALESCE\(i\.content_type, 'main'\) != 'main' THEN 1 ELSE 0 END/.test(media)
      && /is_extra: r\.get::<i64>\(4\)\? != 0/.test(media),
    A5: /if locked == 1 \{\s*return Ok\(false\)/.test(onBody)
      && /!clean_source_strictly_better\(&best, &current\)/.test(onBody)
      && /INSERT INTO media_episode_source \(episode_id, item_id, created_at\) VALUES \(\?1, \?2, \?3\)/.test(onBody)
      && /params!\[episode_id, current_id, now_secs\(\)\]/.test(onBody),
    A6: /attach_episode_source\(ep_id, \*id\)\.await\.is_ok\(\)/.test(mergeBody)
      && mergeBody.indexOf('auto_pick_primary(ep_id)') > mergeBody.indexOf('attach_episode_source(ep_id, *id)'),
    A7: /let promote = occupant_is_extra && moving_is_main && ts_item != item_id/.test(media),
    A8: /auto_pick_primary\(ep_id\)/.test(routes),
  }
}

function staticGate(media, routes) {
  console.log('\n[A 静态门：content_type 纳入选主唯一真源]')
  const c = checks(media, routes)
  ok('A1 CleanSourceCandidate 带 is_extra 维度（content_type != main）', c.A1)
  ok('A2 clean_source_key 以 is_extra 为首键（正片优先于附带内容）', c.A2)
  ok('A3 clean_source_strictly_better 正片严格压过附带内容', c.A3)
  ok('A4 auto_pick_primary_on SQL 从 media_item.content_type 派生 is_extra', c.A4)
  ok('A5 auto_pick_primary_on 保持 locked 短路 + 严格更优才切 + 旧主留备用', c.A5)
  ok('A6 append_episodes_ranged 撞号并入后立即 auto_pick_primary', c.A6)
  ok('A7 BUG-1172 手动重归升主语义保留（不回退）', c.A7)
  ok('A8 显式编号撞号并入仍调 auto_pick_primary', c.A8)
  return c
}

function teethGate(media, routes) {
  console.log('\n[T 反向变异：装回旧实现必红]')
  const oldKey = media.replace(
    'fn clean_source_key(c: &CleanSourceCandidate) -> (u8, u8, i64, i64, i64) {\n    (c.is_extra as u8, clean_source_tier(c.verdict), -c.height.max(0), c.created_at, c.item_id)',
    'fn clean_source_key(c: &CleanSourceCandidate) -> (u8, i64, i64, i64) {\n    (clean_source_tier(c.verdict), -c.height.max(0), c.created_at, c.item_id)')
  ok('T1 装回旧 clean_source_key（无 content_type 首键）必红',
    oldKey !== media && !checks(oldKey, routes).A2)

  const noMergePick = media.replace(
    'let _ = self.auto_pick_primary(ep_id).await;\n                            continue;',
    'continue;')
  ok('T2 去掉 append_episodes_ranged 撞号后 auto_pick_primary 必红',
    noMergePick !== media && !checks(noMergePick, routes).A6)

  const noSqlCt = media.replace(
    "COALESCE(i.content_type, 'main') != 'main' THEN 1 ELSE 0 END",
    '0 END')
  ok('T3 去掉 SQL content_type 派生必红',
    noSqlCt !== media && !checks(noSqlCt, routes).A4)
}

function unitGate() {
  console.log('\n[B 单测门：真 SQLite 落位升主 + 回归（有界并发）]')
  const before = pass
  const r = spawnSync('cargo', ['test', '-p', 'orig-media', '--lib',
    '--', '--test-threads=2'],
    { cwd: ENGINE, encoding: 'utf8', timeout: 600000 })
  const out = (r.stdout || '') + (r.stderr || '')
  // 判据以测试实数为准：Windows 上 libsql 在测试进程退出阶段偶发
  // STATUS_ACCESS_VIOLATION（首轮证红已实证），进程退出码非 0 不能替代
  // `test result: ok. N passed; 0 failed` 与各条 `... ok` 真实行为。
  ok('B1 bug1393 两条单测通过（Append 路径 + 显式编号路径升主）',
    /test media::tests::bug1393_append_episodes_ranged_promotes_main_over_pt \.\.\. ok/.test(out)
    && /test media::tests::bug1393_explicit_numbering_promotes_main_over_pt \.\.\. ok/.test(out))
  ok('B2 bug1172 两条单测保留（手动重归升主不回退）',
    /test media::tests::bug1172_main_promotes_over_extra_content_occupant \.\.\. ok/.test(out)
    && /test media::tests::bug1172_main_over_main_still_becomes_secondary \.\.\. ok/.test(out))
  ok('B3 BUG-1350 auto_pick_primary 择优/锁语义保留',
    /test media::tests::auto_pick_primary_on_switches_by_verdict_bug1350 \.\.\. ok/.test(out)
    && /test media::tests::auto_pick_primary_lock_and_equals_bug1350 \.\.\. ok/.test(out))
  ok('B4 全量单测 0 失败且无编译错误',
    /test result: ok\. \d+ passed; 0 failed/.test(out)
    && !/test result: FAILED/.test(out) && !/^error\[/m.test(out),
    out.split('\n').filter(l => l.startsWith('test result:')).join(' | '))
  return pass === before + 4
}

const media = fs.readFileSync(MEDIA_RS, 'utf8')
const routes = fs.readFileSync(ROUTES_RS, 'utf8')
staticGate(media, routes)
teethGate(media, routes)
const unitOk = unitGate()
console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
process.exit(fail === 0 && unitOk ? 0 : 1)
