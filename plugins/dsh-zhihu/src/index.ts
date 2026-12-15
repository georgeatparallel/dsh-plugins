import { resolveZhihuCallPolicy, type ZhihuCallPolicyOptions } from './call-policy.ts'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { installPluginLogger, type PluginLogger } from '@klarkxy/dsh-plugin-kit/logger'
import { ZHIHU_SEARCH_DEFAULT_COUNT } from './search-api.ts'
import {
  ZHIHU_GLOBAL_SEARCH_DEFAULT_COUNT, ZHIHU_HOT_LIST_DEFAULT_LIMIT,
  ZHIHU_KNOWLEDGE_SEARCH_DEFAULT_LIMIT, ZHIHU_ASK_MODELS, ZHIHU_ASK_DEFAULT_MODEL,
} from './operations.ts'
import { executeZhihuResearchAction, type ZhihuResearchAction } from './tool-definitions.ts'
import { listZhihuKnowledgeBases, uploadZhihuKnowledgeFile, ZHIHU_KNOWLEDGE_UPLOAD_MAX_BYTES } from './zhihu-knowledge.ts'
import { type ZhihuClientOptions, type ZhihuSearchExecuted, ZhihuSearchError } from './zhihu-client.ts'
import { ZhihuResponseCache } from './response-cache.ts'
import { createZhihuUsageRecorder, resolveDays, zhihuUsageDomainSpec, type ZhihuUsageRecorder } from './usage.ts'
import { ZHIHU_RPC_CHANNEL, ZHIHU_CREDENTIAL_REF, ZHIHU_SEARCH_EVENT, isZhihuToolScope, type ZhihuRpcResult, type ZhihuToolScope } from './contracts.ts'
import { createMemoryZhihuToolScopeStore, createZhihuToolScopeStore, zhihuSettingsDomainSpec, type ZhihuToolScopeStore } from './tool-scope.ts'
import { registerHostRpc, type HostRpcContext } from './host-rpc.ts'
import { bindZhihuWebSearch } from './web-search-provider.ts'
import { createZhihuSyncService, zhihuSyncDomainSpec, ZHIHU_SYNC_CREDENTIAL_REFS, ZhihuSyncServiceError } from './sync-service.ts'
import { executeZhihuOpenPlatform, resolveZhihuOpenPlatformOperation, ZHIHU_OPEN_PLATFORM_APIS, zhihuOpenPlatformResultCount } from './open-platform.ts'
import { executeZhihuStudy } from './study.ts'

export const name = '@klarkxy/dsh-zhihu'
export const inject = ['connection', 'credentials', 'storageDomain', 'webServer'] as const
export type ZhihuService = {
  call(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ZhihuRpcResult>
  run<T>(execute: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T>
  dispose(): Promise<void>
  usageSummary(days: unknown): Promise<{ days: unknown[] }>
  toolOptions: ZhihuClientOptions & { onExecuted: (event: ZhihuSearchExecuted) => void }
  syncCall?: (endpoint: string, payload: unknown, signal: AbortSignal, caller: 'ui' | 'tool') => Promise<unknown>
  toolScope(): ZhihuToolScope
  setToolScope(scope: unknown): Promise<ZhihuToolScope>
  onToolScopeChange(listener: (scope: ZhihuToolScope) => void): () => void
}

type Host = Context & HostRpcContext & {
  credentials: { resolve: (ref: ReturnType<typeof credentialRef>) => Promise<{ value: string } | undefined> }
}
const fail = (code: string, message: string, details: Record<string, unknown> = {}): ZhihuRpcResult => ({ ok: false, error: { code, message, details } })

const RESEARCH_ENDPOINT_ACTIONS = {
  search: 'search',
  'global.search': 'global_search',
  'hot.list': 'hot_list',
  ask: 'ask',
  'knowledge.search': 'knowledge_search',
} as const satisfies Record<string, ZhihuResearchAction>

/** One shared service for direct UI RPC and optional Tool wrappers. */
export function createZhihuService(
  options: ZhihuClientOptions,
  usage: ZhihuUsageRecorder,
  notify: (event: ZhihuSearchExecuted) => void = () => {},
  logger?: PluginLogger,
  toolScopeStore: ZhihuToolScopeStore = createMemoryZhihuToolScopeStore(),
): ZhihuService {
  // Serialize read-modify-write counters; concurrent tools must not lose increments.
  let pendingUsage = Promise.resolve()
  const lifetime = new AbortController()
  const active = new Set<Promise<unknown>>()
  const responseCache = new ZhihuResponseCache()
  const upstreamPhase2Hook = options.callPolicy?.onPhase2Error
  const clientOptions = {
    ...options,
    responseCache,
    callPolicy: {
      ...options.callPolicy,
      onPhase2Error: (error: unknown) => {
        try { upstreamPhase2Hook?.(error) } catch { /* observer failures are isolated */ }
        logger?.warn('call-policy.settle-failed', 'Failed to settle a successful Zhihu call reservation.', error)
      },
    },
  }
  const run: ZhihuService['run'] = (execute, signal) => {
    const combined = AbortSignal.any([signal, lifetime.signal])
    const request = Promise.resolve().then(() => { combined.throwIfAborted(); return execute(combined) })
    active.add(request)
    return request.finally(() => active.delete(request))
  }
  const record = (event: ZhihuSearchExecuted) => {
    pendingUsage = pendingUsage.then(() => usage.record(event)).catch(error => {
      logger?.warn('usage.record-failed', 'Failed to persist Zhihu usage record.', error)
    })
    try { notify(event) } catch { /* observer failure does not change a request */ }
  }
  const service = {
    toolOptions: { ...clientOptions, onExecuted: record },
    async usageSummary(days: unknown) { await pendingUsage; return { days: await usage.read(resolveDays(days)) } },
    async call(endpoint: string, payload: unknown, signal: AbortSignal): Promise<ZhihuRpcResult> {
      if (signal.aborted) return fail('cancelled', '请求已取消')
      const startedAt = Date.now()
      const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
      const client = { ...clientOptions, signal }
      let counted = false
      const operation = resolveZhihuOpenPlatformOperation(endpoint)
      const quotaId = operation ? ZHIHU_OPEN_PLATFORM_APIS[operation].quotaId : undefined
      const metering = quotaId ? { quotaId } : {}
      try {
        if (endpoint === 'policy.status') return { ok: true, value: resolveZhihuCallPolicy(options.env, options.callPolicy) }
        if (endpoint === 'tools.scope.get') return { ok: true, value: { scope: toolScopeStore.get() } }
        if (endpoint === 'tools.scope.set') {
          if (!isZhihuToolScope(body.scope)) return fail('bad-request', '未知的工具档位。')
          return { ok: true, value: { scope: await toolScopeStore.set(body.scope) } }
        }
        if (endpoint === 'usage.summary') { await pendingUsage; return { ok: true, value: { days: await usage.read(resolveDays(body.days)) } } }
        logger?.debug('call.started', 'Executing Zhihu operation.', { endpoint, operation: operation ?? null })
        const query = typeof body.query === 'string' ? body.query : ''
        if (['search', 'global.search', 'ask', 'knowledge.search'].includes(endpoint) && (!query.trim() || query.length > 4000)) {
          return fail('bad-request', '查询不超过 4000 字符')
        }
        let value: unknown
        let results = 0
        counted = true
        if (operation) {
          counted = operation !== 'quota'
          const result = await executeZhihuOpenPlatform(operation, payload === undefined ? {} : payload, client)
          value = result; results = zhihuOpenPlatformResultCount(result)
        } else if (Object.hasOwn(RESEARCH_ENDPOINT_ACTIONS, endpoint)) {
          const action = RESEARCH_ENDPOINT_ACTIONS[endpoint as keyof typeof RESEARCH_ENDPOINT_ACTIONS]
          const researchArgs: Record<string, unknown> = { ...body, query }
          if (action === 'search') researchArgs.count = typeof body.count === 'number' ? body.count : ZHIHU_SEARCH_DEFAULT_COUNT
          if (action === 'global_search') researchArgs.count = typeof body.count === 'number' ? body.count : ZHIHU_GLOBAL_SEARCH_DEFAULT_COUNT
          if (action === 'hot_list') researchArgs.limit = typeof body.limit === 'number' ? body.limit : ZHIHU_HOT_LIST_DEFAULT_LIMIT
          if (action === 'knowledge_search') researchArgs.limit = typeof body.limit === 'number' ? body.limit : ZHIHU_KNOWLEDGE_SEARCH_DEFAULT_LIMIT
          if (action === 'ask') researchArgs.model = (ZHIHU_ASK_MODELS as readonly unknown[]).includes(body.model) ? body.model : ZHIHU_ASK_DEFAULT_MODEL
          const executed = await executeZhihuResearchAction(action, researchArgs, client, signal)
          value = executed.result
          results = action === 'ask' ? 1 : executed.results
        } else if (endpoint === 'knowledge.bases') {
          const result = await listZhihuKnowledgeBases(client); value = result; results = result.bases.length
        } else if (endpoint === 'study' || endpoint === 'study.report') {
          counted = endpoint === 'study'
          if (endpoint === 'study') {
            const result = await executeZhihuStudy(body, client)
            record({ ok: result.status !== 'failed' && result.status !== 'cancelled', results: result.evidence.length })
            return { ok: true, value: result }
          }
          counted = false
          return fail('call-blocked', '研究报告只能由可写工作区里的 zhihu_study_report 工具导出。')
        } else if (endpoint === 'knowledge.upload') {
          const contentBase64 = typeof body.contentBase64 === 'string' ? body.contentBase64 : ''
          if (!contentBase64) throw new Error('缺少文件内容。')
          if (contentBase64.length > Math.ceil(ZHIHU_KNOWLEDGE_UPLOAD_MAX_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
            return fail('bad-request', '文件内容无效或超过 20 MB')
          }
          const upload = await uploadZhihuKnowledgeFile({
            fileName: typeof body.fileName === 'string' ? body.fileName : '',
            data: new Uint8Array(Buffer.from(contentBase64, 'base64')),
            knowledgeBaseId: typeof body.knowledgeBaseId === 'string' && body.knowledgeBaseId.trim() ? body.knowledgeBaseId.trim() : undefined,
          }, client)
          value = { upload }; results = 1
        } else {
          counted = false
          return fail('bad-request', `unknown endpoint ${endpoint}`)
        }
        if (counted) record({ ok: true, results, ...metering })
        logger?.info('call.completed', 'Completed Zhihu operation.', {
          endpoint, operation: operation ?? null, results, durationMs: Date.now() - startedAt,
        })
        return { ok: true, value }
      } catch (error) {
        if (counted) record({ ok: false, results: 0, ...metering })
        if (signal.aborted) {
          logger?.debug('call.cancelled', 'Zhihu operation cancelled.', { endpoint, durationMs: Date.now() - startedAt })
          return fail('cancelled', '请求已取消')
        }
        const code = error instanceof ZhihuSearchError ? error.code.toLowerCase().replaceAll('_', '-') : 'internal'
        if (error instanceof ZhihuSearchError) {
          logger?.warn('call.upstream-failed', 'Zhihu upstream request failed.', error, {
            endpoint, code, status: error.status ?? null, retryable: error.retryable, durationMs: Date.now() - startedAt,
          })
        } else {
          logger?.error('call.internal-error', 'Unexpected Zhihu operation failure.', error, {
            endpoint, durationMs: Date.now() - startedAt,
          })
        }
        const details: Record<string, unknown> = {}
        if (error instanceof ZhihuSearchError) {
          for (const key of ['status', 'upstreamCode', 'retryAfter', 'retryable'] as const) {
            if (error[key] !== undefined) details[key] = error[key]
          }
        }
        return fail(code, error instanceof Error ? error.message : '知乎请求失败', details)
      }
    },
  }
  return {
    ...service,
    run,
    toolScope: () => toolScopeStore.get(),
    setToolScope: scope => toolScopeStore.set(scope),
    onToolScopeChange: listener => toolScopeStore.subscribe(listener),
    async call(endpoint, payload, signal) {
      if (signal.aborted || lifetime.signal.aborted) return fail('cancelled', '请求已取消')
      try { return await run(combined => service.call(endpoint, payload, combined), signal) }
      catch (error) {
        if (signal.aborted || lifetime.signal.aborted) return fail('cancelled', '请求已取消')
        throw error
      }
    },
    async dispose() {
      lifetime.abort()
      await Promise.allSettled([...active])
      await pendingUsage
      responseCache.clear()
    },
  }
}

export async function apply(ctx: Context, config: ZhihuCallPolicyOptions = {}): Promise<void> {
  const logger = installPluginLogger(ctx, name)
  const host = ctx as Host
  const domain = await ctx.storageDomain.open(zhihuUsageDomainSpec).catch(error => {
    logger.fault('storage.usage-open-failed', 'Failed to open Zhihu usage storage domain.', error)
    throw error
  })
  const settingsDomain = await ctx.storageDomain.open(zhihuSettingsDomainSpec).catch(error => {
    logger.fault('storage.settings-open-failed', 'Failed to open Zhihu settings storage domain.', error)
    throw error
  })
  const toolScopeStore = createZhihuToolScopeStore(settingsDomain.table('settings'))
  const service = createZhihuService({
    callPolicy: config,
    resolveCredential: async () => (await host.credentials.resolve(credentialRef(ZHIHU_CREDENTIAL_REF)))?.value,
  }, createZhihuUsageRecorder(domain.table('daily')), event => {
    const emit = ctx.emit as unknown as (name: string, event: ZhihuSearchExecuted) => void
    emit.call(ctx, ZHIHU_SEARCH_EVENT, event)
  }, logger, toolScopeStore)
  ctx.effect(() => async () => { await service.dispose(); await domain.close(); await settingsDomain.close() }, 'zhihu.usageDomainClose')
  const syncDomain = await ctx.storageDomain.open(zhihuSyncDomainSpec).catch(error => {
    logger.fault('storage.sync-open-failed', 'Failed to open Zhihu sync storage domain.', error)
    throw error
  })
  const sync = createZhihuSyncService(syncDomain.table('drafts'), {
    resolveCredentials: async () => {
      const [key, secret] = await Promise.all(ZHIHU_SYNC_CREDENTIAL_REFS.map(ref => host.credentials.resolve(credentialRef(ref))))
      if (!key?.value.trim() || !secret?.value.trim()) throw new ZhihuSyncServiceError('sync-credentials-missing', '请在「设置 → 知乎」中填写发布 App Key 和 App Secret。')
      return { appKey: key.value.trim(), appSecret: secret.value.trim() }
    },
  })
  service.syncCall = (endpoint, payload, signal, caller) => service.run(combined => sync.call(endpoint, payload, combined, caller), signal)
  ctx.effect(() => async () => { await service.dispose(); await syncDomain.close() }, 'zhihu.syncDomainClose')
  ctx.provide('zhihu', service)
  ctx.effect(() => registerHostRpc(host, ZHIHU_RPC_CHANNEL, async (endpoint, payload, signal) => {
    if (!endpoint.startsWith('sync.')) return service.call(endpoint, payload, signal)
    try {
      const value = await service.syncCall!(endpoint, payload, signal, 'ui')
      logger.debug('sync.completed', 'Completed Zhihu sync RPC call.', { endpoint })
      return { ok: true, value }
    }
    catch (error) {
      if (signal.aborted) return fail('cancelled', '请求已取消')
      if (error instanceof ZhihuSyncServiceError) {
        logger.warn('sync.rejected', 'Zhihu sync operation rejected.', error, { endpoint, code: error.code })
      } else {
        logger.error('sync.failed', 'Unexpected Zhihu sync failure.', error, { endpoint })
      }
      return fail(error instanceof ZhihuSyncServiceError ? error.code : 'sync-failed', error instanceof Error ? error.message : '知乎同步失败。')
    }
  }, logger))
  bindZhihuWebSearch(ctx, service, logger)
}
