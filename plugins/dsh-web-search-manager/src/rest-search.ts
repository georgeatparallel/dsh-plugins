import { WebError, type WebSearchProvider, type WebSearchRequest, type WebSearchResult, type WebSearchSource } from '@deepseek-ai/dsh-web'
import { httpsEndpoint, readJSON, record, sourceFrom } from './http-json.ts'
import { HttpStatusError, providerError } from './provider-error.ts'

export interface RestSearchOptions { apiKey: string; baseURL?: string; fetch?: typeof fetch }

type RestSpec = {
  id: string
  fallback: string
  path: string
  method: 'GET' | 'POST'
  /** Extra cap on the trimmed query. The shared 4000-character request limit still applies. */
  maxQueryLength?: number
  headers(apiKey: string): Record<string, string>
  query?: (request: { query: string; count: number }) => Record<string, string>
  body?: (request: { query: string; count: number }) => unknown
  parse(payload: unknown): WebSearchSource[]
}

function createRestSearch(spec: RestSpec): new (options: RestSearchOptions) => WebSearchProvider {
  return class implements WebSearchProvider {
    readonly id = spec.id
    constructor(private readonly options: RestSearchOptions) {}
    available(): boolean {
      try { httpsEndpoint(this.options.baseURL ?? spec.fallback, spec.path); return Boolean(this.options.apiKey.trim()) }
      catch { return false }
    }
    async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
      if (!this.available()) throw new WebError(`${spec.id} 配置不可用。`, 'WEB_CREDENTIAL_MISSING')
      if (!request.query?.trim() || request.query.length > 4000) throw new WebError('查询无效。', 'WEB_INVALID_REQUEST')
      const count = request.maxResults ?? 5
      if (!Number.isInteger(count) || count < 1 || count > 20) throw new WebError('结果数须为 1 至 20。', 'WEB_INVALID_REQUEST')
      const query = request.query.trim()
      if (spec.maxQueryLength !== undefined && query.length > spec.maxQueryLength) throw new WebError('查询无效。', 'WEB_INVALID_REQUEST')
      try {
        signal?.throwIfAborted()
        const url = new URL(httpsEndpoint(this.options.baseURL ?? spec.fallback, spec.path))
        for (const [key, value] of Object.entries(spec.query?.({ query, count }) ?? {})) url.searchParams.set(key, value)
        const response = await (this.options.fetch ?? fetch)(url, {
          method: spec.method, redirect: 'error', signal,
          headers: { accept: 'application/json', ...spec.headers(this.options.apiKey) },
          ...(spec.body ? { body: JSON.stringify(spec.body({ query, count })) } : {}),
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          throw new HttpStatusError(response.status)
        }
        const sources = spec.parse(await readJSON(response, signal))
        return { sources: sources.slice(0, count), truncated: sources.length > count }
      } catch (error) {
        if (signal?.aborted) throw new WebError('搜索已取消。', 'WEB_ABORTED')
        throw providerError(error, [this.options.apiKey])
      }
    }
  }
}

// https://docs.exa.ai/reference/search
// Highlights are the only portable snippet field; entries without one are dropped.
export const ExaSearchProvider = createRestSearch({
  id: 'exa', fallback: 'https://api.exa.ai', path: '/search', method: 'POST',
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ query, type: 'auto', numResults: count, contents: { highlights: true } }),
  parse(payload) {
    const results = record(payload)?.results
    if (!Array.isArray(results)) throw new Error('Exa returned no results array.')
    return results.flatMap(raw => {
      const row = record(raw)
      const highlights = Array.isArray(row?.highlights) ? row.highlights : []
      const snippet = highlights.find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      if (!row || snippet === undefined) return []
      const source = sourceFrom({ ...row, snippet }, 'url', 'title', 'snippet')
      if (!source) return []
      const published = publishedAt(row.publishedDate)
      return [{ ...source, ...(published ? { publishedAt: published } : {}) }]
    })
  },
})

export const BraveSearchProvider = createRestSearch({
  id: 'brave', fallback: 'https://api.search.brave.com', path: '/res/v1/web/search', method: 'GET',
  headers: apiKey => ({ 'x-subscription-token': apiKey }),
  query: ({ query, count }) => ({ q: query, count: String(count) }),
  parse(payload) {
    const results = record(record(payload)?.web)?.results
    return Array.isArray(results) ? results.flatMap(row => sourceFrom(row, 'url', 'title', 'description') ?? []) : []
  },
})

export const BochaSearchProvider = createRestSearch({
  id: 'bocha', fallback: 'https://api.bochaai.com', path: '/v1/web-search', method: 'POST',
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ query, count, freshness: 'noLimit', summary: false }),
  parse(payload) {
    const pages = record(record(record(payload)?.data)?.webPages)?.value
      ?? record(record(payload)?.webPages)?.value
    return Array.isArray(pages) ? pages.flatMap(row => sourceFrom(row, 'url', 'name', 'snippet') ?? []) : []
  },
})

export const SerperSearchProvider = createRestSearch({
  id: 'serper', fallback: 'https://google.serper.dev', path: '/search', method: 'POST',
  headers: apiKey => ({ 'x-api-key': apiKey, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ q: query, num: count }),
  parse(payload) {
    const organic = record(payload)?.organic
    return Array.isArray(organic) ? organic.flatMap(row => sourceFrom(row, 'link', 'title', 'snippet') ?? []) : []
  },
})

// Official Search APIs return sources directly; no model-generated answer or paid extraction is requested.
// https://docs.perplexity.ai/api-reference/search-post
export const PerplexitySearchProvider = createRestSearch({
  id: 'perplexity', fallback: 'https://api.perplexity.ai', path: '/search', method: 'POST',
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ query, max_results: count, search_type: 'web' }),
  parse(payload) {
    const results = record(payload)?.results
    if (!Array.isArray(results)) throw new Error('Perplexity returned no results array.')
    return results.flatMap(row => sourceFrom(row, 'url', 'title', 'snippet') ?? [])
  },
})

// https://you.com/docs/api-reference/search/v1-search
export const YouSearchProvider = createRestSearch({
  id: 'you', fallback: 'https://ydc-index.io', path: '/v1/search', method: 'POST',
  headers: apiKey => ({ 'x-api-key': apiKey, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ query, count }),
  parse(payload) {
    const results = record(record(payload)?.results)
    if (!results || (!Array.isArray(results.web) && !Array.isArray(results.news))) throw new Error('You.com returned no search results arrays.')
    const rows = [...(Array.isArray(results.web) ? results.web : []), ...(Array.isArray(results.news) ? results.news : [])]
    const seen = new Set<string>()
    return rows.flatMap(raw => {
      const row = record(raw)
      const snippets = Array.isArray(row?.snippets) ? row.snippets.filter((value): value is string => typeof value === 'string').join('\n') : ''
      const source = sourceFrom({ ...row, snippet: snippets || row?.description }, 'url', 'title', 'snippet')
      if (!source || seen.has(source.url)) return []
      seen.add(source.url)
      return [source]
    })
  },
})

function publishedAt(value: unknown): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}

// https://docs.linkup.so/pages/documentation/endpoints/search/reference
// fast + searchResults only: no sourced answer, structured extraction, or deep search.
export const LinkupSearchProvider = createRestSearch({
  id: 'linkup', fallback: 'https://api.linkup.so', path: '/v1/search', method: 'POST',
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ q: query, depth: 'fast', outputType: 'searchResults', maxResults: count, includeImages: false }),
  parse(payload) {
    const results = record(payload)?.results
    if (!Array.isArray(results)) throw new Error('Linkup returned no results array.')
    const seen = new Set<string>()
    return results.flatMap(raw => {
      const row = record(raw)
      if (!row || row.type === 'image') return []
      const source = sourceFrom({ url: row.url, title: row.name, snippet: row.content }, 'url', 'title', 'snippet')
      if (!source || seen.has(source.url)) return []
      seen.add(source.url)
      const published = publishedAt(row.publishedAt)
      return [{ ...source, ...(published ? { publishedAt: published } : {}) }]
    })
  },
})

// https://docs.bigmodel.cn/api-reference/工具-api/网络搜索
// search_std only. search_query is capped at 70 characters and is not truncated.
export const ZhipuSearchProvider = createRestSearch({
  id: 'zhipu', fallback: 'https://open.bigmodel.cn', path: '/api/paas/v4/web_search', method: 'POST', maxQueryLength: 70,
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({
    search_query: query, search_engine: 'search_std', search_intent: false, count, content_size: 'medium',
  }),
  parse(payload) {
    const results = record(payload)?.search_result
    if (!Array.isArray(results)) throw new Error('Zhipu returned no search_result array.')
    return results.flatMap(raw => {
      const row = record(raw)
      const source = sourceFrom(row, 'link', 'title', 'content')
      if (!source || !row) return []
      const published = publishedAt(row.publish_date)
      return [{ ...source, ...(published ? { publishedAt: published } : {}) }]
    })
  },
})

export const FirecrawlSearchProvider = createRestSearch({
  id: 'firecrawl', fallback: 'https://api.firecrawl.dev', path: '/v1/search', method: 'POST',
  headers: apiKey => ({ authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }),
  body: ({ query, count }) => ({ query, limit: count }),
  parse(payload) {
    const data = record(payload)?.data
    return Array.isArray(data) ? data.flatMap(row => sourceFrom(row, 'url', 'title', 'description') ?? []) : []
  },
})
