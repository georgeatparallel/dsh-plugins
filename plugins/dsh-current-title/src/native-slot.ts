import { PROVIDER_ID } from './contracts.ts'
import { occupiedProviderId, type TitleSlot } from './ownership.ts'

export interface SessionTitleProvider {
  readonly id: string
  readonly automatic: 'first-prompt' | 'all-prompts'
  generate(request: {
    session: { id: string; snapshotEvents(): readonly unknown[] }
    messages: ReadonlyArray<{ seq: number; text: string }>
    route?: { provider: string; model: string }
    signal: AbortSignal
  }): Promise<{ title: string; messageSeqs: readonly number[]; model?: { provider: string; model: string } }>
}

export interface SessionTitleServiceLike {
  register(provider: SessionTitleProvider): () => void | Promise<void>
  get(session: unknown): { title: string; source?: { kind?: string; provider?: string }; eventSeq?: number; updatedAt?: number; messageSeqs?: readonly number[] } | undefined
  refresh(session: unknown, signal?: AbortSignal): Promise<unknown>
}

export interface LoaderEntryOptions {
  id?: string
  name?: string
  disabled?: boolean | null | { __jsExpr?: unknown }
  config?: unknown
  inject?: unknown
  group?: boolean | null
}

export interface LoaderEntry {
  id: string
  options?: LoaderEntryOptions
  /** Effective loader state when the row is a real Cordis entry; test rows may omit it. */
  readonly disabled?: boolean
  /** Waits for an in-flight initial load on a real Cordis entry. */
  refresh?(): Promise<unknown> | unknown
}

export interface LoaderFace {
  entries(): Iterable<LoaderEntry>
  update(id: string, options: { disabled?: LoaderEntryOptions['disabled'] }): Promise<unknown> | unknown
}

export interface Displacement {
  readonly id: string
  readonly name: string
  readonly identity: string
  readonly disabled: LoaderEntryOptions['disabled']
}

function catalogLookupId(entryId: string): string {
  const colon = entryId.indexOf(':')
  return colon === -1 ? entryId : entryId.slice(colon + 1)
}

function entryName(entry: LoaderEntry): string {
  return String(entry.options?.name ?? '')
}

export function entryDisabled(entry: LoaderEntry): boolean {
  return entry.disabled === true || entry.options?.disabled === true
}

export function displacementIdentity(entry: LoaderEntry): string {
  const options = entry.options ?? {}
  const { disabled: _disabled, ...rest } = options
  return JSON.stringify({ id: entry.id, name: entryName(entry), rest })
}

export function captureDisplacement(entry: LoaderEntry): Displacement {
  return { id: entry.id, name: entryName(entry), identity: displacementIdentity(entry), disabled: entry.options?.disabled }
}

export function displacementUnchanged(snapshot: Displacement, entry: LoaderEntry): boolean {
  return entry.id === snapshot.id
    && entryName(entry) === snapshot.name
    && displacementIdentity(entry) === snapshot.identity
}

export function findEntryById(loader: LoaderFace, id: string): LoaderEntry | undefined {
  for (const entry of loader.entries()) {
    if (entry.id === id) return entry
  }
  return undefined
}

export function findLoaderEntry(loader: LoaderFace, providerId: string): LoaderEntry | undefined {
  for (const entry of loader.entries()) {
    const name = entryName(entry)
    const ids = [entry.id, entry.options?.id, name, catalogLookupId(entry.id)]
    if (ids.some(value => value === providerId)) return entry
    if (name.endsWith(`/${providerId}`) || name.endsWith(providerId)) return entry
    if (providerId === 'session-title-first-prompt-llm' && catalogLookupId(entry.id) === 'session-title-llm') return entry
  }
  return undefined
}

async function undoDisplacementWrite(loader: LoaderFace, snapshot: Displacement): Promise<boolean> {
  const current = findEntryById(loader, snapshot.id)
  if (!current || current.options?.disabled !== true) return false
  await loader.update(snapshot.id, { disabled: snapshot.disabled ?? null })
  return true
}

export async function restoreOwnDisplacement(loader: LoaderFace | undefined, snapshot: Displacement | undefined): Promise<'restored' | 'skipped'> {
  if (!loader || !snapshot) return 'skipped'
  const current = findEntryById(loader, snapshot.id)
  if (!current || !displacementUnchanged(snapshot, current)) return 'skipped'
  if (!await undoDisplacementWrite(loader, snapshot)) return 'skipped'
  return 'restored'
}

export function createNativeTitleSlot(options: {
  sessionTitle: SessionTitleServiceLike
  loader: LoaderFace
  /** Read at each occupy so a settings change can re-register with a new cadence. */
  automatic: () => SessionTitleProvider['automatic']
  generate: SessionTitleProvider['generate']
}): TitleSlot & { displacement?: Displacement } {
  let owner: string | undefined
  const slot: TitleSlot & { displacement?: Displacement } = {
    owner: () => owner,
    async occupy(id: string) {
      const provider: SessionTitleProvider = {
        id: PROVIDER_ID,
        automatic: options.automatic(),
        generate: options.generate,
      }
      const registerProvider = () => {
        const dispose = options.sessionTitle.register(provider)
        owner = id
        return async () => {
          await dispose()
          if (owner === id) owner = undefined
        }
      }
      const displaceAndRegister = async (entry: LoaderEntry, verificationFailure: unknown) => {
        const snapshot = captureDisplacement(entry)
        await options.loader.update(entry.id, { disabled: true })
        const afterDisable = findEntryById(options.loader, entry.id)
        if (!afterDisable || !displacementUnchanged(snapshot, afterDisable)) {
          await undoDisplacementWrite(options.loader, snapshot)
          throw verificationFailure
        }
        try {
          const dispose = registerProvider()
          slot.displacement = snapshot
          return dispose
        } catch (error) {
          const current = findEntryById(options.loader, snapshot.id)
          if (current && displacementUnchanged(snapshot, current)) await undoDisplacementWrite(options.loader, snapshot)
          throw error
        }
      }
      const evictOccupant = async (error: unknown) => {
        const occupied = occupiedProviderId(error)
        if (!occupied) throw error
        const entry = findLoaderEntry(options.loader, occupied)
        if (!entry) throw error
        if (!entryDisabled(entry)) return displaceAndRegister(entry, error)
        // A !!js row re-evaluates lazily, so it can read disabled while its
        // fiber still holds the slot; an empty update applies that state
        // without rewriting the row.
        await options.loader.update(entry.id, {})
        return registerProvider()
      }
      const nativeEntry = findLoaderEntry(options.loader, 'session-title-first-prompt-llm')
      if (nativeEntry && !entryDisabled(nativeEntry)) {
        // Loader groups start entries concurrently. A still-importing entry has
        // no fiber for update() to dispose, but its in-flight init does not
        // re-check disabled; refresh() joins that public load before displacing it.
        await nativeEntry.refresh?.()
      }
      if (nativeEntry && !entryDisabled(nativeEntry)) {
        try {
          return await displaceAndRegister(
            nativeEntry,
            new Error('session-title loader entry changed while disabling the native first-prompt provider'),
          )
        } catch (error) {
          // The native row was not the real occupant: displaceAndRegister
          // already rolled it back, so evict the actual occupant instead.
          const occupied = occupiedProviderId(error)
          if (!occupied || findLoaderEntry(options.loader, occupied) === nativeEntry) throw error
          return evictOccupant(error)
        }
      }
      try {
        return registerProvider()
      } catch (error) {
        return evictOccupant(error)
      }
    },
  }
  return slot
}
