/**
 * verify_tg_card_contract.cjs —— BUG-1003 卡片契约门禁（结构性，无需运行栈）
 *
 * 目的：把「TG 四类卡片外观一致」从口头规约变成可断言事实。
 * 2026-11-15 终局重构后，唯一模板落在 `tg/TgMediaCard.tsx`：入库面 `TgHitUnit`
 * 与链接卡 `LinkEmbeds` 都只是它的委托方，不再各自持有 JSX。
 *
 * 因此本门禁断言：
 *   - shell/缩略图/meta/标签原语只在模板文件出现，委托方不得再手写；
 *   - 两面（TgHitUnit / LinkEmbeds）都必须渲染 `TgCardRow` **和** `TgCardDetail`
 *     （展开能力是模板固有属性，不是某一面独有）；
 *   - 任一处重新手写 `p-2` / `bg-surface-2/60` 等「差不多」值，本门禁必红。
 *
 * 运行：node verify_tg_card_contract.cjs [--teeth]
 */
'use strict'
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '..', 'src', 'components')
const FILES = {
  tgCard: path.join(SRC, 'tg', 'TgCard.tsx'),
  tgMediaCard: path.join(SRC, 'tg', 'TgMediaCard.tsx'),
  tgHitUnit: path.join(SRC, 'tg', 'TgHitUnit.tsx'),
  tgPanel: path.join(SRC, 'TgPanel.tsx'),
}

// 漂移类：允许 token 定义出现在 TgCard，卡片实现/模板/委托方里不得再手写。
const BANNED = [
  { id: 'bg-surface/40', re: /(?<!hover:)bg-surface\/40/ },
  { id: 'bg-surface-2/60', re: /(?<!hover:)(?<!bg-surface-2\/70)bg-surface-2\/60/ },
  { id: 'p-2(all-side)', re: /\bp-2\b(?![\d.])/ },
]

// TgPanel 里除 LinkEmbeds 外还有筛选编辑弹窗 / 回灌信息条 / 定位卡等非卡片表面，
// 它们有各自的有意样式。BANNED 与 link 域必需项只取 LinkEmbeds 函数体。
function linkEmbedsRegion(tgPanelTxt) {
  const start = tgPanelTxt.indexOf('const LinkEmbeds = memo(function LinkEmbeds')
  if (start < 0) return ''
  const end = tgPanelTxt.indexOf('\nconst ', start + 10)
  return end > start ? tgPanelTxt.slice(start, end) : tgPanelTxt.slice(start)
}

const REQUIRED = [
  { id: 'TgCard.tokens', file: 'tgCard', re: /export const TG_CARD_RADIUS[\s\S]*export const TG_CARD_PADDING[\s\S]*export function tgCardShell[\s\S]*export const TG_META_LINE_CLASS[\s\S]*export function TgMetaLine/ },
  { id: 'TgMediaCard.shell', file: 'tgMediaCard', re: /tgCardShell\(\{\s*tone\s*\}/ },
  { id: 'TgMediaCard.metaLine', file: 'tgMediaCard', re: /<TgMetaLine/ },
  { id: 'TgMediaCard.thumb', file: 'tgMediaCard', re: /<TgThumb/ },
  { id: 'TgMediaCard.tagChips', file: 'tgMediaCard', re: /<TgTagChips/ },
  { id: 'TgHitUnit.delegatesRow', file: 'tgHitUnit', re: /<TgCardRow/ },
  { id: 'TgHitUnit.delegatesDetail', file: 'tgHitUnit', re: /<TgCardDetail/ },
  { id: 'LinkEmbeds.delegatesRow', file: 'tgPanel', link: true, re: /<TgCardRow/ },
  { id: 'LinkEmbeds.delegatesDetail', file: 'tgPanel', link: true, re: /<TgCardDetail/ },
  /* 第五次裁定：频道流两个气泡也必须委托唯一模板，不再有第二套气泡外壳。 */
  { id: 'MessageBubble.delegatesRow', file: 'tgPanel', re: /const MessageBubble[\s\S]*?<TgCardRow/ },
  { id: 'AlbumBubble.delegatesRow', file: 'tgPanel', re: /const AlbumBubble[\s\S]*?<TgCardRow/ },
  { id: 'FeedViewAdapter', file: 'tgPanel', re: /from '\.\/tg\/TgCardViewAdapter'/ },
]

function textFor(file, override) {
  const txt = override != null ? override : fs.readFileSync(FILES[file], 'utf8')
  return txt
}

function regionFor(r, override) {
  const txt = textFor(r.file, override)
  return r.link ? linkEmbedsRegion(txt) : txt
}

function runChecks(overrides) {
  const results = []
  for (const r of REQUIRED) {
    const ok = r.re.test(regionFor(r, overrides && overrides[r.file]))
    results.push({ name: `R:${r.id}`, pass: ok, detail: ok ? 'found' : `missing in ${r.file}` })
  }
  // 禁用项：模板文件与两个委托方都扫；TgPanel 只扫 LinkEmbeds 函数体。
  for (const f of ['tgMediaCard', 'tgHitUnit', 'tgPanel']) {
    const txt = overrides && overrides[f] != null ? overrides[f] : fs.readFileSync(FILES[f], 'utf8')
    const region = f === 'tgPanel' ? linkEmbedsRegion(txt) : txt
    for (const b of BANNED) {
      const hit = b.re.test(region)
      results.push({ name: `B:${b.id}@${f}`, pass: !hit, detail: hit ? 'DRIFT found' : 'clean' })
    }
  }
  return results
}

function print(results) {
  let fail = 0
  for (const r of results) {
    if (!r.pass) fail++
    console.log(`[${r.pass ? 'PASS' : 'FAIL'}] ${r.name}${r.pass ? '' : ' :: ' + r.detail}`)
  }
  console.log(`\n${results.length - fail}/${results.length} checks passed.`)
  return fail
}

/**
 * 反向变异自证：注入违规 / 删除必需调用，断言门禁必红。
 * 每个 case 自带「抓到了吗」判据，不依赖文件名推导（旧版这里恒绿，已修）。
 */
function teeth() {
  const cases = [
    {
      label: 'T1 reintroduce p-2 in template',
      file: 'tgMediaCard',
      inject: (t) => t.replace('tgCardShell({ tone })', "cn(tgCardShell({ tone }), 'p-2')"),
      caught: (res) => res.some((r) => r.name === 'B:p-2(all-side)@tgMediaCard' && !r.pass),
    },
    {
      label: 'T2 hand-write nested bg in template',
      file: 'tgMediaCard',
      inject: (t) => t.replace('tgCardShell({ tone })', "'border bg-surface-2/60 p-2.5'"),
      caught: (res) => res.some((r) => r.name === 'B:bg-surface-2/60@tgMediaCard' && !r.pass),
    },
    {
      label: 'T3 drop row delegation in TgHitUnit',
      file: 'tgHitUnit',
      inject: (t) => t.replace('<TgCardRow', '<div'),
      caught: (res) => res.some((r) => r.name === 'R:TgHitUnit.delegatesRow' && !r.pass),
    },
    {
      label: 'T4 drop expandable detail in LinkEmbeds',
      file: 'tgPanel',
      inject: (t) => t.replace('<TgCardDetail', '<span'),
      caught: (res) => res.some((r) => r.name === 'R:LinkEmbeds.delegatesDetail' && !r.pass),
    },
    {
      label: 'T5 drop C-face model adapter import',
      file: 'tgPanel',
      inject: (t) => t.replace("import { feedItemToCardView, feedAlbumToCardView } from './tg/TgCardViewAdapter'", ''),
      caught: (res) => res.some((r) => r.name === 'R:FeedViewAdapter' && !r.pass),
    },
  ]
  let fail = 0
  for (const c of cases) {
    const original = fs.readFileSync(FILES[c.file], 'utf8')
    const mutated = c.inject(original)
    if (mutated === original) {
      console.log(`[FAIL] teeth:${c.label} :: injection did not apply (stale case)`)
      fail++
      continue
    }
    const res = runChecks({ [c.file]: mutated })
    const ok = c.caught(res)
    if (!ok) fail++
    console.log(`[${ok ? 'PASS' : 'FAIL'}] teeth:${c.label} :: ${ok ? 'mutation caught' : 'MUTATION NOT CAUGHT'}`)
  }
  return fail
}

function main() {
  if (process.argv.includes('--teeth')) {
    const f = teeth()
    console.log(`\nteeth: ${5 - f}/5 reverse mutations correctly caught.`)
    process.exit(f === 0 ? 0 : 1)
  }
  process.exit(print(runChecks()) === 0 ? 0 : 1)
}

main()
