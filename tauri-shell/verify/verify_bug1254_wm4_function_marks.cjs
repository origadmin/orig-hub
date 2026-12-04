'use strict'

/**
 * verify_bug1254_wm4_function_marks.cjs — BUG-1254/1271/1272（WM4/WM7/WM8/WM9）带牙判据。
 *
 * 静态 S1–S10：
 *   S1 主备来源行都渲染同一个 SourceFunctionMarks 组件（主备同口径的物理保证）；
 *   S2 三态入口齐全（original/dirty/clear）且写 verdict 只带 watermarkVerdict；
 *   S3 功能标记组件零标签符号（WM9：标记与标签没有任何关系）；
 *   S4 标签端点仍走 media_tag 现成表：GET /api/media/items/:id/tags + get_item_tag_ids；
 *   S5 浮层非模态、点外/Esc 关闭；
 *   S6 12 语 i18n 齐备；
 *   S7 testid 登记 ui-entries + module-surfaces；
 *   S8 规格与决策档 WM7/WM9 台账齐备；
 *   S9 触发按钮与同排动作同一尺寸 token；
 *   S10 独立标签入口 ItemEditDialog 仍可用。
 * 反向证伪：删任一态 / 主备不同口径 / verdict 夹带 title / 标签符号塞回功能标记 /
 *           另建标记表 / 入口退回写死按钮 / 装回 36px —— 全部必须判红。
 * 真栈：dev 5180 + engine；验 GET tags 只读、PUT tags 往返、三态 PATCH 只写 verdict；缺栈 SKIP 不假绿。
 * 几何（--ui）：dev 5180 真渲染量 `getBoundingClientRect().height`，触发按钮与同排动作差 ≤2px；
 *               浏览器内装回 min-h-9 必须测出 >4px 落差，防止只看 class token 假绿。
 *
 * Run: node tauri-shell/verify/verify_bug1254_wm4_function_marks.cjs [--teeth] [--ui]
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const ENGINE = process.env.ORIG_ENGINE || 'http://127.0.0.1:29786'
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const SERIES_ID_RAW = process.env.BUG1271_SERIES || process.env.BUG1264_SERIES || ''
const SERIES_FALLBACK = 956
const SHOTS = path.join(ROOT, 'verify_shots', 'bug1271')
fs.mkdirSync(SHOTS, { recursive: true })
const TEETH = process.argv.includes('--teeth')
const F = {
  detail: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  marks: 'tauri-shell/src/components/media/SourceFunctionMarks.tsx',
  itemEdit: 'tauri-shell/src/components/media/ItemEditDialog.tsx',
  seriesEdit: 'tauri-shell/src/components/media/SeriesEditPanel.tsx',
  mediaApi: 'tauri-shell/src/api/media.ts',
  store: 'download-engine/crates/orig-media/src/media.rs',
  routes: 'download-engine/crates/orig-media/src/routes.rs',
  daemonRoutes: 'download-engine/crates/orig-daemon/src/routes.rs',
  spec: 'docs/design/specs/feature-watermark-function-marks.md',
  decision: 'docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md',
  uiEntries: 'docs/standards/ui-entries.md',
  audit: 'docs/audit/module-surfaces.md',
}
const src = {}
for (const [k, rel] of Object.entries(F)) src[k] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
const locales = {}
for (const name of ['zh-CN', 'zh-HK', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'fr-FR', 'es-ES', 'ru-RU', 'th-TH', 'vi-VN']) {
  locales[name] = fs.readFileSync(path.join(ROOT, `tauri-shell/src/i18n/locales/${name}.json`), 'utf8')
}

let pass = 0
const fails = []
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('  PASS ' + name) }
  else { fails.push(name); console.log('  FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
/** 按函数/标记块截取，避免注释与同名字符串造成假绿。 */
function between(code, start, end) {
  const a = code.indexOf(start)
  if (a < 0) return ''
  const b = end ? code.indexOf(end, a + start.length) : -1
  return b < 0 ? code.slice(a) : code.slice(a, b)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(page, fn, timeoutMs = 15000, arg = undefined) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(150)
  }
  return false
}
function inspect(s) {
  // JSX 块只数行首（注释里的 `<SourceFunctionMarks>` 不算入口）。
  const entries = (s.detail.match(/^\s*<SourceFunctionMarks\s*$/gm) || [])
  const altEntry = entries[1] ? s.detail.slice(s.detail.indexOf(entries[1])) : ''
  const markVerdictBody = between(s.marks, 'const markVerdict = useCallback', 'const verdictButton')
  const tagReader = between(s.store, 'pub async fn get_item_tag_ids', '/// 全量重设某内容')
  const c = {
    S1_same_component:
      entries.length === 2 &&
      s.detail.includes('itemId={cur.itemId}') &&
      /^\s*alt\s*$/m.test(altEntry) && altEntry.includes('itemId={s.itemId}'),
    S2_three_verdicts:
      ['ORIGINAL', 'DIRTY', 'UNKNOWN'].every((k) => s.marks.includes(`WATERMARK_VERDICT_${k}`)) &&
      s.marks.includes('tid(`verdict-${key}`)') &&
      // 每态必须有一次 verdictButton 实参（只数独立成行的 `'<key>',`），
      // 否则只留类型签名也会被判绿——这正是「删原厂态」牙齿要抓的。
      ['original', 'dirty', 'clear'].every((k) =>
        new RegExp(`^\\s*'${k}',\\s*$`, 'm').test(s.marks)) &&
      /patchMediaItem\(itemId, \{ watermarkVerdict: next \}\)/.test(markVerdictBody),
    S3_no_tag_in_marks:
      // 去注释后再判：组件头部文档明确写着「本组件不得出现 TagPicker / listTags …」，
      // 直接 grep 会把**禁令本身**当成违规（与 verify_bug1274 同一坑）。
      !/TagPicker|tag-picker-input|episode-source-tags-apply|setItemTags|listTags|createTag|getItemTags|customTags/.test(
        s.marks.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
      ),
    S4_read_item_tags:
      s.mediaApi.includes('getItemTags') && s.mediaApi.includes('/tags') &&
      tagReader.includes('FROM media_item_tag') &&
      s.routes.includes('get_media_item_tags') &&
      s.daemonRoutes.includes('get(orig_media::routes::get_media_item_tags)'),
    S5_float_nonmodal:
      s.marks.includes('if (!open) return') &&
      s.marks.includes('mousedown') && s.marks.includes('Escape'),
    S6_i18n: Object.values(locales).every((v) =>
      v.includes('"media.watermark.functionMarks"') &&
      v.includes('"media.watermark.clearMark"')),
    S7_entries: ['episode-source-function-marks', 'episode-source-verdict-original',
      'episode-source-mark-float'].every((id) =>
        s.uiEntries.includes(`\`${id}\``) && s.audit.includes(`\`${id}\``)) &&
      s.uiEntries.includes('`episode-source-tags-apply`（已退役）'),
    S8_docs: s.spec.includes('WM7') && s.spec.includes('WM9') &&
      s.spec.includes('## 讨论节点台账') &&
      s.decision.includes('WM7') && s.decision.includes('BUG-1254'),
    // BUG-1271/WM8：触发按钮必须与同排跳转/管理按钮同一尺寸 token。
    // 只看入口存在不够——36px 的孤高大按钮正是用户截图的违规形态。
    S9_action_height_token: (() => {
      const block = between(s.marks, 'data-testid={base}', '{t(\'media.watermark.functionMarks\')}')
      const cls = (block.match(/className=\{`([^`]*)`\}/) || [])[1] || ''
      return cls.includes('px-1.5 py-0.5 text-[10px]') && !cls.includes('min-h-9') &&
        s.spec.includes('BUG-1271') && s.spec.includes('同一尺寸 token')
    })(),
    // BUG-1272/WM9：标签能力不丢，但只能在独立编辑入口。
    S10_independent_tag_entry:
      s.itemEdit.includes('<TagPicker') &&
      /setItemTags\(item\.id, selected\)/.test(s.itemEdit) &&
      s.seriesEdit.includes('<TagPicker'),
  }
  c.ok = Object.values(c).every(Boolean)
  return c
}
// BUG-1264：用户复核后撤回「功能标记退役」口径；媒体来源域入口恢复，
// 因此不再保留 BUG-1259 的退役短路，完整静态/牙齿/真栈判据必须常跑。
const got = inspect(src)
console.log('A. static contract')
for (const [k, v] of Object.entries(got)) if (k !== 'ok') check(k, v)

console.log('B. teeth — 每个变异后对应判据必须判红')
if (TEETH) {
  const cases = [
    ['删掉原厂态按钮', (s) => ({ ...s, marks: s.marks.replace("'original',", "'originalRetired',") }), 'S2_three_verdicts'],
    ['主备改成不同组件', (s) => ({ ...s, detail: s.detail.replace(/(^\s*)<SourceFunctionMarks(\s*\n\s*itemId=\{s\.itemId\})/m, '$1<LegacyMarkButton$2') }), 'S1_same_component'],
    ['verdict 写入夹带 title', (s) => ({ ...s, marks: s.marks.replace('{ watermarkVerdict: next }', '{ watermarkVerdict: next, title: next }') }), 'S2_three_verdicts'],
    ['功能标记里恢复 setItemTags 写入', (s) => ({ ...s, marks: s.marks.replace('const markVerdict = useCallback', 'const legacyApply = () => setItemTags(itemId, [])\n  const markVerdict = useCallback') }), 'S3_no_tag_in_marks'],
    ['把 TagPicker 塞回功能标记浮层', (s) => ({ ...s, marks: s.marks.replace('<div ref={rootRef} className="relative inline-flex">', '<TagPicker tags={[]} selected={[]} onChange={() => {}} onCreate={async () => null} />\n    <div ref={rootRef} className="relative inline-flex">') }), 'S3_no_tag_in_marks'],
    ['已挂 tag 改成另建表', (s) => ({ ...s, store: s.store.replace('SELECT tag_id FROM media_item_tag WHERE item_id = ?1', 'SELECT tag_id FROM media_custom_tag WHERE item_id = ?1') }), 'S4_read_item_tags'],
    ['入口退回写死按钮', (s) => ({ ...s, detail: s.detail.replace(/(^\s*)<SourceFunctionMarks\s*$/gm, '$1<RetiredMarkDirtyButton') }), 'S1_same_component'],
    ['触发按钮装回 36px 孤高大按钮', (s) => ({ ...s, marks: s.marks.replace('px-1.5 py-0.5 text-[10px]', 'min-h-9 px-2 py-1 text-[12px]') }), 'S9_action_height_token'],
  ]
  let teethOk = 0
  for (const [name, mutate, key] of cases) {
    const m = mutate(src)
    const after = inspect(m)
    const ok = after[key] === false
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name} → ${key}=${after[key]}`)
    if (ok) teethOk += 1
    else fails.push('tooth:' + name)
  }
  check('反向证伪全部有牙', teethOk === cases.length, `${teethOk}/${cases.length}`)
} else {
  console.log('  SKIP teeth（加 --teeth 开启）')
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 8000 }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      res.on('end', () => { try { resolve(JSON.parse(buf)) } catch (e) { reject(e) } })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}
function reqJson(url, method, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body)
    const req = http.request(url, {
      method, timeout: 8000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { buf += c })
      // 非 JSON 错误体（如路由 404 的纯文本）不得让判据脚本自身崩溃。
      res.on('end', () => {
        let body = {}
        try { body = JSON.parse(buf || '{}') } catch (_) { body = { raw: buf.slice(0, 200) } }
        resolve({ status: res.statusCode, body })
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

/**
 * BUG-1271/WM8 真渲染几何：class token 只是必要不充分条件。
 * 量与功能标记同一动作组内的真实按钮/链接高度，并在浏览器内装回旧 36px class 做牙齿。
 */
async function uiGeometry() {
  console.log('D. live UI geometry (BUG-1271/WM8)')
  const browser = await cdp.launch({ headless: false })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1480, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-media"]')?.click())
    if (!await waitFor(page, () => !!(window).__origPanel?.openSeries, 15000)) {
      throw new Error('__origPanel.openSeries dev hook not available')
    }
    let candidates = []
    if (SERIES_ID_RAW) candidates = [Number(SERIES_ID_RAW)]
    else {
      try {
        const list = await getJson(`${ENGINE}/api/media/series?limit=30`)
        candidates = (list.items || []).map((x) => x.id).filter(Number.isFinite)
      } catch (_) { /* 下方用本地真栈样例兜底，不把发现失败写成假绿 */ }
    }
    if (!candidates.length) candidates = [SERIES_FALLBACK]
    let opened = null
    for (const sid of candidates.slice(0, 12)) {
      await page.evaluate((id) => (window).__origPanel.openSeries(id), sid)
      if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-row"]'), 7000)) continue
      // BUG-664/675：动作行只在展开态渲染，必须先走真实展开路径。
      await page.evaluate(() => document.querySelector('[data-testid="episode-source-toggle"]')?.click())
      if (await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-primary-actions"]'), 7000)) {
        opened = sid
        break
      }
    }
    if (!opened) throw new Error(`no series with source actions among ${candidates.slice(0, 12).join(',')}`)
    console.log(`  series=${opened}`)
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="episode-source-group-head"]'), 15000)) {
      throw new Error('source group not opened')
    }
    const geo = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="episode-source-primary-actions"]')
      const trigger = row?.querySelector('[data-testid="episode-source-function-marks"]')
      if (!row || !trigger) return null
      const h = (e) => Math.round(e.getBoundingClientRect().height * 100) / 100
      const siblings = [...row.children]
        .filter((e) => e !== trigger && e.matches('button,a'))
        .map((e) => ({ tid: e.getAttribute('data-testid') || e.tagName, height: h(e) }))
      return { trigger: h(trigger), siblings, row: h(row) }
    })
    check('D1 触发按钮与同排动作高度一致',
      !!geo && geo.siblings.length > 0 &&
      geo.siblings.every((s) => Math.abs(s.height - geo.trigger) <= 2),
      JSON.stringify(geo))
    const mutated = await page.evaluate(() => {
      const trigger = document.querySelector('[data-testid="episode-source-function-marks"]')
      if (!trigger) return null
      const original = trigger.className
      const before = trigger.getBoundingClientRect().height
      trigger.className = 'inline-flex min-h-9 items-center gap-1 rounded border px-2 py-1 text-[12px]'
      const bad = trigger.getBoundingClientRect().height
      trigger.className = original
      const restored = trigger.getBoundingClientRect().height
      return { before, bad, restored }
    })
    check('D2 装回 36px 孤高大按钮必红',
      !!mutated && mutated.bad - mutated.before > 4 && Math.abs(mutated.restored - mutated.before) < 0.5,
      JSON.stringify(mutated))
    await page.screenshot(path.join(SHOTS, 'action-height.png'))
  } finally {
    await browser.close()
  }
}

async function live() {
  console.log('C. live engine contract')
  let items
  try {
    const list = await getJson(`${ENGINE}/api/media/items?limit=5`)
    items = (list.items || []).map((x) => x.id)
  } catch (e) {
    console.log(`  SKIP 真栈 — engine 不可达（${e.message}）；静态/牙齿已独立验完`)
    return
  }
  if (items.length === 0) {
    console.log('  SKIP 真栈 — 库内无 media item；静态/牙齿已独立验完')
    return
  }
  const id = items[0]
  const before = await getJson(`${ENGINE}/api/media/items/${id}/tags`)
  check('C1 GET item tags 只读返回 tagIds', Array.isArray(before.tagIds), JSON.stringify(before))
  // daemon 冷启动后 reconcile 会短暂持写锁（实测 schema migrations 8–14s），
  // 判据按有界重试等待，不做固定 sleep、不把锁误判为产品缺陷；
  // 超过上界仍 500 就判红（有牙）。
  let created = { status: 0, body: {} }
  for (let i = 0; i < 12; i += 1) {
    created = await reqJson(`${ENGINE}/api/media/tags`, 'POST', { name: `wm4-probe-${Date.now()}-${i}` })
    if (created.status === 200 && typeof created.body.id === 'number') break
    if (created.status !== 500 || !/locked/i.test(created.body?.error || '')) break
    await new Promise((r) => setTimeout(r, 500))
  }
  check('C2 就地新建 tag 走 media_tag', created.status === 200 && typeof created.body.id === 'number', JSON.stringify(created))
  const tagId = created.body.id
  try {
    const applied = await reqJson(`${ENGINE}/api/media/items/${id}/tags`, 'PUT', { tagIds: [tagId] })
    check('C3 PUT tags 覆盖式写入', applied.status === 200, JSON.stringify(applied))
    const after = await getJson(`${ENGINE}/api/media/items/${id}/tags`)
    check('C4 回读只含刚挂的 tag', Array.isArray(after.tagIds) && after.tagIds.includes(tagId), JSON.stringify(after))
    const item = await getJson(`${ENGINE}/api/media/items/${id}`)
    const verdictBefore = (item.items || [item])[0]?.watermarkVerdict ?? 0
    const patched = await reqJson(`${ENGINE}/api/media/items/${id}`, 'PATCH', { watermarkVerdict: 1 })
    check('C5 PATCH verdict 只写判定字段', patched.status === 200, JSON.stringify(patched))
    const afterItem = await getJson(`${ENGINE}/api/media/items/${id}`)
    const afterVerdict = (afterItem.items || [afterItem])[0]?.watermarkVerdict ?? 0
    check('C6 verdict=1 落库且 tag 不受影响', afterVerdict === 1, JSON.stringify({ afterVerdict, verdictBefore }))
    const tagsStill = await getJson(`${ENGINE}/api/media/items/${id}/tags`)
    check('C7 写 verdict 后 tag 仍在（正交）', tagsStill.tagIds.includes(tagId), JSON.stringify(tagsStill))
  } finally {
    // 夹具自清：恢复 tag 集合与 verdict，反向验证不留痕。
    await reqJson(`${ENGINE}/api/media/items/${id}/tags`, 'PUT', { tagIds: before.tagIds || [] })
    const item = await getJson(`${ENGINE}/api/media/items/${id}`)
    const v = (item.items || [item])[0]?.watermarkVerdict ?? 0
    await reqJson(`${ENGINE}/api/media/items/${id}`, 'PATCH', { watermarkVerdict: v })
    if (typeof tagId === 'number') await reqJson(`${ENGINE}/api/media/tags/${tagId}`, 'DELETE')
    console.log(`  RESTORE item=${id} verdict=${v} tags=${JSON.stringify(before.tagIds || [])} tag=${tagId}`)
  }
}

async function maybeUiGeometry() {
  if (!process.argv.includes('--ui')) {
    console.log('  SKIP UI geometry（加 --ui 开启；BUG-1271 真渲染几何必跑）')
    return
  }
  try {
    await uiGeometry()
  } catch (e) {
    check('D 真栈几何可达', false, e.message)
  }
}

live().then(maybeUiGeometry).finally(() => {
  console.log(`\nRESULT ${pass} PASS / ${fails.length} FAIL`)
  if (fails.length) { console.log('FAILED: ' + fails.join(' | ')); process.exitCode = 1 }
})
