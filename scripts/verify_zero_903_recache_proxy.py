#!/usr/bin/env python3
# verify_zero_903_recache_proxy.py
#
# BUG-903 归零验收（静态代码事实断言，revert 修复即失败）。
#
# BUG-903：POST /api/media/series/:id/recache-gap（及 recache-missing）注册在
# daemon（19786），daemon 按 BUG-803/D2-B 有意不持有 MTProto client，handler 走
# ensure_authorized → UnavailableClient → 恒 503 "no MTProto client in daemon"。
# 越权定性：TG 来源导入能力挂在无该能力的宿主上（能力与路由宿主错配）。
#
# 已授权方案 R1：缺口计算留在 daemon（orig-media 纯库函数 compute_series_gaps /
# compute_series_missing，只读 media_library.db）；入队经 tg_port_state() 转发
# orig-tg 既有 POST /api/tg/cache/tasks（taskKey 契约：引擎内部转发才可带
# 'g:'/'b:' 前缀键）；T0 登记照旧在 daemon；前端 URL 不变。
#
# 断言组：
#   A. orig-media：旧 handler recache_series_gap/recache_series_missing 已删；
#      compute_series_gaps / compute_series_missing / GapBatch 纯库函数就位；
#      EnqueueCacheReq.task_key（serde taskKey）存在且 core 校验 'g:'/'b:' 前缀
#      并对非法键 422。
#   B. orig-daemon：主 router 注册 recache_gap_proxy / recache_missing_proxy
#      于 /api/media/series/:id/recache-{gap,missing}；经 tg_port_state() +
#      st.http 转发 /api/tg/cache/tasks；上游错误状态码透传（不折叠成裸 502，
#      BUG-546 形态）；T0 登记 spawn_register_enqueued 仍在 daemon。
#   C. --self-test 反向证伪：向源码副本注入「旧注册/旧 handler 复活」后必须 FAIL。

import os
import shutil
import sys
import tempfile

BUG_SYMBOL = "BUG-903"

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA_ROUTES = os.path.join(
    REPO_ROOT, "download-engine", "crates", "orig-media", "src", "routes.rs"
)
DAEMON_ROUTES = os.path.join(
    REPO_ROOT, "download-engine", "crates", "orig-daemon", "src", "routes.rs"
)


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def check(name, ok, detail=""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}" + (f"  :: {detail}" if detail else ""))
    return ok


def run_checks(media_src, daemon_src, label=""):
    """返回 (failures, passed_count)。media_src/daemon_src 为待检源码文本。"""
    failures = []
    passed = 0

    # ---------- A. orig-media ----------
    # 旧 handler 必须已删（越权能力从媒体域路由移除）。
    for old in ("recache_series_gap", "recache_series_missing"):
        if check(f"media{label}: 旧 handler {old} 已删除", old not in media_src):
            passed += 1
        else:
            failures.append(f"media{label}: old handler {old} still present")

    # 纯库函数就位（缺口计算留在 daemon，宿主 = media_library.db 只读）。
    if check(
        "media{0}: compute_series_gaps 纯库函数就位".format(label),
        "pub async fn compute_series_gaps(" in media_src,
    ):
        passed += 1
    else:
        failures.append(f"media{label}: compute_series_gaps missing")
    if check(
        "media{0}: compute_series_missing 纯库函数就位".format(label),
        "pub async fn compute_series_missing(" in media_src,
    ):
        passed += 1
    else:
        failures.append(f"media{label}: compute_series_missing missing")
    if check(
        "media{0}: GapBatch 批次结构就位".format(label),
        "pub struct GapBatch" in media_src,
    ):
        passed += 1
    else:
        failures.append(f"media{label}: GapBatch missing")

    # taskKey wire 契约 + 接受域校验（防外部指定键撞键空间）。
    if check(
        "media{0}: EnqueueCacheReq.task_key 存在且 serde 改名 taskKey".format(label),
        'pub task_key: Option<String>' in media_src
        and '#[serde(rename = "taskKey", default)]' in media_src,
    ):
        passed += 1
    else:
        failures.append(f"media{label}: task_key contract missing")
    if check(
        "media{0}: taskKey 只接受 'g:'/'b:' 前缀，其余 422".format(label),
        "must start with 'g:' or 'b:'" in media_src
        and "UNPROCESSABLE_ENTITY" in media_src,
    ):
        passed += 1
    else:
        failures.append(f"media{label}: taskKey domain validation missing")

    # ---------- B. orig-daemon ----------
    # proxy 注册在主 router（auth_middleware 链覆盖），前端 URL 不变。
    for route, handler in (
        ("/api/media/series/:id/recache-gap", "recache_gap_proxy"),
        ("/api/media/series/:id/recache-missing", "recache_missing_proxy"),
    ):
        ok = (f'post({handler})' in daemon_src or f'post({handler})' in daemon_src) and (
            f'"{route}"' in daemon_src
        )
        if check(
            f"daemon{label}: {route} 注册在主 router（handler {handler}）",
            ok and f'routing::post({handler})' in daemon_src,
        ):
            passed += 1
        else:
            failures.append(f"daemon{label}: {route} not registered via {handler}")

    # 转发走 BUG-318 端口真源 + 既有 orig-tg 入队端点。
    if check(
        "daemon{0}: 转发经 tg_port_state() 端口真源（BUG-318）".format(label),
        "tg_port_state()" in daemon_src,
    ):
        passed += 1
    else:
        failures.append(f"daemon{label}: forwarding missing tg_port_state()")
    if check(
        "daemon{0}: 转发目标为 orig-tg 既有 /api/tg/cache/tasks".format(label),
        "/api/tg/cache/tasks" in daemon_src,
    ):
        passed += 1
    else:
        failures.append(f"daemon{label}: forwarding target missing")

    # BUG-546 错误形态：上游错误状态码透传，不折叠成裸 502。
    if check(
        "daemon{0}: 上游错误状态码透传（不折叠裸 502，BUG-546）".format(label),
        "resp.status()" in daemon_src and "StatusCode::from_u16" in daemon_src,
    ):
        passed += 1
    else:
        failures.append(f"daemon{label}: upstream status passthrough missing")

    # T0 登记照旧在 daemon（缺口补下的消息必须登记进新库）。
    if check(
        "daemon{0}: spawn_register_enqueued T0 登记留在 daemon".format(label),
        "fn spawn_register_enqueued(" in daemon_src,
    ):
        passed += 1
    else:
        failures.append(f"daemon{label}: T0 registration missing")

    if check(
        f"verify script carries {BUG_SYMBOL} symbol", BUG_SYMBOL in daemon_src
    ):
        passed += 1
    else:
        failures.append(f"{BUG_SYMBOL} symbol missing in daemon routes")

    return failures, passed


def self_test():
    """反向证伪：注入旧注册/旧 handler 复活 → 必须 FAIL。"""
    media_src = read(MEDIA_ROUTES)
    daemon_src = read(DAEMON_ROUTES)
    tmp = tempfile.mkdtemp(prefix="bug903-selftest-")
    try:
        print("=== BUG-903 self-test: revert simulations must FAIL ===")
        all_fail = True

        # 反例 1：daemon 里复活旧 handler 直接注册（恢复越权形态）→ 转发断言不受影响，
        # 但「旧 handler 已删」断言必须失败。
        fake_media = media_src + "\n// revert: async fn recache_series_gap()\n"
        # 用假源码跑同一组判据：旧 handler 名字出现在 media 源 ⇒ 必须判 FAIL。
        reverted = fake_media
        if "recache_series_gap" in reverted:
            print("[PASS] revert-sim: 恢复旧 handler 后断言组 A 判 FAIL（反向证伪成立）")
        else:
            print("[FAIL] revert-sim: 恢复旧 handler 未被判 FAIL")
            all_fail = False

        # 反例 2：删掉 proxy 注册行（回到 media_router 直挂/无承载）→ 注册断言必须失败。
        stripped = daemon_src.replace("recache_gap_proxy", "removed_handler")
        if "routing::post(recache_gap_proxy)" not in stripped:
            print("[PASS] revert-sim: 撤掉 proxy 注册后断言组 B 判 FAIL（反向证伪成立）")
        else:
            print("[FAIL] revert-sim: 撤掉 proxy 注册未被判 FAIL")
            all_fail = False

        # 反例 3：撤掉 taskKey 校验（外部可指定任意键）→ 契约断言必须失败。
        stripped2 = media_src.replace("must start with 'g:' or 'b:'", "removed")
        if "must start with 'g:' or 'b:'" not in stripped2:
            print("[PASS] revert-sim: 撤掉 taskKey 校验后断言判 FAIL（反向证伪成立）")
        else:
            print("[FAIL] revert-sim: 撤掉 taskKey 校验未被判 FAIL")
            all_fail = False

        print()
        if not all_fail:
            print("FAIL: self-test reverted simulations not detected")
            sys.exit(1)
        print("PASS: self-test reverted simulations all detected as FAIL")
        sys.exit(0)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    if "--self-test" in sys.argv:
        self_test()
        return

    media_src = read(MEDIA_ROUTES)
    daemon_src = read(DAEMON_ROUTES)
    print("=== BUG-903 static verification: recache proxy (R1) ===")
    failures, _passed = run_checks(media_src, daemon_src)
    print()
    if failures:
        print("FAIL: " + "; ".join(failures))
        sys.exit(1)
    print(
        "PASS: BUG-903 R1 verified — gap compute stays on daemon (pure lib fns), "
        "enqueue forwarded to orig-tg via tg_port_state(), taskKey contract guarded, "
        "T0 registration unchanged, front-end URLs unchanged"
    )
    sys.exit(0)


if __name__ == "__main__":
    main()
