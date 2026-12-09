---
status: decided
topic: media-library
module: engine
date: 2026-12-09
decided-by: 用户裁定（2026-12-09「这个格式我记得可以播放的啊」后同意先加诊断日志钉死根因）
decided-at: 2026-12-09
landed-in: 2026-12-09（BUG-1328 诊断日志；对外契约不变）
superseded-by: —
scope: format probe 失败的可诊断性；只加证据，不改变 `available:false` 对外契约
enforced-by: 判据先行；失败路径必须能回答「哪个 ffprobe、哪个来源、什么退出状态、多少 stdout、什么 stderr」
ref: BUG-1078；BUG-1250 后续用户反馈；`download-engine/crates/orig-media/src/routes.rs`
---

# Format Probe 失败诊断（设计书）

## 讨论节点台账

| 代号 | 结论 | 落点 | 触发原话或时机 |
|---|---|---|---|
| FP1 | HEVC 可直投，不是「浏览器解不了」；当前故障是 `GET /api/media/items/:id/format` 返回 `probe failed` 后前端空源等待 | BUG-1078 真栈 12/12 + 2026-12-09 用户纠正 | 用户「这个格式我记得可以播放的啊」 |
| FP2 | 先加诊断证据再修，不靠猜：失败日志必须含实际 ffprobe 路径、ToolSource、status、stdout 字节数、stderr 前缀 | 本文件 §1 | 用户同意三点方案① |
| FP3 | 本步只提高可诊断性；`available:false / reason:"probe failed"` 契约与前端缓存语义不在本步改 | 本文件 §4 | 防止「诊断即修复」偷换定义 |

## 1. 问题与边界

- 已知事实：item 4305 的 `/format` 稳定 0.09s 返回 `probe failed`；同一文件裸跑 ffprobe 0.17s 成功，输出 hvc1 + AAC。
- 已排除：文件损坏、ffprobe 版本、JSON 解析（裸跑成功）、HTTP 超时（0.09s 远小于 10s）。
- 未钉死：daemon 进程里实际命中的 ffprobe 路径/来源、进程环境差异、stdout/stderr 原样。
- 本步只做**可观测性**：把失败路径上的每个 `?` 静默掉落点改成带上下文的 warn，并把解析来源从 `resolve_ffprobe_path` 拆出带来源版本。

## 2. 日志契约

失败时至少输出一条 warn，字段固定为：

```text
target = orig_media::format
event  = format probe failed
itemId = <请求 id>
file   = <解析后的绝对路径>
ffprobe = <实际命中的 ffprobe 路径>
source = manual | managed | system
status = <exit code 或 None>
stdout_bytes = <usize>
stderr = <前 300 字符，超长截断>
```

`ffprobe_format` 内部另补三类原本静默的失败分支：
1. `ffprobe timeout`：10s 超时，记录 file / ffprobe；
2. `ffprobe spawn failed`：进程启动错误，记录 error；
3. `ffprobe json parse failed`：stdout 非空但不是合法 JSON，记录 file / stdout 字节数 / 解析错误。

## 3. 防止决策

1. 日志不含文件全文、不含 token；只记路径与有界前缀。
2. 既有 `resolve_ffprobe_path()` 返回 `Option<PathBuf>` 的契约保留，避免波及 7 处调用点；新增带来源版本只给 format 端点用。
3. `available:false` 仍是 200 + 明确 reason，不因为加了日志就假装成功。
4. 判据必须做反向证伪：删任一日志字段 / 把带来源解析改回丢来源版本，必须 FAIL + exit 1。

## 4. 完成定义

- L2 静态：新带来源解析函数、format 端点失败日志、三类内部失败分支、对外契约未改。
- L3 反向：八组变异各自必红。
- L4 真栈：隔离 daemon 用 item 4305 同路径复现，日志给出实际 ffprobe 路径与来源，据此写根因结论。
