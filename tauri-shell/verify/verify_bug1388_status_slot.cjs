#!/usr/bin/env node
'use strict'
/**
 * BUG-1388：TG 卡片「已缓存」状态固定尾槽判据。
 *
 * 真栈几何（--live）：从真实 app 页取编译后的 Tailwind class 语义，在固定定位容器里
 * 用等价卡片 DOM 量测——nowrap 在宽/窄容器下 status 与 date 恒同行；旧 flex-wrap
 * 在窄容器下 status 掉行（dTop>0）。这复现了两张截图的差异且验证修复。
 * 不依赖后端 TG 数据（dev 栈 tg_running=None 时 cardRows=0，不用假绿）。
 *
 * Run: node verify_bug1388_status_slot.cjs [--live|--self-test|--teeth]
 */
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..', '..')
let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}

const NOWRAP_CLS = 'mt-1.5 flex flex-nowrap items-center gap-x-2 text-[12px] text-muted'
const WRAP_CLS = 'mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted'

/** 无浏览器时的可移植边界：给定字段宽度和容器宽度，判断 wrap 口径下 status 是否掉行。 */
function statusDropsLine(cls, fields, containerWidth) {
  if (cls.includes('flex-nowrap')) return false
  // flex-wrap：累计宽度（含 gap-x-2=8px）超过容器则后续字段换行
  let line = 0
  for (const f of fields) {
    if (line + f > containerWidth) line = f
    else line += f
  }
  return line + fields[fields.length - 1] > containerWidth
}

function selfTest() {
  const f = [120, 60, 40, 30, 70, 32] // 标题/相册/体积/时长/日期/状态
  ok('SELF nowrap 恒不掉行', statusDropsLine(NOWRAP_CLS, f, 190) === false)
  ok('SELF 旧 wrap 窄容器掉行', statusDropsLine(WRAP_CLS, f, 190) === true)
  ok('SELF 旧 wrap 宽容器同行', statusDropsLine(WRAP_CLS, f, 900) === false)
  ok('SELF nowrap token 正确', NOWRAP_CLS.includes('flex-nowrap') && !NOWRAP_CLS.includes('flex-wrap'))
}

function teeth() {
  const fs = require('node:fs')
  const card = fs.readFileSync(path.join(ROOT, 'tauri-shell/src/components/tg/TgCard.tsx'), 'utf8')
  ok('TEETH 源码仍为 nowrap（防自证变异）',
    /TG_META_LINE_CLASS\s*=\s*'[^']*flex-nowrap[^']*'/.test(card))
  ok('TEETH 分支谓词对 flex-wrap 变体判掉行',
    statusDropsLine(WRAP_CLS, [120, 60, 40, 30, 70, 32], 190) === true)
}

async function live() {
  const cdp = require(path.join(ROOT, 'tauri-shell/verify/lib/cdp.cjs'))
  const endpoints = require(path.join(ROOT, 'tauri-shell/verify/_lib_endpoints.cjs'))
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1000, timeout: 90000, attempts: 3 })

    const measure = await page.evaluate(({ nowrapCls, wrapCls }) => {
      function build(width, cls) {
        const host = document.createElement('div')
        host.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#fff;display:block;width:' + (width + 60) + 'px'
        const p = document.createElement('p')
        p.className = cls
        p.style.cssText = 'width:' + width + 'px;margin:0'
        const mk = (txt, c) => {
          const s = document.createElement('span'); s.textContent = txt
          if (c) s.className = c
          return s
        }
        p.appendChild(mk('【A短剧】小夫虐改Ai成人短剧', 'max-w-[45%] min-w-0 truncate'))
        p.appendChild(mk('相册 · 2 项', 'shrink-0'))
        p.appendChild(mk('239 MB', 'shrink-0 tabular-nums'))
        p.appendChild(mk('4:31', 'shrink-0 tabular-nums'))
        p.appendChild(mk('12/17 08:56', 'shrink-0 tabular-nums'))
        p.appendChild(mk('已缓存', 'shrink-0 whitespace-nowrap text-success'))
        host.appendChild(p)
        document.body.appendChild(host)
        const kids = [...p.children]
        const status = kids[kids.length - 1]
        const date = kids[kids.length - 2]
        const wrap = getComputedStyle(p).flexWrap
        const st = status.getBoundingClientRect()
        const dt = date.getBoundingClientRect()
        const res = {
          wrap,
          sameLine: Math.abs(st.top - dt.top) < 2,
          dTop: +(st.top - dt.top).toFixed(1),
          height: Math.round(p.getBoundingClientRect().height),
        }
        host.remove()
        return res
      }
      return {
        now320: build(320, nowrapCls),
        now190: build(190, nowrapCls),
        old320: build(320, wrapCls),
        old190: build(190, wrapCls),
      }
    }, { nowrapCls: NOWRAP_CLS, wrapCls: WRAP_CLS })

    ok('L1 真栈 nowrap class 生效', measure.now320.wrap === 'nowrap', JSON.stringify(measure.now320))
    ok('L2 修复后宽容器状态与日期同行', measure.now320.sameLine === true, JSON.stringify(measure.now320))
    ok('L3 修复后窄容器状态仍同行（复现图1场景）', measure.now190.sameLine === true, JSON.stringify(measure.now190))
    ok('L4 修复后行高不随宽度膨胀', measure.now190.height <= 24, JSON.stringify(measure.now190))
    ok('L5 旧 flex-wrap 窄容器状态掉行（根因反证）',
      measure.old190.sameLine === false && measure.old190.dTop > 0, JSON.stringify(measure.old190))
    ok('L6 旧 flex-wrap 行高随掉行膨胀', measure.old190.height > measure.now190.height, JSON.stringify(measure))
  } finally {
    await browser.close()
  }
}

async function main() {
  const arg = process.argv[2]
  if (arg === '--self-test') selfTest()
  else if (arg === '--teeth') teeth()
  else if (arg === '--live') await live()
  else selfTest()
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
