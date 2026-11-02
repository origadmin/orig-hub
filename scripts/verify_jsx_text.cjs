#!/usr/bin/env node
/**
 * verify_jsx_text.cjs — JSX 子节点里的「裸文本垃圾」闸门（BUG-674）
 *
 * 背景：`VideoPlayer.tsx` 里写过
 *
 *     /*
 *      * BUG-656：……
 *      *\/
 *     {(isBuffering || ...) && ( ... )}
 *
 * 这段在 JSX **子节点位置**是**文本节点**，不是注释 —— React 把它当字符串子节点
 * 原样渲染，于是整段 `/* * BUG-656 … *\/` 出现在播放页上。`tsc --noEmit` 与
 * `vite build` 都不会报错，因为它在语法上完全合法（一个字符串子节点而已），
 * 所以任何「构建通过」都不能证明页面上没有这种东西。
 *
 * JSX 里写注释必须用 `{/* … *\/}`（花括号包起来 = JS 表达式里的注释）。
 *
 * 判据：`tauri-shell/src/**\/*.tsx` 的 AST 里不存在「文本子节点含 `/*` 或 `*\/`」。
 * 用 TypeScript 自己的解析器判定，不做正则猜测 —— 正则分不清「JSX 子节点」与
 * 「语句位置」，语句位置的块注释是合法的、天天在写。
 *
 * 用法：
 *   node scripts/verify_jsx_text.cjs             # 检查，命中即 exit 1
 *   node scripts/verify_jsx_text.cjs --self-test # 自检：造一个反例必须被抓到
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'tauri-shell', 'src');
const TS_PATH = path.join(ROOT, 'tauri-shell', 'node_modules', 'typescript');

function loadTs() {
  try {
    return require(TS_PATH);
  } catch (e) {
    console.error(`[verify_jsx_text] 找不到 typescript（${TS_PATH}）：先在 tauri-shell 里 npm i`);
    process.exit(2);
  }
}

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'dist') continue;
      walk(p, out);
    } else if (ent.isFile() && (ent.name.endsWith('.tsx') || ent.name.endsWith('.jsx'))) {
      out.push(p);
    }
  }
  return out;
}

/** 返回 [{file, line, col, snippet}] */
function scan(ts, file) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const hits = [];
  const visit = (node) => {
    // JsxText = JSX 子节点里的纯文本，最终会被渲染成页面上的字符串
    if (node.kind === ts.SyntaxKind.JsxText) {
      const raw = node.getText(sf);
      if (raw.includes('/*') || raw.includes('*/')) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push({
          file,
          line: pos.line + 1,
          col: pos.character + 1,
          snippet: raw.trim().split(/\r?\n/).slice(0, 2).join(' ').slice(0, 90),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function selfTest(ts) {
  const bad = `export function A() {
  return (
    <div>
      /* BUG-000：这条注释会显示在页面上 */
      <span>ok</span>
    </div>
  );
}
`;
  const good = `export function B() {
  /* 语句位置的块注释完全合法，不该被抓 */
  return (
    <div>
      {/* BUG-000：这样写才对 */}
      <span>ok</span>
    </div>
  );
}
`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsxtext-'));
  const badFile = path.join(dir, 'Bad.tsx');
  const goodFile = path.join(dir, 'Good.tsx');
  fs.writeFileSync(badFile, bad);
  fs.writeFileSync(goodFile, good);
  const badHits = scan(ts, badFile);
  const goodHits = scan(ts, goodFile);
  fs.rmSync(dir, { recursive: true, force: true });
  const ok = badHits.length === 1 && goodHits.length === 0;
  console.log(
    `[self-test] 反例命中 ${badHits.length}（期望 1）/ 正例命中 ${goodHits.length}（期望 0）=> ${ok ? 'PASS' : 'FAIL'}`
  );
  if (!ok) process.exit(1);
}

function main() {
  const ts = loadTs();
  if (process.argv.includes('--self-test')) {
    selfTest(ts);
    return;
  }
  if (!fs.existsSync(SRC)) {
    console.error(`[verify_jsx_text] 目录不存在：${SRC}`);
    process.exit(2);
  }
  const files = walk(SRC, []);
  const hits = files.flatMap((f) => scan(ts, f));
  if (hits.length === 0) {
    console.log(`[verify_jsx_text] OK — ${files.length} 个 jsx/tsx 文件，文本子节点里无注释残渣`);
    return;
  }
  console.error(`[verify_jsx_text] FAIL — ${hits.length} 处裸注释会被渲染成页面文本：`);
  for (const h of hits) {
    console.error(`  ${path.relative(ROOT, h.file)}:${h.line}:${h.col}  ${h.snippet}`);
  }
  console.error('  修法：JSX 子节点里的注释写成 {/* … */}（花括号），不要写裸 /* … */。');
  process.exit(1);
}

main();
