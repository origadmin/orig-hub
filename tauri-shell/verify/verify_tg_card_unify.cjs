#!/usr/bin/env node
/*
 * BUG-1003 终局结构门禁（用户 2026-11-15 第三次裁定「单一模板 + 统一模型」）：
 *
 * 用户实测的三种错误表现，全部收敛成可断言的结构事实：
 *   ①「一个有展开具体，一个没有」→ 两面必须都委托 TgCardRow **和** TgCardDetail；
 *      链接卡不得再有 `line-clamp-3` 截断正文的独有形态。
 *   ②「一个正常 APP 内跳，一个有禁止的网页外跳」→ 模板与链接卡内
 *      **不得**出现 `target="_blank"` / `linkOpenOriginal`；跳转唯一出口 = onOpenContent。
 *   ③「布局/展示/内容标准完全不一样」→ 两面吃同一个 `TgCardView`，
 *      外壳/缩略图/标题/meta/标签/相册芯片只从 TgCard.tsx + TgMediaCard.tsx 取。
 *
 * 牙齿（禁恒绿）：`--selftest` 逐条注入旧实现（外跳 / 删展开 / 散写芯片 / 去统一模型），
 * 本门禁必须判红；判不红 = 门禁失效，脚本以非零退出。
 *
 * 退出码：0 = 通过；1 = 结构违规；2 = 自检牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')

const SRC = path.resolve(__dirname, '..', 'src', 'components')
const FILES = {
  card: path.join(SRC, 'tg', 'TgCard.tsx'),
  mediaCard: path.join(SRC, 'tg', 'TgMediaCard.tsx'),
  hit: path.join(SRC, 'tg', 'TgHitUnit.tsx'),
  panel: path.join(SRC, 'TgPanel.tsx'),
}

function linkRegion(panelTxt) {
  const start = panelTxt.indexOf('const LinkEmbeds = memo(function LinkEmbeds')
  if (start < 0) return ''
  const end = panelTxt.indexOf('\nconst ', start + 10)
  return end > start ? panelTxt.slice(start, end) : panelTxt.slice(start)
}

/** 违规扫描只看真实代码：说明性注释里出现 `target="_blank"` 等历史词不算违规。
 *  牙齿用例注入的是注释外的真实标签，剥离后照样命中。 */
function stripComments(txt) {
  return txt
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')
}

/** 单一真源必须存在且被模板引用。 */
const REQUIRED = {
  card: [
    'export const TG_TAG_CHIP_CLASS',
    'export const TG_ALBUM_CHIP_CLASS',
    'export function TgTagChips',
    'export function TgAlbumChip',
    'export interface TgCardView',
  ],
  mediaCard: [
    'export function TgCardRow',
    'export function TgCardDetail',
    'export function cardMetaFields',
    'export function cardTypeWord',
    '<TgMetaLine',
    '<TgTagChips',
    '<TgThumb',
    'tgCardShell({ tone',
    'onOpenContent',
  ],
  hit: [
    '<TgCardRow',
    '<TgCardDetail',
  ],
  panel: [
    'view: TgCardView',
    '<TgCardRow',
    '<TgCardDetail',
    'onOpenContent={onOpen}',
  ],
}

/** 委托方不得再持有第二套卡片 JSX / 第二套行为。 */
const FORBIDDEN = {
  hit: [
    'tgCardShell(', // 外壳只允许模板调用
    '<TgThumb', // 缩略图只允许模板渲染
    'text-[13px] font-medium text-fg-strong', // 标题外观只允许模板渲染
  ],
  mediaCard: [
    'target="_blank"',
    'linkOpenOriginal',
    'rounded bg-accent/15', // 芯片外观必须吃常量
    'shrink-0 rounded bg-accent/10',
  ],
  panelLink: [
    'target="_blank"', // 禁止的网页外跳
    'linkOpenOriginal',
    'line-clamp-3', // 链接卡不得再是「只截断、点不进去」的形态
    'rounded bg-accent/15',
  ],
}

function check(overrides) {
  const errs = []
  const read = (k) => (overrides && overrides[k] != null ? overrides[k] : fs.readFileSync(FILES[k], 'utf8'))

  for (const [key, list] of Object.entries(REQUIRED)) {
    const txt = read(key)
    for (const r of list) {
      if (!txt.includes(r)) errs.push(`缺少必需引用 [${key}]: ${r}`)
    }
  }
  for (const [key, list] of Object.entries(FORBIDDEN)) {
    const raw = key === 'panelLink' ? linkRegion(read('panel')) : read(key)
    const txt = stripComments(raw)
    for (const f of list) {
      if (txt.includes(f)) errs.push(`仍含违规实现 [${key}]: ${f}`)
    }
  }
  return errs
}

function main() {
  for (const [k, p] of Object.entries(FILES)) {
    if (!fs.existsSync(p)) {
      console.error(`✗ BUG-1003 结构门禁失败：缺失文件 ${k}`)
      process.exit(1)
    }
  }
  const errs = check()
  if (errs.length) {
    console.error('✗ BUG-1003 结构门禁失败：')
    for (const e of errs) console.error('  - ' + e)
    process.exit(1)
  }
  console.log('✓ BUG-1003 结构门禁通过：两面共用 TgCardView + TgCardRow/TgCardDetail，无网页外跳、均可展开。')
  process.exit(0)
}

/** 牙齿：注入旧实现到临时副本，门禁必须判红。 */
function selftest() {
  const cases = [
    {
      label: 'reintroduce forbidden web jump',
      key: 'panel',
      inject: (t) => t.replace(
        'onOpenContent={onOpen}',
        'onOpenContent={onOpen}\n                /* regression */ <a href="x" target="_blank" rel="noreferrer">orig</a>',
      ),
    },
    {
      label: 'drop expandable detail in LinkEmbeds',
      key: 'panel',
      inject: (t) => t.replace('<TgCardDetail', '<span'),
    },
    {
      label: 'drop unified view model',
      key: 'panel',
      inject: (t) => t.replace('const view: TgCardView = {', 'const view = {'),
    },
    {
      label: 'reintroduce hand-written tag chip',
      key: 'mediaCard',
      inject: (t) => t.replace('export function TgCardRow', 'export const DRIFT = "rounded bg-accent/15"\nexport function TgCardRow'),
    },
  ]
  let fail = 0
  for (const c of cases) {
    const original = fs.readFileSync(FILES[c.key], 'utf8')
    const mutated = c.inject(original)
    if (mutated === original) {
      console.error(`✗ 自检失效：${c.label} 注入未生效（用例陈旧）`)
      fail++
      continue
    }
    const errs = check({ [c.key]: mutated })
    const caught = errs.length > 0
    if (!caught) fail++
    console.log(`[${caught ? 'PASS' : 'FAIL'}] 牙齿:${c.label} :: ${caught ? '正确判红' : '恒绿，禁止'}`)
  }
  if (fail) {
    console.error(`✗ 牙齿自检失败：${fail} 例未判红`)
    process.exit(2)
  }
  console.log('✓ 牙齿自检通过：4/4 旧实现注入均被判红。')
  process.exit(0)
}

if (process.argv.includes('--selftest')) selftest()
else main()
