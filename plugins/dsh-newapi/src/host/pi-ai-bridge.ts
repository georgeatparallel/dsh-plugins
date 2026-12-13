import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { apply as applyPiAi, type Config as PiAiConfig, type PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { canonicalJson, type PiAiProviderProfileValue } from './pi-ai-profiles.js'

export interface AdapterHandleLike {
  (): void
  replace(providers: string[]): void
}

export interface LlmRegistryLike {
  registerAdapter(providers: string[], adapter: unknown): AdapterHandleLike
  listProviders?(): ReadonlyArray<{ id: string; name: string }>
}

interface NativeProviderHandle {
  (): void
  replace(profile: PiAiProviderProfile): void
}

interface NativeProviders {
  register(id: string, profile: PiAiProviderProfile): NativeProviderHandle
}

const moduleRequire = createRequire(import.meta.url)

export function hasNativePiAiProviderApi(): boolean {
  // The public /provider entry was introduced with the scoped registry. On
  // this host, waiting for its service is safer than starting a second adapter
  // (or invoking its apply() with a legacy synthetic Context).
  try {
    moduleRequire.resolve('@deepseek-ai/dsh-llm-pi-ai/provider')
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED'
  }
}

interface CredentialsLike {
  resolve?(ref: string): Promise<{ value?: string } | undefined>
}

/**
 * Fiber-scoped bridge onto `@deepseek-ai/dsh-llm-pi-ai` that registers active
 * New API group routes directly on `ctx.llm` without persisting them into
 * `cordis.patch.yml` or colliding with the host's built-in `llm-pi-ai` catalog
 * and OAuth registrations.
 */
export class PiAiAdapterBridge {
  private currentProfiles: Record<string, PiAiProviderProfile> = {}
  private attachedLlm: LlmRegistryLike | undefined
  private activeHandle: AdapterHandleLike | undefined
  private nativeProviders: NativeProviders | undefined
  private readonly nativeHandles = new Map<string, NativeProviderHandle>()
  private attachment: object | undefined
  private triggerUpdate: (() => void) | undefined
  private readonly registeredRouteIds = new Set<string>()

  get available(): boolean {
    return this.attachedLlm !== undefined
  }

  registeredProfiles(): Readonly<Record<string, PiAiProviderProfile>> {
    return this.currentProfiles
  }

  foreignProviderIds(): Set<string> {
    const rows = this.attachedLlm?.listProviders?.() ?? []
    return new Set(rows.map(row => row.id).filter(id => !this.registeredRouteIds.has(id)))
  }

  private ownedRoutes(routes: readonly string[]): string[] {
    return routes.filter(id => Object.hasOwn(this.currentProfiles, id))
  }

  private isOwnedCredentialRef(ref: string): boolean {
    return Object.values(this.currentProfiles).some(profile => profile.apiKeyEnv === ref)
  }

  attach(scopeCtx: Context, llm: LlmRegistryLike | undefined): () => void {
    const native = scopeCtx.get?.('piAiProviders', false) as NativeProviders | undefined
    if (!llm || typeof llm.registerAdapter !== 'function' || (!native && hasNativePiAiProviderApi())) return () => {}
    this.detach()
    const attachment = {}
    this.attachment = attachment
    this.attachedLlm = llm
    const detach = () => { if (this.attachment === attachment) this.detach() }
    if (native) {
      try {
        this.nativeProviders = native
        const foreign = this.foreignProviderIds()
        const replayed = { ...this.currentProfiles }
        for (const [id, profile] of Object.entries(this.currentProfiles)) {
          try {
            this.registerNative(native, foreign, id, profile)
          } catch (error) {
            delete replayed[id]
            scopeCtx.logger?.warn?.('dsh-newapi', 'failed to replay provider route', id, error)
          }
        }
        this.currentProfiles = replayed
      } catch (error) {
        detach()
        throw error
      }
      return detach
    }
    try {
      this.attachLegacy(scopeCtx, llm)
    } catch (error) {
      detach()
      throw error
    }
    return detach
  }

  private attachLegacy(scopeCtx: Context, llm: LlmRegistryLike): void {
    const volatileListeners: Array<() => void> = []
    const noopDirectory = Object.assign(() => {}, { replace() {} })
    const adapterLlm = {
      registerConfigurableProviders: () => noopDirectory,
      registerModelDiscovery: () => () => {},
      registerAdapter: (routes: string[], adapter: unknown): AdapterHandleLike => {
        const filtered = this.ownedRoutes(routes)
        const raw = llm.registerAdapter(filtered, adapter)
        this.registeredRouteIds.clear()
        for (const id of filtered) this.registeredRouteIds.add(id)
        const wrapped = (() => {
          this.registeredRouteIds.clear()
          if (this.activeHandle === wrapped) this.activeHandle = undefined
          raw()
        }) as AdapterHandleLike
        wrapped.replace = (next: string[]) => {
          const filteredNext = this.ownedRoutes(next)
          raw.replace(filteredNext)
          this.registeredRouteIds.clear()
          for (const id of filteredNext) this.registeredRouteIds.add(id)
        }
        this.activeHandle = wrapped
        return wrapped
      },
    }
    const rawLogger = (scopeCtx as unknown as { logger?: Record<string, ((...args: unknown[]) => void) | undefined> }).logger
    const logger = {
      info: (...args: unknown[]) => rawLogger?.info?.(...args),
      warn: (...args: unknown[]) => rawLogger?.warn?.(...args),
      error: (...args: unknown[]) => rawLogger?.error?.(...args),
      debug: (...args: unknown[]) => rawLogger?.debug?.(...args),
    }
    const scopedCredentials = () => {
      const raw = (scopeCtx.get?.('credentials' as never) ?? (scopeCtx as unknown as { credentials?: unknown }).credentials) as CredentialsLike | undefined
      if (!raw) return undefined
      return {
        resolve: async (ref: string) => (this.isOwnedCredentialRef(ref) ? raw.resolve?.(ref) : undefined),
        readRecord: async () => undefined,
        listRecords: async () => [],
      }
    }
    const bridgeCtx = {
      fiber: { entry: { options: { id: 'dsh-newapi' } } },
      llm: adapterLlm,
      logger,
      inject: () => () => {},
      on: (event: string, listener: () => void) => {
        if (event === 'loader/volatile-update') volatileListeners.push(listener)
        return () => {}
      },
      get: (key: string) => {
        if (key === 'settings' || key === 'authorization') return undefined
        if (key === 'llm') return adapterLlm
        if (key === 'credentials') return scopedCredentials()
        return scopeCtx.get?.(key as never)
      },
      waterfall: (name: string, request: unknown, headers: Headers, next: () => Headers) => {
        const wf = (scopeCtx as unknown as { waterfall?: (...args: unknown[]) => Headers }).waterfall
        return typeof wf === 'function' ? wf.call(scopeCtx, name, request, headers, next) : next()
      },
    }
    applyPiAi(bridgeCtx as unknown as Context, {
      providers: { get: () => this.currentProfiles },
    } as unknown as PiAiConfig)
    this.triggerUpdate = () => {
      for (const listener of volatileListeners) listener()
    }
    this.triggerUpdate()
  }

  private reconcileNative(next: Record<string, PiAiProviderProfile>): void {
    const registry = this.nativeProviders
    if (!registry) return
    const created: string[] = []
    const changed: string[] = []
    const foreign = this.foreignProviderIds()
    try {
      for (const [id, profile] of Object.entries(next)) {
        const current = this.nativeHandles.get(id)
        if (!current) {
          this.registerNative(registry, foreign, id, profile)
          created.push(id)
        } else if (canonicalJson(profile) !== canonicalJson(this.currentProfiles[id])) {
          current.replace(profile)
          changed.push(id)
        }
      }
    } catch (error) {
      // Each host replace is atomic. Restore earlier changes if a later
      // registration is rejected, without touching routes we do not own.
      for (const id of changed.reverse()) {
        const original = this.currentProfiles[id]
        if (original) this.nativeHandles.get(id)?.replace(original)
      }
      for (const id of created.reverse()) this.removeNative(id)
      throw error
    }
    for (const id of this.nativeHandles.keys()) {
      if (!Object.hasOwn(next, id)) this.removeNative(id)
    }
  }

  private registerNative(registry: NativeProviders, foreign: Set<string>, id: string, profile: PiAiProviderProfile): void {
    if (foreign.has(id)) throw new Error('A New API provider route is already owned by another provider')
    const handle = registry.register(id, profile)
    this.nativeHandles.set(id, handle)
    this.registeredRouteIds.add(id)
  }

  private removeNative(id: string): void {
    const handle = this.nativeHandles.get(id)
    this.nativeHandles.delete(id)
    this.registeredRouteIds.delete(id)
    handle?.()
  }

  apply(params: {
    desired: ReadonlyMap<string, PiAiProviderProfileValue | undefined>
    ownedProviderIds: readonly string[]
  }): { available: boolean; changed: boolean; ops: number } {
    const next: Record<string, PiAiProviderProfile> = { ...this.currentProfiles }
    let ops = 0
    for (const providerId of new Set(params.ownedProviderIds)) {
      const target = params.desired.get(providerId) as PiAiProviderProfile | undefined
      const current = next[providerId]
      if (target) {
        if (canonicalJson(current) !== canonicalJson(target)) {
          next[providerId] = target
          ops += 1
        }
      } else if (Object.hasOwn(next, providerId)) {
        delete next[providerId]
        ops += 1
      }
    }
    if (ops > 0) {
      this.reconcileNative(next)
      this.currentProfiles = next
      this.triggerUpdate?.()
    }
    return { available: this.available, changed: ops > 0, ops }
  }

  detach(): void {
    this.attachment = undefined
    this.nativeProviders = undefined
    for (const id of this.nativeHandles.keys()) {
      try { this.removeNative(id) } catch { /* host also disposes registrations with their fiber */ }
    }
    const handle = this.activeHandle
    this.activeHandle = undefined
    this.triggerUpdate = undefined
    this.attachedLlm = undefined
    this.registeredRouteIds.clear()
    try { handle?.() } catch {}
  }

  dispose(): void {
    this.currentProfiles = {}
    this.detach()
  }
}
