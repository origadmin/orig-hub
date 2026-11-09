#!/usr/bin/env python3
# BUG-554 归零验收（grep 代码事实断言，非恒绿）：
# 一组入库视频的集序颠倒 —— 修复=缓存 worker 严格按 message_ids 正序消费组内消息，
# 不 reverse / 倒序（`preserve_group_order` 不变量），并在 grammers 相册组摄入处标注。
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GRAMMERS = os.path.join(ROOT, "download-engine", "crates", "orig-tg", "src", "grammers.rs")
ROUTES = os.path.join(ROOT, "download-engine", "crates", "orig-media", "src", "routes.rs")


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def main():
    g = read(GRAMMERS)
    r = read(ROUTES)
    checks = []
    # 必须含 BUG-554 标识
    checks.append(("BUG-554 标识出现在 grammers.rs", "BUG-554" in g))
    checks.append(("BUG-554 标识出现在 routes.rs (worker)", "BUG-554" in r))
    # 具体排序修复符号
    checks.append(("preserve_group_order 符号出现在 routes.rs", "preserve_group_order" in r))
    # 修复后的正向迭代（组内相对顺序 = message_ids 顺序，不得 reverse）
    checks.append(
        ("worker 主循环按 task.message_ids 正序消费",
         "for msg_id in task.message_ids.iter().copied()" in r)
    )
    # 反向证伪：不得对组内 message_ids 做倒序
    checks.append(
        ("未发现对 task.message_ids 的倒序 (.rev())",
         "task.message_ids.iter().copied().rev()" not in r
         and "task.message_ids.rev()" not in r)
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
