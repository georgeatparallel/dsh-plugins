import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import { MAX_RESPONSE_BYTES } from './http-json.ts'
import { ParallelSearchProvider } from './parallel.ts'

const provider = new ParallelSearchProvider()
const query = 'pathlib Path.walk'
const envelope = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result })
const page = { url: 'https://example.org/docs', title: 'Docs', excerpts: ['one', null, ' ', 'two'], publish_date: '2026-01-02' }
afterEach(() => vi.unstubAllGlobals())

it('sends only a keyless MCP search and applies limits after URL validation and deduplication', async () => {
  const results = [
    { url: 'javascript:void(0)' }, { url: 'https://secret@example.org' },
    page, page, { url: 'https://example.org/more', excerpts: ['x'.repeat(9000)] }, { url: 'https://example.org/last' },
  ]
  const transport = vi.fn(async (_url: string, _init: RequestInit) => Response.json(envelope({ structuredContent: { results } })))
  vi.stubGlobal('fetch', transport)
  const signal = new AbortController().signal
  const result = await provider.search({ query: ' ' + query + ' ', maxResults: 2 }, signal)
  expect(result).toEqual({ truncated: true, sources: [
    { url: page.url, title: page.title, snippet: 'one\ntwo', publishedAt: '2026-01-02T00:00:00.000Z' },
    { url: 'https://example.org/more', snippet: 'x'.repeat(8000) },
  ] })
  const [url, init] = transport.mock.calls[0]!
  const version = createRequire(import.meta.url)('../package.json').version
  expect(url).toBe('https://search.parallel.ai/mcp')
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal })
  expect(init.headers).toEqual({
    accept: 'application/json, text/event-stream', 'content-type': 'application/json',
    'user-agent': `dsh-web-search-manager/${version} (+https://github.com/klarkxy/dsh-plugins)`,
  })
  expect(JSON.parse(String(init.body))).toEqual({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    // No session_id keeps searches anonymous and uncorrelated.
    params: { name: 'web_search', arguments: { objective: query, search_queries: [query] } },
  })
})

it('skips non-JSON frames and SSE notifications, and closes the stream after the matching multiline text reply', async () => {
  const content = [{ type: 'text', text: 'note' }, { type: 'text', text: JSON.stringify({ results: [page] }) }]
  const cancel = vi.fn()
  const stream = new ReadableStream({
    start(controller) {
      const data = JSON.stringify(envelope({ content })).replace(',"id"', ',\r\ndata: "id"')
      for (const part of ['event: ping\ndata: keepalive\n\ndata: {"method":"progress"}\n\ndata: {"id":2}\n\nda', 'ta: ' + data + '\r\n\r\n']) {
        controller.enqueue(new TextEncoder().encode(part))
      }
    },
    cancel,
  })
  vi.stubGlobal('fetch', async () => new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }))
  expect((await provider.search({ query })).sources[0]?.url).toBe(page.url)
  expect(cancel).toHaveBeenCalledOnce()
  // A stream that carries no reply at all still fails as a provider error.
  vi.stubGlobal('fetch', async () => new Response('event: ping\ndata: keepalive\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  await expect(provider.search({ query })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
})

it('distinguishes empty results from malformed replies and never exposes response text', async () => {
  vi.stubGlobal('fetch', async () => Response.json(envelope({ structuredContent: { results: [] } })))
  await expect(provider.search({ query })).resolves.toEqual({ sources: [], truncated: false })
  for (const reply of [
    { jsonrpc: '2.0', id: 1, error: { message: 'sensitive' } },
    { ...envelope({ structuredContent: { results: [] } }), id: 2 },
    envelope({ isError: true, content: [{ type: 'text', text: 'sensitive' }] }),
    envelope({ structuredContent: { results: [{ url: 'file:///bad' }] } }),
    envelope({ structuredContent: {} }),
  ]) {
    vi.stubGlobal('fetch', async () => Response.json(reply))
    await expect(provider.search({ query })).rejects.toMatchObject({
      code: 'WEB_PROVIDER_ERROR', message: expect.not.stringContaining('sensitive'),
    })
  }
})

it.each(['application/json', 'text/event-stream'])('bounds %s replies', async type => {
  const data = JSON.stringify(envelope({ structuredContent: { results: [] }, padding: 'x'.repeat(MAX_RESPONSE_BYTES) }))
  vi.stubGlobal('fetch', async () => new Response(type === 'application/json' ? data : 'data: ' + data + '\n\n', { headers: { 'content-type': type } }))
  await expect(provider.search({ query })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
})

it('rejects invalid or cancelled requests locally and does not retry anonymous rate limits', async () => {
  const transport = vi.fn(async () => new Response('sensitive', { status: 429 }))
  vi.stubGlobal('fetch', transport)
  await expect(provider.search({ query: '  ' })).rejects.toMatchObject({ code: 'WEB_INVALID_REQUEST' })
  await expect(provider.search({ query, maxResults: 21 })).rejects.toMatchObject({ code: 'WEB_INVALID_REQUEST' })
  await expect(provider.search({ query }, AbortSignal.abort())).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  expect(transport).not.toHaveBeenCalled()
  await expect(provider.search({ query })).rejects.toThrow(/HTTP 429/)
  expect(transport).toHaveBeenCalledOnce()
})
