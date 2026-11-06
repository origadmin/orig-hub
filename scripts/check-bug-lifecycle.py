#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""缺陷生命周期门禁（docs/rules/bug-lifecycle.md 的可执行判据）。

用法：
  python scripts/check-bug-lifecycle.py --triage [--write]   # 存量补写工单清单
  python scripts/check-bug-lifecycle.py --check              # 变更集严格校验 + 全量统计
  python scripts/check-bug-lifecycle.py --self-test          # 反向证伪（验牙）

判据只用既有章节与字段（## 现象/根因/复现/修复/关联/验收证据/复报记录），
**不新增登记字段** —— check-bugs.py 的 NOW_FIELD_NAMES 白名单不认的字段会静默失效。
阶段本身记在 git-bug 标签 stage:* + 迁移评论，不在 md 里造字段。
存量只告警；本轮改动且仍 open/in_progress 的档严格 FAIL。
无第三方依赖，Python 3.9+，Windows/UTF-8 可用。
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUGS = os.path.join(ROOT, "docs", "bugs")
TRIAGE = os.path.join(BUGS, "TRIAGE.md")
BUG_RE = re.compile(r"^BUG-(\d+)\.md$")

# 兼容中英文冒号、加粗包裹（早期档写 `- **Status**:` / `- **状态**：`）
FIELD_RE = re.compile(
    r"^- \*{0,2}(关联|影响面|用户确认|状态|Status|档位)\*{0,2}\s*[:：]\s*(.*)$"
)
FIELD_ALIAS = {"Status": "状态"}
# §七.4：只对 发现日期 >= 2026-10-31 的登记强制 `- 用户确认:`；历史登记不追溯
DATE_RE = re.compile(r"^- \*{0,2}(发现日期|日期|Date)\*{0,2}\s*[:：]\s*(\d{4}-\d{2}-\d{2})")
CONFIRM_FROM = "2026-10-31"
SECTION_RE = re.compile(r"^##\s+(现象|根因|复现|修复|关联|验收证据|复报记录|分析|方案|变更记录)\b")

# 前期文档依存：必须是真实存在的 docs/(standards|design|prototypes|rules|review)/ 文档
DOC_REF_RE = re.compile(r"docs/(?:standards|design|prototypes|rules|review)/[A-Za-z0-9._\-/]+\.(?:md|html)")
# 回退「退认知」判据：复报记录里必须写出被证伪的假设，而不是只写「又坏了」
COGNITION_RE = re.compile(r"假设|证伪|误诊|判断错|推翻|原因定位|根因是|原判断")
OBSOLETE_HINTS = ("前提不成立", "被本档取代", "被取代", "superseded", "误诊", "已废弃", "功能域废弃", "wontfix")


def doc_deps(text: str) -> list[str]:
    """返回档内引用的前期文档中真实存在的路径；伪引用（路径不存在）不计数。

    markdown 里长路径常被软换行拆开（实测 BUG-576 的 `proposal-\\n2026-10-29.md`），
    先合并「字母数字/连字符 + 换行 + 字母数字/连字符」再匹配，避免假阴性。
    """
    norm = re.sub(r"([A-Za-z0-9_\-])\s*\n\s*([A-Za-z0-9_\-])", r"\1\2", text)
    out = []
    for p in dict.fromkeys(DOC_REF_RE.findall(norm)):
        if os.path.isfile(os.path.join(ROOT, p.replace("/", os.sep))):
            out.append(p)
    return out


def read_bug(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        text = ""
    m = BUG_RE.match(os.path.basename(path))
    fields: dict[str, str] = {}
    sections: set[str] = set()
    for line in text.splitlines():
        fm = FIELD_RE.match(line)
        if fm:
            key = FIELD_ALIAS.get(fm.group(1), fm.group(1))
            fields[key] = fm.group(2).strip()
        dm = DATE_RE.match(line)
        if dm and "_date" not in fields:
            fields["_date"] = dm.group(2)
        sm = SECTION_RE.match(line)
        if sm:
            sections.add(sm.group(1))
    return {
        "num": int(m.group(1)) if m else 0,
        "status": fields.get("状态", ""),
        "fields": fields,
        "sections": sections,
        "docs": doc_deps(text),
        "text": text,
    }


def all_bugs() -> list[dict]:
    out = []
    for fn in sorted(os.listdir(BUGS)):
        if BUG_RE.match(fn):
            out.append(read_bug(os.path.join(BUGS, fn)))
    return out


def has_ref(b: dict) -> bool:
    return bool(b["fields"].get("关联")) or "关联" in b["sections"]


def classify(b: dict) -> str:
    st, low = b["status"], b["status"].lower()
    if any(h.lower() in b["text"].lower() for h in OBSOLETE_HINTS) or "wontfix" in low:
        return "Z"          # 可作废
    if "closed" in low:
        return "C"          # 已结
    if "fixed" in low:
        conf = b["fields"].get("用户确认", "")
        if not conf or conf.startswith("pending"):
            if b["fields"].get("_date", "9999-99-99") < CONFIRM_FROM:
                return "C"
            return "D"      # 已修待确认
        return "C"
    if any(k in low for k in ("open", "partial", "in_progress")):
        return "A"          # 有效未修
    return "U"              # 状态不可读


def lifecycle_violations(b: dict) -> list[str]:
    """判据全部落在既有章节上；不检查任何自造字段。"""
    sec, text, low = b["sections"], b["text"], b["status"].lower()
    v = []
    # §三/§四：前期文档依存（参照 = 式样/设计/架构/原型/流程，不是旧 BUG 编号）
    if not b["docs"]:
        v.append("## 关联 未参照任何真实存在的前期文档（docs/standards|design|prototypes|rules|review）")
    elif not has_ref(b):
        v.append("有文档路径但缺 ## 关联 段（参照须写在关联段并说明依哪条）")
    # §一「分析」：对现有档做真实的初步分析更新
    if "根因" not in sec and "分析" not in sec:
        v.append("缺 ## 根因 / ## 分析（初步分析未做）")
    # §一「完成」：产物标准见 acceptance-flow.md §4
    if ("fixed" in low or "closed" in low) and "验收证据" not in sec:
        v.append("状态 fixed/closed 但缺 ## 验收证据")
    # §一「回退」：代码退回而认知没退回 = 改错复发
    if "复报记录" in sec:
        body = text.split("## 复报记录", 1)[1][:1200]
        if not COGNITION_RE.search(body):
            v.append("## 复报记录 未写清被证伪的假设（只退代码没退认知）")
    # 并列纪律：查重结果写进 ## 关联（§3.1 ① / §六.3）
    if has_ref(b) and "查重" not in text and "复报不新开号" not in text:
        v.append("## 关联 未写查重结果（并列防重复登记纪律）")
    return v


def changed_bug_files() -> set[str]:
    try:
        out = subprocess.run(
            ["git", "diff", "--name-only", "HEAD"], cwd=ROOT,
            capture_output=True, text=True, timeout=20,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return set()
    return {os.path.basename(p) for p in out.splitlines() if BUG_RE.match(os.path.basename(p))}


def cmd_triage(write: bool) -> int:
    bugs = all_bugs()
    groups: dict[str, list[int]] = {k: [] for k in "ZDACU"}
    orphans: dict[str, list[str]] = {}
    no_doc: list[int] = []
    no_root: list[int] = []
    for b in bugs:
        groups[classify(b)].append(b["num"])
        r = []
        if "根因" not in b["sections"] and "分析" not in b["sections"]:
            r.append("缺根因")
            no_root.append(b["num"])
        if not has_ref(b):
            r.append("缺关联")
        if not b["docs"]:
            r.append("缺前期文档依存")
            no_doc.append(b["num"])
        if r:
            orphans[f"BUG-{b['num']:03d}"] = r
    labels = {
        "Z": "可作废（前提不成立/被取代/废弃/wontfix）",
        "D": "已修待确认（fixed + pending）",
        "A": "有效未修（open/partial/in_progress）",
        "C": "已结（closed 或已确认）",
        "U": "状态字段不可读（早期加粗/英文写法，属漏管档）",
    }
    lines = [
        "# 缺陷存量补写工单清单（机器生成，勿手改）",
        "",
        "> 依据 `docs/rules/bug-lifecycle.md` §五；生成：`python scripts/check-bug-lifecycle.py --triage --write`",
        "> 本清单是**对现有档缺项的补写工单**，不是新开的分析任务。",
        "",
        f"总档数 **{len(bugs)}**；待处理 **{len(groups['Z']) + len(groups['D']) + len(groups['A']) + len(groups['U'])}**"
        f"（作废候选 {len(groups['Z'])} / 待确认 {len(groups['D'])} / 有效未修 {len(groups['A'])} / 状态不可读 {len(groups['U'])}）。",
        "",
        "| 类 | 含义 | 条数 |",
        "|---|---|---|",
    ]
    for k in "ZDACU":
        lines.append(f"| {k} | {labels[k]} | {len(groups[k])} |")
    lines += [
        "",
        f"待补：**缺前期文档依存 {len(no_doc)}** 份 / **缺根因 {len(no_root)}** 份 / 需补关联 {len(orphans)} 份。",
        "",
        "> 补写顺序：前期文档依存 → 根因 → 方案结论 → 阶段标签 / 复报记录。",
        "",
    ]
    for k in "ZDACU":
        lines += [f"## {k}. {labels[k]}（{len(groups[k])}）", ""]
        nums = ", ".join(f"BUG-{n:03d}" for n in sorted(groups[k]))
        lines += [nums if nums else "（无）", ""]
    lines += ["## 缺前期文档依存（须补指向真实 docs/ 前期文档）", "",
              ", ".join(f"BUG-{n:03d}" for n in sorted(no_doc)) or "（无）", "",
              "## 待补明细", ""]
    for name in sorted(orphans, key=lambda s: int(s.split("-")[1])):
        lines.append(f"- {name}: {'、'.join(orphans[name])}")
    out = "\n".join(lines) + "\n"
    if write:
        with open(TRIAGE, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(out)
        print(f"WROTE {os.path.relpath(TRIAGE, ROOT)}")
    else:
        print("\n".join(lines[:15]))
    pending = len(groups['Z']) + len(groups['D']) + len(groups['A']) + len(groups['U'])
    print(f"TRIAGE total={len(bugs)} pending={pending} "
          f"Z={len(groups['Z'])} D={len(groups['D'])} A={len(groups['A'])} "
          f"U={len(groups['U'])} C={len(groups['C'])} "
          f"no_doc_dep={len(no_doc)} no_root_cause={len(no_root)}")
    return 0


def cmd_check() -> int:
    bugs = all_bugs()
    changed = changed_bug_files()
    total_v = 0
    strict: list[str] = []
    no_doc = no_root = no_evidence = 0
    for b in bugs:
        if not b["docs"]:
            no_doc += 1
        if "根因" not in b["sections"] and "分析" not in b["sections"]:
            no_root += 1
        if "验收证据" not in b["sections"]:
            no_evidence += 1
        vs = lifecycle_violations(b)
        total_v += len(vs)
        fn = f"BUG-{b['num']:03d}.md"
        # 严格范围：本轮改动且仍未修完的档；历史 fixed/closed 只统计
        low = b["status"].lower()
        if fn in changed and ("open" in low or "in_progress" in low or "partial" in low):
            strict += [f"{fn}: {v}" for v in vs]
    print(f"CHECK bugs={len(bugs)} changed={len(changed)} violations(stock,warn)={total_v} strict={len(strict)}")
    print(f"STOCK no_doc_dep={no_doc} no_root_cause={no_root} no_evidence={no_evidence} "
          f"(存量只告警；补写工单见 --triage)")
    for s in strict:
        print("FAIL " + s)
    return 1 if strict else 0


def cmd_self_test() -> int:
    """反向证伪：违规档必须被判 FAIL，合规档必须 PASS。"""
    good = (
        "# BUG-999999: 正例\n\n- 状态: open\n\n## 现象\nX。\n\n"
        "## 根因\n假设 A 不成立，根因是 B。\n\n## 复现\n步骤。\n\n"
        "## 关联\n- 依据: `docs/rules/bug-registry.md` §一（登记格式）\n- 查重: 无重复\n"
    )
    cases = [
        ("合规档（真实前期文档+根因+关联+查重）", good, 0),
        ("缺前期文档依存", good.replace("- 依据: `docs/rules/bug-registry.md` §一（登记格式）", "- 依据: BUG-001"), 1),
        ("伪引用（路径不存在）", good.replace("docs/rules/bug-registry.md", "docs/design/not-exist.md"), 1),
        ("缺初步分析", good.replace("## 根因\n假设 A 不成立，根因是 B。\n\n", ""), 1),
        ("fixed 缺验收证据", good.replace("- 状态: open", "- 状态: fixed"), 1),
        ("复报未退认知", good + "\n## 复报记录\n又坏了，重新修了。\n", 1),
    ]
    ok = True
    with tempfile.TemporaryDirectory() as td:
        for name, text, expect_bad in cases:
            p = os.path.join(td, "BUG-" + re.search(r"BUG-(\d+)", text).group(1) + ".md")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(text)
            vs = lifecycle_violations(read_bug(p))
            got_bad = 1 if vs else 0
            flag = "PASS" if got_bad == expect_bad else "BROKEN"
            if flag == "BROKEN":
                ok = False
            print(f"SELFTEST {flag} {name}: expect_bad={expect_bad} got={got_bad} {'; '.join(vs)}")
    print("SELFTEST_RESULT " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--triage", action="store_true")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return cmd_self_test()
    if a.triage:
        return cmd_triage(a.write)
    return cmd_check()


if __name__ == "__main__":
    sys.exit(main())
