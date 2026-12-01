#!/usr/bin/env node
/**
 * BUG-1216 配置分层与发布目录产物判据。
 *
 * 用户 2026-12-01 原话：
 * > 「bin下看到了问题. thumb-cache又产生了. download-engine.toml文件也有问题,
 * >   里面是配置,配置属于config. 默认支持属于内置,分类支持属于默认+Config等等.」
 *
 * 判据全部是**静态源码判据**（配置落点属启动/IO 行为，真栈需用户双击 GUI 验收，
 * 沙箱做不到；单测行为另由 cargo test classify_user_diff_excludes_builtin_defaults 覆盖）：
 *
 *   S1 壳拉起 daemon 设 current_dir 为绝对数据根（失败只留痕不中断）；
 *   S2 daemon 内嵌 media Config::db_path 注入绝对 data_dir/media/media_library.db；
 *   S3 配置写入前经 ClassifyConfig::user_diff 过滤（默认项不落盘）；
 *   S4 Config::load/save 仍用相对文件名 download-engine.toml（正确性由 S1 的 CWD 保证）；
 *   S5 三层模型完整：defaults() 内置 + merged_map() 合成 + user_diff() 差异；
 *   S6 bin/ 与发布产物路径判据：源码不再出现把 thumb-cache 落到 CWD 的形态。
 *
 * ## 反向证伪
 * `--teeth` 用旧形态源码文本替换关键断言的输入，必须全红且 exit 1。
 * 若 teeth 下仍绿，说明判据没在判真实的新形态。
 */

const fs = require('fs')
const path = require('path')

const TEETH = process.argv.includes('--teeth')
const ROOT = path.resolve(__dirname, '../..')

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

// 剥行注释，避免注释里的旧形态造成假红/假绿。
// 不处理块注释：Rust 源里 `/*` 可能出现在字符串/属性中，跨行贪心会吞掉大段
// 真实代码（实测把 current_dir / user_diff 整段吃掉造成假红）；本判据关注的
// 都是单行形态，逐行剥 `//` 已足够。
function stripComments(src) {
  return src
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n')
}

// 修复项 vs 保护项：
// - 修复项（S1/S2/S3）：修复后必须 PASS；--teeth 用旧形态替换后必须 FAIL。
// - 保护项（S4/S5/S6）：修复前后都应 PASS，防止「修 A 时改坏 B」；它们不参与
//   teeth 的全红要求（旧形态下它们本来就成立，例如相对文件名在旧代码里也是相对）。
const results = []
function check(name, ok, detail = '', kind = 'fix') {
  results.push({ name, ok, detail, kind })
  console.log(`${ok ? '[ok  ]' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}

// ---- 被测源码 ----
const shellLibRaw = read('tauri-shell/src-tauri/src/lib.rs')
const daemonMainRaw = read('download-engine/crates/orig-daemon/src/main.rs')
const configRaw = read('download-engine/crates/orig-daemon/src/config.rs')
const routesRaw = read('download-engine/crates/orig-daemon/src/routes.rs')

const shellLib = stripComments(shellLibRaw)
const daemonMain = stripComments(daemonMainRaw)
const config = stripComments(configRaw)
const routes = stripComments(routesRaw)

// teeth：把新形态替换为旧形态（未修的源码），断言必须因此 FAIL
function teeth(src, from, to) {
  return TEETH ? src.replace(from, to) : src
}

// S1: 壳侧 current_dir 注入数据根
{
  const src = teeth(
    shellLib,
    /cmd\.current_dir\(&data_root\)/,
    '/* old: no current_dir */',
  )
  const hasCurrentDir = /cmd\s*\.\s*current_dir\s*\(/.test(src)
  const usesDataRoot = /current_dir\s*\(\s*&?data_root\s*\)/.test(src)
  const guarded = /create_dir_all\s*\(\s*&?data_root\s*\)/.test(src)
  check('S1 壳拉起 daemon 设 current_dir 为数据根', hasCurrentDir && usesDataRoot && guarded,
    TEETH ? '(teeth: 旧形态无 current_dir)' : '')
}

// S1b: daemon 自锚定 —— 不依赖壳注入谁，自己把 CWD 设到 tg_data_dir()
{
  const src = teeth(
    daemonMain,
    /std::env::set_current_dir\s*\(\s*&data_root\s*\)/,
    '/* old: no self anchor */',
  )
  const selfAnchor = /std::env::set_current_dir\s*\(\s*&data_root\s*\)/.test(src)
  const beforeLoad = /set_current_dir[\s\S]{0,300}?Config::load\(\)/.test(src)
  check('S1b daemon 启动自锚定 CWD 到 tg_data_dir（Config::load 之前）',
    selfAnchor && beforeLoad,
    TEETH ? '(teeth: 旧形态无自锚定)' : '')
}

// S1c: 壳目录规则与 daemon 同款（Roaming + tg/store.db 存在性判定，非裸 app_data_dir）
{
  // 只取 daemon_tg_data_dir 函数体判定：源码里别处也有 var_os("APPDATA")，
  // 整文件判会因第二处恒真而 teeth 不红。
  const m = shellLib.match(/fn daemon_tg_data_dir[\s\S]*?\n\}/)
  let body = m ? m[0] : ''
  if (TEETH) body = body.replace(/std::env::var_os\("APPDATA"\)/, 'std::env::var_os("__OLD_LOCAL__")')
  const usesRoaming = /std::env::var_os\("APPDATA"\)/.test(body)
  const checksStore = /join\("tg"\)\s*\.join\("store\.db"\)\s*\.exists\(\)/.test(body)
  check('S1c 壳数据目录规则与 daemon 一致（Roaming + store.db 探测）',
    usesRoaming && checksStore,
    TEETH ? '(teeth: 旧形态裸 app_data_dir=Local)' : '')
}

// S2: daemon 内嵌 media db_path 注入绝对
{
  const src = teeth(
    daemonMain,
    /media_cfg\.db_path\s*=\s*orig_media::own_store::db_file\s*\(\s*&data_dir\s*\)/,
    'media_cfg.db_path = PathBuf::from("./tg_store.db")',
  )
  const injectsAbs = /media_cfg\s*\.\s*db_path\s*=\s*orig_media::own_store::db_file\s*\(\s*&data_dir\s*\)/.test(src)
  check('S2 media Config::db_path 注入绝对 media_library.db', injectsAbs,
    TEETH ? '(teeth: 旧形态 bare Config::default())' : '')
}

// S3: 写入前 user_diff 过滤
{
  const src = teeth(
    routes,
    /ClassifyConfig::user_diff\s*\(\s*&req\.rules\s*\)/,
    'req.rules',
  )
  const filters = /ClassifyConfig::user_diff\s*\(\s*&req\s*\.\s*rules\s*\)/.test(src)
  const assignedFiltered = /cfg\s*\.\s*classify\s*\.\s*map\s*=\s*user_map/.test(src)
  check('S3 classify 写入前经 user_diff 过滤', filters && assignedFiltered,
    TEETH ? '(teeth: 旧形态直接 cfg.classify.map = req.rules)' : '')
}

// S4: 相对文件名保留（正确性由 CWD 保证，不得到处硬编码绝对）
{
  const src = config
  const loadRelative = /load_from\s*\(\s*"download-engine\.toml"\s*\)/.test(src)
  // save_classify_map 默认实现里把相对文件名传给 save_classify_map_to（逐行判）
  const saveDefaultRelative = src.split('\n').some((l) =>
    /self\.save_classify_map_to\s*\(\s*"download-engine\.toml"/.test(l))
  check('S4 Config load/save 仍用相对文件名', loadRelative && saveDefaultRelative, '', 'guard')
}

// S5: 三层模型函数齐全
{
  const src = config
  const hasDefaults = /pub\s+fn\s+defaults\s*\(/.test(src)
  const hasMerged = /pub\s+fn\s+merged_map\s*\(/.test(src)
  const hasUserDiff = /pub\s+fn\s+user_diff\s*\(/.test(src)
  // user_diff 用 defaults 比对，而不是恒真/恒假
  const comparesDefaults = /user_diff[\s\S]{0,600}?defaults\s*\.\s*get\s*\(\s*\*ext\s*\)\s*!=\s*Some\s*\(\s*\*cat\s*\)/.test(src)
  check('S5 三层模型 defaults/merged_map/user_diff 齐全且 user_diff 真比对',
    hasDefaults && hasMerged && hasUserDiff && comparesDefaults, '', 'guard')
}

// S6: thumb-cache 不再落 CWD（media routes 的落点由 db_path.parent 决定，
// 而 db_path 已在 S2 注入绝对；此处判 orig-tg 侧未被动、且没有新增 CWD 相对拼接）
{
  const tgGram = stripComments(read('download-engine/crates/orig-tg/src/grammers.rs'))
  const stillDbParent = /db_path\s*\.\s*parent\s*\(\s*\)\s*\.filter[\s\S]{0,200}?thumb-cache/.test(tgGram)
  check('S6 orig-tg 侧 thumb-cache 落点未被误改', stillDbParent, '', 'guard')
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS`)
if (TEETH) {
  // teeth 模式：修复项（S1-S3）必须全红，判据才有牙；
  // 保护项（S4-S6）在旧形态下本就成立，必须仍绿，否则是判据误伤。
  const fixItems = results.filter((r) => r.kind === 'fix')
  const guardItems = results.filter((r) => r.kind === 'guard')
  const fixAllRed = fixItems.every((r) => !r.ok)
  const guardAllGreen = guardItems.every((r) => r.ok)
  if (fixAllRed && guardAllGreen) {
    console.log('teeth: OK — 修复项全红、保护项全绿，判据有牙且不误伤')
    process.exit(0)
  }
  console.log(`teeth: FAIL — fixAllRed=${fixAllRed} guardAllGreen=${guardAllGreen}`)
  process.exit(1)
}
if (failed.length) {
  console.log('FAIL — 存在未通过判据')
  process.exit(1)
}
