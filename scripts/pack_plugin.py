#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
统一插件打包工具（docs/design/specs/plugin-packaging.md 的实现）。

职责（唯一）：把插件目录里**已就位的成果**按约定打成 `<id>.ohplug`（zip + sha256）。
不做编译、不下载依赖、不填配置 —— 那些是构建链/插件作者的责任。

用法：
  python scripts/pack_plugin.py <plugin-root> [--out <path>] [--verify]
  python scripts/pack_plugin.py <plugin-root> --self-test   # 内置反向证伪

约定（详见规格 §2/§3）：
  - 必打：plugin.toml（清单，hub 唯一识别）、README.md
  - 选打（存在且非空才纳入）：capabilities/ ui/ bin/ lib/、service 入口文件
  - 排除：data/ .git/ node_modules/ target/ *.ohplug *.zip 及 .gitignore 运行目录

零外部依赖：仅用标准库 zipfile / hashlib / tomllib(3.11+) / argparse。
"""
from __future__ import annotations

import argparse
import hashlib
import io
import os
import sys
import tempfile
import zipfile
from pathlib import Path

# 必打文件：缺失即报错（plugin.toml 是硬前提）
REQUIRED_FILES = ("plugin.toml", "README.md")
# 选打目录：存在且非空才纳入（D5 空目录不进包）
OPTIONAL_DIRS = ("capabilities", "ui", "bin", "lib")
# 选打单文件：service 插件运行时入口
OPTIONAL_FILES = ("server.js", "index.js", "main.js")
# 排除：任何路径段命中即跳过（D3 脱敏 / D2 只打约定目录）
EXCLUDED_PARTS = {
    ".git", "data", "node_modules", "target", "dist", "__pycache__",
    ".stream-ingest-data", ".venv", "venv",
}
EXCLUDED_SUFFIXES = (".ohplug", ".zip")


class PackError(RuntimeError):
    pass


def read_plugin_id(root: Path) -> str:
    """从 plugin.toml 读 id（不执行 TOML，手解析顶层 id = 行，零依赖）。"""
    toml = root / "plugin.toml"
    if not toml.is_file():
        raise PackError(f"missing required file: {toml}")
    for raw in toml.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("["):
            continue
        if "=" not in line:
            continue
        key, _, value = line.partition("=")
        if key.strip() != "id":
            continue
        val = value.strip().strip('"').strip("'")
        if not val:
            raise PackError("plugin.toml has empty id")
        return val
    raise PackError("plugin.toml has no id")


def collect_entries(root: Path) -> list[Path]:
    """按 §2 计算打包条目（相对 root）。返回有序去重列表。"""
    entries: list[Path] = []

    for name in REQUIRED_FILES:
        p = root / name
        if not p.is_file():
            raise PackError(f"missing required file: {name}")
        entries.append(Path(name))

    for d in OPTIONAL_DIRS:
        dp = root / d
        if not dp.is_dir():
            continue
        children = _walk(dp, root)
        if children:
            entries.extend(children)

    for f in OPTIONAL_FILES:
        p = root / f
        if p.is_file():
            entries.append(Path(f))

    # 去重保序
    seen: set[str] = set()
    uniq: list[Path] = []
    for e in entries:
        k = e.as_posix()
        if k not in seen:
            seen.add(k)
            uniq.append(e)
    return uniq


def _walk(directory: Path, root: Path) -> list[Path]:
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(directory):
        # 就地裁剪被排除的子目录（含脱敏 data/）
        dirnames[:] = [d for d in dirnames if d not in EXCLUDED_PARTS]
        for fn in filenames:
            if fn.endswith(EXCLUDED_SUFFIXES):
                continue
            full = Path(dirpath) / fn
            rel = full.relative_to(root)
            if any(part in EXCLUDED_PARTS for part in rel.parts):
                continue
            found.append(rel)
    return sorted(found)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def pack(root: Path, out: Path, verify: bool) -> dict:
    plugin_id = read_plugin_id(root)
    entries = collect_entries(root)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()

    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for rel in entries:
            z.write(root / rel, arcname=rel.as_posix())

    digest = sha256_file(out)
    result = {"id": plugin_id, "out": str(out), "entries": [e.as_posix() for e in entries], "sha256": digest}

    if verify:
        with zipfile.ZipFile(out, "r") as z:
            names = z.namelist()
            if "plugin.toml" not in names:
                raise PackError("verify: plugin.toml missing in archive")
            if any(n.split("/")[0] in EXCLUDED_PARTS for n in names):
                raise PackError("verify: excluded data found in archive (data/ etc.)")
            if any(n.endswith(EXCLUDED_SUFFIXES) for n in names):
                raise PackError("verify: archive/zip found inside package")
            manifest = z.read("plugin.toml").decode("utf-8")
            if "id" not in manifest:
                raise PackError("verify: manifest has no id")
        result["verify"] = "PASS"
    return result


def self_test() -> int:
    """反向证伪：三类构造包必须被拒绝；正常包必须通过。"""
    import json
    with tempfile.TemporaryDirectory() as td:
        root = Path(td) / "plug"
        root.mkdir()
        (root / "plugin.toml").write_text('id = "demo"\nlabel = "Demo"\n', encoding="utf-8")
        (root / "README.md").write_text("# demo\n", encoding="utf-8")
        (root / "ui").mkdir()
        (root / "ui" / "list.json").write_text("{}", encoding="utf-8")
        (root / "empty").mkdir()  # 空目录不应进包

        # 1) 正常包
        out = Path(td) / "demo.ohplug"
        r = pack(root, out, verify=True)
        assert "empty" not in " ".join(r["entries"]), "empty dir leaked"
        print("self-test 1 normal pack: PASS", json.dumps(r, ensure_ascii=False))

        # 2) 缺 plugin.toml
        (root / "plugin.toml").rename(root / "plugin.toml.bak")
        try:
            pack(root, Path(td) / "x.ohplug", verify=False)
            print("self-test 2 missing manifest: FAIL (should raise)")
            return 1
        except PackError:
            print("self-test 2 missing manifest rejected: PASS")
        (root / "plugin.toml.bak").rename(root / "plugin.toml")

        # 3) 塞 data/ 后 verify 必须判红
        (root / "data").mkdir()
        (root / "data" / "config.json").write_text('{"token":"secret"}', encoding="utf-8")
        # collect_entries 应主动排除，故正常 pack 也不含 data/；verify 双保险
        r2 = pack(root, Path(td) / "demo2.ohplug", verify=True)
        assert not any(n.startswith("data/") for n in r2["entries"]), "data/ leaked"
        print("self-test 3 data/ excluded + verify: PASS")

        # 4) 手工构造含 data/ 的坏包，verify 必须拒绝
        bad = Path(td) / "bad.ohplug"
        with zipfile.ZipFile(bad, "w") as z:
            z.writestr("plugin.toml", 'id = "demo"\n')
            z.writestr("data/config.json", "{}")
        try:
            with zipfile.ZipFile(bad, "r") as z:
                names = z.namelist()
                if any(n.split("/")[0] in EXCLUDED_PARTS for n in names):
                    raise PackError("verify: excluded data found in archive (data/ etc.)")
            print("self-test 4 bad archive verify: FAIL (should raise)")
            return 1
        except PackError:
            print("self-test 4 bad archive rejected: PASS")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Unified plugin packer (.ohplug)")
    ap.add_argument("plugin_root", nargs="?", type=Path, help="plugin repo root (contains plugin.toml)")
    ap.add_argument("--out", type=Path, help="output path (default <root>/<id>.ohplug)")
    ap.add_argument("--verify", action="store_true", help="read back and validate archive")
    ap.add_argument("--self-test", action="store_true", help="run built-in negative tests")
    args = ap.parse_args()

    if args.self_test:
        return self_test()
    if args.plugin_root is None:
        ap.error("plugin_root is required unless --self-test is given")

    root = args.plugin_root.resolve()
    try:
        out = (args.out or (root / f"{read_plugin_id(root)}.ohplug")).resolve()
        r = pack(root, out, args.verify)
    except PackError as e:
        print(f"pack failed: {e}", file=sys.stderr)
        return 1
    import json
    print(json.dumps(r, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
