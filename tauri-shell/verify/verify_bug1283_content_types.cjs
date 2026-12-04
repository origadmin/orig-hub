#!/usr/bin/env node
'use strict'
/**
 * BUG-1283（方案 D）验收：内容类型是可增删改列表，且是校验/下拉/播放判据唯一真源。
 *
 * 用户裁定（2026-12-05）：选 D；内置 7 项只禁用不删，自定义项可删且存量回填 other；
 * 特典默认不可直放（只有源浏览），番外由用户在设置页新增，零代码改动。
 *
 * 四层判据：静态结构 → 反向证伪（teeth，装回旧实现必败）→ 真栈 API → 真栈 CDP。
 * 所有写入夹具自建自清，不碰内置项。
 */
const fs = require('node:fs')
const path = require('node:path')
const cdp = require('./lib/cdp.cjs')

const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const SHOTS = path.join(REPO, 'verify_shots', 'bug1283')
fs.mkdirSync(SHOTS, { recursive: true })
const APP = process.env.ORIG_VERIFY_URL || 'http://127.0.0.1:5180/'
const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
const FIXTURE_CODE = 'verify-spinoff-b1283'

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function inputs(over = {}) {
  return {
    schema: read('download-engine/crates/orig-media/src/schema.rs'),
    media: read('download-engine/crates/orig-media/src/media.rs'),
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    daemon: read('download-engine/crates/orig-daemon/src/routes.rs'),
    api: read('tauri-shell/src/api/media.ts'),
    panel: read('tauri-shell/src/components/MediaLibraryPanel.tsx'),
    item: read('tauri-shell/src/components/media/ItemEditDialog.tsx'),
    episode: read('tauri-shell/src/components/media/EpisodeEditPanel.tsx'),
    tpanel: read('tauri-shell/src/components/TgPanel.tsx'),
    detail: read('tauri-shell/src/components/media/SeriesDetail.tsx'),
    settings: read('tauri-shell/src/components/SettingsPanel.tsx'),
    nav: read('tauri-shell/src/nav/index.ts'),
    zh: read('tauri-shell/src/i18n/locales/zh-CN.json'),
    en: read('tauri-shell/src/i18n/locales/en-US.json'),
    ...over,
  }
}

function staticChecks(d) {
  const ok = []
  // S1 表 + 种子：内置 7 项，特典 playable=0，builtin=1。
  ok.push(/CREATE TABLE IF NOT EXISTS media_content_type/.test(d.schema))
  ok.push(/["']media_content_type["']/.test(d.schema))
  ok.push(/INSERT OR IGNORE INTO media_content_type/.test(d.schema))
  for (const code of ['main', 'pv', 'pt', 'trailer', 'special', 'omake', 'other']) {
    ok.push(d.schema.includes(`('${code}',`))
  }
  ok.push(/'special','特典',0,4,1,1/.test(d.schema))
  // S2 后端 CRUD + 校验真源切表。
  ok.push(/pub async fn list_content_types/.test(d.routes))
  ok.push(/pub async fn create_content_type/.test(d.routes))
  ok.push(/pub async fn patch_content_type/.test(d.routes))
  ok.push(/pub async fn delete_content_type/.test(d.routes))
  ok.push(/pub async fn validate_ingest_content_type_store/.test(d.routes))
  ok.push(/validate_ingest_content_type_store\(&st, req\.content_type\.as_deref\(\)\)/.test(d.routes))
  ok.push(/enabled_content_type_codes\(\)/.test(d.routes))
  ok.push((d.routes.match(/ITEM_CONTENT_TYPES\.contains/g) || []).length === 0)
  ok.push(/ContentTypeDeleteResult::Builtin/.test(d.routes))
  ok.push(/UPDATE media_item SET content_type = 'other' WHERE content_type = \?1/.test(d.media))
  ok.push(/\/api\/media\/content-types/.test(d.daemon))
  // S3 前端动态列表：五个消费点都订阅；label/播放判据来自类型项。
  ok.push(/export function fetchContentTypes/.test(d.api))
  ok.push(/export function useContentTypes/.test(d.api))
  ok.push(/export function contentTypePlayable/.test(d.api))
  for (const k of ['panel', 'item', 'episode', 'tpanel', 'detail']) {
    ok.push(/useContentTypes\(\)/.test(d[k]))
    ok.push(!/CONTENT_TYPES\.map/.test(d[k]))
  }
  ok.push(!/contentTypeLabelKey/.test(d.detail))
  ok.push(/contentTypePlayable\(ep\.contentType, contentTypes\)/.test(d.detail))
  // S4 设置页 CRUD。
  ok.push(/activeTab === 'contentTypes' && <ContentTypeSettings \/>/.test(d.settings))
  ok.push(/'contentTypes'/.test(d.nav))
  ok.push(/"sec\.contentTypes"/.test(d.zh) && /"sec\.contentTypes"/.test(d.en))
  if (process.env.DEBUG_STATIC) {
    ok.forEach((v, i) => { if (!v) console.error(`STATIC-FAIL[${i}]`) })
  }
  return ok.every(Boolean)
}

function teeth() {
  const base = inputs()
  if (!staticChecks(base)) {
    check('T0 基线静态断言全绿', false)
    return
  }
  check('T0 基线静态断言全绿', true)
  const cases = [
    ['删掉类型表种子', () => staticChecks(inputs({ schema: base.schema.replace('INSERT OR IGNORE INTO media_content_type', '/* removed */') }))],
    ['把特典改回可播放', () => staticChecks(inputs({ schema: base.schema.replace("'special','特典',0,4,1,1", "'special','特典',1,4,1,1") }))],
    ['恢复编译期常量校验', () => staticChecks(inputs({ routes: base.routes.replace('validate_ingest_content_type_store(&st, req.content_type.as_deref())', 'validate_ingest_content_type(req.content_type.as_deref())') }))],
    ['恢复播放判据隐式副作用', () => staticChecks(inputs({ detail: base.detail.replace('!photoEp && withBytes && contentTypePlayable(ep.contentType, contentTypes)', '!photoEp && withBytes') }))],
    ['撤掉设置页内容类型分区', () => staticChecks(inputs({ settings: base.settings.replace("{activeTab === 'contentTypes' && <ContentTypeSettings />}", '') }))],
    ['撤掉内置禁删', () => staticChecks(inputs({ routes: base.routes.replaceAll('ContentTypeDeleteResult::Builtin', 'ContentTypeDeleteResult::Deleted') }))],
  ]
  for (const [name, fn] of cases) {
    check(`牙齿 ${name}：装回旧实现必败`, fn() === false)
  }
}

async function apiJson(url, options) {
  const res = await fetch(url, options)
  const text = await res.text()
  let body
  try { body = JSON.parse(text) } catch { body = { raw: text.slice(0, 200) } }
  return { status: res.status, body }
}

async function apiLive() {
  const url = `${DAEMON}/api/media/content-types`
  const h = { 'Content-Type': 'application/json' }
  let created = false
  try {
    const list = await apiJson(url)
    check('A1 GET 内容类型 200 + 7 项内置', list.status === 200 && list.body.items?.length === 7, `status=${list.status} n=${list.body.items?.length}`)
    const special = list.body.items?.find((x) => x.code === 'special')
    check('A2 特典 playable=false（只源浏览）', special?.playable === false, JSON.stringify(special))
    check('A3 内置项 builtin=true', list.body.items?.filter((x) => x.builtin).length === 7)

    // 清理历史残留（上次异常退出），保证夹具自己干净。
    await apiJson(`${url}/${FIXTURE_CODE}`, { method: 'DELETE' })
    const add = await apiJson(url, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ code: FIXTURE_CODE, label: '验收番外', playable: true, sort: 99 }),
    })
    created = add.status === 200
    check('A4 POST 新增自定义类型 200', created, `status=${add.status} ${JSON.stringify(add.body)}`)

    const after = await apiJson(url)
    const mine = after.body.items?.find((x) => x.code === FIXTURE_CODE)
    check('A5 新增后在列表中可读（label/playable 同源）',
      mine?.label === '验收番外' && mine?.playable === true && mine?.builtin === false,
      JSON.stringify(mine))

    const patched = await apiJson(`${url}/${FIXTURE_CODE}`, {
      method: 'PATCH', headers: h, body: JSON.stringify({ label: '验收番外改', playable: false, enabled: false }),
    })
    const afterPatch = await apiJson(url)
    const changed = afterPatch.body.items?.find((x) => x.code === FIXTURE_CODE)
    check('A6 PATCH 改 label/playable/enabled 生效',
      patched.status === 200 && changed?.label === '验收番外改' && changed?.playable === false && changed?.enabled === false,
      `status=${patched.status} ${JSON.stringify(changed)}`)

    const reject = await apiJson(`${url}/main`, { method: 'DELETE' })
    check('A7 内置项删除被拒 400（只禁用不删）', reject.status === 400, `status=${reject.status} ${JSON.stringify(reject.body)}`)
  } catch (e) {
    check('A* 真栈 API 可达', false, String(e))
  } finally {
    if (created) {
      try { await apiJson(`${url}/${FIXTURE_CODE}`, { method: 'DELETE' }) } catch {}
    }
    const clean = await apiJson(url).catch(() => null)
    check('A8 夹具清理干净（残留 0）',
      clean?.status === 200 && !clean.body.items?.some((x) => x.code === FIXTURE_CODE),
      `n=${clean?.body?.items?.length}`)
  }
}

async function waitFor(page, fn, timeout = 8000, arg) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await page.evaluate(fn, arg)
    if (v) return v
    await sleep(120)
  }
  return null
}

async function uiLive() {
  let browser
  const url = `${DAEMON}/api/media/content-types/${FIXTURE_CODE}`
  try {
    browser = await cdp.launch({ headless: false })
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 1000 })
    await page.goto(APP, { waitForRoot: true, settleMs: 1200 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-settings"]')?.click())
    if (!await waitFor(page, () => !!document.querySelector('[data-testid="settings-tab-contentTypes"]'))) {
      throw new Error('settings-tab-contentTypes missing')
    }
    await page.evaluate(() => document.querySelector('[data-testid="settings-tab-contentTypes"]')?.click())
    if (!await waitFor(page, () => document.querySelectorAll('[data-testid^="content-type-row-"]').length >= 7)) {
      throw new Error('content-type rows missing')
    }
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid^="content-type-row-"]')].map((el) => ({
        code: el.getAttribute('data-testid').replace('content-type-row-', ''),
        playable: el.getAttribute('data-playable'),
        builtin: el.getAttribute('data-builtin'),
      })),
    )
    check('U1 设置页内容类型列表 7 行', rows.length === 7, JSON.stringify(rows.map((r) => r.code)))
    check('U2 特典行可播放=0（真 UI 属性）',
      rows.find((r) => r.code === 'special')?.playable === '0')
    await page.screenshot(path.join(SHOTS, '01-content-type-settings.png'))

    // 写入夹具（真 fetch + 落库回读，不用 stub 假成功）。
    // React 受控输入：必须用原生 setter + input 事件。
    const fill = (tid, value) => page.evaluate(({ tid, value }) => {
      const el = document.querySelector(`[data-testid="${tid}"]`)
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, { tid, value })
    await fill('content-type-new-code', FIXTURE_CODE)
    await fill('content-type-new-label', '验收番外')
    await page.click('[data-testid="content-type-add"]')
    const added = await waitFor(
      page,
      (tid) => !!document.querySelector(`[data-testid="${tid}"]`),
      8000,
      `content-type-row-${FIXTURE_CODE}`,
    )
    check('U3 新增类型后列表即时出现（广播刷新）', !!added)
    await page.screenshot(path.join(SHOTS, '02-content-type-added.png'))
  } catch (e) {
    check('U* 真栈 CDP', false, String(e))
  } finally {
    await apiJson(url, { method: 'DELETE' }).catch(() => {})
    if (browser) await browser.close()
  }
}

async function main() {
  staticChecks(inputs())
  teeth()
  if (process.argv.includes('--static')) return
  await Promise.all([
    apiLive().catch((e) => check('A* unexpected', false, String(e))),
    uiLive().catch((e) => check('U* unexpected', false, String(e))),
  ])
}
main()
  .catch((e) => check('main unexpected', false, String(e)))
  .finally(() => {
    console.log(`\n${pass} passed, ${fail} failed`)
    process.exitCode = fail ? 1 : 0
  })
