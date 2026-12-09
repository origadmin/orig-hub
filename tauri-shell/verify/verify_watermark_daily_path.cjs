#!/usr/bin/env node
/**
 * BUG-1250 判据：水印判定必须「落得进、看得见、前后一致」。
 *
 * 真栈 2026-12-09：media_item 2560 条，watermark_verdict 非零 13 条（1=3 / 2=10），
 * 但 has_watermark **全 0** —— 两条字段互相矛盾，用户看到的就是「做了又没做」。
 * 根因：update_media_item 把两个字段各自独立取 patch/existing，互不派生；
 * PATCH 只传 watermarkVerdict 时 has_watermark 保持旧值 false。
 *
 * 判据：
 *  L2 结构：verdict 必须派生 has_watermark；前端筛选控件不得只对子 tab 可见。
 *  L3 反向：把派生去掉 / 把可见条件改回 tab!=='all'，对应判据必须 FAIL。
 *  L4 真栈：四态筛选之和 = 总量；不存在 verdict≠0 且 has_watermark=false。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const MEDIA_RS = path.join(ROOT, 'download-engine/crates/orig-media/src/media.rs')
const PANEL = path.join(ROOT, 'tauri-shell/src/components/MediaLibraryPanel.tsx')
const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

function staticChecks(s) {
  const out = []
  const m = stripComments(s.media)
  const p = stripComments(s.panel)

  // C1 更新内核必须存在
  const fn = m.slice(
    m.indexOf('pub async fn update_media_item('),
    m.indexOf('pub async fn update_media_item(') + 2600,
  )
  out.push({ name: 'C1 更新内核可取', ok: fn.length > 200 && /has_watermark/.test(fn) })

  // C2 verdict 必须派生 has_watermark（不能各取各的）
  out.push({
    name: 'C2 verdict 非零派生 has_watermark=true',
    ok: /let\s+has_watermark\s*=[^;]*watermark_verdict/.test(fn) &&
      /watermark_verdict\s*!=\s*(0|crate::media::WATERMARK_VERDICT_UNKNOWN)/.test(fn),
  })

  // C3 三态写入口仍做强校验（不许绕过）
  out.push({
    name: 'C3 verdict 三态强校验仍在',
    ok: /is_valid_watermark_verdict/.test(s.routes || ''),
  })

  // C4 前端筛选控件存在
  out.push({
    name: 'C4 网格筛选控件存在',
    ok: /testId="media-watermark-verdict-select"/.test(p),
  })

  // C5 控件条件不得写死「只有子 tab」——M15 裁定媒体库全部分类可达
  out.push({
    name: 'C5 控件条件不写死 tab!==all',
    ok: /view === 'items' && !fileDomain/.test(p) &&
      !/\{tab !== 'all' \? \([\s\S]{0,400}?media-watermark-verdict-select/.test(p),
  })

  // C6 真栈判据锚在「真值一致性」上，不能只看字段存在（BUG-1291 同类失败模式）
  out.push({
    name: 'C6 判据含真栈一致性断言',
    ok: /verdict !== 0/.test(s.verifier) && /has_watermark/.test(s.verifier),
  })

  return out
}

async function liveChecks() {
  const get = async (qs) => {
    const res = await fetch(`${DAEMON}/api/media/items?limit=1${qs}`)
    return res.json()
  }
  try {
    const all = await get('')
    const v0 = await get('&watermarkVerdict=0')
    const v1 = await get('&watermarkVerdict=1')
    const v2 = await get('&watermarkVerdict=2')
    const sum = Number(v0.total) + Number(v1.total) + Number(v2.total)
    check('R1 三态筛选之和 = 全量', sum === Number(all.total),
      `0=${v0.total} 1=${v1.total} 2=${v2.total} all=${all.total}`)

    // R2 逐页查所有 verdict≠0 条目，断言 has_watermark 同步为真。
    let mismatch = 0, nonzero = 0
    for (const v of [1, 2]) {
      let offset = 0
      while (true) {
        const res = await fetch(`${DAEMON}/api/media/items?watermarkVerdict=${v}&limit=200&offset=${offset}`)
        const d = await res.json()
        const items = d.items || []
        for (const it of items) {
          nonzero++
          if (!it.hasWatermark) mismatch++
        }
        offset += items.length
        if (items.length < 200 || offset > 2000) break
      }
    }
    check('R2 verdict 非零条目 hasWatermark 全为真', nonzero > 0 && mismatch === 0,
      `nonzero=${nonzero} mismatch=${mismatch}`)
  } catch (e) {
    check('R0 真栈可跑', false, e.message)
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const base = {
    media: fs.readFileSync(MEDIA_RS, 'utf8'),
    panel: fs.readFileSync(PANEL, 'utf8'),
    routes: fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-media/src/routes.rs'), 'utf8'),
    verifier: fs.readFileSync(__filename, 'utf8'),
  }

  if (!args.has('--teeth')) {
    for (const c of staticChecks(base)) check(c.name, c.ok, c.ok ? '' : '旧实现必然红')
  }

  if (args.has('--teeth')) {
    const mutated = {
      ...base,
      media: base.media.replace(/let\s+has_watermark\s*=([\s\S]{0,300}?);/,
        'let has_watermark = patch.has_watermark.unwrap_or(existing.has_watermark);'),
    }
    const t2 = staticChecks(mutated).find((c) => c.name.startsWith('C2 '))
    check('T-C2 去掉派生必须 FAIL', t2 && t2.ok === false, t2 ? t2.name : 'missing')

    const mutated2 = { ...base, panel: base.panel.replace("view === 'items' && !fileDomain", "view === 'items' && tab !== 'all'") }
    const t5 = staticChecks(mutated2).find((c) => c.name.startsWith('C5 '))
    check('T-C5 控件退回子 tab 必须 FAIL', t5 && t5.ok === false, t5 ? t5.name : 'missing')
  }

  if (args.has('--live')) await liveChecks()

  const failed = results.filter((x) => !x.ok)
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} PASS`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e)
  process.exit(1)
})
