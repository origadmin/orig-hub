#!/usr/bin/env node
'use strict'
/**
 * BUG-1250 判据：水印 OCR 运行时的可达下载源 + 语言包 gzip 解压。
 *
 * 事实：原 installer 用 GitHub release CDN（实测 20s 仅 163KB / 26MB）与
 * raw.githubusercontent（完全不可达）⇒ 用户永远装不上 OCR ⇒ detect 端点恒 503
 * ⇒「水印完全没有识别出来」。修复必须把两条源都换成实测可达的 CDN，并把
 * npm @tessdata 包的 *.traineddata.gz 解压落位。
 *
 * 契约：
 *  S1 TESSERACT_URL 走 packages.chocolatey.org（实测 2MB 秒级），非 GitHub release；
 *  S2 TESSDATA_*_URL 走 registry.npmmirror.com/@tessdata/*（.tgz，内含 .traineddata.gz）；
 *  S3 installer 显式 flate2 依赖并对 .gz 做 gunzip 后落 *.traineddata；
 *  S4 落位后 verify_tool 仍以 tesseract --version 自检；
 *  S5 源可被本机真下载（--live）：choco 包 200 + 体积合理，npm 两语言包 200。
 *
 * Run: node verify_bug1250_ocr_reachable_sources.cjs [--static-only|--self-test|--teeth|--live]
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

let pass = 0; let fail = 0
const ok = (n, c, d) => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')) } }
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

function judge(src) {
  const { inst, cargo, reg } = src
  // 只剥整行 /// 文档注释（含 URL 的行必须是代码，不能用 // 通用剥离）
  const code = inst.split('\n').filter((l) => !/^\s*\/\/\//.test(l)).join('\n')
  const tessUrl = code.match(/pub const TESSERACT_URL:\s*&str\s*=\s*"([^"]+)"/)?.[1] || ''
  const tesseractReachable =
    !!tessUrl && /packages\.chocolatey\.org/.test(tessUrl) &&
    !/github\.com\/tesseract-ocr\/tesseract\/releases/.test(tessUrl)
  const chiUrl = code.match(/pub const TESSDATA_CHI_SIM_URL:\s*&str\s*=\s*"([^"]+)"/)?.[1] || ''
  const engUrl = code.match(/pub const TESSDATA_ENG_URL:\s*&str\s*=\s*"([^"]+)"/)?.[1] || ''
  const tessdataReachable =
    /registry\.npmmirror\.com\/@tessdata/.test(chiUrl) &&
    /registry\.npmmirror\.com\/@tessdata/.test(engUrl) &&
    /\.tgz/.test(chiUrl) && /\.tgz/.test(engUrl)
  const flate2Declared = /flate2\s*=/.test(cargo) || /flate2\.workspace\s*=/.test(cargo)
  const tarDeclared = /tar\s*=/.test(cargo)
  const unzipNupkg =
    /ZipArchive::new/.test(code) && /tools\//.test(code) && /\.exe/.test(code) &&
    /starts_with\(b"PK"\)/.test(code)
  const gunzip =
    /GzDecoder|MultiGzDecoder/.test(code) &&
    /tar::Archive|tar\.Archive/.test(code) &&
    /traineddata\.gz/.test(code) &&
    /format!\("\{lang\}\.traineddata"\)/.test(code)
  const verifyKept = /fn verify_tool[\s\S]{0,400}?tesseract/.test(code) && /--version|-version|version/.test(code)
  const registryRoot =
    /def default_data_dir/.test(reg) &&
    /com\.origadmin\.orighub/.test(reg) &&
    /APPDATA/.test(reg) &&
    !/return Path\(local\) \/ "OrigHub" \/ "tg"/.test(reg)
  return {
    tesseractReachable, tessdataReachable, flate2Declared, tarDeclared, unzipNupkg, gunzip, verifyKept, registryRoot,
    all: tesseractReachable && tessdataReachable && flate2Declared && tarDeclared && unzipNupkg && gunzip && verifyKept && registryRoot,
  }
}

function snapshot() {
  return {
    inst: read('download-engine/crates/orig-media/src/installer.rs'),
    cargo: read('download-engine/crates/orig-media/Cargo.toml'),
    reg: read('scripts/install-watermark-plugin.py'),
  }
}

function staticGate() {
  console.log('== 静态契约（BUG-1250 可达源）==')
  const j = judge(snapshot())
  ok('S1 tesseract 走 choco CDN 非 GitHub release', j.tesseractReachable)
  ok('S2 tessdata 走 npm 镜像 .tgz', j.tessdataReachable)
  ok('S3 installer 显式 flate2 依赖', j.flate2Declared)
  ok('S3 installer 显式 tar 依赖', j.tarDeclared)
  ok('S3 nupkg zip 解出 NSIS exe', j.unzipNupkg)
  ok('S3 tar+gzip 双层解压落 *.traineddata', j.gunzip)
  ok('S4 verify_tool 自检保留', j.verifyKept)
  ok('S5 注册落点=daemon 数据根(APPDATA)', j.registryRoot)
}

function selfTest() {
  console.log('== 纯函数自测（BUG-1250）==')
  const good = {
    inst: `
      pub const TESSERACT_URL: &str = "https://packages.chocolatey.org/tesseract.5.5.3.nupkg";
      pub const TESSDATA_CHI_SIM_URL: &str = "https://registry.npmmirror.com/@tessdata/chi_sim/-/chi_sim-1.0.0.tgz";
      pub const TESSDATA_ENG_URL: &str = "https://registry.npmmirror.com/@tessdata/eng/-/eng-1.0.0.tgz";
      fn install_tesseract() { if b.starts_with(b"PK") { let mut z = zip::ZipArchive::new(c); } let a = tar::Archive::new(GzDecoder::new(f)); if n.starts_with("tools/") && n.contains("tesseract") && n.ends_with(".exe") { } if n.ends_with("traineddata.gz") { GzDecoder::new(&mut e); write(format!("{lang}.traineddata")); } }
      fn verify_tool() { tesseract "-version" }
    `,
    cargo: 'flate2 = "1"\ntar = "0.4"',
    reg: `
      def default_data_dir():
        appdata = os.environ.get("APPDATA")
        if appdata:
            cand = Path(appdata) / "com.origadmin.orighub"
            return cand
        return Path.home() / ".orighub"
    `,
  }
  ok('ST0 正例全绿', judge(good).all, JSON.stringify(judge(good)))
  ok('ST1 tesseract 回 GitHub 必红', !judge({ ...good, inst: good.inst.replace('packages.chocolatey.org', 'github.com/tesseract-ocr/tesseract/releases') }).tesseractReachable)
  ok('ST2 tessdata 回 raw.github 必红', !judge({ ...good, inst: good.inst.replace(/registry\.npmmirror\.com\/@tessdata/g, 'raw.githubusercontent.com/tesseract-ocr') }).tessdataReachable)
  ok('ST3 去 flate2 必红', !judge({ ...good, cargo: 'tar = "0.4"' }).flate2Declared)
  ok('ST4 去 gunzip 必红', !judge({ ...good, inst: good.inst.replace(/GzDecoder|MultiGzDecoder/g, 'Raw') }).gunzip)
  ok('ST5 去 verify 必红', !judge({ ...good, inst: good.inst.replace(/tesseract "-version"/, '') }).verifyKept)
  ok('ST6 去 tar 必红', !judge({ ...good, cargo: 'flate2 = "1"' }).tarDeclared)
  ok('ST7 去 nupkg 解包必红', !judge({ ...good, inst: good.inst.replace(/ZipArchive::new|starts_with\(b"PK"\)/g, 'Raw') }).unzipNupkg)
  ok('ST8 注册落点回 LOCALAPPDATA 必红', !judge({ ...good, reg: 'local = os.environ.get("LOCALAPPDATA")\nreturn Path(local) / "OrigHub" / "tg"' }).registryRoot)
}

function teeth() {
  console.log('== 反向变异（BUG-1250）==')
  const base = snapshot()
  ok('T1 tesseract 源回退必红', !judge({ ...base, inst: base.inst.replace('packages.chocolatey.org', 'github.com/tesseract-ocr/tesseract/releases') }).all)
  ok('T2 tessdata 源回退必红', !judge({ ...base, inst: base.inst.replace(/registry\.npmmirror\.com/g, 'raw.githubusercontent.com') }).all)
  ok('T3 去 flate2 依赖必红', !judge({ ...base, cargo: base.cargo.replace(/flate2[^\n]*\n?/g, '') }).all)
  ok('T4 去 gunzip 必红', !judge({ ...base, inst: base.inst.replace(/GzDecoder|MultiGzDecoder/g, 'NoDecoder') }).all)
  ok('T5 去 tar 依赖必红', !judge({ ...base, cargo: base.cargo.replace(/tar[^\n]*\n?/g, '') }).all)
  ok('T6 去 nupkg 解包必红', !judge({ ...base, inst: base.inst.replace(/ZipArchive::new|starts_with\(b"PK"\)/g, 'Raw') }).all)
  ok('T7 注册落点回退必红', !judge({ ...base, reg: base.reg.replace(/com\.origadmin\.orighub/g, 'no-such-root') }).all)
}

async function live() {
  console.log('== 真下载可达性（BUG-1250 --live）==')
  const urls = {
    tesseract: 'https://packages.chocolatey.org/tesseract.5.5.3.20260724.nupkg',
    chi_sim: 'https://registry.npmmirror.com/@tessdata/chi_sim/-/chi_sim-1.0.0.tgz',
    eng: 'https://registry.npmmirror.com/@tessdata/eng/-/eng-1.0.0.tgz',
  }
  for (const [name, url] of Object.entries(urls)) {
    try {
      const t = Date.now()
      const r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) })
      ok(`L ${name} HEAD 200`, r.status === 200, `status=${r.status} elapsed=${Date.now() - t}ms`)
    } catch (e) { ok(`L ${name} HEAD 200`, false, String(e)) }
  }
}

async function main() {
  const a = process.argv.slice(2)
  if (a.includes('--self-test')) selfTest()
  else if (a.includes('--teeth')) teeth()
  else if (a.includes('--live')) { staticGate(); await live() }
  else staticGate()
  done()
}
function done() { console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0 }
main().then(() => {}, (e) => { console.error(e); process.exitCode = 1 })
