#!/usr/bin/env python3
"""BUG-1385 host capability baseline: declarative plugins must express TG workbench flows.

本判据冻结宿主侧通用能力，不检查任何具体插件 id：
  H1 服务端模板白名单包含 tree-stream / account；
  H2 前端 PluginTemplate 类型包含对应 layout 与 selection/filters/account 声明；
  H3 TemplateRenderer 真正实现 tree-stream / account 布局，不是只放宽类型；
  H4 selection 绑定能进入 $selected.ids / $selected.groupIds 并落到真实勾选控件；
  H5 filters 声明参与数据源路径替换（源站筛选，而非仅本地搜索）；
  H6 通用插件配置读写端点与插件目录环境注入存在（config.schema 的落点）；
  H7 通用插件代理按请求方法透传，宿主无 tg-ref 逐插件分支；
  H8 以上能力都有反向证伪：去掉任一项即判红。

用法：
  python scripts/verify_bug1385_host_plugin_capabilities.py
  python scripts/verify_bug1385_host_plugin_capabilities.py --self-test
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel: str) -> str:
    try:
        return (ROOT / rel).read_text(encoding="utf-8")
    except OSError:
        return ""


def block(s: str, start: str, end: str) -> str:
    a = s.find(start)
    if a < 0:
        return ""
    b = s.find(end, a)
    return s[a:b if b > a else len(s)]


def live() -> dict[str, str]:
    return {
        "plugins_rs": read("download-engine/crates/orig-daemon/src/plugins.rs"),
        "routes_rs": read("download-engine/crates/orig-daemon/src/routes.rs"),
        "state_rs": read("download-engine/crates/orig-daemon/src/state.rs"),
        "daemon_ts": read("tauri-shell/src/api/daemon.ts"),
        "renderer": read("tauri-shell/src/shell/TemplateRenderer.tsx"),
        "plugin_page": read("tauri-shell/src/shell/PluginPage.tsx"),
    }


def h1(s: dict[str, str]) -> bool:
    b = block(s["plugins_rs"], "pub const UI_LAYOUTS", "];")
    return '"tree-stream"' in b and '"account"' in b


def h2(s: dict[str, str]) -> bool:
    b = block(s["daemon_ts"], "export interface PluginTemplate {", "[k: string]: unknown")
    layout = re.search(r"layout:\s*([^\n]+)", b)
    if not layout:
        return False
    types = layout.group(1)
    return (
        "'tree-stream'" in types
        and "'account'" in types
        and "selection?:" in b
        and "filters?:" in b
        and "account?:" in b
    )


def h3(s: dict[str, str]) -> bool:
    r = s["renderer"]
    dispatch = (
        "template.layout === 'tree-stream'" in r
        and "template.layout === 'account'" in r
        and "function TreeStreamLayout" in r
        and "function AccountLayout" in r
    )
    allowed = block(r, "function isLayout", "\n}")
    return dispatch and "'tree-stream'" in allowed and "'account'" in allowed


def h4(s: dict[str, str]) -> bool:
    r = s["renderer"]
    return (
        "$selected.ids" in r
        and "$selected.groupIds" in r
        and "plugin-selection-checkbox" in r
        and "selectedRows" in r
    )


def h5(s: dict[str, str]) -> bool:
    r = s["renderer"]
    return (
        "template.filters" in r
        and "plugin-filter-" in r
        and "applyFilterPath" in r
        and "filterValues" in r
    )


def h6(s: dict[str, str]) -> bool:
    return (
        '.route("/api/plugins/:id/config"' in s["routes_rs"]
        and "ORIG_PLUGIN_DIR" in s["state_rs"]
    )


def h7(s: dict[str, str]) -> bool:
    generic_proxy = "req.method().as_str().as_bytes()" in s["routes_rs"]

    def prod(src: str) -> str:
        # Rust 单测模块里的示例插件 id 不是生产分支；只检查 #[cfg(test)] 之前的代码。
        i = src.find("#[cfg(test)]")
        return src if i < 0 else src[:i]

    host_sources = "\n".join(
        [prod(s["plugins_rs"]), prod(s["routes_rs"]), prod(s["state_rs"]), s["daemon_ts"], s["renderer"], s["plugin_page"]]
    )
    no_plugin_branch = "tg-ref" not in host_sources
    return generic_proxy and no_plugin_branch


RULES = [
    ("H1 服务端 UI 白名单包含 tree-stream/account", h1),
    ("H2 前端模板类型包含 layout/selection/filters/account", h2),
    ("H3 TemplateRenderer 真正实现 tree-stream/account", h3),
    ("H4 selection 绑定落到 $selected.* 与勾选控件", h4),
    ("H5 filters 参与数据源路径替换", h5),
    ("H6 通用插件配置端点与目录注入存在", h6),
    ("H7 插件代理通用且宿主无 tg-ref 分支", h7),
]


def fixture() -> dict[str, str]:
    return {
        "plugins_rs": 'pub const UI_LAYOUTS: [&str; 7] = ["table", "detail", "form", "dashboard", "card", "tree-stream", "account"];',
        "routes_rs": '\n'.join((
            '.route("/api/plugins/:id/config", get(get_plugin_config).put(put_plugin_config))',
            'let method = match reqwest::Method::from_bytes(req.method().as_str().as_bytes())',
        )),
        "state_rs": 'cmd.env("ORIG_PLUGIN_DIR", &plugin_dir);',
        "daemon_ts": '\n'.join((
            'export interface PluginTemplate {',
            "  layout: 'table' | 'detail' | 'form' | 'dashboard' | 'card' | 'tree-stream' | 'account'",
            '  selection?: { idKey?: string; groupKey?: string; ids: string; groupIds: string }',
            '  filters?: { key: string; label?: string; placeholder?: string }[]',
            '  account?: { session?: { path: string }; start?: { path: string }; code?: { path: string } }',
            '  [k: string]: unknown',
        )),
        "renderer": '\n'.join((
            "template.layout === 'tree-stream'",
            "template.layout === 'account'",
            'function TreeStreamLayout() {}',
            'function AccountLayout() {}',
            'function isLayout(v: string) {',
            "  return v === 'tree-stream' || v === 'account'",
            '}',
            'const selectedRows = new Map<string, Record<string, unknown>>()',
            "'ids': '$selected.ids'",
            "'groupIds': '$selected.groupIds'",
            'data-testid="plugin-selection-checkbox"',
            'template.filters?.map((f) => (',
            'data-testid={`plugin-filter-${f.key}`}',
            'const filteredPath = applyFilterPath(dataPath, filterValues)',
            'const [filterValues, setFilterValues] = useState<Record<string, string>>({})',
        )),
        "plugin_page": 'export function PluginPage() {}',
    }


def mutations() -> dict[str, tuple[str, object]]:
    return {
        RULES[0][0]: ("plugins_rs", lambda x: x.replace('"tree-stream", ', '')),
        RULES[1][0]: ("daemon_ts", lambda x: x.replace("'account'", "'detail'")),
        RULES[2][0]: ("renderer", lambda x: x.replace("function AccountLayout() {}", "")),
        RULES[3][0]: ("renderer", lambda x: x.replace("$selected.groupIds", "$row.groupId")),
        RULES[4][0]: ("renderer", lambda x: x.replace("applyFilterPath", "ignoreFilters")),
        RULES[5][0]: ("routes_rs", lambda x: x.replace('/api/plugins/:id/config', '/api/plugins/:id/nope')),
        RULES[6][0]: ("renderer", lambda x: x + "\nconst specialCase = pluginId === 'tg-ref'"),
    }


def self_test() -> int:
    base = fixture()
    passed = 0
    for name, fn in RULES:
        field, mutate = mutations()[name]
        before = fn(base)
        after = fn({**base, field: mutate(base[field])})
        good = before and not after
        passed += int(good)
        print(f"{'PASS' if good else 'FAIL'}  self-test {name} 判红")
    print(f"self-test: {passed}/{len(RULES)}")
    return 0 if passed == len(RULES) else 1


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    s = live()
    failed = []
    for name, fn in RULES:
        good = fn(s)
        print(f"{'PASS' if good else 'FAIL'}  {name}")
        if not good:
            failed.append(name)
    print(f"verify_bug1385_host_plugin_capabilities: {'OK' if not failed else 'FAIL'} ({len(RULES) - len(failed)}/{len(RULES)})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
