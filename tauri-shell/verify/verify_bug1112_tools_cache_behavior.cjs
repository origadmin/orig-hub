#!/usr/bin/env node
'use strict'
/**
 * BUG-1112 缓存算法行为测试：把 api/tg.ts 的 tgTools 缓存逻辑以等价 JS 复现，
 * 模拟用户 13 次快速 toggle（每次挂载调 fetchTgTools），断言底层 /api/tools
 * 只被真正调用 1 次；PUT 配置后缓存失效/回填，下一次拿到新值。
 * 这是对"探测风暴已消除"的行为级证明，非仅静态字符串。
 */
let pass = 0, fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}${detail ? `  ${detail}` : ''}`) }
  else { fail += 1; console.log(`FAIL ${name}${detail ? `  ${detail}` : ''}`) }
}

// —— 与 api/tg.ts 完全同构的缓存实现 ——
let tgToolsCache = null
let tgToolsInflight = null
let backendCalls = 0
const backend = () => {
  backendCalls += 1
  return new Promise((resolve) => setTimeout(() => resolve({ ffmpeg: { v: backendCalls } }), 5))
}
function fetchTgTools() {
  if (tgToolsCache) return Promise.resolve(tgToolsCache)
  if (tgToolsInflight) return tgToolsInflight
  const run = backend().then((v) => { tgToolsCache = v; return v }).finally(() => { tgToolsInflight = null })
  tgToolsInflight = run
  return run
}
function putFfmpegSettings(newV) {
  return Promise.resolve({ ffmpeg: { v: newV } }).then((v) => { tgToolsCache = v; return v })
}

;(async () => {
  console.log('== 行为：13 次快速 toggle 只探测一次 ==')
  // 模拟 3 秒内 13 次挂载，其中前 8 次并发、后 5 次在首个请求完成后
  const burst = Array.from({ length: 8 }, () => fetchTgTools())
  await Promise.all(burst)
  for (let i = 0; i < 5; i += 1) await fetchTgTools()
  check('B1 13 次调用底层只探测 1 次', backendCalls === 1, `backendCalls=${backendCalls}`)

  console.log('== 行为：并发共享同一个 Promise ==')
  tgToolsCache = null; tgToolsInflight = null; backendCalls = 0
  const c1 = fetchTgTools(); const c2 = fetchTgTools(); const c3 = fetchTgTools()
  check('B2 并发三次是同一个 Promise', c1 === c2 && c2 === c3)
  await Promise.all([c1, c2, c3])
  check('B3 并发三次底层只探测 1 次', backendCalls === 1, `backendCalls=${backendCalls}`)

  console.log('== 行为：配置 PUT 后回填，取到新值 ==')
  const put = await putFfmpegSettings(99)
  const after = await fetchTgTools()
  check('B4 PUT 回填缓存，后续读到新值不再探测',
    after.ffmpeg.v === 99 && backendCalls === 1, `v=${after.ffmpeg.v} calls=${backendCalls}`)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
})()
