/**
 * BUG-1370 / BUG-1373：入库时把「探测识别出的水印判定」按**源**（messageId）透传到媒体库条目。
 *
 * 用户裁定 2026-12-15：「水印和入库水印对应，如果有黑名单水印，入库的时候直接标示出来」
 * 「我只要正确的标示状态(不需要详细,需要认识视频态)」「数据绑定的是源，不是笼统的集」；
 * 同日组合判定裁定：黑=污染(2)、全白=官方(1)、白+未知/仅未知=未定(0)。
 *
 * 边界：
 *   - 只写**确定态** 1（官方：全白）或 2（污染：含黑）；0/非法/缺失一律不写（保持未标注）。
 *   - BUG-1362 W4「入库不被水印拦截」⇒ 这里只产生一个随入队请求下发的标示载荷，
 *     不改勾选、不弹确认、不拦入库。
 *   - 真源是 `media_item.watermark_verdict`（源/ref 级），**不是剧集/集级**：
 *     同集多个源各自判定，映射键是 messageId，绝不聚合成一个集级状态。
 *
 * 本函数不写库、不读名单、不读 OCR 原文——只把探测结果里的 verdict 按源收敛成
 * 一个可真跑、可反向证伪的纯映射，供 `submitIngest` 下发。
 */

/** 单元：与 `TgFilterPanel::unitRefs` 同源，members 里每条就是一个源。 */
export interface IngestUnitLike {
  key: string
  members: readonly { messageId: number; type?: string }[]
}

/**
 * 探测结果态：只声明本函数真正读取的最小形状（结构化类型，不强加 index signature），
 * 让 `TgFilterPanel::probes[key]` 的 `TgMediaProbeResult` 可直接传入而不必断言。
 */
export interface ProbeStateLike {
  pending?: boolean
  result: null | {
    watermark?: { verdict?: number | null }
  }
  error?: string | null
}

export type IngestWatermarkVerdicts = Record<string, 1 | 2>

/**
 * 逐源收集确定态 verdict（1 官方 / 2 污染）。
 *
 * 规则：
 *   1. 按 unit.key 取探测结果；只有 `result.watermark.verdict` 严格为 1 或 2 才写入。
 *   2. 命中时把该单元**每一个视频源**的 messageId 写进结果（值保持 1/2），
 *      相册组里非视频成员不写（与 unitRefs 的 type 口径一致，kind 由后端定）。
 *   3. verdict 为 0/null/缺失/非法（非 1/2）、探测未完成、探测失败 ⇒ 不写。
 *   4. 键是源（messageId 字符串），同集多源互不扩散；重复调用幂等、不改入参。
 */
export function ingestWatermarkVerdicts(
  units: readonly IngestUnitLike[],
  probes: Readonly<Record<string, ProbeStateLike | undefined>>,
): IngestWatermarkVerdicts {
  const out: IngestWatermarkVerdicts = {}
  for (const unit of units) {
    const probe = probes[unit.key]
    const verdict = probe?.result?.watermark?.verdict
    // 只接受确定态 1/2：0/非法/缺失/失败分支保持未标注，不误写。
    if (verdict !== 1 && verdict !== 2) continue
    for (const member of unit.members) {
      if (member.type && member.type !== 'video') continue
      out[String(member.messageId)] = verdict
    }
  }
  return out
}
