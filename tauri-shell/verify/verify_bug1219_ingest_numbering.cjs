'use strict'
/**
 * BUG-1219 判据：缓存入库编号从「双真源」收敛为单一真源。
 *
 * S1–S4：标题原文/展示标题分流，组预览与弹窗预览同源。
 * S5–S8：生效模式唯一（用户选择 > 推荐），标签不谎称自动，季号未就绪不放行。
 * --teeth：把旧形态装回内存副本，对应判据必须 FAIL + exit 1。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const F = {
  panel: path.join(ROOT, 'tauri-shell/src/components/TgPanel.tsx'),
  filter: path.join(ROOT, 'tauri-shell/src/components/TgFilterPanel.tsx'),
}
const raw = Object.fromEntries(Object.entries(F).map(([k, v]) => [k, fs.readFileSync(v, 'utf8')]))

const checks = [
  {
    id: 'S1',
    name: '组描述带原始 hintSource，展示 title 不再充当推断输入',
    ok: () => /hintSource:\s*string/.test(raw.filter)
      && /hintSource:\s*\(videoMembers\[i\]\?\.caption \|\| videoMembers\[i\]\?\.fileName/.test(raw.filter),
  },
  {
    id: 'S2',
    name: '弹窗 items 把 hintSource 一路带到 episodeHintSource',
    ok: () => /caption:\s*v\.title,[\s\S]{0,220}episodeHintSource:\s*v\.hintSource/.test(raw.panel),
  },
  {
    id: 'S3',
    name: '弹窗集号解析只读 episodeHintSourceOf，不再读清理后的 caption',
    ok: () => /export function episodeHintSourceOf[\s\S]{0,300}it\.episodeHintSource \?\? it\.caption \?\? it\.filePath/.test(raw.panel)
      && (raw.panel.match(/parseEpisodeRange\(episodeHintSourceOf\(it\), episodeRules\)/g) || []).length === 2
      && !/parseEpisodeRange\(it\.caption \|\| it\.filePath/.test(raw.panel),
  },
  {
    id: 'S4',
    name: 'FeedItem 明确 episodeHintSource 的单一真源职责',
    ok: () => /episodeHintSource\?: string/.test(raw.panel)
      && /集号推断的唯一原文来源/.test(raw.panel),
  },
  {
    id: 'S5',
    name: '生效模式唯一：effNumbering 直接取 numberingMode，无隐藏切换',
    ok: () => /const effNumbering = numberingMode/.test(raw.panel)
      && !/numberingExpanded \? numberingMode : inferredNumbering/.test(raw.panel),
  },
  {
    id: 'S6',
    name: '自动推断只做推荐：未手改才同步，手改后不再覆盖',
    ok: () => /if \(!modeTouched\) setNumberingMode\(inferredNumbering\)/.test(raw.panel)
      && /setNumberingMode\(mode\)[\s\S]{0,120}setModeTouched\(true\)/.test(raw.panel),
  },
  {
    id: 'S7',
    name: '模式标签区分推荐/已选，需确认给出可执行下一步',
    ok: () => /modeTouched[\s\S]{0,180}（已选）/.test(raw.panel)
      && /（推荐）/.test(raw.panel)
      && /需确认：可直接提交或改选/.test(raw.panel),
  },
  {
    id: 'S8',
    name: '目标季集号未就绪时禁止提交（不拿 0 静默推断）',
    ok: () => /seasonRows == null && !seasonRowsErr/.test(raw.panel)
      && /disabled=\{busy \|\| \(chosen != null && seasonRows == null && !seasonRowsErr\)\}/.test(raw.panel),
  },
]

const teeth = [
  {
    id: 'T-S1', target: 'S1', mutate: (c) => ({
      ...c,
      filter: c.filter.replace(/hintSource:\s*\(videoMembers\[i\]\?\.caption \|\| videoMembers\[i\]\?\.fileName \|\| ''\)\.split\(\/\\r\?\\n\/\)\[0\],/, ''),
    }),
  },
  {
    id: 'T-S2', target: 'S2', mutate: (c) => ({
      ...c,
      panel: c.panel.replace(/episodeHintSource:\s*v\.hintSource,/, ''),
    }),
  },
  {
    id: 'T-S3', target: 'S3', mutate: (c) => ({
      ...c,
      panel: c.panel.replace(/parseEpisodeRange\(episodeHintSourceOf\(it\), episodeRules\)/g, 'parseEpisodeRange(it.caption || it.filePath, episodeRules)'),
    }),
  },
  {
    id: 'T-S5', target: 'S5', mutate: (c) => ({
      ...c,
      panel: c.panel.replace('const effNumbering = numberingMode', 'const effNumbering = numberingExpanded ? numberingMode : inferredNumbering'),
    }),
  },
  {
    id: 'T-S6', target: 'S6', mutate: (c) => ({
      ...c,
      panel: c.panel.replace('if (!modeTouched) setNumberingMode(inferredNumbering)', ''),
    }),
  },
  {
    id: 'T-S7', target: 'S7', mutate: (c) => ({
      ...c,
      panel: c.panel.replace('（推荐）', '（自动推断）').replace('需确认：可直接提交或改选', '需确认'),
    }),
  },
  {
    id: 'T-S8', target: 'S8', mutate: (c) => ({
      ...c,
      panel: c.panel.replace('disabled={busy || (chosen != null && seasonRows == null && !seasonRowsErr)}', 'disabled={busy}'),
    }),
  },
]

function run() {
  return checks.map((c) => {
    let ok = false
    try { ok = c.ok() } catch { ok = false }
    return { id: c.id, name: c.name, ok }
  })
}

if (!process.argv.includes('--teeth')) {
  const results = run()
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}`)
  const failed = results.filter((r) => !r.ok)
  console.log(`verify_bug1219_ingest_numbering: ${results.length - failed.length}/${results.length}`)
  process.exit(failed.length ? 1 : 0)
}

let all = true
for (const t of teeth) {
  const backup = { ...raw }
  let ok = false
  try {
    Object.assign(raw, t.mutate({ ...raw }))
    const check = checks.find((c) => c.id === t.target)
    ok = !check.ok()
  } catch { ok = true }
  Object.assign(raw, backup)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${t.id} -> ${t.target} must fail`)
  if (!ok) all = false
}
console.log(`verify_bug1219_ingest_numbering teeth: ${all ? 'all teeth pass' : 'toothless'}`)
process.exit(all ? 0 : 1)
