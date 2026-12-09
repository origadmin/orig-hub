#!/usr/bin/env node
/**
 * BUG-1331：TG 卡片标题唯一真源 = 消息组标题/内容（caption 首行）；
 * 无 caption ⇒ 类型词「视频 / 图片 / 音频 / 文件」，与 TG 消息展示一致。
 * 用户裁定（2026-12-10）：不存在使用视频文件名作标题的情况；截图 proc_2.mp4 为反例。
 *
 * 判据（纯静态 + 可机读纯函数 + 反向变异验牙）：
 *   S1 统一真源模块存在且导出 contentTitleOf(caption, type, t)
 *   S2 真源函数：caption 首行优先；无 caption 按 type 返回类型词；绝不返回 fileName / #msgid
 *   S3 入库面 hitTitle/rawTitleOf/unitRawTitle 不再用 fileName 作标题
 *   S4 频道流面 feedTitleOf 不再用 fileName 作标题
 *   S5 TgHitUnit.hitTitleOf 不再用 fileName 作标题
 *   ST 反向变异：装回 fileName 兜底 / 去掉类型词分支必红
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src')
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8')

let pass = 0
const fails = []
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`) }
  else { fails.push(name); console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`) }
}

const TITLE_MOD = 'components/tg/contentTitle.ts'
const FILTER = 'components/TgFilterPanel.tsx'
const ADAPTER = 'components/tg/TgCardViewAdapter.ts'
const HITUNIT = 'components/tg/TgHitUnit.tsx'

/** 剥注释（块注释 + 行注释），避免注释里出现 fileName / #id 造成假红 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/** 精确提取 `function name(...)` 的函数体（大括号配平），判据只看函数体 */
function fnBody(src, name) {
  const i = src.indexOf(`function ${name}`)
  if (i < 0) return ''
  const open = src.indexOf('{', i)
  if (open < 0) return ''
  let depth = 0
  for (let j = open; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1
    else if (src[j] === '}') { depth -= 1; if (depth === 0) return src.slice(open, j + 1) }
  }
  return ''
}

/** 判据：从模块源码剥出函数体做可机读的语义判定（不执行 React） */
function judge(src) {
  const clean = stripComments(src)
  const body = fnBody(clean, 'contentTitleOf') || clean
  const hasCaptionFirst = /\.split\(/.test(body) && /\.find\(/.test(body) && /return head/.test(body)
  const hasTypeWord = /cardTypeWord\(type,\s*t\)/.test(body)
  const hasFileName = /fileName|filePath/.test(body)
  const hasMsgFallback = /`#\$\{/.test(body)
  return {
    s1: /export function contentTitleOf/.test(clean),
    s2: hasCaptionFirst && hasTypeWord && !hasFileName && !hasMsgFallback,
  }
}

function pureJudge() {
  const src = fs.existsSync(path.join(SRC, TITLE_MOD)) ? read(TITLE_MOD) : ''
  return judge(src)
}

function staticGates() {
  console.log('\n[S] 静态契约')
  const mod = pureJudge()
  ok('S1 统一标题真源模块存在', mod.s1)
  ok('S2 caption 首行 + 类型词，无 fileName / #msgid', mod.s2)

  const filter = stripComments(read(FILTER))
  const adapter = stripComments(read(ADAPTER))
  const hitunit = stripComments(read(HITUNIT))
  const rawBody = fnBody(filter, 'rawTitleOf')
  const unitBody = fnBody(filter, 'unitRawTitle')
  const feedBody = fnBody(adapter, 'feedTitleOf')
  const hitBody = fnBody(hitunit, 'hitTitleOf')
  // TS 参数带类型注解时 fnBody 抓到参数块，兜底：取该函数的 return 语句片段
  const hitReturn = (hitBody.match(/return[\s\S]*?\n/) || [''])[0]
  ok('S3 入库面不再用 fileName / #msgid 作标题',
    /contentTitleOf/.test(rawBody) && !/fileName|`#\$\{/.test(rawBody) &&
    !/fileName|`#\$\{/.test(unitBody))
  ok('S4 频道流面 feedTitleOf 不再用 fileName 作标题',
    /contentTitleOf/.test(feedBody) && !/fileName|filePath|`#\$\{/.test(feedBody))
  const hitFnSrc = hitunit.slice(hitunit.indexOf('function hitTitleOf'), hitunit.indexOf('function hitTitleOf') + 400)
  ok('S5 TgHitUnit.hitTitleOf 不再用 fileName 作标题',
    /return contentTitleOf\(m\.caption, m\.type\)/.test(hitFnSrc) &&
    !/m\.fileName|return name|`#\$\{/.test(hitFnSrc))
  ok('S6 三面都调用统一真源',
    /contentTitleOf/.test(filter) && /contentTitleOf/.test(adapter) && /contentTitleOf/.test(hitunit))
}

function teeth() {
  console.log('\n[ST] 反向变异验牙')
  const good = `export function contentTitleOf(caption?: string, type?: string, t?: (k:string)=>string): string {
  const head = (caption ?? '').split(/\\r?\\n/).map((s) => s.trim()).find((s) => s.length > 0)
  if (head) return head
  return cardTypeWord(type, t)
}`
  const j = judge(good)
  ok('ST0 正确实现为真', j.s1 && j.s2)
  ok('ST1 装回 fileName 兜底必红', !judge(good.replace('return cardTypeWord(type, t)', 'return (fileName ?? "").trim() || cardTypeWord(type, t)')).s2)
  ok('ST2 去掉类型词分支必红', !judge(good.replace('return cardTypeWord(type, t)', 'return `#1`')).s2)
  ok('ST3 去掉 caption 首行必红', !judge(good.replace(/const head[\s\S]*?if \(head\) return head/, 'const head = caption ?? ""')).s2)
}

function main() {
  const mode = process.argv[2] || ''
  if (mode === '--self-test') teeth()
  else { staticGates(); teeth() }
  console.log(`\n${fails.length === 0 ? 'ALL PASS' : 'FAILED'} ${pass} passed / ${fails.length} failed`)
  process.exitCode = fails.length === 0 ? 0 : 1
}
main()
