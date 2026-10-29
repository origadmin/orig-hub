#!/usr/bin/env python3
"""BUG-571 验收：组数据必须逐条落地（组内每条视频都拿到组内 caption 首行）。

对**真实运行栈**的证据做检查（都不是「看着像对」的目视验收）：

  - HTTP 层：`GET /api/media/series/:id` 的分集标题（这是界面真正读的字段）；
  - DB 层：`media_message.caption` —— 标题的来源事实。

v2 口径（与引擎迁移 `mig.group_title_restore_v2` 对齐）：

    P1 同组内「无自身 caption」的成员标题必须宽松同形（按组收敛，防再崩解）
    P2 有来源（own caption 非空 或 组内有 caption）的成员标题不得为空
    P3 成员标题必须派生自其来源 caption（宽松词袋 ⊆ 来源词袋，容 clean_title 剥离）
    P4 v2/v3 一次性迁移标记键落库（此后用户改名不被再覆盖）
    P5 病灶复 anatomy：抽查最近两部剧的全部条目标题非空
    P5b 同一剧集内共享同组的多集标题宽松同形（数据重复但不得丢失）
    P6 有来源成员标题已净化：字符全部落在 clean_title 白名单内
       （无 emoji / 装饰符；v3 精确收敛的 Python 侧镜像）

    注：不同组（不同专辑）的集标题**允许不同**（各自的组数据本就不同），
    旧版 P5b 的「跨组强制同串」是对拍脚本口径错误。

用法：对运行中的 daemon/orig-tg 执行 `python verify_bug571_group_titles.py`
"""
import json
import os
import sqlite3
import sys
import urllib.request

DB = os.path.join(os.environ.get("APPDATA", ""), "com.origadmin.orighub", "tg", "store.db")
BASE = "http://127.0.0.1:19787"
MARKER = "mig.group_title_restore_v2"
MARKER_V3 = "mig.group_title_restore_v3"

# clean_title 的字符白名单（routes.rs ②字符白名单过滤 的镜像；字母数字之外的部分）。
CLEAN_PUNCT = set("-.,!?\"'&+()，。！？、；：·")


def is_cleaned(s):
    """标题字符是否全部落在 clean_title 白名单内（emoji/装饰符 ⇒ False）。"""
    return all(ch.isalnum() or ch.isspace() or ch in CLEAN_PUNCT for ch in (s or ""))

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


def loose_words(s):
    return [w for w in loose(s).split() if w]


def api(path):
    with urllib.request.urlopen(BASE + path, timeout=10) as r:
        return json.loads(r.read().decode() or "{}")


def main():
    if not os.path.exists(DB):
        print(f"SKIP  store.db not found: {DB}")
        return 2
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row

    # 组 → 组内首个非空 caption（按 message_id 定序，与引擎迁移同一定序）
    groups = {}
    for r in con.execute(
        "SELECT channel_id, group_id, caption FROM media_message "
        "WHERE group_id IS NOT NULL AND COALESCE(TRIM(caption), '') <> '' "
        "ORDER BY message_id"
    ):
        chat, gid, cap = int(r["channel_id"]), int(r["group_id"]), r["caption"]
        groups.setdefault((chat, gid), cap)

    members = [
        dict(r)
        for r in con.execute(
            "SELECT i.id, i.title, i.ref, m.channel_id, m.group_id, m.caption AS own_caption "
            "FROM media_item i JOIN media_message m "
            "  ON (CAST(m.channel_id AS TEXT) || ':' || CAST(m.message_id AS TEXT)) = i.ref "
            "WHERE i.source = 'tg' AND m.group_id IS NOT NULL"
        )
    ]

    # 来源事实：own caption 非空 > 组内首个非空 caption（与 ingest 优先级一致）
    for m in members:
        own = (m["own_caption"] or "").strip()
        gcap = groups.get((int(m["channel_id"]), int(m["group_id"])))
        m["src"] = own if own else gcap
        m["src_is_group"] = not own and gcap is not None

    # P2：有来源的成员不得空标题（无来源 = 没有数据可恢复，不算失败）
    no_source = [m for m in members if m["src"] is None]
    empty = [m for m in members if m["src"] is not None and not (m["title"] or "").strip()]
    ok("P2 有来源的条目标题非空（空 = 组数据仍丢失）", not empty,
       f"empty={len(empty)} members={len(members)} no_source={len(no_source)}")

    # P3：标题派生自来源 —— 标题的每个宽松词都必须出现在来源 caption 的宽松词袋里
    #     （clean_title 只删不插：URL 整词删、emoji/标点剥、hashtag 保留词干，
    #      所以「词袋包含」是跨语言镜像 clean_title 而不漂移的最稳判据）
    derived_fail = []
    for m in members:
        t = (m["title"] or "").strip()
        if not t or m["src"] is None:
            continue
        bag = set(loose_words(m["src"]))
        miss = [w for w in loose_words(t) if w not in bag]
        if miss:
            derived_fail.append((m["ref"], t, "".join(miss)[:24], (m["src"] or "")[:40]))
    ok("P3 成员标题派生自来源 caption（词袋 ⊆ 来源）", not derived_fail,
       f"bad={len(derived_fail)} e.g. {derived_fail[:2]}")

    # P1：同一组内「靠组 caption 取名」的成员必须宽松同形（防同组再分化）
    by_group = {}
    for m in members:
        if m["src_is_group"]:
            by_group.setdefault((int(m["channel_id"]), int(m["group_id"])), []).append(m)
    divergent = []
    for key, ms in by_group.items():
        shapes = {loose(m["title"]) for m in ms if (m["title"] or "").strip()}
        if len(shapes) > 1:
            divergent.append((key, sorted(shapes)[:3]))
    ok("P1 同组内靠组数据取名的成员宽松同形", not divergent,
       f"groups={len(by_group)} divergent={len(divergent)} e.g. {divergent[:2]}")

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

    # P5b（DB 层）：同一剧集内**共享同组**的多集标题必须宽松同形
    rows = con.execute(
        "SELECT e.series_id, e.episode_no, e.item_id, i.title, i.ref, m.group_id, m.channel_id "
        "FROM media_episode e JOIN media_item i ON i.id = e.item_id "
        "JOIN media_message m ON (CAST(m.channel_id AS TEXT)||':'||CAST(m.message_id AS TEXT)) = i.ref "
        "WHERE m.group_id IS NOT NULL"
    ).fetchall()
    mixed = []
    for sid in {r["series_id"] for r in rows}:
        eps = [r for r in rows if r["series_id"] == sid]
        byg = {}
        for r in eps:
            byg.setdefault((r["channel_id"], r["group_id"]), []).append(r)
        for key, rs in byg.items():
            shapes = {loose(r["title"]) for r in rs if (r["title"] or "").strip()}
            if len(shapes) > 1:
                mixed.append((sid, key, sorted(shapes)[:3]))
    ok("P5b 剧集内同组多集标题宽松同形（数据重复但不得丢失）", not mixed, f"mixed={mixed[:2]}")

    # P6：有来源成员标题已净化（v3 精确收敛）—— 字符全部在 clean_title 白名单内
    not_cleaned = [
        (m["ref"], m["title"])
        for m in members
        if m["src"] is not None
        and (m["title"] or "").strip()
        and not is_cleaned((m["title"] or "").strip())
    ]
    ok("P6 有来源成员标题已净化（无 emoji/装饰符，v3）", not not_cleaned,
       f"bad={len(not_cleaned)} e.g. {not_cleaned[:2]}")

    # P4：v2/v3 一次性迁移标记
    row = con.execute(
        f"SELECT 1 FROM app_setting WHERE key = '{MARKER}'").fetchone()
    ok("P4 v2 一次性迁移标记键已落库（此后用户改名不被再覆盖）", row is not None)
    row3 = con.execute(
        f"SELECT 1 FROM app_setting WHERE key = '{MARKER_V3}'").fetchone()
    ok("P4b v3 一次性迁移标记键已落库（样式统一净化收口）", row3 is not None)

    total = len(CHECKS)
    passed = sum(1 for _, c, _ in CHECKS if c)
    print(f"\n{passed}/{total} checks passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
