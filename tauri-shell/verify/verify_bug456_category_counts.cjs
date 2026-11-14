/**
 * BUG-456 验收（文件管理侧栏分类状态数字）。
 *
 * 缺陷：侧栏分类子项只渲染 label，`counts` 里**没有 per-category 计数字段** ——
 * 数字没有真源，自然无处可显。修法不是「侧栏自己数一遍」（那违反 BUG-125/BUG-133
 * 「徽标数必须与域面板同源」），而是让域面板把它与分类视图**同一真源**的计数上报。
 *
 * 断言分两类：
 *   - 运行时：`GET /api/media/stats`（orig-tg）必须给出 `videos/photos/audios`，
 *     BUG-999 之后还要给出 `files`（doc/archive/other 共用）与 `favorites`；
 *   - 结构：上报链路（`MediaLibraryPanel` → `MainLayout` → `Sidebar`）三处接线齐全，
 *     且侧栏渲染点读的是上报值而不是另算；**所有计数槽 presence 判据必须是
 *     `typeof x === 'number'`**（BUG-999：0 也渲染，缺键才不渲染），并带反向变异验牙。
 *
 *   node tauri-shell/verify/verify_bug456_category_counts.cjs   （默认打 19786）
 */
const fs = require('fs')
const path = require('path')

/**
 * 基址必须是 **orig-daemon（19786）**，不是 orig-tg（19787）—— BUG-805 铁律：
 * 媒体库端点在 daemon 侧。此前默认 `19787` 会让 U1/U2 全部吃 404 ⇒ 运行时断言
 * 只剩「脚本自己 FAIL」，真栈跑绿了也是假绿（或恒红到被忽略）。
 */
const DAEMON = process.env.DAEMON_URL || 'http://127.0.0.1:19786'
const REPO = path.resolve(__dirname, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, 'tauri-shell', 'src', p), 'utf8')

let failed = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`)
  if (!ok) failed++
}

async function main() {
  // ---- 运行时：分类计数真源存在 ----
  let stats = null
  try {
    const r = await fetch(`${DAEMON}/api/media/stats`)
    stats = r.ok ? await r.json() : null
  } catch {
    stats = null
  }
  check('U1 /api/media/stats 可达', !!stats, stats ? JSON.stringify({ items: stats.items }) : `DAEMON_URL=${DAEMON}`)
  if (stats) {
    const hasAll = ['videos', 'photos', 'audios'].every((k) => typeof stats[k] === 'number')
    check(
      'U2 真源含 per-kind 计数（videos/photos/audios）',
      hasAll,
      `videos=${stats.videos} photos=${stats.photos} audios=${stats.audios}`,
    )
    check(
      'U2b BUG-999：真源含 files（doc/archive/other 共用）与 favorites',
      typeof stats.files === 'number' && typeof stats.favorites === 'number',
      `files=${stats.files} favorites=${stats.favorites}`,
    )
  }

  // ---- 结构：上报链路三处接线 ----
  const panel = read('components/MediaLibraryPanel.tsx')
  check(
    'U3 域面板上报 byCategory（video←videos / image←photos / music←audios）',
    /byCategory\.video\s*=\s*stats\.videos/.test(panel) &&
      /byCategory\.image\s*=\s*stats\.photos/.test(panel) &&
      /byCategory\.music\s*=\s*stats\.audios/.test(panel),
    'MediaLibraryPanel.tsx',
  )
  check(
    'U3b BUG-999：doc/archive/other 三分类共用 stats.files 这一份真源',
    /byCategory\.doc\s*=\s*stats\.files/.test(panel) &&
      /byCategory\.archive\s*=\s*stats\.files/.test(panel) &&
      /byCategory\.other\s*=\s*stats\.files/.test(panel),
    'MediaLibraryPanel.tsx',
  )
  check(
    'U4 计数随真源变化才推（countsKey 含 kind 计数 + files + favorites）',
    /countsKey[\s\S]{0,400}photos[\s\S]{0,400}files[\s\S]{0,400}favorites/.test(panel),
  )

  const layout = read('shell/MainLayout.tsx')
  check('U5 MainLayout 中转 byCategory（不另算）', /byCategory:\s*filesCounts\.byCategory/.test(layout))
  check('U5b MainLayout 中转 favorites（不另算）', /favorites:\s*filesCounts\.favorites/.test(layout))

  const sidebar = read('shell/Sidebar.tsx')
  const renders = (sidebar.match(/counts\.byCategory/g) || []).length
  check('U6 侧栏分类子项读上报值渲染（video 行 + 其余分类行）', renders >= 3, `引用=${renders}`)

  /**
   * BUG-999 判据：**一致性 = 所有计数槽用同一 presence 规则**。
   *
   * 规则必须是「真源类型判定」`typeof x === 'number'`（有真源即渲染，含 0），
   * 不允许卷土重来成真值判断 `x ? …` / `x > 0 ? …` —— 那正是「有的有数字、
   * 有的没有」的成因（0 与缺失被混为一谈）。
   *
   * `falsify()` 把旧写法装回去，确认下面每条判据都真的会红（禁恒绿）。
   */
  const presence = (src) =>
    /typeof counts\.byCategory\?\.video === 'number'/.test(src) &&
    /typeof counts\.byCategory\?\.\[cat\] === 'number'/.test(src) &&
    /typeof counts\.favorites === 'number'/.test(src) &&
    /const Count = \(\{ n \}: \{ n\?: number \}\)/.test(src) &&
    /typeof n === 'number' \?/.test(src)
  const truthy = (src) =>
    /counts\.byCategory\?\.video\s*\?/.test(src) ||
    /counts\.byCategory\?\.\[cat\]\s*\?/.test(src) ||
    /counts\.series > 0\s*\?/.test(src) ||
    /const Count = \(\{ n \}: \{ n: number \}\)/.test(src)

  check('U7 侧栏 presence 判据统一为 typeof number（含 0 也渲染）', presence(sidebar))
  check('U7b 旧真值判据（`? …` / `> 0`）不得残留', !truthy(sidebar))
  check('U8 收藏子项渲染 counts.favorites 真源', /counts\.favorites/.test(sidebar))

  // 反向变异 1：把 video 行的 typeof 判定装回真值判定 ⇒ U7 必红
  const mut1 = sidebar.replace(
    "typeof counts.byCategory?.video === 'number'",
    'counts.byCategory?.video',
  )
  check('U9 反向变异：装回真值判定后 U7 必红', mut1 !== sidebar && !presence(mut1) && truthy(mut1))
  // 反向变异 2：把 Count 的 typeof 装回 n > 0 ⇒ U7 必红
  const mut2 = sidebar.replace('typeof n === \'number\' ?', 'n > 0 ?')
  check('U10 反向变异：Count 装回 n>0 后 U7 必红', mut2 !== sidebar && !presence(mut2))

  console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
  process.exit(failed === 0 ? 0 : 1)
}

main()
