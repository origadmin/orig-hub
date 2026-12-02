#!/usr/bin/env python3
"""check-flow.py — 连续处理循环（docs/rules/continuous-flow.md）的队列台账与判据。

--sync       生成 docs/bugs/QUEUE.md（本地生成物，AGENTS.md §6.2 不入库）
--check      校验队列：编号真实 / 禁空引用 / 挂起三段 / 待拍板 ≤3
--self-test  反向证伪：7 反例各自必败 + 1 正例零报错（含 WAIT:ASYNC 缺三段）
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys

DEFAULT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATES = {"READY", "WAIT:USER", "WAIT:USER:REPLACE", "WAIT:ASYNC", "BLOCKED:CONFIRM",
          "CANCELLED", "DONE"}
ITEM_RE = re.compile(r"^- ((?:BUG|TASK-WIP|PENDING)-\d+)\s*\|(.*)$")
BUG_RE = re.compile(r"\bBUG-\d{3}\b")
SECTION_RE = re.compile(r"^##\s+(.+)$", re.M)

# 反向证伪夹具（T4「待拍板超 3 条」用）。真实队列的 PENDING-001 已于 2026-11-06
# 按用户「效率优先」裁定定案并撤销，见 RESOLVED_TEXT 与 dev-efficiency.md §一。
PENDING_TEXT = (
    "- PENDING-001 | 状态:BLOCKED:CONFIRM | 阶段:讨论 | "
    "现象:两份规范对「文档索引是否强制校验」给出互斥结论，队列需明确采用哪一份 | "
    "因果:`docs/README.md §七` 写「不配门禁脚本、不加 CI job、双向一致性不做强制校验」，"
    "与 `doc-first.md §4` 的 C3 判 FAIL + 新增 CI job 互斥；不拍板则 C3 只能维持宽松口径，"
    "「所改必有所依」无法强制校验 | "
    "处置:选 A 维持 README §七 口径（C3 只校验机器块、块缺失 SKIP、CI 只阻断 C2，已按此落地）；"
    "选 B 收紧 C3 为 FAIL 并重写 README §七 | "
    "请求:拍 A / B；确认前不改 README §七 一个字，队列其余项照跑"
)

# 2026-11-06 定案留痕：CI 是远程发布闸，不进本地流程；用户未强制禁止任一做法，
# 目的（效率）已定 ⇒ 结论唯一，不再挂起、不再抛 A/B（dev-efficiency.md §一）。
RESOLVED_TEXT = (
    "- PENDING-001 | 状态:DONE | 阶段:完成 | "
    "现象:README §七 与 doc-first §4 C3 口径差异曾被挂起为待拍板 | "
    "处置:2026-11-06 效率裁定定案 —— CI 只在 push/PR 跑、本地流程不引用不挂起；"
    "CI `docs` job 保留，本地 C3 维持宽松，README §七 原文不动；见 docs/rules/dev-efficiency.md §一"
)


def read_text(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return ""


def write_text(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def parse_triage(text: str) -> tuple[dict[str, list[str]], dict[str, list[str]]]:
    """分节编号集合 + 待补明细的原因。"""
    groups: dict[str, list[str]] = {}
    cur = ""
    for line in text.splitlines():
        m = SECTION_RE.match(line)
        if m:
            title = m.group(1)
            k = title.split(".", 1)[0].strip()
            cur = k if k in ("Z", "D", "A", "C", "U") else ""
            if cur:
                groups.setdefault(cur, [])
            continue
        if cur and "BUG-" in line:
            groups[cur].extend(BUG_RE.findall(line))
    reasons: dict[str, list[str]] = {}
    for m in re.finditer(r"^- (BUG-\d{3}):\s*(.+)$", text, re.M):
        reasons.setdefault(m.group(1), []).append(m.group(2).strip())
    out: dict[str, list[str]] = {}
    for k, v in groups.items():
        out[k] = list(dict.fromkeys(v))
    return out, reasons


def wip_items(root: str) -> list[str]:
    try:
        p = subprocess.run(["git", "status", "--short"], cwd=root,
                           capture_output=True, text=True, timeout=60)
        return [l[3:].strip() for l in p.stdout.splitlines() if len(l) > 3]
    except (OSError, subprocess.SubprocessError):
        return []


def line(item: str, state: str, stage: str, phenomenon: str, action: str,
         extra: str = "") -> str:
    base = (f"- {item} | 状态:{state} | 阶段:{stage} | 现象:{phenomenon} | 处置:{action}")
    return base + (f" | {extra}" if extra else "")


def build_queue(root: str) -> str:
    triage = read_text(os.path.join(root, "docs", "bugs", "TRIAGE.md"))
    groups, reasons = parse_triage(triage)
    if not groups:
        print("check-flow: 缺 TRIAGE.md，请先跑 python scripts/check-bug-lifecycle.py --triage --write")
        return ""
    wip = wip_items(root)
    a = groups.get("A", [])
    d = groups.get("D", [])
    z = groups.get("Z", [])
    u = groups.get("U", [])
    # 2026-11-06 用户报「完全无法确认，从哪开始，怎么开始，哪个 BUG」：
    # 212 行同句模板平行排列、没有队首字段 ⇒ 队列有顺序但没有入口。
    # 这里把唯一入口放在第一屏，并显式说明下方明细不是入口。
    if wip:
        entry_id = "TASK-WIP-001"
        entry_title = "收尾工作树未提交半成品（让 diff 不带旧改动）"
        entry_action = "按 bug-lifecycle.md §一 收尾并英文 commit"
        entry_after = a[0] if a else "—"
    else:
        entry_id = a[0] if a else "—"
        entry_title = ""
        p = os.path.join(root, "docs", "bugs", entry_id + ".md")
        try:
            with open(p, "r", encoding="utf-8") as f:
                for ln in f:
                    if ln.startswith("# "):
                        entry_title = ln[2:].strip()
                        break
        except (OSError, UnicodeDecodeError):
            pass
        entry_title = entry_title or "（真实标题由 --next 从 git-bug 实读）"
        entry_action = ("补 `## 关联` 前期文档依存 → `## 根因`（可证伪假设）"
                        "→ ≥2 方案 → 执行 → `## 验收证据`")
        entry_after = "—"
    entry_block = [
        "## 本轮唯一入口（第一屏；下方 200+ 行只是分诊明细，不是入口）",
        "",
        f"- 队首: **{entry_id}** | 阶段: 分析 → 记录 → 讨论 → 方案评审 → 确定 → 执行 → 完成 → 关闭",
        f"- 真实问题: {entry_title}",
        f"- 下一步: {entry_action}",
        f"- 之后: {entry_after}（按编号升序取下一条；挂起项不阻塞）",
        "- 怎么开始: 触发词「开始 / 继续 / 全做 / 开工 / 按队列跑」即自动推进，"
        "无需再确认 `docs/rules/continuous-flow.md §一`",
        "- 实读入口: `python scripts/check_bug_content.py --next` "
        "（打印 git-bug 实体 id、站内链接、真实标题、验收命令）",
        "- 验收: `python scripts/check_bug_content.py --audit && "
        "python scripts/check-flow.py --check`",
        "",
    ]
    out = [
        "# 连续处理队列（机器生成，勿手改）",
        "",
        "> 依据 `docs/rules/continuous-flow.md`；生成：`python scripts/check-flow.py --sync`。",
        "> 触发词「开始」即按本表顺序推进；**挂起项不阻塞后续项**。本表不入库（§6.2）。",
        "",
        f"READY={len(a) + len(z) + len(u) + (1 if wip else 0)} "
        f"WAIT={len(d)} BLOCKED=0 remaining={len(a) + len(d) + len(z) + len(u)}",
        "",
    ] + entry_block + [
        "## 0. 已定案 / 冲突挂起（≤3，不可静默覆盖）",
        "",
        RESOLVED_TEXT,
        "- 说明:bin 更新占用时新增挂起态 `WAIT:USER:REPLACE`（同意）与 `CANCELLED`（取消），"
        "两者都带三段、都不阻塞后续项；见 docs/rules/dev-efficiency.md §二；"
        "2026-12-02 再增 `WAIT:ASYNC`（异步批量确认，平时不跑会话、沉默不是 OK），"
        "见 docs/rules/bug-registry.md §七.6",
        "",
        "## 1. P1 未提交半成品（先让工作树干净）",
        "",
    ]
    if wip:
        files = ", ".join(f"`{p}`" for p in wip[:8])
        out.append(line(
            "TASK-WIP-001", "READY", "执行",
            f"工作树有 {len(wip)} 个未提交文件（{files}{' 等' if len(wip) > 8 else ''}）",
            "按 bug-lifecycle §一 推到「完成」后英文 commit；半成品不得跨会话堆积"))
    else:
        out.append(line("TASK-WIP-001", "DONE", "完成", "工作树干净", "无需动作"))
    out += ["", "## 2. P3 有效未修（A，按编号升序）", ""]
    for b in a:
        why = "；".join(reasons.get(b, [])[:2]) or "有效未修，缺根因与方案"
        out.append(line(b, "READY", "分析", why,
                        "补 `## 关联` 前期文档依存 → `## 根因`（含可证伪假设）→ ≥2 方案 → 执行 → `## 验收证据`"))
    out += ["", "## 3. P4 已修待用户 dev/bin 验收（WAIT:USER / WAIT:ASYNC，不阻塞）", ""]
    for b in d:
        out.append(line(b, "WAIT:USER", "关闭", "已修，等用户按编号验收签收",
                        f"`python scripts/bug-confirm.py ok {b}` 后 git-bug close",
                        "因果:fixed 不等于 closed，签收权归用户 | "
                        f"请求:按编号确认 {b} 的 dev/bin 验收结果（OK / NG 退回 open）"))
    out += ["", "## 4. P4 可作废 / 状态不可读", ""]
    for b in z:
        out.append(line(b, "READY", "作废", "前提不成立 / 被取代 / 废弃候选",
                        "`## 关联` 写作废理由 → 走既有 `wontfix` / `closed`，禁止删档代替作废"))
    for b in u:
        out.append(line(b, "READY", "记录", "早期档 `- 状态:` 加粗/英文写法，门禁读不到",
                        "补标准 `- 状态:` 后按 A/Z/D 重新归类"))
    out += [
        "",
        "## 5. 存量补写（明细见 `docs/bugs/TRIAGE.md` 的「待补明细」）",
        "",
        "- 现象:746 份档缺 `## 根因` / `## 关联` / 前期文档依存任一 | "
        "处置:按 TRIAGE.md 逐条补实，顺序 = 前期文档依存 → 根因 → 方案 → 阶段标签 | 状态:READY",
        "",
        "> 终止条件：READY=0 且 BLOCKED/WAIT 均已显式挂起；连续两轮 remaining 不降 = 流程失效。",
    ]
    return "\n".join(out) + "\n"


# ------------------------------------------------------------------ 判据
def validate(text: str, root: str) -> list[str]:
    errors: list[str] = []
    section = ""
    pending = 0
    counts = {"READY": 0, "WAIT:USER": 0, "WAIT:USER:REPLACE": 0, "WAIT:ASYNC": 0,
              "BLOCKED:CONFIRM": 0, "CANCELLED": 0, "DONE": 0}
    for lineno, raw in enumerate(text.splitlines(), 1):
        m = SECTION_RE.match(raw)
        if m:
            section = m.group(1)
            continue
        if not raw.startswith("- "):
            continue
        if not ITEM_RE.match(raw):
            continue            # §5 的汇总行不是队列项，不参与逐项校验
        item = ITEM_RE.match(raw)
        assert item
        item_id, body = item.group(1), item.group(2)
        kv: dict[str, str] = {}
        for cell in body.split("|"):
            if ":" in cell:
                k, v = cell.strip().split(":", 1)
                kv[k.strip()] = v.strip()
        # 编号真实性
        if item_id.startswith("BUG-"):
            p = os.path.join(root, "docs", "bugs", item_id + ".md")
            if not os.path.isfile(p):
                errors.append(f"L{lineno} {item_id} 档不存在（幽灵编号）")
        # 禁空引用（BUG-804）
        for k in ("现象", "处置"):
            if not kv.get(k) or kv[k] in ("—", "-", "无"):
                errors.append(f"L{lineno} {item_id} 缺非空「{k}」——只给编号 = 汇报未完成")
        state = kv.get("状态", "")
        if state not in STATES:
            errors.append(f"L{lineno} {item_id} 非法状态 {state!r}")
        else:
            counts[state] += 1
        # 挂起必须三段
        if state in ("WAIT:USER", "WAIT:USER:REPLACE", "WAIT:ASYNC", "BLOCKED:CONFIRM"):
            for k in ("因果", "处置", "请求"):
                if not kv.get(k):
                    errors.append(f"L{lineno} {item_id} 挂起项缺「{k}」段")
        if section.startswith("0.") and state in ("WAIT:USER", "WAIT:USER:REPLACE",
                                                  "WAIT:ASYNC", "BLOCKED:CONFIRM"):
            pending += 1
    if pending > 3:
        errors.append(f"§0 待拍板 {pending} 条，超过 AGENTS.md §8 的 3 条上限")
    hold = (counts["WAIT:USER"] + counts["WAIT:USER:REPLACE"]
            + counts["WAIT:ASYNC"] + counts["BLOCKED:CONFIRM"])
    print(f"QUEUE READY={counts['READY']} WAIT={counts['WAIT:USER']} "
          f"REPLACE={counts['WAIT:USER:REPLACE']} ASYNC={counts['WAIT:ASYNC']} "
          f"BLOCKED={counts['BLOCKED:CONFIRM']} "
          f"CANCELLED={counts['CANCELLED']} DONE={counts['DONE']} "
          f"pending={pending} remaining={counts['READY'] + hold}")
    return errors


def self_test(root: str) -> int:
    ok_head = "# queue\n\n## 2. A\n\n"
    bug = "BUG-001"  # 仅用于反例；正例用 PENDING-001，避免依赖已迁出的 md 档
    cases = [
        ("T1 缺处置", ok_head + f"- {bug} | 状态:READY | 现象:有现象 | 处置: \n", True),
        ("T2 幽灵编号", ok_head + "- BUG-999 | 状态:READY | 现象:x | 处置:y\n", True),
        ("T3 挂起缺三段", ok_head + f"- {bug} | 状态:WAIT:USER | 现象:x | 处置:y\n", True),
        ("T4 待拍板超 3 条", "## 0. 挂起\n\n" + (PENDING_TEXT + "\n") * 4, True),
        ("T5 正例", ok_head + "- PENDING-001 | 状态:READY | 现象:有现象 | 处置:有处置\n", False),
        ("T6 REPLACE 挂起缺三段",
         ok_head + f"- {bug} | 状态:WAIT:USER:REPLACE | 现象:x | 处置:y\n", True),
        ("T7 定案项不得伪装成待拍板",
         "## 0. 已定案\n\n" + RESOLVED_TEXT + "\n", False),
        ("T8 WAIT:ASYNC 挂起缺三段",
         ok_head + f"- {bug} | 状态:WAIT:ASYNC | 现象:x | 处置:y\n", True),
    ]
    passed = 0
    for name, text, expect_fail in cases:
        errs = validate(text, root)
        ok = bool(errs) if expect_fail else not errs
        print(f"  {name}: {'PASS' if ok else 'BROKEN'} errors={len(errs)}")
        passed += int(ok)
    print(f"check-flow: --self-test {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=DEFAULT_ROOT)
    ap.add_argument("--queue", default=None)
    ap.add_argument("--sync", action="store_true")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    root = os.path.abspath(args.root)
    qpath = args.queue or os.path.join(root, "docs", "bugs", "QUEUE.md")

    if args.self_test:
        return self_test(root)
    if args.sync:
        text = build_queue(root)
        if not text:
            return 1
        write_text(qpath, text)
        print(f"check-flow: SYNC → {os.path.relpath(qpath, root)}")
        errs = validate(text, root)
        for e in errs[:10]:
            print("  FAIL " + e)
        print(f"check-flow: SYNC {'OK' if not errs else 'FAIL'} ({len(errs)} 项)")
        return 1 if errs else 0
    text = read_text(qpath)
    if not text:
        print("check-flow: FAIL - 队列台账不存在，请先 --sync")
        return 1
    errs = validate(text, root)
    for e in errs[:20]:
        print("  FAIL " + e)
    print(f"check-flow: {'OK' if not errs else 'FAIL'} ({len(errs)} 项违规)")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
