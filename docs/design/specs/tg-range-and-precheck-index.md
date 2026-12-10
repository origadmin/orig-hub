---
status: decided
author: AI（BUG-1319 落地）
date: 2026-12-09
topic: tg
module: engine
decided-by: 用户（BUG-1319 处置口径）
decided-at: 2026-12-09
landed-in: download-engine/crates/orig-tg；download-engine/crates/orig-media
superseded-by: —
---

# 规格：TG 区间读满与入库前索引取帧

> 关联：`docs/design/decisions/tg-pre-download-media-inspection-2026-12-08.md`（M2 三层预检）、
> `docs/design/specs/feature-tg-precheck.md`（入口与状态机）、BUG-1310 / BUG-1316 / BUG-1319。

## 1. 问题

M2 假设「有界 Range 抽样 + ffprobe/ffmpeg」就能在入库前给出格式与画面。实测不成立：

| 观测（264MB / 258s / h264） | 数值 |
|---|---|
| 请求尾部 `bytes=-1048576` | 只回 701665 字节 |
| 缺失量 | 346911 字节 = `skip_lead` |
| 请求尾部 `bytes=-262144` | 回 0 字节 |
| 预检结果 | `status=unknown`、`format=null`、5 帧全 unknown |

根因两条：

1. **区间读短**：`parallel_range_stream` 的 worker 总量按 `take` 分配，合并端又丢掉
   `skip_lead` 个字节（起始偏移非 chunk 对齐时必然发生），输出恒为 `take - skip_lead`。
   尾部读不满 → `moov` 永远读不到；seek 也会短读。
2. **裸字节解不了帧**：MP4 的样本偏移全在 `moov.stbl` 里。moov 在文件尾时，头部窗口只有
   `ftyp + mdat`，ffprobe 报 `format=null`；中段切片没有容器头，ffmpeg 报 `moov atom not found`。

## 2. 判据（不随代码动）

- **R1** 任意区间请求必须返回**恰好**请求的字节数（`Content-Length` 与 body 长度一致）。
  非 chunk 对齐的起点（含 `Tail`）同样成立。
- **R2** 入库前预检在「moov 在文件尾」的常规 TG 上传上，必须给出真实
  `codec / width / height / bitrate / durationSecs`。
- **R3** 五帧抽样必须产出 5 张可目检的 JPEG，时间点取自视频轨索引，
  不是「文件字节百分比」。
- **R4** 取不到就是 `unknown` + 具体原因，禁止把「解不出」写成「无水印」。
- **R5** 失败结果不得进入进程内缓存（否则重试永远同一条 unknown）。

## 3. 实现约束

- **区间**：worker 总量 = `take + skip_lead`；`seg` 与每段 `cap` 都按该总量分配；
  合并端仍先丢 `skip_lead` 再按 `take` 截断。禁止再按裸 `take` 分配。
- **索引**：`orig_media::mp4index` 只解析视频轨 `stts/stsc/stsz/stco|co64/stss`，
  得到每个样本的 `(offset, size, time_ms, keyframe)`；解析失败返回 `None`，不猜。
- **定位 moov**：先按盒子顺序走头部；失配则从尾部窗口**倒序**找 `moov` 签名，
  且必须满足 `off + size <= total` 与内容含 `mvhd`；否则拒收。
- **取帧**：只取关键帧（单帧解码不依赖前序帧）。稀疏文件按真实文件长度 `set_len`，
  写入「头部 + moov + 该关键帧」三段，其余为空洞；`ffmpeg -ss <关键帧时刻> -i <稀疏文件>`。
- **解码判据**：稀疏文件里关键帧之后是空洞，ffmpeg 必然非 0 退出；
  判据是 `stdout` 是否产出 JPEG，不是退出码。
- **缓存**：只有 `status == ok` 的结果可缓存。

## 4. 验收

`node tauri-shell/verify/verify_bug1319_range_and_index.cjs --teeth --live`

- 静态 7 条 + 反向 6 组（改回旧写法必须 FAIL）；
- 真栈：尾部 256KB 与头部 1MB 读满、预检给出真实格式、5 帧全为真 JPEG。

## 5. 未覆盖

- Matroska / WebM：无 `moov`，当前如实返回 `unknown`，不伪造。
- 非关键帧精确到帧：需要重建样本表，当前不做；抽帧定位精度 = 关键帧间隔（本样本 5s）。
