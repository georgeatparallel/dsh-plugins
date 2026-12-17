import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { registerBuiltins } from './builtins.ts'
import { searchProviderInfo, usesBundledPricing } from './provider-info.ts'
import { WebSearchManager } from './manager.ts'
import { defaultSettings, type WebSettings } from './contracts.ts'

const fixtures: WebSearchManager[] = []
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(manager => manager.dispose()))
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('builtin web providers', () => {
  it('registers keyless search engines plus DeepSeek, Exa, and hidden HTTP fetch', async () => {
    vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', undefined)
    vi.stubEnv('DSH_WEB_FETCH_PROVIDER', undefined)
    const web = new WebRuntime(new Context(), { searchProvider: { get: () => undefined }, fetchProvider: { get: () => undefined } } as never)
    const keys = new Map([['DEEPSEEK_API_KEY', 'fixture-deepseek-secret']])
    const manager = new WebSearchManager({
      web, save: async (_settings: WebSettings) => {},
      resolveCredential: async ref => keys.get(ref),
    })
    fixtures.push(manager)
    const off = registerBuiltins(web, { settings: () => manager.status().settings, resolveCredential: async ref => keys.get(ref) })
    await manager.refresh()
    const providers = manager.status().providers
    expect(providers.map(row => `${row.kind}:${row.id}`).sort()).toEqual([
      'fetch:firecrawl', 'fetch:http-managed', 'fetch:jina',
      'search:bocha', 'search:brave', 'search:ddg', 'search:deepseek-managed',
      'search:exa', 'search:firecrawl', 'search:linkup', 'search:parallel-keyless', 'search:perplexity', 'search:serper', 'search:tavily', 'search:you', 'search:zhipu',
    ])
    expect(providers.find(row => row.id === 'ddg')).toMatchObject({
      kind: 'search', billing: 'none', configured: true, label: 'DuckDuckGo',
    })
    expect(providers.find(row => row.id === 'deepseek-managed')).toMatchObject({
      credentialRef: 'DEEPSEEK_API_KEY', credentialShared: true, credentialHint: '与模型设置共用 Key',
      billing: 'model-and-tools', configured: true,
    })
    expect(providers.find(row => row.id === 'http-managed')).toMatchObject({
      kind: 'fetch', configured: true, billing: 'none',
    })
    expect(manager.status().settings).toMatchObject({ searchOrder: ['ddg'], fetchOrder: ['http-managed'] })
    for (const id of ['perplexity', 'you', 'linkup', 'zhipu', 'firecrawl']) {
      expect(providers.filter(row => row.id === id).every(row => !row.configured && row.billing === 'request')).toBe(true)
    }
    expect(providers.filter(row => row.id === 'firecrawl')).toHaveLength(2)
    expect(providers.filter(row => row.id === 'firecrawl').every(row => row.credentialShared && row.credentialRef === 'DSH_EDITOR_WEB_FIRECRAWL_API_KEY')).toBe(true)
    off()
    expect(manager.status().providers).toHaveLength(0)
  })
})


describe('integrated Tavily configuration compatibility', () => {
  it.each([true, false])('retains existing credentials, order, endpoint and enabled=%s', async searchEnabled => {
    vi.stubEnv('DSH_WEB_SEARCH_PROVIDER', undefined)
    vi.stubEnv('DSH_WEB_FETCH_PROVIDER', undefined)
    const transport = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ results: [{ url: 'https://example.com/tavily', title: 'Existing configuration' }] }))
    vi.stubGlobal('fetch', transport)
    const initial: WebSettings = { ...defaultSettings(), revision: 7, searchEnabled,
      searchProvider: 'tavily', searchOrder: ['tavily', 'ddg'], endpoints: { 'search:tavily': 'https://search.example.org/tavily' } }
    const original = structuredClone(initial)
    const save = vi.fn(async () => {})
    const resolveCredential = vi.fn(async (ref: string) => ref === 'DSH_EDITOR_WEB_TAVILY_API_KEY' ? 'existing-fixture-key' : undefined)
    const web = new WebRuntime(new Context(), { searchProvider: { get: () => undefined }, fetchProvider: { get: () => undefined } } as never)
    const manager = new WebSearchManager({ web, initial, save, resolveCredential })
    fixtures.push(manager)
    const off = registerBuiltins(web, { settings: () => manager.status().settings, resolveCredential })
    await manager.refresh()
    expect(manager.status().providers.filter(row => row.id === 'tavily')).toHaveLength(1)
    expect(manager.status().providers.find(row => row.id === 'tavily')).toMatchObject({
      configured: true, credentialRef: 'DSH_EDITOR_WEB_TAVILY_API_KEY', baseURL: initial.endpoints['search:tavily'],
    })
    expect(manager.status().settings).toEqual({ ...original, fetchProvider: 'http-managed', fetchOrder: ['http-managed'] })
    expect(initial).toEqual(original)
    expect(save).not.toHaveBeenCalled()
    if (searchEnabled) {
      const result = await web.search({ query: 'existing Tavily setup' })
      expect(result.sources[0]?.url).toBe('https://example.com/tavily')
      expect(transport).toHaveBeenCalledOnce()
      expect(transport.mock.calls[0]?.[0]).toBe('https://search.example.org/tavily/search')
      expect(transport.mock.calls[0]?.[1]).toMatchObject({ headers: { authorization: 'Bearer existing-fixture-key' } })
    } else {
      await expect(web.search({ query: 'do not activate search' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
      expect(transport).not.toHaveBeenCalled()
    }
    off()
    expect(manager.status().providers).toHaveLength(0)
  })
})

it('keeps the standalone Parallel selection and routes keyless searches through the chosen mode', async () => {
  const web = new WebRuntime(new Context(), { searchProvider: { get: () => undefined }, fetchProvider: { get: () => undefined } } as never)
  const standalone = vi.fn(async () => ({ sources: [{ url: 'https://example.org/plugin' }], truncated: false }))
  web.registerSearchProvider({ id: 'parallel', available: () => true, search: standalone })
  const backup = vi.fn(async () => ({ sources: [{ url: 'https://example.org/backup' }], truncated: false }))
  web.registerSearchProvider({ id: 'ddg', available: () => true, search: backup })
  const transport = vi.fn(async () => Response.json({
    jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [{ url: 'https://example.org/mcp' }] } },
  }))
  vi.stubGlobal('fetch', transport)
  const initial = { ...defaultSettings(), searchOrder: ['parallel'], searchProvider: 'parallel' }
  const resolveCredential = async () => undefined
  const manager = new WebSearchManager({ web, initial, save: async () => {}, resolveCredential })
  fixtures.push(manager)
  const off = registerBuiltins(web, { settings: () => manager.status().settings, resolveCredential })
  await manager.refresh()
  const row = manager.status().providers.find(p => p.id === 'parallel-keyless')!
  expect(row).toMatchObject({ configured: true, billing: 'none', configurationOwned: true })
  expect(row.credentialRef).toBeUndefined()
  expect(searchProviderInfo(row, 'en').description).toContain('without an API key')
  expect(searchProviderInfo(row, 'zh').pricing).toContain('免费')
  expect(usesBundledPricing(row)).toBe(false)
  const request = { query: 'documentation' }
  await web.search(request)
  expect(standalone).toHaveBeenCalledOnce()
  expect(transport).not.toHaveBeenCalled()

  const select = async (searchMode: WebSettings['searchMode']) => {
    const { revision, ...settings } = manager.status().settings
    await manager.update({ ...settings, searchMode, searchOrder: ['parallel-keyless', 'parallel', 'ddg'],
      multiSourceOptIn: ['search:parallel'] }, revision)
  }
  await select('single')
  expect((await web.search(request)).sources.map(s => s.url)).toEqual(['https://example.org/mcp'])
  expect(backup).not.toHaveBeenCalled()
  await select('fusion')
  expect((await web.search(request)).sources.map(s => s.url)).toEqual(['https://example.org/mcp', 'https://example.org/backup'])
  expect(standalone).toHaveBeenCalledOnce()
  await select('failover')
  transport.mockResolvedValueOnce(new Response(null, { status: 429 }))
  expect((await web.search(request)).sources[0]?.url).toBe('https://example.org/plugin')
  expect(transport).toHaveBeenCalledTimes(3)
  expect(manager.status().providers.find(p => p.id === 'parallel-keyless')?.failures).toBe(1)
  off()
})
