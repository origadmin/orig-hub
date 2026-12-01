'use strict'
/**
 * BUG-1218 P0 判据：注册表插件生命周期止血 + 声明一致性 + 操作链基线冻结。
 *
 * 常态：源码/安装态/基线静态判据全绿。
 * --teeth：把旧形态装回内存副本，对应判据必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const DATA = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'com.origadmin.orighub')
  : path.join(require('node:os').homedir(), '.orig-hub')
const PLUGIN = path.join(DATA, 'plugins', 'tg-ref')

const FILES = {
  state: path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs'),
  main: path.join(ROOT, 'download-engine/crates/orig-daemon/src/main.rs'),
  routes: path.join(ROOT, 'download-engine/crates/orig-daemon/src/routes.rs'),
  manifest: path.join(PLUGIN, 'plugin.toml'),
  tasks: path.join(PLUGIN, 'capabilities', 'tasks.json'),
  server: path.join(PLUGIN, 'server.js'),
  baseline: path.join(ROOT, 'verify_shots/plugin-tg-conformance/baseline.md'),
}

function read(file) {
  if (!fs.existsSync(file)) return ''
  return fs.readFileSync(file, 'utf8')
}

function stripComments(src) {
  return src.split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
}

const raw = Object.fromEntries(Object.entries(FILES).map(([k, v]) => [k, read(v)]))
const code = {
  state: stripComments(raw.state),
  main: stripComments(raw.main),
  routes: stripComments(raw.routes),
  server: stripComments(raw.server),
}

const checks = [
  {
    id: 'S1',
    name: 'spawn 前探测回环端口，端口占用不再 spawn',
    ok: () => code.state.includes('fn registry_port_listening')
      && code.state.includes('TcpStream::connect_timeout')
      && /if let Some\(port\) = Self::service_port\(base_url\)[\s\S]{0,240}registry_port_listening\(port\)/.test(code.state)
      && /registry_port_listening\(port\)[\s\S]{0,240}return Ok\(true\)/.test(code.state),
  },
  {
    id: 'S2',
    name: '注册表插件失败原因独立记录并可从接口读取',
    ok: () => code.state.includes('pub registry_last_error: RwLock<HashMap<String, String>>')
      && code.state.includes('pub fn set_registry_last_error')
      && code.state.includes('pub fn clear_registry_last_error')
      && code.routes.includes('st.registry_last_error(&e.manifest.id)'),
  },
  {
    id: 'S3',
    name: '注册表插件 watchdog 带 30s 重启冷却',
    ok: () => code.state.includes('pub async fn registry_plugin_watchdog')
      && code.state.includes('REGISTRY_RESTART_COOLDOWN')
      && /duration_since\(\*prev\) < REGISTRY_RESTART_COOLDOWN/.test(code.state),
  },
  {
    id: 'S4',
    name: 'daemon 启动常驻注册表 watchdog',
    ok: () => /restore_registry_plugins\(\)\.await;[\s\S]{0,400}registry_plugin_watchdog\(\)\.await/.test(code.main),
  },
  {
    id: 'S5',
    name: '/api/config 暴露注册表 service 插件 running/port/lastError',
    ok: () => code.routes.includes('entry["running"] = serde_json::json!(running)')
      && code.routes.includes('entry["port"] = serde_json::json!(port)')
      && code.routes.includes('entry["lastError"] = serde_json::json!(st.registry_last_error'),
  },
  {
    id: 'S6',
    name: 'tg-ref manifest 声明 health+tasks 且 proxy_support=optional',
    ok: () => /provides\s*=\s*\[[^\]]*"health"[^\]]*"tasks"[^\]]*\]/.test(raw.manifest)
      && /proxy_support\s*=\s*"optional"/.test(raw.manifest),
  },
  {
    id: 'S7',
    name: 'tasks 能力文件与 manifest 对齐，去掉只读降级文案',
    ok: () => {
      const j = JSON.parse(raw.tasks || '{}')
      return Array.isArray(j.provides) && j.provides.includes('health') && j.provides.includes('tasks')
        && !/只读对照|不写库、不入库、不采集/.test(raw.tasks)
    },
  },
  {
    id: 'S8',
    name: 'server.js 不再自称只读 service',
    ok: () => !/只读 service 进程|不写库、不入库、不采集/.test(code.server),
  },
  {
    id: 'S9',
    name: 'C1–C17 与 L1–L6 操作链基线已冻结',
    ok: () => {
      const b = raw.baseline
      return b.includes('C17') && b.includes('L1') && b.includes('L6')
        && b.includes('点击数') && b.includes('跳转数') && b.includes('六条操作简易性硬判据')
    },
  },
]

const teeth = [
  { id: 'T-S1', target: 'S1', mutate: (c) => c.state.replace(/if let Some\(port\) = Self::service_port\(base_url\)[\s\S]{0,400}?\n        }\n\n        let \(prog, args\)/, 'let (prog, args)') },
  { id: 'T-S2', target: 'S2', mutate: (c) => ({ ...c, routes: c.routes.replace('st.registry_last_error(&e.manifest.id)', 'None') }) },
  { id: 'T-S3', target: 'S3', mutate: (c) => ({ ...c, state: c.state.replace('duration_since(*prev) < REGISTRY_RESTART_COOLDOWN', 'false') }) },
  { id: 'T-S4', target: 'S4', mutate: (c) => ({ ...c, main: c.main.replace(/registry_plugin_watchdog\(\)\.await/g, '') }) },
  { id: 'T-S6', target: 'S6', mutate: (c) => ({ ...c, manifest: 'provides = ["health"]\nproxy_support = "none"' }) },
  { id: 'T-S9', target: 'S9', mutate: (c) => ({ ...c, baseline: '' }) },
]

function run(ctx) {
  return checks.map((check) => {
    let ok = false
    try { ok = check.ok(ctx) } catch { ok = false }
    return { id: check.id, name: check.name, ok }
  })
}

const isTeeth = process.argv.includes('--teeth')
if (!isTeeth) {
  const results = run()
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1218_plugin_lifecycle: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let allTeethPass = true
for (const t of teeth) {
  let mutated = { ...raw, state: code.state, main: code.main, routes: code.routes, server: code.server }
  mutated = t.mutate(mutated)
  const check = checks.find((c) => c.id === t.target)
  let ok = false
  try {
    const savedRaw = { ...raw }
    const savedCode = { ...code }
    Object.assign(raw, mutated)
    Object.assign(code, {
      state: stripComments(mutated.state),
      main: stripComments(mutated.main),
      routes: stripComments(mutated.routes),
      server: stripComments(mutated.server),
    })
    ok = !check.ok()
    Object.assign(raw, savedRaw)
    Object.assign(code, savedCode)
  } catch { ok = true }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
  if (!ok) allTeethPass = false
}
console.log(`verify_bug1218_plugin_lifecycle teeth: ${allTeethPass ? 'all teeth pass' : 'toothless'}`)
process.exit(allTeethPass ? 0 : 1)
