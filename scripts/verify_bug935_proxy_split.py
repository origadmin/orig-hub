#!/usr/bin/env python3
# verify_bug935_proxy_split.py
#
# BUG-935 验收（**一份统一地址 + 每个通道三档互斥**，用户 2026-11-12 第四次裁定）。
#
# 用户原话：「独立模式->直连,延用或者继承代理配置,独立设置. 3种方式」
#           「1个开代理,1个使用统一全局配置,这两个选项相当于代理开关」
#           「常识是代理地址一般都是一个地址. 决定是下载内容是否需要代理」
#           「当前逻辑复杂,配置混乱」
#
# 模型（唯一）：
#   - 全应用只有一份代理地址 `proxyUrl`。
#   - 每条通道（下载与插件 / Telegram）三档互斥：
#       direct 直连 / global 沿用统一地址（= 开代理）/ custom 独立设置（罕见）。
#   - 顶层策略二选一、总开关、「跟随全局」第三态全部删除；一个通道同一时刻
#     只读一个地址来源，绝不「本通道空了悄悄回落统一地址」。
#   - 最常见需求「TG 有代理才能下、普通下载不走」只填一次地址即可表达。
#
# 断言组：
#   A. 真实运行栈（daemon 19786）：wire 往返 + 三档取值 + 400 零副作用 + 夹具自清。
#   B. 前端/契约静态门：统一地址、两通道三档、旧模型零残留、写全字段、徽标回读引擎。
#   C. --self-test：把断链/旧实现装回副本，对应判据必须 FAIL（证明断言有牙）。

import json
import os
import sys
import urllib.error
import urllib.request

BUG = "BUG-935"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.environ.get("ORIG_DAEMON_BASE", "http://127.0.0.1:19786")
PANEL = os.path.join(REPO_ROOT, "tauri-shell", "src", "components", "SettingsPanel.tsx")
ADD_DIALOG = os.path.join(
    REPO_ROOT, "tauri-shell", "src", "domains", "download", "AddDownloadDialog.tsx"
)
API = os.path.join(REPO_ROOT, "tauri-shell", "src", "api", "daemon.ts")
CONTRACT = os.path.join(REPO_ROOT, "docs", "standards", "interfaces.md")
LOCALES = [
    os.path.join(REPO_ROOT, "tauri-shell", "src", "i18n", "locales", name)
    for name in ("zh-CN.json", "en-US.json")
]

results = []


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


# 干净有效基线：无统一地址、两条通道都直连。矩阵开始重置、结束还原到同一态，
# 消除历史测试/手工残留污染，保证用例幂等自清（验收夹具自己清干净）。
CLEAN_BASELINE = {
    "proxyUrl": "",
    "downloadMode": "direct",
    "downloadUrl": "",
    "tgMode": "direct",
    "tgUrl": "",
}


def put_proxy(**kw):
    body = dict(CLEAN_BASELINE)
    body.update(kw)
    status, resp = http("PUT", "/api/config/proxy", body, timeout=20)
    return status, resp["proxy"]


def put_expect_400(body):
    """返回 (是否 400, 拒绝前后配置是否逐字节一致)。"""
    before = proxy_view()
    rejected = False
    try:
        http("PUT", "/api/config/proxy", body, timeout=20)
    except urllib.error.HTTPError as e:
        rejected = e.code == 400
    after = proxy_view()
    return rejected, before == after


def read_text(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def live_matrix():
    """三档互斥模型在真实运行栈上的 wire 往返：同一通道只读一个来源。"""
    try:
        _, snap = put_proxy(**CLEAN_BASELINE)
    except Exception as e:  # noqa: BLE001
        check("A0 daemon 19786 可达", False, f"{type(e).__name__}: {e}")
        return False
    ok = True
    ok &= check(
        "A0 daemon 19786 可达 + 新契约字段齐备",
        all(k in snap for k in ("proxyUrl", "downloadMode", "downloadUrl", "tgMode", "tgUrl",
                                "downloadEffective", "tgEffective", "tgSource")),
        f"keys={sorted(snap)}",
    )

    # 被测地址：回环占位，不依赖任何外部代理是否存在。
    g = "http://127.0.0.1:7897"
    d = "http://127.0.0.1:7898"
    t = "socks5://127.0.0.1:1080"

    try:
        # A1 干净基线 = 两通道直连、无地址。
        ok &= check(
            "A1 缺省 = 一份地址（空）+ 两条通道都直连",
            snap.get("proxyUrl") is None
            and snap.get("downloadMode") == "direct"
            and snap.get("tgMode") == "direct"
            and snap.get("downloadEffective") is None
            and snap.get("tgEffective") is None,
            f"proxyUrl={snap.get('proxyUrl')} dl={snap.get('downloadMode')} tg={snap.get('tgMode')}",
        )

        # A2 旧模型字段必须彻底从 wire 消失（顶层策略/总开关不再存在）。
        ok &= check(
            "A2 wire 无 strategy/globalEnabled/globalUrl/mode/url 旧字段",
            all(k not in snap for k in ("strategy", "globalEnabled", "globalUrl", "mode", "url")),
            "旧字段一旦回潮就等于混合态重新可表达",
        )

        # A3 ★两通道都「使用统一地址」⇒ 只填一次地址，两条通道都生效。
        st, v = put_proxy(proxyUrl=g, downloadMode="global", tgMode="global")
        ok &= check(
            "A3 两通道 global ⇒ 下载与 TG 都走同一份统一地址",
            st == 200
            and v.get("proxyUrl") == g
            and v.get("downloadEffective") == g
            and v.get("tgEffective") == g
            and "[proxy].url" in (v.get("tgSource") or ""),
            f"dl={v.get('downloadEffective')} tg={v.get('tgEffective')} src={v.get('tgSource')}",
        )

        # A4 ★最常见需求：TG 要代理、普通下载不走；只需上面那一份地址。
        st, v = put_proxy(proxyUrl=g, downloadMode="direct", tgMode="global")
        ok &= check(
            "A4 下载直连 / TG 沿用统一地址 ⇒ 一份地址即可，互不牵连",
            st == 200
            and v.get("downloadEffective") is None
            and v.get("tgEffective") == g,
            f"dl={v.get('downloadEffective')} tg={v.get('tgEffective')}",
        )

        # A5 反向：下载沿用统一地址、TG 直连。
        st, v = put_proxy(proxyUrl=g, downloadMode="global", tgMode="direct")
        ok &= check(
            "A5 下载 global / TG 直连 ⇒ 只下载走代理",
            st == 200
            and v.get("downloadEffective") == g
            and v.get("tgEffective") is None,
            f"dl={v.get('downloadEffective')} tg={v.get('tgEffective')}",
        )

        # A6 ★两通道各自独立设置：地址必须真的不一样，且统一地址完全不参与取值。
        st, v = put_proxy(
            proxyUrl=g,
            downloadMode="custom", downloadUrl=d,
            tgMode="custom", tgUrl=t,
        )
        ok &= check(
            "A6 两通道 custom ⇒ 各走自己的地址，统一地址不参与取值",
            st == 200
            and v.get("downloadEffective") == d
            and v.get("tgEffective") == t
            and "[proxy].tg_url" in (v.get("tgSource") or ""),
            f"dl={v.get('downloadEffective')} tg={v.get('tgEffective')} src={v.get('tgSource')}",
        )

        # A7 ★混合态病根：一侧 custom、另一侧 global 时各读各的，绝不互相回落。
        st, v = put_proxy(
            proxyUrl=g,
            downloadMode="custom", downloadUrl=d,
            tgMode="global", tgUrl=t,
        )
        ok &= check(
            "A7 一侧 custom 一侧 global ⇒ 各读各的，无混合回落",
            st == 200
            and v.get("downloadEffective") == d
            and v.get("tgEffective") == g,
            f"dl={v.get('downloadEffective')} tg={v.get('tgEffective')}",
        )

        # A8 ★非法写：任一通道 global 但无统一地址 ⇒ 400 且内存零副作用。
        rejected, same = put_expect_400(
            {"proxyUrl": "", "downloadMode": "global", "downloadUrl": "",
             "tgMode": "direct", "tgUrl": ""}
        )
        ok &= check(
            "A8 global 无统一地址 ⇒ 400 且零副作用",
            rejected and same,
            f"400={rejected} unchanged={same}",
        )

        # A9 非法写：下载 custom 无 downloadUrl ⇒ 400 且零副作用。
        rejected, same = put_expect_400(
            {"proxyUrl": g, "downloadMode": "custom", "downloadUrl": "",
             "tgMode": "direct", "tgUrl": ""}
        )
        ok &= check(
            "A9 下载 custom 无地址 ⇒ 400 且零副作用",
            rejected and same,
            f"400={rejected} unchanged={same}",
        )

        # A10 非法写：TG custom 无 tgUrl ⇒ 400 且零副作用。
        rejected, same = put_expect_400(
            {"proxyUrl": g, "downloadMode": "direct", "downloadUrl": "",
             "tgMode": "custom", "tgUrl": ""}
        )
        ok &= check(
            "A10 TG custom 无地址 ⇒ 400 且零副作用",
            rejected and same,
            f"400={rejected} unchanged={same}",
        )

        # A11 defaults 端点与 GET 同一序列化器，字段不得分叉。
        _, defaults = http("GET", "/api/config/defaults")
        dp = defaults["proxy"]
        ok &= check(
            "A11 /api/config/defaults 出参与 GET 同形",
            all(k in dp for k in ("proxyUrl", "downloadMode", "tgMode", "downloadEffective", "tgEffective"))
            and "strategy" not in dp,
            f"keys={sorted(dp)}",
        )
    finally:
        # A12 验收夹具自清：还原到干净有效基线，逐字段比对回读。
        restore = dict(CLEAN_BASELINE)
        try:
            http("PUT", "/api/config/proxy", restore, timeout=20)
            back = proxy_view()
            expect = {
                "proxyUrl": None,
                "downloadMode": "direct",
                "downloadUrl": None,
                "tgMode": "direct",
                "tgUrl": None,
            }

            # daemon 契约：空 URL 与 null 等价（均表示「无地址」，与前端 `trim() || null` 一致）。
            def _norm(v):
                return None if v in ("", None) else v

            same = all(_norm(back.get(k)) == _norm(expect[k]) for k in expect)
            ok &= check(
                "A12 验收夹具自清：配置已逐字段还原",
                same,
                f"expected={expect} actual={ {k: back.get(k) for k in expect} }",
            )
        except Exception as e:  # noqa: BLE001
            ok &= check("A12 验收夹具自清：配置已逐字段还原", False, f"restore failed: {e}")
    return ok


# ---------------- B 组：纯判据函数（供 --self-test 反向证伪复用） ----------------

OLD_MODEL_TOKENS = (
    "proxyStrategy",
    "globalProxyEnabled",
    "globalEnabledWithoutAddress",
    "ProxyStrategy",
    "globalUrl",
    "global_enabled",
    "proxy-strategy-section",
    "global-proxy-enabled",
    "data-testid=\"proxy-users-section\"",
)


def b1_ok(src):
    """统一地址：恰好一份、恒可编辑；顶层策略二选一与总开关已删除。"""
    return (
        'data-testid="proxy-address-section"' in src
        and 'data-testid="proxy-address-url"' in src
        and "const [proxyUrl, setProxyUrl] = useState('')" in src
        and all(s not in src for s in OLD_MODEL_TOKENS)
    )


def b2_ok(src):
    """两条通道共用同一份三档选择器，三个枚举值齐备，custom 才显示地址框。"""
    return all(
        s in src
        for s in (
            "function ChannelProxyPicker(",
            "type ProxyChannelMode",
            "testid=\"download-proxy\"",
            "testid=\"tg-proxy\"",
            "data-testid={`${testid}-${opt.value}`}",
            "data-testid={`${testid}-section`}",
            "data-testid={`${testid}-custom-url`}",
            "{ value: 'direct'",
            "{ value: 'global'",
            "{ value: 'custom'",
            "mode === 'custom' && (",
        )
    )


def b3_ok(src):
    """保存禁用条件：无统一地址却选 global、或任一 custom 无地址，一律禁止保存。"""
    return all(
        s in src
        for s in (
            "inheritWithoutAddress",
            "(downloadProxyMode === 'custom' && !downloadProxyUrl.trim())",
            "(tgProxyMode === 'custom' && !tgProxyUrl.trim())",
            "inheritWithoutAddress ||",
        )
    )


def b4_ok(src):
    """验证按钮只验当前三档下真正会生效的那份地址。"""
    return all(
        s in src
        for s in (
            "disabled={proxyVerifying || !effectiveVerifyUrl()}",
            "downloadProxyMode === 'global'",
            "tgProxyMode === 'global'",
            "downloadProxyMode === 'custom'",
            "tgProxyMode === 'custom'",
        )
    )


def b5_ok(src):
    """一次写全 5 个字段；生效值回读引擎，不自行推导。"""
    return all(
        s in src
        for s in (
            "proxyUrl: unified || null",
            "downloadMode: downloadProxyMode",
            "downloadUrl: downloadProxyUrl.trim() || null",
            "tgMode: tgProxyMode",
            "tgUrl: tgProxyUrl.trim() || null",
            "setDownloadEffective(res.proxy.downloadEffective)",
            "cfg.proxy?.downloadMode",
        )
    ) and "strategy: proxyStrategy" not in src


def b6_ok(dlg):
    """新建下载对话框徽标由引擎 downloadMode 派生，无写死「沿用全局」。"""
    return all(
        s in dlg
        for s in (
            'data-testid="add-dialog-proxy-source"',
            'data-testid="add-dialog-proxy-badge"',
            "setProxyView(c.proxy ?? null)",
            "proxyView.downloadMode === 'global'",
            "download.addDialog.proxyHint",
            "download.slot.proxyConfigUnknown",
        )
    ) and all(
        s not in dlg
        for s in (
            "add-dialog-proxy-follows-global",
            "proxyView.strategy",
            "proxyView.globalEnabled",
            "download.addDialog.proxyFollowGlobal",
        )
    )


def b7_ok(zh, en):
    """两语种同步：新三档键齐备，旧顶层策略键清零。"""
    new_keys = (
        '"proxy.addr.heading"',
        '"proxy.addr.sub"',
        '"proxy.addr.noAddress"',
        '"proxy.global"',
        '"proxy.global.desc"',
        '"proxy.dl.effective"',
        '"download.addDialog.proxyHint"',
    )
    stale_keys = (
        '"proxy.strategy.heading"',
        '"proxy.strategy.global"',
        '"proxy.strategy.independent"',
        '"proxy.global.heading"',
        '"proxy.users.heading"',
        '"download.addDialog.proxyFollowGlobal"',
        '"download.addDialog.proxyGlobal"',
    )
    return (
        all(k in zh and k in en for k in new_keys)
        and all(k not in zh and k not in en for k in stale_keys)
    )


def b8_ok(api):
    """TS 契约：ProxyView / ProxyConfig 只有新字段，三档类型唯一真源。"""
    return (
        "export type ProxyChannelMode = 'direct' | 'global' | 'custom'" in api
        and "proxyUrl: string | null" in api
        and "downloadMode: ProxyChannelMode" in api
        and "downloadEffective: string | null" in api
        and "downloadUrl?: string | null" in api
        and "TgProxyMode" not in api
        and "globalEnabled" not in api
        and "strategy" not in api
    )


def b9_ok(contract):
    """契约文档 §2.4 写死单地址 + 三档，端点 body 为新字段。"""
    return (
        "一份统一地址 + 每个通道三档互斥" in contract
        and "body `{proxyUrl,downloadMode,downloadUrl,tgMode,tgUrl}`" in contract
        and "`tg/config.json` 的 `proxy` 已退役" in contract
        and "全局与独立互斥" not in contract
    )


def frontend_checks():
    src = read_text(PANEL)
    dlg = read_text(ADD_DIALOG)
    api = read_text(API)
    contract = read_text(CONTRACT)
    zh, en = (read_text(p) for p in LOCALES)
    ok = True
    ok &= check("B1 统一地址恰好一份，顶层策略/总开关已删除", b1_ok(src),
                "「开代理」与「使用统一全局配置」是同一件事，只保留一个开关")
    ok &= check("B2 两通道共用同一份三档选择器（direct/global/custom）", b2_ok(src),
                "三档互斥，选中 custom 才显示地址框，杜绝「不选不能填」死锁")
    ok &= check("B3 保存禁用条件覆盖三种非法态", b3_ok(src),
                "global 无统一地址、任一侧 custom 无地址均不可保存")
    ok &= check("B4 验证按钮按三档算真正生效的地址", b4_ok(src),
                "下载优先，其次 TG；直连时禁用")
    ok &= check("B5 persistProxy 写全 5 字段且生效值回读引擎", b5_ok(src),
                "引擎是唯一真源，不得从输入框自行推导")
    ok &= check("B6 新建下载对话框徽标由引擎 downloadMode 派生", b6_ok(dlg),
                "取不到 ≠ 没有：不可达时直出原因，不得编造「沿用全局」")
    ok &= check("B7 两语种新三档键齐备、旧策略键清零", b7_ok(zh, en),
                "旧文案会把互斥模型里不存在的顶层策略重新表达出来")
    ok &= check("B8 TS 契约只有新字段与三档类型", b8_ok(api),
                "ProxyView / ProxyConfig 不得残留 strategy/globalEnabled/TgProxyMode")
    ok &= check("B9 interfaces.md §2.4 契约同步", b9_ok(contract),
                "doc-first：契约与实现同批落地")
    return ok


def self_test():
    """反向证伪：装回断链/旧实现后，对应判据必须 FAIL（并验证原实现下成立）。"""
    src = read_text(PANEL)
    dlg = read_text(ADD_DIALOG)
    api = read_text(API)
    contract = read_text(CONTRACT)
    zh, en = (read_text(p) for p in LOCALES)
    ok = True

    predicates = (
        ("B1", b1_ok(src)), ("B2", b2_ok(src)), ("B3", b3_ok(src)),
        ("B4", b4_ok(src)), ("B5", b5_ok(src)), ("B6", b6_ok(dlg)),
        ("B7", b7_ok(zh, en)), ("B8", b8_ok(api)), ("B9", b9_ok(contract)),
    )
    ok &= check("C1 原实现下 B1–B9 全部成立（判据不恒绿）",
                all(v for _, v in predicates),
                f"failed={[n for n, v in predicates if not v]}")

    def mutation(name, old, new, text, pred, count=1):
        broken = text.replace(old, new, count)
        if broken == text:
            return check(f"C {name} 反向注入点存在", False, f"未找到 {old!r}")
        return check(f"C {name} 装回旧实现后判据必红", not pred(broken), "反向证伪成立")

    ok &= mutation("C2 删掉统一地址输入框",
                   'data-testid="proxy-address-url"', 'data-testid="legacy-global-url"',
                   src, b1_ok)
    ok &= mutation("C3 装回顶层策略开关",
                   "const [proxyUrl, setProxyUrl] = useState('')",
                   "const [proxyStrategy, setProxyStrategy] = useState('global')",
                   src, b1_ok)
    ok &= mutation("C4 去掉 TG 通道三档选择器",
                   'testid="tg-proxy"', 'testid="legacy-tg"', src, b2_ok)
    ok &= mutation("C5 删掉三档里的 global",
                   "{ value: 'global'", "{ value: 'follow'", src, b2_ok)
    ok &= mutation("C6 删掉 inheritWithoutAddress 禁用条件",
                   "inheritWithoutAddress", "", src, b3_ok, count=-1)
    ok &= mutation("C7 验证按钮退回只看输入框",
                   "downloadProxyMode === 'global'", "false", src, b4_ok, count=-1)
    ok &= mutation("C8 停止写 downloadMode",
                   "downloadMode: downloadProxyMode", "mode: downloadProxyMode",
                   src, b5_ok)
    ok &= mutation("C9 徽标写死「沿用全局」",
                   "proxyView.downloadMode === 'global'", "proxyView.strategy === 'global'",
                   dlg, b6_ok)
    ok &= mutation("C10 装回旧 follow 文案",
                   '"download.addDialog.proxyHint":',
                   '"download.addDialog.proxyFollowGlobal":', zh,
                   lambda z: b7_ok(z, en))
    ok &= mutation("C11 TS 契约退回旧 TgProxyMode",
                   "export type ProxyChannelMode = 'direct' | 'global' | 'custom'",
                   "export type TgProxyMode = 'inherit' | 'direct' | 'custom'",
                   api, b8_ok)
    ok &= mutation("C12 端点 body 退回旧字段",
                   "body `{proxyUrl,downloadMode,downloadUrl,tgMode,tgUrl}`",
                   "body `{strategy,global_enabled,globalUrl,mode,url,tgMode,tgUrl}`",
                   contract, b9_ok)
    return ok


def main():
    live_ok = live_matrix()
    fe_ok = frontend_checks()
    st_ok = self_test() if "--self-test" in sys.argv else True
    total = len(results)
    passed = sum(1 for _, o, _ in results if o)
    print(f"\n{BUG} verify: {passed}/{total} passed")
    if not (live_ok and fe_ok and st_ok):
        print("RESULT: FAIL")
        return 1
    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
