import { useEffect, useState } from 'react'
import { getItemMarks, listMarks } from '../../api/media'

/**
 * BUG-1279 / WM14：条目已挂自定义标记的**名称**，供「原厂·优质」徽标原位 1:1 替换。
 *
 * 数据来源仍只有 `listMarks()` + `getItemMarks(itemId)`（独立 `media_mark` 体系），
 * 不碰 `media_tag`。模块级 cache + listeners 让主源行、备用源行、功能标记浮层
 * 共享一次读回；任一写入成功后 `notifyItemMarksChanged()` 广播，所有挂载点同步刷新。
 */
export interface ItemMarkLabel {
  id: number
  name: string
}

const cache = new Map<number, ItemMarkLabel[]>()
const listeners = new Set<() => void>()

export function notifyItemMarksChanged(): void {
  listeners.forEach((fn) => fn())
}

export function useItemMarkLabels(itemId?: number | null, enabled = true): ItemMarkLabel[] {
  const [labels, setLabels] = useState<ItemMarkLabel[]>(() =>
    itemId == null ? [] : cache.get(itemId) ?? [],
  )

  useEffect(() => {
    if (!enabled || itemId == null) {
      setLabels([])
      return
    }
    let alive = true
    const load = () => {
      void Promise.all([listMarks(), getItemMarks(itemId)])
        .then(([all, mine]) => {
          const byId = new Map(all.map((m) => [m.id, m.name]))
          const next = mine.map((id) => ({ id, name: byId.get(id) ?? String(id) }))
          if (alive) {
            cache.set(itemId, next)
            setLabels(next)
          }
        })
        .catch(() => {
          // 读失败保留上一次已知值，不把用户已挂的标记画成「没有」。
        })
    }
    load()
    listeners.add(load)
    return () => {
      alive = false
      listeners.delete(load)
    }
  }, [itemId, enabled])

  return labels
}
