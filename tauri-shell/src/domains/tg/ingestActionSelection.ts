/**
 * BUG-1376：一个内容单元只暴露一颗主入库动作。
 *
 * 纯函数、无 React / DOM 依赖，供 TgPanel 与 verifier 共用。
 * 相册（groupSize > 1）只显示整组入库；单条只显示缓存入库。
 * 旧实现把两颗按钮并列，且「缓存入库」在相册场景也入队整组 —— 同一写目标
 * 两颗入口，用户读成「一个视频两个入库按钮」。判据固定在此处，不随渲染分叉。
 */
export interface IngestActionSelectionInput {
  hasSingle: boolean
  groupSize?: number
}

export interface IngestActionSelection {
  single: boolean
  group: boolean
}

export function selectIngestActions(input: IngestActionSelectionInput): IngestActionSelection {
  const groupSize = typeof input.groupSize === 'number' && Number.isFinite(input.groupSize)
    ? Math.max(0, Math.floor(input.groupSize))
    : 0
  if (groupSize > 1) return { single: false, group: true }
  if (input.hasSingle) return { single: true, group: false }
  return { single: false, group: false }
}
