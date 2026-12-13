// Run against a separate install of the exact RC Host packages, leaving the
// main workspace's rc.5 dependency graph intact.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { registerHostRpc } from '../plugins/dsh-plugin-kit/src/host-rpc.ts'
import { modelCatalogInject, readModelCatalog } from '../plugins/dsh-model-route/src/catalog.ts'

const prefix = process.argv[2]
if (!prefix) throw new Error('Usage: node scripts/dsh-rc1-shared-smoke.mjs <RC1 npm prefix>')
const requireRuntime = createRequire(resolve(prefix, 'package.json'))
const load = name => import(pathToFileURL(requireRuntime.resolve(name)).href)
for (const [name, version] of [
  ['@deepseek-ai/cordis', '4.2.0'],
  ['@deepseek-ai/dsh-client-connection', '0.3.0-rc.1'],
  ['@deepseek-ai/dsh-host-webserver', '0.3.0-rc.1'],
]) {
  assert.equal(requireRuntime(`${name}/package.json`).version, version, name)
}
const { Context, Service } = await load('@deepseek-ai/cordis')
const { WebServer } = await load('@deepseek-ai/dsh-host-webserver')
const Connection = await load('@deepseek-ai/dsh-client-connection')

const root = new Context()
try {
  await root.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'none' })
  await root.plugin(Connection)
  const channel = '/dsh-compat-smoke'
  let dispatches = 0
  await root.plugin({
    inject: ['connection', 'connection.authentication', 'webServer'],
    apply(ctx) {
      // Only synthetic test credentials. Set up the real connection verifier
      // and WebServer's real authority, origin and requires-auth checks.
      const owner = ctx.connection.browserPeer
      const guest = ctx.connection.createPeer({ principal: { kind: 'test-guest' } })
      ctx['connection.authentication'].register({
        authenticate(request) {
          if (request.headers.authorization === 'Bearer fixture-owner') return owner
          if (request.headers.authorization === 'Bearer fixture-guest') return guest
        },
      })
      ctx.effect(() => registerHostRpc(ctx, channel, async endpoint => {
        dispatches += 1
        return { ok: true, value: { endpoint } }
      }))
    },
  })
  const endpoint = `${root.webServer.getOrigin()}${channel}/status`
  const call = headers => fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'status', payload: {} }),
  })
  const admitted = await call({ authorization: 'Bearer fixture-owner' })
  assert.equal(admitted.status, 200)
  assert.deepEqual(await admitted.json(), {
    type: 'server-response', rpcId: 'test', result: { ok: true, value: { endpoint: 'status' } },
  })
  for (const [headers, status] of [
    [{}, 401],
    [{ authorization: 'Bearer fixture-guest' }, 403],
    [{ authorization: 'Bearer fixture-owner', origin: 'https://example.invalid' }, 403],
  ]) {
    const response = await call(headers)
    assert.equal(response.status, status)
    await response.text()
  }
  assert.equal(dispatches, 1)

  // Use Cordis 4.2's scoped injection, with only the current namespace exposed.
  class Remote extends Service {
    constructor(ctx) { super(ctx, 'remote') }
  }
  class Models extends Service {
    constructor(ctx) { super(ctx, 'remote.models') }
    async catalog() { return { groups: [{ id: 'fixture', models: [] }] } }
  }
  await root.plugin({ apply(ctx) { new Remote(ctx); new Models(ctx) } })
  let catalog
  await root.plugin({
    inject: modelCatalogInject(),
    async apply(ctx) { catalog = await readModelCatalog(ctx) },
  })
  assert.deepEqual(catalog, { groups: [{ id: 'fixture', models: [] }] })
  console.log('DSH 0.3.0-rc.1: authenticated owner, guest/origin denials, and scoped Models catalog verified.')
} finally {
  await root.fiber.dispose()
}
