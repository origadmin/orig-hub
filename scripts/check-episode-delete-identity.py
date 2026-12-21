#!/usr/bin/env python3
"""分集删除身份判据门禁（BUG-1397-R 根治收口）。

单一真源：`download-engine/crates/orig-media/src/media.rs` 的 `remove_episode`。

不变量（第一性）：**删除动词读阶段与写阶段必须用同一身份判据**。
  - 读阶段：`SELECT ... WHERE e.id = ?1` 定位单个槽位，再由该槽位派生出
    `slot_rows`（要删的槽位 id 集合）。
  - 写阶段：`DELETE FROM media_episode WHERE id = ?1`，只消费读阶段产出的 id。
  属性组合（series_id / season / episode_no / content_type）只允许参与**读**，
  不得出现在任何 `DELETE FROM media_episode` 的 WHERE 里。

这样未来新增任何隔离维度（kind / source / 未知维度），只要读阶段改成
「查询过滤」，写阶段自动按 id 跟随，不会重演「删 PT 连带删正片」。

判据：
  D1 remove_episode 函数体存在
  D2 函数体内 `DELETE FROM media_episode` 的 WHERE 不得含属性列
     （series_id / season / episode_no / content_type / item_id IN 子查询）
  D3 函数体必须存在按 id 删除（`WHERE id = ?1`）
  D4 删除必须消费读阶段派生的槽位集合（引用 slot_rows）
  D5 --self-test 反向变异必须 FAIL（把按 id 删改回属性组合 → 判红）

用法：
  python scripts/check-episode-delete-identity.py
  python scripts/check-episode-delete-identity.py --self-test
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MEDIA_RS = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "media.rs"

FN = "remove_episode"
# 属性列：出现在 DELETE 的 WHERE 里即判红（身份判据分裂）
ATTR_COLS = ("series_id", "season", "episode_no", "content_type")
ALLOWED_DELETE = "DELETE FROM media_episode WHERE id = ?1"


def function_body(src: str, name: str) -> str | None:
    m = re.search(r"\b(?:pub\s+)?async\s+fn\s+" + re.escape(name) + r"\s*\([^)]*\)", src, re.S)
    if not m:
        return None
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
                return src[i:j + 1]
    return None


def delete_stmts(body: str) -> list[str]:
    return [" ".join(m.group(1).split()) for m in re.finditer(
        r'"(DELETE FROM media_episode[^"]*)"', body, re.S)]


def run_checks(media_src: str) -> list[str]:
    errors: list[str] = []
    body = function_body(media_src, FN)
    if body is None:
        return ["D1 未找到 remove_episode 函数体"]

    stmts = delete_stmts(body)
    if not stmts:
        errors.append("D2 remove_episode 内无 DELETE FROM media_episode（判据失效）")

    for sql in stmts:
        # 取 WHERE 之后部分做属性列判定；按 id 删的语句不含属性列
        where = sql.split("WHERE", 1)[1] if "WHERE" in sql else ""
        bad = [c for c in ATTR_COLS if re.search(r"\b" + c + r"\b", where)]
        if bad:
            errors.append(f"D2 删除用属性组合判据（身份分裂）: {sql[:120]} [命中 {','.join(bad)}]")
        if "item_id" in where and "SELECT" in where:
            errors.append(f"D2 删除用 item_id 子查询做二次身份判定: {sql[:120]}")

    if not any(ALLOWED_DELETE in s for s in stmts):
        errors.append("D3 未见按槽位 id 删除（DELETE FROM media_episode WHERE id = ?1）")

    if "slot_rows" not in body:
        errors.append("D4 删除未消费读阶段派生的 slot_rows 集合")
    if "for (ep_id, _) in &slot_rows" not in body:
        errors.append("D4 未见按 slot_rows 逐 id 删除的循环")

    return errors


def self_test(media_src: str) -> int:
    baseline = run_checks(media_src)
    if baseline:
        print("SELF-TEST FAIL: 合法原文不应报错")
        for e in baseline:
            print("  " + e)
        return 1

    # 变异：把按 id 删除改回 BUG-1397 旧的属性组合删除
    mutated = media_src.replace(
        "        for (ep_id, _) in &slot_rows {\n"
        "            self.conn\n"
        "                .execute(\"DELETE FROM media_episode WHERE id = ?1\", params![ep_id])\n"
        "                .await?;\n"
        "        }",
        "        self.conn\n"
        "            .execute(\n"
        "                \"DELETE FROM media_episode WHERE series_id = ?1 AND season = ?2 AND episode_no = ?3\",\n"
        "                params![sid, season, no],\n"
        "            )\n"
        "            .await?;",
    )
    if mutated == media_src:
        print("SELF-TEST FAIL: 反向变异未生效（原文漂移，判据失去牙齿）")
        return 1
    errs = run_checks(mutated)
    if not errs:
        print("SELF-TEST FAIL: 属性组合删除变异未被判据拦住")
        return 1
    if not any(e.startswith("D2") for e in errs):
        print(f"SELF-TEST FAIL: 变异被错误判据拦住: {errs[0]}")
        return 1
    print(f"SELF-TEST OK: 属性组合删除变异 → {errs[0]}")

    # 变异：删掉 slot_rows 消费循环，改回单条 id 删除（绕过集合）
    hollow = media_src.replace(
        "        for (ep_id, _) in &slot_rows {",
        "        for (ep_id, _) in &[] {",
        1,
    )
    errs2 = run_checks(hollow)
    if not errs2 or not any(e.startswith("D4") for e in errs2):
        print(f"SELF-TEST FAIL: slot_rows 空壳变异未被 D4 拦住: {errs2}")
        return 1
    print(f"SELF-TEST OK: slot_rows 空壳变异 → {errs2[0]}")

    print("SELF-TEST PASS: 2/2 类变异全部被拦")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if not MEDIA_RS.exists():
        print(f"FAIL 源文件缺失: {MEDIA_RS}")
        return 1
    src = MEDIA_RS.read_text(encoding="utf-8")

    if args.self_test:
        return self_test(src)

    errors = run_checks(src)
    if errors:
        print("FAIL 分集删除身份判据门禁未通过：")
        for e in errors:
            print("  " + e)
        print("规则见 docs/rules/episode-delete-identity.md")
        return 1
    print("PASS 分集删除身份判据统一：读阶段 id 定位 → 写阶段按 id 删，属性组合只参与读")
    print("  真源: download-engine/crates/orig-media/src/media.rs (remove_episode)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
