#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-551 验收：全仓 .tsx 不再有原生 <select> 标签，插件表单最后一处已收口到 NativeSelect。
# 反向证伪：把 TemplateRenderer.tsx 改回原生 <select> 即 FAIL（非恒绿）。
import io
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'tauri-shell', 'src')
TEMPLATE = 'tauri-shell/src/shell/TemplateRenderer.tsx'

# 真正的 JSX 标签：<select 后跟空白 / > / 换行；注释里的 `<select>` 反引号引用不算。
TAG = re.compile(r'<select(?=[\s>])')


def is_comment(line: str) -> bool:
    s = line.lstrip()
    if s.startswith(('*', '//', '/*', '#')):
        return True
    # 文档字符串里以反引号包住的 `<select>` 是叙述，不是标签
    if '`<select' in line:
        return True
    return False


def self_test() -> int:
    """反向证伪：一段真实的原生 select 必须被检测捕获，注释里的引用必须被放行。"""
    real = '                  <select className={common} value={v}>'
    comment = ' * 取代全仓散落的 8 处原生 `<select>`。'
    if not (not is_comment(real) and TAG.search(real)):
        print('FAIL self-test: 原生 <select> 未被捕获（恒绿风险）')
        return 1
    if not (is_comment(comment) and TAG.search(comment)):
        print('FAIL self-test: 注释判据失效')
        return 1
    print('PASS self-test: 原生 select 可捕获、注释引用可放行（反向证伪有效）')
    return 0


def main():
    if '--self-test' in sys.argv:
        return self_test()
    bad = []
    for base, _dirs, files in os.walk(SRC):
        for name in files:
            if not name.endswith(('.tsx', '.ts')):
                continue
            p = os.path.join(base, name)
            text = io.open(p, encoding='utf-8', errors='replace').read()
            for no, line in enumerate(text.splitlines(), 1):
                if not is_comment(line) and TAG.search(line):
                    rel = os.path.relpath(p, ROOT).replace('\\', '/')
                    bad.append(f'{rel}:{no}: {line.strip()}')

    tpath = os.path.join(ROOT, TEMPLATE)
    text = io.open(tpath, encoding='utf-8', errors='replace').read()
    if 'NativeSelect' not in text:
        bad.append(f'{TEMPLATE}: 缺少共享组件 NativeSelect（可能被 revert）')
    if 'plugin-field-${f.key}-select' not in text:
        bad.append(f'{TEMPLATE}: 缺少插件字段下拉的 testId（可能被 revert）')

    if bad:
        print('FAIL BUG-551: 仍存在原生 <select> 或共享组件被 revert：')
        for b in bad[:20]:
            print(f'  - {b}')
        return 1
    print('PASS BUG-551: 全仓零原生 <select>；TemplateRenderer 插件表单已用 NativeSelect')
    return 0


if __name__ == '__main__':
    sys.exit(main())
