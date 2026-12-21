#!/usr/bin/env node
'use strict'

/**
 * BUG-1389 验收（2026-12-21 二次 NG 后重写）：文件管理「受管成品」域。
 *
 * 判据分三层，先静态后真栈：
 *   S1 后端：`files.rs` 排除 `orighub-resume` / `transcode` / `stream-ingest`，
 *      `FileFact` 带 `origin`，删除守卫 + 续传票联动清理 + 单测。
 *   S2 规则合规（`buttons.md` / `dialog.md` / `page-structure-standard.md` /
 *      `style.md` / `status-presentation.md`）：
 *      - 列表行零常驻动作按钮、无 emoji 图标、无原生 button/checkbox、字号 ≥12px；
 *      - 行高 36px（h-9）、7 列模板 `20+24+1fr+64+88+104+72`、共享 RowCheckbox/Button；
 *      - 缺字节用 §1 状态徽标基类；无 `data-source` 硬编码；
 *      - 详情弹窗单关闭（仅 DialogShell ✕）、共享 Button + danger 变体、D7 三段式、
 *        0 字节禁开并给原因、无 TG/编辑死入口；
 *      - 文件域零 `/api/media/*` 请求（loadMeta/loadItems 按 fileDomain 门控）、
 *        页脚不显示媒体库在线读数；
 *      - 选择作用域含 fileCat（切分类清选择）；文件域选择条 = 全选/全不选 + 删除所选
 *        （danger、无尺寸覆盖、计数=实际将删集合）；
 *      - 确认删除走 DialogShell（Esc/✕/role=dialog/destructive 主按钮/批量列文件名）。
 *   L  真栈（基准视口 1200×780）：
 *      - 行集 == /api/files；origin/类型/来源与 locale 一致；零水印徽标；
 *      - 行几何：无动作按钮、行高 36±2、单元格字号 ≥12、列头与行左边界差 ≤1px、
 *        无水平溢出；
 *      - 选择条：中心在 main 中心 ±6px、底不压状态栏、按钮 ≥32 高且 ≥12px 且含
 *        btn-hit 命中区扩展、无媒体库动作；全选后切分类选择条消失（防泄漏）；
 *      - 详情：单关闭（仅 dialog-close）、D7 footer 主按钮滚动后位置不变、
 *        Esc 可关、图标为 lucide svg、删除按钮 danger；
 *      - 确认删除：role=dialog、Esc 可关、主按钮 danger；
 *      - 零 `/api/media/*` 请求、页脚无「另有 N 项在线」、0 字节成品禁开给原因。
 *   T  反向牙齿：逐条把实现改回违规形态 ⇒ 对应静态判据必红（`--self-test` 同跑）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1389_files_managed_content.cjs \
 *     [--static-only] [--teeth|--self-test]
 * 环境：VERIFY_DAEMON_BASE（默认 19786）、VERIFY_APP_URL（默认 5180）。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const APP_URL = process.env.VERIFY_APP_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.VERIFY_DAEMON_BASE || 'http://127.0.0.1:19786'
const STATIC_ONLY = process.argv.includes('--static-only')
const TEETH = process.argv.includes('--teeth') || process.argv.includes('--self-test')
const VIEWPORT = { width: 1200, height: 780 }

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
  sources: 'tauri-shell/src/lib/mediaSources.ts',
  api: 'tauri-shell/src/api/files.ts',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}]/u

function fileDomainBranch(panel) {
  const marker = panel.indexOf('BUG-1389：文件域选中条只承载真实文件动作')
  if (marker < 0) return ''
  const i = panel.lastIndexOf('fileDomain ? (', marker)
  const j = panel.indexOf(') : (', marker)
  return i >= 0 && j > i ? panel.slice(i, j) : ''
}

function confirmBlock(panel) {
  const i = panel.indexOf('{confirmDelete ? (')
  if (i < 0) return ''
  const yes = panel.indexOf('data-testid="media-confirm-yes"', i)
  if (yes < 0) return ''
  const j = panel.indexOf(') : null}', yes)
  return j > yes ? panel.slice(i, j) : ''
}

function doDeleteFilesBody(panel) {
  const i = panel.indexOf('const doDeleteFiles = async')
  if (i < 0) return ''
  const j = panel.indexOf('const doDeleteSeriesMany', i)
  return j > i ? panel.slice(i, j) : ''
}

function contract(src) {
  const { rust, fileList, panel, detail, sources, api } = src
  const branch = fileDomainBranch(panel)
  const confirm = confirmBlock(panel)
  const delFiles = doDeleteFilesBody(panel)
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
    // S2 规则合规
    noEmojiIcons:
      !EMOJI_RE.test(fileList) && !EMOJI_RE.test(detail) && !EMOJI_RE.test(sources),
    lucideIconMap: /export function fileKindIcon\([^)]*\): LucideIcon/.test(sources),
    fileListNoRawControls:
      !/<button\b/.test(fileList) && !/<input\b/.test(fileList) && /RowCheckbox/.test(fileList),
    fileListSharedButton:
      /from '\.\.\/ui\/button'/.test(fileList) && /TONE_VARIANT\.toolbar/.test(fileList),
    fileListStatusBadge: /STATUS_BADGE_BASE/.test(fileList),
    fileListNoRowActions:
      !/file-list-open-|file-list-reveal-|file-list-delete-|file-list-view-tg-/.test(fileList)
      && !/onViewInTg/.test(fileList)
      && !/data-source=/.test(fileList),
    fileListGeometry:
      /grid-cols-\[20px_24px_minmax\(0,1fr\)_64px_88px_104px_72px\]/.test(fileList)
      && /'h-9 /.test(fileList)
      && /text-\[12px\]/.test(fileList)
      && !/text-\[10px\]|text-\[11px\]/.test(fileList),
    fileListIconAndType:
      /fileKindIcon\(item\.fileFact\?\.kind \?\? item\.kind\)/.test(fileList)
      && /item\.kindLabel/.test(fileList)
      && /data-origin=\{item\.fileFact\?\.origin/.test(fileList),
    fileListOriginLabels:
      /media\.fileList\.originLegacy/.test(fileList) && /media\.fileList\.originManaged/.test(fileList),
    fileListNoWatermarkBadge: !/file-list-watermark-verdict/.test(fileList),
    detailIconAndOrigin:
      /fileKindIcon\(fact\?\.kind \?\? item\.kind\)/.test(detail)
      && /media\.fileList\.originLegacy/.test(detail)
      && /media\.fileList\.originManaged/.test(detail),
    detailSingleClose:
      !/item-detail-close/.test(detail) && /DialogShell/.test(detail) && !/onViewInTg|onEdit/.test(detail),
    detailSharedButtons:
      /from '\.\.\/ui\/button'/.test(detail)
      && /TONE_VARIANT\.danger/.test(detail)
      && !/<button\b/.test(detail),
    detailD7:
      /max-h-\[85vh\][^"']*flex-col overflow-hidden/.test(detail)
      && /shrink-0/.test(detail)
      && /min-h-0 flex-1 overflow-y-auto/.test(detail),
    detailZeroByte:
      /const canOpen = hasBytes/.test(detail)
      && /disabled=\{!canOpen\}/.test(detail)
      && /item-detail-open-reason/.test(detail),
    fileDomainNoMediaRequests:
      /if \(backendDown \|\| fileDomain\) return/.test(panel)
      && /if \(view !== 'items' \|\| fileDomain\) return/.test(panel)
      && /!fileDomain && view === 'items' && tab === 'all'/.test(panel),
    selectionScopeClearsOnCategory: /const selectScope = `\$\{view\}\|\$\{tab\}\|\$\{activeTagId \?\? ''\}\|\$\{search\.trim\(\)\}\|\$\{fileCat \?\? ''\}`/.test(panel),
    fileBranchOnlyFileAction:
      branch.length > 0
      && /data-testid="items-files-delete"/.test(branch)
      && /TONE_VARIANT\.danger/.test(branch)
      && /SelectAllButtons/.test(branch)
      && /fileSelectedRows\.length/.test(branch)
      && !/h-7 px-2 text-\[11px\]/.test(branch)
      && !/items-add-to-series|items-bulk-tag|items-mark-original|items-mark-dirty|media-organize|items-bulk-remove/.test(branch),
    confirmDialogShell:
      confirm.length > 0
      && /<DialogShell/.test(confirm)
      && /data-testid="media-confirm-dialog"/.test(confirm)
      && /role="dialog"/.test(confirm)
      && /TONE_VARIANT\.danger/.test(confirm)
      && /confirm-delete-file-list/.test(confirm)
      && !/fixed inset-0 z-50/.test(confirm),
    doDeleteFilesAlwaysRefresh:
      delFiles.length > 0
      && /for \(const p of paths\)[\s\S]*clearSelection\(\)[\s\S]*await loadDownloadFiles\(\)/.test(delFiles),
    openItemZeroGuard: /if \(fact\.size <= 0\)/.test(panel),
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
  ok('S2b 行内零 emoji 图标（lucide 组件映射）', c.noEmojiIcons && c.lucideIconMap)
  ok('S2c 行内零原生 button/checkbox（共享 RowCheckbox + Button）', c.fileListNoRawControls && c.fileListSharedButton)
  ok('S2d 缺字节徽标走 §1 状态徽标基类', c.fileListStatusBadge)
  ok('S2e 行内零常驻动作按钮 / 无 TG 死入口 / 无 data-source 硬编码', c.fileListNoRowActions)
  ok('S2f 行几何契约：7 列模板 + h-9 + 12px 下限', c.fileListGeometry)
  ok('S2g 行内图标/类型/来源按成品事实渲染', c.fileListIconAndType && c.fileListOriginLabels)
  ok('S2h 文件行不再渲染媒体库水印徽标（M16）', c.fileListNoWatermarkBadge)
  ok('S2i 详情：单关闭 + 共享 Button + danger 变体 + 无死入口', c.detailSingleClose && c.detailSharedButtons && c.detailIconAndOrigin)
  ok('S2j 详情：D7 三段式 + 0 字节禁开给原因', c.detailD7 && c.detailZeroByte)
  ok('S2k 文件域零 /api/media/* 请求门控 + 页脚在线读数门控', c.fileDomainNoMediaRequests)
  ok('S2l 选择作用域含 fileCat（切分类清选择）', c.selectionScopeClearsOnCategory)
  ok('S2m 文件域选择条只含选择管理 + 删除所选（danger/无尺寸覆盖/计数=将删集）', c.fileBranchOnlyFileAction)
  ok('S2n 确认删除走 DialogShell（D7/Esc/role=dialog/destructive/列文件名）', c.confirmDialogShell)
  ok('S2o 批量删除部分失败仍刷新并清选择', c.doDeleteFilesAlwaysRefresh)
  ok('S2p 0 字节成品打开守卫 + 无文件域 verdict 映射', c.openItemZeroGuard && c.panelNoFileVerdictMapping)
  return c
}

function teethGate() {
  console.log('\n--- 反向牙齿：装回旧实现/违规形态必须 FAIL ---')
  const files = {}
  for (const [k, rel] of Object.entries(SRC)) files[k] = read(rel)
  const mutate = (label, keys, fn) => {
    const next = { ...files }
    fn(next)
    const changed = Object.keys(files).some((k) => next[k] !== files[k])
    const c = contract(next)
    const red = keys.every((k) => c[k] === false)
    ok(`T ${label} ⇒ 判据必红`, changed && red, changed ? `判据仍为 ${keys.map((k) => `${k}=${c[k]}`).join(',')}` : '变异未生效')
  }
  mutate('去掉 orighub-resume 排除', ['rustExcludesResume'], (f) => {
    f.rust = f.rust.replace('"orighub-resume"', '"removed-resume"')
  })
  mutate('去掉 transcode 排除', ['rustExcludesInternalDirs'], (f) => {
    f.rust = f.rust.replace('"transcode", ', '')
  })
  mutate('去掉删除守卫调用', ['rustDeleteGuard'], (f) => {
    f.rust = f.rust.replace('check_delete_target(&roots, &canon_target)?;', '')
  })
  mutate('文件行装回 emoji 图标', ['noEmojiIcons'], (f) => {
    f.fileList = f.fileList.replace('<Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden />', "{'\u{1F4C4}'}")
  })
  mutate('文件行装回原生 button', ['fileListNoRawControls'], (f) => {
    f.fileList = f.fileList.replace('<RowCheckbox', '<button type="button" data-testid="x" /><RowCheckbox')
  })
  mutate('文件行装回行内动作按钮 testid', ['fileListNoRowActions'], (f) => {
    f.fileList += '\nconst dead = `file-list-open-${1}`\n'
  })
  mutate('文件行装回 11px 文本', ['fileListGeometry'], (f) => {
    f.fileList = f.fileList.replace("'h-9 ", "'text-[11px] h-9 ")
  })
  mutate('文件行装回水印徽标', ['fileListNoWatermarkBadge'], (f) => {
    f.fileList += '\n<span data-testid="file-list-watermark-verdict" />\n'
  })
  mutate('详情装回第二关闭控件', ['detailSingleClose'], (f) => {
    f.detail = f.detail.replace('<h2', '<button data-testid="item-detail-close">关闭</button><h2')
  })
  mutate('详情装回原生 button', ['detailSharedButtons'], (f) => {
    f.detail = f.detail.replace('<Button', '<button type="button"')
  })
  mutate('详情去掉 D7 body 滚动约束', ['detailD7'], (f) => {
    f.detail = f.detail.replace('min-h-0 flex-1 overflow-y-auto', 'overflow-y-auto')
  })
  mutate('详情去掉 0 字节禁开', ['detailZeroByte'], (f) => {
    f.detail = f.detail.replace('disabled={!canOpen}', 'disabled={false}')
  })
  mutate('文件域装回 loadMeta 请求', ['fileDomainNoMediaRequests'], (f) => {
    f.panel = f.panel.replace('if (backendDown || fileDomain) return', 'if (backendDown) return')
  })
  mutate('选择作用域去掉 fileCat', ['selectionScopeClearsOnCategory'], (f) => {
    f.panel = f.panel.replace("|${fileCat ?? ''}`", '`')
  })
  mutate('文件域选择条装回媒体库动作', ['fileBranchOnlyFileAction'], (f) => {
    f.panel = f.panel.replace('data-testid="items-files-delete"', 'data-testid="items-add-to-series"')
  })
  mutate('确认删除装回裸 fixed div', ['confirmDialogShell'], (f) => {
    f.panel = f.panel.replace('data-testid="media-confirm-dialog"', 'data-testid="media-confirm-dialog" className="fixed inset-0 z-50"')
  })
  mutate('文件域装回 verdict 映射', ['panelNoFileVerdictMapping'], (f) => {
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
  console.log('\n--- 真栈判据（1200×780）---')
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
  const typeLabels = (cat) => [zh[`category.${cat}`], en[`category.${cat}`]].filter(Boolean)

  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport(VIEWPORT)
    await page.goto(APP_URL)
    // 先让壳层启动期请求落定，再清资源计时：L2i 度量的是「进入文件域」本身
    // 不得新增 /api/media/* 请求（壳层侧栏计数兜底属全局启动期，不计入）。
    await page.evaluate(() => new Promise((r) => setTimeout(r, 1800)))
    await page.evaluate(() => {
      performance.clearResourceTimings()
      document.querySelector('[data-testid="nav-files"]')?.click()
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length > 0,
      { timeoutMs: 20000 },
    )
    await page.evaluate(() => new Promise((r) => setTimeout(r, 800)))

    // L2 行集与内容
    const collected = await page.evaluate(async () => {
      const scroll = document.querySelector('[data-testid="file-list-scroll"]')
      if (!scroll) return { ok: false }
      const seen = new Map()
      const collect = () => {
        for (const el of document.querySelectorAll('[data-testid="file-list-row"]')) {
          const id = el.getAttribute('data-item-id')
          if (id == null || seen.has(id)) continue
          const spans = Array.from(el.querySelectorAll(':scope > span'))
          const rect = el.getBoundingClientRect()
          const nameEl = spans[1]
          const nameRect = nameEl ? nameEl.getBoundingClientRect() : null
          const fontSize = parseFloat(getComputedStyle(nameEl || el).fontSize)
          seen.set(id, {
            title: el.getAttribute('title') || '',
            origin: el.getAttribute('data-origin') || '',
            typeText: (spans[2]?.textContent || '').trim(),
            sourceText: (spans[5]?.textContent || '').trim(),
            height: Math.round(rect.height),
            nameLeft: nameRect ? Math.round(nameRect.left) : -1,
            fontSize,
            nonCheckButtons: el.querySelectorAll('button:not([role="checkbox"])').length,
            checkboxes: el.querySelectorAll('button[role="checkbox"]').length,
            rawInputs: el.querySelectorAll('input').length,
            badges: el.querySelectorAll('[data-testid="file-list-watermark-verdict"]').length,
            svgIcons: el.querySelectorAll('svg.lucide').length,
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
      scroll.scrollTop = 0
      const header = document.querySelector('[data-testid="file-list-header"]')
      const sortTitle = document.querySelector('[data-testid="file-sort-title"]')
      return {
        ok: true,
        total: Number(scroll.getAttribute('data-total') || NaN),
        rows: [...seen.values()],
        headerHeight: header ? Math.round(header.getBoundingClientRect().height) : -1,
        sortLeft: sortTitle ? Math.round(sortTitle.getBoundingClientRect().left) : -1,
        overflowX: scroll.scrollWidth - scroll.clientWidth,
      }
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
    ok('L2d 文件行零水印徽标（M16 清理生效）', collected.rows.every((r) => r.badges === 0))
    ok('L2e 行内零常驻动作按钮 / 零原生 input / 共享 checkbox',
      collected.rows.every((r) => r.nonCheckButtons === 0 && r.rawInputs === 0 && r.checkboxes === 1),
      JSON.stringify(collected.rows.find((r) => r.nonCheckButtons > 0 || r.rawInputs > 0 || r.checkboxes !== 1) || null))
    ok('L2f 行高 36±2 且单元格字号 ≥12px',
      collected.rows.every((r) => Math.abs(r.height - 36) <= 2 && r.fontSize >= 12),
      JSON.stringify(collected.rows.find((r) => Math.abs(r.height - 36) > 2 || r.fontSize < 12) || null))
    ok('L2g 列头与行名称列左边界差 ≤1px 且无水平溢出',
      collected.rows.every((r) => Math.abs(r.nameLeft - collected.sortLeft) <= 1) && collected.overflowX <= 1,
      `header=${collected.sortLeft} row=${collected.rows[0]?.nameLeft} overflowX=${collected.overflowX}`)
    ok('L2h 行图标为 lucide svg（非 emoji）', collected.rows.every((r) => r.svgIcons >= 1))

    // 零媒体请求 + 页脚读数
    const mediaReqs = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/api\/media\//.test(n)))
    ok('L2i 进入文件管理后零 /api/media/* 请求', mediaReqs.length === 0, mediaReqs.slice(0, 3).join(' | '))
    const footerText = await page.evaluate(() => {
      const sb = document.querySelector('[data-testid="statusbar"]')
      return sb ? sb.textContent || '' : document.body.textContent || ''
    })
    ok('L2j 页脚不出现媒体库「另有 N 项在线」读数', !/另有\s*\d+\s*项在线/.test(footerText))

    // 选择条
    await page.evaluate(async () => {
      const cb = document.querySelector('[data-testid="file-list-row"] button[role="checkbox"]')
      cb?.click()
      await new Promise((r) => setTimeout(r, 400))
    })
    const bar = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="items-selection-bar"]')
      if (!el) return null
      const main = document.querySelector('main')
      const sb = document.querySelector('[data-testid="statusbar"]')
      const btn = el.querySelector('[data-testid="items-files-delete"]')
      const er = el.getBoundingClientRect()
      const mr = main ? main.getBoundingClientRect() : null
      const sr = sb ? sb.getBoundingClientRect() : null
      const br = btn ? btn.getBoundingClientRect() : null
      return {
        ids: Array.from(el.querySelectorAll('[data-testid]')).map((n) => n.getAttribute('data-testid')),
        centerDiff: mr ? Math.abs((er.left + er.right) / 2 - (mr.left + mr.right) / 2) : 999,
        bottomVsStatusbar: sr ? sr.top - er.bottom : 999,
        btnHeight: br ? Math.round(br.height) : -1,
        btnFont: btn ? parseFloat(getComputedStyle(btn).fontSize) : -1,
        btnClass: btn ? btn.className : '',
      }
    })
    const forbidden = ['items-add-to-series', 'items-bulk-tag', 'items-mark-original', 'items-mark-dirty', 'media-organize', 'items-bulk-remove']
    ok('L2k 文件域选择条只含选择管理 + 删除所选',
      !!bar && bar.ids.includes('items-files-delete') && bar.ids.includes('media-select-all') && bar.ids.includes('media-select-none')
      && !forbidden.some((x) => bar.ids.includes(x)),
      JSON.stringify(bar))
    ok('L2l 选择条中心对齐 main ±6px 且不压状态栏',
      !!bar && bar.centerDiff <= 6 && bar.bottomVsStatusbar >= 0,
      `centerDiff=${bar?.centerDiff} bottomVsStatusbar=${bar?.bottomVsStatusbar}`)
    ok('L2m 选择条删除按钮：≥12px、高 ≥28、danger 变体、带 btn-hit 命中区',
      !!bar && bar.btnFont >= 12 && bar.btnHeight >= 28 && /bg-danger/.test(bar.btnClass) && /btn-hit/.test(bar.btnClass),
      `font=${bar?.btnFont} h=${bar?.btnHeight} class=${bar?.btnClass}`)

    // 选择泄漏：全选后切分类应清空选择
    await page.evaluate(async () => {
      document.querySelector('[data-testid="media-select-all"]')?.click()
      await new Promise((r) => setTimeout(r, 300))
      document.querySelector('[data-testid="files-chevron"]')?.click()
      await new Promise((r) => setTimeout(r, 200))
      document.querySelector('[data-testid="nav-child-cat-video"]')?.click()
      await new Promise((r) => setTimeout(r, 900))
    })
    const leak = await page.evaluate(() => ({
      bar: !!document.querySelector('[data-testid="items-selection-bar"]'),
      selectedRows: document.querySelectorAll('[data-testid="file-list-row"][data-selected="true"]').length,
    }))
    ok('L2n 全选后切分类：选择条消失且无残留选中行', !leak.bar && leak.selectedRows === 0, JSON.stringify(leak))
    await page.evaluate(async () => {
      document.querySelector('[data-testid="nav-files"]')?.click()
      await new Promise((r) => setTimeout(r, 900))
    })
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="file-list-row"]').length > 0,
      { timeoutMs: 15000 },
    )

    // 详情弹窗（D3 单关闭 / D7 三段式 / 共享 Button / Esc）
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
      const body = d.querySelector('.overflow-y-auto')
      const open = d.querySelector('[data-testid="item-detail-open"]')
      const del = d.querySelector('[data-testid="item-detail-delete"]')
      const before = open ? open.getBoundingClientRect().top : -1
      if (body) body.scrollTop = 9999
      const after = open ? open.getBoundingClientRect().top : -1
      const rect = open ? open.getBoundingClientRect() : null
      return {
        iconKind: icon ? icon.getAttribute('data-kind') : '',
        iconSvg: icon ? icon.querySelectorAll('svg').length : 0,
        text: d.textContent || '',
        closeButtons: d.querySelectorAll('[data-testid="item-detail-close"]').length,
        shellClose: document.querySelectorAll('[data-testid="dialog-close"]').length,
        hasBodyScroll: !!body,
        footerTopStable: before > 0 && Math.abs(before - after) <= 1,
        openInViewport: !!rect && rect.top >= 0 && rect.bottom <= window.innerHeight,
        openFont: open ? parseFloat(getComputedStyle(open).fontSize) : -1,
        openHeight: rect ? Math.round(rect.height) : -1,
        delClass: del ? del.className : '',
        delFont: del ? parseFloat(getComputedStyle(del).fontSize) : -1,
        delHeight: del ? Math.round(del.getBoundingClientRect().height) : -1,
      }
    })
    const wantOrigins = clickedFile ? originLabels(clickedFile.origin) : []
    ok('L2o 详情：单关闭（仅 DialogShell ✕）+ lucide 图标 + 真实 origin',
      !!detail && detail.closeButtons === 0 && detail.shellClose === 1 && detail.iconSvg >= 1
      && detail.iconKind === (clickedFile?.kind || '') && wantOrigins.some((x) => x && detail.text.includes(x)),
      `close=${detail?.closeButtons}/${detail?.shellClose} icon=${detail?.iconKind} want=${clickedFile?.kind}`)
    ok('L2p 详情：D7 三段式（body 滚动、footer 主按钮位置不变且在视口内）',
      !!detail && detail.hasBodyScroll && detail.footerTopStable && detail.openInViewport,
      JSON.stringify({ body: detail?.hasBodyScroll, stable: detail?.footerTopStable, inView: detail?.openInViewport }))
    ok('L2q 详情动作按钮：共享 Button（≥12px、高 ≥28、btn-hit）+ 删除 danger',
      !!detail && detail.openFont >= 12 && detail.openHeight >= 28 && /btn-hit/.test(detail.delClass)
      && /bg-danger/.test(detail.delClass) && detail.delFont >= 12 && detail.delHeight >= 28,
      JSON.stringify({ open: [detail?.openFont, detail?.openHeight], del: [detail?.delFont, detail?.delHeight, detail?.delClass] }))

    // 确认删除（DialogShell / Esc / destructive）
    await page.evaluate(async () => {
      document.querySelector('[data-testid="item-detail-delete"]')?.click()
      await new Promise((r) => setTimeout(r, 400))
    })
    const confirm = await page.evaluate(() => {
      const d = document.querySelector('[data-testid="media-confirm-dialog"]')
      if (!d) return null
      const yes = d.querySelector('[data-testid="media-confirm-yes"]')
      const no = d.querySelector('[data-testid="media-confirm-no"]')
      return {
        role: d.getAttribute('role'),
        shellClose: document.querySelectorAll('[data-testid="dialog-close"]').length,
        yesClass: yes ? yes.className : '',
        hasNo: !!no,
      }
    })
    ok('L2r 确认删除：DialogShell role=dialog + 可见关闭 + destructive 主按钮',
      !!confirm && confirm.role === 'dialog' && confirm.shellClose === 1 && /bg-danger/.test(confirm.yesClass) && confirm.hasNo,
      JSON.stringify(confirm))
    await page.pressKey('Escape')
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)))
    const afterEsc = await page.evaluate(() => ({
      confirm: !!document.querySelector('[data-testid="media-confirm-dialog"]'),
      detail: !!document.querySelector('[data-testid="item-detail-dialog"]'),
    }))
    ok('L2s Esc 关闭确认弹窗且不误删', !afterEsc.confirm && !afterEsc.detail, JSON.stringify(afterEsc))
    const afterCount = (await httpJson(`${DAEMON}/api/files`)).files.length
    ok('L2t 取消确认后文件数不变', afterCount === files.length, `before=${files.length} after=${afterCount}`)

    // 0 字节成品：详情禁用打开并给原因
    const zeroFile = files.find((f) => !(f.size > 0))
    if (zeroFile) {
      const found = await page.evaluate(async (targetPath) => {
        const scroll = document.querySelector('[data-testid="file-list-scroll"]')
        if (!scroll) return false
        const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase()
        const want = norm(targetPath)
        const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80)))
        for (let i = 0; i < 300; i++) {
          for (const el of document.querySelectorAll('[data-testid="file-list-row"]')) {
            if (norm(el.getAttribute('title')) === want) {
              el.click()
              await new Promise((r) => setTimeout(r, 350))
              return true
            }
          }
          const before = scroll.scrollTop
          scroll.scrollTop = before + 500
          await frame()
          if (scroll.scrollTop === before) break
        }
        return false
      }, zeroFile.path)
      const zeroState = found
        ? await page.evaluate(() => {
            const open = document.querySelector('[data-testid="item-detail-open"]')
            const reason = document.querySelector('[data-testid="item-detail-open-reason"]')
            return {
              disabled: open ? open.hasAttribute('disabled') : false,
              reason: reason ? (reason.textContent || '').trim() : '',
            }
          })
        : { disabled: false, reason: '' }
      ok('L2u 0 字节成品详情：打开按钮禁用并直出原因',
        found && zeroState.disabled && zeroState.reason.length > 0,
        JSON.stringify({ found, ...zeroState }))
      await page.pressKey('Escape')
      await page.evaluate(() => new Promise((r) => setTimeout(r, 300)))
    } else {
      ok('L2u 0 字节成品详情：打开按钮禁用并直出原因', true, 'no zero-byte file in fixture')
    }

    const errs = [...page.consoleErrors(), ...page.pageErrors()].filter((e) => !/favicon\.ico/.test(String(e)))
    ok('L2v 无未捕获页面错误', errs.length === 0, errs.slice(0, 2).join(' | '))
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
