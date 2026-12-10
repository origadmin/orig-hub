#!/usr/bin/env node
'use strict'
/**
 * 注册表插件 entry 解析判据（2026-12-11 用户「水印仍然 NG」根因）。
 *
 * 现象：manifest `entry = "orig-watermark-detect.exe"`（无路径），daemon 按 provides
 *   自动拉起报 `spawn failed: program not found`，/api/config 里
 *   watermark-detect `running=false, lastError=spawn failed: program not found`。
 *   用户双击 app 走自动拉起 ⇒ 插件根本起不来 ⇒ detect 恒 503 ⇒ 水印永远 NG。
 *   前几轮靠手动起插件做「闭环」是假闭环，用户路径上从未通过。
 *
 * 根因：Windows CreateProcess 对无路径 exe 名只在系统 PATH 与 daemon.exe 同目录找，
 *   **不查 current_dir**；exe 实际在 `<data>/plugins/<id>/` 下。
 *   tg-ref 的 `entry="node server.js"` 之所以能用，是 node 在 PATH。
 *
 * 判据（不随实现改写）：
 *   P1 存在纯函数解析 entry program：无路径相对名 + 插件目录下有同名文件 ⇒ 绝对路径。
 *   P2 有路径分隔符的 prog（./x、<drive>:\x、node 这类 PATH 命令）不动，避免误伤。
 *   P3 拉起路径调用该解析函数（prog 在 hidden_tokio_command 前已解析）。
 *   P4 纯函数单测覆盖三种情况；P5 发布同步脚本必须覆盖水印插件 bin/ 与 daemon
 *      实际拉起的 APPDATA 插件目录（否则源码改了、运行副本还是旧的）；反向证伪必红。
 *
 * Run: node tauri-shell/verify/verify_plugin_entry_resolve.cjs [--teeth]
 */
const fs = require('fs')
const path = require('path')
const ROOT = path.resolve(__dirname, '../..')
const STATE = fs.readFileSync(path.join(ROOT, 'download-engine/crates/orig-daemon/src/state.rs'), 'utf8')
const SYNC = fs.readFileSync(path.join(ROOT, 'scripts/sync-sidecars.sh'), 'utf8')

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
const startFn = (s) => slice(s, 'pub async fn registry_plugin_start', '/// 停止一个注册表 service 插件')

function checks(s) {
  const start = startFn(s)
  return {
    resolveFn: /fn\s+resolve_plugin_program\s*\(/.test(s)
      && /is_absolute|MAIN_SEPARATOR|\/|\\\\/.test(slice(s, 'fn resolve_plugin_program', '/// 拉起一个注册表')),
    // 解析函数体里 join(plugin_dir, prog) 且 is_file 判定存在。
    joinsDir: /\.join\(prog\)/.test(slice(s, 'fn resolve_plugin_program', '/// 拉起一个注册表'))
      && /is_file\(\)/.test(slice(s, 'fn resolve_plugin_program', '/// 拉起一个注册表')),
    // 拉起路径先解析 prog，再 hidden_tokio_command(prog)；不直接用 parse_entry 的 prog spawn。
    // Rust 引用传参写作 &prog，两条正则都允许可选 &（不可只认裸 prog 造成假红）。
    usedInStart: /resolve_plugin_program\s*\(\s*&?prog/.test(start)
      && /hidden_tokio_command\s*\(\s*&?prog/.test(start),
    // 单测覆盖无路径 / 有路径 / PATH 命令三类。
    tests: /resolve_plugin_program[_a-z0-9]*\(\)/.test(s)
      && /relative_exe|program_resolve|entry_resolve/.test(s),
  }
}

function run() {
  const c = checks(STATE)
  ok('P1 存在无路径 prog→插件目录绝对路径的纯函数', c.resolveFn && c.joinsDir)
  ok('P3 拉起路径调用该解析函数', c.usedInStart)
  ok('P4 纯函数单测覆盖', c.tests)
  const p5 = (s) => /PLUGIN_NAME="orig-watermark-detect"/.test(s)
    && /plugins\/watermark-detect/.test(s)
    && /PLUGIN_DIRS="\$ROOT\/bin/.test(s)
    && /cmp -s "\$PLUGIN_SRC" "\$DST"/.test(s)
  ok('P5 发布同步覆盖 bin/ 与 APPDATA 插件运行副本', p5(SYNC))
  if (process.argv.includes('--teeth')) {
    const noSync = SYNC.replace(/# 水印插件不是 externalBin[\s\S]*?# 对账：externalBin/, '# 对账：externalBin')
    ok('L3 牙齿：删插件发布同步 ⇒ P5 必红', noSync !== SYNC && !p5(noSync))
    const mutations = [
      ['拉起路径改用未解析 prog', (s) => s.replace(
        'hidden_tokio_command(&prog)', 'hidden_tokio_command(&raw_prog)'), 'usedInStart'],
      ['解析函数去掉 is_file 判定', (s) => s.replace(
        /\.join\(prog\)[\s\S]{0,120}?is_file\(\)/, '.join(prog)'), 'joinsDir'],
    ]
    for (const [name, mutate, key] of mutations) {
      const m = mutate(STATE)
      const changed = m !== STATE
      ok(`L3 ${name} ⇒ 判据必须变红`, changed && checks(m)[key] === false,
        changed ? `判据仍为 ${checks(m)[key]}` : '变异未生效')
    }
  }
  console.log(`\nRESULT pass=${pass} fail=${fail}`)
  process.exit(fail === 0 ? 0 : 1)
}
run()
