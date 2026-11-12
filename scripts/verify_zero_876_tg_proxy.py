#!/usr/bin/env python3
"""BUG-876 static gate: configuring a proxy must actually change the running TG chain.

User ruling (2026-11-11):
    "速度上不去是没有配置代理. 细化代理仍然未实现,配置代理没有丝毫改动."

BUG-920 made the transfer path *decidable* (proxy_mode / proxy_source /
proxy_endpoint). It did NOT make proxy configuration *effective*: ORIG_TG_PROXY is
read once at orig-tg startup, and the old PUT /api/config/proxy only rewrote
download-engine.toml without restarting anything. This gate asserts the whole
chain: config -> resolve_tg_env -> save -> restart -> /api/tg/diag readback -> UI.

BUG-935 (2026-11-12, fourth ruling) re-shaped the *model* on top of this chain:
  - There is exactly ONE unified proxy address `[proxy].url`.
  - Each channel (downloads / Telegram) picks one of three mutually exclusive
    modes: direct, global (inherit that one address), custom (its own address).
  - The top-level Global/Independent strategy switch was removed: it forced users
    to copy one address twice for the common "TG needs a proxy, plain downloads
    do not" case. `resolve_tg_env` now branches on `cfg.tg_proxy.mode` only.

Contract: docs/standards/interfaces.md section 2.4.

Usage:
    python scripts/verify_zero_876_tg_proxy.py
    python scripts/verify_zero_876_tg_proxy.py --self-test
"""

from __future__ import annotations

import argparse
import json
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
    "proxy.addr.heading",
    "proxy.addr.sub",
    "proxy.addr.noAddress",
    "proxy.global",
    "proxy.global.desc",
    "proxy.custom",
    "proxy.custom.desc",
    "proxy.direct",
    "proxy.direct.desc",
    "proxy.dl.heading",
    "proxy.dl.sub",
    "proxy.dl.effective",
    "proxy.tg.heading",
    "proxy.tg.sub",
    "proxy.tg.effective",
    "proxy.tg.source",
    "proxy.tg.none",
    "proxy.tg.applied",
    "proxy.tg.notApplied",
    "proxy.tg.nextStart",
]

OLD_KEYS = [
    "proxy.strategy.heading",
    "proxy.strategy.global",
    "proxy.strategy.independent",
    "proxy.global.heading",
    "proxy.global.on",
    "proxy.global.off",
    "proxy.users.heading",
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

    # ---- A. Configuration carries one address + three channel modes ----
    add(
        "A1 ProxyChannelMode enumerates exactly three exclusive modes",
        all(
            s in cfg
            for s in (
                "pub enum ProxyChannelMode",
                "Direct,",
                "Global,",
                "Custom,",
                "fn as_str",
                "fn parse",
            )
        )
        and "ProxyStrategy" not in cfg.replace("为什么删掉 `ProxyStrategy`", ""),
        "direct / global / custom; the top-level strategy enum must be gone",
    )
    add(
        "A2 Config owns one unified address + two channel configs",
        all(
            s in cfg
            for s in (
                "pub proxy_url: Option<String>",
                "pub download_proxy: ProxyChannelConfig",
                "pub tg_proxy: ProxyChannelConfig",
                "proxy_url: None",
            )
        )
        and "pub global_proxy_enabled" not in cfg,
        "no master switch; each channel carries its own mode + optional own url",
    )
    add(
        "A3 [proxy] load reads the five new keys and migrates legacy ones",
        all(
            s in cfg
            for s in (
                'sec.get("url")',
                'sec.get("dl_mode")',
                'sec.get("dl_url")',
                'sec.get("tg_mode")',
                'sec.get("tg_url")',
                "fn migrate_legacy_proxy(",
                'get("strategy")',
            )
        ),
        "one section, one parser; old strategy/global_enabled only read for migration",
    )
    add(
        "A4 save_proxy persists exactly the five new keys",
        all(
            s in save_proxy
            for s in (
                'format!("url = ',
                'format!("dl_mode = ',
                'format!("dl_url = ',
                'format!("tg_mode = ',
                'format!("tg_url = ',
            )
        )
        and "strategy = " not in save_proxy
        and "global_enabled = " not in save_proxy,
        "one write point rewrites the whole [proxy] section; legacy keys never written back",
    )
    add(
        "A5 headless env overrides exist for every channel",
        all(
            s in cfg
            for s in (
                "ORIG_PROXY_URL",
                "ORIG_PROXY_DL_MODE",
                "ORIG_PROXY_DL_URL",
                "ORIG_PROXY_TG_MODE",
                "ORIG_PROXY_TG_URL",
            )
        ),
        "container deployments must configure the unified address and both modes",
    )
    add(
        "A6 channel_url is the single value resolver for both channels",
        "fn channel_url(" in cfg
        and "channel_url(self.download_proxy.mode" in cfg
        and "channel_url(self.tg_proxy.mode" in cfg
        and "ProxyChannelMode::Global => pick(unified)" in cfg
        and "ProxyChannelMode::Custom => pick(own)" in cfg,
        "one channel can never read two sources at once",
    )

    # ---- B. Resolution really changes the injected value ----
    add(
        "B1 resolve_tg_env branches on the channel mode (no strategy)",
        "match cfg.tg_proxy.mode {" in resolve
        and "ProxyChannelMode::Direct => (None, None)" in resolve
        and "ProxyChannelMode::Global =>" in resolve
        and "ProxyChannelMode::Custom =>" in resolve
        and "proxy_strategy" not in resolve,
        "three exclusive branches, no top-level switch",
    )
    add(
        "B2 global inherits the unified address and labels it truthfully",
        "match non_empty(&cfg.proxy_url)" in resolve
        and "download-engine.toml [proxy].url" in resolve
        and "file.proxy.clone()" not in resolve
        and "tg/config.json" not in resolve,
        "no fourth source; the retired tg/config.json proxy must never be read",
    )
    add(
        "B3 custom reads its own address and labels it truthfully",
        "match non_empty(&cfg.tg_proxy.url)" in resolve
        and "download-engine.toml [proxy].tg_url" in resolve,
        "a value from tg_url must never be labelled as the unified address",
    )
    add(
        "B4 resolve_tg_env has exactly one definition",
        state.count("pub fn resolve_tg_env(") == 1,
        "a second resolver would split the single state point",
    )

    # ---- C. Save must restart the process and read the result back ----
    add(
        "C1 request body carries the five new fields",
        all(
            s in routes
            for s in (
                'rename = "proxyUrl"',
                'rename = "downloadMode"',
                'rename = "downloadUrl"',
                'rename = "tgMode"',
                'rename = "tgUrl"',
                "pub proxy_url: Option<String>",
                "pub download_mode: Option<String>",
            )
        )
        and 'rename = "strategy"' not in routes
        and "pub global_enabled" not in routes,
        "the old strategy/global_enabled fields must not come back",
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
        and '"proxy": proxy_out(&cfg, None)' in routes
        and '"downloadEffective": cfg.effective_download_url()' in routes,
        "GET config, PUT proxy and GET defaults must not each build their own view",
    )
    reject_pos = put.find("custom TG proxy requires tgUrl")
    assign_pos = put.find("cfg.proxy_url = next_unified")
    add(
        "C8 a rejected write leaves zero mutation in memory",
        0 <= reject_pos < assign_pos
        and "unified proxy address required when a channel inherits it" in put
        and "custom download proxy requires downloadUrl" in put
        and "let next_unified = match next_unified_req" in put,
        "the 400 must be decided before any cfg field is assigned",
    )

    # ---- D. Frontend is a first-class, honest control surface ----
    add(
        "D1 API types describe one address + three channel modes",
        all(
            s in daemon_ts
            for s in (
                "export type ProxyChannelMode = 'direct' | 'global' | 'custom'",
                "export interface ProxyView",
                "export interface ProxyApplyResult",
                "proxyUrl: string | null",
                "downloadMode: ProxyChannelMode",
                "downloadEffective: string | null",
                "tg: ProxyApplyResult",
            )
        )
        and "TgProxyMode" not in daemon_ts
        and "globalEnabled" not in daemon_ts,
        "the UI must read the engine's three modes, not a saved flag",
    )
    add(
        "D2 SettingsPanel renders one address + two three-way channel pickers",
        all(
            s in panel
            for s in (
                'data-testid="proxy-address-section"',
                'data-testid="proxy-address-url"',
                'data-testid="proxy-effective-section"',
                'data-testid="tg-proxy-effective"',
                'data-testid="tg-proxy-apply-result"',
                "data-applied={tgApply.applied}",
                "function ChannelProxyPicker(",
                'testid="download-proxy"',
                'testid="tg-proxy"',
                "data-testid={`${testid}-section`}",
                "data-testid={`${testid}-${opt.value}`}",
                "data-testid={`${testid}-custom-url`}",
                "{ value: 'direct'",
                "{ value: 'global'",
                "{ value: 'custom'",
            )
        )
        and 'data-testid="proxy-strategy-section"' not in panel
        and "proxyStrategy" not in panel,
        "no top-level strategy buttons; both channels share one picker implementation",
    )
    persist = rust_fn_body(panel, "const persistProxy = async ()")
    add(
        "D3 persistProxy writes all five fields and stores the readback",
        all(
            s in persist
            for s in (
                "proxyUrl: unified || null",
                "downloadMode: downloadProxyMode",
                "downloadUrl: downloadProxyUrl.trim() || null",
                "tgMode: tgProxyMode",
                "tgUrl: tgProxyUrl.trim() || null",
                "setDownloadEffective(res.proxy.downloadEffective)",
                "setTgEffective(res.proxy.tgEffective)",
                "setTgApply(res.tg)",
            )
        ),
        "saving either channel must not wipe the other; UI shows the engine readback",
    )
    save_btn = panel[
        max(0, panel.find('data-testid="proxy-save-apply"') - 400) : panel.find(
            'data-testid="proxy-save-apply"'
        )
        + 1200
    ]
    add(
        "D4 save is reachable for a complete config, blocked for an incomplete one",
        'data-testid="proxy-save-apply"' in save_btn
        and "inheritWithoutAddress ||" in save_btn
        and "(downloadProxyMode === 'custom' && !downloadProxyUrl.trim())" in save_btn
        and "(tgProxyMode === 'custom' && !tgProxyUrl.trim())" in save_btn
        and "globalEnabledWithoutAddress" not in save_btn,
        "global without an address / custom without its own url must be unsavable",
    )
    locales_ok = True
    for rel in (ZH_JSON, EN_JSON):
        try:
            data = json.loads(src.text(rel))
        except Exception:
            locales_ok = False
            break
        if any(k not in data for k in TG_KEYS) or any(k in data for k in OLD_KEYS):
            locales_ok = False
    add("D5 both locales carry the three-mode strings and no strategy leftovers",
        locales_ok, "zh-CN + en-US flat keys")
    add(
        "D6 the notes no longer describe the removed top-level strategy",
        "全局与独立两种模式互斥" not in src.text(ZH_JSON)
        and "Two mutually exclusive modes" not in src.text(EN_JSON)
        and "全局模式一份地址" not in src.text(ZH_JSON),
        "stale notes would re-teach the rejected model",
    )

    # ---- E. Spec is the contract, not a bystander ----
    add(
        "E1 interfaces.md section 2.4 states the one-address/three-mode rules",
        "### 2.4 代理配置必须真生效（BUG-876）" in specs
        and "一份统一地址 + 每个通道三档互斥" in specs
        and "tg.applied" in specs
        and "AppState::tg_restart()" in specs
        and "全局与独立互斥" not in specs,
        "single address, three modes, restart and readback must be written down",
    )
    add(
        "E2 the endpoint table documents the new body",
        "body `{proxyUrl,downloadMode,downloadUrl,tgMode,tgUrl}`" in specs
        and "body `{strategy,global_enabled,globalUrl,mode,url,tgMode,tgUrl}`" not in specs,
        "the config/proxy row must describe the current wire",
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
            "let global mode fall back to the channel's own address (hybrid)",
            {
                STATE_RS: base.text(STATE_RS).replace(
                    "match non_empty(&cfg.proxy_url)",
                    "match non_empty(&cfg.tg_proxy.url)",
                    1,
                )
            },
            "B2",
        ),
        (
            "stop persisting dl_mode",
            {
                CONFIG_RS: base.text(CONFIG_RS).replace(
                    'out.push_str(&format!("dl_mode = ',
                    'out.push_str(&format!("legacy_dl_mode = ',
                    1,
                )
            },
            "A4",
        ),
        (
            "remove the inherit-without-address save guard",
            {
                PANEL_TSX: base.text(PANEL_TSX).replace(
                    "inheritWithoutAddress", "", -1
                )
            },
            "D4",
        ),
        (
            "stop sending the TG channel url",
            {
                PANEL_TSX: base.text(PANEL_TSX).replace(
                    "tgUrl: tgProxyUrl.trim() || null,", "", 1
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
            "delete the 400 guard so a half-written config can survive",
            {
                ROUTES_RS: base.text(ROUTES_RS).replace(
                    '"custom TG proxy requires tgUrl".into(),', "", 1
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
