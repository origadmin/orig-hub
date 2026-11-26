#!/usr/bin/env node
/**
 * BUG-1082 / BUG-1083 来源区：纯手动切主（D1=C，2026-11-25 用户撤销系统推荐）
 * + 同 hash 折叠（静态契约 + 反向证伪）。
 *
 * 沙箱跑不起 WebView2 GUI，这里守代码级不变量：无系统判优/推荐、只在用户点备用源时切换、
 * 分组默认收起、子项 testid 不变、零后端自动选主。GUI 终验交用户双击 bin。
 *
 * 用法：
 *   node tauri-shell/verify/verify_bug1082_1083_sources.cjs
 *   node tauri-shell/verify/verify_bug1082_1083_sources.cjs --teeth
 */
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..', '..')
const REL = {
  sd: 'tauri-shell/src/components/media/SeriesDetail.tsx',
  ms: 'tauri-shell/src/lib/mediaSources.ts',
  zh: 'tauri-shell/src/i18n/locales/zh-CN.json',
  en: 'tauri-shell/src/i18n/locales/en-US.json',
  ui: 'docs/standards/ui-entries.md',
  doc: 'docs/design/specs/feature-media-sources.md',
  rs: 'download-engine/crates/orig-media/src/media.rs',
  schema: 'download-engine/crates/orig-media/src/schema.rs',
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function code(rel, files) {
  return files[rel]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n')
}

function loadFiles() {
  const out = {}
  for (const rel of Object.values(REL)) out[rel] = read(rel)
  return out
}

const NEW_TIDS = [
  'episode-source-recommend',
  'episode-source-recommend-flag',
  'episode-source-group',
  'episode-sources-expand-all',
  'episode-source-group-toggle',
  'episode-source-group-items',
  'episode-source-group-quick',
  'episode-source-group-quick-source',
  'episode-source-group-quick-jump-tg',
  'episode-source-group-quick-view',
]

const I18N_KEYS = [
  'media.source.recommend',
  'media.source.recommendFlag',
  'media.source.recommendHint',
  'media.source.groupCount',
  'media.source.groupExpand',
  'media.source.groupCollapse',
]

const CHECKS = [
  {
    id: 'C1',
    name: '推荐规则唯一真源：短边分辨率 > 码率 > 字节，严格优于才返回 itemId',
    test: (f) => {
      const s = code(REL.ms, f)
      const at = s.indexOf('export function recommendPrimaryItemId')
      if (at < 0) return false
      const body = s.slice(at, at + 1800)
      const edge = body.indexOf('sourceShortEdge(s)')
      const bitrate = body.indexOf('s.bitrateKbps && s.bitrateKbps > 0')
      const size = body.indexOf('s.size && s.size > 0 ? s.size : 0,\n  ]')
      if (!(edge >= 0 && bitrate > edge && size > bitrate)) return false
      return /if \(s\.itemId === currentItemId\) continue/.test(body)
        && /return best \? best\.itemId : null/.test(body)
    },
  },
  {
    id: 'C2',
    name: 'D1=C：无系统判优/推荐，无自动切换；唯一写入口是用户点备用源「切为主版本」',
    test: (f) => {
      const s = code(REL.sd, f)
      if (/data-testid="episode-source-recommend"/.test(s)) return false
      if (/data-testid="episode-source-recommend-flag"/.test(s)) return false
      if (/recommendPrimaryItemId\s*\(/.test(s)) return false
      if (!/onClick=\{\(\) => switchSource\(cur, s\.itemId\)\}/.test(s)) return false
      if (/useEffect\(\(\) => \{[\s\S]{0,600}?switchSource\(/.test(s)) return false
      return true
    },
  },
  {
    id: 'C3',
    name: 'BUG-1110 复报：来源只有一层展开 —— 每组组头是开关，批量入口只操作组集合',
    test: (f) => {
      const s = code(REL.sd, f)
      return /const \[expandedSourceGroups, setExpandedSourceGroups\] = useState<Set<string>>\(new Set\(\)\)/.test(s)
        && /const allSourceGroupsOpen =\s*\n?\s*sourceGroups\.length > 0 && sourceGroups\.every/.test(s)
        && /const toggleAllSourceGroups = \(\) =>/.test(s)
        && /const toggleSourceGroup = \(key: string\) =>/.test(s)
        && /data-testid="episode-sources-expand-all"/.test(s)
        && /data-testid="episode-source-group-toggle"/.test(s)
        && /const open = expandedSourceGroups\.has\(g\.key\)/.test(s)
        // 双重展开的旧 state 必须彻底消失
        && !/altSourceOpen|openSourceGroups|const open = sourcesOpen/.test(s)
        && /if \(next\) expandAllSourceGroups\(\)/.test(s)
    },
  },
  {
    id: 'C4',
    name: '子项 testid 逐字不变（切主 / 摘除 / 移动 / 动作行 / 画质）',
    test: (f) => {
      const s = code(REL.sd, f)
      return ['episode-source-switch', 'episode-source-detach', 'episode-source-move',
        'episode-source-alt-actions'].every((id) =>
        new RegExp('data-testid="' + id + '"').test(s))
        && s.includes('altSourceTestId(SRC_TID.quality)')
    },
  },
  {
    id: 'C10',
    name: 'R1 用户「内容重复显示」：指纹只在组头渲染一次，组内行不重复',
    test: (f) => {
      const s = code(REL.sd, f)
      const groupHead = /const groupLabel = fingerprintText\(/.test(s)
        && /\{groupLabel\}/.test(s)
      const groupItems = s.slice(s.indexOf('{g.items.map('))
      const noAltFingerprint = !/altSourceTestId\(SRC_TID\.fingerprint\)/.test(groupItems)
      return groupHead && noAltFingerprint
    },
  },
  {
    id: 'C5',
    name: '十个新增入口已登记 ui-entries.md（含组级展开开关）',
    test: (f) => NEW_TIDS.every((id) =>
      new RegExp('^\\| `' + id + '` \\|[^|]+\\|[^|]+\\|', 'm').test(f[REL.ui])),
  },
  {
    id: 'C6',
    name: '六个 i18n 键双语齐备且 {n} 占位符一致',
    test: (f) => {
      for (const rel of [REL.zh, REL.en]) {
        for (const k of I18N_KEYS) {
          if (!new RegExp('"' + k.replace(/\./g, '\\.') + '"\\s*:\\s*".+"').test(f[rel])) return false
        }
      }
      return /"media\.source\.groupCount": "\{n\}/.test(f[REL.zh])
        && /"media\.source\.groupCount": "\{n\}/.test(f[REL.en])
    },
  },
  {
    id: 'C7',
    name: '零后端自动选主：不新增 primary_locked 锁定列',
    test: (f) => !/primary_locked/.test(f[REL.rs]) && !/primary_locked/.test(f[REL.schema]),
  },
  {
    id: 'C9',
    name: '复报修正：组头常驻每条来源的跳转 TG / 查看，折叠态不丢功能',
    test: (f) => {
      const s = code(REL.sd, f)
      const at = s.indexOf('data-testid="episode-source-group-quick"')
      if (at < 0) return false
      // 判据窗口需覆盖整个 quick 块（实测约 3201 字符）；旧值 2400 过窄，
      // 会漏掉块尾的 quick-view 跳转入口造成假红（基线亦红，非真回归）。
      const body = s.slice(at, at + 3400)
      return /data-testid="episode-source-group-quick-source"/.test(body)
        && /data-item-id=\{s\.itemId\}/.test(body)
        && /data-testid="episode-source-group-quick-jump-tg"/.test(body)
        && /data-testid="episode-source-group-quick-view"/.test(body)
        && /props\.onViewInTg\?\.\(qTgAt\)/.test(body)
    },
  },
  {
    id: 'C8',
    name: '规格档存在且写明 D1=C / D2=A′ 与 M1/M2/M3 台账',
    test: (f) => {
      const s = f[REL.doc]
      return /\*\*D1=C/.test(s) && /D2=A′/.test(s)
        && /## 讨论节点台账/.test(s) && /\|\s*`M1`\s*\|/.test(s) && /\|\s*`M2`\s*\|/.test(s)
        && /\|\s*`M3`\s*\|/.test(s)
    },
  },
]

function runChecks(files) {
  const failed = []
  for (const c of CHECKS) {
    let ok = false
    try { ok = !!c.test(files) } catch (_) { ok = false }
    if (!ok) failed.push(c.id)
  }
  return failed
}

/** 每组必须真的替换到生产源码锚点，否则 teeth 是假绿。 */
const MUTATIONS = [
  {
    name: 'M1 装回用户否定的系统推荐按钮',
    rel: REL.sd,
    from: '                    {/* D1=C：系统不判优、不推荐；切主唯一入口 = 备用源行「切为主版本」手动点击。 */}',
    to: '                    <button data-testid="episode-source-recommend" onClick={() => switchSource(cur, s.itemId)}>推荐切主</button>',
    mustRed: ['C2'],
  },
  {
    name: 'M2 把手动推荐改成自动切换 effect',
    rel: REL.sd,
    from: '  const expandAllSourceGroups = () => {\n    setExpandedSourceGroups(new Set(sourceGroups.map((g) => g.key)))\n  }',
    to: '  useEffect(() => {\n    if (recommendedSourceItemId !== null) switchSource(cur, recommendedSourceItemId)\n  }, [recommendedSourceItemId])\n  const expandAllSourceGroups = () => {\n    setExpandedSourceGroups(new Set(sourceGroups.map((g) => g.key)))\n  }',
    mustRed: ['C2'],
  },
  {
    name: 'M3 恢复逐条 state（双重展开回归）',
    rel: REL.sd,
    from: 'const [expandedSourceGroups, setExpandedSourceGroups] = useState<Set<string>>(new Set())',
    to: 'const [expandedSourceGroups, setExpandedSourceGroups] = useState<Set<string>>(new Set())\n  const [altSourceOpen, setAltSourceOpen] = useState<Record<number, boolean>>({})',
    mustRed: ['C3'],
  },
  {
    name: 'M4 批量入口恒真（组集合判据失效）',
    rel: REL.sd,
    from: 'const allSourceGroupsOpen =\n    sourceGroups.length > 0 && sourceGroups.every((g) => expandedSourceGroups.has(g.key))',
    to: 'const allSourceGroupsOpen = true',
    mustRed: ['C3'],
  },
  {
    name: 'M5 组内恢复逐条二次展开',
    rel: REL.sd,
    from: 'const open = expandedSourceGroups.has(g.key)',
    to: 'const open = altSourceOpen[s.itemId] === true',
    mustRed: ['C3'],
  },
  {
    name: 'M6 子项切主 testid 改名',
    rel: REL.sd,
    from: 'data-testid="episode-source-switch"',
    to: 'data-testid="episode-source-switch-old"',
    mustRed: ['C4'],
  },
  {
    name: 'M12 组内行恢复重复指纹渲染',
    rel: REL.sd,
    from: '                                    {/* R1（用户 2026-11-25「内容重复显示」）：组头已渲染该组指纹，',
    to: '                                    <span data-testid={altSourceTestId(SRC_TID.fingerprint)}>{fingerprintText(s, t)}</span>\n                                    {/* R1（用户 2026-11-25「内容重复显示」）：组头已渲染该组指纹，',
    mustRed: ['C10'],
  },
  {
    name: 'M7 推荐排序把字节放到分辨率前面',
    rel: REL.ms,
    from: '    sourceShortEdge(s),\n    s.bitrateKbps && s.bitrateKbps > 0 ? s.bitrateKbps : 0,\n    s.size && s.size > 0 ? s.size : 0,\n  ]',
    to: '    s.size && s.size > 0 ? s.size : 0,\n    s.bitrateKbps && s.bitrateKbps > 0 ? s.bitrateKbps : 0,\n    sourceShortEdge(s),\n  ]',
    mustRed: ['C1'],
  },
  {
    name: 'M8 后端新增锁定列（违反零后端改动）',
    rel: REL.schema,
    from: 'episode_part INTEGER NOT NULL DEFAULT 0',
    to: 'episode_part INTEGER NOT NULL DEFAULT 0,\n  primary_locked INTEGER NOT NULL DEFAULT 0',
    mustRed: ['C7'],
  },
  {
    name: 'M9 删除组头常驻的每条来源入口（复报回归：两来源功能被折叠吞掉）',
    rel: REL.sd,
    from: 'data-testid="episode-source-group-quick"',
    to: 'data-testid="episode-source-group-quick-old"',
    mustRed: ['C9'],
  },
  {
    name: 'M10 组头去掉浏览器查看入口',
    rel: REL.sd,
    from: 'data-testid="episode-source-group-quick-view"',
    to: 'data-testid="episode-source-group-quick-view-old"',
    mustRed: ['C9'],
  },
  {
    name: 'M11 删除每组自己的组级展开开关',
    rel: REL.sd,
    from: 'data-testid="episode-source-group-toggle"',
    to: 'data-testid="episode-source-group-toggle-old"',
    mustRed: ['C3'],
  },
]

function main() {
  const fromStdin = process.argv.includes('--from-stdin')
  const teeth = !fromStdin && process.argv.includes('--teeth')
  const files = fromStdin ? JSON.parse(fs.readFileSync(0, 'utf8')) : loadFiles()

  if (!teeth) {
    const failed = runChecks(files)
    CHECKS.forEach((c) => console.log(`${failed.includes(c.id) ? 'FAIL' : 'ok  '} ${c.id} ${c.name}`))
    console.log(`verify_bug1082_1083_sources: ${CHECKS.length - failed.length}/${CHECKS.length}`)
    if (failed.length) { console.log('verify_bug1082_1083_sources: FAIL'); process.exit(1) }
    console.log('verify_bug1082_1083_sources: OK')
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
    const failed = runChecks(mutated)
    const missed = m.mustRed.filter((id) => !failed.includes(id))
    if (missed.length) {
      console.log(`FAIL ${m.name} — 期望判红 ${m.mustRed.join(',')}，实际未红 ${missed.join(',')}`)
      bad++
      continue
    }
    const proc = spawnSync(process.execPath, [__filename, '--from-stdin'], {
      cwd: ROOT,
      input: JSON.stringify(mutated),
      encoding: 'utf8',
    })
    const hasFail = /verify_bug1082_1083_sources: FAIL/.test(proc.stdout || '')
    if (proc.status !== 1 || !hasFail) {
      console.log(`FAIL ${m.name} — 子进程 status=${proc.status} / FAIL 文案=${hasFail}`)
      bad++
    } else {
      console.log(`ok   ${m.name} → 判红 [${failed.join(', ')}]；真实子进程 FAIL + exit ${proc.status}`)
    }
  }
  console.log(`verify_bug1082_1083_sources --teeth: ${MUTATIONS.length - bad}/${MUTATIONS.length} 组变异被抓到`)
  if (bad) { console.log('verify_bug1082_1083_sources --teeth: FAIL'); process.exit(1) }
  console.log('verify_bug1082_1083_sources --teeth: OK')
}

main()
