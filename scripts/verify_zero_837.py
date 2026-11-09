#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# BUG-837 验收：真实代码事实断言（符号被 revert 即失败，非恒绿）。
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(p):
    return io.open(os.path.join(ROOT, p), encoding="utf-8", errors="replace").read()


def main():
    checks = []
    media = read("download-engine/crates/orig-media/src/media.rs")
    # ① 持久状态列：迁移 + setter/getter
    checks.append(("media_item 迁移补 cache_status 列（pragma 探查 + ALTER）",
                   "pragma_table_info('media_item') WHERE name = 'cache_status'" in media))
    checks.append(("cache_status 迁移含 BUG-837 归因", "BUG-837：播放完成的状态写入落点" in media))
    checks.append(("set_item_cache_status 已定义", "pub async fn set_item_cache_status" in media))
    checks.append(("get_item_cache_status 已定义", "pub async fn get_item_cache_status" in media))
    # ② 字节落盘与状态同事务联动（结构性消灭「放完了还显示未缓存」）
    checks.append(("file_path 写入与 cache_status 联动（cached / NULL）",
                   "cache_status = CASE WHEN ?1 IS NULL THEN NULL ELSE 'cached' END" in media))
    # ③ 播放完成打点端点（一动词一端点，非法值 422）
    routes = read("download-engine/crates/orig-media/src/routes.rs")
    checks.append(("set_item_cache_status_route 端点已定义", "pub async fn set_item_cache_status_route" in routes))
    checks.append(("非法状态值 422", "cache status must be 'played' or 'cached'" in routes))
    daemon = read("download-engine/crates/orig-daemon/src/routes.rs")
    checks.append(("路由注册 /api/media/items/:id/cache-status", "/api/media/items/:id/cache-status" in daemon))
    # ④ 前端播放完成打点（fire-and-forget）
    api = read("tauri-shell/src/api/media.ts")
    checks.append(("markMediaCacheStatus 已定义", "export async function markMediaCacheStatus" in api))
    player = read("tauri-shell/src/components/media/VideoPlayer.tsx")
    checks.append(("VideoPlayer onVideoEnded 打点", "void markMediaCacheStatus(itemId)" in player))
    viewer = read("tauri-shell/src/components/MediaViewer.tsx")
    checks.append(("MediaViewer 传入 itemId", "itemId={cur.mediaItemId}" in viewer))
    types = read("tauri-shell/src/types.ts")
    checks.append(("ViewerItem 显式 mediaItemId 字段", "mediaItemId?: number | null" in types))

    bad = [n for n, ok in checks if not ok]
    for n, ok in checks:
        print(("PASS - " if ok else "FAIL - ") + n)
    if bad:
        print("RESULT: FAIL")
        return 1
    print("PASS BUG-837: cache_status 持久列 + 字节落盘联动 + 播放完成打点全链就位")
    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
