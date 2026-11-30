#!/usr/bin/env node
'use strict'

/**
 * BUG-1211 验收：TG 面板两处排版回退（2026-11-30 用户两图）。
 *
 *   A1 检索框完整：容器 relative + 输入框 h-9（≥36px），不得再用被裁的 h-7。
 *   A2 清空键：tg-filter-search-clear 存在，点击清空 filterQuery 且焦点留在输入框。
 *   A3 卡片动作行归位：TgCardDetail 的动作行脱离缩略图右侧列，
 *      成为外壳内的独立底部行（justify-end + border-t + pt-2）。
 *
 * 反向证伪 `--teeth`：装回 h-7 / 删掉清空键 / 去掉底部行样式 ⇒ 三项必须 FAIL + exit 1。
 *
 * 说明：本脚本读源码做结构判据（dev 栈未起时仍能跑）。真栈几何（按钮矩形是否落在
 * 卡片外壳内、检索框 bottom 是否在父容器内）需 dev 栈起来后用 CDP 复验。
 *
 * Usage: node tauri-shell/verify/verify_bug1211_tg_layout.cjs [--teeth]
 * Exit:  0 = 全通过；1 = 有失败（含 --teeth 的正确失败）
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const TEETH = process.argv.includes('--teeth')

const PANEL = path.join(ROOT, 'src/components/TgPanel.tsx')
const CARD = path.join(ROOT, 'src/components/tg/TgMediaCard.tsx')

function load(p) {
  return fs.readFileSync(p, 'utf8')
}

const HITUNIT = path.join(ROOT, 'src/components/tg/TgHitUnit.tsx')
const FILTERPANEL = path.join(ROOT, 'src/components/TgFilterPanel.tsx')

function legacyPanel(src) {
  return src
    .replace('id="tg-filter-search-field" className="relative px-1 pb-1"',
             'id="tg-filter-search-field" className="px-1 pb-1"')
    .replace('className="h-9 pr-8 text-[12px]"', 'className="h-7 text-[12px]"')
    .replace(/\{\/\* BUG-1211 M2：[\s\S]*?<\/button>/, '')
}

function legacyCard(src) {
  return src
    .replace("'justify-end border-t border-border-subtle/40 pt-2',", '')
    .replace('      {children}\n', '')
}

const panel = TEETH ? legacyPanel(load(PANEL)) : load(PANEL)
const card = TEETH ? legacyCard(load(CARD)) : load(CARD)
const hitUnit = TEETH
  ? load(HITUNIT).replace('    >\n      {children}\n    </TgCardRow>', '    />')
  : load(HITUNIT)
const filterPanel = TEETH
  ? load(FILTERPANEL).replace('children={open ? (', '{open ? (')
  : load(FILTERPANEL)

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass })
  console.log(`[verify] ${pass ? 'PASS' : 'FAIL'} - ${name}${detail ? ' :: ' + detail : ''}`)
}

check(
  'A1 检索框完整（relative 容器 + h-9，无 h-7 裁切）',
  panel.includes('id="tg-filter-search-field" className="relative px-1 pb-1"') &&
    panel.includes('className="h-9 pr-8 text-[12px]"') &&
    !/className="h-7 text-\[12px\]"/.test(panel),
  `teeth=${TEETH}`,
)

check(
  'A2 清空键常驻（空态可见）且清空后焦点回到输入框',
  panel.includes('data-testid="tg-filter-search-clear"') &&
    panel.includes("setFilterQuery('')") &&
    panel.includes('input?.focus()') &&
    !panel.includes('{filterQuery.trim() ? ('),
  `teeth=${TEETH}`,
)

const belowIdx = card.indexOf('{belowCaption}')
const actionIdx = card.indexOf('TG_CARD_SPEC.actionRowClass', belowIdx)
const innerClose = card.indexOf('        </div>\n      </div>', belowIdx)
check(
  'A3 卡片动作行脱离缩略图右侧列（外壳内独立底部行）',
  belowIdx > 0 && actionIdx > innerClose &&
    card.includes("'justify-end border-t border-border-subtle/40 pt-2',"),
  `below=${belowIdx} innerClose=${innerClose} action=${actionIdx}`,
)

check(
  'A4 展开区收进卡片外壳（children，非兄弟节点）',
  card.includes('      {children}\n') &&
    hitUnit.includes('      {children}\n    </TgCardRow>') &&
    filterPanel.includes('children={open ? ('),
  `card=${card.includes('      {children}\n')} hitUnit=${hitUnit.includes('      {children}\n    </TgCardRow>')} filter=${filterPanel.includes('children={open ? (')}`,
)

const failed = checks.filter((c) => !c.pass).length
console.log(`\n[verify] ${failed === 0 ? 'ALL PASS' : failed + ' FAILED'} (${checks.length} checks)`)
process.exit(failed === 0 ? 0 : 1)
