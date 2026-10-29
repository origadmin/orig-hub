#!/usr/bin/env python3
"""BUG-571 验收：组数据必须逐条落地（组内每条视频都拿到组内 caption 首行）。

对**真实运行栈**的证据做两类检查（都不是「看着像对」的目视验收）：

  - HTTP 层：`GET /api/media/series/:id` 的分集标题（这是界面真正读的字段）；
  - DB 层：同一组的 `media_message.caption` 首行 —— 标题的来源事实，
    用「宽松比较」（只留字母数字）判定两者同源。

    P1 同一相册组（group_id）内，标题互不相同/被压成短派生值的条数 = 0
    P2 每个组：所有成员标题的宽松形态 == 组内 caption 首行的宽松形态
    P3 无「有组 caption 却空标题」的成员（空 = 仍未拿回组数据）
    P4 迁移标记键落库（一次性语义，保证用户此后的改名不会被再覆盖）
    P5 病灶复 anatomy：抽查最近两部剧的全部条目标题非空

用法：对运行中的 daemon/orig-tg 执行 `python verify_bug571_group_titles.py`
"""
import json
import os
import re
import sqlite3
import sys
import urllib.request

DB = os.path.join(os.environ.get("APPDATA", ""), "com.origadmin.orighub", "tg", "store.db")
BASE = "http://127.0.0.1:19787"

CHECKS = []


def ok(name, cond, detail=""):
    CHECKS.append((name, bool(cond), detail))
    print(("PASS  " if cond else "FAIL  ") + name + (f"  [{detail}]" if detail else ""))


def loose(s):
    """内容骨架比较：只留字母数字（含 CJK）+ 折叠空白 + 小写。"""
    out = []
    for ch in s or "":
        if ch.isalnum():
            out.append(ch.lower())
        elif ch.isspace():
            out.append(" ")
    return " ".join("".join(out).split())


def api(path):
    with urllib.request.urlopen(BASE + path, timeout=10) as r:
        return json.loads(r.read().decode() or "{}")


def main():
    if not os.path.exists(DB):
        print(f"SKIP  store.db not found: {DB}")
        return 2
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row

    # 组内 caption 首行（同一组取消息号最小的非空 caption）
    groups = {}
    for r in con.execute(
        "SELECT channel_id, group_id, caption FROM media_message "
        "WHERE group_id IS NOT NULL AND COALESCE(TRIM(caption), '') <> '' "
        "ORDER BY message_id"
    ):
        chat, gid, cap = int(r["channel_id"]), int(r["group_id"]), r["caption"]
        groups.setdefault((chat, gid), cap.splitlines()[0].strip())

    members = [
        dict(r)
        for r in con.execute(
            "SELECT i.id, i.title, i.ref, m.channel_id, m.group_id, m.caption "
            "FROM media_item i JOIN media_message m "
            "  ON (CAST(m.channel_id AS TEXT) || ':' || CAST(m.message_id AS TEXT)) = i.ref "
            "WHERE i.source = 'tg' AND m.group_id IS NOT NULL"
        )
    ]

    # P3：有组 caption 的成员不该再有空标题
    empty = [m for m in members if not (m["title"] or "").strip()]
    ok("P3 有组数据的条目标题已全部回填（空标题 = 0）", not empty,
       f"empty={len(empty)} members={len(members)}")

    # P1/P2：按组算「同组是否同源」
    by_group = {}
    for m in members:
        key = (int(m["channel_id"]), int(m["group_id"]))
        by_group.setdefault(key, []).append(m)

    collapsed = []      # 组内有成员的标题被压成更短的派生值
    mismatched = []     # 组内成员的标题与组 caption 首行不同源
    compared = 0
    for key, ms in by_group.items():
        first = groups.get(key)
        if not first:
            continue
        want = loose(first)
        for m in ms:
            cur = (m["title"] or "").strip()
            if not cur:
                continue
            compared += 1
            if loose(cur) != want:
                mismatched.append((m["ref"], cur, first))
                # 派生品判据：宽松形态是组首行的**真前缀**（筛选词/被剥剩的剧名额）
                if want.startswith(loose(cur)):
                    collapsed.append((m["ref"], cur, first))
    ok("P1 同组内不再有被压成短派生值（筛选词/剧名额）的标题",
       not collapsed, f"collapsed={len(collapsed)} e.g. {collapsed[:2]}")
    ok("P2 同组内成员标题与组 caption 首行同源",
       not mismatched, f"mismatch={len(mismatched)}/{compared} e.g. {mismatched[:2]}")

    # P5：HTTP 层 —— 最近两部剧的全部分集标题必须非空
    series = [dict(r) for r in con.execute(
        "SELECT id, title FROM media_series ORDER BY id DESC LIMIT 2")]
    bad = []
    for s in series:
        try:
            d = api(f"/api/media/series/{s['id']}")
        except Exception as e:  # 服务未起 ⇒ 直接判失败，不接受跳过
            ok(f"P5 剧集 {s['id']} 分集标题非空", False, f"http error {e}")
            continue
        eps = d.get("episodes") or []
        empt = [e.get("episodeNo") for e in eps if not (e.get("title") or "").strip()]
        ok(f"P5 剧集 {s['id']}《{s['title'][:16]}》{len(eps)} 集标题非空",
           bool(eps) and not empt, f"empty={empt}")
        if len({(e.get("title") or "").strip() for e in eps}) > 1 and len(eps) > 1:
            bad.append(s["id"])
    ok("P5b 同组多集标题一致（数据重复但不得丢失）", not bad, f"mixed={bad}")

    # P4：一次性迁移标记
    row = con.execute(
        "SELECT 1 FROM app_setting WHERE key = 'mig.group_title_restore_v1'").fetchone()
    ok("P4 一次性迁移标记键已落库（此后用户改名不被再覆盖）", row is not None)

    total = len(CHECKS)
    passed = sum(1 for _, c, _ in CHECKS if c)
    print(f"\n{passed}/{total} checks passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
