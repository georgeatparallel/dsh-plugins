import { describe, expect, it, vi } from 'vitest'
import { buildPiAiProviderProfile, createGroupProviderRecord, pickerPriceBadge } from './pi-ai-profiles.js'
import { PiAiAdapterBridge } from './pi-ai-bridge.js'
import { isLegacyGeneratedPiAiProfile, PiAiSettingsWriter, planProfileMutations } from './pi-ai-settings.js'
import type { MergedModelCatalogItem, NewapiSite, StoredGroupProvider } from '../protocol.js'
import { buildMergedCatalog } from './sync-engine.js'

function model(over: Partial<MergedModelCatalogItem>): MergedModelCatalogItem {
  return {
    siteId: 'site-a', providerId: 'newapi-site-a', bareModel: 'mock-gpt', displayName: 'mock-gpt', supportedEndpointTypes: ['openai'],
    contextWindow: 128000, maxOutputTokens: 8192, inputModalities: ['text'], toolCall: true, reasoning: false, reasoningEfforts: [], metadataSource: 'default',
    groups: [{ group: 'vip', description: 'VIP', groupRatio: 0.5, quotaType: 0, inputUsdPer1M: 1, outputUsdPer1M: 2, badgeLabel: 'vip · 0.5x · $1/$2' }],
    ...over,
  } as MergedModelCatalogItem
}
function site(): NewapiSite {
  return { id: 'site-a', providerId: 'newapi-site-a', baseUrl: 'http://manage.test', relayBaseUrl: 'http://relay.test', userId: '1', alias: 'Site A', enabled: true, disabledModels: [], modelMeta: {}, groupProviders: {}, createdAt: 1, updatedAt: 1 }
}
function group(group = 'vip'): StoredGroupProvider {
  return { group, providerId: `newapi-site-a-${group}`, credentialRef: `NEWAPI_SITE_A_${group.toUpperCase()}`, enabled: true, tokenStatus: 'ready', createdAt: 1, updatedAt: 1 }
}

describe('pi-ai profile generation', () => {
  it('builds priced relay-backed profiles and maps reasoning efforts identically', () => {
    const rows = [
      model({ bareModel: 'mock-gpt' }),
      model({ bareModel: 'mock-reasoner', reasoning: true, reasoningEfforts: ['low', 'high'] }),
      model({ bareModel: 'other-group', groups: [{ group: 'cheap', description: '', groupRatio: 1, quotaType: 0, badgeLabel: '' }] }),
    ]
    const profile = buildPiAiProviderProfile({ site: site(), group: group(), models: rows })
    expect(profile).toMatchObject({
      displayName: 'Site A · vip', api: 'openai-completions', baseURL: 'http://relay.test/v1', apiKeyEnv: 'NEWAPI_SITE_A_VIP',
    })
    expect(profile?.models).toEqual([
      expect.objectContaining({ id: 'mock-gpt', name: 'mock-gpt · $1.0/$2.0', input: ['text'], reasoningEfforts: false, maxTokens: 8192 }),
      expect.objectContaining({ id: 'mock-reasoner', reasoningEfforts: { low: 'low', high: 'high' } }),
    ])
    const named = model({ bareModel: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' })
    expect(buildPiAiProviderProfile({ site: site(), group: group(), models: [named] })?.models[0]).toMatchObject({
      id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol · $1.0/$2.0',
    })
    expect(profile).not.toHaveProperty('compat')
    const aliasless = { ...site(), alias: undefined, baseUrl: 'http://gateway.example.com' }
    expect(buildPiAiProviderProfile({ site: aliasless, group: group(), models: rows })?.displayName).toBe('gateway.example.com · vip')
  })

  it('creates stable lowercase ids and unique credential refs for slug collisions', () => {
    const first = createGroupProviderRecord('site-a', 'vip+one', [])
    const second = createGroupProviderRecord('site-a', 'vip_one', [first])
    expect(first.providerId).toMatch(/^newapi-site-a-vip-one$/)
    expect(first.credentialRef).toBe('NEWAPI_SITE_A_VIP_ONE')
    expect(second.providerId).not.toBe(first.providerId)
    expect(second.credentialRef).not.toBe(first.credentialRef)
    expect(second.providerId).toMatch(/^[a-z0-9-]+$/)
    expect(second.credentialRef).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/)
  })

  it('separates cross-site collisions created by concatenated slugs', () => {
    const first = createGroupProviderRecord('my-api', 'vip', [])
    const second = createGroupProviderRecord('my', 'api-vip', [first])
    expect(first.providerId).toBe('newapi-my-api-vip')
    expect(first.credentialRef).toBe('NEWAPI_MY_API_VIP')
    expect(second.providerId).not.toBe(first.providerId)
    expect(second.credentialRef).not.toBe(first.credentialRef)
  })

  it('excludes Responses-only models from generated providers', () => {
    const row = (model_name: string, supported_endpoint_types: string[]) => ({
      model_name, quota_type: 0, model_ratio: 1, completion_ratio: 1, model_price: 0,
      enable_groups: ['vip'], supported_endpoint_types,
    })
    const merged = buildMergedCatalog({
      siteId: 'site-a', providerId: 'newapi-site-a', userDefaultGroup: 'default', userGroups: { vip: { desc: 'VIP', ratio: 1 } },
      pricing: { data: [row('chat-model', ['openai', 'openai-response']), row('responses-only', ['openai-response'])], group_ratio: { vip: 1 }, usable_group: { vip: 'VIP' } } as never,
    })
    const profile = buildPiAiProviderProfile({ site: site(), group: group(), models: merged.models })
    expect(merged.models.map(row => row.bareModel)).toEqual(['chat-model'])
    expect(profile?.models.map(row => row.id)).toEqual(['chat-model'])
  })

  it('shortens pricing badges for picker rows', () => {
    expect(pickerPriceBadge({ group: 'vip', description: '', groupRatio: 1, quotaType: 0, inputUsdPer1M: 1.5, outputUsdPer1M: 3, badgeLabel: '' })).toBe('$1.50/$3.0')
    expect(pickerPriceBadge({ group: 'vip', description: '', groupRatio: 1, quotaType: 1, perCallUsd: 0.02, badgeLabel: '' })).toBe('$0.02/call')
    expect(pickerPriceBadge({ group: 'free', description: '', groupRatio: 0, quotaType: 0, inputUsdPer1M: 0, outputUsdPer1M: 0, badgeLabel: '' })).toBe('$0')
    expect(pickerPriceBadge({ group: 'free', description: '', groupRatio: 1, quotaType: 1, perCallUsd: 0, badgeLabel: '' })).toBe('$0/call')
    expect(pickerPriceBadge({ group: 'flex', description: '', groupRatio: 1, quotaType: 0, badgeLabel: '' })).toBe('No fixed price')
    expect(pickerPriceBadge({ group: 'partial', description: '', groupRatio: 0.5, quotaType: 0, inputUsdPer1M: 0.45, badgeLabel: '' })).toBe('$0.45/—')
    expect(pickerPriceBadge({ group: 'free', description: '', groupRatio: 0, quotaType: 0, badgeLabel: '' })).toBe('$0')
    expect(pickerPriceBadge({ group: 'free', description: '', groupRatio: 0, quotaType: 1, badgeLabel: '' })).toBe('$0/call')
  })

  it('does not badge missing raw rates as free, and keeps a tiny per-call rate visible', () => {
    const merged = buildMergedCatalog({
      siteId: 'site-a', providerId: 'newapi-site-a', userDefaultGroup: 'default',
      userGroups: { vip: { desc: 'VIP', ratio: 1 }, micro: { desc: 'Micro', ratio: 0.001 } },
      pricing: {
        data: [
          { model_name: 'call-undisclosed', quota_type: 1, enable_groups: ['vip'], supported_endpoint_types: ['openai'] },
          { model_name: 'token-undisclosed', quota_type: 0, enable_groups: ['vip'], supported_endpoint_types: ['openai'] },
          { model_name: 'tiny-call', quota_type: 1, model_price: 0.02, enable_groups: ['micro'], supported_endpoint_types: ['openai'] },
          { model_name: 'zero-call', quota_type: 1, model_price: 0, enable_groups: ['vip'], supported_endpoint_types: ['openai'] },
        ],
        group_ratio: { vip: 1, micro: 0.001 }, usable_group: { vip: 'VIP', micro: 'Micro' },
      } as never,
    })
    const profile = buildPiAiProviderProfile({ site: site(), group: group(), models: merged.models })
    const byId = Object.fromEntries((profile?.models ?? []).map(row => [row.id, row.name]))
    expect(byId['call-undisclosed']).toBe('call-undisclosed · No fixed price')
    expect(byId['token-undisclosed']).toBe('token-undisclosed · No fixed price')
    expect(byId['zero-call']).toBe('zero-call · $0/call')
    const tiny = buildPiAiProviderProfile({
      site: site(),
      group: group('micro'),
      models: merged.models,
    })
    expect(tiny?.models.find(row => row.id === 'tiny-call')?.name).toBe('tiny-call · $0.00002/call')
  })

  it('disambiguates same-price gateway ids that share a display name', () => {
    const pricing = { group: 'vip', description: 'VIP', groupRatio: 1, quotaType: 0 as const, inputUsdPer1M: 1.5, outputUsdPer1M: 3, badgeLabel: '' }
    const profile = buildPiAiProviderProfile({
      site: site(), group: group(),
      models: [
        model({ bareModel: 'gpt-5', displayName: 'GPT-5', groups: [pricing] }),
        model({ bareModel: 'openai/gpt-5', displayName: 'GPT-5', groups: [pricing] }),
      ],
    })
    expect(profile?.models.map(row => row.id)).toEqual(['gpt-5', 'openai/gpt-5'])
    expect(profile?.models.map(row => row.name)).toEqual([
      'GPT-5 (gpt-5) · $1.50/$3.0',
      'GPT-5 (openai/gpt-5) · $1.50/$3.0',
    ])
  })
})

describe('pi-ai settings mutation planning', () => {
  const owned = ['newapi-site-a-vip']
  const desiredValue = buildPiAiProviderProfile({ site: site(), group: group(), models: [model({})] })!
  it('touches only owned keys, writes diffs, and unsets owned removals', () => {
    const userLayer = { providers: { 'user-owned': { displayName: 'keep' }, 'newapi-site-a-vip': { ...desiredValue, displayName: 'hand edited' }, 'newapi-site-a-cheap': { displayName: 'old' } } }
    const ops = planProfileMutations({ userLayer, desired: new Map([[owned[0], desiredValue]]), ownedProviderIds: owned })
    expect(ops).toEqual([{ op: 'set', path: ['providers', 'newapi-site-a-vip'], value: desiredValue }])
    expect(JSON.stringify(ops)).not.toContain('user-owned')
    expect(JSON.stringify(ops)).not.toContain('newapi-site-a-cheap')
  })
  it('makes no write when the generated value is unchanged', () => {
    expect(planProfileMutations({ userLayer: { providers: { [owned[0]]: desiredValue } }, desired: new Map([[owned[0], desiredValue]]), ownedProviderIds: owned })).toEqual([])
  })
  it('plans unset when an owned provider is disabled', () => {
    expect(planProfileMutations({ userLayer: { providers: { [owned[0]]: desiredValue } }, desired: new Map([[owned[0], undefined]]), ownedProviderIds: owned })).toEqual([{ op: 'unset', path: ['providers', owned[0]] }])
  })

  it('retries once after a revision conflict', async () => {
    let revision = 1
    let calls = 0
    const settings = {
      describe: () => [{ ns: 'llm-pi-ai', revision, user: { providers: {} }, value: { providers: {} } }],
      async mutate() { calls += 1; if (calls === 1) { revision = 2; throw Object.assign(new Error('changed since it was read'), { code: 'SETTINGS_CONFLICT' }) } },
    }
    const writer = new PiAiSettingsWriter(settings as never)
    const result = await writer.apply({ desired: new Map([[owned[0], desiredValue]]), ownedProviderIds: owned })
    expect(result).toMatchObject({ available: true, changed: true, ops: 1 })
    expect(calls).toBe(2)
  })
  it('identifies legacy 0.1.5 generated profiles while leaving manual custom providers intact', () => {
    expect(isLegacyGeneratedPiAiProfile('newapi-site-a-vip', desiredValue)).toBe(true)
    expect(isLegacyGeneratedPiAiProfile('newapi-custom', {
      displayName: 'NewAPI · Custom', api: 'openai-completions', apiKeyEnv: 'NEWAPI_CUSTOM_API_KEY', models: [],
    })).toBe(false)
    expect(isLegacyGeneratedPiAiProfile('newapi-manual', {
      displayName: 'Manual', api: 'openai-completions', models: [],
    })).toBe(false)
    expect(isLegacyGeneratedPiAiProfile('my-gateway', desiredValue)).toBe(false)
  })
})

describe('pi-ai adapter bridge isolation', () => {
  it('registers only owned routes and limits credentials resolution to owned apiKeyEnv refs', async () => {
    const registered: string[][] = []
    const bridge = new PiAiAdapterBridge()
    const creds = new Map([
      ['OPENAI_API_KEY', 'sk-host-openai'],
      ['NEWAPI_SITE_A_VIP', 'sk-owned-vip'],
    ])
    const resolveCalls: string[] = []
    let capturedLlm: { registerAdapter(routes: string[], adapter: unknown): { (): void; replace(next: string[]): void } } | undefined
    const active = new Map<string, string>()
    const piAiProviders = {
      register(id: string, profile: { displayName?: string }) {
        active.set(id, profile.displayName ?? id)
        registered.push([id])
        return Object.assign(() => { active.delete(id); registered.push([]) }, {
          replace(next: { displayName?: string }) { active.set(id, next.displayName ?? id) },
        })
      },
    }
    const scopeCtx = {
      get: (key: string) => {
        if (key === 'piAiProviders') return piAiProviders
        if (key === 'credentials') {
          return {
            resolve: async (ref: string) => {
              resolveCalls.push(ref)
              const value = creds.get(ref)
              return value ? { value } : undefined
            },
          }
        }
        return undefined
      },
    }
    const hostLlm = {
      listProviders: () => [{ id: 'openai', name: 'OpenAI' }, ...([...active].map(([id, name]) => ({ id, name })))],
      registerAdapter: () => { throw new Error('native provider rows replace the synthetic adapter') },
    }
    capturedLlm = hostLlm
    bridge.attach(scopeCtx as never, capturedLlm)
    const desiredValue = buildPiAiProviderProfile({ site: site(), group: group(), models: [model({})] })!
    bridge.apply({ desired: new Map([['newapi-site-a-vip', desiredValue]]), ownedProviderIds: ['newapi-site-a-vip'] })

    expect(registered.at(-1)).toEqual(['newapi-site-a-vip'])
    expect(bridge.foreignProviderIds().has('openai')).toBe(true)
    expect(bridge.foreignProviderIds().has('newapi-site-a-vip')).toBe(false)
    expect(resolveCalls).toEqual([])
    bridge.dispose()
    expect(registered.at(-1)).toEqual([])
  })
})


describe('pi-ai scoped provider registration (RC1)', () => {
  const profile = buildPiAiProviderProfile({ site: site(), group: group(), models: [model({})] })!
  const own = 'newapi-site-a-vip'
  const other = 'outside'
  const set = (id: string, next: typeof profile | undefined) => ({
    desired: new Map([[id, next]]), ownedProviderIds: [id],
  })
  function harness() {
    const active = new Map([[other, { ...profile, displayName: 'Outside', apiKeyEnv: 'OUTSIDE_REF' }]])
    const replace = vi.fn((id: string, next: typeof profile) => { active.set(id, next) })
    const register = vi.fn((id: string, next: typeof profile) => {
      active.set(id, next)
      return Object.assign(() => { active.delete(id) }, { replace: (row: typeof profile) => replace(id, row) })
    })
    const credentials = { resolve: vi.fn() }
    const lookup = vi.fn((key: string) => key === 'piAiProviders' ? { register } : key === 'credentials' ? credentials : undefined)
    const scope = { get: lookup }
    const llm = {
      registerAdapter: vi.fn(() => { throw new Error('Synthetic adapter must not be called') }),
      listProviders: () => [...active].map(([id, next]) => ({ id, name: next.displayName ?? id })),
    }
    return { active, replace, register, credentials, lookup, scope, llm }
  }

  it('replays on attach, updates in place, removes owned routes, and never resolves credentials in the bridge', () => {
    const h = harness()
    const bridge = new PiAiAdapterBridge()
    expect(bridge.apply(set(own, profile))).toEqual({ available: false, changed: true, ops: 1 })
    const detach = bridge.attach(h.scope as never, h.llm)
    expect(h.register).toHaveBeenCalledOnce()
    expect(h.register).toHaveBeenCalledWith(own, expect.objectContaining({ apiKeyEnv: 'NEWAPI_SITE_A_VIP' }))
    expect(h.llm.registerAdapter).not.toHaveBeenCalled()
    expect(h.lookup).not.toHaveBeenCalledWith('credentials')
    expect(h.credentials.resolve).not.toHaveBeenCalled()
    expect(bridge.foreignProviderIds()).toEqual(new Set([other]))
    expect(bridge.apply(set(own, { ...profile }))).toEqual({ available: true, changed: false, ops: 0 })
    const renamed = { ...profile, displayName: 'New name' }
    expect(bridge.apply(set(own, renamed))).toEqual({ available: true, changed: true, ops: 1 })
    expect(h.replace).toHaveBeenCalledExactlyOnceWith(own, renamed)
    expect(bridge.apply(set(own, undefined))).toEqual({ available: true, changed: true, ops: 1 })
    expect(h.active.has(own)).toBe(false)
    expect(h.active.get(other)?.apiKeyEnv).toBe('OUTSIDE_REF')
    detach()
    expect(bridge.available).toBe(false)
  })

  it('rejects a colliding route, undoes earlier changes and never withdraws a foreign registration', () => {
    const h = harness()
    const bridge = new PiAiAdapterBridge()
    bridge.attach(h.scope as never, h.llm)
    bridge.apply(set(own, profile))
    const next = { ...profile, displayName: 'New name' }
    const fresh = 'newapi-fresh'
    expect(() => bridge.apply({
      desired: new Map([[own, next], [fresh, next], [other, next]]), ownedProviderIds: [own, fresh, other],
    })).toThrow('already owned by another provider')
    expect(h.active.get(own)).toEqual(profile)
    expect(h.active.has(fresh)).toBe(false)
    expect(h.active.get(other)?.displayName).toBe('Outside')
    expect(h.register.mock.calls.map(([id]) => id)).not.toContain(other)
    expect(bridge.registeredProfiles()).toEqual({ [own]: profile })
  })

  it('skips a colliding staged route without detaching or rolling back other routes', () => {
    const h = harness()
    const bridge = new PiAiAdapterBridge()
    const warn = vi.fn()
    const fresh = 'newapi-fresh'
    bridge.apply(set(own, profile))
    bridge.apply(set(other, profile))
    bridge.apply(set(fresh, profile))

    const detach = bridge.attach({ ...h.scope, logger: { warn } } as never, h.llm)

    expect(bridge.available).toBe(true)
    expect(bridge.registeredProfiles()).toEqual({ [own]: profile, [fresh]: profile })
    expect(h.register.mock.calls.map(([id]) => id)).toEqual([own, fresh])
    expect(h.active.get(other)?.displayName).toBe('Outside')
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'dsh-newapi', 'failed to replay provider route', other, expect.any(Error),
    )
    expect(bridge.apply(set(other, undefined))).toEqual({ available: true, changed: false, ops: 0 })
    const renamed = { ...profile, displayName: 'New name' }
    expect(bridge.apply(set(own, renamed))).toEqual({ available: true, changed: true, ops: 1 })
    expect(h.active.get(own)).toEqual(renamed)
    detach()
    expect([...h.active.keys()]).toEqual([other])
  })

  it('does not let an obsolete disposer detach a newer fiber using the same LLM service', () => {
    const h = harness()
    const bridge = new PiAiAdapterBridge()
    bridge.apply(set(own, profile))
    const first = bridge.attach(h.scope as never, h.llm)
    const second = bridge.attach(h.scope as never, h.llm)
    first()
    expect(h.active.has(own)).toBe(true)
    second()
    expect(h.active.has(own)).toBe(false)
    expect(h.active.has(other)).toBe(true)
  })
})
