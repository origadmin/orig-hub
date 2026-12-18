#!/usr/bin/env python3
"""BUG-1388 静态判据：TG 卡片「已缓存」状态固定尾槽。

旧实现 TG_META_LINE_CLASS = flex flex-wrap，status 作为 TG_META_ORDER 末位被
flex-wrap 单独挤到下一行（相册行「已缓存」独占一行）。本判据锁：
  S1  元信息行 nowrap，不再拆散字段；
  S2  状态段固定行尾、shrink-0 + whitespace-nowrap，且仍是 TG_META_ORDER 末位；
  S3  可变长字段（channel）保留 truncate/min-w-0，承担窄容器收缩；
  S4  状态仍由 cardMetaFields 注入、文案仍是 tg.downloaded（不改语义）；
  T   teeth：逐项变异上述契约必须 FAIL。
判据先于实现；旧实现必须红。
"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARD = ROOT / 'tauri-shell/src/components/tg/TgCard.tsx'
MEDIA = ROOT / 'tauri-shell/src/components/tg/TgMediaCard.tsx'


def check(text_card: str, text_media: str) -> list[tuple[str, bool, str]]:
    r: list[tuple[str, bool, str]] = []

    import re
    m = re.search(r"TG_META_LINE_CLASS\s*=\s*'([^']*)'", text_card)
    cls = m.group(1) if m else ''
    r.append(('S1a 元信息行常量存在', bool(m), cls))
    r.append(('S1b 元信息行 flex-nowrap', 'flex-nowrap' in cls, cls))
    r.append(('S1c 不再 flex-wrap 拆散字段', 'flex-wrap' not in cls, cls))

    order_m = re.search(r'TG_META_ORDER\s*=\s*\[(.*?)\]\s*as const', text_card, re.S)
    order = order_m.group(1) if order_m else ''
    order_fields = [x.strip().strip("'") for x in order.replace('\n', ' ').split(',') if x.strip()]
    r.append(('S2a TG_META_ORDER 末位仍为 status',
              bool(order_fields) and order_fields[-1] == 'status', str(order_fields)))

    # TgMetaLine 内 status 段包裹固定槽：shrink-0 + whitespace-nowrap
    fn_m = re.search(r'export function TgMetaLine\([\s\S]*?\n\}', text_card)
    fn = fn_m.group(0) if fn_m else ''
    idx_status = fn.find("'status'")
    status_tail = fn[idx_status:] if idx_status >= 0 else ''
    r.append(('S2b TgMetaLine status 分支存在', idx_status >= 0, ''))
    r.append(('S2c 状态段 shrink-0', 'shrink-0' in status_tail, status_tail[:160]))
    r.append(('S2d 状态段 whitespace-nowrap', 'whitespace-nowrap' in status_tail, status_tail[:160]))

    r.append(('S3a 频道名 max-w 截断仍在', 'max-w-[45%] truncate' in text_media, ''))
    r.append(('S3b 频道名 min-w-0 可收缩', 'min-w-0' in text_media, ''))

    r.append(('S4a 状态仍由 cardMetaFields.status 注入', 'status:' in text_media, ''))
    r.append(('S4b 文案仍是 tg.downloaded', "t('tg.downloaded')" in text_media, ''))
    return r


def self_test() -> list[tuple[str, bool, str]]:
    """自检：喂合法/变异文本，验证判据谓词本身有牙。"""
    out: list[tuple[str, bool, str]] = []
    good_card = ("export const TG_META_LINE_CLASS = 'mt-1.5 flex flex-nowrap items-center gap-x-2 text-[12px] text-muted'\n"
                 "export const TG_META_ORDER = ['messageId','channel','type','size','duration','progress','date','status'] as const\n"
                 "export function TgMetaLine({ fields }) {\n"
                 "  return <p>{'status' ? <span className=\"shrink-0 whitespace-nowrap\">{fields.status}</span> : null}</p>\n"
                 "}\n")
    good_media = ("channel: <span className=\"max-w-[45%] truncate min-w-0\" />,\n"
                  "status: status ?? <span>{t('tg.downloaded')}</span>,\n")
    base = check(good_card, good_media)
    out.append(('SELF-0 合法契约全绿', all(p for _, p, _ in base), ''))

    bad_wrap = check(good_card.replace('flex-nowrap', 'flex-wrap'), good_media)
    out.append(('SELF-1 flex-wrap 回退必红',
                not dict((n, p) for n, p, _ in bad_wrap)['S1b 元信息行 flex-nowrap'], ''))

    bad_shrink = check(good_card.replace('shrink-0 ', ''), good_media)
    out.append(('SELF-2 去 shrink-0 必红',
                not dict((n, p) for n, p, _ in bad_shrink)['S2c 状态段 shrink-0'], ''))

    bad_order = check(good_card.replace(",'status']", ",'status','tail']"), good_media)
    out.append(('SELF-3 状态非末位必红',
                not dict((n, p) for n, p, _ in bad_order)['S2a TG_META_ORDER 末位仍为 status'], ''))

    bad_text = check(good_card, good_media.replace("t('tg.downloaded')", "'cached'"))
    out.append(('SELF-4 文案被改必红',
                not dict((n, p) for n, p, _ in bad_text)['S4b 文案仍是 tg.downloaded'], ''))
    return out


def teeth() -> list[tuple[str, bool, str]]:
    """反向证伪：对磁盘真实文本逐项变异，判据必须红。"""
    card = CARD.read_text(encoding='utf-8')
    media = MEDIA.read_text(encoding='utf-8')
    out: list[tuple[str, bool, str]] = []

    # 用常量整行替换（带前缀），避免命中注释里的同名 token
    const_old = "TG_META_LINE_CLASS = 'mt-1.5 flex flex-nowrap items-center gap-x-2 text-[12px] text-muted'"
    const_new = "TG_META_LINE_CLASS = 'mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted'"
    mut = card.replace(const_old, const_new, 1)
    d = dict((n, p) for n, p, _ in check(mut, media))
    out.append(('TEETH-1 真实源码 flex-wrap 变异必红',
                mut != card and not d['S1b 元信息行 flex-nowrap'], ''))

    # 用 JSX 整串替换（带 className= 前缀），避免命中注释
    jsx_old = '<span className="shrink-0 whitespace-nowrap">{fields[k]}</span>'
    jsx_new = '<span className="whitespace-nowrap">{fields[k]}</span>'
    mut2 = card.replace(jsx_old, jsx_new, 1)
    d2 = dict((n, p) for n, p, _ in check(mut2, media))
    out.append(('TEETH-2 真实源码去 shrink-0 必红',
                mut2 != card and not d2['S2c 状态段 shrink-0'], ''))

    mut3 = media.replace("t('tg.downloaded')", "'X'", 1)
    d3 = dict((n, p) for n, p, _ in check(card, mut3))
    out.append(('TEETH-3 真实源码改状态文案必红',
                mut3 != media and not d3['S4b 文案仍是 tg.downloaded'], ''))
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
