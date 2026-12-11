---
status: decided
topic: media-library
module: engine+plugin
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「OCR方案需要考虑性能,插件化」「ocr方案之前已经讨论完成了」）+ 本轮技术侦察
decided-at: 2026-12-09
landed-in: download-engine/crates/orig-watermark-detect + orig-media/src/installer.rs + scripts/install-watermark-plugin.py（代码层已落地；L4 真栈全链待 OCR 运行时可安装后执行）
superseded-by: —
scope: 解决 BUG-1250 唯一剩余死结——watermark-detect 插件运行时缺失导致检测恒 503；不重新设计 OCR 方案，只落地已定路线 A 的运行时形态
enforced-by: 复用既有 installer 交付形态；宿主只认 provides；插件不写 verdict；零 Node 运行时依赖
ref: BUG-1250；docs/design/specs/feature-watermark-detect-plugin.md（WM6/WM8/WM9）；docs/design/decisions/watermark-detection-plugin-assessment-2026-12-02.md；download-engine/crates/orig-media/src/installer.rs
---

# 水印 OCR 插件运行时（交付形态决断）

## 0. 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| OR1 | **不再抛选择题**：运行时形态已由既有工程事实锁定——复用 `installer.rs` 的「按需下载原生工具到 `%LocalAppData%\OrigHub\bin`」机制（ffmpeg/yt-dlp 先例），不需要用户为 OCR 单独拍板新交付形态 | 本文 §2 / §3 | 用户「不要选择题，要原因/处置/防止决策」 |
| OR2 | **不采用 Node 运行时**：tesseract.js 7 + chi_sim 本机可加载（5.9s），但 bin 无 Node；`entry=node server.js` 在用户环境跑不起来，这是已证死结，不再重试 | 本文 §5 | 2026-12-09 前轮侦察实证 |
| OR3 | **Windows.Media.Ocr 本轮不作为主路径**：当前环境 WinRT `OcrEngine` 类型不可解析，无法做 L4 真栈；留作后续可选 provider，不阻塞已定路线 | 本文 §5 | 2026-12-09 PowerShell 只读侦察 `Unable to find type` |
| OR4 | 插件本体是独立 HTTP service exe，走 `provides=["watermark-detect"]` 注册；宿主按能力拾取，不按插件名分支，不把 OCR 塞进 daemon | 本文 §3 / §4 | WM8/WM9 既有裁定 |

## 1. 问题（不是方案未定，是运行时没落）

宿主链已完整落地（commit `2723dbe6`）：契约、注册表按 `provides` 拾取、雪碧图纯读、聚类、候选落库、
前端候选面板与人工裁定全在。黑名单标识也已闭环（commit `71283f9`）。
但仓库与 bin 中**没有任何提供 `watermark-detect` 的插件**，`POST /api/media/items/:id/watermark/detect`
恒返回 503 `watermark-ocr-engine-unavailable`。这是 BUG-1250 至今 OPEN 的唯一实质原因。

## 2. 已查明的工程事实（决定形态，不需再问用户）

1. `download-engine/crates/orig-media/src/installer.rs` 已有成熟机制：
   `POST /api/tools/:id/install` → 下载 → 解压/校验 → 落 `%LocalAppData%\OrigHub\bin` →
   下次 `tools_payload` 磁盘探测命中 `managed`。ffmpeg/yt-dlp 已走通。
2. 落点解析链第 4 优先位 `app_bin_dir()` 已被 format probe 实证可用
   （`C:\Users\godcong\AppData\Local\OrigHub\bin\ffprobe.exe source=managed`）。
3. 因此「随包附带 OCR 运行时」= 复用既有 installer 加一个 tool id，不是新交付形态。
4. 本机与 bin 均无 tesseract；`installer.rs` 当前 match 只有 `ffmpeg` / `ytdlp`。

## 3. 处置（三段式）

**现象**：水印识别恒 503，候选表只有人工/mock 数据，用户反复报「做了一半又死」。

**处置**：
1. `installer.rs` 新增 tool id `tesseract`：URL 指向 win64 tesseract 发行包 +
   `chi_sim.traineddata`，解压支持 `tessdata/` 子目录落位（当前实现只把 zip 内单文件重命名为
   bin 根名，需扩展）；功能性自检 `tesseract.exe --version` 退出 0；预留 `ORIG_TESSERACT_SHA256`。
2. 新增独立插件 `watermark-detect`（service 型，回环 HTTP）：契约完全遵循
   `feature-watermark-detect-plugin.md` §4（请求含 spritePath/cols/rows/tileW/tileH/frameIndices，
   响应含 hits[].text/bbox/confidence，**无 verdict 字段**）。实现上裁格后调 tesseract CLI，
   按「文字 + 8px 量化位置」聚类由宿主完成，插件只出逐格命中。
3. 随包自动注册：插件清单落插件目录并 `enabled=true`；宿主仍按 `provides` 现读注册表，
   装卸/启停立即生效，不按插件 id 分支。
4. 性能：常驻进程 + 批量端点（一次请求吃多个 frameIndex）+ 只裁 `frameIndices` 指定格 + 区域裁剪，
   避免每格冷启 tesseract。

**防止决策**：
- 零 Node 依赖、零 Docker、零云 OCR 调用；不往 daemon 内嵌 OCR 库（WM8）。
- 机器不写 verdict、不判原厂/第三方（WM6/WM9，I1）。
- 不恢复已消失的 `episode-source-reingest` 之类的旧 testid 来假装完成。
- 无插件时仍返回 503 + 明确原因，不静默空候选（I4/I5）。

## 4. 代码落点（已锚定，可直接开工）

| 层 | 文件 | 动作 |
|---|---|---|
| 安装器 | `download-engine/crates/orig-media/src/installer.rs` | 加 `TESSERACT_URL`、match 分支、tessdata 子目录解压、自检与 sha 位 |
| 安装器单测 | 同文件 `mod tests` | 新 id 被接受、未知 id 仍 error、子目录落位、自检失败不报 done |
| 插件 | 新 crate（建议 `plugins/watermark-detect/`） | HTTP service + 裁格 + tesseract CLI + 批量端点 |
| 插件清单 | 插件目录 `manifest.toml` | `provides=["watermark-detect"]`、`[service] base_url` 回环 |
| 宿主 | `orig-media/src/state.rs` / `routes.rs`、`orig-daemon/src/main.rs` | **不改**：既有 provider 按 provides 拾取即可 |
| 判据 | `tauri-shell/verify/verify_watermark_ocr_runtime.cjs` | 新登记；既有 `verify_watermark_ocr_plugin.cjs --live` 复用 |

## 5. 不采用的路径（已证伪，不再重试）

| 路径 | 证伪事实 |
|---|---|
| tesseract.js + Node | bin 无 Node 运行时，`entry=node server.js` 用户环境跑不起来 |
| Windows.Media.Ocr | 当前环境 WinRT `OcrEngine` 类型解析失败，无法 L4 真栈；留作后续可选 provider |
| 云 OCR / Google Cloud Vision | 用户不要求联网识别，且引入凭据与隐私面；WM 裁定是第三方**文字**水印从画面读 |
| daemon 内嵌 OCR 库 | WM8 明确不往 daemon 塞重依赖，失败语义不得污染缩略图管线 |

## 6. 验收判据

- L1 单测：installer 接受 `tesseract` id、tessdata 子目录落位、自检失败不报 done；插件裁格/聚类纯函数。
- L2 静态：`provides` 含 watermark-detect；插件响应无 verdict；宿主不按插件名分支；无 Node 依赖。
- L3 反向：删 provides / 给响应加 verdict / 插件不裁格直接全图 OCR / installer 回退未知 id，对应判据必红。
- L4 真栈：安装 tesseract → 插件启用 → 对已生成雪碧图的条目检测 → 候选 >0 → UI 可见 → 人工裁定 → 筛选收敛；
  无插件时 503 code 稳定且界面不显示「无水印」。

### 形态修正（2026-12-09 实测，不改 OR1–OR4 裁定）

规格原文假设 zip 便携包，实测证伪：UB-Mannheim `tessexe-win64.zip` 已 404，官方仅提供 NSIS 安装包
（GitHub `tesseract-ocr/tesseract` release 5.5.3 的 `tesseract-ocr-w64-setup-*.exe`，26MB）。
因此 installer 的 `tesseract` id 走 `install_tesseract()`：`/S /D=<bin>\tesseract` **静默安装到应用私有目录**，
不写 Program Files / 全局 PATH；语言包 `chi_sim/eng` 从 raw.githubusercontent 单独下载到 `tessdata/`。
`ORIG_TESSERACT_SHA256` 预留供应链闸门；自检仍为功能性（`tesseract.exe --version` 退出 0）。

插件本体 `orig-watermark-detect` 是 workspace 内独立 crate（axum service，零 Node）：
裁格按 `cols` 为两轴分母（BUG-1301），只处理 `frameIndices` 指定格，逐格调 tesseract CLI `--psm 11 tsv`，
解析 level=5 词行并按格原点平移 bbox；DTO 必须 camelCase（宿主 `WatermarkDetectRequest` 同名），
响应零 verdict。`scripts/install-watermark-plugin.py` 把清单 + exe + `plugins.toml`(enabled=true) 落数据根，
daemon `restore_registry_plugins()` 按 provides 现读自动拉起。

判据：`verify_bug1250_ocr_runtime.cjs` 静态 7/7 + 自测 6/6 + 反向 4/4；
`verify_bug1250_live_chain.cjs` 用 mock OCR CLI 验证宿主链（检测→候选→裁定→筛选），
**不冒充识别质量**；真实 tesseract 安装后按同一契约重跑即可。

## 7. 防止「做了一半又死」的完成定义

本单**不算完成**，直到同时满足：
1. bin 内有可用 OCR 运行时或可一键安装且安装判据绿；
2. 插件被注册表按 provides 拾取，检测端点在真栈返回候选而非 503；
3. 用户在候选面板看到真实候选并完成一次人工裁定；
4. `verify_watermark_ocr_plugin.cjs --live` 真栈通过；
5. 用户按 BUG-1250 编号在 `bin/` 验收后才 close。

任何一条只做到「代码存在 / 字段存在 / 静态判据绿」都不算闭环。

## 8. BUG-1250 修正（2026-12-10）：「代码能装」≠「用户装得上」

用户 bin 复报「水印完全没有识别出来」，实测 detect 端点 `503 watermark-ocr-engine-unavailable`。
根因是**两条下载源在当前网络都不可达**，且注册脚本落点错：

| 项 | 原实现（装不上） | 实测证据 | 修正 |
|---|---|---|---|
| tesseract 安装包 | GitHub release CDN | 20s 仅 163KB / 26MB | `packages.chocolatey.org` 官方 nupkg（2MB 秒级），zip 解出 NSIS exe 后 `/S /D=` 静默装 |
| tessdata 语言包 | raw.githubusercontent | 完全不可达 | `registry.npmmirror.com/@tessdata/{chi_sim,eng}/*.tgz`，tar+gzip 双层解压落 `*.traineddata` |
| 插件注册落点 | `%LOCALAPPDATA%\OrigHub\tg\plugins` | daemon 数据根实测 `%APPDATA%\com.origadmin.orighub` | 注册脚本默认落点对齐 `resolve_data_dir` 解析链 |

**端到端实证**：choco nupkg 解出 NSIS exe → `/S /D=` 静默装 → tesseract v5.5.3 `tesseract.exe --version` 退出 0；
两个 npm tgz 解出 chi_sim 42MB / eng 21MB traineddata → `--list-langs` 列出 `chi_sim`、`eng`。
判据 `verify_bug1250_ocr_reachable_sources.cjs`：自测 9/9、静态 8/8、反向 7/7、真下载 11/11。

**仍未闭环**：运行 daemon 是 12/02 旧 build（`9ebd1adf`，不含 12/09 BUG-1319），需用户重开应用加载新 bin 后，
再走 UI 一键安装 tesseract + 注册插件；完成定义第 2–5 条待该环境实测。本单保持 OPEN / stage:验证。

## 9. BUG-1250 再修正（2026-12-10）：插件落点、端口冲突与聚类坐标

真栈复验继续暴露三处「代码有、链路断」：

| 项 | 原实现 | 修正 |
|---|---|---|
| 注册脚本落点 | `<data>/watermark-detect`，daemon 实际只读 `<data>/plugins/<id>` | `registry_path()` 改落 `<data>/plugins/watermark-detect`，exe 同目录 |
| 插件端口 | 默认 19831，与内置 `tg-ref` 插件同端口 | 改 19832；`plugin.toml` / 注册脚本 / 单测 / 判据同步 |
| 候选聚类 | 插件回雪碧图绝对 bbox，宿主直接拿绝对坐标量化；同一水印跨格被拆成 95 个单帧簇 | 聚类前减掉 `frame_index` 对应的格原点（cols 为两轴分母），按格内坐标聚类 |
| 验收模拟 OCR | mock 为 `.cmd`，Windows CreateProcess 不能直接执行；TSV 列头与真实 tesseract 不符 | 插件对 `.cmd/.bat` 走 `cmd.exe /C`；mock 输出真实 12 列 TSV |
| 运行时路径 | NSIS `/D=<bin>/tesseract` 实际落 `bin/tesseract/tesseract.exe`，插件只找 `bin/tesseract.exe` | 插件按主路径 + 嵌套路径依次解析，tessdata 跟随实际 exe |
| 安装自检 | `verify_tool` 用单横线 `-version`，tesseract 5.5.3 只认 `--version`，装完误报 error | 改为 `--version`；本机实测 v5.5.3 自检通过 |

`verify_bug1250_ocr_runtime.cjs` 静态 8/8 + 自测 9/9；
`verify_bug1250_live_chain.cjs` 真栈 9/9（检测→候选→裁定→筛选），
`cargo test -p orig-media --lib ocr_hits` 2/2、`cargo test -p orig-watermark-detect` 3/3、
插件注册单测 1/1；`check-delivery.py PASS`。

## 10. 2026-12-11：识别可用度=0 主链修复（放大超采样）+ 第二层断点

用户裁定：「水印→入列表→黑名单检查」是主流程；人工目检与识别相关度为 0；「判据只承诺目检不承诺 OCR」正是问题。
按此裁定保持 WM6/BL2（机器只列候选 + 黑名单标识、人确认，不写 verdict、不自动拦截），
只修「识别能力」这一环；放大看图属支线，不冒充主链交付。

### 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| `OR5` | OCR 输入分辨率是识别率根因：雪碧图每格 384×216、水印字 ~15px，tesseract 原尺寸 level5 零命中；裁格后放大 4×（钳 1..8）稳定读出 `yeguodj.com` / 「野果短剧」 | `orig-watermark-detect/src/main.rs::crop_tile_from`/`upsample_scale` | 2026-12-11 受控实验 + 真栈 100 格 |
| `OR6` | bbox 必须按倍率回缩到原格坐标（`unscale_bbox`），否则同水印被拆成不同位置簇 | 同文件 `parse_tsv` | 聚类坐标一致性 |
| `OR7` | 判据必须**验识别质量本身**（真实 tesseract 对比原尺寸 vs 放大后的特征串），不再用 mock 冒充 | `verify_watermark_ocr_upsample.cjs` L4 | 用户「mock 只验宿主链不验识别质量」 |
| `OR8` | tesseract 是错引擎：20 余种预处理（灰度/BT.601/亮色通行/Otsu/通道差/3–8×/psm 6,7,11）全回碎片，属引擎上限；BL8 三引擎实测 PP-OCRv5 胜出，系统 OCR 也缺字。用户裁定「Paddle 好就移除系统的」 | `orig-watermark-detect/src/ppocr.rs`、`verify_watermark_ppocr_engine.cjs`、`feature-watermark-blacklist.md` §9 | 2026-12-11 用户 NG + 追问 + 裁定 |
| `OR9` | OR5 的「放大 4×」方向对但倍数口径不对：PP-OCRv5 rec 输入高固定 48px，384 格的水印字高 ~12px 仍不够。按整数倍把小格放大到短边 ≥640（有界 ×6）后，768 格 ×2 仍能读回原文；同时把雪碧图默认 `tile_long` 384→768，bbox 仍按倍率回缩 | `main.rs::ppocr_tile_scale` / `routes.rs::MediaPreviewSettings::default` | 2026-12-11 同一帧 1920/960/768/640/512/384 逐级实测 |

### 已完成（本单闭环的部分）

- `orig-watermark-detect` 裁格后放大（默认 4×，env `ORIG_WATERMARK_OCR_UPSCALE` 可覆盖，clamp 1..8）；bbox 按倍率回缩；仍逐格 OCR、有界并发、零 verdict。
- 单测 7/7、判据 `verify_watermark_ocr_upsample.cjs` 静态+牙齿+L4 真栈全绿。
- 真栈直连插件（item 4332 雪碧图）读出 `yeguodj.com`、`yeguodpcom`、`野栗短剧`，conf 79.1；放大前 0 帧、放大后 5/100 帧读出真实水印串。

### 第二层断点已闭环（2026-12-11 用户 A 裁定）

放大让 OCR 从 0 帧变成 5/100 帧读出真实水印，但旧准入 `WATERMARK_C_MIN=0.6`（覆盖率）
把 5 帧全滤 ⇒ candidates=0。用户选 **A：改 coverage 口径** + **按文字相似度归并簇**：

- 准入改为「归并后命中≥2 帧 + 首末跨度≥30s」；coverage 退役为 DB 证据列。
- 聚类把 OCR 文字变体（`yeguodj.com`/`yeguodpcom`/`野栗短剧`/`野栗天茸剧`）按归一化
  LCS≥0.5 归为一簇（实测这些变体 bbox 各异，原「文字+bbox 精确」聚成 5 个单帧簇）。
- 闭环实证：真栈 item 4332 detect ⇒ `candidates=52, hits=474`；「野栗短剧」span=208s/3 帧
  落候选；加黑名单「野栗短剧」后 `blacklisted=true`+`matchedText`，删项后恢复。
  详见 `feature-watermark-candidate-backend.md §9`。
- WM6/BL2 不变：机器只列候选+黑名单标识、人确认，不写 verdict、不自动拦截。

`status` 本单：识别能力 + 候选形成 + 黑名单标识全链闭环（真栈实证）。
