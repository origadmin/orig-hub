#!/usr/bin/env node
'use strict'
/**
 * BUG-823 / 842 / 843 / 844 / 845 — ffmpeg 播放流程与缓存状态机裁定验收。
 *
 *  S1 static  - BUG-823.md 保留四节裁定（两进程模型 / 状态机 / 配置必须项 /
 *                统合入口取舍），三条新缺陷均为站内相对链接，档案水位仍 840。
 *  S2 graphql - 843/844/845 为 OPEN 自包含实体（现象/根因/对策/验收证据/排期），
 *                823 与 842 评论区有归口分派与真实 humanId。
 *  S3 teeth   - 反向证伪：删掉状态机节、删掉统合裁定、把相对链接换成绝对链接，
 *                对应检测器必须失败；空正文必须被判「非自包含」。
 *
 * 只读；不改任何服务、不启停进程。运行：node scripts/verify_ffmpeg_triage.cjs
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const BUGS = path.join(ROOT, 'docs', 'bugs')
const DOC = path.join(BUGS, 'BUG-823.md')
const README = path.join(BUGS, 'README.md')
const ARCHIVE_CEILING = 840
const PORTS = [12049, 8642, 5730, 3660, 8080]
const ABS_LINK = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/_\/issues\//i
const REL_IDS = { 843: 'ad40768', 844: '2ad7b87', 845: 'b57a43a' }
const SECTIONS = [
  '### ffmpeg 两层进程模型（2026-11-05 用户裁定）',
  '### 缓存状态机重估（2026-11-05 用户第 5 问）',
  '### 配置 / 命令可查可改（用户第 3 问，裁定为必须项）',
  '### 统合入口取舍（用户第 6 问）',
]

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

// ---- pure detectors, reused by both the real text and the falsified copies ----
const hasSections = (t) => SECTIONS.every((s) => t.includes(s))
const hasRelLinks = (t) => Object.values(REL_IDS).every((id) => t.includes(`(/_/issues/${id})`))
const hasNoAbsLinks = (t) => !ABS_LINK.test(t)
const hasUmbrellaRuling = (t) => t.includes('不再开第三个统合档，旧号不批量关闭')
const hasStateMachine = (t) =>
  t.includes('### 缓存状态机重估') &&
  t.includes('| 待处理 |') && t.includes('| 待优化 |') &&
  t.includes('| 处理中 |') && t.includes('| 已缓存 |') && t.includes('| 出问题 |')
const hasTwoProcessModel = (t) =>
  t.includes('LIVE_SLOTS ≤2') && t.includes('TRANSCODE_SLOTS 1..=2') &&
  t.includes('content_key') && t.includes('先杀旧再起新')
const hasMemoryRuling = (t) => t.includes('代理字节不能放内存') && t.includes('pipe:1')
const selfContained = (body) =>
  ['## 现象', '## 根因', '## 对策', '## 验收证据', '## 排期'].every((h) => body.includes(h))

async function graphql(port, query, variables) {
  const r = await fetch(`http://127.0.0.1:${port}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15000),
  })
  return r.json()
}

async function resolvePort() {
  for (const p of PORTS) {
    try {
      const j = await graphql(p, '{__typename}')
      if (!j.errors) return p
    } catch (_) { /* not listening */ }
  }
  return null
}

async function readBug(port, prefix) {
  const q = `query($p:String!){repository(ref:null){bug(prefix:$p){humanId title status comments(first:20){edges{node{message}}}}}}`
  const j = await graphql(port, q, { p: prefix })
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400))
  return (((j.data || {}).repository || {}).bug) || null
}

;(async () => {
  console.log('=== S1 static: BUG-823.md design rulings ===')
  const doc = fs.readFileSync(DOC, 'utf8')
  check('S1 四节裁定齐全', hasSections(doc))
  check('S1 五档状态机与单一真源', hasStateMachine(doc))
  check('S1 两进程模型 + 同视频仲裁 + 先杀旧再起新', hasTwoProcessModel(doc))
  check('S1 代理字节留盘、内存只放进程表', hasMemoryRuling(doc))
  check('S1 统合入口裁定：不新增第三个统合档、旧号不批量关', hasUmbrellaRuling(doc))
  check('S1 843/844/845 均为站内相对链接', hasRelLinks(doc))
  check('S1 全文无 host:port 绝对路径', hasNoAbsLinks(doc))
  const archives = fs.readdirSync(BUGS).filter((f) => /^BUG-\d{3}\.md$/.test(f)).length
  check('S1 档案水位仍 840（新缺陷未建 md）', archives === ARCHIVE_CEILING, `count=${archives}`)
  const readme = fs.readFileSync(README, 'utf8')
  check('S1 README 索引未增 843/844/845 行',
    !/^\|\s*BUG-84[345]\b/m.test(readme) && !/BUG-84[345]\.md/.test(readme))

  console.log('=== S2 graphql: self-contained entities + triage comments ===')
  const port = await resolvePort()
  if (!port) {
    check('S2 找到 git-bug GraphQL 端点', false, 'no endpoint')
  } else {
    console.log(`  endpoint = 127.0.0.1:${port}`)
    for (const [n, id] of Object.entries(REL_IDS)) {
      const b = await readBug(port, id)
      if (!b) { check(`S2 BUG-${n} 实体可读`, false, id); continue }
      const body = (b.comments.edges.map((e) => e.node.message || '').join('\n'))
      check(`S2 BUG-${n} 标题符合 BUG-NNN 规范`, b.title.startsWith(`BUG-${n}:`), b.title)
      check(`S2 BUG-${n} 状态 OPEN`, b.status === 'OPEN', b.status)
      check(`S2 BUG-${n} 正文自包含（五段）`, selfContained(body))
      check(`S2 BUG-${n} 正文含站内相对链接`, body.includes('(/_/issues/'))
    }
    const b823 = await readBug(port, '575623a')
    const c823 = b823 ? b823.comments.edges.map((e) => e.node.message || '').join('\n') : ''
    check('S2 BUG-823 评论含流程与状态机裁定', c823.includes('ffmpeg 播放流程与缓存状态机裁定'))
    check('S2 BUG-823 评论含 843/844/845 真实编号', Object.values(REL_IDS).every((id) => c823.includes(id)))
    const b842 = await readBug(port, 'cf0a7af')
    const c842 = b842 ? b842.comments.edges.map((e) => e.node.message || '').join('\n') : ''
    check('S2 BUG-842 评论含两条叶缺陷归口',
      c842.includes('新增叶缺陷归口') && c842.includes(REL_IDS[843]) && c842.includes(REL_IDS[844]))
    check('S2 BUG-842 评论明确 845 不归本档', c842.includes('BUG-845') && c842.includes('不归本档'))
  }

  console.log('=== S3 teeth: reverse falsification ===')
  check('S3 删掉状态机节 ⇒ 检测器必败',
    hasStateMachine(doc.replace(SECTIONS[1], '### 已删除')) === false &&
    hasStateMachine(doc.replace('| 已缓存 |', '| 删掉 |')) === false)
  check('S3 删掉统合裁定 ⇒ 检测器必败',
    hasUmbrellaRuling(doc.replace('不再开第三个统合档，旧号不批量关闭', '随便写一句')) === false)
  check('S3 装回绝对链接 ⇒ 检测器必败',
    hasNoAbsLinks(doc.replace(`(/_/issues/${REL_IDS[843]})`, `http://127.0.0.1:8642/_/issues/${REL_IDS[843]}`)) === false)
  check('S3 删掉一条相对链接（全量移除）⇒ 检测器必败',
    hasRelLinks(doc.split(`(/_/issues/${REL_IDS[845]})`).join('(removed)')) === false)
  check('S3 空正文 / 只写现象 ⇒ 自包含检测必败', selfContained('## 现象\n一句话') === false)

  console.log(`=== RESULT ${pass}/${pass + fail} ===`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('FATAL', e); process.exit(1) })
