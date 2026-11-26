---
status: enforced（已裁定，2026-11-26 落地；BUG-1182 选 A）
scope: 全仓所有 verify 入口（tauri-shell/verify/**/*.cjs|mjs、download-engine/verify/**、scripts/verify_*.py 中依赖外部端口/依赖的脚本）
date: 2026-11-26
enforced-by: BUG-1182；共享实现 tauri-shell/verify/lib/preflight.cjs；自检 verify_bug1182_preflight.cjs
ref: tauri-shell/verify/lib/preflight.cjs；tauri-shell/verify/verify_bug1182_preflight.cjs；AGENTS.md §门禁表
---

# 验收前置条件标准：环境不可达判 SKIP，不判产品 FAIL

> **立项原因（BUG-1182）**：同一份代码、同一套断言，在没起 dev 栈的机器上跑 verify 得到一片红，
> 在起了栈的机器上全绿。红的真正来源是「端口没人监听 / 依赖没就绪」，不是产品缺陷。
> 这种红把两类失败混为一谈：真回归被环境噪声淹没，环境缺口又被当成产品 BUG 登记。
> 本标准把「环境 precondition」从「产品 assertion」中拆开：**环境没准备好，脚本不表态**。

## 1. 三条铁律

1. **先探后断言**：任何依赖外部端口或依赖的 verify 脚本，入口处必须先探测所需端点；
   探测失败不得进入业务断言段。
2. **不可达即 SKIP + exit 0**：探不到依赖时，stdout 打印且只打印一行
   `SKIP <env>: <url> unreachable`，然后正常结束（退出码 0）。
   - `<env>` 是环境标签（如 `dev-stack`）；未指定时取 URL 的 `host:port`。
   - `<url>` 是第一个不可达的端点原文。
   - 不可达**不是** PASS：产品断言计数仍为 0，绝不写「PASS n/n」。
3. **只有环境就绪后的断言失败才 FAIL**：探测通过后才允许执行业务断言；断言失败
   打 `FAIL` 并 exit 1。反向证伪（teeth）段无论环境如何都必须真的判红、exit 1。

## 2. 判定矩阵

| 环境 | 业务断言 | 结论 | 输出 | exit |
|---|---|---|---|---|
| 不可达 | 未执行 | SKIP | `SKIP dev-stack: http://127.0.0.1:5180/ unreachable` | 0 |
| 就绪 | 全过 | PASS | `[verify] PASS — <主题> n/n` | 0 |
| 就绪 | 有失败 | FAIL | `[verify] FAIL — ...` | 1 |
| 任意 | teeth 段变异被检出 | FAIL | `[verify] FAIL — ...` | 1 |

**禁止**把 SKIP 计入「产品断言通过数」；**禁止**用 SKIP 掩盖 teeth 段的失败。

## 3. 统一实现（唯一真源）

`tauri-shell/verify/lib/preflight.cjs`（零第三方依赖，与 `lib/cdp.cjs` 同风格）：

```js
const { preflight, preflightAll, requireOrSkip, formatSkip } = require('./lib/preflight.cjs')

async function main() {
  const pf = await requireOrSkip(
    ['http://127.0.0.1:5180/', 'http://127.0.0.1:19786/api/config'],
    { env: 'dev-stack' },
  )
  if (!pf.reachable) return   // 入口已打印 SKIP，main 正常返回 ⇒ exit 0
  // ……原有业务断言一字不改……
}
```

- `preflight(url, opts)` → `{ ok, url, env, status, elapsedMs, error, reason, skipped }`。
  超时 / 连接拒绝 / DNS 失败 ⇒ `ok=false`；任何 HTTP 响应（含 4xx/5xx）都算「端口在听」⇒ `ok=true`。
- `preflightAll(urls, opts)` → 聚合结果；第一个不可达端点记为 `failedUrl`。
- `requireOrSkip(urls, opts)` → 按第 1 条打印 SKIP 行，返回聚合结果给调用方。
- 超时默认来自 `ORIG_VERIFY_PREFLIGHT_TIMEOUT_MS`（缺省 1500ms），可被 `opts.timeoutMs` 覆盖。

## 4. 反向证伪（teeth，必须有牙）

自检脚本 `verify_bug1182_preflight.cjs` 至少覆盖：

1. 端点不可达 + 带 preflight ⇒ SKIP、exit 0、产品断言数 0；
2. 端点就绪 + 带 preflight ⇒ 继续执行业务断言、PASS、exit 0；
3. **teeth**：同一不可达端点**拿掉 preflight** ⇒ 业务断言抛错、FAIL、exit 1
   —— 证明 preflight 不是恒绿护身符；
4. `--expect-*` 自检钩子本身也要双向验证（期望与实际相反时必须判红）。

自检证据落 `verify_shots/bug1182-preflight/`，含真实 PASS/FAIL 计数、每条命令的退出码与 stdout 摘录。

## 5. 迁移约定

- 存量脚本迁移只改入口几行（引入 `requireOrSkip` + `if (!pf.reachable) return`），
  **不改业务断言、不改阈值、不改证据路径**。
- 依赖来自 env 的脚本（如 `APP_URL` / `DAEMON_PORT`）必须用解析后的真实 URL 探，
  不得探测硬编码兜底值来「假绿」。
- 纯离线脚本（自带 HTTP/内存夹具、无外部依赖）不需要 preflight，但 teeth 段仍必须存在。

## 6. 常见反模式（禁止）

| 反模式 | 为什么错 |
|---|---|
| 把连接异常 catch 后当 PASS | 环境缺口被洗成产品绿灯 |
| 把 `status=0` / 空数据当「产品没数据」继续断言 | 与 BUG-1182 现场同源，误判产品缺陷 |
| SKIP 时仍打印 `PASS 0/0` | 0 条断言不是「全部通过」 |
| 用固定 `sleep 3s` 代替探测 | 慢机器上仍不稳，且掩盖真实依赖缺口 |
| teeth 段也先 SKIP 掉 | 等于没有反向证伪，恒绿 |
