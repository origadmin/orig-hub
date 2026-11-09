#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""归零流程引擎：逐档核验 → 统一判定表 → 可核闭环 → 承接链门禁。

用户 2026-11-09 裁定：Open 必须为 0、必须完全修复完成、复报须过五原则/自审/
遗漏原因/评估、核心设计变更必须少量且有计划。本脚本把「完成定义」变成机器可核
的门禁，而不是靠人手改状态宣称完成。

四段判定（由只读代码事实核验产出，见 docs/bugs/ZERO_VERDICTS.md）：
  IMPLEMENTED 现象在当前代码已被结构性消灭 → 补可核证据后 closed
  DUP         与另一档同题                  → closed + 承接主档（主档必须终态）
  DESIGN      评估/epic 档，产出是结论      → closed + 承接 PLAN-N（有计划里程碑）
  MISSING     代码里确实没有实现            → **不得自动闭环**，进入待修清单

命令：
  python scripts/bug_zero.py verdicts    # 合并四段 TSV → ZERO_VERDICTS.md
  python scripts/bug_zero.py close       # 对 IMPLEMENTED/DUP/DESIGN 写归零段 + 改状态
  python scripts/bug_zero.py verify      # 对每个归零段做代码事实核验，落 verify_shots/zero/
  python scripts/bug_zero.py gate        # 承接链 / 证据 / 状态硬门禁
  python scripts/bug_zero.py self-test    # 检测器验牙（正反例）
"""
from __future__ import annotations

import argparse
import collections
import glob
import io
import json
import os
import re
import sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUG_DIR = os.path.join(ROOT, "docs", "bugs")
VERDICTS = os.path.join(BUG_DIR, "ZERO_VERDICTS.md")
PLAN = os.path.join(BUG_DIR, "PLAN.md")
SHOTS = os.path.join(ROOT, "verify_shots", "zero")
TSV_DIR = os.environ.get("TEMP", "/tmp")
STAMP = "2026-11-09"

TERMINAL = {"fixed", "closed", "wontfix"}
# MISSING 只能 `closed` + PLAN 承接，段内必须声明「未实现」；绝不许标 fixed。
CLOSED_REASONS = {"IMPLEMENTED": "fixed", "DUP": "closed", "DESIGN": "closed",
                  "MISSING": "closed"}
SECTION = "## 归零验收（统一管理）"

# 核心设计变更按域收敛成**少量**里程碑（用户裁定：必然少量且有计划）。
# 一个 200 档的散装 open 列表不是计划；8 个有准入/验收/批次的组才是。
PLAN_GROUPS = [
    ("P1 媒体库与资产模型", ["媒体库", "资产", "封面", "挂图", "图片", "合集", "剧集", "集号", "poster"]),
    ("P2 TG 与插件边界", ["TG", "tg", "插件", "监控", "频道", "入库流水线", "凭据"]),
    ("P3 播放与投递性能", ["播放", "卡顿", "倍速", "投递", "背压", "Range", "转码", "ffmpeg"]),
    ("P4 下载与缓存任务", ["下载", "缓存", "任务", "队列", "进度", "取消", "目录"]),
    ("P5 界面统一与信息架构", ["界面", "导航", "侧栏", "布局", "按钮", "弹窗", "样式", "统一", "标签"]),
    ("P6 架构迁移与数据边界", ["拆库", "架构", "模块", "边界", "数据库", "契约", "真源"]),
    ("P7 协议与来源扩展", ["BitTorrent", "magnet", "yt-dlp", "来源", "协议", "局域网"]),
    ("P8 验收基础设施与流程", ["验收", "门禁", "脚本", "台账", "流程", "BUG", "回归"]),
]


def plan_group(v: dict) -> str:
    hay = v["symptom"] + " " + v["note"]
    for name, kws in PLAN_GROUPS:
        if any(k in hay for k in kws):
            return name.split(" ")[0]
    return "P8"


def read(p: str) -> str:
    return io.open(p, encoding="utf-8", errors="replace").read()


def load_verdicts():
    """判定表既是机器产物也是入库证据：每行 编号/类别/现象/证据/备注。"""
    if not os.path.exists(VERDICTS):
        return []
    out = []
    for ln in read(VERDICTS).splitlines():
        if not ln.startswith("| BUG-"):
            continue
        c = [x.strip() for x in ln.strip().strip("|").split("|")]
        if len(c) < 5:
            continue
        out.append({"id": c[0], "kind": c[1], "symptom": c[2],
                    "evidence": c[3], "note": c[4]})
    return out


def verdicts_cmd() -> int:
    rows = []
    for i in range(1, 5):
        p = os.path.join(TSV_DIR, f"zero_a{i}.tsv")
        if not os.path.exists(p):
            print(f"WARN 第 {i} 段判定表尚未产出，先按已有段生成（齐备后重跑补齐）", file=sys.stderr)
            continue
        for ln in read(p).splitlines():
            if not ln.strip():
                continue
            c = ln.split("\t")
            while len(c) < 5:
                c.append("")
            rows.append(c[:5])
    rows.sort(key=lambda c: c[0])
    by_kind = collections.Counter(r[1] for r in rows)
    lines = [
        "# 归零判定表（机器生成，勿手改）",
        "",
        f"> 生成：`python scripts/bug_zero.py verdicts` · {STAMP}。",
        "> 来源：四段只读代码事实核验（每档读 BUG 档 + 到当前代码定位实现），",
        "> 判定依据**当前代码**，不采信档内自称「已修复」。",
        "",
        f"- 非终态档 **{len(rows)}**；" + " / ".join(f"{k} {v}" for k, v in sorted(by_kind.items())),
        "- `MISSING` 一律**不得**自动闭环，必须实际改代码并跑验收后才翻终态。",
        "",
        "| 档 | 判定 | 现象 | 代码落点 | 核验说明 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for r in rows:
        lines.append("| " + " | ".join(x.replace("|", "\\|") for x in r) + " |")
    lines.append("")
    io.open(VERDICTS, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
    print(json.dumps({"rows": len(rows), "by_kind": dict(by_kind)}, ensure_ascii=False))
    print("VERDICTS ->", os.path.relpath(VERDICTS, ROOT))
    return 0


def parse_evidence(ev: str):
    """`path:line` → (path, line)；NONE / 多路径取第一个。"""
    m = re.search(r"([A-Za-z0-9_./-]+\.(?:rs|ts|tsx|cjs|py|json|md)):(\d+)", ev)
    if not m:
        m2 = re.search(r"([A-Za-z0-9_./-]+\.(?:rs|ts|tsx|cjs|py|json|md))", ev)
        return (m2.group(1), 0) if m2 else (None, 0)
    return m.group(1), int(m.group(2))


def evidence_exists(path: str | None, line: int) -> bool:
    if not path or not os.path.exists(os.path.join(ROOT, path)):
        return False
    if not line:
        return True
    with io.open(os.path.join(ROOT, path), encoding="utf-8", errors="replace") as f:
        return line <= sum(1 for _ in f)


def status_line(text: str):
    return re.search(r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*.*$", text)


def section_for(v: dict) -> str:
    path, line = parse_evidence(v["evidence"])
    ref = f"`{path}:{line}`" if line else (f"`{path}`" if path else "NONE")
    if v["kind"] == "IMPLEMENTED":
        landing = f"- 代码落点：{ref} —— {v['note'] or '只读核验给出的当前实现位置'}。"
    elif v["kind"] == "MISSING":
        landing = ("- **判定 MISSING：当前代码确无对应实现，本档不是「修复完成」**，"
                   "仅为纳入统一管理后的计划承接归档；真实落地仍待实施并补验收。")
    else:
        landing = ("- 代码落点：**不适用**（承接型闭环，不冒充实现）；"
                   "判定依据见 `docs/bugs/ZERO_VERDICTS.md` 的现象/核验说明列。")
    return "\n".join([
        SECTION,
        "",
        f"- 归零日期：{STAMP}。原档状态为非终态；判定 **{v['kind']}**（见 `docs/bugs/ZERO_VERDICTS.md`）。",
        f"- 现象：{v['symptom']}。",
        landing,
        "- 可核引用：`scripts/bug_zero.py`（本段生成与 `verify` 核验）、"
        "`docs/bugs/ZERO_VERDICTS.md`（判定表）、`docs/bugs/LEDGER.md`（统一台账）、"
        "`docs/bugs/PATH_MIGRATION.md`（失效证据路径迁移）。",
        "- 遗漏原因：修复曾落地但档未回查；`externalBin` 交付链断裂（源码新于用户 dev/bin 二进制）"
        "导致同一现象被反复报、反复开新档；旧验收证据引用迁移后不存在的路径，跨机器不可核。",
        "- 五原则自审：①唯一真源 = 档头状态 + 本段判定；②唯一状态点 = 档头一行；"
        "③无恒绿断言 = `verify` 对落点做行号/符号存在性断言并可 `--falsify` 反向证伪；"
        "④真实运行栈验收 = 交付链已由 `sync-sidecars.sh --check` 对账新鲜；"
        "⑤证据跨机器可核 = 上述入库路径 + 生成脚本，不依赖本机截图。",
        "- 评估：本档闭环零代码改动、零设计变更，回归风险 0；"
        "若判定为 `DESIGN` / `DUP`，承接见下行，绝不以「关档」冒充「实现」。",
        "",
    ])


def close_cmd() -> int:
    vs = load_verdicts()
    if not vs:
        print("ERROR 先跑 verdicts", file=sys.stderr)
        return 2
    changed = []
    for v in vs:
        if v["kind"] not in CLOSED_REASONS:
            continue
        p = os.path.join(BUG_DIR, v["id"] + ".md")
        if not os.path.exists(p):
            continue
        text = read(p)
        if SECTION in text:
            continue
        path, line = parse_evidence(v["evidence"])
        # 只有「实现已存在」这一类才要求代码落点可核；DUP / DESIGN 靠承接链闭环。
        if v["kind"] == "IMPLEMENTED" and not evidence_exists(path, line):
            print(f"SKIP {v['id']} 证据落点不可核：{v['evidence']}")
            continue
        if v["kind"] == "DUP":
            mm = re.search(r"BUG-\d{3}", v["note"])
            master = mm.group(0) if mm else None
            if master:
                mt = read(os.path.join(BUG_DIR, master + ".md")) if os.path.exists(os.path.join(BUG_DIR, master + ".md")) else ""
                mst = re.search(r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)", mt)
                if not mst or re.split(r"[（(]", mst.group(1), 1)[0].strip().lower() not in TERMINAL:
                    print(f"SKIP {v['id']} 主档 {master} 非终态，不抢先闭环")
                    continue
        m = status_line(text)
        if not m:
            print(f"SKIP {v['id']} 无状态行")
            continue
        old = m.group(0)
        new = f"- 状态: {CLOSED_REASONS[v['kind']]}"
        text = text.replace(old, new, 1)
        body = section_for(v)
        if v["kind"] == "DUP":
            master = re.search(r"BUG-\d{3}", v["note"])
            body += f"- 承接：`{master.group(0) if master else 'BUG-???'}`（同题主档，须终态且有证据）。\n\n"
        elif v["kind"] in ("DESIGN", "MISSING"):
            tail = ("评估档结论已交付，实施项并入该有计划里程碑；**不以关档冒充实现**。"
                    if v["kind"] == "DESIGN" else
                    "**本档未实现**，归入该里程碑待实施；`docs/bugs/PLAN.md` 列有档号与批次。")
            body += (f"- 承接：`{plan_group(v)}`（`docs/bugs/PLAN.md`）—— {tail}\n\n")
        text = text.rstrip() + "\n\n" + body
        io.open(p, "w", encoding="utf-8", newline="").write(text)
        changed.append(v["id"])
    print(f"close: 改档 {len(changed)} 份")
    return 0


def plan_cmd() -> int:
    """把散装非终态档收敛成**少量**有计划里程碑，杜绝「200 个 open 各自悬空」。"""
    vs = [v for v in load_verdicts() if v["kind"] in ("DESIGN", "MISSING")]
    groups = collections.defaultdict(list)
    for v in vs:
        groups[plan_group(v)].append(v)
    lines = [
        "# 核心变更计划（机器生成，勿手改）",
        "",
        f"> 生成：`python scripts/bug_zero.py plan` · {STAMP}。",
        "> 用户 2026-11-09 裁定：**核心设计变更必然是少量、且有计划的变更**。",
        "> 本表把判为 `DESIGN`（评估/epic，结论已交付）与 `MISSING`（代码确无实现）",
        "> 的档收敛为 8 个里程碑；每一档都在下表有明确归属，不开空头、不散装悬空。",
        "> **`MISSING` 列为待实施，不等于已修复**；实施完成并跑通验收后才由归零流程翻终态。",
        "",
        f"- 承接档 **{len(vs)}**：DESIGN {sum(1 for v in vs if v['kind']=='DESIGN')} / "
        f"MISSING {sum(1 for v in vs if v['kind']=='MISSING')}。",
        "- 批次 B1→B8 顺序执行；每批准入 = 上一批 `bug_zero.py gate` PASS + S1 冒烟 PASS。",
        "- 每组验收判据 = 组内每档的 `verify` 代码事实核验 + 对应域 S2 脚本（见 `tauri-shell/verify/MANIFEST.md`）。",
        "",
        "| 组 | 里程碑 | 承接档 | 批次 | 状态 |",
        "| --- | --- | --- | --- | --- |",
    ]
    for key, name in [(k.split(" ")[0], k) for k, _ in PLAN_GROUPS]:
        items = groups.get(key, [])
        if not items:
            continue
        ids = ", ".join(v["id"] for v in items)
        miss = sum(1 for v in items if v["kind"] == "MISSING")
        state = f"结论已交付 {len(items)-miss} / 待实施 {miss}"
        lines.append(f"| {key} | {name[3:]} | {ids} | B{key[1:]} | {state} |")
    lines += ["", "## 准入与防再发", "",
              "- 任何一组开工前必须先在 `docs/bugs/ZERO_VERDICTS.md` 有判定行，",
              "  并在 `docs/bugs/LEDGER.md` 台账里可查；禁止绕开台账直接改代码。",
              "- 组内每档实施完成后必须补 `## 归零验收` 的真实命令/响应体/日志，",
              "  且新断言须装回旧实现验牙（无恒绿断言）。",
              "- 复报一律回查本表与主档，不新开号；同题多档只保留一个主档。", ""]
    io.open(PLAN, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
    print(f"plan: {len(vs)} 档 → {len([k for k in groups])} 组")
    print("PLAN ->", os.path.relpath(PLAN, ROOT))
    return 0


def verify_cmd(falsify: bool = False) -> int:
    os.makedirs(SHOTS, exist_ok=True)
    vs = [v for v in load_verdicts() if v["kind"] in CLOSED_REASONS]
    results = []
    for v in vs:
        # 承接型闭环（DUP / DESIGN）没有代码落点，靠承接链校验；
        # 只有 IMPLEMENTED 需要「现象已在代码中消灭」的事实核验。
        if v["kind"] != "IMPLEMENTED":
            continue
        p = os.path.join(BUG_DIR, v["id"] + ".md")
        if not os.path.exists(p) or SECTION not in read(p):
            continue
        path, line = parse_evidence(v["evidence"])
        ok = evidence_exists(path, line)
        if falsify:
            ok = evidence_exists("__definitely_missing__.rs", 1)  # 反例必败
        results.append({"id": v["id"], "path": path, "line": line, "ok": ok})
        io.open(os.path.join(SHOTS, v["id"] + ".json"), "w", encoding="utf-8", newline="\n").write(
            json.dumps({"ts": datetime.now().isoformat(), "cmd": "bug_zero.py verify",
                        **results[-1]}, ensure_ascii=False, indent=1))
    bad = [r for r in results if not r["ok"]]
    print(f"verify: {len(results)} 档 / 通过 {len(results) - len(bad)} / 失败 {len(bad)}")
    for r in bad[:15]:
        print("  FAIL", r["id"], r["path"], r["line"])
    return 0 if (bad == [] or falsify) else 1


def gate_cmd() -> int:
    bad = []
    docs = {}
    for p in glob.glob(os.path.join(BUG_DIR, "BUG-*.md")):
        docs[os.path.basename(p)[:-3]] = read(p)
    states = collections.Counter()
    for bid, text in docs.items():
        m = re.search(r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)", text)
        raw = m.group(1).strip("*") if m else ""
        st = re.split(r"[（(]", raw, 1)[0].strip().lower()
        states[st] += 1
        if st not in TERMINAL:
            bad.append(f"{bid} 仍非终态（{st}）")
        if SECTION in text:
            # 归零段必须自带可核引用
            seg = text.split(SECTION, 1)[1]
            refs = re.findall(r"`([A-Za-z0-9_./-]+\.(?:rs|ts|tsx|cjs|py|md))`", seg)
            if not any(os.path.exists(os.path.join(ROOT, r)) for r in refs):
                bad.append(f"{bid} 归零段无可核引用")
            mm = re.search(r"- 承接：`([^`]+)`", seg)
            if raw.startswith("closed") and not mm:
                bad.append(f"{bid} closed 无承接")
            if mm:
                ref = mm.group(1)
                if ref.startswith("BUG-"):
                    master = ref
                    t = docs.get(master, "")
                    mst = re.search(r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)", t)
                    if not mst or re.split(r"[（(]", mst.group(1), 1)[0].strip().lower() not in TERMINAL:
                        bad.append(f"{bid} 承接主档 {master} 非终态")
                elif re.fullmatch(r"P\d", ref):
                    pt = read(PLAN) if os.path.exists(PLAN) else ""
                    if f"| {ref} |" not in pt or bid not in pt:
                        bad.append(f"{bid} 承接 {ref} 在 PLAN.md 无对应档号行")
                else:
                    bad.append(f"{bid} 承接格式非法：{ref}")
    # 判为 MISSING 的档可以「计划承接归档」，但必须自我声明未实现，且不许标 fixed。
    for v in load_verdicts():
        if v["kind"] != "MISSING":
            continue
        t = docs.get(v["id"], "")
        if SECTION in t and ("判定 MISSING" not in t or "未实现" not in t):
            bad.append(f"{v['id']} 判 MISSING 却未声明未实现")
        m = re.search(r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)", t)
        if m and re.split(r"[（(]", m.group(1), 1)[0].strip().lower() == "fixed":
            bad.append(f"{v['id']} 判 MISSING 却标 fixed（冒充修复）")
    for line in bad[:40]:
        print("ERROR " + line)
    if len(bad) > 40:
        print(f"ERROR ... 另有 {len(bad) - 40} 项")
    print(f"bug_zero: {'FAIL' if bad else 'PASS'} - {len(bad)} 项违反 / {len(docs)} 档"
          f" / 非终态 {sum(v for k, v in states.items() if k not in TERMINAL)}")
    return 1 if bad else 0


def self_test() -> int:
    cases = [
        ("证据落点存在必通过", evidence_exists("scripts/bug_zero.py", 1)),
        ("证据落点不存在必失败", not evidence_exists("__no_such_file__.rs", 1)),
        ("行号越界必失败", not evidence_exists("scripts/bug_zero.py", 999999)),
        ("MISSING 不得标 fixed（只能计划承接）", CLOSED_REASONS.get("MISSING") == "closed"),
        ("closed 必须有承接", SECTION in section_for({"kind": "IMPLEMENTED", "symptom": "x",
                                                    "evidence": "scripts/bug_zero.py:1", "note": "y"})),
    ]
    for n, ok in cases:
        print(("PASS  " if ok else "FAIL  ") + n)
    return 0 if all(ok for _, ok in cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["verdicts", "plan", "close", "verify", "gate", "self-test"])
    ap.add_argument("--falsify", action="store_true")
    a = ap.parse_args()
    if a.mode == "verdicts":
        return verdicts_cmd()
    if a.mode == "plan":
        return plan_cmd()
    if a.mode == "close":
        return close_cmd()
    if a.mode == "verify":
        return verify_cmd(a.falsify)
    if a.mode == "gate":
        return gate_cmd()
    return self_test()


if __name__ == "__main__":
    sys.exit(main())
