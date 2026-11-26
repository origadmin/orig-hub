'use strict'

/**
 * verify_bug869_cors_patch_preflight.cjs — CORS 预检必须放行 PATCH（BUG-869）。
 *
 * 现场：前端报「资料库服务不可达（Failed to fetch）[PATCH http://127.0.0.1:19786/api/media/episodes/NNN]」，
 * 而 daemon 日志里**一条 PATCH 都没有** —— 请求根本没离开浏览器。
 * 根因：daemon 的 `CorsLayer::allow_methods` 缺 `PATCH`（BUG-805 把媒体库从 orig-tg 迁到
 * daemon 时漏抄），浏览器预检判定失败，`fetch` 抛 `TypeError: Failed to fetch`，
 * 前端退避重试 6.2s 后升级成「服务不可达」。tg 那份是补过的，两处实现分叉。
 *
 * 三段，缺一不算通过：
 *   A. 预检响应头：`OPTIONS` + `Access-Control-Request-Method: PATCH` 必须拿到
 *      `access-control-allow-methods` 且其中含 PATCH（裸 curl，不依赖浏览器）。
 *   B. 真实浏览器等价：在 :5180 页面上下文里发真正的跨源 `PATCH`，**不得抛网络层异常**，
 *      必须拿到 HTTP 状态（404 = 路由在、资源不存在，正是我们要的「请求真的到了服务端」）。
 *      —— 这条是本 BUG 的唯一判据：修前必抛 Failed to fetch，修后必回 404。
 *   C. 反向证伪：把 `Access-Control-Request-Method` 换成一个不在白名单里的方法（PROPFIND），
 *      预检仍应被拒（`allow-methods` 不含它）—— 证明 A 段的断言不是恒绿。
 *
 * 运行前提：dev 栈（orig-daemon :19786）+ vite(:5180)。纯 node，无第三方依赖。
 */

const cdp = require('./lib/cdp.cjs')
const { requireOrSkip } = require('./lib/preflight.cjs')

const DAEMON = 'http://127.0.0.1:19786'
const APP = 'http://127.0.0.1:5180/'
const ORIGIN = 'http://127.0.0.1:5180'
// 不存在的资源 id：路由命中、资源缺失 ⇒ 404。用它避免碰到真实数据。
const GHOST_EPISODE = 999999
const GHOST_ITEM = 999999

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

async function preflight(path, method) {
  const res = await fetch(`${DAEMON}${path}`, {
    method: 'OPTIONS',
    headers: {
      Origin: ORIGIN,
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'content-type',
    },
  })
  const allow = (res.headers.get('access-control-allow-methods') || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
  return { status: res.status, allow }
}

async function main() {
  // BUG-1182：环境未就绪时只 SKIP，不进入业务断言（详见 verification-preconditions.md）。
  const pf = await requireOrSkip([APP, DAEMON], { env: 'dev-stack' })
  if (!pf.reachable) return

  console.log('[A] 预检响应头（裸 HTTP）')
  for (const [path, label] of [
    [`/api/media/episodes/${GHOST_EPISODE}`, 'episodes'],
    [`/api/media/items/${GHOST_ITEM}`, 'items'],
  ]) {
    const { status, allow } = await preflight(path, 'PATCH')
    check(`OPTIONS ${path} 预检成功`, status === 200 || status === 204, `status=${status}`)
    check(`${label}: allow-methods 含 PATCH`, allow.includes('PATCH'), `allow=${allow.join(',')}`)
  }

  console.log('[C] 反向证伪：白名单外的方法仍须被拒')
  {
    const { allow } = await preflight(`/api/media/episodes/${GHOST_EPISODE}`, 'PROPFIND')
    check('PROPFIND 不在 allow-methods 中', !allow.includes('PROPFIND'), `allow=${allow.join(',')}`)
  }

  console.log('[B] 真实浏览器跨源 PATCH（CDP，:5180 页面上下文）')
  const browser = await cdp.launch({ headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(APP, { waitForRoot: true, settleMs: 800 })
    for (const [url, label] of [
      [`${DAEMON}/api/media/episodes/${GHOST_EPISODE}`, 'PATCH episodes'],
      [`${DAEMON}/api/media/items/${GHOST_ITEM}`, 'PATCH items'],
    ]) {
      const out = await page.evaluate(async (u) => {
        try {
          const r = await fetch(u, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ episodeNo: 1 }),
          })
          return { reached: true, status: r.status }
        } catch (e) {
          // 修前就是这里：TypeError: Failed to fetch（预检被拒，请求没发出）
          return { reached: false, error: String(e && e.message ? e.message : e) }
        }
      }, url)
      check(`${label} 请求真的到达服务端（不得 Failed to fetch）`, out.reached, JSON.stringify(out))
      check(`${label} 返回 404（路由命中、资源不存在）`, out.status === 404, `status=${out.status}`)
    }
    const errs = (page.pageErrors() || []).filter((e) => !/favicon/i.test(String(e)))
    check('页面无未捕获错误', errs.length === 0, errs.slice(0, 2).join(' | ') || 'none')
  } finally {
    await browser.close()
  }

  console.log(`\n[verify] PASS — CORS PATCH 预检 ${checks}/${checks}`)
}

main().catch((e) => {
  console.error('\n[verify] FAIL — ' + (e && e.message ? e.message : e))
  process.exit(1)
})
