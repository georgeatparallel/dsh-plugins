import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmPlugin from '@deepseek-ai/dsh-llm'
import * as PiAiPlugin from '@deepseek-ai/dsh-llm-pi-ai'
import * as NewApiPlugin from './index.js'
import { NewApiRuntime, type SiteCatalogContext } from './index.js'
import type { MergedModelCatalogItem, NewapiSite } from './protocol.js'
import { siteDataDir } from './host/watcher.js'

const options = { syncIntervalMinutes: 60, defaultContextWindow: 128000, defaultMaxOutputTokens: 8192 }
const userProvider = { displayName: 'Mine', api: 'openai-completions', models: [] }

function memorySettings(missing = false) {
  const user = { providers: { 'my-gateway': userProvider } as Record<string, unknown> }
  const state = { revision: 1, user }
  const mutations: Array<{ ns: string; ops: Array<{ op: string; path: string[]; value?: unknown }>; expectedRevision?: number }> = []
  return {
    mutations,
    user,
    describe: () => missing ? [] : [{ ns: 'llm-pi-ai', revision: state.revision, user, value: user }],
    async mutate(ns: string, ops: Array<{ op: string; path: string[]; value?: unknown }>, expectedRevision?: number) {
      mutations.push({ ns, ops, expectedRevision })
      for (const op of ops) {
        const id = op.path[1]
        if (op.op === 'set') user.providers[id] = op.value
        if (op.op === 'unset') delete user.providers[id]
      }
      state.revision += 1
    },
  }
}
function memoryCredentials() {
  const records = new Map<string, unknown>()
  const refs = new Map<string, string>()
  const calls = { set: 0, unset: 0 }
  return {
    refs, calls,
    async readRecord(key: string) { return records.get(String(key)) as never },
    async modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>) { const next = await mutate(records.get(String(key))); if (next) records.set(String(key), next); return next as never },
    async deleteRecord(key: string) { records.delete(String(key)) },
    async listRecords() { return [...records.keys()].map(key => ({ key, kind: 'grant' })) as never },
    async resolve(ref: string) { const value = refs.get(String(ref)); return value ? { value, source: 'test' } : undefined },
    async set(ref: string, value: string) { calls.set += 1; refs.set(String(ref), value) },
    async unset(ref: string) { calls.unset += 1; refs.delete(String(ref)) },
  }
}
function catalog(siteId = 'site-a', groups = ['vip']): SiteCatalogContext {
  const groupPricings = groups.map(group => ({
    group, description: group === 'vip' ? 'VIP' : group, groupRatio: group === 'vip' ? 0.5 : 1, quotaType: 0 as const,
    inputUsdPer1M: 2, outputUsdPer1M: 2, badgeLabel: '',
  }))
  const model = {
    siteId, providerId: `newapi-${siteId}`, bareModel: 'mock-reasoner', displayName: 'mock-reasoner', supportedEndpointTypes: ['openai'],
    contextWindow: 128000, maxOutputTokens: 8192, inputModalities: ['text'], toolCall: true, reasoning: true, reasoningEfforts: ['low', 'high'], metadataSource: 'default',
    groups: groupPricings,
  } as MergedModelCatalogItem
  return {
    siteId, providerId: `newapi-${siteId}`, displayName: siteId, defaultGroup: 'default',
    usableGroups: groups.map(group => ({ name: group, ratio: group === 'vip' ? 0.5 : 1, description: group === 'vip' ? 'VIP' : group })),
    models: [model],
  }
}
function siteRow(id = 'site-a', baseUrl = 'http://newapi.test'): NewapiSite {
  return { id, providerId: `newapi-${id}`, baseUrl, userId: '1', alias: id, enabled: true, disabledModels: [], modelMeta: {}, groupProviders: {}, createdAt: 1, updatedAt: 1 }
}
function fakeNewApi() {
  type TokenRow = { id: number; name: string; key: string; status: number; group: string; expired_time: number; unlimited_quota?: boolean; remain_quota?: number; model_limits_enabled?: boolean }
  type HostState = { tokens: TokenRow[]; validKeys: Set<string>; createCount: number }
  const hosts = new Map<string, HostState>()
  const requests: Array<{ url: string; method: string; authorization?: string; headers: Record<string, string> }> = []
  const hooks: { onRequest?: (url: URL, init?: RequestInit) => void | Promise<void> } = {}
  let globalCreateCount = 0
  const hostState = (origin: string): HostState => {
    let host = hosts.get(origin)
    if (!host) {
      host = { tokens: [], validKeys: new Set(), createCount: 0 }
      hosts.set(origin, host)
    }
    return host
  }
  const defaultHost = hostState('http://newapi.test')
  const state = {
    get tokens() { return defaultHost.tokens },
    get validKeys() { return defaultHost.validKeys },
    get createCount() { return defaultHost.createCount },
  }
  const behavior = { acceptNewKeys: true }
  const remoteCatalog = {
    userGroups: { default: { desc: 'Default', ratio: 1 }, vip: { desc: 'VIP', ratio: 0.5 }, cheap: { desc: 'Cheap', ratio: 0.8 }, 'api-vip': { desc: 'API VIP', ratio: 1 } } as Record<string, { desc: string; ratio: number }>,
    pricingItems: [
      { model_name: 'mock-reasoner', quota_type: 0, model_ratio: 1, completion_ratio: 1, model_price: 0, enable_groups: ['default', 'vip', 'cheap', 'api-vip'], supported_endpoint_types: ['openai'] },
      { model_name: 'mock-gpt', quota_type: 0, model_ratio: 1, completion_ratio: 1, model_price: 0, enable_groups: ['default', 'vip', 'cheap', 'api-vip'], supported_endpoint_types: ['openai'] },
    ] as Array<Record<string, unknown>>,
    groupRatio: { default: 1, vip: 0.5, cheap: 0.8, 'api-vip': 1 } as Record<string, number>,
    usableGroup: { default: 'Default', vip: 'VIP', cheap: 'Cheap', 'api-vip': 'API VIP' } as Record<string, string>,
  }
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const plainHeaders = { ...(init?.headers as Record<string, string> | undefined) }
    const authorization = Object.entries(plainHeaders).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
    requests.push({ url: String(input), method: init?.method ?? 'GET', authorization, headers: plainHeaders })
    await hooks.onRequest?.(url, init)
    if (url.origin === 'https://models.dev') return json(200, {})
    const host = hostState(url.origin)
    if (url.pathname === '/v1/models') {
      const key = String(authorization ?? '').replace(/^Bearer /, '')
      return host.validKeys.has(key) ? json(200, { data: [] }) : json(401, { message: 'bad key' })
    }
    if (url.pathname === '/api/status') return json(200, { success: true, data: { quota_per_unit: 500000, display_in_currency: true } })
    if (url.pathname === '/api/user/self') return json(200, { success: true, data: { id: 1, username: 'tester', quota: 1000000, used_quota: 0, group: 'default' } })
    if (url.pathname === '/api/user/self/groups') {
      return json(200, { success: true, data: remoteCatalog.userGroups })
    }
    if (url.pathname === '/api/pricing') {
      return json(200, {
        success: true,
        data: remoteCatalog.pricingItems,
        group_ratio: remoteCatalog.groupRatio,
        usable_group: remoteCatalog.usableGroup,
      })
    }
    if (url.pathname === '/api/notice') return json(200, { success: true, data: 'notice' })
    if (url.pathname === '/api/token/' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { name: string; group: string }
      host.createCount += 1
      globalCreateCount += 1
      const row = { id: globalCreateCount, name: body.name, key: `sk-xxxx-token-${String(globalCreateCount).padStart(16, '0')}`, status: 1, group: body.group, expired_time: -1, unlimited_quota: true, remain_quota: 0, model_limits_enabled: false }
      host.tokens.unshift(row)
      if (behavior.acceptNewKeys) host.validKeys.add(row.key)
      return json(200, { success: true, data: { key: row.key } })
    }
    if (url.pathname === '/api/token/') return json(200, { success: true, data: { items: host.tokens } })
    if (url.pathname === '/api/token/search') return json(200, { success: true, data: { items: host.tokens.filter(row => row.name === url.searchParams.get('keyword')) } })
    const reveal = /^\/api\/token\/(\d+)\/key$/.exec(url.pathname)
    if (reveal && init?.method === 'POST') {
      const row = host.tokens.find(item => item.id === Number(reveal[1]))
      return json(200, { success: true, data: { key: row?.key } })
    }
    return json(404, { message: 'not found' })
  }
  const seedToken = (origin: string, key: string, valid = false) => {
    const host = hostState(origin)
    const row = { id: 900 + host.tokens.length, name: 'dsh-auto-vip', key, status: 1, group: 'vip', expired_time: -1, unlimited_quota: true, remain_quota: 0, model_limits_enabled: false }
    host.tokens.unshift(row)
    if (valid) host.validKeys.add(key)
    return row
  }
  return { state, requests, hooks, seedToken, fetchImpl, remoteCatalog, behavior }
}
function memoryLlm() {
  const routes = new Map<string, { id: string; name: string; adapter: { providerInfo(id: string): { id: string; name: string } } }>()
  const ops: Array<{ op: 'register' | 'replace' | 'dispose'; routes: string[] }> = []
  return {
    routes,
    ops,
    listProviders() {
      return [...routes.values()].map(row => ({ id: row.id, name: row.name }))
    },
    registerAdapter(providers: string[], adapter: { providerInfo(id: string): { id: string; name: string } }) {
      const owned = new Set<string>()
      const commit = (next: string[]) => {
        for (const id of owned) routes.delete(id)
        owned.clear()
        for (const id of next) {
          const info = adapter.providerInfo(id)
          routes.set(id, { id: info.id, name: info.name, adapter })
          owned.add(id)
        }
      }
      commit(providers)
      ops.push({ op: 'register', routes: [...providers] })
      const handle = Object.assign(() => {
        for (const id of owned) routes.delete(id)
        owned.clear()
        ops.push({ op: 'dispose', routes: [] })
      }, {
        replace(next: string[]) {
          commit(next)
          ops.push({ op: 'replace', routes: [...next] })
        },
      })
      return handle
    },
  }
}
function memoryPiAiProviders(llm: ReturnType<typeof memoryLlm>) {
  return {
    register(id: string, profile: { displayName?: string }) {
      const commit = (next: { displayName?: string }) => {
        llm.routes.set(id, {
          id,
          name: next.displayName ?? id,
          adapter: { providerInfo: () => ({ id, name: next.displayName ?? id }) },
        })
      }
      commit(profile)
      llm.ops.push({ op: 'register', routes: [id] })
      return Object.assign(() => {
        llm.routes.delete(id)
        llm.ops.push({ op: 'dispose', routes: [] })
      }, {
        replace(next: { displayName?: string }) {
          commit(next)
          llm.ops.push({ op: 'replace', routes: [id] })
        },
      })
    },
  }
}
async function setup(settings: ReturnType<typeof memorySettings>, site = siteRow(), includeLlm = true) {
  const credentials = memoryCredentials()
  const llm = includeLlm ? memoryLlm() : undefined
  const piAiProviders = llm ? memoryPiAiProviders(llm) : undefined
  const ctx = {
    credentials,
    get(name: string) {
      if (name === 'settings') return settings
      if (name === 'llm') return llm
      if (name === 'credentials') return credentials
      if (name === 'piAiProviders') return piAiProviders
      return undefined
    },
    logger: { warn() {} },
  }
  const runtime = new NewApiRuntime(ctx as never, options, await mkdtemp(join(tmpdir(), 'newapi-groups-')))
  runtime.attachLlm(ctx as never)
  runtime.state.sites.push(site)
  runtime.catalogs.set(site.id, catalog(site.id))
  await runtime.secrets.writePat(site.id, 'nap_test_secret')
  return { runtime, credentials, site, ctx, llm }
}
afterEach(() => { vi.unstubAllGlobals() })

describe('runtime group provider flows', () => {
  it('tick creates a token, stores its credential, and registers one owned llm provider without touching user settings', async () => {
    const settings = memorySettings()
    const { runtime, credentials, llm } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(record.tokenStatus).toBe('ready')
    expect(record.credentialRef).toBe('NEWAPI_SITE_A_VIP')
    expect(credentials.refs.get(record.credentialRef)).toBe('sk-xxxx-token-0000000000000001')
    expect(credentials.calls.set).toBe(1)
    expect(settings.mutations).toHaveLength(0)
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    expect(llm!.listProviders()).toEqual([{ id: record.providerId, name: 'site-a · vip' }])
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toMatchObject({ displayName: 'site-a · vip', apiKeyEnv: record.credentialRef })
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
    expect(llm!.listProviders()).toEqual([])
  })

  it('untick unregisters only the owned provider and credential reference', async () => {
    const settings = memorySettings()
    const { runtime, credentials, llm } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(llm!.listProviders()).toEqual([{ id: record.providerId, name: 'site-a · vip' }])

    await runtime.setGroupEnabled('site-a', 'vip', false)
    expect(credentials.refs.get(record.credentialRef)).toBeUndefined()
    expect(credentials.calls.unset).toBe(1)
    expect(llm!.listProviders()).toEqual([])
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
  })

  it('sync provisioning recreates a token after /v1/models 401 while the generated profile remains unchanged', async () => {
    const settings = memorySettings()
    const { runtime, credentials, site, llm } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const before = JSON.stringify(runtime.bridge.registeredProfiles()[record.providerId])
    remote.state.validKeys.delete('sk-xxxx-token-0000000000000001')
    llm!.ops.length = 0

    await runtime.provisionEnabledGroups(site, await runtime.clientFor(site), new Set(['vip']))
    expect(remote.state.createCount).toBe(2)
    expect(credentials.refs.get(record.credentialRef)).toBe('sk-xxxx-token-0000000000000002')
    expect(record.tokenStatus).toBe('ready')
    const result = await runtime.reconcileSiteProfiles(site)
    expect(result).toMatchObject({ available: true, changed: false, ops: 0 })
    expect(llm!.ops).toHaveLength(0)
    expect(JSON.stringify(runtime.bridge.registeredProfiles()[record.providerId])).toBe(before)
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
  })

  it('keeps key management working when the host llm service is missing', async () => {
    const settings = memorySettings(true)
    const { runtime, credentials } = await setup(settings, siteRow(), false)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(credentials.refs.get(record.credentialRef)).toBe('sk-xxxx-token-0000000000000001')
    expect(settings.mutations).toHaveLength(0)
    expect(runtime.getStateSnapshot().piAiAvailable).toBe(false)
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
  })

  it('does not auto-enable the default group during first sync', async () => {
    const settings = memorySettings()
    const { runtime, site } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(site.groupProviders).toEqual({})
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
  })

  it('rejects missing site ids before touching snapshot directories', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const otherDir = siteDataDir(runtime.stateDir, 'other')
    await mkdir(otherDir, { recursive: true })
    await writeFile(join(otherDir, 'snapshot.json'), '{}\n', 'utf8')

    await expect(runtime.removeSite('')).rejects.toThrow('site not found')
    await expect(runtime.removeSite('..')).rejects.toThrow('site not found')
    expect(existsSync(join(otherDir, 'snapshot.json'))).toBe(true)
    runtime.dispose()
  })

  it('evicts group keys before moving a site to a new base URL', async () => {
    const settings = memorySettings()
    const { runtime, credentials } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const oldKey = credentials.refs.get(record.credentialRef)!
    let releaseStatus!: () => void
    let markStatusSeen!: () => void
    const statusGate = new Promise<void>(resolve => { releaseStatus = resolve })
    const statusSeen = new Promise<void>(resolve => { markStatusSeen = resolve })
    let gateEnabled = false
    remote.hooks.onRequest = async url => {
      if (gateEnabled && url.origin === 'http://newapi-two.test' && url.pathname === '/api/status') {
        markStatusSeen()
        await statusGate
      }
    }

    gateEnabled = true
    await runtime.updateSite({ siteId: 'site-a', baseUrl: 'http://newapi-two.test' })
    expect(credentials.refs.get(record.credentialRef)).toBeUndefined()
    await statusSeen
    releaseStatus()
    const result = await runtime.syncSite('site-a')
    expect(result.ok).toBe(true)
    const newHostRequests = remote.requests.filter(request => new URL(request.url).origin === 'http://newapi-two.test')
    expect(newHostRequests.length).toBeGreaterThan(0)
    expect(JSON.stringify(newHostRequests)).not.toContain(oldKey)
    expect(credentials.refs.get(record.credentialRef)).not.toBe(oldKey)
    expect(credentials.refs.get(record.credentialRef)).toMatch(/^sk-xxxx-token-/)
    runtime.dispose()
  })

  it('waits for an in-flight old-endpoint sync before moving a site to a new base URL', async () => {
    const settings = memorySettings()
    const { runtime, credentials } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const oldKey = credentials.refs.get(record.credentialRef)!
    let releaseStatus!: () => void
    let markStatusRequested!: () => void
    const statusGate = new Promise<void>(resolve => { releaseStatus = resolve })
    const statusRequested = new Promise<void>(resolve => { markStatusRequested = resolve })
    let gateArmed = true
    remote.hooks.onRequest = async url => {
      if (gateArmed && url.origin === 'http://newapi.test' && url.pathname === '/api/status') {
        gateArmed = false
        markStatusRequested()
        await statusGate
      }
    }

    const staleSync = runtime.syncSite('site-a')
    await statusRequested
    let updateSettled = false
    const updatePromise = runtime.updateSite({ siteId: 'site-a', baseUrl: 'http://newapi-two.test' }).then(() => { updateSettled = true })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(updateSettled).toBe(false)
    releaseStatus()

    await expect(staleSync).resolves.toMatchObject({ ok: true })
    await updatePromise
    expect(updateSettled).toBe(true)
    const result = await runtime.syncSite('site-a')
    expect(result.ok).toBe(true)
    const newHostRequests = remote.requests.filter(request => new URL(request.url).origin === 'http://newapi-two.test')
    expect(newHostRequests.length).toBeGreaterThan(0)
    expect(JSON.stringify(newHostRequests)).not.toContain(oldKey)
    expect(credentials.refs.get(record.credentialRef)).not.toBe(oldKey)
    expect(credentials.refs.get(record.credentialRef)).toMatch(/^sk-xxxx-token-/)
    runtime.dispose()
  })

  it('creates a fresh token when an adopted remote token is rejected with 401', async () => {
    const settings = memorySettings()
    const { runtime, credentials } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const staleKey = 'sk-xxxx-stale-remote-token-000000'
    remote.seedToken('http://newapi.test', staleKey)

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(remote.state.createCount).toBe(1)
    expect(record.tokenStatus).toBe('ready')
    expect(credentials.refs.get(record.credentialRef)).toBe('sk-xxxx-token-0000000000000001')
    expect(credentials.refs.get(record.credentialRef)).not.toBe(staleKey)
    runtime.dispose()
  })

  it('separates colliding provider ids and credential refs across sites', async () => {
    const first = siteRow('my-api', 'http://one.test')
    const settings = memorySettings()
    const { runtime } = await setup(settings, first)
    const second = siteRow('my', 'http://two.test')
    runtime.state.sites.push(second)
    await runtime.secrets.writePat(second.id, 'nap_test_secret')
    runtime.catalogs.set(first.id, catalog(first.id, ['vip']))
    runtime.catalogs.set(second.id, catalog(second.id, ['api-vip']))
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)

    const firstRecord = await runtime.setGroupEnabled(first.id, 'vip', true)
    const secondRecord = await runtime.setGroupEnabled(second.id, 'api-vip', true)
    expect(firstRecord.providerId).not.toBe(secondRecord.providerId)
    expect(firstRecord.credentialRef).not.toBe(secondRecord.credentialRef)
    runtime.dispose()
  })

  it('does not recreate providers or snapshot files when a site is removed mid-sync', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeDefined()
    const siteDir = siteDataDir(runtime.stateDir, 'site-a')
    expect(existsSync(join(siteDir, 'snapshot.json'))).toBe(true)

    let releasePricing!: () => void
    let markPricingSeen!: () => void
    const pricingGate = new Promise<void>(resolve => { releasePricing = resolve })
    const pricingRequested = new Promise<void>(resolve => { markPricingSeen = resolve })
    let gatePricing = false
    remote.hooks.onRequest = async url => {
      if (gatePricing && url.pathname === '/api/pricing') {
        markPricingSeen()
        await pricingGate
      }
    }
    gatePricing = true
    const syncPromise = runtime.syncSite('site-a')
    await pricingRequested
    const removePromise = runtime.removeSite('site-a')
    releasePricing()

    await expect(syncPromise).resolves.toEqual({ ok: false, error: 'site removed or disabled' })
    await removePromise
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    expect(existsSync(siteDir)).toBe(false)
    runtime.dispose()
  })


  it('avoids manual pi-ai provider ids without changing the manual provider', async () => {
    const settings = memorySettings()
    const manual = { displayName: 'Manual', api: 'openai-completions', models: [] }
    settings.user.providers['newapi-site-a-vip'] = manual
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(record.providerId).not.toBe('newapi-site-a-vip')
    expect(settings.user.providers['newapi-site-a-vip']).toBe(manual)
    await runtime.setGroupEnabled('site-a', 'vip', false)
    expect(settings.user.providers['newapi-site-a-vip']).toBe(manual)
    runtime.dispose()
  })

  it('marks disappeared groups unavailable without churning tokens', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(remote.state.createCount).toBe(1)
    delete remote.remoteCatalog.userGroups.vip

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(record.tokenStatus).toBe('unknown')
    expect(record.lastError).toBe('group no longer available')
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    expect(remote.state.createCount).toBe(1)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(remote.state.createCount).toBe(1)
    runtime.dispose()
  })

  it('rotates a revoked key once when an unavailable group becomes usable again', async () => {
    const settings = memorySettings()
    const { runtime, credentials } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const oldKey = credentials.refs.get(record.credentialRef)!
    expect(record.tokenStatus).toBe('ready')
    expect(remote.state.createCount).toBe(1)
    delete remote.remoteCatalog.userGroups.vip
    remote.state.validKeys.delete(oldKey)

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(record.tokenStatus).toBe('unknown')
    expect(remote.state.createCount).toBe(1)
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    remote.remoteCatalog.userGroups.vip = { desc: 'VIP', ratio: 0.5 }

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(remote.state.createCount).toBe(2)
    expect(credentials.refs.get(record.credentialRef)).not.toBe(oldKey)
    expect(credentials.refs.get(record.credentialRef)).toMatch(/^sk-xxxx-token-/)
    expect(record.tokenStatus).toBe('ready')
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toMatchObject({ apiKeyEnv: record.credentialRef })
    runtime.dispose()
  })

  it('does not rotate a group token repeatedly when fresh keys also fail verification', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(remote.state.createCount).toBe(1)
    remote.state.validKeys.clear()
    remote.behavior.acceptNewKeys = false

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(record.tokenStatus).toBe('invalid')
    expect(remote.state.createCount).toBe(2)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(remote.state.createCount).toBe(2)
    runtime.dispose()
  })

  it('evicts keys for a disabled site and reuses the remote token after re-enabling', async () => {
    const settings = memorySettings()
    const { runtime, credentials } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const key = credentials.refs.get(record.credentialRef)
    expect(remote.state.createCount).toBe(1)

    await runtime.updateSite({ siteId: 'site-a', enabled: false })
    expect(credentials.refs.get(record.credentialRef)).toBeUndefined()
    await expect(runtime.testGroup('site-a', 'vip')).rejects.toThrow('site disabled')
    await expect(runtime.setGroupEnabled('site-a', 'vip', true)).rejects.toThrow('site disabled')
    await runtime.updateSite({ siteId: 'site-a', enabled: true })
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(remote.state.createCount).toBe(1)
    expect(credentials.refs.get(record.credentialRef)).toBe(key)
    runtime.dispose()
  })

  it('preserves gateway capability fields through metadata rebuilds and offline restore', async () => {
    const settings = memorySettings()
    const { runtime, ctx } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    remote.remoteCatalog.pricingItems = [
      { model_name: 'model-a', quota_type: 0, model_ratio: 1, completion_ratio: 1, model_price: 0, enable_groups: ['vip'], supported_endpoint_types: ['openai'] },
      { model_name: 'model-b', quota_type: 0, model_ratio: 1, completion_ratio: 1, model_price: 0, enable_groups: ['vip'], supported_endpoint_types: ['openai'], context_window: 32000, input_modalities: ['text', 'image'], reasoning_levels: ['low', 'high'] },
    ]
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    const catalogB = () => JSON.parse(JSON.stringify(runtime.catalogs.get('site-a')?.models.find(row => row.bareModel === 'model-b')))
    const profileB = () => {
      const provider = runtime.bridge.registeredProfiles()[record.providerId] as { models?: Array<{ id: string }> }
      return JSON.parse(JSON.stringify(provider.models?.find(row => row.id === 'model-b')))
    }
    const onlineCatalogB = catalogB()
    const onlineProfileB = profileB()
    expect(onlineCatalogB).toMatchObject({ contextWindow: 32000, inputModalities: ['text', 'image'], reasoningEfforts: ['low', 'high'] })

    await runtime.setModelMeta('site-a', 'model-a', { contextWindow: 12345 })
    expect(profileB()).toEqual(onlineProfileB)
    const offline = new NewApiRuntime(ctx as never, options, runtime.stateDir)
    offline.attachLlm(ctx as never)
    await offline.load()
    const restoredB = offline.catalogs.get('site-a')?.models.find(row => row.bareModel === 'model-b')
    expect(JSON.parse(JSON.stringify(restoredB))).toEqual(catalogB())
    offline.dispose()
    runtime.dispose()
  })



  it('does not resurrect a provider when removal starts during profile reconciliation', async () => {
    const settings = memorySettings()
    const { runtime, llm } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    const siteDir = siteDataDir(runtime.stateDir, 'site-a')
    expect(existsSync(siteDir)).toBe(true)
    settings.user.providers[record.providerId] = {
      displayName: 'site-a · vip', api: 'openai-completions', baseURL: 'http://newapi.test/v1', apiKeyEnv: record.credentialRef, models: [],
    }

    let releaseMutate!: () => void
    let markMutateEntered!: () => void
    const mutateGate = new Promise<void>(resolve => { releaseMutate = resolve })
    const mutateEntered = new Promise<void>(resolve => { markMutateEntered = resolve })
    let armed = true
    const baseMutate = settings.mutate
    settings.mutate = async (ns, ops, expectedRevision) => {
      if (armed) {
        armed = false
        markMutateEntered()
        await mutateGate
      }
      return baseMutate(ns, ops, expectedRevision)
    }
    const syncPromise = runtime.syncSite('site-a')
    await mutateEntered
    const removePromise = runtime.removeSite('site-a')
    releaseMutate()

    await syncPromise
    await removePromise
    expect(llm!.listProviders()).toEqual([])
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    expect(existsSync(siteDir)).toBe(false)
    runtime.dispose()
  })

  it('does not recreate the snapshot directory when removal starts during catalog input write', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    const siteDir = siteDataDir(runtime.stateDir, 'site-a')
    expect(existsSync(siteDir)).toBe(true)

    let releaseWrite!: () => void
    let markWriteEntered!: () => void
    const writeGate = new Promise<void>(resolve => { releaseWrite = resolve })
    const writeEntered = new Promise<void>(resolve => { markWriteEntered = resolve })
    let armed = true
    const hooked = runtime as unknown as { catalogInputHook?: (siteId: string) => Promise<void> }
    hooked.catalogInputHook = async () => {
      if (!armed) return
      armed = false
      markWriteEntered()
      await writeGate
    }
    const syncPromise = runtime.syncSite('site-a')
    await writeEntered
    const removePromise = runtime.removeSite('site-a')
    releaseWrite()

    await syncPromise
    await removePromise
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    expect(existsSync(siteDir)).toBe(false)
    runtime.dispose()
  })

  it('raises active delisting alerts for enabled models but not disabled models', async () => {
    const settings = memorySettings()
    const { runtime } = await setup(settings)
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    await runtime.setModelEnabled('site-a', 'mock-gpt', false)
    runtime.activeAlerts = []
    remote.remoteCatalog.pricingItems = []

    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    const delisted = runtime.activeAlerts.filter(event => event.details?.action === 'model_removed')
    expect(delisted.some(event => event.severity === 'active' && event.details?.model === 'mock-reasoner')).toBe(true)
    expect(delisted.some(event => event.severity === 'active' && event.details?.model === 'mock-gpt')).toBe(false)
    runtime.dispose()
  })


})

describe('provider and plugin lifecycle cleanup regressions', () => {
  async function bootCordisHarness(seedLegacyProviders: Record<string, unknown> = {}, piAiProviders: Record<string, unknown> = {}) {
    const settings = memorySettings()
    Object.assign(settings.user.providers, seedLegacyProviders)
    const credentials = memoryCredentials()
    const profileDir = await mkdtemp(join(tmpdir(), 'newapi-cordis-'))
    const root = new Context()
    for (const [svc, impl] of [
      ['settings', settings],
      ['credentials', credentials],
      ['profileContext', { dir: profileDir }],
      ['webServer', { register() { return () => {} } }],
      ['connection', { registerChannel() { return () => {} } }],
    ] as const) {
      root.provide(svc)
      ;(root as unknown as { set(name: string, value: unknown): void }).set(svc, impl)
    }
    root.plugin(LlmPlugin)
    root.plugin(PiAiPlugin as never, { providers: piAiProviders })
    await new Promise(resolve => setTimeout(resolve, 30))
    return { root, settings, credentials, profileDir }
  }

  it('registers routes on ctx.llm without writing to cordis.patch.yml settings and removes all routes when plugin fiber disposes', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, settings, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    expect(settings.user.providers[record.providerId]).toBeUndefined()
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string; name: string }>; listModels(p: string): Promise<Array<{ id: string }>> } }).llm
    expect(llm.listProviders()).toEqual([{ id: record.providerId, name: 'site-a · vip' }])
    expect((await llm.listModels(record.providerId)).map(m => m.id)).toEqual(['mock-reasoner'])

    runtime.dispose()
    expect(llm.listProviders()).toEqual([])
    expect(credentials.refs.get(record.credentialRef)).toBe('sk-xxxx-token-0000000000000001')
  })

  it('purges legacy 0.1.5 llm-pi-ai entries on startup while preserving manual user providers', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const manual = { displayName: 'Manual', api: 'openai-completions', models: [] }
    const legacyOwned = { displayName: 'site-a · vip', api: 'openai-completions', baseURL: 'http://newapi.test/v1', apiKeyEnv: 'NEWAPI_SITE_A_VIP', models: [] }
    const legacyOrphan = { displayName: 'old-site · cheap', api: 'openai-completions', baseURL: 'http://old.test/v1', apiKeyEnv: 'NEWAPI_OLD_SITE_CHEAP', models: [] }
    const { root, settings, profileDir } = await bootCordisHarness({
      'newapi-manual': manual,
      'newapi-site-a-vip': legacyOwned,
      'newapi-old-site-cheap': legacyOrphan,
    })
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    site.groupProviders.vip = {
      group: 'vip', providerId: 'newapi-site-a-vip', credentialRef: 'NEWAPI_SITE_A_VIP',
      enabled: false, tokenStatus: 'missing', createdAt: 1, updatedAt: 1,
    }
    await mkdir(join(profileDir, 'newapi'), { recursive: true })
    await writeFile(join(profileDir, 'newapi', 'sites.json'), JSON.stringify({ version: 1, sites: [site] }))

    await runtime.start()
    expect(settings.user.providers['newapi-site-a-vip']).toBeUndefined()
    expect(settings.user.providers['newapi-old-site-cheap']).toBeUndefined()
    expect(settings.user.providers['newapi-manual']).toBe(manual)
    expect(settings.user.providers['my-gateway']).toBe(userProvider)
    runtime.dispose()
  })

  it('does not resurrect a group provider or credential when unticked during an in-flight sync', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders().map(p => p.id)).toEqual([record.providerId])

    let releaseVerify!: () => void
    let verifyEntered!: () => void
    const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve })
    const verifySeen = new Promise<void>(resolve => { verifyEntered = resolve })
    let armed = true
    remote.hooks.onRequest = async url => {
      if (armed && url.pathname === '/v1/models') {
        armed = false
        verifyEntered()
        await verifyGate
      }
    }

    const syncPromise = runtime.syncSite('site-a')
    await verifySeen
    const disablePromise = runtime.setGroupEnabled('site-a', 'vip', false)
    releaseVerify()

    await syncPromise
    await disablePromise
    expect(runtime.state.sites[0].groupProviders.vip.enabled).toBe(false)
    expect(credentials.refs.get(record.credentialRef)).toBeUndefined()
    expect(llm.listProviders()).toEqual([])
    runtime.dispose()
  })

  it('withdraws provider routes whose inference token fails verification with 401 (invalid)', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders().map(p => p.id)).toEqual([record.providerId])

    remote.state.validKeys.clear()
    remote.behavior.acceptNewKeys = false
    expect((await runtime.syncSite('site-a')).ok).toBe(true)
    expect(record.tokenStatus).toBe('invalid')
    expect(llm.listProviders()).toEqual([])
    runtime.dispose()
  })

  it('unregisters all New API providers and models when the Cordis plugin fiber is disabled', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, settings, profileDir } = await bootCordisHarness()
    const seed = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    seed.attachLlm(root as never)
    const site = siteRow()
    seed.state.sites.push(site)
    seed.catalogs.set(site.id, catalog(site.id))
    await seed.secrets.writePat(site.id, 'nap_test_secret')
    const record = await seed.setGroupEnabled('site-a', 'vip', true)
    expect((await seed.syncSite('site-a')).ok).toBe(true)
    seed.dispose()

    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string; name: string }> } }).llm
    expect(llm.listProviders()).toEqual([])

    const fiber = root.plugin(NewApiPlugin as never, options)
    await vi.waitFor(() => {
      expect(llm.listProviders()).toEqual([{ id: record.providerId, name: 'site-a · vip' }])
    })
    expect(settings.user.providers[record.providerId]).toBeUndefined()

    await fiber.dispose()
    expect(llm.listProviders()).toEqual([])
  })

  it('coexists with host llm-pi-ai built-in keys and keeps host routes untouched on dispose', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness({}, {
      openai: { displayName: 'OpenAI', apiKeyEnv: 'OPENAI_API_KEY' },
    })
    credentials.refs.set('OPENAI_API_KEY', 'sk-host-openai-secret')
    await new Promise(resolve => setTimeout(resolve, 30))

    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))

    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders().map(p => p.id).sort()).toEqual([record.providerId, 'openai'])
    expect(runtime.bridge.foreignProviderIds().has('openai')).toBe(true)

    runtime.dispose()
    expect(llm.listProviders().map(p => p.id)).toEqual(['openai'])
  })

  it('does not resurrect routes when removeSite finishes while reconcileSiteProfiles awaits readGroupToken', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders().map(p => p.id)).toEqual([record.providerId])

    const rawRead = runtime.groupKeys.readGroupToken.bind(runtime.groupKeys)
    let releaseRead!: () => void
    let markReadEntered!: () => void
    const readGate = new Promise<void>(resolve => { releaseRead = resolve })
    const readEntered = new Promise<void>(resolve => { markReadEntered = resolve })
    let armed = true
    runtime.groupKeys.readGroupToken = async (sid, grp) => {
      const value = await rawRead(sid, grp)
      if (armed) {
        armed = false
        markReadEntered()
        await readGate
      }
      return value
    }

    const reconcilePromise = runtime.reconcileSiteProfiles(site)
    await readEntered
    await runtime.removeSite('site-a')
    releaseRead()
    await reconcilePromise

    expect(llm.listProviders()).toEqual([])
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
    runtime.dispose()
  })

  it('does not resurrect routes or mutate currentProfiles when dispose runs during reconcileSiteProfiles readGroupToken', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')
    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm

    const rawRead = runtime.groupKeys.readGroupToken.bind(runtime.groupKeys)
    let releaseRead!: () => void
    let markReadEntered!: () => void
    const readGate = new Promise<void>(resolve => { releaseRead = resolve })
    const readEntered = new Promise<void>(resolve => { markReadEntered = resolve })
    let armed = true
    runtime.groupKeys.readGroupToken = async (sid, grp) => {
      const value = await rawRead(sid, grp)
      if (armed) {
        armed = false
        markReadEntered()
        await readGate
      }
      return value
    }

    const reconcilePromise = runtime.reconcileSiteProfiles(site)
    await readEntered
    runtime.dispose()
    releaseRead()
    await reconcilePromise

    expect(llm.listProviders()).toEqual([])
    expect(runtime.bridge.registeredProfiles()[record.providerId]).toBeUndefined()
  })

  it('aborts setGroupEnabled(true) when unticked during purgeLegacyPiAiProfiles', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, settings, credentials, profileDir } = await bootCordisHarness({
      'newapi-old-site-cheap': {
        displayName: 'old-site · cheap', api: 'openai-completions', baseURL: 'http://old.test/v1', apiKeyEnv: 'NEWAPI_OLD_SITE_CHEAP', models: [],
      },
    })
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    let releasePurge!: () => void
    let markPurgeEntered!: () => void
    const purgeGate = new Promise<void>(resolve => { releasePurge = resolve })
    const purgeEntered = new Promise<void>(resolve => { markPurgeEntered = resolve })
    const baseMutate = settings.mutate
    let armed = true
    settings.mutate = async (ns, ops, expectedRevision) => {
      if (armed) {
        armed = false
        markPurgeEntered()
        await purgeGate
      }
      return baseMutate(ns, ops, expectedRevision)
    }

    const enablePromise = runtime.setGroupEnabled('site-a', 'vip', true)
    await purgeEntered
    const disablePromise = runtime.setGroupEnabled('site-a', 'vip', false)
    releasePurge()

    await enablePromise
    await disablePromise
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(site.groupProviders.vip.enabled).toBe(false)
    expect(remote.state.createCount).toBe(0)
    expect(credentials.refs.size).toBe(0)
    expect(llm.listProviders()).toEqual([])
    runtime.dispose()
  })

  it('cleans up newly created group credentials when removeSite completes during setGroupEnabled(true)', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    let releaseCreate!: () => void
    let markCreateEntered!: () => void
    const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
    const createEntered = new Promise<void>(resolve => { markCreateEntered = resolve })
    let armed = true
    remote.hooks.onRequest = async (url, init) => {
      if (armed && url.pathname === '/api/token/' && init?.method === 'POST') {
        armed = false
        markCreateEntered()
        await createGate
      }
    }

    const enablePromise = runtime.setGroupEnabled('site-a', 'vip', true)
    await createEntered
    const removePromise = runtime.removeSite('site-a')
    releaseCreate()

    await enablePromise
    await removePromise
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders()).toEqual([])
    expect(credentials.refs.size).toBe(0)
    expect(runtime.getStateSnapshot().sites).toEqual([])
    runtime.dispose()
  })

  it('cleans up credentials and preserves clean disabled state if remote token refresh throws after concurrent untick', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    let releaseCreate!: () => void
    let markCreateEntered!: () => void
    const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
    const createEntered = new Promise<void>(resolve => { markCreateEntered = resolve })
    let armed = true
    remote.hooks.onRequest = async (url, init) => {
      if (armed && url.pathname === '/api/token/' && init?.method === 'POST') {
        armed = false
        markCreateEntered()
        await createGate
        throw new Error('simulated remote token creation error')
      }
    }

    const enablePromise = runtime.setGroupEnabled('site-a', 'vip', true)
    await createEntered
    const disablePromise = runtime.setGroupEnabled('site-a', 'vip', false)
    releaseCreate()

    await enablePromise
    await disablePromise
    const record = site.groupProviders.vip
    expect(record.enabled).toBe(false)
    expect(record.lastError).toBeUndefined()
    expect(credentials.refs.get(record.credentialRef)).toBeUndefined()
    runtime.dispose()
  })

  it('does not resurrect an unticked sibling group when multi-group reconcileSiteProfiles resumes', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id, ['vip', 'cheap']))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const vip = await runtime.setGroupEnabled('site-a', 'vip', true)
    const cheap = await runtime.setGroupEnabled('site-a', 'cheap', true)
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(llm.listProviders().map(p => p.id).sort()).toEqual([cheap.providerId, vip.providerId].sort())

    const rawRead = runtime.groupKeys.readGroupToken.bind(runtime.groupKeys)
    let releaseCheapRead!: () => void
    let markCheapEntered!: () => void
    const cheapGate = new Promise<void>(resolve => { releaseCheapRead = resolve })
    const cheapEntered = new Promise<void>(resolve => { markCheapEntered = resolve })
    let armed = true
    runtime.groupKeys.readGroupToken = async (sid, grp) => {
      const value = await rawRead(sid, grp)
      if (armed && grp === 'cheap') {
        armed = false
        markCheapEntered()
        await cheapGate
      }
      return value
    }

    const reconcilePromise = runtime.reconcileSiteProfiles(site)
    await cheapEntered
    const disablePromise = runtime.setGroupEnabled('site-a', 'vip', false)
    await vi.waitFor(() => {
      expect(credentials.refs.get(vip.credentialRef)).toBeUndefined()
    })
    releaseCheapRead()
    await Promise.all([reconcilePromise, disablePromise])

    expect(site.groupProviders.vip.enabled).toBe(false)
    expect(llm.listProviders().map(p => p.id)).toEqual([cheap.providerId])
    expect(runtime.bridge.registeredProfiles()[vip.providerId]).toBeUndefined()
    runtime.dispose()
  })

  it('preserves persisted group credentials when runtime.dispose runs during setGroupEnabled(true) or its failure path', async () => {
    for (const shouldThrow of [false, true]) {
      const remote = fakeNewApi()
      vi.stubGlobal('fetch', remote.fetchImpl)
      const { root, credentials, profileDir } = await bootCordisHarness()
      const stateDir = join(profileDir, 'newapi')
      const runtime = new NewApiRuntime(root as never, options, stateDir)
      runtime.attachLlm(root as never)
      const site = siteRow()
      runtime.state.sites.push(site)
      runtime.catalogs.set(site.id, catalog(site.id))
      await runtime.secrets.writePat(site.id, 'nap_test_secret')

      let releaseVerify!: () => void
      let markVerifyEntered!: () => void
      const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve })
      const verifyEntered = new Promise<void>(resolve => { markVerifyEntered = resolve })
      let armed = true
      if (shouldThrow) {
        const seeded = await runtime.setGroupEnabled('site-a', 'vip', true)
        expect(credentials.refs.get(seeded.credentialRef)).toBeDefined()
        runtime.secrets.readPat = async () => {
          markVerifyEntered()
          await verifyGate
          throw new Error('aborted during dispose')
        }
        const testPromise = runtime.testGroup('site-a', 'vip').catch(() => undefined)
        await verifyEntered
        runtime.dispose()
        releaseVerify()
        await testPromise
        expect(credentials.refs.get(seeded.credentialRef)).toBeDefined()
        continue
      }

      remote.hooks.onRequest = async url => {
        if (armed && url.pathname === '/v1/models') {
          armed = false
          markVerifyEntered()
          await verifyGate
        }
      }

      const enablePromise = runtime.setGroupEnabled('site-a', 'vip', true)
      await verifyEntered
      const refName = site.groupProviders.vip.credentialRef
      expect(credentials.refs.get(refName)).toBeDefined()
      runtime.dispose()
      releaseVerify()
      await enablePromise

      expect(credentials.refs.get(refName)).toBeDefined()
      expect(remote.state.createCount).toBe(1)

      const restarted = new NewApiRuntime(root as never, options, stateDir)

      restarted.attachLlm(root as never)
      await restarted.load()
      restarted.catalogs.set('site-a', catalog('site-a'))
      await restarted.reconcileSiteProfiles(restarted.state.sites[0])
      const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
      expect(llm.listProviders().map(p => p.id)).toEqual([site.groupProviders.vip.providerId])
      restarted.dispose()
    }
  })

  it('skips stale setGroupEnabled(false) credential deletion when superseded by setGroupEnabled(true) during sync', async () => {
    const remote = fakeNewApi()
    vi.stubGlobal('fetch', remote.fetchImpl)
    const { root, credentials, profileDir } = await bootCordisHarness()
    const runtime = new NewApiRuntime(root as never, options, join(profileDir, 'newapi'))
    runtime.attachLlm(root as never)
    const site = siteRow()
    runtime.state.sites.push(site)
    runtime.catalogs.set(site.id, catalog(site.id))
    await runtime.secrets.writePat(site.id, 'nap_test_secret')

    const record = await runtime.setGroupEnabled('site-a', 'vip', true)
    const initialKey = credentials.refs.get(record.credentialRef)
    expect(initialKey).toBeDefined()
    expect(remote.state.createCount).toBe(1)

    let releasePricing!: () => void
    let markPricingEntered!: () => void
    const pricingGate = new Promise<void>(resolve => { releasePricing = resolve })
    const pricingEntered = new Promise<void>(resolve => { markPricingEntered = resolve })
    let armed = true
    remote.hooks.onRequest = async url => {
      if (armed && url.pathname === '/api/pricing') {
        armed = false
        markPricingEntered()
        await pricingGate
      }
    }

    const syncPromise = runtime.syncSite('site-a')
    await pricingEntered
    const disablePromise = runtime.setGroupEnabled('site-a', 'vip', false)
    const reenablePromise = runtime.setGroupEnabled('site-a', 'vip', true)
    releasePricing()

    await Promise.all([syncPromise, disablePromise, reenablePromise])
    const llm = (root as unknown as { llm: { listProviders(): Array<{ id: string }> } }).llm
    expect(site.groupProviders.vip.enabled).toBe(true)
    expect(credentials.calls.unset).toBe(0)
    expect(credentials.refs.get(record.credentialRef)).toBe(initialKey)
    expect(remote.state.createCount).toBe(1)
    expect(llm.listProviders().map(p => p.id)).toEqual([record.providerId])
    runtime.dispose()
  })
})
