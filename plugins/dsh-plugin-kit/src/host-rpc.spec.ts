import { createServer, request as httpRequest, type Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { isHostRpcEndpoint, registerHostRpc, type HostRpcContext } from './host-rpc.ts'
import type { RpcResult } from './contracts.ts'
import { RotatingPluginLogger } from './logger.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))))
})

type Route = Parameters<HostRpcContext['webServer']['register']>[0]

async function host(
  rejection?: number,
  omitPolicy = false,
  result: RpcResult = { ok: true, value: { configured: false } },
  peer?: Parameters<Route['handler']>[2],
  dispatch?: (signal: AbortSignal) => Promise<RpcResult>,
) {
  let route!: Route
  const spy = { calls: 0, legacyChecks: 0, impl: dispatch ?? (async () => result) }
  registerHostRpc({
    connection: omitPolicy ? {} : { requestRejection: () => { spy.legacyChecks += 1; return rejection } },
    webServer: { register: row => { route = row; return () => {} } },
  }, '/dsh-plugin-kit', async (_endpoint, _payload, signal) => {
    spy.calls += 1
    return spy.impl(signal)
  })
  const server = createServer((req, res) => { void route.handler(req, res, peer) })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No server address')
  return { spy, auth: route.auth, url: `http://127.0.0.1:${address.port}/dsh-plugin-kit/status` }
}

function request(url: string, body: unknown = { type: 'client-request', rpcId: 'test', method: 'status', payload: {} }) {
  return new Promise<Response>((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('error', reject)
      res.on('end', () => resolve(new Response(Buffer.concat(chunks), {
        status: res.statusCode,
        headers: Object.fromEntries(Object.entries(res.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      })))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

it.each([401, 403])('rejects unauthenticated/foreign-origin requests with %s before dispatch', async rejection => {
  const { spy, url } = await host(rejection)
  expect((await request(url)).status).toBe(rejection)
  expect(spy.calls).toBe(0)
})

it('fails closed when the host authorization policy is missing', async () => {
  const { spy, url } = await host(undefined, true)
  expect((await request(url)).status).toBe(503)
  expect(spy.calls).toBe(0)
})

it('accepts the admitted owner on an authenticated RC route without the legacy check', async () => {
  const { spy, auth, url } = await host(undefined, true, undefined, { principal: { kind: 'owner' }, signal: new AbortController().signal })
  expect(auth).toBe('required')
  expect((await request(url)).status).toBe(200)
  expect(spy.calls).toBe(1)
  expect(spy.legacyChecks).toBe(0)
})

it.each([
  { kind: 'remote-viewer', signal: new AbortController().signal, expected: 403 },
  { kind: 'owner', signal: AbortSignal.abort(), expected: 401 },
])('rejects a denied RC peer even if a legacy check would allow it: $expected', async ({ kind, signal, expected }) => {
  const { spy, url } = await host(undefined, false, undefined, { principal: { kind }, signal })
  expect((await request(url)).status).toBe(expected)
  expect(spy.calls).toBe(0)
  expect(spy.legacyChecks).toBe(0)
})

it('cancels dispatch and withholds its response when an admitted peer is revoked', async () => {
  const peer = new AbortController()
  let dispatchAborted = false
  const { spy, url } = await host(undefined, true, undefined, { principal: { kind: 'owner' }, signal: peer.signal }, async signal => {
    peer.abort()
    dispatchAborted = signal.aborted
    return { ok: true, value: 'not sent' }
  })
  const response = await request(url)
  expect(response.status).toBe(401)
  expect(await response.text()).not.toContain('not sent')
  expect(spy.calls).toBe(1)
  expect(dispatchAborted).toBe(true)
})

it.each(['before routing', 'during dispatch'])('does not report client disconnect %s as a dispatch failure', async phase => {
  const logger = new RotatingPluginLogger('dsh-plugin-kit')
  const logError = vi.spyOn(logger, 'error').mockReturnValue(false)
  const handled = Promise.withResolvers<void>()
  let route!: Route
  let disconnect: () => void
  const dispatch = vi.fn(async (signal: AbortSignal): Promise<RpcResult> => {
    if (phase === 'during dispatch') {
      const aborted = once(signal, 'abort')
      disconnect()
      await aborted
    }
    return { ok: true, value: 'not sent' }
  })
  registerHostRpc({
    connection: {},
    webServer: { register: row => { route = row; return () => {} } },
  }, '/dsh-plugin-kit', (_endpoint, _payload, signal) => dispatch(signal), { logger })
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const server = createServer((req, res) => {
    const handle = async () => { await route.handler(req, res, peer) }
    if (phase === 'before routing') {
      res.once('close', () => { void handle().then(handled.resolve, handled.reject) })
      disconnect()
    } else {
      void handle().then(handled.resolve, handled.reject)
    }
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No server address')
  const client = httpRequest(`http://127.0.0.1:${address.port}/dsh-plugin-kit/status`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
  })
  disconnect = () => { client.destroy() }
  client.on('error', () => {})
  client.end(JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'status', payload: {} }))

  await handled.promise
  expect(dispatch).toHaveBeenCalledTimes(phase === 'during dispatch' ? 1 : 0)
  expect(logError).not.toHaveBeenCalled()
})

it('uses the existing client-request envelope and disables caching', async () => {
  const { spy, url } = await host()
  const response = await request(url)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({
    type: 'server-response', rpcId: 'test', result: { ok: true, value: { configured: false } },
  })
  expect(spy.calls).toBe(1)
})

it('rejects invalid method envelopes before dispatch', async () => {
  const { spy, url } = await host()
  expect((await request(url, { type: 'client-request', rpcId: 'test', method: 'update', payload: {} })).status).toBe(400)
  expect(spy.calls).toBe(0)
})

it('serializes RpcResult shapes that carry extra error fields', async () => {
  const detailed: RpcResult = { ok: false, error: { code: 'X', message: 'no' } }
  const extra = { ok: false as const, error: { code: 'X', message: 'no', details: { n: 1 } } }
  const { url } = await host(undefined, false, extra as RpcResult)
  expect(await (await request(url)).json()).toEqual({
    type: 'server-response', rpcId: 'test', result: extra,
  })
  expect(detailed.ok).toBe(false)
})

it('routes camelCase endpoints and rejects separators the default pattern does not name', async () => {
  expect(isHostRpcEndpoint('plugins.checkAll')).toBe(true)
  expect(isHostRpcEndpoint('plugins.checkOne')).toBe(true)
  expect(isHostRpcEndpoint('dsh.applyCli')).toBe(true)
  expect(isHostRpcEndpoint('plugins.apply')).toBe(true)
  expect(isHostRpcEndpoint('status')).toBe(true)
  expect(isHostRpcEndpoint('../plugins.apply')).toBe(false)
  expect(isHostRpcEndpoint('plugins/checkAll')).toBe(false)
  expect(isHostRpcEndpoint('plugins..checkAll')).toBe(false)
  expect(isHostRpcEndpoint('.plugins.checkAll')).toBe(false)

  let handler: Parameters<HostRpcContext['webServer']['register']>[0]['handler']
  const seen: string[] = []
  registerHostRpc({
    connection: { requestRejection: () => undefined },
    webServer: { register: route => { handler = route.handler; return () => {} } },
  }, '/dsh-plugin-kit', async endpoint => {
    seen.push(endpoint)
    return { ok: true, value: { endpoint } }
  })
  const server = createServer((req, res) => { void handler(req, res) })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No server address')
  const accepted = await request(`http://127.0.0.1:${address.port}/dsh-plugin-kit/plugins.checkAll`, {
    type: 'client-request', rpcId: 'camel', method: 'plugins.checkAll', payload: {},
  })
  const rejected = await request(`http://127.0.0.1:${address.port}/dsh-plugin-kit/plugins/checkAll`, {
    type: 'client-request', rpcId: 'slash', method: 'plugins/checkAll', payload: {},
  })
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toEqual({
    type: 'server-response', rpcId: 'camel', result: { ok: true, value: { endpoint: 'plugins.checkAll' } },
  })
  expect(rejected.status).toBe(404)
  expect(seen).toEqual(['plugins.checkAll'])
})

it('supplies the required native connection failure details when a plugin omits them', async () => {
  const { url } = await host(undefined, false, { ok: false, error: { code: 'CONFLICT', message: 'Refresh before saving.' } })
  const response = await request(url)
  const body = await response.json()
  expect(body.result).toEqual({ ok: false, error: { code: 'CONFLICT', message: 'Refresh before saving.', details: {} } })
})
