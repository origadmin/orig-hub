#!/usr/bin/env python3
# verify_bug935_proxy_split.py
#
# BUG-935 验收（**三段结构**：全局代理 + 下载侧 + 插件侧各自独立）。
#
# 用户 2026-11-12 两次裁定：
#   ① 「但是,如果需要TG走,正常下载不走呢? 这点需要考虑.」
#   ② 「还需要一个全局代理，相当于插件和下载放弃自己的配置统一化。
#      这样可以简化设置，也可以独立设置。」
#
# 最终契约：
#   全局地址 G（globalUrl）
#   下载侧：follow ⇒ mode=custom + url=""；custom ⇒ mode=custom + url=D；direct ⇒ mode=direct
#   插件侧：follow ⇒ tgMode=inherit；custom ⇒ tgMode=custom + tgUrl=T；direct ⇒ tgMode=direct
#   「跟随全局」的一侧实际用 G；G 为空 ⇒ 该侧直连（错误状态不可表达）。
#
# 断言组：
#   A. 真实运行栈（daemon 19786）：四组合 wire 往返一致 + 400 零副作用 + 夹具自清。
#   B. 前端接线：三个 testid 组齐备、两侧互不代写、地址恒定可编辑。
#   C. --self-test：注入联动/断链后判据必须 FAIL（证明断言有牙）。

import json
import os
import re
import sys
import urllib.error
import urllib.request

BUG = "BUG-935"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.environ.get("ORIG_DAEMON_BASE", "http://127.0.0.1:19786")
PANEL = os.path.join(REPO_ROOT, "tauri-shell", "src", "components", "SettingsPanel.tsx")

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


def put_proxy(**kw):
    body = {"mode": "direct", "url": "", "tgMode": "direct", "tgUrl": "", "globalUrl": ""}
    body.update(kw)
    status, resp = http("PUT", "/api/config/proxy", body, timeout=20)
    return status, resp["proxy"]


def read_text(p):
    with open(p, "r", encoding="utf-8") as f:
        return f.read()


def live_matrix():
    try:
        snap = proxy_view()
    except Exception as e:  # noqa: BLE001
        check("A0 daemon 19786 可达", False, f"{type(e).__name__}: {e}")
        return False
    check("A0 daemon 19786 可达", True, f"proxy.mode={snap.get('mode')}")

    # 被测地址：用回环占位值，避免依赖任何外部代理是否存在。
    g = "http://127.0.0.1:7897"
    d = "http://127.0.0.1:7898"
    t = "socks5://127.0.0.1:1080"
    ok = True

    try:
        # A3 ★用户诉求一：TG 走自己的地址，下载直连。
        st, v = put_proxy(globalUrl=g, mode="direct", url="", tgMode="custom", tgUrl=t)
        ok &= check(
            "A3 下载直连 + 插件走独立地址（用户核心诉求）",
            st == 200
            and v["mode"] == "direct"
            and v["tgMode"] == "custom"
            and v["tgUrl"] == t
            and v.get("tgEffective") == t,
            f"status={st} mode={v.get('mode')} tgMode={v.get('tgMode')} tgEffective={v.get('tgEffective')}",
        )

        # A3b 插件独立 + 下载跟随全局 ⇒ 两侧各走各的地址。
        st, v = put_proxy(globalUrl=g, mode="custom", url="", tgMode="custom", tgUrl=t)
        ok &= check(
            "A3b 下载跟随全局 + 插件独立地址",
            st == 200
            and v["mode"] == "custom"
            and not (v.get("url") or "").strip()
            and v["tgMode"] == "custom"
            and v["tgUrl"] == t
            and v.get("tgEffective") == t,
            f"status={st} mode={v.get('mode')} url={v.get('url')!r} tgEffective={v.get('tgEffective')}",
        )

        # A3c 两侧都跟随全局 ⇒ 注入地址是全局地址。
        st, v = put_proxy(globalUrl=g, mode="custom", url="", tgMode="inherit", tgUrl="")
        ok &= check(
            "A3c 两侧都跟随全局 ⇒ 注入全局地址",
            st == 200 and v.get("tgEffective") == g,
            f"status={st} tgEffective={v.get('tgEffective')} tgSource={v.get('tgSource')}",
        )

        # A4 反向：下载独立地址，插件跟随全局。
        st, v = put_proxy(globalUrl=g, mode="custom", url=d, tgMode="inherit", tgUrl="")
        ok &= check(
            "A4 下载走独立地址 + 插件跟随全局",
            st == 200
            and v["mode"] == "custom"
            and v["url"] == d
            and v["tgMode"] == "inherit"
            and v.get("tgEffective") == g,
            f"status={st} url={v.get('url')} tgEffective={v.get('tgEffective')}",
        )

        # A5 双直连：全局地址保留，插件不注入。
        st, v = put_proxy(globalUrl=g, mode="direct", url="", tgMode="direct", tgUrl="")
        ok &= check(
            "A5 双直连：全局地址保留，插件不注入",
            st == 200
            and v["mode"] == "direct"
            and v["tgMode"] == "direct"
            and v.get("globalUrl") == g
            and v.get("tgEffective") is None,
            f"status={st} globalUrl={v.get('globalUrl')} tgEffective={v.get('tgEffective')}",
        )

        # A6 非法写入：custom 但既无自己的地址也无全局地址 ⇒ 400 且内存不变。
        before = proxy_view()
        try:
            http(
                "PUT",
                "/api/config/proxy",
                {"mode": "custom", "url": "", "tgMode": "inherit", "tgUrl": "", "globalUrl": ""},
            )
            rejected = False
        except urllib.error.HTTPError as e:
            rejected = e.code == 400
        after = proxy_view()
        ok &= check(
            "A6 跟随全局却无全局地址 ⇒ 400 且内存不变",
            rejected and before == after,
            f"400={rejected} changed={before != after}",
        )
    finally:
        # A7 还原：逐字段比对原快照。
        restore = {
            "mode": snap["mode"],
            "url": snap.get("url") or "",
            "tgMode": snap["tgMode"],
            "tgUrl": snap.get("tgUrl") or "",
            "globalUrl": snap.get("globalUrl") or "",
        }
        try:
            http("PUT", "/api/config/proxy", restore, timeout=20)
            back = proxy_view()
            same = all(
                back.get(k) == snap.get(k)
                for k in ("mode", "url", "tgMode", "tgUrl", "globalUrl")
            )
            ok &= check(
                "A7 验收夹具自清：配置已逐字段还原",
                same,
                f"expected={ {k: snap.get(k) for k in ('mode','url','tgMode','tgUrl','globalUrl')} } "
                f"actual={ {k: back.get(k) for k in ('mode','url','tgMode','tgUrl','globalUrl')} }",
            )
        except Exception as e:  # noqa: BLE001
            ok &= check("A7 验收夹具自清：配置已逐字段还原", False, f"restore failed: {e}")
    return ok


def frontend_checks():
    src = read_text(PANEL)
    ok = True

    ok &= check(
        "B1 两侧各三态的 testid 齐备",
        "data-testid={`${side.testPrefix}-${opt.value}`}" in src
        and all(
            f"testPrefix: '{p}'" in src for p in ("download-proxy", "tg-proxy")
        )
        and all(
            f"value: '{v}'" in src for v in ("follow", "custom", "direct")
        ),
        "follow/custom/direct 三态缺一即有一侧无法独立表达",
    )

    ok &= check(
        "B2 全局地址输入框恒定可编辑",
        'data-testid="global-proxy-url"' in src
        and "disabled={!globalProxyUrl.trim()}" not in src.split('data-testid="global-proxy-url"')[0][-400:],
        "地址是配置本身，不能从属于开关",
    )

    ok &= check(
        "B3 两侧的 setMode 各自独立，互不代写",
        "setMode: setDownloadProxyMode" in src and "setMode: setTgProxyMode" in src,
        "下载侧 handler 不得写 TG 状态，反之亦然",
    )

    ok &= check(
        "B4 wire 映射三态正确（follow=空 url / inherit）",
        "mode: downloadProxyMode === 'direct' ? 'direct' : 'custom'" in src
        and "url: downloadProxyMode === 'custom' ? downloadProxyUrl.trim() : ''" in src
        and "'inherit'" in src
        and "tgUrl: tgProxyMode === 'custom' ? tgProxyUrl.trim() : ''" in src
        and "globalUrl," in src,
        "persistProxy 必须分别推导三段 wire",
    )

    ok &= check(
        "B5 「跟随全局」无全局地址时保存被禁用（错误状态不可表达）",
        "followWithoutAddress" in src and "followWithoutAddress ||" in src,
        "禁止保存一个无处可跟的状态",
    )

    ok &= check(
        "B6 已无旧的排他总闸与第二份地址真源",
        "global-proxy-on" not in src
        and "global-proxy-off" not in src
        and "tg-proxy-mode-custom" not in src
        and "tg-proxy-url" not in src,
        "总闸与专属三档都是被取代的旧模型",
    )
    return ok


def self_test():
    """反向证伪：把两侧联动/断链写回副本，相关判据必须 FAIL。"""
    src = read_text(PANEL)
    ok = True

    broken = src.replace(
        "setMode: setDownloadProxyMode,", "setMode: setTgProxyMode,", 1
    )
    if broken == src:
        ok &= check("C1 反向注入点存在（下载侧 setMode）", False, "未找到原文")
    else:
        ok &= check(
            "C2 下载侧改写 TG 状态后 B3 必然失败",
            "setMode: setDownloadProxyMode" not in broken,
            "注入生效",
        )

    broken2 = src.replace(
        "url: downloadProxyMode === 'custom' ? downloadProxyUrl.trim() : ''",
        "url: downloadProxyUrl.trim()",
        1,
    )
    if broken2 == src:
        ok &= check("C3 反向注入点存在（下载侧 url 映射）", False, "未找到原文")
    else:
        ok &= check(
            "C4 下载侧 url 映射断链后 B4 必然失败",
            "url: downloadProxyMode === 'custom' ? downloadProxyUrl.trim() : ''"
            not in broken2,
            "注入生效",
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
