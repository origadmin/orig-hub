#!/usr/bin/env node
'use strict'
/**
 * verify_bug916_ingest_dialog_standard.cjs — 页面三件套标准（BUG-916）。
 *
 * 用户 2026-11-11：「每个页面应该有原型,设计标准,实现标准…布局的每一个组件都应该有
 * 标准,参考,px级别位置定义…缺少这样一个可直接观看的页面文档」。
 *
 * 两段（文档 + 真实运行栈对照）：
 *   A `docs/standards/ingest-dialog-standard.md` 三件套 + px 级实现表 + D1–D6；
 *     三组反向变异（删原型章 / 删实现标准章 / 抹掉 px 数值）⇒ 断言必红。
 *   B vite 服务模块码：标准表里的三个核心 testid 在真实组件里存在（标准不是空文档）。
 *
 * 运行：dev 栈在线时 `node verify_bug916_ingest_dialog_standard.cjs`
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

const ROOT = path.resolve(__dirname, '..', '..')
const SHOTS = path.join(ROOT, 'verify_shots')
const APP = process.env.APP_URL || 'http://127.0.0.1:5180/'
const DOC = path.join(ROOT, 'docs', 'standards', 'ingest-dialog-standard.md')

let checks = 0
const rows = []
function check(name, cond, detail) {
  checks++
  const ok = !!cond
  rows.push({ name, ok, detail: detail === undefined ? '' : String(detail) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}
function evidence(name, payload) {
  fs.mkdirSync(SHOTS, { recursive: true })
  fs.writeFileSync(path.join(SHOTS, name),
    typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  console.log(`  evidence -> ${path.join(SHOTS, name)}`)
}
function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 10000 }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e) }))
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }) })
  })
}

function contract(md) {
  const impl = md.split('## 3. 实现标准')[1]?.split('## 4.')[0] || ''
  const tableRows = (impl.match(/^\| \d+ \|/gm) || []).length
  return {
    hasPrototype: /## 1\. 原型/.test(md) && /┌/.test(md) && /└/.test(md),
    hasDesignStandard: /## 2\. 设计标准/.test(md) && /D1 /.test(md),
    hasImplStandard: /## 3\. 实现标准/.test(md),
    hasPageTemplate: /## 0\. 页面三件套模板/.test(md),
    pxTableRows: tableRows >= 15,
    pxValues: /768px/.test(md) && /28×28/.test(md) && /16×16/.test(md) && /12px/.test(md),
    threeFormsOnly: /第三种形式不存在/.test(md) && /带圈 \?/.test(md),
    seasonEpisodeOneRow: /季一行、集一行/.test(md),
    inferenceFirst: /自动推断优先/.test(md),
    seasonTruth: /已有季号集合的最大值/.test(md),
    reverseTable: /反向证伪清单/.test(md),
    tableRows,
  }
}

async function main() {
  const t0 = Date.now()
  try {
    console.log('\n[A] 页面三件套文档 + 反向变异验牙')
    check('A:标准文档存在', fs.existsSync(DOC))
    const md = fs.readFileSync(DOC, 'utf8')
    check('A:文档非空壳', md.length > 4000, `bytes=${md.length}`)
    const c = contract(md)
    for (const [k, v] of Object.entries(c)) {
      if (k === 'tableRows') continue
      check(`A:${k}`, v)
    }

    const noPrototype = md.replace(/## 1\. 原型[\s\S]*?(?=## 2\.)/, '')
    check('A:reverse:删原型章使 hasPrototype 判红',
      noPrototype !== md && contract(noPrototype).hasPrototype === false)

    const noImpl = md.replace(/## 3\. 实现标准[\s\S]*?(?=## 4\.)/, '')
    check('A:reverse:删实现标准章使 hasImplStandard/pxTableRows 判红',
      noImpl !== md && contract(noImpl).hasImplStandard === false &&
      contract(noImpl).pxTableRows === false)

    const noPx = md.replace(/768px|28×28|16×16/g, 'X')
    check('A:reverse:抹掉 px 数值使 pxValues 判红',
      noPx !== md && contract(noPx).pxValues === false)

    console.log('\n[B] 真实运行栈：标准表落点对应真实组件')
    const r = await get(APP.replace(/\/$/, '') + '/src/components/TgPanel.tsx')
    check('B:vite 模块可取', r.status === 200, `status=${r.status}`)
    check('B:模块非空壳', r.body.length > 10000, `bytes=${r.body.length}`)
    for (const tid of ['tg-filter-cache-dialog', 'tg-filter-cache-order', 'tg-filter-cache-numbering']) {
      check(`B:${tid} 在真实组件中`, r.body.includes(tid))
    }
    evidence('bug916_standard_contract.json', { contract: c, docBytes: md.length, moduleBytes: r.body.length })
    console.log(`\nVERDICT: PASS  (${checks} checks, ${Date.now() - t0}ms)`)
    evidence('bug916_verdict.json', { verdict: 'PASS', checks, elapsedMs: Date.now() - t0, rows })
  } catch (e) {
    console.log(`\nVERDICT: FAIL — ${e.message}`)
    evidence('bug916_verdict.json', { verdict: 'FAIL', error: e.message, checks, rows })
    process.exitCode = 1
  }
}
main()
