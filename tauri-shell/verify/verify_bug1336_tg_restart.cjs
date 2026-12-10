'use strict'
/**
 * BUG-1336：TG restart 500 exit 5
 * 判据：
 *  S1 launch 诊断路径必须走 to_wire()（对外统一 `/`），不得用 display() 拼出 \/ 混用。
 *  S2 启动窗口必须 >= migrations 合理上限（>=90s），不能是 30s。
 *  S3 stderr 捕获仍在（BUG-1311 既有设计：每轮 attempt 独立文件，exit 5 带 [fatal]）。
 *     stderr=<empty> 的根因是旧 daemon（12/02 构建）无此捕获，非 truncate，故不改该设计。
 *  R  纯函数：混用路径归一为单一 `/`。
 *  T  反向变异：任一修复撤回必红。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '../..')
const STATE = path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs')
const PATHS = path.join(ROOT, 'download-engine/crates/orig-core/src/paths.rs')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('PASS ' + m) } else { fail++; console.error('FAIL ' + m) } }

function judge(src) {
  // launch= 那一段（只到 format! 的收尾 `);`，避免窗口吃到后面 msg 里的 bin.display()）
  const launchIdx = src.indexOf('launch = format!')
  let launch = ''
  if (launchIdx >= 0) {
    const end = src.indexOf(');', launchIdx)
    launch = src.slice(launchIdx, end > 0 ? end : launchIdx + 400)
  }
  const s1 = /to_wire\(/.test(launch) && !/\.display\(\)/.test(launch)
  // 启动窗口
  const m = src.match(/TG_START_WAIT_TIMEOUT:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/)
  const secs = m ? Number(m[1]) : 0
  const s2 = secs >= 90
  // stderr 捕获仍在（BUG-1311）：open_tg_stderr_diag 存在且 cmd.stderr 接了它
  const s3 = /fn open_tg_stderr_diag/.test(src) &&
    /cmd\.stderr\(std::process::Stdio::from\(f\)\)/.test(src)
  return { s1, s2, s3, secs }
}

// 纯函数：模拟 display()（混用）vs to_wire()（统一）
function normalizeWire(p) {
  return String(p).replace(/\\/g, '/').replace(/\/{2,}/g, '/')
}
function pureFn() {
  // 用相对占位路径，避免机器绝对路径（污染门禁 §7）；重点只在分隔符归一。
  const messy = 'appdata/orighub\\media/media_library.db'
  const wire = normalizeWire(messy)
  ok(!wire.includes('\\'), 'R1 to_wire 后无反斜杠')
  ok(wire === 'appdata/orighub/media/media_library.db', 'R2 单一 / 形态')
}

function staticGates() {
  const j = judge(fs.readFileSync(STATE, 'utf8'))
  ok(j.s1, `S1 launch 路径走 to_wire() 无 display()（secs=${j.secs}）`)
  ok(j.s2, `S2 启动窗口 >=90s（实测 ${j.secs}s，需覆盖 migrations 23s+抖动）`)
  ok(j.s3, 'S3 stderr 捕获设计仍在（exit 5 时 lastError 能带 [fatal]）')
  ok(/pub fn to_wire/.test(fs.readFileSync(PATHS, 'utf8')), 'S4 to_wire 单一真源存在')
}

function teeth() {
  console.log('\n[T] 反向变异（装回旧实现必红）')
  const good = `
const launch = format!("launch=[ORIG_TG_DB={}]", orig_core::paths::to_wire(&db_path));
const TG_START_WAIT_TIMEOUT: Duration = Duration::from_secs(120);
fn open_tg_stderr_diag() { OpenOptions::new().create(true).truncate(true).open(p) }
cmd.stderr(std::process::Stdio::from(f));
`
  ok(judge(good).s1 && judge(good).s2 && judge(good).s3, 'TT0 good 样例全绿')
  ok(!judge(good.replace('orig_core::paths::to_wire(&db_path)', 'db_path.display()')).s1, 'TT1 换回 display() 必红')
  ok(!judge(good.replace('from_secs(120)', 'from_secs(30)')).s2, 'TT2 换回 30s 必红')
  ok(!judge(good.replace('cmd.stderr(std::process::Stdio::from(f));', '')).s3, 'TT3 去掉 stderr 捕获必红')
}

const arg = process.argv[2]
if (arg === '--self-test' || arg === '--teeth') { teeth() }
else { staticGates(); pureFn() }
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
