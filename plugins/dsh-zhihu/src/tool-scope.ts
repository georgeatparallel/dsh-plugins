/**
 * Model-facing tool scope preference. Stored in its own storage domain so the
 * existing usage/sync domains never need a migration; missing or unreadable
 * values always fall back to the default scope.
 */
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import {
  isZhihuToolScope,
  ZHIHU_DEFAULT_TOOL_SCOPE,
  type ZhihuToolScope,
} from './contracts.ts'

const settingRowSchema = z.object({
  value: z.string(),
})

export const zhihuSettingsDomainSpec = defineDomain({
  name: 'dsh_zhihu_settings',
  version: 1,
  tables: { settings: domainTable<string, z.infer<typeof settingRowSchema>>(settingRowSchema) },
})

const TOOL_SCOPE_KEY = 'toolScope'

export interface ZhihuToolScopeTableLike {
  get(key: string): z.infer<typeof settingRowSchema> | undefined
  put(key: string, value: z.infer<typeof settingRowSchema>): Promise<void>
}

export interface ZhihuToolScopeStore {
  /** Current scope; a missing or invalid stored value reads as the default. */
  get(): ZhihuToolScope
  /** Persist a valid scope and resolve with it; invalid values are rejected. */
  set(scope: unknown): Promise<ZhihuToolScope>
  /** Subscribe to effective scope changes; listeners fire only when the value actually changes. */
  subscribe(listener: (scope: ZhihuToolScope) => void): () => void
}

export function createZhihuToolScopeStore(table: ZhihuToolScopeTableLike): ZhihuToolScopeStore {
  const listeners = new Set<(scope: ZhihuToolScope) => void>()
  const read = (): ZhihuToolScope => {
    let stored: z.infer<typeof settingRowSchema> | undefined
    try {
      stored = table.get(TOOL_SCOPE_KEY)
    } catch {
      stored = undefined
    }
    return isZhihuToolScope(stored?.value) ? stored.value : ZHIHU_DEFAULT_TOOL_SCOPE
  }
  return {
    get: read,
    async set(scope) {
      if (!isZhihuToolScope(scope)) throw new Error(`unknown Zhihu tool scope: ${String(scope)}`)
      const previous = read()
      if (previous !== scope) {
        await table.put(TOOL_SCOPE_KEY, { value: scope })
        for (const listener of [...listeners]) {
          try { listener(scope) } catch { /* observer failures are isolated */ }
        }
      }
      return scope
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** In-memory table for tests and standalone service construction; starts empty, so the scope reads as the default. */
export function createMemoryZhihuToolScopeTable(): ZhihuToolScopeTableLike & { rows: Map<string, { value: string }> } {
  const rows = new Map<string, { value: string }>()
  return {
    rows,
    get: key => rows.get(key),
    async put(key, value) { await Promise.resolve(); rows.set(key, value) },
  }
}

export function createMemoryZhihuToolScopeStore(): ZhihuToolScopeStore {
  return createZhihuToolScopeStore(createMemoryZhihuToolScopeTable())
}
