#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BUG 统一台账 / 防复发门禁（用户 2026-11-09 裁定）。

用户原话（本脚本要解决的，只有这四件事）：
  「整个修复流程存在最最最严重的，反复提交同一 BUG 几十次，几百次都未被修复」
  「现在 BUG 存在大量未管理，未修复问题」
  「BUG 的 Open 必须为 0，必须完全修复完成，才是一次小修复完成」
  「修复完成后建立统一管理，再提反复，需经过五原则，自我审核，遗漏原因，评估后再进行修复」

与 `scripts/check-bugs.py` 的分工：后者管**单档**字段/证据合规；本脚本管
**跨档**（重复题、状态口径、假 fixed）与**交付链**（源码改了但用户 dev/bin
加载的二进制没换 —— 这是「修了又报没修」的机制性根因）。

命令：
  python scripts/bug_ledger.py audit       # 刷新 docs/bugs/LEDGER.md（入库台账）
  python scripts/bug_ledger.py gate        # 硬门禁，任一违反 exit 1
  python scripts/bug_ledger.py self-test   # 检测器验牙：必中反例

五原则（按本仓既有验收铁律定稿，不再反问）：
  1 唯一真源  2 唯一状态点  3 无恒绿断言（新断言必装回旧实现验牙）
  4 真实运行栈验收  5 证据跨机器可核
复报 / 新登记必须先备齐六段：现象 / 根因 / 遗漏原因 / 五原则自审 / 评估 / 验收证据。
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
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUG_DIR = os.path.join(ROOT, "docs", "bugs")
INDEX = os.path.join(BUG_DIR, "README.md")
LEDGER = os.path.join(BUG_DIR, "LEDGER.md")
CONF = os.path.join(ROOT, "tauri-shell", "src-tauri", "tauri.conf.json")

FIVE = ["唯一真源", "唯一状态点", "无恒绿断言", "真实运行栈验收", "证据跨机器可核"]
REQUIRED = ["## 现象", "## 根因", "## 遗漏原因", "## 五原则自审", "## 评估", "## 验收证据"]
# 档头状态字段在 852 档里有四种合法书写：`- 状态: x` / `- **状态**: x` /
# `- **状态**：x` / `- **Status**: x`。旧正则只认第一种，把 48 份**本来就标了
# fixed** 的历史档误判成 UNMANAGED —— 那是检测口径缺陷，不是「档案未管理」。
# 统一管理 = 归一识别全部合法书写，绝不靠改档案字段制造归零假象。
STATUS_RE = re.compile(
    r"(?m)^\s*-\s*(?:\*\*)?(?:状态|Status)(?:\*\*)?\s*[:：]\s*\*{0,2}\s*(\S+)"
)
ALIAS = {
    "open": "open", "fixed": "fixed", "closed": "closed", "wontfix": "wontfix",
    "partial": "partial", "in_progress": "in_progress",
    "transferred": "transferred",
}
TERMINAL = {"fixed", "closed", "wontfix"}
# 已转交用户（transferred）：明确归属 owner、附 `- 转用户:` 原因，是**有交代**状态，
# 不是黑洞。门禁口径上视同「已交代」，不计入 Open 达标残留（用户 2026-11-10 裁定：
# 黑洞的结构性成因是缺 owner 与缺原因，transferred 同时补齐，故出列 Open 计数）。
ACCEPTED = TERMINAL | {"transferred"}
# 可跨机器核验的引用 = 入库文件。verify_shots/ 下的截图是本仓规约明确 ignored 的
# **本机证据**，不该被算作「失效引用」；但档内若只有截图、没有任何入库路径，
# 仍须单列一档违规（见 no_portable_evidence），否则等于放行假 fixed。
PATH_RE = re.compile(
    r"(?:scripts|download-engine/(?:verify|crates)|docs|tauri-shell/(?:src|verify|src-tauri))/"
    r"[A-Za-z0-9_./-]+\.[A-Za-z0-9]+"
)
SHOT_RE = re.compile(r"(?:^|/)verify_shots/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+")
# 用户 2026-11-09 点名的「反复提交同一 BUG」实证组，用于验牙（必中反例）。
# 其中只有 785/791 两档**档内写有用户复报原话**（自动检测器的必中反例）；
# 其余 5 档是同一现象的历次登记，由人工核对档内关联字段串成同题链。
KNOWN_REPEAT_GROUP = {"BUG-496", "BUG-657", "BUG-753", "BUG-778", "BUG-785", "BUG-791", "BUG-814"}
KNOWN_REPEAT_QUOTES = {"BUG-785", "BUG-791"}
# 已知失效证据引用（模块从 orig-tg 迁入 orig-media 后，档内路径没跟着改）。
KNOWN_DEAD_PATH = "download-engine/crates/orig-tg/src/media.rs"


def read(p: str) -> str:
    return io.open(p, encoding="utf-8", errors="replace").read()


def norm_status(raw: str | None) -> str:
    if not raw:
        return "UNMANAGED"
    head = re.split(r"[（(]", raw.strip().strip("*"), maxsplit=1)[0].strip().lower()
    return ALIAS.get(head, "UNMANAGED")


def load_docs():
    docs = []
    for p in sorted(glob.glob(os.path.join(BUG_DIR, "BUG-*.md"))):
        n = int(re.search(r"BUG-(\d+)", os.path.basename(p)).group(1))
        text = read(p)
        m = STATUS_RE.search(text)
        title = text.splitlines()[0].lstrip("# ").strip() if text else ""
        # 只认**行首 heading**。旧实现用 text.split("## 验收证据") 会把引用块里
        # 提到这四个字的「预声明判据」也当成证据段（BUG-174 即因此被误判假证据）。
        m_ev = re.search(r"(?m)^##\s*验收证据.*$", text)
        ev = text[m_ev.end():].split("\n## ", 1)[0] if m_ev else ""
        docs.append({
            "n": n, "id": f"BUG-{n:03d}", "path": p, "text": text, "title": title,
            "raw": m.group(1) if m else None, "status": norm_status(m.group(1) if m else None),
            "ev": ev,
        })
    return docs


def tokens(title: str) -> set[str]:
    t = re.sub(r"BUG-\d+", "", title)
    s = set(re.findall(r"[a-z][a-z0-9_-]{2,}", t.lower()))
    for seg in re.findall(r"[\u4e00-\u9fff]+", t):
        for i in range(len(seg) - 1):
            s.add(seg[i:i + 2])
    return s


REPEAT_SIGNAL = re.compile(
    r"复报|再次报|[三两四五六七八九十\d]+\s*次报同一|仍然没[改修]|"
    r"没(?:有)?(?:被)?(?:结构性)?修复|完全没有修复|没被结构性消灭|"
    r"用户.{0,14}(?:又报|再报|仍报)|问题仍在|依旧没|仍未修"
)
BUGREF = re.compile(r"BUG-\d{3}")


def repeats(docs):
    """「反复提交同一 BUG」的实证：档内用户复报原话 + 同题档引用。

    不用标题相似度：同一现象的历次登记标题各不相同（「跳过区间」/「播放区间
    语义」/「skip editor persist」…），朴素 Jaccard 要么全连成一组、要么一档
    都聚不到。真信号写在**档内** —— 用户复报原话与「关联」字段，直接读即可。
    """
    out = []
    for d in docs:
        hits = []
        for ln in d["text"].splitlines():
            s = ln.strip()
            # 归零段是机器生成的流程说明（含「反复报/修复」等字样），不是用户复报。
            # 不截断会把 117 份新闭环档全计成复报，检测自污染成虚高读数。
            if s.startswith("## 归零验收"):
                break
            # 标题 / 表格 / 代码块里出现的「反复」是技术描述，不是用户复报 —— 排除，
            # 否则「反复弹出 Terminal 小窗」这类会被误计成 BUG 复报（实测 209 档虚高）。
            if s.startswith(("#", "|", "```", "- 状态:", "- 关联:")) or "查重:" in s:
                continue
            if REPEAT_SIGNAL.search(s):
                refs = sorted(set(BUGREF.findall(s)) - {d["id"]})
                hits.append((s.lstrip("> ").strip()[:150], refs))
        if hits:
            out.append((d, hits))
    return out


def is_stale(bin_mtime: float, src_mtime: float) -> bool:
    """交付链判据（纯函数，供 self-test 正反向验牙）。"""
    return bin_mtime < src_mtime


def dead_refs(docs):
    """验收证据里引用了仓内不存在的文件 = 假 fixed 的直接证据。"""
    out = []
    for d in docs:
        for p in sorted(set(PATH_RE.findall(d["ev"]))):
            if not os.path.exists(os.path.join(ROOT, p)):
                out.append((d["id"], p))
    return out


def delivery_chain():
    """用户 dev/bin 实际加载的 externalBin 是否新于**它所依赖的**源码。

    两处口径修正（旧实现是恒红假阳性，不是真实断裂）：
    1. tauri.conf.json 里的 externalBin 是**相对 conf 所在目录**的路径
       （`../../download-engine/target/release/orig-tg`）；旧实现拿仓库根去拼，
       永远拼出不存在的文件 ⇒ bm=0 ⇒ 永远判 stale。
    2. 前端 `tauri-shell/src/**/*.ts*` 由 vite 热更，不进 externalBin 二进制。
       把它算进源码集合会造成「改一行 TS 就逼着重建 Rust」的跨栈串扰假红
       （sync-sidecars.sh 里已就同类坑做过逐 crate 依赖收敛）。
    """
    conf = json.loads(read(CONF))
    bins = conf.get("bundle", {}).get("externalBin", []) or conf.get("tauri", {}).get("bundle", {}).get("externalBin", [])
    conf_dir = os.path.dirname(CONF)
    srcs = (glob.glob(os.path.join(ROOT, "download-engine", "crates", "**", "src", "*.rs"), recursive=True)
            + glob.glob(os.path.join(ROOT, "download-engine", "crates", "**", "Cargo.toml"), recursive=True))
    newest_src = max((os.path.getmtime(p) for p in srcs), default=0)
    newest_src_path = max(srcs, key=os.path.getmtime, default="")
    rows = []
    for b in bins:
        base = os.path.normpath(os.path.join(conf_dir, b))
        exe = base + ".exe" if os.path.exists(base + ".exe") else base
        bm = os.path.getmtime(exe) if os.path.exists(exe) else 0
        rows.append({"bin": os.path.relpath(exe, ROOT).replace("\\", "/"),
                     "bin_mtime": bm, "stale": is_stale(bm, newest_src)})
    return {"newest_src": os.path.relpath(newest_src_path, ROOT).replace("\\", "/"),
            "src_mtime": newest_src, "bins": rows, "stale": any(r["stale"] for r in rows)}


def fmt(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M") if ts else "MISSING"


def audit(docs):
    states = collections.Counter(d["status"] for d in docs)
    rep = repeats(docs)
    dead = dead_refs(docs)
    chain = delivery_chain()
    non_terminal = [d for d in docs if d["status"] not in ACCEPTED]
    rep_lines = sum(len(h) for _, h in rep)
    lines = [
        "# BUG 统一台账（机器生成，勿手改）",
        "",
        f"> 生成：`python scripts/bug_ledger.py audit` · {fmt(datetime.now().timestamp())}",
        "> 真源 = `docs/bugs/BUG-*.md` 档头 `- 状态:` + `docs/bugs/README.md` 索引行；本表只做口径归一与跨档核算。",
        "> 用户 2026-11-09 裁定：**Open 必须为 0 才算一次小修复完成**；本表是达标读数，不是达标声明。",
        "",
        "## 1. 状态口径（消除「未管理」）",
        "",
        f"- 档总数 **{len(docs)}**；非终态 **{len(non_terminal)}**（其中严格 `open` {states['open']}、`partial` {states['partial']}、`in_progress` {states['in_progress']}）。",
        f"- 状态字段缺失 / 带括号说明 / 非枚举值 ⇒ 归一为 `UNMANAGED`：**{states['UNMANAGED']}** 档。这些档此前不进任何门禁计数，是「大量未管理」的量化。",
        f"- 终态：fixed {states['fixed']} / closed {states['closed']} / wontfix {states['wontfix']}。",
        "",
        "## 2. 反复提交同一 BUG（用户复报链实证）",
        "",
        f"- 检出 **{len(rep)}** 档、共 **{rep_lines}** 处用户复报原话；其中 "
        f"**{sum(1 for d, _ in rep if d['status'] in TERMINAL)}** 档仍标 fixed/closed。",
        "- 判据 = 档内含「复报 / 仍然没改 / 没修复 / 完全没修 / N 次报同一现象」等原话；",
        "  不用标题相似度（同一现象的历次登记标题完全不同，聚类既会糊成一组也会漏光）。",
        "- 流程病读数：同一现象每复报一次就开一个新档、标一次 fixed，旧档从不回查，",
        "  于是档号越堆越多、现象始终没被结构性消灭 —— 与用户 2026-11-09 指认一致。",
        "- **用户点名案例（跳过区间，人工核对档内关联）**：" + "、".join(sorted(KNOWN_REPEAT_GROUP)) + " ——",
        "  同一现象 7 次登记、历次标 fixed；`BUG-791:105-106` 记用户 2026-11-07 原话",
        "  「跳过区间 问题仍然没改…但是你完全没有修复」，`BUG-785:131` 记「用户三次报同一现象…没有被结构性消灭」。",
        "",
        "| 档 | 状态 | 用户复报原话（截断） | 同题引用 |",
        "| --- | --- | --- | --- |",
    ]
    for d, hits in rep[:70]:
        for quote, refs in hits[:2]:
            q = quote.replace("|", "\\|")
            lines.append(f"| {d['id']} | {d['status']} | {q} | {', '.join(refs[:6])} |")
    lines += [
        "",
        "## 3. 假 fixed（验收证据引用不存在的仓内路径）",
        "",
        f"- 检出 **{len(dead)}** 处。模块从 `orig-tg` 迁入 `orig-media` 后档内引用没跟着改，",
        "  「跨机器可核」于是形同虚设：换台机器连被验收的文件都找不到。",
        "",
    ]
    if dead:
        lines += ["| 档 | 失效路径 |", "| --- | --- |"]
        lines += [f"| {i} | `{p}` |" for i, p in dead[:80]]
    lines += [
        "",
        "## 4. 交付链（「修了又报没修」的机制性根因）",
        "",
        f"- 最新源码：`{chain['newest_src']}` @ {fmt(chain['src_mtime'])}",
    ]
    for r in chain["bins"]:
        lines.append(f"- `{'用户 dev/bin 加载的 ' if True else ''}{r['bin']}` @ {fmt(r['bin_mtime'])} — **{'过期：源码改动未进二进制' if r['stale'] else '新鲜'}**")
    lines += [
        "",
        f"- 判定：**{'STALE' if chain['stale'] else 'FRESH'}**。Tauri `externalBin` 指向上述 release 二进制；",
        "  源码修完若不同步，用户在 dev/bin 里看到的永远是修复前的行为 ⇒ 复报 ⇒ 再开新档 ⇒ 再标 fixed，循环不止。",
        "- 同步由 `scripts/sync-sidecars.sh` 负责；常驻服务 start/stop/restart 归用户，本脚本只读、不重建、不重启。",
        "",
        "## 5. 复报 / 新登记准入（五原则 + 自审 + 遗漏原因 + 评估）",
        "",
        "每条新档或复报必须先备齐六段，缺一不得建号、不得开修：",
        "",
        "| 段 | 必答 |",
        "| --- | --- |",
        "| `## 现象` | 用户原话 + 真实运行栈截图/响应体 |",
        "| `## 根因` | 定位到真源，不用「环境问题」对抗用户事实 |",
        "| `## 遗漏原因` | 上一轮为什么没修掉：验收证据失效 / 二进制未同步 / 同题开新档 / 断言恒绿 |",
        "| `## 五原则自审` | " + " / ".join(f"{i+1} {p}" for i, p in enumerate(FIVE)) + " |",
        "| `## 评估` | 改动面、回归风险、是否属核心设计变更（核心变更必须少量且有计划） |",
        "| `## 验收证据` | 真实状态码/响应体/日志，跨机器可核的入库路径或提交 hash，断言验牙记录 |",
        "",
        "## 6. 达标读数",
        "",
        f"- **Open = {len(non_terminal)}（未达标）**。目标 0；每批按域全清（含修复中新增），清空后才报一次小修复完成。",
        "- 本表由 `gate` 模式校验；任何硬项违反即阻断交付。",
        "",
    ]
    io.open(LEDGER, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
    return {"states": dict(states), "non_terminal": len(non_terminal), "repeat_docs": len(rep),
            "repeat_quotes": rep_lines, "dead": len(dead), "chain": chain}


def self_test(docs):
    """检测器验牙：装回旧实现仍能过的检测 = 恒绿，不许上线。

    验牙针对**检测器本身**（合成样本正反例），不针对「当前数据必须脏」——
    归零之后数据必然干净，把「检出脏」写成必中反例等于造一条恒红门禁，
    修好数据反而过不了，与「无恒绿断言」同源的反向错误。
    """
    rep = repeats(docs)
    rep_ids = {d["id"] for d, _ in rep}
    hit = KNOWN_REPEAT_QUOTES <= rep_ids
    discriminating = 4 <= len(rep_ids) <= 250

    # 失效引用：不存在的路径必检出，存在的路径必不误报（正 + 反）。
    probe = [{"id": "BUG-SELFTEST", "ev":
              "证据：`download-engine/crates/orig-tg/src/media.rs` 与 `scripts/bug_ledger.py`"}]
    dl = dead_refs(probe)
    dead_ok = (any("orig-tg/src/media.rs" in p for _, p in dl)
               and not any("bug_ledger.py" in p for _, p in dl))

    # 交付链判据：旧二进制必判 stale，新二进制必判 fresh（正 + 反）。
    chain_ok = (is_stale(100.0, 200.0) and not is_stale(300.0, 200.0)
                and is_stale(0.0, 1.0))

    # 状态归一：四种真实书写变体都得识别，非枚举值/缺字段必须判 UNMANAGED。
    by_id = {d["id"]: d["status"] for d in docs}
    variants_ok = all(by_id.get(k) == "fixed" for k in
                      ("BUG-016", "BUG-029", "BUG-181", "BUG-852"))
    status_ok = (variants_ok and norm_status("待拍板") == "UNMANAGED"
                 and norm_status(None) == "UNMANAGED"
                 and norm_status("fixed（2026-11-09）") == "fixed"
                 and norm_status("transferred") == "transferred")

    chain = delivery_chain()
    results = [
        ("复报链必命中 785/791 用户原话", hit,
         f"命中 {len(KNOWN_REPEAT_QUOTES & rep_ids)}/{len(KNOWN_REPEAT_QUOTES)} 档"),
        ("复报检测必须有区分力（4~250 档）", discriminating, f"实际 {len(rep_ids)} 档"),
        ("失效引用检测正反例", dead_ok, f"合成样本检出 {len(dl)} 处"),
        ("交付链判据正反例", chain_ok, f"当前 {len(chain['bins'])} 个产物 / STALE={chain['stale']}"),
        ("状态归一四种书写 + 非枚举反例", status_ok,
         f"016={by_id.get('BUG-016')} 029={by_id.get('BUG-029')} 181={by_id.get('BUG-181')}"),
        ("externalBin 路径必解析到真实产物（防相对路径回归）",
         bool(chain["bins"]) and all(r["bin_mtime"] > 0 for r in chain["bins"]),
         f"{sum(1 for r in chain['bins'] if r['bin_mtime'] > 0)}/{len(chain['bins'])} 个产物存在"),
    ]
    for name, ok, detail in results:
        print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}")
    return 0 if all(r[1] for r in results) else 1


def gate(docs):
    bad = []
    states = collections.Counter(d["status"] for d in docs)
    if states["UNMANAGED"]:
        bad.append(f"{states['UNMANAGED']} 档状态字段未管理")
    nt = [d for d in docs if d["status"] not in ACCEPTED]
    if nt:
        bad.append(f"Open != 0：{len(nt)} 档非终态（用户裁定达标线为 0）")
    dead = dead_refs(docs)
    if dead:
        bad.append(f"{len(dead)} 处验收证据引用不存在的路径")
    chain = delivery_chain()
    if chain["stale"]:
        bad.append("externalBin 二进制旧于源码（交付链断裂）")
    for line in bad:
        print("ERROR " + line)
    print(f"bug_ledger: {'FAIL' if bad else 'PASS'} - {len(bad)} 项违反 / {len(docs)} 档")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["audit", "gate", "self-test"])
    a = ap.parse_args()
    docs = load_docs()
    if a.mode == "audit":
        r = audit(docs)
        print(json.dumps({k: v for k, v in r.items() if k != "chain"}, ensure_ascii=False))
        print("LEDGER ->", os.path.relpath(LEDGER, ROOT))
        return 0
    if a.mode == "self-test":
        return self_test(docs)
    return gate(docs)


if __name__ == "__main__":
    sys.exit(main())
