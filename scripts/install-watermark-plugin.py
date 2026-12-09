#!/usr/bin/env python3
"""随包注册 watermark-detect 插件（BUG-1250 / OR4）。

把插件 exe + plugin.toml 落到 `<data>/plugins/watermark-detect/`，并在注册表
`plugins.toml` 追加一条 enabled=true 的条目。幂等：重复执行更新 manifest 且保持
enabled，不覆盖用户显式 disable 的意图（用 --force 才强制启用）。

注册表真源在 daemon 侧，本脚本只写文件；宿主按 provides 现读，不按插件名分支。
用法：python scripts/install-watermark-plugin.py [--data-dir DIR] [--force]
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

PLUGIN_ID = "watermark-detect"


def default_data_dir() -> Path:
    """与 daemon state.rs::resolve_data_dir 同解析链（BUG-1320）。

    实测 daemon 数据根优先 `%APPDATA%\\com.origadmin.orighub`（Tauri app_data_dir，
    真正含 media_library.db / plugins）。旧版落 `%LOCALAPPDATA%\\OrigHub\\tg` 是
    daemon 读不到的死路径 ⇒ 插件注册了也不生效 ⇒ 水印恒 503。
    """
    env = os.environ.get("ORIG_TG_DATA")
    if env:
        return Path(env)
    appdata = os.environ.get("APPDATA")
    if appdata:
        cand = Path(appdata) / "com.origadmin.orighub"
        if (cand / "tg").is_dir() or (cand / "media").is_dir():
            return cand
        return cand
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return Path(local) / "OrigHub"
    return Path.home() / ".orighub"


def parse_manifest(path: Path) -> dict:
    """最小 TOML 读取：只取顶层 key/value 与 [service] 段，够注册表用。"""
    out: dict = {}
    section = ""
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].strip()
            if section:
                out[section] = {}
            continue
        if "=" not in line:
            continue
        key, val = (p.strip() for p in line.split("=", 1))
        val = val.strip().strip('"')
        target = out.setdefault(section, {}) if section else out
        if val.lower() in ("true", "false"):
            target[key] = val.lower() == "true"
        elif val.startswith("["):
            target[key] = [x.strip().strip('"') for x in val.strip("[]").split(",") if x.strip()]
        elif val.isdigit():
            target[key] = int(val)
        else:
            target[key] = val
    return out


def registry_path(root: Path) -> Path:
    """插件目录真源：daemon 的 `AppState::plugins_root()` = `<data>/plugins`。"""
    return root / "plugins" / PLUGIN_ID


def ensure_registry_entry(data_dir: Path, manifest: dict, force: bool) -> bool:
    """返回是否发生写入。保持现有 enabled 除非 --force。"""
    root = data_dir / "plugins"
    root.mkdir(parents=True, exist_ok=True)
    path = root / "plugins.toml"
    entries = []
    if path.exists():
        text = path.read_text(encoding="utf-8")
        # 只做块级追加/替换，不引入 toml 依赖：注册表是本脚本唯一写点，
        # 格式与 daemon 的 toml::to_string_pretty 兼容（[[plugins]] 块）。
        entries = [b for b in text.split("[[plugins]]") if b.strip()]
    found = None
    for i, block in enumerate(entries):
        if f'id = "{PLUGIN_ID}"' in block:
            found = i
            break
    enabled = True if force else (found is None or "enabled = true" in (entries[found] if found is not None else ""))
    block = (
        f'\nid = "{PLUGIN_ID}"\n'
        f'label = "{manifest.get("label", "水印文字检测")}"\n'
        f'version = "{manifest.get("version", "1.0.0")}"\n'
        f'kind = "{manifest.get("kind", "service")}"\n'
        f'provides = ["watermark-detect"]\n'
        f'entry = "{manifest.get("entry", "orig-watermark-detect.exe")}"\n'
        f'proxy_support = "none"\n'
        f'enabled = {str(enabled).lower()}\n'
        f'installed_at = 0\n'
        f'[plugins.service]\n'
        f'base_url = "{manifest.get("service", {}).get("base_url", "http://127.0.0.1:19832")}"\n'
        f'timeout_ms = {manifest.get("service", {}).get("timeout_ms", 120000)}\n'
    )
    if found is None:
        entries.append(block)
    else:
        entries[found] = block
    new_text = "".join("[[plugins]]" + b for b in entries)
    if path.exists() and path.read_text(encoding="utf-8") == new_text:
        return False
    path.write_text(new_text, encoding="utf-8")
    return True


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data-dir", type=Path, default=default_data_dir())
    ap.add_argument("--force", action="store_true", help="强制 enabled=true（覆盖用户显式停用）")
    ap.add_argument("--exe", type=Path, default=Path("bin/orig-watermark-detect.exe"))
    ap.add_argument("--manifest", type=Path,
                    default=Path("download-engine/crates/orig-watermark-detect/plugin.toml"))
    args = ap.parse_args()

    if not args.manifest.is_file():
        print(f"FAIL manifest missing: {args.manifest}", file=sys.stderr)
        return 2
    manifest = parse_manifest(args.manifest)
    target = registry_path(args.data_dir)
    target.mkdir(parents=True, exist_ok=True)
    shutil.copy2(args.manifest, target / "plugin.toml")
    if args.exe.is_file():
        shutil.copy2(args.exe, target / args.exe.name)
    else:
        print(f"WARN exe not found at {args.exe}; registry entry written but plugin cannot start until built")
    changed = ensure_registry_entry(args.data_dir, manifest, args.force)
    print(f"{'OK' if changed else 'UNCHANGED'} registered {PLUGIN_ID} at {target} "
          f"(enabled={not args.force and 'preserved' or True})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
