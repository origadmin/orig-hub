#!/usr/bin/env python3
# verify_bug935_proxy_split.py
#
# BUG-935 二次裁定验收：**一个代理地址 + 下载/TG 两个独立开关**。
#
# 背景（用户 2026-11-12 原话）：「但是,如果需要TG走,正常下载不走呢? 这点需要考虑.」
# 上一版把「全局代理开启」做成排他强制 —— 开则下载必走、关则全灭，于是
# 「TG 走代理 + 下载直连」这一真实场景在 UI 与 wire 上都不可表达。
#
# 本脚本断言两件事，缺一不可：
#   A. **真实运行栈**（daemon 19786）：四种组合下 wire 字段与 TG 注入值各自成立，
#      且两侧互不影响 —— 尤其 A3「下载 direct + TG custom」必须同时出现在同一份配置里。
#   B. **前端源码接线**：两个开关是独立控件（下载开关的 handler 不得同时改 TG 状态），
#      且不再存在只读提示式的假控件。
#
# 验收纪律：脚本自己还原被改的代理配置（A6 逐字段比对），不留脏数据；
# daemon 不可达时报 BLOCKED 而不是 PASS（「取不到」≠「没有」）。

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


def put_proxy(mode, url, tg_mode, tg_url):
    body = {"mode": mode, "url": url, "tgMode": tg_mode, "tgUrl": tg_url}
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

    # 用「当前已配置地址」做被测地址，避免引入新外部依赖；没有则用回环占位值。
    addr = (snap.get("url") or snap.get("tgUrl") or "").strip() or "http://127.0.0.1:7897"
    print(f"     probe address = {addr}")

    ok = True
    try:
        # A3 是用户提出的核心组合，先跑它：下载直连 + TG 走代理。
        st, v = put_proxy("direct", addr, "custom", addr)
        ok &= check(
            "A3 下载直连 + TG 走代理（用户核心诉求）",
            st == 200
            and v["mode"] == "direct"
            and v["tgMode"] == "custom"
            and v["tgUrl"] == addr
            and v.get("tgEffective") == addr,
            f"status={st} mode={v.get('mode')} tgMode={v.get('tgMode')} "
            f"tgUrl={v.get('tgUrl')} tgEffective={v.get('tgEffective')}",
        )

        # A3 的回读必须同源 —— 保存返回值与 GET 结果不一致即为假绿。
        got = proxy_view()
        ok &= check(
            "A3b 保存返回与 GET /api/config 回读一致",
            got["mode"] == "direct" and got["tgMode"] == "custom" and got["tgUrl"] == addr,
            f"GET mode={got['mode']} tgMode={got['tgMode']} tgUrl={got['tgUrl']}",
        )

        # A4 反向：下载走代理 + TG 直连。
        st, v = put_proxy("custom", addr, "direct", "")
        ok &= check(
            "A4 下载走代理 + TG 直连（反向组合）",
            st == 200
            and v["mode"] == "custom"
            and v["url"] == addr
            and v["tgMode"] == "direct"
            and v.get("tgEffective") is None,
            f"status={st} mode={v.get('mode')} tgMode={v.get('tgMode')} "
            f"tgEffective={v.get('tgEffective')}",
        )

        # A2 双开：仍然可表达（排他降级为默认，而不是被删除）。
        st, v = put_proxy("custom", addr, "custom", addr)
        ok &= check(
            "A2 双开：下载与 TG 共用同一地址",
            st == 200
            and v["mode"] == "custom"
            and v["tgMode"] == "custom"
            and v.get("tgEffective") == addr,
            f"status={st} mode={v.get('mode')} tgMode={v.get('tgMode')} tgEffective={v.get('tgEffective')}",
        )

        # A5 双关：全部直连。
        st, v = put_proxy("direct", addr, "direct", "")
        ok &= check(
            "A5 双关：两侧都直连",
            st == 200 and v["mode"] == "direct" and v["tgMode"] == "direct" and v.get("tgEffective") is None,
            f"status={st} mode={v.get('mode')} tgMode={v.get('tgMode')} tgEffective={v.get('tgEffective')}",
        )

        # 拒绝路径零副作用：custom 无地址必须 400，且不把配置改成半截。
        before = proxy_view()
        try:
            http("PUT", "/api/config/proxy", {"mode": "custom", "url": "", "tgMode": "direct", "tgUrl": ""})
            rejected = False
        except urllib.error.HTTPError as e:
            rejected = e.code == 400
        after = proxy_view()
        ok &= check(
            "A6 非法写入 400 且内存配置不变",
            rejected and before == after,
            f"400={rejected} changed={before != after}",
        )
    finally:
        # A7 还原：逐字段比对原快照，先清 tgUrl 再按原值写回。
        restore = {
            "mode": snap["mode"],
            "url": snap.get("url") or "",
            "tgMode": snap["tgMode"],
            "tgUrl": snap.get("tgUrl") or "",
        }
        try:
            http("PUT", "/api/config/proxy", restore, timeout=20)
            back = proxy_view()
            same = all(
                back.get(k) == snap.get(k) for k in ("mode", "url", "tgMode", "tgUrl")
            )
            ok &= check(
                "A7 验收夹具自清：配置已逐字段还原",
                same,
                f"expected={ {k: snap.get(k) for k in ('mode','url','tgMode','tgUrl')} } "
                f"actual={ {k: back.get(k) for k in ('mode','url','tgMode','tgUrl')} }",
            )
        except Exception as e:  # noqa: BLE001
            ok &= check("A7 验收夹具自清：配置已逐字段还原", False, f"restore failed: {e}")
    return ok


def frontend_checks():
    src = read_text(PANEL)
    ok = True

    ok &= check(
        "B1 两个使用方开关各自独立渲染",
        'data-testid={opt.testId}' in src
        and all(
            f"testId: '{t}'" in src
            for t in ("download-proxy-on", "download-proxy-off", "tg-proxy-on", "tg-proxy-off")
        ),
        "四个 testid 缺一即有一侧不可单独控制",
    )

    # 下载开关的 handler 必须只碰下载状态：一旦同时写 tgProxyMode，UI 又变回联动。
    dl_handlers = re.findall(r"toggle: \(\) => ([^\n,]+)", src)
    ok &= check(
        "B2 下载开关的 handler 不触碰 TG 状态",
        bool(dl_handlers)
        and not any("TgProxyMode" in h for h in dl_handlers[:2])
        and all("setDownloadProxyOn" in h for h in dl_handlers[:2]),
        f"handlers={dl_handlers[:2]}",
    )
    tg_handlers = [h for h in dl_handlers if "TgProxyMode" in h]
    ok &= check(
        "B3 TG 开关的 handler 不触碰下载状态",
        len(tg_handlers) == 2 and not any("DownloadProxyOn" in h for h in tg_handlers),
        f"tg handlers={tg_handlers}",
    )

    # wire 映射必须「两侧各写各的」：下载开关只决定 proxy.mode，TG 开关只决定 tgMode。
    ok &= check(
        "B4 保存时两侧各自写入，互不代写",
        "mode: downloadProxyOn ? 'custom' : 'direct'" in src
        and "tgMode: tgProxyOn ? 'custom' : 'direct'" in src
        and "tgUrl: tgProxyOn ? url : ''" in src,
        "persistProxy 必须由两个开关分别推导 wire 值",
    )

    # 地址输入框不再被总闸 disable —— 否则「填地址才能开代理」会死锁。
    m = re.search(r'data-testid="global-proxy-url"', src)
    near = src[max(0, m.start() - 600) : m.start()] if m else ""
    ok &= check(
        "B5 地址输入框恒定可编辑（无 disabled 死锁）",
        bool(m) and "disabled={!globalProxyOn}" not in near,
        "地址是配置本身，不能从属于开关",
    )

    # 旧的三档 TG 专属 UI 必须已删（否则仍是第二份地址真源）。
    ok &= check(
        "B6 已无 TG 专属地址输入框与三档选择",
        "tg-proxy-mode-custom" not in src and 'data-testid="tg-proxy-url"' not in src,
        "第二份地址 = 第四真源复活",
    )
    return ok


def self_test():
    """反向证伪：把联动写回副本，B2 必须失败 —— 证明断言有牙。"""
    src = read_text(PANEL)
    broken = src.replace(
        "toggle: () => setDownloadProxyOn(true),",
        "toggle: () => { setDownloadProxyOn(true); setTgProxyMode('custom') },",
        1,
    )
    if broken == src:
        check("C1 反向注入点存在", False, "未找到下载开关 handler 原文")
        return False
    dl = re.findall(r"toggle: \(\) => ([^\n,]+)", broken)
    caught = any("TgProxyMode" in h for h in dl[:2])
    ok = check("C2 注入联动后 B2 判据必然失败", caught, f"handlers={dl[:2]}")
    return ok


def main():
    live_ok = live_matrix()
    fe_ok = frontend_checks()
    if "--self-test" in sys.argv:
        st_ok = self_test()
    else:
        st_ok = True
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
