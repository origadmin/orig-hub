#!/usr/bin/env node
/*
 * ★ BUG-1003 终局**规格门禁**（2026-11-15 第五次裁定：「要绝对一致,不能有任何区别!」）
 *
 * 规则本体：docs/rules/tg-card-standard.md（§0 零差异 / §1 三面零例外 /
 * §2 唯一模板与模型 / §3 尺寸 / §4 动作 / §5 行为 / §6 禁用结构）。
 * 可机读真源：src/components/tg/TgCardSpec.tsx。
 *
 * 前四次失败都因门禁只覆盖 A 入库面 + B 链接卡，把 C 频道流
 * （MessageBubble / AlbumBubble）留在门禁之外 —— 规则里那句「聊天流形状语言允许
 * 保留」就是漏洞。本门禁把适用域扩到三面，并逐条断言 §6 禁用结构清单。
 *
 * 牙齿（禁恒绿）：`--teeth` 注入旧实现，必须逐例判红；判不红 = 门禁失效。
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
  adapter: path.join(SRC, 'tg', 'TgCardViewAdapter.ts'),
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

/** 违规扫描只看真实代码：历史说明注释里的旧字面量不算违规。
 *  牙齿注入的是注释外的真实标签/属性，剥离后照样命中。 */
function stripComments(txt) {
  return txt
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
}

const count = (s, needle) => s.split(needle).length - 1

/** §6 禁用结构：C 面旧实现的每一件都不得再出现在适用域实现文件里。 */
const FORBIDDEN_STRUCTURES = [
  'w-40', 'min-h-32', 'aspect-square', 'albumGridClass(',
  'whitespace-pre-wrap break-words text-[13px] leading-snug',
  'max-w-[88%]', 'tgCardClass(', 'album-cover-count', 'albumExpandHint',
  'onActivate={() => onPreview', 'album-cover-single',
]

const EXTERNAL = [
  'target="_blank"', 'ExternalLink', 'sourceMessageUrl', 'linkOpenOriginal',
  'openInBrowser', 'tg.linkOpenOriginal',
]

/** 返回违规字符串数组；空数组 = 通过。 */
function check(texts) {
  const errs = []
  const code = {}
  for (const [k, v] of Object.entries(texts)) code[k] = stripComments(v)
  const need = (id, cond, msg) => { if (!cond) errs.push(`${id} ${msg}`) }

  /* S1 规则先行：文档必须在，且第五次裁定的零差异/三面/禁用清单都在 */
  need('S1', fs.existsSync(RULE), '规则文档 docs/rules/tg-card-standard.md 缺失')
  if (fs.existsSync(RULE)) {
    const rule = fs.readFileSync(RULE, 'utf8')
    need('S1', /## 0\. 最高条款：零差异/.test(rule), '规则文档缺 §0 零差异最高条款')
    need('S1', /## 1\. 适用域（三面，零例外）/.test(rule), '规则文档缺 §1 三面零例外')
    need('S1', /## 6\. 禁用结构清单/.test(rule), '规则文档缺 §6 禁用结构清单')
    need('S1', !/形状语言.*允许保留/.test(rule), '规则文档仍保留「形状语言允许保留」例外')
    need('S1', /AlbumBubble/.test(rule) && /MessageBubble/.test(rule),
      '规则文档未把频道流两组件列入适用域')
  }

  /* S2 可机读真源 */
  need('S2', code.spec.includes('export const TG_CARD_SPEC'), 'spec 未导出 TG_CARD_SPEC')
  need('S2', code.spec.includes('zeroDifference: true'), 'spec 未写死零差异')
  need('S2', code.spec.includes("faces: ['ingest', 'link', 'feed']"), 'spec 适用域不是三面')
  need('S2', code.spec.includes('feedAdapter:'), 'spec 缺 C 面唯一映射入口')
  need('S2', code.spec.includes("row: 'row'") && code.spec.includes("detail: 'detail'"),
    'spec 缩略图档位不是 row/detail 两档')
  need('S2', code.spec.includes("mediaActivation: 'inApp'"), 'spec 媒体点击语义不是 inApp')
  need('S2', code.spec.includes("jumpExit: 'onOpenContent'"), 'spec 跳转出口不是 onOpenContent')
  need('S2', code.spec.includes('leadPlaceholderClass:'), 'spec 缺 lead 同宽槽规格')
  need('S2', code.spec.includes('export function TgCardActionButton') &&
    code.spec.includes('export function TgCardOpenInAppButton'), 'spec 缺唯一按钮渲染出口')
  need('S2', code.adapter.includes('export function feedItemToCardView') &&
    code.adapter.includes('export function feedAlbumToCardView'), 'C 面唯一模型映射缺失')

  /* S3 动作白名单 + 禁止动作（卡片内播放/系统打开/取消/下载全部出局） */
  need('S3', code.spec.includes("actions: ['expand', 'openInApp', 'ingest', 'ingestGroup']"),
    '动作白名单被改动')
  for (const a of ['external', 'openInBrowser', 'play', 'openWithSystem', 'cancel', 'download']) {
    need('S3', code.spec.includes(`'${a}'`), `禁止动作清单缺 ${a}`)
  }
  need('S3', code.spec.includes('forbiddenStructures'), 'spec 缺禁用结构清单')

  /* S4 零网页外跳（实现文件，注释已剥离；spec 是常量文件由 S3 约束） */
  for (const [k, c] of Object.entries(code)) {
    if (k === 'spec') continue
    for (const f of EXTERNAL) {
      need('S4', !c.includes(f), `[${k}] 仍含被禁止的网页外跳实现: ${f}`)
    }
  }

  /* S5 尺寸：禁 tile / 散写字号。
     字号只扫模板域（mediaCard/hit/adapter）—— panel/filter 的 14px 面板标题与
     定位提示条 12.5px 不属于卡片域，扫它们会误伤（不是放宽卡片标准）。 */
  for (const k of ['mediaCard', 'hit', 'filter', 'panel', 'adapter']) {
    need('S5', !code[k].includes('size="tile"'), `[${k}] 仍使用已废除的 tile 尺寸档`)
  }
  for (const k of ['mediaCard', 'hit', 'adapter']) {
    need('S5', !code[k].includes('text-[12.5px]'), `[${k}] 仍散写 12.5px 字号`)
    need('S5', !code[k].includes('text-[14px]'), `[${k}] 仍散写 14px 字号`)
  }
  need('S5', code.mediaCard.includes('size={TG_CARD_SPEC.thumb.row}'),
    '模板折叠行未取 spec.row（72×72）')
  need('S5', code.mediaCard.includes('size={TG_CARD_SPEC.thumb.detail}'),
    '模板展开详情未取 spec.detail（160×160）')
  need('S5', code.mediaCard.includes('data-card-shell="row"') &&
    code.mediaCard.includes('data-card-shell="detail"'), '模板缺三面共用的 DOM 锚点')

  /* S6 §6 禁用结构：C 面旧实现逐件不得存在（panel 全文扫，注释已剥离） */
  for (const f of FORBIDDEN_STRUCTURES) {
    need('S6', !code.panel.includes(f), `[panel] 仍含 §6 禁用结构: ${f}`)
  }
  for (const f of FORBIDDEN_STRUCTURES.slice(0, 8)) {
    need('S6', !code.filter.includes(f), `[filter] 仍含 §6 禁用结构: ${f}`)
  }

  /* S7 三面都必须委托唯一模板（不许任何面自己拼卡片 JSX） */
  need('S7', count(code.filter, '<TgHitRow') >= 2, 'A 面组行/成员行未走唯一模板')
  need('S7', count(code.filter, '<TgHitDetail') >= 2, 'A 面详情未走唯一模板')
  need('S7', !code.filter.includes('<TgThumb'), 'A 面仍自己渲染缩略图')
  need('S7', count(code.panel, '<TgCardRow') >= 4,
    'panel 的链接卡/单条/相册/相册成员未全部走 TgCardRow')
  need('S7', count(code.panel, '<TgCardDetail') >= 4,
    'panel 的展开详情未全部走 TgCardDetail')
  need('S7', code.panel.includes("from './tg/TgCardViewAdapter'") &&
    code.panel.includes('feedItemToCardView') &&
    code.panel.includes('feedAlbumToCardView'), 'C 面未使用唯一模型映射')
  need('S7', !code.panel.includes('<CaptionText'), '仍在气泡里直出纯 # 文本标签')

  /* S8 三面折叠行同槽同集：lead 占位 + tail(openInApp) 每一处都有 */
  const LEAD = 'lead={<span className={TG_CARD_SPEC.leadPlaceholderClass}'
  need('S8', count(code.panel, LEAD) >= 5,
    'panel 的搜索命中/链接卡/单条/相册/成员行未全部带同宽 lead 槽')
  need('S8', count(code.filter, LEAD) >= 1, 'A 面成员行未带同宽 lead 槽')
  need('S8', count(code.panel, '<TgCardOpenInAppButton') >= 5,
    'panel 折叠行右端缺 openInApp 按钮')
  need('S8', count(code.filter, '<TgCardOpenInAppButton') >= 2,
    'A 面组行/成员行缺 openInApp 按钮')
  const ACTION_LITERAL = 'className="text-[12px] text-accent hover:underline"'
  for (const k of ['mediaCard', 'filter', 'panel']) {
    need('S8', !code[k].includes(ACTION_LITERAL), `[${k}] 仍散写按钮外观（应走规格按钮）`)
  }
  need('S8', code.mediaCard.includes('<TgCardOpenInAppButton'), '模板详情未渲染 openInApp')

  /* S9 必填 handler：从类型层消灭「APP 内跳不存在 / 某面没有定位出口」 */
  for (const k of ['filter', 'hit', 'mediaCard']) {
    need('S9', !code[k].includes('onOpenContent?:'), `[${k}] onOpenContent 仍是可选 prop`)
    need('S9', code[k].includes('onOpenContent: (channelId: number, messageId: number) => void'),
      `[${k}] onOpenContent 未声明为必填`)
  }
  need('S9', !code.panel.includes('onOpen?: (chatId: number'), 'LinkEmbeds.onOpen 仍是可选 prop')
  need('S9', code.panel.includes('onOpen: (chatId: number, messageId: number) => void'),
    'LinkEmbeds.onOpen 未声明为必填')
  need('S9', !code.panel.includes('onOpenLink?:'), '频道流 onOpenLink 仍是可选 prop')
  need('S9', count(code.panel, 'onOpenLink: (chatId: number, messageId: number) => void') >= 2,
    'MessageBubble / AlbumBubble 的 onOpenLink 未全声明为必填')

  /* S10 行为：媒体点击统一 inApp；卡片内不得再接播放器/系统打开 */
  need('S10', count(code.mediaCard, 'onActivate={() => onOpenContent(view.channelId, view.messageId)}') >= 2,
    '模板媒体点击未统一为 APP 内定位')
  need('S10', !code.panel.includes('onPreview?.(') && !code.panel.includes('onOpenDownloaded('),
    '卡片内仍接播放器 / 系统打开动作')
  return errs
}

/** 反向变异：每条都必须让门禁判红，否则门禁是恒绿的。 */
const TEETH = [
  {
    name: 'T1 注入浏览器外跳锚点',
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
    name: 'T4 把 onOpenContent 改回可选',
    inject: (t) => t.replace('onOpenContent: (channelId: number', 'onOpenContent?: (channelId: number'),
    key: 'hit',
  },
  {
    name: 'T5 在相册卡注入 w-40 大封面',
    inject: (t) => t.replace('const view = feedAlbumToCardView(items)',
      'const view = feedAlbumToCardView(items)\n  const legacy = <div className="w-40 min-h-32" />'),
    key: 'panel',
  },
  {
    name: 'T6 在单条卡注入 caption 全文直出',
    inject: (t) => t.replace('const view = feedItemToCardView(m)',
      'const view = feedItemToCardView(m)\n  const legacy = <p className="whitespace-pre-wrap break-words text-[13px] leading-snug" />'),
    key: 'panel',
  },
  {
    name: 'T7 删掉 C 面唯一模型映射 import',
    inject: (t) => t.replace("import { feedItemToCardView, feedAlbumToCardView } from './tg/TgCardViewAdapter'", ''),
    key: 'panel',
  },
  {
    name: 'T8 恢复缩略图点击进播放器',
    inject: (t) => t.replace('const view = feedItemToCardView(m)',
      'const view = feedItemToCardView(m)\n  const legacy = onPreview?.(m)'),
    key: 'panel',
  },
  {
    name: 'T9 把频道流折叠行改回自写 div',
    inject: (t) => t.replace(/<TgCardRow/g, '<div'),
    key: 'panel',
  },
  {
    name: 'T10 恢复第二套气泡外壳',
    inject: (t) => t.replace('const view = feedItemToCardView(m)',
      'const view = feedItemToCardView(m)\n  const legacy = "max-w-[88%]"'),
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
  console.log('PASS: three faces comply with docs/rules/tg-card-standard.md (zero difference)')
}

main()
