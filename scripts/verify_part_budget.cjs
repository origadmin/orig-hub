'use strict'
/* Verify the 2026-11-05 ".part / disk budget" ruling (BUG-846 / 847).

   Tiers:
     S1 static    - the ruling in docs/bugs/BUG-823.md is complete, points at
                    real code symbols, and the two new defects did NOT get md
                    archives or README index rows (2026-11-05 migration ruling).
     S2 GraphQL   - read back the two self-contained git-bug entities and the
                    triage comments posted on the three umbrellas; all links
                    origin-relative. Also reports the live disk picture.
     S3 negative  - delete a section / a link / swap in an absolute URL and the
                    same detectors MUST fail. Guards against always-green.

   S1 is an evidence snapshot: when BUG-846/847 are fixed, update these
   assertions together with the implementation (they pin the code facts the
   ruling was derived from). */
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const BUGS = path.join(ROOT, 'docs', 'bugs')
const DOC = path.join(BUGS, 'BUG-823.md')
const README = path.join(BUGS, 'README.md')
const TG = path.join(ROOT, 'download-engine', 'crates', 'orig-tg', 'src')

const IDS = { 846: 'f2fb047', 847: '2db2420', 823: '575623a', 842: 'cf0a7af', 845: 'b57a43a' }
const ABS_LINK = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/_\/issues\//

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  PASS ${name}`) }
  else { fail++; console.log(`  FAIL ${name} :: ${detail === undefined ? '' : detail}`) }
}
function read(p) { return fs.readFileSync(p, 'utf8') }

/* ---------- pure detectors (also used by S3 falsification) ---------- */
const SECTION_KEYS = ['TTL', '归属', '硬预算', 'live-only', 'bytes_written', 'disk_budget_bytes', '优先级']
function rulingComplete(text) {
  return text.includes('### .part 与磁盘预算裁定')
    && SECTION_KEYS.every((k) => text.includes(k))
    && text.includes('7790.9 MiB')
    && text.includes('44 个')
}
function selfContained(body) {
  return ['## 现象', '## 根因', '## 对策', '## 验收证据', '## 排期', '## 归档']
    .every((h) => body.includes(h))
    && /\b[a-z_]+\.rs:\d+/.test(body)
}
function hasRelLinks(text, ids) {
  return ids.every((id) => text.includes(`(/_/issues/${id})`))
}
function scanPartBytes(entries) {
  return entries.filter((e) => e.name.endsWith('.part')).reduce((n, e) => n + e.size, 0)
}

/* ---------- S1 ---------- */
console.log('S1 static ruling + code facts')
const doc = read(DOC)
check('S1 裁定节完整（7 项对策关键词 + 实测数字）', rulingComplete(doc),
  SECTION_KEYS.filter((k) => !doc.includes(k)).join(','))
check('S1 裁定含 846/847 相对链接', hasRelLinks(doc, [IDS[846], IDS[847]]))
check('S1 分派清单含 846/847 两行与关闭判定',
  doc.includes('| 后端接口 | BUG-846 |') && doc.includes('| ffmpeg / 后端接口 | BUG-847 |') && doc.includes('未修不可关'))
check('S1 修复顺序把 846/847 置于后端接口层首位', doc.includes('先 846 / 847 建统一磁盘预算控制器'))
check('S1 关联行列出两个新叶缺陷',
  doc.includes(`[BUG-846](/_/issues/${IDS[846]})`) && doc.includes(`[BUG-847](/_/issues/${IDS[847]})`))
check('S1 新缺陷未建 md 档',
  !fs.existsSync(path.join(BUGS, 'BUG-846.md')) && !fs.existsSync(path.join(BUGS, 'BUG-847.md')))
check('S1 新缺陷未增 README 索引行',
  !read(README).includes('BUG-846') && !read(README).includes('BUG-847'))

const gramm = read(path.join(TG, 'grammers.rs'))
const blob = read(path.join(TG, 'blob.rs'))
const cache = read(path.join(TG, 'cache.rs'))
const routes = read(path.join(TG, 'routes.rs'))
check('S1 下载 .part 的「非空保留」语义确实在代码里', gramm.includes('非空保留'))
check('S1 旧 UUID 命名已被注明为非续传用途', gramm.includes('uuid 命名保留给未来非续传用途'))
check('S1 确定性 cache-<chat>_<msg>.part 命名确实在生产路径', gramm.includes('cache-{chat_id}_{message_id}.part'))
check('S1 启动清理只删 .lock', blob.includes('cleanup_download_locks') && blob.includes('.ends_with(".lock")'))
check('S1 _tmp 子树被孤儿扫描剪枝', cache.includes('== Some(crate::blob::TMP_DIR)'))
check('S1 .part 被判为「不算孤儿」', cache.includes('Some("part") | Some("tmp")'))
check('S1 代理预算函数存在且显式跳过非 mp4', routes.includes('fn enforce_proxy_budget') && routes.includes('!= Some("mp4")'))
check('S1 预算只在 rename 成功后触发', routes.includes('tokio::task::spawn_blocking(move || enforce_proxy_budget'))
check('S1 注释承认不碰 *.part', routes.includes('不碰 `*.part`'))
check('S1 断连后 persist 继续写完整片', routes.includes('persist bake keeps writing .part to completion'))
check('S1 probe 看到 .part 就报 part 的病根有留痕', routes.includes('只要看到 `.part` 就报'))
check('S1 代理目录派生自 download_root', path.join(TG, 'store.rs') && read(path.join(TG, 'store.rs')).includes('.join("proxies")'))

/* ---------- S2 ---------- */
async function graphqlUrl() {
  if (process.env.GITBUG_URL) return process.env.GITBUG_URL
  for (const p of [12049, 8642, 5730, 3660]) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/graphql`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '{__typename}' }), signal: AbortSignal.timeout(2500),
      })
      const j = await r.json()
      if (j.data && j.data.__typename) return `http://127.0.0.1:${p}/graphql`
    } catch (_) { /* next port */ }
  }
  throw new Error('git-bug GraphQL endpoint not reachable on any known port')
}
async function readBug(url, prefix) {
  const q = 'query($p:String!){repository(ref:null){bug(prefix:$p){humanId title status comments(first:12){edges{node{message}}}}}}'
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, variables: { p: prefix } }), signal: AbortSignal.timeout(30000) })
  const j = await r.json()
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400))
  return ((j.data || {}).repository || {}).bug || null
}

async function diskReport() {
  try {
    const r = await fetch('http://127.0.0.1:19786/api/config', { signal: AbortSignal.timeout(4000) })
    const cfg = await r.json()
    const root = cfg.effective_download_root
    if (!root) return 'config has no effective_download_root'
    const tmp = path.join(root, '.blobs', '_tmp')
    const px = path.join(root, '.orighub', 'proxies')
    const stat = (d, ext) => {
      if (!fs.existsSync(d)) return null
      const f = fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(ext))
      let bytes = 0
      for (const e of f) bytes += fs.statSync(path.join(d, e.name)).size
      return { n: f.length, mb: Math.round(bytes / 1048576 * 10) / 10 }
    }
    const a = stat(tmp, '.part')
    const b = stat(px, '.part')
    const c = stat(px, '.mp4')
    return `root=${root} tmp.part=${JSON.stringify(a)} proxy.part=${JSON.stringify(b)} proxy.mp4=${JSON.stringify(c)}`
  } catch (e) { return `disk report unavailable (${e.message})` }
}

async function main() {
  console.log('S2 GraphQL readback + live disk report')
  const URL = await graphqlUrl()
  console.log(`  GraphQL=${URL}`)
  const b846 = await readBug(URL, IDS[846])
  const b847 = await readBug(URL, IDS[847])
  for (const [n, b] of [[846, b846], [847, b847]]) {
    check(`S2 BUG-${n} 实体存在且 OPEN`, !!b && b.status === 'OPEN', b ? b.status : 'null')
    const body = b ? b.comments.edges.map((e) => e.node.message || '').join('\n') : ''
    check(`S2 BUG-${n} 标题带规范编号前缀`, !!b && b.title.startsWith(`BUG-${n}:`))
    check(`S2 BUG-${n} 正文自包含（六段 + 文件行号）`, selfContained(body))
    check(`S2 BUG-${n} 无绝对外链`, !ABS_LINK.test(body))
    check(`S2 BUG-${n} 指向统合入口的相对链接`, hasRelLinks(body, [IDS[823]]))
  }
  check('S2 846 正文含实测盘面与 TTL/预算对策',
    !!b846 && b846.comments.edges.map((e) => e.node.message).join('').includes('7790.9 MiB'))
  check('S2 847 正文含默认不落盘 + 状态表 + 统一预算',
    !!b847 && ['默认不落整片代理', 'bytes_written', '统一预算控制器']
      .every((k) => b847.comments.edges.map((e) => e.node.message).join('').includes(k)))
  for (const [n, id] of [[823, IDS[823]], [842, IDS[842]], [845, IDS[845]]]) {
    const b = await readBug(URL, id)
    const body = b ? b.comments.edges.map((e) => e.node.message || '').join('\n') : ''
    check(`S2 BUG-${n} 评论回读含 846/847 相对链接`, hasRelLinks(body, [IDS[846], IDS[847]]))
    check(`S2 BUG-${n} 评论无绝对外链`, !ABS_LINK.test(body), body.slice(0, 80))
  }
  console.log('  DISK ' + await diskReport())

  /* ---------- S3 reverse falsification ---------- */
  console.log('S3 reverse falsification')
  check('S3 删掉裁定节标题 ⇒ 完整性检测必败',
    rulingComplete(doc.replace('### .part 与磁盘预算裁定', '')) === false)
  const without = (s, k) => s.split(k).join('')
  for (const k of ['TTL', 'bytes_written', 'disk_budget_bytes']) {
    check(`S3 删掉所有对策关键词 ${k} ⇒ 完整性检测必败`, rulingComplete(without(doc, k)) === false)
  }
  check('S3 删掉全部 846 相对链接 ⇒ 链接检测必败',
    hasRelLinks(without(doc, `(/_/issues/${IDS[846]})`), [IDS[846], IDS[847]]) === false)
  const absSample = ['http://127.0.0.1', ':8642/_/issues/', IDS[846]].join('')
  check('S3 装回绝对链接 ⇒ 绝对链接检测必命中', ABS_LINK.test(`[BUG-846](${absSample})`))
  const body846 = b846 ? b846.comments.edges.map((e) => e.node.message || '').join('\n') : ''
  check('S3 空正文 ⇒ 自包含检测必败', selfContained('') === false)
  check('S3 删掉「## 对策」 ⇒ 自包含检测必败', selfContained(without(body846, '## 对策')) === false)
  check('S3 删掉全部文件行号 ⇒ 自包含检测必败',
    selfContained(body846.replace(/\b[a-z_]+\.rs:/g, '')) === false)
  const sample = [{ name: 'a.mp4.part', size: 300 }, { name: 'b.mp4', size: 700 }, { name: 'c.mp4.part', size: 100 }]
  const mp4Only = sample.filter((e) => e.name.endsWith('.mp4')).reduce((n, e) => n + e.size, 0)
  check('S3 统计口径必须数在途 .part（装回「只算 mp4」得到 700 ≠ 400）',
    scanPartBytes(sample) === 400 && mp4Only === 700 && scanPartBytes(sample) !== mp4Only)

  console.log(`\nRESULT ${pass}/${pass + fail}`)
  if (fail) process.exit(1)
}
main().catch((e) => { console.error('FATAL', e); process.exit(1) })
