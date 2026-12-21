#!/usr/bin/env node
'use strict'
/**
 * BUG-1391 复报判据：剧集条 count / data-total 必须随关键词 chip（含草稿）收敛。
 *
 * 症状（2026-12-22 复报）：工作台 `5 / 76 条`——搜索框 chip 把可见集收敛到 5，
 * 但 data-total 仍是全量 76，剧集条 count 也基于全量 ⇒「空收集」。
 * 根因：BUG-1391 的 resolveFilterCounts 施加了 episodeChip/registered/missing，
 *       但遗漏 effectiveChips（关键词 chip + 草稿）；countUnits 从全量 units 构造，
 *       data-total=scope 未含 chip 过滤，与 data-visible 口径分裂。
 *
 * 静态：
 *   S1 filterCounts.ts CountInput 含 keywordChips 字段
 *   S2 resolveFilterCounts 的 scope 阶段施加 keywordChips（caption AND 匹配）
 *   S3 TgFilterPanel 调用 resolveFilterCounts 传入 effectiveChips
 *   S4 data-total 仍读 filterCounts.scope（统一真源不回退）
 *   牙齿：
 *   T1 删掉 keywordChips 的 scope 过滤必红
 *   T2 调用处改回不传 effectiveChips 必红
 *
 * 用法：node verify_bug1391_chip_total.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const REPO = path.resolve(ROOT, '..')
const FC = path.join(REPO, 'tauri-shell/src/domains/tg/filterCounts.ts')
const FP = path.join(REPO, 'tauri-shell/src/components/TgFilterPanel.tsx')
const fc = fs.readFileSync(FC, 'utf8')
const fp = fs.readFileSync(FP, 'utf8')

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}

const s1 = (c) => /keywordChips/.test(c) && /interface CountInput/.test(c) &&
  /keywordChips[\s\S]{0,200}CountInput|CountInput[\s\S]{0,400}keywordChips/.test(c)
const s2 = (c) => /keywordChips/.test(c) && /scopeUnits/.test(c) &&
  /keywordChips\.every\(/.test(c) && /includes\(foldAscii\(chip\)\)/.test(c)
const s3 = (c) => /resolveFilterCounts\(\{[\s\S]{0,400}keywordChips:\s*effectiveChips/.test(c)
const s4 = (c) => /data-total=\{filterCounts\.scope\}/.test(c)

check('S1 CountInput 含 keywordChips', s1(fc))
check('S2 scope 阶段施加 keywordChips', s2(fc))
check('S3 调用处传 effectiveChips', s3(fp))
check('S4 data-total 仍读统一真源 scope', s4(fp))

if (process.argv.includes('--teeth')) {
  console.log('--- 反向变异牙齿 ---')
  const t1 = fc.replace(/keywordChips[\s\S]{0,600}scopeUnits/, 'scopeUnits')
  check('T1 删掉 keywordChips scope 过滤必红', !s2(t1) && s2(fc))
  const t2 = fp.replace(/keywordChips:\s*effectiveChips,?/, '')
  check('T2 调用处不传 effectiveChips 必红', !s3(t2) && s3(fp))
}

console.log(`RESULT ${pass} passed / ${fail} failed`)
process.exit(fail ? 1 : 0)
