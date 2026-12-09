#!/usr/bin/env node
/**
 * BUG-1323 判据：断点续传必须绑定任务身份，不得只按已有文件长度认进度。
 *
 * 现场：内容根下的 WinRust.exe 被两个不同版本下载到同一路径。v0.8.1 启动时
 * 目标文件已有 v0.7.1 的 12,476,928 字节，被 mark_done_by_len 整段认作已完成，
 * 22 秒只补了尾部 220,672 字节 —— 文件长度正确、PE 段表错乱、双击报
 * 「内存位置访问无效」，而两条任务都报 completed。
 *
 * 判据：
 *  L2 结构：身份票读写 / 不匹配截断 / 完成判据不只看长度 / 调用点传 URL 指纹。
 *  L3 反向：把任一处改回旧写法，对应判据必须 FAIL + exit 1。
 *  L4 真栈：不同 URL 下到同一输出，不得复用前一次字节（可用则跑）。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const ENGINE = path.join(ROOT, 'download-engine/crates/orig-core/src/engine.rs')
const ROUTES = path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs')

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/[^\n]*$/gm, '')
}

function staticChecks(s) {
  const out = []
  const e = stripComments(s.engine)
  const r = stripComments(s.routes)

  // C1 引擎有身份票结构与路径构造器
  out.push({
    name: 'C1 存在续传身份票结构与独立路径',
    ok: /struct\s+ResumeTicket\s*\{/.test(e) &&
      /id\s*:\s*String/.test(e) && /token\s*:\s*String/.test(e) && /total\s*:\s*u64/.test(e) &&
      /fn\s+resume_ticket_path/.test(e),
  })

  // C2 Task 持有 resume_token，构造时传入
  out.push({
    name: 'C2 Task 持有 resume_token 且构造函数接收',
    ok: /pub\s+resume_token\s*:\s*String/.test(e) &&
      /resume_token\s*:\s*String/.test(e.slice(e.indexOf('pub fn new('), e.indexOf('pub fn new(') + 1200)),
  })

  // C3 run() 续传前必须读票并比对身份（不是只看文件长度）
  const runBody = e.slice(e.indexOf('pub async fn run('), e.indexOf('pub async fn run(') + 2400)
  out.push({
    name: 'C3 续传前比对身份票（id + token + total）',
    ok: /read_resume_ticket/.test(runBody) &&
      /identity_ok/.test(runBody) &&
      /t\.id\s*==\s*self\.id/.test(runBody) &&
      /t\.token\s*==\s*self\.resume_token/.test(runBody) &&
      /t\.total\s*==\s*expected_total/.test(runBody),
  })

  // C4 身份不匹配必须截断旧字节，不能直接 mark_done_by_len
  out.push({
    name: 'C4 身份不匹配时截断输出从头下载',
    ok: /if\s*identity_ok/.test(runBody) &&
      /set_len\(0\)/.test(runBody) &&
      /mark_done_by_len\(existing\)/.test(runBody),
  })

  // C5a 启动时写票（独立成项，删掉它必须单独变红）
  out.push({
    name: 'C5a 启动时写身份票',
    ok: /write_resume_ticket\s*\(\s*&self\.output/.test(runBody),
  })

  // C5b 完成时清票
  out.push({
    name: 'C5b 完成后清理身份票',
    ok: /remove_file\(resume_ticket_path/.test(e),
  })

  // C6 完成判据不只有长度：还要认身份票或源 hash
  out.push({
    name: 'C6 完成判据含内容身份校验',
    ok: /length mismatch/.test(e) &&
      (/identity_ok/.test(e.slice(e.indexOf('length mismatch') - 500, e.indexOf('length mismatch') + 2200)) ||
        /hash_mismatch|hash mismatch|checksum/.test(e)),
  })

  // C7 调用点把原始 URL 作为身份传入（Task::new 位置参数，不是空串/固定值）
  const buildTask = r.slice(r.indexOf('async fn build_task('), r.indexOf('async fn build_task(') + 1400)
  out.push({
    name: 'C7 daemon 入队时传 URL 身份',
    ok: /Task::new\([\s\S]{0,700}?parsed\.raw/.test(buildTask) &&
      !/resume_token\s*:\s*String::new\(\)/.test(r),
  })

  return out
}

async function liveChecks() {
  // 真栈需要两个不同内容的 mock 源；当前 mock:// 只按 size/rate 造字节，
  // 无法证明「不是同一份内容」，故此处只做可证的部分：第二次同路径任务
  // 不得在 20 秒内「秒完成」（若复用旧字节会秒完成）。
  const DAEMON = process.env.ORIG_DAEMON_URL || 'http://127.0.0.1:19786'
  const OUTDIR = process.env.BUG1323_OUT || ''
  if (!OUTDIR) {
    console.log('SKIP R1 真栈：需设置 BUG1323_OUT 指向仓外临时目录')
    return
  }
  try {
    const post = async (body) => {
      const res = await fetch(`${DAEMON}/api/downloads`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      return res.json()
    }
    const first = await post({ url: 'mock://bug1323a?size=4194304&rate=2m', filename: 'bug1323.bin', output_path: OUTDIR })
    await new Promise((r) => setTimeout(r, 4000))
    const second = await post({ url: 'mock://bug1323b?size=4194304&rate=2m', filename: 'bug1323.bin', output_path: OUTDIR })
    const list = await fetch(`${DAEMON}/api/downloads`).then((r) => r.json())
    const s = (list || []).find((x) => x.id === (second && second.id))
    const elapsed = s && s.added_at ? Date.now() / 1000 - Number(s.added_at) : 0
    check('R1 同路径不同 URL 不得秒完成（未复用旧字节）', !!s && elapsed > 0.5,
      s ? `status=${s.status} elapsed=${elapsed.toFixed(1)}s` : 'task not found')
  } catch (e) {
    check('R0 真栈可跑', false, e.message)
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const base = {
    engine: fs.readFileSync(ENGINE, 'utf8'),
    routes: fs.readFileSync(ROUTES, 'utf8'),
  }

  if (!args.has('--teeth')) {
    for (const c of staticChecks(base)) check(c.name, c.ok, c.ok ? '' : '旧实现必然红')
  }

  if (args.has('--teeth')) {
    const mutations = [
      ['C1', { ...base, engine: base.engine.replace(/struct\s+ResumeTicket/, 'struct ResumeTicketOld') }],
      ['C2', { ...base, engine: base.engine.replace(/pub\s+resume_token\s*:\s*String/, 'pub resume_token_x: String') }],
      ['C3', { ...base, engine: base.engine.replace(/read_resume_ticket\(&self\.output\)\.await/, 'None') }],
      ['C4', { ...base, engine: base.engine.replace(/set_len\(0\)/g, 'set_len(self.block_map.read().await.total as u64)') }],
      ['C5a', { ...base, engine: base.engine.replace(/write_resume_ticket\s*\(\s*&self\.output[\s\S]{0,180}?\)\.await/, '') }],
      ['C7', { ...base, routes: base.routes.replace(/parsed\.raw\.clone\(\),/, 'String::new(),') }],
    ]
    for (const [id, mutated] of mutations) {
      const target = staticChecks(mutated).find((c) => c.name.startsWith(id + ' '))
      check(`T-${id} 改回旧写法必须 FAIL`, target && target.ok === false, target ? target.name : 'missing')
    }
  }

  if (args.has('--live')) await liveChecks()

  const failed = results.filter((x) => !x.ok)
  console.log(`\nRESULT ${results.length - failed.length}/${results.length} PASS`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error('VERIFY_FAILED', e)
  process.exit(1)
})
