#!/usr/bin/env node
/**
 * BUG-1199 TG 下载失败原因分型 + 内容区加载失败标识：静态契约 + 反向证伪（有牙）。
 *
 * 沙箱跑不起 WebView2 GUI，这里守代码级不变量。用户裁定的完成条件：
 *  - 后端三类「实时 TG 不可取」各自可辨，不再统一压成 media not found；
 *  - download_limited 与在线 media() 两条路径都分型（内容区视频走 media()）；
 *  - 前端 classifyTgReason 把三类 token 映射到专属 reason（不是 Unknown / Network）；
 *  - 内容区缩略图失败有**专门的加载失败占位图**，且带可见「已删除/不可取」徽标（不是静默留白）；
 *  - 只读派生、绝不物理删本地行（monitor 增量同步只看最新 100 条，删除会误伤历史）。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1199_tg_unavailable.cjs
 *   node tauri-shell/verify/verify_bug1199_tg_unavailable.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  login: 'download-engine/crates/orig-media/src/login.rs',
  routes: 'download-engine/crates/orig-media/src/routes.rs',
  grammers: 'download-engine/crates/orig-tg/src/grammers.rs',
  monitor: 'download-engine/crates/orig-media/src/monitor.rs',
  reason: 'tauri-shell/src/lib/tgReason.ts',
  card: 'tauri-shell/src/components/tg/TgCard.tsx',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
}

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return out
}

/** 取 download_limited 函数体（到 media filename match 结束），用于分支级判据。 */
function fnBody(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker)
  if (a < 0) return ''
  const b = src.indexOf(endMarker, a)
  return b < 0 ? src.slice(a) : src.slice(a, b)
}

const CHECKS = [
  {
    id: 'C1',
    name: 'ClientError 三型各自带机器 token（可分类），且不再只是 MediaNotFound',
    test: (f) => {
      const s = f[REL.login]
      return /TgPeerUnavailable/.test(s)
        && /tg_peer_unavailable: chat not in subscribed dialogs/.test(s)
        && /TgMessageUnavailable/.test(s)
        && /tg_message_unavailable: message deleted or out of history/.test(s)
        && /TgNonMedia/.test(s)
        && /tg_non_media: message has no downloadable media/.test(s)
    },
  },
  {
    id: 'C2',
    name: 'download_limited 四条分支分型（peer / 消息 / 媒体 / 类型），零 MediaNotFound',
    test: (f) => {
      const body = fnBody(f[REL.grammers], 'async fn download_limited(', 'let dir = PathBuf::from(dir)')
      if (!body) return false
      return /map_err\(\|_\| ClientError::TgPeerUnavailable\)/.test(body)
        && /ok_or\(ClientError::TgMessageUnavailable\)/.test(body)
        && (body.match(/ClientError::TgNonMedia/g) || []).length >= 2
        && !/ClientError::MediaNotFound/.test(body)
    },
  },
  {
    id: 'C3',
    name: '在线 media() 路径同样分型（内容区视频加载失败同源）',
    test: (f) => {
      const body = fnBody(f[REL.grammers], 'async fn media(', 'self.media_meta.insert(')
      if (!body) return false
      return /map_err\(\|_\| ClientError::TgPeerUnavailable\)/.test(body)
        && /ok_or\(ClientError::TgMessageUnavailable\)/.test(body)
        && /ClientError::TgNonMedia/.test(body)
        && !/ClientError::MediaNotFound/.test(body)
    },
  },
  {
    id: 'C4',
    name: 'ApiError From<ClientError> 三型走 404 但保留 typed 串（不吞成笼统错误）',
    test: (f) => {
      const s = f[REL.routes]
      const block = fnBody(s, 'impl From<ClientError> for ApiError', 'impl IntoResponse for ApiError')
      return /ClientError::TgPeerUnavailable\s*\|/.test(block)
        && /ClientError::TgMessageUnavailable/.test(block)
        && /ClientError::TgNonMedia\s*=>/.test(block)
        && /StatusCode::NOT_FOUND, e\.to_string\(\)/.test(block)
    },
  },
  {
    id: 'C5',
    name: '前端 classifyTgReason 三 token 先于网络/兜底分类',
    test: (f) => {
      const s = f[REL.reason]
      const peer = s.indexOf('tg_peer_unavailable')
      const message = s.indexOf('tg_message_unavailable')
      const nonMedia = s.indexOf('tg_non_media')
      const networkRe = s.indexOf('/mtproto|connect|network')
      return peer > 0 && message > 0 && nonMedia > 0
        && networkRe > 0
        && peer < networkRe && message < networkRe && nonMedia < networkRe
        && /return 'tg\.reasonPeerUnavailable'/.test(s)
        && /return 'tg\.reasonMessageUnavailable'/.test(s)
        && /return 'tg\.reasonNonMedia'/.test(s)
    },
  },
  {
    id: 'C6',
    name: '三类 reason 有短标签，汇总摘要不会退化成 Unknown',
    test: (f) => {
      const s = f[REL.reason]
      return /'tg\.reasonPeerUnavailable': 'download\.ingest\.failPeerUnavailable'/.test(s)
        && /'tg\.reasonMessageUnavailable': 'download\.ingest\.failMessageUnavailable'/.test(s)
        && /'tg\.reasonNonMedia': 'download\.ingest\.failNonMedia'/.test(s)
    },
  },
  {
    id: 'C7',
    name: '内容区缩略图有专门加载失败占位图（onError → 占位，非静默空白）',
    test: (f) => {
      const s = f[REL.card]
      return /data-testid="tg-thumb-load-failed"/.test(s)
        && /onError=\{\(\) => setFailed\(true\)\}/.test(s)
        && /<ImageOff/.test(s)
        && /useState\(false\)/.test(s)
    },
  },
  {
    id: 'C8',
    name: '失败占位带可见「已删除/不可取」徽标（非只 hover title）',
    test: (f) => {
      const s = f[REL.card]
      return /data-testid="tg-thumb-gone-badge"/.test(s)
        && /t\('tg\.thumbGone'\)/.test(s)
        && /data-reason="tg-unavailable"/.test(s)
    },
  },
  {
    id: 'C9',
    name: '双语 i18n 齐备（reason 详解 + 短标签 + 徽标，缺一不可）',
    test: (f) => {
      const keys = [
        'tg.reasonPeerUnavailable', 'tg.reasonMessageUnavailable', 'tg.reasonNonMedia',
        'download.ingest.failPeerUnavailable', 'download.ingest.failMessageUnavailable',
        'download.ingest.failNonMedia', 'tg.thumbGone',
      ]
      const zh = JSON.parse(f[REL.zh])
      const en = JSON.parse(f[REL.en])
      return keys.every((k) => typeof zh[k] === 'string' && zh[k].length > 0
        && typeof en[k] === 'string' && en[k].length > 0)
    },
  },
  {
    id: 'C10',
    name: '安全不变量：monitor 增量同步只 upsert，不物理删除本地消息行',
    test: (f) => {
      const s = f[REL.monitor]
      const body = fnBody(s, 'async fn run_sync_pass(', 'Ok(total)')
      // 出现 DELETE 即视为物理清理（本 BUG 明确改为「标识」而非「删除」）。
      return !!body && !/DELETE\s+FROM\s+media_message/i.test(body)
        && /upsert_message\(/.test(body)
    },
  },
]

/** 反向证伪：每条变异必须让指定判据变红，否则说明判据是「恒绿」假断言。 */
const MUTATIONS = [
  {
    name: 'M1 把 download_limited 的 peer 分支压回 MediaNotFound',
    rel: REL.grammers,
    from: '            .map_err(|_| ClientError::TgPeerUnavailable)?;\n\n        let found = self',
    to: '            .map_err(|_| ClientError::MediaNotFound)?;\n\n        let found = self',
    mustRed: ['C2'],
  },
  {
    name: 'M2a 把 download_limited 消息缺失分支压回 MediaNotFound',
    rel: REL.grammers,
    from: 'let message = found.ok_or(ClientError::TgMessageUnavailable)?;\n\n        let media = message.media()',
    to: 'let message = found.ok_or(ClientError::MediaNotFound)?;\n\n        let media = message.media()',
    mustRed: ['C2'],
  },
  {
    name: 'M2b 把在线 media() 消息缺失分支压回 MediaNotFound',
    rel: REL.grammers,
    from: 'let message = found.ok_or(ClientError::TgMessageUnavailable)?;\n\n                let media = message.media()',
    to: 'let message = found.ok_or(ClientError::MediaNotFound)?;\n\n                let media = message.media()',
    mustRed: ['C3'],
  },
  {
    name: 'M3 前端把三 token 分类删掉（退回 Unknown）',
    rel: REL.reason,
    from: "  if (/tg_peer_unavailable/i.test(raw)) return 'tg.reasonPeerUnavailable'\n  if (/tg_message_unavailable/i.test(raw)) return 'tg.reasonMessageUnavailable'\n  if (/tg_non_media/i.test(raw)) return 'tg.reasonNonMedia'\n",
    to: '',
    mustRed: ['C5'],
  },
  {
    name: 'M4 缩略图失败改回静默（去掉 onError 熔断）',
    rel: REL.card,
    from: '      onError={() => setFailed(true)}\n',
    to: '',
    mustRed: ['C7'],
  },
  {
    name: 'M5 去掉可见徽标（退回只 hover title）',
    rel: REL.card,
    from: "          {t('tg.thumbGone')}\n",
    to: '',
    mustRed: ['C8'],
  },
  {
    name: 'M6 破坏 monitor 安全不变量：加一条物理删除',
    rel: REL.monitor,
    from: 'async fn run_sync_pass(state: &Arc<AppState>) -> Result<u64, String> {\n    let channels = state.store.list_channels().await.map_err(|e| e.to_string())?;',
    to: 'async fn run_sync_pass(state: &Arc<AppState>) -> Result<u64, String> {\n    state.store.exec("DELETE FROM media_message").await.ok();\n    let channels = state.store.list_channels().await.map_err(|e| e.to_string())?;',
    mustRed: ['C10'],
  },
]

function main() {
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : loadFiles()

  if (!teeth) {
    const failed = []
    for (const c of CHECKS) {
      let ok = false
      try { ok = !!c.test(files) } catch (_) { ok = false }
      if (!ok) failed.push(c.id)
    }
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    if (failed.length) { console.log('verify_bug1199_tg_unavailable: FAIL'); process.exit(1) }
    console.log('verify_bug1199_tg_unavailable: OK')
    return
  }
  let bad = 0
  for (const m of MUTATIONS) {
    if (!files[m.rel].includes(m.from)) {
      console.log(`FAIL ${m.name} — 变异锚点不存在（teeth 假绿）`)
      bad++
      continue
    }
    const mutated = { ...files, [m.rel]: files[m.rel].replace(m.from, m.to) }
    const failed = []
    for (const c of CHECKS) {
      let ok = false
      try { ok = !!c.test(mutated) } catch (_) { ok = false }
      if (!ok) failed.push(c.id)
    }
    const caught = m.mustRed.every((id) => failed.includes(id))
    console.log(`${caught ? 'ok  ' : 'FAIL'} ${m.name} → 命中 ${failed.join(',') || '无'}`)
    if (!caught) bad++
  }
  console.log(`verify_bug1199_tg_unavailable --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1199_tg_unavailable --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1199_tg_unavailable --teeth: OK')
}

main()
