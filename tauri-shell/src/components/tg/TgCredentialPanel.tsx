/**
 * BUG-1095 裁定 A：APP_ID / APP_HASH 输入卡的**唯一实现**。
 *
 * 原来的卡只在 TgPanel `needs_config` 分支出现，内部版有预置时永不露面；
 * 现在同一组件两处复用：TG 工作台首启引导 + 设置 → 插件管理里常驻的
 * Telegram「API 凭证」区。两种构建形态共用一套读写与校验，不因预置分叉。
 *
 * 安全纪律：api_hash 输入永远 `type="password"`；只展示后端给的掩码，
 * 不回显完整值；代理入口不在这里复活（BUG-935 唯一真源在 设置 → 网络与代理）。
 */
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Input } from '../ui/input'
import { useTranslation } from '../../i18n'

export type TgCredentialSource = 'user' | 'build' | 'bundled' | 'none'

/** 后端契约缺失/旧版本时的兼容默认：不冒充「已配置」。 */
export function normalizeCredentialSource(value: unknown): TgCredentialSource {
  return value === 'user' || value === 'build' || value === 'bundled' || value === 'none'
    ? value
    : 'none'
}

export interface CredentialValidation {
  apiIdError: string | null
  apiHashError: string | null
  /** 32 位 hex 只是建议，不拦保存；空值才拦。 */
  apiHashHint: string | null
  ok: boolean
}

/** 纯校验（验收脚本直接在页面里调用，不复制实现）。 */
export function validateTgCredentials(apiId: string, apiHash: string, t: (k: string) => string): CredentialValidation {
  const id = apiId.trim()
  const hash = apiHash.trim()
  const apiIdError = /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0
    ? null
    : t('tg.credentialIdInvalid')
  const apiHashError = hash ? null : t('tg.credentialHashRequired')
  const apiHashHint = hash && !/^[0-9a-fA-F]{32}$/.test(hash)
    ? t('tg.credentialHashHint')
    : null
  return { apiIdError, apiHashError, apiHashHint, ok: !apiIdError && !apiHashError }
}

export interface TgCredentialPanelProps {
  source: TgCredentialSource
  apiId?: string
  apiHash?: string
  apiIdMask?: string | null
  apiHashMask?: string | null
  updatedAt?: number | null
  saving?: boolean
  onApiIdChange: (value: string) => void
  onApiHashChange: (value: string) => void
  onSave: () => void
  /** 浏览器调试模式提示（写壳配置的动作只在桌面端存在） */
  notice?: string | null
  /** 设置页常驻区用紧凑标题；工作台首启用原 `tg.setup` 标题。 */
  compact?: boolean
}

export function TgCredentialPanel({
  source,
  apiId = '',
  apiHash = '',
  apiIdMask,
  apiHashMask,
  updatedAt,
  saving = false,
  onApiIdChange,
  onApiHashChange,
  onSave,
  notice,
  compact = false,
}: TgCredentialPanelProps) {
  const { t } = useTranslation()
  const v = validateTgCredentials(apiId, apiHash, t)
  return (
    <div className="flex flex-col gap-2" data-testid="tg-credentials" data-source={source}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold text-fg-strong">
            {compact ? t('tg.credentialTitle') : t('tg.setup')}
          </h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            {compact ? t('tg.credentialHint') : t('tg.setupTip')}
          </p>
        </div>
        <Badge variant={source === 'none' ? 'warning' : 'success'} data-testid="tg-credentials-source">
          {t(`tg.credentialSource.${source}`)}
        </Badge>
      </div>

      {/* 只给来源与掩码，不回显完整值；未配置时明确写出「必须填写」。 */}
      <div className="rounded border border-border-subtle bg-surface-2/40 px-2 py-1.5 text-[10.5px] text-muted" data-testid="tg-credentials-mask">
        <span data-testid="tg-credentials-source-label">{t(`tg.credentialSource.${source}`)}</span>
        {apiIdMask ? <span className="ml-2 font-mono">api_id={apiIdMask}</span> : null}
        {apiHashMask ? <span className="ml-2 font-mono">api_hash={apiHashMask}</span> : null}
        {updatedAt ? <span className="ml-2">{t('tg.credentialUpdatedAt', { at: new Date(updatedAt).toLocaleString() })}</span> : null}
      </div>

      <label className="block text-[12px] text-muted" htmlFor={compact ? 'tg-credential-id-settings' : 'tg-credential-id-panel'}>
        {t('tg.setupApiId')}
      </label>
      <Input
        id={compact ? 'tg-credential-id-settings' : 'tg-credential-id-panel'}
        value={apiId}
        onChange={(e) => onApiIdChange(e.target.value)}
        className="h-8 text-xs"
        spellCheck={false}
        inputMode="numeric"
        data-testid="tg-credentials-api-id"
        aria-invalid={Boolean(v.apiIdError)}
      />
      {v.apiIdError ? (
        <p className="text-[11px] text-danger" data-testid="tg-credentials-error-id">{v.apiIdError}</p>
      ) : null}

      <label className="block text-[12px] text-muted" htmlFor={compact ? 'tg-credential-hash-settings' : 'tg-credential-hash-panel'}>
        {t('tg.setupApiHash')}
      </label>
      <Input
        id={compact ? 'tg-credential-hash-settings' : 'tg-credential-hash-panel'}
        type="password"
        value={apiHash}
        onChange={(e) => onApiHashChange(e.target.value)}
        className="h-8 text-xs"
        spellCheck={false}
        autoComplete="off"
        data-testid="tg-credentials-api-hash"
        aria-invalid={Boolean(v.apiHashError)}
      />
      {v.apiHashError ? (
        <p className="text-[11px] text-danger" data-testid="tg-credentials-error-hash">{v.apiHashError}</p>
      ) : null}
      {v.apiHashHint ? (
        <p className="text-[11px] text-warning" data-testid="tg-credentials-hash-hint">{v.apiHashHint}</p>
      ) : null}

      {notice ? <p className="text-[11px] text-muted" data-testid="tg-credentials-notice">{notice}</p> : null}
      <Button
        size="sm"
        className="h-8 text-xs"
        disabled={saving || !v.ok}
        onClick={onSave}
        data-testid="tg-credentials-save"
      >
        {saving ? t('tg.setupStarting') : t('tg.credentialSave')}
      </Button>
    </div>
  )
}
