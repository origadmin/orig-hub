interface SwitchProps {
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  id?: string
  /** BUG-579：验收脚本按 testid 定位（BUG-394 纪律：点击只准 testid）。 */
  'data-testid'?: string
}

export function Switch({ checked, onChange, disabled, id, 'data-testid': testId }: SwitchProps) {
  return (
    <button
      type="button"
      id={id}
      data-testid={testId}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'bg-accent' : 'bg-track'
      }`}
    >
      <span
        className={`pointer-events-none block h-5 w-5 rounded-full bg-white shadow-lg ring-0 transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  )
}
