import type { Context } from '@deepseek-ai/cordis'
import { applyWebSearchTool, applyWebFetchTool, inject as toolWebServices } from '@deepseek-ai/dsh-tool-web'
import type { WebSearchManager } from './manager.ts'

/**
 * Per-source summary cap for the official web_search tool. DSH 0.2.2 turned this
 * from an internal default into a required `applyWebSearchTool` argument; 800 is
 * the upstream default (WEB_SEARCH_SUMMARY_MAX_CHARS) and preserves prior output.
 */
const WEB_SEARCH_SUMMARY_MAX_CHARS = 800

export const name = 'dsh-web-search-manager-tools'
// The version of tool-web actually resolved by the host owns its injection
// contract. RC1 requires agents even if only web_fetch is enabled.
export const inject = ['webSearchManager', ...toolWebServices] as const
const agentScoped = (toolWebServices as readonly string[]).includes('agents')
type FetchRegistry = { get(name: 'web_fetch', scope: unknown): unknown }
const mountSearch = applyWebSearchTool as (
  ctx: Context, maxResults: number, maxQueries: number, summaryMaxChars: number, timeoutMs: number,
  fetch: boolean | ((scope: unknown) => boolean),
) => void
/** Mount official tools in a disposable child scope, only while explicitly authorized. */
export function apply(ctx: Context): void {
  const manager = (ctx as Context & { webSearchManager: WebSearchManager }).webSearchManager
  let current: ReturnType<Context['plugin']> | undefined
  let stamp = ''
  let stopped = false
  let pending = Promise.resolve()
  const reconcile = () => {
    pending = pending.then(async () => {
      const status = manager.status()
      const next = JSON.stringify([status.searchActive, status.fetchActive, status.settings.revision])
      if (stopped || next === stamp) return
      stamp = next
      await current?.dispose()
      current = undefined
      if (stopped || (!status.searchActive && !status.fetchActive)) return
      current = ctx.plugin({
        name: 'managed-web-tool-scope',
        apply(child: Context) {
          const { maxResults, maxQueries, timeoutMs, maxFetchChars } = status.settings
          let fetchRegistry: FetchRegistry | undefined
          if (status.searchActive) {
            mountSearch(child, maxResults, maxQueries, WEB_SEARCH_SUMMARY_MAX_CHARS, timeoutMs,
              agentScoped ? scope => fetchRegistry?.get('web_fetch', scope) !== undefined : status.fetchActive)
          }
          if (status.fetchActive) {
            // RC5 returns void; RC1 returns the readiness registry of this
            // child. A different Agent's readiness must never enable guidance.
            fetchRegistry = applyWebFetchTool(child, timeoutMs, maxFetchChars) as FetchRegistry | undefined
          }
        },
      })
    }).catch(() => { stamp = ''; /* the provider guard remains fail-closed */ })
  }
  ctx.effect(() => {
    const unsubscribe = manager.subscribe(reconcile)
    reconcile()
    return async () => { stopped = true; unsubscribe(); await pending; await current?.dispose() }
  }, 'web-search-manager.tools')
}
