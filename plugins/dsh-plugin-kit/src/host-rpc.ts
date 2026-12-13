import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RpcResult } from './contracts.ts'
import { nextPluginOperationId, withPluginLogContext, type PluginLogger } from './logger.ts'

/** The authenticated peer supplied by the host router, never client input. */
interface HostRpcPeer {
  readonly principal: { readonly kind: string }
  readonly signal: AbortSignal
}

export interface HostRpcContext {
  webServer: { register(route: {
    kind: 'prefix'
    path: string
    auth: 'required'
    handler(req: IncomingMessage, res: ServerResponse, peer?: HostRpcPeer): void | Promise<void>
  }): () => void }
  connection: { requestRejection?: (request: IncomingMessage) => number | undefined }
}

type Rejection = { status: number; body?: string }

/**
 * Endpoint names are one or more dot-separated identifiers. Each identifier
 * starts with a lower-case letter so `plugins.checkAll` and `dsh.applyCli`
 * match, while `/`, `..`, and an empty segment do not.
 */
export const HOST_RPC_ENDPOINT = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/

export function isHostRpcEndpoint(endpoint: string): boolean {
  return HOST_RPC_ENDPOINT.test(endpoint)
}

export interface HostRpcTransportOptions {
  maxBodyBytes?: number
  isEndpoint?: (endpoint: string) => boolean
  caseInsensitiveContentType?: boolean
  emptyBodyAsNull?: boolean
  beforeBody?: (request: IncomingMessage, endpoint: string) => Rejection | undefined
  errorBody?: (status: number, error?: unknown) => string | undefined
  logger?: PluginLogger
}

export interface HostRpcOptions extends HostRpcTransportOptions {
  requirePayload?: boolean
}

/** The shared authenticated HTTP boundary. Each plugin still owns its RPC envelope semantics. */
export function registerHostRpcTransport(
  ctx: HostRpcContext,
  channel: string,
  dispatch: (endpoint: string, body: unknown, signal: AbortSignal, response: ServerResponse) => void | Promise<void>,
  options: HostRpcTransportOptions = {},
): () => void {
  const bodyLimit = options.maxBodyBytes ?? 64 * 1024
  if (!Number.isSafeInteger(bodyLimit) || bodyLimit <= 0) throw new Error('Invalid RPC body limit')
  const isEndpoint = options.isEndpoint ?? isHostRpcEndpoint
  const log = options.logger
  return ctx.webServer.register({ kind: 'prefix', path: channel, auth: 'required', handler: async (req, res, peer) => {
    const reject = (status: number, error?: unknown, override?: string) => {
      if (res.destroyed) return
      if (status === 413) res.writeHead(status, { connection: 'close' })
      else if (status === 401 || status === 403 || status === 503) res.writeHead(status, { 'cache-control': 'no-store' })
      else res.writeHead(status)
      res.end(override ?? options.errorBody?.(status, error) ?? (status === 500 ? 'rpc request failed' : ''))
    }
    let endpoint = ''
    const controller = new AbortController()
    try {
      // RC 0.3 admits the request before routing; only the admitted owner
      // can use these private settings/actions. rc.5's requestRejection used
      // its own Host/Origin and credential checks, with owner-only credentials.
      let rejection: number | undefined
      if (peer !== undefined) {
        if (peer.signal.aborted) rejection = 401
        else if (peer.principal.kind !== 'owner') rejection = 403
      } else if (typeof ctx.connection?.requestRejection === 'function') {
        rejection = ctx.connection.requestRejection(req)
      } else {
        log?.error('rpc.admission.unavailable', 'Host RPC admission policy is unavailable.', undefined, { channel, status: 503 })
        reject(503)
        return
      }
      if (rejection !== undefined) {
        log?.warn('rpc.admission.rejected', 'Host RPC request rejected by connection policy.', undefined, { channel, status: rejection })
        reject(rejection)
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      endpoint = pathname.startsWith(`${channel}/`) ? pathname.slice(channel.length + 1) : ''
      if (req.method !== 'POST' || !isEndpoint(endpoint)) {
        log?.debug('rpc.route.rejected', 'Host RPC route or method rejected.', { channel, endpoint: endpoint || null, method: req.method ?? null, status: 404 })
        reject(404)
        return
      }
      const contentType = String(req.headers['content-type'] ?? '').split(';', 1)[0]?.trim()
      if ((options.caseInsensitiveContentType ? contentType.toLowerCase() : contentType) !== 'application/json') {
        log?.debug('rpc.content-type.rejected', 'Host RPC content-type rejected.', { channel, endpoint, status: 415 })
        reject(415); return
      }
      const guarded = options.beforeBody?.(req, endpoint)
      if (guarded) {
        log?.debug('rpc.guard.rejected', 'Host RPC request rejected before body read.', { channel, endpoint, status: guarded.status })
        reject(guarded.status, undefined, guarded.body)
        return
      }

      if (res.destroyed) {
        controller.abort()
        return
      }
      const signal = peer === undefined ? controller.signal : AbortSignal.any([controller.signal, peer.signal])
      res.once('close', () => { if (!res.writableEnded) controller.abort() })
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        signal.throwIfAborted()
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > bodyLimit) {
          log?.warn('rpc.body.too-large', 'Host RPC request exceeded body limit.', undefined, { channel, endpoint, maxBodyBytes: bodyLimit })
          reject(413); req.destroy(); return
        }
        chunks.push(buffer)
      }
      signal.throwIfAborted()
      let body: unknown
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || (options.emptyBodyAsNull ? 'null' : '')) }
      catch {
        log?.debug('rpc.body.invalid-json', 'Host RPC request body is not valid JSON.', { channel, endpoint, status: 400 })
        reject(400)
        return
      }
      if (log) {
        await withPluginLogContext(
          { rpcChannel: channel, rpcEndpoint: endpoint, operationId: nextPluginOperationId('rpc') },
          () => dispatch(endpoint, body, signal, res),
        )
      } else {
        await dispatch(endpoint, body, signal, res)
      }
    } catch (error) {
      if (peer?.signal.aborted) {
        if (!res.headersSent) reject(401)
        return
      }
      if (controller.signal.aborted) return
      log?.error('rpc.dispatch.failed', 'Unhandled host RPC handler error.', error, { channel, endpoint: endpoint || null, status: 500 })
      reject(500, error)
    }
  } })
}

/** Write the native Connection response envelope after a plugin has handled a request. */
export function sendHostRpcResponse(response: ServerResponse, rpcId: string, result: unknown, noStore = true): void {
  if (response.destroyed) return
  response.writeHead(200, { 'content-type': 'application/json', ...(noStore ? { 'cache-control': 'no-store' } : {}) })
  response.end(JSON.stringify({ type: 'server-response', rpcId, result }))
}

/** Safe host RPC registration. A request without either host admission path fails closed. */
export function registerHostRpc<R extends RpcResult = RpcResult>(
  ctx: HostRpcContext,
  channel: string,
  call: (endpoint: string, payload: unknown, signal: AbortSignal) => Promise<R>,
  options: HostRpcOptions = {},
): () => void {
  const log = options.logger
  return registerHostRpcTransport(ctx, channel, async (endpoint, body, signal, res) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      log?.debug('rpc.envelope.invalid', 'Host RPC envelope must be a JSON object.', { channel, endpoint })
      res.writeHead(400); res.end(); return
    }
    const request = body as Record<string, unknown>
    if (request.type !== 'client-request' || request.method !== endpoint || typeof request.rpcId !== 'string'
      || (options.requirePayload && !Object.hasOwn(request, 'payload'))) {
      log?.debug('rpc.envelope.invalid', 'Host RPC envelope failed validation.', { channel, endpoint })
      res.writeHead(400); res.end(); return
    }
    const started = Date.now()
    const raw = await call(endpoint, request.payload, signal)
    signal.throwIfAborted()
    const durationMs = Date.now() - started
    if (raw.ok) {
      log?.debug('rpc.call.completed', 'Host RPC call succeeded.', { channel, endpoint, durationMs })
    } else {
      log?.warn('rpc.call.error', 'Host RPC call returned an application error.', undefined, {
        channel, endpoint, code: raw.error?.code ?? null, durationMs,
      })
    }
    const result = raw.ok ? raw : { ...raw, error: { details: {}, ...raw.error } }
    sendHostRpcResponse(res, request.rpcId, result)
  }, options)
}
