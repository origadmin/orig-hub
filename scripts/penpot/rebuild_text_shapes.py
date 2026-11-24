"""把旧版手工生成的 .penpot 中的 text shape 重建为 Penpot 2.x 权威格式。

背景（BUG-1154）：初版生成器把文字写在 `text` 字段、缺 `positionData`、
`growType=fixed`，Penpot 2.x 画布只画出灰色占位块、文字渲染为空白。
用户截图连续两次反馈全空白。对照 Penpot 官方模板导出的 text shape，
权威格式必须满足：
  1. 文字内容在顶层 `content`（root→paragraph-set→paragraph→run）；
  2. 每个 run 有 `fontId`(内置 sourcesanspro) + `fontVariantId` + camelCase typography；
  3. 顶层 `positionData` 是逐行渲染定位+颜色，canvas 靠它实际绘制文字；
  4. `growType=auto-height`；paragraph 只有 key/type/children/fills。
本脚本从旧 `text` 字段提取文字与 typography，重建以上全部字段；不依赖
Penpot 实例、不写死机器路径（临时目录用 tempfile），可重复运行。
"""
from __future__ import annotations

import argparse
import json
import shutil
import tempfile
import zipfile
from pathlib import Path

FONT_ID = "sourcesanspro"
FONT_FAMILY = "Source Sans Pro"
VARIANT_BY_WEIGHT = {"400": "regular", "700": "bold", "900": "black"}
RUN_KEYS = {
    "text", "key", "fills", "fontId", "fontFamily", "fontVariantId",
    "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing",
    "textTransform", "textDecoration", "textDirection", "path",
}


def _typography(node: dict) -> dict:
    """从旧节点提取并规范化 typography（camelCase + 内置字体）。"""
    out = dict(node)
    for old, new in (
        ("font-family", "fontFamily"), ("font-size", "fontSize"),
        ("font-weight", "fontWeight"), ("line-height", "lineHeight"),
        ("letter-spacing", "letterSpacing"),
        ("text-decoration", "textDecoration"),
    ):
        if old in out:
            out[new] = out.pop(old)
    weight = str(out.get("fontWeight", "400"))
    defaults = {
        "fontId": FONT_ID, "fontFamily": FONT_FAMILY,
        "fontVariantId": VARIANT_BY_WEIGHT.get(weight, "regular"),
        "fontSize": "14", "fontWeight": weight, "fontStyle": "normal",
        "lineHeight": "1.2", "letterSpacing": "0",
        "textTransform": "none", "textDecoration": "none",
        "textDirection": "ltr", "path": "",
    }
    for k, v in defaults.items():
        if k not in out:
            out[k] = v
    out["fontId"] = FONT_ID
    out["fontFamily"] = FONT_FAMILY
    return {k: v for k, v in out.items() if k in RUN_KEYS}


def _paragraphs_from_legacy(legacy: dict) -> list[dict]:
    """兼容旧 `text`(root→pset→para→run) 与已重建的 `content`。"""
    root = legacy
    try:
        psets = root["children"]
        paras = [p for ps in psets for p in ps.get("children", [])]
    except (KeyError, TypeError):
        return []
    return paras


def rebuild(shape: dict) -> bool:
    """把一个 text shape 重建为权威格式；返回是否发生改动。"""
    legacy = shape.get("content") or shape.get("text")
    if not isinstance(legacy, dict):
        return False
    paras = _paragraphs_from_legacy(legacy)
    runs = [r for p in paras for r in p.get("children", []) if isinstance(r, dict)]
    texts = [r.get("text") for r in runs if isinstance(r.get("text"), str) and r["text"].strip()]
    if not texts:
        return False

    # 1) content：root→pset→paragraph(4字段)→run(camelCase typography)
    canon_paras = []
    for idx, p in enumerate(paras):
        canon_runs = []
        for r in p.get("children", []):
            if not isinstance(r, dict) or not isinstance(r.get("text"), str):
                continue
            run = _typography(r)
            run["key"] = f"r{idx}-{len(canon_runs)}"
            canon_runs.append(run)
        if not canon_runs:
            continue
        fills = p.get("fills") or shape.get("fills") or []
        canon_paras.append({
            "key": f"p{idx}", "type": "paragraph",
            "children": canon_runs, "fills": fills,
        })
    if not canon_paras:
        return False
    root = {
        "type": "root",
        "children": [{"type": "paragraph-set", "children": canon_paras}],
        "fills": [],
    }

    # 2) positionData：逐行定位+颜色（canvas 实际绘制依据）
    x, y = float(shape.get("x", 0)), float(shape.get("y", 0))
    w = float(shape.get("width", 200)) or 200.0
    first = canon_runs[0]
    size_px = str(first.get("fontSize", "14")) + "px"
    pos = [{
        "x": x, "y": y + 1.5, "width": w, "height": 31.5,
        "x1": 0, "y1": -1.5, "x2": w, "y2": 30,
        "fontStyle": first.get("fontStyle", "normal"),
        "textTransform": first.get("textTransform", "none"),
        "fontSize": size_px, "fontWeight": first.get("fontWeight", "400"),
        "textDecoration": "none solid rgb(0, 0, 0)",
        "letterSpacing": "normal",
        "fills": [{"fillColor": "#000000", "fillOpacity": 1}],
        "direction": "ltr", "fontFamily": f'"{FONT_FAMILY}"',
        "text": "\n".join(texts),
    }]

    shape["content"] = root
    shape["positionData"] = pos
    shape["growType"] = "auto-height"
    # 3) 去掉初版多余字段（Penpot 2.x 权威 text shape 不含这些）
    for k in ("text", "r1", "r2", "r3", "r4", "proportionLock", "proportion",
              "hideFillOnExport", "svgAttrs", "layoutItemHSizing", "blocked"):
        shape.pop(k, None)
    shape["fills"] = []
    return True


def fix_file(path: Path) -> int:
    tmp = Path(tempfile.mkdtemp(prefix="penpot-rebuild-")) / path.name
    fixed = 0
    with zipfile.ZipFile(path, "r") as src, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            if ("/pages/" in item.filename
                    and item.filename.count("/") == 4
                    and item.filename.endswith(".json")):
                shape = json.loads(data)
                if shape.get("type") == "text" and rebuild(shape):
                    fixed += 1
                    data = json.dumps(shape, ensure_ascii=False).encode("utf-8")
            dst.writestr(item, data)
    shutil.move(str(tmp), str(path))
    return fixed


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+", type=Path)
    args = ap.parse_args()
    for f in args.files:
        n = fix_file(f)
        print(f"rebuilt {n} text shapes in {f.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
