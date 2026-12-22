#!/usr/bin/env python3
"""BUG-1401 上传/导出解耦判据（verifier-first）。

判据取真源 = docs/design/decisions/studio-upload-decouple-from-export-2026-12-23.md §4。
旧实现（上传请求必带 export_dir、读 manifest、上传面板嵌在导出弹窗）全红；
修复后全绿。`--self-test` 注入旧锚点必判红、新锚点必绿、改坏单点必 FAIL。
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPLOAD = ROOT / "download-engine/crates/orig-media/src/studio_upload.rs"
EXPORT_DIALOG = ROOT / "tauri-shell/src/components/media/ExportPreviewDialog.tsx"
UPLOAD_DIALOG = ROOT / "tauri-shell/src/components/media/StudioUploadDialog.tsx"
CONTEXT_ACTIONS = ROOT / "tauri-shell/src/shell/ContextBarSeriesActions.tsx"
API = ROOT / "tauri-shell/src/api/media.ts"
ROUTES = ROOT / "download-engine/crates/orig-daemon/src/routes.rs"
DESIGN = ROOT / "docs/design/decisions/studio-upload-decouple-from-export-2026-12-23.md"


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(f"{'PASS' if ok else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    return ok


def req_struct_seg(upload: str) -> str:
    if "pub struct StudioUploadReq" not in upload:
        return ""
    return upload.split("pub struct StudioUploadReq", 1)[1].split("}", 1)[0]


def d1(upload: str) -> bool:
    """上传请求不再有 export_dir，改为 series_ids/episode_ids。"""
    seg = req_struct_seg(upload)
    ok = bool(seg) and "export_dir" not in seg and "series_ids" in seg and "episode_ids" in seg
    return check("D1 上传请求无 export_dir，按 series_ids/episode_ids", ok, seg[:160])


def d2(upload: str) -> bool:
    """上传链路不读导出清单，直连库内 file_path + resolve_item_path。

    库根权威源为 `Store::library_root()`（内部派生自 `Store::download_root()`，
    全仓字节读取路径统一用它）；判据只认「Store 库根 + P2 唯一解析器」，
    不认导出中转或手工拼路径。
    """
    ok = ("manifest.json" not in upload
          and "content.json" not in upload
          and "ExportManifest" not in upload
          and "export_bundle(" not in upload
          and "resolve_item_path" in upload
          and ("library_root" in upload or "download_root" in upload))
    return check("D2 上传不读 manifest/content，直连 resolve_item_path", ok)


def d3(upload: str) -> bool:
    """保留 Bearer token、分片编排、失败列表语义（回归）。"""
    ok = ("Bearer " in upload
          and "initiate_body" in upload
          and "part_body" in upload
          and "complete_body" in upload
          and "UploadFailure" in upload
          and "ensure_valid_token" in upload)
    return check("D3 鉴权/分片/失败列表/续期语义保留", ok)


def d4(dialog: str, api: str, routes: str, standalone_src: str = "") -> bool:
    """导出弹窗无上传面板；独立上传入口（上下文动作条/独立上传弹窗）；路由仍在。"""
    no_upload_in_export = ("studioUpload" not in dialog
                           and "studio-upload-panel" not in dialog
                           and "studio-upload-run" not in dialog)
    pool = dialog + "\n" + api + "\n" + standalone_src
    standalone = 'data-testid="media-studio-upload"' in pool
    ok = (no_upload_in_export and standalone
          and "/api/media/studio/upload" in api
          and "/api/media/studio/upload" in routes)
    return check("D4 上传入口独立、导出弹窗无上传、路由保留", ok,
                 f"no_embed={no_upload_in_export} standalone={standalone}")


def d5(design: str) -> bool:
    """设计档为 decided 且含新契约字段。"""
    ok = ("status: decided" in design
          and "seriesIds" in design
          and "episodeIds" in design
          and "resolve_item_path" in design)
    return check("D5 设计档 decided + 新契约", ok)


CHECKS = [d1, d2, d3, d4, d5]


def run_all(upload: str, dialog: str, api: str, routes: str, design: str, standalone_src: str = "") -> bool:
    return all([d1(upload), d2(upload), d3(upload), d4(dialog, api, routes, standalone_src), d5(design)])


OLD_UPLOAD = (
    "pub struct StudioUploadReq { pub base_url: String, pub export_dir: String }\n"
    "let manifest_text = read(root.join(\"manifest.json\"));\n"
    "let content = read(content_path);\n"
    "auth_header = format!(\"Bearer {token}\");\n"
)
NEW_UPLOAD = (
    "pub struct StudioUploadReq { pub base_url: String, pub series_ids: Vec<i64>, pub episode_ids: Vec<i64> }\n"
    "let lib_root = store.download_root().await;\n"
    "let path = cache::resolve_item_path(&lib_root, &item.file_path);\n"
    "auth_header = format!(\"Bearer {token}\");\n"
    "ensure_valid_token(false).await;\n"
    "initiate_body(item); part_body(upload_id, n, data); complete_body(upload_id, parts, sha);\n"
    "plan.failures.push(UploadFailure { series_id, episode_id, local_path, reason });\n"
)
OLD_DIALOG = "import { studioUpload } from '../api/media'\n<div data-testid=\"studio-upload-panel\">\n"
NEW_DIALOG = "<Button data-testid=\"media-studio-upload\">\n"
OLD_API = "studioUpload({ baseUrl, exportDir: exportResult.exportDir })"
NEW_API = ("studioUpload({ baseUrl, seriesIds, episodeIds })  // testid media-studio-upload\n"
           "/api/media/studio/upload")
NEW_ROUTES = '.route("/api/media/studio/upload", post(orig_media::studio_upload::studio_upload))'
NEW_DESIGN = ("status: decided\nseriesIds episodeIds\nresolve_item_path\n")


def self_test() -> bool:
    ok = True
    old_results = [d1(OLD_UPLOAD), d2(OLD_UPLOAD), d3(OLD_UPLOAD),
                   d4(OLD_DIALOG, OLD_API, NEW_ROUTES), d5("")]
    ok &= check("T1 旧实现锚点 → 全红（验牙）", not any(old_results),
                f"old_pass={sum(old_results)}/5")
    ok &= check("T2 新实现夹具 → 全绿", run_all(NEW_UPLOAD, NEW_DIALOG, NEW_API, NEW_ROUTES, NEW_DESIGN))
    ok &= check("T3 改坏请求字段（回 export_dir）→ D1 判红",
                not d1(NEW_UPLOAD.replace("series_ids", "export_dir")))
    ok &= check("T4 改坏字节来源（回 manifest）→ D2 判红",
                not d2("manifest.json content.json ExportManifest"))
    ok &= check("T5 改坏入口（上传回嵌导出弹窗）→ D4 判红",
                not d4("studioUpload studio-upload-panel", NEW_API, NEW_ROUTES))
    ok &= check("T6 改坏字节源（回导出中转 export_bundle）→ D2 判红",
                not d2(NEW_UPLOAD + "\nexport_bundle(&st.store, None, dir);\n"))
    ok &= check("T7 改坏入口（撤掉独立入口 testid）→ D4 判红",
                not d4("", NEW_API, NEW_ROUTES, ""))
    print("\nBUG-1401 self-test:", "ALL PASS" if ok else "FAIL")
    return ok


def main() -> int:
    standalone_src = read(UPLOAD_DIALOG) + "\n" + read(CONTEXT_ACTIONS)
    results = [d1(read(UPLOAD)), d2(read(UPLOAD)), d3(read(UPLOAD)),
               d4(read(EXPORT_DIALOG), read(API), read(ROUTES), standalone_src), d5(read(DESIGN))]
    n = sum(results)
    print(f"\nBUG-1401 解耦判据: {n}/{len(results)}")
    return 0 if n == len(results) else 1


if __name__ == "__main__":
    sys.exit(0 if self_test() else 1) if "--self-test" in sys.argv else sys.exit(main())
