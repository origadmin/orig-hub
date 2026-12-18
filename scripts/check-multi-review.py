#!/usr/bin/env python3
"""多人独立评审规则门禁（docs/standards/multi-review.md R3）。

校验 `docs/design/decisions/*-assessment-*.md`：
  M1 五节齐全（触发 / 多视角评估结论 / 根因归一 / 整体方案 / 待拍板项）
  M2 多视角结论下独立 ### 小节 >= 3
  M3 待拍板项 >= 2 个选项行且含「推荐」
  M4 根因归一非空且非占位
--self-test 四类变异各必须 FAIL（反向证伪）。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DECISIONS = ROOT / 'docs/design/decisions'
PATTERN = re.compile(r'.*-assessment-(\d{4}-\d{2}-\d{2})\.md$')
# R3 棘轮：本规则 2026-12-19 生效，只校验生效日及之后的评审档，
# 存量 assessment 文档不追溯（与 fcs.registry.baseline 同型）。
EFFECTIVE_DATE = '2026-12-19'

REQUIRED_SECTIONS = ['触发', '多视角评估结论', '根因归一', '整体方案', '待拍板项']
PLACEHOLDER = re.compile(r'待定|待裁定|待拍板$|TODO|待补', re.I)


def _section(text: str, name: str) -> str:
    # 支持本仓 decisions 惯例的编号标题（如 `## 2. 多视角评估结论`）
    m = re.search(r'^##\s+(?:\d+\.\s+)?' + re.escape(name) + r'(.*?)(?=^## |\Z)', text, re.M | re.S)
    return m.group(1) if m else ''


def _option_rows(pending: str) -> list[str]:
    """只数有实质内容的选项行：表格数据行或列表项；排除表头/分隔行/纯说明。"""
    rows: list[str] = []
    for ln in pending.splitlines():
        s = ln.strip()
        if re.match(r'^\|', s):
            cells = [c.strip() for c in s.strip('|').split('|')]
            if not cells:
                continue
            first = cells[0]
            if set(first) <= set('-: ') or not first:  # 分隔行
                continue
            if first in ('选项', '方案', '分支') or first.startswith('选项 |'):  # 表头
                continue
            rows.append(ln)
        elif re.match(r'^[-*]\s+', s):
            rows.append(ln)
    return rows


def check_one(path: Path) -> list[tuple[str, bool, str]]:
    r: list[tuple[str, bool, str]] = []
    text = path.read_text(encoding='utf-8')
    rel = path.relative_to(ROOT).as_posix()

    for sec in REQUIRED_SECTIONS:
        r.append((f'M1 {rel} 含 ## {sec}', bool(_section(text, sec)), ''))

    views = _section(text, '多视角评估结论')
    n_views = len(re.findall(r'^###\s+\S', views, re.M))
    r.append((f'M2 {rel} 独立视角 >=3', n_views >= 3, f'found={n_views}'))

    pending = _section(text, '待拍板项')
    opt_rows = _option_rows(pending)
    has_recommend = '推荐' in pending
    r.append((f'M3 {rel} 待拍板 >=2 选项', len(opt_rows) >= 2, f'found={len(opt_rows)}'))
    r.append((f'M3 {rel} 含推荐标记', has_recommend, ''))

    root_cause = _section(text, '根因归一').strip()
    r.append((f'M4 {rel} 根因归一非空非占位',
              bool(root_cause) and not PLACEHOLDER.search(root_cause[:80]),
              root_cause[:80].replace('\n', ' ')))
    return r


def self_test() -> list[tuple[str, bool, str]]:
    good = '''---
status: draft
---
## 触发
二次 NG，用户原话。
## 多视角评估结论
### V1 布局
证据 file.tsx:12。
### V2 契约
证据 contract.json:3。
### V3 判据
证据 verify.cjs:9。
## 根因归一
单一根因是无机器契约。
## 整体方案
按层拆。
## 待拍板项
| 选项 | 内容 |
| A（推荐） | 全套 |
| B | 部分 |
'''
    out: list[tuple[str, bool, str]] = []
    ok_rows = check_text(good, 'self')
    out.append(('SELF-0 合法评审档全绿', all(p for _, p, _ in ok_rows), ''))

    bad_no_sec = check_text(good.replace('## 根因归一', '## 别的'), 'self')
    out.append(('SELF-1 缺节必红',
                any(not p and '根因归一' in n for n, p, _ in bad_no_sec), ''))

    bad_views = check_text(good.replace('### V3 判据\n证据 verify.cjs:9。', ''), 'self')
    out.append(('SELF-2 少视角必红',
                any(not p and '独立视角' in n for n, p, _ in bad_views), ''))

    bad_options = check_text(good.replace('| B | 部分 |', ''), 'self')
    out.append(('SELF-3 少选项必红',
                any(not p and '>=2 选项' in n for n, p, _ in bad_options), ''))

    bad_root = check_text(good.replace('单一根因是无机器契约。', '待裁定。'), 'self')
    out.append(('SELF-4 占位根因必红',
                any(not p and '根因归一非空' in n for n, p, _ in bad_root), ''))
    return out


def check_text(text: str, label: str) -> list[tuple[str, bool, str]]:
    r: list[tuple[str, bool, str]] = []
    for sec in REQUIRED_SECTIONS:
        r.append((f'M1 {label} 含 ## {sec}', bool(_section(text, sec)), ''))
    views = _section(text, '多视角评估结论')
    n_views = len(re.findall(r'^###\s+\S', views, re.M))
    r.append((f'M2 {label} 独立视角 >=3', n_views >= 3, f'found={n_views}'))
    pending = _section(text, '待拍板项')
    opt_rows = _option_rows(pending)
    r.append((f'M3 {label} 待拍板 >=2 选项', len(opt_rows) >= 2, f'found={len(opt_rows)}'))
    r.append((f'M3 {label} 含推荐标记', '推荐' in pending, ''))
    root_cause = _section(text, '根因归一').strip()
    r.append((f'M4 {label} 根因归一非空非占位',
              bool(root_cause) and not PLACEHOLDER.search(root_cause[:80]),
              root_cause[:80].replace('\n', ' ')))
    return r


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--self-test', action='store_true')
    args = ap.parse_args()

    rows: list[tuple[str, bool, str]] = []
    if args.self_test:
        rows = self_test()
    else:
        files = sorted(
            p for p in DECISIONS.glob('*-assessment-*.md')
            if PATTERN.match(p.name) and PATTERN.match(p.name).group(1) >= EFFECTIVE_DATE
        )
        if not files:
            print(f'check-multi-review: PASS - 0 份评审档（生效日 {EFFECTIVE_DATE} 之后无适用对象）')
            return 0
        for p in files:
            rows.extend(check_one(p))

    fail = 0
    for name, passed, detail in rows:
        if not passed:
            fail += 1
        print(f"[{'PASS' if passed else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not passed else ''))
    print(f"\n{len(rows) - fail}/{len(rows)} passed.")
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
