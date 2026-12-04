#!/usr/bin/env node
'use strict'

/**
 * BUG-1284 验收（2026-12-05 用户三报）：
 *  1. bot 删除类服务回执完全不显示（不再弱化小字）；
 *  2. 相册展开区收进本卡外壳（children），不再作为兄弟节点脱离卡片；
 *  3. 入库动作 / 修正归属按登记态二选一（未入库只有入库，已入库只有修正）。
 *
 * 静态门 + 反向证伪：三处任一退回旧实现必须 FAIL + exit 1。
 * 真栈门：以 sandbox feed 的响应断言 registered 字段与排他渲染。
 *
 * Usage: node tauri-shell/verify/verify_bug1284_card_actions.cjs [--static]
 * Exit:  0 = 全通过；1 = 有失败（含 --teeth 的正确失败）
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const STATIC_ONLY = process.argv.includes('--static')

const checks = []
const skipped = []
function check(name, pass, detail) {
  checks.push({ name, pass })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}
/* 空库沙箱没有 feed 行：不能把 rows.every() 恒真当 PASS（always-green）。
   显式记 SKIP，字段语义由 S3 静态门 + cargo test bug1284_feed_registered 锁住。 */
function skip(name, detail) {
  skipped.push({ name, detail })
  console.log(`[verify] SKIP - ${name}${detail ? ' :: ' + detail : ''}`)
}

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
function inputs() {
  return {
    panel: read('tauri-shell/src/components/TgPanel.tsx'),
    card: read('tauri-shell/src/components/tg/TgMediaCard.tsx'),
    hit: read('tauri-shell/src/components/tg/TgHitUnit.tsx'),
    store: read('download-engine/crates/orig-media/src/store.rs'),
    types: read('tauri-shell/src/types.ts'),
  }
}
const BASE = inputs()

function staticChecks(d) {
  // S1：服务消息整条不渲染
  check('S1 服务回执命中即返回 null（完全不显示）',
    /unit\.length === 1 && unit\[0\]\.serviceMessage \? null :/.test(d.panel) &&
    !/data-testid="tg-service-message"/.test(d.panel))

  // S2：相册展开作为 children 收进外壳
  check('S2 相册展开区作为 children 传入 TgCardRow',
    /reingestTestId="tg-album-reingest"[\s\S]{0,200}?children=\{open \?/.test(d.panel) &&
    /border-t border-border-subtle\/50 pt-2/.test(d.panel) &&
    !/data-testid="tg-album-reingest"[\s\S]{0,60}?\/>\s*\{open \?/.test(d.panel))

  // S3：feed 后端同源带出 registered
  check('S3 feed 扫描 SQL 带 EXISTS registered（零 N+1）',
    /EXISTS \(SELECT 1 FROM media_item mi[\s\S]{0,200}?mi\.ref = media_message\.channel_id \|\| ':' \|\| media_message\.message_id\) AS registered/.test(d.store) &&
    /msg\.registered = r\.get::<i64>\(13\)\? != 0/.test(d.store) &&
    /#\[serde\(rename = "registered"\)\]\s*pub registered: bool/.test(d.store))

  // S4：三面按登记态二选一
  check('S4 频道流相册按 registered 排他',
    /const albumRegistered = items\.length > 0 && items\.every\(\(it\) => it\.registered === true\)/.test(d.panel) &&
    /showReingest=\{albumRegistered\}/.test(d.panel) &&
    /albumIngestPrimary = albumRegistered \?/.test(d.panel))
  check('S5 频道流单条按 registered 排他',
    /const ingestPrimary =\s*m\.registered === true \?/.test(d.panel) &&
    /showReingest=\{m\.registered === true\}/.test(d.panel))
  check('S6 共享模板支持 showReingest 开关',
    /showReingest\?: boolean/.test(d.card) &&
    /showReingest = true/.test(d.card) &&
    /\{showReingest \? \(\s*<TgCardReingestButton/.test(d.card) &&
    /showReingest/.test(d.hit))

  // S7：类型链贯通
  check('S7 前端 feed 模型带 registered 字段',
    /registered: m\.registered === true/.test(d.panel) &&
    /registered\?: boolean/.test(d.types))

  return [
    !/data-testid="tg-service-message"/.test(d.panel),
    /children=\{open \?/.test(d.panel),
    /showReingest=\{albumRegistered\}/.test(d.panel),
  ].every(Boolean)
}

/** 静默判据（供牙齿复用，不打印、不进 checks 计数）。 */
function silentChecks(d) {
  return [
    /unit\.length === 1 && unit\[0\]\.serviceMessage \? null :/.test(d.panel) &&
      !/data-testid="tg-service-message"/.test(d.panel),
    /reingestTestId="tg-album-reingest"[\s\S]{0,200}?children=\{open \?/.test(d.panel),
    /AS registered/.test(d.store) && /msg\.registered = r\.get::<i64>\(13\)/.test(d.store),
    /const albumRegistered = items\.length > 0 && items\.every\(\(it\) => it\.registered === true\)/.test(d.panel) &&
      /showReingest=\{albumRegistered\}/.test(d.panel),
    /const ingestPrimary =\s*m\.registered === true \?/.test(d.panel) &&
      /showReingest=\{m\.registered === true\}/.test(d.panel),
    /\{showReingest \? \(\s*<TgCardReingestButton/.test(d.card),
    /registered: m\.registered === true/.test(d.panel),
  ].every(Boolean)
}

function teeth() {
  let allRed = true
  for (const [name, d] of [
    ['T1 恢复服务消息弱化显示', { ...BASE, panel: BASE.panel.replace('unit.length === 1 && unit[0].serviceMessage ? null :', 'unit.length === 1 && unit[0].serviceMessage ? (<div data-testid="tg-service-message">x</div>) :') }],
    ['T2 恢复相册展开为兄弟节点', { ...BASE, panel: BASE.panel.replace('children={open ? (', '{/* old */}{open ? (') }],
    ['T3 恢复修正归属恒定显示', { ...BASE, card: BASE.card.replace('{showReingest ? (', '{true ? (') }],
    ['T4 去掉后端 registered 带出', { ...BASE, store: BASE.store.replace(' AS registered', ' AS ignored').replace('msg.registered = r.get::<i64>(13)? != 0;', 'msg.registered = false;') }],
    ['T5 相册退回字节态判据', { ...BASE, panel: BASE.panel.replace('const albumRegistered = items.length > 0 && items.every((it) => it.registered === true)', 'const albumRegistered = allDone') }],
  ]) {
    const passed = silentChecks(d)
    console.log(`[teeth] ${passed ? 'FAIL(expected red)' : 'OK(red as expected)'} - ${name}`)
    allRed = allRed && !passed
  }
  check('T* 五个反向变异全部被判红', allRed)
}

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = ''
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    }).on('error', reject)
  })
}

async function apiLive() {
  if (STATIC_ONLY) return
  const base = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
  /* TG 端点（monitor/*）在相邻端口：dev-services 约定 daemon+1。
     显式 ORIG_TG_URL 优先，避免硬编码 19787/32009。 */
  const tgBase = process.env.ORIG_TG_URL || base.replace(/:(\d+)$/, (_, p) => `:${Number(p) + 1}`)
  try {
    const health = await get(`${base}/health`)
    check('A1 daemon 在线', health.status === 200, `status=${health.status}`)
    // 取一个已同步频道，断言 feed 行带 registered 布尔
    const ch = await get(`${tgBase}/api/tg/monitor/channels`)
    const list = JSON.parse(ch.body)
    const cid = (Array.isArray(list) ? list : list.items || [])[0]?.channelId
    if (!cid) return check('A2 feed 带 registered', false, '无监控频道可测')
    const feed = await get(`${tgBase}/api/tg/monitor/messages?channelId=${cid}&limit=10`)
    check('A2 feed 端点可用', feed.status === 200, `status=${feed.status}`)
    const rows = JSON.parse(feed.body).items || []
    if (rows.length === 0) {
      skip('A3 feed 行带 registered 布尔字段（空库）',
        '端点可用但无消息行；判据见 S3 静态门 + cargo test bug1284_feed_registered')
    } else {
      check('A3 feed 行带 registered 布尔字段',
        rows.every((r) => typeof r.registered === 'boolean'),
        `rows=${rows.length} sample=${JSON.stringify(rows[0] || {}).slice(0, 180)}`)
    }
  } catch (e) {
    check('A* 真栈 API 探测', false, String(e.message || e))
  }
}

staticChecks(BASE)
teeth()
apiLive().catch((e) => check('A* unexpected', false, String(e)))

process.on('beforeExit', () => {
  const failed = checks.filter((c) => !c.pass).length
  console.log(`\n${checks.length - failed} passed, ${failed} failed, ${skipped.length} skipped`)
  process.exitCode = failed === 0 ? 0 : 1
})
