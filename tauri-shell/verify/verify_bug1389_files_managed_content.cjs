#!/usr/bin/env node
'use strict'

/**
 * BUG-1389 验收：文件管理列表只呈现受管成品，四维（权限/内容/操作/布局）收口。
 *
 * 判据（先静态后真栈；--static-only 可离线跑；--teeth 跑反向变异）：
 *   S1 后端：`files.rs` 排除 `orighub-resume` / `transcode` / `stream-ingest`，
 *      `FileFact` 带 `origin`，删除守卫 `is_engine_owned_target` + 续传票联动清理。
 *   S2 前端内容：`FileListView` 使用六类图标 + `kindLabel` + `origin`，不再渲染
 *      媒体库水印徽标（M16 存量外溢清理）；`ItemDetailDialog` 同步。
 *   S3 前端操作：文件域选择条只含 `items-files-delete`，不含任何媒体库动作 testid。
 *   L1 真栈：`/api/files` 无 transcode/stream-ingest/.orighub-resume 行，origin 合法。
 *   L2 真栈：页面行集 == API；类型/来源列与 locale 一致；无文件行水印徽标；
 *      勾选文件行后选择条只有删除所选；详情来源显示真实 origin。
 *   T  反向牙齿：把内部排除/徽标/媒体库动作/删除守卫改回去 ⇒ 静态契约必红。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1389_files_managed_content.cjs [--static-only] [--teeth]
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const APP_URL = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.VERIFY_DAEMON_BASE || 'http://127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth')

let pass = 0
let fail = 0
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}

const SRC = {
  rust: 'download-engine/crates/orig-daemon/src/files.rs',
  fileList: 'tauri-shell/src/components/media/FileListView.tsx',
  panel: 'tauri-shell/src/components/MediaLibraryPanel.tsx',
  detail: 'tauri-shell/src/components/media/ItemDetailDialog.tsx',
  api: 'tauri-shell/src/api/files.ts',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
}

function fileDomainBranch(panel) {
  const marker = panel.indexOf('BUG-1389：文件域选中条')
  if (marker < 0) return ''
  const i = panel.lastIndexOf('fileDomain ? (', marker)
  const j = panel.indexOf(') : (', marker)
  return i >= 0 && j > i ? panel.slice(i, j) : ''
}

function contract(src) {
  const rust = src.rust
  const fileList = src.fileList
  const panel = src.panel
  const detail = src.detail
  const api = src.api
  const branch = fileDomainBranch(panel)
  return {
    rustExcludesResume: /const TEMP_EXTS: \[&str; \d+\] = \[[^\]]*"orighub-resume"/.test(rust),
    rustExcludesInternalDirs:
      /const ENGINE_OWNED_SUBDIRS: \[&str; \d+\] = \[[^\]]*"transcode"[^\]]*"stream-ingest"/.test(rust),
    rustOrigin: /pub origin: String/.test(rust) && /"legacy"/.test(rust) && /"managed"/.test(rust),
    rustDeleteGuard:
      /fn is_engine_owned_target/.test(rust)
      && /check_delete_target\(&roots, &canon_target\)\?/.test(rust)
      && /ticket\.push\("\.orighub-resume"\)/.test(rust),
    rustTests:
      /fn enumerate_excludes_internal_and_tags_origin_bug1389/.test(rust)
      && /fn delete_guard_rejects_engine_owned_paths_bug1389/.test(rust),
    apiOrigin: /origin\?: 'managed' \| 'legacy' \| string/.test(api),
    fileListIconAndType:
      /fileKindIcon\(item\.fileFact\?\.kind \?\? item\.kind\)/.test(fileList)
      && /item\.kindLabel/.test(fileList)
      && /data-origin=\{item\.fileFact\?\.origin/.test(fileList),
    fileListNoWatermarkBadge: !/file-list-watermark-verdict/.test(fileList),
    fileListOriginLabels: /media\.fileList\.originLegacy/.test(fileList)
      && /media\.fileList\.originManaged/.test(fileList),
    detailIconAndOrigin:
      /fileKindIcon\(fact\.kind\)/.test(detail)
      && /media\.fileList\.originLegacy/.test(detail)
      && /media\.fileList\.originManaged/.test(detail),
    fileBranchOnlyFileAction:
      branch.length > 0
      && /data-testid="items-files-delete"/.test(branch)
      && /catAllRows/.test(branch)
      && !/data-testid="items-add-to-series"/.test(branch)
      && !/data-testid="items-bulk-tag"/.test(branch)
      && !/data-testid="items-mark-original"/.test(branch)
      && !/data-testid="items-mark-dirty"/.test(branch)
      && !/data-testid="media-organize"/.test(branch)
      && !/data-testid="items-bulk-remove"/.test(branch)
      && !/SelectAllButtons/.test(branch),
    panelNoFileVerdictMapping:
      /if \(fileDomain\) return \[\]/.test(panel)
      && !/\[it\.filePath, it\.absolutePath, it\.ref\]/.test(panel),
  }
}

function staticGate() {
  const files = {}
  for (const [k, rel] of Object.entries(SRC)) files[k] = read(rel)
  const c = contract(files)
  ok('S1a 后端枚举排除 .orighub-resume 续传票', c.rustExcludesResume)
  ok('S1b 后端枚举排除 transcode / stream-ingest 根层目录', c.rustExcludesInternalDirs)
  ok('S1c FileFact 带 origin（managed/legacy）', c.rustOrigin)
  ok('S1d 删除守卫拒绝引擎内部路径并联动清理续传票', c.rustDeleteGuard)
  ok('S1e 单测覆盖枚举排除与删除守卫', c.rustTests)
  ok('S2a FileFact 前端类型带 origin', c.apiOrigin)
  ok('S2b 行内图标/类型/来源按成品事实渲染', c.fileListIconAndType)
  ok('S2c 文件行不再渲染媒体库水印徽标（M16）', c.fileListNoWatermarkBadge)
  ok('S2d 行内来源使用 origin 文案', c.fileListOriginLabels)
  ok('S2e 详情封面/来源按成品事实渲染', c.detailIconAndOrigin)
  ok('S3a 文件域选择条只含删除所选文件动作', c.fileBranchOnlyFileAction)
  ok('S3b 文件域不再按路径对齐媒体条目水印判定', c.panelNoFileVerdictMapping)
  if (fail > 0) return c
  return c
}

function teethGate() {
  console.log('\n--- 反向牙齿：装回旧实现必须 FAIL ---')
  const files = {}
  for (const [k, rel] of Object.entries(SRC)) files[k] = read(rel)
  const mutate = (label, key, fn) => {
    const next = { ...files }
    fn(next)
    const changed = Object.keys(files).some((k) => next[k] !== files[k])
    const c = contract(next)
    ok(`T ${label} ⇒ 判据必红`, changed && c[key] === false, changed ? `判据仍为 ${c[key]}` : '变异未生效')
  }
  mutate('去掉 orighub-resume 排除', 'rustExcludesResume', (f) => {
    f.rust = f.rust.replace('"orighub-resume"', '"removed-resume"')
  })
  mutate('去掉 transcode 排除', 'rustExcludesInternalDirs', (f) => {
    f.rust = f.rust.replace('"transcode", ', '')
  })
  mutate('去掉删除守卫调用', 'rustDeleteGuard', (f) => {
    f.rust = f.rust.replace('check_delete_target(&roots, &canon_target)?;', '')
  })
  mutate('文件行装回水印徽标', 'fileListNoWatermarkBadge', (f) => {
    f.fileList += '\n<span data-testid="file-list-watermark-verdict" />\n'
  })
  mutate('文件域选择条装回媒体库动作', 'fileBranchOnlyFileAction', (f) => {
    const marker = 'data-testid="items-files-delete"'
    f.panel = f.panel.replace(marker, 'data-testid="items-add-to-series"')
  })
  mutate('文件域装回 verdict 映射', 'panelNoFileVerdictMapping', (f) => {
    f.panel = f.panel.replace('if (fileDomain) return []', 'const candidates = [it.filePath, it.absolutePath, it.ref]')
  })
}

async function httpJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) })
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`)
  return r.json()
}

function norm(p) {
  return String(p ?? '').replace(/\\/g, '/').toLowerCase()
}

async function liveGate() {
  console.log('\n--- 真栈判据 ---')
  let api
  try {
    api = await httpJson(`${DAEMON}/api/files`)
  } catch (e) {
    ok('L0 daemon /api/files 可达', false, e.message)
    return
  }
  const files = api.files || []
  ok('L0 /api/files 可达且有受管成品', files.length > 0, `files=${files.length}`)
  const badInternal = files.filter((f) => {
    const p = norm(f.path)
    return p.includes('/transcode/') || p.includes('/stream-ingest/') || p.endsWith('.orighub-resume')
  })
  ok('L1a 枚举结果无 transcode/stream-ingest/.orighub-resume',
    badInternal.length === 0,
    badInternal.slice(0, 3).map((f) => f.path).join(' | '))
  const badOrigin = files.filter((f) => !['managed', 'legacy'].includes(f.origin))
  ok('L1b 每个成品都有合法 origin', badOrigin.length === 0,
    badOrigin.slice(0, 3).map((f) => `${f.name}:${f.origin}`).join(' | '))
  const originMismatch = files.filter((f) => {
    const p = norm(f.path)
    const legacy = p.includes('/legacy-downloads/')
    return legacy ? f.origin !== 'legacy' : f.origin !== 'managed'
  })
  ok('L1c origin 与 legacy-downloads 路径一致', originMismatch.length === 0,
    originMismatch.slice(0, 3).map((f) => `${f.path}:${f.origin}`).join(' | '))

  const zh = JSON.parse(read(SRC.zh))
  const en = JSON.parse(read(SRC.en))
  const originLabels = (o) => [
    zh[o === 'legacy' ? 'media.fileList.originLegacy' : 'media.fileList.originManaged'],
    en[o === 'legacy' ? 'media.fileList.originLegacy' : 'media.fileList.originManaged'],
  ]
  const typeLabels = (cat) => [
    zh[`category.${cat}`],
    en[`category.${cat}`],
  ].filter(Boolean)

  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(APP_URL)
    await page.evaluate(async () => {
      document.querySelector('[data-testid="nav-files"]')?.click()
      await new Promise((r) => setTimeout(r, 1800))
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length > 0,
      { timeoutMs: 20000 },
    )
    const collected = await page.evaluate(async () => {
      const scroll = document.querySelector('[data-testid="file-list-scroll"]')
      if (!scroll) return { ok: false }
      const seen = new Map()
      const collect = () => {
        for (const el of document.querySelectorAll('[data-testid="file-list-row"]')) {
          const id = el.getAttribute('data-item-id')
          if (id == null || seen.has(id)) continue
          const spans = Array.from(el.querySelectorAll(':scope > span'))
          // 列序：icon(0) / name(1) / kind(2) / size(3) / date(4) / source(5) / actions(6)
          seen.set(id, {
            title: el.getAttribute('title') || '',
            origin: el.getAttribute('data-origin') || '',
            typeText: (spans[2]?.textContent || '').trim(),
            sourceText: (spans[5]?.textContent || '').trim(),
            badges: el.querySelectorAll('[data-testid="file-list-watermark-verdict"]').length,
          })
        }
      }
      const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)))
      for (let i = 0; i < 400; i++) {
        collect()
        const before = scroll.scrollTop
        scroll.scrollTop = before + 600
        await frame()
        if (scroll.scrollTop === before) break
      }
      collect()
      return { ok: true, total: Number(scroll.getAttribute('data-total') || NaN), rows: [...seen.values()] }
    })
    ok('L2a 滚动累积行数 == data-total', collected.ok && collected.rows.length === collected.total,
      `rows=${collected.rows?.length} total=${collected.total}`)
    ok('L2b 页面行集 == /api/files（一行不多一行不少）',
      collected.rows.length === files.length,
      `ui=${collected.rows.length} api=${files.length}`)
    const uiByPath = new Map(collected.rows.map((r) => [norm(r.title), r]))
    const mismatch = []
    for (const f of files) {
      const r = uiByPath.get(norm(f.path))
      if (!r) { mismatch.push(`${f.name}:missing`); continue }
      if (r.origin !== f.origin) mismatch.push(`${f.name}:origin=${r.origin}`)
      if (!originLabels(f.origin).includes(r.sourceText)) mismatch.push(`${f.name}:source=${r.sourceText}`)
      const labels = typeLabels(f.category)
      if (labels.length > 0 && !labels.includes(r.typeText)) mismatch.push(`${f.name}:type=${r.typeText} want=${labels.join('/')}`)
    }
    ok('L2c 行内 origin/来源/类型与事实和 locale 一致', mismatch.length === 0, mismatch.slice(0, 4).join(' | '))
    const badgeRows = collected.rows.filter((r) => r.badges > 0).length
    ok('L2d 文件行零水印徽标（M16 清理生效）', badgeRows === 0, `rows=${badgeRows}`)

    // 勾选首行 → 文件域选择条只含删除所选动作
    await page.evaluate(async () => {
      const cb = document.querySelector('[data-testid="file-list-row"] input[type="checkbox"]')
      cb?.click()
      await new Promise((r) => setTimeout(r, 400))
    })
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="items-selection-bar"]')
      if (!el) return null
      return {
        ids: Array.from(el.querySelectorAll('[data-testid]')).map((n) => n.getAttribute('data-testid')),
      }
    })
    const forbidden = ['items-add-to-series', 'items-bulk-tag', 'items-mark-original', 'items-mark-dirty', 'media-organize', 'items-bulk-remove', 'media-select-all']
    ok('L2e 文件域选择条出现且只有删除所选动作',
      !!bar && bar.ids.includes('items-files-delete') && !forbidden.some((x) => bar.ids.includes(x)),
      JSON.stringify(bar))
    await page.evaluate(async () => {
      document.querySelector('[data-testid="file-list-row"] input[type="checkbox"]')?.click()
      await new Promise((r) => setTimeout(r, 300))
    })

    // 单击首行 → 详情显示真实 origin 与类型图标（首行由当前排序决定，按行 title 回查 API）
    const clickedPath = await page.evaluate(async () => {
      const row = document.querySelector('[data-testid="file-list-row"]')
      const title = row?.getAttribute('title') || ''
      row?.click()
      await new Promise((r) => setTimeout(r, 400))
      return title
    })
    const clickedFile = files.find((f) => norm(f.path) === norm(clickedPath))
    const detail = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="item-detail-dialog"]')
      if (!d) return null
      const icon = d.querySelector('[data-testid="item-detail-fact-icon"]')
      const text = d.textContent || ''
      return { iconKind: icon ? icon.getAttribute('data-kind') : '', text }
    })
    const wantOrigins = clickedFile ? originLabels(clickedFile.origin) : []
    ok('L2f 详情弹窗显示类型图标与真实 origin',
      !!detail && detail.iconKind === (clickedFile?.kind || '') && wantOrigins.some((x) => x && detail.text.includes(x)),
      `icon=${detail?.iconKind} want=${clickedFile?.kind} path=${clickedPath}`)
    await page.evaluate(() => document.querySelector('[data-testid="item-detail-close"]')?.click())

    const errs = [...page.consoleErrors(), ...page.pageErrors()].filter((e) => !/favicon\.ico/.test(String(e)))
    ok('L2g 无未捕获页面错误', errs.length === 0, errs.slice(0, 2).join(' | '))
    fs.mkdirSync(path.join(ROOT, 'verify_shots'), { recursive: true })
    await page.screenshot(path.join(ROOT, 'verify_shots', 'bug1389-files-managed-content.png'))
  } finally {
    await browser.close()
  }
}

;(async () => {
  staticGate()
  if (TEETH) teethGate()
  if (!STATIC_ONLY && fail === 0) await liveGate()
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e)
  process.exit(1)
})
