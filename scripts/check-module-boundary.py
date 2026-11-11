#!/usr/bin/env python3
"""模块边界门禁（BUG-803 / 2026-11-04）：让「继续往 TG 插件里堆媒体代码」立刻红。

用户裁定：「ffmpeg 和 tg 都是插件，两方绝对不应该存在任何关系；媒体库是 TG 插件
无关性；TG 唯一允许知道的是 daemon 提供的接口」。因此目标态是：

    orig-tg 里 `/api/media/*` 路由 = 0
    orig-tg 里 ffmpeg spawn/路径解析 = 0
    daemon 里 `/api/media/*` 路由 > 0

剥离是一次大迁移（见 docs/bugs/BUG-805.md / BUG-807.md），历史债不可能一次清零。
本门禁采用**基线只减不增**：把 2026-11-04 实测的存量钉成上限，任何新增越权
（新加一条媒体路由、新加一处 ffmpeg spawn）当场 FAIL，交付链阻断。存量清零由
`--strict` 判定，等 805/807 完成后切换为默认。

用法：
    python scripts/check-module-boundary.py              # 交付链常态（基线不增）
    python scripts/check-module-boundary.py --strict     # 剥离完成后的目标态
    python scripts/check-module-boundary.py --selftest   # 反向证伪：装回一处越权必红

Exit: 0 = PASS；1 = FAIL。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
TG_ROUTES = REPO / "download-engine" / "crates" / "orig-tg" / "src" / "routes.rs"
TG_SRC = REPO / "download-engine" / "crates" / "orig-tg" / "src"
DAEMON_ROUTES = REPO / "download-engine" / "crates" / "orig-daemon" / "src" / "routes.rs"

# 2026-11-04 实测基线（不是拍脑袋）：见 docs/bugs/BUG-803.md「实测取证」。
BASE_TG_MEDIA_ROUTES = 17
BASE_TG_FFMPEG_SPAWN = 11
BASE_TG_MEDIA_STORE = 2  # 实测 orig-tg/src 内 orig_media::store 非注释出现次数（正则口径，BUG-865）

MEDIA_ROUTE_RE = re.compile(r'\.route\(\s*"/api/media')
SPAWN_RE = re.compile(r"hidden_tokio_command|ffmpeg_bin|ff_tool\.path|Command::new")
STORE_RE = re.compile(r"orig_media::store")


def count_code_lines(text: str, pattern: re.Pattern) -> int:
    """按**代码行**计数（不是全文出现次数、不算注释行）。

    实测教训（2026-11-04）：全文 `findall` 因 `\\s*` 可跨行，数出 53，
    而 `grep -c` 与逐行扫描都是 17 —— 两套口径混用造成假红。门禁只认一种口径。
    """
    return sum(
        1 for line in text.splitlines()
        if not line.lstrip().startswith("//") and pattern.search(line)
    )


def tg_media_routes(text: str) -> int:
    return count_code_lines(text, MEDIA_ROUTE_RE)


def tg_ffmpeg_spawn() -> int:
    return sum(
        count_code_lines(p.read_text(encoding="utf-8", errors="replace"), SPAWN_RE)
        for p in sorted(TG_SRC.glob("*.rs"))
    )


def daemon_media_routes(text: str) -> int:
    return count_code_lines(text, MEDIA_ROUTE_RE)


def count_store_refs(text: str) -> int:
    return count_code_lines(text, STORE_RE)


def tg_store_refs() -> int:
    return sum(
        count_store_refs(p.read_text(encoding="utf-8", errors="replace"))
        for p in sorted(TG_SRC.glob("*.rs"))
    )


def selftest(tg_text: str) -> int:
    """必中反例：往内存里装回一条越权路由，检测器必须数得出来且 strict 必红。

    BUG-805 / D2-B 之后目标态是 `orig-tg` **零**媒体路由，牙齿判据不能再拿
    D2-A 时代的基线 17 比大小：注入后只有 1 条，`1 > 17` 恒假 ⇒ 自检永远红、
    反而失去牙齿。目标态下「出现任何一条」就已经是回归。
    """
    injected = tg_text + '\n        .route("/api/media/__teeth_probe", get(noop))\n'
    before = tg_media_routes(tg_text)
    after = tg_media_routes(injected)
    detected = after == before + 1 and after > 0
    strict_rejects = after != 0
    ok = detected and strict_rejects
    print(f"selftest: media routes before={before} after_injection={after} "
          f"baseline={BASE_TG_MEDIA_ROUTES} "
          f"detected={'PASS' if detected else 'FAIL'} "
          f"strict_would_reject={'PASS' if strict_rejects else 'FAIL'}")

    # 第三条判据：orig-tg/src 内 orig_media::store 出现次数必须为 0
    injected_store = tg_text + '\n    let _s = orig_media::store::Store::open(&db);\n'
    s_before = count_store_refs(tg_text)
    s_after = count_store_refs(injected_store)
    s_detected = s_after == s_before + 1 and s_after > 0
    s_rejects = s_after != 0
    ok = ok and s_detected and s_rejects
    print(f"selftest: store refs before={s_before} after_injection={s_after} "
          f"detected={'PASS' if s_detected else 'FAIL'} "
          f"would_reject={'PASS' if s_rejects else 'FAIL'}")
    return 0 if ok else 1


def main() -> int:
    strict = "--strict" in sys.argv
    if not TG_ROUTES.is_file() or not DAEMON_ROUTES.is_file():
        print("FAIL 边界门禁: 找不到 orig-tg / orig-daemon 的 routes.rs")
        return 1
    tg_text = TG_ROUTES.read_text(encoding="utf-8", errors="replace")
    if "--selftest" in sys.argv:
        return selftest(tg_text)

    routes = tg_media_routes(tg_text)
    spawns = tg_ffmpeg_spawn()
    store_refs = tg_store_refs()
    core_routes = daemon_media_routes(
        DAEMON_ROUTES.read_text(encoding="utf-8", errors="replace")
    )
    print(f"boundary: orig-tg media routes={routes}/{BASE_TG_MEDIA_ROUTES} "
          f"ffmpeg-spawn={spawns}/{BASE_TG_FFMPEG_SPAWN} "
          f"store-refs={store_refs}/{BASE_TG_MEDIA_STORE} "
          f"daemon media routes={core_routes}")

    failures = 0
    if routes > BASE_TG_MEDIA_ROUTES:
        print(f"FAIL 新增越权：orig-tg 的 /api/media/* 路由从 {BASE_TG_MEDIA_ROUTES} "
              f"涨到 {routes} —— 媒体库端点必须注册在 daemon（BUG-803）")
        failures += 1
    if spawns > BASE_TG_FFMPEG_SPAWN:
        print(f"FAIL 新增越权：orig-tg 的 ffmpeg spawn/路径命中从 {BASE_TG_FFMPEG_SPAWN} "
              f"涨到 {spawns} —— ffmpeg 唯一所有者是 daemon 媒体服务（BUG-803）")
        failures += 1
    if store_refs > BASE_TG_MEDIA_STORE:
        print(f"FAIL 媒体库归属回潮：orig-tg 内 orig_media::store 直引从基线 {BASE_TG_MEDIA_STORE} "
              f"涨到 {store_refs} 处（BUG-803/805/865）；store 必须迁出 orig-tg，"
              f"存量清零由 BUG-805/807 承接，门禁只拦「新增越权」")
        failures += 1

    if strict and (routes != 0 or spawns != 0 or core_routes == 0):
        print("FAIL 目标态未达成：orig-tg routes/spawn 必须为 0，且 daemon 必须注册媒体端点")
        failures += 1
    if not strict and (routes or spawns or core_routes == 0):
        print("WARN 剥离未完成（存量由 BUG-805 / BUG-807 承接）；"
              "本门禁当前只阻断「新增越权」，完成批次后切换 --strict")

    if failures:
        print("check-module-boundary: FAIL")
        return 1
    print("check-module-boundary: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
