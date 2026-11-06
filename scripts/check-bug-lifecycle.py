#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""缺陷生命周期门禁（docs/rules/bug-lifecycle.md 的可执行判据）。

用法：
  python scripts/check-bug-lifecycle.py --triage [--write]   # 存量分诊分类账
  python scripts/check-bug-lifecycle.py --check              # 变更集严格校验 + 全量统计
  python scripts/check-bug-lifecycle.py --self-test          # 反向证伪（验牙）

设计口径沿用 scripts/check-bugs.py：历史存量只告警，新增/本轮改动档严格 FAIL。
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

# 兼容中英文冒号、加粗包裹（早期档写 `- **Status**:` / `- **状态**：`）；空值即缺失
FIELD_RE = re.compile(
    r"^- \*{0,2}(查重|关联|阶段|影响面|裁定锚点|被证伪假设|作废理由|用户确认|状态|Status)\*{0,2}\s*[:：]\s*(.*)$"
)
FIELD_ALIAS = {"Status": "状态"}
# §七.4：只对 发现日期 >= 2026-10-31 的登记强制 `- 用户确认:`；历史登记不追溯、不改写
DATE_RE = re.compile(r"^- \*{0,2}(发现日期|日期|Date)\*{0,2}\s*[:：]\s*(\d{4}-\d{2}-\d{2})")
CONFIRM_FROM = "2026-10-31"
SECTION_RE = re.compile(r"^##\s+(根因|验收证据|复报记录|阶段记录|关联|方案|分析)\b")

STAGES = ("记录", "分析", "讨论", "方案评审", "确定", "执行", "完成", "关闭", "回退", "作废")
EXEC_PLUS = ("执行", "完成", "关闭")
OBSOLETE_HINTS = ("前提不成立", "被本档取代", "被取代", "superseded", "误诊", "已废弃", "功能域废弃", "wontfix")


def read_bug(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return {"num": 0, "status": "", "fields": {}, "sections": set(), "text": ""}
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
    st = b["status"]
    text = b["text"]
    low = st.lower()
    if any(h.lower() in text.lower() for h in OBSOLETE_HINTS):
        return "Z"          # 可作废
    if "wontfix" in low:
        return "Z"
    if "closed" in low:
        return "C"          # 已结
    if "fixed" in low:
        conf = b["fields"].get("用户确认", "")
        if not conf or conf.startswith("pending"):
            # 生效日前的历史 fixed 不追溯（§七.4），归入已结而非待确认
            if b["fields"].get("_date", "9999-99-99") < CONFIRM_FROM:
                return "C"
            return "D"      # 已修待确认
        return "C"
    if any(k in low for k in ("open", "partial", "in_progress")):
        return "A"          # 有效未修
    return "U"              # 状态异常/未识别


def orphan_reasons(b: dict) -> list[str]:
    r = []
    if "根因" not in b["sections"] and "分析" not in b["sections"]:
        r.append("缺根因")
    if not has_ref(b):
        r.append("缺参照")
    if not b["fields"].get("阶段"):
        r.append("无阶段")
    return r


def lifecycle_violations(b: dict) -> list[str]:
    """单档的阶段/追溯硬约束。存量只告警，变更集严格。"""
    f, sec, st = b["fields"], b["sections"], b["fields"].get("阶段", "")
    v = []
    if st and st not in STAGES:
        v.append(f"- 阶段: {st} 不在枚举内")
    if st in EXEC_PLUS:
        if not f.get("裁定锚点"):
            v.append("阶段=执行/完成/关闭 但缺 - 裁定锚点:")
        if not f.get("查重"):
            v.append("阶段=执行/完成/关闭 但缺 - 查重:")
        if not has_ref(b):
            v.append("阶段=执行/完成/关闭 但缺 - 关联:")
        if "验收证据" not in sec and st in ("完成", "关闭"):
            v.append("阶段=完成/关闭 但缺 ## 验收证据")
    if st == "回退":
        if not f.get("被证伪假设"):
            v.append("回退未记录 - 被证伪假设:（代码退回而认知没退回）")
        if "复报记录" not in sec:
            v.append("回退未记录 ## 复报记录")
    if st == "作废":
        if not f.get("作废理由"):
            v.append("作废未记录 - 作废理由:")
        if "duplicate" in f.get("作废理由", "").lower() and not has_ref(b):
            v.append("作废理由=duplicate 但未指向主档 - 关联:")
    if st in ("记录", "分析", "讨论", "方案评审") and not f.get("查重"):
        v.append("建档阶段缺 - 查重:")
    if "NG" in f.get("用户确认", "") and "被证伪假设" not in f:
        v.append("用户判 NG 但未记录 - 被证伪假设:")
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
    for b in bugs:
        groups[classify(b)].append(b["num"])
        if orphan_reasons(b):
            orphans[f"BUG-{b['num']:03d}"] = orphan_reasons(b)
    labels = {
        "Z": "可作废（前提不成立/被取代/废弃/wontfix）",
        "D": "已修待确认（fixed + pending）",
        "A": "有效未修（open/partial/in_progress）",
        "C": "已结（closed 或已确认）",
        "U": "状态字段不可读（早期加粗/英文写法，属漏管档，须纳入待处理）",
    }
    lines = [
        "# 缺陷存量分诊分类账（机器生成，勿手改）",
        "",
        "> 依据 `docs/rules/bug-lifecycle.md` §五；生成：`python scripts/check-bug-lifecycle.py --triage --write`",
        "",
        f"总档数 **{len(bugs)}**；待处理 **{len(groups['Z']) + len(groups['D']) + len(groups['A']) + len(groups['U'])}**"
        f"（作废候选 {len(groups['Z'])} / 待确认 {len(groups['D'])} / 有效未修 {len(groups['A'])} / 状态不可读 {len(groups['U'])}）。",
        "",
        "| 类 | 含义 | 条数 |",
        "|---|---|---|",
    ]
    for k in "ZDACU":
        lines.append(f"| {k} | {labels[k]} | {len(groups[k])} |")
    orph = [k for k, v in orphans.items() if "缺根因" in v or "缺参照" in v]
    lines += ["", f"孤儿档（缺根因/缺参照）**{len(orph)}** 条；无阶段字段 **{sum(1 for v in orphans.values() if '无阶段' in v)}** 条。", ""]
    for k in "ZDACU":
        lines += [f"## {k}. {labels[k]}（{len(groups[k])}）", ""]
        nums = ", ".join(f"BUG-{n:03d}" for n in sorted(groups[k]))
        lines += [nums if nums else "（无）", ""]
    lines += ["## 孤儿档明细（缺根因 / 缺参照 / 无阶段）", ""]
    if orphans:
        for name in sorted(orphans, key=lambda s: int(s.split("-")[1])):
            lines.append(f"- {name}: {'、'.join(orphans[name])}")
    else:
        lines.append("（无）")
    out = "\n".join(lines) + "\n"
    if write:
        with open(TRIAGE, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(out)
        print(f"WROTE {os.path.relpath(TRIAGE, ROOT)}")
    else:
        print("\n".join(lines[:14]))
    pending = len(groups['Z']) + len(groups['D']) + len(groups['A']) + len(groups['U'])
    print(f"TRIAGE total={len(bugs)} pending={pending} "
          f"Z={len(groups['Z'])} D={len(groups['D'])} A={len(groups['A'])} "
          f"U={len(groups['U'])} C={len(groups['C'])} orphan={len(orph)}")
    return 0


def cmd_check() -> int:
    bugs = all_bugs()
    changed = changed_bug_files()
    total_v = 0
    strict: list[str] = []
    stage_seen: dict[str, int] = {}
    orphan_n = 0
    no_stage_n = 0
    no_evidence_n = 0
    for b in bugs:
        st = b["fields"].get("阶段", "")
        stage_seen[st or "(空)"] = stage_seen.get(st or "(空)", 0) + 1
        reasons = orphan_reasons(b)
        if "缺根因" in reasons or "缺参照" in reasons:
            orphan_n += 1
        if "无阶段" in reasons:
            no_stage_n += 1
        if "验收证据" not in b["sections"]:
            no_evidence_n += 1
        vs = lifecycle_violations(b)
        if vs:
            total_v += len(vs)
            fn = f"BUG-{b['num']:03d}.md"
            if fn in changed:
                strict += [f"{fn}: {v}" for v in vs]
    print(f"CHECK bugs={len(bugs)} changed={len(changed)} violations(stock,warn)={total_v} strict={len(strict)}")
    print(f"STOCK orphan={orphan_n} no_stage={no_stage_n} no_evidence={no_evidence_n} (存量只告警；见 --triage 分类账)")
    print("STAGE_DIST " + " ".join(f"{k}={v}" for k, v in sorted(stage_seen.items())))
    for s in strict:
        print("FAIL " + s)
    return 1 if strict else 0


def cmd_self_test() -> int:
    """反向证伪：违规档必须被判 FAIL，合规档必须 PASS。"""
    base = "# BUG-999999: self-test\n\n- 状态: open\n- 阶段: 记录\n"
    cases = [
        ("合规记录档", base + "- 查重: 无重复\n- 关联: 无（首个）\n\n## 根因\n假设：X。\n", 0),
        ("建档缺查重", "# BUG-999998: t\n\n- 状态: open\n- 阶段: 记录\n- 关联: 无（首个）\n", 1),
        ("执行缺裁定锚点", "# BUG-999997: t\n\n- 状态: in_progress\n- 阶段: 执行\n- 查重: 无重复\n- 关联: BUG-001\n", 1),
        ("回退缺被证伪假设", "# BUG-999996: t\n\n- 状态: open\n- 阶段: 回退\n- 查重: 无重复\n- 关联: BUG-001\n\n## 复报记录\n复报。\n", 1),
        ("作废缺理由", "# BUG-999995: t\n\n- 状态: wontfix\n- 阶段: 作废\n- 查重: 无重复\n- 关联: 无（首个）\n", 1),
    ]
    ok = True
    with tempfile.TemporaryDirectory() as td:
        for name, text, expect_bad in cases:
            p = os.path.join(td, "BUG-" + re.search(r"BUG-(\d+)", text).group(1) + ".md")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write(text)
            b = read_bug(p)
            vs = lifecycle_violations(b)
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
