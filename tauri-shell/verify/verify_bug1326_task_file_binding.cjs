#!/usr/bin/env node
'use strict'
/**
 * BUG-1326 判据：下载任务与其产出的落盘文件**用户可见地绑定**。
 *
 * 与 BUG-299（文件管理页/媒体库展示）无关——本判据只看下载任务域：
 *  - 任务详情必须展示该任务绑定的落盘文件完整路径（dest_path）；
 *  - 详情与任务行都要有「打开文件 / 打开目录」动作；
 *  - 动作不得因 WEB（非 Tauri）模式整块消失——取不到通道要给可见原因，
 *    不能让「任务有文件但按钮没了」伪装成「任务没有文件」（红线：取不到≠没有）。
 *
 * 静态 S1–S6 / 反向 T1–T6。
 * Run: node tauri-shell/verify/verify_bug1326_task_file_binding.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const SHEET = path.join(ROOT, 'tauri-shell/src/domains/download/DownloadDetailSheet.tsx')
const ITEM = path.join(ROOT, 'tauri-shell/src/domains/download/DownloadItem.tsx')
const HOOK = path.join(ROOT, 'tauri-shell/src/domains/download/useFileActions.ts')

const [sheet, item] = [SHEET, ITEM].map((f) => fs.readFileSync(f, 'utf8'))
const hook = fs.existsSync(HOOK) ? fs.readFileSync(HOOK, 'utf8') : ''

let pass = 0, fail = 0
const check = (name, ok, detail = '') => {
  if (ok) pass += 1; else fail += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`)
}
const summary = () => {
  console.log(`\n${pass} passed, ${fail} failed`)
  if (fail) process.exitCode = 1
}

// S1：详情 Sheet 有「文件绑定」区，且展示 dest_path。
const s1 = (s) => /data-testid="download-detail-file-binding"/.test(s) &&
  /item\.dest_path/.test(s)
// S2：详情 Sheet 有打开文件和打开目录两颗动作。
const s2 = (s) => /data-testid="download-detail-open-file"/.test(s) &&
  /data-testid="download-detail-open-dir"/.test(s)
// S3：详情与任务行共用同一套打开动作（共享 hook，禁止两处各写一套 IPC）。
const s3 = (h, s, i) => /export function useFileActions/.test(h) &&
  /useFileActions/.test(s) && /useFileActions/.test(i)
// S4：共享 hook 用 Tauri IPC 打开文件/目录（plugin-shell open / plugin-opener reveal）。
const s4 = (h) => /plugin-shell/.test(h) && /plugin-opener/.test(h)
// S5：WEB 模式不吞按钮——任务行打开动作不再用 isTauri() 作显示门控。
// 只扫代码：剥掉 `//` 注释行，避免注释里提到环境探测造成假红（判据测的是门控，不是措辞）。
const stripLineComments = (s) => s.split('\n').filter((l) => !/^[ \t]*\/\//.test(l)).join('\n')
const s5 = (src) => {
  const i = stripLineComments(src)
  const completed = i.slice(i.indexOf("if (item.status === 'completed')"))
  const seg = completed.slice(0, completed.indexOf('} else if'))
  return !/isTauri\(\)/.test(seg) && /can\('open'\)|open/.test(seg)
}
// S6：无 dest_path 时给可见原因（缺路径 ≠ 没文件），不静默消失。
const s6 = (s, i) => /errPathMissing|pathMissing|noPath|没有路径|路径缺失/.test(s + i)

check('S1 详情展示文件绑定区与 dest_path', s1(sheet))
check('S2 详情有打开文件/打开目录动作', s2(sheet))
check('S3 详情与任务行共用 useFileActions（单一实现）', s3(hook, sheet, item))
check('S4 共享 hook 走 Tauri IPC 打开/定位', s4(hook))
check('S5 任务行打开动作不受 isTauri 显示门控', s5(item))
check('S6 无路径时给可见原因（取不到≠没有）', s6(sheet, item))

if (process.argv.includes('--teeth')) {
  check('T1 去掉详情文件绑定区必红', s1(sheet.replace('data-testid="download-detail-file-binding"', 'data-testid="old"')) === false)
  check('T2 去掉详情打开目录动作必红', s2(sheet.replace('data-testid="download-detail-open-dir"', 'data-testid="old"')) === false)
  check('T3 详情改用自写 IPC 必红', s3(hook, sheet.replace(/useFileActions/g, 'localOpen'), item) === false)
  check('T4 共享 hook 去掉 revealItemInDir 必红', s4(hook.replace(/plugin-opener/, 'plugin-none')) === false)
  check('T5 任务行恢复 isTauri 显示门控必红',
    s5(item.replace("if (item.status === 'completed') {", "if (item.status === 'completed' && isTauri()) {")) === false)
  check('T6 去掉缺路径原因必红', s6(sheet.replace(/errPathMissing|pathMissing|noPath|没有路径|路径缺失/g, ''),
    item.replace(/errPathMissing|pathMissing|noPath|没有路径|路径缺失/g, '')) === false)
}

summary()
