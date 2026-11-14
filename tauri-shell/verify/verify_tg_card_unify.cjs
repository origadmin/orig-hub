#!/usr/bin/env node
/*
 * BUG-1003 结构门禁（用户 2026-11-15 裁定「单一模板 + 统一模型」）：
 * 标签 / 相册引用芯片在 TG 两面（入库 TgHitUnit / 浏览 TgPanel）必须**只**从
 * `TgCard.tsx` 的单一真源取（TG_TAG_CHIP_CLASS / TG_ALBUM_CHIP_CLASS /
 * TgTagChips / TgAlbumChip），禁止再手抄 `bg-accent/15` 之类「差不多」值。
 *
 * 否则会回到 BUG-1003 的旧状：两面样式完全不一样（用户原话「完全不符合需求的实现」）。
 *
 * 牙齿（禁恒绿）：`--selftest` 把一条旧散写字面量重新注入临时副本，本门禁必须判红；
 * 判不红 = 门禁失效，脚本以非零退出。
 *
 * 退出码：0 = 通过；1 = 结构违规；2 = 自检牙齿失效。
 */
'use strict'
const fs = require('fs')
const path = require('path')
const os = require('os')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  card: path.join(ROOT, 'src/components/tg/TgCard.tsx'),
  hit: path.join(ROOT, 'src/components/tg/TgHitUnit.tsx'),
  panel: path.join(ROOT, 'src/components/TgPanel.tsx'),
}

// 旧散写字面量（BUG-1003 修前在 TgPanel 各处手抄的「差不多」值）。
// 凡在 panel/hit 里出现这些精确串 = 违规（已收口到共享原语）。
const FORBIDDEN_IN_PANEL = [
  'rounded bg-accent/15 px-0.5 font-medium text-accent transition-colors hover:bg-accent/25', // 旧 CaptionText 标签
  'shrink-0 rounded bg-accent/10 px-1 text-[11px] text-accent', // 旧链接卡组标签
  'font-medium text-accent">{t(\'tg.albumN\'', // 旧 AlbumBubble 相册计数裸 span
]

// 共享原语必须存在且被两面引用。
const REQUIRED = {
  card: [
    'export const TG_TAG_CHIP_CLASS',
    'export const TG_ALBUM_CHIP_CLASS',
    'export function TgTagChips',
    'export function TgAlbumChip',
  ],
  hit: [
    'TgTagChips,', // 导入
    '<TgTagChips tags={tagsOf(item)}', // 入库面实际用共享标签芯片
  ],
  panel: [
    'TG_TAG_CHIP_CLASS,', // 导入
    'TG_ALBUM_CHIP_CLASS,', // 导入
    'className={cn(TG_TAG_CHIP_CLASS', // CaptionText 标签改吃共享外观
    'className={TG_ALBUM_CHIP_CLASS}', // 链接卡组标签改吃共享外观
    '<TgAlbumChip n={items.length}', // AlbumBubble 相册计数改吃共享组件
  ],
}

function checkFile(file, required, forbidden) {
  if (!fs.existsSync(file)) return [`缺失文件: ${file}`]
  const src = fs.readFileSync(file, 'utf8')
  const errs = []
  for (const r of required) {
    if (!src.includes(r)) errs.push(`缺少必需引用: ${r}`)
  }
  if (forbidden) {
    for (const f of forbidden) {
      if (src.includes(f)) errs.push(`仍含散写字面量(应走共享原语): ${f}`)
    }
  }
  return errs
}

function main() {
  let fails = []
  fails = fails.concat(checkFile(FILES.card, REQUIRED.card, null))
  fails = fails.concat(checkFile(FILES.hit, REQUIRED.hit, null))
  fails = fails.concat(checkFile(FILES.panel, REQUIRED.panel, FORBIDDEN_IN_PANEL))

  if (fails.length) {
    console.error('✗ BUG-1003 结构门禁失败：')
    for (const e of fails) console.error('  - ' + e)
    process.exit(1)
  }
  console.log('✓ BUG-1003 结构门禁通过：标签/相册芯片两面统一走 TgCard 单一真源。')
  process.exit(0)
}

// 牙齿自检：把一条旧字面量注入 panel 临时副本，本门禁必须判红。
function selftest() {
  const tmp = path.join(os.tmpdir(), `tg_panel_mut_${Date.now()}.tsx`)
  let src = fs.readFileSync(FILES.panel, 'utf8')
  // 注入：在 CaptionText 里重新放一条旧散写标签（模拟回归）
  const inject = 'className={cn(TG_TAG_CHIP_CLASS, \'transition-colors hover:bg-accent/25\')}'
  const bad = 'className="rounded bg-accent/15 px-0.5 font-medium text-accent transition-colors hover:bg-accent/25"'
  src = src.replace(inject, bad)
  if (!src.includes(bad)) {
    console.error('✗ 自检失败：无法注入回归样本（结构已变，请更新自检）')
    process.exit(2)
  }
  fs.writeFileSync(tmp, src, 'utf8')
  const errs = checkFile(tmp, REQUIRED.panel, FORBIDDEN_IN_PANEL)
  fs.unlinkSync(tmp)
  if (errs.length === 0) {
    console.error('✗ 牙齿失效：注入旧散写字面量后门禁未判红（恒绿，禁止）')
    process.exit(2)
  }
  console.log('✓ 牙齿自检通过：注入旧散写字面量 → 门禁正确判红。')
  process.exit(0)
}

if (process.argv.includes('--selftest')) selftest()
else main()
