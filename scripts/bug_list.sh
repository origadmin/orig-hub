#!/usr/bin/env bash
# bug_list.sh — 可靠的 git-bug 缺陷枚举（绕过 CLI `ls` 在 800+ 缺陷下只返回 ~10 条的 bug）
#
# 背景：本仓库 800+ 缺陷，`git-bug bug ls "*"` / `-s open` / `status:open` 等 CLI 列举
# 在本 Windows git 子模块环境只解析出约 10 条实体（git-bug CLI 索引 bug，非缺参数）。
# 数据全在：git for-each-ref refs/bugs (=809，全量) ，且每份 docs/bugs/BUG-*.md 顶部
# 有 `> git-bug 追踪: <id>` 互链。本脚本以 markdown 为索引、以 git-bug ref 为权威，可靠枚举。
#
# 用法:
#   bash scripts/bug_list.sh            # 全部 (BUG编号 + id + 状态 + 标题)，按编号排序
#   bash scripts/bug_list.sh all        # 同上
#   bash scripts/bug_list.sh open       # 未关闭：open / partial / in_progress / wontfix
#   bash scripts/bug_list.sh closed     # 已关闭：fixed / closed
#   bash scripts/bug_list.sh refs       # 仅 git-bug 全部 id（可靠，=809）
#   bash scripts/bug_list.sh missing    # markdown 缺少 git-bug 互链的（完整性检查）
set -u
cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
mode="${1:-all}"

case "$mode" in
  refs)
    # 可靠的全部 git-bug id，每行: <refshort> <commitshort>
    git for-each-ref --format='%(refname:short) %(objectname:short)' refs/bugs
    ;;
  *)
    awk -v mode="$mode" '
    function emit() {
      show=0
      if (mode=="all") show=1
      else if (mode=="open"   && (st=="open"||st=="partial"||st=="in_progress"||st=="wontfix")) show=1
      else if (mode=="closed" && (st=="fixed"||st=="closed")) show=1
      else if (mode=="missing" && id=="") show=1
      if (show) printf "BUG-%-4s %-8s %-11s %s\n", n, (id==""?"NONE":id), (st==""?"?":st), title
    }
    FNR==1 {
      if (n != "") emit()
      n=""; id=""; st=""; title=""
      if (match(FILENAME, /BUG-[0-9]+\.md$/)) n=substr(FILENAME, RSTART+4, RLENGTH-7); else n="?"
    }
    {
      if (match($0, /git-bug 追踪: +`?([0-9a-f]{6,})`?/, arr)) {
        id=arr[1]
      }
      line=$0; gsub(/\*/, "", line)   # 兼容 `- **状态**: fixed` / `**Status**: fixed`（加粗写法）
      if (match(line, /状态[:：] *[a-zA-Z_]+/)) {
        s=substr(line, RSTART, RLENGTH); if (match(s, /[a-zA-Z_]+$/)) st=substr(s, RSTART, RLENGTH)
      }
      if (st=="" && match(line, /Status *[:：]? *[a-zA-Z_]+/)) {
        s=substr(line, RSTART, RLENGTH); if (match(s, /[a-zA-Z_]+$/)) st=substr(s, RSTART, RLENGTH)
      }
      if ($0 ~ /^# BUG-[0-9]+/ && title=="") {
        t=$0; sub(/^# BUG-[0-9]+[:：]? */, "", t); title=t
      }
    }
    END { if (n != "") emit() }
    ' docs/bugs/BUG-*.md | sort -V
    ;;
esac
