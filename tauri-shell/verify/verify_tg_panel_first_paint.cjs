'use strict'

/**
 * verify_tg_panel_first_paint.cjs — TG 面板首帧即有内容（M14）。
 *
 * 用户 2026-12-02 原话：「Telegram插件加载缓慢问题确认,我印象中加载应该是异步的,
 * 点击就应该显示所有之前的内容. 但是当前点击是卡死的.」
 *
 * 已确认链路（源码 + 真栈规模）：
 *   ① `MainLayout` 条件渲染 `view === 'tg' ? <TgPanel/> : …` ⇒ 每次切回 TG 都是
 *      **全新挂载**，组件 state 全部归零；
 *   ② 旧数据 effect 首行 `if (!alive) return`，而 `alive` 初值 false ⇒ 必须先等
 *      `tgHealth()` 往返成功才开始拉数据，这段时间**一个请求都不发、界面纯空白**；
 *   ③ `fetchDialogs` 每页 200、最多 10 页**串行**；真栈 `dialog_cache` 538 个频道
 *      ⇒ 3 次往返。面板内既有注释记录冷启动首屏 4–19s。
 * 三段串起来，用户读作「点击卡死」。
 *
 * 修法：
 *   A. 频道/分组/监控列表三个 state 用**模块级 last-known** 初始化 ⇒ 第一帧就有内容；
 *   B. 数据 effect 不再以 `alive` 为门槛（健康检查只决定是否出故障卡，不决定能否读缓存）。
 *
 * 用法：node tauri-shell/verify/verify_tg_panel_first_paint.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'TgPanel.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 数据加载入口（BUG-1251 后 = `loadOpenSnapshot()` + 触发它的 effect）。
 *
 * 旧判据找 `const cached = await fetchDialogs(false)` 所在的 useEffect；BUG-1251 把
 * 打开面板的五份只读回读收进一个 `useCallback`，effect 只负责调用它。判据跟着结构走，
 * 但断言的语义不变：**首帧不等 health 往返，且 effect 真实触发回读**。
 */
function dataEffect(code) {
  const at = code.indexOf('const loadOpenSnapshot = useCallback')
  if (at < 0) return null
  const trigger = code.indexOf('void loadOpenSnapshot()', at)
  if (trigger < 0) return null
  const start = code.lastIndexOf('useEffect(', trigger)
  if (start < at) return null
  return code.slice(at, trigger + 'void loadOpenSnapshot()'.length)
}

function inspect(code) {
  const eff = dataEffect(code)
  return {
    eff,
    hasSnapshotVars:
      /let lastKnownChannels: TgChannel\[\] = \[\]/.test(code) &&
      /let lastKnownFolders: TgFolder\[\] = \[\]/.test(code) &&
      /let lastKnownMonitored: TgMonitoredChannel\[\] = \[\]/.test(code),
    initFromSnapshot:
      /useState<TgChannel\[\]>\(\(\) => lastKnownChannels\)/.test(code) &&
      /useState<TgFolder\[\]>\(\(\) => lastKnownFolders\)/.test(code) &&
      /useState<TgMonitoredChannel\[\]>\(\(\) => lastKnownMonitored\)/.test(code),
    writesChannels: /lastKnownChannels = next/.test(code),
    writesMonitored: /lastKnownMonitored = m/.test(code),
    writesFolders: /lastKnownFolders = f/.test(code),
    aliveGate: Boolean(eff && /if \(!alive\) return/.test(eff)),
    ok:
      /let lastKnownChannels: TgChannel\[\] = \[\]/.test(code) &&
      /useState<TgChannel\[\]>\(\(\) => lastKnownChannels\)/.test(code) &&
      /useState<TgFolder\[\]>\(\(\) => lastKnownFolders\)/.test(code) &&
      /useState<TgMonitoredChannel\[\]>\(\(\) => lastKnownMonitored\)/.test(code) &&
      /lastKnownChannels = next/.test(code) &&
      /lastKnownMonitored = m/.test(code) &&
      /lastKnownFolders = f/.test(code) &&
      Boolean(eff) &&
      !/if \(!alive\) return/.test(eff),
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

check('存在三个模块级 last-known 快照', got.hasSnapshotVars)
check('频道 state 由快照初始化（首帧即有内容）', /useState<TgChannel\[\]>\(\(\) => lastKnownChannels\)/.test(code))
check('分组 state 由快照初始化', /useState<TgFolder\[\]>\(\(\) => lastKnownFolders\)/.test(code))
check('监控列表 state 由快照初始化', /useState<TgMonitoredChannel\[\]>\(\(\) => lastKnownMonitored\)/.test(code))
check('三个写入口都回写快照（切回不看到旧值）', got.writesChannels && got.writesMonitored && got.writesFolders)
check('数据加载 effect 存在', got.eff !== null)
check('数据加载不再以 alive 为门槛（不等 health 往返）', got.aliveGate === false)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '把 alive 门槛装回数据回读入口',
    (s) =>
      s.replace(
        'if (tgBroken || openSnapshotLoadedRef.current) return',
        'if (!alive) return\n    if (tgBroken || openSnapshotLoadedRef.current) return',
      ),
  ],
  [
    '把频道 state 改回空数组初始化',
    (s) => s.replace('useState<TgChannel[]>(() => lastKnownChannels)', 'useState<TgChannel[]>([])'),
  ],
  [
    '删掉频道快照回写',
    (s) => s.replace('lastKnownChannels = next\n', ''),
  ],
  [
    '删掉打开快照的 effect 触发',
    (s) => s.replace('void loadOpenSnapshot()', 'void Promise.resolve()'),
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
