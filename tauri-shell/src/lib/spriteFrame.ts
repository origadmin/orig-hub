import type { CSSProperties } from 'react'

/**
 * 雪碧图单格在**弹性显示槽**里的背景映射（BUG-1301 M1，唯一实现）。
 *
 * 旧写法把背景按原生像素定位（`-col*tile_w`），而槽是 `h-24` / `aspect-video w-full`
 * 的弹性尺寸：竖版格子被 `max-h-full` 压矮、逐帧面板的格子只露出左上角，
 * 用户看到的就是「选帧浏览图被不正常截取」。
 *
 * 正解：把整张图按 `cols × cols` 缩放到槽（**两轴分母都是 cols** —— ffmpeg 恒
 * `tile=10x10`，manifest.rows 只是有效帧行数，拿它当分母会再次错位），
 * 再用百分比定位到目标格。槽多大都不会露出相邻帧或切掉自己。
 */
export function spriteTileBackground(
  image: string,
  cols: number,
  index: number,
): CSSProperties {
  const grid = Number.isFinite(cols) && cols >= 1 ? Math.floor(cols) : 1
  const idx = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0
  const col = idx % grid
  const row = Math.floor(idx / grid)
  // 单列/单行时 background-position 百分比没有可移动区间，固定 0%。
  const pct = (v: number, total: number): string =>
    total <= 1 ? '0%' : `${((v / (total - 1)) * 100).toFixed(6)}%`
  return {
    backgroundImage: `url(${image})`,
    backgroundSize: `${grid * 100}% ${grid * 100}%`,
    backgroundPosition: `${pct(col, grid)} ${pct(row, grid)}`,
    backgroundRepeat: 'no-repeat',
  }
}
