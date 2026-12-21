#!/usr/bin/env python3
"""隔离维度 × 动词 × 取值类 矩阵门禁（BUG-1394 / BUG-1397 结构性收口）。

单一真源：`download-engine/crates/orig-media/src/media.rs` 中
`// BEGIN ISOLATION_MATRIX` 与 `// END ISOLATION_MATRIX` 之间的常量。

判据：
  G1 矩阵声明存在且可解析
  G2 三个已知隔离维度齐全（content_type / kind / source）
  G3 每维度必须覆盖 5 个动词 + 4 个取值类（下限 / 中值 / 上限 / 空）
  G4 五个动词测试函数必须存在，且函数体必须引用 ISOLATION_MATRIX（禁空壳）
  G5 schema 反向核对：media_item 上新增的分类列必须登记进矩阵；
      新增列若不登记也不显式进非隔离白名单，门禁拒绝（判据有牙）。
  G6 --self-test 六类反向变异各自必须 FAIL。

用法：
  python scripts/check-test-matrix.py
  python scripts/check-test-matrix.py --self-test
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEDIA_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "media.rs"
SCHEMA_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "schema.rs"

BEGIN = "// BEGIN ISOLATION_MATRIX"
END = "// END ISOLATION_MATRIX"

EXPECTED_DIMENSIONS = ("content_type", "kind", "source")
EXPECTED_VERBS = ("create", "read", "update", "delete", "reindex")
EXPECTED_CLASSES = ("lower", "middle", "upper", "empty", "below_lower", "above_upper")

TEST_FUNCS = (
    "isolation_matrix_declaration_is_complete",
    "isolation_matrix_create_read_roundtrip",
    "isolation_matrix_update_changes_only_target",
    "isolation_matrix_delete_isolates_other_values",
    "isolation_matrix_reindex_preserves_values",
)

# media_item 上「不是身份隔离维度」的列。新增列若既不进矩阵也不进这里，G5 判红。
NON_ISOLATION_COLUMNS = frozenset({
    "id", "ref", "title", "file_path", "poster", "size", "duration",
    "width", "height", "added_at", "description", "source_title",
    "album_group", "cache_status", "content_hash", "file_uid",
    "format_json", "has_watermark", "watermark_verdict",
})


def parse_matrix(src: str) -> list[tuple[str, list[str], list[str]]]:
    """从源码常量解析 (维度, 动词列表, 取值类列表)。解析失败返回空列表。"""
    if BEGIN not in src or END not in src:
        return []
    block = src.split(BEGIN, 1)[1].split(END, 1)[0]
    rows = re.findall(
        r'\(\s*"([a-z_]+)"\s*,\s*&\[([^\]]*)\]\s*,\s*&\[([^\]]*)\]\s*\)',
        block,
    )
    out: list[tuple[str, list[str], list[str]]] = []
    for dim, verbs, classes in rows:
        out.append((
            dim,
            re.findall(r'"([a-z_]+)"', verbs),
            re.findall(r'"([a-z_]+)"', classes),
        ))
    return out


def function_body(src: str, name: str) -> str | None:
    """提取函数体（含签名），用于确认测试不是空壳。"""
    m = re.search(r"\bfn\s+" + re.escape(name) + r"\s*\(.*?\)", src, re.S)
    if not m:
        return None
    start = m.start()
    i = src.find("{", m.end())
    if i < 0:
        return None
    depth = 0
    for j in range(i, len(src)):
        if src[j] == "{":
            depth += 1
        elif src[j] == "}":
            depth -= 1
            if depth == 0:
                return src[start:j + 1]
    return None


def media_item_columns(schema: str, media: str) -> set[str]:
    """取 media_item 全部列 = CORE_DDL 建表列 + migrate 的 ALTER 补列。"""
    cols: set[str] = set()
    m = re.search(
        r"CREATE TABLE IF NOT EXISTS media_item\s*\((.*?)\);",
        schema,
        re.S,
    )
    if m:
        for line in m.group(1).splitlines():
            line = line.strip()
            if not line or line.startswith("--") or line.upper().startswith(("UNIQUE", "PRIMARY", "FOREIGN", "CHECK")):
                continue
            token = re.match(r"([a-z_][a-z0-9_]*)\s+", line)
            if token:
                cols.add(token.group(1))
    for col in re.findall(r"ALTER TABLE media_item ADD COLUMN\s+([a-z_][a-z0-9_]*)", media):
        cols.add(col)
    return cols


def run_checks(media_src: str, schema_src: str) -> list[str]:
    errors: list[str] = []

    matrix = parse_matrix(media_src)
    if not matrix:
        errors.append("G1 未找到可解析的 ISOLATION_MATRIX 声明")
        return errors

    dims = {d: (v, c) for d, v, c in matrix}
    for dim in EXPECTED_DIMENSIONS:
        if dim not in dims:
            errors.append(f"G2 缺隔离维度 {dim}")
    for dim, (verbs, classes) in dims.items():
        for v in EXPECTED_VERBS:
            if v not in verbs:
                errors.append(f"G3 维度 {dim} 缺动词 {v}")
        for c in EXPECTED_CLASSES:
            if c not in classes:
                errors.append(f"G3 维度 {dim} 缺取值类 {c}")

    for name in TEST_FUNCS:
        body = function_body(media_src, name)
        if body is None:
            errors.append(f"G4 缺测试函数 {name}")
        elif "ISOLATION_MATRIX" not in body:
            errors.append(f"G4 {name} 未引用 ISOLATION_MATRIX（疑似空壳）")

    declared = set(dims)
    unknown = media_item_columns(schema_src, media_src) - NON_ISOLATION_COLUMNS - declared
    if unknown:
        errors.append(
            "G5 media_item 新增分类列未登记进矩阵: " + ", ".join(sorted(unknown))
        )
    return errors


def self_test(media_src: str, schema_src: str) -> int:
    """六类反向变异必须各自 FAIL；合法原文必须零错误。"""
    baseline = run_checks(media_src, schema_src)
    if baseline:
        print("SELF-TEST FAIL: 合法原文不应报错")
        for e in baseline:
            print("  " + e)
        return 1

    hollow = media_src.replace(
        "assert_eq!(ISOLATION_MATRIX.len(), 3, \"应有 3 个隔离维度\");",
        "assert_eq!(3, 3, \"应有 3 个隔离维度\");",
    ).replace(
        "for &(dim, verbs, classes) in ISOLATION_MATRIX {",
        "for (dim, verbs, classes) in [] {",
        1,
    )
    mutations: list[tuple[str, str, str, str]] = [
        ("删维度", media_src.replace('            ("kind", &["create", "read", "update", "delete", "reindex"], &["lower", "middle", "upper", "empty", "below_lower", "above_upper"]),\n', ""), schema_src, "G2"),
        ("删动词", media_src.replace('"delete", "reindex"', '"reindex"', 1), schema_src, "G3"),
        ("删取值类", media_src.replace('"upper", "empty"', '"empty"', 1), schema_src, "G3"),
        ("删越界类", media_src.replace('"empty", "below_lower", "above_upper"', '"empty"', 1), schema_src, "G3"),
        ("删测试函数", media_src.replace("    async fn isolation_matrix_reindex_preserves_values() {", "    async fn disabled_reindex_values() {"), schema_src, "G4"),
        ("测试空壳", hollow, schema_src, "G4"),
        ("新增未登记列", media_src, schema_src.replace("            added_at  INTEGER NOT NULL,", "            added_at  INTEGER NOT NULL,\n            new_bucket TEXT NOT NULL DEFAULT '',"), "G5"),
    ]
    failed = 0
    for label, m_media, m_schema, want in mutations:
        errs = run_checks(m_media, m_schema)
        if not errs:
            print(f"SELF-TEST FAIL: 变异「{label}」未被判据拦住")
            failed += 1
            continue
        if not any(e.startswith(want) for e in errs):
            print(f"SELF-TEST FAIL: 变异「{label}」被错误判据拦住: {errs[0]}")
            failed += 1
        else:
            print(f"SELF-TEST OK: 变异「{label}」→ {errs[0]}")
    if failed:
        return 1
    print(f"SELF-TEST PASS: {len(mutations)}/{len(mutations)} 类变异全部被拦")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if not MEDIA_RS.exists() or not SCHEMA_RS.exists():
        print(f"FAIL 源文件缺失: {MEDIA_RS} / {SCHEMA_RS}")
        return 1
    media_src = MEDIA_RS.read_text(encoding="utf-8")
    schema_src = SCHEMA_RS.read_text(encoding="utf-8")

    if args.self_test:
        return self_test(media_src, schema_src)

    errors = run_checks(media_src, schema_src)
    if errors:
        print("FAIL 隔离矩阵门禁未通过：")
        for e in errors:
            print("  " + e)
        print("规则见 docs/rules/test-matrix.md")
        return 1
    n = len(EXPECTED_DIMENSIONS) * len(EXPECTED_VERBS) * len(EXPECTED_CLASSES)
    print(f"PASS 隔离矩阵 {len(EXPECTED_DIMENSIONS)} 维度 × {len(EXPECTED_VERBS)} 动词 × {len(EXPECTED_CLASSES)} 取值类 = {n} 格全覆盖")
    print("  真源: download-engine/crates/orig-media/src/media.rs (ISOLATION_MATRIX)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
