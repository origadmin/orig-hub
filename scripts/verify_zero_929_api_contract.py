#!/usr/bin/env python3
"""BUG-929 static gate: path segments are never percent-encoded as a whole and
write operations never carry their parameters in the URL query string.

User ruling (2026-11-11):
    "/api/downloads/tg%3A264?action=retry 路径被转码,禁止转码 ...
     都Post请求了为什么还使用转码路径和query路径? 所有接口都要看一下."

Contract (docs/standards/interfaces.md section 0.5):
  1. path segments use api/daemon.ts::pathSegment(); `:` and other RFC3986 pchar
     stay literal, so `tg:264` is the same string in URL / logs / DB / errors.
  2. POST/PUT/PATCH/DELETE parameters live in the JSON body.
  3. GET read-only filters may keep query strings.
  4. Old `?action=` / `?ids=` / `?scope=` / `?path=` forms are explicit
     deprecated compatibility aliases on the backend only.

The gate is deliberately executable where it matters: it extracts the real
pathSegment() from the TypeScript source and runs it under node. A gate that
only greps for a function name would be a permanent green assertion.

Usage:
    python scripts/verify_zero_929_api_contract.py
    python scripts/verify_zero_929_api_contract.py --self-test
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

FRONTEND_API = sorted((ROOT / "tauri-shell/src/api").glob("*.ts"))
FRONTEND_REL = [p.relative_to(ROOT).as_posix() for p in FRONTEND_API]

DAEMON_TS = "tauri-shell/src/api/daemon.ts"
CACHE_RS = "download-engine/crates/orig-media/src/cache.rs"
MEDIA_ROUTES_RS = "download-engine/crates/orig-media/src/routes.rs"
DAEMON_ROUTES_RS = "download-engine/crates/orig-daemon/src/routes.rs"
DAEMON_FILES_RS = "download-engine/crates/orig-daemon/src/files.rs"
INTERFACES_MD = "docs/standards/interfaces.md"

# The complete set of non-GET handlers that previously read parameters from
# Query<...>. Derived from a full scan of every `Query(` extractor in
# download-engine/crates/**/*.rs cross-referenced against route registrations.
WRITE_HANDLERS = {
    DAEMON_ROUTES_RS: ["action", "bulk_action"],
    DAEMON_FILES_RS: ["delete_file"],
    CACHE_RS: ["clear", "retry_tasks", "cancel_tasks", "clear_tasks", "parts_reclaim"],
    MEDIA_ROUTES_RS: ["media_hash_backfill"],
}

DOCS = [
    INTERFACES_MD,
    "docs/standards/download-api.md",
    "docs/design/specs/feature-download.md",
    "docs/standards/module-interface-boundary.md",
    "download-engine/README.md",
]

# Old canonical forms must not reappear in specs or in real request URLs.
OLD_CANONICAL_RE = re.compile(
    r"/api/downloads/:id\?action=|/api/files\?path=|/api/cache/tasks\?"
    r"|/api/cache/tasks/(?:retry|cancel)\?ids=|/api/media/hashes/backfill\?"
)


class Sources:
    """Read-only view of the tree, with in-memory overrides for self-test."""

    def __init__(self, overrides: dict[str, str] | None = None):
        self.overrides = overrides or {}

    def text(self, rel: str) -> str:
        if rel in self.overrides:
            return self.overrides[rel]
        p = ROOT / rel
        return p.read_text(encoding="utf-8") if p.exists() else ""

    def lines(self, rel: str) -> list[str]:
        return self.text(rel).splitlines()


def strip_ts_comments(text: str) -> str:
    """Remove // and /* */ comments while keeping line numbers intact."""
    out = list(text)
    i, n = 0, len(text)
    state = "code"
    quote = ""
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if c in "'\"`":
                state, quote = "str", c
            elif c == "/" and nxt == "/":
                state = "line"
                out[i] = out[i + 1] = " "
            elif c == "/" and nxt == "*":
                state = "block"
                out[i] = out[i + 1] = " "
                i += 1
        elif state == "str":
            if c == "\\":
                out[i] = " "
                if i + 1 < n:
                    out[i + 1] = " "
                i += 1
            elif c == quote:
                state = "code"
        elif state == "line":
            if c == "\n":
                state = "code"
            else:
                out[i] = " "
        elif state == "block":
            if c == "*" and nxt == "/":
                out[i] = out[i + 1] = " "
                state = "code"
                i += 1
            elif c != "\n":
                out[i] = " "
        i += 1
    return "".join(out)


def request_calls(text: str):
    """Yield (line_no, call_text) for every `request(...)` invocation (code only)."""
    code = strip_ts_comments(text)
    for m in re.finditer(r"\brequest(?:<[^>]*>)?\(", code):
        start = m.end() - 1  # at '('
        depth, i = 0, start
        while i < len(code):
            ch = code[i]
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    break
            i += 1
        call = code[start : i + 1]
        yield code.count("\n", 0, m.start()) + 1, call


def url_arg(call: str) -> str:
    m = re.match(r"\(\s*(`[^`]*`|'[^']*'|\"[^\"]*\")", call, re.S)
    return m.group(1) if m else ""


def write_method(call: str) -> str | None:
    m = re.search(r"method:\s*['\"](POST|PUT|PATCH|DELETE)['\"]", call)
    return m.group(1) if m else None


def strip_rust_line_comments(text: str) -> str:
    """Blank `// ...` to end of line (keeps offsets/lines; enough for signatures)."""
    return "\n".join(
        (line[: m.start()] if (m := re.search(r"//", line)) else line)
        for line in text.splitlines()
    )


def extract_fn(source: str, name: str) -> str:
    """Function signature + body up to the next top-level `}` (heuristic).

    Line comments are blanked first: a `{` inside a doc comment is not a scope
    and would otherwise truncate the signature (e.g. `body {\"action\":...}`).
    """
    clean = strip_rust_line_comments(source)
    m = re.search(r"(?:pub\s+)?(?:async\s+)?fn\s+" + re.escape(name) + r"\s*\(", clean)
    if not m:
        return ""
    open_brace = clean.find("{", m.end())
    if open_brace < 0:
        return ""
    depth, i = 0, open_brace
    while i < len(clean):
        if clean[i] == "{":
            depth += 1
        elif clean[i] == "}":
            depth -= 1
            if depth == 0:
                return clean[m.start() : i + 1]
        i += 1
    return clean[m.start() :]


def run_path_segment(src: Sources) -> tuple[bool, str]:
    text = src.text(DAEMON_TS)
    m = re.search(
        r"export function pathSegment\(value: string\): string \{\n(.*?)\n\}", text, re.S
    )
    if not m:
        return False, "pathSegment() not found in daemon.ts"
    js = (
        "function pathSegment(value) {\n"
        + m.group(1)
        + "\n}\n"
        + "const cases = ["
        + "['tg:264','tg:264'],['@user','@user'],['a/b','a%2Fb'],"
        + "['a?b','a%3Fb'],['a#b','a%23b'],['a%b','a%25b'],['a b','a%20b'],"
        + "['\\u4e2d\\u6587','%E4%B8%AD%E6%96%87']];\n"
        + "for (const [v,want] of cases) {"
        + " const got = pathSegment(v);"
        + " if (got !== want) { console.error('MISMATCH ' + JSON.stringify(v)"
        + " + ' got=' + got + ' want=' + want); process.exit(1); } }\n"
        + "console.log('PATHSEGMENT_OK');\n"
    )
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".cjs", delete=False, encoding="utf-8") as f:
            f.write(js)
            tmp = f.name
        r = subprocess.run(["node", tmp], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"node execution unavailable/failed: {e}"
    finally:
        try:
            Path(tmp).unlink()
        except (NameError, OSError):
            pass
    if r.returncode != 0 or "PATHSEGMENT_OK" not in r.stdout:
        return False, f"pathSegment assertions failed: {r.stderr.strip()[:200]}"
    return True, "8 real pathSegment() cases PASS under node"


def run_checks(src: Sources) -> list[tuple[str, bool, str]]:
    checks: list[tuple[str, bool, str]] = []

    # ---- A. frontend wire contract -----------------------------------------
    daemon = src.text(DAEMON_TS)
    files_ts = src.text("tauri-shell/src/api/files.ts")
    # Only *code* counts: historical comments may mention displayUrl() as the
    # thing that was removed; that is documentation, not a masking layer.
    daemon_code = strip_ts_comments(daemon)
    files_code = strip_ts_comments(files_ts)
    a1 = (
        "export function pathSegment" in daemon_code
        and "displayUrl" not in daemon_code
        and "displayUrl" not in files_code
    )
    checks.append(("A1 pathSegment replaces displayUrl masking", a1,
                   "displayUrl() must be gone; pathSegment() must be exported"))
    checks.append(("A2 pathSegment keeps tg:264 literal", *run_path_segment(src)))

    bad_urls: list[str] = []
    for rel in FRONTEND_REL:
        for line_no, call in request_calls(src.text(rel)):
            method = write_method(call)
            if not method:
                continue
            url = url_arg(call)
            if "?" in url or "${encodeURIComponent(" in url:
                bad_urls.append(f"{rel}:{line_no} {method} {url[:80]}")
    checks.append(("A3 zero write requests with query/encoded path", not bad_urls,
                   "; ".join(bad_urls[:4]) or "all write request URLs are clean"))

    encoded_segments = []
    for rel in FRONTEND_REL:
        for i, line in enumerate(src.lines(rel), 1):
            code = strip_ts_comments(line).strip()
            if re.search(r"/\$\{encodeURIComponent\(", code):
                encoded_segments.append(f"{rel}:{i}")
    checks.append(("A4 zero encodeURIComponent path segments", not encoded_segments,
                   "; ".join(encoded_segments[:4]) or "path segments use pathSegment()"))

    body_sites = {
        DAEMON_TS: ["downloadAction", "downloadControl", "bulkDownloadAction"],
        "tauri-shell/src/api/files.ts": ["deleteFile"],
        "tauri-shell/src/api/media.ts": ["backfillContentHashes"],
        "tauri-shell/src/api/tg.ts": [
            "deleteCacheTasksByIds", "retryCacheTasks", "cancelCacheTasks",
            "clearCacheTasks", "clearCacheBytes",
        ],
    }
    missing_body = []
    for rel, names in body_sites.items():
        code = strip_ts_comments(src.text(rel))
        for name in names:
            m = re.search(r"(?:export\s+)?(?:async\s+)?function\s+" + name + r"\b", code)
            if not m:
                missing_body.append(f"{rel}:{name} missing")
                continue
            window = code[m.start() : m.start() + 900]
            if "body:" not in window:
                missing_body.append(f"{rel}:{name} no body")
    checks.append(("A5 every audited write call sends a JSON body", not missing_body,
                   "; ".join(missing_body[:4]) or "all audited write calls carry body"))

    # ---- B. backend body-first ---------------------------------------------
    b_bad = []
    for rel, names in WRITE_HANDLERS.items():
        text = src.text(rel)
        for name in names:
            fn = extract_fn(text, name)
            if not fn:
                b_bad.append(f"{rel}:{name} missing")
                continue
            sig = fn.split("{", 1)[0]
            if "Option<Json<" not in sig or "Option<Query<" not in sig:
                b_bad.append(f"{rel}:{name} not body-first")
            if rel in (CACHE_RS, MEDIA_ROUTES_RS) and "write_params(" not in fn:
                b_bad.append(f"{rel}:{name} no write_params")
    checks.append(("B1 all 9 write handlers are body-first", not b_bad,
                   "; ".join(b_bad[:4]) or "9/9 handlers use Option<Json> + deprecated Option<Query>"))

    wp = extract_fn(src.text(CACHE_RS), "write_params")
    b2 = (
        "if let Some(Json(serde_json::Value::Object(map))) = body" in wp
        and "return out;" in wp
        and "query.map(|Query(q)| q).unwrap_or_default()" in wp
        and "deprecated" in src.text(CACHE_RS)
    )
    checks.append(("B2 write_params ignores query when body exists", b2,
                   "body-first + deprecated fallback must both be present"))

    tg = extract_fn(src.text(DAEMON_ROUTES_RS), "tg_control_req")
    b3 = "?ids=" not in tg and '"ids": [id]' in tg
    checks.append(("B3 daemon cancel forward has no ?ids=", b3,
                   "internal forwarding must also use JSON body"))

    bare = []
    for rel, names in WRITE_HANDLERS.items():
        text = src.text(rel)
        for name in names:
            sig = extract_fn(text, name).split("{", 1)[0]
            if re.search(r"Query\(\w+\):\s*Query<", sig):
                bare.append(f"{rel}:{name}")
    checks.append(("B4 no bare Query extractor left on write handlers", not bare,
                   "; ".join(bare[:4]) or "query is only an optional deprecated alias"))

    # ---- C. specs ----------------------------------------------------------
    doc_bad = []
    for rel in DOCS:
        hits = [f"{rel}:{i}" for i, line in enumerate(src.lines(rel), 1)
                if OLD_CANONICAL_RE.search(line)]
        doc_bad.extend(hits[:3])
    checks.append(("C1 specs contain no old canonical query rows", not doc_bad,
                   "; ".join(doc_bad[:4]) or f"{len(DOCS)} spec files clean"))

    iface = src.text(INTERFACES_MD)
    c2 = "## 0.5 写操作 wire 契约（BUG-929" in iface and "deprecated 兼容别名" in iface
    checks.append(("C2 interfaces.md section 0.5 is the contract", c2,
                   "section 0.5 + deprecated alias rule must be present"))

    c3 = "## 更正段（2026-11-11" in src.text("docs/bugs/BUG-546.md")
    checks.append(("C3 BUG-546 old ruling is explicitly corrected", c3,
                   "history anchor kept; correction appended"))
    return checks


def self_test() -> int:
    """Reverse falsification: reintroduce old forms and require the gate to FAIL."""
    base = Sources()
    baseline = run_checks(base)
    if not all(ok for _, ok, _ in baseline):
        print("SELF-TEST ABORT: baseline gate is not green")
        for name, ok, detail in baseline:
            if not ok:
                print(f"  baseline FAIL: {name} :: {detail}")
        return 1

    mutations = [
        (
            "reintroduce ?action= and encodeURIComponent path segment",
            {
                DAEMON_TS: base.text(DAEMON_TS).replace(
                    "return request(`/api/downloads/${pathSegment(id)}`, {\n    method: 'POST',\n    body: JSON.stringify({ action }),\n  })",
                    "return request(`/api/downloads/${encodeURIComponent(id)}?action=${action}`, {\n    method: 'POST',\n  })",
                    1,
                )
            },
            "A3",
        ),
        (
            "make write_params prefer query again",
            {
                CACHE_RS: base.text(CACHE_RS).replace(
                    "if let Some(Json(serde_json::Value::Object(map))) = body {",
                    "if false {",
                    1,
                )
            },
            "B2",
        ),
        (
            "restore old spec row",
            {
                INTERFACES_MD: base.text(INTERFACES_MD)
                + "\n| `/api/downloads/:id?action=pause` | POST | legacy | old |\n"
            },
            "C1",
        ),
    ]
    failed = 0
    for label, overrides, expect in mutations:
        results = run_checks(Sources(overrides))
        offenders = [name for name, ok, _ in results if not ok]
        hit = any(name.startswith(expect) for name in offenders)
        if not hit:
            print(f"SELF-TEST FAIL  {label}: gate stayed GREEN (expected {expect} FAIL)")
            failed += 1
        else:
            print(f"SELF-TEST PASS  {label}: -> {', '.join(offenders)}")
    return 1 if failed else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    results = run_checks(Sources())
    for name, ok, detail in results:
        print(f"{'PASS' if ok else 'FAIL'}  {name} :: {detail}")
    bad = [name for name, ok, _ in results if not ok]
    print(f"\nBUG-929 API CONTRACT: {len(results) - len(bad)}/{len(results)} PASS")
    if bad:
        print("FAILED: " + ", ".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
