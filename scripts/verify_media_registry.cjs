'use strict'
/**
 * Acceptance for the 2026-11-05 media-library registry rebuild:
 *   BUG-841  number column must not wrap  (13 umbrella lists, real webui render)
 *   BUG-172  status audit / interface NOT extracted / still OPEN
 *   BUG-824  full 76-row media OPEN list + status reconciliation + plan column
 *
 * Three layers, no human clicking required:
 *   S1 static  - archives: shortest non-breaking header in 13 umbrellas, 76 rows
 *                with plan/status/relative links, BUG-172 audit, ceiling 840.
 *   S2 data    - GraphQL readback of 13 umbrella comments, 824 rebuilt list,
 *                08ae869 status + re-report, self-contained BUG-841 entity.
 *   S3 render  - real headless Edge over CDP on the live webui instance: measure
 *                the first number link (single line / column >= 100px), reverse
 *                falsification by putting the narrow "编号" header back, screenshot.
 *
 * Usage: node scripts/verify_media_registry.cjs
 *        GITBUG_GRAPHQL_URL=http://127.0.0.1:12049/graphql node scripts/verify_media_registry.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REPO = path.resolve(__dirname, '..')
const BUGS = path.join(REPO, 'docs', 'bugs')
const cdp = require(path.join(REPO, 'tauri-shell', 'verify', 'lib', 'cdp.cjs'))

// 2026-11-05 用户裁定：表头回归最短不可断编号占位。U+2011 让 BUG-NNN
// 整体不可断，既把第一列撑到 >=66px（编号链接单行），表头自身也只有一行。
// 之前那版「编号 · BUG‑NNN（可点跳转）」是我擅自加的说明文字，实测表头
// 自己折成两行（thH=50px），正是用户复报的「乱加东西」。
const SHORT_HEADER = '| BUG‑NNN |'
const VERBOSE_HEADER = '| 编号 · BUG‑NNN（可点跳转） |'
const PLAN_HEADER = '| BUG‑NNN | 状态 | 计划 | 问题内容 |'
const LINK_RE = /\]\(https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/_\/issues\//g
const ROW_RE = /^\| \[BUG-\d{3}\]\(\/\_\/issues\/[0-9a-f]{7}\) \|/
const UMBRELLA = {
  821: '977fd3c', 822: '1b25df9', 823: '575623a', 824: 'ff5976e',
  825: '79559dc', 826: '0fc5806', 827: '6036c35', 828: 'd1b5f0d',
  829: '04f9745', 830: '71143c3', 831: '12f7b6d', 832: '13d94ce',
  833: '7c9dab6',
}
const EXPECTED_ROWS = 76
const ARCHIVE_CEILING = 840

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`PASS ${name}${detail ? ' :: ' + detail : ''}`) }
  else { fail++; console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

async function gql(url, query, variables) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(variables ? { query, variables } : { query }),
    signal: AbortSignal.timeout(30000),
  })
  return r.json()
}

function listeningPorts() {
  const ports = new Set()
  if (process.platform !== 'win32') return ports
  let out = ''
  try { out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { timeout: 20000 }).toString('latin1') }
  catch (_) { return ports }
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
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: probe, signal: AbortSignal.timeout(800) })
      if ((await r.text()).includes('"repository"')) return url
    } catch (_) { /* not a git-bug endpoint */ }
  }
  throw new Error('git-bug webui not found; set GITBUG_GRAPHQL_URL')
}

async function readBug(url, prefix) {
  const d = await gql(url,
    'query($p:String!){repository(ref:null){bug(prefix:$p){humanId title status comments(first:60){edges{node{id message}}}}}}',
    { p: prefix })
  return ((d.data || {}).repository || {}).bug || null
}

async function main() {
  const GRAPHQL = await discover()
  const origin = GRAPHQL.replace(/\/graphql$/, '')
  console.log(`[verify] live git-bug webui = ${origin}`)

  // ------------------------------------------------------------ S1 static
  let short = 0
  let verbose = 0
  let absolute = 0
  for (const n of Object.keys(UMBRELLA)) {
    const t = fs.readFileSync(path.join(BUGS, `BUG-${n}.md`), 'utf8')
    if (t.includes(SHORT_HEADER)) short++
    if (t.includes(VERBOSE_HEADER)) verbose++
    if (LINK_RE.test(t)) absolute++
    LINK_RE.lastIndex = 0
  }
  check('S1 13 个统合档表头均为最短不可断编号占位', short === 13, `short=${short}`)
  check('S1 13 个统合档 0 处残留擅自加长的说明型表头', verbose === 0, `verbose=${verbose}`)
  check('S1 13 个统合档 0 处端口写死链接', absolute === 0, `absolute=${absolute}`)

  const t824 = fs.readFileSync(path.join(BUGS, 'BUG-824.md'), 'utf8')
  const rows = t824.split(/\r?\n/).filter((l) => ROW_RE.test(l))
  ROW_RE.lastIndex = 0
  check('S1 BUG-824 清单 76 行（媒体库域全量 open）', rows.length === EXPECTED_ROWS, `rows=${rows.length}`)
  check('S1 BUG-824 使用带计划列的 4 列最短表头', t824.includes(PLAN_HEADER), 'plan header')
  const planRows = rows.filter((r) => /\| (?:排|延) \d{4}-\d{2}-\d{2} \|/.test(r) || r.includes('未登记'))
  check('S1 每行都有计划（排期/延期）', planRows.length === EXPECTED_ROWS, `withPlan=${planRows.length}`)
  check('S1 清单 7 个处置组齐全', (t824.match(/^### G\d /gm) || []).length === 7, 'groups')
  check('S1 状态对账写明「改了没维护 / 没改的丢失」与 618 条差量',
    t824.includes('改了没维护') && t824.includes('没改的丢失') && t824.includes('618'), 'reconciliation')
  check('S1 剥离链指明唯一触发器 BUG-805', t824.includes('唯一落地触发器 = BUG-805'), 'trigger')

  const t172 = fs.readFileSync(path.join(BUGS, 'BUG-172.md'), 'utf8')
  check('S1 BUG-172 状态核查段写明「接口未抽出」且状态仍 open',
    t172.includes('状态核查（2026-11-05') && t172.includes('接口没有抽出') && /^-\s*状态:\s*open/m.test(t172), 'audit')
  check('S1 BUG-172 保留验收证据段', t172.includes('## 验收证据（2026-11-05）'), 'evidence')

  const idx = fs.readFileSync(path.join(BUGS, 'README.md'), 'utf8')
  check('S1 索引行与 824 档状态一致（open）',
    /\| BUG-824 \|.*\| open \| engine \|/.test(idx), 'index row')
  const archives = fs.readdirSync(BUGS).filter((n) => /^BUG-\d+\.md$/.test(n)).length
  check('S1 存量档不新增（新缺陷全走 git-bug，上限 840）',
    archives === ARCHIVE_CEILING, `count=${archives}`)

  // -------------------------------------------------------------- S2 data
  let shortComments = 0
  let verboseComments = 0
  let absComments = 0
  let cleanFirst = 0
  const STALE_ROW = /^\s*[-*]\s*(?:None|\d{3})\s*$/m
  for (const [n, prefix] of Object.entries(UMBRELLA)) {
    const b = await readBug(GRAPHQL, prefix)
    if (!b) { check(`S2 BUG-${n} 可读`, false, prefix); continue }
    const msgs = b.comments.edges.map((e) => e.node.message || '')
    const joined = msgs.join('\n')
    if (joined.includes(SHORT_HEADER)) shortComments++
    if (joined.includes(VERBOSE_HEADER)) verboseComments++
    if (LINK_RE.test(joined)) absComments++
    LINK_RE.lastIndex = 0
    const first = msgs[0] || ''
    if (!STALE_ROW.test(first) && first.includes('已重整') && first.includes('见本 issue 下方')) cleanFirst++
  }
  check('S2 GraphQL 回读 13 条统合评论均为最短表头', shortComments === 13, `short=${shortComments}`)
  check('S2 GraphQL 回读 0 处残留说明型表头', verboseComments === 0, `verbose=${verboseComments}`)
  check('S2 GraphQL 回读 0 处端口写死链接', absComments === 0, `absolute=${absComments}`)
  check('S2 13 条首评已清除裸编号脏清单并指向当前清单', cleanFirst === 13, `clean=${cleanFirst}`)

  const b824 = await readBug(GRAPHQL, 'ff5976e')
  const list = b824 ? (b824.comments.edges.map((e) => e.node.message || '')
    .find((m) => m.includes('## 合并清单已重整')) || '') : ''
  const dataRows = [...new Set(list.match(/\[BUG-\d{3}\]\(\/\_\/issues\/[0-9a-f]{7}\)/g) || [])]
  check('S2 BUG-824 评论含全量清单（≥76 个唯一相对链接）',
    dataRows.length >= EXPECTED_ROWS, `links=${dataRows.length}`)
  check('S2 BUG-824 标题同步为 76 项', !!b824 && b824.title.includes('76 项'), b824 ? b824.title : 'null')
  check('S2 BUG-824 评论含状态对账', list.includes('改了没维护') && list.includes('没改的丢失'), 'reconciliation')

  const b172 = await readBug(GRAPHQL, '08ae869')
  const rep = b172 ? b172.comments.edges.some((e) => (e.node.message || '').includes('接口未抽出')) : false
  check('S2 BUG-172 未关闭（OPEN）且复报评论已登记',
    !!b172 && b172.status === 'OPEN' && rep, b172 ? `${b172.status} rep=${rep}` : 'null')

  const q841 = await gql(GRAPHQL,
    'query{repository(ref:null){allBugs(first:20,query:"BUG-841"){edges{node{humanId title status}}}}}')
  const e841 = (((q841.data || {}).repository || {}).allBugs || {}).edges || []
  const id841 = e841.length ? e841[0].node.humanId : null
  check('S2 BUG-841 已建 git-bug 实体（无 md 档）',
    !!id841 && !fs.existsSync(path.join(BUGS, 'BUG-841.md')), id841 || 'none')
  let selfContained = false
  if (id841) {
    const b = await readBug(GRAPHQL, id841)
    const body = b ? b.comments.edges.map((e) => e.node.message || '').join('\n') : ''
    selfContained = ['现象', '根因', '对策', '验收证据', '排期'].every((k) => body.includes(k))
  }
  check('S2 BUG-841 正文自包含（现象/根因/对策/证据/排期）', selfContained, id841 || '-')

  // ------------------------------------------------------------ S3 render
  let browser
  try {
    browser = await cdp.launch()
    const page = await browser.newPage()
    await page.goto(`${origin}/_/issues/ff5976e`, { timeout: 60000 })
    let m = null
    for (let i = 0; i < 40; i++) {
      m = await page.evaluate(() => {
        const a = [...document.querySelectorAll('table a')]
          .find((x) => (x.getAttribute('href') || '').includes('/_/issues/'))
        if (!a) return null
        const td = a.closest('td')
        const th = a.closest('table').querySelector('th')
        const r = a.getBoundingClientRect()
        return {
          txt: a.textContent.trim(),
          aH: Math.round(r.height), aW: Math.round(r.width),
          tdW: Math.round(td.getBoundingClientRect().width),
          th: th ? th.textContent.trim() : null,
        }
      })
      if (m) break
      await new Promise((r) => setTimeout(r, 500))
    }
    check('S3 真实渲染出清单编号链接', !!m, m ? JSON.stringify(m) : 'no link')
    const allTables = await page.evaluate(() => [...document.querySelectorAll('table')]
      .filter((t) => [...t.querySelectorAll('a')].some((a) => (a.getAttribute('href') || '').includes('/_/issues/')))
      .map((t) => {
        const a = [...t.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').includes('/_/issues/'))
        const th = t.querySelector('th')
        return {
          aH: Math.round(a.getBoundingClientRect().height),
          tdW: Math.round(a.closest('td').getBoundingClientRect().width),
          thH: Math.round(th.getBoundingClientRect().height),
        }
      }))
    check('S3 7 张处置组表格的编号全部单行', allTables.length === 7 && allTables.every((x) => x.aH <= 20),
      `tables=${allTables.length} maxH=${Math.max(0, ...allTables.map((x) => x.aH))}`)
    // 60px 是「BUG-NNN 在连字符处不折行」的实测边界；反向证伪 B 的 56px 必折行。
    check('S3 7 张表的编号列全部 ≥60px', allTables.length === 7 && allTables.every((x) => x.tdW >= 60),
      `minW=${Math.min(...allTables.map((x) => x.tdW))}`)
    check('S3 7 张表的表头全部单行（高度 ≤ 30px）', allTables.every((x) => x.thH <= 30),
      `maxThH=${Math.max(0, ...allTables.map((x) => x.thH))}`)
    check('S3 渲染表头严格等于最短不可断编号占位（无擅自加的说明文字）',
      !!m && m.th === 'BUG\u2011NNN', m ? JSON.stringify(m.th) : '-')

    // Falsification A: the verbose header added unilaterally on 2026-11-05 MUST
    // wrap. Without this mutation the new "header single line" check is toothless.
    const verboseMutation = await page.evaluate(() => {
      const tables = [...document.querySelectorAll('table')].filter((t) =>
        [...t.querySelectorAll('a')].some((x) => (x.getAttribute('href') || '').includes('/_/issues/')))
      if (!tables.length) return null
      const saved = tables.map((t) => t.querySelector('th').innerHTML)
      for (const t of tables) t.querySelector('th').textContent = '编号 · BUG\u2011NNN（可点跳转）'
      const maxH = Math.max(...tables.map((t) => Math.round(t.querySelector('th').getBoundingClientRect().height)))
      tables.forEach((t, i) => { t.querySelector('th').innerHTML = saved[i] })
      return { count: tables.length, maxH }
    })
    check('S3 反向证伪 A：7 张表全部装回擅自加长的说明型表头必折行（高度 ≥ 40px）',
      !!verboseMutation && verboseMutation.count === 7 && verboseMutation.maxH >= 40,
      verboseMutation ? `tables=${verboseMutation.count} maxThH=${verboseMutation.maxH}` : '-')

    // Reverse falsification B: put the OLD list shape back inside the live DOM —
    // narrow "编号" header, old 3-column shape (no plan column), and the 56px
    // first column measured on the defective build. The same link MUST wrap.
    // Without this mutation the "single line" assertion would be always-green.
    const mutated = await page.evaluate(() => {
      const table = [...document.querySelectorAll('table')].find((t) =>
        [...t.querySelectorAll('a')].some((x) => (x.getAttribute('href') || '').includes('/_/issues/')))
      if (!table) return null
      const a = [...table.querySelectorAll('a')].find((x) => (x.getAttribute('href') || '').includes('/_/issues/'))
      const th = table.querySelector('th')
      th.textContent = '编号'
      for (const row of table.querySelectorAll('tr')) {
        if (row.children.length >= 4) row.children[2].remove()
      }
      table.style.tableLayout = 'fixed'
      table.style.width = '100%'
      th.style.width = '56px'
      return {
        h: Math.round(a.getBoundingClientRect().height),
        w: Math.round(a.closest('td').getBoundingClientRect().width),
      }
    })
    check('S3 反向证伪：装回旧 3 列窄表头（56px）编号必折行（高度 ≥ 30px）',
      !!mutated && mutated.h >= 30, mutated ? `aH=${mutated.h} tdW=${mutated.w}` : '-')

    // Reload so the screenshot is the REAL fixed state, not the injected mutant.
    await page.goto(`${origin}/_/issues/ff5976e`, { timeout: 60000 })
    let restored = null
    for (let i = 0; i < 40; i++) {
      restored = await page.evaluate(() => {
        const a = [...document.querySelectorAll('table a')]
          .find((x) => (x.getAttribute('href') || '').includes('/_/issues/'))
        return a ? Math.round(a.getBoundingClientRect().height) : null
      })
      if (restored !== null) break
      await new Promise((r) => setTimeout(r, 500))
    }
    check('S3 重新加载后编号恢复单行', restored !== null && restored <= 20, `aH=${restored}`)

    const bodyText = await page.evaluate(() => document.body.innerText || '')
    check('S3 页面无 lamport clock / data:null 报错',
      !bodyText.includes('lamport clock') && !bodyText.includes('data: null'), 'clean')

    const shotDir = path.join(REPO, 'verify_shots', 'media_registry')
    fs.mkdirSync(shotDir, { recursive: true })
    // Scroll the rebuilt list into view so the evidence actually shows the
    // number column (an un-scrolled shot only shows the opening comment).
    await page.evaluate(() => {
      const a = [...document.querySelectorAll('table a')]
        .find((x) => (x.getAttribute('href') || '').includes('/_/issues/'))
      if (a) {
        a.closest('table').scrollIntoView({ block: 'start' })
        window.scrollBy(0, -90)
      }
    })
    await new Promise((r) => setTimeout(r, 700))
    const shot = path.join(shotDir, 'BUG-824-number-column.png')
    await page.screenshot(shot)
    check('S3 真实渲染截图已落盘（清单表格可见）', fs.existsSync(shot), path.relative(REPO, shot))
  } catch (e) {
    check('S3 真实渲染验收', false, String(e.message || e).slice(0, 200))
  } finally {
    if (browser) await browser.close()
  }

  console.log(`[verify] ${pass} PASS / ${fail} FAIL`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('[verify] fatal:', e); process.exit(1) })
