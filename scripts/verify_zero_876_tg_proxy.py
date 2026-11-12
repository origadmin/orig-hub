#!/usr/bin/env python3
"""BUG-876 static gate: configuring a proxy must actually change the running TG chain.

User ruling (2026-11-11): "配置代理没有丝毫改动" — decidable != configurable != effective.
ORIG_TG_PROXY is read once at orig-tg startup; PUT must persist, restart orig-tg and
read /api/tg/diag back before claiming `tg.applied`.

BUG-935 (2026-11-12 20:03, fifth ruling) shapes the model on top of this chain:
  - Top-level `strategy = global | independent` is MUTUALLY EXCLUSIVE, default global.
  - Global: one address `[proxy].url` + one switch `[proxy].enabled` manage BOTH
    channels; per-channel settings are forbidden (PUT with them is a 400).
  - Independent: each channel picks direct / global / custom; still one address.
  - `tg/config.json proxy` is retired as a fourth source of truth.

Contract: docs/standards/interfaces.md section 2.4.

Usage:
    python scripts/verify_zero_876_tg_proxy.py
    python scripts/verify_zero_876_tg_proxy.py --self-test
"""

from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = os.path.join(ROOT, "download-engine", "crates", "orig-daemon", "src", "config.rs")
STATE = os.path.join(ROOT, "download-engine", "crates", "orig-daemon", "src", "state.rs")
ROUTES = os.path.join(ROOT, "download-engine", "crates", "orig-daemon", "src", "routes.rs")
PANEL = os.path.join(ROOT, "tauri-shell", "src", "components", "SettingsPanel.tsx")
API = os.path.join(ROOT, "tauri-shell", "src", "api", "daemon.ts")
CONTRACT = os.path.join(ROOT, "docs", "standards", "interfaces.md")
LOCALES = [
    os.path.join(ROOT, "tauri-shell", "src", "i18n", "locales", n)
    for n in ("zh-CN.json", "en-US.json")
]

CASES = []


def add(name, ok, detail=""):
    CASES.append((name, bool(ok), detail))
    return ok


def read(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def write(p, text):
    with open(p, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def run_checks(emit=True):
    CASES.clear()
    cfg, st, rt = read(CONFIG), read(STATE), read(ROUTES)
    panel, api, contract = read(PANEL), read(API), read(CONTRACT)
    zh, en = (json.loads(read(p)) for p in LOCALES)
    save = cfg.split("pub fn save_proxy", 1)[-1].split("pub fn effective_proxy", 1)[0]
    env = st.split("pub fn resolve_tg_env", 1)[-1].split("pub fn tg_data_dir", 1)[0]
    pout = rt.split("fn proxy_out", 1)[-1].split("/// GET /api/config", 1)[0]
    put = rt.split("async fn put_config_proxy", 1)[-1].split("let changed =", 1)[0]
    req = rt.split("pub struct ProxyUpdateReq", 1)[-1].split("/// BUG-876：保存后", 1)[0]

    # A — 配置模型真源
    add("A1 ProxyStrategy is the mutual-exclusive top-level source",
        "pub enum ProxyStrategy" in cfg and "Global," in cfg and "Independent," in cfg)
    add("A2 Config carries strategy + global switch + one address",
        "proxy_strategy: ProxyStrategy" in cfg
        and "global_enabled: bool" in cfg
        and "proxy_url: Option<String>" in cfg
        and "download_proxy: ProxyChannelConfig" in cfg
        and "tg_proxy: ProxyChannelConfig" in cfg)
    add("A3 default is Global / switch off / channels locked",
        "proxy_strategy: ProxyStrategy::Global," in cfg
        and "global_enabled: false," in cfg
        and "self.proxy_strategy == ProxyStrategy::Independent" in cfg)
    add("A4 save_proxy persists exactly the seven v5 keys",
        all(s in save for s in (
            'format!("strategy = ', 'format!("enabled = ',
            'format!("url = ', 'format!("dl_mode = ', 'format!("dl_url = ',
            'format!("tg_mode = ', 'format!("tg_url = '))
        and "global_enabled = " not in save
        and "global_url = " not in save)
    add("A5 env overrides strategy / switch / address",
        "ORIG_PROXY_STRATEGY" in cfg
        and "ORIG_PROXY_GLOBAL_ENABLED" in cfg
        and "ORIG_PROXY_URL" in cfg)
    add("A6 channel_url is the only per-channel value fold (Independent only)",
        "fn channel_url(" in cfg
        and "ProxyChannelMode::Global => pick_url(unified)" in cfg
        and "ProxyChannelMode::Custom => pick_url(own)" in cfg
        and cfg.count("match self.proxy_strategy") >= 4)
    add("A7 legacy v3/v4 formats migrate but never write back",
        "fn migrate_legacy_proxy" in cfg
        and 'sec.contains_key("strategy") && sec.contains_key("enabled")' in cfg
        and "global_url" in cfg)

    # B — TG 注入链
    add("B1 resolve_tg_env branches on the top-level strategy first",
        "match cfg.proxy_strategy" in env
        and "ProxyStrategy::Global =>" in env
        and "ProxyStrategy::Independent =>" in env)
    add("B2 Global switch drives both the value and its source label",
        "cfg.global_enabled" in env
        and '[proxy].url' in env
        and "download-engine.toml [proxy].url" in env)
    add("B3 Independent custom keeps source and value in the same arm",
        "[proxy].tg_url" in env and "download-engine.toml [proxy].tg_url" in env)
    add("B4 tg/config.json proxy is retired (no file.proxy fallback)",
        "file.proxy" not in env and "config.json" not in env)

    # C — 保存 / 重启 / 回读
    add("C1 request body carries strategy + globalEnabled",
        "pub strategy: Option<String>" in req
        and "pub global_enabled: Option<bool>" in req
        and "rename = \"strategy\"" in req)
    add("C2 reject per-channel writes in Global mode",
        '"per-channel proxy settings are disabled in global mode"' in put
        and "next_dl_mode_req.is_some()" in put)
    add("C3 400 happens before any cfg assignment (zero side effect)",
        put.index("return Err(") < put.index("cfg.proxy_strategy = next_strategy"))
    add("C4 before/after resolve_tg_env computed inside the same write lock",
        put.count("crate::state::resolve_tg_env(&cfg, &data_dir)") == 2
        and "let mut cfg = st.cfg_mut();" in put)
    add("C5 a changed effective proxy restarts orig-tg",
        "st.tg_restart().await" in rt and "restarted = true" in rt)
    add("C6 applied is decided by a bounded /api/tg/diag readback",
        "tg_diag_readback" in rt and '"applied": applied' in rt)
    add("C7 proxy_out emits strategy/globalEnabled/channelsEditable",
        all(s in pout for s in ('"strategy"', '"globalEnabled"', '"channelsEditable"'))
        and "cfg.download_mode_out()" in pout)
    add("C8 three illegal writes are rejected",
        "unified proxy address required when global proxy is enabled" in put
        and "custom download proxy requires downloadUrl" in put
        and "custom TG proxy requires tgUrl" in put)

    # D — 前端
    add("D1 TS contract has the strategy + switch + editable bit",
        "export type ProxyStrategy = 'global' | 'independent'" in api
        and "globalEnabled: boolean" in api
        and "channelsEditable: boolean" in api)
    add("D2 settings shows the exclusive mode picker",
        'data-testid="proxy-strategy-global"' in panel
        and 'data-testid="proxy-strategy-independent"' in panel)
    add("D3 settings locks channels in Global mode",
        'data-testid="proxy-channels-locked"' in panel
        and "{channelsEditable ? (" in panel
        and 'data-testid="global-proxy-toggle"' in panel)
    add("D4 persistProxy sends no per-channel fields in Global mode",
        "const payload: ProxyConfig = channelsEditable" in panel
        and ": { strategy: 'global', globalEnabled, proxyUrl: unified || null }" in panel)
    add("D5 save is blocked for incomplete configs",
        "globalNeedsAddress" in panel and "inheritWithoutAddress" in panel)
    add("D6 both locales carry the exclusive-mode strings",
        all(k in zh and k in en for k in (
            "proxy.strategy.global", "proxy.strategy.independent",
            "proxy.channels.locked", "proxy.globalToggle")))

    # E — 契约文档
    add("E1 interfaces.md 2.4 states the exclusive top-level model",
        "互斥排他" in contract and "禁止各通道单独配置" in contract
        and "全局模式" in contract)
    add("E2 endpoint table documents the new body",
        "{strategy, globalEnabled, proxyUrl, downloadMode, downloadUrl, tgMode, tgUrl}" in contract)

    if emit:
        for name, ok, _ in CASES:
            print(("PASS  " if ok else "FAIL  ") + name)
    return all(ok for _, ok, _ in CASES)


MUTATIONS = [
    ("remove the top-level strategy enum", CONFIG, "pub enum ProxyStrategy", "pub enum RemovedStrategy"),
    ("default back to Independent", CONFIG,
     "proxy_strategy: ProxyStrategy::Global,", "proxy_strategy: ProxyStrategy::Independent,"),
    ("stop persisting the strategy key", CONFIG, 'format!("strategy = ', 'format!("removed = '),
    ("let Global mode read tg_proxy.mode", STATE,
     "match cfg.proxy_strategy", "match ProxyStrategy::Independent // mutated"),
    ("delete the per-channel 400 guard", ROUTES,
     '"per-channel proxy settings are disabled in global mode"', '"oops"'),
    ("remove the restart after saving", ROUTES, "st.tg_restart().await", "/* no restart */"),
    ("drop the channelsEditable bit", ROUTES, '"channelsEditable"', '"removedBit"'),
]


def self_test():
    if not run_checks(emit=False):
        print("SELF-TEST FAIL  baseline is not green")
        return False
    ok = True
    for name, path, old, new in MUTATIONS:
        text = read(path)
        if old not in text:
            print(f"SELF-TEST FAIL  mutation did not apply: {name}")
            ok = False
            continue
        # 还原时连 mtime 一起还原：交付门禁用 mtime 判陈旧，自测不得把源码「变新」。
        st = os.stat(path)
        try:
            # 全量替换：同一符号在多处出现时，只换第一处会让判据仍命中别处 ⇒ 假绿。
            write(path, text.replace(old, new))
            broke = not run_checks(emit=False)
        finally:
            write(path, text)
            os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
        print(f"SELF-TEST {'PASS' if broke else 'FAIL'}  {name} -> at least one gate turns red")
        ok &= broke
    ok &= run_checks(emit=False)
    print("SELF-TEST:", "PASS" if ok else "FAIL")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return 0 if self_test() else 1
    good = run_checks()
    passed = sum(1 for _, ok, _ in CASES if ok)
    print(f"\nBUG-876 TG PROXY CHAIN: {passed}/{len(CASES)} PASS")
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
