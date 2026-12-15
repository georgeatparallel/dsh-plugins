import { useEffect, useState } from 'react'
import { ZHIHU_RPC_CHANNEL } from './contracts.ts'
import { useT } from './client-locale.ts'

export function ZhihuCallPolicySummary({ policy }: { policy: { allowPaid: boolean } }) {
  const t = useT()
  return <p className="dsh-ui-help">{policy.allowPaid ? t('已显式允许付费', 'Paid calls explicitly enabled') : t('按各接口官方免费额度调用', 'Official free allowance per API')}</p>
}

export function ZhihuCallPolicySection({ rpc }: { rpc: { call(channel: string, endpoint: string, payload: unknown): Promise<unknown> } }) {
  const t = useT()
  const [policy, setPolicy] = useState<{ allowPaid: boolean } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    rpc.call(ZHIHU_RPC_CHANNEL, 'policy.status', {}).then(result => {
      if (!alive) return
      const value = (result as { ok?: boolean; value?: { allowPaid?: unknown } })
      if (value?.ok && typeof value.value?.allowPaid === 'boolean') setPolicy(value.value as { allowPaid: boolean })
      else setFailed(true)
    }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [rpc])
  return <section className="dsh-ui-stack" aria-label={t('调用保护', 'Call protection')}>
    <h4 className="dsh-ui-heading">{t('调用保护', 'Call protection')}</h4>
    {policy ? <ZhihuCallPolicySummary policy={policy} /> : <p className="dsh-ui-help">{failed ? t('保护配置不可用；请检查插件配置。', 'Protection settings unavailable. Check plugin configuration.') : t('读取保护配置…', 'Loading protection settings…')}</p>}
  </section>
}
