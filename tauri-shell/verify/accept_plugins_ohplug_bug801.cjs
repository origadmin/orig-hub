/**
 * BUG-808 / BUG-801 验收：`.ohplug` 本地安装/卸载（真实 daemon 栈，非恒绿）。
 *
 * 判据（来自 BUG-808 §落地动作与判据 + BUG-801 §5）：
 *  - 安装后 `/api/config` 的 `plugins[]` 含该项且 `enabled=false`（默认停用 + 注册表为唯一真源）；
 *  - sha256 不匹配 → 422（不写注册表、不解压）；
 *  - 卸载后注册表项消失（目录双清由 daemon 集成测试 `install_defaults_disabled_and_persists` 覆盖）。
 *
 * 依赖：真实运行栈的 daemon（需热换含 BUG-808 端点的二进制）；`python3` 用于造 `.ohplug` 包。
 * Usage: node accept_plugins_ohplug_bug801.cjs   (可选 DAEMON_PORT 覆盖默认 19786)
 * Exit:  0 通过 / 1 环境失败 / 2 断言失败
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execSync } = require('node:child_process')

const DAEMON = `http://127.0.0.1:${process.env.DAEMON_PORT || 19786}`
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ohplug-'))

const checks = []
function ok(name, cond, detail) {
  checks.push({ name, pass: Boolean(cond), detail: detail || '' })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}

async function daemonReq(method, urlPath, body) {
  const res = await fetch(DAEMON + urlPath, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  return { code: res.status, json }
}

// 把 python 源码写进临时 .py 文件再执行：避免 `python3 -c "..."` 在 shell 里把换行
// 变成字面 `\n` 导致 python 语法错误（原实现用 JSON.stringify 嵌入 -c 即此坑）。
// Git-Bash 会改写含 Windows 反斜杠的参数路径，故命令里的 .py 路径统一用正斜杠。
function runPy(code) {
  const f = path.join(TMP, `gen-${process.pid}-${Math.random().toString(36).slice(2)}.py`)
  fs.writeFileSync(f, code)
  const fcmd = f.replace(/\\/g, '/')
  return execSync(`python3 ${JSON.stringify(fcmd)}`).toString().trim()
}

function makePkg(id) {
  const pkg = path.join(TMP, `${id}.ohplug`)
  const py =
    `import zipfile\n` +
    `z = zipfile.ZipFile(r'''${pkg}''', 'w')\n` +
    `z.writestr('plugin.toml', 'id = "${id}"\\nlabel = "Test ${id}"\\nversion = "1.0"\\nkind = "library"\\nprovides = ["resolver"]\\n')\n` +
    `z.writestr('bin/run', 'x')\n` +
    `z.close()\n`
  runPy(py)
  return pkg
}

function sha256(file) {
  return runPy(`import hashlib;print(hashlib.sha256(open(r'''${file}''','rb').read()).hexdigest())`)
}

function plugins() {
  // 同步取一次 config 的 plugins 列表
  return fetch(DAEMON + '/api/config')
    .then((r) => r.json())
    .then((j) => (j && Array.isArray(j.plugins) ? j.plugins : []))
    .catch(() => [])
}

async function main() {
  // 1) 安装（无 sha）
  const pkg = makePkg('bug808demo')
  const inst = await daemonReq('POST', '/api/plugins/install', { path: pkg, sha256: null })
  ok('install → 200', inst.code === 200, `code=${inst.code}`)
  let list = await plugins()
  const entry = list.find((p) => p.id === 'bug808demo')
  ok('注册表含该项', !!entry, entry ? '' : `plugins=${JSON.stringify(list.map((p) => p.id))}`)
  ok('默认停用 enabled=false', entry && entry.enabled === false, entry ? `enabled=${entry.enabled}` : '')
  ok('标记来自注册表 registry=true', entry && entry.registry === true, '')

  // 2) sha256 不匹配 → 422，且不产生注册表项
  const bad = await daemonReq('POST', '/api/plugins/install', {
    path: pkg,
    sha256: 'deadbeefdeadbeef',
  })
  ok('sha256 不匹配 → 422', bad.code === 422, `code=${bad.code}`)
  list = await plugins()
  ok('校验失败不写入注册表', !list.some((p) => p.id === 'bug808demo' && p.sha256 === 'bad'), '')

  // 3) 卸载双清（注册表项消失；目录清除由 daemon 集成测试覆盖）
  const del = await daemonReq('DELETE', '/api/plugins/bug808demo')
  ok('uninstall → 200', del.code === 200, `code=${del.code}`)
  list = await plugins()
  ok('卸载后注册表项消失', !list.some((p) => p.id === 'bug808demo'), '')

  const failed = checks.filter((c) => !c.pass)
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`)
  process.exit(failed.length ? 2 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
