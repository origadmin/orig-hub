#!/usr/bin/env python3
"""BUG-1405 上传复用外层选择判据（verifier-first）。

用户 2026-12-23：「上传到 OAuth 服务 应该和外面的选择联动,而不是自己新开一个功能吧?」
设计档 §2.3 已写「选中剧/分集（复用库选择态）」，旧实现却在弹窗里重建全库 checkbox
列表 + 全选按钮，与剧集墙选择条脱节。修法：
  - 弹窗不再自建选择：无 checkbox / checked / 全选按钮；按传入的已选剧集生成 seriesIds；
  - 剧集墙选择条新增「批量上传」动作（`series-bulk-upload`），把外层已选剧集传给弹窗；
  - 上下文动作条入口复用外层选择；未勾选时提示且不打开空弹窗。

判据（S）：
  S1 弹窗无内部选择控件，请求 seriesIds 来自 props 的 series
  S2 媒体库面板把外层已选剧集传给弹窗，并在选择条提供上传动作
  S3 上下文入口保留且未勾选时提示不打开；设计档同步选择联动
  T1–T4 牙齿：回退 checkbox / 传全库 / 撤选择条入口 / 撤未选守卫必红
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIALOG = ROOT / "tauri-shell/src/components/media/StudioUploadDialog.tsx"
PANEL = ROOT / "tauri-shell/src/components/MediaLibraryPanel.tsx"
CONTEXT = ROOT / "tauri-shell/src/shell/ContextBarSeriesActions.tsx"
DESIGN = ROOT / "docs/design/decisions/studio-upload-decouple-from-export-2026-12-23.md"


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def dialog_ok(dialog: str) -> tuple[bool, str]:
    no_checkbox = all(
        k not in dialog
        for k in ('type="checkbox"', "setChecked", "exportSelectAll", "exportUnselectAll", "allChecked")
    )
    no_checked_state = not re.search(r"\bconst\s*\[checked\b|\bchecked=\{checked\b", dialog)
    ids_from_props = bool(re.search(
        r"seriesIds\s*:\s*series\.map\(\s*(?:\(\s*\w+\s*\)|\w+)\s*=>\s*\w+\.id\s*\)",
        dialog,
    ))
    return (no_checkbox and no_checked_state and ids_from_props), (
        f"no_checkbox={no_checkbox} no_checked_state={no_checked_state} ids_from_props={ids_from_props}"
    )


def panel_ok(panel: str) -> tuple[bool, str]:
    has_bulk_button = 'data-testid="series-bulk-upload"' in panel
    passes_selected = bool(re.search(r"setStudioUploadSeries\(selectedSeriesList\)", panel))
    dialog_block = (re.search(r"<StudioUploadDialog[\s\S]{0,300}?/>", panel) or [""])[0]
    dialog_prop = "series={studioUploadSeries}" in dialog_block
    no_all_series = "series={series}" not in dialog_block
    guard = (("selectedSeriesList.length === 0" in panel
              or "studioUploadTargetRef.current.length === 0" in panel)
             and "media.studioUpload.selectSeriesFirst" in panel)
    return (has_bulk_button and passes_selected and dialog_prop and no_all_series and guard), (
        f"bulk_button={has_bulk_button} passes_selected={passes_selected} "
        f"dialog_prop={dialog_prop} no_all_series={no_all_series} guard={guard}"
    )


def context_design_ok(context: str, design: str) -> tuple[bool, str]:
    entry = ("media-studio-upload" in context and "studioUpload" in context)
    design_ok = (
        "series-bulk-upload" in design
        and "外层" in design
        and "verify_bug1405" in design
    )
    return (entry and design_ok), f"entry={entry} design_ok={design_ok}"


def evaluate(dialog: str, panel: str, context: str, design: str) -> list[tuple[str, bool, str]]:
    d_ok, d_detail = dialog_ok(dialog)
    p_ok, p_detail = panel_ok(panel)
    c_ok, c_detail = context_design_ok(context, design)
    return [
        ("S1 弹窗无内部选择控件，seriesIds 来自 props", d_ok, d_detail),
        ("S2 面板把外层已选剧集传给弹窗并在选择条提供上传动作", p_ok, p_detail),
        ("S3 上下文入口保留 + 未选守卫 + 设计档同步", c_ok, c_detail),
    ]


def run_all(dialog: str, panel: str, context: str, design: str) -> bool:
    return all(ok for _, ok, _ in evaluate(dialog, panel, context, design))


NEW_DIALOG = (
    "export function StudioUploadDialog(props: { series: MediaSeries[] }) {\n"
    "  const r = await studioUpload({ baseUrl, seriesIds: series.map((s) => s.id) })\n"
    "  <div data-testid=\"studio-upload-scope\">{series.map((s) => <div key={s.id}>{s.title}</div>)}</div>\n"
    "}\n"
)
OLD_DIALOG = (
    "const [checked, setChecked] = useState<Set<number>>(() => new Set(series.map((s) => s.id)))\n"
    "<input type=\"checkbox\" checked={checked.has(s.id)} />\n"
    "t('media.exportSelectAll') / t('media.exportUnselectAll')\n"
    "seriesIds: ids\n"
)
NEW_PANEL = (
    '<Button data-testid="series-bulk-upload" onClick={() => setStudioUploadSeries(selectedSeriesList)}>'
    "{t('media.series.bulkUpload')}</Button>\n"
    "if (selectedSeriesList.length === 0) setError(t('media.studioUpload.selectSeriesFirst'))\n"
    "{studioUploadSeries ? <StudioUploadDialog series={studioUploadSeries} /> : null}\n"
)
NEW_CONTEXT = '<Button data-testid="media-studio-upload" onClick={filesActions.studioUpload} />\n'
NEW_DESIGN = "series-bulk-upload\n外层已选剧集\nverify_bug1405_upload_uses_selection.py\n"


def self_test() -> bool:
    ok = True
    ok &= check("T1 旧弹窗（checkbox/checked）→ S1 判红",
                not evaluate(OLD_DIALOG, NEW_PANEL, NEW_CONTEXT, NEW_DESIGN)[0][1])
    ok &= check("T2 弹窗仍收全库 series={series} → S2 判红",
                not evaluate(NEW_DIALOG, NEW_PANEL.replace("series={studioUploadSeries}", "series={series}"),
                             NEW_CONTEXT, NEW_DESIGN)[1][1])
    ok &= check("T3 撤掉选择条上传按钮 → S2 判红",
                not evaluate(NEW_DIALOG, NEW_PANEL.replace('data-testid="series-bulk-upload"', 'data-testid="x"'),
                             NEW_CONTEXT, NEW_DESIGN)[1][1])
    ok &= check("T4 撤掉未选守卫 → S2 判红",
                not evaluate(NEW_DIALOG, NEW_PANEL.replace("selectedSeriesList.length === 0", "false"),
                             NEW_CONTEXT, NEW_DESIGN)[1][1])
    ok &= check("T5 新实现夹具 → 全绿",
                run_all(NEW_DIALOG, NEW_PANEL, NEW_CONTEXT, NEW_DESIGN))
    print("\nBUG-1405 self-test:", "ALL PASS" if ok else "FAIL")
    return ok


def main() -> int:
    res = evaluate(read(DIALOG), read(PANEL), read(CONTEXT), read(DESIGN))
    for label, ok, detail in res:
        check(label, ok, detail)
    n = sum(1 for _, ok, _ in res if ok)
    print(f"\nBUG-1405 上传选择联动判据: {n}/{len(res)}")
    return 0 if n == len(res) else 1


if __name__ == "__main__":
    sys.exit(0 if self_test() else 1) if "--self-test" in sys.argv else sys.exit(main())
