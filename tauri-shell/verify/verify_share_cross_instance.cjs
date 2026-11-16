/**
 * BUG-1018 跨实例状态同步 —— 广播器的真判据 + 反向证伪。
 *
 * 不依赖 dev 5180 / WebView2：把 shareRefreshBus.ts 用 esbuild 转成 Node 可跑的
 * CJS，直接验证「任一实例写成功 → 所有存活实例都收到重取通知」，以及反向证伪
 * （把 broadcast 改成空实现，判据必须 FAIL ⇒ 证明测试有牙，不是恒绿）。
 *
 * 用法：node verify/verify_share_cross_instance.cjs
 * 退出：0 = 全通过且反向证伪 FAIL（有牙）；1 = 任一判据不满足。
 */
const fs = require('fs')
const path = require('path')
const Module = require('module')
const esbuild = require('esbuild')

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src/domains/share/shareRefreshBus.ts')

/** 用 esbuild JS API 把 TS 转成 CJS，再在隔离 Module 里求值（不落盘）。 */
function compile(srcText) {
  const js = esbuild.transformSync(srcText, {
    loader: 'ts', format: 'cjs', target: 'node18',
  }).code
  const m = new Module(SRC, module)
  m.filename = SRC
  m.paths = Module._nodeModulePaths(ROOT)
  m._compile(js, SRC)
  return m.exports
}

function assert(cond, msg) {
  if (!cond) throw new Error('FAIL: ' + msg)
}

function runSuite(mod, label) {
  const { subscribeShareRefresh, broadcastShareRefresh,
    resetShareRefreshBus, shareRefreshSubscriberCount } = mod
  resetShareRefreshBus()
  let a = 0, b = 0, c = 0
  const unsubA = subscribeShareRefresh(() => { a++ })
  const unsubB = subscribeShareRefresh(() => { b++ })
  assert(shareRefreshSubscriberCount() === 2, label + ': 两实例订阅计数=2')

  broadcastShareRefresh()
  assert(a === 1 && b === 1, label + ': 广播触达全部订阅者 (a=' + a + ' b=' + b + ')')

  unsubA() // 模拟 A 页面卸载
  assert(shareRefreshSubscriberCount() === 1, label + ': 卸载后订阅计数=1')
  broadcastShareRefresh()
  assert(a === 1 && b === 2, label + ': 退订者不再收到 (a=' + a + ' b=' + b + ')')

  const unsubC = subscribeShareRefresh(() => { c++ })
  broadcastShareRefresh()
  assert(c === 1 && b === 3, label + ': 新挂载实例也能收到 (c=' + c + ' b=' + b + ')')
  unsubB(); unsubC()
  return true
}

let exit = 0
try {
  const real = fs.readFileSync(SRC, 'utf-8')
  runSuite(compile(real), '真实实现')
  console.log('PASS 真实实现：广播/退订/新挂载 三组判据全通过')

  // 反向证伪：把 broadcast 的函数体改成空，判据必须 FAIL。
  const broken = real.replace(
    /export function broadcastShareRefresh\(\): void \{\s*for \(const fn of subscribers\) fn\(\)\s*\}/,
    'export function broadcastShareRefresh(): void { /* 故意空实现：反向证伪 */ }'
  )
  if (broken === real) {
    console.error('FAIL 反向证伪：未能替换 broadcast 函数体，测试脚本失效')
    exit = 1
  } else {
    let caught = false
    try {
      runSuite(compile(broken), '反向证伪')
    } catch (e) {
      caught = true
      console.log('PASS 反向证伪：空广播被判据拒绝 → ' + e.message)
    }
    if (!caught) {
      console.error('FAIL 反向证伪：空广播竟然通过，测试是恒绿的')
      exit = 1
    }
  }
} catch (e) {
  console.error(e.message)
  exit = 1
}
console.log(exit === 0 ? 'verify_share_cross_instance: PASS' : 'verify_share_cross_instance: FAIL')
process.exit(exit)
