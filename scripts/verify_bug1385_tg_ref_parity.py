#!/usr/bin/env python3
"""BUG-1385 parity verifier: tg-ref must match built-in TG G1-G10 baseline.

判据来源：
  docs/design/decisions/tg-plugin-reference-migration-plan-2026-11-19.md §3 G1-G10
  docs/design/decisions/tg-plugin-reference-migration-plan-2026-11-19.md §5.1
    「后续任何『插件版没有』都判 NG，不解释成『插件形态差异』」
  docs/design/specs/feature-plugins.md §2 能力目录 / §13.3 核心流程

本脚本冻结「插件版相对内置 TG 的功能/流程对等」；当前 tg-ref 预期为红。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REF = (ROOT / ".." / "orig-hub-tg-ref").resolve()


def read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def live() -> dict[str, str]:
    return {
        "toml": read(REF / "plugin.toml"),
        "list_ui": read(REF / "ui" / "list.json"),
        "messages_ui": read(REF / "ui" / "messages.json"),
        "server": read(REF / "server.js"),
        "ohplug": "yes" if (REF / "tg-ref.ohplug").exists() else "no",
    }


def provides(s: dict[str, str]) -> set[str]:
    m = re.search(r"provides\s*=\s*\[([^\]]*)\]", s["toml"])
    if not m:
        return set()
    return {x.strip().strip('"\'') for x in m.group(1).split(",")}


def ui_json(s: dict[str, str], key: str) -> dict:
    try:
        obj = json.loads(s[key])
    except json.JSONDecodeError:
        return {}
    return obj if isinstance(obj, dict) else {}


def g1(s: dict[str, str]) -> bool:
    """频道树 / 当前频道切换：需要树布局 + tree 端点。"""
    layout = ui_json(s, "list_ui").get("layout")
    return layout in {"tree", "tree-stream"} and "pathname === '/tree'" in s["server"]


def g2(s: dict[str, str]) -> bool:
    """相册组消息流 / 组内多选：需要 selection 绑定 + items 端点。"""
    doc = ui_json(s, "messages_ui")
    return "selection" in doc and "pathname === '/sources/items'" in s["server"]


def g3(s: dict[str, str]) -> bool:
    """筛选词 / 搜索：需要 filters 声明 + search 端点。"""
    doc = ui_json(s, "list_ui")
    return "filters" in doc and "pathname === '/search'" in s["server"]


def g4(s: dict[str, str]) -> bool:
    """批量入库 / 组入库：selection 绑定必须进 submitBody。"""
    return "$selected.ids" in s["messages_ui"] and "$selected.groupIds" in s["messages_ui"]


def g5(s: dict[str, str]) -> bool:
    """缓存过程态：manifest 必须声明 tasks 能力。"""
    return "tasks" in provides(s)


def g6(s: dict[str, str]) -> bool:
    """账号登录：phone-code 能力或账号页声明。"""
    p = provides(s)
    return "account.flow" in p or bool(re.search(r'id\s*=\s*"account"', s["toml"]))


def g7(s: dict[str, str]) -> bool:
    """APP_ID/APP_HASH 配置：标准 schema 声明。"""
    return "config.schema" in provides(s) or "settings.schema" in provides(s) or "config_schema" in s["toml"]


def g8(s: dict[str, str]) -> bool:
    """在线预览：短时 ticket 端点。"""
    return "pathname === '/preview-ticket'" in s["server"]


def g9(s: dict[str, str]) -> bool:
    """生命周期 / 启停：插件包存在。"""
    return s["ohplug"] == "yes"


def g10(s: dict[str, str]) -> bool:
    """conformance：G1-G9 必须全部成立。"""
    return all(fn(s) for _, fn in RULES[:9])


RULES = [
    ("G1 频道树 / 当前频道切换", g1),
    ("G2 相册组消息流 / 组内多选", g2),
    ("G3 筛选词 / 搜索", g3),
    ("G4 批量入库 / 组入库", g4),
    ("G5 缓存过程态", g5),
    ("G6 账号登录 phone-code", g6),
    ("G7 APP_ID/APP_HASH 配置 schema", g7),
    ("G8 在线预览 ticket", g8),
    ("G9 生命周期 / .ohplug 包", g9),
    ("G10 conformance 全量通过", g10),
]


def mutations() -> dict[str, tuple[str, object]]:
    return {
        RULES[0][0]: ("list_ui", lambda x: x.replace('"tree-stream"', '"card"')),
        RULES[1][0]: ("messages_ui", lambda x: x.replace('"selection"', '"rows"')),
        RULES[2][0]: ("list_ui", lambda x: x.replace('"filters"', '"columns"')),
        RULES[3][0]: ("messages_ui", lambda x: x.replace("$selected.groupIds", "$row.groupId")),
        RULES[4][0]: ("toml", lambda x: x.replace('"tasks"', '"noop"')),
        RULES[5][0]: ("toml", lambda x: x.replace('"account.flow"', '"noop"').replace('id = "account"', 'id = "messages"')),
        RULES[6][0]: ("toml", lambda x: x.replace('"config.schema"', '"noop"')),
        RULES[7][0]: ("server", lambda x: x.replace("pathname === '/preview-ticket'", "pathname === '/nope'")),
        RULES[8][0]: ("ohplug", lambda x: "no"),
        RULES[9][0]: ("messages_ui", lambda x: x.replace("$selected.ids", "$row.id")),
    }


def self_test() -> int:
    base = fixture()
    passed = 0
    for name, fn in RULES:
        field, mutate = mutations()[name]
        before = fn(base)
        after = fn({**base, field: mutate(base[field])})
        good = before and not after
        passed += int(good)
        print(f"{'PASS' if good else 'FAIL'}  self-test {name} 判红")
    print(f"self-test: {passed}/{len(RULES)}")
    return 0 if passed == len(RULES) else 1


def fixture() -> dict[str, str]:
    return {
        "toml": 'provides = ["health", "tasks", "monitor", "ingest", "account.flow", "config.schema"]\n'
                '[[ui_page]]\nid = "account"\n',
        "list_ui": json.dumps({
            "layout": "tree-stream",
            "filters": [{"key": "keyword", "label": "关键词"}],
            "actions": [{"id": "open", "intent": "drill"}],
        }, ensure_ascii=False),
        "messages_ui": json.dumps({
            "selection": {"ids": "$selected.ids", "groupIds": "$selected.groupIds"},
            "actions": [{"id": "ingest", "intent": "ingest", "flow": {
                "submitBody": {"ids": "$selected.ids", "groupIds": "$selected.groupIds"}}}],
        }, ensure_ascii=False),
        "server": "\n".join((
            "if (pathname === '/tree') {}",
            "if (pathname === '/sources/items') {}",
            "if (pathname === '/search') {}",
            "if (pathname === '/preview-ticket') {}",
        )),
        "ohplug": "yes",
    }


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    s = live()
    failed = []
    for name, fn in RULES:
        good = fn(s)
        print(f"{'PASS' if good else 'FAIL'}  {name}")
        if not good:
            failed.append(name)
    print(f"verify_bug1385_tg_ref_parity: {'OK' if not failed else 'FAIL'} ({len(RULES) - len(failed)}/{len(RULES)})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
