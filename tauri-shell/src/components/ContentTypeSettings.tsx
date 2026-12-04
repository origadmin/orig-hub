/**
 * BUG-1283（方案 D）：内容类型管理列表。
 *
 * 单一真源是 `GET /api/media/content-types`（表 `media_content_type`）；本页只做增删改，
 * 写后由 `commitContentTypeChange` 失效并广播，所有下拉/分桶/播放判据同源刷新。
 * 内置项只允许禁用（存量永远可读），自定义项可删且存量回填 other。
 */
import { useCallback, useState } from 'react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Switch } from './ui/switch'
import { SectionCard, SectionDesc } from './ui/section-card'
import {
  useContentTypes,
  createContentType,
  updateContentType,
  deleteContentType,
} from '../api/media'
import { useTranslation } from '../i18n'
import { cn } from '../lib/utils'

export function ContentTypeSettings() {
  const { language } = useTranslation()
  const zh = !language.startsWith('en')
  const types = useContentTypes()
  const [err, setErr] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [playable, setPlayable] = useState(true)
  const [busy, setBusy] = useState(false)

  const run = useCallback(async (fn: () => Promise<void>) => {
    setErr(null)
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  const add = () =>
    run(async () => {
      await createContentType({
        code: code.trim(),
        label: label.trim(),
        playable,
        sort: types.length,
      })
      setCode('')
      setLabel('')
      setPlayable(true)
    })

  const sorted = [...types].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code))

  return (
    <div className="mx-auto max-w-2xl space-y-6" data-sec="content-types">
      <div>
        <h3 className="text-lg font-semibold text-fg-strong">
          {zh ? '内容类型' : 'Content types'}
        </h3>
        <SectionDesc>
          {zh
            ? '每一类独立编号与分桶；「可播放」关闭时该类只保留源浏览。内置类型只能禁用，新增类型可删除（存量回填「其他」）。'
            : 'Each type keeps its own bucket. Turn off "Playable" to keep source browsing only. Built-in types can be disabled; custom types can be deleted (existing items fall back to Other).'}
        </SectionDesc>
      </div>

      <SectionCard gap="sm" data-testid="content-type-list">
        {sorted.map((x) => (
          <div
            key={x.code}
            data-testid={`content-type-row-${x.code}`}
            data-builtin={x.builtin ? '1' : '0'}
            data-enabled={x.enabled ? '1' : '0'}
            data-playable={x.playable ? '1' : '0'}
            className={cn(
              'flex flex-wrap items-center gap-2 border-b border-border-subtle/50 py-2 last:border-b-0',
              !x.enabled && 'opacity-60',
            )}
          >
            <code className="w-24 shrink-0 truncate text-[11px] text-muted" title={x.code}>
              {x.code}
            </code>
            <Input
              key={`${x.code}:${x.label}`}
              defaultValue={x.label}
              aria-label={zh ? '显示名' : 'Label'}
              className="h-7 w-28 text-[11px]"
              onBlur={(e) => {
                const next = e.currentTarget.value.trim()
                if (next && next !== x.label) {
                  void run(() => updateContentType(x.code, { label: next }))
                }
              }}
            />
            <span className="flex items-center gap-1 text-[11px] text-muted">
              {zh ? '可播放' : 'Playable'}
              <Switch
                checked={x.playable}
                disabled={busy}
                onChange={(v) => void run(() => updateContentType(x.code, { playable: v }))}
              />
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted">
              {zh ? '启用' : 'Enabled'}
              <Switch
                checked={x.enabled}
                disabled={busy}
                onChange={(v) => void run(() => updateContentType(x.code, { enabled: v }))}
              />
            </span>
            {x.builtin ? (
              <span className="ml-auto text-[10px] text-muted">{zh ? '内置' : 'Built-in'}</span>
            ) : (
              <Button
                variant="outline"
                className="ml-auto h-7 px-2 text-[11px]"
                disabled={busy}
                onClick={() => void run(() => deleteContentType(x.code))}
                data-testid={`content-type-delete-${x.code}`}
              >
                {zh ? '删除' : 'Delete'}
              </Button>
            )}
          </div>
        ))}
      </SectionCard>

      <SectionCard gap="sm" data-testid="content-type-create">
        <p className="text-[13px] font-medium text-fg-strong">
          {zh ? '新增类型' : 'Add a type'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={zh ? '标识（如 spinoff）' : 'Code (e.g. spinoff)'}
            className="h-8 w-40 text-[12px]"
            data-testid="content-type-new-code"
          />
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={zh ? '显示名（如 番外）' : 'Label (e.g. Spin-off)'}
            className="h-8 w-40 text-[12px]"
            data-testid="content-type-new-label"
          />
          <span className="flex items-center gap-1 text-[11px] text-muted">
            {zh ? '可播放' : 'Playable'}
            <Switch checked={playable} onChange={setPlayable} />
          </span>
          <Button
            className="h-8 text-[12px]"
            disabled={busy || !code.trim() || !label.trim()}
            onClick={add}
            data-testid="content-type-add"
          >
            {zh ? '添加' : 'Add'}
          </Button>
        </div>
      </SectionCard>

      {err && (
        <p className="text-[11px] text-rose-500" data-testid="content-type-error" role="alert">
          {err}
        </p>
      )}
    </div>
  )
}
