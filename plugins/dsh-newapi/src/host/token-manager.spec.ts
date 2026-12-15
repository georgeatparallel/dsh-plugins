import { describe, expect, it } from 'vitest'
import { NewApiClient, NewApiError } from './pat-client.js'
import { GroupTokenManager } from './token-manager.js'

class MemorySecrets {
  values = new Map<string, string>()
  async readGroupToken(siteId: string, group: string) { return this.values.get(`${siteId}:${group}`) }
  async writeGroupToken(siteId: string, group: string, secret: string) { this.values.set(`${siteId}:${group}`, secret) }
  async deleteGroupToken(siteId: string, group: string) { this.values.delete(`${siteId}:${group}`) }
  async deleteSite() {}
}

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })
}

describe('group token lookup rate-limit behavior', () => {
  it('surfaces search 429 with retry-after, then reuses the already-created token on the next attempt', async () => {
    const calls: Array<{ method: string; url: string }> = []
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ method, url })
      const index = calls.length
      if (index === 1 || index === 4) {
        expect(url).toBe('http://newapi.test/api/token/?p=1&size=100')
        return json({ success: true, data: { items: [], total: 0 } })
      }
      if (index === 2) {
        expect(url).toContain('/api/token/search?keyword=dsh-auto-vip')
        return json({ success: true, data: { items: [], total: 0 } })
      }
      if (index === 3) {
        expect(method).toBe('POST')
        expect(url).toBe('http://newapi.test/api/token/')
        return json({ success: true, data: {} })
      }
      if (index === 5) {
        expect(url).toContain('/api/token/search?keyword=dsh-auto-vip')
        return new Response('', { status: 429, headers: { 'retry-after': '3' } })
      }
      if (index === 6) {
        expect(url).toBe('http://newapi.test/api/token/?p=1&size=100')
        return json({ success: true, data: { items: [{ id: 11, name: 'dsh-auto-vip', key: 'sk-****', status: 1, group: 'vip' }], total: 1 } })
      }
      if (index === 7) {
        expect(method).toBe('POST')
        expect(url).toBe('http://newapi.test/api/token/11/key')
        return json({ success: true, data: { key: 'sk-xxxx-revealed-token-value' } })
      }
      throw new Error(`unexpected call ${index}: ${method} ${url}`)
    }
    const client = new NewApiClient({ baseUrl: 'http://newapi.test', pat: 'nap_test', userId: 1, fetchImpl: fetchImpl as never })
    const tokens = new GroupTokenManager({ secrets: new MemorySecrets() as never })

    const firstError = await tokens.getOrCreateGroupKey('site', 'vip', client).catch(error => error)
    expect(firstError).toBeInstanceOf(NewApiError)
    expect(firstError).toMatchObject({ code: 'RATE_LIMIT', status: 429, retryAfterMs: 3000 })
    expect(firstError.code).not.toBe('MASKED_TOKEN_KEY')

    await expect(tokens.getOrCreateGroupKey('site', 'vip', client)).resolves.toBe('sk-xxxx-revealed-token-value')
    expect(calls.filter(call => call.method === 'POST' && call.url.endsWith('/api/token/'))).toHaveLength(1)
    expect(calls.filter(call => call.url.includes('/api/token/search'))).toHaveLength(2)
  })

  it('skips exhausted or model-limited remote tokens and creates a replacement', async () => {
    const exhausted = { id: 21, name: 'dsh-auto-vip', key: 'sk-xxxx-exhausted-token-value', status: 1, group: 'vip', expired_time: -1, unlimited_quota: false, remain_quota: 0, model_limits_enabled: false }
    const limited = { id: 22, name: 'dsh-auto-vip', key: 'sk-xxxx-limited-token-value00', status: 1, group: 'vip', expired_time: -1, unlimited_quota: true, remain_quota: 100, model_limits_enabled: true }
    const calls: Array<{ method: string; url: string }> = []
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ method, url })
      if (url === 'http://newapi.test/api/token/?p=1&size=100') return json({ success: true, data: { items: [exhausted, limited], total: 2 } })
      if (method === 'POST' && url === 'http://newapi.test/api/token/') return json({ success: true, data: { key: 'sk-xxxx-fresh-token-value0000' } })
      throw new Error(`unexpected call: ${method} ${url}`)
    }
    const client = new NewApiClient({ baseUrl: 'http://newapi.test', pat: 'nap_test', userId: 1, fetchImpl: fetchImpl as never })
    const secrets = new MemorySecrets()
    const tokens = new GroupTokenManager({ secrets: secrets as never })

    await expect(tokens.getOrCreateGroupKey('site', 'vip', client)).resolves.toBe('sk-xxxx-fresh-token-value0000')
    expect(secrets.values.get('site:vip')).toBe('sk-xxxx-fresh-token-value0000')
    expect(calls).toHaveLength(2)
  })

})
