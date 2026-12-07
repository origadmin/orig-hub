#!/usr/bin/env node
/**
 * BUG-1208 OHC 归属标记：静态契约 + 反向证伪（有牙）。
 *
 * 沙箱跑不起 WebView2 GUI，这里守代码级不变量：
 * - 归属表登记进 CORE_DDL + MEDIA_TABLES 白名单（反向突变任一处判红）；
 * - create_ohc 成功后写归属（非静默）；
 * - 三个出口（get_media_item / list_media_items / get_series）都附归属事实；
 * - 判据取 packedOhcIds，前端无归属不渲染（零视觉回归）；
 * - 入口按钮仍走各自链路（本轮不合并，另案）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1208_ohc_marker.cjs
 *   node tauri-shell/verify/verify_bug1208_ohc_marker.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  schema: 'download-engine/crates/orig-media/src/schema.rs',
  rs: 'download-engine/crates/orig-media/src/media.rs',
  routes: 'download-engine/crates/orig-media/src/routes.rs',
  sd: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  api: 'tauri-shell/src/api/media.ts',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  doc: 'docs/design/decisions/ohc-visible-layer-recovery-2026-11-30.md',
  slots: 'docs/standards/status-slots.json',
}

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

const CHECKS = [
  {
    id: 'C1',
    name: '归属表登记进 CORE_DDL 与 MEDIA_TABLES 白名单（双登记）',
    test: (f) => {
      const s = f[REL.schema]
      return /CREATE TABLE IF NOT EXISTS media_ohc_membership/.test(s)
        && /^\s*"media_ohc_membership",\s*$/m.test(s)
        && /MEDIA_TABLES\.contains\(&"media_ohc_membership"\)/.test(s)
    },
  },
  {
    id: 'C2',
    name: 'create_ohc 成功后登记归属（写文件后、非静默）',
    test: (f) => {
      const s = f[REL.routes]
      const at = s.indexOf('record_ohc_membership(*item_id')
      if (at < 0) return false
      // 登记必须发生在文件 rename 之后（先落文件、再登记，不允许"文件没写但先登记"）
      const rename = s.lastIndexOf('fs::rename(&tmp, &path)', at)
      return rename > 0 && /membership\.push\(\(inp\.item_id, row\.episode_index\)\)/.test(s)
    },
  },
  {
    id: 'C3',
    name: '三个出口都附归属：get_media_item / list_media_items / get_series',
    test: (f) => {
      const s = f[REL.rs]
      const calls = (s.match(/attach_ohc_membership\(/g) || []).length
      // 1 定义 + 2 调用（get_media_item / list_media_items）+ get_series 内批量段
      const hasSeriesBatch = /e\.packed_ohc_ids = v/.test(s)
        && /SELECT item_id, ohc_id FROM media_ohc_membership/.test(s)
      return calls >= 3 && hasSeriesBatch
    },
  },
  {
    id: 'C4',
    name: '前端判据取 packedOhcIds，禁用 size/contentType 替身',
    test: (f) => {
      const api = f[REL.api]
      const sd = codeStrip(f[REL.sd])
      return /packedOhcIds\?: string\[\]/.test(api)
        && /ep\.packedOhcIds \?\? \[\]/.test(sd)
        && /data-testid="series-ohc-packed-badge"/.test(sd)
        && /ohcIds\.size === 0\) return null/.test(sd)
    },
  },
  {
    id: 'C5',
    name: 'i18n 双语法齐备',
    test: (f) => /"media\.series\.packedInOhc"/.test(f[REL.zh])
      && /"media\.series\.packedInOhc"/.test(f[REL.en]),
  },
  {
    id: 'C6',
    name: '方案文档落档且定两决策点（新表 + 收敛 schema=3）',
    test: (f) => {
      const s = f[REL.doc]
      return /media_ohc_membership/.test(s)
        && /新表/.test(s) && /收敛到 schema=3/.test(s)
        && /## 4\. 讨论节点台账/.test(s)
    },
  },
  {
    id: 'C7',
    name: '归属写入非静默：登记失败如实报错',
    test: (f) => {
      const s = f[REL.routes]
      const at = s.indexOf('record_ohc_membership(*item_id')
      const tail = s.slice(at, at + 320)
      return /map_err\(\|e\| ApiError::new\(StatusCode::INTERNAL_SERVER_ERROR/.test(tail)
    },
  },
  {
    id: 'C8',
    name: 'BUG-1289：槽位可见文本恒为产品标 OHC（只查存在的旧判据必须升级）',
    test: (f) => {
      const sd = codeStrip(f[REL.sd])
      const m = sd.match(/data-testid="series-ohc-packed-badge"[\s\S]*?>([\s\S]*?)<\/span>/)
      return !!m && m[1].trim() === 'OHC'
    },
  },
  {
    id: 'C9',
    name: 'BUG-1289：OHC 固定状态位先在 status-slots.json 登记',
    test: (f) => {
      try {
        const cfg = JSON.parse(f[REL.slots])
        return (cfg.slots || []).some((s) => s.id === 'series-ohc-ownership'
          && s.verifier === 'tauri-shell/verify/verify_bug1289_ohc_badge_slot.cjs')
      } catch (_) { return false }
    },
  },
]

function codeStrip(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

function runChecks(files) {
  const failed = []
  for (const c of CHECKS) {
    let ok = false
    try { ok = !!c.test(files) } catch (_) { ok = false }
    if (!ok) failed.push(c.id)
  }
  return failed
}

const MUTATIONS = [
  {
    name: 'M1 从白名单去掉归属表（迁移会漏表）',
    rel: REL.schema,
    from: '    "media_ohc_membership",\n];',
    to: '];',
    mustRed: ['C1'],
  },
  {
    name: 'M2 删掉 create_ohc 归属登记（回到"文件存在但查不到"）',
    rel: REL.routes,
    from: '        st.store\n            .record_ohc_membership(*item_id, &id, *episode_index as i64)',
    to: '        let _ = (*item_id, &id, *episode_index);',
    mustRed: ['C2'],
  },
  {
    name: 'M3 前端改成给所有条目都显示标记（zero 视觉回归失效）',
    rel: REL.sd,
    from: '              if (ohcIds.size === 0) return null',
    to: '              if (ohcIds.size === 0) ohcIds.add("fake")',
    mustRed: ['C4'],
  },
  {
    name: 'M4 前端判据改成 size 替身',
    rel: REL.sd,
    from: '                for (const oid of ep.packedOhcIds ?? []) ohcIds.add(oid)',
    to: '                if (ep.bitrateKbps && ep.bitrateKbps > 0) ohcIds.add("x")',
    mustRed: ['C4'],
  },
  {
    name: 'M5 归属登记失败静默吞掉',
    rel: REL.routes,
    from: '            .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()))?;\n    }\n    Ok(Json(serde_json::json!({ "id": id, "path": path.to_string_lossy() })))',
    to: '            .ok();\n    }\n    Ok(Json(serde_json::json!({ "id": id, "path": path.to_string_lossy() })))',
    mustRed: ['C7'],
  },
  {
    name: 'M6 装回长文案「已入 OHC 合集 · 1」（BUG-1289 复报形态）',
    rel: REL.sd,
    from: '                  OHC\n',
    to: "                  {t('media.series.packedInOhc')} · {ohcIds.size}\n",
    mustRed: ['C8'],
  },
  {
    name: 'M7 删 OHC 状态位登记（回到先编码后登记）',
    rel: REL.slots,
    from: '"id": "series-ohc-ownership"',
    to: '"id": "series-ohc-ownership-retired"',
    mustRed: ['C9'],
  },
]

function main() {
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : loadFiles()

  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    if (failed.length) { console.log('verify_bug1208_ohc_marker: FAIL'); process.exit(1) }
    console.log('verify_bug1208_ohc_marker: OK')
    return
  }
  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点不存在（teeth 假绿）`)
      bad++
      continue
    }
    const mutated = { ...files, [m.rel]: files[m.rel].replace(m.from, m.to) }
    const failed = runChecks(mutated)
    const caught = m.mustRed.every((id) => failed.includes(id))
    console.log(`${caught ? 'ok  ' : 'FAIL'} ${m.name} → 命中 ${failed.join(',') || '无'}`)
    if (!caught) bad++
  }
  console.log(`verify_bug1208_ohc_marker --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1208_ohc_marker --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1208_ohc_marker --teeth: OK')
}

main()
