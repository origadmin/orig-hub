---
status: decided
topic: media-library
module: engine+shell
date: 2026-12-08
decided-by: 用户（2026-12-08「选帧的浏览图显示有问题,被不正常截取了. 生成图的清晰度也有问题,需要稍微再清晰点,现在打开就是马赛克.」）
decided-at: 2026-12-08
landed-in: BUG-1301；单格背景百分比映射 + 单格长边 384 + JPEG 高质量编码 + SPRITE_REV v4
superseded-by: —
scope: 雪碧图单格在弹性显示槽中的几何映射、生成图分辨率与编码质量，以及旧低清产物如何失效
enforced-by: 改 `sprite_tile_dims` / `SPRITE_REV` / `encode_poster_jpeg` / `SpriteThumb` / `frame-pick-cell` 前先对齐本文 §2–§4
ref: docs/design/specs/feature-preview-frames.md §4.5/§4.6/§4.7（生成、浏览图、单帧读取真源）；git-bug BUG-1301（5100ecd）；BUG-784（方向不拉伸）、BUG-1201 M5（唯一 ffmpeg 真源）
---

# 选帧浏览图裁切与生成图清晰度（2026-12-08）

## 讨论节点台账

| 节点 | 结论 | 落点 | 触发原话 / 时机 |
|---|---|---|---|
| `M5` | 沿袭 BUG-1201 M5 的底层模型：所有生成图只有「浏览」与「换图」两个消费者，核心是生成完成即存储；唯一 ffmpeg 真源是 `ensure_sprite_manifest()`，浏览图从它的雪碧图裁帧落库，禁止第二套 ffmpeg | `docs/design/specs/feature-preview-frames.md` §4.1；本文 §1 / §3 | 2026-11-30 用户裁定「你的逻辑从底层就有问题…核心还是生成完成存储」 |
| `M1` | 「被不正常截取」不是生成缺帧，而是**背景定位与弹性显示槽不同尺度**：两处都按原生像素 `backgroundPosition`，槽却是 `h-24` / `aspect-video w-full`。正解是把整张 10×10 雪碧图按 `cols×cols` 缩放到槽，再用百分比定位到目标格 | 本文 §2；`lib/spriteFrame.ts` / `SpriteThumb` / `frame-pick-cell` | 2026-12-08「选帧的浏览图显示有问题,被不正常截取了」 |
| `M2` | 马赛克的根因是**单格长边仅 160px**，且 mjpeg `-q:v 7` / 默认 JPEG 质量 75 再损细节。用户要「稍微再清晰点」⇒ 长边 160→384、`-q:v 4`、浏览图 JPEG 质量 88；必须有 `SPRITE_REV v3→v4` 让旧低清缓存自动失效，否则「改了没生效」 | 本文 §3；`routes.rs::sprite_tile_dims` / `encode_poster_jpeg` / `SPRITE_REV` | 2026-12-08「生成图的清晰度也有问题,需要稍微再清晰点,现在打开就是马赛克」 |

## §1 边界

仍守 BUG-1201 M5 的「唯一 ffmpeg 真源」：不新增第二套抽帧路径，浏览图依旧从 `ensure_sprite_manifest()` 落盘的雪碧图裁中间帧。本轮只改**格子的显示几何**与**同一真源产物的分辨率/编码质量**，不改产物种类、不改状态端点、不改入库链路。

## §2 单格显示几何（M1）

两个消费点：

- `SeriesDetail.tsx::SpriteThumb`：候选格预览第 `floor(count/2)` 帧，旧内层 span 固定 `width=tile_w/height=tile_h` 且 `max-h-full` ⇒ 竖版 90×160 被压到 96px 高、背景仍按 160px 定位，下半格被切。
- `frame-pick-dialog` 的 `frame-pick-cell`：内层 span `h-full w-full`，但没有 `background-size`，原生 160×90 只露出弹性槽左上角一块。

唯一实现 `lib/spriteFrame.ts::spriteTileBackground(image, cols, index)`：

```
backgroundImage  = url(image)
backgroundSize   = `${cols * 100}% ${cols * 100}%`
backgroundPosition = `${col/(cols-1)*100}% ${row/(cols-1)*100}%`
backgroundRepeat = no-repeat
```

**分母必须是 `cols` 而不是 `manifest.rows`**：ffmpeg 恒 `tile=10x10`，`rows` 只是有效帧行数；用 `rows` 会把纵向格高按有效行数拉伸，逐帧选图再次错位。`cols === 1` 时位置取 `0%`。

## §3 分辨率与编码（M2）

| 项 | 旧 | 新 | 理由 |
|---|---|---|---|
| 单格长边 | 160 | 384 | 2.4× 线性、约 5.8× 像素；Lightbox 放大不再马赛克，10×10 雪碧图仍在可用体积 |
| ffmpeg mjpeg | `-q:v 7` | `-q:v 4` | 同一帧内细节保留更多 |
| 浏览图 JPEG | 编码器默认 75 | 显式 88 | 与唯一出口 `encode_poster_jpeg()` 同口径，`/sprite/frame/N` 也复用 |
| `SPRITE_REV` | `v3` | `v4` | 产物名含 rev；旧 160px 清单/jpg/poster.done 不再命中，显式生成后自然换新 |

`sprite_tile_dims()` 仍是纯函数，横/竖/方形按源比例取偶数；探针缺失仍回退 16:9 常量，由 `decrease + pad` 兜底，绝不拉伸（BUG-784）。

## §4 判据

- Rust 行为单测：`sprite_tile_dims` 新尺寸断言（16:9→384×216、9:16→216×384、方形→384×384）、`encode_poster_jpeg` 显式质量断言、rev 断言。
- 纯函数判据：`spriteTileBackground` 对 10×10 的第 0 / 9 / 37 格给出正确百分比；反向证伪用 `rows` 或原生像素定位必须 FAIL。
- 静态 + 反向证伪：两处消费点必须调用同一 helper，不再各自写像素定位。
- 真栈：显式生成后 `/sprite/meta` 返回新 `tile_w/tile_h`；真 DOM 读 `computedStyle.backgroundSize/backgroundPosition`，断言格子不露出相邻帧。
