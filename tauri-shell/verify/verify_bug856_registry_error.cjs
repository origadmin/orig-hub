#!/usr/bin/env node
/**
 * BUG-856 验收：注册表读/解析失败必须**被报告**，不能静默成空表。
 *
 * 缺陷形态（修复前实测）：`plugins.toml` 写成 `plugins = []` + `[[plugins]]` 同键冲突，
 * `PluginRegistry::open` 的 `unwrap_or_default()` 把解析失败吞成空表 ⇒
 * `/api/config.plugins[]` 为空、`/api/plugins/<id>/ui` 回 **404 not registered**，
 * 界面把「读不出来」呈现成「插件不存在」。
 *
 * 断言：
 *   S1 损坏注册表 ⇒ `/api/config` 的 `registryError` 非空且含 `parse plugin registry`
 *   S2 损坏注册表 ⇒ `/api/plugins/<id>/ui` 回 **500 + 原因**（不得是 404）
 *   S3 注册表不存在（首次冷启动常态） ⇒ `registryError` 为 null（不误报）
 *   S4 正常注册表 ⇒ `registryError` 为 null、`plugins[]` 可读
 *   S5 清理后残留 = 0（夹具自清）
 *
 * 用法：node tauri-shell/verify/verify_bug856_registry_error.cjs
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const DAEMON = process.env.ORIG_DAEMON || 'http://127.0.0.1:19786'
let checks = 0
let failed = 0
function ok(name, cond, detail) {
  checks += 1
  if (!cond) failed += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
}

/** daemon 的 `tg_data_dir()` 同款判定（含真实库数据的目录优先）。 */
function dataDir() {
  const cands = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'com.origadmin.orighub') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'OrigHub') : null,
  ].filter(Boolean)
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'tg', 'store.db'))) return c
  }
  return cands[cands.length - 1] || os.tmpdir()
}

async function getJson(url) {
  const res = await fetch(url)
  const text = await res.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  return { status: res.status, body, text }
}

async function main() {
  const root = path.join(dataDir(), 'plugins')
  const toml = path.join(root, 'plugins.toml')
  const backup = fs.existsSync(toml) ? fs.readFileSync(toml, 'utf8') : null
  fs.mkdirSync(root, { recursive: true })

  const restore = () => {
    try {
      if (backup === null) {
        if (fs.existsSync(toml)) fs.rmSync(toml, { force: true })
      } else {
        fs.writeFileSync(toml, backup, 'utf8')
      }
    } catch (e) {
      console.error('CLEANUP ERR', e)
    }
  }

  try {
    // ── S1/S2：损坏注册表 ──────────────────────────────────────────────
    fs.writeFileSync(toml, 'plugins = []\n\n[[plugins]]\nid = "broken"\nlabel = "Broken"\n', 'utf8')
    const cfg = await getJson(`${DAEMON}/api/config`)
    const err = cfg.body ? cfg.body.registryError : null
    ok(
      'S1 损坏注册表 ⇒ /api/config.registryError 非空且含解析原因',
      cfg.status === 200 && typeof err === 'string' && /parse plugin registry/.test(err),
      `status=${cfg.status} registryError=${String(err).slice(0, 120)}`,
    )

    const ui = await getJson(`${DAEMON}/api/plugins/broken/ui`)
    ok(
      'S2 损坏注册表 ⇒ /api/plugins/:id/ui 回 500 + 原因（不得是 404 not registered）',
      ui.status === 500 && /parse plugin registry/.test(ui.text),
      `status=${ui.status} ${ui.text.slice(0, 120)}`,
    )

    // ── S3：注册表不存在（首次冷启动常态，不许误报）──────────────────
    fs.rmSync(toml, { force: true })
    const absent = await getJson(`${DAEMON}/api/config`)
    ok(
      'S3 注册表不存在 ⇒ registryError 为 null（缺失 ≠ 读不出来）',
      absent.status === 200 && (absent.body?.registryError ?? null) === null,
      `registryError=${String(absent.body?.registryError)}`,
    )

    // ── S4：正常注册表 ─────────────────────────────────────────────────
    restore()
    const healthy = await getJson(`${DAEMON}/api/config`)
    ok(
      'S4 正常注册表 ⇒ registryError 为 null 且 plugins[] 可读',
      healthy.status === 200 &&
        (healthy.body?.registryError ?? null) === null &&
        Array.isArray(healthy.body?.plugins),
      `registryError=${String(healthy.body?.registryError)} plugins=${healthy.body?.plugins?.length}`,
    )
  } finally {
    restore()
  }

  // ── S5：残留 ───────────────────────────────────────────────────────
  const after = await getJson(`${DAEMON}/api/config`)
  ok(
    'S5 夹具清理后 registryError 归 null（残留 = 0）',
    (after.body?.registryError ?? null) === null,
    String(after.body?.registryError),
  )

  console.log(`\n${checks - failed}/${checks} checks passed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(2)
})
