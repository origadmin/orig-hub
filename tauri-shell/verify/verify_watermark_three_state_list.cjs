#!/usr/bin/env node
'use strict'
/**
 * 水印三态名单 + 新水印标识判据（2026-12-11 用户 NG：「水印标识仍然NG」）。
 *
 * 用户描述的链条：
 *   识别 → 登记列表 → 配置黑/白/中间态名单
 *   识别 → 新 → 标识提示
 *   识别 → 旧 → 标注黑
 *   「主要是新的处理」：新水印必须与旧水印在 UI 上一眼可分。
 *
 * 2026-12-11 终局裁定 #40 supersede（范围收缩，非弱化）：
 *   用户明确「只有脏水印标记，没有分类的标记，和正常标记」——TG 入库行的**标记**
 *   改为 verdict（0/1/2），new/黑/白/中间分类徽标撤销。主判据迁至
 *   `verify_watermark_verdict_mark.cjs`（探测帧 OCR → 行级 verdict，自带牙齿）。
 *   本脚本 T1–T5（名单**配置**三态、候选派生、编辑器）继续有效；T6 由分类徽标
 *   改写为 verdict 标记检查（与旧实现必红不同，新实现必绿）。
 *
 * 本判据钉死（不随实现改写）：
 *   T1 名单表有 state 列（black/white/middle），旧库幂等补列。
 *   T2 BlacklistView/读/写 带 state；PATCH 端点可改态。
 *   T3 候选 view 派生 listState：命中名单 → 该条目 state；无命中 → new。
 *      blacklisted 保留 = (listState == black)，兼容既有 BL2 判据；命中不写 verdict。
 *   T4 前端 API 有三态类型与改态函数。
 *   T5 候选面板：新徽标 + 待处理计数；名单编辑器每行可选三态。
 *   T6 TG 命中行显示 verdict 标记（脏水印/正常，来自探测 OCR 或已入库真源），不拦截入库。
 *   L3 反向：删 state 列 / 新态改死 / 去掉新徽标 / 去掉 TG verdict 标记 各自必红。
 *
 * Run: node tauri-shell/verify/verify_watermark_three_state_list.cjs [--teeth]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

let pass = 0, fail = 0
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('PASS ' + name) }
  else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
const slice = (src, a, b) => {
  const i = src.indexOf(a); if (i < 0) return ''
  const j = b ? src.indexOf(b, i) : -1
  return j < 0 ? src.slice(i) : src.slice(i, j)
}

function src() {
  return {
    schema: read('download-engine/crates/orig-media/src/schema.rs'),
    media: read('download-engine/crates/orig-media/src/media.rs'),
    routes: read('download-engine/crates/orig-media/src/routes.rs'),
    daemon: read('download-engine/crates/orig-daemon/src/routes.rs'),
    api: read('tauri-shell/src/api/media.ts'),
    panel: read('tauri-shell/src/components/media/ItemEditDialog.tsx'),
    tg: read('tauri-shell/src/components/TgFilterPanel.tsx'),
  }
}

function checks(s) {
  const ddl = slice(s.schema, 'CREATE TABLE IF NOT EXISTS watermark_blacklist', ');')
  const migrate = slice(s.schema, 'pub async fn migrate', '/// 反证伪用')
  const views = slice(s.media, 'pub struct BlacklistView', '/// 一条「已落盘字节」')
  const listFn = slice(s.media, 'pub async fn list_watermark_blacklist', '/// 新增黑名单项')
  const createFn = slice(s.media, 'pub async fn create_watermark_blacklist', '/// 删除黑名单项')
  const candFn = slice(s.routes, 'fn watermark_candidate_from_row', 'pub async fn media_watermark_candidates(')
  const candView = slice(s.routes, 'pub struct WatermarkCandidateView', '#[derive(Debug, Deserialize)]')
  const blacklistApi = slice(s.routes, 'pub async fn create_watermark_blacklist', 'pub async fn delete_watermark_blacklist')
  return {
    // T1：三态列 + 旧库补列（pragma 探测 + ALTER，单独执行不进批）。
    t1: /state\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'black'/.test(ddl)
      && /pragma_table_info\('watermark_blacklist'\)/.test(migrate)
      && /ALTER\s+TABLE\s+watermark_blacklist\s+ADD\s+COLUMN\s+state/.test(migrate),
    // T2：视图/读/写带 state，且有 PATCH 改态端点。
    t2: /pub\s+state:\s*String/.test(views)
      && /SELECT\s+id,\s*text,\s*state,\s*created_at/.test(listFn)
      && /create_watermark_blacklist\s*\([^)]*state/.test(createFn)
      && /state/.test(blacklistApi)
      && /\.patch\(/.test(s.daemon) && /watermark-blacklist\/:id/.test(s.daemon),
    // T3：候选派生 listState，命中取条目 state，无命中为 new；blacklisted 兼容。
    t3: /pub\s+list_state:\s*String/.test(candView)
      && /['"]new['"]/.test(candFn)
      && /['"](black|white|middle)['"]/.test(candFn)
      && /blacklisted/.test(candFn) && !/verdict\s*=\s*[12]/.test(candFn),
    // T4：前端类型与改态函数。
    t4: /'new'\s*\|\s*'black'\s*\|\s*'white'\s*\|\s*'middle'/.test(s.api)
      && /patchWatermarkListState|setWatermarkListState/.test(s.api)
      && /method:\s*'PATCH'|method:\s*"PATCH"/.test(s.api),
    // T5：候选面板新徽标 + 待处理计数 + 三态选择器。
    t5: /data-testid="watermark-candidate-new"/.test(s.panel)
      && /data-testid="watermark-new-count"/.test(s.panel)
      && /data-testid="watermark-list-state"/.test(s.panel)
      && /'middle'|"middle"/.test(s.panel),
    // T6（#40 supersede）：TG 行 verdict 标记，且只标识不拦截。
    t6: /data-testid="tg-filter-watermark-mark"/.test(s.tg)
      && /WATERMARK_VERDICT_(DIRTY|ORIGINAL)/.test(s.tg)
      && !/data-testid="tg-filter-watermark-badge"/.test(s.tg),
  }
}

function run() {
  const c = checks(src())
  ok('T1 三态列与旧库补列', c.t1)
  ok('T2 视图/读写/PATCH 改态端点', c.t2)
  ok('T3 候选派生 listState（新=无命中，旧=名单态）', c.t3)
  ok('T4 前端三态类型与改态函数', c.t4)
  ok('T5 候选面板新徽标+待处理计数+三态编辑器', c.t5)
  ok('T6 TG 命中行 verdict 标记（#40 supersede 分类徽标）', c.t6)
  if (process.argv.includes('--teeth')) {
    const clean = src()
    const mutations = [
      ['schema 删 state 列', (x) => ({ ...x, schema: x.schema.replace(/state\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'black'/, '') }), 't1'],
      ['派生把 new 改死为 black', (x) => ({ ...x, routes: x.routes.replace('("new".to_string(), None)', '("black".to_string(), None)') }), 't3'],
      ['候选面板删新徽标', (x) => ({ ...x, panel: x.panel.replace('data-testid="watermark-candidate-new"', 'data-testid="x"') }), 't5'],
      ['TG 行删 verdict 标记', (x) => ({ ...x, tg: x.tg.replace('data-testid="tg-filter-watermark-mark"', 'data-testid="x"') }), 't6'],
    ]
    for (const [name, mutate, key] of mutations) {
      const m = checks(mutate(clean))
      ok(`L3 ${name} ⇒ 判据必须变红`, m[key] === false, `判据仍为 ${m[key]}`)
    }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
}
run()
