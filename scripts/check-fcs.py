#!/usr/bin/env python3
"""
ENG-FCL: Feature Contract Layer guard.

Checks every <contract_root>/**/*.contract.json against:
  S  - required top-level blocks / required fields (structural, stdlib only;
       no external jsonschema dependency)
  P  - display[].fields are all provided by some data_sources[].provides
       (ghost-field = phantom, mirrors route-contract.test.ts rule)
  X  - referenced files exist (entrypoints.file, impl, acceptance.script)
  D  - deviations are a ratchet: this script does not accept NEW deviations
       silently; baseline is the set recorded at adoption, any *new*
       what-string not in the baseline file fails.
  L  - optional display[].layout (BUG-1388): meta_order subset of fields,
       status_slot in meta_order, narrow_fallback subset of meta_order,
       wrap_strategy in enum. Machine-readable layout contract (FCL R1/R3).

Zero contracts => FAIL (deliberately different from check-page-contract.sh
which SKIPs). A layer with no contracts is exactly the gap this guard closes.

Usage:
  python scripts/check-fcs.py --root . --adapter fcs.adapter.json
  python scripts/check-fcs.py --self-test
"""
import argparse
import json
import re
import sys
from pathlib import Path

REQUIRED_BLOCKS = [
    "identity", "entrypoints", "display", "actions", "data_sources", "flow", "acceptance"
]
IDENTITY_REQUIRED = ["id", "name", "domain"]
DISPLAY_REQUIRED = ["id", "widget", "fields", "source"]
SOURCE_REQUIRED = ["id", "endpoint", "provider", "provides"]
ENTRY_REQUIRED = ["kind", "path", "file", "primary"]
ACTION_REQUIRED = ["id", "label", "position"]


def load_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"cannot parse {path}: {exc}")


def check_structure(contract, label):
    errs = []
    for block in REQUIRED_BLOCKS:
        if block not in contract:
            errs.append(f"[{label}] missing block: {block}")
    ident = contract.get("identity", {})
    for f in IDENTITY_REQUIRED:
        if not ident.get(f):
            errs.append(f"[{label}] identity.{f} missing")
    src_ids = set()
    for i, s in enumerate(contract.get("data_sources", [])):
        for f in SOURCE_REQUIRED:
            if f not in s:
                errs.append(f"[{label}] data_sources[{i}].{f} missing")
        if s.get("id"):
            src_ids.add(s["id"])
    for i, d in enumerate(contract.get("display", [])):
        for f in DISPLAY_REQUIRED:
            if f not in d:
                errs.append(f"[{label}] display[{i}].{f} missing")
        if d.get("source") and d["source"] not in src_ids:
            errs.append(f"[{label}] display[{i}].source '{d['source']}' not in data_sources")
    for i, e in enumerate(contract.get("entrypoints", [])):
        for f in ENTRY_REQUIRED:
            if f not in e:
                errs.append(f"[{label}] entrypoints[{i}].{f} missing")
        if e.get("primary") is False and not e.get("reason_if_secondary"):
            errs.append(f"[{label}] entrypoints[{i}] primary=false needs reason_if_secondary (R1)")
    for i, a in enumerate(contract.get("actions", [])):
        for f in ACTION_REQUIRED:
            if f not in a:
                errs.append(f"[{label}] actions[{i}].{f} missing")
        if a.get("status") == "dead" and not any(
            dv.get("what", "").find(a["label"]) >= 0 for dv in contract.get("deviations", [])
        ):
            errs.append(f"[{label}] actions[{i}] status=dead but not registered in deviations (R3)")
    acc = contract.get("acceptance", {})
    for f in ["script", "assertions"]:
        if f not in acc:
            errs.append(f"[{label}] acceptance.{f} missing")
    return errs


def check_fields_provided(contract, label):
    errs = []
    provided = set()
    for s in contract.get("data_sources", []):
        provided.update(s.get("provides", []))
    for d in contract.get("display", []):
        for field in d.get("fields", []):
            if field not in provided:
                errs.append(f"[{label}] display '{d.get('id')}' field '{field}' not provided by any data_source (R3 ghost field)")
    return errs


WRAP_STRATEGIES = {"nowrap-atomic", "wrap", "wrap-block"}


def check_layout(contract, label):
    """L: validate optional display[].layout internal consistency (BUG-1388 FCL)."""
    errs = []
    for i, d in enumerate(contract.get("display", [])):
        layout = d.get("layout")
        if not layout:
            continue
        fields = set(d.get("fields", []))
        order = layout.get("meta_order", [])
        order_set = set(order)
        tag = f"[{label}] display[{i}].layout"
        if not order:
            errs.append(f"{tag}.meta_order missing/empty")
        extra = order_set - fields
        if extra:
            errs.append(f"{tag}.meta_order has fields not in display.fields: {sorted(extra)}")
        slot = layout.get("status_slot")
        if slot and slot not in order_set:
            errs.append(f"{tag}.status_slot '{slot}' not in meta_order (R1)")
        fallback = layout.get("narrow_fallback", [])
        extra_fb = set(fallback) - order_set
        if extra_fb:
            errs.append(f"{tag}.narrow_fallback not in meta_order: {sorted(extra_fb)}")
        wrap = layout.get("wrap_strategy")
        if wrap and wrap not in WRAP_STRATEGIES:
            errs.append(f"{tag}.wrap_strategy '{wrap}' not in {sorted(WRAP_STRATEGIES)}")
    return errs


def check_paths(contract, label, root, path_base):
    errs = []
    base = root / path_base

    def exist(rel, desc):
        if not rel:
            return
        p = base / rel
        if not p.exists():
            errs.append(f"[{label}] {desc} path not found: {rel}")

    for e in contract.get("entrypoints", []):
        exist(e.get("file"), f"entrypoints {e.get('path')}")
    for a in contract.get("actions", []):
        impl = a.get("impl", "")
        m = re.match(r"^(.*?):\d+$", impl)
        exist(m.group(1) if m else impl, f"action {a.get('id')} impl")
    for s in contract.get("data_sources", []):
        impl = s.get("impl", "")
        m = re.match(r"^(.*?):\d+$", impl)
        exist(m.group(1) if m else impl, f"source {s.get('id')} impl")
        exist(s.get("provider", "").split(":")[0], f"source {s.get('id')} provider")
    exist(contract.get("acceptance", {}).get("script", ""), "acceptance.script")
    return errs


def check_deviations_ratchet(contracts, baseline_path):
    """All current deviation what-strings must already exist in the baseline.
    New deviations require an explicit baseline edit (deliberate review step)."""
    errs = []
    baseline = set()
    if baseline_path.exists():
        data = load_json(baseline_path)
        baseline = set(data.get("deviations", []))
    current = set()
    for label, c in contracts:
        for dv in c.get("deviations", []):
            current.add(dv.get("what", ""))
    for what in sorted(current - baseline):
        errs.append(f"[ratchet] NEW deviation not in baseline: {what[:80]}")
    for what in sorted(baseline - current):
        errs.append(f"[ratchet] deviation resolved — remove from baseline: {what[:80]}")
    return errs


def collect(root, adapter):
    contracts = []
    roots = adapter.get("contract_roots", [])
    for cr in roots:
        d = root / cr
        if not d.exists():
            print(f"WARN: contract_root not found: {cr}", file=sys.stderr)
            continue
        for f in sorted(d.rglob("*.contract.json")):
            contracts.append((str(f.relative_to(root)), load_json(f)))
    return contracts


def run(root, adapter_path):
    root = Path(root).resolve()
    adapter_path = Path(adapter_path)
    if not adapter_path.is_absolute():
        adapter_path = root / adapter_path
    adapter = load_json(adapter_path)
    contracts = collect(root, adapter)
    if not contracts:
        print("FAIL fcs: zero contracts found — a layer with no contracts is the gap (no SKIP).")
        return 1

    errs = []
    for label, c in contracts:
        errs += check_structure(c, label)
        errs += check_fields_provided(c, label)
        errs += check_layout(c, label)
        errs += check_paths(c, label, root, adapter.get("path_base", "."))

    baseline = Path(adapter.get("deviation_baseline", "fcs.deviations.json"))
    if not baseline.is_absolute():
        baseline = root / baseline
    errs += check_deviations_ratchet(contracts, baseline)

    if errs:
        print(f"FAIL fcs: {len(errs)} violation(s):")
        for e in errs:
            print("  -", e)
        return 1
    print(f"PASS fcs: {len(contracts)} contract(s) checked, 0 violations.")
    return 0


def self_test():
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        t = Path(td)
        adapter = {
            "contract_roots": ["c"], "path_base": ".",
            "deviation_baseline": "fcs.deviations.json"
        }
        (t / "adapter.json").write_text(json.dumps(adapter), encoding="utf-8")
        (t / "c").mkdir()
        (t / "fcs.deviations.json").write_text(json.dumps({"deviations": []}), encoding="utf-8")
        good = {
            "identity": {"id": "a.b", "name": "n", "domain": "d"},
            "entrypoints": [{"kind": "route", "path": "/x", "file": "", "primary": True}],
            "display": [{"id": "D1", "widget": "card", "fields": ["f1"], "source": "S1"}],
            "actions": [],
            "data_sources": [{"id": "S1", "endpoint": "/x", "provider": "", "provides": ["f1"]}],
            "flow": {"steps": []},
            "acceptance": {"script": "", "assertions": ["a"]},
            "deviations": []
        }
        (t / "c" / "good.contract.json").write_text(json.dumps(good), encoding="utf-8")
        assert run(t, t / "adapter.json") == 0, "self-test good should pass"
        bad = json.loads(json.dumps(good))
        bad["display"][0]["fields"].append("ghost")
        (t / "c" / "good.contract.json").write_text(json.dumps(bad), encoding="utf-8")
        assert run(t, t / "adapter.json") == 1, "self-test ghost field should fail"

        # L (BUG-1388): layout 反向证伪——status_slot 不在 meta_order 必红
        bad_layout = json.loads(json.dumps(good))
        bad_layout["display"][0]["layout"] = {
            "meta_order": ["f1"], "status_slot": "ghost_status",
            "wrap_strategy": "nowrap-atomic", "narrow_fallback": []
        }
        (t / "c" / "good.contract.json").write_text(json.dumps(bad_layout), encoding="utf-8")
        assert run(t, t / "adapter.json") == 1, "self-test status_slot not in meta_order should fail"

        # L: meta_order 含幽灵字段必红
        bad_order = json.loads(json.dumps(good))
        bad_order["display"][0]["layout"] = {
            "meta_order": ["f1", "ghost"], "status_slot": "f1",
            "wrap_strategy": "nowrap-atomic", "narrow_fallback": []
        }
        (t / "c" / "good.contract.json").write_text(json.dumps(bad_order), encoding="utf-8")
        assert run(t, t / "adapter.json") == 1, "self-test meta_order ghost field should fail"

        # L: 非法 wrap_strategy 必红
        bad_wrap = json.loads(json.dumps(good))
        bad_wrap["display"][0]["layout"] = {
            "meta_order": ["f1"], "status_slot": "f1",
            "wrap_strategy": "banana", "narrow_fallback": []
        }
        (t / "c" / "good.contract.json").write_text(json.dumps(bad_wrap), encoding="utf-8")
        assert run(t, t / "adapter.json") == 1, "self-test invalid wrap_strategy should fail"
        print("PASS fcs self-test (good + ghost-field + 3 layout negative cases).")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--adapter", default="fcs.adapter.json")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        sys.exit(self_test())
    sys.exit(run(args.root, args.adapter))


if __name__ == "__main__":
    main()
