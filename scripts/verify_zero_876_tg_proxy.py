#!/usr/bin/env python3
"""BUG-876 static gate: configuring a proxy must actually change the running TG chain.

User ruling (2026-11-11):
    "速度上不去是没有配置代理. 细化代理仍然未实现,配置代理没有丝毫改动."

BUG-920 made the transfer path *decidable* (proxy_mode / proxy_source /
proxy_endpoint). It did NOT make proxy configuration *effective*: ORIG_TG_PROXY is
read once at orig-tg startup, and the old PUT /api/config/proxy only rewrote
download-engine.toml without restarting anything. This gate asserts the whole
chain: config -> resolve_tg_env -> save -> restart -> /api/tg/diag readback -> UI.

Contract: docs/standards/interfaces.md section 2.4.

Usage:
    python scripts/verify_zero_876_tg_proxy.py
    python scripts/verify_zero_876_tg_proxy.py --self-test
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

CONFIG_RS = "download-engine/crates/orig-daemon/src/config.rs"
STATE_RS = "download-engine/crates/orig-daemon/src/state.rs"
ROUTES_RS = "download-engine/crates/orig-daemon/src/routes.rs"
DAEMON_TS = "tauri-shell/src/api/daemon.ts"
PANEL_TSX = "tauri-shell/src/components/SettingsPanel.tsx"
ZH_JSON = "tauri-shell/src/i18n/locales/zh-CN.json"
EN_JSON = "tauri-shell/src/i18n/locales/en-US.json"
INTERFACES_MD = "docs/standards/interfaces.md"

TG_KEYS = [
    "proxy.tg.heading",
    "proxy.tg.badge",
    "proxy.tg.sub",
    "proxy.tg.inherit",
    "proxy.tg.inherit.desc",
    "proxy.tg.direct",
    "proxy.tg.direct.desc",
    "proxy.tg.custom",
    "proxy.tg.custom.desc",
    "proxy.tg.addrPlaceholder",
    "proxy.tg.effective",
    "proxy.tg.source",
    "proxy.tg.none",
    "proxy.tg.applied",
    "proxy.tg.notApplied",
    "proxy.tg.nextStart",
]


class Sources:
    """Read-only view of the tree, with in-memory overrides for self-test."""

    def __init__(self, overrides: dict[str, str] | None = None):
        self.overrides = overrides or {}

    def text(self, rel: str) -> str:
        if rel in self.overrides:
            return self.overrides[rel]
        p = ROOT / rel
        return p.read_text(encoding="utf-8") if p.exists() else ""


def strip_rust_comments(text: str) -> str:
    """Blank out // and /* */ comments but keep offset/line structure intact.

    Only double quotes are treated as string delimiters: Rust lifetimes ('_) and
    char literals would otherwise open a never-closing 'string' and swallow code.
    """
    out = list(text)
    i, n = 0, len(text)
    state = "code"
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if state == "code":
            if c == '"':
                state = "str"
            elif c == "/" and nxt == "/":
                state = "line"
                out[i] = out[i + 1] = " "
                i += 1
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
            elif c == '"':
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


def rust_fn_body(code: str, signature: str) -> str:
    """Extract one Rust fn body by brace balancing on comment-free source."""
    start = code.find(signature)
    if start < 0:
        return ""
    brace = code.find("{", start)
    if brace < 0:
        return ""
    depth = 0
    for j in range(brace, len(code)):
        if code[j] == "{":
            depth += 1
        elif code[j] == "}":
            depth -= 1
            if depth == 0:
                return code[brace : j + 1]
    return ""


def check(src: Sources) -> list[tuple[str, bool, str]]:
    cfg = strip_rust_comments(src.text(CONFIG_RS))
    state = strip_rust_comments(src.text(STATE_RS))
    routes = strip_rust_comments(src.text(ROUTES_RS))
    daemon_ts = src.text(DAEMON_TS)
    panel = src.text(PANEL_TSX)
    specs = src.text(INTERFACES_MD)
    put = rust_fn_body(routes, "async fn put_config_proxy(")
    resolve = rust_fn_body(state, "pub fn resolve_tg_env(")
    save_proxy = rust_fn_body(cfg, "pub fn save_proxy(")
    results: list[tuple[str, bool, str]] = []

    def add(name: str, ok: bool, detail: str) -> None:
        results.append((name, bool(ok), detail))

    # ---- A. Configuration is a single, persistent source of truth ----
    add(
        "A1 TgProxyMode has three explicit modes",
        all(
            s in cfg
            for s in (
                "pub enum TgProxyMode",
                "Inherit",
                "Direct,",
                "Custom,",
                "fn as_str",
                "fn parse",
            )
        ),
        "enum + as_str/parse must enumerate inherit/direct/custom",
    )
    add(
        "A2 Config owns tg_proxy with an explicit default",
        "pub tg_proxy: TgProxyConfig" in cfg
        and "tg_proxy: TgProxyConfig::default()" in cfg,
        "Config.tg_proxy must exist and default to Inherit",
    )
    add(
        "A3 [proxy] load reads tg_mode and tg_url",
        'sec.get("tg_mode")' in cfg and 'sec.get("tg_url")' in cfg,
        "both dedicated keys must be parsed from the same [proxy] section",
    )
    add(
        "A4 save_proxy persists both dedicated keys",
        'tg_mode = ' in save_proxy and 'tg_url = ' in save_proxy,
        "one write point must rewrite the whole [proxy] section",
    )
    add(
        "A5 headless env overrides exist",
        "ORIG_PROXY_TG_MODE" in cfg and "ORIG_PROXY_TG_URL" in cfg,
        "container deployments must be able to set the TG channel too",
    )

    # ---- B. Resolution must really change the injected value ----
    add(
        "B1 resolve_tg_env branches on the dedicated mode",
        "match cfg.tg_proxy.mode" in resolve and len(resolve) > 0,
        "the old code branched only on cfg.proxy.mode",
    )
    add(
        "B2 direct is a hard no-proxy branch",
        re.search(r"TgProxyMode::Direct\s*=>\s*\(None,\s*None\)", resolve) is not None,
        "direct must ignore both [proxy] and tg/config.json",
    )
    add(
        "B3 custom uses the dedicated url and labels it",
        "cfg.tg_proxy.url" in resolve
        and "download-engine.toml [proxy].tg_url" in resolve,
        "value and source label must come from the same branch",
    )
    add(
        "B4 inherit preserves legacy HTTP/config.json behaviour",
        "file.proxy.clone()" in resolve
        and "download-engine.toml [proxy].url" in resolve,
        "upgrading an old toml must not silently change behaviour",
    )
    add(
        "B5 resolve_tg_env has exactly one definition",
        state.count("pub fn resolve_tg_env(") == 1,
        "a second resolver would split the single state point",
    )

    # ---- C. Save must restart the process and read the result back ----
    add(
        "C1 request body has optional TG fields",
        all(
            s in routes
            for s in ('rename = "tgMode"', 'rename = "tgUrl"', "pub tg_mode", "pub tg_url")
        )
        and routes.count("#[serde(default, rename = \"tg") >= 2,
        "legacy clients that send only mode/url must not reset TG settings",
    )
    add(
        "C2 effective proxy is computed before AND after the mutation",
        put.count("resolve_tg_env(") >= 2,
        "comparing stale values makes the changed flag a permanent green assertion",
    )
    before_pos = put.find("let before = ")
    after_pos = put.find("let after = ")
    save_pos = put.find("save_proxy(")
    add(
        "C3 before/after/save happen inside the same write lock",
        0 <= before_pos < after_pos < save_pos,
        "persisting outside the lock lets a concurrent save falsify the comparison",
    )
    add(
        "C4 a changed effective proxy restarts orig-tg",
        "changed && snapshot.tg_enabled && running_before" in put
        and "st.tg_restart().await" in put,
        "ORIG_TG_PROXY is read only at spawn; saving config alone changes nothing",
    )
    add(
        "C5 applied is decided by a bounded /api/tg/diag readback",
        "tg_diag_readback(&st).await" in put
        and '"applied": applied' in put
        and "let ok = rm == expected_mode && rs == expected_source;" in put,
        "save success must never be displayed as 'applied'",
    )
    add(
        "C6 the response exposes the honest apply result",
        all(
            s in put
            for s in (
                '"runningBefore": running_before',
                '"restarted": restarted',
                '"applyError": apply_error',
                '"expectedSource": expected_source',
            )
        ),
        "not-running / restart-failed / readback-mismatch must be distinguishable",
    )
    add(
        "C7 proxy_out is the one shared serializer",
        routes.count("proxy_out(") >= 4
        and "proxy_out(&snapshot, Some(&after))" in put
        and '"proxy": proxy,' in routes
        and '"proxy": proxy_out(&cfg, None)' in routes,
        "GET config, PUT proxy and GET defaults must not each build their own view",
    )
    reject_pos = put.find('"custom TG proxy requires tgUrl"')
    assign_pos = put.find("cfg.proxy.mode = mode")
    add(
        "C8 a rejected write leaves zero mutation in memory",
        0 <= reject_pos < assign_pos
        and "let next_tg_mode = tg_mode.unwrap_or(cfg.tg_proxy.mode);" in put
        and "None => cfg.tg_proxy.url.clone()" in put,
        "live stack 59/62 caught a half-written config after a 400: process kept the old proxy while memory lost tg_url",
    )

    # ---- D. Frontend is a first-class, honest control surface ----
    add(
        "D1 API types cover the dedicated channel and apply result",
        all(
            s in daemon_ts
            for s in (
                "export type TgProxyMode",
                "export interface ProxyView",
                "export interface ProxyApplyResult",
                "tg: ProxyApplyResult",
            )
        ),
        "the UI must be able to read tg.applied, not just 'saved'",
    )
    add(
        "D2 SettingsPanel renders the two independent switches + effective/apply readouts",
        all(
            s in panel
            for s in (
                'data-testid="tg-proxy-section"',
                "testId: 'download-proxy-on'",
                "testId: 'download-proxy-off'",
                "testId: 'tg-proxy-on'",
                "testId: 'tg-proxy-off'",
                'data-testid="tg-proxy-effective"',
                'data-testid="tg-proxy-apply-result"',
                "data-applied={tgApply.applied}",
            )
        ),
        "BUG-935 二次裁定（2026-11-12）取代 BUG-876 的三档 TG UI：一个地址 + "
        "下载/TG 两个独立开关，但有效值/生效回读仍须是一等公民",
    )
    persist = rust_fn_body(panel, "const persistProxy = async ()")
    # TS brace balancing works here: template literals are absent in this function.
    add(
        "D3 persistProxy writes both channels and stores the readback",
        all(
            s in persist
            for s in (
                "mode: downloadProxyOn ? 'custom' : 'direct'",
                "tgMode: tgProxyOn ? 'custom' : 'direct'",
                "tgUrl: tgProxyOn ? url : ''",
                "setTgApply(res.tg)",
                "setTgEffective(res.proxy.tgEffective)",
            )
        ),
        "saving either side must not wipe the other; UI must show tg.applied",
    )
    save_btn = panel[
        max(0, panel.find('data-testid="proxy-save-apply"') - 400) : panel.find(
            'data-testid="proxy-save-apply"'
        )
        + 1200
    ]
    add(
        "D4 save is reachable for non-custom HTTP modes",
        'data-testid="proxy-save-apply"' in save_btn
        and "proxyMode !== 'custom'" not in save_btn
        # BUG-935：唯一的禁用条件必须是「开了代理却没地址」；全直连时必须可保存，
        # 否则用户改不回 direct —— 这正是 BUG-876 的原始病灶。
        and "proxyBusy || (globalProxyOn && !proxyUrl.trim())" in save_btn,
        "the old disabled rule made 'direct'/'system' impossible to save at all",
    )
    locales_ok = True
    for rel in (ZH_JSON, EN_JSON):
        try:
            data = json.loads(src.text(rel))
        except Exception:
            locales_ok = False
            break
        if any(k not in data for k in TG_KEYS):
            locales_ok = False
    add("D5 both locales carry the dedicated proxy strings", locales_ok, "zh-CN + en-US flat keys")
    add(
        "D6 proxy.note no longer claims HTTP-only",
        "仅作用于 HTTP(S) 下载" not in src.text(ZH_JSON)
        and "applies only to HTTP(S) downloads" not in src.text(EN_JSON),
        "the old note told users TG was unaffected, which was the bug",
    )

    # ---- E. Spec is the contract, not a bystander ----
    add(
        "E1 interfaces.md section 2.4 states the effective-chain rules",
        "### 2.4 代理配置必须真生效（BUG-876）" in specs
        and "tg_mode" in specs
        and "tg.applied" in specs
        and "AppState::tg_restart()" in specs,
        "three modes, restart, readback and legacy compatibility must be written down",
    )
    add(
        "E2 the endpoint table documents the new body/response",
        "body `{mode,url,tgMode,tgUrl}`" in specs,
        "the config/proxy row must not still describe the old save-only behaviour",
    )
    return results


def self_test() -> int:
    """Reverse falsification: reintroduce a defect and require the gate to FAIL."""
    base = Sources()
    baseline = check(base)
    if not all(ok for _, ok, _ in baseline):
        print("SELF-TEST ABORT: baseline gate is not green")
        for name, ok, detail in baseline:
            if not ok:
                print(f"  baseline FAIL: {name} :: {detail}")
        return 1

    mutations = [
        (
            "remove the restart after saving",
            {
                ROUTES_RS: base.text(ROUTES_RS).replace(
                    "match st.tg_restart().await {",
                    "match st.tg_is_running().await {",
                    1,
                )
            },
            "C4",
        ),
        (
            "make direct fall back to tg/config.json again",
            {
                STATE_RS: base.text(STATE_RS).replace(
                    "TgProxyMode::Direct => (None, None),",
                    "TgProxyMode::Direct => (file.proxy.clone(), None),",
                    1,
                )
            },
            "B2",
        ),
        (
            "stop persisting tg_mode",
            {
                CONFIG_RS: base.text(CONFIG_RS).replace(
                    'out.push_str(&format!("tg_mode = \\"{}\\"\\n", self.tg_proxy.mode.as_str()));',
                    "",
                    1,
                )
            },
            "A4",
        ),
        (
            "restore the disabled save button",
            {
                PANEL_TSX: base.text(PANEL_TSX).replace(
                    "proxyBusy || (globalProxyOn && !proxyUrl.trim())",
                    "proxyBusy || !globalProxyOn || !proxyUrl.trim()",
                    1,
                )
            },
            "D4",
        ),
        (
            "stop sending the dedicated mode",
            {
                PANEL_TSX: base.text(PANEL_TSX).replace(
                    "tgMode: tgProxyOn ? 'custom' : 'direct',", "", 1
                )
            },
            "D3",
        ),
        (
            "drop the diag readback",
            {
                ROUTES_RS: base.text(ROUTES_RS).replace(
                    "tg_diag_readback(&st).await", "None", 1
                )
            },
            "C5",
        ),
        (
            "restore the half-written config on a 400",
            {
                ROUTES_RS: base.text(ROUTES_RS)
                .replace(
                    "        let next_tg_mode = tg_mode.unwrap_or(cfg.tg_proxy.mode);\n"
                    "        let next_tg_url = match &tg_url {\n"
                    "            Some(u) => u.clone(),\n"
                    "            None => cfg.tg_proxy.url.clone(),\n"
                    "        };\n"
                    "        if next_tg_mode == crate::config::TgProxyMode::Custom && next_tg_url.is_none() {\n"
                    "            return Err((\n"
                    "                StatusCode::BAD_REQUEST,\n"
                    '                "custom TG proxy requires tgUrl".into(),\n'
                    "            ));\n"
                    "        }\n",
                    "",
                    1,
                )
                .replace(
                    "        let after = crate::state::resolve_tg_env(&cfg, &data_dir);",
                    "        if cfg.tg_proxy.mode == crate::config::TgProxyMode::Custom\n"
                    "            && cfg.tg_proxy.url.is_none()\n"
                    "        {\n"
                    "            return Err((\n"
                    "                StatusCode::BAD_REQUEST,\n"
                    '                "custom TG proxy requires tgUrl".into(),\n'
                    "            ));\n"
                    "        }\n"
                    "        let after = crate::state::resolve_tg_env(&cfg, &data_dir);",
                    1,
                )
            },
            "C8",
        ),
    ]
    failed = 0
    for label, overrides, expect in mutations:
        if all(v == base.text(k) for k, v in overrides.items()):
            print(f"SELF-TEST FAIL  {label}: mutation did not apply")
            failed += 1
            continue
        offenders = [name for name, ok, _ in check(Sources(overrides)) if not ok]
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
    results = check(Sources())
    for name, ok, detail in results:
        print(f"{'PASS' if ok else 'FAIL'}  {name} :: {detail}")
    bad = [name for name, ok, _ in results if not ok]
    print(f"\nBUG-876 TG PROXY CHAIN: {len(results) - len(bad)}/{len(results)} PASS")
    if bad:
        print("FAILED: " + ", ".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
