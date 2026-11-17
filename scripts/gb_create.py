#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
Create a git-bug entity with the MANDATORY `BUG-NNN: <title>` prefix.

WHY THIS SCRIPT EXISTS
----------------------
Repeatedly, git-bugs were created with a bare title (no `BUG-NNN:` prefix) and a
hand-guessed number that collided with already-assigned numbers. That broke the
`BUG-xxx: title` convention and blocked real bug work in a death loop.

This is the ONLY sanctioned path for creating git-bugs. It:
  1. computes the next free BUG-NNN from the union of
       - every `BUG-(\d+):` prefix already present in git-bug titles, and
       - every `BUG-(\d{3}).md` under docs/bugs/ (legacy anchor, min 840),
  2. creates the bug via the git-bug webui with the title ALREADY prefixed
     `BUG-NNN: <bare title>`, and
  3. rewrites any stray `# BUG-...:` first line in the body to the real number.

No human ever types a BUG number again.

USAGE
  python scripts/gb_create.py --title "bare title" --body bug_body.md \
      [--dry-run] [--module "..."] [--severity high] [--due 2026-11-20] [--rel "BUG-x,BUG-y"]

`--body` is a markdown file; if its first line is `# BUG-...:`, that number is
replaced with the computed one. The script does NOT append metadata by itself —
put status/module/severity/due/关联 in the body you supply.
"""
import argparse
import datetime
import json
import os
import re
import sys
import urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEBUI = os.environ.get("GITBUG_GRAPHQL", "http://127.0.0.1:12049/graphql")


def _gql(query, variables=None):
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    req = urllib.request.Request(WEBUI, data=body, headers={"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=30).read().decode())


def claimed_numbers_from_gitbug():
    nums = set()
    q = """query($a:String){ repository { allBugs(first:200, after:$a){
        nodes{ title } pageInfo{ hasNextPage endCursor } } } }"""
    cur = None
    for _ in range(20):
        d = _gql(q, {"a": cur})
        for n in d["data"]["repository"]["allBugs"]["nodes"]:
            m = re.match(r'^BUG-(\d+)[:：]', n["title"])
            if m:
                nums.add(int(m.group(1)))
        pi = d["data"]["repository"]["allBugs"]["pageInfo"]
        if not pi["hasNextPage"]:
            break
        cur = pi["endCursor"]
    return nums


def claimed_numbers_from_docs():
    nums = set()
    bugs_dir = os.path.join(REPO, "docs", "bugs")
    if not os.path.isdir(bugs_dir):
        return nums
    for name in os.listdir(bugs_dir):
        m = re.match(r'^BUG-(\d{3})\.md$', name)
        if m:
            nums.add(int(m.group(1)))
    return nums


def next_bug_number():
    claimed = claimed_numbers_from_gitbug() | claimed_numbers_from_docs()
    # legacy docs anchor
    floor = max(claimed) if claimed else 840
    n = floor + 1
    while n in claimed:
        n += 1
    return n


def create_bug(num, bare_title, body_text):
    title = f"BUG-{num}: {bare_title}"
    # normalise body's leading '# BUG-...:' line to the real number
    lines = body_text.split("\n")
    if re.match(r'^# BUG-\d+[:：]', lines[0]):
        lines[0] = f"# BUG-{num}: {bare_title}"
        body_text = "\n".join(lines)
    elif not lines[0].startswith("#"):
        body_text = f"# BUG-{num}: {bare_title}\n" + body_text
    r = _gql(
        "mutation($i:BugCreateInput!){ bugCreate(input:$i){ bug{ humanId title status } } }",
        {"i": {"clientMutationId": f"gbcreate-{num}", "title": title, "message": body_text}},
    )
    return r.get("data", {}).get("bugCreate", {}).get("bug", {})


def set_initial_stage(num, human_id, stage):
    """AGENTS.md §3 / docs/rules/bug-lifecycle.md §一: every new bug enters a stage.

    A newly created bug MUST carry a `stage:*` label plus a migration comment;
    otherwise it shows up in the web UI as "no status label" and looks unhandled.
    Label + comment are best-effort: a bridge failure is reported but must not
    hide the fact that the bug itself was created.
    """
    label = f"stage:{stage}"
    label_result = _gql(
        "mutation($i:BugChangeLabelInput!){ bugChangeLabels(input:$i){ bug{ humanId labels{ name } } } }",
        {"i": {
            "clientMutationId": f"gbcreate-stage-{num}",
            "prefix": human_id,
            "added": [label],
        }},
    )
    if label_result.get("errors"):
        print(f"[warn] stage label failed: {label_result['errors']}", file=sys.stderr)
        return label, False

    day = datetime.date.today().isoformat()
    note = (
        f"阶段留痕（{day}，建档）：进入「{stage}」阶段 —— 用户报障 / 自查发现，查重通过。\n\n"
        f"标签 `{label}` 由 `scripts/gb_create.py` 建档时自动写入；后续阶段迁移按 "
        f"`docs/rules/bug-lifecycle.md §一` 由 AI 推进（标签 + 评论留痕），"
        f"「关闭」仍由用户 dev/bin 验收确认。"
    )
    comment_result = _gql(
        "mutation($i:BugAddCommentInput!){ bugAddComment(input:$i){ bug{ humanId } } }",
        {"i": {
            "clientMutationId": f"gbcreate-stage-note-{num}",
            "prefix": human_id,
            "message": note,
        }},
    )
    if comment_result.get("errors"):
        print(f"[warn] stage note failed: {comment_result['errors']}", file=sys.stderr)
    return label, True


def main():
    ap = argparse.ArgumentParser(description="Create a git-bug with BUG-NNN: prefix (auto-numbered).")
    ap.add_argument("--title", required=True, help="bare title WITHOUT the BUG-NNN: prefix")
    ap.add_argument("--body", required=True, help="path to a markdown file with the body")
    ap.add_argument("--stage", default="记录",
                    help="initial lifecycle stage (AGENTS.md §3); default 记录")
    ap.add_argument("--dry-run", action="store_true", help="only compute + print the number")
    args = ap.parse_args()

    num = next_bug_number()
    if args.dry_run:
        print(f"[dry-run] next free BUG-NNN = {num}")
        print(f"[dry-run] would create title: BUG-{num}: {args.title}")
        print(f"[dry-run] would set initial stage: stage:{args.stage}")
        return

    with open(args.body, "r", encoding="utf-8") as f:
        body_text = f.read()
    bug = create_bug(num, args.title, body_text)
    human_id = bug.get("humanId")
    label, ok = ("", False)
    if human_id:
        label, ok = set_initial_stage(num, human_id, args.stage)
    else:
        print("[warn] no humanId returned; skipped stage label", file=sys.stderr)
    print(json.dumps({
        "assigned": f"BUG-{num}",
        "shortId": human_id,
        "title": bug.get("title"),
        "status": bug.get("status"),
        "stage": label if ok else None,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
