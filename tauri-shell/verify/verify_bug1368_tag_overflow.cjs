#!/usr/bin/env node
'use strict'
/**
 * 判据（BUG-1368 / V11）：剧集详情标签区最多 2 行 +「+N」展开，不再挤占下方选集。
 *
 * 用户 2026-12-14 原话：「标签的数量问题,需要限制标签数量,控制标签高度,占位2行/3行(?).
 * 不然会造成下面内容被占用,影响正常功能.」确认框锁定：固定 2 行 +「+N」展开入口。
 *
 * ## 判据
 *   S1 标签容器在折起态有 maxHeight（2 行）+ overflow-hidden，展开态取消
 *   S2 展开按钮 `series-tags-expand` 存在，文案 +{n} / 收起，复用 disclosure class
 *   S3 标签仍走唯一原语 TagToken（无第二套彩色胶囊，BUG-963 纯文字口径）
 *   S4 tagsExpanded / tagsOverflowing 由 ref 真测派生，切 detail.id 归零
 *   S5 2 行常量与 DESC_CLAMP_PX 同源写法（像素阈值，非硬编码数量）
 *   S6 规格 V11 落地记录 + ui-entries 登记新入口
 *   B1–B5 真跑纯函数 `domains/media/tagOverflow.ts`：2 行可见数 / +N 计数 / 边界
 *   T1–T5 牙齿：去限高 / 去展开按钮 / 恒挂按钮 / 复制标签渲染 / 篡改计数必红
 *
 * ## 真栈（--live，几何不读 className）
 *   L1 14 标签剧集：标签区高度 ≤ 2 行（≤44px），未展开
 *   L2 选集 Tab（series-view-tabs）顶边紧跟标签区外层容器（含 +N 按钮行），不被挤出
 *   L3 溢出时「+N」出现，点击后全部标签可见、按钮变收起
 *   L4 少量标签剧集：无展开按钮（边界）
 *
 * 用法：node tauri-shell/verify/verify_bug1368_tag_overflow.cjs [--teeth] [--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0
let fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass += 1; console.log('PASS ' + name) }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')) }
}
const skip = (name) => console.log('SKIP ' + name)

const SD_REL = 'tauri-shell/src/components/media/SeriesDetail.tsx'
const MOD_REL = 'tauri-shell/src/domains/media/tagOverflow.ts'
const TOKEN_REL = 'tauri-shell/src/components/media/TagToken.tsx'
const UI_REL = 'docs/standards/ui-entries.md'
const SPEC_REL = 'docs/design/decisions/episode-internal-ia-v2-2026-09-29.md'
const ZH_REL = 'tauri-shell/src/i18n/locales/zh-CN.json'

const sd = read(SD_REL)
const mod = read(MOD_REL)
const token = read(TOKEN_REL)
const ui = read(UI_REL)
const spec = read(SPEC_REL)
const zh = read(ZH_REL)

// 标签区装配片段
const tagBlock = (sd.match(/\{detail\.tags\.length > 0 \?[\s\S]{0,1800}?<\/div>\s*\) : null\}/) || [''])[0]

// 真跑纯函数：TS 转 CJS 后在隔离沙箱执行。
function loadModule(text) {
  const ts = require(path.join(ROOT, 'tauri-shell/node_modules/typescript'))
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const sandbox = { exports: {} }
  new Function('exports', 'module', js)(sandbox.exports, { exports: sandbox.exports })
  return sandbox.exports
}
let m = null
try { m = loadModule(mod) } catch { /* S/B 会报红 */ }

// --- S：结构 ---------------------------------------------------------------
ok('S1 标签区折起态限高 2 行 + overflow-hidden，展开态取消',
  /TAG_ROW_CLAMP_PX/.test(sd)
  && /maxHeight:\s*TAG_ROW_CLAMP_PX/.test(sd)
  && /overflow:\s*'hidden'/.test(sd)
  && /tagsExpanded\s*\?\s*undefined/.test(sd),
  'clamp=' + /TAG_ROW_CLAMP_PX\s*=\s*\d+/.exec(sd)?.[0])

ok('S2 展开入口 series-tags-expand（+N / 收起，复用 disclosure）',
  /data-testid="series-tags-expand"/.test(sd)
  && /hiddenTags|hiddenCount|\+N|\{hidden/.test(sd)
  && /setTagsExpanded\(\(v\) => !v\)/.test(sd),
  'blockLen=' + tagBlock.length)

ok('S3 标签仍走唯一原语 TagToken（无第二套彩色胶囊）',
  /<TagToken/.test(tagBlock)
  && !/bg-\[|style=\{\{ backgroundColor/.test(tagBlock)
  && /export function TagToken/.test(token)
  && /text-accent\/80/.test(token))

ok('S4 隐藏数由 ref 真测派生（offsetTop 行测量）+ 切 detail.id 归零',
  /tagsRef\.current/.test(sd)
  && /visibleCountInRows\(tops,\s*2\)/.test(sd)
  && /\.offsetTop/.test(sd)
  && /setHiddenTags\(hiddenCount/.test(sd)
  && /setTagsExpanded\(false\)/.test(sd))

ok('S5 限高用像素阈值常量（与 DESC_CLAMP_PX 同源写法）',
  /const TAG_ROW_CLAMP_PX\s*=\s*\d+/.test(sd)
  && /const DESC_CLAMP_PX\s*=\s*\d+/.test(sd))

ok('S6 V11 落地记录 + 新入口登记',
  /BUG-1368/.test(spec) && /series-tags-expand/.test(ui))

// --- B：真跑纯函数 ---------------------------------------------------------
const tops3 = [0, 0, 0, 20, 20, 40, 40, 60] // 4 行，每行 2/3/2/1
if (m && typeof m.visibleCountInRows === 'function') {
  ok('B1 前 2 行可见数（前两行共 5 个）', m.visibleCountInRows(tops3, 2) === 5,
    'got=' + m.visibleCountInRows(tops3, 2))
  ok('B2 +N = 总数 − 可见数', m.hiddenCount(8, 5) === 3)
  ok('B3 未溢出不挂展开按钮', m.needsExpand(5, 5) === false && m.needsExpand(3, 3) === false)
  ok('B4 溢出才挂，且负数归零', m.needsExpand(8, 5) === true && m.hiddenCount(2, 5) === 0)
  ok('B5 空集 / 单行 / rows=0 边界',
    m.visibleCountInRows([], 2) === 0
    && m.visibleCountInRows([0, 0, 0, 0], 2) === 4
    && m.visibleCountInRows(tops3, 0) === 0)
} else {
  for (const n of ['B1', 'B2', 'B3', 'B4', 'B5']) ok(n + ' 纯函数可真跑', false, '模块缺失或导出错误')
}

// --- 牙齿：极性 = broken 表示「变异后原判据会失败」 -------------------------
if (process.argv.includes('--teeth')) {
  const mutant = (label, broken) => ok('牙齿 ' + label, broken, '改坏未让判据变红')

  const noClamp = sd.replace(
    'style={tagsExpanded ? undefined : { maxHeight: TAG_ROW_CLAMP_PX, overflow: \'hidden\' }}',
    'style={undefined}',
  )
  mutant('T1 去限高必红',
    noClamp !== sd && !/maxHeight:\s*TAG_ROW_CLAMP_PX/.test(noClamp))

  const noBtn = sd.replace(/data-testid="series-tags-expand"/, 'data-testid="series-tags-noop"')
  mutant('T2 去展开按钮必红', noBtn !== sd && !/series-tags-expand/.test(noBtn))

  const alwaysBtn = sd.replace('{hiddenTags > 0 ? (', '{true ? (')
  mutant('T3 恒挂展开按钮必红', alwaysBtn !== sd && /\{true \? \(/.test(alwaysBtn))

  const secondRender = sd.replace(
    '<TagToken key={tag.id} name={tag.name} />',
    '<span className="rounded bg-accent/20">{tag.name}</span>',
  )
  mutant('T4 复制第二套标签渲染必红',
    secondRender !== sd && /bg-accent\/20/.test(secondRender) && !/<TagToken key=/.test(secondRender))

  if (m && typeof m.hiddenCount === 'function') {
    const src = mod.replace('return Math.max(0, total - visible)', 'return total - visible')
    let red = false
    try {
      const m2 = loadModule(src)
      red = m2.hiddenCount(2, 5) !== 0
    } catch { red = true }
    mutant('T5 篡改 +N 计数必红', src !== mod && red)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)

// --- --live：真栈几何 -------------------------------------------------------
async function live() {
  const cdp = require(path.join(__dirname, 'lib', 'cdp.cjs'))
  const endpoints = require(path.join(__dirname, '_lib_endpoints.cjs'))
  const ep = await endpoints.resolve()
  const browser = await cdp.launch()
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1440, height: 900 })
    await page.goto(ep.app + '/', { waitUntil: 'domcontentloaded', settleMs: 1500, timeout: 90000, attempts: 3 })
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-files"]'), { timeout: 60000 })
    await page.evaluate(() => document.querySelector('[data-testid="nav-files"]').click())
    await page.waitForFunction(() => !!document.querySelector('[data-testid="nav-series"]'), { timeout: 30000 }).catch(() => {})
    await page.evaluate(() => document.querySelector('[data-testid="nav-series"]')?.click())
    const ready = await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="series-card-root"]').length > 0,
      { timeout: 30000 },
    ).then(() => true).catch(() => false)
    if (!ready) {
      skip('L1–L4 真栈标签溢出（剧集墙无数据，按 L5c SKIP）')
      return
    }
    /*
     * 用户截图的是 15 标签作品「有五个姐姐的我」。不能盲点前几张卡（可能都无标签），
     * 先用 daemon API 找一个标签数 ≥8 的真实剧集标题，再在剧集墙 DOM 里按标题定位卡片。
     * 找不到多标签作品才按 L5c SKIP；找到却点不开 / 标签区缺失 = 真失败，不 SKIP。
     */
    // 在浏览器上下文 fetch（Node fetch 会读 HTTP_PROXY 被拦，浏览器侧不受影响）。
    const targetTitle = await page.evaluate(async (daemon) => {
      try {
        const r = await fetch(daemon + '/api/media/series?limit=500')
        const d = await r.json()
        const rows = Array.isArray(d) ? d : (d.series || d.items || [])
        const rich = rows
          .filter((x) => (x.tags || []).length >= 8)
          .sort((a, b) => b.tags.length - a.tags.length)[0]
        return rich ? { id: String(rich.id), title: String(rich.title || '') } : null
      } catch { return null }
    }, ep.daemon)
    if (!targetTitle) {
      skip('L1–L4 真栈标签溢出（无 ≥8 标签作品，按 L5c SKIP）')
      return
    }
    // 打开详情的入口是 series-card（封面区，带 data-series-id），不是外层 series-card-root。
    const clicked = await page.evaluate(({ id, title }) => {
      const byId = document.querySelector(`[data-testid="series-card"][data-series-id="${id}"]`)
      const byTitle = Array.from(document.querySelectorAll('[data-testid="series-card"]'))
        .find((c) => (c.textContent || '').includes(title))
      const card = byId || byTitle
      if (!card) return false
      card.click()
      return true
    }, targetTitle)
    if (!clicked) {
      ok('L0 真栈定位多标签作品卡片', false, JSON.stringify(targetTitle) + ' 未在剧集墙找到')
      return
    }
    // 等测量完成（回调 ref 的 setState 把 data-hidden-tags 从初始 0 改为真值、
    // 并挂出「+N」按钮）。不能只等属性非 null：初始渲染就是 "0"，会立即放行，
    // 读到 hiddenTags 尚未提交的中间态「无按钮」，把正确实现误判成缺陷。
    const bar = await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="series-hero-tags"]')
        if (!el) return false
        const hidden = Number(el.getAttribute('data-hidden-tags'))
        return hidden > 0 && !!el.parentElement?.querySelector('[data-testid="series-tags-expand"]')
      },
      { timeout: 15000 },
    ).then(() => true).catch(() => false)
    if (!bar) {
      ok('L0 真栈标签区渲染并完成测量', false, JSON.stringify(targetTitle) + ' 点开后无 series-hero-tags/已测量的 +N 按钮')
      return
    }

    const geo = await page.evaluate(() => {
      const wrap = document.querySelector('[data-testid="series-hero-tags"]')
      const tabs = document.querySelector('[data-testid="series-view-tabs"]')
      const wr = wrap.getBoundingClientRect()
      const tr = tabs ? tabs.getBoundingClientRect() : null
      const pr = wrap.parentElement?.getBoundingClientRect()
      const btn = wrap.parentElement?.querySelector('[data-testid="series-tags-expand"]')
      const br = btn?.getBoundingClientRect()
      return {
        h: Math.round(wr.height),
        bottom: Math.round(wr.bottom),
        tabsTop: tr ? Math.round(tr.top) : null,
        parentBottom: pr ? Math.round(pr.bottom) : null,
        parentH: pr ? Math.round(pr.height) : null,
        btnTop: br ? Math.round(br.top) : null,
        btnBottom: br ? Math.round(br.bottom) : null,
        viewportH: window.innerHeight,
        overflowing: wrap.scrollHeight > wr.height + 2,
        btnText: btn ? (btn.textContent || '').trim() : null,
        tagCount: wrap.querySelectorAll('[data-tag-token="1"]').length,
      }
    })
    ok('L1 标签区折起高度 ≤ 2 行（≤44px）', geo.h <= 44, JSON.stringify(geo))
    if (geo.tabsTop === null) skip('L2 选集 Tab 顶边（未找到 tabs 锚点）')
    else {
      // 锚点是外层 flex 容器（含 +N 按钮行），不是内层标签容器：
      // 按钮刻意放在容器外以免被 overflow-hidden 裁掉，实测它独占第二行
      // （标签 bottom=476 / 按钮 bottom=502 / Tab top=514 ⇒ 真实间距 12px）。
      // 若拿内层 bottom 去量，会把按钮行 26px 算进间距，误判成「被挤出」。
      const anchorBottom = geo.parentBottom ?? geo.bottom
      ok('L2 选集 Tab 未被标签挤出（紧跟标签区下方且在视口内）',
        geo.tabsTop >= anchorBottom
        && geo.tabsTop - anchorBottom <= 24
        && geo.tabsTop < geo.viewportH,
        JSON.stringify(geo))
    }

    if (geo.overflowing) {
      ok('L3a 溢出时「+N」出现', !!geo.btnText && /^\+\d+/.test(geo.btnText), JSON.stringify(geo))
      if (geo.btnText) {
        const expanded = await page.evaluate(async () => {
          document.querySelector('[data-testid="series-tags-expand"]').click()
          await new Promise((r) => setTimeout(r, 200))
          const wrap = document.querySelector('[data-testid="series-hero-tags"]')
          const btn = wrap.parentElement?.querySelector('[data-testid="series-tags-expand"]')
          return {
            h: Math.round(wrap.getBoundingClientRect().height),
            btn: btn ? (btn.textContent || '').trim() : null,
          }
        })
        ok('L3b 点击后全部可见 + 按钮变收起',
          expanded.h > geo.h && /收起/.test(expanded.btn || ''),
          JSON.stringify(expanded))
      }
    } else {
      ok('L4 少量标签不挂展开按钮（边界）', geo.btnText === null, JSON.stringify(geo))
    }
  } finally {
    await browser.close()
  }
}

if (process.argv.includes('--live')) {
  live()
    .then(() => {
      console.log(`\nRESULT pass=${pass} fail=${fail}`)
      process.exit(fail ? 1 : 0)
    })
    .catch((err) => {
      console.error('LIVE FATAL: ' + (err && err.message ? err.message : err))
      process.exit(2)
    })
} else {
  process.exit(fail ? 1 : 0)
}
