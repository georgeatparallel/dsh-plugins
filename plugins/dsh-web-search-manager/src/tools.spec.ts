import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { applyWebSearchTool, applyWebFetchTool } from '@deepseek-ai/dsh-tool-web'
import { apply } from './tools.ts'
import { defaultSettings } from './contracts.ts'
const host = vi.hoisted(() => ({ services: ['tools', 'web', 'systemPrompt'] }))
vi.mock('@deepseek-ai/dsh-tool-web', () => ({
  inject: host.services, applyWebSearchTool: vi.fn(), applyWebFetchTool: vi.fn(),
}))
it('does not expose tools before authorization and disposes the previous scope on change', async () => {
  vi.clearAllMocks()
  let listener = () => {}
  let teardown: () => Promise<void> = async () => {}
  const dispose = vi.fn(async () => {})
  let status = { settings: defaultSettings(), searchActive: false, fetchActive: false }
  const ctx = {
    webSearchManager: { status: () => status, subscribe: (callback: () => void) => { listener = callback; return () => { listener = () => {} } } },
    plugin: vi.fn((plugin: { apply(context: unknown): void }) => { plugin.apply(ctx); return { dispose } }),
    effect: (effect: () => () => Promise<void>) => { teardown = effect() },
  }
  apply(ctx as unknown as Context)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(ctx.plugin).not.toHaveBeenCalled()
  status = { ...status, searchActive: true }; listener()
  await vi.waitFor(() => expect(applyWebSearchTool).toHaveBeenCalledOnce())
  // 0.2.2 applyWebSearchTool gained a summaryMaxChars argument before timeoutMs.
  expect(applyWebSearchTool).toHaveBeenCalledWith(expect.anything(), 10, 10, 800, 30000, false)
  expect(applyWebFetchTool).not.toHaveBeenCalled()
  status = { ...status, searchActive: false }; listener()
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  await teardown()
})


it('uses host registration dependencies and offers follow-up fetch per agent in RC1', async () => {
  host.services.push('agents')
  vi.resetModules()
  const rc1 = await import('./tools.ts')
  expect(rc1.inject).toContain('agents')
  const toolWeb = await import('@deepseek-ai/dsh-tool-web')
  let listener = () => {}
  let teardown: () => Promise<void> = async () => {}
  let offerFetch: (scope: unknown) => boolean = () => false
  const ready = {}
  const unavailable = {}
  const state = { settings: defaultSettings(), searchActive: true, fetchActive: true }
  vi.mocked(toolWeb.applyWebSearchTool).mockImplementation((_ctx, _results, _queries, _summary, _timeout, callback) => {
    offerFetch = callback as unknown as typeof offerFetch
  })
  const get = vi.fn((name: string, scope: unknown) => name === 'web_fetch' && scope === ready ? {} : undefined)
  vi.mocked(toolWeb.applyWebFetchTool).mockReturnValue({ get } as never)
  const dispose = vi.fn(async () => {})
  const ctx = {
    webSearchManager: { status: () => state, subscribe: (fn: () => void) => { listener = fn; return () => {} } },
    plugin: vi.fn((plugin: { apply(context: unknown): void }) => { plugin.apply(ctx); return { dispose } }),
    effect: (effect: () => () => Promise<void>) => { teardown = effect() },
  }
  try {
    rc1.apply(ctx as unknown as Context)
    await vi.waitFor(() => expect(offerFetch(ready)).toBe(true))
    expect(offerFetch(unavailable)).toBe(false)
    expect(get).toHaveBeenCalledWith('web_fetch', unavailable)

    state.fetchActive = false
    listener()
    await vi.waitFor(() => expect(ctx.plugin).toHaveBeenCalledTimes(2))
    expect(dispose).toHaveBeenCalledOnce()
    expect(offerFetch(ready)).toBe(false)
  } finally {
    await teardown()
    host.services.pop()
    vi.resetModules()
  }
})
