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

/**
 * 纯校验（验收脚本直接在页面里调用，不复制实现）。
 *
 * ★ M15（2026-12-02 用户：「设置这里app_id等不可能为空,有内置的,内置为空运行手动
 * 填写,有数据显示脱敏. 这部分逻辑的设计和实现都有问题」）：
 *
 * 旧签名只吃两个输入框文本，**完全不看 `source`**。后果是：只要后端有内置/已保存
 * 凭证（source = build / bundled / user），输入框天然是空的（安全纪律：不回显完整值），
 * 于是页面立刻报「api_id 必须是正整数」「api_hash 不能为空」并禁用保存按钮 ——
 * 用户看到的就是「明明有内置值，界面却说我没配」。
 *
 * 正确语义（本函数唯一实现）：
 *   · 输入为空 + 已有生效值 ⇒ **合法**（留空 = 沿用当前值）；
 *   · 输入为空 + 无生效值   ⇒ 必须填写；
 *   · 输入非空 ⇒ 无论 source 如何都按输入值校验（覆盖场景同样要挡住非法值）。
 */
export function validateTgCredentials(
  apiId: string,
  apiHash: string,
  t: (k: string) => string,
  source: TgCredentialSource = 'none',
): CredentialValidation {
  const id = apiId.trim()
  const hash = apiHash.trim()
  /** 已有生效值（用户输入 / 编译期预置 / 随包预置）⇒ 空输入是「沿用」，不是「缺失」。 */
  const hasActive = source !== 'none'
  const idValid = /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0
  const apiIdError = idValid || (!id && hasActive) ? null : t('tg.credentialIdInvalid')
  const apiHashError = hash || (!hash && hasActive) ? null : t('tg.credentialHashRequired')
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
  const v = validateTgCredentials(apiId, apiHash, t, source)
  /** M15：已有生效值 ⇒ 空输入是「沿用」，不是「未配置」。 */
  const hasActive = source !== 'none'
  /** 两框都空且已有生效值 ⇒ 保存是空操作，按钮直说「当前已生效」。 */
  const nothingToSave = hasActive && !apiId.trim() && !apiHash.trim()
  const placeholder = hasActive ? t('tg.credentialKeepCurrent') : t('tg.credentialRequired')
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

      {/*
       * M15：**当前生效值**独立成行，且只在真的有值时出现。
       * 旧实现把「来源 + 掩码」挤在一行 10.5px 灰字里，有内置值时也几乎看不见，
       * 用户只注意到下面两个空框和红字报错 ⇒ 认定「app_id 为空」。
       * 现在：有值 ⇒ 显式写「当前生效」+ 脱敏值；无值 ⇒ 明确写「尚未配置」。
       */}
      <div
        className="rounded border border-border-subtle bg-surface-2/40 px-2 py-1.5 text-[11px] text-muted"
        data-testid="tg-credentials-mask"
        data-active={hasActive ? '1' : '0'}
      >
        {hasActive ? (
          <>
            <span className="text-fg-mid" data-testid="tg-credentials-active-label">
              {t('tg.credentialActive')}
            </span>
            {apiIdMask ? <span className="ml-2 font-mono">api_id={apiIdMask}</span> : null}
            {apiHashMask ? <span className="ml-2 font-mono">api_hash={apiHashMask}</span> : null}
            {updatedAt ? (
              <span className="ml-2">{t('tg.credentialUpdatedAt', { at: new Date(updatedAt).toLocaleString() })}</span>
            ) : null}
            <span className="ml-2 text-fg-mid">{t('tg.credentialKeepCurrentHint')}</span>
          </>
        ) : (
          <span data-testid="tg-credentials-source-label">{t('tg.credentialSource.none')}</span>
        )}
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
        placeholder={placeholder}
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
        placeholder={placeholder}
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
        disabled={saving || !v.ok || nothingToSave}
        onClick={onSave}
        title={nothingToSave ? t('tg.credentialActive') : undefined}
        data-testid="tg-credentials-save"
      >
        {saving
          ? t('tg.setupStarting')
          : nothingToSave
            ? t('tg.credentialActiveNoop')
            : t('tg.credentialSave')}
      </Button>
    </div>
  )
}
