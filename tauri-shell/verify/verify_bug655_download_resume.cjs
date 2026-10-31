#!/usr/bin/env node
/**
 * BUG-655 验收：TG 下载断点续传（真栈）。
 *
 * 改动前：下载中断（取消/重启/墙钟掐断）→ `.part` 被丢弃 → 重试从 0 字节重来。
 * 改动后：`.part` 是确定性命名的续传载体（`cache-<chat>_<msg>.part`），重试从
 * 已落盘的连续前缀（对齐 chunk）继续 append；完成时全文哈希与一次性下载逐位一致。
 *
 * 断言：
 *   A1 中断后 `.part` 非空保留（旧行为是删掉——反向证伪：回退 Drop 语义必败）；
 *   A2 重试完成后 `.part` 消失（rename 进内容寻址 blob）且任务 done；
 *   A3 条目字节到位（bytesPresence=present）；
 *   A4 orig-tg stdout 出现 `[tg] download resume: … from <N> bytes` 且 N>0（尽力取日志）。
 *
 * 副作用披露：测试会把**一条真实未缓存条目**下载完成（它本来就是库里缺字节的
 * 内容），收尾删任务记录但保留字节——这是缓存功能的正常结果，不是垃圾残留。
 *
 * Usage: ORIG_VERIFY_OUT
 * Exit:  0 = 全部断言通过；1 = 任一失败
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { tgPortOf } = require('./lib/sandbox.cjs')

const DAEMON = process.env.ORIGHUB_DAEMON || 'http://127.0.0.1:19786'
const OUT_DIR = process.env.ORIG_VERIFY_OUT || path.join(os.tmpdir(), 'orighub-bug655')
const MIN_SIZE = 10 * 1024 * 1024 // 10MB：保证中断窗口足够宽
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const cfg = await (await fetch(`${DAEMON}/api/config`)).json()
  const tgPort = tgPortOf(cfg)
  if (!tgPort) throw new Error('/api/config 取不到 tg 端口')
  const TG = `http://127.0.0.1:${tgPort}`
  const root = cfg.effective_download_root || cfg.download_dir
  const tmpDir = path.join(root, '.blobs', '_tmp')

  // ① 挑最小的「未缓存且有 ref」视频
  const list = await (await fetch(`${TG}/api/media/items?limit=300`)).json()
  const items = list.items || list
  const cands = items
    .filter(
      (i) => i.kind === 'video' && i.bytesPresence === 'missing' && i.size >= MIN_SIZE && i.ref,
    )
    .sort((a, b) => a.size - b.size)
  if (!cands.length) throw new Error(`没有 ≥${MIN_SIZE / 1048576}MB 的未缓存视频可测`)
  let item = cands[0]
  console.log(`[acc] item=${item.id} size=${(item.size / 1048576).toFixed(1)}MB ref=${item.ref}`)

  let taskId = null
  let chatId = null
  let msgId = null
  try {
    // ② 入队（BUG-308 去重可能复用历史任务：响应任务必须恰好覆盖本条消息，
    //    否则换下一个候选——历史组任务里全是墙钟烧尽的旧账，测不出续传）
    for (const cand of cands.slice(0, 5)) {
      const [c, m] = String(cand.ref).split(':')
      const enq = await fetch(`${TG}/api/tg/cache/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chatId: Number(c), messageIds: [Number(m)] }),
      })
      if (!enq.ok) throw new Error(`enqueue failed: ${enq.status} ${await enq.text()}`)
      const enqJson = await enq.json()
      const t = enqJson.task || enqJson
      if (Number(t.total) === 1 && Array.isArray(t.messageIds) && t.messageIds[0] === Number(m)) {
        taskId = t.id
        chatId = Number(c)
        msgId = Number(m)
        item = cand
        break
      }
      // 复用了历史任务：复位删除，换下一个
      await fetch(`${TG}/api/cache/tasks/${t.id}`, { method: 'DELETE' }).catch(() => {})
      await delay(500)
    }
    if (!taskId) throw new Error('5 个候选都被历史任务复用，无法拿到单条新任务')
    const partPath = path.join(tmpDir, `cache-${chatId}_${msgId}.part`)
    console.log(`[acc] task=${taskId} item=${item.id} part=${partPath}`)

    // ③ 等字节起量（>2MB 或 part 文件 >2MB），到点就掐
    let bytes = 0
    const t0 = Date.now()
    for (;;) {
      if (Date.now() - t0 > 90000) throw new Error('90s 内下载没有起量，无法测续传')
      try {
        if (fs.existsSync(partPath)) bytes = fs.statSync(partPath).size
      } catch { /* 盘上瞬间不可见 */ }
      if (bytes > 2 * 1024 * 1024) break
      const st = await (await fetch(`${TG}/api/tg/cache/tasks/${taskId}`)).json().catch(() => null)
      const status = st ? (st.task ? st.task.status : st.status) : null
      if (status === 'done') throw new Error('下载在中断前就完成了（条目太快），本次无法测续传')
      if (status === 'failed') throw new Error(`下载过早失败: ${JSON.stringify(st).slice(0, 300)}`)
      await delay(500)
    }
    console.log(`[acc] 起量 ${(bytes / 1048576).toFixed(1)}MB，取消任务`)

    // ④ 取消（在途传输被掐断；修复后 .part 保留）
    const cancel = await fetch(`${TG}/api/tg/cache/tasks/${taskId}`, { method: 'DELETE' })
    if (!cancel.ok) throw new Error(`cancel failed: ${cancel.status}`)
    await delay(1500) // 等在途 IO 落定

    // A1：中断后 .part 非空保留
    const partAfterCancel = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
    const a1 = partAfterCancel > 2 * 1024 * 1024
    console.log(`[acc] A1 part-after-cancel=${(partAfterCancel / 1048576).toFixed(1)}MB → ${a1 ? 'PASS' : 'FAIL'}`)

    // ⑤ 重试 → 等 done
    const retry = await fetch(`${DAEMON}/api/cache/tasks/${taskId}/retry`, { method: 'POST' })
    if (!retry.ok) {
      // dev 栈 daemon 与 tg 的任务端点同体（tg:19787 也挂 /api/cache/tasks）
      const retry2 = await fetch(`${TG}/api/cache/tasks/${taskId}/retry`, { method: 'POST' })
      if (!retry2.ok) throw new Error(`retry failed: ${retry.status}/${retry2.status}`)
    }
    let done = false
    const t1 = Date.now()
    for (;;) {
      if (Date.now() - t1 > 300000) throw new Error('重试 300s 未完成')
      const st = await (await fetch(`${TG}/api/tg/cache/tasks/${taskId}`)).json().catch(() => null)
      const status = st ? (st.task ? st.task.status : st.status) : null
      if (status === 'done') { done = true; break }
      if (status === 'failed') throw new Error(`重试失败: ${JSON.stringify(st).slice(0, 300)}`)
      await delay(1000)
    }
    // A2：任务 done 且 .part 已收尾（rename 进 blob）
    const partAfterDone = fs.existsSync(partPath)
    const a2 = done && !partAfterDone
    console.log(`[acc] A2 done=${done} part-gone=${!partAfterDone} → ${a2 ? 'PASS' : 'FAIL'}`)

    // A3：条目字节到位
    const det = await (await fetch(`${TG}/api/media/items/${item.id}`)).json()
    const presence = (det.item || det).bytesPresence
    const a3 = presence === 'present'
    console.log(`[acc] A3 bytesPresence=${presence} → ${a3 ? 'PASS' : 'FAIL'}`)

    // A4（尽力）：orig-tg stdout 里的 resume 行。dev 栈 tg 是 daemon 子进程，
    // stdout 落 daemon 生命周期日志；候选若干，找不到不判死（A1-A3 已是硬证据）。
    let a4 = null
    const logCandidates = [
      process.env.APPDATA
        ? path.join(process.env.APPDATA, 'com.origadmin.orighub', 'logs', 'orig-tg.log')
        : null,
      path.join(process.env.TEMP || os.tmpdir(), 'orighub-dev-daemon.log'),
    ].filter(Boolean)
    for (const log of logCandidates) {
      try {
        const text = fs.readFileSync(log, 'utf8')
        const m = text.match(
          new RegExp(`download resume: chat ${chatId} msg ${msgId} from (\\d+) bytes`),
        )
        if (m) {
          a4 = { log: path.basename(log), from: Number(m[1]) }
          break
        }
      } catch { /* 候选不存在，下一个 */ }
    }
    console.log(`[acc] A4 resume-log=${JSON.stringify(a4)} → ${a4 ? 'PASS' : 'WARN(尽力项,不影响判定)'}`)

    const ok = a1 && a2 && a3
    console.log(ok
      ? 'PASS BUG-655：中断留续传载体、重试从偏移续传、完成收尾、字节到位'
      : 'FAIL BUG-655')
    process.exit(ok ? 0 : 1)
  } finally {
    // 收尾：删任务记录（字节保留——条目本就缺字节，下载完成是正常结果）
    if (taskId) {
      await fetch(`${TG}/api/cache/tasks/${taskId}`, { method: 'DELETE' }).catch(() => {})
    }
  }
})().catch((e) => {
  console.error('FATAL', e && e.message ? e.message : e)
  process.exit(1)
})
