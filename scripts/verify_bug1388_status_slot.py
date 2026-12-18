#!/usr/bin/env python3
"""BUG-1388 静态判据：TG 卡片 meta 原子块与事实字段防断行。

旧实现只把 status 固定成 shrink-0 whitespace-nowrap，而 size/duration/date 仍
是可收缩且可断行的 flex item：整行 flex-nowrap 只禁止 item 跨行，不禁止 item
内部在空格处断行。本判据钉死根因修复：

  S1  meta 块自身是 w-fit 自包含块且不被 max-w-full 钳制，块内 flex-nowrap；
  S2  事实字段统一 TG_META_ATOM_CLASS = shrink-0 whitespace-nowrap；
  S3  channel 是唯一收缩槽（固定 px 上限 + min-w-0 + truncate），不用百分比上限；
  S4  折叠行与详情都走 TgMetaLine(cardMetaFields(...))，不再手写第二套 meta p；
  T   逐项变异必须 FAIL，含真实失败模式「保留 nowrap 但事实字段可断行」。

判据先行；当前旧实现必须红。禁止在 harness 里手工给替身字段补 shrink-0。
"""
import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARD = ROOT / 'tauri-shell/src/components/tg/TgCard.tsx'
MEDIA = ROOT / 'tauri-shell/src/components/tg/TgMediaCard.tsx'


def _const(text: str, name: str) -> str:
    m = re.search(r"export const " + re.escape(name) + r"\s*=\s*'([^']*)'", text)
    return m.group(1) if m else ''


def _func(text: str, name: str) -> str:
    start = text.find(f'export function {name}(')
    if start < 0:
        return ''
    paren = text.find('(', start)
    if paren < 0:
        return ''
    depth = 0
    close = -1
    for i in range(paren, len(text)):
        if text[i] == '(':
            depth += 1
        elif text[i] == ')':
            depth -= 1
            if depth == 0:
                close = i
                break
    body_start = text.find('{', close + 1) if close >= 0 else -1
    if body_start < 0:
        return text[start:]
    depth = 0
    for i in range(body_start, len(text)):
        if text[i] == '{':
            depth += 1
        elif text[i] == '}':
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
    return text[start:]


def check(text_card: str, text_media: str) -> list[tuple[str, bool, str]]:
    r: list[tuple[str, bool, str]] = []
    line = _const(text_card, 'TG_META_LINE_CLASS')
    atom = _const(text_card, 'TG_META_ATOM_CLASS')
    channel = _const(text_card, 'TG_META_CHANNEL_CLASS')
    meta_fn = _func(text_card, 'TgMetaLine')
    fields_fn = _func(text_media, 'cardMetaFields')
    detail_m = re.search(r'export function TgCardDetail[\s\S]*\Z', text_media)
    detail = detail_m.group(0) if detail_m else ''

    order_m = re.search(r'TG_META_ORDER\s*=\s*\[([\s\S]*?)\]\s*as const', text_card, re.S)
    order_raw = order_m.group(1) if order_m else ''
    order = [x.strip().strip("'") for x in order_raw.replace('\n', ' ').split(',') if x.strip()]

    r.append(('S1a meta 行常量存在', bool(line), line))
    r.append(('S1b meta 块 flex-nowrap', 'flex-nowrap' in line, line))
    r.append(('S1c 不再 flex-wrap 拆散 item', 'flex-wrap' not in line, line))
    r.append(('S1d meta 块 w-fit 自包含', 'w-fit' in line, line))
    r.append(('S1e meta 块不被 max-w-full 钳制', 'max-w-full' not in line, line))
    r.append(('S1f meta 块有真 DOM 锚点', 'data-testid="tg-meta-line"' in meta_fn, ''))

    r.append(('S2a 事实原子常量存在', bool(atom), atom))
    r.append(('S2b 事实原子 whitespace-nowrap', 'whitespace-nowrap' in atom, atom))
    r.append(('S2c 事实原子 shrink-0', 'shrink-0' in atom, atom))
    r.append(('S2d TgMetaLine 使用事实原子槽', 'TG_META_ATOM_CLASS' in meta_fn, ''))
    r.append(('S2e status 特判已移除', "k === 'status'" not in meta_fn, ''))
    r.append(('S2f 非 channel 字段才有原子类（无 status 孤例）',
              "k === 'channel'" in meta_fn and meta_fn.count('TG_META_ATOM_CLASS') >= 1, ''))

    r.append(('S3a channel 收缩常量存在', bool(channel), channel))
    r.append(('S3b channel 槽 min-w-0', 'min-w-0' in channel, channel))
    r.append(('S3c channel 槽 truncate', 'truncate' in channel, channel))
    r.append(('S3d channel 槽固定 px 上限（无百分比）',
              'max-w-[' in channel and '%' not in channel, channel))
    r.append(('S3e TgMetaLine 使用 channel 槽', 'TG_META_CHANNEL_CLASS' in meta_fn, ''))
    r.append(('S3f channel 文本在 cardMetaFields 只带 title',
              'title={view.channelTitle}' in fields_fn and 'max-w-' not in fields_fn, fields_fn[:160]))
    r.append(('S3g status 仍是 TG_META_ORDER 末位',
              bool(order) and order[-1] == 'status', str(order)))

    r.append(('S4a 状态仍由 cardMetaFields.status 注入', 'status:' in fields_fn, ''))
    r.append(('S4b 状态文案仍是 tg.downloaded', "t('tg.downloaded')" in fields_fn, ''))
    r.append(('S4c 详情 meta 走唯一 TgMetaLine/cardMetaFields',
              '<TgMetaLine' in detail and 'cardMetaFields(' in detail, detail[:160]))
    r.append(('S4d 详情不再手写 TG_META_LINE_CLASS p',
              'TG_META_LINE_CLASS' not in detail, detail[:160]))
    return r


def self_test() -> list[tuple[str, bool, str]]:
    """自检：合法/变异样本验证判据谓词本身有牙。"""
    out: list[tuple[str, bool, str]] = []
    good_card = (
        "export const TG_META_LINE_CLASS = 'mt-1.5 flex w-fit flex-nowrap items-center gap-x-2 text-[12px] text-muted'\n"
        "export const TG_META_ATOM_CLASS = 'shrink-0 whitespace-nowrap'\n"
        "export const TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px] truncate'\n"
        "export const TG_META_ORDER = ['messageId','channel','type','size','duration','progress','date','status'] as const\n"
        "export function TgMetaLine({ fields }) {\n"
        "  return <p data-testid=\"tg-meta-line\" className={TG_META_LINE_CLASS}>\n"
        "    {order.map((k) => k === 'channel'\n"
        "      ? <span className={TG_META_CHANNEL_CLASS}>{fields[k]}</span>\n"
        "      : <span className={TG_META_ATOM_CLASS}>{fields[k]}</span>)}\n"
        "  </p>\n"
        "}\n"
    )
    good_media = (
        "export function cardMetaFields(view, opts) {\n"
        "  return {\n"
        "    channel: <span title={view.channelTitle}>{view.channelTitle}</span>,\n"
        "    status: status ?? <span className=\"text-success\">{t('tg.downloaded')}</span>,\n"
        "  }\n"
        "}\n"
        "export function TgCardDetail(props) {\n"
        "  return <TgMetaLine fields={cardMetaFields(view, { t, status, progress, includeMessageId: true })} />\n"
        "}\n"
    )
    base = dict((n, p) for n, p, _ in check(good_card, good_media))
    out.append(('SELF-0 合法契约全绿', all(base.values()), ''))

    mutations = [
        ('SELF-1 去 w-fit 必红', good_card.replace('w-fit ', ''), good_media,
         'S1d meta 块 w-fit 自包含'),
        ('SELF-2 事实字段可断行必红',
         good_card.replace("TG_META_ATOM_CLASS = 'shrink-0 whitespace-nowrap'", "TG_META_ATOM_CLASS = 'shrink-0'"),
         good_media, 'S2b 事实原子 whitespace-nowrap'),
        ('SELF-3 channel 不截断必红',
         good_card.replace("TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px] truncate'",
                           "TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px]'"),
         good_media, 'S3c channel 槽 truncate'),
        ('SELF-4 详情手写 meta 必红', good_card,
         good_media.replace('<TgMetaLine', '<p'),
         'S4c 详情 meta 走唯一 TgMetaLine/cardMetaFields'),
        ('SELF-5 改状态文案必红', good_card,
         good_media.replace("t('tg.downloaded')", "'cached'"),
         'S4b 状态文案仍是 tg.downloaded'),
        ('SELF-6 max-w-full 钳制块宽必红',
         good_card.replace('flex w-fit flex-nowrap', 'flex w-fit max-w-full flex-nowrap'),
         good_media, 'S1e meta 块不被 max-w-full 钳制'),
        ('SELF-7 channel 百分比上限必红',
         good_card.replace('max-w-[180px]', 'max-w-[45%]'),
         good_media, 'S3d channel 槽固定 px 上限（无百分比）'),
    ]
    for name, card_mut, media_mut, key in mutations:
        d = dict((n, p) for n, p, _ in check(card_mut, media_mut))
        out.append((name, key in d and not d[key], ''))
    return out


def teeth() -> list[tuple[str, bool, str]]:
    """对磁盘真实源码逐项变异；判据必须红。"""
    card = CARD.read_text(encoding='utf-8')
    media = MEDIA.read_text(encoding='utf-8')
    out: list[tuple[str, bool, str]] = []

    cases = [
        ('TEETH-1 真实源码去 w-fit 必红', card,
         "TG_META_LINE_CLASS = 'mt-1.5 flex w-fit flex-nowrap items-center gap-x-2 text-[12px] text-muted'",
         "TG_META_LINE_CLASS = 'mt-1.5 flex flex-nowrap items-center gap-x-2 text-[12px] text-muted'",
         media, 'S1d meta 块 w-fit 自包含'),
        ('TEETH-2 真实失败模式：nowrap 下事实字段可断行必红', card,
         "TG_META_ATOM_CLASS = 'shrink-0 whitespace-nowrap'",
         "TG_META_ATOM_CLASS = 'shrink-0'",
         media, 'S2b 事实原子 whitespace-nowrap'),
        ('TEETH-3 真实源码 channel 不截断必红', card,
         "TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px] truncate'",
         "TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px]'",
         media, 'S3c channel 槽 truncate'),
        ('TEETH-4 真实源码详情手写 meta 必红', card, '', '',
         media.replace('<TgMetaLine fields={cardMetaFields(', '<p>{cardMetaFields('),
         'S4c 详情 meta 走唯一 TgMetaLine/cardMetaFields'),
        ('TEETH-5 真实源码改状态文案必红', card, '', '',
         media.replace("t('tg.downloaded')", "'X'", 1),
         'S4b 状态文案仍是 tg.downloaded'),
        ('TEETH-6 真实源码装回 max-w-full 钳制必红', card,
         "TG_META_LINE_CLASS = 'mt-1.5 flex w-fit flex-nowrap items-center gap-x-2 text-[12px] text-muted'",
         "TG_META_LINE_CLASS = 'mt-1.5 flex w-fit max-w-full flex-nowrap items-center gap-x-2 text-[12px] text-muted'",
         media, 'S1e meta 块不被 max-w-full 钳制'),
        ('TEETH-7 真实源码 channel 百分比上限必红', card,
         "TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[180px] truncate'",
         "TG_META_CHANNEL_CLASS = 'inline-block min-w-0 max-w-[45%] truncate'",
         media, 'S3d channel 槽固定 px 上限（无百分比）'),
    ]
    for name, card_src, old, new, media_src, key in cases:
        card_mut = card_src.replace(old, new, 1) if old else card_src
        changed = card_mut != card_src or media_src != media
        d = dict((n, p) for n, p, _ in check(card_mut, media_src))
        out.append((name, changed and key in d and not d[key], ''))
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--self-test', action='store_true')
    ap.add_argument('--teeth', action='store_true')
    args = ap.parse_args()

    if args.self_test:
        rows = self_test()
    elif args.teeth:
        rows = teeth()
    else:
        rows = check(CARD.read_text(encoding='utf-8'), MEDIA.read_text(encoding='utf-8'))

    fail = 0
    for name, passed, detail in rows:
        if not passed:
            fail += 1
        print(f"[{'PASS' if passed else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not passed else ''))
    print(f"\n{len(rows) - fail}/{len(rows)} passed.")
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
