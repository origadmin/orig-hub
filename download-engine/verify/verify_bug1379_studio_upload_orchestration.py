#!/usr/bin/env python3
"""BUG-1379 / G6 判据：Hub → Studio 逐片上传编排。

正向：登录一次取 token；每文件 initiate（读响应 chunk_size）→ 逐片 base64 → 收 etag →
      complete 传全片 + 源文件 sha256；单文件失败不中断整批；凭据不落配置。
反向证伪：把 token 丢掉 / 硬编码 5MB / 丢 etag / 用文件名 hash / 单文件失败即中断，
          检测器必须判红；磁盘源码不改。

用法：python download-engine/verify/verify_bug1379_studio_upload_orchestration.py
退出码 0 = 全部通过；1 = 有断言未过。
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "studio_upload.rs"
FRONT = ROOT / "tauri-shell" / "src" / "components" / "media" / "ExportPreviewDialog.tsx"
API = ROOT / "tauri-shell" / "src" / "api" / "media.ts"
DOC = ROOT / "docs" / "design" / "decisions" / "studio-upload-orchestration-2026-12-16.md"


def read_all() -> tuple[str, str, str, str]:
    return tuple(p.read_text(encoding="utf-8") for p in (SRC, FRONT, API, DOC))


def fn_body(text: str, sig: str) -> str:
    start = text.index(sig)
    brace = text.index("{", start)
    depth = 0
    for i in range(brace, len(text)):
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    raise AssertionError(f"unbalanced braces for {sig!r}")


def replace_in_fn(text: str, sig: str, old: str, new: str) -> str:
    body = fn_body(text, sig)
    start = text.index(body)
    if old not in body:
        raise AssertionError(f"mutation target not found in {sig!r}: {old!r}")
    return text[:start] + body.replace(old, new, 1) + text[start + len(body) :]


def replace_all_in_fn(text: str, sig: str, old: str, new: str) -> str:
    body = fn_body(text, sig)
    start = text.index(body)
    if old not in body:
        raise AssertionError(f"mutation target not found in {sig!r}: {old!r}")
    return text[:start] + body.replace(old, new) + text[start + len(body) :]


def detect(files: tuple[str, str, str, str]) -> set[str]:
    src, front, api, doc = files
    bad: set[str] = set()

    def has(sig: str) -> bool:
        return sig in src

    if not has("pub fn signin_body(") or not has("pub fn parse_signin_token("):
        bad.add("A1-signin-body-or-parser-missing")
    if not has("pub fn initiate_body(") or not has("pub fn parse_initiate("):
        bad.add("A2-initiate-body-or-parser-missing")
    if not has("pub fn part_body(") or not has("pub fn parse_part("):
        bad.add("A3-part-body-or-parser-missing")
    if not has("pub fn complete_body(") or not has("pub struct UploadPartDone"):
        bad.add("A4-complete-body-or-part-struct-missing")
    if not has("pub async fn run_upload("):
        bad.add("A5-run-upload-missing")

    if '"/api/v1/auth/signin"' not in src or '"/api/v1/uploads/multipart"' not in src:
        bad.add("A6-endpoint-contract-missing")
    if "Bearer " not in src or "authorization" not in src.lower():
        bad.add("A7-bearer-token-not-sent")
    if "base64" not in src or "STANDARD.encode" not in src:
        bad.add("A8-part-data-not-base64")

    run = fn_body(src, "pub async fn run_upload(") if "pub async fn run_upload(" in src else ""
    if "parse_initiate" not in run:
        bad.add("A9-chunk-size-not-from-initiate-response")
    for hardcoded in ("5 * 1024 * 1024", "5242880"):
        if hardcoded in run:
            bad.add("A10-chunk-size-hardcoded-" + hardcoded)
    if "parse_part" not in run or "parts.push" not in run:
        bad.add("A11-etag-not-collected")
    if "item.expected_sha256" not in run or "complete_body" not in run:
        bad.add("A12-complete-not-using-source-sha256")
    if "failures.push" not in run or "continue" not in run:
        bad.add("A13-single-file-failure-aborts-batch")
    if "config" in run.lower() and "password" in run.lower():
        bad.add("A14-credentials-persisted")

    if "studio/upload" not in api or "studioUpload" not in api:
        bad.add("A15-frontend-api-missing")
    if "exportResult" not in front or "studio" not in front.lower():
        bad.add("A16-frontend-upload-entry-missing")
    doc_lower = doc.lower()
    if "chunk_size" not in doc_lower or "etag" not in doc_lower or "sha256" not in doc_lower.replace("sha-256", "sha256"):
        bad.add("A17-g6-decision-doc-missing-contract")
    return bad


def mutate(files: tuple[str, str, str, str], kind: str) -> tuple[str, str, str, str]:
    src, front, api, doc = list(files)
    run_sig = "pub async fn run_upload("
    if kind == "drop-bearer":
        # 注释里也写了 Bearer；整文件替换才能让 A7 真正判红。
        src = src.replace("Bearer ", "Basic ")
    elif kind == "hardcode-chunk":
        src = replace_in_fn(src, run_sig, "parse_initiate(", "Ok((String::new(), 5 * 1024 * 1024))(")
    elif kind == "drop-etag":
        src = replace_in_fn(src, run_sig, "parts.push", "let _ =")
    elif kind == "hash-filename":
        src = replace_in_fn(src, run_sig, "item.expected_sha256", "item.filename")
    elif kind == "abort-on-failure":
        src = replace_all_in_fn(src, run_sig, "continue", "return result")
    else:
        raise ValueError(kind)
    return (src, front, api, doc)


def main() -> int:
    files = read_all()
    checks = 0
    failed: list[str] = []

    def check(label: str, ok: bool) -> None:
        nonlocal checks
        checks += 1
        print(("PASS " if ok else "FAIL ") + label)
        if not ok:
            failed.append(label)

    violations = detect(files)
    check("正向：G6 编排源码与契约判据全部成立", not violations)
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    expected = {
        "drop-bearer": "A7-bearer-token-not-sent",
        "hardcode-chunk": "A10-chunk-size-hardcoded-5 * 1024 * 1024",
        "drop-etag": "A11-etag-not-collected",
        "hash-filename": "A12-complete-not-using-source-sha256",
        "abort-on-failure": "A13-single-file-failure-aborts-batch",
    }
    for kind, code in expected.items():
        try:
            got = detect(mutate(files, kind))
        except (ValueError, AssertionError) as e:
            got = {f"MUTATION-FAILED:{kind}"}
        check(f"反向证伪：装回 {kind} 必判红（{code}）", code in got)
    print(f"SUMMARY {checks - len(failed)}/{checks}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
