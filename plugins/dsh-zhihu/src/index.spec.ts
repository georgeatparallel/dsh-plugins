import '../tests/legacy-call-policy.ts'
import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply as applyTools } from './tools.ts'
import { createZhihuService } from './index.ts'
import { createZhihuUsageRecorder, type ZhihuUsageTableLike } from './usage.ts'
import { createZhihuResearchTool } from './tool-definitions.ts'
import type { ZhihuSearchFetcher } from './zhihu-client.ts'
const signal = () => new AbortController().signal
function fixture(fetcher: ZhihuSearchFetcher) {
  const rows = new Map<string, ReturnType<ZhihuUsageTableLike['get']>>()
  const usage = createZhihuUsageRecorder({get: key => rows.get(key), async put(key,value) { await Promise.resolve(); rows.set(key,value) }})
  return createZhihuService({fetcher,env:{ZHIHU_ACCESS_TOKEN:'fixture-token-only'}},usage)
}
const empty: ZhihuSearchFetcher = async () => ({ok:true,status:200,async text(){return ''},async json(){return {Code:0,Data:{Items:[]}}}})
describe('independent Zhihu service', () => {
  it('stops RPC and tool requests after the host credential is cleared despite a compatibility env token', async () => {
    let credential: string | undefined = 'host-secret-only'
    let requests = 0
    const rows = new Map<string, ReturnType<ZhihuUsageTableLike['get']>>()
    const usage = createZhihuUsageRecorder({ get: key => rows.get(key), async put(key, value) { rows.set(key, value) } })
    const service = createZhihuService({
      env: { ZHIHU_ACCESS_TOKEN: 'compatibility-secret', ZHIHU_ACCESS_SECRET: 'cli-secret-only' },
      resolveCredential: async () => credential,
      fetcher: async (url, init) => {
        requests++
        expect(init?.headers?.Authorization).toBe('Bearer host-secret-only')
        return empty(url, init)
      },
    }, usage)
    const tool = createZhihuResearchTool(service.toolOptions) as unknown as { execute(args: unknown, ctx: { signal: AbortSignal }): Promise<unknown> }
    try {
      expect(await service.call('search', { query: '已保存密钥' }, signal())).toMatchObject({ ok: true })
      await tool.execute({ action: 'search', query: '工具已保存密钥' }, { signal: signal() })
      credential = undefined
      const result = await service.call('search', { query: '已清除密钥' }, signal())
      expect(result).toMatchObject({ ok: false, error: { code: 'token-missing' } })
      expect(JSON.stringify(result)).not.toContain('secret')
      await expect(tool.execute({ action: 'search', query: '已清除密钥' }, { signal: signal() })).rejects.toMatchObject({ code: 'TOKEN_MISSING' })
      expect(requests).toBe(2)
    } finally {
      await service.dispose()
    }
  })
  it('serializes one count per concurrent RPC and Tool call in the existing usage domain',async () => {
    const service=fixture(empty)
    const tool=createZhihuResearchTool(service.toolOptions) as unknown as {execute(args:unknown,ctx:{signal:AbortSignal}):Promise<unknown>}
    const results=await Promise.all(Array.from({length:12},()=>service.call('search',{query:'普通资料'},signal())))
    await tool.execute({action:'search',query:'工具查询'},{signal:signal()})
    expect(results.every(result=>result.ok)).toBe(true)
    const summary=await service.usageSummary(1)
    expect(summary.days).toEqual([expect.objectContaining({calls:13,failures:0,results:0})])
    await service.dispose()
  })
  it('reports network errors distinctly from successful empty results',async () => {
    const service=fixture(async () => ({ok:false,status:503,async text(){return 'unavailable'},async json(){return null}}))
    expect(await service.call('search',{query:'普通资料'},signal())).toMatchObject({ok:false,error:{code:'http-error'}})
    expect((await service.usageSummary(1)).days).toEqual([expect.objectContaining({calls:1,failures:1})])
    await service.dispose()
  })
  it('aborts active RPC on disposal and flushes its failure before completing disposal',async () => {
    let started!:()=>void
    const ready=new Promise<void>(resolve=>{started=resolve})
    const service=fixture(async (_url,init) => {
      started()
      return await new Promise((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError')),{once:true}))
    })
    const call=service.call('search',{query:'普通资料'},signal())
    await ready
    await service.dispose()
    expect(await call).toMatchObject({ok:false,error:{code:'cancelled'}})
    expect((await service.usageSummary(1)).days).toEqual([expect.objectContaining({calls:1,failures:1})])
    expect(await service.call('search',{query:'关闭后'},signal())).toMatchObject({ok:false,error:{code:'cancelled'}})
  })
})

it('tracks optional Tool execution through service unload and flushes its one failed count',async()=>{
 let started!:()=>void;const ready=new Promise<void>(resolve=>{started=resolve});let requests=0;
 const service=fixture(async (_url,init)=>{requests++;started();return await new Promise((_resolve,reject)=>init?.signal?.addEventListener('abort',()=>reject(new DOMException('cancelled','AbortError')),{once:true}))});
 const tools:Array<{name:string;execute(args:unknown,ctx:{signal:AbortSignal}):Promise<unknown>}>=[];
 applyTools({zhihu:service,effect(setup:()=>unknown){setup()},tools:{register:(tool:typeof tools[number])=>{tools.push(tool);return()=>{}}}} as unknown as Context);
 const tool=tools.find(tool=>tool.name==='zhihu_research')!;
 const outcome=tool.execute({action:'search',query:'卸载中的工具'},{signal:signal()}).then(()=>null,error=>error);
 await ready;await service.dispose();expect(await outcome).toBeInstanceOf(Error);
 expect((await service.usageSummary(1)).days).toEqual([expect.objectContaining({calls:1,failures:1})]);
 await expect(tool.execute({action:'search',query:'关闭后工具'},{signal:signal()})).rejects.toBeDefined();expect(requests).toBe(1);
});

describe('tool scope RPC', () => {
  it('reads and writes the tool scope through uncounted endpoints', async () => {
    const service = fixture(empty)
    expect(await service.call('tools.scope.get', {}, signal())).toEqual({ ok: true, value: { scope: 'search' } })
    expect(await service.call('tools.scope.set', { scope: 'full' }, signal())).toEqual({ ok: true, value: { scope: 'full' } })
    expect(service.toolScope()).toBe('full')
    expect(await service.call('tools.scope.get', {}, signal())).toEqual({ ok: true, value: { scope: 'full' } })
    expect((await service.usageSummary(1)).days).toEqual([expect.objectContaining({ calls: 0, failures: 0 })])
    await service.dispose()
  })

  it('rejects an invalid scope without changing the stored value', async () => {
    const service = fixture(empty)
    for (const scope of ['everything', '', 1, null, undefined]) {
      expect(await service.call('tools.scope.set', { scope }, signal())).toMatchObject({ ok: false, error: { code: 'bad-request' } })
    }
    expect(service.toolScope()).toBe('search')
    await service.dispose()
  })

  it('notifies scope subscribers only on effective changes', async () => {
    const service = fixture(empty)
    const seen: string[] = []
    const off = service.onToolScopeChange(scope => seen.push(scope))
    await service.setToolScope('search')
    await service.setToolScope('research')
    await service.setToolScope('research')
    off()
    await service.setToolScope('full')
    expect(seen).toEqual(['research'])
    await service.dispose()
  })
})

describe('search sort RPC', () => {
  it('passes sort arguments through to the upstream request', async () => {
    const service = fixture(async (url) => {
      expect(new URL(url).searchParams.get('SortBy')).toBe('VoteUpCount:desc:(10,)')
      return empty(url)
    })
    const result = await service.call('search', { query: '排序', sortField: 'VoteUpCount', sortMin: 10 }, signal())
    expect(result).toMatchObject({ ok: true, value: { sortBy: 'VoteUpCount:desc:(10,)' } })
    await service.dispose()
  })

  it('rejects invalid sort combinations as invalid-arguments without a request', async () => {
    let requests = 0
    const service = fixture(async (url) => { requests++; return empty(url) })
    expect(await service.call('search', { query: '排序', sortMin: 10 }, signal())).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(await service.call('search', { query: '排序', sortOrder: 'asc' }, signal())).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(await service.call('global.search', { query: '排序', sortOrder: 'asc' }, signal())).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(await service.call('global.search', { query: '排序', sortField: 'VoteUpCount' }, signal())).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(await service.call('search', { query: '排序', sortField: 'voteupcount' }, signal())).toMatchObject({ ok: false, error: { code: 'invalid-arguments' } })
    expect(requests).toBe(0)
    await service.dispose()
  })
})
