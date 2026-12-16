/**
 * BUG-1376：普通频道视频详情的水印探测承载面。
 *
 * 入口复用既有 `probeTgHit`（`/api/tg/monitor/probe`），判定复用 BL15 纯函数，
 * 不在本组件里另造名单读写或入库逻辑。显示口径固定：0 未确认 / 1 官方水印 /
 * 2 污染水印；OCR 未读出文字只说明「没有候选」，绝不写成「无水印」。
 */
import { useState } from 'react'
import { probeTgHit } from '../../api/tg'
import { useTranslation } from '../../i18n'
import { deriveWatermarkVerdictFromStates } from '../../domains/tg/watermarkVerdict'
import type { TgProbeRecognizedText } from '../../types'
import { Button, TONE_VARIANT } from '../ui/button'

const VERDICT_KEY: Record<0 | 1 | 2, string> = {
  0: 'tg.watermarkColor.unconfirmed',
  1: 'tg.watermarkColor.white',
  2: 'tg.watermarkColor.black',
}

const STATE_KEY: Record<TgProbeRecognizedText['state'], string> = {
  black: 'tg.watermarkColor.black',
  white: 'tg.watermarkColor.white',
  middle: 'tg.watermarkColor.unconfirmed',
  new: 'tg.watermarkColor.unconfirmed',
}

export function TgWatermarkProbe(props: {
  channelId: number
  messageId: number
  /** 相册内多视频时用于区分成员；单条详情不传。 */
  label?: string
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [texts, setTexts] = useState<TgProbeRecognizedText[] | null>(null)
  const [verdict, setVerdict] = useState<0 | 1 | 2>(0)

  const run = async () => {
    setPending(true)
    setError(null)
    setTexts(null)
    setVerdict(0)
    try {
      const result = await probeTgHit(props.channelId, props.messageId)
      const mark = result.watermark
      const list = mark?.listStates?.length
        ? mark.listStates
        : (mark?.texts ?? []).map((text) => ({ text, state: 'new' as const }))
      setTexts(list)
      setVerdict(deriveWatermarkVerdictFromStates(
        list.map((x) => (x.state === 'black' || x.state === 'white' ? x.state : 'unknown')),
        mark?.ocrOk === true,
      ))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="mt-2 border-t border-border-subtle/40 pt-2" data-testid="tg-channel-watermark-probe-panel">
      <div className="flex items-center gap-2">
        {props.label ? (
          <span className="shrink-0 text-[12px] text-muted" data-testid="tg-channel-watermark-probe-label">
            {props.label}
          </span>
        ) : null}
        <Button
          type="button"
          variant={TONE_VARIANT.subtle}
          size="default"
          disabled={pending}
          data-testid="tg-channel-watermark-probe"
          onClick={() => void run()}
        >
          {pending ? t('media.watermark.detecting') : t('media.watermark.detect')}
        </Button>
        {texts !== null ? (
          <span
            className="text-[12px] text-muted"
            data-testid="tg-channel-watermark-verdict"
            data-verdict={verdict}
          >
            {t('media.watermark.verdictLabel')}：{t(VERDICT_KEY[verdict])}
          </span>
        ) : null}
      </div>
      {error ? (
        <p className="mt-1 text-[12px] text-warning" data-testid="tg-channel-watermark-probe-error">
          {t('tg.probeUnknown', { reason: error })}
        </p>
      ) : null}
      {texts !== null && texts.length === 0 ? (
        <p className="mt-1 text-[12px] text-muted">{t('tg.probeNoText')}</p>
      ) : null}
      {texts?.length ? (
        <div className="mt-1 flex flex-wrap gap-1" data-testid="tg-channel-watermark-texts">
          {texts.map((x, i) => (
            <span
              key={`${x.text}-${i}`}
              className="rounded bg-surface-2 px-1.5 py-0.5 text-[12px] text-fg-mid"
              data-state={x.state}
            >
              {x.text} · {t(STATE_KEY[x.state])}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
