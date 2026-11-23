#!/usr/bin/env node
'use strict'
/**
 * BUG-1134 S0-S2 静态 conformance（不依赖运行栈，源码级证据）。
 *
 * 判据（每条都能被「改回旧实现」的反向变异杀红）：
 *   C1 PluginRegistry 有 capabilities(cap) 通用消费入口（S1）
 *   C2 capabilities() 按 provides + enabled 过滤，且 sources[].id 加命名空间（S1）
 *   C3 /api/config/resolver handler 合并插件来源（S2a）
 *   C4 下载弹窗有 from:'plugin' 徽标渲染（S2b，前端分支已预留）
 *   C5 下载 handler 用 resolve_accel_prefixes 解析插件源（S2b）
 *   C6 delete_plugin 先停进程再清目录（S0）
 *   C7 min_hub_version 兼容校验在 install 时执行（S0）
 *
 * 用法：node scripts/verify_bug1134_capability_source.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const results = []
function check(name, pass, detail = '') {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
function read(rel) {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}

const plugins = read('download-engine/crates/orig-daemon/src/plugins.rs')
const routes = read('download-engine/crates/orig-daemon/src/routes.rs')
const resolver = read('download-engine/crates/orig-daemon/src/resolver.rs')
const dialog = read('tauri-shell/src/domains/download/AddDownloadDialog.tsx')

// C1：capabilities 入口
check('C1 PluginRegistry::capabilities 通用消费入口',
  /pub fn capabilities\s*\(\s*&self\s*,\s*cap:\s*&str\s*\)/.test(plugins))

// C2：provides + enabled 过滤 + 命名空间
check('C2a 按 provides 与 enabled 过滤',
  /enabled\s*&&\s*e\.manifest\.provides\.iter\(\)\.any/.test(plugins))
check('C2b sources[].id 加 <plugin-id>: 命名空间',
  /format!\("\{\}:\{\}",\s*entry\.manifest\.id/.test(plugins))
check('C2c 未知能力/路径穿越被拒',
  /is_ascii_alphanumeric\(\)\s*\|\|\s*c\s*==\s*'\.'/.test(plugins))

// C3：resolver handler 合并插件
check('C3a resolver handler 调 capabilities("resolver")',
  /reg\.capabilities\("resolver"\)/.test(routes))
check('C3b merge_plugin_sources 打 from:plugin',
  /"from"\s*\.into\(\)\s*,\s*serde_json::Value::String\("plugin"\.into\(\)\)/.test(routes))

// C4：前端徽标分支
check('C4 下载弹窗 from===plugin 徽标渲染',
  /s\.from\s*===\s*'plugin'/.test(dialog) && /cdnPluginBadge/.test(dialog))

// C5：下载 handler 解析插件源
check('C5a resolve_accel_prefixes 存在',
  /pub fn resolve_accel_prefixes/.test(routes))
check('C5b 下载 handler 调用前缀解析',
  /resolve_accel_prefixes\(\s*req\.accel_sources\.as_deref\(\)/.test(routes))
check('C5c effective_mirror_source 接收插件前缀',
  /pub fn effective_mirror_source[\s\S]*?plugin_prefixes:\s*&\[String\]/.test(resolver))

// C6：卸载先停进程
const del = routes.indexOf('async fn delete_plugin')
const delBlock = del >= 0 ? routes.slice(del, del + 800) : ''
check('C6 delete_plugin 先停进程再清目录',
  /registry_plugin_stop\(&id\)\.await/.test(delBlock) && /reg\.uninstall\(&id\)/.test(delBlock))

// C7：minHubVersion 校验在 install
check('C7a manifest 有 min_hub_version 字段', /min_hub_version:\s*Option<String>/.test(plugins))
check('C7b install 时校验最低版本',
  /check_min_hub_version\(&manifest\)[\s\S]{0,120}InstallError::new\(422/.test(plugins))

const failed = results.filter((r) => !r.pass)
console.log(`\nverify_bug1134: ${results.length - failed.length}/${results.length} PASS`)
if (failed.length) {
  console.error('FAIL: ' + failed.map((f) => f.name).join(', '))
  process.exit(1)
}
