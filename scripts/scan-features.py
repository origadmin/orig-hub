#!/usr/bin/env python3
"""
ENG-FCL-ENUM: Feature registry scanner.

Enumerates every feature/module from the codebase (not from prose docs) and
cross-checks them into a machine-readable registry + human-readable ledger:

  E1 routes          -> page entrypoints
  E2 api actions     -> frontend action methods + called URLs
  E3 proto rpcs      -> backend contract actions
  E4 handler routes  -> actually-registered backend URLs
  E5 entities        -> data truth sources
  E6 config keys     -> config consumers / empty sections
  E7 locale keys     -> i18n coverage

  B1 ghost endpoint  -> called URL nowhere in contract/handlers   (CANDIDATE)
  B2 dual impl       -> same module in CE + EE roots              (HARD)
  B3 dead config key -> top-level key with no Go consumer          (CANDIDATE)
  B4 empty-sec read  -> empty config section that code reads       (HARD)
  B5 missing locale  -> reference key absent in target language    (CANDIDATE)
  B6 no acceptance   -> module with actions but no acceptance dir   (CANDIDATE)
  B7 no contract     -> module with actions but no *.contract.json  (HARD)

All source locations and regexes come from fcs.adapter.json (project fact).
Standard library only. Produces:
  <root>/fcs.registry.json                       (machine ledger)
  docs/.../feature-contract/FEATURE_REGISTRY.md (human ledger)

Usage:
  python scripts/scan-features.py --root . --adapter fcs.adapter.json
  python scripts/scan-features.py --self-test
"""
import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def walk(root, pattern):
    return [p for p in Path(root).rglob(pattern) if p.is_file()] if Path(root).exists() else []


def norm_module(name, cfg):
    n = name.lower()
    for suf in cfg.get("drop_suffixes", []):
        if n.endswith(suf) and len(n) > len(suf):
            n = n[: -len(suf)]
    for pre in cfg.get("drop_prefixes", []):
        if n.startswith(pre) and len(n) > len(pre):
            n = n[len(pre):]
            break
    if (cfg.get("plural_strip") and n.endswith("s") and not n.endswith("ss")
            and len(n) > 2 and n not in {"admin", "cms"}):
        n = n[:-1]
    return n.strip("_-") or n


def svc_from_config_file(rel_path):
    """Extract service name from resources/configs/<svc>/config.yaml (backslash or slash)."""
    parts = re.split(r"[/\\]", rel_path)
    if "configs" in parts:
        i = parts.index("configs")
        if i + 1 < len(parts):
            return parts[i + 1]
    return parts[0] if parts else rel_path


API_PREFIX = ""  # injected from adapter.endpoint_contract.prefix at build(); project fact


def urls_normalize(url):
    u = url.split("?")[0]
    u = re.sub(r"/\{[^}]+\}", "/{}", u)          # {id} / {slug}
    u = re.sub(r"/\$\{[^}]+\}", "/{}", u)        # ${id} template literal
    u = re.sub(r"/\$[A-Za-z0-9_]+", "/{}", u)    # $token param
    if API_PREFIX:
        u = re.sub(r"^" + re.escape(API_PREFIX), "", u)
    return u


def e1_routes(root, cfg):
    rx = re.compile(cfg["pattern"])
    out = []
    for f in walk(Path(root) / cfg["root"], cfg["glob"]):
        for line in f.read_text(encoding="utf-8", errors="ignore").splitlines():
            m = rx.search(line)
            if m:
                path = m.group(1)
                segments = [s for s in path.split("/") if s and not s.startswith("_")]
                mod = norm_module(segments[0] if segments else path, ROOT_NORM)
                out.append({"path": path, "module": mod, "file": str(f.relative_to(root))})
    return out


def e2_api_actions(root, cfg):
    om = re.compile(cfg["object_method_pattern"], re.M)
    fm = re.compile(cfg["fn_pattern"], re.M)
    um = re.compile(cfg["url_pattern"])
    actions = []
    base = Path(root) / cfg["root"]
    excludes = cfg.get("exclude_glob", "")
    for f in walk(base, cfg["glob"]):
        if excludes and f.match(excludes):
            continue
        text = f.read_text(encoding="utf-8", errors="ignore")
        methods = set(m.group(1) for m in om.finditer(text)) | set(m.group(1) for m in fm.finditer(text))
        urls = set(urls_normalize(m.group(1)) for m in um.finditer(text))
        mod = norm_module(f.stem, ROOT_NORM)
        actions.append({
            "module": mod, "file": str(f.relative_to(root)),
            "methods": sorted(methods), "urls": sorted(urls),
        })
    return actions


def e3_proto(root, cfg):
    svc = re.compile(cfg["service_pattern"])
    rpc = re.compile(cfg["rpc_pattern"])
    out = []
    for f in walk(Path(root) / cfg["root"], cfg["glob"]):
        svc_name = None
        for line in f.read_text(encoding="utf-8", errors="ignore").splitlines():
            m = svc.match(line)
            if m:
                svc_name = m.group(1)
                out.append({"service": svc_name, "rpc": None, "module": norm_module(svc_name, ROOT_NORM),
                            "file": str(f.relative_to(root))})
            m = rpc.match(line)
            if m:
                out.append({"service": svc_name, "rpc": m.group(1),
                            "module": norm_module(svc_name or m.group(1), ROOT_NORM),
                            "file": str(f.relative_to(root))})
    return out


def e4_handlers(root, cfg):
    rx = re.compile(cfg["route_pattern"])
    urls = set()
    for r in cfg["roots"]:
        for f in walk(Path(root) / r, cfg["glob"]):
            for m in rx.finditer(f.read_text(encoding="utf-8", errors="ignore")):
                urls.add(urls_normalize(m.group(0).strip('"')))
    return sorted(urls)


def e5_entities(root, cfg):
    out = []
    for f in walk(Path(root) / cfg["root"], cfg["glob"]):
        out.append({"entity": f.stem, "module": norm_module(f.stem, ROOT_NORM)})
    return sorted(out, key=lambda x: x["entity"])


def _config_sections(text):
    """Return {top_level_key: body_lines} from a simple YAML top-level scan."""
    secs = defaultdict(list)
    cur = None
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$", line)
        if m:
            cur = m.group(1)
            secs[cur].append(m.group(2))
        elif cur:
            secs[cur].append(line.strip())
    return secs


def e6_config(root, cfg):
    go_text = []
    for r in cfg["consumer_roots"]:
        for f in walk(Path(root) / r, "*.go"):
            go_text.append(f.read_text(encoding="utf-8", errors="ignore"))
    corpus = "\n".join(go_text)
    jwt_rx = re.compile(cfg.get("jwt_reader_hint", "")) if cfg.get("jwt_reader_hint") else None
    out = []
    empty_sec = []
    base = Path(root) / cfg["root"]
    for f in walk(base, cfg["glob"]):
        secs = _config_sections(f.read_text(encoding="utf-8", errors="ignore"))
        for key, body in secs.items():
            substantive = [b for b in body if b.strip() and not b.startswith("#")]
            empty = len(substantive) == 0
            consumed = bool(re.search(r"\b" + re.escape(key) + r"\b", corpus, re.I))
            special_reader = bool(jwt_rx and jwt_rx.search(corpus))
            out.append({
                "file": str(f.relative_to(root)), "key": key,
                "empty": empty, "consumed": consumed,
                "special_reader": special_reader if key == "security" else False,
            })
            if key == "security" and empty:
                empty_sec.append(svc_from_config_file(str(f.relative_to(root))))
    return out, empty_sec


def e6_jwt_services(root, cfg):
    """Services whose cmd/<svc>/ code consumes JWT config (for B4 per-service check)."""
    hint = re.compile(cfg.get("jwt_reader_hint", "")) if cfg.get("jwt_reader_hint") else None
    if not hint:
        return []
    svcs = set()
    cmd_root = Path(root) / "cmd"
    if cmd_root.exists():
        for d in cmd_root.iterdir():
            if not d.is_dir():
                continue
            for f in walk(d, "*.go"):
                if hint.search(f.read_text(encoding="utf-8", errors="ignore")):
                    svcs.add(d.name)
                    break
    return sorted(svcs)


def e7_locales(root, cfg):
    base = Path(root) / cfg["root"]
    ref = cfg["reference"]
    keys = {}
    for f in walk(base, cfg["glob"]):
        if f.name.startswith("."):
            continue
        try:
            keys[f.name] = set(load_json(f).keys())
        except Exception:
            continue
    return {"reference": ref, "keys": {k: sorted(v) for k, v in keys.items()}}


def e_acceptance(root, cfg):
    base = Path(root) / cfg["root"]
    return sorted(p.name.lower() for p in base.iterdir() if p.is_dir()) if base.exists() else []


def e_dual_impl(root, cfg):
    suffixes = cfg.get("strip_suffixes", [".go"])

    def collect(roots):
        mods = set()
        for r in roots:
            for f in walk(Path(root) / r, cfg["file_glob"]):
                n = f.stem
                for s in suffixes:
                    if n.endswith(s):
                        n = n[: -len(s)]
                mods.add(norm_module(n, ROOT_NORM))
        return mods

    ce = collect(cfg["ce_roots"])
    ee = collect(cfg["ee_roots"])
    return sorted(ce & ee)


def detect_breaks(reg, adapter, root):
    breaks = []
    add = lambda rule, level, mod, ev, fix: breaks.append({
        "rule": rule, "level": level, "module": mod, "evidence": ev, "suggested_fix": fix})

    # Contract coverage (B7)
    contract_mods = set()
    for croot in adapter["contract_roots"]:
        for f in walk(Path(root) / croot, "*.contract.json"):
            try:
                contract_mods.add(load_json(f)["identity"]["domain"].lower())
            except Exception:
                pass
    action_mods = set(a["module"] for a in reg["api_actions"] if a["methods"] or a["urls"])
    for mod in sorted(action_mods):
        if not any(mod in c or c in mod for c in contract_mods):
            add("B7", "HARD", mod, "actions present, no *.contract.json",
                "Create <feature>.contract.json following 02-TEMPLATE; register in fcs.adapter contract_roots")

    # Ghost endpoints (B1)
    contract_urls = set()
    cf = Path(root) / adapter["endpoint_contract"]["file"]
    if cf.exists():
        for u in re.findall(r"[\"'](/[A-Za-z0-9_/{}$.:-]+)[\"']", cf.read_text(encoding="utf-8", errors="ignore")):
            contract_urls.add(urls_normalize(u))
    handler_urls = set(reg["handler_routes"])
    for a in reg["api_actions"]:
        for u in a["urls"]:
            if u.startswith("/") and u not in contract_urls and u not in handler_urls:
                add("B1", "CANDIDATE", a["module"], f"{a['file']} calls {u}",
                    "Verify live; if valid register in route-contract VERIFIED_MANUAL_ROUTES, else fix call site")

    # Dual impl (B2) -- exclude pure architectural layers (not features)
    layers = {"biz", "data", "dal", "service", "provider", "repo", "server", "config", "model"}
    for mod in reg["dual_impl_modules"]:
        if mod in layers:
            continue
        add("B2", "HARD", mod, "feature files exist in both CE and EE roots",
            "Pick one truth source; remove or gate the other; align CE/EE route semantics")

    # Config (B3/B4) -- B4 is per-service: service consumes JWT but has no security key
    cfg_files = {}
    for c in reg["config_keys"]:
        cfg_files.setdefault(svc_from_config_file(c["file"]), set()).add(c["key"])
    jwt_services = reg["jwt_consumer_services"]
    for svc in jwt_services:
        keys = cfg_files.get(svc, set())
        if "security" not in keys:
            add("B4", "HARD", svc, f"cmd/{svc} consumes JWT config but its config.yaml has no 'security' key (silent fallback)",
                "Add real security.authn config (fail-fast) instead of DevOnlySigningKey fallback")
        elif svc in reg.get("empty_security_services", []):
            add("B4", "HARD", svc, f"cmd/{svc} config.yaml has empty 'security' section but code reads JWT",
                "Populate real config (fail-fast) instead of silent fallback")
        elif not c["empty"] and not c["consumed"]:
            add("B3", "CANDIDATE", c["key"], f"{c['file']}: key '{c['key']}' has no Go consumer",
                "Remove key or wire a consumer; document if externally injected")

    # Locale (B5)
    loc = reg["locales"]
    ref = loc["reference"]
    ref_keys = set(loc["keys"].get(ref, []))
    for lang, keys in loc["keys"].items():
        if lang == ref:
            continue
        missing = ref_keys - set(keys)
        for k in sorted(missing):
            add("B5", "CANDIDATE", lang, f"{lang}.json missing key '{k}'",
                "Follow project i18n policy (fill if mandated, else register in deferral baseline)")

    # Acceptance (B6)
    acc = set(reg["acceptance_dirs"])
    for mod in sorted(action_mods):
        if mod not in acc and not any(mod in d or d in mod for d in acc):
            add("B6", "CANDIDATE", mod, "actions present, no matching acceptance dir",
                "Add tests/acceptance/<module>/ with real wire/DOM assertions")

    return breaks


def build(root, adapter_path):
    adapter = load_json(adapter_path)
    ec = adapter["enumeration"]
    global ROOT_NORM, API_PREFIX
    ROOT_NORM = ec["normalize"]
    API_PREFIX = adapter.get("endpoint_contract", {}).get("prefix", "")

    config_keys, empty_security_services = e6_config(root, ec["configs"])
    reg = {
        "generator": "ENG-FCL-ENUM v1.0.0",
        "project": adapter.get("project", "unknown"),
        "routes": e1_routes(root, ec["routes"]),
        "api_actions": e2_api_actions(root, ec["api_actions"]),
        "proto": e3_proto(root, ec["proto_rpcs"]),
        "handler_routes": e4_handlers(root, ec["handlers"]),
        "entities": e5_entities(root, ec["entities"]),
        "config_keys": config_keys,
        "empty_security_services": empty_security_services,
        "jwt_consumer_services": e6_jwt_services(root, ec["configs"]),
        "locales": e7_locales(root, ec["locales"]),
        "acceptance_dirs": e_acceptance(root, ec["acceptance"]),
        "dual_impl_modules": e_dual_impl(root, ec["dual_impl"]),
    }
    reg["breaks"] = detect_breaks(reg, adapter, root)

    by_rule = defaultdict(int)
    by_level = defaultdict(int)
    for b in reg["breaks"]:
        by_rule[b["rule"]] += 1
        by_level[b["level"]] += 1
    reg["summary"] = {
        "routes": len(reg["routes"]),
        "api_action_files": len(reg["api_actions"]),
        "proto_rpcs": len([p for p in reg["proto"] if p["rpc"]]),
        "handler_routes": len(reg["handler_routes"]),
        "entities": len(reg["entities"]),
        "config_keys": len(reg["config_keys"]),
        "breaks_by_rule": dict(by_rule),
        "breaks_by_level": dict(by_level),
    }
    return reg, adapter


def render(reg):
    s = reg["summary"]
    lines = [
        "# 功能总账（Feature Registry）",
        "",
        "> 由 `scripts/scan-features.py` 从代码自动枚举生成，非人工维护。规则见 `04-ENUMERATION.md`。",
        f"> 项目：{reg['project']} ｜ 生成器：{reg['generator']}",
        "",
        "## 1. 规模（实测枚举）",
        "",
        "| 维度 | 数量 | 枚举规则 |",
        "|---|---:|---|",
        f"| 页面入口（路由） | {s['routes']} | E1 |",
        f"| 前端动作文件 | {s['api_action_files']} | E2 |",
        f"| 后端契约动作（proto RPC） | {s['proto_rpcs']} | E3 |",
        f"| 后端实际路由 | {s['handler_routes']} | E4 |",
        f"| 数据实体 | {s['entities']} | E5 |",
        f"| 配置项 | {s['config_keys']} | E6 |",
        f"| 语言文件 | {len(reg['locales']['keys'])} | E7 |",
        "",
        "## 2. 断链清单",
        "",
        f"HARD {s['breaks_by_level'].get('HARD', 0)} ｜ CANDIDATE {s['breaks_by_level'].get('CANDIDATE', 0)}",
        "",
        "| 规则 | 级别 | 模块 | 证据 | 修复方向 |",
        "|---|---|---|---|---|",
    ]
    order = {"HARD": 0, "CANDIDATE": 1}
    for b in sorted(reg["breaks"], key=lambda x: (order[x["level"]], x["rule"], x["module"])):
        ev = b["evidence"].replace("|", "\\|")
        fix = b["suggested_fix"].replace("|", "\\|")
        lines.append(f"| {b['rule']} | {b['level']} | {b['module']} | {ev} | {fix} |")
    lines += ["", "## 3. 规则说明", "",
              "`B1` 幽灵端点 ｜ `B2` CE/EE 双实现 ｜ `B3` 配置死键 ｜ `B4` 空节被读 ｜ "
              "`B5` 文案缺失 ｜ `B6` 缺验收 ｜ `B7` 缺契约。",
              "HARD = 确证缺陷，须修；CANDIDATE = 需人工确认后登记偏差基线（棘轮，只许减不许增）。", ""]
    return "\n".join(lines)


def self_test():
    global API_PREFIX
    API_PREFIX = "/api/v1"
    N = {"drop_suffixes": ["service", "controller", "handler", "api"],
         "drop_prefixes": ["admin", "me", "public"], "plural_strip": True}
    assert norm_module("AdService", N) == "ad", norm_module("AdService", N)
    assert norm_module("adminAdsApi", N) == "ad", norm_module("adminAdsApi", N)
    assert urls_normalize("/api/v1/admin/ads/{id}") == "/admin/ads/{}"
    assert urls_normalize("/admin/ads/${id}/toggle") == "/admin/ads/{}/toggle"
    assert urls_normalize("/me/channels/$token") == "/me/channels/{}"
    secs = _config_sections("# c\nsecurity:\n  # only comment\ngateway:\n  addr: ':8080'\n")
    assert all(x.startswith("#") or not x for x in secs["security"]), secs["security"]
    assert [x for x in secs["gateway"] if x] == ["addr: ':8080'"], secs["gateway"]
    print("SELF-TEST PASS")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--adapter", default="fcs.adapter.json")
    ap.add_argument("--out-json", default="fcs.registry.json")
    ap.add_argument("--out-md", default="")
    ap.add_argument("--baseline", default="fcs.registry.baseline.json")
    ap.add_argument("--write-baseline", action="store_true",
                    help="Record current HARD breaks as the ratchet baseline")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        self_test()
        return 0

    reg, adapter = build(args.root, args.adapter)

    # Ratchet: baseline stores HARD break signatures. New HARD break => FAIL.
    def sig(b):
        return f"{b['rule']}|{b['module']}|{b['evidence']}"
    hard_sigs = set(sig(b) for b in reg["breaks"] if b["level"] == "HARD")
    baseline_path = Path(args.root) / args.baseline
    if args.write_baseline:
        baseline_path.write_text(json.dumps(sorted(hard_sigs), ensure_ascii=False, indent=2) + "\n",
                                 encoding="utf-8")
        print(f"baseline written: {baseline_path} ({len(hard_sigs)} HARD signatures)")
    elif baseline_path.exists():
        known = set(load_json(baseline_path))
        new_hard = hard_sigs - known
        fixed = known - hard_sigs
        if new_hard:
            print("FAIL: new HARD breaks not in baseline (ratchet):")
            for s in sorted(new_hard):
                print("  + " + s)
            return 1
        if fixed:
            print(f"note: {len(fixed)} baseline HARD breaks resolved; run --write-baseline to shrink")

    out_json = Path(args.root) / args.out_json
    out_json.write_text(json.dumps(reg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    out_md = args.out_md or str(Path(args.root) /
        "docs/modules/shared/engineering/feature-contract/FEATURE_REGISTRY.md")
    Path(out_md).write_text(render(reg) + "\n", encoding="utf-8")

    s = reg["summary"]
    print(f"registry: {out_json}")
    print(f"ledger:   {out_md}")
    print(f"modules scanned: routes={s['routes']} api_files={s['api_action_files']} "
          f"rpcs={s['proto_rpcs']} entities={s['entities']} config_keys={s['config_keys']}")
    print(f"breaks: HARD={s['breaks_by_level'].get('HARD', 0)} "
          f"CANDIDATE={s['breaks_by_level'].get('CANDIDATE', 0)}")
    for rule in ("B7", "B2", "B4"):
        hits = [b for b in reg["breaks"] if b["rule"] == rule]
        if hits:
            print(f"  {rule}: " + ", ".join(h["module"] for h in hits[:8]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
