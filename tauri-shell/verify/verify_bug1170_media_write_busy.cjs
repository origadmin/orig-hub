#!/usr/bin/env node
'use strict'
/**
 * BUG-1170 验收：重归挂图撞 SQLite 写锁时不得把裸 `database is locked` 500 给用户。
 *
 * 判据：
 *  A 静态：写事务有有界退避重试；重试耗尽返回 503 + code=media-write-busy；
 *          两个重归写端点成功后广播 media-changed。
 *  B 真并发：cargo test 真实持锁 380ms，Store 连接短 busy_timeout → 第一次必失败，
 *            重试后整事务成功且挂图真读回。
 *  T 反向突变：删重试 / 删 503 映射 / 删事件广播，静态门必须判红。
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

function staticGate() {
  console.log('\n[A 静态门：重试 + 稳定错误 + 缓存失效事件]')
  const media = fs.readFileSync(MEDIA_RS, 'utf8')
  const routes = fs.readFileSync(ROUTES_RS, 'utf8')
  ok('A1 挂图写事务经 retry_busy 包裹',
    /Self::retry_busy\("attach-images"/.test(media)
    && /async fn attach_episode_images_once/.test(media))
  ok('A2 move-to-slot 同样经 retry_busy 包裹（同批链路）',
    /Self::retry_busy\("move-to-slot"/.test(media)
    && /async fn move_item_to_slot_once/.test(media))
  ok('A3 COMMIT 失败也 ROLLBACK（不留悬挂事务持锁）',
    /match self\.conn\.execute\("COMMIT", \(\)\)\.await[\s\S]{0,260}?Err\(e\) => \{\s*let _ = self\.conn\.execute\("ROLLBACK", \(\)\)\.await/.test(media))
  ok('A4 锁耗尽 → 503 + code=media-write-busy',
    /StatusCode::SERVICE_UNAVAILABLE,[\s\S]{0,80}"media-write-busy"/.test(routes))
  ok('A5 锁文案不含 SQLite 原文',
    /媒体库正在写入，请稍后重试本次操作/.test(routes))
  const emitCount = (routes.match(/emit_media_changed\(/g) || []).length
  ok('A6 move-to-slot / attach-images 成功后广播 media-changed',
    emitCount >= 3 && /"action": "move-to-slot"/.test(routes) && /"action": "attach-images"/.test(routes),
    `emitCount=${emitCount}`)

  const noRetry = media.replace('Self::retry_busy("attach-images"', 'Self::NO_SUCH_RETRY("attach-images"')
  ok('T1 反向突变「去掉挂图重试」被 A1 判红',
    noRetry !== media && !/Self::retry_busy\("attach-images"/.test(noRetry))
  const noCode = routes.replace('"media-write-busy"', '"x"')
  ok('T2 反向突变「去掉稳定 code」被 A4 判红',
    noCode !== routes && !/"media-write-busy"/.test(noCode))
  const noEvent = routes.replace(/"action": "attach-images"/, '"action": "x"')
  ok('T3 反向突变「删挂图事件广播」被 A6 判红',
    noEvent !== routes && !/"action": "attach-images"/.test(noEvent))
}

function concurrencyGate() {
  console.log('\n[B 真并发门：第二连接持锁 → 重试后成功读回]')
  const r = spawnSync('cargo', [
    'test', '-p', 'orig-media', '--lib',
    'attach_episode_images_retries_sqlite_busy_bug1170', '--', '--nocapture',
  ], { cwd: ENGINE, encoding: 'utf8', timeout: 600000 })
  const out = (r.stdout || '') + (r.stderr || '')
  ok('B1 真实写锁竞争测试通过', r.status === 0, out.split('\n').slice(-8).join(' | '))
  ok('B2 断言「重试确实发生」（不是一路无锁假绿）',
    /attach-images sqlite busy, retry/.test(out),
    (out.match(/attach-images sqlite busy, retry[^\n]*/g) || []).join(' ; '))
}

staticGate()
concurrencyGate()
console.log(`\nTOTAL ${pass} pass / ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
