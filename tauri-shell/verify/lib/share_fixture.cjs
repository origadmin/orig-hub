'use strict'

/**
 * share_fixture.cjs — 共享验收的**启用夹具**（前后自洽，跑完还原）。
 *
 * 为什么需要：`/s/*` 只在共享启用时存在，而验收脚本不该要求人手先去点开关
 * （用户裁定：验收由脚本自证，用户只做 UAT）。同时**不许留下痕迹** ——
 * 原本关闭的共享，跑完必须回到关闭；原本开着的，不许改它的网卡/端口。
 *
 * 用法（每个脚本的 main 里）：
 *   const fx = require('./lib/share_fixture.cjs')
 *   const snap = await fx.begin()      // 记快照 + 必要时启用
 *   try { ...断言... } finally { await fx.end(snap) }
 */

const DAEMON = 'http://127.0.0.1:19786'

async function api(method, p, body) {
  const res = await fetch(`${DAEMON}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch (_e) {
    /* non-json */
  }
  return { status: res.status, json, text }
}

/** 挑一块能绑的网卡：优先 `/api/interfaces` 的主网卡，退化为 status.listener 的 ip。 */
async function pickInterface() {
  const r = await api('GET', '/api/interfaces')
  const v = r.json || {}
  const list = [v.primary, ...(v.secondaries || [])].filter(Boolean)
  const nic = list.find((n) => n.connected && typeof n.ip === 'string' && n.ip.length > 0)
  return nic ? nic.ip : null
}

async function begin() {
  const st = await api('GET', '/api/share/status')
  if (!st.json) throw new Error('daemon unreachable: /api/share/status returned nothing')
  const cfg = await api('GET', '/api/share/config')
  const snap = {
    wasEnabled: st.json.enabled === true,
    config: cfg.json || null,
    status: st.json,
  }
  if (snap.wasEnabled) return snap

  const ip = (snap.config && snap.config.bind_interface) || (await pickInterface())
  if (!ip) throw new Error('no usable NIC to bind — cannot enable share for verification')
  const port = (snap.config && snap.config.port) || 18088
  const on = await api('PUT', '/api/share/config', { enabled: true, bind_interface: ip, port })
  if (on.status !== 200 || on.json?.enabled !== true) {
    throw new Error(`enable failed: status=${on.status} body=${on.text.slice(0, 300)}`)
  }
  snap.status = on.json
  return snap
}

async function end(snap) {
  if (!snap || snap.wasEnabled) return
  await api('PUT', '/api/share/config', { enabled: false })
}

module.exports = { begin, end, api }
