import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { registerHostRpc, type HostRpcContext } from '@klarkxy/dsh-plugin-kit/host-rpc'
import {
  maskSecret, slugifySiteId, toProviderRouteId,
  type ChangelogEvent, type GroupRuntimeView, type ModelMetaOverride, type MergedModelCatalogItem,
  type NewapiSite, type NewapiStateSnapshot, type SiteStateSnapshot, type StoredGroupProvider,
} from './protocol.js'
import {
  NewApiClient, NewApiError, normalizeBaseUrl, normalizeRelayBaseUrl, normalizeUserId,
  type NewApiGroupDescriptor, type NewApiPricingResponse,
} from './host/pat-client.js'
import { NewApiSecretStore } from './host/secrets.js'
import { GroupTokenManager } from './host/token-manager.js'
import { ModelsDevCatalog } from './host/models-dev.js'
import { buildMergedCatalog } from './host/sync-engine.js'
import { DebouncedBalanceTracker } from './host/billing.js'
import { applyAccessEvent, sameAccessState, scopeLabel, type AccessEvent } from './access.js'
import { SiteCatalogWatcher, siteDataDir, type NormalizedSitePayload } from './host/watcher.js'
import { ReferenceGroupKeyStore } from './host/group-keys.js'
import { buildPiAiProviderProfile, ensureGroupProviderRecord, type PiAiProviderProfileValue } from './host/pi-ai-profiles.js'
import { hasNativePiAiProviderApi, PiAiAdapterBridge, type LlmRegistryLike } from './host/pi-ai-bridge.js'
import { PiAiSettingsWriter } from './host/pi-ai-settings.js'

export const name = '@klarkxy/dsh-newapi'
export const inject = ['settings', 'credentials', 'webServer', 'connection'] as const
export const CHANNEL = '/dsh-newapi'

export const Config = Schema.object({
  syncIntervalMinutes: Schema.number().min(1).default(60),
  defaultContextWindow: Schema.number().min(1024).default(128_000),
  defaultMaxOutputTokens: Schema.number().min(1).default(8_192),
})

interface PersistedState { version: 1; sites: NewapiSite[] }
interface PersistedCatalogInput {
  version: 1
  userDefaultGroup: string
  userGroups: Record<string, NewApiGroupDescriptor> | null
  pricing: NewApiPricingResponse
  quotaPerUnit?: number
}
const emptyState = (): PersistedState => ({ version: 1, sites: [] })
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export function enabledBareModels(disabledModels: readonly string[], models: readonly { bareModel: string }[]): string[] {
  return models.map(model => model.bareModel).filter(model => !disabledModels.includes(model))
}

export interface SiteCatalogContext {
  siteId: string
  providerId: string
  displayName: string
  defaultGroup: string
  quotaPerUnit?: number
  usableGroups: Array<{ name: string; ratio: number; description: string }>
  models: MergedModelCatalogItem[]
}

export interface InferenceKeyVerification {
  ok: boolean
  unauthorized: boolean
  error?: string
}

/** Verify a generated group's sk- key against the relay/base OpenAI-compatible model list. */
export async function verifyInferenceKey(
  site: Pick<NewapiSite, 'baseUrl' | 'relayBaseUrl'>,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<InferenceKeyVerification> {
  const base = (site.relayBaseUrl || site.baseUrl).replace(/\/+$/, '')
  try {
    const res = await fetchImpl(`${base}/v1/models`, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    try {
      if (res.status >= 300 && res.status < 400) return { ok: false, unauthorized: false, error: `HTTP ${res.status} redirect` }
      if (res.ok) return { ok: true, unauthorized: false }
      const unauthorized = res.status === 401 || res.status === 403
      return { ok: false, unauthorized, error: `HTTP ${res.status}` }
    } finally {
      await res.body?.cancel().catch(() => {})
    }
  } catch (error) {
    return { ok: false, unauthorized: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export class NewApiRuntime {
  readonly stateDir: string
  readonly statePath: string
  readonly secrets: NewApiSecretStore
  readonly groupKeys: ReferenceGroupKeyStore
  readonly tokens: GroupTokenManager
  readonly modelsDev: ModelsDevCatalog
  readonly billing: DebouncedBalanceTracker
  readonly piAi: PiAiSettingsWriter
  readonly bridge: PiAiAdapterBridge
  state: PersistedState = emptyState()
  catalogs = new Map<string, SiteCatalogContext>()
  snapshots = new Map<string, SiteStateSnapshot>()
  activeAlerts: ChangelogEvent[] = []
  disposed = false
  private timer: ReturnType<typeof setInterval> | undefined
  private syncing = new Map<string, Promise<unknown>>()
  private reconciling = new Map<string, Promise<{ available: boolean; changed: boolean; ops: number }>>()
  private disablingGroups = new Map<string, Promise<void>>()
  private removing = new Set<string>()
  private groupEpochs = new Map<string, number>()
  private saveQueue: Promise<void> = Promise.resolve()
  private catalogInputHook?: (siteId: string) => Promise<void>
  private readonly log: (...args: unknown[]) => void

  constructor(readonly ctx: Context, readonly config: { syncIntervalMinutes: number; defaultContextWindow: number; defaultMaxOutputTokens: number }, stateDir: string) {
    this.stateDir = stateDir
    this.statePath = join(stateDir, 'sites.json')
    this.secrets = new NewApiSecretStore({ credentials: ctx.credentials as never })
    this.groupKeys = new ReferenceGroupKeyStore(ctx.credentials as never, siteId => this.state.sites.find(site => site.id === siteId))
    this.tokens = new GroupTokenManager({ secrets: this.groupKeys })
    this.modelsDev = new ModelsDevCatalog({ dataDir: stateDir })
    this.log = (...args) => ctx.logger?.warn?.('dsh-newapi', ...args)
    this.billing = new DebouncedBalanceTracker({ onUpdated: (siteId, snapshot) => this.patchSnapshot(siteId, { balance: snapshot }) })
    this.piAi = new PiAiSettingsWriter(ctx.get?.('settings' as never) as never)
    this.bridge = new PiAiAdapterBridge()
    const llm = ctx.get?.('llm' as never) as LlmRegistryLike | undefined
    if (llm && !hasNativePiAiProviderApi()) this.bridge.attach(ctx, llm)
  }

  attachLlm(scopeCtx: Context): () => void {
    if (this.disposed) return () => {}
    return this.bridge.attach(scopeCtx, scopeCtx.get?.('llm' as never) as LlmRegistryLike | undefined)
  }

  private ownedCredentialMap(): Map<string, string> {
    const owned = new Map<string, string>()
    for (const site of this.state.sites) {
      for (const record of Object.values(site.groupProviders)) {
        owned.set(record.providerId, record.credentialRef)
      }
    }
    return owned
  }

  async purgeLegacyPiAiProfiles(): Promise<{ changed: boolean; ops: number }> {
    return this.piAi.purgeLegacy(this.ownedCredentialMap())
  }

  async load(): Promise<void> {
    await mkdir(this.stateDir, { recursive: true })
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as PersistedState
      if (parsed?.version === 1 && Array.isArray(parsed.sites)) {
        this.state = {
          version: 1,
          sites: parsed.sites,
        }
      }
    } catch {}
    await this.modelsDev.loadCached()
    for (const site of this.state.sites) await this.restoreCachedCatalog(site)
  }

  async start(): Promise<void> {
    await this.load()
    await this.purgeLegacyPiAiProfiles().catch(error => this.log('failed to clean legacy pi-ai profiles', error))
    for (const site of this.state.sites) {
      if (this.disposed) return
      await this.reconcileSiteProfiles(site).catch(error => this.log('failed to restore site routes', site.id, error))
    }
    const syncAll = () => {
      if (this.disposed) return
      for (const site of this.state.sites.filter(row => row.enabled !== false)) {
        void this.syncSite(site.id).catch(error => this.log('sync failed', site.id, error))
      }
    }
    queueMicrotask(syncAll)
    this.timer = setInterval(syncAll, Math.max(1, this.config.syncIntervalMinutes) * 60_000)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.bridge.dispose()
  }

  async save(): Promise<void> {
    const task = this.saveQueue.then(async () => {
      await mkdir(this.stateDir, { recursive: true })
      const tmp = `${this.statePath}.${process.pid}.${randomUUID()}.tmp`
      await writeFile(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8')
      await rename(tmp, this.statePath)
    })
    this.saveQueue = task.catch(() => {})
    return task
  }

  async clientFor(site: NewapiSite): Promise<NewApiClient> {
    const pat = await this.secrets.readPat(site.id)
    if (!pat) throw new Error(`missing PAT credential for site ${site.id}`)
    return new NewApiClient({
      baseUrl: site.baseUrl, relayBaseUrl: site.relayBaseUrl, pat, userId: site.userId, userAgent: 'dsh-newapi/0.1',
      onAccess: event => this.recordAccess(site, event),
    })
  }

  /** Persist a PAT grant observation; only real changes touch disk. */
  recordAccess(site: NewapiSite, event: AccessEvent): void {
    if (!this.state.sites.includes(site) || this.removing.has(site.id)) return
    const next = applyAccessEvent(site.access, event)
    const changed = !sameAccessState(site.access, next)
    site.access = next
    this.patchSnapshot(site.id, { access: clone(next) })
    if (changed) void this.save().catch(error => this.log('failed to save access state', error))
  }

  /**
   * Check a replacement PAT before it overwrites a working one, using the read-only routes
   * (profile:read, api_key:read); write and reveal have no side-effect-free probe and are
   * reported by the next sync. Auth, permission, business and data errors reject; an unreachable
   * site (network / timeout / 5xx) still accepts the token so the user is not stuck.
   */
  async verifyReplacementPat(input: { baseUrl: string; relayBaseUrl?: string; userId: string; pat: string }): Promise<void> {
    const client = new NewApiClient({ ...input, userAgent: 'dsh-newapi/0.1' })
    const kept = '新令牌未保存，原令牌仍在使用。'
    try {
      const self = await client.getUserSelf(AbortSignal.timeout(10_000))
      if (typeof self.id === 'number' && String(self.id) !== input.userId.replace(/^0+(?=\d)/, '')) {
        throw new Error(`新访问令牌属于用户 ${self.id}，与站点的用户 ID ${input.userId} 不一致。${kept}`)
      }
      await client.listTokensPage(1, 1, AbortSignal.timeout(10_000))
    } catch (error) {
      if (!(error instanceof NewApiError)) throw error
      if (error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.code === 'UPSTREAM_5XX') return
      if (error.code === 'PAT_SCOPE_DENIED' && error.scope) throw new Error(`新访问令牌缺少${scopeLabel(error.scope, true)}权限（${error.scope}）。${kept}`)
      if (error.code === 'PAT_EXPIRED') throw new Error(`新访问令牌已过期。${kept}`)
      if (error.status === 401 || error.status === 403) throw new Error(`新访问令牌未通过验证（HTTP ${error.status}），请确认它属于用户 ${input.userId}。${kept}`)
      throw new Error(`${error.message.replace(/。$/, '')}。${kept}`)
    }
  }

  async maskedPat(siteId: string): Promise<string | undefined> {
    const pat = await this.secrets.readPat(siteId).catch(() => undefined)
    return pat ? maskSecret(pat) : undefined
  }

  groupViews(site: NewapiSite, usableGroups: Array<{ name: string; ratio: number; description: string }> = []): GroupRuntimeView[] {
    const rows = new Map<string, GroupRuntimeView>()
    for (const group of usableGroups) {
      const record = site.groupProviders[group.name]
      rows.set(group.name, {
        name: group.name, description: group.description, ratio: group.ratio,
        enabled: record?.enabled === true,
        ...(record ? { providerId: record.providerId, credentialRef: record.credentialRef, tokenStatus: record.tokenStatus } : { tokenStatus: 'missing' as const }),
        ...(record?.lastError ? { lastError: record.lastError } : {}),
      })
    }
    for (const record of Object.values(site.groupProviders)) {
      if (rows.has(record.group)) continue
      rows.set(record.group, {
        name: record.group, description: record.group, ratio: 0, enabled: record.enabled,
        providerId: record.providerId, credentialRef: record.credentialRef, tokenStatus: record.tokenStatus,
        ...(record.lastError ? { lastError: record.lastError } : {}),
      })
    }
    return [...rows.values()]
  }

  emptySnapshot(site: NewapiSite, patch: Partial<SiteStateSnapshot> = {}): SiteStateSnapshot {
    return {
      siteId: site.id,
      providerId: site.providerId,
      siteName: site.alias || site.baseUrl,
      baseUrl: site.baseUrl,
      relayBaseUrl: site.relayBaseUrl,
      userId: site.userId,
      enabled: site.enabled !== false,
      groups: this.groupViews(site),
      catalog: { siteId: site.id, providerId: site.providerId, usableGroups: [], models: [] },
      modelsDevCoverage: { totalChatModels: 0, matched: 0 },
      syncStatus: 'idle', lastSyncAt: site.lastSyncAt, lastError: site.lastError,
      access: site.access ? clone(site.access) : undefined,
      disabledModels: [...site.disabledModels], modelMeta: clone(site.modelMeta),
      ...patch,
    }
  }

  private catalogFromInput(site: NewapiSite, input: PersistedCatalogInput): SiteCatalogContext {
    const merged = buildMergedCatalog({
      siteId: site.id, providerId: site.providerId, userDefaultGroup: input.userDefaultGroup, userGroups: input.userGroups,
      pricing: input.pricing, modelsDev: this.modelsDev, modelMeta: site.modelMeta,
      defaultContextWindow: this.config.defaultContextWindow, defaultMaxOutputTokens: this.config.defaultMaxOutputTokens,
    })
    return {
      siteId: site.id, providerId: site.providerId, displayName: site.alias || site.baseUrl, defaultGroup: input.userDefaultGroup,
      quotaPerUnit: input.quotaPerUnit, usableGroups: merged.usableGroups, models: merged.models,
    }
  }

  private async readCatalogInput(siteId: string): Promise<PersistedCatalogInput | undefined> {
    try {
      const parsed = JSON.parse(await readFile(join(siteDataDir(this.stateDir, siteId), 'catalog-input.json'), 'utf8')) as PersistedCatalogInput
      return parsed?.version === 1 && parsed.pricing && typeof parsed.pricing === 'object' ? parsed : undefined
    } catch {
      return undefined
    }
  }

  private async writeCatalogInput(siteId: string, input: PersistedCatalogInput): Promise<void> {
    await this.catalogInputHook?.(siteId)
    const dir = siteDataDir(this.stateDir, siteId)
    await mkdir(dir, { recursive: true })
    const target = join(dir, 'catalog-input.json')
    const tmp = join(dir, `catalog-input.json.${process.pid}.${randomUUID()}.tmp`)
    await writeFile(tmp, `${JSON.stringify(input)}\n`, 'utf8')
    await rename(tmp, target)
  }

  private async catalogFromSnapshot(site: NewapiSite): Promise<SiteCatalogContext | undefined> {
    const input = await this.readCatalogInput(site.id)
    if (input) return this.catalogFromInput(site, input)
    const persisted = await new SiteCatalogWatcher(this.stateDir, site.id).loadSnapshot()
    if (!persisted) return undefined
    const groupRatio = Object.fromEntries(persisted.payload.groups.map(group => [group.name, group.ratio]))
    const usableGroup = Object.fromEntries(persisted.payload.groups.map(group => [group.name, group.description]))
    const defaultGroup = groupRatio.default !== undefined ? 'default' : persisted.payload.groups[0]?.name || 'default'
    const merged = buildMergedCatalog({
      siteId: site.id,
      providerId: site.providerId,
      userDefaultGroup: defaultGroup,
      userGroups: Object.fromEntries(persisted.payload.groups.map(group => [group.name, { ratio: group.ratio, desc: group.description }])) as never,
      pricing: { data: persisted.payload.models, group_ratio: groupRatio, usable_group: usableGroup } as never,
      modelsDev: this.modelsDev,
      modelMeta: site.modelMeta,
      defaultContextWindow: this.config.defaultContextWindow,
      defaultMaxOutputTokens: this.config.defaultMaxOutputTokens,
    })
    return {
      siteId: site.id, providerId: site.providerId, displayName: site.alias || site.baseUrl, defaultGroup,
      quotaPerUnit: persisted.quotaPerUnit, usableGroups: merged.usableGroups, models: merged.models,
    }
  }

  async restoreCachedCatalog(site: NewapiSite): Promise<boolean> {
    const persisted = await new SiteCatalogWatcher(this.stateDir, site.id).loadSnapshot()
    if (!persisted) {
      this.snapshots.set(site.id, this.emptySnapshot(site, { patMasked: await this.maskedPat(site.id) }))
      return false
    }
    try {
      const catalog = await this.catalogFromSnapshot(site)
      if (!catalog) {
        this.snapshots.set(site.id, this.emptySnapshot(site, { patMasked: await this.maskedPat(site.id) }))
        return false
      }
      if (site.enabled !== false) this.catalogs.set(site.id, catalog)
      this.snapshots.set(site.id, this.snapshotFor(site, catalog, 'idle', {
        patMasked: await this.maskedPat(site.id), noticeText: persisted.payload.noticeContent, usingOfflineSnapshot: true, online: false,
      }))
      return true
    } catch (error) {
      this.snapshots.set(site.id, this.emptySnapshot(site, {
        patMasked: await this.maskedPat(site.id), syncStatus: 'error', lastError: error instanceof Error ? error.message : String(error), usingOfflineSnapshot: true, online: false,
      }))
      return false
    }
  }

  snapshotFor(site: NewapiSite, catalog: SiteCatalogContext, syncStatus: SiteStateSnapshot['syncStatus'], patch: Partial<SiteStateSnapshot> = {}): SiteStateSnapshot {
    return {
      siteId: site.id, providerId: site.providerId, siteName: site.alias || site.baseUrl, baseUrl: site.baseUrl,
      relayBaseUrl: site.relayBaseUrl, userId: site.userId, enabled: site.enabled !== false,
      groups: this.groupViews(site, catalog.usableGroups),
      catalog: { siteId: site.id, providerId: catalog.providerId, usableGroups: catalog.usableGroups, models: catalog.models },
      modelsDevCoverage: { totalChatModels: catalog.models.length, matched: catalog.models.filter(model => model.metadataSource === 'models.dev').length },
      syncStatus, lastSyncAt: site.lastSyncAt, lastError: site.lastError,
      balance: this.billing.getBalance(site.id),
      access: site.access ? clone(site.access) : undefined,
      disabledModels: [...site.disabledModels], modelMeta: clone(site.modelMeta), ...patch,
    }
  }

  patchSnapshot(siteId: string, patch: Partial<SiteStateSnapshot>): void {
    if (!this.state.sites.some(site => site.id === siteId)) return
    const previous = this.snapshots.get(siteId)
    this.snapshots.set(siteId, { ...(previous ?? {}), ...patch } as SiteStateSnapshot)
  }

  private isSiteActive(site: NewapiSite): boolean {
    return !this.removing.has(site.id) && this.state.sites.includes(site) && site.enabled !== false
  }

  private isLive(site: NewapiSite): boolean {
    return !this.disposed && this.isSiteActive(site)
  }

  private groupEpochKey(siteId: string, group: string): string {
    return `${siteId}\0${group}`
  }

  private bumpGroupEpoch(siteId: string, group: string): number {
    const key = this.groupEpochKey(siteId, group)
    const next = (this.groupEpochs.get(key) ?? 0) + 1
    this.groupEpochs.set(key, next)
    return next
  }

  private bumpSiteGroupEpochs(site: NewapiSite): void {
    for (const group of Object.keys(site.groupProviders)) this.bumpGroupEpoch(site.id, group)
  }

  async syncSite(siteId: string): Promise<{ ok: boolean; error?: string }> {
    if (this.removing.has(siteId)) return { ok: false, error: 'site is being removed' }
    const running = this.syncing.get(siteId)
    if (running) return running as Promise<{ ok: boolean; error?: string }>
    const task = this.doSyncSite(siteId).finally(() => this.syncing.delete(siteId))
    this.syncing.set(siteId, task)
    return task
  }

  async provisionEnabledGroups(site: NewapiSite, client: NewApiClient, usableGroups: ReadonlySet<string>): Promise<Map<string, string>> {
    const keys = new Map<string, string>()
    const aborted = async (record: StoredGroupProvider): Promise<boolean> => {
      if (!this.isLive(site)) return true
      if (!(record as { enabled: boolean }).enabled) {
        await this.groupKeys.deleteGroupToken(site.id, record.group)
        return true
      }
      return false
    }
    for (const record of Object.values(site.groupProviders)) {
      if (!this.isLive(site)) break
      if (!record.enabled) continue
      if (!usableGroups.has(record.group)) {
        record.tokenStatus = 'unknown'
        record.lastError = 'group no longer available'
        record.updatedAt = Date.now()
        continue
      }
      try {
        let key = await this.groupKeys.readGroupToken(site.id, record.group)
        if (await aborted(record)) continue
        if (!key) key = await this.tokens.getOrCreateGroupKey(site.id, record.group, client)
        if (await aborted(record)) continue
        let verification = await verifyInferenceKey(site, key)
        if (await aborted(record)) continue
        if (verification.unauthorized && record.tokenStatus !== 'invalid') {
          await this.tokens.invalidateGroupKey(site.id, record.group)
          if (await aborted(record)) continue
          key = await this.tokens.createFreshGroupKey(site.id, record.group, client)
          if (await aborted(record)) continue
          verification = await verifyInferenceKey(site, key)
          if (await aborted(record)) continue
        }
        keys.set(record.group, key)
        record.tokenStatus = verification.ok ? 'ready' : verification.unauthorized ? 'invalid' : 'unknown'
        record.lastError = verification.ok ? undefined : verification.error
      } catch (error) {
        if (!record.enabled) continue
        record.tokenStatus = 'missing'
        record.lastError = error instanceof Error ? error.message : String(error)
      }
      record.updatedAt = Date.now()
    }
    if (this.isLive(site)) await this.save()
    return keys
  }

  async reconcileSiteProfiles(site: NewapiSite): Promise<{ available: boolean; changed: boolean; ops: number }> {
    const previous = this.reconciling.get(site.id) ?? Promise.resolve({ available: false, changed: false, ops: 0 })
    const tracked = previous
      .catch(() => ({ available: false, changed: false, ops: 0 }))
      .then(() => this.runReconcileSiteProfiles(site))
      .finally(() => {
        if (this.reconciling.get(site.id) === tracked) this.reconciling.delete(site.id)
      })
    this.reconciling.set(site.id, tracked)
    return tracked
  }

  private async runReconcileSiteProfiles(site: NewapiSite): Promise<{ available: boolean; changed: boolean; ops: number }> {
    await this.purgeLegacyPiAiProfiles().catch(error => this.log('failed to clean legacy pi-ai profiles', error))
    if (this.disposed) return { available: false, changed: false, ops: 0 }
    const keys = new Map<string, string | undefined>()
    const readEpochs = new Map<string, number>()
    for (const record of Object.values(site.groupProviders)) {
      if (this.disposed) return { available: false, changed: false, ops: 0 }
      if (!this.isLive(site) || !record.enabled || record.tokenStatus === 'invalid') continue
      const epochAtRead = this.groupEpochs.get(this.groupEpochKey(site.id, record.group)) ?? 0
      const key = await this.groupKeys.readGroupToken(site.id, record.group).catch(() => undefined)
      keys.set(record.group, key)
      readEpochs.set(record.group, epochAtRead)
    }
    if (this.disposed) return { available: false, changed: false, ops: 0 }
    const live = this.isLive(site)
    const catalog = this.catalogs.get(site.id)
    const records = Object.values(site.groupProviders)
    const owned = records.map(row => row.providerId)
    const enabledModels = live && catalog
      ? catalog.models.filter(model => !site.disabledModels.includes(model.bareModel))
      : undefined
    const desired = new Map<string, PiAiProviderProfileValue | undefined>()
    for (const record of records) {
      const currentEpoch = this.groupEpochs.get(this.groupEpochKey(site.id, record.group)) ?? 0
      const hasFreshKey = Boolean(keys.get(record.group)) && readEpochs.get(record.group) === currentEpoch
      const profile = live && record.enabled && record.tokenStatus !== 'invalid' && hasFreshKey && enabledModels
        ? buildPiAiProviderProfile({ site, group: record, models: enabledModels })
        : undefined
      desired.set(record.providerId, profile)
    }
    return this.bridge.apply({ desired, ownedProviderIds: owned })
  }

  async doSyncSite(siteId: string): Promise<{ ok: boolean; error?: string }> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error(`site not found: ${siteId}`)
    if (site.enabled === false) return { ok: false, error: 'site disabled' }
    this.patchSnapshot(siteId, { syncStatus: 'syncing' })
    try {
      const client = await this.clientFor(site)
      const [status, self, userGroups, pricing] = await Promise.all([client.getStatus(), client.getUserSelf(), client.getUserGroups(), client.getPricing()])
      const notice = await client.getNotice().catch(() => '')
      await this.modelsDev.ensureFresh(AbortSignal.timeout(8_000)).catch(() => {})
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }

      const merged = buildMergedCatalog({
        siteId: site.id, providerId: site.providerId, userDefaultGroup: self.group || 'default', userGroups, pricing,
        modelsDev: this.modelsDev, modelMeta: site.modelMeta,
        defaultContextWindow: this.config.defaultContextWindow, defaultMaxOutputTokens: this.config.defaultMaxOutputTokens,
      })
      const catalog: SiteCatalogContext = {
        siteId: site.id, providerId: site.providerId, displayName: site.alias || site.baseUrl, defaultGroup: self.group || 'default',
        quotaPerUnit: status.quota_per_unit, usableGroups: merged.usableGroups, models: merged.models,
      }
      const previousCatalog = this.catalogs.get(site.id)
      this.catalogs.set(site.id, catalog)

      await this.provisionEnabledGroups(site, client, new Set(merged.usableGroups.map(group => group.name)))
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }
      await this.reconcileSiteProfiles(site)

      const normalizedPayload: NormalizedSitePayload = {
        noticeContent: notice,
        groups: merged.usableGroups.map(group => ({ name: group.name, ratio: group.ratio, description: group.description })),
        models: (pricing.data ?? []).filter(row => row?.model_name).map(row => ({
          model_name: row.model_name, quota_type: row.quota_type === 1 ? 1 as const : 0 as const,
          model_ratio: row.model_ratio, completion_ratio: row.completion_ratio ?? 1, model_price: row.model_price,
          cache_ratio: row.cache_ratio, enable_groups: row.enable_groups ?? [], supported_endpoint_types: row.supported_endpoint_types ?? [],
        })),
      }
      const watcher = new SiteCatalogWatcher(this.stateDir, site.id)
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }
      await this.writeCatalogInput(site.id, {
        version: 1, userDefaultGroup: self.group || 'default', userGroups, pricing, quotaPerUnit: status.quota_per_unit,
      })
      const enabledModels = [...new Set([
        ...enabledBareModels(site.disabledModels, previousCatalog?.models ?? []),
        ...enabledBareModels(site.disabledModels, merged.models),
      ])]
      const diffOutcome = await watcher.commitAndDiff({
        siteId: site.id, siteName: site.alias || site.baseUrl, quotaPerUnit: status.quota_per_unit ?? 500_000,
        payload: normalizedPayload, enabledModels, activeRoutes: [],
      })
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }
      if (diffOutcome.activeAlerts.length > 0) {
        this.activeAlerts = [...this.activeAlerts, ...diffOutcome.activeAlerts]
          .filter((event, index, rows) => rows.findIndex(row => row.id === event.id) === index).slice(-20)
      }
      site.lastSyncAt = Date.now()
      site.lastError = undefined
      await this.save()
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }
      await this.billing.refreshNow(site.id, client, status.quota_per_unit, status.display_in_currency).catch(() => undefined)
      const patMasked = await this.maskedPat(site.id)
      if (!this.isLive(site)) return { ok: false, error: 'site removed or disabled' }
      this.patchSnapshot(siteId, this.snapshotFor(site, catalog, 'idle', {
        patMasked, noticeText: notice, usingOfflineSnapshot: false, online: true, lastError: undefined,
      }))
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!this.state.sites.includes(site)) return { ok: false, error: message }
      site.lastError = message
      await this.save().catch(() => {})
      this.patchSnapshot(siteId, { syncStatus: 'error', lastError: message, online: false })
      return { ok: false, error: message }
    }
  }

  generateSiteId(baseUrl: string, userId: string, alias?: string): string {
    const host = slugifySiteId(new URL(baseUrl).hostname)
    const aliasSlug = alias?.trim() ? slugifySiteId(alias) : ''
    const useAlias = aliasSlug !== '' && aliasSlug !== 'site'
    let base = useAlias ? aliasSlug : host
    if (!useAlias && this.state.sites.some(site => {
      try { return new URL(site.baseUrl).hostname === new URL(baseUrl).hostname } catch { return false }
    })) base = `${base}-${userId}`
    let id = base
    for (let index = 2; this.state.sites.some(site => site.id === id); index += 1) id = `${base}-${index}`
    return id
  }

  async addSite(input: { baseUrl: string; pat: string; userId: string | number; alias?: string; relayBaseUrl?: string }): Promise<NewapiSite> {
    const baseUrl = normalizeBaseUrl(input.baseUrl)
    const userId = normalizeUserId(input.userId)
    if (!input.pat?.trim()) throw new Error('PAT is required')
    if (this.state.sites.some(site => site.baseUrl === baseUrl && site.userId === userId)) throw new Error('site already exists')
    const id = this.generateSiteId(baseUrl, userId, input.alias)
    const site: NewapiSite = {
      id, providerId: toProviderRouteId(id), baseUrl, relayBaseUrl: normalizeRelayBaseUrl(input.relayBaseUrl), userId,
      alias: input.alias?.trim() || undefined, enabled: true, disabledModels: [], modelMeta: {}, groupProviders: {}, createdAt: Date.now(), updatedAt: Date.now(),
    }
    await this.secrets.writePat(id, input.pat.trim())
    this.state.sites.push(site)
    this.snapshots.set(id, this.emptySnapshot(site, { patMasked: maskSecret(input.pat.trim()), syncStatus: 'syncing' }))
    await this.save()
    void this.syncSite(id)
    return site
  }

  async updateSite(input: { siteId: string; baseUrl?: string; relayBaseUrl?: string; pat?: string; userId?: string | number; alias?: string; enabled?: boolean }): Promise<NewapiSite> {
    const site = this.state.sites.find(row => row.id === input.siteId)
    if (!site) throw new Error('site not found')
    const nextBaseUrl = input.baseUrl !== undefined ? normalizeBaseUrl(input.baseUrl) : site.baseUrl
    const nextUserId = input.userId !== undefined ? normalizeUserId(input.userId) : site.userId
    const nextRelayBaseUrl = input.relayBaseUrl !== undefined ? normalizeRelayBaseUrl(input.relayBaseUrl) : site.relayBaseUrl
    const nextPat = input.pat?.trim()
    if (this.state.sites.some(row => row.id !== site.id && row.baseUrl === nextBaseUrl && row.userId === nextUserId)) throw new Error('site already exists')
    await this.syncing.get(site.id)?.catch(() => {})
    const storedPat = nextPat ? await this.secrets.readPat(site.id) : undefined
    const patChanged = Boolean(nextPat && nextPat !== storedPat)
    if (patChanged) await this.verifyReplacementPat({ baseUrl: nextBaseUrl, relayBaseUrl: nextRelayBaseUrl, userId: nextUserId, pat: nextPat! })
    const endpointChanged = nextBaseUrl !== site.baseUrl || nextRelayBaseUrl !== site.relayBaseUrl || nextUserId !== site.userId
    let keysEvicted = false
    const evictGroupKeys = async () => {
      if (keysEvicted) return
      keysEvicted = true
      for (const record of Object.values(site.groupProviders)) {
        await this.groupKeys.deleteGroupToken(site.id, record.group)
        record.tokenStatus = 'missing'
        record.lastError = undefined
        record.updatedAt = Date.now()
      }
    }
    if (endpointChanged || patChanged) await evictGroupKeys()
    if (endpointChanged || patChanged) site.access = undefined
    if (patChanged) site.lastError = undefined
    site.baseUrl = nextBaseUrl
    site.userId = nextUserId
    site.relayBaseUrl = nextRelayBaseUrl
    if (input.alias !== undefined) site.alias = input.alias.trim() || undefined
    if (input.enabled !== undefined) site.enabled = Boolean(input.enabled)
    if (site.enabled === false) {
      this.bumpSiteGroupEpochs(site)
      await evictGroupKeys()
    }
    site.updatedAt = Date.now()
    if (nextPat) await this.secrets.writePat(site.id, nextPat)
    await this.save()
    if (site.enabled === false) {
      await this.reconcileSiteProfiles(site)
      this.catalogs.delete(site.id)
      this.patchSnapshot(site.id, {
        enabled: false,
        syncStatus: 'idle',
        access: site.access ? clone(site.access) : undefined,
        patMasked: await this.maskedPat(site.id),
        ...(patChanged ? { lastError: undefined } : {}),
      })
    } else {
      this.patchSnapshot(site.id, this.emptySnapshot(site, { enabled: true, patMasked: await this.maskedPat(site.id) }))
      void this.syncSite(site.id)
    }
    return site
  }

  async removeSite(siteId: string): Promise<void> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error('site not found')
    this.removing.add(siteId)
    this.bumpSiteGroupEpochs(site)
    try {
      await this.syncing.get(siteId)?.catch(() => {})
      const owned = Object.values(site.groupProviders).map(row => row.providerId)
      const emptyDesired = new Map(owned.map(id => [id, undefined]))
      this.bridge.apply({ desired: emptyDesired, ownedProviderIds: owned })
      await this.piAi.apply({ desired: emptyDesired, ownedProviderIds: owned }).catch(error => this.log('failed to unset legacy providers', error))
      await this.groupKeys.deleteSite(siteId)
      this.state.sites = this.state.sites.filter(row => row.id !== siteId)
      this.catalogs.delete(siteId)
      this.snapshots.delete(siteId)
      this.activeAlerts = this.activeAlerts.filter(alert => alert.siteId !== siteId)
      await this.secrets.deleteSite(siteId)
      await rm(siteDataDir(this.stateDir, siteId), { recursive: true, force: true }).catch(() => {})
      await this.save()
    } finally {
      this.removing.delete(siteId)
    }
  }

  private async recordGroupFailure(site: NewapiSite, record: StoredGroupProvider, error: unknown): Promise<never> {
    if (!this.isSiteActive(site) || !(record as { enabled: boolean }).enabled) {
      await this.groupKeys.deleteCredentialRef(record.credentialRef).catch(() => {})
      throw error
    }
    if (this.disposed) throw error
    record.tokenStatus = 'missing'
    record.lastError = error instanceof Error ? error.message : String(error)
    record.updatedAt = Date.now()
    await this.save()
    await this.reconcileSiteProfiles(site)
    this.patchSnapshot(site.id, { groups: this.groupViews(site, this.catalogs.get(site.id)?.usableGroups ?? []) })
    throw error
  }

  private reservedProviderIds(): Set<string> {
    const ownedProviderIds = new Set(this.state.sites.flatMap(row => Object.values(row.groupProviders).map(record => record.providerId)))
    const reserved = new Set<string>()
    for (const id of this.piAi.providerIds()) {
      if (!ownedProviderIds.has(id)) reserved.add(id)
    }
    for (const id of this.bridge.foreignProviderIds()) {
      if (!ownedProviderIds.has(id)) reserved.add(id)
    }
    return reserved
  }

  async setGroupEnabled(siteId: string, group: string, enabled: boolean): Promise<StoredGroupProvider> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error('site not found')
    const name = group.trim()
    if (!name) throw new Error('group is required')
    if (enabled && site.enabled === false) throw new Error('site disabled')
    const epoch = this.bumpGroupEpoch(siteId, name)
    const epochKey = this.groupEpochKey(siteId, name)
    const isCurrentEpoch = () => this.groupEpochs.get(epochKey) === epoch
    if (!enabled) {
      const record = ensureGroupProviderRecord(site, name, this.state.sites, this.reservedProviderIds())
      record.enabled = false
      record.tokenStatus = 'missing'
      record.lastError = undefined
      record.updatedAt = Date.now()
      this.bridge.apply({ desired: new Map([[record.providerId, undefined]]), ownedProviderIds: [record.providerId] })
      const evictTask = (async () => {
        await this.syncing.get(siteId)?.catch(() => {})
        if (!isCurrentEpoch()) return
        await this.groupKeys.deleteCredentialRef(record.credentialRef).catch(() => {})
      })()
      const trackedEvict = evictTask.finally(() => {
        if (this.disablingGroups.get(epochKey) === trackedEvict) this.disablingGroups.delete(epochKey)
      })
      this.disablingGroups.set(epochKey, trackedEvict)
      await trackedEvict
      if (!this.state.sites.includes(site) || this.removing.has(siteId) || !isCurrentEpoch()) return record
      record.tokenStatus = 'missing'
      record.lastError = undefined
      record.updatedAt = Date.now()
      await this.save()
      if (this.disposed || !isCurrentEpoch()) return record
      await this.reconcileSiteProfiles(site)
      if (!this.disposed && isCurrentEpoch()) {
        this.patchSnapshot(siteId, { groups: this.groupViews(site, this.catalogs.get(siteId)?.usableGroups ?? []) })
      }
      return record
    }

    const superseded = () => this.disposed || !isCurrentEpoch()
    await this.syncing.get(siteId)?.catch(() => {})
    await this.disablingGroups.get(epochKey)?.catch(() => {})
    if (!this.state.sites.includes(site) || this.removing.has(siteId)) throw new Error('site not found')
    if ((site as { enabled?: boolean }).enabled === false) throw new Error('site disabled')
    if (superseded()) return ensureGroupProviderRecord(site, name, this.state.sites, this.reservedProviderIds())
    const catalog = this.catalogs.get(siteId)
    if (catalog && catalog.usableGroups.length > 0 && !catalog.usableGroups.some(row => row.name === name)) {
      const staleDisabled = site.groupProviders[name]
      if (staleDisabled && !staleDisabled.enabled) {
        await this.groupKeys.deleteCredentialRef(staleDisabled.credentialRef).catch(() => {})
        await this.save().catch(() => {})
      }
      throw new Error(`group is not available: ${name}`)
    }
    await this.purgeLegacyPiAiProfiles().catch(error => this.log('failed to clean legacy pi-ai profiles', error))
    if (!this.state.sites.includes(site) || this.removing.has(siteId)) throw new Error('site not found')
    if ((site as { enabled?: boolean }).enabled === false) throw new Error('site disabled')
    if (superseded()) return ensureGroupProviderRecord(site, name, this.state.sites, this.reservedProviderIds())
    const record = ensureGroupProviderRecord(site, name, this.state.sites, this.reservedProviderIds())
    record.enabled = true
    record.updatedAt = Date.now()
    await this.save()

    const invalidated = () => !this.isLive(site) || superseded() || !(record as { enabled: boolean }).enabled
    const cleanupInvalidated = async (): Promise<StoredGroupProvider> => {
      if (this.isSiteActive(site) && (record as { enabled: boolean }).enabled) return record
      await this.groupKeys.deleteCredentialRef(record.credentialRef).catch(() => {})
      if (!this.state.sites.includes(site) || this.removing.has(siteId) || this.disposed) return record
      if (!(record as { enabled: boolean }).enabled || site.enabled === false) {
        record.tokenStatus = 'missing'
        record.lastError = undefined
        record.updatedAt = Date.now()
        await this.save().catch(() => {})
        await this.reconcileSiteProfiles(site).catch(() => {})
        this.patchSnapshot(siteId, { groups: this.groupViews(site, this.catalogs.get(siteId)?.usableGroups ?? []) })
      }
      return record
    }

    if (invalidated()) return cleanupInvalidated()
    try {
      const client = await this.clientFor(site)
      if (invalidated()) return cleanupInvalidated()
      let key = await this.tokens.getOrCreateGroupKey(siteId, name, client)
      if (invalidated()) return cleanupInvalidated()
      let verification = await verifyInferenceKey(site, key)
      if (invalidated()) return cleanupInvalidated()
      if (verification.unauthorized) {
        await this.tokens.invalidateGroupKey(siteId, name)
        if (invalidated()) return cleanupInvalidated()
        key = await this.tokens.createFreshGroupKey(siteId, name, client)
        if (invalidated()) return cleanupInvalidated()
        verification = await verifyInferenceKey(site, key)
        if (invalidated()) return cleanupInvalidated()
      }
      record.tokenStatus = verification.ok ? 'ready' : verification.unauthorized ? 'invalid' : 'unknown'
      record.lastError = verification.ok ? undefined : verification.error
    } catch (error) {
      if (invalidated()) return cleanupInvalidated()
      return this.recordGroupFailure(site, record, error)
    }
    if (invalidated()) return cleanupInvalidated()
    record.updatedAt = Date.now()
    await this.save()
    await this.reconcileSiteProfiles(site)
    this.patchSnapshot(siteId, { groups: this.groupViews(site, this.catalogs.get(siteId)?.usableGroups ?? []) })
    return record
  }

  async testGroup(siteId: string, group: string): Promise<{ ok: boolean; status: string; error?: string }> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error('group provider not found')
    if (site.enabled === false) throw new Error('site disabled')
    const record = site.groupProviders[group]
    if (!record) throw new Error('group provider not found')
    let verification: InferenceKeyVerification
    try {
      const client = await this.clientFor(site)
      let key = await this.groupKeys.readGroupToken(siteId, group)
      if (!key) key = await this.tokens.getOrCreateGroupKey(siteId, group, client)
      verification = await verifyInferenceKey(site, key)
      if (verification.unauthorized) {
        await this.tokens.invalidateGroupKey(siteId, group)
        key = await this.tokens.createFreshGroupKey(siteId, group, client)
        verification = await verifyInferenceKey(site, key)
      }
    } catch (error) {
      return this.recordGroupFailure(site, record, error)
    }
    record.tokenStatus = verification.ok ? 'ready' : verification.unauthorized ? 'invalid' : 'unknown'
    record.lastError = verification.ok ? undefined : verification.error
    record.updatedAt = Date.now()
    await this.save()
    await this.reconcileSiteProfiles(site)
    this.patchSnapshot(siteId, { groups: this.groupViews(site, this.catalogs.get(siteId)?.usableGroups ?? []) })
    return { ok: verification.ok, status: record.tokenStatus, ...(verification.error ? { error: verification.error } : {}) }
  }

  getStateSnapshot(): NewapiStateSnapshot {
    return {
      sites: this.state.sites.map(site => this.snapshots.get(site.id) ?? this.emptySnapshot(site)),
      activeAlerts: clone(this.activeAlerts),
      piAiAvailable: this.bridge.available,
    }
  }

  async listChangelog(siteId: string, limit = 50): Promise<ChangelogEvent[]> {
    return new SiteCatalogWatcher(this.stateDir, siteId).readRecentChangelog(limit)
  }

  dismissAlerts(ids?: string[]): { dismissed: number } {
    const before = this.activeAlerts.length
    if (!ids || ids.length === 0) this.activeAlerts = []
    else this.activeAlerts = this.activeAlerts.filter(event => !ids.includes(event.id))
    return { dismissed: before - this.activeAlerts.length }
  }

  async setModelEnabled(siteId: string, rawId: string, enabled: boolean): Promise<void> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error('site not found')
    const id = rawId.trim()
    if (!id) return
    if (enabled) site.disabledModels = site.disabledModels.filter(row => row !== id)
    else if (!site.disabledModels.includes(id)) site.disabledModels.push(id)
    await this.save()
    this.patchSnapshot(siteId, { disabledModels: [...site.disabledModels] })
    await this.reconcileSiteProfiles(site)
  }

  async setModelMeta(siteId: string, model: string, meta?: ModelMetaOverride): Promise<void> {
    const site = this.state.sites.find(row => row.id === siteId)
    if (!site) throw new Error('site not found')
    if (meta && Object.values(meta).some(value => value !== undefined)) site.modelMeta[model] = meta
    else delete site.modelMeta[model]
    await this.save()
    await this.syncing.get(siteId)?.catch(() => {})
    const catalog = await this.catalogFromSnapshot(site)
    if (catalog && site.enabled !== false) {
      this.catalogs.set(site.id, catalog)
      this.patchSnapshot(siteId, {
        catalog: { siteId: site.id, providerId: catalog.providerId, usableGroups: catalog.usableGroups, models: catalog.models },
        modelsDevCoverage: { totalChatModels: catalog.models.length, matched: catalog.models.filter(row => row.metadataSource === 'models.dev').length },
        modelMeta: clone(site.modelMeta),
      })
      await this.reconcileSiteProfiles(site)
    } else {
      this.patchSnapshot(siteId, { modelMeta: clone(site.modelMeta) })
    }
  }
}

export function apply(ctx: Context, config: { syncIntervalMinutes: number; defaultContextWindow: number; defaultMaxOutputTokens: number }): void {
  const profile = ctx.get('profileContext') as { dir?: string } | undefined
  if (!profile?.dir) throw new Error('dsh-newapi requires a profile directory')
  const runtime = new NewApiRuntime(ctx, config, join(profile.dir, 'newapi'))
  const adapterServices = hasNativePiAiProviderApi() ? ['llm', 'piAiProviders'] : ['llm']
  ctx.inject(adapterServices, (child) => {
    child.effect(() => runtime.attachLlm(child), 'dsh-newapi llm adapter')
  })
  ctx.effect(() => {
    void runtime.start().catch(error => ctx.logger?.warn?.('dsh-newapi', 'startup sync failed', error))
    return () => runtime.dispose()
  }, 'dsh-newapi runtime')
  ctx.effect(() => registerHostRpc(ctx as unknown as HostRpcContext, CHANNEL, async (endpoint, payload) => {
    try {
      const row = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
      if (endpoint === 'newapi.state.get') return { ok: true, value: runtime.getStateSnapshot() }
      if (endpoint === 'newapi.site.add') return { ok: true, value: await runtime.addSite(row as never) }
      if (endpoint === 'newapi.site.update') return { ok: true, value: await runtime.updateSite(row as never) }
      if (endpoint === 'newapi.site.remove') return { ok: true, value: await runtime.removeSite(String(row.siteId ?? '')) }
      if (endpoint === 'newapi.site.sync') return { ok: true, value: await runtime.syncSite(String(row.siteId ?? '')) }
      if (endpoint === 'newapi.groups.setEnabled') return { ok: true, value: await runtime.setGroupEnabled(String(row.siteId ?? ''), String(row.group ?? ''), Boolean(row.enabled)) }
      if (endpoint === 'newapi.groups.test') return { ok: true, value: await runtime.testGroup(String(row.siteId ?? ''), String(row.group ?? '')) }
      if (endpoint === 'newapi.changelog.list') return { ok: true, value: await runtime.listChangelog(String(row.siteId ?? ''), Number(row.limit ?? 10)) }
      if (endpoint === 'newapi.changelog.dismissAlerts') return { ok: true, value: runtime.dismissAlerts(Array.isArray(row.ids) ? row.ids.map(String) : undefined) }
      if (endpoint === 'newapi.models.setEnabled') return { ok: true, value: await runtime.setModelEnabled(String(row.siteId ?? ''), String(row.id ?? ''), Boolean(row.enabled)) }
      if (endpoint === 'newapi.models.setMeta') return { ok: true, value: await runtime.setModelMeta(String(row.siteId ?? ''), String(row.model ?? ''), row.meta as ModelMetaOverride | undefined) }
      throw new Error(`Unknown endpoint: ${endpoint}`)
    } catch (error) {
      return { ok: false, error: { code: 'newapi/rejected', message: error instanceof Error ? error.message : String(error) } }
    }
  }), 'dsh-newapi rpc')
}
