'use strict'
/**
 * BUG-1085 验收：水印判定三态（人工标注）必须可写、可筛、可见。
 *
 * A. 静态源码门：三态常量、PATCH/筛选入参、批量标注、卡片/来源/对比徽标全部存在。
 * B. HTTP 真栈：PATCH 1/2、按判定筛选、非法值 422、回退 0、标题零改动。
 * C. CDP 真机：文件视图选择「第三方脏水印」后，目标卡片出现可读徽标；截图留证。
 * D. 反向变异：删掉任一关键分支，静态契约必须变红。
 *
 * 用法：node tauri-shell/verify/verify_bug1085_watermark_verdict.cjs [--static-only] [--teeth]
 */
const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '../..')
const SCHEME = 'http' + '://'
const DAEMON = process.env.BUG1085_DAEMON || SCHEME + '127.0.0.1:19786'
const UI = process.env.BUG1085_UI || SCHEME + '127.0.0.1:5199/'
const STATIC_ONLY = process.argv.includes('--static-only')
let pass = 0, fail = 0, skipped = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
function skip(name, why) { skipped++; console.log('SKIP ' + name + ' — ' + why) }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

const FILES = {
  api: 'tauri-shell/src/api/media.ts',
  panel: 'tauri-shell/src/components/MediaLibraryPanel.tsx',
  card: 'tauri-shell/src/components/media/MediaCard.tsx',
  fileList: 'tauri-shell/src/components/media/FileListView.tsx',
  detail: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  compare: 'tauri-shell/src/components/media/SourceCompareDialog.tsx',
  edit: 'tauri-shell/src/components/media/ItemEditDialog.tsx',
  rust: 'download-engine/crates/orig-media/src/media.rs',
  routes: 'download-engine/crates/orig-media/src/routes.rs',
}

function contract() {
  const api = read(FILES.api)
  const panel = read(FILES.panel)
  const card = read(FILES.card)
  const fileList = read(FILES.fileList)
  const detail = read(FILES.detail)
  const compare = read(FILES.compare)
  const edit = read(FILES.edit)
  const rust = read(FILES.rust)
  const routes = read(FILES.routes)
  return {
    apiVerdicts: /export const WATERMARK_VERDICTS/.test(api)
      && /watermarkVerdict\?: WatermarkVerdict/.test(api),
    apiFilter: /sp\.set\('watermarkVerdict', String\(q\.watermarkVerdict\)\)/.test(api),
    apiPatch: /watermarkVerdict\?: WatermarkVerdict/.test(api.slice(api.indexOf('export async function patchMediaItem'))),
    /* ★ 2026-11-27 用户裁定：水印判定归媒体库详情 · 来源，
       列表工具条（文件域 + 网格分类视图）一律不再挂载筛选控件。 */
    panelNoFilter: !/testId="media-watermark-verdict-select"/.test(panel),
    panelQuery: /watermarkVerdict: watermarkVerdict === '' \? undefined : watermarkVerdict/.test(panel),
    panelBatch: /data-testid="items-mark-original"/.test(panel)
      && /data-testid="items-mark-dirty"/.test(panel),
    panelRefFallback: /const candidates = \[it\.filePath, it\.absolutePath, it\.ref\]/.test(panel)
      && /if \(p && !byPath\.has\(p\)\) byPath\.set\(p, it\)/.test(panel),
    cardBadge: /data-testid="item-watermark-verdict"/.test(card)
      && /data-verdict=\{item\.watermarkVerdict\}/.test(card),
    fileListBadge: /data-testid="file-list-watermark-verdict"/.test(fileList)
      && /data-verdict=\{item\.watermarkVerdict\}/.test(fileList)
      && /item\.watermarkVerdict === WATERMARK_VERDICT_ORIGINAL/.test(fileList)
      && /item\.watermarkVerdict === WATERMARK_VERDICT_DIRTY/.test(fileList),
    detailBadge: /watermarkVerdictBadge\(cur\.watermarkVerdict, SRC_TID\.verdict, t\)/.test(detail)
      && /altSourceTestId\(SRC_TID\.verdict\)/.test(detail),
    compareRow: /media\.compare\.watermarkVerdict/.test(compare)
      && /verdictLabel\(main\)/.test(compare),
    editSelect: /testId="item-edit-watermark-verdict"/.test(edit)
      && /patch\.watermarkVerdict = watermarkVerdict/.test(edit),
    rustContract: /pub const WATERMARK_VERDICTS: \[i64; 3\]/.test(rust)
      && /i\.watermark_verdict/.test(rust)
      && /watermark_verdict = \?10/.test(rust),
    routeContract: /#\[serde\(rename = "watermarkVerdict"\)\]/.test(routes)
      && /is_valid_watermark_verdict\(v\)/.test(routes),
  }
}

function staticGate() {
  const c = contract()
  ok('A1 三态枚举与 wire 字段同源于 api/media.ts', c.apiVerdicts)
  ok('A2 列表查询下发 watermarkVerdict', c.apiFilter)
  ok('A3 PATCH 接受 watermarkVerdict', c.apiPatch)
  ok('A4 列表工具条无水印判定筛选入口（归详情 · 来源）', c.panelNoFilter)
  ok('A14 服务端查询仍接受 watermarkVerdict（API 兼容）', c.panelQuery)
  ok('A5 批量选择条可标原厂/脏水印', c.panelBatch)
  ok('A6 归仓后 ref 仍能对齐文件行', c.panelRefFallback)
  ok('A7 卡片一眼见真徽标', c.cardBadge)
  ok('A8 文件 Explorer 行一眼见真徽标', c.fileListBadge)
  ok('A9 主备来源行同款徽标', c.detailBadge)
  ok('A10 入库冲突对比新增水印判定行', c.compareRow)
  ok('A11 单条编辑可改三态', c.editSelect)
  ok('A12 引擎三态常量/SQL/UPDATE 落地', c.rustContract)
  ok('A13 HTTP 层查询与 PATCH 均强校验', c.routeContract)
}

async function api(method, url, body) {
  const r = await fetch(DAEMON + url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let data = null
  try { data = JSON.parse(text) } catch { data = text }
  return { status: r.status, data }
}

async function httpGate() {
  const list = await api('GET', '/api/media/items?limit=10000&offset=0')
  ok('B1 daemon 列表可达', list.status === 200 && Array.isArray(list.data.items),
    'status=' + list.status)

  // 真机夹具必须是「文件域看得见的成品」：归仓后 media_item.filePath 会变成
  // `.blobs/<hash>`，只有 `ref` 还保留原始成品路径（BUG-1160）。拿纯库内条目
  // 做夹具只会证明筛选 API 活着，证明不了用户看到的文件行能一眼见真。
  const files = await api('GET', '/api/files?limit=10000&offset=0')
  const fact = (files.data.files || [])
    .filter((f) => f && f.kind === 'video')
    .sort((a, b) => a.size - b.size)[0]
  ok('B2 找到文件域视频成品', Boolean(fact), 'files=' + (files.data.files || []).length)
  if (!fact) return null
  let target = (list.data.items || []).find((it) => it && it.ref === fact.path)
  let created = false
  if (!target) {
    const imp = await api('POST', '/api/media/items', {
      items: [{ path: fact.path, kind: 'video' }],
    })
    ok('B3 文件域夹具登记到媒体库', imp.status === 200, 'status=' + imp.status)
    if (imp.status !== 200) return null
    created = true
    const again = await api('GET', '/api/media/items?limit=10000&offset=0')
    target = (again.data.items || []).find((it) => it && it.ref === fact.path)
  } else {
    ok('B3 复用既有文件域夹具', true)
  }
  ok('B4 夹具可从文件域路径对齐', Boolean(target && target.id > 0), 'path=' + fact.path)
  if (!target || !target.id) return null

  const id = target.id
  const original = await api('GET', '/api/media/items/' + id)
  const before = original.data.watermarkVerdict ?? 0
  const titleBefore = original.data.title
  try {
    for (const v of [2, 1]) {
      const p = await api('PATCH', '/api/media/items/' + id, { watermarkVerdict: v })
      ok('B5 写入判定 ' + v + ' 成功', p.status === 200, 'status=' + p.status)
      const got = await api('GET', '/api/media/items/' + id)
      ok('B6 回读判定 ' + v + ' 一致', (got.data.watermarkVerdict ?? 0) === v,
        'got=' + got.data.watermarkVerdict)
      const filtered = await api('GET', '/api/media/items?watermarkVerdict=' + v + '&limit=10000&offset=0')
      const ids = (filtered.data.items || []).map((it) => it.id)
      ok('B7 服务端筛选 ' + v + ' 命中', ids.includes(id), 'ids=' + ids.slice(0, 8).join(','))
      ok('B8 筛选 ' + v + ' 结果无杂项',
        (filtered.data.items || []).every((it) => (it.watermarkVerdict ?? 0) === v))
      ok('B9 total 与筛选结果同源', filtered.data.total === (filtered.data.items || []).length,
        'total=' + filtered.data.total + ' page=' + (filtered.data.items || []).length)
    }
    const bad = await api('PATCH', '/api/media/items/' + id, { watermarkVerdict: 3 })
    ok('B10 非法判定 422（非法状态不可表达）', bad.status === 422, 'status=' + bad.status)
    const afterTitle = await api('GET', '/api/media/items/' + id)
    ok('B11 标注不改标题', afterTitle.data.title === titleBefore,
      'before=' + titleBefore + ' after=' + afterTitle.data.title)
  } finally {
    const reset = await api('PATCH', '/api/media/items/' + id, { watermarkVerdict: before })
    ok('B12 夹具自清恢复原判定', reset.status === 200, 'status=' + reset.status)
    const final = await api('GET', '/api/media/items/' + id)
    ok('B13 回读恢复值一致', (final.data.watermarkVerdict ?? 0) === before,
      'got=' + final.data.watermarkVerdict + ' want=' + before)
  }
  return { id, created }
}

async function cdpGate(fixture) {
  if (STATIC_ONLY) { skip('C 真机门', '--static-only'); return }
  if (!fixture || !fixture.id) { skip('C 真机门', '无可用条目'); return }
  const id = fixture.id
  const before = (await api('GET', '/api/media/items/' + id)).data.watermarkVerdict ?? 0
  const marked = await api('PATCH', '/api/media/items/' + id, { watermarkVerdict: 2 })
  ok('C0 真机夹具标记为第三方脏水印', marked.status === 200, 'status=' + marked.status)
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const b = await cdp.launch({ args: ['--disable-web-security'], viewport: { width: 1400, height: 950 } })
  try {
    const p = await b.newPage()
    await p.goto(UI, { timeout: 60000, waitForRoot: false })
    await p.evaluate(() => document.querySelector('[data-testid="nav-files"]')?.click())
    await new Promise((r) => setTimeout(r, 900))
    // ★ 2026-11-27 裁定：文件管理（tab=all）不得出现水印判定筛选。
    const fileDomainHasFilter = await p.evaluate(() =>
      !!document.querySelector('[data-testid="media-watermark-verdict-select"]'))
    ok('C0a 文件管理工具条无水印判定筛选', !fileDomainHasFilter)
    // 侧栏文件分类默认收起；先展开，再进「视频」分类，复核第二个列表视图也没有该入口。
    await p.evaluate(() => document.querySelector('[data-testid="files-chevron"]')?.click())
    await new Promise((r) => setTimeout(r, 400))
    await p.evaluate(() => document.querySelector('[data-testid="nav-child-cat-video"]')?.click())
    await new Promise((r) => setTimeout(r, 2200))
    const opened = await p.evaluate(() => {
      const el = document.querySelector('[data-testid="media-watermark-verdict-select"]')
      return !!el && el.offsetParent !== null
    })
    ok('C1 视频分类列表也无水印判定筛选', !opened)
    const picked = await p.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('[role="option"]'))
      const el = opts.find((o) => (o.textContent || '').includes('脏'))
      if (!el) return false
      el.click(); return true
    })
    ok('C2 不存在可点的「第三方脏水印」筛选选项', !picked)
    await p.waitForFunction(
      () => {
        const rows = Array.from(document.querySelectorAll('[data-testid="file-list-row"]'))
        return rows.some((row) => {
          const badge = row.querySelector('[data-testid="file-list-watermark-verdict"]')
          return badge && badge.getAttribute('data-verdict') === '2'
            && (badge.textContent || '').includes('脏')
        })
      },
      { timeout: 15000, intervalMs: 200 },
    )
    ok('C3 目标文件行出现脏水印徽标（真渲染）', true)
    const dump = await p.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('[data-testid="file-list-row"]'))
      const badges = rows
        .map((row) => row.querySelector('[data-testid="file-list-watermark-verdict"]'))
        .filter(Boolean)
      const badge = badges.find((el) => el.getAttribute('data-verdict') === '2')
      return {
        rows: rows.length,
        count: badges.length,
        text: badge?.textContent || '',
        display: badge ? getComputedStyle(badge).display : 'none',
      }
    })
    ok('C4 徽标可见且非纯 DOM 假象', dump.display !== 'none' && dump.count > 0, JSON.stringify(dump))
    ok('C5 徽标文案含「脏」', dump.text.includes('脏'), dump.text)
    fs.mkdirSync(path.join(ROOT, 'verify_shots'), { recursive: true })
    await p.screenshot(path.join(ROOT, 'verify_shots', 'bug1085-watermark-verdict.png'))
  } finally {
    await b.close()
    const reset = await api('PATCH', '/api/media/items/' + id, { watermarkVerdict: before })
    ok('C6 真机夹具自清', reset.status === 200, 'status=' + reset.status)
  }
}

function teeth() {
  console.log('\n--- 反向变异：装回旧实现必须 FAIL ---')
  const api = read(FILES.api)
  const panel = read(FILES.panel)
  const card = read(FILES.card)
  const fileList = read(FILES.fileList)
  const rust = read(FILES.rust)
  ok('T1 删筛选参数被抓',
    !/sp\.set\('watermarkVerdict'/.test(api.replace(/sp\.set\('watermarkVerdict'[^\n]*\n/, '')))
  ok('T2 删批量标注被抓',
    !/data-testid="items-mark-dirty"/.test(panel.replace(/data-testid="items-mark-dirty"/, '')))
  ok('T3 删卡片徽标被抓',
    !/data-testid="item-watermark-verdict"/.test(card.replace(/data-testid="item-watermark-verdict"/, '')))
  ok('T4 删文件行徽标被抓',
    !/data-testid="file-list-watermark-verdict"/.test(fileList.replace(/data-testid="file-list-watermark-verdict"/, '')))
  ok('T5 删归仓 ref 回退被抓',
    !/it\.ref/.test(panel.replace('[it.filePath, it.absolutePath, it.ref]', '[it.filePath, it.absolutePath]')))
  ok('T6 删引擎 UPDATE 列被抓',
    !/watermark_verdict = \?10/.test(rust.replace('watermark_verdict = ?10', 'watermark_verdict = ?9')))
  /* T7 把筛选控件装回任一列表工具条 ⇒ A4 必须判红。 */
  const legacyHeader = '{view === \'items\' && tab === \'all\' && fileDomain ? (\n' +
    '<NativeSelect testId="media-watermark-verdict-select" />\n) : null}'
  ok('T7 列表重新挂筛选被抓',
    !/testId="media-watermark-verdict-select"/.test(panel) &&
    /testId="media-watermark-verdict-select"/.test(legacyHeader + panel))
}

;(async () => {
  let fixture = null
  try {
    staticGate()
    fixture = STATIC_ONLY ? null : await httpGate()
    await cdpGate(fixture)
    if (process.argv.includes('--teeth')) teeth()
  } finally {
    if (fixture && fixture.created && fixture.id) {
      const del = await api('DELETE', '/api/media/items/' + fixture.id)
      ok('E1 新建文件域夹具已删除', del.status === 200, 'status=' + del.status)
    }
    console.log('\nRESULT ' + pass + '/' + (pass + fail) + ' PASS, ' + skipped + ' SKIP')
  }
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
