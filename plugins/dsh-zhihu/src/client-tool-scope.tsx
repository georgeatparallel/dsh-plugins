import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { ZHIHU_TOOL_SCOPES, type ZhihuToolScope } from './contracts.ts'
import { useT, type Translate } from './client-locale.ts'

const SCOPE_LABELS: Record<ZhihuToolScope, [zh: string, en: string]> = {
  search: ['搜索', 'Search'],
  research: ['调研', 'Research'],
  full: ['全部', 'All'],
}

const SCOPE_HINTS: Record<ZhihuToolScope, [zh: string, en: string]> = {
  search: ['知乎/全网搜索、热榜、直答。', 'Zhihu/web search, hot list, and Zhida answers.'],
  research: ['另加深度研究、观察、近况速览和报告导出。', 'Plus deep research, observation, recent briefing, and report export.'],
  full: ['另加知识库检索、账号与创作数据、草稿同步。', 'Plus knowledge-base search, account & creator data, and draft sync.'],
}

export function scopeLabel(scope: ZhihuToolScope, t: Translate): string {
  return t(SCOPE_LABELS[scope][0], SCOPE_LABELS[scope][1])
}

/** The whole "label: hint" line, so each language keeps its own colon. */
export function scopeHint(scope: ZhihuToolScope, t: Translate): string {
  const [labelZh, labelEn] = SCOPE_LABELS[scope]
  const [hintZh, hintEn] = SCOPE_HINTS[scope]
  return t(`${labelZh}：${hintZh}`, `${labelEn}: ${hintEn}`)
}

/**
 * Controlled three-way switch of the model-facing tool bundle. The owning panel
 * reads and writes the scope over RPC; this section only renders the state it
 * is given and reports clicks, so the same state can drive tabs and the test
 * operation filter. Only the active scope's hint line is shown.
 */
export function ZhihuToolScopeSection(props: {
  scope: ZhihuToolScope | null
  loadFailed: boolean
  pending: boolean
  saveFailed: boolean
  onChange(next: ZhihuToolScope): void
}) {
  const { scope, loadFailed, pending, saveFailed, onChange } = props
  const t = useT()
  return <section className="dsh-ui-stack" aria-label={t('模型可用的工具', 'Tools available to the model')}>
    <h4 className="dsh-ui-heading">{t('模型可用的工具', 'Tools available to the model')}</h4>
    {scope === null ? <p className="dsh-ui-help">{loadFailed
      ? t('工具档位不可用；请检查插件配置。', 'Tool scope unavailable. Check the plugin configuration.')
      : t('读取工具档位…', 'Loading tool scope…')}</p> : <>
      <div>
        <SegmentedControl
          id="zhihu-tool-scope"
          value={scope}
          options={ZHIHU_TOOL_SCOPES.map(value => ({ value, label: scopeLabel(value, t) }))}
          onChange={onChange}
          label={t('模型可用的工具', 'Tools available to the model')}
          disabled={pending} />
      </div>
      <p className="dsh-ui-hint zhihu-tool-scope-hint">
        {scopeHint(scope, t)}
      </p>
      {saveFailed ? <p className="dsh-ui-error" role="alert">{t('保存工具档位失败，请重试。', 'Failed to save the tool scope. Try again.')}</p> : null}
    </>}
  </section>
}
