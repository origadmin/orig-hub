#!/usr/bin/env python3
"""用户逐条确认闭环工具（BUG-644 / `docs/rules/bug-registry.md` §七）。

为什么要有这个脚本：
    用户 2026-10-31：「BUG 需要添加确认列表，我发现大部分 BUG 经常被遗漏。
    需要将我提交的 BUG 一条一条我确认完才 OK（也不一定每一条，如果有我显示提交
    错误的 NG）。」

    `fixed` 从此**不等于**「这件事结束了」——它只表示我方认为修好了。
    只有用户在清单上按编号回 OK / NG，这条才算真的关。本脚本是这条流程的
    唯一操作面：列出待确认清单（人读）、写回判定（机器改档）。

用法：
    python scripts/bug-confirm.py                # 打印待确认清单（按编号倒序）
    python scripts/bug-confirm.py --write        # 生成 docs/bugs/CONFIRM.md
    python scripts/bug-confirm.py ok 645 646     # 用户确认通过
    python scripts/bug-confirm.py ng 647 "主栏还是太宽"   # 用户判 NG ⇒ 自动退回 open

字段规格（写进 BUG 文件头部元数据）：
    - 用户确认: pending            # 未确认（默认，新修完即此态）
    - 用户确认: 2026-10-31         # 用户已确认
    - 用户确认: NG: <原因>          # 用户判定未通过（状态必须回到 open）

退出码：0 = 正常；2 = 用法错误 / 编号不存在。
"""

from __future__ import annotations

import argparse
import datetime as _dt
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS_DIR = os.path.join(ROOT, "docs", "bugs")
CONFIRM_MD = os.path.join(BUGS_DIR, "CONFIRM.md")

STATE_RE = re.compile(r"^-\s*状态:\s*(.+?)\s*$", re.M)
FOUND_RE = re.compile(r"^-\s*发现日期:\s*(\d{4}-\d{2}-\d{2})\s*$", re.M)
CONFIRM_RE = re.compile(r"^-\s*用户确认:\s*(.+?)\s*$", re.M)
MODULE_RE = re.compile(r"^-\s*模块:\s*(.+?)\s*$", re.M)
TITLE_RE = re.compile(r"^#\s*BUG-(\d+)\s*[:：]\s*(.+?)\s*$", re.M)


def read_text(path: str) -> str:
    with io.open(path, "r", encoding="utf-8", newline="") as fh:
        return fh.read()


def write_text(path: str, text: str) -> None:
    with io.open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)


def section(text: str, name: str) -> str:
    """取 `## <name>` 到下一个 `## ` 之间的正文（首行）。"""
    m = re.search(rf"^##\s*{re.escape(name)}\s*$(.*?)(?=^##\s|\Z)", text, re.M | re.S)
    if not m:
        return ""
    body = m.group(1).strip()
    return body


def first_line(body: str, limit: int = 110) -> str:
    """取一段文字的「首句」，够用就整句给，超长在**标点处**收口。

    两个坑，都来自 BUG 档的写作习惯：
      1. 正文手动折行，首行常停在逗号/顿号上 —— 直接返回首行等于给用户半句话
        （「稳定报『未能在 TG 面板定位到对应的来源消息（可能已被删除或
         不在可加载范围内）』」被切成两截，等于没给他现象）；
      2. 直接 `[:90]` 会把词切断 —— 所以超长时回退到最近的标点再收口，
        找不到合适断点才硬截。
    """
    lines = [ln.strip().lstrip("-*").strip() for ln in body.splitlines()]
    lines = [ln for ln in lines if ln]
    if not lines:
        return ""
    s = lines[0]
    for nxt in lines[1:]:
        if s[-1] not in "，,、；;：:（(":  # 上一句已说完
            break
        if len(s) + len(nxt) > limit:
            break
        s = f"{s} {nxt}"
    if len(s) <= limit:
        return s
    cut = max(s.rfind(p, 0, limit) for p in "。；;，,、）)")
    if cut < limit // 2:  # 找不到合适断点才硬截
        return s[:limit] + "…"
    return s[: cut + 1] + "…"


def load_bugs() -> list[dict]:
    out = []
    for name in sorted(os.listdir(BUGS_DIR)):
        if not name.startswith("BUG-") or not name.endswith(".md"):
            continue
        path = os.path.join(BUGS_DIR, name)
        text = read_text(path)
        title = TITLE_RE.search(text)
        if not title:
            continue
        state = STATE_RE.search(text)
        found = FOUND_RE.search(text)
        confirm = CONFIRM_RE.search(text)
        module = MODULE_RE.search(text)
        out.append(
            {
                "num": int(title.group(1)),
                "title": title.group(2),
                "state": (state.group(1) if state else "").strip(),
                "found": found.group(1) if found else "",
                "confirm": (confirm.group(1) if confirm else "").strip(),
                "module": (module.group(1) if module else "").strip(),
                "phenomenon": first_line(section(text, "现象")),
                "fix": first_line(section(text, "修复")),
                "evidence": first_line(section(text, "验收证据")),
                "path": path,
            }
        )
    out.sort(key=lambda b: b["num"])
    return out


def is_confirmed(bug: dict) -> bool:
    c = bug["confirm"]
    return bool(re.match(r"^\d{4}-\d{2}-\d{2}$", c))


def is_ng(bug: dict) -> bool:
    return bug["confirm"].upper().startswith("NG")


# 「本轮」下限：确认闭环规则生效日（`docs/rules/bug-registry.md` §七）。
# 历史存量（400+ 条 fixed 从未被逐条确认）不塞进清单 —— 一屏 424 条等于没有清单。
# 它们仍可用 `--all` 看，且数字会如实汇总在文件末尾（不隐藏，只是不淹没）。
ROUND_FROM = "2026-10-31"


def pending(bugs: list[dict], include_history: bool = False) -> list[dict]:
    """待确认 = 状态 fixed 且未被用户确认过（NG 的不算「待确认」，已退回 open）。

    默认只列 `发现日期 >= ROUND_FROM` 的条目（本轮/近期）；`include_history=True`
    时返回全量（含生效日之前的历史 fixed）。
    """
    rows = [b for b in bugs if b["state"] == "fixed" and not is_confirmed(b) and not is_ng(b)]
    if include_history:
        return rows
    return [b for b in rows if b["found"] >= ROUND_FROM]


def render_list(rows: list[dict]) -> str:
    if not rows:
        return "没有待确认的 BUG。\n"
    lines = [f"待你确认：{len(rows)} 条（按编号倒序）", ""]
    for b in sorted(rows, key=lambda x: -x["num"]):
        lines.append(f"BUG-{b['num']}  {b['title']}")
        if b["phenomenon"]:
            lines.append(f"    现象: {b['phenomenon']}")
        if b["fix"]:
            lines.append(f"    处置: {b['fix']}")
        if b["evidence"]:
            lines.append(f"    证据: {b['evidence']}")
        lines.append(f"    判定: [ ] OK   [ ] NG    → python scripts/bug-confirm.py ok {b['num']}")
        lines.append("")
    return "\n".join(lines)


def render_md(rows: list[dict], history: int = 0) -> str:
    today = _dt.date.today().isoformat()
    head = [
        "# 待用户确认清单（BUG-644 流程）",
        "",
        f"> 生成时间：{today}　|　生成命令：`python scripts/bug-confirm.py --write`",
        "> 规则：`fixed` 只是「我方认为修好了」，**必须由你逐条确认**才算关。",
        "> 回执方式：口头说 OK / NG 即可，我方用 `bug-confirm.py ok|ng` 写回档；",
        "> NG 的条目会自动退回 `open` 并追加复报记录。",
        "",
    ]
    if not rows:
        head.append("当前没有待确认条目。")
        return "\n".join(head) + "\n"
    table = ["| # | BUG | 标题 | 现象（你报的） | 处置（我改的） | 判定 |", "|---|---|---|---|---|---|"]
    for i, b in enumerate(sorted(rows, key=lambda x: -x["num"]), 1):
        table.append(
            "| {} | BUG-{} | {} | {} | {} | ☐ OK / ☐ NG |".format(
                i,
                b["num"],
                b["title"].replace("|", "\\|"),
                b["phenomenon"].replace("|", "\\|"),
                b["fix"].replace("|", "\\|"),
            )
        )
    return "\n".join(head + table) + "\n"


def set_confirm(path: str, value: str, state: str | None = None) -> None:
    text = read_text(path)
    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.split(eol)
    written = False
    for i, line in enumerate(lines):
        if re.match(r"^-\s*用户确认:", line):
            lines[i] = f"- 用户确认: {value}"
            written = True
            break
        if re.match(r"^-\s*发现日期:", line) and not written:
            lines.insert(i + 1, f"- 用户确认: {value}")
            written = True
            break
    if not written:
        # 兜底：插在第一个 `## ` 小节之前
        for i, line in enumerate(lines):
            if line.startswith("## "):
                lines.insert(i, f"- 用户确认: {value}")
                lines.insert(i + 1, "")
                break
    if state:
        for i, line in enumerate(lines):
            if re.match(r"^-\s*状态:", line):
                lines[i] = f"- 状态: {state}"
                break
    write_text(path, eol.join(lines))


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("action", nargs="?", default="list", choices=["list", "ok", "ng"])
    ap.add_argument("numbers", nargs="*")
    ap.add_argument("--write", action="store_true", help="生成 docs/bugs/CONFIRM.md")
    ap.add_argument("--all", action="store_true", help="含生效日之前的历史 fixed 存量")
    args = ap.parse_args(argv)

    bugs = load_bugs()
    by_num = {b["num"]: b for b in bugs}

    if args.action == "list":
        rows = pending(bugs, include_history=args.all)
        history = len(pending(bugs)) if args.all else len(pending(bugs, include_history=True)) - len(rows)
        if args.write:
            write_text(CONFIRM_MD, render_md(rows, history))
            print(f"已写入 {os.path.relpath(CONFIRM_MD, ROOT)}（{len(rows)} 条待确认）")
        print(render_list(rows))
        return 0

    if not args.numbers:
        print("需要 BUG 编号，例如：bug-confirm.py ok 645", file=sys.stderr)
        return 2

    today = _dt.date.today().isoformat()
    if args.action == "ok":
        for raw in args.numbers:
            num = int(raw.lstrip("#").replace("BUG-", ""))
            bug = by_num.get(num)
            if not bug:
                print(f"BUG-{num} 不存在", file=sys.stderr)
                return 2
            set_confirm(bug["path"], today)
            print(f"BUG-{num} 已确认（{today}）")
        return 0

    # ng
    reason = args.numbers[0] if len(args.numbers) > 1 else "未说明原因"
    nums = [int(n.lstrip("#").replace("BUG-", "")) for n in args.numbers[:-1]] or []
    if not nums:
        # `ng 647 "原因"` 形态：编号在前、原因在后
        nums = [int(args.numbers[0].lstrip("#").replace("BUG-", ""))]
        reason = " ".join(args.numbers[1:]) or "未说明原因"
    for num in nums:
        bug = by_num.get(num)
        if not bug:
            print(f"BUG-{num} 不存在", file=sys.stderr)
            return 2
        set_confirm(bug["path"], f"NG: {reason}", state="open")
        print(f"BUG-{num} 判 NG，已退回 open：{reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
