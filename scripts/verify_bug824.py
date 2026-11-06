#!/usr/bin/env python3
"""BUG-824 收口判据（全量 open 缺陷统合台账，git-bug ff5976e）。

2026-11-06 范围正名：本档原称「媒体库 统合清理 · 媒体库域唯一入口」，但 76 行
清单按 G1–G7 覆盖全部主题，名实互斥。现正名为「全量 open 缺陷统合台账 ·
唯一索引入口」，落地判据仍归各域统合档；判据口径（76 行 / 链接 / 状态）不变。

为什么需要这份脚本：本档是「合并 76 项 open 缺陷」的 epic，它的交付物不是
某个功能，而是**全量清单 + 状态对账 + 唯一索引入口 + 关闭留痕**。以前每次回执都写
「不代关、不批量 close」，于是关闭条件从来没有被机器判定过 —— 只能靠人拍板。
本脚本把「epic 是否具备关闭条件」和「关闭动作是否真的落地」做成可复跑、
带反向证伪的判据，避免「口头说关了」或「关了但仓内档没同步」两种假绿。

用法：
    python scripts/verify_bug824.py --phase pre     # 只判既有事实（清单 / 实体 / 运行栈）
    python scripts/verify_bug824.py --phase post    # 追加判收口动作（md / 索引 / git-bug）
    python scripts/verify_bug824.py --self-test     # 反向变异，每个变异必须被对应判据抓住

端口一律从 dev_services.DEFAULT_PORT 与 `/api/config` 的 plugins[].port 解析，
脚本内不写死任何端口；webui 地址由 GITBUG_GRAPHQL 环境变量给出。
证据落 verify_shots/bug824_closure.json（该目录被 .gitignore 忽略，不入库）。
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUG_MD = ROOT / "docs" / "bugs" / "BUG-824.md"
INDEX = ROOT / "docs" / "bugs" / "README.md"
EVIDENCE = ROOT / "verify_shots" / "bug824_closure.json"
ENTITY = "ff5976e"
EXPECTED_ROWS = 76
ROW_RE = re.compile(
    r"^\|\s*\[BUG-(\d{3})\]\(/_/issues/([0-9a-f]+)\)\s*\|([^|]*)\|([^|]*)\|([^|]*)\|",
    re.M,
)
ALL_BUGS = """query($after:String){repository{allBugs(first:100,after:$after){
  pageInfo{hasNextPage endCursor} nodes{humanId title status labels{name}}
}}}"""
READ_ONE = """query($id:String!){repository{bug(prefix:$id){
  humanId title status labels{name} comments{nodes{message}}
}}}"""


def resolve_urls() -> tuple[str, str]:
    """daemon 端口取 dev_services 常量；TG 端口取 /api/config 的 plugins[].port。"""
    src = (ROOT / "scripts" / "dev_services.py").read_text(encoding="utf-8")
    m = re.search(r"^DEFAULT_PORT\s*=\s*(\d+)\s*$", src, re.M)
    if not m:
        raise SystemExit("FAIL: cannot resolve daemon port from scripts/dev_services.py")
    daemon = os.environ.get("ORIG_DAEMON_URL", "http://127.0.0.1:" + m.group(1))
    cfg = http_json(daemon + "/api/config")
    port = next(
        (p.get("port") for p in cfg.get("plugins", [])
         if isinstance(p, dict) and p.get("id") == "tg" and p.get("port")),
        None,
    )
    if not port:
        raise SystemExit("FAIL: /api/config has no tg plugin port")
    return daemon, os.environ.get("ORIG_TG_URL", "http://127.0.0.1:" + str(port))


def http_json(url: str, timeout: int = 8) -> dict:
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.load(r)


def http_code(url: str, timeout: int = 8) -> int:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return 0


def gql(url: str, query: str, variables: dict) -> dict:
    body = json.dumps({"query": query, "variables": variables}).encode()
    req = urllib.request.Request(url, data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=25) as r:
        data = json.load(r)
    if data.get("errors"):
        raise RuntimeError(data["errors"][:1])
    return data["data"]


def fetch_entities(url: str) -> tuple[list[dict], dict]:
    rows: list[dict] = []
    after = None
    for _ in range(15):
        d = gql(url, ALL_BUGS, {"after": after})["repository"]["allBugs"]
        rows += d["nodes"]
        if not d["pageInfo"]["hasNextPage"]:
            break
        after = d["pageInfo"]["endCursor"]
    by_num: dict[int, dict] = {}
    for r in rows:
        m = re.search(r"\bBUG[- ]?(\d{3})\b", r["title"])
        if m:
            by_num.setdefault(int(m.group(1)), r)
    one = gql(url, READ_ONE, {"id": ENTITY})["repository"]["bug"]
    return rows, {"by_num": by_num, "one": one, "total": len(rows)}


def collect(phase: str) -> dict:
    md = BUG_MD.read_text(encoding="utf-8")
    index = INDEX.read_text(encoding="utf-8")
    rows = [(int(n), hid, tag.strip(), plan.strip(), desc.strip())
            for n, hid, tag, plan, desc in ROW_RE.findall(md)]
    daemon, tg = resolve_urls()
    facts = {
        "rows": rows,
        "md": md,
        "index": index,
        "http": {
            "status": http_json(daemon + "/api/media/library/status"),
            "daemon_series": http_code(daemon + "/api/media/series"),
            "tg_media_series": http_code(tg + "/api/media/series"),
        },
        "endpoints": {"daemon": daemon, "tg": tg},
        "phase": phase,
    }
    url = os.environ.get("GITBUG_GRAPHQL")
    if not url:
        raise SystemExit("FAIL: GITBUG_GRAPHQL is required (webui address)")
    _, meta = fetch_entities(url)
    facts["gitbug"] = meta
    return facts


def judge(f: dict) -> tuple[list[dict], list[str]]:
    """纯判据：返回 (checks, failed_rules)。同一函数供实跑与反向变异复用。"""
    checks: list[dict] = []
    failed: list[str] = []
    phase = f["phase"]

    def ck(rule: str, ok: bool, detail: str = "") -> None:
        checks.append({"rule": rule, "ok": bool(ok), "detail": detail})
        if not ok:
            failed.append(rule)

    rows = f["rows"]
    entities = f["gitbug"]["by_num"]
    ck("A1", len(rows) == EXPECTED_ROWS, f"rows={len(rows)}")
    ck("A2", len({r[0] for r in rows}) == len(rows), "duplicate BUG numbers")
    ck("A3", all(re.fullmatch(r"[0-9a-f]{7}", r[1]) and r[3] and r[4] for r in rows),
       "link / plan / content missing")
    ck("A4", all(n in entities for n, *_ in rows),
       f"missing_entities={[n for n, *_ in rows if n not in entities][:6]}")
    ck("A5", all(entities.get(n, {}).get("humanId") == hid for n, hid, *_ in rows),
       "table link drifts from live entity id")
    st = f["http"]["status"]
    ck("A6", bool(st.get("serving")) and bool(st.get("migrated"))
       and bool(st.get("schemaComplete")) and not st.get("missingTables"),
       f"serving={st.get('serving')} migrated={st.get('migrated')}")
    ck("A7", f["http"]["daemon_series"] == 200,
       f"code={f['http']['daemon_series']}")
    ck("A8", f["http"]["tg_media_series"] == 404,
       f"code={f['http']['tg_media_series']} (must be 404: routes owned by daemon)")

    if phase == "post":
        md, index = f["md"], f["index"]
        one = f["gitbug"]["one"]
        labels = {x["name"] for x in one.get("labels", [])}
        comments = "\n".join(c["message"] for c in one.get("comments", {}).get("nodes", []))
        ck("B1", bool(re.search(r"^-\s*状态:\s*closed\s*$", md, re.M)), "md status")
        ck("B2", bool(re.search(r"^-\s*用户确认:\s*\d{4}-\d{2}-\d{2}\s*$", md, re.M)),
           "user sign-off date")
        ev = re.search(r"^##\s*验收证据\s*$(.*?)(?=^##\s|\Z)", md, re.M | re.S)
        ck("B3", bool(ev) and "scripts/verify_bug824.py" in ev.group(1)
           and "ff5976e" in ev.group(1), "cross-machine evidence")
        ck("B4", "## 收口对账" in md, "final reconciliation section")
        ck("B5", bool(re.search(r"^\|\s*BUG-824\s*\|.*\|\s*closed\s*\|\s*engine\s*\|",
                                index, re.M)), "index row status")
        ck("B6", one.get("status") == "CLOSED", f"entity status={one.get('status')}")
        ck("B7", "stage:关闭" in labels, f"labels={sorted(labels)}")
        ck("B8", "收口" in comments and "verify_bug824.py" in comments,
           "self-contained closure comment")
    return checks, failed


def self_test() -> int:
    """反向变异：先合成一个全绿的正例，再逐个装回旧实现，判据必须报红。"""
    base = collect("post")
    # 合成「已正确收口」的正例：不能拿当前（尚未收口的）事实当基线，
    # 否则 B* 判据本来就红，变异「被抓住」是恒真的假牙。
    green = copy.deepcopy(base)
    green["md"] = re.sub(r"^-\s*状态:\s*open\s*$", "- 状态: closed",
                         green["md"], flags=re.M)
    green["md"] = green["md"].replace("- 排期: 2026-12-15",
                                      "- 排期: 2026-12-15\n- 用户确认: 2026-11-06", 1)
    green["md"] += ("\n## 收口对账\n\n合成正例。\n\n## 验收证据\n\n"
                    "- `scripts/verify_bug824.py` · git-bug `ff5976e`。\n")
    green["index"] = re.sub(r"^(\|\s*BUG-824\s*\|.*\|\s*)open(\s*\|\s*engine\s*\|)",
                            r"\1closed\2", green["index"], flags=re.M)
    green["gitbug"]["one"]["status"] = "CLOSED"
    green["gitbug"]["one"]["labels"] = [{"name": "stage:关闭"}]
    green["gitbug"]["one"]["comments"]["nodes"].append(
        {"message": "收口证据 scripts/verify_bug824.py"})
    base = green
    cases = [
        ("A1", lambda f: f["rows"].pop()),
        ("A2", lambda f: f["rows"].append(f["rows"][0])),
        ("A3", lambda f: f["rows"].__setitem__(0, (51, "BAD", "`OPEN`", "", ""))),
        ("A5", lambda f: f["rows"].__setitem__(0, (51, "deadbeef", *f["rows"][0][2:]))),
        ("A6", lambda f: f["http"]["status"].update(serving=False)),
        ("A7", lambda f: f["http"].update(daemon_series=503)),
        ("A8", lambda f: f["http"].update(tg_media_series=200)),
        ("B1", lambda f: f.update(md=re.sub(r"^-\s*状态:\s*closed\s*$",
                                            "- 状态: open", f["md"], flags=re.M))),
        ("B2", lambda f: f.update(md=re.sub(r"^-\s*用户确认:.*$",
                                            "- 用户确认: pending", f["md"], flags=re.M))),
        ("B3", lambda f: f.update(md=re.sub(r"^##\s*验收证据\s*$(.*?)(?=^##\s|\Z)",
                                            "## 验收证据\n\n（删掉跨机器引用）\n\n",
                                            f["md"], flags=re.M | re.S))),
        ("B4", lambda f: f.update(md=f["md"].replace("## 收口对账", "## 其它"))),
        ("B5", lambda f: f.update(index=re.sub(
            r"^(\|\s*BUG-824\s*\|.*\|\s*)closed(\s*\|\s*engine\s*\|)",
            r"\1open\2", f["index"], flags=re.M))),
        ("B6", lambda f: f["gitbug"]["one"].update(status="OPEN")),
        ("B7", lambda f: f["gitbug"]["one"].update(labels=[])),
        ("B8", lambda f: f["gitbug"]["one"].update(comments={"nodes": []})),
    ]
    good = 0
    for expect, mutate in cases:
        f = copy.deepcopy(base)
        mutate(f)
        _, failed = judge(f)
        caught = expect in failed
        print(("  OK   " if caught else "  FAIL ") + expect
              + (" mutation caught" if caught else " MUTATION NOT CAUGHT"))
        good += int(caught)
    # 正例必须零报错（合成的全绿事实）
    _, failed = judge(copy.deepcopy(base))
    positive = not failed
    print(("  OK   " if positive else "  FAIL ") + "positive case has zero pre-phase failures")
    good += int(positive)
    print(f"SELF-TEST {good}/{len(cases) + 1}")
    return 0 if good == len(cases) + 1 else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--phase", choices=["pre", "post"], default="pre")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    facts = collect(a.phase)
    checks, failed = judge(facts)
    for c in checks:
        print(("  PASS " if c["ok"] else "  FAIL ") + c["rule"] + " " + c["detail"])
    EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE.write_text(json.dumps({
        "at": dt.datetime.now().isoformat(timespec="seconds"),
        "phase": a.phase,
        "entity": ENTITY,
        "endpoints": facts["endpoints"],
        "rows": len(facts["rows"]),
        "entity_total": facts["gitbug"]["total"],
        "status_counts": {
            s: sum(1 for n, *_ in facts["rows"]
                   if facts["gitbug"]["by_num"].get(n, {}).get("status") == s)
            for s in ("OPEN", "CLOSED")
        },
        # 清单 76 行含本档自身；单独给出「子缺陷」口径，避免把父档关闭
        # 误读成「76 项都修完了」。
        "child_status_counts": {
            s: sum(1 for n, *_ in facts["rows"]
                   if n != 824
                   and facts["gitbug"]["by_num"].get(n, {}).get("status") == s)
            for s in ("OPEN", "CLOSED")
        },
        "http": {
            "serving": facts["http"]["status"].get("serving"),
            "migrated": facts["http"]["status"].get("migrated"),
            "total_rows": facts["http"]["status"].get("totalRows"),
            "daemon_series": facts["http"]["daemon_series"],
            "tg_media_series": facts["http"]["tg_media_series"],
        },
        "checks": checks,
        "failed": failed,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"{'PASS' if not failed else 'FAIL'} {len(checks) - len(failed)}/{len(checks)}"
          + (f" failed={failed}" if failed else ""))
    print(f"EVIDENCE {EVIDENCE.relative_to(ROOT).as_posix()}")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
