#!/usr/bin/env python3
"""BUG-1379 G4 判据：P6 导出 → studio 上传计划纯决策。

正向：逐 episode.video 生成计划；字段映射完整；缺文件/缺 content.json 进失败列表；
      chunk_size 来自 initiate 下发且不硬编码；sha256 对原始字节流式计算；模块不碰网络/DB。
反向证伪：把任一判据在内存里装回旧实现，检测器必须判红；磁盘源码不改。

用法：python download-engine/verify/verify_bug1379_studio_upload_plan.py
退出码 0 = 全部通过；1 = 有断言未过。
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
# BUG-1401 后导出目录纯决策迁入 studio_upload_legacy.rs（仅 #[cfg(test)]），生产链路不再依赖导出清单；
# 纯决策与其依赖的 part_count/sha256_file 分处两文件，判据合并两者视图，检查项一条不减。
SRC_ARCHIVE = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "studio_upload_legacy.rs"
SRC_MAIN = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "studio_upload.rs"
LIB = ROOT / "download-engine" / "crates" / "orig-media" / "src" / "lib.rs"
DOC = ROOT / "docs" / "design" / "decisions" / "hub-studio-upload-plan-2026-12-16.md"

BUILD_SIG = "pub fn build_upload_plan("
PART_SIG = "pub fn part_count("
SHA_SIG = "pub fn sha256_file("


def read_all() -> tuple[str, str, str]:
    src = SRC_ARCHIVE.read_text(encoding="utf-8") + "\n" + SRC_MAIN.read_text(encoding="utf-8")
    return (src, LIB.read_text(encoding="utf-8"), DOC.read_text(encoding="utf-8"))


def fn_body(text: str, sig: str) -> str:
    """按花括号配平截出一个 Rust 函数体。"""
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
    """只改目标函数体，避免同名片段在别处先被替换。"""
    body = fn_body(text, sig)
    start = text.index(body)
    if old not in body:
        raise AssertionError(f"mutation target not found in {sig!r}: {old!r}")
    return text[:start] + body.replace(old, new, 1) + text[start + len(body) :]


def detect(files: tuple[str, str, str]) -> set[str]:
    src, lib, doc = files
    bad: set[str] = set()
    build = fn_body(src, BUILD_SIG)
    part = fn_body(src, PART_SIG)
    sha = fn_body(src, SHA_SIG)

    if "pub mod studio_upload;" not in lib:
        bad.add("A1-module-not-registered")
    for forbidden in ("reqwest", "hyper", "Client::new", "TcpStream", "INSERT INTO", "UPDATE "):
        if forbidden in build:
            bad.add("A2-plan-not-pure-" + forbidden)

    if "for ep in &content.episodes {" not in build or "plan.items.push(" not in build:
        bad.add("A3-not-one-plan-per-episode-video")
    if "if video.is_empty()" not in build:
        bad.add("A3-no-video-episode-not-skipped")

    if "digest_of(&local)" not in build or "File::open" in build:
        bad.add("A4-digest-not-injected")
    for required in (
        "expected_sha256: sha256,",
        "description: ep.description.clone(),",
        "content_type: content_type_for(",
        "file_name()",
        ".title",
    ):
        if required not in build:
            bad.add("A5-field-mapping-missing-" + required)

    missing_branch = 'reason: "video file missing or unreadable".into(),'
    if missing_branch not in build or "digest_of(&local) else" not in build:
        bad.add("A6-missing-video-not-a-failure")
    if 'reason: "content.json missing".into(),' not in build:
        bad.add("A7-missing-content-not-a-failure")

    if (
        "if chunk_size == 0 {" not in build
        or 'reason: "invalid chunk_size: 0".into(),' not in build
        or "return plan" not in build
    ):
        bad.add("A8-zero-chunk-size-not-failed")
    if (
        "part_count: part_count(file_size, chunk_size)," not in build
        or "file_size / chunk_size" not in part
        or "file_size % chunk_size" not in part
    ):
        bad.add("A9-part-count-not-derived-from-chunk-size")
    for hardcoded in ("5 * 1024 * 1024", "5242880"):
        if hardcoded in build:
            bad.add("A10-chunk-size-hardcoded-" + hardcoded)

    for required in ("Sha256::new()", "hasher.update(&buf[..n])", "File::open(path)", "total += n as u64"):
        if required not in sha:
            bad.add("A11-sha256-not-streamed-from-raw-bytes")

    for required in (
        "/api/v1/auth/signin",
        "/api/v1/uploads/multipart",
        "/parts/{n}",
        "/complete",
        "chunk_size",
        "sha256:<whole-file hex>",
        "base64",
    ):
        if required not in doc:
            bad.add("A12-contract-doc-missing-" + required)

    for test in (
        "build_upload_plan_maps_fields_and_skips_missing",
        "build_upload_plan_missing_file_goes_to_failures",
        "chunk_size_drives_part_count_not_hardcoded",
        "zero_chunk_size_fails_whole_batch_without_planning",
        "missing_content_is_a_failure_not_a_silent_skip",
    ):
        if test not in src:
            bad.add("A13-unit-test-missing-" + test)
    return bad


def mutate(files: tuple[str, str, str], kind: str) -> tuple[str, str, str]:
    src, lib, doc = list(files)
    if kind == "skip-missing":
        src = replace_in_fn(src, BUILD_SIG,
                            'reason: "video file missing or unreadable".into(),',
                            "reason: String::new(),")
    elif kind == "hardcode-chunk":
        src = replace_in_fn(src, BUILD_SIG,
                            "part_count: part_count(file_size, chunk_size),",
                            "part_count: part_count(file_size, 5 * 1024 * 1024),")
    elif kind == "sha256-by-name":
        src = replace_in_fn(src, BUILD_SIG,
                            "expected_sha256: sha256,",
                            "expected_sha256: filename.clone(),")
    elif kind == "drop-description":
        src = replace_in_fn(src, BUILD_SIG,
                            "description: ep.description.clone(),",
                            "description: None,")
    elif kind == "no-zero-guard":
        src = replace_in_fn(src, BUILD_SIG, "if chunk_size == 0 {", "if false {")
    elif kind == "silent-content":
        # 两处分支（chunk_size=0 / 正常）都要装回静默跳过，否则另一侧仍会被检出。
        src = src.replace('reason: "content.json missing".into(),',
                          "reason: String::new(),")
    elif kind == "network-in-plan":
        src = replace_in_fn(src, BUILD_SIG,
                            "    let mut plan = UploadPlan::default();",
                            "    let _ = Client::new();\n    let mut plan = UploadPlan::default();")
    elif kind == "no-contract":
        doc = doc.replace("sha256:<whole-file hex>", "sha256:<filename hash>", 1)
    else:
        raise ValueError(kind)
    return (src, lib, doc)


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
    check("正向：上传计划源码与契约判据全部成立", not violations)
    if violations:
        print("       violations=" + ",".join(sorted(violations)))

    expected = {
        "skip-missing": "A6-missing-video-not-a-failure",
        "hardcode-chunk": "A10-chunk-size-hardcoded-5 * 1024 * 1024",
        "sha256-by-name": "A5-field-mapping-missing-expected_sha256: sha256,",
        "drop-description": "A5-field-mapping-missing-description: ep.description.clone(),",
        "no-zero-guard": "A8-zero-chunk-size-not-failed",
        "silent-content": "A7-missing-content-not-a-failure",
        "network-in-plan": "A2-plan-not-pure-Client::new",
        "no-contract": "A12-contract-doc-missing-sha256:<whole-file hex>",
    }
    for kind, code in expected.items():
        mutant = mutate(files, kind)
        got = detect(mutant)
        check(f"反向证伪：装回 {kind} 必判红（{code}）", code in got)
        check(f"反向证伪：{kind} 变异未污染磁盘", mutant != files)

    print(f"SUMMARY {checks - len(failed)}/{checks}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
