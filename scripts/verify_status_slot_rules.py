#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""状态位 1:1 替换 / 唯一确认门禁（BUG-1279 用户裁定「修复规则!」）。

用户 2026-12-04 反复 NG 的根因不是某次手滑，而是规则只在人脑里：
  标记 → 替换原状态位 → 唯一确认；
实际却出现「删掉原徽标在别处加旁路摘要」「只看 0→≥1 不看最终态」
「判据只数按钮不读槽位文本」。本脚本把这条规则变成可反向证伪的门禁。

真源：docs/standards/status-slots.json（声明每个状态位的 renderer / mount /
valueSource / writeSource / verifier）。任何新增状态位先登记，再写代码。

用法：
  python scripts/verify_status_slot_rules.py           # 门禁
  python scripts/verify_status_slot_rules.py --self-test  # 六组反向证伪必须全红
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "docs" / "standards" / "status-slots.json"
SRC_ROOT = ROOT / "tauri-shell" / "src"


def read(rel: str) -> str:
    return (ROOT / rel).read_text(encoding="utf-8")


def renderer_ok(cfg: dict, text: str) -> bool:
    return cfg["rendererSlotToken"] in text and cfg["rendererIdsToken"] in text


def mount_ok(cfg: dict, text: str) -> bool:
    return text.count(cfg["mountAnchor"]) >= int(cfg["minMounts"])


def value_ok(cfg: dict, text: str) -> bool:
    return (
        all(tok in text for tok in cfg["requiredValueTokens"])
        and not any(tok in text for tok in cfg["forbiddenValueTokens"])
    )


def write_ok(cfg: dict, text: str) -> bool:
    return text.count(cfg["notifier"]) >= int(cfg["minNotifierCalls"])


def siblings_ok(cfg: dict, files: list[tuple[str, str]] | None = None) -> bool:
    """旁路摘要禁止在整个前端源码出现；可传内存变体供 self-test 用。"""
    if files is None:
        files = []
        for p in SRC_ROOT.rglob("*"):
            if p.is_file() and p.suffix in {".ts", ".tsx"}:
                files.append((str(p.relative_to(ROOT)), p.read_text(encoding="utf-8")))
    banned = cfg.get("forbiddenSiblingTestIds", [])
    return not any(any(tok in text for tok in banned) for _path, text in files)


def verifier_ok(cfg: dict, text: str) -> bool:
    """判据必须读固定槽位并断言其文本/id，不能只数入口是否存在。"""
    return all(tok in text for tok in cfg["verifierSlotAssertions"])


def run_gate() -> int:
    if not REGISTRY.is_file():
        print(f"FAIL 状态位注册表不存在：{REGISTRY.relative_to(ROOT)}")
        return 1
    cfg_all = json.loads(REGISTRY.read_text(encoding="utf-8"))
    failed = 0
    for cfg in cfg_all.get("slots", []):
        name = cfg["id"]
        renderer = read(cfg["renderer"])
        mount = read(cfg["mount"])
        value = read(cfg["valueSource"])
        write = read(cfg["writeSource"])
        verifier = read(cfg["verifier"])
        checks = [
            ("R1 固定槽位渲染器带同 testid 与 data-mark-ids", renderer_ok(cfg, renderer)),
            (f"R2 主备挂载点 ≥{cfg['minMounts']} 处", mount_ok(cfg, mount)),
            ("R3 值来自声明真源且未串到 media_tag", value_ok(cfg, value)),
            (f"R4 所有写入路径广播刷新（≥{cfg['minNotifierCalls']}）", write_ok(cfg, write)),
            ("R5 旁路摘要在源码中彻底退役", siblings_ok(cfg)),
            ("R6 判据读槽位文本/id而非只数存在", verifier_ok(cfg, verifier)),
        ]
        for label, ok in checks:
            print(f"{'PASS' if ok else 'FAIL'} {name} · {label}")
            failed += int(not ok)
    print(f"\nverify_status_slot_rules: {'PASS' if failed == 0 else 'FAIL'} ({failed} failed)")
    return 1 if failed else 0


def self_test() -> int:
    cfg = json.loads(REGISTRY.read_text(encoding="utf-8"))["slots"][0]
    renderer = read(cfg["renderer"])
    mount = read(cfg["mount"])
    value = read(cfg["valueSource"])
    write = read(cfg["writeSource"])
    verifier = read(cfg["verifier"])
    cases = [
        ("槽位渲染器丢 testid", not renderer_ok(cfg, renderer.replace(cfg["rendererSlotToken"], 'data-testid="other"'))),
        ("只挂载一处", not mount_ok(cfg, mount.replace(cfg["mountAnchor"], "<RetiredBadge", 1))),
        ("值真源串到 media_tag", not value_ok(cfg, value.replace("listMarks()", "listTags()"))),
        ("删写入广播", not write_ok(cfg, re.sub(re.escape(cfg["notifier"]), "", write))),
        (
            "装回旁路摘要",
            not siblings_ok(cfg, [("mutant.tsx", cfg["forbiddenSiblingTestIds"][0] )]),
        ),
        (
            "判据只看存在不读槽位",
            not verifier_ok(cfg, verifier.replace(cfg["verifierSlotAssertions"][0], "old-bypass-id")),
        ),
    ]
    passed = sum(int(ok) for _name, ok in cases)
    for name, ok in cases:
        print(f"  {'PASS' if ok else 'BROKEN'} {name}")
    print(f"verify_status_slot_rules --self-test: {passed}/{len(cases)}")
    return 0 if passed == len(cases) else 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    return self_test() if args.self_test else run_gate()


if __name__ == "__main__":
    sys.exit(main())
