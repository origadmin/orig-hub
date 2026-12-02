'use strict'

/**
 * verify_poster_pick_target.cjs — 换图受体分流：逐帧只能写「本集」（M14）。
 *
 * 用户 2026-12-02 原话：「换图功能模块逻辑问题」+「2个换图功能1个有效1个无效」。
 *
 * 领域事实（不可绕过）：
 *   - `media_series` 只有 `cover_item_id`，**没有** `cover_frame_index`；
 *   - `media_episode` 才有 `poster_item_id` + `poster_frame_index`。
 *
 * 旧实现：换图器的候选格 `pickImage()` 按 `pickTarget` 分流，但 BUG-1215 L2 加的
 * 逐帧面板 `frame-pick-cell` 无条件 `patchEpisode(pickEp.id, {posterItemId,
 * posterFrameIndex})`。于是：
 *   - 从「更换本集主图」进 → 写 episode ⇒ 生效；
 *   - 从「更换主图」进     → 也写 episode ⇒ 封面不变 ⇒ 用户看到「换了没反应」。
 * 同一个按钮，一半场景有效一半无效，这就是用户报的「1 个有效 1 个无效」。
 *
 * 修法（P0，不改库）：没有帧号可写的受体就不给选帧入口 ——
 *   ① 逐帧入口渲染条件加 `pickTarget === 'episode'`；
 *   ② `frame-pick-cell` 的 onClick 再加一道受体守卫。
 * 完整方案（给 `media_series` 增 `cover_frame_index`）需 DB 迁移，另行排期。
 *
 * 用法：node tauri-shell/verify/verify_poster_pick_target.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'media', 'SeriesDetail.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 逐帧入口（`series-cover-pick-frame`）的渲染条件表达式。 */
function frameEntryCondition(code) {
  const at = code.indexOf('data-testid="series-cover-pick-frame"')
  if (at < 0) return null
  const before = code.slice(Math.max(0, at - 700), at)
  const idx = before.lastIndexOf('{pickLayer')
  return idx >= 0 ? before.slice(idx) : before
}

/** `frame-pick-cell` 的 onClick 函数体。 */
function frameCellHandler(code) {
  const start = code.indexOf('data-testid="frame-pick-cell"')
  if (start < 0) return null
  const onClickAt = code.indexOf('onClick={() => {', start)
  if (onClickAt < 0) return null
  const end = code.indexOf('}}\n', onClickAt)
  return end > onClickAt ? code.slice(onClickAt, end) : code.slice(onClickAt, onClickAt + 900)
}

function inspect(code) {
  const entry = frameEntryCondition(code)
  const cell = frameCellHandler(code)
  return {
    entry,
    cell,
    entryGated: Boolean(entry && /pickTarget === 'episode'/.test(entry)),
    cellGuarded: Boolean(cell && /pickTarget !== 'episode'/.test(cell)),
    cellWritesEpisode: Boolean(cell && /patchEpisode\(/.test(cell)),
    ok:
      Boolean(entry && /pickTarget === 'episode'/.test(entry)) &&
      Boolean(cell && /pickTarget !== 'episode'/.test(cell)) &&
      Boolean(cell && /patchEpisode\(/.test(cell)),
  }
}

let checks = 0
function check(name, cond, detail) {
  checks += 1
  const ok = Boolean(cond)
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error('ASSERT_FAILED: ' + name)
}

const code = stripComments(raw)
const got = inspect(code)

check('逐帧入口仍存在（series-cover-pick-frame）', got.entry !== null)
check('逐帧入口只对 pickTarget=episode 开放', got.entryGated, got.entry ? got.entry.replace(/\s+/g, ' ').trim().slice(0, 90) : 'missing')
check('frame-pick-cell 仍有 onClick 处理器', got.cell !== null)
check('frame-pick-cell 写入前有受体守卫（pickTarget !== episode 直接返回）', got.cellGuarded)
check('frame-pick-cell 仍写 media_episode（posterItemId/posterFrameIndex）', got.cellWritesEpisode)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '去掉逐帧入口的 pickTarget 条件（cover 也能选帧）',
    (s) => s.replace("pickLayer === 'series' && pickTarget === 'episode' &&", "pickLayer === 'series' &&"),
  ],
  [
    '去掉 frame-pick-cell 的受体守卫',
    (s) => s.replace("if (pickTarget !== 'episode') return\n", ''),
  ],
]

let teethOk = 0
for (const [name, mutate] of teeth) {
  const mutated = mutate(code)
  if (mutated === code) {
    console.log(`  FAIL tooth: ${name} → 变异未生效（脚本自身失效）`)
    process.exitCode = 1
    continue
  }
  if (inspect(mutated).ok) {
    console.log(`  FAIL tooth: ${name} → 变异后仍 PASS（判据无牙）`)
    process.exitCode = 1
  } else {
    teethOk += 1
    console.log(`  PASS tooth: ${name} → FAIL`)
  }
}
console.log(`PASS teeth ${teethOk}/${teeth.length}`)
if (teethOk !== teeth.length) process.exitCode = 1
