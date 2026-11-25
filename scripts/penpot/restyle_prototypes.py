#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 BUG-1154 反推出来的"能显示但丑陋割裂"原型重排为一套统一视觉语言。

BUG-1155：rebuild_text_shapes.py 把 positionData.fills 写死黑色（canvas 只认
positionData），且 y+1.5 / 固定 31.5px 行高与字号无关；初版生成器 rect 圆角
全 0、无配色/字号层级；stream 文件三张卡片坐标全 (0,0) 互相重叠。

本脚本**不新建 shape、不改内容语义**：按 shape name 查样式表，重写几何、
填充、圆角、文字 typography 与 positionData（颜色取 run fills、行高按字号
派生、垂直居中于容器）。可重复运行，不依赖 Penpot 实例。

用法：
    python scripts/penpot/restyle_prototypes.py docs/prototypes/*.penpot
"""
from __future__ import annotations

import argparse
import json
import shutil
import tempfile
import zipfile
from pathlib import Path

# ---- 设计 token -----------------------------------------------------------
INK = "#111827"
BODY = "#374151"
MUTED = "#6B7280"
SUBTLE = "#9CA3AF"
PRIMARY = "#2563EB"
PRIMARY_DARK = "#1D4ED8"
WHITE = "#FFFFFF"
CANVAS = "#F5F6F8"
FIELD = "#F3F4F6"
BORDER_SOFT = "#F9FAFB"
PRIMARY_SOFT = "#EEF3FF"
COVER_BLUE = "#DBEAFE"
COVER_GREEN = "#DCFCE7"
COVER_AMBER = "#FEF3C7"
COVER_PINK = "#FCE7F3"
COVER_INDIGO = "#E0E7FF"
OLD_BLUE = "#D9E5FF"
# 相册 10 格：统一浅蓝系深浅两档（不再 5 色交替花屏）
ALBUM_A = "#DBEAFE"
ALBUM_B = "#E8F0FE"

FONT_ID = "sourcesanspro"
FONT_FAMILY = "Source Sans Pro"
VARIANT = {"400": "regular", "500": "regular", "600": "bold", "700": "bold", "900": "black"}

# ---- BUG-1173 UI 配置 token（依据 docs/rules/prototype-flow.md §6） ----------
BORDER = "#E5E7EB"
STROKE = {"strokeAlignment": "inner", "strokeStyle": "solid",
          "strokeColor": BORDER, "strokeOpacity": 1, "strokeWidth": 1}
# 结构性矩形：全画布背景 / 通栏侧栏 / 通栏顶栏——贴边、无边框语义
NO_STROKE = {"rect-1", "rect-2", "rect-16", "rect-13"}
# 字号层级：标题 20/16、正文 13、次级 12、脚注 11（§6.1 U4）
SIZE_TITLE, SIZE_H2, SIZE_BODY, SIZE_SUB, SIZE_FOOT = 20, 16, 13, 12, 11
ALLOWED_SIZES = {SIZE_TITLE, SIZE_H2, SIZE_BODY, SIZE_SUB, SIZE_FOOT}
# 8pt 网格：x/y/w/h 取 4 的倍数（§6.1 U3）
GRID = 4

# rect: name -> (x, y, w, h, fill, radius)
# text: name -> (x, y, size, weight, color, center_box | None, text | None)
# center_box = (rx, ry, rw, rh) ⇒ 在容器内水平居中+垂直居中，写 text-align:center；
#              None ⇒ 左对齐，x = 容器左 + 12px padding。
# BUG-1173：不再用 text_width() 估算字宽做居中——那是"字框割裂"的直接成因。
# text=None ⇒ 保留原文字内容，只换样式/位置

TG_RECTS = {
    "rect-1":  (0, 0, 1280, 800, CANVAS, 0),
    "rect-2":  (0, 0, 220, 800, WHITE, 0),
    "rect-16": (220, 0, 1060, 56, WHITE, 0),
    "rect-18": (940, 14, 300, 28, FIELD, 6),
    "rect-5":  (12, 100, 196, 34, WHITE, 8),
    "rect-7":  (12, 142, 196, 34, WHITE, 8),
    "rect-9":  (12, 184, 196, 34, WHITE, 8),
    "rect-12": (12, 276, 196, 38, PRIMARY_SOFT, 8),
    "rect-14": (12, 322, 196, 38, WHITE, 8),
    "rect-21": (240, 112, 260, 620, WHITE, 12),
    "rect-23": (260, 158, 220, 32, FIELD, 6),
    "rect-26": (260, 244, 220, 34, PRIMARY_SOFT, 6),
    "rect-28": (260, 288, 220, 34, FIELD, 6),
    "rect-30": (520, 112, 740, 620, WHITE, 12),
    "rect-31": (540, 132, 700, 156, WHITE, 8),
    "rect-32": (556, 148, 96, 72, COVER_BLUE, 6),
    "rect-36": (668, 214, 96, 32, PRIMARY, 6),
    "rect-39": (540, 304, 700, 300, WHITE, 8),
    "rect-41": (704, 312, 120, 32, PRIMARY, 6),
    "rect-54": (540, 620, 700, 88, BORDER_SOFT, 8),
    "rect-57": (240, 744, 1020, 36, WHITE, 8),
}
for _i, _x in enumerate([556, 686, 816, 946, 1076]):
    TG_RECTS[f"rect-{43 + _i}"] = (_x, 352, 118, 100,
        ALBUM_A if _i % 2 == 0 else ALBUM_B, 8)
for _i, _x in enumerate([556, 686, 816, 946, 1076]):
    TG_RECTS[f"rect-{48 + _i}"] = (_x, 464, 118, 100,
        ALBUM_B if _i % 2 == 0 else ALBUM_A, 8)

TG_TEXTS = {
    "OrigHub":      (24, 18, 20, 700, INK, None, None),
    "主导航":        (24, 68, 12, 700, SUBTLE, None, None),
    "下载":         (0, 0, 13, 400, BODY, (12, 100, 196, 34), None),
    "媒体库":        (0, 0, 13, 400, BODY, (12, 142, 196, 34), None),
    "设置":         (0, 0, 13, 400, BODY, (12, 184, 196, 34), None),
    "插件":         (24, 232, 12, 700, SUBTLE, None, None),
    "TG 频道内容":    (0, 0, 13, 700, PRIMARY_DARK, (12, 276, 196, 38), None),
    "在线流入库":     (0, 0, 13, 400, BODY, (12, 322, 196, 38), None),
    "频道内容":       (248, 18, 16, 700, INK, None, None),
    "搜索消息/频道":   (952, 21, 12, 400, SUBTLE, None, None),
    "三大模块：筛选 / 收集 / 频道内容": (248, 80, 12, 400, MUTED, None, None),
     "筛选":         (260, 124, 16, 700, INK, None, None),
    "关键词 / 规则":  (272, 165, 12, 400, SUBTLE, None, None),
     "收集":         (260, 208, 16, 700, INK, None, None),
    "订阅频道 A":    (272, 251, 13, 600, PRIMARY_DARK, None, None),
    "订阅频道 B":    (272, 295, 13, 400, BODY, None, None),
    "封面":         (0, 0, 12, 700, PRIMARY_DARK, (556, 148, 96, 72), None),
     "频道消息 · 单条": (668, 152, 16, 700, INK, None, None),
    "点缩略图 = 看图，不跳转": (668, 182, 12, 400, MUTED, None, None),
    "缓存入库":      (0, 0, 12, 700, WHITE, (668, 214, 96, 32), None),
    "在 TG 中查看（兜底）": (780, 222, 12, 400, MUTED, None, None),
     "相册 · 10 图单层网格": (556, 312, 16, 700, INK, None, None),
    "整组入库":      (0, 0, 12, 700, WHITE, (704, 312, 120, 32), None),
    "成员无二级展开；点任一格进灯箱看图": (556, 578, 12, 400, SUBTLE, None, None),
    "服务消息（弱化不隐藏）：消息已收录到 @X · 本消息 30 秒后自动删除": (556, 634, 12, 400, MUTED, None, "服务消息（弱化不隐藏）：消息已收录到 @X · 本消息 30 秒后自动删除"),
    "不挂载入库动作，不作为正常内容候选": (556, 660, 12, 400, SUBTLE, None, None),
    "依据：tg-core-action-and-image-basics-2026-": (256, 754, 11, 400, SUBTLE, None, "依据：tg-core-action-and-image-basics-2026-11-24.md · tg-card-standard.md §5 · TgMediaCard.tsx"),
}

STREAM_RECTS = {
    "rect-1":  (0, 0, 1280, 800, CANVAS, 0),
    "rect-2":  (0, 0, 220, 800, WHITE, 0),
    "rect-13": (220, 0, 1060, 56, WHITE, 0),
    "rect-15": (560, 14, 420, 28, FIELD, 6),
    "rect-17": (992, 14, 48, 28, PRIMARY_SOFT, 6),
    "rect-5":  (12, 100, 196, 34, WHITE, 8),
    "rect-7":  (12, 142, 196, 34, WHITE, 8),
    "rect-9":  (12, 184, 196, 34, WHITE, 8),
    "rect-11": (12, 322, 196, 38, PRIMARY_SOFT, 8),
    "rect-20": (248, 88, 232, 240, WHITE, 12),
    "rect-28": (504, 88, 232, 240, WHITE, 12),
    "rect-36": (760, 88, 232, 240, WHITE, 12),
    "rect-21": (260, 100, 208, 96, COVER_BLUE, 8),
    "rect-29": (516, 100, 208, 96, COVER_GREEN, 8),
    "rect-37": (772, 100, 208, 96, COVER_AMBER, 8),
    "rect-26": (260, 284, 80, 28, PRIMARY, 6),
    "rect-34": (516, 284, 80, 28, PRIMARY, 6),
    "rect-42": (772, 284, 80, 28, PRIMARY, 6),
    "rect-59": (1008, 88, 232, 240, BORDER_SOFT, 12),
    "rect-44": (248, 356, 736, 320, WHITE, 12),
    "rect-47": (272, 436, 688, 36, FIELD, 6),
    "rect-49": (272, 482, 336, 36, FIELD, 6),
    "rect-51": (624, 482, 336, 36, FIELD, 6),
    "rect-53": (272, 540, 112, 34, PRIMARY, 6),
    "rect-56": (272, 594, 688, 56, PRIMARY_SOFT, 8),
    "rect-67": (248, 744, 992, 36, WHITE, 8),
}

STREAM_TEXTS = {
    "OrigHub":    (24, 18, 20, 700, INK, None, None),
    "主导航":      (24, 68, 12, 700, SUBTLE, None, None),
    "下载":       (0, 0, 13, 400, BODY, (12, 100, 196, 34), None),
    "媒体库":      (0, 0, 13, 400, BODY, (12, 142, 196, 34), None),
    "设置":       (0, 0, 13, 400, BODY, (12, 184, 196, 34), None),
    "插件":       (24, 232, 12, 700, SUBTLE, None, None),
    "TG 频道内容": (0, 0, 13, 400, BODY, (12, 276, 196, 38), None),
    "在线流入库":  (0, 0, 13, 700, PRIMARY_DARK, (12, 322, 196, 38), None),
    "在线流入库 · 浏览": (248, 18, 16, 700, INK, None, None),
    "搜索标题 / 标签 / 简介": (574, 21, 12, 400, SUBTLE, None, None),
    "3/6":        (0, 0, 12, 700, PRIMARY_DARK, (992, 14, 48, 28), None),
    "清除":       (1052, 21, 12, 400, PRIMARY, None, None),
    "封面":       (0, 0, 12, 700, PRIMARY_DARK, (260, 100, 208, 96), None),
     "剧名 A · #ai短剧": (260, 204, 13, 700, INK, None, None),
     "剧名 B · #悬疑":   (516, 204, 13, 700, INK, None, None),
     "剧名 C · #短剧":   (772, 204, 13, 700, INK, None, None),
    "评分 8.2 · 24 集": (260, 231, 12, 400, MUTED, None, None),
    "评分 7.9 · 18 集": (516, 231, 12, 400, MUTED, None, None),
    "评分 8.6 · 32 集": (772, 231, 12, 400, MUTED, None, None),
    "简介：都市反转短剧": (260, 251, 12, 400, SUBTLE, None, None),
    "简介：雨夜追踪":    (516, 251, 12, 400, SUBTLE, None, None),
    "简介：重生逆袭":    (772, 251, 12, 400, SUBTLE, None, None),
    "入库":       (0, 0, 12, 700, WHITE, None, None),  # 三处分别按容器居中，见下方覆写
     "原型判据":    (1024, 100, 16, 700, INK, None, None),
    "本地搜索：不依赖源站": (1024, 134, 12, 400, MUTED, None, None),
    "筛选态停追加": (1024, 160, 12, 400, MUTED, None, None),
    "入库先开流程容器": (1024, 186, 12, 400, MUTED, None, None),
    "202 + taskId 后台任务": (1024, 212, 12, 400, MUTED, None, None),
    "重复提交并发去重": (1024, 238, 12, 400, MUTED, None, None),
    "依据：BUG-1149 / 1150": (1024, 280, 11, 400, SUBTLE, None, None),
    "入库到媒体库": (272, 372, 16, 700, INK, None, None),
    "详情摘要 · 剧名 A · #ai短剧": (272, 404, 12, 400, MUTED, None, None),
    "片名：剧名 A": (286, 444, 12, 400, BODY, None, None),
    "起始集：1":   (286, 490, 12, 400, BODY, None, None),
    "结束集：24":  (638, 490, 12, 400, BODY, None, None),
    "确认入库":    (0, 0, 12, 700, WHITE, (272, 540, 112, 34), None),
    "取消":       (400, 549, 12, 400, MUTED, None, None),
    "任务：ingest-a-20261124 · 进行中 12/24": (286, 602, 12, 600, PRIMARY_DARK, None, None),
    "按 taskId 精确轮询；空分集显式失败，不静默落第 1 集": (286, 626, 12, 400, MUTED, None, None),
    "依据：feature-stream-ingest.md · TemplateRe": (264, 754, 11, 400, SUBTLE, None, "依据：feature-stream-ingest.md · TemplateRenderer.tsx · ingest.js"),
}

# 同名 shape 按 id 尾号区分容器（三张卡片的"入库"按钮与"封面"标签）
STREAM_TEXT_OVERRIDE = {
    "0016": (0, 0, 12, 700, PRIMARY_DARK, (260, 100, 208, 96), None),
    "001e": (0, 0, 12, 700, PRIMARY_DARK, (516, 100, 208, 96), None),
    "0026": (0, 0, 12, 700, PRIMARY_DARK, (772, 100, 208, 96), None),
    "001b": (0, 0, 12, 700, WHITE, (260, 284, 80, 28), None),
    "0023": (0, 0, 12, 700, WHITE, (516, 284, 80, 28), None),
    "002b": (0, 0, 12, 700, WHITE, (772, 284, 80, 28), None),
}

# 按文件名选表
SPECS = {
    "tg-channel-content.penpot": (TG_RECTS, TG_TEXTS, {}),
    "stream-ingest-card.penpot": (STREAM_RECTS, STREAM_TEXTS, STREAM_TEXT_OVERRIDE),
}


def snap(v: float) -> float:
    """把坐标吸附到 4pt 网格；保持整数或 .0，避免 108.55 这类浮点残值。"""
    return float(round(float(v) / GRID) * GRID)


def extract_text(shape: dict) -> str:
    """从 content 树取文字：run 片段没有 type 字段，只能认 `text` 字符串。"""
    out: list[str] = []
    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get("text"), str):
                out.append(node["text"])
            for key, v in node.items():
                if key != "text":
                    walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
    # 只走 content，不碰 positionData（那里也有 text 字段，会造成重复）
    walk(shape.get("content") or shape.get("text") or {})
    return "".join(out)


def set_geometry(shape: dict, x: float, y: float, w: float, h: float) -> None:
    shape.update({"x": x, "y": y, "width": w, "height": h, "rotation": 0,
        "selrect": {"x": x, "y": y, "width": w, "height": h,
                    "x1": x, "y1": y, "x2": x + w, "y2": y + h},
        "points": [{"x": x, "y": y}, {"x": x + w, "y": y},
                   {"x": x + w, "y": y + h}, {"x": x, "y": y + h}]})


def apply_rect(shape: dict, spec: tuple, name: str) -> None:
    x, y, w, h, fill, radius = spec
    set_geometry(shape, snap(x), snap(y), snap(w), snap(h))
    shape["fills"] = [{"fillColor": fill, "fillOpacity": 1.0}]
    shape["r1"] = shape["r2"] = shape["r3"] = shape["r4"] = radius
    # BUG-1173 U1：承载内容的框必须有可见边界；结构性矩形豁免
    shape["strokes"] = [] if name in NO_STROKE else [dict(STROKE)]


def apply_text(shape: dict, spec: tuple) -> None:
    """BUG-1173 U2：文字绑定容器，不做字宽估算。

    - 有 box：x=box.x、width=box.width，text-align=center，y 垂直居中并吸附网格；
    - 无 box：x=ax（已在 4pt 网格），text-align=left，宽度取整到网格（不再用字体估算）。
    """
    ax, ay, size, weight, color, box, forced = spec
    text = forced if forced is not None else extract_text(shape)
    lh = snap(size * 1.3)
    if box:
        bx, by, bw, bh = box
        x, y, w = snap(bx), snap(by + (bh - lh) / 2), snap(bw)
        align = "center"
    else:
        x, y, w = snap(ax), snap(ay), snap(max(len(text) * size + GRID, 48))
        align = "left"
    # growType=auto-height 时 shape.width 必须覆盖容器宽，否则 canvas 会按内容收缩出现"字浮在框外"
    set_geometry(shape, x, y, w, lh)
    variant = VARIANT.get(str(weight), "regular")
    run = {
        "text": text, "key": "r0-0",
        "fills": [{"fillColor": color, "fillOpacity": 1.0}],
        "fontFamily": FONT_FAMILY, "fontSize": str(size), "fontWeight": str(weight),
        "fontId": FONT_ID, "fontVariantId": variant, "fontStyle": "normal",
        "lineHeight": "1.3", "letterSpacing": "0", "textTransform": "none",
        "textDecoration": "none", "textDirection": "ltr", "path": "",
    }
    paragraph = {"key": "p0", "type": "paragraph", "children": [run],
                 "fills": [{"fillColor": color, "fillOpacity": 1.0}],
                 "text-align": align}
    shape["content"] = {"type": "root",
        "children": [{"type": "paragraph-set", "children": [paragraph]}], "fills": []}
    shape["positionData"] = [{
        "x": x, "y": y, "width": w, "height": lh,
        "x1": 0, "y1": 0, "x2": w, "y2": lh,
        "fontStyle": "normal", "textTransform": "none",
        "fontSize": f"{size}px", "fontWeight": str(weight),
        "textDecoration": "none", "letterSpacing": "normal",
        "fills": [{"fillColor": color, "fillOpacity": 1}],
        "direction": "ltr", "fontFamily": f'"{FONT_FAMILY}"',
        "text-align": align, "text": text,
    }]
    shape["growType"] = "auto-height"
    shape["fills"] = []
    for k in ("text", "svgAttrs", "layoutItemHSizing", "blocked"):
        shape.pop(k, None)


def restyle(path: Path) -> tuple[int, int]:
    rects, texts, overrides = SPECS[path.name]
    tmp = Path(tempfile.mkdtemp(prefix="penpot-restyle-")) / path.name
    nr = nt = 0
    with zipfile.ZipFile(path, "r") as src, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            if ("/pages/" in item.filename and item.filename.count("/") == 4
                    and item.filename.endswith(".json")):
                shape = json.loads(data)
                name, sid = shape.get("name", ""), shape.get("id", "")
                if shape.get("type") == "rect" and name in rects:
                    apply_rect(shape, rects[name], name); nr += 1
                    data = json.dumps(shape, ensure_ascii=False).encode("utf-8")
                elif shape.get("type") == "text":
                    spec = overrides.get(sid[-4:]) or texts.get(name)
                    if spec:
                        apply_text(shape, spec); nt += 1
                        data = json.dumps(shape, ensure_ascii=False).encode("utf-8")
            dst.writestr(item, data)
    shutil.move(str(tmp), str(path))
    return nr, nt


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+", type=Path)
    args = ap.parse_args()
    for f in args.files:
        if f.name not in SPECS:
            raise SystemExit(f"no style spec for {f.name}")
        r, t = restyle(f)
        print(f"restyled {f.name}: {r} rects, {t} texts")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
