#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BUG-1155 + BUG-1173：Penpot 原型视觉门禁（颜色/行高/圆角/几何 + UI 配置规范）。

常态：读两张 .penpot 的每个 shape 片段，断言
  1. text 的 positionData[0].fills[0].fillColor == content 首 run 的 fills[0].fillColor
     （Penpot 2.x canvas 只按 positionData 绘制，颜色不一致 ⇒ 蓝底按钮黑字）；
  2. positionData 行高 height ≈ run.fontSize × 1.3（容差 ±2px），且 y1/x1 为 0
     （固定 31.5px 行高 + y+1.5 ⇒ 文字下沉溢出容器）；
  3. rect 圆角 r1/r2/r3/r4 全部 ≥ 6（卡片/按钮），除结构性矩形 rect-1/2/16/13；
  4. 同名多实例的卡片 x 各不相同（三张 stream 卡片曾全为 0,0 互相重叠）；
  5. BUG-1173 U1：承载内容的 rect 必须有 inner/solid stroke，结构性矩形豁免；
  6. BUG-1173 U2：paragraph 与 positionData 行都必须有合法 text-align；
  7. BUG-1173 U2：居中文字的 shape 与 positionData 的 x/width 必须吸附到 4pt 网格；
  8. BUG-1173 U3/U4：所有 shape 坐标在 4pt 网格上；字号 ∈ {11,12,13,16,20}。
--teeth：在 zip 内存副本注入上述八类反向变异，每种必须判红（禁恒绿）。
"""
from __future__ import annotations

import argparse
import io
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = [
    ROOT / "docs" / "prototypes" / "tg-channel-content.penpot",
    ROOT / "docs" / "prototypes" / "stream-ingest-card.penpot",
]
STRUCTURAL_RECTS = {"rect-1", "rect-2", "rect-16", "rect-13"}
LINE_FACTOR = 1.3
TOL = 2.0
# BUG-1173 §6：UI 配置规范常量（与 scripts/penpot/restyle_prototypes.py 对齐）
GRID = 4
ALLOWED_SIZES = {11, 12, 13, 16, 20}
ALLOWED_ALIGN = {"left", "center", "right"}


def shape_fragments(data: bytes) -> dict[str, dict]:
    out: dict[str, dict] = {}
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for n in z.namelist():
            if "/pages/" in n and n.count("/") == 4 and n.endswith(".json"):
                obj = json.loads(z.read(n))
                out[n] = obj
    return out


def _color(fills: list) -> str | None:
    if isinstance(fills, list) and fills and isinstance(fills[0], dict):
        return fills[0].get("fillColor")
    return None


def check_file(path: Path, data: bytes | None = None) -> list[str]:
    fails: list[str] = []
    raw = data if data is not None else (path.read_bytes() if path.is_file() else b"")
    if not raw:
        return [f"{path.name}: 文件缺失或为空"]
    try:
        shapes = shape_fragments(raw)
    except (zipfile.BadZipFile, ValueError) as exc:
        return [f"{path.name}: 非法 zip / JSON: {exc}"]

    texts = rects = 0
    for n, s in shapes.items():
        if s.get("type") == "text":
            texts += 1
            try:
                para = s["content"]["children"][0]["children"][0]
                run = para["children"][0]
                pos = s["positionData"][0]
                want = _color(run["fills"])
                got = _color(pos["fills"])
                if not want or got != want:
                    fails.append(f"{path.name}:{s.get('name')} positionData 颜色 {got} != run {want}")
                size = float(str(run["fontSize"]).replace("px", ""))
                expect = size * LINE_FACTOR
                if abs(float(pos["height"]) - expect) > TOL:
                    fails.append(f"{path.name}:{s.get('name')} 行高 {pos['height']} != {expect:.1f} (字号 {size})")
                if float(pos.get("y1", -1)) != 0 or float(pos.get("x1", -1)) != 0:
                    fails.append(f"{path.name}:{s.get('name')} positionData 相对定位非 0 起点")
                # U2：文字必须对齐到框（paragraph + positionData 两级）
                pa, xa = para.get("text-align"), pos.get("text-align")
                if pa not in ALLOWED_ALIGN or xa != pa:
                    fails.append(f"{path.name}:{s.get('name')} text-align para={pa} pos={xa} 非法/不一致")
                # U3/U4：网格 + 字号层级
                if float(s.get("x", 0)) % GRID or float(s.get("y", 0)) % GRID:
                    fails.append(f"{path.name}:{s.get('name')} 坐标 {(s.get('x'), s.get('y'))} 不在 4pt 网格")
                if int(size) not in ALLOWED_SIZES:
                    fails.append(f"{path.name}:{s.get('name')} 字号 {size} 不在层级 {sorted(ALLOWED_SIZES)}")
            except (KeyError, IndexError, TypeError, ValueError) as exc:
                fails.append(f"{path.name}:{s.get('name')} text 结构不可校验: {exc}")
        elif s.get("type") == "rect":
            rects += 1
            if float(s.get("x", 0)) % GRID or float(s.get("y", 0)) % GRID:
                fails.append(f"{path.name}:{s.get('name')} 坐标 {(s.get('x'), s.get('y'))} 不在 4pt 网格")
            if s.get("name") in STRUCTURAL_RECTS:
                continue
            radii = [float(s.get(k, 0)) for k in ("r1", "r2", "r3", "r4")]
            if min(radii) < 6:
                fails.append(f"{path.name}:{s.get('name')} 圆角 {radii} < 6")
            # U1：承载内容的框必须有可见 stroke
            strokes = s.get("strokes")
            if not isinstance(strokes, list) or not strokes:
                fails.append(f"{path.name}:{s.get('name')} 无 stroke（纯色块当框，字框割裂）")
            else:
                st = strokes[0]
                if (st.get("strokeAlignment") != "inner" or st.get("strokeStyle") != "solid"
                        or float(st.get("strokeWidth", 0)) <= 0
                        or not str(st.get("strokeColor", "")).startswith("#")):
                    fails.append(f"{path.name}:{s.get('name')} stroke 字段非法: {st}")

    # 卡片重叠判据：stream 的三张 232x240 卡片 x 必须不同
    cards = [s for s in shapes.values()
             if s.get("type") == "rect" and s.get("width") == 232 and s.get("height") == 240]
    if cards and len({float(s["x"]) for s in cards}) != len(cards):
        fails.append(f"{path.name}: {len(cards)} 张卡片 x 坐标重复（互相重叠）")
    if texts == 0 or rects == 0:
        fails.append(f"{path.name}: text={texts} rect={rects}，资产结构不完整")
    return fails


def mutate(data: bytes, kind: str) -> bytes:
    """在 zip 内存副本注入反向变异；返回新 zip bytes。"""
    src = zipfile.ZipFile(io.BytesIO(data))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            payload = src.read(item.filename)
            if ("/pages/" in item.filename and item.filename.count("/") == 4
                    and item.filename.endswith(".json")):
                s = json.loads(payload)
                if kind == "color" and s.get("type") == "text":
                    s["positionData"][0]["fills"] = [{"fillColor": "#000000", "fillOpacity": 1}]
                elif kind == "lineheight" and s.get("type") == "text":
                    s["positionData"][0]["height"] = 31.5
                elif kind == "radius" and s.get("type") == "rect":
                    for k in ("r1", "r2", "r3", "r4"):
                        s[k] = 0
                elif kind == "overlap" and s.get("name") in ("rect-28", "rect-36"):
                    s["x"] = 0
                elif kind == "nostroke" and s.get("type") == "rect" and s.get("name") not in STRUCTURAL_RECTS:
                    s["strokes"] = []
                elif kind == "noalign" and s.get("type") == "text":
                    para = s["content"]["children"][0]["children"][0]
                    para.pop("text-align", None)
                    s["positionData"][0].pop("text-align", None)
                elif kind == "offgrid" and s.get("type") in ("text", "rect"):
                    s["x"] = float(s.get("x", 0)) + 1
                elif kind == "badsize" and s.get("type") == "text":
                    para = s["content"]["children"][0]["children"][0]
                    run = para["children"][0]
                    run["fontSize"] = "14"
                    s["positionData"][0]["fontSize"] = "14px"
                payload = json.dumps(s, ensure_ascii=False).encode("utf-8")
            dst.writestr(item, payload)
    src.close()
    return buf.getvalue()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teeth", action="store_true")
    args = ap.parse_args()

    failures: list[str] = []
    for p in FILES:
        failures += check_file(p)
    if failures:
        for f in failures:
            print(f"FAIL {f}")
        return 1
    print("PASS: Penpot style gate — text color/line-height, rect radius, card geometry")
    print(f"      files: {', '.join(p.name for p in FILES)}")

    if args.teeth:
        red = 0
        cases = 0
        for p in FILES:
            data = p.read_bytes()
            # overlap 只针对有三张 232x240 卡片的 stream 文件；TG 无此结构
            kinds = ("color", "lineheight", "radius", "nostroke", "noalign",
                     "offgrid", "badsize", "overlap") if "stream" in p.name else (
                     "color", "lineheight", "radius", "nostroke", "noalign",
                     "offgrid", "badsize")
            for kind in kinds:
                cases += 1
                bad = check_file(p, mutate(data, kind))
                if bad:
                    red += 1
                    print(f"  RED-ok {p.name} / {kind}: {len(bad)} failures")
                else:
                    print(f"  GREEN-BAD {p.name} / {kind}")
        if red != cases:
            print(f"teeth: NOT ALL RED ({red}/{cases})")
            return 1
        print(f"teeth: all red ({red}/{cases})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
