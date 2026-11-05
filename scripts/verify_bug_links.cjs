'use strict'
/**
 * Acceptance for "git-bug station-relative links survive a port change" AND
 * "existing markdown archives stay maintained; new defects go to git-bug only"
 * (user ruling 2026-11-05).
 *
 * Three layers, all reproducible without a human clicking anything:
 *   S1 static  - no port-pinned /_/issues/ URL anywhere; archive count may not
 *                grow past 840 (reverse-falsified by creating BUG-841.md).
 *                Editing the 840 existing archives is explicitly still allowed.
 *   S2 data    - GraphQL readback of all 14 affected comments: zero absolute links,
 *                relative links present, umbrella title/list refreshed to 22 rows.
 *   S3 render  - real headless Edge over CDP opens the *live* webui instance on
 *                its current port, asserts rendered <a href> are origin-relative,
 *                clicks one and asserts the resulting URL stays on that same port.
 *                Screenshot land in verify_shots/bug_links/.
 *
 * Usage: node scripts/verify_bug_links.cjs
 *        GITBUG_GRAPHQL_URL=http://127.0.0.1:12049/graphql node scripts/verify_bug_links.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REPO = path.resolve(__dirname, '..')
const BUGS = path.join(REPO, 'docs', 'bugs')
const cdp = require(path.join(REPO, 'tauri-shell', 'verify', 'lib', 'cdp.cjs'))

const ABS_RE = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/_\/issues\//g
// Archives legitimately *quote* the old URL while describing the defect; only a
// real markdown link `](http://host:port/_/issues/...)` counts as a violation.
const LINK_RE = /\]\(https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/_\/issues\//g
// Existing 840 archives are STILL MAINTAINED, but no new md file may be added:
// new defects are created self-contained in git-bug only (user ruling 2026-11-05).
const ARCHIVE_CEILING = 840
const ARCHIVE_RE = /^BUG-\d+\.md$/
const UMBRELLAS = [
  '575623a', '977fd3c', '1b25df9', 'ff5976e', '79559dc', '0fc5806', '6036c35',
  'd1b5f0d', '04f9745', '71143c3', '12f7b6d', '13d94ce', '7c9dab6', '9087856',
]

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

async function gql(url, query, variables) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(variables ? { query, variables } : { query }),
    signal: AbortSignal.timeout(30000),
  })
  return r.json()
}

function listeningPorts() {
  const ports = new Set()
  if (process.platform !== 'win32') return ports
  let out = ''
  try {
    // localized headers are irrelevant; latin1 keeps every ASCII byte intact
    out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { timeout: 20000 }).toString('latin1')
  } catch (_) { return ports }
  for (const ln of out.split(/\r?\n/)) {
    const p = ln.trim().split(/\s+/)
    if (p.length >= 3 && p.includes('LISTENING') && p[1].includes(':')) {
      const port = Number(p[1].split(':').pop())
      if (Number.isInteger(port) && port > 0) ports.add(port)
    }
  }
  return ports
}

async function discover() {
  if (process.env.GITBUG_GRAPHQL_URL) return process.env.GITBUG_GRAPHQL_URL
  const probe = JSON.stringify({ query: '{__type(name:"Query"){fields{name}}}' })
  for (const port of [...listeningPorts()].sort((a, b) => a - b)) {
    const url = `http://127.0.0.1:${port}/graphql`
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: probe,
        signal: AbortSignal.timeout(800),
      })
      const body = await r.text()
      if (body.includes('"repository"')) return url
    } catch (_) { /* not a git-bug endpoint */ }
  }
  throw new Error('git-bug webui not found; set GITBUG_GRAPHQL_URL')
}

async function main() {
  const GRAPHQL = await discover()
  const origin = GRAPHQL.replace(/\/graphql$/, '')
  const currentPort = new URL(origin).port
  console.log(`[verify] live git-bug webui = ${origin} (port ${currentPort})`)

  // ---- S1 static ----
  const roots = [BUGS, path.join(REPO, 'docs', 'rules'), path.join(REPO, 'scripts')]
  const dirty = []
  let mdCount = 0
  for (const root of roots) {
    for (const name of fs.readdirSync(root)) {
      const f = path.join(root, name)
      if (!fs.statSync(f).isFile() || !/\.(md|py|sh|cjs|ts|tsx)$/.test(name)) continue
      const t = fs.readFileSync(f, 'utf8')
      if (LINK_RE.test(t)) dirty.push(path.relative(REPO, f))
      LINK_RE.lastIndex = 0
      if (root === BUGS) mdCount++
    }
  }
  check('S1 仓内 0 处端口写死的 webui 链接', dirty.length === 0, dirty.join(', ') || `scanned ${mdCount} bug archives`)

  const archives = () => fs.readdirSync(BUGS).filter((n) => ARCHIVE_RE.test(n)).length
  check('S1 存量档不再新增（上限 840 份，新缺陷全走 git-bug）',
    archives() === ARCHIVE_CEILING, `count=${archives()}`)

  // Reverse falsification: if someone revives the old "write a new md file" flow,
  // the no-new-archive assertion above MUST fail (no always-green oracle).
  const intruder = path.join(BUGS, 'BUG-841.md')
  let restored = false
  try {
    fs.writeFileSync(intruder, '# reverse falsification fixture\n', 'utf8')
    const mutated = archives()
    check('S1 反向证伪：新建 BUG-841.md 后「不再新增」断言必败',
      mutated !== ARCHIVE_CEILING, `count=${mutated}`)
  } finally {
    if (fs.existsSync(intruder)) fs.unlinkSync(intruder)
    restored = archives() === ARCHIVE_CEILING
  }
  check('S1 反向夹具清干净后断言恢复', restored, `count=${archives()}`)

  const umbrellaMd = fs.readFileSync(path.join(BUGS, 'BUG-823.md'), 'utf8')
  const rows = (umbrellaMd.match(/^\| \[BUG-\d+\]\(\/\_\/issues\/[0-9a-f]{7}\) \|/gm) || []).length
  check('S1 BUG-823 清单 22 行全部站内相对链接', rows === 22, `rows=${rows}`)

  // ---- S2 data ----
  let absInComments = 0
  let relInComments = 0
  let umbrellaRows = 0
  for (const prefix of UMBRELLAS) {
    const d = await gql(GRAPHQL,
      'query($p:String!){repository(ref:null){bug(prefix:$p){humanId title comments(first:50){edges{node{id message}}}}}}',
      { p: prefix })
    const b = (d.data || {}).repository && d.data.repository.bug
    if (!b) { check(`S2 ${prefix} 可读`, false, JSON.stringify(d.errors || {}).slice(0, 120)); continue }
    const all = b.comments.edges.map((e) => e.node.message || '').join('\n')
    absInComments += (all.match(ABS_RE) || []).length
    ABS_RE.lastIndex = 0
    relInComments += (all.match(/\(\/\_\/issues\/[0-9a-f]{7}\)/g) || []).length
    if (prefix === '575623a') {
      umbrellaRows = (all.match(/^\| \[BUG-\d+\]\(\/\_\/issues\/[0-9a-f]{7}\) \|/gm) || []).length
      check('S2 575623a 标题同步为 22 项', /合并 22 个/.test(b.title), b.title.slice(0, 70))
    }
  }
  check('S2 14 条评论 0 处绝对链接', absInComments === 0, `absolute=${absInComments}`)
  check('S2 站内相对链接存在', relInComments > 180, `relative=${relInComments}`)
  check('S2 575623a 清单 22 行', umbrellaRows >= 22, `rows=${umbrellaRows}`)

  // ---- S3 real render ----
  const collect = (page) => page.evaluate(() => [...document.querySelectorAll('a')]
    .map((a) => a.getAttribute('href') || '')
    .filter((h) => h.includes('/_/issues/')))
  const isClean = (arr) => arr.length > 0 && arr.every((h) => h.startsWith('/_/issues/') && !/:\d+/.test(h))
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(`${origin}/_/issues/575623a`, { timeout: 45000 })
    let links = []
    for (let i = 0; i < 40; i++) {
      links = await collect(page)
      if (links.length >= 22) break
      await new Promise((r) => setTimeout(r, 500))
    }
    check('S3 真实渲染出 ≥22 个 issue 链接', links.length >= 22, `links=${links.length}`)
    check('S3 渲染 href 全部为 /_/issues/ 相对路径且无端口', isClean(links), links.slice(0, 2).join(', '))

    // reverse falsification: put the OLD absolute link back into the DOM and
    // prove the assertion above would fail (no always-green oracle).
    const injected = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')]
        .find((x) => /^\/\_\/issues\/[0-9a-f]{7}$/.test(x.getAttribute('href') || ''))
      if (!a) return null
      const old = a.getAttribute('href')
      a.setAttribute('href', `http://127.0.0.1:5730${old}`)
      a.dataset.verifyMutation = '1'
      return { old, now: a.getAttribute('href') }
    })
    const mutated = await collect(page)
    check('S3 反向证伪：装回旧绝对链接后断言必败',
      !!injected && !isClean(mutated), injected ? `${injected.old} -> ${injected.now}` : 'no target')
    await page.evaluate(() => {
      const a = document.querySelector('a[data-verify-mutation="1"]')
      if (a) { a.setAttribute('href', a.getAttribute('href').replace('http://127.0.0.1:5730', '')); delete a.dataset.verifyMutation }
    })
    check('S3 DOM 复原后断言恢复', isClean(await collect(page)), 'restored')

    // bring the rebuilt 22-row list into view so the screenshot is real evidence
    await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')]
        .find((x) => /^\/\_\/issues\/[0-9a-f]{7}$/.test(x.getAttribute('href') || ''))
      if (a) a.scrollIntoView({ block: 'center' })
    })
    await new Promise((r) => setTimeout(r, 400))
    const shotDir = path.join(REPO, 'verify_shots', 'bug_links')
    fs.mkdirSync(shotDir, { recursive: true })
    const shot = path.join(shotDir, 'BUG-823-relative-links.png')
    await page.screenshot(shot)
    check('S3 截图已落盘（575623a 清单页）', fs.existsSync(shot), path.relative(REPO, shot))

    const before = await page.evaluate(() => location.href)
    const target = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')]
        .find((x) => /^\/\_\/issues\/[0-9a-f]{7}$/.test(x.getAttribute('href') || ''))
      if (!a) return null
      const href = a.getAttribute('href')
      a.click()
      return href
    })
    await new Promise((r) => setTimeout(r, 1200))
    const after = await page.evaluate(() => location.href)
    const afterPort = new URL(after).port
    check('S3 点击清单链接后跳到目标 issue 且端口不变',
      !!target && after !== before && after.endsWith(target) && afterPort === currentPort,
      `${before} -> ${after} (port ${afterPort}, target ${target})`)
  } catch (e) {
    check('S3 真实渲染验收', false, String(e.message || e).slice(0, 200))
  } finally {
    if (browser) await browser.close()
  }

  console.log(`[verify] ${pass} PASS / ${fail} FAIL`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('[verify] fatal:', e); process.exit(1) })
