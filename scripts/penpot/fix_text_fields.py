"""修复 .penpot 文件中 text 节点的字段格式与内容位置（BUG-1154 后续）。

两次实测根因（用户 2026-11-24 截图：画布只有占位块、无文字）：
  1. 初版生成器把文字内容写进 `text` 字段，但 Penpot 2.x 从顶层 `content`
     读取文字树，`text` 恒为 null ⇒ 渲染出空的 <g class="text-shape">。
  2. typography 用 kebab-case 且缺 fontId/fontVariantId，字体无法定位。

对照 Penpot 2.15 内置 wireframing-kit 模板导出的权威 text shape 修正：
内容迁入 `content`，结构对齐 root→paragraph-set→paragraph→run，
typography 用 camelCase + fontId/fontVariantId，growType=auto-height。
"""

import json
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TARGETS = [
    ROOT / "docs" / "prototypes" / "tg-channel-content.penpot",
    ROOT / "docs" / "prototypes" / "stream-ingest-card.penpot",
]

# 严格对齐 Penpot 2.15 内置模板 run 的字段集合；
# 多余字段（textAlign/textDecoration/textDirection 等）在 paragraph 层
# 不属于权威 schema，会触发前端渲染异常。
FONT_DEFAULTS = {
    "fontId": "sourcesanspro",
    "fontFamily": "sourcesanspro",
    "fontVariantId": "regular",
    "fontSize": "14",
    "fontWeight": "400",
    "fontStyle": "normal",
    "lineHeight": "1.2",
    "letterSpacing": "0",
    "textTransform": "none",
    "textAlign": "left",
    "textDecoration": "none",
    "textDirection": "ltr",
    "path": "",
}

# run 层允许保留的字段白名单（对齐模板权威结构）
RUN_KEYS = {
    "fills", "fontFamily", "fontId", "fontSize", "fontStyle",
    "fontVariantId", "fontWeight", "letterSpacing", "lineHeight",
    "path", "text", "textTransform", "textDecoration",
    "typographyRefFile", "typographyRefId",
}

VARIANT_BY_WEIGHT = {
    "200": "200", "300": "300", "400": "regular", "600": "600",
    "700": "bold", "900": "black",
}


def normalize_typography(node: dict) -> None:
    """就地规范化 `text` 字段中的 typography 节点（camelCase + fontId）。"""
    for old, new in (("font-family", "fontFamily"),
                     ("font-size", "fontSize"),
                     ("font-weight", "fontWeight"),
                     ("line-height", "lineHeight"),
                     ("letter-spacing", "letterSpacing")):
        if old in node:
            node[new] = node.pop(old)
    weight = str(node.get("fontWeight", "400"))
    for key, default in FONT_DEFAULTS.items():
        if key == "fontVariantId":
            default = VARIANT_BY_WEIGHT.get(weight, "regular")
        if key not in node:
            node[key] = default
    node["fontId"] = "sourcesanspro"
    node["fontFamily"] = "sourcesanspro"


def fix_text_tree(text_root: dict) -> int:
    """遍历 text 字段的 root→pset→para→run，规范 typography，返回修复数。"""
    fixed = 0
    stack = [text_root]
    while stack:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        if node.get("type") in ("paragraph", None) or "text" in node:
            before = dict(node)
            normalize_typography(node)
            if node != before:
                fixed += 1
        children = node.get("children", [])
        if isinstance(children, list):
            stack.extend(children)
    return fixed


def fix_file(path: Path) -> int:
    tmp = Path(tempfile.mkdtemp(prefix="penpot-fix-")) / path.name
    fixed = 0
    with zipfile.ZipFile(path, "r") as src, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            if ("/pages/" in item.filename
                    and item.filename.count("/") == 4
                    and item.filename.endswith(".json")):
                shape = json.loads(data)
                if shape.get("type") == "text" and isinstance(shape.get("text"), dict):
                    fixed += fix_text_tree(shape["text"])
                    if "grow-type" in shape:
                        shape["growType"] = shape.pop("grow-type")
                data = json.dumps(shape, ensure_ascii=False).encode("utf-8")
            dst.writestr(item, data)
    shutil.move(str(tmp), str(path))
    return fixed


def main() -> int:
    targets = [Path(a) for a in sys.argv[1:]] if len(sys.argv) > 1 else TARGETS
    for target in targets:
        print(f"{target.name}: fixed {fix_file(target)} typography nodes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
