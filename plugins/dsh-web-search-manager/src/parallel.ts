import { createRequire } from 'node:module'
import { WebError, type WebSearchProvider, type WebSearchRequest, type WebSearchResult, type WebSearchSource } from '@deepseek-ai/dsh-web'
import { createParser } from 'eventsource-parser'
import { MAX_RESPONSE_BYTES, readJSON, record, sourceFrom } from './http-json.ts'
import { HttpStatusError } from './provider-error.ts'

const version = createRequire(import.meta.url)('../package.json').version
const REQUEST_ID = 1
export const PARALLEL_SEARCH_ID = 'parallel-keyless'

async function readReply(response: Response, signal?: AbortSignal) {
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/event-stream') {
    return record(await readJSON(response, signal))
  }
  // Notifications can precede the reply. Stop reading as soon as it arrives.
  if (!response.body) return
  let reply: Record<string, unknown> | undefined
  const parser = createParser({
    onEvent({ data }) {
      if (reply || !data) return
      try {
        const message = record(JSON.parse(data))
        if (message?.id === REQUEST_ID) reply = message
      } catch { /* keepalives and status frames are not JSON-RPC */ }
    },
  })
  const decoder = new TextDecoder()
  let bytes = 0
  for await (const chunk of response.body) {
    signal?.throwIfAborted()
    bytes += chunk.length
    if (bytes > MAX_RESPONSE_BYTES) throw new Error('Response too large')
    parser.feed(decoder.decode(chunk, { stream: true }))
    if (reply) return reply
  }
}

function searchRows(result: Record<string, unknown>): unknown[] | undefined {
  const rows = record(result.structuredContent)?.results
  if (Array.isArray(rows)) return rows
  // Older MCP responses supply the search object as a JSON text block.
  if (!Array.isArray(result.content)) return
  for (const block of result.content) {
    const item = record(block)
    if (item?.type !== 'text' || typeof item.text !== 'string') continue
    try {
      const rows = record(JSON.parse(item.text))?.results
      if (Array.isArray(rows)) return rows
    } catch { /* plain text is not a search result */ }
  }
}

function mapResults(rows: unknown[], count: number): WebSearchResult {
  const sources: WebSearchSource[] = []
  const seen = new Set<string>()
  for (const raw of rows) {
    const row = record(raw)
    const source = sourceFrom(row, 'url', 'title')
    if (!row || !source || seen.has(source.url)) continue
    if (sources.length === count) return { sources, truncated: true }
    seen.add(source.url)
    const snippet = Array.isArray(row.excerpts)
      ? row.excerpts.filter(value => typeof value === 'string' && value.trim()).join('\n').slice(0, 8000)
      : ''
    const date = row.publish_date
    sources.push({
      ...source,
      ...(snippet ? { snippet } : {}),
      ...(typeof date === 'string' && Number.isFinite(Date.parse(date)) ? { publishedAt: new Date(date).toISOString() } : {}),
    })
  }
  if (rows.length && !sources.length) throw new Error('Invalid search results')
  return { sources, truncated: false }
}

export class ParallelSearchProvider implements WebSearchProvider {
  // The standalone plugin owns "parallel" and can use a billed account.
  readonly id = PARALLEL_SEARCH_ID
  available(): boolean { return true }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const query = request.query?.trim()
    const count = request.maxResults ?? 5
    if (!query || request.query.length > 4000) throw new WebError('查询无效。', 'WEB_INVALID_REQUEST')
    if (!Number.isInteger(count) || count < 1 || count > 20) throw new WebError('结果数须为 1 至 20。', 'WEB_INVALID_REQUEST')
    try {
      signal?.throwIfAborted()
      const response = await fetch('https://search.parallel.ai/mcp', {
        method: 'POST', redirect: 'error', signal,
        headers: {
          'content-type': 'application/json', accept: 'application/json, text/event-stream',
          'user-agent': `dsh-web-search-manager/${version} (+https://github.com/klarkxy/dsh-plugins)`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0', id: REQUEST_ID, method: 'tools/call',
          // No session_id: searches stay anonymous and uncorrelated across queries.
          params: { name: 'web_search', arguments: { objective: query, search_queries: [query] } },
        }),
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        throw new HttpStatusError(response.status)
      }
      const reply = await readReply(response, signal)
      const result = record(reply?.result)
      if (reply?.jsonrpc !== '2.0' || reply.id !== REQUEST_ID || reply.error || !result || result.isError) {
        throw new WebError('Parallel 搜索请求失败。', 'WEB_PROVIDER_ERROR')
      }
      const rows = searchRows(result)
      if (!rows) throw new Error('Missing results')
      return mapResults(rows, count)
    } catch (error) {
      if (signal?.aborted) throw new WebError('Parallel 搜索已取消。', 'WEB_ABORTED')
      if (error instanceof WebError) throw error
      // JSON parsing errors may include response fragments or the original query.
      throw new WebError('Parallel 搜索请求失败或响应无效。', 'WEB_PROVIDER_ERROR')
    }
  }
}
