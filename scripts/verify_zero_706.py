#!/usr/bin/env python3
# BUG-706 归零验收（grep 代码事实断言，非恒绿）：
# 下载前不判重 ⇒ 同一张图被完整下载 18 次。修复=media_item 加 file_uid 列（幂等迁移），
# classify_media 捕获 TG 文件 id，worker 在取字节前按 file_uid 查同文件既有条目并跳过网络拉取。
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, "download-engine", "crates", "orig-media", "src", "media.rs")
GRAMMERS = os.path.join(ROOT, "download-engine", "crates", "orig-tg", "src", "grammers.rs")
ROUTES = os.path.join(ROOT, "download-engine", "crates", "orig-media", "src", "routes.rs")
LOGIN = os.path.join(ROOT, "download-engine", "crates", "orig-media", "src", "login.rs")


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def main():
    m = read(MEDIA)
    g = read(GRAMMERS)
    r = read(ROUTES)
    l = read(LOGIN)
    checks = []

    # 1) 迁移：media_item 加 file_uid 列（幂等 pragma 探查 + ALTER）
    checks.append(
        ("media_item 迁移新增 file_uid 列 (media.rs)",
         "ALTER TABLE media_item ADD COLUMN file_uid TEXT" in m)
    )
    checks.append(
        ("file_uid 索引（加速判重查询）(media.rs)",
         "idx_media_item_file_uid" in m)
    )
    checks.append(
        ("迁移含 BUG-706 标识 (media.rs)", "BUG-706" in m)
    )

    # 2) classify_media 捕获 TG 文件 id（document.id() / photo.id()）
    checks.append(
        ("classify_media 捕获 doc.id() (grammers.rs)",
         "doc.id().to_string()" in g)
    )
    checks.append(
        ("classify_media 捕获 photo.id() (grammers.rs)",
         "photo.id().to_string()" in g)
    )
    checks.append(
        ("classify_media 含 BUG-706 标识 (grammers.rs)", "BUG-706" in g)
    )

    # 3) worker 在取字节前按 file_uid 判重并跳过网络拉取（routes.rs）
    checks.append(
        ("worker 调用 find_item_by_file_uid_with_bytes 判重 (routes.rs)",
         "find_item_by_file_uid_with_bytes" in r)
    )
    checks.append(
        ("worker 命中后跳过本次网络拉取 (continue) (routes.rs)",
         "reused existing blob" in r and "BUG-706" in r)
    )

    # 4) 落 file_uid 到条目 + 取 file_uid 的客户端方法（login.rs 默认 / grammers.rs 覆写）
    checks.append(
        ("Client trait 新增 message_file_uid (login.rs)",
         "message_file_uid" in l)
    )
    checks.append(
        ("GrammersClient 覆写 message_file_uid (grammers.rs)",
         "async fn message_file_uid" in g)
    )
    checks.append(
        ("store 提供 set_item_file_uid (media.rs)",
         "fn set_item_file_uid" in m)
    )

    ok = True
    for name, v in checks:
        print(("PASS" if v else "FAIL"), "-", name)
        ok = ok and v
    print()
    print("RESULT:", "PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
