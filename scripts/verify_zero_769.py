#!/usr/bin/env python3
"""BUG-769：链接卡「第 4 套缩略渲染 + 缺直接入库入口」的机器可核验收。

判据（docs/bugs/BUG-769.md）：
  处置 1 卡内缩略图只走 TgThumb，无 h-16 w-24 裸 img。
  处置 2 卡上有「缓存入库」，且复用既有 onBubbleCacheIngest → 同一个 FilterCacheDialog，
        不新造第二套入库链路。

用法：
  python scripts/verify_zero_769.py
  python scripts/verify_zero_769.py --self-test
"""

from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PANEL = "tauri-shell/src/components/TgPanel.tsx"
ZH = "tauri-shell/src/i18n/locales/zh-CN.json"
EN = "tauri-shell/src/i18n/locales/en-US.json"

REQUIRED: dict[str, list[str]] = {
    PANEL: [
        # 处置 1
        "<TgThumb",  # 卡片缩略走唯一原语
        "data-testid=\"tg-link-embed\"",
        # 处置 2：入口 + 数据转换 + 双语文案
        "data-testid=\"tg-link-ingest\"",
        "t('tg.linkIngest')",
        "t('tg.linkIngestHint')",
        "fromLive(p.chatId, { ...p.item, id: p.messageId })",
        "onIngest?: (item: FeedItem) => void",
        "onLinkIngest?: (item: FeedItem) => void",
        # 三处调用点都接上既有入库回调（搜索命中 1 + 气泡 2，经 onLinkIngest 透传）
        "onIngest={onBubbleCacheIngest}",
        "onIngest={onLinkIngest}",
        "onLinkIngest={onBubbleCacheIngest}",
        "const onBubbleCacheIngest = useEvent((item: FeedItem) =>",
        "setFilterCache({",  # 既有唯一入库面板
    ],
}

# 旧形态：装回去即 FAIL
FORBIDDEN: dict[str, list[str]] = {
    PANEL: [
        "h-16 w-24 object-cover",  # 第 4 套裸 img
        "直接入库按钮待",  # 「待实施」占位注释
    ],
}


def evaluate(panel: str, zh: dict, en: dict) -> list[str]:
    bad: list[str] = []
    for tok in REQUIRED[PANEL]:
        if tok not in panel:
            bad.append(f"  MISSING {PANEL}: {tok!r}")
    for tok in FORBIDDEN[PANEL]:
        if tok in panel:
            bad.append(f"  OLD-FORM {PANEL}: {tok!r}")
    # 三处 LinkEmbeds 调用都必须带 onIngest / 经 onLinkIngest（支持多行写法）
    lines = panel.splitlines()
    starts = [i for i, ln in enumerate(lines) if "<LinkEmbeds" in ln]
    if len(starts) < 3:
        bad.append(f"  LinkEmbeds 调用点不足 3 处（实测 {len(starts)}）")
    for i in starts:
        frag = "\n".join(lines[i : i + 5])
        if "onIngest=" not in frag:
            bad.append(f"  LinkEmbeds 调用未接入库 @ {i+1}: {frag.strip()[:110]}")
    for lang, data in (("zh-CN", zh), ("en-US", en)):
        for key in ("tg.linkIngest", "tg.linkIngestHint"):
            if not data.get(key):
                bad.append(f"  MISSING i18n {lang}: {key}")
    return bad


def load() -> tuple[str, dict, dict]:
    return (
        (ROOT / PANEL).read_text(encoding="utf-8"),
        json.loads((ROOT / ZH).read_text(encoding="utf-8")),
        json.loads((ROOT / EN).read_text(encoding="utf-8")),
    )


def self_test() -> int:
    panel, zh, en = load()
    if evaluate(panel, zh, en):
        print("FAIL self-test: 真实源码未通过，先修实现再谈证伪")
        return 1

    # ① 删掉入库按钮 ⇒ FAIL
    a = panel.replace('data-testid="tg-link-ingest"', 'data-testid="tg-link-open-app"')
    if not evaluate(a, zh, en):
        print("FAIL self-test ①: 删掉入库按钮仍判 PASS（恒绿风险）")
        return 1
    # ② 装回第 4 套裸 img ⇒ FAIL
    b = panel.replace("/* ★ BUG-769", '/* h-16 w-24 object-cover ★ BUG-769', 1)
    if not evaluate(b, zh, en):
        print("FAIL self-test ②: 装回裸 img 仍判 PASS（恒绿风险）")
        return 1
    # ③ 一处调用点不接 onIngest ⇒ FAIL
    c = panel.replace("onIngest={onLinkIngest}", "onOpen={onOpenLink}", 1)
    if not evaluate(c, zh, en):
        print("FAIL self-test ③: 断开一处入库接线仍判 PASS（恒绿风险）")
        return 1
    # ④ 缺 i18n ⇒ FAIL
    d = dict(en)
    d.pop("tg.linkIngest", None)
    if not evaluate(panel, zh, d):
        print("FAIL self-test ④: 缺英文文案仍判 PASS（恒绿风险）")
        return 1

    print("PASS self-test: 删按钮 / 装回裸 img / 断接线 / 缺文案 四种回退均 FAIL（反向证伪有效）")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    bad = evaluate(*load())
    if bad:
        print(f"FAIL BUG-769: {len(bad)} 项判据不满足")
        for b in bad:
            print(b)
        return 1
    print("PASS BUG-769: 缩略图唯一原语 TgThumb + 链接卡直接入库入口已复用 onBubbleCacheIngest/FilterCacheDialog，旧形态消失")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
