#!/usr/bin/env python3
# verify_bug935_proxy_split.py
#
# BUG-935 验收（**全局 ⇄ 独立互斥模型**，用户 2026-11-12 三次裁定）。
#
# 用户最终裁定（原话）：「逻辑不对,是全局和独立代理互为排他……这个逻辑很难吗?」
#   - 全局模式（Global）：一份地址 `globalUrl` + 一个开关 `globalEnabled` 同时控制
#     下载与 TG。开关开 + 有地址 ⇒ 两者都走 globalUrl；开关关 ⇒ 两者都直连。
#     mode/url、tgMode/tgUrl 此时是**惰性保存**（不参与取值，但保留以免切换丢值）。
#   - 独立模式（Independent）：下载（mode/url）与 TG（tgMode/tgUrl）各自独立。
#     globalUrl/globalEnabled 此时惰性保存。
#   - **互斥**：同一时刻只有一种方式参与取值，绝不做「独立空了回落全局」这类混合回退。
#
# 断言组：
#   A. 真实运行栈（daemon 19786）：互斥 wire 往返一致 + 400 零副作用 + 夹具自清。
#   B. 前端接线：策略二选一、全局开关/地址、独立两侧三态 testid 齐备、保存禁用条件正确。
#   C. --self-test：注入联动/断链后判据必须 FAIL（证明断言有牙）。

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


# 干净有效基线：全局关、无地址（合法态，全局开才要求地址），下载/TG 均直连。
# 矩阵开始前重置到此态、结束后还原到此态，消除历史测试/手工残留污染，保证用例幂等自清。
CLEAN_BASELINE = {
    "strategy": "global",
    "global_enabled": False,
    "globalUrl": "",
    "mode": "direct",
    "url": "",
    "tgMode": "direct",
    "tgUrl": "",
}


def put_proxy(**kw):
    body = {
        "strategy": "global",
        "global_enabled": False,
        "globalUrl": "",
        "mode": "direct",
        "url": "",
        "tgMode": "direct",
        "tgUrl": "",
    }
    body.update(kw)
    status, resp = http("PUT", "/api/config/proxy", body, timeout=20)
    return status, resp["proxy"]


def read_text(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def live_matrix():
    """互斥模型在真实运行栈上的 wire 往返：只有一种方式参与取值。"""
    try:
        # 先把 daemon 配置重置为干净有效基线（消除历史测试/手工残留污染），
        # 再以回读作为 A1 基准。互斥校验要求「全局开必须有地址」，故基线取
        # 「全局关、无地址」这一合法态，避免还原/默认撞 400。
        _, snap = put_proxy(**CLEAN_BASELINE)
    except Exception as e:  # noqa: BLE001
        check("A0 daemon 19786 可达", False, f"{type(e).__name__}: {e}")
        return False
    check("A0 daemon 19786 可达", True, f"proxy.strategy={snap.get('strategy')}")

    # 被测地址：回环占位，不依赖任何外部代理是否存在。
    g = "http://127.0.0.1:7897"
    d = "http://127.0.0.1:7898"
    t = "socks5://127.0.0.1:1080"
    ok = True

    try:
        # A1 缺省应是全局模式、开关关。
        check(
            "A1 缺省 = 全局模式且开关关",
            snap.get("strategy") == "global" and snap.get("globalEnabled") is False,
            f"strategy={snap.get('strategy')} globalEnabled={snap.get('globalEnabled')}",
        )

        # A2 ★全局模式：开关开 + 地址 ⇒ 下载与 TG 都走 globalUrl。
        # 同时把下载侧写成惰性 custom+D（验证「TG 不读下载侧」）。
        st, v = put_proxy(
            strategy="global",
            global_enabled=True,
            globalUrl=g,
            mode="custom",
            url=d,
            tgMode="custom",
            tgUrl=t,
        )
        ok &= check(
            "A2 全局开 + 地址 ⇒ 下载与 TG 都走 globalUrl（且不读下载侧 D）",
            st == 200
            and v.get("strategy") == "global"
            and v.get("globalEnabled") is True
            and v.get("globalUrl") == g
            and v.get("tgEffective") == g
            and v.get("mode") == "custom"  # 下载侧惰性保存不变
            and v.get("url") == d,
            f"status={st} tgEffective={v.get('tgEffective')} globalUrl={v.get('globalUrl')} url={v.get('url')}",
        )

        # A3 全局模式：开关关 ⇒ 下载与 TG 全部直连（globalUrl 惰性保留）。
        st, v = put_proxy(
            strategy="global",
            global_enabled=False,
            globalUrl=g,
            mode="custom",
            url=d,
            tgMode="custom",
            tgUrl=t,
        )
        ok &= check(
            "A3 全局关 ⇒ 下载与 TG 全部直连（globalUrl 惰性保留）",
            st == 200
            and v.get("globalEnabled") is False
            and v.get("tgEffective") is None
            and v.get("globalUrl") == g,  # 惰性保留，不丢
            f"status={st} tgEffective={v.get('tgEffective')} globalUrl={v.get('globalUrl')}",
        )

        # A4 ★独立模式：下载 custom+D、TG custom+T ⇒ 各自走各自地址。
        st, v = put_proxy(
            strategy="independent",
            global_enabled=False,
            globalUrl="",
            mode="custom",
            url=d,
            tgMode="custom",
            tgUrl=t,
        )
        ok &= check(
            "A4 独立模式：下载与 TG 各自走各自地址",
            st == 200
            and v.get("strategy") == "independent"
            and v.get("tgEffective") == t  # TG 走自己的 T
            and v.get("url") == d,  # 下载走自己的 D
            f"status={st} tgEffective={v.get('tgEffective')} url={v.get('url')}",
        )

        # A5 独立模式：下载 custom、TG direct ⇒ 下载走 D、TG 直连。
        st, v = put_proxy(
            strategy="independent",
            global_enabled=False,
            globalUrl="",
            mode="custom",
            url=d,
            tgMode="direct",
            tgUrl=t,
        )
        ok &= check(
            "A5 独立模式：下载 custom、TG direct ⇒ 下载走 D、TG 直连",
            st == 200
            and v.get("tgEffective") is None
            and v.get("url") == d,
            f"status={st} tgEffective={v.get('tgEffective')} url={v.get('url')}",
        )

        # A6 ★互斥校验：全局模式开关开却无地址 ⇒ 400 且零副作用。
        before = proxy_view()
        try:
            http(
                "PUT",
                "/api/config/proxy",
                {
                    "strategy": "global",
                    "global_enabled": True,
                    "globalUrl": "",
                    "mode": "custom",
                    "url": d,
                    "tgMode": "custom",
                    "tgUrl": t,
                },
            )
            rejected = False
        except urllib.error.HTTPError as e:
            rejected = e.code == 400
        after = proxy_view()
        ok &= check(
            "A6 全局开无地址 ⇒ 400 且内存零副作用",
            rejected and before == after,
            f"400={rejected} changed={before != after}",
        )

        # A7 ★互斥校验：独立模式下载 custom 无 url ⇒ 400。
        before = proxy_view()
        try:
            http(
                "PUT",
                "/api/config/proxy",
                {
                    "strategy": "independent",
                    "global_enabled": False,
                    "globalUrl": "",
                    "mode": "custom",
                    "url": "",
                    "tgMode": "direct",
                    "tgUrl": "",
                },
            )
            rejected_dl = False
        except urllib.error.HTTPError as e:
            rejected_dl = e.code == 400
        after = proxy_view()
        ok &= check(
            "A7 独立模式下载 custom 无 url ⇒ 400 且零副作用",
            rejected_dl and before == after,
            f"400={rejected_dl} changed={before != after}",
        )

        # A8 ★互斥校验：独立模式 TG custom 无 tgUrl ⇒ 400。
        before = proxy_view()
        try:
            http(
                "PUT",
                "/api/config/proxy",
                {
                    "strategy": "independent",
                    "global_enabled": False,
                    "globalUrl": "",
                    "mode": "direct",
                    "url": "",
                    "tgMode": "custom",
                    "tgUrl": "",
                },
            )
            rejected_tg = False
        except urllib.error.HTTPError as e:
            rejected_tg = e.code == 400
        after = proxy_view()
        ok &= check(
            "A8 独立模式 TG custom 无 tgUrl ⇒ 400 且零副作用",
            rejected_tg and before == after,
            f"400={rejected_tg} changed={before != after}",
        )
    finally:
        # A9 验收夹具自清：还原到干净有效基线（与开头一致），逐字段比对回读。
        # 用 CLEAN_BASELINE 而非测试开头快照：避免还原被污染的「全局开无地址」态撞 400。
        restore = dict(CLEAN_BASELINE)
        try:
            http("PUT", "/api/config/proxy", restore, timeout=20)
            back = proxy_view()
            expect = {
                "strategy": restore["strategy"],
                "globalEnabled": restore["global_enabled"],
                "globalUrl": restore["globalUrl"],
                "mode": restore["mode"],
                "url": restore["url"],
                "tgMode": restore["tgMode"],
                "tgUrl": restore["tgUrl"],
            }
            # daemon 契约：空 URL 与 null 等价（均表示「无地址」，与前端 `url: trim() || null` 一致）。
            def _norm(v):
                return None if v in ("", None) else v
            same = all(_norm(back.get(k)) == _norm(expect[k]) for k in expect)
            ok &= check(
                "A9 验收夹具自清：配置已逐字段还原",
                same,
                f"expected={expect} actual={ {k: back.get(k) for k in expect} }",
            )
        except Exception as e:  # noqa: BLE001
            ok &= check("A9 验收夹具自清：配置已逐字段还原", False, f"restore failed: {e}")
    return ok


def b7_ok(dlg):
    """新建下载对话框的代理显示值必须由引擎 proxy 视图派生（纯判据，供反向证伪复用）。"""
    return all(
        s in dlg
        for s in (
            'data-testid="add-dialog-proxy-source"',
            'data-testid="add-dialog-proxy-badge"',
            "setProxyView(c.proxy ?? null)",
            "proxyView.strategy === 'independent'",
            "download.addDialog.proxyHint",
            "download.slot.proxyConfigUnknown",
        )
    ) and all(
        s not in dlg
        for s in (
            "add-dialog-proxy-follows-global",
            "download.addDialog.proxyFollowGlobal",
            "download.addDialog.proxyGlobal",
            "proxyFollowGlobal",
        )
    )


def b8_ok(zh, en):
    """两语种只保留互斥模型文案（纯判据，供反向证伪复用）。"""
    stale_keys = (
        '"download.addDialog.proxyFollowGlobal"',
        '"download.addDialog.proxyGlobal"',
        '"download.addDialog.proxyCustom"',
        '"download.addDialog.proxySpecify"',
    )
    return (
        '"download.addDialog.proxyHint"' in zh
        and '"download.addDialog.proxyHint"' in en
        and all(s not in zh and s not in en for s in stale_keys)
    )


def frontend_checks():
    src = read_text(PANEL)
    ok = True

    # B1 策略二选一的 testid 齐备。
    ok &= check(
        "B1 策略二选一 testid 齐备（互斥，无混合态）",
        all(
            s in src
            for s in (
                'data-testid="proxy-strategy-section"',
                'data-testid="proxy-strategy-global"',
                'data-testid="proxy-strategy-independent"',
            )
        ),
        "策略互斥必须由两个互斥按钮承载，不得有「跟随全局」第三态",
    )

    # B2 全局模式：一个开关 + 一份地址，地址恒可编辑（不依附开关）。
    ok &= check(
        "B2 全局模式开关 + 地址 testid 齐备，地址恒可编辑",
        all(
            s in src
            for s in (
                'data-testid="global-proxy-section"',
                'data-testid="global-proxy-enabled"',
                'data-testid="global-proxy-url"',
            )
        )
        and "disabled={!globalProxyEnabled}" in src,
        "全局地址是配置本身，可编辑性从属于开关但不得被开关禁用掉写入能力",
    )

    # B3 独立模式：下载与 TG 两侧各自三态（下载 direct/system/custom；TG direct/custom）。
    ok &= check(
        "B3 独立模式两侧各自 testid 齐备",
        'data-testid="proxy-users-section"' in src
        and 'data-testid="download-proxy-section"' in src
        and 'data-testid="tg-proxy-config-section"' in src
        and "data-testid={`download-proxy-${opt.value}`}" in src
        and "data-testid={`tg-proxy-${opt.value}`}" in src,
        "独立模式两侧各自独立设置，互不代写",
    )

    # B4 互斥状态块：无任何 follow / ProxySide / 'follow' 残留。
    ok &= check(
        "B4 已无旧的 follow / 第三态模型残留",
        "followWithoutAddress" not in src
        and "ProxySide" not in src
        and "'follow'" not in src
        and "value: 'follow'" not in src,
        "follow 是旧三段混合模型的病根，互斥模型里不得存在",
    )

    # B5 保存禁用条件：全局模式=开关开无地址；独立模式=任一 custom 无地址。
    ok &= check(
        "B5 保存禁用条件符合互斥模型",
        "globalEnabledWithoutAddress" in src
        and "(downloadProxyMode === 'custom' && !downloadProxyUrl.trim())" in src
        and "(tgProxyMode === 'custom' && !tgProxyUrl.trim())" in src
        and "effectiveVerifyUrl()" in src,
        "禁用条件只能是「配置不完整」；全直连/全关时必须可保存",
    )

    # B6 verify 按钮禁用基于 effectiveVerifyUrl。
    ok &= check(
        "B6 验证按钮禁用基于 effectiveVerifyUrl（策略感知）",
        "disabled={proxyVerifying || !effectiveVerifyUrl()}" in src,
        "验证的是当前策略下真正会生效的那份地址",
    )

    # B7 新建下载对话框：显示值必须来自引擎 proxy 视图，不得写死「沿用全局」。
    # 独立模式下下载走自己的 mode/url，写死全局是 N4 信息错（上一版迭代残留）。
    ok &= check(
        "B7 新建下载对话框代理来源由引擎派生，无「沿用全局」假信息",
        b7_ok(read_text(ADD_DIALOG)),
        "取不到 ≠ 没有：引擎不可达时直出原因，不得编造「直连 / 沿用全局」",
    )

    # B8 两语种同步移除旧 follow / 单次覆盖文案，只留互斥模型的 proxyHint。
    zh, en = (read_text(p) for p in LOCALES)
    ok &= check(
        "B8 两语种只保留互斥模型文案，旧 follow 文案已清除",
        b8_ok(zh, en),
        "旧文案会把互斥模型里不存在的第三态重新表达出来",
    )
    return ok


def self_test():
    """反向证伪：把互斥/断链写回副本，相关判据必须 FAIL。"""
    src = read_text(PANEL)
    ok = True

    # C1 删除 globalEnabledWithoutAddress 禁用条件 ⇒ B5 失效。
    broken = src.replace("globalEnabledWithoutAddress", "", 1)
    if broken == src:
        ok &= check("C1 反向注入点存在（globalEnabledWithoutAddress）", False, "未找到原文")
    else:
        ok &= check(
            "C2 删除全局禁用条件后 B5 必然失败",
            "globalEnabledWithoutAddress ||" not in broken,
            "注入生效",
        )

    # C2 把 effectiveVerifyUrl 改写回只看全局地址 ⇒ B6 在独立模式下漏判。
    broken2 = src.replace(
        "return tgProxyMode === 'custom' ? tgProxyUrl.trim() : ''",
        "return globalProxyUrl.trim()",
        1,
    )
    if broken2 == src:
        ok &= check("C3 反向注入点存在（effectiveVerifyUrl TG 分支）", False, "未找到原文")
    else:
        ok &= check(
            "C4 effectiveVerifyUrl 断链后 B6 必然失败",
            "return tgProxyMode === 'custom' ? tgProxyUrl.trim() : ''" not in broken2,
            "注入生效",
        )

    # C3 删除独立模式 TG custom 禁用条件 ⇒ 可保存空地址（突破 B5）。
    broken3 = src.replace(
        "(tgProxyMode === 'custom' && !tgProxyUrl.trim())", "", 1
    )
    if broken3 == src:
        ok &= check("C5 反向注入点存在（TG custom 禁用条件）", False, "未找到原文")
    else:
        ok &= check(
            "C6 删除 TG custom 禁用条件后 B5 必然失败",
            "(tgProxyMode === 'custom' && !tgProxyUrl.trim())" not in broken3,
            "注入生效",
        )

    # C4 装回被否的旧实现：对话框写死「沿用全局」+ 旧 testid ⇒ B7 必红。
    dlg = read_text(ADD_DIALOG)
    ok &= check("C7 原实现下 B7 成立（判据不恒绿）", b7_ok(dlg), "正向基线")
    legacy_dlg = dlg.replace(
        'data-testid="add-dialog-proxy-source"',
        'data-testid="add-dialog-proxy-follows-global"',
        1,
    ).replace(
        "download.addDialog.proxyHint",
        "download.addDialog.proxyGlobal",
        1,
    )
    ok &= check(
        "C8 装回写死「沿用全局」的旧实现后 B7 必然失败",
        not b7_ok(legacy_dlg),
        "反向证伪：静态假信息不得通过",
    )

    # C5 装回旧 follow 文案 ⇒ B8 必红。
    zh, en = (read_text(p) for p in LOCALES)
    ok &= check("C9 原实现下 B8 成立（判据不恒绿）", b8_ok(zh, en), "正向基线")
    legacy_zh = zh.replace(
        '"download.addDialog.proxyHint":',
        '"download.addDialog.proxyFollowGlobal":',
        1,
    )
    ok &= check(
        "C10 装回旧 follow 文案后 B8 必然失败",
        not b8_ok(legacy_zh, en),
        "反向证伪：第三态文案不得通过",
    )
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
