#!/usr/bin/env node
/*
 * ★ BUG-1003 终局**规格门禁**（用户 2026-11-15 第四次裁定：
 *   「要求先设定规则统一模板,标准,大小,按钮,再实现. 两者必须都严格遵守指定标准」）。
 *
 * 规则本体：docs/rules/tg-card-standard.md（§2 唯一模板 / §3 尺寸 / §4 按钮 /
 * §5 行为）。可机读真源：src/components/tg/TgCardSpec.tsx。
 *
 * 本门禁逐条断言「两面（A 入库面 TgFilterPanel+TgHitUnit / B 浏览面 TgPanel）
 * 都逐字遵守同一份规格」，重点是前几轮漏网的两类实现：
 *   · `<a target="_blank">` + ExternalLink 的浏览器外跳（组行 / 成员行各一处）；
 *   · 相册成员行手写的第二套 JSX（96px tile + 12.5px 标题 + 手写 meta）。
 *
 * 牙齿（禁恒绿）：`--teeth` 注入旧实现，本门禁必须逐例判红；判不红 = 门禁失效。
 * 退出码：0 通过；1 结构违规；2 牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components')
const RULE = path.join(ROOT, 'docs', 'rules', 'tg-card-standard.md')

const FILES = {
  spec: path.join(SRC, 'tg', 'TgCardSpec.tsx'),
  mediaCard: path.join(SRC, 'tg', 'TgMediaCard.tsx'),
  hit: path.join(SRC, 'tg', 'TgHitUnit.tsx'),
  thumb: path.join(SRC, 'tg', 'TgThumb.tsx'),
  filter: path.join(SRC, 'TgFilterPanel.tsx'),
  panel: path.join(SRC, 'TgPanel.tsx'),
}

function readAll() {
  const out = {}
  for (const [k, p] of Object.entries(FILES)) {
    if (!fs.existsSync(p)) throw new Error(`missing source: ${p}`)
    out[k] = fs.readFileSync(p, 'utf8')
  }
  return out
}

/** 违规扫描只看真实代码：历史说明注释里出现 `target="_blank"` 等词不算违规。
 *  牙齿注入的是注释外的真实标签，剥离后照样命中。 */
function stripComments(txt) {
  return txt
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
}

function linkRegion(txt) {
  const start = txt.indexOf('const LinkEmbeds = memo(function LinkEmbeds')
  if (start < 0) return ''
  const end = txt.indexOf('\nconst ', start + 10)
  return end > start ? txt.slice(start, end) : txt.slice(start)
}

const count = (s, needle) => s.split(needle).length - 1

/** 返回违规字符串数组；空数组 = 通过。 */
function check(texts) {
  const errs = []
  const code = {}
  for (const [k, v] of Object.entries(texts)) code[k] = stripComments(v)
  const fail = (id, msg) => errs.push(`${id} ${msg}`)
  const need = (id, cond, msg) => { if (!cond) fail(id, msg) }

  /* §0 规则先行：文档必须在，且包含尺寸/按钮/行为三张规格表 */
  need('S1', fs.existsSync(RULE), '规则文档 docs/rules/tg-card-standard.md 缺失')
  if (fs.existsSync(RULE)) {
    const rule = fs.readFileSync(RULE, 'utf8')
    need('S1', /## 3\. 尺寸标准/.test(rule), '规则文档缺 §3 尺寸标准')
    need('S1', /## 4\. 按钮标准/.test(rule), '规则文档缺 §4 按钮标准')
    need('S1', /## 5\. 行为标准/.test(rule), '规则文档缺 §5 行为标准')
    need('S1', /tile.*废除/.test(rule), '规则文档未写明废除 tile 尺寸档')
  }

  /* §2 可机读真源 */
  need('S2', code.spec.includes('export const TG_CARD_SPEC'), 'spec 未导出 TG_CARD_SPEC')
  need('S2', code.spec.includes("row: 'row'") && code.spec.includes("detail: 'detail'"),
    'spec 缩略图档位不是 row/detail 两档')
  need('S2', code.spec.includes("mediaActivation: 'inApp'"), 'spec 媒体点击语义不是 inApp')
  need('S2', code.spec.includes("jumpExit: 'onOpenContent'"), 'spec 跳转出口不是 onOpenContent')
  need('S2', code.spec.includes('export function TgCardActionButton') &&
    code.spec.includes('export function TgCardOpenInAppButton'), 'spec 缺唯一按钮渲染出口')
  need('S3', code.spec.includes("actions: ['expand', 'openInApp', 'ingest', 'ingestGroup']"),
    '动作白名单被改动')
  need('S3', code.spec.includes("forbiddenActions: ['external', 'openInBrowser']"),
    '禁止动作清单被改动')

  /* §4 零网页外跳（适用域六个文件，注释已剥离） */
  const EXTERNAL = [
    'target="_blank"', 'ExternalLink', 'sourceMessageUrl', 'linkOpenOriginal',
    'openInBrowser', 'tg.linkOpenOriginal',
  ]
  /* spec 是纯常量文件，其 `forbiddenActions` 里必然出现 `openInBrowser` 这个词，
     由 S3 约束清单内容；实现文件才做「零外跳」扫描。 */
  for (const [k, c] of Object.entries(code)) {
    if (k === 'spec') continue
    for (const f of EXTERNAL) {
      need('S4', !c.includes(f), `[${k}] 仍含被禁止的网页外跳实现: ${f}`)
    }
  }

  /* §3 尺寸：禁 tile、禁散写字号；A 面不得直接调 TgThumb（成员行须走唯一模板） */
  for (const k of ['spec', 'mediaCard', 'hit', 'thumb', 'filter']) {
    need('S5', !code[k].includes('size="tile"'), `[${k}] 仍使用已废除的 tile 尺寸档`)
    /* 12.5px 是此前「相册成员行第二套渲染」的专有字号；面板标题 14px 不属卡片域，不扫。 */
    need('S5', !code[k].includes('text-[12.5px]'), `[${k}] 仍散写 12.5px 字号`)
  }
  need('S5', !code.panel.includes('size="tile"'), '[panel] 仍使用已废除的 tile 尺寸档')
  need('S5', !code.filter.includes('<TgThumb'), '[filter] 仍自己渲染缩略图（应走唯一模板）')
  need('S9', code.mediaCard.includes('size={TG_CARD_SPEC.thumb.row}'),
    '模板折叠行未取 spec.row（72×72）')
  need('S9', code.mediaCard.includes('size={TG_CARD_SPEC.thumb.detail}'),
    '模板展开详情未取 spec.detail（160×160）')
  need('S9', count(code.panel, 'size={TG_CARD_SPEC.thumb.detail}') >= 2,
    '浏览面媒体块尺寸未取 spec.detail')
  need('S9', count(code.filter, '<TgHitRow') >= 2,
    '入库面相册成员行未收进唯一模板 TgHitRow')
  need('S9', count(code.filter, '<TgHitDetail') >= 2,
    '入库面相册成员详情未收进唯一模板 TgHitDetail')

  /* §4 按钮：外观只能从 spec 取；两面都必须有 openInApp */
  const ACTION_LITERAL = 'className="text-[12px] text-accent hover:underline"'
  for (const k of ['mediaCard', 'filter', 'panel']) {
    need('S6', !code[k].includes(ACTION_LITERAL), `[${k}] 仍散写按钮外观（应走 TgCardActionButton）`)
  }
  need('S6', count(code.panel, '<TgCardActionButton') >= 2,
    '浏览面未走规格按钮（ingest / ingestGroup）')
  need('S6', code.mediaCard.includes('<TgCardOpenInAppButton'),
    '模板详情未渲染 openInApp')
  need('S7', count(code.filter, '<TgCardOpenInAppButton') >= 2,
    '入库面组行 / 成员行缺 openInApp 按钮')
  need('S7', linkRegion(code.panel).includes('onOpenContent={onOpen}'),
    '浏览面链接卡缺 APP 内定位出口')

  /* §5 行为：handler 必填（从类型层消灭「APP 内跳不存在」） */
  for (const k of ['filter', 'hit', 'mediaCard']) {
    need('S8', !code[k].includes('onOpenContent?:'), `[${k}] onOpenContent 仍是可选 prop`)
    need('S8', code[k].includes('onOpenContent: (channelId: number, messageId: number) => void'),
      `[${k}] onOpenContent 未声明为必填`)
  }
  need('S8', !code.panel.includes('onOpen?: (chatId: number'), 'LinkEmbeds.onOpen 仍是可选 prop')
  need('S8', code.panel.includes('onOpen: (chatId: number, messageId: number) => void'),
    'LinkEmbeds.onOpen 未声明为必填')
  need('S8', !code.panel.includes('onOpenLink?:'), 'MessageBubble.onOpenLink 仍是可选 prop')
  need('S8', code.panel.includes('onOpenLink: (chatId: number, messageId: number) => void'),
    'MessageBubble.onOpenLink 未声明为必填')
  need('S10', count(code.mediaCard, 'onActivate={() => onOpenContent(view.channelId, view.messageId)}') >= 2,
    '模板媒体点击未统一为 APP 内定位')
  need('S10', count(code.panel, 'onActivate={() => onOpenLink?.(m.chatId, m.messageId)}') >= 2,
    '浏览面图片/视频点击未统一为 APP 内定位')
  need('S10', !code.panel.includes('onActivate={() => onPreview'),
    '仍存在「缩略图点击进播放器」的第二套行为')
  return errs
}

/** 反向变异：每条都必须让门禁判红，否则门禁是恒绿的。 */
const TEETH = [
  {
    name: 'T1 注入浏览器外跳 <a target="_blank">',
    inject: (t) => t.replace('import { useCallback', '<a target="_blank" href="https://t.me/x">orig</a>\nimport { useCallback'),
    key: 'filter',
  },
  {
    name: 'T2 注入废除的 tile 尺寸档',
    inject: (t) => t.replace('<TgHitRow', '<TgThumb size="tile" />\n                            <TgHitRow'),
    key: 'filter',
  },
  {
    name: 'T3 抹掉入库面 openInApp 按钮',
    inject: (t) => t.replace(/<TgCardOpenInAppButton/g, '<span'),
    key: 'filter',
  },
  {
    name: 'T4 把 onOpenContent 改回可选（APP 内跳又会长没了）',
    inject: (t) => t.replace('onOpenContent: (channelId: number', 'onOpenContent?: (channelId: number'),
    key: 'hit',
  },
  {
    name: 'T5 注入第二套媒体点击行为（播放器）',
    inject: (t) => t.replace('onActivate={() => onOpenLink?.(m.chatId, m.messageId)}',
      'onActivate={() => onPreview?.(m)}'),
    key: 'panel',
  },
  {
    name: 'T6 注入散写的按钮外观',
    inject: (t) => t.replace('<TgCardActionButton', '<button className="text-[12px] text-accent hover:underline"'),
    key: 'panel',
  },
]

function main() {
  const texts = readAll()
  if (process.argv.includes('--teeth')) {
    let ok = 0
    for (const tooth of TEETH) {
      const mutated = { ...texts, [tooth.key]: tooth.inject(texts[tooth.key]) }
      const errs = check(mutated)
      if (errs.length > 0) {
        ok += 1
        console.log(`  TOOTH OK  ${tooth.name} -> ${errs.length} violation(s)`)
      } else {
        console.error(`  TOOTH FAIL ${tooth.name} -> 门禁未判红（恒绿）`)
      }
    }
    console.log(`teeth: ${ok}/${TEETH.length}`)
    if (ok !== TEETH.length) process.exit(2)
    return
  }
  const errs = check(texts)
  if (errs.length) {
    console.error(`FAIL: ${errs.length} violation(s) of docs/rules/tg-card-standard.md`)
    for (const e of errs) console.error('  - ' + e)
    process.exit(1)
  }
  console.log('PASS: both faces comply with docs/rules/tg-card-standard.md (§2-§5)')
}

main()
