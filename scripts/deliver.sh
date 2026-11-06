#!/usr/bin/env bash
# 一条命令交付（BUG-589）：源码改动 → bin/ 产物更新，消除「改了相当于没改」。
#
# 用法：
#   bash scripts/deliver.sh          # 前端交付（重打壳 + 更新 bin/orig-hub.exe）
#   bash scripts/deliver.sh --engine # 追加引擎交付（release 重建 + sidecar 四副本同步）
#
# 流程：
#   [共同]  1. tsc + vite build（类型门 + 产物）
#   [--engine] 2. dev_services 停栈 → cargo build --release → sync-sidecars
#              （引擎二进制被运行中进程锁定 = os error 5，必须整序，见 AGENTS §1）
#   [共同]  3. tauri build（内嵌 dist 进 orig-hub.exe）
#   [共同]  4. 拷贝产物到 bin/（orig-hub.exe + 安装包，存在才拷）
#   [共同]  5. check-delivery.py 必须 PASS —— FAIL 即交付失败，不许汇报完成。
#
# 前置（调用方保证，本脚本不代管 dev 栈）：
#   - S1 冒烟已在 dev 页通过（node tauri-shell/verify/smoke.cjs）；
#   - --engine 模式下沙箱环境须以真实 TEMP 运行 dev_services.py（坑：TEMP=/tmp 重定向）。
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

echo "== [1/5] shell 前端构建（tsc + vite）"
(cd tauri-shell && npm run build)

if [[ "${1:-}" == "--engine" ]]; then
  echo "== [2/5] 引擎 release 重建（停栈 → build → sync）"
  python scripts/dev_services.py --stop || true
  # 沙箱 TEMP 被重定向时须由调用方 export 真实 TEMP（坑见 AGENTS §1），脚本不写死机器路径。
  (cd download-engine && cargo build --release -p orig-daemon -p orig-tg)
  bash scripts/sync-sidecars.sh
  python scripts/dev_services.py --start || true
else
  echo "== [2/5] 引擎交付跳过（加 --engine 重建引擎）"
  bash scripts/sync-sidecars.sh --check || true
fi

echo "== [3/5] tauri 打壳（内嵌 dist）"
(cd tauri-shell && npm run tauri:build)

echo "== [4/5] 产物落 bin/"
SRC_EXE="tauri-shell/src-tauri/target/release/orig-hub.exe"
[[ -f "$SRC_EXE" ]] && cp -f "$SRC_EXE" bin/orig-hub.exe
# 独立引擎二进制：dev 栈（dev_services.py）与直接引擎部署都从 bin/ 取，必须同步刷新，
# 否则 dev 栈永远跑旧引擎（BUG-589「改了没改」在引擎侧再现）。
for b in orig-daemon orig-tg; do
  SRC_BIN="download-engine/target/release/${b}.exe"
  [[ -f "$SRC_BIN" ]] && cp -f "$SRC_BIN" "bin/${b}.exe"
done
for f in tauri-shell/src-tauri/target/release/bundle/nsis/*.exe \
         tauri-shell/src-tauri/target/release/bundle/msi/*.msi; do
  [[ -f "$f" ]] && cp -f "$f" bin/
done
ls -la bin/*.exe bin/*.msi 2>/dev/null || true

echo "== [5/5] bin/ 过期副本清理（每 exe 留 1 份 retired 可回退）"
# 不清理则每次替换都新增一份 retired：2026-11-07 一天内 bin/ 从 65MB 涨到 954MB（46 份）。
# 清理失败不阻断交付（详情见输出），但必须打印出来，不许静默。
python scripts/bin-update.py prune --apply || echo "  warn: bin prune 失败，请手工核对 bin/ 体积"

echo "== 交付守门"
python scripts/check-delivery.py
