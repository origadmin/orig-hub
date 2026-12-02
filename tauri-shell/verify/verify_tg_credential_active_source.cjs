'use strict'

/**
 * verify_tg_credential_active_source.cjs — 凭证内置值 / 脱敏 / 空输入语义（M15）。
 *
 * 用户 2026-12-02 原话：「设置这里app_id等不可能为空,有内置的,内置为空运行手动
 * 填写,有数据显示脱敏. 这部分逻辑的设计和实现都有问题」
 *
 * 旧实现 `validateTgCredentials(apiId, apiHash, t)` 完全不看 `source`：
 * 只要后端有内置/已保存凭证（source = build / bundled / user），输入框天然为空
 * （安全纪律：不回显完整值），页面就报「api_id 必须是正整数」「api_hash 不能为空」
 * 并禁用保存 —— 用户看到的是「明明有内置值，界面却说我没配」。
 *
 * 契约（唯一实现）：
 *   · 输入为空 + 已有生效值 ⇒ 合法（留空 = 沿用当前值）；
 *   · 输入为空 + 无生效值   ⇒ 必须填写；
 *   · 输入非空 ⇒ 无论 source 都按输入校验（覆盖场景也要挡非法值）；
 *   · 已有值只以掩码呈现，绝不回显完整 hash；
 *   · 两框都空且已有生效值 ⇒ 保存是空操作，按钮直说「当前已生效」并禁用。
 *
 * 本脚本做源码契约判据；真机交互另由 dev 栈 / GUI 终验。
 *
 * 用法：node tauri-shell/verify/verify_tg_credential_active_source.cjs
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'tauri-shell', 'src', 'components', 'tg', 'TgCredentialPanel.tsx')
const raw = fs.readFileSync(SRC, 'utf8')

function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** 纯校验函数体（从签名到 return 结束）。 */
function validatorBody(code) {
  const at = code.indexOf('export function validateTgCredentials(')
  if (at < 0) return null
  const end = code.indexOf('\n}', at)
  return end > at ? code.slice(at, end) : code.slice(at, at + 1600)
}

function inspect(code) {
  const v = validatorBody(code)
  return {
    v,
    fourArgs: Boolean(v && /source:\s*TgCredentialSource\s*=\s*'none'/.test(v)),
    hasActive: Boolean(v && /hasActive\s*=\s*source\s*!==\s*'none'/.test(v)),
    emptyIdOk: Boolean(v && /\(!id\s*&&\s*hasActive\)/.test(v)),
    emptyHashOk: Boolean(v && /\(!hash\s*&&\s*hasActive\)/.test(v)),
    maskActive: /data-testid="tg-credentials-mask"[\s\S]{0,220}?data-active=\{hasActive \? '1' : '0'\}/.test(code),
    noFullHash: !/value=\{apiHash\}/.test(code) === false && /type="password"/.test(code),
    noopSave: /nothingToSave\s*=\s*hasActive\s*&&\s*!apiId\.trim\(\)\s*&&\s*!apiHash\.trim\(\)/.test(code),
    saveDisabled: /disabled=\{saving \|\| !v\.ok \|\| nothingToSave\}/.test(code),
    ok:
      Boolean(v) &&
      /source:\s*TgCredentialSource\s*=\s*'none'/.test(v) &&
      /hasActive\s*=\s*source\s*!==\s*'none'/.test(v) &&
      /\(!id\s*&&\s*hasActive\)/.test(v) &&
      /\(!hash\s*&&\s*hasActive\)/.test(v) &&
      /data-testid="tg-credentials-mask"[\s\S]{0,220}?data-active=\{hasActive \? '1' : '0'\}/.test(code) &&
      /type="password"/.test(code) &&
      /nothingToSave\s*=\s*hasActive\s*&&\s*!apiId\.trim\(\)\s*&&\s*!apiHash\.trim\(\)/.test(code) &&
      /disabled=\{saving \|\| !v\.ok \|\| nothingToSave\}/.test(code),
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

check('validateTgCredentials 接收 source 参数（默认 none）', got.fourArgs)
check('hasActive = source !== none（内置/随包/用户三种都算已配置）', got.hasActive)
check('api_id 空 + 已有生效值 ⇒ 不报错（留空 = 沿用）', got.emptyIdOk)
check('api_hash 空 + 已有生效值 ⇒ 不报错', got.emptyHashOk)
check('掩码行显式标记 data-active（有值时才说「当前生效」）', got.maskActive)
check('api_hash 仍是 password 输入（不回显完整值）', /type="password"/.test(code))
check('两框都空 + 已有值 ⇒ nothingToSave', got.noopSave)
check('保存按钮在 nothingToSave 时禁用', got.saveDisabled)

console.log(`PASS ${checks}/${checks}`)

// ---- 反向证伪 ----
const teeth = [
  [
    '退回三参数校验（忽略 source）',
    (s) => s.replace('  source: TgCredentialSource = \'none\',\n', ''),
  ],
  [
    '删掉 api_id 的 hasActive 豁免',
    (s) => s.replace("idValid || (!id && hasActive)", 'idValid'),
  ],
  [
    '删掉 api_hash 的 hasActive 豁免',
    (s) => s.replace("hash || (!hash && hasActive)", 'hash'),
  ],
  [
    '让空操作仍可点保存',
    (s) => s.replace('disabled={saving || !v.ok || nothingToSave}', 'disabled={saving || !v.ok}'),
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
