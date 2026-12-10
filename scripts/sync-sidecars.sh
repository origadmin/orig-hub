#!/usr/bin/env sh
# 同步 sidecar 二进制，并让「陈旧」变成可见错误。
#
# 背景（BUG-055 / BUG-061）：`tauri.conf.json` 的 externalBin 给的是不含目标三元组的路径
# `.../release/orig-tg`，Tauri 会按平台解析成 `orig-tg-x86_64-pc-windows-msvc.exe`，
# 再把它**复制进壳自己的 target 目录**（`tauri-shell/src-tauri/target/{debug,release}/`）。
# 于是同一份引擎在仓库里有**四处**副本，而 `cargo build --release` 只更新其中一处：
#
#   1) download-engine/target/release/orig-tg.exe                          ← cargo 产出（新）
#   2) download-engine/target/release/orig-tg-<triple>.exe                 ← Tauri 读取源
#   3) tauri-shell/src-tauri/target/debug/orig-tg.exe                      ← tauri dev 实际启动它
#   4) tauri-shell/src-tauri/target/release/orig-tg.exe                    ← 打包壳实际启动它
#   5) bin/orig-tg.exe                                                      ← dev 栈 daemon 实际启动它
#
# 只同步 2) 不够：已构建好的壳不会因为源变了就重新复制 3)/4)，用户启动的 app 仍在跑旧引擎，
# 表现为「代码改了、验收脚本全绿、用户体感不变」。本脚本把 2)3)4) 一并刷新，
# 并在**源二进制比引擎源码旧**时直接失败（陈旧必须响，不能静默）。
#
# 第 5) 处是 BUG-848 实证补入：daemon 的 tg_binary_path() 用 current_exe 同目录，
# dev_services 起的 daemon 位于 bin/，于是它启动的是 bin/orig-tg.exe。2026-11-05
# BUG-846 的 build + 四处 sync 全部成功，但真栈 GET /api/cache/parts 仍 404 —— 四处副本
# 都是新二进制，唯独运行中的那份是旧的。故 5) 必须同步，且 --check 必须逐字节对账。
#
# 用法：sh scripts/sync-sidecars.sh [--check]
#   --check  只校验，不写盘（供门禁调用）
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REL="$ROOT/download-engine/target/release"
SHELL_TAURI="$ROOT/tauri-shell/src-tauri/target"
TRIPLE="x86_64-pc-windows-msvc"
MODE="${1:-sync}"

fail() { echo "sync-sidecars: FAIL - $*" >&2; exit 1; }
info() { echo "sync-sidecars: $*"; }

# 每个产物的**依赖源码集合**（自身 crate + 它依赖的 workspace crate）。
#
# 为什么不能把所有 crates 一起扫：那样改一次 orig-tg 就会把 orig-daemon 也判成陈旧，
# 门禁于是逼着人去重建一个根本没变的二进制；CI 上 `--check` 更会因为「另一个 crate
# 的源码更新了」而恒红 —— 判据跨 crate 串扰，门禁沦为噪音（本脚本原先是全量扫）。
# 依赖照抄 crates/*/Cargo.toml，改了依赖要同步这里。
deps_of() {
  case "$1" in
    # BUG-805 / D2-B：媒体域整体迁进 orig-media。若这里不把它计入两个宿主的依赖，
    # 改了媒体 handler 却不会触发「产物比源码旧」，等于门禁对媒体代码永久失明。
    orig-tg) echo "orig-tg orig-core orig-media" ;;
    orig-daemon) echo "orig-daemon orig-core orig-media orig-net orig-protocol-http orig-protocol-virtual" ;;
    *) echo "$1" ;;
  esac
}

# 该产物对应源码里比它新的那个文件（无则返回非 0）。Cargo.toml 也算 —— 依赖变更需要重建。
newest_src() {
  _name="$1"
  _bin="$2"
  for _c in $(deps_of "$_name"); do
    _d="$ROOT/download-engine/crates/$_c"
    [ -d "$_d" ] || continue
    _f="$(find "$_d" \( -name '*.rs' -o -name 'Cargo.toml' \) -newer "$_bin" 2>/dev/null | head -1)"
    if [ -n "$_f" ]; then
      echo "$_f"
      return 0
    fi
  done
  return 1
}

# 取目标三元组（非 Windows 时 Tauri 会用别的后缀，这里按主机推导）。
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) TRIPLE="x86_64-pc-windows-msvc" ;;
  Linux) TRIPLE="x86_64-unknown-linux-gnu" ;;
  Darwin) TRIPLE="x86_64-apple-darwin" ;;
esac

STALE=0
missing=0
# 壳 target 里「该到位却缺失」的产物数（check 模式下只告警，不阻断 —— 未构建过壳是合法的）。
MISSING=0
# 2026-11-06：dev/bin 被占用时改为「待重命名」，不再 fail 中断构建。
PENDING_N=0

for name in orig-tg orig-daemon; do
  SRC="$REL/$name.exe"
  [ -f "$SRC" ] || SRC="$REL/$name"
  if [ ! -f "$SRC" ]; then
    info "WARN - $name: 未找到 release 产物（$SRC），跳过。先跑 cargo build --release。"
    missing=$((missing + 1))
    continue
  fi

  # 陈旧检测：**本 crate 及其依赖**里有源码比该二进制新 ⇒ 二进制没反映最新代码。
  newer="$(newest_src "$name" "$SRC" || true)"
  if [ -n "$newer" ]; then
    info "WARN - $name: 产物比源码旧（如 ${newer#$ROOT/}），产物未反映最新代码。"
    STALE=$((STALE + 1))
  fi

  TARGETS="$REL/$name-$TRIPLE.exe"
  [ "$MODE" = "--check" ] || cp -f "$SRC" "$TARGETS"

  for d in debug release; do
    D="$SHELL_TAURI/$d"
    [ -d "$D" ] || continue
    for fn in "$name.exe" "$name-$TRIPLE.exe"; do
      # 「目标文件不存在就跳过」是**假绿**的温床（BUG-106 实踩）：
      # 为了让开 Windows 的文件占用，惯例是把被占用的 exe 改名成 `*.locked-by-<pid>`，
      # 改名后这里看到「文件不存在」就 continue，于是新二进制根本没写进去，
      # 而脚本照样输出 OK —— 壳继续跑旧引擎，用户体感「改了没生效」且没有任何提示。
      #
      # 正确做法：sync 模式一律写（目录存在即认为该产物该到位）；check 模式对缺失告警，
      # 让「从来没同步过」变成可见信息而不是静默通过。
      if [ -e "$D/$fn" ]; then
        [ "$MODE" = "--check" ] || cp -f "$SRC" "$D/$fn" || fail "$name: 无法写入 $d/$fn（可能被运行中的进程占用，先把该 exe 改名成 *.locked-by-<pid> 再重试）"
      elif [ "$MODE" = "--check" ]; then
        info "WARN - $name: 壳 target 缺少 $d/$fn（尚未同步过）"
        MISSING=$((MISSING + 1))
      else
        cp -f "$SRC" "$D/$fn" || fail "$name: 无法写入 $d/$fn（可能被运行中的进程占用，先把该 exe 改名成 *.locked-by-<pid> 再重试）"
      fi
    done
  done

  # 5) dev 栈的运行副本（BUG-848）。tg_binary_path() 取 current_exe 同目录，
  # dev_services 的 daemon 在 bin/ 下，因此这份才是真栈实际加载的二进制。
  #
  # ★ 2026-11-06 补：原分支只对 orig-tg 生效，orig-daemon 被跳过。但媒体库端点
  #   （`/api/media/*`）自 BUG-805 / D2-B 起注册在 **daemon**，而 `orig-media` 是
  #   两个宿主共用的 crate —— 只换 orig-tg 时 daemon 仍跑旧引擎，新字段永远不下发，
  #   验收脚本会一直 ENGINE_PENDING。两个宿主必须走同一条 prepare/apply 通道。
  # Windows 不允许覆盖正在执行的 exe ⇒ 绝不 cp -f，一律落同目录 `.pending`。
  DEV_DIR="$ROOT/bin"
  if [ -d "$DEV_DIR" ]; then
    EXE_BASENAME="$name.exe"
    DEV_EXE="$DEV_DIR/$EXE_BASENAME"
    if [ -f "$DEV_EXE" ] && cmp -s "$SRC" "$DEV_EXE"; then
      info "$name: dev 栈 bin/ 副本与 cargo 产物一致"
    elif [ "$MODE" = "--check" ]; then
      fail "$name: bin/$EXE_BASENAME 与 cargo 产物不一致 —— 真栈正在跑旧引擎；按 docs/rules/dev-efficiency.md §二 处理（不中断构建）"
    else
      # 2026-11-06 用户裁定：处理前提醒、同意/取消两条不同路径，绝不杀进程或停服务。
      # 旧行为是 cp -f 覆盖运行中的 exe ⇒ 要么 fail 中断构建，要么走 --redeploy-request
      # 把用户正在用的 bin 任务停掉。现在改成「同目录待重命名文件 + 用户退出后替换」。
      # MSYS 的 $SRC 是 /d/... ；Windows 原生 Python 认不得，必须转成盘符路径（本仓实证的静默假阴性）。
      SRC_WIN="$SRC"
      if command -v cygpath >/dev/null 2>&1; then SRC_WIN="$(cygpath -w "$SRC")"; fi
      python "$ROOT/scripts/bin-update.py" prepare --target "$EXE_BASENAME" --source "$SRC_WIN" --quiet \
        || fail "$name: 无法落 bin/$EXE_BASENAME.pending（详见 scripts/bin-update.py）"
      info "$name: bin/$EXE_BASENAME 保持原样，新产物已落同目录 $EXE_BASENAME.pending；**未杀进程、未重启服务**。"
      info "$name: 处理前提醒（占用探测 + 三段式） → python scripts/bin-update.py prepare --target $EXE_BASENAME"
      info "$name: 同意（完成 bin 任务并退出后） → python scripts/bin-update.py apply --target $EXE_BASENAME"
      info "$name: 取消（原样不动）           → python scripts/bin-update.py cancel --target $EXE_BASENAME"
      PENDING_N=$((PENDING_N + 1))
    fi
  fi
done

# 水印插件不是 externalBin，但 daemon 会从 `<data>/plugins/watermark-detect/` 拉起它，
# release 链若只同步 tg/daemon 就会留下旧插件：源码改了、判据绿、用户体感不变
# （2026-12-11 实证：bin/ 与 APPDATA 插件目录都停在 00:50 的旧 exe）。
PLUGIN_NAME="orig-watermark-detect"
PLUGIN_SRC="$REL/$PLUGIN_NAME.exe"
if [ -f "$PLUGIN_SRC" ]; then
  PLUGIN_NEWER="$(newest_src "$PLUGIN_NAME" "$PLUGIN_SRC" || true)"
  if [ -n "$PLUGIN_NEWER" ]; then
    info "WARN - $PLUGIN_NAME: 产物比源码旧（如 ${PLUGIN_NEWER#$ROOT/}）。"
    STALE=$((STALE + 1))
  fi
  PLUGIN_DIRS="$ROOT/bin"
  if [ -n "${APPDATA:-}" ] && [ -d "$APPDATA/com.origadmin.orighub/plugins/watermark-detect" ]; then
    PLUGIN_DIRS="$PLUGIN_DIRS $APPDATA/com.origadmin.orighub/plugins/watermark-detect"
  fi
  for D in $PLUGIN_DIRS; do
    [ -d "$D" ] || continue
    DST="$D/$PLUGIN_NAME.exe"
    [ -f "$DST" ] && cmp -s "$PLUGIN_SRC" "$DST" && continue
    if [ "$MODE" = "--check" ]; then
      fail "$DST 与 cargo 产物不一致 —— 真栈会跑旧水印插件；先 cargo build --release 再同步"
    fi
    cp -f "$PLUGIN_SRC" "$DST" || fail "$PLUGIN_NAME: 无法写入 $DST（插件正在运行时先停插件再同步）"
    info "$PLUGIN_NAME: 已同步运行副本 $DST"
  done
fi

# 对账：externalBin 源与主产物必须逐字节一致。
for name in orig-tg orig-daemon; do
  SRC="$REL/$name.exe"
  DST="$REL/$name-$TRIPLE.exe"
  [ -f "$SRC" ] && [ -f "$DST" ] || continue
  if ! cmp -s "$SRC" "$DST"; then
    fail "$name: externalBin 源与 cargo 产物不一致（$DST != $SRC）"
  fi
done

if [ "$STALE" -gt 0 ]; then
  fail "$STALE 个产物比源码旧 —— 请先 cargo build --release 再同步；用户进程会跑旧引擎。"
fi
if [ "$missing" -gt 0 ]; then
  info "WARN - $missing 个产物缺失，已跳过（未阻断）。"
fi
if [ "$MISSING" -gt 0 ]; then
  info "WARN - $MISSING 个壳 target 产物缺失（sync 模式会自动补齐，未阻断）。"
fi

if [ "$PENDING_N" -gt 0 ]; then
  info "PENDING - $PENDING_N 个 dev/bin 副本等待用户退出后替换（不阻断构建；见 docs/rules/dev-efficiency.md §二）"
fi
[ "$MODE" = "--check" ] && info "OK - sidecar 产物与源码同步（check only）" || info "OK - sidecar 已同步到 externalBin 源与壳 target（debug/release）"
