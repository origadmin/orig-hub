#!/usr/bin/env node
'use strict'

/**
 * preflight.cjs — verify 入口的统一环境前置探测（BUG-1182 选 A）。
 *
 * 唯一真源规范：docs/standards/verification-preconditions.md
 *
 * 约定：
 *   - 端口没人听 / 超时 / DNS 失败 ⇒ ok=false、skipped=true，绝不进入业务断言；
 *   - 任何 HTTP 响应（含 4xx/5xx）都算「依赖在听」，业务断言照常执行；
 *   - requireOrSkip() 负责打印 `SKIP <env>: <url> unreachable`，调用方 return ⇒ exit 0。
 *
 * CLI 自检钩子（反向证伪用）：
 *   node preflight.cjs --expect-skip  --url http://127.0.0.1:1/
 *   node preflight.cjs --expect-ok    --url http://127.0.0.1:5180/
 *   期望与实际相反时 exit 1（证明钩子有牙）。
 */

const DEFAULT_TIMEOUT_MS = 1500

function resolveTimeout(opts = {}) {
  const raw = opts.timeoutMs !== undefined ? opts.timeoutMs : process.env.ORIG_VERIFY_PREFLIGHT_TIMEOUT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS
}

function envLabel(url, opts = {}) {
  if (opts.env) return String(opts.env)
  try {
    return new URL(url).host
  } catch (_e) {
    return 'unknown'
  }
}

/** 探单个端点；超时/不可达返回结构化 skip 结果，不抛错。 */
async function preflight(url, opts = {}) {
  const started = Date.now()
  const timeoutMs = resolveTimeout(opts)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  let status = null
  let error = null
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers,
      redirect: 'manual',
      signal: controller.signal,
    })
    status = res.status
    // 释放 socket；body 内容对「端口在听」这个判据无关紧要。
    try {
      if (res.body && typeof res.body.cancel === 'function') await res.body.cancel()
    } catch (_e) { /* 已关闭，忽略 */ }
  } catch (e) {
    error = e
  } finally {
    clearTimeout(timer)
  }

  const ok = error === null
  const message = error ? String(error && error.message ? error.message : error) : null
  return {
    ok,
    reachable: ok,
    skipped: !ok,
    url,
    env: envLabel(url, opts),
    status,
    timeoutMs,
    elapsedMs: Date.now() - started,
    error: message,
    reason: ok ? null : timedOut ? 'timeout' : message || 'unreachable',
  }
}

/** 依次探多个端点；返回第一个不可达端点作为 failedUrl。 */
async function preflightAll(urls, opts = {}) {
  const list = Array.isArray(urls) ? urls : [urls]
  const env = opts.env ? String(opts.env) : list.length ? envLabel(list[0], opts) : 'unknown'
  const checks = []
  for (const url of list) {
    const r = await preflight(url, { ...opts, env })
    checks.push(r)
    if (!r.ok) {
      return {
        ok: false,
        reachable: false,
        skipped: true,
        env,
        url: r.url,
        failedUrl: r.url,
        reason: r.reason,
        checks,
        elapsedMs: checks.reduce((sum, c) => sum + c.elapsedMs, 0),
      }
    }
  }
  return {
    ok: true,
    reachable: true,
    skipped: false,
    env,
    url: list[0] || null,
    failedUrl: null,
    reason: null,
    checks,
    elapsedMs: checks.reduce((sum, c) => sum + c.elapsedMs, 0),
  }
}

/** 规范规定的 SKIP 行，格式固定，便于门禁/日志抓取。 */
function formatSkip(result) {
  return `SKIP ${result.env || 'unknown'}: ${result.failedUrl || result.url || '(unknown)'} unreachable`
}

/** verify 入口唯一推荐用法：先探、不可达时打印 SKIP 行。 */
async function requireOrSkip(urls, opts = {}) {
  const result = await preflightAll(urls, opts)
  if (!result.reachable) console.log(formatSkip(result))
  return result
}

// ---------------------------------------------------------- CLI 自检钩子
function parseArgs(argv) {
  const out = { expect: null, urls: [], env: null, timeoutMs: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--expect-ok' || a === '--expect-reachable') out.expect = 'ok'
    else if (a === '--expect-skip' || a === '--expect-unreachable') out.expect = 'skip'
    else if (a === '--url') out.urls.push(argv[++i])
    else if (a === '--env') out.env = argv[++i]
    else if (a === '--timeout') out.timeoutMs = Number(argv[++i])
    else if (a === '--help' || a === '-h') out.help = true
  }
  return out
}

const USAGE = [
  '用法：node preflight.cjs (--expect-ok|--expect-skip) --url <url> [--url <url> ...]',
  '            [--env <label>] [--timeout <ms>]',
  '期望与实际不符时 exit 1（反向证伪）。',
].join('\n')

async function cli(argv) {
  const args = parseArgs(argv)
  if (args.help || !args.expect || args.urls.length === 0 || args.urls.some((u) => !u)) {
    console.log(USAGE)
    return args.help ? 0 : 2
  }
  const result = await requireOrSkip(args.urls, { env: args.env, timeoutMs: args.timeoutMs })
  const observed = result.reachable ? 'ok' : 'skip'
  if (result.reachable) console.log(`[preflight] READY ${result.env}: ${result.url}`)
  if (observed === args.expect) {
    console.log(`[preflight] PASS — expect=${args.expect} observed=${observed}`)
    return 0
  }
  console.error(`[preflight] FAIL — expect=${args.expect} observed=${observed}`)
  return 1
}

module.exports = { preflight, preflightAll, requireOrSkip, formatSkip, DEFAULT_TIMEOUT_MS }

if (require.main === module) {
  cli(process.argv.slice(2)).then((code) => {
    if (code) process.exitCode = code
  }).catch((e) => {
    console.error('[preflight] FAIL — ' + (e && e.message ? e.message : e))
    process.exitCode = 1
  })
}
