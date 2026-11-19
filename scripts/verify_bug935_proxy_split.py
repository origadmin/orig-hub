#!/usr/bin/env python3
# verify_bug935_proxy_split.py
#
# BUG-935 验收（**顶层全局 ⇄ 独立互斥排他**，用户 2026-11-12 20:03 第五次裁定）。
#
# 用户原话：「分为全局和独立配置,全局就是禁止各个插件单独配置. 两者是排他的」
#           「怎么还每个都要选使用统一地址」「我也没开独立代理啊? 到底是独立还是全局统一?」
#
# 模型（唯一）：
#   - 顶层 `strategy = global | independent` 互斥，缺省 global，界面必须显式显示当前态。
#   - Global：一份 `proxyUrl` + 一个总开关 `globalEnabled`。开 ⇒ 下载/插件与 TG
#     统一走该地址；关 ⇒ 统一直连。**禁止各通道单独配置**：PUT 携带 per-channel
#     字段恒 400，UI 通道区结构性锁定。
#   - Independent：才允许每条通道 direct（直连）/ global（使用统一地址 = 开代理）/
#     custom（本通道特立独行，罕见）三档互斥，无混合回落。
#   - 统一地址全应用唯一；`tg/config.json proxy` 退役；v3/v4 存量只迁移不写回。
#
# 前四版错因：把「独立模式内部三档」误当成整个模型、删掉顶层排他。
#
# 断言组：
#   A. 真实运行栈（daemon 19786）：顶层互斥 wire + 全局接管 + 独立三档 + 400 零副作用 + 自清。
#   B. 静态门：后端真源 / 拒绝路径 / UI 模式二选一与通道锁定 / 前端 wire / 文案 / 契约。
#   C. --self-test：装回旧实现，对应判据必须 FAIL（证明断言有牙，不恒绿）。

import json
import os
import sys
import urllib.error
import urllib.request

BUG = "BUG-935"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.environ.get("ORIG_DAEMON_BASE", "http://127.0.0.1:19786")
CONFIG = os.path.join(REPO_ROOT, "download-engine", "crates", "orig-daemon", "src", "config.rs")
STATE = os.path.join(REPO_ROOT, "download-engine", "crates", "orig-daemon", "src", "state.rs")
ROUTES = os.path.join(REPO_ROOT, "download-engine", "crates", "orig-daemon", "src", "routes.rs")
PANEL = os.path.join(REPO_ROOT, "tauri-shell", "src", "components", "SettingsPanel.tsx")
ADD_DIALOG = os.path.join(REPO_ROOT, "tauri-shell", "src", "domains", "download", "AddDownloadDialog.tsx")
DETAIL = os.path.join(REPO_ROOT, "tauri-shell", "src", "domains", "download", "DownloadDetailSheet.tsx")
API = os.path.join(REPO_ROOT, "tauri-shell", "src", "api", "daemon.ts")
CONTRACT = os.path.join(REPO_ROOT, "docs", "standards", "interfaces.md")
LOCALES = [
    os.path.join(REPO_ROOT, "tauri-shell", "src", "i18n", "locales", n)
    for n in ("zh-CN.json", "en-US.json")
]

results = []
UNIFIED = "http://127.0.0.1:7897"
DL_OWN = "http://127.0.0.1:7898"
TG_OWN = "socks5://127.0.0.1:1080"
FIELDS = (
    "strategy", "globalEnabled", "channelsEditable", "proxyUrl",
    "downloadMode", "downloadUrl", "tgMode", "tgUrl",
    "downloadEffective", "tgEffective", "tgSource",
)


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f"  :: {detail}" if detail else ""))
    return ok


def http(method, path, body=None, timeout=8):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        return r.status, (json.loads(raw) if raw else None)


def proxy_view():
    _, cfg = http("GET", "/api/config")
    return cfg["proxy"]


# 干净有效基线：全局模式 + 总开关关 + 无地址 + 两通道直连。
# 矩阵开始重置、结束还原到同一态，保证用例幂等自清。
CLEAN_BASELINE = {
    "strategy": "global",
    "globalEnabled": False,
    "proxyUrl": "",
    "downloadMode": "direct",
    "downloadUrl": "",
    "tgMode": "direct",
    "tgUrl": "",
}
GLOBAL_KEYS = ("strategy", "globalEnabled", "proxyUrl")


def body_for(**kw):
    body = dict(CLEAN_BASELINE)
    body.update(kw)
    # 全局模式禁止携带 per-channel 字段（后端会对这类请求 400）。
    if body["strategy"] == "global":
        return {k: body[k] for k in GLOBAL_KEYS}
    return body


def put_proxy(**kw):
    status, resp = http("PUT", "/api/config/proxy", body_for(**kw), timeout=40)
    return status, resp["proxy"]


def reset_clean():
    """还原干净基线：**必须两步**。

    全局模式禁止携带 per-channel 字段（后端恒 400），所以「独立地址」只能在独立态
    清空；切回全局后这些字段仍被保留（切回独立时才会重新参与取值）。只发一次全局
    请求会把上一轮的 `downloadUrl` 留在磁盘上 —— 夹具就不干净了。
    """
    put_proxy(
        strategy="independent", proxyUrl="",
        downloadMode="direct", downloadUrl="",
        tgMode="direct", tgUrl="",
    )
    return put_proxy()


def put_expect_400(body):
    """返回 (是否 400, 拒绝前后配置是否逐字节一致)。"""
    before = proxy_view()
    rejected = False
    try:
        http("PUT", "/api/config/proxy", body, timeout=40)
    except urllib.error.HTTPError as e:
        rejected = e.code == 400
    after = proxy_view()
    return rejected, before == after


def read_text(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def write_text(p, text):
    with open(p, "w", encoding="utf-8", newline="") as f:
        f.write(text)


def live_matrix(emit=True):
    """顶层互斥模型在真实运行栈上的 wire 往返。"""
    checks = []

    def ck(name, ok, detail=""):
        checks.append((name, bool(ok), detail))
        if emit:
            print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f"  :: {detail}" if detail else ""))
        return ok

    try:
        _, snap = reset_clean()
    except Exception as e:  # noqa: BLE001
        ck("A0 daemon 19786 可达", False, f"{type(e).__name__}: {e}")
        return False, checks

    ck("A0 daemon 19786 可达 + 新契约 11 字段齐备",
       all(k in snap for k in FIELDS), f"keys={sorted(snap)}")
    ck("A1 缺省 = 全局统一 + 总开关关 + 通道不可编辑",
       snap.get("strategy") == "global"
       and snap.get("globalEnabled") is False
       and snap.get("channelsEditable") is False
       and snap.get("downloadEffective") is None
       and snap.get("tgEffective") is None,
       f"strategy={snap.get('strategy')} enabled={snap.get('globalEnabled')}")

    # 全局模式：一个开关同时接管两条通道。
    _, p = put_proxy(globalEnabled=True, proxyUrl=UNIFIED)
    ck("A2 全局开代理 ⇒ 两条通道统一走唯一地址",
       p.get("downloadEffective") == UNIFIED
       and p.get("tgEffective") == UNIFIED
       and "[proxy].url" in (p.get("tgSource") or "")
       and p.get("downloadMode") == "global"
       and p.get("tgMode") == "global"
       and p.get("channelsEditable") is False,
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')} src={p.get('tgSource')}")

    _, p = put_proxy(globalEnabled=False, proxyUrl=UNIFIED)
    ck("A3 全局关代理 ⇒ 两条通道统一直连（档位为派生值）",
       p.get("downloadEffective") is None
       and p.get("tgEffective") is None
       and p.get("downloadMode") == "direct"
       and p.get("tgMode") == "direct",
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')}")

    # 「禁止各插件单独配置」：全局模式下携带 per-channel 字段必须 400 且零副作用。
    bad = dict(body_for(globalEnabled=True, proxyUrl=UNIFIED))
    bad.update({"downloadMode": "custom", "downloadUrl": DL_OWN})
    r400, unchanged = put_expect_400(bad)
    ck("A4 全局模式携带通道字段 ⇒ 400 且零副作用", r400 and unchanged,
       f"400={r400} unchanged={unchanged}")

    # 独立模式：每条通道三档互斥，统一地址仍只有一份。
    _, p = put_proxy(strategy="independent", proxyUrl=UNIFIED,
                     downloadMode="direct", tgMode="global")
    ck("A5 独立模式：TG 走代理、普通下载直连 ⇒ 一份地址即可",
       p.get("strategy") == "independent"
       and p.get("channelsEditable") is True
       and p.get("downloadEffective") is None
       and p.get("tgEffective") == UNIFIED,
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')}")

    _, p = put_proxy(strategy="independent", proxyUrl=UNIFIED,
                     downloadMode="global", tgMode="direct")
    ck("A6 独立模式：只下载走代理、TG 直连",
       p.get("downloadEffective") == UNIFIED and p.get("tgEffective") is None,
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')}")

    _, p = put_proxy(strategy="independent", proxyUrl=UNIFIED,
                     downloadMode="custom", downloadUrl=DL_OWN,
                     tgMode="custom", tgUrl=TG_OWN)
    ck("A7 独立模式：两通道各自独立地址，统一地址不参与取值",
       p.get("downloadEffective") == DL_OWN
       and p.get("tgEffective") == TG_OWN
       and "[proxy].tg_url" in (p.get("tgSource") or ""),
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')}")

    _, p = put_proxy(strategy="independent", proxyUrl=UNIFIED,
                     downloadMode="custom", downloadUrl=DL_OWN,
                     tgMode="global")
    ck("A8 独立模式：一侧独立、一侧沿用 ⇒ 各读各的，无混合回落",
       p.get("downloadEffective") == DL_OWN and p.get("tgEffective") == UNIFIED,
       f"dl={p.get('downloadEffective')} tg={p.get('tgEffective')}")

    # 非法写：全部 400 + 零副作用。
    cases = [
        ("A9 全局开代理却无地址",
         body_for(strategy="global", globalEnabled=True, proxyUrl="")),
        ("A10 独立模式通道沿用统一地址却无地址",
         body_for(strategy="independent", proxyUrl="", downloadMode="direct", tgMode="global")),
        ("A11 下载 custom 却无本通道地址",
         body_for(strategy="independent", proxyUrl=UNIFIED, downloadMode="custom", downloadUrl="", tgMode="direct")),
        ("A12 TG custom 却无本通道地址",
         body_for(strategy="independent", proxyUrl=UNIFIED, downloadMode="direct", tgMode="custom", tgUrl="")),
    ]
    for name, body in cases:
        r400, unchanged = put_expect_400(body)
        ck(name + " ⇒ 400 且零副作用", r400 and unchanged,
           f"400={r400} unchanged={unchanged}")

    _, d = http("GET", "/api/config/defaults")
    ck("A13 /api/config/defaults 出参与 GET 同形",
       all(k in d["proxy"] for k in FIELDS), f"keys={sorted(d['proxy'])}")

    # 夹具自清：逐字段还原干净基线（全局禁用通道字段 ⇒ 必须先在独立态清空）。
    _, p = reset_clean()
    expected = {
        "strategy": "global", "globalEnabled": False, "proxyUrl": None,
        "downloadMode": "direct", "downloadUrl": None,
        "tgMode": "direct", "tgUrl": None,
    }
    actual = {k: p.get(k) for k in expected}
    ck("A14 验收夹具自清：配置已逐字段还原", actual == expected,
       f"expected={expected} actual={actual}")

    return all(ok for _, ok, _ in checks), checks


def static_checks(emit=True):
    """B 组：后端真源、拒绝路径、UI 互斥与锁定、前端 wire、文案、契约。"""
    checks = []

    def ck(name, ok, detail=""):
        checks.append((name, bool(ok), detail))
        if emit:
            print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f"  :: {detail}" if detail else ""))
        return ok

    cfg, st, rt = read_text(CONFIG), read_text(STATE), read_text(ROUTES)
    panel, add, detail = read_text(PANEL), read_text(ADD_DIALOG), read_text(DETAIL)
    api, contract = read_text(API), read_text(CONTRACT)
    zh, en = (json.loads(read_text(p)) for p in LOCALES)

    ck("B1 顶层互斥真源：ProxyStrategy + global_enabled + 缺省 Global",
       "pub enum ProxyStrategy" in cfg
       and "proxy_strategy: ProxyStrategy" in cfg
       and "global_enabled: bool" in cfg
       and "proxy_strategy: ProxyStrategy::Global" in cfg,
       "顶层策略必须是唯一真源")

    save = cfg.split("pub fn save_proxy", 1)[-1].split("pub fn effective_proxy", 1)[0]
    ck("B2 save_proxy 单一写点只落七个新键",
       all(f'format!("{k} = ' in save or f"{k} = " in save
           for k in ("strategy", "enabled", "url"))
       and all(s in save for s in (
           'format!("dl_mode = ', 'format!("dl_url = ',
           'format!("tg_mode = ', 'format!("tg_url = '))
       and "global_enabled = " not in save
       and "global_url = " not in save,
       "旧 v3 键不得再写回磁盘")

    ck("B3 两个生效值函数都先按顶层策略分支",
       cfg.count("match self.proxy_strategy") >= 2
       and "ProxyStrategy::Global =>" in cfg
       and "ProxyStrategy::Independent =>" in cfg,
       "全局模式不得读 per-channel 档位")

    tg_env = st.split("pub fn resolve_tg_env", 1)[-1].split("pub fn tg_data_dir", 1)[0]
    ck("B4 resolve_tg_env 按顶层策略分支且全局模式读总开关",
       "match cfg.proxy_strategy" in tg_env
       and "ProxyStrategy::Global =>" in tg_env
       and "cfg.global_enabled" in tg_env
       and "ProxyStrategy::Independent" in tg_env
       and "file.proxy" not in tg_env,
       "取值与来源标签同源；tg/config.json proxy 已退役")

    pout = rt.split("fn proxy_out", 1)[-1].split("/// GET /api/config", 1)[0]
    ck("B5 proxy_out 下发顶层三字段",
       all(s in pout for s in ('"strategy"', '"globalEnabled"', '"channelsEditable"'))
       and "cfg.download_mode_out()" in pout and "cfg.tg_mode_out()" in pout,
       "全局模式下档位必须是派生值")

    put = rt.split("async fn put_config_proxy", 1)[-1].split("let changed =", 1)[0]
    ck("B6 全局模式禁止单独配置：400 在任何赋值之前",
       "per-channel proxy settings are disabled in global mode" in put
       and "unified proxy address required when global proxy is enabled" in put
       and put.index("return Err(") < put.index("cfg.proxy_strategy = next_strategy"),
       "装回「先赋值再校验」或删掉拒绝分支必红")

    ck("B7 界面顶层模式二选一可见（当前是哪一种一眼可辨）",
       all(s in panel for s in (
           'data-testid="proxy-strategy-section"',
           'data-testid="proxy-strategy-global"',
           'data-testid="proxy-strategy-independent"'))
       and "data-active={proxyStrategy === 'global'}" in panel
       and "data-active={proxyStrategy === 'independent'}" in panel,
       "不允许出现「既不是全局也不是独立」的态")

    ck("B8 全局模式通道区结构性锁定 + 总开关存在",
       'data-testid="proxy-channels-locked"' in panel
       and 'data-testid="global-proxy-section"' in panel
       and 'data-testid="global-proxy-toggle"' in panel
       and "{channelsEditable ? (" in panel
       and "t('proxy.channels.locked')" in panel,
       "全局模式不得渲染任何 per-channel 选择器")

    ck("B9 persistProxy 全局模式不带 per-channel 字段",
       "const payload: ProxyConfig = channelsEditable" in panel
       and ": { strategy: 'global', globalEnabled, proxyUrl: unified || null }" in panel,
       "带通道字段会被后端 400")

    ck("B10 保存禁用条件覆盖三类非法态",
       "globalNeedsAddress" in panel
       and "inheritWithoutAddress" in panel
       and "globalNeedsAddress ||" in panel
       and "channelsEditable &&" in panel,
       "错误状态不可表达")

    ck("B11 对话框与详情槽档位均由引擎派生（全局关代理 ⇒ 直连，不谎报走代理）",
       "proxyView.downloadMode === 'global'" in add
       and "proxyView.strategy === 'global'" in add
       and "p.downloadMode === 'direct'" in detail
       and "p.strategy === 'global'" in detail,
       "不得写死「沿用全局」，也不得在总开关关着时显示全局代理")

    need = (
        "proxy.strategy.heading", "proxy.strategy.sub", "proxy.strategy.global",
        "proxy.strategy.global.desc", "proxy.strategy.independent",
        "proxy.strategy.independent.desc", "proxy.globalToggle",
        "proxy.channels.locked.heading", "proxy.channels.locked",
    )
    ck("B12 两语种顶层互斥文案齐备、v4 旧描述清零",
       all(k in zh and k in en for k in need)
       and "每条通道三选一" not in zh["proxy.sub"]
       and "each channel picks one of three" not in en["proxy.sub"],
       "v4 文案会把不存在的模型重新表达出来")

    ck("B13 TS 契约含顶层策略与通道可编辑位",
       "export type ProxyStrategy = 'global' | 'independent'" in api
       and "strategy: ProxyStrategy" in api
       and "globalEnabled: boolean" in api
       and "channelsEditable: boolean" in api
       and "strategy?: ProxyStrategy" in api,
       "前后端 wire 同源")

    ck("B14 interfaces.md §2.4 契约同步",
       "互斥排他" in contract
       and "禁止各通道单独配置" in contract
       and "{strategy, globalEnabled, proxyUrl, downloadMode, downloadUrl, tgMode, tgUrl, httpMode, httpUrl, pluginProxies}" in contract
       and "pluginProxies" in contract
       and "ORIG_PLUGIN_PROXY" in contract,
       "doc-first：契约与实现同批落地")

    return all(ok for _, ok, _ in checks), checks


# 反向突变：装回旧实现，静态判据必须 FAIL。
MUTATIONS = [
    ("C2 删掉顶层模式二选一", PANEL, 'data-testid="proxy-strategy-section"', 'data-testid="removed"'),
    ("C3 删掉模式 active 标记", PANEL, "data-active={proxyStrategy === 'global'}", "data-active={true}"),
    ("C4 全局模式重新渲染通道选择器", PANEL, "{channelsEditable ? (", "{true ? ("),
    ("C5 删掉通道锁定区", PANEL, 'data-testid="proxy-channels-locked"', 'data-testid="removed"'),
    ("C6 删掉代理总开关", PANEL, 'data-testid="global-proxy-toggle"', 'data-testid="removed"'),
    ("C7 保存全局模式时重新带上通道字段", PANEL,
     ": { strategy: 'global', globalEnabled, proxyUrl: unified || null }",
     ": { strategy: 'global', globalEnabled, proxyUrl: unified || null, downloadMode }"),
    ("C8 删掉全局模式的 400 拒绝分支", ROUTES,
     '"per-channel proxy settings are disabled in global mode"', '"oops"'),
    ("C9 顶层策略缺省改回独立态", CONFIG,
     "proxy_strategy: ProxyStrategy::Global", "proxy_strategy: ProxyStrategy::Independent"),
    ("C10 resolve_tg_env 删掉顶层策略分支", STATE,
     "match cfg.proxy_strategy", "match ProxyStrategy::Independent // mutated"),
    ("C11 TS 契约删掉 strategy", API, "strategy: ProxyStrategy", "strategyRemoved: ProxyStrategy"),
    ("C12 徽标写死「沿用统一地址」", ADD_DIALOG,
     "proxyView.strategy === 'global'", "false"),
    ("C13 契约文档退回 v4 描述", CONTRACT, "互斥排他", "三档互斥", -1),
]


def self_test():
    ok_base, _ = static_checks(emit=False)
    if not check("C1 原实现下 B1–B14 全部成立（判据不恒绿）", ok_base, "正例必须全绿"):
        return False
    ok = True
    for name, path, old, new, *rest in MUTATIONS:
        count = rest[0] if rest else 1
        text = read_text(path)
        if old not in text:
            ok &= check(name, False, "mutation did not apply")
            continue
        mutated = text.replace(old, new, count)
        # 还原时必须把 mtime 一并还原：`check-delivery.py` 用「产物 vs 源码 mtime」判
        # 交付是否陈旧，自测只改内容不改时间戳，否则跑完自测就把交付门禁弄成假红。
        st = os.stat(path)
        try:
            write_text(path, mutated)
            broke = not static_checks(emit=False)[0]
        finally:
            write_text(path, text)
            os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
        ok &= check(name, broke, "装回旧实现后判据必红")
    restored, _ = static_checks(emit=False)
    ok &= check("C14 突变全部还原后判据恢复全绿", restored, "自测不得污染工作树")
    return ok


def main():
    selftest = "--self-test" in sys.argv
    if selftest:
        good = self_test()
    else:
        live_ok, live_checks = live_matrix()
        static_ok, static_checks_list = static_checks()
        results.extend(live_checks)
        results.extend(static_checks_list)
        good = live_ok and static_ok
    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n{BUG} verify: {passed}/{len(results)} passed")
    print("RESULT:", "PASS" if good else "FAIL")
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
