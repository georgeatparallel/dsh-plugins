import '../tests/legacy-call-policy.ts'
import { describe, it } from 'vitest'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { apply as applyTools } from './tools.ts'
import { createZhihuService } from './index.ts'
import { createZhihuAccountTool } from './open-platform-tools.ts'
import { ZHIHU_OPEN_PLATFORM_APIS, type ZhihuOpenPlatformOperation, type ZhihuOpenPlatformResult } from './open-platform.ts'
import type { ZhihuClientOptions, ZhihuSearchExecuted, ZhihuSearchFetcher } from './zhihu-client.ts'
import type { ZhihuQuotaId } from './contracts.ts'
import { createMemoryZhihuToolScopeTable, createZhihuToolScopeStore } from './tool-scope.ts'

type Tool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(args: unknown, context: { signal: AbortSignal }): Promise<ZhihuOpenPlatformResult>
  output: { render(args: unknown, value: unknown): Array<{ type: string; text: string }> }
}
const cases: Array<[ZhihuOpenPlatformOperation, string, Record<string, unknown>]> = [
  ['question.recommendations', 'question_recommendations', {}],
  ['question.answers', 'question_answers', { questionUrl: 'https://www.zhihu.com/question/1' }],
  ['user.contents', 'user_contents', {}],
  ['user.followees', 'user_followees', {}],
  ['user.collections', 'user_collections', {}],
  ['user.favlists', 'user_favlists', {}],
  ['favlist.contents', 'favlist_contents', { favlistId: 1 }],
  ['content.detail', 'content_detail', { contentUrl: 'https://www.zhihu.com/answer/1' }],
  ['content.comments', 'content_comments', { contentUrl: 'https://www.zhihu.com/answer/1' }],
  ['creator.account.stats', 'creator_account_stats', {}],
  ['creator.content.stats', 'creator_content_stats', { contentUrl: 'https://www.zhihu.com/answer/1' }],
  ['quota', 'quota', {}],
]
function fixture(fetcher?: ZhihuSearchFetcher) {
  const stored: Array<{ ok: boolean; results?: number; quotaId?: ZhihuQuotaId }> = []
  const emitted: ZhihuSearchExecuted[] = []
  const paths: string[] = []
  const options: ZhihuClientOptions = { env: { ZHIHU_ACCESS_TOKEN: 'integration-secret' }, fetcher: fetcher ?? (async url => {
    const path = new URL(url).pathname; paths.push(path)
    const data = path.endsWith('/content_detail') ? { Body: '<p>body</p>' }
      : path.endsWith('/creator_account_stats') ? { Metrics: { ViewCount: 1 } }
      : { Items: [{ Title: 'title' }], Paging: { IsEnd: true } }
    return { ok: true, status: 200, async text() { return JSON.stringify({ Code: 0, Data: data }) }, async json() { return { Code: 0, Data: data } } }
  }) }
  const scopeTable = createMemoryZhihuToolScopeTable()
  scopeTable.rows.set('toolScope', { value: 'full' })
  const service = createZhihuService(options, {
    async record(event) { await Promise.resolve(); stored.push(event) },
    async read() { return [] },
  }, event => emitted.push(event), undefined, createZhihuToolScopeStore(scopeTable))
  const tools: Tool[] = []
  applyTools({
    zhihu: service,
    effect(setup: () => unknown) { setup() },
    tools: { register(tool: Tool) { tools.push(tool); return () => {} } },
  } as unknown as Context)
  return { service, tools, stored, emitted, paths, options }
}
const signal = () => new AbortController().signal
const accountTool = (tools: Tool[]) => tools.find(tool => tool.name === 'zhihu_account')!

describe('open platform real RPC and optional tool registration', () => {
  it('registers the two merged tools that cover all former operations', async () => {
    const { service, tools } = fixture()
    assert.equal(tools.length, 4)
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['zhihu_account', 'zhihu_research', 'zhihu_study', 'zhihu_study_report'])
    const account = accountTool(tools)
    const actions = (((account.parameters as { properties?: Record<string, { enum?: string[] }> }).properties?.action?.enum) ?? []).sort()
    assert.deepEqual(actions, [...cases.map(([, action]) => action)].sort())
    const research = tools.find(tool => tool.name === 'zhihu_research')!
    assert.deepEqual((((research.parameters as { properties?: Record<string, { enum?: string[] }> }).properties?.action?.enum) ?? []).sort(),
      ['ask', 'global_search', 'hot_list', 'knowledge_search', 'search'])
    await service.dispose()
  })
  for (const [operation, action, input] of cases) it(`${operation} has equivalent RPC/tool output and an actual executable route`, async () => {
    const { service, tools, paths, stored } = fixture()
    const rpc = await service.call(operation, input, signal())
    assert.equal(rpc.ok, true)
    if (!rpc.ok) throw new Error(rpc.error.message)
    const tool = accountTool(tools)
    const result = await tool.execute({ action, ...input }, { signal: signal() })
    assert.deepEqual(rpc.value, result)
    assert.deepEqual(paths, Array.from({ length: operation === 'question.answers' ? 1 : 2 }, () => ZHIHU_OPEN_PLATFORM_APIS[operation].path))
    assert.equal(tool.output.render(input, result)[0]?.type, 'text')
    assert.match(tool.description, /Access Secret 鉴权/)
    assert.equal(Object.keys((tool.parameters as { properties?: Record<string, unknown> }).properties ?? tool.parameters).some(key => ['token', 'accessSecret', 'access_secret', 'accessToken', 'access_token', 'oauthToken', 'oauth_token'].includes(key)), false)
    await service.dispose()
    assert.equal(stored.length, operation === 'quota' ? 0 : 2)
  })
  it('serializes one event per concurrent tool/RPC operation, with the correct quota IDs', async () => {
    const { service, tools, stored, emitted } = fixture()
    const tool = accountTool(tools)
    await Promise.all(cases.flatMap(([operation, action, input]) => [
      service.call(operation.replaceAll('.', '_'), input, signal()),
      tool.execute({ action, ...input }, { signal: signal() }),
    ]))
    await service.dispose()
    assert.equal(stored.length, 22, 'eleven business operations through two entry points; quota is not metered')
    assert.deepEqual(stored, emitted)
    assert.equal(stored.filter(event => event.quotaId === 'creator').length, 8)
    assert.equal(stored.filter(event => event.quotaId === 'question_discovery').length, 4)
    assert.equal(stored.filter(event => event.quotaId === 'user_data').length, 10)
    assert.ok(stored.every(event => event.ok && event.results === 1))
  })
  it('preserves risk-control metadata through RPC and meters a business failure once', async () => {
    let requests = 0
    const { service, stored } = fixture(async () => {
      requests++
      return { ok: false, status: 400, headers: new Headers({ 'Retry-After': '60' }), async text() { return '' }, async json() { return { Code: 30003, Message: 'risk rejection' } } }
    })
    const rpc = await service.call('question_recommendations', {}, signal())
    assert.equal(rpc.ok, false)
    if (rpc.ok) throw new Error('expected a failure')
    assert.equal(rpc.error.code, 'upstream-unavailable')
    assert.deepEqual(rpc.error.details, { status: 400, upstreamCode: 30003, retryable: false })
    assert.match(rpc.error.message, /不要立即重试/)
    await service.dispose()
    assert.equal(requests, 1)
    assert.deepEqual(stored, [{ ok: false, results: 0, quotaId: 'question_discovery' }])
  })
  it('exposes Retry-After for actual rate limits through RPC', async () => {
    const { service } = fixture(async () => ({ ok: true, status: 200, headers: new Headers({ 'Retry-After': '9' }), async text() { return '' }, async json() { return { Code: 30002, Message: 'quota exhausted' } } }))
    const rpc = await service.call('question.answers', { questionUrl: 'https://www.zhihu.com/question/1' }, signal())
    assert.equal(rpc.ok, false)
    if (rpc.ok) throw new Error('expected a failure')
    assert.equal(rpc.error.code, 'rate-limited')
    assert.deepEqual(rpc.error.details, { status: 200, upstreamCode: 30002, retryAfter: 9, retryable: true })
    await service.dispose()
  })
  it('does not count even failed quota reads as business usage', async () => {
    const { service, tools, stored } = fixture(async () => { throw new Error('network unavailable') })
    assert.equal((await service.call('quota', {}, signal())).ok, false)
    await assert.rejects(accountTool(tools).execute({ action: 'quota' }, { signal: signal() }))
    await service.dispose()
    assert.equal(stored.length, 0)
  })
  it('rejects OAuth switching through RPC before any HTTP request', async () => {
    const { service, paths, stored } = fixture()
    const result = await service.call('content.detail', { contentUrl: 'https://www.zhihu.com/answer/1', use_configured_oauth_user: true }, signal())
    assert.equal(result.ok, false)
    if (result.ok) throw new Error('expected validation failure')
    assert.equal(result.error.code, 'invalid-arguments')
    assert.equal(paths.length, 0)
    await service.dispose()
    assert.deepEqual(stored, [{ ok: false, results: 0, quotaId: 'creator' }])
  })
  it('keeps malformed RPC payloads distinct from omitted recommendation input', async () => {
    const { service, paths } = fixture()
    assert.equal((await service.call('question.recommendations', [], signal())).ok, false)
    assert.equal(paths.length, 0)
    assert.equal((await service.call('question.recommendations', undefined, signal())).ok, true)
    await service.dispose()
  })
  it('observer failures never turn successful tool results into errors', async () => {
    const { service, options } = fixture()
    const tool = createZhihuAccountTool({ ...options, onExecuted() { throw new Error('observer') } }) as unknown as Tool
    const result = await tool.execute({ action: 'question_recommendations' }, { signal: signal() })
    assert.equal(result.operation, 'question.recommendations')
    await service.dispose()
  })
  it('counts a failed tool execution exactly once before rethrowing', async () => {
    const { service, tools, stored } = fixture(async () => { throw new Error('offline') })
    await assert.rejects(accountTool(tools).execute({ action: 'question_answers', questionUrl: 'https://www.zhihu.com/question/1' }, { signal: signal() }))
    await service.dispose()
    assert.deepEqual(stored, [{ ok: false, results: 0, quotaId: 'question_discovery' }])
  })
  it('unload aborts active creator RPC/tools and flushes their failure events', async () => {
    let started = 0
    let ready!: () => void
    const waiting = new Promise<void>(resolve => { ready = resolve })
    const { service, tools, stored } = fixture(async () => {
      if (++started === 2) ready()
      return await new Promise(() => {})
    })
    const rpc = service.call('question.recommendations', {}, signal())
    const tool = accountTool(tools)
    const execution = tool.execute({ action: 'creator_account_stats' }, { signal: signal() }).then(() => undefined, error => error)
    await waiting
    await service.dispose()
    const rpcResult = await rpc
    assert.equal(rpcResult.ok, false)
    if (rpcResult.ok) throw new Error('expected cancellation')
    assert.equal(rpcResult.error.code, 'cancelled')
    assert.ok(await execution instanceof Error)
    assert.deepEqual(stored, [{ ok: false, results: 0, quotaId: 'question_discovery' }, { ok: false, results: 0, quotaId: 'creator' }])
    await assert.rejects(tool.execute({ action: 'creator_account_stats' }, { signal: signal() }))
    assert.equal(started, 2)
  })
  it('rejects a missing required parameter with a clear per-action error', async () => {
    const { service, tools, stored } = fixture(async () => { throw new Error('offline') })
    const tool = accountTool(tools)
    await assert.rejects(tool.execute({ action: 'question_answers' }, { signal: signal() }), /questionUrl 必填/)
    await assert.rejects(tool.execute({ action: 'content_comments' }, { signal: signal() }), /contentUrl 必填/)
    await assert.rejects(tool.execute({ action: 'favlist_contents' }, { signal: signal() }), /必须且只能提供一个/)
    await assert.rejects(tool.execute({ action: 'favlist_contents', favlistUrlToken: 1, favlistId: 2 }, { signal: signal() }), /必须且只能提供一个/)
    await service.dispose()
    assert.equal(stored.length, 0)
  })
})
