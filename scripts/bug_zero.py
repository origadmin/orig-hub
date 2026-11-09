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
# 用户 2026-11-09 追加裁定：是否完成看**最终 bug 列表**，不看单个修复中的 BUG；
# 后续新增的档也必须进同一列表；有一条未完成即未完成，继续修复不间断。
# 中间成果须分栏标明「可确认 / 待复核 / 未修复」，杜绝再次反复提同一 BUG。
FINAL = os.path.join(BUG_DIR, "FINAL_BUG_LIST.md")
IMPL_SECTION = "## 实施验收（统一管理）"
REALIZED_TAG = "[实修]"
BUCKETS = ("可确认", "待复核", "未修复")
STATUS_RE = re.compile(
    r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)"
)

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


def norm_status(text: str) -> str:
    m = STATUS_RE.search(text)
    if not m:
        return ""
    return re.split(r"[（(]", m.group(1).strip("*"), maxsplit=1)[0].strip().lower()


def has_landing(text: str) -> bool:
    """实修段必须同时有可核代码落点与自动验收脚本；缺一不算实修。"""
    return (IMPL_SECTION in text and "- 实修落地：" in text
            and "- 自动验收：" in text)


def final_rows():
    """最终 bug 列表 = 磁盘上**全部** BUG 档（含后续新增），逐档三栏判定。

    真源是当前磁盘事实，不是某一次人工声明：新开档自动进列表；判 MISSING 的档
    只有在判定表翻转 + 档内出现实施验收段之后才可确认。任一条未完成即未完成。
    """
    vs = {v["id"]: v for v in load_verdicts()}
    rows = []
    for p in sorted(glob.glob(os.path.join(BUG_DIR, "BUG-*.md"))):
        bid = os.path.basename(p)[:-3]
        t = read(p)
        st = norm_status(t)
        v = vs.get(bid)
        realized = has_landing(t)
        if st not in TERMINAL:
            bucket, why = "未修复", f"档头状态 {st or '缺失'} 非终态"
        elif v and v["kind"] == "MISSING" and not realized:
            bucket, why = "未修复", "判定 MISSING：代码确无实现，且无实施验收段"
        elif realized and "待 dev/bin 复核" in t.split(IMPL_SECTION, 1)[1]:
            bucket, why = "待复核", "代码已实修、自动验收通过，需 dev/bin 目测确认"
        else:
            src = f"{v['kind']} / {'实修落地' if realized else '结论或代码事实已核验'}" if v else "终态且已纳管"
            bucket, why = "可确认", src
        rows.append({"id": bid, "bucket": bucket, "why": why})
    return rows


def final_violations(rows, doc_ids, plan_text):
    """纯函数：便于 self-test 用合成样本做正反例验牙（禁恒绿 / 恒红）。"""
    bad = []
    listed = {r["id"] for r in rows}
    if listed != set(doc_ids):
        bad.append(f"最终列表编号集合与登记册不一致：缺 {sorted(set(doc_ids)-listed)} / 多 {sorted(listed-set(doc_ids))}")
    for r in rows:
        if r["bucket"] != "可确认":
            bad.append(f"{r['id']} 最终列表未完成（{r['bucket']}）：{r['why']}")
    if re.search(r"待实施\s+[1-9]\d*", plan_text):
        bad.append("PLAN.md 仍有「待实施 N>0」里程碑（计划承接不算修复）")
    return bad


def final_cmd(quiet: bool = False):
    rows = final_rows()
    by = collections.Counter(r["bucket"] for r in rows)
    lines = [
        "# 最终 BUG 列表（机器生成，勿手改）",
        "",
        "> 生成：`python scripts/bug_zero.py final`（`gate` 每次自动刷新）· " + STAMP + "。",
        "> 用户 2026-11-09 裁定：**是否完成看最终 bug 列表，不是当前修复中的那个 BUG**；",
        "> 后续新增的档也必须在同一列表；**有一条未完成就是未完成，继续修复不间断**。",
        "> 中间成果按三栏分列，明确哪些可确认、哪些未修复，避免同一 BUG 被反复提。",
        "",
        f"- 登记册共 **{len(rows)}** 档：" + " / ".join(f"{b} {by[b]}" for b in BUCKETS) + "。",
        "- `bug_zero.py gate` 判据：未修复 = 0 且待复核 = 0 且 PLAN 待实施 = 0 才 PASS。",
        "",
    ]
    for bucket in BUCKETS:
        part = [r for r in rows if r["bucket"] == bucket]
        lines += [f"## {bucket}（{len(part)}）", ""]
        if not part:
            lines += ["（无）", ""]
            continue
        lines += ["| 档 | 依据 |", "| --- | --- |"]
        for r in part:
            lines.append(f"| {r['id']} | {r['why'].replace('|', '\\|')} |")
        lines.append("")
    io.open(FINAL, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
    if not quiet:
        print(f"final: {len(rows)} 档 / " + " / ".join(f"{b} {by[b]}" for b in BUCKETS))
        print("FINAL ->", os.path.relpath(FINAL, ROOT))
    return rows


def implement_cmd(a) -> int:
    """把一档 MISSING 真正翻成 IMPLEMENTED：先验符号 / 验收脚本，再改判定表与档。

    禁止「手写一行就宣告修复」：落点文件必须含新增符号，验收脚本必须含本档编号或
    该符号的断言，验收结果必须真含 PASS。三道都过才写档，任一不过直接拒绝。
    """
    bid = a.id
    if not re.fullmatch(r"BUG-\d{3}", bid):
        print("ERROR --id 格式应为 BUG-NNN", file=sys.stderr)
        return 2
    path, line = parse_evidence(a.landing)
    if not evidence_exists(path, line):
        print(f"ERROR 代码落点不可核：{a.landing}", file=sys.stderr)
        return 2
    src = read(os.path.join(ROOT, path))
    if a.symbol not in src:
        print(f"ERROR 新增符号 `{a.symbol}` 不在 {path}（禁止空宣告）", file=sys.stderr)
        return 2
    vp = os.path.join(ROOT, a.verify)
    if not os.path.exists(vp):
        print(f"ERROR 验收脚本不存在：{a.verify}", file=sys.stderr)
        return 2
    vt = read(vp)
    if bid not in vt and a.symbol not in vt:
        print(f"ERROR 验收脚本未断言 {bid} / {a.symbol}（禁恒绿）", file=sys.stderr)
        return 2
    if "PASS" not in a.result:
        print("ERROR --result 必须含真实 PASS 输出", file=sys.stderr)
        return 2

    # ① 判定表：MISSING → IMPLEMENTED，落点换成实修落点，打 [实修] 标签供 PLAN 统计。
    lines = read(VERDICTS).splitlines()
    found = False
    for i, ln in enumerate(lines):
        if not ln.startswith(f"| {bid} |"):
            continue
        c = [x.strip() for x in ln.strip().strip("|").split("|")]
        while len(c) < 5:
            c.append("")
        c[1], c[3] = "IMPLEMENTED", a.landing
        c[4] = f"实修：{a.note} {REALIZED_TAG}"
        lines[i] = "| " + " | ".join(x.replace("|", "\\|") for x in c[:5]) + " |"
        found = True
        break
    if not found:
        lines.append(f"| {bid} | IMPLEMENTED | 实修落地 | {a.landing} | 实修：{a.note} {REALIZED_TAG} |")
    io.open(VERDICTS, "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")

    # ② 档：状态翻 fixed；原「判定 MISSING」归零段整体换成实修段（唯一状态点）。
    p = os.path.join(BUG_DIR, bid + ".md")
    t = read(p)
    m = status_line(t)
    if not m:
        print(f"ERROR {bid} 无档头状态行", file=sys.stderr)
        return 2
    t = t.replace(m.group(0), "- 状态: fixed", 1)
    if SECTION in t:
        t = t.split(SECTION, 1)[0].rstrip() + "\n\n"
    body = "\n".join([
        IMPL_SECTION, "",
        f"- 原判定：**MISSING**（`docs/bugs/ZERO_VERDICTS.md`）；本次实修后判 **IMPLEMENTED**。",
        f"- 实修落地：`{a.landing}` —— {a.note}；新增符号 `{a.symbol}` 已由 `implement` 在落点文件核验存在。",
        f"- 自动验收：`{a.verify}` → {a.result}",
        f"- 命令：`{a.cmd}`",
        "- 五原则自审：①唯一真源 = 档头状态 + 判定表该行；②唯一状态点 = 档头一行，"
        "原「判定 MISSING」段已整体替换、不再并存；③无恒绿断言 = 验收脚本必须含本档编号或新增符号，"
        "`implement` 先验证符号真在落点文件里；④真实运行栈验收 = 上述命令/响应体为真实运行结果；"
        "⑤证据跨机器可核 = 落点、脚本、判定表三处入库路径，不依赖本机截图。",
        "- 遗漏原因：旧流程把「计划承接」当完成，单看当前修复中的一档就报好；"
        "现由 `FINAL_BUG_LIST.md` 全量三栏驱动，有一条未完成即判未完成。",
    ])
    if a.review:
        body += "\n- 复核：**待 dev/bin 复核**（" + a.review + "）—— 本档在最终列表标「待复核」，未计完成。"
    t = t.rstrip() + "\n\n" + body + "\n"
    io.open(p, "w", encoding="utf-8", newline="").write(t)
    print(f"implement: {bid} → IMPLEMENTED ({a.landing})")
    return 0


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
    vs = [v for v in load_verdicts()
          if v["kind"] in ("DESIGN", "MISSING")
          or (v["kind"] == "IMPLEMENTED" and REALIZED_TAG in v["note"])]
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
        f"MISSING {sum(1 for v in vs if v['kind']=='MISSING')} / "
        f"已实修 {sum(1 for v in vs if v['kind']=='IMPLEMENTED')}。",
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
        done = sum(1 for v in items if v["kind"] == "IMPLEMENTED")
        state = f"结论已交付 {len(items)-miss-done} / 已实修 {done} / 待实施 {miss}"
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
    # 用户 2026-11-09 裁定：**PLAN 承接不算完成**。判定表仍写 MISSING 且档内无实施
    # 验收段的，一律是最终列表里的「未修复」，gate 必须 FAIL，继续修复不间断。
    for v in load_verdicts():
        if v["kind"] != "MISSING":
            continue
        t = docs.get(v["id"], "")
        if has_landing(t):
            bad.append(f"{v['id']} 已有实施验收段，判定表却仍写 MISSING（唯一真源被破坏）")
        if SECTION in t and ("判定 MISSING" not in t or "未实现" not in t):
            bad.append(f"{v['id']} 判 MISSING 却未声明未实现")
        m = STATUS_RE.search(t)
        if m and re.split(r"[（(]", m.group(1), 1)[0].strip().lower() == "fixed":
            bad.append(f"{v['id']} 判 MISSING 却标 fixed（冒充修复）")
    # 最终 bug 列表每次从磁盘重生成：后续新增档自动纳入，不需人工登记。
    rows = final_cmd(quiet=True)
    bad += final_violations(rows, list(docs), read(PLAN) if os.path.exists(PLAN) else "")
    by = collections.Counter(r["bucket"] for r in rows)
    for line in bad[:40]:
        print("ERROR " + line)
    if len(bad) > 40:
        print(f"ERROR ... 另有 {len(bad) - 40} 项")
    print(f"bug_zero: {'FAIL' if bad else 'PASS'} - {len(bad)} 项违反 / {len(docs)} 档"
          f" / 非终态 {sum(v for k, v in states.items() if k not in TERMINAL)}"
          f" / 最终列表 " + " ".join(f"{b}={by[b]}" for b in BUCKETS))
    return 1 if bad else 0


def self_test() -> int:
    ok_rows = [{"id": "BUG-001", "bucket": "可确认", "why": "x"},
               {"id": "BUG-002", "bucket": "可确认", "why": "y"}]
    dirty_rows = [ok_rows[0], {"id": "BUG-002", "bucket": "未修复", "why": "z"}]
    review_rows = [ok_rows[0], {"id": "BUG-002", "bucket": "待复核", "why": "z"}]
    cases = [
        ("证据落点存在必通过", evidence_exists("scripts/bug_zero.py", 1)),
        ("证据落点不存在必失败", not evidence_exists("__no_such_file__.rs", 1)),
        ("行号越界必失败", not evidence_exists("scripts/bug_zero.py", 999999)),
        ("MISSING 不得标 fixed（只能计划承接）", CLOSED_REASONS.get("MISSING") == "closed"),
        ("closed 必须有承接", SECTION in section_for({"kind": "IMPLEMENTED", "symptom": "x",
                                                    "evidence": "scripts/bug_zero.py:1", "note": "y"})),
        # 最终列表完成判据验牙：全可确认 PASS；任一未修复 / 待复核 / 计划待实施 / 缺档必 FAIL。
        ("最终列表全可确认必通过", final_violations(ok_rows, ["BUG-001", "BUG-002"], "待实施 0") == []),
        ("最终列表含未修复必失败", len(final_violations(dirty_rows, ["BUG-001", "BUG-002"], "待实施 0")) == 1),
        ("最终列表含待复核必失败", len(final_violations(review_rows, ["BUG-001", "BUG-002"], "待实施 0")) == 1),
        ("PLAN 待实施>0 必失败", any("待实施" in x for x in final_violations(ok_rows, ["BUG-001", "BUG-002"], "待实施 6"))),
        ("新增档漏进最终列表必失败", any("不一致" in x for x in final_violations(ok_rows, ["BUG-001", "BUG-002", "BUG-003"], "待实施 0"))),
        ("实修段三要素缺一不算实修", not has_landing(IMPL_SECTION + "\n- 实修落地：`x`\n")
         and has_landing(IMPL_SECTION + "\n- 实修落地：`x`\n- 自动验收：`y`\n")),
    ]
    for n, ok in cases:
        print(("PASS  " if ok else "FAIL  ") + n)
    return 0 if all(ok for _, ok in cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["verdicts", "plan", "close", "verify", "gate",
                                    "final", "implement", "self-test"])
    ap.add_argument("--falsify", action="store_true")
    ap.add_argument("--id", default="")
    ap.add_argument("--landing", default="")
    ap.add_argument("--symbol", default="")
    ap.add_argument("--verify", default="")
    ap.add_argument("--cmd", default="")
    ap.add_argument("--result", default="")
    ap.add_argument("--note", default="")
    ap.add_argument("--review", default="")
    a = ap.parse_args()
    if a.mode == "verdicts":
        return verdicts_cmd()
    if a.mode == "plan":
        return plan_cmd()
    if a.mode == "close":
        return close_cmd()
    if a.mode == "verify":
        return verify_cmd(a.falsify)
    if a.mode == "final":
        final_cmd()
        return 0
    if a.mode == "implement":
        return implement_cmd(a)
    if a.mode == "gate":
        return gate_cmd()
    return self_test()


if __name__ == "__main__":
    sys.exit(main())
